//! The relay to a runtime on a connected machine
//! (`docs/remote_runtime_chat_plan_part1.md`, step 1f; plan decisions 10 and
//! 12, U7, U13): `http://127.0.0.1:<proxy port>/runtime/<rt-id>/…`.
//!
//! An agent tab on such a runtime holds this address and a proxy token
//! ([`super::issue_runtime`]), never the runtime's key and never the forward's
//! socket. A request here:
//!
//! - carries a token bound to **this** runtime (`GrantRoute::Runtime`), in
//!   `Authorization: Bearer` or `x-api-key` (one value); a provider token, or
//!   another runtime's, is refused, and a runtime token never opens a provider
//!   route ([`super::handle`] matches `GrantRoute::Provider`);
//! - is one of [`route_allowed`]'s exact method and path pairs, under the
//!   record's `remote_prefix`; no query string is forwarded, and anything else
//!   (another method, `..`, an encoded slash, a longer path) is refused before
//!   anything is dialled;
//! - goes to exactly one upstream: the Unix socket of the runtime's forward
//!   (`port_forward::row_for_runtime`). No row: `503`
//!   [`TUNNEL_DOWN`](crate::services::local_runtime::TUNNEL_DOWN). Never a TCP
//!   address, never the record's placeholder `base`;
//! - loses its own `Authorization`/`x-api-key` (and the proxy's other dropped
//!   headers) and gains `Authorization: Bearer <key>` when a key is saved
//!   (`runtime_key::get`, read per request off the async workers, kept for
//!   that request only);
//! - is unmetered (no budget, no `NoUsage` refusal), with the proxy's body
//!   bound and socket limits, and its answer streamed back chunk by chunk
//!   ([`super::relay`]).
//!
//! **The owner recheck** (decision 10, U13). The forward opened after the
//! remote owner check accepted the listener; whoever binds the port after a
//! server restart would get the prompts and the key. So the relay runs
//! `remote_owner::check_on` again after an upstream connection failure and at
//! most once every [`RECHECK_EVERY`] per runtime while requests flow
//! ([`Rechecks`], clock passed in). The request that finds the check due waits
//! for its own check (fail closed: nothing is forwarded on an expired
//! verdict); a request that finds another request's check running is refused
//! at once with a retryable `503` and never waits. A refused owner (noted in
//! `host_note`), an unreadable one, nobody listening, or an accepted address
//! other than the forward's remote end closes the forward
//! (`port_forward::close_runtime`) and refuses the request.
//!
//! Nothing here logs. `cfg(unix)` for the socket; on Windows the route answers
//! `local_runtime_unsupported_os`.

// Off Unix only the refusal is reached; the forwarding half stays compiled
// and tested on every OS.
#![cfg_attr(not(unix), allow(dead_code))]

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::Ordering;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use app_core::sync::LockExt;
use axum::body::Body;
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::Response;

use super::{Busy, GrantRoute, ProxyState};
use crate::services::local_runtime::host_bound::HostBinding;
use crate::services::local_runtime::host_note::HostRefusalNote;
use crate::services::local_runtime::remote_owner::OwnerRefusal;
use crate::services::port_forward::RuntimeRow;

/// Every runtime path starts with this.
pub(super) const PREFIX: &str = "/runtime/";

/// The variable a runtime tab's Codex (`env_key`), OpenCode (`{env:…}`) and
/// vibe (`api_key_env_var`) read their relay token from. Not app-named, unlike
/// its carrier: `agent_exec` maps [`RUNTIME_TOKEN_CARRIER`] to it just before
/// the agent runs. Claude Code takes its token as `ANTHROPIC_AUTH_TOKEN`
/// (`agent_api_keys::ANTHROPIC_CARRIER`) instead.
pub const RUNTIME_TOKEN_ENV: &str = "LOCAL_RUNTIME_TOKEN";

/// The carrier of [`RUNTIME_TOKEN_ENV`] (`agent_exec::CARRIER_PREFIX` and the
/// name), listed in `tmux_local::SECRET_ENV` so it rides no tmux argv.
pub const RUNTIME_TOKEN_CARRIER: &str = crate::app_env!("AGENT_SECRET_LOCAL_RUNTIME_TOKEN");

