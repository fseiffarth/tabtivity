//! OpenVPN tunnel lifecycle for remote (SSH) projects.
//!
//! Some remote hosts are only reachable through a VPN. When a project carries an
//! `OpenVpnSpec` (a `.ovpn` config path), Tabtivity brings the tunnel up *before*
//! the sshfs mount / ssh sessions and tears it down at app exit.
//!
//! OpenVPN needs root to create the tun device and adjust routing, so it is
//! launched via `pkexec` (the user authenticates through the system polkit
//! agent) — that local password is the system's to collect, never Tabtivity's.
//!
//! **That prompt is paid once, on connect.** Stopping the tunnel used to cost a
//! second one — the daemon is root-owned, so `kill` had to be `pkexec kill` — which
//! is one password too many and landed worst on the app-close path. Every tunnel
//! Tabtivity starts now carries a `--management` socket instead, and teardown asks the
//! daemon to signal *itself* over it. See the "management interface" section below
//! for the endpoint, its access control, and why every caller still falls back to
//! the elevated kill.
//!
//! The VPN's own secrets are two *independent* channels, and a config can need
//! either or **both** — OpenVPN prompts for them separately, so answering only
//! one leaves the other prompt hanging (stdin is closed) until the connect times
//! out:
//!   - an `auth-user-pass` account (username + password) → `--auth-user-pass`, and
//!   - an encrypted private key's passphrase → `--askpass`.
//!
//! Which ones a config needs is read off the config itself
//! ([`config_requires_userpass`] / [`config_requires_key_passphrase`]). Neither
//! secret is persisted here: callers pass them in, we write them to owner-only
//! temp files OpenVPN reads, and delete those once the tunnel is up.
//!
//! Tunnels are tracked in a process-global registry keyed by the **config path**
//! so the same config is never connected twice and a connect made during project
//! setup is reused at activation. As elsewhere, the config path is validated
//! (no leading `-`, no control characters) and passed to the child as a separate
//! argv item.

use std::collections::HashMap;
use app_core::sync::LockExt;
use std::io::Write;
#[cfg(any(target_os = "linux", target_os = "windows"))]
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::process::Command;
#[cfg(any(target_os = "linux", target_os = "windows"))]
use std::process::{Child, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::services::ssh_common::validate_arg;
#[cfg(any(unix, test))]
use crate::services::ssh_exec::shell_quote;
use crate::storage;

/// OpenVPN prints this once the tunnel is fully up.
const READY_MARKER: &str = "Initialization Sequence Completed";
/// Give the tunnel this long to come up before we give up and kill it.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(45);

/// A running tunnel: the OpenVPN child plus the pidfile OpenVPN wrote. On Linux
/// the child is `pkexec openvpn` and the pidfile lets us `pkexec kill` the root
/// process; on Windows the child *is* `openvpn.exe`, torn down via its handle /
/// `taskkill` (the pidfile is still written but unused for teardown).
#[cfg(any(target_os = "linux", target_os = "windows"))]
struct VpnProc {
    child: Child,
    pidfile: PathBuf,
}

/// Process-global registry of live tunnels, keyed by config path.
#[cfg(any(target_os = "linux", target_os = "windows"))]
fn registry() -> &'static Mutex<HashMap<String, VpnProc>> {
    static REG: OnceLock<Mutex<HashMap<String, VpnProc>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Registry of **interactive** tunnels (`connections_headless: false`), keyed by
/// config path → the pidfile OpenVPN writes. Value is a pidfile rather than a
/// `Child` because Tabtivity does not spawn these: they run as `pkexec openvpn` (or
/// `sudo openvpn`) inside a *terminal tab*, typed into by the user, so there is no
/// child handle to hold — only the pid the daemon records.
///
/// Without this, an interactive tunnel was invisible and unkillable: absent from
/// [`registry`], it could not be seen by [`is_connected`] / [`active_configs`], nor
/// killed by [`disconnect`] / [`disconnect_all`] — so it **outlived Tabtivity with the
/// machine's routing still changed**. [`interactive_connect_argv`] now appends a
/// `--writepid` we own and registers it here, which closes all four gaps at once.
///
/// Not cfg-gated (unlike [`registry`]) so the bookkeeping unit-tests run anywhere.
fn interactive_registry() -> &'static Mutex<HashMap<String, PathBuf>> {
    static REG: OnceLock<Mutex<HashMap<String, PathBuf>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Where an interactive tunnel for `config` records its pid. Deliberately a
/// different file from the headless `{stem}.pid`, so a stale file from one flavour
/// can never be mistaken for a live tunnel of the other.
fn interactive_pidfile(config: &str) -> PathBuf {
    runtime_dir().join(format!("{}.interactive.pid", safe_stem(config)))
}

/// Whether `pid` is alive. **EPERM counts as ALIVE**: the OpenVPN daemon runs as
/// root, so an unprivileged probe gets EPERM for a perfectly healthy tunnel —
/// treating that as dead is what keeps a VPN lamp dark while the tunnel is up
/// (the 28l bug).
fn pid_alive(pid: i32) -> bool {
    use crate::services::proc_table::{pid_state, PidState};
    // `Unknown` (EPERM, Windows access denied) is the root-run daemon: alive.
    u32::try_from(pid).is_ok_and(|p| pid_state(p) != PidState::Gone)
}

/// State of the interactive tunnel registered for `config`.
#[derive(PartialEq, Eq, Debug)]
enum Interactive {
    /// No interactive tunnel registered for this config.
    None,
    /// Registered, but OpenVPN has not written its pid yet — the user is still at
    /// the polkit/sudo prompt or typing the passphrase. **Not dead**: the entry is
    /// kept, or a tunnel would be forgotten in the seconds before it comes up.
    Pending,
    /// Registered and its recorded pid is alive: the tunnel is up.
    Alive(i32),
}

/// Classify (and reap) the interactive entry for `config`.
fn interactive_state(config: &str) -> Interactive {
    let pidfile = match interactive_registry().lock_ok().get(config) {
        Some(p) => p.clone(),
        None => return Interactive::None,
    };
    match pidfile_pid(&pidfile) {
        Some(pid) if pid_alive(pid) => Interactive::Alive(pid),
        Some(dead) => {
            // The pid was written and is now gone: the tunnel died (or the user
            // closed its terminal). Reap the entry and its stale pidfile under one
            // lock, so a concurrent caller never sees the entry gone but the file
            // still there. A re-arm since our read owns a fresh claim: leave it.
            let mut reg = interactive_registry().lock_ok();
            if reg.get(config) == Some(&pidfile) && pidfile_pid(&pidfile) == Some(dead) {
                reg.remove(config);
                let _ = std::fs::remove_file(&pidfile);
            }
            Interactive::None
        }
        None => Interactive::Pending,
    }
}

/// Whether an interactive tunnel for `config` is *up* (not merely registered).
fn interactive_connected(config: &str) -> bool {
    matches!(interactive_state(config), Interactive::Alive(_))
}

/// Tear down the interactive tunnel for `config`, if any. The daemon is root, so
/// the kill is elevated the same way the connect was.
fn disconnect_interactive(config: &str) {
    let alive = match interactive_state(config) {
        Interactive::Alive(pid) => Some(pid),
        // Pending: nothing to kill yet, but drop the claim so a never-authenticated
        // connect doesn't linger in the registry forever.
        Interactive::Pending => None,
        Interactive::None => return,
    };
    let pidfile = interactive_registry().lock_ok().remove(config);
    if let Some(pid) = alive {
        kill_root_pid(pid);
    }
    if let Some(pidfile) = pidfile {
        let _ = std::fs::remove_file(&pidfile);
    }
}

/// Root pids we have already delivered a TERM to. **This is what keeps the app-close
/// path to a single password prompt.** Killing an OpenVPN daemon is elevated
/// (`pkexec kill`), and polkit authenticates *per invocation* — so a second elevated
/// kill aimed at the same daemon costs the user a second password, even though the
/// first one already did the job. Two things make that second kill happen: the quit
/// path tears tunnels down twice by design (the checked teardown while the window is
/// still on screen, then `RunEvent::Exit`'s best-effort `disconnect_all`), and TERM is
/// asynchronous — the daemon is still alive for a moment after the first kill returns,
/// so a liveness probe alone cannot tell "already handled" from "still needs killing".
///
/// Remembering the pid does. A pid in here has been asked to die and needs no second
/// elevated ask; anything *not* in here is still killed exactly as before, so no tunnel
/// can be silently left up. Pids are unique for the app's lifetime in practice (the set
/// only ever holds the handful of tunnels one run brought up).
#[cfg(any(target_os = "linux", test))]
fn signalled_pids() -> &'static Mutex<std::collections::HashSet<i32>> {
    static PIDS: OnceLock<Mutex<std::collections::HashSet<i32>>> = OnceLock::new();
    PIDS.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

/// Whether an elevated kill of `pid` can be skipped as already-done: we have signalled
/// it before, or it is simply gone. Skipping reports *success* to the caller — the
/// tunnel is down or on its way down either way, and the whole point is to not spend a
/// password prompt re-confirming it.
#[cfg(any(target_os = "linux", test))]
fn kill_already_handled(pid: i32) -> bool {
    if signalled_pids().lock_ok().contains(&pid) {
        return true;
    }
    !pid_alive(pid)
}

/// Record that `pid` has been sent a TERM, so no later teardown pass re-elevates for it.
#[cfg(any(target_os = "linux", test))]
fn mark_signalled(pid: i32) {
    signalled_pids().lock_ok().insert(pid);
}

/// Configs whose elevated teardown was explicitly **refused** (a dismissed polkit
/// prompt) once already during this run. [`disconnect_checked`] is the one caller
/// that asks — on the app-close path, while the window is still on screen — and it
/// is meant to ask exactly once: a "no" there means the user has already decided,
/// not that Tabtivity should try again the moment the window is gone. Every later
/// best-effort pass ([`disconnect_all`], run from `RunEvent::Exit` with no window
/// left to hold a polkit dialog) checks this set and leaves a declined tunnel
/// running rather than re-prompting — which is what used to raise a parentless
/// pkexec dialog after Tabtivity had already vanished.
#[cfg(any(target_os = "linux", target_os = "windows"))]
fn declined_configs() -> &'static Mutex<std::collections::HashSet<String>> {
    static SET: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

#[cfg(target_os = "linux")]
fn mark_declined(config: &str) {
    declined_configs()
        .lock_ok()
        .insert(config.to_string());
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
fn is_declined(config: &str) -> bool {
    declined_configs().lock_ok().contains(config)
}

/// `kill -TERM` a **root-owned** pid, escalating the same way the platform's
/// connect does (a plain kill would get EPERM).
#[cfg(target_os = "linux")]
fn kill_root_pid(pid: i32) {
    pkexec_kill(pid);
}

/// `pkexec kill -TERM` a root-owned pid, reporting whether it was delivered (vs.
/// a refused polkit prompt, or no root-owned `pkexec`/`kill` to run). Already
/// TERMed (or already gone) counts as delivered without asking again: a second
/// `pkexec` would only cost the user a second password. See `signalled_pids`.
#[cfg(target_os = "linux")]
fn pkexec_kill(pid: i32) -> bool {
    if kill_already_handled(pid) {
        return true;
    }
    let Ok(argv) = pkexec_argv("kill") else { return false };
    let ok = Command::new(&argv[0])
        .args(&argv[1..])
        .arg("-TERM")
        .arg(pid.to_string())
        .status()
        .is_ok_and(|s| s.success());
    if ok {
        mark_signalled(pid);
    }
    ok
}

/// `pkexec <program>`, both by absolute path from the root-owned system dirs
/// ([`crate::paths::pkexec_argv`]): never a bare name pkexec would look up on
/// the caller's `PATH`.
#[cfg(target_os = "linux")]
fn pkexec_argv(program: &str) -> Result<Vec<String>, String> {
    crate::paths::elevated_argv(program, system_bin)
        .map(|argv| argv.iter().map(|p| p.to_string_lossy().into_owned()).collect())
        .map_err(|bin| format!("no root-owned `{bin}` in the system directories — install {bin} to use VPN-gated projects"))
}

/// [`crate::paths::system_executable`]; tests on a host without pkexec or
/// OpenVPN get a stand-in path under `/usr/bin` (nothing is run through it).
#[cfg(target_os = "linux")]
fn system_bin(bin: &str) -> Option<PathBuf> {
    let found = crate::paths::system_executable(bin);
    #[cfg(test)]
    let found = found.or_else(|| Some(Path::new("/usr/bin").join(bin)));
    found
}

#[cfg(target_os = "macos")]
fn kill_root_pid(pid: i32) {
    let script = macos_admin_shell_command(
        &format!("kill -TERM {pid}"),
        concat!(crate::app_name!(), " needs to stop the OpenVPN tunnel."),
    );
    let Ok(mut osascript) = osascript_command(crate::paths::system_executable) else { return };
    let _ = osascript.arg("-e").arg(&script).output();
}

/// `osascript` for an administrator prompt, by absolute path from the
/// root-owned system dirs (`/usr/bin/osascript`): a bare name resolves on the
/// effective `PATH`, where a planted `~/.local/bin/osascript` could fake the
/// password dialog and read what the user types. The macOS twin of Linux's
/// `pkexec_argv`; `resolve` is [`crate::paths::system_executable`].
#[cfg(any(target_os = "macos", test))]
fn osascript_command(resolve: impl Fn(&str) -> Option<PathBuf>) -> Result<std::process::Command, String> {
    let bin = resolve("osascript").ok_or_else(|| "no root-owned `osascript` in the system directories".to_string())?;
    Ok(crate::paths::command_no_window(bin))
}

/// Windows analog: `taskkill /F`. A service-started tunnel's `openvpn.exe` runs
/// with this user's token (the privilege lives in the interactive service), so
/// an unelevated kill reaches it; a direct-spawn tunnel was started from an
/// already-elevated context, whose `taskkill` is equally elevated.
#[cfg(target_os = "windows")]
fn kill_root_pid(pid: i32) {
    let _ = crate::paths::command_no_window("taskkill")
        .args(["/PID", &pid.to_string(), "/F"])
        .output();
}

/// No supported escalation path on other platforms; nothing spawns tunnels there.
#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn kill_root_pid(_pid: i32) {}

/// Directory holding OpenVPN runtime files (askpass + pidfiles), created 0700.
fn runtime_dir() -> PathBuf {
    runtime_dir_in(&storage::state_dir())
}

/// [`runtime_dir`] under a given state dir, for a process that is handed its
/// state dir instead of resolving it (the phone sidecar).
fn runtime_dir_in(state_dir: &Path) -> PathBuf {
    state_dir.join("openvpn")
}

/// Ready a pidfile path that ROOT will write (#868). OpenVPN opens `--writepid`
/// with a plain `fopen(…, "w")`, which follows a symlink, and the runtime dir is
/// the user's own — so a link planted there would have root truncate its target.
/// Refuses a symlinked runtime dir and unlinks a symlink (or any non-regular
/// file) at the pidfile path; a regular file is left for OpenVPN to overwrite, as
/// before, since `adopt_config` may still need a live tunnel's pid from it. This
/// narrows the hole rather than closing it: the same uid can re-plant a link
/// while the polkit prompt is up. Only a root-owned pid dir would close it.
fn prepare_root_pidfile(pidfile: &Path) -> Result<(), String> {
    if let Some(dir) = pidfile.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create openvpn dir: {e}"))?;
        let linked = std::fs::symlink_metadata(dir)
            .map(|m| m.file_type().is_symlink())
            .unwrap_or(false);
        if linked {
            return Err(format!(
                "Refusing to start OpenVPN: its runtime folder {} is a symlink.",
                dir.display()
            ));
        }
    }
    match std::fs::symlink_metadata(pidfile) {
        Ok(meta) if !meta.file_type().is_file() => std::fs::remove_file(pidfile)
            .map_err(|e| format!("could not clear the OpenVPN pidfile {}: {e}", pidfile.display())),
        _ => Ok(()),
    }
}

/// Directory where selected `.ovpn` configs are copied so a project no longer
/// depends on the original file's location.
fn configs_dir() -> PathBuf {
    runtime_dir().join("configs")
}

/// Copy a selected `.ovpn` config into Tabtivity's storage and return the stored
/// absolute path, so the project's config survives the original being moved or
/// deleted. Idempotent: a `src` already inside the configs dir is returned
/// unchanged. The stored copy is owner-only (0600) since configs may inline
/// private keys.
pub fn store_config(src: &str) -> Result<String, String> {
    let src = src.trim();
    validate_arg("OpenVPN config", src)?;
    let src_path = Path::new(src);
    if !src_path.is_file() {
        return Err(format!("OpenVPN config not found: {src}"));
    }
    let dir = configs_dir();
    if src_path.starts_with(&dir) {
        return Ok(src.to_string()); // already stored
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("create configs dir: {e}"))?;
    let file_name = src_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("config.ovpn");
    let dest = dir.join(format!("{}__{file_name}", safe_stem(src)));
    // Read and written whole rather than `fs::copy`, which keeps the source's
    // (often world-readable) mode on a file that may inline a private key: the
    // stored copy is owner-only from the moment it exists.
    let bytes = std::fs::read(src_path).map_err(|e| format!("copy config: {e}"))?;
    crate::storage::write_private_atomic(&dest, &bytes).map_err(|e| format!("copy config: {e}"))?;
    Ok(dest.to_string_lossy().into_owned())
}

/// A previously-used `.ovpn` config copied into Tabtivity's store, offered for
/// reuse so a config need only be browsed for once.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StoredConfig {
    /// Absolute path to the stored copy (what callers pass to `connect`).
    pub path: String,
    /// Friendly display name (the original `.ovpn` file name).
    pub name: String,
}

