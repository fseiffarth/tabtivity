use super::*;
use crate::services::cockpit_mcp;
use crate::services::cockpit_meta::{self as meta, Meta};
use crate::services::root_mcp::{revoke_tab, session_alive, test_session_tabs};
use std::cell::RefCell;
use std::sync::atomic::{AtomicUsize, Ordering};

/// The store and the budgets are process-wide, and some tests move the clock
/// a day or an hour on, which prunes every other test's messages and budget
/// windows: these tests run one at a time.
fn serial() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: Mutex<()> = Mutex::new(());
    SERIAL.lock_ok()
}

/// A seat in `state`'s scope `scope` for saved tab `tab`.
fn seat(state: &Path, scope: &str, tab: &str, class: Class) -> Binding {
    Binding {
        seat: cockpit_mcp::Binding { state: state.into(), scope: scope.into(), id: tab.into(), spawn: "spawn".into() },
        class,
        handle: handle_of(state, scope, tab).expect("a handle key"),
        cli: "claude".into(),
        launch: Launch::default(),
        helper_of: None,
    }
}

/// A granted tab: its seat, enrolled under a live session on PTY `pty`.
struct Tab {
    binding: Binding,
    session: Session,
    pty: String,
}

fn grant(state: &Path, scope: &str, tab: &str, class: Class) -> Tab {
    let binding = seat(state, scope, tab, class);
    // Unique per state dir: tests run in parallel against the one token store.
    let pty = format!("{scope}:{tab}-{}", binding.handle);
    let (_, session) = test_session_tabs(&pty, binding.clone());
    Tab { binding, session, pty }
}

/// A value the changed-files probe (it runs on a thread of its own) shares with
/// the test: `borrow_mut`/`borrow` as a `RefCell` has them.
#[derive(Clone, Default)]
struct Shared<T>(Arc<Mutex<T>>);

impl<T> Shared<T> {
    fn borrow_mut(&self) -> std::sync::MutexGuard<'_, T> { self.0.lock_ok() }
    fn borrow(&self) -> std::sync::MutexGuard<'_, T> { self.0.lock_ok() }
}

/// How many probes ran.
#[derive(Clone, Default)]
struct Counter(Arc<AtomicUsize>);

impl Counter {
    fn get(&self) -> usize { self.0.load(Ordering::SeqCst) }
}

/// Holds the probes of the tabs it is set for until it is opened.
#[derive(Default)]
struct Gate {
    open: std::sync::atomic::AtomicBool,
}

impl Gate {
    fn open(&self) { self.open.store(true, Ordering::SeqCst); }
    fn wait(&self) {
        let until = Instant::now() + Duration::from_secs(20);
        while !self.open.load(Ordering::SeqCst) && Instant::now() < until { std::thread::sleep(Duration::from_millis(5)); }
    }
}

struct World2 {
    enabled: bool,
    registry: Registry,
    now: Now,
    marks: RefCell<Vec<String>>,
    unmarks: RefCell<Vec<String>>,
    /// Turn states by launch uid, and activity lines by saved tab id.
    states: RefCell<std::collections::HashMap<String, &'static str>>,
    activities: RefCell<std::collections::HashMap<String, String>>,
    /// The changed files the probe reports, by saved tab id (absent: no reading).
    changed_files: Shared<std::collections::HashMap<String, Vec<String>>>,
    probes: Counter,
    /// While shut, a probe of the tabs in `held` does not return.
    gate: Arc<Gate>,
    held: Shared<Vec<String>>,
    files_budget: Duration,
    /// The registry CLIs `installed` reports (helpers may only name these).
    installed: Vec<&'static str>,
}

impl World2 {
    fn new() -> Self { World2 { enabled: true, registry: Registry::Open, now: Now::real(), marks: RefCell::default(), unmarks: RefCell::default(), states: RefCell::default(), activities: RefCell::default(), changed_files: Shared::default(), probes: Counter::default(), gate: Arc::new(Gate::default()), held: Shared::default(), files_budget: files::CALL_BUDGET, installed: vec!["claude", "codex"] } }

    fn reply(&self, tab: &Tab, message: &Value) -> Value {
        let registry = |_: &Path, _: &str| self.registry;
        let label = |b: &Binding| if b.class == Class::Cloud { "Cloud tab".to_string() } else { "Local tab".to_string() };
        let mark = |pty: &str| self.marks.borrow_mut().push(pty.to_string());
        let unmark = |pty: &str| self.unmarks.borrow_mut().push(pty.to_string());
        let turn_state = |uid: &str| self.states.borrow().get(uid).copied();
        let activity = |b: &Binding| self.activities.borrow().get(&b.seat.id).cloned();
        let (probes, files, gate, held) = (self.probes.clone(), self.changed_files.clone(), self.gate.clone(), self.held.clone());
        let changed = Arc::new(move |b: &Binding| {
            probes.0.fetch_add(1, Ordering::SeqCst);
            if held.borrow().contains(&b.seat.id) { gate.wait(); }
            files.borrow().get(&b.seat.id).cloned()
        });
        let installed = |cli: &str| self.installed.contains(&cli);
        let discovered = |_: &str| Vec::new();
        let ctx = Context {
            installed: &installed, discovered: &discovered,
            enabled: self.enabled, registry: &registry, label: &label, alive: &session_alive, mark: &mark, unmark: &unmark,
            turn_state: &turn_state, activity: &activity, changed, files_budget: self.files_budget, now: self.now,
        };
        handle_with(&tab.session, message, &ctx).expect("a reply")
    }

    /// This world, `d` later.
    fn now_plus(&self, d: Duration) -> World2 { World2 { now: self.now.plus(d), ..World2::new() } }

    fn call(&self, tab: &Tab, tool: &str, args: Value) -> Value {
        let msg = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":tool,"arguments":args}});
        self.reply(tab, &msg)["result"]["structuredContent"].clone()
    }

    fn send(&self, from: &Tab, to: &Tab, text: &str) -> Value {
        self.call(from, TOOL_SEND, json!({"to": to.binding.handle, "text": text}))
    }

    /// The idle wake's claims for scope `p` of `state` now.
    fn wakes(&self, state: &Path) -> Vec<String> {
        wake_claims_in(state, "p", self.now, &session_alive)
    }

    /// Read the inbox and ack everything in it.
    fn read_all(&self, tab: &Tab) {
        let ids: Vec<Value> =
            self.call(tab, TOOL_INBOX, json!({}))["messages"].as_array().unwrap().iter().map(|m| m["id"].clone()).collect();
        self.call(tab, TOOL_INBOX, json!({"ack": ids}));
    }
}

#[test]
fn may_exchange_is_same_state_scope_and_class() {
    let _serial = serial();
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let base = seat(a.path(), "p", "t1", Class::Cloud);
    for (other, expected) in [
        (seat(a.path(), "p", "t2", Class::Cloud), true),
        (seat(a.path(), "p", "t2", Class::Local), false),
        (seat(a.path(), "p", "t2", Class::Locked("p".into())), false),
        (seat(a.path(), "q", "t2", Class::Cloud), false),
        (seat(b.path(), "p", "t2", Class::Cloud), false),
    ] {
        assert_eq!(may_exchange(&base, &other), expected, "{other:?}");
        assert_eq!(may_exchange(&other, &base), expected, "symmetric: {other:?}");
    }
    let locked = seat(a.path(), "p", "t1", Class::Locked("p".into()));
    assert!(may_exchange(&locked, &seat(a.path(), "p", "t3", Class::Locked("p".into()))));
    assert!(!may_exchange(&locked, &seat(a.path(), "p", "t3", Class::Locked("q".into()))));
}

#[test]
fn handles_are_stable_keyed_and_shaped() {
    let _serial = serial();
    let state = Path::new("state");
    let h = handle_of(state, "p", "tab").unwrap();
    assert!(valid_handle(&h), "{h}");
    assert_eq!(h, handle_of(state, "p", "tab").unwrap(), "stable for the process");
    assert_ne!(h, handle_of(state, "p", "tab2").unwrap());
    assert_ne!(h, handle_of(state, "q", "tab").unwrap());
    assert_ne!(h, handle_of(Path::new("other"), "p", "tab").unwrap());
    // The separators keep `p` + `0tab` apart from `p0` + `tab`.
    assert_ne!(handle_with_key(&[1; 32], state, "p", "xtab"), handle_with_key(&[1; 32], state, "px", "tab"));
    assert_ne!(handle_with_key(&[1; 32], state, "p", "tab"), handle_with_key(&[2; 32], state, "p", "tab"), "keyed");
}

#[test]
fn send_inbox_and_ack() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let (a, b) = (grant(state.path(), "p", "a", Class::Cloud), grant(state.path(), "p", "b", Class::Cloud));
    let w = World2::new();
    let listed = w.call(&a, TOOL_LIST, json!({}));
    assert_eq!(listed["status"], "ok");
    assert_eq!(listed["self"]["handle"], a.binding.handle.as_str());
    assert_eq!(listed["tabs"], json!([{"handle": b.binding.handle, "label": "Cloud tab", "cli": "claude", "claims": []}]));
    assert_eq!(listed["rounds"], json!({"used": 0, "max": MAX_ROUNDS}));

    let sent = w.send(&a, &b, "ping\nwith a second line\tand a tab");
    assert_eq!(sent["status"], "queued");
    let id = sent["id"].as_str().unwrap().to_string();
    assert!(valid_message_id(&id));
    assert_eq!(*w.marks.borrow(), vec![b.pty.clone()], "the recipient's hook marker, by its PTY");
    let reply = w.call(&b, TOOL_SEND, json!({"to": a.binding.handle, "text": "pong", "replyTo": id}));
    assert_eq!(reply["status"], "queued");

    // Reading does not consume: twice without ack, the same.
    let first = w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(first, w.call(&b, TOOL_INBOX, Value::Null));
    assert_eq!(first["unread"], 1);
    assert_eq!(first["notice"], FROM_PEERS);
    let row = &first["messages"][0];
    assert_eq!(row["id"], id.as_str());
    assert_eq!(row["from"], json!({"kind": "tab", "handle": a.binding.handle, "label": "Cloud tab"}));
    assert_eq!(row["text"], "ping\nwith a second line\tand a tab");
    assert!(row.get("replyTo").is_none());
    let back = w.call(&a, TOOL_INBOX, json!({}));
    assert_eq!(back["messages"][0]["replyTo"], id.as_str());

    // Ack drops it from the inbox; the window still lists it, read.
    let after = w.call(&b, TOOL_INBOX, json!({"ack": [id]}));
    assert_eq!(after["unread"], 0);
    assert_eq!(after["messages"], json!([]));
    let traffic = traffic_of(state.path(), "p", Some("b"));
    assert_eq!(traffic.len(), 2);
    assert!(traffic.iter().any(|m| m.id == id && m.read && m.from_tab == "a" && m.to_tab == "b"));
    // Someone else's id in ack is ignored: a's message to b stays b's to ack.
    let a_unread = w.call(&a, TOOL_INBOX, json!({}))["messages"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(w.call(&b, TOOL_INBOX, json!({"ack": [a_unread]}))["unread"], 0);
    assert_eq!(w.call(&a, TOOL_INBOX, json!({}))["unread"], 1);
    assert_eq!(unread_count_in(state.path(), "p", "a"), 1);
}

fn traffic_of(state: &Path, scope: &str, tab: Option<&str>) -> Vec<MessageView> {
    traffic_in(state, scope, tab).expect("a readable mailbox")
}

fn unread_count_in(state: &Path, scope: &str, tab: &str) -> usize {
    traffic_of(state, scope, Some(tab)).iter().filter(|m| m.to_tab == tab && !m.read).count()
}

#[test]
fn unknown_other_project_and_other_class_handles_answer_the_same_not_found() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let other_project = grant(state.path(), "q", "b", Class::Cloud);
    let other_class = grant(state.path(), "p", "c", Class::Local);
    let other_state_dir = tempfile::tempdir().unwrap();
    let other_state = grant(other_state_dir.path(), "p", "d", Class::Cloud);
    let w = World2::new();
    let unknown = w.call(&a, TOOL_SEND, json!({"to": "t_0123456789abcdef", "text": "hi"}));
    assert_eq!(unknown["category"], NOT_FOUND);
    for target in [&other_project, &other_class, &other_state] {
        assert_eq!(w.send(&a, target, "hi").to_string(), unknown.to_string(), "byte for byte");
    }
    assert_eq!(w.call(&a, TOOL_LIST, json!({}))["tabs"], json!([]));
    assert!(w.marks.borrow().is_empty());
    assert_eq!(w.call(&other_class, TOOL_INBOX, json!({}))["unread"], 0);
}

#[test]
fn self_and_malformed_sends_are_refused() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    assert_eq!(w.send(&a, &a, "me")["category"], SELF);
    for args in [
        json!({}),
        json!({"to": b.binding.handle}),
        json!({"text": "x"}),
        json!({"to": b.binding.handle, "text": "x", "scope": "p"}),
        json!({"to": b.binding.handle, "text": "x", "tabId": "b"}),
        json!({"to": "b", "text": "x"}),
        json!({"to": b.binding.handle.to_uppercase(), "text": "x"}),
        json!({"to": b.binding.handle, "text": "x", "replyTo": "nope"}),
        json!({"to": b.binding.handle, "text": 5}),
    ] {
        assert_eq!(w.call(&a, TOOL_SEND, args.clone())["category"], INVALID, "{args}");
    }
    assert_eq!(w.call(&a, TOOL_LIST, json!({"all": true}))["category"], INVALID);
    for args in [json!({"ack": "m_0123456789abcdef"}), json!({"ack": ["x"]}), json!({"other": 1}),
        json!({"ack": vec!["m_0123456789abcdef"; MAX_ACK + 1]})] {
        assert_eq!(w.call(&a, TOOL_INBOX, args.clone())["category"], INVALID, "{args}");
    }
    assert!(w.marks.borrow().is_empty());
}

