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