/// List the `.ovpn` configs Tabtivity has previously stored, newest first (by file
/// mtime). Every config passed through [`store_config`] lands here, so the dir
/// doubles as the "recently used" history. Returns empty if nothing is stored.
pub fn list_configs() -> Vec<StoredConfig> {
    let dir = configs_dir();
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut items: Vec<(std::time::SystemTime, StoredConfig)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let name = display_name(file_name);
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::UNIX_EPOCH);
        items.push((
            mtime,
            StoredConfig {
                path: path.to_string_lossy().into_owned(),
                name,
            },
        ));
    }
    items.sort_by_key(|i| std::cmp::Reverse(i.0));
    items.into_iter().map(|(_, c)| c).collect()
}

/// Remove a stored `.ovpn` config from Tabtivity's store. Deletes only Tabtivity's
/// copy — the path must be inside [`configs_dir`], so the user's original file
/// is never touched. Refused while the config's tunnel is up: the row offering
/// removal should be a dead tunnel's, and a live one must be disconnected
/// first, not have its config pulled out from under it. Removing an
/// already-gone file succeeds — the goal state is "not stored".
pub fn remove_config(config: &str) -> Result<(), String> {
    let config = config.trim();
    validate_arg("OpenVPN config", config)?;
    let path = Path::new(config);
    if !path.starts_with(configs_dir()) {
        return Err("not a stored OpenVPN config".to_string());
    }
    if is_connected(config) {
        return Err("this tunnel is up — disconnect it before removing its config".to_string());
    }
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove config: {e}")),
    }
}

/// Recover an `.ovpn` config's display name from its stored file name. Stored
/// as `{stem}__{original_name}`; `rsplit_once` keeps the last segment as the
/// name (the stem can itself contain `__` since non-alnums collapse to `_`,
/// while the original file name rarely does). Falls back to the whole name.
fn display_name(file_name: &str) -> String {
    file_name
        .rsplit_once("__")
        .map(|(_, n)| n.to_string())
        .unwrap_or_else(|| file_name.to_string())
}

/// The argv that brings up the OpenVPN tunnel for `config` **interactively**, so
/// the encrypted-key passphrase is typed directly into a visible terminal (no
/// `--askpass` temp file, nothing for Tabtivity to handle). It is the program of a
/// root-console **login PTY** (`pty_spawn` with `login: vpn`, see
/// `commands::credentials`), spawned as this argv directly — no shell runs before
/// or after it — when headless connections are turned off.
///
/// Linux launches it elevated via `pkexec` (the tun device / routing need root);
/// the polkit prompt comes first, then OpenVPN prompts for the passphrase on the
/// same tty. No `--auth-nocache`: OpenVPN keeps what was typed for the hourly TLS
/// renegotiation, and `--persist-key` keeps the decrypted key across a reconnect,
/// so neither re-prompts mid-session on a tty nobody watches (see
/// [`openvpn_args`]). Windows runs `openvpn.exe` directly (it must be started elevated);
/// macOS runs it under `sudo` on the visible tty. Each item is one argv entry, so
/// no quoting is involved and a path with spaces stays one argument on every OS.
///
/// **Side effect (deliberate):** every variant appends `--writepid <pidfile>` and
/// registers that pidfile in [`interactive_registry`] via [`arm_interactive`]. The
/// tunnel this argv starts is not Tabtivity's child process handle, so the pid it
/// records is the *only* handle on a root process that is rerouting the whole
/// machine. Without it, the tunnel is invisible to [`is_connected`] /
/// [`active_configs`] and unkillable by [`disconnect`] / [`disconnect_all`] — it
/// outlives the app with the routing still changed. Building the argv is therefore
/// also *claiming* it — and is refused while a tunnel for `config` is up, whose
/// claim a second one would overwrite. A login whose PTY then fails to spawn hands
/// the claim back ([`release_interactive_claim`]).
pub fn interactive_connect_argv(config: &str) -> Result<Vec<String>, String> {
    // The launcher first: a missing `openvpn.exe` must not leave a claim behind.
    let mut argv = interactive_launcher()?;
    let arm = arm_interactive(config)?;
    let keep = if keep_connected(&arm.config) { keep_connected_args(&arm.config) } else { Vec::new() };
    argv.extend([
        "--config".to_string(),
        arm.config,
        "--script-security".to_string(),
        "1".to_string(),
        "--persist-key".to_string(),
        "--writepid".to_string(),
        arm.pidfile.to_string_lossy().into_owned(),
    ]);
    argv.extend(mlock_args());
    argv.extend(keep);
    argv.extend(arm.management);
    Ok(argv)
}

/// How each OS starts the elevated `openvpn` of [`interactive_connect_argv`].
#[cfg(target_os = "linux")]
fn interactive_launcher() -> Result<Vec<String>, String> {
    pkexec_argv("openvpn")
}

/// Windows: no `pkexec`; `openvpn.exe` must already be running elevated. Resolved
/// like a headless connect's, since a GUI app's `PATH` usually omits its dir.
#[cfg(target_os = "windows")]
fn interactive_launcher() -> Result<Vec<String>, String> {
    let exe = resolve_openvpn().ok_or_else(|| OPENVPN_MISSING.to_string())?;
    Ok(vec![exe.to_string_lossy().into_owned()])
}

/// macOS: `sudo` on the visible tty (no `pkexec`/polkit on macOS; the user types
/// the password straight into the terminal). The binary is resolved to an absolute
/// path because a GUI app's `PATH` lacks the Homebrew prefixes; `sudo` is the
/// root-owned system one, never a copy on the user's `PATH` that would read the
/// password typed into it.
#[cfg(target_os = "macos")]
fn interactive_launcher() -> Result<Vec<String>, String> {
    let sudo = crate::paths::system_executable("sudo")
        .ok_or_else(|| "no root-owned `sudo` in the system directories".to_string())?;
    let exe = resolve_openvpn()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "openvpn".to_string());
    Ok(vec![sudo.to_string_lossy().into_owned(), exe])
}

// ── A connect typed on the phone ────────────────────────────────────────────
//
// A desktop connect elevates through a dialog on the desktop's screen, which
// nobody answers when the user is away with their phone. There the connect is a
// script the phone runs in a root-console shell tab: `sudo` asks for the
// computer password on that terminal, so Tabtivity never sees it and nothing is
// installed that could elevate later; the script drops sudo's cached credential
// on its way out, so the shell the tab returns to cannot either. OpenVPN runs
// with `--daemon`, so the tunnel does not hang on the tab; it is claimed like a
// login terminal's (`arm_interactive`), so it is as visible and killable as any
// other. The script is typed into the shell rather than `exec`ed: a shell tab
// has no remain-on-exit, so a script that ended the tab would take a failed
// connect's messages with it.

/// How this machine can start a tunnel with nobody at its screen: `terminal`
/// (`sudo`, typed on the phone's terminal), `direct` (Windows: the interactive
/// service needs no password) or `unavailable`.
pub fn unattended_way() -> &'static str {
    #[cfg(unix)]
    {
        let sudo = crate::paths::system_executable("sudo").is_some();
        if sudo && openvpn_exe().is_some() { "terminal" } else { "unavailable" }
    }
    #[cfg(not(unix))]
    {
        if openvpn_available() { "direct" } else { "unavailable" }
    }
}

/// The `openvpn` an elevated connect runs: root-owned on Linux (as `pkexec`
/// does), resolved as the other connects do on macOS.
#[cfg(unix)]
fn openvpn_exe() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        resolve_openvpn()
    }
    #[cfg(not(target_os = "macos"))]
    {
        crate::paths::system_executable("openvpn")
    }
}

/// The stem of the files of a phone connect, apart from a headless connect's.
#[cfg(unix)]
fn phone_stem(config: &str) -> String {
    format!("{}.phone", safe_stem(config))
}

/// Where a tunnel started from the phone logs.
fn phone_logfile(config: &str) -> PathBuf {
    runtime_dir().join(format!("{}.phone.log", safe_stem(config)))
}

/// The script of a phone connect. `launch` is the elevated argv; `secrets` are
/// the files it removes as soon as that has ended (OpenVPN reads them before it
/// daemonizes), and on every other way out. Then it shows OpenVPN's own log
/// until the handshake is over.
///
/// The same moments drop `sudo`'s cached credential (`sudo -k`, by `sudo`, the
/// root-owned path the launch runs): the tab is an ordinary shell once the
/// script is done, and with the ticket left in place anyone who can type into it
/// would be root for sudo's timeout without a password.
#[cfg(unix)]
fn phone_script(sudo: &Path, launch: &[String], secrets: &[PathBuf], logfile: &Path) -> String {
    let quote = |p: &Path| shell_quote(&p.to_string_lossy());
    let launch = launch.iter().map(|a| shell_quote(a)).collect::<Vec<_>>().join(" ");
    let secrets = secrets.iter().map(|p| quote(p)).collect::<Vec<_>>().join(" ");
    let log = quote(logfile);
    let sudo = quote(sudo);
    format!(
        "#!/bin/sh\n\
         clean() {{ rm -f -- {secrets}; {sudo} -k 2>/dev/null; }}\n\
         trap clean EXIT\n\
         trap 'exit 130' HUP INT TERM\n\
         {launch} || exit $?\n\
         clean\n\
         tail -n +1 -f {log} & t=$!\n\
         i=0\n\
         while [ \"$i\" -lt {seconds} ]; do\n\
         grep -qF {ready} {log} && break\n\
         grep -qiF exiting {log} && break\n\
         sleep 1\n\
         i=$((i+1))\n\
         done\n\
         kill \"$t\" 2>/dev/null\n\
         wait \"$t\" 2>/dev/null\n\
         exit 0\n",
        seconds = CONNECT_TIMEOUT.as_secs(),
        ready = shell_quote(READY_MARKER),
    )
}

/// Claim `config`'s tunnel and write the script a phone's terminal connects it
/// with; returns the command line to type. Whatever secret is `None` OpenVPN
/// asks for on that terminal itself. The script and the secrets are owner-only
/// and gone once `sudo` has ended (or at the next start, [`sweep_phone_files`]).
#[cfg(unix)]
pub fn phone_connect_command(
    config: &str,
    username: Option<&str>,
    password: Option<&str>,
    key_passphrase: Option<&str>,
) -> Result<String, String> {
    let config = config.trim();
    if !Path::new(config).is_file() {
        return Err(format!("OpenVPN config not found: {config}"));
    }
    let sudo = crate::paths::system_executable("sudo").ok_or("no root-owned `sudo` in the system directories")?;
    let exe = openvpn_exe().ok_or("openvpn not found")?;
    let arm = arm_interactive(config)?;
    let result = write_phone_connect(&arm, &sudo, &exe, username, password, key_passphrase);
    if result.is_err() {
        remove_phone_files(config);
        release_interactive_claim(config);
    }
    result
}

#[cfg(unix)]
fn write_phone_connect(
    arm: &InteractiveArm,
    sudo: &Path,
    exe: &Path,
    username: Option<&str>,
    password: Option<&str>,
    key_passphrase: Option<&str>,
) -> Result<String, String> {
    fn given(secret: Option<&str>) -> Option<&str> {
        secret.filter(|s| !s.is_empty())
    }
    let (username, password, key_passphrase) = (given(username), given(password), given(key_passphrase));
    let config = arm.config.as_str();
    let stem = phone_stem(config);
    remove_phone_files(config);
    // Which channel each secret lands in: as `write_credfiles`, except that one
    // the keychain does not have is left for the terminal.
    let userpass = config_requires_userpass(config);
    let userpass_file = match (userpass, username, password) {
        (true, Some(user), Some(pw)) => Some(write_userpass(&stem, user, pw)?),
        _ => None,
    };
    let askpass_file = match if userpass { key_passphrase } else { key_passphrase.or(password) } {
        Some(secret) => Some(write_askpass(&stem, secret)?),
        None => None,
    };
    let logfile = phone_logfile(config);
    // Ours before root opens it: OpenVPN creates a log owner-only, as root.
    crate::storage::write_private_atomic(&logfile, b"").map_err(|e| format!("create VPN log: {e}"))?;
    let mut launch = vec![sudo.to_string_lossy().into_owned(), "--".to_string(), exe.to_string_lossy().into_owned()];
    launch.extend(connect_args(config, userpass_file.as_deref(), askpass_file.as_deref(), &arm.pidfile)?);
    launch.extend(arm.management.iter().cloned());
    launch.extend(["--daemon".to_string(), "--log".to_string(), logfile.to_string_lossy().into_owned()]);
    let script = runtime_dir().join(format!("{stem}.sh"));
    let secrets: Vec<PathBuf> = [userpass_file, askpass_file, Some(script.clone())].into_iter().flatten().collect();
    crate::storage::write_private_atomic(&script, phone_script(sudo, &launch, &secrets, &logfile).as_bytes())
        .map_err(|e| format!("write VPN connect script: {e}"))?;
    Ok(format!("/bin/sh {}", shell_quote(&script.to_string_lossy())))
}

#[cfg(not(unix))]
pub fn phone_connect_command(
    _config: &str,
    _username: Option<&str>,
    _password: Option<&str>,
    _key_passphrase: Option<&str>,
) -> Result<String, String> {
    Err("no terminal connect on this platform".to_string())
}

/// Remove a phone connect's script and secrets (not its log).
#[cfg(unix)]
fn remove_phone_files(config: &str) {
    let stem = phone_stem(config);
    for ext in ["auth", "pass", "sh"] {
        let _ = std::fs::remove_file(runtime_dir().join(format!("{stem}.{ext}")));
    }
}

/// Remove every phone connect's script and secrets: ones left by a script that
/// was killed outright, or a login nobody finished before the app quit.
fn sweep_phone_files(runtime: &Path) {
    for entry in std::fs::read_dir(runtime).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if [".phone.auth", ".phone.pass", ".phone.sh"].iter().any(|end| name.ends_with(end)) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Any other OS has no interactive tunnel.
#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn interactive_launcher() -> Result<Vec<String>, String> {
    Err("OpenVPN is not supported on this platform".to_string())
}

