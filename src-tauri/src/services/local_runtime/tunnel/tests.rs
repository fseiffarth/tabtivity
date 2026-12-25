//! The tunnel over fakes: no ssh, no registry, no keychain. Each test makes
//! its own [`Session`] and uses runtime ids of its own (the refusal notes are
//! process-wide).

use super::*;
use crate::schema::global_machine::GlobalMachine;
use crate::services::local_runtime::host_bound::{validate_host_record, Machines};
use crate::schema::settings::LocalRuntimeHostSetting;
use std::cell::RefCell;
use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::sync::Arc;

const KEY: &str = "bob@lab.example:22";
const OTHER_KEY: &str = "carol@other.example:22";
const V4: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
const V6: IpAddr = IpAddr::V6(Ipv6Addr::LOCALHOST);

fn machine(id: &str, user: &str, host: &str) -> GlobalMachine {
    GlobalMachine { id: id.into(), user: Some(user.into()), host: host.into(), port: None, label: None, auto_connect: None }
}

fn machines() -> Machines {
    Machines { projects: Arc::new(Vec::new()), globals: vec![machine("m1", "bob", "lab.example"), machine("m2", "carol", "other.example")] }
}

fn record_on(id: &str, key: &str, uid: Option<u32>) -> RuntimeRecord {
    let setting = LocalRuntimeHostSetting {
        id: id.into(),
        kind: "openai_compat".into(),
        label: None,
        host: key.into(),
        remote_port: 8000,
        remote_prefix: None,
        remote_listener_uid: uid,
        extra: Default::default(),
    };
    validate_host_record(&setting, &machines()).expect("a valid record")
}

fn record(id: &str) -> RuntimeRecord {
    record_on(id, KEY, None)
}

fn live_for(user: &str, host: &str) -> LiveTarget {
    let spec = crate::services::remote::machine_spec(&machine("x", user, host));
    LiveTarget { spec, control_path: Path::new("ctl").join("cm-lab"), conn_key: crate::services::remote::machine_conn_key("m1") }
}

fn live() -> LiveTarget {
    live_for("bob", "lab.example")
}

/// The fake ssh and registry: every call is recorded in order.
struct Fake {
    supported: bool,
    master: RefCell<Master>,
    owner: RefCell<Result<IpAddr, OwnerRefusal>>,
    open_error: RefCell<Option<PortForwardError>>,
    rows: RefCell<HashMap<String, RuntimeRow>>,
    sockets: RefCell<bool>,
    calls: RefCell<Vec<String>>,
}

impl Fake {
    fn new() -> Fake {
        Fake {
            supported: true,
            master: RefCell::new(Master::Alive(Some(41))),
            owner: RefCell::new(Ok(V4)),
            open_error: RefCell::new(None),
            rows: RefCell::new(HashMap::new()),
            sockets: RefCell::new(true),
            calls: RefCell::new(Vec::new()),
        }
    }

    fn calls(&self) -> Vec<String> {
        self.calls.borrow().clone()
    }

    fn ssh_calls(&self) -> Vec<String> {
        self.calls().into_iter().filter(|c| !c.starts_with("row ") && !c.starts_with("socket ")).collect()
    }

    /// A row for `id` made in the master with pid `pid`.
    fn plant_row(&self, id: &str, pid: Option<u32>) {
        self.rows.borrow_mut().insert(id.to_string(), row(id, pid));
    }
}

/// A fixture's socket: nothing is on disk at the relative path.
fn unbound(path: PathBuf) -> BoundSocket {
    BoundSocket::record(&path)
}

fn row(id: &str, pid: Option<u32>) -> RuntimeRow {
    RuntimeRow {
        socket: unbound(Path::new("rt").join(format!("{id}.sock"))),
        master_pid: pid,
        control_path: Path::new("ctl").join("cm-lab"),
        target_key: KEY.into(),
        connection: crate::services::remote::machine_conn_key("m1"),
        remote: V4,
        remote_port: 8000,
    }
}

impl Env for Fake {
    fn supported(&self) -> bool {
        self.supported
    }

    fn master(&self, _control_path: &Path) -> Master {
        self.calls.borrow_mut().push("master".into());
        *self.master.borrow()
    }

