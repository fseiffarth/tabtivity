//! The phone's alert list and push subscription routes, and the lookups a push
//! notice needs (`agent_tab_ref`, `notice_devices`).

use super::*;

/// Body of an alert row's ✓. The opaque row handle and nothing else: what the
/// row *is* — mail, meeting or card — and what resolving it does are the
/// desktop's, not the sidecar's, so there is no action to name here.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AlertResolveBody {
    alert_id: String,
}

/// A phone's Web Push subscription: `PushSubscription.toJSON()`'s endpoint and
/// keys, and what the phone wants to be told (`push::PushPrefs`).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PushBody {
    endpoint: String,
    p256dh: String,
    auth: String,
    #[serde(flatten)]
    prefs: PushPrefs,
}

/// The section an alert row belongs to: a card is the board's, an event the
/// calendar's, a mail the mail's.
fn alert_section(kind: &str) -> Option<&'static str> {
    match kind {
        "task" => Some("todo"),
        "event" => Some("calendar"),
        "mail" => Some("mail"),
        _ => None,
    }
}

/// Drop the alert rows of the sections this phone is kept out of.
pub(super) fn open_alerts(hidden: &[String], mut alerts: super::super::protocol::MobileAlertsSnapshot) -> super::super::protocol::MobileAlertsSnapshot {
    alerts
        .items
        .retain(|item| alert_section(&item.kind).is_none_or(|section| !hidden.iter().any(|h| h == section)));
    alerts
}

