//! Meta Muse Code's stored sessions: the Reader's Chat view, the Resume menu
//! and a restored tab's resume. Read from 1.4.15's store, outside the app,
//! with the offline `--provider echo` (docs/third_party_update_checklist.md).
//!
//! Muse chooses its session ids (UUIDv7, so they sort by start time) and
//! files each as `~/.local/share/muse/sessions/<y>/<m>/<d>/<id>/session.jsonl`
//! in the tab's agent home, an append-only log of records. A resume appends to
//! the same file; a `/rewind` begins a session of its own, whose log opens with
//! the turns it kept ([`kept_turn`]). What is read: the `metadata` record's `workspace_root`
//! (the folder the session began in: Muse's `resume --last` looks for that
//! exact folder, not the git root), a top-level `run` whose event `started`
//! with a `prompt` (the user's turn) and `assistant_message_committed` text
//! (an answer). A chat read (`steps`) adds tool calls and reasoning
//! ([`chat_entries`]); the memory-reminder children in `<id>/subagent/` never
//! become chat.
//!
//! Which session is a tab's own. Each tab's live-session record names it:
//! written by the session hook ([`hook`]) at every prompt the tab's own Muse
//! takes, and by the Resume menu for the one it takes a tab onto. At each
//! spawn where the hook is registered, a host-only launch note
//! (`live_sessions/<uid>.muse`) says the tab ran with it. The rule
//! ([`resolve`], `docs/done/agent_tab_resume_plan.md` decision 6):
//!
//! - noted at an earlier spawn, and the record names a session of the folder:
//!   `resume <id>` — the record is the tab's, whatever began since;
//! - not noted (a tab from before the hook), and a record: `resume <id>` while
//!   the tab began none since the record (the Resume menu's pick);
//! - noted, no record of the folder's, and the hook has recorded in the scope
//!   before (its proof file): fresh — the tab never took a prompt, and a
//!   session it opened without one is not its own;
//! - otherwise `resume --last`, dropped when the folder has no prompted
//!   session: `resume --last` skips a session that took no prompt and exits
//!   ("no retained sessions found for this workspace") when none is left.
//!
//! The Reader reads the recorded session while the tab is noted; otherwise the
//! folder's newest begun since it launched (any, once restored), or since the
//! record, else the recorded one.

mod hook;

pub use hook::{register_in_home, write_script as write_hook};

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use serde_json::Value;

use crate::services::agent_chats::FolderChat;
use crate::services::agent_session::{is_uuid_shaped, live_sessions_dir, project_live_sessions_dir, TAB_AGENT_ENV};
use crate::services::agent_transcript::steps::{
    bound_steps, conversation_cut, first_line, head_lines, one_line, relativize, short_tool, step_entry, tail_lines, with_facts, DETAIL_LINES,
    SUBJECT_CHARS,
};
use crate::services::agent_transcript::{AgentTranscript, StepFacts, TranscriptEntry, prompt_cut_off, tool_name_ok, transcript_entry};
use crate::services::home_io::{HomeDir, HomeFile};
use crate::terminal::PtyOptions;

/// Where the store sits in an agent home (no `XDG_DATA_HOME` in a tab).
const STORE: &str = ".local/share/muse/sessions";
/// Sessions looked at, newest first: a folder's own are found among these.
const MAX_SESSIONS: usize = 512;
/// The largest log read whole; a bigger one is not read at all.
const MAX_BYTES: u64 = 64 * 1024 * 1024;
/// How much of a log's head is read for its folder.
const HEAD_BYTES: u64 = 256 * 1024;

/// One session of the store, before its log is read.
struct Session {
    id: String,
    dir: HomeDir,
}

impl Session {
    fn log(&self) -> Option<HomeFile> {
        self.dir.file("session.jsonl")
    }
}

/// How the walk of the store is bounded: the agent writes the store, so it
/// can fill it with any number of entries and empty folders.
#[derive(Clone, Copy)]
struct Walk {
    /// Sessions returned at most.
    sessions: usize,
    /// Entries read from one folder at most (directory order, then sorted).
    entries: usize,
    /// Folders listed in the whole walk at most.
    listings: usize,
}

/// A store of years of daily use stays far inside every bound: a day holds
/// a few sessions, and a year's walk lists about 400 folders.
const WALK: Walk = Walk { sessions: MAX_SESSIONS, entries: 4096, listings: 4096 };

/// The store's sessions, newest first.
fn sessions(home: &Path) -> Vec<Session> {
    sessions_within(home, WALK)
}

