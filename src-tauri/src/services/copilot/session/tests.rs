use super::super::rpc::{read_frame, write_frame};
use super::*;
use tokio::io::{duplex, split, BufReader, DuplexStream, ReadHalf, WriteHalf};

struct Server {
    read: BufReader<ReadHalf<DuplexStream>>,
    write: WriteHalf<DuplexStream>,
}

impl Server {
    async fn next(&mut self) -> Value {
        read_frame(&mut self.read).await.unwrap()
    }
    async fn expect(&mut self, method: &str) -> Value {
        let message = self.next().await;
        assert_eq!(message["method"], method);
        message
    }
    async fn result(&mut self, id: &Value, result: Value) {
        write_frame(&mut self.write, &json!({"jsonrpc":"2.0", "id":id, "result":result})).await.unwrap();
    }
}

async fn connected() -> (Arc<Session>, Server) {
    connected_logged(None).await
}

async fn connected_logged(log: Option<LogSink>) -> (Arc<Session>, Server) {
    let (client, server) = duplex(64 * 1024);
    let (read, write) = split(server);
    let mut server = Server { read: BufReader::new(read), write };
    let (read, write) = split(client);
    let root = std::env::temp_dir();
    let start = tokio::spawn(async move { Session::start_logged(read, write, None, &root, log).await });
    let initialize = server.expect("initialize").await;
    assert_eq!(initialize["params"]["processId"], Value::Null);
    assert!(initialize["params"]["workspaceFolders"][0]["uri"].as_str().unwrap().starts_with("file:///"));
    server.result(&initialize["id"], json!({"capabilities": {}, "serverInfo":{"version":super::super::process::SERVER_VERSION}})).await;
    server.expect("initialized").await;
    server.expect("workspace/didChangeConfiguration").await;
    (Arc::new(start.await.unwrap().unwrap()), server)
}

fn request<'a>(editor: &'a str, version: u64, text: &'a str) -> CompletionRequest<'a> {
    CompletionRequest {
        uri: "file:///project/a.rs", editor, client_version: version, text, language: "rust", allow_text: false,
        position: super::super::documents::position(text), automatic: true, tab_size: 4, insert_spaces: true,
    }
}

#[test]
fn caret_must_be_a_utf16_boundary_inside_its_line() {
    let at = |line, character| position_in("a😀\r\nxy", Position { line, character });
    assert!(at(0, 0) && at(0, 1) && at(0, 3) && at(1, 2));
    assert!(!at(0, 2), "inside the surrogate pair");
    assert!(!at(0, 4), "on the carriage return");
    assert!(!at(1, 3) && !at(2, 0));
}

/// The Details log names what completions get, once per change of
/// outcome, never the candidate text; the editor moving on is not logged.
#[tokio::test]
async fn completion_outcomes_reach_the_log_once_per_change() {
    let ring = LogRing::default();
    let log: LogSink = { let ring = ring.clone(); Arc::new(move |line: String| push_log(&ring, &line)) };
    let (session, _server) = connected_logged(Some(log)).await;
    let before = ring.lock_ok().len();
    let item = || Ok(vec![json!({"id":"1:2:0", "insertText":"secret suggestion"})]);
    for result in [Err("copilot_timeout".to_owned()), Err("copilot_timeout".to_owned()),
        Err("copilot_cancelled".to_owned()), Err("copilot_stale_document".to_owned()),
        Ok(vec![]), item(), item(), Err("copilot_timeout".to_owned())] {
        session.log_outcome(&result);
    }
    let lines: Vec<String> = ring.lock_ok().iter().skip(before).cloned().collect();
    assert_eq!(lines, ["completion: failed (copilot_timeout)", "completion: no suggestion",
        "completion: suggestions received", "completion: failed (copilot_timeout)"]);
}

