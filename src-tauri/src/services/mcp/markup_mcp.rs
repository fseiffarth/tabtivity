//! **The markup MCP** — `markup_list` / `markup_read` / `markup_ask` /
//! `markup_withdraw` / `markup_done`, served to a local project-agent tab as
//! the server `<slug>-markup` on `/mcp/markup` (`Caller::Marker`). Plans:
//! `docs/markup_objects_plan.md` §2.4 (the lane on markup objects),
//! `docs/done/markup_questions_mcp_plan.md`, `docs/done/markup_tick_approve_plan.md`.
//!
//! Every agent tab of a project can list the project's open markups
//! (`services::markups`, one object per marked file), read one, ask the user
//! about it and tick its marks off; questions and ticks hang on the markup,
//! not on a tab. The ask does **not** block: it returns `shown` at once and
//! the agent ends its turn. The user's answer comes back as a prompt typed
//! into the asking tab — the view builds it here ([`answer`]) and queues it
//! for the asker's schedule target. Agents never write marks and never
//! finish a markup.
//!
//! Shape of the lane, copied from its siblings: wired like help
//! (`services::help_mcp`), refusals like git push (`services::git_push_mcp`):
//! every refusal is a normal tool result with a fixed `category` (`invalid`,
//! `file_not_found`, `markup_not_found`, `budget`, `off`) and one `message`.
//! The audit ring keeps session, tool and category of every tool call and
//! refusal, never the text ([`audited`]).
//!
//! Asks live in memory (they are bound to a live session: the answer is a
//! prompt typed into the asking tab), keyed by `(project, markup id)`, each
//! with its asker (schedule target + session). One open ask per asking tab:
//! a new one supersedes that tab's. An ask ends when answered, withdrawn,
//! dismissed, after 24 h ([`RETENTION`]), and when its session is gone. Ticks
//! are written into the object (`markups::add_ticks`). A `file` is resolved
//! under the project folder `projects.json` records, never the in-folder
//! `project.json`.
//!
//! **Two processes** (`docs/headless_mcp_plan.md`, phase 1b): the window and
//! the Mobile host each serve this lane for the tabs they spawned, each with
//! its own in-memory asks — `root_mcp::session_alive` stays a complete
//! liveness check. The objects are on disk and shared. The views reach both
//! processes' asks through `commands::markup_mcp` ([`merge_asks`]).
//!
//! `AppHandle`-free: the window learns of changes through a hook the command
//! layer installs ([`set_change_hook`], `commands::markup_mcp`; the Mobile
//! host's hook pokes an open window instead).

use std::collections::BTreeMap;
use crate::services::root_mcp_security::{admit_keyed, RollingWindows, HOUR};
use app_core::sync::LockExt;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::services::markups::{self, FileRef, MarkupObject, RoundState};
use crate::services::mobile_control::{files, markup, outbox};
use crate::services::root_mcp::{Caller, Session};

pub const SERVER_NAME: &str = concat!(crate::app_slug!(), "-markup");
/// Rung (no payload) whenever an ask opens, closes or expires.
pub const CHANGED_EVENT: &str = "markup-mcp-changed";
/// The agent CLIs every lane names its server to for one launch
/// (`root_mcp::WIRED_CLIS`); tool-tagged local Vibe models get it through
/// Vibe's env layer. Every other agent CLI gets the env pair, which the
/// `<slug>-mcp` command reads.
pub const WIRED_CLIS: &[&str] = crate::services::root_mcp::WIRED_CLIS;

pub const TOOL_LIST: &str = "markup_list";
pub const TOOL_READ: &str = "markup_read";
pub const TOOL_ASK: &str = "markup_ask";
pub const TOOL_WITHDRAW: &str = "markup_withdraw";
pub const TOOL_DONE: &str = "markup_done";
/// The tools, in the order `tools/list` gives them.
pub const TOOLS: &[&str] = &[TOOL_LIST, TOOL_READ, TOOL_ASK, TOOL_WITHDRAW, TOOL_DONE];

pub const INSTRUCTIONS: &str = concat!("The user's markups in ", crate::app_name!(), ": each marked PDF, picture or 3D model view of this project has one markup (a handle like `mk-1a2b3c4d`) holding the user's marks, the rounds sent to agent tabs, questions and ticks, open to every agent tab of the project. markup_list shows the project's open markups; markup_read shows one again as text — each round's marks with their references (`p<page> m<mark>`) and a ✓ on the ones already ticked, then marks the user has drawn but not sent yet, which you must not act on unless the user asks. When a mark leaves you a choice the markup prompt says to ask about, call markup_ask with the markup (or its file) and up to four questions, each with 2–6 options, the 1-based page and a short quote of the page's own words the mark is on; the user taps an answer beside the file. markup_ask returns at once — the answer arrives as your next prompt, so end your turn after asking. A new ask replaces this tab's open one; markup_withdraw takes one back. After you have made the change a mark asks for, call markup_done with the markup, the round and each handled mark's page and mark number; the user sees a tick on each and approves it. Without `markup` or `file`, a call means the markup last sent to this tab, else the project's only one. You never change or remove marks yourself. Every refusal is a normal result with a fixed `category` and a `message`. Budget per tab and hour: twenty asks, sixty markup_done calls, 120 markup_list and markup_read calls.");

/// Bounds, in characters after cleaning (`file` in bytes).
pub const MAX_QUESTIONS: usize = 4;
pub const MAX_QUESTION_CHARS: usize = 400;
pub const MAX_HEADER_CHARS: usize = 24;
pub const MIN_OPTIONS: usize = 2;
pub const MAX_OPTIONS: usize = 6;
pub const MAX_LABEL_CHARS: usize = 80;
pub const MAX_DESCRIPTION_CHARS: usize = 200;
pub const MAX_QUOTE_CHARS: usize = 200;
/// A typed **Other…** answer.
pub const MAX_OTHER_CHARS: usize = 500;
pub const MAX_FILE_BYTES: usize = 1024;
/// The highest page a question may name (the markup's own page bound).
pub const MAX_PAGE: u32 = 100_000;
/// `markup_ask` calls per tab per rolling hour, taken before any work.
pub const ASKS_PER_HOUR: usize = 20;
/// How long an ask lives, open or closed.
pub const RETENTION: Duration = Duration::from_secs(24 * 3600);
/// Records kept at most; the oldest closed ones go first.
const MAX_RECORDS: usize = 1000;
/// Marks one `markup_done` call may tick.
pub const MAX_TICK_MARKS: usize = 200;
/// The highest mark number a tick may name: a Submit carries at most
/// `markup::MAX_MARKS` marks, so no page holds more.
pub const MAX_MARK: u32 = markup::MAX_MARKS as u32;
/// `markup_done` calls per tab per rolling hour, counted apart from the asks.
pub const TICK_CALLS_PER_HOUR: usize = 60;
/// `markup_list` + `markup_read` calls per tab per rolling hour.
pub const READS_PER_HOUR: usize = 120;
/// The longest `markup_read` text: twice a markup prompt.
pub const MAX_READ_BYTES: usize = markup::MAX_PROMPT_BYTES * 2;
/// Handles a `markup_not_found` refusal names.
const MAX_NAMED: usize = 10;
/// A question's text in the answer prompt when the whole would not fit.
const CLIPPED_QUESTION_CHARS: usize = 120;

// ── Asks ────────────────────────────────────────────────────────────────────

/// One question as validated and cleaned; what the views render.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub question: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<String>,
    pub options: Vec<Choice>,
    pub multi_select: bool,
    /// 1-based.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State { Open, Answered, Superseded, Withdrawn, Dismissed }

#[derive(Clone, Debug)]
struct Ask {
    id: String,
    /// The `Session::id` that asked; the ask dies with it.
    session: String,
    project: String,
    /// The markup's handle.
    markup: String,
    /// The asking tab's schedule target: the answer is queued for it.
    target: String,
    /// The markup's file, project-relative, for the answer prompt.
    file: String,
    /// The state dir the markup lives in, for ending it when this closes.
    state_dir: PathBuf,
    questions: Vec<Question>,
    created: Instant,
    created_at: String,
    state: State,
    /// Set when answered: what [`reopen`] must be shown to undo exactly that
    /// answer when its prompt could not be delivered.
    receipt: Option<String>,
}

/// Who asked: the tab the answer goes to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asker {
    pub schedule_target_id: String,
}

/// An open ask as the views get it: no session or project id.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AskView {
    pub id: String,
    /// The markup's handle.
    pub markup: String,
    /// The markup's file, project-relative.
    pub file: Option<String>,
    /// The file's leaf name — what the phone is shown instead of the path.
    pub file_name: Option<String>,
    pub created_at: String,
    pub questions: Vec<Question>,
    pub asker: Asker,
}

fn store() -> &'static Mutex<Vec<Ask>> {
    static STORE: OnceLock<Mutex<Vec<Ask>>> = OnceLock::new();
    #[cfg(test)]
    if as_host::active() {
        static HOST: OnceLock<Mutex<Vec<Ask>>> = OnceLock::new();
        return HOST.get_or_init(Default::default);
    }
    STORE.get_or_init(Default::default)
}

/// Tests only: the asks are process-wide, and the Mobile host and the window
/// are two processes. On a thread inside [`as_host::run`] the store is a
/// second one, so a test can have the host hold an ask and the window see it
/// only through the peer (`commands::markup_mcp`).
#[cfg(test)]
pub(crate) mod as_host {
    use std::cell::Cell;
    thread_local! { static HOST: Cell<bool> = const { Cell::new(false) }; }
    pub fn active() -> bool { HOST.with(Cell::get) }
    pub fn run<T>(work: impl FnOnce() -> T) -> T {
        struct Restore(bool);
        impl Drop for Restore { fn drop(&mut self) { HOST.with(|h| h.set(self.0)); } }
        let _restore = Restore(HOST.with(|h| h.replace(true)));
        work()
    }
}

/// Set once by the command layer; called after any change of the open asks,
/// so the window learns of it without an `AppHandle` here.
static CHANGE_HOOK: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
pub fn set_change_hook(hook: Box<dyn Fn() + Send + Sync>) { let _ = CHANGE_HOOK.set(hook); }
fn changed() { if let Some(hook) = CHANGE_HOOK.get() { hook(); } }

/// A markup whose ask closed: it ends now if it holds nothing else
/// (`markups::end_if_empty`, §1.1).
type Closed = (PathBuf, String, String);

fn closed_of(ask: &Ask) -> Closed { (ask.state_dir.clone(), ask.project.clone(), ask.markup.clone()) }

/// Drop day-old records and every record whose session no longer holds a
/// token; cap the store. The markups whose open asks went.
fn prune(list: &mut Vec<Ask>) -> Vec<Closed> {
    let alive = |a: &Ask| a.created.elapsed() < RETENTION && crate::services::root_mcp::session_alive(&a.session);
    let closed: Vec<Closed> = list.iter().filter(|a| a.state == State::Open && !alive(a)).map(closed_of).collect();
    list.retain(alive);
    while list.len() > MAX_RECORDS {
        let at = list.iter().position(|a| a.state != State::Open).unwrap_or(0);
        list.remove(at);
    }
    closed
}

/// After the store's lock is dropped: end each markup an ask closed on that
/// no open ask of this process holds any more. (An ask of the other process
/// on the same empty markup is not seen here: `docs/context/markup_mcp.md`
/// Known limits.)
fn settle(closed: Vec<Closed>) {
    for (state_dir, project, markup) in closed {
        let held = store().lock_ok().iter().any(|a| a.state == State::Open && a.project == project && a.markup == markup);
        if !held {
            let _ = markups::end_if_empty(&state_dir, &project, &markup, false);
        }
    }
}

/// Prune now and ring the hook when an open ask went — after a tab's token
/// was revoked (PTY exit, MCP session access). Whether anything changed.
pub fn sweep() -> bool {
    let closed = prune(&mut store().lock_ok());
    let gone = !closed.is_empty();
    settle(closed);
    if gone { changed(); }
    gone
}

fn view(ask: &Ask) -> AskView {
    AskView {
        id: ask.id.clone(),
        markup: ask.markup.clone(),
        file: Some(ask.file.clone()),
        file_name: Some(outbox::sent_name(ask.file.rsplit('/').next().unwrap_or(&ask.file)).to_string()),
        created_at: ask.created_at.clone(),
        questions: ask.questions.clone(),
        asker: Asker { schedule_target_id: ask.target.clone() },
    }
}

/// The open asks matching `keep`, after a prune.
fn open_where(keep: impl Fn(&Ask) -> bool) -> Vec<AskView> {
    let mut asks = store().lock_ok();
    let closed = prune(&mut asks);
    let out = asks.iter().filter(|a| a.state == State::Open && keep(a)).map(view).collect();
    drop(asks);
    let gone = !closed.is_empty();
    settle(closed);
    if gone { changed(); }
    out
}

