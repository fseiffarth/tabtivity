use std::{
    collections::HashMap,
    future::Future,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    path::PathBuf,
    pin::Pin,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use app_core::sync::LockExt;

use axum::{
    body::{Body, Bytes},
    extract::{ws::WebSocketUpgrade, DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, HeaderValue, Request, Response, StatusCode, Uri},
    middleware::{self, Next},
    response::IntoResponse,
    routing::{delete, get, post, put},
    Json, Router,
};
use base64ct::{Base64UrlUnpadded, Encoding};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::commands::projects::PhoneProjectRefusal;
use crate::services::desktop_images;
use crate::services::markup_rounds;
use crate::services::markups;
use crate::terminal::PtyOptions;

use super::{
    admin,
    alarms,
    auth::AuthStore,
    chat_changes,
    chat_uncommitted,
    config::{recheck_tailscale_serve, verify_tailscale_serve, HostConfig},
    deadline,
    deck,
    diverged,
    discovery::{desktop_images_open, shells_open, terminals_support, AgentCounts, Catalog, CatalogCache, PublicTab, ResolvedProject, ResolvedTab, ScopeKind, TabPrompt, TabSchedules},
    files,
    files_zip,
    git_overview,
    headless,
    host_files,
    host_live,
    inbox,
    local_models,
    markup,
    named_files,
    outbox,
    limits,
    protocol::{
        clean_tab_color, git_dot, CalendarAction, CreateTabKind, CreateTabRequest, DesktopRequest, DesktopResponse,
        LocalModelAction, MailMarkAction, MobileCollectedPrompt, MobileMarkupFile, MobileMarkupTick, MobilePromptInput, MobileSchedule,
        MobileScheduleInput, MobileVpnAction, PromptMutation, ScheduleMutation, SyncDirection, SyncOp,
        TabPlace, TodoAction, MAX_CONTROL_MESSAGE, MAX_INPUT_FRAME, MAX_MAIL_COMPLETE_BYTES, MAX_MAIL_REPLY_BYTES,
        MAX_TAB_LABEL,
    },
    presence,
    project_docs,
    pty_bridge::{self, TerminalRegistry},
    remarks,
    request_body,
    scheduler,
    serve,
    shell_mask,
    uploads,
    push::{AgentTabRef, PushPrefs},
    sign_in,
    vpn,
    web_client, MOBILE_ASSETS,
};


/// The linked desktops of a host (`linked::linked_desktops`), none behind
/// the server gateway (`secure`), where a link has no meaning.
fn linked_for(secure: bool, state_dir: &std::path::Path, origin: &str) -> Vec<String> {
    if secure {
        return Vec::new();
    }
    super::linked::linked_desktops(state_dir, origin)
}

/// [`linked_for`] of the host serving a request.
fn linked(state: &HostState) -> Vec<String> {
    linked_for(state.web.secure(), &state.config.state_dir, &state.config.origin)
}

/// What the header middleware needs: whether the host is behind the gateway
/// (its socket is `wss:`, and nothing is linked), and where to read the
/// linked desktops from. Shared behind an `Arc`: the middleware's state is
/// cloned for every request.
struct HeaderState {
    secure: bool,
    state_dir: PathBuf,
    origin: String,
}

#[derive(Clone)]
struct HostState {
    config: HostConfig,
    auth: Arc<Mutex<AuthStore>>,
    catalog: Arc<Mutex<CatalogCache>>,
    terminal_registry: TerminalRegistry,
    /// The project screens phones have read lately, for the desktop's phone
    /// marks (admin `Presence`).
    sightings: presence::Sightings,
    /// How a tab is started with no window (headless owner plan, H1b).
    spawner: HeadlessSpawner,
    /// The headless git dots and agent readings, per project, so the phone's
    /// polls cost a git spawn or a transcript walk once per `READING_TTL`.
    readings: Arc<Mutex<headless::ReadingCache>>,
    /// The owner's reach into the tmux server with no window (headless owner
    /// plan, H3): a phone's prompt, undo and close type into or end the tab's
    /// session through it. Production is `scheduler::TmuxRunner` on the
    /// default socket; a test swaps in a recorder.
    runner: Arc<dyn scheduler::Runner>,
    /// The phone prompts the owner holds with no window, which the
    /// scheduler types into the CLI's queue at once (`scheduler::PhoneHolds`).
    holds: Arc<scheduler::PhoneHolds>,
    /// The browser desktop client (hosted plan §10 P2): its sessions, its
    /// connected clients as the core's event sink, and the `CoreCtx` its
    /// calls are dispatched with.
    web: web_client::WebClientState,
    /// The phone's git overviews, per project, for `git_overview::TTL`.
    git_overview: Arc<Mutex<git_overview::Cache>>,
    /// Each project's worktrees as its tab cards name them, for
    /// `git_overview::SPOT_TTL`.
    worktree_spots: Arc<Mutex<git_overview::SpotCache>>,
    /// The remote side of the 📁 library: one SFTP session per host over the
    /// desktop's master, while the phone browses (`host_files`).
    host_files: Arc<host_files::HostFiles>,
    /// Asks `host_live`'s refresher for a round now.
    host_kick: host_live::HostLiveKick,
}

/// The owner's spawn seam (headless owner plan, H1b): `launch` starts a
/// prepared tab detached under its tmux name, `installed` says which agent
/// CLIs the ＋ sheet may offer. Production is `launch_prep::prepare` plus
/// the session mux's `spawn_detached` on the default tmux server — the same
/// launch assembly and the same server the window uses, so the window later
/// attaches to what the sidecar started — and the registry's install probe.
/// `new_project` makes a phone's new project
/// (`projects::create_project_for_phone`) from its name and the asking
/// phone's device id. A test swaps in a recorder.
#[derive(Clone)]
struct HeadlessSpawner {
    launch: headless::HeadlessLaunch,
    installed: Arc<dyn Fn(&str) -> bool + Send + Sync>,
    new_project: NewProject,
    /// What the desktop's own new-chat menu would offer the chat assistant
    /// (`commands::assistant::assistant_options`: the CLIs and their login,
    /// Ollama's models). The phone's launch ids are derived from it and
    /// resolved against it; a test swaps in a fixed answer.
    assistant_options: AssistantOptionsSeam,
}

type NewProject = Arc<dyn Fn(&str, &str) -> Result<String, PhoneProjectRefusal> + Send + Sync>;

/// How long the assistant scope's `launch-options` waits for
/// `assistant_options` before answering `assistant_unavailable`: under the
/// phone's default request deadline (`REQUEST_TIMEOUT` in `mobile-web/src/api.ts`,
/// pinned by `MobileApiDeadlines.test.ts`).
const ASSISTANT_OPTIONS_DEADLINE: std::time::Duration = std::time::Duration::from_secs(8);

type AssistantOptionsSeam = Arc<
    dyn Fn() -> Pin<Box<dyn Future<Output = Result<crate::commands::assistant::AssistantOptions, String>> + Send>>
        + Send
        + Sync,
>;

impl Default for HeadlessSpawner {
    fn default() -> Self {
        Self {
            launch: Arc::new(|opts: PtyOptions| {
                Box::pin(async move {
                    let prepared = crate::services::launch_prep::prepare(opts, None).await?;
                    let check = prepared.privacy_check();
                    let (tab, seq, session) =
                        (prepared.opts.id.clone(), prepared.spawn_seq(), prepared.opts.tmux_session.clone());
                    // No local session backend (Windows with the session
                    // host off): `Unavailable`, and the prepared spawn is
                    // dropped. On the session host only what `prepare`'s
                    // wrap marked runs (`headless_spawn_refused`).
                    let mux = crate::services::session_mux::mux();
                    if let Some(why) = headless_spawn_refused(mux.kind(), prepared.opts.mux_wrapped) {
                        return Err(why.to_string());
                    }
                    // Off the async workers: the session host's connect may
                    // start the host (a lazy start, ≤ 3 s). A launch that may
                    // only rejoin its live session (`host_attach_only`: let
                    // through the AI switch, a revival of its MCP lanes, or
                    // found alive in a host whose setting is off) never goes
                    // through the create-or-attach spawn: alive, there is
                    // nothing to start; gone meanwhile, it is refused.
                    let opts = prepared.opts.clone();
                    let attach_only = prepared.host_attach_only;
                    app_core::rt::blocking("headless spawn", move || {
                        if attach_only {
                            let name = opts.tmux_session.as_deref().unwrap_or_default();
                            let alive = mux.holds_sessions() && mux.has(name).unwrap_or(false);
                            return headless_rejoin(alive, crate::services::ai_switch::is_off());
                        }
                        mux.spawn_detached(&opts).map_err(|e| e.to_string())
                    })
                    .await??;
                    prepared.commit();
                    // Local models only switched on while this agent was starting
                    // (`launch_prep::recheck_privacy`): refused, its session ends here.
                    if let Err(refusal) = crate::services::launch_prep::recheck_privacy(check).await {
                        let sweep = app_core::rt::blocking("Local models only", move || {
                            let sweep = crate::services::agent_privacy::end_sessions(session.as_slice());
                            crate::services::launch_prep::on_tab_gone(&tab, seq);
                            sweep
                        })
                        .await;
                        return Err(match crate::commands::agent_privacy::unconfirmed_note(sweep) {
                            Some(note) => format!("{refusal} {note}"),
                            None => refusal,
                        });
                    }
                    Ok(())
                })
            }),
            installed: Arc::new(crate::services::agent_registry::binary_is_installed),
            new_project: Arc::new(crate::commands::projects::create_project_for_phone),
            assistant_options: Arc::new(|| Box::pin(crate::commands::assistant::assistant_options())),
        }
    }
}

/// Why the owner's spawn may not start a prepared launch detached, or
/// `None`. On the Windows session host only a launch `launch_prep::prepare`
/// marked (`PtyOptions::mux_wrapped`) runs: its wrap applies the desktop's
/// own routing rule (`session_host::route::routes_through_host`: the flag and
/// `persist_local_sessions` on, a local AI tab with a session name, never
/// the root scope, the Host session or a shell) and refuses a batch file
/// (`route::host_argv`). tmux wraps every local launch with a session name,
/// as before.
fn headless_spawn_refused(kind: crate::services::session_mux::MuxKind, wrapped: bool) -> Option<&'static str> {
    (kind == crate::services::session_mux::MuxKind::WinHost && !wrapped)
        .then_some("this launch does not run in the session host (only a local agent tab does)")
}