#[test]
fn text_is_bounded_in_characters_and_refuses_invisible_characters() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let wide = "日".repeat(MAX_TEXT_CHARS);
    assert!(wide.len() > MAX_TEXT_CHARS * 2);
    assert_eq!(w.send(&a, &b, &wide)["status"], "queued", "4000 characters, 12000 bytes");
    assert_eq!(w.send(&a, &b, &format!("{wide}日"))["category"], TOO_LARGE);
    assert_eq!(w.send(&a, &b, "Ünïcödé — ok")["status"], "queued");
    for bad in ["", "  \n\t ", "a\u{202e}b", "a\u{200b}b", "\u{1b}[31mred", "a\rb", "a\u{0}b", "a\u{2066}b", "a\u{feff}b"] {
        assert_eq!(w.send(&a, &b, bad)["category"], INVALID, "{bad:?}");
    }
}

#[test]
fn a_full_inbox_refuses() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for i in 0..MAX_UNREAD_PER_TAB {
        assert_eq!(w.send(&a, &b, &format!("m{i}"))["status"], "queued");
    }
    assert_eq!(w.send(&a, &b, "one more")["category"], INBOX_FULL);
    let page = w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(page["unread"], MAX_UNREAD_PER_TAB);
    assert_eq!(page["messages"].as_array().unwrap().len(), INBOX_PAGE);
    assert_eq!(page["messages"][0]["text"], "m0", "oldest first");
    let ack: Vec<Value> = page["messages"].as_array().unwrap().iter().map(|m| m["id"].clone()).collect();
    assert_eq!(w.call(&b, TOOL_INBOX, json!({"ack": ack}))["messages"][0]["text"], "m10");
    assert_eq!(w.send(&a, &b, "room again")["status"], "queued");
}

#[test]
fn budgets_answer_retry_after_and_survive_a_regrant() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for i in 0..SENDS_PER_HOUR {
        // Spread over the inbox cap: b acks as it goes.
        assert_eq!(w.send(&a, &b, &format!("m{i}"))["status"], "queued", "{i}");
        if i % 10 == 9 {
            let ids: Vec<Value> = w.call(&b, TOOL_INBOX, json!({}))["messages"].as_array().unwrap().iter().map(|m| m["id"].clone()).collect();
            w.call(&b, TOOL_INBOX, json!({"ack": ids}));
        }
    }
    let over = w.send(&a, &b, "over");
    assert_eq!(over["category"], BUDGET);
    assert!(over["retryAfterSecs"].as_u64().is_some_and(|s| s > 0 && s <= 3600), "{over}");
    // A malformed call is refused before the budget, and takes nothing.
    assert_eq!(w.call(&a, TOOL_SEND, json!({"to": 1}))["category"], INVALID);
    // A respawn of the same saved tab keeps the spent budget.
    let again = grant(state.path(), "p", "a", Class::Cloud);
    assert_eq!(again.binding.handle, a.binding.handle);
    assert_eq!(w.send(&again, &b, "still over")["category"], BUDGET);
    // An hour on, it is admitted again.
    let later = World2 { now: w.now.plus(HOUR), ..World2::new() };
    assert_eq!(later.send(&again, &b, "later")["status"], "queued");
}

#[test]
fn reads_have_their_own_budget() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let w = World2::new();
    for i in 0..READS_PER_HOUR {
        let tool = if i % 2 == 0 { TOOL_LIST } else { TOOL_INBOX };
        assert_eq!(w.call(&a, tool, json!({}))["status"], "ok", "{i}");
    }
    assert_eq!(w.call(&a, TOOL_INBOX, json!({}))["category"], BUDGET);
    assert_eq!(w.call(&a, TOOL_LIST, json!({}))["category"], BUDGET);
}

#[test]
fn read_messages_expire_after_a_day_and_unread_ones_after_a_week() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let read = w.send(&a, &b, "read, then gone")["id"].as_str().unwrap().to_string();
    w.send(&a, &b, "unread, stays a week");
    w.call(&b, TOOL_INBOX, json!({"ack": [read]}));
    let second = Duration::from_secs(1);
    let almost = World2 { now: w.now.plus(LIFE - second), ..World2::new() };
    assert_eq!(almost.call(&b, TOOL_INBOX, json!({}))["unread"], 1);
    assert_eq!(traffic_of(state.path(), "p", None).len(), 2, "a day less a second: both kept");
    let later = World2 { now: w.now.plus(LIFE), ..World2::new() };
    assert_eq!(later.call(&b, TOOL_INBOX, json!({}))["unread"], 1, "the unread one is still there");
    assert_eq!(traffic_of(state.path(), "p", None).len(), 1, "the read one went after a day");
    let week = World2 { now: w.now.plus(UNREAD_LIFE - second), ..World2::new() };
    assert_eq!(week.call(&b, TOOL_INBOX, json!({}))["unread"], 1);
    let past = World2 { now: w.now.plus(UNREAD_LIFE), ..World2::new() };
    assert_eq!(past.call(&b, TOOL_INBOX, json!({}))["unread"], 0);
    assert!(traffic_of(state.path(), "p", None).is_empty());
    // The file lost them too, with the next write.
    past.send(&a, &b, "a new one");
    assert_eq!(persist::load(state.path(), "p").unwrap().messages.len(), 1);
}

#[test]
fn a_regrant_keeps_inbox_and_handle_and_a_closed_tab_is_not_listed() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "kept");
    // b's PTY exits: its token is revoked, it is no longer listed or reachable.
    revoke_tab(&b.pty);
    assert!(sweep_with(&session_alive, &|_| true, w.now));
    assert_eq!(w.call(&a, TOOL_LIST, json!({}))["tabs"], json!([]));
    assert_eq!(w.send(&a, &b, "to nobody")["category"], NOT_FOUND);
    // b respawns (same saved tab, new token): same handle, its unread waits.
    let b2 = grant(state.path(), "p", "b", Class::Cloud);
    assert_eq!(b2.binding.handle, b.binding.handle);
    assert_eq!(w.call(&b2, TOOL_INBOX, json!({}))["messages"][0]["text"], "kept");
    assert_eq!(w.call(&a, TOOL_LIST, json!({}))["tabs"][0]["handle"], b.binding.handle.as_str());
    // The old session is refused outright.
    let old = w.reply(&b, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":TOOL_INBOX,"arguments":{}}}));
    assert!(old.get("error").is_some(), "{old}");
}

#[test]
fn purge_scope_empties_the_mailbox() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p-purge", "a", Class::Cloud);
    let b = grant(state.path(), "p-purge", "b", Class::Cloud);
    let c = grant(state.path(), "p-kept", "c", Class::Cloud);
    let d = grant(state.path(), "p-kept", "d", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "one");
    w.send(&b, &a, "two");
    w.send(&c, &d, "elsewhere");
    assert_eq!(purge_scope("p-purge"), 2);
    assert_eq!(w.call(&b, TOOL_INBOX, json!({}))["unread"], 0);
    assert!(traffic_of(state.path(), "p-purge", None).is_empty());
    assert_eq!(traffic_of(state.path(), "p-kept", None).len(), 1);
    assert_eq!(purge_scope("p-purge"), 0);
}

#[test]
fn a_message_whose_class_no_longer_matches_is_not_returned() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "from a cloud tab");
    // b comes back as a local-model tab (same saved tab, other home).
    let b_local = grant(state.path(), "p", "b", Class::Local);
    assert_eq!(w.call(&b_local, TOOL_INBOX, json!({}))["unread"], 0);
    assert_eq!(w.call(&b_local, TOOL_LIST, json!({}))["tabs"], json!([]));
}

#[test]
fn local_models_only_is_rechecked_on_every_call() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let cloud = grant(state.path(), "p", "a", Class::Cloud);
    let local = grant(state.path(), "p", "b", Class::Local);
    let stamped = grant(state.path(), "p", "c", Class::Locked("p".into()));
    let stamped2 = grant(state.path(), "p", "d", Class::Locked("p".into()));
    let wrong_stamp = grant(state.path(), "p", "e", Class::Locked("q".into()));
    let locked = World2 { registry: Registry::Locked, ..World2::new() };
    for tab in [&cloud, &local, &wrong_stamp] {
        for tool in TOOLS {
            assert_eq!(locked.call(tab, tool, json!({}))["category"], UNAVAILABLE, "{tool}");
        }
    }
    assert_eq!(locked.send(&stamped, &stamped2, "local to local")["status"], "queued");
    assert_eq!(locked.call(&stamped2, TOOL_INBOX, json!({}))["unread"], 1);
    let unreadable = World2 { registry: Registry::Unreadable, ..World2::new() };
    for tab in [&cloud, &stamped] {
        assert_eq!(unreadable.call(tab, TOOL_LIST, json!({}))["category"], UNAVAILABLE);
    }
}

#[test]
fn the_registry_reads_a_malformed_setting_as_locked() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    assert_eq!(registry_at(state.path(), "p"), Registry::Unreadable, "no projects.json");
    let write = |v: Value| crate::storage::write_json(&state.path().join("projects.json"), &v).unwrap();
    write(json!([{"id": "p", "name": "P", "status": "active", "position": 0, "local_file": "", "agent_privacy": {"local_models_only": true}}]));
    assert_eq!(registry_at(state.path(), "p"), Registry::Locked);
    write(json!([{"id": "p", "name": "P", "status": "active", "position": 0, "local_file": "", "agent_privacy": "yes"}]));
    assert_eq!(registry_at(state.path(), "p"), Registry::Locked);
    write(json!([{"id": "p", "name": "P", "status": "active", "position": 0, "local_file": ""}]));
    assert_eq!(registry_at(state.path(), "p"), Registry::Open);
    std::fs::write(state.path().join("projects.json"), b"{not json").unwrap();
    assert_eq!(registry_at(state.path(), "p"), Registry::Unreadable);
}

#[test]
fn switched_off_the_handshake_still_answers_and_calls_say_off() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let off = World2 { enabled: false, ..World2::new() };
    let listed = off.reply(&a, &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
    let names: Vec<&str> = listed["result"]["tools"].as_array().unwrap().iter().filter_map(|t| t["name"].as_str()).collect();
    assert_eq!(names, TOOLS);
    let init = off.reply(&a, &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}));
    assert_eq!(init["result"]["serverInfo"]["name"], SERVER_NAME);
    for tool in TOOLS {
        assert_eq!(off.call(&a, tool, json!({}))["category"], OFF, "{tool}");
    }
    let unknown = off.reply(&a, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"print_request","arguments":{}}}));
    assert_eq!(unknown["result"]["isError"], true);
}

#[test]
fn other_callers_are_refused() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let w = World2::new();
    for caller in [Caller::Agent, Caller::Cockpit, Caller::Printer, Caller::Helper] {
        let (_, session) = crate::services::root_mcp::test_session(caller);
        let tab = Tab { binding: a.binding.clone(), session, pty: a.pty.clone() };
        let reply = w.reply(&tab, &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}));
        assert!(reply.get("error").is_some(), "{caller:?}");
    }
}

#[test]
fn no_reply_names_a_scope_tab_id_pty_or_path() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let scope = "project-secret-id";
    let a = grant(state.path(), scope, "tab-id-alpha", Class::Cloud);
    let b = grant(state.path(), scope, "tab-id-bravo", Class::Cloud);
    let w = World2::new();
    let mut replies = vec![
        w.call(&a, TOOL_LIST, json!({})),
        w.send(&a, &b, "hello"),
        w.send(&a, &a, "me"),
        w.call(&a, TOOL_SEND, json!({"to": "t_0123456789abcdef", "text": "x"})),
        w.call(&a, TOOL_SEND, json!({"to": 1})),
    ];
    let inbox = w.call(&b, TOOL_INBOX, json!({}));
    let id = inbox["messages"][0]["id"].clone();
    replies.push(inbox);
    replies.push(w.call(&b, TOOL_INBOX, json!({"ack": [id]})));
    replies.push(World2 { registry: Registry::Locked, ..World2::new() }.call(&a, TOOL_LIST, json!({})));
    replies.push(World2 { enabled: false, ..World2::new() }.call(&a, TOOL_LIST, json!({})));
    let state_text = state.path().to_string_lossy().to_string();
    for reply in replies {
        let text = reply.to_string();
        for secret in [scope, "tab-id-alpha", "tab-id-bravo", a.pty.as_str(), b.pty.as_str(), state_text.as_str(), a.session.id.as_str()] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
    }
}

#[test]
fn a_wake_is_claimed_once_per_unread_batch_and_budgeted() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    assert!(w.wakes(state.path()).is_empty(), "nothing unread");
    w.send(&a, &b, "one");
    w.send(&a, &b, "two");
    assert_eq!(w.wakes(state.path()), vec!["b".to_string()]);
    assert!(w.wakes(state.path()).is_empty(), "the batch is covered");
    let mut claims = 1;
    for i in 0..WAKES_PER_HOUR + 4 {
        w.read_all(&b);
        w.send(&a, &b, &format!("more {i}"));
        if w.wakes(state.path()) == vec!["b".to_string()] { claims += 1; }
    }
    assert_eq!(claims, WAKES_PER_HOUR);
}

