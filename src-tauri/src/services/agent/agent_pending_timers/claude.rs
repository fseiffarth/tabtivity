//! Claude Code (observed in 2.1.348 and 2.1.356): `CronCreate`,
//! `CronDelete`, `CronList` and `ScheduleWakeup` calls in the session's
//! transcript. A call counts once its result says it succeeded.

use std::collections::HashMap;
use std::io::{self, BufRead};

use serde_json::Value;

use super::{Timers, GRACE_MS, MINUTE_MS, UNREAD_MS};

/// The CLI expires a recurring cron after this long.
pub(super) const RECURRING_MS: i64 = 30 * 24 * 60 * MINUTE_MS;

/// A timer tool's call still waiting for its result.
struct Call {
    tool: Tool,
    at: Option<i64>,
    input_id: Option<String>,
    recurring: Option<bool>,
    stop: bool,
}

#[derive(Clone, Copy)]
enum Tool {
    Create,
    Delete,
    List,
    Wakeup,
}

/// Reads a transcript line by line. `written_ms` (the file's modification
/// time) stands in for a record with neither a timestamp nor a fire time.
/// A line that is not whole JSON (the last one, mid-write) is skipped.
pub(super) fn parse(reader: &mut dyn BufRead, written_ms: i64) -> io::Result<Timers> {
    let mut timers = Timers::default();
    let mut calls: HashMap<String, Call> = HashMap::new();
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            return Ok(timers);
        }
        let text = String::from_utf8_lossy(&line);
        // Transcripts run to hundreds of MB: parse only a line that may call a
        // timer tool or answer such a call.
        let calling = text.contains("\"tool_use\"") && (text.contains("Cron") || text.contains("ScheduleWakeup"));
        let answering = text.contains("\"tool_result\"") && calls.keys().any(|id| text.contains(id.as_str()));
        if !calling && !answering {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(&text) else { continue };
        if record["isSidechain"].as_bool() == Some(true) {
            continue;
        }
        let Some(blocks) = record["message"]["content"].as_array() else { continue };
        let at = record["timestamp"]
            .as_str()
            .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
            .map(|at| at.timestamp_millis());
        match record["type"].as_str() {
            Some("assistant") => {
                for block in blocks {
                    if let Some((id, call)) = call_of(block, at) {
                        calls.insert(id, call);
                    }
                }
            }
            Some("user") => {
                for block in blocks {
                    if block["type"].as_str() != Some("tool_result") {
                        continue;
                    }
                    let Some(id) = block["tool_use_id"].as_str() else { continue };
                    let Some(call) = calls.remove(id) else { continue };
                    if block["is_error"].as_bool() != Some(true) {
                        apply(&mut timers, id, &call, &record["toolUseResult"], at.or(call.at), written_ms);
                    }
                }
            }
            _ => {}
        }
    }
}

/// The timer tool call a content block makes, keyed by its `tool_use` id.
fn call_of(block: &Value, at: Option<i64>) -> Option<(String, Call)> {
    if block["type"].as_str() != Some("tool_use") {
        return None;
    }
    let tool = match block["name"].as_str()? {
        "CronCreate" => Tool::Create,
        "CronDelete" => Tool::Delete,
        "CronList" => Tool::List,
        "ScheduleWakeup" => Tool::Wakeup,
        _ => return None,
    };
    let id = block["id"].as_str().filter(|id| !id.is_empty())?;
    let input = &block["input"];
    let call = Call {
        tool,
        at,
        input_id: input["id"].as_str().map(str::to_string),
        recurring: input["recurring"].as_bool(),
        stop: input["stop"].as_bool() == Some(true),
    };
    Some((id.to_string(), call))
}

/// What a successful call did to the timers.
fn apply(timers: &mut Timers, call_id: &str, call: &Call, result: &Value, at: Option<i64>, written_ms: i64) {
    match call.tool {
        Tool::Create => {
            // A result with no id still made a cron, known by its call.
            let id = result["id"].as_str().unwrap_or(call_id).to_string();
            let next = result["nextFireAt"].as_i64();
            let made = at.or(next).unwrap_or(written_ms);
            // The tool's own default is recurring.
            let recurring = result.is_object() && result["recurring"].as_bool().or(call.recurring).unwrap_or(true);
            let until = if recurring {
                made.saturating_add(RECURRING_MS + GRACE_MS)
            } else {
                next.map_or_else(|| made.saturating_add(UNREAD_MS), |next| next.saturating_add(GRACE_MS))
            };
            timers.crons.insert(id, until);
        }
        Tool::Delete => {
            if let Some(id) = result["id"].as_str().or(call.input_id.as_deref()) {
                timers.crons.remove(id);
            }
        }
        Tool::List => {
            // A list with a job this cannot name drops nothing.
            let Some(jobs) = result["jobs"].as_array() else { return };
            let Some(ids) = jobs.iter().map(|job| job["id"].as_str()).collect::<Option<Vec<_>>>() else { return };
            timers.crons.retain(|id, _| ids.contains(&id.as_str()));
        }
        Tool::Wakeup if call.stop => timers.wakeup = None,
        Tool::Wakeup => {
            timers.wakeup = Some(match result["scheduledFor"].as_i64() {
                Some(fires) => fires.saturating_add(GRACE_MS),
                None => at.unwrap_or(written_ms).saturating_add(UNREAD_MS),
            });
        }
    }
}
