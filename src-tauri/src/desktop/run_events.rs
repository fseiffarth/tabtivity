//! What the app does on Tauri's run events: the cleanup of a destroyed window
//! and the quit teardown, in the order it must run.

use app_core::sync::LockExt;

use crate::commands::apps::WindowRegistryState;
use crate::commands::terminal::RegistryState;
use crate::crash_log::{crash_log_append, QUIT_STARTED};
#[cfg(target_os = "macos")]
use crate::platform;
use crate::{commands, services, storage, tauri_host};

/// The run loop's one event handler (`run()` in `lib.rs`).
pub(crate) fn on_run_event(_app: &tauri::AppHandle, event: tauri::RunEvent) {
    // Every window minimised: a Dock click does nothing by itself.
    #[cfg(target_os = "macos")]
    if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = event {
        platform::macos_window::reveal_main(_app);
    }
    // A detached popout can die WITHOUT going through `attach_subwindow`
    // (seed-timeout self-destroy, last-tab close, the WM-close safety
    // net in DetachedApp). Free its registry footprint — display number
    // ("Tabtivity win-N"), TrackedWindow, parkable override — here, the one
    // choke point every destruction passes, so freed numbers get reused
    // and a lone popout is always "win-1". The dock-back path fires this
    // after `attach_subwindow` already freed; the release is idempotent.
    if let tauri::RunEvent::WindowEvent {
        label,
        event: tauri::WindowEvent::Destroyed,
        ..
    } = &event
    {
        use tauri::{Emitter, Manager};
        // The main window going away must take every other Tabtivity window
        // with it. Popouts, the deck presenter and live browser pages are
        // siblings of `main` in this process, not children of it, so
        // nothing closes them on their own: they would strand on screen
        // and — since Tauri exits only on the LAST window — keep a
        // windowless Tabtivity running behind them. The shell's own
        // `shutdownDetachedWindows` already tears popouts down (before
        // `destroy()`, so their bounds are persisted first); this is the
        // net under it, for the windows it does not cover and for the
        // quits it never runs on (hung/crashed renderer, WM kill).
        if label == services::window_service::MAIN_WINDOW_LABEL {
            let open: Vec<String> = _app.webview_windows().into_keys().collect();
            for other in services::window_service::windows_closed_with_main(
                open.iter().map(String::as_str),
            ) {
                if let Some(win) = _app.get_webview_window(&other) {
                    if let Err(e) = win.destroy() {
                        eprintln!("close with main: destroy {other}: {e}");
                    }
                }
            }
        }
        // Group B #238: every teardown of a secondary window uses
        // `destroy()`, which runs no renderer cleanup — so its panes
        // never call `pty_remove_view` and the output router keeps a
        // `visible: true` viewer under a dead window's uuid. The PTY
        // then streams over IPC for the rest of the session, for every
        // tab that ever lived in that window. Drop the whole window's
        // registrations here, the one choke point every death passes.
        // Not limited to popouts: the presenter and live browser
        // windows are destroyed the same way.
        if label != services::window_service::MAIN_WINDOW_LABEL {
            crate::terminal::route_drop_window_views(label);
        }
        // A mic whose window is gone has nothing left to show it is on.
        services::voice::stop_for_window(&tauri_host::system_ctx(_app), label);
        // A presentation ending (or a deck's audience window closing
        // under a PDF one) changes what the privacy curtains cover.
        if label.starts_with("present-") {
            commands::presenter::on_presenter_destroyed(_app, label);
            commands::presenter::announce_presenting(_app, Some(label));
        }
        if label.starts_with("detached-") {
            // Guard against a same-label window already re-created
            // (rapid destroy → re-detach): only clean up when no live
            // window holds the label, else we'd free the NEW window's
            // number while it is still on screen.
            if _app.get_webview_window(label).is_none() {
                let reg = _app.state::<WindowRegistryState>();
                // A Wayland scope-out retire is an intended close whose
                // record stays for the respawn: released, not reported.
                let (wid, report) = commands::subwindow::on_detached_destroyed(
                    &mut reg.lock_ok(),
                    label,
                );
                if let Some(wid) = wid {
                    let ws = _app.state::<commands::workspace::WorkspaceStateArc>();
                    ws.lock_ok().backend.unset_parkable(wid);
                }
                // Group B #224: tell the frontend a popout died. A
                // legitimate teardown drops the store record BEFORE the
                // window goes, so the host finds none and does nothing;
                // a record still standing means the window died behind
                // the store's back (xkill, a renderer crash, the
                // seed-timeout self-destroy) — and without this its tabs
                // were stranded in a `detached: true` record with no
                // window, no dock-back path, their PTYs running hidden,
                // and the failure repeated at every launch.
                if report {
                    let _ = _app.emit(
                        "detached-window-destroyed",
                        serde_json::json!({ "label": label }),
                    );
                }
            }
        }
    }
    // The popouts are still on screen when an exit is asked for (a
    // SIGTERM, `pkill`, `app.exit`, the last window closing): the one
    // moment their screens can still be read. The window's own quit
    // has saved them through `detached_window_screens` by now.
    if let tauri::RunEvent::ExitRequested { .. } = event {
        commands::subwindow::remember_screens_at_exit(_app);
    }
    if let tauri::RunEvent::Exit = event {
        use tauri::Manager;
        QUIT_STARTED.store(true, std::sync::atomic::Ordering::SeqCst);
        crash_log_append(&format!("=== QUIT {} ===", storage::iso_now()));
        services::run_heartbeat::quitting();
        // Saves the window sent on its way out are still queued on the
        // ordered worker; let them land before anything is torn down.
        commands::persist_lane::drain_at_exit();
        // Old-name lookups counted since the last write (nothing
        // while the app's name is unchanged).
        services::brand_migration::hits::flush();
        // Stop the Tabtivity Mobile host first: its lifetime is the app's
        // (started again at the next launch, see `setup`), and once the
        // desktop is gone it can neither create tabs nor reach the
        // sessions reaped below, so a host left running would only be a
        // listener with nothing behind it. Bounded (admin-socket
        // timeouts), best-effort, and a no-op when Mobile is off.
        tauri::async_runtime::block_on(commands::mobile_control::stop_host_for_exit());
        // The workspace backend: parked windows back to desktop 0 and
        // the desktop's workspace settings (Cinnamon, GNOME) restored.
        // Its `Drop` would do the same, but Tauri never drops managed
        // state at exit (tao ends in `process::exit`), so without this
        // call nothing was ever restored. Idempotent; quick (a few
        // `gsettings` calls), so before the long teardowns below.
        if let Err(e) = _app
            .state::<commands::workspace::WorkspaceStateArc>()
            .lock_ok()
            .backend
            .cleanup()
        {
            eprintln!("workspace backend: quit cleanup: {e}");
        }
        // The root MCP listener: stop accepting, drain in-flight
        // workers briefly, and drop every per-tab calendar copy so
        // nothing of the endpoint outlives the quit.
        commands::root_mcp::stop_for_exit();
        // The API proxy: revoke every token, stop accepting, drain the
        // streams in flight briefly. Before the PTY teardown below, so
        // its tab-gone hooks find nothing left to sweep.
        services::api_proxy::stop_for_exit();
        // Claude's trace-span receiver (experimental): stop accepting,
        // end its tokens, write its ledger.
        services::claude_otel::stop_for_exit();
        // The local lane of every tab with Cut network on: close and
        // remove its sockets, so none outlives the quit.
        #[cfg(unix)]
        services::local_lane::stop_for_exit();
        // The microphone, whisper and any speech: nothing of the
        // voice outlives the quit (bounded at half a second).
        services::voice::stop_for_exit();
        // Abort every terminal's process subtree so no inner process (a
        // dev server, a build, a training run) outlives Tabtivity. Runs
        // before the container teardown below, since a containerized
        // tab's in-container process is TERMed via its still-live
        // container. Dropping the registry alone would kill only the
        // shell leaders and orphan everything they spawned.
        _app.state::<RegistryState>().lock_ok().kill_all();
        // Every port forward a remote tab's server link opened
        // (`ssh -O cancel`): a master kept alive by ControlPersist
        // must not keep a local port bound once the app is gone.
        // Before the pooled connections below, which the cancel needs.
        services::port_forward::close_all();
        // The local tmux servers those PTYs were clients of survive the
        // clients by design (that is what makes a crash resumable), so a
        // clean quit ends Tabtivity's own sessions explicitly. The window's
        // close handler already does this before `destroy()`; repeating
        // it here is what covers the exits that never run frontend code
        // — the dev launcher's Ctrl+C (SIGINT/SIGTERM → `app.exit`),
        // an `app.exit()` from the backend. Idempotent: a second pass
        // finds no server and returns.
        let mux = services::session_mux::mux();
        if mux.holds_sessions() {
            if let Err(e) = mux.kill_app_sessions() {
                eprintln!("session_mux: quit reap: {e}");
            }
        }
        // Stop the Ollama server *this run started* — the spawned
        // `ollama serve` (with the runner child holding the weights) or
        // the systemd unit that was inactive until Tabtivity asked for it.
        // A server that was already running, or one on another machine,
        // is deliberately left alone: Ollama is a machine service as
        // often as it is a Tabtivity detail.
        commands::ollama::shutdown_owned_server();
        // The runtimes besides Ollama this run started (llama-server,
        // Lemonade processes with their subtrees; LM Studio's server and,
        // if this run brought it up, its daemon). One this app only used
        // is not in the list and is left alone.
        services::local_runtime::process::shutdown_all();
        commands::local_runtime::managed::shutdown();
        // A spreadsheet viewer's parse child (`services::sheet_reader`):
        // bounded by its own wall clock, ended here so none outlives
        // the quit.
        services::sheet_reader::kill_all_for_exit();
        // A read-only `git status` probe still running (the tabs lane's
        // changed-files read outlives its call): ended with its subtree.
        services::git_bounded::kill_all_for_exit();
        // A checkpoint snapshot in flight finishes (bounded); no new one starts.
        services::checkpoints::stop_for_exit();
        // The fenced Copilot language servers (one per consented project).
        tauri::async_runtime::block_on(commands::copilot::stop_all_for_exit());
        // Let the machine sleep again if a talk was on: the presenter's
        // own unmount never runs on an exit the frontend didn't drive.
        // Idempotent, and non-blocking on every OS (Windows only drops
        // the parked thread's sender — no join inside the shutdown
        // budget).
        let _ = commands::presenter::presenter_release_sleep();
        // Tear down any OpenVPN tunnels brought up for VPN-gated
        // remote projects so no privileged tunnel outlives the app.
        // Best-effort: a tunnel the close-path already asked about and was
        // told to leave up (`declined_configs`) is skipped here rather than
        // re-prompted with no window left to hold the dialog.
        services::openvpn::disconnect_all();
        // Remove every project container this run created — container
        // lifetime is the project session, never longer than the app.
        services::sandbox::down_all();
        // Shut down every project VM this run booted — VM lifetime is
        // the app session, like the containers above (ACPI powerdown
        // via QMP, escalating to a kill after a short grace).
        services::vm::down_all();
        // Tear down pooled SSH/SFTP connections. This ends the `ssh`
        // *clients* Tabtivity spawned; the ControlMaster behind them is a
        // separate backgrounded process (`ssh: … [mux]`, reparented to
        // init) that `ControlPersist` keeps for its idle window whatever
        // we do here, so it is deliberately left with its socket intact
        // rather than orphaned socketless — the next launch's
        // `sweep_stale_control_sockets` finds it still answering, keeps
        // it, and the first reconnect rides it with no re-auth.
        // Stop every auto-sync task first (cancel loops + drop watchers)
        // so none races the pool teardown below.
        let auto = _app
            .state::<services::sync_auto::AutoSyncState>()
            .inner()
            .clone();
        tauri::async_runtime::block_on(services::sync_auto::stop_all(&auto));
        // Stop every git-peer lockstep task (cancel poll loops + drop .git
        // watchers) before the pool teardown.
        let git_peer = _app
            .state::<services::git_peer::GitPeerRegistry>()
            .inner()
            .clone();
        tauri::async_runtime::block_on(services::git_peer::stop_all(&git_peer));
        let pool = _app
            .state::<services::remote::RemotePoolState>()
            .inner()
            .clone();
        tauri::async_runtime::block_on(services::remote::disconnect_all(&pool));
        // Last: the teardown finished, so this run ended cleanly.
        services::run_heartbeat::clear();
    }
}