/// The owner's answer to a launch that may only rejoin its session
/// (`PreparedLaunch::host_attach_only`): nothing to start while it lives;
/// ended meanwhile, never created again — refused with the AI switch's own
/// code while the switch is off (`headless_create_error` reads it), else
/// with [`SESSION_ENDED`].
fn headless_rejoin(alive: bool, ai_off: bool) -> Result<(), String> {
    match (alive, ai_off) {
        (true, _) => Ok(()),
        (false, true) => Err(crate::services::ai_switch::AI_OFF.to_string()),
        (false, false) => Err(SESSION_ENDED.to_string()),
    }
}

/// A rejoin-only launch (a revival) whose session ended before the rejoin.
const SESSION_ENDED: &str = "the tab's session ended before it could be rejoined; start the tab again";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PairBody {
    #[serde(default)]
    code: String,
    device_name: String,
    public_key: String,
    /// An identity provider's ID token in place of a code (a hosted server,
    /// routed here by the gateway's OIDC callback; plan P5).
    #[serde(default)]
    oidc_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChallengeBody {
    device_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SessionBody {
    device_id: String,
    nonce: String,
    signature: String,
}

/// A same-origin URL the phone is about to open outside the app.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenTicketBody {
    url: String,
}

fn api_error(status: StatusCode, code: &str) -> (StatusCode, Json<serde_json::Value>) {
    (status, Json(json!({ "error": code })))
}

/// Whether the user switched AI off (`services::ai_switch`) — the same
/// `settings.json` the window writes.
fn ai_is_off(state: &HostState) -> bool {
    crate::services::ai_switch::is_off_at(&state.config.state_dir.join("settings.json"))
}

/// `403 ai_off` while AI is off, for a route that would type into an agent
/// or start a model.
fn ai_off_guard(state: &HostState) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    if ai_is_off(state) {
        Err(api_error(StatusCode::FORBIDDEN, crate::services::ai_switch::AI_OFF))
    } else {
        Ok(())
    }
}

fn exact_origin(headers: &HeaderMap, state: &HostState) -> bool {
    headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) == Some(state.config.origin.as_str())
}

fn cookie_token<'a>(headers: &'a HeaderMap, state: &HostState) -> Option<&'a str> {
    device_session_cookie(headers, &crate::services::server::host_of(&state.config.origin))
}

/// The phone store's session token in a request to the host whose origin's
/// `host[:port]` is `authority` — the browser transport behind the gateway
/// (`web_client::ServerLink`) asks with its public host.
pub fn device_session_cookie<'a>(headers: &'a HeaderMap, authority: &str) -> Option<&'a str> {
    session_cookie_in(&crate::brand::PAIR, cookie_port(authority), headers.get(header::COOKIE)?.to_str().ok()?)
}

/// The explicit port of `host[:port]`, `None` on the default one.
///
/// Cookies ignore ports: a phone host on `HOST:10000` and the server
/// gateway on `HOST` (`docs/context/server_gateway.md`, one shared Tailscale
/// Serve) share one cookie jar, so under one name each sign-in overwrote the
/// other's. A host on an explicit port names its cookie after it
/// (`session_cookie_name`). `validate_origin` drops a default port, so the
/// plain name stays the one a host on 443 always used.
fn cookie_port(authority: &str) -> Option<&str> {
    let (_, port) = authority.rsplit_once(':')?;
    (!port.is_empty() && port.bytes().all(|b| b.is_ascii_digit())).then_some(port)
}

/// The session cookie's name under `base` (`brand::SESSION_COOKIE` or a
/// pair's name) for a host on `port`.
fn session_cookie_name(base: &str, port: Option<&str>) -> String {
    match port {
        Some(port) => format!("{base}_{port}"),
        None => base.to_string(),
    }
}

