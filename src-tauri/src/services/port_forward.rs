//! Local port forwards over a remote project's ControlMaster
//! (`docs/localhost_viewer_plan.md`, `docs/context/port_forwards.md`).
//!
//! A program in a remote tab prints `http://localhost:8888/lab?token=…`. The
//! link must open **that** program's page, so one `ssh -O forward -L` asks the
//! master the tab already rides to listen on this machine's loopback and carry
//! the traffic to the printed host and port. The frontend then opens
//! `http://127.0.0.1:<local>/…` in the system browser.
//!
//! The rules this module holds (the plan's Rules 2–6):
//! - **`-L` only**, never `-R` or `-D`: a remote or SOCKS forward would give
//!   the far side a door into this machine.
//! - **The local end is always `127.0.0.1`** (or a runtime's private socket,
//!   below). The bind address is a constant here, and the local port is picked
//!   here (the remote's own number when it is free, else a free one), never
//!   taken from the renderer.
//! - **The remote end** is a loopback address or a plain host name, each
//!   validated ([`normalize_remote_host`]).
//! - **It never dials.** It rides a master that answers `-O check` or refuses
//!   with [`PortForwardError::NotConnected`]; the argv is `-F none` +
//!   `ProxyCommand=false` + `ControlMaster=no` on a literal socket path, so a
//!   dead master cannot fall through to a fresh login.
//! - **Nothing outlives its owner.** Each forward belongs to the tabs that
//!   asked for it and is cancelled when the last one is gone ([`close_for_tab`]),
//!   when its master is torn down ([`close_for_master`]), on Stop
//!   ([`close_id`]) and at quit ([`close_all`]). The registry holds host, port
//!   and local port, never a URL or token.
//!
//! **Runtime forwards** (`docs/remote_runtime_chat_plan_part1.md` step 1b): a
//! model server on a connected machine is reached through a forward whose
//! local end is a **Unix socket** in a private folder ([`runtime_socket_dir`]),
//! never a TCP port: nothing is pinned, nothing on this machine can squat it,
//! and no port can pass for a local Ollama. Such a row is keyed by the ssh
//! target and the runtime id ([`Scope::Runtime`]); it never joins a Ports-list
//! forward and a project forward never joins it. Its remote end is a loopback
//! literal only (the one `local_runtime::remote_owner` judged).
//!
//! `ssh` runs behind the [`Mux`] seam, so the registry logic is tested without
//! one. Windows has no ControlMaster: [`SUPPORTED`] is false there and the
//! commands refuse (phase 1b adds an `ssh -N -L` child).

use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use app_core::sync::LockExt;
use serde::Serialize;

use crate::schema::project::RemoteSpec;
use crate::services::ssh_common::{ssh_target, target_key, validate_arg};

mod bound_socket;
pub use bound_socket::BoundSocket;

/// Whether this OS can forward at all (it needs a ControlMaster).
pub const SUPPORTED: bool = cfg!(not(windows));

/// The only address a forward ever listens on.
pub const BIND_ADDRESS: &str = "127.0.0.1";

/// How long one `ssh -O forward|cancel` may take. The mux client talks to a
/// local socket, so this is generous.
const MUX_TIMEOUT: Duration = Duration::from_secs(8);

/// How long the master's `-O check` may take.
const ALIVE_TIMEOUT: Duration = Duration::from_secs(4);

/// Why a forward was not made. [`Self::wire`] is what crosses to the renderer:
/// a stable `port-forward:<token>` prefix it translates, then free text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PortForwardError {
    /// No live master for the project's host: the forward never dials.
    NotConnected,
    /// This OS cannot forward yet (Windows).
    UnsupportedOs,
    /// The project is local, unknown or a reserved scope.
    NotRemote,
    /// The host or port is not one a forward may name.
    Invalid(String),
    /// ssh refused the forward.
    Failed(String),
}

impl PortForwardError {
    pub fn wire(&self) -> String {
        match self {
            Self::NotConnected => "port-forward:not-connected".to_string(),
            Self::UnsupportedOs => "port-forward:unsupported-os".to_string(),
            Self::NotRemote => "port-forward:not-remote".to_string(),
            Self::Invalid(why) => format!("port-forward:invalid: {why}"),
            Self::Failed(why) => format!("port-forward:failed: {why}"),
        }
    }
}

/// The remote end of a forward, as ssh's `-L` wants it. `0.0.0.0` and `::`
/// (what a server prints when it listens everywhere) mean the remote's
/// loopback; `[::1]` loses its brackets. Anything else must be a plain host
/// name or an IPv6 literal: ssh splits the `-L` value on `:`, so a name with
/// a colon, slash or space would silently name a different forward.
pub fn normalize_remote_host(raw: &str) -> Result<String, PortForwardError> {
    let host = raw.trim();
    let host = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(host);
    if host.is_empty() {
        return Err(PortForwardError::Invalid("host is empty".to_string()));
    }
    validate_arg("host", host).map_err(PortForwardError::Invalid)?;
    if matches!(host, "0.0.0.0" | "::") {
        return Ok("127.0.0.1".to_string());
    }
    if host.contains(':') {
        return host
            .parse::<std::net::Ipv6Addr>()
            .map(|a| a.to_string())
            .map_err(|_| PortForwardError::Invalid("host is not an address".to_string()));
    }
    let plain = host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
    if !plain || host.len() > 253 {
        return Err(PortForwardError::Invalid("host is not a plain name".to_string()));
    }
    Ok(host.to_string())
}

/// `127.0.0.1:<local>:<remote_host>:<remote_port>` — an IPv6 remote host is
/// bracketed, as `-L` needs.
pub fn forward_spec(local_port: u16, remote_host: &str, remote_port: u16) -> String {
    let host = if remote_host.contains(':') { format!("[{remote_host}]") } else { remote_host.to_string() };
    format!("{BIND_ADDRESS}:{local_port}:{host}:{remote_port}")
}

