use app_core::sync::LockExt;
use serde::{Deserialize, Serialize};
use app_core::CoreCtx;

use crate::services::window_registry::WindowRegistryState;
use crate::platform::WorkspaceStateArc;
use crate::schema::project::TabEntry;
use crate::schema::session::FileTabSession;
use crate::services::terminal_service::app_sessions_dir;
use crate::services::{restore_service, terminal_service, window_service};
use crate::storage;

// ── Public snapshot types ─────────────────────────────────────────────────

/// Runtime snapshot the frontend sends when leaving a project: the outgoing
/// scope's tab layout, and nothing else. (Older clients also send `fileTabs`,
/// `sidePanelFolder`, `activeLayoutMetadata` and `flushSecs`; they are ignored
/// — the folder is saved when it changes, `save_side_panel_folder`, and the
/// other three never carried anything.)
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviousProjectSnapshot {
    #[serde(default)]
    pub tab_layout: Vec<TabEntry>,
    #[serde(default)]
    pub active_tab_index: usize,
    /// Opaque split/group layout tree to persist alongside `tab_layout`.
    #[serde(default)]
    pub tab_groups: Option<serde_json::Value>,
    /// The workspace version the frontend last saw for the outgoing scope
    /// (headless owner plan, H1); absent from a client that never received
    /// one, whose snapshot then reads as the whole set.
    #[serde(default)]
    pub workspace_version: Option<u64>,
}

/// Payload emitted as `project-runtime-switched`: the project switched to and
/// its stored side-panel folder. The tab layout is not in it — a scope's tabs
/// have one restore, the frontend's own read through the workspace service
/// (`workspace_snapshot`), which also learns the version its first sync names.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRuntimeSwitchedPayload {
    pub project_id: Option<String>,
    pub side_panel_folder: Option<String>,
}

// ── Switch coordinator ────────────────────────────────────────────────────

/// The half of a project switch that is the backend's wherever it runs
/// (hosted plan §10 P2, `switch_project_runtime` split): the project's own
/// name migration happens in the command, then here — the
/// `project-runtime-switched` event with the next project's side-panel
/// folder, the previous project's tab layout (through the workspace service),
/// and the container/VM hand-over. A window then hides and shows the
/// projects' OS windows ([`switch`]); a server has no windows and stops here
/// (`commands::project_runtime::switch_project_session`).
///
/// `previous_local_file` and `next_local_file` are the paths to the respective
/// `project.json` files.
pub fn switch_session(
    ctx: &CoreCtx,
    project_id: Option<&str>,
    previous_project_id: Option<&str>,
    previous_local_file: Option<&str>,
    next_local_file: Option<&str>,
    snapshot: &PreviousProjectSnapshot,
) {
    // 1. Tell the frontend first: the event is the one thing it waits on, and
    //    it depends on nothing the steps below write (the save is the previous
    //    project's state-dir session; this reads the next project's folder).
    ctx.emit(
        "project-runtime-switched",
        ProjectRuntimeSwitchedPayload {
            project_id: project_id.map(String::from),
            side_panel_folder: next_local_file.and_then(load_side_panel_folder),
        },
    );

    // 2. Save previous project's tab layout to <state_dir>/sessions/<id>/ (and
    //    its export copy in the project tree). Nothing else is written for the
    //    project being left: a switch used to rewrite `filetabs.json`,
    //    `layout.json` and `state.json` in its folder every time, which no code
    //    reads back (the panel folder is saved when it changes) and which every
    //    watcher of that folder saw as a change.
    if let Some(local_file) = previous_local_file {
        // The switch snapshot is a picture of what was in memory; like the
        // debounced save it never clears (an empty one far more often means
        // "never loaded" than "closed everything") and it carries no session
        // list. It goes through the workspace service like every other
        // writer, so a tab another client opened meanwhile survives it.
        if let Err(e) = terminal_service::save_terminal_session(
            previous_project_id,
            local_file,
            // project-tree-read: ok — `snapshot` is the frontend's live in-memory
            // switch payload (`PreviousProjectSnapshot`), not a file read.
            &snapshot.tab_layout,
            snapshot.active_tab_index,
            snapshot.tab_groups.clone(),
            snapshot.workspace_version,
        ) {
            eprintln!("ProjectRuntime: save tab layout: {e}");
        }
    }

    // Remote projects are SSH/SFTP-native (no mount): the pooled connection is
    // opened by the frontend on activation (`remote_connect`), and file browse
    // / I-O / git dispatch over SFTP/SSH. Nothing to mount here.

    // 3. Project containers (#38): tear down the container of the project
    //     being left — unless tabs are still live inside it (a background
    //     agent keeps its container until they finish or the app exits) — and
    //     warm up the next project's. On its own thread, not merely off the
    //     UI thread: `up()` can build an image (minutes) and must never delay
    //     the switch; the spawn-path `up()` stays the fallback for tabs
    //     opened before the warm-up completes, and sandbox's lifecycle lock
    //     serializes rapid switches. Best-effort by design.
    {
        let registry = ctx.get::<crate::terminal::RegistryState>().clone();
        let prev = previous_project_id.map(String::from);
        let next = project_id.map(String::from);
        std::thread::spawn(move || {
            if let Some(prev) = prev {
                let live = registry.lock_ok().any_live_for_scope(&prev);
                if !live {
                    crate::services::sandbox::down_for_project(&prev);
                    // The container rule, verbatim, for the VM tier
                    // (`docs/vm_projects_plan.md`): a deactivated VM project
                    // with no live tabs powers its VM down; live tabs keep it
                    // up until they close. No-op for every other project.
                    if crate::services::vm::is_running(&prev) {
                        crate::services::vm::shutdown(&prev);
                    }
                }
            }
            if let Some(next) = next {
                if let Err(e) = crate::services::sandbox::up_for_project(&next) {
                    eprintln!("sandbox: container for '{next}': {e}");
                }
            }
        });
    }
}

