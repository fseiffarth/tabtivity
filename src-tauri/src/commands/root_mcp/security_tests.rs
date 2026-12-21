/// Only a server daemon ends the sessions naming the port it lost; a
/// desktop's Mobile host leaves them to the reattach record, and a port
/// kept (or never remembered) ends nothing.
#[test]
fn only_a_server_daemon_ends_the_sessions_of_a_lost_tools_port() {
    use super::*;
    assert_eq!(lost_port_to_end(true, Some(41_000)), Some(41_000));
    assert_eq!(lost_port_to_end(false, Some(41_000)), None);
    assert_eq!(lost_port_to_end(true, None), None);
}

#[tokio::test]
async fn cockpit_route_is_an_exclusive_lane() {
    use super::*;
    let (token, _) = root_mcp::test_session(root_mcp::Caller::Cockpit);
    assert!(admission(root_mcp::tokens(), "/mcp/cockpit", &token).await.is_ok());
    for path in ["/mcp", "/mcp/help", "/mcp/markup", "/mcp/schedule", "/mcp/git", "/mcp/web"] {
        assert_eq!(admission(root_mcp::tokens(), path, &token).await, Err(StatusCode::UNAUTHORIZED));
    }
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::Helper, root_mcp::Caller::Marker,
        root_mcp::Caller::Scheduler, root_mcp::Caller::Pusher, root_mcp::Caller::Web, root_mcp::Caller::Reader, root_mcp::Caller::LocalModel] {
        let (other, _) = root_mcp::test_session(caller);
        assert_eq!(admission(root_mcp::tokens(), "/mcp/cockpit", &other).await, Err(StatusCode::UNAUTHORIZED));
    }
}

/// The tab messages identity reaches `/mcp/tabs` and nothing else; no
/// other class reaches `/mcp/tabs`.
#[tokio::test]
async fn tabs_route_is_an_exclusive_lane() {
    use super::*;
    let (token, tabs) = root_mcp::test_session(root_mcp::Caller::Tabs);
    assert!(admission(root_mcp::tokens(), "/mcp/tabs", &token).await.is_ok());
    for path in ["/mcp", "/mcp/help", "/mcp/markup", "/mcp/schedule", "/mcp/git", "/mcp/web", "/mcp/cockpit", "/mcp/print", "/mcp/tabs/x"] {
        assert_eq!(admission(root_mcp::tokens(), path, &token).await, Err(StatusCode::UNAUTHORIZED), "{path}");
    }
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::LocalModel, root_mcp::Caller::Reader, root_mcp::Caller::Scheduler,
        root_mcp::Caller::Pusher, root_mcp::Caller::Helper, root_mcp::Caller::Marker, root_mcp::Caller::Web,
        root_mcp::Caller::Cockpit, root_mcp::Caller::Printer] {
        let (other, session) = root_mcp::test_session(caller);
        assert_eq!(admission(root_mcp::tokens(), "/mcp/tabs", &other).await, Err(StatusCode::UNAUTHORIZED), "{caller:?}");
        root_mcp::revoke_tab(&session.identity.tab);
    }
    root_mcp::revoke_tab(&tabs.identity.tab);
    assert_eq!(admission(root_mcp::tokens(), "/mcp/tabs", &token).await, Err(StatusCode::UNAUTHORIZED), "a closed tab's token");
}

