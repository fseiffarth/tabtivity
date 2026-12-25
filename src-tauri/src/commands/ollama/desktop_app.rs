//! The second half of Restart for a server this run did not start as a system
//! unit or a `brew services` job: stop it, then bring back whatever should
//! serve next.
//!
//! On Windows and macOS that is usually Ollama's own app (the tray / menu bar
//! program). A plain restart starts the app again and owns nothing, so quitting
//! Tabtivity leaves Ollama running and the app's own settings keep applying.
//! The app's server is used instead only where the restart is meant to get one:
//! the caller asked for it (Reset, a context window too small for an agent), or
//! a server setting is chosen here, which only a server the app starts takes.

use std::time::{Duration, Instant};

use super::brew_service::STOP_UNOWNED_SERVER;
use super::{ensure_running, ollama_listening, owner_gate, shutdown_owned_server};

/// Whether the restart hands the server back to Ollama's own app. Pure.
fn relaunches_app(app_was_running: bool, take_over: bool, server_setting_chosen: bool) -> bool {
    app_was_running && !take_over && !server_setting_chosen
}

fn server_setting_chosen() -> bool {
    use crate::services::ollama_client as client;
    client::configured_context_length().is_some()
        || client::configured_keep_alive().is_some()
        || client::configured_kv_cache_type().is_some()
        || super::configured_models_dir().is_some()
}

fn quiet(bin: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let mut cmd = crate::paths::command_no_window(bin);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    cmd
}

/// Whether Ollama's desktop app is running. Linux has none.
fn app_running() -> bool {
    if cfg!(target_os = "windows") {
        crate::paths::command_no_window("tasklist")
            .args(["/NH", "/FI", "IMAGENAME eq ollama app.exe"])
            .output()
            .is_ok_and(|o| String::from_utf8_lossy(&o.stdout).to_ascii_lowercase().contains("ollama app.exe"))
    } else if cfg!(target_os = "macos") {
        quiet("pgrep").args(["-x", "Ollama"]).status().is_ok_and(|s| s.success())
    } else {
        false
    }
}

/// Start the desktop app with no window (`hidden` is its own argument on
/// Windows, `open -j` its documented hidden launch on a Mac). False when it
/// cannot be found or started.
fn launch_app() -> bool {
    if cfg!(target_os = "macos") {
        return quiet("open").args(["-j", "-a", "Ollama"]).status().is_ok_and(|s| s.success());
    }
    let installed = std::env::var_os("LOCALAPPDATA")
        .map(|local| std::path::PathBuf::from(local).join("Programs").join("Ollama"));
    let beside = crate::paths::resolve_executable("ollama").and_then(|p| Some(p.parent()?.to_path_buf()));
    let Some(app) = [installed, beside].into_iter().flatten().map(|dir| dir.join("ollama app.exe")).find(|p| p.is_file())
    else {
        return false;
    };
    let mut cmd = quiet(app);
    cmd.arg("hidden");
    // Reaped, never recorded: the app is the user's, and it outlives a quit.
    crate::paths::spawn_reaped(cmd).is_ok()
}

/// The snap's server is a root service `pkill` cannot reach, holding the port
/// against anything started here: snapd restarts it (and asks through polkit).
#[cfg(target_os = "linux")]
fn restart_snap(addr: &str) -> Option<Result<(), String>> {
    use crate::services::ollama_client::source::{current, OllamaSource};
    let owns = super::OWNED_SERVER.lock().is_ok_and(|s| s.is_some());
    if addr != super::DEFAULT_OLLAMA_ADDR || owns || !ollama_listening() || current() != OllamaSource::Snap {
        return None;
    }
    let restarted = quiet("snap").args(["restart", "ollama"]).status().is_ok_and(|s| s.success());
    Some(if restarted && super::wait_for_ollama(Instant::now() + Duration::from_secs(10)) {
        owner_gate(addr)
    } else {
        Err("ollama_still_running".to_owned())
    })
}

/// Stop the server at `addr` and get one answering again; see the module docs.
pub(super) fn stop_and_start(addr: &str, take_over: bool) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if let Some(done) = restart_snap(addr) {
        return done;
    }

    shutdown_owned_server();
    let mut app_was_running = false;
    if ollama_listening() {
        app_was_running = app_running();
        for (bin, args) in STOP_UNOWNED_SERVER {
            let _ = quiet(bin).args(*args).status();
        }
    }

    let deadline = Instant::now() + Duration::from_secs(10);
    while ollama_listening() {
        if Instant::now() >= deadline {
            return Err("ollama_still_running".to_owned());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    if relaunches_app(app_was_running, take_over, server_setting_chosen()) && launch_app() {
        // The app starts its server itself, more slowly than `ollama serve`.
        // None of ours is started beside it: it would take the app's port.
        return match super::wait_for_ollama(Instant::now() + Duration::from_secs(30)) {
            true => owner_gate(addr),
            false => Err("Ollama's app was started again, but its server did not answer within 30 s".to_string()),
        };
    }
    ensure_running(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_restart_of_a_running_app_hands_the_server_back_to_it() {
        assert!(relaunches_app(true, false, false));
        // No app was running: the server is started here, as before.
        assert!(!relaunches_app(false, false, false));
        // Reset and the context gate want the app's own server, and so does a
        // server setting, which the desktop app would not be given.
        assert!(!relaunches_app(true, true, false));
        assert!(!relaunches_app(true, false, true));
    }
}
