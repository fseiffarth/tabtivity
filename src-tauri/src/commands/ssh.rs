//! SSH commands for remote projects.
//!
//! These shell out to the system `ssh` binary in `BatchMode` so the user's
//! existing key/agent/`~/.ssh/config` setup is the source of truth. We never
//! build a shell string from user input: `host`, `user`, `path` and `port` are
//! passed as separate argv items, and we reject values that could be mistaken
//! for `ssh`/`ls` options (a leading `-`) or that contain control characters.

use std::process::Command;

use serde::Serialize;

// The validation + base-argv helpers live in `services::ssh_common` so every
// remote path shares a single validated implementation.
use crate::services::sftp;
use crate::services::ssh_common::{ssh_base_args, ssh_password_base_args};

/// One entry in a remote directory listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RemoteEntry {
    pub name: String,
    pub is_dir: bool,
}

/// Availability of the external binaries remote projects rely on, so the UI can
/// warn the moment the "Remote (SSH) project" checkbox is enabled instead of
/// only surfacing a failure after the user tries to connect. Remote projects are
/// SSH/SFTP-native (no FUSE mount), so only `sshpass`/`openvpn` are relevant.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SshTooling {
    /// Whether non-interactive password auth works without the user installing
    /// anything. Always true on Unix (OpenSSH's own `SSH_ASKPASS` carries it);
    /// on Windows it still depends on `sshpass` being present.
    pub password_auth: bool,
    /// `openvpn` + `pkexec` — required only for VPN-gated hosts.
    pub openvpn: bool,
    /// `rsync` on the LOCAL `PATH`. Display only: whether the SSH-sync bulk
    /// fast path runs is `remote_sync::rsync_fast_path`'s, by the version of the
    /// copy a pull spawns on each end (3.0 or later; else the SFTP floor).
    pub rsync: bool,
}

/// Report which remote-project tools are present on `PATH`. Called when the
/// remote checkbox is toggled on so missing tools can be flagged up front.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn ssh_tooling_status() -> SshTooling {
    SshTooling {
        password_auth: crate::services::ssh_common::password_auth_available(),
        openvpn: crate::services::openvpn::openvpn_available(),
        rsync: crate::services::remote_sync::rsync_available_local(),
    }
}

/// What the fingerprint-confirmation dialog shows for a host Tabtivity has never
/// connected to. Accepting hands the shown fingerprints back to
/// [`ssh_trust_host_key`], which re-scans and stores only a key carrying one of
/// them — so what gets stored is exactly what was shown.
#[derive(Debug, Clone, Serialize)]
pub struct HostKeyPreview {
    /// Resolved `host:port` (after `~/.ssh/config`), so the dialog names the
    /// machine the key actually belongs to rather than the alias typed.
    pub target: String,
    /// True when the key is already in known_hosts — the dialog then has nothing
    /// to ask and the caller can proceed straight to connecting.
    pub known: bool,
    pub keys: Vec<crate::services::ssh_common::HostKeyFingerprint>,
}

/// Fetch the SSH host keys a host currently offers, so the user can verify the
/// fingerprint before a password is sent to it (see
/// `ssh_common::guard_first_contact`). Async + `spawn_blocking`: `ssh-keyscan`
/// talks to the network and would otherwise freeze the window.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_host_key_preview(
    host: String,
    port: Option<u16>,
) -> Result<HostKeyPreview, String> {
    app_core::rt::try_blocking("host key preview failed", move || {
        use crate::services::ssh_common as sc;
        let (resolved, resolved_port) = sc::resolve_host_port(&host, port);
        let known = sc::host_key_known(&resolved, resolved_port);
        let (_, keys) = sc::scan_host_keys(&host, port)?;
        Ok(HostKeyPreview {
            target: format!("{resolved}:{resolved_port}"),
            known,
            keys,
        })
    })
    .await
}

/// Record the user's acceptance of the keys `ssh_host_key_preview` showed, by
/// appending them to `~/.ssh/known_hosts`. This is the *only* thing that clears
/// the first-contact gate, and it exists solely to be reachable from a click — no
/// launch or background path may call it.
///
/// Takes the host, not known_hosts text: the backend scans `host`/`port` again
/// and writes only a plain line for that host whose key has one of
/// `fingerprints` (the ones the dialog showed). Async: the scan talks to the
/// network.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_trust_host_key(
    host: String,
    port: Option<u16>,
    fingerprints: Vec<String>,
) -> Result<(), String> {
    app_core::rt::try_blocking("host key trust failed", move || {
        crate::services::ssh_common::trust_host_key(&host, port, &fingerprints)
    })
    .await
}

/// Most-recently-used SSH addresses to keep. Old entries past this fall off.
const SSH_ADDRESS_CAP: usize = 20;

/// File backing the recently-used SSH address list (a plain `Vec<String>`).
fn ssh_addresses_path() -> std::path::PathBuf {
    crate::storage::state_dir().join("ssh_addresses.json")
}

/// Merge `addr` into `existing` as a most-recently-used list: drop any prior
/// case-insensitive duplicate, prepend the new value, and cap the length. Pure
/// so the dedupe/cap policy is unit-tested without touching disk.
fn merge_recent_address(existing: Vec<String>, addr: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(existing.len() + 1);
    out.push(addr.to_string());
    for e in existing {
        if !e.eq_ignore_ascii_case(addr) {
            out.push(e);
        }
    }
    out.truncate(SSH_ADDRESS_CAP);
    out
}

/// Previously-used SSH addresses (most-recent first) so the project dialog can
/// offer them for reuse instead of retyping. Best-effort: a missing or corrupt
/// store yields an empty list.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn ssh_list_addresses() -> Vec<String> {
    crate::storage::read_json(&ssh_addresses_path()).unwrap_or_default()
}

/// Remember `address` as the most-recently-used SSH address. Trims and validates
/// it (rejecting blanks, option-looking values, and control chars) so we never
/// persist something the connect path couldn't use, then moves it to the front
/// of the recents list.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn ssh_remember_address(address: String) -> Result<(), String> {
    let trimmed = address.trim();
    if trimmed.is_empty() {
        return Err("empty SSH address".to_string());
    }
    crate::services::ssh_common::validate_arg("SSH address", trimmed)?;
    remember_address_in(&ssh_addresses_path(), trimmed)
}

fn remember_address_in(file: &std::path::Path, address: &str) -> Result<(), String> {
    crate::storage::patch_private_json(file, Vec::new(), |list: &mut Vec<String>| {
        *list = merge_recent_address(std::mem::take(list), address);
        Ok(())
    })
}

/// Most-recently-used remote paths to keep, per host. Old entries past this
/// fall off.
const REMOTE_PATH_CAP: usize = 20;

/// File backing the recently-used remote-path lists, keyed by host
/// (case-insensitive) so a path picked on one host isn't suggested for another.
fn remote_paths_path() -> std::path::PathBuf {
    crate::storage::state_dir().join("remote_paths.json")
}

/// Merge `path` into `existing` as a most-recently-used list: drop any prior
/// exact-match duplicate (paths are case-sensitive, unlike hostnames), prepend
/// the new value, and cap the length. Pure so the dedupe/cap policy is
/// unit-tested without touching disk.
fn merge_recent_path(existing: Vec<String>, path: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(existing.len() + 1);
    out.push(path.to_string());
    for e in existing {
        if e != path {
            out.push(e);
        }
    }
    out.truncate(REMOTE_PATH_CAP);
    out
}

/// Previously-used remote paths for `host` (most-recent first), so the project
/// dialog can offer them for reuse instead of re-browsing. Best-effort: a
/// missing or corrupt store, or a host with no history, yields an empty list.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remote_list_paths(host: String) -> Vec<String> {
    let store: std::collections::HashMap<String, Vec<String>> =
        crate::storage::read_json(&remote_paths_path()).unwrap_or_default();
    store.get(&host.to_lowercase()).cloned().unwrap_or_default()
}

/// Remember `path` as the most-recently-used remote path for `host`. Trims and
/// validates it (rejecting blanks, option-looking values, and control chars) so
/// we never persist something the browse/connect path couldn't use, then moves
/// it to the front of that host's recents list.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remote_remember_path(host: String, path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("empty remote path".to_string());
    }
    crate::services::ssh_common::validate_arg("remote path", trimmed)?;
    remember_path_in(&remote_paths_path(), host.to_lowercase(), trimmed)
}

