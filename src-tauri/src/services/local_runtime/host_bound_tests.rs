//! Runtimes on a connected machine (`host_bound`, `runtime_key`, the tunnel
//! dial of `http_local`): pure and cross-OS, never the real keychain
//! (`runtime_key::test_store`).

use super::host_bound::*;
use super::*;
use crate::services::port_forward::BoundSocket;
use crate::schema::global_machine::GlobalMachine;
use crate::schema::Settings;
use serde_json::json;
use std::sync::Arc;

/// A project host (`alice@gpu.example:2222`, labelled), one of its workers
/// (`@node-2.example:22`, no label), and a Machines entry
/// (`bob@lab.example:22`, labelled).
fn machines() -> Machines {
    let projects = serde_json::from_value(json!([{
        "id": "p1", "name": "P", "status": "active", "position": 0, "local_file": "",
        "remote": { "user": "alice", "host": "GPU.example", "port": 2222, "remote_path": "/srv/p", "label": "Lab GPU" },
        "compute_hosts": [{ "id": "h1", "host": "node-2.example", "remote_path": "/srv/p" }]
    }]))
    .unwrap();
    let globals = vec![GlobalMachine {
        id: "m1".into(),
        user: Some("bob".into()),
        host: "lab.example".into(),
        port: None,
        label: Some("Lab box".into()),
        auto_connect: None,
    }];
    Machines { projects: Arc::new(projects), globals }
}

/// The source of the fixture's project primary host.
fn primary() -> HostSource {
    HostSource::ProjectHost { project_id: "p1".into(), host_id: "primary".into() }
}

const PROJECT_KEY: &str = "alice@gpu.example:2222";
const WORKER_KEY: &str = "@node-2.example:22";
const GLOBAL_KEY: &str = "bob@lab.example:22";

fn host_entry(id: &str, host: &str, port: u16) -> serde_json::Value {
    json!({ "id": id, "kind": "openai_compat", "host": host, "remote_port": port })
}

fn settings_with(entries: serde_json::Value) -> Settings {
    serde_json::from_value(json!({ "local_runtimes": entries })).expect("settings parse")
}

fn find(s: &Settings, id: &str) -> Result<RuntimeRecord, String> {
    runtime_for_with(false, Some(s), &machines, id)
}

fn bound(id: &str, host: &str, port: u16) -> RuntimeRecord {
    find(&settings_with(json!([host_entry(id, host, port)])), id).unwrap()
}

// ── Resolution and validation (step 1a) ─────────────────────────────────────

#[test]
fn the_machine_is_resolved_from_a_project_host_a_worker_or_a_machines_entry() {
    let m = machines();
    let (spec, source) = resolve_host_in(PROJECT_KEY, &m.projects, &m.globals).unwrap();
    assert_eq!((spec.host.as_str(), spec.port, source), ("GPU.example", Some(2222), primary()));
    let (spec, source) = resolve_host_in(WORKER_KEY, &m.projects, &m.globals).unwrap();
    assert_eq!((spec.host.as_str(), source), ("node-2.example", HostSource::ProjectHost { project_id: "p1".into(), host_id: "h1".into() }));
    let (spec, source) = resolve_host_in(GLOBAL_KEY, &m.projects, &m.globals).unwrap();
    assert_eq!((spec.host.as_str(), spec.label.as_deref(), source), ("lab.example", Some("Lab box"), HostSource::GlobalMachine("m1".into())));
    assert!(spec.remote_path.is_empty(), "a Machines entry has no project folder");
    for unknown in ["alice@gpu.example:22", "@gpu.example:2222", "bob@other.example:22", "", "gpu.example"] {
        assert!(resolve_host_in(unknown, &m.projects, &m.globals).is_none(), "{unknown}");
    }
    assert!(resolve_host_in(GLOBAL_KEY, &[], &[]).is_none(), "nothing configured, nothing found");

    // A Machines entry wins over a project host on the same target.
    let mut both = machines();
    both.globals.push(GlobalMachine { id: "m2".into(), user: Some("alice".into()), host: "gpu.example".into(), port: Some(2222), label: None, auto_connect: None });
    assert_eq!(both.resolve(PROJECT_KEY).unwrap().1, HostSource::GlobalMachine("m2".into()));
}