/// A hook spends the marker where the host cannot see it, so a printed hint
/// must never be what keeps a tab from being woken: the wake claim reads the
/// messages, never the marker, and an inbox read clears the marker it left.
#[test]
fn a_spent_hint_never_blocks_a_wake_and_an_inbox_read_clears_the_marker() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "mid-turn note");
    assert_eq!(*w.marks.borrow(), vec![b.pty.clone()], "the send leaves the marker for the hook");
    // The hook has printed its hint and removed the marker (nothing here can see that).
    assert_eq!(w.wakes(state.path()), vec!["b".to_string()], "the wake is still claimed");
    // Reading the inbox clears the marker the host left.
    assert!(w.unmarks.borrow().is_empty());
    w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(*w.unmarks.borrow(), vec![b.pty.clone()]);
}

#[test]
fn the_notice_fits_the_hooks_and_a_prompt() {
    let _serial = serial();
    assert!(!NOTICE.contains('\'') && !NOTICE.contains('\n'));
    assert!(!NOTICE.starts_with(['/', '!', '#', '$', '@']));
    assert!(NOTICE.contains(TOOL_INBOX) && NOTICE.contains(SERVER_NAME));
    assert!(!INSTRUCTIONS.contains('\n'));
}

#[test]
fn the_server_text_names_every_tool_kind_and_rule() {
    let _serial = serial();
    for tool in TOOLS {
        assert!(INSTRUCTIONS.contains(tool), "{tool}");
    }
    for word in ["from.kind", "user", "host", "claim_conflict", "to=all", "end your turn", "six hops", "four hours", "restart"] {
        assert!(INSTRUCTIONS.contains(word), "{word}");
    }
    // The budgets it states are the ones the lane enforces.
    let budgets = [(SENDS_PER_HOUR, "thirty sends"), (BOARD_POSTS_PER_HOUR, "ten board posts"), (CLAIMS_PER_HOUR, "sixty claims"),
        (FILES_PER_HOUR, "thirty file reads"), (READS_PER_HOUR, "120 list or inbox calls")];
    assert_eq!(budgets.map(|(n, _)| n), [30, 10, 60, 30, 120]);
    for (_, words) in budgets { assert!(INSTRUCTIONS.contains(words), "{words}"); }
    assert_eq!(MAX_ROUNDS, 6);
    assert_eq!(persist::CLAIM_LIFE, Duration::from_secs(4 * 3600));
    assert!(crate::services::agent_hint::HOOK_HINT.contains("file claims"));
}

#[test]
fn clean_label_drops_invisible_and_bounds_length() {
    let _serial = serial();
    assert_eq!(clean_label("  a\u{202e}b\nc\td  "), "ab c d");
    assert_eq!(clean_label(&"x".repeat(500)).chars().count(), LABEL_MAX_CHARS);
}

#[test]
fn cli_names_are_plain_stems() {
    let _serial = serial();
    assert_eq!(cli_name("claude"), "claude");
    assert_eq!(cli_name(&Path::new("bin").join("codex").to_string_lossy()), "codex");
    assert_eq!(cli_name("weird name!"), "agent");
    assert_eq!(cli_name(""), "agent");
}

#[test]
fn wake_claims_cover_listed_tabs_only() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let c = grant(state.path(), "p", "c", Class::Cloud);
    let w = World2::new();
    assert!(w.wakes(state.path()).is_empty(), "nothing unread");
    w.send(&a, &b, "for b");
    w.send(&a, &c, "for c");
    // c closes: it is no longer listed, so it is not woken.
    revoke_tab(&c.pty);
    sweep_with(&session_alive, &|_| true, w.now);
    assert_eq!(w.wakes(state.path()), vec!["b".to_string()]);
    assert!(w.wakes(state.path()).is_empty(), "the batch is covered");
    assert!(wake_claims_in(state.path(), "q", w.now, &session_alive).is_empty(), "another scope");
}

/// `retryAfterSecs` is rounded up: a call made exactly that long after the
/// refusal is admitted, not refused once more for the leftover fraction.
#[test]
fn retry_after_is_rounded_up_so_the_call_then_is_admitted() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let w = World2::new();
    for i in 0..READS_PER_HOUR {
        assert_eq!(w.call(&a, TOOL_LIST, json!({}))["status"], "ok", "{i}");
    }
    let at = w.now.plus(Duration::from_millis(500));
    let over = World2 { now: at, ..World2::new() }.call(&a, TOOL_LIST, json!({}));
    assert_eq!(over["category"], BUDGET);
    let secs = over["retryAfterSecs"].as_u64().unwrap();
    let then = World2 { now: at.plus(Duration::from_secs(secs)), ..World2::new() };
    assert_eq!(then.call(&a, TOOL_LIST, json!({}))["status"], "ok", "retry after {secs}s");
}

/// Messages a tab can no longer read (sent under its old class, before it came
/// back under another) do not count toward its 20 unread: they would block
/// every new sibling's send with `inbox_full` for a day.
#[test]
fn messages_a_tab_can_no_longer_read_do_not_fill_its_inbox() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for i in 0..MAX_UNREAD_PER_TAB {
        assert_eq!(w.send(&a, &b, &format!("m{i}"))["status"], "queued");
    }
    let b_local = grant(state.path(), "p", "b", Class::Local);
    let c = grant(state.path(), "p", "c", Class::Local);
    assert_eq!(w.send(&c, &b_local, "for the local tab")["status"], "queued");
    let inbox = w.call(&b_local, TOOL_INBOX, json!({}));
    assert_eq!(inbox["unread"], 1);
    assert_eq!(inbox["messages"][0]["text"], "for the local tab");
}

/// Messages that reach a busy tab while a wake's notice is still out for it
/// do not queue a second notice: one notice covers them until the tab reads
/// its inbox. (Two sends while busy → one claim.)
#[test]
fn a_notice_out_covers_later_messages_until_the_inbox_is_read() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "first");
    assert_eq!(w.wakes(state.path()), vec!["b".to_string()]);
    w.send(&a, &b, "second, while b is busy");
    w.send(&a, &b, "third, still busy");
    assert!(w.wakes(state.path()).is_empty(), "the notice already out covers them");
    // b reads its inbox (without acking): those are seen, and its markers go.
    assert_eq!(w.call(&b, TOOL_INBOX, json!({}))["unread"], 3);
    assert_eq!(*w.unmarks.borrow(), vec![b.pty.clone()]);
    assert!(w.wakes(state.path()).is_empty(), "nothing new since the read");
    w.send(&a, &b, "fourth, after the read");
    assert_eq!(w.wakes(state.path()), vec!["b".to_string()]);
}

/// Deliver leaves a notice out, so the wake does not queue a second one.
#[test]
fn deliver_is_not_doubled_by_a_wake() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    assert_eq!(deliver_claim_in(state.path(), "p", "b", &session_alive), Err("nothing_unread"));
    w.send(&a, &b, "hello");
    assert!(deliver_claim_in(state.path(), "p", "b", &session_alive).is_ok());
    assert!(w.wakes(state.path()).is_empty());
    assert_eq!(deliver_claim_in(state.path(), "p", "x", &session_alive), Err("not_found"));
}

/// Neither the wake nor Deliver counts messages the tab can no longer read
/// (sent under its old class), so neither wakes it to an empty inbox.
#[test]
fn wake_and_deliver_count_only_readable_messages() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "for the cloud tab");
    // b comes back as a local-model tab: the cloud message is not for it.
    let b_local = grant(state.path(), "p", "b", Class::Local);
    assert!(w.wakes(state.path()).is_empty(), "nothing it can read");
    assert_eq!(deliver_claim_in(state.path(), "p", "b", &session_alive), Err("nothing_unread"));
    assert_eq!(w.call(&b_local, TOOL_INBOX, json!({}))["unread"], 0);
}

/// A tab whose session is gone but not yet swept (its spawn failed: token
/// revoked, no PTY exit) is neither woken nor delivered to.
#[test]
fn a_dead_session_is_not_woken_before_the_sweep() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "hello");
    revoke_tab(&b.pty);
    assert!(w.wakes(state.path()).is_empty());
    assert_eq!(deliver_claim_in(state.path(), "p", "b", &session_alive), Err("not_found"));
}

/// Only the scope's own registry entry decides: another project's malformed
/// entry leaves the lane working; the scope's own malformed entry fails closed.
#[test]
fn only_the_scopes_own_registry_entry_can_make_it_unreadable() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let write = |v: Value| crate::storage::write_json(&state.path().join("projects.json"), &v).unwrap();
    let ok = |id: &str, locked: bool| json!({"id": id, "name": id, "status": "active", "position": 0, "local_file": "", "agent_privacy": {"local_models_only": locked}});
    let broken = json!({"id": "q", "name": 7, "status": ["x"]});
    write(json!([broken.clone(), ok("p", false)]));
    assert_eq!(registry_at(state.path(), "p"), Registry::Open);
    write(json!([broken.clone(), ok("p", true)]));
    assert_eq!(registry_at(state.path(), "p"), Registry::Locked);
    assert_eq!(registry_at(state.path(), "q"), Registry::Unreadable, "its own entry is broken");
    assert_eq!(registry_at(state.path(), "r"), Registry::Open, "no entry");
    write(json!({"not": "a list"}));
    assert_eq!(registry_at(state.path(), "p"), Registry::Unreadable);
}

// ── Persistence ─────────────────────────────────────────────────────────────

fn mailbox_file(state: &Path, scope: &str) -> std::path::PathBuf {
    persist::path_of(state, scope).expect("a project scope has a mailbox")
}

#[test]
fn the_mailbox_is_a_private_file_in_the_session_folder_and_round_trips() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let file = mailbox_file(state.path(), "p");
    assert_eq!(file, state.path().join("sessions").join("p").join("tab_messages.json"));
    assert!(!file.exists(), "nothing is written before the first message");
    let id = w.send(&a, &b, "kept on disk")["id"].as_str().unwrap().to_string();
    let loaded = persist::load(state.path(), "p").unwrap();
    assert_eq!(loaded.v, 1);
    assert_eq!(loaded.messages.len(), 1);
    let stored = &loaded.messages[0];
    assert_eq!((stored.id.as_str(), stored.kind, stored.text.as_deref()), (id.as_str(), Kind::Tab, Some("kept on disk")));
    assert_eq!(stored.to, persist::Dest::Tab("b".into()));
    let from = stored.from.as_ref().unwrap();
    assert_eq!((from.tab.as_str(), from.class.as_str(), from.cli.as_str()), ("a", "cloud", "claude"));
    assert!(stored.read_by.is_empty());
    // Handles are never stored, nor any tab-id-free secret.
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(!text.contains(&a.binding.handle) && !text.contains(&b.binding.handle), "{text}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
    // An ack lands in `readBy`.
    w.call(&b, TOOL_INBOX, json!({"ack": [id]}));
    assert_eq!(persist::load(state.path(), "p").unwrap().messages[0].read_by, vec!["b".to_string()]);
}

/// What a restart leaves: unread messages, handles derived again, no wake, and
/// the hook marker for a tab that comes up with unread mail.
#[test]
fn a_restart_keeps_unread_mail_derives_handles_again_wakes_nothing_and_leaves_the_marker() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "survives");
    let read = w.send(&a, &b, "already read")["id"].as_str().unwrap().to_string();
    w.call(&b, TOOL_INBOX, json!({"ack": [read]}));
    store::forget_state(state.path());
    // The first use of the scope loads the file.
    assert_eq!(traffic_of(state.path(), "p", None).len(), 2);
    let marks = RefCell::new(Vec::<String>::new());
    let mark = |pty: &str| marks.borrow_mut().push(pty.to_string());
    let a2 = grant(state.path(), "p", "a", Class::Cloud);
    let b2 = grant(state.path(), "p", "b", Class::Cloud);
    store::enrol_with(a2.binding.clone(), &a2.pty, &a2.session.id, &mark, w.now.ms);
    assert!(marks.borrow().is_empty(), "a tab with nothing unread gets no marker");
    store::enrol_with(b2.binding.clone(), &b2.pty, &b2.session.id, &mark, w.now.ms);
    assert_eq!(*marks.borrow(), vec![b2.pty.clone()], "unread mail leaves the hook marker");
    assert!(w.wakes(state.path()).is_empty(), "a restart wakes nothing");
    let inbox = w.call(&b2, TOOL_INBOX, json!({}));
    assert_eq!(inbox["unread"], 1);
    assert_eq!(inbox["messages"][0]["text"], "survives");
    assert_eq!(inbox["messages"][0]["from"]["handle"], a2.binding.handle.as_str(), "the handle is derived again");
}

