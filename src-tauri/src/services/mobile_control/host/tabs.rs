//! The phone's routes on one tab: reading its row, renaming, colouring,
//! ordering, archiving and closing it, the prompt it sent, the messages held for
//! it, signing its CLI in and teleporting a cloud session. With no window the
//! headless owner edits the scope's session file (`headless_tab_edit`).

use super::*;

/// Longest composer prompt a phone reports as sent, in bytes. A prompt is typed
/// or dictated; a pasted log beyond this is still sent to the session, only
/// not recorded in its history.
const MAX_SENT_PROMPT: usize = 16 * 1024;

/// The scope's state-dir session file, which the headless tab edits lock.
fn scope_session_file(state: &HostState, raw_id: &str) -> PathBuf {
    headless::session_file(&state.config.state_dir, raw_id)
}

/// A tab edit applied to the session file because no window was open to
/// apply it to a store (headless owner plan, H3): the catalog is re-read so
/// the answer is the row as stored, as the desktop path answers it.
fn headless_tab_edit(
    state: &HostState,
    phone: &Phone,
    raw_id: &str,
    tab_id: &str,
    tmux_session: &str,
    edited: Result<crate::schema::session::TerminalSession, String>,
    fallback: serde_json::Value,
) -> (StatusCode, Json<serde_json::Value>) {
    match edited {
        Ok(_) => {
            catalog_stale(state);
            poke_window(state, Some(raw_id), &["workspace"]);
            let row = catalog_fresh(state, phone)
                .ok()
                .and_then(|next| next.tab(tab_id).map(|(_, tab)| tab.public.clone()));
            match row {
                Some(mut row) => {
                    row.viewer_busy = state.terminal_registry.is_busy(tmux_session);
                    (StatusCode::OK, Json(json!({ "tab": row, "desktop_available": state.web.on_server() })))
                }
                None => {
                    let mut answer = fallback;
                    answer["desktop_available"] = json!(state.web.on_server());
                    (StatusCode::OK, Json(answer))
                }
            }
        }
        Err(code) => headless_tab_error(&code),
    }
}

fn headless_tab_error(code: &str) -> (StatusCode, Json<serde_json::Value>) {
    if code == crate::services::workspace::TAB_NOT_FOUND {
        api_error(StatusCode::NOT_FOUND, "tab_not_found")
    } else {
        eprintln!("mobile: a tab edit with no window failed: {code}");
        api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable")
    }
}

pub(super) async fn tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(catalog) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((_, tab)) = catalog.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    let mut row = tab.public.clone();
    row.viewer_busy = state.terminal_registry.is_busy(&tab.tmux_name);
    (StatusCode::OK, Json(json!({ "tab": row })))
}

/// A phone-supplied tab label. Anything the catalog would later truncate, or
/// that would smuggle control characters into a terminal title, is refused here
/// rather than stored and quietly re-rendered as something else.
pub(super) fn clean_tab_label(raw: &str) -> Option<String> {
    crate::services::workspace::clean_tab_label(raw)
}

