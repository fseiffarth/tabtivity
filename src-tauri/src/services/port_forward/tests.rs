//! No `ssh` runs here: a [`FakeMux`] records the argv a real one would get.
#![cfg_attr(windows, allow(dead_code))]

use std::cell::RefCell;
use std::collections::HashMap;

use super::*;

fn spec(user: Option<&str>, port: Option<u16>) -> RemoteSpec {
    RemoteSpec {
        user: user.map(str::to_string),
        host: "login.example.com".to_string(),
        port,
        remote_path: "/srv/project".to_string(),
        openvpn: None,
        auto_connect: None,
        key_auth: None,
        persist_sessions: None,
        agent_dir: None,
        vm: None,
        remote_only: None,
        label: Some("cluster-a".to_string()),
        extra: HashMap::new(),
    }
}

/// An absolute, whitespace-free socket path on every OS.
fn socket(name: &str) -> PathBuf {
    std::env::temp_dir().join("pf-tests").join(name)
}

struct FakeMux {
    alive: bool,
    pid: std::cell::Cell<Option<u32>>,
    runs: RefCell<Vec<Vec<String>>>,
    /// Answers for the next `run`s, front first; empty means success.
    answers: RefCell<Vec<Result<(), String>>>,
}

impl FakeMux {
    fn new() -> Self {
        Self { alive: true, pid: std::cell::Cell::new(None), runs: RefCell::new(Vec::new()), answers: RefCell::new(Vec::new()) }
    }
    fn ops(&self) -> Vec<String> {
        self.runs
            .borrow()
            .iter()
            .map(|args| args[args.iter().position(|a| a == "-O").unwrap() + 1].clone())
            .collect()
    }
}

impl Mux for FakeMux {
    fn alive(&self, _control_path: &Path) -> bool {
        self.alive
    }
    fn master_pid(&self, _control_path: &Path) -> Option<u32> {
        self.pid.get()
    }
    fn run(&self, args: Vec<String>) -> Result<(), String> {
        self.runs.borrow_mut().push(args);
        let mut answers = self.answers.borrow_mut();
        if answers.is_empty() { Ok(()) } else { answers.remove(0) }
    }
}

fn request<'a>(spec: &'a RemoteSpec, path: &Path, owner: &'a str, host: &'a str, port: u16) -> OpenRequest<'a> {
    OpenRequest {
        spec,
        control_path: path.to_path_buf(),
        project_id: "p1",
        host_id: "primary",
        owner,
        remote_host: host,
        remote_port: port,
    }
}

fn request_of<'a>(project: &'a str, spec: &'a RemoteSpec, path: &Path, owner: &'a str, host: &'a str, port: u16) -> OpenRequest<'a> {
    OpenRequest { project_id: project, ..request(spec, path, owner, host, port) }
}

/// A fixed picker: the preferred port, or 40000 for "any".
fn fixed(preferred: u16) -> Option<u16> {
    Some(if preferred == 0 { 40000 } else { preferred })
}

#[test]
fn forward_argv_names_the_loopback_bind_and_the_literal_socket() {
    let path = socket("cm-abc");
    let args = forward_args(&spec(Some("alice"), None), &path, 8888, "localhost", 8888).unwrap();
    let joined = args.join(" ");
    assert!(joined.starts_with("-F none -o BatchMode=yes -o ControlMaster=no"), "{joined}");
    assert!(args.contains(&format!("ControlPath={}", path.to_string_lossy())));
    assert!(args.contains(&"ProxyCommand=false".to_string()));
    let o = args.iter().position(|a| a == "-O").unwrap();
    assert_eq!(&args[o..o + 4], ["-O", "forward", "-L", "127.0.0.1:8888:localhost:8888"]);
    assert_eq!(args.last().unwrap(), "alice@login.example.com");
    assert!(!args.iter().any(|a| a == "-p"));
    // Never a remote or SOCKS forward, and nothing that would clear the -L.
    assert!(!args.iter().any(|a| a == "-R" || a == "-D" || a.contains("ClearAllForwardings")));
}

#[test]
fn forward_argv_carries_the_ssh_port_when_there_is_one() {
    let args = forward_args(&spec(None, Some(2222)), &socket("cm-abc"), 9000, "node042", 8888).unwrap();
    let p = args.iter().position(|a| a == "-p").unwrap();
    assert_eq!(args[p + 1], "2222");
    assert_eq!(args.last().unwrap(), "login.example.com");
    assert!(args.contains(&"127.0.0.1:9000:node042:8888".to_string()));
}

#[test]
fn an_ipv6_remote_host_is_bracketed_in_the_forward() {
    assert_eq!(forward_spec(8888, "::1", 8888), "127.0.0.1:8888:[::1]:8888");
    let args = forward_args(&spec(None, None), &socket("cm-abc"), 8888, "::1", 8888).unwrap();
    assert!(args.contains(&"127.0.0.1:8888:[::1]:8888".to_string()));
}

#[test]
fn cancel_argv_is_the_same_forward_with_cancel() {
    let f = forward_args(&spec(None, Some(22)), &socket("cm-abc"), 8888, "localhost", 1234).unwrap();
    let c = cancel_args(&spec(None, Some(22)), &socket("cm-abc"), 8888, "localhost", 1234).unwrap();
    assert_eq!(f.len(), c.len());
    let diff: Vec<_> = f.iter().zip(&c).filter(|(a, b)| a != b).collect();
    assert_eq!(diff, vec![(&"forward".to_string(), &"cancel".to_string())]);
}

