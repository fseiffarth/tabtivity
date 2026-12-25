//! The phone's routes that change what a tab runs or where: undo a clear,
//! earlier chats and resuming one, moving to a worktree or to another machine,
//! and the model rows and model switch.

use super::*;

/// `POST /api/v1/tabs/{id}/undo-clear` — the phone's Undo after a Clear: the
/// desktop types the resume of the conversation the tab's last `/clear` ended
/// (`DesktopRequest::UndoClear`). The session id never reaches the phone; a
/// session that has moved on answers `409 nothing_to_undo`.
pub(super) async fn undo_clear(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::UndoClear {
            request_id,
            project_id: project_id.clone(),
            tmux_session,
        },
    )
    .await;
    if desktop_down(&response) {
        // No window: the owner takes the clear back (headless owner plan,
        // H3) — Claude's resume typed into the session, the others
        // relaunched onto the cleared conversation.
        return undo_clear_headless(&state, &phone, &tab_id).await;
    }
    match response {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "undone": true }))),
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" | "tab_not_ready" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" => StatusCode::NOT_FOUND,
                "nothing_to_undo" | "remote_tab" => StatusCode::CONFLICT,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `undo_clear` with no window: the plan `agent_session::undo_clear_plan`
/// makes for the tab (read off the process's own state dir — the same one
/// in production) applied through the host's runner and spawn seam.
async fn undo_clear_headless(state: &HostState, phone: &Phone, tab_id: &str) -> (StatusCode, Json<serde_json::Value>) {
    let Ok(snapshot) = catalog(state, phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = snapshot.tab(tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if project.public.kind == ScopeKind::Root {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
    }
    // The owner's undo types into, or relaunches, a local session.
    if let Err(error) = not_on_host(tab) {
        return error;
    }
    let Some(uid) = tab.session_id.clone().filter(|id| !id.is_empty()) else {
        return api_error(StatusCode::CONFLICT, "nothing_to_undo");
    };
    let (agent, raw_id, kept) = (tab.cmd.clone(), project.raw_id.clone(), uid.clone());
    let plan = tokio::task::spawn_blocking(move || crate::services::agent_session::undo_clear_plan(&agent, Some(&raw_id), &uid))
        .await
        .ok()
        .flatten();
    // Making the plan may take a second. The plan may already have pointed the
    // tab's session record at the other conversation: a refusal here leaves the
    // session running, so the record goes back to what it named.
    if let Err(error) = still_reached(state, phone, &project.raw_id, Some(&tab.tmux_name)) {
        crate::services::agent_session::repointed::put_back(&kept);
        return error;
    }
    match headless::apply_undo_plan(&state.config.state_dir, project, tab, plan, state.runner.clone(), &state.spawner.launch).await {
        Ok(headless::UndoOutcome::Undone) => (StatusCode::OK, Json(json!({ "undone": true, "desktop_available": state.web.on_server() }))),
        Ok(headless::UndoOutcome::NothingToUndo) => api_error(StatusCode::CONFLICT, "nothing_to_undo"),
        Ok(headless::UndoOutcome::TabNotReady) => api_error(StatusCode::SERVICE_UNAVAILABLE, "tab_not_ready"),
        Err(why) => {
            eprintln!("mobile: an undo with no window failed: {why}");
            api_error(StatusCode::SERVICE_UNAVAILABLE, "tab_not_ready")
        }
    }
}

/// `?offset=` — where the page of earlier chats starts (the `next` of the
/// page before). Anything else is refused.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct ChatsQuery {
    offset: Option<usize>,
}

/// The most chats one page carries to the phone (`agent_chats::MAX_PAGE`).
const MAX_PHONE_CHATS: usize = 60;

/// The longest row text (a chat's first or last prompt) that crosses; the
/// desktop already cuts them to a menu row.
const MAX_CHAT_ROW_CHARS: usize = 400;

/// The longest `/resume <words>` the window is asked to resolve.
const MAX_RESUME_QUERY_CHARS: usize = 200;

/// An opaque chat id as `mobile_opaque_id` mints one (`discovery::key_id`:
/// 20 bytes, base64url, unpadded). A row whose id is anything else — a raw
/// session id a window bug let through — never reaches the phone, and a
/// phone's id of any other shape is not forwarded.
fn is_chat_token(id: &str) -> bool {
    id.len() == 27 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// One row text as it crosses: control characters gone, cut to the cap.
fn chat_row_text(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(MAX_CHAT_ROW_CHARS).collect()
}

/// A page of chats as the phone gets it: opaque-shaped ids only, rows cut.
fn phone_chats(chats: Vec<super::super::protocol::MobileChat>) -> Vec<super::super::protocol::MobileChat> {
    chats
        .into_iter()
        .filter(|chat| is_chat_token(&chat.id))
        .take(MAX_PHONE_CHATS)
        .map(|chat| super::super::protocol::MobileChat {
            title: chat_row_text(&chat.title),
            last: chat.last.as_deref().map(chat_row_text).filter(|last| !last.is_empty()),
            started: chat.started.filter(|at| at.len() <= 40 && !at.chars().any(char::is_control)),
            ..chat
        })
        .collect()
}

/// The phone's answer to a resume request the desktop refused, or that no
/// window was there to answer: listing and resuming are the window's (the
/// pane's folder, the CLI's relaunch), so with none open there is nothing to
/// do.
fn chats_desktop_error(response: Result<DesktopResponse, String>) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" | "tab_not_ready" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" | "chat_not_found" => StatusCode::NOT_FOUND,
                "tab_busy" | "chat_ambiguous" | "chat_current" | "chats_unsupported" | "remote_tab" => StatusCode::CONFLICT,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `GET /api/v1/tabs/{id}/chats?offset=` — the phone's resume sheet: a page
/// of the earlier conversations the tab's CLI keeps for its folder, newest
/// first (`DesktopRequest::TabChats`, the Reader's Resume menu's list), each
/// under an opaque id with its first and last prompt and when. No path or
/// session id crosses. With no window: `503 desktop_unavailable`.
pub(super) async fn tab_chats(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<ChatsQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::TabChats {
            request_id: new_request_id(),
            project_id,
            tmux_session,
            offset: query.offset,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::TabChats { supported, chats, next }) => (
            StatusCode::OK,
            Json(json!({ "supported": supported, "chats": phone_chats(chats), "next": next })),
        ),
        other => chats_desktop_error(other),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResumeChatBody {
    #[serde(default)]
    chat: Option<String>,
    #[serde(default)]
    query: Option<String>,
}

/// `POST /api/v1/tabs/{id}/resume-chat` with `{ "chat": "<id>" }` (an id
/// `chats` listed) or `{ "query": "<words>" }` (a `/resume <words>` typed on
/// the phone) — take the tab onto that earlier chat as the Reader's Resume
/// does (`DesktopRequest::ResumeChat`): Claude gets the resume typed, the
/// others are relaunched onto it. Answers `{ "resumed": true }`; `409
/// tab_busy` while the agent works or asks, `409 chat_ambiguous` when the
/// words name several chats, `404 chat_not_found` when none.
pub(super) async fn resume_tab_chat(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // A resume types into, or relaunches, the agent's CLI.
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let Ok(ResumeChatBody { chat, query }) = request_body::parse_json::<ResumeChatBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let query = query.map(|words| words.trim().to_string());
    let shaped = match (&chat, &query) {
        (Some(chat), None) => is_chat_token(chat),
        (None, Some(words)) => {
            !words.is_empty() && words.chars().count() <= MAX_RESUME_QUERY_CHARS && !words.chars().any(char::is_control)
        }
        _ => false,
    };
    if !shaped {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::ResumeChat {
            request_id: new_request_id(),
            project_id,
            tmux_session,
            chat,
            query,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "resumed": true }))),
        other => chats_desktop_error(other),
    }
}

