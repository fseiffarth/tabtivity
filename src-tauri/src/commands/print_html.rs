//! Print the preview's HTML document on macOS.
//!
//! Elsewhere the preview prints its own iframe (`lib/viewers/print.ts`). A
//! WKWebView ignores `print()` in a frame, and the app's whole page is not what
//! should print, so here the finished document goes to a web view of its own
//! and that view's print operation to the system panel.
//!
//! The document can be a file from a cloned repo, so the view is as inert as
//! the preview's sandboxed iframe: no scripts, a private data store, no app IPC
//! (it is a bare WKWebView, not a Tauri window), and no navigation after its
//! own load. The network is shut by the document's own policy, which the
//! frontend puts first in it (`lib/viewers/printHtmlNative.ts`).

/// The sheet, in cm as the preview laid it out (landscape already turned).
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Sheet {
    pub w: f64,
    pub h: f64,
}

/// The sheet in points, or `None` for a size no paper has.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn sheet_points(sheet: Sheet) -> Option<(f64, f64)> {
    let ok = |cm: f64| (1.0..=200.0).contains(&cm);
    (ok(sheet.w) && ok(sheet.h)).then(|| (sheet.w / 2.54 * 72.0, sheet.h / 2.54 * 72.0))
}

/// The page margin in points for `cm` of the document's CSS; `None` and
/// anything no margin has are zero.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn margin_points(cm: Option<f64>) -> f64 {
    // WebKit lays print out 1.25 times as wide as the printable area
    // (WebCore's minimum shrink factor) and scales it back, so a CSS pixel is
    // 0.8 pt on paper. The margin this replaces was CSS padding.
    const POINTS_PER_CSS_CM: f64 = 96.0 / 2.54 / 1.25;
    cm.filter(|cm| (0.0..=10.0).contains(cm))
        .map_or(0.0, |cm| cm * POINTS_PER_CSS_CM)
}

/// `"sent"` once the job went to the print system, `"cancelled"` when the user
/// closed the panel; `NATIVE_PRINT_UNSUPPORTED` outside macOS.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_html_native(
    window: tauri::WebviewWindow,
    html: String,
    title: String,
    sheet: Sheet,
    margin: Option<f64>,
) -> Result<String, String> {
    if html.is_empty() {
        return Err("nothing to print".into());
    }
    imp::print(window, html, title, sheet, margin_points(margin)).await
}

#[cfg(not(target_os = "macos"))]
mod imp {
    pub async fn print(
        _window: tauri::WebviewWindow,
        _html: String,
        _title: String,
        _sheet: super::Sheet,
        _margin: f64,
    ) -> Result<String, String> {
        Err(crate::brand::NATIVE_PRINT_UNSUPPORTED.into())
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Duration;

    use block2::DynBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSPaperOrientation, NSPrintInfo, NSPrintOperation, NSWindow};
    use objc2_foundation::{NSCopying, NSError, NSPoint, NSRect, NSSize, NSString};
    use objc2_web_kit::{
        WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKWebView,
        WKWebViewConfiguration, WKWebpagePreferences, WKWebsiteDataStore,
    };
    use tokio::sync::oneshot;

    /// The document holds its images itself, so a load that takes longer is
    /// stuck.
    const LOAD_LIMIT: Duration = Duration::from_secs(60);

    type Outcome = Result<String, String>;

    pub struct State {
        window: Retained<NSWindow>,
        view: Retained<WKWebView>,
        title: String,
        sheet: NSSize,
        /// Points on all four sides of every page.
        margin: f64,
        /// The document's own load was let through.
        opened: Cell<bool>,
        loaded: RefCell<Option<oneshot::Sender<()>>>,
        done: RefCell<Option<oneshot::Sender<Outcome>>>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = State]
        struct HtmlPrintJob;

        unsafe impl NSObjectProtocol for HtmlPrintJob {}