#[test]
fn a_template_or_relative_socket_path_is_refused() {
    assert!(forward_args(&spec(None, None), Path::new("cm-%C"), 1, "localhost", 1).is_err());
    assert!(forward_args(&spec(None, None), &socket("cm-%C"), 1, "localhost", 1).is_err());
}

#[test]
fn remote_hosts_are_validated_and_normalised() {
    assert_eq!(normalize_remote_host("localhost").unwrap(), "localhost");
    assert_eq!(normalize_remote_host(" node042 ").unwrap(), "node042");
    assert_eq!(normalize_remote_host("0.0.0.0").unwrap(), "127.0.0.1");
    assert_eq!(normalize_remote_host("::").unwrap(), "127.0.0.1");
    assert_eq!(normalize_remote_host("[::1]").unwrap(), "::1");
    // A `-`-leading host would be read as an ssh option.
    assert!(normalize_remote_host("-oProxyCommand=x").is_err());
    assert!(normalize_remote_host("-L").is_err());
    for bad in ["", "a b", "a/b", "a:b", "ho\nst", "a;b", "a,b", "[::1", "1:2:3"] {
        assert!(normalize_remote_host(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn the_local_port_picked_is_free_and_prefers_the_remotes_number() {
    let any = pick_local_port(0).unwrap();
    assert!(any > 0);
    // A taken preferred port falls back to another one.
    let held = std::net::TcpListener::bind((BIND_ADDRESS, 0)).unwrap();
    let taken = held.local_addr().unwrap().port();
    let other = pick_local_port(taken).unwrap();
    assert_ne!(other, taken);
    drop(held);
}

#[test]
fn a_forward_never_takes_a_reserved_local_port() {
    // Free everywhere: the preferred number is taken unless it is reserved.
    let free = |port: u16| Some(if port == 0 { 40000 } else { port });
    assert_eq!(choose_port(8888, &[11434], free), Some(8888));
    assert_eq!(choose_port(11434, &[11434], free), Some(40000), "a remote 11434 goes elsewhere");
    assert_eq!(choose_port(11500, &[11434, 11500], free), Some(40000), "so does the configured port");
    // The system handing out a reserved port for "any" is skipped.
    let calls = std::cell::Cell::new(0);
    let reserved_first = |port: u16| {
        calls.set(calls.get() + 1);
        Some(if port != 0 { port } else if calls.get() == 1 { 11434 } else { 40001 })
    };
    assert_eq!(choose_port(0, &[11434], reserved_first), Some(40001));
    // Only reserved answers: no port rather than the reserved one.
    assert_eq!(choose_port(0, &[11434], |_| Some(11434)), None);
}

#[test]
fn pick_local_port_keeps_off_ollamas_port() {
    for _ in 0..4 {
        let port = pick_local_port(crate::services::ollama_client::DEFAULT_OLLAMA_PORT).unwrap();
        assert_ne!(port, crate::services::ollama_client::DEFAULT_OLLAMA_PORT);
    }
}

#[cfg(not(windows))]
#[test]
fn a_forwards_local_port_reads_as_held_from_before_the_bind_until_it_ends() {
    let reg = Mutex::new(Registry::new());
    assert!(!reg.lock().unwrap().holds_local_port(8888));
    // While ssh binds the port (the row is not pushed yet) it already counts.
    struct Peek<'a>(&'a Mutex<Registry>, std::cell::Cell<bool>);
    impl Mux for Peek<'_> {
        fn alive(&self, _: &Path) -> bool {
            true
        }
        fn run(&self, _: Vec<String>) -> Result<(), String> {
            self.1.set(self.0.lock().unwrap().holds_local_port(8888));
            Ok(())
        }
    }
    let mux = Peek(&reg, std::cell::Cell::new(false));
    let s = spec(None, None);
    open_via(&reg, &mux, &request(&s, &socket("cm-abc"), "p1:t", "localhost", 8888), &fixed).unwrap();
    assert!(mux.1.get(), "held while the master binds it");
    assert!(reg.lock().unwrap().holds_local_port(8888));
    assert!(reg.lock().unwrap().pending.is_empty());
    close_all_via(&reg, &FakeMux::new());
    assert!(!reg.lock().unwrap().holds_local_port(8888), "free again once the forward is gone");
    // A failed open leaves nothing pending.
    let failing = FakeMux::new();
    *failing.answers.borrow_mut() = vec![Err("no".into()), Err("no".into())];
    assert!(open_via(&reg, &failing, &request(&s, &socket("cm-abc"), "p1:t", "localhost", 9999), &fixed).is_err());
    assert!(reg.lock().unwrap().pending.is_empty() && !reg.lock().unwrap().holds_local_port(9999));
}

#[test]
fn bind_address_is_the_loopback_constant() {
    assert_eq!(BIND_ADDRESS, "127.0.0.1");
    let src = include_str!("../port_forward.rs");
    // Every -L spec is built by `forward_spec`, which starts with it.
    assert_eq!(src.matches("format!(\"{BIND_ADDRESS}:").count(), 1);
}

#[cfg(not(windows))]
#[test]
fn open_forwards_once_and_the_same_key_joins_it() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(Some("alice"), None);
    let path = socket("cm-abc");
    let first = open_via(&reg, &mux, &request(&s, &path, "p1:tab-a", "localhost", 8888), &fixed).unwrap();
    assert_eq!((first.local_port, first.reused), (8888, false));
    let second = open_via(&reg, &mux, &request(&s, &path, "p1:tab-b", "localhost", 8888), &fixed).unwrap();
    assert_eq!((second.local_port, second.reused, &second.id), (8888, true, &first.id));
    assert_eq!(mux.ops(), vec!["forward"], "the second open runs no ssh");
    // Another port is another forward.
    let other = open_via(&reg, &mux, &request(&s, &path, "p1:tab-a", "localhost", 6006), &fixed).unwrap();
    assert!(!other.reused);
    assert_eq!(reg.lock().unwrap().rows().len(), 2);
}

#[cfg(not(windows))]
#[test]
fn a_forward_ends_with_its_last_owner_tab() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let path = socket("cm-abc");
    open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 8888), &fixed).unwrap();
    open_via(&reg, &mux, &request(&s, &path, "p1:b", "localhost", 8888), &fixed).unwrap();
    close_for_tab_via(&reg, &mux, "p1:a");
    assert_eq!(reg.lock().unwrap().rows().len(), 1, "tab b still needs it");
    assert_eq!(mux.ops(), vec!["forward"]);
    close_for_tab_via(&reg, &mux, "p1:b");
    assert!(reg.lock().unwrap().rows().is_empty());
    assert_eq!(mux.ops(), vec!["forward", "cancel"]);
    // A tab that never forwarded changes nothing.
    close_for_tab_via(&reg, &mux, "p1:zzz");
    assert_eq!(mux.ops().len(), 2);
}

