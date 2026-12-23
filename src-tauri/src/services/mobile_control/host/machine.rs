//! The phone's machine-wide routes: local models, VPN configurations and the
//! CLI overview. None names a project, a path or a command.

use super::*;

/// The window's answer to a local-models request, as the phone gets it: the
/// list rebuilt by `local_models::sanitize` under `ok`, a refusal as its code
/// alone (`local_models::refusal`), and anything else — no window, a wedged
/// one, an answer of another kind — as `desktop_unavailable`, which the phone
/// reads as "open the app on the desktop". There is no headless answer.
fn local_models_response(
    response: Result<DesktopResponse, String>,
    ok: StatusCode,
) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::LocalModels { server, can_start, start_failed, models, runtimes }) => {
            (ok, Json(local_models::sanitize_with(&server, can_start, start_failed, &models, &runtimes)))
        }
        Ok(DesktopResponse::Error { code, .. }) => {
            let (status, code) = local_models::refusal(&code);
            api_error(status, code)
        }
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// Whether the phone's Local models are closed to this request: the switch is
/// off, or — on a server daemon — the phone's account is not the
/// administrator's, whose shared Ollama it is (hosted plan §3.3; the role is
/// the gateway's header, which only the gateway can send). Closed, the phone
/// leaves the section out.
pub(super) fn local_models_closed(state: &HostState, headers: &HeaderMap) -> bool {
    let not_admin = state.web.on_server()
        && crate::services::server::gateway_role_in(headers) != crate::services::core_dispatch::Role::Admin;
    not_admin || !local_models::local_models_open(&state.config.state_dir)
}

/// A Local models request answered: by the window on a desktop, by this
/// process on a server daemon, which has none (`local_models::answer_here`).
async fn local_models_call(state: &HostState, request: DesktopRequest) -> Result<DesktopResponse, String> {
    if state.web.on_server() {
        let action = match request {
            DesktopRequest::LocalModelMutate { action, .. } => Some(action),
            _ => None,
        };
        return Ok(local_models::answer_here(state.web.ctx.clone(), &state.config.state_dir, action).await);
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    server_bridge::desktop_call(state, &desktop_socket, &request).await
}

/// `GET /api/v1/local-models` — the desktop's installed Ollama models, their
/// residency and the server's state. Host-wide; the switch is read per
/// request and, when off, answers before the desktop is asked.
pub(super) async fn local_models_list(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(error) = authenticate(&headers, &state) {
        return error;
    }
    if local_models_closed(&state, &headers) {
        return api_error(StatusCode::FORBIDDEN, "local_models_disabled");
    }
    let request_id = new_request_id();
    local_models_response(local_models_call(&state, DesktopRequest::LocalModels { request_id }).await, StatusCode::OK)
}

/// The root console as this phone's scope, which the VPN routes need: a tunnel
/// reroutes the whole computer. `403 vpn_disabled` without it, and on a server
/// daemon, whose machine is nobody's to reroute from a phone.
fn vpn_root(state: &HostState, phone: &Phone) -> Result<ResolvedProject, (StatusCode, Json<serde_json::Value>)> {
    if state.web.on_server() {
        return Err(api_error(StatusCode::FORBIDDEN, "vpn_disabled"));
    }
    let Ok(snapshot) = catalog(state, phone) else {
        return Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable"));
    };
    snapshot
        .projects
        .iter()
        .find(|project| project.public.kind == ScopeKind::Root)
        .cloned()
        .ok_or_else(|| api_error(StatusCode::FORBIDDEN, "vpn_disabled"))
}

async fn vpn_call(state: &HostState, request: &DesktopRequest) -> Result<DesktopResponse, String> {
    server_bridge::desktop_call(state, &state.config.control_dir.join("desktop-control.sock"), request).await
}

/// The window's answer to a VPN request, as the phone gets it
/// (`vpn::sanitize`, `vpn::refusal`).
fn vpn_response(state: &HostState, phone: &Phone, response: Result<DesktopResponse, String>) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Vpn { connect, configs }) => (
            StatusCode::OK,
            Json(vpn::sanitize(&host_key(state), &connect, &configs, phone_shells(state, phone))),
        ),
        Ok(DesktopResponse::Error { code, .. }) => {
            let (status, code) = vpn::refusal(&code);
            api_error(status, code)
        }
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `GET /api/v1/vpn` — the desktop's OpenVPN configs and their tunnels' states
/// (`mobile_control::vpn`), for a phone that may open the root console.
pub(super) async fn vpn_list(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = vpn_root(&state, &phone) {
        return error;
    }
    let response = vpn_call(&state, &DesktopRequest::Vpn { request_id: new_request_id() }).await;
    vpn_response(&state, &phone, response)
}

