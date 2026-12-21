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
    let src = include_str!("ssh_common.rs");
    for builder in ["ssh_master_base_args", "ssh_password_master_base_args", "ssh_passphrase_master_base_args"] {
        let at = src.find(&format!("pub fn {builder}(")).unwrap_or_else(|| panic!("{builder}"));
        let body = &src[at..];
        let body = &body[..body.find("\n}\n").expect("end of fn")];
        let check = body.find("authorize_dial(user, host, port, ambient_intent(user, host, port))?");
        let target = body.find("ssh_target(user, host)");
        assert!(check.is_some_and(|c| target.is_some_and(|t| c < t)), "{builder} must authorize before building");
    }
    // Only the click takes a gesture in `connect_machine`.
    let own = include_str!("../remote.rs");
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
    let own = include_str!("../remote.rs");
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
    let own = include_str!("../remote.rs");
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
