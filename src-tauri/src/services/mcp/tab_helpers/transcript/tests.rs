use super::*;
use crate::services::tab_helpers::{self, session, Request};
use app_core::sync::LockExt;
use std::sync::Mutex;

fn serial() -> std::sync::MutexGuard<'static, ()> {
    static SERIAL: Mutex<()> = Mutex::new(());
    SERIAL.lock_ok()
}

const PARENT_UID: &str = "00000000-0000-4000-8000-000000000001";

fn ask(state: &Path, scope: &str, parent: &str, uid: &str, cli: &str, at: u64) -> String {
    let req = Request {
        parent_tab: parent.into(), parent_uid: uid.into(), cli: cli.into(), model: Some("gpt-sol".into()),
        label: "tests".into(), task: "write the tests".into(), cwd: "/proj".into(),
    };
    tab_helpers::request(state, scope, req, true, at).expect("taken").id
}

fn parent_read(entries: &[(&str, i64)]) -> AgentTranscript {
    AgentTranscript {
        available: true,
        version: Some("v1".into()),
        watched: true,
        entries: entries.iter().map(|(kind, at)| TranscriptEntry {
            kind: (*kind).into(),
            text: (*kind).into(),
            at: chrono::DateTime::from_timestamp_millis(*at).map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
            ..TranscriptEntry::default()
        }).collect(),
        ..AgentTranscript::default()
    }
}

fn now() -> u64 {
    crate::clock::now_ms()
}

#[test]
fn a_tab_lists_its_helpers_as_background_agents_in_time_order() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let t0 = now();
    let live = ask(st.path(), "p", "tab-a", PARENT_UID, "codex", t0);
    let over = ask(st.path(), "p", "tab-a", PARENT_UID, "gemini", t0 + 10);
    tab_helpers::end(st.path(), &over, t0 + 20).unwrap();
    // Another tab's helper is not this one's.
    let other = ask(st.path(), "p", "tab-b", "00000000-0000-4000-8000-000000000002", "codex", t0 + 5);
    let known = known(st.path(), Some("p"), PARENT_UID, Source::Window);
    let read = known.apply(parent_read(&[("prompt", t0 as i64 - 1000), ("answer", t0 as i64 + 5_000)]));
    let kinds: Vec<&str> = read.entries.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(kinds, ["prompt", "agent", "agent", "answer"]);
    let agents: Vec<&TranscriptEntry> = read.entries.iter().filter(|e| e.kind == "agent").collect();
    assert!(agents.iter().all(|e| e.helper && e.background));
    assert_eq!(agents[0].subagent.as_deref(), Some(subagent_token(&live).as_str()));
    assert_eq!((agents[0].running, agents[0].finished), (true, false));
    assert_eq!((agents[1].running, agents[1].finished), (false, true));
    assert_eq!(agents[0].role.as_deref(), Some("codex · gpt-sol"));
    assert!(agents.iter().all(|e| e.subagent.as_deref() != Some(subagent_token(&other).as_str())));
    assert_eq!(read.running_agents, 1);
    assert!(!read.watched, "a live helper is no file: the Reader's own clock rereads");
    assert!(read.version.as_deref().unwrap().starts_with("v1+h"));
    tab_helpers::forget_state(st.path());
}

#[test]
fn a_handle_opens_only_a_helper_of_that_tab() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let mine = ask(st.path(), "p", "tab-a", PARENT_UID, "codex", now());
    let theirs = ask(st.path(), "p", "tab-b", "00000000-0000-4000-8000-000000000002", "codex", now());
    let known_a = known(st.path(), Some("p"), PARENT_UID, Source::Window);
    let t = known_a.target(&subagent_token(&mine)).expect("its own helper");
    assert_eq!(t.cmd, "codex");
    assert!(known_a.target(&subagent_token(&theirs)).is_none(), "another tab's helper");
    assert!(known_a.target("0123456789abcdef").is_none(), "an unknown handle");
    // Another project or another tab's uid finds none.
    assert!(known(st.path(), Some("q"), PARENT_UID, Source::Window).is_empty());
    assert!(known(st.path(), Some("p"), "00000000-0000-4000-8000-0000000000ff", Source::Window).target(&subagent_token(&mine)).is_none());
    assert!(known(st.path(), None, PARENT_UID, Source::Window).is_empty());
    assert!(known_a.read(Some("p"), &subagent_token(&theirs), None, 10).is_none());
    assert!(known_a.read(Some("p"), &subagent_token(&mine), None, 10).is_some());
    tab_helpers::forget_state(st.path());
}

#[test]
fn a_changed_helper_state_is_never_answered_unchanged() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let id = ask(st.path(), "p", "tab-a", PARENT_UID, "codex", now());
    let before = known(st.path(), Some("p"), PARENT_UID, Source::Window);
    let version = before.apply(parent_read(&[("prompt", 1)])).version.unwrap();
    assert_eq!(before.inner_version(Some(&version)).as_deref(), Some("v1"), "same helpers: the CLI's own version is passed on");
    tab_helpers::end(st.path(), &id, now()).unwrap();
    let after = known(st.path(), Some("p"), PARENT_UID, Source::Window);
    assert_eq!(after.inner_version(Some(&version)), None, "a helper ended: a full read");
    assert_eq!(after.inner_version(Some("v1")), None, "no helper digest: a full read");
    assert_eq!(after.inner_version(None), None);
    tab_helpers::forget_state(st.path());
}

