//! **Helper requests** (`docs/tab_coordination_plan.md`, section 7, step 7a):
//! an agent tab asks, through `tabs_helper`, for a helper subagent on another
//! CLI or model, and the user approves it on a card (or, with the project's
//! `tab_helpers_auto` switch on, the host approves a request inside the
//! limits at once). This module is the request store and its rules: the
//! record, its limits, the model checks and `helpers.json`. Starting a helper
//! (its session, binding, delivery and transcript) is the next step's.
//!
//! A helper is never a tab: its record lives in `helpers.json` beside
//! `tab_messages.json` in the project's session folder, never in
//! `terminals.json`, so no layout merge can close it and no tab count sees it.
//! The file is written only through `storage::patch_private_json` with
//! id-keyed ops, file first and memory second; an unreadable file answers
//! `unavailable` and is left as it is. What a helper may do comes from the
//! registry (`projects.json`), never from the project folder.
//!
//! A request waits only in memory and in the file of the process that took
//! it: a record of an earlier process that is still `pending` or `live` is
//! read as `ended` (a helper does not come back after a restart).

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use app_core::sync::LockExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// The file's name inside the project's session folder.
pub const FILE_NAME: &str = "helpers.json";
pub const VERSION: u64 = 1;
/// The `projects.json` key of the per-project "start helpers without a card"
/// switch (absent = off). A JSON `true` is the only value that counts.
pub const AUTO_KEY: &str = "tab_helpers_auto";
/// Requests waiting for a card, per asking tab.
pub const MAX_PENDING_PER_PARENT: usize = 4;
/// Running helpers, per asking tab and per project.
pub const MAX_LIVE_PER_PARENT: usize = 4;
pub const MAX_LIVE_PER_PROJECT: usize = 6;
/// Requests one tab may make per hour.
pub const REQUESTS_PER_HOUR: usize = 8;
pub const MAX_LABEL_CHARS: usize = 40;
pub const MAX_CLI_CHARS: usize = 32;
pub const MAX_MODEL_CHARS: usize = 256;
/// Ended records kept per asking tab (they go with the tab anyway).
const MAX_ENDED_PER_PARENT: usize = 20;

/// Where a helper is in its life.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Asked for; waiting for the user's card.
    Pending,
    /// Approved: it runs (or is about to) in the asker's scope.
    Live,
    /// Over: finished, ended by the user, its parent closed, or left over
    /// from an earlier run of the app.
    Ended,
}

/// The tab that asked: its saved tab id and its launch uid (the key of its
/// conversation, which the helper is listed under).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Parent {
    pub tab: String,
    #[serde(default)]
    pub uid: String,
}

/// One helper record, as `helpers.json` keeps it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Helper {
    /// `h_` + 16 hex.
    pub id: String,
    pub parent: Parent,
    /// The registry CLI's binary name (`claude`, `codex`, …).
    pub cli: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// A short name for the helper's pill (the asker's, cleaned).
    pub label: String,
    /// What it is to do, as the asker wrote it: untrusted text.
    pub task: String,
    /// Launch arguments the host derived (`--model <model>` where the CLI has
    /// the flag). Never read from the renderer.
    #[serde(default)]
    pub args: Vec<String>,
    /// The project folder it works in, from the registry.
    pub cwd: String,
    /// The launch uid its session will run under (`TAB_UID`).
    pub uid: String,
    /// Milliseconds since the Unix epoch.
    pub requested_at: u64,
    pub state: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct File {
    v: u64,
    #[serde(default)]
    helpers: Vec<Helper>,
}

impl Default for File {
    fn default() -> Self {
        File { v: VERSION, helpers: Vec::new() }
    }
}