#[test]
fn a_host_bound_record_is_resolved_and_never_has_a_local_address() {
    let s = settings_with(json!([
        { "id": "rt-host0001", "kind": "openai_compat", "label": "vLLM", "host": PROJECT_KEY, "remote_port": 8000,
          "remote_prefix": "/engines/v1/", "remote_listener_uid": 2001 }
    ]));
    let rec = find(&s, "rt-host0001").unwrap();
    let host = rec.host.clone().unwrap();
    assert_eq!((host.target_key.as_str(), host.remote_port, host.remote_prefix.as_str()), (PROJECT_KEY, 8000, "/engines"));
    assert_eq!((host.remote_listener_uid, host.source.clone(), host.machine_label()), (Some(2001), primary(), "Lab GPU".to_string()));
    assert_eq!(rec.label.as_deref(), Some("vLLM"));
    assert_eq!(rec.base.port, 0, "no local address: nothing can be reached at it");
    assert!(!rec.base.loopback, "and no locality or owner check takes it for this machine");
    assert_eq!(rec.listener_uid, None);

    // The machine's own view of the server, for a tab that runs there.
    let v4 = rec.remote_base(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)).unwrap();
    assert_eq!((v4.url(), v4.loopback), ("http://127.0.0.1:8000/engines".to_string(), true));
    let v6 = rec.remote_base(std::net::IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)).unwrap();
    assert_eq!(v6.url(), "http://[::1]:8000/engines");
    let here = runtime_for_with(false, Some(&settings_with(json!([{ "id": "rt-here0001", "kind": "lmstudio", "base_url": "127.0.0.1:1234" }]))), &machines, "rt-here0001").unwrap();
    assert_eq!(here.remote_base(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)), None);

    // Its target is the tunnel, with no socket yet: never an address.
    let target = rec.target();
    assert_eq!(target.tunnel, Some(http_local::Tunnel { runtime_id: "rt-host0001".into(), socket: None }));
    assert_eq!(target.addr, "127.0.0.1:8000", "the Host line only");
    assert!(here.target().tunnel.is_none(), "a runtime on this computer is dialled as before");
}

