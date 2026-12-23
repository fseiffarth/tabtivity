//! Meta Muse Code: `cron_create`, `cron_delete`, `cron_list`.
//!
//! 1.5.1 keeps them in the session log as `session.cron.job_defined`
//! (`job_id`, `recurring`, `permanent`, `expires_at_ms`, …) and
//! `session.cron.job_removed` (`job_id`, `reason`: deleted, delivered,
//! expired, …) records. Names and fields are read from the binary; no real
//! record was at hand, so the payload is looked for where this log nests one.
//! 1.4.28 kept a `cron.db` beside the log (table `cron_jobs`, seen in verify
//! runs); 1.5 turns a converted one into a table with no `status`.

use std::io::{self, BufRead};

use serde_json::Value;

use crate::services::agent_sqlite::{self, Limits};
use crate::services::home_io::HomeFile;

use super::{log_pending, marked_records, unreadable, Timers, GRACE_MS};

pub(super) fn pending(log: Option<&HomeFile>, store: Option<&HomeFile>, now_ms: i64) -> io::Result<bool> {
    if let Some(store) = store {
        if store_pending(store, now_ms)? {
            return Ok(true);
        }
    }
    match log {
        Some(log) => log_pending(log, parse, now_ms),
        None => Ok(false),
    }
}

/// A 1.4 session's `cron.db`.
fn store_pending(file: &HomeFile, now_ms: i64) -> io::Result<bool> {
    let conn = agent_sqlite::open_read(file, Limits::STORE, &["cron_jobs"]).ok_or_else(unreadable)?;
    // A converted store has none of these columns: the log holds its jobs.
    let Ok(mut query) = conn.prepare(
        "SELECT count(*) FROM cron_jobs WHERE status IN ('active', 'firing') AND (expires_at_ms IS NULL OR expires_at_ms >= ?1)",
    ) else {
        return Ok(false);
    };
    let count: i64 = query.query_row([now_ms.saturating_sub(GRACE_MS)], |row| row.get(0)).map_err(|_| unreadable())?;
    Ok(count > 0)
}

pub(super) fn parse(reader: &mut dyn BufRead, _written_ms: i64) -> io::Result<Timers> {
    let mut timers = Timers::default();
    marked_records(reader, "session.cron.job_", |record| apply(&mut timers, record))?;
    Ok(timers)
}

fn apply(timers: &mut Timers, record: &Value) {
    let payload = &record["payload"];
    let data = [payload, &payload["record"], &payload["event"]].into_iter().find(|data| data["job_id"].is_string());
    let Some((data, id)) = data.and_then(|data| Some((data, data["job_id"].as_str()?))) else { return };
    match record["payload_type"].as_str() {
        // A one-shot is removed once delivered; one with no expiry stands.
        Some("session.cron.job_defined") => {
            let until = data["expires_at_ms"].as_i64().map_or(i64::MAX, |at| at.saturating_add(GRACE_MS));
            timers.crons.insert(id.to_string(), until);
        }
        Some("session.cron.job_removed") => {
            timers.crons.remove(id);
        }
        _ => {}
    }
}
