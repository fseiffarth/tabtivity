//! Who owns a loopback listener (threat-model recheck gap 50, Linux).
//!
//! A loopback port is shared by every account on the machine and, since the
//! agent fence keeps the host's network namespace, by every fenced agent too.
//! "Something answers on 127.0.0.1:N" is therefore not "the service I mean
//! answers there": whoever binds the port while the real service is down gets
//! what is sent to it. This module reads the owner of the listening socket
//! from `/proc/net/tcp{,6}` so a caller can judge the *owner*, not the
//! address. Three callers:
//!
//! * the Ollama transport, every local runtime's (`local_runtime::http_local`)
//!   and the Cut-network relay (`local_lane`), through [`check_connected`]: the
//!   server end of the connection actually made, judged before a byte is sent
//!   (gap 162; a listener table read after the connect passes a squatter that
//!   accepted and then closed its listening socket);
//! * every "is it local?" gate (`services::ollama_client`), through [`check`]
//!   and [`Policy`], and the text completion's pin, through [`pick`];
//! * the phone's OAuth-callback relay (`mobile_control::sign_in`), through
//!   [`own_targets`];
//! * the API proxy's remembered-port start (`api_proxy`), through [`check`];
//! * the API proxy's plain-HTTP custom endpoints on this computer (forward
//!   and `/models` check, gap 156), through [`pick`]: which literal address
//!   to connect to, so a squatter on the other family never gets the key;
//! * the MCP listener's check of who presents a revived token
//!   (`root_mcp_reattach`), through [`peer_descends_from`]: the *client* end
//!   of an accepted connection, mapped to the processes holding it.
//!
//! The parsing is pure and OS-independent; reading `/proc` is Linux only.
//! **macOS and Windows have no check**: [`check`] accepts there, so those
//! builds keep the address-only trust they had (a tracked residual, see
//! `docs/context/server_mode.md`). AppHandle-free and unit-testable.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

/// One socket in `LISTEN` state of a `/proc/net/tcp{,6}` table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Listener {
    pub ip: IpAddr,
    pub port: u16,
    pub uid: u32,
    pub inode: u64,
}

/// An address column of `/proc/net/tcp{,6}` (`0100007F:2CAA`).
fn ip_of(hex: &str) -> Option<IpAddr> {
    // The kernel prints each 32-bit word in host (little-endian) order.
    let words: Vec<u32> = (0..hex.len() / 8).map(|i| u32::from_str_radix(&hex[i * 8..i * 8 + 8], 16).ok()).collect::<Option<_>>()?;
    match words.as_slice() {
        [w] => Some(IpAddr::V4(Ipv4Addr::from(w.to_le_bytes()))),
        [a, b, c, d] => {
            let mut bytes = [0u8; 16];
            for (i, w) in [a, b, c, d].iter().enumerate() {
                bytes[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes());
            }
            Some(IpAddr::V6(Ipv6Addr::from(bytes)).to_canonical())
        }
        _ => None,
    }
}

fn addr_of(field: &str) -> Option<SocketAddr> {
    let (addr, port) = field.split_once(':')?;
    Some(SocketAddr::new(ip_of(addr)?, u16::from_str_radix(port, 16).ok()?))
}

/// One socket in `ESTABLISHED` state (`01`) of a `/proc/net/tcp{,6}` table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Connection {
    pub local: SocketAddr,
    pub remote: SocketAddr,
    pub uid: u32,
    pub inode: u64,
}

/// The established sockets of one `/proc/net/tcp{,6}` table.
pub fn connections(table: &str) -> Vec<Connection> {
    table
        .lines()
        .skip(1)
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            if fields.len() < 10 || fields[3] != "01" {
                return None;
            }
            Some(Connection {
                local: addr_of(fields[1])?,
                remote: addr_of(fields[2])?,
                uid: fields[7].parse().ok()?,
                inode: fields[9].parse().ok()?,
            })
        })
        .collect()
}

/// The socket whose own end is `local` and whose other end is `remote`, in
/// any of `tables`: for an accepted connection, the client's socket is
/// `local` = the peer address, `remote` = the listener's address.
pub fn connection(tables: &[String], local: SocketAddr, remote: SocketAddr) -> Option<Connection> {
    tables.iter().flat_map(|t| connections(t)).find(|c| c.local == local && c.remote == remote && c.inode != 0)
}

/// The `PPid:` of a `/proc/<pid>/status`.
pub fn parent_pid(status: &str) -> Option<u32> {
    status.lines().find_map(|line| line.strip_prefix("PPid:")).and_then(|v| v.trim().parse().ok())
}

/// Whether `pid` is `root` or one of its descendants, walking `parent` up
/// (a bounded walk; a missing or self-referencing parent, or pid 0, ends it
/// with `false`).
pub fn descends_from(pid: u32, root: u32, parent: impl Fn(u32) -> Option<u32>) -> bool {
    let mut current = pid;
    for _ in 0..256 {
        if current == root {
            return true;
        }
        match parent(current) {
            Some(next) if next != 0 && next != current => current = next,
            _ => return false,
        }
    }
    false
}

/// Where the client end of a connection sits against a pane tree
/// ([`peer_tree`]). Only [`PeerTree::Inside`] is accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerTree {
    /// Held, and every holder found descends from the root.
    Inside,
    /// Seen to be someone else's: another account's socket, or a holder of
    /// this account outside the tree.
    Outside,
    /// This account's socket, but no process could be read holding it: a
    /// non-dumpable process hides its `/proc/<pid>/fd` (and its `/proc/<pid>`
    /// reads as root's), so who it is cannot be told.
    Hidden,
    /// No such connection (it closed meanwhile), or no `/proc` to read.
    Unknown,
}

/// [`peer_tree`]'s judgement, with what it reads passed in: the client
/// `socket` (if found), this account's uid, the pids `holders` of an inode
/// finds, and whether a pid `descends` from the root.
pub fn judge_peer(socket: Option<Connection>, uid: u32, holders: impl FnOnce(u64) -> Vec<u32>, descends: impl Fn(u32) -> bool) -> PeerTree {
    let Some(socket) = socket else { return PeerTree::Unknown };
    if socket.uid != uid {
        return PeerTree::Outside;
    }
    let held = holders(socket.inode);
    if held.is_empty() {
        PeerTree::Hidden
    } else if held.iter().all(|pid| descends(*pid)) {
        PeerTree::Inside
    } else {
        PeerTree::Outside
    }
}

/// Whether the client end `peer` of a connection to `server` belongs to
/// processes of this account that all descend from `root` (host pid
/// namespace: a fenced process's bwrap parent sits under the pane that
/// started it), and when not, why ([`PeerTree`]). Only `Inside` passes: no
/// such socket, another account's, no holder found (an unreadable
/// `/proc/<pid>/fd`, a non-dumpable process), or any holder outside the tree
/// fail closed. Linux only; [`PeerTree::Unknown`] elsewhere.
pub fn peer_tree(peer: SocketAddr, server: SocketAddr, root: u32) -> PeerTree {
    #[cfg(target_os = "linux")]
    {
        let parent = |pid: u32| std::fs::read_to_string(format!("/proc/{pid}/status")).ok().as_deref().and_then(parent_pid);
        judge_peer(
            connection(&read_tables(), peer, server),
            own_uid(),
            |inode| proc::walk(inode).into_iter().map(|h| h.pid).collect(),
            |pid| descends_from(pid, root, parent),
        )
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (peer, server, root);
        PeerTree::Unknown
    }
}

