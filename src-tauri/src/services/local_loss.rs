//! Warnings for the local side of a remote project losing something (#28q).
//!
//! Two transports write into the local mirror of a remote (SSH) project, and a handful
//! of those writes *destroy* what is already there: a lockstep fast-forward or
//! `reset --hard` deletes the tracked files the incoming commit dropped; the `git clean`
//! that un-blocks a refused fast-forward removes untracked files outright; a confirmed
//! initial pairing overwrites the colliding mirror files it warned about; and a manual
//! byte-sync pull overwrites a mirror file that had unsynced local edits, or one never
//! synced that differs from the host's. So does "Pull logs" (`commands::hpc_ws`) with a
//! job log the host's copy does not continue.
//!
//! Each of those is deliberate, and all but the last are recoverable — but none of them
//! *said* anything, so from the user's chair a local file simply vanished, usually
//! during a background pass they never asked for. This module is the record: every
//! destructive local write appends an entry here, and the UI raises the unacknowledged
//! ones (`components/common/LocalLossDialog`).
//!
//! It is a **file**, not an event, for two reasons that both come from where the writes
//! happen: `services::{git_peer,sync_auto}` are deliberately `AppHandle`-free, and a
//! background reconcile can delete a file with no window listening — a warning that
//! existed only as an event would be dropped exactly when it mattered. The frontend
//! re-reads this log whenever a lockstep/sync pass reports in, so a loss recorded while
//! the app was closed still surfaces on the next launch.
//!
//! What is deliberately NOT recorded: byte-sync's own reconcile
//! (`services::sync_auto`), which is non-destructive by construction — it pulls only
//! when the local side is unchanged, pushes only when the host is, and skips a file
//! that moved on both sides rather than picking a winner. The exception is a project
//! whose "take the newer copy" switch is on (`services::sync_take_newer`): there the
//! reconcile does pick a winner, and records each loser here with its backup.
//!
//! The host side of a project is logged here too where Tabtivity overwrites it:
//! that same switch, "Back up and replace" for untracked files blocking lockstep
//! on the host, and a confirmed initial pairing that seeds the host from the
//! mirror (`LossKind::OverwrittenOnHost`).

use std::path::{Path, PathBuf};
use app_core::sync::LockExt;

use serde::{Deserialize, Serialize};

/// Serializes the log's read-modify-write operations across background git
/// reconciliation, manual sync commands, and acknowledgement from the UI.
static LOG_WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Keep the log bounded: the newest N entries survive a `record`.
const MAX_ENTRIES: usize = 50;
/// Per entry, name at most this many paths (`total` still carries the real count, so a
/// 900-file `reset --hard` reports honestly without writing 900 strings into the log).
const MAX_PATHS: usize = 25;

/// What happened to the local file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LossKind {
    /// The file is gone from the mirror.
    Deleted,
    /// The file is still there, but content that was only on the local side was
    /// overwritten by the host's.
    Overwritten,
    /// The host's copy was overwritten by the local one: the "take the newer copy"
    /// switch (`services::sync_take_newer`, which keeps a backup of it here), a
    /// lockstep "Back up and replace" on the host (git stash), or a confirmed
    /// initial pairing seeding the host (no backup).
    OverwrittenOnHost,
}

/// Which transport did it — the two have very different recovery stories, so the UI
/// says which one is talking.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LossSource {
    /// Git lockstep (`services::git_peer`).
    Git,
    /// Byte-sync (`services::remote_sync` / `commands::sync`).
    Sync,
}

/// What a write is about to replace: every path, and those of them nobody could
/// compare with the bytes replacing them, so they may be identical to them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Lost {
    pub paths: Vec<String>,
    pub not_compared: Vec<String>,
}

impl From<Vec<String>> for Lost {
    fn from(paths: Vec<String>) -> Self {
        Self { paths, not_compared: Vec::new() }
    }
}

