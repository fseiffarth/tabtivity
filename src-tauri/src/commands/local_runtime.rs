//! Commands for the local-model runtimes besides Ollama
//! (`docs/local_runtimes_plan.md`; `services::local_runtime`). The renderer
//! names a saved runtime by id only; its address always comes from
//! `settings.json` (`runtime_for`). Every command refuses on a hosted server
//! (decision 11) before anything else; the command classes are the second
//! line (decision 12): listing, the models and probing a **saved** id are
//! `core`; probing a typed address, add, remove, load, unload, start, stop,
//! download and delete are `admin`. Reading what a start would need
//! (`local_runtime_process`) and the install offered for a kind are `core`:
//! they look at the disk only.

use crate::services::local_runtime::install::InstallOffer;
use crate::services::local_runtime::process::{self, ProcessState};
use crate::services::local_runtime::{self as rt, Answer, ModelList, ProbeReport, PullProgress, RuntimeInfo, RuntimeKind};
use crate::tauri_host::Ctx;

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

/// Whether this app can start the saved runtime `id` from here (`known`, or the
/// reason: `not_installed` turns into an install offer, `not_local_address`,
/// `no_start`) and whether this run started it, so Stop works. Reads the disk
/// for the binary (and whether an LM Studio server this run remembers still
/// accepts on its port); nothing else is dialled.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_runtime_process(id: String) -> Result<ProcessState, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-process", move || Ok(process::state_of(&rt::runtime_for(&id)?))).await
}

/// The one-click install offered for a runtime kind on this machine: its pinned
/// version, or the reason there is none (no measured install for this system,
/// or no install sandbox: nothing is ever installed unfenced). The renderer
/// names a kind; the command and its download address are fixed in the backend.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_runtime_install_offer(kind: String) -> Result<Answer<InstallOffer>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-install-offer", move || {
        let kind = RuntimeKind::parse(&kind).ok_or_else(|| rt::UNSUPPORTED_KIND.to_string())?;
        Ok(rt::install::offer(kind))
    })
    .await
}

/// Install the runtime of the saved runtime `id`'s kind, inside the install
/// fence (`services::install_fence::wrap`) into the app's install root, and
/// stream its output lines as `local-runtime-install-progress` (`{ id, line }`).
/// `known` once the program is there; `unsupported` (`no_install`,
/// `install_unmeasured`, `fence_unavailable`) when nothing is installed; an
/// error carries `local_runtime_install_failed` and the last lines.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn install_local_runtime(ctx: Ctx, id: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    let ctx = ctx.0;
    app_core::rt::try_blocking("local-runtime-install", move || {
        let record = rt::runtime_for(&id)?;
        let _claim = process::Busy::claim(&id)?;
        rt::install::run(record.kind, &|line| {
            ctx.emit("local-runtime-install-progress", serde_json::json!({ "id": id, "line": line }));
        })
    })
    .await
}

/// The version the program this app installed for the saved runtime `id`
/// reports, asked through the probe fence (`wrap_probe`; never a bare host
/// spawn). `unsupported`: `not_installed`, `fence_unavailable`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_runtime_installed_version(id: String) -> Result<Answer<String>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-version", move || rt::version::installed_version(rt::runtime_for(&id)?.kind)).await
}

/// Start the saved runtime `id` (llama-server in router mode, `lms`' server,
/// `lemond`) on its saved loopback address and wait until it answers. The app
/// manages only what it started: it is recorded as owned and stopped again at
/// the latest when the app quits. `unsupported` with a reason when it is not
/// started from here (`not_installed`, `not_local_address`, `no_start`, or
/// `already_running` when something this app did not start answers there).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn start_local_runtime(id: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-start", move || process::start(&rt::runtime_for(&id)?)).await
}

/// Stop the saved runtime `id` if this run started it. A runtime the user
/// started (or this app only talked to) is refused with `not_started_here`
/// and left running.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn stop_local_runtime(id: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-stop", move || process::stop_saved(&rt::runtime_for(&id)?)).await
}

/// Download `model` onto the saved runtime `id` and follow it to its end,
/// emitting `local-runtime-pull-progress` (`{ id, model, status, completed,
/// total }`). The reference is checked for the kind (`user/repo[:quant]` for
/// llama.cpp and LM Studio, a catalog name for Lemonade) and any address is
/// built here, never taken from the caller. Blocks until the runtime says it
/// is done; one download per runtime at a time. `local_runtime_not_settled`
/// means the runtime went quiet: read the models again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pull_runtime_model(ctx: Ctx, id: String, model: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    let ctx = ctx.0;
    app_core::rt::try_blocking("local-runtime-pull", move || {
        pull_blocking(&id, &model, &mut |event| ctx.emit("local-runtime-pull-progress", event))
    })
    .await
}

/// Delete `model` from the saved runtime `id`, where it has a delete and the
/// model is one it removes (`unsupported`: `no_delete_api`, `not_removable`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_runtime_model(id: String, model: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-delete", move || {
        let record = rt::runtime_for(&id)?;
        let _claim = process::Busy::claim(&id)?;
        record.runtime().delete(&model)
    })
    .await
}

/// The least time between two progress events of one download.
const PROGRESS_EVERY: std::time::Duration = std::time::Duration::from_millis(250);

/// The blocking body of [`pull_runtime_model`]; `emit` gets each event.
/// Progress is thinned to one event per [`PROGRESS_EVERY`] (a stream sends
/// many a second); a change of status always goes out.
fn pull_blocking(id: &str, model: &str, emit: &mut dyn FnMut(serde_json::Value)) -> Result<Answer<()>, String> {
    let record = rt::runtime_for(id)?;
    let _claim = process::Busy::claim(id)?;
    let event = |status: &str, completed: Option<u64>, total: Option<u64>| {
        serde_json::json!({ "id": id, "model": model, "status": status, "completed": completed, "total": total })
    };
    emit(event("starting", None, None));
    let mut last: Option<(String, std::time::Instant)> = None;
    let answer = record.runtime().pull(model, &mut |p: PullProgress| {
        let changed = last.as_ref().is_none_or(|(status, _)| *status != p.status);
        if changed || last.as_ref().is_some_and(|(_, at)| at.elapsed() >= PROGRESS_EVERY) {
            emit(event(&p.status, p.completed, p.total));
            last = Some((p.status, std::time::Instant::now()));
        }
    })?;
    if answer == Answer::Known(()) {
        emit(event("done", None, None));
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A saved runtime `id` that nothing listens for refuses a download before any request.
    #[test]
    fn a_download_names_a_saved_runtime() {
        let mut events = Vec::new();
        let err = pull_blocking("rt-nosuchid", "user/repo", &mut |e| events.push(e)).unwrap_err();
        assert!(err.starts_with(rt::UNKNOWN_RUNTIME), "{err}");
        assert!(events.is_empty());
    }
}
