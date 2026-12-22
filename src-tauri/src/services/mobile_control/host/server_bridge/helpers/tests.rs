use super::*;
use crate::services::mobile_control::scheduler::{Runner, SessionProbe, Submission};

#[derive(Default)]
struct World {
    probe: Mutex<Option<SessionProbe>>,
    screen: Mutex<String>,
    typed: Mutex<Vec<(String, String)>>,
    killed: Mutex<Vec<String>>,
    launched: Mutex<Vec<PtyOptions>>,
    ended: Mutex<Vec<String>>,
}

impl Runner for World {
    fn probe(&self, _tmux: &str) -> Option<SessionProbe> {
        *self.probe.lock_ok()
    }
    fn deliver(&self, tmux: &str, submissions: &[Submission]) -> Result<(), String> {
        self.typed.lock_ok().push((tmux.into(), submissions.iter().map(|s| s.text.clone()).collect()));
        Ok(())
    }
    fn kill(&self, tmux: &str) -> Result<(), String> {
        self.killed.lock_ok().push(tmux.into());
        Ok(())
    }
    fn screen(&self, _tmux: &str) -> Option<String> {
        Some(self.screen.lock_ok().clone())
    }
}

fn seams_of(state: &FsPath, world: &Arc<World>, fails: bool) -> Seams {
    let (launched, ended) = (world.clone(), world.clone());
    Seams {
        state_dir: state.to_path_buf(),
        runner: world.clone(),
        launch: Arc::new(move |opts| {
            launched.launched.lock_ok().push(opts);
            Box::pin(async move { if fails { Err("no such program".into()) } else { Ok(()) } })
        }),
        end: Arc::new(move |pty| {
            ended.ended.lock_ok().push(pty);
            Box::pin(async {})
        }),
    }
}

/// A live helper of a tab that is still in the scope's layout.
fn live_helper(state: &FsPath) -> String {
    let file = headless::session_file(state, "p");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, json!({ "tabLayout": [{ "key": "k", "id": "tab-a", "label": "A", "cmd": "claude", "cwd": "", "kind": "agent" }] }).to_string()).unwrap();
    let request = tab_helpers::Request {
        parent_tab: "tab-a".into(), parent_uid: "00000000-0000-4000-8000-000000000001".into(), cli: "codex".into(), model: None,
        label: "tests".into(), task: "write the tests".into(), cwd: state.to_string_lossy().into_owned(),
    };
    tab_helpers::request(state, "p", request, true, crate::clock::now_ms()).expect("taken").id
}

#[tokio::test]
async fn a_live_helper_is_started_once_with_no_page_and_ended_with_its_record() {
    let state = tempfile::tempdir().unwrap();
    let id = live_helper(state.path());
    let world = Arc::new(World::default());
    let (seams, mut runs) = (seams_of(state.path(), &world, false), Runs::default());
    step(&seams, &mut runs).await;
    step(&seams, &mut runs).await;
    let tmux = session::tmux_name("p", &id);
    {
        let launched = world.launched.lock_ok();
        assert_eq!(launched.len(), 1, "started once");
        let opts = &launched[0];
        assert_eq!((opts.id.as_str(), opts.tmux_session.as_deref(), opts.project_id.as_deref()), (session::pty_id("p", &id).as_str(), Some(tmux.as_str()), Some("p")));
        assert!(opts.agent && !opts.host_session && !opts.user_started && opts.login.is_none() && opts.api_key.is_none());
        assert!(!opts.args.iter().any(|arg| arg.contains("write the tests")), "the task is never on the command line");
    }
    assert!(world.ended.lock_ok().is_empty());
    tab_helpers::end(state.path(), &id, crate::clock::now_ms()).unwrap();
    step(&seams, &mut runs).await;
    assert_eq!(*world.ended.lock_ok(), vec![session::pty_id("p", &id)]);
    assert_eq!(*world.killed.lock_ok(), vec![tmux]);
    tab_helpers::forget_state(state.path());
}

#[tokio::test]
async fn a_helper_that_cannot_start_ends() {
    let state = tempfile::tempdir().unwrap();
    let id = live_helper(state.path());
    let world = Arc::new(World::default());
    let (seams, mut runs) = (seams_of(state.path(), &world, true), Runs::default());
    step(&seams, &mut runs).await;
    assert!(session::live_in(state.path(), "p").iter().all(|live| live.helper.id != id));
    step(&seams, &mut runs).await;
    assert_eq!(world.launched.lock_ok().len(), 1, "not started again");
    tab_helpers::forget_state(state.path());
}

#[tokio::test]
async fn nothing_starts_while_ai_is_off() {
    let state = tempfile::tempdir().unwrap();
    live_helper(state.path());
    std::fs::write(state.path().join("settings.json"), r#"{"ai_off":true}"#).unwrap();
    assert!(crate::services::ai_switch::is_off_at(&state.path().join("settings.json")));
    let world = Arc::new(World::default());
    step(&seams_of(state.path(), &world, false), &mut Runs::default()).await;
    assert!(world.launched.lock_ok().is_empty());
    tab_helpers::forget_state(state.path());
}

#[tokio::test]
async fn the_notice_waits_for_an_idle_pane_and_never_answers_a_dialog() {
    let state = tempfile::tempdir().unwrap();
    let id = live_helper(state.path());
    let world = Arc::new(World::default());
    let (seams, mut runs) = (seams_of(state.path(), &world, false), Runs::default());
    step(&seams, &mut runs).await;
    runs.owed.insert(id.clone());
    let now = crate::clock::now_secs();
    *world.probe.lock_ok() = Some(SessionProbe { created: now - 100, activity: now });
    step(&seams, &mut runs).await;
    assert!(world.typed.lock_ok().is_empty(), "the pane still paints");
    *world.probe.lock_ok() = Some(SessionProbe { created: now - 100, activity: now - 60 });
    *world.screen.lock_ok() = "Do you trust this folder?\n│ ❯ 1. Yes, proceed\n│   2. No".into();
    step(&seams, &mut runs).await;
    assert!(world.typed.lock_ok().is_empty(), "an Enter would answer it");
    *world.screen.lock_ok() = "› Ask anything\n".into();
    step(&seams, &mut runs).await;
    assert_eq!(*world.typed.lock_ok(), vec![(session::tmux_name("p", &id), tabs_mcp::NOTICE.to_string())]);
    step(&seams, &mut runs).await;
    assert_eq!(world.typed.lock_ok().len(), 1, "typed once");
    tab_helpers::forget_state(state.path());
}

#[test]
fn a_choice_is_told_from_a_composer() {
    for asks in ["❯ 1. Yes", "  › 2) Skip", "│ > Yes, I trust it", "● 1. Sign in"] {
        assert!(asks_on_screen(asks), "{asks}");
    }
    for fine in ["❯ ", "> Try \"fix the tests\"", "1. a plain list", "› Ask Codex", "● Done. 3 files changed"] {
        assert!(!asks_on_screen(fine), "{fine}");
    }
}

#[test]
fn only_a_helpers_own_ids_and_sessions_are_named_as_such() {
    let id = "h_0123456789abcdef";
    assert!(session::is_pty_id(&session::pty_id("p", id)) && !session::is_pty_id("p:claude-1") && !session::is_pty_id(id));
    let name = session::tmux_name("p", id);
    assert!(session::is_tmux_name(&name), "{name}");
    assert!(!session::is_tmux_name(&crate::services::workspace::mint_tmux_session("p", "agent")));
    assert!(!session::is_tmux_name("mine--helper-0123456789abcdef"), "not a session of this app");
}