/// The name this host sets its session cookie under.
fn own_session_cookie(state: &HostState) -> String {
    session_cookie_name(
        crate::brand::SESSION_COOKIE,
        cookie_port(&crate::services::server::host_of(&state.config.origin)),
    )
}

/// The session token in a `Cookie` header: the cookie under its current name,
/// else under the name an older build's host set (counted as a legacy hit).
/// A host on an explicit port reads only its own name: the old names never
/// carried a port, so one could be the default port's host's cookie.
fn session_cookie_in<'a>(pair: &crate::brand::Pair, port: Option<&str>, cookies: &'a str) -> Option<&'a str> {
    let named = |wanted: &str| {
        cookies.split(';').find_map(|part| {
            let (name, value) = part.trim().split_once('=')?;
            (name == wanted).then_some(value)
        })
    };
    if let Some(token) = named(&session_cookie_name(&pair.cur(crate::brand::Name::SESSION_COOKIE), port)) {
        return Some(token);
    }
    if port.is_some() {
        return None;
    }
    let token = named(&pair.legacy(crate::brand::Name::SESSION_COOKIE)?)?;
    crate::brand::legacy_hit("session-cookie");
    Some(token)
}

/// The terminal subprotocol to answer a WebSocket upgrade with, given what
/// the client offered: the current one, else the one an older build of the
/// phone app still offers (counted as a legacy hit). A phone keeps running
/// its cached app until the service worker has updated.
fn terminal_protocol_in(pair: &crate::brand::Pair, offered: &str) -> Option<String> {
    let offers = |wanted: &str| offered.split(',').any(|v| v.trim() == wanted);
    let current = pair.cur(crate::brand::Name::TERMINAL_PROTOCOL);
    if offers(&current) {
        return Some(current);
    }
    let old = pair.legacy(crate::brand::Name::TERMINAL_PROTOCOL)?;
    if !offers(&old) {
        return None;
    }
    crate::brand::legacy_hit("terminal-protocol");
    Some(old)
}

/// The paired phone a request comes from — the device behind its session
/// cookie or open ticket. Minted only by `authenticate`,
/// `authenticate_or_ticket` and `mutation_guard`, and the key to every
/// catalog read a phone route makes (`catalog`, `catalog_fresh`): a route
/// cannot look a scope up without saying whose request it is, so a scope
/// whose per-phone list leaves this phone out answers like an unknown id.
struct Phone(String);

impl Phone {
    fn device_id(&self) -> &str {
        &self.0
    }
}

fn authenticate(
    headers: &HeaderMap,
    state: &HostState,
) -> Result<Phone, (StatusCode, Json<serde_json::Value>)> {
    let token = cookie_token(headers, state)
        .ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "authentication_required"))?;
    state
        .auth
        .lock_ok()
        // Every authenticated request slides the session (`auth::SESSION_IDLE`).
        .touch(token)
        .map(Phone)
        .ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "authentication_required"))
}

/// `authenticate`, then refuse a phone the desktop keeps out of `section`
/// (`auth::HIDEABLE_SECTIONS`): every route of that section answers the same
/// 403, whatever it would have read or written.
fn section_guard(
    headers: &HeaderMap,
    state: &HostState,
    section: &str,
) -> Result<Phone, (StatusCode, Json<serde_json::Value>)> {
    let phone = authenticate(headers, state)?;
    if state
        .auth
        .lock_ok()
        .hides(phone.device_id(), section)
    {
        return Err(api_error(StatusCode::FORBIDDEN, "section_hidden"));
    }
    Ok(phone)
}

fn hidden_sections(state: &HostState, phone: &Phone) -> Vec<String> {
    let mut sections = state.auth.lock_ok().hidden_sections(phone.device_id());
    server_bridge::feature_hidden(&mut sections);
    sections
}

/// What an open ticket is bound to: the path and the query without its own
/// `ticket` pair, in the order the phone wrote them.
fn ticket_target(uri: &Uri) -> String {
    let query: Vec<&str> = uri
        .query()
        .unwrap_or_default()
        .split('&')
        .filter(|pair| !pair.is_empty() && !pair.starts_with("ticket="))
        .collect();
    if query.is_empty() {
        uri.path().to_string()
    } else {
        format!("{}?{}", uri.path(), query.join("&"))
    }
}

/// `authenticate`, or — for a file's bytes, which the phone opens in the
/// browser's own tab where the strict cookie does not follow — an open ticket
/// in the query that was issued for exactly this URL.
fn authenticate_or_ticket(
    headers: &HeaderMap,
    state: &HostState,
    uri: &Uri,
) -> Result<Phone, (StatusCode, Json<serde_json::Value>)> {
    let cookie = authenticate(headers, state);
    if cookie.is_ok() {
        return cookie;
    }
    let ticket = uri
        .query()
        .unwrap_or_default()
        .split('&')
        .find_map(|pair| pair.strip_prefix("ticket="));
    match ticket {
        Some(ticket) => state
            .auth
            .lock_ok()
            .redeem_ticket(ticket, &ticket_target(uri))
            .map(Phone)
            .ok_or_else(|| api_error(StatusCode::UNAUTHORIZED, "authentication_required")),
        None => cookie,
    }
}

/// `POST /api/v1/open-ticket` `{ url }` — the same URL with a short-lived
/// `ticket` added (`AuthStore::open_ticket`), for the phone to open a PDF in
/// the browser's viewer. Only the file routes that call
/// `authenticate_or_ticket` honour it.
async fn open_ticket(
    State(state): State<HostState>,
    headers: HeaderMap,
    Json(body): Json<OpenTicketBody>,
) -> impl IntoResponse {
    if let Err(error) = mutation_guard(&headers, &state) {
        return error;
    }
    let Some(token) = cookie_token(&headers, &state) else {
        return api_error(StatusCode::UNAUTHORIZED, "authentication_required");
    };
    let uri = match body.url.parse::<Uri>() {
        Ok(uri) if uri.scheme().is_none() && uri.authority().is_none() && uri.path().starts_with("/api/v1/") => uri,
        _ => return api_error(StatusCode::BAD_REQUEST, "invalid_url"),
    };
    let target = ticket_target(&uri);
    match state.auth.lock_ok().open_ticket(token, &target) {
        Ok(ticket) => {
            let joiner = if target.contains('?') { '&' } else { '?' };
            (StatusCode::OK, Json(json!({ "url": format!("{target}{joiner}ticket={ticket}") })))
        }
        Err(_) => api_error(StatusCode::UNAUTHORIZED, "authentication_required"),
    }
}

/// Run a catalog read without holding an async worker for it. A read past the
/// TTL forks `tmux ls` (bounded by `session_mux::tmux::LIST_TIMEOUT`, but seconds
/// against a hung tmux server) and every other read waits on the catalog mutex
/// behind it; done inline on the workers, a few such requests parked all of
/// them and the sidecar stopped answering anything — pings and terminal output
/// included. `block_in_place` hands this worker's other tasks to a fresh one
/// first. It is only legal on the multi-threaded runtime the sidecar runs on;
/// anywhere else (the current-thread runtime of a test) the read runs inline.
fn off_worker<T>(read: impl FnOnce() -> T) -> T {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(read)
        }
        _ => read(),
    }
}