fn remember_path_in(file: &std::path::Path, key: String, path: &str) -> Result<(), String> {
    crate::storage::patch_private_json(
        file,
        std::collections::HashMap::new(),
        |store: &mut std::collections::HashMap<String, Vec<String>>| {
            let existing = store.remove(&key).unwrap_or_default();
            store.insert(key, merge_recent_path(existing, path));
            Ok(())
        },
    )
}

/// File backing the per-host **standard** remote paths set from Settings'
/// "Remote Connections" panel — a `HashMap<host, path>`, keyed case-
/// insensitively like `remote_paths.json`. Distinct from that file: this one
/// holds one explicit, user-chosen default per host, not an auto-remembered
/// recents list.
fn remote_host_defaults_path() -> std::path::PathBuf {
    crate::storage::state_dir().join("remote_host_defaults.json")
}

/// All per-host standard paths configured from Settings, for the "Remote
/// Connections" panel to list and edit.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remote_list_default_paths() -> std::collections::HashMap<String, String> {
    crate::storage::read_json(&remote_host_defaults_path()).unwrap_or_default()
}

/// The configured standard remote path for `host`, if any. Consulted when a
/// connect/browse flow would otherwise fall back to `ssh_default_dir`'s SSH
/// home-directory guess, so a host with a preferred working directory starts
/// there instead every time.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remote_get_default_path(host: String) -> Option<String> {
    let store: std::collections::HashMap<String, String> =
        crate::storage::read_json(&remote_host_defaults_path()).unwrap_or_default();
    store.get(&host.to_lowercase()).cloned()
}

/// Set (or, with a blank `path`, clear) the standard remote path for `host`.
/// Trims and validates a non-empty path the same way `remote_remember_path`
/// does, so it can't smuggle in an `ssh`/`sftp`-option-looking value or
/// control characters.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn remote_set_default_path(host: String, path: String) -> Result<(), String> {
    let key = host.trim().to_lowercase();
    if key.is_empty() {
        return Err("empty host".to_string());
    }
    let trimmed = path.trim();
    if !trimmed.is_empty() {
        crate::services::ssh_common::validate_arg("remote path", trimmed)?;
    }
    set_default_path_in(&remote_host_defaults_path(), key, trimmed)
}

/// Set `key`'s standard path to `path`, or clear it when `path` is empty.
fn set_default_path_in(file: &std::path::Path, key: String, path: &str) -> Result<(), String> {
    crate::storage::patch_private_json(
        file,
        std::collections::HashMap::new(),
        |store: &mut std::collections::HashMap<String, String>| {
            if path.is_empty() {
                store.remove(&key);
            } else {
                store.insert(key, path.to_string());
            }
            Ok(())
        },
    )
}

/// Open a web URL in the user's default browser. Refuses anything that is not an
/// `http(s)` URL so it cannot be turned into a launcher for arbitrary local files
/// or schemes. The shell call runs off the main thread: a slow association
/// handler or shell extension would otherwise hold the window still.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let url = web_url_to_open(&url)?;
    app_core::rt::try_blocking("open url", move || {
        opener::open(url.as_str()).map_err(|e| format!("failed to open {url}: {e}"))
    })
    .await
}

/// The URL [`open_external_url`] hands to the OS, parsed (so the OS gets the
/// normalised form, not the caller's string): `http` or `https` in any case,
/// with a host, no user name or password, and no control characters or
/// surrounding whitespace in what was given (the parser would drop a tab or
/// newline silently, and the OS may not).
fn web_url_to_open(raw: &str) -> Result<url::Url, String> {
    const REFUSED: &str = "refusing to open a non-web URL";
    if raw.chars().any(char::is_control) || raw != raw.trim() {
        return Err(REFUSED.to_string());
    }
    let url = url::Url::parse(raw).map_err(|_| REFUSED.to_string())?;
    let has_host = url.host_str().is_some_and(|h| !h.is_empty());
    if !matches!(url.scheme(), "http" | "https") || !has_host || !url.username().is_empty() || url.password().is_some() {
        return Err(REFUSED.to_string());
    }
    Ok(url)
}

/// Last line of the raw half of a failed run that exited 255, ssh's status for a
/// connection or authentication failure. ssh never prints it; [`ssh_unreachable`]
/// reads it so a failure that said nothing ssh-prefixed (a reset or close
/// mid-handshake, which `LogLevel=ERROR` leaves silent) still reads as unreachable.
const SSH_EXIT_255: &str = "\u{1e}ssh-exit-255";

/// How long a credential check ([`ssh_probe`]) may take, start to finish.
/// `ConnectTimeout` bounds only TCP and the banner: name resolution, a dead
/// ControlMaster the run rides (its `ServerAlive` takes ~45 s to notice) and a
/// stalled login are not covered, and the Machines menu waits for every host.
const PROBE_LIMIT: std::time::Duration = std::time::Duration::from_secs(15);

