//! GitHub Copilot CLI (1.0.129): `/every`, `/after` and the `manage_schedule`
//! tool. Its session log records `session.schedule_created` (`data.id`, a
//! number; `recurring`; `intervalMs`, `cron` or `at`),
//! `session.schedule_cancelled` and `session.schedule_rearmed` (`id`,
//! `nextRunAt`), and a resume rebuilds the list from those events
//! (`schemas/session-events.schema.json` and `ScheduleEntry` of its SDK).

use std::io::{self, BufRead};

use serde_json::Value;

use super::{marked_records, Timers, GRACE_MS, UNREAD_MS};

pub(super) fn parse(reader: &mut dyn BufRead, written_ms: i64) -> io::Result<Timers> {
    let mut timers = Timers::default();
    marked_records(reader, "session.schedule_", |record| apply(&mut timers, record, written_ms))?;
    Ok(timers)
}

fn apply(timers: &mut Timers, record: &Value, written_ms: i64) {
    let data = &record["data"];
    let id = data["id"].as_i64().map(|id| id.to_string());
    let made = record["timestamp"]
        .as_str()
        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
        .map_or(written_ms, |at| at.timestamp_millis());
    match record["type"].as_str() {
        Some("session.schedule_created") => {
            // A recurring one stands until cancelled. A one-shot is bounded by
            // its own time: its firing is not known to be logged.
            let until = if data["recurring"].as_bool() != Some(false) {
                i64::MAX
            } else if let Some(at) = data["at"].as_i64() {
                at.saturating_add(GRACE_MS)
            } else if let Some(wait) = data["intervalMs"].as_i64() {
                made.saturating_add(wait).saturating_add(GRACE_MS)
            } else {
                made.saturating_add(UNREAD_MS)
            };
            let id = id.unwrap_or_else(|| record["id"].as_str().unwrap_or_default().to_string());
            timers.crons.insert(id, until);
        }
        Some("session.schedule_cancelled") => {
            if let Some(id) = id {
                timers.crons.remove(&id);
            }
        }
        Some("session.schedule_rearmed") => {
            if let (Some(id), Some(next)) = (id, data["nextRunAt"].as_i64()) {
                if let Some(until) = timers.crons.get_mut(&id) {
                    *until = (*until).max(next.saturating_add(GRACE_MS));
                }
            }
        }
        _ => {}
    }
}
