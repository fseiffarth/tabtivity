//! Explicit remoteness + pooled SSH/SFTP connection for remote (SSH) projects.
//!
//! Phase 0 of the mount-free remote model (`docs/mountfree_remote_plan.md`).
//! Two responsibilities:
//!
//! 1. **Explicit remoteness.** [`remote_target_for`] is the single source of
//!    truth for "is this project remote, and where does it live?" — replacing
//!    the old infer-from-mountpoint-path signal (`ssh_exec::project_id_from_cwd`,
//!    which sniffed a cwd under `ssh_mount::mounts_root()`). It returns `Some`
//!    iff the project carries a [`RemoteSpec`]. Later phases (terminal, file
//!    browse, file I/O, git) dispatch on this rather than on a path convention.
//!
//! 2. **Pooled connection.** A single persistent SSH ControlMaster + SFTP session
//!    per active remote project, opened once on activation ([`connect`]) and
//!    reused by file browsing / I-O (and ridden by agent tabs / git over the
//!    shared master). This is the single-sign-on + performance linchpin:
//!    authentication happens once here, and every later channel rides the master
//!    with no re-auth and fast channel setup. Held in Tauri-managed state
//!    ([`RemotePoolState`]); torn down by [`disconnect`] / [`disconnect_all`].
//!    A header Machines entry gets the same kind of connection, belonging to
//!    no project ([`connect_machine`]).
//!
//! Password-auth hosts feed the password to the master via `SSHPASS`
//! (`sshpass -e`), never on argv. By default it is never stored; when the user
//! opts into "Save password", it is kept in the OS keychain (never our JSON) and
//! reused here for silent reconnect (see `services::remote_credentials`).

// An agent tab's conversation taken along when it moves between here and a host.
pub mod agent_host_move;
// Content search and quick open on a remote-only project's host (E6a).
pub mod host_search;
// A local file or folder copied into a host tree (drop, "Send to project…").
pub mod remote_import;
pub mod remote_credentials;
// A remote-only project's scaffold and first commit, made on the host.
pub mod remote_scaffold;
pub mod remote_sync;
// A host tab's conversation, copied from the host over the pooled SFTP session.
pub mod remote_transcript;
pub mod remote_usage;
pub mod sftp;
pub mod ssh_common;
pub mod ssh_exec;
pub mod sync_auto;
pub mod sync_op;
// Bounded, ordered concurrency for byte-sync transfers and the host walk.
pub mod sync_pool;
// "Take the newer copy" for both-sides-changed files, per project.
pub mod sync_take_newer;
pub mod sync_task;
pub mod worker_sync;
// Streaming tar reader: a remote project packed straight from `tar -cf -` over SSH.
pub mod tar_stream;

use std::collections::HashMap;
use std::sync::Arc;

use openssh_sftp_client::Sftp;
use tokio::process::Child;
use tokio::sync::Mutex;

use crate::schema::project::{ComputeHost, RemoteSpec};
use crate::schema::projects::{ProjectEntry, ProjectsList};

/// The implicit host id of a project's **primary** remote (`Project.remote`).
/// Extra "worker" hosts (`docs/multi_host_remote_plan.md`) carry their own stable
/// ids; the primary's is this constant so file/git/sync callers — which *are* the
/// primary subsystem — resolve it without threading an id.
pub const PRIMARY_HOST: &str = "primary";

/// Pool key for a `(project, host)` pair. Two hosts of one project → two entries,
/// so a worker connects/disconnects independently of the primary. The `\u{1}`
/// separator can't appear in a project or host id.
pub(crate) fn conn_key(project_id: &str, host_id: &str) -> String {
    format!("{project_id}\u{1}{host_id}")
}

/// The project id embedded in a [`conn_key`] (everything before the separator).
fn project_of_key(key: &str) -> &str {
    key.split('\u{1}').next().unwrap_or(key)
}

/// The host id embedded in a [`conn_key`] (everything after the separator).
fn host_of_key(key: &str) -> &str {
    key.split_once('\u{1}').map_or("", |(_, host)| host)
}

/// The `(project, host)` pair a connection key names: what a port forward's
/// owner records as the connection it came in through, and what
/// [`crate::services::port_forward::close_for_connection`] is given when that
/// connection leaves. Works for a [`conn_key`] and a [`machine_conn_key`] alike.
pub fn conn_rider(key: &str) -> (String, String) {
    (project_of_key(key).to_string(), host_of_key(key).to_string())
}

/// The connection key of a header Machines entry's machine connection, for
/// port-forward owners riding it. `\u{1}machine\u{1}<id>`: its project half is
/// empty and its host half holds the separator, which no [`conn_key`] can give
/// (project and host ids never hold it), so it never names a project's
/// connection whatever the machine id is.
pub fn machine_conn_key(machine_id: &str) -> String {
    format!("\u{1}machine\u{1}{machine_id}")
}

/// Whether any of the `remaining` pooled connections' control paths is `path`:
/// another connection still rides the master the departing one used. The
/// master is keyed by SSH target (`cm-%C`), the pool by `(project, host)` and
/// by machine id.
fn master_shared<'a>(remaining: impl IntoIterator<Item = Option<&'a std::path::Path>>, path: &std::path::Path) -> bool {
    remaining.into_iter().flatten().any(|p| p == path)
}

/// A connection leaving the pool, for the port forwards on its master
/// ([`crate::services::port_forward::close_for_connection`]).
struct Leaving {
    project: String,
    host: String,
    /// Another pooled connection, a project's or a machine's, still rides the
    /// same master.
    shared: bool,
}

/// What a connection with `control_path`, just removed under connection key
/// `key` ([`conn_key`] or [`machine_conn_key`]), leaves behind on `pool`.
fn leaving<E: PoolEntry>(key: &str, control_path: Option<&std::path::Path>, pool: &RemotePool<E>) -> Leaving {
    let shared = control_path.is_some_and(|path| pool.rides_master(path));
    let (project, host) = conn_rider(key);
    Leaving { project, host, shared }
}

/// A resolved remote project: its [`RemoteSpec`] plus the owning project id.
/// The explicit replacement for inferring remoteness from a mountpoint path.
#[derive(Debug, Clone)]
pub struct RemoteTarget {
    pub spec: RemoteSpec,
    pub project_id: String,
}

/// `Some(target)` iff the project identified by `project_id` is remote; `None`
/// for a local project or any read failure (degrades to local-fs behavior).
///
/// The remote spec is read from the **always-local** `projects.json` entry's
/// flattened `extra["remote"]` (mirrored there at create/import time), NOT from
/// the per-project `project.json`: for a mount-free remote project that file
/// lives on the host and is not locally readable, whereas this global list is
/// always on the local disk. This keeps the resolver synchronous and fast.
pub fn remote_target_for(project_id: &str) -> Option<RemoteTarget> {
    let list = read_projects_list()?;
    let entry = list.iter().find(|e| e.id == project_id)?;
    spec_from_entry(entry).map(|spec| RemoteTarget {
        spec,
        project_id: project_id.to_string(),
    })
}

/// `Some(target)` iff the project whose directory ([`entry_directory`]) equals
/// the trimmed `project_dir` is remote; `None` for a local project, an unknown directory, or a read
/// failure.
///
/// The git/file commands receive a `project_dir` (not a `project_id`), so to
/// dispatch remote-vs-local without threading a `project_id` through every
/// frontend call site we reverse-look-up the owning project: the value the
/// frontend passes as `project_dir` is the project's stored `directory`, kept in
/// the `projects.json` entry's flattened `extra["directory"]`. For a remote
/// project `directory` is a local per-project state dir (no longer a mountpoint)
/// that simply keys the entry and holds its `project.json`; the actual tree lives
/// on `spec.remote_path` and is reached over SFTP/SSH.
pub fn remote_target_for_dir(project_dir: &str) -> Option<RemoteTarget> {
    let list = read_projects_list()?;
    let entry = list
        .iter()
        .find(|e| entry_directory(e) == Some(project_dir.trim()))?;
    spec_from_entry(entry).map(|spec| RemoteTarget {
        spec,
        project_id: entry.id.clone(),
    })
}

/// Parsed `projects.json` plus the `(mtime, len)` it was parsed from — the cache
/// behind [`read_projects_list`].
static PROJECTS_CACHE: std::sync::Mutex<Option<CachedProjects>> = std::sync::Mutex::new(None);

/// The file the parse came from, its `(mtime, len)`, and the parse.
type CachedProjects = (std::path::PathBuf, std::time::SystemTime, u64, Arc<ProjectsList>);

/// How old a `projects.json` mtime must be before its parse is cached. File
/// mtimes tick on a coarse clock (a few ms), so a rewrite of the same length
/// inside the tick that was just parsed would leave the stamp unchanged and the
/// cache stale; a younger file is parsed afresh each time instead.
const PROJECTS_CACHE_SETTLE: std::time::Duration = std::time::Duration::from_millis(100);

/// Read the global `projects.json` list, or `None` if absent/unparseable.
/// [`projects`] is the same read with the failure told.
///
/// CACHED on the file's `(mtime, len)`, because this is one of the hottest paths
/// in the backend and it was re-reading and re-parsing the same file every time.
/// [`remote_target_for`] and [`remote_target_for_dir`] are *the* remoteness
/// oracle — every file, git, sync and SFTP call resolves through one of them, at
/// ~110 call sites — and each call did a full disk read plus a serde parse of a
/// document whose entries carry `#[serde(flatten)]` extras. Flattened
/// deserialization is buffered and quadratic-ish in field count, so it is
/// expensive out of proportion to the file's size. A `perf` profile of the
/// backend under ordinary use was dominated by exactly that: `parse_whitespace`,
/// `FlatMapAccess::next_value_seed`, `skip_to_escape`, spread across every tokio
/// worker, at ~175% of a core.
///
/// A `stat` replaces the read whenever nothing has changed. Tabtivity is the only
/// writer of this file, and every write goes through `storage::write_json`, so a
/// changed list always moves `mtime` (nanosecond precision on Linux) or `len`.
/// The value is an `Arc`, so a hit costs one clone of a pointer rather than of
/// the whole list.
fn read_projects_list() -> Option<Arc<ProjectsList>> {
    projects().ok()
}

/// The global project registry through the same `(mtime, len)` cache: an absent
/// file is the empty registry, an unreadable or unparseable one an error (never
/// an empty list), and a record naming a reserved scope
/// ([`crate::storage::is_reserved_scope`]) is dropped — a hand-edited or
/// imported file must not hand `root`'s or the assistant's state to a project.
/// The one reader of `projects.json`; the `commands::projects` list reader and
/// [`project_entry`] go through it.
pub(crate) fn projects() -> Result<Arc<ProjectsList>, String> {
    projects_at(&crate::storage::projects_path())
}

/// [`projects`] over the registry file at `list_path`.
fn projects_at(list_path: &std::path::Path) -> Result<Arc<ProjectsList>, String> {
    let meta = match std::fs::metadata(list_path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Arc::new(ProjectsList::new())),
        Err(e) => return Err(e.to_string()),
    };
    let stamp = (meta.modified().map_err(|e| e.to_string())?, meta.len());

    if let Ok(guard) = PROJECTS_CACHE.lock() {
        if let Some((path, mtime, len, list)) = guard.as_ref() {
            if path == list_path && *mtime == stamp.0 && *len == stamp.1 {
                return Ok(Arc::clone(list));
            }
        }
    }

    let mut list: ProjectsList = crate::storage::read_json(list_path).map_err(|e| e.to_string())?;
    list.retain(|p| !crate::storage::is_reserved_scope(&p.id));
    let list = Arc::new(list);
    let settled = stamp.0.elapsed().is_ok_and(|age| age >= PROJECTS_CACHE_SETTLE);
    if let Ok(mut guard) = PROJECTS_CACHE.lock() {
        *guard = settled.then(|| (list_path.to_path_buf(), stamp.0, stamp.1, Arc::clone(&list)));
    }
    Ok(list)
}