#[test]
fn a_host_bound_record_is_validated_field_by_field() {
    let s = settings_with(json!([
        host_entry("rt-good0001", GLOBAL_KEY, 8000),
        { "id": "rt-kind0001", "kind": "lmstudio", "host": GLOBAL_KEY, "remote_port": 8000 },
        { "id": "rt-kind0002", "kind": "vllm_native", "host": GLOBAL_KEY, "remote_port": 8000 },
        host_entry("rt-port0000", GLOBAL_KEY, 0),
        { "id": "rt-pref0001", "kind": "openai_compat", "host": GLOBAL_KEY, "remote_port": 8000, "remote_prefix": "/a/../b" },
        { "id": "rt-pref0002", "kind": "openai_compat", "host": GLOBAL_KEY, "remote_port": 8000, "remote_prefix": "engines" },
        { "id": "rt-pref0003", "kind": "openai_compat", "host": GLOBAL_KEY, "remote_port": 8000, "remote_prefix": "/a b" },
        host_entry("rt-dash0001", "-oProxyCommand=x", 8000),
        host_entry("rt-ctrl0001", "bob@lab.example:22\n", 8000),
        host_entry("rt-fmt00001", "bob@lab\u{202e}.example:22", 8000),
        host_entry("rt-none0001", "", 8000),
        host_entry("rt-gone0001", "carol@elsewhere.example:22", 8000),
        { "id": "rt-both0001", "kind": "openai_compat", "base_url": "http://127.0.0.1:8000", "host": GLOBAL_KEY, "remote_port": 8000 },
        { "id": "rt-both0002", "kind": "openai_compat", "base_url": 7, "host": GLOBAL_KEY, "remote_port": 8000 },
        { "id": "rt-labl0001", "kind": "openai_compat", "host": GLOBAL_KEY, "remote_port": 8000, "label": "a\u{7}b" },
        host_entry("Rt-UPPER", GLOBAL_KEY, 8000),
    ]));
    assert!(find(&s, "rt-good0001").is_ok());
    let err = |id: &str| find(&s, id).unwrap_err();
    assert!(err("rt-kind0001").starts_with(INVALID_RECORD), "only openai_compat in v1");
    assert_eq!(err("rt-kind0002"), UNSUPPORTED_KIND);
    assert!(err("rt-port0000").starts_with(INVALID_RECORD));
    for id in ["rt-pref0001", "rt-pref0002", "rt-pref0003"] {
        assert!(err(id).starts_with(INVALID_URL), "{id}: {}", err(id));
    }
    for id in ["rt-dash0001", "rt-ctrl0001", "rt-fmt00001", "rt-none0001"] {
        assert!(err(id).starts_with(INVALID_RECORD), "{id}: {}", err(id));
    }
    assert!(err("rt-gone0001").starts_with(UNKNOWN_HOST), "an unconfigured target is never used");
    assert!(err("rt-both0001").starts_with(INVALID_RECORD), "an address and a machine");
    assert!(err("rt-both0002").starts_with(INVALID_RECORD), "an odd address beside a machine");
    assert!(err("rt-labl0001").starts_with(INVALID_LABEL));
    assert_eq!(err("Rt-UPPER"), UNKNOWN_RUNTIME);

    // Listed: the good one with its machine's label, the rest invalid without one.
    let listed = list_with(&s, &machines);
    assert_eq!(listed.len(), 16, "an entry without a runtime id shape is still listed by its id");
    let good = &listed[0];
    assert_eq!((good.status, good.remote, good.base_url.as_deref()), (EntryStatus::Ok, true, None));
    let info = good.host.as_ref().unwrap();
    assert_eq!((info.label.as_str(), info.remote_port, info.source.clone()), ("Lab box", 8000, HostSource::GlobalMachine("m1".into())));
    assert!(listed[1..].iter().all(|r| r.status != EntryStatus::Ok && r.host.is_none() && r.problem.is_some()), "{listed:?}");

    // The same machine removed from the registry: the record is out.
    assert!(runtime_for_with(false, Some(&s), &Machines::default, "rt-good0001").unwrap_err().starts_with(UNKNOWN_HOST));
}

#[test]
fn a_project_host_without_a_label_is_named_by_its_project() {
    let rec = bound("rt-work0001", WORKER_KEY, 9000);
    assert_eq!(rec.host.unwrap().machine_label(), "P", "the project's name, never the SSH host name");
    // Two projects on one machine: the first one's name.
    let mut m = machines();
    let mut projects = (*m.projects).clone();
    let mut second = projects[0].clone();
    second.id = "p2".into();
    second.name = "Second".into();
    projects.push(second);
    projects[0].extra.get_mut("remote").unwrap().as_object_mut().unwrap().remove("label");
    m.projects = Arc::new(projects);
    let (spec, source) = resolve_host_in(PROJECT_KEY, &m.projects, &m.globals).unwrap();
    assert_eq!((spec.label.as_deref(), source), (Some("P"), primary()));
    // A Machines entry keeps its own label; without one, its host name.
    let (spec, _) = resolve_host_in(GLOBAL_KEY, &m.projects, &m.globals).unwrap();
    assert_eq!(spec.label.as_deref(), Some("Lab box"));
    assert_eq!(project_host_label(None, "  ", "node.example"), "node.example", "only a nameless project");
    assert_eq!(project_host_label(Some(" Mine "), "P", "node.example"), "Mine");
}

#[test]
fn plain_records_are_untouched_and_never_read_the_machines() {
    let s = settings_with(json!([{ "id": "rt-here0001", "kind": "lmstudio", "base_url": "127.0.0.1:1234", "label": "LM" }]));
    let unread = || -> Machines { panic!("a record with an address reads no machine registry") };
    let rec = runtime_for_with(false, Some(&s), &unread, "rt-here0001").unwrap();
    assert_eq!((rec.host, rec.base.url()), (None, "http://127.0.0.1:1234".to_string()));
    let listed = list_with(&s, &unread);
    assert_eq!((listed[0].status, listed[0].remote, listed[0].host.clone()), (EntryStatus::Ok, false, None));
    let wire = serde_json::to_value(&listed[0]).unwrap();
    assert!(wire.get("host").is_none(), "the wire of an address record is unchanged: {wire}");
}