#[tokio::test]
async fn completion_keeps_server_items_behind_opaque_ids() {
    let (session, mut server) = connected().await;
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.complete(request("main:1", 1, "fn a")).await });
    assert_eq!(server.expect("textDocument/didOpen").await["params"]["textDocument"]["text"], "fn a");
    server.expect("textDocument/didFocus").await;
    let call = server.expect("textDocument/inlineCompletion").await;
    assert_eq!(call["params"]["position"], json!({"line":0, "character":4}));
    assert_eq!(call["params"]["context"]["triggerKind"], 2);
    let command = json!({"command":"accept", "arguments":["secret-uuid"]});
    server.result(&call["id"], json!({"items":[{"insertText":"fn add()", "command":command}]})).await;
    let items = work.await.unwrap().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["insertText"], "fn add()");
    assert!(items[0].get("command").is_none());
    let id = items[0]["id"].as_str().unwrap().to_owned();

    session.shown("other:1", &id).await.unwrap(); // not this editor's offer
    session.shown("main:1", &id).await.unwrap();
    let shown = server.expect("textDocument/didShowCompletion").await;
    assert_eq!(shown["params"]["item"]["command"], command);
    session.accepted("main:1", &id, Some(3)).await.unwrap();
    assert_eq!(server.expect("textDocument/didPartiallyAcceptCompletion").await["params"]["acceptedLength"], 3);
    let worker = session.clone();
    let accepted = id.clone();
    let work = tokio::spawn(async move { worker.accepted("main:1", &accepted, None).await });
    let call = server.expect("workspace/executeCommand").await;
    assert_eq!(call["params"]["arguments"][0], "secret-uuid");
    server.result(&call["id"], Value::Null).await;
    work.await.unwrap().unwrap();
    session.accepted("main:1", &id, None).await.unwrap(); // reported once
    session.close_editor("main:1").await;
    server.expect("textDocument/didClose").await;
}

#[tokio::test]
async fn newer_request_cancels_older_and_closing_makes_a_reply_stale() {
    let (session, mut server) = connected().await;
    let worker = session.clone();
    let first = tokio::spawn(async move { worker.complete(request("main:1", 1, "a")).await });
    server.expect("textDocument/didOpen").await;
    server.expect("textDocument/didFocus").await;
    let first_call = server.expect("textDocument/inlineCompletion").await;
    let worker = session.clone();
    let second = tokio::spawn(async move { worker.complete(request("main:1", 2, "ab")).await });
    server.expect("textDocument/didChange").await;
    server.expect("textDocument/didFocus").await;
    assert_eq!(server.expect("$/cancelRequest").await["params"]["id"], first_call["id"]);
    assert_eq!(first.await.unwrap(), Err("copilot_cancelled".into()));
    let second_call = server.expect("textDocument/inlineCompletion").await;
    session.close_editor("main:1").await;
    assert_eq!(second.await.unwrap(), Err("copilot_cancelled".into()));
    server.expect("$/cancelRequest").await;
    server.expect("textDocument/didClose").await;
    server.result(&second_call["id"], json!({"items":[{"insertText":"late"}]})).await;
}

#[tokio::test]
async fn server_requests_are_answered_without_granting_anything() {
    let (session, mut server) = connected().await;
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":"s1", "method":"workspace/configuration",
        "params":{"items":[{}, {}]}})).await.unwrap();
    let reply = server.next().await;
    assert_eq!((&reply["id"], &reply["result"]), (&json!("s1"), &json!([null, null])));
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":7, "method":"window/showDocument",
        "params":{"uri":"https://example.invalid"}})).await.unwrap();
    assert_eq!(server.next().await["result"], json!({"success": false}));
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "method":"didChangeStatus",
        "params":{"kind":"Warning", "message":"quota"}})).await.unwrap();
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":8, "method":"unknown/request"})).await.unwrap();
    assert_eq!(server.next().await["result"], Value::Null);
    assert_eq!(session.status(), Status { kind: "Warning".into(), message: Some("quota".into()) });
}

#[tokio::test]
async fn device_flow_keeps_its_finishing_command_in_the_backend() {
    let (session, mut server) = connected().await;
    assert_eq!(session.finish_sign_in().await, Err("copilot_no_sign_in".into()));
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.sign_in().await });
    let call = server.expect("signIn").await;
    server.result(&call["id"], json!({"userCode":"AB-12",
        "command":{"command":"github.copilot.finishDeviceFlow", "arguments":[]}})).await;
    assert_eq!(work.await.unwrap().unwrap().unwrap().user_code, "AB-12");
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.finish_sign_in().await });
    let call = server.expect("workspace/executeCommand").await;
    assert_eq!(call["params"]["command"], "github.copilot.finishDeviceFlow");
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":"browser", "method":"window/showDocument",
        "params":{"uri":"https://github.com/login/device", "external":true}})).await.unwrap();
    assert_eq!(server.next().await["result"], json!({"success":true}));
    server.result(&call["id"], json!({"status":"OK"})).await;
    work.await.unwrap().unwrap();

    let worker = session.clone();
    let work = tokio::spawn(async move { worker.sign_in().await });
    let call = server.expect("signIn").await;
    server.result(&call["id"], json!({"userCode":"AB-12", "verificationUri":"https://example.invalid/x"})).await;
    assert_eq!(work.await.unwrap(), Err("copilot_server_error".into()));
}