/// A tab on a runtime on a connected machine was not started: the API proxy
/// (the relay) does not run in this process.
pub const RELAY_DOWN: &str = "local_runtime_relay_down";

/// How often the remote owner is checked again while requests flow.
pub const RECHECK_EVERY: Duration = Duration::from_secs(60);

/// The relay's address of runtime `id` while the proxy runs here.
pub(super) fn base_url(id: &str) -> Option<String> {
    (super::running() && crate::services::local_runtime::id_ok(id)).then(|| base_url_on(super::PORT.load(Ordering::Acquire), id))
}

pub(super) fn base_url_on(port: u16, id: &str) -> String {
    format!("http://127.0.0.1:{port}{PREFIX}{id}")
}

/// Whether `path` is the runtime route's (any of it, so a malformed one is
/// refused here rather than read as a provider id).
pub(super) fn is_runtime_path(path: &str) -> bool {
    path == "/runtime" || path.starts_with(PREFIX)
}

/// `/runtime/<id>/<rest>` → `(id, "/<rest>")`. Pure.
fn split(path: &str) -> Option<(&str, &str)> {
    let rest = path.strip_prefix(PREFIX)?;
    let at = rest.find('/')?;
    Some(rest.split_at(at))
}

/// The requests a runtime tab's CLIs make, exactly (below the runtime's
/// prefix): the model listing, Chat Completions (OpenCode, vibe), Responses
/// (Codex), Messages and its token count (Claude Code). The path is the raw
/// one, compared whole: a `..`, an encoded slash or a trailing `/` matches
/// nothing. Pure.
pub(super) fn route_allowed(method: &Method, rest: &str) -> bool {
    match rest {
        "/v1/models" => method == Method::GET,
        "/v1/chat/completions" | "/v1/responses" | "/v1/messages" | "/v1/messages/count_tokens" => method == Method::POST,
        _ => false,
    }
}

/// The token the request presents: `Authorization: Bearer` or `x-api-key`,
/// each at most once and, when both are there, the same value. Pure.
fn presented_token(headers: &HeaderMap) -> Option<String> {
    let mut found: Vec<String> = Vec::new();
    for name in ["authorization", "x-api-key"] {
        let mut values = headers.get_all(name).iter();
        let Some(value) = values.next() else { continue };
        if values.next().is_some() {
            return None;
        }
        let value = value.to_str().ok()?.trim();
        let value = if name == "authorization" {
            value.strip_prefix("Bearer ").or_else(|| value.strip_prefix("bearer "))?.trim()
        } else {
            value
        };
        found.push(value.to_string());
    }
    let first = found.first()?.clone();
    (!first.is_empty() && found.iter().all(|v| *v == first)).then_some(first)
}

/// Where a request goes on the machine: its own loopback literal and port
/// (the `Host` line; the bytes go to the socket), the record's prefix, the
/// allowed path. No query. Pure.
fn upstream_url(row: &RuntimeRow, prefix: &str, rest: &str) -> String {
    format!("http://{}{prefix}{rest}", std::net::SocketAddr::new(row.remote, row.remote_port))
}

// ---------------------------------------------------------------------------
// Refusals

/// Why the relay answered itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Refusal {
    /// No token, an unknown or revoked one, a provider's, another runtime's.
    Unauthorized,
    /// A browser request (`Origin`) or another `Host`.
    Forbidden,
    /// A method or path the runtime's CLIs do not need.
    NotForwarded,
    /// The id is no longer a saved runtime on a connected machine.
    UnknownRuntime,
    /// This desktop cannot forward (Windows).
    #[cfg_attr(unix, allow(dead_code))]
    UnsupportedOs,
    /// No forward is open for the runtime.
    TunnelDown,
    /// Another request's owner check is running.
    Checking,
    /// The owner check accepted another address than the forward's: closed.
    Moved,
    /// Another account holds the port on the machine: closed.
    ListenerRefused,
    /// The port's owner could not be read: closed.
    OwnerUnknown,
    /// Nothing listens on the port: closed.
    NotAnswering,
    /// The forward did not answer, though the owner check passed.
    Unreachable,
    /// The server refused the key (or wants one).
    NeedsKey,
    TooLarge,
    BodyTimeout,
    BadBody,
    /// Too many request bodies held at once.
    Busy,
}