/// The listening sockets of one `/proc/net/tcp{,6}` table (`LISTEN` is `0A`).
pub fn listeners(table: &str) -> Vec<Listener> {
    table
        .lines()
        .skip(1)
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            if fields.len() < 8 || fields[3] != "0A" {
                return None;
            }
            let (addr, port) = fields[1].split_once(':')?;
            Some(Listener {
                ip: ip_of(addr)?,
                port: u16::from_str_radix(port, 16).ok()?,
                uid: fields[7].parse().ok()?,
                inode: fields.get(9).and_then(|i| i.parse().ok()).unwrap_or(0),
            })
        })
        .collect()
}

/// Whether a listener bound to `bound` takes connections made to `target`:
/// the same address, or a wildcard. `::` is dual-stack unless the socket asked
/// for `IPV6_V6ONLY`, which `/proc` does not say, so it counts for IPv4 too —
/// the cautious reading for a check that refuses what it matches.
fn covers(bound: IpAddr, target: IpAddr) -> bool {
    bound == target || (bound.is_unspecified() && (bound.is_ipv6() || target.is_ipv4()))
}

/// The callback's targets whose listener belongs to `uid` (hosted plan
/// §5.1): on a server every user shares the loopback, so the relay hands a
/// code only to a listener of the caller's own uid — never to another
/// user's. A listener on the unspecified address counts for its family.
pub fn own_targets(targets: &[SocketAddr], uid: u32, tables: &[String]) -> Vec<SocketAddr> {
    let listening: Vec<Listener> = tables.iter().flat_map(|t| listeners(t)).collect();
    targets
        .iter()
        .copied()
        .filter(|target| listening.iter().any(|l| l.uid == uid && l.port == target.port() && covers(l.ip, target.ip())))
        .collect()
}

/// Whether any account listens where one of `targets` points.
pub fn is_listened_on(targets: &[SocketAddr], tables: &[String]) -> bool {
    let listening: Vec<Listener> = tables.iter().flat_map(|t| listeners(t)).collect();
    targets.iter().any(|target| listening.iter().any(|l| l.port == target.port() && covers(l.ip, target.ip())))
}

/// The `/proc/net/tcp{,6}` tables of this network namespace, unreadable ones
/// left out. Linux only; empty elsewhere.
pub fn read_tables() -> Vec<String> {
    #[cfg(target_os = "linux")]
    {
        ["/proc/net/tcp", "/proc/net/tcp6"].iter().filter_map(|p| std::fs::read_to_string(p).ok()).collect()
    }
    #[cfg(not(target_os = "linux"))]
    {
        Vec::new()
    }
}

// ── Whose listener is acceptable ────────────────────────────────────────────

/// Which listener owners count as "the service I mean". Decision D6 of the
/// recheck plan: the account's own uid (unless the listener sits in a fence),
/// root, a system account (below `SYS_UID_MAX`, which covers an `ollama`
/// service user) and one uid the user, or the hosted administrator, names. On
/// a hosted server the daemon's own uid is a *tenant*, not the service, so
/// there only root, system accounts and the administrator's named uid pass.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Policy {
    pub own_uid: u32,
    pub named_uid: Option<u32>,
    /// The highest uid that is a system account; `0` leaves only root.
    pub system_max: u32,
    pub server: bool,
}

impl Policy {
    /// This process's policy, with the uid the caller's configuration names
    /// (`Settings::ollama_listener_uid`, or the server policy file's).
    pub fn current(named_uid: Option<u32>) -> Policy {
        Policy { own_uid: own_uid(), named_uid, system_max: system_uid_max(), server: crate::services::server::is_server() }
    }
}

fn own_uid() -> u32 {
    #[cfg(unix)]
    {
        // SAFETY: getuid has no preconditions.
        unsafe { libc::getuid() }
    }
    #[cfg(not(unix))]
    {
        u32::MAX
    }
}

/// The highest system uid from `login.defs` text: `SYS_UID_MAX`, else just
/// under `UID_MIN` (default 1000), and never at or above `UID_MIN`. Pure.
pub fn system_uid_max_in(defs: &str) -> u32 {
    let value = |key: &str| {
        defs.lines()
            .filter_map(|line| {
                let mut words = line.split('#').next().unwrap_or("").split_whitespace();
                (words.next() == Some(key)).then(|| words.next().and_then(|v| v.parse::<u32>().ok())).flatten()
            })
            .next_back()
    };
    let uid_min = value("UID_MIN").filter(|m| *m > 0).unwrap_or(1000);
    value("SYS_UID_MAX").unwrap_or(uid_min - 1).min(uid_min - 1)
}

fn system_uid_max() -> u32 {
    static MAX: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *MAX.get_or_init(|| system_uid_max_in(&std::fs::read_to_string("/etc/login.defs").unwrap_or_default()))
}

/// Where the processes holding an own-uid listener run, relative to this one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Placement {
    /// All in this process's pid namespace.
    Here,
    /// At least one in another pid namespace: a fence.
    Elsewhere,
    /// Not found, or not readable.
    Unknown,
    /// A holder is an `ssh` process: a port forward, whose far end is another
    /// machine's server ([`held_by_ssh`]).
    Forwarded,
}

/// Why a listener was not accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// Another account's.
    Other { uid: u32 },
    /// This account's, but inside another pid namespace — a fenced agent.
    Fenced,
    /// This account's, and its process could not be found to judge.
    Unknown,
    /// A tunnel to another machine holds the port: an `ssh` process (a port
    /// forward, a clicked `localhost` link of a remote tab), or a local port
    /// this app's own forwards bound ([`forward_refusal`]). What answers there
    /// is another computer's server, never this one's.
    Forwarded,
}

impl Refusal {
    /// A sentence for the user, naming `endpoint` (`host:port`). It names no
    /// server or setting: Ollama's gate and every other local runtime's word it
    /// alike, and a caller adds the name of its own uid setting.
    pub fn describe(&self, endpoint: &str) -> String {
        match self {
            Refusal::Other { uid } => format!(
                "another account (uid {uid}) is listening on {endpoint}, not this account, root or a system service, so nothing is sent to it. \
                 If that is your server, name its uid as the server's listener uid in the settings."
            ),
            Refusal::Fenced => format!(
                "a sandboxed process (an agent's, not a service you started) is listening on {endpoint}, so nothing is sent to it. \
                 Stop it, or start the server outside the sandbox."
            ),
            Refusal::Unknown => format!(
                "the process listening on {endpoint} could not be identified, so nothing is sent to it."
            ),
            Refusal::Forwarded => format!(
                "{endpoint} is a port forward (an ssh tunnel) to another machine, not a server on this computer, so nothing is sent to it. \
                 Stop the forward, or start the server here on another port."
            ),
        }
    }
}

/// Whether a program file name is OpenSSH's client: the stem is `ssh`
/// (`ssh.exe` on Windows; compared by stem, never by a path, and any case).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn is_ssh_exe(name: &str) -> bool {
    std::path::Path::new(name).file_stem().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("ssh"))
}

/// Whether any holder of a listening socket runs `ssh`, given the file names of
/// the holders' executables (`None`: unreadable). An `ssh` ControlMaster binds
/// a `-L` forward's local end, so a loopback port it holds is another
/// machine's server — however plainly this account owns the socket.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn held_by_ssh<'a>(exes: impl IntoIterator<Item = Option<&'a str>>) -> bool {
    exes.into_iter().flatten().any(is_ssh_exe)
}

/// The refusal for a loopback `port` this app's own port forwards bound,
/// where `forwarded` says whether one holds it
/// ([`crate::services::port_forward::is_forward_local_port`]). It needs no
/// `/proc`, so it holds on every OS. A host that is not a loopback name or
/// literal is not judged. Pure.
pub fn forward_refusal(host: &str, port: u16, forwarded: impl Fn(u16) -> bool) -> Result<(), Refusal> {
    if targets_of(host).iter().any(IpAddr::is_loopback) && forwarded(port) {
        return Err(Refusal::Forwarded);
    }
    Ok(())
}