/// The catalog as `phone` may see it: every scope whose per-phone list
/// leaves it out is gone (`Catalog::for_device`).
fn catalog(state: &HostState, phone: &Phone) -> Result<Catalog, (StatusCode, Json<serde_json::Value>)> {
    let shells = state.auth.lock_ok().shells_for(phone.device_id());
    catalog_unfiltered(state).map(|catalog| catalog.for_device(phone.device_id(), shells))
}

/// Asked again once the window was waited for and did not answer (up to
/// `DesktopRequest::response_timeout`), right before the host acts or reads in
/// its place: `phone` is still paired and still reaches the scope `raw_id`,
/// and in it the tab on `tmux_session` when the route names one. `Err` is what
/// the route answers a request that arrives now.
fn still_reached(
    state: &HostState,
    phone: &Phone,
    raw_id: &str,
    tmux_session: Option<&str>,
) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    if !state.auth.lock_ok().devices().iter().any(|device| device.id == phone.device_id()) {
        return Err(api_error(StatusCode::UNAUTHORIZED, "authentication_required"));
    }
    let catalog = catalog(state, phone)?;
    let project = catalog.projects.iter().find(|project| project.raw_id == raw_id);
    match tmux_session {
        None if project.is_none() => Err(api_error(StatusCode::NOT_FOUND, "project_not_found")),
        Some(name) if !project.is_some_and(|project| project.tabs.iter().any(|tab| tab.tmux_name == name)) => {
            Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"))
        }
        _ => Ok(()),
    }
}

/// Whether `phone` may have shell tabs: the host-wide switch
/// (`discovery::shells_open`) and its own (`auth::Device::shell_tabs`).
fn phone_shells(state: &HostState, phone: &Phone) -> bool {
    shells_open(&state.config.state_dir) && state.auth.lock_ok().shells_for(phone.device_id())
}

/// Every opted-in scope, whichever phones it is open to. Not for a phone's
/// request: only the agent-notice lookup (`agent_tab_ref`), which carries the
/// scope's list on to the push filter.
fn catalog_unfiltered(state: &HostState) -> Result<Catalog, (StatusCode, Json<serde_json::Value>)> {
    let key = state.auth.lock_ok().host_key().to_vec();
    off_worker(|| {
        state
            .catalog
            .lock_ok()
            .load(&state.config.state_dir, &key)
    })
    .map(|catalog| server_bridge::scoped(state, catalog))
    .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable"))
}

/// The create-tab poll is waiting for a tab the desktop has just been asked to
/// open, so by definition it is not in the cached snapshot yet.
fn catalog_fresh(state: &HostState, phone: &Phone) -> Result<Catalog, (StatusCode, Json<serde_json::Value>)> {
    let (key, shells) = {
        let auth = state.auth.lock_ok();
        (auth.host_key().to_vec(), auth.shells_for(phone.device_id()))
    };
    off_worker(|| {
        state
            .catalog
            .lock_ok()
            .load_fresh(&state.config.state_dir, &key)
    })
    .map(|catalog| server_bridge::scoped(state, catalog).for_device(phone.device_id(), shells))
    .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable"))
}

/// The host key the desktop mints its opaque ids with — the same
/// `mobile-control/host.key` — so an id minted here resolves there.
fn host_key(state: &HostState) -> Vec<u8> {
    state.auth.lock_ok().host_key().to_vec()
}

/// Whether a desktop answer means no window is open: the persisted-state
/// kinds are then answered from the state dir instead (`headless`, headless
/// owner plan H0). A desktop that answered anything else — including its
/// own error — is present, and its answer stands.
fn desktop_down(response: &Result<DesktopResponse, String>) -> bool {
    match response {
        Err(_) => true,
        Ok(DesktopResponse::Error { code, .. }) => code == "desktop_unavailable",
        Ok(_) => false,
    }
}

use crate::clock::now_ms;

/// Tell a window — should one be open after all — that the owner wrote a
/// slice behind its back (headless owner plan, H3). The owner only writes
/// when the desktop did not answer, so this normally reaches nothing; it is
/// the net for a window that was wedged past its deadline and recovered.
/// Fire-and-forget, never awaited by the phone's request.
fn poke_window(state: &HostState, raw_id: Option<&str>, slices: &[&str]) {
    poke_desktop(&state.config.control_dir, raw_id, slices);
}

/// [`poke_window`] from where there is no `HostState`: the MCP listener's
/// notices (`docs/headless_mcp_plan.md`) — a schedule proposal a headless
/// tab made shows in an open window at once. Does nothing off the runtime
/// (a thread the host did not start has no window to hurry).
fn poke_desktop(control_dir: &std::path::Path, raw_id: Option<&str>, slices: &[&str]) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
    let socket = control_dir.join("desktop-control.sock");
    let request = DesktopRequest::Refresh {
        request_id: new_request_id(),
        project_id: raw_id.map(str::to_string),
        slices: slices.iter().map(|s| s.to_string()).collect(),
    };
    runtime.spawn(async move {
        let _ = admin::desktop_call(&socket, &request).await;
    });
}

/// Today as the desktop-local `YYYY-MM-DD` the board's date columns read.
fn local_today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// Drop the cached catalog after a change the desktop has already written to
/// disk, so the next read cannot answer from before it.
fn catalog_stale(state: &HostState) {
    state
        .catalog
        .lock_ok()
        .invalidate();
}

/// `GET /healthz`. A linked desktop's phone app reads it cross-origin for its
/// switcher's lamp (`credentials: "omit"`): only a linked origin is answered
/// with CORS, and the body says nothing but that the host is up.
async fn health(State(state): State<HostState>, headers: HeaderMap) -> Response<Body> {
    let mut response = Json(json!({ "ok": true })).into_response();
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if let Some(origin) = origin.filter(|origin| linked(&state).iter().any(|entry| entry == origin)) {
        if let Ok(value) = HeaderValue::from_str(origin) {
            let headers = response.headers_mut();
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, value);
            headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
    }
    response
}

async fn pair(
    State(state): State<HostState>,
    headers: HeaderMap,
    Json(body): Json<PairBody>,
) -> impl IntoResponse {
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    if let Some(token) = body.oidc_token.as_deref() {
        // The provider's sign-in instead of a code: this daemon checks the
        // token itself (signature, issuer, audience, its own binding, the
        // nonce bound to this very key) before the store registers it.
        let control_dir = state.auth.lock_ok().control_dir().to_path_buf();
        if let Err(reason) = crate::services::server::oidc::check(&control_dir, token, &body.public_key).await {
            eprintln!("pair: identity provider sign-in refused: {reason}");
            return api_error(StatusCode::BAD_REQUEST, "invalid_oidc");
        }
        return match state.auth.lock_ok().pair_verified(&body.device_name, &body.public_key) {
            Ok(device_id) => (StatusCode::CREATED, Json(json!({ "device_id": device_id }))),
            Err(code) => api_error(StatusCode::BAD_REQUEST, &code),
        };
    }
    match state
        .auth
        .lock_ok()
        .pair(&body.code, &body.device_name, &body.public_key)
    {
        Ok(device_id) => (StatusCode::CREATED, Json(json!({ "device_id": device_id }))),
        Err(code) => api_error(StatusCode::BAD_REQUEST, &code),
    }
}

