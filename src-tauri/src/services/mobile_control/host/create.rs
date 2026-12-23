//! The phone's routes that start a tab: create, reopen a closed one, restore an
//! archived one, through the window, the headless owner or on a remote host.
//! `creatable` is the one check of which kind a scope may start.

use super::*;

/// Most closed agent tabs one project lists for a reopen — the desktop keeps
/// ten; the phone's row shows a handful.
pub(super) const MAX_CLOSED_TABS: usize = 10;

/// A closed tab's opaque id as the desktop mints it (a UUID): short and plain,
/// so it can be echoed back in a reopen without widening what a phone sends.
pub(super) fn closed_tab_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The desktop's closed-tab rows, bounded again on the way out like the prompt
/// rows below: at most `MAX_CLOSED_TABS`, ids of the minted shape only, labels
/// and agent names cut to what a tab label may be.
pub(super) fn closed_tab_rows(rows: Vec<super::super::protocol::ClosedAgentTab>) -> Vec<serde_json::Value> {
    rows.into_iter()
        .filter(|row| closed_tab_id_ok(&row.id))
        .take(MAX_CLOSED_TABS)
        .map(|row| {
            let clean = |text: &str| -> String {
                text.chars().filter(|c| !c.is_control()).take(MAX_TAB_LABEL).collect()
            };
            json!({
                "id": row.id,
                "label": clean(&row.label),
                "agent": clean(&row.agent),
                "closed_at": row.closed_at,
            })
        })
        .collect()
}

/// How many archived tabs the project detail lists: the newest. The archive
/// itself keeps more (`services::tab_archive`); the desktop lists them all.
const MAX_ARCHIVED_ROWS: usize = 100;

/// What an archived tab comes back as, in the phone's terms (`create_tab`'s
/// kinds): an agent — a local-model tab included — or a shell. `None` for
/// any other kind (a viewer, a files tab), which the phone neither lists nor
/// restores. A kind-less entry reads as a shell.
fn archived_tab_kind(tab: &crate::schema::project::TabEntry) -> Option<CreateTabKind> {
    match tab.extra.get("kind").and_then(serde_json::Value::as_str).unwrap_or("shell") {
        "agent" | "local_agent" => Some(CreateTabKind::Agent),
        "shell" => Some(CreateTabKind::Shell),
        _ => None,
    }
}

/// The project's archived tabs (`services::tab_archive`) for the phone's
/// Archived fold, read off the state dir so they show with no window too:
/// the opaque id, the label, the tab kind, the agent's name for an agent tab
/// and when it was archived. Only what the phone may start is listed: agent
/// tabs, and shell tabs while this phone may have them (`phone_shells`) — never
/// a viewer, whose label is a file name. The agent is named as the live list
/// names it (`discovery::agent_label_for`: the registry's name for its CLI,
/// else the tab's label). No folder, command line or session id crosses. The
/// assistant's scope has no archive.
pub(super) fn archived_tab_rows(state_dir: &std::path::Path, raw_id: &str, assistant: bool, shells: bool) -> Vec<serde_json::Value> {
    use crate::services::tab_archive;
    if assistant {
        return Vec::new();
    }
    let clean = |text: &str| -> String { text.chars().filter(|c| !c.is_control()).take(MAX_TAB_LABEL).collect() };
    tab_archive::list_at(&tab_archive::archive_path_in(state_dir, raw_id))
        .into_iter()
        .filter(|entry| tab_archive::archive_id_ok(&entry.id))
        .filter_map(|entry| {
            let (kind, agent) = match archived_tab_kind(&entry.tab)? {
                CreateTabKind::Agent => (
                    "agent",
                    clean(&super::super::discovery::agent_label_for(&entry.tab.cmd, &entry.tab.label, entry.tab.extra.get("localLaunch"))),
                ),
                CreateTabKind::Shell if shells => ("shell", String::new()),
                CreateTabKind::Shell => return None,
            };
            Some(json!({
                "id": entry.id,
                "label": clean(&entry.tab.label),
                "kind": kind,
                "agent": agent,
                "archived_at": entry.archived_at,
            }))
        })
        .take(MAX_ARCHIVED_ROWS)
        .collect()
}

