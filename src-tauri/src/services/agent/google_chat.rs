//! Gemini and Antigravity's stored conversations. Like OpenCode, these CLIs
//! choose their session ids: read the newest main conversation in the tab's
//! folder, created since launch for a fresh tab. Never read the user's home.
//!
//! Gemini writes JSON (newer versions JSONL with patches/rewinds) under
//! `.gemini/tmp/<project>/chats`. Antigravity (1.3.3–1.5.10) writes SQLite
//! trajectories: `steps.step_payload` is a CortexStep protobuf, not plain
//! text. Its embedded descriptor defines user_input (19).user_response (2),
//! planner_response (20).response (1), and metadata (5).created_at (1). Only
//! these fields are decoded; config and context never become chat. The model
//! is the newest `gen_metadata` row's request (3).28 ([`agy_model`]), the tab
//! tag's fallback when the footer shows none.
//!
//! A read with `steps` (the chats') also carries the tool calls and written-out
//! reasoning as `step` and `thinking` entries (`agent_transcript::steps`):
//! Gemini's `toolCalls` and `thoughts` ([`gemini_step`]), Antigravity's
//! planner thinking, its calls and their steps' results ([`agy_steps`]).
//!
//! Antigravity's tab record (`live_sessions/<uid>`) is written by Tabtivity's
//! `PreInvocation` hook (`antigravity_session`) at each model call of the
//! tab's own conversation, and by the Reader's Resume menu. A tab whose launch
//! note says the hook was registered treats the record as its conversation
//! (relaunched with `--conversation <id>`, read by the Reader); one launched
//! since the hook runs that recorded nothing starts fresh. A tab from before
//! the hook reads the Resume menu's pick until it begins another conversation,
//! else the folder's newest. See [`tab_choice`].

use std::io::Read;
use std::path::Path;

use rusqlite::Connection;
use crate::services::agent_sqlite::{Limits, open_read};
use serde_json::Value;

use crate::services::agent_chats::FolderChat;
use crate::services::agent_transcript::steps::{
    DETAIL_LINES, SUBJECT_CHARS, file_url_path, first_line, head_lines, one_line, short_tool, step_entry, tail_lines, with_facts,
};
use crate::services::agent_transcript::{
    AgentTranscript, StepFacts, TranscriptEntry, TranscriptUsage, prompt_cut_off, steps, tool_name_ok, transcript_entry,
};
use crate::services::home_io::{HomeDir, HomeFile};
use crate::terminal::PtyOptions;

const MAX_FILES: usize = 512;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_STEP_BYTES: usize = 6 * 1024 * 1024;

/// The tab's conversation: the folder's newest main one (begun since `since`
/// when given). Antigravity's `own` is the one the Resume menu took the tab
/// onto and when ([`recorded_conversation`]), read until it begins another.
/// `steps`: the chats' read, with tool calls and reasoning (`agent_transcript::steps`).
#[allow(clippy::too_many_arguments)]
pub fn transcript(cmd: &str, home: &Path, directory: &str, since: Option<i64>, own: Option<(&str, i64)>, version: Option<&str>, limit: usize, steps: bool) -> AgentTranscript {
    let read = if cmd == "gemini" {
        gemini(home, directory, since, version, limit, steps)
    } else {
        antigravity(home, directory, since, own, version, limit, steps)
    };
    read.unwrap_or_else(|| AgentTranscript::unavailable("no_transcript"))
}

fn bounded_read(file: &HomeFile, cap: u64) -> Option<String> {
    let file = file.open_read()?;
    if file.metadata().ok()?.len() > cap { return None; }
    let mut text = String::new();
    file.take(cap + 1).read_to_string(&mut text).ok()?;
    (text.len() as u64 <= cap).then_some(text)
}

fn epoch(text: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(text).ok().map(|time| time.timestamp_millis())
}

fn key(text: &str) -> String {
    crate::digest::sha256_hex(text.as_bytes())
}

fn stamp(file: &HomeFile) -> Option<String> {
    let meta = file.open_read()?.metadata().ok()?;
    let modified = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}:{modified}", meta.len()))
}

fn empty(version: String, previous: Option<&str>) -> AgentTranscript {
    AgentTranscript { available: true, unchanged: previous == Some(version.as_str()), version: Some(version), ..Default::default() }
}

fn finish(mut read: AgentTranscript, limit: usize) -> AgentTranscript {
    if read.entries.len() > limit {
        let drop = read.entries.len() - limit;
        read.truncated = true;
        read.cut_prompt = prompt_cut_off(&read.entries, drop);
        read.entries.drain(..drop);
    }
    read
}

/// [`finish`] for a read with steps: `limit` counts prompts and answers only,
/// tool calls and reasoning ride along, bounded; paths below `cwd` relative.
fn finish_steps(mut read: AgentTranscript, limit: usize, cwd: Option<&str>) -> AgentTranscript {
    let drop = steps::conversation_cut(&read.entries, limit);
    if drop > 0 {
        read.truncated = true;
        read.cut_prompt = prompt_cut_off(&read.entries, drop);
        read.entries.drain(..drop);
    }
    steps::bound_steps(&mut read.entries);
    steps::relativize(&mut read.entries, cwd);
    read
}

/// A version that tells a read with steps from one without.
fn steps_version(version: String, steps: bool) -> String {
    if steps { format!("{version}:steps") } else { version }
}

