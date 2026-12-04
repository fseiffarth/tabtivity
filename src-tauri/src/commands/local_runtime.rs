//! Commands for the local-model runtimes besides Ollama
//! (`docs/local_runtimes_plan.md`; `services::local_runtime`). The renderer
//! names a saved runtime by id only; its address always comes from
//! `settings.json` (`runtime_for`). Every command refuses on a hosted server
//! (decision 11) before anything else; the command classes are the second
//! line (decision 12): listing, the models and probing a **saved** id are
//! `core`; probing a typed address, add, remove, load and unload are `admin`.

use crate::services::local_runtime::{self as rt, Answer, ModelList, ProbeReport, RuntimeInfo};

/// The refusal every command starts with.
fn refuse_on_server() -> Result<(), String> {
    if crate::services::server::is_server() {
        return Err(rt::SERVER_REFUSED.to_string());
    }
    Ok(())
}

/// Every saved runtime, in the order added, each judged now: `status` is
/// `ok`, `unsupported_kind` (kept, never dialled) or `invalid` (with the
/// reason in `problem`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_local_runtimes() -> Result<Vec<RuntimeInfo>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtimes", || Ok(rt::list_in(&crate::storage::load_settings().unwrap_or_default()))).await
}

/// Save a runtime: `kind` (`llama_server`, `lmstudio`, `lemonade`,
/// `openai_compat`), `baseUrl` (`http://host:port[/prefix]`), an optional
/// name and the uid of the account running it. Nothing is dialled. Returns
/// the saved runtime with its fresh id.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn add_local_runtime(kind: String, base_url: String, label: Option<String>, listener_uid: Option<u32>) -> Result<RuntimeInfo, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtimes", move || {
        let allow_remote = crate::storage::load_settings().and_then(|s| s.ollama_allow_remote_host).unwrap_or(false);
        let draft = rt::draft(&kind, &base_url, label.as_deref(), listener_uid, allow_remote)?;
        rt::add_at(&crate::storage::settings_path(), &draft)
    })
    .await
}

/// Remove the saved runtime `id` (an invalid entry too). Whether one was there.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remove_local_runtime(id: String) -> Result<bool, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtimes", move || rt::remove_at(&crate::storage::settings_path(), &id)).await
}

/// Probe the saved runtime `id`: how many models it lists, which engine it
/// says it is, which of the agent APIs it serves.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn probe_local_runtime(id: String) -> Result<ProbeReport, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-probe", move || rt::probe(rt::runtime_for(&id)?.runtime().as_ref())).await
}

/// Probe an address before it is saved (the Add dialog's Probe button), held
/// to the same rules as a saved one. `admin`: the address is the caller's.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn probe_local_runtime_url(kind: String, base_url: String, listener_uid: Option<u32>) -> Result<ProbeReport, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-probe", move || {
        let allow_remote = crate::storage::load_settings().and_then(|s| s.ollama_allow_remote_host).unwrap_or(false);
        let draft = rt::draft(&kind, &base_url, None, listener_uid, allow_remote)?;
        rt::probe(rt::runtime_of(draft.kind, &draft.base, draft.listener_uid).as_ref())
    })
    .await
}

/// The models of the saved runtime `id`, and which are loaded where the
/// runtime says.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_runtime_models(id: String) -> Result<ModelList, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-models", move || rt::model_list(rt::runtime_for(&id)?.runtime().as_ref())).await
}

/// Load `model` into memory on the saved runtime `id`, with a window Tabtivity
/// chose (never the model's trained maximum). `known` when the runtime has the
/// model loaded; `unsupported` with the reason when this runtime cannot load
/// from here (a generic server, a llama.cpp server that is not a router). A
/// runtime that took the request but did not reach the state in time answers
/// `local_runtime_not_settled`: read the residency again. Blocks until the
/// model is ready or the wait ends, so the caller shows its own busy state.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn load_runtime_model(id: String, model: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-load", move || rt::runtime_for(&id)?.runtime().load(&model)).await
}

/// Unload `model` from memory on the saved runtime `id` (it stays on disk).
/// The model is named to the runtime every time; the answers are as for
/// [`load_runtime_model`].
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn unload_runtime_model(id: String, model: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-unload", move || rt::runtime_for(&id)?.runtime().unload(&model)).await
}