impl Refusal {
    pub(super) fn status(self) -> StatusCode {
        match self {
            Refusal::Unauthorized | Refusal::NeedsKey => StatusCode::UNAUTHORIZED,
            Refusal::Forbidden => StatusCode::FORBIDDEN,
            Refusal::NotForwarded | Refusal::UnknownRuntime => StatusCode::NOT_FOUND,
            Refusal::UnsupportedOs => StatusCode::NOT_IMPLEMENTED,
            Refusal::TunnelDown | Refusal::Checking | Refusal::Moved | Refusal::Busy => StatusCode::SERVICE_UNAVAILABLE,
            Refusal::ListenerRefused | Refusal::OwnerUnknown | Refusal::NotAnswering | Refusal::Unreachable => StatusCode::BAD_GATEWAY,
            Refusal::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            Refusal::BodyTimeout => StatusCode::REQUEST_TIMEOUT,
            Refusal::BadBody => StatusCode::BAD_REQUEST,
        }
    }

    /// The state code (`local_runtime_*`), as the runtime's other surfaces
    /// name it.
    pub(super) fn code(self) -> &'static str {
        use crate::services::local_runtime as rt;
        match self {
            Refusal::Unauthorized => "local_runtime_relay_unauthorized",
            Refusal::Forbidden => "local_runtime_relay_forbidden",
            Refusal::NotForwarded => "local_runtime_relay_not_forwarded",
            Refusal::UnknownRuntime => rt::UNKNOWN_RUNTIME,
            Refusal::UnsupportedOs => "local_runtime_unsupported_os",
            Refusal::TunnelDown | Refusal::Moved => rt::TUNNEL_DOWN,
            Refusal::Checking => "local_runtime_owner_check",
            Refusal::ListenerRefused => rt::LISTENER_REFUSED,
            Refusal::OwnerUnknown => "local_runtime_owner_unknown",
            Refusal::NotAnswering | Refusal::Unreachable => "local_runtime_not_answering",
            Refusal::NeedsKey => rt::NEEDS_KEY,
            Refusal::TooLarge => "local_runtime_relay_too_large",
            Refusal::BodyTimeout => "local_runtime_relay_body_timeout",
            Refusal::BadBody => "local_runtime_relay_bad_body",
            Refusal::Busy => "local_runtime_relay_busy",
        }
    }

    fn message(self) -> &'static str {
        match self {
            Refusal::Unauthorized => concat!(
                "this tab's ", crate::app_name!(),
                " relay token for this model server is unknown or was revoked; open a new tab to get a new one"
            ),
            Refusal::Forbidden => concat!(crate::app_name!(), " relay: browser or foreign-host request refused"),
            Refusal::NotForwarded => concat!(crate::app_name!(), " relay: this API path is not forwarded to the model server"),
            Refusal::UnknownRuntime => concat!(
                crate::app_name!(), " relay: this model server is no longer saved (or its machine is no longer configured); open the Models view"
            ),
            Refusal::UnsupportedOs => concat!(crate::app_name!(), " relay: a model server on another machine cannot be reached from this system"),
            Refusal::TunnelDown => concat!(
                crate::app_name!(), " relay: the tunnel to the model server is not open — use Connect tunnel on its status line in the Models view"
            ),
            Refusal::Checking => concat!(crate::app_name!(), " relay: checking who serves the model server's port; try again"),
            Refusal::Moved => concat!(
                crate::app_name!(), " relay: the model server now listens on another address on its machine, so the tunnel was closed — connect it again"
            ),
            Refusal::ListenerRefused => concat!(
                crate::app_name!(), " relay: another account now holds the model server's port on its machine, so nothing was sent and the tunnel was closed"
            ),
            Refusal::OwnerUnknown => concat!(
                crate::app_name!(), " relay: who holds the model server's port on its machine could not be read, so nothing was sent and the tunnel was closed"
            ),
            Refusal::NotAnswering => concat!(
                crate::app_name!(), " relay: nothing listens on the model server's port on its machine any more, so the tunnel was closed"
            ),
            Refusal::Unreachable => concat!(crate::app_name!(), " relay: the model server did not answer through the tunnel; try again"),
            Refusal::NeedsKey => concat!(
                "the model server refused the API key saved in ", crate::app_name!(), " (or wants one) — set it in the Models view"
            ),
            Refusal::TooLarge => concat!(crate::app_name!(), " relay: request body too large"),
            Refusal::BodyTimeout => concat!(crate::app_name!(), " relay: request body took too long"),
            Refusal::BadBody => concat!(crate::app_name!(), " relay: request body could not be read"),
            Refusal::Busy => concat!(crate::app_name!(), " relay: too many large requests at once; try again"),
        }
    }

    /// Whether the CLI should try again.
    fn retryable(self) -> bool {
        matches!(self, Refusal::Checking | Refusal::Unreachable | Refusal::Busy)
    }

    /// The parent proxy's body refusals, in this route's words.
    fn of_body(refusal: super::Refusal) -> Refusal {
        match refusal {
            super::Refusal::TooLarge => Refusal::TooLarge,
            super::Refusal::Busy => Refusal::Busy,
            _ => Refusal::BadBody,
        }
    }
}

