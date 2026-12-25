use super::*;

const TEST_MODEL: Model = Model {
    id: "fixture",
    repository: "",
    revision: "",
    license: "",
    files: &[FilePin {
        name: "config.json",
        bytes: 3,
        sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    }],
};

#[test]
fn rejects_bad_digest_and_unexpected_files_before_publication() {
    let models = tempfile::tempdir().unwrap();
    let downloads = tempfile::tempdir().unwrap();
    let cancel = AtomicBool::new(false);
    for (contents, unexpected) in [(b"xyz", false), (b"abc", true)] {
        let result = stage_and_publish(
            &TEST_MODEL,
            models.path(),
            downloads.path(),
            &cancel,
            |path| {
                fs::write(path.join("config.json"), contents).unwrap();
                if unexpected {
                    fs::write(path.join("model.py"), b"").unwrap();
                }
                Ok(())
            },
        );
        assert!(result.is_err());
        assert!(!models.path().join(TEST_MODEL.id).exists());
        assert_eq!(fs::read_dir(downloads.path()).unwrap().count(), 0);
    }
}

#[test]
fn cancellation_cleans_stage_and_retry_publishes_once() {
    let models = tempfile::tempdir().unwrap();
    let downloads = tempfile::tempdir().unwrap();
    let cancel = AtomicBool::new(false);
    let publish = || {
        stage_and_publish(
            &TEST_MODEL,
            models.path(),
            downloads.path(),
            &cancel,
            |path| {
                assert!(!models.path().join(TEST_MODEL.id).exists());
                fs::write(path.join("config.json"), b"abc").unwrap();
                Ok(())
            },
        )
    };
    assert!(stage_and_publish(
        &TEST_MODEL,
        models.path(),
        downloads.path(),
        &cancel,
        |path| {
            fs::write(path.join("config.json"), b"abc").unwrap();
            cancel.store(true, Ordering::Relaxed);
            Ok(())
        }
    )
    .is_err());
    assert_eq!(fs::read_dir(downloads.path()).unwrap().count(), 0);
    cancel.store(false, Ordering::Relaxed);
    publish().unwrap();
    publish().unwrap();
    assert_eq!(
        fs::read(models.path().join(TEST_MODEL.id).join("config.json")).unwrap(),
        b"abc"
    );
}

#[cfg(unix)]
#[test]
fn refuses_files_redirecting_outside_the_store() {
    let models = tempfile::tempdir().unwrap();
    let downloads = tempfile::tempdir().unwrap();
    let outside = tempfile::NamedTempFile::new().unwrap();
    fs::write(outside.path(), b"abc").unwrap();
    for hard_link in [false, true] {
        assert!(stage_and_publish(
            &TEST_MODEL,
            models.path(),
            downloads.path(),
            &AtomicBool::new(false),
            |path| {
                let destination = path.join("config.json");
                if hard_link {
                    fs::hard_link(outside.path(), destination).unwrap();
                } else {
                    std::os::unix::fs::symlink(outside.path(), destination).unwrap();
                }
                Ok(())
            },
        )
        .is_err());
        assert!(!models.path().join(TEST_MODEL.id).exists());
    }
}

/// The one live model of a fresh store, published through the real path.
fn published() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let store = tempfile::tempdir().unwrap();
    let (models, downloads) = (store.path().join("models"), store.path().join("downloads"));
    fs::create_dir(&models).unwrap();
    fs::create_dir(&downloads).unwrap();
    fetch_into(&models, &downloads).unwrap();
    (store, models, downloads)
}

fn fetch_into(models: &Path, downloads: &Path) -> Result<(), String> {
    stage_and_publish(&TEST_MODEL, models, downloads, &AtomicBool::new(false), |path| {
        fs::write(path.join("config.json"), b"abc").map_err(io_error)
    })
}

