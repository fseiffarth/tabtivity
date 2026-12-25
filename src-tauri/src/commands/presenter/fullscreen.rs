//! What "fullscreen" means for a presentation window, and the decisions around
//! it. Off macOS it is the window's ordinary fullscreen.
//!
//! macOS has two kinds. With "Displays have separate Spaces" off, native
//! fullscreen blanks every other display (the speaker's notes), so the older
//! "simple" fullscreen is used then. tao's `is_fullscreen` does not report it
//! and `set_fullscreen` ignores a window in it, so which windows are in it is
//! kept here and every question and exit goes through this module.

use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

use tauri::{AppHandle, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
pub enum Kind {
    Native,
    Simple,
}

#[cfg(any(target_os = "macos", test))]
pub fn kind_for(separate_spaces: bool) -> Kind {
    if separate_spaces {
        Kind::Native
    } else {
        Kind::Simple
    }
}

/// When a window moved to another monitor is un-zoomed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unzoom {
    /// In the same step as the placement.
    WithPlacement,
    /// A step of its own, ahead of it.
    Earlier,
    Never,
}

/// macOS applies an un-zoom later than it is asked, which would undo a
/// placement made in the same step; a window headed for fullscreen needs none.
pub fn unzoom_for(to_fullscreen: bool, to_maximized: bool, macos: bool) -> Unzoom {
    match (macos, to_fullscreen, to_maximized) {
        (false, ..) => Unzoom::WithPlacement,
        (true, false, true) => Unzoom::Earlier,
        _ => Unzoom::Never,
    }
}

/// The window to hand the keyboard back to once `label` has gone fullscreen on
/// another monitor: a deck's audience window takes no commands of its own. A
/// PDF present window keeps the keys, and so does the speaker window.
pub fn focus_back_to(label: &str, other_monitor: bool, caller: &str) -> Option<String> {
    let deck_audience = !label.starts_with("present-pdf-") && !super::is_speaker_label(label);
    (deck_audience && other_monitor && caller != label).then(|| caller.to_string())
}

/// Whether to hand it back now. `audience_key` is false once the user has moved
/// to another window or app; on the same monitor, focusing the caller would
/// switch away from the slides.
#[cfg(any(target_os = "macos", test))]
pub fn hand_focus_back(audience_key: bool, same_monitor: bool) -> bool {
    audience_key && !same_monitor
}

/// Labels of the windows in simple fullscreen.
static SIMPLE: std::sync::LazyLock<Mutex<HashSet<String>>> =
    std::sync::LazyLock::new(Default::default);

fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A window of this label is gone.
pub fn forget(label: &str) {
    locked(&SIMPLE).remove(label);
    crate::platform::macos_hide::cancel_pending_hide(label);
}

pub fn is_fullscreen(w: &WebviewWindow) -> bool {
    w.is_fullscreen().unwrap_or(false) || locked(&SIMPLE).contains(w.label())
}

/// Fill the window's monitor. Main thread.
pub fn enter(w: &WebviewWindow) {
    #[cfg(target_os = "macos")]
    if mac::kind() == Kind::Simple {
        // Refused by tao while native fullscreen is on; nothing to record then.
        if !w.is_fullscreen().unwrap_or(false) && w.set_simple_fullscreen(true).is_ok() {
            locked(&SIMPLE).insert(w.label().to_string());
        }
        return;
    }
    let _ = w.set_fullscreen(true);
}

/// Leave simple fullscreen if the window is in it. Main thread.
pub fn exit_simple(w: &WebviewWindow) -> bool {
    let was = locked(&SIMPLE).remove(w.label());
    #[cfg(target_os = "macos")]
    if was {
        let _ = w.set_simple_fullscreen(false);
    }
    was
}

/// Leave whichever fullscreen the window is in. Main thread.
pub fn exit(w: &WebviewWindow) {
    if !exit_simple(w) {
        let _ = w.set_fullscreen(false);
    }
}

