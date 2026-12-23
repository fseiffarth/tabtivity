//! The commands' rules, pure: ids only, the classes, "Find models" over a
//! fake ssh, and the scans that keep the phone and the restore path away from
//! the tunnel.

use super::*;
use crate::services::command_class::{class_of, CommandClass, OffReason};
use crate::services::port_forward::{PortForwardError, RuntimeRow};
use serde_json::json;
use std::cell::RefCell;
use std::net::Ipv4Addr;
use std::path::Path;

const COMMANDS: [&str; 9] = [
    "remote_runtime_hosts",
    "add_remote_runtime",
    "find_remote_runtime",
    "open_runtime_tunnel",
    "close_runtime_tunnel",
    "set_runtime_key",
    "clear_runtime_key",
    "set_runtime_listener_uid",
    "runtime_hosts_for_project",
];

fn projects() -> Vec<ProjectEntry> {
    serde_json::from_value(json!([
        { "id": "p1", "name": "P", "status": "active", "position": 0, "local_file": "",
          "remote": { "user": "alice", "host": "gpu.example", "port": 2222, "remote_path": "/srv/p", "label": "Lab GPU" },
          "compute_hosts": [{ "id": "h1", "host": "node-2.example", "remote_path": "/srv/p" }] },
        { "id": "p2", "name": "Same box", "status": "active", "position": 1, "local_file": "",
          "remote": { "user": "bob", "host": "lab.example", "remote_path": "/srv/q" } },
        { "id": "local", "name": "L", "status": "active", "position": 2, "local_file": "" }
    ]))
    .unwrap()
}

fn globals() -> Vec<GlobalMachine> {
    vec![GlobalMachine { id: "m1".into(), user: Some("bob".into()), host: "lab.example".into(), port: None, label: Some("Lab box".into()), auto_connect: None }]
}

fn project(id: &str, host: Option<&str>) -> RuntimeMachine {
    RuntimeMachine::Project { project_id: id.into(), host_id: host.map(str::to_string) }
}

#[test]
fn every_command_is_desktop_only() {
    for name in COMMANDS {
        assert_eq!(class_of(name), Some(CommandClass::Off(OffReason::DaemonLoopback)), "{name}");
    }
    // Probing and listing a saved runtime stay as classed: they open nothing.
    assert_eq!(class_of("probe_local_runtime"), Some(CommandClass::Core));
    assert_eq!(class_of("list_runtime_models"), Some(CommandClass::Core));
}

/// The signatures: ids only — no spec, host, address, path, bind, control
/// socket or local end; never a port but the server's own; nothing of Tauri
/// but the attribute; a server refused first.
#[test]
fn the_commands_take_ids_only() {
    let source = include_str!("../remote_runtime.rs");
    let code = &source[..source.find("#[cfg(test)]").unwrap()];
    let mut seen = Vec::new();
    for (at, _) in code.match_indices("pub async fn ") {
        let rest = &code[at + "pub async fn ".len()..];
        let name = rest.split('(').next().unwrap().to_string();
        let params = &rest[rest.find('(').unwrap() + 1..rest.find(") ->").unwrap()];
        for param in params.split(',').map(str::trim).filter(|p| !p.is_empty()) {
            let (pname, ptype) = param.split_once(':').unwrap();
            let pname = pname.trim();
            for banned in ["spec", "host", "path", "bind", "control", "addr", "url", "socket", "local"] {
                assert!(!pname.contains(banned), "{name}({pname})");
            }
            assert!(!pname.contains("port") || pname == "remote_port", "{name}({pname}): only the server's own port");
            for banned in ["AppHandle", "State<", "Window", "RemoteSpec", "PathBuf"] {
                assert!(!ptype.contains(banned), "{name}({pname}: {ptype})");
            }
        }
        if name == "find_remote_runtime" {
            assert!(!params.contains("port"), "Find never takes a port from the caller");
        }
        let body = &rest[rest.find('{').unwrap() + 1..];
        assert!(body.trim_start().starts_with("refuse_on_server()?;"), "{name}");
        seen.push(name);
    }
    let mut want: Vec<String> = COMMANDS.iter().map(|s| s.to_string()).collect();
    want.sort();
    seen.sort();
    assert_eq!(seen, want);
    // A tunnel is only ever opened over the pool's live target for the
    // record's own machine.
    assert!(code.contains("remote::live_spec_for_target(pool, &key).await"));
    assert!(code.contains("remote::live_spec_for_target(pool, &target_key).await"));
}

