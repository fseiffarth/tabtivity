//! Cursor's CLI (2026.12.15): no timer of its own. Its bundled `/loop` skill
//! arms one as a background shell (`sleep`, then an `AGENT_LOOP_TICK_…` or
//! `AGENT_LOOP_WAKE_…` line, watched with `notify_on_output`) that dies with
//! the process. Nothing records whether that shell still runs, so a chat
//! holding such a `Shell` call holds for a day from its last write.

use std::io;
use std::path::Path;

use serde_json::Value;

use super::{epoch_ms, UNREAD_MS};

pub(super) fn pending(home: &Path, project_id: Option<&str>, uid: &str, now_ms: i64) -> io::Result<bool> {
    let fresh = |written| now_ms <= epoch_ms(written).saturating_add(UNREAD_MS);
    crate::services::cursor_session::tab_message_holds(home, project_id, uid, fresh, arms_loop)
}

/// Whether a chat message calls the shell the way the `/loop` skill does.
pub(super) fn arms_loop(message: &Value) -> bool {
    message["content"].as_array().is_some_and(|parts| {
        parts.iter().any(|part| {
            let args = part.get("args").or_else(|| part.get("input")).unwrap_or(&Value::Null);
            part["type"] == "tool-call"
                && part["toolName"] == "Shell"
                && (args["command"].as_str().is_some_and(|command| command.contains("AGENT_LOOP_"))
                    || !args["notify_on_output"].is_null())
        })
    })
}
