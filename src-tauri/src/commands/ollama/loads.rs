//! Loading a model into memory: on the device the user picked, and for the
//! phone without waiting for it.

use std::time::Duration;

use app_core::sync::LockExt;
use app_core::CoreCtx;

use super::{
    installed_match, ollama_addr, ollama_http_at, ollama_status_read, release_hold, validate_model_name,
};
use crate::tauri_host::Ctx;

/// Which processor a load should put the model on.
///
/// The three values are genuinely three, not a bool with a default: `Auto` is
/// *Ollama's* decision (it weighs the model against free VRAM and may split the
/// layers), while `Gpu` and `Cpu` are the user's, and overriding a scheduler is
/// not the same act as deferring to it. They map onto the one option llama.cpp
/// exposes for this, `num_gpu` — the number of layers to offload:
///
/// * `Cpu`  → `0`, the only value that means "none of it", i.e. a real CPU run.
/// * `Gpu`  → [`MAX_GPU_LAYERS`], "as many as there are". Ollama clamps it to
///   the model's own layer count, so an over-large number is the documented way
///   to say *all* without having to know how many a model has.
/// * `Auto` → the option is **omitted**. Sending a computed number here would
///   be this app second-guessing the scheduler with strictly less information
///   than it has (it knows what else is resident; we do not).
///
/// `Gpu` is a *request*, and the honest limit is worth stating: it can only
/// distribute layers across the devices Ollama registered at startup. If the
/// server dropped the machine's only GPU (see [`ollama_gpu_status`]) there is no
/// device to offload to and the load still lands on the CPU — no per-request
/// option can undo a discovery-time decision.
#[derive(serde::Deserialize, Clone, Copy, Default, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum LoadDevice {
    #[default]
    Auto,
    Gpu,
    Cpu,
}

/// Stand-in for "every layer". Larger than any published model's layer count,
/// and clamped by Ollama, which is the documented way to ask for full offload.
const MAX_GPU_LAYERS: i64 = 999;

impl LoadDevice {
    /// The `num_gpu` option this device implies, or `None` to omit it entirely.
    fn num_gpu(self) -> Option<i64> {
        match self {
            LoadDevice::Auto => None,
            LoadDevice::Gpu => Some(MAX_GPU_LAYERS),
            LoadDevice::Cpu => Some(0),
        }
    }
}

/// Load a model into memory now (an empty `/api/generate` warms it) and keep it
/// resident until explicitly unloaded (`keep_alive: -1`), so the user controls
/// residency by button rather than relying on first use to trigger the load.
///
/// `device` is optional and defaults to [`LoadDevice::Auto`], so every existing
/// call site (the autoload store, the settings list) keeps its old meaning
/// exactly — a missing field deserializes to the default rather than to a
/// choice nobody made.
///
/// Ollama's warm-up call returns only once the model is fully resident and streams
/// no load percentage, so progress here is coarse: an `ollama-load-progress` event
/// (`{ model, status }`, status `loading`→`success`/`error`) is emitted around the
/// blocking call so any surface (the brain menu, the settings panel) can show a
/// live "Loading into memory…" indicator for a load started anywhere.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn load_ollama_model(
    ctx: Ctx,
    model: String,
    device: Option<LoadDevice>,
) -> Result<(), String> {
    let ctx = ctx.0;
    // The warm-up returns only once the model is resident: minutes, off the runtime.
    app_core::rt::try_blocking("load", move || run_load(&ctx, &model, device.unwrap_or_default())).await
}