#[cfg(not(windows))]
#[test]
fn stop_a_master_teardown_and_quit_each_cancel_what_they_own() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let (a, b) = (socket("cm-a"), socket("cm-b"));
    let one = open_via(&reg, &mux, &request(&s, &a, "p1:t", "localhost", 1111), &fixed).unwrap();
    open_via(&reg, &mux, &request(&s, &a, "p1:t", "localhost", 2222), &fixed).unwrap();
    // A second host on another master.
    let mut other_spec = spec(None, None);
    other_spec.host = "gpu.example.com".to_string();
    open_via(&reg, &mux, &request(&other_spec, &b, "p1:u", "localhost", 3333), &fixed).unwrap();

    assert!(close_id_via(&reg, &mux, &one.id));
    assert!(!close_id_via(&reg, &mux, &one.id), "already stopped");
    assert!(!close_id_via(&reg, &mux, "not-a-number"));
    assert_eq!(reg.lock().unwrap().rows().len(), 2);

    close_for_master_via(&reg, &mux, &a);
    let rows = reg.lock().unwrap().rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].remote_port, 3333);

    close_all_via(&reg, &mux);
    assert!(reg.lock().unwrap().rows().is_empty());
    let cancels = mux.ops().iter().filter(|o| *o == "cancel").count();
    assert_eq!(cancels, 3, "every forward was cancelled exactly once");
}

#[cfg(not(windows))]
#[test]
fn a_projects_teardown_leaves_the_forwards_another_project_uses_on_the_shared_master() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let path = socket("cm-shared");
    // A forwards 1111 and 2222; B (same machine, same master) joins 2222 and
    // makes 3333; B's Ports list holds 4444.
    open_via(&reg, &mux, &request_of("pA", &s, &path, "pA:tab", "localhost", 1111), &fixed).unwrap();
    open_via(&reg, &mux, &request_of("pA", &s, &path, "pA:tab", "localhost", 2222), &fixed).unwrap();
    open_via(&reg, &mux, &request_of("pB", &s, &path, "pB:tab", "localhost", 2222), &fixed).unwrap();
    open_via(&reg, &mux, &request_of("pB", &s, &path, "pB:tab", "localhost", 3333), &fixed).unwrap();
    open_via(&reg, &mux, &request_of("pB", &s, &path, "ports:pB:primary", "localhost", 4444), &fixed).unwrap();
    assert_eq!(mux.ops(), vec!["forward"; 4], "the join ran no ssh");

    // A is deactivated while B rides the same master.
    close_for_connection_via(&reg, &mux, &path, "pA", "primary", true);
    let mut left: Vec<(u16, String)> = reg.lock().unwrap().rows().into_iter().map(|r| (r.remote_port, r.project_id)).collect();
    left.sort();
    assert_eq!(
        left,
        vec![(2222, "pB".to_string()), (3333, "pB".to_string()), (4444, "pB".to_string())],
        "only A's own forward went; the joined one is B's now"
    );
    assert_eq!(mux.ops(), vec!["forward", "forward", "forward", "forward", "cancel"]);
    let cancelled = mux.runs.borrow().last().unwrap().join(" ");
    assert!(cancelled.contains("127.0.0.1:1111:localhost:1111"), "{cancelled}");

    // B was the last rider: the master goes with it and takes everything.
    close_for_connection_via(&reg, &mux, &path, "pB", "primary", false);
    assert!(reg.lock().unwrap().rows().is_empty());
    assert_eq!(mux.ops().iter().filter(|o| *o == "cancel").count(), 4);
}

#[cfg(not(windows))]
#[test]
fn a_shared_master_teardown_touches_only_forwards_on_its_own_socket_and_host() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let (shared, other) = (socket("cm-shared"), socket("cm-other"));
    open_via(&reg, &mux, &request_of("pA", &s, &shared, "pA:tab", "localhost", 1111), &fixed).unwrap();
    open_via(&reg, &mux, &request_of("pA", &s, &other, "pA:tab", "localhost", 2222), &fixed).unwrap();
    let mut worker = request_of("pA", &s, &shared, "pA:wtab", "localhost", 3333);
    worker.host_id = "worker";
    open_via(&reg, &mux, &worker, &fixed).unwrap();
    // Primary host of A leaves a master the worker host of A still rides.
    close_for_connection_via(&reg, &mux, &shared, "pA", "primary", true);
    let ports: Vec<u16> = reg.lock().unwrap().rows().into_iter().map(|r| r.remote_port).collect();
    assert_eq!(ports, vec![2222, 3333], "the other socket's and the other host's forwards stay");
    // Releasing a rider that owns nothing changes nothing.
    close_for_connection_via(&reg, &mux, &shared, "pZ", "primary", true);
    assert_eq!(reg.lock().unwrap().rows().len(), 2);
}