/// `PUT /api/v1/tabs/{id}` — rename one agent tab. The desktop owns the write
/// (the tab layout is its state, not the sidecar's), so this is a bridge call;
/// the fresh catalog read afterwards is what makes the new label visible to the
/// caller in the same response instead of one poll later.
pub(super) async fn rename_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct RenameBody {
        label: String,
    }
    let Ok(request) = request_body::parse_json::<RenameBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let Some(label) = clean_tab_label(&request.label) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_label");
    };
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::RenameTab {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tmux_session.clone(),
            label: label.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project_id, Some(&tmux_session)) {
            return error;
        }
        // No window: the rename lands in the session file through the
        // workspace service, and the desktop's next sync keeps it.
        let edited = crate::services::workspace::rename_tab_in(&scope_session_file(&state, &project_id), &project_id, &tmux_session, &label);
        return headless_tab_edit(&state, &phone, &project_id, &tab_id, &tmux_session, edited, json!({ "label": label }));
    }
    match response {
        Ok(DesktopResponse::Renamed { label }) => {
            let row = catalog_fresh(&state, &phone)
                .ok()
                .and_then(|next| next.tab(&tab_id).map(|(_, tab)| tab.public.clone()));
            match row {
                Some(mut row) => {
                    row.viewer_busy = state.terminal_registry.is_busy(&tmux_session);
                    (StatusCode::OK, Json(json!({ "tab": row })))
                }
                // The desktop persists asynchronously, so a catalog that has not
                // caught up yet is not a failed rename; answer with what the
                // desktop stored and let the screen's poll bring the rest.
                None => (StatusCode::OK, Json(json!({ "label": label }))),
            }
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" => StatusCode::NOT_FOUND,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `PUT /api/v1/tabs/{id}/color` — paint one tab, agent or shell, with a colour
/// from the palette, or clear it with `null`/`""`.
///
/// Its own route rather than a field on the rename above, for two reasons that
/// both matter: the rename is agent-only (`agent_tab_target`) while a colour is
/// for any tab the phone lists, and that body is `deny_unknown_fields`, so a
/// phone sending a colour to an older sidecar would have had its *rename*
/// refused whole. The desktop owns the write, as with every tab-layout change.
pub(super) async fn color_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct ColorBody {
        #[serde(default)]
        color: Option<String>,
    }
    let Ok(request) = request_body::parse_json::<ColorBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let Ok(color) = clean_tab_color(request.color.as_deref()) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_color");
    };
    let (project_id, tmux_session) = match tab_target(&state, &phone, &tab_id, false) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::ColorTab {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tmux_session.clone(),
            color: color.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project_id, Some(&tmux_session)) {
            return error;
        }
        let edited = crate::services::workspace::color_tab_in(&scope_session_file(&state, &project_id), &project_id, &tmux_session, color.as_deref());
        return headless_tab_edit(&state, &phone, &project_id, &tab_id, &tmux_session, edited, json!({ "color": color }));
    }
    match response {
        Ok(DesktopResponse::Colored { color }) => {
            let row = catalog_fresh(&state, &phone)
                .ok()
                .and_then(|next| next.tab(&tab_id).map(|(_, tab)| tab.public.clone()));
            match row {
                Some(mut row) => {
                    row.viewer_busy = state.terminal_registry.is_busy(&tmux_session);
                    (StatusCode::OK, Json(json!({ "tab": row })))
                }
                // The desktop persists asynchronously, so a catalog that has not
                // caught up is not a failed write — answer with what it stored,
                // exactly as the rename route does.
                None => (StatusCode::OK, Json(json!({ "color": color }))),
            }
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" => StatusCode::NOT_FOUND,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `POST /api/v1/tabs/{id}/prompt` — the phone's composer sent `message` to
/// this agent tab. The words went to tmux through the terminal socket; this
/// hands them to the desktop, which records them in the tab's prompt history
/// (`DesktopRequest::TabPrompt`). The phone does not wait on it for anything:
/// a failed report costs a row in a list, never the prompt.
pub(super) async fn sent_prompt(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct PromptBody {
        message: String,
    }
    let Ok(request) = request_body::parse_json::<PromptBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let message = request.message.trim();
    if message.is_empty() || message.len() > MAX_SENT_PROMPT {
        return api_error(StatusCode::BAD_REQUEST, "invalid_prompt");
    }
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::TabPrompt {
            request_id,
            project_id: project_id.clone(),
            tmux_session,
            message: message.to_string(),
            device_id: Some(phone.device_id().to_string()),
        },
    )
    .await;
    if desktop_down(&response) {
        // No window: the owner writes the history row (headless owner plan,
        // H3); the words already reached the tab through the terminal socket.
        let Ok((_, tab)) = agent_tab(&state, &phone, &tab_id) else {
            return api_error(StatusCode::NOT_FOUND, "tab_not_found");
        };
        return match headless::record_prompt(&state.config.state_dir, &project_id, &tab, message, Some(phone.device_id())) {
            Ok(recorded) => {
                if recorded {
                    poke_window(&state, Some(&project_id), &["prompts"]);
                }
                (StatusCode::OK, Json(json!({ "recorded": recorded, "desktop_available": state.web.on_server() })))
            }
            Err(why) => {
                eprintln!("mobile: recording a phone prompt with no window failed: {why}");
                api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable")
            }
        };
    }
    match response {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "recorded": true }))),
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" => StatusCode::NOT_FOUND,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// The words of a held prompt, as a route reads them off the body: trimmed,
/// and bounded like a sent prompt.
fn held_message(body: &Bytes) -> Result<String, (StatusCode, Json<serde_json::Value>)> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct HeldBody {
        message: String,
    }
    let Ok(request) = request_body::parse_json::<HeldBody>(body) else {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_request"));
    };
    let message = request.message.trim();
    if message.is_empty() || message.len() > MAX_SENT_PROMPT {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_prompt"));
    }
    Ok(message.to_string())
}

