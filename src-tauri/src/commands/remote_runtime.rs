//! Commands for a model server on a connected machine
//! (`docs/remote_runtime_chat_plan_part1.md` step 1g; `services::local_runtime`
//! `host_bound` and `tunnel`).
//!
//! The renderer names the machine by ids only — a project host
//! (`{ source: "project", projectId, hostId }`) or a header Machines entry
//! (`{ source: "machine", machineId }`) — and a saved runtime by its id. The
//! backend resolves the SSH target from `projects.json` / `global_machines.json`
//! and the live connection from the pool; no spec, address, control socket or
//! local end ever comes from the caller. A tunnel opens only from these
//! gestures (Add, Find, Connect tunnel / Probe); none of them dials the
//! machine or prompts: a machine that is not connected is a state.
//!
//! Desktop window only: every command is `Off(DaemonLoopback)` (a tunnel ends
//! on the daemon's machine, not the browser user's), refuses on a hosted
//! server first, and has no phone route.

use crate::services::local_runtime::host_bound::{HostState, Machines};
use crate::services::local_runtime::tunnel::{self, Env, Master};
use crate::services::local_runtime::{self as rt, runtime_key, HostDraft, RuntimeInfo, RuntimeRecord};
use crate::services::remote::{self, LiveTarget, RemotePoolState, PRIMARY_HOST};
use crate::schema::global_machine::GlobalMachine;
use crate::schema::projects::ProjectEntry;
use crate::services::local_runtime::remote_owner::OwnerRefusal;
use crate::tauri_host::Ctx;
use serde::{Deserialize, Serialize};
use std::net::IpAddr;

/// The machine the caller named is neither a remote project's host nor a
/// Machines entry (or the id is reserved).
pub const UNKNOWN_MACHINE: &str = "local_runtime_unknown_machine";
/// The machine has no live connection; connecting it is a separate gesture.
pub const HOST_DISCONNECTED: &str = "local_runtime_host_disconnected";
/// The one port "Find models on <machine>" looks at: vLLM's default. Never
/// the caller's.
pub const FIND_PORT: u16 = 8000;
/// The kind a found server is saved as (vLLM is OpenAI-compatible).
const FIND_KIND: &str = "openai_compat";

/// The refusal every command starts with.
fn refuse_on_server() -> Result<(), String> {
    if crate::services::server::is_server() {
        return Err(rt::SERVER_REFUSED.to_string());
    }
    Ok(())
}

/// A machine as the renderer names it: ids only.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "source", rename_all = "snake_case")]
pub enum RuntimeMachine {
    /// A remote project's primary host (`hostId` absent or `primary`) or one
    /// of its workers.
    #[serde(rename_all = "camelCase")]
    Project {
        project_id: String,
        #[serde(default)]
        host_id: Option<String>,
    },
    /// A header Machines entry.
    #[serde(rename_all = "camelCase")]
    Machine { machine_id: String },
}

/// The SSH target key of `machine`, from the configured lists. Pure. An
/// empty, reserved or unknown id is [`UNKNOWN_MACHINE`].
pub fn target_key_in(machine: &RuntimeMachine, projects: &[ProjectEntry], globals: &[GlobalMachine]) -> Result<String, String> {
    let unknown = || UNKNOWN_MACHINE.to_string();
    let key = |user: Option<&str>, host: &str, port: Option<u16>| crate::services::ssh_common::target_key(user, host, port);
    match machine {
        RuntimeMachine::Project { project_id, host_id } => {
            if project_id.trim().is_empty() || crate::storage::is_reserved_scope(project_id) {
                return Err(unknown());
            }
            let entry = projects.iter().find(|e| &e.id == project_id).ok_or_else(unknown)?;
            let host_id = host_id.as_deref().filter(|h| !h.is_empty()).unwrap_or(PRIMARY_HOST);
            let spec = if host_id == PRIMARY_HOST {
                remote::spec_from_entry(entry)
            } else {
                entry
                    .extra
                    .get("compute_hosts")
                    .map(remote::compute_hosts_from_value)
                    .unwrap_or_default()
                    .into_iter()
                    .find(|h| h.id == host_id)
                    .map(|h| h.spec)
            };
            let spec = spec.ok_or_else(unknown)?;
            Ok(key(spec.user.as_deref(), &spec.host, spec.port))
        }
        RuntimeMachine::Machine { machine_id } => {
            if machine_id.trim().is_empty() {
                return Err(unknown());
            }
            let machine = globals.iter().find(|m| &m.id == machine_id).ok_or_else(unknown)?;
            Ok(key(machine.user.as_deref(), &machine.host, machine.port))
        }
    }
}