/// The longest socket path a forward's local end may have: macOS's `sun_path`
/// is 104 bytes with the terminating NUL (Linux's is 108). One limit on every
/// OS, so a path that works here works on a Mac.
pub const SOCKET_PATH_MAX: usize = 103;

/// `path` as the local end of a socket forward, or why not. Built by the
/// backend only ([`runtime_socket_path`]), and still checked: absolute, at
/// most [`SOCKET_PATH_MAX`] bytes, and nothing ssh reads as more than a path —
/// `:` splits the `-L` value, `%`, `$` and `~` are expanded in a forward's
/// socket path by newer clients, whitespace and control characters would split
/// or corrupt the argument.
pub fn validate_socket_path(path: &Path) -> Result<String, String> {
    let text = path.to_str().ok_or_else(|| "socket path is not UTF-8".to_string())?;
    if !path.is_absolute() {
        return Err("socket path is not absolute".to_string());
    }
    if text.len() > SOCKET_PATH_MAX {
        return Err(format!("socket path is longer than {SOCKET_PATH_MAX} bytes"));
    }
    if text.chars().any(|c| matches!(c, ':' | '%' | '$' | '~') || c.is_whitespace() || c.is_control()) {
        return Err("socket path holds a character ssh would not read literally".to_string());
    }
    validate_arg("socket path", text)?;
    Ok(text.to_string())
}

/// `<socket>:<remote_host>:<remote_port>` — the `-L` value of a forward whose
/// local end is a Unix socket. An IPv6 remote host is bracketed.
pub fn socket_forward_spec(socket: &Path, remote_host: &str, remote_port: u16) -> Result<String, String> {
    let socket = validate_socket_path(socket)?;
    let host = if remote_host.contains(':') { format!("[{remote_host}]") } else { remote_host.to_string() };
    Ok(format!("{socket}:{host}:{remote_port}"))
}

/// Where a forward listens on this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LocalEnd {
    /// `127.0.0.1:<port>` ([`BIND_ADDRESS`]): the Ports list and clicked links.
    Port(u16),
    /// A Unix socket in [`runtime_socket_dir`]: a runtime's tunnel.
    Socket(PathBuf),
}

impl LocalEnd {
    /// The `-L` value for this local end and the given remote end.
    pub fn spec(&self, remote_host: &str, remote_port: u16) -> Result<String, String> {
        match self {
            LocalEnd::Port(port) => Ok(forward_spec(*port, remote_host, remote_port)),
            LocalEnd::Socket(path) => socket_forward_spec(path, remote_host, remote_port),
        }
    }
}

/// The remote end of a runtime forward: one of the two loopback literals the
/// remote owner check chooses between, rendered from the address alone (never
/// a host name). Anything else is refused.
pub fn runtime_remote_host(ip: IpAddr) -> Result<String, PortForwardError> {
    match ip {
        IpAddr::V4(v4) if v4 == Ipv4Addr::LOCALHOST => Ok(v4.to_string()),
        IpAddr::V6(v6) if v6 == Ipv6Addr::LOCALHOST => Ok(v6.to_string()),
        other => Err(PortForwardError::Invalid(format!("{other} is not the remote machine's loopback"))),
    }
}

/// The folder runtime forwards' sockets live in: `rt` inside the ControlMaster
/// folder (`ssh_exec::control_dir`), created `0700`, and refused unless it is
/// a real folder of this uid that no one else can enter. Every place the
/// control folder can be (the state dir, `$XDG_RUNTIME_DIR`, a private `/tmp`
/// folder) is hidden from a fenced agent, and nothing mounts this one back.
pub fn runtime_socket_dir() -> Result<PathBuf, PortForwardError> {
    runtime_socket_dir_in(&crate::services::ssh_exec::control_dir())
}

/// [`runtime_socket_dir`] under a given control folder.
pub fn runtime_socket_dir_in(control_dir: &Path) -> Result<PathBuf, PortForwardError> {
    let dir = control_dir.join("rt");
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt};
        std::fs::create_dir_all(control_dir)
            .map_err(|e| PortForwardError::Failed(format!("cannot create the control folder: {e}")))?;
        match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(PortForwardError::Failed(format!("cannot create the runtime socket folder: {e}"))),
        }
        // SAFETY: geteuid has no preconditions.
        let uid = unsafe { libc::geteuid() };
        let private = std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && m.uid() == uid && m.mode() & 0o077 == 0);
        if !private {
            return Err(PortForwardError::Invalid("the runtime socket folder is not private to this account".to_string()));
        }
        Ok(dir)
    }
    #[cfg(not(unix))]
    {
        let _ = dir;
        Err(PortForwardError::UnsupportedOs)
    }
}

/// `<runtime_socket_dir>/rt-<id>.sock` for a valid runtime id
/// (`local_runtime::id_ok`), checked by [`validate_socket_path`].
pub fn runtime_socket_path(runtime_id: &str) -> Result<PathBuf, PortForwardError> {
    if !crate::services::local_runtime::id_ok(runtime_id) {
        return Err(PortForwardError::Invalid("not a runtime id".to_string()));
    }
    let path = runtime_socket_dir()?.join(format!("rt-{runtime_id}.sock"));
    validate_socket_path(&path).map_err(PortForwardError::Invalid)?;
    Ok(path)
}

/// The options every mux call carries. `-F none` reads no ssh_config (no
/// `Match exec`); `ControlMaster=no` + `ProxyCommand=false` make a dead master
/// an exit, never a new login (`ssh_exec::host_mux_args` has the long story).
/// `ClearAllForwardings` is deliberately absent: it would cancel the `-L`.
fn mux_args(control_path: &Path, op: &str, spec: &str, ssh_port: Option<u16>, target: &str) -> Result<Vec<String>, String> {
    let path = crate::services::ssh_exec::literal_control_path(control_path)?;
    let mut args: Vec<String> = vec!["-F".into(), "none".into()];
    for option in [
        "BatchMode=yes".to_string(),
        "ControlMaster=no".to_string(),
        format!("ControlPath={path}"),
        "ProxyCommand=false".to_string(),
    ] {
        args.push("-o".into());
        args.push(option);
    }
    args.push("-O".into());
    args.push(op.into());
    args.push("-L".into());
    args.push(spec.to_string());
    if let Some(port) = ssh_port {
        args.push("-p".into());
        args.push(port.to_string());
    }
    validate_arg("target", target)?;
    args.push(target.to_string());
    Ok(args)
}