/// A helper as the window sees it: what the card and the dock show, and none
/// of what launches it (arguments, folder, uid) — the host builds a launch
/// from the record itself, never from the renderer's idea of it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HelperView {
    pub id: String,
    /// The handle the parent's transcript lists it under (`subagent_token`):
    /// how the window's Reader matches an open helper to its record.
    pub token: String,
    pub scope: String,
    /// The asking tab's saved tab id.
    pub parent_tab: String,
    pub cli: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub label: String,
    pub task: String,
    pub requested_at: u64,
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<u64>,
    /// A live helper whose own CLI's hook last said its turn waits on the
    /// user's decision ([`waits_on_user`]). Absent otherwise: a CLI with no
    /// turn hooks has no reading, which is no "waiting" and no "fine".
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub waiting: bool,
}

/// Whether the helper session with launch uid `uid` last reported, through its
/// CLI's own turn hook, that its turn waits on the user (a permission prompt
/// or a question). `false` for a session no hook has spoken for.
pub fn waits_on_user(uid: &str) -> bool {
    crate::services::agent_turn::state_of(uid) == Some(crate::services::agent_turn::TurnState::Decision)
}

// ── Pure rules ──────────────────────────────────────────────────────────────

pub fn is_helper_id(s: &str) -> bool {
    s.len() == 18 && s.starts_with("h_") && s[2..].bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn new_id() -> Option<String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).ok()?;
    Some(format!("h_{}", crate::digest::hex(&bytes)))
}

/// A fresh uuid-shaped launch uid (version 4).
fn new_uid() -> Option<String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).ok()?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = crate::digest::hex(&b);
    Some(format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]))
}

/// Whether `cli` is the shape of a registry binary name.
pub fn valid_cli_name(cli: &str) -> bool {
    !cli.is_empty()
        && cli.len() <= MAX_CLI_CHARS
        && cli.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric())
        && cli.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// Why `model` cannot be passed to `cli`: the check the settings form applies
/// (`agent_defaults::check`: the CLI has a model flag, at most 256 characters,
/// no leading `-`, no control character), and for Codex a name in its own
/// catalog (`discovered`, empty when the catalog is not cached: the card
/// still shows it and the CLI says what it thinks). Other CLIs have no
/// backend model list.
pub fn check_model(cli: &str, model: &str, discovered: &[String]) -> Result<(), &'static str> {
    let model = model.trim();
    if model.is_empty() {
        return Ok(());
    }
    let saved = crate::services::agent_defaults::Saved { model: model.to_string(), effort: String::new() };
    crate::services::agent_defaults::check(crate::services::agent_defaults::stem(cli), &saved).map_err(|_| "invalid")?;
    if crate::services::agent_defaults::stem(cli) == "codex" && !discovered.is_empty() && !discovered.iter().any(|m| m == model) {
        return Err("invalid");
    }
    Ok(())
}

/// The launch arguments for `model` on `cli`: its model flag and the name, or
/// none (no model, or a CLI with no flag).
pub fn launch_args(cli: &str, model: Option<&str>) -> Vec<String> {
    let model = model.map(str::trim).filter(|m| !m.is_empty());
    match (crate::services::agent_defaults::model_flag(crate::services::agent_defaults::stem(cli)), model) {
        (Some(flag), Some(model)) => vec![flag.to_string(), model.to_string()],
        _ => Vec::new(),
    }
}