/// One machine a runtime may name, for the Add dialog's list and the + menu's
/// "Find models on <machine>" rows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeHost {
    /// `project` or `machine`.
    pub source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub machine_id: Option<String>,
    /// The machine's label, else its host name.
    pub label: String,
    /// A live pooled connection reaches it (a project's or the machine's own).
    pub connected: bool,
    /// A saved runtime names it already.
    pub has_runtime: bool,
}

/// Every machine a runtime may name, with its target key: the Machines
/// entries first, then each remote project's primary host and workers, one
/// row per target key (a Machines entry wins). `connected` and `has_runtime`
/// are left false. Pure.
pub fn hosts_in(projects: &[ProjectEntry], globals: &[GlobalMachine]) -> Vec<(RuntimeHost, String)> {
    let mut seen = std::collections::BTreeSet::new();
    let mut out = Vec::new();
    let label_of = |label: Option<&str>, host: &str| label.map(str::trim).filter(|l| !l.is_empty()).unwrap_or(host).to_string();
    for machine in globals {
        let key = crate::services::ssh_common::target_key(machine.user.as_deref(), &machine.host, machine.port);
        if seen.insert(key.clone()) {
            let row = RuntimeHost {
                source: "machine",
                project_id: None,
                host_id: None,
                machine_id: Some(machine.id.clone()),
                label: label_of(machine.label.as_deref(), &machine.host),
                connected: false,
                has_runtime: false,
            };
            out.push((row, key));
        }
    }
    for entry in projects.iter().filter(|e| !crate::storage::is_reserved_scope(&e.id)) {
        let primary = remote::spec_from_entry(entry).map(|spec| (PRIMARY_HOST.to_string(), spec));
        let workers = entry.extra.get("compute_hosts").map(remote::compute_hosts_from_value).unwrap_or_default();
        for (host_id, spec) in primary.into_iter().chain(workers.into_iter().map(|h| (h.id, h.spec))) {
            let key = crate::services::ssh_common::target_key(spec.user.as_deref(), &spec.host, spec.port);
            if seen.insert(key.clone()) {
                let row = RuntimeHost {
                    source: "project",
                    project_id: Some(entry.id.clone()),
                    host_id: Some(host_id),
                    machine_id: None,
                    label: crate::services::local_runtime::host_bound::project_host_label(spec.label.as_deref(), &entry.name, &spec.host),
                    connected: false,
                    has_runtime: false,
                };
                out.push((row, key));
            }
        }
    }
    out
}

/// The machines a runtime may name: project hosts and Machines entries, one
/// per target key, each with whether it is connected now and whether a saved
/// runtime names it. Reads the registries and the pool; dials nothing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remote_runtime_hosts(ctx: Ctx) -> Result<Vec<RuntimeHost>, String> {
    refuse_on_server()?;
    let pool = ctx.get::<RemotePoolState>();
    let (rows, settings) = app_core::rt::try_blocking("remote-runtime-hosts", || {
        let machines = Machines::read();
        let settings: serde_json::Value = crate::storage::read_json(&crate::storage::settings_path()).unwrap_or(serde_json::Value::Null);
        Ok((hosts_in(&machines.projects, &machines.globals), settings))
    })
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for (mut row, key) in rows {
        row.connected = remote::live_spec_for_target(pool, &key).await.is_some();
        row.has_runtime = remote::runtime_names_target(&settings, &key);
        out.push(row);
    }
    Ok(out)
}

