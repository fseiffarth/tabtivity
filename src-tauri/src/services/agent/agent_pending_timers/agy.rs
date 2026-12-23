//! Antigravity (1.6): the `schedule` tool, a one-shot `DurationSeconds` or a
//! `CronExpression` (its argument schema and tool text in the `agy` binary).
//! The timers live in the process. The conversation's store keeps the calls,
//! not how a timer ended, so a one-shot holds until its own time and a cron
//! for a day from its call: a cron older than that is not covered.

use std::io;
use std::path::Path;

use serde_json::Value;

use super::{GRACE_MS, UNREAD_MS};

/// Whether conversation `id` of the agent home `home` holds a timer.
pub(super) fn pending(home: &Path, id: &str, now_ms: i64) -> io::Result<bool> {
    let calls = crate::services::google_chat::antigravity_schedule_calls(home, id)?;
    Ok(calls.iter().any(|(at, args)| now_ms <= until(*at, args)))
}

fn until(at_ms: i64, args: &Value) -> i64 {
    let number = |value: &Value| value.as_i64().or_else(|| value.as_str()?.parse().ok());
    match number(&args["DurationSeconds"]).filter(|seconds| *seconds > 0) {
        Some(seconds) => at_ms.saturating_add(seconds.saturating_mul(1000)).saturating_add(GRACE_MS),
        None => at_ms.saturating_add(UNREAD_MS),
    }
}