/// [`PROBE_LIMIT`] for [`ssh_connect`]: a person is waiting, and a slow login
/// node gets more room than a menu-open sweep.
const CONNECT_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Run a built command, returning stdout on success or `(explained, raw stderr)`
/// on failure (a generic message and no stderr when it printed nothing). `what`
/// names the binary for error messages. The explained form is deliberately lossy,
/// so a caller that decides on what ssh said (a wrong key passphrase vs a
/// server-side failure in [`run_ssh_auth`], a dead network in [`probe_verdict`])
/// reads the raw half.
///
/// With `limit`, a run that outlives it is killed with its process group and
/// reported as a 255 exit with nothing printed, which [`ssh_unreachable`] reads
/// as unreachable: no credential was judged.
fn capture_raw_within(
    mut cmd: Command,
    what: &str,
    limit: Option<std::time::Duration>,
) -> Result<String, (String, String)> {
    let output = match limit {
        Some(limit) => crate::paths::output_within(cmd, limit).map_err(|e| {
            if e.kind() == std::io::ErrorKind::TimedOut {
                (
                    format!("{what} got no answer within {} s", limit.as_secs()),
                    SSH_EXIT_255.to_string(),
                )
            } else {
                (format!("failed to run {what}: {e}"), String::new())
            }
        })?,
        None => cmd
            .output()
            .map_err(|e| (format!("failed to run {what}: {e}"), String::new()))?,
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        // ssh exits 255 for every connection failure; the classifier reads that through
        // a marker line on the raw half (see `SSH_EXIT_255`). The explained half and the
        // `stderr` the caller shows never carry it.
        // The marker's control byte is dropped from what the run printed first, so no
        // output can spell the marker itself.
        let clean = stderr.replace('\u{1e}', "");
        let raw = if output.status.code() == Some(255) {
            if clean.is_empty() { SSH_EXIT_255.to_string() } else { format!("{clean}\n{SSH_EXIT_255}") }
        } else {
            clean
        };
        if stderr.is_empty() {
            return Err((format!("{what} command failed"), raw));
        }
        // Headless has no terminal for the user to read, so translate what OpenSSH
        // said into what they got wrong. Unrecognized stderr passes through
        // verbatim rather than being flattened into a vague guess.
        let explained = crate::services::ssh_common::explain_ssh_error(&stderr)
            .unwrap_or_else(|| stderr.clone());
        return Err((explained, raw));
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// Replace a failed ssh result with the prompt the askpass shim refused to answer,
/// when there was one. Without this a refusal surfaces as OpenSSH's generic
/// `Permission denied` — which is exactly the dead end the shape check exists to
/// avoid: the user needs to be told the host asked for something else, and what.
///
/// Must be called while the [`Askpass`](crate::services::ssh_common::Askpass) guard
/// is still alive; dropping it deletes the record.
#[cfg(any(unix, windows))]
fn askpass_refusal_raw(
    kind: crate::services::ssh_common::SecretKind,
    askpass: &crate::services::ssh_common::Askpass,
    result: Result<String, (String, String)>,
) -> Result<String, (String, String, bool)> {
    let Err((explained, raw)) = result else {
        return result.map_err(|(e, r)| (e, r, false));
    };
    // Both reads must happen before the guard drops (it deletes its files).
    if crate::services::ssh_common::secret_rejected_locally(kind, Some(askpass), &raw) {
        return Err((crate::services::ssh_common::wrong_passphrase_error(), raw, true));
    }
    match askpass.refused_prompt() {
        Some(prompt) => Err((
            crate::services::ssh_common::unexpected_prompt_error(&prompt),
            raw,
            false,
        )),
        None => Err((explained, raw, false)),
    }
}

/// Run an ssh command against `[user@]host[:port]`, choosing the auth method by
/// whether a non-empty `password` was supplied:
///   - password present → password-only auth via OpenSSH's own `SSH_ASKPASS` shim
///     (`services::ssh_common::make_askpass`) — on Windows only when OpenSSH ≥ 8.4
///     supports `SSH_ASKPASS_REQUIRE`, with `sshpass -e` as the legacy fallback.
///   - otherwise → key/agent auth in `BatchMode=yes` (the original v1 flow).
///
/// Returns ssh stdout on success or the trimmed stderr on failure.
///
/// `pub(crate)`: also called by
/// `commands::global_machines::global_machine_monitor_snapshot`, which needs
/// this exact password-vs-key branching for a project-free host (no pooled
/// ControlMaster to ride, unlike `remote_usage::check_usage`).
pub(crate) fn run_ssh_auth(
    user: &Option<String>,
    host: &str,
    port: Option<u16>,
    password: Option<&str>,
    remote: &[&str],
) -> Result<String, String> {
    run_ssh_auth_raw(user, host, port, password, remote, false, None).map_err(|(explained, _)| explained)
}

/// [`run_ssh_auth`] keeping ssh's raw stderr alongside the explained message, for
/// the caller that must classify a failure ([`ssh_probe`]). The explained form is
/// written for a person and says "No route to the host", so a classifier reading
/// it matches nothing; the raw half is empty when ssh never ran.
///
/// `quiet` adds `-o LogLevel=ERROR` ([`quiet_ssh`]): the probe's stderr is then
/// ssh's own errors only, never a server's pre-auth banner. `limit` bounds each
/// ssh run ([`capture_raw_within`]); `None` for a caller whose remote command
/// does real work.
fn run_ssh_auth_raw(
    user: &Option<String>,
    host: &str,
    port: Option<u16>,
    password: Option<&str>,
    remote: &[&str],
    quiet: bool,
    limit: Option<std::time::Duration>,
) -> Result<String, (String, String)> {
    run_ssh_auth_by(user, host, port, password, remote, quiet, limit).map(|(out, _)| out)
}

/// [`run_ssh_auth_raw`] also saying whether a supplied secret did the login:
/// `false` with a secret given means a key-only host was signed in to by key, and
/// the secret was never judged — so it must not be saved as if it had worked.
fn run_ssh_auth_by(
    user: &Option<String>,
    host: &str,
    port: Option<u16>,
    password: Option<&str>,
    remote: &[&str],
    quiet: bool,
    limit: Option<std::time::Duration>,
) -> Result<(String, bool), (String, String)> {
    use crate::services::ssh_common::SecretKind;

    let never_ran = |e: String| (e, String::new());
    let Some(pw) = password.filter(|p| !p.is_empty()) else {
        let base = quiet_ssh(ssh_base_args(user, host, port).map_err(never_ran)?, quiet);
        let mut cmd = crate::paths::command_no_window("ssh");
        cmd.args(&base);
        cmd.args(remote);
        return capture_raw_within(cmd, "ssh", limit).map(|out| (out, false)).map_err(|(err, raw)| {
            // A host that never answered judged no key, and the hint costs two
            // more subprocesses per dead host on every sweep.
            if ssh_unreachable(&raw) {
                return (err, raw);
            }
            // `BatchMode=yes` never asks for an encrypted key's passphrase, so a
            // locked key surfaces as a bare "Permission denied (publickey)" with
            // nothing pointing at the actual cause. Name it.
            let err = match crate::services::ssh_common::locked_key_hint(user, host, port) {
                Some(hint) => format!("{err}\n\n{hint}"),
                None => err,
            };
            (err, raw)
        });
    };

    let kinds = crate::services::ssh_common::secret_attempt_order(user, host, port);
    let last = kinds.len() - 1;
    let mut error = (String::new(), String::new());
    for (i, kind) in kinds.iter().copied().enumerate() {
        if kind == SecretKind::Password {
            // Never hand a password to a host whose key has not been vetted — the
            // one thing `accept-new` does not cover (see `guard_first_contact`).
            // A passphrase needs no such gate: it never leaves this machine.
            crate::services::ssh_common::guard_first_contact(host, port).map_err(never_ran)?;
        }
        let base = if kind == SecretKind::Password {
            ssh_password_base_args(user, host, port)
        } else {
            crate::services::ssh_common::ssh_passphrase_base_args(user, host, port)
        }
        .map_err(never_ran)?;
        let base = quiet_ssh(base, quiet);
        match run_one_secret_attempt(kind, pw, &base, remote, limit) {
            Ok(out) => return Ok((out, true)),
            Err((explained, raw, rejected_locally)) => {
                // A key-only host: the password argv offers no key, so a password
                // saved before the lockdown would shut a working key out for good.
                if kind == SecretKind::Password
                    && crate::services::ssh_common::key_only_refusal(&raw)
                {
                    return run_ssh_auth_by(user, host, port, None, remote, quiet, limit);
                }
                // Definitively a wrong passphrase: retrying it as a login password
                // would disclose a local secret to the host. A host that never
                // answered judged no secret, so the next kind would only wait
                // out the same timeout again.
                let stop = rejected_locally || i == last || ssh_unreachable(&raw);
                error = (explained, raw);
                if stop {
                    return Err(error);
                }
            }
        }
    }
    Err(error)
}

/// `base` (an option list ending in the `[user@]host` target) with `-o LogLevel=ERROR`
/// before the target when `quiet`. OpenSSH prints a server's pre-auth banner, and its
/// own "Connection closed/reset by …" notes, only at INFO and above, so at ERROR what
/// is left on stderr is ssh's errors: `ssh: connect to host …`, `Could not resolve
/// hostname`, `kex_exchange_identification: …`, `Permission denied (…)`. A command-line
/// option outranks `~/.ssh/config`'s `LogLevel`. Checked against OpenSSH 10.2: a
/// `Connection closed by`/`reset by` line goes away at ERROR, the others stay.
fn quiet_ssh(mut base: Vec<String>, quiet: bool) -> Vec<String> {
    if quiet && !base.is_empty() {
        let at = base.len() - 1;
        base.splice(at..at, ["-o".to_string(), "LogLevel=ERROR".to_string()]);
    }
    base
}

/// One authentication attempt for [`run_ssh_auth`]: build `ssh` (or `sshpass`)
/// with the askpass shim for `kind` attached, run it, and return stdout or
/// `(explained, raw stderr, rejected locally)`.
///
/// The askpass guard must outlive the ssh run — the shim is invoked *during*
/// authentication — so it stays in scope until `capture_raw_within` returns, and its
/// refusal record is read before it drops (dropping deletes it).
fn run_one_secret_attempt(
    kind: crate::services::ssh_common::SecretKind,
    secret: &str,
    base: &[String],
    remote: &[&str],
    limit: Option<std::time::Duration>,
) -> Result<String, (String, String, bool)> {
    let build_err = |e: String| (e, String::new(), false);

    #[cfg(unix)]
    {
        let mut cmd = crate::paths::command_no_window("ssh");
        cmd.args(base);
        cmd.args(remote);
        let askpass =
            crate::services::ssh_common::make_askpass_for(kind, secret, base).map_err(build_err)?;
        for (k, v) in askpass.env_vars() {
            cmd.env(k, v);
        }
        let out = capture_raw_within(cmd, "ssh", limit);
        askpass_refusal_raw(kind, &askpass, out)
    }
    #[cfg(not(unix))]
    {
        use crate::services::ssh_common::SecretKind;

        // Windows: same SSH_ASKPASS path when OpenSSH is >= 8.4; older installs
        // (Win10-inbox 8.1) fall back to sshpass, which can only answer a
        // *password* prompt. All commands use `command_no_window`, so no console
        // flashes either way.
        if crate::services::ssh_common::ssh_supports_askpass() {
            let mut cmd = crate::paths::command_no_window("ssh");
            cmd.args(base);
            cmd.args(remote);
            let askpass = crate::services::ssh_common::make_askpass_for(kind, secret, base)
                .map_err(build_err)?;
            for (k, v) in askpass.env_vars() {
                cmd.env(k, v);
            }
            let out = capture_raw_within(cmd, "ssh", limit);
            askpass_refusal_raw(kind, &askpass, out)
        } else if kind == SecretKind::KeyPassphrase {
            Err(build_err(
                "unlocking a passphrase-protected SSH key needs OpenSSH 8.4+ — update \
                 OpenSSH, or run `ssh-add` to load the key before connecting"
                    .to_string(),
            ))
        } else if crate::services::ssh_common::sshpass_available() {
            let mut cmd = crate::paths::command_no_window("sshpass");
            cmd.arg("-e"); // read the password from the SSHPASS env var
            cmd.env("SSHPASS", secret);
            cmd.arg("ssh");
            cmd.args(base);
            cmd.args(remote);
            capture_raw_within(cmd, "sshpass", limit).map_err(|(e, raw)| (e, raw, false))
        } else {
            Err(build_err(
                "password auth needs OpenSSH 8.4+ or sshpass — update OpenSSH, \
                 install sshpass, or set up SSH keys"
                    .to_string(),
            ))
        }
    }
}

/// Verify the remote host is reachable over SSH (non-interactive). With a
/// non-empty `password`, authenticates by feeding it to ssh (via `SSH_ASKPASS` on
/// Unix, `sshpass` on Windows); otherwise uses key/agent auth. Returns the trimmed
/// ssh stderr as the error on failure.
///
/// Async + `spawn_blocking`: the ssh probe spawns a subprocess that can block for
/// up to `ConnectTimeout=10s` (BatchMode key/agent auth against an unreachable or
/// not-yet-tunnelled host, or while a password login's master comes up). As a
/// *synchronous* Tauri command this ran on the main/UI thread and froze the whole
/// window — most visibly during reconnect, where `pollSshReady` polls it every
/// few seconds against a still-authenticating master. Running it on a blocking
/// worker keeps the UI responsive (e.g. the SSH-login button stays clickable while
/// the OpenVPN tunnel is coming up).
///
/// `remember` is the "Save password" checkbox, and **only** the checkbox:
/// `Some(true)` persists the working password in the OS keychain (keyed by the host
/// target, written only *after* auth succeeds) for no-prompt reconnects,
/// `Some(false)` — an explicit untick — clears any previously-saved one, and `None`
/// leaves the keychain untouched. That last case is not a nicety: a caller with no
/// checkbox behind it (a readiness poll riding the ControlMaster, a silent
/// reconnect) must not delete the credential it just authenticated with — which is
/// exactly what folding `None` into "unticked" used to do.
///
/// A `None`/empty `password` first falls back to any saved credential (silent
/// reconnect) before dropping to key/agent auth.
///
/// The outcome is [`SshConnectOutcome`], not `()`, because the keychain half can
/// fail on its own: a locked keyring refuses the write, and reporting only "the
/// connect worked" left the user with a ticked Save box, no saved password, and a
/// blank prompt at the next launch as the sole evidence.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_connect(
    user: Option<String>,
    host: String,
    port: Option<u16>,
    password: Option<String>,
    remember: Option<bool>,
    background: Option<bool>,
) -> Result<SshConnectOutcome, String> {
    app_core::rt::try_blocking("ssh probe", move || {
        use crate::services::remote_credentials as creds;
        // Both shapes at once, because this command is both. A **typed password**
        // is a person at a login form, so it is unconditionally their connect to
        // make. Credential-less, it is ambiguous: the same call is the readiness
        // poll that waits for a terminal login's ControlMaster (a gesture, so the
        // add-a-machine and reconnect flows pass `background: false`) and the
        // silent reconnect behind auto-connect (which passes nothing). The guard
        // must outlive `run_ssh_auth`, which is where the argv is built.
        let typed = password.as_deref().is_some_and(|p| !p.is_empty());
        let _dial = typed
            .then(|| crate::services::ssh_common::user_dial(&user, &host, port))
            .or_else(|| crate::services::ssh_common::declared_dial(background, &user, &host, port));
        let account = creds::ssh_account(&user, &host, port);
        // A typed password wins; otherwise fall back to a saved one so an
        // activation-time reconnect authenticates without a prompt.
        let effective = password
            .filter(|p| !p.is_empty())
            .or_else(|| creds::get(&account));
        let (_, by_secret) =
            run_ssh_auth_by(&user, &host, port, effective.as_deref(), &["true"], false, Some(CONNECT_LIMIT))
                .map_err(|(explained, _)| explained)?;
        // The host took a key and never judged the password, so there is nothing
        // proven to save. An untick still clears.
        if remember == Some(true) && effective.is_some() && !by_secret {
            return Ok(SshConnectOutcome {
                saved: false,
                save_error: Some(
                    "this host signed you in with your SSH key and does not accept \
                     passwords, so the password was not saved"
                        .to_string(),
                ),
            });
        }
        let outcome = creds::remember_secret(&account, remember, effective.as_deref());
        Ok(SshConnectOutcome {
            saved: outcome.saved,
            save_error: outcome.error,
        })
    })
    .await
}

/// What [`ssh_connect`] did *besides* connecting: whether the "Save password"
/// checkbox was honoured, and — when it was not — the reason, verbatim from the
/// keychain layer ("the OS keyring is locked, so nothing was saved…").
///
/// A failed keychain write never fails the connect: authentication already
/// succeeded, and refusing the session over a storage problem helps nobody. But
/// it must not be silent either, which is what discarding it amounted to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SshConnectOutcome {
    /// A password is now saved for this target as a result of this connect.
    pub saved: bool,
    /// Why it is not, when the user asked for it (or asked to remove one and the
    /// keyring could not be read). `None` on success and when nothing was asked.
    pub save_error: Option<String>,
}