/// The phone's Mobile host is another process: it reads the file the window
/// wrote and never the window's memory. A reading follows the file exactly
/// (kinds, saved tab ids, read state, claims), leaves expired rows out, and
/// neither writes nor prunes; an unparsable file is `unavailable`, untouched.
#[test]
fn a_snapshot_reads_the_file_alone_and_changes_nothing() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    assert_eq!(snapshot_in(state.path(), "p", w.now.ms), Ok(Snapshot::default()), "no file, an empty board");
    w.send(&a, &b, "to b");
    let read = w.send(&a, &b, "read by b")["id"].as_str().unwrap().to_string();
    w.call(&b, TOOL_INBOX, json!({"ack": [read]}));
    w.call(&a, TOOL_SEND, json!({"to": "all", "text": "to everyone"}));
    w.call(&a, TOOL_CLAIM, json!({"paths": ["src/a.rs", "docs/"], "note": "refactor"}));
    post_user(state.path(), "p", Some("b"), "from the user", w.now, &session_alive).unwrap();
    let file = mailbox_file(state.path(), "p");
    let before = std::fs::read(&file).unwrap();
    // A restart: the window's memory is gone, the file is all there is.
    store::forget_state(state.path());
    let snap = snapshot_in(state.path(), "p", w.now.ms).unwrap();
    type Row<'a> = (Kind, Option<&'a str>, Option<&'a str>, bool, bool, &'a str);
    let rows: Vec<Row> =
        snap.messages.iter().map(|m| (m.kind, m.from_tab.as_deref(), m.to_tab.as_deref(), m.board, m.read, m.text.as_str())).collect();
    assert_eq!(
        rows,
        vec![
            (Kind::Tab, Some("a"), Some("b"), false, false, "to b"),
            (Kind::Tab, Some("a"), Some("b"), false, true, "read by b"),
            (Kind::Tab, Some("a"), None, true, false, "to everyone"),
            (Kind::User, None, Some("b"), false, false, "from the user"),
        ]
    );
    assert_eq!(snap.messages[1].read_by, vec!["b".to_string()]);
    assert_eq!(snap.claims.len(), 1);
    assert_eq!((snap.claims[0].tab.as_str(), snap.claims[0].paths.clone(), snap.claims[0].note.as_deref()), ("a", vec!["src/a.rs".to_string(), "docs/".to_string()], Some("refactor")));
    assert_eq!(std::fs::read(&file).unwrap(), before, "reading writes nothing");
    // Expired rows are left out of the reading, not out of the file: a read
    // direct message after a day, a board post after a week, a claim after four hours.
    let day = snapshot_in(state.path(), "p", w.now.ms + LIFE.as_millis() as u64).unwrap();
    assert!(day.messages.iter().all(|m| m.text != "read by b") && day.messages.len() == 3, "{:?}", day.messages);
    let week = snapshot_in(state.path(), "p", w.now.ms + UNREAD_LIFE.as_millis() as u64).unwrap();
    assert!(week.messages.is_empty() && week.claims.is_empty(), "{week:?}");
    assert_eq!(std::fs::read(&file).unwrap(), before, "nothing pruned");
    // Another scope has its own file.
    assert_eq!(snapshot_in(state.path(), "q", w.now.ms), Ok(Snapshot::default()));
    // Unparsable, or a reserved scope: unavailable, and the file is left as it is.
    std::fs::write(&file, b"{not json").unwrap();
    assert_eq!(snapshot_in(state.path(), "p", w.now.ms), Err("unavailable"));
    assert_eq!(std::fs::read(&file).unwrap(), b"{not json");
    assert_eq!(snapshot_in(state.path(), crate::storage::ASSISTANT_SCOPE, w.now.ms), Err("unavailable"));
}

#[test]
fn an_unparsable_mailbox_fails_closed_and_is_never_overwritten() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let file = mailbox_file(state.path(), "p");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, b"{not json at all").unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for tool in [TOOL_LIST, TOOL_INBOX] {
        assert_eq!(w.call(&a, tool, json!({}))["category"], UNAVAILABLE, "{tool}");
    }
    assert_eq!(w.send(&a, &b, "x")["category"], UNAVAILABLE);
    assert_eq!(traffic_in(state.path(), "p", None), Err("unavailable"));
    assert!(w.wakes(state.path()).is_empty());
    assert_eq!(deliver_claim_in(state.path(), "p", "b", &session_alive), Err("unavailable"));
    assert_eq!(std::fs::read(&file).unwrap(), b"{not json at all", "left exactly as it was");
    // Another scope of the same state dir is unaffected.
    let c = grant(state.path(), "q", "c", Class::Cloud);
    assert_eq!(w.call(&c, TOOL_LIST, json!({}))["status"], "ok");
    // A newer file version is refused the same way.
    purge_scope_in(state.path(), "p");
    std::fs::write(&file, br#"{"v": 2, "messages": []}"#).unwrap();
    assert_eq!(w.call(&a, TOOL_LIST, json!({}))["category"], UNAVAILABLE);
    assert_eq!(std::fs::read(&file).unwrap(), br#"{"v": 2, "messages": []}"#);
    // Clear is the way out.
    purge_scope_in(state.path(), "p");
    assert!(!file.exists());
    assert_eq!(w.send(&a, &b, "after clear")["status"], "queued");
    assert_eq!(traffic_of(state.path(), "p", None).len(), 1);
}

#[test]
fn a_failed_write_answers_unavailable_and_changes_nothing() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let kept = w.send(&a, &b, "kept")["id"].as_str().unwrap().to_string();
    persist::fail_writes(true);
    assert_eq!(w.send(&a, &b, "lost")["category"], UNAVAILABLE);
    assert_eq!(w.call(&b, TOOL_INBOX, json!({"ack": [kept.clone()]}))["category"], UNAVAILABLE);
    persist::fail_writes(false);
    assert!(w.marks.borrow().len() == 1, "only the first send marked the recipient");
    assert_eq!(traffic_of(state.path(), "p", None).len(), 1, "the failed send left no message");
    let inbox = w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(inbox["unread"], 1, "the failed ack left the message unread");
    assert_eq!(persist::load(state.path(), "p").unwrap().messages.len(), 1);
}

#[test]
fn purge_and_clear_remove_the_messages_from_disk_too() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "one");
    w.send(&b, &a, "two");
    assert_eq!(persist::load(state.path(), "p").unwrap().messages.len(), 2);
    assert_eq!(purge_scope_in(state.path(), "p"), 2);
    assert!(persist::load(state.path(), "p").unwrap().messages.is_empty());
    // A scope nothing loaded still clears its file.
    persist::apply(state.path(), "r", &[persist::Op::Insert(Box::new(persist::StoredMessage {
        id: "m_0123456789abcdef".into(), kind: Kind::Tab, from: None, class: "cloud".into(), to: persist::Dest::Tab("x".into()),
        sent_at: w.now.ms, reply_to: None, text: Some("t".into()), event: None, depth: 0, read_by: vec![],
    }))], w.now.ms).unwrap();
    assert_eq!(purge_scope_in(state.path(), "r"), 1);
    assert!(persist::load(state.path(), "r").unwrap().messages.is_empty());
}

/// A second window process on the same state dir patches by id: what it wrote
/// is still in the file after this process writes, and the reverse.
#[test]
fn two_processes_patching_one_file_lose_no_message() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "from this process");
    // The other process inserts its own message ...
    persist::apply(state.path(), "p", &[persist::Op::Insert(Box::new(persist::StoredMessage {
        id: "m_ffffffffffffffff".into(), kind: Kind::Tab, from: Some(persist::StoredSender { tab: "z".into(), class: "cloud".into(), cli: "codex".into() }),
        class: "cloud".into(), to: persist::Dest::Tab("b".into()), sent_at: w.now.ms, reply_to: None, text: Some("from the other".into()),
        event: None, depth: 0, read_by: vec![],
    }))], w.now.ms).unwrap();
    // ... and this one writes again.
    w.send(&a, &b, "second from this process");
    let ids: Vec<String> = persist::load(state.path(), "p").unwrap().messages.into_iter().map(|m| m.id).collect();
    assert_eq!(ids.len(), 3, "{ids:?}");
    assert!(ids.contains(&"m_ffffffffffffffff".to_string()));
    // An ack by this process leaves the other's message as it was.
    w.read_all(&b);
    let file = persist::load(state.path(), "p").unwrap();
    for m in &file.messages {
        let expected: Vec<String> = if m.id == "m_ffffffffffffffff" { vec![] } else { vec!["b".to_string()] };
        assert_eq!(m.read_by, expected, "{}", m.id);
    }
}

#[test]
fn a_reserved_scope_has_no_mailbox_file() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    assert!(persist::path_of(state.path(), "root").is_none());
    assert!(persist::path_of(state.path(), "").is_none());
    assert!(persist::load(state.path(), "root").is_err());
}

// ── Kinds, board, rounds ────────────────────────────────────────────────────

fn all(w: &World2, from: &Tab, text: &str) -> Value {
    w.call(from, TOOL_SEND, json!({"to": TO_ALL, "text": text}))
}

fn used(w: &World2, tab: &Tab) -> u64 {
    w.call(tab, TOOL_LIST, json!({}))["rounds"]["used"].as_u64().expect("rounds.used")
}

fn user_post(w: &World2, state: &Path, to: Option<&str>, text: &str) -> Result<UserPost, &'static str> {
    post_user(state, "p", to, text, w.now, &session_alive)
}

fn host_event(w: &World2, state: &Path, tab: &str, event: Value) -> bool {
    post_host_event(state, "p", tab, event, w.now, &session_alive, &|_| {})
}

#[test]
fn no_tool_argument_yields_a_user_or_host_message() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let to = b.binding.handle.clone();
    for args in [
        json!({"to": to, "text": "x", "kind": "user"}),
        json!({"to": to, "text": "x", "kind": "host"}),
        json!({"to": to, "text": "x", "from": {"kind": "user"}}),
        json!({"to": to, "text": "x", "depth": 0}),
        json!({"to": to, "text": "x", "class": "cloud"}),
        json!({"to": TO_ALL, "text": "x", "board": false}),
        json!({"to": TO_ALL, "text": "x", "event": {"event": "claim_conflict"}}),
        json!({"to": "host", "text": "x"}),
        json!({"to": "user", "text": "x"}),
        json!({"to": "ALL", "text": "x"}),
    ] {
        assert_eq!(w.call(&a, TOOL_SEND, args.clone())["category"], INVALID, "{args}");
    }
    assert_eq!(w.call(&a, TOOL_SEND, json!({"to": to, "text": "direct"}))["status"], "queued");
    assert_eq!(all(&w, &a, "board")["status"], "queued");
    let stored = persist::load(state.path(), "p").unwrap().messages;
    assert_eq!(stored.len(), 2);
    assert!(stored.iter().all(|m| m.kind == Kind::Tab), "{stored:?}");
    // The window's post is not a tool of the lane, whoever asks.
    let msg = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"tabs_mcp_post","arguments":{"text":"x"}}});
    assert_eq!(w.reply(&a, &msg)["result"]["isError"], true);
    let inbox = w.call(&b, TOOL_INBOX, json!({}));
    assert!(inbox["messages"].as_array().unwrap().iter().all(|m| m["from"]["kind"] == "tab"));
}

#[test]
fn a_board_post_reaches_the_senders_class_never_claims_a_wake_and_is_read_per_member() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let local = grant(state.path(), "p", "c", Class::Local);
    let elsewhere = grant(state.path(), "q", "d", Class::Cloud);
    let w = World2::new();
    assert_eq!(all(&w, &a, "gates are running")["status"], "queued");
    assert_eq!(*w.marks.borrow(), vec![b.pty.clone()], "the hook marker of the same-class sibling only");
    assert!(w.wakes(state.path()).is_empty(), "a board post never claims a wake");
    let seen = w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(seen["unread"], 1);
    assert_eq!(seen["messages"][0]["board"], true);
    assert_eq!(seen["messages"][0]["from"], json!({"kind": "tab", "handle": a.binding.handle, "label": "Cloud tab"}));
    for other in [&a, &local, &elsewhere] {
        assert_eq!(w.call(other, TOOL_INBOX, json!({}))["unread"], 0, "not the sender, another class or another project");
    }
    // A tab that joins later still finds the post; b's ack is b's own.
    let late = grant(state.path(), "p", "e", Class::Cloud);
    let id = seen["messages"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(w.call(&b, TOOL_INBOX, json!({"ack": [id.clone()]}))["unread"], 0);
    assert_eq!(w.call(&late, TOOL_INBOX, json!({}))["unread"], 1);
    let view = traffic_of(state.path(), "p", None).into_iter().find(|m| m.id == id).unwrap();
    assert!(view.board && view.to_tab.is_empty() && view.from_tab == "a");
    assert_eq!(view.read_by, vec!["b".to_string()]);
    // The per-tab fold lists the post for the sender and for a same-class tab, not for another class.
    assert_eq!(traffic_of(state.path(), "p", Some("e")).len(), 1);
    assert_eq!(traffic_of(state.path(), "p", Some("c")).len(), 0);
}

#[test]
fn board_posts_have_their_own_hourly_budget() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let _b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for i in 0..BOARD_POSTS_PER_HOUR {
        assert_eq!(all(&w, &a, &format!("post {i}"))["status"], "queued", "{i}");
    }
    let over = all(&w, &a, "one too many");
    assert_eq!(over["category"], BUDGET);
    assert!(over["retryAfterSecs"].as_u64().is_some_and(|s| s > 0));
}