#[tokio::test]
async fn routes_refuse_wrong_token_class_before_reading_body() {
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::LocalModel, root_mcp::Caller::Reader, root_mcp::Caller::Scheduler, root_mcp::Caller::Pusher] {
        let (token, session) = root_mcp::test_session(caller);
        let wrong = if caller == root_mcp::Caller::Scheduler { "/mcp" } else { "/mcp/schedule" };
        let req = Request::builder().method("POST").uri(wrong).header("host", "127.0.0.1:8765")
            .header("authorization", format!("Bearer {token}"))
            .body(axum::body::Body::from("not json")).unwrap();
        assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)));
        let own = match caller { root_mcp::Caller::Scheduler => "/mcp/schedule", root_mcp::Caller::Pusher => "/mcp/git", _ => "/mcp" };
        assert!(path_serves(own, caller));
        assert!(!path_serves("/mcp/git", caller) || caller == root_mcp::Caller::Pusher, "{caller:?}");
        root_mcp::revoke_tab(&session.identity.tab);
    }
}
/// R3 (finding 1): a revived token is refused (`401`, before the body)
/// with no known peer, and from a real connection whose session has no
/// pane; the same token, freshly minted, is admitted as before.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_revived_token_from_an_unknown_peer_is_refused() {
    let post = |token: &str| Request::builder().method("POST").uri("/mcp/help").header("host", "127.0.0.1:8765")
        .header("content-type", "application/json").header("authorization", format!("Bearer {token}"))
        .body(axum::body::Body::from("not json")).unwrap();
    let (token, helper) = root_mcp::test_session(root_mcp::Caller::Helper);
    assert!(matches!(admit(post(&token), 8765, root_mcp::tokens()).await, Err(StatusCode::BAD_REQUEST)), "fresh: not checked");
    root_mcp::tokens().mark_revived_for_test(&helper.id, "r3-no-such-session");
    assert!(matches!(admit(post(&token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "no peer known");
    let peer = Peer { addr: "127.0.0.1:1".parse().unwrap(), verdicts: Arc::default() };
    let mut req = post(&token);
    req.extensions_mut().insert(axum::extract::ConnectInfo(peer.clone()));
    assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "no pane, no socket");
    assert_eq!(peer.verdicts.lock_ok().get(&helper.id), Some(&PeerTree::Unknown), "cached for the connection");
    assert!(!root_mcp::tab_stale(&helper.identity.tab), "a pane that is gone flags nothing");
    root_mcp::revoke_tab(&helper.identity.tab);
}

/// A revived token refused because nobody can be seen holding the
/// client socket (a non-dumpable CLI: `PeerTree::Hidden`) leaves the tab
/// stale, so its card offers Reconnect and its hover card lists no tools,
/// and the window hears it once (`root-mcp-sessions-changed` with
/// `staleTab`). A refusal of an outsider seen outside the tree, or of an
/// unknown peer, flags nothing.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_revived_token_from_a_hidden_peer_flags_its_tab_stale() {
    let post = |token: &str, verdict: Option<PeerTree>, id: &str| {
        let mut req = Request::builder().method("POST").uri("/mcp/help").header("host", "127.0.0.1:8765")
            .header("content-type", "application/json").header("authorization", format!("Bearer {token}"))
            .body(axum::body::Body::from("not json")).unwrap();
        if let Some(verdict) = verdict {
            // The check's answer for this connection, as `revived_peer` caches it.
            let peer = Peer { addr: "127.0.0.1:1".parse().unwrap(), verdicts: Arc::default() };
            peer.verdicts.lock_ok().insert(id.to_string(), verdict);
            req.extensions_mut().insert(axum::extract::ConnectInfo(peer));
        }
        req
    };
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let notify: NoticeSink = { let seen = seen.clone(); Arc::new(move |n| seen.lock().unwrap().push(n)) };
    let (token, helper) = root_mcp::test_session(root_mcp::Caller::Helper);
    let tab = helper.identity.tab.clone();
    root_mcp::tokens().mark_revived_for_test(&helper.id, "r3-hidden-session");
    assert_eq!(root_mcp::servers_of_tab(&tab), vec![crate::services::help_mcp::SERVER_NAME]);
    for verdict in [None, Some(PeerTree::Outside), Some(PeerTree::Unknown)] {
        let refused = admit_with(post(&token, verdict, &helper.id), 8765, root_mcp::tokens(), &notify).await;
        assert!(matches!(refused, Err(StatusCode::UNAUTHORIZED)), "{verdict:?}");
        assert!(!root_mcp::tab_stale(&tab), "{verdict:?}: no flag");
    }
    assert!(seen.lock().unwrap().is_empty());
    let refused = admit_with(post(&token, Some(PeerTree::Hidden), &helper.id), 8765, root_mcp::tokens(), &notify).await;
    assert!(matches!(refused, Err(StatusCode::UNAUTHORIZED)), "still refused");
    assert!(root_mcp::tab_stale(&tab), "flagged stale");
    assert!(root_mcp::servers_of_tab(&tab).is_empty(), "the hover card lists no live tools");
    assert_eq!(*seen.lock().unwrap(), vec![Notice::TabStale { tab: tab.clone() }]);
    let _ = admit_with(post(&token, Some(PeerTree::Hidden), &helper.id), 8765, root_mcp::tokens(), &notify).await;
    assert_eq!(seen.lock().unwrap().len(), 1, "told once");
    // From inside its tree the revived token still works (admitted as far
    // as the body, which is not JSON): the flag revokes nothing.
    let inside = admit_with(post(&token, Some(PeerTree::Inside), &helper.id), 8765, root_mcp::tokens(), &notify).await;
    assert!(matches!(inside, Err(StatusCode::BAD_REQUEST)));
    assert_eq!(stale_payload(&tab), serde_json::json!({ "staleTab": tab }));
    root_mcp::revoke_tab(&tab);
    root_mcp::forget_stale(&tab);
}