fn gemini(home: &Path, directory: &str, since: Option<i64>, version: Option<&str>, limit: usize, steps: bool) -> Option<AgentTranscript> {
    let root = HomeDir::open_existing(home, ".gemini")?;
    let tmp = root.open_subdir("tmp")?;
    let mut directories = vec![directory.to_string()];
    if let Ok(real) = std::fs::canonicalize(directory) {
        let real = real.to_string_lossy().into_owned();
        if !directories.contains(&real) { directories.push(real); }
    }
    let hashes: Vec<String> = directories.iter().map(|dir| crate::digest::sha256_hex(dir.as_bytes())).collect();
    let mut identifiers = hashes.clone();
    // Recent Gemini releases map project paths to short slugs in this registry.
    if let Some(registry) = root.file("projects.json").and_then(|file| bounded_read(&file, 1024 * 1024))
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok()) {
        for dir in &directories {
            if let Some(slug) = registry.get("projects").and_then(|projects| projects.get(dir)).and_then(Value::as_str) {
                identifiers.push(slug.to_string());
            }
        }
    }
    let mut candidates = Vec::new();
    for identifier in identifiers {
        let Some(chats) = tmp.open_subdir(&identifier).and_then(|dir| dir.open_subdir("chats")) else { continue; };
        for name in chats.names().into_iter().rev().take(MAX_FILES) {
            if !name.ends_with(".json") && !name.ends_with(".jsonl") { continue; }
            let Some(file) = chats.file(&name) else { continue; };
            let Some(meta) = file.open_read().and_then(|file| file.metadata().ok()) else { continue; };
            if meta.len() <= MAX_BYTES { candidates.push((meta.modified().ok(), file, name.ends_with(".jsonl"), format!("{identifier}:{name}"))); }
        }
    }
    candidates.sort_by_key(|candidate| std::cmp::Reverse(candidate.0));
    let mut budget = MAX_BYTES;
    for (_, file, jsonl, name) in candidates.into_iter().take(MAX_FILES) {
        let current = steps_version(format!("gemini:{}:{}:{since:?}:{limit}", key(&format!("{directory}:{name}")), stamp(&file)?), steps);
        if version == Some(current.as_str()) { return Some(empty(current, version)); }
        let len = file.open_read()?.metadata().ok()?.len();
        budget = budget.checked_sub(len)?;
        let Some(raw) = bounded_read(&file, len) else { continue; };
        let Some(record) = gemini_record(&raw, jsonl) else { continue; };
        if !record.get("projectHash").and_then(Value::as_str).is_some_and(|hash| hashes.iter().any(|known| known == hash))
            || record.get("kind").and_then(Value::as_str) == Some("subagent") { continue; }
        if since.is_some_and(|since| record.get("startTime").and_then(Value::as_str).and_then(epoch).is_none_or(|start| start < since)) { continue; }
        record.get("sessionId")?.as_str()?;
        let mut read = empty(current, version);
        if read.unchanged { return Some(read); }
        // With `steps`: the calls with no result yet, and where the newest turn began.
        let mut open = Vec::new();
        let mut turn_start = 0;
        for message in record.get("messages")?.as_array()? {
            let role = match message.get("type").and_then(Value::as_str) {
                Some("user") => "prompt",
                // An `error` record is Gemini's own notice (a quota limit, a
                // refused request); `info` and `warning` are chrome.
                Some("gemini" | "error") => "answer",
                _ => continue,
            };
            let content = message.get("displayContent").filter(|value| !value.is_null()).or_else(|| message.get("content"));
            let text = content.map(part_text).unwrap_or_default();
            let at = message.get("timestamp").and_then(Value::as_str).map(str::to_string);
            let with_steps = steps && message.get("type").and_then(Value::as_str) == Some("gemini");
            if with_steps {
                read.entries.extend(gemini_thoughts(message, at.as_deref()));
            }
            if role == "prompt" {
                turn_start = read.entries.len();
            }
            read.entries.extend(transcript_entry(role, &text, at.clone()));
            if role == "answer" {
                if let Some(model) = message.get("model").and_then(Value::as_str) { read.model = Some(model.to_string()); }
            }
            if with_steps {
                for call in message.get("toolCalls").and_then(Value::as_array).into_iter().flatten() {
                    let Some((entry, done)) = gemini_step(call, at.as_deref()) else { continue };
                    if !done {
                        open.push(read.entries.len());
                    }
                    read.entries.push(entry);
                }
            }
        }
        if !steps {
            return Some(finish(read, limit));
        }
        // A call with no result is at work in the turn going on; one an
        // earlier turn never got a result for (the CLI was killed) is not.
        for at in open {
            read.entries[at].running = at >= turn_start;
        }
        return Some(finish_steps(read, limit, Some(directory)));
    }
    Some(empty(format!("gemini:new:{}:{since:?}:{limit}", key(directory)), version))
}

fn part_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts.iter().map(part_text).collect::<Vec<_>>().join(""),
        Value::Object(part) if part.get("thought") != Some(&Value::Bool(true)) => part.get("text").and_then(Value::as_str).unwrap_or("").to_string(),
        _ => String::new(),
    }
}

/// A Gemini message's `thoughts` (`{subject, description, timestamp}`, the
/// reasoning summaries Gemini writes out) as `thinking` entries.
fn gemini_thoughts(message: &Value, at: Option<&str>) -> Vec<TranscriptEntry> {
    let thoughts = message.get("thoughts").and_then(Value::as_array).into_iter().flatten();
    thoughts
        .filter_map(|thought| {
            let field = |key: &str| thought.get(key).and_then(Value::as_str).map(str::trim).unwrap_or("");
            let (subject, description) = (field("subject"), field("description"));
            let text = match (subject.is_empty(), description.is_empty()) {
                (false, false) => format!("{subject}\n\n{description}"),
                (false, true) => subject.to_string(),
                _ => description.to_string(),
            };
            let at = thought.get("timestamp").and_then(Value::as_str).or(at).map(str::to_string);
            transcript_entry("thinking", &text, at)
        })
        .collect()
}

/// A Gemini tool's shared name (`agent_transcript::steps`), by the names
/// gemini-cli declares (`tools/definitions/base-declarations.ts`).
fn gemini_tool_name(name: &str) -> String {
    let shared = match name {
        "read_file" => "read",
        "write_file" => "write",
        "replace" => "edit",
        "list_directory" => "ls",
        "grep_search" => "grep",
        "glob" => "glob",
        "run_shell_command" => "bash",
        "web_fetch" => "webfetch",
        "google_web_search" => "websearch",
        "write_todos" => "todowrite",
        other => return short_tool(other),
    };
    shared.to_string()
}

/// What a Gemini call works on, by its shared tool name.
fn gemini_subject(tool: &str, args: &Value) -> Option<String> {
    let field = |key: &str| args.get(key).and_then(Value::as_str);
    let raw = match tool {
        "read" | "edit" | "write" => field("file_path").map(file_url_path),
        "ls" => field("dir_path").map(str::to_string),
        "grep" | "glob" => field("pattern").map(str::to_string),
        "bash" => field("description").or_else(|| field("command").and_then(|c| c.lines().map(str::trim).find(|l| !l.is_empty()))).map(str::to_string),
        // The fetch tool takes a prompt with the address in it.
        "webfetch" => field("prompt").and_then(|p| p.split_whitespace().find(|w| w.starts_with("https://") || w.starts_with("http://"))).map(str::to_string),
        "websearch" => field("query").map(str::to_string),
        _ => None,
    }?;
    one_line(&raw, SUBJECT_CHARS)
}

/// A call's `result` (its `functionResponse` parts): the output and the
/// error it gave back.
fn gemini_response(result: Option<&Value>) -> (Option<&str>, Option<&str>) {
    let parts: Vec<&Value> = match result {
        Some(Value::Array(parts)) => parts.iter().collect(),
        Some(part @ Value::Object(_)) => vec![part],
        Some(Value::String(text)) => return (Some(text.as_str()), None),
        _ => Vec::new(),
    };
    let response = parts.into_iter().find_map(|part| part.pointer("/functionResponse/response"));
    let text = |key: &str| response.and_then(|r| r.get(key)).and_then(Value::as_str);
    (text("output"), text("error"))
}

/// The lines a Gemini shell result ends in after its output.
const SHELL_TRAILERS: &[&str] = &["Exit Code: ", "Signal: ", "Background PIDs: ", "Process Group PGID: ", "Error: "];

/// A Gemini shell result (`Output: …`, then `Error:`, `Exit Code:`,
/// `Signal:` … lines, `tools/shell.ts`): the output, and the exit code where
/// it says one. A non-zero exit is written out; a finished `Output:` result
/// with no exit line, error or signal ran to 0.
fn gemini_shell(text: &str, finished: bool) -> (String, Option<i64>) {
    let lines: Vec<&str> = text.trim_end().lines().collect();
    let mut cut = lines.len();
    let (mut exit, mut failed) = (None, false);
    while cut > 0 {
        let line = lines[cut - 1];
        let Some(trailer) = SHELL_TRAILERS.iter().find(|prefix| line.starts_with(**prefix)) else { break };
        match *trailer {
            "Exit Code: " => exit = line[trailer.len()..].trim().parse().ok(),
            "Signal: " | "Error: " => failed = true,
            _ => {}
        }
        cut -= 1;
    }
    let body = lines[..cut].join("\n");
    let output = body.strip_prefix("Output: ");
    if exit.is_none() && finished && output.is_some() && !failed {
        exit = Some(0);
    }
    let output = output.unwrap_or(body.as_str());
    (if output.trim() == "(empty)" { String::new() } else { output.to_string() }, exit)
}