/// A held prompt's id is a rule id the desktop minted (a UUID); anything
/// else never reaches it.
fn valid_held_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Ask the window to hold or edit a phone prompt; with no window the owner
/// does it (`headless` — `fallback` answers the held id), marks the rule as a
/// phone hold for its own scheduler and pokes a window that may be opening.
async fn held_call(
    state: &HostState,
    phone: &Phone,
    request: DesktopRequest,
    fallback: impl FnOnce() -> Result<String, String>,
) -> (StatusCode, Json<serde_json::Value>) {
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(state, &desktop_socket, &request).await;
    let code = if desktop_down(&response) {
        if let DesktopRequest::HoldPrompt { project_id, tmux_session, .. } | DesktopRequest::EditHeldPrompt { project_id, tmux_session, .. } = &request {
            if let Err(error) = still_reached(state, phone, project_id, Some(tmux_session)) {
                return error;
            }
        }
        match fallback() {
            Ok(held_id) => {
                state.holds.hold(&held_id);
                if let DesktopRequest::HoldPrompt { project_id, .. } | DesktopRequest::EditHeldPrompt { project_id, .. } = &request {
                    poke_window(state, Some(project_id), &["schedules"]);
                }
                return (StatusCode::OK, Json(json!({ "id": held_id, "desktop_available": state.web.on_server() })));
            }
            Err(code) if matches!(code.as_str(), "tab_not_found" | "held_gone" | "held_busy" | "invalid_prompt" | "tab_on_host") => code,
            Err(why) => {
                // A file the owner could not write: the phone types the words.
                eprintln!("mobile: holding a phone prompt with no window failed: {why}");
                "desktop_unavailable".to_string()
            }
        }
    } else {
        match response {
            Ok(DesktopResponse::Held { held_id }) => return (StatusCode::OK, Json(json!({ "id": held_id }))),
            Ok(DesktopResponse::Error { code, .. }) => code,
            _ => "desktop_unavailable".to_string(),
        }
    };
    api_error(
        match code.as_str() {
            "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
            "tab_not_found" => StatusCode::NOT_FOUND,
            "held_gone" | "held_busy" | "tab_on_host" => StatusCode::CONFLICT,
            _ => StatusCode::BAD_REQUEST,
        },
        &code,
    )
}