/// Both halves of "is a password saved for this host?" in one answer: whether one
/// reads back, and whether the store could be read at all.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SavedPasswordState {
    pub saved: bool,
    pub keyring: crate::services::remote_credentials::KeyringState,
}

/// The saved-password state of a host target — [`remote_has_saved_password`] plus
/// the fact that makes its answer readable.
///
/// A locked collection answers every lookup with "nothing saved", so `saved:
/// false` alone is ambiguous in exactly the case the user cares about: they *did*
/// tick Save, the password *is* on the ring, and the UI reports it gone. Both
/// facts come from **one** `spawn_blocking` hop because they are one question —
/// asking them separately costs two unbounded keychain trips per host, on a path
/// auto-connect already takes once per host per launch.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_saved_password_state(
    user: Option<String>,
    host: String,
    port: Option<u16>,
) -> SavedPasswordState {
    app_core::rt::spawn_blocking(move || {
        use crate::services::remote_credentials as creds;
        // Lock state first: it refreshes the cache `has()`'s gate then reads, so
        // the two facts describe the same moment rather than straddling a probe.
        let keyring = creds::keyring_state();
        let saved = creds::has(&creds::ssh_account(&user, &host, port));
        SavedPasswordState { saved, keyring }
    })
    .await
    .unwrap_or(SavedPasswordState {
        saved: false,
        // A panicked lookup told us nothing about the store, and "unavailable" is
        // the state with no action behind it — the honest answer to "we don't
        // know", and the one that routes the caller to a prompt.
        keyring: crate::services::remote_credentials::KeyringState::Unavailable,
    })
}

/// Whether a saved SSH password exists for this host target, so the UI can
/// pre-check the "Save password" box and show "saved" without ever receiving the
/// secret itself.
///
/// `async` + `spawn_blocking` is load-bearing, not stylistic. A **synchronous**
/// Tauri command runs on the **main thread**, and the keychain behind this is the
/// platform secret store — on Linux a D-Bus round-trip to the Secret Service,
/// which is unbounded: it is slow while the daemon starts, and it blocks
/// *indefinitely* while the keyring is locked, because the unlock prompt has to be
/// answered first. Answering it needs the compositor, and Tabtivity's window is
/// frozen mid-frame at that point. Auto-connect is what makes this a launch
/// problem rather than a rare one: it asks this question once per host, for the
/// primary and every opted-in worker, on every launch and every activation — so a
/// multi-host remote project serialised several unbounded main-thread D-Bus calls
/// into startup. Off the main thread it is just a slow promise.
///
/// Now a thin wrapper over [`remote_saved_password_state`], which answers the same
/// question *and* says whether the store was readable. Kept because callers still
/// ask it this way; a `false` here remains the safe direction (the caller prompts,
/// never a silent connect on a credential we cannot read).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_has_saved_password(
    user: Option<String>,
    host: String,
    port: Option<u16>,
) -> bool {
    remote_saved_password_state(user, host, port).await.saved
}

