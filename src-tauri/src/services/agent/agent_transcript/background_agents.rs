//! Claude's background subagents: which are at work, replayed from their
//! launches, messages, task notifications and hand-backs.

use super::*;
use app_core::sync::LockExt;

/// Claude's background subagents (`Agent` calls whose result is only the
/// launch, `async_launched`), replayed in record order: launched, each is at
/// work until a task notification says it stopped. Notifications name the
/// call (`<tool-use-id>`) or only the agent (`<task-id>`, on a later stop —
/// or with the id of the `SendMessage` that resumed it); one that "may be
/// interim" stopped with background work of its own still running, and works
/// on until its hand-back message brings the final report. A `SendMessage` to
/// a stopped one resumes it, until its next notification. A notification is recorded more than once (queued,
/// delivered, absorbed): each counts once, where it is first read, so a copy
/// delivered after a resume does not end it again.
#[derive(Default)]
pub(super) struct BackgroundAgents {
    /// By spawn call: whether it is at work.
    pub(super) at_work: std::collections::HashMap<String, bool>,
    /// The spawn call of each agent id.
    calls: std::collections::HashMap<String, String>,
    seen: std::collections::HashSet<String>,
}

impl BackgroundAgents {
    pub(super) fn read(&mut self, value: &Value, line: &str) {
        if let Some((call, agent)) = claude_async_launched(value) {
            self.at_work.insert(call.clone(), true);
            if let Some(agent) = agent {
                self.calls.insert(agent, call);
            }
        }
        for agent in claude_messaged(value) {
            if let Some(at_work) = self.calls.get(&agent).and_then(|call| self.at_work.get_mut(call)) {
                *at_work = true;
            }
        }
        for note in claude_task_notes(line) {
            if !self.seen.insert(note.text.to_string()) || !note.ends || note.interim {
                continue;
            }
            // A resumed agent's notifications name the `SendMessage` call
            // that resumed it, not its spawn: those end it by its task id.
            let call = note
                .call
                .filter(|call| self.at_work.contains_key(call))
                .or_else(|| self.calls.get(note.task.as_deref()?).cloned());
            if let Some(at_work) = call.and_then(|call| self.at_work.get_mut(&call)) {
                *at_work = false;
            }
        }
        // Its final report, handed back as a message, ends an agent that only
        // stopped "interim" — no later notification comes for it.
        for (agent, text) in claude_handbacks(line) {
            if !self.seen.insert(text.to_string()) {
                continue;
            }
            if let Some(at_work) = self.calls.get(&agent).and_then(|call| self.at_work.get_mut(call)) {
                *at_work = false;
            }
        }
    }
}

/// How long ago a subagent sent off before the tail may last have written to
/// its own file and still be said to be at work. One that died with its CLI never
/// gets a notification, and would run on in the list for good.
const EARLIER_QUIET_MAX: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// What a record the replay reads has in it; every other line of a long
/// session's file is passed over unparsed.
const SPAWN_MARKS: [&str; 9] = [
    "\"name\":\"Agent\"",
    "\"name\":\"Task\"",
    "\"name\":\"Workflow\"",
    "\"name\":\"SendMessage\"",
    // The result of a spawn: of a background one its launch, else the report.
    "\"agentId\"",
    "\"isAsync\":true",
    "\"local_workflow\"",
    "<task-notification>",
    "[Subagent hand-back]",
];

/// A Claude session's spawns and its [`BackgroundAgents`], read from the
/// file's first byte to `read_to`.
#[derive(Default)]
struct SpawnLog {
    read_to: u64,
    agents: BackgroundAgents,
    /// Each spawn call's entry, in order.
    spawns: Vec<(String, TranscriptEntry)>,
    /// The foreground spawns that reported back, by call.
    returned: std::collections::HashSet<String>,
    runs: std::collections::HashMap<String, WorkflowRun>,
}