/// The registry record of `project_id`, or the one "not found" error every
/// caller reports (a corrupt registry is its own error, never "not found").
pub(crate) fn project_entry(project_id: &str) -> Result<ProjectEntry, String> {
    entry_in(&projects()?, project_id)
}

fn entry_in(list: &[ProjectEntry], project_id: &str) -> Result<ProjectEntry, String> {
    list.iter()
        .find(|e| e.id == project_id)
        .cloned()
        .ok_or_else(|| format!("project '{project_id}' not found"))
}

/// A `projects.json` entry's folder — [`ProjectEntry::directory`]: the stored
/// `directory` (its flattened `extra` field), trimmed, with the legacy
/// `local_file` fallback. Remoteness is decided by `extra["remote"]` alone.
pub(crate) fn entry_directory(entry: &ProjectEntry) -> Option<&str> {
    entry.directory()
}

/// The `directory` recorded for `project_id` in the always-local `projects.json`.
///
/// The forward lookup to [`remote_target_for_dir`]'s reverse one. For a LOCAL
/// project this is where its files are; for a REMOTE project it is the local
/// per-project state dir, not the tree (which lives on the host).
pub fn project_directory(project_id: &str) -> Option<String> {
    let list = read_projects_list()?;
    let entry = list.iter().find(|e| e.id == project_id)?;
    entry_directory(entry).map(str::to_string)
}

/// The `RemoteSpec` mirrored into a `projects.json` entry's flattened
/// `extra["remote"]`, or `None` for a local project. Pure, so the "remote iff a
/// spec is present" mapping is testable without the real state dir.
pub(crate) fn spec_from_entry(entry: &ProjectEntry) -> Option<RemoteSpec> {
    spec_from_value(entry.extra.get("remote")?)
}

/// [`spec_from_entry`] over the raw `remote` value of a record read some other
/// way (the phone sidecar's catalog reads `projects.json` from its own state
/// dir). `None` when the value is not a spec (`null`, a malformed object).
pub(crate) fn spec_from_value(value: &serde_json::Value) -> Option<RemoteSpec> {
    serde_json::from_value(value.clone()).ok()
}

/// A remote project's **local copy** — the folder on this machine its tree is
/// mirrored into: the explicit `extra["mirror"]`, else the default
/// `<state_dir>/remote-projects/<id>/mirror`. `None` for a remote-only project
/// ([`RemoteSpec::is_remote_only`], VM projects included), which has none, and
/// for a local project, which is not mirrored. Pure over the entry and an
/// explicit state dir, so the root planners stay testable;
/// `remote_sync::mirror_dir_opt` is the same answer by project id.
///
/// Every caller that resolves "a remote project's local tree" for something
/// other than the sync engines goes through this (or `mirror_dir_opt`): a
/// remote-only project's default path must never be taken for a tree, nor
/// created as one.
///
/// Remoteness is the `extra["remote"]` key, as everywhere: an entry whose spec
/// does not parse still resolves its mirror (as `mirror_dir_opt` does by id),
/// so a planner moved onto this keeps its old answer for such an entry.
pub(crate) fn local_copy_in(entry: &ProjectEntry, state_dir: &std::path::Path) -> Option<std::path::PathBuf> {
    if entry.extra.get("remote").is_none_or(serde_json::Value::is_null) || entry_is_remote_only(entry) {
        return None;
    }
    Some(
        crate::services::fs_confine::mirror_override_dir(entry)
            .unwrap_or_else(|| crate::services::remote_sync::default_mirror_dir_in(state_dir, &entry.id)),
    )
}

/// Whether this registry entry is a remote project that keeps no local copy
/// ([`RemoteSpec::is_remote_only`]); `false` for a local project. Pure, for the
/// planners that walk a project list rather than look one id up.
pub(crate) fn entry_is_remote_only(entry: &ProjectEntry) -> bool {
    spec_from_entry(entry).is_some_and(|spec| spec.is_remote_only())
}

/// Whether the project's registry record reads remote-only **now**. The
/// background sync loops (`git_peer`, `sync_auto`) capture the spec when they
/// start, so each pass asks this again once it holds the project's mutation
/// lock: a Remote → Remote-only conversion (`commands::remote_unpair`)
/// writes the flag under that lock, and a pass that waited behind it must end
/// rather than act on the old spec. `false` when the record cannot be read.
pub fn is_remote_only_now(project_id: &str) -> bool {
    remote_target_for(project_id).is_some_and(|t| t.spec.is_remote_only())
}

/// The one wording of a refusal a remote-only project answers with:
/// `{UPPER}_REMOTE_ONLY: <what>`. The prefix is the sentinel the cockpit matches
/// to word each refusal in its own language (`remoteOnlyRefusal` in
/// `src/lib/projectTabHost.ts`), so every refusal is built here and the raw
/// text after it is only a fallback.
pub fn remote_only_refusal(what: &str) -> String {
    format!("{}_REMOTE_ONLY: {what}", crate::brand::UPPER)
}

/// The extra "worker" hosts mirrored into a `projects.json` entry's flattened
/// `extra["compute_hosts"]`, or `[]` when absent/unparseable. Pure, so the
/// resolver is testable without the real state dir.
fn compute_hosts_from_entry(entry: &ProjectEntry) -> Vec<ComputeHost> {
    entry
        .extra
        .get("compute_hosts")
        .map(compute_hosts_from_value)
        .unwrap_or_default()
}

/// [`compute_hosts_from_entry`] over the raw `compute_hosts` value of a record
/// read some other way; `[]` when it is not a list of hosts. A worker's
/// `remote_only` is dropped: the posture is the project's (its primary spec's),
/// so a stale one on a worker can never pin or unpin anything.
pub(crate) fn compute_hosts_from_value(value: &serde_json::Value) -> Vec<ComputeHost> {
    let mut hosts: Vec<ComputeHost> = serde_json::from_value(value.clone()).unwrap_or_default();
    for host in &mut hosts {
        host.spec.remote_only = None;
    }
    hosts
}

/// The extra worker hosts declared for `project_id`, read from the always-local
/// `projects.json` (mirrored there by `commands::projects`). `[]` for a local or
/// single-host project.
pub fn compute_hosts_for(project_id: &str) -> Vec<ComputeHost> {
    read_projects_list()
        .and_then(|list| {
            list.iter()
                .find(|e| e.id == project_id)
                .map(compute_hosts_from_entry)
        })
        .unwrap_or_default()
}

/// An ssh login's address as a project or machine stores it: user, host, port.
pub(crate) type SshAddress = (Option<String>, String, Option<u16>);

/// Every ssh address a `projects.json` list configures: each remote project's
/// primary host and its worker hosts, as stored. Pure over the list.
pub(crate) fn ssh_addresses_of(list: &ProjectsList) -> Vec<SshAddress> {
    list.iter()
        .flat_map(|entry| {
            spec_from_entry(entry)
                .into_iter()
                .chain(compute_hosts_from_entry(entry).into_iter().map(|h| h.spec))
        })
        .map(|spec| (spec.user, spec.host, spec.port))
        .collect()
}

/// [`ssh_addresses_of`] over the always-local `projects.json`; `[]` when it is
/// missing or unreadable.
pub(crate) fn configured_project_ssh_addresses() -> Vec<SshAddress> {
    read_projects_list()
        .map(|list| ssh_addresses_of(&list))
        .unwrap_or_default()
}

/// Whether [`remote_target_for_host`] would find a target, over one
/// `projects.json` entry already read (`root_mcp::grant_lanes` reads its
/// entry from an explicit state dir).
pub(crate) fn entry_is_remote_for_host(entry: &ProjectEntry, host_id: &str) -> bool {
    if host_id == PRIMARY_HOST {
        spec_from_entry(entry).is_some()
    } else {
        compute_hosts_from_entry(entry).iter().any(|h| h.id == host_id)
    }
}

/// Resolve `(project_id, host_id)` to a [`RemoteTarget`]: the primary spec
/// ([`remote_target_for`]) for [`PRIMARY_HOST`], else the matching worker's spec.
/// `None` for a local project, an unknown host id, or a read failure.
pub fn remote_target_for_host(project_id: &str, host_id: &str) -> Option<RemoteTarget> {
    if host_id == PRIMARY_HOST {
        return remote_target_for(project_id);
    }
    compute_hosts_for(project_id)
        .into_iter()
        .find(|h| h.id == host_id)
        .map(|h| RemoteTarget {
            spec: h.spec,
            project_id: project_id.to_string(),
        })
}

// ── Pooled connection ──────────────────────────────────────────────────────

/// One pooled remote connection: the live SFTP session (shared via `Arc` so file
/// commands can clone it and run operations without holding the pool lock — see
/// [`pooled_sftp`]) and the `ssh` child whose lifetime keeps the session, and the
/// ControlMaster it established, alive. Dropping `child` would collapse the
/// connection, so it is owned here and killed explicitly on teardown.
pub struct PooledRemote {
    /// Endpoint/root actually used when this connection was opened.
    spec: RemoteSpec,
    sftp: Arc<Sftp>,
    child: Child,
    /// The `cm-<hash>` socket this connection's ControlMaster owns, resolved at
    /// connect time (`ssh -G` expands `%C`, which nothing here can compute) so
    /// teardown can unlink it. See [`teardown_pooled`].
    control_path: Option<std::path::PathBuf>,
    /// The standing dial authorization this connection holds, as an RAII guard
    /// rather than a matching `forget_…` call at teardown. That distinction is
    /// load-bearing: `teardown_pooled` is **not** the only way a pool entry goes
    /// away — the connect's own dead-entry eviction (`RemotePool::slot_state`),
    /// `pooled_sftp*` and every reader that reaps (`reap`, `project_live`,
    /// `machine_live`) remove a dead connection by simply dropping it from the
    /// map. Each of those used to leak a refcount, and one leak permanently
    /// authorizes *every background* dial to that target for the rest of the
    /// process — disarming the HPC gate on precisely the hosts whose master dies
    /// most often. Held as a field, `Drop` covers every one of those paths.
    _dial: crate::services::ssh_common::UserDial,
}

/// What the pool's bookkeeping needs of an entry. [`PooledRemote`] is the one
/// real entry; the trait exists so the map walks (reaping, the project/machine
/// split, "another connection rides this master") are tested without an ssh
/// child or an SFTP session.
pub trait PoolEntry {
    /// The entry's `ssh` child has exited: the connection is dead.
    fn exited(&mut self) -> bool;
    fn control_path(&self) -> Option<&std::path::Path>;
    fn spec(&self) -> &RemoteSpec;
}

impl PoolEntry for PooledRemote {
    fn exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)))
    }

    fn control_path(&self) -> Option<&std::path::Path> {
        self.control_path.as_deref()
    }

    fn spec(&self) -> &RemoteSpec {
        &self.spec
    }
}

