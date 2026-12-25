//! The runtime route: the pure parts on every OS, the relay over a temporary
//! Unix socket on Unix. Fake tokens and keys only; the machine is an RFC 2606
//! name and nothing dials it (the owner check is the test backend's).

use super::*;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicUsize, Ordering as AtomicOrdering};
use std::sync::Arc;

const ID: &str = "rt-relay001";
const OTHER: &str = "rt-relay002";
/// A fake server key, never a real-looking provider shape.
const FAKE_KEY: &str = "sk-test-runtime-fake";

fn binding() -> HostBinding {
    let spec = serde_json::from_value(serde_json::json!({ "user": "bob", "host": "lab.example", "port": 22, "remote_path": "" })).unwrap();
    HostBinding {
        spec,
        target_key: "bob@lab.example:22".into(),
        remote_port: 8000,
        remote_prefix: "/engines".into(),
        remote_listener_uid: None,
        source: crate::services::local_runtime::host_bound::HostSource::GlobalMachine("m1".into()),
    }
}

fn row(socket: std::path::PathBuf) -> RuntimeRow {
    RuntimeRow {
        socket: crate::services::port_forward::BoundSocket::record(&socket),
        master_pid: None,
        control_path: std::path::PathBuf::from("ctl"),
        target_key: "bob@lab.example:22".into(),
        connection: "c1".into(),
        remote: IpAddr::V4(Ipv4Addr::LOCALHOST),
        remote_port: 8000,
    }
}

/// Fixed answers, and what the route asked.
struct Fixed {
    binding: Mutex<Option<HostBinding>>,
    row: Mutex<Option<RuntimeRow>>,
    key: Mutex<Option<String>>,
    check: Mutex<Result<IpAddr, OwnerRefusal>>,
    looked_up: AtomicUsize,
    checks: AtomicUsize,
    closes: AtomicUsize,
    notes: Mutex<Vec<Option<HostRefusalNote>>>,
}

impl Fixed {
    fn new(row: Option<RuntimeRow>) -> Arc<Fixed> {
        Arc::new(Fixed {
            binding: Mutex::new(Some(binding())),
            row: Mutex::new(row),
            key: Mutex::new(Some(FAKE_KEY.into())),
            check: Mutex::new(Ok(IpAddr::V4(Ipv4Addr::LOCALHOST))),
            looked_up: AtomicUsize::new(0),
            checks: AtomicUsize::new(0),
            closes: AtomicUsize::new(0),
            notes: Mutex::new(Vec::new()),
        })
    }
    fn set_check(&self, answer: Result<IpAddr, OwnerRefusal>) {
        *self.check.lock_ok() = answer;
    }
    fn n(counter: &AtomicUsize) -> usize {
        counter.load(AtomicOrdering::SeqCst)
    }
}

impl Backend for Fixed {
    fn binding(&self, _: &str) -> Option<HostBinding> {
        self.looked_up.fetch_add(1, AtomicOrdering::SeqCst);
        self.binding.lock_ok().clone()
    }
    fn row(&self, _: &str) -> Option<RuntimeRow> {
        self.row.lock_ok().clone()
    }
    fn key(&self, _: &str) -> Option<String> {
        self.key.lock_ok().clone()
    }
    fn check(&self, _: &HostBinding, _: &RuntimeRow) -> Result<IpAddr, OwnerRefusal> {
        self.checks.fetch_add(1, AtomicOrdering::SeqCst);
        self.check.lock_ok().clone()
    }
    fn close(&self, _: &str) {
        self.closes.fetch_add(1, AtomicOrdering::SeqCst);
        *self.row.lock_ok() = None;
    }
    fn note(&self, _: &str, note: Option<HostRefusalNote>) {
        self.notes.lock_ok().push(note);
    }
}

// ── Pure ────────────────────────────────────────────────────────────────────

