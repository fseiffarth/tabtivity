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

/// The file-tree watch commands' own lane. A watch opens folder handles and
/// walks the git dir, which a stalled filesystem (antivirus, a sleeping
/// disk) can hold for seconds: off the main thread for that, and on a lane
/// of their own so it never delays a save. Watch and unwatch of one folder
/// keep their order, which a pool would not.
#[cfg(feature = "desktop")]
static WATCH_LANE: OrderedLane = OrderedLane::new("watch-lane");

const WATCH_ORDERED: &[&str] = &["watch_dir", "unwatch_dir"];

/// Whether `command` runs on the file-watch lane.
pub fn is_watch_ordered(command: &str) -> bool {
    WATCH_ORDERED.contains(&command)
}

/// The commands that read or write `settings.json`, `projects.json`, the
/// per-scope session files, the timer lease, the schedules, the saved
/// prompts, and the other state-dir stores (boxes, default apps, git hosts,
/// machines, remembered SSH targets, activity). Reads are on the lane too, so a read sent after a write still sees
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
    // Every other sync command that writes a state file or takes its lock
    // (a source scan, 2026-12-13, after v0.2.136 still froze on Windows),
    // with the reads of the same stores so a read still sees a write sent
    // before it. `projects.json` field setters:
    "get_project_panel_prefs",
    "set_project_panel_prefs",
    "set_project_description",
    "set_project_name",
    "set_project_categories",
    "set_project_sandbox_spec",
    "set_project_remote_control",
    "set_project_schedule_mcp",
    "set_project_mcp_off",
    "set_project_git_push_mcp",
    "set_project_openvpn",
    "set_project_auto_connect",
    "set_project_persist_sessions",
    "set_project_mobile_access",
    "set_project_remote_label",
    "set_project_remote_agent_dir",
    "set_project_remote_user",
    "set_project_run_host",
    "add_compute_host",
    "remove_compute_host",
    "patch_compute_host",
    "set_project_python",
    "set_project_hpc",
    "set_project_git_hosting",
    "set_project_tab_messages_wake",
    "set_project_tab_helpers_auto",
    "get_project_default_apps",
    "set_project_default_apps",
    "vm_set_spec",
    // Boxes:
    "get_boxes",
    "save_boxes",
    "create_box",
    "rename_box",
    "patch_box",
    "set_box_members",
    "set_box_mobile_access",
    "ensure_box_folder",
    "refresh_box_agent_docs",
    // The other state-dir stores:
    "get_default_apps",
    "save_default_apps",
    "patch_default_apps",
    "get_git_hosts",
    "set_git_hosts",
    "set_ide_launcher",
    "exec_trust_approve",
    "global_machines_list",
    "global_machine_add",
    "global_machine_set_auto_connect",
    "global_machine_reorder",
    "global_machines_export",
    "global_machines_import_read",
    "ssh_list_addresses",
    "ssh_remember_address",
    "remote_list_paths",
    "remote_remember_path",
    "remote_list_default_paths",
    "remote_get_default_path",
    "remote_set_default_path",
    "load_side_panel_folder",
    "save_side_panel_folder",
    "get_project_activity",
    "get_time_activity_all",
    "mobile_browser_client_link",
    "mobile_browser_client_rotate",
    // Takes the alarms file lock (no timeout) and writes the file.
    "calendar_alarms_claim",
];

pub fn is_ordered(command: &str) -> bool {
    ORDERED.contains(&command)
}

/// Wrap the generated invoke handler: [`ORDERED`] commands go through the
/// persist lane, [`WATCH_ORDERED`] ones through the watch lane, everything
/// else is dispatched exactly as before.
#[cfg(feature = "desktop")]
pub fn ordered<R, F>(handler: F) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    R: tauri::Runtime,
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    let handler = Arc::new(handler);
    move |invoke| {
        let command = invoke.message.command();
        let lane = if is_ordered(command) {
            &LANE
        } else if is_watch_ordered(command) {
            &WATCH_LANE
        } else {
            return handler(invoke);
        };
        let handler = handler.clone();
        lane.run(move || {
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
        for command in ["set_project_name", "save_boxes", "set_git_hosts", "save_side_panel_folder"] {
            assert!(is_ordered(command), "{command}");
        }
        assert!(is_ordered("calendar_alarms_claim"));
        // The two per-project tab messaging switches write the registry like every other setter.
        for command in ["set_project_tab_messages_wake", "set_project_tab_helpers_auto"] {
            assert!(is_ordered(command), "{command}");
        }
        for command in WATCH_ORDERED {
            assert!(is_watch_ordered(command) && !is_ordered(command), "{command}");
        }
        // A command that closes a window stays on the main thread.
        for command in ["terminal_write", "quit_app", "get_settings_extra", "connect_forget", ""] {
            assert!(!is_ordered(command), "{command}");
        }
    }

    /// Every sync command of these store modules waits for a file lock or the
    /// process-wide JSON lock, so a new one belongs on the lane too.
    #[test]
    fn no_store_module_command_runs_on_the_main_thread() {
        for source in [
            include_str!("agent_tasks.rs"),
            include_str!("agent_prompts.rs"),
            include_str!("boxes.rs"),
            include_str!("default_apps.rs"),
            include_str!("global_machines.rs"),
        ] {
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
