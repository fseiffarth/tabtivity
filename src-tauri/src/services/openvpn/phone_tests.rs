//! The connect a phone types: what its script shows and how it ends.
use super::*;

/// The whole log reaches the phone once and in order, whether it was there at
/// once or came while the script waited, and nothing it starts has to hear a
/// signal: one sent to a child just forked can be lost, which left the script
/// waiting on its `tail -f` for good. The `tail` on this PATH never hears one.
#[test]
fn a_phone_connect_script_shows_its_log_and_ends_without_signalling_a_child() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let deaf = dir.path().join("tail");
    std::fs::write(&deaf, "#!/bin/sh\ntrap '' TERM\nexec sleep 40\n").unwrap();
    std::fs::set_permissions(&deaf, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = std::env::join_paths(
        std::iter::once(dir.path().to_path_buf()).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())),
    )
    .unwrap();
    for (name, launch) in [
        ("at once", "printf '%s\\n' one two 'Initialization Sequence Completed' > \"$1\""),
        ("later", "echo one > \"$1\"; (sleep 2; printf '%s\\n' two 'Initialization Sequence Completed' >> \"$1\") > /dev/null 2>&1 &"),
    ] {
        let log = dir.path().join(format!("{name}.log"));
        let script = dir.path().join(format!("{name}.sh"));
        std::fs::write(&log, "").unwrap();
        let launch: Vec<String> = ["/bin/sh", "-c", launch, "sh", &log.to_string_lossy()].map(str::to_string).to_vec();
        std::fs::write(&script, phone_script(Path::new("/bin/true"), &launch, &[], &log)).unwrap();
        let start = Instant::now();
        let out = std::process::Command::new("/bin/sh").arg(&script).env("PATH", &path).output().unwrap();
        assert!(start.elapsed() < Duration::from_secs(30), "{name}: waited on a child that missed its signal");
        assert_eq!(out.status.code(), Some(0), "{name}: {out:?}");
        assert_eq!(String::from_utf8_lossy(&out.stdout), "one\ntwo\nInitialization Sequence Completed\n", "{name}: {out:?}");
    }
}

/// The last line counts when it has no newline yet: the script stops on what
/// that line says, so it must also show it.
#[test]
fn a_phone_connect_script_shows_a_last_line_without_its_newline() {
    let dir = tempfile::tempdir().unwrap();
    let (log, script) = (dir.path().join("log"), dir.path().join("connect.sh"));
    std::fs::write(&log, "").unwrap();
    let body = "printf 'one\\nInitialization Sequence Completed' > \"$1\"";
    let launch: Vec<String> = ["/bin/sh", "-c", body, "sh", &log.to_string_lossy()].map(str::to_string).to_vec();
    std::fs::write(&script, phone_script(Path::new("/bin/true"), &launch, &[], &log)).unwrap();
    let out = std::process::Command::new("/bin/sh").arg(&script).output().unwrap();
    assert_eq!(out.status.code(), Some(0), "{out:?}");
    // BSD and busybox `sed` add the newline.
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim_end(), "one\nInitialization Sequence Completed", "{out:?}");
}

/// A connect that is prepared and then refused leaves nothing: not the script,
/// the login file or the log, and no claim or management endpoint. A tunnel that
/// is up by then keeps its claim.
#[cfg(target_os = "linux")]
#[test]
fn a_prepared_connect_nobody_runs_is_taken_back() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("refused.ovpn");
    std::fs::write(&file, "client\nauth-user-pass\n").unwrap();
    let cfg = file.to_string_lossy().into_owned();
    let prepare = || {
        prepare_phone_connect(&cfg, Path::new("/usr/bin/sudo"), Path::new("/usr/sbin/openvpn"), Some("u"), Some("pw"), None).unwrap();
    };
    let made = |ext: &str| runtime_dir().join(format!("{}.{ext}", phone_stem(&cfg)));
    let files = [made("sh"), made("auth"), made("log"), management_portfile(&cfg), management_pwfile(&cfg)];

    prepare();
    assert!(files.iter().all(|f| f.exists()), "{files:?}");
    assert!(has_interactive_claim(&cfg));
    // On the config as a caller may spell it, and a second time for nothing.
    for spelled in [format!(" {cfg} "), cfg.clone()] {
        discard_phone_connect(&spelled);
        assert!(files.iter().all(|f| !f.exists()), "{files:?}");
        assert!(!has_interactive_claim(&cfg));
    }

    prepare();
    std::fs::write(interactive_pidfile(&cfg), format!("{}\n", std::process::id())).unwrap();
    discard_phone_connect(&cfg);
    assert!(!made("auth").exists() && !made("sh").exists());
    assert!(has_interactive_claim(&cfg) && made("log").exists(), "a live tunnel stays killable");
    interactive_registry().lock_ok().remove(&cfg);
    for left in [interactive_pidfile(&cfg), made("log"), management_portfile(&cfg), management_pwfile(&cfg)] {
        let _ = std::fs::remove_file(left);
    }
}

/// A login of the same config that was already waiting for its password (a
/// desktop terminal's, or an earlier phone tab's) keeps the claim when a phone
/// connect prepared after it is taken back: its tunnel may still come up, and
/// without the claim nothing would show or stop it. So does a login that began
/// after the phone's. What the phone's own wrote goes either way.
#[cfg(target_os = "linux")]
#[test]
fn taking_a_phone_connect_back_keeps_the_claim_of_another_login() {
    let dir = tempfile::tempdir().unwrap();
    for phone_first in [false, true] {
        let file = dir.path().join(format!("shared-{phone_first}.ovpn"));
        std::fs::write(&file, "client\nauth-user-pass\n").unwrap();
        let cfg = file.to_string_lossy().into_owned();
        let desktop = || interactive_connect_argv(&cfg).map(drop).unwrap();
        let phone = || {
            prepare_phone_connect(&cfg, Path::new("/usr/bin/sudo"), Path::new("/usr/sbin/openvpn"), Some("u"), Some("pw"), None)
                .map(drop)
                .unwrap()
        };
        if phone_first { phone(); desktop() } else { desktop(); phone() }
        discard_phone_connect(&cfg);
        assert!(has_interactive_claim(&cfg), "phone first: {phone_first}");
        let left = |ext: &str| runtime_dir().join(format!("{}.{ext}", phone_stem(&cfg))).exists();
        assert!(!left("sh") && !left("auth"), "phone first: {phone_first}");

        // The other login's tunnel comes up: seen, and stoppable.
        std::fs::write(interactive_pidfile(&cfg), format!("{}\n", std::process::id())).unwrap();
        assert!(is_connected(&cfg), "phone first: {phone_first}");
        interactive_registry().lock_ok().remove(&cfg);
    }
}