#[cfg(not(windows))]
#[test]
fn a_departure_with_no_other_rider_cancels_everything_on_the_master_as_before() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let path = socket("cm-solo");
    open_via(&reg, &mux, &request_of("pA", &s, &path, "pA:tab", "localhost", 1111), &fixed).unwrap();
    open_via(&reg, &mux, &request_of("pA", &s, &path, "ports:pA:primary", "localhost", 2222), &fixed).unwrap();
    close_for_connection_via(&reg, &mux, &path, "pA", "primary", false);
    assert!(reg.lock().unwrap().rows().is_empty());
    assert_eq!(mux.ops().iter().filter(|o| *o == "cancel").count(), 2);
}

#[cfg(not(windows))]
#[test]
fn a_forward_of_a_replaced_master_is_not_reused() {
    // The pool reaps a dead connection without a teardown, so the row stays;
    // after a reconnect the socket answers from a new master. Reusing the row
    // would hand out a local port nothing listens on any more.
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    mux.pid.set(Some(100));
    let s = spec(None, None);
    let path = socket("cm-abc");
    let first = open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 8888), &fixed).unwrap();
    let again = open_via(&reg, &mux, &request(&s, &path, "p1:b", "localhost", 8888), &fixed).unwrap();
    assert!(again.reused, "the same master still serves it");
    assert_eq!(mux.ops(), vec!["forward"]);

    mux.pid.set(Some(200));
    let fresh = open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 8888), &fixed).unwrap();
    assert!(!fresh.reused, "a new master has no such forward");
    assert_ne!(fresh.id, first.id);
    assert_eq!(mux.ops(), vec!["forward", "forward"]);
    let rows = reg.lock().unwrap().rows();
    assert_eq!(rows.len(), 1, "the dead master's row is gone");
    assert_eq!(rows[0].id, fresh.id);
    // Another socket's forwards are not touched by this master's change.
    let other = socket("cm-other");
    open_via(&reg, &mux, &request(&s, &other, "p1:a", "localhost", 6006), &fixed).unwrap();
    mux.pid.set(Some(300));
    open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 7000), &fixed).unwrap();
    assert!(reg.lock().unwrap().rows().iter().any(|r| r.remote_port == 6006));
}

#[cfg(not(windows))]
#[test]
fn an_unreadable_master_pid_never_counts_as_a_replaced_master() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let path = socket("cm-abc");
    open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 8888), &fixed).unwrap();
    mux.pid.set(Some(7));
    let joined = open_via(&reg, &mux, &request(&s, &path, "p1:b", "localhost", 8888), &fixed).unwrap();
    assert!(joined.reused);
    assert_eq!(parse_master_pid("Master running (pid=4242)\r\n"), Some(4242));
    assert_eq!(parse_master_pid("Master running"), None);
}

#[cfg(not(windows))]
#[test]
fn a_dead_master_refuses_and_never_dials() {
    let reg = Mutex::new(Registry::new());
    let mut mux = FakeMux::new();
    let s = spec(None, None);
    let path = socket("cm-abc");
    open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 8888), &fixed).unwrap();
    mux.alive = false;
    let err = open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 8888), &fixed).unwrap_err();
    assert_eq!(err, PortForwardError::NotConnected);
    assert_eq!(err.wire(), "port-forward:not-connected");
    assert!(reg.lock().unwrap().rows().is_empty(), "a forward on a dead master is dropped");
    assert_eq!(mux.ops(), vec!["forward"], "no ssh ran for the refused open");
}

#[cfg(not(windows))]
#[test]
fn a_failed_bind_retries_once_on_a_fresh_port() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    mux.answers.borrow_mut().push(Err("mux_client_forward: forwarding request failed".to_string()));
    let s = spec(None, None);
    let opened = open_via(&reg, &mux, &request(&s, &socket("cm-abc"), "p1:a", "localhost", 8888), &fixed).unwrap();
    assert_eq!(opened.local_port, 40000);
    let runs = mux.runs.borrow();
    assert_eq!(runs.len(), 2);
    assert!(runs[0].contains(&"127.0.0.1:8888:localhost:8888".to_string()));
    assert!(runs[1].contains(&"127.0.0.1:40000:localhost:8888".to_string()));
}

#[cfg(not(windows))]
#[test]
fn two_failures_surface_the_error_and_register_nothing() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    mux.answers.borrow_mut().extend([Err("first".to_string()), Err("second".to_string())]);
    let s = spec(None, None);
    let err = open_via(&reg, &mux, &request(&s, &socket("cm-abc"), "p1:a", "localhost", 8888), &fixed).unwrap_err();
    assert_eq!(err, PortForwardError::Failed("second".to_string()));
    assert!(reg.lock().unwrap().rows().is_empty());
}

#[cfg(not(windows))]
#[test]
fn a_bad_host_or_port_never_reaches_ssh() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let path = socket("cm-abc");
    assert!(matches!(
        open_via(&reg, &mux, &request(&s, &path, "p1:a", "-oProxyCommand=x", 8888), &fixed),
        Err(PortForwardError::Invalid(_))
    ));
    assert!(matches!(
        open_via(&reg, &mux, &request(&s, &path, "p1:a", "localhost", 0), &fixed),
        Err(PortForwardError::Invalid(_))
    ));
    assert!(mux.runs.borrow().is_empty());
}

