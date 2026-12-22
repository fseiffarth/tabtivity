//! A chat read's tool calls and reasoning, for the CLIs whose own records
//! carry them: Claude's `tool_use` / `tool_result` and `thinking` blocks,
//! Codex's `item_completed` items (commands, file changes, MCP calls, web
//! searches, image views, reasoning summaries). They become the same `step`
//! and `thinking` entries a local-model OpenCode read gives
//! (`opencode_store::step_entry`), so both chats draw every CLI's turn as one
//! work block (`mobile-web/src/terminal/workSteps.ts`).
//!
//! Tool names are put into OpenCode's lowercase vocabulary (`read`, `edit`,
//! `grep`, `bash`, `webfetch`, …): the chats' kinds and the phone's masking
//! (`mobile_control::host::mask_steps`) key on it. A tool outside it keeps
//! only its own name, never its arguments, but for the app's own tab tools
//! ([`app_subject`]): a message's words, a new tab name. Only a read that asks for them
//! (`steps`, the chats') carries any: the handoff, the next-prompt
//! suggestion and the helpers' reads stay prompts and answers.

use super::{clean_text, tool_name_ok, transcript_entry, StepFacts, TranscriptEntry, TranscriptKind};
use serde_json::Value;

/// The longest command line a step keeps.
pub(crate) const COMMAND_CHARS: usize = 400;
/// The longest subject (a path, a pattern, a query, a description).
pub(crate) const SUBJECT_CHARS: usize = 300;
/// The most lines and characters of a step's detail.
pub(crate) const DETAIL_LINES: usize = 12;
const DETAIL_CHARS: usize = 1500;
/// The newest calls a turn (prompt to prompt) keeps; the first kept says how
/// many it left out (`StepFacts::dropped`).
pub(crate) const MAX_STEPS_TURN: usize = 60;
/// All the detail text one read carries, newest first.
const MAX_DETAIL_BYTES: usize = 48 * 1024;

/// The tools whose subject is a file path (made project-relative, masked as
/// a path on the phone).
const PATH_TOOLS: &[&str] = &["read", "edit", "write", "multiedit", "ls"];

/// A Claude tool's shared name. `None` for the calls that are entries of
/// their own (a question, a plan, a subagent, a workflow) and for a name that
/// is no tool name.
fn claude_tool_name(name: &str) -> Option<String> {
    if !tool_name_ok(name) {
        return None;
    }
    let shared = match name {
        "AskUserQuestion" | "ExitPlanMode" | "Agent" | "Task" | "Workflow" => return None,
        "Read" => "read",
        "Edit" | "NotebookEdit" => "edit",
        "MultiEdit" => "multiedit",
        "Write" => "write",
        "Grep" => "grep",
        "Glob" => "glob",
        "LS" => "ls",
        "Bash" | "PowerShell" => "bash",
        "WebFetch" => "webfetch",
        "WebSearch" => "websearch",
        "TodoWrite" => "todowrite",
        other => return Some(short_tool(other)),
    };
    Some(shared.to_string())
}

/// An MCP tool by its own name (`mcp__server__tab_rename` → `tab_rename`),
/// any tool lowercased.
pub(crate) fn short_tool(name: &str) -> String {
    name.rsplit("__").next().unwrap_or(name).to_lowercase()
}

/// `raw` as one bounded line.
pub(crate) fn one_line(raw: &str, bound: usize) -> Option<String> {
    let text = clean_text(raw)?.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then(|| text.chars().take(bound).collect())
}

/// A command's first non-empty line, bounded.
pub(crate) fn first_line(raw: &str) -> Option<String> {
    raw.lines().map(str::trim).find(|line| !line.is_empty()).and_then(|line| one_line(line, COMMAND_CHARS))
}

/// A `step` entry for `tool` on `subject` (the tool's own name when it named
/// nothing).
pub(crate) fn step_entry(tool: &str, subject: Option<&str>, at: Option<String>) -> Option<TranscriptEntry> {
    let mut entry = transcript_entry("step", subject.filter(|s| !s.is_empty()).unwrap_or(tool), at)?;
    entry.role = Some(tool.to_string());
    Some(entry)
}

