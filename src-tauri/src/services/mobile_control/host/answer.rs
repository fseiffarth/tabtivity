//! Answering an agent's question from the phone's Inbox
//! (`docs/ui_redesign_plan.md`, step 3).
//!
//! An asking tab's row carries what it asks, as the window read it off the
//! pane: every word through `shell_mask`, bounded, and its buttons only when
//! nothing of it had to be taken out. `POST /api/v1/tabs/{id}/answer` names
//! the question by its signature and a button by its place; the window reads
//! the pane again and types only while both still hold. No key, path, raw id
//! or tmux name crosses either way.

use super::super::protocol::TabQuestion;
use super::*;

/// The bounds the window holds too (`lib/agents/inboxQuestion`).
const MAX_TEXT_CHARS: usize = 600;
const MAX_COMMAND_CHARS: usize = 2000;
const MAX_COMMAND_LINES: usize = 30;
const MAX_LABEL_CHARS: usize = 200;
const MAX_OPTIONS: usize = 8;

/// A question as the phone may see it.
#[derive(Debug, Serialize, PartialEq, Eq)]
pub(super) struct PhoneQuestion {
    pub(super) text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) command: Option<String>,
    pub(super) options: Vec<String>,
    pub(super) signature: String,
}

fn signature_ok(signature: &str) -> bool {
    signature.len() == 32 && signature.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Characters that change how a line reads without showing: controls, and the
/// direction and zero-width marks that reorder or hide part of a command.
fn unreadable(text: &str) -> bool {
    text.chars().any(|c| {
        (c.is_control() && c != '\n' && c != '\t')
            || matches!(c, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}' | '\u{e0000}'..='\u{e007f}')
    })
}

/// Whether `text` can be shown whole and as it is within `max` characters.
fn shown_whole(text: &str, max: usize, folders: &[&str]) -> bool {
    !text.is_empty() && text.chars().count() <= max && !unreadable(text) && !shell_mask::mask_hides(text, folders)
}

/// The window's reading masked. The buttons (and the command they approve) go
/// unless every part shows whole: a cut, hidden or oversize one leaves the
/// words alone, and the chat answers.
pub(super) fn phone_question(raw: &TabQuestion, folders: &[&str]) -> Option<PhoneQuestion> {
    if !signature_ok(&raw.signature) || raw.text.is_empty() {
        return None;
    }
    let text: String = shell_mask::mask_command(&raw.text, folders).chars().take(MAX_TEXT_CHARS).filter(|c| !unreadable(c.encode_utf8(&mut [0; 4]))).collect();
    let command_shown = raw.command.as_deref().is_none_or(|command| {
        shown_whole(command, MAX_COMMAND_CHARS, folders) && command.split('\n').count() <= MAX_COMMAND_LINES
    });
    let answerable = command_shown
        && shown_whole(&raw.text, MAX_TEXT_CHARS, folders)
        && (2..=MAX_OPTIONS).contains(&raw.options.len())
        && raw.options.iter().all(|label| shown_whole(label, MAX_LABEL_CHARS, folders));
    Some(PhoneQuestion {
        text,
        command: raw.command.as_deref().filter(|_| answerable).map(|command| shell_mask::mask_command(command, folders)),
        options: if answerable { raw.options.iter().map(|label| shell_mask::mask_command(label, folders)).collect() } else { Vec::new() },
        signature: raw.signature.clone(),
    })
}

/// The tab's own folders, as `phone_transcript` masks with them.
pub(super) fn tab_folders(project: &ResolvedProject, tab: &ResolvedTab) -> Vec<String> {
    let mut folders = vec![tab.cwd.clone()];
    folders.extend(std::iter::once(&project.root).chain(&project.roots).map(|root| root.to_string_lossy().into_owned()));
    folder_spellings(&masking_folders(folders, None))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnswerBody {
    signature: String,
    option: u32,
}

/// `POST /api/v1/tabs/{tab_id}/answer` with `{ "signature", "option" }` —
/// press that button of the question the activity row carried
/// (`DesktopRequest::AnswerTab`). `409 question_changed` once the pane shows
/// something else, or the question was answered already. Only an open window
/// can answer: nothing else reads the pane. The host does nothing in a
/// window's place; the window asks for the phone's access again after its
/// reads, right before each key.
pub(super) async fn answer_tab(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    let Ok(AnswerBody { signature, option }) = request_body::parse_json::<AnswerBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if !signature_ok(&signature) || option as usize >= MAX_OPTIONS {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let (project_id, tab) = match agent_tab(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    if let Err(error) = not_on_host(&tab) {
        return error;
    }
    let response = server_bridge::desktop_call(
        &state,
        &state.config.control_dir.join("desktop-control.sock"),
        &DesktopRequest::AnswerTab {
            request_id: new_request_id(),
            project_id,
            tmux_session: tab.tmux_name,
            signature,
            option,
            device_id: phone.device_id().to_string(),
        },
    )
    .await;
    match response {
        Ok(DesktopResponse::Answered) => (StatusCode::OK, Json(json!({ "answered": true }))),
        Ok(DesktopResponse::Error { code, .. }) if code == "question_changed" => api_error(StatusCode::CONFLICT, "question_changed"),
        // What the window found switched off since the request arrived.
        Ok(DesktopResponse::Error { code, .. }) if code == "authentication_required" => {
            api_error(StatusCode::UNAUTHORIZED, "authentication_required")
        }
        Ok(DesktopResponse::Error { code, .. }) if code == crate::services::ai_switch::AI_OFF => {
            api_error(StatusCode::FORBIDDEN, crate::services::ai_switch::AI_OFF)
        }
        Ok(DesktopResponse::Error { code, .. }) if code == "tab_not_found" || code == "project_ineligible" => {
            api_error(StatusCode::NOT_FOUND, "tab_not_found")
        }
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}
