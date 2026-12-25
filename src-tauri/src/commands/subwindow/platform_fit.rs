//! Per-platform details of the popouts: the macOS title bar, what a park reads
//! of a minimised window, and whether a window is really what the user sees
//! under the pointer when a tab is dropped on it.

use app_core::sync::LockExt;
use tauri::{AppHandle, Manager};

use crate::services::window_registry::WindowRegistryState;

/// macOS: the in-page title bar is the only one. The native bar lies over it
/// with its title hidden, as on the main window (`tauri.macos.conf.json`), and
/// the first click on an unfocused popout acts. Unchanged elsewhere.
pub(super) fn mac_chrome<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .accept_first_mouse(true);
    builder
}

/// Park one popout off screen; on macOS out of fullscreen first.
pub(super) fn park_hide(app: &AppHandle, win: &tauri::WebviewWindow, label: &str) {
    #[cfg(target_os = "macos")]
    {
        let _ = win;
        crate::platform::macos_hide::hide_out_of_fullscreen(app, label.to_string());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, label);
        let _ = win.hide();
    }
}

/// A park's `(on screen or in the Dock, minimised)`. A miniaturised NSWindow
/// reads invisible, so on macOS the minimised answer stands on its own.
pub(super) fn park_visibility(visible: bool, minimized: bool, mac: bool) -> (bool, bool) {
    if mac {
        (visible || minimized, minimized)
    } else {
        (visible, visible && minimized)
    }
}

/// Whether window `target` is certainly not what is under the pointer. Anything
/// unknown answers no, which keeps the drop where geometry puts it. `source` is
/// the popout being dragged: a whole-window drag carries it along under the
/// pointer, so finding it on top says nothing about the target.
pub(super) fn covered(
    visible: bool,
    minimized: bool,
    on_screen: Option<bool>,
    target: Option<u64>,
    top: Option<u64>,
    source: Option<u64>,
) -> bool {
    let other_on_top = matches!(
        (target, top, source),
        (Some(target), Some(top), Some(source)) if top != target && top != source
    );
    !visible || minimized || on_screen == Some(false) || other_on_top
}

/// `detached_window_frontmost`'s `cover_source` answer for window `label` (the
/// main window too), asked for a drag out of popout `source`: `"covered"` or
/// `"open"`. Words rather than a bool, so a page newer than the backend cannot
/// take the old `false` for "covered".
pub(super) fn cover_reply(
    app: &AppHandle,
    registry: &WindowRegistryState,
    label: &str,
    source: &str,
) -> serde_json::Value {
    let word = |c: bool| serde_json::Value::from(if c { "covered" } else { "open" });
    let Some(win) = app.get_webview_window(label) else {
        return word(false);
    };
    let (wid, source) = {
        let reg = registry.lock_ok();
        let id = |l: &str| reg.windows.get(l).and_then(|w| w.window_id);
        (id(label), id(source))
    };
    let visible = win.is_visible().unwrap_or(true);
    let minimized = win.is_minimized().unwrap_or(false);
    let main = label == crate::services::window_service::MAIN_WINDOW_LABEL;
    let target = if main { main_window_id(&win) } else { wid };
    #[cfg(target_os = "linux")]
    let (on_screen, top) = (None, crate::platform::x11::frontmost_window_under_pointer());
    #[cfg(target_os = "windows")]
    let (on_screen, top) = (None, crate::platform::windows::frontmost_window_under_cursor());
    #[cfg(target_os = "macos")]
    let (on_screen, top) = (
        target.and_then(crate::platform::macos::window_on_screen),
        crate::platform::macos::frontmost_window_under_pointer(),
    );
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    let (on_screen, top) = (None, None);
    word(covered(visible, minimized, on_screen, target, top, source))
}

/// The id of the one window titled `title`. `None` when several are (a second
/// instance, say the release beside a dev build): taking the wrong one would
/// read every drop into main as covered.
#[cfg(any(target_os = "linux", test))]
fn only_titled<'a>(windows: impl Iterator<Item = (u64, &'a str)>, title: &str) -> Option<u64> {
    let mut found = windows.filter(|(_, t)| *t == title);
    let (id, _) = found.next()?;
    found.next().is_none().then_some(id)
}

#[cfg(target_os = "linux")]
fn main_window_id(_win: &tauri::WebviewWindow) -> Option<u64> {
    if crate::platform::x11::session_is_wayland() {
        return None;
    }
    let windows = crate::platform::x11::named_client_windows();
    only_titled(
        windows.iter().map(|w| (w.id, w.title.as_str())),
        crate::brand::DISPLAY,
    )
}

#[cfg(target_os = "windows")]
fn main_window_id(win: &tauri::WebviewWindow) -> Option<u64> {
    win.hwnd().ok().map(|h| h.0 as usize as u64)
}

/// A sync command runs on the main thread, which `ns_window` needs.
#[cfg(target_os = "macos")]
fn main_window_id(win: &tauri::WebviewWindow) -> Option<u64> {
    win.ns_window()
        .ok()
        .and_then(crate::platform::macos::ns_window_id)
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn main_window_id(_win: &tauri::WebviewWindow) -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_minimised_mac_popout_is_still_recorded() {
        assert_eq!(park_visibility(false, true, true), (true, true));
        assert_eq!(park_visibility(true, false, true), (true, false));
        // Already hidden and not minimised: the park leaves its record alone.
        assert_eq!(park_visibility(false, false, true), (false, false));
    }

    #[test]
    fn elsewhere_a_hidden_window_is_never_minimised() {
        assert_eq!(park_visibility(false, true, false), (false, false));
        assert_eq!(park_visibility(true, true, false), (true, true));
    }

    #[test]
    fn only_a_known_answer_covers_a_window() {
        let src = Some(9);
        assert!(!covered(true, false, None, None, None, src));
        assert!(!covered(true, false, None, Some(1), None, src));
        assert!(!covered(true, false, None, None, Some(2), src));
        assert!(!covered(true, false, Some(true), Some(1), Some(1), src));
        assert!(covered(true, false, None, Some(1), Some(2), src));
        assert!(covered(true, false, Some(false), Some(1), None, src));
        assert!(covered(true, true, None, Some(1), Some(1), src));
        assert!(covered(false, false, None, None, None, src));
    }

    #[test]
    fn the_dragged_popout_on_top_covers_nothing() {
        assert!(!covered(true, false, None, Some(1), Some(9), Some(9)));
        // Unknown source id: the top window could be it, so no comparison.
        assert!(!covered(true, false, None, Some(1), Some(2), None));
        assert!(covered(true, true, None, Some(1), Some(9), Some(9)));
        assert!(covered(true, false, Some(false), Some(1), Some(9), Some(9)));
    }

    #[test]
    fn a_title_two_windows_carry_names_neither() {
        let one = [(1, "A"), (2, "B")];
        assert_eq!(only_titled(one.into_iter(), "A"), Some(1));
        assert_eq!(only_titled(one.into_iter(), "C"), None);
        assert_eq!(only_titled([(1, "A"), (2, "A")].into_iter(), "A"), None);
    }
}