/// Whether the registry entry of `scope` switches helpers on without a card:
/// the entry's own `tab_helpers_auto` being a JSON `true`. The in-folder
/// `project.json` is never read, and an unreadable registry is off.
pub fn auto_enabled(state: &Path, scope: &str) -> bool {
    let Ok(list) = crate::storage::read_json::<Vec<Value>>(&state.join("projects.json")) else { return false };
    list.iter()
        .find(|e| e.get("id").and_then(Value::as_str) == Some(scope))
        .and_then(|e| e.get(AUTO_KEY))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

// ── The file ────────────────────────────────────────────────────────────────

/// The file of `scope` under `state`; `None` for a reserved scope (root, the
/// assistant), which has no helpers.
fn path_of(state: &Path, scope: &str) -> Option<PathBuf> {
    if scope.trim().is_empty() || crate::storage::is_reserved_scope(scope) {
        return None;
    }
    Some(state.join("sessions").join(crate::storage::project_key(scope)).join(FILE_NAME))
}

fn unsupported(file: &File) -> Result<(), String> {
    if file.v == VERSION { Ok(()) } else { Err(format!("unsupported helpers.json version {}", file.v)) }
}

fn load(state: &Path, scope: &str) -> Result<File, String> {
    let path = path_of(state, scope).ok_or("no helpers for this scope")?;
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(File::default()),
        Err(e) => return Err(e.to_string()),
    };
    if text.trim().is_empty() {
        return Ok(File::default());
    }
    let file: File = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    unsupported(&file)?;
    Ok(file)
}

/// One id-keyed change, applied to whatever the file holds when the patch runs.
#[derive(Clone, Debug)]
enum Op {
    /// Add a record (a repeated id is not added twice).
    Insert(Box<Helper>),
    /// Move a record to `state` (`ended_at` set for `Ended`), and optionally
    /// replace what the user changed on the card.
    Set { id: String, state: State, ended_at: Option<u64>, edit: Option<(String, Option<String>, Vec<String>)> },
    Remove(Vec<String>),
}

#[cfg(test)]
thread_local! {
    static FAIL_WRITES: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
/// A test switch: while set, every write on this thread fails.
#[cfg(test)]
pub(crate) fn fail_writes(on: bool) {
    FAIL_WRITES.with(|f| f.set(on));
}

fn apply(state: &Path, scope: &str, ops: &[Op]) -> Result<(), String> {
    #[cfg(test)]
    if FAIL_WRITES.with(|f| f.get()) {
        return Err("write refused".into());
    }
    let path = path_of(state, scope).ok_or("no helpers for this scope")?;
    crate::storage::patch_private_json(&path, File::default(), |file| {
        unsupported(file)?;
        for op in ops {
            match op {
                Op::Insert(helper) => {
                    if !file.helpers.iter().any(|h| h.id == helper.id) {
                        file.helpers.push((**helper).clone());
                    }
                }
                Op::Set { id, state, ended_at, edit } => {
                    if let Some(h) = file.helpers.iter_mut().find(|h| h.id == *id) {
                        h.state = *state;
                        h.ended_at = *ended_at;
                        if let Some((cli, model, args)) = edit {
                            h.cli = cli.clone();
                            h.model = model.clone();
                            h.args = args.clone();
                        }
                    }
                }
                Op::Remove(ids) => file.helpers.retain(|h| !ids.contains(&h.id)),
            }
        }
        Ok(())
    })
}

// ── The working copy ────────────────────────────────────────────────────────

struct Rec {
    state: PathBuf,
    scope: String,
    h: Helper,
    /// What the host has done for this helper in this process (never stored: a
    /// helper does not come back after a restart).
    flags: Flags,
}

/// The host's bookkeeping for one live helper ([`session`]).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Flags {
    /// The asker's task was stored for the helper as a message.
    pub task_sent: bool,
    /// The helper's turn was seen working since the task arrived.
    pub saw_work: bool,
    /// The `done` event of its current turn was posted to the asker.
    pub done_posted: bool,
    /// When it went live (milliseconds), for the wait on its enrolment.
    pub live_since: u64,
}

struct World {
    records: Vec<Rec>,
    /// The scopes whose file was read into `records`.
    loaded: HashSet<(PathBuf, String)>,
    /// When this process began: a `pending` or `live` record older than it is
    /// a leftover of an earlier run.
    boot_ms: u64,
}

fn world() -> &'static Mutex<World> {
    static WORLD: OnceLock<Mutex<World>> = OnceLock::new();
    WORLD.get_or_init(|| Mutex::new(World { records: Vec::new(), loaded: HashSet::new(), boot_ms: crate::clock::now_ms() }))
}