/// One Gemini `toolCalls` record as a step, and whether it has its result
/// (`status` `success`, `error` or `cancelled`; `scheduled`, `validating`,
/// `awaiting_approval` and `executing` have none yet).
fn gemini_step(call: &Value, at: Option<&str>) -> Option<(TranscriptEntry, bool)> {
    let name = call.get("name")?.as_str().filter(|name| tool_name_ok(name))?;
    let tool = gemini_tool_name(name);
    let args = call.get("args").unwrap_or(&Value::Null);
    let at = call.get("timestamp").and_then(Value::as_str).or(at).map(str::to_string);
    let mut entry = step_entry(&tool, gemini_subject(&tool, args).as_deref(), at)?;
    let status = call.get("status").and_then(Value::as_str).unwrap_or_default();
    let done = matches!(status, "success" | "error" | "cancelled");
    let error = status == "error";
    let (output, failure) = gemini_response(call.get("result"));
    let display = call.get("resultDisplay");
    let mut facts = StepFacts::default();
    if tool == "bash" {
        facts.command = args.get("command").and_then(Value::as_str).and_then(first_line);
    }
    if tool == "todowrite" {
        if let Some(todos) = args.get("todos").and_then(Value::as_array) {
            facts.total = Some(todos.len() as u64);
            facts.done = Some(todos.iter().filter(|todo| todo.get("status").and_then(Value::as_str) == Some("completed")).count() as u64);
        }
    }
    if done {
        match tool.as_str() {
            "bash" => {
                let (text, exit) = gemini_shell(output.or(failure).unwrap_or_default(), status == "success");
                facts.exit = exit;
                facts.detail = Some(tail_lines(&text, DETAIL_LINES));
                entry.error = error || exit.is_some_and(|code| code != 0);
            }
            "edit" | "write" if !error => {
                // The written diff's lines, the model's and the user's own
                // changes to it in the confirmation.
                let stat = display.and_then(|d| d.get("diffStat")).filter(|stat| stat.is_object());
                let lines = |key: &str| stat.and_then(|s| s.get(key)).and_then(Value::as_u64);
                facts.created = display.and_then(|d| d.get("isNewFile")).and_then(Value::as_bool) == Some(true);
                if let (Some(added), Some(removed)) = (lines("model_added_lines"), lines("model_removed_lines")) {
                    facts.added = Some(added + lines("user_added_lines").unwrap_or(0));
                    facts.removed = Some(removed + lines("user_removed_lines").unwrap_or(0));
                } else if facts.created {
                    if let Some(content) = display.and_then(|d| d.get("newContent")).and_then(Value::as_str) {
                        (facts.added, facts.removed) = (Some(content.lines().count() as u64), Some(0));
                    }
                }
            }
            "grep" | "glob" if !error => {
                facts.matches = display.and_then(|d| d.get("matches")).and_then(Value::as_array).map(|matches| matches.len() as u64);
                facts.detail = output.map(|text| head_lines(text, DETAIL_LINES));
            }
            _ => {}
        }
        if error && tool != "bash" {
            let text = failure.or(output).or_else(|| display.and_then(Value::as_str));
            facts.detail = text.map(|text| head_lines(text, DETAIL_LINES));
        }
        entry.error |= error;
    }
    with_facts(&mut entry, facts);
    Some((entry, done))
}

fn gemini_record(raw: &str, jsonl: bool) -> Option<Value> {
    if !jsonl { return serde_json::from_str(raw).ok(); }
    let mut record = serde_json::Map::new();
    let mut messages = replay::Messages::default();
    for line in raw.lines().filter(|line| !line.trim().is_empty()) {
        // A partial last append is retried on the next read; earlier damage
        // must not manufacture a different conversation.
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            if raw.ends_with(line) { break; }
            return None;
        };
        if let Some(rewind) = value.get("$rewindTo").and_then(Value::as_str) {
            messages.rewind(rewind);
        } else if let Some(patch) = value.get("$patch") {
            let updates = std::iter::once(patch).chain(patch.get("updates").and_then(Value::as_array).into_iter().flatten());
            for update in updates {
                let Some(id) = update.get("id").and_then(Value::as_str) else { continue };
                if let Some(content) = update.get("content") { messages.set_content(id, content); }
                // A call's result patched in by id (`MessagePatch.toolCalls`).
                if let Some(calls) = update.get("toolCalls").and_then(Value::as_array) { messages.set_results(id, calls); }
            }
            if let Some(ids) = patch.get("removeIds").and_then(Value::as_array) { messages.remove(ids); }
            if let Some(ids) = patch.get("orderIds").and_then(Value::as_array) { messages.order(ids); }
        } else if value.get("sessionId").is_some() || value.get("$set").is_some() {
            let metadata = value.get("$set").unwrap_or(&value).as_object()?;
            for (key, value) in metadata {
                if key == "messages" { messages.replace_all(value.as_array()?); }
                else { record.insert(key.clone(), value.clone()); }
            }
        } else if value.get("id").and_then(Value::as_str).is_some() {
            messages.record(value);
        }
    }
    record.insert("messages".into(), Value::Array(messages.into_vec()));
    Some(Value::Object(record))
}

fn database(file: &HomeFile) -> Option<Connection> {
    let limits = Limits { deadline: std::time::Duration::from_millis(500), max_len: MAX_STEP_BYTES as i32, busy: std::time::Duration::from_millis(100) };
    open_read(file, limits, &["steps", "conversation_summaries", "gen_metadata"])
}

/// The longest model id taken from a conversation's store.
const MAX_MODEL_ID: usize = 80;

/// The model id of the conversation's newest model call
/// (`gemini-3.8-flash-high`, model and effort in one): field 28 of field 3 of
/// the newest `gen_metadata` row, the request Antigravity sent (read off the
/// user's 1.5.9 conversations and the 1.5.9–1.5.11 verify runs' stores,
/// 2026-11-18; `scripts/verify-cli/antigravity/store.py` prints it). The row carries the whole request,
/// about a megabyte, so only the newest is read; one over the step limit is
/// not read at all. Only a bounded id of the characters model ids use is
/// taken — anything else in that field is not a model.
fn agy_model(conn: &Connection) -> Option<String> {
    let data: Vec<u8> = conn.query_row("SELECT data FROM gen_metadata ORDER BY idx DESC LIMIT 1", [], |row| row.get(0)).ok()?;
    let id = std::str::from_utf8(proto_bytes(proto_bytes(&data, 3)?, 28)?).ok()?;
    let valid = !id.is_empty() && id.len() <= MAX_MODEL_ID
        && id.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'.' | b'-' | b'_'));
    valid.then(|| id.to_string())
}

/// The model the Antigravity tab `uid` last called, from its own conversation
/// — the one its hook recorded, and only for a tab launched since the hook
/// (its launch note), where that record is authoritative ([`tab_choice`]).
/// `None` for any other tab: a folder's newest conversation may be a
/// sibling tab's, and its model is not this tab's.
pub fn antigravity_tab_model(home: &Path, project_id: Option<&str>, uid: &str) -> Option<String> {
    crate::services::antigravity_session::read_launch(uid)?;
    let (id, _) = recorded_conversation(project_id, uid)?;
    agy_conversation_model(home, &id)
}

fn agy_conversation_model(home: &Path, id: &str) -> Option<String> {
    let store = agy_store(home)?;
    let (_, conn) = agy_conversation(&store, id)?;
    agy_model(&conn)
}