/// Judge one listener owner. `placement` is asked only for the account's own
/// uid. Pure.
pub fn judge(uid: u32, placement: impl FnOnce() -> Placement, policy: &Policy) -> Result<(), Refusal> {
    if !policy.server && uid == policy.own_uid {
        return match placement() {
            Placement::Here => Ok(()),
            Placement::Elsewhere => Err(Refusal::Fenced),
            Placement::Unknown => Err(Refusal::Unknown),
            Placement::Forwarded => Err(Refusal::Forwarded),
        };
    }
    if uid == 0 || uid <= policy.system_max || policy.named_uid == Some(uid) {
        Ok(())
    } else {
        Err(Refusal::Other { uid })
    }
}

/// The loopback addresses a connection to `host` may reach. `localhost` and
/// `*.localhost` are both families, as the system's resolver may pick either.
/// IPv4 first: the order [`pick_in`] prefers them in.
pub(crate) fn targets_of(host: &str) -> Vec<IpAddr> {
    match host.trim_matches(['[', ']']).parse::<IpAddr>() {
        Ok(ip) if ip.is_unspecified() => vec![if ip.is_ipv4() { Ipv4Addr::LOCALHOST.into() } else { Ipv6Addr::LOCALHOST.into() }],
        Ok(ip) => vec![ip],
        Err(_) => vec![Ipv4Addr::LOCALHOST.into(), Ipv6Addr::LOCALHOST.into()],
    }
}

/// [`check`] against given tables, with `placement` standing in for the
/// `/proc` walk. No listener at all is accepted: this is a question about the
/// listeners, never permission to send. A connection is judged by its own
/// server end ([`check_connected`]), never by this table: a squatter that
/// accepted and closed its listener has left no row here (gap 162). Pure.
pub fn check_in(
    tables: &[String],
    host: &str,
    port: u16,
    policy: &Policy,
    placement: &dyn Fn(u64) -> Placement,
) -> Result<(), Refusal> {
    let targets = targets_of(host);
    tables
        .iter()
        .flat_map(|t| listeners(t))
        .filter(|l| l.port == port && targets.iter().any(|t| covers(l.ip, *t)))
        .try_for_each(|l| judge(l.uid, || placement(l.inode), policy))
}

/// Whether every listener a connection to `host:port` could reach is
/// acceptable under `policy`. `trusted_pids` are processes this app started
/// itself (an `ollama serve` it spawned): a listener they hold passes even
/// where the pid-namespace test would not. A port the app's own port forwards
/// hold is refused on every OS ([`forward_refusal`]); the owner test is Linux only.
pub fn check(host: &str, port: u16, policy: &Policy, trusted_pids: &[u32]) -> Result<(), Refusal> {
    forward_refusal(host, port, crate::services::port_forward::is_forward_local_port)?;
    #[cfg(target_os = "linux")]
    {
        check_in(&read_tables(), host, port, policy, &|inode| proc::placement_of(inode, trusted_pids))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (host, port, policy, trusted_pids);
        Ok(())
    }
}

// ── The connection actually made (gap 162) ──────────────────────────────────

/// The server end of a connection whose client end is `ours` and whose server
/// end is `theirs`, in any of `tables`: the socket whose own address is
/// `theirs` and whose other end is `ours`, in `ESTABLISHED` state. Its inode is
/// `0` until the server has accepted it. Pure.
pub fn server_end(tables: &[String], ours: SocketAddr, theirs: SocketAddr) -> Option<Connection> {
    let canonical = |a: SocketAddr| SocketAddr::new(a.ip().to_canonical(), a.port());
    let (ours, theirs) = (canonical(ours), canonical(theirs));
    tables.iter().flat_map(|t| connections(t)).find(|c| c.local == theirs && c.remote == ours)
}

/// Whether [`judge_connected`] needs the holder of the server end, which only
/// an accepted socket (a nonzero inode) can name.
fn needs_holder(uid: u32, policy: &Policy) -> bool {
    !policy.server && uid == policy.own_uid
}

/// Judge the server end of a connection ([`server_end`]) by the rules of
/// [`judge`], with `placement` standing in for the `/proc` walk. No such socket,
/// or an own-uid one not yet accepted, is [`Refusal::Unknown`]: once a connect
/// succeeded, "nobody there" means whoever accepted it went away, and a
/// listener that closed after accepting is exactly the squatter to refuse. Pure.
pub fn judge_connected(socket: Option<Connection>, policy: &Policy, placement: &dyn Fn(u64) -> Placement) -> Result<(), Refusal> {
    let Some(socket) = socket else { return Err(Refusal::Unknown) };
    if socket.inode == 0 && needs_holder(socket.uid, policy) {
        return Err(Refusal::Unknown);
    }
    judge(socket.uid, || placement(socket.inode), policy)
}

/// Whether the server end of the connected `stream` is acceptable under
/// `policy` (gap 162): the socket the kernel actually joined this connection
/// to, read from `/proc/net/tcp{,6}` by both ends' addresses, and its holders
/// found by its inode. Unlike [`check`] this cannot be passed by a listener that
/// accepted and closed (the accepted socket outlives it, and it is what is
/// judged), nor by a squatter on the other family of `localhost` beside a
/// server on one (the family reached is the one judged). A peer that is not a
/// loopback address is another machine's and not judged. Ask it after the
/// connect and before anything is written. Waits up to `accept_wait` for the
/// server to accept (until then its end has no inode, so no holder to judge). `trusted_pids` as in [`check`]. Off Linux only the
/// app's own port forwards are refused, as in [`check`].
pub fn check_connected(stream: &std::net::TcpStream, policy: &Policy, trusted_pids: &[u32], accept_wait: Duration) -> Result<(), Refusal> {
    let (Ok(ours), Ok(theirs)) = (stream.local_addr(), stream.peer_addr()) else { return Err(Refusal::Unknown) };
    if !theirs.ip().to_canonical().is_loopback() {
        return Ok(());
    }
    if crate::services::port_forward::is_forward_local_port(theirs.port()) {
        return Err(Refusal::Forwarded);
    }
    #[cfg(target_os = "linux")]
    {
        let socket = await_server_end(ours, theirs, policy, accept_wait, read_tables);
        // Not through the holders cache: every connection is a new socket.
        judge_connected(socket, policy, &|inode| proc::placement_in(&proc::walk(inode), trusted_pids))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (ours, policy, trusted_pids, accept_wait);
        Ok(())
    }
}

/// The server end of the connection `ours` → `theirs` as `tables` reads it,
/// read again (a short, growing pause between reads) until it is there and,
/// where its holder is needed, accepted, or `wait` is spent: right after a
/// connect returns, the server's end may still be in the handshake or in the
/// accept queue. What was last seen is returned.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn await_server_end(ours: SocketAddr, theirs: SocketAddr, policy: &Policy, wait: Duration, tables: impl Fn() -> Vec<String>) -> Option<Connection> {
    let deadline = std::time::Instant::now() + wait;
    let mut pause = Duration::from_millis(1);
    loop {
        let seen = server_end(&tables(), ours, theirs);
        let settled = seen.is_some_and(|c| c.inode != 0 || !needs_holder(c.uid, policy));
        if settled || std::time::Instant::now() >= deadline {
            return seen;
        }
        std::thread::sleep(pause.min(deadline.saturating_duration_since(std::time::Instant::now())));
        pause = (pause * 2).min(Duration::from_millis(50));
    }
}