#[cfg(windows)]
#[test]
fn windows_refuses_with_a_structured_error() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let err = open_via(&reg, &mux, &request(&s, &socket("cm-abc"), "p1:a", "localhost", 8888), &fixed).unwrap_err();
    assert_eq!(err.wire(), "port-forward:unsupported-os");
    assert!(mux.runs.borrow().is_empty());
}

#[test]
fn the_registry_rows_hold_no_url_path_or_token() {
    let src = include_str!("../port_forward.rs");
    let row = &src[src.find("pub struct ForwardRow").unwrap()..];
    let row = &row[..row.find("\n}\n").unwrap()];
    for forbidden in ["url", "token", "path", "query", "socket"] {
        assert!(!row.to_ascii_lowercase().contains(forbidden), "ForwardRow mentions {forbidden}");
    }
}

// ── Runtime forwards: a Unix socket as the local end ───────────────────────

const RT: &str = "rt-abcd1234";

/// A fresh folder for one test's runtime sockets.
fn socket_dir() -> tempfile::TempDir {
    tempfile::Builder::new().prefix("pf").tempdir().unwrap()
}

fn runtime_request<'a>(
    spec: &'a RemoteSpec,
    path: &Path,
    socket: &Path,
    id: &'a str,
    owner: &'a str,
    remote: IpAddr,
) -> RuntimeRequest<'a> {
    RuntimeRequest {
        spec,
        control_path: path.to_path_buf(),
        connection: "conn-a",
        runtime_id: id,
        owner,
        remote,
        remote_port: 8000,
        socket: socket.to_path_buf(),
    }
}

const V4: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
const V6: IpAddr = IpAddr::V6(Ipv6Addr::LOCALHOST);

#[cfg(not(windows))]
#[test]
fn a_socket_forward_names_the_socket_and_the_loopback_literal_only() {
    let control = socket("cm-abc");
    let sock = socket("rt-rt-abcd1234.sock");
    let s = spec(Some("alice"), Some(2222));
    let args = socket_forward_args(&s, &control, &sock, V4, 8000).unwrap();
    let joined = args.join(" ");
    assert!(joined.starts_with("-F none -o BatchMode=yes -o ControlMaster=no"), "{joined}");
    assert!(args.contains(&format!("ControlPath={}", control.to_string_lossy())));
    assert!(args.contains(&"ProxyCommand=false".to_string()));
    let o = args.iter().position(|a| a == "-O").unwrap();
    let spec_value = format!("{}:127.0.0.1:8000", sock.to_string_lossy());
    assert_eq!(&args[o..o + 4], ["-O", "forward", "-L", spec_value.as_str()]);
    assert_eq!(args[args.iter().position(|a| a == "-p").unwrap() + 1], "2222");
    assert_eq!(args.last().unwrap(), "alice@login.example.com");
    assert!(!args.iter().any(|a| a == "-R" || a == "-D" || a.contains("ClearAllForwardings")));
    // IPv6 is bracketed; the cancel is the same argv with `cancel`.
    let v6 = socket_forward_args(&s, &control, &sock, V6, 8000).unwrap();
    assert!(v6.contains(&format!("{}:[::1]:8000", sock.to_string_lossy())));
    let cancel = socket_cancel_args(&s, &control, &sock, V6, 8000).unwrap();
    let diff: Vec<_> = v6.iter().zip(&cancel).filter(|(a, b)| a != b).collect();
    assert_eq!(diff, vec![(&"forward".to_string(), &"cancel".to_string())]);
}

#[test]
fn a_runtime_forwards_remote_end_is_a_loopback_literal() {
    assert_eq!(runtime_remote_host(V4).unwrap(), "127.0.0.1");
    assert_eq!(runtime_remote_host(V6).unwrap(), "::1");
    for bad in ["192.0.2.5", "0.0.0.0", "::", "127.0.0.2", "::ffff:127.0.0.1"] {
        assert!(runtime_remote_host(bad.parse().unwrap()).is_err(), "{bad}");
    }
    let lan: IpAddr = "198.51.100.3".parse().unwrap();
    assert!(socket_forward_args(&spec(None, None), &socket("cm-abc"), &socket("x.sock"), lan, 1).is_err());
}

#[test]
fn a_socket_path_must_be_absolute_short_and_literal() {
    if !cfg!(windows) {
        assert!(validate_socket_path(&socket("rt-rt-abcd1234.sock")).is_ok());
    }
    assert!(validate_socket_path(Path::new("rt.sock")).is_err(), "relative");
    for bad in ["a:b.sock", "a%C.sock", "a$HOME.sock", "a b.sock", "~x.sock", "a\nb.sock"] {
        assert!(validate_socket_path(&socket(bad)).is_err(), "{bad:?}");
    }
    let root = if cfg!(windows) { PathBuf::from("C:\\") } else { PathBuf::from("/") };
    assert!(validate_socket_path(&root.join("x".repeat(SOCKET_PATH_MAX))).is_err(), "too long");
    if !cfg!(windows) {
        let fits = root.join("x".repeat(SOCKET_PATH_MAX - 1));
        assert_eq!(fits.as_os_str().len(), SOCKET_PATH_MAX);
        assert!(validate_socket_path(&fits).is_ok(), "exactly at the limit");
    }
}