#[test]
fn the_allowlist_is_exact() {
    let (get, post) = (Method::GET, Method::POST);
    for (method, rest) in [
        (&get, "/v1/models"),
        (&post, "/v1/chat/completions"),
        (&post, "/v1/responses"),
        (&post, "/v1/messages"),
        (&post, "/v1/messages/count_tokens"),
    ] {
        assert!(route_allowed(method, rest), "{method} {rest}");
    }
    for (method, rest) in [
        (&post, "/v1/models"),
        (&get, "/v1/chat/completions"),
        (&get, "/v1/messages"),
        (&Method::DELETE, "/v1/responses"),
        (&Method::PUT, "/v1/messages"),
        (&Method::OPTIONS, "/v1/models"),
        (&Method::HEAD, "/v1/models"),
        (&get, "/v1/models/qwen3"),
        (&get, "/v1/models/"),
        (&post, "/v1/responses/abc"),
        (&post, "/v1/messages/batches"),
        (&get, "/v1/../v1/models"),
        (&get, "/v1/./models"),
        (&get, "/v1/%2e%2e/models"),
        (&get, "/v1%2Fmodels"),
        (&get, "/v1%2fmodels"),
        (&get, "//v1/models"),
        (&get, "/V1/models"),
        (&get, "/models"),
        (&get, "/api/tags"),
        (&post, "/api/pull"),
        (&get, "/metrics"),
        (&get, ""),
        (&get, "/"),
        (&get, "/v1/models?x=1"),
    ] {
        assert!(!route_allowed(method, rest), "{method} {rest}");
    }
}

#[test]
fn the_route_splits_on_the_runtime_id() {
    assert_eq!(split("/runtime/rt-relay001/v1/models"), Some(("rt-relay001", "/v1/models")));
    assert_eq!(split("/runtime/rt-relay001"), None);
    assert_eq!(split("/runtime//v1/models"), Some(("", "/v1/models")));
    assert!(is_runtime_path("/runtime") && is_runtime_path("/runtime/x") && !is_runtime_path("/runtimes/x") && !is_runtime_path("/anthropic/v1"));
    assert_eq!(base_url_on(4321, ID), "http://127.0.0.1:4321/runtime/rt-relay001");
}

#[test]
fn the_token_is_one_bearer_or_x_api_key_value() {
    let headers = |pairs: &[(&str, &str)]| {
        let mut h = HeaderMap::new();
        for (k, v) in pairs {
            h.append(axum::http::HeaderName::from_bytes(k.as_bytes()).unwrap(), HeaderValue::from_str(v).unwrap());
        }
        h
    };
    assert_eq!(presented_token(&headers(&[("authorization", "Bearer t1")])).as_deref(), Some("t1"));
    assert_eq!(presented_token(&headers(&[("x-api-key", "t1")])).as_deref(), Some("t1"));
    assert_eq!(presented_token(&headers(&[("authorization", "Bearer t1"), ("x-api-key", "t1")])).as_deref(), Some("t1"));
    for refused in [
        headers(&[]),
        headers(&[("authorization", "Bearer t1"), ("x-api-key", "t2")]),
        headers(&[("authorization", "Basic dDE6")]),
        headers(&[("authorization", "Bearer ")]),
        headers(&[("x-api-key", "")]),
        headers(&[("x-api-key", "t1"), ("x-api-key", "t1")]),
        headers(&[("authorization", "Bearer t1"), ("authorization", "Bearer t1")]),
    ] {
        assert_eq!(presented_token(&refused), None, "{refused:?}");
    }
}

