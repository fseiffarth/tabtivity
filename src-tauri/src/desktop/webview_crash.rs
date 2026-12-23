//! What happens when a webview's renderer process dies: a `crash.log` line and
//! a reload within a per-window budget. One hook per window on Linux and
//! Windows, one app-wide builder hook on macOS.

#[cfg(feature = "desktop")]
use crate::crash_log::crash_log_append;
#[cfg(all(feature = "desktop", target_os = "linux"))]
use crate::services;
#[cfg(feature = "desktop")]
use crate::storage;

/// Webview renderer crashes (e.g. WebKitWebProcess SIGBUS) happen in a child
/// process, so the signal handlers above never fire and the window keeps
/// showing its last frame — an apparent freeze. Hook WebKit's
/// web-process-terminated signal to log the reason to crash.log and reload
/// the page, which respawns the renderer.
#[cfg(feature = "desktop")]
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub(crate) fn install_webview_crash_reporter(app: &tauri::App) {
    use tauri::Manager;

    // This loop runs ONCE, at setup, so it only ever sees the windows declared
    // in `tauri.conf.json`. Any window created later — a detached popout, the
    // presenter, an in-app browser's live page — has to be hooked at its own
    // creation via `hook_webview_crash_reporter`, or the crash it suffers is a
    // blank window with no `crash.log` line. That matters most for the browser:
    // a hostile page is precisely the thing that induces a renderer crash.
    for window in app.webview_windows().values() {
        hook_webview_crash_reporter(window);
    }
}

/// How many times ONE window's renderer is reloaded after it dies before the
/// reporter stops trying — a page that kills its renderer on load would
/// otherwise loop forever.
const MAX_RENDERER_RELOADS: u32 = 5;

/// The reload budget, pure: `prior` is how many crashes this window had already
/// counted. Kept **per window** by every caller. It was one process-wide static
/// per OS, so a popout or a live browser page crash-looping five times used up
/// the main window's reloads for the rest of the session.
fn renderer_reload_allowed(prior: u32) -> bool {
    prior < MAX_RENDERER_RELOADS
}

/// macOS's hook is app-wide (one builder callback for every window), so the
/// per-window count there lives in a map keyed by webview label. Counts the
/// crash and answers whether that window may reload.
#[cfg(any(target_os = "macos", test))]
fn bump_renderer_reloads(counts: &mut std::collections::BTreeMap<String, u32>, label: &str) -> bool {
    let n = counts.entry(label.to_string()).or_insert(0);
    let allowed = renderer_reload_allowed(*n);
    *n = n.saturating_add(1);
    allowed
}

/// Hook one window's renderer-crash signal. Safe to call on any window, at any
/// point after it is built.
#[cfg(feature = "desktop")]
#[cfg(target_os = "linux")]
pub(crate) fn hook_webview_crash_reporter(window: &tauri::WebviewWindow) {
    use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

    let label = window.label().to_string();
    let _ = window.with_webview(move |webview| {
        let label = label.clone();
        // This window's own budget: the hook runs once per window, so a counter
        // made here and moved into the handler is per-window by construction.
        let crashes = std::sync::atomic::AtomicU32::new(0);
        webview
            .inner()
            .connect_web_process_terminated(move |view, reason| {
                let started = services::webkit_gpu::started_on();
                let at = storage::iso_now();
                let msg = format!(
                    "=== WEBVIEW '{label}' TERMINATED {at} reason={reason:?} paint={} ===",
                    started.map_or("unknown", services::webkit_gpu::PaintPath::label)
                );
                crash_log_append(&msg);
                eprintln!("{msg}");
                // A crash on the GPU path the setting chose: the next launch
                // paints on the CPU, and the reloaded window asks whether to
                // turn it back on (`services::webkit_gpu`). Written before the
                // reload below, so the page it loads reads the new settings.
                if services::webkit_gpu::crash_falls_back(
                    started,
                    reason == WebProcessTerminationReason::Crashed,
                ) {
                    let msg = match services::webkit_gpu::fall_back_to_cpu_at(&storage::settings_path(), &at) {
                        Ok(true) => Some(format!(
                            "=== GPU COMPOSITING TURNED OFF {at}: the renderer crashed on the GPU path; the next launch paints on the CPU ==="
                        )),
                        Ok(false) => None,
                        Err(why) => Some(format!("=== GPU COMPOSITING NOT TURNED OFF {at}: {why} ===")),
                    };
                    if let Some(msg) = msg {
                        crash_log_append(&msg);
                        eprintln!("{msg}");
                    }
                }
                // An intentional restart (the memory watchdog's) is not a crash
                // and must not spend the budget — so this stays before the count.
                if reason == WebProcessTerminationReason::TerminatedByApi {
                    return;
                }
                if !renderer_reload_allowed(
                    crashes.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
                ) {
                    return;
                }
                // A reload spawns a new web process; out of descriptors, GLib
                // asserts inside that spawn and aborts the whole app
                // (2026-11-09). A dead page is the lesser loss.
                if let Err(why) = services::fd_limit::spawn_headroom() {
                    let msg = format!(
                        "=== WEBVIEW '{label}' NOT RELOADED {}: {why} ===",
                        storage::iso_now()
                    );
                    crash_log_append(&msg);
                    eprintln!("{msg}");
                    return;
                }
                view.reload();
            });
    });
}