/// The phone's answer to a worktree request the desktop refused, or that no
/// window was there to answer: the move is the window's (it stops and
/// respawns the tab's pane), so with none open there is nothing to do.
fn worktree_desktop_error(response: Result<DesktopResponse, String>) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" | "tab_not_ready" => StatusCode::SERVICE_UNAVAILABLE,
                "tab_not_found" | "worktree_not_found" | "model_not_found" => StatusCode::NOT_FOUND,
                "not_movable" | "tab_busy" | "move_failed" | "not_assistant_chat" | "switch_failed" | "host_offline" => StatusCode::CONFLICT,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// `GET /api/v1/tabs/{id}/worktrees` — the folders the facts row's ⎇ branch
/// chip can move this agent tab to (`DesktopRequest::TabWorktrees`): the
/// project folder and its linked worktrees by opaque id, which one the tab is
/// in, and whether its CLI takes the conversation along. No path crosses.
pub(super) async fn tab_worktrees(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::TabWorktrees {
            request_id: new_request_id(),
            project_id,
            tmux_session,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::TabWorktrees { worktrees, current, carries }) => (
            StatusCode::OK,
            Json(json!({ "worktrees": worktrees, "current": current, "carries": carries })),
        ),
        other => worktree_desktop_error(other),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MoveWorktreeBody {
    worktree: String,
}

/// `POST /api/v1/tabs/{id}/worktree` with `{ "worktree": "<id>" }` — move
/// the agent tab to that worktree (`DesktopRequest::MoveWorktree`): the
/// desktop stops its CLI, takes the conversation along where the CLI allows
/// and respawns the tab there. Answers `{ "moved": "carried" | "fresh" }`; a
/// failed move (`409 move_failed`) left the tab in its old folder.
pub(super) async fn move_tab_worktree(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // The move respawns the agent's CLI.
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let Ok(MoveWorktreeBody { worktree }) = request_body::parse_json::<MoveWorktreeBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if worktree.is_empty() || worktree.len() > 128 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::MoveWorktree {
            request_id: new_request_id(),
            project_id,
            tmux_session,
            worktree,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::WorktreeMoved { moved }) => (StatusCode::OK, Json(json!({ "moved": moved }))),
        other => worktree_desktop_error(other),
    }
}