/// Antigravity's store in an agent home: the conversations' summaries and the
/// folder of their own databases.
struct AgyStore {
    summaries: Connection,
    conversations: HomeDir,
}

fn agy_store(home: &Path) -> Option<AgyStore> {
    // SQLite's NOFOLLOW refuses a link at *any* component of the path, the
    // home's own prefix included (a symlinked /home or temp dir), and the home
    // is Tabtivity's (`home_io` opens its root by name for the same reason):
    // resolved once here, so only a link inside the home is refused.
    #[cfg(unix)]
    let home = &std::fs::canonicalize(home).ok()?;
    let root = HomeDir::open_existing(home, ".gemini/antigravity-cli")?;
    Some(AgyStore { summaries: database(&root.file("conversation_summaries.db")?)?, conversations: root.open_subdir("conversations")? })
}

/// The main conversations Antigravity ran in `directory`, newest first.
fn agy_folder(store: &AgyStore, directory: &str) -> Option<Vec<String>> {
    let canonical = std::fs::canonicalize(directory).ok().map(crate::paths::without_verbatim_prefix);
    let mut query = store.summaries.prepare("SELECT conversation_id, workspace_uris FROM conversation_summaries WHERE parent_conversation_id = '' ORDER BY last_modified_time DESC LIMIT 512").ok()?;
    let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).ok()?;
    let mut ids = Vec::new();
    for row in rows {
        let (id, workspaces) = row.ok()?;
        if !crate::services::agent_session::is_uuid_shaped(&id) { continue; }
        let workspaces: Vec<String> = serde_json::from_str(&workspaces).ok()?;
        if workspaces.iter().any(|uri| url::Url::parse(uri).ok().and_then(|uri| uri.to_file_path().ok())
            .is_some_and(|path| path == Path::new(directory) || canonical.as_deref() == Some(path.as_path()))) {
            ids.push(id);
        }
    }
    Some(ids)
}

/// A conversation's database, `None` when it has none (a summary row of a
/// conversation never begun).
fn agy_conversation(store: &AgyStore, id: &str) -> Option<(HomeFile, Connection)> {
    agy_conversation_in(&store.conversations, id)
}

fn agy_conversation_in(conversations: &HomeDir, id: &str) -> Option<(HomeFile, Connection)> {
    let file = conversations.file(&format!("{id}.db"))?;
    let conn = database(&file)?;
    Some((file, conn))
}

/// When the conversation's first prompt went (epoch ms).
fn agy_started(conn: &Connection) -> Option<i64> {
    let first: Vec<u8> = conn.query_row("SELECT step_payload FROM steps WHERE step_type = 14 ORDER BY idx LIMIT 1", [], |row| row.get(0)).ok()?;
    step_time(&first)
}

/// Which of the folder's conversations (`ids`, newest first) the tab reads:
/// the newest one begun since `since` — and since the moment of its `own`
/// record, the conversation the Resume menu last took it onto — else that
/// one. `None`: a tab before its first prompt.
fn agy_tab_conversation(store: &AgyStore, ids: &[String], since: Option<i64>, own: Option<(&str, i64)>) -> Option<String> {
    let own = own.filter(|(id, _)| ids.iter().any(|known| known == id));
    let since = match own {
        Some((_, at)) => Some(since.map_or(at, |since| since.max(at))),
        None => since,
    };
    ids.iter()
        .find(|id| {
            let Some((_, conn)) = agy_conversation(store, id) else { return false };
            since.is_none_or(|since| agy_started(&conn).is_some_and(|start| start >= since))
        })
        .cloned()
        .or_else(|| own.map(|(id, _)| id.to_string()))
}

fn antigravity(home: &Path, directory: &str, since: Option<i64>, own: Option<(&str, i64)>, version: Option<&str>, limit: usize, steps: bool) -> Option<AgentTranscript> {
    let store = agy_store(home)?;
    let ids = agy_folder(&store, directory)?;
    agy_by_folder(&store, &ids, directory, since, own, version, limit, steps)
}

/// The tab's conversation by the folder ([`agy_tab_conversation`]), read.
#[allow(clippy::too_many_arguments)]
fn agy_by_folder(store: &AgyStore, ids: &[String], directory: &str, since: Option<i64>, own: Option<(&str, i64)>, version: Option<&str>, limit: usize, steps: bool) -> Option<AgentTranscript> {
    match agy_tab_conversation(store, ids, since, own) {
        Some(id) => agy_read(store, &id, &format!("{since:?}:{own:?}"), version, limit, steps, Some(directory)),
        None => Some(empty(format!("agy:new:{}:{since:?}:{limit}", key(directory)), version)),
    }
}

/// The Antigravity tab `uid`'s conversation for the Reader, by
/// [`tab_choice`]: its hook's record when that is authoritative, nothing yet
/// for a tab that began fresh, else the folder's (the Resume menu's pick while
/// the tab began none since, or the newest begun since `since`).
#[allow(clippy::too_many_arguments)]
pub fn antigravity_tab(home: &Path, directory: &str, project_id: Option<&str>, uid: &str, since: Option<i64>, version: Option<&str>, limit: usize, steps: bool) -> AgentTranscript {
    antigravity_tab_by(home, directory, since, version, limit, steps, |store, ids| tab_choice_for(store, ids, project_id, uid), |id| {
        crate::services::antigravity_line::recorded_line(project_id, uid, id)
    })
}

/// [`antigravity_tab`] with the tab's [`TabChoice`] made by `choose` and the
/// status-line record (`antigravity_line`) of the conversation `id` read by
/// `line`: its figures ride on the tab's own conversation's read, and its text
/// is part of the version, so a figure that moved alone is a change.
#[allow(clippy::too_many_arguments)]
fn antigravity_tab_by(
    home: &Path,
    directory: &str,
    since: Option<i64>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
    choose: impl FnOnce(&AgyStore, &[String]) -> TabChoice,
    line: impl FnOnce(&str) -> Option<(crate::services::antigravity_line::Line, String)>,
) -> AgentTranscript {
    let read = agy_store(home).and_then(|store| {
        let ids = agy_folder(&store, directory)?;
        match choose(&store, &ids) {
            TabChoice::Own(id) => {
                let line = line(&id);
                let went_by = line.as_ref().map_or_else(|| "own".to_string(), |(_, text)| format!("own:{}", key(text)));
                let mut read = agy_read(&store, &id, &went_by, version, limit, steps, Some(directory))?;
                if !read.unchanged {
                    if let Some((line, _)) = line {
                        read.usage = line.context_left.map(|left| TranscriptUsage { context_left: Some(left), ..Default::default() });
                        read.effort = line.effort;
                    }
                }
                Some(read)
            }
            TabChoice::Fresh => Some(empty(format!("agy:new:{}:fresh:{limit}", key(directory)), version)),
            TabChoice::Picked(id, at) => agy_by_folder(&store, &ids, directory, since, Some((&id, at)), version, limit, steps),
            TabChoice::Unknown => agy_by_folder(&store, &ids, directory, since, None, version, limit, steps),
        }
    });
    read.unwrap_or_else(|| AgentTranscript::unavailable("no_transcript"))
}

/// The folder's main conversation `id` is: itself, or for a subagent's (its
/// summary names a parent) the one it was started from.
fn agy_main(store: &AgyStore, ids: &[String], id: &str) -> Option<String> {
    let mut id = id.to_string();
    for _ in 0..8 {
        if ids.contains(&id) {
            return Some(id);
        }
        let parent: String = store.summaries
            .query_row("SELECT parent_conversation_id FROM conversation_summaries WHERE conversation_id = ?1", [&id], |row| row.get(0))
            .ok()?;
        if !crate::services::agent_session::is_uuid_shaped(&parent) {
            return None;
        }
        id = parent;
    }
    None
}