/// `POST /api/v1/tabs/{id}/held` — the phone's composer sent `message` while
/// the agent was at work: the desktop holds it and delivers it at the tab's
/// next safe idle point (`DesktopRequest::HoldPrompt`), so it stays editable
/// until then. Answered with the id to edit it by. A refusal costs nothing:
/// the phone then types the words itself, as it does for an idle agent.
pub(super) async fn hold_prompt(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let message = match held_message(&body) {
        Ok(message) => message,
        Err(error) => return error,
    };
    let (project_id, tab) = match agent_tab(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let request_id = new_request_id();
    let state_dir = state.config.state_dir.clone();
    let (status, body) = held_call(
        &state,
        &phone,
        DesktopRequest::HoldPrompt {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tab.tmux_name.clone(),
            message: message.clone(),
            device_id: Some(phone.device_id().to_string()),
        },
        // With no window the owner types only into local tmux: a host tab's
        // prompt has nobody to deliver it.
        || {
            not_on_host(&tab).map_err(|_| "tab_on_host".to_string())?;
            headless::hold_prompt(&state_dir, &project_id, &tab, &message, Some(phone.device_id()), chrono::Local::now())
        },
    )
    .await;
    (if status == StatusCode::OK { StatusCode::CREATED } else { status }, body)
}

/// `PUT /api/v1/tabs/{id}/held/{held_id}` — new words for a prompt the desktop
/// still holds. `409 held_gone` once the agent has it, `409 held_busy` while
/// it is being typed (`DesktopRequest::EditHeldPrompt`).
pub(super) async fn edit_held_prompt(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, held_id)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    if !valid_held_id(&held_id) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let message = match held_message(&body) {
        Ok(message) => message,
        Err(error) => return error,
    };
    let (project_id, tab) = match agent_tab(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let request_id = new_request_id();
    let state_dir = state.config.state_dir.clone();
    held_call(
        &state,
        &phone,
        DesktopRequest::EditHeldPrompt {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tab.tmux_name.clone(),
            held_id: held_id.clone(),
            message: message.clone(),
            device_id: Some(phone.device_id().to_string()),
        },
        || {
            not_on_host(&tab).map_err(|_| "tab_on_host".to_string())?;
            headless::edit_held_prompt(&state_dir, &project_id, &tab, &held_id, &message, Some(phone.device_id())).map(|()| held_id.clone())
        },
    )
    .await
}

/// `POST /api/v1/tabs/{id}/sign-in-callback` — the address the phone's browser
/// ended on after an agent CLI's sign-in redirected it to `localhost`, handed
/// to the listener that CLI is waiting on here (`sign_in`). The tab only
/// scopes who may ask: the address is checked on its own terms, and the
/// answer carries the listener's status and nothing it sent.
pub(super) async fn sign_in_callback(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct CallbackBody {
        url: String,
    }
    let Ok(request) = request_body::parse_json::<CallbackBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    // The listener is on this machine; a host tab's CLI waits on the host's.
    match agent_tab(&state, &phone, &tab_id) {
        Ok((_, tab)) => {
            if let Err(error) = not_on_host(&tab) {
                return error;
            }
        }
        Err(error) => return error,
    }
    let callback = match sign_in::parse_callback(&request.url, state.config.host.port) {
        Ok(callback) => callback,
        Err(code) => return api_error(StatusCode::BAD_REQUEST, code),
    };
    match sign_in::deliver(&callback).await {
        Ok(status) => (StatusCode::OK, Json(json!({ "delivered": true, "status": status }))),
        Err(code) => api_error(StatusCode::BAD_GATEWAY, code),
    }
}

/// `POST /api/v1/tabs/{id}/sign-in` — open a sign-in tab for the CLI this
/// agent tab runs, beside it: the CLI's own login command in the flow a phone
/// can finish (`src/lib/agents/signInLaunch.ts`), chosen by the desktop from
/// the tab's command. The phone names the tab by opaque id and the way in
/// (`alternate`); the tmux name it resolves to goes to the desktop alone.
pub(super) async fn sign_in_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct SignInBody {
        #[serde(default)]
        alternate: bool,
        idempotency_key: String,
    }
    let Ok(body) = request_body::parse_json::<SignInBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if body.idempotency_key.len() < 16 || body.idempotency_key.len() > 128 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = catalog_snapshot.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if tab.public.kind != "agent" {
        return api_error(StatusCode::BAD_REQUEST, "agent_tab_required");
    }
    // A sign-in tab starts a local agent: it would sign this machine's CLI
    // in, not the host's.
    if let Err(error) = not_on_host(tab) {
        return error;
    }
    // A chat runs on the CLI's shared login, and the scope starts nothing but
    // chats: there is no sign-in tab to open beside one.
    if project.public.kind == ScopeKind::Assistant {
        return api_error(StatusCode::BAD_REQUEST, "unsupported_sign_in");
    }
    if let Err(error) = creatable(project, &CreateTabKind::Agent, false) {
        return error;
    }
    let request = CreateTabRequest {
        project_id: project.raw_id.clone(),
        kind: CreateTabKind::Agent,
        agent_id: None,
        mode: None,
        worktree: None,
        cloud: None,
        task: None,
        sign_in: Some(if body.alternate { "alternate" } else { "default" }.to_string()),
        like_tab: Some(tab.tmux_name.clone()),
        teleport: None,
        local: None,
        local_runtime: None,
        assistant: None,
        assistant_device: None,
        api_key: false,
        host: None,
        place: None,
        idempotency_key: body.idempotency_key,
    };
    let project_id = project.public.id.clone();
    create_through_desktop(&state, &phone, &project_id, request).await
}