    fn check_owner(&self, live: &LiveTarget, port: u16, named_uid: Option<u32>) -> Result<IpAddr, OwnerRefusal> {
        self.calls.borrow_mut().push(format!("check {} {port} {named_uid:?}", key_of(&live.spec)));
        self.owner.borrow().clone()
    }

    fn open_forward(&self, live: &LiveTarget, runtime_id: &str, owner: &str, remote: IpAddr, remote_port: u16) -> Result<RuntimeRow, PortForwardError> {
        self.calls.borrow_mut().push(format!("open {runtime_id} {owner} {remote} {remote_port} {}", key_of(&live.spec)));
        if let Some(e) = self.open_error.borrow().clone() {
            return Err(e);
        }
        let made = RuntimeRow { remote, master_pid: Some(41), ..row(runtime_id, None) };
        self.rows.borrow_mut().insert(runtime_id.to_string(), made.clone());
        Ok(made)
    }

    fn row(&self, runtime_id: &str) -> Option<RuntimeRow> {
        self.calls.borrow_mut().push(format!("row {runtime_id}"));
        self.rows.borrow().get(runtime_id).cloned()
    }

    fn close_runtime(&self, runtime_id: &str) -> bool {
        self.calls.borrow_mut().push(format!("close {runtime_id}"));
        self.rows.borrow_mut().remove(runtime_id).is_some()
    }

    fn intact(&self, socket: &BoundSocket) -> bool {
        self.calls.borrow_mut().push(format!("socket {}", socket.path().display()));
        // A row planted with a socket really bound is judged as `Real` does.
        *self.sockets.borrow() && (socket.intact() || !socket.path().is_absolute())
    }
}

fn session() -> Mutex<Session> {
    Mutex::new(Session::new())
}

// ── open ────────────────────────────────────────────────────────────────────

#[test]
fn an_os_that_cannot_forward_is_unsupported_and_runs_nothing() {
    let (s, env) = (session(), Fake { supported: false, ..Fake::new() });
    let rec = record("rt-tunos01");
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunos01", Some(&live())), Ok(HostState::UnsupportedOs));
    assert!(env.calls().is_empty());
    assert_eq!(status_in(&s, &env, &rec.id), HostState::UnsupportedOs);
    assert_eq!(host_target_in(&env, &rec.id), None);
}

#[test]
fn no_live_connection_is_host_disconnected_without_any_ssh() {
    let (s, env) = (session(), Fake::new());
    let rec = record("rt-tunnolive");
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunnolive", None), Ok(HostState::HostDisconnected));
    assert!(env.ssh_calls().is_empty(), "{:?}", env.calls());
    assert_eq!(status_in(&s, &env, &rec.id), HostState::HostDisconnected);
    assert!(nothing_wanted_in(&s));
}

/// The live connection is the pool's for the record's own target: one to any
/// other machine is no connection to this one, and nothing is asked of it.
#[test]
fn a_live_connection_to_another_machine_is_never_used() {
    let (s, env) = (session(), Fake::new());
    let rec = record("rt-tunother");
    let elsewhere = live_for("carol", "other.example");
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunother", Some(&elsewhere)), Ok(HostState::HostDisconnected));
    assert!(env.ssh_calls().is_empty(), "{:?}", env.calls());
    assert_eq!(open_accepted_in(&s, &env, &rec, "runtime:rt-tunother", &elsewhere, V4), Ok(HostState::HostDisconnected));
    assert!(env.ssh_calls().is_empty(), "{:?}", env.calls());
}

#[test]
fn a_dead_master_is_host_disconnected_before_the_owner_check() {
    let (s, env) = (session(), Fake::new());
    *env.master.borrow_mut() = Master::Dead;
    let rec = record("rt-tundead");
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tundead", Some(&live())), Ok(HostState::HostDisconnected));
    assert_eq!(env.ssh_calls(), ["master"]);
}

/// Plan decision 9: a down server on a shared machine is the squatter's
/// chance, so nobody listening opens nothing.
#[test]
fn nobody_listening_opens_nothing() {
    let (s, env) = (session(), Fake::new());
    *env.owner.borrow_mut() = Err(OwnerRefusal::Nobody);
    let rec = record("rt-tunnobody");
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunnobody", Some(&live())), Ok(HostState::NotAnswering));
    let calls = env.ssh_calls();
    assert!(!calls.iter().any(|c| c.starts_with("open ")), "{calls:?}");
    assert_eq!(calls, ["master", "check bob@lab.example:22 8000 None", "close rt-tunnobody"]);
    assert_eq!(status_in(&s, &env, &rec.id), HostState::NotAnswering);
    assert_eq!(host_target_in(&env, &rec.id), None);
    assert!(nothing_wanted_in(&s));
}

