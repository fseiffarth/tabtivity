//! The turn state an agent's **own hooks** report — working, blocked on a
//! decision, finished — carried from the hook script's record file to the
//! window as an `agent-turn` event keyed by PTY id.
//!
//! Why this exists: the working / decision / finished marks on a tab used to be
//! inferred from the bytes the agent painted, and every agent TUI defeats that
//! in its own way. Codex repaints a braille spinner and its terminal title on a
//! 100 ms timer whether it is working, blocked or idle, and while it works the
//! only *text* that changes is a once-a-second timer; Claude Code goes silent
//! when it stops but animates a spinner cell while it waits on a tool. Two
//! rounds of filtering (drop empty frames, drop braille cells) each fixed one
//! agent's habit and broke another's reading. The agents themselves know
//! exactly when a turn starts (`UserPromptSubmit`), pauses on the user
//! (`PermissionRequest`, then `Notification` with `permission_prompt`), resumes
//! (`PostToolUse`) and ends
//! (`Stop`), and both Claude Code and Codex run Tabtivity's hook script on those
//! events already (see `services::agent_session`). The script writes one small
//! record per tab, `<live_sessions>/<TABTIVITY_TAB_UID>.turn`, holding the state
//! word; this module watches that directory and hands the state to the
//! frontend's activity store, which treats it as the authority for the tab and
//! keeps the byte heuristic only for agents that fire no hooks (Gemini, Qwen,
//! a custom command, a Codex whose hooks are not yet trusted).
//!
//! The record is keyed by the tab's launch uid, which the frontend never sees;
//! `pty_spawn` registers the uid → PTY id pair here (and clears a record left
//! by a previous run, so a tab never restarts "working" off a stale file), and
//! the watcher resolves each record to the PTY id the activity store already
//! keys everything by. Inside the agent fence a project's own live-sessions
//! slice is mounted at the shared root's path, so on the host the file lands
//! in `<live_sessions>/<project>/`; the watch is recursive for that reason.

use std::collections::{HashMap, HashSet};
use app_core::sync::LockExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use app_core::CoreCtx;

use crate::services::agent_session::{
    live_sessions_dir, project_live_sessions_dir, read_live_mode_in, read_live_resume_in, read_live_source_in,
    ResumeCost, LIVE_MODE_SUFFIX, LIVE_SOURCE_SUFFIX, LIVE_WINDOW_SUFFIX,
};
use crate::services::home_io;

/// Suffix of the per-tab turn record beside the session record (`<uid>.turn`).
pub const TURN_SUFFIX: &str = ".turn";

/// Suffix of the per-tab record of the Bash calls the agent put in the
/// background (`<uid>.bg`): their task ids, one a line, the last few kept. The
/// hook writes it on a `PostToolUse` whose result names a `backgroundTaskId`.
const BG_SUFFIX: &str = ".bg";
/// The open async questions of a Codex tab (`request_user_input_async`), one
/// call id per line, written and read by the hook alone: while one is open the
/// hook records `decision` for `working`. Removed with the turn record.
pub const ASK_SUFFIX: &str = ".ask";
/// Marks a dialog the tab's own Claude conversation has open (a question, an
/// approval), written and read by the hook alone: while it stands, a
/// subagent's `working` does not write over the `decision`. Removed with the
/// turn record.
pub const ASKING_SUFFIX: &str = ".asking";

/// The third word of a turn record (`decision <secs> async`) whose question is
/// only Codex's async one: it waits in Codex's queue, not on the pane, so a
/// prompt typed meanwhile answers nothing.
pub const ASYNC_WORD: &str = "async";

/// Whether a turn record's question is only Codex's async one ([`ASYNC_WORD`]).
pub fn record_asks_async(text: &str) -> bool {
    parse_turn_record(text) == Some(TurnState::Decision) && text.split_whitespace().nth(2) == Some(ASYNC_WORD)
}

/// Suffix of the per-tab record of where the user last typed into the tab
/// (`<uid>.from`): `phone` or `desktop`, written by [`note_input_from`] and
/// read by `tabtivity-send`, which sends a file to that screen.
pub const FROM_SUFFIX: &str = ".from";
/// The marker a sibling's message leaves (`note_mail`), spent by the hook.
pub const MAIL_SUFFIX: &str = ".mail";

/// What a Claude or Codex hook prints on `PostToolUse` so that
/// [`crate::services::tabs_mcp::NOTICE`] reaches the model beside the tool's
/// result (probed on both: `scripts/verify-cli/{claude,codex}/inject.py`; a
/// bare word on stdout is not taken there). One line, no `'` (it sits in a
/// single-quoted shell and PowerShell literal) and nothing but the fixed
/// notice, so no label, count, path or message text can ride in it.
pub fn mail_hook_json_post_tool() -> String {
    serde_json::json!({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": crate::services::tabs_mcp::NOTICE}})
        .to_string()
}

/// The same for Copilot's `userPromptSubmitted` and `postToolUse` hooks, which
/// take a flat `additionalContext` (`scripts/verify-cli/copilot/inject.py`).
pub fn mail_hook_json_flat() -> String {
    serde_json::json!({"additionalContext": crate::services::tabs_mcp::NOTICE}).to_string()
}

/// The most task ids [`note_background_tasks`] takes from a record.
const BG_TASKS_MAX: usize = 32;

/// The event the frontend listens for: `{ id: <pty id>, state: <word> }`.
pub const TURN_EVENT: &str = "agent-turn";

/// How the tab's session just (re)started, relayed from the hook's source
/// record: `{ id: <pty id>, source: "startup" | "resume" | "clear" | "compact" }`.
/// A `clear` is what offers the terminal's "Undo clear".
pub const ROLL_EVENT: &str = "agent-session-roll";

/// The permission mode Claude's hook last recorded for a tab (`<uid>.mode`,
/// written on every `Stop`): `{ id: <pty id>, mode: "default" | "auto" | … }`.
/// A local-model tab warns on `auto`, whose classifier runs on the local model.
pub const MODE_EVENT: &str = "agent-permission-mode";

/// What the hook script may write. `Idle` (a `SessionEnd`) means the agent is
/// gone and the tab is back to whatever its bytes say.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnState {
    Working,
    Decision,
    Done,
    Idle,
}

impl TurnState {
    pub fn as_str(self) -> &'static str {
        match self {
            TurnState::Working => "working",
            TurnState::Decision => "decision",
            TurnState::Done => "done",
            TurnState::Idle => "idle",
        }
    }
}

/// Parse a turn record: the state word, optionally followed by the epoch
/// seconds the hook wrote it (kept for diagnosis; the window stamps receipt).
/// Anything else — an empty file mid-write, a word from a newer script — is
/// `None`, never a guess.
pub fn parse_turn_record(text: &str) -> Option<TurnState> {
    let word = text.split_whitespace().next()?;
    match word {
        "working" => Some(TurnState::Working),
        "decision" => Some(TurnState::Decision),
        "done" => Some(TurnState::Done),
        "idle" => Some(TurnState::Idle),
        _ => None,
    }
}

/// uid → PTY id, for every agent tab spawned this run.
fn bindings() -> &'static Mutex<HashMap<String, String>> {
    static B: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    B.get_or_init(|| Mutex::new(HashMap::new()))
}

/// uid → project id, for the bound tabs that have one: where their records
/// live inside a fence or container (`project_live_sessions_dir`).
fn bound_projects() -> &'static Mutex<HashMap<String, String>> {
    static P: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}

/// What the turn record an earlier run of a tab left behind said, read by
/// [`bind_tab`] before it clears it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LeftTurn {
    /// A turn still in flight (`working` / `decision`): the previous process
    /// of this tab died mid-turn (a quit SIGKILLs agents, so no `Stop` or
    /// `SessionEnd` ever overwrote it), and the tab starts out interrupted.
    pub cut_off: bool,
    /// A finished turn (`done`): the agent was last back at its composer, which
    /// is where a resumed session starts and a reattached one still sits. The
    /// window reads no question off such a tab's screen — a reattach repaints
    /// the whole conversation, prompt echoes and numbered lists included —
    /// until the agent's hooks speak again.
    pub resting: bool,
    /// A turn in flight in a session that still runs — the window reattached
    /// to a tmux session that outlived it (the headless owner kept it, or the
    /// window crashed): the record is the agent's current turn, not a
    /// leftover, so it is kept and the tab starts out in that state.
    pub live: Option<TurnState>,
}

/// Remember that the tab whose hooks key by `uid` is the PTY `pty_id`, and
/// forget any turn record an earlier run of that tab left behind — a resumable
/// tab keeps its uid across relaunches, and a `working` written before a crash
/// or quit would otherwise be the first thing the watcher reports for it.
///
/// Returns what that record said ([`LeftTurn`]). `session_runs`: the tab's
/// process still runs (its tmux session is only reattached), so a turn in
/// flight is its live turn — kept, not read as cut off.
pub fn bind_tab(uid: &str, pty_id: &str, project_id: Option<&str>, session_runs: bool) -> LeftTurn {
    if !valid_uid(uid) {
        return LeftTurn::default();
    }
    // One PTY, one uid: a respawn under a new uid must not leave the old key
    // pointing at this PTY, nor its turn state and job flag behind it.
    on_tab_gone(pty_id);
    forget_codex(uid);
    bindings().lock_ok().insert(uid.to_string(), pty_id.to_string());
    match project_id {
        Some(pid) => bound_projects().lock_ok().insert(uid.to_string(), pid.to_string()),
        None => bound_projects().lock_ok().remove(uid),
    };
    states().lock_ok().remove(uid);
    jobs().lock_ok().remove(uid);
    settled().lock_ok().remove(uid);
    turn_ends().lock_ok().remove(uid);
    bg_tasks().lock_ok().remove(uid);
    forget_claude(uid);
    take_left_turn(uid, &record_paths(uid, project_id), session_runs)
}

/// [`bind_tab`]'s read of the tab's turn records at `paths`: a live turn is
/// seeded and kept, anything else is reported and removed.
fn take_left_turn(uid: &str, paths: &[PathBuf], session_runs: bool) -> LeftTurn {
    if session_runs {
        if let Some((state, path)) = record_in_flight(paths) {
            // The watcher reports only changes, and this record will not
            // change until the agent's next hook: seed what a fresh write
            // would have, so the job poll carries this tab from now on.
            note_state(uid, state);
            if let Some(dir) = path.parent() {
                note_background_tasks(uid, dir);
            }
            return LeftTurn { live: Some(state), ..LeftTurn::default() };
        }
    }
    let cut_off = records_hold_turn_in_flight(paths);
    let resting = !cut_off && records_hold_finished_turn(paths);
    clear_paths(paths);
    LeftTurn { cut_off, resting, live: None }
}

/// A uid a record may be named by: anything else is never a path component.
fn valid_uid(uid: &str) -> bool {
    !uid.is_empty() && uid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// Whether the tab's turn record says a turn is in flight, read without
/// touching it: only such a record makes it worth asking, before
/// [`bind_tab`], whether the tab's session still runs.
pub fn turn_in_flight(uid: &str, project_id: Option<&str>) -> bool {
    valid_uid(uid) && records_hold_turn_in_flight(&record_paths(uid, project_id))
}

/// The first of a tab's turn records that says `working` or `decision` — a
/// turn begun and never ended — with its state.
fn record_in_flight(paths: &[PathBuf]) -> Option<(TurnState, &PathBuf)> {
    paths.iter().find_map(|p| {
        home_io::read_record(p)
            .and_then(|text| parse_turn_record(&text))
            .filter(|state| matches!(state, TurnState::Working | TurnState::Decision))
            .map(|state| (state, p))
    })
}

/// Whether any of a tab's turn records says `working` or `decision`.
fn records_hold_turn_in_flight(paths: &[PathBuf]) -> bool {
    record_in_flight(paths).is_some()
}

/// Whether any of a tab's turn records says `done` — a turn the agent ended.
fn records_hold_finished_turn(paths: &[PathBuf]) -> bool {
    paths.iter().any(|p| {
        home_io::read_record(p)
            .and_then(|text| parse_turn_record(&text))
            .is_some_and(|state| state == TurnState::Done)
    })
}

/// Drop the binding(s) of a PTY that is gone, and whatever was recorded about
/// its turn: a key reused by a later tab must start blank.
pub fn on_tab_gone(pty_id: &str) {
    let mut b = bindings().lock_ok();
    let gone: Vec<String> =
        b.iter().filter(|(_, v)| v.as_str() == pty_id).map(|(k, _)| k.clone()).collect();
    b.retain(|_, v| v != pty_id);
    drop(b);
    let mut states = states().lock_ok();
    let mut jobs = jobs().lock_ok();
    let mut settled = settled().lock_ok();
    let mut ends = turn_ends().lock_ok();
    let mut bg = bg_tasks().lock_ok();
    let mut projects = bound_projects().lock_ok();
    mail_marked().lock_ok().remove(pty_id);
    for uid in gone {
        crate::services::checkpoints::unbind(&uid);
        forget_codex(&uid);
        projects.remove(&uid);
        states.remove(&uid);
        jobs.remove(&uid);
        settled.remove(&uid);
        ends.remove(&uid);
        bg.remove(&uid);
        forget_claude(&uid);
    }
}

/// The PTY id bound to `uid`, if any.
pub fn pty_for(uid: &str) -> Option<String> {
    bindings().lock_ok().get(uid).cloned()
}

/// Where the user typed into a tab from — the screen `tabtivity-send` puts a
/// file on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InputFrom {
    Phone,
    Desktop,
}

impl InputFrom {
    pub fn parse(word: &str) -> Option<Self> {
        match word {
            "phone" => Some(InputFrom::Phone),
            "desktop" => Some(InputFrom::Desktop),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            InputFrom::Phone => "phone",
            InputFrom::Desktop => "desktop",
        }
    }
}

/// Record that the user last typed into PTY `pty_id` from `from`, as
/// `<uid>.from` beside the tab's turn record: in the shared root, and in its
/// project's slice, which is what a fence or container sees at the root's path.
/// The slice is agent-writable, so the write goes through a directory handle
/// (`home_io`): a link planted at the name is replaced, never followed. A PTY
/// with no bound uid (a plain shell) records nothing.
pub fn note_input_from(pty_id: &str, from: InputFrom) -> std::io::Result<()> {
    note_input_from_in(&live_sessions_dir(), pty_id, from)
}

fn note_input_from_in(live_root: &Path, pty_id: &str, from: InputFrom) -> std::io::Result<()> {
    let uids: Vec<String> =
        bindings().lock_ok().iter().filter(|(_, v)| v.as_str() == pty_id).map(|(k, _)| k.clone()).collect();
    for uid in uids {
        let name = format!("{uid}{FROM_SUFFIX}");
        let mut rels = vec![name.clone()];
        if let Some(pid) = bound_projects().lock_ok().get(&uid) {
            rels.push(format!("{}/{name}", crate::storage::project_key(pid)));
        }
        for rel in rels {
            home_io::HomeFile::open(live_root, &rel)
                .ok_or_else(|| std::io::Error::other(format!("{rel}: not a plain folder")))?
                .write(from.as_str().as_bytes())?;
        }
    }
    Ok(())
}

/// Leave PTY `pty_id`'s agent the empty `<uid>.mail` marker beside its turn
/// record (`services::tabs_mcp`: a sibling tab sent it a message): the agent
/// hook prints `tabs_mcp::NOTICE` beside the next prompt and removes it, as it
/// does the naming reminder. Written where [`note_input_from`] writes, through
/// a directory handle (the slice is agent-writable), and empty: what a forged
/// or deleted marker costs is a spurious or missed notice, nothing else.
///
/// At most once a minute per PTY ([`MAIL_MARK_GAP_MS`]): the hook spends the
/// marker the host cannot see, so without a gap a busy sibling's tab would get
/// a hint after every tool while mail keeps arriving. A message inside the gap
/// leaves no new marker (its recipient still finds it on any inbox read, and
/// the wake and Deliver do not depend on the marker); the next one after the
/// gap does.
pub fn note_mail(pty_id: &str) -> std::io::Result<()> {
    note_mail_gated(&live_sessions_dir(), pty_id, crate::clock::now_ms(), mail_marked())
}

/// The shortest time between two markers left for one PTY.
pub const MAIL_MARK_GAP_MS: u64 = 60_000;

/// When each PTY's marker was last written (epoch ms), for [`note_mail`].
fn mail_marked() -> &'static Mutex<HashMap<String, u64>> {
    static MARKED: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    MARKED.get_or_init(|| Mutex::new(HashMap::new()))
}

/// [`note_mail_in`] unless `marked` says this PTY got one within the gap.
fn note_mail_gated(live_root: &Path, pty_id: &str, now_ms: u64, marked: &Mutex<HashMap<String, u64>>) -> std::io::Result<()> {
    {
        let mut marked = marked.lock_ok();
        if marked.get(pty_id).is_some_and(|at| now_ms.saturating_sub(*at) < MAIL_MARK_GAP_MS) {
            return Ok(());
        }
        // A closed tab's entry would stay for good: drop the spent ones.
        if marked.len() > 256 {
            marked.retain(|_, at| now_ms.saturating_sub(*at) < MAIL_MARK_GAP_MS);
        }
    }
    note_mail_in(live_root, pty_id)?;
    marked.lock_ok().insert(pty_id.to_string(), now_ms);
    Ok(())
}

