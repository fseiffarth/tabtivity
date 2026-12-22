//! Helper sessions in the lane (plan section 7, step 7b): identity at spawn,
//! the task and the notices both ways, the round bound, the `done` and
//! `failed` events and ending with the asker.

use super::*;
use crate::services::tab_helpers::{self, session};
use std::collections::HashMap;

const UID: &str = "00000000-0000-4000-8000-0000000000aa";

fn pty_opts(scope: &str, id: &str, cmd: &str, uid: &str) -> crate::terminal::PtyOptions {
    crate::terminal::PtyOptions {
        login: None, assistant: None, cmd: cmd.to_string(), args: Vec::new(), project_id: Some(scope.to_string()),
        env: HashMap::from([(crate::app_env!("TAB_UID").to_string(), uid.to_string())]), id: id.to_string(), cwd: "/proj".into(),
        cols: 80, rows: 24, local_only: false, sandbox: false, agent: true, remote_host_id: None, tmux_session: None, tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None, local_model: false, local_runtime: None, schedule_target_id: None,
        host_session: false, api_key: None, mux_wrapped: false, mcp_mark: None,
    }
}

/// A live helper of tab `parent` in scope `p`, and its record's uid.
fn live_helper(state: &Path, parent: &str, cli: &str) -> (String, String) {
    let req = tab_helpers::Request {
        parent_tab: parent.into(), parent_uid: "00000000-0000-4000-8000-000000000001".into(), cli: cli.into(), model: Some("gpt-sol".into()),
        label: "tests".into(), task: "write the tests".into(), cwd: "/proj".into(),
    };
    let taken = tab_helpers::request(state, "p", req, true, crate::clock::now_ms()).expect("taken");
    let uid = session::live_in(state, "p").into_iter().find(|l| l.helper.id == taken.id).expect("live").helper.uid;
    (taken.id, uid)
}

/// A helper's seat, enrolled under a live session.
fn grant_helper(state: &Path, helper: &str, parent: &str, class: Class) -> Tab {
    let mut binding = seat(state, "p", helper, class);
    binding.helper_of = Some(parent.to_string());
    let pty = format!("p:{helper}");
    let (_, session) = test_session_tabs(&pty, binding.clone());
    Tab { binding, session, pty }
}

fn tick(state: &Path, now: Now, states: &HashMap<String, &'static str>) -> HelperTick {
    let mark = |_: &str| {};
    helper::tick_in(state, "p", now, &session_alive, &|uid| states.get(uid).copied(), &mark, &|_| true, &|_| true)
}

fn inbox(w: &World2, tab: &Tab) -> Vec<Value> {
    w.call(tab, TOOL_INBOX, json!({}))["messages"].as_array().cloned().unwrap_or_default()
}

fn cleanup(state: &Path, tabs: &[&Tab]) {
    for tab in tabs { revoke_tab(&tab.pty); }
    store::forget_state(state);
    tab_helpers::forget_state(state);
}

#[test]
fn a_helper_spawn_is_bound_by_the_record_never_by_a_saved_tab() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let (id, uid) = live_helper(st.path(), "tab-a", "codex");
    let ok = pty_opts("p", &session::pty_id("p", &id), "codex", &uid);
    let b = helper::binding_for_spawn(st.path(), &ok).expect("bound");
    assert_eq!((b.seat.id.as_str(), b.seat.scope.as_str(), b.helper_of.as_deref(), b.class.clone()), (id.as_str(), "p", Some("tab-a"), Class::Cloud));
    assert_eq!(b.launch.uid.as_deref(), Some(uid.as_str()));
    // The same spawn through the cockpit's lookup (a saved tab) finds nothing.
    assert!(cockpit_mcp::binding_for_spawn(st.path(), &ok).is_none());
    assert!(binding_for_spawn(st.path(), &ok).is_some(), "the tabs lane's lookup falls back to the helper record");
    // Every part of the spawn must be the one the host built.
    let refused = |mutate: &dyn Fn(&mut crate::terminal::PtyOptions)| {
        let mut o = ok.clone();
        mutate(&mut o);
        helper::binding_for_spawn(st.path(), &o).is_none()
    };
    assert!(refused(&|o| o.env.insert(crate::app_env!("TAB_UID").to_string(), "00000000-0000-4000-8000-0000000000bb".into()).map(|_| ()).unwrap_or(())), "another uid");
    assert!(refused(&|o| o.project_id = Some("q".into())), "another project");
    assert!(refused(&|o| o.id = "p:tab-x".into()), "another pty id: a tab cannot take a helper's uid");
    assert!(refused(&|o| o.cmd = "claude".into()), "another CLI");
    assert!(refused(&|o| o.sandbox = true), "a container");
    assert!(refused(&|o| o.local_model = true), "another class");
    assert!(refused(&|o| o.env.insert(crate::services::agent_privacy::STAMP_ENV.to_string(), "p".into()).map(|_| ()).unwrap_or(())), "a locked launch");
    assert!(refused(&|o| o.tmux_attach = Some("x".into())));
    assert!(refused(&|o| o.agent = false));
    // It is no saved tab: nothing is written to the session's tab layout, and no tab has its id.
    assert!(!crate::services::mobile_control::headless::session_file(st.path(), "p").exists());
    assert!(crate::services::workspace::read_tab_in(&crate::services::mobile_control::headless::session_file(st.path(), "p"), &id, || Ok(())).is_err());
    assert!(st.path().join("sessions").join(crate::storage::project_key("p")).join(tab_helpers::FILE_NAME).exists(), "its record is helpers.json's");
    // Ended, it binds nothing.
    tab_helpers::end(st.path(), &id, 1).unwrap();
    assert!(helper::binding_for_spawn(st.path(), &ok).is_none());
    tab_helpers::forget_state(st.path());
}