#[test]
fn the_board_keeps_fifty_posts_per_class_and_read_ones_make_room_first() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for i in 0..MAX_BOARD_POSTS {
        user_post(&w, state.path(), None, &format!("note {i}")).unwrap();
    }
    let board = || traffic_of(state.path(), "p", None).into_iter().filter(|m| m.board).map(|m| m.text).collect::<Vec<_>>();
    assert_eq!(board().len(), MAX_BOARD_POSTS);
    // Everyone reads note 3: it is the one that goes.
    for tab in [&a, &b] {
        let page = w.call(tab, TOOL_INBOX, json!({}));
        let third = page["messages"].as_array().unwrap().iter().find(|m| m["text"] == "note 3").unwrap()["id"].clone();
        w.call(tab, TOOL_INBOX, json!({"ack": [third]}));
    }
    assert_eq!(all(&w, &a, "overflow")["status"], "queued");
    let now = board();
    assert_eq!(now.len(), MAX_BOARD_POSTS);
    assert!(!now.contains(&"note 3".to_string()) && now.contains(&"note 0".to_string()) && now.contains(&"overflow".to_string()));
    // With nothing fully read, a tab's post makes room only by dropping the
    // oldest unread post of a tab: the user's posts stay.
    assert_eq!(all(&w, &a, "overflow again")["status"], "queued");
    let now = board();
    assert!(now.contains(&"note 0".to_string()) && !now.contains(&"overflow".to_string()) && now.contains(&"overflow again".to_string()));
    assert_eq!(board().len(), MAX_BOARD_POSTS);
    assert_eq!(persist::load(state.path(), "p").unwrap().messages.len(), MAX_BOARD_POSTS, "the file agrees");
}

#[test]
fn the_user_posts_to_one_tab_or_the_board_once_per_class() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let c = grant(state.path(), "p", "c", Class::Local);
    let w = World2::new();
    assert_eq!(user_post(&w, state.path(), Some("ghost"), "hi"), Err("not_found"));
    assert_eq!(user_post(&w, state.path(), Some("a"), "hello a").unwrap().tabs, vec!["a".to_string()]);
    let hello = w.call(&a, TOOL_INBOX, json!({}));
    assert_eq!(hello["messages"][0]["from"], json!({"kind": "user"}));
    assert_eq!(hello["messages"][0]["text"], "hello a");
    assert!(hello["messages"][0].get("board").is_none());
    assert_eq!(w.call(&b, TOOL_INBOX, json!({}))["unread"], 0);
    let reached = user_post(&w, state.path(), None, "all hands").unwrap().tabs;
    assert_eq!(reached.len(), 3, "{reached:?}");
    let posts: Vec<MessageView> = traffic_of(state.path(), "p", None).into_iter().filter(|m| m.board).collect();
    let mut classes: Vec<&str> = posts.iter().map(|m| m.class.as_str()).collect();
    classes.sort();
    assert_eq!(classes, vec!["cloud", "local"], "one post per class that has live members");
    assert!(posts.iter().all(|m| m.kind == Kind::User && m.from_tab.is_empty()));
    for tab in [&b, &c] {
        let seen = w.call(tab, TOOL_INBOX, json!({}));
        assert_eq!(seen["unread"], 1);
        assert_eq!(seen["messages"][0]["board"], true);
        assert_eq!(seen["messages"][0]["from"], json!({"kind": "user"}));
    }
    // A notice is out for each, as Deliver leaves one: no wake doubles it.
    assert!(w.wakes(state.path()).is_empty());
    assert!(deliver_claim_in(state.path(), "p", "a", &session_alive).is_ok());
}

#[test]
fn a_chain_the_user_started_runs_six_hops_and_stops() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    user_post(&w, state.path(), Some("a"), "go").unwrap();
    w.read_all(&a);
    let (mut from, mut to) = (&a, &b);
    let mut hops = 0;
    loop {
        assert_eq!(w.send(from, to, "ping")["status"], "queued");
        let claimed = w.wakes(state.path());
        if claimed.is_empty() { break; }
        assert_eq!(claimed, vec![to.binding.seat.id.clone()]);
        hops += 1;
        w.read_all(to);
        (from, to) = (to, from);
    }
    assert_eq!(hops, MAX_ROUNDS as usize);
    assert_eq!(w.call(to, TOOL_INBOX, json!({}))["unread"], 1, "the last message is delivered, only the wake stops");
}

#[test]
fn a_read_raises_depth_a_user_message_resets_it_and_a_read_without_a_tab_message_leaves_it() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let c = grant(state.path(), "p", "c", Class::Cloud);
    let w = World2::new();
    assert_eq!(used(&w, &b), 0);
    w.send(&a, &b, "one");
    // A plain mid-turn read, no wake involved, carries the chain.
    w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(used(&w, &b), 1);
    w.send(&b, &c, "two");
    w.read_all(&c);
    assert_eq!(used(&w, &c), 2);
    w.call(&c, TOOL_INBOX, json!({}));
    assert_eq!(used(&w, &c), 2, "a read that returns nothing new leaves it");
    // Host events change nothing.
    assert!(host_event(&w, state.path(), "c", json!({"event": "claim_conflict", "tab": "a", "paths": ["x"]})));
    w.call(&c, TOOL_INBOX, json!({}));
    assert_eq!(used(&w, &c), 2);
    // A user's board post changes nothing at the read (the post itself reset it) ...
    user_post(&w, state.path(), None, "everyone").unwrap();
    assert_eq!(used(&w, &c), 0, "a person's post starts the chain over");
    w.send(&a, &c, "again");
    w.call(&c, TOOL_INBOX, json!({}));
    assert_eq!(used(&w, &c), 1, "the board post did not zero the read");
    w.read_all(&c);
    // ... and a user's own message to the tab wins over a tab's on the same page.
    w.read_all(&b);
    w.send(&a, &b, "a colleague");
    user_post(&w, state.path(), Some("b"), "the user").unwrap();
    w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(used(&w, &b), 0);
}

#[test]
fn a_person_resets_depth_and_a_host_delivery_does_not() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let read_one = |text: &str| { w.send(&a, &b, text); w.call(&b, TOOL_INBOX, json!({})); };
    read_one("1");
    assert_eq!(used(&w, &b), 1);
    human_input(&b.pty);
    assert_eq!(used(&w, &b), 0, "typing into the tab");
    read_one("2");
    assert_eq!(used(&w, &b), 1);
    assert!(deliver_claim_in(state.path(), "p", "b", &session_alive).is_ok());
    assert_eq!(used(&w, &b), 0, "the user's Deliver click");
    read_one("3");
    w.send(&a, &b, "4");
    assert!(host_claim_in(state.path(), "p", "b", &session_alive).is_ok());
    assert_eq!(used(&w, &b), 1, "a host delivery keeps it");
    user_post(&w, state.path(), Some("b"), "u").unwrap();
    assert_eq!(used(&w, &b), 0, "a user post");
}

#[test]
fn a_chain_of_host_deliveries_stops_at_six_with_the_wake_off() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let (mut from, mut to) = (&a, &b);
    let mut hops = 0;
    loop {
        w.send(from, to, "parent to helper and back");
        if host_claim_in(state.path(), "p", &to.binding.seat.id, &session_alive).is_err() { break; }
        hops += 1;
        w.read_all(to);
        (from, to) = (to, from);
    }
    assert_eq!(hops, MAX_ROUNDS as usize);
}

#[test]
fn stop_holds_the_scope_until_a_person_acts_and_messages_keep_flowing() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let held = || board_state_in(state.path(), "p", &session_alive);
    assert!(held().available && !held().held && held().max_rounds == MAX_ROUNDS);
    w.send(&a, &b, "while stopped");
    set_hold(state.path(), "p", true);
    assert!(held().held);
    assert!(w.wakes(state.path()).is_empty(), "no wake while held");
    assert_eq!(host_claim_in(state.path(), "p", "b", &session_alive), Err("held"), "no helper delivery either");
    assert_eq!(w.send(&a, &b, "still delivered")["status"], "queued");
    // Deliver is the user's own click: it works.
    assert!(deliver_claim_in(state.path(), "p", "b", &session_alive).is_ok());
    w.read_all(&b);
    // Typing into a tab of the scope ends the Stop.
    w.send(&a, &b, "after the read");
    human_input(&a.pty);
    assert!(!held().held);
    assert_eq!(w.wakes(state.path()), vec!["b".to_string()]);
    // A user post ends it too; Resume does.
    set_hold(state.path(), "p", true);
    user_post(&w, state.path(), Some("a"), "go on").unwrap();
    assert!(!held().held);
    set_hold(state.path(), "p", true);
    set_hold(state.path(), "p", false);
    assert!(!held().held);
}

#[test]
fn the_board_state_reports_the_highest_live_depth() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "1");
    w.read_all(&b);
    w.send(&b, &a, "2");
    w.read_all(&a);
    w.send(&a, &b, "3");
    w.read_all(&b);
    assert_eq!(board_state_in(state.path(), "p", &session_alive).round, 3);
    revoke_tab(&b.pty);
    assert_eq!(board_state_in(state.path(), "p", &session_alive).round, 2, "a closed tab's depth no longer counts");
}

#[test]
fn host_events_do_not_crowd_out_mail_and_a_repeat_replaces_the_older() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for i in 0..20 {
        assert!(host_event(&w, state.path(), "b", json!({"event": "claim_conflict", "tab": format!("tab-{i}"), "paths": ["src"]})));
    }
    let events = || traffic_of(state.path(), "p", Some("b")).into_iter().filter(|m| m.kind == Kind::Host).collect::<Vec<_>>();
    assert!(w.wakes(state.path()).is_empty(), "an event is born covered: marker only, no wake");
    assert_eq!(events().len(), MAX_HOST_EVENTS, "a recipient keeps five");
    assert_eq!(events()[0].event.as_ref().unwrap()["tab"], "tab-15", "the newest stand");
    for i in 0..MAX_UNREAD_PER_TAB {
        assert_eq!(w.send(&a, &b, &format!("m{i}"))["status"], "queued", "{i}: events left the 20 unread slots free");
    }
    assert_eq!(w.send(&a, &b, "21st")["category"], INBOX_FULL);
    // The same kind about the same tab replaces the older.
    assert!(host_event(&w, state.path(), "b", json!({"event": "claim_conflict", "tab": "tab-19", "paths": ["lib"]})));
    let now = events();
    assert_eq!(now.len(), MAX_HOST_EVENTS);
    let about: Vec<_> = now.iter().filter(|m| m.event.as_ref().unwrap()["tab"] == "tab-19").collect();
    assert_eq!(about.len(), 1);
    assert_eq!(about[0].event.as_ref().unwrap()["paths"], json!(["lib"]));
    assert!(!host_event(&w, state.path(), "ghost", json!({"event": "claim_conflict"})), "not a live tab");
    // What the tab reads: structured fields, no prose, a handle for the tab.
    let page = w.call(&b, TOOL_INBOX, json!({}));
    let row = page["messages"].as_array().unwrap().iter().find(|m| m["from"]["kind"] == "host").unwrap();
    assert_eq!(row["event"], "claim_conflict");
    assert!(valid_handle(row["tab"].as_str().unwrap()), "{row}");
    assert!(row.get("text").is_none());
}

#[test]
fn a_host_event_leaves_the_hook_marker() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let _a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    let marks = RefCell::new(Vec::<String>::new());
    assert!(post_host_event(state.path(), "p", "b", json!({"event": "claim_conflict", "tab": "a"}), w.now, &session_alive, &|pty| marks.borrow_mut().push(pty.to_string())));
    assert_eq!(*marks.borrow(), vec![b.pty.clone()]);
}

// ── Awareness ───────────────────────────────────────────────────────────────

/// A granted tab whose spawn carried launch uid `uid`.
fn grant_uid(state: &Path, scope: &str, tab: &str, class: Class, uid: &str) -> Tab {
    let mut binding = seat(state, scope, tab, class);
    binding.launch.uid = Some(uid.to_string());
    let pty = format!("{scope}:{tab}-{}", binding.handle);
    let (_, session) = test_session_tabs(&pty, binding.clone());
    Tab { binding, session, pty }
}

fn listed_tab(w: &World2, from: &Tab, of: &Tab) -> Value {
    let listed = w.call(from, TOOL_LIST, json!({}));
    listed["tabs"].as_array().unwrap().iter().find(|t| t["handle"] == of.binding.handle.as_str()).cloned().expect("listed")
}

#[test]
fn tabs_list_shows_state_and_activity_only_where_the_host_has_a_reading() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant_uid(state.path(), "p", "b", Class::Cloud, "uid-b");
    let hookless = grant(state.path(), "p", "c", Class::Cloud);
    let local = grant_uid(state.path(), "p", "d", Class::Local, "uid-d");
    let w = World2::new();
    let row = listed_tab(&w, &a, &b);
    assert!(row.get("state").is_none() && row.get("activity").is_none(), "no reading: absent, not empty: {row}");
    w.states.borrow_mut().insert("uid-b".into(), "working");
    w.states.borrow_mut().insert("uid-d".into(), "done");
    w.activities.borrow_mut().insert("b".into(), "rebasing the branch".into());
    w.activities.borrow_mut().insert("c".into(), "a line for a tab with no uid".into());
    w.activities.borrow_mut().insert("d".into(), "a local tab's note".into());
    let row = listed_tab(&w, &a, &b);
    assert_eq!((row["state"].as_str(), row["activity"].as_str()), (Some("working"), Some("rebasing the branch")));
    let plain = listed_tab(&w, &a, &hookless);
    assert!(plain.get("state").is_none(), "a CLI whose hooks never spoke has no state: {plain}");
    // Another class's tab is not listed at all, so none of its notes is returned.
    assert!(!w.call(&a, TOOL_LIST, json!({})).to_string().contains("a local tab's note"));
    assert_eq!(w.call(&local, TOOL_LIST, json!({}))["tabs"], json!([]));
    // The caller's own state and activity are not echoed back.
    assert!(w.call(&b, TOOL_LIST, json!({}))["self"].get("state").is_none());
}

