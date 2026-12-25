//! Claude's background subagents: which are at work, replayed from their
//! launches, messages, task notifications and hand-backs.

use super::*;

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