fn note_mail_in(live_root: &Path, pty_id: &str) -> std::io::Result<()> {
    for rel in mail_marker_rels(pty_id) {
        home_io::HomeFile::open(live_root, &rel)
            .ok_or_else(|| std::io::Error::other(format!("{rel}: not a plain folder")))?
            .write(b"")?;
    }
    Ok(())
}

/// Remove PTY `pty_id`'s `<uid>.mail` markers, in the root and the project
/// slice alike (`services::tabs_mcp`: the tab read its inbox, so the notice is
/// moot). The hook removes only the copy it sees — a fenced agent sees the
/// slice at the root's path — so without this the other copy would stay. A
/// link at the name is removed, never followed; a missing marker is fine.
pub fn clear_mail(pty_id: &str) {
    clear_mail_in(&live_sessions_dir(), pty_id);
}

fn clear_mail_in(live_root: &Path, pty_id: &str) {
    for rel in mail_marker_rels(pty_id) {
        if let Some(file) = home_io::HomeFile::open_existing(live_root, &rel) {
            let _ = file.remove();
        }
    }
}

/// Where PTY `pty_id`'s mail markers go, relative to the live-sessions root:
/// `<uid>.mail` for each uid bound to it, and again in its project's slice.
fn mail_marker_rels(pty_id: &str) -> Vec<String> {
    let uids: Vec<String> =
        bindings().lock_ok().iter().filter(|(_, v)| v.as_str() == pty_id).map(|(k, _)| k.clone()).collect();
    let mut rels = Vec::new();
    for uid in uids {
        let name = format!("{uid}{MAIL_SUFFIX}");
        if let Some(pid) = bound_projects().lock_ok().get(&uid) {
            rels.push(format!("{}/{name}", crate::storage::project_key(pid)));
        }
        rels.push(name);
    }
    rels
}

fn record_paths(uid: &str, project_id: Option<&str>) -> Vec<PathBuf> {
    let name = format!("{uid}{TURN_SUFFIX}");
    let mut paths = vec![live_sessions_dir().join(&name)];
    if let Some(pid) = project_id {
        paths.push(project_live_sessions_dir(pid).join(&name));
    }
    paths
}

/// Remove the turn record(s) for `uid`: the shared root's and, when the tab has
/// a project, the project's own slice (where a fenced or contained agent's
/// hook writes).
pub fn clear_record(uid: &str, project_id: Option<&str>) {
    clear_paths(&record_paths(uid, project_id));
}

/// Remove the turn records at `paths` and the background-task record beside each.
fn clear_paths(paths: &[PathBuf]) {
    for p in paths {
        let _ = std::fs::remove_file(p.with_extension(&BG_SUFFIX[1..]));
        let _ = std::fs::remove_file(p.with_extension(&ASK_SUFFIX[1..]));
        let _ = std::fs::remove_file(p.with_extension(&ASKING_SUFFIX[1..]));
        let _ = std::fs::remove_file(p.with_extension(&LIVE_WINDOW_SUFFIX[1..]));
        let _ = std::fs::remove_file(p);
    }
}

/// The uid a record path stands for, or `None` for any other file.
fn uid_of(path: &Path) -> Option<String> {
    uid_with_suffix(path, TURN_SUFFIX)
}

/// The uid a `<uid><suffix>` record path stands for.
fn uid_with_suffix(path: &Path, suffix: &str) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let uid = name.strip_suffix(suffix)?;
    if uid.is_empty() || uid.chars().any(|c| !(c.is_ascii_alphanumeric() || c == '-')) {
        return None;
    }
    Some(uid.to_string())
}

/// What one filesystem event on `path` means for the window: the PTY it maps to
/// and the state now in the file. `None` when the path is not a record, is not
/// a tab of this run, or holds nothing readable (a removal, a half-written
/// file — the next write will say).
pub fn resolve_event(path: &Path) -> Option<(String, TurnState)> {
    let uid = uid_of(path)?;
    let pty = pty_for(&uid)?;
    // On the watcher's one thread: a FIFO here must not stall every tab.
    let text = home_io::read_record(path)?;
    let state = parse_turn_record(&text)?;
    Some((pty, state))
}

/// What a write of a session's source record (`<uid>.src`, see
/// `agent_session::LIVE_SOURCE_SUFFIX`) means for the window: the PTY and how
/// the tab's session just (re)started. `None` for any other file, a tab of
/// another run, or a word the hook should not have written.
pub fn resolve_roll_event(path: &Path) -> Option<(String, String, Option<ResumeCost>)> {
    let uid = uid_with_suffix(path, LIVE_SOURCE_SUFFIX)?;
    let pty = pty_for(&uid)?;
    let dir = path.parent()?;
    let source = read_live_source_in(dir, &uid)?;
    // Only a resume carries one (the hook clears it on any other start).
    let resume = if source == "resume" { read_live_resume_in(dir, &uid) } else { None };
    Some((pty, source, resume))
}

/// What a write of a tab's mode record (`<uid>.mode`) means for the window:
/// the PTY and the mode now recorded. `None` for any other file, a tab of
/// another run, or a word outside `agent_session::is_permission_mode`.
pub fn resolve_mode_event(path: &Path) -> Option<(String, String)> {
    let uid = uid_with_suffix(path, LIVE_MODE_SUFFIX)?;
    let pty = pty_for(&uid)?;
    let mode = read_live_mode_in(path.parent()?, &uid)?;
    Some((pty, mode))
}

#[derive(serde::Serialize, Clone)]
struct ModePayload {
    id: String,
    mode: String,
}

#[derive(serde::Serialize, Clone)]
struct RollPayload {
    id: String,
    source: String,
    /// What the resume's first request costs, when the CLI reported it.
    resume: Option<ResumeCost>,
}

#[derive(serde::Serialize, Clone)]
struct TurnPayload {
    id: String,
    state: &'static str,
    /// Whether a shell this agent started was running at the last scan (see
    /// [`refresh_jobs`]). It rides every event rather than being folded into
    /// `state` because the two are independent: a turn that is over while a
    /// background job runs is not a finished tab, and a turn being worked with
    /// a command running alongside it is two things at once — which is what
    /// lets the window paint the agent's work and its commands apart.
    job: bool,
    /// The event is the job scan re-reporting the state the hooks last wrote
    /// (a job started or ended), not the agent speaking: the window carries
    /// the flag on, but never lets it bring back a verdict the user's own
    /// input already retired (an answered `decision`, an interrupted
    /// `working`) — the record still says it, since no hook has overwritten it.
    replay: bool,
    /// A `decision` that is only Codex's async question ([`ASYNC_WORD`]);
    /// meaningless on a replay, where the window keeps what it had.
    #[serde(rename = "asyncAsk")]
    async_ask: bool,
}

/// How often the tool-shell scan runs while agent tabs are bound. What it
/// answers ("is a command of this agent's still running?") only has to be fresh
/// to a couple of seconds, and the scan costs the shared process table's walk
/// (one `stat` read per process, shared with the other readers of
/// `services::proc_table`) plus an `environ` read per new shell.
const JOB_POLL: Duration = Duration::from_secs(2);

/// How stale a scan may be before a hook record triggers a fresh one. Records
/// arrive in bursts — a `PostToolUse` per tool, several a second for quick ones
/// — and walking `/proc` for each of them would cost more than the flag is
/// worth; within this window the last scan's answer is reused.
const JOB_SCAN_MAX_AGE: Duration = Duration::from_millis(500);

/// How often the scan still runs when every tab it would ask about is
/// [`settled`]: a backstop for a job that starts without any hook saying so,
/// not the cadence anything relies on.
const JOB_POLL_SETTLED: Duration = Duration::from_secs(30);

/// uids whose last scan found nothing to report while their turn was over
/// (`done`) or paused on the user (`decision`). Such a tab cannot grow a job
/// until its agent acts again, and an agent acting is a hook record — which
/// [`note_state`] turns into an unsettle — so the idle 2 s walk of `/proc` is
/// skipped while every tab is settled (see [`job_poll_due`]). A fleet of agent
/// tabs sitting finished is the resting state of the app; this is what makes
/// it cost no process-table walks.
fn settled() -> &'static Mutex<HashSet<String>> {
    static S: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Whether the timer-driven scan has anything to find: some tab whose hooks
/// have spoken is not [`settled`], or the backstop interval is up.
fn job_poll_due() -> bool {
    let last = *last_scan().lock_ok();
    let bound: Vec<String> = bindings().lock_ok().keys().cloned().collect();
    let states = states().lock_ok();
    let settled = settled().lock_ok();
    poll_due(
        last,
        bound.iter().filter(|uid| states.contains_key(*uid)).map(|uid| settled.contains(uid)),
    )
}

/// The rule of [`job_poll_due`]: look when no scan is on record or the last
/// one is older than [`JOB_POLL_SETTLED`], or when any asked-about tab (one
/// `bool` each: is it settled) is not settled.
fn poll_due(last_scan: Option<Instant>, mut settled_flags: impl Iterator<Item = bool>) -> bool {
    last_scan.is_none_or(|at| at.elapsed() >= JOB_POLL_SETTLED) || settled_flags.any(|s| !s)
}

/// uid → whether a shell of that agent's was running at the last scan.
fn jobs() -> &'static Mutex<HashMap<String, bool>> {
    static J: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    J.get_or_init(|| Mutex::new(HashMap::new()))
}

/// uid → the state its hooks last reported, so a job that starts or ends can be
/// relayed on its own, without waiting for the agent to say anything next. The
/// state is also half of what makes a running shell a BACKGROUND job (see
/// [`is_background_job`]).
fn states() -> &'static Mutex<HashMap<String, TurnState>> {
    static S: OnceLock<Mutex<HashMap<String, TurnState>>> = OnceLock::new();
    S.get_or_init(|| Mutex::new(HashMap::new()))
}

/// uid → when its agent's turn ended (the first `done` after anything else),
/// in clock ticks since boot — the unit of a process's start time
/// (`proc_table::Proc::start`) — so a shell running after the Stop can be told
/// apart: started before it, it outlived the turn; started after, it is not the
/// turn's (see [`is_background_job`]). Absent mid-turn, and where the clock
/// cannot be read (no `/proc`), which keeps the plain `done` reading.
fn turn_ends() -> &'static Mutex<HashMap<String, u64>> {
    static E: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    E.get_or_init(|| Mutex::new(HashMap::new()))
}

/// uid → the task ids of the Bash calls its agent put in the background, read
/// from the hook's `<uid>.bg` record beside the turn record (see
/// [`note_background_tasks`]). What tells a backgrounded shell from the tool
/// call the agent waits on WHILE a turn runs: Claude spells the two alike (since
/// 2.1.x neither redirects stdin), but each writes its own `tasks/<id>.output`.
fn bg_tasks() -> &'static Mutex<HashMap<String, HashSet<String>>> {
    static T: OnceLock<Mutex<HashMap<String, HashSet<String>>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The task ids a `.bg` record lists: one a line, alphanumeric (what Claude
/// mints), the last [`BG_TASKS_MAX`] at most. Anything else on a line drops it.
fn parse_bg_tasks(text: &str) -> HashSet<String> {
    let ids: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|id| !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric()))
        .collect();
    ids[ids.len().saturating_sub(BG_TASKS_MAX)..].iter().map(|id| id.to_string()).collect()
}

/// Take `uid`'s background task ids from the `.bg` record in `dir` (the
/// directory the turn record that just changed is in). Read on every turn
/// event: the hook writes the ids before the turn record that triggers this.
fn note_background_tasks(uid: &str, dir: &Path) {
    let ids = home_io::read_record(&dir.join(format!("{uid}{BG_SUFFIX}")))
        .map(|text| parse_bg_tasks(&text))
        .unwrap_or_default();
    let mut bg = bg_tasks().lock_ok();
    if ids.is_empty() {
        bg.remove(uid);
    } else {
        bg.insert(uid.to_string(), ids);
    }
}

/// The time since boot in clock ticks (`/proc/uptime` × `CLK_TCK`): the clock
/// a process's `stat` start time is read on.
#[cfg(target_os = "linux")]
fn boot_ticks_now() -> Option<u64> {
    let uptime = std::fs::read_to_string("/proc/uptime").ok()?;
    let secs: f64 = uptime.split_whitespace().next()?.parse().ok()?;
    Some((secs * crate::sysstat::clk_tck() as f64) as u64)
}

/// macOS: microseconds since the epoch, the clock `sysstat::process_start`
/// (`pbi_start_tvsec`/`usec`) reads a shell's start on (2442z).
#[cfg(target_os = "macos")]
fn boot_ticks_now() -> Option<u64> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?;
    u64::try_from(now.as_micros()).ok()
}

/// Windows: `FILETIME` now (100-ns units since 1601), the clock
/// `sysstat::process_start` (`GetProcessTimes`) reads a shell's start on.
#[cfg(target_os = "windows")]
fn boot_ticks_now() -> Option<u64> {
    const UNIX_EPOCH_AS_FILETIME: u64 = 116_444_736_000_000_000;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?;
    u64::try_from(now.as_nanos() / 100).ok().map(|t| t + UNIX_EPOCH_AS_FILETIME)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn boot_ticks_now() -> Option<u64> {
    None
}

/// Whether a shell that started at `start` (on [`boot_ticks_now`]'s clock,
/// `0` = unknown) was already running when the turn ended at `ended`. Unknown
/// on either side reads as yes: the plain `done` reading, as before the start
/// was compared.
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows", test))]
fn outlived_turn(start: u64, ended: Option<u64>) -> bool {
    start == 0 || ended.is_none_or(|end| start <= end)
}

/// When [`refresh_jobs`] last walked `/proc`.
fn last_scan() -> &'static Mutex<Option<Instant>> {
    static L: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(None))
}

/// The state `uid`'s hooks last reported, if the tab has spoken and not ended.
pub fn state_of(uid: &str) -> Option<TurnState> {
    states().lock_ok().get(uid).copied()
}

/// When the turn record at `path` was written, in milliseconds since the
/// epoch (never read through a link: the agent can write the record's folder).
fn record_written_ms(path: &Path) -> Option<u64> {
    let modified = std::fs::symlink_metadata(path).ok()?.modified().ok()?;
    modified.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

/// Record what the hooks just said about `uid`; the state it had before.
/// `Idle` is the session's end: its state and job flag go with it.
fn note_state(uid: &str, state: TurnState) -> Option<TurnState> {
    // Whatever the agent just did, the next timer tick must look again.
    settled().lock_ok().remove(uid);
    if state == TurnState::Idle {
        let prev = states().lock_ok().remove(uid);
        jobs().lock_ok().remove(uid);
        turn_ends().lock_ok().remove(uid);
        bg_tasks().lock_ok().remove(uid);
        return prev;
    }
    let mut states = states().lock_ok();
    let prev = states.insert(uid.to_string(), state);
    let mut ends = turn_ends().lock_ok();
    // The turn ends at its first `done`: a later one (Claude's idle notice, a
    // job's end re-reported) is the same finished turn, not a new end.
    if state != TurnState::Done {
        ends.remove(uid);
    } else if prev != Some(TurnState::Done) {
        match boot_ticks_now() {
            Some(now) => ends.insert(uid.to_string(), now),
            None => ends.remove(uid),
        };
    }
    prev
}

/// Whether a shell of `uid`'s agent was running at the last scan.
fn job_flag(uid: &str) -> bool {
    jobs().lock_ok().get(uid).copied().unwrap_or(false)
}

/// One scan of the tool shells the bound tabs are running, and what the change
/// is worth telling the window: `(pty, last state, job)` for every tab whose
/// flag MOVED. `except` is the tab whose own verdict the caller is emitting in
/// the same breath — its flag is updated, its event left to the caller. A tab
/// whose hooks have said nothing yet is skipped: there is no state to carry the
/// flag on. A scan younger than [`JOB_SCAN_MAX_AGE`] is reused as it stands.
fn refresh_jobs(except: Option<&str>) -> Vec<(String, TurnState, bool)> {
    {
        let mut last = last_scan().lock_ok();
        if last.is_some_and(|at| at.elapsed() < JOB_SCAN_MAX_AGE) {
            return Vec::new();
        }
        *last = Some(Instant::now());
    }
    let bound: Vec<(String, String)> = bindings()
        .lock_ok()
        .iter()
        .map(|(uid, pty)| (uid.clone(), pty.clone()))
        .collect();
    let states = states().lock_ok();
    // Only a tab whose hooks have spoken can be asked about: the state is what
    // tells a backgrounded shell from the tool call the agent is waiting on, and
    // a tab with no state has no event to carry a flag on either.
    let want: HashMap<&str, TurnState> = bound
        .iter()
        .filter_map(|(uid, _)| states.get(uid).map(|state| (uid.as_str(), *state)))
        .collect();
    // A scan that can settle a tab (its turn is over, it has no job on record
    // and is not settled yet) walks the table fresh: a shared table up to
    // `JOB_SCAN_MAX_AGE` old can predate a shell the agent started just before
    // its turn ended, and settling on that would hide the job until the
    // `JOB_POLL_SETTLED` backstop. Other scans reuse a recent walk (a job on
    // record is re-checked alive either way).
    let unsettled_done: Vec<&str> = {
        let settled = settled().lock_ok();
        want.iter()
            .filter(|(uid, state)| {
                matches!(state, TurnState::Done | TurnState::Decision) && !settled.contains(**uid)
            })
            .map(|(uid, _)| *uid)
            .collect()
    };
    let may_settle = {
        let jobs = jobs().lock_ok();
        unsettled_done.iter().any(|uid| !jobs.get(*uid).copied().unwrap_or(false))
    };
    let max_age = if may_settle { Duration::ZERO } else { JOB_SCAN_MAX_AGE };
    let ends = turn_ends().lock_ok().clone();
    let bg = bg_tasks().lock_ok().clone();
    let live = tool_shell_uids(&want, &ends, &bg, max_age);
    let mut jobs = jobs().lock_ok();
    let mut out = Vec::new();
    for (uid, pty) in &bound {
        let running = live.contains(uid.as_str());
        // A tab first seen without a job has nothing to announce: absent and
        // `false` are the same statement, and only a transition is news.
        let moved = jobs.insert(uid.clone(), running).unwrap_or(false) != running;
        if !moved || except == Some(uid.as_str()) {
            continue;
        }
        if let Some(state) = states.get(uid) {
            out.push((pty.clone(), *state, running));
        }
    }
    // A tab that is gone takes its flag with it (`on_tab_gone` does the same for
    // one closed between scans).
    jobs.retain(|uid, _| want.contains_key(uid.as_str()));
    // Settle every tab this scan cleared whose agent is not mid-turn. Taken
    // while `states` is still held, so a record noted after the walk (which
    // unsettles) cannot be overwritten by this scan's stale verdict.
    let mut settled = settled().lock_ok();
    settled.retain(|uid| want.contains_key(uid.as_str()));
    for (uid, state) in &want {
        if !live.contains(*uid) && matches!(state, TurnState::Done | TurnState::Decision) {
            settled.insert((*uid).to_string());
        } else {
            settled.remove(*uid);
        }
    }
    out
}

/// Shells a tool call runs in. A background job is one of these, never one of
/// the agent's other long-lived children (an MCP server, Codex's code-mode host).
#[cfg(any(target_os = "linux", target_os = "macos", test))]
const SHELL_COMMS: &[&str] = &["bash", "sh", "dash", "zsh", "fish", "ksh", "mksh"];

/// Whether a process is a shell the agent started for a tool call: a shell
/// running Claude Code's Bash-tool wrapper (it sources the CLI's shell
/// snapshot), or a shell whose parent is Codex (or its sandbox helper, whose
/// 15-byte `comm` still starts with `codex`). The tab's launcher shell
/// (`bash -c 'claude' …`, the fence's launch script) is neither.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn is_agent_tool_shell(comm: &str, cmdline: &str, parent_comm: &str) -> bool {
    SHELL_COMMS.contains(&comm)
        && (cmdline.contains("/shell-snapshots/snapshot-") || parent_comm.starts_with("codex"))
}