/// Outcome of a silent reachability probe (`ssh_probe`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SshProbe {
    /// The host answered and authentication succeeded.
    pub ok: bool,
    /// The failure was the *network* not reaching the host — not a rejected
    /// credential. Only this warrants bringing an OpenVPN tunnel up and retrying.
    pub unreachable: bool,
    /// Trimmed ssh stderr (empty when `ok`).
    pub error: String,
}

/// Whether an ssh failure means "the host was not reachable from this network"
/// rather than "the host said no". Auto-connect escalates to the project's VPN
/// tunnel *only* on the former: a wrong or expired credential must never cause a
/// tunnel to be brought up, and no tunnel would fix it anyway.
///
/// A connection the network or the server dropped before authentication (reset,
/// closed during the key exchange — sshd's `MaxStartups` does that to a burst of
/// connects — or a network that is down outright after a wake) is unreachable too:
/// no credential was judged, so a re-try replays nothing. Any text that got as far
/// as authentication is a "no", whatever else it says.
///
/// `err` is ssh's **raw** stderr from a run with `-o LogLevel=ERROR` ([`quiet_ssh`]),
/// and only a line that *starts* with one of ssh's own prefixes counts: the host
/// being dialled chooses the text of its pre-auth banner and of what it says on
/// disconnect, and a substring match anywhere let it write itself an "unreachable"
/// (which raises the project's VPN tunnel once) or a "rejected" verdict. The
/// markers are OpenSSH's own words, which `explain_ssh_error` rewrites (see
/// [`probe_verdict`]). A failed run that exited 255 (ssh's status for every connection
/// or authentication failure; [`SSH_EXIT_255`] carries it) and has no line starting with
/// a client prefix is unreachable as well, whether it printed nothing or only a server's
/// text (a reset or close mid-handshake prints nothing at ERROR): a rejection marker on
/// a non-client line still wins. A run that never got to exit 255 (ssh not run at all,
/// any other status) has no marker and is not unreachable on silence.
fn ssh_unreachable(err: &str) -> bool {
    const CLIENT_PREFIXES: [&str; 7] = [
        "ssh: connect to host ",
        // TCP is up but the host never speaks (a half-open tunnel, a filtering firewall):
        // ssh prints this at ERROR, so it survives `LogLevel=ERROR` where the INFO notes do not.
        "Connection timed out during banner exchange",
        "ssh: Could not resolve hostname",
        "kex_exchange_identification:",
        "ssh_exchange_identification:",
        "Connection closed by ",
        "Connection reset by ",
    ];
    // ssh's complaints about this machine's own configuration also exit 255; no network
    // or tunnel changes them, so they are not "unreachable" however quiet the rest is.
    const LOCAL_CONFIG: [&str; 3] = ["Bad owner or permissions on ", "Bad configuration option", "Unsupported option"];
    const REJECTED: [&str; 3] = ["permission denied", "authentication", "host key"];
    let client = |line: &str| CLIENT_PREFIXES.iter().any(|prefix| line.starts_with(prefix));
    let mut lines = err.lines().filter(|line| *line != SSH_EXIT_255);
    let exit_255 = err.lines().any(|line| line == SSH_EXIT_255);
    // A client line names the host dialled, which may spell anything ("authentication.example"):
    // only the other lines can say "no".
    let rejected = lines.clone().filter(|line| !client(line)).any(|line| {
        let line = line.to_ascii_lowercase();
        REJECTED.iter().any(|m| line.contains(m))
    });
    if rejected {
        return false;
    }
    // A client line says so. So does a 255 exit with no rejection marker on any line, whether
    // it printed nothing (a reset or close mid-handshake, sshd's `MaxStartups` drop) or only
    // a server's text: what a host writes never decides the verdict, and no credential was
    // judged, so a re-try replays nothing.
    lines.clone().any(client)
        || (exit_255 && !lines.any(|line| LOCAL_CONFIG.iter().any(|p| line.starts_with(p))))
}

/// The probe's answer from one authenticated run: the explained message is what
/// the user reads, the raw stderr is what gets classified.
///
/// The two must not swap. Classifying the explained text made every real network
/// failure (timed out, no route, no DNS) read as "the host said no", so a dropped
/// host was never re-tried and only a tunnel coming up could recover it.
fn probe_verdict(result: Result<String, (String, String)>) -> SshProbe {
    match result {
        Ok(_) => SshProbe {
            ok: true,
            unreachable: false,
            error: String::new(),
        },
        Err((explained, raw)) => SshProbe {
            ok: false,
            unreachable: ssh_unreachable(&raw),
            error: explained,
        },
    }
}

/// Silently probe whether this host is reachable *and* authenticates right now,
/// classifying a failure as unreachable-vs-rejected. Backs the auto-connect path
/// (`autoConnectRemote`), which uses the verdict to decide whether the project's
/// OpenVPN tunnel is needed on the current network.
///
/// Deliberately **not** `ssh_connect`: that command rewrites the keychain entry on
/// every success (clearing it whenever `remember` is falsy), so probing through it
/// would delete the very saved password auto-connect depends on. This one is
/// read-only — it reuses the saved credential but never writes one.
///
/// Read-only of the *keychain*, that is: it is a full authenticated login at the
/// host, which is precisely how a tagged cluster kept being dialled unattended.
/// So it takes `background` (`ssh_common`'s second shape) — the armed
/// auto-connect and the machines-menu reachability sweep are its background
/// callers, a Connect dialog's pre-flight its gesture one — and only an explicit
/// `Some(false)` counts as a person waiting.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_probe(
    user: Option<String>,
    host: String,
    port: Option<u16>,
    background: Option<bool>,
) -> SshProbe {
    app_core::rt::spawn_blocking(move || {
        use crate::services::remote_credentials as creds;
        let _dial = crate::services::ssh_common::declared_dial(background, &user, &host, port);
        let saved = creds::get(&creds::ssh_account(&user, &host, port));
        probe_verdict(run_ssh_auth_raw(&user, &host, port, saved.as_deref(), &["true"], true, Some(PROBE_LIMIT)))
    })
    .await
    .unwrap_or_else(|e| SshProbe {
        ok: false,
        unreachable: false,
        error: format!("ssh probe task failed: {e}"),
    })
}

/// Forget any saved SSH password for this host target (explicit "clear" action).
/// Off the main thread for the same reason as `remote_has_saved_password`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_forget_password(
    user: Option<String>,
    host: String,
    port: Option<u16>,
) -> Result<(), String> {
    app_core::rt::try_blocking("forget password", move || {
        let account = crate::services::remote_credentials::ssh_account(&user, &host, port);
        crate::services::remote_credentials::set(&account, None)
    })
    .await
}

/// Kill every tmux session on a remote host — the "end all my running jobs" half
/// of an **active** disconnect. Rides a live multiplexing master if one exists (a
/// project/HPC host with a pooled connection), otherwise authenticates ad-hoc
/// with the saved credential (a global machine, which pools nothing) — the same
/// `run_ssh_auth` branching `global_machine_monitor_snapshot` uses.
///
/// EXPLICIT-ACTION ONLY. Persistent tmux sessions are meant to outlive a tab
/// close, an app quit and a relaunch (the whole point of #85); this is the one
/// deliberate path that ends them, and it must never fire on deactivation or
/// restart. `tmux kill-server` reporting "no server running" is success (there
/// was nothing to kill), so the whole command is best-effort past reachability.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_kill_all_jobs(
    user: Option<String>,
    host: String,
    port: Option<u16>,
) -> Result<(), String> {
    app_core::rt::try_blocking("kill-jobs", move || {
        use crate::services::remote_credentials as creds;
        // Explicit-action-only, so it is user-initiated by definition — this is
        // the one path allowed to reach a tagged HPC host to end work on it.
        let _dial = crate::services::ssh_common::user_dial(&user, &host, port);
        let password = creds::get(&creds::ssh_account(&user, &host, port));
        run_ssh_auth(
            &user,
            &host,
            port,
            password.as_deref(),
            &[crate::services::ssh_exec::tmux_kill_server_script()],
        )
        .map(|_| ())
    })
    .await
}

