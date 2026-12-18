//! The changed-files read behind `tabs_files` and the `changed` conflicts of
//! `tabs_claim`: per tab, the uncommitted files its conversation edited.
//!
//! It covers the CLIs `agent_changes::changed_paths` covers (Claude, Codex,
//! OpenCode, Copilot, Cursor) and is a floor: edits made through a shell are
//! not attributed. Another CLI has no reading, and the key is absent. A run is
//! cached about ten seconds per tab, one at a time per tab, and the whole call
//! has a time budget: past it the remaining tabs are left out and the reply
//! says it is partial.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use app_core::sync::LockExt;
use serde::Serialize;

use super::identity::{Binding, Class};
use super::store::{seat_key, world};
use super::Context;

/// How long one tab's reading is reused.
pub const CACHE_TTL: Duration = Duration::from_secs(10);
/// The time one `tabs_files` call (or the conflict check of `tabs_claim`) may
/// spend reading.
pub const CALL_BUDGET: Duration = Duration::from_secs(3);
/// Files kept per tab.
pub const MAX_FILES_PER_TAB: usize = 50;
/// Cached tabs kept before the cache starts over.
const MAX_CACHED: usize = 256;

type Slot = Arc<Mutex<Option<(Instant, Option<Vec<String>>)>>>;

fn slots() -> &'static Mutex<HashMap<String, Slot>> {
    static SLOTS: OnceLock<Mutex<HashMap<String, Slot>>> = OnceLock::new();
    SLOTS.get_or_init(Default::default)
}

/// The project-relative files `b`'s conversation changed that are still
/// uncommitted. `None`: no reading (an
/// uncovered CLI, a remote project, a failed `git status`).
pub(super) fn probe(b: &Binding) -> Option<Vec<String>> {
    if crate::services::remote::remote_target_for(&b.seat.scope).is_some() { return None; }
    let root = crate::services::cockpit_results::project_root(&b.seat.state, &b.seat.scope)?;
    let changed = crate::services::agent_changes::changed_paths(
        &b.cli, Some(&b.seat.scope), b.launch.cwd.as_deref(), b.launch.since, b.launch.session.as_deref(), b.class == Class::Local,
    )?;
    let probed = crate::services::mobile_control::chat_uncommitted::probe(std::slice::from_ref(&root.dir), &changed);
    if !probed.available { return None; }
    // Project-relative only: a file in a linked worktree is in another checkout.
    Some(probed.files.into_iter().filter(|f| f.worktree.is_none()).map(|f| f.path).collect())
}

/// One call's clock: the moment it began and whether it ran out of budget.
pub(super) struct Clock {
    started: Instant,
    pub(super) overran: std::cell::Cell<bool>,
}

impl Clock {
    pub(super) fn start() -> Clock {
        Clock { started: Instant::now(), overran: std::cell::Cell::new(false) }
    }
}

/// `b`'s changed files, from the cache when fresh, else read through
/// `ctx.changed` unless the call's budget is spent (then absent and the clock
/// notes it).
pub(super) fn changed(ctx: &Context, b: &Binding, clock: &Clock) -> Option<Vec<String>> {
    changed_with(ctx.now.at, ctx.files_budget, ctx.changed, b, clock)
}

/// [`changed`] with its three inputs passed in (the clock, the budget and the
/// reading), so the window's Board shares the cache with the tools.
fn changed_with(
    now: Instant,
    budget: Duration,
    read: &dyn Fn(&Binding) -> Option<Vec<String>>,
    b: &Binding,
    clock: &Clock,
) -> Option<Vec<String>> {
    let key = seat_key(&b.seat.state, &b.seat.scope, &b.seat.id);
    let slot = {
        let mut map = slots().lock_ok();
        if map.len() >= MAX_CACHED && !map.contains_key(&key) { map.clear(); }
        map.entry(key).or_default().clone()
    };
    // One run at a time per tab: a second caller waits and then finds it cached.
    let mut held = slot.lock_ok();
    if let Some((at, value)) = held.as_ref() {
        if now.saturating_duration_since(*at) < CACHE_TTL { return value.clone(); }
    }
    if clock.started.elapsed() >= budget {
        clock.overran.set(true);
        return None;
    }
    let value = read(b).map(|mut files| { files.truncate(MAX_FILES_PER_TAB); files });
    *held = Some((now, value.clone()));
    value
}

/// What one live tab's conversation changed (project-relative), for the Board.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TabChanges {
    /// The saved tab id (the window never sees handles).
    pub tab: String,
    pub files: Vec<String>,
}

/// The Board's changed-files read: per live tab of `scope` that has one, the
/// uncommitted files its conversation edited. The same reading, cache and
/// time budget as `tabs_files`; a tab without a reading is left out, never
/// listed empty. `partial` when the budget ran out before every tab was read.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChangedView {
    pub tabs: Vec<TabChanges>,
    pub partial: bool,
}

/// [`ChangedView`] for the live tabs of `scope` under `state`.
pub(super) fn overview_in(
    state: &std::path::Path,
    scope: &str,
    alive: &dyn Fn(&str) -> bool,
    read: &dyn Fn(&Binding) -> Option<Vec<String>>,
    now: Instant,
    budget: Duration,
) -> ChangedView {
    let mut members: Vec<Binding> = world().lock_ok().members.iter()
        .filter(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && alive(&m.session))
        .map(|m| m.binding.clone())
        .collect();
    members.sort_by(|a, b| a.seat.id.cmp(&b.seat.id));
    let clock = Clock::start();
    let tabs = members.iter()
        .filter_map(|b| changed_with(now, budget, read, b, &clock).map(|files| TabChanges { tab: b.seat.id.clone(), files }))
        .collect();
    ChangedView { tabs, partial: clock.overran.get() }
}