#[tokio::test]
async fn unauthenticated_and_dead_servers_report_coarse_codes() {
    let (session, mut server) = connected().await;
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.complete(request("main:1", 1, "a")).await });
    server.expect("textDocument/didOpen").await;
    server.expect("textDocument/didFocus").await;
    let call = server.expect("textDocument/inlineCompletion").await;
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":call["id"],
        "error":{"code":1000, "message":"token detail that must not travel"}})).await.unwrap();
    assert_eq!(work.await.unwrap(), Err("copilot_not_signed_in".into()));
    drop(server);
    assert_eq!(session.complete(request("main:1", 2, "ab")).await, Err("copilot_server_closed".into()));
    assert!(!session.alive());
}

#[tokio::test]
async fn cancellation_while_waiting_to_sync_never_sends_a_document() {
    let (session, mut server) = connected().await;
    let guard = session.documents.lock().await;
    let (cancel, signal) = tokio::sync::watch::channel(false);
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.complete_cancellable(request("window:1", 1, "private"), signal).await });
    drop(cancel);
    assert_eq!(work.await.unwrap(), Err("copilot_cancelled".into()));
    drop(guard);
    assert!(tokio::time::timeout(Duration::from_millis(20), server.next()).await.is_err());
}

#[tokio::test]
async fn policy_invalidation_cancels_inflight_work_and_clears_sessions_immediately() {
    let (session, mut server) = connected().await;
    let registry = Sessions::default();
    registry.entries.lock().unwrap().insert("project".into(), session.clone());
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.complete(request("window:1", 1, "private")).await });
    server.expect("textDocument/didOpen").await;
    server.expect("textDocument/didFocus").await;
    server.expect("textDocument/inlineCompletion").await;
    registry.stop_all_now();
    assert!(!session.alive());
    assert!(registry.existing("project").await.is_none());
    assert_eq!(work.await.unwrap(), Err("copilot_server_closed".into()));
}

#[tokio::test]
async fn billing_message_waits_for_the_users_chosen_action() {
    let (session, mut server) = connected().await;
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":"billing", "method":"window/showMessageRequest",
        "params":{"message":"Quota reached", "actions":[{"title":"Manage plan", "opaque":17}]}})).await.unwrap();
    // A later request confirms the event loop has processed the billing one.
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":"barrier", "method":"unknown/request"})).await.unwrap();
    assert_eq!(server.next().await["id"], "barrier");
    let messages = session.account_messages();
    assert_eq!(messages[0].message, "Quota reached");
    assert_eq!(messages[0].actions, vec!["Manage plan"]);
    session.answer_message(messages[0].id, Some(0)).await.unwrap();
    let answer = server.next().await;
    assert_eq!(answer["id"], "billing");
    assert_eq!(answer["result"], json!({"title":"Manage plan","opaque":17}));
    assert!(session.account_messages().is_empty());
}

#[tokio::test]
async fn wrong_server_version_fails_before_opening_any_document() {
    let (client, server) = duplex(4096);
    let (read, write) = split(client);
    let (read_server, write_server) = split(server);
    let mut server = Server { read: BufReader::new(read_server), write: write_server };
    let work = tokio::spawn(async move { Session::start(read, write, None, &std::env::temp_dir()).await });
    let initialize = server.expect("initialize").await;
    server.result(&initialize["id"], json!({"serverInfo":{"version":"0.0.1"}})).await;
    assert!(matches!(work.await.unwrap(), Err(error) if error == "copilot_version_mismatch"));
}

