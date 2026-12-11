//! The tunnel of a runtime on a connected machine
//! (`docs/remote_runtime_chat_plan_part1.md` step 1d; plan decisions 4 to 9).
//!
//! * [`open`] forwards the server's port on the machine's loopback to the
//!   runtime's private socket here, over the machine's live master and only
//!   after the remote owner check accepted whoever listens there. Nobody
//!   listening, another account, an unreadable owner: no forward, and any
//!   forward the runtime had is cancelled. The live connection always comes
//!   from the pool by the record's target key, never from a caller's spec.
//! * [`status`] and [`host_target`] read the `port_forward` registry row and
//!   ask its master (`ssh -O check`, nothing else is spawned): a row whose
//!   socket file is gone or is not a socket, or whose master is dead or
//!   replaced, counts as no row.
//! * [`checked_target`] is [`host_target`] for the app's own requests, which
//!   carry the key: it reruns the owner check when the last accepted one is
//!   older than [`OWNER_CHECK_EVERY`], and a refusal closes the forward.
//! * The **wanted** map remembers the runtimes whose tunnel was opened in this
//!   app session and their owners; it outlives a dead master's registry row,
//!   so [`reopen_for_target`] brings the tunnel back when the machine's
//!   connection returns (U14), the owner check first. It is empty at launch:
//!   nothing here opens anything at launch. Disconnect ([`close`]), the
//!   runtime's removal ([`on_removed`]) and the last owner's end
//!   ([`owner_gone`]) clear an entry.
//! * The **last listing** of each runtime (models, windows, routes, time) is
//!   kept in `<state_dir>/runtime-listings.json` so the + menu shows it with
//!   nothing dialled ([`last_listing`]); it goes with the record.
//!
//! Owners: a tab is its PTY id (the form `port_forward::close_for_tab`
//! releases); Add, Probe and Connect tunnel take [`runtime_owner`].
//!
//! AppHandle-free: everything that touches ssh goes through [`Env`], which the
//! tests fake; the process-wide state is a [`Session`] the tests make fresh.

use std::collections::{BTreeMap, BTreeSet};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use app_core::sync::LockExt;
use serde::{Deserialize, Serialize};

use super::host_bound::HostState;
use super::host_note::{self, HostRefusalNote};
use super::remote_owner::OwnerRefusal;
use super::{RuntimeModel, RuntimeRecord};
use crate::services::port_forward::{self, PortForwardError, RuntimeRow};
use crate::services::remote::LiveTarget;

/// The record is not a runtime on a connected machine: it has no tunnel.
pub const NOT_HOST_BOUND: &str = "local_runtime_not_host_bound";

/// The owner Add, Probe and Connect tunnel take for runtime `id`; Disconnect,
/// the runtime's removal and quit release it.
pub fn runtime_owner(id: &str) -> String {
    format!("runtime:{id}")
}

/// What the master on a control socket answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Master {
    Dead,
    /// Answering; its pid when `-O check` printed one.
    Alive(Option<u32>),
}

/// Everything the tunnel needs of ssh and the forward registry: the real
/// thing is [`Real`]; tests record calls instead.
pub trait Env {
    /// This desktop can forward (`port_forward::SUPPORTED`).
    fn supported(&self) -> bool;
    /// `ssh -O check` on `control_path`.
    fn master(&self, control_path: &Path) -> Master;
    /// The remote owner check over `live`'s master (`remote_owner::check_on`).
    fn check_owner(&self, live: &LiveTarget, port: u16, named_uid: Option<u32>) -> Result<IpAddr, OwnerRefusal>;
    /// `port_forward::open_runtime` over `live`.
    fn open_forward(&self, live: &LiveTarget, runtime_id: &str, owner: &str, remote: IpAddr, remote_port: u16) -> Result<RuntimeRow, PortForwardError>;
    /// `port_forward::row_for_runtime`.
    fn row(&self, runtime_id: &str) -> Option<RuntimeRow>;
    /// `port_forward::close_runtime`.
    fn close_runtime(&self, runtime_id: &str) -> bool;
    /// Whether `path` is a Unix socket (no link followed).
    fn is_socket(&self, path: &Path) -> bool;
}

