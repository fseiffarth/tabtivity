//! "Fix CI while I'm away" and the CI watches (`services::ci_watch`,
//! `docs/context/git_push_mcp.md`): the switch, the watches the git lane's
//! card lists, and the window's claim of the wakes to queue.
use serde::Serialize;

use crate::services::ci_watch::{self, Autopilot, WakeTarget, Watch};
use crate::services::git_push_mcp::CHANGED_EVENT;
use crate::tauri_host::Ctx;

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_autopilot_get(project_id: String) -> Result<Autopilot, String> {
    app_core::rt::blocking("git autopilot", move || ci_watch::autopilot(&project_id)).await
}

/// Turn the switch on until `until` (RFC 3339, at most 24 hours ahead) or,
/// with none, off. Stored in the trusted `projects.json` entry only.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_autopilot_set(ctx: Ctx, project_id: String, until: Option<String>) -> Result<Autopilot, String> {
    let state = app_core::rt::try_blocking("git autopilot", move || ci_watch::set_autopilot(&project_id, until.as_deref())).await?;
    ctx.emit(CHANGED_EVENT, ());
    Ok(state)
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_ci_watches(project_id: String) -> Result<Vec<Watch>, String> {
    app_core::rt::blocking("git autopilot", move || ci_watch::watches(&project_id)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_ci_watch_cancel(ctx: Ctx, id: String) -> Result<Watch, String> {
    let watch = app_core::rt::try_blocking("git autopilot", move || ci_watch::cancel(&id)).await?;
    ctx.emit(CHANGED_EVENT, ());
    Ok(watch)
}

/// What the window queues: the fixed notice, for each tab a finished run owes
/// one. `targets` pairs each schedule target with its project.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CiWake {
    pub notice: &'static str,
    pub schedule_target_ids: Vec<String>,
    pub targets: Vec<WakeTarget>,
}

/// The claim re-checks the switch, the live tab, the six a day and the one
/// unanswered notice ([`ci_watch::Watches::claim`]). Announced only when it
/// handed something out, so a window claiming on every change does not loop.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn git_ci_watch_wake_claim(ctx: Ctx) -> Result<CiWake, String> {
    let targets = app_core::rt::blocking("git autopilot", ci_watch::wake_claim).await?;
    if !targets.is_empty() { ctx.emit(CHANGED_EVENT, ()); }
    Ok(CiWake { notice: ci_watch::NOTICE, schedule_target_ids: targets.iter().map(|t| t.schedule_target_id.clone()).collect(), targets })
}