/// Tauri-managed pool of live remote connections. Two maps:
///
/// - `conns`, keyed by [`conn_key`] (`project\u{1}host`), so a project's
///   primary and its extra worker hosts each hold an independent connection;
/// - `machines`, keyed by a header Machines entry's id
///   (`commands::global_machines`): a **machine connection**, which belongs to
///   no project ([`connect_machine`]).
///
/// Both hold the same [`PooledRemote`] (same master, same [`teardown_pooled`]).
/// Every project-keyed reader (`is_connected_host`, `connected_ids`,
/// `connected_targets`, `pooled_sftp*`) reads `conns` only: a machine
/// connection never makes a project look connected. What is shared is the
/// master: [`RemotePool::rides_master`] counts both maps, and so does
/// [`disconnect_all`].
pub struct RemotePool<E = PooledRemote> {
    conns: HashMap<String, E>,
    machines: HashMap<String, E>,
}

impl<E> Default for RemotePool<E> {
    fn default() -> Self {
        Self { conns: HashMap::new(), machines: HashMap::new() }
    }
}

/// Which map an entry lives in, and under which key.
#[derive(Debug, Clone)]
enum Slot {
    /// A project's `(project, host)` connection, under its [`conn_key`].
    Project(String),
    /// A header Machines entry's connection, under the machine's id.
    Machine(String),
}

impl Slot {
    fn key(&self) -> &str {
        match self {
            Slot::Project(key) | Slot::Machine(key) => key,
        }
    }
}

/// An entry's state as a connect finds it.
#[derive(Debug, PartialEq, Eq)]
enum SlotState {
    /// No entry (a dead one was just reaped).
    Empty,
    /// Alive and its master's socket is on disk: nothing to do.
    Live,
    /// Alive, but the master's socket went missing: reopen and swap.
    SocketLost,
}

/// A live connection to one SSH target, as [`live_spec_for_target`] finds it.
#[derive(Debug, Clone)]
pub struct LiveTarget {
    /// The endpoint the connection was opened with. For a machine connection
    /// `remote_path` is empty: a machine has no project folder.
    pub spec: RemoteSpec,
    /// The master's control socket recorded at connect.
    pub control_path: std::path::PathBuf,
    /// The connection's key ([`conn_key`] or [`machine_conn_key`]); its
    /// [`conn_rider`] is what a port forward's owner records.
    pub conn_key: String,
}

/// Remove every entry of `map` whose child has exited.
fn reap<E: PoolEntry>(map: &mut HashMap<String, E>) {
    map.retain(|_, conn| !conn.exited());
}

impl<E: PoolEntry> RemotePool<E> {
    fn map_mut(&mut self, slot: &Slot) -> &mut HashMap<String, E> {
        match slot {
            Slot::Project(_) => &mut self.conns,
            Slot::Machine(_) => &mut self.machines,
        }
    }

    /// The connect's liveness check (see [`hold_connection`]): a dead entry is
    /// reaped, a live one whose socket went missing must be reopened.
    fn slot_state(&mut self, slot: &Slot) -> SlotState {
        let key = slot.key();
        let map = self.map_mut(slot);
        let Some(conn) = map.get_mut(key) else {
            return SlotState::Empty;
        };
        if conn.exited() {
            map.remove(key);
            return SlotState::Empty;
        }
        // A plain `stat`, cheap enough to hold the lock across; see
        // `hold_connection` for why a missing socket is not "connected".
        if conn.control_path().is_some_and(|path| !path.exists()) {
            return SlotState::SocketLost;
        }
        SlotState::Live
    }

    /// Whether any pooled connection — a project's or a machine's — still has
    /// `path` as its master's socket.
    fn rides_master(&self, path: &std::path::Path) -> bool {
        master_shared(
            self.conns.values().chain(self.machines.values()).map(|c| c.control_path()),
            path,
        )
    }

    /// Whether the project connection under `key` is live (a dead one is reaped).
    fn project_live(&mut self, key: &str) -> bool {
        let Some(conn) = self.conns.get_mut(key) else {
            return false;
        };
        if conn.exited() {
            self.conns.remove(key);
            return false;
        }
        true
    }

    /// The `(project, host)` pairs of the live project connections, after
    /// reaping the dead. Machine connections are not listed.
    fn project_targets(&mut self) -> Vec<(String, String)> {
        reap(&mut self.conns);
        self.conns
            .keys()
            .filter_map(|k| {
                let mut parts = k.split('\u{1}');
                let pid = parts.next()?;
                let hid = parts.next().unwrap_or(PRIMARY_HOST);
                Some((pid.to_string(), hid.to_string()))
            })
            .collect()
    }

    /// The distinct project ids with a live project connection.
    fn project_ids(&mut self) -> Vec<String> {
        reap(&mut self.conns);
        let mut ids: Vec<String> = self.conns.keys().map(|k| project_of_key(k).to_string()).collect();
        ids.sort();
        ids.dedup();
        ids
    }

    /// Whether the machine connection of `machine_id` is live (a dead one is reaped).
    fn machine_live(&mut self, machine_id: &str) -> bool {
        let Some(conn) = self.machines.get_mut(machine_id) else {
            return false;
        };
        if conn.exited() {
            self.machines.remove(machine_id);
            return false;
        }
        true
    }

    /// The ids of the live machine connections, sorted, after reaping the dead.
    fn machine_ids(&mut self) -> Vec<String> {
        reap(&mut self.machines);
        let mut ids: Vec<String> = self.machines.keys().cloned().collect();
        ids.sort();
        ids
    }

    /// The live connection to `target_key` ([`ssh_common::target_key`] form):
    /// project connections first, then machine connections, each map reaped of
    /// its dead first. An entry with no recorded control path, or whose socket
    /// is gone from disk, has no master a forward could use and is passed over.
    ///
    /// [`ssh_common::target_key`]: crate::services::ssh_common::target_key
    fn live_target(&mut self, target_key: &str) -> Option<LiveTarget> {
        reap(&mut self.conns);
        reap(&mut self.machines);
        let usable = |conn: &E| {
            let spec = conn.spec();
            let path = conn.control_path().filter(|p| p.exists())?;
            (crate::services::ssh_common::target_key(spec.user.as_deref(), &spec.host, spec.port) == target_key)
                .then(|| (spec.clone(), path.to_path_buf()))
        };
        let mut projects: Vec<(&String, &E)> = self.conns.iter().collect();
        // Several projects may pool the same target: pick one deterministically.
        projects.sort_by(|a, b| a.0.cmp(b.0));
        if let Some((key, (spec, control_path))) = projects.into_iter().find_map(|(k, c)| usable(c).map(|hit| (k, hit))) {
            return Some(LiveTarget { spec, control_path, conn_key: key.clone() });
        }
        let mut machines: Vec<(&String, &E)> = self.machines.iter().collect();
        machines.sort_by(|a, b| a.0.cmp(b.0));
        machines.into_iter().find_map(|(id, c)| {
            usable(c).map(|(spec, control_path)| LiveTarget { spec, control_path, conn_key: machine_conn_key(id) })
        })
    }

    /// Take the project connection under `key` out of the pool, judged against
    /// what stays.
    fn take_project(&mut self, key: &str) -> Option<(E, Leaving)> {
        let conn = self.conns.remove(key)?;
        let leaving = leaving(key, conn.control_path(), self);
        Some((conn, leaving))
    }

    /// Take every project connection of `project_id` out of the pool. Judged once
    /// all of them are out, so only another project's or a machine's connection
    /// counts as riding the master.
    fn take_project_all(&mut self, project_id: &str) -> Vec<(E, Leaving)> {
        let keys: Vec<String> = self.conns.keys().filter(|k| project_of_key(k) == project_id).cloned().collect();
        let gone: Vec<(String, E)> = keys.into_iter().filter_map(|k| self.conns.remove(&k).map(|c| (k, c))).collect();
        gone.into_iter()
            .map(|(key, conn)| {
                let leaving = leaving(&key, conn.control_path(), self);
                (conn, leaving)
            })
            .collect()
    }

    /// Take the machine connection of `machine_id` out of the pool, judged
    /// against what stays (a project connection on the same master counts).
    fn take_machine(&mut self, machine_id: &str) -> Option<(E, Leaving)> {
        let conn = self.machines.remove(machine_id)?;
        let leaving = leaving(&machine_conn_key(machine_id), conn.control_path(), self);
        Some((conn, leaving))
    }

    /// Empty both maps (quit).
    fn drain_all(&mut self) -> Vec<E> {
        self.conns.drain().map(|(_, c)| c).chain(self.machines.drain().map(|(_, c)| c)).collect()
    }
}

/// Managed-state handle to the pool. `tokio::sync::Mutex` because every access is
/// inside an async command and teardown awaits the child.
pub type RemotePoolState = Arc<Mutex<RemotePool>>;

/// Build a fresh, empty pool for `tauri::Builder::manage`.
pub fn new_pool() -> RemotePoolState {
    Arc::new(Mutex::new(RemotePool::default()))
}

/// Open (idempotently) the pooled SSH/SFTP connection for `project_id`. A no-op
/// for a local project or one already connected. `password` is used only for
/// password-auth hosts (fed to `sshpass` over `SSHPASS`, never stored / on argv);
/// `None` uses key/agent auth. The connection is opened OUTSIDE the pool lock so
/// a slow handshake never blocks other pool access.
///
/// By contract of the caller (the UI invokes this fire-and-forget on activation)
/// a failure must never block activation: it is returned as `Err` for the caller
/// to log, and the project simply has no pooled connection (later access falls
/// back to a one-shot session, exactly as before).
pub async fn connect(
    pool: &RemotePoolState,
    project_id: &str,
    password: Option<&str>,
) -> Result<(), String> {
    connect_host(pool, project_id, PRIMARY_HOST, password).await
}

/// Whether connecting `host_id` mints the project's local mirror folder: only
/// the [`PRIMARY_HOST`] owns a mirror — a worker never does — and a remote-only
/// project ([`RemoteSpec::is_remote_only`], VM projects included) has none, so
/// its connect must not leave an empty default mirror behind. `spec` is the
/// spec [`remote_target_for_host`] resolved for that host (the primary's for
/// [`PRIMARY_HOST`]).
fn mints_mirror(spec: &RemoteSpec, host_id: &str) -> bool {
    host_id == PRIMARY_HOST && !spec.is_remote_only()
}

/// Open (idempotently) the pooled connection for a specific `(project, host)`.
/// [`PRIMARY_HOST`] is the project's primary remote (and mints the local mirror
/// unless the project is remote-only, see [`mints_mirror`]);
/// any other id is an extra worker host resolved from `compute_hosts`. A no-op for
/// a local project, an unknown host id, or one already connected. See [`connect`]
/// for the password/auth contract.
pub async fn connect_host(
    pool: &RemotePoolState,
    project_id: &str,
    host_id: &str,
    password: Option<&str>,
) -> Result<(), String> {
    let Some(target) = remote_target_for_host(project_id, host_id) else {
        return Ok(()); // local project or unknown host — nothing to pool
    };
    // SSH-sync Phase 1: ensure the local mirror twin exists for a connected
    // remote project (covers projects created before the mirror was minted at
    // create time). See [`mints_mirror`] for who owns one.
    if mints_mirror(&target.spec, host_id) {
        let _ = std::fs::create_dir_all(crate::services::remote_sync::mirror_dir(project_id));
    }
    hold_connection(
        pool,
        Slot::Project(conn_key(project_id, host_id)),
        &target.spec,
        Login::TypedOrSaved(password),
    )
    .await
}