/// What an Antigravity tab's conversation is, from its launch note, its
/// record and the hook's proof (`antigravity_session`).
#[derive(Debug, Clone, PartialEq, Eq)]
enum TabChoice {
    /// The record, written by the tab's hook (or the Resume menu) since the
    /// hook was registered: the tab's own conversation, whatever began since.
    Own(String),
    /// The Resume menu's pick from before the hook, and when: the tab's while
    /// it began no other since ([`agy_tab_conversation`]).
    Picked(String, i64),
    /// Launched since the hook runs in its scope, and nothing recorded: the
    /// tab never took a prompt, so no conversation is its own.
    Fresh,
    /// No telling: the folder's newest.
    Unknown,
}

/// The resolve table (`docs/context/agent_sessions.md`, Antigravity): `noted`,
/// a launch note from an earlier spawn; `proven`, the hook's proof in the
/// scope; `record`, the tab's record and when it was written; `main_of`, the
/// folder's main conversation a recorded id is, if any.
fn tab_choice(noted: bool, proven: impl FnOnce() -> bool, record: Option<(String, i64)>, main_of: impl Fn(&str) -> Option<String>) -> TabChoice {
    match record.and_then(|(id, at)| main_of(&id).map(|main| (main, at))) {
        Some((id, _)) if noted => TabChoice::Own(id),
        Some((id, at)) => TabChoice::Picked(id, at),
        None if noted && proven() => TabChoice::Fresh,
        None => TabChoice::Unknown,
    }
}

fn tab_choice_for(store: &AgyStore, ids: &[String], project_id: Option<&str>, uid: &str) -> TabChoice {
    tab_choice_in(store, ids, &crate::services::agent_session::live_sessions_dir(), project_id, uid)
}

/// [`tab_choice_for`] with the launch notes in `notes`.
fn tab_choice_in(store: &AgyStore, ids: &[String], notes: &Path, project_id: Option<&str>, uid: &str) -> TabChoice {
    if !crate::services::agent_session::is_uuid_shaped(uid) {
        return TabChoice::Unknown;
    }
    let noted = crate::services::antigravity_session::read_launch_in(notes, uid).is_some();
    tab_choice(
        noted,
        || crate::services::antigravity_session::hook_proven(project_id),
        recorded_conversation(project_id, uid),
        |id| agy_main(store, ids, id),
    )
}

/// The conversation `id`'s prompts and answers; `went_by` is what else the
/// read went by, part of its version.
fn agy_read(store: &AgyStore, id: &str, went_by: &str, version: Option<&str>, limit: usize, steps: bool, cwd: Option<&str>) -> Option<AgentTranscript> {
    agy_read_in(&store.conversations, id, went_by, version, limit, steps, cwd)
}

/// [`agy_read`] over a folder of conversation databases; with `steps` the
/// tool calls and reasoning too ([`agy_steps`]), paths below `cwd` relative.
fn agy_read_in(conversations: &HomeDir, id: &str, went_by: &str, version: Option<&str>, limit: usize, steps: bool, cwd: Option<&str>) -> Option<AgentTranscript> {
    let (file, conn) = agy_conversation_in(conversations, id)?;
    let mut current = format!("agy:{id}:{}:{}:{limit}", stamp(&file)?, key(went_by));
    // SQLite can keep new turns only in the WAL until a checkpoint.
    if let Some(wal) = conversations.file(&format!("{id}.db-wal")).and_then(|file| stamp(&file)) {
        current.push_str(&format!(":{wal}"));
    }
    let mut read = empty(steps_version(current, steps), version);
    if read.unchanged { return Some(read); }
    if steps {
        agy_steps(&conn, &mut read)?;
        read.model = agy_model(&conn);
        return Some(finish_steps(read, limit, cwd));
    }
    let mut query = conn.prepare("SELECT step_type, step_payload FROM steps WHERE step_type IN (14, 15) AND status = 3 ORDER BY idx DESC LIMIT ?1").ok()?;
    let rows = query.query_map([4001], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))).ok()?;
    let mut budget = MAX_BYTES as usize;
    for (index, row) in rows.enumerate() {
        let (kind, payload) = row.ok()?;
        if index == 4000 || payload.len() > budget { read.truncated = true; break; }
        budget -= payload.len();
        let role = if kind == 14 { "prompt" } else { "answer" };
        read.entries.extend(transcript_entry(role, step_text(kind, &payload).unwrap_or(""), step_time(&payload).map(crate::services::prompt_blame::epoch_ms_to_iso)));
    }
    read.entries.reverse();
    read.model = agy_model(&conn);
    Some(finish(read, limit))
}

/// CortexStepStatus: done, error, and the states a step has not ended in
/// yet (unspecified, pending, running, generating, waiting, queued).
const AGY_DONE: i64 = 3;
const AGY_ERROR: i64 = 7;
const AGY_UNFINISHED: &[i64] = &[0, 1, 2, 8, 9, 11];

/// Every step of the conversation, in order, as prompts, answers, reasoning
/// and tool calls. Fields, from the CortexStep descriptor the binary embeds
/// (1.5.31) and checked against 1.5.30 stores:
/// - planner_response (20): thinking (3), thinking_redacted (5), tool_calls
///   (7, ChatToolCall: id 1, name 2, arguments_json 3);
/// - any tool step: metadata (5).tool_call (4), the same call by id, with
///   created_at (1), started_at (32), completed_at (8); error (31,
///   CortexErrorDetails: user_error_message 1, short_error 2, is_benign 4);
/// - a generic tool step (140).result (2): result (1), step_render_info (3)
///   with title_parts (9).file_diff (4).diff_stats (2) {additions 1,
///   deletions 2} and content_blocks (10).terminal (3) {exit_code 3, output 4}.
///
/// The row's `status` is the step's CortexStepStatus. Rows over the step
/// limit are left out, not read.
fn agy_steps(conn: &Connection, read: &mut AgentTranscript) -> Option<()> {
    let mut query = conn
        .prepare("SELECT step_type, status, CASE WHEN length(step_payload) <= ?2 THEN step_payload END FROM steps ORDER BY idx DESC LIMIT ?1")
        .ok()?;
    let rows = query
        .query_map(rusqlite::params![4001, MAX_STEP_BYTES as i64], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?, row.get::<_, Option<Vec<u8>>>(2)?)))
        .ok()?;
    let mut kept = Vec::new();
    let mut budget = MAX_BYTES as usize;
    for (index, row) in rows.enumerate() {
        let (kind, status, payload) = row.ok()?;
        let payload = payload.unwrap_or_default();
        if index == 4000 || payload.len() > budget { read.truncated = true; break; }
        budget -= payload.len();
        kept.push((kind, status, payload));
    }
    kept.reverse();
    // Each call's entry by its id, and the ones that have ended.
    let mut calls: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut ended = std::collections::HashSet::new();
    let mut turn_start = 0;
    for (kind, status, payload) in &kept {
        let at = step_time(payload).map(crate::services::prompt_blame::epoch_ms_to_iso);
        match (*kind, *status) {
            (14, AGY_DONE) => {
                turn_start = read.entries.len();
                read.entries.extend(transcript_entry("prompt", step_text(14, payload).unwrap_or(""), at));
            }
            (15, AGY_DONE) => {
                let Some(response) = proto_bytes(payload, 20) else { continue };
                if proto_uint(response, 5) != Some(1) {
                    if let Some(thinking) = proto_str(response, 3) {
                        read.entries.extend(transcript_entry("thinking", thinking, at.clone()));
                    }
                }
                read.entries.extend(transcript_entry("answer", step_text(15, payload).unwrap_or(""), at.clone()));
                for call in proto_all(response, 7) {
                    let Some((id, entry)) = agy_call(call, at.clone()) else { continue };
                    if let std::collections::hash_map::Entry::Vacant(slot) = calls.entry(id) {
                        slot.insert(read.entries.len());
                        read.entries.push(entry);
                    }
                }
            }
            (14 | 15, _) => {}
            (_, status) => {
                let Some(call) = proto_bytes(payload, 5).and_then(|metadata| proto_bytes(metadata, 4)) else { continue };
                let Some(id) = proto_str(call, 1).filter(|id| !id.is_empty()) else { continue };
                let index = match calls.get(id) {
                    Some(&index) => index,
                    None => {
                        let Some((id, entry)) = agy_call(call, at) else { continue };
                        calls.insert(id, read.entries.len());
                        read.entries.push(entry);
                        read.entries.len() - 1
                    }
                };
                if !AGY_UNFINISHED.contains(&status) {
                    agy_result(&mut read.entries[index], status, payload);
                    ended.insert(index);
                }
            }
        }
    }
    // A call that has not ended is at work in the turn going on; one an
    // earlier turn never ended (the CLI was killed) is not.
    for at in calls.into_values().filter(|at| !ended.contains(at)) {
        read.entries[at].running = at >= turn_start;
    }
    Some(())
}