/// `POST /api/v1/tabs/{id}/teleport` — pull the session a cloud tab started
/// into a new agent tab beside it, in a fresh linked worktree (Claude's
/// `--teleport <session>`): teleport checks out the session's branch, which in
/// the project folder would move every other tab there onto it. The phone
/// names the cloud tab by opaque id and the session by the id that tab
/// printed; the desktop builds the command line and the worktree.
pub(super) async fn teleport_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct TeleportBody {
        session: String,
        idempotency_key: String,
    }
    let Ok(body) = request_body::parse_json::<TeleportBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if body.idempotency_key.len() < 16
        || body.idempotency_key.len() > 128
        || !super::super::protocol::is_cloud_session_id(&body.session)
    {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = catalog_snapshot.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if tab.public.kind != "agent" || !tab.public.cloud {
        return api_error(StatusCode::BAD_REQUEST, "cloud_tab_required");
    }
    if let Err(error) = creatable(project, &CreateTabKind::Agent, false) {
        return error;
    }
    let request = CreateTabRequest {
        project_id: project.raw_id.clone(),
        kind: CreateTabKind::Agent,
        agent_id: None,
        mode: None,
        worktree: None,
        cloud: None,
        task: None,
        sign_in: None,
        like_tab: Some(tab.tmux_name.clone()),
        teleport: Some(body.session),
        local: None,
        local_runtime: None,
        assistant: None,
        assistant_device: None,
        api_key: false,
        host: None,
        place: None,
        idempotency_key: body.idempotency_key,
    };
    let project_id = project.public.id.clone();
    create_through_desktop(&state, &phone, &project_id, request).await
}