/// [`sessions`] within `walk`. A folder with more than `walk.entries` names
/// is read only that far, so a flooded one may hide some of its sessions;
/// a normal store is read whole and newest first.
fn sessions_within(home: &Path, walk: Walk) -> Vec<Session> {
    let Some(root) = HomeDir::open_existing(home, STORE) else { return Vec::new() };
    let mut out = Vec::new();
    let mut listings = walk.listings;
    let mut list = |dir: &HomeDir| -> Option<Vec<String>> {
        listings = listings.checked_sub(1)?;
        Some(dir.names_capped(walk.entries))
    };
    let numeric = |name: &String, len: usize| name.len() == len && name.chars().all(|c| c.is_ascii_digit());
    let Some(years) = list(&root) else { return out };
    'walk: for year in years.into_iter().rev().filter(|n| numeric(n, 4)) {
        let Some(year_dir) = root.open_subdir(&year) else { continue };
        let Some(months) = list(&year_dir) else { break };
        for month in months.into_iter().rev().filter(|n| numeric(n, 2)) {
            let Some(month_dir) = year_dir.open_subdir(&month) else { continue };
            let Some(days) = list(&month_dir) else { break 'walk };
            for day in days.into_iter().rev().filter(|n| numeric(n, 2)) {
                let Some(day_dir) = month_dir.open_subdir(&day) else { continue };
                let Some(ids) = list(&day_dir) else { break 'walk };
                for id in ids.into_iter().rev().filter(|n| is_uuid_shaped(n)) {
                    let Some(dir) = day_dir.open_subdir(&id) else { continue };
                    out.push(Session { id, dir });
                    if out.len() == walk.sessions { break 'walk; }
                }
            }
        }
    }
    out
}

/// When the session began (epoch ms): a UUIDv7's leading 48 bits.
fn started_ms(id: &str) -> Option<i64> {
    let hex: String = id.chars().filter(|c| *c != '-').take(12).collect();
    i64::from_str_radix(&hex, 16).ok()
}

fn bounded(file: &HomeFile, cap: u64) -> Option<String> {
    let file = file.open_read()?;
    if file.metadata().ok()?.len() > cap { return None; }
    let mut text = String::new();
    file.take(cap + 1).read_to_string(&mut text).ok()?;
    (text.len() as u64 <= cap).then_some(text)
}

/// The folder a session began in: its `metadata` record's `workspace_root`.
/// A branch's comes after the conversation it kept, however long that is.
fn workspace_of(session: &Session) -> Option<String> {
    let file = session.log()?.open_read()?;
    let mut reader = BufReader::new(file.take(HEAD_BYTES));
    let mut line = String::new();
    while reader.read_line(&mut line).ok()? > 0 {
        if line.contains("\"session.fork.created\"") {
            reader.get_mut().set_limit(MAX_BYTES);
        }
        if line.contains("\"workspace_root\"") {
            let value: Value = serde_json::from_str(&line).ok()?;
            let payload = value.get("payload")?;
            if payload.get("kind").and_then(Value::as_str) == Some("metadata") {
                return payload.get("record")?.get("workspace_root")?.as_str().map(str::to_string);
            }
        }
        line.clear();
    }
    None
}

/// The folder's sessions (the store's newest [`MAX_SESSIONS`]), newest first.
fn folder_sessions(home: &Path, directory: &str) -> Vec<Session> {
    let canonical = std::fs::canonicalize(directory).ok();
    sessions(home).into_iter().filter(|session| in_folder(session, directory, canonical.as_deref())).collect()
}

/// Whether `session` began in `directory` (reads the head of its log).
fn in_folder(session: &Session, directory: &str, canonical: Option<&Path>) -> bool {
    workspace_of(session)
        .is_some_and(|root| Path::new(&root) == Path::new(directory) || canonical == Some(Path::new(&root)))
}

/// The folder's session `id`: matched by id first, so only its own log is
/// opened rather than every session's.
fn folder_session(home: &Path, directory: &str, id: &str) -> Option<Session> {
    let canonical = std::fs::canonicalize(directory).ok();
    sessions(home).into_iter().filter(|s| s.id == id).find(|s| in_folder(s, directory, canonical.as_deref()))
}

/// One turn of the log: a prompt or an answer, with its record time.
struct Turn {
    role: &'static str,
    text: String,
    at: Option<i64>,
}

/// What a record that [`turns`] reads holds; most records are runtime
/// chatter, parsed only when a line holds one of these.
const TURN_MARKS: &[&str] = &["\"prompt\"", "assistant_message_committed", "\"model_id\"", "\"run_retracted\""];

/// A record of the session `id`'s own stream, with its time (epoch ms). A
/// partial last append, or a damaged line, is `None`.
fn own_record(line: &str, id: &str) -> Option<(Value, Option<i64>)> {
    let record = serde_json::from_str::<Value>(line).ok()?;
    if record.get("stream").and_then(|s| s.get("id")).and_then(Value::as_str) != Some(id) { return None; }
    let at = record.get("recorded_at").and_then(Value::as_i64).map(|us| us / 1000);
    Some((record, at))
}

/// A turn that a branch (`/rewind`, `/fork`) kept from the session it left, as
/// its log's `session.fork.turn` records hold it: the prompt and the answer,
/// each with the time it had there (1.5.1; tool calls are not kept).
fn kept_turn(record: &Value) -> Option<[Turn; 2]> {
    if record.get("payload_type").and_then(Value::as_str) != Some("session.fork.turn") { return None; }
    let turn = record.get("payload")?.get("turn")?;
    let part = |role, key: &str, time: &str| Turn {
        role,
        text: turn.get(key).and_then(Value::as_str).unwrap_or_default().to_string(),
        at: turn.get("source").and_then(|s| s.get(time)).and_then(Value::as_i64).map(|us| us / 1000),
    };
    Some([part("prompt", "prompt", "started_recorded_at"), part("answer", "answer", "answer_recorded_at")])
}

/// The model a record names, if it names one.
fn model_of(payload: &Value) -> Option<String> {
    payload.get("record").and_then(|r| r.get("model_id")).and_then(Value::as_str).map(str::to_string)
}

/// The session's prompts and answers, and the model it last ran on.
fn turns(raw: &str, id: &str) -> (Vec<Turn>, Option<String>) {
    let mut turns = Vec::new();
    let mut model = None;
    // Where the run going on began: an Esc before any output takes it back.
    let mut run_start = 0;
    for line in raw.lines() {
        if !TURN_MARKS.iter().any(|mark| line.contains(mark)) { continue; }
        let Some((record, at)) = own_record(line, id) else { continue };
        if let Some(kept) = kept_turn(&record) {
            turns.extend(kept);
            continue;
        }
        let Some(payload) = record.get("payload") else { continue };
        if let Some(found) = model_of(payload) {
            model = Some(found);
        }
        if payload.get("kind").and_then(Value::as_str) != Some("run") { continue; }
        let Some(event) = payload.get("event") else { continue };
        match event.get("kind").and_then(Value::as_str) {
            Some("started") => {
                run_start = turns.len();
                if let Some(text) = event.get("prompt").and_then(Value::as_str) {
                    turns.push(Turn { role: "prompt", text: text.to_string(), at });
                }
            }
            Some("assistant_message_committed") => {
                if let Some(text) = event.get("text").and_then(Value::as_str) {
                    turns.push(Turn { role: "answer", text: text.to_string(), at });
                }
            }
            Some("run_retracted") => turns.truncate(run_start),
            _ => {}
        }
    }
    (turns, model)
}

/// What a record that only a `steps` read reads holds: tool calls, their
/// results, reasoning, a run's end.
const STEP_MARKS: &[&str] = &["assistant_tool_calls_committed", "tool_result", "reasoning_", "\"terminal\""];

/// A Muse tool's shared name (`steps`' OpenCode vocabulary), any other by its
/// own short name (`mcp__srv__x`, `ns.x` → `x`). `None` for a name that is no
/// tool name. Muse's names: the tool tables in its 1.5.1 binary.
fn muse_tool(name: &str, args: &Value) -> Option<String> {
    if !tool_name_ok(name) {
        return None;
    }
    let own = short_tool(name.rsplit('.').next().unwrap_or(name));
    let shared = match own.as_str() {
        "read_file" => "read",
        // Its batch form (`BatchEditArgs`): a list of edits to one file.
        "edit_file" if args.get("edits").is_some_and(Value::is_array) => "multiedit",
        "edit_file" | "apply_patch" => "edit",
        "write_file" => "write",
        "search" => "grep",
        "bash" | "shell" | "exec_command" | "powershell" => "bash",
        "web_fetch" => "webfetch",
        "web_search" => "websearch",
        "write_todos" => "todowrite",
        _ => return Some(own),
    };
    Some(shared.to_string())
}

/// A call's `args`: an object, or one written as a JSON string.
fn call_args(call: &Value) -> Value {
    match call.get("args") {
        Some(Value::String(raw)) => serde_json::from_str::<Value>(raw).ok().filter(Value::is_object).unwrap_or(Value::Null),
        Some(args) if args.is_object() => args.clone(),
        _ => Value::Null,
    }
}

fn arg<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str).filter(|value| !value.trim().is_empty())
}

/// A shell call's command line (`ShellArgs.command`, `exec_command`'s `cmd`).
fn shell_command(args: &Value) -> Option<&str> {
    arg(args, "command").or_else(|| arg(args, "cmd"))
}

/// The file an `apply_patch` patch names first.
fn patch_target(patch: &str) -> Option<&str> {
    patch.lines().find_map(|line| ["*** Add File: ", "*** Update File: ", "*** Delete File: "].iter().find_map(|head| line.strip_prefix(*head)))
}

/// What a Muse call works on, by its shared tool name.
fn muse_subject(tool: &str, args: &Value) -> Option<String> {
    let raw = match tool {
        "read" | "edit" | "multiedit" | "write" => arg(args, "path").or_else(|| arg(args, "patch").and_then(patch_target)),
        "grep" => arg(args, "pattern"),
        "bash" => arg(args, "description").or_else(|| shell_command(args).and_then(|c| c.lines().map(str::trim).find(|l| !l.is_empty()))),
        "webfetch" => arg(args, "url"),
        "websearch" => arg(args, "query"),
        _ => None,
    }?;
    one_line(raw, SUBJECT_CHARS)
}

/// The lines an edit or write call asks to add (and remove), from its
/// arguments: `find`/`replace`, a batch's `edits`, a patch's `+`/`-` lines,
/// a write's `content` (what it replaced is not recorded).
fn asked_lines(tool: &str, args: &Value) -> Option<(u64, Option<u64>)> {
    let lines = |text: Option<&str>| text.map_or(0, |text| text.lines().count() as u64);
    let pair = |edit: &Value| (lines(edit.get("replace").and_then(Value::as_str)), lines(edit.get("find").and_then(Value::as_str)));
    match tool {
        "write" => args.get("content").and_then(Value::as_str).map(|content| (lines(Some(content)), None)),
        "multiedit" => {
            let edits = args.get("edits")?.as_array()?;
            let (added, removed) = edits.iter().map(pair).fold((0, 0), |(a, r), (added, removed)| (a + added, r + removed));
            Some((added, Some(removed)))
        }
        "edit" if args.get("find").is_some() || args.get("replace").is_some() => {
            let (added, removed) = pair(args);
            Some((added, Some(removed)))
        }
        "edit" => {
            let patch = args.get("patch")?.as_str()?;
            let (added, removed) = patch.lines().filter(|line| !line.starts_with("***")).fold((0, 0), |(a, r), line| match line.as_bytes().first() {
                Some(b'+') => (a + 1, r),
                Some(b'-') => (a, r + 1),
                _ => (a, r),
            });
            Some((added, Some(removed)))
        }
        _ => None,
    }
}

/// What a Muse call came to: how long it took, a shell's output tail or a
/// search's first hits, the lines an edit asked for. The record says no exit
/// code and no error, so neither is set.
fn muse_result(entry: &mut TranscriptEntry, text: &str, ms: Option<u64>, asked: Option<(u64, Option<u64>)>) {
    let mut facts = entry.step.take().unwrap_or_default();
    facts.ms = ms;
    match entry.role.as_deref() {
        Some("bash") => facts.detail = Some(tail_lines(text, DETAIL_LINES)),
        Some("grep") => facts.detail = Some(head_lines(text, DETAIL_LINES)),
        _ => {}
    }
    if let Some((added, removed)) = asked {
        (facts.added, facts.removed) = (Some(added), removed);
    }
    entry.running = false;
    with_facts(entry, facts);
}

/// A tool call still without its result: its entry, record time (epoch ms)
/// and the lines it asks to change ([`asked_lines`]).
struct OpenCall {
    index: usize,
    at: Option<i64>,
    asked: Option<(u64, Option<u64>)>,
}

