//! The changed-files read behind `tabs_files` and the `changed` conflicts of
//! `tabs_claim`: per tab, the uncommitted files its conversation edited.
//!
//! It covers the CLIs `agent_changes::changed_paths` covers (Claude, Codex,
//! OpenCode, Copilot, Cursor) and is a floor: edits made through a shell are
//! not attributed. Another CLI has no reading, and the key is absent. A run is
//! cached about ten seconds per tab and the whole call has a time budget: past
//! it the remaining tabs are left out and the reply says it is partial.
//!
//! **A request thread never waits for a probe longer than the budget.** A run
//! (`git status`, up to two minutes of git's own timeout) goes to a thread of
//! its own and the call waits for it only for the time it has left. A run that
//! outlives the call finishes on its thread and fills the cache; until then
//! the tab reads as absent and the reply as partial, for every caller. At
//! most [`MAX_IN_FLIGHT`] runs are alive at once, so a slow repository cannot
//! pile up threads, and the lane's few request slots are never held for
//! minutes (a held slot would starve every project's tab messages).

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use app_core::sync::LockExt;
use serde::Serialize;

use super::identity::{Binding, Class};
use super::store::{seat_key, world};
use super::{ChangedFn, Context};

/// How long one tab's reading is reused.
pub const CACHE_TTL: Duration = Duration::from_secs(10);
/// The time one `tabs_files` call (or the conflict check of `tabs_claim`) may
/// spend reading.
pub const CALL_BUDGET: Duration = Duration::from_secs(3);
/// Files kept per tab.
pub const MAX_FILES_PER_TAB: usize = 50;
/// Runs alive at once, across all tabs and projects.
pub const MAX_IN_FLIGHT: usize = 4;
/// Cached tabs kept before the cache starts over.
const MAX_CACHED: usize = 256;

#[derive(Default)]
struct SlotState {
    cached: Option<(Instant, Option<Vec<String>>)>,
    /// A run for this tab is alive (possibly past the call that began it).
    running: bool,
}

/// A tab's cache and run flag. Locked only for a moment, never across a run.
type Slot = Arc<Mutex<SlotState>>;

fn slots() -> &'static Mutex<HashMap<String, Slot>> {
    static SLOTS: OnceLock<Mutex<HashMap<String, Slot>>> = OnceLock::new();
    SLOTS.get_or_init(Default::default)
}

static IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);

/// How many runs are alive now.
#[cfg(test)]
pub(super) fn in_flight() -> usize { IN_FLIGHT.load(Ordering::SeqCst) }

/// Whether a run of a tab with this class and CLI reads a local-model
/// conversation: every class but cloud (a `locked` launch of a Local-models-only
/// project is a local-model one too).
pub(super) fn local_model(class: &Class) -> bool {
    *class != Class::Cloud
}

/// Whether a CLI's reading is by its saved session id: without one the
/// conversation is not known, and "no edits yet" would be a guess.
pub(super) fn needs_session(cli: &str) -> bool {
    matches!(cli, "claude" | "codex")
}

/// The conversation id of `b`: the one its grant knew, else the saved tab's
/// now (a CLI that learns its session after it started).
fn session_of(b: &Binding) -> Option<String> {
    b.launch.session.clone().filter(|s| !s.is_empty()).or_else(|| {
        crate::services::workspace::read_tab_in(&b.seat.path(), &b.seat.id, || Ok(()))
            .ok()
            .and_then(|tab| tab.session_id)
            .filter(|s| !s.is_empty())
    })
}

/// The project-relative files `b`'s conversation changed that are still
/// uncommitted. `None`: no reading (an uncovered CLI, a conversation not known
/// yet, a remote project, a failed `git status`).
pub(super) fn probe(b: &Binding) -> Option<Vec<String>> {
    if crate::services::remote::remote_target_for(&b.seat.scope).is_some() { return None; }
    let root = crate::services::cockpit_results::project_root(&b.seat.state, &b.seat.scope)?;
    let session = session_of(b);
    if session.is_none() && needs_session(&b.cli) { return None; }
    let changed = crate::services::agent_changes::changed_paths(
        &b.cli, Some(&b.seat.scope), b.launch.cwd.as_deref(), b.launch.since, session.as_deref(), local_model(&b.class),
    )?;
    let probed = crate::services::mobile_control::chat_uncommitted::probe(std::slice::from_ref(&root.dir), &changed);
    if !probed.available { return None; }
    // Project-relative only: a file in a linked worktree is in another checkout.
    Some(probed.files.into_iter().filter(|f| f.worktree.is_none()).map(|f| f.path).collect())
}

