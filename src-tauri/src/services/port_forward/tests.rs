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
    for forbidden in ["url", "token", "path", "query"] {
        assert!(!row.to_ascii_lowercase().contains(forbidden), "ForwardRow mentions {forbidden}");
    }
}