pub(super) async fn create_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    // Parsed only after the request is authenticated and same-origin: as a
    // `Json<T>` extractor this ran first, so an unauthenticated caller got a
    // 422 naming the fields of the desktop-bridge protocol.
    let Ok(mut request) = request_body::parse_json::<CreateTabRequest>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    // `like_tab` names a tmux session, which only the sidecar may: the tab
    // routes below set it from an opaque tab id (and `teleport` rides only
    // with it). `assistant_device` is the sidecar's too, from the
    // authenticated phone below.
    if request.project_id != project_id
        || request.idempotency_key.len() < 16
        || request.idempotency_key.len() > 128
        || request.like_tab.is_some()
        || request.assistant_device.is_some()
        || !request.launch_shape_ok()
    {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    // The catalog would never list the new shell, so the create would only
    // time out after leaving an unreachable tab on the desktop.
    if matches!(request.kind, CreateTabKind::Shell) && !phone_shells(&state, &phone) {
        return api_error(StatusCode::FORBIDDEN, "shells_off");
    }
    if matches!(request.kind, CreateTabKind::Agent) {
        if let Err(error) = ai_off_guard(&state) {
            return error;
        }
    }
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some(project) = catalog_snapshot.project(&project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    // A chat of the assistant scope names its launch and nothing else, and no
    // other scope takes one: the scope has no plain agent, no shell, no
    // worktree. (`launch_shape_ok` already kept the other fields out.)
    if (project.public.kind == ScopeKind::Assistant) != request.assistant.is_some() {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    // Tabby is one chat per device: the chat is this phone's, and the
    // catalog lists it to this phone alone (`Catalog::for_device`).
    if request.assistant.is_some() {
        request.assistant_device = Some(phone.device_id().to_string());
    }
    if let Err(error) = creatable(project, &request.kind, request.host.is_some()) {
        return error;
    }
    // An agent on one of the project's hosts: the opaque machine id becomes
    // the window's location word, and only while the desktop holds that
    // host's master — the window rides it, and never dials or prompts for a
    // phone.
    let on_host = request.host.is_some();
    if let Some(asked) = request.host.take() {
        let key = host_key(&state);
        let Some(machine) = project
            .machines
            .iter()
            .find(|machine| machine.runnable && machine_id(&key, &project.raw_id, machine) == asked)
        else {
            return api_error(StatusCode::BAD_REQUEST, "host_not_found");
        };
        if !master_up(&state, &machine.spec).await {
            return api_error(StatusCode::CONFLICT, "host_offline");
        }
        request.host = Some(machine.location.clone());
    }
    // A box tab in one of the box's members: the opaque place id is looked up
    // among this scope's startable members (the catalog is already this
    // phone's), so another box's id, a container, a member with no folder here
    // and an unknown id are all the same `place_not_found`, and none falls back
    // to the box folder. The window and the owner are then told the member's
    // raw project id, which they resolve against their own live state.
    let mut place_root: Option<PathBuf> = None;
    if let Some(asked) = request.place.take() {
        if project.public.kind != ScopeKind::Box {
            return api_error(StatusCode::BAD_REQUEST, "invalid_request");
        }
        let Some(member) = project.members.iter().find(|member| member.startable && member.id == asked) else {
            return api_error(StatusCode::NOT_FOUND, "place_not_found");
        };
        request.place = Some(member.raw_id.clone());
        place_root = Some(member.root.clone());
    }
    request.project_id = project.raw_id.clone();
    let request_id = new_request_id();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state, &desktop_socket, &DesktopRequest::Create { request_id, request: request.clone() }).await;
    if desktop_down(&response) {
        // The owner starts tabs on this machine only: a host tab is the
        // window's to spawn over its own connection.
        if on_host {
            return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
        }
        // No window: the owner mints and starts the tab (headless owner
        // plan, H1b); the window attaches to it when it next opens.
        return create_headless(&state, &phone, &project_id, &request).await;
    }
    if on_host {
        return answer_created_on_host(&state, &phone, &project_id, response).await;
    }
    answer_created_at(&state, &phone, &project_id, response, place_root.as_deref()).await
}

/// The phone's opaque id for one of `raw_id`'s machines
/// (`ResolvedProject::machines`), as `launch-options` lists it and a create
/// names it back.
pub(super) fn machine_id(host_key: &[u8], raw_id: &str, machine: &super::super::discovery::HostMachine) -> String {
    super::super::discovery::key_id(host_key, "host", &[raw_id, &machine.location])
}

/// Whether the desktop holds a live SSH master for `spec`'s host: the socket
/// the refresher last found, else `ssh -G`'s answer (kept by `host_files`),
/// then `ssh -O check` on it — the strict reading, so anything short of the
/// master answering is no.
pub(super) async fn master_up(state: &HostState, spec: &crate::schema::project::RemoteSpec) -> bool {
    let known = state.catalog.lock_ok().host_control_path(spec);
    let Some(path) = state.host_files.control_path(spec, known).await else {
        return false;
    };
    tokio::task::spawn_blocking(move || crate::services::ssh_exec::master_alive(&path, host_live::PROBE_TIMEOUT))
        .await
        .unwrap_or(false)
}

/// The machines a phone-made agent of `project` may start on, for the ＋
/// sheet: each runnable one under its opaque id, with whether the desktop
/// is connected to it now. Empty for a project with none (a local one, a
/// remote one that does not persist its host sessions).
pub(super) async fn phone_machines(state: &HostState, project: &super::super::discovery::ResolvedProject) -> Vec<serde_json::Value> {
    let key = host_key(state);
    let runnable: Vec<_> = project.machines.iter().filter(|machine| machine.runnable).collect();
    let connected = futures_util::future::join_all(runnable.iter().map(|machine| master_up(state, &machine.spec))).await;
    runnable
        .into_iter()
        .zip(connected)
        .map(|(machine, connected)| {
            json!({
                "id": machine_id(&key, &project.raw_id, machine),
                "label": machine.label,
                "primary": machine.primary,
                "connected": connected,
            })
        })
        .collect()
}

/// The launches a phone's assistant handle may resolve to right now: what the
/// desktop's new-chat menu would offer (`assistant_options`), as opaque ids.
/// Empty when the options cannot be read (the flag is off, say), which no
/// handle resolves against.
async fn assistant_choices(state: &HostState) -> Vec<super::super::assistant::Choice> {
    match (state.spawner.assistant_options)().await {
        Ok(options) => super::super::assistant::choices(&host_key(state), &options),
        Err(_) => Vec::new(),
    }
}

/// A create answered by the owner with no window: `headless::create_tab`
/// through the host's spawn seam, then the new row once the catalog lists
/// it (not `available` — no window is attached, and in a test no tmux
/// server runs — so the row is read straight from the session file).
async fn create_headless(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    request: &CreateTabRequest,
) -> (StatusCode, Json<serde_json::Value>) {
    let state_dir = &state.config.state_dir;
    let agents = headless::agents(state_dir, &host_key(state), &*state.spawner.installed);
    let assistant = if request.assistant.is_some() { assistant_choices(state).await } else { Vec::new() };
    // What the phone may start is asked after the waits (the window's, the
    // assistant's options), so a switch turned off during them counts.
    if matches!(request.kind, CreateTabKind::Shell) && !phone_shells(state, phone) {
        return api_error(StatusCode::FORBIDDEN, "shells_off");
    }
    if let Err(error) = still_reached(state, phone, &request.project_id, None) {
        return error;
    }
    let Ok(snapshot) = catalog(state, phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some(project) = snapshot.project(project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    let created = headless::create_tab(state_dir, &host_key(state), project, request, &agents, &assistant, &state.spawner.launch).await;
    match created {
        Ok(created) => {
            poke_window(state, Some(&project.raw_id), &["workspace"]);
            answer_headless_created(state, phone, project_id, &created).await
        }
        Err(refusal) => headless_create_error(refusal),
    }
}

/// The new row once the catalog lists a tab the owner just minted and
/// started (a create or a reopen with no window).
async fn answer_headless_created(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    created: &headless::HeadlessCreated,
) -> (StatusCode, Json<serde_json::Value>) {
    for _ in 0..8 {
        if let Ok(next) = catalog_fresh(state, phone) {
            if let Some(tab) = next
                .project(project_id)
                .and_then(|p| p.tabs.iter().find(|t| t.tmux_name == created.tmux_session))
            {
                return (
                    StatusCode::CREATED,
                    Json(json!({ "tab": tab.public, "desktop_available": state.web.on_server() })),
                );
            }
        }
        tokio::time::sleep(Duration::from_millis(125)).await;
    }
    api_error(StatusCode::GATEWAY_TIMEOUT, "launch_pending")
}

pub(super) fn headless_create_error(refusal: headless::CreateRefusal) -> (StatusCode, Json<serde_json::Value>) {
    // The AI switch refused the spawn (`launch_prep::prepare`): the phone's
    // own `ai_off`, not a launch failure.
    if let headless::CreateRefusal::LaunchFailed(why) = &refusal {
        if why.rsplit(": ").next() == Some(crate::services::ai_switch::AI_OFF) {
            return api_error(StatusCode::FORBIDDEN, crate::services::ai_switch::AI_OFF);
        }
    }
    if let headless::CreateRefusal::LaunchFailed(why) | headless::CreateRefusal::Persist(why) = &refusal {
        eprintln!("mobile: a create with no window failed ({}): {why}", refusal.code());
    }
    api_error(
        match refusal {
            headless::CreateRefusal::DesktopUnavailable => StatusCode::SERVICE_UNAVAILABLE,
            headless::CreateRefusal::LaunchFailed(_) | headless::CreateRefusal::Persist(_) => StatusCode::BAD_GATEWAY,
            headless::CreateRefusal::UnknownAgent | headless::CreateRefusal::Assistant(_) | headless::CreateRefusal::Cloud(_) => StatusCode::BAD_REQUEST,
            headless::CreateRefusal::NotAttachable => StatusCode::CONFLICT,
            headless::CreateRefusal::PlaceNotFound => StatusCode::NOT_FOUND,
        },
        refusal.code(),
    )
}

/// Ask the desktop for the tab `request` describes (a sign-in tab, which
/// needs the window) and answer with its row once the catalog lists it.
/// `project_id` is the scope's public id, which the new row is looked up
/// under; the request already carries the raw one.
pub(super) async fn create_through_desktop(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    request: CreateTabRequest,
) -> (StatusCode, Json<serde_json::Value>) {
    let request_id = new_request_id();
    created_through_desktop(state, phone, project_id, &DesktopRequest::Create { request_id, request }).await
}

/// Send a request the desktop answers with `Created` (a create, a reopen) and
/// answer with the new tab's row once the catalog lists it.
async fn created_through_desktop(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    request: &DesktopRequest,
) -> (StatusCode, Json<serde_json::Value>) {
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(state, &desktop_socket, request).await;
    answer_created(state, phone, project_id, response).await
}

/// Whether a new tab's saved cwd is the place it was asked for, by canonical
/// paths on both sides (`root` is the place's canonical root). A cwd that does
/// not resolve is not.
pub(super) fn cwd_is_place(cwd: &str, root: &std::path::Path) -> bool {
    std::path::Path::new(cwd).canonicalize().is_ok_and(|cwd| cwd == root)
}

/// The phone's answer to a desktop `Created` (or the desktop's refusal).
pub(super) async fn answer_created(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    response: Result<DesktopResponse, String>,
) -> (StatusCode, Json<serde_json::Value>) {
    answer_created_at(state, phone, project_id, response, None).await
}

/// [`answer_created`] for a create that named a box place: `place_root` is the
/// place's canonical root, which the new tab's own cwd must be.
async fn answer_created_at(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    response: Result<DesktopResponse, String>,
    place_root: Option<&std::path::Path>,
) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Created { tmux_session }) => {
            for _ in 0..40 {
                if let Ok(next) = catalog_fresh(state, phone) {
                    if let Some(tab) = next.project(project_id).and_then(|p| {
                        p.tabs
                            .iter()
                            .find(|t| t.tmux_name == tmux_session && (t.public.available || state.web.on_server()))
                    }) {
                        // A window that ignored `place` would have started the
                        // tab in the box folder: say so rather than present it
                        // as the place the phone asked for. The tab stays,
                        // listed under the member it really runs in. Canonical
                        // cwd against the place's canonical root — the path,
                        // not a member index (two members can share roots).
                        if place_root.is_some_and(|root| !cwd_is_place(&tab.cwd, root)) {
                            return api_error(StatusCode::BAD_GATEWAY, "wrong_place");
                        }
                        return (StatusCode::CREATED, Json(json!({ "tab": tab.public })));
                    }
                }
                tokio::time::sleep(Duration::from_millis(125)).await;
            }
            api_error(StatusCode::GATEWAY_TIMEOUT, "launch_pending")
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                "nothing_to_reopen" | "not_attachable" => StatusCode::CONFLICT,
                "place_not_found" => StatusCode::NOT_FOUND,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// [`answer_created`] for a tab the window started on a remote host. Its
/// row turns available only once `host_live` has seen the session in the
/// host's tmux, so this waits longer and asks the refresher for a round
/// every [`HOST_KICK_EVERY`] polls instead of waiting out its period. The
/// phone's `TAB_CREATE_TIMEOUT` stays above the desktop's answer plus this
/// (`MobileApiDeadlines.test.ts`).
async fn answer_created_on_host(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    response: Result<DesktopResponse, String>,
) -> (StatusCode, Json<serde_json::Value>) {
    let Ok(DesktopResponse::Created { tmux_session }) = response else {
        return answer_created(state, phone, project_id, response).await;
    };
    for round in 0..HOST_CREATED_POLLS {
        if round % HOST_KICK_EVERY == 0 {
            state.host_kick.notify_one();
        }
        if let Ok(next) = catalog_fresh(state, phone) {
            if let Some(tab) = next
                .project(project_id)
                .and_then(|p| p.tabs.iter().find(|t| t.tmux_name == tmux_session && t.public.available))
            {
                return (StatusCode::CREATED, Json(json!({ "tab": tab.public })));
            }
        }
        tokio::time::sleep(Duration::from_millis(HOST_CREATED_PAUSE_MS)).await;
    }
    api_error(StatusCode::GATEWAY_TIMEOUT, "launch_pending")
}

/// [`answer_created_on_host`]'s budget: 64 polls 125 ms apart (8 s), a
/// refresher round asked for every 12th (1.5 s).
const HOST_CREATED_POLLS: u32 = 64;

const HOST_CREATED_PAUSE_MS: u64 = 125;

const HOST_KICK_EVERY: u32 = 12;

/// What a phone may send with a reopen: nothing (the newest closed tab), or the
/// opaque id of one row of the project's `closed` list.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct ReopenTabRequest {
    #[serde(default)]
    closed_id: Option<String>,
}

/// `POST /api/v1/projects/{project_id}/tabs/reopen` — bring back an agent tab
/// closed in this project (on either surface), on the resume args a restart
/// would give it. The desktop holds the closed tabs; only the opaque id minted
/// at close crosses, never a session id. Answers like a create, with the
/// reopened tab's row; `409 nothing_to_reopen` once it is gone.
pub(super) async fn reopen_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // Only agent tabs are kept for Reopen: none starts while AI is off.
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let request = if body.is_empty() {
        ReopenTabRequest::default()
    } else {
        match request_body::parse_json::<ReopenTabRequest>(&body) {
            Ok(request) => request,
            Err(_) => return api_error(StatusCode::BAD_REQUEST, "invalid_request"),
        }
    };
    if request.closed_id.as_deref().is_some_and(|id| !closed_tab_id_ok(id)) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some(project) = catalog_snapshot.project(&project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    // A reopen starts an agent tab like a create does.
    if let Err(error) = creatable(project, &CreateTabKind::Agent, false) {
        return error;
    }
    let request_id = new_request_id();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::ReopenTab {
            request_id,
            project_id: project.raw_id.clone(),
            closed_id: request.closed_id.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project.raw_id, None) {
            return error;
        }
        // No window: the owner reopens what it closed (headless owner plan,
        // H3) and starts it detached, as its create does.
        let reopened = headless::reopen_tab(&state.config.state_dir, project, request.closed_id.as_deref(), &state.spawner.launch).await;
        return match reopened {
            Ok(Some(created)) => {
                poke_window(&state, Some(&project.raw_id), &["workspace"]);
                answer_headless_created(&state, &phone, &project_id, &created).await
            }
            Ok(None) => api_error(StatusCode::CONFLICT, "nothing_to_reopen"),
            Err(refusal) => headless_create_error(refusal),
        };
    }
    answer_created(&state, &phone, &project_id, response).await
}

/// `POST /api/v1/projects/{project_id}/tabs/archived/{archive_id}/restore` —
/// bring an archived tab back in the desktop window (`stores/tabArchive`),
/// built the way a restart builds it. Answers like a create, with the tab's
/// row, when it came back as a terminal the phone can attach to; `200
/// { restored, on_desktop }` when it opened on the desktop only; `409
/// nothing_to_restore` once the entry is gone. Needs the window: with none,
/// `503 desktop_unavailable`.
///
/// A restore starts a tab, so it follows the phone's create rules, checked on
/// the entry before the window is asked: a shell is refused while shells are
/// off the phone (`403 shells_off`, as `create_tab`), an agent while AI is
/// off, anything that is neither (`409 not_attachable`), and the scope's
/// create verdict holds (`creatable`). The window checks the entry's own
/// location again (`restoreMobileArchivedTab`).
pub(super) async fn restore_archived_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((project_id, archive_id)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !crate::services::tab_archive::archive_id_ok(&archive_id) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let Ok(catalog_snapshot) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some(project) = catalog_snapshot.project(&project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    if project.public.kind == ScopeKind::Assistant {
        return api_error(StatusCode::NOT_FOUND, "nothing_to_restore");
    }
    let archive = crate::services::tab_archive::archive_path_in(&state.config.state_dir, &project.raw_id);
    let Some(entry) = crate::services::tab_archive::list_at(&archive).into_iter().find(|entry| entry.id == archive_id) else {
        return api_error(StatusCode::CONFLICT, "nothing_to_restore");
    };
    let Some(kind) = archived_tab_kind(&entry.tab) else {
        return api_error(StatusCode::CONFLICT, "not_attachable");
    };
    match kind {
        CreateTabKind::Shell if !phone_shells(&state, &phone) => {
            return api_error(StatusCode::FORBIDDEN, "shells_off");
        }
        CreateTabKind::Agent => {
            if let Err(error) = ai_off_guard(&state) {
                return error;
            }
        }
        CreateTabKind::Shell => {}
    }
    if let Err(error) = creatable(project, &kind, false) {
        return error;
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::RestoreArchivedTab {
            request_id: new_request_id(),
            project_id: project.raw_id.clone(),
            archive_id,
        },
    )
    .await;
    if desktop_down(&response) {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
    }
    match response {
        Ok(DesktopResponse::Activated) => {
            catalog_stale(&state);
            (StatusCode::OK, Json(json!({ "restored": true, "on_desktop": true })))
        }
        Ok(DesktopResponse::Error { code, .. }) if code == "nothing_to_restore" => {
            api_error(StatusCode::CONFLICT, "nothing_to_restore")
        }
        other => answer_created(&state, &phone, &project_id, other).await,
    }
}

/// The create gate, made once for every route that starts a tab before it
/// branches to the window or to the owner: the scope's verdict
/// (`ResolvedProject::create`) against the kind of tab asked for. The tabs of a
/// remote host, a container or a VM have no local tmux session the phone can
/// attach to, so a new one there would run where nobody can reach it
/// (`docs/mobile_every_project_type_plan.md`, phase 1). A project that lives
/// only on its host (`ResolvedProject::pinned`) takes nothing that starts on
/// this machine — only a create that names one of its machines (`on_host`).
pub(super) fn creatable(
    project: &super::super::discovery::ResolvedProject,
    kind: &CreateTabKind,
    on_host: bool,
) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    use super::super::discovery::CreateVerdict;
    let allowed = (on_host || !project.pinned)
        && match project.create {
            CreateVerdict::All => true,
            CreateVerdict::Agents => matches!(kind, CreateTabKind::Agent),
            CreateVerdict::None => false,
        };
    if allowed {
        Ok(())
    } else {
        Err(api_error(StatusCode::CONFLICT, "not_attachable"))
    }
}