/// `ssh … -O forward -L 127.0.0.1:<local>:<host>:<port> [-p <ssh port>] <target>`
/// over the literal socket `control_path`.
pub fn forward_args(
    spec: &RemoteSpec,
    control_path: &Path,
    local_port: u16,
    remote_host: &str,
    remote_port: u16,
) -> Result<Vec<String>, String> {
    let target = ssh_target(&spec.user, &spec.host)?;
    mux_args(control_path, "forward", &forward_spec(local_port, remote_host, remote_port), spec.port, &target)
}

/// The matching `-O cancel`.
pub fn cancel_args(
    spec: &RemoteSpec,
    control_path: &Path,
    local_port: u16,
    remote_host: &str,
    remote_port: u16,
) -> Result<Vec<String>, String> {
    let target = ssh_target(&spec.user, &spec.host)?;
    mux_args(control_path, "cancel", &forward_spec(local_port, remote_host, remote_port), spec.port, &target)
}

/// `ssh … -O forward -L <socket>:<loopback literal>:<port> [-p <ssh port>] <target>`
/// over the literal socket `control_path`: a runtime's forward.
pub fn socket_forward_args(
    spec: &RemoteSpec,
    control_path: &Path,
    socket: &Path,
    remote: IpAddr,
    remote_port: u16,
) -> Result<Vec<String>, String> {
    socket_mux_args(spec, control_path, "forward", socket, remote, remote_port)
}

/// The matching `-O cancel`.
pub fn socket_cancel_args(
    spec: &RemoteSpec,
    control_path: &Path,
    socket: &Path,
    remote: IpAddr,
    remote_port: u16,
) -> Result<Vec<String>, String> {
    socket_mux_args(spec, control_path, "cancel", socket, remote, remote_port)
}

fn socket_mux_args(
    spec: &RemoteSpec,
    control_path: &Path,
    op: &str,
    socket: &Path,
    remote: IpAddr,
    remote_port: u16,
) -> Result<Vec<String>, String> {
    let host = runtime_remote_host(remote).map_err(|e| e.wire())?;
    let target = ssh_target(&spec.user, &spec.host)?;
    mux_args(control_path, op, &socket_forward_spec(socket, &host, remote_port)?, spec.port, &target)
}

/// The local port for a forward: `preferred` when it is free on the loopback,
/// else any free one — but never this machine's Ollama port
/// ([`reserved_ports`]). A forward of a remote `11434` that took the local
/// `11434` would put another machine's server where the local-model gates look
/// for this one. The listener is dropped before ssh binds, so the race is real
/// but harmless (ssh would report the bind and [`open_via`] retries once).
pub fn pick_local_port(preferred: u16) -> Option<u16> {
    choose_port(preferred, &reserved_ports(), |port| {
        std::net::TcpListener::bind((BIND_ADDRESS, port)).ok().and_then(|l| l.local_addr().ok()).map(|a| a.port())
    })
}

/// The ports a forward's local end never takes: Ollama's default and the one
/// `Settings::ollama_host` names, whether or not a server runs there now.
fn reserved_ports() -> Vec<u16> {
    let mut ports = vec![crate::services::ollama_client::DEFAULT_OLLAMA_PORT];
    if let Some((_, port)) = crate::services::ollama_client::ollama_addr()
        .ok()
        .as_deref()
        .and_then(crate::services::ollama_client::split_host_port)
    {
        ports.push(port);
    }
    ports
}

/// [`pick_local_port`]'s choice, with the port test `bind` (which answers the
/// port it bound, `0` meaning any) passed in. Pure of the network.
fn choose_port(preferred: u16, reserved: &[u16], bind: impl Fn(u16) -> Option<u16>) -> Option<u16> {
    if preferred != 0 && !reserved.contains(&preferred) {
        if let Some(port) = bind(preferred) {
            return Some(port);
        }
    }
    // Any free port: skip a reserved one the system happened to hand out.
    (0..8).find_map(|_| bind(0).filter(|port| !reserved.contains(port)))
}

/// The seam to `ssh`: tests record argv instead of spawning.
pub trait Mux {
    /// Whether a ControlMaster answers on `control_path` (strict: anything
    /// short of a yes is no).
    fn alive(&self, control_path: &Path) -> bool;
    /// The pid of the master answering on `control_path` (`-O check` says
    /// "Master running (pid=N)"), when it can be read. A forward lives in one
    /// master process: a different pid on the same socket is a different master.
    fn master_pid(&self, _control_path: &Path) -> Option<u32> {
        None
    }
    /// Run `ssh <args>`; `Err` carries stderr.
    fn run(&self, args: Vec<String>) -> Result<(), String>;
}

/// The real thing.
pub struct SshMux;

impl Mux for SshMux {
    fn alive(&self, control_path: &Path) -> bool {
        crate::services::ssh_exec::master_alive(control_path, ALIVE_TIMEOUT)
    }

    fn master_pid(&self, control_path: &Path) -> Option<u32> {
        let args = crate::services::ssh_exec::master_check_args(control_path).ok()?;
        let mut command = crate::paths::command_no_window("ssh");
        command.args(args);
        let out = crate::paths::output_within(command, ALIVE_TIMEOUT).ok()?;
        if !out.status.success() {
            return None;
        }
        // ssh prints it on stderr; stdout is read too, for a build that differs.
        parse_master_pid(&String::from_utf8_lossy(&out.stderr))
            .or_else(|| parse_master_pid(&String::from_utf8_lossy(&out.stdout)))
    }

