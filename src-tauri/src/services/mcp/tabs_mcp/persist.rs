//! The mailbox's file: `<state>/sessions/<project key>/tab_messages.json`, the
//! folder `terminals.json` lives in (so `forget_project_state` takes it along
//! and every fence shadows it). Shape `{v: 1, messages: [...], claims: [...]}`.
//!
//! The window process is the only writer, and no other process is relied on
//! to be absent: every mutation is an id-keyed [`Op`] applied inside
//! [`storage::patch_private_json`](crate::storage::patch_private_json) (0600,
//! process and file lock, an unparsable file is refused and left as it is),
//! never a write-back of the in-memory copy, so a second window process on the
//! same state dir cannot erase the first one's messages. Handles are not
//! stored: they are re-derived from the saved tab ids at load.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The file's name inside the project's session folder.
pub(super) const FILE_NAME: &str = "tab_messages.json";
pub(super) const VERSION: u64 = 1;
/// A read message lives this long (from its sending).
pub(super) const READ_LIFE: Duration = Duration::from_secs(24 * 3600);
/// An unread direct message and a board post live this long.
pub(super) const UNREAD_LIFE: Duration = Duration::from_secs(7 * 24 * 3600);
/// A claim lasts this long from its tab's last `tabs_claim`.
pub(super) const CLAIM_LIFE: Duration = Duration::from_secs(4 * 3600);

/// Who wrote a message, decided by the host from the entry point alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// An agent tab, through the MCP lane.
    Tab,
    /// The user, through the window's `tabs_mcp_post`.
    User,
    /// The app: an event it recorded.
    Host,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Tab => "tab",
            Kind::User => "user",
            Kind::Host => "host",
        }
    }
}

/// Where a message goes: one saved tab, or the project's board.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Dest {
    Board,
    Tab(String),
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct StoredSender {
    pub tab: String,
    pub class: String,
    pub cli: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredMessage {
    pub id: String,
    pub kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<StoredSender>,
    /// The class the message is exchanged under (a `user` or `host` message
    /// has no sender to take it from): `cloud`, `local` or `locked:<project>`.
    pub class: String,
    pub to: Dest,
    /// Milliseconds since the Unix epoch.
    pub sent_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event: Option<Value>,
    #[serde(default)]
    pub depth: u8,
    /// Saved tab ids that read (acked) it.
    #[serde(default)]
    pub read_by: Vec<String>,
}

impl StoredMessage {
    fn is_read(&self) -> bool {
        matches!(&self.to, Dest::Tab(tab) if self.read_by.contains(tab))
    }
    fn expired(&self, now_ms: u64) -> bool {
        is_expired(matches!(self.to, Dest::Board), self.is_read(), self.sent_at, now_ms)
    }
}

/// Whether a message sent at `sent_ms` is past its life at `now_ms`: a read
/// direct message lives [`READ_LIFE`], any other [`UNREAD_LIFE`]. One rule for
/// the memory copy and the file.
pub(super) fn is_expired(board: bool, read: bool, sent_ms: u64, now_ms: u64) -> bool {
    let life = if read && !board { READ_LIFE } else { UNREAD_LIFE };
    now_ms.saturating_sub(sent_ms) >= life.as_millis() as u64
}

/// One tab's claim on project paths (`tabs_claim`): kept in the same file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoredClaim {
    pub tab: String,
    pub class: String,
    /// Project-relative; a trailing `/` marks a folder.
    pub paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Milliseconds since the Unix epoch, of the last `tabs_claim`.
    pub at: u64,
}