#[test]
fn a_refused_owner_cancels_an_existing_forward_and_leaves_a_note() {
    let (s, env) = (session(), Fake::new());
    let rec = record_on("rt-tunrefuse", KEY, Some(2001));
    env.plant_row(&rec.id, Some(41));
    *env.owner.borrow_mut() = Err(OwnerRefusal::Refused { uid: 1666, account: Some("mallory".into()) });
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunrefuse", Some(&live())), Ok(HostState::ListenerRefused));
    assert!(env.ssh_calls().contains(&"check bob@lab.example:22 8000 Some(2001)".to_string()), "the named uid is the record's");
    assert!(env.ssh_calls().contains(&"close rt-tunrefuse".to_string()));
    assert!(env.rows.borrow().is_empty(), "no forward stays open");
    assert_eq!(status_in(&s, &env, &rec.id), HostState::ListenerRefused);
    assert_eq!(note_for(&rec.id, HostState::ListenerRefused), Some(HostRefusalNote { uid: 1666, account: Some("mallory".into()) }));
    assert_eq!(note_for(&rec.id, HostState::Ok), None, "the note goes with listener_refused only");
    // A later pass clears it.
    *env.owner.borrow_mut() = Ok(V6);
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunrefuse", Some(&live())), Ok(HostState::Ok));
    assert_eq!(host_note::get(&rec.id), None);
    assert_eq!(env.rows.borrow()[&rec.id].remote, V6, "the literal the check chose");
}

#[test]
fn an_unreadable_owner_is_owner_unknown() {
    let (s, env) = (session(), Fake::new());
    *env.owner.borrow_mut() = Err(OwnerRefusal::Unknown);
    let rec = record("rt-tununknown");
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tununknown", Some(&live())), Ok(HostState::OwnerUnknown));
    assert!(!env.ssh_calls().iter().any(|c| c.starts_with("open ")));
    assert_eq!(status_in(&s, &env, &rec.id), HostState::OwnerUnknown);
}

#[test]
fn an_accepted_owner_gets_the_forward_and_the_runtime_is_wanted() {
    let (s, env) = (session(), Fake::new());
    let rec = record("rt-tunok01");
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunok01", Some(&live())), Ok(HostState::Ok));
    assert_eq!(
        env.ssh_calls(),
        ["master", "check bob@lab.example:22 8000 None", "open rt-tunok01 runtime:rt-tunok01 127.0.0.1 8000 bob@lab.example:22"]
    );
    assert_eq!(wanted_on_in(&s, KEY), [("rt-tunok01".to_string(), vec!["runtime:rt-tunok01".to_string()])]);
    assert_eq!(status_in(&s, &env, &rec.id), HostState::Ok);
    assert_eq!(host_target_in(&env, &rec.id), Some(unbound(Path::new("rt").join("rt-tunok01.sock"))));
    // A tab joins as a second owner.
    assert_eq!(open_in(&s, &env, &rec, "proj:tab-1", Some(&live())), Ok(HostState::Ok));
    assert_eq!(wanted_on_in(&s, KEY)[0].1, ["proj:tab-1", "runtime:rt-tunok01"]);
}

#[test]
fn a_forward_ssh_refuses_is_an_error_and_a_gone_master_is_disconnected() {
    let (s, env) = (session(), Fake::new());
    let rec = record("rt-tunfail");
    *env.open_error.borrow_mut() = Some(PortForwardError::Failed("refused".into()));
    assert!(open_in(&s, &env, &rec, "runtime:rt-tunfail", Some(&live())).unwrap_err().contains("refused"));
    assert!(nothing_wanted_in(&s));
    *env.open_error.borrow_mut() = Some(PortForwardError::NotConnected);
    assert_eq!(open_in(&s, &env, &rec, "runtime:rt-tunfail", Some(&live())), Ok(HostState::HostDisconnected));
}