/// The open asks on one markup, from every tab of this process.
pub fn list(project: &str, markup: &str) -> Vec<AskView> {
    open_where(|a| a.project == project && a.markup == markup)
}

/// Every open ask of the project, by markup: for the list rows' counts.
pub fn list_project(project: &str) -> Vec<AskView> {
    open_where(|a| a.project == project)
}

/// Whether `asked` and `shown` (both project-relative) are the same file:
/// equal paths, or — when either is an outbox file — the same leaf without
/// the send stamps. Kept for the tab-scoped adapters ([`list_asker`]).
pub fn same_file(asked: &str, shown: &str) -> bool {
    if asked == shown { return true; }
    let in_outbox = |rel: &str| rel.strip_prefix(outbox::OUTBOX_DIR).and_then(|r| r.strip_prefix('/')).is_some();
    if !in_outbox(asked) && !in_outbox(shown) { return false; }
    let leaf = |rel: &str| outbox::sent_name(rel.rsplit('/').next().unwrap_or(rel)).to_string();
    leaf(asked) == leaf(shown)
}

/// Which file a tab-scoped view shows, for [`list_asker`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shown<'a> {
    /// No view in particular: every open ask.
    All,
    /// This project-relative path.
    File(&'a str),
    /// A path that does not resolve under the project: none.
    Elsewhere,
}

/// The open asks one tab made, for the view showing `shown` — the adapter
/// behind the old tab-scoped routes (plan decision 13): an older phone
/// bundle asks per tab, not per markup.
pub fn list_asker(project: &str, target: &str, shown: Shown) -> Vec<AskView> {
    open_where(|a| {
        a.project == project && a.target == target && match shown {
            Shown::All => true,
            Shown::File(shown) => same_file(&a.file, shown),
            Shown::Elsewhere => false,
        }
    })
}

/// The newest-first creation time of an ask view.
fn created_at(ask: &AskView) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(&ask.created_at).ok()
}

/// The asks one process holds and the asks its peer holds
/// (`commands::markup_mcp`): each process keeps at most one open ask per
/// asking tab, and a tab asks of the process that spawned it. Both can hold
/// one for the same tab only across a respawn by the other process, until
/// the first sweeps its dead session — the newer one is the ask the agent
/// means. One ask seen twice (the same id) is one. Oldest first.
pub fn merge_asks(local: Vec<AskView>, peer: Vec<AskView>) -> Vec<AskView> {
    let mut all = local;
    for ask in peer {
        if !all.iter().any(|a| a.id == ask.id) { all.push(ask); }
    }
    let mut keep: Vec<AskView> = Vec::new();
    for ask in all {
        match keep.iter().position(|k| k.asker == ask.asker) {
            // The newer wins; an unreadable time loses, the earlier-listed
            // (this process's) wins a tie.
            Some(at) => if created_at(&ask) > created_at(&keep[at]) { keep[at] = ask; },
            None => keep.push(ask),
        }
    }
    keep.sort_by_key(created_at);
    keep
}

// ── The tab's markup ────────────────────────────────────────────────────────

/// The markup each tab last dealt with, by `(project, schedule target)`: set
/// when a Submit names the tab as its target ([`note_markup`]) and by the
/// tab's own read, ask and done. Memory only; the rounds on disk are the
/// fallback.
fn last_markups() -> &'static Mutex<BTreeMap<(String, String), String>> {
    static LAST: OnceLock<Mutex<BTreeMap<(String, String), String>>> = OnceLock::new();
    LAST.get_or_init(Default::default)
}

/// A Submit (or the tab itself) made `markup` this tab's current one.
pub fn note_markup(project: &str, target: &str, markup: &str) {
    let mut last = last_markups().lock_ok();
    if last.len() > 4096 { last.clear(); }
    last.insert((project.to_string(), target.to_string()), markup.to_string());
}

// ── Answers ─────────────────────────────────────────────────────────────────

/// One question's answer as a viewer sends it: option indices (0-based, into
/// that question's `options`) and/or a typed **Other…** text.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    #[serde(default)]
    pub options: Vec<usize>,
    #[serde(default)]
    pub other: Option<String>,
}

/// Why an answer or a dismissal was not taken. Wire codes for the frontend.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnswerError {
    /// A newer ask of the same tab replaced this one.
    Superseded,
    /// Already answered (another view was faster).
    Answered,
    /// Withdrawn, dismissed, expired, its tab gone — or never this target's.
    Gone,
    /// The answers do not fit the questions.
    Invalid,
}
impl AnswerError {
    pub fn code(self) -> &'static str {
        match self {
            AnswerError::Superseded => "superseded",
            AnswerError::Answered => "answered",
            AnswerError::Gone => "gone",
            AnswerError::Invalid => "invalid_answer",
        }
    }
}

/// Find the open ask `id` of the project.
fn open_index(list: &[Ask], project: &str, id: &str) -> Result<usize, AnswerError> {
    let at = list.iter().position(|a| a.id == id && a.project == project).ok_or(AnswerError::Gone)?;
    match list[at].state {
        State::Open => Ok(at),
        State::Answered => Err(AnswerError::Answered),
        State::Superseded => Err(AnswerError::Superseded),
        State::Withdrawn | State::Dismissed => Err(AnswerError::Gone),
    }
}

/// One question's answer as the prompt words it, or `Invalid`.
fn answer_text(question: &Question, answer: &Answer) -> Result<String, AnswerError> {
    let other = match answer.other.as_deref() {
        None => None,
        Some(text) => {
            let text = clean(text);
            if text.is_empty() || text.chars().count() > MAX_OTHER_CHARS { return Err(AnswerError::Invalid); }
            Some(text)
        }
    };
    let mut picked = answer.options.clone();
    picked.sort_unstable();
    picked.dedup();
    if picked.len() != answer.options.len() || picked.iter().any(|&i| i >= question.options.len()) {
        return Err(AnswerError::Invalid);
    }
    let count = picked.len() + usize::from(other.is_some());
    if count == 0 || (!question.multi_select && count != 1) { return Err(AnswerError::Invalid); }
    let mut parts: Vec<String> = picked.iter().map(|&i| question.options[i].label.clone()).collect();
    if let Some(other) = other { parts.push(format!("Other: {other}")); }
    Ok(parts.join("; "))
}

/// A taken answer: the prompt to queue into the asking tab, the tab
/// (`target`, its schedule target id), and the receipt that lets [`reopen`]
/// undo this very answer when the prompt could not be queued.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Answered {
    pub prompt: String,
    pub receipt: String,
    pub target: String,
}

pub fn mint_receipt() -> String {
    crate::services::root_mcp::mint_token().map(|t| t[..16].to_string())
        .unwrap_or_else(|| format!("{:x}", chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()))
}

