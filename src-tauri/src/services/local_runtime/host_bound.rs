//! Runtimes on a connected machine (`docs/remote_runtime_chat_plan.md`,
//! decisions 1, 12 and 16; part 1, step 1a): a `local_runtimes` entry with no
//! address of its own, only the machine (its SSH target key), the port its
//! server listens on at the machine's loopback, a prefix and a named uid.
//!
//! * The machine must be a configured one — a project host in `projects.json`
//!   or a header Machines entry in `global_machines.json` — matched by target
//!   key at every read ([`resolve_host_in`], pure). Anything else makes the
//!   record invalid ([`UNKNOWN_HOST`]) and it is never used.
//! * There is no local address to dial: requests go to the forward's local
//!   socket ([`host_target`], none while the tunnel is down) and never fall back
//!   to an address. Its `base` is a placeholder no request can reach
//!   ([`no_local_address`]).
//! * Its state is one of [`HostState`]'s codes, read by [`host_state`] from
//!   the tunnel (`super::tunnel`).
//!
//! AppHandle-free and unit-testable.

use super::{clean_label, id_ok, prefix_of, BaseUrl, EntryStatus, RuntimeKind, RuntimeRecord, INVALID_RECORD, MAX_BASE_URL_BYTES};
use crate::schema::global_machine::GlobalMachine;
use crate::schema::project::RemoteSpec;
use crate::schema::projects::{ProjectEntry, ProjectsList};
use crate::schema::settings::LocalRuntimeHostSetting;
use serde::Serialize;
use std::sync::Arc;

/// The record names a machine that is neither a project host nor a Machines
/// entry (removed since, or never one): never used.
pub const UNKNOWN_HOST: &str = "local_runtime_unknown_host";

/// Where the machine a runtime names is configured. On the wire
/// `{ kind: "project_host", projectId, hostId }` (the first project, in list
/// order, with a host on that target) or `{ kind: "global_machine", id }`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostSource {
    /// A remote project's primary host (`hostId` `primary`) or one of its
    /// workers; used through the project's own pooled connection.
    ProjectHost { project_id: String, host_id: String },
    /// A header Machines entry, by its id; used through a machine connection.
    GlobalMachine(String),
}

impl Serialize for HostSource {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeMap;
        let mut map = serializer.serialize_map(Some(if matches!(self, HostSource::ProjectHost { .. }) { 3 } else { 2 }))?;
        match self {
            HostSource::ProjectHost { project_id, host_id } => {
                map.serialize_entry("kind", "project_host")?;
                map.serialize_entry("projectId", project_id)?;
                map.serialize_entry("hostId", host_id)?;
            }
            HostSource::GlobalMachine(id) => {
                map.serialize_entry("kind", "global_machine")?;
                map.serialize_entry("id", id)?;
            }
        }
        map.end()
    }
}

/// A host-bound record's machine and remote end, resolved at read.
#[derive(Debug, Clone)]
pub struct HostBinding {
    /// The configured machine's spec (a Machines entry's has no `remote_path`).
    pub spec: RemoteSpec,
    /// `user@host:port`, as saved and as the machine's own key reads.
    pub target_key: String,
    /// The server's port at the machine's loopback; never 0.
    pub remote_port: u16,
    /// `""` or `/seg[/seg…]`, the routes' prefix there.
    pub remote_prefix: String,
    /// The uid the remote owner check accepts besides the login's, root's and
    /// the system accounts'.
    pub remote_listener_uid: Option<u32>,
    pub source: HostSource,
}

impl HostBinding {
    /// What the user calls the machine: its label, else its host name.
    pub fn machine_label(&self) -> String {
        self.spec.label.as_deref().map(str::trim).filter(|l| !l.is_empty()).unwrap_or(&self.spec.host).to_string()
    }
}

/// `RemoteSpec` has no `PartialEq`; two bindings are the same when they name
/// the same machine the same way and the same remote end.
impl PartialEq for HostBinding {
    fn eq(&self, other: &Self) -> bool {
        let spec = |s: &RemoteSpec| (s.user.clone(), s.host.clone(), s.port, s.label.clone());
        spec(&self.spec) == spec(&other.spec)
            && self.target_key == other.target_key
            && self.remote_port == other.remote_port
            && self.remote_prefix == other.remote_prefix
            && self.remote_listener_uid == other.remote_listener_uid
            && self.source == other.source
    }
}

impl Eq for HostBinding {}