/// Which secret a pooled connect may authenticate with.
enum Login<'a> {
    /// The password the caller typed, else the one saved in the keychain for
    /// this target, else key/agent auth.
    TypedOrSaved(Option<&'a str>),
    /// Only the one saved in the keychain, else key/agent auth: the unattended
    /// machine connect, which nobody typed anything for.
    SavedOnly,
}

/// Open (idempotently) the pooled connection in `slot` to `spec`, shared by a
/// project's [`connect_host`] and a machine's [`connect_machine`]. The caller
/// has decided the connect may happen (target resolved, dial authorized);
/// this does the liveness check, the auth, the master and the pool entry.
///
/// Never prompts by itself: with no secret it is key/agent auth in
/// `BatchMode=yes`; with one, OpenSSH asks only the askpass shim
/// (`SSH_ASKPASS_REQUIRE=force`), which answers its own password or passphrase
/// request and refuses anything else (`ssh_common::Askpass`).
async fn hold_connection(
    pool: &RemotePoolState,
    slot: Slot,
    spec: &RemoteSpec,
    login: Login<'_>,
) -> Result<(), String> {
    // Liveness-checked, not mere presence: a pooled ssh child can have exited
    // long after connect (keepalive kill on a dropped VPN/network, laptop
    // sleep, an HPC job's long queue wait past `ControlPersist`) while the
    // pool entry lingers. Every other reader here (`is_connected_host`,
    // `pooled_sftp_host`, etc.) reaps a corpse before answering; this one
    // must too, or a dead entry blocks reconnection forever and every later
    // tab on that host falls through to its own unauthenticated raw `ssh`.
    //
    // Alive is not the same as *usable by anything but this entry*, either.
    // The pooled SFTP rides a channel that is already open, so it keeps
    // working even after the master's socket is gone from disk — but the
    // socket is what every OTHER consumer finds the master by
    // (`ssh_pty_args`, git-over-ssh, sync, the SLURM/tmux probes, a port
    // forward), and its absence turns each of them into its own login, i.e. a
    // key-passphrase prompt on a host reporting itself connected. It goes
    // missing for reasons outside this entry's control: any sibling pool
    // entry on the same SSH target used to unlink it on teardown (fixed
    // there), and a `-O exit` / manual cleanup can do it at any time. Such an
    // entry is reopened, and the fresh connection swapped in only once it is
    // actually up (see below). A plain `stat` is all it takes; `ssh -O check`
    // (a spawn) belongs nowhere near the lock (see the `ssh -G` note below).
    let refreshing = match pool.lock().await.slot_state(&slot) {
        SlotState::Live => return Ok(()), // already connected and alive
        SlotState::SocketLost => true,
        SlotState::Empty => false,
    };

    // Silent reconnect: the activation path calls this with `None`. Before falling
    // back to key/agent auth, use a saved password for this host target if the user
    // opted to remember one (see `services::remote_credentials`).
    //
    // An *empty* password counts as "none given", not as "authenticate with the
    // empty string": the Connect modal sends a blank field when the user is relying
    // on the saved credential, and taking that literally made the pooled connect
    // fail with a saved password sitting right there in the keychain (`ssh_connect`
    // filters it, so the probe passed and only this leg failed).
    let supplied = match login {
        Login::TypedOrSaved(password) => password.filter(|p| !p.is_empty()).map(str::to_string),
        Login::SavedOnly => None,
    };
    let password = if supplied.is_some() {
        supplied
    } else {
        let account =
            crate::services::remote_credentials::ssh_account(&spec.user, &spec.host, spec.port);
        // Secret Service can block for seconds while its collection is locked.
        // Keep that bounded/blocking read off Tokio's async worker threads. A
        // locked collection is never asked (no unlock prompt): see
        // `remote_credentials::get`.
        tokio::task::spawn_blocking(move || crate::services::remote_credentials::get(&account))
            .await
            .unwrap_or(None)
    };
    let (sftp, child) = crate::services::sftp::open_pooled_session(
        &spec.user,
        &spec.host,
        spec.port,
        password.as_deref(),
    )
    .await?;

    // Resolve the master's socket path now, while nothing is held: it spawns a
    // local `ssh -G` (see `ssh_exec::resolve_control_path`), which must not run
    // on a tokio worker under the pool lock. Recorded so teardown can unlink it.
    let control_path = {
        let spec = spec.clone();
        tokio::task::spawn_blocking(move || crate::services::ssh_exec::resolve_control_path(&spec))
            .await
            .unwrap_or(None)
    };

    let mut guard = pool.lock().await;
    let map = guard.map_mut(&slot);
    // A concurrent connect may have won the race while we were handshaking. If so
    // keep theirs and tear ours down rather than leaking a second ssh child.
    // `refreshing` is the deliberate exception: the entry sitting there is the one
    // whose master we are replacing, so finding it is the expected case, not a
    // lost race. Reopening BEFORE evicting it is what keeps a failed refresh
    // harmless — a host we cannot re-authenticate (no saved credential) leaves the
    // working SFTP session in place instead of trading it for nothing.
    if !refreshing && map.contains_key(slot.key()) {
        drop(guard);
        teardown_session(sftp, child).await;
        return Ok(());
    }
    // The connection is live and the user's: hold a standing dial authorization
    // for as long as it is pooled. Work that rides a master a person opened — a
    // shell tab, a `git status`, a Sessions listing — is not Tabtivity reaching out
    // by itself, so it must not be refused on a host tagged HPC. The guard lives
    // *in* the pool entry, so it is released however that entry dies. (An
    // unattended machine connect never reaches here for a tagged host:
    // `connect_machine` refuses it first, and the argv builders again.)
    let dial = crate::services::ssh_common::user_dial(&spec.user, &spec.host, spec.port);
    let replaced = map.insert(
        slot.key().to_string(),
        PooledRemote {
            spec: spec.clone(),
            sftp: Arc::new(sftp),
            child,
            control_path,
            _dial: dial,
        },
    );
    drop(guard);
    // The socketless entry this refresh replaced. Torn down after the swap and
    // outside the lock: its `ssh` client is still holding a channel on the
    // orphaned master, and nothing else will ever reach that one again. The
    // teardown's own socket check now sees the master we just opened at the same
    // path and so leaves the *new* socket alone.
    if let Some(prev) = replaced {
        teardown_pooled(prev, None).await;
    }
    // The machine's connection is (back) up: a runtime tunnel this app session
    // opened on it comes back, after the owner check (U14). Spawned, so the
    // connect returns as fast as before; a no-op when no runtime of this
    // session names the machine.
    let target_key = crate::services::ssh_common::target_key(spec.user.as_deref(), &spec.host, spec.port);
    app_core::rt::spawn(crate::services::local_runtime::tunnel::reopen_after_connect(pool.clone(), target_key));
    Ok(())
}

/// Close and remove the pooled PRIMARY connection for `project_id` (no-op if none).
pub async fn disconnect(pool: &RemotePoolState, project_id: &str) {
    disconnect_host(pool, project_id, PRIMARY_HOST).await;
}

/// Close and remove the pooled connection for a specific `(project, host)`.
pub async fn disconnect_host(pool: &RemotePoolState, project_id: &str, host_id: &str) {
    let removed = pool.lock().await.take_project(&conn_key(project_id, host_id));
    if let Some((conn, leaving)) = removed {
        teardown_pooled(conn, Some(leaving)).await;
    }
}

/// Close and remove **every** pooled connection for `project_id` — its primary and
/// all worker hosts. Used on project deactivation so no host outlives the view.
pub async fn disconnect_project(pool: &RemotePoolState, project_id: &str) {
    let removed = pool.lock().await.take_project_all(project_id);
    for (conn, leaving) in removed {
        teardown_pooled(conn, Some(leaving)).await;
    }
}

/// Tear down every pooled connection, projects' and machines' alike. Used at
/// app exit so no ssh ControlMaster child outlives Tabtivity.
pub async fn disconnect_all(pool: &RemotePoolState) {
    let conns = pool.lock().await.drain_all();
    // Nothing stays pooled: every master goes, so every forward on it does.
    for conn in conns {
        teardown_pooled(conn, None).await;
    }
}

// ── Machine connections (header Machines entries) ──────────────────────────
//
// A header Machines entry (`commands::global_machines`, `global_machines.json`)
// is only *authenticated* by `ssh_connect` (`ControlMaster=no`): it holds no
// master. A saved model runtime that names such a machine needs one to forward
// over, so the entry gets a pooled connection of its own, in the pool's
// `machines` map (`docs/remote_runtime_chat_plan_part1.md`, step 1c). The
// address always comes from the registry by id, never from the caller.
//
// Two ways in (`MachineDial`):
// - a click, which may reach a machine tagged HPC and may use a typed password;
// - unattended (at launch, after a drop), only for an entry the user armed for
//   auto-connect *and* a saved runtime names, never for one tagged HPC, and
//   with nothing but key/agent auth or a password saved in the keychain. It
//   never prompts: see `hold_connection`.

/// Who asked for a machine connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MachineDial {
    /// The user clicked Connect on the machine (or something that names it).
    Click,
    /// Nobody did: the launch pass or a reconnect after a drop.
    Unattended,
}

impl MachineDial {
    /// The `declared_dial` convention: only `Some(false)` is a gesture; absent
    /// means background.
    pub fn from_background(background: Option<bool>) -> Self {
        if background == Some(false) {
            MachineDial::Click
        } else {
            MachineDial::Unattended
        }
    }
}

/// The machine id is not in the registry (`global_machines.json`).
pub const MACHINE_UNKNOWN: &str = "machine-connection:unknown";
/// An unattended connect for a machine whose auto-connect is off, or that no
/// saved runtime names.
pub const MACHINE_NOT_ARMED: &str = "machine-connection:not-armed";

/// Whether a machine may be connected without a gesture: armed for
/// auto-connect, named by a saved host-bound runtime, and not tagged HPC. The
/// whole rule, as a table.
pub fn machine_auto_eligible(auto_connect: Option<bool>, named_by_runtime: bool, hpc_tagged: bool) -> bool {
    auto_connect == Some(true) && named_by_runtime && !hpc_tagged
}

/// Whether a saved host-bound runtime in the raw `settings` value names the
/// SSH target `target_key` ([`crate::services::ssh_common::target_key`] form).
/// Read as raw JSON on purpose, so it does not depend on the typed record:
/// only a well-formed host-bound entry counts — an object with a non-empty
/// string `id`, `host` equal to `target_key`, a `remote_port` in 1..=65535
/// and no `base_url` (an entry with both is invalid and never dialled).
/// Anything else, a runtime on this computer included, names nothing.
pub fn runtime_names_target(settings: &serde_json::Value, target_key: &str) -> bool {
    use serde_json::Value;
    let Some(list) = settings.get("local_runtimes").and_then(Value::as_array) else {
        return false;
    };
    list.iter().any(|entry| {
        let id_ok = entry.get("id").and_then(Value::as_str).is_some_and(|id| !id.trim().is_empty());
        let port_ok = entry
            .get("remote_port")
            .and_then(Value::as_u64)
            .is_some_and(|p| (1..=u64::from(u16::MAX)).contains(&p));
        let local = entry.get("base_url").is_some_and(|v| !v.is_null());
        id_ok && port_ok && !local && entry.get("host").and_then(Value::as_str) == Some(target_key)
    })
}