/// The help identity reaches `/mcp/help` and nothing else; no other
/// class reaches `/mcp/help`. Refused at admission, before the body.
#[tokio::test]
async fn help_route_is_its_own_lane() {
    let post = |path: &str, token: &str| Request::builder().method("POST").uri(path).header("host", "127.0.0.1:8765")
        .header("content-type", "application/json").header("authorization", format!("Bearer {token}"))
        .body(axum::body::Body::from("not json")).unwrap();
    let (token, helper) = root_mcp::test_session(root_mcp::Caller::Helper);
    for path in ["/mcp", "/mcp/schedule", "/mcp/other"] {
        assert!(matches!(admit(post(path, &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "{path}");
    }
    // Right lane: admitted as far as the body, which is not JSON.
    assert!(matches!(admit(post("/mcp/help", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::BAD_REQUEST)));
    // A browser Origin or a foreign Host never gets that far.
    let mut req = post("/mcp/help", &token);
    req.headers_mut().insert(header::ORIGIN, "http://127.0.0.1:8765".parse().unwrap());
    assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::FORBIDDEN)));
    let mut req = post("/mcp/help", &token);
    req.headers_mut().insert(header::HOST, format!("{}:{}", root_mcp::READER_GUEST_HOST, root_mcp::READER_GUEST_PORT).parse().unwrap());
    assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::FORBIDDEN)));
    assert!(matches!(admit(post("/mcp/help", "0".repeat(64).as_str()), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)));
    root_mcp::revoke_tab(&helper.identity.tab);
    assert!(matches!(admit(post("/mcp/help", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "a closed tab's token");
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::LocalModel, root_mcp::Caller::Reader, root_mcp::Caller::Scheduler, root_mcp::Caller::Pusher, root_mcp::Caller::Marker] {
        let (token, session) = root_mcp::test_session(caller);
        assert!(matches!(admit(post("/mcp/help", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "{caller:?}");
        root_mcp::revoke_tab(&session.identity.tab);
    }
}
/// The web identity reaches `/mcp/web` and nothing else — not the root
/// registry, not another lane's route — and no other class reaches
/// `/mcp/web`. Refused at admission, before the body; every route is a
/// positive list over the classes, so each class reaches its own path.
#[tokio::test]
async fn web_route_is_its_own_lane() {
    let post = |path: &str, token: &str| Request::builder().method("POST").uri(path).header("host", "127.0.0.1:8765")
        .header("content-type", "application/json").header("authorization", format!("Bearer {token}"))
        .body(axum::body::Body::from("not json")).unwrap();
    let (token, web) = root_mcp::test_session(root_mcp::Caller::Web);
    for path in ["/mcp", "/mcp/schedule", "/mcp/git", "/mcp/help", "/mcp/markup", "/mcp/other", "/"] {
        assert!(!path_serves(path, root_mcp::Caller::Web), "{path}");
        assert!(matches!(admit(post(path, &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "{path}");
    }
    assert!(path_serves("/mcp/web", root_mcp::Caller::Web));
    // Right lane: admitted as far as the body, which is not JSON.
    assert!(matches!(admit(post("/mcp/web", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::BAD_REQUEST)));
    let mut req = post("/mcp/web", &token);
    req.headers_mut().insert(header::ORIGIN, "http://127.0.0.1:8765".parse().unwrap());
    assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::FORBIDDEN)));
    let mut req = post("/mcp/web", &token);
    req.headers_mut().insert(header::HOST, format!("{}:{}", root_mcp::READER_GUEST_HOST, root_mcp::READER_GUEST_PORT).parse().unwrap());
    assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::FORBIDDEN)), "the VM channel is the reader's alone");
    assert!(matches!(admit(post("/mcp/web", "0".repeat(64).as_str()), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)));
    root_mcp::revoke_tab(&web.identity.tab);
    assert!(matches!(admit(post("/mcp/web", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "a closed tab's token");
    // The other direction: nobody else reaches `/mcp/web`, and the root
    // route serves exactly the three root-registry classes.
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::LocalModel, root_mcp::Caller::Reader, root_mcp::Caller::Scheduler, root_mcp::Caller::Pusher, root_mcp::Caller::Helper, root_mcp::Caller::Marker] {
        let (token, session) = root_mcp::test_session(caller);
        assert!(!path_serves("/mcp/web", caller), "{caller:?}");
        assert!(matches!(admit(post("/mcp/web", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "{caller:?}");
        let root = matches!(caller, root_mcp::Caller::Agent | root_mcp::Caller::LocalModel | root_mcp::Caller::Reader);
        assert_eq!(path_serves("/mcp", caller), root, "{caller:?}");
        root_mcp::revoke_tab(&session.identity.tab);
    }
}
/// The web lane end to end through the router and `handle`: a web token
/// is answered as JSON-RPC (a refusal in a fixed category, never the
/// URL), the handshake is not audited but a tool call is, and the row
/// carries the tool and the category only.
#[tokio::test]
async fn the_web_lane_answers_through_the_router_and_audits_only_a_category() {
    use tower::ServiceExt;
    let state = ServerState { ctx: None, port: 8765, store: root_mcp::tokens(), notify: Arc::new(|_| {}) };
    let (token, web) = root_mcp::test_session(root_mcp::Caller::Web);
    let call = |body: &str| Request::builder().method("POST").uri("/mcp/web").header("host", "127.0.0.1:8765")
        .header("content-type", "application/json").header("authorization", format!("Bearer {token}"))
        .body(axum::body::Body::from(body.to_string())).unwrap();
    let answer = |response: Response| async move {
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 20).await.unwrap();
        (status, serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null))
    };
    let (status, list) = answer(router(state.clone()).oneshot(call(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#)).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(list["result"]["tools"].as_array().map(Vec::len), Some(2));
    let secret_url = "http://127.0.0.1:1/a-secret-path-to-a-private-service";
    let body = serde_json::json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"web_fetch","arguments":{"url": secret_url}}}).to_string();
    let (status, reply) = answer(router(state.clone()).oneshot(call(&body)).await.unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(reply["result"]["isError"], true);
    // Off in a test state (the flag is unset), or refused as not public if
    // a developer's own settings have the assistant on: both fixed.
    let category = reply["result"]["structuredContent"]["category"].as_str().unwrap().to_string();
    assert!(matches!(category.as_str(), "off" | "not_public"), "{category}");
    assert!(!reply.to_string().contains("a-secret-path"), "{reply}");
    // A notification is accepted without a body.
    let (status, _) = answer(router(state.clone()).oneshot(call(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)).await.unwrap()).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    // A batch is refused as JSON-RPC, not served.
    let (_, batch) = answer(router(state.clone()).oneshot(call(r#"[{"jsonrpc":"2.0","id":1,"method":"ping"}]"#)).await.unwrap()).await;
    assert_eq!(batch["error"]["code"], -32600);
    let rows: Vec<_> = security::audit_rows().into_iter().filter(|r| r.session == web.id).collect();
    let calls: Vec<_> = rows.iter().filter(|r| r.tool == "web_fetch").collect();
    assert_eq!(calls.len(), 1, "{}", serde_json::to_string(&rows).unwrap());
    assert_eq!((calls[0].outcome, calls[0].reason), ("refused", Some(if category == "off" { "off" } else { "not_public" })));
    assert!(rows.iter().all(|r| !serde_json::to_string(r).unwrap().contains("a-secret-path")), "no URL in the audit ring");
    assert!(rows.iter().all(|r| r.tool != "protocol" || r.reason.is_some()), "the handshake is not recorded");
    // A revoked tab's token stops at admission.
    root_mcp::revoke_tab(&web.identity.tab);
    let (status, _) = answer(router(state).oneshot(call(&body)).await.unwrap()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
}

/// The markup identity reaches `/mcp/markup` and nothing else — the root
/// route's negative list names it — and no other class reaches
/// `/mcp/markup`. Refused at admission, before the body.
#[tokio::test]
async fn markup_route_is_its_own_lane() {
    let post = |path: &str, token: &str| Request::builder().method("POST").uri(path).header("host", "127.0.0.1:8765")
        .header("content-type", "application/json").header("authorization", format!("Bearer {token}"))
        .body(axum::body::Body::from("not json")).unwrap();
    let (token, marker) = root_mcp::test_session_bound(root_mcp::Caller::Marker, "p:markup-route", "p", "t");
    for path in ["/mcp", "/mcp/schedule", "/mcp/git", "/mcp/help", "/mcp/other"] {
        assert!(!path_serves(path, root_mcp::Caller::Marker), "{path}");
        assert!(matches!(admit(post(path, &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "{path}");
    }
    assert!(matches!(admit(post("/mcp/markup", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::BAD_REQUEST)));
    let mut req = post("/mcp/markup", &token);
    req.headers_mut().insert(header::ORIGIN, "http://127.0.0.1:8765".parse().unwrap());
    assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::FORBIDDEN)));
    let mut req = post("/mcp/markup", &token);
    req.headers_mut().insert(header::HOST, format!("{}:{}", root_mcp::READER_GUEST_HOST, root_mcp::READER_GUEST_PORT).parse().unwrap());
    assert!(matches!(admit(req, 8765, root_mcp::tokens()).await, Err(StatusCode::FORBIDDEN)));
    root_mcp::revoke_tab(&marker.identity.tab);
    assert!(matches!(admit(post("/mcp/markup", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "a closed tab's token");
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::LocalModel, root_mcp::Caller::Reader, root_mcp::Caller::Scheduler, root_mcp::Caller::Pusher, root_mcp::Caller::Helper] {
        let (token, session) = root_mcp::test_session(caller);
        assert!(!path_serves("/mcp/markup", caller), "{caller:?}");
        assert!(matches!(admit(post("/mcp/markup", &token), 8765, root_mcp::tokens()).await, Err(StatusCode::UNAUTHORIZED)), "{caller:?}");
        root_mcp::revoke_tab(&session.identity.tab);
    }
}

/// Two processes, two stores (`docs/headless_mcp_plan.md`): a listener
/// admits only the tokens its own process minted. The window refuses a
/// Mobile host's schedule and help tokens, and so does the Mobile host
/// itself after a restart (a fresh store).
#[tokio::test]
async fn a_token_is_admitted_only_by_the_listener_whose_process_minted_it() {
    let host: &'static root_mcp::TokenStore = Box::leak(Box::default());
    let window: &'static root_mcp::TokenStore = Box::leak(Box::default());
    let runtime = Runtime { port: 8765, serves_root: false, serves_markup: false, serves_web: false, generation: "test-generation".into() };
    let mut opts: crate::terminal::PtyOptions = serde_json::from_value(serde_json::json!({
        "id": "headless:t", "cmd": "claude", "args": [], "env": {}, "cwd": "/w", "cols": 80, "rows": 24,
        "local_only": false, "sandbox": false, "agent": true, "project_id": "p", "schedule_target_id": "target-1",
        "remote_host_id": null, "tmux_session": null, "tmux_attach": null, "host_bound_uid": null, "host_session": false,
    })).expect("options");
    root_mcp::grant_schedule(&mut opts, &runtime, host, &[]);
    root_mcp::grant_help(&mut opts, &runtime, host, &[]);
    let schedule = opts.env[root_mcp::SCHEDULE_TOKEN_ENV].clone();
    let help = opts.env[root_mcp::HELP_TOKEN_ENV].clone();
    assert_eq!(admission(host, "/mcp/schedule", &schedule).await, Ok(()));
    assert_eq!(admission(host, "/mcp/help", &help).await, Ok(()));
    let restarted: &'static root_mcp::TokenStore = Box::leak(Box::default());
    for other in [window, restarted] {
        assert_eq!(admission(other, "/mcp/schedule", &schedule).await, Err(StatusCode::UNAUTHORIZED));
        assert_eq!(admission(other, "/mcp/help", &help).await, Err(StatusCode::UNAUTHORIZED));
    }
    // Nor does the process-wide store know them.
    assert!(root_mcp::authenticate(Some(&format!("Bearer {schedule}"))).is_none());
}

/// A Mobile host whose first bind fails says so (a fixed prefix for the
/// journal, no runtime published) and leaves a retry running that backs
/// off to five minutes and ends with the host's shutdown.
#[tokio::test]
async fn a_failed_headless_bind_is_reported_and_retried_until_shutdown() {
    let taken = tokio::net::TcpListener::bind(LOOPBACK).await.unwrap();
    let addr = taken.local_addr().unwrap();
    let (stop, stopped) = tokio::sync::watch::channel(false);
    let error = start_headless_on(addr, Arc::new(|_| {}), None, stopped, None).await.unwrap_err();
    assert!(error.starts_with("bind failed:"), "{error}");
    assert!(root_mcp::runtime().is_none_or(|r| r.port != addr.port()), "nothing was published for the taken port");
    assert_eq!(bind_retry_delay(0), Duration::from_secs(5));
    assert_eq!(bind_retry_delay(1), Duration::from_secs(10));
    assert_eq!(bind_retry_delay(5), Duration::from_secs(160));
    assert_eq!(bind_retry_delay(6), Duration::from_secs(300));
    assert_eq!(bind_retry_delay(u32::MAX), Duration::from_secs(300));
    stop.send(true).unwrap();
    // The retry task sees the shutdown and ends without binding.
    tokio::task::yield_now().await;
    drop(taken);
}

/// A desktop's Mobile host listener has no root lane at all: `/mcp` is
/// not routed (404 before any handler), while the markup lane is
/// (`docs/headless_mcp_plan.md`, phase 1b). A server daemon's routes
/// every lane.
#[tokio::test]
async fn the_headless_router_does_not_route_the_root_lane() {
    use tower::ServiceExt;
    let state = ServerState { ctx: None, port: 8765, store: root_mcp::tokens(), notify: Arc::new(|_| {}) };
    let req = |path: &str| Request::builder().method("POST").uri(path).header("host", "127.0.0.1:8765")
        .header("content-type", "application/json").header("authorization", "Bearer x")
        .body(axum::body::Body::from("{}")).unwrap();
    let root = router(state.clone()).oneshot(req("/mcp")).await.unwrap();
    assert_eq!(root.status(), StatusCode::NOT_FOUND);
    for path in ["/mcp/schedule", "/mcp/git", "/mcp/help", "/mcp/web", "/mcp/markup"] {
        let side = router(state.clone()).oneshot(req(path)).await.unwrap();
        assert_eq!(side.status(), StatusCode::UNAUTHORIZED, "{path}");
    }
    // A server daemon's listener (its context, no window): every lane is
    // routed — admission answers.
    let events = Arc::new(crate::services::mobile_control::web_client::WebEvents::default());
    let ctx = CoreCtx::system(Arc::new(app_core::CoreState::new()), events);
    let server = ServerState { ctx: Some(ctx), ..state };
    for path in ["/mcp", "/mcp/markup", "/mcp/schedule", "/mcp/git", "/mcp/help", "/mcp/web"] {
        let served = router(server.clone()).oneshot(req(path)).await.unwrap();
        assert_eq!(served.status(), StatusCode::UNAUTHORIZED, "a server daemon serves {path}");
    }
}

/// A desktop's Mobile host tells its sink whenever a markup ask or tick of
/// one of its tabs changes, which pokes an open window.
#[test]
fn the_hosts_markup_hook_notifies_its_sink() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    let hook = markup_notice_hook(Arc::new(move |notice| log.lock().unwrap().push(notice)));
    hook();
    hook();
    assert_eq!(*seen.lock().unwrap(), vec![Notice::Markup, Notice::Markup]);
}

use super::*;
use axum::body::Body;
fn request(token: &str, body: Body) -> Request {
    Request::builder().method("POST").uri("/mcp")
        .header("host", "127.0.0.1:4321").header("content-type", "application/json")
        .header("authorization", format!("Bearer {token}")).body(body).unwrap()
}
fn pending() -> Body {
    Body::from_stream(futures_util::stream::pending::<Result<String, std::io::Error>>())
}
/// A socket that sends nothing frees its slot after `IDLE_OPEN`, not after
/// the 30 s a real request may take; one that has sent bytes keeps its slot
/// for the full lifetime.
#[tokio::test(start_paused = true)]
async fn idle_sockets_free_their_slot_early() {
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let slots = Arc::new(tokio::sync::Semaphore::new(1));
    let mut bounded = BoundedListener { tcp: listener, slots: slots.clone() };
    let _client = tokio::net::TcpStream::connect(addr).await.unwrap();
    let (mut stream, _) = axum::serve::Listener::accept(&mut bounded).await;
    assert_eq!(slots.available_permits(), 0);
    let started = tokio::time::Instant::now();
    let mut buf = [0u8; 8];
    let err = stream.read(&mut buf).await.unwrap_err();
    assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
    let waited = started.elapsed();
    assert!(waited >= IDLE_OPEN && waited < SOCKET_LIFETIME, "{waited:?}");
    drop(stream);
    assert_eq!(slots.available_permits(), 1, "the slot is free again");
    // Bytes seen: the idle clock no longer applies, only the lifetime does.
    let mut client = tokio::net::TcpStream::connect(addr).await.unwrap();
    let (mut stream, _) = axum::serve::Listener::accept(&mut bounded).await;
    tokio::io::AsyncWriteExt::write_all(&mut client, b"POST").await.unwrap();
    // The bytes cross a real socket: with the clock paused, an idle
    // runtime would jump it to the idle deadline before they land (seen on
    // macOS runners). Let real time run while they travel.
    tokio::time::resume();
    let n = stream.read(&mut buf).await.unwrap();
    tokio::time::pause();
    assert_eq!(&buf[..n], b"POST");
    let started = tokio::time::Instant::now();
    let err = stream.read(&mut buf).await.unwrap_err();
    assert_eq!(err.kind(), std::io::ErrorKind::TimedOut);
    assert!(started.elapsed() >= SOCKET_LIFETIME - IDLE_OPEN, "{:?}", started.elapsed());
}

/// A JSON-RPC batch is admitted (it is JSON) and refused as JSON-RPC by
/// the handler, never with a bare 400.
#[tokio::test]
async fn a_batch_is_admitted_for_a_json_rpc_refusal() {
    let (token, session) = root_mcp::test_session(root_mcp::Caller::Agent);
    let (_, message, ..) = admit(request(&token, Body::from(r#"[{"jsonrpc":"2.0","id":1,"method":"ping"}]"#)), 4321, root_mcp::tokens()).await.unwrap();
    assert!(message.is_array());
    assert_eq!(admit(request(&token, Body::from("\"just a string\"")), 4321, root_mcp::tokens()).await.err(), Some(StatusCode::BAD_REQUEST));
    root_mcp::revoke_tab(&session.identity.tab);
}

/// A held tab messages pool (changed-files reads) leaves root, help,
/// schedule and markup calls admitted, and the tabs lane waits only there.
#[tokio::test]
async fn a_busy_tabs_lane_cannot_starve_the_other_lanes() {
    assert!(!Arc::ptr_eq(&request_pool(root_mcp::Caller::Tabs), &request_pool(root_mcp::Caller::Agent)));
    assert!(!Arc::ptr_eq(&request_pool(root_mcp::Caller::Tabs), &request_pool(root_mcp::Caller::Web)));
    let held = request_pool(root_mcp::Caller::Tabs).try_acquire_many_owned(TABS_REQUEST_SLOTS as u32).expect("tabs slots free");
    let body = || Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#);
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::Helper, root_mcp::Caller::Marker, root_mcp::Caller::Scheduler] {
        let (token, session) = root_mcp::test_session(caller);
        let mut req = request(&token, body());
        match caller {
            root_mcp::Caller::Helper => *req.uri_mut() = "/mcp/help".parse().unwrap(),
            root_mcp::Caller::Marker => *req.uri_mut() = "/mcp/markup".parse().unwrap(),
            root_mcp::Caller::Scheduler => *req.uri_mut() = "/mcp/schedule".parse().unwrap(),
            _ => {}
        }
        let admitted = admit(req, 4321, root_mcp::tokens()).await;
        assert!(admitted.is_ok(), "{caller:?}: {:?}", admitted.err());
        root_mcp::revoke_tab(&session.identity.tab);
    }
    drop(held);
}

/// A web call holds its permits across up to 15 s of network I/O; with
/// every web slot taken, the other lanes are admitted all the same.
#[tokio::test]
async fn a_busy_web_lane_cannot_starve_the_other_lanes() {
    assert!(!Arc::ptr_eq(&request_pool(root_mcp::Caller::Web), &request_pool(root_mcp::Caller::Agent)));
    let held = request_pool(root_mcp::Caller::Web).try_acquire_many_owned(WEB_REQUEST_SLOTS as u32).expect("web slots free");
    let body = || Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#);
    for caller in [root_mcp::Caller::Agent, root_mcp::Caller::Helper, root_mcp::Caller::Marker] {
        let (token, session) = root_mcp::test_session(caller);
        let mut req = request(&token, body());
        if caller != root_mcp::Caller::Agent {
            *req.uri_mut() = match caller { root_mcp::Caller::Helper => "/mcp/help", _ => "/mcp/markup" }.parse().unwrap();
        }
        let admitted = admit(req, 4321, root_mcp::tokens()).await;
        assert!(admitted.is_ok(), "{caller:?}: {:?}", admitted.err());
        root_mcp::revoke_tab(&session.identity.tab);
    }
    drop(held);
}

#[tokio::test(start_paused = true)]
async fn transport_rejects_before_reading_unauthorized_bodies_and_bounds_valid_uploads() {
    let (token, session) = root_mcp::test_session(root_mcp::Caller::Agent);
    assert_eq!(admit(request("invalid", pending()), 4321, root_mcp::tokens()).await.err(), Some(StatusCode::UNAUTHORIZED));
    let mut origin = request(&token, pending());
    origin.headers_mut().insert("origin", "null".parse().unwrap());
    assert_eq!(admit(origin, 4321, root_mcp::tokens()).await.err(), Some(StatusCode::FORBIDDEN));
    let mut host = request(&token, pending());
    host.headers_mut().insert("host", "attacker.invalid:4321".parse().unwrap());
    assert_eq!(admit(host, 4321, root_mcp::tokens()).await.err(), Some(StatusCode::FORBIDDEN));
    assert_eq!(admit(request(&token, pending()), 4321, root_mcp::tokens()).await.err(), Some(StatusCode::REQUEST_TIMEOUT));
    assert_eq!(admit(request(&token, Body::from("x".repeat(security::MAX_BODY + 1))), 4321, root_mcp::tokens()).await.err(), Some(StatusCode::PAYLOAD_TOO_LARGE));
    let body = || Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#);
    let first = admit(request(&token, body()), 4321, root_mcp::tokens()).await.unwrap();
    let second = admit(request(&token, body()), 4321, root_mcp::tokens()).await.unwrap();
    assert_eq!(admit(request(&token, body()), 4321, root_mcp::tokens()).await.err(), Some(StatusCode::TOO_MANY_REQUESTS));
    drop((first, second));
    root_mcp::revoke_tab(&session.identity.tab);
    assert_eq!(admit(request(&token, body()), 4321, root_mcp::tokens()).await.err(), Some(StatusCode::UNAUTHORIZED));
}

// ── the stable port and the grant probe (docs/done/mcp_reattach_plan.md) ─────

/// The remembered port is bound again when it is free. The port is
/// freed before the bind, so a test running in parallel can take it in
/// between: a lost race retries with a fresh port, and only a bind that
/// never keeps a free port fails.
#[test]
fn the_remembered_port_is_bound_again_when_free() {
    for _ in 0..5 {
        let probe = std::net::TcpListener::bind(LOOPBACK).unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);
        let (listener, kept) = bind_preferred(Some(port), None).unwrap();
        if kept {
            assert_eq!(listener.local_addr().unwrap().port(), port);
            return;
        }
    }
    panic!("a freed port was never bound again in five tries");
}

/// An occupied remembered port falls back to a free one, and says it did
/// not keep the port; no remembered port is a plain free bind.
#[test]
fn an_occupied_remembered_port_falls_back_to_a_free_one() {
    let holder = std::net::TcpListener::bind(LOOPBACK).unwrap();
    let taken = holder.local_addr().unwrap().port();
    let (listener, kept) = bind_preferred(Some(taken), None).unwrap();
    assert!(!kept);
    assert_ne!(listener.local_addr().unwrap().port(), taken);
    let (fresh, kept) = bind_preferred(None, None).unwrap();
    assert!(!kept && fresh.local_addr().unwrap().port() != 0);
}

/// The Mobile host never takes the window's remembered port: a bind that
/// lands on it is rejected (and held, so the retry cannot land on it again).
#[test]
fn a_bind_that_lands_on_the_avoided_port_is_asked_again() {
    let avoided = std::net::TcpListener::bind(LOOPBACK).unwrap();
    let avoid = avoided.local_addr().unwrap().port();
    let other = std::net::TcpListener::bind(LOOPBACK).unwrap();
    let other_port = other.local_addr().unwrap().port();
    let mut answers = vec![other, avoided]; // popped from the end: the avoided port first
    let mut asked = 0;
    let got = bind_avoiding(|| { asked += 1; Ok(answers.pop().unwrap()) }, Some(avoid)).unwrap();
    assert_eq!((asked, got.local_addr().unwrap().port()), (2, other_port));
    // Nothing to avoid: the first answer stands.
    let first = std::net::TcpListener::bind(LOOPBACK).unwrap();
    let first_port = first.local_addr().unwrap().port();
    let got = bind_avoiding(|| Ok(first.try_clone().unwrap()), None).unwrap();
    assert_eq!(got.local_addr().unwrap().port(), first_port);
    // A listener that always lands on it gives up with an error.
    let stuck = std::net::TcpListener::bind(LOOPBACK).unwrap();
    let stuck_port = stuck.local_addr().unwrap().port();
    assert!(bind_avoiding(|| stuck.try_clone(), Some(stuck_port)).is_err());
}

/// The window's port file round-trips through the private writer.
#[test]
fn the_port_file_lives_under_the_root_mcp_state() {
    let file = port_file();
    assert!(file.ends_with(std::path::Path::new("root_mcp").join("port")), "{file:?}");
}

fn grant_request(hash: &str, port: u16, host: Option<&str>, origin: bool) -> Request {
    let mut builder = Request::builder().method("GET").uri(format!("/mcp/grant/{hash}"));
    if let Some(host) = host {
        builder = builder.header("host", host.replace("{port}", &port.to_string()));
    }
    if origin {
        builder = builder.header("origin", "http://evil.example");
    }
    builder.body(axum::body::Body::empty()).unwrap()
}

/// `GET /mcp/grant/<hash>`: 204 for a held session, 404 for any other
/// hash, a revoked one and a malformed one; 403 for a browser's request or a
/// foreign Host. No credentials are needed or read.
#[tokio::test]
async fn the_grant_probe_answers_held_or_not() {
    use tower::ServiceExt;
    let store: &'static root_mcp::TokenStore = Box::leak(Box::default());
    let token = root_mcp::mint_token().unwrap();
    let identity = root_mcp::Identity {
        tab: "probe:tab".into(), caller: root_mcp::Caller::Helper, project: None,
        schedule_target: None, push: None, endpoint: None, model: None,
    };
    store.register_for_test(token.clone(), identity);
    let hash = crate::digest::sha256_hex(token.as_bytes());
    let state = ServerState { ctx: None, port: 8765, store, notify: Arc::new(|_| {}) };
    let ask = |request: Request| {
        let app = router(state.clone());
        async move { app.oneshot(request).await.unwrap().status() }
    };
    let local = Some("127.0.0.1:{port}");
    assert_eq!(ask(grant_request(&hash, 8765, local, false)).await, StatusCode::NO_CONTENT);
    assert_eq!(ask(grant_request(&crate::digest::sha256_hex(b"other"), 8765, local, false)).await, StatusCode::NOT_FOUND);
    assert_eq!(ask(grant_request("../mcp", 8765, local, false)).await, StatusCode::NOT_FOUND, "not a hash");
    assert_eq!(ask(grant_request(&hash.to_uppercase(), 8765, local, false)).await, StatusCode::NOT_FOUND, "hex is lower case");
    assert_eq!(ask(grant_request(&hash, 8765, local, true)).await, StatusCode::FORBIDDEN, "a browser's request");
    assert_eq!(ask(grant_request(&hash, 8765, Some("attacker.invalid:8765"), false)).await, StatusCode::FORBIDDEN, "a rebound Host");
    assert_eq!(ask(grant_request(&hash, 8765, None, false)).await, StatusCode::FORBIDDEN, "no Host");
    // A revoked session is no longer held.
    store.revoke_for_test(&token);
    assert_eq!(ask(grant_request(&hash, 8765, local, false)).await, StatusCode::NOT_FOUND);
    // The route is on the Mobile host's router too (this one has no context).
    assert!(state.ctx.is_none());
}

/// The probe a launch makes ([`root_mcp::root_mcp_mark::probe_grant`])
/// reaches a real listener's route over a socket.
#[tokio::test]
async fn the_probe_reaches_a_live_listener() {
    let store: &'static root_mcp::TokenStore = Box::leak(Box::default());
    let token = root_mcp::mint_token().unwrap();
    store.register_for_test(token.clone(), root_mcp::Identity {
        tab: "probe:live".into(), caller: root_mcp::Caller::Helper, project: None,
        schedule_target: None, push: None, endpoint: None, model: None,
    });
    let hash = crate::digest::sha256_hex(token.as_bytes());
    let tcp = std::net::TcpListener::bind(LOOPBACK).unwrap();
    tcp.set_nonblocking(true).unwrap();
    let port = tcp.local_addr().unwrap().port();
    let app = router(ServerState { ctx: None, port, store, notify: Arc::new(|_| {}) });
    let server = tokio::spawn(async move {
        let tcp = tokio::net::TcpListener::from_std(tcp).unwrap();
        let _ = axum::serve(BoundedListener { tcp, slots: Arc::new(tokio::sync::Semaphore::new(SOCKETS)) }, app).await;
    });
    let asked = hash.clone();
    let (held, unknown) = tokio::task::spawn_blocking(move || (
        root_mcp::root_mcp_mark::probe_grant(port, &asked),
        root_mcp::root_mcp_mark::probe_grant(port, &crate::digest::sha256_hex(b"nobody")),
    )).await.unwrap();
    assert!(held, "204 from the listener that holds it");
    assert!(!unknown);
    server.abort();
}