#[test]
fn an_older_helper_of_a_cut_reading_is_listed_apart() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let t0 = now();
    let id = ask(st.path(), "p", "tab-a", PARENT_UID, "codex", t0);
    let read = || {
        let mut cut = parent_read(&[("answer", t0 as i64 + 1_000)]);
        cut.truncated = true;
        known(st.path(), Some("p"), PARENT_UID, Source::Window).apply(cut)
    };
    let live = read();
    assert_eq!(live.entries.iter().filter(|e| e.kind == "agent").count(), 0);
    assert_eq!(live.agents_before.iter().map(|e| (e.running, e.finished)).collect::<Vec<_>>(), vec![(true, false)]);
    assert_eq!(live.running_agents, 1, "it is still at work");
    tab_helpers::end(st.path(), &id, now()).unwrap();
    let over = read();
    assert_eq!(over.agents_before.iter().map(|e| (e.running, e.finished)).collect::<Vec<_>>(), vec![(false, true)]);
    assert_eq!(over.running_agents, 0);
    tab_helpers::forget_state(st.path());
}

#[test]
fn an_unavailable_reading_gets_no_helpers() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    ask(st.path(), "p", "tab-a", PARENT_UID, "codex", now());
    let known = known(st.path(), Some("p"), PARENT_UID, Source::Window);
    let read = known.apply(AgentTranscript::unavailable("no_session"));
    assert!(!read.available && read.entries.is_empty() && read.running_agents == 0);
    tab_helpers::forget_state(st.path());
}

#[test]
fn a_process_without_the_window_reads_every_helper_as_over() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    ask(st.path(), "p", "tab-a", PARENT_UID, "codex", now());
    let stored = known(st.path(), Some("p"), PARENT_UID, Source::Stored);
    let read = stored.apply(parent_read(&[("prompt", 1)]));
    let helper = read.entries.iter().find(|e| e.helper).expect("listed");
    assert!(helper.finished && !helper.running);
    assert_eq!(read.running_agents, 0);
    assert!(read.watched, "no live helper: the CLI's own watch stands");
    tab_helpers::forget_state(st.path());
}

#[test]
fn a_helper_is_no_saved_tab_and_no_pending_request_is_listed() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let req = Request {
        parent_tab: "tab-a".into(), parent_uid: PARENT_UID.into(), cli: "codex".into(), model: None,
        label: "tests".into(), task: "wait".into(), cwd: "/proj".into(),
    };
    tab_helpers::request(st.path(), "p", req, false, now()).expect("pending");
    assert!(known(st.path(), Some("p"), PARENT_UID, Source::Window).is_empty(), "a pending request is no session yet");
    assert!(session::live_in(st.path(), "p").is_empty());
    assert!(!st.path().join("sessions").join("terminals.json").exists());
    tab_helpers::forget_state(st.path());
}

#[test]
fn a_live_helper_waiting_on_the_user_says_so_on_its_entry_and_changes_the_version() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    let t0 = now();
    let waiting = ask(st.path(), "p", "tab-a", PARENT_UID, "codex", t0);
    let quiet = ask(st.path(), "p", "tab-a", PARENT_UID, "gemini", t0 + 10);
    let over = ask(st.path(), "p", "tab-a", PARENT_UID, "codex", t0 + 20);
    tab_helpers::end(st.path(), &over, t0 + 30).unwrap();
    // The reading belongs to the first helper's uid; the ended one is "waiting" by its uid too.
    let uids: Vec<(String, String)> = tab_helpers::of_parent(st.path(), "p", PARENT_UID, t0 + 40).unwrap()
        .into_iter().map(|(h, _)| (h.id, h.uid)).collect();
    let uid = |id: &str| uids.iter().find(|(i, _)| i == id).unwrap().1.clone();
    let (waiting_uid, over_uid) = (uid(&waiting), uid(&over));
    let waits = |u: &str| u == waiting_uid || u == over_uid;
    let known = known_with(st.path(), Some("p"), PARENT_UID, Source::Window, &waits);
    let read = known.apply(parent_read(&[("prompt", t0 as i64 - 1000)]));
    let entry = |id: &str| read.entries.iter().find(|e| e.subagent.as_deref() == Some(subagent_token(id).as_str())).unwrap();
    assert!(entry(&waiting).decision, "it waits on the user");
    assert!(!entry(&quiet).decision, "no reading, no mark");
    assert!(!entry(&over).decision, "an ended helper waits for nothing");
    assert!(serde_json::to_value(entry(&quiet)).unwrap().get("decision").is_none());
    // A change of the reading is a different version: never answered `unchanged`.
    let version = read.version.clone().unwrap();
    let answered = known_with(st.path(), Some("p"), PARENT_UID, Source::Window, &|_: &str| false);
    assert_eq!(known.inner_version(Some(&version)).as_deref(), Some("v1"));
    assert_eq!(answered.inner_version(Some(&version)), None, "the helper was answered: a full read");
    tab_helpers::forget_state(st.path());
}

#[test]
fn a_process_without_the_window_marks_no_helper_waiting() {
    let _s = serial();
    let st = tempfile::tempdir().unwrap();
    ask(st.path(), "p", "tab-a", PARENT_UID, "codex", now());
    let stored = known_with(st.path(), Some("p"), PARENT_UID, Source::Stored, &|_: &str| true);
    let read = stored.apply(parent_read(&[("prompt", 1)]));
    assert!(read.entries.iter().filter(|e| e.helper).all(|e| !e.decision), "every helper is over there");
    tab_helpers::forget_state(st.path());
}