    fn run(&self, args: Vec<String>) -> Result<(), String> {
        let mut command = crate::paths::command_no_window("ssh");
        command.args(args);
        let out = crate::paths::output_within(command, MUX_TIMEOUT).map_err(|e| e.to_string())?;
        if out.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if stderr.is_empty() { "ssh refused the forward".to_string() } else { stderr })
    }
}

/// The `N` of `Master running (pid=N)`.
pub fn parse_master_pid(text: &str) -> Option<u32> {
    let digits: String = text.split("pid=").nth(1)?.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// Whether two readings of "which master is on this socket" are known to be
/// different processes. An unreadable pid on either side is not evidence.
fn other_master(recorded: Option<u32>, now: Option<u32>) -> bool {
    matches!((recorded, now), (Some(a), Some(b)) if a != b)
}

/// Whom a forward serves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    /// A project's tabs and its Ports list: a TCP port on this loopback.
    Project,
    /// The saved runtime with this id: a socket in [`runtime_socket_dir`].
    Runtime(String),
}

/// The identity of a forward: the same ssh target, remote host and port is one
/// forward however many tabs ask. A runtime forward is one per (target,
/// runtime id); the scope keeps it apart from a project forward of the same
/// remote port.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForwardKey {
    pub target: String,
    pub remote_host: String,
    pub remote_port: u16,
    pub scope: Scope,
}

/// The `(project id, host id)` pooled connection a forward's owner asked
/// through. A runtime forward's owners have none (`None` in
/// [`Forward::owners`]): such a forward lives while any pooled connection
/// still rides its master, and goes with the master.
type Rider = (String, String);

#[derive(Debug, Clone)]
struct Forward {
    id: u64,
    key: ForwardKey,
    local: LocalEnd,
    /// The PTY ids (or `ports:` / `runtime:` markers) that asked for it, each
    /// with the `(project, host)` connection it rode in on (`None` for a
    /// runtime's owners); the forward ends with the last owner. The same
    /// machine's master serves several projects, and a tab of another project
    /// may have joined this forward.
    owners: BTreeMap<String, Option<Rider>>,
    control_path: PathBuf,
    /// Empty for a runtime forward: it belongs to no project's Ports list.
    project_id: String,
    host_id: String,
    host_label: String,
    /// The ssh target and port to rebuild `-O cancel` from.
    ssh_target: String,
    ssh_port: Option<u16>,
    /// The master process the forward was made in. The pool drops a dead
    /// connection without a teardown (`remote::connect_host` and the other
    /// reapers), so a row can outlive its master: after a reconnect the socket
    /// answers again, from a master that never heard of the forward.
    master_pid: Option<u32>,
    /// A runtime forward: the opaque key of the pooled connection that carried
    /// its open.
    connection: Option<String>,
    /// A runtime forward: its socket as ssh bound it ([`BoundSocket`]).
    bound: Option<BoundSocket>,
}

impl Forward {
    fn cancel_args(&self) -> Result<Vec<String>, String> {
        mux_args(
            &self.control_path,
            "cancel",
            &self.local.spec(&self.key.remote_host, self.key.remote_port)?,
            self.ssh_port,
            &self.ssh_target,
        )
    }

    fn local_port(&self) -> Option<u16> {
        match self.local {
            LocalEnd::Port(port) => Some(port),
            LocalEnd::Socket(_) => None,
        }
    }

    fn socket(&self) -> Option<&Path> {
        match &self.local {
            LocalEnd::Socket(path) => Some(path),
            LocalEnd::Port(_) => None,
        }
    }

    fn runtime_id(&self) -> Option<&str> {
        match &self.key.scope {
            Scope::Runtime(id) => Some(id),
            Scope::Project => None,
        }
    }
}

/// One row of the Ports list: no paths, no tokens. A runtime forward's row
/// carries its `runtime_id`, no project and no local port (its local end is a
/// socket the renderer never learns).
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ForwardRow {
    pub id: String,
    pub project_id: String,
    pub host_id: String,
    pub host_label: String,
    pub remote_host: String,
    pub remote_port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_id: Option<String>,
}

/// A runtime's forward, for the tunnel and the relay: the socket to dial and
/// the master it lives in. Backend only; never serialized.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeRow {
    pub socket: BoundSocket,
    pub master_pid: Option<u32>,
    pub control_path: PathBuf,
    /// `ssh_common::target_key` of the machine.
    pub target_key: String,
    /// The opaque key of the pooled connection that carried the open.
    pub connection: String,
    /// The remote end, a loopback literal.
    pub remote: IpAddr,
    pub remote_port: u16,
}

/// What `open` answers with.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub id: String,
    pub local_port: u16,
    /// An existing forward served the request.
    pub reused: bool,
}

pub struct Registry {
    forwards: Vec<Forward>,
    /// Local ports a forward is being made on: ssh binds before the row is
    /// pushed, and the port must read as a forward's from the first moment.
    pending: Vec<u16>,
    next_id: u64,
}

impl Default for Registry {
    fn default() -> Self {
        Self::new()
    }
}

impl Registry {
    pub const fn new() -> Self {
        Self { forwards: Vec::new(), pending: Vec::new(), next_id: 1 }
    }

    pub fn rows(&self) -> Vec<ForwardRow> {
        self.forwards
            .iter()
            .map(|f| ForwardRow {
                id: f.id.to_string(),
                project_id: f.project_id.clone(),
                host_id: f.host_id.clone(),
                host_label: f.host_label.clone(),
                remote_host: f.key.remote_host.clone(),
                remote_port: f.key.remote_port,
                local_port: f.local_port(),
                runtime_id: f.runtime_id().map(str::to_string),
            })
            .collect()
    }

    /// Whether `port` is the local end of a TCP forward, made or being made.
    /// A runtime forward has no port and never counts.
    pub fn holds_local_port(&self, port: u16) -> bool {
        self.pending.contains(&port) || self.forwards.iter().any(|f| f.local_port() == Some(port))
    }