/// A receipt a caller minted itself ([`answer_as`]): what [`mint_receipt`]
/// makes, bounded so a peer's frame cannot plant anything else.
pub fn valid_receipt(receipt: &str) -> bool {
    (8..=64).contains(&receipt.len()) && receipt.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// The user's answer to the open ask `id`: checks every answer against its
/// question, marks the ask answered and returns the prompt to queue into the
/// asking tab. A refused answer changes nothing.
pub fn answer(project: &str, id: &str, answers: &[Answer]) -> Result<Answered, AnswerError> {
    answer_as(project, id, answers, None)
}

/// [`answer`] under a receipt the caller chose (`None`: one minted here). The
/// window answers a Mobile host ask this way: should the host's reply be
/// lost, the window still holds the receipt and can [`reopen`] the ask it
/// closed. A receipt that is not [`valid_receipt`] is `Invalid`.
pub fn answer_as(project: &str, id: &str, answers: &[Answer], receipt: Option<&str>) -> Result<Answered, AnswerError> {
    if receipt.is_some_and(|r| !valid_receipt(r)) { return Err(AnswerError::Invalid); }
    let mut asks = store().lock_ok();
    let closed = prune(&mut asks);
    let result = (|| {
        let at = open_index(&asks, project, id)?;
        let ask = &asks[at];
        if answers.len() != ask.questions.len() { return Err(AnswerError::Invalid); }
        let lines = ask.questions.iter().zip(answers)
            .map(|(q, a)| answer_text(q, a).map(|text| (q.question.clone(), text)))
            .collect::<Result<Vec<_>, _>>()?;
        let prompt = answer_prompt(Some(&ask.file), &lines);
        let receipt = receipt.map_or_else(mint_receipt, str::to_string);
        let target = ask.target.clone();
        asks[at].state = State::Answered;
        asks[at].receipt = Some(receipt.clone());
        Ok(Answered { prompt, receipt, target })
    })();
    drop(asks);
    // An answered markup is not ended here: a failed delivery reopens the
    // ask, and an answer usually brings more work. A later write, the round's
    // end or Finish does.
    let gone = !closed.is_empty();
    settle(closed);
    if gone || result.is_ok() { changed(); }
    result
}

/// Undo the answer `receipt` names because its prompt never reached the tab:
/// the ask is open again. Only that answer is undone — another view's answer
/// (`answered`), an ask a newer one of the same tab has replaced since
/// (`superseded`), one the agent withdrew after it was answered (`answered`:
/// `markup_withdraw` spends the receipt), or one withdrawn, expired or whose
/// tab is gone (`gone`) stays closed. Reopening an ask already open again is
/// not an error.
pub fn reopen(project: &str, id: &str, receipt: &str) -> Result<(), AnswerError> {
    let mut asks = store().lock_ok();
    let closed = prune(&mut asks);
    let result = (|| {
        let at = asks.iter().position(|a| a.id == id && a.project == project).ok_or(AnswerError::Gone)?;
        match asks[at].state {
            State::Open => return Ok(false),
            State::Answered if asks[at].receipt.as_deref() == Some(receipt) => {}
            State::Answered => return Err(AnswerError::Answered),
            State::Superseded => return Err(AnswerError::Superseded),
            State::Withdrawn | State::Dismissed => return Err(AnswerError::Gone),
        }
        // A newer ask of the same tab came in after the answer: it is the open one.
        let target = asks[at].target.clone();
        if asks[at + 1..].iter().any(|a| a.project == project && a.target == target) {
            return Err(AnswerError::Superseded);
        }
        asks[at].state = State::Open;
        asks[at].receipt = None;
        Ok(true)
    })();
    drop(asks);
    let gone = !closed.is_empty();
    settle(closed);
    if gone || result == Ok(true) { changed(); }
    result.map(|_| ())
}

/// **Answer in chat instead**: close the open ask `id` without a prompt.
/// Dismissing one already closed is not an error — the card is gone either way.
pub fn dismiss(project: &str, id: &str) -> Result<(), AnswerError> {
    let mut asks = store().lock_ok();
    let mut closed = prune(&mut asks);
    let gone = !closed.is_empty();
    let shut = match open_index(&asks, project, id) {
        Ok(at) => { asks[at].state = State::Dismissed; closed.push(closed_of(&asks[at])); true }
        Err(_) => false,
    };
    drop(asks);
    settle(closed);
    if gone || shut { changed(); }
    Ok(())
}

/// Cut `text` to at most `max` bytes on a character boundary, marking the cut.
fn clip(text: &str, max: usize) -> String {
    if text.len() <= max { return text.to_string(); }
    let room = max.saturating_sub('…'.len_utf8());
    let mut out: String = text.char_indices().take_while(|(i, c)| i + c.len_utf8() <= room).map(|(_, c)| c).collect();
    out.push('…');
    out
}

fn clip_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max { return text.to_string(); }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// The answer prompt: English, deterministic, one line per question, capped
/// at the markup budget (`markup::MAX_PROMPT_BYTES`). It never starts with a
/// CLI command character — the fixed first line sees to that. Every piece was
/// cleaned to one line when it was stored or answered.
pub fn answer_prompt(file: Option<&str>, lines: &[(String, String)]) -> String {
    let head = match file {
        Some(file) => format!("My answers to your markup questions on `{file}`:"),
        None => "My answers to your markup questions:".to_string(),
    };
    let render = |question: &dyn Fn(&str) -> String, answer: &dyn Fn(&str, usize) -> String| {
        let mut out = head.clone();
        for (n, (q, a)) in lines.iter().enumerate() {
            let prefix = format!("\n{}. {} → ", n + 1, question(q));
            let text = answer(a, prefix.len());
            out.push_str(&prefix);
            out.push_str(&text);
        }
        out
    };
    let full = render(&|q| q.to_string(), &|a, _| a.to_string());
    if full.len() <= markup::MAX_PROMPT_BYTES { return full; }
    // Too long: shorten the questions first (the answers are what matters),
    // then share what is left evenly between the answers.
    let short = render(&|q| clip_chars(q, CLIPPED_QUESTION_CHARS), &|a, _| a.to_string());
    if short.len() <= markup::MAX_PROMPT_BYTES { return short; }
    let per_line = markup::MAX_PROMPT_BYTES.saturating_sub(head.len()) / lines.len().max(1);
    render(&|q| clip_chars(q, CLIPPED_QUESTION_CHARS), &|a, used| clip(a, per_line.saturating_sub(used)))
}

// ── Validation ──────────────────────────────────────────────────────────────

/// `strip_invisible`, then whitespace collapsed: one line, no hidden text.
pub fn clean(text: &str) -> String {
    crate::services::root_mcp_mail::strip_invisible(text).split_whitespace().collect::<Vec<_>>().join(" ")
}

// ── Validation ──────────────────────────────────────────────────────────────

/// Which markup a call names: a handle, or a file as the prompt named it.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    #[serde(default)]
    markup: Option<String>,
    #[serde(default)]
    file: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AskArgs {
    #[serde(default)]
    markup: Option<String>,
    #[serde(default)]
    file: Option<String>,
    questions: Vec<QuestionArgs>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct QuestionArgs {
    question: String,
    #[serde(default)]
    header: Option<String>,
    options: Vec<OptionArgs>,
    #[serde(default)]
    multi_select: Option<bool>,
    #[serde(default)]
    page: Option<u32>,
    #[serde(default)]
    quote: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OptionArgs {
    label: String,
    #[serde(default)]
    description: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WithdrawArgs { id: String }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReadArgs {
    #[serde(default)]
    markup: Option<String>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    round: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DoneArgs {
    #[serde(default)]
    markup: Option<String>,
    #[serde(default)]
    file: Option<String>,
    round: String,
    marks: Vec<MarkRef>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MarkRef { page: u32, mark: u32 }

/// `markup` and `file` as given: trimmed, blank is absent, bounded.
fn target_of(markup: Option<String>, file: Option<String>) -> Result<Target, String> {
    let markup = markup.map(|m| m.trim().to_string()).filter(|m| !m.is_empty());
    if markup.as_deref().is_some_and(|m| !markups::valid_handle(m)) {
        return Err("`markup` is a handle as markup_list gives it (`mk-` and eight hex digits)".into());
    }
    let file = file.map(|f| f.trim().to_string()).filter(|f| !f.is_empty());
    if file.as_deref().is_some_and(|f| f.len() > MAX_FILE_BYTES) {
        return Err(format!("`file` is longer than {MAX_FILE_BYTES} bytes"));
    }
    Ok(Target { markup, file })
}

/// A validated `markup_done`: the markup, the round and the marks, in
/// first-named order with duplicates collapsed.
struct ParsedDone { target: Target, round: String, marks: Vec<(u32, u32)> }

fn parse_done(args: &Value) -> Result<ParsedDone, String> {
    let args: DoneArgs = serde_json::from_value(args.clone()).map_err(|e| format!("invalid arguments: {e}"))?;
    let target = target_of(args.markup, args.file)?;
    if !markup::valid_round(&args.round) {
        return Err(format!("`round` is the id the markup prompt names (1–{} lowercase letters and digits)", markup::MAX_ROUND_CHARS));
    }
    if args.marks.is_empty() || args.marks.len() > MAX_TICK_MARKS {
        return Err(format!("tick 1–{MAX_TICK_MARKS} marks per call"));
    }
    let mut marks: Vec<(u32, u32)> = Vec::with_capacity(args.marks.len());
    for m in args.marks {
        if m.page == 0 || m.page > MAX_PAGE { return Err(format!("`page` is 1-based, at most {MAX_PAGE}")); }
        if m.mark == 0 || m.mark > MAX_MARK { return Err(format!("`mark` is 1-based, at most {MAX_MARK}")); }
        if !marks.contains(&(m.page, m.mark)) { marks.push((m.page, m.mark)); }
    }
    Ok(ParsedDone { target, round: args.round, marks })
}

/// A required text: cleaned, non-empty, at most `max` characters.
fn required(field: &str, text: &str, max: usize) -> Result<String, String> {
    let text = clean(text);
    if text.is_empty() { return Err(format!("`{field}` is empty")); }
    if text.chars().count() > max { return Err(format!("`{field}` is longer than {max} characters")); }
    Ok(text)
}
/// An optional text: absent and blank are both `None`.
fn optional(field: &str, text: Option<&str>, max: usize) -> Result<Option<String>, String> {
    match text.map(clean).filter(|t| !t.is_empty()) {
        Some(t) if t.chars().count() > max => Err(format!("`{field}` is longer than {max} characters")),
        other => Ok(other),
    }
}

/// A validated `markup_ask`: the cleaned questions and the markup it names.
struct Parsed { target: Target, questions: Vec<Question> }

fn parse_ask(args: &Value) -> Result<Parsed, String> {
    let args: AskArgs = serde_json::from_value(args.clone()).map_err(|e| format!("invalid arguments: {e}"))?;
    if args.questions.is_empty() || args.questions.len() > MAX_QUESTIONS {
        return Err(format!("ask 1–{MAX_QUESTIONS} questions"));
    }
    let target = target_of(args.markup, args.file)?;
    let mut questions = Vec::with_capacity(args.questions.len());
    for q in args.questions {
        if q.options.len() < MIN_OPTIONS || q.options.len() > MAX_OPTIONS {
            return Err(format!("each question needs {MIN_OPTIONS}–{MAX_OPTIONS} options"));
        }
        let mut options: Vec<Choice> = Vec::with_capacity(q.options.len());
        for o in q.options {
            let label = required("label", &o.label, MAX_LABEL_CHARS)?;
            if options.iter().any(|c| c.label == label) { return Err(format!("two options are both labelled \"{label}\"")); }
            options.push(Choice { label, description: optional("description", o.description.as_deref(), MAX_DESCRIPTION_CHARS)? });
        }
        if q.page.is_some_and(|p| p == 0 || p > MAX_PAGE) { return Err(format!("`page` is 1-based, at most {MAX_PAGE}")); }
        questions.push(Question {
            question: required("question", &q.question, MAX_QUESTION_CHARS)?,
            header: optional("header", q.header.as_deref(), MAX_HEADER_CHARS)?,
            options,
            multi_select: q.multi_select.unwrap_or(false),
            page: q.page,
            quote: optional("quote", q.quote.as_deref(), MAX_QUOTE_CHARS)?,
        });
    }
    Ok(Parsed { target, questions })
}

/// Where `file` (as the markup prompt named it: project-relative, or an
/// absolute path below the project) sits in the project whose folder is
/// `root`, project-relative. Lexical and strict (`markup::resolve_local_source`:
/// plain names only, hidden names refused but the outbox), and — with
/// `prove` — the file must be a regular file reached with no link on the way
/// (`files` / `outbox`). Never a path a prompt could not quote.
pub fn resolve_file(root: &Path, file: &str, prove: bool) -> Result<String, String> {
    let file = file.strip_prefix("./").unwrap_or(file);
    if file.is_empty() || file.len() > MAX_FILE_BYTES || file.contains('\\')
        || file.chars().any(|c| c.is_control() || c == '`') {
        return Err("not a project path".into());
    }
    let path = Path::new(file);
    // Checked as written: joined onto a Windows `\\?\` root, a `..` is folded
    // away before any component check could refuse it.
    if !path.is_absolute() && file.split('/').any(|segment| matches!(segment, "" | "." | "..")) {
        return Err("not a project path".into());
    }
    let absolute = if path.is_absolute() { path.to_path_buf() } else { root.join(path) };
    let source = markup::resolve_local_source(root, &absolute).map_err(|e| e.code().to_string())?;
    let rel = match &source {
        markup::ResolvedSource::Files(rel) => rel.clone(),
        markup::ResolvedSource::Outbox(leaf) => format!("{}/{leaf}", outbox::OUTBOX_DIR),
    };
    if prove {
        let found = match &source {
            markup::ResolvedSource::Files(rel) => files::exists(root, rel),
            markup::ResolvedSource::Outbox(leaf) => outbox::exists(root, leaf),
        };
        if !found { return Err("file_not_found".into()); }
    }
    Ok(rel)
}

/// The markup identity of `file` under `root` (`resolve_file`, proven to
/// exist; an outbox copy of a project file is that file's, `markups::identity`).
fn file_ref(root: &Path, file: &str) -> Result<FileRef, String> {
    let rel = resolve_file(root, file, true)?;
    let source = match rel.strip_prefix(outbox::OUTBOX_DIR).and_then(|r| r.strip_prefix('/')) {
        Some(leaf) => markup::ResolvedSource::Outbox(leaf.to_string()),
        None => markup::ResolvedSource::Files(rel),
    };
    Ok(markups::identity(root, &source))
}

// ── Budget ──────────────────────────────────────────────────────────────────

fn rates() -> &'static Mutex<RollingWindows> {
    static RATES: OnceLock<Mutex<RollingWindows>> = OnceLock::new();
    RATES.get_or_init(Default::default)
}
fn tick_rates() -> &'static Mutex<RollingWindows> {
    static RATES: OnceLock<Mutex<RollingWindows>> = OnceLock::new();
    RATES.get_or_init(Default::default)
}
fn read_rates() -> &'static Mutex<RollingWindows> {
    static RATES: OnceLock<Mutex<RollingWindows>> = OnceLock::new();
    RATES.get_or_init(Default::default)
}
/// `limit` calls per tab in `rates`, rolling; a refused call takes nothing.
fn admit_in(rates: &Mutex<RollingWindows>, tab: &str, limit: usize) -> bool {
    admit_keyed(&mut rates.lock_ok(), tab, limit, HOUR, Instant::now())
}
/// [`ASKS_PER_HOUR`] `markup_ask` calls per tab.
fn admit_rate(tab: &str) -> bool { admit_in(rates(), tab, ASKS_PER_HOUR) }
/// [`TICK_CALLS_PER_HOUR`] `markup_done` calls per tab, apart from the asks.
fn admit_tick(tab: &str) -> bool { admit_in(tick_rates(), tab, TICK_CALLS_PER_HOUR) }
/// [`READS_PER_HOUR`] `markup_list` + `markup_read` calls per tab.
fn admit_read(tab: &str) -> bool { admit_in(read_rates(), tab, READS_PER_HOUR) }

// ── MCP ─────────────────────────────────────────────────────────────────────

/// The fixed refusal categories, the only thing the audit ring keeps.
const INVALID: &str = "invalid";
const FILE_NOT_FOUND: &str = "file_not_found";
const MARKUP_NOT_FOUND: &str = "markup_not_found";
const BUDGET: &str = "budget";
const OFF: &str = "off";

fn refused(category: &'static str, message: impl Into<String>) -> Value {
    json!({"status": "refused", "category": category, "message": message.into()})
}

fn over_budget(message: String) -> Value {
    let mut value = refused(BUDGET, message);
    value["retryAfterSecs"] = json!(3600);
    value
}

/// The fixed category of a refused call, for the audit ring.
pub fn refusal_reason(reply: &Value) -> Option<&'static str> {
    if reply.get("error").is_some() || reply["result"]["isError"] == true { return Some("invalid_or_unavailable"); }
    let structured = &reply["result"]["structuredContent"];
    (structured["status"] == "refused").then(|| match structured["category"].as_str() {
        Some(FILE_NOT_FOUND) => FILE_NOT_FOUND,
        Some(MARKUP_NOT_FOUND) => MARKUP_NOT_FOUND,
        Some(BUDGET) => BUDGET,
        Some(OFF) => OFF,
        _ => INVALID,
    })
}

/// Whether a message of this lane goes into the audit ring (`reason`: its
/// [`refusal_reason`]): every tool call and everything refused. The handshake
/// every new tab sends — `initialize`, `tools/list`, `ping`, notifications —
/// is not written down, as the help lane writes none of its own: three rows
/// per spawned tab would push the root tools' records out of the ring.
/// Admission failures are recorded before the lane is reached.
pub fn audited(message: &Value, reason: Option<&str>) -> bool {
    reason.is_some() || message["method"] == "tools/call"
}

pub fn tools() -> Value {
    let object = |properties: Value, required: Value| json!({"type":"object","properties":properties,"required":required,"additionalProperties":false});
    let markup_prop = json!({"type":"string","maxLength":11,"description":"The markup's handle (`mk-…`) as the markup prompt or markup_list names it. Optional: without it and `file`, the markup last sent to this tab, else the project's only one."});
    let file_prop = json!({"type":"string","maxLength":MAX_FILE_BYTES,"description":"Instead of `markup`: the marked file as the markup prompt named it (the path in backticks on its first line)."});
    let question = object(json!({
        "question": {"type":"string","maxLength":MAX_QUESTION_CHARS,"description":"The question, one sentence."},
        "header": {"type":"string","maxLength":MAX_HEADER_CHARS,"description":"Optional short chip label, e.g. \"Arrow p. 3\"."},
        "options": {"type":"array","minItems":MIN_OPTIONS,"maxItems":MAX_OPTIONS,"items":object(json!({
            "label": {"type":"string","maxLength":MAX_LABEL_CHARS,"description":"The choice, a few words."},
            "description": {"type":"string","maxLength":MAX_DESCRIPTION_CHARS,"description":"Optional: what choosing it means."}
        }), json!(["label"]))},
        "multiSelect": {"type":"boolean","description":"Whether the user may pick several options (default false)."},
        "page": {"type":"integer","minimum":1,"maximum":MAX_PAGE,"description":"The 1-based page the question is about."},
        "quote": {"type":"string","maxLength":MAX_QUOTE_CHARS,"description":"Up to 200 characters of that page's own words the mark is on, copied exactly; the question is pinned there."}
    }), json!(["question", "options"]));
    json!([
        {"name": TOOL_LIST,
         "description": "List this project's open markups: each marked file's handle, file, kind, how many marks are unsent, sent and ticked, its rounds (id, whether it went to this tab, when, state) and its open questions. Budget: 120 markup_list and markup_read calls per hour.",
         "inputSchema": object(json!({}), json!([])),
         "annotations": {"readOnlyHint": true}},
        {"name": TOOL_READ,
         "description": "Read one markup as text: its file, each round's marks with their references (`p<page> m<mark>`), a ✓ on those already ticked and the round's marked copy, then the marks the user has drawn but not sent — a draft you must not act on unless the user asks. `round` shows only that round.",
         "inputSchema": object(json!({
            "markup": markup_prop, "file": file_prop,
            "round": {"type":"string","maxLength":markup::MAX_ROUND_CHARS,"description":"Optional: only this round."}
         }), json!([])),
         "annotations": {"readOnlyHint": true}},
        {"name": TOOL_ASK,
         "description": concat!("Ask the user about a markup. The questions appear beside the file in ", crate::app_name!(), "'s markup view, each pinned to its page and quoted words, with your options to tap (plus a typed Other… and Answer in chat instead). Returns at once with an id; the user's answer arrives as your next prompt — end your turn now. A new ask replaces this tab's open one. Budget: twenty asks per hour."),
         "inputSchema": object(json!({
            "markup": markup_prop, "file": file_prop,
            "questions": {"type":"array","minItems":1,"maxItems":MAX_QUESTIONS,"items":question}
         }), json!(["questions"]))},
        {"name": TOOL_WITHDRAW,
         "description": "Take back this tab's open markup_ask (it disappears from the markup view). `not_open` when it was already answered, replaced or dismissed.",
         "inputSchema": object(json!({"id":{"type":"string","maxLength":64,"description":"The id markup_ask returned."}}), json!(["id"])),
         "annotations": {"idempotentHint": true}},
        {"name": TOOL_DONE,
         "description": concat!("Tick off marks you have handled. Call it after you have made the change a mark asks for, with the markup, the round and each mark's reference from the markup prompt or markup_read (`p<page> m<mark>` → page, mark). The user sees a tick on each mark in ", crate::app_name!(), "'s markup view and approves it, which clears the mark. Ticking a mark again changes nothing. Budget: sixty calls per hour."),
         "inputSchema": object(json!({
            "markup": markup_prop, "file": file_prop,
            "round": {"type":"string","maxLength":markup::MAX_ROUND_CHARS,"description":"The markup round the prompt names (`round …`)."},
            "marks": {"type":"array","minItems":1,"maxItems":MAX_TICK_MARKS,"items":object(json!({
                "page": {"type":"integer","minimum":1,"maximum":MAX_PAGE,"description":"The page of the reference, `p<page>`; 1 for a picture's marks (named `m<mark>` alone)."},
                "mark": {"type":"integer","minimum":1,"maximum":MAX_MARK,"description":"The mark number of the reference, `m<mark>`."}
            }), json!(["page", "mark"]))}
         }), json!(["round", "marks"])),
         "annotations": {"idempotentHint": true}}
    ])
}

/// What a markup tool call needs that is not in the message: the switch, the
/// project folder (resolved only when a `file` asks for it) and the state
/// dir the markups live in.
pub struct Context<'a> {
    pub enabled: bool,
    pub root: &'a dyn Fn() -> Option<PathBuf>,
    pub state_dir: &'a Path,
}

/// The open markup a call means (§2.4): its `markup` handle; else its `file`
/// (resolved and proven; `create`: an ask makes an empty markup for a file
/// that has none, held open by the ask); else this tab's last one; else the
/// project's only open markup. Otherwise a `markup_not_found` (or
/// `file_not_found`) refusal naming up to ten handles.
fn resolve_markup(project: &str, target: &str, ctx: &Context, wanted: &Target, create: bool) -> Result<MarkupObject, Value> {
    let failed = |e: markups::MarkupsError| refused(MARKUP_NOT_FOUND, format!("The markups of this project could not be read ({}).", e.code()));
    if let Some(handle) = wanted.markup.as_deref() {
        return match markups::get(ctx.state_dir, project, handle) {
            Ok(Some(object)) => Ok(object),
            Ok(None) => Err(not_found(project, ctx, "No open markup has that handle (it may have been finished).")),
            Err(e) => Err(failed(e)),
        };
    }
    if let Some(file) = wanted.file.as_deref() {
        let Some(root) = (ctx.root)() else { return Err(refused(FILE_NOT_FOUND, "This project's folder is not available on this machine; name the markup by its handle instead.")) };
        let Ok(file) = file_ref(&root, file) else {
            return Err(refused(FILE_NOT_FOUND, "No such file in this project. Give `file` as the markup prompt named it (the path in backticks on its first line), or the markup's handle."));
        };
        return match markups::find(ctx.state_dir, project, &file) {
            Ok(Some(object)) => Ok(object),
            Ok(None) if create => markups::ensure(ctx.state_dir, project, &file, None)
                .and_then(|id| markups::get(ctx.state_dir, project, &id)?.ok_or(markups::MarkupsError::NotFound))
                .map_err(|e| match e {
                    markups::MarkupsError::Full => refused(INVALID, "This project holds as many open markups as it may; the user has to finish one first."),
                    other => failed(other),
                }),
            Ok(None) => Err(not_found(project, ctx, "That file has no open markup.")),
            Err(e) => Err(failed(e)),
        };
    }
    let open = markups::list(ctx.state_dir, project).map_err(failed)?;
    let last = last_markups().lock_ok().get(&(project.to_string(), target.to_string())).cloned();
    if let Some(object) = last.and_then(|id| open.iter().find(|o| o.id == id).cloned()) {
        return Ok(object);
    }
    // The newest round sent to this tab, from any process's Submit.
    let sent_here = open.iter()
        .filter_map(|o| o.rounds.iter().filter(|r| r.target.as_deref() == Some(target)).map(|r| r.at.clone()).max().map(|at| (at, o)))
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, o)| o.clone());
    if let Some(object) = sent_here {
        return Ok(object);
    }
    if open.len() == 1 {
        return Ok(open.into_iter().next().unwrap_or_else(|| unreachable!()));
    }
    Err(not_found(project, ctx, if open.is_empty() { "This project has no open markup." } else { "Name the markup: this project has several open markups." }))
}