/// The real pinned server inside the real fence; needs an installation:
/// `TABTIVITY_COPILOT_INSTALL=/dir cargo test --lib copilot -- --ignored`.
/// Ends with an anonymous `signIn` that stops at the returned user code:
/// that reaches GitHub from inside the fence (DNS, TLS, the CA bundle, the
/// `/etc` binds) without an account. The sign-in is never finished.
#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore]
async fn fenced_server_initializes_and_refuses_unauthenticated_completion() {
    let install = std::env::var(crate::app_env!("COPILOT_INSTALL")).expect(crate::app_env!("COPILOT_INSTALL"));
    let project = tempfile::tempdir().unwrap();
    let root = project.path().canonicalize().unwrap();
    std::fs::write(root.join("a.py"), "def square(x):\n    return ").unwrap();
    let ring = LogRing::default();
    let log: LogSink = { let ring = ring.clone(); Arc::new(move |line: String| push_log(&ring, &line)) };
    let (process, output, input) = ManagedProcess::launch_installed(Path::new(&install), &root, Some(log.clone())).unwrap();
    let session = match Session::start_logged(output, input, Some(process), &root, Some(log)).await {
        Ok(session) => session,
        Err(error) => panic!("{error}; server log: {:?}", ring.lock_ok()),
    };
    assert!(session.alive());
    let uri = url::Url::from_file_path(root.join("a.py")).unwrap();
    let text = "def square(x):\n    return ";
    let result = session.complete(CompletionRequest {
        uri: uri.as_str(), editor: "main:1", client_version: 1, text, language: "python", allow_text: false,
        position: super::super::documents::position(text), automatic: false, tab_size: 4, insert_spaces: true,
    }).await;
    assert_eq!(result, Err("copilot_not_signed_in".into()));
    let code = session.sign_in().await.expect("signIn reaches GitHub from inside the fence");
    let code = code.expect("a fresh fence is never already signed in");
    assert!(!code.user_code.is_empty() && code.user_code.len() <= 64);
    assert_eq!(code.verification_uri, "https://github.com/login/device");
    println!("anonymous signIn: user code of {} characters; log lines kept: {}", code.user_code.len(), ring.lock_ok().len());
    session.stop();
    assert!(!session.alive());
}

#[tokio::test]
async fn polling_the_account_asks_the_server_only_after_a_status_change() {
    let (session, mut server) = connected().await;
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.account().await });
    let call = server.expect("checkStatus").await;
    server.result(&call["id"], json!({"status":"OK", "user":"octo"})).await;
    assert_eq!(work.await.unwrap().unwrap()["user"], "octo");
    assert_eq!(session.account().await.unwrap()["user"], "octo"); // no second call
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "method":"didChangeStatus",
        "params":{"kind":"Error"}})).await.unwrap();
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":"barrier", "method":"unknown/request"})).await.unwrap();
    assert_eq!(server.next().await["id"], "barrier");
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.account().await });
    let call = server.expect("checkStatus").await;
    server.result(&call["id"], json!({"status":"NotSignedIn"})).await;
    assert_eq!(work.await.unwrap().unwrap()["status"], "NotSignedIn");
}

#[tokio::test]
async fn stopping_one_project_leaves_another_projects_launch_alone() {
    let sessions = Sessions::default();
    let mut changes = sessions.invalidated.subscribe();
    let epoch = sessions.epoch("two");
    sessions.stop("one").await;
    let wait = sessions.invalidated_since(&mut changes, "two", epoch);
    tokio::pin!(wait);
    assert!(tokio::time::timeout(Duration::from_millis(20), &mut wait).await.is_err());
    sessions.stop("two").await;
    tokio::time::timeout(Duration::from_millis(100), &mut wait).await.unwrap();
    let mut changes = sessions.invalidated.subscribe();
    let epoch = sessions.epoch("one");
    sessions.stop_all_now();
    tokio::time::timeout(Duration::from_millis(100), sessions.invalidated_since(&mut changes, "one", epoch)).await.unwrap();
}

#[tokio::test]
async fn cancellation_resolves_the_request_without_abandoning_its_frame() {
    let (session, mut server) = connected().await;
    let (cancel, signal) = tokio::sync::watch::channel(false);
    let worker = session.clone();
    let work = tokio::spawn(async move { worker.complete_cancellable(request("window:1", 1, "a"), signal).await });
    server.expect("textDocument/didOpen").await;
    server.expect("textDocument/didFocus").await;
    let call = server.expect("textDocument/inlineCompletion").await;
    drop(cancel);
    assert_eq!(server.expect("$/cancelRequest").await["params"]["id"], call["id"]);
    assert_eq!(work.await.unwrap(), Err("copilot_cancelled".into()));
    assert!(session.alive());
}

// ── B11: stay signed in, against the fake server ─────────────────────

use super::super::credentials::{self, tests::Memory, Remembered, Store};

fn store_with(remembered: Option<Remembered>) -> (Arc<Memory>, Store) {
    let memory = Arc::new(Memory(Mutex::new(remembered), Default::default()));
    let store: Store = memory.clone();
    (memory, store)
}