/// A refusal in one shape both SDKs read: Anthropic's (`type: error`,
/// `error.type`, `error.message`) and OpenAI's (`error.message`,
/// `error.code`), the state code in `error.code`.
pub(super) fn refuse(refusal: Refusal) -> Response {
    let status = refusal.status();
    let kind = match status {
        StatusCode::UNAUTHORIZED => "authentication_error",
        StatusCode::FORBIDDEN => "permission_error",
        StatusCode::NOT_FOUND => "not_found_error",
        StatusCode::PAYLOAD_TOO_LARGE => "request_too_large",
        StatusCode::BAD_REQUEST | StatusCode::REQUEST_TIMEOUT => "invalid_request_error",
        _ => "api_error",
    };
    let body = serde_json::json!({
        "type": "error",
        "error": { "type": kind, "message": refusal.message(), "code": refusal.code(), "param": null }
    });
    let mut response = Response::new(Body::from(body.to_string()));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert("x-should-retry", HeaderValue::from_static(if refusal.retryable() { "true" } else { "false" }));
    if refusal == Refusal::Checking {
        headers.insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
    }
    response
}

// ---------------------------------------------------------------------------
// What the route reads (the registry, the record, the key, the owner check)

/// The route's view of the app: production reads the registry, settings and
/// keychain ([`Live`]); a test gives fixed answers. Every method may block.
pub(super) trait Backend: Send + Sync {
    /// The machine binding of the saved runtime `id`, if it is still a usable
    /// runtime on a connected machine.
    fn binding(&self, id: &str) -> Option<HostBinding>;
    /// The forward of runtime `id`.
    fn row(&self, id: &str) -> Option<RuntimeRow>;
    /// The key saved for runtime `id`.
    fn key(&self, id: &str) -> Option<String>;
    /// Who listens on the forward's remote port now.
    fn check(&self, binding: &HostBinding, row: &RuntimeRow) -> Result<IpAddr, OwnerRefusal>;
    /// Cancel runtime `id`'s forward, whatever its owners.
    fn close(&self, id: &str);
    /// Note (or, `None`, forget) runtime `id`'s refused owner.
    fn note(&self, id: &str, note: Option<HostRefusalNote>);
}

/// The app's own registry, settings, keychain and `ssh`.
pub(super) struct Live;

