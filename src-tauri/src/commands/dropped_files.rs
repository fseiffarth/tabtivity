//! The paths of files dropped on a window from another app, for macOS, whose
//! WebKit gives the page a `drop` with no path in it. Linux and Windows pages
//! read the paths off the drop itself (`src/lib/files/droppedFiles.ts`).
//!
//! A path here is one the user just dropped on the window that asks. The
//! native drop leaves them (`platform::macos_drop`), and each drop replaces the
//! last; only that window can take them, once, within [`FRESH`]. Nothing reads
//! the drag pasteboard on request, so a page can neither name a file itself nor
//! learn of a drag it was not the target of.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use app_core::sync::LockExt;

/// How long after a drop its paths can be taken: the page's own `drop` event
/// follows within milliseconds, later on a machine that is busy.
const FRESH: Duration = Duration::from_secs(5);

struct PendingDrop {
    /// The webview that was dropped on, by its native address.
    view: usize,
    paths: Vec<String>,
    at: Instant,
}

static PENDING: Mutex<Option<PendingDrop>> = Mutex::new(None);

/// Take the pending drop's paths for `view`. Another window's drop stays.
fn take(slot: &mut Option<PendingDrop>, view: usize, now: Instant) -> Vec<String> {
    match slot.take_if(|d| d.view == view || now.duration_since(d.at) > FRESH) {
        Some(d) if d.view == view && now.duration_since(d.at) <= FRESH => d.paths,
        _ => Vec::new(),
    }
}

#[cfg(target_os = "macos")]
fn record(view: usize, paths: Vec<String>) {
    *PENDING.lock_ok() = (!paths.is_empty()).then(|| PendingDrop {
        view,
        paths,
        at: Instant::now(),
    });
}

/// Start listening, once the main window's webview exists.
#[cfg(target_os = "macos")]
pub fn watch_drops(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(main) = app.get_webview_window(crate::services::window_service::MAIN_WINDOW_LABEL) {
        // SAFETY: the pointer is the window's live WKWebView, on the main thread.
        let _ = main.with_webview(|w| unsafe { crate::platform::macos_drop::watch(w.inner(), record) });
    }
}

/// The files just dropped on the calling window; empty when there are none,
/// and always outside macOS.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn take_dropped_paths(window: tauri::WebviewWindow) -> Result<Vec<String>, String> {
    let Some(view) = native_view(&window).await? else {
        return Ok(Vec::new());
    };
    Ok(take(&mut PENDING.lock_ok(), view, Instant::now()))
}

#[cfg(target_os = "macos")]
async fn native_view(window: &tauri::WebviewWindow) -> Result<Option<usize>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |w| {
            let _ = tx.send(w.inner() as usize);
        })
        .map_err(|e| e.to_string())?;
    Ok(rx.await.ok())
}

#[cfg(not(target_os = "macos"))]
async fn native_view(_window: &tauri::WebviewWindow) -> Result<Option<usize>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dropped(view: usize, at: Instant) -> Option<PendingDrop> {
        Some(PendingDrop {
            view,
            paths: vec!["/tmp/a b.pdf".into()],
            at,
        })
    }

    #[test]
    fn a_drop_is_taken_once_by_its_own_window() {
        let now = Instant::now();
        let mut slot = dropped(1, now);
        assert!(take(&mut slot, 2, now).is_empty());
        assert_eq!(take(&mut slot, 1, now), ["/tmp/a b.pdf"]);
        assert!(take(&mut slot, 1, now).is_empty());
    }

    #[test]
    fn an_old_drop_is_dropped_whoever_asks() {
        let at = Instant::now();
        let later = at + FRESH + Duration::from_millis(1);
        for view in [1, 2] {
            let mut slot = dropped(1, at);
            assert!(take(&mut slot, view, later).is_empty());
            assert!(slot.is_none());
        }
    }
}