/// `markup_not_found`, naming up to ten open handles with their files.
fn not_found(project: &str, ctx: &Context, why: &str) -> Value {
    let open = markups::list(ctx.state_dir, project).unwrap_or_default();
    let mut value = refused(MARKUP_NOT_FOUND, why);
    value["open"] = json!(open.iter().take(MAX_NAMED).map(|o| json!({"markup": o.id, "file": o.file.rel()})).collect::<Vec<_>>());
    if open.len() > MAX_NAMED { value["more"] = json!(open.len() - MAX_NAMED); }
    value
}

fn round_state_word(state: RoundState) -> &'static str {
    match state {
        RoundState::Out => "with the agent",
        RoundState::Done => "turn finished",
        RoundState::Undone => "undone",
    }
}

fn call_list(session: &Session, project: &str, target: &str, ctx: &Context) -> Value {
    if !ctx.enabled { return off(); }
    if !admit_read(&session.identity.tab) {
        return over_budget(format!("At most {READS_PER_HOUR} markup_list and markup_read calls per tab per hour."));
    }
    let open = match markups::list(ctx.state_dir, project) {
        Ok(open) => open,
        Err(e) => return refused(MARKUP_NOT_FOUND, format!("The markups of this project could not be read ({}).", e.code())),
    };
    let asks = list_project(project);
    let rows: Vec<Value> = open.iter().map(|o| json!({
        "markup": o.id,
        "file": o.file.rel(),
        "kind": o.kind,
        "unsent": o.unsent_marks(),
        "sent": o.sent_marks(),
        "ticked": o.ticked(),
        "asks": asks.iter().filter(|a| a.markup == o.id).count(),
        "rounds": o.rounds.iter().map(|r| json!({
            "round": r.id,
            "tab": match r.target.as_deref() { Some(t) if t == target => "this tab", Some(_) => "another tab", None => "no tab" },
            "at": r.at,
            "state": round_state_word(r.state),
        })).collect::<Vec<_>>(),
    })).collect();
    json!({"status": "ok", "markups": rows})
}

/// `p<page> m<a>` or `p<page> m<a>–m<b>` (a picture's without the page) at
/// the head of a listing line: the page and the marks it names.
fn line_marks(line: &str) -> Option<(u32, std::ops::RangeInclusive<u32>)> {
    let rest = line.strip_prefix("- ")?;
    let (label, _) = rest.split_once(": ")?;
    let (page, marks) = match label.split_once(' ') {
        Some((page, marks)) => (page.strip_prefix('p')?.parse().ok()?, marks),
        None => (1, label),
    };
    let (first, last) = match marks.split_once('–') {
        Some((a, b)) => (a, b),
        None => (marks, marks),
    };
    let first: u32 = first.strip_prefix('m')?.parse().ok()?;
    let last: u32 = last.strip_prefix('m')?.parse().ok()?;
    (first <= last).then_some((page, first..=last))
}

/// A listing line with its ticks: ` ✓` when every mark it names is ticked,
/// ` (✓ k of n)` when some are.
fn ticked_line(line: &str, object: &MarkupObject, round: &str) -> String {
    let Some((page, marks)) = line_marks(line) else { return line.to_string() };
    let total = marks.clone().count();
    let ticked = marks.filter(|m| object.ticks.iter().any(|t| t.round == round && t.page == page && t.mark == *m)).count();
    match ticked {
        0 => line.to_string(),
        n if n == total => format!("{line} ✓"),
        n => format!("{line} (✓ {n} of {total})"),
    }
}

/// A rough place on the page from a point and the page size.
fn place(x: f64, y: f64, size: [f64; 2]) -> &'static str {
    let col = if x < size[0] / 3.0 { 0 } else if x < size[0] * 2.0 / 3.0 { 1 } else { 2 };
    let row = if y < size[1] / 3.0 { 0 } else if y < size[1] * 2.0 / 3.0 { 1 } else { 2 };
    [["top left", "top", "top right"], ["left", "middle", "right"], ["bottom left", "bottom", "bottom right"]][row][col]
}

/// One unsent mark in words: no anchors, no picture — kind, colour, page,
/// rough place, a note's text, the comment.
fn draft_line(n: u32, size: [f64; 2], mark: &Value, picture: bool) -> String {
    use markup::{Mark, PenStyle, StampSymbol};
    let page = if picture { String::new() } else { format!("p{n} ") };
    let Some(mark) = markups::parse_mark(mark) else { return format!("- {page}a mark of a kind this build does not know") };
    let (color, what, at) = match &mark {
        Mark::Ink { color, style, points, .. } => {
            let noun = match style { PenStyle::Pen => "pen mark", PenStyle::Marker => "marker", PenStyle::Dashed => "dashed pen mark", PenStyle::Arrow => "arrow" };
            let (sx, sy) = points.iter().fold((0.0, 0.0), |(x, y), p| (x + p[0], y + p[1]));
            let count = points.len().max(1) as f64;
            (color, noun.to_string(), (sx / count, sy / count))
        }
        Mark::Box { color, rect: [x, y, w, h], .. } => (color, "highlight".to_string(), (x + w / 2.0, y + h / 2.0)),
        Mark::Text { color, at: [x, y], text, .. } => {
            let text = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" / ");
            (color, format!("note \"{}\"", text.replace('"', "\\\"")), (*x, *y))
        }
        Mark::Stamp { color, at: [x, y], symbol, .. } => {
            let noun = match symbol { StampSymbol::Insert => "insert mark", StampSymbol::Delete => "delete mark", StampSymbol::Paragraph => "new paragraph", StampSymbol::Swap => "swap mark" };
            (color, noun.to_string(), (*x, *y))
        }
    };
    let comment = mark.comment().map(|c| format!(" — comment: \"{}\"", c.replace('"', "\\\""))).unwrap_or_default();
    format!("- {page}{} {what}, {}{comment}", color.word(), place(at.0, at.1, size))
}