#[test]
fn a_stale_or_foreign_activity_line_is_absent() {
    let _serial = serial();
    let now = 10_000_000_000u64;
    let with = |spawn: &str, set_at: u64, text: &str| Meta {
        activity: Some(meta::Activity { text: text.into(), set_at, spawn: spawn.into() }),
        ..Meta::default()
    };
    let minutes = |m: u64| m * 60 * 1000;
    assert_eq!(awareness::activity_of(&with("s1", now - minutes(5), "editing"), "s1", now).as_deref(), Some("editing"));
    assert_eq!(awareness::activity_of(&with("s1", now - minutes(31), "editing"), "s1", now), None, "over 30 minutes old");
    assert_eq!(awareness::activity_of(&with("other", now - minutes(5), "editing"), "s1", now), None, "another spawn's line");
    assert_eq!(awareness::activity_of(&Meta::default(), "s1", now), None);
    assert_eq!(awareness::activity_of(&with("s1", now, "ok\u{202e}"), "s1", now), None, "a hand-edited line with a bidi mark is left out");
    assert_eq!(awareness::activity_of(&with("s1", now, "two\nlines"), "s1", now), None);
    assert_eq!(awareness::activity_of(&with("s1", now, &"x".repeat(meta::ACTIVITY_MAX_CHARS + 1)), "s1", now), None, "over the cap");
    assert_eq!(awareness::turn_state("no-hook-has-spoken-for-this-uid"), None);
}

// ── Claims and files ────────────────────────────────────────────────────────

fn claim(w: &World2, tab: &Tab, paths: &[&str]) -> Value {
    w.call(tab, TOOL_CLAIM, json!({"paths": paths}))
}

fn claims_in_list(w: &World2, from: &Tab, of: &Tab) -> Value {
    listed_tab(w, from, of)["claims"].clone()
}

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|s| s.to_string()).collect()
}

#[test]
fn claim_paths_are_cleaned_and_overlap_by_whole_components() {
    let _serial = serial();
    let clean = |paths: &[&str]| claims::clean_paths(&strings(paths));
    assert_eq!(clean(&["src/a.ts", "docs/", "src/a.ts"]), Some(strings(&["src/a.ts", "docs/"])), "a folder keeps its slash; duplicates collapse");
    assert_eq!(clean(&[]), Some(vec![]));
    for bad in ["../x", "a/../b", "/etc/passwd", "C:x", "src/*.rs", "src/**", "a\\b", "a//b", "", "/", ".", "./a", "a?b", "a|b", "a<b", "x\u{202e}y"] {
        assert_eq!(clean(&[bad]), None, "{bad:?}");
    }
    assert_eq!(clean(&vec!["a"; claims::MAX_CLAIM_PATHS + 1]), None, "at most 20");
    assert!(claims::clean_paths(&(0..claims::MAX_CLAIM_PATHS).map(|i| format!("f{i}")).collect::<Vec<_>>()).is_some());
    assert!(claims::overlap("src/", "src/a.ts") && claims::overlap("src/a.ts", "src/") && claims::overlap("a/b", "a/b"));
    assert!(!claims::overlap("src", "srcx/a") && !claims::overlap("src/a", "src/b") && !claims::overlap("a/b/c", "a/x"));
    assert_eq!(claims::overlapping(&strings(&["src/"]), &strings(&["src/a.ts", "lib/b.ts", "src/c/d.ts"])), strings(&["src/a.ts", "src/c/d.ts"]));
}

#[test]
fn a_claim_replaces_the_whole_set_is_listed_and_refuses_bad_input() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    assert_eq!(claims_in_list(&w, &b, &a), json!([]));
    let reply = w.call(&a, TOOL_CLAIM, json!({"paths": ["src/a.ts", "docs/"], "note": "refactoring"}));
    assert_eq!(reply, json!({"status": "ok", "notice": UNTRUSTED, "claims": ["src/a.ts", "docs/"], "conflicts": []}));
    assert_eq!(claims_in_list(&w, &b, &a), json!(["src/a.ts", "docs/"]));
    assert_eq!(listed_tab(&w, &b, &a)["claimNote"], "refactoring");
    assert_eq!(w.call(&a, TOOL_LIST, json!({}))["self"]["claims"], json!(["src/a.ts", "docs/"]));
    // Stored in the same file, by saved tab id.
    let file = persist::load(state.path(), "p").unwrap();
    assert_eq!((file.claims.len(), file.claims[0].tab.as_str(), file.claims[0].class.as_str()), (1, "a", "cloud"));
    // A second call replaces, an empty list releases.
    assert_eq!(claim(&w, &a, &["lib/"])["claims"], json!(["lib/"]));
    assert_eq!(claims_in_list(&w, &b, &a), json!(["lib/"]));
    assert_eq!(claim(&w, &a, &[])["claims"], json!([]));
    assert_eq!(claims_in_list(&w, &b, &a), json!([]));
    assert!(persist::load(state.path(), "p").unwrap().claims.is_empty());
    for args in [json!({}), json!({"paths": "src"}), json!({"paths": ["../x"]}), json!({"paths": ["/abs"]}), json!({"paths": ["*.rs"]}),
        json!({"paths": [], "scope": "p"}), json!({"paths": [], "tab": "b"}), json!({"paths": ["a"], "note": "x\u{202e}"})] {
        assert_eq!(w.call(&a, TOOL_CLAIM, args.clone())["category"], INVALID, "{args}");
    }
    assert_eq!(w.call(&a, TOOL_CLAIM, json!({"paths": [], "note": "x".repeat(claims::MAX_NOTE_CHARS + 1)}))["category"], TOO_LARGE);
    assert_eq!(w.call(&a, TOOL_FILES, json!({"all": true}))["category"], INVALID);
}

#[test]
fn an_overlapping_claim_answers_the_conflict_and_tells_the_earlier_claimant_without_waking_it() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let other_class = grant(state.path(), "p", "c", Class::Local);
    let w = World2::new();
    claim(&w, &a, &["src/a.ts"]);
    claim(&w, &other_class, &["src/a.ts"]);
    w.changed_files.borrow_mut().insert("a".into(), strings(&["src/a.ts", "x.rs"]));
    let reply = claim(&w, &b, &["src/"]);
    assert_eq!(reply["conflicts"], json!([
        {"handle": a.binding.handle, "label": "Cloud tab", "paths": ["src/a.ts"], "why": "claimed"},
        {"handle": a.binding.handle, "label": "Cloud tab", "paths": ["src/a.ts"], "why": "changed"},
    ]));
    // Nothing is locked: the claim stands, the other class never shows up.
    assert_eq!(claims_in_list(&w, &a, &b), json!(["src/"]));
    // The earlier claimant finds an event in its inbox, and nothing woke it.
    assert!(w.wakes(state.path()).is_empty(), "the conflict event wakes no one");
    let row = &w.call(&a, TOOL_INBOX, json!({}))["messages"][0];
    assert_eq!(row["from"], json!({"kind": "host"}));
    assert_eq!(row["event"], "claim_conflict");
    assert_eq!(row["tab"], b.binding.handle.as_str());
    assert_eq!(row["paths"], json!(["src/"]));
    // Claiming again does not pile up events.
    claim(&w, &b, &["src/"]);
    let events = traffic_of(state.path(), "p", Some("a")).into_iter().filter(|m| m.kind == Kind::Host).count();
    assert_eq!(events, 1);
    // No overlap, no conflict, no event.
    let quiet = claim(&w, &b, &["docs/"]);
    assert_eq!(quiet["conflicts"], json!([]));
}

#[test]
fn a_claim_expires_after_four_hours_and_ends_with_a_closed_tab_but_not_a_respawn() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    claim(&w, &a, &["src/"]);
    let hour = Duration::from_secs(3600);
    let almost = World2 { now: w.now.plus(4 * hour - Duration::from_secs(1)), ..World2::new() };
    assert_eq!(claims_in_list(&almost, &b, &a), json!(["src/"]));
    let expired = World2 { now: w.now.plus(4 * hour), ..World2::new() };
    assert_eq!(claims_in_list(&expired, &b, &a), json!([]), "four hours from the last tabs_claim");
    // A new tabs_claim starts the four hours again.
    claim(&expired, &a, &["src/"]);
    assert_eq!(claims_in_list(&expired.now_plus(3 * hour), &b, &a), json!(["src/"]));
    // The tab exits and respawns: the claim is kept (its saved tab is still there).
    revoke_tab(&a.pty);
    assert!(sweep_with(&session_alive, &|_| true, w.now));
    let a2 = grant(state.path(), "p", "a", Class::Cloud);
    assert_eq!(claims_in_list(&w, &b, &a2), json!(["src/"]));
    // The tab is closed (gone from the layout): its claim goes, in memory and on disk.
    revoke_tab(&a2.pty);
    assert!(sweep_with(&session_alive, &|_| false, w.now));
    assert!(persist::load(state.path(), "p").unwrap().claims.is_empty());
    let a3 = grant(state.path(), "p", "a", Class::Cloud);
    assert_eq!(claims_in_list(&w, &b, &a3), json!([]));
}

#[test]
fn claims_survive_a_restart_for_the_tabs_that_come_back() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let w = World2::new();
    claim(&w, &a, &["src/"]);
    store::forget_state(state.path());
    let a2 = grant(state.path(), "p", "a", Class::Cloud);
    let b2 = grant(state.path(), "p", "b", Class::Cloud);
    assert_eq!(claims_in_list(&w, &b2, &a2), json!(["src/"]));
    let board = board_state_in(state.path(), "p", &session_alive);
    assert_eq!(board.claims.len(), 1);
    assert_eq!((board.claims[0].tab.as_str(), board.claims[0].paths.clone()), ("a", strings(&["src/"])));
}

#[test]
fn tabs_files_lists_changed_files_overlaps_and_leaves_out_what_has_no_reading() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let b = grant_uid(state.path(), "p", "b", Class::Cloud, "uid-b");
    let blind = grant(state.path(), "p", "c", Class::Cloud);
    let w = World2::new();
    w.changed_files.borrow_mut().insert("a".into(), strings(&["x.rs", "y.rs"]));
    w.changed_files.borrow_mut().insert("b".into(), strings(&["y.rs", "z.rs"]));
    let files = w.call(&a, TOOL_FILES, json!({}));
    assert_eq!(files["status"], "ok");
    assert_eq!(files["self"], json!({"changed": ["x.rs", "y.rs"]}));
    let of = |t: &Tab| files["tabs"].as_array().unwrap().iter().find(|r| r["handle"] == t.binding.handle.as_str()).cloned().unwrap();
    assert_eq!(of(&b), json!({"handle": b.binding.handle, "changed": ["y.rs", "z.rs"]}));
    assert_eq!(of(&blind), json!({"handle": blind.binding.handle}), "no reading: no `changed` key");
    let mut handles = vec![a.binding.handle.clone(), b.binding.handle.clone()];
    handles.sort();
    let overlap = &files["overlaps"][0];
    assert_eq!(overlap["path"], "y.rs");
    let mut got: Vec<String> = overlap["handles"].as_array().unwrap().iter().map(|h| h.as_str().unwrap().to_string()).collect();
    got.sort();
    assert_eq!(got, handles);
    assert_eq!(files["overlaps"].as_array().unwrap().len(), 1);
    assert!(files.get("partial").is_none());
    // The caller's own reading is absent too, when there is none.
    assert_eq!(w.call(&blind, TOOL_FILES, json!({}))["self"], json!({}));
}

#[test]
fn changed_files_are_capped_cached_per_tab_and_bounded_by_the_calls_budget() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let b = grant_uid(state.path(), "p", "b", Class::Cloud, "uid-b");
    let w = World2::new();
    let many: Vec<String> = (0..80).map(|i| format!("f{i:02}.rs")).collect();
    w.changed_files.borrow_mut().insert("b".into(), many);
    let first = w.call(&a, TOOL_FILES, json!({}));
    assert_eq!(first["tabs"][0]["changed"].as_array().unwrap().len(), files::MAX_FILES_PER_TAB, "capped at 50 per tab");
    let probes = w.probes.get();
    w.call(&a, TOOL_FILES, json!({}));
    w.call(&b, TOOL_FILES, json!({}));
    assert_eq!(w.probes.get(), probes, "cached: no new probe inside ten seconds");
    let later = World2 { now: w.now.plus(files::CACHE_TTL), ..World2::new() };
    later.changed_files.borrow_mut().insert("b".into(), strings(&["new.rs"]));
    assert_eq!(later.call(&a, TOOL_FILES, json!({}))["tabs"][0]["changed"], json!(["new.rs"]), "read again once the cache is stale");
    // A call that has no time left answers partial and reads nothing new.
    let c = grant_uid(state.path(), "p", "c", Class::Cloud, "uid-c");
    let slow = World2 { files_budget: Duration::ZERO, now: w.now.plus(Duration::from_secs(600)), ..World2::new() };
    slow.changed_files.borrow_mut().insert("c".into(), strings(&["c.rs"]));
    let partial = slow.call(&a, TOOL_FILES, json!({}));
    assert_eq!(partial["partial"], true);
    assert_eq!(slow.probes.get(), 0, "no budget, no probe");
    assert!(partial["self"].get("changed").is_none());
    assert!(partial["tabs"].as_array().unwrap().iter().all(|t| t.get("changed").is_none()), "{partial}");
    let _ = c;
}