#[test]
fn the_state_codes_and_the_source_have_fixed_wire_names() {
    let codes: Vec<String> = [
        HostState::UnsupportedOs,
        HostState::HostDisconnected,
        HostState::TunnelDown,
        HostState::ListenerRefused,
        HostState::OwnerUnknown,
        HostState::NotAnswering,
        HostState::NeedsKey,
        HostState::Ok,
    ]
    .iter()
    .map(|s| serde_json::to_value(s).unwrap().as_str().unwrap().to_string())
    .collect();
    assert_eq!(codes, ["unsupported_os", "host_disconnected", "tunnel_down", "listener_refused", "owner_unknown", "not_answering", "needs_key", "ok"]);
    assert_eq!(serde_json::to_value(primary()).unwrap(), json!({ "kind": "project_host", "projectId": "p1", "hostId": "primary" }));
    assert_eq!(serde_json::to_value(HostSource::GlobalMachine("m1".into())).unwrap(), json!({ "kind": "global_machine", "id": "m1" }));
    // Until the tunnel exists the state is the OS's answer or `tunnel_down`.
    let want = if cfg!(windows) { HostState::UnsupportedOs } else { HostState::TunnelDown };
    assert_eq!(host_state("rt-host0001"), want);
    let s = settings_with(json!([host_entry("rt-host0001", GLOBAL_KEY, 8000)]));
    let wire = serde_json::to_value(&list_with(&s, &machines)[0]).unwrap();
    assert_eq!(wire["host"]["state"], json!(if cfg!(windows) { "unsupported_os" } else { "tunnel_down" }));
    assert_eq!(wire["host"]["remotePort"], json!(8000));
    assert_eq!(wire["host"]["hasKey"], json!(false));
}

// ── Never local, no process control ─────────────────────────────────────────

#[test]
fn a_host_bound_runtime_is_never_local() {
    let runtime = bound("rt-host0001", GLOBAL_KEY, 8000).runtime();
    assert_eq!(runtime.locality("m").unwrap(), Answer::Known(Locality::NotLocal(WHY_OTHER_MACHINE.into())));
}

#[test]
fn a_host_bound_runtime_is_never_started_installed_or_updated() {
    let rec = bound("rt-host0001", GLOBAL_KEY, 8000);
    let lines = std::cell::RefCell::new(Vec::<String>::new());
    let emit = |l: &str| lines.borrow_mut().push(l.to_string());
    for err in [
        process::start(&rec).unwrap_err(),
        process::install(&rec, &emit).unwrap_err(),
        process::update(&rec, &emit).unwrap_err(),
        process::installed_version(&rec).unwrap_err(),
    ] {
        assert!(err.starts_with(process::REMOTE_NO_PROCESS), "{err}");
    }
    assert!(lines.borrow().is_empty(), "refused before anything ran");
    assert!(!process::is_owned(&rec.id));
}

// ── The dial ────────────────────────────────────────────────────────────────

#[test]
fn without_a_forward_every_request_is_tunnel_down_before_dialling() {
    let rec = bound("rt-host0001", GLOBAL_KEY, 8000);
    let runtime = rec.runtime();
    for err in [
        runtime.list_models().unwrap_err(),
        runtime.probe().unwrap_err(),
        runtime.endpoints().unwrap_err(),
        model_list(runtime.as_ref()).unwrap_err(),
        http_local::open_lines(&rec.target(), "/v1/models", std::time::Duration::from_secs(1)).err().unwrap(),
    ] {
        assert!(err.starts_with(TUNNEL_DOWN), "{err}");
    }
    // A socket that is not there is the same: no fallback to an address.
    let dir = tempfile::tempdir().unwrap();
    let target = http_local::Target {
        tunnel: Some(http_local::Tunnel { runtime_id: rec.id.clone(), socket: Some(BoundSocket::record(&dir.path().join("gone.sock"))) }),
        ..rec.target()
    };
    let err = http_local::request(&target, "GET", "/v1/models", None, std::time::Duration::from_secs(1)).unwrap_err();
    assert!(err.starts_with(TUNNEL_DOWN), "{err}");
}

