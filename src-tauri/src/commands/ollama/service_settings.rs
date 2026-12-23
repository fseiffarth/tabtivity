//! The settings an Ollama server takes from its environment (models folder,
//! context window, keep-alive, KV cache type): the value a server this app
//! starts gets, and the command that gives it to the systemd service.

use super::ollama_under_systemd;

/// Whether a chosen models path can be embedded in the terminal command that
/// reconfigures the *service* (a systemd drop-in). A directory carrying a double
/// quote, a `%`, a backslash or a control character is refused rather than
/// escaped through three nested quoting layers (shell → `printf` → systemd
/// `Environment="…"`, where `%` is a specifier): such a path is not a real
/// Ollama models directory, so the honest answer is to withhold the drop-in and
/// leave the setting itself — which reaches a Tabtivity-spawned server through a
/// plain `Command::env`, with no shell — unaffected.
pub(super) fn models_path_is_safe(path: &str) -> bool {
    !path.is_empty()
        && !path
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '%' | '\\'))
}

/// The terminal command that points the **running service** at `path`, plus the
/// shell it needs. Empty when there is nothing to run — no service (a server
/// Tabtivity spawns already honours the setting via `ensure_ollama_running`), or a
/// path too exotic to embed (`models_path_is_safe`).
///
/// A systemd drop-in, mirroring `igpu_fix_command`: additive, survives the
/// installer rewriting `ollama.service`, undone by deleting one file, and handed
/// to a terminal because it needs a root password and reconfigures a system
/// service the user is entitled to read first. The service user is read from the
/// unit itself (`systemctl show -p User`) rather than assumed, so the new dir is
/// chowned to whoever `ollama.service` actually runs as; existing models are
/// **not** moved — the panel says so.
pub(super) fn models_dir_service_command(path: &str, systemd: bool) -> (String, String) {
    if !systemd || !models_path_is_safe(path) {
        return (String::new(), String::new());
    }
    let q = crate::quote::posix(path);
    (
        format!(
            "svc_user=$(systemctl show -p User --value ollama); \
             svc_user=${{svc_user:-ollama}}; \
             sudo mkdir -p /etc/systemd/system/ollama.service.d && \
             printf '[Service]\\nEnvironment=\"OLLAMA_MODELS=%s\"\\n' {q} | \
             sudo tee /etc/systemd/system/ollama.service.d/{dropin} && \
             sudo mkdir -p {q} && sudo chown \"$svc_user\": {q} && \
             {drop_old}sudo systemctl daemon-reload && sudo systemctl restart ollama",
            dropin = crate::brand::OLLAMA_MODELS_DROPIN,
            drop_old = crate::services::brand_migration::compat::ollama_dropin_cleanup(
                &crate::brand::PAIR,
                crate::brand::Name::OLLAMA_MODELS_DROPIN,
            ),
        ),
        "bash".to_string(),
    )
}

/// What the Settings panel needs to render the "Model download location" row:
/// the default it stands in for, whether the running server is systemd-managed
/// (so the setting cannot reach it on its own), and the one-click command that
/// makes it.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaModelsDirPlan {
    /// Ollama's own default (`~/.ollama/models`), for the field's placeholder.
    pub default_dir: String,
    /// The local Ollama runs as a systemd unit; the drop-in below is the only way
    /// a chosen location reaches it.
    pub systemd_service: bool,
    /// The "apply to the running service" command, for `runInstallInTab`. Empty
    /// when there is nothing to run — see [`models_dir_service_command`].
    pub service_cmd: String,
    /// Which shell `service_cmd` needs.
    pub shell_kind: String,
}

/// Describe how a chosen models directory would be applied. `path` is the
/// setting as it stands (or as the user just picked); an empty/absent one yields
/// no service command, since there is nothing to point anywhere.
///
/// On demand only — it spawns `systemctl` to learn whether the server is a unit,
/// so it belongs to the Settings panel opening, never to a poll.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_models_dir_plan(path: Option<String>) -> OllamaModelsDirPlan {
    app_core::rt::spawn_blocking(move || {
        let default_dir = crate::paths::home_dir()
            .join(".ollama")
            .join("models")
            .to_string_lossy()
            .into_owned();
        let systemd = ollama_under_systemd();
        let chosen = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
        let (service_cmd, shell_kind) = chosen
            .as_deref()
            .map(|p| models_dir_service_command(p, systemd))
            .unwrap_or_default();
        OllamaModelsDirPlan {
            default_dir,
            systemd_service: systemd,
            service_cmd,
            shell_kind,
        }
    })
    .await
    .unwrap_or_default()
}

