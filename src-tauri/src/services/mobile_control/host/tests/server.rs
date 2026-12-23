//! The phone on a server daemon (`host/server_bridge.rs`): every bridge kind
//! declared, and the ones the daemon answers in the window's place.

use super::*;
use crate::services::mobile_control::host::server_bridge::{self, turns, ServerAnswer};

/// `host`, behind a gateway: a server daemon.
pub(super) fn on_server(mut host: Fixture) -> Fixture {
    host.state.web = host.state.web.clone().behind_gateway(web_client::ServerLink {
        public_host: "server.example".into(),
        content_origin: None,
        auth: host.state.auth.clone(),
    });
    // The daemon's own singletons (the mail store's handle among them).
    host.state.web.ctx = app_core::CoreCtx::system(Arc::new(crate::standalone_core_state()), host.state.web.events.clone());
    host
}

fn server_host() -> (Fixture, Arc<Mutex<Vec<PtyOptions>>>) {
    let launched: Arc<Mutex<Vec<PtyOptions>>> = Arc::default();
    let record = launched.clone();
    let host = headless_host(Arc::new(move |opts: PtyOptions| {
        record.lock().unwrap().push(opts);
        Box::pin(async { Ok(()) })
    }));
    (on_server(host), launched)
}

/// The names of `enum DesktopRequest`'s variants, read off the source.
fn request_kinds() -> Vec<String> {
    let source = include_str!("../../protocol.rs");
    let body = &source[source.find("pub enum DesktopRequest {").expect("the enum")..];
    let body = &body[..body.find("\n}\n").expect("its end")];
    body.lines()
        .filter_map(|line| {
            let rest = line.strip_prefix("    ")?;
            let name: String = rest.chars().take_while(char::is_ascii_alphanumeric).collect();
            (name.starts_with(|c: char| c.is_ascii_uppercase()) && rest[name.len()..].trim_start().starts_with('{'))
                .then_some(name)
        })
        .collect()
}

/// A new request kind cannot ship with only a window half: each is named in
/// the server's declaration, which has no wildcard arm, and each the
/// declaration answers `Here` has an arm that does.
#[test]
fn every_request_kind_says_what_a_server_answers() {
    let source = include_str!("../server_bridge.rs");
    let declared = &source[source.find("pub(super) fn server_answer").expect("the declaration")..];
    let declared = &declared[..declared.find("\n}\n").expect("its end")];
    assert!(!declared.contains("_ =>"), "the declaration has no wildcard");
    let answers = &source[source.find("async fn answer(").expect("the answers")..];
    let kinds = request_kinds();
    assert!(kinds.len() >= 60, "the enum was read: {}", kinds.len());
    for kind in &kinds {
        let named = |text: &str| text.contains(&format!("R::{kind} {{"));
        assert!(named(declared), "{kind} is not declared for a server");
        let here = &declared[declared.find("=> Files,").expect("the Files arm")..declared.find("=> Here,").expect("the Here arm")];
        if named(here) {
            assert!(named(answers), "{kind} is declared Here and nothing answers it");
        }
    }
}

#[test]
fn a_server_never_tells_a_phone_to_open_the_app() {
    for request in [
        DesktopRequest::Vpn { request_id: "r".into() },
        DesktopRequest::SyncDiverged { request_id: "r".into(), project_id: "p".into() },
        DesktopRequest::AssistantModels { request_id: "r".into(), project_id: "p".into(), tmux_session: "t".into() },
        DesktopRequest::MoveLocation { request_id: "r".into(), project_id: "p".into(), tmux_session: "t".into(), location: "local".into() },
    ] {
        match server_bridge::server_answer(&request) {
            ServerAnswer::Refused(code) => assert_ne!(code, "desktop_unavailable"),
            other => panic!("{request:?}: {other:?}"),
        }
    }
}

