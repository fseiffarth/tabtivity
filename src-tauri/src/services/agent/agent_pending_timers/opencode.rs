//! OpenCode (2.6.7): the `schedule` table of `opencode.db` (migration
//! `20261026223005_schedule` in the binary), one row per schedule with its
//! `session_id`, `status`, `next_due_at`, `retry_at`, `ends_at` and
//! `remaining_runs`; its due index takes the `active` rows with a next time.
//! Times are epoch milliseconds, as the store's other stamps are.

use std::io;
use std::path::Path;

use crate::services::agent_sqlite;
use crate::services::home_io::HomeFile;

use super::{unreadable, GRACE_MS};

/// Whether session `id` in the store `db` has a schedule still to fire.
pub(super) fn pending(db: &Path, id: &str, now_ms: i64) -> io::Result<bool> {
    // `.local/share/opencode/opencode.db` below the agent home.
    if HomeFile::open_below(db, 4).is_none_or(|file| !file.exists()) {
        return Ok(false);
    }
    let conn = agent_sqlite::open_below(db, 4, &["schedule"]).ok_or_else(unreadable)?;
    let has: i64 = conn
        .query_row("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'schedule'", [], |row| row.get(0))
        .map_err(|_| unreadable())?;
    if has == 0 {
        return Ok(false);
    }
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM schedule WHERE session_id = ?1 AND status = 'active'
               AND coalesce(next_due_at, retry_at) IS NOT NULL
               AND (ends_at IS NULL OR ends_at >= ?2)
               AND (remaining_runs IS NULL OR remaining_runs > 0)",
            rusqlite::params![id, now_ms.saturating_sub(GRACE_MS)],
            |row| row.get(0),
        )
        .map_err(|_| unreadable())?;
    Ok(count > 0)
}