    /// The forward of runtime `id`, if one is registered.
    pub fn runtime_row(&self, id: &str) -> Option<RuntimeRow> {
        let f = self.forwards.iter().find(|f| f.runtime_id() == Some(id))?;
        Some(RuntimeRow {
            socket: f.bound.clone()?,
            master_pid: f.master_pid,
            control_path: f.control_path.clone(),
            target_key: f.key.target.clone(),
            connection: f.connection.clone().unwrap_or_default(),
            remote: f.key.remote_host.parse().ok()?,
            remote_port: f.key.remote_port,
        })
    }

    /// The owners of runtime `id`'s forward (empty when there is none).
    pub fn runtime_owners(&self, id: &str) -> Vec<String> {
        self.forwards.iter().filter(|f| f.runtime_id() == Some(id)).flat_map(|f| f.owners.keys().cloned()).collect()
    }

    fn end_pending(&mut self, port: u16) {
        if let Some(at) = self.pending.iter().position(|p| *p == port) {
            self.pending.remove(at);
        }
    }

    fn take_where(&mut self, mut gone: impl FnMut(&Forward) -> bool) -> Vec<Forward> {
        let (taken, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.forwards).into_iter().partition(|f| gone(f));
        self.forwards = kept;
        taken
    }

    /// `owner` stops needing its forwards; those no other tab asked for are
    /// removed and returned for cancelling.
    fn release_owner(&mut self, owner: &str) -> Vec<Forward> {
        for f in &mut self.forwards {
            f.owners.remove(owner);
        }
        self.take_where(|f| f.owners.is_empty())
    }

    /// The pooled connection `(project, host)` on `control_path` is going away
    /// while another connection still rides the same master: its owners stop
    /// needing their forwards on that master, and only the forwards nobody else
    /// still owns are removed and returned for cancelling. A runtime forward
    /// is not touched: it needs the master, not one project's connection.
    fn release_rider(&mut self, control_path: &Path, project: &str, host: &str) -> Vec<Forward> {
        let project_row = |f: &Forward| f.control_path == control_path && f.key.scope == Scope::Project;
        for f in self.forwards.iter_mut().filter(|f| project_row(f)) {
            f.owners.retain(|_, rider| !rider.as_ref().is_some_and(|r| r.0 == project && r.1 == host));
            // A row listed under a project that left belongs to one that stayed.
            if let Some((p, h)) = f.owners.values().flatten().next().filter(|_| f.project_id == project && f.host_id == host) {
                f.project_id = p.clone();
                f.host_id = h.clone();
            }
        }
        self.take_where(|f| project_row(f) && f.owners.is_empty())
    }
}

/// Held while a runtime forward's socket file is unlinked or (re)bound: an
/// open's "unlink the leftover, then forward" and a cancel's "cancel, then
/// unlink" must not interleave on the same path. Never taken while the
/// registry lock is held; the registry lock may be taken under it.
static SOCKET_FILES: Mutex<()> = Mutex::new(());

/// Remove a runtime forward's socket file (no link followed; a folder there is
/// left alone). Missing is fine.
fn unlink_socket(path: &Path) -> Result<(), String> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => Err("the socket path is a folder".to_string()),
        Ok(_) => std::fs::remove_file(path).or_else(|e| match e.kind() {
            std::io::ErrorKind::NotFound => Ok(()),
            _ => Err(format!("cannot remove the old socket: {e}")),
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("cannot read the old socket: {e}")),
    }
}

/// [`cancel_forwards`] with [`SOCKET_FILES`] already held: `-O cancel` for
/// each (failures ignored: a dead master already took its forwards with it),
/// then each socket file goes.
fn cancel_held(mux: &dyn Mux, forwards: Vec<Forward>) {
    for forward in forwards {
        if let Ok(args) = forward.cancel_args() {
            let _ = mux.run(args);
        }
        if let Some(socket) = forward.socket() {
            let _ = unlink_socket(socket);
        }
    }
}

/// Rows dropped without a cancel (their master is gone or replaced): only the
/// socket files go. [`SOCKET_FILES`] already held.
fn discard_held(forwards: Vec<Forward>) {
    for socket in forwards.iter().filter_map(Forward::socket) {
        let _ = unlink_socket(socket);
    }
}

/// [`discard_held`], taking [`SOCKET_FILES`] when a socket is among them.
fn discard(forwards: Vec<Forward>) {
    let _files = forwards.iter().any(|f| f.socket().is_some()).then(|| SOCKET_FILES.lock_ok());
    discard_held(forwards);
}

/// What a caller hands [`open_via`]: everything is resolved by the backend
/// from the project id; none of it is the renderer's spec.
pub struct OpenRequest<'a> {
    pub spec: &'a RemoteSpec,
    pub control_path: PathBuf,
    pub project_id: &'a str,
    pub host_id: &'a str,
    pub owner: &'a str,
    pub remote_host: &'a str,
    pub remote_port: u16,
}