#[test]
fn a_runtime_on_this_computer_has_no_tunnel_and_an_owner_is_required() {
    let (s, env) = (session(), Fake::new());
    let setting = crate::schema::settings::LocalRuntimeSetting {
        id: "rt-tunlocal".into(),
        kind: "openai_compat".into(),
        base_url: "http://127.0.0.1:18089".into(),
        listener_uid: None,
        label: None,
        parallel: None,
        extra: Default::default(),
    };
    let local = crate::services::local_runtime::validate_record(&setting, false).unwrap();
    assert_eq!(open_in(&s, &env, &local, "runtime:rt-tunlocal", Some(&live())), Err(NOT_HOST_BOUND.to_string()));
    assert!(open_in(&s, &env, &record("rt-tunowner"), " ", Some(&live())).is_err());
    assert!(env.calls().is_empty());
}

// ── host_target and status ──────────────────────────────────────────────────

#[test]
fn host_target_needs_a_row_a_socket_and_the_recorded_master() {
    let env = Fake::new();
    let id = "rt-tuntarget";
    assert_eq!(host_target_in(&env, id), None, "no row");
    env.plant_row(id, Some(41));
    assert_eq!(host_target_in(&env, id), Some(unbound(Path::new("rt").join("rt-tuntarget.sock"))));
    *env.master.borrow_mut() = Master::Dead;
    assert_eq!(host_target_in(&env, id), None, "a dead master");
    *env.master.borrow_mut() = Master::Alive(Some(77));
    assert_eq!(host_target_in(&env, id), None, "another master on the same socket");
    *env.master.borrow_mut() = Master::Alive(None);
    assert!(host_target_in(&env, id).is_some(), "an unreadable pid is no evidence");
    *env.sockets.borrow_mut() = false;
    assert_eq!(host_target_in(&env, id), None, "the socket file is gone or is no socket");
}

/// The app's own requests carry the key, and an open forward sits idle: the
/// owner is checked again before a request a minute or more after the last
/// accepted check, and another account on the port gets nothing.
#[test]
fn the_apps_own_requests_recheck_an_idle_forwards_owner_and_a_refusal_closes_it() {
    let (s, env) = (session(), Fake::new());
    let rec = record_on("rt-tunidle", KEY, Some(2001));
    let sock = Some(unbound(Path::new("rt").join("rt-tunidle.sock")));
    assert_eq!(checked_target_in(&s, &env, &rec, Instant::now()), None, "no forward");
    assert!(env.ssh_calls().is_empty(), "nothing is asked of the machine without one");
    open_in(&s, &env, &rec, "runtime:rt-tunidle", Some(&live())).unwrap();
    let opened = Instant::now();
    // Inside the window the open's own check stands.
    env.calls.borrow_mut().clear();
    assert_eq!(checked_target_in(&s, &env, &rec, opened + Duration::from_secs(30)), sock);
    assert_eq!(env.ssh_calls(), ["master"]);
    // Past it: checked again, for the forward's port and the record's uid.
    env.calls.borrow_mut().clear();
    let later = opened + OWNER_CHECK_EVERY + Duration::from_secs(1);
    assert_eq!(checked_target_in(&s, &env, &rec, later), sock);
    assert_eq!(env.ssh_calls(), ["master", "check bob@lab.example:22 8000 Some(2001)"]);
    env.calls.borrow_mut().clear();
    assert_eq!(checked_target_in(&s, &env, &rec, later + Duration::from_secs(30)), sock);
    assert_eq!(env.ssh_calls(), ["master"], "that pass starts a new window");
    // The server stopped and another account took its port.
    *env.owner.borrow_mut() = Err(OwnerRefusal::Refused { uid: 1666, account: Some("mallory".into()) });
    env.calls.borrow_mut().clear();
    assert_eq!(checked_target_in(&s, &env, &rec, later + Duration::from_secs(3600)), None, "nothing is dialled");
    assert_eq!(env.ssh_calls(), ["master", "check bob@lab.example:22 8000 Some(2001)", "close rt-tunidle"]);
    assert!(env.rows.borrow().is_empty(), "no forward stays open");
    assert_eq!(status_in(&s, &env, &rec.id), HostState::ListenerRefused);
    assert_eq!(note_for(&rec.id, HostState::ListenerRefused), Some(HostRefusalNote { uid: 1666, account: Some("mallory".into()) }));
}

