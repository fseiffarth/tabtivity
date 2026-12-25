//! AppKit window facts tao does not report.

use std::ffi::c_void;
use std::ptr::NonNull;
use std::sync::mpsc::{channel, Receiver};
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{NSObjectProtocol, ProtocolObject};
use objc2::MainThreadMarker;
use objc2_app_kit::{NSWindow, NSWindowDidExitFullScreenNotification, NSWindowStyleMask};
use objc2_foundation::{NSNotification, NSNotificationCenter};

/// Without this AppKit turns a window opened while another is fullscreen into
/// a tab of that one ("Prefer tabs: in full screen", the system default).
pub fn disable_automatic_tabbing() {
    if let Some(mtm) = MainThreadMarker::new() {
        NSWindow::setAllowsAutomaticWindowTabbing(false, mtm);
    }
}

/// The Dock icon was clicked with no window on screen (all minimised): bring
/// the main window back.
pub fn reveal_main(app: &tauri::AppHandle) {
    use tauri::Manager;
    let label = crate::services::window_service::MAIN_WINDOW_LABEL;
    let Some(win) = app.get_webview_window(label) else {
        return;
    };
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

/// A window on its way out of fullscreen.
pub struct FullscreenExit {
    done: Receiver<()>,
    observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

// SAFETY: the observer token is only ever handed back to NSNotificationCenter
// to remove it, which is documented as thread-safe.
unsafe impl Send for FullscreenExit {}

impl FullscreenExit {
    /// Watch `ns_window` before it is asked to leave; `None` when it is not in
    /// fullscreen. `asked` is tao's answer, which already covers a window still
    /// animating in; the style mask covers one still animating out.
    pub fn of(ns_window: *mut c_void, asked: bool) -> Option<Self> {
        MainThreadMarker::new()?;
        // SAFETY: main thread, and Tauri's pointer to its live NSWindow.
        let window = unsafe { ns_window.cast::<NSWindow>().as_ref() }?;
        if !asked && !window.styleMask().contains(NSWindowStyleMask::FullScreen) {
            return None;
        }
        let (tx, done) = channel();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            let _ = tx.send(());
        });
        // SAFETY: the notification's object is the window, and the block only
        // touches its own sender.
        let observer = unsafe {
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidExitFullScreenNotification),
                Some(window),
                None,
                &block,
            )
        };
        Some(Self { done, observer })
    }

    /// Block (off the main thread) until the window is out, at most `limit`.
    pub fn wait(&self, limit: Duration) {
        let _ = self.done.recv_timeout(limit);
    }
}

impl Drop for FullscreenExit {
    fn drop(&mut self) {
        // SAFETY: the token `addObserverForName:…` returned.
        unsafe { NSNotificationCenter::defaultCenter().removeObserver(self.observer.as_ref()) };
    }
}