/// The real [`Env`]: ssh, the process-wide forward registry, the disk.
pub struct Real;

impl Env for Real {
    fn supported(&self) -> bool {
        port_forward::SUPPORTED
    }

    fn master(&self, control_path: &Path) -> Master {
        use port_forward::Mux;
        match port_forward::SshMux.master_pid(control_path) {
            Some(pid) => Master::Alive(Some(pid)),
            None if port_forward::SshMux.alive(control_path) => Master::Alive(None),
            None => Master::Dead,
        }
    }

    fn check_owner(&self, live: &LiveTarget, port: u16, named_uid: Option<u32>) -> Result<IpAddr, OwnerRefusal> {
        super::remote_owner::check_on(&live.spec, &live.control_path, port, named_uid)
    }

    fn open_forward(&self, live: &LiveTarget, runtime_id: &str, owner: &str, remote: IpAddr, remote_port: u16) -> Result<RuntimeRow, PortForwardError> {
        port_forward::open_runtime(&live.spec, live.control_path.clone(), &live.conn_key, runtime_id, owner, remote, remote_port).map(|opened| opened.row)
    }

    fn row(&self, runtime_id: &str) -> Option<RuntimeRow> {
        port_forward::row_for_runtime(runtime_id)
    }

    fn close_runtime(&self, runtime_id: &str) -> bool {
        port_forward::close_runtime(runtime_id)
    }

    fn is_socket(&self, path: &Path) -> bool {
        is_socket_file(path)
    }
}

/// Whether `path` is a Unix socket itself (a link to one is not). Never on a
/// system without them.
pub fn is_socket_file(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileTypeExt;
        std::fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_socket())
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        false
    }
}

// ── This app session's memory ──────────────────────────────────────────────

/// Why the last open of a runtime did not leave a tunnel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Refused {
    Listener,
    Unknown,
    Nobody,
    Disconnected,
}

/// What the last listing over the tunnel answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listed {
    Ok,
    /// 401: a key is needed (or the saved one is refused).
    NeedsKey,
    /// The server did not answer, or answered something that is no listing.
    Failed,
}

/// A runtime whose tunnel was opened in this app session.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Wanted {
    target_key: String,
    owners: BTreeSet<String>,
}

/// The tunnel's memory for one app session. In memory only: a fresh one at
/// launch, so nothing is wanted and nothing reopens before a gesture.
#[derive(Debug, Default)]
pub struct Session {
    wanted: BTreeMap<String, Wanted>,
    /// Runtime id → (its machine, why the last open left no tunnel).
    refused: BTreeMap<String, (String, Refused)>,
    listed: BTreeMap<String, Listed>,
    /// Runtime id → when the remote owner check last accepted the listener
    /// its open forward reaches ([`checked_target`]).
    checked: BTreeMap<String, Instant>,
}

impl Session {
    pub const fn new() -> Session {
        Session { wanted: BTreeMap::new(), refused: BTreeMap::new(), listed: BTreeMap::new(), checked: BTreeMap::new() }
    }

    /// Whether anything is remembered for the machine `target_key`.
    fn concerns(&self, target_key: &str) -> bool {
        self.wanted.values().any(|w| w.target_key == target_key) || self.refused.values().any(|(key, _)| key == target_key)
    }
}

/// The app's session. Empty at launch (`Session::new`).
static SESSION: Mutex<Session> = Mutex::new(Session::new());

/// The target key of `spec`'s machine.
fn key_of(spec: &crate::schema::project::RemoteSpec) -> String {
    crate::services::ssh_common::target_key(spec.user.as_deref(), &spec.host, spec.port)
}