/// Alerts stay behind the live desktop bridge, just like the board and mail:
/// the desktop owns the alert setting, source gates, recurrence expansion, and
/// muted rows. The wire snapshot is deliberately display-only.
pub(super) async fn alerts(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    match server_bridge::desktop_call(&state, &desktop_socket, &DesktopRequest::Alerts { request_id }).await {
        Ok(DesktopResponse::Alerts { alerts }) => {
            let alerts = open_alerts(&hidden_sections(&state, &phone), alerts);
            (StatusCode::OK, Json(json!({ "alerts": alerts })))
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "desktop_unavailable" {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// Press one alert row's ✓ — the same three resolutions the desktop strip's own
/// button performs (`lib/alertDone`), reached by the opaque row handle the
/// snapshot published. Origin-checked like every other write; the sidecar
/// validates only the handle's shape, because what it *means* is the desktop's
/// alone. The answer is a fresh alerts snapshot, the way a board write answers
/// with the board.
pub(super) async fn alerts_resolve(
    State(state): State<HostState>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(request) = request_body::parse_json::<AlertResolveBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if request.alert_id.is_empty() || request.alert_id.len() > 128 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    // The handle is opaque, so a phone kept out of a section has its row's
    // kind looked up first: a ✓ on a row it was never shown is refused.
    let hidden = hidden_sections(&state, &phone);
    if !hidden.is_empty() {
        let request_id = new_request_id();
        match server_bridge::desktop_call(&state, &desktop_socket, &DesktopRequest::Alerts { request_id }).await {
            Ok(DesktopResponse::Alerts { alerts }) => {
                if !open_alerts(&hidden, alerts)
                    .items
                    .iter()
                    .any(|item| item.alert_id.as_deref() == Some(request.alert_id.as_str()))
                {
                    return api_error(StatusCode::FORBIDDEN, "section_hidden");
                }
            }
            _ => return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        }
    }
    let request_id = new_request_id();
    match server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::AlertResolve {
            request_id,
            alert_id: request.alert_id,
        },
    )
    .await
    {
        Ok(DesktopResponse::Alerts { alerts }) => {
            let alerts = open_alerts(&hidden, alerts);
            (StatusCode::OK, Json(json!({ "alerts": alerts })))
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "desktop_unavailable" {
                StatusCode::SERVICE_UNAVAILABLE
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// This device's push state and the key it must subscribe with. The endpoint
/// goes back only to the device that registered it, so the phone can tell a
/// browser-rotated subscription from the one on file.
///
/// A row the push service declared gone is `lapsed`, not `subscribed`: nothing
/// is sent to it, but its choices and the dead endpoint are still answered, so
/// the phone's silent refresh re-subscribes with them (`refreshPush`) instead
/// of leaving notices off. A phone bundle that predates the field reads
/// `subscribed: false` and behaves as it always did.
fn push_state(state: &HostState, device_id: &str) -> (StatusCode, Json<serde_json::Value>) {
    let auth = state.auth.lock_ok();
    let push = auth.push();
    let subscription = push.subscription(device_id);
    (
        StatusCode::OK,
        Json(json!({
            "vapid_public_key": push.public_key(),
            "subscribed": subscription.is_some_and(|s| !s.lapsed),
            "lapsed": subscription.is_some_and(|s| s.lapsed),
            "details": subscription.is_some_and(|s| s.details),
            "calendar": subscription.is_some_and(|s| s.calendar),
            "agents": subscription.map(|s| s.agents).unwrap_or_default(),
            "endpoint": subscription.map(|s| s.endpoint.clone()),
        })),
    )
}

pub(super) async fn push_get(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    match authenticate(&headers, &state) {
        Ok(phone) => push_state(&state, phone.device_id()),
        Err(error) => error,
    }
}

/// Subscribe this phone to push notices. The only route that makes the host
/// talk to anything off the tailnet, so the endpoint must name a push vendor
/// (`push::endpoint_origin`) before it is stored.
pub(super) async fn push_put(
    State(state): State<HostState>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.0,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(request) = request_body::parse_json::<PushBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let stored = state
        .auth
        .lock_ok()
        .push_subscribe(&device_id, &request.endpoint, &request.p256dh, &request.auth, request.prefs);
    if stored.is_err() {
        return api_error(StatusCode::BAD_REQUEST, "invalid_push_subscription");
    }
    push_state(&state, &device_id)
}

pub(super) async fn push_delete(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let device_id = match authenticate(&headers, &state) {
        Ok(phone) => phone.0,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    if state
        .auth
        .lock_ok()
        .push_unsubscribe(&device_id)
        .is_err()
    {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "push_unavailable");
    }
    push_state(&state, &device_id)
}

/// The agent tab a tmux session is, as the phone knows it — for an agent-turn
/// notice (`AdminRequest::AgentTurn`). Only a tab the catalog already offers a
/// phone resolves, so a notice can never name one the phone could not open.
///
/// Not a phone's request, so it reads the unfiltered catalog and hands the
/// scope's per-phone list on: the push filter sends only to those phones.
pub(super) fn agent_tab_ref(state: &HostState, tmux_session: &str) -> Option<AgentTabRef> {
    let catalog = catalog_unfiltered(state).ok()?;
    catalog.projects.iter().find_map(|project| {
        project
            .tabs
            .iter()
            .find(|tab| tab.tmux_name == tmux_session && tab.public.kind == "agent")
            .map(|tab| AgentTabRef {
                project_id: project.public.id.clone(),
                project_label: project.public.label.clone(),
                tab_id: tab.public.id.clone(),
                tab_label: tab.public.label.clone(),
                attached: state.terminal_registry.is_watched(tmux_session),
                devices: notice_devices(project, tab),
            })
    })
}

/// The phones an agent notice for `tab` may go to: the scope's per-phone
/// list, except in the assistant scope, where Tabby is one chat per device:
/// a chat's notice goes to its own phone alone (while the scope still
/// reaches it), and a desktop chat's to none.
fn notice_devices(project: &ResolvedProject, tab: &ResolvedTab) -> Option<Vec<String>> {
    if project.public.kind != ScopeKind::Assistant {
        return project.devices.clone();
    }
    Some(tab.assistant_device.iter().filter(|device| project.reaches(device)).cloned().collect())
}