/// Close the shared multiplexing master for a host (`ssh -O exit`) so an active
/// disconnect really severs the SSH connection, not just the lamp. Best-effort:
/// a host with no live master — a pure global machine never opens one
/// (`ControlMaster=no`, see `ssh_common::control_reuse_opts`) — yields a harmless
/// no-op. A **project** host tears its pool down through `remote_disconnect`
/// instead (which also stops its lockstep/auto-sync); this is for the project-
/// free **global machines**, which pool nothing of their own.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_close_master(
    user: Option<String>,
    host: String,
    port: Option<u16>,
) -> Result<(), String> {
    app_core::rt::try_blocking("close-master", move || {
        close_control_master(&user, &host, port);
        Ok(())
    })
    .await
}

/// Ask a live ControlMaster for this host to exit, over the shared `cm-%C`
/// socket. Unix-only — Windows OpenSSH has no control socket (see `ssh_pty_args`).
#[cfg(not(target_os = "windows"))]
fn close_control_master(user: &Option<String>, host: &str, port: Option<u16>) {
    let Ok(target) = crate::services::ssh_common::ssh_target(user, host) else {
        return;
    };
    let control_path = crate::services::ssh_exec::control_dir().join("cm-%C");
    let mut cmd = crate::paths::command_no_window("ssh");
    cmd.arg("-o")
        .arg(format!("ControlPath={}", control_path.to_string_lossy()));
    if let Some(port) = port {
        cmd.arg("-p").arg(port.to_string());
    }
    cmd.arg("-O").arg("exit").arg(&target);
    let _ = cmd.output();
}

#[cfg(target_os = "windows")]
fn close_control_master(_user: &Option<String>, _host: &str, _port: Option<u16>) {}

/// Return the remote default (home) directory as the browser's start location.
/// Resolved over SFTP (REALPATH of `.`), so no remote shell runs.
///
/// Unconditionally user-initiated (`ssh_common`'s first shape): the remote folder
/// browser has no caller but a dialog somebody is typing into — the new/import
/// project flow, extend-to-remote, the add-worker form, the HPC pipeline wizard.
/// Leaving it background made a tagged machine impossible to *add*, which turns
/// the tag from a protection into a trap: the point is that Tabtivity never reaches
/// a cluster on its own, not that the user cannot.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_default_dir(
    user: Option<String>,
    host: String,
    port: Option<u16>,
    password: Option<String>,
) -> Result<String, String> {
    let _dial = crate::services::ssh_common::user_dial(&user, &host, port);
    sftp::default_dir(&user, &host, port, password.as_deref()).await
}

/// List one remote directory over SFTP. Empty `path` lists the remote home
/// directory. Because SFTP is a binary protocol, a directory name containing
/// `;`/`$()`/spaces is just a listing entry — it is never re-interpreted by a
/// remote shell (the injection surface the old `ssh ls` path had to guard).
/// User-initiated for the same reason as [`ssh_default_dir`] — one browser, one
/// rule.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_list_dir(
    user: Option<String>,
    host: String,
    port: Option<u16>,
    password: Option<String>,
    path: String,
) -> Result<Vec<RemoteEntry>, String> {
    let _dial = crate::services::ssh_common::user_dial(&user, &host, port);
    let entries = sftp::list_dir(&user, &host, port, password.as_deref(), &path).await?;
    Ok(entries
        .into_iter()
        .map(|e| RemoteEntry {
            name: e.name,
            is_dir: e.is_dir,
        })
        .collect())
}

