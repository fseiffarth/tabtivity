//! The phone's desktop bridge on a server daemon, which never has a window.
//!
//! Every [`DesktopRequest`] a route sends goes through [`desktop_call`]: on a
//! desktop it is the window's socket, unchanged; on a server it is answered
//! here. [`server_answer`] declares, for every kind, how: an exhaustive match
//! with no wildcard, so a new kind does not compile until it says whether a
//! server answers it or refuses it with a code the phone understands. A
//! server never answers `desktop_unavailable` to the phone: there is no app to
//! open.

use std::path::Path as FsPath;

use super::*;
use crate::services::mobile_control::protocol::*;

mod alerts;
pub(super) mod helpers;
pub(super) mod launch;
mod mail;
mod tabs;
pub(super) mod turns;

/// How a server daemon answers one bridge request kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ServerAnswer {
    /// Answered in this module.
    Here,
    /// Answered by the route's own no-window reading of the state dir
    /// (`headless`, `markup_here`, `local_models::answer_here`).
    Files,
    /// Never offered on a server: refused with this code.
    Refused(&'static str),
}

/// The one declaration of what a server does with each kind. No `_` arm.
pub(super) fn server_answer(request: &DesktopRequest) -> ServerAnswer {
    use DesktopRequest as R;
    use ServerAnswer::{Files, Here, Refused};
    match request {
        // The route reads the state dir itself.
        R::Catalog { .. }
        | R::Activity { .. }
        | R::GitStates { .. }
        | R::Activate { .. }
        | R::Todo { .. }
        | R::TodoMutate { .. }
        | R::Calendar { .. }
        | R::CalendarMutate { .. }
        | R::Schedules { .. }
        | R::ScheduleMutate { .. }
        | R::Prompts { .. }
        | R::PromptMutate { .. }
        | R::RenameTab { .. }
        | R::ColorTab { .. }
        | R::ReorderTab { .. }
        | R::CloseTab { .. }
        | R::ReopenTab { .. }
        | R::TabSeen { .. }
        | R::TabInput { .. }
        | R::TabPrompt { .. }
        | R::HoldPrompt { .. }
        | R::EditHeldPrompt { .. }
        | R::UndoClear { .. }
        | R::AgentStatus { .. }
        | R::AgentTranscript { .. }
        | R::AgentNextPrompt { .. }
        | R::DesktopImages { .. }
        | R::AttachDesktopImage { .. }
        | R::MarkupQuestions { .. }
        | R::MarkupAnswer { .. }
        | R::MarkupDismiss { .. }
        | R::MarkupAsks { .. }
        | R::CliOverview { .. }
        | R::LocalModels { .. }
        | R::LocalModelMutate { .. }
        | R::Refresh { .. } => Files,
        R::Create { .. }
        | R::LaunchOptions { .. }
        | R::Alerts { .. }
        | R::AlertResolve { .. }
        | R::MailOverview { .. }
        | R::MailFolder { .. }
        | R::MailMessage { .. }
        | R::MailMark { .. }
        | R::MailReply { .. }
        | R::MailComplete { .. }
        | R::ArchiveTab { .. }
        | R::RestoreArchivedTab { .. }
        | R::TabChats { .. }
        | R::ResumeChat { .. }
        | R::TabWorktrees { .. }
        | R::MoveWorktree { .. }
        // The talks are the presenter window's: none here, so no clicker.
        | R::PresentState { .. } => Here,
        R::PresentStep { .. } => Refused("not_presenting"),
        // A server daemon reads no pane, so it offered no question to answer.
        R::AnswerTab { .. } => Refused("question_changed"),
        // The assistant is not offered on a server (v1).
        R::AssistantModels { .. } | R::SwitchAssistantModel { .. } => Refused("not_assistant_chat"),
        R::MoveLocation { .. } => Refused("not_movable"),
        R::SyncDiverged { .. } | R::SyncPreview { .. } | R::SyncResolve { .. } | R::SyncDiff { .. } => {
            Refused("diverged_unavailable")
        }
        // A tunnel reroutes the whole server: the administrator's, by hand.
        R::Vpn { .. } | R::VpnMutate { .. } => Refused("vpn_disabled"),
    }
}

/// The daemon's own context, as the command layer takes it.
fn ctx(state: &HostState) -> crate::tauri_host::Ctx {
    crate::tauri_host::Ctx(state.web.ctx.clone())
}

pub(super) fn refused(code: &str) -> DesktopResponse {
    DesktopResponse::Error { code: code.to_string(), message: code.to_string() }
}

/// [`admin::desktop_call`] on a desktop; this process on a server.
pub(super) async fn desktop_call(
    state: &HostState,
    socket: &FsPath,
    request: &DesktopRequest,
) -> Result<DesktopResponse, String> {
    if !state.web.on_server() {
        return admin::desktop_call(socket, request).await;
    }
    Ok(answer(state, request).await)
}