/// An Antigravity tool's shared name (`agent_transcript::steps`), by the
/// names its 1.5.30 requests declared (`read_file`, `write_file`,
/// `edit_file`, `run_command`, `search_web`, `update_steps`, …).
fn agy_tool_name(name: &str) -> String {
    let shared = match name {
        "read_file" => "read",
        "write_file" => "write",
        "edit_file" => "edit",
        "run_command" => "bash",
        "search_web" => "websearch",
        "update_steps" => "todowrite",
        other => return short_tool(other),
    };
    shared.to_string()
}

/// A ChatToolCall (id 1, name 2, arguments_json 3) as its id and a step:
/// the subject from its arguments as the CLI's own board reads them (a file
/// tool's `Path`, `AbsolutePath` or `TargetFile`; `CommandLine`; `query`),
/// an `update_steps` list's done and total.
fn agy_call(call: &[u8], at: Option<String>) -> Option<(String, TranscriptEntry)> {
    let id = proto_str(call, 1).filter(|id| !id.is_empty())?.to_string();
    let name = proto_str(call, 2).filter(|name| tool_name_ok(name))?;
    let tool = agy_tool_name(name);
    let args: Value = proto_str(call, 3).and_then(|raw| serde_json::from_str(raw).ok()).unwrap_or(Value::Null);
    let field = |key: &str| args.get(key).and_then(Value::as_str);
    let command = field("CommandLine");
    let subject = match tool.as_str() {
        "read" | "write" | "edit" => field("Path").or_else(|| field("AbsolutePath")).or_else(|| field("TargetFile")).map(file_url_path),
        "bash" => command.and_then(|c| c.lines().map(str::trim).find(|l| !l.is_empty())).map(str::to_string),
        "websearch" => field("query").map(str::to_string),
        _ => None,
    }
    .and_then(|raw| one_line(&raw, SUBJECT_CHARS));
    let mut entry = step_entry(&tool, subject.as_deref(), at)?;
    let mut facts = StepFacts { command: command.filter(|_| tool == "bash").and_then(first_line), ..Default::default() };
    if tool == "todowrite" {
        if let Some(list) = args.get("steps").and_then(Value::as_array) {
            facts.total = Some(list.len() as u64);
            facts.done = Some(list.iter().filter(|step| step.get("status").and_then(Value::as_str) == Some("done")).count() as u64);
        }
    }
    with_facts(&mut entry, facts);
    Some((id, entry))
}

/// What an ended Antigravity tool step came to (see [`agy_steps`]).
fn agy_result(entry: &mut TranscriptEntry, status: i64, payload: &[u8]) {
    let tool = entry.role.clone().unwrap_or_default();
    let details = proto_bytes(payload, 31);
    let mut error = status == AGY_ERROR || details.is_some_and(|details| proto_uint(details, 4) != Some(1));
    let mut facts = entry.step.take().unwrap_or_default();
    if let Some(metadata) = proto_bytes(payload, 5) {
        let time = |field: u64| proto_bytes(metadata, field).and_then(timestamp_ms);
        let started = time(32).or_else(|| time(1));
        if let (Some(started), Some(ended)) = (started, time(8)) {
            facts.ms = u64::try_from(ended - started).ok();
        }
    }
    let result = proto_bytes(payload, 140).and_then(|generic| proto_bytes(generic, 2));
    let text = result.and_then(|result| proto_str(result, 1)).unwrap_or("");
    let render = result.and_then(|result| proto_bytes(result, 3));
    match tool.as_str() {
        "bash" => {
            let terminal = render.into_iter().flat_map(|render| proto_all(render, 10)).find_map(|block| proto_bytes(block, 3));
            // A proto3 optional int32: present when the command exited.
            facts.exit = terminal.and_then(|terminal| proto_uint(terminal, 3)).map(|code| i64::from(code as i32));
            let output = terminal.and_then(|terminal| proto_str(terminal, 4)).filter(|output| !output.trim().is_empty());
            facts.detail = Some(tail_lines(output.unwrap_or(text), DETAIL_LINES));
            error |= facts.exit.is_some_and(|code| code != 0);
        }
        "edit" | "write" if !error => {
            let diff = render.into_iter().flat_map(|render| proto_all(render, 9)).find_map(|part| proto_bytes(part, 4));
            if let Some(stats) = diff.and_then(|diff| proto_bytes(diff, 2)) {
                let lines = |field: u64| proto_uint(stats, field).map_or(0, |n| u64::from(n as u32));
                (facts.added, facts.removed) = (Some(lines(1)), Some(lines(2)));
            }
        }
        _ => {}
    }
    if error && tool != "bash" {
        let message = details.and_then(|details| proto_str(details, 1).or_else(|| proto_str(details, 2))).filter(|m| !m.trim().is_empty());
        facts.detail = Some(head_lines(message.unwrap_or(text), DETAIL_LINES));
    }
    entry.error = error;
    entry.running = false;
    with_facts(entry, facts);
}

/// The folder `dir` of local copies of a remote host's conversation
/// databases (`<id>.db` and its `-wal`, no `-shm`), opened for reading.
fn copy_folder(dir: &Path) -> Option<HomeDir> {
    // As in [`agy_store`]: SQLite's NOFOLLOW refuses a link at any component.
    #[cfg(unix)]
    let dir = &std::fs::canonicalize(dir).ok()?;
    HomeDir::open_existing(dir, "")
}

/// The conversation `id`'s chat, read from the copy of a remote host's
/// database that `services::remote::remote_transcript` keeps in `dir`: the
/// `<id>.db` and `<id>.db-wal` it copied (SQLite rebuilds the wal-index from
/// the WAL itself). Which conversation is the tab's was decided there.
pub(crate) fn antigravity_copy(dir: &Path, id: &str, version: Option<&str>, limit: usize) -> AgentTranscript {
    copy_folder(dir)
        .and_then(|conversations| agy_read_in(&conversations, id, "host", version, limit, false, None))
        .unwrap_or_else(|| AgentTranscript::unavailable("no_transcript"))
}

