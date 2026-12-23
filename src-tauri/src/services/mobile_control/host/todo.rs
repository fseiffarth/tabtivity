//! The phone's to-do board routes: the board, and one validated change to it.

use super::*;

/// The board through the window when one is open; with none, read and
/// written off `calendar.json` (`headless`, `headless_board`), marked
/// `desktop_available: false`.
pub(super) async fn todo(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(error) = section_guard(&headers, &state, "todo") {
        return error;
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state, &desktop_socket, &DesktopRequest::Todo { request_id }).await;
    if desktop_down(&response) {
        let key = host_key(&state);
        return match headless::todo_board(&state.config.state_dir, &key, &local_today()) {
            Ok(board) => (
                StatusCode::OK,
                Json(json!({ "board": board, "desktop_available": state.web.on_server() })),
            ),
            Err(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        };
    }
    match response {
        Ok(DesktopResponse::Todo { board }) => (StatusCode::OK, Json(json!({ "board": board }))),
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

pub(super) async fn todo_mutate(
    State(state): State<HostState>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    if let Err(error) = section_guard(&headers, &state, "todo") {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(action) = request_body::parse_json::<TodoAction>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let valid = match &action {
        TodoAction::Create { task } => valid_todo_task(task),
        TodoAction::Move {
            task_id, column, ..
        } => !task_id.is_empty() && task_id.len() <= 128 && column.len() <= 128,
        TodoAction::Update { task_id, task } => {
            !task_id.is_empty() && task_id.len() <= 128 && valid_todo_task(task)
        }
        TodoAction::Toggle { task_id } | TodoAction::Delete { task_id } => {
            !task_id.is_empty() && task_id.len() <= 128
        }
        TodoAction::ColumnCreate { name } => !name.trim().is_empty() && name.len() <= 160,
        TodoAction::ColumnRename { column_id, name } => {
            !column_id.is_empty()
                && column_id.len() <= 128
                && !name.trim().is_empty()
                && name.len() <= 160
        }
        TodoAction::ColumnMove { column_id, delta } => {
            !column_id.is_empty() && column_id.len() <= 128 && matches!(delta, -1 | 1)
        }
        TodoAction::ColumnDelete { column_id } => !column_id.is_empty() && column_id.len() <= 128,
    };
    if !valid {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::TodoMutate { request_id, action: action.clone() },
    )
    .await;
    if desktop_down(&response) {
        if let Err(error) = section_guard(&headers, &state, "todo") {
            return error;
        }
        // No window: the board write is one CAS transaction on
        // `calendar.json` under the desktop's own rules (headless owner
        // plan, H3), answered with the board as stored.
        let key = host_key(&state);
        let projects = headless::project_names(&state.config.state_dir);
        return match super::super::headless_board::todo_mutate(&state.config.state_dir, &key, &projects, action) {
            Ok(()) => {
                poke_window(&state, None, &["calendar"]);
                match headless::todo_board(&state.config.state_dir, &key, &local_today()) {
                    Ok(board) => (StatusCode::OK, Json(json!({ "board": board, "desktop_available": state.web.on_server() }))),
                    Err(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
                }
            }
            Err(super::super::headless_board::Refused(code)) => api_error(
                match code {
                    "task_not_found" => StatusCode::NOT_FOUND,
                    "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
                    _ => StatusCode::BAD_REQUEST,
                },
                code,
            ),
        };
    }
    match response {
        Ok(DesktopResponse::Todo { board }) => (StatusCode::OK, Json(json!({ "board": board }))),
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

fn valid_todo_task(task: &crate::services::mobile_control::protocol::TodoTaskInput) -> bool {
    !task.title.trim().is_empty()
        && task.title.len() <= 300
        && task.notes.len() <= 16 * 1024
        && task.due.as_ref().is_none_or(|due| due.len() <= 32)
        && task.priority <= 9
        && task.percent <= 100
        && task.column.len() <= 128
        && task.calendar_id.len() <= 128
        && task.project_id.as_ref().is_none_or(|id| id.len() <= 128)
        && task.tags.len() <= 50
        && task
            .tags
            .iter()
            .all(|tag| !tag.trim().is_empty() && tag.len() <= 80)
        && task.subtasks.len() <= 100
        && task.subtasks.iter().all(|step| {
            step.id.len() <= 128 && !step.title.trim().is_empty() && step.title.len() <= 300
        })
}