#[test]
fn a_helper_reaches_its_asker_alone_and_only_its_asker_reaches_it() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let (a, z) = (grant(st.path(), "p", "tab-a", Class::Cloud), grant(st.path(), "p", "tab-z", Class::Cloud));
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let (id2, _) = live_helper(st.path(), "tab-z", "codex");
    let (h, h2) = (grant_helper(st.path(), &id, "tab-a", Class::Cloud), grant_helper(st.path(), &id2, "tab-z", Class::Cloud));
    let w = World2::new();
    // The asker lists its helper beside its siblings, marked helperOf; another tab sees nobody's helper.
    let listed = w.call(&a, TOOL_LIST, json!({}));
    let rows = listed["tabs"].as_array().unwrap();
    assert_eq!(rows.len(), 2, "tab-z and its own helper: {listed}");
    let mine = rows.iter().find(|r| r["handle"] == h.binding.handle.as_str()).expect("its helper");
    assert_eq!(mine["helperOf"], a.binding.handle.as_str());
    assert!(!rows.iter().any(|r| r["handle"] == h2.binding.handle.as_str()), "another tab's helper is not listed");
    assert!(rows.iter().find(|r| r["handle"] == z.binding.handle.as_str()).unwrap().get("helperOf").is_none());
    // The helper lists its asker alone and knows whose it is.
    let theirs = w.call(&h, TOOL_LIST, json!({}));
    assert_eq!(theirs["tabs"].as_array().unwrap().len(), 1, "{theirs} vs a={} z={} h2={}", a.binding.handle, z.binding.handle, h2.binding.handle);
    assert_eq!(theirs["tabs"][0]["handle"], a.binding.handle.as_str());
    assert_eq!(theirs["self"]["helperOf"], a.binding.handle.as_str());
    // It cannot message another tab or another helper, and the refusal is the unknown handle's, byte for byte.
    let unknown = w.call(&h, TOOL_SEND, json!({"to": "t_0000000000000000", "text": "x"}));
    for other in [&z, &h2] {
        assert_eq!(w.call(&h, TOOL_SEND, json!({"to": other.binding.handle, "text": "x"})), unknown, "{:?}", other.binding.handle);
    }
    assert_eq!(unknown["category"], "not_found");
    // And nobody but its asker can message it.
    assert_eq!(w.call(&z, TOOL_SEND, json!({"to": h.binding.handle, "text": "x"})), unknown);
    // No board for a helper: neither posting nor reading.
    assert_eq!(w.call(&h, TOOL_SEND, json!({"to": "all", "text": "hi"}))["category"], "invalid");
    w.call(&a, TOOL_SEND, json!({"to": "all", "text": "a board post"}));
    assert!(inbox(&w, &h).is_empty(), "a helper reads no board post");
    assert_eq!(inbox(&w, &z).iter().filter(|r| r["board"] == true).count(), 1);
    // No claims, file reads or helpers of its own.
    for tool in [TOOL_CLAIM, TOOL_FILES, TOOL_HELPER] {
        let args = if tool == TOOL_CLAIM { json!({"paths": ["a"]}) } else if tool == TOOL_HELPER { json!({"task": "x"}) } else { json!({}) };
        assert_eq!(w.call(&h, tool, args)["category"], "unavailable", "{tool}");
    }
    // No identifier of the project reaches the helper.
    let text = theirs.to_string();
    assert!(!text.contains(st.path().to_str().unwrap()) && !text.contains("/proj") && !text.contains(UID), "{text}");
    cleanup(st.path(), &[&a, &z, &h, &h2]);
}