/// Forward `remote_host:remote_port` over the master on `req.control_path`, or
/// join the forward that already exists for the same key. `pick` chooses the
/// local port from the preferred one (tests pass a fixed answer).
pub fn open_via(
    registry: &Mutex<Registry>,
    mux: &dyn Mux,
    req: &OpenRequest<'_>,
    pick: &dyn Fn(u16) -> Option<u16>,
) -> Result<Opened, PortForwardError> {
    if !SUPPORTED {
        return Err(PortForwardError::UnsupportedOs);
    }
    if req.remote_port == 0 {
        return Err(PortForwardError::Invalid("port is 0".to_string()));
    }
    let remote_host = normalize_remote_host(req.remote_host)?;
    let key = ForwardKey {
        target: target_key(req.spec.user.as_deref(), &req.spec.host, req.spec.port),
        remote_host: remote_host.clone(),
        remote_port: req.remote_port,
        scope: Scope::Project,
    };
    // Never dial: a master that does not answer is "not connected". A stale
    // forward on a dead master is dropped here, not reused.
    // Each stale row is taken in a statement of its own: the registry guard
    // must be gone before `discard` waits for `SOCKET_FILES` (a runtime open
    // holds that lock while it reads the registry).
    if !mux.alive(&req.control_path) {
        let stale = registry.lock_ok().take_where(|f| f.control_path == req.control_path);
        discard(stale);
        return Err(PortForwardError::NotConnected);
    }
    // A forward made in a master that is gone is not reused: its local port
    // listens no more, and the next program to bind it would be handed the
    // page (and its `?token=`) of a server it never was.
    let master_pid = mux.master_pid(&req.control_path);
    let stale = registry
        .lock_ok()
        .take_where(|f| f.control_path == req.control_path && other_master(f.master_pid, master_pid));
    discard(stale);
    if let Some(opened) = join_existing(registry, &key, req) {
        return Ok(opened);
    }

    let mut local = pick(req.remote_port).ok_or_else(|| PortForwardError::Failed("no free local port".to_string()))?;
    let mut attempt = 0;
    loop {
        let args = forward_args(req.spec, &req.control_path, local, &remote_host, req.remote_port)
            .map_err(PortForwardError::Invalid)?;
        registry.lock_ok().pending.push(local);
        match mux.run(args) {
            Ok(()) => break,
            // The master does the bind, and the mux client reports a taken
            // port only as "forwarding request failed" — so any first failure
            // gets one retry on a fresh port.
            Err(stderr) if attempt == 0 => {
                registry.lock_ok().end_pending(local);
                attempt += 1;
                local = pick(0).ok_or(PortForwardError::Failed(stderr))?;
            }
            Err(stderr) => {
                registry.lock_ok().end_pending(local);
                return Err(PortForwardError::Failed(stderr));
            }
        }
    }

    let target = match ssh_target(&req.spec.user, &req.spec.host) {
        Ok(target) => target,
        Err(why) => {
            registry.lock_ok().end_pending(local);
            return Err(PortForwardError::Invalid(why));
        }
    };
    let mut guard = registry.lock_ok();
    guard.end_pending(local);
    // A concurrent open of the same key got in while ssh ran: keep theirs.
    if let Some(existing) = guard.forwards.iter_mut().find(|f| f.key == key) {
        existing.owners.insert(req.owner.to_string(), Some(rider_of(req)));
        let opened = Opened { id: existing.id.to_string(), local_port: existing.local_port().unwrap_or_default(), reused: true };
        drop(guard);
        if let Ok(args) = forward_args_cancel(req, local, &remote_host) {
            let _ = mux.run(args);
        }
        return Ok(opened);
    }
    let id = guard.next_id;
    guard.next_id += 1;
    guard.forwards.push(Forward {
        id,
        key,
        local: LocalEnd::Port(local),
        owners: BTreeMap::from([(req.owner.to_string(), Some(rider_of(req)))]),
        control_path: req.control_path.clone(),
        project_id: req.project_id.to_string(),
        host_id: req.host_id.to_string(),
        host_label: req.spec.label.clone().filter(|l| !l.trim().is_empty()).unwrap_or_else(|| req.spec.host.clone()),
        ssh_target: target,
        ssh_port: req.spec.port,
        master_pid,
        connection: None,
        bound: None,
    });
    Ok(Opened { id: id.to_string(), local_port: local, reused: false })
}

fn forward_args_cancel(req: &OpenRequest<'_>, local: u16, remote_host: &str) -> Result<Vec<String>, String> {
    cancel_args(req.spec, &req.control_path, local, remote_host, req.remote_port)
}

fn rider_of(req: &OpenRequest<'_>) -> Rider {
    (req.project_id.to_string(), req.host_id.to_string())
}

fn join_existing(registry: &Mutex<Registry>, key: &ForwardKey, req: &OpenRequest<'_>) -> Option<Opened> {
    let mut guard = registry.lock_ok();
    let existing = guard.forwards.iter_mut().find(|f| &f.key == key)?;
    existing.owners.insert(req.owner.to_string(), Some(rider_of(req)));
    Some(Opened { id: existing.id.to_string(), local_port: existing.local_port().unwrap_or_default(), reused: true })
}

/// `-O cancel` for each forward, failures ignored: a dead master already took
/// its forwards with it. A runtime forward's socket file goes after its cancel.
fn cancel_forwards(mux: &dyn Mux, forwards: Vec<Forward>) {
    let _files = forwards.iter().any(|f| f.socket().is_some()).then(|| SOCKET_FILES.lock_ok());
    cancel_held(mux, forwards);
}

/// Stop one forward by its list id. Whether it existed.
pub fn close_id_via(registry: &Mutex<Registry>, mux: &dyn Mux, id: &str) -> bool {
    let Ok(id) = id.parse::<u64>() else { return false };
    let taken = registry.lock_ok().take_where(|f| f.id == id);
    let found = !taken.is_empty();
    cancel_forwards(mux, taken);
    found
}

pub fn close_for_tab_via(registry: &Mutex<Registry>, mux: &dyn Mux, owner: &str) {
    let taken = registry.lock_ok().release_owner(owner);
    cancel_forwards(mux, taken);
}

pub fn close_for_master_via(registry: &Mutex<Registry>, mux: &dyn Mux, control_path: &Path) {
    let taken = registry.lock_ok().take_where(|f| f.control_path == control_path);
    cancel_forwards(mux, taken);
}

/// A pooled connection `(project, host)` on `control_path` is torn down.
/// `shared`: another pooled connection (another project's, on the same ssh
/// target) still rides the master, so the master and the forwards the others
/// use stay; only what the departing connection alone owned is cancelled.
/// Otherwise the master goes with it and so does every forward on it.
pub fn close_for_connection_via(
    registry: &Mutex<Registry>,
    mux: &dyn Mux,
    control_path: &Path,
    project: &str,
    host: &str,
    shared: bool,
) {
    if !shared {
        return close_for_master_via(registry, mux, control_path);
    }
    let taken = registry.lock_ok().release_rider(control_path, project, host);
    cancel_forwards(mux, taken);
}