#[test]
fn an_idle_forward_closes_when_its_owner_is_unreadable_gone_or_at_the_other_literal() {
    for (n, (answer, state)) in [
        (Err(OwnerRefusal::Unknown), HostState::OwnerUnknown),
        (Err(OwnerRefusal::Nobody), HostState::NotAnswering),
        (Ok(V6), HostState::TunnelDown),
    ]
    .into_iter()
    .enumerate()
    {
        let (s, env) = (session(), Fake::new());
        let rec = record(&format!("rt-tunidle{n}"));
        open_in(&s, &env, &rec, "proj:tab-1", Some(&live())).unwrap();
        *env.owner.borrow_mut() = answer;
        let later = Instant::now() + OWNER_CHECK_EVERY + Duration::from_secs(1);
        assert_eq!(checked_target_in(&s, &env, &rec, later), None, "{state:?}");
        assert!(env.rows.borrow().is_empty(), "{state:?}: the forward is closed");
        assert_eq!(status_in(&s, &env, &rec.id), state);
        // The same forward back without an open: the old pass does not stand.
        env.plant_row(&rec.id, Some(41));
        env.calls.borrow_mut().clear();
        assert_eq!(checked_target_in(&s, &env, &rec, later), None);
        assert!(env.ssh_calls().iter().any(|c| c.starts_with("check ")), "{state:?}: {:?}", env.calls());
    }
}

/// A forward that is not to the record's own machine is never dialled for
/// it, and a runtime on this computer has none.
#[test]
fn a_checked_target_is_the_records_own_forward_only() {
    let (s, env) = (session(), Fake::new());
    let elsewhere = record_on("rt-tunmine", OTHER_KEY, None);
    env.plant_row(&elsewhere.id, Some(41));
    assert_eq!(checked_target_in(&s, &env, &elsewhere, Instant::now()), None);
    assert_eq!(env.ssh_calls(), ["master"], "and no check runs for it");
    let off = Fake { supported: false, ..Fake::new() };
    assert_eq!(checked_target_in(&s, &off, &record("rt-tunmine"), Instant::now()), None);
    assert!(off.calls().is_empty());
}

#[test]
fn status_reads_the_row_the_master_and_the_last_listing() {
    let (s, env) = (session(), Fake::new());
    let id = "rt-tunstatus";
    assert_eq!(status_in(&s, &env, id), HostState::TunnelDown, "nothing known");
    env.plant_row(id, Some(41));
    assert_eq!(status_in(&s, &env, id), HostState::Ok);
    note_listing_in(&s, id, &Err(format!("{}: 401", crate::services::local_runtime::NEEDS_KEY)));
    assert_eq!(status_in(&s, &env, id), HostState::NeedsKey);
    note_listing_in(&s, id, &Err(format!("{}: no forward", crate::services::local_runtime::TUNNEL_DOWN)));
    assert_eq!(status_in(&s, &env, id), HostState::NeedsKey, "a request that never left changes nothing");
    note_listing_in(&s, id, &Err("local_runtime_bad_response: x".into()));
    assert_eq!(status_in(&s, &env, id), HostState::NotAnswering);
    note_listing_in(&s, id, &Ok(()));
    assert_eq!(status_in(&s, &env, id), HostState::Ok);
    *env.master.borrow_mut() = Master::Dead;
    assert_eq!(status_in(&s, &env, id), HostState::HostDisconnected);
    *env.master.borrow_mut() = Master::Alive(Some(99));
    assert_eq!(status_in(&s, &env, id), HostState::TunnelDown, "a replaced master holds no forward");
    *env.master.borrow_mut() = Master::Alive(Some(41));
    *env.sockets.borrow_mut() = false;
    assert_eq!(status_in(&s, &env, id), HostState::TunnelDown, "no socket, no row");
    let spawned: Vec<String> = env.ssh_calls().into_iter().filter(|c| c != "master").collect();
    assert!(spawned.is_empty(), "status spawns nothing beyond -O check: {spawned:?}");
}

// ── wanted and reopen (U14) ─────────────────────────────────────────────────