/// What Add, Connect tunnel and a key change answer: the runtime as the
/// Models view lists it now (its `host.state`, note and last listing), and
/// the error that stopped the tunnel or the listing, if one did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRuntimeAnswer {
    pub runtime: RuntimeInfo,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// The saved runtime `id` as listed now.
fn info_of(id: &str) -> Result<RuntimeInfo, String> {
    rt::list_in(&crate::storage::load_settings().unwrap_or_default())
        .into_iter()
        .find(|info| info.id == id)
        .ok_or_else(|| rt::UNKNOWN_RUNTIME.to_string())
}

fn answer_for(id: &str, problem: Option<String>) -> Result<RemoteRuntimeAnswer, String> {
    Ok(RemoteRuntimeAnswer { runtime: info_of(id)?, problem })
}

/// The saved runtime `id`, which must be on a connected machine. A
/// malformed or reserved id is refused before anything is read.
fn host_record(id: &str) -> Result<RuntimeRecord, String> {
    if !rt::id_ok(id) {
        return Err(rt::UNKNOWN_RUNTIME.to_string());
    }
    let record = rt::runtime_for(id)?;
    if record.host.is_none() {
        return Err(tunnel::NOT_HOST_BOUND.to_string());
    }
    Ok(record)
}

/// The saved runtime `id`, which must take a saved key: on a connected machine,
/// or an oMLX on this computer (`RuntimeRecord::saves_key`).
fn keyed_record(id: &str) -> Result<RuntimeRecord, String> {
    if !rt::id_ok(id) {
        return Err(rt::UNKNOWN_RUNTIME.to_string());
    }
    takes_key(rt::runtime_for(id)?)
}

/// `record` when a key can be saved for it, else the refusal.
fn takes_key(record: RuntimeRecord) -> Result<RuntimeRecord, String> {
    if record.host.is_none() && !record.saves_key() {
        return Err(tunnel::NOT_HOST_BOUND.to_string());
    }
    Ok(record)
}

/// List `record`'s models over its tunnel (and, with `routes`, which agent
/// APIs it serves), remembering the outcome and the listing. Blocking.
fn list_blocking(record: &RuntimeRecord, routes: bool) -> Result<(), String> {
    let runtime = record.runtime();
    let listed = runtime.list_models();
    let routes = match (&listed, routes) {
        (Ok(rt::Answer::Known(_)), true) => match runtime.endpoints() {
            Ok(rt::Answer::Known(endpoints)) => Some(tunnel::ListedRoutes::of(&endpoints)),
            _ => None,
        },
        _ => None,
    };
    tunnel::after_listing(record, &listed, routes);
    match listed? {
        rt::Answer::Known(_) => Ok(()),
        rt::Answer::Unsupported(why) => Err(why),
    }
}

/// Open `record`'s tunnel with owner `runtime:<id>` over `live` and, once it
/// is up, list. The answer carries the state either way. Blocking.
fn open_and_list(record: &RuntimeRecord, live: Option<&LiveTarget>) -> Result<RemoteRuntimeAnswer, String> {
    let problem = match tunnel::open(record, &tunnel::runtime_owner(&record.id), live) {
        Ok(HostState::Ok) => list_blocking(record, true).err(),
        Ok(_) => None,
        Err(e) => Some(e),
    };
    answer_for(&record.id, problem)
}

/// [`open_and_list`] with the live connection the pool holds for the
/// record's machine.
async fn connect_and_list(pool: &RemotePoolState, record: RuntimeRecord) -> Result<RemoteRuntimeAnswer, String> {
    let key = record.host.as_ref().map(|h| h.target_key.clone()).ok_or_else(|| tunnel::NOT_HOST_BOUND.to_string())?;
    let live = remote::live_spec_for_target(pool, &key).await;
    app_core::rt::try_blocking("remote-runtime-open", move || open_and_list(&record, live.as_ref())).await
}