#[test]
fn a_401_from_the_listing_needs_a_key_only_on_a_connected_machine() {
    use http_local::test_http;
    let rec = bound("rt-host0001", GLOBAL_KEY, 8000);
    let here = runtime_for_with(false, Some(&settings_with(json!([{ "id": "rt-here0001", "kind": "openai_compat", "base_url": "127.0.0.1:8000" }]))), &machines, "rt-here0001").unwrap();
    test_http::set(Some(Box::new(|_: &str, _: &str, _: &str, _: Option<&str>| test_http::status(401))));
    let remote = rec.runtime().list_models();
    let local = here.runtime().list_models();
    test_http::set(None);
    assert_eq!(remote.unwrap_err(), NEEDS_KEY);
    assert_eq!(local.unwrap_err(), format!("{BAD_RESPONSE}: HTTP 401"), "a runtime on this computer is as before");
}

/// One request over a real Unix socket (the forward's local end): the head the
/// server read.
#[cfg(unix)]
fn exchange_over_socket(runtime_id: &str) -> (Result<http_local::Response, String>, String) {
    use std::io::{BufRead, BufReader, Write};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rt.sock");
    let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
    let server = std::thread::spawn(move || {
        let (mut sock, _) = listener.accept().unwrap();
        let mut head = String::new();
        let mut reader = BufReader::new(sock.try_clone().unwrap());
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
            head.push_str(&line);
        }
        sock.write_all(b"HTTP/1.0 200 OK\r\n\r\n{\"data\":[{\"id\":\"m:1\"}]}").unwrap();
        head
    });
    let target = http_local::Target {
        addr: "127.0.0.1:8000".into(),
        listener_uid: None,
        trusted_pids: Vec::new(),
        runtime_key: None,
        tunnel: Some(http_local::Tunnel { runtime_id: runtime_id.into(), socket: Some(BoundSocket::record(&path)) }),
    };
    let answer = http_local::request(&target, "GET", "/v1/models", None, std::time::Duration::from_secs(5));
    (answer, server.join().unwrap())
}

#[cfg(unix)]
#[test]
fn a_request_goes_over_the_forwards_socket_with_the_key() {
    let id = "rt-sock0001";
    runtime_key::test_store::plant(&runtime_key::account(id), "sk-test-0123456789");
    let (answer, head) = exchange_over_socket(id);
    assert_eq!(answer.unwrap().body, r#"{"data":[{"id":"m:1"}]}"#);
    assert!(head.starts_with("GET /v1/models HTTP/1.0\r\nHost: 127.0.0.1:8000\r\n"), "{head}");
    assert!(head.contains("Authorization: Bearer sk-test-0123456789\r\n"), "{head}");

    // No key saved: no header, and the server's 401 says so.
    runtime_key::clear(id).unwrap();
    let (_, head) = exchange_over_socket(id);
    assert!(!head.to_ascii_lowercase().contains("authorization"), "{head}");
}

/// A target that is not a tunnel never carries a key, whatever is saved.
#[test]
fn the_key_is_never_sent_to_a_runtime_on_this_computer() {
    use std::io::{BufRead, BufReader, Write};
    let id = "rt-here0001";
    runtime_key::test_store::plant(&runtime_key::account(id), "sk-never-here");
    // The dial judges the server end of the connection (gap 162). Other tests
    // of this binary fork all the time, and a child between fork and exec (or
    // a test's non-dumpable squatter) briefly holds this process's sockets, so
    // one look can refuse this process's own server: try a fresh one again.
    let mut answer = None;
    for _ in 0..5 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let server = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut head = String::new();
            let mut reader = BufReader::new(sock.try_clone().unwrap());
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                head.push_str(&line);
            }
            let _ = sock.write_all(b"HTTP/1.0 200 OK\r\n\r\n{}");
            // End the answer, then let the client close first: under load
            // Windows can turn an immediate close into a reset.
            let _ = sock.shutdown(std::net::Shutdown::Write);
            let _ = sock.set_read_timeout(Some(std::time::Duration::from_secs(5)));
            let _ = std::io::copy(&mut reader, &mut std::io::sink());
            head
        });
        let here = runtime_for_with(false, Some(&settings_with(json!([{ "id": id, "kind": "openai_compat", "base_url": addr }]))), &machines, id).unwrap();
        let Ok(mut conn) = http_local::dial(&here.target()) else {
            drop(server.join());
            continue;
        };
        let raw = http_local::send_for_test(&mut conn, &addr, "GET", "/v1/models");
        drop(conn);
        answer = Some((raw, server.join().unwrap()));
        break;
    }
    let (raw, head) = answer.expect("this process's own server passed the judged dial");
    assert!(raw.is_ok(), "{raw:?}");
    assert!(!head.to_ascii_lowercase().contains("authorization"), "{head}");
    runtime_key::clear(id).unwrap();
}

