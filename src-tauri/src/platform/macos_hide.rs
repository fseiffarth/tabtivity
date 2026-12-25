//! Hiding a window that may be in native fullscreen. tao's `hide()` is a bare
//! `orderOut`, which leaves a fullscreen window's Space behind, black and empty.
//! So on macOS the window leaves fullscreen first and is hidden once AppKit
//! says it is out.
//!
//! The ticket bookkeeping is pure and compiled everywhere, so it is testable off
//! a Mac; elsewhere nothing is ever pending.

use std::collections::HashMap;
use std::sync::Mutex;

/// Hides asked for and not yet carried out, by window label.
#[derive(Debug, Default)]
pub struct PendingHides {
    next: u64,
    by_label: HashMap<String, u64>,
}

impl PendingHides {
    pub fn begin(&mut self, label: &str) -> u64 {
        self.next += 1;
        self.by_label.insert(label.to_string(), self.next);
        self.next
    }

    pub fn cancel(&mut self, label: &str) {
        self.by_label.remove(label);
    }

    pub fn is_pending(&self, label: &str) -> bool {
        self.by_label.contains_key(label)
    }

    /// Whether `ticket` is still the hide wanted for `label`; consumes it.
    pub fn take(&mut self, label: &str, ticket: u64) -> bool {
        let current = self.by_label.get(label) == Some(&ticket);
        if current {
            self.by_label.remove(label);
        }
        current
    }
}

static PENDING: Mutex<Option<PendingHides>> = Mutex::new(None);

fn with<R>(f: impl FnOnce(&mut PendingHides) -> R) -> R {
    let mut pending = PENDING.lock().unwrap_or_else(|e| e.into_inner());
    f(pending.get_or_insert_with(PendingHides::default))
}

/// The window is wanted on screen again: drop a hide still waiting for its
/// fullscreen exit. Call before showing a window hidden through here.
pub fn cancel_pending_hide(label: &str) {
    with(|p| p.cancel(label));
}

/// Whether a hide of `label` is still waiting. Such a window reads visible and
/// windowed, which is not its real state.
pub fn hide_pending(label: &str) -> bool {
    with(|p| p.is_pending(label))
}

/// How long a hide waits for a fullscreen exit that never reports its end.
#[cfg(all(target_os = "macos", feature = "desktop"))]
const EXIT_LIMIT: std::time::Duration = std::time::Duration::from_secs(3);

/// Hide window `label`, leaving native fullscreen first if it is in it. A window
/// not in fullscreen is hidden at once (when called on the main thread). The
/// fullscreen is not restored by a later `show()`: the caller records it.
#[cfg(all(target_os = "macos", feature = "desktop"))]
pub fn hide_out_of_fullscreen(app: &tauri::AppHandle, label: String) {
    use tauri::Manager;
    let ticket = with(|p| p.begin(&label));
    let app = app.clone();
    let main = app.clone();
    let _ = main.run_on_main_thread(move || {
        let Some(win) = app.get_webview_window(&label) else {
            with(|p| p.cancel(&label));
            return;
        };
        let leaving = win.ns_window().ok().and_then(|ns| {
            crate::platform::macos_window::FullscreenExit::of(
                ns,
                win.is_fullscreen().unwrap_or(false),
            )
        });
        let Some(leaving) = leaving else {
            if with(|p| p.take(&label, ticket)) {
                let _ = win.hide();
            }
            return;
        };
        let _ = win.set_fullscreen(false);
        std::thread::spawn(move || {
            leaving.wait(EXIT_LIMIT);
            let main = app.clone();
            let _ = main.run_on_main_thread(move || {
                if with(|p| p.take(&label, ticket)) {
                    if let Some(win) = app.get_webview_window(&label) {
                        let _ = win.hide();
                    }
                }
            });
        });
    });
}

#[cfg(test)]
mod tests {
    use super::PendingHides;

    #[test]
    fn a_show_before_the_exit_finished_cancels_the_hide() {
        let mut p = PendingHides::default();
        let t = p.begin("a");
        assert!(p.is_pending("a"));
        p.cancel("a");
        assert!(!p.take("a", t));
    }

    #[test]
    fn only_the_latest_hide_of_a_window_runs_once() {
        let mut p = PendingHides::default();
        let old = p.begin("a");
        p.cancel("a");
        let new = p.begin("a");
        assert!(!p.take("a", old));
        assert!(p.take("a", new));
        assert!(!p.take("a", new));
        assert!(!p.is_pending("a"));
    }
}