/// Read `scope`'s file on its first use, ending what an earlier run left
/// `pending` or `live`. `Err` when the file cannot be read or patched: nothing
/// is loaded and nothing is overwritten.
fn ensure_loaded(w: &mut World, state: &Path, scope: &str, now_ms: u64) -> Result<(), ()> {
    let key = (state.to_path_buf(), scope.to_string());
    if w.loaded.contains(&key) {
        return Ok(());
    }
    let mut file = load(state, scope).map_err(|_| ())?;
    let stale: Vec<Op> = file.helpers.iter()
        .filter(|h| h.state != State::Ended && h.requested_at < w.boot_ms)
        .map(|h| Op::Set { id: h.id.clone(), state: State::Ended, ended_at: Some(now_ms), edit: None })
        .collect();
    if !stale.is_empty() {
        apply(state, scope, &stale).map_err(|_| ())?;
        for h in file.helpers.iter_mut().filter(|h| h.state != State::Ended && h.requested_at < w.boot_ms) {
            h.state = State::Ended;
            h.ended_at = Some(now_ms);
        }
    }
    w.records.retain(|r| !(r.state == state && r.scope == scope));
    w.records.extend(file.helpers.into_iter().map(|h| Rec { state: state.to_path_buf(), scope: scope.to_string(), h, flags: Flags::default() }));
    w.loaded.insert(key);
    Ok(())
}

fn view(rec: &Rec) -> HelperView {
    let h = &rec.h;
    HelperView {
        id: h.id.clone(),
        token: crate::services::agent_transcript::subagent_token(&h.id),
        scope: rec.scope.clone(),
        parent_tab: h.parent.tab.clone(),
        cli: h.cli.clone(),
        model: h.model.clone(),
        label: h.label.clone(),
        task: h.task.clone(),
        requested_at: h.requested_at,
        state: h.state,
        ended_at: h.ended_at,
        waiting: false,
    }
}

fn count(w: &World, state: &Path, scope: &str, parent: Option<&str>, which: State) -> usize {
    w.records.iter()
        .filter(|r| r.state == state && r.scope == scope && r.h.state == which && parent.is_none_or(|p| r.h.parent.tab == p))
        .count()
}

/// Why a request or an approval is over a limit.
fn over_limit(w: &World, state: &Path, scope: &str, parent: &str, running: bool) -> bool {
    if running {
        count(w, state, scope, Some(parent), State::Live) >= MAX_LIVE_PER_PARENT || count(w, state, scope, None, State::Live) >= MAX_LIVE_PER_PROJECT
    } else {
        count(w, state, scope, Some(parent), State::Pending) >= MAX_PENDING_PER_PARENT
    }
}

/// The helpers whose asker's launch uid is `parent_uid`, pending ones left out
/// (they are no session yet), with whether each still runs. Read through the
/// working copy of this process (the window's): the file is read when the scope
/// was not yet, as [`list`] does.
pub fn of_parent(state: &Path, scope: &str, parent_uid: &str, now_ms: u64) -> Result<Vec<(Helper, bool)>, &'static str> {
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, now_ms).map_err(|()| "unavailable")?;
    Ok(w.records.iter()
        .filter(|r| r.state == state && r.scope == scope && r.h.parent.uid == parent_uid && r.h.state != State::Pending)
        .map(|r| (r.h.clone(), r.h.state == State::Live))
        .collect())
}

/// [`of_parent`] for a process that is not the window (the phone's host with no
/// window open): the file alone, nothing loaded, nothing patched. Every helper
/// reads as over: none outlives the window that ran it.
pub fn stored_of_parent(state: &Path, scope: &str, parent_uid: &str) -> Vec<Helper> {
    load(state, scope).map(|file| file.helpers).unwrap_or_default().into_iter()
        .filter(|h| h.parent.uid == parent_uid && h.state != State::Pending)
        .collect()
}