#[cfg(target_os = "macos")]
pub use mac::{leave, refocus_after_enter};

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;
    use std::ptr::NonNull;
    use std::sync::mpsc::{channel, Receiver};
    use std::time::Duration;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSWindow, NSWindowDidEnterFullScreenNotification};
    use objc2_foundation::{NSNotification, NSNotificationCenter};
    use tauri::{AppHandle, Manager, WebviewWindow};

    use super::{exit_simple, hand_focus_back, kind_for, Kind};
    use crate::platform::macos_window::FullscreenExit;

    /// How long to wait for a fullscreen entry that never reports its end.
    const ENTER_LIMIT: Duration = Duration::from_secs(3);
    /// Simple fullscreen has no transition to wait for.
    const SIMPLE_BEAT: Duration = Duration::from_millis(150);

    /// Which fullscreen to use now. Main thread.
    pub(super) fn kind() -> Kind {
        if MainThreadMarker::new().is_none() {
            return Kind::Native;
        }
        // SAFETY: a class property of NSScreen returning BOOL, on the main thread.
        let separate: bool =
            unsafe { objc2::msg_send![objc2::class!(NSScreen), screensHaveSeparateSpaces] };
        kind_for(separate)
    }

    /// Ask the window out of fullscreen. The result, when there is one, is
    /// waited on (off the main thread) before the window is moved or hidden;
    /// simple fullscreen is left at once. Main thread.
    pub fn leave(w: &WebviewWindow) -> Option<FullscreenExit> {
        if exit_simple(w) {
            return None;
        }
        let leaving = w
            .ns_window()
            .ok()
            .and_then(|ns| FullscreenExit::of(ns, w.is_fullscreen().unwrap_or(false)));
        let _ = w.set_fullscreen(false);
        leaving
    }

    struct Entered {
        done: Receiver<()>,
        observer: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    }

    // SAFETY: the token is only handed back to NSNotificationCenter to remove
    // it, which is documented as thread-safe.
    unsafe impl Send for Entered {}

    impl Entered {
        fn watch(ns_window: *mut c_void) -> Option<Self> {
            MainThreadMarker::new()?;
            // SAFETY: main thread, and Tauri's pointer to its live NSWindow.
            let window = unsafe { ns_window.cast::<NSWindow>().as_ref() }?;
            let (tx, done) = channel();
            let block = RcBlock::new(move |_: NonNull<NSNotification>| {
                let _ = tx.send(());
            });
            // SAFETY: the notification's object is the window, and the block
            // only touches its own sender.
            let observer = unsafe {
                NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                    Some(NSWindowDidEnterFullScreenNotification),
                    Some(window),
                    None,
                    &block,
                )
            };
            Some(Self { done, observer })
        }
    }

    impl Drop for Entered {
        fn drop(&mut self) {
            // SAFETY: the token `addObserverForName:…` returned.
            unsafe {
                NSNotificationCenter::defaultCenter().removeObserver(self.observer.as_ref())
            };
        }
    }

    /// Run `enter` on `w` and, once it is in, give the keyboard back to window
    /// `caller` if `w` still holds it. Main thread.
    pub fn refocus_after_enter(
        app: &AppHandle,
        w: &WebviewWindow,
        caller: String,
        enter: impl FnOnce(&WebviewWindow),
    ) {
        let entered = match kind() {
            Kind::Native => w.ns_window().ok().and_then(Entered::watch),
            Kind::Simple => None,
        };
        enter(w);
        let (app, label) = (app.clone(), w.label().to_string());
        std::thread::spawn(move || {
            match &entered {
                Some(e) => {
                    let _ = e.done.recv_timeout(ENTER_LIMIT);
                }
                None => std::thread::sleep(SIMPLE_BEAT),
            }
            let main = app.clone();
            let _ = app.run_on_main_thread(move || {
                let (Some(audience), Some(caller)) = (
                    main.get_webview_window(&label),
                    main.get_webview_window(&caller),
                ) else {
                    return;
                };
                let at = |w: &WebviewWindow| {
                    w.current_monitor().ok().flatten().map(|m| *m.position())
                };
                if hand_focus_back(
                    audience.is_focused().unwrap_or(false),
                    at(&audience) == at(&caller),
                ) {
                    let _ = caller.set_focus();
                }
            });
        });
    }
}

/// [`enter`] through `fill` (the platform's way to fullscreen on an output),
/// handing the keyboard back to `caller` afterwards on macOS. Main thread.
pub fn enter_and_refocus(
    app: &AppHandle,
    w: &WebviewWindow,
    caller: Option<String>,
    fill: impl FnOnce(&WebviewWindow),
) {
    #[cfg(target_os = "macos")]
    if let Some(caller) = caller {
        refocus_after_enter(app, w, caller, fill);
        return;
    }
    let _ = (app, caller);
    fill(w);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separate_spaces_off_means_simple_fullscreen() {
        assert_eq!(kind_for(true), Kind::Native);
        assert_eq!(kind_for(false), Kind::Simple);
    }

    #[test]
    fn only_macos_moves_the_unzoom() {
        assert_eq!(unzoom_for(true, false, false), Unzoom::WithPlacement);
        assert_eq!(unzoom_for(false, true, false), Unzoom::WithPlacement);
        assert_eq!(unzoom_for(true, false, true), Unzoom::Never);
        assert_eq!(unzoom_for(false, true, true), Unzoom::Earlier);
        assert_eq!(unzoom_for(false, false, true), Unzoom::Never);
    }

    #[test]
    fn only_a_deck_audience_on_another_screen_gives_the_keys_back() {
        assert_eq!(
            focus_back_to("present-1a", true, "present-spk-1a").as_deref(),
            Some("present-spk-1a")
        );
        assert_eq!(focus_back_to("present-1a", false, "main"), None);
        assert_eq!(focus_back_to("present-pdf-1a", true, "main"), None);
        assert_eq!(focus_back_to("present-spk-1a", true, "main"), None);
        assert!(hand_focus_back(true, false));
        assert!(!hand_focus_back(false, false));
        assert!(!hand_focus_back(true, true));
    }
}
