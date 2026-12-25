//! The main window and the rules every webview of the app is held to: its
//! creation behind the navigation and new-window gate, WebKit tuning, the
//! macOS permission refusal, the native scrollbar colours, and its placement
//! at launch.

use crate::{schema, services, storage};

/// The app origins this build's own pages load from (`services::nav_gate`):
/// the dev server's too, but only in a build that serves from it.
#[cfg(feature = "desktop")]
fn app_origins<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> services::nav_gate::AppOrigins {
    let dev = if tauri::is_dev() { app.config().build.dev_url.clone() } else { None };
    services::nav_gate::AppOrigins::for_build(cfg!(windows), dev.as_ref())
}

/// Decision D6: one gate on every webview's navigations, the config-created
/// `main` window included. App windows (`main`, `detached-*`, `present-*`,
/// `connect`, and any label nobody decided on) stay on the app origin;
/// live browser pages and print windows keep their own gates.
#[cfg(feature = "desktop")]
pub(crate) fn nav_gate_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use services::nav_gate::{gate_for, may_navigate, Gate};
    use tauri::Manager;
    tauri::plugin::Builder::new("nav-gate")
        .on_navigation(|webview, url| match gate_for(webview.label()) {
            Gate::Own => true,
            Gate::AppOrigin => {
                let allowed = may_navigate(url, &app_origins(webview.app_handle()));
                if !allowed {
                    eprintln!(
                        "nav-gate: refused a navigation of {} to {}://{}",
                        webview.label(),
                        url.scheme(),
                        url.host_str().unwrap_or("")
                    );
                }
                allowed
            }
        })
        .build()
}

/// WebKit's GPU-accelerated 2D canvas off on every webview, present and future
/// (the detached popout and the presenter included, which the per-window
/// `hook_webview_crash_reporter` never sees). With the DMA-BUF renderer on, that
/// canvas drops draw operations; with it off, the switch changes nothing. See
/// `services::webkit_gpu`.
#[cfg(feature = "desktop")]
pub(crate) fn webkit_tuning_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("webkit-tuning")
        .on_webview_ready(|webview| {
            #[cfg(target_os = "linux")]
            disable_canvas_acceleration(&webview);
            #[cfg(not(target_os = "linux"))]
            let _ = webview;
        })
        .build()
}

/// Set `WebKitSettings:enable-2d-canvas-acceleration` to false on one webview.
/// The property is WebKitGTK ≥ 2.46, and glib panics on an unknown property, so
/// an older WebKit is logged once and left as it is.
#[cfg(feature = "desktop")]
#[cfg(target_os = "linux")]
fn disable_canvas_acceleration<R: tauri::Runtime>(webview: &tauri::Webview<R>) {
    use gtk::glib::prelude::ObjectExt;
    use services::webkit_gpu::CANVAS_ACCEL_PROPERTY;
    use webkit2gtk::WebViewExt;

    static MISSING_LOGGED: std::sync::Once = std::sync::Once::new();
    let _ = webview.with_webview(|platform| {
        let Some(settings) = platform.inner().settings() else {
            return;
        };
        if settings.find_property(CANVAS_ACCEL_PROPERTY).is_some() {
            settings.set_property(CANVAS_ACCEL_PROPERTY, false);
        } else {
            MISSING_LOGGED.call_once(|| {
                eprintln!("webkit-tuning: this WebKitGTK has no {CANVAS_ACCEL_PROPERTY}; canvas acceleration left as is");
            });
        }
    });
}