/// The environment variable that sets a server's default context window.
pub(super) const CONTEXT_LENGTH_VAR: &str = "OLLAMA_CONTEXT_LENGTH";

/// The context window a server Tabtivity spawns gets, or `None` to keep Ollama's
/// own default. Pure + tested.
///
/// Ollama's default follows VRAM alone: 4096 below 24 GiB, 32768 below 48 GiB,
/// 262144 above. OpenCode's system prompt and tools alone run to about 11 000
/// tokens, and the excess is cut with no error: the agent loses the user's
/// message and every tool result. Nothing on the OpenAI-compatible API can
/// raise it: `/v1` ignores `num_ctx`, and its next request reloads a model
/// warmed with a larger one back to the default. So it has to be the server's
/// default.
///
/// 32768 still runs out after a few file reads, so a machine with the memory
/// for it gets 65536 (Ollama's own advice for agents and coding tools). The
/// window is reserved at load for every model, and its cost per token differs
/// about tenfold between models, so 131072 stays a choice the user makes.
///
/// The memory counted is RAM plus dedicated VRAM: an iGPU's BIOS carve-out is
/// missing from the RAM the OS reports (a 32 GB laptop with 4 GB reserved shows
/// 28), and a discrete card's VRAM is memory a model and its window can use.
/// Apple silicon and an iGPU without a carve-out report no dedicated VRAM, so
/// their unified or shared pool is the RAM itself. That holds a large Mac,
/// which Ollama alone would give 262144, at 65536 on purpose: a window that
/// size can reserve tens of GB on a dense model.
pub(super) fn spawned_context_length(vram_total: u64, ram_total: u64) -> Option<u32> {
    const GIB: u64 = 1024 * 1024 * 1024;
    const OLLAMA_LARGEST_DEFAULT_VRAM: u64 = 48 * GIB;
    // A machine sold as 32 GB reports a little less than 32 GiB.
    const ROOM_FOR_A_LARGER_WINDOW: u64 = 30 * GIB;
    if vram_total >= OLLAMA_LARGEST_DEFAULT_VRAM {
        return None;
    }
    let memory = ram_total.saturating_add(vram_total);
    Some(if memory >= ROOM_FOR_A_LARGER_WINDOW { 65_536 } else { 32_768 })
}

/// The smallest and largest context window a setting may ask for. Below the
/// floor no agent prompt fits; a value outside the range is treated as unset
/// rather than clamped, since it was never chosen in the UI.
const CONTEXT_LENGTH_RANGE: std::ops::RangeInclusive<u32> = 2_048..=1_048_576;

/// The context window a server Tabtivity spawns gets, from the user's setting
/// or else automatically. Pure + tested.
pub(super) fn configured_context(setting: Option<u32>, vram_total: u64, ram_total: u64) -> Option<u32> {
    setting
        .filter(|n| CONTEXT_LENGTH_RANGE.contains(n))
        .or_else(|| spawned_context_length(vram_total, ram_total))
}

/// The largest GPU's VRAM, 0 without one.
pub(super) fn max_vram_total() -> u64 {
    crate::gpustat::snapshot().iter().map(|g| g.vram_total).max().unwrap_or(0)
}

/// The machine's RAM, 0 where it cannot be read (the smaller window then).
pub(super) fn ram_total() -> u64 {
    crate::sysstat::machine_load().mem_total_kib.saturating_mul(1024)
}

/// What the context field on the Local models page needs to say truthfully.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaContextPlan {
    /// `OLLAMA_CONTEXT_LENGTH` as this process sees it, which every server it
    /// starts inherits and the setting never overrides.
    pub env: Option<String>,
    /// What the automatic choice gives a spawned server; `None` keeps Ollama's
    /// own default (a GPU with 48 GiB or more already defaults higher).
    pub auto: Option<u32>,
    /// A systemd unit runs the server, keeping its own environment.
    pub systemd: bool,
}