/// Two readings of a master's pid are known to be different processes.
fn other_master(recorded: Option<u32>, now: Option<u32>) -> bool {
    matches!((recorded, now), (Some(a), Some(b)) if a != b)
}

// ── Open ───────────────────────────────────────────────────────────────────

/// Open runtime `record`'s tunnel for `owner` over `live`, the pool's live
/// connection to the record's machine (`remote::live_spec_for_target`; `None`
/// when there is none). Blocking. In order: an OS without forwarding is
/// `unsupported_os`; no live connection, one to another machine, or a master
/// that does not answer is `host_disconnected`; then the remote owner check —
/// another account is `listener_refused` (noted), an unreadable owner
/// `owner_unknown`, nobody listening `not_answering`, and each cancels any
/// forward the runtime had; an accepted owner gets the forward to the literal
/// it chose, and the state `ok`. `Err` is a forward ssh refused (its stderr),
/// or a record that has no tunnel.
pub fn open(record: &RuntimeRecord, owner: &str, live: Option<&LiveTarget>) -> Result<HostState, String> {
    open_in(&SESSION, &Real, record, owner, live)
}

/// [`open`] over `session` and `env`.
pub fn open_in(session: &Mutex<Session>, env: &dyn Env, record: &RuntimeRecord, owner: &str, live: Option<&LiveTarget>) -> Result<HostState, String> {
    let host = record.host.as_ref().ok_or_else(|| NOT_HOST_BOUND.to_string())?;
    if owner.trim().is_empty() {
        return Err("a tunnel needs an owner".to_string());
    }
    if !env.supported() {
        return Ok(HostState::UnsupportedOs);
    }
    let Some(live) = live.filter(|live| key_of(&live.spec) == host.target_key) else {
        return Ok(note_refused(session, record, Refused::Disconnected));
    };
    if env.master(&live.control_path) == Master::Dead {
        return Ok(note_refused(session, record, Refused::Disconnected));
    }
    match env.check_owner(live, host.remote_port, host.remote_listener_uid) {
        Err(refusal) => Ok(refuse(session, env, record, &refusal)),
        Ok(ip) => open_accepted_in(session, env, record, owner, live, ip),
    }
}

/// The steps of [`open_in`] after the owner check accepted `ip` (the caller
/// ran it: `find_remote_runtime` sends one exchange, not two).
pub fn open_accepted_in(
    session: &Mutex<Session>,
    env: &dyn Env,
    record: &RuntimeRecord,
    owner: &str,
    live: &LiveTarget,
    ip: IpAddr,
) -> Result<HostState, String> {
    let host = record.host.as_ref().ok_or_else(|| NOT_HOST_BOUND.to_string())?;
    if !env.supported() {
        return Ok(HostState::UnsupportedOs);
    }
    if key_of(&live.spec) != host.target_key {
        return Ok(note_refused(session, record, Refused::Disconnected));
    }
    host_note::clear(&record.id);
    match env.open_forward(live, &record.id, owner, ip, host.remote_port) {
        Ok(_) => {
            let mut s = session.lock_ok();
            s.refused.remove(&record.id);
            s.listed.remove(&record.id);
            s.checked.insert(record.id.clone(), Instant::now());
            let wanted = s.wanted.entry(record.id.clone()).or_insert_with(|| Wanted { target_key: host.target_key.clone(), owners: BTreeSet::new() });
            wanted.target_key = host.target_key.clone();
            wanted.owners.insert(owner.to_string());
            Ok(HostState::Ok)
        }
        Err(PortForwardError::NotConnected) => Ok(note_refused(session, record, Refused::Disconnected)),
        Err(PortForwardError::UnsupportedOs) => Ok(HostState::UnsupportedOs),
        Err(other) => Err(other.wire()),
    }
}

/// [`open_accepted_in`] over this app's session.
pub fn open_accepted(record: &RuntimeRecord, owner: &str, live: &LiveTarget, ip: IpAddr) -> Result<HostState, String> {
    open_accepted_in(&SESSION, &Real, record, owner, live, ip)
}