// ── The key store (step 1e) ─────────────────────────────────────────────────

#[test]
fn a_key_is_refused_for_a_kind_here_that_takes_none_and_kept_on_a_connected_machine() {
    let rec = bound("rt-key00001", GLOBAL_KEY, 8000);
    let here = runtime_for_with(false, Some(&settings_with(json!([{ "id": "rt-here0002", "kind": "openai_compat", "base_url": "127.0.0.1:8000" }]))), &machines, "rt-here0002").unwrap();
    assert!(runtime_key::set_for(&here, "sk-abc").unwrap_err().starts_with(runtime_key::KEY_REFUSED));
    assert!(!runtime_key::has("rt-here0002"));
    for bad in ["", " ", "sk-abc\r\nX-Evil: 1", "sk abc", "sk-\u{e9}", &"k".repeat(runtime_key::MAX_KEY_BYTES + 1)] {
        let err = runtime_key::set_for(&rec, bad).unwrap_err();
        assert!(err.starts_with(runtime_key::INVALID_KEY), "{bad:?}: {err}");
        assert!(bad.trim().is_empty() || !err.contains(bad.trim()), "the key is never repeated: {err}");
    }
    assert!(!runtime_key::has(&rec.id));
    runtime_key::set_for(&rec, "  sk-abc-123  ").unwrap();
    assert_eq!(runtime_key::get(&rec.id).as_deref(), Some("sk-abc-123"), "trimmed");
    assert!(runtime_key::has(&rec.id));
    // A value of the wrong shape planted in the keychain is never sent.
    runtime_key::test_store::plant(&runtime_key::account(&rec.id), "a\r\nb");
    assert_eq!(runtime_key::get(&rec.id), None);
    runtime_key::clear(&rec.id).unwrap();
    assert_eq!(runtime_key::account("rt-key00001"), "runtime-key:rt-key00001");
}

/// The key never reaches a listed row, the serialized wire, an error string or
/// a record's debug text.
#[test]
fn the_key_never_leaves_the_keychain_but_as_the_header() {
    const KEY: &str = "sk-SECRET-never-shown-42";
    let s = settings_with(json!([host_entry("rt-leak0001", GLOBAL_KEY, 8000)]));
    let rec = find(&s, "rt-leak0001").unwrap();
    runtime_key::set_for(&rec, KEY).unwrap();
    let listed = list_with(&s, &machines);
    assert!(listed[0].host.as_ref().unwrap().has_key);
    let wire = serde_json::to_string(&listed).unwrap();
    assert!(!wire.contains(KEY), "{wire}");
    assert!(!format!("{listed:?}{rec:?}{:?}", rec.target()).contains(KEY));
    let errors = [
        rec.runtime().list_models().unwrap_err(),
        runtime_key::set_for(&rec, &format!("{KEY} x")).unwrap_err(),
        runtime_key::set_for(&find(&settings_with(json!([{ "id": "rt-here0003", "kind": "openai_compat", "base_url": "127.0.0.1:8000" }])), "rt-here0003").unwrap(), KEY).unwrap_err(),
    ];
    for err in errors {
        assert!(!err.contains(KEY), "{err}");
    }
    runtime_key::clear(&rec.id).unwrap();
}