/// What one of the app's own tab tools did, for the chat overview's Actions:
/// the message `tabs_send` left, the name `tab_rename` gave, the line
/// `tab_set_activity` published.
fn app_subject(tool: &str, input: &Value) -> Option<String> {
    let key = match tool {
        "tabs_send" | "tab_set_activity" => "text",
        "tab_rename" => "label",
        _ => return None,
    };
    one_line(input.get(key)?.as_str()?, SUBJECT_CHARS)
}

/// The facts a call's arguments already give: a board post's recipient.
fn app_facts(tool: &str, input: &Value) -> StepFacts {
    let board = tool == "tabs_send" && input.get("to").and_then(Value::as_str) == Some("all");
    StepFacts { to: board.then(|| "all".to_string()), ..Default::default() }
}

/// What a Claude call works on, by its shared tool name.
fn claude_subject(tool: &str, input: &Value) -> Option<String> {
    let field = |key: &str| input.get(key).and_then(Value::as_str);
    let raw = match tool {
        "read" | "edit" | "multiedit" | "write" => field("file_path").or_else(|| field("notebook_path")),
        "grep" | "glob" => field("pattern"),
        "ls" => field("path"),
        "bash" => field("description").or_else(|| field("command").and_then(|c| c.lines().map(str::trim).find(|l| !l.is_empty()))),
        "webfetch" => field("url"),
        "websearch" => field("query"),
        _ => return app_subject(tool, input),
    }?;
    one_line(raw, SUBJECT_CHARS)
}

fn is_assistant(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("assistant")
        && value.get("isSidechain").and_then(Value::as_bool) != Some(true)
        && value.pointer("/message/model").and_then(Value::as_str) != Some("<synthetic>")
}

fn blocks_of<'a>(value: &'a Value, kind: &'a str) -> impl Iterator<Item = &'a Value> + 'a {
    value
        .pointer("/message/content")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(move |block| block.get("type").and_then(Value::as_str) == Some(kind))
}

/// The tool calls of a Claude `assistant` record, by call id, as steps.
pub(super) fn claude_calls(value: &Value, at: Option<&str>) -> Vec<(String, TranscriptEntry)> {
    if !is_assistant(value) {
        return Vec::new();
    }
    blocks_of(value, "tool_use")
        .filter_map(|block| {
            let call = block.get("id")?.as_str()?.to_string();
            let tool = claude_tool_name(block.get("name")?.as_str()?)?;
            let input = &block["input"];
            let mut entry = step_entry(&tool, claude_subject(&tool, input).as_deref(), at.map(str::to_string))?;
            let facts = if tool == "bash" {
                StepFacts { command: input.get("command").and_then(Value::as_str).and_then(first_line), ..Default::default() }
            } else {
                app_facts(&tool, input)
            };
            entry.step = Some(facts).filter(|facts| !facts.is_empty());
            Some((call, entry))
        })
        .collect()
}

/// Mark the answer the agent's turn ended with ([`TranscriptEntry::ended`]).
/// Claude says it on the answer's own record (`stop_reason`; its notices, a
/// hit limit among them, stop on `stop_sequence`), whose entries start at
/// `from`; Codex in a `task_complete` event after its last message.
pub(super) fn mark_ended(entries: &mut [TranscriptEntry], from: usize, value: &Value, kind: TranscriptKind) {
    let said = match kind {
        TranscriptKind::Claude if is_assistant(value) => {
            let stop = value.pointer("/message/stop_reason").and_then(Value::as_str);
            matches!(stop, Some("end_turn" | "stop_sequence")).then(|| &mut entries[from..])
        }
        TranscriptKind::Codex if value["type"] == "event_msg" && value["payload"]["type"] == "task_complete" => {
            let last = entries.len().saturating_sub(1);
            Some(&mut entries[last..])
        }
        _ => None,
    };
    for entry in said.into_iter().flatten().filter(|entry| entry.kind == "answer") {
        entry.ended = true;
    }
}