#[test]
fn a_damaged_copy_is_replaced_by_the_next_download_and_can_be_deleted() {
    type Damage = fn(&Path);
    let damages: [Damage; 4] = [
        |live| fs::remove_file(live.join("config.json")).unwrap(),
        |live| fs::write(live.join("config.json"), b"abcd").unwrap(),
        // The right size, so only the hash tells.
        |live| fs::write(live.join("config.json"), b"abd").unwrap(),
        |live| fs::write(live.join("notes.txt"), b"mine").unwrap(),
    ];
    for damage in damages {
        let (_store, models, downloads) = published();
        let live = models.join(TEST_MODEL.id);
        damage(&live);
        // A failed or cancelled repair leaves what was there.
        let cancel = AtomicBool::new(false);
        assert!(stage_and_publish(&TEST_MODEL, &models, &downloads, &cancel, |_| Err("offline".into())).is_err());
        assert!(live.is_dir());
        fetch_into(&models, &downloads).unwrap();
        verify(&live, &TEST_MODEL, Some(&cancel)).unwrap();
        damage(&live);
        discard(&live, &downloads).unwrap();
        assert!(!live.exists());
        assert_eq!(fs::read_dir(&downloads).unwrap().count(), 0);
        fetch_into(&models, &downloads).unwrap();
    }
}

#[cfg(unix)]
#[test]
fn deleting_a_linked_model_leaves_the_target() {
    let (store, models, downloads) = published();
    let live = models.join(TEST_MODEL.id);
    let outside = store.path().join("outside");
    fs::rename(&live, &outside).unwrap();
    std::os::unix::fs::symlink(&outside, &live).unwrap();
    assert!(verified_at(&models, &[TEST_MODEL], &AtomicBool::new(false)).unwrap().is_empty());
    discard(&live, &downloads).unwrap();
    assert!(live.symlink_metadata().is_err());
    assert!(outside.join("config.json").is_file());
}

#[test]
fn finder_files_do_not_damage_a_model_or_the_store() {
    let (_store, models, _) = published();
    let live = models.join(TEST_MODEL.id);
    for dir in [&models, &live] {
        fs::write(dir.join(FINDER_FILE), b"view settings").unwrap();
    }
    let cancel = AtomicBool::new(false);
    verify(&live, &TEST_MODEL, Some(&cancel)).unwrap();
    assert_eq!(verified_at(&models, &[TEST_MODEL], &cancel).unwrap(), std::slice::from_ref(&live));
    // Only the file Finder writes, not whatever carries its name.
    fs::remove_file(live.join(FINDER_FILE)).unwrap();
    fs::create_dir(live.join(FINDER_FILE)).unwrap();
    assert!(verify(&live, &TEST_MODEL, None).is_err());
}

#[test]
fn a_start_is_shown_only_whole_models_and_refused_for_a_wrong_hash() {
    let store = tempfile::tempdir().unwrap();
    let absent = store.path().join("absent");
    let cancel = AtomicBool::new(false);
    assert!(verified_at(&absent, &[TEST_MODEL], &cancel).unwrap().is_empty());
    assert!(!absent.exists());

    let (_store, models, _) = published();
    let live = models.join(TEST_MODEL.id);
    fs::create_dir(models.join("unrecognized")).unwrap();
    fs::write(models.join("unrecognized").join("config.json"), b"abc").unwrap();
    assert_eq!(verified_at(&models, &[TEST_MODEL], &cancel).unwrap(), std::slice::from_ref(&live));
    fs::write(live.join("config.json"), b"abd").unwrap();
    assert_eq!(verified_at(&models, &[TEST_MODEL], &cancel).unwrap_err(), DAMAGED);
    // A quit during the hash is not damage.
    assert_ne!(verified_at(&models, &[TEST_MODEL], &AtomicBool::new(true)).unwrap_err(), DAMAGED);
    fs::write(live.join("config.json"), b"ab").unwrap();
    assert!(verified_at(&models, &[TEST_MODEL], &cancel).unwrap().is_empty());
}

