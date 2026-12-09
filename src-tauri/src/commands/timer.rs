use std::collections::HashMap;

use crate::schema::time_log;

pub const APP_TIMER_ID: &str = crate::brand::APP_TIMER_ID;

// Both flushes are `async` over a blocking body: `record_secs` is an atomic
// write (two fsyncs) under the process-wide JSON lock, and as sync commands
// they ran it on the window's thread — on every project switch and every
// 60 s tick, queued behind whichever background write held the lock.

/// Flush elapsed app (Tabtivity itself) usage seconds into the time log.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn timer_flush_app(secs: f64) -> Result<(), String> {
    if secs <= 0.0 {
        return Ok(());
    }
    app_core::rt::try_blocking("timer", move || time_log::record_secs(APP_TIMER_ID, secs)).await
}

/// Flush elapsed project session seconds into the time log.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn timer_flush_project(project_id: String, secs: f64) -> Result<(), String> {
    if secs <= 0.0 || project_id.is_empty() {
        return Ok(());
    }
    app_core::rt::try_blocking("timer", move || time_log::record_secs(&project_id, secs)).await
}

/// Returns total seconds per date for the given project_id (or global if empty).
/// Result: { "YYYY-MM-DD" -> total_seconds }
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn get_project_activity(project_id: String) -> Result<HashMap<String, f64>, String> {
    Ok(time_log::load_summary_migrating()?.activity_for(&project_id))
}

/// The whole time summary, unfolded: `{ "YYYY-MM-DD" -> { project_id -> secs } }`.
///
/// The usage recap needs *every* project's time for a period ("work spent per
/// project"), which through [`get_project_activity`] would mean one call — and one
/// full read of the summary file — per project. This hands back the map the store
/// already holds, in a single read.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn get_time_activity_all() -> Result<HashMap<String, HashMap<String, f64>>, String> {
    Ok(time_log::load_summary_migrating()?.days)
}