/// Save a runtime on a connected machine (`kind`, the machine by ids, the
/// server's port there, an optional path prefix, name and server account),
/// then open its tunnel and list its models (U10). The record is saved even
/// when the tunnel does not open, so its state says why.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn add_remote_runtime(
    ctx: Ctx,
    kind: String,
    machine: RuntimeMachine,
    remote_port: u16,
    remote_prefix: Option<String>,
    label: Option<String>,
    remote_listener_uid: Option<u32>,
) -> Result<RemoteRuntimeAnswer, String> {
    refuse_on_server()?;
    let pool = ctx.get::<RemotePoolState>();
    let record = app_core::rt::try_blocking("remote-runtime-add", move || {
        let machines = Machines::read();
        let target_key = target_key_in(&machine, &machines.projects, &machines.globals)?;
        let draft = HostDraft { kind, target_key, remote_port, remote_prefix, label, remote_listener_uid };
        rt::add_host_bound_at(&crate::storage::settings_path(), &draft, &machines)
    })
    .await?;
    connect_and_list(pool, record).await
}

/// What "Find models on <machine>" found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "found", rename_all = "snake_case")]
pub enum FindAnswer {
    /// An accepted owner: the runtime is saved, its tunnel opened and listed.
    Added {
        runtime: Box<RuntimeInfo>,
        #[serde(skip_serializing_if = "Option::is_none")]
        problem: Option<String>,
    },
    /// Another account's server: nothing saved. Calling again with this
    /// `uid` as `remoteListenerUid` accepts it.
    OtherAccount {
        uid: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        account: Option<String>,
    },
    /// Nothing listens on the port: nothing saved.
    Nobody,
    /// The listener's owner could not be read: nothing saved.
    OwnerUnknown,
}

/// The decision of [`find_remote_runtime`] before anything is opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// Saved, with the literal the owner check chose.
    Accepted(Box<RuntimeRecord>, IpAddr),
    /// Nothing saved.
    Refused(FindAnswer),
}

/// One owner check of [`FIND_PORT`] on `live`'s machine loopback, and for an
/// accepted owner the record `save` writes; nothing is saved otherwise, and
/// no HTTP request is sent here at all. `live` must be the pool's connection
/// to `target_key` with a master that answers. Blocking.
pub fn find_with(
    env: &dyn Env,
    live: &LiveTarget,
    target_key: &str,
    named_uid: Option<u32>,
    save: &dyn Fn(HostDraft) -> Result<RuntimeRecord, String>,
) -> Result<Found, String> {
    let live_key = crate::services::ssh_common::target_key(live.spec.user.as_deref(), &live.spec.host, live.spec.port);
    if live_key != target_key || env.master(&live.control_path) == Master::Dead {
        return Err(HOST_DISCONNECTED.to_string());
    }
    match env.check_owner(live, FIND_PORT, named_uid) {
        Err(OwnerRefusal::Refused { uid, account }) => Ok(Found::Refused(FindAnswer::OtherAccount { uid, account })),
        Err(OwnerRefusal::Nobody) => Ok(Found::Refused(FindAnswer::Nobody)),
        Err(OwnerRefusal::Unknown) => Ok(Found::Refused(FindAnswer::OwnerUnknown)),
        Ok(ip) => {
            let draft = HostDraft {
                kind: FIND_KIND.to_string(),
                target_key: target_key.to_string(),
                remote_port: FIND_PORT,
                remote_prefix: None,
                label: None,
                remote_listener_uid: named_uid,
            };
            Ok(Found::Accepted(Box::new(save(draft)?), ip))
        }
    }
}