/// The load itself, shared by [`load_ollama_model`] and
/// [`load_installed_ollama_model`]: `ollama-load-progress` `loading`, the
/// blocking warm-up with `keep_alive: -1`, then `success`/`error` — all keyed by
/// `model` exactly as given.
fn run_load(ctx: &CoreCtx, model: &str, device: LoadDevice) -> Result<(), String> {
    // A load is the model's first run (an empty generate): none while AI is off.
    crate::services::ai_switch::check()?;
    release_hold(model);
    ctx.emit(
        "ollama-load-progress",
        serde_json::json!({ "model": model, "status": "loading" }),
    );
    let mut payload = serde_json::json!({"model": model, "keep_alive": -1});
    if let Some(n) = device.num_gpu() {
        payload["options"] = serde_json::json!({ "num_gpu": n });
    }
    let body = payload.to_string();
    // A load is a request for its model like any other: it waits for another
    // model's work to finish instead of evicting it mid-answer.
    let result = ollama_addr().and_then(|addr| {
        let ticket = crate::services::model_queue::Ticket::new(&addr, model, crate::services::model_queue::Class::Asked);
        let _turn = crate::services::model_queue::wait_blocking(&ticket, None)?;
        ollama_http_at(&addr, "POST", "/api/generate", Some(&body), Duration::from_secs(600))
    });
    ctx.emit(
        "ollama-load-progress",
        match &result {
            Ok(_) => serde_json::json!({ "model": model, "status": "success" }),
            Err(e) => serde_json::json!({ "model": model, "status": "error", "error": e }),
        },
    );
    result?;
    Ok(())
}

/// Models a phone-started load ([`load_installed_ollama_model`]) is warming
/// right now. A second request for one of them starts nothing, which bounds the
/// blocking threads a phone can hold open (each may sit in a 600 s read) at one
/// per installed model.
fn phone_loads() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static S: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

/// Whether a phone-started load of `listed` (the name as `/api/tags` lists
/// it) is warming right now — a server daemon's Local models list reads it,
/// having no window that tracks loads (`mobile_control::local_models`).
pub fn phone_loading(listed: &str) -> bool {
    phone_loads()
        .lock_ok()
        .contains(listed)
}

/// A claim on one [`phone_loads`] entry, released on drop — so a load that
/// errors or panics can never leave its model stuck as "already loading".
pub(super) struct PhoneLoadClaim(String);

impl PhoneLoadClaim {
    /// Claim `model`, or `None` when a phone load of it is already running.
    pub(super) fn claim(model: &str) -> Option<Self> {
        let mut set = phone_loads()
            .lock_ok();
        set.insert(model.to_owned())
            .then(|| PhoneLoadClaim(model.to_owned()))
    }
}

impl Drop for PhoneLoadClaim {
    fn drop(&mut self) {
        phone_loads()
            .lock_ok()
            .remove(&self.0);
    }
}

/// Load an **installed** model into memory (Ollama picks the device, kept
/// resident with `keep_alive: -1`) without waiting for it: the answer comes as
/// soon as the request checks out, and the load runs on a detached thread,
/// reporting through the same `ollama-load-progress` events as
/// [`load_ollama_model`]. Made for the phone, whose bridge deadline is seconds
/// while a load can take minutes.
///
/// The name must be one `/api/tags` lists (see [`installed_match`]) — that is the
/// no-download guarantee: whatever Ollama might do with an unknown name, this
/// never sends one. Refusals are bare codes: `ollama_not_running`,
/// `model_not_installed`, `model_not_local`. A model a phone load is already
/// warming is not loaded twice. Returns the name as listed (`llama3` →
/// `llama3:latest`), the key the progress events use.
///
/// Exit does not wait for the load thread; an owned server torn down at exit
/// makes its read fail.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn load_installed_ollama_model(
    ctx: Ctx,
    model: String,
) -> Result<String, String> {
    let ctx = ctx.0;
    validate_model_name(&model)?;
    let wanted = model.trim().to_owned();
    app_core::rt::try_blocking("load", move || {
        let tags = ollama_status_read("/api/tags").map_err(|e| {
            if e == "not_running" {
                "ollama_not_running".to_owned()
            } else {
                e
            }
        })?;
        let listed = installed_match(&tags, &wanted).map_err(str::to_owned)?;
        if let Some(claim) = PhoneLoadClaim::claim(&listed) {
            let name = listed.clone();
            std::thread::Builder::new()
                .name("ollama-phone-load".into())
                .spawn(move || {
                    let _claim = claim;
                    let _ = run_load(&ctx, &name, LoadDevice::Auto);
                })
                .map_err(|e| format!("could not start the load: {e}"))?;
        }
        Ok(listed)
    })
    .await
}