/// The session's chat with its tool calls and reasoning (a `steps` read), and
/// the model it last ran on. Read as the session-log reader Muse 1.5.1 ships
/// in its binary reads them: an `assistant_tool_calls_committed` event's
/// `tool_calls` (`name`, `args`, `call_id` or `id`) are steps, each completed
/// by the `tool_result` (or a batch's `results` entry) naming it in
/// `call_id`/`tool_call_id`, its text in `text`, `output` or `result`; a
/// `reasoning_summary_committed` `text` is thinking, and a
/// `reasoning_committed` `text` where its message had no summary. Prompts and
/// answers as [`turns`] reads them.
fn chat_entries(raw: &str, id: &str) -> (Vec<TranscriptEntry>, Option<String>) {
    let mut entries: Vec<TranscriptEntry> = Vec::new();
    let mut model = None;
    let mut open: HashMap<String, OpenCall> = HashMap::new();
    let mut summarized: HashSet<String> = HashSet::new();
    // Where the turn going on began, and whether its run has ended.
    let (mut turn_start, mut ended) = (0, false);
    for line in raw.lines() {
        if !TURN_MARKS.iter().chain(STEP_MARKS).any(|mark| line.contains(mark)) { continue; }
        let Some((record, at)) = own_record(line, id) else { continue };
        if let Some(kept) = kept_turn(&record) {
            entries.extend(kept.into_iter().filter_map(|t| transcript_entry(t.role, &t.text, t.at.map(crate::services::prompt_blame::epoch_ms_to_iso))));
            continue;
        }
        let Some(payload) = record.get("payload") else { continue };
        if let Some(found) = model_of(payload) {
            model = Some(found);
        }
        let run = payload.get("kind").and_then(Value::as_str) == Some("run");
        let body = payload.get("event").filter(|event| event.is_object()).unwrap_or(payload);
        let stamp = at.map(crate::services::prompt_blame::epoch_ms_to_iso);
        match body.get("kind").and_then(Value::as_str) {
            Some("started") if run => {
                (turn_start, ended) = (entries.len(), false);
                if let Some(text) = body.get("prompt").and_then(Value::as_str) {
                    entries.extend(transcript_entry("prompt", text, stamp));
                }
            }
            Some("assistant_message_committed") if run => {
                if let Some(text) = body.get("text").and_then(Value::as_str) {
                    entries.extend(transcript_entry("answer", text, stamp));
                }
            }
            Some("terminal") if run => ended = true,
            // The prompt went back into the input box, unanswered.
            Some("run_retracted") if run => {
                entries.truncate(turn_start);
                open.retain(|_, call| call.index < turn_start);
            }
            Some("assistant_tool_calls_committed") => {
                for call in body.get("tool_calls").and_then(Value::as_array).into_iter().flatten() {
                    let args = call_args(call);
                    let Some(tool) = call.get("name").and_then(Value::as_str).and_then(|name| muse_tool(name, &args)) else { continue };
                    let Some(mut entry) = step_entry(&tool, muse_subject(&tool, &args).as_deref(), stamp.clone()) else { continue };
                    if tool == "bash" {
                        with_facts(&mut entry, StepFacts { command: shell_command(&args).and_then(first_line), ..Default::default() });
                    }
                    if let Some(call_id) = call.get("call_id").or_else(|| call.get("id")).and_then(Value::as_str) {
                        open.insert(call_id.to_string(), OpenCall { index: entries.len(), at, asked: asked_lines(&tool, &args) });
                    }
                    entries.push(entry);
                }
            }
            Some("tool_result" | "tool_result_batch_committed" | "tool_results_committed" | "tool_result_committed") => {
                let results: Vec<&Value> = match body.get("results").and_then(Value::as_array) {
                    Some(results) => results.iter().collect(),
                    None => vec![body],
                };
                for result in results {
                    let Some(call_id) = result.get("tool_call_id").or_else(|| result.get("call_id")).and_then(Value::as_str) else { continue };
                    let Some(call) = open.remove(call_id) else { continue };
                    let text = ["text", "output", "result"].iter().find_map(|key| result.get(*key).and_then(Value::as_str)).unwrap_or_default();
                    let ms = call.at.zip(at).and_then(|(called, done)| u64::try_from(done - called).ok());
                    muse_result(&mut entries[call.index], text, ms, call.asked);
                }
            }
            Some("reasoning_summary_committed") => {
                if let Some(message) = body.get("message_id").and_then(Value::as_str) {
                    summarized.insert(message.to_string());
                }
                if let Some(text) = body.get("text").and_then(Value::as_str) {
                    entries.extend(transcript_entry("thinking", text, stamp));
                }
            }
            Some("reasoning_committed") => {
                let had_summary = body.get("message_id").and_then(Value::as_str).is_some_and(|message| summarized.contains(message));
                if let Some(text) = body.get("text").and_then(Value::as_str).filter(|_| !had_summary) {
                    entries.extend(transcript_entry("thinking", text, stamp));
                }
            }
            _ => {}
        }
    }
    // A call with no result is at work in the turn going on until its run
    // ends; one of an earlier turn, or of an ended run, is not.
    for call in open.into_values() {
        entries[call.index].running = call.index >= turn_start && !ended;
    }
    (entries, model)
}

fn stamp(file: &HomeFile) -> Option<String> {
    let meta = file.open_read()?.metadata().ok()?;
    let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}:{modified}", meta.len()))
}

fn empty(version: String, previous: Option<&str>) -> AgentTranscript {
    AgentTranscript { available: true, unchanged: previous == Some(version.as_str()), version: Some(version), ..Default::default() }
}

/// The session's chat; `went_by` is what else the read went by, part of its
/// version. `steps` (the chats'): with its tool calls and reasoning, `limit`
/// counting only prompts and answers.
fn read(session: &Session, went_by: &str, version: Option<&str>, limit: usize, steps: bool) -> Option<AgentTranscript> {
    let file = session.log()?;
    let mut current = format!("muse:{}:{}:{}:{limit}", session.id, stamp(&file)?, crate::digest::sha256_hex(went_by.as_bytes()));
    if steps {
        current.push_str(":steps");
    }
    let mut out = empty(current, version);
    if out.unchanged { return Some(out); }
    let raw = bounded(&file, MAX_BYTES)?;
    if steps {
        (out.entries, out.model) = chat_entries(&raw, &session.id);
        let drop = conversation_cut(&out.entries, limit);
        if drop > 0 {
            out.truncated = true;
            out.cut_prompt = prompt_cut_off(&out.entries, drop);
            out.entries.drain(..drop);
        }
        bound_steps(&mut out.entries);
        relativize(&mut out.entries, workspace_of(session).as_deref());
        return Some(out);
    }
    let (turns, model) = turns(&raw, &session.id);
    out.model = model;
    for turn in turns {
        out.entries.extend(transcript_entry(turn.role, &turn.text, turn.at.map(crate::services::prompt_blame::epoch_ms_to_iso)));
    }
    if out.entries.len() > limit {
        let drop = out.entries.len() - limit;
        out.truncated = true;
        out.cut_prompt = prompt_cut_off(&out.entries, drop);
        out.entries.drain(..drop);
    }
    Some(out)
}

/// A tab's live-session record: the session it names, when it was written
/// (epoch ms), and whether the tab ran with the hook since (its launch note),
/// which makes the record the tab's own whatever began since.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Recorded {
    pub id: String,
    pub at: i64,
    pub noted: bool,
}

/// The record of the tab `uid`, for the Reader and the Resume menu.
pub fn recorded(project_id: Option<&str>, uid: &str) -> Option<Recorded> {
    let (id, at) = crate::services::google_chat::recorded_conversation(project_id, uid)?;
    Some(Recorded { id, at, noted: noted_in(&live_sessions_dir(), uid) })
}

/// Which of the folder's sessions (`found`, newest first) the tab reads: the
/// one its `own` record names, when the tab is noted; else the newest begun
/// since `since` — and since the moment of its record, the session the Resume
/// menu last took it onto — else that one. `None`: a tab before its first
/// session.
fn tab_session<'a>(found: &'a [Session], since: Option<i64>, own: Option<&Recorded>) -> Option<&'a Session> {
    if let Some(own) = own.filter(|own| own.noted) {
        if let Some(session) = found.iter().find(|s| s.id == own.id) {
            return Some(session);
        }
    }
    let own = own.filter(|own| found.iter().any(|s| s.id == own.id));
    let since = match own {
        Some(own) => Some(since.map_or(own.at, |since| since.max(own.at))),
        None => since,
    };
    found
        .iter()
        .find(|s| since.is_none_or(|since| started_ms(&s.id).is_some_and(|start| start >= since)))
        .or_else(|| own.and_then(|own| found.iter().find(|s| s.id == own.id)))
}