/// Execute a full project-runtime switch in a window: [`switch_session`], then
/// the two projects' OS windows.
pub fn switch(
    ctx: &CoreCtx,
    workspace: &WorkspaceStateArc,
    win_registry: &WindowRegistryState,
    project_id: Option<&str>,
    previous_project_id: Option<&str>,
    previous_local_file: Option<&str>,
    next_local_file: Option<&str>,
    snapshot: &PreviousProjectSnapshot,
) {
    switch_session(
        ctx,
        project_id,
        previous_project_id,
        previous_local_file,
        next_local_file,
        snapshot,
    );

    // 4. Hide previous project-owned windows.
    //    Acquire WindowRegistry before WorkspaceState (lock order).
    {
        let prev_wids = {
            let mut wins = win_registry.lock_ok();
            // Re-resolve any project-owned window whose id was never captured
            // at launch time (the visible top-level often belongs to a CHILD of
            // the spawned pid; a JVM maps its window after the launch's 2 s
            // budget; a hand-off's launcher exits before the instance shows the
            // project). Runs while holding ONLY the registry lock, before the
            // WorkspaceState lock below — lock order preserved. The
            // back-populated ids make this hide AND the switch-back show
            // (step 6) work through the existing id-based primitives.
            // Windows/macOS resolve by pid; Linux by the launch marker's
            // processes and, for an IDE row, the project's title — one
            // no-sleep window scan, made only when a row needs it.
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            window_service::resolve_missing_window_ids(
                &mut wins.windows,
                previous_project_id,
                |w| match w.pid {
                    0 => None,
                    pid => crate::commands::apps::resolve_window_id_for_pid(pid),
                },
            );
            #[cfg(not(any(target_os = "windows", target_os = "macos")))]
            crate::commands::apps::resolve_missing_launch_windows(&mut wins, previous_project_id);
            window_service::project_window_ids(&wins.windows, previous_project_id)
        };
        // Never with the workspace lock held: hiding waits on each window's
        // owning thread, and a main-thread command waiting for this lock
        // (the pill click's next invoke) would never let a Tabtivity-owned
        // window answer.
        let backend = workspace.lock_ok().backend();
        window_service::hide_windows(&*backend, &prev_wids);
    }

    // 4b. (#42) Popout visibility is NOT decided here. The frontend's
    //     `setScope` → `sync_detached_scope` is its one authority, for every
    //     kind of scope change; this worker thread used to run the same sync
    //     unordered against it, and a stale run could park the active scope's
    //     popout (or, on Wayland, un-park another scope's over it).

    // 5. Restore standalone project apps — a window's job (OS apps on this
    //    machine), so their list is read here, not in `switch_session`.
    if let Some(next_id) = project_id {
        let next_open_apps = terminal_service::load_open_apps(next_id);
        restore_service::restore_project_apps(win_registry, &next_open_apps, next_id);
    }

    // 6. Show next project-owned windows (including freshly restored ones).
    {
        let next_wids = {
            let wins = win_registry.lock_ok();
            window_service::project_window_ids(&wins.windows, project_id)
        };
        let backend = workspace.lock_ok().backend();
        window_service::show_windows(&*backend, &next_wids);
    }
}