pub fn close_all_via(registry: &Mutex<Registry>, mux: &dyn Mux) {
    let taken = registry.lock_ok().take_where(|_| true);
    cancel_forwards(mux, taken);
}

/// `owner` (a tab, `runtime:<id>`, a `ports:` marker) stops needing every
/// forward it holds; those nobody else owns are cancelled.
pub fn close_owner_via(registry: &Mutex<Registry>, mux: &dyn Mux, owner: &str) {
    let taken = registry.lock_ok().release_owner(owner);
    cancel_forwards(mux, taken);
}

/// Cancel runtime `id`'s forward, whatever its owners (Disconnect, the
/// runtime removed, a refused owner check). Whether there was one.
pub fn close_runtime_via(registry: &Mutex<Registry>, mux: &dyn Mux, id: &str) -> bool {
    let taken = registry.lock_ok().take_where(|f| f.runtime_id() == Some(id));
    let found = !taken.is_empty();
    cancel_forwards(mux, taken);
    found
}

/// What a caller hands [`open_runtime_via`]: all of it resolved by the
/// backend. `socket` is [`runtime_socket_path`] of the id in production.
pub struct RuntimeRequest<'a> {
    pub spec: &'a RemoteSpec,
    /// The literal ControlMaster socket (`ssh_exec::resolve_control_path`).
    pub control_path: PathBuf,
    /// The opaque key of the pooled connection that carries this open (a
    /// project's `(project, host)` entry or a machine connection).
    pub connection: &'a str,
    pub runtime_id: &'a str,
    pub owner: &'a str,
    /// The loopback literal the remote owner check chose.
    pub remote: IpAddr,
    pub remote_port: u16,
    pub socket: PathBuf,
}

/// What [`open_runtime_via`] answers with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeOpened {
    /// The Ports-list id of the row.
    pub id: String,
    pub row: RuntimeRow,
    /// An existing forward served the request.
    pub reused: bool,
}

/// Forward `req.remote:req.remote_port` on the machine to the Unix socket
/// `req.socket` here, over the master on `req.control_path`, for runtime
/// `req.runtime_id`; or join that runtime's forward when it already goes to
/// the same machine and end. A forward of the same runtime to another end on
/// the same machine is replaced (its owners carried over); one on another
/// machine is refused until it is closed ([`close_runtime_via`]).
///
/// It never dials (the same `alive` and replaced-master rules as
/// [`open_via`]) and never retries on another local end. A socket file left
/// at the path with no live row is unlinked before the open; the file goes
/// again after a cancel.
pub fn open_runtime_via(
    registry: &Mutex<Registry>,
    mux: &dyn Mux,
    req: &RuntimeRequest<'_>,
) -> Result<RuntimeOpened, PortForwardError> {
    if !SUPPORTED {
        return Err(PortForwardError::UnsupportedOs);
    }
    if !crate::services::local_runtime::id_ok(req.runtime_id) {
        return Err(PortForwardError::Invalid("not a runtime id".to_string()));
    }
    if req.remote_port == 0 {
        return Err(PortForwardError::Invalid("port is 0".to_string()));
    }
    let remote_host = runtime_remote_host(req.remote)?;
    validate_socket_path(&req.socket).map_err(PortForwardError::Invalid)?;
    let args = socket_forward_args(req.spec, &req.control_path, &req.socket, req.remote, req.remote_port)
        .map_err(PortForwardError::Invalid)?;
    let target = ssh_target(&req.spec.user, &req.spec.host).map_err(PortForwardError::Invalid)?;
    let key = ForwardKey {
        target: target_key(req.spec.user.as_deref(), &req.spec.host, req.spec.port),
        remote_host,
        remote_port: req.remote_port,
        scope: Scope::Runtime(req.runtime_id.to_string()),
    };

    let _files = SOCKET_FILES.lock_ok();
    if !mux.alive(&req.control_path) {
        discard_held(registry.lock_ok().take_where(|f| f.control_path == req.control_path));
        return Err(PortForwardError::NotConnected);
    }
    let master_pid = mux.master_pid(&req.control_path);
    discard_held(
        registry
            .lock_ok()
            .take_where(|f| f.control_path == req.control_path && other_master(f.master_pid, master_pid)),
    );

    // This runtime's row: join it, refuse another machine's, replace another end.
    let mut carried: BTreeMap<String, Option<Rider>> = BTreeMap::new();
    let replaced = {
        let mut guard = registry.lock_ok();
        if let Some(existing) = guard.forwards.iter_mut().find(|f| f.runtime_id() == Some(req.runtime_id)) {
            if existing.key.target != key.target {
                return Err(PortForwardError::Invalid("this runtime's tunnel is open to another machine".to_string()));
            }
            let same = existing.key == key && existing.control_path == req.control_path && existing.socket() == Some(req.socket.as_path());
            // A socket swapped since the bind is not joined: it is made again.
            if same && !existing.bound.as_ref().is_some_and(BoundSocket::replaced) {
                existing.owners.insert(req.owner.to_string(), None);
                let id = existing.id.to_string();
                let row = guard.runtime_row(req.runtime_id).ok_or_else(|| PortForwardError::Failed("lost the row".to_string()))?;
                return Ok(RuntimeOpened { id, row, reused: true });
            }
        }
        guard.take_where(|f| f.runtime_id() == Some(req.runtime_id))
    };
    for old in &replaced {
        carried.extend(old.owners.clone());
    }
    cancel_held(mux, replaced);

    // A file at the path with no live row is a leftover (a crash, a master
    // that died with it bound): the master's bind would fail on it.
    if registry.lock_ok().forwards.iter().any(|f| f.socket() == Some(req.socket.as_path())) {
        return Err(PortForwardError::Invalid("the socket path is another forward's".to_string()));
    }
    unlink_socket(&req.socket).map_err(PortForwardError::Failed)?;

    mux.run(args).map_err(PortForwardError::Failed)?;
    // Right after ssh bound it, before anything else gets to run.
    let bound = BoundSocket::record(&req.socket);

    let mut guard = registry.lock_ok();
    let id = guard.next_id;
    guard.next_id += 1;
    carried.insert(req.owner.to_string(), None);
    guard.forwards.push(Forward {
        id,
        key,
        local: LocalEnd::Socket(req.socket.clone()),
        owners: carried,
        control_path: req.control_path.clone(),
        project_id: String::new(),
        host_id: String::new(),
        host_label: req.spec.label.clone().filter(|l| !l.trim().is_empty()).unwrap_or_else(|| req.spec.host.clone()),
        ssh_target: target,
        ssh_port: req.spec.port,
        master_pid,
        connection: Some(req.connection.to_string()),
        bound: Some(bound),
    });
    let row = guard.runtime_row(req.runtime_id).ok_or_else(|| PortForwardError::Failed("lost the row".to_string()))?;
    Ok(RuntimeOpened { id: id.to_string(), row, reused: false })
}