/// Remember why the open left no tunnel; the state that says so.
fn note_refused(session: &Mutex<Session>, record: &RuntimeRecord, why: Refused) -> HostState {
    if let Some(host) = record.host.as_ref() {
        session.lock_ok().refused.insert(record.id.clone(), (host.target_key.clone(), why));
    }
    state_of_refusal(why)
}

fn state_of_refusal(why: Refused) -> HostState {
    match why {
        Refused::Listener => HostState::ListenerRefused,
        Refused::Unknown => HostState::OwnerUnknown,
        Refused::Nobody => HostState::NotAnswering,
        Refused::Disconnected => HostState::HostDisconnected,
    }
}

/// The owner check refused: no forward stays open for the runtime (plan
/// decision 9), another account is noted by uid and name.
fn refuse(session: &Mutex<Session>, env: &dyn Env, record: &RuntimeRecord, refusal: &OwnerRefusal) -> HostState {
    env.close_runtime(&record.id);
    session.lock_ok().checked.remove(&record.id);
    let why = match refusal {
        OwnerRefusal::Refused { uid, account } => {
            host_note::note(&record.id, HostRefusalNote { uid: *uid, account: account.clone() });
            Refused::Listener
        }
        OwnerRefusal::Unknown => {
            host_note::clear(&record.id);
            Refused::Unknown
        }
        OwnerRefusal::Nobody => {
            host_note::clear(&record.id);
            Refused::Nobody
        }
    };
    note_refused(session, record, why)
}

// ── Status ─────────────────────────────────────────────────────────────────

/// The registry row of runtime `id` while it is usable: its socket file is a
/// socket and its master answers and is the one that made it.
fn live_row(env: &dyn Env, id: &str) -> Option<RuntimeRow> {
    let row = env.row(id)?;
    if !env.is_socket(&row.socket) {
        return None;
    }
    match env.master(&row.control_path) {
        Master::Dead => None,
        Master::Alive(now) if other_master(row.master_pid, now) => None,
        Master::Alive(_) => Some(row),
    }
}

/// The forward's local socket of runtime `id` while its tunnel is up; `None`
/// otherwise, and every request then answers `local_runtime_tunnel_down`
/// before dialling. Blocking (one `ssh -O check`).
pub fn host_target(id: &str) -> Option<PathBuf> {
    host_target_in(&Real, id)
}

/// [`host_target`] over `env`.
pub fn host_target_in(env: &dyn Env, id: &str) -> Option<PathBuf> {
    if !env.supported() {
        return None;
    }
    live_row(env, id).map(|row| row.socket)
}

/// How long an accepted owner check lets the app's own requests use the
/// forward before the next one runs the check again (U13's window, the
/// relay's `RECHECK_EVERY`).
pub const OWNER_CHECK_EVERY: Duration = Duration::from_secs(60);

/// Where the app's own requests to runtime `record` go (a listing, a probe, a
/// tab start's reading of the model): [`host_target`], after the remote owner
/// check when the last accepted one is older than [`OWNER_CHECK_EVERY`].
/// Those requests carry the runtime's key, and an open forward sits idle for
/// hours: on a shared machine whoever binds the port after the server stopped
/// would be sent it. Anything but an accepted owner at the forward's own
/// remote end closes the forward, as at an open, and answers `None`: nothing
/// is dialled. Blocking (`ssh -O check`, and at most one owner check a
/// minute); it runs nothing without an open forward, so nothing at launch.
pub fn checked_target(record: &RuntimeRecord) -> Option<PathBuf> {
    checked_target_in(&SESSION, &Real, record, Instant::now())
}