/// The new-window handler every app window is built with (decision D6,
/// gap 38): a middle click, `target=_blank` or `window.open` never opens a
/// webview of the app's. A web page off the app origin goes to the system
/// browser the way `open_external_url` sends every external link; anything
/// else opens nowhere.
#[cfg(feature = "desktop")]
pub(crate) fn app_new_window<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    label: &str,
) -> impl Fn(tauri::Url, tauri::webview::NewWindowFeatures) -> tauri::webview::NewWindowResponse<R> + Send + 'static
{
    let label = label.to_string();
    move |url, _features| {
        if let services::nav_gate::NewWindow::External(target) =
            services::nav_gate::new_window(&url, &app_origins(&app))
        {
            // Never opened from here: the window that asked shows the exact
            // address and opens it only on the user's yes (`LinkOpenHost`,
            // `src/lib/externalLinks.ts`). A window with no host to ask opens
            // nothing.
            use tauri::Emitter;
            if let Err(e) = app.emit_to(label.as_str(), services::nav_gate::OPEN_REQUEST_EVENT, target) {
                eprintln!("nav-gate: {e}");
            }
        }
        tauri::webview::NewWindowResponse::Deny
    }
}

/// Build the `main` window from its `tauri.conf.json` entry (which says
/// `create: false`), so it carries [`app_new_window`]: a window Tauri creates
/// from the config gets no new-window handler.
#[cfg(feature = "desktop")]
pub(super) fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let label = services::window_service::MAIN_WINDOW_LABEL;
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == label)
        .cloned()
        .unwrap_or_else(|| tauri::utils::config::WindowConfig { label: label.to_string(), ..Default::default() });
    tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?
        .on_new_window(app_new_window(app.handle().clone(), label))
        .build()?;
    Ok(())
}

/// Keep App Nap off this process: it coalesces a background app's timers, which
/// the desktop bridge and every agent tab run on while the window is hidden.
/// The Mac may still sleep when idle. Held until the process ends.
#[cfg(feature = "desktop")]
#[cfg(target_os = "macos")]
pub(super) fn prevent_app_nap() {
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
    let activity = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
        NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
        &NSString::from_str("Agents, scheduled prompts and the phone run in the background"),
    );
    // Dropping the token would end the activity.
    std::mem::forget(activity);
}

/// macOS: every webview's permission request is denied — camera, microphone,
/// screen capture, everything (docs/browser_plan_b.md §5.2). Since the bundle
/// declares the microphone for the Chat's native dictation (2026-10-23), the OS
/// no longer refuses it to the process, and wry's `WKUIDelegate` answers
/// *Grant* to a media-capture request when no handler is set: without this a
/// browsed page could open the mic. The app's own UI asks for no web
/// permission (its notifications are the native plugin's). Linux keeps
/// WebKitGTK's unhandled default (deny) and Windows its own deny handler
/// (`commands::browser`); `tests/capability_scope.rs` holds the line.
#[cfg(feature = "desktop")]
#[cfg(target_os = "macos")]
pub(crate) fn with_macos_permission_deny(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny)
}

#[cfg(feature = "desktop")]
#[cfg(not(target_os = "macos"))]
pub(crate) fn with_macos_permission_deny(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
}