fn octo() -> Remembered {
    Remembered { user: "octo".into(), token: "token-value-1".into() }
}

/// Answer the server's half of `remember`: the token, then the account.
async fn hand_over_the_token(server: &mut Server) {
    let call = server.expect("auth/getGitHubToken").await;
    server.result(&call["id"], json!({"credentialType":"github", "resource":"https://api.github.com", "token":"token-value-1"})).await;
    let call = server.expect("checkStatus").await;
    server.result(&call["id"], json!({"status":"OK", "user":"octo"})).await;
}

#[tokio::test]
async fn a_finished_sign_in_is_remembered_only_with_the_setting_on() {
    let (session, mut server) = connected().await;
    let (memory, store) = store_with(None);
    credentials::after_sign_in(&session, false, &store).await.unwrap();
    assert!(tokio::time::timeout(Duration::from_millis(20), server.next()).await.is_err(), "nothing asked");
    assert_eq!(*memory.0.lock().unwrap(), None, "nothing stored with the setting off");

    let worker = session.clone();
    let task_store = store.clone();
    let work = tokio::spawn(async move { credentials::after_sign_in(&worker, true, &task_store).await });
    hand_over_the_token(&mut server).await;
    work.await.unwrap().unwrap();
    assert_eq!(*memory.0.lock().unwrap(), Some(octo()));
    assert!(credentials::remembered(&store).await);
}

/// Starts a project's server through the registry with `store`, answers
/// its handshake, and returns the `signInWithGithubToken` call with the
/// server so the test can answer it.
async fn start_with_store(store: Store) -> (tokio::task::JoinHandle<Result<Arc<Session>, String>>, Server, Value) {
    let (client, server) = duplex(64 * 1024);
    let (read, write) = split(server);
    let mut server = Server { read: BufReader::new(read), write };
    let (read, write) = split(client);
    let root = std::env::temp_dir();
    let start = tokio::spawn(async move {
        let sessions = Sessions::default();
        sessions.get_or_start_with("p", &root, Some(store), move |_, _| Ok((None, read, write))).await
    });
    let initialize = server.expect("initialize").await;
    server.result(&initialize["id"], json!({"serverInfo":{"version":super::super::process::SERVER_VERSION}})).await;
    server.expect("initialized").await;
    server.expect("workspace/didChangeConfiguration").await;
    let call = server.expect("signInWithGithubToken").await;
    (start, server, call)
}

#[tokio::test]
async fn a_starting_server_is_signed_in_from_the_keychain() {
    let (memory, store) = store_with(Some(octo()));
    let (start, mut server, call) = start_with_store(store).await;
    assert_eq!(call["params"], json!({"githubToken":"token-value-1", "user":"octo"}));
    server.result(&call["id"], json!({"status":"OK", "user":"octo"})).await;
    assert!(start.await.unwrap().is_ok());
    assert_eq!(*memory.0.lock().unwrap(), Some(octo()), "an accepted token stays");
}

#[tokio::test]
async fn a_refused_token_is_deleted_and_the_server_stays_signed_out() {
    let (memory, store) = store_with(Some(octo()));
    let (start, mut server, call) = start_with_store(store).await;
    server.result(&call["id"], json!({"status":"NotSignedIn"})).await;
    assert!(start.await.unwrap().is_ok(), "the server still serves, signed out");
    assert_eq!(*memory.0.lock().unwrap(), None);

}

/// The pinned server answers `signInWithGithubToken` with an *error* when
/// it could not ask GitHub at all (its token fetch threw: offline, DNS, a
/// proxy, HTTP 429); a token GitHub refused comes back as a reply of
/// `NotSignedIn`. So an error judges nothing: the entry stays, or a server
/// started without a network would forget the user's sign-in.
#[tokio::test]
async fn a_server_that_could_not_reach_github_keeps_the_remembered_sign_in() {
    let (memory, store) = store_with(Some(octo()));
    let (start, mut server, call) = start_with_store(store).await;
    write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "id":call["id"],
        "error":{"code":-32603, "message":"fetch failed"}})).await.unwrap();
    let session = start.await.unwrap().expect("the server still serves, signed out for now");
    assert!(session.alive());
    assert_eq!(*memory.0.lock().unwrap(), Some(octo()), "nothing was judged, nothing is deleted");
}