/// Validate `config` and claim an interactive tunnel for it: pick the pidfile,
/// delete any stale one (a leftover from a previous run would otherwise read as a
/// live tunnel), ensure the runtime dir exists for root to write into, and register
/// the claim. Returns the trimmed config and the pidfile the argv must use.
///
/// Called by [`interactive_connect_argv`] on every platform so none can forget the
/// `--writepid` bookkeeping. Compiled cfg-free so the claim logic is unit-testable
/// on any host.
fn arm_interactive(config: &str) -> Result<InteractiveArm, String> {
    let config = config.trim();
    validate_arg("OpenVPN config", config)?;
    if config.is_empty() {
        return Err("OpenVPN config path must not be empty".to_string());
    }
    // A tunnel for this config that is already up (either flavour, or one adopted
    // from a previous run) keeps its claim. Arming again would delete its pidfile
    // and rewrite its management endpoint, so a root tunnel still rerouting the
    // machine would drop out of `is_connected` and `disconnect_all`, and outlive
    // the app. (A Pending claim is re-armed: a cancelled login leaves one behind.)
    if tunnel_up(config) {
        return Err("this VPN is already connected; disconnect it before signing in again".to_string());
    }
    let pidfile = interactive_pidfile(config);
    prepare_root_pidfile(&pidfile)?;
    let _ = std::fs::remove_file(&pidfile);
    // Its output goes to the terminal tab: an older tunnel's kept lines are not its.
    forget_tail(config);
    let _ = std::fs::remove_file(phone_logfile(config));
    interactive_registry()
        .lock_ok()
        .insert(config.to_string(), pidfile.clone());
    // A terminal-started tunnel gets the same management socket a headless one does,
    // so stopping it costs no second elevation either. Best-effort: if no endpoint
    // can be armed there are no extra items and the argv is exactly what it was.
    #[cfg(unix)]
    let management = arm_management(config).unwrap_or_default();
    #[cfg(not(unix))]
    let management = Vec::new();
    Ok(InteractiveArm {
        config: config.to_string(),
        pidfile,
        management,
    })
}

/// Whether a tunnel for `config` is up, whichever flavour started it.
fn tunnel_up(config: &str) -> bool {
    #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
    {
        is_connected(config)
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        interactive_connected(config)
    }
}

/// Drop the claim [`interactive_connect_argv`] made for a login that never ran (its
/// PTY failed to spawn): the registry entry, the pidfile slot and the management
/// endpoint. Only a still-Pending claim is dropped, never one whose tunnel is up.
pub fn release_interactive_claim(config: &str) {
    let config = config.trim();
    if interactive_state(config) != Interactive::Pending {
        return;
    }
    if let Some(pidfile) = interactive_registry().lock_ok().remove(config) {
        let _ = std::fs::remove_file(pidfile);
    }
    #[cfg(unix)]
    clear_management(config);
}

/// Whether an interactive claim (Pending or up) is recorded for `config`.
#[cfg(all(test, target_os = "linux"))]
pub(crate) fn has_interactive_claim(config: &str) -> bool {
    interactive_registry().lock_ok().contains_key(config.trim())
}

/// What [`arm_interactive`] hands [`interactive_connect_argv`]: the validated
/// config, the pidfile the argv must `--writepid` to, and the `--management …`
/// argv items (empty when none could be armed) to append.
struct InteractiveArm {
    config: String,
    pidfile: PathBuf,
    management: Vec<String>,
}

/// True if root-owned `openvpn` and `pkexec` are both in the system directories
/// (both are needed: OpenVPN to build the tunnel, polkit's `pkexec` to launch it
/// elevated; a copy on the user's `PATH` is never run as root).
#[cfg(target_os = "linux")]
pub fn openvpn_available() -> bool {
    crate::paths::system_executable("openvpn").is_some() && crate::paths::system_executable("pkexec").is_some()
}

/// True if `openvpn.exe` can be located (PATH, a per-user dir, or the standard
/// `Program Files\OpenVPN\bin` location). Windows has no `pkexec`/polkit, so
/// only the OpenVPN binary itself is probed (see [`connect`] for how elevation
/// is handled).
#[cfg(target_os = "windows")]
pub fn openvpn_available() -> bool {
    resolve_openvpn().is_some()
}

/// True if an `openvpn` binary can be located (PATH or the usual Homebrew /
/// local prefixes). Elevation rides `osascript … with administrator privileges`
/// (see [`connect_streaming`]), which is always present, so only the binary is
/// probed.
#[cfg(target_os = "macos")]
pub fn openvpn_available() -> bool {
    resolve_openvpn().is_some()
}

/// Build the `openvpn` argv (without the leading `pkexec`/`openvpn`) for a
/// connect. Returned as `Vec<String>` so it is unit-testable without launching.
///
/// The two credential files are **independent channels**, and a config can need
/// one, the other, or *both* — OpenVPN prompts for them separately, so feeding
/// only one leaves the other prompt unanswered and (stdin closed) hangs the
/// handshake until it times out:
/// - `userpass_file` → `--auth-user-pass <f>` (a two-line `username\npassword`
///   file), for configs with a bare `auth-user-pass` directive (server-side
///   username+password auth).
/// - `askpass_file` → `--askpass <f>` (a one-line passphrase file), for an
///   encrypted private key.
///
/// Shape: `--config <cfg> --script-security 1 [--auth-user-pass <f>]
///         [--askpass <f>] --persist-key --writepid <pidfile>
///         --connect-timeout 20 --persist-tun --verb 3 --mute 0`.
///
/// **No `--auth-nocache`.** It made OpenVPN forget the account the moment it was
/// used, so the TLS renegotiation every `reneg-sec` (3600 s by default, and the
/// server's own schedule) re-read `--auth-user-pass` — a file deleted right after
/// connect — failed auth and took the tunnel down after exactly one hour. The
/// credentials now live in the root OpenVPN process's memory for the tunnel's
/// life, as with any OpenVPN client; nothing is written back to disk.
/// `--persist-key` is the passphrase's twin: a reconnect (ping-restart after a
/// blip) keeps the decrypted key instead of re-reading the deleted `--askpass`.
/// A config that carries its own `auth-nocache` still drops at the first rekey
/// unless its server pushes an `auth-token` — OpenVPN has no option to undo it.
/// Rekeying itself stays on (no `--reneg-sec 0`), and on Linux `--mlock` keeps
/// the held account and key out of swap ([`mlock_args`]).
///
/// `--script-security 1` (#868): OpenVPN runs elevated, so a config's `up`,
/// `down`, `route-up`, `tls-verify`, … scripts would run **as root** — and the
/// config may come from anywhere (a download, an imported bundle). Level 1 still
/// lets OpenVPN call its own built-in executables (`ip`, `route`), which is all
/// tunnel setup needs; a config that relies on a script (typically
/// `update-resolv-conf` for pushed DNS) now fails at `up` instead of running it.
/// It comes right after `--config`: the file's directives are applied at that
/// position and a later command-line option wins, so the file's own
/// `script-security 2` cannot raise it back.
pub fn openvpn_args(
    config: &str,
    userpass_file: Option<&Path>,
    askpass_file: Option<&Path>,
    pidfile: &Path,
) -> Result<Vec<String>, String> {
    let config = config.trim();
    if config.is_empty() {
        return Err("OpenVPN config path must not be empty".to_string());
    }
    validate_arg("OpenVPN config", config)?;
    let mut args = vec![
        "--config".to_string(),
        config.to_string(),
        "--script-security".to_string(),
        "1".to_string(),
    ];
    if let Some(f) = userpass_file {
        args.push("--auth-user-pass".to_string());
        args.push(f.to_string_lossy().into_owned());
    }
    if let Some(f) = askpass_file {
        args.push("--askpass".to_string());
        args.push(f.to_string_lossy().into_owned());
    }
    args.extend([
        "--persist-key".to_string(),
        "--writepid".to_string(),
        pidfile.to_string_lossy().into_owned(),
        "--connect-timeout".to_string(),
        "20".to_string(),
        // NO `--connect-retry-max`. That option is *not* an initial-connect
        // guard — it caps reconnect attempts for the tunnel's whole lifetime, so
        // the `3` this used to pass meant any mid-session blip (a rekey failure,
        // a suspended laptop, a server restart) burned the three retries and
        // OpenVPN **exited for good**, leaving the machine's routing changed and
        // every SSH/SFTP session on top of it stalled against a peer that would
        // never answer. Unlimited (the OpenVPN default) is what makes a tunnel
        // survive a blip. The *initial* connect is still bounded — from the
        // outside, by `CONNECT_TIMEOUT` + the `child.kill()` on its Err — so a
        // doomed connect cannot retry forever behind the user's back.
        //
        // `--persist-tun` keeps the tun device and its routes across those
        // reconnects, which is what lets a connection on top of the tunnel ride
        // one out instead of breaking. It also makes the failure mode
        // fail-*closed*: while OpenVPN is re-handshaking, traffic is black-holed
        // rather than leaking out the physical default route. That is the right
        // trade for a VPN, and it is only safe now that the tunnel no longer
        // gives up permanently (above) and that a tunnel dying is *detected*
        // rather than left showing a green lamp (`stores/remote/vpn/vpnStatus`'s drop
        // reconcile).
        "--persist-tun".to_string(),
        // Readiness is detected by watching OpenVPN's output for READY_MARKER,
        // so logging must be deterministic no matter what the config says: a
        // config's `mute N` suppresses consecutive same-category lines — the
        // marker follows a burst of route additions, so it was exactly the line
        // a `mute 16` swallowed, and Tabtivity then "timed out" on (and killed) a
        // tunnel that was up. `verb 0` would hide the marker the same way.
        // Command-line options are applied after `--config`, so these override.
        "--verb".to_string(),
        "3".to_string(),
        "--mute".to_string(),
        "0".to_string(),
    ]);
    args.extend(mlock_args());
    Ok(args)
}

/// `--mlock` where OpenVPN supports it: the tunnel now holds the account (and the
/// decrypted key) in memory for its whole life, and this keeps those pages out of
/// swap. Linux only — Windows builds have no `mlockall`, and macOS is unverified.
/// OpenVPN 2.6+ raises `RLIMIT_MEMLOCK` itself when a config's `user` drops root.
fn mlock_args() -> Vec<String> {
    if cfg!(target_os = "linux") {
        vec!["--mlock".to_string()]
    } else {
        Vec::new()
    }
}

/// Whether the user turned **Keep connected** on for `config` (the VPN menu's
/// switch, `settings.vpn_keep_connected`). Read at connect: the options below
/// are fixed for a tunnel's life, so a change applies from its next connect.
fn keep_connected(config: &str) -> bool {
    storage::load_settings()
        .and_then(|settings| settings.vpn_keep_connected)
        .is_some_and(|configs| configs.iter().any(|c| c == config))
}

/// The options that stop a tunnel from **ending itself**, for a config with
/// Keep connected on. OpenVPN exits on three timers, each of which the `.ovpn`
/// can set or the server can push:
///   - `inactive n`: no real traffic for `n` seconds (its own keepalive pings
///     do not count) — the tunnel that is gone after a long idle;
///   - `ping-exit n`: the server silent for `n` seconds;
///   - `session-timeout n`: `n` seconds after connect, whatever happened.
///
/// A pushed one is dropped by `--pull-filter ignore` (a prefix match on the
/// pushed option). The file's own `inactive` is overridden by a later
/// `--inactive 0`, and its `ping-exit n` by `--ping-restart n`, which shares its
/// timer: same patience, a reconnect instead of an exit. With a pushed
/// `ping-exit` ignored, the client's default `ping-restart 120` stands. The
/// file's own `session-timeout` is left alone: `--session-timeout` is unknown
/// to OpenVPN before 2.6, where passing it would fail the connect.
///
/// What the server enforces on its side still holds; it then drops the client,
/// which reconnects on its own with the login it kept.
pub fn keep_connected_args(config: &str) -> Vec<String> {
    let mut args: Vec<String> = ["--inactive", "0"].map(str::to_string).to_vec();
    for pushed in ["inactive", "ping-exit", "session-timeout"] {
        args.extend(["--pull-filter", "ignore", pushed].map(str::to_string));
    }
    if let Some(seconds) = config_ping_exit(config) {
        args.extend(["--ping-restart".to_string(), seconds.to_string()]);
    }
    args
}

/// The `n` of the config's own `ping-exit n`, if it has one (the last wins, as
/// in OpenVPN). Same best-effort parse as [`config_requires_userpass`].
fn config_ping_exit(config: &str) -> Option<u32> {
    let text = std::fs::read_to_string(config.trim()).ok()?;
    text.lines()
        .filter_map(|line| {
            let body = line.split(['#', ';']).next().unwrap_or("").trim();
            let mut tok = body.split_whitespace();
            (tok.next() == Some("ping-exit")).then(|| tok.next()?.parse().ok()).flatten()
        })
        .next_back()
}

/// [`openvpn_args`] for a real connect: plus [`keep_connected_args`] when the
/// user turned Keep connected on for `config`.
#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn connect_args(
    config: &str,
    userpass_file: Option<&Path>,
    askpass_file: Option<&Path>,
    pidfile: &Path,
) -> Result<Vec<String>, String> {
    let mut args = openvpn_args(config, userpass_file, askpass_file, pidfile)?;
    if keep_connected(config.trim()) {
        args.extend(keep_connected_args(config));
    }
    Ok(args)
}

// ── Why a tunnel ended ──────────────────────────────────────────────────────
//
// A tunnel that dies on its own says why in its last lines, and those used to
// be thrown away: the handshake was read up to the ready marker and the pipe
// then closed. They are kept now, the last few per config and in memory only,
// so the VPN menu can name the reason instead of only going dark.

/// How many of OpenVPN's last lines are kept per tunnel.
const TAIL_LINES: usize = 40;

/// One tunnel's last lines, shared between its reader threads and [`tunnel_end`].
type Tail = std::sync::Arc<Mutex<std::collections::VecDeque<String>>>;

/// The kept last lines, by config path.
fn tails() -> &'static Mutex<HashMap<String, Tail>> {
    static TAILS: OnceLock<Mutex<HashMap<String, Tail>>> = OnceLock::new();
    TAILS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Start `config`'s tail afresh for a new connect; an earlier tunnel's last
/// words must not be read as this one's.
fn fresh_tail(config: &str) -> Tail {
    let tail = Tail::default();
    tails().lock_ok().insert(config.to_string(), tail.clone());
    tail
}

/// Forget `config`'s tail: a tunnel whose output Tabtivity never sees (one typed
/// into a terminal tab) must not inherit an older tunnel's reason.
fn forget_tail(config: &str) {
    tails().lock_ok().remove(config);
}

fn push_tail(tail: &Tail, line: &str) {
    let mut lines = tail.lock_ok();
    if lines.len() == TAIL_LINES {
        lines.pop_front();
    }
    lines.push_back(line.to_string());
}

/// Keep the end of a daemonized tunnel's `--log` file as its tail, before the
/// file is removed (macOS, and Windows' service-started tunnels).
#[cfg(any(target_os = "macos", target_os = "windows", test))]
fn remember_tail_from_logfile(config: &str, logfile: &Path) {
    let Ok(text) = std::fs::read_to_string(logfile) else {
        return;
    };
    let lines: Vec<&str> = text.lines().collect();
    let tail = fresh_tail(config);
    for line in &lines[lines.len().saturating_sub(TAIL_LINES)..] {
        push_tail(&tail, line);
    }
}

/// Why a tunnel is gone, as far as its last lines say.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TunnelEndKind {
    /// OpenVPN's `inactive` timer: no real traffic for too long.
    Inactive,
    /// `ping-exit`: the server stopped answering.
    PingExit,
    /// `session-timeout`: the session's time limit.
    SessionTimeout,
    /// The server refused the login on a reconnect.
    Auth,
    /// The server told the client to disconnect.
    ServerHalt,
    /// Nothing recognized (or nothing kept).
    Unknown,
}

/// What [`tunnel_end`] reports: the recognized reason and OpenVPN's last line.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TunnelEnd {
    pub kind: TunnelEndKind,
    /// OpenVPN's last line, cut to a sentence's length; `None` with no output kept.
    pub line: Option<String>,
}