/// The facts behind the context setting. On demand (a page opening), never a
/// poll: it may spawn `systemctl`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_context_plan() -> OllamaContextPlan {
    app_core::rt::spawn_blocking(|| OllamaContextPlan {
        env: std::env::var(CONTEXT_LENGTH_VAR).ok().filter(|v| !v.trim().is_empty()),
        auto: spawned_context_length(max_vram_total(), ram_total()),
        systemd: ollama_under_systemd(),
    })
    .await
    .unwrap_or_default()
}

/// The variable that sets how long a server keeps a model loaded after its
/// last request (Ollama's default: 5 minutes). A request can ask for its own,
/// but agents talk to Ollama through `/v1`, which cannot — so an idle local
/// OpenCode tab's model was gone after 5 minutes, and with it the prompt Ollama
/// had already read (`docs/done/cli_caching_plan.md` phase 5).
pub(super) const KEEP_ALIVE_VAR: &str = "OLLAMA_KEEP_ALIVE";

/// The values the setting may hold; anything else (a hand edit) is unset.
const KEEP_ALIVE_CHOICES: &[&str] = &["30m", "1h", "-1"];

/// The setting as a value to hand Ollama, or `None` for its default. Pure +
/// tested: only the listed choices reach an environment or a drop-in.
pub(super) fn configured_keep_alive(setting: Option<&str>) -> Option<&'static str> {
    let setting = setting?.trim();
    KEEP_ALIVE_CHOICES.iter().copied().find(|c| *c == setting)
}

/// The systemd drop-in that sets it on the service. Its own file, so it is
/// undone by deleting one file and never touches the models or iGPU ones.
pub(super) const KEEP_ALIVE_DROPIN: &str = concat!(crate::app_slug!(), "-keep-alive.conf");

/// The terminal command that gives the **service** `value` (or, for `None`,
/// takes the drop-in back out), then restarts it — which unloads every model.
/// Empty when there is no service to configure.
pub(super) fn keep_alive_service_command(value: Option<&str>, systemd: bool) -> String {
    let vars: Vec<(&str, &str)> = value
        .and_then(|v| configured_keep_alive(Some(v)))
        .map(|v| vec![(KEEP_ALIVE_VAR, v)])
        .unwrap_or_default();
    service_dropin_command(KEEP_ALIVE_DROPIN, &vars, systemd)
}

/// The terminal command that writes `vars` into the service's drop-in `dropin`
/// (or, with none, deletes that file), then reloads and restarts the service —
/// which unloads every model. Empty without a service. It runs in a root
/// shell, so every value must come from a fixed choice list. Pure + tested.
fn service_dropin_command(dropin: &str, vars: &[(&str, &str)], systemd: bool) -> String {
    if !systemd {
        return String::new();
    }
    let path = format!("/etc/systemd/system/ollama.service.d/{dropin}");
    let write = if vars.is_empty() {
        format!("sudo rm -f {path} && ")
    } else {
        let lines: String = vars.iter().map(|(k, v)| format!("Environment=\"{k}={v}\"\\n")).collect();
        format!("sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\\n{lines}' | sudo tee {path} && ")
    };
    format!("{write}sudo systemctl daemon-reload && sudo systemctl restart ollama")
}

/// `var` among the `Environment=` assignments `systemctl show` prints for the
/// service (space-separated `KEY=value` pairs). Pure + tested.
#[cfg(any(target_os = "linux", test))]
pub(super) fn var_in_unit_env(env: &str, var: &str) -> Option<String> {
    env.split_whitespace()
        .find_map(|pair| pair.strip_prefix(var)?.strip_prefix('='))
        .map(str::to_string)
}

/// What a Local models page field backed by one of the server's environment
/// variables (keep-alive, KV cache type) needs to say truthfully.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaServicePlan {
    /// The variable as this process sees it, which every server it starts
    /// inherits and the setting never overrides.
    pub env: Option<String>,
    /// A systemd unit runs the server, keeping its own environment.
    pub systemd: bool,
    /// The service's own value, from its unit and drop-ins; `None` is
    /// Ollama's default.
    pub service_value: Option<String>,
    /// The command that gives the service the picked value, for
    /// `runInstallInTab`; empty without a service.
    pub service_cmd: String,
    pub shell_kind: String,
}