/// When the copied conversation `id` of `dir` began (epoch ms): its first prompt.
pub(crate) fn antigravity_copy_started(dir: &Path, id: &str) -> Option<i64> {
    let (_, conn) = agy_conversation_in(&copy_folder(dir)?, id)?;
    agy_started(&conn)
}

/// A user input's (14) or planner response's (15) text.
fn step_text(kind: i64, payload: &[u8]) -> Option<&str> {
    let message = proto_bytes(payload, if kind == 14 { 19 } else { 20 })?;
    proto_bytes(message, if kind == 14 { 2 } else { 1 }).and_then(|text| std::str::from_utf8(text).ok())
}

/// The earlier conversation `id` of `directory`, picked in the Reader's
/// Resume menu (`services::agent_chats`): `no_transcript` unless it is one of
/// the folder's.
pub fn antigravity_chat(home: &Path, directory: &str, id: &str, version: Option<&str>, limit: usize, steps: bool) -> AgentTranscript {
    let read = agy_store(home).and_then(|store| {
        agy_folder(&store, directory)?.iter().any(|known| known == id).then_some(())?;
        agy_read(&store, id, "chat", version, limit, steps, Some(directory))
    });
    read.unwrap_or_else(|| AgentTranscript::unavailable("no_transcript"))
}

/// Whether `id` is one of the main conversations Antigravity ran in `directory`.
pub fn antigravity_folder_chat(home: &Path, directory: &str, id: &str) -> bool {
    agy_store(home).and_then(|store| agy_folder(&store, directory)).is_some_and(|ids| ids.iter().any(|known| known == id))
}

/// The folder's chats for the Resume menu, as `opencode_store::folder_chats`
/// lists OpenCode's: from the `offset`-th conversation on, at most `limit`
/// that a prompt went into, of at most `scanned` read.
pub fn antigravity_chats(home: &Path, directory: &str, offset: usize, limit: usize, scanned: usize) -> Option<(Vec<FolderChat>, Option<usize>)> {
    let store = agy_store(home)?;
    let ids = agy_folder(&store, directory)?;
    let mut chats = Vec::new();
    let mut at = offset;
    while at < ids.len() && chats.len() < limit && at - offset < scanned {
        let id = &ids[at];
        at += 1;
        let Some((file, conn)) = agy_conversation(&store, id) else { continue };
        let prompt = |order: &str| -> Option<(String, Option<i64>)> {
            let payload: Vec<u8> = conn.query_row(&format!("SELECT step_payload FROM steps WHERE step_type = 14 AND status = 3 ORDER BY idx {order} LIMIT 1"), [], |row| row.get(0)).ok()?;
            let text = step_text(14, &payload)?.to_string();
            (!text.trim().is_empty()).then(|| (text, step_time(&payload)))
        };
        let Some((title, started)) = prompt("ASC") else { continue };
        let last = prompt("DESC").map(|(text, _)| text).filter(|text| *text != title);
        let modified = |file: &HomeFile| file.open_read().and_then(|file| file.metadata().ok()?.modified().ok());
        let updated = [Some(file), store.conversations.file(&format!("{id}.db-wal"))].iter().flatten()
            .filter_map(modified).max()
            .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |at| at.as_millis() as u64);
        chats.push(FolderChat { id: id.clone(), title, last, started: started.map(crate::services::prompt_blame::epoch_ms_to_iso), updated });
    }
    Some((chats, (at < ids.len()).then_some(at)))
}

/// The conversation the tab `uid`'s live-session record names, and when it
/// was written: for Antigravity by the tab's hook (`antigravity_session`) or
/// by the Resume menu (`agent_session::resume_chat_plan`).
pub fn recorded_conversation(project_id: Option<&str>, uid: &str) -> Option<(String, i64)> {
    use crate::services::agent_session::{is_uuid_shaped, live_record_dir, read_live_session_in};
    let dir = live_record_dir(project_id, uid)?;
    let id = read_live_session_in(&dir, uid).filter(|id| is_uuid_shaped(id))?;
    let at = std::fs::metadata(dir.join(uid)).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some((id, i64::try_from(at.as_millis()).ok()?))
}

/// The `schedule` calls of conversation `id` as when each went (epoch ms) and
/// its arguments (`agent_pending_timers`). Empty with no such conversation.
pub(crate) fn antigravity_schedule_calls(home: &Path, id: &str) -> std::io::Result<Vec<(i64, Value)>> {
    let failed = || std::io::Error::other("unreadable conversation store");
    // Resolved once, as in [`agy_store`].
    #[cfg(unix)]
    let home = &std::fs::canonicalize(home)?;
    let Some(conversations) = HomeDir::open_existing(home, ".gemini/antigravity-cli/conversations") else { return Ok(Vec::new()) };
    let Some(file) = conversations.file(&format!("{id}.db")).filter(|file| file.exists()) else { return Ok(Vec::new()) };
    let written = file.open_read().and_then(|f| f.metadata().ok()?.modified().ok()).ok_or_else(failed)?;
    let written = written.duration_since(std::time::UNIX_EPOCH).map_or(0, |since| since.as_millis() as i64);
    let conn = open_read(&file, Limits::STORE, &["steps"]).ok_or_else(failed)?;
    let mut query = conn
        .prepare("SELECT step_payload FROM steps WHERE step_type = 15 AND length(step_payload) <= ?1 ORDER BY idx DESC LIMIT 4000")
        .map_err(|_| failed())?;
    let rows = query.query_map([MAX_STEP_BYTES as i64], |row| row.get::<_, Vec<u8>>(0)).map_err(|_| failed())?;
    let mut calls = Vec::new();
    for row in rows {
        let payload = row.map_err(|_| failed())?;
        let Some(response) = proto_bytes(&payload, 20) else { continue };
        for call in proto_all(response, 7) {
            if proto_str(call, 2) == Some("schedule") {
                let args = proto_str(call, 3).and_then(|raw| serde_json::from_str(raw).ok()).unwrap_or(Value::Null);
                calls.push((step_time(&payload).unwrap_or(written), args));
            }
        }
    }
    Ok(calls)
}

/// The conversation the tab `uid` in `directory` is in by its record (see
/// [`tab_choice`]), for the Resume menu's This chat mark.
pub fn recorded_tab_conversation(home: &Path, directory: &str, project_id: Option<&str>, uid: &str) -> Option<String> {
    let store = agy_store(home)?;
    let ids = agy_folder(&store, directory)?;
    let notes = crate::services::agent_session::live_sessions_dir();
    choice_conversation(&store, &ids, tab_choice_in(&store, &ids, &notes, project_id, uid))
}

/// The conversation a [`TabChoice`] names: its own, or the Resume menu's pick
/// while the tab began none since.
fn choice_conversation(store: &AgyStore, ids: &[String], choice: TabChoice) -> Option<String> {
    match choice {
        TabChoice::Own(id) => Some(id),
        TabChoice::Picked(own, at) => agy_tab_conversation(store, ids, None, Some((&own, at))).filter(|id| *id == own),
        TabChoice::Fresh | TabChoice::Unknown => None,
    }
}