/// `POST /api/v1/vpn` `{ action: connect | restart, id, idempotency_key }`.
/// Answers the fresh list, or — a connect that asks for the computer password —
/// the root-console tab it runs in (`201`, as a tab create).
pub(super) async fn vpn_mutate(State(state): State<HostState>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(body) = request_body::parse_json::<vpn::VpnBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if body.idempotency_key.len() < 16 || body.idempotency_key.len() > 128 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let root = match vpn_root(&state, &phone) {
        Ok(root) => root,
        Err(error) => return error,
    };
    // The id is resolved against the window's own list, so a phone can never
    // name a file of its choosing.
    let (connect, configs) = match vpn_call(&state, &DesktopRequest::Vpn { request_id: new_request_id() }).await {
        Ok(DesktopResponse::Vpn { connect, configs }) => (connect, configs),
        other => return vpn_response(&state, &phone, other),
    };
    let Some(config) = vpn::find(&host_key(&state), &configs, &body.id) else {
        return api_error(StatusCode::NOT_FOUND, "vpn_not_found");
    };
    if body.action == MobileVpnAction::Connect && connect == "terminal" {
        if !phone_shells(&state, &phone) {
            return api_error(StatusCode::FORBIDDEN, "shells_off");
        }
        if let Err(error) = creatable(&root, &CreateTabKind::Shell, false) {
            return error;
        }
    }
    let response = vpn_call(
        &state,
        &DesktopRequest::VpnMutate {
            request_id: new_request_id(),
            action: body.action,
            config: config.path.clone(),
            idempotency_key: body.idempotency_key,
        },
    )
    .await;
    if matches!(response, Ok(DesktopResponse::Created { .. })) {
        return answer_created(&state, &phone, &root.public.id, response).await;
    }
    vpn_response(&state, &phone, response)
}

/// `GET /api/v1/clis[?refresh=1]` — the CLI overview (`services::cli_overview`):
/// per agent CLI in use its plan and usage windows. The window answers, with
/// Claude's `/usage` panel; with no window the sidecar answers from the files
/// alone (plans, Codex's last-turn windows), since reading the panel runs the
/// CLI (`headless::agent_status` makes the same call). Either way the rows are
/// cut to what a phone may see (`cli_overview::for_phone`).
pub(super) async fn cli_overview(
    State(state): State<HostState>,
    headers: HeaderMap,
    Query(query): Query<AgentStatusQuery>,
) -> impl IntoResponse {
    if let Err(error) = authenticate(&headers, &state) {
        return error;
    }
    let refresh = matches!(query.refresh.as_deref(), Some("1" | "true"));
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::CliOverview { request_id: new_request_id(), refresh },
    )
    .await;
    // Anything but the window's rows — no window, or one whose page predates
    // the request — is answered from the files.
    let (rows, desktop_available) = match response {
        Ok(DesktopResponse::CliOverview { clis }) => (clis, true),
        other => {
            let state_dir = state.config.state_dir.clone();
            let rows = tokio::task::spawn_blocking(move || {
                let logins = crate::services::agent_auth::status_in(&state_dir, &crate::paths::home_dir());
                crate::services::cli_overview::rows_in(&state_dir, &logins)
            })
            .await
            .unwrap_or_default();
            (rows, state.web.on_server() || !desktop_down(&other))
        }
    };
    (
        StatusCode::OK,
        Json(json!({
            "clis": crate::services::cli_overview::for_phone(rows),
            "desktop_available": desktop_available,
        })),
    )
}

/// `POST /api/v1/local-models` `{ action: load | unload | start, model? }`.
/// Guarded like every write; then the switch, then the action — a pull, a
/// delete or anything else unnamed is `unsupported_action` and never reaches
/// the desktop. The answer is the fresh list: 202 for a load or a start,
/// which run on in the window after it answers, 200 for an unload.
pub(super) async fn local_models_mutate(
    State(state): State<HostState>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    if let Err(error) = mutation_guard(&headers, &state) {
        return error;
    }
    if local_models_closed(&state, &headers) {
        return api_error(StatusCode::FORBIDDEN, "local_models_disabled");
    }
    let Ok(body) = request_body::parse_json::<serde_json::Value>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let action = match local_models::parse_action(&body) {
        Ok(action) => action,
        Err(code) => return api_error(StatusCode::BAD_REQUEST, code),
    };
    let ok = match action {
        LocalModelAction::Unload { .. } | LocalModelAction::RuntimeUnload { .. } => StatusCode::OK,
        LocalModelAction::Load { .. } | LocalModelAction::RuntimeLoad { .. } | LocalModelAction::Start => {
            if let Err(error) = ai_off_guard(&state) {
                return error;
            }
            StatusCode::ACCEPTED
        }
    };
    let request_id = new_request_id();
    local_models_response(local_models_call(&state, DesktopRequest::LocalModelMutate { request_id, action }).await, ok)
}