/// WebKitGTK draws the scrollbars INSIDE the web content with the native GTK
/// theme, not the page's CSS — the standard `scrollbar-color` property is ignored
/// on this WebKitGTK build (confirmed on 2.50.x). On a light GTK system theme
/// that leaves a white trough + grey slider regardless of Tabtivity's in-app theme.
///
/// WebKit's scrollbar renderer queries the default screen's GTK style providers,
/// so an APPLICATION-priority `GtkCssProvider` that recolors the `scrollbar`
/// nodes is picked up for the in-content bars. We apply a theme-agnostic look —
/// a translucent-grey trough (subtle on both light and dark surfaces) with a
/// solid accent-blue slider — so it reads as "Tabtivity blue" without having to
/// follow the live in-app theme. Best-effort and behind an env opt-out: any
/// failure simply leaves the native scrollbar untouched.
#[cfg(feature = "desktop")]
#[cfg(target_os = "linux")]
pub(super) fn install_scrollbar_theme() {
    use gtk::prelude::*;

    if crate::brand::env_os("NO_SCROLLBAR_THEME").is_some() {
        return;
    }

    // GTK3 scrollbar node structure: `scrollbar > contents > trough > slider`.
    // Recolor the trough + slider; `min-width/height` keep the thin overlay bar
    // wide enough to see. Colors mirror the frontend's fancy_dark accent so the
    // native bar matches the webview's themed bars on every surface.
    const CSS: &str = "
        scrollbar trough {
            background-color: rgba(127, 127, 127, 0.14);
            border-radius: 8px;
            border: none;
        }
        scrollbar slider {
            background-color: #36c5f0;
            border: 2px solid transparent;
            border-radius: 8px;
            min-width: 8px;
            min-height: 8px;
        }
        scrollbar slider:hover { background-color: #5edcff; }
        scrollbar slider:active { background-color: #1ca7d8; }
    ";

    let provider = gtk::CssProvider::new();
    if let Err(e) = provider.load_from_data(CSS.as_bytes()) {
        eprintln!("scrollbar theme: load css: {e}");
        return;
    }
    match gtk::gdk::Screen::default() {
        Some(screen) => gtk::StyleContext::add_provider_for_screen(
            &screen,
            &provider,
            gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
        ),
        None => eprintln!("scrollbar theme: no default GDK screen"),
    }
}

/// Reopen the main window on the monitor and at the geometry it was last closed
/// at, then show it. The counterpart of the debounced save in `useMainWindowEvents.ts`.
///
/// The window is declared `"visible": false` in `tauri.conf.json` purely so this
/// can run before the first frame: it opens `maximized`, so on a multi-monitor
/// desk the WM maps it on the primary monitor and a restore onto the *other*
/// monitor would be a visible jump. Hidden → placed → shown, and the user only
/// ever sees the final position. The cost is that `win.show()` below is now
/// load-bearing; every call in here is best-effort (`let _ =`) so no failure can
/// skip it.
///
/// Geometry rules (which monitor, what if it was unplugged) live in
/// `services::window_state::resolve_startup_geometry`, which is pure and tested.
#[cfg(feature = "desktop")]
pub(super) fn restore_main_window(app: &tauri::App) {
    use tauri::Manager;

    let Some(win) = app.get_webview_window("main") else {
        return; // No main window: nothing to place and nothing to show.
    };

    // Guard against a stray fullscreen state surviving into this launch. On Linux
    // this is not cosmetic: a window the WM has put into fullscreen keeps
    // `_NET_WM_STATE_FULLSCREEN`, which under KWin wins over MAXIMIZED and makes
    // the window UNMOVABLE — KWin refuses the `_NET_WM_MOVERESIZE` that
    // `startDragging` sends, so the header title-bar drag silently no-ops. A
    // maximized window fills the monitor identically yet stays draggable and
    // edge-snappable, so that is what Tabtivity uses instead, on macOS too.
    let _ = win.set_fullscreen(false);

    let saved = storage::read_json::<schema::Settings>(&storage::settings_path())
        .ok()
        .and_then(|s| s.window_state);
    let monitors = services::desktop_space::monitor_rects(&win);
    if saved.is_some() && monitors.is_empty() {
        // We have a rect to restore but nothing to validate it against, so it is
        // dropped and the window opens at the configured default. Not fatal, but
        // it silently defeats the whole feature — say so rather than leave the
        // user wondering why their window never comes back where they left it.
        eprintln!("window_state: no monitors reported at startup; ignoring the saved geometry");
    }

    match services::window_state::resolve_startup_geometry(saved, &monitors) {
        Some(g) => {
            // Unmaximize FIRST, even when we are about to re-maximize immediately:
            // the window is mapped maximized, and assigning a size/position while
            // it is in that state is what gives the WM a genuine restore geometry
            // to fall back to. Without it the WM's only record of a "normal" size
            // is the full monitor, so the maximize button appears to do nothing —
            // the exact bug `WindowControls.tsx` has to work around today.
            let _ = win.unmaximize();
            let _ = win.set_size(services::desktop_space::size(g.w, g.h));
            let _ = win.set_position(services::desktop_space::position(g.x, g.y));
            if g.maximized {
                let _ = win.maximize();
            }
        }
        None => {
            // Fresh install, or a saved rect no connected monitor can host (the
            // undocked-external-display case). Fall back to the configured default
            // and re-assert it, in case the WM dropped the `maximized` hint at map
            // time.
            let _ = win.maximize();
        }
    }

    let _ = win.show();
}