/// The phone's opaque id for running `raw_id`'s tab at the window's location
/// word `location`: [`machine_id`] for a host, and the same derivation over
/// `"local"` for this machine.
fn location_id(host_key: &[u8], raw_id: &str, location: &str) -> String {
    super::super::discovery::key_id(host_key, "host", &[raw_id, location])
}

/// A tab the locality chip may move, with its project: an agent tab the
/// catalog flagged `location_movable`, else `409 not_movable`.
fn locatable_tab(
    snapshot: &super::super::discovery::Catalog,
    tab_id: &str,
) -> Result<(super::super::discovery::ResolvedProject, ResolvedTab), (StatusCode, Json<serde_json::Value>)> {
    let Some((project, tab)) = snapshot.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    if tab.public.kind != "agent" {
        return Err(api_error(StatusCode::BAD_REQUEST, "agent_tab_required"));
    }
    if !tab.public.location_movable {
        return Err(api_error(StatusCode::CONFLICT, "not_movable"));
    }
    Ok((project.clone(), tab.clone()))
}

/// `GET /api/v1/tabs/{id}/locations` — where the facts row's locality chip
/// can move this agent tab of a remote project, as the desktop tab badge's
/// menu lists it: this machine (the mirror; none in a remote-only project)
/// and each host that holds the code, by opaque id, with whether the
/// desktop holds that host's connection now; the one it runs at, and whether
/// its CLI takes the conversation along (`agent_host_move`: Claude with a
/// session). Answered here: the sidecar alone knows the masters.
pub(super) async fn tab_locations(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let (project, tab) = match locatable_tab(&snapshot, &tab_id) {
        Ok(found) => found,
        Err(error) => return error,
    };
    let key = host_key(&state);
    let mut locations = Vec::new();
    if !project.pinned {
        locations.push(json!({ "id": location_id(&key, &project.raw_id, "local"), "label": "", "here": true, "primary": false, "connected": true }));
    }
    for mut machine in phone_machines(&state, &project).await {
        machine["here"] = false.into();
        locations.push(machine);
    }
    let carries = tab.cmd == "claude" && tab.session_id.as_deref().is_some_and(|id| !id.is_empty());
    (
        StatusCode::OK,
        Json(json!({
            "locations": locations,
            "current": location_id(&key, &project.raw_id, &tab.location),
            "carries": carries,
        })),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MoveLocationBody {
    location: String,
}

/// `POST /api/v1/tabs/{id}/location` with `{ "location": "<id>" }` — move
/// the agent tab to a place `locations` listed (`DesktopRequest::MoveLocation`):
/// the desktop stops its CLI, carries the conversation over where the CLI
/// allows and respawns the tab there. A host is only asked for while the
/// desktop holds its master — the window rides it and never dials for a phone.
/// Answers `{ "moved": "carried" | "fresh" }`; `409 move_failed` left the tab
/// where it was.
pub(super) async fn move_tab_location(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // The move respawns the agent's CLI.
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let Ok(MoveLocationBody { location: asked }) = request_body::parse_json::<MoveLocationBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let Ok(snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let (project, tab) = match locatable_tab(&snapshot, &tab_id) {
        Ok(found) => found,
        Err(error) => return error,
    };
    let key = host_key(&state);
    let location = if !project.pinned && asked == location_id(&key, &project.raw_id, "local") {
        "local".to_string()
    } else {
        let Some(machine) = project
            .machines
            .iter()
            .find(|machine| machine.runnable && machine_id(&key, &project.raw_id, machine) == asked)
        else {
            return api_error(StatusCode::NOT_FOUND, "location_not_found");
        };
        if !master_up(&state, &machine.spec).await {
            return api_error(StatusCode::CONFLICT, "host_offline");
        }
        machine.location.clone()
    };
    if location == tab.location {
        return (StatusCode::OK, Json(json!({ "moved": "carried" })));
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::MoveLocation {
            request_id: new_request_id(),
            project_id: project.raw_id.clone(),
            tmux_session: tab.tmux_name.clone(),
            location,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::WorktreeMoved { moved }) => (StatusCode::OK, Json(json!({ "moved": moved }))),
        other => worktree_desktop_error(other),
    }
}

/// `GET /api/v1/tabs/{id}/assistant-models` — the models a Tabby chat can be
/// switched to (`DesktopRequest::AssistantModels`) and the one it runs, for the
/// facts row's model chip. Names only; `409 not_assistant_chat` for a tab of
/// any other scope, where the CLI's own `/model` does it.
pub(super) async fn assistant_models(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::AssistantModels {
            request_id: new_request_id(),
            project_id,
            tmux_session,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::AssistantModels { models, rows, current }) => {
            (StatusCode::OK, Json(json!({ "models": models, "rows": rows, "current": current })))
        }
        other => worktree_desktop_error(other),
    }
}

/// The CLI build a phone's model sheet on `tab_id` lists the remembered rows
/// of (`services::model_rows`): its registry id, executable and the desktop's
/// own id of the tab's scope (rows are kept and listed per scope, gap 95; the
/// id never crosses the browser API). Only for an
/// agent tab whose CLI runs on this machine — not a remote, container or VM
/// project's, not a host tab's, not a local-model tab's (its model is fixed).
fn model_rows_cli(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
) -> Result<(&'static str, crate::services::agent_versions::VersionSource, String), (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some((project, tab)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    if tab.public.kind != "agent" {
        return Err(api_error(StatusCode::BAD_REQUEST, "agent_tab_required"));
    }
    if project.host != super::super::discovery::ProjectHost::Local || tab.place.on_host() || tab.local_model {
        return Err(api_error(StatusCode::CONFLICT, "not_this_machine"));
    }
    let (cli, source) = crate::services::agent_registry::installed_source(&tab.cmd)
        .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "unknown_agent"))?;
    Ok((cli, source, project.raw_id.clone()))
}