/// The state of a host-bound runtime, one vocabulary for every surface
/// (plan decision 16; worded in part 3 §B.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostState {
    /// This desktop cannot forward (Windows).
    UnsupportedOs,
    /// No live connection to the machine.
    HostDisconnected,
    /// Connected, no forward.
    TunnelDown,
    /// Another account holds the remote port ([`super::host_note`] says whose).
    ListenerRefused,
    /// The remote port's owner cannot be read.
    OwnerUnknown,
    /// Nothing listens on the remote port, or it does not answer.
    NotAnswering,
    /// The server answered 401.
    NeedsKey,
    /// Listed.
    Ok,
}

/// A host-bound runtime as the Models view lists it. Never the key, never an
/// SSH host name where the machine has a label.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    /// The machine's display label.
    pub label: String,
    pub remote_port: u16,
    pub state: HostState,
    /// A key is saved for the runtime (`runtime_key`); the key itself never is
    /// here.
    pub has_key: bool,
    pub source: HostSource,
    /// With `listener_refused`: whose listener the owner check found.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<super::host_note::HostRefusalNote>,
    /// What the runtime listed last ([`super::tunnel::last_listing`]): the
    /// + menu shows it with nothing dialled.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_listing: Option<super::tunnel::LastListing>,
}

/// The configured machines a record may name: `projects.json` and
/// `global_machines.json` as read.
#[derive(Debug, Clone, Default)]
pub struct Machines {
    pub projects: Arc<ProjectsList>,
    pub globals: Vec<GlobalMachine>,
}

impl Machines {
    /// This app's registries (the project list through its cache). An
    /// unreadable one configures no machine.
    pub fn read() -> Machines {
        Machines {
            projects: crate::services::remote::projects().unwrap_or_default(),
            globals: crate::commands::global_machines::load_all(),
        }
    }

    /// The registries of the state dir `state_dir`, read raw (the phone
    /// sidecar's own state dir).
    pub fn read_in(state_dir: &std::path::Path) -> Machines {
        Machines {
            projects: Arc::new(crate::storage::read_json(&state_dir.join("projects.json")).unwrap_or_default()),
            globals: crate::storage::read_json(&state_dir.join("global_machines.json")).unwrap_or_default(),
        }
    }

    /// [`resolve_host_in`] over these lists.
    pub fn resolve(&self, target_key: &str) -> Option<(RemoteSpec, HostSource)> {
        resolve_host_in(target_key, &self.projects, &self.globals)
    }
}

/// A Machines entry as a spec: its address and label, no project folder.
fn spec_of_machine(machine: &GlobalMachine) -> RemoteSpec {
    RemoteSpec {
        user: machine.user.clone(),
        host: machine.host.clone(),
        port: machine.port,
        remote_path: String::new(),
        openvpn: None,
        auto_connect: None,
        key_auth: None,
        persist_sessions: None,
        vm: None,
        remote_only: None,
        label: machine.label.clone(),
        agent_dir: None,
        extra: Default::default(),
    }
}

/// The key a spec's machine is known by (`ssh_common::target_key`).
fn key_of(user: Option<&str>, host: &str, port: Option<u16>) -> String {
    crate::services::ssh_common::target_key(user, host, port)
}

/// The configured machine whose target key is `target_key`: a Machines entry
/// first (it has its own id, label and connection), else a project's primary
/// host or worker — the same entries `remote::ssh_addresses_of` lists, kept
/// whole so the machine's label comes along. `None`: not a configured
/// machine. Pure.
pub fn resolve_host_in(target_key: &str, projects: &[ProjectEntry], globals: &[GlobalMachine]) -> Option<(RemoteSpec, HostSource)> {
    if let Some(machine) = globals.iter().find(|m| key_of(m.user.as_deref(), &m.host, m.port) == target_key) {
        return Some((spec_of_machine(machine), HostSource::GlobalMachine(machine.id.clone())));
    }
    projects
        .iter()
        .flat_map(|entry| {
            let primary = crate::services::remote::spec_from_entry(entry).map(|spec| (crate::services::remote::PRIMARY_HOST.to_string(), spec));
            let workers = entry.extra.get("compute_hosts").map(crate::services::remote::compute_hosts_from_value).unwrap_or_default();
            primary
                .into_iter()
                .chain(workers.into_iter().map(|h| (h.id, h.spec)))
                .map(move |(host_id, spec)| (entry, host_id, spec))
        })
        .find(|(_, _, spec)| key_of(spec.user.as_deref(), &spec.host, spec.port) == target_key)
        .map(|(entry, host_id, mut spec)| {
            // A project host is named by its own label, else by its project's
            // name (the user's decision), never its SSH host name.
            spec.label = Some(project_host_label(spec.label.as_deref(), &entry.name, &spec.host));
            (spec, HostSource::ProjectHost { project_id: entry.id.clone(), host_id })
        })
}

