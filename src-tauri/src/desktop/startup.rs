//! The two halves of the window's launch: what must happen before Tauri
//! exists ([`prepare_process`]) and Tauri's `setup` hook ([`setup`]). The order
//! inside each is load-bearing; the comments say where.

use std::sync::Arc;

use app_core::sync::LockExt;

#[cfg(any(target_os = "linux", target_os = "windows"))]
use super::webview_crash::install_webview_crash_reporter;
#[cfg(target_os = "linux")]
use super::window::install_scrollbar_theme;
#[cfg(target_os = "macos")]
use super::window::prevent_app_nap;
use super::window::{create_main_window, restore_main_window};
use crate::commands::apps::WindowRegistryState;
use crate::commands::workspace::WorkspaceStateArc;
use crate::crash_log::{crash_log_append, install_crash_logger, BUILD_COMMIT};
use crate::{commands, platform, services, storage, tauri_host};

/// Everything `run()` does before the Tauri context exists: the environment
/// WebKit reads, the process limits, the state dir, the crash logger.
pub(crate) fn prepare_process() {
    // WebKit's DMA-BUF renderer SIGBUSed inside Mesa (2026-06-11, Mesa 26.0.3:
    // renderer died, window froze) and later dropped PDF content. That loss was
    // traced to the GPU-accelerated 2D canvas, which every webview now has off
    // (`webkit_tuning_plugin`); see docs/pdf_gpu_rendering_check_plan.md and
    // docs/done/gpu_compositing_plan.md. So the renderer stays off by default, on
    // only with the experimental `gpu_compositing` setting, and an inherited
    // value is always the user's. Read here, before GTK/WebKit init and before
    // any thread exists (`set_var`). A missing or unreadable file means off.
    #[cfg(target_os = "linux")]
    {
        use services::webkit_video::DMABUF_RENDERER_VAR;
        let gpu = storage::load_settings().is_some_and(|s| s.gpu_compositing());
        let inherited = std::env::var_os(DMABUF_RENDERER_VAR);
        services::webkit_gpu::record_start(services::webkit_gpu::paint_path(inherited.as_deref(), gpu));
        if services::webkit_gpu::should_disable_dmabuf(inherited.as_deref(), gpu) {
            std::env::set_var(DMABUF_RENDERER_VAR, "1");
        }
    }

    // With that renderer off the page paints on the CPU, so a GPU video
    // decoder's frames never reach the screen: the media viewer played with no
    // picture. Demote GPU decoders for this process. See `services::webkit_video`.
    #[cfg(target_os = "linux")]
    services::webkit_video::install();

    // WebKit's AT-SPI bridge aborts the web process on a stale text offset, and
    // Tabtivity's constantly rewriting UI produces those by the second whenever a
    // screen reader is attached (2026-09-17: two renderer SIGABRTs, both taking
    // the window's tabs with them). Opt out before the first webview is built;
    // `TABTIVITY_ENABLE_A11Y=1` keeps the bridge. See `services::webkit_a11y`.
    #[cfg(target_os = "linux")]
    services::webkit_a11y::install();

    // The main thread and every webview renderer's main thread ask rtkit for
    // nice -10, so the compile and test jobs agent tabs start cannot starve
    // typing (2026-10-01: 48 ms median / 440 ms worst to reach the renderer's
    // JS at load 121). Best effort; see `services::ui_priority`.
    #[cfg(target_os = "linux")]
    services::ui_priority::install();

    // The session's 1024 open files ran out under many agent tabs, and a
    // renderer reload then aborted inside GLib (2026-11-09). See
    // `services::fd_limit`.
    if let Some((old, new)) = services::fd_limit::raise_soft_limit() {
        eprintln!("fd_limit: open-file soft limit {old} -> {new}");
    }

    services::brand_migration::hits::install();
    // Before anything creates or opens the state dir, and before the webview
    // context exists: what an older build wrote under the app's old name moves
    // to the current one (`services::brand_migration`). Returns at once while
    // the name is unchanged.
    services::brand_migration::run_at_launch();

    // First, so nothing below creates the state dir with the umask's mode.
    storage::ensure_private_state_dir();

    // Before the logger appends this run's `=== STARTED … ===` line, so the cap
    // is enforced against what previous runs left rather than a moment later.
    services::state_gc::cap_crash_log();
    install_crash_logger();
    // Reports runs that died with nothing logged, then keeps this one's beat.
    services::run_heartbeat::start(storage::state_dir(), BUILD_COMMIT, crash_log_append);
}