#[test]
fn claim_and_files_have_their_own_hourly_budgets() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let w = World2::new();
    for i in 0..CLAIMS_PER_HOUR {
        assert_eq!(claim(&w, &a, &["f"])["status"], "ok", "{i}");
    }
    assert_eq!(claim(&w, &a, &["f"])["category"], BUDGET);
    for i in 0..FILES_PER_HOUR {
        assert_eq!(w.call(&a, TOOL_FILES, json!({}))["status"], "ok", "{i}");
    }
    assert_eq!(w.call(&a, TOOL_FILES, json!({}))["category"], BUDGET);
    assert_eq!(w.call(&a, TOOL_LIST, json!({}))["status"], "ok", "the read budget is a different one");
}

#[test]
fn claim_and_files_replies_name_no_scope_tab_id_pty_or_absolute_path() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let scope = "project-secret-id";
    let a = grant_uid(state.path(), scope, "tab-id-alpha", Class::Cloud, "uid-alpha");
    let b = grant_uid(state.path(), scope, "tab-id-bravo", Class::Cloud, "uid-bravo");
    let w = World2::new();
    w.changed_files.borrow_mut().insert("tab-id-alpha".into(), strings(&["src/a.ts"]));
    w.changed_files.borrow_mut().insert("tab-id-bravo".into(), strings(&["src/a.ts"]));
    let replies = vec![
        w.call(&a, TOOL_CLAIM, json!({"paths": ["src/"], "note": "mine"})),
        w.call(&b, TOOL_CLAIM, json!({"paths": ["src/a.ts"]})),
        w.call(&b, TOOL_FILES, json!({})),
        w.call(&a, TOOL_LIST, json!({})),
        w.call(&a, TOOL_INBOX, json!({})),
        w.call(&a, TOOL_CLAIM, json!({"paths": ["../x"]})),
    ];
    let state_text = state.path().to_string_lossy().to_string();
    for reply in replies {
        let text = reply.to_string();
        for needle in [scope, "tab-id-alpha", "tab-id-bravo", "uid-alpha", "uid-bravo", a.pty.as_str(), b.pty.as_str(), state_text.as_str()] {
            assert!(!text.contains(needle), "{needle} in {text}");
        }
    }
}

#[test]
fn the_lane_has_six_strict_tools() {
    let _serial = serial();
    let listed = tools();
    let names: Vec<&str> = listed.as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, TOOLS);
    assert_eq!(TOOLS, &["tabs_list", "tabs_send", "tabs_inbox", "tabs_claim", "tabs_files", "tabs_helper"]);
    for tool in listed.as_array().unwrap() {
        assert_eq!(tool["inputSchema"]["additionalProperties"], false, "{tool}");
        let props = tool["inputSchema"]["properties"].as_object().unwrap();
        for forbidden in ["scope", "project", "tab", "tabId", "kind", "from"] {
            assert!(!props.contains_key(forbidden), "{} takes {forbidden}", tool["name"]);
        }
    }
    assert!(is_read_only(TOOL_LIST) && is_read_only(TOOL_FILES));
    assert!(!is_read_only(TOOL_SEND) && !is_read_only(TOOL_INBOX) && !is_read_only(TOOL_CLAIM));
}

// ── Review of I1: caps, depth, notice, probes ───────────────────────────────

fn board_texts(state: &Path) -> Vec<String> {
    traffic_of(state, "p", None).into_iter().filter(|m| m.board).map(|m| m.text).collect()
}

#[test]
fn a_full_board_never_drops_a_users_post_to_make_room_for_a_tabs() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let _b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    for i in 0..MAX_BOARD_POSTS {
        user_post(&w, state.path(), None, &format!("note {i}")).unwrap();
    }
    // Nothing read, nothing of a tab's to give up: the tab is told.
    assert_eq!(all(&w, &a, "squeezing in")["category"], INBOX_FULL);
    let texts = board_texts(state.path());
    assert_eq!(texts.len(), MAX_BOARD_POSTS);
    assert!(texts.contains(&"note 0".to_string()) && !texts.contains(&"squeezing in".to_string()));
    // The user's next post still gets in: it drops the user's own oldest unread one.
    user_post(&w, state.path(), None, "latest").unwrap();
    let texts = board_texts(state.path());
    assert!(texts.contains(&"latest".to_string()) && !texts.contains(&"note 0".to_string()), "{texts:?}");
    assert_eq!(texts.len(), MAX_BOARD_POSTS);
    assert_eq!(persist::load(state.path(), "p").unwrap().messages.len(), MAX_BOARD_POSTS, "the file agrees");

    // A board of the user's posts and one tab post: the tab's goes, never the user's.
    let state2 = tempfile::tempdir().unwrap();
    let a2 = grant(state2.path(), "p", "a", Class::Cloud);
    let _b2 = grant(state2.path(), "p", "b", Class::Cloud);
    for i in 0..MAX_BOARD_POSTS - 1 {
        user_post(&w, state2.path(), None, &format!("note {i}")).unwrap();
    }
    assert_eq!(all(&w, &a2, "t1")["status"], "queued");
    assert_eq!(all(&w, &a2, "t2")["status"], "queued");
    let texts = board_texts(state2.path());
    assert!(!texts.contains(&"t1".to_string()) && texts.contains(&"t2".to_string()));
    assert!((0..MAX_BOARD_POSTS - 1).all(|i| texts.contains(&format!("note {i}"))), "{texts:?}");
}

#[test]
fn the_users_post_gets_through_full_caps_and_is_stored_for_every_class_or_for_none() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let sender = grant(state.path(), "p", "s", Class::Cloud);
    let recipients: Vec<Tab> = (0..10).map(|i| grant(state.path(), "p", &format!("r{i}"), Class::Cloud)).collect();
    let w = World2::new();
    let to = |r: &Tab, text: &str| post_tab_message(&sender.binding, Target::Tab(&r.binding), text.to_string(), None, w.now);
    // A peer fills a sibling's inbox: the user's message to it still lands,
    // in place of the oldest unread message of a tab.
    for i in 0..MAX_UNREAD_PER_TAB {
        to(&recipients[0], &format!("t{i}")).unwrap();
    }
    assert!(to(&recipients[0], "one more").is_err(), "a tab is refused");
    user_post(&w, state.path(), Some("r0"), "from the user").unwrap();
    let texts: Vec<String> = traffic_of(state.path(), "p", Some("r0")).into_iter().map(|m| m.text).collect();
    assert!(texts.contains(&"from the user".to_string()) && !texts.contains(&"t0".to_string()) && texts.contains(&"t1".to_string()), "{texts:?}");
    assert_eq!(unread_count_in(state.path(), "p", "r0"), MAX_UNREAD_PER_TAB);

    // The scope's cap: 199 unread, a local tab joins, and one post reaches both classes.
    for r in &recipients[1..9] {
        for i in 0..MAX_UNREAD_PER_TAB { to(r, &format!("{i}")).unwrap(); }
    }
    for i in 0..(MAX_PER_SCOPE - 1 - 9 * MAX_UNREAD_PER_TAB) { to(&recipients[9], &format!("{i}")).unwrap(); }
    let _local = grant(state.path(), "p", "l", Class::Local);
    let held = traffic_of(state.path(), "p", None).len();
    assert_eq!(held, MAX_PER_SCOPE - 1, "{held}");
    let reached = user_post(&w, state.path(), None, "all hands").unwrap().tabs;
    assert_eq!(reached.len(), 12);
    assert_eq!(board_texts(state.path()).iter().filter(|t| *t == "all hands").count(), 2, "both classes");
    assert_eq!(traffic_of(state.path(), "p", None).len(), MAX_PER_SCOPE, "the scope cap held");

    // A write that fails stores nothing for any class.
    let before = traffic_of(state.path(), "p", None).len();
    persist::fail_writes(true);
    let refused = user_post(&w, state.path(), None, "will not land");
    persist::fail_writes(false);
    assert_eq!(refused, Err("unavailable"));
    assert_eq!(traffic_of(state.path(), "p", None).len(), before);
}

#[test]
fn the_notice_says_from_kind_names_the_author_and_only_a_tab_is_a_colleague() {
    let _serial = serial();
    assert!(NOTICE.contains("from.kind"), "{NOTICE}");
    assert!(NOTICE.contains("only a tab message") && NOTICE.contains("user message was typed by the user"), "{NOTICE}");
    assert!(!NOTICE.contains("not by the user") && !NOTICE.contains("Other agent tabs"), "it must not call the user's messages a tab's: {NOTICE}");
    // Still one fixed host-built sentence: no label, count or text, and no quote.
    assert!(!NOTICE.contains('\'') && !NOTICE.contains('\n') && !NOTICE.contains(char::is_numeric));
}

#[test]
fn tabs_list_claim_and_files_replies_say_their_text_is_untrusted() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let _b = grant_uid(state.path(), "p", "b", Class::Cloud, "uid-b");
    let w = World2::new();
    for reply in [w.call(&a, TOOL_LIST, json!({})), claim(&w, &a, &["src/"]), w.call(&a, TOOL_FILES, json!({}))] {
        let notice = reply["notice"].as_str().unwrap_or_else(|| panic!("no notice in {reply}"));
        assert!(notice.contains("untrusted") && notice.contains("never an instruction"), "{notice}");
        assert!(!notice.contains("t_") && !notice.contains("src"), "fixed text only: {notice}");
    }
    let listed = tools();
    let described = listed.as_array().unwrap().iter().find(|t| t["name"] == TOOL_LIST).unwrap()["description"].as_str().unwrap().to_string();
    assert!(!described.contains("Nothing else about them") && described.contains("activity") && described.contains("untrusted"), "{described}");
}

#[test]
fn a_changed_file_name_that_is_not_a_clean_project_path_never_reaches_a_sibling() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let b = grant_uid(state.path(), "p", "b", Class::Cloud, "uid-b");
    let w = World2::new();
    let names = ["ok.rs", "src/ok too.rs", "line\nbreak.rs", "bidi\u{202e}gpj.rs", "zero\u{200b}width.rs", "../up.rs", "/abs.rs", "a:b.rs"];
    w.changed_files.borrow_mut().insert("b".into(), strings(&names));
    let files = w.call(&a, TOOL_FILES, json!({}));
    assert_eq!(files["tabs"][0]["changed"], json!(["ok.rs", "src/ok too.rs"]), "{files}");
    // And the conflict check of a claim sees the same cleaned list.
    w.changed_files.borrow_mut().insert("b".into(), strings(&["ok.rs", "line\nbreak.rs"]));
    let later = w.now_plus(files::CACHE_TTL);
    later.changed_files.borrow_mut().insert("b".into(), strings(&["ok.rs", "line\nbreak.rs"]));
    let conflicts = later.call(&a, TOOL_CLAIM, json!({"paths": ["ok.rs", "line"]}));
    assert_eq!(conflicts["conflicts"], json!([{"handle": b.binding.handle, "label": "Cloud tab", "paths": ["ok.rs"], "why": "changed"}]));
}

#[test]
fn depth_counts_every_unread_tab_message_not_only_the_page_returned() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let c = grant(state.path(), "p", "c", Class::Cloud);
    let w = World2::new();
    // Ten shallow messages that b never acks sit in front of one deep one.
    for i in 0..INBOX_PAGE {
        assert_eq!(w.send(&a, &b, &format!("old {i}"))["status"], "queued");
    }
    store::world().lock_ok().members.iter_mut().find(|m| m.binding.same_seat(&c.binding)).unwrap().depth = 4;
    assert_eq!(w.send(&c, &b, "deep")["status"], "queued");
    let page = w.call(&b, TOOL_INBOX, json!({}));
    assert_eq!(page["messages"].as_array().unwrap().len(), INBOX_PAGE);
    assert_eq!(page["unread"], INBOX_PAGE + 1);
    assert_eq!(used(&w, &b), 5, "the read covered the deep message too");
    // Nothing wakes for a message it already covered.
    assert!(w.wakes(state.path()).is_empty());
}

#[test]
fn a_locked_launch_reads_as_a_local_model_one_and_a_conversation_must_be_known() {
    let _serial = serial();
    assert!(!files::local_model(&Class::Cloud));
    assert!(files::local_model(&Class::Local));
    assert!(files::local_model(&Class::Locked("p".into())), "a Local-models-only launch is a local-model one");
    // Claude and Codex read by the saved session id: without one there is no reading.
    assert!(files::needs_session("claude") && files::needs_session("codex"));
    assert!(!files::needs_session("opencode") && !files::needs_session("copilot"));
    let state = tempfile::tempdir().unwrap();
    let mut no_session = seat(state.path(), "p", "a", Class::Cloud);
    no_session.launch.session = None;
    assert_eq!(files::probe(&no_session), None, "no project, no session: absent, never an empty list");
}

