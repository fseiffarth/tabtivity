//! Whether Ollama uses the GPU this machine has, and the fix when its
//! integrated-GPU gate is why it does not.

use super::{ollama_status_read, ollama_under_systemd};

// ── Is Ollama actually using the GPU? ─────────────────────────────────────
//
// Ollama ≥0.32 **drops integrated GPUs by default**, logging "dropping
// integrated GPU; to enable, set OLLAMA_IGPU_ENABLE=1" and then reporting `cpu`
// as its only inference device. On a machine whose sole GPU is the APU that
// turns every model into a CPU model on the next update, and the only trace in
// the API is a `size_vram` of 0 — which is *also* what a model too large to fit
// looks like. So the diagnosis is never one fact: it is a resident model with
// nothing on the GPU, **and** a GPU that exists, **and** every GPU here being
// integrated, **and** a server old enough to still offer the flag. Reporting on
// less than all four would be the app blaming a setting for an ordinary
// out-of-VRAM, which is worse than saying nothing.

/// The environment variable that turns integrated GPUs back on.
pub(super) const IGPU_ENABLE_VAR: &str = "OLLAMA_IGPU_ENABLE";

/// Whether Ollama is answering on the CPU while this machine holds a GPU it
/// could be using — and, when the integrated-GPU gate explains it, how to lift
/// it.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaGpuStatus {
    /// This machine has at least one GPU Tabtivity can read (`gpustat`). The
    /// frontend gates the whole CPU/GPU choice on this: with no GPU there is no
    /// choice to offer.
    pub gpu_present: bool,
    /// Every GPU here is **integrated** — it maps its pool out of system RAM
    /// (`shared_total > 0`), which on a discrete card is 0. False when no GPU
    /// was found at all, so it can never stand in for `gpu_present`.
    pub integrated_only: bool,
    /// A model is resident and *none* of it is on the GPU. False when nothing
    /// is loaded: an empty server is not a CPU one, and saying so would put a
    /// warning on the menu of anyone who simply hasn't loaded a model yet.
    pub model_on_cpu: bool,
    /// The installed server understands [`IGPU_ENABLE_VAR`], read from its own
    /// `ollama serve --help`. Asked rather than inferred from a version number,
    /// which would be a guess about when the flag landed.
    pub igpu_flag_supported: bool,
    /// All four facts line up: this is the integrated-GPU gate, not an ordinary
    /// out-of-VRAM. The only field the UI should raise a notice on.
    pub igpu_dropped: bool,
    /// The server runs as a systemd unit, so the variable has to reach *that*
    /// unit — a shell export or a login-session variable would not be read.
    pub systemd_service: bool,
    /// The one-click fix, for `runInstallInTab`. Empty when we have nothing
    /// honest to offer (no supported flag, or a server Tabtivity itself spawns and
    /// already sets the variable for), in which case the UI states the variable
    /// rather than running something that would not help.
    pub fix_cmd: String,
    /// Which shell `fix_cmd` needs.
    pub shell_kind: String,
}

/// Ask the installed server whether it still has the integrated-GPU flag.
///
/// `ollama serve --help` prints its environment variables, so this is the
/// server's own answer rather than a version comparison — one small spawn, and
/// it stays right across an Ollama update mid-session, which is precisely the
/// situation this whole diagnosis exists for.
fn igpu_flag_supported() -> bool {
    let bin = crate::paths::resolve_offpath_binary("ollama")
        .map(std::ffi::OsString::from)
        .unwrap_or_else(|| "ollama".into());
    crate::paths::command_no_window(&bin)
        .args(["serve", "--help"])
        .output()
        .ok()
        .map(|o| {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            );
            text.contains(IGPU_ENABLE_VAR)
        })
        .unwrap_or(false)
}

/// The systemd drop-in that puts the variable on the *service*, plus the reload
/// and restart that make it take effect.
///
/// A drop-in rather than an edit of `ollama.service`: the unit file belongs to
/// the Ollama installer and is rewritten by the next update, while a drop-in is
/// additive, survives it, and is undone by deleting one file. It is handed to a
/// terminal for the user to run — it needs a root password, and a command that
/// reconfigures a system service is one they are entitled to read first.
#[cfg(target_os = "linux")]
fn igpu_fix_command(systemd: bool) -> (String, String) {
    if !systemd {
        // Tabtivity's own `ollama serve` already sets the variable (see
        // `ensure_ollama_running`), so there is nothing to install — restarting
        // the server is the whole fix, and that is not ours to do behind the
        // user's back while their models are resident.
        return (String::new(), String::new());
    }
    (
        format!(
            "sudo mkdir -p /etc/systemd/system/ollama.service.d && \
             printf '[Service]\\nEnvironment=\"{IGPU_ENABLE_VAR}=1\"\\n' | \
             sudo tee /etc/systemd/system/ollama.service.d/{dropin} && \
             {drop_old}sudo systemctl daemon-reload && sudo systemctl restart ollama",
            dropin = crate::brand::OLLAMA_IGPU_DROPIN,
            drop_old = crate::services::brand_migration::compat::ollama_dropin_cleanup(
                &crate::brand::PAIR,
                crate::brand::Name::OLLAMA_IGPU_DROPIN,
            ),
        ),
        "bash".to_string(),
    )
}

#[cfg(target_os = "macos")]
fn igpu_fix_command(_systemd: bool) -> (String, String) {
    // The macOS app reads its environment from launchd, so a shell export would
    // not reach it; it has to be restarted afterwards to pick the value up.
    (
        format!("launchctl setenv {IGPU_ENABLE_VAR} 1"),
        "bash".to_string(),
    )
}

#[cfg(target_os = "windows")]
fn igpu_fix_command(_systemd: bool) -> (String, String) {
    (
        format!("setx {IGPU_ENABLE_VAR} 1"),
        "powershell".to_string(),
    )
}

/// Report whether Ollama is running its models on the GPU, and diagnose the
/// integrated-GPU gate when it isn't.
///
/// On demand only — it spawns processes (`systemctl`, `ollama serve --help`),
/// so it belongs to a menu opening, never to a poll.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_gpu_status() -> OllamaGpuStatus {
    app_core::rt::spawn_blocking(|| {
        let gpus = crate::gpustat::snapshot();
        let mut status = OllamaGpuStatus {
            gpu_present: !gpus.is_empty(),
            integrated_only: !gpus.is_empty() && gpus.iter().all(|g| g.shared_total > 0),
            ..Default::default()
        };

        // A resident model with no GPU bytes anywhere. `/api/ps` unreachable, or
        // an empty one, leaves this false — "nothing loaded" is not "on the CPU".
        let loaded = ollama_status_read("/api/ps")
            .ok()
            .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
            .and_then(|v| v["models"].as_array().cloned())
            .unwrap_or_default();
        status.model_on_cpu = !loaded.is_empty()
            && loaded
                .iter()
                .all(|m| m["size_vram"].as_u64().unwrap_or(0) == 0);

        // Everything below costs a process spawn, so it is only paid once the
        // symptom is actually present.
        if !(status.model_on_cpu && status.integrated_only) {
            return status;
        }
        status.igpu_flag_supported = igpu_flag_supported();
        status.igpu_dropped = status.igpu_flag_supported;
        if status.igpu_dropped {
            status.systemd_service = ollama_under_systemd();
            let (cmd, shell) = igpu_fix_command(status.systemd_service);
            status.fix_cmd = cmd;
            status.shell_kind = shell;
        }
        status
    })
    .await
    .unwrap_or_default()
}
