//! A read-only reading of a project's mailbox file for another process (the
//! phone's Mobile host, `services::mobile_control::host::board`): it parses
//! `<state>/sessions/<project>/tab_messages.json` and never touches the
//! in-memory world, which only the process serving the lane holds. Nothing here writes,
//! prunes or claims; an unreadable file is an error and is left as it is.
//!
//! Tab fields are saved tab ids (handles are per process and mean nothing
//! here); the phone maps them to its own public tab ids and masks the text.

use std::path::Path;

use serde_json::Value;

use super::persist::{self, Dest, Kind};

/// One message as the phone host reads it.
#[derive(Clone, Debug, PartialEq)]
pub struct SnapshotMessage {
    pub id: String,
    pub kind: Kind,
    /// The sending saved tab, `None` for a `user` or `host` message.
    pub from_tab: Option<String>,
    /// The receiving saved tab, `None` for a board post.
    pub to_tab: Option<String>,
    pub board: bool,
    pub sent_ms: u64,
    pub reply_to: Option<String>,
    pub text: String,
    /// A host event's fields (saved tab ids), as stored.
    pub event: Option<Value>,
    /// Saved tab ids that read it.
    pub read_by: Vec<String>,
    /// The recipient acked it (a board post: somebody did).
    pub read: bool,
}

/// One tab's standing claim.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SnapshotClaim {
    pub tab: String,
    /// Project-relative; a trailing `/` marks a folder.
    pub paths: Vec<String>,
    pub note: Option<String>,
    pub at_ms: u64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Snapshot {
    /// Oldest first.
    pub messages: Vec<SnapshotMessage>,
    pub claims: Vec<SnapshotClaim>,
}

/// `scope`'s messages and claims as they stand on disk at `now_ms`, expired
/// ones left out (the file itself is not pruned: only the lane's process writes it).
/// A missing file is an empty snapshot; an unreadable or unparsable one is
/// `Err("unavailable")`.
pub fn snapshot_in(state: &Path, scope: &str, now_ms: u64) -> Result<Snapshot, &'static str> {
    let file = persist::load(state, scope).map_err(|_| "unavailable")?;
    let messages = file
        .messages
        .into_iter()
        .filter(|m| !persist::is_expired(matches!(m.to, Dest::Board), is_read(m), m.sent_at, now_ms))
        .map(|m| {
            let board = matches!(m.to, Dest::Board);
            let read = if board { !m.read_by.is_empty() } else { is_read(&m) };
            SnapshotMessage {
                id: m.id,
                kind: m.kind,
                from_tab: m.from.map(|from| from.tab),
                to_tab: match m.to { Dest::Tab(tab) => Some(tab), Dest::Board => None },
                board,
                sent_ms: m.sent_at,
                reply_to: m.reply_to,
                text: m.text.unwrap_or_default(),
                event: m.event,
                read_by: m.read_by,
                read,
            }
        })
        .collect();
    let claims = file
        .claims
        .into_iter()
        .filter(|c| !persist::claim_expired(c.at, now_ms))
        .map(|c| SnapshotClaim { tab: c.tab, paths: c.paths, note: c.note, at_ms: c.at })
        .collect();
    Ok(Snapshot { messages, claims })
}

fn is_read(m: &persist::StoredMessage) -> bool {
    matches!(&m.to, Dest::Tab(tab) if m.read_by.contains(tab))
}
