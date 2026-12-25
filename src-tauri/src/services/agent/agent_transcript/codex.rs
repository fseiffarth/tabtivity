//! Codex's rollout records: where a subagent's own lines start, the turns, the
//! async questions, and the input history an early interrupt leaves a prompt in.

use super::*;
use app_core::sync::LockExt;
use serde::Deserialize;

/// Where a Codex subagent's own records start in its rollout `file` at `path`,
/// as a byte offset. A spawned agent's rollout is a fork: after its own
/// `session_meta` it repeats the spawning thread's conversation (that thread's
/// `session_meta`, every turn up to the `spawn_agent` call, a `turn_aborted`,
/// the "you are now a newly spawned child agent" note), and its `session_meta`
/// names the 0-based line its own history starts on
/// (`subagent_history_start_ordinal`, Codex 0.159–0.172 at least). Read from
/// there, a subagent's Chat and Diffs show what it did, not its parent's
/// conversation. 0 for a rollout without one (a tab's own thread). Remembered
/// per path once settled: what Codex wrote before that line never changes.
pub(crate) fn codex_own_history_start(path: &Path, file: &mut std::fs::File) -> u64 {
    type Starts = std::collections::HashMap<PathBuf, u64>;
    static STARTS: std::sync::LazyLock<std::sync::Mutex<Starts>> = std::sync::LazyLock::new(Default::default);
    const STARTS_MAX: usize = 256;
    if let Some(&start) = STARTS.lock_ok().get(path) {
        return start;
    }
    let Some((start, settled)) = scan_own_history_start(file) else {
        return 0;
    };
    if settled {
        let mut starts = STARTS.lock_ok();
        if starts.len() >= STARTS_MAX {
            starts.clear();
        }
        starts.insert(path.to_path_buf(), start);
    }
    start
}

/// Longest `session_meta` line [`scan_own_history_start`] reads: it carries
/// Codex's base instructions, tens of KiB.
const SESSION_META_MAX: u64 = 4 * 1024 * 1024;

/// [`codex_own_history_start`]'s scan: the offset, and whether it is final —
/// not while the first line or the inherited lines are still being written
/// (then the offset is the end of what is there: nothing of the subagent's
/// own yet).
fn scan_own_history_start(file: &mut std::fs::File) -> Option<(u64, bool)> {
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
    file.seek(SeekFrom::Start(0)).ok()?;
    let mut first = Vec::new();
    BufReader::new(Read::by_ref(file).take(SESSION_META_MAX)).read_until(b'\n', &mut first).ok()?;
    if !first.ends_with(b"\n") {
        // Too long to be a `session_meta` worth reading; or not finished yet,
        // when nothing after it is either.
        let too_long = first.len() as u64 >= SESSION_META_MAX;
        return Some(if too_long { (0, true) } else { (first.len() as u64, false) });
    }
    let ordinal = serde_json::from_slice::<Value>(&first)
        .ok()
        .filter(|value| value.get("type").and_then(Value::as_str) == Some("session_meta"))
        .and_then(|value| value.pointer("/payload/subagent_history_start_ordinal").and_then(Value::as_u64))
        .unwrap_or(0);
    if ordinal == 0 {
        return Some((0, true));
    }
    // Line 0 is read; find the end of line `ordinal - 1`.
    let mut offset = first.len() as u64;
    let mut lines = 1u64;
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut chunk = vec![0u8; 64 * 1024];
    while lines < ordinal {
        let read = file.read(&mut chunk).ok()?;
        if read == 0 {
            return Some((offset, false));
        }
        for (index, _) in chunk[..read].iter().enumerate().filter(|(_, byte)| **byte == b'\n') {
            lines += 1;
            if lines == ordinal {
                return Some((offset + index as u64 + 1, true));
            }
        }
        offset += read as u64;
    }
    Some((offset, true))
}

