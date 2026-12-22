//! macOS's headless tunnels: OpenVPN started as root through `osascript`,
//! daemonized, and followed by its log file. The section comment above
//! `applescript_escape` in the parent module has the design; the parts that
//! need no Mac are compiled for the tests of every Unix.

#[cfg(target_os = "macos")]
use super::*;
use std::path::Path;
use std::time::Duration;

/// Ready the log and the pid file root is about to write: ours, empty and
/// owner-only. OpenVPN creates a missing log as root with mode 0600, which this
/// process cannot read, so the ready line went unseen; opening an existing
/// file keeps its owner. The write renames a new file into place, so a link
/// planted at either path is replaced, never followed (#868); the runtime
/// folder itself is checked by [`super::prepare_root_pidfile`].
fn prepare_root_files(pidfile: &Path, logfile: &Path) -> Result<(), String> {
    super::prepare_root_pidfile(pidfile)?;
    for file in [logfile, pidfile] {
        crate::storage::write_private_atomic(file, b"").map_err(|e| format!("create VPN runtime file: {e}"))?;
    }
    Ok(())
}

/// Why a connect failed: the wait's own message where it names a reason, else
/// the whole log (a timeout says nothing, and a rejected login that OpenVPN
/// keeps retrying is only there), else the message as it is.
fn failure_reason(message: &str, logfile: &Path) -> String {
    super::explain_openvpn_error(message)
        .or_else(|| {
            let log = std::fs::read(logfile).ok()?;
            super::explain_openvpn_error(&String::from_utf8_lossy(&log))
        })
        .unwrap_or_else(|| message.to_string())
}