/// Read the reason off a tunnel's last lines. OpenVPN names the signal that
/// ends it (`SIGTERM[soft,inactive] received, process exiting`) and, before it,
/// says the same in words; either is enough.
pub fn classify_tunnel_end<S: AsRef<str>>(lines: &[S]) -> TunnelEnd {
    let has = |needle: &str| lines.iter().any(|line| line.as_ref().contains(needle));
    let kind = if has("[soft,inactive]") || has("(--inactive)") {
        TunnelEndKind::Inactive
    } else if has("[soft,ping-exit]") || has("(--ping-exit)") {
        TunnelEndKind::PingExit
    } else if has("[soft,session-timeout]") || has("Session timeout, exiting") {
        TunnelEndKind::SessionTimeout
    } else if has("[soft,auth-failure]") || has("AUTH_FAILED") {
        TunnelEndKind::Auth
    } else if has("[soft,server-pushed-halt]") {
        TunnelEndKind::ServerHalt
    } else {
        TunnelEndKind::Unknown
    };
    let line = lines
        .iter()
        .rev()
        .map(|line| line.as_ref().trim())
        .find(|line| !line.is_empty())
        .map(|line| line.chars().take(240).collect());
    TunnelEnd { kind, line }
}

/// Why `config`'s tunnel is gone: `None` while it is up or when it never ran
/// under this window (nothing to say), else what its last lines tell. A tunnel
/// typed into a terminal tab keeps its output there, so it reads
/// [`TunnelEndKind::Unknown`] with no line; one started from the phone has a log.
pub fn tunnel_end(config: &str) -> Option<TunnelEnd> {
    let config = config.trim();
    if tunnel_up(config) {
        return None;
    }
    let Some(tail) = tails().lock_ok().get(config).cloned() else {
        let log = std::fs::read_to_string(phone_logfile(config)).ok()?;
        let lines: Vec<&str> = log.lines().collect();
        return Some(classify_tunnel_end(&lines[lines.len().saturating_sub(TAIL_LINES)..]));
    };
    let lines: Vec<String> = tail.lock_ok().iter().cloned().collect();
    Some(classify_tunnel_end(&lines))
}

/// Whether `config` uses server-side username+password auth that OpenVPN would
/// otherwise prompt for interactively — i.e. it contains a bare `auth-user-pass`
/// directive with **no** inline credentials file argument. Such configs need a
/// username (collected in the UI, stored in [`OpenVpnSpec`]) fed via
/// `--auth-user-pass`; a directive that already names a file (`auth-user-pass
/// creds.txt`) supplies its own and is treated as not needing one.
///
/// Best-effort: an unreadable config returns `false` (the connect then falls back
/// to the `--askpass` path, matching the pre-username behaviour). Comment lines
/// (`#`/`;`) and inline trailing comments are ignored.
pub fn config_requires_userpass(config: &str) -> bool {
    let Ok(text) = std::fs::read_to_string(config.trim()) else {
        return false;
    };
    text.lines().any(|line| {
        // Strip trailing `# ...` / `; ...` comments, then tokenize on whitespace.
        let body = line.split(['#', ';']).next().unwrap_or("").trim();
        let mut tok = body.split_whitespace();
        tok.next() == Some("auth-user-pass") && tok.next().is_none()
    })
}

/// Whether `config` declares its own `management` socket. Such a config is left
/// **alone**: OpenVPN rejects `--management` given twice, and even where it did not,
/// the socket would be on terms Tabtivity does not know (its own port, and a password
/// file it cannot read). Those tunnels simply keep the elevated teardown — the one
/// place the second password prompt survives, and the reason every management caller
/// treats the endpoint as optional.
///
/// Same best-effort parse as [`config_requires_userpass`]: unreadable ⇒ `false`,
/// `#`/`;` comments stripped.
pub fn config_declares_management(config: &str) -> bool {
    let Ok(text) = std::fs::read_to_string(config.trim()) else {
        return false;
    };
    text.lines().any(|line| {
        let body = line.split(['#', ';']).next().unwrap_or("").trim();
        body.split_whitespace().next() == Some("management")
    })
}

/// Whether a PEM blob holds an *encrypted* private key — the two markers OpenSSL
/// writes: `Proc-Type: 4,ENCRYPTED` (traditional/PKCS#1) and the PKCS#8
/// `BEGIN ENCRYPTED PRIVATE KEY` header. An unencrypted key has neither.
fn pem_is_encrypted(text: &str) -> bool {
    text.contains("Proc-Type: 4,ENCRYPTED") || text.contains("BEGIN ENCRYPTED PRIVATE KEY")
}

/// Whether `config` uses a private key whose passphrase OpenVPN would prompt for
/// (`Enter Private Key Password:`). This is an **independent** channel from
/// [`config_requires_userpass`]: a config can need both, and OpenVPN asks for
/// them as two separate prompts, so a connect that supplies only one hangs on the
/// other. Callers feed this one via `--askpass` (see [`openvpn_args`]).
///
/// True when the key is encrypted, whether inlined in a `<key>` block or named by
/// a `key <file>` directive (resolved relative to the config), and for a `pkcs12`
/// bundle — PKCS#12 is DER, so its encryption can't be sniffed the way PEM's can,
/// and the bundles OpenVPN ships are effectively always passphrase-protected.
/// False when the config carries its own `askpass <file>` (it supplies the
/// passphrase itself), and false for an unreadable config — best-effort, matching
/// [`config_requires_userpass`].
///
/// Erring toward `true` is the safe bias: a false positive shows one extra field
/// that, left blank, writes no askpass file and changes nothing; a false negative
/// hangs the handshake on an unanswered prompt.
pub fn config_requires_key_passphrase(config: &str) -> bool {
    let config = config.trim();
    let Ok(text) = std::fs::read_to_string(config) else {
        return false;
    };
    let config_dir = Path::new(config).parent();

    let mut in_key_block = false;
    let mut key_file: Option<String> = None;
    let mut pkcs12 = false;
    for line in text.lines() {
        let raw = line.trim();
        if raw.eq_ignore_ascii_case("<key>") {
            in_key_block = true;
            continue;
        }
        if raw.eq_ignore_ascii_case("</key>") {
            in_key_block = false;
            continue;
        }
        // Inside the inline key: the PEM body itself is the evidence. Base64 never
        // contains `#`/`;`, so no comment-stripping is needed (or wanted) here.
        if in_key_block {
            if pem_is_encrypted(raw) {
                return true;
            }
            continue;
        }
        let body = line.split(['#', ';']).next().unwrap_or("").trim();
        let mut tok = body.split_whitespace();
        match tok.next() {
            // `askpass <file>` supplies the passphrase itself; a bare `askpass`
            // means "prompt on the console" and still needs one from us.
            Some("askpass") if tok.next().is_some() => return false,
            Some("key") => key_file = tok.next().map(str::to_string),
            Some("pkcs12") => pkcs12 = true,
            _ => {}
        }
    }

    if pkcs12 {
        return true;
    }
    // An out-of-line key: resolve it against the config's directory when relative,
    // then sniff the same PEM markers. Unreadable → false (best-effort).
    let Some(key_file) = key_file else {
        return false;
    };
    let key_path = Path::new(&key_file);
    let key_path = match (key_path.is_absolute(), config_dir) {
        (false, Some(dir)) => dir.join(key_path),
        _ => key_path.to_path_buf(),
    };
    std::fs::read_to_string(key_path)
        .map(|k| pem_is_encrypted(&k))
        .unwrap_or(false)
}

/// The credential files a connect must hand OpenVPN, resolved from what the
/// config actually asks for. Shared by the Linux/Windows/macOS `connect_streaming`
/// implementations so all three feed the same channels.
///
/// `password` is the primary secret and `key_passphrase` the (optional) second
/// one. Which channel `password` lands in depends on the config:
/// - bare `auth-user-pass` → `password` is the *account* password, written with
///   `username` into the two-line userpass file, and `key_passphrase` (when the
///   config also has an encrypted key) becomes the askpass file.
/// - otherwise → there is no account to log into, so `password` *is* the key
///   passphrase and goes to askpass. This is the long-standing single-secret path.
///
/// Returns `(userpass_file, askpass_file)`; the caller passes them to
/// [`openvpn_args`] and deletes both once OpenVPN has read them.
#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn write_credfiles(
    config: &str,
    stem: &str,
    username: Option<&str>,
    password: &str,
    key_passphrase: Option<&str>,
) -> Result<(Option<PathBuf>, Option<PathBuf>), String> {
    let userpass = config_requires_userpass(config);
    let userpass_file = if userpass {
        Some(write_userpass(stem, username.unwrap_or(""), password)?)
    } else {
        None
    };
    let key_passphrase = key_passphrase.filter(|p| !p.is_empty());
    let askpass_file = match key_passphrase {
        Some(kp) => Some(write_askpass(stem, kp)?),
        None if !userpass => Some(write_askpass(stem, password)?),
        None => None,
    };
    Ok((userpass_file, askpass_file))
}

/// Turn OpenVPN's output into a message that names which secret was wrong.
///
/// This is the payoff of feeding the two credential channels separately: OpenVPN
/// reports an `auth-user-pass` rejection (`AUTH_FAILED`) and a bad private-key
/// passphrase (a decrypt error) with completely different lines, so a headless
/// connect can tell the user *which* of the fields to retype instead of dumping
/// the handshake log at them.
///
/// `log` is the failure tail (or the whole handshake). Returns `None` when nothing
/// is recognized, so the caller falls back to the raw tail rather than replacing a
/// specific error with a vague guess. Most-specific checks run first.
pub fn explain_openvpn_error(log: &str) -> Option<String> {
    let s = log.to_ascii_lowercase();

    // An expired CLIENT certificate, first — because its *symptom* is the TLS
    // timeout checked further down, and that check would otherwise answer a
    // solved question with a guess. OpenVPN does not refuse to start on an
    // expired cert: it prints one warning, sends it anyway, and the server drops
    // the handshake in silence. The client then sits through the full 60-second
    // `TLS key negotiation failed` window, takes `SIGUSR1[soft,tls-error]`, and
    // restarts — so what the user sees is a tunnel retrying forever and a log
    // whose loudest line ("check your network connectivity") points at the one
    // thing that is fine. The warning is many screens above by then, and Tabtivity's
    // own tail may not even reach back to it, which is exactly why this is worth
    // naming rather than leaving to be read.
    if s.contains("your certificate has expired") {
        return Some(
            "This VPN config's client certificate has expired — the server drops the handshake, \
             so OpenVPN retries until it times out. The certificate has to be reissued; nothing \
             typed here can connect until it is."
                .to_string(),
        );
    }
    // The other end of the same problem: the SERVER's certificate is the one out
    // of its validity window. Distinguished from the above by OpenVPN's own
    // wording — `VERIFY ERROR` is the peer chain, `your certificate` is ours —
    // because the two need completely different people to fix them.
    if s.contains("verify error") && (s.contains("certificate has expired") || s.contains("certificate is not yet valid"))
    {
        return Some(
            "The VPN server's certificate did not verify — it is expired or not yet valid. Check \
             this machine's clock first, then whether the config is still current."
                .to_string(),
        );
    }

    // Wrong private-key passphrase. OpenVPN/OpenSSL word this several ways
    // depending on version and key format; all of them mean the same thing.
    if s.contains("private key password verification failed")
        || s.contains("error parsing private key")
        || s.contains("bad decrypt")
        || s.contains("decryption error")
        || s.contains("could not load private key")
    {
        return Some("Wrong private-key passphrase for this VPN config.".to_string());
    }

    // Wrong account username/password. AUTH_FAILED is the server explicitly
    // rejecting the `auth-user-pass` credentials.
    if s.contains("auth_failed") || s.contains("authenticate/decrypt packet error") {
        return Some("VPN authentication failed — check the username and password.".to_string());
    }

    // Elevation: the polkit / macOS admin prompt was dismissed or unavailable. No
    // credential the user types into Tabtivity can fix this one.
    if s.contains("authorization was declined")
        || s.contains("request dismissed")
        || s.contains("not authorized")
    {
        return Some(
            "Elevation was declined — OpenVPN needs root to create the tunnel device.".to_string(),
        );
    }

    // Reachability / config problems, which a user easily mistakes for bad creds.
    if s.contains("cannot resolve host address") || s.contains("resolve: cannot resolve") {
        return Some(
            "Cannot resolve the VPN server's address — check the config, and that you're online."
                .to_string(),
        );
    }
    if s.contains("tls key negotiation failed") || s.contains("tls handshake failed") {
        return Some(
            "VPN TLS handshake failed — the server never completed the key exchange. Check \
             that this config is current and the server is reachable."
                .to_string(),
        );
    }
    if s.contains("cannot open tun/tap") || s.contains("cannot allocate tun/tap") {
        return Some(
            "Could not create the VPN tunnel device — OpenVPN needs root, and the tun module \
             must be available."
                .to_string(),
        );
    }
    if s.contains("connection refused") {
        return Some(
            "The VPN server refused the connection — check the config's port/protocol.".to_string(),
        );
    }
    // #868: Tabtivity always passes `--script-security 1`, so a config whose `up`/
    // `down` script is required (commonly `update-resolv-conf`) stops at the
    // script. Say so — otherwise it reads like a network failure.
    if s.contains("may not be called unless '--script-security 2'") {
        return Some(
            concat!("This VPN config runs a script (an up/down or similar hook), and ", crate::app_name!(), " never lets \
             OpenVPN run config scripts as root. Remove the script lines from the config, or \
             connect it outside ", crate::app_name!(), ".")
                .to_string(),
        );
    }

    None
}

/// Derive a filesystem-safe stem from a config path for naming its runtime
/// files (askpass/pidfile). Non-alphanumerics collapse to `_`.
fn safe_stem(config: &str) -> String {
    let stem: String = config
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    // Bound the length; a trailing hash keeps distinct configs distinct.
    let mut h: u64 = 1469598103934665603; // FNV-1a
    for b in config.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(1099511628211);
    }
    // Keep the last 40 chars. Slice on a char boundary, not a byte offset: a
    // byte-index slice (`&stem[stem.len()-40..]`) would panic if it landed in the
    // middle of a multibyte char. `stem` is ASCII today (every non-ascii-alnum
    // char is mapped to `_`), but iterating chars is panic-proof regardless.
    let tail: String = {
        let chars: Vec<char> = stem.chars().collect();
        let start = chars.len().saturating_sub(40);
        chars[start..].iter().collect()
    };
    format!("{tail}_{h:016x}")
}

/// Write `password` to an owner-only askpass file (`0600`; on Windows
/// restricted to its owner) and return its path. Written whole through
/// `storage::write_private_atomic`, so a file left from an earlier run never
/// lends it a wider mode. It is deleted as soon as OpenVPN has read it.
fn write_askpass(stem: &str, password: &str) -> Result<PathBuf, String> {
    let dir = runtime_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create openvpn dir: {e}"))?;
    let path = dir.join(format!("{stem}.pass"));
    let body = zeroize::Zeroizing::new(format!("{password}\n"));
    crate::storage::write_private_atomic(&path, body.as_bytes())
        .map_err(|e| format!("write askpass file: {e}"))?;
    Ok(path)
}

/// Write a two-line `username\npassword` credentials file (owner-only, 0600) for
/// `--auth-user-pass` and return its path. Same lifetime/permissions story as
/// [`write_askpass`]: it lives under the per-user runtime dir and is deleted as
/// soon as OpenVPN has read it. A newline in either field would forge extra lines
/// OpenVPN misreads, so both are rejected (they can't occur in a real credential
/// anyway).
fn write_userpass(stem: &str, username: &str, password: &str) -> Result<PathBuf, String> {
    if username.contains(['\n', '\r']) || password.contains(['\n', '\r']) {
        return Err("VPN username/password must not contain newlines".to_string());
    }
    let dir = runtime_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("create openvpn dir: {e}"))?;
    let path = dir.join(format!("{stem}.auth"));
    let body = zeroize::Zeroizing::new(format!("{username}\n{password}\n"));
    crate::storage::write_private_atomic(&path, body.as_bytes())
        .map_err(|e| format!("write auth-user-pass file: {e}"))?;
    Ok(path)
}