impl Lost {
    /// The first `cap` paths by name, how many there are, and which of the named
    /// ones were not compared.
    pub fn named(self, cap: usize) -> (Vec<String>, usize, NotCompared) {
        let Self { mut paths, not_compared } = self;
        let total = paths.len();
        paths.truncate(cap);
        let not_compared_total = not_compared.len();
        let not_compared = not_compared.into_iter().filter(|path| paths.contains(path)).collect();
        (paths, total, NotCompared { not_compared, not_compared_total })
    }
}

/// The part of a loss that is a "may be": files too large to compare with the
/// host's copy. Flattened into the record and the pull's preview; nothing is
/// written when there are none, and a record without it is one of an older build.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NotCompared {
    /// Those of the named paths that were not compared.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub not_compared: Vec<String>,
    /// How many there were in all, the ones past the named paths included.
    #[serde(skip_serializing_if = "is_zero")]
    pub not_compared_total: usize,
}

fn is_zero(n: &usize) -> bool {
    *n == 0
}

/// One destructive local write, as the UI shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLoss {
    /// Unix seconds — also the entry's identity for acknowledgement.
    pub ts: u64,
    pub source: LossSource,
    pub kind: LossKind,
    /// The operation that did it, as a user-facing phrase ("fast-forward from the
    /// host"), not a function name.
    pub op: String,
    /// Project-relative paths, truncated to [`MAX_PATHS`].
    pub paths: Vec<String>,
    /// How many paths there really were (`> paths.len()` when truncated).
    pub total: usize,
    #[serde(flatten)]
    pub not_compared: NotCompared,
    /// How to get the content back, when it can be got back. `None` means it cannot —
    /// which the dialog says in as many words rather than leaving blank.
    pub recovery: Option<String>,
    /// Cleared until the user has seen it.
    #[serde(default)]
    pub acked: bool,
}

use crate::clock::now_secs;

/// `~/.local/share/tabtivity/remote-projects/<id>/local_loss.json`. Sits beside
/// `git_peer.json` in the project's local state dir — the log is about the *local*
/// mirror, so it belongs on the machine that lost the file, not on the host.
pub fn log_path(project_id: &str) -> PathBuf {
    log_path_in(&crate::storage::state_dir(), project_id)
}

/// [`log_path`] under an explicit state dir, so a reader that already has one
/// (`services::root_mcp`, whose tests drive a tempdir) does not restate where
/// the log lives.
pub fn log_path_in(state_dir: &Path, project_id: &str) -> PathBuf {
    crate::storage::remote_project_dir_in(state_dir, project_id).join("local_loss.json")
}

/// Every recorded loss for a project, newest first. Empty for a project that has never
/// lost anything (the overwhelmingly common case, and the reason this never errors).
fn load_unlocked(log: &Path) -> Vec<LocalLoss> {
    crate::storage::read_json(log).unwrap_or_default()
}

pub fn load(project_id: &str) -> Vec<LocalLoss> {
    load_in(&crate::storage::state_dir(), project_id)
}

/// [`load`] under an explicit state dir.
pub fn load_in(state_dir: &Path, project_id: &str) -> Vec<LocalLoss> {
    let _guard = LOG_WRITE_LOCK.lock_ok();
    load_unlocked(&log_path_in(state_dir, project_id))
}

fn save(log: &Path, entries: &[LocalLoss]) {
    let _ = crate::storage::write_json_atomic(log, &entries);
}

/// Append a loss and persist. Best-effort throughout: this is the *warning* about a
/// destructive write, and failing to file it must never turn into a second failure on
/// top of the first — the callers are all `let _ =`-style recovery paths themselves.
pub fn record_in(state_dir: &Path, project_id: &str, loss: LocalLoss) {
    let log = log_path_in(state_dir, project_id);
    let _guard = LOG_WRITE_LOCK.lock_ok();
    let mut entries = load_unlocked(&log);
    entries.insert(0, loss);
    entries.truncate(MAX_ENTRIES);
    save(&log, &entries);
}