/// "Find models on <machine>" (U17): for a connected machine only, one owner
/// check of vLLM's port 8000 on its loopback — one exchange, one port, on a
/// click. An accepted owner: the runtime is saved, its tunnel opened with the
/// literal the check chose and its models listed. Another account: nothing
/// saved, the answer names it (call again with its uid to accept it). Nobody
/// or an unreadable owner: nothing saved. `local_runtime_host_disconnected`
/// for a machine that is not connected.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn find_remote_runtime(ctx: Ctx, machine: RuntimeMachine, remote_listener_uid: Option<u32>) -> Result<FindAnswer, String> {
    refuse_on_server()?;
    if !crate::services::port_forward::SUPPORTED {
        return Err(crate::services::port_forward::PortForwardError::UnsupportedOs.wire());
    }
    let pool = ctx.get::<RemotePoolState>();
    let target_key = app_core::rt::try_blocking("remote-runtime-find", move || {
        let machines = Machines::read();
        target_key_in(&machine, &machines.projects, &machines.globals)
    })
    .await?;
    let live = remote::live_spec_for_target(pool, &target_key).await.ok_or_else(|| HOST_DISCONNECTED.to_string())?;
    app_core::rt::try_blocking("remote-runtime-find", move || {
        let save = |draft: HostDraft| rt::add_host_bound_at(&crate::storage::settings_path(), &draft, &Machines::read());
        match find_with(&tunnel::Real, &live, &target_key, remote_listener_uid, &save)? {
            Found::Refused(answer) => Ok(answer),
            Found::Accepted(record, ip) => {
                let problem = match tunnel::open_accepted(&record, &tunnel::runtime_owner(&record.id), &live, ip) {
                    Ok(HostState::Ok) => list_blocking(&record, true).err(),
                    Ok(_) => None,
                    Err(e) => Some(e),
                };
                Ok(FindAnswer::Added { runtime: Box::new(info_of(&record.id)?), problem })
            }
        }
    })
    .await
}

/// Connect tunnel / Probe on a runtime's status line: open its tunnel with
/// owner `runtime:<id>` (the owner check first) and list. Never dials the
/// machine: a machine that is not connected answers `host_disconnected`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn open_runtime_tunnel(ctx: Ctx, id: String) -> Result<RemoteRuntimeAnswer, String> {
    refuse_on_server()?;
    let pool = ctx.get::<RemotePoolState>();
    let record = app_core::rt::try_blocking("remote-runtime-open", move || host_record(&id)).await?;
    connect_and_list(pool, record).await
}

/// Disconnect on a runtime's status line: its tunnel is cancelled whatever
/// its owners (running tabs then answer `tunnel_down`) and nothing reopens it
/// on a reconnect. Whether there was one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn close_runtime_tunnel(id: String) -> Result<bool, String> {
    refuse_on_server()?;
    if !rt::id_ok(&id) {
        return Err(rt::UNKNOWN_RUNTIME.to_string());
    }
    app_core::rt::try_blocking("remote-runtime-close", move || Ok(tunnel::close(&id))).await
}

/// Save the API key of the runtime `id` (one on a connected machine, or an
/// oMLX on this computer) in the OS keychain (never returned, logged or put in
/// an error), then list again: over its tunnel if it is up, or the oMLX
/// itself. Opens no tunnel.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn set_runtime_key(id: String, key: String) -> Result<RemoteRuntimeAnswer, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("remote-runtime-key", move || {
        let record = keyed_record(&id)?;
        runtime_key::set_for(&record, &key)?;
        let problem = if record.host.is_none() {
            record.runtime().list_models().err()
        } else if tunnel::host_target(&record.id).is_some() {
            list_blocking(&record, false).err()
        } else {
            None
        };
        answer_for(&record.id, problem)
    })
    .await
}

/// Remove the API key of the runtime `id` (nothing saved is fine).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn clear_runtime_key(id: String) -> Result<(), String> {
    refuse_on_server()?;
    if !rt::id_ok(&id) {
        return Err(rt::UNKNOWN_RUNTIME.to_string());
    }
    app_core::rt::try_blocking("remote-runtime-key", move || runtime_key::clear(&id)).await
}