/// `markup_read`'s text (§2.4), whole lines up to [`MAX_READ_BYTES`].
fn read_text(object: &MarkupObject, round: Option<&str>, target: &str) -> String {
    let model = object.kind == markups::Kind::Model;
    let picture = model || object.kind == markups::Kind::Image;
    let what = if model { "3D model view, a picture" } else if picture { "picture" } else { "PDF" };
    let mut head = vec![format!("Markup `{}` of `{}` ({what}).", object.id, object.file.rel())];
    // A model's marks are on a rendered view of it: say from where. The same
    // line opens each round's listing, so it is not repeated under a round.
    let view_line = model.then(|| markup::model_view_line(object.view.as_ref()));
    head.extend(view_line.clone());
    let mut body: Vec<String> = Vec::new();
    for r in object.rounds.iter().filter(|r| round.is_none_or(|want| r.id == want)) {
        let to = match r.target.as_deref() { Some(t) if t == target => "sent to this tab", Some(_) => "sent to another tab", None => "sent" };
        body.push(format!("Round `{}` ({to} {}, {}):", r.id, r.at, round_state_word(r.state)));
        if let Some(marked) = &r.marked {
            body.push(format!("Marked copy: `{marked}`"));
        }
        if r.listing.trim().is_empty() {
            body.push("(No mark lines were kept for this round.)".into());
        }
        body.extend(
            r.listing
                .lines()
                .filter(|l| !l.trim().is_empty() && view_line.as_deref() != Some(*l))
                .map(|l| ticked_line(l, object, &r.id)),
        );
    }
    if round.is_some() && body.is_empty() {
        head.push("This markup has no such round.".into());
    }
    if round.is_none() && !object.pages.is_empty() {
        body.push("Draft — not sent yet, do not act on these unless the user asks:".into());
        for (n, page) in &object.pages {
            body.extend(page.marks.iter().map(|m| draft_line(*n, page.size, m, picture)));
        }
    }
    let mut out = head.join("\n");
    let reserve = 128;
    let mut shown = 0usize;
    for line in &body {
        if out.len() + line.len() + 1 + reserve > MAX_READ_BYTES { break; }
        out.push('\n');
        out.push_str(line);
        shown += 1;
    }
    if shown < body.len() {
        out.push_str(&format!("\n({} more lines — ask the user to look at the markup in {}.)", body.len() - shown, crate::app_name!()));
    }
    out
}

fn call_read(session: &Session, project: &str, target: &str, ctx: &Context, args: &Value) -> Value {
    if !ctx.enabled { return off(); }
    let args: ReadArgs = match serde_json::from_value(args.clone()) { Ok(a) => a, Err(e) => return refused(INVALID, format!("invalid arguments: {e}")) };
    let wanted = match target_of(args.markup, args.file) { Ok(t) => t, Err(e) => return refused(INVALID, e) };
    let round = args.round.map(|r| r.trim().to_string()).filter(|r| !r.is_empty());
    if round.as_deref().is_some_and(|r| !markup::valid_round(r)) {
        return refused(INVALID, "`round` is a round id as markup_read or the markup prompt names it");
    }
    if !admit_read(&session.identity.tab) {
        return over_budget(format!("At most {READS_PER_HOUR} markup_list and markup_read calls per tab per hour."));
    }
    let object = match resolve_markup(project, target, ctx, &wanted, false) { Ok(o) => o, Err(refusal) => return refusal };
    note_markup(project, target, &object.id);
    json!({"status": "ok", "markup": object.id, "text": read_text(&object, round.as_deref(), target)})
}

fn off() -> Value {
    refused(OFF, concat!("The markup tools are switched off in ", crate::app_name!(), "'s Settings → Manage CLIs. Ask or report in the chat instead."))
}

fn call_ask(session: &Session, project: &str, target: &str, ctx: &Context, args: &Value) -> Value {
    if !ctx.enabled {
        return refused(OFF, concat!("Markup questions are switched off in ", crate::app_name!(), "'s Settings → Manage CLIs. Ask in the chat instead."));
    }
    let parsed = match parse_ask(args) { Ok(p) => p, Err(e) => return refused(INVALID, e) };
    if !admit_rate(&session.identity.tab) {
        return over_budget(format!("At most {ASKS_PER_HOUR} markup questions per tab per hour. Ask in the chat instead."));
    }
    let object = match resolve_markup(project, target, ctx, &parsed.target, true) { Ok(o) => o, Err(refusal) => return refusal };
    note_markup(project, target, &object.id);
    let id = format!("ask-{}", crate::services::root_mcp::mint_token().map(|t| t[..16].to_string())
        .unwrap_or_else(|| format!("{:x}", chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default())));
    let mut asks = store().lock_ok();
    let mut closed = prune(&mut asks);
    let mut replaced = None;
    for old in asks.iter_mut().filter(|a| a.state == State::Open && a.project == project && a.target == target) {
        old.state = State::Superseded;
        replaced = Some(old.id.clone());
        closed.push(closed_of(old));
    }
    asks.push(Ask {
        id: id.clone(), session: session.id.clone(), project: project.to_string(), markup: object.id.clone(), target: target.to_string(),
        file: object.file.rel(), state_dir: ctx.state_dir.to_path_buf(), questions: parsed.questions, created: Instant::now(),
        created_at: chrono::Local::now().to_rfc3339(), state: State::Open, receipt: None,
    });
    closed.extend(prune(&mut asks));
    drop(asks);
    settle(closed);
    changed();
    let mut value = json!({"id": id, "status": "shown", "markup": object.id,
        "message": "Shown beside the file in the user's markup view. Their answer arrives as your next prompt — end your turn now."});
    if let Some(old) = replaced { value["replaced"] = json!(old); }
    value
}

/// `markup_done`: the ticks, written into the markup. Checked in the order
/// of `markup_ask`: the switch, the arguments, the budget, the markup.
fn call_done(session: &Session, project: &str, target: &str, ctx: &Context, args: &Value) -> Value {
    if !ctx.enabled {
        return refused(OFF, concat!("Markup ticks are switched off in ", crate::app_name!(), "'s Settings → Manage CLIs. Say in the chat which marks you handled instead."));
    }
    let parsed = match parse_done(args) { Ok(p) => p, Err(e) => return refused(INVALID, e) };
    if !admit_tick(&session.identity.tab) {
        return over_budget(format!("At most {TICK_CALLS_PER_HOUR} markup_done calls per tab per hour. Tick several marks per call, or say in the chat which marks you handled."));
    }
    let object = match resolve_markup(project, target, ctx, &parsed.target, false) { Ok(o) => o, Err(refusal) => return refusal };
    note_markup(project, target, &object.id);
    match markups::add_ticks(ctx.state_dir, project, &object.id, &parsed.round, &parsed.marks, target) {
        Ok(count) => json!({"status": "ticked", "count": count, "markup": object.id}),
        Err(markups::MarkupsError::NotFound) => not_found(project, ctx, "That markup was finished meanwhile."),
        Err(e) => refused(MARKUP_NOT_FOUND, format!("The ticks could not be written ({}).", e.code())),
    }
}

fn call_withdraw(project: &str, target: &str, args: &Value) -> Value {
    let args: WithdrawArgs = match serde_json::from_value(args.clone()) { Ok(a) => a, Err(e) => return refused(INVALID, format!("invalid arguments: {e}")) };
    let mut asks = store().lock_ok();
    let mut closed = prune(&mut asks);
    let gone = !closed.is_empty();
    // Only the asking tab may take its ask back.
    let mine = |a: &Ask| a.id == args.id && a.project == project && a.target == target;
    let withdrawn = match asks.iter().position(|a| mine(a) && a.state == State::Open) {
        Some(at) => { asks[at].state = State::Withdrawn; closed.push(closed_of(&asks[at])); true }
        None => {
            // Answered, its prompt maybe still on its way: the agent no longer
            // wants it, so a failed delivery must not bring the card back.
            if let Some(ask) = asks.iter_mut().find(|a| mine(a) && a.state == State::Answered) {
                ask.receipt = None;
            }
            false
        }
    };
    drop(asks);
    settle(closed);
    if gone || withdrawn { changed(); }
    json!({"status": if withdrawn { "withdrawn" } else { "not_open" }})
}

/// One JSON-RPC message from a [`Caller::Marker`] session against the live
/// switch, `projects.json` and the state dir; `None` for a notification.
pub fn handle_message(session: &Session, message: &Value) -> Option<Value> {
    let root = || session.identity.project.as_deref().and_then(project_root);
    let state_dir = crate::storage::state_dir();
    handle_with(session, message, &Context { enabled: enabled(), root: &root, state_dir: &state_dir })
}

/// The local folder `projects.json` records for `project`; `None` for a
/// remote project or one without a folder.
pub fn project_root(project: &str) -> Option<PathBuf> {
    if crate::services::remote::remote_target_for(project).is_some() { return None; }
    crate::services::remote::project_directory(project).filter(|d| !d.is_empty()).map(PathBuf::from)
}

/// Whether the switch is on (`Settings::markup_mcp`, absent = on). An
/// unreadable file answers off: spawn and request agree.
pub fn enabled_in(settings: &Path) -> bool {
    crate::storage::read_json::<crate::schema::Settings>(settings).is_ok_and(|s| s.markup_mcp())
}
pub fn enabled() -> bool { enabled_in(&crate::storage::settings_path()) }

/// [`handle_message`] with its world passed in. Any other class, a revoked
/// session or one without its project/target binding is refused here too,
/// whatever the route said.
pub fn handle_with(session: &Session, message: &Value, ctx: &Context) -> Option<Value> {
    use crate::services::root_mcp::{lane_method, rpc_error, rpc_request_id, rpc_result, tool_err, tool_ok, LaneInfo, LaneMethod};
    let id = match rpc_request_id(message) { Err(reply) => return Some(reply), Ok(id) => id? };
    if session.identity.caller != Caller::Marker || session.check().is_err() { return Some(rpc_error(id, -32000, "access refused")); }
    let (Some(project), Some(target)) = (session.identity.project.as_deref(), session.identity.schedule_target.as_ref().map(|b| b.target.as_str())) else {
        return Some(rpc_error(id, -32000, "access refused"));
    };
    let lane = LaneInfo { name: SERVER_NAME, instructions: INSTRUCTIONS, tools };
    let (name, args) = match lane_method(&lane, &id, message) {
        LaneMethod::Reply(reply) => return Some(reply),
        LaneMethod::Call { name, args } => (name, args.unwrap_or(json!({}))),
    };
    if !crate::services::root_mcp_security::tool(name).is_some_and(|t| t.serves(Caller::Marker)) {
        return Some(rpc_result(id, tool_err("unknown tool")));
    }
    let value = match name {
        TOOL_LIST => call_list(session, project, target, ctx),
        TOOL_READ => call_read(session, project, target, ctx, &args),
        TOOL_ASK => call_ask(session, project, target, ctx, &args),
        TOOL_DONE => call_done(session, project, target, ctx, &args),
        _ => call_withdraw(project, target, &args),
    };
    Some(rpc_result(id, tool_ok(value)))
}