/// How Claude Code's Bash tool spells "and don't wait for it": the backgrounded
/// command is the only one whose wrapper redirects stdin, so the eval'd string
/// is followed by `< /dev/null` before the wrapper's trailing `pwd -P`. A
/// foreground call has the two adjacent. Measured against a running tab
/// (2026-09-20), both jobs and tool calls, and matched as that whole seam so a
/// `< /dev/null` INSIDE the command (which lands before the closing quote)
/// cannot be mistaken for it.
/// Claude 2.1.300 no longer writes it (measured 2026-10-15): a backgrounded
/// call is spelled like any other and is known by its task instead
/// ([`bg_tasks`]). Kept for the Claude versions that still do.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
const CLAUDE_BACKGROUND_SEAM: &str = "' < /dev/null && pwd -P >|";

/// Whether a tool shell that is running is one the agent put in the BACKGROUND
/// — the thing worth its own mark — rather than the tool call it is sitting and
/// waiting on. Two readings, and either is enough:
///
///  - the turn is over (`done`) and the shell was already running when it
///    ended (`outlived`, see [`outlived_turn`]): it outlived the turn, which is
///    the definition of a background job and the reading this started as. It is
///    also the net under the other one: no wrapper spelling can betray it. A
///    shell started AFTER the Stop is not the turn's: it is a tool call a
///    background subagent (or the agent, woken by a task notification) is
///    waiting on, and counting it lit the tab's command mark for each such
///    call and dropped it a moment later.
///  - Claude says so — the only reading that can tell the two apart WHILE a
///    turn runs, which is what makes the "agent and a command at once" mark
///    possible. Either the shell writes to the output file of a task the hook
///    recorded as backgrounded (`task`, see [`bg_tasks`]; Linux), or, from a
///    Claude that still spells it so, its wrapper redirects stdin
///    ([`CLAUDE_BACKGROUND_SEAM`]).
///
/// Codex has neither, so a background exec of its own is only seen once its
/// turn ends. Better that than every `bash -lc` it waits on reading as a job.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn is_background_job(cmdline: &str, state: TurnState, outlived: bool, task: bool) -> bool {
    (state == TurnState::Done && outlived) || task || cmdline.contains(CLAUDE_BACKGROUND_SEAM)
}

/// Whether the shell `pid` is the body of one of `tasks`: its stdout or stderr
/// is that task's `tasks/<id>.output`, the file Claude gives every Bash call.
/// Read through `/proc/<pid>/fd` (the same access its `environ` already takes);
/// only the file's name and folder are looked at, so a fenced shell's path,
/// seen from outside its mount namespace, still answers.
#[cfg(target_os = "linux")]
fn writes_task_output(pid: u32, tasks: &HashSet<String>) -> bool {
    [1, 2].iter().any(|fd| {
        std::fs::read_link(Path::new("/proc").join(pid.to_string()).join("fd").join(fd.to_string()))
            .ok()
            .is_some_and(|target| is_task_output(&target, tasks))
    })
}

/// Whether `path` is `…/tasks/<id>.output` for an id in `tasks`.
#[cfg(any(target_os = "linux", test))]
fn is_task_output(path: &Path, tasks: &HashSet<String>) -> bool {
    path.parent().and_then(Path::file_name).is_some_and(|dir| dir == "tasks")
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".output"))
            .is_some_and(|id| tasks.contains(id))
}

/// The tab uid a NUL-separated environment block belongs to, if it sets one.
#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn environ_uid(environ: &[u8]) -> Option<String> {
    crate::services::proc_table::environ_tab_uid(environ)
}

/// Which of the tabs in `want` (uid → the state its hooks last reported) have a
/// BACKGROUND job of their agent's running right now — one look at the process
/// table for the whole fleet, since a walk per tab is the same work repeated.
/// What counts as backgrounded, rather than a tool call the agent is waiting
/// on, is [`is_background_job`].
///
/// The PTY's process tree cannot answer this — an agent tab runs under tmux, so
/// the agent hangs off the tmux server, not the tab's PTY — but every process
/// under the tab inherits `TABTIVITY_TAB_UID`, fenced ones included (bubblewrap
/// moves the pid namespace, not the owner, so the host still reads their
/// environ). Linux reads `/proc`, through the shared table
/// (`services::proc_table`): a snapshot no older than `max_age` (see
/// [`refresh_jobs`]), each shell's environment read once in its life, and
/// each match checked alive before it counts — a shell that ended since the
/// walk is no job. macOS walks its own table through `sysstat` (below);
/// Windows reads each shell's PEB (below). A contained agent's shells belong to the
/// container's user and a remote one's live on its host, so those report none
/// either.
#[cfg(target_os = "linux")]
fn tool_shell_uids(
    want: &HashMap<&str, TurnState>,
    ends: &HashMap<String, u64>,
    bg: &HashMap<String, HashSet<String>>,
    max_age: Duration,
) -> std::collections::HashSet<String> {
    use crate::services::proc_table;
    let mut out = std::collections::HashSet::new();
    if want.is_empty() {
        return out;
    }
    let table = proc_table::snapshot_within(max_age);
    for proc_ in table.procs() {
        // `comm` first: it comes with the table, and only shells go on to have
        // their environment read.
        if !SHELL_COMMS.contains(&proc_.comm.as_str()) {
            continue;
        }
        let Some(uid) = proc_table::tab_uid(proc_) else { continue };
        let Some(state) = want.get(uid.as_str()) else { continue };
        if out.contains(&uid) {
            continue;
        }
        let cmdline = crate::sysstat::cmdline(proc_.pid).unwrap_or_default();
        let parent_comm = table.get(proc_.ppid).map(|p| p.comm.as_str()).unwrap_or_default();
        if !is_agent_tool_shell(&proc_.comm, &cmdline, parent_comm) {
            continue;
        }
        let task = bg.get(&uid).is_some_and(|tasks| writes_task_output(proc_.pid, tasks));
        if is_background_job(&cmdline, *state, outlived_turn(proc_.start, ends.get(&uid).copied()), task)
            && proc_table::alive(proc_)
        {
            out.insert(uid);
        }
    }
    out
}

/// How [`background_job_uids`] reads a process: its `comm` and parent pid, its
/// environment block (NUL-separated, consulted only for the tab-id variable)
/// and its command line. One per OS; a fake table in the tests.
#[cfg(any(target_os = "macos", test))]
trait ProcProbe {
    fn comm_ppid(&self, pid: u32) -> Option<(String, u32)>;
    fn environ(&self, pid: u32) -> Option<Vec<u8>>;
    fn cmdline(&self, pid: u32) -> Option<String>;
    /// When `pid` started, on [`boot_ticks_now`]'s clock; `0` = unknown.
    fn start(&self, pid: u32) -> u64;
}

/// The walk behind [`tool_shell_uids`], over whatever process table `probe`
/// reads: shells only (a `comm` read is cheap, and only shells go on to have
/// their environment read), then the tab id from the environment, then the
/// tool-shell and background tests.
#[cfg(any(target_os = "macos", test))]
fn background_job_uids(
    want: &HashMap<&str, TurnState>,
    ends: &HashMap<String, u64>,
    pids: impl IntoIterator<Item = u32>,
    probe: &impl ProcProbe,
) -> std::collections::HashSet<String> {
    let mut out = std::collections::HashSet::new();
    if want.is_empty() {
        return out;
    }
    for pid in pids {
        let Some((comm, ppid)) = probe.comm_ppid(pid) else { continue };
        if !SHELL_COMMS.contains(&comm.as_str()) {
            continue;
        }
        let Some(environ) = probe.environ(pid) else { continue };
        let Some(uid) = environ_uid(&environ) else { continue };
        let Some(state) = want.get(uid.as_str()) else { continue };
        if out.contains(&uid) {
            continue;
        }
        let cmdline = probe.cmdline(pid).unwrap_or_default();
        let parent_comm = probe.comm_ppid(ppid).map(|(c, _)| c).unwrap_or_default();
        // As on Linux (2442z): a shell started after the Stop is a tool call
        // something woken later waits on, not the turn's background job.
        let outlived = outlived_turn(probe.start(pid), ends.get(&uid).copied());
        if is_agent_tool_shell(&comm, &cmdline, &parent_comm) && is_background_job(&cmdline, *state, outlived, false) {
            out.insert(uid);
        }
    }
    out
}

/// macOS: no shared table (`proc_table` is Linux-only), so `max_age` is moot;
/// the pid list and parents from `sysstat::parent_map` (one
/// `proc_listallpids` walk), `comm` from `pbi_comm`, and the tab id from the
/// environment half of the `KERN_PROCARGS2` buffer — the part
/// `sysstat::parse_procargs2` refuses to read for the monitor. Only the one
/// `*_TAB_UID=` match is taken from it ([`environ_uid`]); nothing else of the
/// environment is kept, logged or surfaced. Only the user's own processes
/// answer, which is every tab's.
#[cfg(target_os = "macos")]
fn tool_shell_uids(
    want: &HashMap<&str, TurnState>,
    ends: &HashMap<String, u64>,
    _bg: &HashMap<String, HashSet<String>>,
    _max_age: Duration,
) -> std::collections::HashSet<String> {
    struct Proc(HashMap<u32, u32>);
    impl ProcProbe for Proc {
        fn comm_ppid(&self, pid: u32) -> Option<(String, u32)> {
            Some((crate::sysstat::comm(pid)?, *self.0.get(&pid)?))
        }
        fn environ(&self, pid: u32) -> Option<Vec<u8>> {
            let raw = crate::sysstat::procargs2_raw(pid)?;
            Some(crate::sysstat::procargs2_env(&raw).to_vec())
        }
        fn cmdline(&self, pid: u32) -> Option<String> {
            crate::sysstat::cmdline(pid)
        }
        fn start(&self, pid: u32) -> u64 {
            crate::sysstat::process_start(pid).unwrap_or(0)
        }
    }
    if want.is_empty() {
        return std::collections::HashSet::new();
    }
    let probe = Proc(crate::sysstat::parent_map());
    let pids: Vec<u32> = probe.0.keys().copied().collect();
    background_job_uids(want, ends, pids, &probe)
}

/// The shells a tool call runs in on Windows, by image name without `.exe`:
/// Git Bash for Claude's Bash tool (its `bin\bash.exe` and the `usr\bin` one
/// it starts), the `cmd` → `powershell` pair of its PowerShell tool, and
/// whichever of them Codex uses.
#[cfg(any(target_os = "windows", test))]
const WIN_SHELL_EXES: &[&str] = &["bash", "sh", "cmd", "powershell", "pwsh"];

/// An image name as [`WIN_SHELL_EXES`] spells it: lowercase, no `.exe`.
#[cfg(any(target_os = "windows", test))]
fn win_exe_stem(name: &str) -> String {
    let lower = name.to_ascii_lowercase();
    lower.strip_suffix(".exe").map(str::to_string).unwrap_or(lower)
}

/// Whether a Windows process is a shell its agent started for a tool call:
/// Claude's Bash tool (sources the CLI's shell snapshot, as on POSIX), its
/// PowerShell tool (handed its script through `CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT`,
/// measured on Claude 2.1.326), or a shell whose parent is Codex. Tabtivity's own
/// session hook, which Codex starts as a PowerShell too, is none of them.
#[cfg(any(target_os = "windows", test))]
fn is_win_tool_shell(exe: &str, cmdline: &str, parent_exe: &str) -> bool {
    WIN_SHELL_EXES.contains(&exe)
        && !cmdline.contains(crate::brand::SESSION_HOOK_PS1)
        && (cmdline.contains("/shell-snapshots/snapshot-")
            || cmdline.contains("CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT")
            || parent_exe.starts_with("codex"))
}

/// Whether a Windows command line writes to the output file of one of `tasks`
/// (`…\tasks\<id>.output`): Claude's PowerShell tool redirects there in the
/// command line itself, so a call the hook recorded as backgrounded is known
/// mid-turn. Its Bash tool does not (its output goes through a pipe), and
/// writes the stdin seam POSIX reads (`CLAUDE_BACKGROUND_SEAM`) on every call,
/// foreground too — so a backgrounded Bash call is known once it outlives the
/// turn.
#[cfg(any(target_os = "windows", test))]
fn win_cmdline_writes_task(cmdline: &str, tasks: &HashSet<String>) -> bool {
    tasks.iter().any(|id| {
        cmdline.contains(&format!("tasks\\{id}.output")) || cmdline.contains(&format!("tasks/{id}.output"))
    })
}

/// The walk behind Windows' [`tool_shell_uids`], over a process table `procs`
/// (`(pid, ppid, image name)`) and the readers of a process's command line +
/// environment (`params`) and start (`start`, `0` = unknown). Shells only:
/// only they have their PEB read.
#[cfg(any(target_os = "windows", test))]
fn win_background_job_uids(
    want: &HashMap<&str, TurnState>,
    ends: &HashMap<String, u64>,
    bg: &HashMap<String, HashSet<String>>,
    procs: &[(u32, u32, String)],
    params: impl Fn(u32) -> Option<(String, Vec<u8>)>,
    start: impl Fn(u32) -> u64,
) -> HashSet<String> {
    let mut out = HashSet::new();
    if want.is_empty() {
        return out;
    }
    let exe_of: HashMap<u32, String> = procs.iter().map(|(pid, _, name)| (*pid, win_exe_stem(name))).collect();
    for (pid, ppid, _) in procs {
        let Some(exe) = exe_of.get(pid) else { continue };
        if !WIN_SHELL_EXES.contains(&exe.as_str()) {
            continue;
        }
        let Some((cmdline, environ)) = params(*pid) else { continue };
        let Some(uid) = environ_uid(&environ) else { continue };
        let Some(state) = want.get(uid.as_str()) else { continue };
        if out.contains(&uid) {
            continue;
        }
        let parent_exe = exe_of.get(ppid).map(String::as_str).unwrap_or_default();
        if !is_win_tool_shell(exe, &cmdline, parent_exe) {
            continue;
        }
        let task = bg.get(&uid).is_some_and(|tasks| win_cmdline_writes_task(&cmdline, tasks));
        let outlived = outlived_turn(start(*pid), ends.get(&uid).copied());
        if (*state == TurnState::Done && outlived) || task {
            out.insert(uid);
        }
    }
    out
}

