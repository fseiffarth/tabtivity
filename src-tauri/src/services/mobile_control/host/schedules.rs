//! The phone's routes on a tab's schedules and on a project's collected
//! prompts.

use super::*;

/// The chat assistant's scope takes no schedules and no collected prompts
/// (`docs/done/assistant_plan.md`: a chat is typed into, never scheduled, and its
/// words stay in the CLI's transcript): `project_id` is the raw scope id of a
/// tab or scope the catalog resolved, which is `assistant` for no other scope.
fn no_schedules_here(project_id: &str) -> Result<(), (StatusCode, Json<serde_json::Value>)> {
    if super::super::discovery::is_assistant_scope_id(project_id) {
        return Err(api_error(StatusCode::NOT_FOUND, "not_a_project"));
    }
    Ok(())
}

pub(super) async fn schedules(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (project_id, tab) = match agent_tab(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    if let Err(error) = no_schedules_here(&project_id) {
        return error;
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::Schedules {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tab.tmux_name.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project_id, Some(&tab.tmux_name)) {
            return error;
        }
        // No window: the rows come off `agent_tasks.json`, read-only. A tab
        // the desktop never bound to a schedule target has no rows yet.
        let listed = match tab.schedule_target_id.as_deref() {
            Some(target) => headless::schedules(&state.config.state_dir, &project_id, target, chrono::Local::now()),
            None => Ok(headless::TabSchedules {
                schedules: Vec::new(),
                time_zone: headless::local_time_zone(),
                next_runs: Default::default(),
            }),
        };
        return match listed {
            Ok(listed) => (
                StatusCode::OK,
                Json(json!({
                    "schedules": listed.schedules.into_iter().map(MobileSchedule::from).collect::<Vec<_>>(),
                    "time_zone": listed.time_zone,
                    "next_runs": listed.next_runs,
                    "desktop_available": state.web.on_server(),
                })),
            ),
            Err(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        };
    }
    schedule_desktop_error(response)
}

async fn schedule_mutation(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
    action: ScheduleMutation,
) -> (StatusCode, Json<serde_json::Value>) {
    let (project_id, tab) = match agent_tab(state, phone, tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    if let Err(error) = no_schedules_here(&project_id) {
        return error;
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(state,
        &desktop_socket,
        &DesktopRequest::ScheduleMutate {
            request_id,
            project_id: project_id.clone(),
            tmux_session: tab.tmux_name.clone(),
            action: action.clone(),
            device_id: Some(phone.device_id().to_string()),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(state, phone, &project_id, Some(&tab.tmux_name)) {
            return error;
        }
        // No window: the rule lands in `agent_tasks.json` under its lock
        // (headless owner plan, H3); the sidecar's own scheduler fires it —
        // into local tmux only, so not for a host tab.
        if let Err(error) = not_on_host(&tab) {
            return error;
        }
        let Some(target) = tab.schedule_target_id.as_deref() else {
            return api_error(StatusCode::NOT_FOUND, "tab_not_found");
        };
        return match headless::schedule_mutate(&state.config.state_dir, &project_id, target, action, Some(phone.device_id()), chrono::Local::now()) {
            Ok(listed) => {
                poke_window(state, Some(&project_id), &["schedules"]);
                (
                    StatusCode::OK,
                    Json(json!({
                        "schedules": listed.schedules.into_iter().map(MobileSchedule::from).collect::<Vec<_>>(),
                        "time_zone": listed.time_zone,
                        "next_runs": listed.next_runs,
                        "desktop_available": state.web.on_server(),
                    })),
                )
            }
            Err(code) if code == "schedule_not_found" => api_error(StatusCode::NOT_FOUND, &code),
            Err(why) => {
                eprintln!("mobile: a schedule write with no window failed: {why}");
                api_error(StatusCode::BAD_REQUEST, "invalid_request")
            }
        };
    }
    schedule_desktop_error(response)
}

pub(super) async fn schedule_create(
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
    let Ok(schedule) = request_body::parse_json::<MobileScheduleInput>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let (status, body) =
        schedule_mutation(&state, &phone, &tab_id, ScheduleMutation::Create { schedule }).await;
    (
        if status == StatusCode::OK {
            StatusCode::CREATED
        } else {
            status
        },
        body,
    )
}

pub(super) async fn schedule_update(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, schedule_id)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(schedule) = request_body::parse_json::<MobileScheduleInput>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    schedule_mutation(
        &state,
        &phone,
        &tab_id,
        ScheduleMutation::Update {
            schedule_id,
            schedule,
        },
    )
    .await
}

pub(super) async fn schedule_delete(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, schedule_id)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    schedule_mutation(&state, &phone, &tab_id, ScheduleMutation::Delete { schedule_id }).await
}

// ── Project prompt collection ────────────────────────────────────────────────
// Prompts are project-scoped and tab-free, so the routes hang off the opaque
// project id; only `send` names a tab, and that tab must be an agent tab of
// the same project. The desktop owns ids, timestamps and "now".

pub(super) fn prompt_desktop_error(
    response: Result<DesktopResponse, String>,
) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Prompts { prompts }) => {
            let prompts = prompts
                .into_iter()
                .map(MobileCollectedPrompt::from)
                .collect::<Vec<_>>();
            (StatusCode::OK, Json(json!({ "prompts": prompts })))
        }
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            match code.as_str() {
                "tab_not_found" | "prompt_not_found" => StatusCode::NOT_FOUND,
                "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                _ => StatusCode::BAD_REQUEST,
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

fn prompt_project(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
) -> Result<String, (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some(project) = catalog.project(project_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "project_not_found"));
    };
    no_schedules_here(&project.raw_id)?;
    Ok(project.raw_id.clone())
}

pub(super) async fn prompts(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let project_id = match prompt_project(&state, &phone, &project_id) {
        Ok(raw) => raw,
        Err(error) => return error,
    };
    let request_id = new_request_id();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::Prompts {
            request_id,
            project_id: project_id.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(&state, &phone, &project_id, None) {
            return error;
        }
        // No window: the rows come off `agent_prompts.json`, read-only.
        return match headless::prompts(&state.config.state_dir, &project_id) {
            Ok(prompts) => (
                StatusCode::OK,
                Json(json!({
                    "prompts": prompts.into_iter().map(MobileCollectedPrompt::from).collect::<Vec<_>>(),
                    "desktop_available": state.web.on_server(),
                })),
            ),
            Err(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        };
    }
    prompt_desktop_error(response)
}

async fn prompt_mutation(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
    action: PromptMutation,
) -> (StatusCode, Json<serde_json::Value>) {
    let project_id = match prompt_project(state, phone, project_id) {
        Ok(raw) => raw,
        Err(error) => return error,
    };
    let request_id = new_request_id();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(state,
        &desktop_socket,
        &DesktopRequest::PromptMutate {
            request_id,
            project_id: project_id.clone(),
            action: action.clone(),
            device_id: Some(phone.device_id().to_string()),
        },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = still_reached(state, phone, &project_id, None) {
            return error;
        }
        // No window: the prompt lands in `agent_prompts.json` under its lock;
        // a send is queued as a one-time rule the sidecar's scheduler fires
        // (headless owner plan, H3).
        let target = match &action {
            PromptMutation::Send { tmux_session, .. } => {
                let Ok(snapshot) = catalog(state, phone) else {
                    return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
                };
                let Some(tab) = snapshot
                    .projects
                    .iter()
                    .filter(|p| p.raw_id == project_id)
                    .flat_map(|p| p.tabs.iter())
                    .find(|t| &t.tmux_name == tmux_session)
                else {
                    return api_error(StatusCode::NOT_FOUND, "tab_not_found");
                };
                // The send-now is a rule the sidecar types into local tmux.
                if let Err(error) = not_on_host(tab) {
                    return error;
                }
                let Some(schedule_target_id) = tab.schedule_target_id.clone() else {
                    return api_error(StatusCode::NOT_FOUND, "tab_not_found");
                };
                Some(headless::SendTarget {
                    schedule_target_id,
                    label: tab.public.label.clone(),
                    session_id: tab.session_id.clone(),
                    agent: tab.cmd.clone(),
                })
            }
            _ => None,
        };
        return match headless::prompt_mutate(&state.config.state_dir, &project_id, action, target, Some(phone.device_id()), chrono::Local::now()) {
            Ok(prompts) => {
                poke_window(state, Some(&project_id), &["prompts", "schedules"]);
                (
                    StatusCode::OK,
                    Json(json!({
                        "prompts": prompts.into_iter().map(MobileCollectedPrompt::from).collect::<Vec<_>>(),
                        "desktop_available": state.web.on_server(),
                    })),
                )
            }
            Err(code) if code == "prompt_not_found" || code == "tab_not_found" => api_error(StatusCode::NOT_FOUND, &code),
            Err(why) => {
                eprintln!("mobile: a prompt write with no window failed: {why}");
                api_error(StatusCode::BAD_REQUEST, "invalid_request")
            }
        };
    }
    prompt_desktop_error(response)
}

pub(super) async fn prompt_create(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(prompt) = request_body::parse_json::<MobilePromptInput>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let (status, body) =
        prompt_mutation(&state, &phone, &project_id, PromptMutation::Create { prompt }).await;
    (
        if status == StatusCode::OK {
            StatusCode::CREATED
        } else {
            status
        },
        body,
    )
}

pub(super) async fn prompt_update(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((project_id, prompt_id)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let Ok(prompt) = request_body::parse_json::<MobilePromptInput>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    prompt_mutation(
        &state,
        &phone,
        &project_id,
        PromptMutation::Update { prompt_id, prompt },
    )
    .await
}

pub(super) async fn prompt_delete(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((project_id, prompt_id)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    prompt_mutation(&state, &phone, &project_id, PromptMutation::Delete { prompt_id }).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PromptSendBody {
    tab_id: String,
}

pub(super) async fn prompt_send(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((project_id, prompt_id)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let Ok(send) = request_body::parse_json::<PromptSendBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    // The tab is resolved here, before the generic mutation path, so a tab id
    // from another project can never aim a prompt across projects.
    let tmux_session = {
        let catalog = match catalog(&state, &phone) {
            Ok(catalog) => catalog,
            Err(error) => return error,
        };
        let Some((tab_project, tab)) = catalog.tab(&send.tab_id) else {
            return api_error(StatusCode::NOT_FOUND, "tab_not_found");
        };
        if tab.public.kind != "agent" {
            return api_error(StatusCode::BAD_REQUEST, "agent_tab_required");
        }
        if catalog.project(&project_id).map(|project| project.raw_id.as_str())
            != Some(tab_project.raw_id.as_str())
        {
            return api_error(StatusCode::NOT_FOUND, "tab_not_found");
        }
        tab.tmux_name.clone()
    };
    prompt_mutation(
        &state,
        &phone,
        &project_id,
        PromptMutation::Send {
            prompt_id,
            tmux_session,
        },
    )
    .await
}