#[test]
fn the_task_is_stored_once_for_a_session_that_enrolled_in_the_askers_scope_and_class() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let w = World2::new();
    let none = HashMap::new();
    // Not enrolled yet: nothing is stored or typed, and no draft exists anywhere.
    assert_eq!(tick(st.path(), w.now, &none), HelperTick::default());
    assert!(traffic_in(st.path(), "p", None).unwrap().iter().all(|m| m.kind != Kind::Tab));
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let first = tick(st.path(), w.now, &none);
    assert_eq!(first.deliveries, vec![HelperDelivery { tab: id.clone(), helper: true }], "the helper is told, by the fixed notice");
    let rows = inbox(&w, &h);
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!((rows[0]["from"]["kind"].as_str(), rows[0]["text"].as_str()), (Some("tab"), Some("write the tests")));
    assert_eq!(rows[0]["from"]["handle"], a.binding.handle.as_str());
    // A second pass stores nothing more.
    tick(st.path(), w.now, &none);
    assert_eq!(traffic_in(st.path(), "p", None).unwrap().iter().filter(|m| m.kind == Kind::Tab).count(), 1);
    cleanup(st.path(), &[&a, &h]);
}

/// Two browser pages on one daemon: the page without the helper's terminal
/// runs passes too, and must leave the helper's notice for the one that has it.
#[test]
fn only_the_client_that_runs_a_helper_claims_its_notice_and_once() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let now = World2::new().now;
    let pass = |mine: bool| helper::tick_in(st.path(), "p", now, &session_alive, &|_| None, &|_| {}, &|_| true, &|_| mine);
    assert!(pass(false).deliveries.is_empty(), "the other page claims nothing for a pane it lacks");
    assert_eq!(pass(true).deliveries, vec![HelperDelivery { tab: id.clone(), helper: true }]);
    assert!(pass(true).deliveries.is_empty() && pass(false).deliveries.is_empty(), "claimed once");
    cleanup(st.path(), &[&a, &h]);
}

#[test]
fn a_helper_that_enrolled_in_the_wrong_class_gets_nothing_and_the_asker_hears_failed() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Local);
    let w = World2::new();
    let out = tick(st.path(), w.now, &HashMap::new());
    assert!(out.deliveries.is_empty());
    assert!(traffic_in(st.path(), "p", None).unwrap().iter().all(|m| m.kind != Kind::Tab), "the task reached nobody");
    assert!(session::live_in(st.path(), "p").is_empty(), "the helper ended");
    let rows = inbox(&w, &a);
    assert!(rows.iter().any(|r| r["event"] == "helper" && r["status"] == "failed" && r["helper"] == id.as_str()), "{rows:?}");
    cleanup(st.path(), &[&a, &h]);
}

#[test]
fn a_helper_that_never_enrols_fails_after_a_wait() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let w = World2::new();
    tick(st.path(), w.now, &HashMap::new());
    assert_eq!(session::live_in(st.path(), "p").len(), 1, "still within the wait");
    tick(st.path(), w.now.plus(Duration::from_millis(helper::ENROL_WAIT_MS + 5_000)), &HashMap::new());
    assert!(session::live_in(st.path(), "p").is_empty());
    assert!(inbox(&w, &a).iter().any(|r| r["status"] == "failed" && r["helper"] == id.as_str()));
    cleanup(st.path(), &[&a]);
}

