//! Windows: a click on the title bar must not disable every later window drag.
//!
//! tao 0.38 (Tauri 2.13; still so in 0.38.1) drops `drag_window` while its
//! private `dragging` flag is set, and clears that flag only on
//! `WM_EXITSIZEMOVE`. A press released before the window moves (a plain click
//! on the bar) starts no move loop, so that message never comes and the window
//! can't be dragged again until the app restarts.
//!
//! `DefWindowProc` runs the whole move loop inside `WM_NCLBUTTONDOWN`: once
//! that call returns the drag is over, with or without a loop. So say so then.
//! After a real move this is the second `WM_EXITSIZEMOVE`, which finds the flag
//! already clear and does nothing. Drop this file once tao clears it itself.

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows::Win32::UI::WindowsAndMessaging::{
    IsWindow, SendMessageW, WM_EXITSIZEMOVE, WM_NCDESTROY, WM_NCLBUTTONDOWN,
};

const SUBCLASS_ID: usize = 0x6472_6167; // "drag"

/// Hook every window, present and future: the main one and the popouts.
pub(crate) fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("window-drag-end")
        .on_window_ready(|window| {
            let target = window.clone();
            // A subclass can only be set on the window's own thread.
            let _ = window.run_on_main_thread(move || {
                if let Ok(hwnd) = target.hwnd() {
                    if !install(hwnd) {
                        eprintln!("window-drag-end: could not hook {}", target.label());
                    }
                }
            });
        })
        .build()
}

/// Call on the thread that owns `hwnd`.
fn install(hwnd: HWND) -> bool {
    // SAFETY: `end_drag` is a static fn that keeps no state and unhooks itself
    // when the window is destroyed; a bad handle only makes the call fail.
    unsafe { SetWindowSubclass(hwnd, Some(end_drag), SUBCLASS_ID, 0).as_bool() }
}

unsafe extern "system" fn end_drag(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    // SAFETY: called by the system on the window's thread with its own arguments.
    unsafe {
        if msg == WM_NCDESTROY {
            let _ = RemoveWindowSubclass(hwnd, Some(end_drag), SUBCLASS_ID);
        }
        let result = DefSubclassProc(hwnd, msg, wparam, lparam);
        // The loop dispatches other messages, so the window may be gone by now.
        if msg == WM_NCLBUTTONDOWN && IsWindow(Some(hwnd)).as_bool() {
            SendMessageW(hwnd, WM_EXITSIZEMOVE, None, None);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, HTCAPTION, HWND_MESSAGE, WINDOW_EX_STYLE, WINDOW_STYLE,
        WM_LBUTTONDOWN,
    };

    thread_local! {
        static SEEN: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
    }

    /// Stands in for tao's window procedure: a press that starts no move loop.
    unsafe extern "system" fn record(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _id: usize,
        _data: usize,
    ) -> LRESULT {
        if matches!(msg, WM_NCLBUTTONDOWN | WM_EXITSIZEMOVE | WM_LBUTTONDOWN) {
            SEEN.with_borrow_mut(|seen| seen.push(msg));
            return LRESULT(0);
        }
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    #[test]
    fn a_title_bar_press_without_a_move_still_reports_the_drags_end() {
        // SAFETY: a message-only window made, used and destroyed on this thread.
        unsafe {
            let hwnd = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                w!("STATIC"),
                w!(""),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                None,
                None,
            )
            .expect("message-only window");
            assert!(SetWindowSubclass(hwnd, Some(record), 1, 0).as_bool());
            assert!(install(hwnd));

            SendMessageW(hwnd, WM_LBUTTONDOWN, None, None);
            SendMessageW(hwnd, WM_NCLBUTTONDOWN, Some(WPARAM(HTCAPTION as usize)), None);

            SEEN.with_borrow(|seen| {
                assert_eq!(seen[..], [WM_LBUTTONDOWN, WM_NCLBUTTONDOWN, WM_EXITSIZEMOVE]);
            });
            let _ = DestroyWindow(hwnd);
        }
    }
}