/// Which literal loopback address a connection should be made to, so that
/// the listener judged is the listener reached (gap 156): a caller that hands
/// the name `localhost` to a resolver lets it pick the family, and a squatter
/// on the family the real server left free (`[::1]:P` beside a server bound
/// to `127.0.0.1:P` only) wins.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pick {
    /// The first candidate something listens on with every listener that
    /// reaches it acceptable. Connect to this address, not to the name.
    At(IpAddr),
    /// Something listens, but no candidate's listeners all pass: the first
    /// refusal met.
    Refused(Refusal),
    /// Nothing listens on any candidate.
    Nobody,
}

/// [`pick`] against given tables, with `placement` standing in for the
/// `/proc` walk. `candidates` in the caller's order of preference
/// ([`targets_of`]). Pure.
pub fn pick_in(tables: &[String], candidates: &[IpAddr], port: u16, policy: &Policy, placement: &dyn Fn(u64) -> Placement) -> Pick {
    let listening: Vec<Listener> = tables.iter().flat_map(|t| listeners(t)).filter(|l| l.port == port).collect();
    let mut refused = None;
    for target in candidates {
        let reaching: Vec<&Listener> = listening.iter().filter(|l| covers(l.ip, *target)).collect();
        if reaching.is_empty() {
            continue;
        }
        match reaching.iter().try_for_each(|l| judge(l.uid, || placement(l.inode), policy)) {
            Ok(()) => return Pick::At(*target),
            Err(refusal) => {
                refused.get_or_insert(refusal);
            }
        }
    }
    refused.map_or(Pick::Nobody, Pick::Refused)
}

/// Which of `candidates` to connect to on `port` ([`Pick`]). `None` where the
/// owner cannot be told — everywhere but Linux: the caller then falls back to
/// address-only trust, as [`check`] does there.
pub fn pick(candidates: &[IpAddr], port: u16, policy: &Policy, trusted_pids: &[u32]) -> Option<Pick> {
    if candidates.iter().any(IpAddr::is_loopback) && crate::services::port_forward::is_forward_local_port(port) {
        return Some(Pick::Refused(Refusal::Forwarded));
    }
    #[cfg(target_os = "linux")]
    {
        Some(pick_in(&read_tables(), candidates, port, policy, &|inode| proc::placement_of(inode, trusted_pids)))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (candidates, port, policy, trusted_pids);
        None
    }
}

#[cfg(target_os = "linux")]
mod proc {
    use super::Placement;
    use std::collections::HashMap;
    use std::os::unix::fs::MetadataExt;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    /// A process holding a listening socket.
    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct Held {
        pub pid: u32,
        /// In this process's pid namespace.
        pub here: bool,
        /// The file name of its executable, `(deleted)` marker dropped.
        pub exe: Option<String>,
    }

    /// A listener's holders are reused this long. The key is the socket's
    /// inode, which a new listener never shares, so a squatter that takes the
    /// port over is looked at afresh.
    const HOLDERS_TTL: Duration = Duration::from_secs(10);
    type Cache = HashMap<u64, (Instant, Vec<Held>)>;
    static HOLDERS: Mutex<Option<Cache>> = Mutex::new(None);

    /// The processes of this uid holding a descriptor on socket `inode`. Only
    /// this uid's processes are looked at: a listener of another uid is judged
    /// by the uid.
    pub fn walk(inode: u64) -> Vec<Held> {
        let needle = format!("socket:[{inode}]");
        let ours = std::fs::read_link("/proc/self/ns/pid").ok();
        // SAFETY: getuid has no preconditions.
        let uid = unsafe { libc::getuid() };
        let mut found = Vec::new();
        let Ok(entries) = std::fs::read_dir("/proc") else { return found };
        for entry in entries.flatten() {
            let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) else { continue };
            if entry.metadata().map(|m| m.uid()).ok() != Some(uid) {
                continue;
            }
            let Ok(fds) = std::fs::read_dir(entry.path().join("fd")) else { continue };
            let holds = fds.flatten().any(|fd| std::fs::read_link(fd.path()).is_ok_and(|t| t.as_os_str() == needle.as_str()));
            if holds {
                let theirs = std::fs::read_link(entry.path().join("ns/pid")).ok();
                let exe = std::fs::read_link(entry.path().join("exe")).ok().and_then(|p| {
                    let name = p.file_name()?.to_str()?.to_string();
                    Some(name.strip_suffix(" (deleted)").map(str::to_string).unwrap_or(name))
                });
                found.push(Held { pid, here: ours.is_some() && ours == theirs, exe });
            }
        }
        found
    }

    pub fn holders_of(inode: u64) -> Vec<Held> {
        if inode == 0 {
            return Vec::new();
        }
        let now = Instant::now();
        {
            let mut slot = HOLDERS.lock().unwrap_or_else(|p| p.into_inner());
            let map = slot.get_or_insert_with(HashMap::new);
            map.retain(|_, (at, _)| now.saturating_duration_since(*at) < HOLDERS_TTL);
            if let Some((_, held)) = map.get(&inode) {
                return held.clone();
            }
        }
        let found = walk(inode);
        if !found.is_empty() {
            HOLDERS.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(HashMap::new).insert(inode, (now, found.clone()));
        }
        found
    }

    /// Drop the cached holders of `inode`, so the next look walks `/proc`
    /// again.
    #[cfg(test)]
    pub fn forget(inode: u64) {
        if let Some(map) = HOLDERS.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            map.remove(&inode);
        }
    }

    pub fn placement_of(inode: u64, trusted_pids: &[u32]) -> Placement {
        placement_in(&holders_of(inode), trusted_pids)
    }

    /// Where `holders` run. A holder that is `ssh` outranks the rest: the
    /// socket is a forward's local end, however it is placed.
    pub fn placement_in(holders: &[Held], trusted_pids: &[u32]) -> Placement {
        if holders.is_empty() {
            Placement::Unknown
        } else if super::held_by_ssh(holders.iter().map(|h| h.exe.as_deref())) {
            Placement::Forwarded
        } else if holders.iter().all(|h| h.here || trusted_pids.contains(&h.pid)) {
            Placement::Here
        } else {
            Placement::Elsewhere
        }
    }
}

/// One process-side view of a listener on a loopback port, for a caller that
/// wants to know *who* holds it rather than whether to trust it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Occupant {
    pub uid: u32,
    /// This account's, in another pid namespace (a fenced agent).
    pub fenced: bool,
    /// This account's, in this pid namespace, running the same program as this
    /// process — another instance of the app. Never true for anyone else's.
    pub same_program: bool,
    /// Whether the holding processes were found (always false for another
    /// account's, which are not looked at).
    pub identified: bool,
}