/// The asker -> helper -> asker chain, with the project's wake switched off (no
/// `wake_claims_in` runs): every host delivery keeps depth, so it ends at the round bound.
#[test]
fn a_chain_between_a_tab_and_its_helper_stops_at_six_hops_with_the_wake_off() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let w = World2::new();
    let none = HashMap::new();
    let mut deliveries = Vec::new();
    for _ in 0..20 {
        let out = tick(st.path(), w.now, &none);
        let Some(next) = out.deliveries.first().cloned() else { break };
        deliveries.push(next.clone());
        // The notice is typed, the tab reads, and answers the other side.
        let (reader, other) = if next.helper { (&h, &a) } else { (&a, &h) };
        assert_eq!(w.call(reader, TOOL_INBOX, json!({}))["status"], "ok");
        assert_eq!(w.call(reader, TOOL_SEND, json!({"to": other.binding.handle, "text": "next"}))["status"], "queued");
    }
    assert_eq!(deliveries.len(), usize::from(MAX_ROUNDS), "{deliveries:?}");
    assert!(deliveries.iter().enumerate().all(|(i, d)| d.helper == (i % 2 == 0)), "alternating, helper first");
    // The wake never claimed any of it (it is off here and skips helper pairs anyway).
    assert!(w.wakes(st.path()).is_empty());
    // The bound does not move on its own: another pass claims nothing.
    assert!(tick(st.path(), w.now, &none).deliveries.is_empty());
    // A person typing into the asker starts the rounds over; the bound is the user's alone.
    human_input(&a.pty);
    w.call(&a, TOOL_SEND, json!({"to": h.binding.handle, "text": "again"}));
    assert_eq!(tick(st.path(), w.now, &none).deliveries, vec![HelperDelivery { tab: id.clone(), helper: true }]);
    cleanup(st.path(), &[&a, &h]);
}

#[test]
fn stop_holds_helper_deliveries_and_a_notice_out_is_never_doubled() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let w = World2::new();
    let none = HashMap::new();
    set_hold(st.path(), "p", true);
    assert!(tick(st.path(), w.now, &none).deliveries.is_empty(), "held: the task is stored, no notice is claimed");
    assert_eq!(traffic_in(st.path(), "p", None).unwrap().iter().filter(|m| m.kind == Kind::Tab).count(), 1);
    set_hold(st.path(), "p", false);
    assert_eq!(tick(st.path(), w.now, &none).deliveries.len(), 1);
    assert!(tick(st.path(), w.now, &none).deliveries.is_empty(), "one notice out per tab until it reads");
    cleanup(st.path(), &[&a, &h]);
}

#[test]
fn the_asker_hears_done_once_per_turn_and_a_helper_that_never_worked_reports_nothing() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, uid) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let w = World2::new();
    let done = |rows: &[Value]| rows.iter().filter(|r| r["event"] == "helper" && r["status"] == "done").count();
    let mut states = HashMap::from([(uid.clone(), "done")]);
    tick(st.path(), w.now, &states);
    assert_eq!(done(&inbox(&w, &a)), 0, "no turn yet");
    states.insert(uid.clone(), "working");
    tick(st.path(), w.now, &states);
    states.insert(uid.clone(), "done");
    tick(st.path(), w.now, &states);
    tick(st.path(), w.now, &states);
    let rows = inbox(&w, &a);
    assert_eq!(done(&rows), 1, "{rows:?}");
    let event = rows.iter().find(|r| r["status"] == "done").unwrap();
    assert_eq!(event["tab"], h.binding.handle.as_str(), "the helper as the asker lists it");
    assert!(event["label"].is_string());
    assert_eq!(saved_label(&h.binding), "tests", "a helper's label is the one it was asked for with");
    assert!(event.get("text").is_none(), "an event is fields, no prose");
    cleanup(st.path(), &[&a, &h]);
}

#[test]
fn closing_the_asker_ends_its_helpers_and_their_launch_goes() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, uid) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    assert!(session::launch(st.path(), &id).is_ok());
    revoke_tab(&a.pty);
    assert!(sweep_with(&session_alive, &|_| false, Now::real()), "the asker left the layout");
    assert!(session::live_by_uid(st.path(), &uid).is_none(), "it binds nothing any more");
    assert_eq!(session::launch(st.path(), &id), Err("not_found"), "the window's reconcile unmounts it");
    // A respawn (the tab still in the layout) keeps them.
    let b = grant(st.path(), "p", "tab-b", Class::Cloud);
    let (id2, _) = live_helper(st.path(), "tab-b", "codex");
    revoke_tab(&b.pty);
    sweep_with(&session_alive, &|_| true, Now::real());
    assert!(session::launch(st.path(), &id2).is_ok());
    cleanup(st.path(), &[&a, &b, &h]);
}