/// The tab's chat in `directory`: see [`tab_session`]. `steps`: the chats'
/// read, with tool calls and reasoning.
pub fn transcript(home: &Path, directory: &str, since: Option<i64>, own: Option<&Recorded>, version: Option<&str>, limit: usize, steps: bool) -> AgentTranscript {
    // A noted record names the session: only its log's head is read.
    let noted = own.filter(|own| own.noted).and_then(|own| folder_session(home, directory, &own.id));
    let found = if noted.is_some() { Vec::new() } else { folder_sessions(home, directory) };
    let read = match noted.as_ref().or_else(|| tab_session(&found, since, own)) {
        Some(session) => read(session, &format!("{since:?}:{own:?}"), version, limit, steps),
        None => Some(empty(format!("muse:new:{}:{since:?}:{limit}", crate::digest::sha256_hex(directory.as_bytes())), version)),
    };
    read.unwrap_or_else(|| AgentTranscript::unavailable("no_transcript"))
}

/// The folder's earlier session `id`, picked in the Resume menu; `steps` as
/// in [`transcript`].
pub fn chat(home: &Path, directory: &str, id: &str, version: Option<&str>, limit: usize, steps: bool) -> AgentTranscript {
    folder_session(home, directory, id)
        .and_then(|session| read(&session, "chat", version, limit, steps))
        .unwrap_or_else(|| AgentTranscript::unavailable("no_transcript"))
}

/// The chat of session `id`, read from the copy of a remote host's
/// `session.jsonl` that `services::remote::remote_transcript` keeps in `dir`.
/// Which session is the tab's was decided there.
pub(crate) fn copy_transcript(dir: &Path, id: &str, version: Option<&str>, limit: usize) -> AgentTranscript {
    HomeDir::open_existing(dir, "")
        .and_then(|dir| read(&Session { id: id.to_string(), dir }, "host", version, limit, false))
        .unwrap_or_else(|| AgentTranscript::unavailable("no_transcript"))
}

/// Whether `id` is one of the sessions Muse began in `directory`.
pub fn folder_chat(home: &Path, directory: &str, id: &str) -> bool {
    is_uuid_shaped(id) && folder_session(home, directory, id).is_some()
}

/// The folder's chats for the Resume menu, as `google_chat::antigravity_chats`
/// lists Antigravity's: from the `offset`-th session on, at most `limit` that a
/// prompt went into, of at most `scanned` read.
pub fn folder_chats(home: &Path, directory: &str, offset: usize, limit: usize, scanned: usize) -> Option<(Vec<FolderChat>, Option<usize>)> {
    let found = folder_sessions(home, directory);
    let mut chats = Vec::new();
    let mut at = offset;
    while at < found.len() && chats.len() < limit && at - offset < scanned {
        let session = &found[at];
        at += 1;
        let Some(file) = session.log() else { continue };
        let Some(raw) = bounded(&file, MAX_BYTES) else { continue };
        let (turns, _) = turns(&raw, &session.id);
        let mut prompts = turns.iter().filter(|t| t.role == "prompt" && !t.text.trim().is_empty());
        let Some(first) = prompts.next() else { continue };
        let last = prompts.next_back().map(|t| t.text.clone()).filter(|text| *text != first.text);
        let updated = file.open_read()
            .and_then(|f| f.metadata().ok()?.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |t| t.as_millis() as u64);
        chats.push(FolderChat {
            id: session.id.clone(),
            title: first.text.clone(),
            last,
            started: first.at.or_else(|| started_ms(&session.id)).map(crate::services::prompt_blame::epoch_ms_to_iso),
            updated,
        });
    }
    Some((chats, (at < found.len()).then_some(at)))
}

/// The log and the 1.4 `cron.db` of the session the tab `uid` recorded, in
/// whichever folder it began (`agent_pending_timers`).
pub(crate) fn tab_files(home: &Path, project_id: Option<&str>, uid: &str) -> Option<(Option<HomeFile>, Option<HomeFile>)> {
    let record = recorded(project_id, uid)?;
    let session = sessions(home).into_iter().find(|s| s.id == record.id)?;
    let there = |name: &str| session.dir.file(name).filter(|file| file.exists());
    Some((there("session.jsonl"), there("cron.db")))
}

/// The session the tab `uid` in `directory` is in by its record: see
/// [`tab_session`].
pub fn recorded_tab_session(home: &Path, directory: &str, project_id: Option<&str>, uid: &str) -> Option<String> {
    let record = recorded(project_id, uid)?;
    recorded_among(&folder_sessions(home, directory), &record)
}

/// [`recorded_tab_session`] over the folder's sessions already listed
/// (`found`), for the tab's record.
fn recorded_among(found: &[Session], own: &Recorded) -> Option<String> {
    tab_session(found, None, Some(own)).map(|s| s.id.clone()).filter(|id| *id == own.id)
}

/// Whether a prompt went into `session`: `resume --last` passes over one that
/// took none.
fn prompted(session: &Session) -> bool {
    session.log()
        .and_then(|file| bounded(&file, MAX_BYTES))
        .is_some_and(|raw| turns(&raw, &session.id).0.iter().any(|t| t.role == "prompt"))
}

/// Suffix of the host-only launch note beside the tab's record.
const LAUNCH_SUFFIX: &str = ".muse";

fn launch_note(uid: &str) -> String {
    format!("{uid}{LAUNCH_SUFFIX}")
}

/// Whether the tab `uid` was spawned with the hook registered (its note in
/// `dir`, the shared root no fence or container can write).
fn noted_in(dir: &Path, uid: &str) -> bool {
    is_uuid_shaped(uid)
        && crate::services::home_io::read_record(&dir.join(launch_note(uid)))
            .and_then(|raw| raw.trim().strip_prefix("launch ").map(|at| at.parse::<i64>().is_ok()))
            .unwrap_or(false)
}

fn note_launch_in(dir: &Path, uid: &str) -> std::io::Result<()> {
    crate::services::agent_session::write_live_record(dir, &launch_note(uid), &format!("launch {}", crate::clock::now_ms()))
}

/// Whether the hook has recorded in the scope: its proof in the shared root
/// (a host-run Muse) or in the scope's own slice (fenced or contained).
fn hook_proven(project_id: Option<&str>) -> bool {
    let slice = project_live_sessions_dir(project_id.unwrap_or(crate::storage::ROOT_SCOPE));
    [live_sessions_dir(), slice].iter().any(|dir| proven_in(dir))
}

fn proven_in(dir: &Path) -> bool {
    std::fs::symlink_metadata(dir.join(hook::PROOF)).is_ok_and(|meta| meta.is_file())
}

/// Resolve a Muse tab's launch: register the hook in the tab's home, name the
/// tab's agent for it, note the launch, and aim a `resume --last` by the rule
/// in this module's head. Remote, local-model and assistant tabs are left as
/// they are.
pub fn resolve(opts: PtyOptions) -> PtyOptions {
    let remote = !opts.local_only
        && opts.project_id.as_deref().is_some_and(|id| crate::services::remote::remote_target_for(id).is_some());
    if remote || opts.local_model || opts.assistant.is_some() || !Path::new(&opts.cwd).is_absolute() {
        return opts;
    }
    let project_id = opts.project_id.clone();
    let home = crate::services::agent_home::scope_home(project_id.as_deref());
    let registered = register_in_home(&home);
    resolve_in(
        opts,
        &home,
        &live_sessions_dir(),
        registered,
        |uid| crate::services::google_chat::recorded_conversation(project_id.as_deref(), uid),
        || hook_proven(project_id.as_deref()),
    )
}

/// Testable core of [`resolve`]: `notes` holds the launch notes, `record`
/// reads a tab's record, `proven` says whether the hook has recorded in the
/// scope.
fn resolve_in(
    mut opts: PtyOptions,
    home: &Path,
    notes: &Path,
    registered: bool,
    record: impl Fn(&str) -> Option<(String, i64)>,
    proven: impl Fn() -> bool,
) -> PtyOptions {
    opts.env.insert(TAB_AGENT_ENV.to_string(), "muse".to_string());
    let uid = opts.env.get(crate::app_env!("TAB_UID")).filter(|uid| is_uuid_shaped(uid)).cloned();
    // Read before this spawn's own note is written: an earlier spawn's.
    let noted = uid.as_deref().is_some_and(|uid| noted_in(notes, uid));
    if let Some(at) = resume_last_at(&opts.args) {
        // One listing of the folder serves both the record and the fallback.
        let found = folder_sessions(home, &opts.cwd);
        let record = uid.as_deref().and_then(&record).map(|(id, at)| Recorded { id, at, noted });
        let own = record.as_ref().and_then(|record| recorded_among(&found, record));
        let fresh = own.is_none() && noted && proven();
        opts.args = resumed_onto(&opts.args, at, own.as_deref(), || !fresh && found.iter().any(prompted));
    }
    // Without the hook registered the tab can record nothing, so it is not
    // told apart from a tab from before the hook.
    if let (true, Some(uid)) = (registered, uid.as_deref()) {
        if let Err(e) = note_launch_in(notes, uid) {
            eprintln!("muse_session: launch note: {e}");
        }
    }
    opts
}