/// Whether the raw `settings` value tags `target_key` HPC (`hpc_hosts`).
/// Fails closed where `hpc_mode::is_tagged_hpc` (typed, so a malformed file
/// reads as "not tagged") cannot: a malformed `hpc_hosts`, or an entry that is
/// not `false`, reads as tagged.
fn hpc_tagged_in(settings: &serde_json::Value, target_key: &str) -> bool {
    match settings.get("hpc_hosts") {
        None | Some(serde_json::Value::Null) => false,
        Some(serde_json::Value::Object(map)) => {
            map.get(target_key).is_some_and(|v| !matches!(v, serde_json::Value::Bool(false) | serde_json::Value::Null))
        }
        Some(_) => true,
    }
}

/// The spec a machine connection opens: the registry entry's address, no
/// project folder.
pub fn machine_spec(machine: &crate::schema::GlobalMachine) -> RemoteSpec {
    RemoteSpec {
        user: machine.user.clone(),
        host: machine.host.clone(),
        port: machine.port,
        remote_path: String::new(),
        openvpn: None,
        auto_connect: None,
        key_auth: None,
        persist_sessions: None,
        agent_dir: None,
        vm: None,
        remote_only: None,
        label: machine.label.clone(),
        extra: HashMap::new(),
    }
}

/// The decision before any ssh: the registry entry (`None` = not there), the
/// raw settings (read for the unattended path only) and who asked. Answers the
/// spec to open, or the refusal.
fn plan_machine_connect(
    machine: Option<&crate::schema::GlobalMachine>,
    settings: Option<&serde_json::Value>,
    dial: MachineDial,
) -> Result<RemoteSpec, String> {
    let machine = machine.ok_or_else(|| MACHINE_UNKNOWN.to_string())?;
    if dial == MachineDial::Unattended {
        // No readable settings: no runtime can be read to name the machine.
        let settings = settings.ok_or_else(|| MACHINE_NOT_ARMED.to_string())?;
        let key = crate::services::ssh_common::target_key(machine.user.as_deref(), &machine.host, machine.port);
        // A tagged machine is refused here, before the argv builders refuse it
        // again: their check reads the *ambient* authorization, which another
        // connection to the same target (a project's pooled entry, this
        // machine's own entry being refreshed) would lend to this dial.
        let hpc = hpc_tagged_in(settings, &key);
        let named = runtime_names_target(settings, &key);
        if !machine_auto_eligible(machine.auto_connect, named, hpc) {
            return Err(if hpc {
                crate::services::hpc_mode::guard_error_for("connect", &key)
            } else {
                MACHINE_NOT_ARMED.to_string()
            });
        }
    }
    Ok(machine_spec(machine))
}

/// The settings file as raw JSON, `None` when missing or unreadable (which
/// makes no machine eligible for an unattended connect).
fn settings_value() -> Option<serde_json::Value> {
    crate::storage::read_json(&crate::storage::settings_path()).ok()
}

/// Open (idempotently) the machine connection of the header Machines entry
/// `machine_id`. The address is the registry's (`global_machines::find_by_id`);
/// an unknown id is refused before any ssh.
///
/// - [`MachineDial::Click`]: authorized as a gesture for the call (an HPC-tagged
///   machine is allowed); authenticates with `password` if given, else the
///   keychain's saved one, else key/agent.
/// - [`MachineDial::Unattended`]: only for an entry [`machine_auto_eligible`]
///   accepts; `password` is ignored (only the keychain's, else key/agent); no
///   gesture is declared, so the argv builders refuse an HPC-tagged target too.
///   Never prompts; a failure is an error and leaves no pool entry.
///
/// Either way the entry, once pooled, holds the standing dial authorization a
/// project's entry holds, released on teardown.
pub async fn connect_machine(
    pool: &RemotePoolState,
    machine_id: &str,
    password: Option<&str>,
    dial: MachineDial,
) -> Result<(), String> {
    let id = machine_id.to_string();
    let unattended = dial == MachineDial::Unattended;
    let (machine, settings) = tokio::task::spawn_blocking(move || {
        let machine = crate::commands::global_machines::find_by_id(&id);
        let settings = if unattended { settings_value() } else { None };
        (machine, settings)
    })
    .await
    .map_err(|e| format!("machine connection: {e}"))?;
    let spec = plan_machine_connect(machine.as_ref(), settings.as_ref(), dial)?;
    let machine_id = machine.map(|m| m.id).unwrap_or_default();
    let _gesture = (dial == MachineDial::Click)
        .then(|| crate::services::ssh_common::user_dial(&spec.user, &spec.host, spec.port));
    let login = match dial {
        MachineDial::Click => Login::TypedOrSaved(password),
        MachineDial::Unattended => Login::SavedOnly,
    };
    hold_connection(pool, Slot::Machine(machine_id), &spec, login).await
}

/// Close and remove the machine connection of `machine_id` (no-op if none).
/// A project connection on the same master keeps the master and its forwards.
pub async fn disconnect_machine(pool: &RemotePoolState, machine_id: &str) {
    let removed = pool.lock().await.take_machine(machine_id);
    if let Some((conn, leaving)) = removed {
        teardown_pooled(conn, Some(leaving)).await;
    }
}

/// Whether the machine connection of `machine_id` is live (a dead one is reaped).
pub async fn is_machine_connected(pool: &RemotePoolState, machine_id: &str) -> bool {
    pool.lock().await.machine_live(machine_id)
}

/// The ids of the machines whose machine connection is live, sorted.
pub async fn connected_machine_targets(pool: &RemotePoolState) -> Vec<String> {
    pool.lock().await.machine_ids()
}

/// The live pooled connection to the SSH target `target_key`
/// ([`crate::services::ssh_common::target_key`] form), a project's first, else
/// a machine's; dead entries are reaped. `None` when nothing live with a
/// master socket on disk reaches it. The caller still checks the master
/// (`ssh -O check`) before using it.
pub async fn live_spec_for_target(pool: &RemotePoolState, target_key: &str) -> Option<LiveTarget> {
    pool.lock().await.live_target(target_key)
}

/// Clone the pooled SFTP session for `project_id`, if one is connected. Later
/// phases (file browse / I-O) call this and run operations on the returned
/// `Arc<Sftp>` without holding the pool lock. `None` when the project is not
/// connected — the caller then opens a one-shot session or surfaces a
/// "disconnected" state rather than hanging.
pub async fn pooled_sftp(pool: &RemotePoolState, project_id: &str) -> Option<Arc<Sftp>> {
    pooled_sftp_host(pool, project_id, PRIMARY_HOST).await
}

/// Match an authorization snapshot to the connection actually carrying SFTP.
/// A project edit can leave an old connection pooled until its next reconnect.
pub(crate) async fn pooled_sftp_for_target(pool: &RemotePoolState, target: &RemoteTarget) -> Option<Arc<Sftp>> {
    let key = conn_key(&target.project_id, PRIMARY_HOST);
    let mut guard = pool.lock().await;
    let conn = guard.conns.get_mut(&key)?;
    if !same_sftp_target(&conn.spec, &target.spec) { return None; }
    if !matches!(conn.child.try_wait(), Ok(None)) {
        guard.conns.remove(&key);
        return None;
    }
    Some(Arc::clone(&conn.sftp))
}

fn same_sftp_target(a: &RemoteSpec, b: &RemoteSpec) -> bool {
    a.host == b.host && a.user == b.user && a.port.unwrap_or(22) == b.port.unwrap_or(22)
        && a.remote_path == b.remote_path
}

/// Clone the pooled SFTP session for a specific `(project, host)`, if connected.
pub async fn pooled_sftp_host(
    pool: &RemotePoolState,
    project_id: &str,
    host_id: &str,
) -> Option<Arc<Sftp>> {
    let key = conn_key(project_id, host_id);
    let mut guard = pool.lock().await;
    let conn = guard.conns.get_mut(&key)?;
    // If the ssh child has already exited — the keepalive killed it after a
    // network drop (ServerAliveInterval/CountMax), or the remote closed the
    // connection — the pooled session is dead and every SFTP op on it would fail
    // against a closed pipe. Evict the corpse so the caller falls back to a
    // one-shot session (which can ride a still-live master, or surface a clean
    // disconnected state) instead of looping on the dead entry forever.
    if matches!(conn.child.try_wait(), Ok(Some(_))) {
        guard.conns.remove(&key);
        return None;
    }
    Some(Arc::clone(&conn.sftp))
}

/// The **distinct project ids** with any pooled SSH connection currently live
/// (primary or any worker host). Evicts any whose ssh child has already exited
/// (same corpse-reaping as [`is_connected`]) so the background traffic sampler
/// never samples a dead ControlMaster. Order is unspecified. Traffic accounting
/// sums a project's hosts under one project bucket (plan §3.4), so this collapses
/// the composite keys back to project ids.
pub async fn connected_ids(pool: &RemotePoolState) -> Vec<String> {
    pool.lock().await.project_ids()
}

/// Whether a project's PRIMARY pooled SSH connection is live.
pub async fn is_connected(pool: &RemotePoolState, project_id: &str) -> bool {
    is_connected_host(pool, project_id, PRIMARY_HOST).await
}

/// Whether a specific `(project, host)` pooled SSH connection is live. Like
/// [`pooled_sftp`], this evicts a child that has already exited so read-only
/// observers never launch a fallback connection merely to discover it is offline.
pub async fn is_connected_host(pool: &RemotePoolState, project_id: &str, host_id: &str) -> bool {
    pool.lock().await.project_live(&conn_key(project_id, host_id))
}

/// The `(project_id, host_id)` pairs whose pooled SSH connection is currently live.
/// The per-host granular form of [`connected_ids`], for the frontend to reconcile
/// each lamp against reality. Evicts dead children like the others. Machine
/// connections are not listed ([`connected_machine_targets`]).
pub async fn connected_targets(pool: &RemotePoolState) -> Vec<(String, String)> {
    pool.lock().await.project_targets()
}

