//! Commands for the local-model runtimes besides Ollama
//! (`docs/local_runtimes_plan.md`; `services::local_runtime`). The renderer
//! names a saved runtime by id only; its address always comes from
//! `settings.json` (`runtime_for`). Every command refuses on a hosted server
//! (decision 11) before anything else; the command classes are the second
//! line (decision 12): listing, the models and probing a **saved** id are
//! `core`; probing a typed address, add, remove, set parallel, load, unload, start, stop,
//! download, delete, install and update are `admin`. Reading what a start
//! would need (`local_runtime_process`), the install offered for a kind and
//! the update offered for a saved runtime are `core`: they look at the disk only.

use crate::services::local_runtime::install::{InstallOffer, UpdateOffer};
use crate::services::local_runtime::process::{self, ProcessState};
use crate::services::local_runtime::{self as rt, Answer, ModelList, ProbeReport, PullProgress, RuntimeInfo, RuntimeKind, RuntimeRecord};
use crate::tauri_host::Ctx;

pub mod managed;

/// The refusal every command starts with.
fn refuse_on_server() -> Result<(), String> {
    if crate::services::server::is_server() {
        return Err(rt::SERVER_REFUSED.to_string());
    }
    Ok(())
}

/// Only an eligible desktop can offer the separate, app-owned oMLX copy.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn managed_omlx_status() -> Result<Option<managed::Status>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("managed-omlx-status", managed::status).await
}

/// The UI can select an operation and a catalog entry. It cannot supply an
/// endpoint, install path, executable, model source, key or launch arguments.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn manage_omlx(ctx: Ctx, action: managed::Action) -> Result<(), String> {
    refuse_on_server()?;
    let ctx = ctx.0;
    app_core::rt::try_blocking("manage-omlx", move || {
        managed::execute(action, &|progress| ctx.emit("managed-omlx-progress", progress))
    }).await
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
/// `omlx`, `openai_compat`), `baseUrl` (`http://host:port[/prefix]`), an optional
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

/// Set how many requests one loaded model of the saved runtime `id` answers at
/// once (1 to 8; llama.cpp and LM Studio). Only saved: a llama.cpp server gets
/// it at its next start from here, an LM Studio model at its next load.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn set_local_runtime_parallel(id: String, parallel: u32) -> Result<(), String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtimes", move || rt::parallel::set_at(&crate::storage::settings_path(), &id, parallel)).await
}

/// Remove the saved runtime `id` (an invalid entry too), and the key of one on
/// a connected machine (`local_runtime_key_locked` keeps both while the
/// keyring is locked). Whether one was there. A runtime on a connected
/// machine takes its tunnel, its last listing and its place among the tunnels
/// to reopen with it (`tunnel::on_removed`), and the machine connection of a
/// Machines entry no other saved runtime names.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remove_local_runtime(ctx: Ctx, id: String) -> Result<bool, String> {
    refuse_on_server()?;
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    let (removed, was) = app_core::rt::try_blocking("local-runtimes", move || {
        // The machine off the raw saved entry: a record that no longer
        // validates (`runtime_for` refuses it) still names its machine.
        let raw: serde_json::Value = crate::storage::read_json(&crate::storage::settings_path()).unwrap_or(serde_json::Value::Null);
        let was = crate::commands::remote_runtime::saved_target_of(&raw, &id);
        let removed = rt::remove_at(&crate::storage::settings_path(), &id)?;
        if removed && rt::id_ok(&id) {
            rt::tunnel::on_removed(&id);
            // Its tabs' relay tokens end with it (the route refuses an id
            // that is no longer saved; this drops the grants as well).
            crate::services::api::api_proxy::revoke_runtime(&id);
        }
        Ok((removed, was))
    })
    .await?;
    if let Some(target) = was.filter(|_| removed) {
        crate::commands::remote_runtime::end_machine_connection_after_removal(pool, target).await;
    }
    Ok(removed)
}

/// Probe the saved runtime `id`: how many models it lists, which engine it
/// says it is, which of the agent APIs it serves.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn probe_local_runtime(id: String) -> Result<ProbeReport, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-probe", move || {
        let record = rt::runtime_for(&id)?;
        let report = rt::probe(record.runtime().as_ref());
        // A runtime on a connected machine: what its listing answered sets its
        // state (`needs_key`, `not_answering`). The probe opens nothing.
        if record.host.is_some() {
            rt::tunnel::note_listing(&record.id, &report.as_ref().map(|_| ()).map_err(String::clone));
        }
        report
    })
    .await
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
    app_core::rt::try_blocking("local-runtime-models", move || {
        let record = rt::runtime_for(&id)?;
        let list = rt::model_list(record.runtime().as_ref());
        // A runtime on a connected machine keeps what it listed for the + menu
        // (`tunnel::after_listing`); nothing is opened to list it.
        if record.host.is_some() {
            let models = list.as_ref().map(|l| l.models.clone()).map_err(String::clone);
            rt::tunnel::after_listing(&record, &models, None);
        }
        list
    })
    .await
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
        process::install(&record, &|line| {
            ctx.emit("local-runtime-install-progress", serde_json::json!({ "id": id, "line": line }));
        })
    })
    .await
}