/// Where `resume --last` starts in `args`.
fn resume_last_at(args: &[String]) -> Option<usize> {
    args.windows(2).position(|pair| pair[0] == "resume" && pair[1] == "--last")
}

/// `args` with the `resume --last` at `at` aimed at `own`, kept when the
/// folder has a session, else dropped.
fn resumed_onto(args: &[String], at: usize, own: Option<&str>, folder_has_one: impl FnOnce() -> bool) -> Vec<String> {
    let mut out = args.to_vec();
    match own {
        Some(id) => out[at + 1] = id.to_string(),
        None if folder_has_one() => {}
        None => { out.drain(at..at + 2); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "01a1cc13-6d1b-74f0-990e-e25861a7ebef";
    const OTHER: &str = "01a1cc20-0000-7000-8000-000000000001";

    /// Records as Muse 1.4.15 writes them (trimmed to the fields read).
    fn log(id: &str, root: &str, turns: &[(&str, &str)]) -> String {
        // JSON-escaped, as Muse writes it: a Windows path's backslashes.
        let root = serde_json::to_string(root).unwrap();
        let mut lines = vec![
            "{}".to_string(),
            format!(r#"{{"schema_version":1,"stream":{{"kind":"session","id":"{id}"}},"sequence":3,"recorded_at":1794425189681551,"record_type":"event","payload_type":"runtime.session.metadata","payload":{{"kind":"metadata","record":{{"build":{{"semver":"1.4.15"}},"model_id":"muse-spark","provider_id":"meta","workspace_root":{root}}}}}}}"#),
            format!(r#"{{"schema_version":1,"stream":{{"kind":"session","id":"{id}"}},"sequence":4,"recorded_at":1794425189681654,"record_type":"event","payload_type":"runtime.session.route_facts","payload":{{"kind":"route_facts","record":{{"cwd":{root},"pid":1}}}}}}"#),
        ];
        for (n, (prompt, answer)) in turns.iter().enumerate() {
            let us = 1794425194166373_i64 + n as i64 * 1_000_000;
            lines.push(format!(r#"{{"schema_version":1,"stream":{{"kind":"session","id":"{id}"}},"recorded_at":{us},"payload_type":"runtime.user_intent.accepted","payload":{{"model_messages":[{{"content":[{{"kind":"text","text":{p}}}]}}]}}}}"#, p = serde_json::to_string(prompt).unwrap()));
            lines.push(format!(r#"{{"schema_version":1,"stream":{{"kind":"session","id":"{id}"}},"recorded_at":{us},"payload_type":"runtime.session","payload":{{"event":{{"kind":"started","prompt":{p}}},"kind":"run","run_id":"r"}}}}"#, p = serde_json::to_string(prompt).unwrap()));
            lines.push(format!(r#"{{"schema_version":1,"stream":{{"kind":"session","id":"{id}"}},"recorded_at":{us},"payload_type":"runtime.session","payload":{{"event":{{"kind":"started","task_id":"t"}},"kind":"task","run_id":"r"}}}}"#));
            lines.push(format!(r#"{{"schema_version":1,"stream":{{"kind":"session","id":"{id}"}},"recorded_at":{},"payload_type":"runtime.session","payload":{{"event":{{"kind":"assistant_message_committed","message_id":"m","text":{a}}},"kind":"run","run_id":"r"}}}}"#, us + 500, a = serde_json::to_string(answer).unwrap()));
        }
        lines.join("\n") + "\n"
    }

    fn store(home: &Path) -> std::path::PathBuf {
        STORE.split('/').fold(home.to_path_buf(), |path, part| path.join(part))
    }

    fn put(home: &Path, id: &str, text: &str) {
        let dir = store(home).join("2026").join("11").join("11").join(id);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("session.jsonl"), text).unwrap();
    }

    #[test]
    fn reads_prompts_and_answers_of_the_folders_session() {
        let home = tempfile::tempdir().unwrap();
        let work = home.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        let work = work.to_string_lossy().into_owned();
        put(home.path(), ID, &(log(ID, &work, &[("remember the word pelican", "echo: remember the word pelican"), ("and now?", "pelican")]) + r#"{"partial"#));
        let read = transcript(home.path(), &work, None, None, None, 50, false);
        assert!(read.available);
        let got: Vec<(&str, &str)> = read.entries.iter().map(|e| (e.kind.as_str(), e.text.as_str())).collect();
        assert_eq!(got, [("prompt", "remember the word pelican"), ("answer", "echo: remember the word pelican"), ("prompt", "and now?"), ("answer", "pelican")]);
        assert_eq!(read.model.as_deref(), Some("muse-spark"));
        assert!(read.entries[0].at.as_deref().is_some_and(|at| at.starts_with("2026-11-11T")));
        // Unchanged while the log is.
        let again = transcript(home.path(), &work, None, None, read.version.as_deref(), 50, false);
        assert!(again.unchanged && again.entries.is_empty());
        // Another folder's session is not this folder's.
        assert!(transcript(home.path(), "/elsewhere", None, None, None, 50, false).entries.is_empty());
    }

    /// One `run` event of the session `id` at `us`, in the record shape the
    /// prompts and answers above have; the events' own fields as the
    /// session-log reader in Muse 1.5.1's binary reads them.
    fn run_event(id: &str, us: i64, event: Value) -> String {
        serde_json::json!({
            "schema_version": 1,
            "stream": {"kind": "session", "id": id},
            "recorded_at": us,
            "payload_type": "runtime.session",
            "payload": {"event": event, "kind": "run", "run_id": "r"},
        })
        .to_string()
    }

    /// A turn that reads, runs, edits and calls an MCP tool, then answers and
    /// ends; and a second turn whose search is still going.
    fn tool_log(work: &str, file: &str) -> String {
        use serde_json::json;
        let base = 1_794_425_194_000_000_i64;
        let lines = [
            run_event(ID, base, json!({"kind": "started", "prompt": "fix it"})),
            run_event(ID, base + 1_000, json!({"kind": "reasoning_summary_committed", "message_id": "m1", "summary_index": 0, "text": "Looking at the file"})),
            run_event(ID, base + 2_000, json!({"kind": "reasoning_committed", "message_id": "m1", "text": "raw reasoning"})),
            run_event(ID, base + 3_000, json!({"kind": "assistant_tool_calls_committed", "message_id": "m1", "tool_calls": [
                {"call_id": "c1", "name": "read_file", "args": {"path": file}},
                {"call_id": "c2", "name": "exec_command", "args": "{\"cmd\":\"cargo test\\n--quiet\",\"description\":\"Run the tests\"}"},
                {"id": "c3", "name": "edit_file", "args": {"path": "src/lib.rs", "find": "a\nb", "replace": "c"}},
                {"call_id": "c4", "name": "mcp__srv__Tab_Rename", "args": {"label": "secret label"}},
            ]})),
            run_event(ID, base + 1_503_000, json!({"kind": "tool_result", "call_id": "c1", "text": "fn main() {}"})),
            run_event(ID, base + 2_003_000, json!({"kind": "tool_result_batch_committed", "batch_id": "b", "results": [
                {"tool_call_id": "c2", "text": "running 3 tests\ntest result: ok"},
                {"tool_call_id": "c3", "text": "edited"},
            ]})),
            run_event(ID, base + 2_500_000, json!({"kind": "assistant_message_committed", "message_id": "m2", "text": "done"})),
            run_event(ID, base + 2_600_000, json!({"kind": "terminal", "terminal": "completed"})),
            run_event(ID, base + 9_000_000, json!({"kind": "started", "prompt": "again"})),
            run_event(ID, base + 9_100_000, json!({"kind": "assistant_tool_calls_committed", "tool_calls": [
                {"call_id": "c5", "name": "search", "args": {"pattern": "TODO", "paths": ["src"]}},
            ]})),
        ];
        log(ID, work, &[]) + &lines.join("\n") + "\n"
    }

    #[test]
    fn a_steps_read_carries_tool_calls_and_reasoning_in_order_and_a_plain_read_does_not() {
        let home = tempfile::tempdir().unwrap();
        let work = home.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        let file = work.join("src").join("main.rs").to_string_lossy().into_owned();
        let work = work.to_string_lossy().into_owned();
        put(home.path(), ID, &tool_log(&work, &file));

        let plain = transcript(home.path(), &work, None, None, None, 50, false);
        let got: Vec<(&str, &str)> = plain.entries.iter().map(|e| (e.kind.as_str(), e.text.as_str())).collect();
        assert_eq!(got, [("prompt", "fix it"), ("answer", "done"), ("prompt", "again")]);

        let read = transcript(home.path(), &work, None, None, None, 50, true);
        assert_ne!(read.version, plain.version, "a steps read is versioned apart");
        let got: Vec<(&str, &str, &str)> =
            read.entries.iter().map(|e| (e.kind.as_str(), e.role.as_deref().unwrap_or_default(), e.text.as_str())).collect();
        let main = Path::new("src").join("main.rs").to_string_lossy().into_owned();
        assert_eq!(
            got,
            [
                ("prompt", "", "fix it"),
                ("thinking", "", "Looking at the file"),
                ("step", "read", main.as_str()),
                ("step", "bash", "Run the tests"),
                ("step", "edit", "src/lib.rs"),
                ("step", "tab_rename", "tab_rename"),
                ("answer", "", "done"),
                ("prompt", "", "again"),
                ("step", "grep", "TODO"),
            ]
        );
        let facts = |at: usize| read.entries[at].step.clone().unwrap_or_default();
        assert_eq!(facts(2).ms, Some(1500));
        assert_eq!(facts(3).command.as_deref(), Some("cargo test"));
        assert_eq!(facts(3).detail.as_deref(), Some("running 3 tests\ntest result: ok"));
        assert_eq!(facts(3).exit, None, "the record says no exit code");
        assert_eq!((facts(4).added, facts(4).removed), (Some(1), Some(2)));
        // The MCP call's arguments are never its subject or its detail.
        assert!(read.entries[5].step.is_none());
        // Only the turn going on has a call at work: the ended run's
        // unanswered call is not.
        let running: Vec<bool> = read.entries.iter().map(|e| e.running).collect();
        assert_eq!(running, [false, false, false, false, false, false, false, false, true]);
        assert!(read.entries.iter().all(|e| !e.error));
    }

    /// A branch's log as Muse 1.5.1 writes it after `/rewind` (trimmed): the
    /// kept conversation comes before the `metadata` record, and `own` after.
    fn branch_log(id: &str, root: &str, kept: &[(&str, &str)], prefix: &str, own: &[(&str, &str)]) -> String {
        let record = |sequence: usize, kind: &str, payload: Value| {
            serde_json::json!({"schema_version": 1, "stream": {"kind": "session", "id": id}, "sequence": sequence,
                "record_type": kind, "payload_type": kind, "payload": payload}).to_string()
        };
        let mut lines = vec![
            record(1, "session.fork.created", serde_json::json!({"fork_session_id": id, "source_session_id": ID, "fork": {"kind": "conversation_rewind"}})),
            record(2, "session.fork.model_prefix", serde_json::json!({"model_messages": [{"role": "user", "content": [{"kind": "text", "text": prefix}]}]})),
        ];
        for (n, (prompt, answer)) in kept.iter().enumerate() {
            let us = 1794425194166373_i64 + n as i64 * 1_000_000;
            lines.push(record(3 + n, "session.fork.turn", serde_json::json!({"turn_index": n, "turn": {"prompt": prompt, "answer": answer,
                "source": {"run_id": "r", "started_recorded_at": us, "answer_recorded_at": us + 500, "finished_recorded_at": us + 900}}})));
        }
        lines.join("\n") + "\n" + log(id, root, own).trim_start_matches("{}\n")
    }

    #[test]
    fn a_branch_shows_the_turns_it_kept_at_their_own_times_then_its_own() {
        let home = tempfile::tempdir().unwrap();
        let root = "/work/p";
        put(home.path(), ID, &log(ID, root, &[("one", "first"), ("two", "second"), ("three", "third")]));
        // A long conversation: the folder is past what other logs are read for it.
        put(home.path(), OTHER, &branch_log(OTHER, root, &[("one", "first")], &"x".repeat(HEAD_BYTES as usize + 10), &[("edited two", "again")]));
        let shape = |read: &AgentTranscript| read.entries.iter().map(|e| (e.kind.clone(), e.text.clone())).collect::<Vec<_>>();
        let expected = [("prompt", "one"), ("answer", "first"), ("prompt", "edited two"), ("answer", "again")].map(|(k, t)| (k.to_string(), t.to_string()));
        let own = Recorded { id: OTHER.to_string(), at: 0, noted: true };
        for steps in [false, true] {
            let branch = transcript(home.path(), root, None, Some(&own), None, 50, steps);
            assert_eq!(shape(&branch), expected);
            let source = chat(home.path(), root, ID, None, 50, steps);
            assert_eq!(branch.entries[..2].iter().map(|e| &e.at).collect::<Vec<_>>(), source.entries[..2].iter().map(|e| &e.at).collect::<Vec<_>>());
            assert_eq!(source.entries.len(), 6);
        }
        assert!(folder_chat(home.path(), root, OTHER));
    }

    #[test]
    fn a_prompt_esc_handed_back_is_no_turn() {
        let run = |event: Value| serde_json::json!({"stream": {"kind": "session", "id": ID}, "payload": {"kind": "run", "run_id": "s", "event": event}}).to_string();
        let raw = log(ID, "/work/p", &[("one", "first")])
            + &[
                run(serde_json::json!({"kind": "started", "prompt": "taken back"})),
                run(serde_json::json!({"kind": "terminal", "terminal": "cancelled", "reason": "cancelled during model step"})),
                run(serde_json::json!({"kind": "run_retracted", "reason": "no_output_interrupt_restore", "retracted_prompt_sequence": 1})),
                run(serde_json::json!({"kind": "started", "prompt": "two"})),
            ].join("\n");
        let texts = ["one", "first", "two"];
        assert_eq!(turns(&raw, ID).0.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(), texts);
        assert_eq!(chat_entries(&raw, ID).0.iter().map(|e| e.text.as_str()).collect::<Vec<_>>(), texts);
    }

    #[test]
    fn a_steps_read_counts_only_prompts_and_answers_toward_its_limit() {
        let home = tempfile::tempdir().unwrap();
        let work = home.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        let file = work.join("a.rs").to_string_lossy().into_owned();
        let work = work.to_string_lossy().into_owned();
        put(home.path(), ID, &tool_log(&work, &file));
        let read = transcript(home.path(), &work, None, None, None, 2, true);
        let got: Vec<(&str, &str)> = read.entries.iter().map(|e| (e.kind.as_str(), e.text.as_str())).collect();
        assert_eq!(got, [("answer", "done"), ("prompt", "again"), ("step", "TODO")]);
        assert!(read.truncated);
        assert_eq!(read.cut_prompt.as_deref().map(|p| p.text.as_str()), Some("fix it"));
        // The Resume menu's read of the same chat carries them too.
        assert_eq!(chat(home.path(), &work, ID, None, 50, true).entries.len(), 9);
        assert_eq!(chat(home.path(), &work, ID, None, 50, false).entries.len(), 3);
    }

    #[test]
    fn muse_tools_take_the_shared_names_and_only_their_subjects() {
        use serde_json::json;
        let none = Value::Null;
        let name = |raw: &str, args: &Value| muse_tool(raw, args);
        for (raw, shared) in [
            ("read_file", "read"),
            ("edit_file", "edit"),
            ("apply_patch", "edit"),
            ("write_file", "write"),
            ("search", "grep"),
            ("bash", "bash"),
            ("shell", "bash"),
            ("exec_command", "bash"),
            ("powershell", "bash"),
            ("web_fetch", "webfetch"),
            ("web_search", "websearch"),
            ("write_todos", "todowrite"),
            ("functions.read_file", "read"),
            ("mcp__srv__Tab_Rename", "tab_rename"),
            ("subagent_spawn", "subagent_spawn"),
        ] {
            assert_eq!(name(raw, &none).as_deref(), Some(shared), "{raw}");
        }
        assert_eq!(name("edit_file", &json!({"edits": []})).as_deref(), Some("multiedit"));
        assert_eq!(name("not a tool!", &none), None);

        let patch = json!({"patch": "*** Begin Patch\n*** Update File: src/a.rs\n@@\n-x\n+y\n+z\n*** End Patch"});
        assert_eq!(muse_subject("edit", &patch).as_deref(), Some("src/a.rs"));
        assert_eq!(asked_lines("edit", &patch), Some((2, Some(1))));
        let batch = json!({"path": "b.rs", "edits": [{"find": "a", "replace": "b\nc"}, {"find": "d\ne", "replace": ""}]});
        assert_eq!(asked_lines("multiedit", &batch), Some((2, Some(3))));
        assert_eq!(asked_lines("write", &json!({"path": "n.rs", "content": "1\n2\n3\n"})), Some((3, None)));
        assert_eq!(muse_subject("bash", &json!({"command": "\n  ls -la\nmore"})).as_deref(), Some("ls -la"));
        assert_eq!(muse_subject("webfetch", &json!({"url": "https://example.com/x", "prompt": "p"})).as_deref(), Some("https://example.com/x"));
        assert_eq!(muse_subject("websearch", &json!({"query": "rust serde"})).as_deref(), Some("rust serde"));
        assert_eq!(muse_subject("tab_rename", &json!({"label": "x"})), None);
        // Arguments written as a string that is no JSON object say nothing.
        assert_eq!(call_args(&json!({"args": "not json"})), Value::Null);
    }

    #[test]
    fn a_fresh_tab_reads_only_a_session_begun_since_its_launch() {
        let home = tempfile::tempdir().unwrap();
        let work = "/w";
        put(home.path(), ID, &log(ID, work, &[("old", "a")]));
        let launched = started_ms(ID).unwrap() + 1;
        assert!(transcript(home.path(), work, Some(launched), None, None, 50, false).entries.is_empty());
        put(home.path(), OTHER, &log(OTHER, work, &[("new", "b")]));
        let read = transcript(home.path(), work, Some(launched), None, None, 50, false);
        assert_eq!(read.entries[0].text, "new");
        // The Resume menu's pick is read until the tab begins another.
        let pick = Recorded { id: ID.into(), at: started_ms(OTHER).unwrap() + 1, noted: false };
        let picked = transcript(home.path(), work, Some(launched), Some(&pick), None, 50, false);
        assert_eq!(picked.entries[0].text, "old");
    }

    #[test]
    fn the_reader_reads_a_noted_tabs_record_whatever_began_since() {
        let home = tempfile::tempdir().unwrap();
        let work = "/w";
        put(home.path(), ID, &log(ID, work, &[("mine", "a")]));
        put(home.path(), OTHER, &log(OTHER, work, &[("a sibling's", "b")]));
        let mut own = Recorded { id: ID.into(), at: started_ms(ID).unwrap() + 1, noted: true };
        let read = transcript(home.path(), work, Some(started_ms(ID).unwrap()), Some(&own), None, 50, false);
        assert_eq!(read.entries[0].text, "mine");
        assert_eq!(recorded_among(&folder_sessions(home.path(), work), &own).as_deref(), Some(ID));
        // Before the hook, a session begun since the record was taken for the tab's.
        own.noted = false;
        let read = transcript(home.path(), work, Some(started_ms(ID).unwrap()), Some(&own), None, 50, false);
        assert_eq!(read.entries[0].text, "a sibling's");
        assert_eq!(recorded_among(&folder_sessions(home.path(), work), &own), None);
    }

    const UID: &str = "0b9f6a52-3c1d-4e8a-9f00-1a2b3c4d5e6f";
    const UID_B: &str = "11111111-2222-4333-8444-555555555555";

    fn opts(uid: &str, cwd: &str, args: &[&str]) -> PtyOptions {
        let mut o = PtyOptions {
            login: None,
            assistant: None,
            id: "t".to_string(),
            cmd: "muse".to_string(),
            args: args.iter().map(|a| a.to_string()).collect(),
            env: Default::default(),
            cwd: cwd.to_string(),
            cols: 80,
            rows: 24,
            local_only: false,
            sandbox: false,
            agent: true,
            project_id: None,
            remote_host_id: None,
            tmux_session: None,
            tmux_attach: None,
            host_bound_uid: None, user_started: false, host_runtime: None,
            local_model: false,
            local_runtime: None,
            schedule_target_id: None,
            host_session: false,
            api_key: None,
            mux_wrapped: false,
            mcp_mark: None,
        };
        o.env.insert(crate::app_env!("TAB_UID").to_string(), uid.to_string());
        o
    }

    /// A home whose folder `work` holds the tab's older session `ID` and a
    /// sibling's newer `OTHER`, both prompted; and an empty notes folder.
    fn scene() -> (tempfile::TempDir, String, std::path::PathBuf) {
        let home = tempfile::tempdir().unwrap();
        let work = home.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        let work = work.to_string_lossy().into_owned();
        put(home.path(), ID, &log(ID, &work, &[("mine", "a")]));
        put(home.path(), OTHER, &log(OTHER, &work, &[("a sibling's", "b")]));
        let notes = home.path().join("live");
        (home, work, notes)
    }

    fn mine() -> Option<(String, i64)> {
        Some((ID.to_string(), started_ms(ID).unwrap() + 1))
    }

    #[test]
    fn a_noted_tab_resumes_its_record_even_after_a_sibling_began_one() {
        let (home, work, notes) = scene();
        note_launch_in(&notes, UID).unwrap();
        let out = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, true, |_| mine(), || true);
        assert_eq!(out.args, ["resume", ID]);
        assert_eq!(out.env.get(TAB_AGENT_ENV).map(String::as_str), Some("muse"));
    }

    #[test]
    fn a_tab_from_before_the_hook_keeps_todays_rule_and_is_noted_from_now_on() {
        let (home, work, notes) = scene();
        // The sibling's session began after the record: today's rule gives up
        // on the record and keeps `resume --last`.
        let out = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, true, |_| mine(), || true);
        assert_eq!(out.args, ["resume", "--last"]);
        assert!(noted_in(&notes, UID));
        // Picked in the Resume menu after the sibling's began: resumed.
        let picked = || Some((ID.to_string(), started_ms(OTHER).unwrap() + 1));
        let out = resolve_in(opts(UID_B, &work, &["resume", "--last"]), home.path(), &notes, true, |_| picked(), || true);
        assert_eq!(out.args, ["resume", ID]);
    }

    #[test]
    fn a_noted_tab_that_never_took_a_prompt_starts_fresh_once_the_hook_has_proved_itself() {
        let (home, work, notes) = scene();
        note_launch_in(&notes, UID).unwrap();
        let out = resolve_in(opts(UID, &work, &["--model", "m", "resume", "--last"]), home.path(), &notes, true, |_| None, || true);
        assert_eq!(out.args, ["--model", "m"]);
        // Without the proof the hook may not run where the tab does: today's fallback.
        let out = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, true, |_| None, || false);
        assert_eq!(out.args, ["resume", "--last"]);
        // A record of another folder's session is no record of this folder's.
        let elsewhere = || Some(("01a1cc40-0000-7000-8000-000000000003".to_string(), 1));
        let out = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, true, |_| elsewhere(), || true);
        assert!(out.args.is_empty());
    }

    #[test]
    fn two_tabs_in_one_folder_resume_two_sessions() {
        let (home, work, notes) = scene();
        note_launch_in(&notes, UID).unwrap();
        note_launch_in(&notes, UID_B).unwrap();
        let record = |uid: &str| match uid {
            UID => mine(),
            _ => Some((OTHER.to_string(), started_ms(OTHER).unwrap() + 1)),
        };
        let a = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, true, record, || true);
        let b = resolve_in(opts(UID_B, &work, &["resume", "--last"]), home.path(), &notes, true, record, || true);
        assert_eq!((a.args, b.args), (vec!["resume".to_string(), ID.to_string()], vec!["resume".to_string(), OTHER.to_string()]));
    }

    #[test]
    fn resume_last_is_dropped_where_the_folder_has_no_prompted_session() {
        let home = tempfile::tempdir().unwrap();
        let work = home.path().join("work");
        std::fs::create_dir_all(&work).unwrap();
        let work = work.to_string_lossy().into_owned();
        let notes = home.path().join("live");
        let out = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, false, |_| None, || false);
        assert!(out.args.is_empty());
        // A session Muse opened without a prompt: `resume --last` would exit.
        put(home.path(), ID, &log(ID, &work, &[]));
        let out = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, false, |_| None, || false);
        assert!(out.args.is_empty());
        put(home.path(), OTHER, &log(OTHER, &work, &[("p", "a")]));
        let out = resolve_in(opts(UID, &work, &["resume", "--last"]), home.path(), &notes, false, |_| None, || false);
        assert_eq!(out.args, ["resume", "--last"]);
        // Not registered: nothing is noted.
        assert!(!noted_in(&notes, UID));
    }

    #[test]
    fn every_spawn_is_noted_and_names_its_agent_a_tab_without_a_key_only_the_latter() {
        let (home, work, notes) = scene();
        let fresh = resolve_in(opts(UID, &work, &[]), home.path(), &notes, true, |_| None, || true);
        assert!(fresh.args.is_empty());
        assert!(noted_in(&notes, UID));
        let mut keyless = opts(UID, &work, &["resume", "--last"]);
        keyless.env.insert(crate::app_env!("TAB_UID").to_string(), "../x".to_string());
        let out = resolve_in(keyless, home.path(), &notes, true, |_| mine(), || true);
        assert_eq!(out.args, ["resume", "--last"]);
        assert_eq!(out.env.get(TAB_AGENT_ENV).map(String::as_str), Some("muse"));
        assert!(!notes.join("../x.muse").exists());
    }

    #[test]
    fn the_hooks_proof_counts_only_as_a_plain_file() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!proven_in(dir.path()));
        std::fs::create_dir_all(dir.path().join(hook::PROOF)).unwrap();
        assert!(!proven_in(dir.path()));
        std::fs::remove_dir(dir.path().join(hook::PROOF)).unwrap();
        std::fs::write(dir.path().join(hook::PROOF), b"").unwrap();
        assert!(proven_in(dir.path()));
    }

    /// Writes the hook and registers it for an offline probe
    /// (`scripts/verify-cli/muse/resume.py`): `MUSE_PROBE_SCRIPT=<path the
    /// script goes to> MUSE_PROBE_LIVE=<record folder> MUSE_PROBE_HOME=<scratch
    /// home>`. Never point these at the app's own folders.
    #[cfg(unix)]
    #[test]
    #[ignore = "writes the hook for scripts/verify-cli/muse/resume.py"]
    fn writes_the_hook_for_a_probe() {
        use std::os::unix::fs::PermissionsExt;
        let script = std::path::PathBuf::from(std::env::var("MUSE_PROBE_SCRIPT").expect("MUSE_PROBE_SCRIPT"));
        let live = std::env::var("MUSE_PROBE_LIVE").expect("MUSE_PROBE_LIVE");
        let home = std::env::var("MUSE_PROBE_HOME").expect("MUSE_PROBE_HOME");
        std::fs::write(&script, hook::script_body(&live, "/proc")).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        let cmd = format!("\"{}\"", script.to_string_lossy());
        // The release under test decides the events, as the version store does.
        let version = std::env::var("MUSE_PROBE_VERSION").unwrap_or_else(|_| "1.4.15".into());
        assert!(hook::register_command_in(Path::new(&home), &cmd, &hook::events_for(&version)));
    }

    #[test]
    fn the_resume_menu_lists_the_folders_prompted_sessions_newest_first() {
        let home = tempfile::tempdir().unwrap();
        put(home.path(), ID, &log(ID, "/w", &[("first", "a"), ("second", "b")]));
        put(home.path(), OTHER, &log(OTHER, "/w", &[]));
        put(home.path(), "01a1cc30-0000-7000-8000-000000000002", &log("01a1cc30-0000-7000-8000-000000000002", "/other", &[("x", "y")]));
        let (chats, next) = folder_chats(home.path(), "/w", 0, 10, 100).unwrap();
        assert_eq!(chats.len(), 1, "the unprompted session and the other folder's are left out");
        assert_eq!((chats[0].id.as_str(), chats[0].title.as_str(), chats[0].last.as_deref()), (ID, "first", Some("second")));
        assert!(next.is_none());
        assert!(folder_chat(home.path(), "/w", ID));
        assert!(!folder_chat(home.path(), "/other", ID));
        assert_eq!(chat(home.path(), "/w", ID, None, 50, false).entries.len(), 4);
        assert!(!chat(home.path(), "/other", ID, None, 50, false).available);
    }

    #[test]
    fn resume_last_is_aimed_at_the_pick_or_dropped_where_nothing_is_left() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let launch = args(&["--model", "m", "resume", "--last"]);
        let at = resume_last_at(&launch).unwrap();
        assert_eq!(resumed_onto(&launch, at, Some(ID), || false), args(&["--model", "m", "resume", ID]));
        assert_eq!(resumed_onto(&launch, at, None, || true), launch);
        assert_eq!(resumed_onto(&launch, at, None, || false), args(&["--model", "m"]));
        // A prompt that merely says "resume" is not the subcommand.
        assert_eq!(resume_last_at(&args(&["resume"])), None);
    }

    /// A store a real Muse wrote: `MUSE_PROBE_HOME=<home> MUSE_PROBE_DIR=<the
    /// folder it ran in>` (scripts/verify-cli/README.md, Muse). Prints what the
    /// Reader (the chats' read, its steps and reasoning too) and the Resume
    /// menu would show; fails on an empty read.
    #[test]
    #[ignore = "needs a store a real Muse wrote"]
    fn reads_a_real_muse_store() {
        let home = std::env::var("MUSE_PROBE_HOME").expect("MUSE_PROBE_HOME");
        let dir = std::env::var("MUSE_PROBE_DIR").expect("MUSE_PROBE_DIR");
        let read = transcript(Path::new(&home), &dir, None, None, None, 200, true);
        for entry in &read.entries {
            let tool = entry.role.as_deref().unwrap_or_default();
            println!("{:>8} {tool:<10} {}  {:?}{}", entry.kind, entry.text, entry.step, if entry.running { " running" } else { "" });
        }
        assert!(read.entries.iter().any(|e| e.kind == "prompt") && read.entries.iter().any(|e| e.kind == "answer"), "{read:?}");
        let (chats, _) = folder_chats(Path::new(&home), &dir, 0, 30, 200).unwrap();
        println!("chats: {:?}", chats.iter().map(|c| (&c.id, &c.title)).collect::<Vec<_>>());
        assert!(!chats.is_empty());
    }

    #[test]
    fn a_uuid_v7_gives_its_start() {
        // 01a1cc13-6d1b… was minted 2026-11-11T19:26:27.611Z.
        assert_eq!(started_ms(ID), Some(1_794_425_187_611));
    }

    #[test]
    fn subagent_folders_and_odd_names_are_not_sessions() {
        let home = tempfile::tempdir().unwrap();
        put(home.path(), ID, &log(ID, "/w", &[("p", "a")]));
        let child = store(home.path()).join("2026").join("11").join("11").join(ID).join("subagent").join(OTHER);
        std::fs::create_dir_all(&child).unwrap();
        std::fs::write(child.join("session.jsonl"), log(OTHER, "/w", &[("child", "c")])).unwrap();
        std::fs::create_dir_all(store(home.path()).join("notes")).unwrap();
        let ids: Vec<String> = sessions(home.path()).into_iter().map(|s| s.id).collect();
        assert_eq!(ids, [ID]);
    }

    /// H4: the walk itself is bounded — sessions returned, entries read per
    /// folder and folders listed — and a normal store still comes back whole,
    /// newest first.
    #[test]
    fn the_store_walk_is_bounded_and_newest_first() {
        let home = tempfile::tempdir().unwrap();
        let id = |n: u32| format!("01a1cc{n:02x}-0000-7000-8000-000000000000");
        let at = |day: &str, n: u32| {
            let dir = store(home.path()).join("2026").join("11").join(day).join(id(n));
            std::fs::create_dir_all(&dir).unwrap();
        };
        at("10", 1);
        at("10", 2);
        at("11", 3);
        at("11", 4);
        let ids = |walk: Walk| sessions_within(home.path(), walk).into_iter().map(|s| s.id).collect::<Vec<_>>();
        let roomy = Walk { sessions: 100, entries: 100, listings: 100 };
        assert_eq!(ids(roomy), [id(4), id(3), id(2), id(1)]);
        assert_eq!(sessions(home.path()).len(), 4);
        assert_eq!(ids(Walk { sessions: 3, ..roomy }), [id(4), id(3), id(2)]);
        // Root, year, month and one day listed: the older day is never read.
        assert_eq!(ids(Walk { listings: 4, ..roomy }), [id(4), id(3)]);
        assert!(ids(Walk { listings: 0, ..roomy }).is_empty());
        // A flooded day is read only `entries` names deep, not whole.
        for n in 0..40 {
            std::fs::create_dir_all(store(home.path()).join("2026").join("11").join("12").join(format!("junk-{n}"))).unwrap();
        }
        let capped = ids(Walk { entries: 8, ..roomy });
        assert!(capped.len() <= 4 + 8, "{capped:?}");
        assert!(capped.ends_with(&[id(2), id(1)]), "{capped:?}");
        // Empty folders cost listings, not an unbounded walk.
        for y in 2000..2020 {
            std::fs::create_dir_all(store(home.path()).join(y.to_string()).join("01").join("01")).unwrap();
        }
        // Root, 2026, its month and three days: the twenty empty years after
        // them are never walked.
        assert_eq!(ids(Walk { listings: 6, ..roomy }), [id(4), id(3), id(2), id(1)]);
        assert_eq!(ids(roomy), [id(4), id(3), id(2), id(1)]);
    }
}