#[tokio::test]
async fn switching_off_or_signing_out_deletes_the_entry_and_switching_on_keeps_a_live_sign_in() {
    let (memory, store) = store_with(Some(octo()));
    credentials::setting_changed(false, &[], &store).await.unwrap();
    assert_eq!(*memory.0.lock().unwrap(), None, "switched off");

    *memory.0.lock().unwrap() = Some(octo());
    credentials::forget(&store).await.unwrap();
    assert_eq!(*memory.0.lock().unwrap(), None, "signed out");

    // Switched on while a server is signed in: its token is kept now.
    let (session, mut server) = connected().await;
    let task_store = store.clone();
    let running = vec![session.clone()];
    let work = tokio::spawn(async move { credentials::setting_changed(true, &running, &task_store).await });
    let call = server.expect("checkStatus").await;
    server.result(&call["id"], json!({"status":"OK", "user":"octo"})).await;
    let call = server.expect("auth/getGitHubToken").await;
    server.result(&call["id"], json!({"token":"token-value-1"})).await;
    work.await.unwrap().unwrap();
    assert_eq!(*memory.0.lock().unwrap(), Some(octo()));
}

// ── B12: idle shutdown ───────────────────────────────────────────────

#[tokio::test]
async fn idle_servers_stop_only_while_a_sign_in_is_remembered() {
    let registry = Sessions::default();
    let (one, _server_one) = connected().await;
    let (two, _server_two) = connected().await;
    registry.entries.lock().unwrap().insert("one".into(), one.clone());
    registry.entries.lock().unwrap().insert("two".into(), two.clone());
    let t0 = Instant::now();
    registry.note_use_at("one", t0);
    registry.note_use_at("two", t0 + Duration::from_secs(9 * 60));
    registry.note_use_at("gone", t0);
    assert!(registry.used.lock().unwrap().get("gone").is_none(), "only running projects are tracked");

    let at_ten = t0 + IDLE_SHUTDOWN;
    assert!(registry.reap_idle(at_ten, false).is_empty(), "without a remembered sign-in servers live until quit");
    assert!(one.alive() && two.alive());
    assert_eq!(registry.reap_idle(at_ten, true), vec!["one".to_string()]);
    assert!(!one.alive() && two.alive());
    assert!(registry.existing("one").await.is_none());
    // A request in the meantime keeps a server up.
    registry.note_use_at("two", at_ten + Duration::from_secs(60));
    assert!(registry.reap_idle(at_ten + Duration::from_secs(9 * 60), true).is_empty());
    assert_eq!(registry.reap_idle(at_ten + Duration::from_secs(11 * 60), true), vec!["two".to_string()]);
    assert!(!two.alive());
}