/// The sweep that ends a closed asker's helpers runs at the asker's PTY exit and
/// reads the layout then. An asker whose CLI exited while its tab stayed (read as
/// a respawn) and was closed later has no exit left to run it: the host's pass
/// ends its helpers when the saved tab is gone from the layout, and keeps them
/// while it is still there.
#[test]
fn a_helper_whose_asker_left_the_layout_after_it_exited_ends_at_the_next_pass() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, uid) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let w = World2::new();
    revoke_tab(&a.pty);
    sweep_with(&session_alive, &|_| true, w.now);
    let mark = |_: &str| {};
    let pass = |exists: &dyn Fn(&str) -> bool| helper::tick_in(st.path(), "p", w.now, &session_alive, &|_| None, &mark, exists, &|_| true);
    pass(&|_| true);
    assert!(session::live_by_uid(st.path(), &uid).is_some(), "the asker's tab is still in the layout: it may come back");
    pass(&|tab| tab != "tab-a");
    assert!(session::live_by_uid(st.path(), &uid).is_none(), "the asker's tab is gone: its helper ends");
    assert!(session::live_in(st.path(), "p").is_empty(), "the window unmounts its pane");
    cleanup(st.path(), &[&a, &h]);
}

/// A post to every tab leaves each reader the hook marker. A helper reads no
/// board (it works for its asker), so a hint to read its inbox would only cost
/// it a call: its asker's post marks the asker's siblings, never its helpers.
#[test]
fn a_board_post_leaves_no_hint_for_a_helper_that_cannot_read_it() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let (a, z) = (grant(st.path(), "p", "tab-a", Class::Cloud), grant(st.path(), "p", "tab-z", Class::Cloud));
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let w = World2::new();
    let sent = w.call(&a, TOOL_SEND, json!({"to": "all", "text": "heads up"}));
    assert_eq!(sent["status"], "queued", "{sent}");
    assert_eq!(*w.marks.borrow(), vec![z.pty.clone()], "the sibling is marked, its own helper is not");
    assert!(inbox(&w, &h).is_empty());
    cleanup(st.path(), &[&a, &z, &h]);
}

#[test]
fn a_helper_whose_process_ended_ends_with_it() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let w = World2::new();
    tick(st.path(), w.now, &HashMap::new());
    revoke_tab(&h.pty);
    sweep_with(&session_alive, &|_| true, w.now);
    tick(st.path(), w.now, &HashMap::new());
    assert!(session::live_in(st.path(), "p").is_empty(), "the window unmounts its pane");
    cleanup(st.path(), &[&a, &h]);
}

#[test]
fn a_launch_is_built_from_the_record_and_adds_no_mode_flag() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    for (cli, session_arg) in [("codex", false), ("claude", true)] {
        let (id, uid) = live_helper(st.path(), "tab-a", cli);
        let l = session::launch(st.path(), &id).unwrap();
        assert_eq!((l.cmd.as_str(), l.cwd.as_str(), l.pty_id.as_str()), (cli, "/proj", format!("p:{id}").as_str()));
        assert_eq!(l.env, HashMap::from([(crate::app_env!("TAB_UID").to_string(), uid.clone())]));
        let mut expected: Vec<String> = Vec::new();
        if session_arg { expected.extend(["--session-id".to_string(), uid.clone()]); }
        expected.extend(["--model".to_string(), "gpt-sol".to_string()]);
        assert_eq!(l.args, expected);
        let joined = l.args.join(" ");
        for flag in ["permission", "dangerously", "yolo", "full-auto", "sandbox", "bypass"] {
            assert!(!joined.contains(flag), "{flag} in {joined}");
        }
        tab_helpers::end(st.path(), &id, 1).unwrap();
        assert_eq!(session::launch(st.path(), &id), Err("not_found"));
    }
    tab_helpers::forget_state(st.path());
}

#[test]
fn the_users_post_and_the_wake_never_reach_a_helper() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let a = grant(st.path(), "p", "tab-a", Class::Cloud);
    let (id, _) = live_helper(st.path(), "tab-a", "codex");
    let h = grant_helper(st.path(), &id, "tab-a", Class::Cloud);
    let w = World2::new();
    let posted = post_user(st.path(), "p", None, "stop editing", w.now, &session_alive).unwrap();
    assert_eq!(posted.tabs, vec!["tab-a".to_string()], "the helper is not a recipient: {posted:?}");
    assert_eq!(post_user(st.path(), "p", Some(&id), "hello", w.now, &session_alive), Err("not_found"));
    assert!(inbox(&w, &h).is_empty());
    // A helper's message to its asker is not an idle wake's either.
    tick(st.path(), w.now, &HashMap::new());
    w.call(&h, TOOL_SEND, json!({"to": a.binding.handle, "text": "done"}));
    assert!(w.wakes(st.path()).is_empty());
    cleanup(st.path(), &[&a, &h]);
}