/// [`checked_target`] over `session` and `env` at `now`.
pub fn checked_target_in(session: &Mutex<Session>, env: &dyn Env, record: &RuntimeRecord, now: Instant) -> Option<PathBuf> {
    let host = record.host.as_ref()?;
    if !env.supported() {
        return None;
    }
    let row = live_row(env, &record.id)?;
    // A forward to another machine or port is not this record's server.
    if row.target_key != host.target_key || row.remote_port != host.remote_port {
        return None;
    }
    let fresh = session.lock_ok().checked.get(&record.id).is_some_and(|at| now.saturating_duration_since(*at) < OWNER_CHECK_EVERY);
    if fresh {
        return Some(row.socket);
    }
    let live = LiveTarget { spec: host.spec.clone(), control_path: row.control_path.clone(), conn_key: row.connection.clone() };
    match env.check_owner(&live, row.remote_port, host.remote_listener_uid) {
        Ok(ip) if ip == row.remote => {
            host_note::clear(&record.id);
            session.lock_ok().checked.insert(record.id.clone(), now);
            Some(row.socket)
        }
        // The accepted listener is at the other loopback literal: whoever
        // holds this forward's end was not accepted.
        Ok(_) => {
            env.close_runtime(&record.id);
            session.lock_ok().checked.remove(&record.id);
            None
        }
        Err(refusal) => {
            refuse(session, env, record, &refusal);
            None
        }
    }
}

/// Runtime `id`'s state for `RuntimeInfo.host.state` (blocking: at most one
/// `ssh -O check`). With a usable row: `ok`, or `needs_key` / `not_answering`
/// when the last listing over it answered 401 / failed. A row whose master is
/// dead: `host_disconnected`. No usable row: why the last open left none, else
/// `tunnel_down`.
pub fn status(id: &str) -> HostState {
    status_in(&SESSION, &Real, id)
}

/// [`status`] over `session` and `env`.
pub fn status_in(session: &Mutex<Session>, env: &dyn Env, id: &str) -> HostState {
    if !env.supported() {
        return HostState::UnsupportedOs;
    }
    if let Some(row) = env.row(id).filter(|row| env.is_socket(&row.socket)) {
        match env.master(&row.control_path) {
            Master::Dead => return HostState::HostDisconnected,
            Master::Alive(now) if other_master(row.master_pid, now) => {}
            Master::Alive(_) => {
                return match session.lock_ok().listed.get(id) {
                    Some(Listed::NeedsKey) => HostState::NeedsKey,
                    Some(Listed::Failed) => HostState::NotAnswering,
                    Some(Listed::Ok) | None => HostState::Ok,
                };
            }
        }
    }
    match session.lock_ok().refused.get(id) {
        Some((_, why)) => state_of_refusal(*why),
        None => HostState::TunnelDown,
    }
}

/// The note `listener_refused` is worded from, for runtime `id`.
pub fn note_for(id: &str, state: HostState) -> Option<HostRefusalNote> {
    (state == HostState::ListenerRefused).then(|| host_note::get(id)).flatten()
}

/// Remember what a listing of runtime `id` over its tunnel answered: `Ok`, a
/// 401 (`local_runtime_needs_key`) or a failure. A request that never left
/// (no tunnel) changes nothing: the row says `tunnel_down` already.
pub fn note_listing(id: &str, outcome: &Result<(), String>) {
    note_listing_in(&SESSION, id, outcome);
}

/// [`note_listing`] over `session`.
pub fn note_listing_in(session: &Mutex<Session>, id: &str, outcome: &Result<(), String>) {
    let listed = match outcome {
        Ok(()) => Listed::Ok,
        Err(e) if e.starts_with(super::TUNNEL_DOWN) || e.starts_with(super::SERVER_REFUSED) || e.starts_with(super::UNKNOWN_RUNTIME) => return,
        Err(e) if e.starts_with(super::NEEDS_KEY) => Listed::NeedsKey,
        Err(_) => Listed::Failed,
    };
    session.lock_ok().listed.insert(id.to_string(), listed);
}

// ── Wanted, reopen, close ──────────────────────────────────────────────────

/// `owner` (a tab's PTY id) is gone: it wants no tunnel any more, and an
/// entry with no owner left is forgotten. The registry's own release is
/// `port_forward::close_for_tab`, which calls this.
pub fn owner_gone(owner: &str) {
    owner_gone_in(&SESSION, owner);
}