#[test]
fn another_windows_server_keeps_its_models() {
    let state = tempfile::tempdir().unwrap();
    let instance = managed_omlx::create_in(state.path()).unwrap();
    let id = catalog()[0].id;
    let live = model_dir(&instance).unwrap().join(id);
    fs::create_dir(&live).unwrap();
    // The other process: a lock on an open file of its own.
    let path = crate::services::process_lease::path_in(state.path(), "managed-omlx");
    let other = crate::storage::FileLock::try_exclusive(&path).unwrap().unwrap();
    assert!(remove(&instance, id, true).unwrap_err().starts_with(process::BUSY));
    assert!(claim(&instance).unwrap_err().starts_with(process::BUSY));
    assert!(live.is_dir());
    drop(other);
    let free = || crate::storage::FileLock::try_exclusive(&path).unwrap().is_some();
    let change = claim(&instance).unwrap();
    assert!(!free(), "a download holds it to its end");
    drop(change);
    remove(&instance, id, true).unwrap();
    assert!(!live.exists() && free());
}

#[test]
fn the_catalog_pins_a_commit_and_plain_data_files() {
    for model in catalog() {
        assert!(model.revision.len() == 40 && model.revision.bytes().all(|b| b.is_ascii_hexdigit()));
        assert_eq!(Path::new(model.id).components().count(), 1);
        for file in model.files {
            assert!(file.sha256.len() == 64 && file.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
            assert!(file.name.ends_with(".json") || file.name.ends_with(".txt") || file.name.ends_with(".safetensors"));
            assert_eq!(Path::new(file.name).components().count(), 1);
        }
    }
}

#[cfg(unix)]
mod transfers {
    use super::*;
    use std::time::Instant;

    fn sleeper(pid_file: &Path) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg("echo $$ > \"$1.new\"; mv \"$1.new\" \"$1\"; exec sleep 60").arg("sh").arg(pid_file);
        command
    }

    fn pid_in(file: &Path) -> i32 {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if let Some(pid) = fs::read_to_string(file).ok().and_then(|text| text.trim().parse().ok()) {
                return pid;
            }
            assert!(Instant::now() < deadline, "the download never started");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn gone(pid: i32) -> bool {
        // SAFETY: signal 0 only tests for the process.
        unsafe { libc::kill(pid, 0) != 0 }
    }

    #[test]
    fn a_cancelled_download_ends_its_process() {
        let dir = tempfile::tempdir().unwrap();
        let (pid_file, cancel) = (dir.path().join("pid"), AtomicBool::new(false));
        let transfers = Transfers::new();
        std::thread::scope(|scope| {
            let run = scope.spawn(|| transfers.run(sleeper(&pid_file), &dir.path().join("file"), 1, &cancel, |_| ()));
            let pid = pid_in(&pid_file);
            cancel.store(true, Ordering::SeqCst);
            assert!(run.join().unwrap().is_err());
            assert!(gone(pid));
        });
    }

    #[test]
    fn quitting_returns_only_once_the_download_is_reaped() {
        let dir = tempfile::tempdir().unwrap();
        let (pid_file, cancel) = (dir.path().join("pid"), AtomicBool::new(false));
        let transfers = Transfers::new();
        std::thread::scope(|scope| {
            let run = scope.spawn(|| transfers.run(sleeper(&pid_file), &dir.path().join("file"), 1, &cancel, |_| ()));
            let pid = pid_in(&pid_file);
            transfers.shutdown();
            assert!(gone(pid));
            assert!(run.join().unwrap().is_err());
        });
        // And none starts after it.
        let late = dir.path().join("late");
        assert!(transfers.run(sleeper(&late), &dir.path().join("file"), 1, &cancel, |_| ()).is_err());
        assert!(!late.exists());
    }

    #[test]
    fn a_download_larger_than_its_pin_is_ended() {
        let dir = tempfile::tempdir().unwrap();
        let (pid_file, file) = (dir.path().join("pid"), dir.path().join("file"));
        fs::write(&file, b"four").unwrap();
        let result = Transfers::new().run(sleeper(&pid_file), &file, 3, &AtomicBool::new(false), |_| ());
        assert!(result.unwrap_err().contains("exceeded"));
    }
}
