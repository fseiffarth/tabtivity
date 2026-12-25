//! The `.deb` install's update: find out that the running binary came from the
//! package, and write the line that installs the verified download with `apt`.
//!
//! The line is run by the user's click in a visible terminal tab, where `sudo`
//! can ask for its password. The staging folder is the user's own, so the file
//! could change between Tabtivity's check and that password: root therefore
//! copies it into a folder only root can write, checks the signed release's
//! SHA-256 on the copy, and installs the copy.

use std::path::Path;

/// What root runs; `$1` is the staged package, `$2` its verified digest.
/// The folder and copy are made readable so `apt`'s own `_apt` user can open
/// them; only root can write them. `--reinstall` because a release can carry
/// the running build's version number with other code (`other_build`).
const ROOT_SCRIPT: &str = "set -e; d=$(mktemp -d); trap 'rm -rf \"$d\"' EXIT; \
     cp -- \"$1\" \"$d/update.deb\"; chmod 755 \"$d\"; chmod 644 \"$d/update.deb\"; \
     echo \"$2  $d/update.deb\" | sha256sum -c -; \
     apt install --reinstall \"$d/update.deb\"";

/// The terminal line that installs `staged`, whose verified digest is `sha256`.
pub(super) fn install_command(staged: &Path, sha256: &str) -> String {
    format!(
        "sudo sh -c {} sh {} {}",
        crate::quote::posix(ROOT_SCRIPT),
        crate::quote::posix(&staged.to_string_lossy()),
        crate::quote::posix(sha256),
    )
}

/// Whether `dpkg-query -S <exe>` output names `package` as the owner of
/// exactly `exe` (`pkg: /path`, `pkg:arch: /path`, `a, b: /path`).
fn owned_by(output: &str, exe: &Path, package: &str) -> bool {
    output.lines().any(|line| {
        line.rsplit_once(": ").is_some_and(|(owners, path)| {
            Path::new(path) == exe
                && owners.split(", ").any(|owner| owner.split(':').next() == Some(package))
        })
    })
}

/// Whether the program at `exe` is the desktop package's own file. A `cargo`
/// build, a copy in a home folder or `/usr/local` is not, and nothing is asked
/// for a path outside `/usr`. `query` is `dpkg-query -S`, `None` without it.
fn is_packaged(exe: &Path, query: impl FnOnce(&Path) -> Option<String>) -> bool {
    // Linux names a replaced binary `<path> (deleted)` (an update already
    // installed under the running app).
    let text = exe.to_string_lossy();
    let exe = Path::new(text.strip_suffix(" (deleted)").unwrap_or(&text));
    exe.starts_with("/usr")
        && !exe.starts_with("/usr/local")
        && query(exe).is_some_and(|out| owned_by(&out, exe, crate::app_slug!()))
}

/// [`is_packaged`] for the running program, asked once per run.
pub(super) fn running_from_deb() -> bool {
    static ANSWER: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ANSWER.get_or_init(|| {
        cfg!(target_os = "linux")
            && std::env::current_exe().is_ok_and(|exe| {
                is_packaged(&exe, |exe| {
                    let dpkg = crate::paths::system_executable("dpkg-query")?;
                    let out = crate::paths::command_no_window(dpkg).arg("-S").arg(exe).output().ok()?;
                    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
                })
            })
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn owner(package: &str) -> impl FnOnce(&Path) -> Option<String> + '_ {
        move |exe| Some(format!("{package}: {}\n", exe.display()))
    }

    #[test]
    fn only_the_packages_own_file_under_usr_counts_as_a_deb_install() {
        let slug = crate::app_slug!();
        let exe = Path::new("/usr").join("bin").join(slug);
        assert!(is_packaged(&exe, owner(slug)));
        assert!(is_packaged(&exe, owner(&format!("{slug}:amd64"))));
        assert!(is_packaged(&exe, owner(&format!("other, {slug}"))));
        let replaced = format!("{} (deleted)", exe.display());
        assert!(is_packaged(Path::new(&replaced), owner(slug)));
        // Someone else's package, no package at all, or a file beside it.
        assert!(!is_packaged(&exe, owner("something-else")));
        assert!(!is_packaged(&exe, owner(&format!("{slug}-server"))));
        assert!(!is_packaged(&exe, |_| None));
        assert!(!is_packaged(&exe, |_| Some(format!("{slug}: /usr/bin/other\n"))));
        // A cargo build or a hand copy: dpkg is not even asked.
        for path in ["/home/u/project/target/release/app", "/usr/local/bin/app", "/opt/app/app"] {
            assert!(!is_packaged(Path::new(path), |_| panic!("asked for {path}")), "{path}");
        }
    }

    #[test]
    fn the_install_line_runs_sudo_and_quotes_the_staged_path() {
        let line = install_command(Path::new("/home/a b/it's/update.deb"), "ab12");
        assert!(line.starts_with("sudo sh -c '"), "{line}");
        assert!(line.contains("apt install --reinstall"), "{line}");
        assert!(line.ends_with(&format!(" sh {} 'ab12'", crate::quote::posix("/home/a b/it's/update.deb"))), "{line}");
    }

    /// The root part, run without root against a stand-in `apt`: it installs a
    /// copy that matches the digest, and nothing that does not.
    #[cfg(target_os = "linux")]
    #[test]
    fn apt_gets_a_copy_that_matched_the_digest_and_nothing_else() {
        use sha2::Digest;
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let staged = dir.path().join("new version.deb");
        std::fs::write(&staged, b"package").unwrap();
        let apt = dir.path().join("apt");
        let log = dir.path().join("log");
        std::fs::write(&apt, format!("#!/bin/sh\ncat \"$3\" > {}\n", crate::quote::posix(&log.to_string_lossy()))).unwrap();
        std::fs::set_permissions(&apt, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = format!("{}:/usr/bin:/bin", dir.path().display());
        let run = |sha: &str| {
            std::process::Command::new("sh")
                .args(["-c", ROOT_SCRIPT, "sh"])
                .arg(&staged)
                .arg(sha)
                .env("PATH", &path)
                .env("TMPDIR", dir.path())
                .output()
                .unwrap()
        };
        assert!(!run(&"0".repeat(64)).status.success());
        assert!(!log.exists(), "apt ran on a file that does not match");
        let sha = crate::digest::hex(&sha2::Sha256::digest(b"package"));
        assert!(run(&sha).status.success());
        assert_eq!(std::fs::read(&log).unwrap(), b"package");
    }
}