/// [`owner_gone`] over `session`.
pub fn owner_gone_in(session: &Mutex<Session>, owner: &str) {
    let mut s = session.lock_ok();
    for wanted in s.wanted.values_mut() {
        wanted.owners.remove(owner);
    }
    s.wanted.retain(|_, w| !w.owners.is_empty());
}

/// The wanted runtimes on the machine `target_key` and their owners, sorted.
pub fn wanted_on_in(session: &Mutex<Session>, target_key: &str) -> Vec<(String, Vec<String>)> {
    let s = session.lock_ok();
    let mut out: Vec<(String, Vec<String>)> = s
        .wanted
        .iter()
        .filter(|(_, w)| w.target_key == target_key && !w.owners.is_empty())
        .map(|(id, w)| (id.clone(), w.owners.iter().cloned().collect()))
        .collect();
    out.sort();
    out
}

/// Whether anything is wanted at all (empty at launch).
pub fn nothing_wanted_in(session: &Mutex<Session>) -> bool {
    session.lock_ok().wanted.is_empty()
}

/// The machine `target_key`'s connection is back, as `live` (the pool's, for
/// that target): each runtime wanted on it with an owner left gets the owner
/// check, then its tunnel again for every owner (U14). A runtime whose
/// tunnel is still up on this master is left alone; one no longer saved (or
/// no longer on that machine) is forgotten. A remembered "disconnected" of
/// any runtime on the machine is dropped: it is connected now. Blocking. What
/// each reopened runtime's state is now.
pub fn reopen_for_target(live: &LiveTarget, target_key: &str) -> Vec<(String, HostState)> {
    reopen_for_target_in(&SESSION, &Real, live, target_key, &|id| super::runtime_for(id).ok())
}

/// [`reopen_for_target`] over `session`, `env` and the saved records.
pub fn reopen_for_target_in(
    session: &Mutex<Session>,
    env: &dyn Env,
    live: &LiveTarget,
    target_key: &str,
    records: &dyn Fn(&str) -> Option<RuntimeRecord>,
) -> Vec<(String, HostState)> {
    if !env.supported() || key_of(&live.spec) != target_key {
        return Vec::new();
    }
    session.lock_ok().refused.retain(|_, (key, why)| !(key == target_key && *why == Refused::Disconnected));
    let mut out = Vec::new();
    for (id, owners) in wanted_on_in(session, target_key) {
        let Some(record) = records(&id).filter(|r| r.host.as_ref().is_some_and(|h| h.target_key == target_key)) else {
            session.lock_ok().wanted.remove(&id);
            continue;
        };
        let Some(host) = record.host.as_ref() else { continue };
        if live_row(env, &id).is_some_and(|row| row.control_path == live.control_path) {
            continue;
        }
        let state = match env.check_owner(live, host.remote_port, host.remote_listener_uid) {
            Err(refusal) => refuse(session, env, &record, &refusal),
            Ok(ip) => {
                let mut state = HostState::TunnelDown;
                for owner in &owners {
                    match open_accepted_in(session, env, &record, owner, live, ip) {
                        Ok(s) => state = s,
                        Err(_) => state = HostState::TunnelDown,
                    }
                    if state != HostState::Ok {
                        break;
                    }
                }
                state
            }
        };
        out.push((id, state));
    }
    out
}

/// After a pooled connection to the machine `target_key` came up
/// (`remote::hold_connection`): [`reopen_for_target`] over the pool's live
/// target, off the async workers. Returns at once when nothing of this
/// session concerns the machine.
pub async fn reopen_after_connect(pool: crate::services::remote::RemotePoolState, target_key: String) {
    if !SESSION.lock_ok().concerns(&target_key) {
        return;
    }
    let Some(live) = crate::services::remote::live_spec_for_target(&pool, &target_key).await else { return };
    let _ = app_core::rt::spawn_blocking(move || reopen_for_target(&live, &target_key)).await;
}