impl Backend for Live {
    fn binding(&self, id: &str) -> Option<HostBinding> {
        crate::services::local_runtime::runtime_for(id).ok()?.host
    }
    fn row(&self, id: &str) -> Option<RuntimeRow> {
        // The tunnel's live row, not the registry's: a swapped socket or a
        // replaced master is no forward.
        crate::services::local_runtime::tunnel::live_row(&crate::services::local_runtime::tunnel::Real, id)
    }
    fn key(&self, id: &str) -> Option<String> {
        crate::services::local_runtime::runtime_key::get(id)
    }
    fn check(&self, binding: &HostBinding, row: &RuntimeRow) -> Result<IpAddr, OwnerRefusal> {
        crate::services::local_runtime::remote_owner::check_on(&binding.spec, &row.control_path, row.remote_port, binding.remote_listener_uid)
    }
    fn close(&self, id: &str) {
        let _ = crate::services::port_forward::close_runtime(id);
    }
    fn note(&self, id: &str, note: Option<HostRefusalNote>) {
        match note {
            Some(note) => crate::services::local_runtime::host_note::note(id, note),
            None => crate::services::local_runtime::host_note::clear(id),
        }
    }
}

// ---------------------------------------------------------------------------
// The owner recheck (decision 10)

/// One runtime's recheck state.
#[derive(Debug, Default, Clone, Copy)]
struct Recheck {
    /// When the last check that passed started; `None`: none passed yet (the
    /// relay checks before its first forward), or the last one refused.
    passed_at: Option<Instant>,
    /// A check is running now.
    running: bool,
    /// An upstream connection failed since the last check started.
    after_failure: bool,
}

/// What a request does about the owner check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Gate {
    /// Fresh: forward.
    Pass,
    /// Due, and nobody runs it: this request runs it and waits for it.
    Run,
    /// Another request's check is running: refused at once, never waiting.
    Busy,
}

/// The owner rechecks of every runtime, by id. Pure over the clock it is
/// given.
#[derive(Debug, Default)]
pub(super) struct Rechecks {
    by_id: Mutex<HashMap<String, Recheck>>,
}

impl Rechecks {
    /// What a request arriving at `now` does. A due check is claimed by the
    /// caller (`Run`) and must be finished with [`Rechecks::done`].
    pub(super) fn gate(&self, id: &str, now: Instant) -> Gate {
        let mut map = self.by_id.lock_ok();
        let state = map.entry(id.to_string()).or_default();
        if state.running {
            return Gate::Busy;
        }
        let due = state.after_failure || state.passed_at.is_none_or(|at| now.saturating_duration_since(at) >= RECHECK_EVERY);
        if !due {
            return Gate::Pass;
        }
        state.running = true;
        state.after_failure = false;
        Gate::Run
    }

    /// An upstream connection failed. `true`: the caller runs the check now
    /// (claimed); `false`: one is running, and the next request checks again
    /// before it is forwarded.
    pub(super) fn failed(&self, id: &str) -> bool {
        let mut map = self.by_id.lock_ok();
        let state = map.entry(id.to_string()).or_default();
        if state.running {
            state.after_failure = true;
            return false;
        }
        state.running = true;
        state.after_failure = false;
        true
    }

    /// A claimed check that started at `started` ended.
    pub(super) fn done(&self, id: &str, started: Instant, passed: bool) {
        let mut map = self.by_id.lock_ok();
        let state = map.entry(id.to_string()).or_default();
        state.running = false;
        state.passed_at = passed.then_some(started);
    }
}

/// How a recheck ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Outcome {
    Passed,
    Moved,
    Refused,
    Unknown,
    Nobody,
}

impl Outcome {
    fn refusal(self) -> Option<Refusal> {
        match self {
            Outcome::Passed => None,
            Outcome::Moved => Some(Refusal::Moved),
            Outcome::Refused => Some(Refusal::ListenerRefused),
            Outcome::Unknown => Some(Refusal::OwnerUnknown),
            Outcome::Nobody => Some(Refusal::NotAnswering),
        }
    }
}

