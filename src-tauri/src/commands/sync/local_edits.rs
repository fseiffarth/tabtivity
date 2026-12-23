//! What a pull is about to destroy in the local mirror (#28q): the list the
//! preview names before it and `services::local_loss` files with it.

use futures_util::{stream, StreamExt};
use openssh_sftp_client::Sftp;

use super::{mirror_file_meta, verify_amber_identical, STAT_CONCURRENCY};
use crate::services::remote_sync::{self, ensure_loaded, local_meta, Stat, SyncEntry, SyncManifestState};

/// The paths, among `files` (what the pull would write, as the host lists them),
/// whose mirror copy holds content that exists **nowhere else**, and which the pull
/// about to run will therefore overwrite and lose (#28q).
///
/// A pull is the one byte-sync operation that destroys something: it writes the host's
/// bytes over the mirror's, including the per-file and whole-project pull actions that
/// resolve amber by choosing the host. Which reads as bringing things
/// in step, and is also, silently, choosing the host and discarding the local edit. The
/// auto-sync engine never does this (it skips an amber file rather than pick a winner);
/// only the manual commands do, and only because the user asked. So: not blocked, but
/// no longer silent.
///
/// A pull that *creates* a file destroys nothing, so only a path whose mirror file is
/// there qualifies. Which rule then applies depends on whether it was ever synced:
/// - with a recorded base, its current size/mtime differ from that base: the
///   local-divergence rule the file tree already paints amber;
/// - with none (the mirror gained the file on its own, or it only carries a marker),
///   there is nothing to have diverged from, so it is compared with the host's copy as
///   the status pass does before it calls a pair in step ([`verify_amber_identical`]):
///   same size, small enough to read, same bytes. Anything not proven equal counts.
pub(super) async fn unsynced_local_edits(
    sftp: &Sftp,
    remote_root: &str,
    project_id: &str,
    manifest: &SyncManifestState,
    files: &[remote_sync::HostFile],
) -> Vec<String> {
    let bases: Vec<SyncEntry> = {
        let mut guard = manifest.lock().await;
        let m = ensure_loaded(&mut guard, project_id);
        files.iter().map(|f| m.get(&f.rel).cloned().unwrap_or_default()).collect()
    };
    let identical = |file: &remote_sync::HostFile, local: Stat| {
        let (rel, host) = (file.rel.clone(), (file.size, file.mtime));
        async move {
            let host_abs = remote_sync::join_remote(remote_root, &rel);
            let never_synced = SyncEntry::default();
            verify_amber_identical(sftp, &host_abs, project_id, &rel, &never_synced, host, local).await.is_some()
        }
    };
    lost_to_a_pull(&remote_sync::mirror_dir(project_id), files, &bases, identical).await
}