/// Source scan: nothing that touches the key logs, prints or formats it into
/// anything but the request head.
#[test]
fn no_key_path_logs_or_formats_the_key() {
    let key_store = include_str!("runtime_key.rs");
    let transport = include_str!("http_local.rs");
    let transport = &transport[..transport.find("#[cfg(test)]\nmod tests").unwrap()];
    for (file, code) in [("runtime_key.rs", key_store), ("http_local.rs", transport)] {
        for logs in ["log::", "tracing::", "println!", "eprintln!", "dbg!", "emit("] {
            assert!(!code.contains(logs), "{logs} in {file}");
        }
    }
    // The key is formatted in exactly one place: the request head's line.
    assert_eq!(transport.matches("{key").count(), 1, "http_local.rs");
    assert!(transport.contains(r#"format!("Authorization: Bearer {key}\r\n")"#));
    assert_eq!(key_store.matches("{key").count(), 0, "runtime_key.rs never formats a key");
    // The error strings of a failed exchange never hold the request head.
    assert!(!transport.contains("{req"), "http_local.rs");
}

#[test]
fn removing_a_runtime_takes_its_key_and_a_locked_keyring_keeps_both() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let draft = HostDraft {
        kind: "openai_compat".into(),
        target_key: GLOBAL_KEY.into(),
        remote_port: 8000,
        remote_prefix: None,
        label: Some("vLLM".into()),
        remote_listener_uid: None,
    };
    let rec = add_host_bound_at(&path, &draft, &machines()).unwrap();
    runtime_key::set_for(&rec, "sk-remove-me").unwrap();
    host_note::note(&rec.id, host_note::HostRefusalNote { uid: 1001, account: Some("eve".into()) });

    runtime_key::test_store::set_locked(true);
    let locked = remove_at(&path, &rec.id);
    runtime_key::test_store::set_locked(false);
    assert!(locked.unwrap_err().starts_with(runtime_key::KEY_LOCKED));
    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(read["local_runtimes"][0]["id"], json!(rec.id), "nothing was written");
    assert!(runtime_key::has(&rec.id));

    assert_eq!(remove_at(&path, &rec.id), Ok(true));
    assert!(!runtime_key::has(&rec.id), "the key went with the record");
    assert_eq!(host_note::get(&rec.id), None, "and its note");
}

// ── The store functions (patch_json) ────────────────────────────────────────

#[test]
fn a_host_bound_runtime_is_added_once_per_kind_machine_and_port() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let on_disk = json!({ "rev": 3, "local_runtimes": [{ "id": "rt-future", "kind": "vllm_native", "base_url": "http://127.0.0.1:8000", "later": 1 }] });
    std::fs::write(&path, serde_json::to_string(&on_disk).unwrap()).unwrap();
    let draft = HostDraft {
        kind: "openai_compat".into(),
        target_key: PROJECT_KEY.into(),
        remote_port: 8000,
        remote_prefix: Some("/engines/".into()),
        label: Some("  vLLM  ".into()),
        remote_listener_uid: Some(2001),
    };
    let rec = add_host_bound_at(&path, &draft, &machines()).unwrap();
    assert!(id_ok(&rec.id));
    assert_eq!((rec.label.as_deref(), rec.host.as_ref().unwrap().remote_prefix.as_str()), (Some("vLLM"), "/engines"));
    assert_eq!(add_host_bound_at(&path, &draft, &machines()).unwrap_err(), DUPLICATE);
    let other_port = HostDraft { remote_port: 8001, ..draft.clone() };
    let second = add_host_bound_at(&path, &other_port, &machines()).unwrap();
    assert_ne!(second.id, rec.id);

    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(read["rev"], 5);
    assert_eq!(read["local_runtimes"][0], on_disk["local_runtimes"][0], "an entry it does not own is kept as written");
    assert_eq!(
        read["local_runtimes"][1],
        json!({ "id": rec.id, "kind": "openai_compat", "label": "vLLM", "host": PROJECT_KEY, "remote_port": 8000,
                "remote_prefix": "/engines", "remote_listener_uid": 2001 })
    );
    assert!(read["local_runtimes"][1].get("base_url").is_none(), "no local address is ever stored");

    // Refused before anything is written: an unconfigured machine, a bad port, a kind.
    for bad in [
        HostDraft { target_key: "carol@elsewhere.example:22".into(), ..draft.clone() },
        HostDraft { remote_port: 0, ..draft.clone() },
        HostDraft { kind: "lmstudio".into(), remote_port: 9000, ..draft.clone() },
        HostDraft { remote_prefix: Some("/../x".into()), remote_port: 9001, ..draft.clone() },
    ] {
        assert!(add_host_bound_at(&path, &bad, &machines()).is_err(), "{bad:?}");
    }
    let after: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(after, read);

    // The named uid, set and dropped; only a change moves the revision.
    set_remote_listener_uid_at(&path, &rec.id, Some(3003)).unwrap();
    set_remote_listener_uid_at(&path, &rec.id, Some(3003)).unwrap();
    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!((read["rev"].clone(), read["local_runtimes"][1]["remote_listener_uid"].clone()), (json!(6), json!(3003)));
    set_remote_listener_uid_at(&path, &rec.id, None).unwrap();
    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert!(read["local_runtimes"][1].get("remote_listener_uid").is_none());
    assert_eq!(set_remote_listener_uid_at(&path, "rt-future", Some(1)).unwrap_err(), UNKNOWN_RUNTIME, "only a host-bound entry has one");
    assert_eq!(set_remote_listener_uid_at(&path, "rt-absent1", Some(1)).unwrap_err(), UNKNOWN_RUNTIME);

    assert_eq!(remove_at(&path, &second.id), Ok(true));
    assert_eq!(remove_at(&path, &rec.id), Ok(true));
}

