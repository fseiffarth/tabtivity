//! Restart-on-failure for the Mobile host on Windows, the job systemd's
//! `Restart=on-failure` / `RestartSec=5` and launchd's `KeepAlive` do on
//! Linux and macOS.
//!
//! The host exits non-zero on purpose when its 30 s Tailscale Serve check
//! fails (`host::run_with`): a transient tailscaled restart, a sleep/wake or
//! a network change is enough. Linux and macOS bring it back; on Windows the
//! Run key and the window's start were bare spawns, so the phone stayed
//! offline until someone pressed Restart in Settings → Mobile.
//!
//! So on Windows `--mobile-host` is this supervisor: it runs the host as a
//! child (`--mobile-host-child`) and starts it again [`RESTART_AFTER`] after
//! any exit that is not 0. Exit 0 is the host's clean stop (an admin
//! `Shutdown`: quit, reinstall, Mobile switched off) or a configuration that
//! says off, which ends the supervisor too. Restarting is a new process
//! because the host is not re-entrant within one: its admin pipe server, the
//! relays and the core runtime outlive a stopped `run_with`.
//!
//! One supervisor per state dir: a `Local\` mutex (the session host's
//! `claim_instance`) makes a second one — the login's Run key and the
//! window's launch start racing — exit 0. A reinstall starts its supervisor
//! while the old one may still be exiting, so a held mutex is waited on for
//! [`CLAIM_WAIT`] first.

use std::time::Duration;

/// The flag the supervisor runs the host itself under (`main.rs`).
pub const CHILD_FLAG: &str = "--mobile-host-child";

/// The pause before a failed host is started again (systemd's `RestartSec`).
pub const RESTART_AFTER: Duration = Duration::from_secs(5);

/// How long a new supervisor waits for an exiting one's mutex.
pub const CLAIM_WAIT: Duration = Duration::from_secs(5);

/// What the supervisor does once its host exited with `code` (`None`: no
/// exit code, i.e. killed).
#[derive(Debug, PartialEq, Eq)]
pub enum AfterExit {
    Stop,
    Restart,
}

pub fn after_exit(code: Option<i32>) -> AfterExit {
    match code {
        Some(0) => AfterExit::Stop,
        _ => AfterExit::Restart,
    }
}

/// The supervisor's mutex for `state_dir`.
#[cfg(windows)]
fn mutex_name(state_dir: &std::path::Path) -> String {
    format!(
        r"Local\{}-mobile-host-{}",
        crate::brand::SLUG,
        crate::services::session_host::win::pipe::instance_hash(state_dir)
    )
}

/// Runs the supervisor until its host stops cleanly; the process exit code.
#[cfg(windows)]
pub fn run(state_dir: &std::path::Path) -> i32 {
    use crate::services::session_host::win::pipe::claim_instance;
    let name = mutex_name(state_dir);
    let deadline = std::time::Instant::now() + CLAIM_WAIT;
    let _instance = loop {
        match claim_instance(&name) {
            Ok(Some(instance)) => break instance,
            Ok(None) if std::time::Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(250));
            }
            Ok(None) => return 0,
            Err(error) => {
                eprintln!("{}-mobile-host: supervisor: {error}", crate::brand::SLUG);
                return 1;
            }
        }
    };
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(error) => {
            eprintln!("{}-mobile-host: supervisor: {error}", crate::brand::SLUG);
            return 1;
        }
    };
    loop {
        let code = match crate::paths::command_no_window(&exe).arg(CHILD_FLAG).status() {
            Ok(status) => status.code(),
            Err(error) => {
                // The image is gone (moved aside by a reinstall that found
                // this process in its 5 s pause): the reinstall starts its own.
                eprintln!("{}-mobile-host: supervisor: start host: {error}", crate::brand::SLUG);
                return 1;
            }
        };
        match after_exit(code) {
            AfterExit::Stop => return 0,
            AfterExit::Restart => {
                eprintln!(
                    "{}-mobile-host: supervisor: host exited ({code:?}); restarting in {} s",
                    crate::brand::SLUG,
                    RESTART_AFTER.as_secs()
                );
                std::thread::sleep(RESTART_AFTER);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_clean_exit_stops_the_supervisor() {
        assert_eq!(after_exit(Some(0)), AfterExit::Stop);
        // A failed Tailscale Serve check, a panic, a kill.
        assert_eq!(after_exit(Some(1)), AfterExit::Restart);
        assert_eq!(after_exit(Some(101)), AfterExit::Restart);
        assert_eq!(after_exit(None), AfterExit::Restart);
    }

    #[cfg(windows)]
    #[test]
    fn a_second_supervisor_for_the_same_state_dir_finds_the_mutex_held() {
        use crate::services::session_host::win::pipe::claim_instance;
        let dir = tempfile::tempdir().unwrap();
        let name = mutex_name(dir.path());
        let first = claim_instance(&name).unwrap();
        assert!(first.is_some());
        assert!(claim_instance(&name).unwrap().is_none());
        drop(first);
        assert!(claim_instance(&name).unwrap().is_some());
        let other = tempfile::tempdir().unwrap();
        assert_ne!(mutex_name(other.path()), name);
    }
}
