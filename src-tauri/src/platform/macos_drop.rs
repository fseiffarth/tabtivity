//! The paths of files dropped on a webview, which WebKit keeps from the page.
//!
//! The page still gets the DOM `drop`; this only looks at the same native drop
//! on its way in. wry's own drag handler could report the paths too, but it is
//! off for every window (`dragDropEnabled`) because it takes the drop away from
//! the page.

use std::ffi::c_void;
use std::sync::OnceLock;

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, ProtocolObject, Sel};
use objc2::{sel, ClassType};
use objc2_app_kit::NSDraggingInfo;
use objc2_foundation::{NSArray, NSURL};

type Perform =
    unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut ProtocolObject<dyn NSDraggingInfo>) -> Bool;

/// What the hook calls: the webview that got the drop, and its file paths.
pub type OnDrop = fn(view: usize, paths: Vec<String>);

static HOOK: OnceLock<(Imp, OnDrop)> = OnceLock::new();

/// Report every file drop on `webview`'s class, i.e. on every window of the
/// app. Once per process, on the main thread.
///
/// # Safety
/// `webview` must be a live WKWebView (Tauri's `PlatformWebview::inner`).
pub unsafe fn watch(webview: *mut c_void, on_drop: OnDrop) {
    let Some(view) = webview.cast::<AnyObject>().as_ref() else {
        return;
    };
    let Some(method) = view.class().instance_method(sel!(performDragOperation:)) else {
        return;
    };
    let original = method.implementation();
    if HOOK.set((original, on_drop)).is_err() {
        return;
    }
    // SAFETY: `perform` has the method's own signature and calls the original.
    method.set_implementation(std::mem::transmute::<Perform, Imp>(perform));
}

unsafe extern "C-unwind" fn perform(
    this: *mut AnyObject,
    cmd: Sel,
    info: *mut ProtocolObject<dyn NSDraggingInfo>,
) -> Bool {
    // Set before the method was replaced.
    let Some((original, on_drop)) = HOOK.get() else {
        return Bool::NO;
    };
    // Before the original: that is what starts the page's `drop`.
    on_drop(this as usize, info.as_ref().map(file_paths).unwrap_or_default());
    std::mem::transmute::<Imp, Perform>(*original)(this, cmd, info)
}

/// The files of this one drag. Empty for a drag that began inside the app: a
/// page writes that pasteboard itself and must not name files with it.
fn file_paths(info: &ProtocolObject<dyn NSDraggingInfo>) -> Vec<String> {
    if info.draggingSource().is_some() {
        return Vec::new();
    }
    let urls: Retained<NSArray<AnyClass>> = NSArray::from_slice(&[NSURL::class()]);
    // SAFETY: NSURL is a pasteboard-readable class; no options.
    let items = unsafe { info.draggingPasteboard().readObjectsForClasses_options(&urls, None) };
    let Some(items) = items else { return Vec::new() };
    items
        .iter()
        .filter_map(|item| {
            let url = item.downcast_ref::<NSURL>().filter(|u| u.isFileURL())?;
            // Turns a file reference URL (`/.file/id=…`) into a path.
            Some(url.filePathURL()?.path()?.to_string())
        })
        .collect()
}