#[test]
fn nothing_is_wanted_at_launch() {
    let s = session();
    assert!(nothing_wanted_in(&s));
    assert!(wanted_on_in(&s, KEY).is_empty());
    let env = Fake::new();
    assert!(reopen_for_target_in(&s, &env, &live(), KEY, &|id| Some(record(id))).is_empty());
    assert!(env.calls().is_empty(), "a reopen with nothing wanted runs nothing");
    // The app's own session starts empty, and no launch code opens a tunnel.
    let source = include_str!("../tunnel.rs");
    assert!(source.contains("static SESSION: Mutex<Session> = Mutex::new(Session::new());"));
    for (file, launch) in [
        ("lib.rs", include_str!("../../../lib.rs")),
        ("core_state.rs", include_str!("../../../core_state.rs")),
        ("desktop/startup.rs", include_str!("../../../desktop/startup.rs")),
        ("desktop/run_events.rs", include_str!("../../../desktop/run_events.rs")),
        ("desktop/window.rs", include_str!("../../../desktop/window.rs")),
        ("desktop/webview_crash.rs", include_str!("../../../desktop/webview_crash.rs")),
        ("desktop/macos_menu.rs", include_str!("../../../desktop/macos_menu.rs")),
    ] {
        for call in ["tunnel::open", "tunnel::reopen", "tunnel::open_accepted"] {
            assert!(!launch.contains(call), "{file} must not call {call}");
        }
    }
}

#[test]
fn a_reopen_checks_the_owner_first_then_reopens_every_owner() {
    let (s, env) = (session(), Fake::new());
    let rec = record("rt-tunreopen");
    open_in(&s, &env, &rec, "runtime:rt-tunreopen", Some(&live())).unwrap();
    open_in(&s, &env, &rec, "proj:tab-1", Some(&live())).unwrap();
    // The master died and took the row with it.
    env.rows.borrow_mut().clear();
    env.calls.borrow_mut().clear();
    let out = reopen_for_target_in(&s, &env, &live(), KEY, &|id| Some(record(id)));
    assert_eq!(out, [("rt-tunreopen".to_string(), HostState::Ok)]);
    let calls = env.ssh_calls();
    assert_eq!(
        calls,
        [
            "check bob@lab.example:22 8000 None",
            "open rt-tunreopen proj:tab-1 127.0.0.1 8000 bob@lab.example:22",
            "open rt-tunreopen runtime:rt-tunreopen 127.0.0.1 8000 bob@lab.example:22",
        ]
    );
    // Up on this master already: left alone.
    env.calls.borrow_mut().clear();
    assert_eq!(reopen_for_target_in(&s, &env, &live(), KEY, &|id| Some(record(id))), []);
    assert_eq!(env.ssh_calls(), ["master"]);
}

#[test]
fn a_reopen_skips_a_runtime_without_owners_another_machine_and_a_refused_owner() {
    let (s, env) = (session(), Fake::new());
    let tab_only = record("rt-tuntabonly");
    open_in(&s, &env, &tab_only, "proj:tab-9", Some(&live())).unwrap();
    owner_gone_in(&s, "proj:tab-9");
    assert!(nothing_wanted_in(&s), "the last owner's end clears the entry");

    let elsewhere = record_on("rt-tunelse", OTHER_KEY, None);
    open_in(&s, &env, &elsewhere, "runtime:rt-tunelse", Some(&live_for("carol", "other.example"))).unwrap();
    let refused = record("rt-tunrefre");
    open_in(&s, &env, &refused, "runtime:rt-tunrefre", Some(&live())).unwrap();
    env.rows.borrow_mut().clear();
    env.calls.borrow_mut().clear();
    *env.owner.borrow_mut() = Err(OwnerRefusal::Refused { uid: 1666, account: None });
    let out = reopen_for_target_in(&s, &env, &live(), KEY, &|id| Some(record_on(id, if id == "rt-tunelse" { OTHER_KEY } else { KEY }, None)));
    assert_eq!(out, [("rt-tunrefre".to_string(), HostState::ListenerRefused)]);
    assert!(!env.ssh_calls().iter().any(|c| c.starts_with("open ")), "{:?}", env.calls());
    assert_eq!(wanted_on_in(&s, OTHER_KEY).len(), 1, "another machine's runtime is untouched");
    assert_eq!(wanted_on_in(&s, KEY).len(), 1, "a refused one stays wanted for the next connect");
    // A live target that is not the asked machine's reopens nothing.
    env.calls.borrow_mut().clear();
    assert!(reopen_for_target_in(&s, &env, &live_for("carol", "other.example"), KEY, &|id| Some(record(id))).is_empty());
    assert!(env.calls().is_empty());
}