async fn challenge(
    State(state): State<HostState>,
    headers: HeaderMap,
    Json(body): Json<ChallengeBody>,
) -> impl IntoResponse {
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    match state.auth.lock_ok().challenge(&body.device_id) {
        Ok((nonce, payload, expires_at)) => (
            StatusCode::OK,
            Json(json!({ "nonce": nonce, "payload": payload, "expires_at": expires_at })),
        ),
        Err(code) => api_error(StatusCode::BAD_REQUEST, &code),
    }
}

async fn login(
    State(state): State<HostState>,
    headers: HeaderMap,
    Json(body): Json<SessionBody>,
) -> Response<Body> {
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin").into_response();
    }
    match state
        .auth
        .lock_ok()
        .login(&body.device_id, &body.nonce, &body.signature)
    {
        Ok((token, expires_at)) => {
            let mut response =
                Json(json!({ "ok": true, "expires_at": expires_at })).into_response();
            let cookie = format!("{}={token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200", own_session_cookie(&state));
            response
                .headers_mut()
                .insert(header::SET_COOKIE, HeaderValue::from_str(&cookie).unwrap());
            response
        }
        Err(code) => api_error(StatusCode::UNAUTHORIZED, &code).into_response(),
    }
}

async fn logout(State(state): State<HostState>, headers: HeaderMap) -> Response<Body> {
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin").into_response();
    }
    if let Some(token) = cookie_token(&headers, &state) {
        state.auth.lock_ok().logout(token);
    }
    let mut response = Json(json!({ "ok": true })).into_response();
    if let Ok(expired) = HeaderValue::from_str(&format!(
        "{}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0",
        own_session_cookie(&state)
    )) {
        response.headers_mut().insert(header::SET_COOKIE, expired);
    }
    // A cookie an older build's host set is expired as well; there is none
    // to name while the name is unchanged. Not on an explicit port: the old
    // name carried none, so it would expire the default port's host's cookie.
    let ported = cookie_port(&crate::services::server::host_of(&state.config.origin)).is_some();
    if let Some(old) = crate::brand::PAIR.legacy(crate::brand::Name::SESSION_COOKIE).filter(|_| !ported) {
        if let Ok(expired) =
            HeaderValue::from_str(&format!("{old}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"))
        {
            response.headers_mut().append(header::SET_COOKIE, expired);
        }
    }
    response
}