// ── The process-wide registry ───────────────────────────────────────────────

static REGISTRY: Mutex<Registry> = Mutex::new(Registry::new());

/// Forward for a tab of project `project_id` on host `host_id` (blocking: it
/// runs `ssh`). Call off the async workers.
pub fn open(
    spec: &RemoteSpec,
    control_path: PathBuf,
    project_id: &str,
    host_id: &str,
    owner: &str,
    remote_host: &str,
    remote_port: u16,
) -> Result<Opened, PortForwardError> {
    open_via(
        &REGISTRY,
        &SshMux,
        &OpenRequest { spec, control_path, project_id, host_id, owner, remote_host, remote_port },
        &pick_local_port,
    )
}

/// Whether `port` on this machine's loopback is the local end of a forward
/// this app made (or is making). The local-model gates refuse such a port:
/// what answers there is another machine's server (`loopback_owner::check`).
/// Needs no `/proc`, so it holds on every OS.
pub fn is_forward_local_port(port: u16) -> bool {
    REGISTRY.lock_ok().holds_local_port(port)
}

pub fn list() -> Vec<ForwardRow> {
    REGISTRY.lock_ok().rows()
}

/// Stop one forward (blocking: `ssh -O cancel`).
pub fn close_id(id: &str) -> bool {
    close_id_via(&REGISTRY, &SshMux, id)
}

/// The tab (PTY id) is gone: its forwards no other tab uses end, a runtime's
/// tunnel included (the tab is that forward's owner by its PTY id). The registry
/// is updated at once; the `ssh -O cancel` runs on a thread of its own, since
/// this is called from PTY teardown and the reader task.
pub fn close_for_tab(owner: &str) {
    // The tab wants no runtime tunnel either: a reconnect must not bring one
    // back for it (`local_runtime::tunnel`, U14).
    crate::services::local_runtime::tunnel::owner_gone(owner);
    let taken = REGISTRY.lock_ok().release_owner(owner);
    if taken.is_empty() {
        return;
    }
    std::thread::spawn(move || cancel_forwards(&SshMux, taken));
}

/// The master on `control_path` is being torn down (blocking).
pub fn close_for_master(control_path: &Path) {
    close_for_master_via(&REGISTRY, &SshMux, control_path);
}

/// A pooled connection `(project, host)` on `control_path` is torn down
/// (blocking). See [`close_for_connection_via`] for `shared`.
pub fn close_for_connection(control_path: &Path, project: &str, host: &str, shared: bool) {
    close_for_connection_via(&REGISTRY, &SshMux, control_path, project, host, shared);
}

/// Forward runtime `runtime_id`'s server at `remote:remote_port` on the
/// machine of `spec` to its socket ([`runtime_socket_path`]), over the master
/// on `control_path`, carried by the pooled connection `connection` (blocking:
/// it runs `ssh`). See [`open_runtime_via`].
pub fn open_runtime(
    spec: &RemoteSpec,
    control_path: PathBuf,
    connection: &str,
    runtime_id: &str,
    owner: &str,
    remote: IpAddr,
    remote_port: u16,
) -> Result<RuntimeOpened, PortForwardError> {
    if !SUPPORTED {
        return Err(PortForwardError::UnsupportedOs);
    }
    let socket = runtime_socket_path(runtime_id)?;
    open_runtime_via(
        &REGISTRY,
        &SshMux,
        &RuntimeRequest { spec, control_path, connection, runtime_id, owner, remote, remote_port, socket },
    )
}

/// Runtime `id`'s forward: the socket to dial and its master. `None` with no
/// forward. Spawns nothing; the caller asks the master (`master_alive`).
pub fn row_for_runtime(id: &str) -> Option<RuntimeRow> {
    REGISTRY.lock_ok().runtime_row(id)
}

/// The owners of runtime `id`'s forward (tabs and `runtime:<id>`).
pub fn runtime_owners(id: &str) -> Vec<String> {
    REGISTRY.lock_ok().runtime_owners(id)
}

/// `owner` releases every forward it holds (blocking: `ssh -O cancel`).
pub fn close_owner(owner: &str) {
    close_owner_via(&REGISTRY, &SshMux, owner);
}

/// Cancel runtime `id`'s forward whatever its owners (blocking). Whether
/// there was one.
pub fn close_runtime(id: &str) -> bool {
    close_runtime_via(&REGISTRY, &SshMux, id)
}

/// Quit: cancel every forward (blocking; bounded by [`MUX_TIMEOUT`] each).
/// A master kept alive by `ControlPersist` must not keep a local port bound
/// after the app is gone.
pub fn close_all() {
    close_all_via(&REGISTRY, &SshMux);
}

#[cfg(test)]
mod tests;