/// What a project's host is called: its label, else the project's name (only
/// a nameless project leaves the SSH host name).
pub fn project_host_label(label: Option<&str>, project_name: &str, host: &str) -> String {
    let named = |s: &str| Some(s.trim()).filter(|s| !s.is_empty()).map(str::to_string);
    label.and_then(named).or_else(|| named(project_name)).unwrap_or_else(|| host.to_string())
}

/// The `base` of a host-bound record: there is no local address, so it is one
/// nothing can be reached at (port 0) and that no locality or owner check
/// takes for this machine (`loopback` false). Anything that writes `base`
/// somewhere for a host-bound record reaches nobody.
pub fn no_local_address(prefix: &str) -> BaseUrl {
    BaseUrl { host: "127.0.0.1".to_string(), port: 0, prefix: prefix.to_string(), loopback: false }
}

/// A saved `remote_prefix`, held to a base URL's path rule: absent or empty is
/// none; otherwise it starts with `/` and every segment is plain. Pure.
pub fn clean_remote_prefix(raw: Option<&str>) -> Result<String, String> {
    let raw = raw.unwrap_or("").trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    if raw.len() > MAX_BASE_URL_BYTES || !raw.starts_with('/') {
        return Err(format!("{}: the path on the machine must start with /", super::INVALID_URL));
    }
    prefix_of(raw).map_err(|why| format!("{}: {why}", super::INVALID_URL))
}

/// Validate a host-bound entry: id, kind (`openai_compat` only, v1), no
/// `base_url` beside the machine, a port, the prefix, the machine's key (an
/// argv-safe value naming a configured machine) and the name. Pure over
/// `machines`.
pub fn validate_host_record(record: &LocalRuntimeHostSetting, machines: &Machines) -> Result<RuntimeRecord, (EntryStatus, String)> {
    let invalid = |why: &str| (EntryStatus::Invalid, format!("{INVALID_RECORD}: {why}"));
    if !id_ok(&record.id) {
        return Err(invalid("the id is not a runtime id"));
    }
    let Some(kind) = RuntimeKind::parse(&record.kind) else {
        return Err((EntryStatus::UnsupportedKind, super::UNSUPPORTED_KIND.to_string()));
    };
    if kind != RuntimeKind::OpenAiCompat {
        return Err(invalid("only an OpenAI-compatible server is used on a connected machine"));
    }
    if record.extra.contains_key("base_url") {
        return Err(invalid("the entry names both an address and a machine"));
    }
    if record.remote_port == 0 {
        return Err(invalid("the port on the machine is not a port number"));
    }
    let prefix = clean_remote_prefix(record.remote_prefix.as_deref()).map_err(|e| (EntryStatus::Invalid, e))?;
    let target_key = record.host.as_str();
    if target_key.trim().is_empty() {
        return Err(invalid("the entry names no machine"));
    }
    crate::services::ssh_common::validate_arg("host", target_key).map_err(|e| invalid(&e))?;
    let label = match record.label.as_deref() {
        None => None,
        Some(raw) => Some(clean_label(raw).map_err(|e| (EntryStatus::Invalid, e))?),
    };
    let Some((spec, source)) = machines.resolve(target_key) else {
        return Err((
            EntryStatus::Invalid,
            format!("{UNKNOWN_HOST}: the machine is neither a remote project's host nor in Machines"),
        ));
    };
    Ok(RuntimeRecord {
        id: record.id.clone(),
        kind,
        base: no_local_address(&prefix),
        listener_uid: None,
        label,
        parallel: 1,
        host: Some(HostBinding {
            spec,
            target_key: target_key.to_string(),
            remote_port: record.remote_port,
            remote_prefix: prefix,
            remote_listener_uid: record.remote_listener_uid,
            source,
        }),
    })
}

// ── The tunnel's answers (step 1d, `tunnel.rs`) ─────────────────────────────

/// The forward's local socket of the host-bound runtime `record` while its
/// forward is alive: the registry row exists, its socket is the one ssh bound, its
/// master answers and is the one that made it, and the remote owner check
/// accepted who listens there within the last minute or accepts it now
/// ([`super::tunnel::checked_target`]). Otherwise none, and every request of
/// the runtime answers `local_runtime_tunnel_down` before dialling. Blocking
/// (`ssh -O check`, at most one owner check a minute).
pub fn host_target(record: &super::RuntimeRecord) -> Option<crate::services::port_forward::BoundSocket> {
    super::tunnel::checked_target(record)
}

/// The state of the host-bound runtime `id` ([`super::tunnel::status`]).
/// Blocking (`ssh -O check`).
pub fn host_state(id: &str) -> HostState {
    super::tunnel::status(id)
}