/// Disconnect (the runtime's status line): its forward is cancelled whatever
/// its owners, and it is wanted no more. Whether there was a forward.
/// Blocking (`ssh -O cancel`).
pub fn close(id: &str) -> bool {
    close_in(&SESSION, &Real, id)
}

/// [`close`] over `session` and `env`.
pub fn close_in(session: &Mutex<Session>, env: &dyn Env, id: &str) -> bool {
    {
        let mut s = session.lock_ok();
        s.wanted.remove(id);
        s.refused.remove(id);
        s.listed.remove(id);
        s.checked.remove(id);
    }
    env.close_runtime(id)
}

/// Runtime `id` was removed: its tunnel, its place in the wanted map, its
/// note and its last listing go. Blocking.
pub fn on_removed(id: &str) {
    close(id);
    host_note::clear(id);
    let _ = forget_listing_at(&listings_path(), id);
}

/// Whether a spawn opens its runtime's tunnel: only a tab the user started
/// (`PtyOptions.user_started`) in the desktop window (`has_pool`) on a saved
/// runtime. A restored tab, the phone's sidecar and every other spawn open
/// nothing (plan decision 4).
pub fn spawn_opens(user_started: bool, has_pool: bool, local_runtime: Option<&str>) -> bool {
    user_started && has_pool && local_runtime.is_some_and(super::id_ok)
}

/// A tab the user started on a runtime on a connected machine: open its
/// tunnel with the tab's PTY id as owner before the spawn is prepared
/// (`launch_prep::prepare`). Nothing for any other spawn ([`spawn_opens`]),
/// a runtime on this computer, or one that cannot be read. The spawn goes on
/// whatever the answer: without a forward its requests say `tunnel_down`.
pub async fn open_for_spawn(pty_id: &str, local_runtime: Option<&str>, user_started: bool, pool: Option<&crate::services::remote::RemotePoolState>) {
    let Some(pool) = pool else { return };
    if !spawn_opens(user_started, true, local_runtime) || pty_id.trim().is_empty() {
        return;
    }
    let Some(id) = local_runtime.map(str::to_string) else { return };
    let Ok(Ok(record)) = app_core::rt::spawn_blocking(move || super::runtime_for(&id)).await else { return };
    let Some(target_key) = record.host.as_ref().map(|h| h.target_key.clone()) else { return };
    let live = crate::services::remote::live_spec_for_target(pool, &target_key).await;
    let owner = pty_id.to_string();
    let _ = app_core::rt::spawn_blocking(move || open(&record, &owner, live.as_ref())).await;
}

// ── The last listing ───────────────────────────────────────────────────────

/// The file in the state dir.
pub const LISTINGS_FILE: &str = "runtime-listings.json";
/// Runtimes kept (the oldest goes first); saved runtimes are fewer.
pub const MAX_LISTINGS: usize = 32;
/// Models kept per runtime.
pub const MAX_KEPT_MODELS: usize = 128;

/// One model of a last listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedModel {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
}

/// Which agent APIs the server answered, when a probe of the routes ran:
/// `true` present, `false` absent, absent not known.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedRoutes {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub responses: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<bool>,
}

impl ListedRoutes {
    /// From a probe's endpoints.
    pub fn of(endpoints: &super::Endpoints) -> ListedRoutes {
        let known = |state: super::EndpointState| match state {
            super::EndpointState::Present => Some(true),
            super::EndpointState::Absent => Some(false),
            super::EndpointState::Unknown => None,
        };
        ListedRoutes { chat: known(endpoints.chat), responses: known(endpoints.responses), messages: known(endpoints.messages) }
    }
}

/// What a runtime on a connected machine listed last (`HostInfo.last_listing`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastListing {
    pub models: Vec<ListedModel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub routes: Option<ListedRoutes>,
    /// Seconds since the Unix epoch.
    pub at: u64,
}