/// A spawned Codex thread as its parent's `agent` entry, at the moment it was
/// created: its task, and its role and nickname as the kind.
pub(super) fn codex_agent_entry(child: &crate::services::codex_store::SpawnedThread) -> Option<TranscriptEntry> {
    let kind = [child.role.as_deref(), child.nickname.as_deref()]
        .into_iter()
        .flatten()
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    let mut entry = agent_entry(&child.task, Some(&kind), child.created_ms.map(crate::services::prompt_blame::epoch_ms_to_iso))?;
    entry.subagent = Some(subagent_token(&child.id));
    Some(entry)
}

/// The tool Codex (0.169.0) asks an async question with.
const CODEX_ASYNC_ASK: &str = "request_user_input_async";
/// The tag Codex wraps the user's reply to one in, as a user message.
const CODEX_ASYNC_REPLY: &str = "send_user_message_question_reply";

/// A Codex `request_user_input_async` call: its id and the questions, each a
/// `title` with plain-string `options` (a `{label, description}` row read too).
pub(super) fn codex_async_ask(value: &Value) -> Option<(String, Vec<AskedQuestion>)> {
    if value.get("type").and_then(Value::as_str) != Some("response_item") {
        return None;
    }
    let payload = value.get("payload")?;
    if payload.get("type").and_then(Value::as_str) != Some("function_call") || payload.get("name").and_then(Value::as_str) != Some(CODEX_ASYNC_ASK) {
        return None;
    }
    let call = payload.get("call_id")?.as_str()?.to_string();
    let args: Value = serde_json::from_str(payload.get("arguments")?.as_str()?).ok()?;
    let questions: Vec<AskedQuestion> = args
        .get("questions")?
        .as_array()?
        .iter()
        .filter_map(|q| {
            let question = bounded_line(q.get("title").or_else(|| q.get("question"))?.as_str()?)?;
            let options = q
                .get("options")
                .and_then(Value::as_array)
                .map(|rows| {
                    rows.iter()
                        .filter_map(|row| {
                            let (label, description) = match row {
                                Value::String(label) => (label.as_str(), None),
                                _ => (row.get("label")?.as_str()?, row.get("description").and_then(Value::as_str)),
                            };
                            Some(AskedOption { label: bounded_line(label)?, description: description.and_then(bounded_line), ..Default::default() })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let header = q.get("header").and_then(Value::as_str).and_then(bounded_line);
            Some(AskedQuestion { header, question, options, ..Default::default() })
        })
        .collect();
    let questions = cap_questions(questions);
    (!questions.is_empty()).then_some((call, questions))
}

/// The user's reply to async questions: a user message holding
/// `<send_user_message_question_reply>[{answer, question, questionItemId}]`,
/// where `questionItemId` is itself JSON — `["request_user_input_async",
/// "<call>", <index>]`. Each (call, question index, answer).
pub(super) fn codex_async_replies(value: &Value) -> Vec<(String, usize, String)> {
    let payload = value.get("payload");
    let user = value.get("type").and_then(Value::as_str) == Some("response_item")
        && payload.and_then(|p| p.get("type")).and_then(Value::as_str) == Some("message")
        && payload.and_then(|p| p.get("role")).and_then(Value::as_str) == Some("user");
    let Some(blocks) = payload.filter(|_| user).and_then(|p| p.get("content")).and_then(Value::as_array) else {
        return Vec::new();
    };
    let (open, close) = (format!("<{CODEX_ASYNC_REPLY}>"), format!("</{CODEX_ASYNC_REPLY}>"));
    let mut out = Vec::new();
    for text in blocks.iter().filter_map(|b| b.get("text").and_then(Value::as_str)) {
        let Some(body) = text.split_once(open.as_str()).and_then(|(_, rest)| rest.split_once(close.as_str())).map(|(body, _)| body) else {
            continue;
        };
        let Ok(Value::Array(items)) = serde_json::from_str::<Value>(body.trim()) else { continue };
        for item in &items {
            let Some(answer) = item.get("answer").and_then(Value::as_str).and_then(bounded_line) else { continue };
            let Some(Ok(Value::Array(id))) = item.get("questionItemId").and_then(Value::as_str).map(serde_json::from_str::<Value>) else {
                continue;
            };
            if id.first().and_then(Value::as_str) != Some(CODEX_ASYNC_ASK) {
                continue;
            }
            let (Some(call), Some(index)) = (id.get(1).and_then(Value::as_str), id.get(2).and_then(Value::as_u64)) else { continue };
            out.push((call.to_string(), index as usize, answer));
        }
    }
    out
}

/// A Codex turn ended (finished or cut off): an async question still waiting
/// in it is dropped.
pub(super) fn codex_turn_ended(value: &Value) -> bool {
    value.get("type").and_then(Value::as_str) == Some("event_msg")
        && matches!(value.pointer("/payload/type").and_then(Value::as_str), Some("task_complete" | "turn_aborted"))
}

/// Codex writes submitted input here even when an early interrupt prevents
/// the user message reaching the rollout. Match only an unambiguous row of
/// this thread at the aborted turn's start second.
pub(super) fn codex_input_history(home: &Path, thread: &str) -> Option<std::collections::HashMap<i64, Option<String>>> {
    use crate::services::home_io::HomeFile;
    use std::io::{Read, Seek, SeekFrom};

    #[derive(Deserialize)]
    struct Input {
        session_id: String,
        ts: i64,
        text: String,
    }
    let mut file = HomeFile::open_existing(home, ".codex/history.jsonl")?.open_read()?;
    let start = file.metadata().ok()?.len().saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes).ok()?;
    let mut prompts = std::collections::HashMap::new();
    for line in bytes.split(|&b| b == b'\n').skip(usize::from(start > 0)) {
        if let Ok(row) = serde_json::from_slice::<Input>(line) {
            if row.session_id == thread {
                prompts.entry(row.ts).and_modify(|entry| *entry = None).or_insert(Some(row.text));
            }
        }
    }
    Some(prompts)
}

/// A Codex rollout record as a turn: the `response_item` messages — the
/// user's `input_text` (minus the context Codex injects, as the last-prompt
/// reader skips it) and the assistant's `output_text`. The `event_msg` copies
/// of the same messages are not read, so nothing shows twice; function calls,
/// their outputs and reasoning items are stepped over. A `/goal` has no
/// message of its own and is read off the event that sets it, and an
/// interrupted turn off its `turn_aborted` event. A turn Codex
/// ended on an error (a hit usage limit, a policy refusal) has no message
/// either: the error rides on its `task_complete` event, and is shown as the
/// answer, as Claude writes its limit notice into the conversation.
pub(super) fn codex_entry(value: &Value) -> Option<(&'static str, String)> {
    let payload = value.get("payload")?;
    match value.get("type").and_then(Value::as_str)? {
        "response_item" => {}
        "event_msg" if payload.get("type").and_then(Value::as_str) == Some("thread_goal_updated") => {
            return agent_session::codex_prompt_in_record(value).map(|text| ("prompt", text));
        }
        // Esc mid-turn. Its `<turn_aborted>` note to the model is a
        // `developer` message, which is not read.
        "event_msg" if payload.get("type").and_then(Value::as_str) == Some("turn_aborted") => {
            let reason = payload.get("reason").and_then(Value::as_str).unwrap_or("interrupted");
            return (reason == "interrupted").then(|| ("interrupted", reason.to_string()));
        }
        "event_msg" if payload.get("type").and_then(Value::as_str) == Some("task_complete") => {
            let message = payload.pointer("/error/message")?.as_str()?.trim();
            return (!message.is_empty()).then(|| ("answer", message.to_string()));
        }
        _ => return None,
    }
    if payload.get("type").and_then(Value::as_str)? != "message" {
        return None;
    }
    match payload.get("role").and_then(Value::as_str)? {
        "user" => agent_session::codex_prompt_in_record(value).map(|text| ("prompt", text)),
        "assistant" => {
            let text = payload
                .get("content")?
                .as_array()?
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("output_text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n\n");
            let text = text.trim();
            (!text.is_empty()).then(|| ("answer", text.to_string()))
        }
        _ => None,
    }
}