pub mod transcript;

// ── Requests ────────────────────────────────────────────────────────────────

/// What `tabs_helper` asks for, already checked for shape.
#[derive(Debug, Clone)]
pub struct Request {
    pub parent_tab: String,
    pub parent_uid: String,
    pub cli: String,
    pub model: Option<String>,
    pub label: String,
    pub task: String,
    /// The project folder, from the registry.
    pub cwd: String,
}

/// Why a request was not taken.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The file cannot be read or written, or no id could be made.
    Unavailable,
    /// Over a limit: too many waiting for the user, or (with the switch on)
    /// too many running.
    Limit,
}

/// What a taken request did.
#[derive(Debug, PartialEq, Eq)]
pub struct Taken {
    pub id: String,
    /// The switch was on and the request inside the limits: it started
    /// without a card.
    pub approved: bool,
}

/// Take a request: refuse it over a limit, else store it `pending` and, when
/// `auto` and the running limits allow, `live` at once. File first, memory
/// second.
pub fn request(state: &Path, scope: &str, req: Request, auto: bool, now_ms: u64) -> Result<Taken, Refusal> {
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, now_ms).map_err(|()| Refusal::Unavailable)?;
    if over_limit(&w, state, scope, &req.parent_tab, false) || (auto && over_limit(&w, state, scope, &req.parent_tab, true)) {
        return Err(Refusal::Limit);
    }
    let (id, uid) = new_id().zip(new_uid()).ok_or(Refusal::Unavailable)?;
    let args = launch_args(&req.cli, req.model.as_deref());
    let helper = Helper {
        id: id.clone(),
        parent: Parent { tab: req.parent_tab, uid: req.parent_uid },
        cli: req.cli,
        model: req.model,
        label: req.label,
        task: req.task,
        args,
        cwd: req.cwd,
        uid,
        requested_at: now_ms,
        state: if auto { State::Live } else { State::Pending },
        ended_at: None,
    };
    // Room first: the oldest ended records of this parent go when it has too many.
    let ended: Vec<&Rec> = w.records.iter()
        .filter(|r| r.state == state && r.scope == scope && r.h.parent.tab == helper.parent.tab && r.h.state == State::Ended)
        .collect();
    let evict: Vec<String> = ended.iter().take(ended.len().saturating_sub(MAX_ENDED_PER_PARENT - 1)).map(|r| r.h.id.clone()).collect();
    let mut ops = Vec::new();
    if !evict.is_empty() {
        ops.push(Op::Remove(evict.clone()));
    }
    ops.push(Op::Insert(Box::new(helper.clone())));
    apply(state, scope, &ops).map_err(|_| Refusal::Unavailable)?;
    w.records.retain(|r| !evict.contains(&r.h.id));
    let parent = helper.parent.tab.clone();
    w.records.push(Rec { state: state.to_path_buf(), scope: scope.to_string(), h: helper, flags: Flags { live_since: now_ms, ..Flags::default() } });
    drop(w);
    if auto {
        // The switch started it: the asker hears of it like after a card (never under the lock).
        notify(state, scope, &parent, "approved", &id);
    } else {
        crate::services::tabs_mcp::notify_changed();
    }
    Ok(Taken { id, approved: auto })
}

/// The helpers of `scope` (read from its file when it was not yet), oldest
/// first, or with no scope those of every scope this process has loaded:
/// what the cards, and the dock after them, show. `Err("unavailable")` when a
/// file cannot be read.
pub fn list(state: &Path, scope: Option<&str>, now_ms: u64) -> Result<Vec<HelperView>, &'static str> {
    list_with(state, scope, now_ms, &waits_on_user)
}