/// Each long session's log, so a read takes in only what was written since.
static SPAWN_LOGS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<PathBuf, SpawnLog>>> =
    std::sync::LazyLock::new(Default::default);

impl SpawnLog {
    /// Take in the whole lines of `file` from `read_to` up to `len`.
    fn read_on(&mut self, file: &mut std::fs::File, len: u64) -> Option<()> {
        use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
        file.seek(SeekFrom::Start(self.read_to)).ok()?;
        let mut reader = BufReader::with_capacity(256 * 1024, file.take(len.saturating_sub(self.read_to)));
        let mut line = Vec::new();
        loop {
            line.clear();
            let read = reader.read_until(b'\n', &mut line).ok()?;
            // A record still being written is read once it is whole.
            if read == 0 || line.last() != Some(&b'\n') {
                return Some(());
            }
            self.read_to += read as u64;
            if !agent_session::is_replay_record(&line) {
                self.read_line(&String::from_utf8_lossy(&line));
            }
        }
    }

    fn read_line(&mut self, line: &str) {
        if !SPAWN_MARKS.iter().any(|mark| line.contains(mark)) {
            return;
        }
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            return;
        };
        self.agents.read(&value, line);
        self.runs.extend(claude_workflow_launch(&value));
        self.returned.extend(claude_tool_results(&value));
        let text = |key: &str| value.get(key).and_then(Value::as_str).filter(|text| !text.is_empty()).map(str::to_string);
        for record in claude_records(&value, false) {
            let (call, entry) = match record {
                Record::Spawn { call, task, kind } => (call, agent_entry(&task, kind.as_deref(), text("timestamp"))),
                Record::Workflow { call, title } => {
                    (call, agent_entry(&title, Some("workflow"), text("timestamp")).map(|entry| TranscriptEntry { workflow: true, ..entry }))
                }
                _ => continue,
            };
            if let Some(entry) = entry {
                let cwd = if entry.workflow { None } else { text("cwd") };
                self.spawns.push((call, TranscriptEntry { cwd, ..entry }));
            }
        }
    }
}

/// The subagents that the Claude session at `path` sent off before `tail`, the
/// lines a read of it kept: their entries, in order. `folder` is the session's
/// `subagents/`, `spawned` what it says of them; one it has no conversation of
/// is left out. At work is a background one that nothing has ended, its own
/// file written to within [`EARLIER_QUIET_MAX`].
pub(super) fn claude_spawned_before(
    path: &Path,
    file: &mut std::fs::File,
    len: u64,
    tail: &[&str],
    folder: &Path,
    spawned: &std::collections::HashMap<String, ClaudeSpawn>,
) -> Vec<TranscriptEntry> {
    // Out of the map while it is read: a first read takes in the whole file.
    let known = SPAWN_LOGS.lock_ok().remove(path);
    let mut log = known.filter(|log| log.read_to <= len).unwrap_or_default();
    if log.read_on(file, len).is_none() {
        return Vec::new();
    }
    let in_tail = |call: &str| {
        let id = format!("\"id\":\"{call}\"");
        tail.iter().any(|line| line.contains(&id))
    };
    let mut before = Vec::new();
    for (call, entry) in &log.spawns {
        let mut entry = entry.clone();
        if let Some(run) = log.runs.get(call).filter(|_| entry.workflow) {
            name_workflow(&mut entry, run);
        } else if let Some(spawn) = spawned.get(call) {
            entry.subagent = Some(subagent_token(&spawn.id));
            entry.cwd = spawn.worktree.clone().or(entry.cwd);
        }
        let Some(token) = entry.subagent.as_deref().filter(|_| !in_tail(call)) else {
            continue;
        };
        let at_work = log.agents.at_work.get(call).copied();
        if at_work == Some(true) {
            let written = claude_conversation_file(folder, token).and_then(|file| std::fs::metadata(file).ok()?.modified().ok());
            // A stamp ahead of the clock is a fresh one.
            entry.running = written.is_some_and(|at| at.elapsed().map_or(true, |quiet| quiet < EARLIER_QUIET_MAX));
        }
        entry.background = at_work.is_some();
        entry.finished = at_work.map_or_else(|| log.returned.contains(call), |at_work| !at_work);
        before.push(entry);
    }
    let mut logs = SPAWN_LOGS.lock_ok();
    if logs.len() >= BACKGROUND_SEEN_MAX {
        logs.clear();
    }
    logs.insert(path.to_path_buf(), log);
    before
}