/// Create a remote directory (mkdir -p) over SFTP. Like `ssh_list_dir`, `path`
/// is a binary SFTP field, never re-interpreted by a remote shell — so a folder
/// name with shell metacharacters is created verbatim, not executed. Used by the
/// new/import dialog's remote browser to add a target folder while browsing.
/// User-initiated for the same reason as [`ssh_default_dir`]; creating a folder
/// is a gesture by construction — nothing polls a mkdir.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ssh_mkdir(
    user: Option<String>,
    host: String,
    port: Option<u16>,
    password: Option<String>,
    path: String,
) -> Result<(), String> {
    let _dial = crate::services::ssh_common::user_dial(&user, &host, port);
    sftp::mkdir(&user, &host, port, password.as_deref(), &path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A recents/defaults store that does not parse is left as it is and the
    /// write fails, rather than being replaced by a one-entry store.
    #[test]
    fn recents_and_defaults_never_replace_a_store_they_cannot_read() {
        let dir = tempfile::tempdir().unwrap();
        let corrupt = "{\"a\":";
        for name in ["ssh_addresses.json", "remote_paths.json", "remote_host_defaults.json"] {
            std::fs::write(dir.path().join(name), corrupt).unwrap();
        }
        let file = |name: &str| dir.path().join(name);
        assert!(remember_address_in(&file("ssh_addresses.json"), "me@a.example").is_err());
        assert!(remember_path_in(&file("remote_paths.json"), "a.example".into(), "/srv").is_err());
        assert!(set_default_path_in(&file("remote_host_defaults.json"), "a.example".into(), "/srv").is_err());
        for name in ["ssh_addresses.json", "remote_paths.json", "remote_host_defaults.json"] {
            assert_eq!(std::fs::read_to_string(file(name)).unwrap(), corrupt, "{name}");
        }

        let fresh = dir.path().join("fresh");
        remember_address_in(&fresh.join("ssh_addresses.json"), "me@a.example").unwrap();
        remember_address_in(&fresh.join("ssh_addresses.json"), "you@b.example").unwrap();
        let recents: Vec<String> = crate::storage::read_json(&fresh.join("ssh_addresses.json")).unwrap();
        assert_eq!(recents, vec!["you@b.example", "me@a.example"]);
        remember_path_in(&fresh.join("remote_paths.json"), "a.example".into(), "/srv").unwrap();
        let paths: std::collections::HashMap<String, Vec<String>> =
            crate::storage::read_json(&fresh.join("remote_paths.json")).unwrap();
        assert_eq!(paths["a.example"], vec!["/srv"]);
        let defaults = fresh.join("remote_host_defaults.json");
        set_default_path_in(&defaults, "a.example".into(), "/srv").unwrap();
        set_default_path_in(&defaults, "b.example".into(), "/home").unwrap();
        set_default_path_in(&defaults, "a.example".into(), "").unwrap();
        let map: std::collections::HashMap<String, String> = crate::storage::read_json(&defaults).unwrap();
        assert_eq!(map.len(), 1);
        assert_eq!(map["b.example"], "/home");
    }

    #[test]
    fn only_a_plain_web_url_is_handed_to_the_os() {
        for ok in ["https://example.com/a?b=c#d", "http://127.0.0.1:3000/", "HTTPS://Example.com/", "HtTp://[::1]:80/x"] {
            assert!(web_url_to_open(ok).is_ok(), "{ok}");
        }
        assert_eq!(web_url_to_open("HTTPS://Example.com/x").unwrap().as_str(), "https://example.com/x");
        for bad in [
            "",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ms-msdt:/id",
            "mailto:a@b.c",
            "https:",
            "https://",
            "https://user@example.com/",
            "https://user:pw@example.com/",
            "https://:pw@example.com/",
            "https://example.com/\n",
            "https://exa\tmple.com/",
            "https://example.com/\r\nx",
            "https://example.com/\u{7f}",
            "https://example.com/\0",
            " https://example.com/",
            "https://example.com/ ",
            "\u{1b}https://example.com/",
            "notaurl",
            "//example.com/",
            "https //example.com",
        ] {
            assert!(web_url_to_open(bad).is_err(), "{bad:?}");
        }
    }

    /// The keychain-touching commands must stay `async`. A **synchronous**
    /// `#[tauri::command]` runs on the **main thread**, and the platform secret
    /// store behind these is an unbounded D-Bus round-trip that blocks outright
    /// while the keyring is locked — freezing the window against an unlock prompt
    /// the user then cannot reach. Auto-connect asks `remote_has_saved_password`
    /// once per host on every launch and activation, so on the main thread a
    /// multi-host remote project serialises several of those into startup.
    ///
    /// This is a COMPILE-TIME guard: making one of them `fn` again stops it being
    /// a `Future` and fails the build here. The futures are constructed and
    /// dropped, never awaited, so no keychain is touched by running this test.
    #[test]
    fn credential_commands_are_async_so_they_never_block_the_main_thread() {
        fn assert_future<F: std::future::Future>(_f: F) {}
        assert_future(remote_has_saved_password(None, "host".into(), None));
        assert_future(remote_forget_password(None, "host".into(), None));
        assert_future(crate::commands::openvpn::vpn_has_saved_password(
            String::new(),
        ));
        assert_future(crate::commands::openvpn::vpn_can_connect_silently(
            String::new(),
            None,
        ));
        assert_future(crate::commands::openvpn::vpn_forget_password(String::new()));
        assert_future(crate::commands::openvpn::openvpn_remove_config(
            String::new(),
        ));
    }

    // NOTE: the old `ls`-text browse path (`parse_ls_output`) and its
    // `shell_quote` remote-path injection defense were removed when browsing
    // moved to native SFTP (TODO #80). The dirs-first/ci sort + dot-filter and
    // the injection-is-inert property now live in `services::sftp` tests
    // (`finalize_entries`, `finalize_injection_named_dir_is_one_inert_entry`),
    // since SFTP paths are protocol fields and never reach a remote shell.

    // ── ssh_base_args / validation ─────────────────────────────────────────

    #[test]
    fn base_args_renders_user_at_host_as_single_item() {
        let args = ssh_base_args(&Some("alice".to_string()), "host.example", None).unwrap();
        assert_eq!(args.last().unwrap(), "alice@host.example");
        // BatchMode + ConnectTimeout present.
        assert!(args.iter().any(|a| a == "BatchMode=yes"));
        assert!(args.iter().any(|a| a == "ConnectTimeout=10"));
    }

    // ── ssh_unreachable (auto-connect's VPN-escalation gate) ───────────────

    #[test]
    fn unreachable_recognizes_network_failures() {
        for err in [
            "ssh: connect to host build.example port 22: Connection timed out",
            "ssh: connect to host build.example port 22: No route to host",
            "ssh: connect to host build.example port 22: Network is unreachable",
            "ssh: connect to host build.example port 22: Connection refused",
            "ssh: Could not resolve hostname build.example: Name or service not known",
            "ssh: connect to host build.example port 22: Network is down",
            "kex_exchange_identification: read: Connection reset by peer",
            "kex_exchange_identification: Connection closed by remote host",
            "Connection closed by 192.0.2.10 port 22",
        ] {
            assert!(ssh_unreachable(err), "should be unreachable: {err}");
        }
    }

    /// A rejected credential must never escalate to bringing the VPN up: no tunnel
    /// fixes a wrong password, and the tunnel is not wanted on this network.
    #[test]
    fn unreachable_does_not_claim_auth_failures() {
        for err in [
            "alice@build.example: Permission denied (publickey,password).",
            "Received disconnect from 10.0.0.2 port 22:2: Too many authentication failures",
            "Host key verification failed.",
            "Received disconnect from 192.0.2.10 port 22:2: Too many authentication failures\nConnection closed by 192.0.2.10 port 22",
            "alice@build.example: Permission denied (publickey).\nConnection closed by 192.0.2.10 port 22",
        ] {
            assert!(!ssh_unreachable(err), "should not be unreachable: {err}");
        }
    }

    /// The host being dialled writes its own pre-auth banner and disconnect notes, so
    /// the verdict reads ssh's own lines and nothing a line merely contains (gap 85).
    #[test]
    fn a_server_banner_cannot_write_the_verdict() {
        for err in [
            "*** Maintenance window: Connection closed by 192.0.2.10 port 22 ***",
            "Welcome to build.example\n  Connection closed by 192.0.2.10 port 22",
            "Notice: ssh: connect to host build.example port 22: Connection timed out",
            "Banner: kex_exchange_identification: Connection closed by remote host",
            "",
        ] {
            assert!(!ssh_unreachable(err), "a banner must not read as unreachable: {err:?}");
        }
        // The other direction: a line ssh printed is found among others, and a host *named*
        // like a rejection is still unreachable.
        assert!(ssh_unreachable("Welcome to build.example\nssh: connect to host build.example port 22: No route to host"));
        assert!(ssh_unreachable("ssh: connect to host authentication.example port 22: Connection timed out"));
        assert!(ssh_unreachable("ssh: Could not resolve hostname host-key.example: Name or service not known\r\n"));
        // Printed by ssh at ERROR (`ConnectTimeout` covers the banner exchange too): a host
        // that accepts the connection and then says nothing is not "rejected".
        assert!(ssh_unreachable("Connection timed out during banner exchange"));
        assert!(!ssh_unreachable("Welcome\n  Connection timed out during banner exchange"));
    }

    /// A connection that dies before authentication prints nothing at `LogLevel=ERROR` and
    /// ssh exits 255: that reads as unreachable (user decision 2026-11-06), through the same
    /// two steps the probe takes (`capture_raw_within` marks the 255, `probe_verdict` classifies).
    #[cfg(unix)]
    fn run_probe(script: &str) -> SshProbe {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", script]);
        probe_verdict(capture_raw_within(cmd, "ssh", None))
    }

    #[cfg(unix)]
    #[test]
    fn empty_stderr_with_exit_255_is_unreachable() {
        let probe = run_probe("exit 255");
        assert!(!probe.ok && probe.unreachable);
    }

    #[cfg(unix)]
    #[test]
    fn banner_only_stderr_with_exit_255_is_unreachable() {
        let probe = run_probe("echo 'Welcome to build.example' >&2; exit 255");
        assert!(!probe.ok && probe.unreachable);
        assert_eq!(probe.error, "Welcome to build.example", "the shown text carries no marker");
    }

    #[cfg(unix)]
    #[test]
    fn a_client_rejection_with_exit_255_stays_rejected() {
        let probe = run_probe("echo 'alice@build.example: Permission denied (publickey,password).' >&2; exit 255");
        assert!(!probe.ok && !probe.unreachable, "permission denied");
        assert!(!run_probe("echo 'Host key verification failed.' >&2; exit 255").unreachable);
        assert!(!run_probe("echo 'Welcome' >&2; echo 'Too many authentication failures' >&2; exit 255").unreachable);
    }

    #[cfg(unix)]
    #[test]
    fn silence_alone_is_not_unreachable_without_a_255_exit() {
        // Not a connection failure (another status), and ssh never having run, say nothing.
        assert!(!run_probe("exit 1").unreachable);
        assert!(!run_probe("echo 'Welcome' >&2; exit 1").unreachable);
        // Output cannot spell the exit marker itself.
        assert!(!run_probe("printf '\\036ssh-exit-255\\n' >&2; exit 1").unreachable);
        assert!(!probe_verdict(Err(("failed to run ssh".to_string(), String::new()))).unreachable);
        // This machine's own ssh config being unusable is not the network.
        assert!(!run_probe("echo 'Bad owner or permissions on /etc/ssh/ssh_config.d/x.conf' >&2; exit 255").unreachable);
    }

    /// A run that outlives its bound (a dead ControlMaster, a stalled name
    /// lookup) is cut off and reads as unreachable: no credential was judged,
    /// and the Machines menu must not wait ~45 s on one host.
    #[cfg(unix)]
    #[test]
    fn a_run_past_its_limit_is_cut_off_as_unreachable() {
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg("sleep 30");
        let started = std::time::Instant::now();
        let probe = probe_verdict(capture_raw_within(cmd, "ssh", Some(std::time::Duration::from_millis(200))));
        assert!(started.elapsed() < std::time::Duration::from_secs(10), "{:?}", started.elapsed());
        assert!(!probe.ok && probe.unreachable, "{probe:?}");
        assert!(probe.error.contains("no answer"), "{}", probe.error);
    }

    #[test]
    fn the_exit_marker_decides_only_with_no_rejection_on_a_non_client_line() {
        let marked = |text: &str| format!("{text}\n{SSH_EXIT_255}");
        assert!(ssh_unreachable(SSH_EXIT_255));
        assert!(ssh_unreachable(&marked("*** Maintenance: Connection closed by 192.0.2.10 port 22 ***")));
        assert!(!ssh_unreachable(&marked("Permission denied (publickey).")));
        assert!(!ssh_unreachable(&marked("Welcome\nToo many authentication failures")));
        assert!(ssh_unreachable(&marked("ssh: connect to host authentication.example port 22: Connection timed out")));
        // No marker, no say: the same texts without a 255 exit stay as they were.
        assert!(!ssh_unreachable(""));
        assert!(!ssh_unreachable("*** Maintenance: Connection closed by 192.0.2.10 port 22 ***"));
    }

    /// The probe asks ssh for `LogLevel=ERROR` (which keeps the banner and the INFO notes
    /// off stderr); other logins do not, and it goes before the target.
    #[test]
    fn the_probe_runs_ssh_quiet_before_the_target() {
        let base = ssh_base_args(&Some("alice".to_string()), "host.example", Some(2222)).unwrap();
        assert_eq!(quiet_ssh(base.clone(), false), base);
        let quiet = quiet_ssh(base.clone(), true);
        assert_eq!(quiet.last(), base.last(), "the target stays last");
        let at = quiet.iter().position(|a| a == "LogLevel=ERROR").expect("LogLevel=ERROR");
        assert_eq!(quiet[at - 1], "-o");
        assert_eq!(quiet.len(), base.len() + 2);
        assert_eq!(at + 2, quiet.len(), "-o LogLevel=ERROR sits right before the target");
    }

    /// The failures a dropped network really produces, through the same two steps
    /// `ssh_probe` takes: `capture_raw_within` explains them, `probe_verdict` classifies.
    #[cfg(unix)]
    #[test]
    fn probe_classifies_a_network_failure_from_what_ssh_said() {
        for stderr in [
            "ssh: connect to host build.example port 22: Connection timed out",
            "ssh: connect to host build.example port 22: No route to host",
            "ssh: connect to host build.example port 22: Network is unreachable",
            "ssh: Could not resolve hostname build.example: Name or service not known",
            "ssh: Could not resolve hostname build.example: Temporary failure in name resolution",
        ] {
            let mut cmd = Command::new("sh");
            cmd.args(["-c", "printf '%s\n' \"$1\" >&2; exit 255", "sh", stderr]);
            let probe = probe_verdict(capture_raw_within(cmd, "ssh", None));
            assert!(!probe.ok, "{stderr}");
            assert!(probe.unreachable, "should be unreachable: {stderr}");
            // The user still reads the explanation, not OpenSSH's line.
            assert_ne!(probe.error, stderr);
        }
    }

    /// The explained wording is free to change: nothing reads it to decide.
    #[test]
    fn probe_keeps_a_rejection_a_rejection() {
        let raw = "alice@build.example: Permission denied (publickey,password).";
        let probe = probe_verdict(Err(("explained".to_string(), raw.to_string())));
        assert!(!probe.ok && !probe.unreachable);
        assert_eq!(probe.error, "explained");
        // A failure ssh never ran for has no stderr to call a network failure.
        let probe = probe_verdict(Err(("failed to run ssh".to_string(), String::new())));
        assert!(!probe.unreachable);
    }

    #[test]
    fn base_args_no_user_uses_bare_host() {
        let args = ssh_base_args(&None, "host.example", None).unwrap();
        assert_eq!(args.last().unwrap(), "host.example");
    }

    #[test]
    fn base_args_includes_port_flag() {
        let args = ssh_base_args(&None, "host.example", Some(2222)).unwrap();
        let pos = args.iter().position(|a| a == "-p").expect("-p present");
        assert_eq!(args[pos + 1], "2222");
    }

    #[test]
    fn base_args_rejects_leading_dash_host() {
        assert!(ssh_base_args(&None, "-oProxyCommand=evil", None).is_err());
    }

    #[test]
    fn base_args_rejects_leading_dash_user() {
        assert!(ssh_base_args(&Some("-evil".to_string()), "host", None).is_err());
    }

    #[test]
    fn base_args_rejects_control_chars() {
        assert!(ssh_base_args(&None, "host\nevil", None).is_err());
        assert!(ssh_base_args(&None, "host\0evil", None).is_err());
        assert!(ssh_base_args(&Some("us\ter".to_string()), "host", None).is_err());
    }

    #[test]
    fn base_args_rejects_empty_host() {
        assert!(ssh_base_args(&None, "   ", None).is_err());
    }

    #[test]
    fn base_args_rejects_empty_user_when_provided() {
        assert!(ssh_base_args(&Some("  ".to_string()), "host", None).is_err());
    }

    #[test]
    fn validate_arg_rejects_dash_and_control_allows_normal_path() {
        assert!(crate::services::ssh_common::validate_arg("path", "/home/user/projects").is_ok());
        assert!(crate::services::ssh_common::validate_arg("path", "-rf").is_err());
        assert!(crate::services::ssh_common::validate_arg("path", "a\nb").is_err());
    }

    // ── ssh_password_base_args ─────────────────────────────────────────────

    #[test]
    fn password_args_disable_batchmode_and_pin_password_auth() {
        let args = ssh_password_base_args(&Some("me".to_string()), "host.example", None).unwrap();
        assert_eq!(args.last().unwrap(), "me@host.example");
        assert!(args.iter().any(|a| a == "BatchMode=no"));
        assert!(args
            .iter()
            .any(|a| a == "PreferredAuthentications=password"));
        assert!(args.iter().any(|a| a == "PubkeyAuthentication=no"));
        // Must never enable BatchMode=yes (that would block the password prompt).
        assert!(!args.iter().any(|a| a == "BatchMode=yes"));
    }

    #[test]
    fn password_args_include_port_and_reject_bad_target() {
        let args = ssh_password_base_args(&None, "host", Some(2222)).unwrap();
        let pos = args.iter().position(|a| a == "-p").expect("-p present");
        assert_eq!(args[pos + 1], "2222");
        assert!(ssh_password_base_args(&None, "-evil", None).is_err());
        assert!(ssh_password_base_args(&Some("-evil".to_string()), "host", None).is_err());
    }

    // ── merge_recent_address (recently-used SSH addresses) ─────────────────

    #[test]
    fn merge_recent_prepends_new_address() {
        let out = merge_recent_address(vec!["a@h".to_string(), "b@h".to_string()], "c@h");
        assert_eq!(out, vec!["c@h", "a@h", "b@h"]);
    }

    #[test]
    fn merge_recent_moves_existing_to_front_without_duplicating() {
        let out = merge_recent_address(vec!["a@h".to_string(), "b@h".to_string()], "b@h");
        assert_eq!(out, vec!["b@h", "a@h"]);
    }

    #[test]
    fn merge_recent_dedup_is_case_insensitive() {
        let out = merge_recent_address(vec!["User@Host".to_string()], "user@host");
        assert_eq!(out, vec!["user@host"]);
    }

    #[test]
    fn merge_recent_caps_length_keeping_newest() {
        let existing: Vec<String> = (0..SSH_ADDRESS_CAP).map(|i| format!("h{i}")).collect();
        let out = merge_recent_address(existing, "newest");
        assert_eq!(out.len(), SSH_ADDRESS_CAP);
        assert_eq!(out[0], "newest");
        // The oldest entry ("h19") is dropped to make room.
        assert!(!out
            .iter()
            .any(|a| a == &format!("h{}", SSH_ADDRESS_CAP - 1)));
    }

    // ── merge_recent_path (recently-used remote paths, per host) ───────────

    #[test]
    fn merge_recent_path_prepends_new_path() {
        let out = merge_recent_path(vec!["/a".to_string(), "/b".to_string()], "/c");
        assert_eq!(out, vec!["/c", "/a", "/b"]);
    }

    #[test]
    fn merge_recent_path_moves_existing_to_front_without_duplicating() {
        let out = merge_recent_path(vec!["/a".to_string(), "/b".to_string()], "/b");
        assert_eq!(out, vec!["/b", "/a"]);
    }

    #[test]
    fn merge_recent_path_dedup_is_case_sensitive() {
        // Unlike hostnames, remote filesystem paths are case-sensitive — "/Foo"
        // and "/foo" are different directories on Linux, so both must survive.
        let out = merge_recent_path(vec!["/Foo".to_string()], "/foo");
        assert_eq!(out, vec!["/foo", "/Foo"]);
    }

    #[test]
    fn merge_recent_path_caps_length_keeping_newest() {
        let existing: Vec<String> = (0..REMOTE_PATH_CAP).map(|i| format!("/p{i}")).collect();
        let out = merge_recent_path(existing, "/newest");
        assert_eq!(out.len(), REMOTE_PATH_CAP);
        assert_eq!(out[0], "/newest");
        assert!(!out
            .iter()
            .any(|a| a == &format!("/p{}", REMOTE_PATH_CAP - 1)));
    }
}