/// [`list`] with the reading of a helper's turn passed in: a live helper whose
/// `waits(uid)` holds is listed `waiting`.
pub fn list_with(state: &Path, scope: Option<&str>, now_ms: u64, waits: &dyn Fn(&str) -> bool) -> Result<Vec<HelperView>, &'static str> {
    let mut w = world().lock_ok();
    if let Some(scope) = scope {
        ensure_loaded(&mut w, state, scope, now_ms).map_err(|()| "unavailable")?;
    }
    let mut views: Vec<HelperView> = w.records.iter()
        .filter(|r| r.state == state && scope.is_none_or(|s| r.scope == s))
        .map(|r| HelperView { waiting: r.h.state == State::Live && waits(&r.h.uid), ..view(r) })
        .collect();
    // Stable: two requests in one millisecond keep the order they were stored in.
    views.sort_by_key(|v| v.requested_at);
    Ok(views)
}

/// What the user changed on the card, and whether they approved.
#[derive(Debug, Clone, Default)]
pub struct Decision {
    pub approve: bool,
    /// Another CLI than the one asked for (an installed registry CLI).
    pub cli: Option<String>,
    /// Another model (`Some("")` clears it).
    pub model: Option<String>,
}

/// What a decision needs of the host: whether a CLI is an installed registry
/// CLI, and Codex's cached model names. Passed in so a test can set them.
pub struct Deps<'a> {
    pub installed: &'a dyn Fn(&str) -> bool,
    pub discovered: &'a dyn Fn(&str) -> Vec<String>,
}

/// What a decision did, for the asker's inbox.
#[derive(Debug, PartialEq, Eq)]
pub struct Decided {
    pub view: HelperView,
    pub parent_tab: String,
}

/// The user's decision on pending helper `id`: Reject drops the request;
/// Approve (with the card's edits, checked as a request is) makes it `live`
/// unless a running limit is reached (`limit`). The asker is told in its inbox
/// (`{event: "helper", status, helper}`). `not_found` when no pending request
/// has that id (withdrawn, decided elsewhere, its tab closed).
pub fn decide(state: &Path, id: &str, decision: &Decision, deps: &Deps, now_ms: u64) -> Result<HelperView, &'static str> {
    let mut w = world().lock_ok();
    let at = w.records.iter().position(|r| r.state == state && r.h.id == id && r.h.state == State::Pending).ok_or("not_found")?;
    let (scope, parent) = (w.records[at].scope.clone(), w.records[at].h.parent.tab.clone());
    if !decision.approve {
        apply(state, &scope, &[Op::Remove(vec![id.to_string()])]).map_err(|_| "unavailable")?;
        let rec = w.records.remove(at);
        let view = view(&rec);
        drop(w);
        notify(state, &scope, &parent, "rejected", id);
        return Ok(HelperView { ended_at: Some(now_ms), ..view });
    }
    if over_limit(&w, state, &scope, &parent, true) {
        return Err("limit");
    }
    let current = &w.records[at].h;
    let cli = decision.cli.clone().unwrap_or_else(|| current.cli.clone());
    let model = match &decision.model {
        Some(m) => Some(m.trim().to_string()).filter(|m| !m.is_empty()),
        None => current.model.clone(),
    };
    let edited = cli != current.cli || model != current.model;
    if edited {
        if !valid_cli_name(&cli) || !crate::services::agent_registry::is_agent_bin(&cli) || !(deps.installed)(&cli) {
            return Err("invalid");
        }
        if let Some(model) = &model {
            if model.chars().count() > MAX_MODEL_CHARS || check_model(&cli, model, &(deps.discovered)(&cli)).is_err() {
                return Err("invalid");
            }
        }
    }
    let args = launch_args(&cli, model.as_deref());
    let edit = edited.then(|| (cli.clone(), model.clone(), args.clone()));
    apply(state, &scope, &[Op::Set { id: id.to_string(), state: State::Live, ended_at: None, edit: edit.clone() }]).map_err(|_| "unavailable")?;
    let rec = &mut w.records[at];
    rec.h.state = State::Live;
    rec.flags.live_since = now_ms;
    if edit.is_some() {
        rec.h.cli = cli;
        rec.h.model = model;
        rec.h.args = args;
    }
    let view = view(rec);
    drop(w);
    notify(state, &scope, &parent, "approved", id);
    Ok(view)
}

