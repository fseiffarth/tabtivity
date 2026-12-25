//! Mistral Vibe: `/loop` and the `cron` tool. Each session's loops are in
//! `logs/session/unified/<id>/scheduled-loops.json`
//! (`vibe/app_server/_unified_scheduled_loops.py`, format
//! `vibe.scheduled-loops/v1`, `{"loops": [...]}`); they recur with no expiry
//! until cancelled and run only while the session is live (`_cron.py`), so
//! any stored loop is pending. Another live app-server may fire them; they
//! count all the same.

use std::io;
use std::path::Path;

use serde_json::Value;

use crate::services::home_io::HomeDir;

use super::unreadable;

/// The largest loop store read: Vibe keeps at most 50 loops.
const MAX_BYTES: u64 = 4 * 1024 * 1024;

/// Whether session `id` in the agent home `home` has a loop.
pub(super) fn pending(home: &Path, id: &str) -> io::Result<bool> {
    let folder = format!(".vibe/logs/session/unified/{id}");
    let Some(dir) = HomeDir::open_existing(home, &folder) else { return Ok(false) };
    let Some(file) = dir.file("scheduled-loops.json").filter(|file| file.exists()) else { return Ok(false) };
    let raw = file.read_capped(MAX_BYTES).ok_or_else(unreadable)?;
    let stored: Value = serde_json::from_slice(&raw)?;
    stored["loops"].as_array().map(|loops| !loops.is_empty()).ok_or_else(unreadable)
}