#[cfg(unix)]
#[test]
fn the_runtime_socket_folder_is_private_and_checked_on_reuse() {
    use std::os::unix::fs::PermissionsExt;
    let control = socket_dir();
    let dir = runtime_socket_dir_in(control.path()).unwrap();
    assert_eq!(dir, control.path().join("rt"));
    assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
    assert_eq!(runtime_socket_dir_in(control.path()).unwrap(), dir, "reused as is");
    // Opened up by someone: refused, never used.
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(matches!(runtime_socket_dir_in(control.path()), Err(PortForwardError::Invalid(_))));
    // A link in its place: refused.
    std::fs::remove_dir(&dir).unwrap();
    let elsewhere = socket_dir();
    std::os::unix::fs::symlink(elsewhere.path(), &dir).unwrap();
    assert!(runtime_socket_dir_in(control.path()).is_err());
}

/// The runtime socket folder sits inside the ControlMaster folder, which is
/// under the state dir (the fence masks it whole), `$XDG_RUNTIME_DIR` (the
/// fence's `/run` is a tmpfs) or a private `/tmp` folder (the fence's `/tmp`
/// is a tmpfs). No fence mount names the control folder.
#[test]
fn the_runtime_socket_folder_is_inside_what_the_fence_hides() {
    use crate::services::agent_fence;
    let control = socket_dir();
    assert!(runtime_socket_dir_in(control.path()).is_ok_and(|d| d.starts_with(control.path())) || cfg!(not(unix)));
    let state = if cfg!(windows) { PathBuf::from("C:\\state") } else { PathBuf::from("/home/u/.local/share/app") };
    let sock = state.join("ssh-control").join("rt").join("rt-rt-abcd1234.sock");
    assert!(agent_fence::private_state_paths(&state).iter().any(|p| sock.starts_with(p)));
    let args = agent_fence::bwrap_args("/home/u", None, "/w", "sh", &[], &[], &[], &[]);
    for hidden in ["/tmp", "/run"] {
        assert!(args.windows(2).any(|w| w[0] == "--tmpfs" && w[1] == hidden), "{hidden} is a tmpfs in the fence");
    }
    let fence_src = include_str!("../agent/agent_fence.rs");
    assert!(!fence_src.contains("control_dir") && !fence_src.contains("ssh-control"), "no fence mount names the control folder");
}

#[cfg(not(windows))]
#[test]
fn a_runtime_forward_opens_once_joins_and_reads_back() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    mux.pid.set(Some(77));
    let s = spec(Some("alice"), None);
    let control = socket("cm-abc");
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    let first = open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    assert!(!first.reused);
    assert_eq!(
        first.row,
        RuntimeRow {
            socket: BoundSocket::record(&sock),
            master_pid: Some(77),
            control_path: control.clone(),
            target_key: target_key(Some("alice"), "login.example.com", None),
            connection: "conn-a".to_string(),
            remote: V4,
            remote_port: 8000,
        }
    );
    let second = open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "tab-1", V4)).unwrap();
    assert!(second.reused);
    assert_eq!(second.id, first.id);
    assert_eq!(mux.ops(), vec!["forward"], "the join ran no ssh");
    assert_eq!(reg.lock().unwrap().runtime_row(RT), Some(first.row.clone()));
    let mut owners = reg.lock().unwrap().runtime_owners(RT);
    owners.sort();
    assert_eq!(owners, vec!["runtime:rt-abcd1234".to_string(), "tab-1".to_string()]);
    // The Ports list row: the runtime's id, no project, no local port.
    let rows = reg.lock().unwrap().rows();
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].runtime_id.as_deref(), rows[0].local_port, rows[0].project_id.as_str()), (Some(RT), None, ""));
    assert_eq!(rows[0].host_label, "cluster-a");
    let wire = serde_json::to_value(&rows[0]).unwrap();
    assert!(wire.get("localPort").is_none() && wire["runtimeId"] == RT);
    // A socket forward never reads as a local port.
    assert!(!reg.lock().unwrap().holds_local_port(8000));
    assert!(reg.lock().unwrap().runtime_row("rt-zzzz9999").is_none());
}

#[cfg(not(windows))]
#[test]
fn a_project_row_keeps_its_wire_shape() {
    let reg = Mutex::new(Registry::new());
    let s = spec(None, None);
    open_via(&reg, &FakeMux::new(), &request(&s, &socket("cm-abc"), "p1:t", "localhost", 8888), &fixed).unwrap();
    let wire = serde_json::to_value(&reg.lock().unwrap().rows()[0]).unwrap();
    assert_eq!(wire["localPort"], 8888);
    assert!(wire.get("runtimeId").is_none());
}

#[cfg(not(windows))]
#[test]
fn a_runtime_row_and_a_project_row_never_join() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let control = socket("cm-abc");
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    // A Ports-list forward of the remote 8000 first, then the runtime's.
    let ports = open_via(&reg, &mux, &request(&s, &control, "ports:p1:primary", "127.0.0.1", 8000), &fixed).unwrap();
    let rt = open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    assert!(!rt.reused);
    assert_ne!(rt.id, ports.id);
    // A project open after it joins the project row, not the runtime's.
    let tab = open_via(&reg, &mux, &request(&s, &control, "p1:tab", "127.0.0.1", 8000), &fixed).unwrap();
    assert!(tab.reused);
    assert_eq!(tab.id, ports.id);
    assert_eq!(mux.ops(), vec!["forward", "forward"]);
    assert_eq!(reg.lock().unwrap().runtime_owners(RT), vec!["runtime:rt-abcd1234".to_string()]);
}