#[test]
fn the_phone_sidecar_judges_a_host_bound_runtime_against_its_state_dir() {
    let dir = tempfile::tempdir().unwrap();
    let settings = json!({ "local_runtimes": [host_entry("rt-side0001", GLOBAL_KEY, 8000)] });
    std::fs::write(dir.path().join("settings.json"), serde_json::to_string(&settings).unwrap()).unwrap();
    assert!(!saved_in(dir.path(), "rt-side0001"), "no machine registry there: not usable");
    std::fs::write(dir.path().join("global_machines.json"), serde_json::to_string(&machines().globals).unwrap()).unwrap();
    assert!(saved_in(dir.path(), "rt-side0001"));
    assert!(runtime_in_raw_with(false, &settings, &machines, "rt-side0001").is_ok());
    assert!(runtime_in_raw_with(false, &settings, &Machines::default, "rt-side0001").unwrap_err().starts_with(UNKNOWN_HOST));
}

/// Gap 176: a socket renamed onto the forward's path, a link there and a plain
/// file there get no request and no key from the app's own client.
#[cfg(unix)]
#[test]
fn a_replaced_socket_gets_no_request_and_no_key() {
    use std::os::unix::net::UnixListener;
    let id = "rt-sockswap";
    runtime_key::test_store::plant(&runtime_key::account(id), "sk-test-0123456789");
    for swap in ["rename", "link", "file"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("rt.sock");
        let original = UnixListener::bind(&path).unwrap();
        let bound = BoundSocket::record(&path);
        let rogue_path = dir.path().join("rogue.sock");
        let rogue = UnixListener::bind(&rogue_path).unwrap();
        rogue.set_nonblocking(true).unwrap();
        match swap {
            "rename" => std::fs::rename(&rogue_path, &path).unwrap(),
            "link" => {
                std::fs::remove_file(&path).unwrap();
                std::os::unix::fs::symlink(&rogue_path, &path).unwrap();
            }
            _ => {
                std::fs::remove_file(&path).unwrap();
                std::fs::write(&path, b"x").unwrap();
            }
        }
        let target = http_local::Target {
            addr: "127.0.0.1:8000".into(),
            listener_uid: None,
            trusted_pids: Vec::new(),
            runtime_key: None,
            tunnel: Some(http_local::Tunnel { runtime_id: id.into(), socket: Some(bound) }),
        };
        let err = http_local::request(&target, "GET", "/v1/models", None, std::time::Duration::from_secs(1)).unwrap_err();
        assert!(err.starts_with(TUNNEL_DOWN), "{swap}: {err}");
        assert!(rogue.accept().is_err(), "{swap}: nothing connected, so nothing was sent");
        drop(original);
    }
    runtime_key::clear(id).unwrap();
}
