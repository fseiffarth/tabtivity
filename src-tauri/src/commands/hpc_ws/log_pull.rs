//! The local half of `hpc_ws_pull_logs`: each log it read from the host over
//! the mirror's own copy, with the copies that takes for good filed in
//! `services::local_loss` first.

use std::path::{Path, PathBuf};

use crate::services::local_loss;
use crate::services::remote_sync::{self, MirrorRead, MirrorStat, MAX_SYNC_FILE_BYTES};

/// Whether `incoming` over the mirror's `rel` destroys content that exists
/// nowhere else. A log grows, so a local copy that `incoming` starts with
/// (the same bytes included) loses nothing. Any other one was edited here, or
/// the host's was rotated or cut short. A copy longer than `incoming` is one
/// without being read, so at most `incoming`'s size (itself capped at
/// [`MAX_SYNC_FILE_BYTES`]) is; one that cannot be read is not proven equal.
/// Only a regular file counts, by lstat, as for a sync pull.
fn loses_local(mirror: &Path, rel: &str, incoming: &[u8]) -> bool {
    match remote_sync::mirror_lstat(mirror, rel) {
        Ok(MirrorStat::File(meta)) if meta.len() > incoming.len() as u64 => true,
        Ok(MirrorStat::File(_)) => match remote_sync::read_mirror_file(mirror, rel) {
            Ok(MirrorRead::File { bytes, .. }) => !incoming.starts_with(&bytes),
            // "Missing" included: the lstat found it, so it could not be opened.
            _ => true,
        },
        _ => false, // no file there → the pull only creates
    }
}

/// One pull's writes. A log that destroys nothing is written as it comes; one
/// that does waits, so that a pull files them as one record, before the first
/// of them is written.
pub(super) struct LogPull {
    mirror: PathBuf,
    file_loss: Box<dyn FnMut(Vec<String>) + Send>,
    waiting: Vec<(String, Vec<u8>)>,
    copied: u32,
}

impl LogPull {
    pub(super) fn new(project_id: &str) -> Self {
        let project = project_id.to_string();
        Self::over(remote_sync::mirror_dir(project_id), move |paths| file_loss(&crate::storage::state_dir(), &project, paths))
    }

    fn over(mirror: PathBuf, file_loss: impl FnMut(Vec<String>) + Send + 'static) -> Self {
        Self { mirror, file_loss: Box::new(file_loss), waiting: Vec::new(), copied: 0 }
    }

    /// Land the host's log `name`. Blocking.
    pub(super) fn take(&mut self, name: &str, bytes: Vec<u8>) {
        let rel = format!("logs/{name}");
        if !loses_local(&self.mirror, &rel, &bytes) {
            self.write(&rel, &bytes);
            return;
        }
        self.waiting.push((rel, bytes));
        // Never more in memory than one more log of the largest size.
        if self.waiting.iter().map(|(_, b)| b.len() as u64).sum::<u64>() > MAX_SYNC_FILE_BYTES {
            self.replace_waiting();
        }
    }

    /// The logs still waiting, then how many were copied. Blocking.
    pub(super) fn finish(mut self) -> u32 {
        self.replace_waiting();
        self.copied
    }

    fn replace_waiting(&mut self) {
        let waiting = std::mem::take(&mut self.waiting);
        if waiting.is_empty() {
            return;
        }
        (self.file_loss)(waiting.iter().map(|(rel, _)| rel.clone()).collect());
        for (rel, bytes) in waiting {
            self.write(&rel, &bytes);
        }
    }

    /// The write is confined to the mirror (no `..`, no symlinked `logs/`; a
    /// planted file link is replaced rather than written through).
    fn write(&mut self, rel: &str, bytes: &[u8]) {
        if remote_sync::write_mirror_file(&self.mirror, rel, bytes).is_ok() {
            self.copied += 1;
        }
    }
}