// ── Helpers ───────────────────────────────────────────────────────────────

/// Load just the side-panel subfolder for a project from its session file.
/// Used to restore the panel view at startup, before any project switch occurs.
pub fn load_side_panel_folder(local_file: &str) -> Option<String> {
    load_file_tab_session(local_file).1
}

/// Persist the side-panel subfolder for a project, preserving any other
/// fields already stored in `.tabtivity/sessions/filetabs.json`. Lets the active
/// project's panel view survive a restart even without a project switch.
pub fn save_side_panel_folder(local_file: &str, folder: Option<String>) -> Result<(), String> {
    let Some(path) = app_sessions_dir(local_file).map(|dir| dir.join("filetabs.json")) else {
        return Err("cannot resolve project sessions directory".into());
    };
    // A session file that does not parse (corrupt, or a newer build's), or is
    // a link or FIFO, is an error and stays as it is — never a default whose
    // empty tab list would replace the stored file tabs.
    let mut session: FileTabSession = storage::read_tree_json(&path)?.unwrap_or_default();
    // Already what is stored (a restore handing the folder back, a re-click):
    // no write into the project folder for it.
    if session.side_panel_folder == folder {
        return Ok(());
    }
    session.side_panel_folder = folder;
    let (_, sessions_dir) = terminal_service::open_app_sessions_dirs(local_file)?;
    storage::write_json_in(&sessions_dir, "filetabs.json", &session)
}