/// The subagent hand-backs in a raw Claude record — `<agent-message
/// from="<agent id>">` carrying `[Subagent hand-back]`, a subagent's final
/// report — queued or delivered: the agent id, and the whole message.
fn claude_handbacks(line: &str) -> Vec<(String, &str)> {
    line.split("<agent-message from=")
        .skip(1)
        .filter_map(|message| {
            let text = message.split("</agent-message>").next()?;
            if !text.contains("[Subagent hand-back]") {
                return None;
            }
            let id = text.trim_start_matches(['\\', '"']);
            let id = &id[..id.find(['\\', '"'])?];
            Some((id.to_string(), text))
        })
        .collect()
}

/// The spawn call a Claude `user` record says went to the background
/// (`toolUseResult.status` `async_launched`): its result is only the launch.
/// With the agent id its notifications and messages name it by.
fn claude_async_launched(value: &Value) -> Option<(String, Option<String>)> {
    let result = value.get("toolUseResult")?;
    if result.get("status").and_then(Value::as_str) != Some("async_launched") && result.get("isAsync").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let agent = result.get("agentId").and_then(Value::as_str).map(str::to_string);
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return None;
    };
    let result = blocks.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))?;
    Some((result.get("tool_use_id")?.as_str()?.to_string(), agent))
}

/// Whom a Claude `assistant` record's `SendMessage` calls write to (`to`).
fn claude_messaged(value: &Value) -> Vec<String> {
    if value.get("type").and_then(Value::as_str) != Some("assistant") {
        return Vec::new();
    }
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return Vec::new();
    };
    blocks
        .iter()
        .filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_use") && b.get("name").and_then(Value::as_str) == Some("SendMessage"))
        .filter_map(|b| b.get("input")?.get("to")?.as_str().map(str::to_string))
        .collect()
}

/// One `<task-notification>` in a raw Claude record: the call it names
/// (`<tool-use-id>`, absent on an agent's later stops), the task
/// (`<task-id>`), whether its status ends the task — every one but
/// `starting` (`completed`, `failed`, `killed`, `stopped`) — and whether its
/// note says the result "may be interim". `text` is the whole notification.
struct TaskNote<'a> {
    call: Option<String>,
    task: Option<String>,
    ends: bool,
    interim: bool,
    text: &'a str,
}

/// The `<task-notification>`s in a raw Claude record — queued, delivered as
/// a prompt, or absorbed mid-turn.
fn claude_task_notes(line: &str) -> Vec<TaskNote<'_>> {
    let tag = |text: &str, name: &str| -> Option<String> {
        let open = format!("<{name}>");
        let start = text.find(&open)? + open.len();
        let end = text[start..].find(&format!("</{name}>"))?;
        Some(text[start..start + end].to_string())
    };
    line.split("<task-notification>")
        .skip(1)
        .filter_map(|note| {
            let text = note.split("</task-notification>").next()?;
            let status = tag(text, "status")?;
            Some(TaskNote {
                call: tag(text, "tool-use-id").filter(|call| call.starts_with("toolu_")),
                task: tag(text, "task-id"),
                ends: status != "starting",
                interim: text.contains("may be interim"),
                text,
            })
        })
        .collect()
}

/// The background calls a raw Claude record says have ended: each
/// notification that names its call and ends it (`claude_task_notes`).
pub(super) fn claude_tasks_ended(line: &str) -> Vec<String> {
    claude_task_notes(line).into_iter().filter(|note| note.ends).filter_map(|note| note.call).collect()
}