// --- OpenVPN management interface: teardown without a second password --------
//
// Bringing a tunnel UP costs one polkit prompt (`pkexec openvpn`) and always will:
// the tun device and the routing table genuinely need root. Taking it DOWN used to
// cost a *second* one, because the daemon is root-owned and a plain `kill` gets
// EPERM — so teardown had to be `pkexec kill`, and polkit authenticates per
// invocation. That is one password too many. The user already authorized this exact
// tunnel; re-authorizing to stop the process Tabtivity itself started is pure friction,
// and it is worst on the app-close path, where it lands as a prompt in front of
// someone who has already decided to quit.
//
// OpenVPN's own management interface removes it. Tabtivity controls the argv for every
// tunnel it starts — the headless one AND the one typed into a terminal tab — so
// each connect now appends `--management 127.0.0.1 <port> <pwfile>`, and teardown
// simply opens that loopback socket and sends `signal SIGTERM`. **The daemon signals
// itself**, so there is nothing to elevate and no prompt to raise.
//
// The endpoint is recorded on disk beside the pidfile (`{stem}.mgmt` = port,
// `{stem}.mgmt.pw` = password) rather than only in memory, for the same reason the
// pidfile is: a tunnel started by a previous Tabtivity run must still be stoppable
// after a restart.
//
// Access control: the socket is loopback-only and gated by a 32-byte CSPRNG password
// in an owner-only (0600) file. Another process running as this user could read it
// and stop the tunnel — but that process could equally kill Tabtivity outright or read
// its state dir, so this grants it nothing it did not already have.
//
// Every caller treats management as an **optimization, never a guarantee**: a
// failed, unanswered, or unconfirmed shutdown falls straight through to the elevated
// kill exactly as before, so no path can silently leave a tunnel up. That is what
// makes it safe to attach to the interactive command too, where OpenVPN may be an
// older build or the user may have edited the command before running it.

/// How long to wait for the daemon to actually exit after it acknowledges the
/// management `signal SIGTERM` (it still has routes to unwind), and how often to
/// look. Only a pid that has *gone* lets a caller skip the elevated kill.
#[cfg(unix)]
const MANAGEMENT_EXIT_POLL: Duration = Duration::from_millis(100);
#[cfg(unix)]
const MANAGEMENT_EXIT_POLLS: usize = 50; // ≤5s

/// Where the management port for `config` is recorded.
#[cfg(unix)]
fn management_portfile(config: &str) -> PathBuf {
    runtime_dir().join(format!("{}.mgmt", safe_stem(config)))
}

/// The password file OpenVPN reads to guard its management socket — and that
/// Tabtivity reads back to authenticate against it.
#[cfg(unix)]
fn management_pwfile(config: &str) -> PathBuf {
    runtime_dir().join(format!("{}.mgmt.pw", safe_stem(config)))
}

/// The `--management <ip> <port> <pwfile>` argv fragment. Pure and cfg-free so its
/// shape is unit-testable without opening a socket.
pub fn management_args(port: u16, pwfile: &Path) -> Vec<String> {
    vec![
        "--management".to_string(),
        "127.0.0.1".to_string(),
        port.to_string(),
        pwfile.to_string_lossy().into_owned(),
    ]
}

/// Random lowercase-hex string of `bytes` random bytes, straight from the OS
/// CSPRNG. `None` if it cannot be read, which simply means no management endpoint
/// is armed and teardown keeps the elevated kill.
#[cfg(unix)]
fn random_hex(bytes: usize) -> Option<String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).ok()?;
    Some(crate::digest::hex(&buf))
}

/// Forget any endpoint recorded for `config`. Called before arming a new one (a
/// stale port from a previous run would send teardown at a dead socket) and after
/// a confirmed shutdown.
#[cfg(unix)]
fn clear_management(config: &str) {
    let _ = std::fs::remove_file(management_portfile(config));
    let _ = std::fs::remove_file(management_pwfile(config));
}

/// Claim a management endpoint for `config` and return the `--management` argv the
/// connect must carry. `None` when none could be armed (no free port, no CSPRNG, an
/// unwritable runtime dir) — the tunnel then simply keeps the old elevated-kill
/// teardown, which is why every caller ignores the failure.
/// A/B kill switch for the `--management` socket (added 2026-07-23, restored
/// 2026-07-24). It was briefly suspected of the amber-forever connect and gated off to
/// prove it; the real cause was a locked keyring blocking keychain reads
/// (`remote_credentials::read_timed`), so the socket is back on — it is the
/// single-elevation teardown (no second polkit prompt to stop a tunnel). Left as a
/// const so it can be flipped again without disturbing the two paths that arm it.
#[cfg(unix)]
const MANAGEMENT_SOCKET_DISABLED: bool = false;

#[cfg(unix)]
fn arm_management(config: &str) -> Option<Vec<String>> {
    if MANAGEMENT_SOCKET_DISABLED {
        return None;
    }
    // A config that already opens its own management socket keeps it — passing
    // `--management` on top would be the option twice, which OpenVPN refuses, and a
    // refused option means the tunnel does not come up at all.
    if config_declares_management(config) {
        return None;
    }
    std::fs::create_dir_all(runtime_dir()).ok()?;
    clear_management(config);
    // Bind :0, read the port the kernel picked, release it. A racing bind in that
    // gap only makes OpenVPN fail to open its socket, which costs the tunnel
    // nothing — teardown falls back to the elevated kill.
    let port = std::net::TcpListener::bind(("127.0.0.1", 0))
        .ok()?
        .local_addr()
        .ok()?
        .port();
    let password = random_hex(32)?;
    let pwfile = management_pwfile(config);
    crate::storage::write_private_atomic(&pwfile, format!("{password}\n").as_bytes()).ok()?;
    std::fs::write(management_portfile(config), format!("{port}\n")).ok()?;
    Some(management_args(port, &pwfile))
}

/// Read back the endpoint recorded for `config`, if any.
#[cfg(unix)]
fn management_endpoint(config: &str) -> Option<(u16, String)> {
    let port: u16 = std::fs::read_to_string(management_portfile(config))
        .ok()?
        .trim()
        .parse()
        .ok()?;
    let password = std::fs::read_to_string(management_pwfile(config))
        .ok()?
        .lines()
        .next()?
        .to_string();
    Some((port, password))
}

/// The pid of whichever flavour of tunnel `config` has recorded on disk — headless
/// first, then interactive. Used only to CONFIRM that a management shutdown took.
#[cfg(unix)]
fn tunnel_pid(config: &str) -> Option<i32> {
    pidfile_pid(&runtime_dir().join(format!("{}.pid", safe_stem(config))))
        .or_else(|| pidfile_pid(&interactive_pidfile(config)))
}

/// Open the management socket on `port` and authenticate. `None` when nothing
/// answers there or the password is refused.
///
/// The greeting has to be read as bytes rather than lines: with a password file set,
/// OpenVPN's first write is the bare prompt `ENTER PASSWORD:` with **no newline**, so
/// a line-oriented read would block on it forever.
#[cfg(unix)]
fn management_open(port: u16, password: &str) -> Option<std::net::TcpStream> {
    use std::io::Read;
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut sock = std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(2)).ok()?;
    let _ = sock.set_read_timeout(Some(Duration::from_millis(250)));
    let _ = sock.set_write_timeout(Some(Duration::from_secs(2)));

    let deadline = Instant::now() + Duration::from_secs(3);
    let mut seen = String::new();
    let mut buf = [0u8; 512];
    // An empty password means the socket was armed without one; nothing to answer.
    let mut authed = password.is_empty();
    while Instant::now() < deadline {
        match sock.read(&mut buf) {
            Ok(0) => return None, // peer closed before we got anywhere
            Ok(n) => seen.push_str(&String::from_utf8_lossy(&buf[..n])),
            // A read timeout is just "nothing yet" — keep waiting out the deadline.
            Err(_) => {}
        }
        if !authed && seen.contains("ENTER PASSWORD:") {
            writeln!(sock, "{password}").ok()?;
            let _ = sock.flush();
            authed = true;
            seen.clear();
            continue;
        }
        // A rejected password is `ERROR: bad password` (OpenVPN then closes, which
        // the `Ok(0)` above also catches). Neither token appears in a success flow.
        if seen.contains("FAILED") || seen.contains("ERROR:") {
            return None;
        }
        // `SUCCESS: password is correct` (password set) or the unsolicited
        // `>INFO:OpenVPN Management Interface Version …` banner (no password).
        if authed && (seen.contains("SUCCESS") || seen.contains(">INFO")) {
            break;
        }
    }
    authed.then_some(sock)
}

/// Authenticate against the management socket on `port` and send `signal SIGTERM`.
/// Reports only whether the command was *delivered*; whether the daemon actually
/// died is [`management_shutdown`]'s job to confirm.
#[cfg(unix)]
fn management_send_sigterm(port: u16, password: &str) -> bool {
    management_open(port, password).is_some_and(|mut sock| send_command(&mut sock, "signal SIGTERM"))
}

#[cfg(unix)]
fn send_command(sock: &mut std::net::TcpStream, command: &str) -> bool {
    writeln!(sock, "{command}").is_ok() && sock.flush().is_ok()
}

/// The state word of a management `state` answer (`CONNECTED`, `RECONNECTING`,
/// `WAIT`, …): the second field of its last `<time>,<state>,…` row.
#[cfg(any(unix, test))]
fn management_state_word(answer: &str) -> Option<&str> {
    answer
        .lines()
        .filter_map(|line| {
            let (time, rest) = line.split_once(',')?;
            (!time.is_empty() && time.bytes().all(|b| b.is_ascii_digit())).then(|| rest.split(',').next())?
        })
        .next_back()
}

/// Ask an open management socket whether the tunnel is connected. `None`: no
/// answer in time.
#[cfg(unix)]
fn management_connected(sock: &mut std::net::TcpStream) -> Option<bool> {
    use std::io::Read;
    if !send_command(sock, "state") {
        return None;
    }
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut seen = String::new();
    let mut buf = [0u8; 512];
    while Instant::now() < deadline {
        match sock.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => seen.push_str(&String::from_utf8_lossy(&buf[..n])),
            Err(_) => {}
        }
        if seen.lines().any(|line| line.trim() == "END") {
            break;
        }
    }
    management_state_word(&seen).map(|word| word == "CONNECTED")
}

/// What the daemon for `config` says about its link: `true` while it is
/// connected, `false` while it re-handshakes (a lamp alone says up for both),
/// `None` when it is not up or has no management socket to ask.
pub fn link_connected(config: &str) -> Option<bool> {
    #[cfg(unix)]
    {
        let config = config.trim();
        if !tunnel_up(config) {
            return None;
        }
        let (port, password) = management_endpoint(config)?;
        management_connected(&mut management_open(port, &password)?)
    }
    #[cfg(not(unix))]
    {
        let _ = config;
        None
    }
}

/// Make a tunnel that is up but stuck reconnect, without elevating: the daemon
/// signals itself `SIGUSR1` over its management socket (a soft restart that
/// keeps the tun device and the login it holds in memory).
///
/// Only from the **connected** state. While OpenVPN is between connections the
/// same signal becomes a `SIGHUP`, which re-reads the options — and the
/// credential files named there were deleted after the connect, so the daemon
/// would exit. A tunnel in that state is reconnecting already: `reconnecting`.
/// The other codes: `not_up`, `restart_unavailable` (no management socket).
pub fn restart(config: &str) -> Result<(), &'static str> {
    #[cfg(unix)]
    {
        let config = config.trim();
        if !tunnel_up(config) {
            return Err("not_up");
        }
        let (port, password) = management_endpoint(config).ok_or("restart_unavailable")?;
        let mut sock = management_open(port, &password).ok_or("restart_unavailable")?;
        match management_connected(&mut sock) {
            Some(true) if send_command(&mut sock, "signal SIGUSR1") => Ok(()),
            Some(false) => Err("reconnecting"),
            _ => Err("restart_unavailable"),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = config;
        Err("restart_unavailable")
    }
}

/// Ask the tunnel for `config` to stop over its own management socket, and report
/// whether it is **confirmed down**. Only a `true` lets a caller skip the elevated
/// kill; every other outcome falls through to it.
#[cfg(unix)]
fn management_shutdown(config: &str) -> bool {
    let Some((port, password)) = management_endpoint(config) else {
        return false;
    };
    if !management_send_sigterm(port, &password) {
        return false;
    }
    // `signal SIGTERM` is asynchronous — OpenVPN acknowledges it, then unwinds its
    // routes and exits. Only a pid that has actually gone proves the tunnel is down;
    // anything less and we would skip the elevated kill on a still-live tunnel.
    let Some(pid) = tunnel_pid(config) else {
        // Nothing recorded to confirm against. Harmless either way: with no pidfile
        // the elevated kill this gates has nothing to signal either.
        clear_management(config);
        return true;
    };
    for _ in 0..MANAGEMENT_EXIT_POLLS {
        if !pid_alive(pid) {
            clear_management(config);
            return true;
        }
        std::thread::sleep(MANAGEMENT_EXIT_POLL);
    }
    false
}

