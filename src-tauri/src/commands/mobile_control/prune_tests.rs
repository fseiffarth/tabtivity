use super::prune_old_versions;

#[test]
fn prune_keeps_the_installed_version_and_removes_every_other() {
    let temp = tempfile::tempdir().expect("temp directory");
    let bin = temp.path().join("bin");
    for version in ["0.1.52", "0.1.57", "0.1.58"] {
        let dir = bin.join(version);
        std::fs::create_dir_all(&dir).expect("version directory");
        std::fs::write(dir.join(concat!(crate::app_slug!(), "-mobile-host")), b"host").expect("binary");
    }
    // A stray file beside the version directories — the control dir also
    // holds sockets and json, and a sweep here must not reach outside its
    // own shape.
    std::fs::write(bin.join("notes.txt"), b"x").expect("stray");

    prune_old_versions(&bin, "0.1.58");

    assert!(bin.join("0.1.58").exists(), "the installed version stays");
    assert!(!bin.join("0.1.52").exists());
    assert!(!bin.join("0.1.57").exists());
    assert!(bin.join("notes.txt").exists(), "files are not version dirs");
}

#[tokio::test]
async fn turning_mobile_off_removes_every_copy_and_nothing_else() {
    let temp = tempfile::tempdir().expect("temp directory");
    let control = temp.path();
    for version in ["0.1.52", "0.1.58"] {
        std::fs::create_dir_all(control.join("bin").join(version)).expect("version directory");
    }
    std::fs::write(control.join("devices.json"), b"{}").expect("devices");
    let session_host = control.join("session-host").join("0.1.52");
    std::fs::create_dir_all(&session_host).expect("session host");
    super::remove_host_copies(control).await;
    assert!(!control.join("bin").exists());
    assert!(control.join("devices.json").exists() && session_host.exists());
    super::remove_host_copies(control).await;
}

#[test]
fn prune_is_a_no_op_when_the_store_does_not_exist_yet() {
    let temp = tempfile::tempdir().expect("temp directory");
    prune_old_versions(&temp.path().join("nope"), "0.1.58");
}

/// The session host's copies sit beside `bin/`, never in it: a phone
/// install's prune leaves a running host's executable alone.
#[test]
fn prune_never_reaches_the_session_hosts_copies() {
    use crate::services::session_host::copies;
    let temp = tempfile::tempdir().expect("temp directory");
    let control = temp.path();
    let host_copy = copies::copy_path(control, "0.1.52");
    std::fs::create_dir_all(host_copy.parent().unwrap()).expect("host copy directory");
    std::fs::write(&host_copy, b"host").expect("host copy");
    let bin = control.join("bin");
    for version in ["0.1.52", "0.1.58"] {
        std::fs::create_dir_all(bin.join(version)).expect("version directory");
    }
    prune_old_versions(&bin, "0.1.58");
    assert!(!bin.join("0.1.52").exists());
    assert!(host_copy.is_file(), "the session host's copy survives");
}