#[test]
fn reserved_and_unknown_ids_are_refused_before_any_ssh() {
    let (p, g) = (projects(), globals());
    for bad in [
        project("root", None),
        project("assistant", None),
        project("", None),
        project("nope", None),
        project("local", None),
        project("p1", Some("zz")),
        RuntimeMachine::Machine { machine_id: String::new() },
        RuntimeMachine::Machine { machine_id: "nope".into() },
    ] {
        assert_eq!(target_key_in(&bad, &p, &g), Err(UNKNOWN_MACHINE.to_string()), "{bad:?}");
    }
    assert_eq!(target_key_in(&project("p1", None), &p, &g).unwrap(), "alice@gpu.example:2222");
    assert_eq!(target_key_in(&project("p1", Some("primary")), &p, &g).unwrap(), "alice@gpu.example:2222");
    assert_eq!(target_key_in(&project("p1", Some("h1")), &p, &g).unwrap(), "@node-2.example:22");
    assert_eq!(target_key_in(&RuntimeMachine::Machine { machine_id: "m1".into() }, &p, &g).unwrap(), "bob@lab.example:22");
    for id in ["root", "assistant", "rt-", "ollama", "../x", "rt-ABCD"] {
        assert_eq!(host_record(id).unwrap_err(), rt::UNKNOWN_RUNTIME, "{id}");
    }
}

#[test]
fn the_machine_arrives_as_ids_on_the_wire() {
    let m: RuntimeMachine = serde_json::from_value(json!({ "source": "project", "projectId": "p1", "hostId": "h1" })).unwrap();
    assert_eq!(m, project("p1", Some("h1")));
    let m: RuntimeMachine = serde_json::from_value(json!({ "source": "project", "projectId": "p1" })).unwrap();
    assert_eq!(m, project("p1", None));
    let m: RuntimeMachine = serde_json::from_value(json!({ "source": "machine", "machineId": "m1" })).unwrap();
    assert_eq!(m, RuntimeMachine::Machine { machine_id: "m1".into() });
    assert!(serde_json::from_value::<RuntimeMachine>(json!({ "source": "spec", "host": "x" })).is_err());
}

#[test]
fn the_hosts_are_one_per_machine_with_the_machines_entry_first() {
    let rows = hosts_in(&projects(), &globals());
    let keys: Vec<&str> = rows.iter().map(|(_, k)| k.as_str()).collect();
    assert_eq!(keys, ["bob@lab.example:22", "alice@gpu.example:2222", "@node-2.example:22"]);
    let wire: Vec<serde_json::Value> = rows.iter().map(|(r, _)| serde_json::to_value(r).unwrap()).collect();
    assert_eq!(wire[0], json!({ "source": "machine", "machineId": "m1", "label": "Lab box", "connected": false, "hasRuntime": false }));
    assert_eq!(wire[1], json!({ "source": "project", "projectId": "p1", "hostId": "primary", "label": "Lab GPU", "connected": false, "hasRuntime": false }));
    // A worker with no label is named by its project, never its SSH host name.
    assert_eq!(wire[2]["label"], json!("P"));
}

/// A fake ssh for "Find models": the master and the owner check.
struct FindEnv {
    master: Master,
    owner: Result<IpAddr, OwnerRefusal>,
    calls: RefCell<Vec<String>>,
}

impl Env for FindEnv {
    fn supported(&self) -> bool {
        true
    }
    fn master(&self, _: &Path) -> Master {
        self.calls.borrow_mut().push("master".into());
        self.master
    }
    fn check_owner(&self, _: &LiveTarget, port: u16, uid: Option<u32>) -> Result<IpAddr, OwnerRefusal> {
        self.calls.borrow_mut().push(format!("check {port} {uid:?}"));
        self.owner.clone()
    }
    fn open_forward(&self, _: &LiveTarget, _: &str, _: &str, _: IpAddr, _: u16) -> Result<RuntimeRow, PortForwardError> {
        self.calls.borrow_mut().push("open".into());
        Err(PortForwardError::NotConnected)
    }
    fn row(&self, _: &str) -> Option<RuntimeRow> {
        None
    }
    fn close_runtime(&self, _: &str) -> bool {
        false
    }
    fn intact(&self, _: &crate::services::port_forward::BoundSocket) -> bool {
        false
    }
}

fn find_env(owner: Result<IpAddr, OwnerRefusal>) -> FindEnv {
    FindEnv { master: Master::Alive(Some(7)), owner, calls: RefCell::new(Vec::new()) }
}

fn live_lab() -> LiveTarget {
    LiveTarget { spec: remote::machine_spec(&globals()[0]), control_path: Path::new("ctl").join("cm"), conn_key: remote::machine_conn_key("m1") }
}