/// The update offered for the program this app installed for the saved
/// runtime `id`'s kind: the version folder it starts now and the pinned one
/// (both `None` for LM Studio, which has no pin), or why there is none
/// (`not_installed`, `up_to_date`, `no_install`, `install_unmeasured`,
/// `fence_unavailable`). Reads folder names only: no request, no process.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_runtime_update_offer(id: String) -> Result<Answer<UpdateOffer>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-update-offer", move || Ok(rt::install::update_offer(rt::runtime_for(&id)?.kind))).await
}

/// Update the program this app installed for the saved runtime `id`'s kind,
/// inside the install fence, as [`install_local_runtime`] installs it (same
/// claim, lock and `local-runtime-install-progress` events): the pinned
/// version, then the removal of the older version folders; LM Studio's
/// installer run again. `unsupported`: `stop_first` while this run runs a
/// runtime of that kind, and the offer's reasons. Errors as the install's.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn update_local_runtime(ctx: Ctx, id: String) -> Result<Answer<()>, String> {
    refuse_on_server()?;
    let ctx = ctx.0;
    app_core::rt::try_blocking("local-runtime-update", move || {
        let record = rt::runtime_for(&id)?;
        update_blocking(&record, &|line| {
            ctx.emit("local-runtime-install-progress", serde_json::json!({ "id": id, "line": line }));
        })
    })
    .await
}

/// The blocking body of [`update_local_runtime`] for a validated record.
fn update_blocking(record: &RuntimeRecord, emit: &dyn Fn(&str)) -> Result<Answer<()>, String> {
    let _claim = process::Busy::claim(&record.id)?;
    process::update(record, emit)
}

/// The version the program this app installed for the saved runtime `id`
/// reports, asked through the probe fence (`wrap_probe`; never a bare host
/// spawn). `unsupported`: `not_installed`, `fence_unavailable`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn local_runtime_installed_version(id: String) -> Result<Answer<String>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("local-runtime-version", move || process::installed_version(&rt::runtime_for(&id)?)).await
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

    fn record(id: &str, kind: &str) -> RuntimeRecord {
        let setting = crate::schema::settings::LocalRuntimeSetting {
            id: id.into(),
            kind: kind.into(),
            base_url: "http://127.0.0.1:18089".into(),
            listener_uid: None,
            label: None,
            parallel: None,
            extra: Default::default(),
        };
        rt::validate_record(&setting, false).unwrap()
    }

    /// An update holds the runtime's claim as the install does: a second one,
    /// or a start, stop or download of that runtime in flight, refuses it
    /// before anything runs.
    #[test]
    fn an_update_of_a_runtime_that_is_busy_is_refused() {
        let rec = record("rt-updbusy", "llama_server");
        let held = process::Busy::claim(&rec.id).unwrap();
        let lines = std::cell::RefCell::new(Vec::<String>::new());
        let err = update_blocking(&rec, &|l| lines.borrow_mut().push(l.to_string())).unwrap_err();
        assert!(err.starts_with(process::BUSY), "{err}");
        assert!(lines.borrow().is_empty());
        drop(held);
    }

    /// A start of a kind waits for that kind's update and the reverse: the update
    /// replaces the program every saved runtime of the kind starts.
    #[test]
    fn no_start_of_a_kind_runs_beside_its_update() {
        let _guard = process::own_list_for_test();
        let update = process::KindUpdate::claim(RuntimeKind::Lemonade).unwrap();
        let err = process::start(&record("rt-updstart", "lemonade")).unwrap_err();
        assert!(err.starts_with(process::BUSY), "{err}");
        assert!(!process::is_owned("rt-updstart"));
        assert!(process::KindUpdate::claim(RuntimeKind::Lemonade).unwrap_err().starts_with(process::BUSY));
        process::KindUpdate::claim(RuntimeKind::LmStudio).expect("another kind is free");
        drop(update);
        process::KindUpdate::claim(RuntimeKind::Lemonade).expect("released on drop");
    }

    /// Every command of this file refuses on a hosted server before anything
    /// else (decision 11); the two update commands included.
    #[test]
    fn every_runtime_command_refuses_on_a_server_first() {
        let source = include_str!("local_runtime.rs");
        let code = &source[..source.find("#[cfg(test)]").unwrap()];
        let mut seen = Vec::new();
        for (at, _) in code.match_indices("pub async fn ") {
            let name = code[at + 13..].split('(').next().unwrap().to_string();
            let body = &code[at..];
            let open = body.find('{').unwrap();
            assert!(body[open + 1..].trim_start().starts_with("refuse_on_server()?;"), "{name}");
            seen.push(name);
        }
        for name in ["local_runtime_update_offer", "update_local_runtime", "install_local_runtime"] {
            assert!(seen.iter().any(|n| n == name), "{name} in {seen:?}");
        }
        assert!(code.contains("let record = rt::runtime_for(&id)?;\n        update_blocking(&record,"), "the record is the saved one, refused on a server too");
    }
}