/// `GET /api/v1/tabs/{id}/model-rows` — `{ title?, rows }`, the rows the tab's
/// CLI build's own model picker drew last time, for the phone's model sheet to
/// list while the session draws its picker (`rows` empty when none).
pub(super) async fn model_rows(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (cli, source, scope) = match model_rows_cli(&state, &phone, &tab_id) {
        Ok(cli) => cli,
        Err(error) => return error,
    };
    let store = crate::services::model_rows::store_path_in(&state.config.state_dir);
    let rows = crate::services::model_rows::rows_in(&store, cli, &scope, Some(&source)).unwrap_or_default();
    (StatusCode::OK, Json(json!(rows)))
}

/// `POST /api/v1/tabs/{id}/model-rows` with `{ title?, rows }` — keep the rows
/// the phone just read off the tab's live model picker for its CLI build.
pub(super) async fn remember_model_rows(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(rows) = request_body::parse_json::<crate::services::model_rows::Rows>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let (cli, source, scope) = match model_rows_cli(&state, &phone, &tab_id) {
        Ok(cli) => cli,
        Err(error) => return error,
    };
    let store = crate::services::model_rows::store_path_in(&state.config.state_dir);
    match crate::services::model_rows::remember_rows_in(&store, cli, &scope, Some(&source), rows) {
        Ok(()) => (StatusCode::OK, Json(json!({ "kept": true }))),
        Err(why) => {
            eprintln!("mobile: keeping a model list failed: {why}");
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "write_failed")
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SwitchModelBody {
    model: String,
}

/// `POST /api/v1/tabs/{id}/assistant-model` with `{ "model": "<name>" }` —
/// switch a Tabby chat to that model (`DesktopRequest::SwitchAssistantModel`):
/// the desktop restarts the chat's CLI on it and resumes the conversation.
/// Answers `{ "switched": true }`; `409 tab_busy` while the chat is at work,
/// `404 model_not_found` for a name the desktop did not list.
pub(super) async fn switch_assistant_model(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // The switch respawns the chat's CLI.
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let Ok(SwitchModelBody { model }) = request_body::parse_json::<SwitchModelBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if model.is_empty() || model.len() > 128 || !crate::services::local_drivers::model_name_ok(&model) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let (project_id, tmux_session) = match agent_tab_target(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::SwitchAssistantModel {
            request_id: new_request_id(),
            project_id,
            tmux_session,
            model,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "switched": true }))),
        other => worktree_desktop_error(other),
    }
}