/// Load file tabs and side-panel folder from `.tabtivity/sessions/filetabs.json`.
/// Returns (file_tabs, side_panel_folder).
fn load_file_tab_session(local_file: &str) -> (Vec<serde_json::Value>, Option<String>) {
    if let Some(sessions_dir) = app_sessions_dir(local_file) {
        // Never waited on: a FIFO here would hang the startup restore.
        if let Ok(Some(session)) = storage::read_tree_json::<FileTabSession>(&sessions_dir.join("filetabs.json")) {
            return (session.file_tabs, session.side_panel_folder);
        }
    }
    (vec![], None)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A project dir with a `project.json` in it, the shape every helper here
    /// is keyed by.
    fn project_file(dir: &tempfile::TempDir) -> String {
        dir.path().join("project.json").to_string_lossy().into_owned()
    }

    fn filetabs_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
        dir.path().join(concat!(".", crate::app_slug!())).join("sessions").join("filetabs.json")
    }

    /// The frontend's switch payload can be as small as `{}` — every field has
    /// a default — its keys are camelCase, and the keys an older client still
    /// sends (dropped from the struct) are ignored rather than refused.
    #[test]
    fn a_previous_snapshot_deserializes_from_an_empty_object_and_camel_case_keys() {
        let empty: PreviousProjectSnapshot = serde_json::from_str("{}").unwrap();
        // project-tree-read: ok — the frontend's switch snapshot, not project.json.
        assert!(empty.tab_layout.is_empty());
        assert_eq!(empty.active_tab_index, 0);
        assert!(empty.tab_groups.is_none() && empty.workspace_version.is_none());

        let full: PreviousProjectSnapshot = serde_json::from_str(
            r#"{"activeTabIndex":2,"workspaceVersion":7,"flushSecs":12.5,"sidePanelFolder":"src",
                "fileTabs":[{"p":1}],"activeLayoutMetadata":{"name":"x"}}"#,
        )
        .unwrap();
        assert_eq!(full.active_tab_index, 2);
        assert_eq!(full.workspace_version, Some(7));
    }

    /// The event names the project and its folder, camelCased, and nothing of
    /// the tab layout.
    #[test]
    fn the_switched_event_carries_the_project_and_its_side_panel_folder_only() {
        let payload = ProjectRuntimeSwitchedPayload {
            project_id: Some("p-1".into()),
            side_panel_folder: Some("src".into()),
        };
        assert_eq!(
            serde_json::to_value(&payload).unwrap(),
            serde_json::json!({"projectId": "p-1", "sidePanelFolder": "src"}),
        );
    }

    /// No session file yet: the panel folder is simply unknown, and saving one
    /// creates `.tabtivity/sessions/filetabs.json` beside the project file.
    #[test]
    fn the_side_panel_folder_round_trips_through_filetabs_json() {
        let dir = tempfile::tempdir().unwrap();
        let local = project_file(&dir);
        assert_eq!(load_side_panel_folder(&local), None);
        assert!(!filetabs_path(&dir).exists());

        save_side_panel_folder(&local, Some("src/components".into())).unwrap();
        assert!(filetabs_path(&dir).exists());
        assert_eq!(load_side_panel_folder(&local).as_deref(), Some("src/components"));

        save_side_panel_folder(&local, None).unwrap();
        assert_eq!(load_side_panel_folder(&local), None);
        let raw = std::fs::read_to_string(filetabs_path(&dir)).unwrap();
        assert!(!raw.contains("sidePanelFolder"), "cleared means absent: {raw}");
    }

    /// Saving the folder is a merge: the file tabs already stored, and any key
    /// a newer build wrote, stay exactly as they were.
    #[test]
    fn saving_the_side_panel_folder_preserves_the_other_fields() {
        let dir = tempfile::tempdir().unwrap();
        let local = project_file(&dir);
        std::fs::create_dir_all(filetabs_path(&dir).parent().unwrap()).unwrap();
        std::fs::write(
            filetabs_path(&dir),
            r#"{"fileTabs":[{"path":"README.md"}],"sidePanelFolder":"docs","futureKey":true}"#,
        )
        .unwrap();

        save_side_panel_folder(&local, Some("src".into())).unwrap();
        let raw: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(filetabs_path(&dir)).unwrap()).unwrap();
        assert_eq!(raw["sidePanelFolder"], "src");
        assert_eq!(raw["fileTabs"][0]["path"], "README.md");
        assert_eq!(raw["futureKey"], true);
        let (tabs, folder) = load_file_tab_session(&local);
        assert_eq!(tabs.len(), 1);
        assert_eq!(folder.as_deref(), Some("src"));
    }

    /// A session file that does not parse keeps its bytes (and the file tabs in
    /// them): saving the folder fails instead of replacing it with a default.
    #[test]
    fn saving_the_side_panel_folder_never_replaces_an_unreadable_session_file() {
        let dir = tempfile::tempdir().unwrap();
        let local = project_file(&dir);
        std::fs::create_dir_all(filetabs_path(&dir).parent().unwrap()).unwrap();
        let unreadable = r#"{"fileTabs":[{"path":"README.md"}],"sidePanelFolder":7}"#;
        std::fs::write(filetabs_path(&dir), unreadable).unwrap();

        assert!(save_side_panel_folder(&local, Some("src".into())).is_err());
        assert_eq!(std::fs::read_to_string(filetabs_path(&dir)).unwrap(), unreadable);
    }

    /// A file from before the panel was renamed still yields its folder, and
    /// the first save rewrites it under the new key only.
    #[test]
    fn a_legacy_right_panel_key_is_read_once_and_rewritten_as_side_panel() {
        let dir = tempfile::tempdir().unwrap();
        let local = project_file(&dir);
        std::fs::create_dir_all(filetabs_path(&dir).parent().unwrap()).unwrap();
        std::fs::write(filetabs_path(&dir), r#"{"fileTabs":[],"rightPanelFolder":"old"}"#).unwrap();
        assert_eq!(load_side_panel_folder(&local).as_deref(), Some("old"));

        save_side_panel_folder(&local, Some("new".into())).unwrap();
        let raw = std::fs::read_to_string(filetabs_path(&dir)).unwrap();
        assert!(raw.contains("\"sidePanelFolder\": \"new\""), "{raw}");
        assert!(!raw.contains("rightPanelFolder"), "{raw}");
    }

    /// A corrupt session file reads as "no tabs, no folder" rather than
    /// failing the switch, and a project file with no parent cannot be saved.
    #[test]
    fn a_corrupt_session_file_reads_as_empty_and_a_rootless_path_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let local = project_file(&dir);
        std::fs::create_dir_all(filetabs_path(&dir).parent().unwrap()).unwrap();
        std::fs::write(filetabs_path(&dir), "{not json").unwrap();
        assert_eq!(load_file_tab_session(&local), (vec![], None));
        assert!(save_side_panel_folder("", Some("x".into())).is_err());
    }

    /// Saving the folder that is already stored leaves the file untouched — a
    /// restore or a re-click must not touch the project tree.
    #[test]
    fn saving_the_stored_side_panel_folder_again_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let local = project_file(&dir);
        // Nothing stored and nothing to store: no file is made for it.
        save_side_panel_folder(&local, None).unwrap();
        assert!(!filetabs_path(&dir).exists());

        std::fs::create_dir_all(filetabs_path(&dir).parent().unwrap()).unwrap();
        // Compact on purpose: a rewrite would pretty-print it.
        let stored = r#"{"fileTabs":[],"sidePanelFolder":"src"}"#;
        std::fs::write(filetabs_path(&dir), stored).unwrap();
        save_side_panel_folder(&local, Some("src".into())).unwrap();
        assert_eq!(std::fs::read_to_string(filetabs_path(&dir)).unwrap(), stored);
    }

    /// The tree is attacker-controlled: a committed `.tabtivity -> elsewhere`
    /// link must not get `filetabs.json` written where it points, and a linked
    /// `filetabs.json` is not written through.
    #[cfg(unix)]
    #[test]
    fn saving_the_side_panel_folder_never_writes_through_a_linked_app_dir() {
        let dir = tempfile::tempdir().unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), dir.path().join(crate::brand::PROJECT_DIR)).unwrap();
        let local = project_file(&dir);
        assert!(save_side_panel_folder(&local, Some("src".into())).is_err());
        assert_eq!(std::fs::read_dir(elsewhere.path()).unwrap().count(), 0, "nothing lands where the link points");

        let dir = tempfile::tempdir().unwrap();
        let victim = elsewhere.path().join("victim");
        std::fs::write(&victim, "precious\n").unwrap();
        std::fs::create_dir_all(filetabs_path(&dir).parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&victim, filetabs_path(&dir)).unwrap();
        assert!(save_side_panel_folder(&project_file(&dir), Some("src".into())).is_err());
        assert_eq!(std::fs::read_to_string(&victim).unwrap(), "precious\n");
    }
}
