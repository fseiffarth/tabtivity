//! The `security` in front of macOS's for Claude Code (installed on macOS
//! only), so its login stays in `~/.claude/.credentials.json`.
//!
//! macOS looks for the login keychain under `$HOME`, and an agent's `$HOME` is
//! its scope's home, where there is none: Claude's keychain write raised
//! "Keychain Not Found", and a sign-in would have been that scope's alone.
//! When the keychain refuses the write, Claude keeps the login in the file
//! `agent_auth` shares, as it always does on Linux. It has no setting for that
//! (looked for in 2.1.329 and 2.1.355), but it runs `security` by name through
//! PATH, where [`crate::services::agent_bin::bin_dir`] is first.
//!
//! **Why a shim and not a Seatbelt rule.** Claude tells "no such item" (exit
//! 44) from "could not read" (anything else, a `security` it may not run
//! included), and after a failed read it skips the write altogether, the file
//! too: refusing to run `/usr/bin/security` breaks the sign-in. So a read
//! answers 44 and a write fails. Checked by running the credential module of
//! Claude's 2.1.329 macOS build against both answers.
//!
//! Only an agent's home ([`crate::services::agent_home`]) and only Claude's
//! `Claude Code-…` items are answered here; the rest is the real `security`'s,
//! in a user's shell tab all of it. That leaves the item named `Claude Code`,
//! a Console login's API key, for which Claude has no file.

use std::path::{Path, PathBuf};

/// The folder holding this shim alone, for a probe: its fence hides
/// `<state_dir>/bin`, whose CLI shims it must not find (`install_fence::probe`).
pub fn probe_dir_in(state_dir: &Path) -> PathBuf {
    state_dir.join("bin").join("probe")
}