/// A reading as a reply carries it: only names that pass the claim rule
/// (`cockpit_results::clean_path`, so no newline, bidi or invisible character,
/// no absolute or `..` path), at most [`MAX_FILES_PER_TAB`]. A file name is
/// chosen by whoever can create files, so it reaches siblings cleaned or not
/// at all.
pub(super) fn clean_reading(files: Vec<String>) -> Vec<String> {
    files.into_iter().filter(|f| crate::services::cockpit_results::clean_path(f).is_some()).take(MAX_FILES_PER_TAB).collect()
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

/// Ends a run on its thread, whatever happened: the flag and the count.
struct RunEnd(Slot);

impl Drop for RunEnd {
    fn drop(&mut self) {
        self.0.lock_ok().running = false;
        IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
    }
}

fn take_in_flight() -> bool {
    IN_FLIGHT.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| (n < MAX_IN_FLIGHT).then_some(n + 1)).is_ok()
}

/// `b`'s changed files, from the cache when fresh, else read through
/// `ctx.changed` on a thread of its own, waited for only as long as the call's
/// budget has left. Absent (and the clock notes it) when the budget is spent,
/// a run for this tab is already alive, [`MAX_IN_FLIGHT`] runs are, or this
/// one did not finish in time.
pub(super) fn changed(ctx: &Context, b: &Binding, clock: &Clock) -> Option<Vec<String>> {
    changed_with(ctx.now.at, ctx.files_budget, &ctx.changed, b, clock)
}

/// [`changed`] with its three inputs passed in (the clock, the budget and the
/// reading), so the window's Board shares the cache with the tools.
fn changed_with(
    now: Instant,
    budget: Duration,
    read: &Arc<ChangedFn>,
    b: &Binding,
    clock: &Clock,
) -> Option<Vec<String>> {
    let key = seat_key(&b.seat.state, &b.seat.scope, &b.seat.id);
    let slot = {
        let mut map = slots().lock_ok();
        if map.len() >= MAX_CACHED && !map.contains_key(&key) { map.clear(); }
        map.entry(key).or_default().clone()
    };
    let at = now;
    let remaining = budget.saturating_sub(clock.started.elapsed());
    {
        let mut state = slot.lock_ok();
        if let Some((stamp, value)) = state.cached.as_ref() {
            if at.saturating_duration_since(*stamp) < CACHE_TTL { return value.clone(); }
        }
        if remaining.is_zero() || state.running || !take_in_flight() {
            clock.overran.set(true);
            return None;
        }
        state.running = true;
    }
    let (tx, rx) = mpsc::channel();
    let (probe, tab, run_slot) = (read.clone(), b.clone(), slot.clone());
    let spawned = std::thread::Builder::new().name("tabs-files".into()).spawn(move || {
        let end = RunEnd(run_slot.clone());
        let value = probe(&tab).map(clean_reading);
        run_slot.lock_ok().cached = Some((at, value.clone()));
        // Over before the caller hears of it: a call right after this answer
        // would otherwise find the run still alive and read nothing.
        drop(end);
        let _ = tx.send(value);
    });
    if spawned.is_err() {
        // No thread to run on: undo what was claimed above.
        drop(RunEnd(slot));
        clock.overran.set(true);
        return None;
    }
    match rx.recv_timeout(remaining) {
        Ok(value) => value,
        Err(mpsc::RecvTimeoutError::Timeout) => {
            clock.overran.set(true);
            None
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => None,
    }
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
    read: &Arc<ChangedFn>,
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