/// The recheck book over an injected clock: checked before the first forward,
/// then at most once every [`RECHECK_EVERY`]; while one runs, other requests
/// are refused at once and never wait; a connection failure asks for one now.
#[test]
fn the_owner_recheck_runs_at_most_once_a_minute_and_after_a_failure() {
    let book = Rechecks::default();
    let t0 = Instant::now();
    assert_eq!(book.gate(ID, t0), Gate::Run, "before the first forward");
    assert_eq!(book.gate(ID, t0), Gate::Busy, "never two at once, never waiting");
    assert_eq!(book.gate(OTHER, t0), Gate::Run, "per runtime");
    book.done(ID, t0, true);
    assert_eq!(book.gate(ID, t0 + Duration::from_secs(1)), Gate::Pass);
    assert_eq!(book.gate(ID, t0 + Duration::from_secs(59)), Gate::Pass);
    assert_eq!(book.gate(ID, t0 + RECHECK_EVERY), Gate::Run, "due after a minute");
    book.done(ID, t0 + RECHECK_EVERY, true);
    assert_eq!(book.gate(ID, t0 + RECHECK_EVERY + Duration::from_secs(30)), Gate::Pass);
    // A connection failure: checked now.
    assert!(book.failed(ID));
    assert!(!book.failed(ID), "one is running: not a second");
    assert_eq!(book.gate(ID, t0 + RECHECK_EVERY + Duration::from_secs(31)), Gate::Busy);
    book.done(ID, t0 + RECHECK_EVERY, true);
    // The failure seen while it ran asks for another before the next forward.
    assert_eq!(book.gate(ID, t0 + RECHECK_EVERY + Duration::from_secs(32)), Gate::Run);
    // A check that did not pass leaves the next request checking again.
    book.done(ID, t0 + RECHECK_EVERY + Duration::from_secs(32), false);
    assert_eq!(book.gate(ID, t0 + RECHECK_EVERY + Duration::from_secs(33)), Gate::Run);
    // A claim dropped by a panicking check is released, unpassed.
    let rechecks = Rechecks::default();
    assert_eq!(rechecks.gate(ID, t0), Gate::Run);
    let caught = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _claim = Claim { rechecks: &rechecks, id: ID, started: t0, passed: false };
        panic!("check died");
    }));
    assert!(caught.is_err());
    assert_eq!(rechecks.gate(ID, t0), Gate::Run, "released, and due");
}

/// Each verdict of the owner check: the forward's own remote end passes and
/// clears a note; another address, a refused owner (noted), an unreadable one
/// (also after an accepted one) and nobody listening close the forward.
#[test]
fn a_recheck_that_does_not_pass_closes_the_forward() {
    let started = Instant::now();
    let cases = [
        (Ok(IpAddr::V4(Ipv4Addr::LOCALHOST)), Outcome::Passed, 0),
        (Ok(IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)), Outcome::Moved, 1),
        (Err(OwnerRefusal::Refused { uid: 1002, account: Some("mallory".into()) }), Outcome::Refused, 1),
        (Err(OwnerRefusal::Unknown), Outcome::Unknown, 1),
        (Err(OwnerRefusal::Nobody), Outcome::Nobody, 1),
    ];
    for (answer, want, closes) in cases {
        let fixed = Fixed::new(Some(row("s".into())));
        let book = Rechecks::default();
        // Accepted once first, so `Unknown` is the "after an accepted owner" case.
        assert_eq!(book.gate(ID, started), Gate::Run);
        assert_eq!(recheck_blocking(&*fixed, &book, ID, &binding(), &row("s".into()), started), Outcome::Passed);
        fixed.set_check(answer.clone());
        assert_eq!(book.gate(ID, started + RECHECK_EVERY), Gate::Run);
        assert_eq!(recheck_blocking(&*fixed, &book, ID, &binding(), &row("s".into()), started + RECHECK_EVERY), want, "{answer:?}");
        assert_eq!(Fixed::n(&fixed.closes), closes, "{answer:?}");
        let notes = fixed.notes.lock_ok().clone();
        match want {
            Outcome::Refused => assert_eq!(notes.last(), Some(&Some(HostRefusalNote { uid: 1002, account: Some("mallory".into()) }))),
            Outcome::Passed => assert_eq!(notes.last(), Some(&None), "a passing check clears the note"),
            _ => assert!(notes.iter().skip(1).all(Option::is_none), "{notes:?}"),
        }
        let next = book.gate(ID, started + RECHECK_EVERY + Duration::from_secs(1));
        assert_eq!(next, if want == Outcome::Passed { Gate::Pass } else { Gate::Run }, "{answer:?}");
        assert_eq!(want.refusal().map(Refusal::status).unwrap_or(StatusCode::OK).is_success(), want == Outcome::Passed);
    }
}