/// `PUT /api/v1/tabs/{id}/order` — move one tab next to another, the phone's
/// half of the desktop Agents view's drag reorder (#264). Both tabs are named
/// by opaque id and must live in the same scope: the order being permuted is
/// one scope's tab layout, and a tab cannot be dropped into a project it is not
/// in. The desktop owns that layout, so this is a bridge call like the rename
/// and the colour above it, and the answer is the scope's new order read back
/// out of the catalog — the phone rearranged its list on the drop, and this is
/// what it reconciles against.
pub(super) async fn order_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct OrderBody {
        anchor: String,
        place: TabPlace,
    }
    let Ok(request) = request_body::parse_json::<OrderBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if request.anchor == tab_id {
        return api_error(StatusCode::BAD_REQUEST, "invalid_anchor");
    }
    let (project_id, tmux_session) = match tab_target(&state, &phone, &tab_id, false) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let (anchor_project, anchor_tmux) = match tab_target(&state, &phone, &request.anchor, false) {
        Ok(target) => target,
        Err(error) => return error,
    };
    // Two scopes have two layouts and no shared order to express a move in.
    if anchor_project != project_id {
        return api_error(StatusCode::BAD_REQUEST, "tab_scope_mismatch");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let after = matches!(request.place, TabPlace::After);
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::ReorderTab {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tmux_session.clone(),
            anchor_tmux_session: anchor_tmux.clone(),
            place: request.place,
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project_id, Some(&tmux_session)) {
            return error;
        }
        // No window: the move lands in the session file's order, which is
        // the order the catalog publishes and the phone reconciles against.
        let edited = crate::services::workspace::reorder_tab_in(&scope_session_file(&state, &project_id), &project_id, &tmux_session, &anchor_tmux, after);
        return match edited {
            Ok(_) => {
                catalog_stale(&state);
                poke_window(&state, Some(&project_id), &["workspace"]);
                let tabs: Vec<String> = catalog_fresh(&state, &phone)
                    .ok()
                    .and_then(|next| {
                        next.tab(&tab_id)
                            .map(|(project, _)| project.tabs.iter().map(|t| t.public.id.clone()).collect())
                    })
                    .unwrap_or_default();
                (StatusCode::OK, Json(json!({ "tabs": tabs, "desktop_available": state.web.on_server() })))
            }
            Err(code) => headless_tab_error(&code),
        };
    }
    match response {
        Ok(DesktopResponse::Reordered) => {
            // The desktop persists before it answers, so a fresh read is the new
            // order; a catalog that somehow has not caught up answers with what
            // it has rather than failing a write that did happen, exactly as the
            // colour route does.
            let tabs: Vec<String> = catalog_fresh(&state, &phone)
                .ok()
                .and_then(|next| {
                    next.tab(&tab_id)
                        .map(|(project, _)| project.tabs.iter().map(|t| t.public.id.clone()).collect())
                })
                .unwrap_or_default();
            (StatusCode::OK, Json(json!({ "tabs": tabs })))
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" => StatusCode::NOT_FOUND,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `DELETE /api/v1/tabs/{id}` — close one tab from the phone, agent or shell.
/// The desktop owns the tab layout, so this is a bridge call, and it closes the
/// way the desktop's own × does: the tab leaves the Tabtivity window while the
/// tmux session behind it keeps running, reattachable from the desktop's
/// Sessions view. Only the opaque tab id crosses; the raw project id and the
/// tmux name stay on the desktop/sidecar link.
pub(super) async fn close_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let (project_id, tmux_session) = match tab_target(&state, &phone, &tab_id, false) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::CloseTab {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tmux_session.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project_id, Some(&tmux_session)) {
            return error;
        }
        // No window: the tab leaves the set in the session file (an agent tab
        // is remembered for a reopen), then its session ends the way the
        // desktop's × ends a local session the tab minted — the subtree
        // reaped, the launcher dropped (`Runner::kill`). An attach tab's
        // session is not the tab's to end: it stays running.
        return match crate::services::workspace::close_tab_in(&scope_session_file(&state, &project_id), &project_id, &tmux_session, now_ms()) {
            Ok(closed) => {
                catalog_stale(&state);
                poke_window(&state, Some(&project_id), &["workspace"]);
                if crate::services::workspace::owns_tmux_session(&closed) {
                    // Its MCP tokens go with it (`docs/headless_mcp_plan.md`).
                    crate::services::root_mcp::revoke_tab(&format!("{}{tmux_session}", headless::LAUNCH_ID_PREFIX));
                    // Its markup asks and ticks die with the session.
                    crate::services::markup_mcp::sweep();
                    let runner = state.runner.clone();
                    let ended = tokio::task::spawn_blocking(move || runner.kill(&tmux_session)).await;
                    if let Ok(Err(why)) = ended {
                        eprintln!("mobile: a close with no window left the session running: {why}");
                    }
                }
                (StatusCode::OK, Json(json!({ "closed": true, "desktop_available": state.web.on_server() })))
            }
            Err(code) => headless_tab_error(&code),
        };
    }
    match response {
        // The desktop rewrites the session file before it answers, so the only
        // thing that could still be carrying the closed tab is this cache —
        // dropped here rather than read back, because nothing in this reply
        // depends on the new catalog and the next poll is a second away.
        Ok(DesktopResponse::Closed) => {
            catalog_stale(&state);
            (StatusCode::OK, Json(json!({ "closed": true })))
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" => StatusCode::NOT_FOUND,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

pub(super) fn schedule_desktop_error(
    response: Result<DesktopResponse, String>,
) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Schedules {
            schedules,
            time_zone,
            next_runs,
        }) => (
            StatusCode::OK,
            Json(json!({
                "schedules": schedules
                    .into_iter()
                    .map(MobileSchedule::from)
                    .collect::<Vec<_>>(),
                "time_zone": time_zone,
                "next_runs": next_runs,
            })),
        ),
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "tab_not_found" {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// Resolve an opaque tab id to the (raw project id, tmux name) pair the
/// desktop bridge addresses a tab by. `agent_only` is what the schedule,
/// prompt-send and rename routes need — those surfaces exist for agent tabs
/// alone — while the close route serves every tab the phone lists, shell
/// included. Neither value is ever serialized back to the phone.
/// `POST /api/v1/tabs/{tab_id}/archive` — put one tab into its project's
/// archive, as the desktop's tab menu Archive does: kept there, and ended.
/// Needs the window (it writes the archive from the tab it holds); with none,
/// `503 desktop_unavailable`.
pub(super) async fn archive_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let (project_id, tmux_session) = match tab_target(&state, &phone, &tab_id, false) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::ArchiveTab { request_id: new_request_id(), project_id, tmux_session },
    )
    .await;
    if desktop_down(&response) {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
    }
    match response {
        Ok(DesktopResponse::Closed) => {
            catalog_stale(&state);
            (StatusCode::OK, Json(json!({ "archived": true })))
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" => StatusCode::NOT_FOUND,
                "not_archivable" => StatusCode::CONFLICT,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}