#[tokio::test]
async fn a_server_is_its_own_desktop_and_offers_no_assistant() {
    let (host, _) = server_host();
    // The assistant switched on, as the desktop's default has it.
    std::fs::write(
        host.state.config.state_dir.join("settings.json"),
        json!({ crate::brand::MOBILE_HOST_KEY: { "enabled": true } }).to_string(),
    )
    .unwrap();
    let (cookie, _) = host.pair_device(&signing_key(7)).await;
    let (_, _, status) = host.send(get_as("/api/v1/status", &cookie)).await;
    assert_eq!(json(&status)["desktop_available"], true, "{status}");
    let (_, _, projects) = host.send(get_as("/api/v1/projects", &cookie)).await;
    assert!(json(&projects)["projects"].as_array().unwrap().iter().all(|p| p["kind"] != "assistant"), "{projects}");
    let (project_id, _) = project_and_tab(&host, &cookie).await;
    let (_, _, detail) = host.send(get_as(&format!("/api/v1/projects/{project_id}"), &cookie)).await;
    assert_eq!(json(&detail)["desktop_available"], true, "{detail}");
    for uri in ["/api/v1/todo", "/api/v1/calendar?month=2026-07"] {
        let (status, _, body) = host.send(get_as(uri, &cookie)).await;
        assert_eq!(status, StatusCode::OK, "{uri}: {body}");
        assert_eq!(json(&body)["desktop_available"], true, "{uri}: {body}");
    }
}

#[tokio::test]
async fn a_server_archives_and_restores_a_tab_itself() {
    let (host, launched) = server_host();
    let (cookie, _) = host.pair_device(&signing_key(8)).await;
    let (project_id, tab_id) = project_and_tab(&host, &cookie).await;
    let (status, _, body) = host
        .send(request_as("POST", &format!("/api/v1/tabs/{tab_id}/archive"), &cookie, None))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(host.runner.killed.lock().unwrap().len(), 1, "the session ends");
    let (_, _, detail) = host.send(get_as(&format!("/api/v1/projects/{project_id}"), &cookie)).await;
    let detail = json(&detail);
    assert_eq!(detail["tabs"].as_array().unwrap().len(), 0, "{detail}");
    assert_eq!(detail["closed"].as_array().map_or(0, Vec::len), 0, "archived is not also closed: {detail}");
    let archive_id = detail["archived"][0]["id"].as_str().expect("archived row").to_string();
    let (status, _, body) = host
        .send(request_as("POST", &format!("/api/v1/projects/{project_id}/tabs/archived/{archive_id}/restore"), &cookie, None))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(launched.lock().unwrap().len(), 1, "restored and started");
    assert!(!body.contains(RAW_PROJECT) && !body.contains("9d0f-session"), "{body}");
}

#[tokio::test]
async fn a_server_answers_alerts_and_their_tick() {
    let (host, _) = server_host();
    let due = chrono::Local::now().format("%Y-%m-%d").to_string();
    std::fs::write(
        host.state.config.state_dir.join("calendar.json"),
        json!({ "version": 1, "calendars": [{ "id": "default", "name": "Mine", "color": "#888888" }],
                "events": [], "tasks": [{ "id": "raw-task-1", "title": "Send the draft", "due": due, "project_id": RAW_PROJECT }] })
        .to_string(),
    )
    .unwrap();
    let (cookie, _) = host.pair_device(&signing_key(9)).await;
    let (status, _, body) = host.send(get_as("/api/v1/alerts", &cookie)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body.contains("Send the draft") && body.contains("Aurora"), "{body}");
    assert!(!body.contains("raw-task-1") && !body.contains(RAW_PROJECT), "{body}");
    let alert_id = json(&body)["alerts"]["items"][0]["alert_id"].as_str().unwrap_or_else(|| panic!("{body}")).to_string();
    let (status, _, body) = host
        .send(request_as("POST", "/api/v1/alerts", &cookie, Some(json!({ "alert_id": alert_id }))))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(json(&body)["alerts"]["items"].as_array().unwrap().len(), 0, "{body}");
}