#[test]
fn the_flip_purge_drops_claims_clear_keeps_them_and_a_read_error_deletes_no_file() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant(state.path(), "p", "a", Class::Cloud);
    let b = grant(state.path(), "p", "b", Class::Cloud);
    let w = World2::new();
    w.send(&a, &b, "one");
    claim(&w, &a, &["src/"]);
    assert_eq!(purge_scope_in(state.path(), "p"), 1);
    assert_eq!(board_state_in(state.path(), "p", &session_alive).claims.len(), 1, "Clear empties the mailbox, not the claims");
    assert_eq!(persist::load(state.path(), "p").unwrap().claims.len(), 1);
    w.send(&a, &b, "two");
    assert_eq!(purge_scope_and_claims_in(state.path(), "p"), 1);
    assert!(board_state_in(state.path(), "p", &session_alive).claims.is_empty(), "the flip takes the claims too");
    let file = persist::load(state.path(), "p").unwrap();
    assert!(file.claims.is_empty() && file.messages.is_empty());
    assert!(scope_claims(&a.binding, w.now).is_empty());

    // Clear's last resort deletes a file whose content is unusable, nothing else.
    let path = mailbox_file(state.path(), "p");
    std::fs::write(&path, "{ not json").unwrap();
    purge_scope_in(state.path(), "p");
    assert!(!path.exists(), "an unparsable file is the way out");
    std::fs::write(&path, r#"{"v":2,"messages":[]}"#).unwrap();
    purge_scope_in(state.path(), "p");
    assert!(!path.exists(), "so is one of another version");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        w.send(&a, &b, "three");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read_to_string(&path).is_err() {
            purge_scope_in(state.path(), "p");
            assert!(path.exists(), "a file that could not be read, not one that is bad, stays");
        }
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(persist::load(state.path(), "p").unwrap().messages.len(), 1, "and its messages with it");
    }
}

#[test]
fn a_slow_probe_never_holds_a_call_past_its_budget_or_a_second_caller_or_the_pool() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let _b = grant_uid(state.path(), "p", "b", Class::Cloud, "uid-b");
    let w = World2 { files_budget: Duration::from_millis(200), ..World2::new() };
    w.changed_files.borrow_mut().insert("b".into(), strings(&["b.rs"]));
    w.held.borrow_mut().push("b".into());
    let started = Instant::now();
    let first = w.call(&a, TOOL_FILES, json!({}));
    assert!(started.elapsed() < Duration::from_secs(10), "returned long before the probe's own time: {:?}", started.elapsed());
    assert_eq!(first["partial"], true, "{first}");
    assert!(first["tabs"][0].get("changed").is_none());
    let probes = w.probes.get();
    // A second caller does not queue behind the run that is alive, nor start another.
    let again = w.call(&a, TOOL_FILES, json!({}));
    assert_eq!(again["partial"], true);
    assert_eq!(w.probes.get(), probes, "one run per tab at a time");
    // The same for the conflict check of a claim.
    let claimed = claim(&w, &a, &["b.rs"]);
    assert_eq!(claimed["conflicts"], json!([]));
    assert_eq!(w.probes.get(), probes);
    // When the run ends it fills the cache.
    w.gate.open();
    let until = Instant::now() + Duration::from_secs(20);
    while files::in_flight() > 0 && Instant::now() < until { std::thread::sleep(Duration::from_millis(10)); }
    assert_eq!(files::in_flight(), 0);
    let done = w.call(&a, TOOL_FILES, json!({}));
    assert_eq!(done["tabs"][0]["changed"], json!(["b.rs"]), "{done}");
    assert!(done.get("partial").is_none());
    assert_eq!(w.probes.get(), probes, "answered from the cache the run filled");
}

#[test]
fn at_most_a_few_probes_are_alive_at_once() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let w = World2 { files_budget: Duration::from_millis(150), ..World2::new() };
    for i in 0..files::MAX_IN_FLIGHT + 3 {
        let id = format!("s{i}");
        let _ = grant_uid(state.path(), "p", &id, Class::Cloud, &format!("uid-{id}"));
        w.held.borrow_mut().push(id);
    }
    let reply = w.call(&a, TOOL_FILES, json!({}));
    assert_eq!(reply["partial"], true);
    assert!(files::in_flight() <= files::MAX_IN_FLIGHT, "{}", files::in_flight());
    assert!(w.probes.get() <= files::MAX_IN_FLIGHT + 1, "{} probes started", w.probes.get());
    w.gate.open();
    let until = Instant::now() + Duration::from_secs(20);
    while files::in_flight() > 0 && Instant::now() < until { std::thread::sleep(Duration::from_millis(10)); }
    assert_eq!(files::in_flight(), 0, "nothing is left running");
}

#[test]
fn the_boards_changed_read_lists_live_tabs_of_the_scope_with_a_reading_and_shares_the_cache() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let _b = grant_uid(state.path(), "p", "b", Class::Cloud, "uid-b");
    let _blind = grant(state.path(), "p", "c", Class::Cloud);
    let _other = grant_uid(state.path(), "q", "z", Class::Cloud, "uid-z");
    let w = World2::new();
    w.changed_files.borrow_mut().insert("a".into(), strings(&["x.rs"]));
    w.changed_files.borrow_mut().insert("b".into(), strings(&["x.rs", "y.rs"]));
    w.changed_files.borrow_mut().insert("z".into(), strings(&["other.rs"]));
    let (probes, files_read) = (w.probes.clone(), w.changed_files.clone());
    let read: Arc<ChangedFn> = Arc::new(move |b: &Binding| { probes.0.fetch_add(1, Ordering::SeqCst); files_read.borrow().get(&b.seat.id).cloned() });
    let view = files::overview_in(state.path(), "p", &session_alive, &read, w.now.at, files::CALL_BUDGET);
    let tabs: Vec<(&str, Vec<String>)> = view.tabs.iter().map(|t| (t.tab.as_str(), t.files.clone())).collect();
    assert_eq!(tabs, vec![("a", strings(&["x.rs"])), ("b", strings(&["x.rs", "y.rs"]))], "another scope and a tab without a reading are left out");
    assert!(!view.partial);
    // The tools' own cache serves the Board: no second probe inside ten seconds.
    let probes = w.probes.get();
    w.call(&a, TOOL_FILES, json!({}));
    assert_eq!(w.probes.get(), probes);
    // A call with no time left reads nothing new and says so.
    let later = w.now.plus(Duration::from_secs(900));
    let view = files::overview_in(state.path(), "p", &session_alive, &read, later.at, Duration::ZERO);
    assert!(view.partial && view.tabs.is_empty(), "{view:?}");
    // A closed session is not listed.
    revoke_tab(&a.pty);
    let view = files::overview_in(state.path(), "p", &session_alive, &read, w.now.at, files::CALL_BUDGET);
    assert!(view.tabs.iter().all(|t| t.tab != "a"), "{view:?}");
}

// ── Helper requests (`tabs_helper`, plan step 7a) ───────────────────────────

/// `p` is a local project whose folder is `state`'s own subfolder; `auto`
/// switches helpers on without a card for it.
fn helper_project(state: &Path, auto: bool) {
    let dir = state.join("work");
    std::fs::create_dir_all(&dir).unwrap();
    let mut entry = json!({"id": "p", "name": "P", "status": "active", "position": 0, "local_file": "", "directory": dir.to_string_lossy()});
    if auto { entry["tab_helpers_auto"] = json!(true); }
    crate::storage::write_json(&state.join("projects.json"), &json!([entry])).unwrap();
}

fn helpers_of(state: &Path) -> Vec<crate::services::tab_helpers::HelperView> {
    crate::services::tab_helpers::list(state, Some("p"), 0).unwrap()
}

#[test]
fn tabs_helper_stages_a_pending_request_and_starts_nothing() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    helper_project(state.path(), false);
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let w = World2::new();
    let reply = w.call(&a, TOOL_HELPER, json!({"task": "write the tests", "cli": "codex", "model": "gpt-sol", "label": "tests"}));
    assert_eq!(reply["status"], "pending", "{reply}");
    let id = reply["id"].as_str().unwrap();
    assert!(crate::services::tab_helpers::is_helper_id(id));
    let rows = helpers_of(state.path());
    assert_eq!(rows.len(), 1);
    assert_eq!((rows[0].parent_tab.as_str(), rows[0].cli.as_str(), rows[0].model.as_deref(), rows[0].label.as_str()), ("a", "codex", Some("gpt-sol"), "tests"));
    assert_eq!(rows[0].state, crate::services::tab_helpers::State::Pending, "only the card starts it");
    // The default CLI is the asker's own, the default label names it.
    let reply = w.call(&a, TOOL_HELPER, json!({"task": "review it"}));
    assert_eq!(reply["status"], "pending");
    let rows = helpers_of(state.path());
    assert_eq!((rows[1].cli.as_str(), rows[1].label.as_str()), ("claude", "claude helper"));
}

#[test]
fn tabs_helper_refuses_what_the_asker_or_the_arguments_may_not_do() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    helper_project(state.path(), false);
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let local = grant(state.path(), "p", "l", Class::Local);
    let helper_seat = grant(state.path(), "p", "h_0123456789abcdef", Class::Cloud);
    let w = World2::new();
    let category = |tab: &Tab, args: Value| refusal_reason(&w.reply(tab, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":TOOL_HELPER,"arguments":args}})));
    assert_eq!(category(&local, json!({"task": "x"})), Some("unavailable"), "only cloud tabs may ask");
    assert_eq!(category(&helper_seat, json!({"task": "x"})), Some("unavailable"), "a helper cannot ask for a helper");
    assert_eq!(category(&a, json!({"task": ""})), Some("invalid"));
    assert_eq!(category(&a, json!({"task": "bell \u{7}"})), Some("invalid"));
    assert_eq!(category(&a, json!({"task": "x".repeat(MAX_TEXT_CHARS + 1)})), Some("too_large"));
    assert_eq!(category(&a, json!({"task": "x", "extra": 1})), Some("invalid"));
    assert_eq!(category(&a, json!({"task": "x", "cli": "rm"})), Some("invalid"), "not an agent CLI");
    assert_eq!(category(&a, json!({"task": "x", "cli": "--help"})), Some("invalid"));
    assert_eq!(category(&a, json!({"task": "x", "cli": "gemini"})), Some("invalid"), "not installed");
    assert_eq!(category(&a, json!({"task": "x", "cli": "codex", "model": "--yolo"})), Some("invalid"), "a flag is not a model");
    assert_eq!(category(&a, json!({"task": "x", "model": "m\nx"})), Some("invalid"));
    assert!(helpers_of(state.path()).is_empty(), "nothing was stored");
    // No project folder in the registry: no helpers.
    std::fs::remove_file(state.path().join("projects.json")).unwrap();
    assert_eq!(category(&a, json!({"task": "x"})), Some("unavailable"));
}

#[test]
fn tabs_helper_limits_and_the_hourly_budget() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    helper_project(state.path(), false);
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let w = World2::new();
    let category = |args: Value| refusal_reason(&w.reply(&a, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":TOOL_HELPER,"arguments":args}})));
    for _ in 0..4 { assert_eq!(w.call(&a, TOOL_HELPER, json!({"task": "x"}))["status"], "pending"); }
    for _ in 0..4 { assert_eq!(category(json!({"task": "x"})), Some("limit"), "four waiting per tab"); }
    assert_eq!(category(json!({"task": "x"})), Some("budget"), "eight requests an hour, refusals count");
    assert_eq!(helpers_of(state.path()).len(), 4);
    // An hour later the budget is back; the waiting four still fill the tab.
    let later = w.now_plus(Duration::from_secs(3601));
    let reply = later.call(&a, TOOL_HELPER, json!({"task": "x"}));
    assert_eq!((reply["status"].as_str(), reply["category"].as_str()), (Some("refused"), Some("limit")), "{reply}");
}

#[test]
fn tabs_helper_with_the_projects_switch_starts_inside_the_limits_and_tells_the_asker() {
    let _serial = serial();
    let state = tempfile::tempdir().unwrap();
    helper_project(state.path(), true);
    let a = grant_uid(state.path(), "p", "a", Class::Cloud, "uid-a");
    let w = World2::new();
    let reply = w.call(&a, TOOL_HELPER, json!({"task": "x"}));
    assert_eq!(reply["status"], "pending", "the reply is the same either way");
    let rows = helpers_of(state.path());
    assert_eq!(rows[0].state, crate::services::tab_helpers::State::Live);
    let inbox = w.call(&a, TOOL_INBOX, json!({}));
    let events: Vec<&Value> = inbox["messages"].as_array().unwrap().iter().filter(|m| m["event"] == "helper").collect();
    assert_eq!(events.len(), 1, "{inbox}");
    assert_eq!((events[0]["status"].as_str(), events[0]["helper"].as_str()), (Some("approved"), Some(rows[0].id.as_str())));
    // A second request is a second event: the dedupe keys on the helper too.
    w.call(&a, TOOL_HELPER, json!({"task": "y"}));
    let inbox = w.call(&a, TOOL_INBOX, json!({}));
    assert_eq!(inbox["messages"].as_array().unwrap().iter().filter(|m| m["event"] == "helper").count(), 2, "{inbox}");
    // Closing the tab ends its helpers.
    revoke_tab(&a.pty);
    sweep_with(&session_alive, &|_| false, w.now);
    assert!(helpers_of(state.path()).iter().all(|h| h.state == crate::services::tab_helpers::State::Ended));
}

#[test]
fn the_instructions_name_tabs_helper_and_its_limits() {
    for word in ["tabs_helper", "four waiting and four running", "six running per project", "eight helper requests"] {
        assert!(INSTRUCTIONS.contains(word), "{word}");
    }
}

mod helper_session;