/// Tear down a pooled connection: gracefully close the SFTP session (sends
/// `SSH_FXP_CLOSE`, matching [`teardown_session`]) when we hold its only
/// reference, then kill the `ssh` child, which collapses the channel and the
/// ControlMaster it owned. If a file op is still borrowing the `Arc<Sftp>`, we
/// can't take ownership to `close()` it, so we drop our reference and let its own
/// `Drop` close the local side once that borrow finishes.
/// Also unlinks the control socket, and releases the standing dial authorization
/// [`connect_host`] took out — both paired one-for-one with the pool entry, so
/// they cannot outlive the connection they describe.
///
/// The socket matters because `child.kill()` is not `ssh -O exit`: the master dies
/// but leaves its `cm-<hash>` behind, and OpenSSH answers the *next* connection to
/// a stale socket with "ControlSocket … already exists, disabling multiplexing" —
/// after which every command that was supposed to ride one authenticated master
/// opens its own login instead. On a host with a saved password that is silent; on
/// a cluster login node it is a login per file read.
async fn teardown_pooled(conn: PooledRemote, leaving: Option<Leaving>) {
    // `_dial` is dropped with the rest of the struct at the end of this function,
    // releasing the standing authorization — the same thing that happens when a
    // dead entry is reaped without ever reaching here.
    let PooledRemote {
        spec: _,
        sftp,
        mut child,
        control_path,
        _dial,
    } = conn;
    match Arc::try_unwrap(sftp) {
        Ok(sftp) => {
            let _ = sftp.close().await;
        }
        Err(arc) => drop(arc),
    }
    // The master's port forwards end with its connection (`ssh -O cancel` needs
    // the master, so before the client goes). Blocking: off the async worker.
    // With `leaving` set and another pooled connection on the same master
    // (`Leaving::shared`: a project's or a machine connection), only what this
    // connection alone owned ends: a forward another connection still uses on
    // that machine stays.
    if let Some(path) = control_path.clone() {
        let _ = tokio::task::spawn_blocking(move || match leaving {
            Some(l) => crate::services::port_forward::close_for_connection(&path, &l.project, &l.host, l.shared),
            None => crate::services::port_forward::close_for_master(&path),
        })
        .await;
    }
    let _ = child.kill().await;
    // The socket is NOT this entry's to delete just because this entry is going
    // away, and both halves of that sentence were once wrong here.
    //
    // It is keyed by *SSH target* (`cm-%C` hashes user/host/port) while the pool
    // is keyed by `(project, host)`, so several pooled entries — four projects on
    // one lab machine, a worker shared by two of them — name the same file. It
    // also outlives the child we just killed: with `ControlMaster=auto` +
    // `ControlPersist`, `ssh` forks a *separate* backgrounded master (`ssh: …
    // [mux]`, reparented to init) and the client we own is merely its first
    // channel. So an unconditional unlink here deleted a live master's socket and
    // left the master itself running, unreachable — every later `ssh` to that
    // host (a shell tab, git, sync) then found no socket, opened its own login,
    // and asked for the key passphrase on a project whose lamp was green.
    //
    // Ask the master instead. Nothing listening ⇒ a genuine leftover (the master
    // was killed by signal / a crash), which is what the unlink is for; a master
    // that answers is left alone and cleans up its own socket when it exits.
    #[cfg(not(target_os = "windows"))]
    if let Some(path) = control_path {
        // `ssh -O check` is a process spawn, so it goes off the async worker.
        let _ = tokio::task::spawn_blocking(move || {
            if !crate::services::ssh_exec::control_master_alive(&path) {
                let _ = std::fs::remove_file(&path);
            }
        })
        .await;
    }
    #[cfg(target_os = "windows")]
    let _ = control_path;
}