/// Record the loss of `paths`, or do nothing at all when it is empty — which is what
/// makes this safe to call unconditionally from every destructive site, including the
/// ones that usually destroy nothing. Truncates the path list to [`MAX_PATHS`], keeping
/// the true count in `total`.
pub fn record_paths(
    project_id: &str,
    source: LossSource,
    kind: LossKind,
    op: &str,
    paths: impl Into<Lost>,
    recovery: Option<String>,
) {
    record_paths_in(&crate::storage::state_dir(), project_id, source, kind, op, paths, recovery);
}

/// [`record_paths`] under an explicit state dir.
pub fn record_paths_in(
    state_dir: &Path,
    project_id: &str,
    source: LossSource,
    kind: LossKind,
    op: &str,
    paths: impl Into<Lost>,
    recovery: Option<String>,
) {
    let mut lost: Lost = paths.into();
    if lost.paths.is_empty() {
        return;
    }
    lost.paths.sort();
    let (paths, total, not_compared) = lost.named(MAX_PATHS);
    record_in(
        state_dir,
        project_id,
        LocalLoss {
            ts: now_secs(),
            source,
            kind,
            op: op.to_string(),
            paths,
            total,
            not_compared,
            recovery,
            acked: false,
        },
    );
}

/// Mark every entry seen (the dialog's "Got it"). The entries stay on disk — the point
/// of the log is that it outlives the warning, so a user who dismissed a deletion at 3am
/// can still read it to find out which files it took.
pub fn ack_all(project_id: &str) {
    let log = log_path(project_id);
    let _guard = LOG_WRITE_LOCK.lock_ok();
    let mut entries = load_unlocked(&log);
    if entries.iter().all(|e| e.acked) {
        return;
    }
    for e in &mut entries {
        e.acked = true;
    }
    save(&log, &entries);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_paths_record_nothing() {
        // Every destructive site calls this unconditionally — the usual case is that it
        // destroyed nothing, and that must not file a warning about zero files.
        let before = load("no-such-project");
        record_paths(
            "no-such-project",
            LossSource::Git,
            LossKind::Deleted,
            "fast-forward from the host",
            Vec::new(),
            None,
        );
        assert_eq!(load("no-such-project"), before);
    }

    #[test]
    fn a_record_says_which_of_its_paths_were_not_compared() {
        let state = tempfile::tempdir().unwrap();
        let many: Vec<String> = (0..MAX_PATHS + 2).map(|n| format!("f{n:02}")).rev().collect();
        let lost = Lost { not_compared: vec!["f26".into(), "f03".into()], paths: many };
        record_paths_in(state.path(), "p", LossSource::Sync, LossKind::Overwritten, "Pull from the host", lost, None);

        let filed = load_in(state.path(), "p");
        assert_eq!((filed[0].paths.len(), filed[0].total), (MAX_PATHS, MAX_PATHS + 2));
        // Only a named path is marked; the count is of all of them.
        assert_eq!(filed[0].not_compared, NotCompared { not_compared: vec!["f03".into()], not_compared_total: 2 });
        let json = serde_json::to_value(&filed[0]).unwrap();
        assert_eq!((&json["notCompared"], &json["notComparedTotal"]), (&serde_json::json!(["f03"]), &serde_json::json!(2)));
    }

    /// A log an older build wrote loads, and saves back as it was.
    #[test]
    fn a_record_without_the_mark_reads_as_compared() {
        let old = serde_json::json!({
            "ts": 7, "source": "sync", "kind": "overwritten", "op": "Pull from the host",
            "paths": ["a.txt"], "total": 1, "recovery": null, "acked": true,
        });
        let loss: LocalLoss = serde_json::from_value(old.clone()).unwrap();
        assert_eq!(loss.not_compared, NotCompared::default());
        assert_eq!(serde_json::to_value(&loss).unwrap(), old);
    }
}