/// Finishes a claimed check however its thread ends (a panic too): what is
/// not known to have passed did not.
struct Claim<'a> {
    rechecks: &'a Rechecks,
    id: &'a str,
    started: Instant,
    passed: bool,
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        self.rechecks.done(self.id, self.started, self.passed);
    }
}

/// Run a claimed check (blocking): accepted at the forward's own remote end
/// passes; anything else closes the forward — a refused owner noted, an
/// unreadable one or nobody listening refused too (U3; a down server is the
/// squatter's chance), an accepted other address because the forward goes to
/// one nobody judged.
pub(super) fn recheck_blocking(backend: &dyn Backend, rechecks: &Rechecks, id: &str, binding: &HostBinding, row: &RuntimeRow, started: Instant) -> Outcome {
    let mut claim = Claim { rechecks, id, started, passed: false };
    let outcome = match backend.check(binding, row) {
        Ok(ip) if ip == row.remote => Outcome::Passed,
        Ok(_) => Outcome::Moved,
        Err(OwnerRefusal::Refused { uid, account }) => {
            backend.note(id, Some(HostRefusalNote { uid, account }));
            Outcome::Refused
        }
        Err(OwnerRefusal::Unknown) => Outcome::Unknown,
        Err(OwnerRefusal::Nobody) => Outcome::Nobody,
    };
    if outcome == Outcome::Passed {
        backend.note(id, None);
    } else {
        backend.close(id);
    }
    claim.passed = outcome == Outcome::Passed;
    drop(claim);
    outcome
}

/// [`recheck_blocking`] off the async workers. It runs to its end even if
/// the request that claimed it goes away.
#[cfg(unix)]
async fn recheck(state: &ProxyState, id: &str, binding: HostBinding, row: RuntimeRow, started: Instant) -> Outcome {
    let (backend, rechecks, id) = (state.runtimes.clone(), state.rechecks.clone(), id.to_string());
    app_core::rt::spawn_blocking(move || recheck_blocking(&*backend, &rechecks, &id, &binding, &row, started))
        .await
        .unwrap_or(Outcome::Unknown)
}

// ---------------------------------------------------------------------------
// Requests

/// A request on the runtime route (`/runtime/…`), after the parent's routing.
pub(super) async fn handle(state: &ProxyState, parts: Parts, body: Body, busy: Option<Busy>) -> Response {
    let Some((id, rest)) = split(parts.uri.path()) else {
        return refuse(Refusal::NotForwarded);
    };
    let (id, rest) = (id.to_string(), rest.to_string());
    if parts.headers.contains_key(header::ORIGIN) || !super::host_ok(&parts.headers, state.port) {
        return refuse(Refusal::Forbidden);
    }
    let grant = presented_token(&parts.headers)
        .and_then(|token| super::lookup(&token))
        .filter(|grant| matches!(&grant.route, GrantRoute::Runtime(runtime) if *runtime == id));
    let Some(grant) = grant else {
        return refuse(Refusal::Unauthorized);
    };
    if !route_allowed(&parts.method, &rest) {
        return refuse(Refusal::NotForwarded);
    }
    #[cfg(unix)]
    {
        forward(state, parts, body, busy, grant, id, rest).await
    }
    #[cfg(not(unix))]
    {
        let _ = (body, busy, grant);
        refuse(Refusal::UnsupportedOs)
    }
}

/// The forward's socket, as the only connection a client may make: no proxy,
/// no redirect, no pooled connection kept past the request (a forward closed
/// and opened again must never be reached through an old one), HTTP/1, the
/// proxy's connect and read bounds.
#[cfg(unix)]
fn socket_client(socket: &std::path::Path) -> Result<reqwest::Client, reqwest::Error> {
    crate::services::crypto_provider::install_crypto_provider();
    reqwest::Client::builder()
        .unix_socket(socket.to_path_buf())
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .no_gzip()
        .no_brotli()
        .http1_only()
        .pool_max_idle_per_host(0)
        .connect_timeout(super::CONNECT_TIMEOUT)
        .read_timeout(super::READ_IDLE)
        .build()
}