/// Open an ask on the markup of `file` (below `root`, made if it has none)
/// as tab `tab`'s agent would; its id. For another module's tests
/// (`commands::markup_mcp`, `mobile_control::host`).
#[cfg(all(test, unix))]
pub(crate) fn test_open_ask(tab: &str, project: &str, target: &str, state_dir: &Path, root: &Path, file: &str, questions: Value) -> String {
    let (_, session) = crate::services::root_mcp::test_session_bound(Caller::Marker, tab, project, target);
    let msg = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":TOOL_ASK,"arguments":{"file":file,"questions":questions}}});
    let root = root.to_path_buf();
    let reply = handle_with(&session, &msg, &Context { enabled: true, root: &|| Some(root.clone()), state_dir }).expect("a reply");
    reply["result"]["structuredContent"]["id"].as_str().unwrap_or_else(|| panic!("an ask id: {reply}")).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::root_mcp::{self, test_session_bound};

    /// A project folder with `docs/draft.pdf`, `docs/other.pdf` and an outbox
    /// copy of the draft, and a state dir for its markups.
    struct World { _state: tempfile::TempDir, _root: tempfile::TempDir, state: PathBuf, root: PathBuf }

    fn world() -> World {
        let state = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("docs")).unwrap();
        std::fs::write(root.join("docs").join("draft.pdf"), b"%PDF-1.4\n").unwrap();
        std::fs::write(root.join("docs").join("other.pdf"), b"%PDF-1.4\n").unwrap();
        let ob = root.join(outbox::OUTBOX_DIR);
        std::fs::create_dir_all(&ob).unwrap();
        std::fs::write(ob.join("20261004-120000-draft.pdf"), b"%PDF-1.4\n").unwrap();
        std::fs::write(ob.join(".20261004-120000-draft.pdf.src"), "docs/draft.pdf").unwrap();
        World { state: state.path().to_path_buf(), _state: state, _root: dir, root }
    }

    fn with_ctx<T>(w: &World, enabled: bool, run: impl FnOnce(&Context) -> T) -> T {
        let root = w.root.clone();
        let find = move || Some(root.clone());
        run(&Context { enabled, root: &find, state_dir: &w.state })
    }

    fn call(session: &Session, name: &str, args: Value, ctx: &Context) -> Value {
        let msg = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}});
        let reply = handle_with(session, &msg, ctx).unwrap();
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        reply["result"]["structuredContent"].clone()
    }

    fn q(question: &str, labels: &[&str]) -> Value {
        json!({"question": question, "options": labels.iter().map(|l| json!({"label": l})).collect::<Vec<_>>()})
    }

    fn ask_on(file: &str, questions: Vec<Value>) -> Value { json!({"file": file, "questions": questions}) }

    /// A fresh tab bound to (project, target), unique per test.
    fn tab(name: &str) -> (Session, String, String) {
        let project = format!("p-{name}");
        let target = format!("t-{name}");
        let (_, s) = test_session_bound(Caller::Marker, &format!("{project}:{name}"), &project, &target);
        (s, project, target)
    }

    /// Another tab of the same project.
    fn sibling(project: &str, name: &str) -> (Session, String) {
        let target = format!("t-{name}");
        let (_, s) = test_session_bound(Caller::Marker, &format!("{project}:{name}"), project, &target);
        (s, target)
    }

    fn one(i: usize) -> Vec<Answer> { vec![Answer { options: vec![i], other: None }] }

    #[test]
    fn validation_bounds_are_enforced_before_anything_is_stored() {
        let w = world();
        let (s, project, _) = tab("bounds");
        with_ctx(&w, true, |ctx| {
            let long = |n: usize| "é".repeat(n);
            let refusals = [
                json!({"questions": []}),
                json!({"questions": [q("a?", &["x", "y"]), q("b?", &["x", "y"]), q("c?", &["x", "y"]), q("d?", &["x", "y"]), q("e?", &["x", "y"])]}),
                json!({"questions": [q("a?", &["x"])]}),
                json!({"questions": [q("a?", &["1", "2", "3", "4", "5", "6", "7"])]}),
                json!({"questions": [q(&long(MAX_QUESTION_CHARS + 1), &["x", "y"])]}),
                json!({"questions": [q("   ", &["x", "y"])]}),
                json!({"questions": [q("\u{200b}\u{202e}", &["x", "y"])]}),
                json!({"questions": [q("a?", &["x", &long(MAX_LABEL_CHARS + 1)])]}),
                json!({"questions": [q("a?", &["same", " same "])]}),
                json!({"questions": [{"question": "a?", "header": long(MAX_HEADER_CHARS + 1), "options": [{"label":"x"},{"label":"y"}]}]}),
                json!({"questions": [{"question": "a?", "quote": long(MAX_QUOTE_CHARS + 1), "options": [{"label":"x"},{"label":"y"}]}]}),
                json!({"questions": [{"question": "a?", "page": 0, "options": [{"label":"x"},{"label":"y"}]}]}),
                json!({"questions": [{"question": "a?", "options": [{"label":"x","description": long(MAX_DESCRIPTION_CHARS + 1)},{"label":"y"}]}]}),
                json!({"questions": [{"question": "a?", "options": [{"label":"x"},{"label":"y"}], "extra": 1}]}),
                json!({"questions": [q("a?", &["x", "y"])], "path": "/etc"}),
                json!({"file": "x".repeat(MAX_FILE_BYTES + 1), "questions": [q("a?", &["x", "y"])]}),
                json!({"markup": "mk-../../x", "questions": [q("a?", &["x", "y"])]}),
            ];
            for args in refusals {
                let out = call(&s, TOOL_ASK, args.clone(), ctx);
                assert_eq!((out["status"].as_str(), out["category"].as_str()), (Some("refused"), Some(INVALID)), "{args}: {out}");
            }
            assert!(list_project(&project).is_empty());
            assert!(markups::list(&w.state, &project).unwrap().is_empty(), "nothing made either");
            // At the bounds, multibyte text counts characters, not bytes.
            let ok = json!({"file": "docs/draft.pdf", "questions": [{"question": long(MAX_QUESTION_CHARS), "header": long(MAX_HEADER_CHARS), "page": MAX_PAGE,
                "quote": long(MAX_QUOTE_CHARS), "multiSelect": true,
                "options": (0..MAX_OPTIONS).map(|i| json!({"label": format!("{i}{}", long(MAX_LABEL_CHARS - 1)), "description": long(MAX_DESCRIPTION_CHARS)})).collect::<Vec<_>>()}]});
            assert_eq!(call(&s, TOOL_ASK, ok, ctx)["status"], "shown");
        });
        root_mcp::revoke_tab(&s.identity.tab);
    }

    #[test]
    fn an_ask_on_a_file_without_a_markup_makes_one_held_open_by_the_ask() {
        let w = world();
        let (s, project, target) = tab("ask-makes");
        with_ctx(&w, true, |ctx| {
            // Nothing to resolve: no markup, no file.
            let out = call(&s, TOOL_ASK, json!({"questions": [q("a?", &["x", "y"])]}), ctx);
            assert_eq!(out["category"], MARKUP_NOT_FOUND, "{out}");
            assert_eq!(call(&s, TOOL_ASK, ask_on("docs/nope.pdf", vec![q("a?", &["x", "y"])]), ctx)["category"], FILE_NOT_FOUND);
            let shown = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("  Move\nthe \u{202e}figure\u{200b}?\t ", &["x", "y"])]), ctx);
            let handle = shown["markup"].as_str().unwrap().to_string();
            assert!(markups::valid_handle(&handle));
            let asks = list(&project, &handle);
            assert_eq!(asks.len(), 1);
            assert_eq!(asks[0].questions[0].question, "Move the figure?");
            assert_eq!((asks[0].file.as_deref(), asks[0].file_name.as_deref()), (Some("docs/draft.pdf"), Some("draft.pdf")));
            assert_eq!(asks[0].asker.schedule_target_id, target);
            // The outbox copy names the same markup; later calls need no file.
            let again = call(&s, TOOL_ASK, ask_on(&format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR), vec![q("b?", &["x", "y"])]), ctx);
            assert_eq!(again["markup"], handle.as_str());
            assert_eq!(again["replaced"], shown["id"]);
            let third = call(&s, TOOL_ASK, json!({"questions": [q("c?", &["x", "y"])]}), ctx);
            assert_eq!(third["markup"], handle.as_str(), "this tab's last markup");
            // Dismissed, the empty markup ends with its ask.
            dismiss(&project, third["id"].as_str().unwrap()).unwrap();
            assert!(markups::get(&w.state, &project, &handle).unwrap().is_none());
        });
        root_mcp::revoke_tab(&s.identity.tab);
    }

    #[test]
    fn asks_hang_on_the_markup_and_supersede_per_asking_tab() {
        let w = world();
        let (s, project, target) = tab("supersede");
        let (other, other_target) = sibling(&project, "supersede-other");
        with_ctx(&w, true, |ctx| {
            let first = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx);
            let handle = first["markup"].as_str().unwrap().to_string();
            let theirs = call(&other, TOOL_ASK, json!({"markup": handle, "questions": [q("b?", &["x", "y"])]}), ctx);
            assert!(theirs.get("replaced").is_none(), "another tab's ask stands beside it");
            let second = call(&s, TOOL_ASK, ask_on("docs/other.pdf", vec![q("c?", &["x", "y"])]), ctx);
            assert_eq!(second["replaced"], first["id"], "one open ask per tab, whatever the markup");
            let on_draft = list(&project, &handle);
            assert_eq!(on_draft.iter().map(|a| a.asker.schedule_target_id.as_str()).collect::<Vec<_>>(), [other_target.as_str()]);
            assert_eq!(list_project(&project).len(), 2);
            assert_eq!(answer(&project, first["id"].as_str().unwrap(), &one(0)), Err(AnswerError::Superseded));
            // Another tab cannot withdraw it.
            assert_eq!(call(&other, TOOL_WITHDRAW, json!({"id": second["id"]}), ctx)["status"], "not_open");
            assert_eq!(call(&s, TOOL_WITHDRAW, json!({"id": second["id"]}), ctx)["status"], "withdrawn");
            assert_eq!(call(&s, TOOL_WITHDRAW, json!({"id": second["id"]}), ctx)["status"], "not_open");
            // The tab-scoped adapter: one tab's asks, per file.
            assert_eq!(list_asker(&project, &other_target, Shown::File("docs/draft.pdf")).len(), 1);
            assert_eq!(list_asker(&project, &other_target, Shown::File(&format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR))).len(), 1);
            assert!(list_asker(&project, &other_target, Shown::File("docs/other.pdf")).is_empty());
            assert!(list_asker(&project, &other_target, Shown::Elsewhere).is_empty());
            assert!(list_asker(&project, &target, Shown::All).is_empty());
        });
        root_mcp::revoke_tab(&s.identity.tab);
        root_mcp::revoke_tab(&other.identity.tab);
    }

    #[test]
    fn answers_are_checked_and_name_the_asking_tab() {
        let w = world();
        let (s, project, target) = tab("answers");
        with_ctx(&w, true, |ctx| {
            let multi = json!({"question": "Which?", "multiSelect": true, "options": [{"label":"A"},{"label":"B"},{"label":"C"}]});
            let shown = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("One?", &["x", "y"]), multi]), ctx);
            let id = shown["id"].as_str().unwrap();
            let a = |options: Vec<usize>, other: Option<&str>| Answer { options, other: other.map(str::to_string) };
            let bad = [
                vec![a(vec![0], None)],
                vec![a(vec![2], None), a(vec![0], None)],
                vec![a(vec![0, 1], None), a(vec![0], None)],
                vec![a(vec![0], Some("also")), a(vec![0], None)],
                vec![a(vec![], None), a(vec![0], None)],
                vec![a(vec![0], None), a(vec![1, 1], None)],
                vec![a(vec![0], None), a(vec![], Some(" \u{200b} "))],
                vec![a(vec![0], None), a(vec![], Some(&"x".repeat(MAX_OTHER_CHARS + 1)))],
            ];
            for answers in bad {
                assert_eq!(answer(&project, id, &answers), Err(AnswerError::Invalid), "{answers:?}");
            }
            assert_eq!(list_project(&project).len(), 1, "a refused answer changes nothing");
            assert_eq!(answer("p-elsewhere", id, &[a(vec![1], None), a(vec![2, 0], Some("D"))]), Err(AnswerError::Gone));
            let taken = answer(&project, id, &[a(vec![1], None), a(vec![2, 0], Some("  D\nplease "))]).unwrap();
            assert_eq!(taken.prompt, "My answers to your markup questions on `docs/draft.pdf`:\n1. One? → y\n2. Which? → A; C; Other: D please");
            assert_eq!(taken.target, target);
            assert_eq!(answer(&project, id, &[a(vec![1], None), a(vec![0], None)]), Err(AnswerError::Answered));
            assert!(list_project(&project).is_empty());
            assert!(markups::get(&w.state, &project, shown["markup"].as_str().unwrap()).unwrap().is_some(), "an answer does not end the markup");
        });
        root_mcp::revoke_tab(&s.identity.tab);
    }

    #[test]
    fn the_answer_prompt_is_golden_and_capped() {
        let lines = vec![
            ("Does the arrow on p. 3 move the paragraph or the figure?".to_string(), "The figure".to_string()),
            ("Which spelling?".to_string(), "Other: \"colour\", British throughout".to_string()),
        ];
        assert_eq!(answer_prompt(Some("docs/paper/draft.pdf"), &lines),
            "My answers to your markup questions on `docs/paper/draft.pdf`:\n1. Does the arrow on p. 3 move the paragraph or the figure? → The figure\n2. Which spelling? → Other: \"colour\", British throughout");
        let wide = |n: usize| "𝔸".repeat(n);
        let answer: String = (0..MAX_OPTIONS).map(|_| wide(MAX_LABEL_CHARS)).chain([format!("Other: {}", wide(MAX_OTHER_CHARS))]).collect::<Vec<_>>().join("; ");
        let lines: Vec<_> = (0..MAX_QUESTIONS).map(|_| (wide(MAX_QUESTION_CHARS), answer.clone())).collect();
        let file = "d/".repeat(MAX_FILE_BYTES / 2 - 4) + "x.pdf";
        let prompt = answer_prompt(Some(&file), &lines);
        assert!(prompt.len() <= markup::MAX_PROMPT_BYTES, "{} bytes", prompt.len());
        assert!(prompt.starts_with("My answers") && prompt.lines().count() == 1 + MAX_QUESTIONS);
        assert!(prompt.lines().skip(1).all(|l| l.contains(" → ") && l.ends_with('…')), "every answer kept in part");
    }

    #[test]
    fn budgets_are_per_tool_and_off_refuses() {
        let w = world();
        let (s, project, _) = tab("budget");
        with_ctx(&w, false, |off| {
            for (tool, args) in [(TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])])), (TOOL_LIST, json!({})), (TOOL_READ, json!({})),
                (TOOL_DONE, json!({"file": "docs/draft.pdf", "round": "r1", "marks": [{"page": 1, "mark": 1}]}))] {
                assert_eq!(call(&s, tool, args, off)["category"], OFF, "{tool}");
            }
        });
        with_ctx(&w, true, |ctx| {
            for _ in 0..3 { assert_eq!(call(&s, TOOL_ASK, json!({"questions": []}), ctx)["category"], INVALID); }
            for _ in 0..ASKS_PER_HOUR { assert_eq!(call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx)["status"], "shown"); }
            let out = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx);
            assert_eq!((out["category"].as_str(), out["retryAfterSecs"].as_u64()), (Some(BUDGET), Some(3600)));
            assert_eq!(list_project(&project).len(), 1, "one open ask per tab");
            let reply = json!({"result": {"isError": false, "structuredContent": out}});
            assert_eq!(refusal_reason(&reply), Some(BUDGET));
            // Reads have their own budget, apart from the asks'.
            for _ in 0..READS_PER_HOUR / 2 {
                assert_eq!(call(&s, TOOL_LIST, json!({}), ctx)["status"], "ok");
                assert_eq!(call(&s, TOOL_READ, json!({}), ctx)["status"], "ok");
            }
            assert_eq!(call(&s, TOOL_LIST, json!({}), ctx)["category"], BUDGET);
            // markup_done's sixty are its own too.
            for n in 0..TICK_CALLS_PER_HOUR as u32 {
                assert_eq!(call(&s, TOOL_DONE, json!({"round": "r1", "marks": [{"page": 1, "mark": n + 1}]}), ctx)["status"], "ticked");
            }
            assert_eq!(call(&s, TOOL_DONE, json!({"round": "r1", "marks": [{"page": 2, "mark": 1}]}), ctx)["category"], BUDGET);
        });
        root_mcp::revoke_tab(&s.identity.tab);
    }

    #[test]
    fn files_resolve_strictly_under_the_project() {
        let w = world();
        let root = &w.root;
        assert_eq!(resolve_file(root, "docs/draft.pdf", true).unwrap(), "docs/draft.pdf");
        assert_eq!(resolve_file(root, "./docs/draft.pdf", true).unwrap(), "docs/draft.pdf");
        assert_eq!(resolve_file(root, &agent_path(root, "docs/draft.pdf"), true).unwrap(), "docs/draft.pdf");
        let outboxed = format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR);
        assert_eq!(resolve_file(root, &outboxed, true).unwrap(), outboxed);
        std::fs::write(root.join(".env"), b"secret").unwrap();
        for bad in ["docs/missing.pdf", "../x.pdf", "docs/../docs/draft.pdf", "/etc/passwd", ".env", ".git/config",
            "docs\\draft.pdf", "docs/`x`.pdf", "docs/a\nb.pdf", ""] {
            assert!(resolve_file(root, bad, true).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("docs").join("draft.pdf"), root.join("docs").join("link.pdf")).unwrap();
            assert!(resolve_file(root, "docs/link.pdf", true).is_err(), "no link at the leaf");
        }
        assert_eq!(resolve_file(root, "docs/missing.pdf", false).unwrap(), "docs/missing.pdf", "a view's path need not exist");
        assert_eq!(file_ref(root, &outboxed).unwrap(), FileRef::Files("docs/draft.pdf".into()), "the copy is its file's");
    }

    #[test]
    fn same_file_matches_outbox_copies_by_leaf_only() {
        let ob = |leaf: &str| format!("{}/{leaf}", outbox::OUTBOX_DIR);
        assert!(same_file("a/b.pdf", "a/b.pdf"));
        assert!(!same_file("a/b.pdf", "c/b.pdf"), "two project files never match by leaf");
        assert!(same_file("a/b.pdf", &ob("20261003-120000-b.pdf")));
        assert!(same_file(&ob("20261003-120000-20261003-120001-b.pdf"), "x/b.pdf"));
        assert!(!same_file(&ob("b.pdf"), "a/c.pdf"));
    }

    #[test]
    fn a_gone_session_takes_its_ask_and_receipts_undo_only_their_answer() {
        let w = world();
        let (s, project, _) = tab("reopen");
        with_ctx(&w, true, |ctx| {
            let id = call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx)["id"].as_str().unwrap().to_string();
            for bad in ["", "short", "has/slash0123", &"a".repeat(65)] {
                assert_eq!(answer_as(&project, &id, &one(1), Some(bad)), Err(AnswerError::Invalid), "{bad:?}");
            }
            assert_eq!(reopen(&project, &id, "nope"), Ok(()), "an open ask: nothing to undo");
            let mine = mint_receipt();
            let first = answer_as(&project, &id, &one(0), Some(&mine)).unwrap();
            assert_eq!(first.receipt, mine);
            assert_eq!(reopen(&project, &id, "not-the-receipt"), Err(AnswerError::Answered));
            assert_eq!(reopen("p-elsewhere", &id, &first.receipt), Err(AnswerError::Gone));
            assert_eq!(reopen(&project, &id, &first.receipt), Ok(()));
            assert_eq!(list_project(&project).len(), 1);
            let second = answer(&project, &id, &one(0)).unwrap();
            assert_eq!(reopen(&project, &id, &first.receipt), Err(AnswerError::Answered), "a spent receipt");
            let newer = call(&s, TOOL_ASK, json!({"questions": [q("b?", &["x", "y"])]}), ctx);
            assert!(newer.get("replaced").is_none(), "an answered ask is not replaced");
            assert_eq!(reopen(&project, &id, &second.receipt), Err(AnswerError::Superseded));
            // Withdrawn while its answer was on the way: a failed delivery does
            // not bring it back.
            let last = newer["id"].as_str().unwrap().to_string();
            let taken = answer(&project, &last, &one(0)).unwrap();
            assert_eq!(call(&s, TOOL_WITHDRAW, json!({"id": last}), ctx)["status"], "not_open");
            assert_eq!(reopen(&project, &last, &taken.receipt), Err(AnswerError::Answered));
            // The tab closes: its open ask goes, and the empty markup with it.
            let open = call(&s, TOOL_ASK, json!({"questions": [q("c?", &["x", "y"])]}), ctx);
            let handle = open["markup"].as_str().unwrap().to_string();
            root_mcp::revoke_tab(&s.identity.tab);
            sweep();
            assert!(list_project(&project).is_empty());
            assert!(markups::get(&w.state, &project, &handle).unwrap().is_none(), "nothing held it any more");
        });
    }

    #[test]
    fn asks_expire_after_a_day() {
        let w = world();
        let (s, project, _) = tab("expiry");
        with_ctx(&w, true, |ctx| { call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx); });
        {
            let mut asks = store().lock().unwrap();
            for a in asks.iter_mut().filter(|a| a.project == project) {
                a.created = Instant::now().checked_sub(RETENTION + Duration::from_secs(1)).unwrap();
            }
        }
        assert!(list_project(&project).is_empty());
        root_mcp::revoke_tab(&s.identity.tab);
    }

    /// A markup of `docs/draft.pdf` with a round `r1` sent to `target` (two
    /// marks on page 1 logged and listed), an unsent note on page 2.
    fn sent_markup(w: &World, project: &str, target: &str) -> String {
        let file = FileRef::Files("docs/draft.pdf".into());
        let ink = markup::Mark::Ink { color: markup::Color::Red, width: 2.0, points: vec![[10.0, 10.0, 0.5], [20.0, 20.0, 0.5]], style: markup::PenStyle::Pen, comment: Some("tighten".into()) };
        let pages = [markups::SubmittedPage { n: 1, size: [600.0, 800.0], marks: vec![ink.clone(), ink] }];
        let round = markups::Round {
            id: "r1".into(), at: "2026-12-16T10:00:00+01:00".into(), target: Some(target.into()), origin: markups::Origin::Desktop,
            mode: markup::Mode::List, undo: None, no_undo: None, marked: Some("inbox/x-marked.pdf".into()),
            listing: "- p1 m1: red pen mark — comment: \"tighten\"\n- p1 m2: red pen mark".into(), state: RoundState::Out, owner: None,
        };
        let rec = markups::record_legacy_submit(&w.state, project, &file, &pages, round).unwrap();
        let note = json!({"kind": "text", "color": "blue", "at": [500, 700], "size": 12, "text": "use the\n2024 numbers"});
        let change = markups::MarkupChange { pages: [(2, Some(markups::PageChange { size: [600.0, 800.0], marks: vec![note] }))].into_iter().collect(), ..Default::default() };
        markups::save(&w.state, project, &file, Some(rec.rev), change).unwrap();
        rec.id
    }

    #[test]
    fn list_and_read_show_the_projects_markups_as_text() {
        let w = world();
        let (s, project, target) = tab("read");
        let (other, _) = sibling(&project, "read-other");
        let handle = sent_markup(&w, &project, &target);
        with_ctx(&w, true, |ctx| {
            let listed = call(&other, TOOL_LIST, json!({}), ctx);
            let row = &listed["markups"][0];
            assert_eq!((row["markup"].as_str(), row["file"].as_str(), row["unsent"].as_u64(), row["sent"].as_u64()), (Some(handle.as_str()), Some("docs/draft.pdf"), Some(1), Some(2)));
            assert_eq!((row["rounds"][0]["round"].as_str(), row["rounds"][0]["tab"].as_str()), (Some("r1"), Some("another tab")));
            // The tab the round went to reads it without naming it.
            let read = call(&s, TOOL_READ, json!({}), ctx);
            assert_eq!(read["markup"], handle.as_str());
            let text = read["text"].as_str().unwrap();
            assert!(text.starts_with(&format!("Markup `{handle}` of `docs/draft.pdf` (PDF).")), "{text}");
            assert!(text.contains("Round `r1` (sent to this tab 2026-12-16T10:00:00+01:00, with the agent):"), "{text}");
            assert!(text.contains("Marked copy: `inbox/x-marked.pdf`"));
            assert!(text.contains("Draft — not sent yet, do not act on these unless the user asks:\n- p2 blue note \"use the / 2024 numbers\", bottom right"), "{text}");
            // Ticks show as ✓ on their lines; the other tab ticks by handle.
            assert_eq!(call(&other, TOOL_DONE, json!({"markup": handle, "round": "r1", "marks": [{"page": 1, "mark": 2}]}), ctx)["count"], 1);
            let text = call(&s, TOOL_READ, json!({"round": "r1"}), ctx)["text"].as_str().unwrap().to_string();
            assert!(text.contains("- p1 m2: red pen mark ✓") && text.contains("comment: \"tighten\"\n"), "{text}");
            assert!(!text.contains("Draft"), "a round alone");
            assert!(call(&s, TOOL_READ, json!({"round": "r9"}), ctx)["text"].as_str().unwrap().contains("no such round"));
            // Without a handle, a tab with no round of its own and several markups is told which there are.
            call(&s, TOOL_ASK, ask_on("docs/other.pdf", vec![q("a?", &["x", "y"])]), ctx);
            let (third, _) = sibling(&project, "read-third");
            let out = call(&third, TOOL_READ, json!({}), ctx);
            root_mcp::revoke_tab(&third.identity.tab);
            assert_eq!(out["category"], MARKUP_NOT_FOUND, "{out}");
            assert_eq!(out["open"].as_array().unwrap().len(), 2);
            assert_eq!(call(&s, TOOL_READ, json!({"markup": "mk-00000000"}), ctx)["category"], MARKUP_NOT_FOUND);
            // Ticks are in the object, for every view.
            let object = markups::get(&w.state, &project, &handle).unwrap().unwrap();
            assert_eq!((object.ticks.len(), object.ticks[0].by.as_str(), object.ticked()), (1, "t-read-other", 1));
        });
        root_mcp::revoke_tab(&s.identity.tab);
        root_mcp::revoke_tab(&other.identity.tab);
    }

    #[test]
    fn markup_read_treats_a_model_like_a_picture_and_adds_the_view_line() {
        let view: markups::ModelView = serde_json::from_value(json!({
            "v": 1, "position": [10, 12.5, -3], "target": [0, 0, 0], "up": "y", "mode": "smooth", "cut": null,
        }))
        .unwrap();
        let object = MarkupObject {
            v: 1, id: "mk-0000000b".into(), kind: markups::Kind::Model, file: FileRef::Files("models/part.stl".into()), created: String::new(), updated: String::new(),
            rev: 1, fingerprint: None, view: Some(view), pages: BTreeMap::new(), sent: markups::Sent::default(), message: String::new(), message_rev: 0,
            rounds: vec![markups::Round {
                id: "r1".into(), at: String::new(), target: None, origin: markups::Origin::Phone, mode: markup::Mode::List, undo: None, no_undo: None,
                marked: Some("inbox/part-marked.png".into()), state: RoundState::Out, owner: None,
                listing: format!("{}\n- m1: red pen mark\n- m2: box", markup::model_view_line(Some(&view))),
            }],
            ticks: vec![markups::Tick { round: "r1".into(), page: 1, mark: 2, by: "t".into(), at: String::new() }], ended: false,
        };
        let text = read_text(&object, None, "t");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines[0], "Markup `mk-0000000b` of `models/part.stl` (3D model view, a picture).");
        assert!(lines[1].starts_with("The picture is a rendered view of the 3D model") && lines[1].contains("camera at (10, 12.5, -3) looking at (0, 0, 0)"), "{text}");
        assert_eq!(text.matches("rendered view of the 3D model").count(), 1, "the round's copy of the line is not repeated: {text}");
        assert!(text.contains("- m1: red pen mark\n") && text.contains("- m2: box ✓"), "{text}");
        // An unsent note on a model is named by mark alone, as a picture's is.
        let mut draft = object.clone();
        draft.rounds.clear();
        draft.pages.insert(1, markups::Page { rev: 1, size: [1200.0, 1553.0], marks: vec![json!({"kind": "text", "color": "blue", "at": [500, 700], "size": 12, "text": "thicker"})] });
        let text = read_text(&draft, None, "t");
        assert!(text.contains("- blue note") && !text.contains("- p1 "), "{text}");
    }

    #[test]
    fn read_is_capped_and_listing_lines_parse() {
        assert_eq!(line_marks("- p3 m4–m9: red pen mark"), Some((3, 4..=9)));
        assert_eq!(line_marks("- m2: arrow"), Some((1, 2..=2)));
        assert_eq!(line_marks("- p1: note"), None);
        assert_eq!(line_marks("note"), None);
        let mut object = MarkupObject {
            v: 1, id: "mk-0000000a".into(), kind: markups::Kind::Pdf, file: FileRef::Files("a.pdf".into()), created: String::new(), updated: String::new(),
            rev: 1, fingerprint: None, view: None, pages: BTreeMap::new(), sent: markups::Sent::default(), message: String::new(), message_rev: 0,
            rounds: Vec::new(), ticks: Vec::new(), ended: false,
        };
        let listing = (1..=3000).map(|m| format!("- p1 m{m}: red pen mark {}", "x".repeat(40))).collect::<Vec<_>>().join("\n");
        object.rounds.push(markups::Round { id: "r1".into(), at: String::new(), target: None, origin: markups::Origin::Phone, mode: markup::Mode::List,
            undo: None, no_undo: None, marked: None, listing, state: RoundState::Done, owner: None });
        object.ticks.push(markups::Tick { round: "r1".into(), page: 1, mark: 1, by: "t".into(), at: String::new() });
        let text = read_text(&object, None, "t");
        assert!(text.len() <= MAX_READ_BYTES, "{}", text.len());
        assert!(text.contains("- p1 m1: red pen mark") && text.lines().nth(2).unwrap().ends_with(" ✓"));
        assert!(text.ends_with(&format!("ask the user to look at the markup in {}.)", crate::app_name!())), "the omission note");
    }

    #[test]
    fn done_validates_before_anything_is_stored() {
        let w = world();
        let (s, project, target) = tab("done-bounds");
        let handle = sent_markup(&w, &project, &target);
        with_ctx(&w, true, |ctx| {
            let done = |marks: &[(u32, u32)], round: &str| json!({"round": round, "marks": marks.iter().map(|(p, m)| json!({"page": p, "mark": m})).collect::<Vec<_>>()});
            let many: Vec<(u32, u32)> = (1..=MAX_TICK_MARKS as u32 + 1).map(|m| (1, m)).collect();
            let refusals = [
                json!({}),
                json!({"marks": [{"page": 1, "mark": 1}]}),
                json!({"round": "r1"}),
                done(&[(1, 1)], ""), done(&[(1, 1)], "R1"), done(&[(1, 1)], "r-1"),
                done(&[(1, 1)], &"r".repeat(markup::MAX_ROUND_CHARS + 1)),
                done(&[], "r1"), done(&many, "r1"), done(&[(0, 1)], "r1"), done(&[(MAX_PAGE + 1, 1)], "r1"),
                done(&[(1, 0)], "r1"), done(&[(1, MAX_MARK + 1)], "r1"),
                json!({"round": "r1", "marks": [{"page": 1, "mark": 1, "note": "x"}]}),
                json!({"round": "r1", "marks": [{"page": 1, "mark": 1}], "extra": true}),
                json!({"markup": "nope", "round": "r1", "marks": [{"page": 1, "mark": 1}]}),
            ];
            for args in refusals {
                let out = call(&s, TOOL_DONE, args.clone(), ctx);
                assert_eq!((out["status"].as_str(), out["category"].as_str()), (Some("refused"), Some(INVALID)), "{args}: {out}");
            }
            assert!(markups::get(&w.state, &project, &handle).unwrap().unwrap().ticks.is_empty());
            for bad in ["docs/missing.pdf", "../draft.pdf", ".env", "/etc/passwd"] {
                let out = call(&s, TOOL_DONE, json!({"file": bad, "round": "r1", "marks": [{"page": 1, "mark": 1}]}), ctx);
                assert_eq!(out["category"], FILE_NOT_FOUND, "{bad}");
            }
            assert_eq!(call(&s, TOOL_DONE, json!({"file": "docs/other.pdf", "round": "r1", "marks": [{"page": 1, "mark": 1}]}), ctx)["category"], MARKUP_NOT_FOUND,
                "markup_done never makes a markup");
            let out = call(&s, TOOL_DONE, json!({"file": "./docs/draft.pdf", "round": "r1", "marks": [{"page": 1, "mark": 2}, {"page": 1, "mark": 1}, {"page": 1, "mark": 2}]}), ctx);
            assert_eq!((out["status"].as_str(), out["count"].as_u64()), (Some("ticked"), Some(2)));
            let outboxed = format!("{}/20261004-120000-draft.pdf", outbox::OUTBOX_DIR);
            assert_eq!(call(&s, TOOL_DONE, json!({"file": outboxed, "round": "r1", "marks": [{"page": 1, "mark": 1}]}), ctx)["count"], 0, "the outbox copy is the same markup");
        });
        root_mcp::revoke_tab(&s.identity.tab);
    }

    #[test]
    fn rpc_serves_only_a_bound_marker() {
        let w = world();
        with_ctx(&w, true, |ctx| {
            let msg = json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":TOOL_LIST,"arguments":{}}});
            for caller in [Caller::Agent, Caller::LocalModel, Caller::Reader, Caller::Scheduler, Caller::Pusher, Caller::Helper] {
                let (_, s) = test_session_bound(caller, "p-rpc:other", "p-rpc", "t-rpc");
                assert_eq!(handle_with(&s, &msg, ctx).unwrap()["error"]["message"], "access refused", "{caller:?}");
                root_mcp::revoke_tab(&s.identity.tab);
            }
            let (_, unbound) = root_mcp::test_session(Caller::Marker);
            assert_eq!(handle_with(&unbound, &msg, ctx).unwrap()["error"]["message"], "access refused");
            root_mcp::revoke_tab(&unbound.identity.tab);
            let (s, ..) = tab("rpc");
            let tools = handle_with(&s, &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}), ctx).unwrap();
            let names: Vec<_> = tools["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
            assert_eq!(names, TOOLS);
            let init = handle_with(&s, &json!({"jsonrpc":"2.0","id":1,"method":"initialize"}), ctx).unwrap();
            assert_eq!(init["result"]["serverInfo"]["name"], SERVER_NAME);
            let root_tool = json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"projects_list","arguments":{}}});
            assert_eq!(handle_with(&s, &root_tool, ctx).unwrap()["result"]["isError"], true);
            assert!(handle_with(&s, &json!({"jsonrpc":"2.0","method":"notifications/initialized"}), ctx).is_none());
            root_mcp::revoke_tab(&s.identity.tab);
            assert_eq!(handle_with(&s, &msg, ctx).unwrap()["error"]["message"], "access refused", "a closed tab");
        });
    }

    #[test]
    fn the_audit_keeps_tool_calls_and_refusals_but_not_the_handshake() {
        let w = world();
        let (s, ..) = tab("audit");
        with_ctx(&w, true, |ctx| {
            let audit = |message: Value| {
                let reply = handle_with(&s, &message, ctx);
                audited(&message, reply.as_ref().and_then(refusal_reason))
            };
            for method in ["initialize", "tools/list", "ping"] {
                assert!(!audit(json!({"jsonrpc":"2.0","id":1,"method":method})), "{method}");
            }
            assert!(audit(json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":TOOL_LIST,"arguments":{}}})));
            assert!(audit(json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":TOOL_ASK,"arguments":{"questions":[]}}})), "a refused call");
            assert!(audit(json!({"jsonrpc":"2.0","id":5,"method":"resources/list"})), "an unknown method");
            let refusal = json!({"result": {"isError": false, "structuredContent": {"status": "refused", "category": MARKUP_NOT_FOUND}}});
            assert_eq!(refusal_reason(&refusal), Some(MARKUP_NOT_FOUND));
        });
        root_mcp::revoke_tab(&s.identity.tab);
    }

    #[test]
    fn registry_keeps_markup_to_its_own_class() {
        for name in TOOLS {
            let policy = crate::services::root_mcp_security::tool(name).unwrap();
            assert!(policy.serves(Caller::Marker), "{name}");
            for other in [Caller::Agent, Caller::LocalModel, Caller::Reader, Caller::Scheduler, Caller::Pusher, Caller::Helper] {
                assert!(!policy.serves(other), "{name} {other:?}");
            }
        }
        for name in root_mcp::tool_names().iter().copied().chain(super::super::help_mcp::TOOLS.iter().copied()) {
            assert!(!crate::services::root_mcp_security::tool(name).unwrap().serves(Caller::Marker), "{name}");
        }
    }

    fn view_of(id: &str, target: &str, at: &str) -> AskView {
        AskView { id: id.into(), markup: "mk-00000001".into(), file: None, file_name: None, created_at: at.into(), questions: Vec::new(),
            asker: Asker { schedule_target_id: target.into() } }
    }

    #[test]
    fn two_processes_asks_merge_to_the_newest_per_asking_tab() {
        let old = view_of("ask-old", "t1", "2026-11-05T10:00:00+01:00");
        let new = view_of("ask-new", "t1", "2026-11-05T09:30:00+00:00"); // 10:30 in +01:00
        let other = view_of("ask-other", "t2", "2026-11-05T08:00:00+00:00");
        assert_eq!(merge_asks(vec![old.clone()], vec![new.clone()]), vec![new.clone()], "the peer's is newer");
        assert_eq!(merge_asks(vec![new.clone()], vec![old.clone()]), vec![new.clone()]);
        assert_eq!(merge_asks(vec![old.clone()], vec![old.clone()]), vec![old.clone()], "one ask seen twice is one");
        assert_eq!(merge_asks(vec![old.clone()], vec![other.clone()]), vec![other.clone(), old.clone()], "two tabs' asks, oldest first");
        let unreadable = view_of("ask-x", "t1", "yesterday");
        assert_eq!(merge_asks(vec![unreadable], vec![old.clone()]), vec![old.clone()]);
        let tie = view_of("ask-tie", "t1", &old.created_at);
        assert_eq!(merge_asks(vec![old.clone()], vec![tie]), vec![old], "a tie keeps this process's ask");
    }

    #[test]
    fn the_second_process_holds_its_own_asks() {
        let w = world();
        let (s, project, _) = tab("as-host");
        let handle = as_host::run(|| with_ctx(&w, true, |ctx| call(&s, TOOL_ASK, ask_on("docs/draft.pdf", vec![q("a?", &["x", "y"])]), ctx)))["markup"].as_str().unwrap().to_string();
        assert!(list(&project, &handle).is_empty(), "the other process's store never saw it");
        assert_eq!(as_host::run(|| list(&project, &handle)).len(), 1);
        assert!(markups::get(&w.state, &project, &handle).unwrap().is_some(), "the markup itself is shared, on disk");
        root_mcp::revoke_tab(&s.identity.tab);
    }

    /// An absolute path as an agent writes it.
    fn agent_path(root: &Path, rel: &str) -> String {
        format!("{}/{rel}", crate::paths::display_path(root).replace('\\', "/"))
    }
}