/// Which saved runtimes on a connected machine sit on one of the remote
/// project `project_id`'s hosts (its primary or a worker), matched here by
/// target key: `[{ runtimeId, hostId }]`. What the UI offers "Run on the
/// machine's model server" from (`local_runtime::host_spawn`); no address,
/// port or machine name crosses. Empty for a project that is not remote or is
/// a VM project. Dials nothing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn runtime_hosts_for_project(
    project_id: String,
) -> Result<Vec<crate::services::local_runtime::host_spawn::HostRuntimeMatch>, String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("remote-runtime-project-hosts", move || {
        Ok(crate::services::local_runtime::host_spawn::matches_for_project(&project_id))
    })
    .await
}

/// Name (or with `null` drop) the account whose server the owner check of
/// runtime `id` accepts besides the login's, root's and the system's ("Use
/// this account's server"). A change cancels the runtime's tunnel, which was
/// accepted under the old rule: the next open checks again. Opens nothing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn set_runtime_listener_uid(id: String, uid: Option<u32>) -> Result<(), String> {
    refuse_on_server()?;
    app_core::rt::try_blocking("remote-runtime-uid", move || {
        let before = host_record(&id)?.host.and_then(|h| h.remote_listener_uid);
        rt::set_remote_listener_uid_at(&crate::storage::settings_path(), &id, uid)?;
        if before != uid {
            tunnel::close(&id);
            crate::services::local_runtime::host_note::clear(&id);
        }
        Ok(())
    })
    .await
}

/// After runtime `removed` (a host-bound one, as it was saved) is gone: its
/// machine connection ends when it was a Machines entry's and no saved
/// runtime names that machine any more. A machine connection exists only to
/// carry runtimes' tunnels (`remote::connect_machine`); a project host's
/// pooled connection is the project's and stays.
///
/// `removed_target` is the machine the removed entry named, read off the raw
/// saved entry before the removal ([`saved_target_of`]), so a record that no
/// longer validates still ends its machine's connection.
pub(crate) async fn end_machine_connection_after_removal(pool: &RemotePoolState, removed_target: String) {
    let machine = app_core::rt::spawn_blocking(move || {
        let settings: serde_json::Value = crate::storage::read_json(&crate::storage::settings_path()).unwrap_or(serde_json::Value::Null);
        let globals = crate::commands::global_machines::load_all();
        machine_to_end(&removed_target, &globals, &settings)
    })
    .await
    .ok()
    .flatten();
    if let Some(machine_id) = machine {
        remote::disconnect_machine(pool, &machine_id).await;
    }
}

/// The machine a saved runtime entry `id` names (its raw `host` key), read
/// from the raw `settings` whether or not the entry still validates. `None`
/// for a runtime with an address here, or no such entry. Pure.
pub(crate) fn saved_target_of(settings: &serde_json::Value, id: &str) -> Option<String> {
    use serde_json::Value;
    let entry = settings.get("local_runtimes")?.as_array()?.iter().find(|e| e.get("id").and_then(Value::as_str) == Some(id))?;
    if entry.get("base_url").is_some_and(|v| !v.is_null()) {
        return None;
    }
    entry.get("host").and_then(Value::as_str).map(str::to_string)
}

/// The Machines entry whose connection ends once a runtime naming
/// `target_key` is gone: the entry on that target, when no runtime saved in
/// `settings` (as it is now) names it any more. A project host's pooled
/// connection is never one. Pure.
pub(crate) fn machine_to_end(target_key: &str, globals: &[GlobalMachine], settings: &serde_json::Value) -> Option<String> {
    let machine = globals.iter().find(|m| crate::services::ssh_common::target_key(m.user.as_deref(), &m.host, m.port) == target_key)?;
    (!remote::runtime_names_target(settings, target_key)).then(|| machine.id.clone())
}

#[cfg(test)]
mod tests;
