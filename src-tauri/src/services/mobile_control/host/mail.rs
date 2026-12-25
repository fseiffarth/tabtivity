//! The phone's mail routes: overview, a folder, a message, its marks, a reply
//! and the reply's local completion. Every read is behind `section_guard`.

use super::*;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct MailQuery {
    offset: Option<u32>,
}

/// Body of a mail flag write. `offset` names the folder page that issued the
/// opaque message id, exactly as the read routes take it in the query.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MailMarkBody {
    action: MailMarkAction,
    #[serde(default)]
    offset: u32,
}

/// Body of a phone reply: the text and nothing else. Recipient, subject and
/// threading are the desktop's to derive from the original message.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MailReplyBody {
    body: String,
    #[serde(default)]
    offset: u32,
}

/// Body of a reply-completion ask (`…/complete`): the draft typed so far, the
/// folder page that issued the opaque ids, or `warm` instead of a draft.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MailCompleteBody {
    #[serde(default)]
    draft: Option<String>,
    #[serde(default)]
    offset: u32,
    #[serde(default)]
    warm: bool,
}

pub(super) fn valid_mail_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn mail_response(
    response: Result<DesktopResponse, String>,
) -> (StatusCode, Json<serde_json::Value>) {
    match response {
        Ok(DesktopResponse::Mail { mail }) => (StatusCode::OK, Json(json!({ "mail": mail }))),
        Ok(DesktopResponse::Error { code, .. }) => api_error(
            if code == "desktop_unavailable" {
                StatusCode::SERVICE_UNAVAILABLE
            } else if code.ends_with("_not_found") {
                StatusCode::NOT_FOUND
            } else if code.ends_with("_disabled") {
                // The desktop setting is off: a refusal the phone should read
                // as "not allowed here", not as a malformed request.
                StatusCode::FORBIDDEN
            } else {
                StatusCode::BAD_REQUEST
            },
            &code,
        ),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// Mail stays behind the live desktop for the same reason the board does: the
/// desktop already owns the unlocked/encrypted MailState. The sidecar receives
/// only the bounded, read-only snapshot defined in `protocol`.
pub(super) async fn mail_overview(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    if let Err(error) = section_guard(&headers, &state, "mail") {
        return error;
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    mail_response(
        server_bridge::desktop_call(&state,
            &desktop_socket,
            &DesktopRequest::MailOverview { request_id },
        )
        .await,
    )
}

pub(super) async fn mail_folder(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(folder_id): Path<String>,
    Query(query): Query<MailQuery>,
) -> impl IntoResponse {
    if let Err(error) = section_guard(&headers, &state, "mail") {
        return error;
    }
    let offset = query.offset.unwrap_or(0);
    if !valid_mail_id(&folder_id) || offset > 100_000 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    mail_response(
        server_bridge::desktop_call(&state,
            &desktop_socket,
            &DesktopRequest::MailFolder {
                request_id,
                folder_id,
                offset,
            },
        )
        .await,
    )
}

pub(super) async fn mail_message(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((folder_id, message_id)): Path<(String, String)>,
    Query(query): Query<MailQuery>,
) -> impl IntoResponse {
    if let Err(error) = section_guard(&headers, &state, "mail") {
        return error;
    }
    let offset = query.offset.unwrap_or(0);
    if !valid_mail_id(&folder_id) || !valid_mail_id(&message_id) || offset > 100_000 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    mail_response(
        server_bridge::desktop_call(&state,
            &desktop_socket,
            &DesktopRequest::MailMessage {
                request_id,
                folder_id,
                message_id,
                offset,
            },
        )
        .await,
    )
}

/// The two mail mutations. Both are origin-checked like every other write,
/// validated here only for shape, and gated **on the desktop**: the sidecar
/// cannot read mail settings and must not start to. The desktop answers with
/// the refreshed folder page so the phone's list is right without a second
/// round trip.
pub(super) async fn mail_mark(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((folder_id, message_id)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    if let Err(error) = section_guard(&headers, &state, "mail") {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(mark) = request_body::parse_json::<MailMarkBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if !valid_mail_id(&folder_id) || !valid_mail_id(&message_id) || mark.offset > 100_000 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    mail_response(
        server_bridge::desktop_call(&state,
            &desktop_socket,
            &DesktopRequest::MailMark {
                request_id,
                folder_id,
                message_id,
                offset: mark.offset,
                action: mark.action,
            },
        )
        .await,
    )
}

pub(super) async fn mail_reply(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((folder_id, message_id)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    if let Err(error) = section_guard(&headers, &state, "mail") {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(reply) = request_body::parse_json::<MailReplyBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if !valid_mail_id(&folder_id) || !valid_mail_id(&message_id) || reply.offset > 100_000 {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    if reply.body.trim().is_empty() {
        return api_error(StatusCode::BAD_REQUEST, "empty_reply");
    }
    if reply.body.len() > MAX_MAIL_REPLY_BYTES {
        return api_error(StatusCode::PAYLOAD_TOO_LARGE, "reply_too_long");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let request_id = new_request_id();
    mail_response(
        server_bridge::desktop_call(&state,
            &desktop_socket,
            &DesktopRequest::MailReply {
                request_id,
                folder_id,
                message_id,
                offset: reply.offset,
                body: reply.body,
            },
        )
        .await,
    )
}

/// `POST /api/v1/mail/folders/{folder_id}/messages/{message_id}/complete`
/// `{ "draft"?, "offset"?, "warm"? }` — how the reply being typed on the phone
/// goes on, by the local mail model (`services::mail_complete`). Only the
/// window can answer: it resolves the opaque ids against its own copy of the
/// original, and the sidecar never sees mail. With no window (or a wedged one)
/// there is no completion and no error: `unavailable`. Answers `text`, `status`
/// and the `model` that wrote the text — no id, path or reason. A draft the
/// engine writes no completion for is `skipped` without asking the window.
pub(super) async fn mail_complete(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((folder_id, message_id)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    use crate::services::mail_complete::Status;
    if let Err(error) = section_guard(&headers, &state, "mail") {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(request) = request_body::parse_json::<MailCompleteBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let draft = request.draft.unwrap_or_default();
    if !valid_mail_id(&folder_id)
        || !valid_mail_id(&message_id)
        || request.offset > 100_000
        || (request.warm && !draft.is_empty())
    {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    if draft.len() > MAX_MAIL_COMPLETE_BYTES {
        return api_error(StatusCode::PAYLOAD_TOO_LARGE, "draft_too_long");
    }
    let answer = |status: Status, text: Option<&str>, model: Option<&str>| {
        // The engine's cleaned line, cleaned again here whoever answered, and
        // only beside `ok`; the model is credited only beside text.
        let text = text
            .filter(|_| status == Status::Ok)
            .and_then(crate::services::next_prompt::clean_completion);
        let model = text.as_ref().and(model).and_then(crate::services::next_prompt::clean_model);
        let mut body = json!({ "text": text, "status": status });
        if let Some(model) = model {
            body["model"] = json!(model);
        }
        (StatusCode::OK, Json(body))
    };
    // A draft the engine writes no completion for never leaves this process.
    if !request.warm
        && (draft.chars().count() > crate::services::next_prompt::MAX_DRAFT_CHARS
            || crate::services::next_prompt::draft_tail(&draft).is_none())
    {
        return answer(Status::Skipped, None, None);
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::MailComplete {
            request_id: new_request_id(),
            folder_id,
            message_id,
            offset: request.offset,
            draft,
            warm: request.warm,
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::MailComplete { text, outcome, model }) => {
            // Only a status word the engine knows crosses.
            let status = serde_json::from_value::<Status>(json!(outcome)).unwrap_or(Status::Unavailable);
            answer(status, text.as_deref(), model.as_deref())
        }
        Ok(DesktopResponse::Error { code, .. }) if code.ends_with("_not_found") => api_error(StatusCode::NOT_FOUND, &code),
        // No window, a wedged one, its own error, an answer of another kind.
        _ => answer(Status::Unavailable, None, None),
    }
}