#[test]
fn a_refusal_says_its_state_code_in_both_sdk_shapes() {
    let down = refuse(Refusal::TunnelDown);
    assert_eq!(down.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(Refusal::TunnelDown.code(), crate::services::local_runtime::TUNNEL_DOWN);
    assert_eq!(Refusal::ListenerRefused.code(), crate::services::local_runtime::LISTENER_REFUSED);
    assert_eq!(Refusal::NeedsKey.code(), crate::services::local_runtime::NEEDS_KEY);
    assert_eq!(down.headers()["x-should-retry"], "false");
    assert_eq!(refuse(Refusal::Checking).headers()["x-should-retry"], "true");
    for r in [Refusal::Unauthorized, Refusal::TunnelDown, Refusal::Moved, Refusal::ListenerRefused, Refusal::NeedsKey, Refusal::UnsupportedOs] {
        let message = r.message();
        assert!(!message.contains('{') && !message.contains("sk-") && !message.contains("Bearer"), "{message}");
    }
}

/// Nothing in the route logs, and no message or error carries a value: the
/// token and the key never reach a log or an error string.
#[test]
fn the_route_never_logs_and_formats_no_secret() {
    let source = include_str!("../runtime_route.rs");
    let code = &source[..source.find("#[cfg(test)]").unwrap()];
    for banned in ["eprintln!", "println!", "log::", "tracing::", "dbg!", "{key", "{token", "{credential"] {
        assert!(!code.contains(banned), "{banned}");
    }
    // The key's header value is marked sensitive (kept out of Debug output).
    assert!(code.contains("value.set_sensitive(true);"));
}

// ── Over a Unix socket ──────────────────────────────────────────────────────

#[cfg(unix)]
mod relay {
    use super::super::super::{issue_grant, on_tab_gone, serve, Budget, Grant, KeySource, Limits, Provider, ProxyState, Upstream};
    use super::*;
    use axum::body::Bytes;
    use axum::extract::Request;
    use axum::Router;

    type Seen = Mutex<Vec<(String, String, HeaderMap)>>;

    struct Stub {
        seen: Arc<Seen>,
        release: Arc<tokio::sync::Semaphore>,
        socket: std::path::PathBuf,
        _dir: tempfile::TempDir,
    }

    /// A server behind the forward's socket: records each request, answers
    /// `status` with one SSE chunk, waits for `release`, then a second.
    async fn stub(status: StatusCode) -> Stub {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("fwd.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let seen: Arc<Seen> = Arc::default();
        let release = Arc::new(tokio::sync::Semaphore::new(0));
        let (s, r) = (seen.clone(), release.clone());
        let app = Router::new().fallback(move |req: Request| {
            let (seen, release) = (s.clone(), r.clone());
            async move {
                seen.lock_ok().push((req.method().to_string(), req.uri().to_string(), req.headers().clone()));
                let stream = futures_util::stream::unfold(0u8, move |step| {
                    let release = release.clone();
                    async move {
                        match step {
                            0 => Some((Ok::<Bytes, std::io::Error>(Bytes::from_static(b"data: one\n\n")), 1)),
                            1 => {
                                release.acquire().await.ok()?.forget();
                                Some((Ok(Bytes::from_static(b"data: two\n\n")), 2))
                            }
                            _ => None,
                        }
                    }
                });
                let mut response = Response::new(Body::from_stream(stream));
                *response.status_mut() = status;
                response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("text/event-stream"));
                response
            }
        });
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Stub { seen, release, socket, _dir: dir }
    }

    /// A proxy on a free port over `backend`; its port and recheck book.
    async fn proxy(backend: Arc<Fixed>) -> (u16, Arc<Rechecks>) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let budget = Budget { book: Arc::new(super::super::super::super::api_usage::Book::new(None)), limits: Limits::Fixed(Some(20_000_000)) };
        let client = || super::super::super::client(false).unwrap();
        // The provider upstream is a port nothing listens on: a runtime
        // request that reached it would fail loudly.
        let mut state = ProxyState::new(port, Upstream::Test("http://127.0.0.1:9".into()), KeySource::Fixed(Some(FAKE_KEY)), budget, client(), client());
        let rechecks = Arc::new(Rechecks::default());
        state.runtimes = backend;
        state.rechecks = rechecks.clone();
        tokio::spawn(serve(listener, state, std::future::pending()));
        (port, rechecks)
    }

    fn runtime_token(id: &str, tab: &str) -> String {
        issue_grant(Grant { route: GrantRoute::Runtime(id.into()), scope: "p1".into(), tab: tab.into(), tmux: None, admin: None }).unwrap()
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    fn url(port: u16, id: &str, rest: &str) -> String {
        format!("{}{rest}", base_url_on(port, id))
    }

    async fn code_of(response: reqwest::Response) -> (StatusCode, String) {
        let status = response.status();
        let body: serde_json::Value = serde_json::from_slice(&response.bytes().await.unwrap()).unwrap();
        (status, body["error"]["code"].as_str().unwrap_or_default().to_string())
    }

    #[tokio::test]
    async fn a_request_without_this_runtimes_token_is_refused_before_anything_is_read_or_dialled() {
        let server = stub(StatusCode::OK).await;
        let fixed = Fixed::new(Some(row(server.socket.clone())));
        let (port, _) = proxy(fixed.clone()).await;
        let other = runtime_token(OTHER, "rr:other");
        let provider = issue_grant(Grant { route: GrantRoute::Provider(Provider::OpenAi), scope: "p1".into(), tab: "rr:prov".into(), tmux: None, admin: None }).unwrap();
        let attempts: Vec<Option<(&str, String)>> = vec![
            None,
            Some(("authorization", "Bearer not-a-token".into())),
            Some(("authorization", format!("Bearer {other}"))),
            Some(("x-api-key", other.clone())),
            Some(("authorization", format!("Bearer {provider}"))),
            Some(("authorization", format!("Bearer {FAKE_KEY}"))),
        ];
        for header in attempts {
            let mut request = client().get(url(port, ID, "/v1/models"));
            if let Some((name, value)) = &header {
                request = request.header(*name, value);
            }
            let (status, code) = code_of(request.send().await.unwrap()).await;
            assert_eq!((status, code.as_str()), (StatusCode::UNAUTHORIZED, "local_runtime_relay_unauthorized"), "{header:?}");
        }
        assert_eq!(Fixed::n(&fixed.looked_up), 0, "nothing read");
        assert!(server.seen.lock_ok().is_empty(), "nothing dialled");
        // A runtime token never opens a provider route.
        let mine = runtime_token(ID, "rr:mine-provider");
        let response = client()
            .post(format!("http://127.0.0.1:{port}/openai/v1/responses"))
            .header("authorization", format!("Bearer {mine}"))
            .body("{}")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn a_path_off_the_allowlist_or_a_browser_request_is_refused_before_anything_is_dialled() {
        let server = stub(StatusCode::OK).await;
        let fixed = Fixed::new(Some(row(server.socket.clone())));
        let (port, _) = proxy(fixed.clone()).await;
        let token = runtime_token(ID, "rr:paths");
        for (method, rest) in [
            (Method::GET, "/v1/chat/completions"),
            (Method::POST, "/v1/models"),
            (Method::DELETE, "/v1/responses"),
            (Method::GET, "/v1%2Fmodels"),
            (Method::GET, "/v1/models/x"),
            (Method::GET, "/api/tags"),
            (Method::POST, "/v1/messages/batches"),
        ] {
            let response = client().request(method.clone(), url(port, ID, rest)).bearer_auth(&token).send().await.unwrap();
            let (status, code) = code_of(response).await;
            assert_eq!((status, code.as_str()), (StatusCode::NOT_FOUND, "local_runtime_relay_not_forwarded"), "{method} {rest}");
        }
        let browser = client().get(url(port, ID, "/v1/models")).bearer_auth(&token).header("origin", "http://203.0.113.5").send().await.unwrap();
        assert_eq!(browser.status(), StatusCode::FORBIDDEN);
        assert_eq!(Fixed::n(&fixed.looked_up), 0);
        assert!(server.seen.lock_ok().is_empty());
    }

    #[tokio::test]
    async fn no_forward_is_a_tunnel_down_refusal() {
        let fixed = Fixed::new(None);
        let (port, _) = proxy(fixed.clone()).await;
        let token = runtime_token(ID, "rr:down");
        let (status, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
        assert_eq!((status, code.as_str()), (StatusCode::SERVICE_UNAVAILABLE, crate::services::local_runtime::TUNNEL_DOWN));
        assert_eq!(Fixed::n(&fixed.checks), 0, "nothing to check");
        // No longer a runtime on a connected machine.
        *fixed.binding.lock_ok() = None;
        let (status, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
        assert_eq!((status, code.as_str()), (StatusCode::NOT_FOUND, crate::services::local_runtime::UNKNOWN_RUNTIME));
    }

    /// The request reaches the socket below the record's prefix, with no
    /// query, without the tab's token in any header, with the stored key as
    /// its bearer, and the answer arrives chunk by chunk.
    #[tokio::test]
    async fn a_granted_request_reaches_the_socket_with_the_key_and_streams_back() {
        let server = stub(StatusCode::OK).await;
        let fixed = Fixed::new(Some(row(server.socket.clone())));
        let (port, _) = proxy(fixed.clone()).await;
        let token = runtime_token(ID, "rr:stream");
        let mut response = client()
            .post(url(port, ID, "/v1/messages?beta=true"))
            .header("authorization", format!("Bearer {token}"))
            .header("x-api-key", &token)
            .header("x-goog-api-key", "goog-fake")
            .header("cookie", "a=b")
            .header("anthropic-version", "2023-06-01")
            .body("{\"stream\":true}")
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let first = tokio::time::timeout(Duration::from_secs(5), response.chunk()).await.unwrap().unwrap().unwrap();
        assert_eq!(&first[..], b"data: one\n\n", "the first chunk before the server sent the rest");
        server.release.add_permits(1);
        let mut rest = Vec::new();
        while let Some(chunk) = response.chunk().await.unwrap() {
            rest.extend_from_slice(&chunk);
        }
        assert_eq!(rest, b"data: two\n\n");
        let seen = server.seen.lock_ok().clone();
        let (method, uri, headers) = &seen[0];
        assert_eq!((method.as_str(), uri.as_str()), ("POST", "/engines/v1/messages"), "the prefix, no query");
        assert_eq!(headers["host"], "127.0.0.1:8000", "the machine's own loopback");
        assert_eq!(headers["authorization"], format!("Bearer {FAKE_KEY}"));
        assert_eq!(headers.get_all("authorization").iter().count(), 1);
        for gone in ["x-api-key", "x-goog-api-key", "cookie", "origin"] {
            assert!(!headers.contains_key(gone), "{gone}");
        }
        assert_eq!(headers["anthropic-version"], "2023-06-01");
        assert!(headers.values().all(|v| !v.to_str().unwrap_or_default().contains(&token)), "the tab's token stays here");
        assert_eq!(Fixed::n(&fixed.checks), 1, "checked before the first forward");

        // No key saved: no bearer at all, never the tab's token.
        *fixed.key.lock_ok() = None;
        let response = client().get(url(port, ID, "/v1/models")).header("x-api-key", &token).send().await.unwrap();
        server.release.add_permits(1);
        assert_eq!(response.status(), StatusCode::OK);
        let _ = response.bytes().await;
        let seen = server.seen.lock_ok().clone();
        assert!(!seen[1].2.contains_key("authorization") && !seen[1].2.contains_key("x-api-key"), "{:?}", seen[1].2);
        assert_eq!(Fixed::n(&fixed.checks), 1, "at most once a minute under traffic");
    }

    #[tokio::test]
    async fn a_server_that_refuses_the_key_is_a_needs_key_refusal() {
        let server = stub(StatusCode::UNAUTHORIZED).await;
        server.release.add_permits(4);
        let fixed = Fixed::new(Some(row(server.socket.clone())));
        let (port, _) = proxy(fixed).await;
        let token = runtime_token(ID, "rr:401");
        let (status, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
        assert_eq!((status, code.as_str()), (StatusCode::UNAUTHORIZED, crate::services::local_runtime::NEEDS_KEY));
    }

    /// The owner check before the first forward refuses: nothing reaches the
    /// socket, the forward is closed, a refused owner is noted.
    #[tokio::test]
    async fn a_refused_or_moved_owner_closes_the_forward_and_nothing_is_sent() {
        for (answer, want_code, noted) in [
            (Err(OwnerRefusal::Refused { uid: 1002, account: None }), crate::services::local_runtime::LISTENER_REFUSED, true),
            (Ok(IpAddr::V6(std::net::Ipv6Addr::LOCALHOST)), crate::services::local_runtime::TUNNEL_DOWN, false),
            (Err(OwnerRefusal::Unknown), "local_runtime_owner_unknown", false),
        ] {
            let server = stub(StatusCode::OK).await;
            let fixed = Fixed::new(Some(row(server.socket.clone())));
            fixed.set_check(answer.clone());
            let (port, _) = proxy(fixed.clone()).await;
            let token = runtime_token(ID, "rr:owner");
            let (_, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
            assert_eq!(code, want_code, "{answer:?}");
            assert_eq!(Fixed::n(&fixed.closes), 1, "{answer:?}");
            assert_eq!(fixed.notes.lock_ok().iter().any(Option::is_some), noted, "{answer:?}");
            assert!(server.seen.lock_ok().is_empty(), "{answer:?}: nothing sent");
            // Closed: the next request finds no forward.
            let (_, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
            assert_eq!(code, crate::services::local_runtime::TUNNEL_DOWN);
        }
    }

    /// The forward stops answering after an accepted owner: the owner is asked
    /// again at once, and an unreadable one (or nobody) closes the forward.
    #[tokio::test]
    async fn a_connection_failure_rechecks_the_owner_at_once() {
        let server = stub(StatusCode::OK).await;
        server.release.add_permits(4);
        let fixed = Fixed::new(Some(row(server.socket.clone())));
        let (port, _) = proxy(fixed.clone()).await;
        let token = runtime_token(ID, "rr:fail");
        let ok = client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        let _ = ok.bytes().await;
        assert_eq!(Fixed::n(&fixed.checks), 1);
        // The socket goes away (the server restarted, say); its owner still passes.
        // (A socket nobody listens on any more: the same file ssh bound.)
        let stale = server.socket.with_file_name("stale.sock");
        drop(std::os::unix::net::UnixListener::bind(&stale).unwrap());
        *fixed.row.lock_ok() = Some(row(stale));
        let (status, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
        assert_eq!((status, code.as_str()), (StatusCode::BAD_GATEWAY, "local_runtime_not_answering"));
        assert_eq!(Fixed::n(&fixed.checks), 2, "asked again after the failure, inside the minute");
        assert_eq!(Fixed::n(&fixed.closes), 0, "a passing owner keeps the forward");
        // Now the owner cannot be read: closed.
        fixed.set_check(Err(OwnerRefusal::Unknown));
        let (_, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
        assert_eq!(code, "local_runtime_owner_unknown");
        assert_eq!((Fixed::n(&fixed.checks), Fixed::n(&fixed.closes)), (3, 1));
    }

    /// Gap 176: a socket renamed onto the forward's path, a link there and a
    /// plain file there get no request and no key, and the forward is closed.
    #[tokio::test]
    async fn a_replaced_socket_gets_no_request_and_no_key() {
        for swap in ["rename", "link", "file"] {
            let server = stub(StatusCode::OK).await;
            let rogue = stub(StatusCode::OK).await;
            // So that a request that did get through ends, and fails the test.
            server.release.add_permits(1);
            rogue.release.add_permits(1);
            let fixed = Fixed::new(Some(row(server.socket.clone())));
            let (port, _) = proxy(fixed.clone()).await;
            let token = runtime_token(ID, &format!("rr:swap-{swap}"));
            // The original stays alive, as the master's listener would.
            std::fs::rename(&server.socket, server.socket.with_file_name("moved.sock")).unwrap();
            match swap {
                "rename" => std::fs::rename(&rogue.socket, &server.socket).unwrap(),
                "link" => std::os::unix::fs::symlink(&rogue.socket, &server.socket).unwrap(),
                _ => std::fs::write(&server.socket, b"x").unwrap(),
            }
            let (_, code) = code_of(client().post(url(port, ID, "/v1/messages")).bearer_auth(&token).body("{}").send().await.unwrap()).await;
            assert_eq!(code, crate::services::local_runtime::TUNNEL_DOWN, "{swap}");
            assert!(rogue.seen.lock_ok().is_empty(), "{swap}: no request, so no key");
            assert!(server.seen.lock_ok().is_empty(), "{swap}");
            assert_eq!(Fixed::n(&fixed.closes), 1, "{swap}: the forward is closed");
        }
    }

    /// A forward the record no longer names is never used.
    #[tokio::test]
    async fn a_forward_to_another_target_is_closed_unused() {
        let server = stub(StatusCode::OK).await;
        let mut stale = row(server.socket.clone());
        stale.remote_port = 8001;
        let fixed = Fixed::new(Some(stale));
        let (port, _) = proxy(fixed.clone()).await;
        let token = runtime_token(ID, "rr:stale");
        let (_, code) = code_of(client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap()).await;
        assert_eq!(code, crate::services::local_runtime::TUNNEL_DOWN);
        assert_eq!(Fixed::n(&fixed.closes), 1);
        assert!(server.seen.lock_ok().is_empty());
    }

    /// While a check runs, another request is refused at once rather than
    /// forwarded on the old verdict or held.
    #[tokio::test]
    async fn a_request_during_another_requests_check_is_refused_at_once() {
        let server = stub(StatusCode::OK).await;
        let fixed = Fixed::new(Some(row(server.socket.clone())));
        let (port, rechecks) = proxy(fixed.clone()).await;
        let token = runtime_token(ID, "rr:busy");
        assert_eq!(rechecks.gate(ID, Instant::now()), Gate::Run, "a check is running");
        let started = Instant::now();
        let response = client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap();
        assert!(started.elapsed() < Duration::from_secs(2), "never waits");
        assert_eq!(response.headers()["x-should-retry"], "true");
        let (status, code) = code_of(response).await;
        assert_eq!((status, code.as_str()), (StatusCode::SERVICE_UNAVAILABLE, "local_runtime_owner_check"));
        assert!(server.seen.lock_ok().is_empty());
    }

    #[tokio::test]
    async fn a_revoked_grant_stops_working() {
        let server = stub(StatusCode::OK).await;
        server.release.add_permits(4);
        let fixed = Fixed::new(Some(row(server.socket.clone())));
        let (port, _) = proxy(fixed).await;
        let token = runtime_token(ID, "rr:revoked");
        let ok = client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        let _ = ok.bytes().await;
        on_tab_gone("rr:revoked");
        let gone = client().get(url(port, ID, "/v1/models")).bearer_auth(&token).send().await.unwrap();
        assert_eq!(gone.status(), StatusCode::UNAUTHORIZED);
        // A removed runtime's grants go too (its own id: other tests hold
        // grants for `ID`).
        const REMOVED: &str = "rt-relay003";
        let again = runtime_token(REMOVED, "rr:revoked-2");
        let ok = client().get(url(port, REMOVED, "/v1/models")).bearer_auth(&again).send().await.unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        let _ = ok.bytes().await;
        super::super::super::revoke_runtime(REMOVED);
        let gone = client().get(url(port, REMOVED, "/v1/models")).bearer_auth(&again).send().await.unwrap();
        assert_eq!(gone.status(), StatusCode::UNAUTHORIZED);
    }
}