/// The reasoning of a Claude `assistant` record, where it is written out
/// (a redacted block has none).
pub(super) fn claude_thinking(value: &Value, at: Option<&str>) -> Vec<TranscriptEntry> {
    if !is_assistant(value) {
        return Vec::new();
    }
    blocks_of(value, "thinking")
        .filter_map(|block| block.get("thinking").and_then(Value::as_str))
        .filter_map(|text| transcript_entry("thinking", text, at.map(str::to_string)))
        .collect()
}

/// The `tool_result` blocks of a Claude `user` record, by call id.
pub(super) fn claude_results(value: &Value) -> Vec<(String, &Value)> {
    if value.get("type").and_then(Value::as_str) != Some("user") {
        return Vec::new();
    }
    blocks_of(value, "tool_result")
        .filter_map(|block| Some((block.get("tool_use_id")?.as_str()?.to_string(), block)))
        .collect()
}

/// A result's text: a string, or its text items joined.
fn result_text(block: &Value) -> String {
    match block.get("content") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter(|item| item.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|item| item.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// The added and removed lines of a Claude edit's `structuredPatch` hunks.
fn patch_counts(hunks: &[Value]) -> (u64, u64) {
    let lines = hunks.iter().filter_map(|hunk| hunk.get("lines").and_then(Value::as_array)).flatten().filter_map(Value::as_str);
    lines.fold((0, 0), |(added, removed), line| match line.as_bytes().first() {
        Some(b'+') => (added + 1, removed),
        Some(b'-') => (added, removed + 1),
        _ => (added, removed),
    })
}

/// What a Claude call came to, from its `tool_result` `block` in `record`.
pub(super) fn claude_result(entry: &mut TranscriptEntry, block: &Value, record: &Value) {
    let tool = entry.role.clone().unwrap_or_default();
    let error = block.get("is_error").and_then(Value::as_bool) == Some(true);
    let text = result_text(block);
    let result = record.get("toolUseResult").filter(|result| result.is_object());
    let mut facts = entry.step.take().unwrap_or_default();
    let started = entry.at.as_deref().and_then(epoch_ms);
    let ended = record.get("timestamp").and_then(Value::as_str).and_then(epoch_ms);
    if let (Some(started), Some(ended)) = (started, ended) {
        facts.ms = u64::try_from(ended - started).ok();
    }
    match tool.as_str() {
        "bash" => {
            // A non-zero exit is an error result that starts by saying so;
            // an interrupted call says no exit at all.
            facts.exit = if error {
                text.strip_prefix("Exit code ").and_then(|rest| rest.split_whitespace().next()).and_then(|code| code.parse().ok())
            } else if result.and_then(|r| r.get("interrupted")).and_then(Value::as_bool) == Some(true) {
                None
            } else {
                Some(0)
            };
            facts.detail = Some(tail_lines(&text, DETAIL_LINES));
        }
        "edit" | "multiedit" | "write" if !error => {
            let hunks = result.and_then(|r| r.get("structuredPatch")).and_then(Value::as_array).filter(|hunks| !hunks.is_empty());
            facts.created = result.and_then(|r| r.get("type")).and_then(Value::as_str) == Some("create");
            if let Some(hunks) = hunks {
                let (added, removed) = patch_counts(hunks);
                (facts.added, facts.removed) = (Some(added), Some(removed));
            } else if let Some(content) = result.filter(|r| r.get("type").and_then(Value::as_str) == Some("create")).and_then(|r| r.get("content")).and_then(Value::as_str) {
                (facts.added, facts.removed) = (Some(content.lines().count() as u64), Some(0));
            }
        }
        "grep" | "glob" if !error => {
            facts.matches = result.and_then(|r| r.get("numMatches").or_else(|| r.get("numFiles"))).and_then(Value::as_u64);
            facts.detail = Some(head_lines(&text, DETAIL_LINES));
        }
        "tabs_send" if !error => {
            // The reply names the tab a direct message went to.
            if let Some(to) = serde_json::from_str::<Value>(&text).ok().and_then(|reply| reply.get("to")?.as_str().and_then(|to| one_line(to, SUBJECT_CHARS))) {
                facts.to = Some(to);
            }
        }
        "todowrite" => {
            if let Some(todos) = result.and_then(|r| r.get("newTodos")).and_then(Value::as_array) {
                facts.total = Some(todos.len() as u64);
                facts.done = Some(todos.iter().filter(|todo| todo.get("status").and_then(Value::as_str) == Some("completed")).count() as u64);
            }
        }
        _ => {}
    }
    if error && tool != "bash" {
        facts.detail = Some(head_lines(&text, DETAIL_LINES));
    }
    facts.detail = facts.detail.filter(|detail| !detail.trim().is_empty());
    mark_full(&mut facts, block.get("tool_use_id").and_then(Value::as_str), &text);
    entry.error = error;
    entry.running = false;
    entry.step = Some(facts).filter(|facts| !facts.is_empty());
}

/// The steps (or reasoning) one Codex `item_completed` event stands for.
pub(super) fn codex_item(value: &Value) -> Vec<TranscriptEntry> {
    let payload = &value["payload"];
    if value["type"] != "event_msg" || payload["type"] != "item_completed" {
        return Vec::new();
    }
    let item = &payload["item"];
    let started = payload["started_at_ms"].as_i64();
    let at = started
        .and_then(chrono::DateTime::from_timestamp_millis)
        .map(|time| time.to_rfc3339())
        .or_else(|| value.get("timestamp").and_then(Value::as_str).map(str::to_string));
    let ms = started.zip(payload["completed_at_ms"].as_i64()).and_then(|(start, end)| u64::try_from(end - start).ok());
    let failed = item["status"] == "failed";
    let with = |mut entry: TranscriptEntry, mut facts: StepFacts| {
        facts.ms = ms;
        entry.error = failed;
        facts.detail = facts.detail.filter(|detail| !detail.trim().is_empty());
        entry.step = Some(facts).filter(|facts| !facts.is_empty());
        entry
    };
    match item["type"].as_str() {
        Some("CommandExecution") => {
            let parsed: Vec<&str> = item["parsed_cmd"].as_array().into_iter().flatten().filter_map(|cmd| cmd["cmd"].as_str()).collect();
            let command = if parsed.is_empty() {
                item["command"].as_array().and_then(|argv| argv.last()).and_then(Value::as_str).or_else(|| item["command"].as_str()).unwrap_or_default().to_string()
            } else {
                parsed.join("; ")
            };
            let command = first_line(&command);
            let output = item["aggregated_output"].as_str().unwrap_or_default();
            let mut facts = StepFacts {
                exit: item["exit_code"].as_i64(),
                command: command.clone(),
                detail: Some(tail_lines(output, DETAIL_LINES)).filter(|detail| !detail.trim().is_empty()),
                ..Default::default()
            };
            mark_full(&mut facts, item["id"].as_str(), output);
            let Some(mut entry) = step_entry("bash", command.as_deref(), at) else { return Vec::new() };
            if facts.exit.is_some_and(|code| code != 0) {
                entry.error = true;
            }
            let failed_exit = entry.error;
            let mut entry = with(entry, facts);
            entry.error |= failed_exit;
            vec![entry]
        }
        Some("FileChange") => {
            let Some(changes) = item["changes"].as_object() else { return Vec::new() };
            changes
                .iter()
                .filter_map(|(path, change)| {
                    let (tool, added, removed) = match change["type"].as_str() {
                        Some("add") => ("write", change["content"].as_str().map_or(0, |c| c.lines().count() as u64), 0),
                        Some("delete") => ("edit", 0, change["content"].as_str().map_or(0, |c| c.lines().count() as u64)),
                        _ => {
                            let diff = change["unified_diff"].as_str().unwrap_or_default();
                            let (added, removed) = diff.lines().fold((0, 0), |(a, r), line| {
                                if line.starts_with("+++") || line.starts_with("---") {
                                    (a, r)
                                } else if line.starts_with('+') {
                                    (a + 1, r)
                                } else if line.starts_with('-') {
                                    (a, r + 1)
                                } else {
                                    (a, r)
                                }
                            });
                            ("edit", added, removed)
                        }
                    };
                    let entry = step_entry(tool, one_line(path, SUBJECT_CHARS).as_deref(), at.clone())?;
                    let facts = if failed {
                        StepFacts { detail: item["stderr"].as_str().map(|e| head_lines(e, DETAIL_LINES)), ..Default::default() }
                    } else {
                        StepFacts { added: Some(added), removed: Some(removed), created: change["type"] == "add", ..Default::default() }
                    };
                    Some(with(entry, facts))
                })
                .collect()
        }
        Some("McpToolCall") => {
            let Some(tool) = item["tool"].as_str().filter(|name| tool_name_ok(name)).map(short_tool) else { return Vec::new() };
            let args = &item["arguments"];
            step_entry(&tool, app_subject(&tool, args).as_deref(), at).map(|entry| with(entry, app_facts(&tool, args))).into_iter().collect()
        }
        Some("Extension") if item["kind"] == "web.search" => {
            step_entry("websearch", item["query"].as_str().and_then(|q| one_line(q, SUBJECT_CHARS)).as_deref(), at)
                .map(|entry| with(entry, StepFacts::default()))
                .into_iter()
                .collect()
        }
        Some("WebSearch") => step_entry("websearch", item["query"].as_str().and_then(|q| one_line(q, SUBJECT_CHARS)).as_deref(), at)
            .map(|entry| with(entry, StepFacts::default()))
            .into_iter()
            .collect(),
        Some("ImageView") => {
            let path = item["path"].as_str().map(file_url_path);
            step_entry("read", path.as_deref().and_then(|p| one_line(p, SUBJECT_CHARS)).as_deref(), at)
                .map(|entry| with(entry, StepFacts::default()))
                .into_iter()
                .collect()
        }
        Some("Reasoning") => {
            let summary: Vec<&str> = item["summary_text"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
            transcript_entry("thinking", &summary.join("\n\n"), at).into_iter().collect()
        }
        _ => Vec::new(),
    }
}

/// `file:///C:/a/b` → `C:/a/b`, `file:///home/a` → `/home/a`; anything else
/// as it is.
pub(crate) fn file_url_path(raw: &str) -> String {
    let Some(rest) = raw.strip_prefix("file://") else { return raw.to_string() };
    let bytes = rest.as_bytes();
    let drive = bytes.len() >= 3 && bytes[0] == b'/' && bytes[1].is_ascii_alphabetic() && bytes[2] == b':';
    let path = if drive { &rest[1..] } else { rest };
    path.replace("%20", " ")
}

/// A step's file path below `cwd`, made relative to it, as the chats link and
/// the phone masks a project path.
pub(crate) fn relativize(entries: &mut [TranscriptEntry], cwd: Option<&str>) {
    let Some(cwd) = cwd.filter(|cwd| !cwd.is_empty()).map(std::path::Path::new) else { return };
    for entry in entries.iter_mut().filter(|entry| entry.kind == "step") {
        if !entry.role.as_deref().is_some_and(|tool| PATH_TOOLS.contains(&tool)) {
            continue;
        }
        if let Ok(rel) = std::path::Path::new(&entry.text).strip_prefix(cwd) {
            let rel = rel.to_string_lossy().into_owned();
            if !rel.is_empty() {
                entry.text = rel;
            }
        }
    }
}

/// Each turn (prompt to prompt) keeps its newest [`MAX_STEPS_TURN`] calls,
/// the first kept counting the rest (`dropped`); details past
/// [`MAX_DETAIL_BYTES`], counted from the newest, are left out.
pub(crate) fn bound_steps(entries: &mut Vec<TranscriptEntry>) {
    let mut keep = vec![true; entries.len()];
    let mut start = 0;
    while start < entries.len() {
        let end = entries[start + 1..].iter().position(|entry| entry.kind == "prompt").map_or(entries.len(), |at| start + 1 + at);
        let steps: Vec<usize> = (start..end).filter(|&at| entries[at].kind == "step").collect();
        if steps.len() > MAX_STEPS_TURN {
            let drop = steps.len() - MAX_STEPS_TURN;
            for &at in &steps[..drop] {
                keep[at] = false;
            }
            let first = steps[drop];
            let facts = entries[first].step.get_or_insert_with(StepFacts::default);
            facts.dropped = Some(facts.dropped.unwrap_or(0) + drop as u64);
        }
        start = end;
    }
    let mut kept = keep.into_iter();
    entries.retain(|_| kept.next().unwrap_or(true));
    let mut budget = MAX_DETAIL_BYTES;
    for entry in entries.iter_mut().rev() {
        let Some(facts) = entry.step.as_mut() else { continue };
        let Some(len) = facts.detail.as_ref().map(String::len) else { continue };
        if len > budget {
            facts.detail = None;
            // The whole output is still one click away.
            facts.full = facts.call.clone();
            budget = 0;
        } else {
            budget -= len;
        }
    }
}

/// Where a read keeps its newest `limit` prompts and answers: the index of
/// the first entry kept (0: all of them). Steps and reasoning ride along,
/// uncounted.
pub(crate) fn conversation_cut(entries: &[TranscriptEntry], limit: usize) -> usize {
    let counted = |entry: &TranscriptEntry| !matches!(entry.kind.as_str(), "step" | "thinking");
    let mut seen = 0;
    entries
        .iter()
        .rposition(|entry| {
            seen += usize::from(counted(entry));
            seen == limit && counted(entry)
        })
        .filter(|_| entries.iter().filter(|entry| counted(entry)).count() > limit)
        .unwrap_or(0)
}

/// The facts of one step, left out when it says nothing.
pub(crate) fn with_facts(entry: &mut TranscriptEntry, mut facts: StepFacts) {
    facts.detail = facts.detail.filter(|detail| !detail.trim().is_empty());
    entry.step = Some(facts).filter(|facts| !facts.is_empty());
}

pub(crate) fn epoch_ms(stamp: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(stamp).ok().map(|time| time.timestamp_millis())
}

/// `text` without terminal escapes and control characters but the line
/// break and the tab.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            match chars.next() {
                // CSI: up to its final byte.
                Some('[') => {
                    for next in chars.by_ref() {
                        if ('@'..='~').contains(&next) {
                            break;
                        }
                    }
                }
                // OSC: up to BEL or ST.
                Some(']') => {
                    while let Some(next) = chars.next() {
                        if next == '\u{7}' || (next == '\u{1b}' && chars.peek() == Some(&'\\')) {
                            if next == '\u{1b}' {
                                chars.next();
                            }
                            break;
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        if c == '\r' {
            continue;
        }
        if !c.is_control() || c == '\n' || c == '\t' {
            out.push(c);
        }
    }
    out
}

/// Note the call id `call` on a step whose detail came from `text`, and as
/// [`StepFacts::full`] when that detail is not all of `text`. A step with no
/// detail keeps none: there is nothing more to show.
fn mark_full(facts: &mut StepFacts, call: Option<&str>, text: &str) {
    let Some(call) = call.filter(|call| call_id_ok(call)) else { return };
    let Some(detail) = facts.detail.as_deref() else { return };
    let count = |text: &str| text.trim().chars().count();
    if count(&plain(text)) > count(detail) {
        facts.full = Some(call.to_string());
    }
    facts.call = Some(call.to_string());
}

/// A CLI's call id as the chats pass it back: short, letters, digits, `_`
/// and `-` (Claude's `toolu_…`, Codex's `call_…`).
pub(crate) fn call_id_ok(call: &str) -> bool {
    (1..=128).contains(&call.len()) && call.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// The longest output [`step_output`] answers, from the end.
pub(crate) const FULL_OUTPUT_CHARS: usize = 512 * 1024;

/// How much of a transcript's end [`step_output`] reads. The chat on screen is
/// built from the last 6 MiB, so a call asked about lies near the end; this is
/// ten times that, for a long session that has grown on since, and bounds the
/// time a file made huge on purpose costs (the agent writes it, gap 186).
const OUTPUT_SCAN_BYTES: u64 = 64 * 1024 * 1024;
/// The longest record read; a longer line is skipped without being held. A
/// genuine result can be several MiB of JSON.
const MAX_RECORD_BYTES: usize = 16 * 1024 * 1024;

/// What one call gave back, whole ([`step_output`]).
#[derive(Debug, Clone, Default, serde::Serialize, PartialEq, Eq)]
pub struct StepOutput {
    pub text: String,
    /// It ran past [`FULL_OUTPUT_CHARS`]: `text` is its end.
    pub cut: bool,
}

/// The whole output of the call `call` in the transcript at `path`: a
/// Claude `tool_result`'s text or a Codex command's `aggregated_output`,
/// without terminal escapes, its last [`FULL_OUTPUT_CHARS`] at most. `None`
/// when the file holds no such call. Reads the last [`OUTPUT_SCAN_BYTES`] line
/// by line, never through a link or from a FIFO, and parses only the lines that
/// name the id.
pub fn step_output(path: &std::path::Path, kind: super::TranscriptKind, call: &str) -> Option<StepOutput> {
    use std::io::{BufRead, Read, Seek, SeekFrom};
    if !call_id_ok(call) {
        return None;
    }
    let mut file = crate::services::home_io::open_regular(path)?;
    let len = file.metadata().ok()?.len();
    let start = len.saturating_sub(OUTPUT_SCAN_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut reader = std::io::BufReader::new(file.take(len - start));
    // Past the start, the first line is only the end of one.
    if start > 0 {
        reader.skip_until(b'\n').ok()?;
    }
    let mut found = None;
    let mut line = Vec::new();
    loop {
        line.clear();
        match Read::by_ref(&mut reader).take(MAX_RECORD_BYTES as u64 + 1).read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        if line.len() > MAX_RECORD_BYTES && !line.ends_with(b"\n") {
            if reader.skip_until(b'\n').is_err() {
                break;
            }
            continue;
        }
        let Ok(line) = std::str::from_utf8(&line) else { continue };
        if !line.contains(call) {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let text = match kind {
            super::TranscriptKind::Claude => claude_results(&value).into_iter().find(|(id, _)| id == call).map(|(_, block)| result_text(block)),
            super::TranscriptKind::Codex => {
                let item = &value["payload"]["item"];
                (value["type"] == "event_msg" && value["payload"]["type"] == "item_completed" && item["id"].as_str() == Some(call))
                    .then(|| item["aggregated_output"].as_str().or_else(|| item["stderr"].as_str()).unwrap_or_default().to_string())
            }
            _ => None,
        };
        // The last record of the call wins (a resumed session may repeat it).
        if text.is_some() {
            found = text;
        }
    }
    let text = plain(&found?);
    let text = text.trim_end();
    let skip = text.chars().count().saturating_sub(FULL_OUTPUT_CHARS);
    Some(StepOutput { text: text.chars().skip(skip).collect(), cut: skip > 0 })
}

/// The first `lines` lines of `text`, within [`DETAIL_CHARS`].
pub(crate) fn head_lines(text: &str, lines: usize) -> String {
    let plain = plain(text);
    plain.lines().take(lines).collect::<Vec<_>>().join("\n").chars().take(DETAIL_CHARS).collect()
}

/// The last `lines` lines of `text`, within [`DETAIL_CHARS`] from the end.
pub(crate) fn tail_lines(text: &str, lines: usize) -> String {
    let plain = plain(text);
    let all: Vec<&str> = plain.trim_end().lines().collect();
    let tail = all[all.len().saturating_sub(lines)..].join("\n");
    let skip = tail.chars().count().saturating_sub(DETAIL_CHARS);
    tail.chars().skip(skip).collect()
}

/// A Copilot tool's shared name (`view` → `read`, `create` → `write`, …).
/// `None` for a subagent (`task`, its own entry) and a name that is no tool
/// name.
fn copilot_tool_name(name: &str) -> Option<String> {
    if !tool_name_ok(name) {
        return None;
    }
    let shared = match name {
        "task" => return None,
        "view" | "read" => "read",
        "create" | "write" => "write",
        "edit" | "str_replace" | "str_replace_editor" | "apply_patch" => "edit",
        "bash" | "powershell" | "shell" => "bash",
        "grep" | "rg" => "grep",
        "glob" => "glob",
        "web_fetch" | "fetch" => "webfetch",
        "web_search" => "websearch",
        other => return Some(short_tool(other)),
    };
    Some(shared.to_string())
}

/// The session's own (not a subagent's) Copilot `tool.execution_start` as a
/// step, by call id. Copilot 1.0.10x: `data.{toolCallId, toolName,
/// arguments}` (`scripts/copilot-events-probe.py`).
pub(super) fn copilot_call(value: &Value, at: Option<&str>) -> Option<(String, TranscriptEntry)> {
    if value.get("type").and_then(Value::as_str) != Some("tool.execution_start") || value.pointer("/data/parentToolCallId").is_some_and(|id| !id.is_null()) {
        return None;
    }
    let data = value.get("data")?;
    let call = data.get("toolCallId")?.as_str()?.to_string();
    let tool = copilot_tool_name(data.get("toolName")?.as_str()?)?;
    let args = &data["arguments"];
    let field = |key: &str| args.get(key).and_then(Value::as_str);
    let subject = match tool.as_str() {
        "read" | "write" | "edit" => field("path").or_else(|| field("file_path")),
        "bash" => field("description").or_else(|| field("command").and_then(|c| c.lines().map(str::trim).find(|l| !l.is_empty()))),
        "grep" | "glob" => field("pattern"),
        "webfetch" => field("url"),
        "websearch" => field("query"),
        _ => None,
    }
    .and_then(|raw| one_line(raw, SUBJECT_CHARS));
    let mut entry = step_entry(&tool, subject.as_deref(), at.map(str::to_string))?;
    if tool == "bash" {
        with_facts(&mut entry, StepFacts { command: field("command").and_then(first_line), ..Default::default() });
    }
    Some((call, entry))
}

/// The call a Copilot `tool.execution_complete` finishes, and the record.
pub(super) fn copilot_finished(value: &Value) -> Option<String> {
    (value.get("type").and_then(Value::as_str) == Some("tool.execution_complete")).then(|| value.pointer("/data/toolCallId")?.as_str().map(str::to_string)).flatten()
}

/// What a Copilot call came to: `success`, `result.content` (the output a
/// shell gave, a failure's words) and, for an edit, `result.detailedContent`
/// (a git-style diff, one section per file) counted.
pub(super) fn copilot_result(entry: &mut TranscriptEntry, value: &Value) {
    let data = &value["data"];
    let tool = entry.role.clone().unwrap_or_default();
    let error = data.get("success").and_then(Value::as_bool) == Some(false);
    let content = data.pointer("/result/content").and_then(Value::as_str).unwrap_or_default();
    let mut facts = entry.step.take().unwrap_or_default();
    let started = entry.at.as_deref().and_then(epoch_ms);
    let ended = value.get("timestamp").and_then(Value::as_str).and_then(epoch_ms);
    if let (Some(started), Some(ended)) = (started, ended) {
        facts.ms = u64::try_from(ended - started).ok();
    }
    if tool == "bash" {
        facts.detail = Some(tail_lines(content, DETAIL_LINES));
    } else if error {
        facts.detail = Some(head_lines(content, DETAIL_LINES));
    } else if matches!(tool.as_str(), "edit" | "write") {
        if let Some(diff) = data.pointer("/result/detailedContent").and_then(Value::as_str) {
            let (added, removed) = diff.lines().fold((0, 0), |(a, r), line| {
                if line.starts_with("+++") || line.starts_with("---") {
                    (a, r)
                } else if line.starts_with('+') {
                    (a + 1, r)
                } else if line.starts_with('-') {
                    (a, r + 1)
                } else {
                    (a, r)
                }
            });
            (facts.added, facts.removed) = (Some(added), Some(removed));
        }
    }
    entry.error = error;
    entry.running = false;
    with_facts(entry, facts);
}

#[cfg(test)]
mod tests;