async fn status(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // A live probe, not a file check: the socket file outlives a desktop exit
    // (and every crash), and on Windows the nominal path is never a file.
    let desktop_available =
        state.web.on_server() || admin::desktop_reachable(&state.config.control_dir.join("desktop-control.sock")).await;
    let settings = std::fs::read(state.config.state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
    let show_untested_tags = settings
        .as_ref()
        .and_then(|settings| settings.get("show_untested_tags").and_then(|value| value.as_bool()))
        .unwrap_or(false);
    // The desktop's theme, for a phone that follows it. Only a short plain
    // name crosses: the phone checks it against the themes it knows.
    let color_scheme = settings
        .as_ref()
        .and_then(|settings| settings.get("color_scheme").and_then(|value| value.as_str()))
        .filter(|scheme| scheme.len() <= 32 && scheme.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'))
        .unwrap_or("light_lavender")
        .to_string();
    // The desktop's interface, for a phone that follows it: one of two words.
    // Lantern is the default, so only an explicit "classic" reads as Classic.
    let ui_style = match settings.as_ref().and_then(|settings| settings.get("ui_style")).and_then(|value| value.as_str()) {
        Some("classic") => "classic",
        _ => "lantern",
    };
    // From the settings read above, not a second read (`linked`).
    let linked_desktops: Vec<_> = match &settings {
        Some(settings) if !state.web.secure() => super::linked::linked_in(settings, &state.config.origin),
        _ => Vec::new(),
    }
    .into_iter()
    .map(|origin| json!({ "origin": origin }))
    .collect();
    // The machine's OpenVPN tunnel, for Home's lamp: read off the pidfiles,
    // since the tunnel registry is the window's. Only the word crosses, never
    // a config's path or name; null where no config is stored.
    let vpn = crate::services::openvpn::disk_tunnel_up(&state.config.state_dir)
        .map(|up| if up { "up" } else { "down" });
    // Which sign-in launch each version-dependent CLI takes on this host, so the
    // phone reads a sign-in tab as the desktop starts it (`signInLaunch.ts`): the
    // window's `agent_sign_in_ways` answer, flags only, never a path or a version.
    let sign_in_ways = crate::services::agent_registry::sign_in_ways();
    (
        StatusCode::OK,
        Json(
            json!({ "desktop_available": desktop_available, "host": state.config.host.display_name, "show_untested_tags": show_untested_tags, "color_scheme": color_scheme, "ui_style": ui_style, "hidden_sections": hidden_sections(&state, &phone), "ai_off": ai_is_off(&state), "linked_desktops": linked_desktops, "vpn": vpn, "sign_in_ways": sign_in_ways }),
        ),
    )
}

/// A fresh id for one desktop round trip — the key the window files the
/// pending answer under, so two requests must never share one. When the OS RNG
/// fails it is empty, and [`admin::desktop_call`] refuses an empty id with an
/// error answer instead of sending it: the request fails, and never takes
/// another request's reply (as the all-zero id it used to fall back to did).
fn new_request_id() -> String {
    super::auth::random_bytes::<16>()
        .map(|bytes| Base64UrlUnpadded::encode_string(&bytes))
        .unwrap_or_default()
}

fn tab_target(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
    agent_only: bool,
) -> Result<(String, String), (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some((project, tab)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    if agent_only && tab.public.kind != "agent" {
        return Err(api_error(StatusCode::BAD_REQUEST, "agent_tab_required"));
    }
    Ok((project.raw_id.clone(), tab.tmux_name.clone()))
}

fn agent_tab_target(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
) -> Result<(String, String), (StatusCode, Json<serde_json::Value>)> {
    tab_target(state, phone, tab_id, true)
}

/// [`agent_tab_target`] keeping the whole catalog record — what answering a
/// tab's schedules or transcript with no window open needs (its schedule
/// binding, command and folder), none of which is ever serialized back.
fn agent_tab(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
) -> Result<(String, ResolvedTab), (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some((project, tab)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    if tab.public.kind != "agent" {
        return Err(api_error(StatusCode::BAD_REQUEST, "agent_tab_required"));
    }
    Ok((project.raw_id.clone(), tab.clone()))
}

/// A scope with no folder the phone may use has nothing read from it, written
/// into it or probed with git on a phone's behalf — no files, outbox, inbox,
/// upload, markup, desktop-image or uncommitted-changes route. That is the
/// chat assistant's scope (a work folder and no project folder; a chat's own
/// files live in the CLI's transcript), a remote project whose mirror is not
/// there yet and a VM project with none: their `root` names nothing that
/// exists (`ResolvedProject::folder`). Every folder-shaped route asks this one
/// test, never the scope's kind (a box and the root console have a folder).
fn has_folder(project: &super::discovery::ResolvedProject) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    if !project.has_folder() {
        return Err(api_error(StatusCode::NOT_FOUND, "not_a_project"));
    }
    Ok(())
}

/// A tab that runs on its remote project's host has nothing on this machine
/// for a route to act on — its inbox, a sign-in, a desktop switch to it — so
/// such a route answers `409 tab_on_host` and the phone hides the control
/// (`docs/done/mobile_remote_host_tabs_plan.md`).
fn not_on_host(tab: &ResolvedTab) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    if tab.place.on_host() {
        return Err(api_error(StatusCode::CONFLICT, "tab_on_host"));
    }
    Ok(())
}

/// A real project folder: the scopes git is asked about (the dot, worktrees,
/// the Git sheet) and the 📁 drawer lists. A box and the root console have a
/// folder and are not projects; a project the phone has no folder of is not
/// either.
fn is_git_project(project: &super::discovery::ResolvedProject) -> bool {
    project.public.kind == ScopeKind::Project && project.has_folder()
}

/// Authentication and origin come before the body is even parsed, so an
/// anonymous or cross-origin request learns nothing from a validation error.
fn mutation_guard(
    headers: &HeaderMap,
    state: &HostState,
) -> Result<Phone, (StatusCode, Json<serde_json::Value>)> {
    let phone = authenticate(headers, state)?;
    if !exact_origin(headers, state) {
        return Err(api_error(StatusCode::FORBIDDEN, "invalid_origin"));
    }
    Ok(phone)
}

/// The whole HTTP surface in one place, so tests can drive every route
/// through the same middleware stack the sidecar serves.
fn router(state: HostState) -> Router {
    // Behind the gateway the socket is `wss:`; the CSP names it so.
    let header_state = Arc::new(HeaderState {
        secure: state.web.secure(),
        state_dir: state.config.state_dir.clone(),
        origin: state.config.origin.clone(),
    });
    Router::new()
        .route("/healthz", get(health))
        .route("/api/v1/pair", post(pair))
        .route("/api/v1/auth/challenge", post(challenge))
        .route("/api/v1/auth/session", post(login).delete(logout))
        .route("/api/v1/status", get(status))
        .route("/api/v1/todo", get(todo).post(todo_mutate))
        .route("/api/v1/alerts", get(alerts).post(alerts_resolve))
        .route("/api/v1/calendar", get(calendar).post(calendar_mutate))
        .route("/api/v1/push", get(push_get).put(push_put).delete(push_delete))
        .route("/api/v1/secrets", get(secrets_state))
        .route("/api/v1/secrets/enrol", post(secrets_enrol))
        .route("/api/v1/secrets/unlock", post(secrets_unlock_start))
        .route("/api/v1/secrets/unlock/finish", post(secrets_unlock_finish))
        .route("/api/v1/secrets/challenge", post(secrets_challenge))
        .route("/api/v1/secrets/repin", post(secrets_repin))
        .route("/api/v1/secrets/setup", post(secrets_setup))
        .route("/api/v1/secrets/recover", post(secrets_recover))
        .route("/api/v1/secrets/recovery-code", post(secrets_new_recovery_code))
        .route("/api/v1/mail", get(mail_overview))
        // Host-wide, no project or path: list, and load / unload / start.
        // A body is one action and at most one model name.
        .route("/api/v1/clis", get(cli_overview))
        .route(
            "/api/v1/local-models",
            get(local_models_list).merge(post(local_models_mutate).layer(DefaultBodyLimit::max(1024))),
        )
        // Machine-wide; a phone that may open the root console only.
        .route("/api/v1/vpn", get(vpn_list).merge(post(vpn_mutate).layer(DefaultBodyLimit::max(1024))))
        .route("/api/v1/mail/folders/{folder_id}", get(mail_folder))
        .route(
            "/api/v1/mail/folders/{folder_id}/messages/{message_id}",
            get(mail_message),
        )
        .route(
            "/api/v1/mail/folders/{folder_id}/messages/{message_id}/mark",
            post(mail_mark),
        )
        .route(
            "/api/v1/mail/folders/{folder_id}/messages/{message_id}/reply",
            post(mail_reply),
        )
        .route(
            "/api/v1/mail/folders/{folder_id}/messages/{message_id}/complete",
            post(mail_complete).layer(DefaultBodyLimit::max(16 * 1024)),
        )
        .route("/api/v1/activity", get(activity))
        .route("/api/v1/tabs/search", get(tabs_search))
        .route("/api/v1/projects", get(projects).post(new_project))
        .route("/api/v1/projects/{project_id}", get(project))
        .route(
            "/api/v1/projects/{project_id}/activate",
            post(activate_project),
        )
        .route("/api/v1/projects/{project_id}/tabs", post(create_tab))
        .route("/api/v1/projects/{project_id}/tabs/reopen", post(reopen_tab))
        .route("/api/v1/projects/{project_id}/tabs/archived/{archive_id}/restore", post(restore_archived_tab))
        .route(
            "/api/v1/projects/{project_id}/launch-options",
            get(launch_options),
        )
        .route("/api/v1/projects/{project_id}/git", get(project_git))
        .route("/api/v1/projects/{project_id}/diverged", get(diverged_list))
        .route("/api/v1/projects/{project_id}/diverged/preview", post(diverged_preview))
        .route("/api/v1/projects/{project_id}/diverged/resolve", post(diverged_resolve))
        .route("/api/v1/projects/{project_id}/diverged/diff", get(diverged_diff))
        .route(
            "/api/v1/projects/{project_id}/prompts",
            get(prompts).post(prompt_create),
        )
        .route(
            "/api/v1/projects/{project_id}/prompts/{prompt_id}",
            put(prompt_update).delete(prompt_delete),
        )
        .route(
            "/api/v1/projects/{project_id}/prompts/{prompt_id}/send",
            post(prompt_send),
        )
        .route(
            "/api/v1/tabs/{tab_id}",
            get(tab).put(rename_tab).delete(close_tab),
        )
        .route("/api/v1/tabs/{tab_id}/archive", post(archive_tab))
        .route("/api/v1/tabs/{tab_id}/color", put(color_tab))
        .route("/api/v1/tabs/{tab_id}/order", put(order_tab))
        .route("/api/v1/tabs/{tab_id}/prompt", post(sent_prompt))
        .route("/api/v1/tabs/{tab_id}/answer", post(answer_tab))
        .route("/api/v1/tabs/{tab_id}/held", post(hold_prompt))
        .route("/api/v1/tabs/{tab_id}/held/{held_id}", put(edit_held_prompt))
        .route("/api/v1/tabs/{tab_id}/undo-clear", post(undo_clear))
        .route("/api/v1/tabs/{tab_id}/chats", get(tab_chats))
        .route("/api/v1/tabs/{tab_id}/resume-chat", post(resume_tab_chat))
        .route("/api/v1/tabs/{tab_id}/worktrees", get(tab_worktrees))
        .route("/api/v1/tabs/{tab_id}/worktree", post(move_tab_worktree))
        .route("/api/v1/tabs/{tab_id}/locations", get(tab_locations))
        .route("/api/v1/tabs/{tab_id}/location", post(move_tab_location))
        .route("/api/v1/tabs/{tab_id}/assistant-models", get(assistant_models))
        .route(
            "/api/v1/tabs/{tab_id}/model-rows",
            get(model_rows).merge(post(remember_model_rows).layer(DefaultBodyLimit::max(MODEL_ROWS_BODY))),
        )
        .route("/api/v1/tabs/{tab_id}/assistant-model", post(switch_assistant_model))
        .route("/api/v1/tabs/{tab_id}/sign-in", post(sign_in_tab))
        .route("/api/v1/tabs/{tab_id}/teleport", post(teleport_tab))
        .route("/api/v1/tabs/{tab_id}/sign-in-callback", post(sign_in_callback))
        .route(
            "/api/v1/tabs/{tab_id}/schedules",
            get(schedules).post(schedule_create),
        )
        .route(
            "/api/v1/tabs/{tab_id}/schedules/{schedule_id}",
            put(schedule_update).delete(schedule_delete),
        )
        .route("/api/v1/tabs/{tab_id}/status", get(agent_status))
        .route("/api/v1/tabs/{tab_id}/transcript", get(agent_transcript))
        .route("/api/v1/tabs/{tab_id}/next-prompt", get(tab_next_prompt).post(tab_complete_prompt))
        .route("/api/v1/tabs/{tab_id}/uncommitted", get(tab_uncommitted))
        .route("/api/v1/tabs/{tab_id}/changes", get(tab_changes))
        .route("/api/v1/tabs/{tab_id}/named-files", get(tab_named_files))
        .route("/api/v1/tabs/{tab_id}/artifact", get(tab_artifact))
        .route("/api/v1/tabs/{tab_id}/terminal", get(terminal))
        // The phone's drop box takes a whole photo; every other body stays at
        // the control-message limit below (the inner layer wins).
        .route(
            "/api/v1/tabs/{tab_id}/inbox",
            get(inbox_described).merge(post(inbox_upload).layer(DefaultBodyLimit::max(inbox::MAX_INBOX_FILE))),
        )
        .route("/api/v1/tabs/{tab_id}/inbox/{name}", get(inbox_file).delete(inbox_delete))
        .route(
            "/api/v1/projects/{project_id}/inbox",
            post(project_inbox_upload).layer(DefaultBodyLimit::max(inbox::MAX_INBOX_FILE)),
        )
        .route(
            "/api/v1/inbox",
            post(global_inbox_upload).layer(DefaultBodyLimit::max(inbox::MAX_INBOX_FILE)),
        )
        // Vectors only — the layer pictures went up through the inbox.
        .route(
            "/api/v1/tabs/{tab_id}/markup",
            post(markup_submit).layer(DefaultBodyLimit::max(markup::MAX_MARKUP_BODY)),
        )
        .route("/api/v1/tabs/{tab_id}/markup/questions", get(markup_questions))
        .route(
            "/api/v1/tabs/{tab_id}/markup/undo/{undo_id}",
            get(markup_undo_preview).post(markup_undo).layer(DefaultBodyLimit::max(1024)),
        )
        .route(
            "/api/v1/tabs/{tab_id}/markup/undo/{undo_id}/settle",
            post(markup_undo_settle).layer(DefaultBodyLimit::max(1024)),
        )
        .route(
            "/api/v1/tabs/{tab_id}/markup/answer",
            post(markup_answer).layer(DefaultBodyLimit::max(MAX_MARKUP_ANSWER_BODY)),
        )
        .route(
            "/api/v1/tabs/{tab_id}/markup/dismiss",
            post(markup_dismiss).layer(DefaultBodyLimit::max(1024)),
        )
        // Markup objects (`host/markup_objects.rs`): a write carries a
        // layer's vectors, bounded as a Submit's are.
        .route("/api/v1/projects/{project_id}/board", get(board::project_board))
        .route("/api/v1/projects/{project_id}/markups", get(markup_objects::project_markups))
        .route(
            "/api/v1/projects/{project_id}/markups/at",
            get(markup_objects::markup_at).merge(put(markup_objects::markup_at_save).layer(DefaultBodyLimit::max(markup::MAX_MARKUP_BODY))),
        )
        .route(
            "/api/v1/projects/{project_id}/markups/{markup_id}/finish",
            post(markup_objects::markup_finish).layer(DefaultBodyLimit::max(1024)),
        )
        .route(
            "/api/v1/projects/{project_id}/markups/{markup_id}/rounds/{round}",
            post(markup_objects::markup_round).layer(DefaultBodyLimit::max(1024)),
        )
        .route("/api/v1/projects/{project_id}/markups/{markup_id}/questions", get(markup_objects::markup_questions_of))
        .route(
            "/api/v1/projects/{project_id}/markups/{markup_id}/answer",
            post(markup_objects::markup_answer_of).layer(DefaultBodyLimit::max(MAX_MARKUP_ANSWER_BODY)),
        )
        .route(
            "/api/v1/projects/{project_id}/markups/{markup_id}/dismiss",
            post(markup_objects::markup_dismiss_of).layer(DefaultBodyLimit::max(1024)),
        )
        .route("/api/v1/markups/attention", get(markup_objects::markups_attention))
        .route(
            "/api/v1/tabs/{tab_id}/desktop-images",
            get(desktop_images).post(attach_desktop_image),
        )
        .route("/api/v1/open-ticket", post(open_ticket))
        .route("/api/v1/tabs/{tab_id}/outbox", get(outbox_list).delete(outbox_clear))
        .route(
            "/api/v1/tabs/{tab_id}/outbox/{name}",
            get(outbox_file).delete(outbox_delete),
        )
        .route("/api/v1/projects/{project_id}/files", get(project_files_list))
        .route("/api/v1/projects/{project_id}/files/raw", get(project_files_raw))
        .route("/api/v1/projects/{project_id}/files/search", get(project_files_search))
        .route("/api/v1/projects/{project_id}/files/entry", get(project_files_entry))
        .route(
            "/api/v1/projects/{project_id}/files/upload",
            // The body is a stream the handler stages and caps itself
            // (`uploads::MAX_UPLOAD_FILE`); no extractor buffers it.
            delete(project_files_upload_undo).merge(post(project_files_upload)),
        )
        .route(
            "/api/v1/projects/{project_id}/files/folder",
            delete(project_files_folder_undo).merge(post(project_files_folder).layer(DefaultBodyLimit::max(1024))),
        )
        .route(
            "/api/v1/projects/{project_id}/files/docs",
            post(project_files_docs_create).layer(DefaultBodyLimit::max(1024)),
        )
        .route("/api/v1/projects/{project_id}/files/zip", get(project_files_zip))
        .route(
            "/api/v1/projects/{project_id}/files/remarks",
            post(project_files_remarks).layer(DefaultBodyLimit::max(REMARKS_BODY)),
        )
        .route(
            "/api/v1/projects/{project_id}/files/deck",
            // The body is the deck's own text, not an envelope: `deck::MAX_DECK`
            // and one byte more, so an over-size deck is refused by the layer.
            get(decks::deck_read).merge(post(decks::deck_save).layer(DefaultBodyLimit::max(deck::MAX_DECK + 1))),
        )
        .route("/api/v1/projects/{project_id}/presenting", get(decks::presenting))
        .route(
            "/api/v1/projects/{project_id}/presenting/{talk}/step",
            post(decks::presenting_step).layer(DefaultBodyLimit::max(1024)),
        )
        .route(
            "/api/v1/projects/{project_id}/outbox",
            get(project_outbox_list).delete(project_outbox_clear),
        )
        .route(
            "/api/v1/projects/{project_id}/outbox/{name}",
            get(project_outbox_file).delete(project_outbox_delete),
        )
        .route(PDF_FRAME_PATH, get(pdf_frame))
        .route("/", get(index))
        .route("/{*path}", get(static_asset))
        .layer(middleware::from_fn_with_state(state.clone(), server_bridge::no_window_to_open))
        .with_state(state.clone())
        // The browser desktop client's routes (`/desktop/*`, its socket) sit
        // under the same limits and headers; `/desktop/…` outranks the PWA's
        // catch-all by its static prefix.
        .merge(web_client::routes(state.web))
        .layer(DefaultBodyLimit::max(MAX_CONTROL_MESSAGE))
        .layer(middleware::from_fn(feature_gate))
        .layer(middleware::from_fn_with_state(header_state, security_headers))
}

/// The phone's mail, calendar and todo routes answer `403 feature_off` while
/// the admin or the user switched the feature off (hosted plan §6.7; always
/// on outside server mode).
async fn feature_gate(request: Request<Body>, next: Next) -> Response<Body> {
    use crate::services::server::{feature_on, Feature};
    let path = request.uri().path();
    let gated = |prefix: &str| path == prefix || path.starts_with(&format!("{prefix}/"));
    let off = (gated("/api/v1/mail") && !feature_on(Feature::Mail))
        || (gated("/api/v1/calendar") && !feature_on(Feature::Calendar))
        || (gated("/api/v1/todo") && !feature_on(Feature::Todo));
    if off {
        return api_error(StatusCode::FORBIDDEN, "feature_off").into_response();
    }
    next.run(request).await
}

/// The phone's Board route (`docs/tab_coordination_plan.md`, section 9).
mod answer;
mod board;
/// The phone's deck routes and clicker relay (`docs/phone_deck_plan.md`).
mod decks;
/// The phone's routes on markup objects (`docs/markup_objects_plan.md` §2.5).
mod markup_objects;
mod mcp_sweep;
mod server_bridge;
use mcp_sweep::*;

// The route families: each module holds its handlers whole. `router`, the
// session checks and the helpers the families share stay in this file.
mod calendar;
mod create;
mod documents;
mod drop_boxes;
mod git;
mod listen;
mod machine;
mod mail;
mod notices;
mod project_files;
mod projects;
mod schedules;
mod secrets;
mod tab_markup;
mod tab_moves;
mod tabs;
mod terminals;
mod todo;
mod transcripts;
use calendar::*;
use create::*;
use documents::*;
use drop_boxes::*;
use git::*;
pub use listen::*;
use machine::*;
use mail::*;
use notices::*;
use project_files::*;
use projects::*;
use schedules::*;
use secrets::*;
use tab_markup::*;
use tab_moves::*;
use answer::{answer_tab, phone_question, tab_folders, PhoneQuestion};
use tabs::*;
use terminals::*;
use todo::*;
use transcripts::*;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod validator_tests {
    use super::{valid_calendar_month, valid_mail_id};

    /// The month path segment is exactly `YYYY-MM` with a real month number;
    /// anything looser would reach the desktop's calendar store unvalidated.
    #[test]
    fn a_calendar_month_is_exactly_yyyy_mm_with_a_real_month() {
        assert!(valid_calendar_month("2026-09"));
        assert!(valid_calendar_month("2026-01"));
        assert!(valid_calendar_month("2026-12"));
        assert!(!valid_calendar_month("2026-00"));
        assert!(!valid_calendar_month("2026-13"));
        assert!(!valid_calendar_month("2026-9"));
        assert!(!valid_calendar_month("2026/09"));
        assert!(!valid_calendar_month("2026-09-01"));
        assert!(!valid_calendar_month("202a-09"));
        assert!(!valid_calendar_month(""));
        assert!(!valid_calendar_month("２０２６-09"), "fullwidth digits are 3 bytes each");
    }

    /// A mail id is an opaque handle: bounded, ASCII, and never a path.
    #[test]
    fn a_mail_id_is_a_bounded_opaque_ascii_handle() {
        assert!(valid_mail_id("m_7f3-AbC"));
        assert!(valid_mail_id(&"a".repeat(128)));
        assert!(!valid_mail_id(&"a".repeat(129)));
        assert!(!valid_mail_id(""));
        assert!(!valid_mail_id("../etc"));
        assert!(!valid_mail_id("id with space"));
        assert!(!valid_mail_id("id.json"));
        assert!(!valid_mail_id("ünïcode"));
    }
}

#[cfg(test)]
mod embedded_bundle_tests {
    use super::*;
    use axum::body::to_bytes;

    /// Threat recheck 2026-10-08, gap 20: the phone app comes from the bundle
    /// compiled into the binary and nowhere else. The dev-only overlay that
    /// served `target/mobile-pwa/` (any agent could write there) is gone, and
    /// the generated asset table names no folder to read one from.
    #[tokio::test]
    async fn the_phone_app_is_served_from_the_binary_only() {
        let generated = include_str!(concat!(env!("OUT_DIR"), "/mobile_assets.rs"));
        assert_eq!(generated.matches("pub ").count(), 1, "only MOBILE_ASSETS is generated");
        assert!(generated.starts_with("pub static MOBILE_ASSETS:"));

        let embedded = |name: &str| {
            MOBILE_ASSETS.iter().find(|(asset, _, _)| *asset == name).map(|(_, bytes, _)| bytes.to_vec())
        };
        let body = |response: Response<Body>| async move {
            let status = response.status();
            (status, to_bytes(response.into_body(), usize::MAX).await.unwrap().to_vec())
        };
        let shell = embedded("/index.html").expect("an index is always embedded");
        for path in ["/", "/index.html", "/some/app/route"] {
            assert_eq!(body(asset_response(path)).await, (StatusCode::OK, shell.clone()), "{path}");
        }
        assert_eq!(body(asset_response("/assets/index-planted.js")).await.0, StatusCode::NOT_FOUND);
        let frame = body(pdf_frame_response(&HeaderMap::new(), &[], false)).await;
        match embedded(PDF_FRAME_PATH) {
            Some(bytes) => assert_eq!(frame, (StatusCode::OK, bytes)),
            None => assert_eq!(frame.0, StatusCode::NOT_FOUND),
        }
    }
}