/// The listeners a connection to `127.0.0.1:port` could reach. Empty when none
/// is found, and everywhere but Linux.
pub fn occupants(port: u16) -> Vec<Occupant> {
    #[cfg(target_os = "linux")]
    {
        let own = own_uid();
        let me = std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()));
        let targets = [IpAddr::from(Ipv4Addr::LOCALHOST)];
        read_tables()
            .iter()
            .flat_map(|t| listeners(t))
            .filter(|l| l.port == port && targets.iter().any(|t| covers(l.ip, *t)))
            .map(|l| {
                let held = if l.uid == own { proc::holders_of(l.inode) } else { Vec::new() };
                Occupant {
                    uid: l.uid,
                    fenced: held.iter().any(|h| !h.here),
                    same_program: !held.is_empty() && held.iter().all(|h| h.here && h.exe.is_some() && h.exe == me),
                    identified: !held.is_empty(),
                }
            })
            .collect()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = port;
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const V4: &str = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 0100007F:2CAA 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 5001 1 0000000000000000 100 0 0 10 0\n\
   1: 00000000:1F95 00000000:0000 0A 00000000:00000000 00:00000000 00000000   110        0 5002 1 0000000000000000 100 0 0 10 0\n\
   2: 0100007F:0BB8 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1001        0 5003 1 0000000000000000 100 0 0 10 0\n";
    const V6: &str = "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 00000000000000000000000001000000:2CAA 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1002        0 5004 1 0000000000000000 100 0 0 10 0\n\
   1: 00000000000000000000000000000000:3039 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 5005 1 0000000000000000 100 0 0 10 0\n\
   2: 0000000000000000FFFF00000100007F:3A98 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 5006 1 0000000000000000 100 0 0 10 0\n";

    fn policy() -> Policy {
        Policy { own_uid: 1001, named_uid: None, system_max: 999, server: false }
    }

    #[test]
    fn parses_listeners_with_their_owner_and_inode() {
        let found = listeners(V4);
        assert_eq!(found.len(), 2, "the connected socket is no listener");
        assert_eq!(found[0], Listener { ip: Ipv4Addr::LOCALHOST.into(), port: 11434, uid: 1001, inode: 5001 });
        assert_eq!(found[1].port, 8085);
        let six = listeners(V6);
        assert_eq!(six[0], Listener { ip: Ipv6Addr::LOCALHOST.into(), port: 11434, uid: 1002, inode: 5004 });
        assert!(six[1].ip.is_unspecified());
        assert_eq!(six[2].ip, IpAddr::V4(Ipv4Addr::LOCALHOST), "a mapped address is the v4 one");
    }

    #[test]
    fn a_listener_covers_its_own_address_and_wildcards() {
        let v4: IpAddr = Ipv4Addr::LOCALHOST.into();
        let v6: IpAddr = Ipv6Addr::LOCALHOST.into();
        assert!(covers(v4, v4) && covers(v6, v6) && !covers(v4, v6) && !covers(v6, v4));
        assert!(covers(Ipv4Addr::UNSPECIFIED.into(), v4) && !covers(Ipv4Addr::UNSPECIFIED.into(), v6));
        assert!(covers(Ipv6Addr::UNSPECIFIED.into(), v6) && covers(Ipv6Addr::UNSPECIFIED.into(), v4), "dual stack");
    }

    #[test]
    fn only_the_callers_own_listener_gets_the_code() {
        let tables = [V4.to_string(), V6.to_string()];
        let both = ["127.0.0.1:11434".parse().unwrap(), "[::1]:11434".parse().unwrap()];
        assert_eq!(own_targets(&both, 1001, &tables), vec![both[0]]);
        assert_eq!(own_targets(&both, 1002, &tables), vec![both[1]]);
        assert!(own_targets(&both, 1003, &tables).is_empty(), "nobody else's listener");
        let any: [SocketAddr; 1] = ["127.0.0.1:8085".parse().unwrap()];
        assert_eq!(own_targets(&any, 110, &tables).len(), 1, "an unspecified-address listener counts");
        assert!(own_targets(&any, 1002, &tables).is_empty());
        let dual: [SocketAddr; 1] = ["127.0.0.1:12345".parse().unwrap()];
        assert_eq!(own_targets(&dual, 1001, &tables).len(), 1, "`::` also takes v4");
    }

    #[test]
    fn reads_the_system_uid_range_from_login_defs() {
        assert_eq!(system_uid_max_in(""), 999);
        assert_eq!(system_uid_max_in("UID_MIN 500\n"), 499);
        assert_eq!(system_uid_max_in("# SYS_UID_MAX 100\nSYS_UID_MAX   800 # note\nUID_MIN 1000\n"), 800);
        assert_eq!(system_uid_max_in("SYS_UID_MAX 5000\nUID_MIN 1000\n"), 999, "never into the login range");
        assert_eq!(system_uid_max_in("UID_MIN 0\n"), 999);
    }

    #[test]
    fn judges_owners_by_the_decided_rules() {
        let here = || Placement::Here;
        let p = policy();
        assert_eq!(judge(1001, here, &p), Ok(()), "own uid, not in a fence");
        assert_eq!(judge(1001, || Placement::Elsewhere, &p), Err(Refusal::Fenced));
        assert_eq!(judge(1001, || Placement::Unknown, &p), Err(Refusal::Unknown));
        assert_eq!(judge(0, || unreachable!(), &p), Ok(()), "root");
        assert_eq!(judge(110, || unreachable!(), &p), Ok(()), "the ollama service user");
        assert_eq!(judge(999, || unreachable!(), &p), Ok(()));
        assert_eq!(judge(1002, here, &p), Err(Refusal::Other { uid: 1002 }));
        assert_eq!(judge(65534, here, &p), Err(Refusal::Other { uid: 65534 }), "nobody is not a service");
        let named = Policy { named_uid: Some(1002), ..p.clone() };
        assert_eq!(judge(1002, || unreachable!(), &named), Ok(()));
        let own_named = Policy { named_uid: Some(1001), ..p.clone() };
        assert_eq!(judge(1001, || Placement::Elsewhere, &own_named), Err(Refusal::Fenced), "naming your own uid does not lift the fence rule");
        let low_own = Policy { own_uid: 500, system_max: 999, ..p.clone() };
        assert_eq!(judge(500, || Placement::Elsewhere, &low_own), Err(Refusal::Fenced), "a low own uid is still own");
        let server = Policy { server: true, ..p.clone() };
        assert_eq!(judge(1001, here, &server), Err(Refusal::Other { uid: 1001 }), "a tenant is not the service");
        assert_eq!(judge(110, here, &server), Ok(()));
        assert_eq!(judge(1500, here, &Policy { named_uid: Some(1500), ..server }), Ok(()), "the administrator's");
    }

    #[test]
    fn checks_every_listener_a_connection_could_reach() {
        let tables = [V4.to_string(), V6.to_string()];
        let p = policy();
        let here = |_: u64| Placement::Here;
        // 11434: 127.0.0.1 is uid 1001 (own), ::1 is uid 1002 (another account).
        assert_eq!(check_in(&tables, "127.0.0.1", 11434, &p, &here), Ok(()));
        assert_eq!(check_in(&tables, "::1", 11434, &p, &here), Err(Refusal::Other { uid: 1002 }));
        assert_eq!(check_in(&tables, "localhost", 11434, &p, &here), Err(Refusal::Other { uid: 1002 }), "either family may answer");
        assert_eq!(check_in(&tables, "localhost", 11434, &p, &|_| Placement::Elsewhere), Err(Refusal::Fenced));
        assert_eq!(check_in(&tables, "0.0.0.0", 8085, &p, &here), Ok(()), "a system account's wildcard listener");
        assert_eq!(check_in(&tables, "127.0.0.1", 9, &p, &here), Ok(()), "no listener, nothing to refuse");
        assert!(Refusal::Fenced.describe("127.0.0.1:11434").contains("127.0.0.1:11434"));
    }

    /// Gap 156: `localhost` names both families. The address picked is one
    /// whose every listener passes, so a squatter on the family the real
    /// server left free receives nothing, whichever family that is.
    #[test]
    fn picks_the_family_whose_listener_passes() {
        let v4: IpAddr = Ipv4Addr::LOCALHOST.into();
        let v6: IpAddr = Ipv6Addr::LOCALHOST.into();
        let both = targets_of("localhost");
        assert_eq!(both, [v4, v6]);
        // 11434: 127.0.0.1 is own (inode 5001), ::1 another account's.
        let tables = [V4.to_string(), V6.to_string()];
        let p = policy();
        let here = |_: u64| Placement::Here;
        assert_eq!(pick_in(&tables, &both, 11434, &p, &here), Pick::At(v4));
        assert_eq!(pick_in(&tables, &[v6], 11434, &p, &here), Pick::Refused(Refusal::Other { uid: 1002 }));
        // The own listener on 127.0.0.1 is a fenced squatter: the other
        // account's is no better, so nothing is picked.
        assert_eq!(pick_in(&tables, &both, 11434, &p, &|_| Placement::Elsewhere), Pick::Refused(Refusal::Fenced));
        // Real server on ::1, fenced squatter on 127.0.0.1 (both own uid).
        let squat = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 7001 1 0000000000000000 100 0 0 10 0\n";
        let real = "  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n\
   0: 00000000000000000000000001000000:1F90 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 7002 1 0000000000000000 100 0 0 10 0\n";
        let tables = [squat.to_string(), real.to_string()];
        let fenced_v4 = |inode: u64| if inode == 7001 { Placement::Elsewhere } else { Placement::Here };
        assert_eq!(pick_in(&tables, &both, 8080, &p, &fenced_v4), Pick::At(v6), "the squatter on 127.0.0.1 is passed over");
        let fenced_v6 = |inode: u64| if inode == 7002 { Placement::Elsewhere } else { Placement::Here };
        assert_eq!(pick_in(&tables, &both, 8080, &p, &fenced_v6), Pick::At(v4), "and the one on ::1");
        assert_eq!(pick_in(&tables, &[v4], 8080, &p, &fenced_v4), Pick::Refused(Refusal::Fenced), "a literal address has no other");
        assert_eq!(pick_in(&tables, &both, 9, &p, &here), Pick::Nobody);
        // A dual-stack wildcard reaches both; a second (SO_REUSEPORT)
        // listener on the same address is judged too.
        let shared = format!("{squat}   1: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 7003 1 0000000000000000 100 0 0 10 0\n");
        let one_fenced = |inode: u64| if inode == 7003 { Placement::Elsewhere } else { Placement::Here };
        assert_eq!(pick_in(&[shared], &[v4], 8080, &p, &one_fenced), Pick::Refused(Refusal::Fenced));
    }

    #[test]
    fn an_ssh_holder_is_found_by_the_files_stem() {
        for name in ["ssh", "ssh.exe", "SSH.EXE"] {
            assert!(is_ssh_exe(name), "{name}");
        }
        for name in ["ollama", "sshd", "ssh-agent", "autossh", "mosh", "sshuttle", ""] {
            assert!(!is_ssh_exe(name), "{name}");
        }
        assert!(held_by_ssh([Some("ollama"), None, Some("ssh")]), "any holder is enough");
        assert!(!held_by_ssh([Some("ollama"), None]));
        assert!(!held_by_ssh(std::iter::empty::<Option<&str>>()));
    }

    #[test]
    fn a_forwarded_listener_is_refused_even_as_this_accounts_own() {
        // The regression: an `ssh` master of this uid, in this pid namespace,
        // holding 127.0.0.1:11434 as a `-L` forward's local end.
        let tables = [V4.to_string()];
        let p = policy();
        assert_eq!(check_in(&tables, "127.0.0.1", 11434, &p, &|_| Placement::Forwarded), Err(Refusal::Forwarded));
        assert_eq!(check_in(&tables, "localhost", 11434, &p, &|_| Placement::Forwarded), Err(Refusal::Forwarded));
        assert_eq!(check_in(&tables, "127.0.0.1", 11434, &p, &|_| Placement::Here), Ok(()), "a real local server still passes");
        assert_eq!(judge(1001, || Placement::Forwarded, &p), Err(Refusal::Forwarded));
        let v4: IpAddr = Ipv4Addr::LOCALHOST.into();
        assert_eq!(pick_in(&tables, &[v4], 11434, &p, &|_| Placement::Forwarded), Pick::Refused(Refusal::Forwarded));
        // Naming the own uid as the listener uid does not lift it.
        let named = Policy { named_uid: Some(1001), ..p };
        assert_eq!(judge(1001, || Placement::Forwarded, &named), Err(Refusal::Forwarded));
    }

    #[test]
    fn a_port_of_this_apps_own_forwards_is_refused_on_loopback_only() {
        let held = |port: u16| port == 11434;
        for host in ["127.0.0.1", "localhost", "[::1]", "0.0.0.0", "model.localhost"] {
            assert_eq!(forward_refusal(host, 11434, held), Err(Refusal::Forwarded), "{host}");
        }
        assert_eq!(forward_refusal("127.0.0.1", 11500, held), Ok(()), "another port");
        assert_eq!(forward_refusal("192.0.2.7", 11434, held), Ok(()), "not a loopback address");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn holders_running_ssh_place_the_listener_as_forwarded() {
        let held = |pid, here, exe: Option<&str>| proc::Held { pid, here, exe: exe.map(str::to_string) };
        assert_eq!(proc::placement_in(&[held(1, true, Some("ssh"))], &[]), Placement::Forwarded);
        assert_eq!(proc::placement_in(&[held(1, true, Some("ollama")), held(2, true, Some("ssh"))], &[]), Placement::Forwarded);
        assert_eq!(proc::placement_in(&[held(1, false, Some("ssh"))], &[1]), Placement::Forwarded, "trust does not lift it");
        assert_eq!(proc::placement_in(&[held(1, true, Some("ollama"))], &[]), Placement::Here);
        assert_eq!(proc::placement_in(&[held(1, true, None)], &[]), Placement::Here);
        assert_eq!(proc::placement_in(&[held(1, false, Some("ollama"))], &[]), Placement::Elsewhere);
        assert_eq!(proc::placement_in(&[], &[]), Placement::Unknown);
    }

    /// The wording names the endpoint and no particular server or setting:
    /// Ollama and every other local runtime share it.
    #[test]
    fn a_refusal_is_worded_for_any_server() {
        for refusal in [Refusal::Other { uid: 1002 }, Refusal::Fenced, Refusal::Unknown, Refusal::Forwarded] {
            let text = refusal.describe("127.0.0.1:1234");
            assert!(text.contains("127.0.0.1:1234"), "{text}");
            assert!(!text.to_ascii_lowercase().contains("ollama"), "{text}");
        }
        assert!(Refusal::Other { uid: 1002 }.describe("127.0.0.1:1234").contains("uid 1002"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn finds_this_processs_own_listener_in_its_own_namespace() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let p = Policy::current(None);
        assert_eq!(check("127.0.0.1", port, &p, &[]), Ok(()));
        // The same listener, but this process's pid namespace is pretended away.
        let theirs: Vec<Listener> = listeners(&read_tables().join("\n")).into_iter().filter(|l| l.port == port).collect();
        assert_eq!(theirs.len(), 1);
        let inode = theirs[0].inode;
        // Other tests of this binary fork children all the time. Between fork
        // and exec a child holds a copy of every descriptor, this listener's
        // too, and may already be in a new pid namespace (a fence probe) or
        // be switching program, so a single walk can see a second, foreign
        // holder. That window is brief: look again, uncached, until it closes.
        fn settled<T: PartialEq + std::fmt::Debug>(inode: u64, want: &T, mut look: impl FnMut() -> T) -> T {
            let mut seen = look();
            for _ in 0..100 {
                if &seen == want { break; }
                proc::forget(inode);
                std::thread::sleep(std::time::Duration::from_millis(20));
                seen = look();
            }
            seen
        }
        assert_eq!(settled(inode, &Placement::Here, || proc::placement_of(inode, &[])), Placement::Here);
        assert_eq!(proc::placement_of(u64::MAX - 1, &[]), Placement::Unknown, "no holder is not a pass");
        let want = vec![Occupant { uid: own_uid(), fenced: false, same_program: true, identified: true }];
        assert_eq!(settled(inode, &want, || occupants(port)), want);
        assert!(occupants(1).is_empty());
    }

    // ── the client end of a connection (revived MCP tokens) ───────────────

    #[test]
    fn parses_established_sockets_and_finds_a_connection_by_both_ends() {
        let found = connections(V4);
        assert_eq!(found.len(), 1, "listeners are not connections");
        let local: SocketAddr = "127.0.0.1:3000".parse().unwrap();
        let remote: SocketAddr = "127.0.0.1:54321".parse().unwrap();
        assert_eq!(found[0], Connection { local, remote, uid: 1001, inode: 5003 });
        let tables = [V6.to_string(), V4.to_string()];
        assert_eq!(connection(&tables, local, remote).map(|c| c.inode), Some(5003));
        assert_eq!(connection(&tables, remote, local), None, "the other end is another socket");
        assert!(connections(V6).is_empty());
    }

    #[test]
    fn the_parent_pid_of_a_status_file() {
        let status = "Name:\tclaude\nUmask:\t0022\nState:\tS (sleeping)\nTgid:\t4242\nPid:\t4242\nPPid:\t4200\nTracerPid:\t0\n";
        assert_eq!(parent_pid(status), Some(4200));
        assert_eq!(parent_pid("Name:\tx\n"), None);
    }

    /// The pane's tree: pane 100 → bwrap 110 → bwrap 111 (the fence's init)
    /// → agent 120 → MCP helper 130. Another project's fence hangs off 1.
    #[test]
    fn the_ancestry_walk_reaches_the_pane_through_the_fence() {
        let parents = std::collections::HashMap::from([(130, 120), (120, 111), (111, 110), (110, 100), (100, 50), (50, 1), (210, 200), (200, 1)]);
        let parent = |pid: u32| parents.get(&pid).copied();
        assert!(descends_from(130, 100, parent), "a fenced helper is inside");
        assert!(descends_from(100, 100, parent), "the pane process itself");
        assert!(!descends_from(210, 100, parent), "another fence is outside");
        assert!(!descends_from(50, 100, parent), "an ancestor of the pane is outside");
        assert!(!descends_from(999, 100, parent), "an unreadable parent: fail closed");
        assert!(!descends_from(7, 100, |_| Some(7)), "a loop ends");
    }

    /// A real loopback connection: its client end is found and judged by who
    /// holds it — this test process is inside its own tree, and outside the
    /// tree of a child it started.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_real_peer_is_judged_by_its_ancestry() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let client = std::net::TcpStream::connect(addr).unwrap();
        let (_accepted, peer) = server.accept().unwrap();
        assert_eq!(peer, client.local_addr().unwrap());
        assert_eq!(peer_tree(peer, addr, std::process::id()), PeerTree::Inside);
        let mut child = std::process::Command::new("sleep").arg("5").spawn().unwrap();
        let outside = peer_tree(peer, addr, child.id());
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(outside, PeerTree::Outside);
        let unknown: SocketAddr = "127.0.0.1:1".parse().unwrap();
        assert_eq!(peer_tree(unknown, addr, std::process::id()), PeerTree::Unknown, "no such socket");
    }

    /// Why a peer is refused: only a socket of this account that nobody can
    /// be seen holding is `Hidden` (the case a revived token's tab is then
    /// flagged stale for); someone seen outside the tree is `Outside`.
    #[test]
    fn a_refused_peer_says_why() {
        let socket = Connection { local: "127.0.0.1:5000".parse().unwrap(), remote: "127.0.0.1:4000".parse().unwrap(), uid: 1000, inode: 77 };
        let inside = |pid: u32| pid < 100;
        assert_eq!(judge_peer(None, 1000, |_| panic!("no socket, no walk"), inside), PeerTree::Unknown);
        assert_eq!(judge_peer(Some(Connection { uid: 1001, ..socket }), 1000, |_| panic!("not ours"), inside), PeerTree::Outside);
        assert_eq!(judge_peer(Some(socket), 1000, |inode| { assert_eq!(inode, 77); vec![10, 20] }, inside), PeerTree::Inside);
        assert_eq!(judge_peer(Some(socket), 1000, |_| vec![10, 200], inside), PeerTree::Outside, "one holder outside");
        assert_eq!(judge_peer(Some(socket), 1000, |_| Vec::new(), inside), PeerTree::Hidden);
    }

    /// A real non-dumpable client (what Codex's process hardening may make
    /// itself): its socket is this account's, but no `/proc/<pid>/fd` shows
    /// who holds it, so the peer reads `Hidden`, inside its tree or not.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_non_dumpable_client_is_hidden() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        // Built before the fork: the child only makes raw system calls.
        // SAFETY: zeroed is a valid sockaddr_in.
        let mut sin: libc::sockaddr_in = unsafe { std::mem::zeroed() };
        sin.sin_family = libc::AF_INET as libc::sa_family_t;
        sin.sin_port = addr.port().to_be();
        sin.sin_addr = libc::in_addr { s_addr: u32::from(Ipv4Addr::LOCALHOST).to_be() };
        // SAFETY: the child calls only async-signal-safe functions, then exits.
        let pid = unsafe { libc::fork() };
        assert!(pid >= 0, "fork");
        if pid == 0 {
            // SAFETY: plain system calls on values owned by the child.
            unsafe {
                libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
                let fd = libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0);
                let ok = fd >= 0
                    && libc::connect(fd, std::ptr::addr_of!(sin).cast(), std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t) == 0;
                if ok {
                    libc::sleep(10);
                }
                libc::_exit(0);
            }
        }
        server.set_nonblocking(true).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let accepted = loop {
            match server.accept() {
                Ok(accepted) => break Some(accepted),
                Err(_) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(20)),
                Err(_) => break None,
            }
        };
        let verdict = accepted.as_ref().map(|(_, peer)| peer_tree(*peer, addr, pid as u32));
        // SAFETY: the child is ours to end and reap.
        unsafe {
            libc::kill(pid, libc::SIGKILL);
            libc::waitpid(pid, std::ptr::null_mut(), 0);
        }
        assert_eq!(verdict, Some(PeerTree::Hidden), "even from the root of its own tree");
    }

    // ── the server end of a connection made (gap 162) ─────────────────────

    /// The server end of 127.0.0.1:54321 → 127.0.0.1:3000 (V4's row 2), seen
    /// from the client's side.
    #[test]
    fn finds_the_server_end_of_a_connection_by_both_ends() {
        let ours: SocketAddr = "127.0.0.1:54321".parse().unwrap();
        let theirs: SocketAddr = "127.0.0.1:3000".parse().unwrap();
        let tables = [V6.to_string(), V4.to_string()];
        assert_eq!(server_end(&tables, ours, theirs).map(|c| (c.uid, c.inode)), Some((1001, 5003)));
        assert_eq!(server_end(&tables, theirs, ours), None, "the client's own end is not the server's");
        let mapped: SocketAddr = "[::ffff:127.0.0.1]:54321".parse().unwrap();
        assert_eq!(server_end(&tables, mapped, theirs).map(|c| c.inode), Some(5003), "a mapped address is the v4 one");
        assert_eq!(server_end(&[V6.to_string()], ours, theirs), None);
    }

    /// Once a connect succeeded, no server end is no pass: whoever accepted
    /// it is gone or hides. The holder of the socket reached is what counts.
    #[test]
    fn judges_the_server_end_by_the_decided_rules() {
        let p = policy();
        let end = |uid, inode| {
            Some(Connection { local: "127.0.0.1:3000".parse().unwrap(), remote: "127.0.0.1:54321".parse().unwrap(), uid, inode })
        };
        let here = |_: u64| Placement::Here;
        assert_eq!(judge_connected(None, &p, &|_| unreachable!()), Err(Refusal::Unknown), "no server end at all");
        assert_eq!(judge_connected(end(1001, 5003), &p, &here), Ok(()), "own, in this namespace");
        assert_eq!(judge_connected(end(1001, 5003), &p, &|_| Placement::Elsewhere), Err(Refusal::Fenced), "a fenced squatter's accepted socket");
        assert_eq!(judge_connected(end(1001, 5003), &p, &|_| Placement::Unknown), Err(Refusal::Unknown), "a hidden holder");
        assert_eq!(judge_connected(end(1001, 5003), &p, &|_| Placement::Forwarded), Err(Refusal::Forwarded));
        assert_eq!(judge_connected(end(1001, 0), &p, &|_| unreachable!()), Err(Refusal::Unknown), "own, never accepted: no holder to judge");
        assert_eq!(judge_connected(end(110, 0), &p, &|_| unreachable!()), Ok(()), "a system account is judged by its uid alone");
        assert_eq!(judge_connected(end(1002, 5003), &p, &here), Err(Refusal::Other { uid: 1002 }));
    }

    /// Right after the connect the server's end may still be in the handshake
    /// or the accept queue: it is read again until it is accepted, and what
    /// was last seen is judged when the wait runs out.
    #[test]
    fn waits_for_the_server_to_accept() {
        let ours: SocketAddr = "127.0.0.1:54321".parse().unwrap();
        let theirs: SocketAddr = "127.0.0.1:3000".parse().unwrap();
        let head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n";
        let row = |uid: u32, inode: u64| {
            format!("{head}   0: 0100007F:0BB8 0100007F:D431 01 00000000:00000000 00:00000000 00000000  {uid}        0 {inode} 1 0000000000000000 100 0 0 10 0\n")
        };
        let p = policy();
        let reads = std::cell::Cell::new(0);
        let seen = await_server_end(ours, theirs, &p, Duration::from_secs(5), || {
            reads.set(reads.get() + 1);
            vec![match reads.get() {
                1 => head.to_string(),
                2 => row(1001, 0),
                _ => row(1001, 7007),
            }]
        });
        assert_eq!(seen.map(|c| c.inode), Some(7007));
        assert_eq!(reads.get(), 3, "missing, then unaccepted, then accepted");
        let never = await_server_end(ours, theirs, &p, Duration::from_millis(30), || vec![row(1001, 0)]);
        assert_eq!(never.map(|c| c.inode), Some(0), "the wait is bounded");
        let service = std::cell::Cell::new(0);
        let at_once = await_server_end(ours, theirs, &p, Duration::from_secs(5), || {
            service.set(service.get() + 1);
            vec![row(110, 0)]
        });
        assert_eq!((at_once.map(|c| c.uid), service.get()), (Some(110), 1), "another account's needs no holder");
    }

    /// Gap 162: a squatter takes the connection and closes its listener. The
    /// listener table then shows nobody, which the table check lets through;
    /// the connection's own server end is judged instead and refused, and the
    /// squatter reads nothing.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_listener_that_accepts_and_closes_is_refused() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let squatter = squatter::Squatter::start(listener);
        let stream = std::net::TcpStream::connect(addr).unwrap();
        assert!(squatter::listener_gone(addr), "the squatter closed its listener");
        let p = Policy::current(None);
        assert_eq!(check_in(&read_tables(), "127.0.0.1", addr.port(), &p, &|_| Placement::Here), Ok(()), "the table alone passes it");
        assert_eq!(check_connected(&stream, &p, &[], Duration::from_secs(4)), Err(Refusal::Unknown));
        drop(stream);
        assert_eq!(squatter.wait(), squatter::READ_NOTHING);
    }

    /// The user's own server in this process passes, also when it accepts
    /// only a while after the connect.
    #[cfg(target_os = "linux")]
    #[test]
    fn an_own_server_passes_on_the_connection_it_accepted() {
        const TRIES: usize = 5;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            listener.incoming().take(TRIES).filter_map(Result::ok).collect::<Vec<_>>()
        });
        let p = Policy::current(None);
        // Other tests of this binary fork all the time; between fork and exec
        // a child holds a copy of this process's sockets, the server's end too
        // (see `finds_this_processs_own_listener_in_its_own_namespace`), so a
        // single look can see a foreign holder. Look again on a new connection.
        let mut verdicts = Vec::new();
        let mut held = Vec::new();
        for _ in 0..TRIES {
            let stream = std::net::TcpStream::connect(addr).unwrap();
            let verdict = check_connected(&stream, &p, &[], Duration::from_secs(4));
            verdicts.push(verdict);
            held.push(stream);
            if verdict.is_ok() {
                break;
            }
        }
        for _ in held.len()..TRIES {
            held.extend(std::net::TcpStream::connect(addr));
        }
        drop(server.join());
        assert_eq!(verdicts.last(), Some(&Ok(())), "{verdicts:?}");
    }
}