#[cfg(not(windows))]
#[test]
fn a_bad_runtime_open_never_reaches_ssh() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let control = socket("cm-abc");
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    let refused = |req: RuntimeRequest<'_>| matches!(open_runtime_via(&reg, &mux, &req), Err(PortForwardError::Invalid(_)));
    assert!(refused(runtime_request(&s, &control, &sock, RT, "o", "203.0.113.9".parse().unwrap())), "not loopback");
    assert!(refused(runtime_request(&s, &control, &sock, "ollama", "o", V4)), "not a runtime id");
    assert!(refused(runtime_request(&s, &control, &dir.path().join("a:b.sock"), RT, "o", V4)), "a colon");
    assert!(refused(runtime_request(&s, &control, Path::new("rel.sock"), RT, "o", V4)), "relative");
    let long = dir.path().join("x".repeat(SOCKET_PATH_MAX));
    assert!(refused(runtime_request(&s, &control, &long, RT, "o", V4)), "too long");
    let mut zero = runtime_request(&s, &control, &sock, RT, "o", V4);
    zero.remote_port = 0;
    assert!(refused(zero));
    assert!(mux.runs.borrow().is_empty());
}

#[cfg(not(windows))]
#[test]
fn a_runtime_open_on_a_dead_master_refuses_and_never_dials() {
    let reg = Mutex::new(Registry::new());
    let mut mux = FakeMux::new();
    mux.alive = false;
    let s = spec(None, None);
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    let err = open_runtime_via(&reg, &mux, &runtime_request(&s, &socket("cm-abc"), &sock, RT, "o", V4)).unwrap_err();
    assert_eq!(err, PortForwardError::NotConnected);
    assert!(mux.runs.borrow().is_empty());
}

#[cfg(not(windows))]
#[test]
fn a_leftover_socket_file_is_unlinked_before_the_open_and_the_file_goes_after_a_cancel() {
    struct Sees<'a>(&'a Path, std::cell::Cell<Option<bool>>, RefCell<Vec<Vec<String>>>);
    impl Mux for Sees<'_> {
        fn alive(&self, _: &Path) -> bool {
            true
        }
        fn run(&self, args: Vec<String>) -> Result<(), String> {
            if args.iter().any(|a| a == "forward") {
                self.1.set(Some(self.0.exists()));
                // The master binds the socket.
                std::fs::write(self.0, b"").unwrap();
            }
            self.2.borrow_mut().push(args);
            Ok(())
        }
    }
    let reg = Mutex::new(Registry::new());
    let s = spec(None, None);
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    std::fs::write(&sock, b"left over").unwrap();
    let mux = Sees(&sock, std::cell::Cell::new(None), RefCell::new(Vec::new()));
    open_runtime_via(&reg, &mux, &runtime_request(&s, &socket("cm-abc"), &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    assert_eq!(mux.1.get(), Some(false), "the leftover was gone when the master bound");
    assert!(sock.exists());
    assert!(close_runtime_via(&reg, &mux, RT));
    assert!(!sock.exists(), "unlinked after the cancel");
    assert!(reg.lock().unwrap().runtime_row(RT).is_none());
    assert!(!close_runtime_via(&reg, &mux, RT), "nothing left to close");
    let last = mux.2.borrow().last().unwrap().join(" ");
    assert!(last.contains("-O cancel -L") && last.contains("rt-rt-abcd1234.sock:127.0.0.1:8000"), "{last}");
    // A folder at the path is never removed.
    std::fs::create_dir(&sock).unwrap();
    assert!(matches!(
        open_runtime_via(&reg, &FakeMux::new(), &runtime_request(&s, &socket("cm-abc"), &sock, RT, "o", V4)),
        Err(PortForwardError::Failed(_))
    ));
    assert!(sock.is_dir());
}

#[cfg(not(windows))]
#[test]
fn a_failed_socket_forward_registers_nothing_and_is_not_retried() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    mux.answers.borrow_mut().push(Err("forwarding request failed".to_string()));
    let s = spec(None, None);
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    let err = open_runtime_via(&reg, &mux, &runtime_request(&s, &socket("cm-abc"), &sock, RT, "o", V4)).unwrap_err();
    assert_eq!(err, PortForwardError::Failed("forwarding request failed".to_string()));
    assert_eq!(mux.ops(), vec!["forward"], "no second try on another end");
    assert!(reg.lock().unwrap().rows().is_empty());
}

#[cfg(not(windows))]
#[test]
fn a_runtime_forward_survives_a_shared_connections_teardown_and_goes_with_the_master() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let control = socket("cm-shared");
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    // Project A's connection carries the runtime's open; B rides the master too.
    let mut req = runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4);
    req.connection = "pA\u{1}primary";
    open_runtime_via(&reg, &mux, &req).unwrap();
    open_via(&reg, &mux, &request_of("pA", &s, &control, "pA:tab", "localhost", 1111), &fixed).unwrap();
    close_for_connection_via(&reg, &mux, &control, "pA", "primary", true);
    assert!(reg.lock().unwrap().runtime_row(RT).is_some(), "the master still rides: the tunnel stays");
    assert_eq!(reg.lock().unwrap().rows().len(), 1, "A's own project forward went");
    // B was the last rider: the master goes and takes the tunnel.
    std::fs::write(&sock, b"").unwrap();
    close_for_connection_via(&reg, &mux, &control, "pB", "primary", false);
    assert!(reg.lock().unwrap().runtime_row(RT).is_none());
    assert!(!sock.exists(), "its socket file went with it");
    // And close_for_master alone does the same.
    open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    close_for_master_via(&reg, &mux, &control);
    assert!(reg.lock().unwrap().rows().is_empty());
}