/// Bring both copies up to date. Replaced by rename: a `security` that is
/// running, or starting, never sees half a script.
#[cfg(any(target_os = "macos", all(test, unix)))]
pub fn install_in(state_dir: &Path) -> Result<(), String> {
    let script = script_for("/usr/bin/security", &crate::services::agent_home::homes_root_in(state_dir));
    for dir in [state_dir.join("bin"), probe_dir_in(state_dir)] {
        let path = dir.join("security");
        if std::fs::read(&path).ok().as_deref() != Some(script.as_bytes()) {
            std::fs::create_dir_all(&dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
            crate::storage::write_private_atomic_mode(&path, script.as_bytes(), 0o755)?;
        }
    }
    Ok(())
}

/// `path` (a PATH value) with `dir` in front.
#[cfg(any(target_os = "macos", all(test, unix)))]
pub fn in_front_of(dir: &Path, path: &std::ffi::OsStr) -> std::ffi::OsString {
    let dirs = std::iter::once(dir.to_path_buf()).chain(std::env::split_paths(path));
    std::env::join_paths(dirs).unwrap_or_else(|_| path.to_os_string())
}

/// `security -i` reads its commands from stdin, which is how Claude hands over
/// a secret; the forwarded ones go through a shell builtin, so none is ever an
/// argument another process could list.
#[cfg(any(target_os = "macos", all(test, unix)))]
fn script_for(real: &str, homes_root: &Path) -> String {
    let quoted = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    format!(
        r#"#!/bin/sh
# {app} security shim: Claude Code in an agent home keeps its login in its file (services::keychain_shim).
real={real}
case "${{HOME-}}" in
  {homes}/*) ;;
  *) exec "$real" "$@" ;;
esac
refuse() {{
  echo "security: {app} keeps this login in ~/.claude/.credentials.json, not in the keychain" >&2
  exit 1
}}
case "${{1-}}" in
  find-generic-password|delete-generic-password|add-generic-password)
    service= prev=
    for arg in "$@"; do
      if [ "$prev" = -s ]; then service=$arg; fi
      prev=$arg
    done
    case "$service" in
      'Claude Code-'*)
        if [ "$1" = add-generic-password ]; then refuse; fi
        echo "security: The specified item could not be found in the keychain." >&2
        exit 44 ;;
    esac ;;
  show-keychain-info)
    if [ $# -eq 1 ]; then refuse; fi ;;
  -i)
    if [ $# -eq 1 ] && [ ! -t 0 ]; then
      commands=$(cat)
      case "$commands" in
        *[\"\']'Claude Code-'*) refuse ;;
      esac
      printf '%s\n' "$commands" | "$real" -i
      exit $?
    fi ;;
esac
exec "$real" "$@"
"#,
        app = crate::brand::DISPLAY,
        real = quoted(real),
        homes = quoted(&homes_root.to_string_lossy()),
    )
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    use std::process::{Command, Output, Stdio};

    struct Setup {
        _tmp: tempfile::TempDir,
        shim: PathBuf,
        agent_home: PathBuf,
        user_home: PathBuf,
    }

    /// The shim in front of a `security` that says what it was asked, under a
    /// state dir named as macOS names it (a space) and with a quote.
    fn setup() -> Setup {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path().join("Application Support").join("it's");
        let homes = crate::services::agent_home::homes_root_in(&state);
        let (agent_home, user_home) = (homes.join("p"), tmp.path().join("user"));
        std::fs::create_dir_all(&agent_home).unwrap();
        std::fs::create_dir_all(&user_home).unwrap();
        let real = tmp.path().join("real");
        let echo = "#!/bin/sh\necho \"real:$*\"\n[ \"$1\" = -i ] && cat\nexit 7\n";
        crate::storage::write_private_atomic_mode(&real, echo.as_bytes(), 0o755).unwrap();
        let shim = tmp.path().join("security");
        let script = script_for(&real.to_string_lossy(), &homes);
        crate::storage::write_private_atomic_mode(&shim, script.as_bytes(), 0o755).unwrap();
        Setup { _tmp: tmp, shim, agent_home, user_home }
    }

    fn run(shim: &Path, home: &Path, args: &[&str], stdin: &str) -> Output {
        crate::test_util::output_retrying_busy(|| {
            let mut child = Command::new(shim)
                .args(args)
                .env("HOME", home)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()?;
            // The shim may answer without reading its stdin.
            let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
            child.wait_with_output()
        })
        .unwrap()
    }

    const LOGIN: &str = "Claude Code-credentials";
    const ADD: &str = "add-generic-password -U -a \"u\" -s \"Claude Code-credentials\" -X 7b7d\n";

    /// Exit 44 is "no such item" to Claude, any other failure "could not read",
    /// after which it writes the login nowhere. A write must fail with neither
    /// 44 nor 36 (a locked keychain, which it waits for).
    #[test]
    fn claudes_login_items_are_missing_and_cannot_be_written_in_an_agent_home() {
        let s = setup();
        for service in [LOGIN, "Claude Code-credentials-0a1b2c3d", "Claude Code-write-check"] {
            for args in [&["find-generic-password", "-a", "u", "-w", "-s", service][..], &["delete-generic-password", "-a", "u", "-s", service]] {
                let out = run(&s.shim, &s.agent_home, args, "");
                assert_eq!(out.status.code(), Some(44), "{args:?}");
                assert!(out.stdout.is_empty(), "{args:?}");
            }
        }
        for (args, stdin) in [
            (&["-i"][..], ADD),
            (&["add-generic-password", "-U", "-a", "u", "-s", LOGIN, "-X", "7b7d"], ""),
            (&["show-keychain-info"], ""),
        ] {
            let out = run(&s.shim, &s.agent_home, args, stdin);
            assert_eq!(out.status.code(), Some(1), "{args:?}");
            assert!(out.stdout.is_empty(), "{args:?}");
            assert!(String::from_utf8_lossy(&out.stderr).contains(".credentials.json"), "{args:?}");
        }
    }

    #[test]
    fn everything_else_is_the_real_securitys() {
        let s = setup();
        let find = ["find-generic-password", "-a", "u", "-w", "-s", LOGIN];
        let out = run(&s.shim, &s.user_home, &find, "");
        assert_eq!((out.status.code(), out.stdout.starts_with(b"real:find-generic-password")), (Some(7), true));
        let out = run(&s.shim, &s.user_home, &["-i"], ADD);
        assert_eq!(String::from_utf8_lossy(&out.stdout), format!("real:-i\n{ADD}"));

        // A Console login's API key, and any other program's item.
        for service in ["Claude Code", "gh:github.com"] {
            let out = run(&s.shim, &s.agent_home, &["find-generic-password", "-s", service], "");
            assert_eq!(out.status.code(), Some(7), "{service}");
        }
        let other = "add-generic-password -a \"u\" -s \"Claude Code\" -X 00\n";
        let out = run(&s.shim, &s.agent_home, &["-i"], other);
        assert_eq!((out.status.code(), String::from_utf8_lossy(&out.stdout).into_owned()), (Some(7), format!("real:-i\n{other}")));
        assert_eq!(run(&s.shim, &s.agent_home, &["list-keychains"], "").status.code(), Some(7));
    }

    #[test]
    fn install_writes_both_copies_once_and_repairs_a_changed_one() {
        let tmp = tempfile::tempdir().unwrap();
        install_in(tmp.path()).unwrap();
        let copies = [tmp.path().join("bin").join("security"), probe_dir_in(tmp.path()).join("security")];
        let script = std::fs::read(&copies[0]).unwrap();
        let modified = std::fs::metadata(&copies[0]).unwrap().modified().unwrap();
        for copy in &copies {
            assert_eq!(std::fs::read(copy).unwrap(), script);
            assert_eq!(std::fs::metadata(copy).unwrap().permissions().mode() & 0o777, 0o755);
        }
        install_in(tmp.path()).unwrap();
        assert_eq!(std::fs::metadata(&copies[0]).unwrap().modified().unwrap(), modified);
        std::fs::write(&copies[1], b"changed").unwrap();
        install_in(tmp.path()).unwrap();
        assert_eq!(std::fs::read(&copies[1]).unwrap(), script);
        // The probe's folder offers nothing but the shim, and comes first.
        assert_eq!(std::fs::read_dir(probe_dir_in(tmp.path())).unwrap().count(), 1);
        let path = in_front_of(&probe_dir_in(tmp.path()), std::ffi::OsStr::new("/usr/bin:/bin"));
        assert_eq!(std::env::split_paths(&path).next(), Some(probe_dir_in(tmp.path())));
        assert_eq!(std::env::split_paths(&path).count(), 3);
    }
}
