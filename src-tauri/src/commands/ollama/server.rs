//! The Ollama server's lifecycle: is one listening, start it, restart it, and
//! record what this run started. The record itself (`OWNED_SERVER`) and its
//! teardown at quit (`shutdown_owned_server`) are in `services::ollama_client`.

use std::net::TcpStream;
use std::time::{Duration, Instant};

use app_core::sync::LockExt;

use super::{
    brew_service, configured_context, configured_keep_alive, configured_kv_cache_type, configured_models_dir,
    desktop_app, host_is_loopback, max_vram_total, ollama_addr, owner_gate, ram_total, record_owned_server,
    split_host_port, OwnedServer, CONTEXT_LENGTH_VAR, DEFAULT_OLLAMA_ADDR, FLASH_ATTENTION_VAR, IGPU_ENABLE_VAR,
    KEEP_ALIVE_VAR, KV_CACHE_TYPE_VAR,
};

/// Whether the local Ollama runs as a systemd service (Linux only).
pub(super) fn ollama_under_systemd() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("systemctl")
            .args(["is-active", "--quiet", "ollama"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

pub(super) fn ollama_listening() -> bool {
    let Ok(addr) = ollama_addr() else {
        // A misconfigured endpoint is not a server that is down: say "not
        // listening" and let the caller's own resolve surface the reason.
        return false;
    };
    // `connect_timeout` needs a resolved `SocketAddr`, so a hostname is resolved
    // here — unlike the loopback judgement, which is about the literal.
    use std::net::ToSocketAddrs;
    addr.to_socket_addrs()
        .map(|mut it| {
            it.any(|sa| TcpStream::connect_timeout(&sa, Duration::from_millis(200)).is_ok())
        })
        .unwrap_or(false)
}

// ── What Tabtivity started, and therefore may stop ───────────────────────────

/// Whether the systemd unit is already active. Asked *before* `systemctl start`
/// so ownership is recorded only when this run genuinely brought the unit up: a
/// unit that was active but not answering at the address we were waiting on (a
/// half-started service, a unit bound elsewhere) is the machine's, not ours.
#[cfg(target_os = "linux")]
fn systemd_ollama_active() -> bool {
    std::process::Command::new("systemctl")
        .args(["is-active", "--quiet", "ollama"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Ensure the Ollama server is running, starting it in the background if not.
/// Prefers the system service (`systemctl start ollama`) so that all models
/// installed by the system user are visible. Falls back to spawning
/// `ollama serve` with `OLLAMA_MODELS` pointing to the system models
/// directory when detected.
/// Waits up to 8 seconds for the server to become reachable.
///
/// Whatever it starts is recorded in [`OWNED_SERVER`] so that exactly that much
/// is torn down again at exit — see [`shutdown_owned_server`].
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ensure_ollama_running() -> Result<(), String> {
    // Waits for the server (and for a polkit prompt, if one is shown).
    app_core::rt::try_blocking("start", || ensure_running(true)).await
}

/// [`ensure_ollama_running`] for a start nobody is sitting at the desktop for
/// (the phone): the systemd step runs `systemctl --no-ask-password start`, so it
/// fails rather than popping a polkit dialog, and the owned `ollama serve`
/// fallback — torn down at exit like any other — takes over. Runs off the async
/// runtime: it can block for 16 s or more.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ensure_ollama_running_unattended() -> Result<(), String> {
    app_core::rt::try_blocking("start", || ensure_running(false)).await
}

/// The `systemctl` arguments that start the Ollama unit. Without
/// `ask_password`, `--no-ask-password` makes a start that needs authorization
/// fail instead of prompting. Pure + tested.
#[cfg(target_os = "linux")]
pub(super) fn systemctl_start_args(ask_password: bool) -> &'static [&'static str] {
    if ask_password {
        &["start", "ollama"]
    } else {
        &["--no-ask-password", "start", "ollama"]
    }
}

/// Held across a whole [`ensure_running`]. Without it two starts that overlap
/// (the autoload store and a local tab at launch, or a phone Start racing a
/// desktop one) both see nothing listening and both spawn `ollama serve`; the
/// loser exits on the taken port, but its pid replaces the winner's in
/// [`OWNED_SERVER`], and the live server then outlives the quit. Serialized,
/// the second caller waits and finds the first one's server listening.
static START_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The core of [`ensure_ollama_running`] / [`ensure_ollama_running_unattended`].
/// `ask_password` only matters to the Linux systemd step.
pub(super) fn ensure_running(ask_password: bool) -> Result<(), String> {
    #[cfg(not(target_os = "linux"))]
    let _ = ask_password;

    // Resolve first, so a misconfigured `ollama_host` reports *that* instead of
    // "started but did not become reachable" eight seconds later.
    let addr = ollama_addr()?;

    let _one_start = START_LOCK
        .lock_ok();

    if ollama_listening() {
        return owner_gate(&addr);
    }

    // A server on another machine is not ours to start, and starting a local one
    // would answer a question nobody asked — the caller would then talk to a
    // second server at an address it was not pointed at.
    if !addr_is_loopback(&addr) {
        return Err(format!(
            "No Ollama server is answering at {addr}. It is on another machine, \
             so {app} cannot start it — start it there.", app = crate::brand::DISPLAY
        ));
    }

    // Try the system service first (Linux only) — it runs as the ollama user and
    // sees all system-wide models (e.g. /usr/share/ollama/.ollama/models). Only
    // for the default address: the unit binds whatever *it* is configured with,
    // so starting it to satisfy a request for port 11500 would report success
    // for a server that is not the one being waited on.
    #[cfg(target_os = "linux")]
    if addr == DEFAULT_OLLAMA_ADDR {
        let was_active = systemd_ollama_active();
        let service_started = std::process::Command::new("systemctl")
            .args(systemctl_start_args(ask_password))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if service_started {
            let deadline = Instant::now() + Duration::from_secs(8);
            if wait_for_ollama(deadline) {
                if !was_active {
                    record_owned_server(OwnedServer::SystemdUnit);
                }
                return owner_gate(&addr);
            }
        }
    }

    // Fall back to spawning a user process, but point it at the system models
    // directory if it exists so models installed via the system service are
    // visible. Resolve `ollama` to an absolute path: on Windows the winget/GUI
    // installer drops `ollama.exe` under %LOCALAPPDATA%\Programs\Ollama, which is
    // detected by `ollama_is_installed` but is not on this process's PATH.
    let ollama_bin = crate::paths::resolve_offpath_binary("ollama")
        .map(std::ffi::OsString::from)
        .unwrap_or_else(|| "ollama".into());
    let mut cmd = crate::paths::command_no_window(&ollama_bin);
    cmd.arg("serve")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    // The user's chosen download location wins over the system dir: they asked
    // for it explicitly, and this is the one server whose `OLLAMA_MODELS` Tabtivity
    // controls. Create it first — Ollama would otherwise fail its first pull
    // against a directory that does not exist. A systemd-managed server never
    // reaches this branch (it is started via the unit above), which is what the
    // Settings panel's "Apply to the service" drop-in is for.
    if let Some(dir) = configured_models_dir() {
        let _ = std::fs::create_dir_all(&dir);
        cmd.env("OLLAMA_MODELS", dir);
    } else if let Some(sys_models) = system_ollama_models_dir() {
        cmd.env("OLLAMA_MODELS", sys_models);
    }

    // Bind where we are about to look. Without this a non-default `ollama_host`
    // spawns a server on 11434, waits 8 s for the configured port, and reports a
    // timeout for a server that came up perfectly.
    if addr != DEFAULT_OLLAMA_ADDR {
        cmd.env("OLLAMA_HOST", &addr);
    }

    // Ollama ≥0.32 drops **integrated** GPUs unless this is set, and answers on
    // the CPU instead — which on a machine whose only GPU is the APU turns every
    // model that ran on the GPU yesterday into a CPU one after an update, with
    // nothing but a `size_vram: 0` to say so. A server *Tabtivity* starts is one we
    // are entitled to configure, so it opts in. An explicit value in the
    // environment is left alone: a user who set `0` meant it (an iGPU that is
    // genuinely slower than the CPU is a real machine, just not this one).
    if std::env::var_os(IGPU_ENABLE_VAR).is_none() {
        cmd.env(IGPU_ENABLE_VAR, "1");
    }

    // The same entitlement, for the context window: the user's choice, else
    // [`spawned_context_length`]. A value set in the environment is left alone.
    // Either way the window is remembered, so a local OpenCode tab can be told
    // it before its model is loaded (`local_drivers::opencode_loaded_models_config`).
    let mut spawned_context = std::env::var(CONTEXT_LENGTH_VAR).ok().and_then(|v| v.trim().parse::<u32>().ok());
    if std::env::var_os(CONTEXT_LENGTH_VAR).is_none() {
        if let Some(n) = configured_context(
            crate::services::ollama_client::configured_context_length(),
            max_vram_total(),
            ram_total(),
        ) {
            cmd.env(CONTEXT_LENGTH_VAR, n.to_string());
            spawned_context = Some(n);
        }
    }

    // And for how long a model stays loaded after its last request.
    if std::env::var_os(KEEP_ALIVE_VAR).is_none() {
        if let Some(value) = configured_keep_alive(crate::services::ollama_client::configured_keep_alive().as_deref()) {
            cmd.env(KEEP_ALIVE_VAR, value);
        }
    }

    // And for how compactly it stores context and the prompts it caches.
    if std::env::var_os(KV_CACHE_TYPE_VAR).is_none() {
        if let Some(value) =
            configured_kv_cache_type(crate::services::ollama_client::configured_kv_cache_type().as_deref())
        {
            cmd.env(KV_CACHE_TYPE_VAR, value);
            if std::env::var_os(FLASH_ATTENTION_VAR).is_none() {
                cmd.env(FLASH_ATTENTION_VAR, "1");
            }
        }
    }

    let pid = crate::paths::spawn_reaped(cmd)
        .map_err(|e| format!("failed to start ollama serve: {e}"))?;
    // Recorded before the wait, not after: a server that came up too slowly for
    // the 8 s deadline is still *ours* and still running, and forgetting it here
    // is precisely how one outlives the app.
    record_owned_server(OwnedServer::Process(pid));
    crate::services::ollama_client::record_spawned_context(spawned_context.filter(|n| *n > 0));

    let deadline = Instant::now() + Duration::from_secs(8);
    if wait_for_ollama(deadline) {
        // Ours may have lost the port to whoever held it first.
        return owner_gate(&addr);
    }

    Err("ollama serve started but did not become reachable within 8 s".to_string())
}

/// Stop the local Ollama server and start it again, whoever started it. The one
/// place a server Tabtivity only *used* is stopped ([`OwnedServer`]): the user
/// pressed Restart and confirmed that it stops everything Ollama is doing.
/// `take_over`: the next server is to be the app's own, not Ollama's desktop
/// app's ([`desktop_app`]).
///
/// Refusal: `ollama_remote` for a server on another machine. The bare code
/// `ollama_still_running` means it outlived the stop.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn restart_ollama_server(take_over: Option<bool>) -> Result<(), String> {
    // Waits for the old server to go and the new one to answer.
    app_core::rt::try_blocking("restart", move || restart_server(take_over == Some(true))).await
}

fn restart_server(take_over: bool) -> Result<(), String> {
    let addr = ollama_addr()?;
    if !addr_is_loopback(&addr) {
        return Err("ollama_remote".to_owned());
    }

    // The unit keeps its own environment, and whatever this run owned of it.
    #[cfg(target_os = "linux")]
    if addr == DEFAULT_OLLAMA_ADDR && ollama_under_systemd() {
        let restarted = std::process::Command::new("systemctl")
            .args(["restart", "ollama"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if restarted && wait_for_ollama(Instant::now() + Duration::from_secs(8)) {
            return owner_gate(&addr);
        }
        return Err("ollama serve restarted but did not become reachable within 8 s".to_string());
    }

    // launchd brings a killed `brew services` server back, so it is restarted.
    if brew_service::restart_running(&addr, DEFAULT_OLLAMA_ADDR) {
        return match wait_for_ollama(Instant::now() + Duration::from_secs(8)) {
            true => owner_gate(&addr),
            false => Err("ollama_still_running".to_owned()),
        };
    }

    desktop_app::stop_and_start(&addr, take_over)
}

/// Whether an already-resolved `host:port` points at this machine. Takes the
/// output of [`resolve_ollama_addr`], so the host half is whatever survived its
/// checks — including a bracketed IPv6 literal.
pub(super) fn addr_is_loopback(addr: &str) -> bool {
    split_host_port(addr).is_some_and(|(host, _)| host_is_loopback(host))
}

/// `"local"` or `"remote"` for an already-resolved address. Pure + tested.
pub(super) fn server_kind(addr: &str) -> &'static str {
    if addr_is_loopback(addr) {
        "local"
    } else {
        "remote"
    }
}

/// Whether the configured Ollama server is on this machine (`"local"`) or
/// another (`"remote"`); a bad `ollama_host` is the `Err`. Lets the phone
/// bridge tell a stopped local server (startable) from one it can do nothing
/// about, without re-implementing [`resolve_ollama_addr`].
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_server_kind() -> Result<&'static str, String> {
    Ok(server_kind(&ollama_addr()?))
}

pub(super) fn wait_for_ollama(deadline: Instant) -> bool {
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(300));
        if ollama_listening() {
            return true;
        }
    }
    false
}

/// Returns the path to the system-wide Ollama models directory if it exists
/// and contains at least one model manifest.
pub(super) fn system_ollama_models_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "linux")]
    {
        for path in [
            "/usr/share/ollama/.ollama/models",
            "/var/lib/ollama/.ollama/models",
            "/var/lib/ollama/models",
        ] {
            let p = std::path::Path::new(path);
            if p.join("manifests").exists() {
                return Some(p.to_owned());
            }
        }
    }
    None
}