fn saved(draft: &HostDraft) -> RuntimeRecord {
    let machines = Machines { projects: std::sync::Arc::new(Vec::new()), globals: globals() };
    let setting = crate::schema::settings::LocalRuntimeHostSetting {
        id: "rt-found001".into(),
        kind: draft.kind.clone(),
        label: None,
        host: draft.target_key.clone(),
        remote_port: draft.remote_port,
        remote_prefix: None,
        remote_listener_uid: draft.remote_listener_uid,
        extra: Default::default(),
    };
    crate::services::local_runtime::host_bound::validate_host_record(&setting, &machines).unwrap()
}

#[test]
fn find_saves_only_for_an_accepted_owner_on_port_8000() {
    let key = "bob@lab.example:22";
    let drafts = RefCell::new(Vec::<HostDraft>::new());
    let save = |draft: HostDraft| {
        let record = saved(&draft);
        drafts.borrow_mut().push(draft);
        Ok(record)
    };
    let env = find_env(Ok(IpAddr::V4(Ipv4Addr::LOCALHOST)));
    match find_with(&env, &live_lab(), key, Some(2001), &save).unwrap() {
        Found::Accepted(record, ip) => {
            assert_eq!((record.host.unwrap().remote_port, ip), (8000, IpAddr::V4(Ipv4Addr::LOCALHOST)));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(env.calls.borrow().as_slice(), ["master", "check 8000 Some(2001)"], "one exchange, no HTTP, no forward");
    let draft = drafts.borrow()[0].clone();
    assert_eq!((draft.kind.as_str(), draft.remote_port, draft.remote_listener_uid, draft.target_key.as_str()), ("openai_compat", 8000, Some(2001), key));

    for (refusal, want) in [
        (OwnerRefusal::Refused { uid: 1666, account: Some("mallory".into()) }, FindAnswer::OtherAccount { uid: 1666, account: Some("mallory".into()) }),
        (OwnerRefusal::Nobody, FindAnswer::Nobody),
        (OwnerRefusal::Unknown, FindAnswer::OwnerUnknown),
    ] {
        drafts.borrow_mut().clear();
        let env = find_env(Err(refusal));
        assert_eq!(find_with(&env, &live_lab(), key, None, &save).unwrap(), Found::Refused(want));
        assert!(drafts.borrow().is_empty(), "nothing is saved");
        assert_eq!(env.calls.borrow().last().unwrap(), "check 8000 None");
    }
}

#[test]
fn find_refuses_a_machine_that_is_not_connected() {
    let save = |_: HostDraft| -> Result<RuntimeRecord, String> { panic!("nothing may be saved") };
    let env = FindEnv { master: Master::Dead, ..find_env(Ok(IpAddr::V4(Ipv4Addr::LOCALHOST))) };
    assert_eq!(find_with(&env, &live_lab(), "bob@lab.example:22", None, &save), Err(HOST_DISCONNECTED.to_string()));
    assert_eq!(env.calls.borrow().as_slice(), ["master"]);
    // The live connection is the pool's for this machine, never another's.
    let env = find_env(Ok(IpAddr::V4(Ipv4Addr::LOCALHOST)));
    assert_eq!(find_with(&env, &live_lab(), "carol@other.example:22", None, &save), Err(HOST_DISCONNECTED.to_string()));
    assert!(env.calls.borrow().is_empty());
    // The command itself: no live connection, no answer but this one.
    let source = include_str!("../remote_runtime.rs");
    assert!(source.contains(".await.ok_or_else(|| HOST_DISCONNECTED.to_string())?;"));
}

#[test]
fn the_find_answer_wire_shapes() {
    assert_eq!(serde_json::to_value(FindAnswer::Nobody).unwrap(), json!({ "found": "nobody" }));
    assert_eq!(serde_json::to_value(FindAnswer::OwnerUnknown).unwrap(), json!({ "found": "owner_unknown" }));
    assert_eq!(
        serde_json::to_value(FindAnswer::OtherAccount { uid: 1666, account: None }).unwrap(),
        json!({ "found": "other_account", "uid": 1666 })
    );
}

/// `PtyOptions.user_started` is read from a payload in either spelling and
/// never written back out, so no saved or replayed payload carries it.
#[test]
fn user_started_is_read_never_written() {
    let base = json!({ "id": "p:t", "cmd": "sh", "args": [], "cwd": "/", "cols": 80, "rows": 24 });
    let read = |extra: serde_json::Value| {
        let mut v = base.clone();
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value::<crate::terminal::PtyOptions>(v).unwrap()
    };
    assert!(!read(json!({})).user_started, "absent is no");
    assert!(read(json!({ "user_started": true })).user_started);
    assert!(read(json!({ "userStarted": true })).user_started);
    let written = serde_json::to_value(read(json!({ "user_started": true }))).unwrap();
    assert!(written.get("user_started").is_none() && written.get("userStarted").is_none());
}

/// Every Rust source file under `src/`, as (path, text).
fn sources() -> Vec<(std::path::PathBuf, String)> {
    let mut out = Vec::new();
    let mut stack = vec![Path::new(env!("CARGO_MANIFEST_DIR")).join("src")];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if path.extension().is_some_and(|e| e == "rs") {
                out.push((path.clone(), std::fs::read_to_string(&path).unwrap()));
            }
        }
    }
    out
}