/// A live helper ends (the user's End on its row; the host when the helper's
/// turn is over). `not_found` unless it is live.
pub fn end(state: &Path, id: &str, now_ms: u64) -> Result<HelperView, &'static str> {
    let mut w = world().lock_ok();
    let at = w.records.iter().position(|r| r.state == state && r.h.id == id && r.h.state == State::Live).ok_or("not_found")?;
    let scope = w.records[at].scope.clone();
    apply(state, &scope, &[Op::Set { id: id.to_string(), state: State::Ended, ended_at: Some(now_ms), edit: None }]).map_err(|_| "unavailable")?;
    let rec = &mut w.records[at];
    rec.h.state = State::Ended;
    rec.h.ended_at = Some(now_ms);
    let view = view(rec);
    drop(w);
    crate::services::tabs_mcp::notify_changed();
    Ok(view)
}

/// The asking tab was closed (not respawned): its waiting requests are
/// dropped, its running helpers end, and its ended records go with it.
/// Best effort on the file; rings the window when anything moved.
pub fn parent_closed(state: &Path, scope: &str, tab: &str, now_ms: u64) {
    let mut w = world().lock_ok();
    if !w.loaded.contains(&(state.to_path_buf(), scope.to_string())) {
        return;
    }
    let mine = |r: &Rec| r.state == state && r.scope == scope && r.h.parent.tab == tab;
    let drop_ids: Vec<String> = w.records.iter().filter(|r| mine(r) && r.h.state != State::Live).map(|r| r.h.id.clone()).collect();
    let end_ids: Vec<String> = w.records.iter().filter(|r| mine(r) && r.h.state == State::Live).map(|r| r.h.id.clone()).collect();
    if drop_ids.is_empty() && end_ids.is_empty() {
        return;
    }
    let mut ops = vec![Op::Remove(drop_ids.clone())];
    ops.extend(end_ids.iter().map(|id| Op::Set { id: id.clone(), state: State::Ended, ended_at: Some(now_ms), edit: None }));
    let _ = apply(state, scope, &ops);
    w.records.retain(|r| !drop_ids.contains(&r.h.id));
    for r in w.records.iter_mut().filter(|r| end_ids.contains(&r.h.id)) {
        r.h.state = State::Ended;
        r.h.ended_at = Some(now_ms);
    }
    drop(w);
    crate::services::tabs_mcp::notify_changed();
}

/// Tell the asking tab what happened to its request: a host event in its
/// inbox (a marker only, never a wake).
fn notify(state: &Path, scope: &str, parent: &str, status: &str, id: &str) {
    let mark = |pty: &str| { let _ = crate::services::agent_turn::note_mail(pty); };
    crate::services::tabs_mcp::post_host_event(
        state, scope, parent, json!({"event": "helper", "status": status, "helper": id}),
        crate::services::tabs_mcp::Now::real(), &crate::services::root_mcp::session_alive, &mark,
    );
    crate::services::tabs_mcp::notify_changed();
}

/// A restart of the process, for a test: the working copy for `state` goes;
/// the files stay.
#[cfg(test)]
pub(crate) fn forget_state(state: &Path) {
    let mut w = world().lock_ok();
    w.records.retain(|r| r.state != state);
    w.loaded.retain(|(s, _)| s != state);
}

/// A test clock: pretend the process began at `ms`.
#[cfg(test)]
pub(crate) fn set_boot_ms(ms: u64) {
    world().lock_ok().boot_ms = ms;
}

pub mod session;

#[cfg(test)]
mod tests;
