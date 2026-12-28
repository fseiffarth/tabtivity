//! What an installed update leaves on the disk: the download in the staging
//! folder (44–150 MB each) and, for an AppImage, the version it replaced.

use super::*;
use std::time::Duration;

/// How long the new version runs before the one it replaced goes.
const SETTLED: Duration = Duration::from_secs(120);

/// A `.part` this fresh may be another process's running download.
const PART_IS_LIVE: Duration = Duration::from_secs(60 * 60);

/// Held by a download and by the start-up sweep: never both.
pub(super) static STAGING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Start-up, on its own thread: drop the downloads this build no longer needs,
/// then, once it has run for a while, the AppImage it replaced.
pub fn sweep_after_start() {
    if crate::services::server::is_server() || runs_from_a_disk_image() {
        return;
    }
    let dir = staging_dir();
    if let Ok(_held) = STAGING.try_lock() {
        let keep = wanted_download(&dir);
        remove_downloads(&dir, keep.as_deref());
    }
    let Some(image) = running_appimage_path() else {
        return;
    };
    std::thread::sleep(SETTLED);
    remove_replaced_appimage(&image);
}

/// Started straight from the mounted `.dmg`, which may be the download itself.
fn runs_from_a_disk_image() -> bool {
    cfg!(target_os = "macos") && std::env::current_exe().is_ok_and(|exe| exe.starts_with("/Volumes"))
}

/// The downloaded file this build can still install: one newer than it, or one
/// it fetched itself. After the update ran, neither holds.
fn wanted_download(dir: &Path) -> Option<String> {
    let receipt: DownloadReceipt = serde_json::from_slice(&std::fs::read(dir.join(RECEIPT)).ok()?).ok()?;
    let current = current_version();
    let fetched_by_this_build = receipt.source_version == current
        && receipt.source_commit.as_deref() == build_commit()
        && !is_newer(current, &receipt.version);
    (is_newer(&receipt.version, current) || fetched_by_this_build).then_some(receipt.name)
}

/// Remove the files in `dir` other than `keep` and its receipt. A file the app
/// is running from stays too.
pub(super) fn remove_downloads(dir: &Path, keep: Option<&str>) {
    let running = [std::env::current_exe().ok(), running_appimage_path()];
    remove_downloads_except(dir, keep, &running.into_iter().flatten().collect::<Vec<_>>());
}

fn remove_downloads_except(dir: &Path, keep: Option<&str>, running: &[PathBuf]) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let (path, name) = (entry.path(), entry.file_name());
        let kept = keep.is_some_and(|keep| name == keep || name == RECEIPT);
        if kept || running.iter().any(|live| same_file(live, &path)) || !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let fresh = || {
            let age = entry.metadata().and_then(|m| m.modified()).ok().and_then(|at| at.elapsed().ok());
            age.is_none_or(|age| age < PART_IS_LIVE)
        };
        if path.extension().is_some_and(|ext| ext == "part") && fresh() {
            continue;
        }
        // An installer still open (Windows) stays for the next start.
        let _ = std::fs::remove_file(path);
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// The `.old` that [`swap_appimage`] left beside `image`, if it is an AppImage.
fn remove_replaced_appimage(image: &Path) {
    let old = image.with_extension("old");
    if old != image && is_appimage(&old) {
        let _ = std::fs::remove_file(old);
    }
}

/// A regular file with the AppImage marks: ELF, and `AI` at byte 8.
fn is_appimage(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 10];
    path.symlink_metadata().is_ok_and(|m| m.is_file())
        && std::fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok()
        && head.starts_with(b"\x7fELF")
        && head.ends_with(b"AI")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn receipt(dir: &Path, name: &str, version: &str, source: &str) {
        let receipt = DownloadReceipt {
            name: name.into(),
            version: version.into(),
            source_version: source.into(),
            source_commit: build_commit().map(str::to_string),
            sums: String::new(),
            signature: vec![],
        };
        save_receipt(dir, &receipt).unwrap();
    }

    #[test]
    fn a_download_goes_once_its_version_runs_and_stays_until_then() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        assert_eq!(wanted_download(dir), None, "no receipt");
        receipt(dir, "new.AppImage", "9999.0.0", current_version());
        assert_eq!(wanted_download(dir).as_deref(), Some("new.AppImage"));
        // Fetched by an older build that has since become this one.
        receipt(dir, "new.AppImage", current_version(), "0.0.1");
        assert_eq!(wanted_download(dir), None);
        // Skipped over: this build is newer than what was fetched.
        receipt(dir, "new.AppImage", "0.0.2", "0.0.1");
        assert_eq!(wanted_download(dir), None);
        std::fs::write(dir.join(RECEIPT), b"{").unwrap();
        assert_eq!(wanted_download(dir), None);
    }

    #[test]
    fn only_the_wanted_download_its_receipt_and_running_files_stay() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        for name in ["old.deb", "new.deb", "run.AppImage", "live.deb.part", RECEIPT] {
            std::fs::write(dir.join(name), b"x").unwrap();
        }
        std::fs::create_dir(dir.join("folder")).unwrap();
        remove_downloads_except(dir, Some("new.deb"), &[dir.join("run.AppImage")]);
        for (name, stays) in
            [("old.deb", false), ("new.deb", true), ("run.AppImage", true), ("live.deb.part", true), (RECEIPT, true), ("folder", true)]
        {
            assert_eq!(dir.join(name).exists(), stays, "{name}");
        }
        remove_downloads_except(dir, None, &[]);
        assert!(!dir.join("new.deb").exists() && !dir.join(RECEIPT).exists());
        remove_downloads_except(&dir.join("missing"), None, &[]);
    }

    #[test]
    fn a_download_cut_off_long_ago_goes() {
        let temp = tempfile::tempdir().unwrap();
        let part = temp.path().join("a.deb.part");
        let file = std::fs::File::create(&part).unwrap();
        file.set_modified(std::time::SystemTime::now() - 2 * PART_IS_LIVE).unwrap();
        drop(file);
        remove_downloads_except(temp.path(), None, &[]);
        assert!(!part.exists());
    }

    #[test]
    fn only_a_replaced_appimage_is_removed() {
        let temp = tempfile::tempdir().unwrap();
        let image = temp.path().join("App.AppImage");
        let old = temp.path().join("App.old");
        std::fs::write(&image, b"new").unwrap();
        std::fs::write(&old, b"somebody's notes").unwrap();
        remove_replaced_appimage(&image);
        assert!(old.exists(), "not an AppImage");
        std::fs::write(&old, b"\x7fELF\x02\x01\x01\x00AI\x02rest").unwrap();
        remove_replaced_appimage(&image);
        assert!(!old.exists() && image.exists());
    }
}