/// Tauri's `setup` hook: the main window, the background services, and last
/// the window's placement, which shows it.
pub(crate) fn setup(
    _app: &mut tauri::App,
    core_state: app_core::CoreState,
    mobile_desktop: commands::mobile_control::MobileDesktopState,
    usage_watch: services::usage_stats::UsageWatchState,
) -> Result<(), Box<dyn std::error::Error>> {
    // The main window is built here, not by Tauri from the config,
    // so it gets the new-window gate (`create_main_window`). Before
    // anything below looks it up.
    #[cfg(target_os = "macos")]
    platform::macos_window::disable_automatic_tabbing();
    // Before the first window, so it hooks that one too.
    #[cfg(target_os = "windows")]
    _app.handle().plugin(platform::windows_drag::plugin())?;
    create_main_window(_app)?;
    #[cfg(target_os = "macos")]
    prevent_app_nap();
    #[cfg(target_os = "macos")]
    commands::dropped_files::watch_drops(_app.handle());
    // First: converted commands and services read their `CoreCtx`
    // from here, and `rt::spawn` needs Tauri's runtime installed.
    let core = tauri_host::install(_app.handle(), core_state);
    commands::mobile_control::start_desktop_bridge(core.clone(), mobile_desktop.clone());
    // The Mobile host's lifetime is the app's: `RunEvent::Exit` stops
    // it, so an enabled configuration has to bring it back here rather
    // than waiting for the next login. Off the main thread, bounded,
    // and a no-op when Mobile is off or the host is already up.
    commands::mobile_control::start_host_on_launch();
    // Projects an older build worked in: bring what the app keeps
    // inside each one to the current names, off the main thread.
    // Returns at once while the name is unchanged.
    services::brand_migration::project::sweep_at_launch();
    // An older build's plaintext git token → the keyring, off the main
    // thread (a keyring prompt may block). Kept in place on failure.
    std::thread::spawn(|| {
        if let Err(e) = services::git_hosting::migrate_legacy_token() {
            eprintln!("git hosting: the old access token stays in settings.json for now: {e}");
        }
    });
    // The root console's MCP endpoint (`services::root_mcp`): loopback,
    // token minted here per run, handed only to root-scope agent tabs.
    commands::root_mcp::start(core.clone());
    // Once a day per installed agent CLI, its registry's newest release
    // (`commands::agents::start_daily_update_check`): the Models & agents
    // menu and a new tab of the CLI say when one is out.
    commands::agents::start_daily_update_check(core.clone());
    // Windows: installer entries in the user's own PATH go again.
    services::install_user_path::clean_at_launch();
    // The provider API proxy (`services::api_proxy`): loopback, holds
    // the stored API keys so a keyed agent tab gets only a token.
    services::api_proxy::start();
    // Claude's trace-span receiver (experimental, `services::claude_otel`):
    // only this window process may run it; it starts with the first
    // launch that needs it, and only while the flag is on.
    services::claude_otel::allow_receiver();
    // A SIGTERM/SIGINT (the dev launcher's Ctrl+C, a `kill`, a session
    // logout) used to end the process with none of the teardown the
    // window's × runs: PTY subtrees, local tmux sessions, the Mobile
    // host, containers, VMs and tunnels all outlived it. Route the
    // signal into the ordinary exit instead, so `RunEvent::Exit` runs
    // the same cleanup for every clean exit. `AppHandle::exit` from a
    // runtime thread goes through the event-loop proxy, which is what
    // makes the exit events deliverable at all. Unix only: Windows has
    // no such signals, and needs no bridge for the session-end case —
    // tao's hidden top-level window receives `WM_ENDSESSION` at logoff
    // or shutdown and ends the loop, which Tauri delivers as
    // `RunEvent::Exit`, so the same teardown runs there already. (A
    // console close only exists in the debug build's console.)
    #[cfg(unix)]
    {
        let handle = _app.handle().clone();
        tauri::async_runtime::spawn(async move {
            use tokio::signal::unix::{signal, SignalKind};
            let (Ok(mut term), Ok(mut int)) = (
                signal(SignalKind::terminate()),
                signal(SignalKind::interrupt()),
            ) else {
                return;
            };
            let name = tokio::select! {
                _ = term.recv() => "SIGTERM",
                _ = int.recv() => "SIGINT",
            };
            crash_log_append(&format!("=== {name} received {}: quitting ===", storage::iso_now()));
            handle.exit(0);
        });
    }
    // Announce window-registry mutations made outside a frontend command
    // (a launched app exiting) so every window's Apps view refreshes.
    {
        use tauri::{Emitter, Manager};
        let handle = _app.handle().clone();
        _app.state::<WindowRegistryState>().lock_ok().notify =
            Some(Arc::new(move |project_id: Option<String>| {
                let _ = handle.emit(
                    "app-windows-changed",
                    serde_json::json!({ "project_id": project_id }),
                );
            }));
    }
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    install_webview_crash_reporter(_app);
    // Recolor WebKitGTK's native in-content scrollbars (page CSS can't —
    // `scrollbar-color` is ignored on this build). Runs on the GTK main
    // thread, which `setup` is, after GTK is initialized.
    #[cfg(target_os = "linux")]
    install_scrollbar_theme();
    // Record the MAIN window's X11 id so the workspace backend can
    // STRUCTURALLY refuse to ever park it (#42 detached-subwindow
    // parkable override). Resolved off-thread so a slow compositor never
    // blocks startup; the main window has a stable title from
    // tauri.conf.json so `find_window_for_title` finds it.
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        let workspace = _app.state::<WorkspaceStateArc>().inner().clone();
        std::thread::spawn(move || {
            if let Some(id) = platform::x11::find_window_for_title(crate::brand::DISPLAY, 30) {
                workspace.lock_ok().backend.set_main_window_id(id);
            }
        });
    }
    // Windows: the HWND is known synchronously from Tauri, so no off-thread
    // title scan is needed. Binding the main-window id arms the structural
    // guard so the override can never park the main window (defense-in-depth
    // on top of the self_pid protection that already shields it).
    #[cfg(target_os = "windows")]
    {
        use tauri::Manager;
        let workspace = _app.state::<WorkspaceStateArc>().inner().clone();
        if let Some(hwnd) = _app.get_webview_window("main").and_then(|w| w.hwnd().ok()) {
            let id = hwnd.0 as usize as u64;
            workspace.lock_ok().backend.set_main_window_id(id);
            // Add the WS_MAXIMIZEBOX/WS_THICKFRAME styles a borderless wry
            // window lacks, so dragging the header against a screen edge
            // triggers the native Aero Snap (top → maximize, sides → half).
            platform::windows::enable_aero_snap(id);
        }
    }
    // macOS: bind the MAIN window's CGWindowID (== NSWindow.windowNumber)
    // for the structural parkable guard, like the Windows arm above.
    // `ns_window()` must be used on the main thread, which setup is.
    #[cfg(target_os = "macos")]
    {
        use tauri::Manager;
        let workspace = _app.state::<WorkspaceStateArc>().inner().clone();
        if let Some(id) = _app
            .get_webview_window("main")
            .and_then(|w| w.ns_window().ok())
            .and_then(platform::macos::ns_window_id)
        {
            workspace.lock_ok().backend.set_main_window_id(id);
        }
    }
    // #240: watch for the display arrangement changing and re-fit every
    // detached popout onto a screen that still exists. Undocking from an
    // external monitor otherwise leaves a borderless popout larger than
    // the laptop panel, with its title bar and resize edges off-screen.
    commands::subwindow::spawn_monitor_watcher(_app.handle().clone());
    // Native Wayland: each popout's screen is kept current as it
    // settles or the user moves it, for a restart after a signal.
    commands::subwindow::spawn_screen_tracker(_app.handle().clone());
    // Relay the turn state the agents' own hooks record per tab
    // (working / decision / done) to the window's activity store.
    services::agent_turn::start(tauri_host::system_ctx(_app.handle()));
    // Per-turn checkpoints announce a finished snapshot as `checkpoint-added`.
    services::checkpoints::start(tauri_host::system_ctx(_app.handle()));
    {
        // The Reader's transcript watches (`services::transcript_watch`)
        // announce a change as `transcript-changed` with the watch id.
        let ctx = tauri_host::system_ctx(_app.handle());
        services::transcript_watch::install(move |id| {
            ctx.emit("transcript-changed", id);
        });
    }
    // Install the global Claude SessionStart hook so Tabtivity can follow a
    // tab's live session id across `/clear` (see services::agent_session).
    if let Err(e) = services::agent_bin::install() {
        eprintln!("agent_bin: install commands: {e}");
    }
    if let Err(e) = services::agent_session::install_session_start_hook() {
        eprintln!("agent_session: install SessionStart hook: {e}");
    }
    // Bring legacy `projects.json` entries (written by older Tabtivity
    // versions) up to the current shape and refresh their scaffold, then
    // persist. Off-thread so file I/O never blocks startup; additive and
    // idempotent, so a race with the frontend's first load is benign.
    std::thread::spawn(|| {
        commands::projects::migrate_legacy_projects();
    });
    // One-shot: adopt every existing project's tab layout / `open_apps`
    // out of its project tree and into `<state_dir>/sessions/<id>/`.
    // Synchronous on purpose — it must complete before the frontend's
    // first `load_tab_session`, or a pre-existing project comes up with
    // no tabs and the debounced autosave then persists that emptiness.
    // Cheap: one small file per project, and it no-ops after the first
    // run. See `services::terminal_service::migrate_project_sessions_once`.
    services::terminal_service::migrate_project_sessions_once();
    commands::projects::migrate_panel_prefs_once();
    // A previous run's per-scope stage (private launcher dirs, Seatbelt
    // profiles) is wiped BEFORE the window can restore a tab, so no
    // fenced spawn can race it.
    services::sandbox::clear_stage();
    // Package caches the last run found too big or unused leave the agent
    // homes: a rename each, before a restored tab can start an agent there.
    services::agent_cache::start();
    // The per-CLI login store (`services::agent_auth`): adopt the
    // Claude mirror an older Tabtivity kept, then keep every agent home's
    // links in step with the store. One detached thread; dies with
    // the process.
    services::agent_install::migrate_legacy_stores();
    // Once, at the first start with per-scope homes: this computer's
    // logins and its ~/.claude, ~/.codex, ~/.gemini config, so no
    // agent comes back signed out or without its instructions — for an
    // install that ran before. A fresh install is asked first, on a
    // page of the first-run wizard, and nothing is copied until it
    // answers (`services::agent_import_offer`). Before the keeper and
    // before any tab can spawn.
    // First, drop the login paths that stopped being shared (dotenv
    // files, Cline's provider config) from the store and the Host
    // home, so neither the import nor the keeper sees them again.
    services::agent_auth::retire_shared_paths();
    // Login files that fail their CLI's content check (OpenCode's
    // `wellknown` entries) go aside, before the import and the keeper.
    services::agent_auth::sweep_unadmissible();
    services::agent_import_offer::startup();
    services::agent_auth::start();
    // Moves a fenced Copilot's `/login` token out of its private config
    // into the keyring, for every later fenced Copilot tab (the fence
    // hides the keyring Copilot would use, and macOS's follows the
    // scope's home). Not on Windows, which has no fence.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    services::copilot_auth::start();
    // Remove project containers a previous run left behind (a crash
    // skips the exit teardown). Off-thread: docker may be slow or
    // absent, and neither may block startup.
    std::thread::spawn(services::sandbox::sweep_orphans);
    // The npm caches the agent homes filled before they shared one.
    // Off-thread: gigabytes may go.
    #[cfg(windows)]
    std::thread::spawn(services::npm_cache::adopt_home_caches);
    // The packages installers downloaded and nothing reads again. Off-thread:
    // gigabytes of small files the first time.
    std::thread::spawn(services::install_cache::clear);
    // The downloads of updates that are installed, and the AppImage this one
    // replaced.
    std::thread::spawn(services::app_update::sweep_after_start);
    // Reap project VMs a previous (crashed) run left behind, by
    // pidfile — a VM's lifetime is its app session, so anything alive
    // at startup is an orphan (`docs/vm_projects_plan.md`). Off-thread,
    // same posture as the container sweep above.
    std::thread::spawn(services::vm::sweep_orphans);
    // Unlink ssh ControlMaster sockets a previous run left behind. The
    // master is killed by signal rather than `ssh -O exit`, so the socket
    // outlives it — and a stale one makes OpenSSH disable multiplexing for
    // that target, quietly turning every later channel into its own login.
    // Off-thread: one cheap local `ssh -O check` per file.
    std::thread::spawn(services::ssh_exec::sweep_stale_control_sockets);
    // Remove askpass shims a previous run left behind. Same posture as
    // the socket sweep above and for the same reason: the `Askpass`
    // guard deletes its own file, so anything still there belongs to a
    // process that died before it could. Off-thread — one `kill(pid, 0)`
    // per file, and the directory can hold thousands.
    std::thread::spawn(services::ssh_common::sweep_stale_askpass);
    // Delete what has sat in the phone's drop boxes past its keep
    // (outbox 30 days, project inbox 90) — nothing else prunes them.
    // Now, then hourly, on a thread of its own (the server daemon
    // starts its own from the host).
    services::mobile_control::drop_sweep::start(storage::state_dir());
    // Re-adopt OpenVPN tunnels a previous run left running (a crash, an OOM
    // kill, a refused quit-time prompt): the daemon runs as root and outlives
    // the app, still rerouting the machine, but the live-tunnel registries are
    // in-memory and start empty — so without this the VPN lamp reads grey while
    // the machines are in fact reachable through the still-up tunnel. Off-thread
    // (a few pidfile stats); additive and idempotent, so racing the frontend's
    // first `openvpn_active` refresh is benign.
    #[cfg(any(target_os = "linux", target_os = "windows", target_os = "macos"))]
    std::thread::spawn(services::openvpn::adopt_orphans);
    // Start the background per-project SSH-link traffic sampler so each
    // remote project's daily/monthly/overall usage accrues even when its
    // Network Traffic tab is closed (see services::net_usage). No-op on
    // non-Linux.
    {
        use tauri::Manager;
        let pool = _app
            .state::<services::remote::RemotePoolState>()
            .inner()
            .clone();
        services::net_usage::start(pool);
    }
    // Periodically fold the file-churn the watcher has seen into
    // `usage_stats.json` (see services::usage_stats). The watcher itself is
    // attached on project activation, via `usage_watch_project`.
    services::usage_stats::start(usage_watch);
    // Place the main window where it was last closed and MAKE IT VISIBLE.
    // Must stay last in `setup`: the window is created hidden (see
    // `restore_main_window`), so anything that returns early before this
    // leaves Tabtivity running with no window on screen.
    restore_main_window(_app);
    Ok(())
}