/// Gracefully close a freshly-opened, not-yet-pooled session (the lost-race path
/// in [`connect`]). Here we still own the `Sftp` outright, so the consuming
/// `Sftp::close` can run before the child is killed.
async fn teardown_session(sftp: Sftp, mut child: Child) {
    let _ = sftp.close().await;
    let _ = child.kill().await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn spec() -> RemoteSpec {
        RemoteSpec {
            user: Some("alice".to_string()),
            host: "host.example".to_string(),
            port: None,
            remote_path: "/srv/project".to_string(),
            openvpn: None,
            auto_connect: None,
            key_auth: None,
            persist_sessions: None,
            agent_dir: None,
            vm: None,
            remote_only: None,
            label: None,
            extra: HashMap::new(),
        }
    }

    /// A `projects.json` entry, optionally remote (its spec mirrored into
    /// `extra["remote"]` exactly as `commands::projects::project_extra` does).
    fn entry(id: &str, directory: Option<&str>, remote: Option<RemoteSpec>) -> ProjectEntry {
        let mut extra = HashMap::new();
        if let Some(d) = directory {
            extra.insert(
                "directory".to_string(),
                serde_json::Value::String(d.to_string()),
            );
        }
        if let Some(r) = remote {
            extra.insert("remote".to_string(), serde_json::to_value(&r).unwrap());
        }
        ProjectEntry {
            id: id.to_string(),
            name: id.to_string(),
            status: "active".to_string(),
            position: 0,
            local_file: format!("/state/{id}.json"),
            extra,
        }
    }

    #[test]
    fn the_registry_reads_empty_when_absent_and_fails_when_corrupt() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("projects.json");
        let list = projects_at(&path).expect("an absent registry is empty");
        assert!(list.is_empty());
        assert_eq!(entry_in(&list, "p1").unwrap_err(), "project 'p1' not found");

        std::fs::write(&path, b"{ not json").unwrap();
        assert!(projects_at(&path).is_err(), "a corrupt registry is an error, never an empty list");
    }

    #[test]
    fn the_registry_drops_reserved_ids_and_finds_an_entry() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("projects.json");
        let record = |id: &str| serde_json::to_value(entry(id, Some("/p"), None)).unwrap();
        std::fs::write(&path, serde_json::to_vec(&vec![record("root"), record("p1")]).unwrap()).unwrap();
        let list = projects_at(&path).unwrap();
        assert_eq!(list.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["p1"]);
        assert_eq!(entry_in(&list, "p1").unwrap().id, "p1");
        assert!(entry_in(&list, "root").is_err());
    }

    /// A rewrite of the same length right after a read is seen: the stamp
    /// (mtime on a coarse clock, length) did not move, so a fresh file is
    /// never served from the cache.
    #[test]
    fn a_same_length_rewrite_is_seen_at_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("projects.json");
        let write = |id: &str| {
            let record = serde_json::to_value(entry(id, Some("/p"), None)).unwrap();
            std::fs::write(&path, serde_json::to_vec(&vec![record]).unwrap()).unwrap();
        };
        write("aaaa");
        assert_eq!(projects_at(&path).unwrap()[0].id, "aaaa");
        write("bbbb");
        assert_eq!(projects_at(&path).unwrap()[0].id, "bbbb");
    }

    #[test]
    fn authorized_sftp_target_must_match_the_opened_connection() {
        let original = spec();
        let mut changed = original.clone();
        assert!(same_sftp_target(&original, &changed));
        changed.port = Some(original.port.unwrap_or(22));
        assert!(same_sftp_target(&original, &changed));
        changed.host.push_str("-other");
        assert!(!same_sftp_target(&original, &changed));
        changed = original.clone();
        changed.user = Some("other".into());
        assert!(!same_sftp_target(&original, &changed));
        changed = original.clone();
        changed.port = Some(2223);
        assert!(!same_sftp_target(&original, &changed));
        changed = original.clone();
        changed.remote_path.push_str("-other");
        assert!(!same_sftp_target(&original, &changed));
    }

    #[test]
    fn spec_from_entry_some_for_remote_project() {
        let e = entry("p1", Some("/state/remote-projects/p1"), Some(spec()));
        let resolved = spec_from_entry(&e).expect("remote entry resolves a spec");
        assert_eq!(resolved.host, "host.example");
        assert_eq!(resolved.remote_path, "/srv/project");
    }

    #[test]
    fn spec_from_entry_none_for_local_project() {
        let e = entry("p1", Some(concat!("/home/u/", crate::app_slug!(), "/projects/alpha")), None);
        assert!(spec_from_entry(&e).is_none());
    }

    #[test]
    fn entry_directory_reads_extra() {
        let e = entry("p1", Some("/some/dir"), None);
        assert_eq!(entry_directory(&e), Some("/some/dir"));
        let e2 = entry("p2", None, None);
        assert_eq!(entry_directory(&e2), None);
    }

    fn compute_host(id: &str, host: &str) -> ComputeHost {
        ComputeHost {
            id: id.to_string(),
            sync_code: true,
            pull_outputs: false,
            shared_fs: false,
            spec: RemoteSpec {
                user: Some("alice".to_string()),
                host: host.to_string(),
                port: None,
                remote_path: "/srv/worker".to_string(),
                openvpn: None,
                auto_connect: None,
                key_auth: None,
                persist_sessions: None,
                agent_dir: None,
                vm: None,
                remote_only: None,
                label: None,
                extra: HashMap::new(),
            },
        }
    }

    #[test]
    fn a_master_is_shared_while_another_pooled_connection_rides_its_socket() {
        let a = std::env::temp_dir().join("cm-a");
        let b = std::env::temp_dir().join("cm-b");
        assert!(master_shared([Some(b.as_path()), Some(a.as_path())], &a));
        assert!(!master_shared([Some(b.as_path()), None], &a), "another socket, or none, does not count");
        assert!(!master_shared(std::iter::empty(), &a), "nobody left");
        let key = conn_key("p1", "h1");
        assert_eq!((project_of_key(&key), host_of_key(&key)), ("p1", "h1"));
        assert_eq!(host_of_key("no-separator"), "");
    }

    #[test]
    fn conn_key_is_unique_per_host() {
        let a = conn_key("p1", PRIMARY_HOST);
        let b = conn_key("p1", "h1");
        let c = conn_key("p2", "h1");
        assert_ne!(a, b);
        assert_ne!(b, c);
        assert_ne!(a, c);
        // The project id is recoverable from the composite key.
        assert_eq!(project_of_key(&a), "p1");
        assert_eq!(project_of_key(&b), "p1");
        assert_eq!(project_of_key(&c), "p2");
    }

    #[test]
    fn compute_hosts_from_entry_parses_mirror() {
        let mut e = entry("p1", Some("/state/p1"), Some(spec()));
        e.extra.insert(
            "compute_hosts".to_string(),
            serde_json::to_value(vec![compute_host("h1", "gpu-2.example")]).unwrap(),
        );
        let hosts = compute_hosts_from_entry(&e);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].id, "h1");
        assert_eq!(hosts[0].spec.host, "gpu-2.example");
        assert!(hosts[0].sync_code); // serde default_true survives a round trip
    }

    /// The local copy of each posture, over a tempdir state: an explicit
    /// mirror wins, else the default under the state dir; a remote-only or VM
    /// project (whatever stale `mirror` it carries) and a local project have
    /// none. Nothing is created.
    #[test]
    fn local_copy_in_resolves_per_posture() {
        let state = tempfile::tempdir().unwrap();
        let explicit = state.path().join("chosen").join("p1");
        let mut with_mirror = entry("p1", Some("/state/p1"), Some(spec()));
        with_mirror
            .extra
            .insert("mirror".to_string(), serde_json::Value::String(explicit.to_string_lossy().into_owned()));
        assert_eq!(local_copy_in(&with_mirror, state.path()), Some(explicit));

        let default = entry("p2", Some("/state/p2"), Some(spec()));
        assert_eq!(
            local_copy_in(&default, state.path()),
            Some(crate::services::remote_sync::default_mirror_dir_in(state.path(), "p2"))
        );

        let remote_only = RemoteSpec { remote_only: Some(true), ..spec() };
        let mut pinned = entry("p3", Some("/state/p3"), Some(remote_only));
        pinned.extra.insert("mirror".to_string(), serde_json::Value::String("/stale/mirror".into()));
        assert_eq!(local_copy_in(&pinned, state.path()), None);

        let vm = RemoteSpec { vm: Some(true), ..spec() };
        assert_eq!(local_copy_in(&entry("p4", Some("/state/p4"), Some(vm)), state.path()), None);
        // A VM's `vm` outranks a stray `remote_only: false`: still no mirror.
        let unpinned_vm = RemoteSpec { vm: Some(true), remote_only: Some(false), ..spec() };
        assert_eq!(local_copy_in(&entry("p6", Some("/state/p6"), Some(unpinned_vm)), state.path()), None);

        assert_eq!(local_copy_in(&entry("p5", Some("/work/p5"), None), state.path()), None);

        // A spec that does not parse is still a remote entry with a mirror,
        // the answer `mirror_dir_opt` gives by id.
        let mut odd = entry("p6", Some("/state/p6"), None);
        odd.extra.insert("remote".to_string(), serde_json::json!({ "host": "h" }));
        assert_eq!(
            local_copy_in(&odd, state.path()),
            Some(crate::services::remote_sync::default_mirror_dir_in(state.path(), "p6"))
        );
        assert!(std::fs::read_dir(state.path()).unwrap().next().is_none(), "a pure resolver");
    }

    /// Only a plain Remote project's primary connect mints the mirror: a worker
    /// never owns one, and a remote-only or VM project has none.
    #[test]
    fn only_a_plain_primary_connect_mints_the_mirror() {
        assert!(mints_mirror(&spec(), PRIMARY_HOST));
        assert!(!mints_mirror(&spec(), "h1"));
        let remote_only = RemoteSpec { remote_only: Some(true), ..spec() };
        assert!(!mints_mirror(&remote_only, PRIMARY_HOST));
        let vm = RemoteSpec { vm: Some(true), ..spec() };
        assert!(!mints_mirror(&vm, PRIMARY_HOST));
    }

    #[test]
    fn the_refusal_carries_the_sentinel() {
        let msg = remote_only_refusal("no local copy");
        assert_eq!(msg, concat!(crate::app_upper!(), "_REMOTE_ONLY: no local copy"));
    }

    /// A worker's `remote_only` is meaningless and never read: the hosts parse
    /// with it dropped, so only the primary spec decides the posture.
    #[test]
    fn a_worker_ignores_the_remote_only_flag() {
        let mut host = serde_json::to_value(compute_host("h1", "gpu-2.example")).unwrap();
        host["remote_only"] = serde_json::Value::Bool(true);
        let hosts = compute_hosts_from_value(&serde_json::json!([host]));
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].spec.remote_only, None);
        assert!(!hosts[0].spec.is_remote_only());
        assert!(!hosts[0].spec.extra.contains_key("remote_only"));
    }

    #[test]
    fn compute_hosts_from_entry_empty_when_absent() {
        let e = entry("p1", Some("/state/p1"), Some(spec()));
        assert!(compute_hosts_from_entry(&e).is_empty());
    }

    #[test]
    fn value_helpers_read_a_raw_record_like_the_entry_ones() {
        let spec_value = serde_json::to_value(spec()).unwrap();
        let resolved = spec_from_value(&spec_value).expect("a spec value parses");
        assert_eq!(resolved.host, "host.example");
        assert!(spec_from_value(&serde_json::Value::Null).is_none());
        assert!(spec_from_value(&serde_json::json!({"host": 7})).is_none());

        let hosts_value = serde_json::to_value(vec![compute_host("h1", "gpu-2.example")]).unwrap();
        let hosts = compute_hosts_from_value(&hosts_value);
        assert_eq!(hosts.len(), 1);
        assert_eq!(hosts[0].id, "h1");
        assert!(compute_hosts_from_value(&serde_json::json!("not a list")).is_empty());
        assert!(compute_hosts_from_value(&serde_json::Value::Null).is_empty());
    }

    #[test]
    fn display_label_falls_back_to_host() {
        let mut h = compute_host("h1", "gpu-2.example");
        assert_eq!(h.display_label(), "gpu-2.example");
        h.spec.label = Some("trainer".to_string());
        assert_eq!(h.display_label(), "trainer");
    }

    #[test]
    fn new_pool_starts_empty() {
        let pool = new_pool();
        // The pool is async-locked; a blocking check here is fine in a sync test
        // since nothing else holds the lock.
        let guard = pool.try_lock().expect("uncontended");
        assert!(guard.conns.is_empty());
        assert!(guard.machines.is_empty());
    }

    // ── Machine connections ────────────────────────────────────────────────

    /// A pool entry without an ssh child or SFTP session.
    struct Fake {
        alive: bool,
        path: Option<std::path::PathBuf>,
        spec: RemoteSpec,
        _dial: Option<crate::services::ssh_common::UserDial>,
    }

    impl PoolEntry for Fake {
        fn exited(&mut self) -> bool {
            !self.alive
        }
        fn control_path(&self) -> Option<&std::path::Path> {
            self.path.as_deref()
        }
        fn spec(&self) -> &RemoteSpec {
            &self.spec
        }
    }

    fn fake(host: &str, path: Option<&std::path::Path>) -> Fake {
        Fake {
            alive: true,
            path: path.map(std::path::Path::to_path_buf),
            spec: RemoteSpec { host: host.to_string(), ..spec() },
            _dial: None,
        }
    }

    fn machine(id: &str, host: &str, auto_connect: Option<bool>) -> crate::schema::GlobalMachine {
        crate::schema::GlobalMachine {
            id: id.to_string(),
            user: Some("alice".to_string()),
            host: host.to_string(),
            port: Some(2222),
            label: Some("gpu box".to_string()),
            auto_connect,
        }
    }

    /// The target key `machine("…", host, …)` has.
    fn machine_key(host: &str) -> String {
        crate::services::ssh_common::target_key(Some("alice"), host, Some(2222))
    }

    /// A settings value with one host-bound runtime naming `key`.
    fn naming(key: &str) -> serde_json::Value {
        serde_json::json!({ "local_runtimes": [
            { "id": "rt-1", "kind": "openai_compat", "host": key, "remote_port": 8000 }
        ] })
    }

    #[test]
    fn a_machine_connection_key_never_names_a_project_connection() {
        let ids = ["m1", "primary", "", "a\u{1}b"];
        for id in ids {
            let key = machine_conn_key(id);
            for project in ["p1", "", "machine", "m1"] {
                for host in [PRIMARY_HOST, "h1", "m1", "machine"] {
                    assert_ne!(key, conn_key(project, host), "{id:?} vs ({project:?}, {host:?})");
                    assert_ne!(conn_rider(&key), conn_rider(&conn_key(project, host)));
                }
            }
        }
        assert_eq!(conn_rider(&machine_conn_key("m1")), (String::new(), "machine\u{1}m1".to_string()));
        assert_eq!(conn_rider(&conn_key("p1", "h1")), ("p1".to_string(), "h1".to_string()));
        assert_ne!(machine_conn_key("m1"), machine_conn_key("m2"));
    }

    #[test]
    fn the_unattended_eligibility_table() {
        // (auto_connect, named by a runtime, HPC-tagged) → eligible
        let rows = [
            (Some(true), true, false, true),
            (Some(true), true, true, false),
            (Some(true), false, false, false),
            (Some(true), false, true, false),
            (Some(false), true, false, false),
            (None, true, false, false),
            (None, false, false, false),
            (Some(false), true, true, false),
        ];
        for (auto, named, hpc, want) in rows {
            assert_eq!(machine_auto_eligible(auto, named, hpc), want, "{auto:?} {named} {hpc}");
        }
    }

    #[test]
    fn only_a_well_formed_host_bound_runtime_names_a_machine() {
        let key = machine_key("gpu.example");
        assert!(runtime_names_target(&naming(&key), &key));
        assert!(!runtime_names_target(&naming(&key), &machine_key("other.example")));
        let settings = serde_json::json!({ "local_runtimes": [
            // A runtime on this computer: typed, with an address.
            { "id": "rt-a", "kind": "lmstudio", "base_url": "http://127.0.0.1:1234" },
            // Both an address and a host: invalid, never dialled.
            { "id": "rt-b", "kind": "openai_compat", "base_url": "http://127.0.0.1:1", "host": key, "remote_port": 8000 },
            // Malformed: no id, a blank id, port 0, a port out of range, a
            // numeric host, not an object at all.
            { "kind": "openai_compat", "host": key, "remote_port": 8000 },
            { "id": " ", "kind": "openai_compat", "host": key, "remote_port": 8000 },
            { "id": "rt-c", "kind": "openai_compat", "host": key, "remote_port": 0 },
            { "id": "rt-d", "kind": "openai_compat", "host": key, "remote_port": 70000 },
            { "id": "rt-e", "kind": "openai_compat", "host": 7, "remote_port": 8000 },
            "rt-f",
            null
        ] });
        assert!(!runtime_names_target(&settings, &key));
        assert!(!runtime_names_target(&serde_json::json!({}), &key), "no runtimes");
        assert!(!runtime_names_target(&serde_json::json!({ "local_runtimes": "x" }), &key));
        // A null `base_url` is no address: the entry is host-bound.
        let with_null = serde_json::json!({ "local_runtimes": [
            { "id": "rt-g", "kind": "openai_compat", "base_url": null, "host": key, "remote_port": 8000 }
        ] });
        assert!(runtime_names_target(&with_null, &key));
    }

    #[test]
    fn the_hpc_tag_is_read_fail_closed() {
        let key = machine_key("login.example");
        assert!(!hpc_tagged_in(&serde_json::json!({}), &key));
        assert!(!hpc_tagged_in(&serde_json::json!({ "hpc_hosts": null }), &key));
        assert!(!hpc_tagged_in(&serde_json::json!({ "hpc_hosts": { &key: false } }), &key));
        assert!(!hpc_tagged_in(&serde_json::json!({ "hpc_hosts": { "other@x:22": true } }), &key));
        assert!(hpc_tagged_in(&serde_json::json!({ "hpc_hosts": { &key: true } }), &key));
        assert!(hpc_tagged_in(&serde_json::json!({ "hpc_hosts": { &key: "yes" } }), &key), "not false is tagged");
        assert!(hpc_tagged_in(&serde_json::json!({ "hpc_hosts": ["x"] }), &key), "malformed is tagged");
    }

    /// An unknown id is refused before any ssh, whoever asks; the spec opened
    /// is the registry's, never a caller's.
    #[test]
    fn the_address_comes_from_the_registry_and_an_unknown_id_is_refused() {
        for dial in [MachineDial::Click, MachineDial::Unattended] {
            assert_eq!(plan_machine_connect(None, Some(&serde_json::json!({})), dial).unwrap_err(), MACHINE_UNKNOWN);
        }
        let m = machine("m1", "gpu.example", None);
        let spec = plan_machine_connect(Some(&m), None, MachineDial::Click).expect("a click needs no arming");
        assert_eq!((spec.user.as_deref(), spec.host.as_str(), spec.port), (Some("alice"), "gpu.example", Some(2222)));
        assert_eq!(spec.remote_path, "", "a machine has no project folder");
        assert_eq!(spec.label.as_deref(), Some("gpu box"));
        assert!(!spec.is_remote_only() && spec.vm.is_none());
    }

    #[test]
    fn the_unattended_path_needs_an_armed_named_untagged_machine() {
        let key = machine_key("gpu.example");
        let armed = machine("m1", "gpu.example", Some(true));
        let plan = |m: &crate::schema::GlobalMachine, s: Option<&serde_json::Value>| {
            plan_machine_connect(Some(m), s, MachineDial::Unattended)
        };
        assert!(plan(&armed, Some(&naming(&key))).is_ok());

        // Not armed, or armed for nothing.
        let off = machine("m1", "gpu.example", None);
        assert_eq!(plan(&off, Some(&naming(&key))).unwrap_err(), MACHINE_NOT_ARMED);
        let disarmed = machine("m1", "gpu.example", Some(false));
        assert_eq!(plan(&disarmed, Some(&naming(&key))).unwrap_err(), MACHINE_NOT_ARMED);
        assert_eq!(plan(&armed, Some(&serde_json::json!({}))).unwrap_err(), MACHINE_NOT_ARMED);
        assert_eq!(plan(&armed, Some(&naming(&machine_key("other.example")))).unwrap_err(), MACHINE_NOT_ARMED);
        assert_eq!(plan(&armed, None).unwrap_err(), MACHINE_NOT_ARMED, "unreadable settings arm nothing");

        // Tagged HPC: refused with the guard sentinel the frontend reads.
        let mut tagged = naming(&key);
        tagged["hpc_hosts"] = serde_json::json!({ &key: true });
        let err = plan(&armed, Some(&tagged)).unwrap_err();
        assert_eq!(err, crate::services::hpc_mode::guard_error_for("connect", &key));
        // A click on the same tagged machine is allowed.
        assert!(plan_machine_connect(Some(&armed), Some(&tagged), MachineDial::Click).is_ok());
    }

    /// The unattended connect declares no gesture, so the master builders it
    /// reaches see the ambient (background) intent and `authorize_dial`
    /// refuses a tagged target there too. Every master-owning builder carries
    /// the check, whichever secret is tried.
    #[test]
    fn the_master_builders_refuse_a_background_dial_to_a_tagged_host() {
        let src = include_str!("remote/ssh_common.rs");
        for builder in ["ssh_master_base_args", "ssh_password_master_base_args", "ssh_passphrase_master_base_args"] {
            let at = src.find(&format!("pub fn {builder}(")).unwrap_or_else(|| panic!("{builder}"));
            let body = &src[at..];
            let body = &body[..body.find("\n}\n").expect("end of fn")];
            let check = body.find("authorize_dial(user, host, port, ambient_intent(user, host, port))?");
            let target = body.find("ssh_target(user, host)");
            assert!(check.is_some_and(|c| target.is_some_and(|t| c < t)), "{builder} must authorize before building");
        }
        // Only the click takes a gesture in `connect_machine`.
        let own = include_str!("remote.rs");
        let at = own.find("pub async fn connect_machine(").unwrap();
        let body = &own[at..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert_eq!(body.matches("user_dial(").count(), 1);
        assert!(body.contains("(dial == MachineDial::Click)\n        .then(|| crate::services::ssh_common::user_dial("));
        assert!(body.contains("MachineDial::Unattended => Login::SavedOnly"));
        // An unauthorized target reads as background.
        let key_host = "unattended-probe.invalid";
        assert_eq!(
            crate::services::ssh_common::ambient_intent(&Some("alice".into()), key_host, Some(2222)),
            crate::services::ssh_common::DialIntent::Background
        );
    }

    #[test]
    fn machine_connections_are_invisible_to_the_project_readers() {
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("cm-shared");
        std::fs::write(&sock, b"").unwrap();
        let mut pool: RemotePool<Fake> = RemotePool::default();
        pool.machines.insert("m1".into(), fake("gpu.example", Some(&sock)));
        assert!(pool.project_targets().is_empty());
        assert!(pool.project_ids().is_empty());
        assert!(!pool.project_live(&conn_key("m1", PRIMARY_HOST)));
        assert!(!pool.project_live("m1"));
        assert_eq!(pool.machine_ids(), ["m1"]);
        assert!(pool.machine_live("m1"));

        pool.conns.insert(conn_key("p1", PRIMARY_HOST), fake("gpu.example", Some(&sock)));
        assert_eq!(pool.project_targets(), [("p1".to_string(), PRIMARY_HOST.to_string())]);
        assert_eq!(pool.project_ids(), ["p1"]);
        assert_eq!(pool.machine_ids(), ["m1"], "a project connection is not a machine's");
        assert!(!pool.machine_live("p1"));
    }

    #[test]
    fn dead_machine_connections_are_reaped() {
        let mut pool: RemotePool<Fake> = RemotePool::default();
        pool.machines.insert("m1".into(), Fake { alive: false, ..fake("a.example", None) });
        pool.machines.insert("m2".into(), fake("b.example", None));
        assert_eq!(pool.machine_ids(), ["m2"]);
        pool.machines.insert("m3".into(), Fake { alive: false, ..fake("c.example", None) });
        assert!(!pool.machine_live("m3"));
        assert!(!pool.machines.contains_key("m3"));
    }

    #[test]
    fn a_live_target_is_found_in_either_map_project_first() {
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("cm-gpu");
        std::fs::write(&sock, b"").unwrap();
        let gpu = crate::services::ssh_common::target_key(Some("alice"), "gpu.example", None);
        let mut pool: RemotePool<Fake> = RemotePool::default();
        assert!(pool.live_target(&gpu).is_none());

        pool.machines.insert("m1".into(), fake("gpu.example", Some(&sock)));
        let hit = pool.live_target(&gpu).expect("the machine's connection");
        assert_eq!((hit.conn_key.as_str(), hit.control_path.as_path()), (machine_conn_key("m1").as_str(), sock.as_path()));
        assert_eq!(hit.spec.host, "gpu.example");
        // Case and an explicit port 22 are the same target.
        assert!(pool.live_target(&crate::services::ssh_common::target_key(Some("alice"), "GPU.example", Some(22))).is_some());
        assert!(pool.live_target(&crate::services::ssh_common::target_key(Some("bob"), "gpu.example", None)).is_none());

        pool.conns.insert(conn_key("p1", PRIMARY_HOST), fake("gpu.example", Some(&sock)));
        assert_eq!(pool.live_target(&gpu).unwrap().conn_key, conn_key("p1", PRIMARY_HOST), "project first");

        // A dead project entry is reaped and the machine answers again.
        pool.conns.get_mut(&conn_key("p1", PRIMARY_HOST)).unwrap().alive = false;
        assert_eq!(pool.live_target(&gpu).unwrap().conn_key, machine_conn_key("m1"));
        assert!(pool.conns.is_empty());

        // No socket recorded, or none on disk: no master to forward over.
        pool.machines.insert("m1".into(), fake("gpu.example", None));
        assert!(pool.live_target(&gpu).is_none());
        pool.machines.insert("m1".into(), fake("gpu.example", Some(&dir.path().join("gone"))));
        assert!(pool.live_target(&gpu).is_none());
    }

    /// The teardown's "another connection rides this master" counts machine
    /// connections, both ways round.
    #[test]
    fn a_shared_master_counts_machine_connections_both_ways() {
        let a = std::env::temp_dir().join("cm-a");
        let b = std::env::temp_dir().join("cm-b");
        let mut pool: RemotePool<Fake> = RemotePool::default();
        pool.conns.insert(conn_key("p1", PRIMARY_HOST), fake("a.example", Some(&a)));
        pool.machines.insert("m1".into(), fake("a.example", Some(&a)));
        pool.machines.insert("m2".into(), fake("b.example", Some(&b)));

        // The project leaves while the machine rides its master.
        let (_, leaving) = pool.take_project(&conn_key("p1", PRIMARY_HOST)).unwrap();
        assert!(leaving.shared);
        assert_eq!((leaving.project.as_str(), leaving.host.as_str()), ("p1", PRIMARY_HOST));

        // The machine leaves while a project rides its master.
        pool.conns.insert(conn_key("p2", "h1"), fake("a.example", Some(&a)));
        let (_, leaving) = pool.take_machine("m1").unwrap();
        assert!(leaving.shared);
        assert_eq!(conn_rider(&machine_conn_key("m1")), (leaving.project.clone(), leaving.host.clone()));

        // Nobody else on `b`.
        let (_, leaving) = pool.take_machine("m2").unwrap();
        assert!(!leaving.shared);
        assert!(pool.take_machine("m2").is_none());

        // A project's own connections do not count for each other.
        pool.conns.insert(conn_key("p2", PRIMARY_HOST), fake("a.example", Some(&a)));
        let gone = pool.take_project_all("p2");
        assert_eq!(gone.len(), 2);
        assert!(gone.iter().all(|(_, l)| !l.shared));
        // …but a machine on the master does.
        pool.conns.insert(conn_key("p3", PRIMARY_HOST), fake("a.example", Some(&a)));
        pool.machines.insert("m3".into(), fake("a.example", Some(&a)));
        assert!(pool.take_project_all("p3").iter().all(|(_, l)| l.shared));
    }

    /// The standing dial authorization lives in the entry: taking it out of the
    /// pool and dropping it releases the authorization.
    #[test]
    fn a_machine_teardown_releases_the_dial_authorization() {
        use crate::services::ssh_common::{ambient_intent, user_dial, DialIntent};
        let (user, host, port) = (Some("alice".to_string()), "dial-release.invalid", Some(2222));
        let mut pool: RemotePool<Fake> = RemotePool::default();
        pool.machines.insert(
            "m1".into(),
            Fake { _dial: Some(user_dial(&user, host, port)), ..fake(host, None) },
        );
        assert_eq!(ambient_intent(&user, host, port), DialIntent::UserInitiated);
        let (conn, _) = pool.take_machine("m1").unwrap();
        drop(conn);
        assert_eq!(ambient_intent(&user, host, port), DialIntent::Background);

        // A reaped dead entry releases it too.
        pool.machines.insert(
            "m1".into(),
            Fake { _dial: Some(user_dial(&user, host, port)), alive: false, ..fake(host, None) },
        );
        assert!(pool.machine_ids().is_empty());
        assert_eq!(ambient_intent(&user, host, port), DialIntent::Background);
        // And the real teardown destructures the field so it drops with it.
        let own = include_str!("remote.rs");
        let at = own.find("async fn teardown_pooled(").unwrap();
        assert!(own[at..at + 900].contains("_dial,"), "teardown_pooled takes the dial guard apart with the entry");
    }

    #[test]
    fn quit_drains_both_maps() {
        let mut pool: RemotePool<Fake> = RemotePool::default();
        pool.conns.insert(conn_key("p1", PRIMARY_HOST), fake("a.example", None));
        pool.machines.insert("m1".into(), fake("b.example", None));
        pool.machines.insert("m2".into(), fake("c.example", None));
        assert_eq!(pool.drain_all().len(), 3);
        assert!(pool.conns.is_empty() && pool.machines.is_empty());
        // `disconnect_all` is the drain the quit path calls.
        let own = include_str!("remote.rs");
        let at = own.find("pub async fn disconnect_all(").unwrap();
        assert!(own[at..at + 300].contains(".drain_all()"));
    }

    #[test]
    fn a_connect_sees_missing_dead_lost_and_live_entries() {
        let dir = tempfile::tempdir().unwrap();
        let sock = dir.path().join("cm-live");
        std::fs::write(&sock, b"").unwrap();
        let slot = Slot::Machine("m1".into());
        let mut pool: RemotePool<Fake> = RemotePool::default();
        assert_eq!(pool.slot_state(&slot), SlotState::Empty);
        pool.machines.insert("m1".into(), Fake { alive: false, ..fake("a.example", Some(&sock)) });
        assert_eq!(pool.slot_state(&slot), SlotState::Empty);
        assert!(pool.machines.is_empty(), "the dead entry was reaped");
        pool.machines.insert("m1".into(), fake("a.example", Some(&dir.path().join("gone"))));
        assert_eq!(pool.slot_state(&slot), SlotState::SocketLost);
        pool.machines.insert("m1".into(), fake("a.example", Some(&sock)));
        assert_eq!(pool.slot_state(&slot), SlotState::Live);
        // The same id as a project key is another slot.
        assert_eq!(pool.slot_state(&Slot::Project("m1".into())), SlotState::Empty);
    }
}
