//! macOS without Apple's Command Line Tools (2442t): `/usr/bin/git` is there,
//! but a stub that raises the system "install developer tools" dialog instead
//! of answering. While that stub is the git found and no developer folder
//! holds a real one, git counts as missing and is not started: the app's own
//! "Install git" offer (`xcode-select --install`) is then the one dialog the
//! user sees, not one more for every background poll.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use app_core::sync::LockExt;

/// What a git call fails with while the tools are missing.
pub(crate) const MISSING: &str =
    "git is not installed (or not on PATH): macOS needs Apple's Command Line Tools for it (xcode-select --install).";

/// How long a "tools missing" answer stands: short, so that a finished
/// install is noticed without a restart.
const RECHECK_MISSING: Duration = Duration::from_secs(5);
/// How long a "git is there" answer stands.
const RECHECK_PRESENT: Duration = Duration::from_secs(300);

/// The last probe: when, and whether running git would have raised the dialog.
struct Gate(Option<(Instant, bool)>);

impl Gate {
    fn ask(&mut self, now: Instant, fresh: bool, probe: impl FnOnce() -> bool) -> bool {
        if let Some((at, prompts)) = self.0.filter(|_| !fresh) {
            let stands = if prompts { RECHECK_MISSING } else { RECHECK_PRESENT };
            if now.saturating_duration_since(at) < stands {
                return prompts;
            }
        }
        let prompts = probe();
        self.0 = Some((now, prompts));
        prompts
    }
}

/// Held across a probe, so callers that arrive together share one.
static GATE: Mutex<Gate> = Mutex::new(Gate(None));

/// Whether starting git now would raise the dialog instead of running it.
/// Always false off macOS.
pub(crate) fn would_prompt() -> bool {
    cfg!(target_os = "macos") && GATE.lock_ok().ask(Instant::now(), false, probe)
}

/// [`would_prompt`] asked afresh, for an answer the user is waiting on (the
/// check after "Install git", a clone).
pub(super) fn would_prompt_now() -> bool {
    cfg!(target_os = "macos") && GATE.lock_ok().ask(Instant::now(), true, probe)
}

fn probe() -> bool {
    // The git `command_no_window` will run: the root-owned system copy first.
    let resolved = crate::paths::helper_program(std::ffi::OsStr::new("git"))
        .or_else(|| crate::paths::resolve_executable("git"));
    stub_without_tools(resolved.as_deref(), || {
        let mut cmd = crate::paths::command_no_window("/usr/bin/xcode-select");
        cmd.arg("-p");
        let out = crate::paths::output_within(cmd, Duration::from_secs(5)).ok()?;
        out.status.success().then(|| PathBuf::from(String::from_utf8_lossy(&out.stdout).trim()))
    })
}

/// Whether `resolved` is the macOS git stub and the developer folder it would
/// pass the call on to is missing, or has no git yet (an install under way).
/// Pure over `developer_dir` but for that file check.
pub(super) fn stub_without_tools(resolved: Option<&Path>, developer_dir: impl FnOnce() -> Option<PathBuf>) -> bool {
    resolved.is_some_and(|p| p == Path::new("/usr/bin/git"))
        && !developer_dir().is_some_and(|dir| dir.join("usr").join("bin").join("git").is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_answer_is_kept_and_an_install_is_noticed() {
        let start = Instant::now();
        let at = |secs| start + Duration::from_secs(secs);
        let unasked = || -> bool { panic!("probed although the answer stands") };
        let mut gate = Gate(None);
        assert!(gate.ask(at(0), false, || true));
        assert!(gate.ask(at(4), false, unasked));
        assert!(!gate.ask(at(5), false, || false), "installed meanwhile");
        assert!(!gate.ask(at(299), false, unasked));
        assert!(gate.ask(at(300), true, || true), "a fresh question is always asked");
        assert!(gate.ask(at(301), false, unasked), "and its answer is kept");
        assert!(!gate.ask(at(400), false, || false));
        assert!(gate.ask(at(700), false, || true), "the tools were removed");
    }

    #[test]
    fn nothing_is_probed_off_macos() {
        if !cfg!(target_os = "macos") {
            assert!(!would_prompt() && !would_prompt_now());
        }
    }

    /// The refusal reads like any failed git run: no repo, not "no such rev".
    #[cfg(unix)]
    #[test]
    fn a_refused_call_fails_with_the_reason() {
        let out = super::super::refusing_command(MISSING).args(["status", "--porcelain"]).output().unwrap();
        assert_eq!(super::super::failed_read(&out), Some(super::super::ReadFailure::Error(MISSING.to_string())));
        assert!(out.stdout.is_empty());
    }
}