/// As a sync pull files what it overwrites (`commands::sync`): the content was
/// only in the mirror, so there is nowhere to get it back from.
fn file_loss(state_dir: &Path, project_id: &str, paths: Vec<String>) {
    local_loss::record_paths_in(
        state_dir,
        project_id,
        local_loss::LossSource::Sync,
        local_loss::LossKind::Overwritten,
        "Pull from the host",
        paths,
        None,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    /// What was filed, each path with the content its local copy had right then.
    type Filed = Arc<Mutex<Vec<Vec<(String, String)>>>>;

    /// A mirror whose `logs` folder holds `files`, and a pull into it.
    fn pull_over(files: &[(&str, &str)]) -> (tempfile::TempDir, LogPull, Filed) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("logs")).unwrap();
        for (name, text) in files {
            std::fs::write(dir.path().join("logs").join(name), text).unwrap();
        }
        let filed = Filed::default();
        let (mirror, seen) = (dir.path().to_path_buf(), filed.clone());
        let pull = LogPull::over(dir.path().to_path_buf(), move |paths| {
            let now = |rel: &String| std::fs::read_to_string(mirror.join(rel)).unwrap();
            seen.lock().unwrap().push(paths.iter().map(|rel| (rel.clone(), now(rel))).collect());
        });
        (dir, pull, filed)
    }

    fn log(dir: &tempfile::TempDir, name: &str) -> String {
        std::fs::read_to_string(dir.path().join("logs").join(name)).unwrap()
    }

    /// The normal pulls: the log grew, did not change, was empty, or is new.
    #[test]
    fn a_log_that_grew_or_stayed_or_is_new_is_copied_and_not_filed() {
        let (dir, mut pull, filed) = pull_over(&[("grew.out", "one\n"), ("same.out", "one\n"), ("empty.out", "")]);
        for name in ["grew.out", "empty.out", "new.out"] {
            pull.take(name, b"one\ntwo\n".to_vec());
        }
        pull.take("same.out", b"one\n".to_vec());
        assert_eq!(pull.finish(), 4);
        for name in ["grew.out", "empty.out", "new.out"] {
            assert_eq!(log(&dir, name), "one\ntwo\n");
        }
        assert_eq!(log(&dir, "same.out"), "one\n");
        assert!(filed.lock().unwrap().is_empty(), "{filed:?}");
    }

    /// Edited here, rotated on the host, or cut short there: filed in one record
    /// while the local copies still hold what they are about to lose.
    #[test]
    fn a_log_the_hosts_does_not_continue_is_filed_before_it_is_replaced() {
        let (dir, mut pull, filed) =
            pull_over(&[("edited.out", "one, my note\n"), ("cut.out", "one\ntwo\n"), ("grew.out", "one\n")]);
        pull.take("edited.out", b"one\ntwo\nthree\n".to_vec());
        pull.take("cut.out", b"one\n".to_vec());
        pull.take("grew.out", b"one\ntwo\n".to_vec());
        assert_eq!(pull.finish(), 3);
        assert_eq!(
            *filed.lock().unwrap(),
            [[("logs/edited.out", "one, my note\n"), ("logs/cut.out", "one\ntwo\n")]
                .map(|(rel, text)| (rel.to_string(), text.to_string()))
                .to_vec()]
        );
        assert_eq!((log(&dir, "edited.out"), log(&dir, "cut.out")), ("one\ntwo\nthree\n".into(), "one\n".into()));
    }

    /// A folder the app may write to but not open for reading: the read finds
    /// nothing in it, the write replaces the log all the same.
    #[cfg(unix)]
    #[test]
    fn a_log_that_cannot_be_compared_is_filed() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, mut pull, filed) = pull_over(&[("a.out", "mine\n")]);
        let chmod = |mode| std::fs::set_permissions(dir.path().join("logs"), std::fs::Permissions::from_mode(mode)).unwrap();
        chmod(0o300);
        pull.take("a.out", b"one\ntwo\n".to_vec());
        let copied = pull.finish();
        chmod(0o700);
        assert_eq!((copied, log(&dir, "a.out")), (1, "one\ntwo\n".to_string()));
        // Root reads any folder, so there the copies compare, and differ too.
        assert_eq!(*filed.lock().unwrap(), [[("logs/a.out".to_string(), "mine\n".to_string())]]);
    }

    /// The record is the one a sync pull files.
    #[test]
    fn a_replaced_log_is_filed_as_an_overwritten_local_copy() {
        let state = tempfile::tempdir().unwrap();
        file_loss(state.path(), "log-pull", vec!["logs/a.out".to_string()]);
        let filed = local_loss::load_in(state.path(), "log-pull");
        assert_eq!(filed.len(), 1);
        assert_eq!((filed[0].source, filed[0].kind), (local_loss::LossSource::Sync, local_loss::LossKind::Overwritten));
        assert_eq!((filed[0].paths.as_slice(), filed[0].recovery.as_deref()), (&["logs/a.out".to_string()][..], None));
    }
}