/// Windows: one ToolHelp walk, then each shell's command line and environment
/// from its PEB (`sysstat::process_params`) — the tab id is in the
/// environment, as on POSIX. Only the user's own processes answer, which is
/// every tab's; a contained or remote agent's shells are not on this table.
#[cfg(target_os = "windows")]
fn tool_shell_uids(
    want: &HashMap<&str, TurnState>,
    ends: &HashMap<String, u64>,
    bg: &HashMap<String, HashSet<String>>,
    _max_age: Duration,
) -> HashSet<String> {
    if want.is_empty() {
        return HashSet::new();
    }
    let procs = crate::sysstat::process_list();
    win_background_job_uids(want, ends, bg, &procs, crate::sysstat::process_params, |pid| {
        crate::sysstat::process_start(pid).unwrap_or(0)
    })
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn tool_shell_uids(
    _want: &HashMap<&str, TurnState>,
    _ends: &HashMap<String, u64>,
    _bg: &HashMap<String, HashSet<String>>,
    _max_age: Duration,
) -> std::collections::HashSet<String> {
    std::collections::HashSet::new()
}

/// Watch the live-sessions tree for turn records and relay each write as an
/// `agent-turn` event. Runs for the app's lifetime on its own thread; a watcher
/// that cannot be created only costs the hook path (the activity store falls
/// back to its byte heuristic), so failures are logged and swallowed.
/// How much of a Codex rollout's end [`settle_codex_turn`] reads. The line it
/// looks for — a turn that ended on an error — carries no reply, so it is
/// small; a turn ended normally is the `Stop` hook's to report anyway.
const CODEX_ROLLOUT_TAIL: u64 = 64 * 1024;
/// How far a turn record's write may trail the rollout's end of the turn and
/// still belong to it: the hook's write and Codex's own line race by a few ms.
const CODEX_END_SLACK_MS: i64 = 2_000;
/// How often a session id whose rollout was not found is looked up again.
const CODEX_ROLLOUT_RETRY: Duration = Duration::from_secs(30);

/// The epoch milliseconds the last turn in a Codex rollout's `tail` ended, when
/// its last turn event is that end (`task_complete`). Codex 0.169.0 ends a turn
/// without firing its `Stop` hook when the turn fails on the API — a usage
/// limit (`codex_error_info: "usage_limit_exceeded"`) ends it at once — and
/// records the end only there (probed offline with
/// `scripts/verify-cli/codex/turn_hooks.py … usage`). A `task_started` after
/// it is a new turn; an aborted turn (`turn_aborted`, an interrupt) is not
/// taken as finished. A line cut by the tail's start does not parse and is
/// skipped.
pub fn codex_rollout_turn_end(tail: &str) -> Option<i64> {
    use serde_json::Value;
    for line in tail.lines().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("type").and_then(Value::as_str) != Some("event_msg") {
            continue;
        }
        match v.pointer("/payload/type").and_then(Value::as_str) {
            Some("task_complete") => {
                let stamp = v
                    .get("timestamp")
                    .and_then(Value::as_str)
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|t| t.timestamp_millis());
                let completed = v.pointer("/payload/completed_at").and_then(Value::as_i64).map(|s| s.saturating_mul(1000));
                return stamp.or(completed);
            }
            Some("task_started") | Some("turn_aborted") => return None,
            _ => {}
        }
    }
    None
}

/// What [`settle_codex_turn`] remembers per uid: the rollout found for its
/// session id (or when it last looked and found none), and the rollout's
/// length when it was last read, so an unchanged file is not read again.
struct CodexRollout {
    sid: String,
    path: Option<PathBuf>,
    looked: Instant,
    read_len: Option<u64>,
}

fn codex_rollouts() -> &'static Mutex<HashMap<String, CodexRollout>> {
    static R: OnceLock<Mutex<HashMap<String, CodexRollout>>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(HashMap::new()))
}

/// uids of the bound tabs that run Codex ([`watch_codex_rollout`]).
fn codex_uids() -> &'static Mutex<HashSet<String>> {
    static U: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    U.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Mark the bound tab `uid` as a local Codex: while its turn record says a
/// turn is in flight, the watcher's poll asks its rollout whether the turn
/// ended without a `Stop` ([`settle_codex_turn`]).
pub fn watch_codex_rollout(uid: &str) {
    if valid_uid(uid) {
        codex_uids().lock_ok().insert(uid.to_string());
    }
}

fn forget_codex(uid: &str) {
    codex_uids().lock_ok().remove(uid);
    codex_rollouts().lock_ok().remove(uid);
}

/// Write `done` over a Codex tab's in-flight turn record when its rollout says
/// the turn already ended — the end Codex reports with no `Stop` hook (see
/// [`codex_rollout_turn_end`]). Without it the record kept `working` until the
/// next turn, so a prompt scheduled for after a usage-limit stop never found
/// the tab idle and was recorded as missed. The record is written the way the
/// hook writes it (`done <epoch secs>`), in whichever of the root's and the
/// project slice's copies is in flight, and the async-question record beside
/// it goes, as on a `Stop`: the window's watcher and the Mobile sidecar's
/// scheduler both read the record, so both see the end. The slice is
/// agent-writable, so every write goes through a directory handle. Returns
/// whether it wrote.
pub fn settle_codex_turn(live_root: &Path, uid: &str, project_id: Option<&str>, sessions_root: &Path) -> bool {
    if !valid_uid(uid) {
        return false;
    }
    let mut dirs = vec![String::new()];
    if let Some(pid) = project_id {
        dirs.push(format!("{}/", crate::storage::project_key(pid)));
    }
    let in_flight: Vec<(String, i64)> = dirs
        .into_iter()
        .filter_map(|dir| {
            let path = live_root.join(format!("{dir}{uid}{TURN_SUFFIX}"));
            let state = home_io::read_record(&path).and_then(|text| parse_turn_record(&text))?;
            matches!(state, TurnState::Working | TurnState::Decision)
                .then(|| record_written_ms(&path).map(|ms| (dir, ms as i64)))
                .flatten()
        })
        .collect();
    let Some(written) = in_flight.iter().map(|(_, ms)| *ms).max() else {
        return false;
    };
    // The session id sits beside the record it was written with.
    let Some(sid) = in_flight.iter().find_map(|(dir, _)| {
        crate::services::agent_session::read_live_session_in(&live_root.join(dir.trim_end_matches('/')), uid)
    }) else {
        return false;
    };
    let path = {
        let mut cache = codex_rollouts().lock_ok();
        let stale = cache.get(uid).is_none_or(|c| c.sid != sid || (c.path.is_none() && c.looked.elapsed() >= CODEX_ROLLOUT_RETRY));
        if stale {
            let path = crate::services::agent_session::codex_session_log(sessions_root, &sid);
            cache.insert(uid.to_string(), CodexRollout { sid: sid.clone(), path, looked: Instant::now(), read_len: None });
        }
        match cache.get(uid).and_then(|c| c.path.clone()) {
            Some(path) => path,
            None => return false,
        }
    };
    let Some(mut file) = home_io::open_regular(&path) else {
        return false;
    };
    let Some(len) = file.metadata().ok().map(|m| m.len()) else {
        return false;
    };
    if codex_rollouts().lock_ok().get(uid).and_then(|c| c.read_len) == Some(len) {
        return false;
    }
    let tail = {
        use std::io::{Read, Seek, SeekFrom};
        let mut bytes = Vec::new();
        if file.seek(SeekFrom::Start(len.saturating_sub(CODEX_ROLLOUT_TAIL))).is_err()
            || file.take(CODEX_ROLLOUT_TAIL).read_to_end(&mut bytes).is_err()
        {
            return false;
        }
        String::from_utf8_lossy(&bytes).into_owned()
    };
    let ended = codex_rollout_turn_end(&tail).is_some_and(|end| end + CODEX_END_SLACK_MS >= written);
    // An unchanged rollout says the same next time — unless the write below
    // fails, which the next poll tries again.
    let remember = |c: &mut HashMap<String, CodexRollout>| {
        if let Some(c) = c.get_mut(uid) {
            c.read_len = Some(len);
        }
    };
    if !ended {
        remember(&mut codex_rollouts().lock_ok());
        return false;
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut wrote = false;
    for (dir, _) in &in_flight {
        if let Some(ask) = home_io::HomeFile::open_existing(live_root, &format!("{dir}{uid}{ASK_SUFFIX}")) {
            let _ = ask.remove();
        }
        if let Some(record) = home_io::HomeFile::open(live_root, &format!("{dir}{uid}{TURN_SUFFIX}")) {
            wrote |= record.write(format!("done {secs}").as_bytes()).is_ok();
        }
    }
    if wrote {
        remember(&mut codex_rollouts().lock_ok());
    }
    wrote
}

/// [`settle_codex_turn`] for every bound Codex tab this run whose hooks last
/// said a turn is in flight: the watcher's poll, on its own thread.
fn settle_codex_turns() {
    let codex: Vec<String> = codex_uids().lock_ok().iter().cloned().collect();
    if codex.is_empty() {
        return;
    }
    let tabs: Vec<(String, Option<String>)> = {
        let states = states().lock_ok();
        let projects = bound_projects().lock_ok();
        codex
            .into_iter()
            .filter(|uid| matches!(states.get(uid), Some(TurnState::Working | TurnState::Decision)))
            .map(|uid| {
                let project = projects.get(&uid).cloned();
                (uid, project)
            })
            .collect()
    };
    let root = live_sessions_dir();
    for (uid, project) in tabs {
        let sessions = crate::services::agent_session::codex_sessions_root(project.as_deref());
        settle_codex_turn(&root, &uid, project.as_deref(), &sessions);
    }
}

pub fn start(ctx: CoreCtx) {
    std::thread::spawn(move || {
        use notify::{RecursiveMode, Watcher};
        use std::sync::mpsc::RecvTimeoutError;
        let root = live_sessions_dir();
        if let Err(e) = std::fs::create_dir_all(&root) {
            eprintln!("agent_turn: create {}: {e}", root.display());
            return;
        }
        let (tx, rx) = std::sync::mpsc::channel::<PathBuf>();
        let mut watcher = match notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(ev) = res else { return };
            if !(ev.kind.is_create() || ev.kind.is_modify()) {
                return;
            }
            for p in ev.paths {
                if p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| {
                        n.ends_with(TURN_SUFFIX) || n.ends_with(LIVE_SOURCE_SUFFIX) || n.ends_with(LIVE_MODE_SUFFIX)
                    })
                {
                    let _ = tx.send(p);
                }
            }
        }) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("agent_turn: watcher: {e}");
                return;
            }
        };
        if let Err(e) = watcher.watch(&root, RecursiveMode::Recursive) {
            eprintln!("agent_turn: watch {}: {e}", root.display());
            return;
        }
        let emit = |id: String, state: TurnState, job: bool, replay: bool, async_ask: bool| {
            ctx.emit(TURN_EVENT, TurnPayload { id, state: state.as_str(), job, replay, async_ask });
        };
        // Keep the watcher alive for as long as events flow; the loop ends only
        // when the sender side is dropped, i.e. never before the app exits. The
        // timeout is the tool-shell poll, which costs nothing while no tab is
        // bound.
        let mut last_settle = Instant::now();
        loop {
            // Whichever arm woke the loop: any tab's record writes restart
            // `recv_timeout`'s clock, so a busy neighbour must not keep a
            // declined question's `decision` from being retired.
            if settle_due(&mut last_settle, Instant::now()) {
                settle_claude_turns();
            }
            match rx.recv_timeout(JOB_POLL) {
                Ok(path) => {
                    // A source record says how the session rolled (a `/clear`,
                    // a `/resume`); it carries no turn state.
                    if let Some((id, source, resume)) = resolve_roll_event(&path) {
                        ctx.emit(ROLL_EVENT, RollPayload { id, source, resume });
                        continue;
                    }
                    if let Some((id, mode)) = resolve_mode_event(&path) {
                        ctx.emit(MODE_EVENT, ModePayload { id, mode });
                        continue;
                    }
                    if let (Some((id, state)), Some(uid)) = (resolve_event(&path), uid_of(&path)) {
                        let prev = note_state(&uid, state);
                        // A turn's edges are checkpointed (`services::checkpoints`),
                        // queued on its folder's worker: no lock is held here.
                        crate::services::checkpoints::on_turn(&uid, prev, state, record_written_ms(&path));
                        if let Some(dir) = path.parent() {
                            note_background_tasks(&uid, dir);
                        }
                        // The flag beside a brand-new verdict is this moment's,
                        // not the last poll's: a `done` lands the instant the
                        // agent's last tool finished, and a job that ended with
                        // it must not be reported as still running.
                        for (pty, st, job) in refresh_jobs(Some(&uid)) {
                            emit(pty, st, job, true, false);
                        }
                        let async_ask = state == TurnState::Decision && home_io::read_record(&path).is_some_and(|text| record_asks_async(&text));
                        emit(id, state, job_flag(&uid), false, async_ask);
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if !job_poll_due() {
                        continue;
                    }
                    // A record this writes comes back through the watcher.
                    settle_codex_turns();
                    for (pty, st, job) in refresh_jobs(None) {
                        emit(pty, st, job, true, false);
                    }
                }
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        drop(watcher);
    });
}

// ── A Claude question or approval declined with Esc ───────────────────────────
//
// Claude fires no hook when the user declines an `AskUserQuestion` or a tool
// approval (probed on 2.1.326/2.1.327, `tui_ask_esc` / `tui_bash`): the turn
// record keeps saying `decision` until the next prompt. What it does write, at
// once, is the user record `[Request interrupted by user for tool use]` into
// the session's transcript. While a local Claude tab's record reads `decision`,
// the watcher's poll reads the transcript's tail for that notice.

/// How much of a Claude transcript's end [`settle_claude_turn`] reads. The
/// notice is small and the last thing written but a few bookkeeping lines;
/// the big lines (a prompt snapshot) come before it.
const CLAUDE_TAIL: u64 = 64 * 1024;
/// How often a session id whose transcript was not found is looked up again.
const CLAUDE_LOG_RETRY: Duration = Duration::from_secs(30);
/// The user record Claude writes when a tool approval or question is declined.
/// A plain Esc mid-turn writes `[Request interrupted by user]` instead, which
/// does not end a `decision`; neither does feedback on a rejection.
const CLAUDE_TOOL_NOTICE: &str = "[Request interrupted by user for tool use]";

/// When the user declined the call Claude was waiting on, per the transcript's
/// `tail`: the epoch milliseconds of the newest `[Request interrupted by user
/// for tool use]` notice, provided no tool call follows it (a call after it is
/// the turn going on). A subagent's (`isSidechain`) and a meta record are
/// stepped over, and so is a line cut by the tail's start.
fn claude_tool_declined_at(tail: &str) -> Option<i64> {
    use serde_json::Value;
    for line in tail.lines().rev() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true)
            || v.get("isMeta").and_then(Value::as_bool) == Some(true)
        {
            continue;
        }
        match v.get("type").and_then(Value::as_str) {
            Some("assistant") => {
                let calls = v
                    .pointer("/message/content")
                    .and_then(Value::as_array)
                    .is_some_and(|blocks| blocks.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("tool_use")));
                if calls {
                    return None;
                }
            }
            Some("user") => {
                let text = match v.pointer("/message/content") {
                    Some(Value::String(text)) => Some(text.as_str()),
                    Some(Value::Array(blocks)) => match blocks.as_slice() {
                        [block] if block.get("type").and_then(Value::as_str) == Some("text") => {
                            block.get("text").and_then(Value::as_str)
                        }
                        _ => None,
                    },
                    _ => None,
                };
                if text.is_some_and(|t| t.trim() == CLAUDE_TOOL_NOTICE) {
                    return v
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                        .map(|t| t.timestamp_millis());
                }
            }
            _ => {}
        }
    }
    None
}

/// What [`settle_claude_turn`] remembers per uid: the transcript found for its
/// session id (or when it last looked and found none), and the file's length
/// when it was last read, so an unchanged file is not read again.
struct ClaudeLog {
    sid: String,
    path: Option<PathBuf>,
    looked: Instant,
    read_len: Option<u64>,
}

fn claude_logs() -> &'static Mutex<HashMap<String, ClaudeLog>> {
    static L: OnceLock<Mutex<HashMap<String, ClaudeLog>>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(HashMap::new()))
}

/// uids of the bound tabs that run a local Claude ([`watch_claude_transcript`]).
fn claude_uids() -> &'static Mutex<HashSet<String>> {
    static U: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    U.get_or_init(|| Mutex::new(HashSet::new()))
}

/// Mark the bound tab `uid` as a local Claude: while its turn record says
/// `decision`, the watcher's poll asks its transcript whether the question or
/// approval was declined ([`settle_claude_turn`]).
pub fn watch_claude_transcript(uid: &str) {
    if valid_uid(uid) {
        claude_uids().lock_ok().insert(uid.to_string());
    }
}

fn forget_claude(uid: &str) {
    claude_uids().lock_ok().remove(uid);
    claude_logs().lock_ok().remove(uid);
}