/// No Rust spawn path — the launch restore, the phone's sidecar, a schedule,
/// a session helper — ever marks a spawn as user-started: only the window's
/// new-tab funnel may (plan decision 4).
#[test]
fn no_backend_path_sets_user_started() {
    let set = ["user_started: ", "true"].concat();
    let assign = ["user_started = ", "true"].concat();
    let mut offenders = Vec::new();
    for (path, text) in sources() {
        if text.contains(&set) || text.contains(&assign) {
            offenders.push(path);
        }
    }
    assert!(offenders.is_empty(), "{offenders:?}");
    let headless = include_str!("../../services/mobile_control/headless/launch.rs");
    assert!(headless.contains("user_started: false"));
    let prep = include_str!("../../services/launch_prep.rs");
    assert!(prep.contains("tunnel::open_for_spawn(&opts.id, opts.local_runtime.as_deref(), opts.user_started, pool).await;"));
}

/// The phone has no way to the tunnel: nothing under `services/mobile_control`
/// names the tunnel or these commands.
#[test]
fn no_mobile_path_reaches_the_tunnel() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("services").join("mobile_control");
    for (path, text) in sources().into_iter().filter(|(p, _)| p.starts_with(&root)) {
        for needle in ["tunnel::", "remote_runtime", "open_runtime_tunnel", "find_remote_runtime", "add_remote_runtime", "set_runtime_key"] {
            assert!(!text.contains(needle), "{} names {needle}", path.display());
        }
    }
}

/// Removing a record that no longer validates still ends its Machines entry's
/// connection: the machine is read off the raw saved entry, not through
/// `runtime_for` (which refuses it).
#[test]
fn a_removed_record_that_no_longer_validates_still_ends_its_machine_connection() {
    let broken = json!({ "local_runtimes": [
        { "id": "rt-bad00001", "kind": "not-a-kind", "host": "bob@lab.example:22", "remote_port": 8000 },
        { "id": "rt-here0001", "kind": "lmstudio", "base_url": "127.0.0.1:1234" }
    ] });
    assert!(rt::runtime_for_in(false, serde_json::from_value(broken.clone()).ok().as_ref(), "rt-bad00001").is_err(), "it does not validate");
    assert_eq!(saved_target_of(&broken, "rt-bad00001").as_deref(), Some("bob@lab.example:22"));
    assert_eq!(saved_target_of(&broken, "rt-here0001"), None, "a runtime here names no machine");
    assert_eq!(saved_target_of(&broken, "rt-none0001"), None);

    // After the removal nothing names the machine: its connection ends.
    let after = json!({ "local_runtimes": [{ "id": "rt-here0001", "kind": "lmstudio", "base_url": "127.0.0.1:1234" }] });
    assert_eq!(machine_to_end("bob@lab.example:22", &globals(), &after).as_deref(), Some("m1"));
    // Another runtime still names it, or it is a project host: it stays.
    let still = json!({ "local_runtimes": [{ "id": "rt-other001", "kind": "openai_compat", "host": "bob@lab.example:22", "remote_port": 9000 }] });
    assert_eq!(machine_to_end("bob@lab.example:22", &globals(), &still), None);
    assert_eq!(machine_to_end("alice@gpu.example:2222", &globals(), &after), None);
}

/// Which runtime on this computer a key can be saved for: an oMLX at a
/// loopback address, and nothing else.
#[test]
fn a_key_is_taken_for_an_omlx_here_and_refused_for_any_other_kind_here() {
    let record = |kind: &str, url: &str| {
        let setting = serde_json::from_value(json!({ "id": "rt-key00001", "kind": kind, "base_url": url })).unwrap();
        rt::validate_record(&setting, true).unwrap()
    };
    assert!(takes_key(record("omlx", "http://127.0.0.1:8000")).is_ok());
    for (kind, url) in [("omlx", "http://192.0.2.9:8000"), ("llama_server", "http://127.0.0.1:8080"), ("openai_compat", "http://127.0.0.1:8000")] {
        assert_eq!(takes_key(record(kind, url)).unwrap_err(), tunnel::NOT_HOST_BOUND, "{kind} {url}");
    }
}