/// Resolve an Antigravity tab's launch. One restored on `--continue` (the
/// folder's newest conversation) goes back with `--conversation <id>` to its
/// own ([`tab_choice`]); one launched since the hook runs that never recorded
/// one starts fresh. Every spawn names the tab's CLI in its environment (what
/// the hook checks), registers the hook in the scope's home and, where it is
/// registered, leaves the launch note. Remote, local-model and assistant tabs
/// are left as they are.
pub fn resolve(opts: PtyOptions) -> PtyOptions {
    // `agy login …` (a sign-in tab) signs in and ends: no conversation to pin,
    // no hook to register and no launch note for a tab that never has a chat.
    if is_login_launch(&opts.args) {
        return opts;
    }
    let remote = !opts.local_only
        && opts.project_id.as_deref().is_some_and(|id| crate::services::remote::remote_target_for(id).is_some());
    if remote || opts.local_model || opts.assistant.is_some() {
        return opts;
    }
    let project_id = opts.project_id.clone();
    let home = crate::services::agent_home::scope_home(project_id.as_deref());
    let registered = crate::services::antigravity_session::register_for_spawn(&home);
    let directory = opts.cwd.clone();
    let store = Path::new(&directory).is_absolute().then(|| agy_store(&home)).flatten();
    resolve_in(opts, &crate::services::agent_session::live_sessions_dir(), registered, |uid, notes| {
        let store = store.as_ref()?;
        let ids = agy_folder(store, &directory)?;
        continue_onto(store, &ids, tab_choice_in(store, &ids, notes, project_id.as_deref(), uid))
    })
}

/// `agy login …`: the sign-in subcommand (`src/lib/agents/signInLaunch.ts`).
fn is_login_launch(args: &[String]) -> bool {
    args.first().is_some_and(|arg| arg == "login")
}

/// What a `--continue` becomes for a [`TabChoice`]: `--conversation <id>`
/// (`Some(Some(id))`), a fresh start (`Some(None)`), or itself (`None`).
fn continue_onto(store: &AgyStore, ids: &[String], choice: TabChoice) -> Option<Option<String>> {
    match choice {
        TabChoice::Fresh => Some(None),
        choice => Some(Some(choice_conversation(store, ids, choice)?)),
    }
}

/// Testable core of [`resolve`]: `notes` holds the launch notes; `choose`
/// answers a `--continue` with the tab's conversation (`Some(Some(id))`), a
/// fresh start (`Some(None)`) or no telling (`None`, the flag stays).
fn resolve_in(
    mut opts: PtyOptions,
    notes: &Path,
    registered: bool,
    choose: impl FnOnce(&str, &Path) -> Option<Option<String>>,
) -> PtyOptions {
    use crate::services::antigravity_session::{write_launch_in, Launch};
    opts.env.insert(crate::services::agent_session::TAB_AGENT_ENV.to_string(), "agy".to_string());
    let Some(uid) = opts.env.get(crate::app_env!("TAB_UID")).filter(|uid| crate::services::agent_session::is_uuid_shaped(uid)).cloned() else {
        return opts;
    };
    let now = crate::clock::now_ms() as i64;
    let launch = if opts.args.iter().any(|arg| arg == "--continue" || arg == "-c") {
        match choose(&uid, notes) {
            Some(Some(id)) => {
                opts.args = continued_onto(&opts.args, &id);
                Launch::Fresh(now)
            }
            Some(None) => {
                opts.args.retain(|arg| arg != "--continue" && arg != "-c");
                Launch::Fresh(now)
            }
            None => Launch::Continued,
        }
    } else {
        Launch::Fresh(now)
    };
    // Without the hook registered the tab records nothing, so it is not told
    // apart from a tab from before the hook.
    if registered {
        if let Err(e) = write_launch_in(notes, &uid, launch) {
            eprintln!("google_chat: launch note: {e}");
        }
    }
    opts
}

/// `args` with `--continue`/`-c` replaced by `--conversation <id>`.
fn continued_onto(args: &[String], id: &str) -> Vec<String> {
    let mut out: Vec<String> = args.iter().filter(|arg| *arg != "--continue" && *arg != "-c").cloned().collect();
    out.push("--conversation".into());
    out.push(id.into());
    out
}

fn step_time(payload: &[u8]) -> Option<i64> {
    timestamp_ms(proto_bytes(proto_bytes(payload, 5)?, 1)?)
}

/// A google.protobuf.Timestamp (seconds 1, nanos 2) in epoch ms.
fn timestamp_ms(timestamp: &[u8]) -> Option<i64> {
    let seconds = proto_uint(timestamp, 1)?;
    let nanos = proto_uint(timestamp, 2).unwrap_or(0);
    i64::try_from(seconds).ok()?.checked_mul(1000)?.checked_add(i64::try_from(nanos / 1_000_000).ok()?)
}

/// Bounded protobuf wire reader: no recursion, allocations, or guesses at
/// text in unrelated fields. Unknown scalar/byte fields are skipped.
fn varint(bytes: &mut &[u8]) -> Option<u64> {
    let mut value = 0;
    for shift in (0..70).step_by(7) {
        let (&byte, rest) = bytes.split_first()?;
        *bytes = rest;
        if shift == 63 && byte > 1 { return None; }
        value |= u64::from(byte & 127) << shift;
        if byte < 128 { return Some(value); }
    }
    None
}

/// The next field of `bytes`: its number, wire type and value (a varint's
/// own bytes), `bytes` moved past it.
fn next_field<'a>(bytes: &mut &'a [u8]) -> Option<(u64, u64, &'a [u8])> {
    let key = varint(bytes)?;
    if key >> 3 == 0 { return None; }
    let (number, wire) = (key >> 3, key & 7);
    let scalar = *bytes;
    let length = match wire {
        0 => { varint(bytes)?; scalar.len() - bytes.len() },
        1 => 8,
        2 => usize::try_from(varint(bytes)?).ok()?,
        5 => 4,
        _ => return None,
    };
    if wire == 0 {
        return Some((number, wire, scalar.get(..length)?));
    }
    let rest = *bytes;
    *bytes = rest.get(length..)?;
    Some((number, wire, rest.get(..length)?))
}

fn proto_field(mut bytes: &[u8], wanted: u64) -> Option<(u64, &[u8])> {
    while !bytes.is_empty() {
        let (number, wire, value) = next_field(&mut bytes)?;
        if number == wanted { return Some((wire, value)); }
    }
    None
}

/// The most values of one repeated field read.
const MAX_REPEATED: usize = 256;

/// Every length-delimited `field` of a message (a repeated one), none when
/// the message is malformed.
fn proto_all(mut bytes: &[u8], field: u64) -> Vec<&[u8]> {
    let mut values = Vec::new();
    while !bytes.is_empty() && values.len() < MAX_REPEATED {
        let Some((number, wire, value)) = next_field(&mut bytes) else { return Vec::new() };
        if number == field && wire == 2 { values.push(value); }
    }
    values
}

fn proto_bytes(bytes: &[u8], field: u64) -> Option<&[u8]> {
    let (wire, value) = proto_field(bytes, field)?;
    (wire == 2).then_some(value)
}

fn proto_str(bytes: &[u8], field: u64) -> Option<&str> {
    std::str::from_utf8(proto_bytes(bytes, field)?).ok()
}

fn proto_uint(bytes: &[u8], field: u64) -> Option<u64> {
    let (wire, mut value) = proto_field(bytes, field)?;
    if wire != 0 { return None; }
    varint(&mut value)
}

#[cfg(test)]
mod tests;
mod replay;

#[cfg(test)]
mod replay_tests;