        unsafe impl WKNavigationDelegate for HtmlPrintJob {
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            fn decide(
                &self,
                _view: &WKWebView,
                _action: &WKNavigationAction,
                decision: &DynBlock<dyn Fn(WKNavigationActionPolicy)>,
            ) {
                decision.call((if self.ivars().opened.replace(true) {
                    WKNavigationActionPolicy::Cancel
                } else {
                    WKNavigationActionPolicy::Allow
                },));
            }

            #[unsafe(method(webView:didFinishNavigation:))]
            fn finished(&self, _view: &WKWebView, _navigation: Option<&WKNavigation>) {
                if let Some(loaded) = self.ivars().loaded.take() {
                    let _ = loaded.send(());
                    self.run();
                }
            }

            #[unsafe(method(webView:didFailNavigation:withError:))]
            fn failed(&self, _view: &WKWebView, _navigation: Option<&WKNavigation>, error: &NSError) {
                self.finish(Err(error.localizedDescription().to_string()));
            }

            #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
            fn failed_early(&self, _view: &WKWebView, _navigation: Option<&WKNavigation>, error: &NSError) {
                self.finish(Err(error.localizedDescription().to_string()));
            }

            #[unsafe(method(webViewWebContentProcessDidTerminate:))]
            fn died(&self, _view: &WKWebView) {
                self.finish(Err("the print document's web process ended".into()));
            }
        }