/// Windows: hook WebView2's `ProcessFailed` event on the window's
/// `ICoreWebView2` — the WebView2 spelling of WebKitGTK's
/// `web-process-terminated`. A renderer that exits (crash, OOM kill) leaves the
/// same last-frame "freeze" it does on Linux, so it is logged to crash.log and
/// the page reloaded, under the same reload cap. A dead *browser* process is
/// logged only: the whole WebView2 is gone with it and `Reload` has nothing to
/// talk to (the user's remedy is a relaunch, which the log line now explains).
/// An unresponsive renderer is logged and left alone — it may recover, and a
/// reload would destroy whatever it was doing.
#[cfg(feature = "desktop")]
#[cfg(target_os = "windows")]
pub(crate) fn hook_webview_crash_reporter(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };
    use webview2_com::ProcessFailedEventHandler;

    let label = window.label().to_string();
    let _ = window.with_webview(move |webview| {
        // This window's own reload budget (see `renderer_reload_allowed`).
        let crashes = std::sync::atomic::AtomicU32::new(0);
        // SAFETY: COM calls on the live controller Tauri handed us, on the
        // thread `with_webview` runs on (the webview's own); the handler is
        // reference-counted by WebView2 for as long as it is registered.
        unsafe {
            let Ok(core) = webview.controller().CoreWebView2() else {
                return;
            };
            let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(args) = args.as_ref() {
                    let _ = args.ProcessFailedKind(&mut kind);
                }
                let what = match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "renderer exited",
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
                        "renderer unresponsive"
                    }
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
                        concat!("browser process exited (WebView2 is gone; relaunch ", crate::app_name!(), ")")
                    }
                    _ => "helper process failed",
                };
                let msg = format!(
                    "=== WEBVIEW '{label}' PROCESS FAILED {} kind={} ({what}) ===",
                    storage::iso_now(),
                    kind.0
                );
                crash_log_append(&msg);
                eprintln!("{msg}");
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                    && renderer_reload_allowed(
                        crashes.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
                    )
                {
                    if let Some(view) = sender.as_ref() {
                        let _ = view.Reload();
                    }
                }
                Ok(())
            }));
            let mut token = 0i64;
            let _ = core.add_ProcessFailed(&handler, &mut token);
        }
    });
}

/// macOS: `webViewWebContentProcessDidTerminate` is delivered through wry's
/// navigation delegate, which Tauri exposes only as ONE app-wide hook on the
/// builder (`on_web_content_process_terminate`), not per window — so the
/// per-window call is a no-op here and [`with_webview_crash_reporter`] installs
/// the hook once for every window, present and future. (Any other platform
/// reports through its signal handlers.)
#[cfg(feature = "desktop")]
#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub(crate) fn hook_webview_crash_reporter(window: &tauri::WebviewWindow) {
    let _ = window;
}

/// macOS: install the app-wide content-process-terminated hook on the builder.
/// WebKit does NOT reload on its own after its WebContent process dies — the
/// window keeps its last frame, the same apparent freeze the Linux hook
/// exists for — so the handler logs to crash.log and reloads, under the same
/// reload cap. Applies to every window the app ever builds (popouts, the
/// presenter, live browser pages), which is why it lives on the builder rather
/// than beside the per-window Linux/Windows hooks.
#[cfg(feature = "desktop")]
#[cfg(target_os = "macos")]
pub(crate) fn with_webview_crash_reporter(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    // Per-window budgets behind one app-wide hook: keyed by webview label.
    static RELOADS: std::sync::Mutex<std::collections::BTreeMap<String, u32>> =
        std::sync::Mutex::new(std::collections::BTreeMap::new());
    builder.on_web_content_process_terminate(|webview| {
        let msg = format!(
            "=== WEBVIEW '{}' TERMINATED {} (WebContent process died) ===",
            webview.label(),
            storage::iso_now()
        );
        crash_log_append(&msg);
        eprintln!("{msg}");
        let allowed = RELOADS
            .lock()
            .map(|mut counts| bump_renderer_reloads(&mut counts, webview.label()))
            .unwrap_or(false);
        if allowed {
            let _ = webview.reload();
        }
    })
}

/// Linux and Windows hook each window as it is built (see
/// [`hook_webview_crash_reporter`]); nothing to add to the builder.
#[cfg(feature = "desktop")]
#[cfg(not(target_os = "macos"))]
pub(crate) fn with_webview_crash_reporter(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renderer_reload_budget_allows_five() {
        assert!((0..MAX_RENDERER_RELOADS).all(renderer_reload_allowed));
        assert!(!renderer_reload_allowed(MAX_RENDERER_RELOADS));
        assert!(!renderer_reload_allowed(u32::MAX));
    }

    #[test]
    fn renderer_reload_budgets_are_per_window() {
        let mut counts = std::collections::BTreeMap::new();
        // A popout crash-looping spends only its own budget …
        for _ in 0..MAX_RENDERER_RELOADS {
            assert!(bump_renderer_reloads(&mut counts, "detached-p-g1"));
        }
        assert!(!bump_renderer_reloads(&mut counts, "detached-p-g1"));
        // … and the main window still gets all of its reloads.
        for _ in 0..MAX_RENDERER_RELOADS {
            assert!(bump_renderer_reloads(&mut counts, "main"));
        }
        assert!(!bump_renderer_reloads(&mut counts, "main"));
    }
}