#[test]
fn a_runtime_no_longer_saved_is_forgotten_and_a_connect_clears_disconnected() {
    let (s, env) = (session(), Fake::new());
    let rec = record("rt-tungone");
    open_in(&s, &env, &rec, "runtime:rt-tungone", Some(&live())).unwrap();
    let down = record("rt-tundown");
    assert_eq!(open_in(&s, &env, &down, "runtime:rt-tundown", None), Ok(HostState::HostDisconnected));
    env.rows.borrow_mut().clear();
    env.calls.borrow_mut().clear();
    assert!(reopen_for_target_in(&s, &env, &live(), KEY, &|_| None).is_empty());
    assert!(nothing_wanted_in(&s));
    assert!(env.ssh_calls().is_empty());
    assert_eq!(status_in(&s, &env, &down.id), HostState::TunnelDown, "connected now: no longer disconnected");
}

#[test]
fn close_cancels_the_forward_and_forgets_the_runtime() {
    let (s, env) = (session(), Fake::new());
    let rec = record("rt-tunclose");
    open_in(&s, &env, &rec, "proj:tab-2", Some(&live())).unwrap();
    assert!(close_in(&s, &env, &rec.id));
    assert!(nothing_wanted_in(&s));
    assert_eq!(status_in(&s, &env, &rec.id), HostState::TunnelDown);
    assert!(!close_in(&s, &env, &rec.id), "nothing left to close");
}

#[test]
fn only_a_user_started_window_spawn_on_a_saved_runtime_opens() {
    assert!(spawn_opens(true, true, Some("rt-abcd1234")));
    assert!(!spawn_opens(false, true, Some("rt-abcd1234")), "a restored tab opens nothing");
    assert!(!spawn_opens(true, false, Some("rt-abcd1234")), "the phone's sidecar has no pool");
    assert!(!spawn_opens(true, true, None));
    assert!(!spawn_opens(true, true, Some("root")));
}

#[cfg(unix)]
#[test]
fn a_bound_socket_is_told_from_a_file_a_link_and_another_socket() {
    use std::os::unix::net::UnixListener;
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("s.sock");
    let _listener = UnixListener::bind(&socket).unwrap();
    let bound = BoundSocket::record(&socket);
    assert!(bound.intact() && !bound.replaced());
    let plain = dir.path().join("plain");
    std::fs::write(&plain, b"x").unwrap();
    assert!(!BoundSocket::record(&plain).intact());
    assert!(!BoundSocket::record(&dir.path().join("missing")).intact());
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(&socket, &link).unwrap();
    assert!(!BoundSocket::record(&link).intact(), "a link to a socket is not the socket");
    // Moved away, a link to it in its place: the same inode behind a link.
    let moved = dir.path().join("moved.sock");
    std::fs::rename(&socket, &moved).unwrap();
    std::os::unix::fs::symlink(&moved, &socket).unwrap();
    assert!(bound.replaced(), "a link");
    std::fs::remove_file(&socket).unwrap();
    std::fs::write(&socket, b"x").unwrap();
    assert!(bound.replaced(), "a plain file");
    let rogue = dir.path().join("rogue.sock");
    let _rogue = UnixListener::bind(&rogue).unwrap();
    std::fs::rename(&rogue, &socket).unwrap();
    assert!(bound.replaced(), "another socket");
    std::fs::rename(&moved, &socket).unwrap();
    assert!(bound.intact(), "the bound one again");
}

/// The live row every dial takes: a swapped socket is no row, and its forward
/// is closed so that it can be set up again.
#[cfg(unix)]
#[test]
fn a_swapped_socket_is_no_live_row_and_closes_the_forward() {
    use std::os::unix::net::UnixListener;
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("s.sock");
    let _listener = UnixListener::bind(&socket).unwrap();
    let env = Fake::new();
    let id = "rt-tunswap";
    let planted = RuntimeRow { socket: BoundSocket::record(&socket), ..row(id, Some(41)) };
    env.rows.borrow_mut().insert(id.to_string(), planted.clone());
    assert_eq!(live_row(&env, id), Some(planted));
    let rogue = dir.path().join("rogue.sock");
    let _rogue = UnixListener::bind(&rogue).unwrap();
    std::fs::rename(&rogue, &socket).unwrap();
    env.calls.borrow_mut().clear();
    assert_eq!(live_row(&env, id), None);
    assert_eq!(env.ssh_calls(), ["close rt-tunswap"]);
    assert!(env.rows.borrow().is_empty());
}