        impl HtmlPrintJob {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn did_run(&self, _op: &NSPrintOperation, success: bool, _context: *mut c_void) {
                self.finish(Ok(if success { "sent" } else { "cancelled" }.into()));
            }
        }
    );

    impl HtmlPrintJob {
        fn finish(&self, outcome: Outcome) {
            self.ivars().loaded.take();
            if let Some(done) = self.ivars().done.take() {
                let _ = done.send(outcome);
            }
        }

        /// The panel as a sheet on the calling window. Not `runOperation`: a
        /// web view answers its page count and draws through the main thread,
        /// while the operation runs on one of its own.
        fn run(&self) {
            let job = self.ivars();
            let info = NSPrintInfo::sharedPrintInfo().copy();
            // Zero for a paged document, whose sheets pad themselves.
            let (w, h) = (job.sheet.width, job.sheet.height);
            info.setPaperSize(NSSize::new(w.min(h), w.max(h)));
            info.setOrientation(if w > h {
                NSPaperOrientation::Landscape
            } else {
                NSPaperOrientation::Portrait
            });
            info.setLeftMargin(job.margin);
            info.setRightMargin(job.margin);
            info.setTopMargin(job.margin);
            info.setBottomMargin(job.margin);
            info.setHorizontallyCentered(false);
            info.setVerticallyCentered(false);
            // SAFETY: main thread, live view and print info; `did_run` has the
            // selector's documented signature and `self` outlives the panel
            // (`JOBS`).
            unsafe {
                let op = job.view.printOperationWithPrintInfo(&info);
                // Zero-sized otherwise, and then nothing is laid out.
                if let Some(view) = op.view() {
                    view.setFrame(NSRect::new(NSPoint::new(0.0, 0.0), job.sheet));
                }
                if !job.title.is_empty() {
                    op.setJobTitle(Some(&NSString::from_str(&job.title)));
                }
                op.setShowsPrintPanel(true);
                op.setShowsProgressPanel(true);
                op.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                    &job.window,
                    Some(self),
                    Some(sel!(printOperationDidRun:success:contextInfo:)),
                    std::ptr::null_mut(),
                );
            }
        }
    }

    thread_local! {
        /// Jobs in progress: a web view holds its delegate weakly, and nothing
        /// else holds either of them.
        static JOBS: RefCell<Vec<(u64, Retained<HtmlPrintJob>)>> = const { RefCell::new(Vec::new()) };
    }
    static NEXT_JOB: AtomicU64 = AtomicU64::new(0);

    pub async fn print(
        window: tauri::WebviewWindow,
        html: String,
        title: String,
        sheet: super::Sheet,
        margin: f64,
    ) -> Outcome {
        let sheet = super::sheet_points(sheet).ok_or("print: unusable paper size")?;
        let id = NEXT_JOB.fetch_add(1, Ordering::Relaxed);
        let (loaded_tx, loaded) = oneshot::channel();
        let (done_tx, done) = oneshot::channel();
        let on_main = window.clone();
        window
            .run_on_main_thread(move || {
                if let Err((done, message)) = open(&on_main, id, &html, title, (sheet, margin), loaded_tx, done_tx) {
                    let _ = done.send(Err(message));
                }
            })
            .map_err(|e| e.to_string())?;
        // Dropped unsent by a load that failed, which `done` then reports.
        let outcome = match tokio::time::timeout(LOAD_LIMIT, loaded).await {
            Err(_) => Err("the print document did not finish loading".into()),
            Ok(_) => done
                .await
                .unwrap_or_else(|_| Err("the print panel did not open".into())),
        };
        let _ = window.run_on_main_thread(move || {
            let job = JOBS.with_borrow_mut(|jobs| {
                let at = jobs.iter().position(|(job, _)| *job == id)?;
                Some(jobs.swap_remove(at))
            });
            drop(job);
        });
        outcome
    }

    /// Main thread: build the view and start the load; the rest follows from
    /// the delegate.
    fn open(
        window: &tauri::WebviewWindow,
        id: u64,
        html: &str,
        title: String,
        ((w, h), margin): ((f64, f64), f64),
        loaded: oneshot::Sender<()>,
        done: oneshot::Sender<Outcome>,
    ) -> Result<(), (oneshot::Sender<Outcome>, String)> {
        let Some(mtm) = MainThreadMarker::new() else {
            return Err((done, "print: not on the main thread".into()));
        };
        let ns_window = window.ns_window().map(|p| p.cast::<NSWindow>());
        // SAFETY: Tauri's pointer to the window's live NSWindow, on the main
        // thread; retained for the job.
        let Some(ns_window) = ns_window.ok().and_then(|p| unsafe { Retained::retain(p) }) else {
            return Err((done, "print: the window is gone".into()));
        };
        let sheet = NSSize::new(w, h);
        // SAFETY: main thread; plain WebKit setup calls on fresh objects.
        let view = unsafe {
            let page = WKWebpagePreferences::new(mtm);
            page.setAllowsContentJavaScript(false);
            let config = WKWebViewConfiguration::new(mtm);
            config.setDefaultWebpagePreferences(Some(&page));
            config.setWebsiteDataStore(&WKWebsiteDataStore::nonPersistentDataStore(mtm));
            let frame = NSRect::new(NSPoint::new(0.0, 0.0), sheet);
            WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), frame, &config)
        };
        let job = HtmlPrintJob::alloc(mtm).set_ivars(State {
            window: ns_window,
            view: view.clone(),
            title,
            sheet,
            margin,
            opened: Cell::new(false),
            loaded: RefCell::new(Some(loaded)),
            done: RefCell::new(Some(done)),
        });
        // SAFETY: NSObject's plain init; the delegate is kept in `JOBS` for as
        // long as the view.
        let job: Retained<HtmlPrintJob> = unsafe { msg_send![super(job), init] };
        unsafe {
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*job)));
            view.loadHTMLString_baseURL(&NSString::from_str(html), None);
        }
        JOBS.with_borrow_mut(|jobs| jobs.push((id, job)));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_margin_is_what_the_css_padding_came_to_on_paper() {
        // 2.54 cm of CSS is 96 px, each 0.8 pt once WebKit has scaled the page.
        assert!((margin_points(Some(2.54)) - 76.8).abs() < 1e-9);
        for cm in [None, Some(0.0), Some(-1.0), Some(f64::NAN), Some(1e9)] {
            assert_eq!(margin_points(cm), 0.0);
        }
    }

    #[test]
    fn a_sheet_is_points_and_only_a_real_paper_size() {
        let (w, h) = sheet_points(Sheet { w: 21.0, h: 29.7 }).unwrap();
        assert_eq!((w.round(), h.round()), (595.0, 842.0));
        for (w, h) in [(0.0, 29.7), (21.0, -1.0), (f64::NAN, 29.7), (21.0, 1e9)] {
            assert!(sheet_points(Sheet { w, h }).is_none());
        }
    }
}