/// [`unsynced_local_edits`] over an explicit mirror folder and each file's
/// recorded base, with the byte comparison passed in (`identical`, asked only
/// for a file never synced): the whole rule, testable without a host.
async fn lost_to_a_pull<Fut: std::future::Future<Output = bool>>(
    mirror: &std::path::Path,
    files: &[remote_sync::HostFile],
    bases: &[SyncEntry],
    identical: impl Fn(&remote_sync::HostFile, Stat) -> Fut,
) -> Vec<String> {
    let mut standing = Vec::new();
    for (file, base) in files.iter().zip(bases) {
        let Some(meta) = mirror_file_meta(mirror, &file.rel) else {
            continue; // no mirror file → the pull only creates
        };
        let local = local_meta(&meta);
        // The comparison a file with no base still needs; one with a base needs none.
        let compared = if !base.ever_synced() {
            Some(identical(file, local))
        } else if remote_sync::divergence(base, None, Some(local)).1 {
            None
        } else {
            continue;
        };
        standing.push(async move {
            let same = match compared {
                Some(compared) => compared.await,
                None => false,
            };
            (!same).then(|| file.rel.clone())
        });
    }
    stream::iter(standing).buffered(STAT_CONCURRENCY).filter_map(std::future::ready).collect().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::local_loss;
    use crate::services::remote_sync::HostFile;

    /// A mirror holding `files`, removed with the value.
    fn mirror(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (rel, text) in files {
            std::fs::write(dir.path().join(rel), text).unwrap();
        }
        dir
    }

    /// The host's listing of `rel` holding `text`.
    fn on_host(rel: &str, text: &str) -> HostFile {
        HostFile { rel: rel.to_string(), size: text.len() as u64, mtime: Some(1_700_000_000), mode: None }
    }

    /// The base a transfer of the mirror copy of `rel`, as it is now, would record.
    fn synced(mirror: &tempfile::TempDir, rel: &str) -> SyncEntry {
        let (local_size, local_mtime) = local_meta(&std::fs::metadata(mirror.path().join(rel)).unwrap());
        SyncEntry { selected: true, local_size, local_mtime, last_pull_ts: Some(1), ..Default::default() }
    }

    /// Never asked: the file has a base, or no mirror copy.
    async fn no_read(file: String) -> bool {
        panic!("{file} was read from the host")
    }

    /// The mirror gained a file of a name the host also holds (after the last
    /// scan, or as an "only on the host" row): no base says so, but the pull
    /// replaces it all the same. It is listed whether it has no manifest entry
    /// or only a marker (auto-sync, selected).
    #[tokio::test]
    async fn a_never_synced_local_file_the_host_differs_from_is_lost_to_a_pull() {
        let dir = mirror(&[("notes.txt", "mine\n"), ("marked.txt", "mine\n"), ("longer.txt", "mine, longer\n")]);
        let files = [on_host("notes.txt", "host\n"), on_host("marked.txt", "host\n"), on_host("longer.txt", "host\n")];
        let marker = SyncEntry { selected: true, auto_sync: true, ..Default::default() };
        let bases = [SyncEntry::default(), marker, SyncEntry::default()];
        let lost = lost_to_a_pull(dir.path(), &files, &bases, |_, _| async { false }).await;
        assert_eq!(lost, ["notes.txt", "marked.txt", "longer.txt"]);
    }

    /// The pull files it in the local-loss log as it files any other unsynced
    /// edit, before it writes (`the_destructive_commands_a_phone_resolve_drives_…`
    /// in `sync.rs` holds the order).
    #[tokio::test]
    async fn a_never_synced_local_file_a_pull_replaces_is_filed_as_a_loss() {
        let project_id = format!("pull-local-edits-{}", std::process::id());
        let dir = mirror(&[("notes.txt", "mine\n"), ("edited.txt", "old\n")]);
        let base = synced(&dir, "edited.txt");
        std::fs::write(dir.path().join("edited.txt"), "edited since\n").unwrap();
        let files = [on_host("notes.txt", "host\n"), on_host("edited.txt", "old\n")];
        let doomed = lost_to_a_pull(dir.path(), &files, &[SyncEntry::default(), base], |_, _| async { false }).await;
        super::super::warn_overwritten(&project_id, "Pull from the host", doomed);

        let filed = local_loss::load(&project_id);
        if let Some(parent) = local_loss::log_path(&project_id).parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
        assert_eq!(filed.len(), 1);
        assert_eq!((filed[0].source, filed[0].kind), (local_loss::LossSource::Sync, local_loss::LossKind::Overwritten));
        assert_eq!(filed[0].paths, ["edited.txt", "notes.txt"]);
        assert_eq!((filed[0].total, filed[0].recovery.as_deref()), (2, None));
    }

    /// Bytes the host holds too are not lost, and a file the mirror does not hold
    /// is only created: neither is named. The comparison is given both stats.
    #[tokio::test]
    async fn an_identical_or_absent_local_file_is_not_lost_to_a_pull() {
        let dir = mirror(&[("same.txt", "both\n")]);
        let local = local_meta(&std::fs::metadata(dir.path().join("same.txt")).unwrap());
        let files = [on_host("same.txt", "both\n"), on_host("only-on-the-host.txt", "both\n")];
        let lost = lost_to_a_pull(dir.path(), &files, &[SyncEntry::default(), SyncEntry::default()], |file, stat| {
            let asked = (file.rel.clone(), stat);
            async move {
                assert_eq!(asked, ("same.txt".to_string(), local));
                true
            }
        })
        .await;
        assert!(lost.is_empty(), "{lost:?}");
    }

    /// A synced file is still judged against its base alone, with no read from
    /// the host: listed when the mirror copy moved, left out when it did not or
    /// was deleted.
    #[tokio::test]
    async fn a_synced_local_file_is_lost_to_a_pull_only_when_it_was_edited() {
        let dir = mirror(&[("edited.txt", "old\n"), ("clean.txt", "old\n"), ("deleted.txt", "old\n")]);
        let bases = [synced(&dir, "edited.txt"), synced(&dir, "clean.txt"), synced(&dir, "deleted.txt")];
        std::fs::write(dir.path().join("edited.txt"), "edited since\n").unwrap();
        std::fs::remove_file(dir.path().join("deleted.txt")).unwrap();
        let files = [on_host("edited.txt", "old\n"), on_host("clean.txt", "old\n"), on_host("deleted.txt", "old\n")];
        let lost = lost_to_a_pull(dir.path(), &files, &bases, |file, _| no_read(file.rel.clone())).await;
        assert_eq!(lost, ["edited.txt"]);
    }
}