/// True if a tunnel for `config` is currently up (registered and its process is
/// still alive). Shared by Linux and Windows since both track the spawned child
/// in [`registry`].
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn is_connected(config: &str) -> bool {
    {
        let mut reg = registry().lock_ok();
        let headless = match reg.get_mut(config) {
            Some(proc) => match proc.child.try_wait() {
                Ok(Some(_)) => {
                    // Exited — drop the dead entry.
                    reg.remove(config);
                    false
                }
                Ok(None) => true,
                Err(_) => true,
            },
            None => false,
        };
        if headless {
            return true;
        }
    }
    // A service-started tunnel (Windows): the control pipe is the liveness
    // signal — the service closes it when the openvpn.exe it spawned exits.
    #[cfg(target_os = "windows")]
    {
        if svc_connected(config) {
            return true;
        }
    }
    // Not one of ours — but an *interactive* tunnel (started in a terminal tab) is
    // just as up, and just as much in charge of the machine's routing.
    interactive_connected(config)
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

/// Every config whose tunnel is currently up.
///
/// A tunnel is a **machine-level** object — it owns the box's routing (and often
/// its DNS) for as long as it lives, no matter which project asked for it — so the
/// UI needs to be able to ask "what is up right now?" without going project by
/// project. This is that question. It also re-seats the frontend after a reload or
/// a renderer crash, where the tunnel outlives the window that started it.
///
/// Keys are snapshotted before probing: [`is_connected`] takes the registry lock
/// itself (and reaps dead entries under it), so holding it across the filter would
/// deadlock.
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn active_configs() -> Vec<String> {
    let mut keys: Vec<String> = registry().lock_ok().keys().cloned().collect();
    keys.extend(interactive_registry().lock_ok().keys().cloned());
    #[cfg(target_os = "windows")]
    keys.extend(svc_registry().lock_ok().keys().cloned());
    keys.sort();
    keys.dedup();
    keys.into_iter().filter(|c| is_connected(c)).collect()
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

/// Re-adopt tunnels a **previous run of Tabtivity** (or a crash) left running, so the
/// VPN lamp reflects the machine's *actual* routing at launch instead of a blank
/// slate.
///
/// Every live-tunnel registry — [`registry`] (headless), [`interactive_registry`],
/// and macOS's `mac_registry` — is **in-memory only**. Nothing rebuilds them from
/// disk. So after a full restart Tabtivity has no record of a tunnel it started before,
/// yet the OpenVPN daemon runs as **root** and survives the app dying (a renderer
/// SIGBUS that takes the process down, an OOM kill, a refused polkit prompt at quit,
/// a plain crash): it is reparented to init and keeps rerouting the whole machine.
/// The machines then still connect over SSH — exactly the "lamp is grey but the
/// machines are up" symptom — because the routing the tunnel installed is genuinely
/// still there; only Tabtivity's memory of it is gone.
///
/// This closes that gap. For every **stored** config it looks for the pidfiles
/// Tabtivity writes to [`runtime_dir`] — `{stem}.pid` (headless) and
/// `{stem}.interactive.pid` (interactive) — and, when the recorded pid is still
/// alive, re-registers the tunnel; a pidfile whose pid is dead is a stale leftover
/// and is removed. Recovered tunnels are seated in [`interactive_registry`]
/// regardless of which flavour wrote the pidfile: after a restart there is no
/// [`Child`] handle to reconstruct, so a bare pid + [`pid_alive`] + [`kill_root_pid`]
/// is the only liveness/teardown model available — which is precisely the interactive
/// one, and it makes the recovered tunnel visible ([`is_connected`]/[`active_configs`])
/// and killable ([`disconnect`]/[`disconnect_all`]) just like any other.
///
/// Only tunnels for configs Tabtivity *stored* are recoverable: a tunnel brought up
/// entirely outside Tabtivity (NetworkManager, systemd, a manual `sudo openvpn`) has no
/// Tabtivity-owned pidfile to map back to a config, so it is out of scope here.
#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
pub fn adopt_orphans() {
    sweep_phone_files(&runtime_dir());
    for cfg in list_configs() {
        adopt_config(&cfg.path);
    }
}

/// Re-adopt one config's orphaned tunnel if its pidfile records a live root daemon.
/// Returns `true` when a tunnel was (re-)seated. The per-config core of
/// [`adopt_orphans`], split out so the recovery logic is unit-testable against a
/// throwaway config path without touching the real config store.
#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
fn adopt_config(config: &str) -> bool {
    // Already tracked by a live registry entry (this can run after another path
    // seated the tunnel) — leave it be.
    if is_connected(config) {
        return false;
    }
    let stem = safe_stem(config);
    // Prefer the headless pidfile, then the interactive one; either records the
    // root daemon's pid, which is all a post-restart adopt can act on.
    let candidates = [
        runtime_dir().join(format!("{stem}.pid")),
        interactive_pidfile(config),
    ];
    for pidfile in candidates {
        match pidfile_pid(&pidfile) {
            Some(pid) if pid_alive(pid) => {
                interactive_registry()
                    .lock_ok()
                    .insert(config.to_string(), pidfile);
                return true;
            }
            // Pid recorded but gone: a stale file from a tunnel that has since
            // died. Drop it so a later connect can't mistake it for a live one.
            Some(_) => {
                let _ = std::fs::remove_file(&pidfile);
            }
            None => {}
        }
    }
    false
}

/// Whether one of this machine's tunnels is up, read **off disk**, for a process
/// that holds none of the registries: they live in the desktop window's memory,
/// and the phone sidecar is another process. `None` when there is nothing to
/// report (no stored config and no tunnel), else whether a pidfile in the
/// runtime folder records a live OpenVPN daemon — the evidence [`adopt_config`]
/// re-seats a tunnel from, so it also answers with no window open.
///
/// Like every lamp here it says the daemon is *running*: a tunnel that is
/// re-handshaking reads up.
pub fn disk_tunnel_up(state_dir: &Path) -> Option<bool> {
    disk_tunnel_up_with(&runtime_dir_in(state_dir), pid_runs_openvpn)
}

/// [`disk_tunnel_up`] over a given runtime folder and liveness probe. Every
/// `*.pid` there is a tunnel's (`{stem}.pid`, `{stem}.interactive.pid`), so the
/// scan needs no config path and cannot miss one over how a path is spelled.
fn disk_tunnel_up_with(runtime: &Path, live: impl Fn(i32) -> bool) -> Option<bool> {
    let any_file = |dir: &Path, wanted: &dyn Fn(&Path) -> bool| {
        std::fs::read_dir(dir)
            .map(|entries| entries.flatten().any(|entry| wanted(&entry.path())))
            .unwrap_or(false)
    };
    let up = any_file(runtime, &|path| {
        path.extension().is_some_and(|ext| ext == "pid") && pidfile_pid(path).is_some_and(&live)
    });
    let stored = any_file(&runtime.join("configs"), &|path| path.is_file());
    (up || stored).then_some(up)
}

/// Whether `pid` is a live OpenVPN daemon. Where the kernel's name for the
/// process can be read (Linux) it must be `openvpn`: a pidfile outlives a tunnel
/// that died on its own, and after a reboot its pid is some other program's.
fn pid_runs_openvpn(pid: i32) -> bool {
    if !pid_alive(pid) {
        return false;
    }
    #[cfg(target_os = "linux")]
    if let Ok(name) = std::fs::read_to_string(Path::new("/proc").join(pid.to_string()).join("comm")) {
        return name.trim() == "openvpn";
    }
    true
}

/// Bring up the OpenVPN tunnel for `config`, authenticating with `password` (and
/// `key_passphrase` for a config that *also* has an encrypted private key — see
/// [`write_credfiles`]). No-op (returns `Ok`) if already connected. Blocks until
/// OpenVPN reports the tunnel up, the process exits, or `CONNECT_TIMEOUT` elapses.
#[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
pub fn connect(
    config: &str,
    username: Option<&str>,
    password: &str,
    key_passphrase: Option<&str>,
) -> Result<(), String> {
    connect_streaming(config, username, password, key_passphrase, |_| {})
}

/// Like [`connect`], but invokes `on_line` for every line OpenVPN emits while the
/// tunnel comes up (stdout + stderr), so the caller can stream the live handshake
/// into a read-only log. The callback runs on the calling thread, before the
/// ready-marker check, so the marker line is reported too.
#[cfg(target_os = "linux")]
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
    if !openvpn_available() {
        return Err(
            "openvpn/pkexec not found — install openvpn (and polkit) to use VPN-gated projects"
                .to_string(),
        );
    }

    let stem = safe_stem(config);
    let pidfile = runtime_dir().join(format!("{stem}.pid"));
    // Root writes it: no symlink may stand there (#868). Before the credentials,
    // so a refusal leaves no secret file behind.
    prepare_root_pidfile(&pidfile)?;
    // Feed the secrets through whichever channels the config actually reads —
    // both, when it has an `auth-user-pass` account *and* an encrypted key.
    let (userpass_file, askpass_file) =
        write_credfiles(config, &stem, username, password, key_passphrase)?;
    let mut args = connect_args(
        config,
        userpass_file.as_deref(),
        askpass_file.as_deref(),
        &pidfile,
    )?;
    // Give the daemon a management socket so `disconnect` can ask it to stop rather
    // than spend a second polkit prompt on `pkexec kill`. Optional by design — a
    // tunnel with no endpoint armed simply keeps the elevated teardown.
    if let Some(mgmt) = arm_management(config) {
        args.extend(mgmt);
    }
    // The credentials have been read once OpenVPN is up (or has failed); remove
    // whichever files we wrote, on every exit path.
    let remove_credfiles = || {
        for f in [userpass_file.as_deref(), askpass_file.as_deref()]
            .into_iter()
            .flatten()
        {
            let _ = std::fs::remove_file(f);
        }
    };

    let launcher = match pkexec_argv("openvpn") {
        Ok(argv) => argv,
        Err(e) => {
            remove_credfiles();
            return Err(e);
        }
    };
    let spawn_result = Command::new(&launcher[0])
        .args(&launcher[1..])
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();

    let mut child = match spawn_result {
        Ok(c) => c,
        Err(e) => {
            remove_credfiles();
            return Err(format!("failed to launch pkexec openvpn: {e}"));
        }
    };

    // Stream stdout/stderr until the ready marker, EOF, or timeout.
    let ready = wait_for_ready(&mut child, &on_line, &fresh_tail(config));
    remove_credfiles();

    match ready {
        Ok(()) => {
            registry()
                .lock_ok()
                .insert(config.to_string(), VpnProc { child, pidfile });
            Ok(())
        }
        Err(msg) => {
            stop_failed_connect(config, child, pidfile);
            // Say which secret was wrong; fall back to the raw handshake tail.
            Err(explain_openvpn_error(&msg).unwrap_or(msg))
        }
    }
}

/// How long a teardown waits for the tunnel's child to exit before it stops
/// waiting and keeps the child registered instead.
#[cfg(target_os = "linux")]
const REAP_TIMEOUT: Duration = Duration::from_secs(5);

/// Stop a connect that timed out or failed. Once polkit has authorized it, the
/// child (`pkexec` execs `openvpn`) is **root**: our plain `kill` gets EPERM, so
/// a bare `kill(); wait()` blocked the connect thread forever on a tunnel that
/// was still running. So: the management socket first (no elevation), then the
/// elevated kill by the pidfile — a no-op if OpenVPN has not written it yet —
/// then our own `kill` (enough while `pkexec` still waits on its prompt), and a
/// bounded reap. A child still alive after that is registered like an up tunnel,
/// so `disconnect`/`disconnect_all` can still end it: a root tunnel is never left
/// running unregistered.
#[cfg(target_os = "linux")]
fn stop_failed_connect(config: &str, mut child: Child, pidfile: PathBuf) {
    management_shutdown(config);
    let _ = kill_pidfile(&pidfile);
    let _ = child.kill();
    reap_or_register(config, VpnProc { child, pidfile }, REAP_TIMEOUT);
}

/// Wait up to `timeout` for `proc`'s child to exit, polling `try_wait` — never an
/// unbounded `wait` on a child we may not be allowed to signal. Reaped: its
/// pidfile is removed. Still running: it goes (back) into [`registry`] under
/// `config`, visible to `is_connected`/`active_configs` and killable by the next
/// teardown. Returns whether it was reaped.
#[cfg(target_os = "linux")]
fn reap_or_register(config: &str, mut proc: VpnProc, timeout: Duration) -> bool {
    let start = Instant::now();
    loop {
        match proc.child.try_wait() {
            // Exited, or no longer ours to wait for (already reaped): done.
            Ok(Some(_)) | Err(_) => {
                let _ = std::fs::remove_file(&proc.pidfile);
                return true;
            }
            Ok(None) if start.elapsed() >= timeout => {
                registry().lock_ok().insert(config.to_string(), proc);
                return false;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

/// Wait until OpenVPN reports the tunnel up (Ok), the process ends without the
/// marker (Err with the tail), or [`CONNECT_TIMEOUT`] elapses (Err). Shared by
/// Linux/Windows.
///
/// Both stdout *and* stderr are drained on background threads feeding a channel,
/// and the wait loop blocks on `recv_timeout` rather than directly on a read.
/// This is deliberate: a plain `for line in reader.lines()` only re-checks the
/// deadline once a line arrives, so a child that emits *nothing* — e.g. `pkexec`
/// blocked on a polkit prompt that is never answered (or has no agent), or a
/// stalled handshake — would hang indefinitely instead of timing out. Reading
/// stderr too means `pkexec`/driver errors (which never touch stdout) surface in
/// the failure message instead of being lost.
///
/// The readers outlive this wait: once the tunnel is up they keep draining the
/// pipes into `tail` until OpenVPN exits. Closing them at the marker (as this
/// used to) left OpenVPN writing into closed pipes for the tunnel's whole life,
/// and threw away the lines that say why it ended.
#[cfg(any(target_os = "linux", target_os = "windows"))]
fn wait_for_ready(child: &mut Child, on_line: &dyn Fn(&str), tail: &Tail) -> Result<(), String> {
    use std::sync::mpsc::{self, RecvTimeoutError};

    /// Read `pipe` to its end: every line into `tail`, and into `tx` for as long
    /// as the handshake's wait is still listening.
    fn drain(pipe: impl std::io::Read + Send + 'static, tx: mpsc::Sender<String>, tail: Tail) {
        std::thread::spawn(move || {
            let mut tx = Some(tx);
            for line in BufReader::new(pipe).lines() {
                let Ok(line) = line else { break };
                push_tail(&tail, &line);
                if tx.as_ref().is_some_and(|tx| tx.send(line).is_err()) {
                    tx = None; // the wait is over; keep reading for the tail
                }
            }
        });
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "openvpn produced no stdout".to_string())?;
    let stderr = child.stderr.take();

    let (tx, rx) = mpsc::channel::<String>();
    // Each reader owns its sender, so the channel disconnects once both pipes
    // have ended; with no stderr pipe the only sender is stdout's.
    if let Some(stderr) = stderr {
        drain(stderr, tx.clone(), tail.clone());
    }
    drain(stdout, tx, tail.clone());

    let start = Instant::now();
    let mut tail: Vec<String> = Vec::new();
    loop {
        let remaining = match CONNECT_TIMEOUT.checked_sub(start.elapsed()) {
            Some(r) if !r.is_zero() => r,
            _ => return Err("OpenVPN connection timed out".to_string()),
        };
        match rx.recv_timeout(remaining) {
            Ok(line) => {
                // Surface every line (stdout + stderr) to the caller so the UI can
                // render the live handshake, then keep the marker/tail bookkeeping.
                on_line(&line);
                if line.contains(READY_MARKER) {
                    return Ok(());
                }
                tail.push(line);
                if tail.len() > 8 {
                    tail.remove(0);
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                return Err("OpenVPN connection timed out".to_string());
            }
            // Both readers ended → the process exited without the marker.
            Err(RecvTimeoutError::Disconnected) => {
                let detail = tail.join("; ");
                return if detail.is_empty() {
                    Err("OpenVPN exited before the tunnel came up".to_string())
                } else {
                    Err(format!("OpenVPN failed: {detail}"))
                };
            }
        }
    }
}

/// Tear down the tunnel for `config` if it is up: signals the root OpenVPN process
/// via `pkexec kill` (reading the pid OpenVPN wrote), then reaps our child within
/// [`REAP_TIMEOUT`]. A missing/already-dead tunnel is treated as success. A
/// refused elevated kill (a dismissed polkit prompt) leaves the tunnel up, so it
/// stays registered — visible and killable — and is reported as an error; the
/// child is not waited on, since nothing we may send would end it.
#[cfg(target_os = "linux")]
pub fn disconnect(config: &str) -> Result<(), String> {
    // First ask the daemon to stop over its own management socket — no elevation,
    // hence no second password. When it works the pid below is already gone, so
    // `kill_already_handled` short-circuits every elevated kill that follows; when
    // it doesn't, those kills run exactly as they always did.
    management_shutdown(config);
    // An interactive tunnel has no child of ours — kill it by the pid it wrote.
    disconnect_interactive(config);
    // Peek, don't remove: a refused kill must leave the entry in place.
    let pidfile = registry()
        .lock_ok()
        .get(config)
        .map(|p| p.pidfile.clone());
    let Some(pidfile) = pidfile else {
        return Ok(());
    };
    if !kill_pidfile(&pidfile) {
        return Err("openvpn teardown was not authorized".into());
    }
    // Bound first: the guard must be gone before `reap_or_register` relocks.
    let proc = registry().lock_ok().remove(config);
    if let Some(mut proc) = proc {
        let _ = proc.child.kill();
        reap_or_register(config, proc, REAP_TIMEOUT);
    }
    Ok(())
}

/// Interactive-tunnel teardown that reports whether the tunnel is down afterwards.
/// Mirrors [`disconnect_interactive`] but keeps the registry claim when the elevated
/// kill is refused, so a cancelled polkit prompt leaves the tunnel visible and
/// killable rather than forgotten-but-alive.
#[cfg(target_os = "linux")]
fn disconnect_interactive_checked(config: &str) -> bool {
    match interactive_state(config) {
        Interactive::Alive(pid) => {
            if !pkexec_kill(pid) {
                return false;
            }
            if let Some(pidfile) = interactive_registry().lock_ok().remove(config) {
                let _ = std::fs::remove_file(&pidfile);
            }
            true
        }
        // Never authenticated — nothing root-owned to kill; drop the stale claim.
        Interactive::Pending => {
            interactive_registry().lock_ok().remove(config);
            true
        }
        Interactive::None => true,
    }
}

/// Like [`disconnect`], but reports whether the tunnel actually went down.
///
/// The app-close path needs this. `disconnect` is best-effort — it drops the
/// registry entry and ignores whether the elevated `pkexec kill` succeeded — which
/// is right for exit-time cleanup but wrong for the one interactive ask on the
/// close path: the frontend needs to know a "no" happened so it can warn the user
/// that the tunnel (and the machine-wide routing it installed) is staying up,
/// rather than silently forgetting it. On failure the registry entry is preserved
/// so the tunnel stays visible (`active_configs`) and killable, and the config is
/// [`mark_declined`]ed so no later pass re-prompts for it (the quit itself is no
/// longer blocked on this — see `AppShell`'s close handler).
#[cfg(target_os = "linux")]
pub fn disconnect_checked(config: &str) -> Result<(), String> {
    // Management socket first: it stops the daemon with no elevation at all, which
    // is what keeps the app-close path to ZERO password prompts. Both checked kills
    // below then find a dead pid and skip their `pkexec`. Only if this fails does the
    // user see a prompt — and then exactly one, which they may still decline.
    management_shutdown(config);
    // Interactive tunnel (terminal-started) first — its own elevated kill.
    if !disconnect_interactive_checked(config) {
        mark_declined(config);
        return Err("openvpn teardown was not authorized".into());
    }
    // Headless tunnel: peek the pidfile without removing, so a refused kill leaves
    // the entry in place.
    let pidfile = registry()
        .lock_ok()
        .get(config)
        .map(|p| p.pidfile.clone());
    let Some(pidfile) = pidfile else {
        return Ok(());
    };
    if !kill_pidfile(&pidfile) {
        mark_declined(config);
        return Err("openvpn teardown was not authorized".into());
    }
    // TERM delivered — now reap our child (bounded) and forget it.
    // Bound first: the guard must be gone before `reap_or_register` relocks.
    let proc = registry().lock_ok().remove(config);
    if let Some(mut proc) = proc {
        let _ = proc.child.kill();
        reap_or_register(config, proc, REAP_TIMEOUT);
    }
    Ok(())
}

/// Non-Linux: no polkit prompt to cancel (Windows brings tunnels up through the
/// unelevated interactive service; macOS raises an `osascript` admin prompt whose
/// cancellation is a smaller, separate gap), so the app-close path falls back to the
/// best-effort teardown.
#[cfg(not(target_os = "linux"))]
pub fn disconnect_checked(config: &str) -> Result<(), String> {
    disconnect(config)
}

/// `pkexec kill` the pid recorded in `pidfile` (the root OpenVPN process). Returns
/// whether the tunnel can be considered down afterwards: `true` if the TERM was
/// delivered (or there was no pid to kill), `false` if the elevated kill was refused
/// — a cancelled polkit prompt, which leaves the tunnel (and the machine's routing)
/// up. Best-effort callers ignore the bool; the app-close path (`disconnect_checked`)
/// reads it to decide whether the quit can proceed.
#[cfg(target_os = "linux")]
fn kill_pidfile(pidfile: &Path) -> bool {
    // No pid on disk (or an unusable one) — nothing to kill, and nothing that may
    // reach `kill` unvalidated. `pidfile_pid` is the one place that parse lives.
    let Some(pid) = pidfile_pid(pidfile) else {
        return true;
    };
    // Already TERMed (or already gone): success without re-elevating, so the
    // exit-time `disconnect_all` never re-prompts for a tunnel the on-quit teardown
    // already took down.
    pkexec_kill(pid)
}

/// Tear down every live tunnel. Used at app exit; errors are swallowed so
/// shutdown never blocks. Shared by Linux/Windows (each dispatches to its own
/// platform [`disconnect`]).
///
/// Skips any config already [`mark_declined`]ed: the app-close path
/// (`disconnect_checked`) already asked once, with the window still on screen, and
/// was told no. Re-asking here would raise a `pkexec` prompt with no window left to
/// hold it — parentless, easy to miss, and able to sit there stalling shutdown —
/// which is worse than just leaving a tunnel the user already chose to keep up.
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn disconnect_all() {
    sweep_phone_files(&runtime_dir());
    // Interactive tunnels included: they are the ones that used to survive the app
    // and leave the machine's routing rewritten with nothing left to undo it.
    let keys: Vec<String> = {
        let reg = registry().lock_ok();
        let interactive = interactive_registry().lock_ok();
        #[cfg(target_os = "windows")]
        let svc = svc_registry().lock_ok();
        let keys = reg.keys().chain(interactive.keys());
        #[cfg(target_os = "windows")]
        let keys = keys.chain(svc.keys());
        keys.cloned().collect()
    };
    for k in keys {
        if is_declined(&k) {
            continue;
        }
        let _ = disconnect(&k);
    }
}

/// The **checked twin of [`disconnect_all`]** used on the app-close path. It tears
/// down the *same* set of registered tunnels — every key `disconnect_all` would touch,
/// unfiltered by liveness — while the window is still on screen, which is where a
/// `pkexec` prompt belongs. It stops at the first refused teardown and reports it, so
/// the frontend can warn the user their tunnel is staying up — but it does **not**
/// retry: a refusal is [`mark_declined`]ed, so the exit-time `disconnect_all` leaves it
/// alone instead of raising a second, parentless prompt after the window is gone.
/// Enumerating the registries directly — rather than the frontend filtering
/// `active_configs` — is the point: `active_configs` hides a tunnel whose liveness
/// probe reads false, which is exactly a tunnel `disconnect_all` would still prompt to
/// kill.
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn disconnect_all_checked() -> Result<(), String> {
    let keys: Vec<String> = {
        let reg = registry().lock_ok();
        let interactive = interactive_registry().lock_ok();
        #[cfg(target_os = "windows")]
        let svc = svc_registry().lock_ok();
        let keys = reg.keys().chain(interactive.keys());
        #[cfg(target_os = "windows")]
        let keys = keys.chain(svc.keys());
        keys.cloned().collect()
    };
    for k in keys {
        disconnect_checked(&k)?;
    }
    Ok(())
}

// --- Windows: interactive-service-first tunnel management --------------------
//
// Windows has no `pkexec`/polkit, but it has something better suited: the
// **OpenVPN Interactive Service** (`OpenVPNServiceInteractive`, installed and
// auto-started by the community installer), which exists precisely so an
// UNELEVATED client can bring a tunnel up. The client sends one startup
// message over `\\.\pipe\openvpn\service` — three NUL-terminated UTF-16LE
// strings: working directory, openvpn command line, stdin data — and the
// SYSTEM service spawns `openvpn.exe` with the *client's* token, appending a
// `--msg-channel` through which the privileged work (TUN adapter open, routes,
// DNS) is done by the service itself. It replies `0x%08x\n%ls\n%ls`: code 0 +
// the spawned pid on success, an error code + text otherwise. The service also
// ties the tunnel to the client: when the pipe drops or the process exits, it
// reverts the routes/DNS it applied (its undo lists) — a service-started
// tunnel can never outlive Tabtivity with the machine's routing still changed.
//
// `connect_streaming` therefore tries the service FIRST. The service owns the
// spawned process's stdio, so the handshake is followed by tailing a `--log`
// file (`wait_for_ready_logfile`, shared with macOS). Authorization caveat: a
// user who is neither elevated nor a member of the "OpenVPN Administrators"
// local group may only use configs inside the machine config directory —
// Tabtivity's stored configs live under %APPDATA%, so [`explain_service_refusal`]
// turns that refusal into the one-time `net localgroup` fix.
//
// Only when the service pipe does not exist (service not installed / not
// running) does the old path run: spawn `openvpn.exe` directly with the same
// `--askpass`-file credential flow as Linux, parsing stdout for the ready
// marker — which only works when Tabtivity itself is elevated (creating the
// TAP/Wintun adapter needs Administrator rights), and the error messages say so.

/// Quote one argument for a Windows command line so `CommandLineToArgvW` —
/// which the interactive service uses to parse the options string — reads it
/// back as a single argv item. MSVCRT rules: backslashes are literal except in
/// front of a `"`, where each doubles and the quote itself is escaped; trailing
/// backslashes double so they can't eat the closing quote. Compiled cfg-free
/// for Linux-run unit tests.
pub fn win_cmdline_quote(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| matches!(c, ' ' | '\t' | '"')) {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat_n('\\', backslashes));
                out.push(ch);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat_n('\\', backslashes * 2));
    out.push('"');
    out
}

/// Join an argv into the single options string the service startup message
/// carries (the service re-parses it with `CommandLineToArgvW`).
pub fn svc_options_string(args: &[String]) -> String {
    args.iter()
        .map(|a| win_cmdline_quote(a))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Encode the interactive service's startup message: three NUL-terminated
/// UTF-16LE strings back to back — working directory, openvpn command line
/// (WITHOUT the program name; the service prepends its registered exe), and
/// stdin data (empty here: credentials travel in files, as on every other
/// platform). Compiled cfg-free for Linux-run unit tests.
pub fn svc_startup_message(workdir: &str, options: &str, stdin_data: &str) -> Vec<u8> {
    let mut msg = Vec::with_capacity((workdir.len() + options.len() + stdin_data.len() + 3) * 2);
    for s in [workdir, options, stdin_data] {
        for unit in s.encode_utf16().chain(std::iter::once(0)) {
            msg.extend_from_slice(&unit.to_le_bytes());
        }
    }
    msg
}

/// A decoded reply from the interactive service: `0x%08x\n%ls\n%ls` in
/// UTF-16LE. `code` 0 is success, with `detail` carrying the spawned
/// `openvpn.exe` pid (also `0x%08x`); otherwise `detail`/`message` are the
/// failing function and its error text.
pub struct SvcResponse {
    pub code: u32,
    pub detail: String,
    pub message: String,
}

/// Parse a service reply. `None` when the bytes aren't the expected shape —
/// the caller reports an unrecognized reply rather than inventing a verdict.
pub fn svc_parse_response(bytes: &[u8]) -> Option<SvcResponse> {
    // `as_chunks::<2>` hands `from_le_bytes` the `[u8; 2]` it wants directly,
    // instead of a slice that has to be re-assembled per code unit. `.0` drops a
    // trailing odd byte, exactly as `chunks_exact(2)` did.
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|c| u16::from_le_bytes(*c))
        .collect();
    let text = String::from_utf16_lossy(&units);
    let text = text.trim_end_matches('\0');
    let mut lines = text.splitn(3, '\n');
    let code = lines.next()?.trim();
    let code = u32::from_str_radix(code.trim_start_matches("0x"), 16).ok()?;
    Some(SvcResponse {
        code,
        detail: lines.next().unwrap_or("").trim().to_string(),
        message: lines.next().unwrap_or("").trim().to_string(),
    })
}

/// The pid the service reports on success (`code` 0, pid in `detail`).
pub fn svc_response_pid(resp: &SvcResponse) -> Option<u32> {
    if resp.code != 0 {
        return None;
    }
    u32::from_str_radix(resp.detail.trim_start_matches("0x"), 16).ok()
}

/// Turn a service refusal into an actionable message. The refusal a non-admin
/// actually hits is the authorization check (Tabtivity's stored configs are not
/// inside the machine config directory), and the fix is the one-time group
/// membership the official OpenVPN GUI also sets up — so say exactly that,
/// keeping the raw service text for everything else. The group's member list
/// is re-read per connect, so no re-logon is needed after adding.
pub fn explain_service_refusal(resp: &SvcResponse) -> String {
    let raw = match (resp.message.is_empty(), resp.detail.is_empty()) {
        (false, false) => format!("{} ({})", resp.message, resp.detail),
        (false, true) => resp.message.clone(),
        (true, false) => resp.detail.clone(),
        (true, true) => format!("error 0x{:08x}", resp.code),
    };
    format!(
        "the OpenVPN Interactive Service refused to start the tunnel: {raw} — if this is \
         an authorization error, add your account to the \"OpenVPN Administrators\" group \
         once (from an elevated prompt: net localgroup \"OpenVPN Administrators\" \
         \"%USERNAME%\" /add) and reconnect"
    )
}

/// The interactive service's control pipe (default instance name).
#[cfg(target_os = "windows")]
const SVC_PIPE: &str = r"\\.\pipe\openvpn\service";

/// How long the service gets to answer the startup message. It only has to
/// validate and `CreateProcess` — the handshake itself is tailed separately.
#[cfg(target_os = "windows")]
const SVC_RESPONSE_TIMEOUT: Duration = Duration::from_secs(15);

/// A tunnel brought up through the interactive service: the control pipe
/// (dropping it is the teardown signal — see [`disconnect`]), the spawned
/// `openvpn.exe` pid, and the runtime files to reap.
#[cfg(target_os = "windows")]
struct SvcVpn {
    pipe: std::fs::File,
    pid: u32,
    pidfile: PathBuf,
    logfile: PathBuf,
}

/// Registry of service-started tunnels, keyed by config path (the Windows
/// third registry, alongside [`registry`] and [`interactive_registry`]).
#[cfg(target_os = "windows")]
fn svc_registry() -> &'static Mutex<HashMap<String, SvcVpn>> {
    static REG: OnceLock<Mutex<HashMap<String, SvcVpn>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Open the service control pipe. `None` = no interactive service on this
/// machine (pipe absent) — the caller falls back to the direct spawn. A busy
/// pipe (another client connecting this instant) is retried briefly: the
/// service re-creates its listening instance right after each accept.
#[cfg(target_os = "windows")]
fn svc_open_pipe() -> Option<std::fs::File> {
    const ERROR_PIPE_BUSY: i32 = 231;
    for _ in 0..5 {
        match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(SVC_PIPE)
        {
            Ok(pipe) => return Some(pipe),
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(_) => return None,
        }
    }
    None
}

/// Bytes waiting on `pipe`, or `None` when the service end is closed. The
/// service closes the pipe when the `openvpn.exe` it spawned for us exits, so
/// `None` doubles as "tunnel over".
#[cfg(target_os = "windows")]
fn pipe_avail(pipe: &std::fs::File) -> Option<usize> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Pipes::PeekNamedPipe;
    let mut avail = 0u32;
    unsafe {
        PeekNamedPipe(
            HANDLE(pipe.as_raw_handle()),
            None,
            0,
            None,
            Some(&mut avail),
            None,
        )
    }
    .ok()
    .map(|()| avail as usize)
}

/// Liveness probe for a service tunnel, draining (and discarding) any pending
/// service chatter so the pipe buffer can never fill up and stall the service.
#[cfg(target_os = "windows")]
fn pipe_alive(pipe: &std::fs::File) -> bool {
    use std::io::Read;
    match pipe_avail(pipe) {
        None => false,
        Some(0) => true,
        Some(n) => {
            let mut scratch = vec![0u8; n];
            let mut reader: &std::fs::File = pipe;
            let _ = reader.read(&mut scratch);
            true
        }
    }
}

/// Read the service's reply to the startup message: poll for bytes (a named
/// pipe read would block indefinitely), then take everything available —
/// message-read mode was set at connect, so that is exactly one reply. `None`
/// on timeout or a broken pipe.
#[cfg(target_os = "windows")]
fn svc_read_response(pipe: &mut std::fs::File, timeout: Duration) -> Option<Vec<u8>> {
    use std::io::Read;
    let start = Instant::now();
    loop {
        let avail = pipe_avail(pipe)?;
        if avail > 0 {
            let mut buf = vec![0u8; avail];
            let n = pipe.read(&mut buf).ok()?;
            buf.truncate(n);
            return Some(buf);
        }
        if start.elapsed() >= timeout {
            return None;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Outcome of a service-first connect: `Done` is authoritative — the service
/// was there, and its verdict (up, or why not) is the connect's. Only
/// `Unavailable` (no pipe: service not installed / not running) falls back to
/// the direct spawn.
#[cfg(target_os = "windows")]
enum SvcAttempt {
    Done(Result<(), String>),
    Unavailable,
}

/// Ask the interactive service to bring the tunnel up (see the section comment
/// for the protocol). `args` is the argv [`openvpn_args`] built; the caller
/// still owns the credential files' lifetime.
#[cfg(target_os = "windows")]
fn svc_connect_streaming(
    config: &str,
    stem: &str,
    args: &[String],
    pidfile: &Path,
    on_line: &impl Fn(&str),
) -> SvcAttempt {
    let Some(mut pipe) = svc_open_pipe() else {
        return SvcAttempt::Unavailable;
    };
    // Message-read mode, so each service reply comes out of `read` whole.
    {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::Pipes::{SetNamedPipeHandleState, PIPE_READMODE_MESSAGE};
        let mode = PIPE_READMODE_MESSAGE;
        let _ = unsafe {
            SetNamedPipeHandleState(HANDLE(pipe.as_raw_handle()), Some(&mode), None, None)
        };
    }

    // The service owns the spawned process's stdio, so the handshake is tailed
    // from a logfile instead (the macOS pattern). Start clean: a stale logfile
    // would satisfy the tail spuriously.
    let logfile = runtime_dir().join(format!("{stem}.svc.log"));
    let _ = std::fs::remove_file(&logfile);
    let mut svc_args = args.to_vec();
    svc_args.push("--log".to_string());
    svc_args.push(logfile.to_string_lossy().into_owned());

    // Working dir = the config's directory, so relative paths inside the config
    // (ca/cert/key) resolve the same as for a direct spawn.
    let workdir = Path::new(config)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_default();
    let msg = svc_startup_message(&workdir, &svc_options_string(&svc_args), "");
    if pipe.write_all(&msg).is_err() {
        return SvcAttempt::Done(Err(
            "could not send the connect request to the OpenVPN Interactive Service".to_string(),
        ));
    }

    let resp = match svc_read_response(&mut pipe, SVC_RESPONSE_TIMEOUT) {
        Some(bytes) => match svc_parse_response(&bytes) {
            Some(resp) => resp,
            None => {
                return SvcAttempt::Done(Err(
                    "unrecognized reply from the OpenVPN Interactive Service".to_string(),
                ));
            }
        },
        None => {
            return SvcAttempt::Done(Err(
                "the OpenVPN Interactive Service did not answer the connect request".to_string(),
            ));
        }
    };
    let Some(pid) = svc_response_pid(&resp) else {
        return SvcAttempt::Done(Err(explain_service_refusal(&resp)));
    };
    on_line(&format!(
        "OpenVPN Interactive Service started openvpn.exe (pid {pid})"
    ));

    let ready = wait_for_ready_logfile(
        &logfile,
        CONNECT_TIMEOUT,
        Duration::from_millis(300),
        || pipe_alive(&pipe),
        |line| on_line(line),
    );
    match ready {
        Ok(()) => {
            svc_registry().lock_ok().insert(
                config.to_string(),
                SvcVpn {
                    pipe,
                    pid,
                    pidfile: pidfile.to_path_buf(),
                    logfile,
                },
            );
            SvcAttempt::Done(Ok(()))
        }
        Err(msg) => {
            // Kill the half-up tunnel; the service sees the exit, reverts any
            // routes/DNS it applied (its undo lists), and closes the pipe.
            kill_root_pid(pid as i32);
            let _ = std::fs::remove_file(&logfile);
            SvcAttempt::Done(Err(explain_openvpn_error(&msg).unwrap_or(msg)))
        }
    }
}

/// Whether the service-started tunnel for `config` is still up; a dead entry
/// (service closed the pipe: its openvpn exited) is reaped with its files.
#[cfg(target_os = "windows")]
fn svc_connected(config: &str) -> bool {
    let mut reg = svc_registry().lock_ok();
    match reg.get(config) {
        Some(svc) if pipe_alive(&svc.pipe) => true,
        Some(_) => {
            if let Some(dead) = reg.remove(config) {
                remember_tail_from_logfile(config, &dead.logfile);
                let _ = std::fs::remove_file(&dead.pidfile);
                let _ = std::fs::remove_file(&dead.logfile);
            }
            false
        }
        None => false,
    }
}

/// Actionable "openvpn not found" message for Windows.
#[cfg(target_os = "windows")]
const OPENVPN_MISSING: &str = "openvpn.exe not found — install OpenVPN (the community build, \
     https://openvpn.net/community-downloads/) to use VPN-gated projects on Windows";

/// Locate `openvpn.exe`: on `PATH`, in a per-user install dir, or under the
/// standard `Program Files\OpenVPN\bin` location a GUI app's PATH usually omits.
#[cfg(target_os = "windows")]
fn resolve_openvpn() -> Option<PathBuf> {
    if crate::paths::binary_on_path("openvpn") {
        return Some(PathBuf::from("openvpn"));
    }
    if let Some(p) = crate::paths::resolve_offpath_binary("openvpn") {
        return Some(p);
    }
    for key in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(pf) = std::env::var_os(key) {
            let cand = PathBuf::from(pf)
                .join("OpenVPN")
                .join("bin")
                .join("openvpn.exe");
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

/// Like [`connect`], but invokes `on_line` for every line OpenVPN emits while the
/// tunnel comes up, so the caller can stream the live handshake into a read-only
/// log. Interactive-service-first (see the section comment); the direct spawn
/// below is only the fallback for a machine without the service.
#[cfg(target_os = "windows")]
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

    let stem = safe_stem(config);
    let pidfile = runtime_dir().join(format!("{stem}.pid"));
    // Root writes it: no symlink may stand there (#868). Before the credentials,
    // so a refusal leaves no secret file behind.
    prepare_root_pidfile(&pidfile)?;
    // Feed the secrets through whichever channels the config actually reads —
    // both, when it has an `auth-user-pass` account *and* an encrypted key.
    let (userpass_file, askpass_file) =
        write_credfiles(config, &stem, username, password, key_passphrase)?;
    let args = connect_args(
        config,
        userpass_file.as_deref(),
        askpass_file.as_deref(),
        &pidfile,
    )?;
    let remove_credfiles = || {
        for f in [userpass_file.as_deref(), askpass_file.as_deref()]
            .into_iter()
            .flatten()
        {
            let _ = std::fs::remove_file(f);
        }
    };

    // Service first: its verdict is final. Only a missing service (no pipe)
    // falls through to the direct spawn, which needs an elevated Tabtivity.
    match svc_connect_streaming(config, &stem, &args, &pidfile, &on_line) {
        SvcAttempt::Done(result) => {
            remove_credfiles();
            return result;
        }
        SvcAttempt::Unavailable => {}
    }

    let Some(exe) = resolve_openvpn() else {
        remove_credfiles();
        return Err(OPENVPN_MISSING.to_string());
    };

    // `command_no_window` adds CREATE_NO_WINDOW so the long-lived openvpn.exe
    // does not own a flashing console window.
    let spawn_result = crate::paths::command_no_window(&exe)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();

    let mut child = match spawn_result {
        Ok(c) => c,
        Err(e) => {
            remove_credfiles();
            return Err(format!(
                "failed to launch openvpn.exe: {e} — the OpenVPN Interactive Service is not \
                 running, and a direct spawn needs {app} itself to run as Administrator",
                app = crate::brand::DISPLAY
            ));
        }
    };

    // Stream stdout/stderr until the ready marker, EOF, or timeout.
    let ready = wait_for_ready(&mut child, &on_line, &fresh_tail(config));
    remove_credfiles();

    match ready {
        Ok(()) => {
            registry()
                .lock_ok()
                .insert(config.to_string(), VpnProc { child, pidfile });
            Ok(())
        }
        Err(msg) => {
            let _ = child.kill();
            let _ = child.wait();
            // A recognized credential error stands on its own — appending the
            // adapter/Administrator hint to "wrong password" would just mislead.
            Err(explain_openvpn_error(&msg).unwrap_or_else(|| {
                format!(
                    "{msg} — if this is a permissions/adapter error, start the OpenVPN \
                     Interactive Service (OpenVPNServiceInteractive) so {app} can connect \
                     unelevated, run {app} as Administrator, or (re)install the OpenVPN \
                     TAP/Wintun driver",
                    app = crate::brand::DISPLAY
                )
            }))
        }
    }
}

/// Tear down the tunnel for `config` if it is up. Best-effort, three flavours:
/// an interactive tunnel (typed into a terminal tab) by the pid it wrote; a
/// service-started tunnel by user-level `taskkill` (its `openvpn.exe` runs with
/// THIS user's token) plus dropping the control pipe — the service sees the
/// exit, reverts the routes/DNS it applied, and closes its end; a direct-spawn
/// child via `taskkill /T` on its handle. A missing/already-dead tunnel is
/// treated as success.
#[cfg(target_os = "windows")]
pub fn disconnect(config: &str) -> Result<(), String> {
    // An interactive tunnel has no child of ours — kill it by the pid it wrote
    // (this was missing on Windows; Linux/macOS have always done it).
    disconnect_interactive(config);
    let svc = svc_registry().lock_ok().remove(config);
    if let Some(svc) = svc {
        kill_root_pid(svc.pid as i32);
        drop(svc.pipe);
        let _ = std::fs::remove_file(&svc.pidfile);
        let _ = std::fs::remove_file(&svc.logfile);
    }
    let proc = registry().lock_ok().remove(config);
    let Some(mut proc) = proc else {
        return Ok(());
    };
    let pid = proc.child.id();
    let _ = crate::paths::command_no_window("taskkill")
        .args(["/F", "/T", "/PID", &pid.to_string()])
        .output();
    let _ = proc.child.kill();
    let _ = proc.child.wait();
    let _ = std::fs::remove_file(&proc.pidfile);
    Ok(())
}

// --- macOS: osascript-elevated daemon + logfile tail -------------------------
//
// macOS has no `pkexec`/polkit analogue; privileged one-shots go through
// `osascript -e 'do shell script … with administrator privileges'` (the system
// admin-auth dialog). That call BLOCKS until the launched command exits, so
// OpenVPN must not run in the foreground — it is started with `--daemon --log
// <file>`: the parent exits as soon as the daemon forks (osascript returns),
// and the handshake is followed by tailing the logfile for the ready marker.
// There is consequently no `Child` to track: the macOS registry keys the
// config to its pidfile/logfile, liveness is `kill(pid, 0)` (EPERM = alive —
// the daemon is root; treating EPERM as dead is the exact 28l lamp bug), and
// teardown is a second admin-prompted `kill -TERM <pid>` (accepted for v1;
// management-interface teardown would avoid the prompt but needs the config
// to opt in — follow-up note in TODO 31e).

/// Escape `s` for embedding inside an AppleScript double-quoted string
/// literal: backslashes and double quotes are the only metacharacters.
/// Compiled cfg-free so it is unit-tested on Linux.
pub fn applescript_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if ch == '\\' || ch == '"' {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Build the AppleScript source that runs `shell_cmd` elevated with the given
/// dialog `prompt` — the macOS analog of prefixing `pkexec`. `shell_cmd` must
/// already be shell-quoted (see [`shell_quote`]); this wraps it for the
/// AppleScript string context. Compiled cfg-free for Linux-run unit tests.
pub fn macos_admin_shell_command(shell_cmd: &str, prompt: &str) -> String {
    format!(
        "do shell script \"{}\" with administrator privileges with prompt \"{}\"",
        applescript_escape(shell_cmd),
        applescript_escape(prompt)
    )
}

/// Read and validate the pid recorded in `pidfile`: digits only (same
/// validation as `kill_pidfile` — the file is root-written, but never feed a
/// non-numeric string to `kill`). `None` when missing/empty/invalid. Compiled
/// cfg-free for Linux-run unit tests.
pub fn pidfile_pid(pidfile: &Path) -> Option<i32> {
    let contents = std::fs::read_to_string(pidfile).ok()?;
    let pid = contents.trim();
    if pid.is_empty() || !pid.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    pid.parse().ok()
}

/// Follow `logfile` until the OpenVPN ready marker appears (`Ok`), the daemon
/// dies without it (`Err` with the log tail), or `timeout` elapses (`Err`).
/// The logfile analog of `wait_for_ready`'s pipe loop, for a daemonized
/// OpenVPN whose parent already exited. Emits every COMPLETE line to
/// `on_line` (a trailing partial line is held until its newline arrives).
/// `still_alive` is consulted after each drain so a death right after writing
/// the failure reason still surfaces that reason. std-only and cfg-free so it
/// is unit-tested on Linux with a temp file.
pub fn wait_for_ready_logfile(
    logfile: &Path,
    timeout: Duration,
    poll: Duration,
    still_alive: impl Fn() -> bool,
    on_line: impl Fn(&str),
) -> Result<(), String> {
    let start = Instant::now();
    let mut seen = 0usize; // byte offset of consumed (complete) lines
    let mut tail: Vec<String> = Vec::new();
    loop {
        // Raw bytes + lossy per-line decode: a log with a stray non-UTF-8 byte
        // must not stall the whole tail.
        let bytes = std::fs::read(logfile).unwrap_or_default();
        while let Some(nl) = bytes[seen.min(bytes.len())..]
            .iter()
            .position(|&b| b == b'\n')
        {
            let line = String::from_utf8_lossy(&bytes[seen..seen + nl]);
            let line = line.trim_end_matches('\r');
            on_line(line);
            if line.contains(READY_MARKER) {
                return Ok(());
            }
            tail.push(line.to_string());
            if tail.len() > 8 {
                tail.remove(0);
            }
            seen += nl + 1;
        }
        if !still_alive() {
            let detail = tail.join("; ");
            return if detail.is_empty() {
                Err("OpenVPN exited before the tunnel came up".to_string())
            } else {
                Err(format!("OpenVPN failed: {detail}"))
            };
        }
        if start.elapsed() >= timeout {
            return Err("OpenVPN connection timed out".to_string());
        }
        std::thread::sleep(poll);
    }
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
fn resolve_openvpn() -> Option<PathBuf> {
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
    // Stale files from a previous run would satisfy the tail/liveness checks
    // spuriously — start clean.
    let _ = std::fs::remove_file(&pidfile);
    let _ = std::fs::remove_file(&logfile);
    forget_tail(config);
    // Root writes both: refuse a symlinked runtime folder (#868).
    if let Err(e) = prepare_root_pidfile(&pidfile) {
        remove_credfiles();
        return Err(e);
    }

    let mut args = connect_args(
        config,
        userpass_file.as_deref(),
        askpass_file.as_deref(),
        &pidfile,
    )?;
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
            return Err(format!("failed to run osascript: {e}"));
        }
    };
    if !output.status.success() {
        remove_credfiles();
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(if stderr.contains("User canceled") {
            "administrator authorization was declined".to_string()
        } else {
            let msg = stderr.trim();
            if msg.is_empty() {
                "osascript failed to start OpenVPN".to_string()
            } else {
                format!("failed to start OpenVPN: {msg}")
            }
        });
    }

    // Tail the logfile until the marker / dead daemon / timeout. A missing
    // pidfile means the daemon is still writing it — only a RECORDED pid that
    // fails the probe counts as dead.
    let ready = wait_for_ready_logfile(
        &logfile,
        CONNECT_TIMEOUT,
        Duration::from_millis(200),
        || pidfile_pid(&pidfile).map(pid_alive).unwrap_or(true),
        &on_line,
    );
    // The credentials have been read by now; remove them regardless of outcome.
    remove_credfiles();

    match ready {
        Ok(()) => {
            mac_registry()
                .lock_ok()
                .insert(config.to_string(), MacVpn { pidfile, logfile });
            Ok(())
        }
        // Say which secret was wrong; fall back to the raw log tail.
        Err(msg) => Err(explain_openvpn_error(&msg).unwrap_or(msg)),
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

// ── The VPN gate for network accounts ───────────────────────────────────────

/// True while at least one tunnel Tabtivity knows about is up — headless,
/// service-started, or typed into a terminal tab. This is the whole definition
/// of "VPN on" for a VPN-gated mail or CalDAV account, and its limit is worth
/// stating: a tunnel brought up outside Tabtivity (NetworkManager, WireGuard, a
/// hand-run `openvpn`) is invisible here, so an account gated on it never
/// connects. The account dialogs say so.
pub fn any_tunnel_up() -> bool {
    !active_configs().is_empty()
}

/// The refusal a gated account gets while no tunnel is up. One sentence shared
/// by mail and CalDAV so the two surfaces explain the same state the same way.
pub const VPN_GATE_REFUSAL: &str = "this account only connects while an OpenVPN tunnel \
     is up, and none is — connect the VPN from the header, then check again";

/// The decision, separated from the probe so it can be tested without a tunnel:
/// an account that is not gated may always connect; a gated one only while a
/// tunnel is up.
pub fn gate_allows(require_vpn: bool, tunnel_up: bool) -> bool {
    !require_vpn || tunnel_up
}

/// Refuse a gated account's network work while no tunnel is up. `Ok` for an
/// account that is not gated at all, which makes this safe to call
/// unconditionally at the one choke point each subsystem has.
pub fn account_gate(require_vpn: bool) -> Result<(), String> {
    if gate_allows(require_vpn, any_tunnel_up()) {
        Ok(())
    } else {
        Err(VPN_GATE_REFUSAL.to_string())
    }
}

#[cfg(test)]
mod tests;