/// A squatter for tests (gap 162): a forked child that hides its descriptors
/// (`PR_SET_DUMPABLE` 0, so nobody can say who it is), takes one connection
/// on a listener, closes the listening socket and keeps the accepted one.
#[cfg(all(test, target_os = "linux"))]
pub(crate) mod squatter {
    use std::net::SocketAddr;
    use std::os::fd::AsRawFd;
    use std::time::{Duration, Instant};

    /// It read the end of the stream: nothing was sent to it.
    pub const READ_NOTHING: i32 = 0;
    /// It read a byte.
    pub const READ_DATA: i32 = 1;
    /// No connection came.
    pub const NO_CONNECTION: i32 = 2;

    pub struct Squatter {
        pid: libc::pid_t,
        waited: bool,
    }

    impl Squatter {
        /// Hand `listener` to the child; this process's copy is closed.
        pub fn start(listener: std::net::TcpListener) -> Squatter {
            let fd = listener.as_raw_fd();
            // SAFETY: the child makes only async-signal-safe system calls on
            // values it owns, then exits.
            let pid = unsafe { libc::fork() };
            assert!(pid >= 0, "fork");
            if pid == 0 {
                // SAFETY: as above.
                unsafe {
                    libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
                    let mut wait = libc::pollfd { fd, events: libc::POLLIN, revents: 0 };
                    if libc::poll(&mut wait, 1, 10_000) != 1 {
                        libc::_exit(NO_CONNECTION);
                    }
                    let conn = libc::accept(fd, std::ptr::null_mut(), std::ptr::null_mut());
                    libc::close(fd);
                    if conn < 0 {
                        libc::_exit(3);
                    }
                    let mut read = libc::pollfd { fd: conn, events: libc::POLLIN, revents: 0 };
                    if libc::poll(&mut read, 1, 10_000) != 1 {
                        libc::_exit(4);
                    }
                    let mut byte = 0u8;
                    let n = libc::read(conn, std::ptr::addr_of_mut!(byte).cast(), 1);
                    libc::_exit(match n {
                        0 => READ_NOTHING,
                        n if n > 0 => READ_DATA,
                        _ => 5,
                    });
                }
            }
            drop(listener);
            Squatter { pid, waited: false }
        }

        /// Its exit status.
        pub fn wait(mut self) -> i32 {
            self.waited = true;
            let mut status = 0;
            // SAFETY: the child is ours to reap.
            unsafe { libc::waitpid(self.pid, &mut status, 0) };
            if libc::WIFEXITED(status) {
                libc::WEXITSTATUS(status)
            } else {
                -1
            }
        }
    }

    impl Drop for Squatter {
        fn drop(&mut self) {
            if !self.waited {
                // SAFETY: the child is ours to end and reap.
                unsafe {
                    libc::kill(self.pid, libc::SIGKILL);
                    libc::waitpid(self.pid, std::ptr::null_mut(), 0);
                }
            }
        }
    }

    /// Whether the listener on `addr` is gone within a few seconds.
    pub fn listener_gone(addr: SocketAddr) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let up = super::read_tables().iter().flat_map(|t| super::listeners(t)).any(|l| l.port == addr.port() && l.ip == addr.ip());
            if !up {
                return true;
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