/// The facts behind a setting carried by `var`, with `service_cmd` building
/// the drop-in command once it is known whether a service runs Ollama.
/// Blocking: it spawns `systemctl`.
fn service_env_plan(var: &str, service_cmd: impl FnOnce(bool) -> String) -> OllamaServicePlan {
    let systemd = ollama_under_systemd();
    #[cfg(target_os = "linux")]
    let service_value = if systemd {
        std::process::Command::new("systemctl")
            .args(["show", "-p", "Environment", "--value", "ollama"])
            .stderr(std::process::Stdio::null())
            .output()
            .ok()
            .and_then(|out| var_in_unit_env(&String::from_utf8_lossy(&out.stdout), var))
    } else {
        None
    };
    #[cfg(not(target_os = "linux"))]
    let service_value = None;
    let service_cmd = service_cmd(systemd);
    OllamaServicePlan {
        env: std::env::var(var).ok().filter(|v| !v.trim().is_empty()),
        systemd,
        service_value,
        shell_kind: if service_cmd.is_empty() { String::new() } else { "bash".to_string() },
        service_cmd,
    }
}

/// The facts behind the keep-alive setting, for `value` (the setting as it
/// stands or as just picked). On demand (a page opening, a pick), never a
/// poll: it spawns `systemctl`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_keep_alive_plan(value: Option<String>) -> OllamaServicePlan {
    app_core::rt::spawn_blocking(move || {
        service_env_plan(KEEP_ALIVE_VAR, |systemd| keep_alive_service_command(value.as_deref(), systemd))
    })
    .await
    .unwrap_or_default()
}

// ── KV cache type ─────────────────────────────────────────────────────────────

/// How Ollama stores a loaded model's context, and with it each prompt
/// llama-server saves to its RAM prompt cache between conversations (`f16`
/// unless set). That cache is capped at 8 GiB, and on qwen3-coder:30b a 40k-token
/// conversation is ~3.6 GiB at f16, so only two fit: measured 2026-11-25, two
/// forks of one Claude Code tab plus a third conversation kept evicting each
/// other, and every switch re-read 12k–23k tokens for minutes. `q8_0` halves
/// every saved prompt and the loaded context (`q4_0` quarters them, with a
/// larger quality cost).
pub(super) const KV_CACHE_TYPE_VAR: &str = "OLLAMA_KV_CACHE_TYPE";

/// Ollama applies a quantized cache type only with flash attention on (its FAQ),
/// so a choice sets both.
pub(super) const FLASH_ATTENTION_VAR: &str = "OLLAMA_FLASH_ATTENTION";

/// The values the setting may hold; anything else (a hand edit) is unset.
const KV_CACHE_CHOICES: &[&str] = &["q8_0", "q4_0"];

/// The setting as a value to hand Ollama, or `None` for its default. Pure +
/// tested: only the listed choices reach an environment or a drop-in.
pub(super) fn configured_kv_cache_type(setting: Option<&str>) -> Option<&'static str> {
    let setting = setting?.trim();
    KV_CACHE_CHOICES.iter().copied().find(|c| *c == setting)
}

/// The KV cache type's own drop-in, beside the keep-alive one.
pub(super) const KV_CACHE_DROPIN: &str = concat!(crate::app_slug!(), "-kv-cache.conf");

/// The terminal command that gives the **service** the cache type `value` with
/// flash attention (or, for `None`, takes the drop-in back out), then restarts
/// it. Empty when there is no service to configure.
pub(super) fn kv_cache_service_command(value: Option<&str>, systemd: bool) -> String {
    let vars: Vec<(&str, &str)> = value
        .and_then(|v| configured_kv_cache_type(Some(v)))
        .map(|v| vec![(KV_CACHE_TYPE_VAR, v), (FLASH_ATTENTION_VAR, "1")])
        .unwrap_or_default();
    service_dropin_command(KV_CACHE_DROPIN, &vars, systemd)
}

/// The facts behind the KV cache setting, for `value` (the setting as it
/// stands or as just picked). On demand, never a poll: it spawns `systemctl`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_kv_cache_plan(value: Option<String>) -> OllamaServicePlan {
    app_core::rt::spawn_blocking(move || {
        service_env_plan(KV_CACHE_TYPE_VAR, |systemd| kv_cache_service_command(value.as_deref(), systemd))
    })
    .await
    .unwrap_or_default()
}
