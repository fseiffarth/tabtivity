//! Stopping and restarting an Ollama server this run did not start, including
//! the one `brew services` keeps alive on a Mac.

/// What stops an Ollama server this run did not start: the desktop app first,
/// which would otherwise bring its server straight back. Matched by exact
/// process name, so nothing but Ollama's own programs is touched.
#[cfg(target_os = "windows")]
pub(super) const STOP_UNOWNED_SERVER: &[(&str, &[&str])] = &[
    ("taskkill", &["/F", "/IM", "ollama app.exe"]),
    ("taskkill", &["/F", "/T", "/IM", "ollama.exe"]),
];
#[cfg(target_os = "macos")]
pub(super) const STOP_UNOWNED_SERVER: &[(&str, &[&str])] =
    &[("pkill", &["-x", "Ollama"]), ("pkill", &["-x", "ollama"])];
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub(super) const STOP_UNOWNED_SERVER: &[(&str, &[&str])] = &[("pkill", &["-x", "ollama"])];

/// The labels `brew services` gives the formula's launch agent: the current
/// one, and the one older Homebrew used.
#[cfg(any(target_os = "macos", test))]
const BREW_LABELS: &[&str] = &["sh.brew.ollama", "homebrew.mxcl.ollama"];

/// Whether `launchctl print` output shows the service's process running.
#[cfg(any(target_os = "macos", test))]
fn is_running(print: &str) -> bool {
    print.lines().any(|line| line.trim() == "state = running")
}

/// Restart the server `brew services` runs for `uid`, in one step
/// (`kickstart -k`): a plain kill is undone by launchd's `KeepAlive` before the
/// stop can be seen, and starting a server of our own would race it for the
/// port. `launchctl` runs the given arguments and answers their stdout, `None`
/// on failure. False when no such service is running or the restart failed.
#[cfg(any(target_os = "macos", test))]
fn kickstart_brew(uid: u32, mut launchctl: impl FnMut(&[&str]) -> Option<String>) -> bool {
    for label in BREW_LABELS {
        let target = format!("gui/{uid}/{label}");
        if launchctl(&["print", &target]).is_some_and(|out| is_running(&out)) {
            return launchctl(&["kickstart", "-k", &target]).is_some();
        }
    }
    false
}

/// [`kickstart_brew`] on a Mac, for the default address (the one the
/// formula's service binds). False everywhere else.
pub(super) fn restart_running(addr: &str, default_addr: &str) -> bool {
    #[cfg(target_os = "macos")]
    {
        if addr != default_addr {
            return false;
        }
        let uid = unsafe { libc::getuid() };
        kickstart_brew(uid, |args| {
            crate::paths::command_no_window("launchctl")
                .args(args)
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        })
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (addr, default_addr);
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(running: Option<&str>) -> (bool, Vec<String>) {
        let mut calls = Vec::new();
        let done = kickstart_brew(501, |args| {
            calls.push(args.join(" "));
            let target = args.last().unwrap();
            match (args[0], running) {
                ("print", Some(label)) if target.ends_with(label) => {
                    Some("\tstate = running\n".to_string())
                }
                ("print", _) => None,
                _ => Some(String::new()),
            }
        });
        (done, calls)
    }

    #[test]
    fn a_running_brew_service_is_restarted_by_launchd_under_either_label() {
        for label in BREW_LABELS {
            let (done, calls) = run(Some(label));
            assert!(done);
            assert_eq!(calls.last().unwrap(), &format!("kickstart -k gui/501/{label}"));
        }
    }

    #[test]
    fn without_a_running_brew_service_nothing_is_restarted() {
        let (done, calls) = run(None);
        assert!(!done);
        assert!(calls.iter().all(|c| c.starts_with("print ")), "{calls:?}");
        assert!(!is_running("\tstate = spawn scheduled\n"));
    }
}