impl LastListing {
    /// Held to the bounds: at most [`MAX_KEPT_MODELS`], each id one an agent
    /// may be launched with (`openai_compat::model_id_ok`), no repeats.
    fn bounded(mut self) -> LastListing {
        let mut seen = BTreeSet::new();
        self.models.retain(|m| super::openai_compat::model_id_ok(&m.id) && seen.insert(m.id.clone()));
        self.models.truncate(MAX_KEPT_MODELS);
        self
    }
}

type Listings = BTreeMap<String, LastListing>;

/// `<state_dir>/runtime-listings.json`.
pub fn listings_path() -> PathBuf {
    crate::storage::state_dir().join(LISTINGS_FILE)
}

/// Now, in seconds since the Unix epoch.
pub fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Keep `models` as runtime `id`'s last listing in `path` (`patch_json`),
/// bounded. `routes` replaces the kept ones only when known. The oldest
/// listing goes when more than [`MAX_LISTINGS`] are kept.
pub fn remember_listing_at(path: &Path, id: &str, models: &[RuntimeModel], routes: Option<ListedRoutes>, at: u64) -> Result<(), String> {
    if !super::id_ok(id) {
        return Err(super::UNKNOWN_RUNTIME.to_string());
    }
    let listing = LastListing {
        models: models.iter().map(|m| ListedModel { id: m.id.clone(), context_length: m.context_length }).collect(),
        routes: None,
        at,
    }
    .bounded();
    crate::storage::patch_json(path, Listings::new(), |map| {
        map.retain(|key, _| super::id_ok(key));
        let routes = routes.or_else(|| map.get(id).and_then(|old| old.routes.clone()));
        map.insert(id.to_string(), LastListing { routes, ..listing });
        while map.len() > MAX_LISTINGS {
            let Some(oldest) = map.iter().filter(|(key, _)| key.as_str() != id).min_by_key(|(_, l)| l.at).map(|(key, _)| key.clone()) else { break };
            map.remove(&oldest);
        }
        Ok(())
    })
}

/// After a listing of `record` (`list_models` or a model list's `models`):
/// for a runtime on a connected machine, remember the outcome for its state
/// and keep a successful listing as its last one (`routes` when a probe of
/// them ran). Nothing for a runtime on this computer. Blocking (a file write).
pub fn after_listing(record: &RuntimeRecord, listed: &Result<super::Answer<Vec<RuntimeModel>>, String>, routes: Option<ListedRoutes>) {
    if record.host.is_none() {
        return;
    }
    match listed {
        Ok(super::Answer::Known(models)) => {
            note_listing(&record.id, &Ok(()));
            let _ = remember_listing(&record.id, models, routes);
        }
        Ok(super::Answer::Unsupported(_)) => {}
        Err(e) => note_listing(&record.id, &Err(e.clone())),
    }
}

/// [`remember_listing_at`] in the state dir, now.
pub fn remember_listing(id: &str, models: &[RuntimeModel], routes: Option<ListedRoutes>) -> Result<(), String> {
    remember_listing_at(&listings_path(), id, models, routes, now_secs())
}

/// Runtime `id`'s last listing in `path`, bounded; `None` when there is none
/// or the file cannot be read.
pub fn last_listing_at(path: &Path, id: &str) -> Option<LastListing> {
    if !super::id_ok(id) {
        return None;
    }
    let mut map: Listings = crate::storage::read_json(path).ok()?;
    map.remove(id).map(LastListing::bounded)
}

/// [`last_listing_at`] in the state dir.
pub fn last_listing(id: &str) -> Option<LastListing> {
    last_listing_at(&listings_path(), id)
}

/// Drop runtime `id`'s last listing from `path` (no file: nothing to do).
pub fn forget_listing_at(path: &Path, id: &str) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    crate::storage::patch_json(path, Listings::new(), |map| {
        map.remove(id);
        Ok(())
    })
}

#[cfg(test)]
mod tests;