#[cfg(unix)]
async fn forward(state: &ProxyState, parts: Parts, body: Body, busy: Option<Busy>, grant: super::Grant, id: String, rest: String) -> Response {
    // Still a saved runtime on a connected machine, and its forward now —
    // read off the async workers (settings, the machines). Neither dials.
    let backend = state.runtimes.clone();
    let lookup_id = id.clone();
    let found = app_core::rt::spawn_blocking(move || (backend.binding(&lookup_id), backend.row(&lookup_id))).await;
    let (binding, row) = match found {
        Ok((Some(binding), Some(row))) => (binding, row),
        Ok((Some(_), None)) => return refuse(Refusal::TunnelDown),
        Ok((None, _)) => return refuse(Refusal::UnknownRuntime),
        Err(_) => return refuse(Refusal::TunnelDown),
    };
    if row.target_key != binding.target_key || row.remote_port != binding.remote_port {
        // A forward the record no longer names (it was edited since): never
        // used, and closed.
        let backend = state.runtimes.clone();
        let close_id = id.clone();
        let _ = app_core::rt::spawn_blocking(move || backend.close(&close_id)).await;
        return refuse(Refusal::TunnelDown);
    }
    let now = Instant::now();
    match state.rechecks.gate(&id, now) {
        Gate::Pass => {}
        Gate::Busy => return refuse(Refusal::Checking),
        Gate::Run => {
            if let Some(refusal) = recheck(state, &id, binding.clone(), row.clone(), now).await.refusal() {
                return refuse(refusal);
            }
        }
    }
    // The key for this request only.
    let backend = state.runtimes.clone();
    let key_id = id.clone();
    let key = app_core::rt::spawn_blocking(move || backend.key(&key_id).map(zeroize::Zeroizing::new)).await.ok().flatten();
    let read = super::read_body(body, state.max_body, &state.buffered, state.max_buffered);
    let (body, held) = match tokio::time::timeout(super::BODY_WAIT, read).await {
        Err(_) => return refuse(Refusal::BodyTimeout),
        Ok(Err(refusal)) => return refuse(Refusal::of_body(refusal)),
        Ok(Ok(read)) => read,
    };
    let mut headers = super::copy_headers(&parts.headers, super::DROP_REQUEST);
    if let Some(key) = key.as_deref() {
        let credential = zeroize::Zeroizing::new(format!("Bearer {}", key.as_str()));
        let Ok(mut value) = HeaderValue::from_str(&credential) else {
            return refuse(Refusal::NeedsKey);
        };
        value.set_sensitive(true);
        headers.insert(header::AUTHORIZATION, value);
    }
    headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    let Ok(client) = socket_client(row.socket.path()) else {
        return refuse(Refusal::TunnelDown);
    };
    let url = upstream_url(&row, &binding.remote_prefix, &rest);
    // Last thing before the dial (the key is in `headers`): the socket ssh
    // bound, or nothing is sent. The client cannot check again between its
    // connect and its write, so a swap inside this gap is not seen; the
    // folder is also hidden from every fence.
    if !row.socket.intact() {
        let backend = state.runtimes.clone();
        let _ = app_core::rt::spawn_blocking(move || backend.close(&id)).await;
        return refuse(Refusal::TunnelDown);
    }
    let sent = client.request(parts.method, url).headers(headers).body(body).send().await;
    drop(held);
    let upstream = match sent {
        Ok(upstream) => upstream,
        // No answer at all (no connection, or one that ended before a status
        // line): who holds the port is asked again now.
        Err(_) => {
            if !state.rechecks.failed(&id) {
                return refuse(Refusal::Unreachable);
            }
            let outcome = recheck(state, &id, binding, row, Instant::now()).await;
            return refuse(outcome.refusal().unwrap_or(Refusal::Unreachable));
        }
    };
    if upstream.status() == StatusCode::UNAUTHORIZED {
        return refuse(Refusal::NeedsKey);
    }
    super::relay(upstream, super::Tap::new(grant, busy, None))
}

#[cfg(test)]
mod tests;