// ── The last listing ────────────────────────────────────────────────────────

fn model(id: &str, window: Option<u64>) -> RuntimeModel {
    RuntimeModel { id: id.into(), size: None, context_length: window }
}

#[test]
fn the_last_listing_round_trips_and_keeps_known_routes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(LISTINGS_FILE);
    let id = "rt-listing1";
    assert_eq!(last_listing_at(&path, id), None);
    let routes = ListedRoutes { chat: Some(true), responses: Some(false), messages: None };
    remember_listing_at(&path, id, &[model("qwen3-coder", Some(32768)), model("llama-3", None)], Some(routes.clone()), 100).unwrap();
    let got = last_listing_at(&path, id).unwrap();
    assert_eq!(got.models, [ListedModel { id: "qwen3-coder".into(), context_length: Some(32768) }, ListedModel { id: "llama-3".into(), context_length: None }]);
    assert_eq!((got.routes.as_ref(), got.at), (Some(&routes), 100));
    // A listing without a route probe keeps the routes known before.
    remember_listing_at(&path, id, &[model("qwen3-coder", None)], None, 200).unwrap();
    let got = last_listing_at(&path, id).unwrap();
    assert_eq!((got.models.len(), got.routes.clone(), got.at), (1, Some(routes), 200));
    let wire = serde_json::to_value(&got).unwrap();
    assert_eq!(wire["models"][0], serde_json::json!({ "id": "qwen3-coder" }));
    assert_eq!(wire["routes"], serde_json::json!({ "chat": true, "responses": false }));
    // It goes with the record.
    forget_listing_at(&path, id).unwrap();
    assert_eq!(last_listing_at(&path, id), None);
    let missing = dir.path().join("none.json");
    forget_listing_at(&missing, id).unwrap();
    assert!(!missing.exists(), "forgetting writes no file");
}

#[test]
fn the_last_listing_is_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(LISTINGS_FILE);
    let mut many: Vec<RuntimeModel> = (0..300).map(|i| model(&format!("m{i}"), None)).collect();
    many.insert(0, model(&"x".repeat(500), None));
    many.insert(1, model("/abs/path/model", None));
    many.insert(2, model("m0", None));
    remember_listing_at(&path, "rt-listbig", &many, None, 1).unwrap();
    let got = last_listing_at(&path, "rt-listbig").unwrap();
    assert_eq!(got.models.len(), MAX_KEPT_MODELS);
    assert_eq!(got.models[0].id, "m0", "a bad or repeated id is dropped");
    assert!(got.models.iter().all(|m| m.id.len() <= crate::services::local_runtime::MAX_MODEL_ID_BYTES));
    assert!(remember_listing_at(&path, "not-a-runtime", &many, None, 1).is_err());
    // At most MAX_LISTINGS runtimes, the oldest going first.
    for i in 0..(MAX_LISTINGS + 3) {
        remember_listing_at(&path, &format!("rt-list{i:04}"), &[model("a", None)], None, 10 + i as u64).unwrap();
    }
    let map: Listings = crate::storage::read_json(&path).unwrap();
    assert_eq!(map.len(), MAX_LISTINGS);
    assert!(!map.contains_key("rt-listbig") && !map.contains_key("rt-list0000"));
    assert!(map.contains_key(&format!("rt-list{:04}", MAX_LISTINGS + 2)));
    // A planted oversized entry is cut on read.
    let mut planted = map.clone();
    planted.insert("rt-listplant".into(), LastListing { models: many.iter().map(|m| ListedModel { id: m.id.clone(), context_length: None }).collect(), routes: None, at: 5 });
    crate::storage::write_json_atomic(&path, &planted).unwrap();
    assert_eq!(last_listing_at(&path, "rt-listplant").unwrap().models.len(), MAX_KEPT_MODELS);
}