async fn answer(state: &HostState, request: &DesktopRequest) -> DesktopResponse {
    use DesktopRequest as R;
    match server_answer(request) {
        // The code every route's no-window arm starts from.
        ServerAnswer::Files => return refused("desktop_unavailable"),
        ServerAnswer::Refused(code) => return refused(code),
        ServerAnswer::Here => {}
    }
    match request {
        R::Create { request, .. } => launch::create(state, request).await,
        R::LaunchOptions { project_id, .. } => launch::options(state, project_id).await,
        R::Alerts { .. } => alerts::snapshot(state).await,
        R::AlertResolve { alert_id, .. } => alerts::resolve(state, alert_id).await,
        R::MailOverview { .. } => mail::overview(state).await,
        R::MailFolder { folder_id, offset, .. } => mail::folder(state, folder_id, *offset, true).await,
        R::MailMessage { folder_id, message_id, offset, .. } => mail::message(state, folder_id, message_id, *offset).await,
        R::MailMark { folder_id, message_id, offset, action, .. } => {
            mail::mark(state, folder_id, message_id, *offset, *action).await
        }
        R::MailReply { folder_id, message_id, offset, body, .. } => {
            mail::reply(state, folder_id, message_id, *offset, body).await
        }
        R::MailComplete { folder_id, message_id, offset, draft, warm, .. } => {
            mail::complete(state, folder_id, message_id, *offset, draft, *warm).await
        }
        R::ArchiveTab { project_id, tmux_session, .. } => tabs::archive(state, project_id, tmux_session).await,
        R::RestoreArchivedTab { project_id, archive_id, .. } => tabs::restore(state, project_id, archive_id).await,
        R::TabChats { project_id, tmux_session, offset, .. } => {
            tabs::chats(state, project_id, tmux_session, offset.unwrap_or(0)).await
        }
        R::ResumeChat { project_id, tmux_session, chat, query, .. } => {
            tabs::resume(state, project_id, tmux_session, chat.as_deref(), query.as_deref()).await
        }
        R::TabWorktrees { project_id, tmux_session, .. } => tabs::worktrees(state, project_id, tmux_session).await,
        R::MoveWorktree { project_id, tmux_session, worktree, .. } => {
            tabs::move_worktree(state, project_id, tmux_session, worktree).await
        }
        R::PresentState { .. } => DesktopResponse::PresentState { talks: Vec::new() },
        // `server_answer` says Here and no arm above does: refused, not guessed.
        _ => refused("unsupported_action"),
    }
}

/// A server daemon has no app to open: the few failures a no-window reading
/// still words as `desktop_unavailable` (a store it could not write, a tab on
/// a remote host) reach the phone as a plain failed request.
pub(super) async fn no_window_to_open(
    State(state): State<HostState>,
    request: Request<Body>,
    next: Next,
) -> Response<Body> {
    let response = next.run(request).await;
    if !state.web.on_server() || response.status() != StatusCode::SERVICE_UNAVAILABLE {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    let bytes = axum::body::to_bytes(body, 4096).await.unwrap_or_default();
    if bytes.as_ref() != br#"{"error":"desktop_unavailable"}"# {
        return Response::from_parts(parts, Body::from(bytes));
    }
    parts.headers.remove(header::CONTENT_LENGTH);
    Response::from_parts(parts, Body::from(r#"{"error":"request_failed"}"#))
}

/// The catalog as a server offers it: no assistant scope (not in v1), and no
/// move or create onto another machine, which only a window can do.
pub(super) fn scoped(state: &HostState, mut catalog: Catalog) -> Catalog {
    if state.web.on_server() {
        catalog.projects.retain(|project| project.public.kind != ScopeKind::Assistant);
        for project in &mut catalog.projects {
            project.machines.clear();
            for tab in &mut project.tabs {
                tab.public.location_movable = false;
            }
        }
    }
    catalog
}

/// The sections an administrator or the user switched off on this server
/// (hosted plan §6.7): the phone leaves their tabs and alert rows out, and
/// their routes already answer `feature_off`.
pub(super) fn feature_hidden(sections: &mut Vec<String>) {
    use crate::services::server::{feature_on, Feature};
    for (section, feature) in [("mail", Feature::Mail), ("calendar", Feature::Calendar), ("todo", Feature::Todo)] {
        if !feature_on(feature) && !sections.iter().any(|have| have == section) {
            sections.push(section.to_string());
        }
    }
}

/// `settings.json` of this daemon, or an empty object.
fn settings(state: &HostState) -> serde_json::Value {
    std::fs::read(state.config.state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| json!({}))
}

/// The window's `mobile_opaque_id`.
fn opaque(state: &HostState, domain: &str, value: &str) -> Option<String> {
    crate::services::mobile_control::discovery::opaque_control_id(&state.config.state_dir, domain, value).ok()
}

/// The scope with `raw_id` and its tab under `tmux`. The route has already
/// checked that the asking phone reaches them.
fn scope_tab(state: &HostState, raw_id: &str, tmux: &str) -> Option<(ResolvedProject, ResolvedTab)> {
    let catalog = catalog_unfiltered(state).ok()?;
    let project = catalog.projects.iter().find(|project| project.raw_id == raw_id)?.clone();
    let tab = project.tabs.iter().find(|tab| tab.tmux_name == tmux)?.clone();
    Some((project, tab))
}

fn scope(state: &HostState, raw_id: &str) -> Option<ResolvedProject> {
    catalog_unfiltered(state).ok()?.projects.iter().find(|project| project.raw_id == raw_id).cloned()
}
