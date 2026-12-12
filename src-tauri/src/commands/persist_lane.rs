//! Runs the state-file commands off the GTK main thread without giving up the
//! order they arrive in (performance plan §7.1).
//!
//! As plain sync commands they ran on the main thread: every tab-layout,
//! project-list and settings save held the window still for a temp-file fsync
//! and a directory fsync, queued behind any background atomic write. Tauri's
//! own `#[tauri::command(async)]` would move them to its thread pool, but the
//! window does not serialise all of these calls itself — `updateSettings`
//! fires `patch_settings` without waiting for the previous one — and on a pool
//! two saves sent back to back may land in either order, leaving the older
//! value on disk. So the handler below hands exactly these commands to one
//! ordered worker (`services::ordered_lane`): the invoke is queued on the
//! thread it arrived on, in arrival order, and the unchanged sync command body
//! runs and answers from the worker.
//!
//! A server daemon's browser client takes the same commands in arrival order
//! too (`mobile_control::web_client`, by [`is_ordered`]); the lane itself is
//! the desktop window's.

#[cfg(feature = "desktop")]
use std::sync::Arc;
#[cfg(feature = "desktop")]
use std::time::Duration;

#[cfg(feature = "desktop")]
use crate::services::ordered_lane::OrderedLane;

#[cfg(feature = "desktop")]
static LANE: OrderedLane = OrderedLane::new("persist-lane");

/// The commands that read or write `settings.json`, `projects.json`, the
/// per-scope session files, the timer lease, the schedules and the saved
/// prompts. Reads are on the lane too, so a read sent after a write still sees
/// it. None of them takes a window or touches GTK; their emits are thread-safe.
///
/// The lease is renewed every 10 s for as long as a window is open. Every one
/// of these waits for the store's file lock and, to write, for the
/// process-wide JSON lock, which another write holds through its disk sync
/// and, for a private file on Windows, two `icacls` runs: on the main thread
/// that wait is a frozen window.
const ORDERED: &[&str] = &[
    "get_settings",
    "save_settings",
    "patch_settings",
    "save_window_state",
    "get_projects",
    "save_projects",
    "load_tab_session",
    "workspace_snapshot",
    "workspace_sync",
    "save_tab_layout",
    "timer_lease_acquire",
    "timer_lease_release",
    "agent_schedules_list",
    "agent_schedule_upsert",
    "agent_schedule_delete",
    "agent_schedules_delete_target",
    "agent_schedule_claim",
    "agent_schedule_complete",
    "agent_schedules_cleanup_orphans",
    "agent_prompts_list",
    "agent_prompt_links_list",
    "agent_prompt_link_upsert",
    "agent_prompt_link_delete",
    "agent_prompt_upsert",
    "agent_prompt_delete",
    "agent_prompt_reorder",
    "agent_prompt_history_list",
    "agent_prompt_history_clear",
];

pub fn is_ordered(command: &str) -> bool {
    ORDERED.contains(&command)
}

/// Wrap the generated invoke handler: [`ORDERED`] commands go through the
/// lane, everything else is dispatched exactly as before.
#[cfg(feature = "desktop")]
pub fn ordered<R, F>(handler: F) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    R: tauri::Runtime,
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    let handler = Arc::new(handler);
    move |invoke| {
        if !is_ordered(invoke.message.command()) {
            return handler(invoke);
        }
        let handler = handler.clone();
        LANE.run(move || {
            handler(invoke);
        });
        true
    }
}

/// Let saves the window already sent reach disk before the process exits.
/// Bounded: a hung filesystem must not keep a quit from finishing.
#[cfg(feature = "desktop")]
pub fn drain_at_exit() {
    if !LANE.drain(Duration::from_secs(5)) {
        eprintln!("persist lane still busy at exit; a queued save may be lost");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_state_file_commands_take_the_lane() {
        for command in ["patch_settings", "workspace_sync", "get_projects", "save_window_state"] {
            assert!(is_ordered(command), "{command}");
        }
        for command in ["terminal_write", "quit_app", "get_settings_extra", ""] {
            assert!(!is_ordered(command), "{command}");
        }
    }

    /// Every sync command of the schedule/lease and saved-prompt modules waits
    /// for a file lock, so a new one belongs on the lane too.
    #[test]
    fn no_schedule_or_prompt_command_runs_on_the_main_thread() {
        for source in [include_str!("agent_tasks.rs"), include_str!("agent_prompts.rs")] {
            let mut found = 0;
            let mut lines = source.lines();
            while let Some(line) = lines.next() {
                if !line.trim_end().ends_with("tauri::command)]") {
                    continue;
                }
                let signature = lines.find(|l| !l.starts_with('#')).unwrap_or_default();
                let Some(rest) = signature.strip_prefix("pub fn ") else { continue };
                let name = rest.split('(').next().unwrap_or_default();
                assert!(is_ordered(name), "{name} would run on the main thread");
                found += 1;
            }
            assert!(found > 0, "the scan found no sync command");
        }
    }
}