#[tokio::test]
async fn the_idle_timer_ends_with_stop_all() {
    let registry: &'static Sessions = Box::leak(Box::default());
    let (session, _server) = connected().await;
    registry.entries.lock().unwrap().insert("one".into(), session.clone());
    registry.note_use_at("one", Instant::now());
    let (_, store) = store_with(Some(octo()));
    // A clock an hour ahead: the server is idle at the first round.
    registry.start_reaper(store.clone(), || true, Duration::from_millis(5), || Instant::now() + Duration::from_secs(3600));
    registry.start_reaper(store, || true, Duration::from_millis(5), Instant::now); // once only
    tokio::time::timeout(Duration::from_secs(5), async {
        while session.alive() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("the timer stopped the idle server");
    assert!(registry.reaper.lock().unwrap().as_ref().is_some_and(|task| !task.is_finished()));
    registry.stop_all().await;
    assert!(registry.reaper.lock().unwrap().is_none(), "nothing outlives a clean quit");
}

#[test]
fn a_crashing_server_is_not_restarted_forever() {
    let sessions = Sessions::default();
    let now = Instant::now();
    for _ in 0..MAX_STARTS {
        assert!(sessions.may_start("one", now));
        sessions.record_start("one", now);
    }
    assert!(!sessions.may_start("one", now));
    assert!(sessions.may_start("two", now));
    assert!(sessions.may_start("one", now + START_WINDOW + Duration::from_secs(1)));
}

/// B9: a launch that never produced a process spends no restart budget,
/// so "not installed" stays visible instead of the restart limit.
#[tokio::test]
async fn failed_launches_do_not_spend_the_restart_budget() {
    let sessions = Sessions::default();
    let root = std::env::temp_dir();
    for _ in 0..MAX_STARTS + 1 {
        let result = sessions
            .get_or_start_with("one", &root, None, |_, log| -> Result<(Option<ManagedProcess>, DuplexStream, DuplexStream), String> {
                log("stderr: node: not found".into());
                Err("copilot_not_installed".into())
            })
            .await;
        assert_eq!(result.err(), Some("copilot_not_installed".to_string()));
    }
    // What the failed starts logged is still there for the diagnostics.
    assert_eq!(sessions.diagnostics("one").len(), MAX_STARTS + 1);
    assert!(sessions.diagnostics("two").is_empty());
}

#[test]
fn server_error_codes_map_to_the_editors_codes() {
    assert_eq!(error_code(RpcError::Server(-32802)), "copilot_cancelled");
    assert_eq!(error_code(RpcError::Server(-32800)), "copilot_cancelled");
    assert_eq!(error_code(RpcError::Server(-32801)), "copilot_stale_document");
    for code in [1001, 1004, 1005, 1006] {
        assert_eq!(error_code(RpcError::Server(code)), "copilot_sign_in_failed", "{code}");
    }
    assert_eq!(error_code(RpcError::Server(1000)), "copilot_not_signed_in");
    assert_eq!(error_code(RpcError::Server(1002)), "copilot_server_error");
}

#[test]
fn log_lines_lose_their_credentials_and_length() {
    let token = "gho_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; // privacy-check: ok — fake test token
    assert_eq!(redact_log_line(&format!("token {token} used")), "token gho_[redacted] used");
    assert_eq!(redact_log_line("auth ghu_x1_Y2,ghs_z"), "auth ghu_[redacted],ghs_[redacted]");
    assert_eq!(redact_log_line("pat github_pat_11ABC_def end"), "pat github_pat_[redacted] end");
    assert_eq!(redact_log_line("Authorization: Bearer abc.def-ghi rest"), "Authorization: Bearer [redacted] rest");
    assert_eq!(redact_log_line("authorization: bearer  xyz"), "authorization: bearer [redacted]");
    // Words that merely contain the letters stay.
    assert_eq!(redact_log_line("sigh_of relief, ghost_town, gh_x"), "sigh_of relief, ghost_town, gh_x");
    // The cut comes after redaction and counts characters.
    let long = format!("{}{token}", "ä".repeat(LOG_LINE_CHARS - 3));
    let kept = redact_log_line(&long);
    assert_eq!(kept.chars().count(), LOG_LINE_CHARS);
    assert!(kept.ends_with("ghu") || kept.ends_with("gho"), "{kept}");
    assert!(!kept.contains("aaaa"));
}

#[test]
fn the_log_ring_keeps_the_newest_lines() {
    let ring = LogRing::default();
    for i in 0..LOG_LINES + 5 {
        push_log(&ring, &format!("line {i}\n"));
    }
    push_log(&ring, "   ");
    let lines = ring.lock_ok();
    assert_eq!(lines.len(), LOG_LINES);
    assert_eq!(lines.front().map(String::as_str), Some("line 5"));
    assert_eq!(lines.back().map(String::as_str), Some(format!("line {}", LOG_LINES + 4).as_str()));
}

#[tokio::test]
async fn server_log_messages_reach_the_projects_ring() {
    let sessions = Sessions::default();
    let (client, server) = duplex(64 * 1024);
    let (read, write) = split(server);
    let mut server = Server { read: BufReader::new(read), write };
    let (read, write) = split(client);
    let mut pair = Some((read, write));
    let root = std::env::temp_dir();
    let start = sessions.get_or_start_with("p", &root, None, |_, log| {
        log("stderr: starting".into());
        let (read, write) = pair.take().unwrap();
        Ok((None, read, write))
    });
    let serve = async {
        let initialize = server.expect("initialize").await;
        write_frame(&mut server.write, &json!({"jsonrpc":"2.0", "method":"window/logMessage",
            "params":{"type":3, "message":"Authorization: Bearer secret-value"}})).await.unwrap();
        server.result(&initialize["id"], json!({"serverInfo":{"version":super::super::process::SERVER_VERSION}})).await;
        server.expect("initialized").await;
        server.expect("workspace/didChangeConfiguration").await;
    };
    let (session, ()) = tokio::join!(start, serve);
    session.unwrap();
    assert_eq!(sessions.diagnostics("p"), vec!["stderr: starting", "log: Authorization: Bearer [redacted]"]);
}