pub(super) fn claim_expired(at: u64, now_ms: u64) -> bool {
    now_ms.saturating_sub(at) >= CLAIM_LIFE.as_millis() as u64
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct File {
    pub v: u64,
    #[serde(default)]
    pub messages: Vec<StoredMessage>,
    #[serde(default)]
    pub claims: Vec<StoredClaim>,
}

impl Default for File {
    fn default() -> Self {
        File { v: VERSION, messages: Vec::new(), claims: Vec::new() }
    }
}

/// One id-keyed change, applied to whatever the file holds when the patch runs.
#[derive(Clone, Debug)]
pub(super) enum Op {
    /// Add a message (a repeated id is not added twice).
    Insert(Box<StoredMessage>),
    /// Drop these message ids.
    Remove(Vec<String>),
    /// Add `tab` to the readers of these ids.
    Read { ids: Vec<String>, tab: String },
    /// Replace everything `tab` claims: its new claim, or none.
    SetClaim { tab: String, claim: Option<StoredClaim> },
}

/// The file of `scope` under `state`. `None` for a reserved scope (root, the
/// assistant): those hold no mailbox.
pub(super) fn path_of(state: &Path, scope: &str) -> Option<PathBuf> {
    if scope.trim().is_empty() || crate::storage::is_reserved_scope(scope) {
        return None;
    }
    Some(state.join("sessions").join(crate::storage::project_key(scope)).join(FILE_NAME))
}

fn unsupported(file: &File) -> Result<(), String> {
    if file.v == VERSION { Ok(()) } else { Err(format!("unsupported tab_messages.json version {}", file.v)) }
}

/// Read `scope`'s file. Missing or empty is an empty mailbox; unreadable,
/// unparsable or of another version is an error: the lane answers
/// `unavailable` for the scope and the file is left as it is (no silent reset).
pub(super) fn load(state: &Path, scope: &str) -> Result<File, String> {
    let path = path_of(state, scope).ok_or("no mailbox for this scope")?;
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(File::default()),
        Err(e) => return Err(e.to_string()),
    };
    if text.trim().is_empty() {
        return Ok(File::default());
    }
    let file: File = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    unsupported(&file)?;
    Ok(file)
}

#[cfg(test)]
thread_local! {
    /// A test switch: while set, every write on this thread fails.
    static FAIL_WRITES: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
#[cfg(test)]
pub(super) fn fail_writes(on: bool) {
    FAIL_WRITES.with(|f| f.set(on));
}

/// Apply `ops` to `scope`'s file under the storage lock, after dropping what
/// has expired at `now_ms`. An unparsable file is not touched.
pub(super) fn apply(state: &Path, scope: &str, ops: &[Op], now_ms: u64) -> Result<(), String> {
    #[cfg(test)]
    if FAIL_WRITES.with(|f| f.get()) {
        return Err("write refused".into());
    }
    let path = path_of(state, scope).ok_or("no mailbox for this scope")?;
    crate::storage::patch_private_json(&path, File::default(), |file| {
        unsupported(file)?;
        file.messages.retain(|m| !m.expired(now_ms));
        file.claims.retain(|c| !claim_expired(c.at, now_ms));
        for op in ops {
            match op {
                Op::Insert(message) => {
                    if !file.messages.iter().any(|m| m.id == message.id) {
                        file.messages.push((**message).clone());
                    }
                }
                Op::Remove(ids) => file.messages.retain(|m| !ids.contains(&m.id)),
                Op::SetClaim { tab, claim } => {
                    file.claims.retain(|c| c.tab != *tab);
                    file.claims.extend(claim.clone());
                }
                Op::Read { ids, tab } => {
                    for m in file.messages.iter_mut().filter(|m| ids.contains(&m.id)) {
                        if !m.read_by.contains(tab) {
                            m.read_by.push(tab.clone());
                        }
                    }
                }
            }
        }
        Ok(())
    })
}

/// Empty `scope`'s mailbox on disk (the user's Clear, and the
/// Local-models-only flip): its messages go, and its claims when `claims`.
/// A file whose content cannot be used (unparsable, or of another version) is
/// deleted outright: Clear is the one way out of it. A file that cannot be
/// patched for any other reason (a transient read or write error) is left as
/// it is. How many messages the file held.
pub(super) fn clear(state: &Path, scope: &str, claims: bool) -> usize {
    let Some(path) = path_of(state, scope) else { return 0 };
    if !path.exists() {
        return 0;
    }
    match crate::storage::patch_private_json(&path, File::default(), |file| {
        unsupported(file)?;
        let n = file.messages.len();
        file.messages.clear();
        if claims { file.claims.clear(); }
        Ok(n)
    }) {
        Ok(n) => n,
        Err(_) => {
            if content_unusable(&path) {
                let _ = std::fs::remove_file(&path);
            }
            0
        }
    }
}

/// Whether `path` was read and its content is no mailbox this version can use.
fn content_unusable(path: &Path) -> bool {
    match std::fs::read_to_string(path) {
        Ok(text) => !text.trim().is_empty() && !matches!(serde_json::from_str::<File>(&text), Ok(file) if file.v == VERSION),
        Err(_) => false,
    }
}