/// Write `done` over a Claude tab's `decision` record when its transcript says
/// the call it waited on was declined after the record was written — the end
/// Claude reports with no hook. `done`, not `working`: the turn is over (the
/// frontend keeps its own "interrupted" mark from the Esc). Only `decision`
/// is settled; an answer is `PostToolUse`'s to report, and a rejection with
/// feedback or "Chat about this" writes no such notice, so it stays as it is.
/// The record is written the way the hook writes it (`done <epoch secs>`), in
/// whichever of the root's and the project slice's copies reads `decision`,
/// through a directory handle (the slice is agent-writable). The transcript is
/// agent-written too: it is opened without following links and only its tail
/// is read. `projects_root` is the scope's `<home>/.claude/projects`. Returns
/// whether it wrote.
pub fn settle_claude_turn(live_root: &Path, uid: &str, project_id: Option<&str>, projects_root: &Path) -> bool {
    if !valid_uid(uid) {
        return false;
    }
    let mut dirs = vec![String::new()];
    if let Some(pid) = project_id {
        dirs.push(format!("{}/", crate::storage::project_key(pid)));
    }
    let asking: Vec<(String, i64)> = dirs
        .into_iter()
        .filter_map(|dir| {
            let path = live_root.join(format!("{dir}{uid}{TURN_SUFFIX}"));
            let state = home_io::read_record(&path).and_then(|text| parse_turn_record(&text))?;
            (state == TurnState::Decision).then(|| record_written_ms(&path).map(|ms| (dir, ms as i64))).flatten()
        })
        .collect();
    let Some(written) = asking.iter().map(|(_, ms)| *ms).max() else {
        return false;
    };
    // The session id sits beside the record it was written with.
    let Some(sid) = asking.iter().find_map(|(dir, _)| {
        crate::services::agent_session::read_live_session_in(&live_root.join(dir.trim_end_matches('/')), uid)
    }) else {
        return false;
    };
    let path = {
        let mut cache = claude_logs().lock_ok();
        let stale = cache.get(uid).is_none_or(|c| c.sid != sid || (c.path.is_none() && c.looked.elapsed() >= CLAUDE_LOG_RETRY));
        if stale {
            let path = crate::services::agent_session::claude_session_log(projects_root, &sid);
            cache.insert(uid.to_string(), ClaudeLog { sid: sid.clone(), path, looked: Instant::now(), read_len: None });
        }
        match cache.get(uid).and_then(|c| c.path.clone()) {
            Some(path) => path,
            None => return false,
        }
    };
    let Some(mut file) = home_io::open_regular(&path) else {
        return false;
    };
    let Some(len) = file.metadata().ok().map(|m| m.len()) else {
        return false;
    };
    if claude_logs().lock_ok().get(uid).and_then(|c| c.read_len) == Some(len) {
        return false;
    }
    let tail = {
        use std::io::{Read, Seek, SeekFrom};
        let mut bytes = Vec::new();
        if file.seek(SeekFrom::Start(len.saturating_sub(CLAUDE_TAIL))).is_err()
            || file.take(CLAUDE_TAIL).read_to_end(&mut bytes).is_err()
        {
            return false;
        }
        String::from_utf8_lossy(&bytes).into_owned()
    };
    // An unchanged transcript says the same next time — unless the write below
    // fails, which the next poll tries again.
    let remember = || {
        if let Some(c) = claude_logs().lock_ok().get_mut(uid) {
            c.read_len = Some(len);
        }
    };
    // Strictly newer: a notice from an earlier question of the same turn
    // belongs to that one, not to the question this record is about.
    if !claude_tool_declined_at(&tail).is_some_and(|at| at > written) {
        remember();
        return false;
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut wrote = false;
    for (dir, ms) in &asking {
        let rel = format!("{dir}{uid}{TURN_SUFFIX}");
        let path = live_root.join(&rel);
        // The next prompt's hook may have written `working` since the read
        // above: only a record still untouched is overwritten.
        let untouched = record_written_ms(&path).is_some_and(|now| now as i64 == *ms)
            && home_io::read_record(&path).and_then(|text| parse_turn_record(&text)) == Some(TurnState::Decision);
        if !untouched {
            continue;
        }
        if let Some(record) = home_io::HomeFile::open(live_root, &rel) {
            wrote |= record.write(format!("done {secs}").as_bytes()).is_ok();
        }
    }
    if wrote {
        remember();
    }
    wrote
}

/// Whether the Claude settle is due: at most once per [`JOB_POLL`], on the
/// watcher's own clock rather than the channel's timeout (which every record
/// write of any tab restarts). Marks `now` as the last run when it is.
fn settle_due(last: &mut Instant, now: Instant) -> bool {
    if now.saturating_duration_since(*last) < JOB_POLL {
        return false;
    }
    *last = now;
    true
}

/// [`settle_claude_turn`] for every bound Claude tab whose hooks last said it
/// waits on the user: the watcher's poll, on its own thread.
fn settle_claude_turns() {
    let claude: Vec<String> = claude_uids().lock_ok().iter().cloned().collect();
    if claude.is_empty() {
        return;
    }
    let tabs: Vec<(String, Option<String>)> = {
        let states = states().lock_ok();
        let projects = bound_projects().lock_ok();
        claude
            .into_iter()
            .filter(|uid| states.get(uid) == Some(&TurnState::Decision))
            .map(|uid| {
                let project = projects.get(&uid).cloned();
                (uid, project)
            })
            .collect()
    };
    let root = live_sessions_dir();
    for (uid, project) in tabs {
        let Some(projects) = crate::services::agent_session::claude_projects_roots(project.as_deref()).into_iter().next() else {
            continue;
        };
        settle_claude_turn(&root, &uid, project.as_deref(), &projects);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A rollout line as Codex 0.169.0 writes it (the probe's usage-limit
    /// run, `turn_hooks.py … usage`), stamped `at`.
    fn rollout_line(at: chrono::DateTime<chrono::Utc>, payload: serde_json::Value) -> String {
        serde_json::json!({
            "timestamp": at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
            "type": "event_msg",
            "payload": payload,
        })
        .to_string()
    }

    fn usage_limit_turn(start: chrono::DateTime<chrono::Utc>, end: chrono::DateTime<chrono::Utc>) -> String {
        let turn = "01a1ed94-7e9b-76a1-8c4c-3852a33c7d20";
        [
            r#"{"timestamp":"2026-11-18T07:34:49.000Z","type":"session_meta","payload":{"id":"x"}}"#.to_string(),
            rollout_line(start, serde_json::json!({"type": "task_started", "turn_id": turn})),
            r#"{"timestamp":"2026-11-18T07:34:54.410Z","ordinal":7,"type":"response_item","payload":{"type":"message","role":"user","content":[]}}"#.to_string(),
            rollout_line(end, serde_json::json!({"type": "token_count", "info": null})),
            rollout_line(end, serde_json::json!({
                "type": "task_complete", "turn_id": turn, "last_agent_message": null,
                "error": {"message": "You\u{2019}ve hit your usage limit. Try again later.", "codex_error_info": "usage_limit_exceeded"},
                "completed_at": end.timestamp(),
            })),
        ]
        .join("\n")
            + "\n"
    }

    #[test]
    fn a_codex_rollout_says_when_its_last_turn_ended() {
        let t0 = chrono::DateTime::parse_from_rfc3339("2026-11-18T07:34:54.366Z").unwrap().to_utc();
        let t1 = chrono::DateTime::parse_from_rfc3339("2026-11-18T07:34:54.425Z").unwrap().to_utc();
        let ended = usage_limit_turn(t0, t1);
        assert_eq!(codex_rollout_turn_end(&ended), Some(t1.timestamp_millis()));
        // A line cut by the tail's start is skipped, not fatal.
        assert_eq!(codex_rollout_turn_end(&ended[40..]), Some(t1.timestamp_millis()));
        // A new turn after it, an interrupt, and a turn still running are not ends.
        let next = format!("{ended}{}\n", rollout_line(t1, serde_json::json!({"type": "task_started"})));
        assert_eq!(codex_rollout_turn_end(&next), None);
        let aborted = format!("{}\n", rollout_line(t1, serde_json::json!({"type": "turn_aborted", "reason": "interrupted"})));
        assert_eq!(codex_rollout_turn_end(&aborted), None);
        let running = ended.lines().take(3).collect::<Vec<_>>().join("\n");
        assert_eq!(codex_rollout_turn_end(&running), None);
        assert_eq!(codex_rollout_turn_end(""), None);
    }

    #[test]
    fn a_codex_turn_that_ended_with_no_stop_is_recorded_done() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("live_sessions");
        let sessions = dir.path().join("sessions");
        let uid = "0c0de000-1111-4222-8333-444455556666";
        let sid = "01a1ed94-6d65-7bd3-9aca-ed654c1a9e61";
        let project = "proj/codex";
        let slice = root.join(crate::storage::project_key(project));
        let days = sessions.join("2026").join("11").join("18");
        std::fs::create_dir_all(&slice).unwrap();
        std::fs::create_dir_all(&days).unwrap();
        // A fenced tab's hook writes into the project's slice.
        std::fs::write(slice.join(uid), sid).unwrap();
        std::fs::write(slice.join(format!("{uid}{TURN_SUFFIX}")), "working 1").unwrap();
        std::fs::write(slice.join(format!("{uid}{ASK_SUFFIX}")), "call_1\n").unwrap();
        let rollout = days.join(format!("rollout-2026-11-18T08-34-49-{sid}.jsonl"));
        let now = chrono::Utc::now();
        // Still running: nothing written.
        let running = usage_limit_turn(now, now);
        let running: String = running.lines().take(3).map(|l| format!("{l}\n")).collect();
        std::fs::write(&rollout, &running).unwrap();
        assert!(!settle_codex_turn(&root, uid, Some(project), &sessions));
        assert!(std::fs::read_to_string(slice.join(format!("{uid}{TURN_SUFFIX}"))).unwrap().starts_with("working"));
        // The usage-limit stop lands: the record says done, the question goes.
        std::fs::write(&rollout, usage_limit_turn(now, now + chrono::Duration::milliseconds(60))).unwrap();
        assert!(settle_codex_turn(&root, uid, Some(project), &sessions));
        let record = std::fs::read_to_string(slice.join(format!("{uid}{TURN_SUFFIX}"))).unwrap();
        assert_eq!(parse_turn_record(&record), Some(TurnState::Done), "{record}");
        assert!(!slice.join(format!("{uid}{ASK_SUFFIX}")).exists());
        // Done already: nothing more to do.
        assert!(!settle_codex_turn(&root, uid, Some(project), &sessions));
        // A turn record written well after the rollout's end is a new turn
        // whose start the rollout has not caught up with: left alone.
        let old = now - chrono::Duration::minutes(5);
        std::fs::write(&rollout, usage_limit_turn(old, old)).unwrap();
        std::fs::write(slice.join(format!("{uid}{TURN_SUFFIX}")), "working 2").unwrap();
        assert!(!settle_codex_turn(&root, uid, Some(project), &sessions));
        // A link planted at the record is replaced, never written through.
        #[cfg(unix)]
        {
            std::fs::write(&rollout, usage_limit_turn(now, now + chrono::Duration::seconds(30))).unwrap();
            let target = dir.path().join("users-file");
            std::fs::write(&target, "working 3").unwrap();
            let name = slice.join(format!("{uid}{TURN_SUFFIX}"));
            std::fs::remove_file(&name).unwrap();
            std::os::unix::fs::symlink(&target, &name).unwrap();
            // A link reads as no record, so there is nothing in flight to end.
            assert!(!settle_codex_turn(&root, uid, Some(project), &sessions));
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "working 3");
        }
        forget_codex(uid);
        assert!(!settle_codex_turn(&root, "../escape", Some(project), &sessions));
    }

    #[test]
    fn parses_the_state_word_and_refuses_the_rest() {
        assert_eq!(parse_turn_record("working 1758000000"), Some(TurnState::Working));
        assert_eq!(parse_turn_record("decision"), Some(TurnState::Decision));
        assert_eq!(parse_turn_record("done 1\n"), Some(TurnState::Done));
        assert_eq!(parse_turn_record("idle"), Some(TurnState::Idle));
        assert_eq!(parse_turn_record(""), None);
        assert_eq!(parse_turn_record("thinking"), None);
    }

    #[test]
    fn record_paths_are_keyed_by_uid_and_only_uid_shaped_names_resolve() {
        assert_eq!(
            uid_of(Path::new("/x/live/1111-aaaa.turn")).as_deref(),
            Some("1111-aaaa")
        );
        assert_eq!(uid_of(Path::new("/x/live/1111-aaaa")), None);
        assert_eq!(uid_of(Path::new("/x/live/1111-aaaa.mode")), None);
        assert_eq!(uid_of(Path::new("/x/live/a.b.turn")), None);
        assert_eq!(uid_of(Path::new("/x/live/.turn")), None);
    }

    #[test]
    fn binding_maps_a_record_to_its_pty_and_a_gone_pty_unbinds() {
        let dir = std::env::temp_dir().join(format!(concat!(crate::app_slug!(), "-turn-{}-{}"), std::process::id(), line!()));
        std::fs::create_dir_all(&dir).unwrap();
        let uid = "turn-test-uid-1";
        let pty = "proj-a:agent-turn-1";
        // No binding: a record is nobody's.
        let rec = dir.join(format!("{uid}{TURN_SUFFIX}"));
        std::fs::write(&rec, "working 1").unwrap();
        assert_eq!(resolve_event(&rec), None);
        // A record path with a bad uid never resolves, bound or not.
        bindings().lock().unwrap().insert(uid.to_string(), pty.to_string());
        assert_eq!(resolve_event(&rec), Some((pty.to_string(), TurnState::Working)));
        std::fs::write(&rec, "decision 2").unwrap();
        assert_eq!(resolve_event(&rec), Some((pty.to_string(), TurnState::Decision)));
        std::fs::write(&rec, "").unwrap();
        assert_eq!(resolve_event(&rec), None);
        on_tab_gone(pty);
        assert_eq!(pty_for(uid), None);
        std::fs::write(&rec, "done").unwrap();
        assert_eq!(resolve_event(&rec), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_mode_record_resolves_to_its_pty_and_only_a_known_mode() {
        let dir = std::env::temp_dir().join(format!(concat!(crate::app_slug!(), "-mode-{}-{}"), std::process::id(), line!()));
        std::fs::create_dir_all(&dir).unwrap();
        let uid = "5b0c8f1e-2a4d-4c6e-9f10-3d2b1a0e7c55";
        let pty = "proj-a:agent-mode-1";
        let rec = dir.join(format!("{uid}{LIVE_MODE_SUFFIX}"));
        std::fs::write(&rec, "auto").unwrap();
        assert_eq!(resolve_mode_event(&rec), None, "an unbound tab's record is nobody's");
        bindings().lock().unwrap().insert(uid.to_string(), pty.to_string());
        assert_eq!(resolve_mode_event(&rec), Some((pty.to_string(), "auto".to_string())));
        std::fs::write(&rec, "acceptEdits").unwrap();
        assert_eq!(resolve_mode_event(&rec), Some((pty.to_string(), "acceptEdits".to_string())));
        std::fs::write(&rec, "yolo").unwrap();
        assert_eq!(resolve_mode_event(&rec), None, "a word the hook should not write");
        // Neither a turn record nor a source record is a mode record.
        assert_eq!(resolve_mode_event(&dir.join(format!("{uid}{TURN_SUFFIX}"))), None);
        on_tab_gone(pty);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `tabtivity-send` reads `<uid>.from` in the root a host tab sees and in
    /// the project slice a fence or container sees at the root's path. The
    /// slice is the agent's to write: a link planted at the name is replaced,
    /// and the file it pointed at keeps its bytes.
    #[test]
    fn input_from_lands_in_the_root_and_the_slice_and_never_through_a_link() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("live_sessions");
        let uid = "from-test-uid-1";
        let pty = "proj-from:agent-from-1";
        bindings().lock().unwrap().insert(uid.to_string(), pty.to_string());
        bound_projects().lock().unwrap().insert(uid.to_string(), "proj/from".to_string());
        let name = format!("{uid}{FROM_SUFFIX}");
        let slice = root.join(crate::storage::project_key("proj/from"));
        note_input_from_in(&root, pty, InputFrom::Phone).unwrap();
        assert_eq!(std::fs::read_to_string(root.join(&name)).unwrap(), "phone");
        assert_eq!(std::fs::read_to_string(slice.join(&name)).unwrap(), "phone");
        #[cfg(unix)]
        {
            let target = dir.path().join("users-file");
            std::fs::write(&target, "keep").unwrap();
            std::fs::remove_file(slice.join(&name)).unwrap();
            std::os::unix::fs::symlink(&target, slice.join(&name)).unwrap();
            note_input_from_in(&root, pty, InputFrom::Desktop).unwrap();
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
            assert!(!std::fs::symlink_metadata(slice.join(&name)).unwrap().file_type().is_symlink());
            assert_eq!(std::fs::read_to_string(slice.join(&name)).unwrap(), "desktop");
        }
        // An unbound PTY (a plain shell) records nothing.
        on_tab_gone(pty);
        assert!(bound_projects().lock().unwrap().get(uid).is_none());
        std::fs::remove_file(root.join(&name)).unwrap();
        note_input_from_in(&root, pty, InputFrom::Phone).unwrap();
        assert!(!root.join(&name).exists());
        assert_eq!(InputFrom::parse("phone"), Some(InputFrom::Phone));
        assert_eq!(InputFrom::parse("tablet"), None);
    }

    /// A sibling's message leaves the empty `<uid>.mail` marker where
    /// `<uid>.from` goes: the root and the project slice, never through a link.
    #[test]
    fn mail_marker_lands_empty_in_the_root_and_the_slice_and_never_through_a_link() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("live_sessions");
        let uid = "mail-test-uid-1";
        let pty = "proj-mail:agent-mail-1";
        bindings().lock().unwrap().insert(uid.to_string(), pty.to_string());
        bound_projects().lock().unwrap().insert(uid.to_string(), "proj/mail".to_string());
        let name = format!("{uid}{MAIL_SUFFIX}");
        let slice = root.join(crate::storage::project_key("proj/mail"));
        note_mail_in(&root, pty).unwrap();
        assert_eq!(std::fs::read(root.join(&name)).unwrap(), b"");
        assert_eq!(std::fs::read(slice.join(&name)).unwrap(), b"");
        #[cfg(unix)]
        {
            let target = dir.path().join("users-file");
            std::fs::write(&target, "keep").unwrap();
            std::fs::remove_file(slice.join(&name)).unwrap();
            std::os::unix::fs::symlink(&target, slice.join(&name)).unwrap();
            note_mail_in(&root, pty).unwrap();
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
            assert!(!std::fs::symlink_metadata(slice.join(&name)).unwrap().file_type().is_symlink());
        }
        // Reading the inbox clears both copies; the hook only reaches one.
        clear_mail_in(&root, pty);
        assert!(!root.join(&name).exists() && !slice.join(&name).exists(), "both markers go");
        clear_mail_in(&root, pty);
        #[cfg(unix)]
        {
            let target = dir.path().join("users-file");
            std::os::unix::fs::symlink(&target, slice.join(&name)).unwrap();
            clear_mail_in(&root, pty);
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep", "the link goes, not its target");
            assert!(std::fs::symlink_metadata(slice.join(&name)).is_err());
        }
        on_tab_gone(pty);
        note_mail_in(&root, pty).unwrap();
        assert!(!root.join(&name).exists(), "an unbound PTY gets nothing");
    }

    /// One marker a minute per PTY: the hook spends it unseen by the host, so
    /// a second message inside the gap leaves none, and the next one after it
    /// does. An inbox read does not reopen the gap.
    #[test]
    fn the_mail_marker_is_left_at_most_once_a_minute_per_tab() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("live_sessions");
        let (uid, other) = ("mail-gap-uid-1", "mail-gap-uid-2");
        let (pty, pty2) = ("proj-gap:agent-1", "proj-gap:agent-2");
        for (u, p) in [(uid, pty), (other, pty2)] {
            bindings().lock().unwrap().insert(u.to_string(), p.to_string());
        }
        let marked = Mutex::new(HashMap::new());
        let (name, name2) = (format!("{uid}{MAIL_SUFFIX}"), format!("{other}{MAIL_SUFFIX}"));
        note_mail_gated(&root, pty, 1_000, &marked).unwrap();
        assert!(root.join(&name).exists());
        // The hook spent it; a message 59 s later leaves nothing.
        std::fs::remove_file(root.join(&name)).unwrap();
        note_mail_gated(&root, pty, 1_000 + MAIL_MARK_GAP_MS - 1, &marked).unwrap();
        assert!(!root.join(&name).exists(), "inside the gap");
        clear_mail_in(&root, pty);
        note_mail_gated(&root, pty, 1_000 + MAIL_MARK_GAP_MS - 1, &marked).unwrap();
        assert!(!root.join(&name).exists(), "an inbox read does not reopen it");
        note_mail_gated(&root, pty, 1_000 + MAIL_MARK_GAP_MS, &marked).unwrap();
        assert!(root.join(&name).exists(), "a minute on");
        // Another tab has its own gap.
        note_mail_gated(&root, pty2, 1_001, &marked).unwrap();
        assert!(root.join(&name2).exists());
        on_tab_gone(pty);
        on_tab_gone(pty2);
    }

    #[test]
    fn a_leftover_record_mid_turn_reads_as_cut_off() {
        let dir = std::env::temp_dir().join(format!(concat!(crate::app_slug!(), "-turn-{}-{}"), std::process::id(), line!()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.join("a.turn");
        let slice = dir.join("b.turn");
        assert!(!records_hold_turn_in_flight(&[root.clone(), slice.clone()]));
        for (word, cut, rest) in [
            ("working 1", true, false),
            ("decision 2", true, false),
            ("done 3", false, true),
            ("idle 4", false, false),
            ("", false, false),
        ] {
            std::fs::write(&slice, word).unwrap();
            assert_eq!(records_hold_turn_in_flight(&[root.clone(), slice.clone()]), cut, "{word:?}");
            assert_eq!(records_hold_finished_turn(&[root.clone(), slice.clone()]), rest, "{word:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Gap 29: the watcher's per-event read and the spawn's leftover check run
    /// on agent-writable files. A FIFO, a link or an oversized file reads as no
    /// record instead of stalling the one watcher thread (or the spawn).
    #[cfg(unix)]
    #[test]
    fn a_planted_fifo_link_or_huge_turn_record_reads_as_nothing_without_blocking() {
        use crate::services::home_io::{mkfifo, within_deadline, RECORD_CAP};
        let tmp = tempfile::tempdir().unwrap();
        let uid = "turn-test-uid-fifo";
        let pty = "proj-a:agent-turn-fifo";
        let rec = tmp.path().join(format!("{uid}{TURN_SUFFIX}"));
        bindings().lock().unwrap().insert(uid.to_string(), pty.to_string());
        mkfifo(&rec);
        let (r1, r2) = (rec.clone(), rec.clone());
        assert_eq!(within_deadline(move || resolve_event(&r1)), None);
        assert!(!within_deadline(move || records_hold_turn_in_flight(std::slice::from_ref(&r2)) || records_hold_finished_turn(&[r2])));
        std::fs::remove_file(&rec).unwrap();
        let outside = tmp.path().join("outside");
        std::fs::write(&outside, "working 1").unwrap();
        std::os::unix::fs::symlink(&outside, &rec).unwrap();
        assert_eq!(resolve_event(&rec), None);
        assert!(!records_hold_turn_in_flight(std::slice::from_ref(&rec)));
        std::fs::remove_file(&rec).unwrap();
        let mut huge = b"working 1".to_vec();
        huge.resize(RECORD_CAP as usize + 1, b' ');
        std::fs::write(&rec, huge).unwrap();
        assert_eq!(resolve_event(&rec), None);
        std::fs::write(&rec, "working 1").unwrap();
        assert_eq!(resolve_event(&rec), Some((pty.to_string(), TurnState::Working)));
        on_tab_gone(pty);
    }

    /// A window reattaching to a tmux session that outlived it (the headless
    /// owner kept the agent running) finds the agent's CURRENT turn in the
    /// record: it is kept and reported live, never read as a cut-off turn. A
    /// session that died leaves the same record as a leftover.
    #[test]
    fn a_turn_in_flight_in_a_running_session_is_live_not_cut_off() {
        let tmp = tempfile::tempdir().unwrap();
        let uid = "turn-test-uid-live";
        let rec = tmp.path().join(format!("{uid}{TURN_SUFFIX}"));
        let paths = [rec.clone()];
        for (word, state) in [("working 1", TurnState::Working), ("decision 2", TurnState::Decision)] {
            std::fs::write(&rec, word).unwrap();
            let left = take_left_turn(uid, &paths, true);
            assert_eq!(left, LeftTurn { cut_off: false, resting: false, live: Some(state) }, "{word:?}");
            assert!(rec.exists(), "a live record is kept: {word:?}");
            assert_eq!(states().lock_ok().get(uid).copied(), Some(state));
            let left = take_left_turn(uid, &paths, false);
            assert_eq!(left, LeftTurn { cut_off: true, resting: false, live: None }, "{word:?}");
            assert!(!rec.exists(), "a leftover is cleared: {word:?}");
        }
        // A finished turn reads the same either way: the agent rests.
        std::fs::write(&rec, "done 3").unwrap();
        assert_eq!(take_left_turn(uid, &paths, true), LeftTurn { cut_off: false, resting: true, live: None });
        assert!(!rec.exists());
        states().lock_ok().remove(uid);
        turn_ends().lock_ok().remove(uid);
        settled().lock_ok().remove(uid);
    }

    #[test]
    fn rebinding_a_pty_forgets_its_previous_uid_and_refuses_a_bad_one() {
        let pty = "proj-b:agent-turn-2";
        bind_tab("old-uid-2", pty, None, false);
        bind_tab("new-uid-2", pty, None, false);
        assert_eq!(pty_for("old-uid-2"), None);
        assert_eq!(pty_for("new-uid-2").as_deref(), Some(pty));
        assert_eq!(bind_tab("../escape", pty, None, false), LeftTurn::default());
        assert_eq!(pty_for("../escape"), None);
        assert_eq!(pty_for("new-uid-2").as_deref(), Some(pty));
        on_tab_gone(pty);
        assert_eq!(pty_for("new-uid-2"), None);
    }

    #[test]
    fn only_the_agents_own_tool_shells_count_as_background_jobs() {
        let claude_tool = "/bin/bash -c source /home/u/.claude/shell-snapshots/snapshot-bash-1-x.sh 2>/dev/null || true && eval 'npm test'";
        assert!(is_agent_tool_shell("bash", claude_tool, "claude"));
        assert!(is_agent_tool_shell("bash", "/bin/bash -lc cargo build", "codex"));
        assert!(is_agent_tool_shell("bash", "bash -lc sleep 60", "codex-linux-san"));
        // The tab's launcher, a Codex helper, an MCP server: none is a job.
        assert!(!is_agent_tool_shell("bash", "bash -c claude --resume x; exec bash -l", "tmux: server"));
        assert!(!is_agent_tool_shell("codex-code-mod", "codex-code-mode-host", "codex"));
        assert!(!is_agent_tool_shell("node", "node mcp-server.js", "claude"));
        // The snapshot path marks a shell, not whatever the shell runs.
        assert!(!is_agent_tool_shell("npm", claude_tool, "bash"));
    }

    #[test]
    fn only_a_backgrounded_command_is_a_job_while_the_turn_runs() {
        // Both lines are Claude's Bash-tool wrapper as a running tab writes it
        // (measured 2026-09-20); the `< /dev/null` seam is the whole difference.
        let fg = "/bin/bash -c source /home/u/.claude/shell-snapshots/snapshot-bash-1-x.sh 2>/dev/null || true && eval 'npm test' && pwd -P >| /tmp/claude-e9e6-cwd";
        let bg = "/bin/bash -c source /home/u/.claude/shell-snapshots/snapshot-bash-1-x.sh 2>/dev/null || true && eval 'sleep 300; echo done' < /dev/null && pwd -P >| /tmp/claude-89e8-cwd";
        assert!(!is_background_job(fg, TurnState::Working, true, false));
        assert!(is_background_job(bg, TurnState::Working, true, false));
        // A `< /dev/null` the USER wrote lands inside the eval'd string, before
        // its closing quote, so it is not the seam.
        let inner = "/bin/bash -c source /home/u/.claude/shell-snapshots/snapshot-bash-1-x.sh 2>/dev/null || true && eval 'npm test < /dev/null' && pwd -P >| /tmp/claude-1111-cwd";
        assert!(!is_background_job(inner, TurnState::Working, true, false));
        // Claude 2.1.300 spells a backgrounded call exactly like `fg` (measured
        // 2026-10-15): the task it writes the output of is what says so.
        assert!(is_background_job(fg, TurnState::Working, true, true));
        // Once the turn is over, anything still running outlived it — the
        // reading that needs no wrapper spelling, and Codex's only one.
        assert!(is_background_job(fg, TurnState::Done, true, false));
        assert!(is_background_job("bash -lc cargo build", TurnState::Done, true, false));
        assert!(!is_background_job("bash -lc cargo build", TurnState::Decision, true, false));
        // One started after the Stop is not the turn's: a background subagent's
        // tool call, or the woken agent's. A backgrounded one still is a job.
        assert!(!is_background_job(fg, TurnState::Done, false, false));
        assert!(is_background_job(bg, TurnState::Done, false, false));
        assert!(is_background_job(fg, TurnState::Done, false, true));
    }

    #[test]
    fn a_task_is_known_by_its_output_file_and_the_record_keeps_only_ids() {
        let tasks: HashSet<String> = ["brwkwm4yv".to_string()].into();
        let base = std::env::temp_dir().join("claude-1000").join("proj").join("sess");
        assert!(is_task_output(&base.join("tasks").join("brwkwm4yv.output"), &tasks));
        // Another task, the wrong folder, or another file of the task: no.
        assert!(!is_task_output(&base.join("tasks").join("b0h5x14ma.output"), &tasks));
        assert!(!is_task_output(&base.join("scratch").join("brwkwm4yv.output"), &tasks));
        assert!(!is_task_output(&base.join("tasks").join("brwkwm4yv.log"), &tasks));
        // The record: one id a line, anything that is not one dropped, the last
        // `BG_TASKS_MAX` kept.
        let parsed = parse_bg_tasks("abc1\n\n../x\nbad id\nDEF2\r\n");
        assert_eq!(parsed, ["abc1".to_string(), "DEF2".to_string()].into());
        let many: String = (0..BG_TASKS_MAX + 5).map(|i| format!("t{i}\n")).collect();
        let parsed = parse_bg_tasks(&many);
        assert_eq!(parsed.len(), BG_TASKS_MAX);
        assert!(!parsed.contains("t0") && parsed.contains(&format!("t{}", BG_TASKS_MAX + 4)));
    }

    /// Claude 2.1.300 spells a backgrounded Bash call exactly like the call it
    /// waits on; the hook's task id, matched to the file the shell writes to,
    /// is what tells them apart while the turn runs.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_shell_writing_a_recorded_background_task_is_a_job_mid_turn() {
        let _guard = scan_lock().lock().unwrap_or_else(|e| e.into_inner());
        let bg_uid = format!("job-task-bg-{}", std::process::id());
        let fg_uid = format!("job-task-fg-{}", std::process::id());
        let bg_pty = "proj-j:agent-task-bg";
        let fg_pty = "proj-j:agent-task-fg";
        let tmp = std::env::temp_dir().join(format!(concat!(crate::app_slug!(), "-job-task-{}"), std::process::id()));
        let snap = tmp.join("shell-snapshots");
        let tasks = tmp.join("tasks");
        let live = tmp.join("live");
        for d in [&snap, &tasks, &live] {
            std::fs::create_dir_all(d).unwrap();
        }
        let snapshot = snap.join("snapshot-bash-test.sh");
        std::fs::write(&snapshot, "").unwrap();
        bind_tab(&bg_uid, bg_pty, None, false);
        bind_tab(&fg_uid, fg_pty, None, false);
        note_state(&bg_uid, TurnState::Working);
        note_state(&fg_uid, TurnState::Working);
        // The hook recorded the background call's task for one tab only.
        std::fs::write(live.join(format!("{bg_uid}{BG_SUFFIX}")), "bgtask1\n").unwrap();
        note_background_tasks(&bg_uid, &live);
        note_background_tasks(&fg_uid, &live);
        // The same wrapper spelling for both, each writing its own task file.
        let cwd_file = tmp.join("cwd");
        let spawn = |uid: &str, task: &str| {
            let out = std::fs::File::create(tasks.join(format!("{task}.output"))).unwrap();
            std::process::Command::new("bash")
                .arg("-c")
                .arg(format!(
                    "source {} 2>/dev/null || true && eval 'sleep 30' && pwd -P >| {}",
                    snapshot.display(),
                    cwd_file.display(),
                ))
                .env(crate::app_env!("TAB_UID"), uid)
                .stdout(out.try_clone().unwrap())
                .stderr(out)
                .spawn()
                .unwrap()
        };
        let mut backgrounded = spawn(&bg_uid, "bgtask1");
        let mut foreground = spawn(&fg_uid, "fgtask1");
        let raised = (0..50).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            rescan();
            refresh_jobs(None);
            job_flag(&bg_uid)
        });
        assert!(raised, "the scan never found the backgrounded task's shell");
        assert!(!job_flag(&fg_uid), "a foreground tool call was read as a job");
        let _ = backgrounded.kill();
        let _ = backgrounded.wait();
        let _ = foreground.kill();
        let _ = foreground.wait();
        rescan();
        refresh_jobs(None);
        assert!(!job_flag(&bg_uid));
        on_tab_gone(bg_pty);
        on_tab_gone(fg_pty);
        assert!(!bg_tasks().lock().unwrap().contains_key(&bg_uid));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn a_shell_outlived_the_turn_only_if_it_started_before_its_end() {
        assert!(outlived_turn(100, Some(200)));
        assert!(outlived_turn(200, Some(200)));
        assert!(!outlived_turn(201, Some(200)));
        // Unknown on either side: the plain `done` reading.
        assert!(outlived_turn(0, Some(200)));
        assert!(outlived_turn(300, None));
    }

    #[test]
    fn environ_match_is_exact_on_the_uid() {
        let env = concat!("HOME=/h\0", crate::app_env!("TAB_UID"), "=aaaa-1\0PATH=/bin\0").as_bytes();
        assert_eq!(environ_uid(env).as_deref(), Some("aaaa-1"));
        assert_eq!(environ_uid(concat!("X_", crate::app_env!("TAB_UID"), "=aaaa-1\0").as_bytes()), None);
        assert_eq!(environ_uid(b"HOME=/h\0"), None);
    }

    /// A process table for [`background_job_uids`]: pid → (comm, ppid, the
    /// raw `KERN_PROCARGS2` buffer, as macOS hands it over). The command line
    /// is the buffer's argv, as `sysstat::cmdline` reads it.
    struct FakeTable(HashMap<u32, (&'static str, u32, Vec<u8>, String)>, HashMap<u32, u64>);
    impl ProcProbe for FakeTable {
        fn comm_ppid(&self, pid: u32) -> Option<(String, u32)> {
            self.0.get(&pid).map(|(c, p, _, _)| (c.to_string(), *p))
        }
        fn environ(&self, pid: u32) -> Option<Vec<u8>> {
            Some(crate::sysstat::procargs2_env(&self.0.get(&pid)?.2).to_vec())
        }
        fn cmdline(&self, pid: u32) -> Option<String> {
            Some(self.0.get(&pid)?.3.clone())
        }
        fn start(&self, pid: u32) -> u64 {
            self.1.get(&pid).copied().unwrap_or(0)
        }
    }

    fn entry(comm: &'static str, ppid: u32, argv: &[&str], env: &[String]) -> (&'static str, u32, Vec<u8>, String) {
        (comm, ppid, procargs2(argv, env), argv.join(" "))
    }

    fn procargs2(argv: &[&str], env: &[String]) -> Vec<u8> {
        let mut buf = (argv.len() as u32).to_ne_bytes().to_vec();
        buf.extend_from_slice(b"/bin/zsh\0\0\0");
        for part in argv.iter().map(|a| a.to_string()).chain(env.iter().cloned()) {
            buf.extend_from_slice(part.as_bytes());
            buf.push(0);
        }
        buf.extend_from_slice(b"\0executable_path=/bin/zsh\0");
        buf
    }

    #[test]
    fn the_walk_reads_the_tab_id_from_the_environment_half_of_procargs2() {
        let tab = |uid: &str| vec!["HOME=/Users/a".to_string(), format!(concat!(crate::app_env!("TAB_UID"), "={}"), uid)];
        let bg = "source /Users/a/.claude/shell-snapshots/snapshot-zsh-1-x.sh 2>/dev/null || true && eval 'sleep 300' < /dev/null && pwd -P >| /tmp/c";
        let fg = "source /Users/a/.claude/shell-snapshots/snapshot-zsh-1-x.sh 2>/dev/null || true && eval 'npm test' && pwd -P >| /tmp/c";
        let mut table = HashMap::new();
        table.insert(10, entry("claude", 1, &["claude"], &tab("t-bg")));
        table.insert(11, entry("zsh", 10, &["/bin/zsh", "-c", bg], &tab("t-bg")));
        table.insert(20, entry("claude", 1, &["claude"], &tab("t-fg")));
        table.insert(21, entry("zsh", 20, &["/bin/zsh", "-c", fg], &tab("t-fg")));
        // A tab id that sits in argv, not in the environment, is not a match.
        let spoof = format!(concat!(crate::app_env!("TAB_UID"), "={}"), "t-argv");
        table.insert(30, entry("claude", 1, &["claude"], &[]));
        table.insert(31, entry("zsh", 30, &["/bin/zsh", spoof.as_str(), bg], &[]));
        let want: HashMap<&str, TurnState> =
            [("t-bg", TurnState::Working), ("t-fg", TurnState::Working), ("t-argv", TurnState::Working)].into();
        let probe = FakeTable(table, [(21, 500)].into());
        let mut pids: Vec<u32> = probe.0.keys().copied().collect();
        pids.sort();
        let none = HashMap::new();
        let found = background_job_uids(&want, &none, pids.clone(), &probe);
        assert_eq!(found, ["t-bg".to_string()].into());
        // Once the foreground tab's turn is over, its shell outlived it.
        let done: HashMap<&str, TurnState> = [("t-fg", TurnState::Done)].into();
        assert_eq!(background_job_uids(&done, &none, pids.clone(), &probe), ["t-fg".to_string()].into());
        // 2442z: the turn ended (at 400) before the shell started (500) — a
        // tool call something woken later waits on, not the turn's job.
        let ended: HashMap<String, u64> = [("t-fg".to_string(), 400)].into();
        assert!(background_job_uids(&done, &ended, pids.clone(), &probe).is_empty());
        let ended_after: HashMap<String, u64> = [("t-fg".to_string(), 600)].into();
        assert_eq!(background_job_uids(&done, &ended_after, pids.clone(), &probe), ["t-fg".to_string()].into());
        // Nobody asked: nothing is read.
        assert!(background_job_uids(&HashMap::new(), &none, pids, &probe).is_empty());
    }

    /// Force the next `refresh_jobs` to walk `/proc` rather than reuse the last
    /// scan (which a sibling test may have taken a moment ago).
    fn rescan() {
        *last_scan().lock().unwrap() = None;
    }

    /// A scan reports every bound tab's change, so two tests scanning at once
    /// would take each other's events. They run one at a time.
    fn scan_lock() -> &'static Mutex<()> {
        static S: OnceLock<Mutex<()>> = OnceLock::new();
        S.get_or_init(|| Mutex::new(()))
    }

    #[test]
    fn a_tab_with_no_job_reports_none_and_says_so_only_once() {
        let _guard = scan_lock().lock().unwrap_or_else(|e| e.into_inner());
        let uid = format!("job-none-{}", std::process::id());
        let pty = "proj-j:agent-none";
        bind_tab(&uid, pty, None, false);
        note_state(&uid, TurnState::Working);
        rescan();
        // Nothing carries this uid: the flag starts false and stays false, so
        // the first scan settles it and no later one has anything to report.
        assert!(refresh_jobs(None).iter().all(|(p, _, _)| p != pty));
        assert!(!job_flag(&uid));
        rescan();
        assert!(refresh_jobs(None).iter().all(|(p, _, _)| p != pty));
        on_tab_gone(pty);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_live_backgrounded_shell_is_a_job_and_a_live_tool_call_is_not() {
        let _guard = scan_lock().lock().unwrap_or_else(|e| e.into_inner());
        let bg_uid = format!("job-bg-{}", std::process::id());
        let fg_uid = format!("job-fg-{}", std::process::id());
        let bg_pty = "proj-j:agent-bg";
        let fg_pty = "proj-j:agent-fg";
        let tmp = std::env::temp_dir().join(format!(concat!(crate::app_slug!(), "-job-{}"), std::process::id()));
        let snap = tmp.join("shell-snapshots");
        std::fs::create_dir_all(&snap).unwrap();
        let snapshot = snap.join("snapshot-bash-test.sh");
        std::fs::write(&snapshot, "").unwrap();
        bind_tab(&bg_uid, bg_pty, None, false);
        bind_tab(&fg_uid, fg_pty, None, false);
        // Both agents are mid-turn: one backgrounded a command, the other is
        // waiting on the tool call in front of it.
        note_state(&bg_uid, TurnState::Working);
        note_state(&fg_uid, TurnState::Working);
        // Claude's wrapper, both spellings (the trailing `&& pwd -P` is what
        // keeps bash from exec-ing into `sleep`, exactly as the real one does).
        let cwd_file = tmp.join("cwd");
        let spawn = |uid: &str, redirect: &str| {
            std::process::Command::new("bash")
                .arg("-c")
                .arg(format!(
                    "source {} 2>/dev/null || true && eval 'sleep 30'{redirect} && pwd -P >| {}",
                    snapshot.display(),
                    cwd_file.display(),
                ))
                .env(crate::app_env!("TAB_UID"), uid)
                .spawn()
                .unwrap()
        };
        let mut backgrounded = spawn(&bg_uid, " < /dev/null");
        let mut foreground = spawn(&fg_uid, "");
        // The scan that raises the flag after the fact carries the state the
        // hooks last reported, so the window can paint it without the agent
        // having to say anything more.
        let mut announced = false;
        let raised = (0..50).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            rescan();
            announced |=
                refresh_jobs(None).contains(&(bg_pty.to_string(), TurnState::Working, true));
            job_flag(&bg_uid)
        });
        assert!(raised, "the scan never found the backgrounded shell");
        assert!(announced, "the flag went up without an event");
        // The tool call the other agent is waiting on is not a job: it is what
        // "working" already says.
        assert!(!job_flag(&fg_uid), "a foreground tool call was read as a job");
        // A flag that has not moved is not re-announced.
        rescan();
        assert!(refresh_jobs(None).iter().all(|(p, _, _)| p != bg_pty));
        // Its turn ends while it still runs: now it HAS outlived the turn, and
        // that reading needs no wrapper spelling (it is Codex's only one).
        note_state(&fg_uid, TurnState::Done);
        rescan();
        assert!(refresh_jobs(None).contains(&(fg_pty.to_string(), TurnState::Done, true)));
        // The tab whose verdict the caller is emitting is left to the caller,
        // flag updated all the same.
        let _ = backgrounded.kill();
        let _ = backgrounded.wait();
        let _ = foreground.kill();
        let _ = foreground.wait();
        rescan();
        assert!(refresh_jobs(Some(&bg_uid)).iter().all(|(p, _, _)| p != bg_pty));
        assert!(!job_flag(&bg_uid));
        on_tab_gone(bg_pty);
        on_tab_gone(fg_pty);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// After the Stop, a tool call a background subagent runs (or the agent,
    /// woken by a task notification) is not a job: it started after the turn
    /// ended, and reading it as one lit the command mark for each such call
    /// and dropped it a moment later. A backgrounded one started then still is.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_tool_call_started_after_the_stop_is_not_a_job() {
        let _guard = scan_lock().lock().unwrap_or_else(|e| e.into_inner());
        let fg_uid = format!("job-after-fg-{}", std::process::id());
        let bg_uid = format!("job-after-bg-{}", std::process::id());
        let fg_pty = "proj-j:agent-after-fg";
        let bg_pty = "proj-j:agent-after-bg";
        let tmp = std::env::temp_dir()
            .join(format!(concat!(crate::app_slug!(), "-job-after-{}"), std::process::id()));
        let snap = tmp.join("shell-snapshots");
        std::fs::create_dir_all(&snap).unwrap();
        let snapshot = snap.join("snapshot-bash-test.sh");
        std::fs::write(&snapshot, "").unwrap();
        bind_tab(&fg_uid, fg_pty, None, false);
        bind_tab(&bg_uid, bg_pty, None, false);
        note_state(&fg_uid, TurnState::Working);
        note_state(&bg_uid, TurnState::Working);
        note_state(&fg_uid, TurnState::Done);
        note_state(&bg_uid, TurnState::Done);
        // Start times are in clock ticks: step past the tick the Stop landed in.
        std::thread::sleep(Duration::from_millis(50));
        let cwd_file = tmp.join("cwd");
        let spawn = |uid: &str, redirect: &str| {
            std::process::Command::new("bash")
                .arg("-c")
                .arg(format!(
                    "source {} 2>/dev/null || true && eval 'sleep 30'{redirect} && pwd -P >| {}",
                    snapshot.display(),
                    cwd_file.display(),
                ))
                .env(crate::app_env!("TAB_UID"), uid)
                .spawn()
                .unwrap()
        };
        let mut foreground = spawn(&fg_uid, "");
        let mut backgrounded = spawn(&bg_uid, " < /dev/null");
        let raised = (0..50).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            rescan();
            refresh_jobs(None);
            job_flag(&bg_uid)
        });
        assert!(raised, "the scan never found the backgrounded shell");
        assert!(!job_flag(&fg_uid), "a tool call started after the Stop was read as a job");
        // A second `done` (Claude's idle notice) does not move the turn's end.
        note_state(&fg_uid, TurnState::Done);
        rescan();
        refresh_jobs(None);
        assert!(!job_flag(&fg_uid));
        let _ = foreground.kill();
        let _ = foreground.wait();
        let _ = backgrounded.kill();
        let _ = backgrounded.wait();
        on_tab_gone(fg_pty);
        on_tab_gone(bg_pty);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A shell the agent started just before its turn ended: the shared table
    /// another reader walked a moment earlier does not have it yet. The scan
    /// that would settle the tab must look again, or the job stays hidden until
    /// the 30 s backstop (the tab is settled, so the 2 s tick skips it).
    #[cfg(target_os = "linux")]
    #[test]
    fn a_turn_end_scan_sees_a_shell_younger_than_the_shared_table() {
        use crate::services::proc_table;
        let _guard = scan_lock().lock().unwrap_or_else(|e| e.into_inner());
        let uid = format!("job-late-{}", std::process::id());
        let pty = "proj-j:agent-late";
        let tmp = std::env::temp_dir()
            .join(format!(concat!(crate::app_slug!(), "-job-late-{}"), std::process::id()));
        let snap = tmp.join("shell-snapshots");
        std::fs::create_dir_all(&snap).unwrap();
        let snapshot = snap.join("snapshot-bash-test.sh");
        std::fs::write(&snapshot, "").unwrap();
        bind_tab(&uid, pty, None, false);
        note_state(&uid, TurnState::Working);
        // Some reader (sysstat, the fence marker, ui_priority) walks the table…
        let walked = Instant::now();
        let _ = proc_table::snapshot_within(Duration::ZERO);
        // …then the agent backgrounds a command and its turn ends.
        let mut shell = std::process::Command::new("bash")
            .arg("-c")
            .arg(format!(
                "source {} 2>/dev/null || true && eval 'sleep 30' < /dev/null && pwd -P >| {}",
                snapshot.display(),
                tmp.join("cwd").display(),
            ))
            .env(crate::app_env!("TAB_UID"), &uid)
            .spawn()
            .unwrap();
        let pid = shell.id();
        // Wait (reading /proc directly) until the shell has exec'd and its
        // environment is in place, as it is by the time a hook fires.
        let ready = (0..200).any(|_| {
            let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).unwrap_or_default();
            let env = std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default();
            if comm.trim() == "bash" && !env.is_empty() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(1));
            false
        });
        assert!(ready, "the test shell never came up");
        note_state(&uid, TurnState::Done);
        rescan();
        let reported = refresh_jobs(None);
        // Only meaningful while the walk above is still young enough to be
        // reused; a machine that slow proves nothing either way.
        if walked.elapsed() < JOB_SCAN_MAX_AGE {
            assert!(
                reported.contains(&(pty.to_string(), TurnState::Done, true)),
                "the turn-end scan reused a table from before the shell started"
            );
            assert!(job_flag(&uid));
        }
        let _ = shell.kill();
        let _ = shell.wait();
        on_tab_gone(pty);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn the_idle_scan_runs_only_while_some_tab_is_unsettled_or_the_backstop_is_up() {
        let now = Some(Instant::now());
        assert!(!poll_due(now, [true, true].into_iter()));
        assert!(!poll_due(now, std::iter::empty()));
        assert!(poll_due(now, [true, false].into_iter()));
        assert!(poll_due(None, [true].into_iter()));
        let stale = Instant::now().checked_sub(JOB_POLL_SETTLED + Duration::from_secs(1));
        if stale.is_some() {
            assert!(poll_due(stale, [true].into_iter()));
        }
    }

    #[test]
    fn a_finished_tab_with_no_job_settles_until_its_agent_speaks_again() {
        let _guard = scan_lock().lock().unwrap_or_else(|e| e.into_inner());
        let uid = format!("job-settle-{}", std::process::id());
        let pty = "proj-j:agent-settle";
        let is_settled = |uid: &str| settled().lock().unwrap().contains(uid);
        bind_tab(&uid, pty, None, false);
        // Mid-turn the tab is never settled: a job can start at any moment.
        note_state(&uid, TurnState::Working);
        rescan();
        refresh_jobs(None);
        assert!(!is_settled(&uid));
        // Its turn over and nothing of its own running: settled.
        note_state(&uid, TurnState::Done);
        rescan();
        refresh_jobs(None);
        assert!(is_settled(&uid));
        // Any hook record — the agent acting again — unsettles at once, before
        // any scan has run.
        note_state(&uid, TurnState::Working);
        assert!(!is_settled(&uid));
        note_state(&uid, TurnState::Decision);
        rescan();
        refresh_jobs(None);
        assert!(is_settled(&uid));
        // A gone tab takes its mark with it.
        on_tab_gone(pty);
        assert!(!is_settled(&uid));
    }

    #[test]
    fn a_session_end_forgets_the_tabs_state_and_flag() {
        let uid = format!("job-idle-{}", std::process::id());
        let pty = "proj-j:agent-idle";
        bind_tab(&uid, pty, None, false);
        note_state(&uid, TurnState::Working);
        jobs().lock().unwrap().insert(uid.clone(), true);
        note_state(&uid, TurnState::Idle);
        assert!(!states().lock().unwrap().contains_key(&uid));
        assert!(!job_flag(&uid));
        on_tab_gone(pty);
    }

    /// Windows (measured on Claude 2.1.326): the Bash tool is Git Bash with the
    /// snapshot `source` and the stdin seam on EVERY call; the PowerShell tool
    /// is `cmd` (the `chcp` wrapper, which redirects into the task's output
    /// file) over `powershell`, both handed the launcher script.
    #[test]
    fn windows_tool_shells_are_tied_to_their_tab_and_backgrounded_ones_found() {
        let var = crate::app_env!("TAB_UID");
        let env = |uid: &str| format!("PATH=C:\\x\0{var}={uid}\0").into_bytes();
        let bash = "\"C:\\Program Files\\Git\\bin\\bash.exe\" -c \"source /c/Users/u/AppData/Roaming/x/agent-homes/k/.claude/shell-snapshots/snapshot-bash-1-x.sh 2>/dev/null || true && eval 'cargo test' < /dev/null && pwd -P >| /c/Users/u/AppData/Local/Temp/claude-3c2a-cwd\"";
        let ps_cmd = "C:\\WINDOWS\\System32\\cmd.exe /d /s /c \"\"C:\\WINDOWS\\System32\\chcp.com\" 65001 >nul & \"powershell.exe\" -NoProfile -Command \"$s = $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT; Invoke-Expression -Command $s\" > \"C:\\Users\\u\\AppData\\Local\\Temp\\claude\\p\\s\\tasks\\b798ytynj.output\" 2>&1\"";
        let hook = format!("powershell -NoProfile -ExecutionPolicy Bypass -File \"C:\\x\\hooks\\{}\"", crate::brand::SESSION_HOOK_PS1);
        // pid → (cmdline, uid, start)
        let table: Vec<(u32, u32, String)> = vec![
            (10, 1, "claude.exe".into()),
            (11, 10, "bash.exe".into()),
            (20, 1, "codex.exe".into()),
            (21, 20, "powershell.exe".into()),
            (22, 20, "powershell.exe".into()),
            (30, 1, "claude.exe".into()),
            (31, 30, "cmd.exe".into()),
            (40, 1, "Code.exe".into()),
            (41, 40, "bash.exe".into()),
        ];
        let params = |pid: u32| -> Option<(String, Vec<u8>)> {
            match pid {
                11 => Some((bash.to_string(), env("u-claude"))),
                21 => Some(("powershell.exe -Command cargo build".into(), env("u-codex"))),
                22 => Some((hook.clone(), env("u-codex"))),
                31 => Some((ps_cmd.to_string(), env("u-ps"))),
                // A shell of the user's own, not under any tab.
                41 => Some(("bash.exe --login -i".into(), b"PATH=C:\\x\0".to_vec())),
                _ => None,
            }
        };
        let start = |pid: u32| if pid == 22 { 500 } else { 100 };
        let ends: HashMap<String, u64> =
            ["u-claude", "u-codex", "u-ps"].iter().map(|u| (u.to_string(), 200)).collect();
        let none: HashMap<String, HashSet<String>> = HashMap::new();
        let scan = |want: &[(&'static str, TurnState)], bg: &HashMap<String, HashSet<String>>| {
            let want: HashMap<&str, TurnState> = want.iter().copied().collect();
            let mut got: Vec<String> = win_background_job_uids(&want, &ends, bg, &table, params, start).into_iter().collect();
            got.sort();
            got
        };
        // Mid-turn, a foreground call is the turn, seam or no seam.
        assert!(scan(&[("u-claude", TurnState::Working), ("u-ps", TurnState::Working)], &none).is_empty());
        // Once the turn is over, a shell that outlived it is a job: Claude's and
        // Codex's — not the hook Codex runs, started after the Stop and excluded
        // by name besides.
        assert_eq!(
            scan(&[("u-claude", TurnState::Done), ("u-codex", TurnState::Done)], &none),
            ["u-claude", "u-codex"]
        );
        assert!(scan(&[("u-claude", TurnState::Decision)], &none).is_empty());
        // A PowerShell call the hook recorded as backgrounded is one mid-turn.
        let bg: HashMap<String, HashSet<String>> =
            [("u-ps".to_string(), ["b798ytynj".to_string()].into())].into();
        assert_eq!(scan(&[("u-ps", TurnState::Working)], &bg), ["u-ps"]);
        let other: HashMap<String, HashSet<String>> = [("u-ps".to_string(), ["zzz".to_string()].into())].into();
        assert!(scan(&[("u-ps", TurnState::Working)], &other).is_empty());
        // Only the tabs asked about.
        assert!(scan(&[("u-gone", TurnState::Done)], &none).is_empty());
    }

    #[test]
    fn windows_tool_shell_test_matches_the_measured_spellings() {
        assert_eq!(win_exe_stem("PowerShell.EXE"), "powershell");
        assert_eq!(win_exe_stem("bash"), "bash");
        let snap = "bash.exe -c \"source /c/u/.claude/shell-snapshots/snapshot-bash-1-x.sh && eval 'x'\"";
        assert!(is_win_tool_shell("bash", snap, "claude"));
        assert!(is_win_tool_shell("cmd", "cmd.exe /c powershell -Command $env:CLAUDE_CODE_SHELL_LAUNCHER_SCRIPT", "claude"));
        assert!(is_win_tool_shell("pwsh", "pwsh -Command ls", "codex"));
        // The agent itself, an MCP server, the hook: none.
        assert!(!is_win_tool_shell("claude", snap, crate::app_slug!()));
        assert!(!is_win_tool_shell("node", "node mcp.js", "claude"));
        assert!(!is_win_tool_shell("cmd", "cmd.exe /c npx some-mcp", "claude"));
        let hook = format!("powershell -File C:\\h\\{}", crate::brand::SESSION_HOOK_PS1);
        assert!(!is_win_tool_shell("powershell", &hook, "codex"));
        let tasks: HashSet<String> = ["abc1".to_string()].into();
        assert!(win_cmdline_writes_task("x > \"C:\\t\\tasks\\abc1.output\" 2>&1", &tasks));
        assert!(win_cmdline_writes_task("x > /c/t/tasks/abc1.output", &tasks));
        assert!(!win_cmdline_writes_task("x > \"C:\\t\\tasks\\abc12.output\"", &tasks));
    }

    // ── A Claude question declined with Esc ──────────────────────────────

    fn claude_line(at: chrono::DateTime<chrono::Utc>, mut value: serde_json::Value) -> String {
        value["timestamp"] = at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true).into();
        value.to_string()
    }

    /// The probe's records (`tui_ask_esc`, Claude 2.1.327), paths and ids
    /// scrubbed: the prompt, the `AskUserQuestion` call.
    fn claude_asked(at: chrono::DateTime<chrono::Utc>) -> String {
        let ask = serde_json::json!({"questions": [{"header": "Colours", "question": "Which colours?", "multiSelect": true,
            "options": [{"label": "Red", "description": "warm"}, {"label": "Blue", "description": "cool"}]}]});
        [
            claude_line(at, serde_json::json!({"type": "user", "isSidechain": false, "message": {"role": "user", "content": "ask me"}})),
            claude_line(at, serde_json::json!({"type": "assistant", "isSidechain": false, "message": {"role": "assistant",
                "content": [{"type": "tool_use", "id": "toolu_1", "name": "AskUserQuestion", "input": ask}]}})),
        ]
        .join("\n")
            + "\n"
    }

    /// What Esc on the dialog adds: the rejected result, then the notice.
    fn claude_declined(at: chrono::DateTime<chrono::Utc>, notice: &str, sidechain: bool) -> String {
        [
            claude_line(at, serde_json::json!({"type": "user", "isSidechain": false, "message": {"role": "user",
                "content": [{"type": "tool_result", "content": "The user doesn't want to proceed with this tool use.",
                    "is_error": true, "tool_use_id": "toolu_1"}]}, "toolUseResult": "User rejected tool use"})),
            claude_line(at, serde_json::json!({"type": "user", "isSidechain": sidechain, "message": {"role": "user",
                "content": [{"type": "text", "text": notice}]}})),
            serde_json::json!({"type": "last-prompt", "lastPrompt": "ask me"}).to_string(),
        ]
        .join("\n")
            + "\n"
    }

    const TOOL_NOTICE: &str = "[Request interrupted by user for tool use]";

    #[test]
    fn a_claude_transcript_says_when_a_call_was_declined() {
        let t0 = chrono::DateTime::parse_from_rfc3339("2026-11-18T09:19:37.511Z").unwrap().to_utc();
        let t1 = chrono::DateTime::parse_from_rfc3339("2026-11-18T09:19:39.185Z").unwrap().to_utc();
        let declined = format!("{}{}", claude_asked(t0), claude_declined(t1, TOOL_NOTICE, false));
        assert_eq!(claude_tool_declined_at(&declined), Some(t1.timestamp_millis()));
        // A line cut by the tail's start is skipped, not fatal.
        assert_eq!(claude_tool_declined_at(&declined[40..]), Some(t1.timestamp_millis()));
        // Still waiting, a plain interrupt, a subagent's notice and a call
        // after the notice (the turn went on) are not declines.
        assert_eq!(claude_tool_declined_at(&claude_asked(t0)), None);
        assert_eq!(claude_tool_declined_at(&claude_declined(t1, "[Request interrupted by user]", false)), None);
        assert_eq!(claude_tool_declined_at(&claude_declined(t1, TOOL_NOTICE, true)), None);
        let again = format!("{declined}{}", claude_asked(t1 + chrono::Duration::seconds(1)));
        assert_eq!(claude_tool_declined_at(&again), None);
        assert_eq!(claude_tool_declined_at(""), None);
    }

    /// A tab with a turn record in the project's slice (a fenced tab's hooks
    /// write there), its session id beside it, and a transcripts folder.
    struct ClaudeTab {
        dir: tempfile::TempDir,
        uid: &'static str,
        project: &'static str,
        sid: &'static str,
    }

    impl ClaudeTab {
        fn new(uid: &'static str) -> Self {
            let tab = ClaudeTab {
                dir: tempfile::tempdir().unwrap(),
                uid,
                project: "proj/claude",
                sid: "0b0e1d2c-3a4b-4c5d-8e6f-708192a3b4c5",
            };
            std::fs::create_dir_all(tab.slice()).unwrap();
            std::fs::create_dir_all(tab.projects().join("-scrubbed-work")).unwrap();
            std::fs::write(tab.slice().join(uid), tab.sid).unwrap();
            tab
        }
        fn root(&self) -> PathBuf {
            self.dir.path().join("live_sessions")
        }
        fn slice(&self) -> PathBuf {
            self.root().join(crate::storage::project_key(self.project))
        }
        fn projects(&self) -> PathBuf {
            self.dir.path().join("projects")
        }
        fn log(&self, sid: &str) -> PathBuf {
            self.projects().join("-scrubbed-work").join(format!("{sid}.jsonl"))
        }
        fn record(&self, text: &str) {
            std::fs::write(self.slice().join(format!("{}{TURN_SUFFIX}", self.uid)), text).unwrap();
        }
        fn read_record(&self) -> String {
            std::fs::read_to_string(self.slice().join(format!("{}{TURN_SUFFIX}", self.uid))).unwrap()
        }
        fn settle(&self) -> bool {
            settle_claude_turn(&self.root(), self.uid, Some(self.project), &self.projects())
        }
    }

    #[test]
    fn a_declined_claude_question_is_recorded_done() {
        let tab = ClaudeTab::new("0c1a0de0-1111-4222-8333-444455556601");
        let now = chrono::Utc::now();
        tab.record("decision");
        // Waiting on the question: nothing written.
        std::fs::write(tab.log(tab.sid), claude_asked(now)).unwrap();
        assert!(!tab.settle());
        assert_eq!(tab.read_record(), "decision");
        // Esc: the rejected result and the notice land after the record.
        let esc = now + chrono::Duration::seconds(2);
        std::fs::write(tab.log(tab.sid), format!("{}{}", claude_asked(now), claude_declined(esc, TOOL_NOTICE, false))).unwrap();
        assert!(tab.settle());
        assert_eq!(parse_turn_record(&tab.read_record()), Some(TurnState::Done), "{}", tab.read_record());
        // Done already: nothing more to do.
        assert!(!tab.settle());
        // A link planted at the record is never written through.
        #[cfg(unix)]
        {
            let target = tab.dir.path().join("users-file");
            std::fs::write(&target, "decision").unwrap();
            let name = tab.slice().join(format!("{}{TURN_SUFFIX}", tab.uid));
            std::fs::remove_file(&name).unwrap();
            std::os::unix::fs::symlink(&target, &name).unwrap();
            std::fs::write(tab.log(tab.sid), format!("{}{}\n", claude_asked(now), claude_declined(esc, TOOL_NOTICE, false))).unwrap();
            assert!(!tab.settle());
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "decision");
        }
        forget_claude(tab.uid);
        assert!(!settle_claude_turn(&tab.root(), "../escape", Some(tab.project), &tab.projects()));
    }

    #[test]
    fn a_claude_record_is_left_alone_unless_a_newer_notice_ends_its_decision() {
        let now = chrono::Utc::now();
        let esc = now + chrono::Duration::seconds(2);
        let declined = format!("{}{}", claude_asked(now), claude_declined(esc, TOOL_NOTICE, false));
        // Answered: the result is not an error and no notice follows.
        let tab = ClaudeTab::new("0c1a0de0-1111-4222-8333-444455556602");
        tab.record("decision");
        let answered = claude_line(esc, serde_json::json!({"type": "user", "isSidechain": false, "message": {"role": "user",
            "content": [{"type": "tool_result", "content": "answered", "tool_use_id": "toolu_1"}]}}));
        std::fs::write(tab.log(tab.sid), format!("{}{answered}\n", claude_asked(now))).unwrap();
        assert!(!tab.settle());
        assert_eq!(tab.read_record(), "decision");
        // A stale notice, from before the record was written (an earlier
        // question of the turn), belongs to that question.
        let old = now - chrono::Duration::minutes(5);
        let tab = ClaudeTab::new("0c1a0de0-1111-4222-8333-444455556603");
        tab.record("decision");
        std::fs::write(tab.log(tab.sid), format!("{}{}", claude_asked(old), claude_declined(old, TOOL_NOTICE, false))).unwrap();
        assert!(!tab.settle());
        assert_eq!(tab.read_record(), "decision");
        // Never `working`: a turn in flight is the next hook's to end.
        let tab = ClaudeTab::new("0c1a0de0-1111-4222-8333-444455556604");
        tab.record("working 1");
        std::fs::write(tab.log(tab.sid), &declined).unwrap();
        assert!(!tab.settle());
        assert_eq!(tab.read_record(), "working 1");
        // Another session's transcript, and a subagent's notice in this one.
        let tab = ClaudeTab::new("0c1a0de0-1111-4222-8333-444455556605");
        tab.record("decision");
        std::fs::write(tab.log("9f9f9f9f-0000-4000-8000-000000000000"), &declined).unwrap();
        assert!(!tab.settle());
        std::fs::write(tab.log(tab.sid), format!("{}{}", claude_asked(now), claude_declined(esc, TOOL_NOTICE, true))).unwrap();
        assert!(!tab.settle());
        assert_eq!(tab.read_record(), "decision");
        // Declined another way (the notice differs): stays a decision.
        let tab = ClaudeTab::new("0c1a0de0-1111-4222-8333-444455556606");
        tab.record("decision");
        std::fs::write(tab.log(tab.sid), format!("{}{}", claude_asked(now), claude_declined(esc, "[Request interrupted by user]", false))).unwrap();
        assert!(!tab.settle());
        assert_eq!(tab.read_record(), "decision");
    }

    #[test]
    fn the_claude_settle_runs_on_its_own_clock_not_the_channels_timeout() {
        // A neighbour's records arrive every 500 ms and the channel never
        // times out: the settle must still come round every `JOB_POLL`.
        let start = Instant::now();
        let mut last = start;
        let mut runs = 0;
        for tick in 1..=20u32 {
            if settle_due(&mut last, start + Duration::from_millis(500) * tick) {
                runs += 1;
            }
        }
        // 10 s of events: due at 2 s, 4 s, ... 10 s.
        assert_eq!(runs, 5);
        // Not before the interval has passed.
        let mut last = start;
        assert!(!settle_due(&mut last, start + JOB_POLL - Duration::from_millis(1)));
        assert!(settle_due(&mut last, start + JOB_POLL));
        assert_eq!(last, start + JOB_POLL);
    }

    #[test]
    fn an_unchanged_claude_transcript_is_not_read_again() {
        let tab = ClaudeTab::new("0c1a0de0-1111-4222-8333-444455556607");
        let now = chrono::Utc::now();
        tab.record("decision");
        let declined = format!("{}{}", claude_asked(now), claude_declined(now + chrono::Duration::seconds(2), TOOL_NOTICE, false));
        // The same bytes with every `user` spelled `usex`: no notice to find.
        let blind = declined.replace("\"type\":\"user\"", "\"type\":\"usex\"");
        assert_eq!(blind.len(), declined.len());
        std::fs::write(tab.log(tab.sid), &blind).unwrap();
        assert!(!tab.settle());
        // Swapped in at the same length: the remembered length says nothing new.
        std::fs::write(tab.log(tab.sid), &declined).unwrap();
        assert!(!tab.settle());
        assert_eq!(tab.read_record(), "decision");
        // Any growth reads it again.
        std::fs::write(tab.log(tab.sid), format!("{declined}\n")).unwrap();
        assert!(tab.settle());
        forget_claude(tab.uid);
    }
}