#[tokio::test]
async fn a_servers_mail_keeps_the_phone_switches() {
    let (host, _) = server_host();
    std::fs::write(
        host.state.config.state_dir.join("settings.json"),
        json!({ crate::brand::MOBILE_HOST_KEY: { "enabled": true, "mail_read": false } }).to_string(),
    )
    .unwrap();
    let (cookie, _) = host.pair_device(&signing_key(10)).await;
    for uri in ["/api/v1/mail", "/api/v1/mail/folders/abc", "/api/v1/mail/folders/abc/messages/def"] {
        let (status, _, body) = host.send(get_as(uri, &cookie)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{uri}: {body}");
        assert!(body.contains("mail_read_disabled"), "{body}");
    }
}

#[tokio::test]
async fn a_server_opens_sign_in_tabs_and_refuses_what_it_does_not_start() {
    let (host, launched) = server_host();
    let (cookie, _) = host.pair_device(&signing_key(11)).await;
    let (project_id, _) = project_and_tab(&host, &cookie).await;
    let (status, _, body) = host.send(get_as(&format!("/api/v1/projects/{project_id}/launch-options"), &cookie)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let options = json(&body);
    assert_eq!(options.get("desktop_available"), None, "{body}");
    let claude = options["sign_in"].as_array().expect("sign-ins").iter().find(|row| row["alternate"] == "console").expect("Claude").clone();
    let create = |extra: Value| {
        let mut body = json!({ "project_id": project_id, "kind": "agent", "agent_id": claude["agent_id"], "idempotency_key": "sign-in-key-0000001" });
        body.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        request_as("POST", &format!("/api/v1/projects/{project_id}/tabs"), &cookie, Some(body))
    };
    let (status, _, body) = host.send(create(json!({ "sign_in": "default" }))).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    {
        let launched = launched.lock().unwrap();
        assert_eq!(launched[0].cmd, "claude");
        assert_eq!(launched[0].args, ["auth", "login", "--claudeai"]);
    }
    for (extra, code) in [
        (json!({ "mode": "plan", "idempotency_key": "mode-key-000000001" }), "unsupported_mode"),
        (json!({ "api_key": true, "idempotency_key": "key-key-0000000001" }), "api_key_unavailable"),
    ] {
        let (status, _, body) = host.send(create(extra)).await;
        assert!(status.is_client_error(), "{status} {body}");
        assert!(body.contains(code), "{body}");
    }
    assert_eq!(launched.lock().unwrap().len(), 1);
}

#[test]
fn turn_edges_are_the_windows() {
    use crate::services::mobile_control::push::AgentTurn;
    use turns::Seen;
    let map = |rows: &[(&str, Seen)]| rows.iter().map(|(t, s)| (t.to_string(), *s)).collect::<HashMap<_, _>>();
    let before = map(&[("a", Seen::Working), ("b", Seen::Working), ("c", Seen::Idle), ("d", Seen::Question)]);
    let after = map(&[("a", Seen::Done), ("b", Seen::Question), ("c", Seen::Done), ("d", Seen::Question), ("new", Seen::Question)]);
    assert_eq!(
        turns::edges(&before, &after),
        [("a".to_string(), AgentTurn::Done), ("b".to_string(), AgentTurn::Question)]
    );
}

/// A turn record moving to done is one notice for the tab, with ids the
/// catalog minted (#2384).
#[test]
fn a_finished_turn_with_no_window_is_a_notice() {
    let (host, _) = server_host();
    let state_dir = host.state.config.state_dir.clone();
    let records = state_dir.join("live_sessions");
    std::fs::create_dir_all(&records).unwrap();
    let record = records.join(format!("9d0f-session{}", crate::services::agent_turn::TURN_SUFFIX));
    let mut previous = HashMap::new();
    std::fs::write(&record, "working 100").unwrap();
    assert!(turns::step(&host.state, &mut previous).is_empty(), "a first sight is no edge");
    std::fs::write(&record, "done 200").unwrap();
    let notices = turns::step(&host.state, &mut previous);
    assert_eq!(notices.len(), 1, "{notices:?}");
    assert_eq!(notices[0].0.tab_label, "Claude");
    assert!(turns::step(&host.state, &mut previous).is_empty());
}

/// The server's sign-in table is the desktop's `signInLaunch.ts`.
#[test]
fn the_sign_in_table_is_the_desktops() {
    let source = include_str!("../../../../../../src/lib/agents/signInLaunch.ts");
    let table = &source[source.find("const SIGN_IN_LAUNCHES").unwrap()..source.find("const PLAIN_LAUNCH").unwrap()];
    let quoted = |args: &[&str]| format!("[{}]", args.iter().map(|a| format!("\"{a}\"")).collect::<Vec<_>>().join(", "));
    for row in server_bridge::launch::SIGN_IN_LAUNCHES {
        assert!(table.contains(&format!("{}: {{", row.bin)) || table.contains(&format!("\"{}\": {{", row.bin)), "{}", row.bin);
        assert!(table.contains(&format!("args: {}", quoted(row.args))), "{}", row.bin);
        for (key, value) in row.env {
            assert!(table.contains(&format!("{key}: \"{value}\"")), "{}", row.bin);
        }
        if let Some((kind, args)) = row.alternate {
            assert!(table.contains(&format!("kind: \"{kind}\", args: {}", quoted(args))), "{}", row.bin);
        }
    }
    assert_eq!(table.matches("args: [").count(), server_bridge::launch::SIGN_IN_LAUNCHES.len() + 2, "a row was added");
    let agy = &server_bridge::launch::AGY_SIGN_IN;
    assert!(source.contains(&format!("launch: {{ args: {}, exits: {} }}", quoted(agy.args), agy.exits)));
}

fn git(dir: &std::path::Path, args: &[&str]) {
    let done = std::process::Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git runs");
    assert!(done.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&done.stderr));
}

/// The ＋ sheet's worktrees and a start in one, with no window.
#[tokio::test]
async fn a_server_lists_worktrees_and_starts_an_agent_in_one() {
    let (host, launched) = server_host();
    git(&host.root, &["init", "-q"]);
    git(&host.root, &["commit", "-q", "--allow-empty", "-m", "start"]);
    let inside = std::path::Path::new(&format!(".{}", crate::brand::SLUG)).join("worktrees").join("feat");
    git(&host.root, &["worktree", "add", "-q", &inside.to_string_lossy(), "-b", "feat"]);
    let (cookie, _) = host.pair_device(&signing_key(12)).await;
    let (project_id, tab_id) = project_and_tab(&host, &cookie).await;
    let (status, _, body) = host.send(get_as(&format!("/api/v1/projects/{project_id}/launch-options"), &cookie)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let options = json(&body);
    let worktrees = options["worktrees"].as_array().expect("worktrees").clone();
    assert_eq!(worktrees.len(), 2, "{body}");
    let feat = worktrees.iter().find(|wt| wt["branch"] == "feat").expect("the linked one")["id"].clone();
    assert!(!body.contains(&*host.root.to_string_lossy()), "no paths: {body}");
    let agent = options["sign_in"].as_array().unwrap().iter().find(|row| row["alternate"] == "console").expect("Claude")["agent_id"].clone();
    let (status, _, body) = host
        .send(request_as(
            "POST",
            &format!("/api/v1/projects/{project_id}/tabs"),
            &cookie,
            Some(json!({ "project_id": project_id, "kind": "agent", "agent_id": agent, "worktree": feat, "idempotency_key": "worktree-key-000001" })),
        ))
        .await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert!(launched.lock().unwrap()[0].cwd.ends_with("feat"));
    // The first tab's move there, from the list it is offered.
    let (status, _, body) = host.send(get_as(&format!("/api/v1/tabs/{tab_id}/worktrees"), &cookie)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(json(&body)["worktrees"].as_array().map(Vec::len), Some(2), "{body}");
}

/// What a no-window reading still cannot do (a box has no status to restore)
/// is a failed request there, never "open the app".
#[tokio::test]
async fn a_servers_failures_do_not_name_a_window() {
    let host = on_server(Fixture::with_box());
    let (cookie, _) = host.pair_device(&signing_key(13)).await;
    let (_, _, projects) = host.send(get_as("/api/v1/projects", &cookie)).await;
    let box_id = json(&projects)["projects"][0]["id"].as_str().expect("box id").to_string();
    let (status, _, body) = host
        .send(request_as("POST", &format!("/api/v1/projects/{box_id}/activate"), &cookie, None))
        .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(json(&body), json!({ "error": "request_failed" }));
}