/// Stop the daemon of a failed connect; whether it is gone. `ask` is the
/// management socket, which costs no prompt; `kill` the elevated kill, which
/// raises a second one and so runs only for a recorded `pid` that is still
/// alive after `patience` (one that said it is exiting needs a moment).
fn stop_failed(
    pid: Option<i32>,
    ask: impl FnOnce() -> bool,
    alive: impl Fn(i32) -> bool,
    kill: impl FnOnce(i32),
    patience: Duration,
) -> bool {
    if ask() {
        return true;
    }
    let Some(pid) = pid else { return true };
    let gone = || {
        let start = std::time::Instant::now();
        while alive(pid) {
            if start.elapsed() >= patience {
                return false;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        true
    };
    if gone() {
        return true;
    }
    kill(pid);
    gone()
}

/// [`stop_failed`] for `config`'s daemon. One that is still running afterwards
/// is registered like an up tunnel, so the VPN menu shows it and can stop it.
#[cfg(target_os = "macos")]
fn stop_failed_connect(config: &str, vpn: MacVpn) -> bool {
    let stopped = stop_failed(
        pidfile_pid(&vpn.pidfile),
        || management_shutdown(config),
        pid_alive,
        kill_root_pid,
        Duration::from_secs(3),
    );
    if stopped {
        let _ = std::fs::remove_file(&vpn.pidfile);
        let _ = std::fs::remove_file(&vpn.logfile);
        clear_management(config);
    } else {
        mac_registry().lock_ok().insert(config.to_string(), vpn);
    }
    stopped
}

/// A live macOS tunnel: the root daemon's pidfile + its logfile. No `Child` —
/// osascript exits once OpenVPN daemonizes.
#[cfg(target_os = "macos")]
struct MacVpn {
    pidfile: PathBuf,
    logfile: PathBuf,
}

/// macOS-own registry of live tunnels, keyed by config path (the pid-tracked
/// analog of [`registry`]).
#[cfg(target_os = "macos")]
fn mac_registry() -> &'static Mutex<HashMap<String, MacVpn>> {
    static REG: OnceLock<Mutex<HashMap<String, MacVpn>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Locate `openvpn` as an ABSOLUTE path: PATH first, then the Homebrew /
/// usr-local prefixes a GUI app's environment usually lacks. Absolute because
/// the command runs under `do shell script`, whose /bin/sh gets a minimal
/// PATH without any of those prefixes.
#[cfg(target_os = "macos")]
pub(super) fn resolve_openvpn() -> Option<PathBuf> {
    let path_var = std::env::var("PATH").unwrap_or_default();
    let extra = [
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
        "/usr/local/bin",
        "/usr/local/sbin",
    ];
    for dir in path_var
        .split(':')
        .filter(|d| !d.is_empty())
        .chain(extra.iter().copied())
    {
        let cand = Path::new(dir).join("openvpn");
        if cand.is_file() {
            return Some(cand);
        }
    }
    None
}

/// True if a tunnel for `config` is currently up: registered and its recorded
/// daemon pid probes alive via `kill(pid, 0)` — where **EPERM counts as
/// alive** (the daemon is root; see [`pid_alive`]). This feeds `openvpn_status`,
/// so getting EPERM wrong keeps the VPN lamp dark (the 28l bug). A registered
/// tunnel whose pid is gone is dropped from the registry.
#[cfg(target_os = "macos")]
pub fn is_connected(config: &str) -> bool {
    {
        let mut reg = mac_registry().lock_ok();
        let headless = match reg.get(config) {
            Some(proc) => match pidfile_pid(&proc.pidfile) {
                Some(pid) if pid_alive(pid) => true,
                _ => {
                    let dead = reg.remove(config);
                    if let Some(dead) = dead {
                        remember_tail_from_logfile(config, &dead.logfile);
                        let _ = std::fs::remove_file(&dead.pidfile);
                        let _ = std::fs::remove_file(&dead.logfile);
                    }
                    false
                }
            },
            None => false,
        };
        if headless {
            return true;
        }
    }
    // ...or an interactive tunnel from a terminal tab (see `interactive_registry`).
    interactive_connected(config)
}

/// macOS analog of the above (its tunnels live in [`mac_registry`], keyed the same
/// way — by config path).
#[cfg(target_os = "macos")]
pub fn active_configs() -> Vec<String> {
    let mut keys: Vec<String> = mac_registry().lock_ok().keys().cloned().collect();
    keys.extend(interactive_registry().lock_ok().keys().cloned());
    keys.sort();
    keys.dedup();
    keys.into_iter().filter(|c| is_connected(c)).collect()
}

/// Like [`connect`], but invokes `on_line` for every line OpenVPN writes to
/// its logfile while the tunnel comes up, so the caller can stream the live
/// handshake into a read-only log. See the section comment above for the
/// osascript + `--daemon` + logfile-tail design.
#[cfg(target_os = "macos")]
pub fn connect_streaming(
    config: &str,
    username: Option<&str>,
    password: &str,
    key_passphrase: Option<&str>,
    on_line: impl Fn(&str),
) -> Result<(), String> {
    let config = config.trim();
    validate_arg("OpenVPN config", config)?;
    if !Path::new(config).is_file() {
        return Err(format!("OpenVPN config not found: {config}"));
    }
    if is_connected(config) {
        return Ok(());
    }
    let exe = resolve_openvpn().ok_or_else(|| {
        "openvpn not found — install it (e.g. `brew install openvpn`) to use VPN-gated projects"
            .to_string()
    })?;

    let stem = safe_stem(config);
    // Feed the secrets through whichever channels the config actually reads —
    // both, when it has an `auth-user-pass` account *and* an encrypted key.
    let (userpass_file, askpass_file) =
        write_credfiles(config, &stem, username, password, key_passphrase)?;
    let remove_credfiles = || {
        for f in [userpass_file.as_deref(), askpass_file.as_deref()]
            .into_iter()
            .flatten()
        {
            let _ = std::fs::remove_file(f);
        }
    };
    let pidfile = runtime_dir().join(format!("{stem}.pid"));
    let logfile = runtime_dir().join(format!("{stem}.log"));
    let remove_runtime_files = || {
        let _ = std::fs::remove_file(&pidfile);
        let _ = std::fs::remove_file(&logfile);
    };
    // Fresh files: a previous run's would satisfy the tail/liveness checks.
    forget_tail(config);
    let args = prepare_root_files(&pidfile, &logfile)
        .and_then(|()| connect_args(config, userpass_file.as_deref(), askpass_file.as_deref(), &pidfile));
    let mut args = match args {
        Ok(args) => args,
        Err(e) => {
            remove_credfiles();
            return Err(e);
        }
    };
    // Management socket, so `disconnect` asks the daemon to stop instead of raising
    // a second `osascript` admin prompt to `kill` it (the macOS twin of the polkit
    // double-prompt). Optional: no endpoint just keeps the elevated teardown.
    if let Some(mgmt) = arm_management(config) {
        args.extend(mgmt);
    }
    args.push("--daemon".to_string());
    args.push("--log".to_string());
    args.push(logfile.to_string_lossy().into_owned());

    let shell_cmd = std::iter::once(exe.to_string_lossy().into_owned())
        .chain(args)
        .map(|a| shell_quote(&a))
        .collect::<Vec<_>>()
        .join(" ");
    let script = macos_admin_shell_command(&shell_cmd, concat!(crate::app_name!(), " needs to start the OpenVPN tunnel."));

    // Blocks until the admin dialog is answered AND openvpn daemonizes (its
    // parent exits) — or fails. "User canceled." on stderr = dialog declined.
    let output = osascript_command(crate::paths::system_executable)
        .and_then(|mut cmd| cmd.arg("-e").arg(&script).output().map_err(|e| e.to_string()));
    let output = match output {
        Ok(out) => out,
        Err(e) => {
            remove_credfiles();
            remove_runtime_files();
            return Err(format!("failed to run osascript: {e}"));
        }
    };
    if !output.status.success() {
        remove_credfiles();
        let stderr = String::from_utf8_lossy(&output.stderr);
        let error = if stderr.contains("User canceled") {
            "administrator authorization was declined".to_string()
        } else {
            // The log opens before the options are read to the end, so it can
            // name what the exit status alone does not.
            let msg = stderr.trim();
            let msg = if msg.is_empty() {
                "osascript failed to start OpenVPN".to_string()
            } else {
                format!("failed to start OpenVPN: {msg}")
            };
            failure_reason(&msg, &logfile)
        };
        remove_runtime_files();
        return Err(error);
    }

    // Tail the logfile until the marker / dead daemon / timeout. An empty or
    // missing pidfile means the daemon is still writing it, or removed it on
    // its way out (the log then says so) — only a RECORDED pid that fails the
    // probe counts as dead.
    let ready = wait_for_ready_logfile(
        &logfile,
        CONNECT_TIMEOUT,
        Duration::from_millis(200),
        || pidfile_pid(&pidfile).map(pid_alive).unwrap_or(true),
        &on_line,
    );
    // The credentials have been read by now; remove them regardless of outcome.
    remove_credfiles();

    let vpn = MacVpn { pidfile, logfile };
    match ready {
        Ok(()) => {
            mac_registry().lock_ok().insert(config.to_string(), vpn);
            Ok(())
        }
        Err(msg) => {
            let reason = failure_reason(&msg, &vpn.logfile);
            if stop_failed_connect(config, vpn) {
                Err(reason)
            } else {
                Err(format!("{reason} OpenVPN could not be stopped and is still running: disconnect it in the VPN menu."))
            }
        }
    }
}

/// Tear down the tunnel for `config` if it is up: an admin-prompted
/// `kill -TERM <pid>` (the daemon is root — a plain kill gets EPERM). The
/// second prompt per disconnect is accepted for v1. A missing/already-dead
/// tunnel is treated as success.
#[cfg(target_os = "macos")]
pub fn disconnect(config: &str) -> Result<(), String> {
    // Management socket first — stops the daemon with no admin prompt at all, so the
    // "second prompt per disconnect" the section comment above accepts for v1 is now
    // only paid when the socket is unavailable.
    management_shutdown(config);
    // An interactive tunnel has no entry in `mac_registry` — kill it by its pid.
    disconnect_interactive(config);
    let proc = mac_registry().lock_ok().remove(config);
    let Some(proc) = proc else {
        return Ok(());
    };
    if let Some(pid) = pidfile_pid(&proc.pidfile) {
        if pid_alive(pid) {
            kill_root_pid(pid);
        }
    }
    let _ = std::fs::remove_file(&proc.pidfile);
    let _ = std::fs::remove_file(&proc.logfile);
    Ok(())
}

/// Tear down every live tunnel at app exit; errors are swallowed so shutdown
/// never blocks (mirrors the Linux/Windows `disconnect_all`).
#[cfg(target_os = "macos")]
pub fn disconnect_all() {
    sweep_phone_files(&runtime_dir());
    // Interactive tunnels included — see the Linux/Windows twin.
    let keys: Vec<String> = {
        let reg = mac_registry().lock_ok();
        let interactive = interactive_registry().lock_ok();
        reg.keys().chain(interactive.keys()).cloned().collect()
    };
    for k in keys {
        let _ = disconnect(&k);
    }
}

/// macOS twin of [`disconnect_all_checked`] (its tunnels live in [`mac_registry`]).
#[cfg(target_os = "macos")]
pub fn disconnect_all_checked() -> Result<(), String> {
    let keys: Vec<String> = {
        let reg = mac_registry().lock_ok();
        let interactive = interactive_registry().lock_ok();
        reg.keys().chain(interactive.keys()).cloned().collect()
    };
    for k in keys {
        disconnect_checked(&k)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn the_files_root_writes_are_ours_and_never_a_planted_link() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let runtime = tmp.path().join("open vpn");
        std::fs::create_dir(&runtime).unwrap();
        let (pid, log, victim) = (runtime.join("a.pid"), runtime.join("a.log"), tmp.path().join("victim"));
        std::fs::write(&victim, "keep").unwrap();
        std::fs::write(&pid, "4242\n").unwrap();
        std::os::unix::fs::symlink(&victim, &log).unwrap();
        prepare_root_files(&pid, &log).unwrap();
        for file in [&pid, &log] {
            let meta = std::fs::symlink_metadata(file).unwrap();
            assert!(meta.file_type().is_file(), "{}", file.display());
            assert_eq!(meta.permissions().mode() & 0o777, 0o600);
            assert_eq!(meta.len(), 0, "an earlier run's content is gone");
        }
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");

        let linked = tmp.path().join("linked");
        std::os::unix::fs::symlink(&runtime, &linked).unwrap();
        assert!(prepare_root_files(&linked.join("b.pid"), &linked.join("b.log")).is_err());
        assert!(!runtime.join("b.log").exists());
    }

    #[test]
    fn a_failure_names_the_wrong_secret_even_after_a_timeout() {
        let tmp = tempfile::tempdir().unwrap();
        let log = tmp.path().join("log");
        assert_eq!(failure_reason("OpenVPN connection timed out", &log), "OpenVPN connection timed out");
        std::fs::write(&log, b"\xff\nAUTH: Received control message: AUTH_FAILED\nprocess restarting\n").unwrap();
        assert!(failure_reason("OpenVPN connection timed out", &log).contains("username and password"));
        let own = "OpenVPN failed: Error: private key password verification failed; Exiting due to fatal error";
        assert!(failure_reason(own, &log).contains("passphrase"), "the wait's own reason comes first");
    }

    #[test]
    fn a_failed_connect_prompts_again_only_for_a_daemon_nothing_else_stops() {
        let run = |pid: Option<i32>, answers: bool, dies: bool| {
            let (alive, killed) = (Cell::new(true), Cell::new(false));
            let stopped = stop_failed(
                pid,
                || answers,
                |_| alive.get(),
                |_| {
                    killed.set(true);
                    alive.set(!dies);
                },
                Duration::ZERO,
            );
            (stopped, killed.get())
        };
        assert_eq!(run(Some(7), true, true), (true, false), "the management socket is enough");
        assert_eq!(run(None, false, true), (true, false), "nothing recorded: it never ran or has exited");
        assert_eq!(run(Some(7), false, true), (true, true));
        assert_eq!(run(Some(7), false, false), (false, true));
        assert!(stop_failed(Some(7), || false, |_| false, |_| panic!("already gone"), Duration::ZERO));
    }
}