#[cfg(not(windows))]
#[test]
fn a_replaced_master_drops_the_runtime_row_and_reopens_fresh() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    mux.pid.set(Some(100));
    let s = spec(None, None);
    let control = socket("cm-abc");
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    let first = open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    std::fs::write(&sock, b"").unwrap();
    mux.pid.set(Some(200));
    let fresh = open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "tab-1", V4)).unwrap();
    assert!(!fresh.reused);
    assert_ne!(fresh.id, first.id);
    assert_eq!(fresh.row.master_pid, Some(200));
    assert_eq!(mux.ops(), vec!["forward", "forward"], "no cancel to a master that never had it");
    // The dead master's owners are not carried: they belonged to its tunnel.
    assert_eq!(reg.lock().unwrap().runtime_owners(RT), vec!["tab-1".to_string()]);
    // A project open seeing yet another master drops the runtime row too.
    mux.pid.set(Some(300));
    open_via(&reg, &mux, &request(&s, &control, "p1:a", "localhost", 7000), &fixed).unwrap();
    assert!(reg.lock().unwrap().runtime_row(RT).is_none());
}

#[cfg(not(windows))]
#[test]
fn another_end_replaces_the_runtime_forward_and_another_machine_is_refused() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let control = socket("cm-abc");
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    // The owner check now picked ::1: the old end is cancelled, owners carried.
    let moved = open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "tab-1", V6)).unwrap();
    assert!(!moved.reused);
    assert_eq!(moved.row.remote, V6);
    assert_eq!(mux.ops(), vec!["forward", "cancel", "forward"]);
    let mut owners = reg.lock().unwrap().runtime_owners(RT);
    owners.sort();
    assert_eq!(owners, vec!["runtime:rt-abcd1234".to_string(), "tab-1".to_string()]);
    // The same runtime on another machine: closed first, never two tunnels.
    let mut other = spec(None, None);
    other.host = "gpu.example.com".to_string();
    let err = open_runtime_via(&reg, &mux, &runtime_request(&other, &socket("cm-gpu"), &sock, RT, "o", V4)).unwrap_err();
    assert!(matches!(err, PortForwardError::Invalid(_)));
    assert_eq!(mux.ops().len(), 3);
}

#[cfg(not(windows))]
#[test]
fn close_owner_releases_one_owner_everywhere() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let control = socket("cm-abc");
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "tab-1", V4)).unwrap();
    open_via(&reg, &mux, &request(&s, &control, "tab-1", "localhost", 6006), &fixed).unwrap();
    close_owner_via(&reg, &mux, "runtime:rt-abcd1234");
    assert!(reg.lock().unwrap().runtime_row(RT).is_some(), "the tab still holds the tunnel");
    close_owner_via(&reg, &mux, "tab-1");
    assert!(reg.lock().unwrap().rows().is_empty(), "the tab's project forward and the tunnel both ended");
    assert_eq!(mux.ops().iter().filter(|o| *o == "cancel").count(), 2);
}

#[cfg(not(windows))]
#[test]
fn quit_cancels_runtime_forwards_and_unlinks_their_sockets() {
    let reg = Mutex::new(Registry::new());
    let mux = FakeMux::new();
    let s = spec(None, None);
    let dir = socket_dir();
    let sock = dir.path().join("rt-rt-abcd1234.sock");
    open_runtime_via(&reg, &mux, &runtime_request(&s, &socket("cm-abc"), &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
    std::fs::write(&sock, b"").unwrap();
    close_all_via(&reg, &mux);
    assert!(reg.lock().unwrap().rows().is_empty());
    assert!(!sock.exists());
    assert_eq!(mux.ops(), vec!["forward", "cancel"]);
}

/// The lock order `SOCKET_FILES` documents: a project open that drops a dead
/// or replaced master's runtime row waits for the socket-file lock with the
/// registry free. A runtime open holds that lock and then reads the registry,
/// so waiting the other way round stops both for good.
#[cfg(not(windows))]
#[test]
fn a_project_open_never_waits_for_the_socket_files_under_the_registry_lock() {
    for replaced in [false, true] {
        let reg = std::sync::Arc::new(Mutex::new(Registry::new()));
        let control = socket("cm-order");
        let dir = socket_dir();
        let sock = dir.path().join("rt-rt-abcd1234.sock");
        {
            let mux = FakeMux::new();
            mux.pid.set(Some(100));
            let s = spec(None, None);
            open_runtime_via(&reg, &mux, &runtime_request(&s, &control, &sock, RT, "runtime:rt-abcd1234", V4)).unwrap();
        }
        // Another runtime's open is in flight: it holds the socket-file lock.
        let files = SOCKET_FILES.lock_ok();
        let worker = {
            let (reg, control) = (reg.clone(), control.clone());
            std::thread::spawn(move || {
                let mut mux = FakeMux::new();
                mux.alive = replaced;
                mux.pid.set(Some(200));
                let s = spec(None, None);
                let _ = open_via(&reg, &mux, &request(&s, &control, "p1:a", "localhost", 7000), &fixed);
            })
        };
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        let mut free = false;
        while !free && std::time::Instant::now() < deadline {
            // The row is taken and the registry is not held while it waits.
            free = reg.try_lock().is_ok_and(|guard| guard.runtime_row(RT).is_none());
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        drop(files);
        worker.join().unwrap();
        assert!(free, "the registry stayed locked while the open waited for the socket files (replaced master: {replaced})");
    }
}
