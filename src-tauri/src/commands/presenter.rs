//! The presentation windows: the deck presenter's **audience window** (TODO
//! M#90, `docs/deck_presenter_plan.md`) and the PDF viewer's **fullscreen present
//! window** (`src/lib/viewers/pdfPresent.ts`).
//!
//! A talk wants two surfaces: the slide the room sees, and the notes/timer the
//! speaker sees. The second one is an OS window rendering the same React bundle
//! under `?present=<label>`, which the frontend drives entirely over Tauri events
//! (`src/lib/viewers/deck/present.ts`) — this module only opens it, puts it on
//! the right monitor, and closes it. The PDF present window is that same window
//! under a `present-pdf-` label, and differs in the one thing this module decides:
//! it asks to be fullscreen even on a single-monitor machine. A talk keeps a
//! notes view on the laptop, so an audience window has somewhere else to be; a PDF
//! shown fullscreen has not — the screen becoming the sheet IS the button.
//!
//! Deliberately NOT a detached subwindow (#42): a popout is a tab group with a
//! layout, a seed protocol, dock-back, parking and persistence. None of that
//! applies here — an audience window has no tabs and must survive nothing, so it
//! is registered nowhere and owned only by the presenter that opened it. A scope
//! change still puts a deck talk away: the main window hides its speaker and
//! audience windows (`presenter_park_talks`) and shows them when that scope comes
//! back (`presenter_unpark_talks`), the talk running on underneath
//! (`src/lib/window/presentScope.ts`).

use tauri::{AppHandle, Manager, PhysicalSize, WebviewUrl, WebviewWindowBuilder};

use crate::services::desktop_space;

mod fullscreen;

/// A monitor's placement, in the shared desktop space — the shape both the real
/// `tauri::Monitor` and the unit tests reduce to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
}

/// Whether `label` is one this command may open.
///
/// The label comes from the frontend and becomes both a window label and a URL
/// query value, so it is validated rather than trusted. The `present-` prefix is
/// also what `capabilities/default.json` grants window permissions by, so a
/// label outside this shape would open a window that cannot call anything.
pub fn valid_presenter_label(label: &str) -> bool {
    label.len() <= 64
        && label.starts_with("present-")
        && label.len() > "present-".len()
        && label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Whether `label` names a deck talk's **speaker window** (`present-spk-<hash>`):
/// the notes/timer console opened beside the editor so the project stays
/// usable during a talk. It opens windowed on the caller's screen, never takes
/// over a monitor, and is not itself "presenting" (`window_service::presenting_kind`):
/// the room sees only the audience window, `present-<hash>` with the same hash.
pub fn is_speaker_label(label: &str) -> bool {
    label.starts_with(SPEAKER_PREFIX)
}

const SPEAKER_PREFIX: &str = "present-spk-";

/// The audience window that belongs to speaker window `label`, if it is one.
pub fn audience_of_speaker(label: &str) -> Option<String> {
    label
        .strip_prefix(SPEAKER_PREFIX)
        .filter(|hash| !hash.is_empty())
        .map(|hash| format!("present-{hash}"))
}

/// A presentation window is gone. A speaker window takes its audience window
/// with it: the talk ended, whichever way it was closed (its renderer's own
/// teardown is not guaranteed to run on a WM close).
pub fn on_presenter_destroyed(app: &AppHandle, label: &str) {
    fullscreen::forget(label);
    if let Some(audience) = audience_of_speaker(label) {
        if let Some(w) = app.get_webview_window(&audience) {
            // Simple fullscreen hides the menu bar and Dock until it is left.
            fullscreen::exit_simple(&w);
            let _ = w.destroy();
        }
    }
}

/// The query the audience renderer reads.
pub fn presenter_query(label: &str) -> String {
    format!("index.html?present={label}")
}

/// Which monitor the audience window should take over, if any.
///
/// The whole point of the feature is "audience there, notes here", so a single
/// monitor yields `None` — the window then opens ordinary and windowed, which the
/// speaker can drag wherever they like. With two or more, take the first monitor
/// that is not the one the main window is on. `main` unknown falls back to the
/// *second* monitor rather than the first: the first is nearly always the
/// built-in panel the presenter is sitting at.
pub fn choose_audience_monitor(
    monitors: &[MonitorRect],
    main: Option<MonitorRect>,
) -> Option<MonitorRect> {
    if monitors.len() < 2 {
        return None;
    }
    match main {
        Some(m) => monitors
            .iter()
            .find(|c| (c.x, c.y) != (m.x, m.y))
            .copied()
            .or_else(|| monitors.get(1).copied()),
        None => monitors.get(1).copied(),
    }
}

/// Index into `monitors` of the one [`choose_audience_monitor`] picks — what a
/// "fullscreen on THIS output" request wants, where a position is not enough
/// (see `fullscreen_on`).
pub fn choose_audience_monitor_index(
    monitors: &[MonitorRect],
    main: Option<MonitorRect>,
) -> Option<usize> {
    let chosen = choose_audience_monitor(monitors, main)?;
    monitors.iter().position(|m| *m == chosen)
}

/// A monitor the reader picked for the present window, as the frontend
/// remembers it: the output's name plus its desktop origin. The origin tells
/// apart two identical panels, which report the same name; the name finds a
/// panel again after a re-arrangement moved its origin.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorPick {
    pub name: Option<String>,
    pub x: i32,
    pub y: i32,
}

/// Index of the monitor `pick` names, if it is still connected: name AND
/// origin first, then origin alone, then name alone. `None` = the remembered
/// output is gone, and the caller falls back to its usual choice.
pub fn preferred_monitor_index(
    monitors: &[(MonitorRect, Option<String>)],
    pick: &MonitorPick,
) -> Option<usize> {
    let at = |(m, _): &(MonitorRect, Option<String>)| (m.x, m.y) == (pick.x, pick.y);
    let named = |(_, n): &(MonitorRect, Option<String>)| pick.name.is_some() && *n == pick.name;
    monitors
        .iter()
        .position(|e| at(e) && named(e))
        .or_else(|| monitors.iter().position(at))
        .or_else(|| monitors.iter().position(named))
}

/// The monitor after `current` in `available_monitors()` order, wrapping —
/// what the present window's "next screen" key steps through. `None` with
/// fewer than two monitors (there is nowhere else to go); an unknown current
/// monitor starts the cycle at the first.
pub fn next_monitor_index(monitors: &[MonitorRect], current: Option<MonitorRect>) -> Option<usize> {
    if monitors.len() < 2 {
        return None;
    }
    let here = current.and_then(|c| monitors.iter().position(|m| (m.x, m.y) == (c.x, c.y)));
    Some(here.map_or(0, |i| (i + 1) % monitors.len()))
}

/// Where "swap screens" sends the two windows of a deck talk, as indices into
/// `monitors`: the audience window's new monitor, and the speaker window's
/// (`None` = it stays put). On two different monitors they trade places — the
/// answer to "the slides came up on my laptop and the notes on the projector".
/// When both are on the same one (the audience window was left windowed on
/// the speaker's screen) or either is unknown, only the audience window moves,
/// to the next monitor that is not the speaker's. `None` with fewer than two
/// monitors.
pub fn swap_screen_targets(
    monitors: &[MonitorRect],
    audience: Option<MonitorRect>,
    speaker: Option<MonitorRect>,
) -> Option<(usize, Option<usize>)> {
    if monitors.len() < 2 {
        return None;
    }
    let at = |r: Option<MonitorRect>| r.and_then(|c| monitors.iter().position(|m| (m.x, m.y) == (c.x, c.y)));
    match (at(audience), at(speaker)) {
        (Some(a), Some(s)) if a != s => Some((s, Some(a))),
        (_, Some(s)) => Some(((s + 1) % monitors.len(), None)),
        (a, None) => Some((a.map_or(0, |i| (i + 1) % monitors.len()), None)),
    }
}

/// Open (or focus) a presentation window.
///
/// `monitor` is the output the reader last moved this kind of window to (the
/// PDF present window's "next screen"): while it is still connected and there
/// is more than one monitor, the window opens there instead of on the default
/// pick — so a desk with three screens has to be told which one only once.
///
/// `fullscreen` forces the takeover even when there is only one monitor. Left
/// unset (the deck's audience window), a lone monitor yields an ordinary windowed
/// surface the speaker can drag onto a projector by hand; with a second monitor
/// both callers get the same fullscreen takeover of it either way.
///
/// A presentation window calling with its OWN label asks about itself instead:
/// `fullscreen` enters or leaves it (unset only asks), and the answer is
/// `"fullscreen"` or `"windowed"`. macOS uses this, where the webview's own
/// fullscreen calls miss simple fullscreen (`fullscreen`).
///
/// MUST be `async`, for the same reason `detach_subwindow` is: a synchronous
/// Tauri command runs on the main thread, and `WebviewWindowBuilder::build()` on
/// Windows blocks on the main-thread event loop pumping WebView2's controller
/// callback — which the in-flight sync command is itself blocking (wry#583 /
/// tauri#4121), surfacing as a blank window that never renders.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn open_presenter_window(
    app: AppHandle,
    ctx: crate::tauri_host::Ctx,
    label: String,
    fullscreen: Option<bool>,
    monitor: Option<MonitorPick>,
) -> Result<String, String> {
    if !valid_presenter_label(&label) {
        return Err("invalid presenter window label".into());
    }

    // The window the speaker works in: the audience goes on another screen
    // than this one. A speaker window opened it, or the main window did.
    let caller = match &ctx.caller {
        app_core::Caller::Local(client) => client.as_str().to_string(),
        _ => crate::services::window_service::MAIN_WINDOW_LABEL.to_string(),
    };
    if caller == label {
        return Ok(own_fullscreen(&app, &label, fullscreen));
    }

    // Idempotent: presenting the same deck twice re-uses (and re-focuses) the
    // window already on the projector rather than stacking a second one on it.
    if let Some(win) = app.get_webview_window(&label) {
        // A talk put away by a scope change is hidden: Present shows it again.
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(label);
    }

    let speaker = is_speaker_label(&label);
    // A speaker window opens beside the editor, on the caller's screen, and is
    // never a takeover: the speaker arranges it, F11 fullscreens it.
    let target = if speaker {
        None
    } else {
        audience_monitor(&app, monitor.as_ref(), &caller)
    };
    let target_index = target.map(|(i, _)| i);
    let target = target.map(|(_, m)| m);

    let mut builder = WebviewWindowBuilder::new(
        &app,
        &label,
        WebviewUrl::App(presenter_query(&label).into()),
    )
    .title(if speaker {
        concat!(crate::app_name!(), " — Speaker view")
    } else {
        concat!(crate::app_name!(), " — Presentation")
    })
    // Decision D6: a new-window request never opens an app webview.
    .on_new_window(crate::app_new_window(app.clone(), &label))
    // A minimised speaker window or a covered audience window must keep the
    // talk's timers and clips running.
    .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
    // Decorated on purpose, unlike a popout: with one monitor this window is
    // dragged to a projector by hand, and a borderless window is awkward to move
    // and impossible to close if the renderer never seeds.
    .decorations(true);
    // LOGICAL default size only; any monitor geometry below is in the shared
    // desktop space and is applied through its setters after the build.
    builder = if speaker {
        builder.inner_size(1280.0, 800.0)
    } else {
        builder.inner_size(960.0, 600.0)
    };
    #[cfg(target_os = "windows")]
    {
        // Same first-paint story as the detached window: a fresh WebView2 surface
        // shows blank white until it is shown/focused, so build hidden and reveal
        // it in the deferred kick below.
        builder = builder.visible(false);
    }

    let win = builder
        .build()
        .map_err(|e| format!("build presenter window: {e}"))?;
    // The other windows raise their privacy curtains on this.
    announce_presenting(&app, None);

    // A window of this label that died unnoticed left nothing behind.
    fullscreen::forget(&label);
    // `desktop_space`'s setters, never the builder's logical ones: a monitor's
    // origin/size are PHYSICAL px outside macOS, and feeding those to a logical
    // setter multiplies them by the display scale — the bug that put a detached
    // window off-screen on every scaled display (#42).
    //
    // Placed here, pre-fullscreen. Going fullscreen is DEFERRED into the kick
    // below and deliberately not done here: the resize nudge that forces
    // WebKitGTK to paint at all was guarded by `is_fullscreen() == false`, so
    // whenever a second monitor was found the window was already fullscreen and
    // the nudge never ran — i.e. the workaround skipped exactly the case it
    // exists for, and first real use was a black projector (TODO V #97).
    if let Some(m) = target {
        cover(&win, m);
    }

    // Force the first paint, deferred so the webview has mounted. Same two
    // platform quirks the detached path documents: WebKitGTK presents an
    // unpainted BLACK GL surface until a genuine OS-level resize, WebView2 a
    // blank WHITE one until it is shown/focused.
    let nudge_app = app.clone();
    let nudge_label = label.clone();
    // A second monitor is a takeover either way; a single one only when the caller
    // asked for it. Both go through the deferred kick below rather than happening
    // here — see the placement note above.
    let go_fullscreen = !speaker && (target.is_some() || fullscreen.unwrap_or(false));
    std::thread::spawn(move || {
        let kick = |app: AppHandle, label: String, reveal: bool| {
            let app_main = app.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(w) = app_main.get_webview_window(&label) {
                    #[cfg(target_os = "windows")]
                    if reveal {
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                    // A fullscreen window must not be resized — that would drop it
                    // out of fullscreen — so the nudge only runs while the window
                    // is still windowed, which is now every window on its first
                    // kick.
                    if let Ok(false) = w.is_fullscreen() {
                        if let Ok(sz) = w.inner_size() {
                            let delta: i32 = if reveal { 1 } else { -1 };
                            let next = (sz.width as i32 + delta).max(1) as u32;
                            let _ = w.set_size(PhysicalSize::new(next, sz.height));
                        }
                    }
                }
            });
        };
        std::thread::sleep(std::time::Duration::from_millis(250));
        kick(nudge_app.clone(), nudge_label.clone(), true);
        std::thread::sleep(std::time::Duration::from_millis(50));
        kick(nudge_app.clone(), nudge_label.clone(), false);

        // Only now go fullscreen, on the monitor the window has already been
        // moved to — after the ±1 nudge has produced the genuine OS-level resize
        // WebKitGTK needs, and with the fullscreen transition as a second one.
        if go_fullscreen {
            std::thread::sleep(std::time::Duration::from_millis(50));
            let app_main = nudge_app.clone();
            let fs_label = nudge_label.clone();
            let _ = nudge_app.run_on_main_thread(move || {
                if let Some(w) = app_main.get_webview_window(&fs_label) {
                    let back = fullscreen::focus_back_to(&fs_label, target_index.is_some(), &caller);
                    fullscreen::enter_and_refocus(&app_main, &w, back, |w| {
                        fullscreen_on(w, target_index)
                    });
                }
            });
        }
    });

    Ok(label)
}

fn own_fullscreen(app: &AppHandle, label: &str, on: Option<bool>) -> String {
    let (tx, rx) = std::sync::mpsc::channel();
    on_window(app, label, move |w| {
        match on {
            Some(true) if !fullscreen::is_fullscreen(w) => fullscreen::enter(w),
            Some(false) => fullscreen::exit(w),
            _ => {}
        }
        let _ = tx.send(fullscreen::is_fullscreen(w));
    });
    let full = rx.recv().unwrap_or(false);
    if full { "fullscreen" } else { "windowed" }.to_string()
}

/// Move a presentation window to the next monitor and fullscreen it there —
/// the present window's answer to "it opened on the wrong screen". Returns the
/// monitor it went to, for the frontend to remember and hand back on the next
/// open; `None` when there is no other monitor (nothing moved).
///
/// Leaves fullscreen first, then places the window, then fullscreens it on the
/// new output after a beat: a window already fullscreen on one output is moved
/// unreliably by X11 window managers, and Wayland ignores the placement and
/// goes by the output named in the fullscreen request (`fullscreen_on`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn presenter_next_monitor(
    app: AppHandle,
    label: String,
) -> Result<Option<MonitorPick>, String> {
    if !valid_presenter_label(&label) {
        return Err("invalid presenter window label".into());
    }
    let Some(win) = app.get_webview_window(&label) else {
        return Ok(None);
    };
    let monitors = named_monitors(&app);
    let rects: Vec<MonitorRect> = monitors.iter().map(|(m, _)| *m).collect();
    let current = win.current_monitor().ok().flatten().map(|m| monitor_rect(&m));
    let Some(index) = next_monitor_index(&rects, current) else {
        return Ok(None);
    };
    let (target, name) = monitors[index].clone();
    move_window_to(&app, label, target, index, Fit::Fullscreen, None);
    Ok(Some(MonitorPick {
        name,
        x: target.x,
        y: target.y,
    }))
}

/// Swap the deck talk's two screens: the audience window `label` goes to the
/// monitor the CALLING window (the speaker's console) is on, and the caller to
/// the one the audience window left (`swap_screen_targets`). Returns the
/// audience window's new monitor, for the frontend to remember like
/// [`presenter_next_monitor`]'s; `None` when nothing moved.
///
/// The speaker window keeps the state it had: fullscreen stays fullscreen
/// (re-entered on the new output, as above), maximized stays maximized, and an
/// ordinary window is only placed at the new output's corner. Wayland ignores
/// that last placement — a client may not move its own toplevel — so there an
/// ordinary speaker window stays where it is.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn presenter_swap_screens(
    app: AppHandle,
    ctx: crate::tauri_host::Ctx,
    label: String,
) -> Result<Option<MonitorPick>, String> {
    if !valid_presenter_label(&label) {
        return Err("invalid presenter window label".into());
    }
    let app_core::Caller::Local(client) = &ctx.caller else {
        return Err("presenter_swap_screens: not a window".into());
    };
    let speaker_label = client.as_str().to_string();
    // The speaker's console: the main window, a popout, or a speaker window —
    // never the audience window itself or a PDF one.
    if speaker_label.starts_with("present-") && !is_speaker_label(&speaker_label) {
        return Err("presenter_swap_screens: called from a presentation window".into());
    }
    let Some(audience) = app.get_webview_window(&label) else {
        return Ok(None);
    };
    let speaker = app.get_webview_window(&speaker_label);
    let monitors = named_monitors(&app);
    let rects: Vec<MonitorRect> = monitors.iter().map(|(m, _)| *m).collect();
    let on = |w: &tauri::WebviewWindow| w.current_monitor().ok().flatten().map(|m| monitor_rect(&m));
    let Some((to, speaker_to)) =
        swap_screen_targets(&rects, on(&audience), speaker.as_ref().and_then(on))
    else {
        return Ok(None);
    };
    let (target, name) = monitors[to].clone();
    let back = fullscreen::focus_back_to(&label, true, &speaker_label);
    move_window_to(&app, label, target, to, Fit::Fullscreen, back);
    if let (Some(index), Some(w)) = (speaker_to, speaker.as_ref()) {
        // Read before anything moves: the fit the speaker window gets back.
        let fit = if fullscreen::is_fullscreen(w) {
            Fit::Fullscreen
        } else if w.is_maximized().unwrap_or(false) {
            Fit::Maximized
        } else {
            Fit::Keep
        };
        move_window_to(&app, speaker_label, monitors[index].0, index, fit, None);
    }
    Ok(Some(MonitorPick {
        name,
        x: target.x,
        y: target.y,
    }))
}

/// How a window moved by [`move_window_to`] fills its new monitor.
#[derive(Clone, Copy)]
enum Fit {
    Fullscreen,
    Maximized,
    /// Keep its size; only its top-left corner moves.
    Keep,
}

/// Move window `label` onto `target` (index `index` in `available_monitors()`
/// order) and give it `fit` there. Leaves fullscreen/maximized first, places
/// the window, then re-applies the fit after a beat: a window already
/// fullscreen on one output is moved unreliably by X11 window managers, and
/// Wayland ignores the placement and goes by the output named in the
/// fullscreen request (`fullscreen_on`). `back` gets the keyboard again after
/// the window goes fullscreen (macOS).
fn move_window_to(
    app: &AppHandle,
    label: String,
    target: MonitorRect,
    index: usize,
    fit: Fit,
    back: Option<String>,
) {
    let unzoom = fullscreen::unzoom_for(
        matches!(fit, Fit::Fullscreen),
        matches!(fit, Fit::Maximized),
        cfg!(target_os = "macos"),
    );
    let place = move |w: &tauri::WebviewWindow| {
        if unzoom == fullscreen::Unzoom::WithPlacement {
            let _ = w.unmaximize();
        }
        if matches!(fit, Fit::Fullscreen) {
            cover(w, target);
        } else {
            let _ = w.set_position(desktop_space::position(target.x, target.y));
        }
    };
    let main = app.clone();
    let refit = move |w: &tauri::WebviewWindow| match fit {
        Fit::Fullscreen => {
            fullscreen::enter_and_refocus(&main, w, back, |w| fullscreen_on(w, Some(index)))
        }
        Fit::Maximized => {
            let _ = w.maximize();
        }
        Fit::Keep => {}
    };
    if unzoom != fullscreen::Unzoom::Earlier {
        out_of_fullscreen(app, label, place, refit);
        return;
    }
    on_window(app, &label, |w| {
        let _ = w.unmaximize();
    });
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(REFIT_BEAT);
        out_of_fullscreen(&app, label, place, refit);
    });
}

/// Take window `label` out of fullscreen and run `place` on it, then `refit`
/// after a beat; both on the main thread. A window that went away is skipped.
#[cfg(not(target_os = "macos"))]
fn out_of_fullscreen(
    app: &AppHandle,
    label: String,
    place: impl FnOnce(&tauri::WebviewWindow) + Send + 'static,
    refit: impl FnOnce(&tauri::WebviewWindow) + Send + 'static,
) {
    on_window(app, &label, move |w| {
        let _ = w.set_fullscreen(false);
        place(w);
    });
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(REFIT_BEAT);
        on_window(&app, &label, refit);
    });
}

/// macOS animates a window out of its fullscreen Space for about a second, and
/// ignores or undoes a move made meanwhile, so `place` waits for AppKit to say
/// it is out. tao's own `is_fullscreen` is false from the moment it is asked.
#[cfg(target_os = "macos")]
fn out_of_fullscreen(
    app: &AppHandle,
    label: String,
    place: impl FnOnce(&tauri::WebviewWindow) + Send + 'static,
    refit: impl FnOnce(&tauri::WebviewWindow) + Send + 'static,
) {
    let app = app.clone();
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        on_window(&app, &label, move |w| {
            let _ = tx.send(fullscreen::leave(w));
        });
        if let Ok(Some(leaving)) = rx.recv() {
            leaving.wait(FULLSCREEN_EXIT_LIMIT);
        }
        on_window(&app, &label, place);
        std::thread::sleep(REFIT_BEAT);
        on_window(&app, &label, refit);
    });
}

/// Between placing a window and filling its new monitor.
const REFIT_BEAT: std::time::Duration = std::time::Duration::from_millis(150);

/// How long a move waits for a fullscreen exit that never reports its end.
#[cfg(target_os = "macos")]
const FULLSCREEN_EXIT_LIMIT: std::time::Duration = std::time::Duration::from_secs(3);

/// Run `f` on window `label` on the main thread, if it is still there.
fn on_window(app: &AppHandle, label: &str, f: impl FnOnce(&tauri::WebviewWindow) + Send + 'static) {
    let (main, label) = (app.clone(), label.to_string());
    let _ = app.run_on_main_thread(move || {
        if let Some(w) = main.get_webview_window(&label) {
            f(&w);
        }
    });
}

/// Close the audience window. Idempotent — a window already gone is the state the
/// caller wanted, so it is not an error (the presenter closes on unmount too,
/// which races the user closing it from the WM).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn close_presenter_window(app: AppHandle, label: String) -> Result<(), String> {
    if !valid_presenter_label(&label) {
        return Err("invalid presenter window label".into());
    }
    if let Some(win) = app.get_webview_window(&label) {
        #[cfg(target_os = "macos")]
        on_window(&app, &label, |w| {
            fullscreen::exit_simple(w);
        });
        // `destroy()`, not `close()`: `close()` fires the audience window's
        // `onCloseRequested`, which reports back that it went away — a message the
        // presenter that just asked for this does not need.
        let _ = win.destroy();
    }
    Ok(())
}

/// A deck talk window a scope change put away, and whether it was fullscreen:
/// hiding a window need not keep that, so showing it puts it back.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParkedTalk {
    pub label: String,
    pub fullscreen: bool,
    /// The monitor it was on, in `available_monitors()` order, so a fullscreen
    /// window comes back fullscreen on the same output.
    #[serde(default)]
    pub monitor: Option<usize>,
}

/// Whether `label` is a deck talk's window (speaker or audience), as opposed to
/// a PDF present window, which a scope change closes instead.
pub fn is_talk_label(label: &str) -> bool {
    valid_presenter_label(label) && !label.starts_with("present-pdf-")
}

/// Hide every deck talk window on screen and say which, for the scope being
/// left. Nothing is closed: the talk (its slide, timer, blank screen) keeps
/// running hidden until [`presenter_unpark_talks`] shows it again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn presenter_park_talks(app: AppHandle) -> Vec<ParkedTalk> {
    let monitors: Vec<MonitorRect> = named_monitors(&app).into_iter().map(|(m, _)| m).collect();
    let mut parked = Vec::new();
    for (label, win) in app.webview_windows() {
        // One still on its way to being hidden belongs to the scope that
        // parked it.
        if !is_talk_label(&label)
            || !win.is_visible().unwrap_or(false)
            || crate::platform::macos_hide::hide_pending(&label)
        {
            continue;
        }
        let fullscreen = fullscreen::is_fullscreen(&win);
        let monitor = win
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| monitor_rect(&m))
            .and_then(|c| monitors.iter().position(|m| (m.x, m.y) == (c.x, c.y)));
        if hide_talk(&app, &label, &win) {
            parked.push(ParkedTalk {
                label,
                fullscreen,
                monitor,
            });
        }
    }
    parked
}

/// Hide a talk window for a scope change.
#[cfg(not(target_os = "macos"))]
fn hide_talk(_: &AppHandle, _: &str, win: &tauri::WebviewWindow) -> bool {
    win.hide().is_ok()
}

/// Hiding a natively fullscreen window leaves a black Space behind, so macOS
/// hides it once it is out (`macos_hide`). Main thread (the sync command).
#[cfg(target_os = "macos")]
fn hide_talk(app: &AppHandle, label: &str, win: &tauri::WebviewWindow) -> bool {
    // Simple fullscreen leaves at once.
    fullscreen::exit_simple(win);
    crate::platform::macos_hide::hide_out_of_fullscreen(app, label.to_string());
    true
}

/// Show the talk windows [`presenter_park_talks`] hid. A window closed since
/// (the talk ended) is skipped; a label that is not a talk window is ignored.
///
/// Showing alone leaves WebKitGTK presenting a blank surface: a window shown
/// again at the size it had gets no genuine resize, the same first-paint
/// quirk the open path nudges past. That was a white projector after a
/// project switch and back. So a fullscreen window leaves and re-enters
/// fullscreen on its monitor (`move_window_to`), and a plain window gets the
/// ±1 px nudge. A maximized one is left alone, since a resize would
/// unmaximize it, and its map already resizes it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn presenter_unpark_talks(app: AppHandle, talks: Vec<ParkedTalk>) {
    let monitors: Vec<MonitorRect> = named_monitors(&app).into_iter().map(|(m, _)| m).collect();
    for talk in talks {
        if !is_talk_label(&talk.label) {
            continue;
        }
        let Some(win) = app.get_webview_window(&talk.label) else {
            continue;
        };
        crate::platform::macos_hide::cancel_pending_hide(&talk.label);
        let _ = win.show();
        if talk.fullscreen {
            match talk.monitor.and_then(|i| monitors.get(i).map(|m| (i, *m))) {
                Some((index, target)) => {
                    move_window_to(&app, talk.label, target, index, Fit::Fullscreen, None);
                }
                None => refullscreen_in_place(&app, talk.label),
            }
        } else if !win.is_maximized().unwrap_or(false) {
            nudge_size(&app, talk.label);
        }
    }
}

/// Leave fullscreen and re-enter it after a beat, wherever the window is: the
/// unpark repaint for a window whose monitor is gone or unknown.
fn refullscreen_in_place(app: &AppHandle, label: String) {
    out_of_fullscreen(app, label, |_| {}, fullscreen::enter);
}

/// Grow a windowed window by 1 px and shrink it back after a beat: the genuine
/// resize WebKitGTK needs to paint a surface that was just shown.
fn nudge_size(app: &AppHandle, label: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        for (delay, delta) in [(150u64, 1i32), (50, -1)] {
            std::thread::sleep(std::time::Duration::from_millis(delay));
            let app_main = app.clone();
            let label = label.clone();
            let _ = app.run_on_main_thread(move || {
                if let Some(w) = app_main.get_webview_window(&label) {
                    if let (false, Ok(sz)) = (fullscreen::is_fullscreen(&w), w.inner_size()) {
                        let next = (sz.width as i32 + delta).max(1) as u32;
                        let _ = w.set_size(PhysicalSize::new(next, sz.height));
                    }
                }
            });
        }
    });
}

// ── Keeping the projector awake ──────────────────────────────────────────────
//
// A 45-minute talk with a long Q&A pause has no pointer movement and no key
// presses, so the screensaver blanks the projector mid-answer. Nothing in the
// deck subsystem asked the OS not to, so it did.
//
// Every desktop gets the real thing, each through its own native spelling:
// Linux holds a `systemd-inhibit` child, macOS a `caffeinate` child, Windows a
// thread that asserted `SetThreadExecutionState`. The cost of being wrong here
// is asymmetric — an inhibit that never released would leave the user's machine
// unable to sleep for the rest of the session — so the holder lives in a mutex,
// is idempotent, and is released on the presenter's unmount, on a clean exit
// (`RunEvent::Exit` calls `presenter_release_sleep`), and — for a crash, where
// neither runs — by a lifetime tie each mechanism carries on its own: see the
// variants below.

/// What is keeping the machine awake. One variant per mechanism; dropping the
/// value is not enough on its own (a `Child` needs its kill), so release goes
/// through [`Inhibitor::release`].
enum Inhibitor {
    /// A long-lived child whose lifetime *is* the inhibition. Killing it
    /// releases. How a *crashed* Tabtivity releases it differs per OS:
    ///
    /// - Linux: `systemd-inhibit … cat` with a piped stdin whose write end
    ///   stays inside this `Child` (never taken). When Tabtivity dies the kernel
    ///   closes that end, `cat` reads EOF and exits, and `systemd-inhibit`
    ///   releases the lock and exits with it. Nothing else inherits the write
    ///   end: std's pipes are `O_CLOEXEC`. (A child does NOT die with its
    ///   parent by default — the previous `sleep infinity` outlived a crash —
    ///   and `PR_SET_PDEATHSIG` would follow the forking *thread*, not the
    ///   process, so it would drop mid-talk if the spawn ever moved off the
    ///   main thread.)
    /// - macOS: `caffeinate -w <our pid>` exits when the pid it watches does.
    #[cfg(not(target_os = "windows"))]
    Child(std::process::Child),
    /// A thread holding `ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED`.
    /// The execution state is per-*thread* and stays asserted while the thread
    /// lives, so the thread parks on this channel and clears the state when the
    /// sender is dropped. A crashed Tabtivity takes the thread with it, and the
    /// kernel drops a dead thread's request.
    #[cfg(target_os = "windows")]
    Thread(std::sync::mpsc::Sender<()>),
}

impl Inhibitor {
    fn release(self) {
        match self {
            #[cfg(not(target_os = "windows"))]
            Inhibitor::Child(mut child) => {
                let _ = child.kill();
                let _ = child.wait();
            }
            #[cfg(target_os = "windows")]
            Inhibitor::Thread(sender) => drop(sender),
        }
    }
}

/// The live inhibitor, if any. `None` = nothing is held.
static INHIBIT: std::sync::Mutex<Option<Inhibitor>> = std::sync::Mutex::new(None);

/// Clip the user-facing reason to something a desktop's "what is keeping this
/// machine awake" list can render: no control characters, at most 80 chars,
/// never empty.
fn inhibit_reason(reason: &str) -> String {
    let why: String = reason
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    if why.is_empty() {
        "Presenting".to_string()
    } else {
        why
    }
}

/// The `systemd-inhibit` argv (program excluded). The inhibited child is
/// `cat`, which blocks on a stdin pipe Tabtivity holds open — see
/// [`Inhibitor::Child`] for why that, and not `sleep infinity`, is the
/// lifetime tie. The reason is a single argv element (never a shell), since
/// the desktop's own "what is keeping this machine awake" UI shows it.
#[cfg(any(target_os = "linux", test))]
fn linux_inhibit_argv(reason: &str) -> Vec<String> {
    vec![
        "--what=idle:sleep".to_string(),
        concat!("--who=", crate::app_name!()).to_string(),
        format!("--why={}", inhibit_reason(reason)),
        "--mode=block".to_string(),
        "cat".to_string(),
    ]
}

/// Linux: `systemd-inhibit` with a long-lived child. `xdg-screensaver suspend
/// <window-id>` is the portable spelling and needs an X11 window id we do not
/// have here, so the inhibition lasts exactly as long as the child instead.
/// `None` when there is no `systemd-inhibit` on PATH.
#[cfg(target_os = "linux")]
fn acquire_inhibitor(reason: &str) -> Option<Inhibitor> {
    let child = crate::paths::command_no_window("systemd-inhibit")
        .args(linux_inhibit_argv(reason))
        // Piped, and the handle deliberately left in `child.stdin`: its write
        // end closing (release's kill, or Tabtivity dying) is what ends `cat`.
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    Some(Inhibitor::Child(child))
}

/// macOS: the system's own `caffeinate`, asserting "no display sleep" (`-d`) and
/// "no idle sleep" (`-i`). `-w <pid>` ties its lifetime to Tabtivity's: it exits on
/// its own the moment this process is gone, which is the crash-safety the Linux
/// child gets from its stdin pipe closing. Always present on macOS (it ships in
/// `/usr/bin`), so a `None` here means the spawn itself failed.
#[cfg(target_os = "macos")]
fn acquire_inhibitor(reason: &str) -> Option<Inhibitor> {
    // `caffeinate` shows no reason string anywhere; keep the parameter for the
    // shared signature and the log line.
    let _ = inhibit_reason(reason);
    let child = crate::paths::command_no_window("caffeinate")
        .args(["-d", "-i", "-w", &std::process::id().to_string()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    Some(Inhibitor::Child(child))
}

/// Windows: `SetThreadExecutionState` on a dedicated thread. The request is
/// per-thread, so the thread that asserts it must stay alive for as long as the
/// inhibition should hold — it parks on a channel and clears the state when the
/// holder is dropped. `None` when the assertion itself was refused.
#[cfg(target_os = "windows")]
fn acquire_inhibitor(reason: &str) -> Option<Inhibitor> {
    use windows::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };

    let _ = inhibit_reason(reason);
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<bool>();
    let spawned = std::thread::Builder::new()
        .name(concat!(crate::app_slug!(), "-presenter-awake").to_string())
        .spawn(move || {
            // SAFETY: plain Win32 call with no pointer arguments; a zero return
            // means the request was refused.
            let asserted = unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)
            };
            let ok = asserted.0 != 0;
            let _ = ready_tx.send(ok);
            if !ok {
                return;
            }
            // Parks until the sender is dropped (release, or app exit).
            let _ = rx.recv();
            // SAFETY: as above; clearing the flags is the documented release.
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        });
    if spawned.is_err() {
        return None;
    }
    match ready_rx.recv() {
        Ok(true) => Some(Inhibitor::Thread(tx)),
        _ => None,
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn acquire_inhibitor(reason: &str) -> Option<Inhibitor> {
    let _ = inhibit_reason(reason);
    None
}

/// Ask the OS not to blank the screen or sleep while a talk is on.
///
/// Falls back to reporting `false` rather than erroring — a talk must not fail to
/// start because a desktop has no inhibit mechanism, and a modal about it
/// mid-presentation would be worse than the thing it warns about.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn presenter_inhibit_sleep(reason: String) -> Result<bool, String> {
    let mut held = INHIBIT
        .lock()
        .map_err(|_| "inhibit lock poisoned".to_string())?;
    if held.is_some() {
        // Idempotent: two presenters (main window + a popout) share one.
        return Ok(true);
    }
    match acquire_inhibitor(&reason) {
        Some(inhibitor) => {
            *held = Some(inhibitor);
            Ok(true)
        }
        None => Ok(false),
    }
}

/// Release the inhibitor. Idempotent — nothing held is the state the caller
/// wanted, and the presenter's unmount races app exit's own release.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn presenter_release_sleep() -> Result<(), String> {
    let mut held = INHIBIT
        .lock()
        .map_err(|_| "inhibit lock poisoned".to_string())?;
    if let Some(inhibitor) = held.take() {
        inhibitor.release();
    }
    Ok(())
}

/// Fullscreen the presentation window on the monitor at `index` (into the
/// app's `available_monitors()` order), or on whichever it is on when there is
/// no index.
///
/// The `set_position(monitor origin)` + `set_fullscreen(true)` pair above is
/// how every desktop but one picks the output: the position lands the window
/// on it, the fullscreen takes it over. Wayland drops the position — a client
/// may not place its own toplevel — so the window stays on whatever output the
/// compositor opened it on (the speaker's, next to the main window) and
/// fullscreens *there*, leaving the projector showing the desktop. Wayland
/// does let a client name the output it wants to be fullscreen ON, which GTK
/// exposes as `gtk_window_fullscreen_on_monitor`; that is also honoured on X11
/// (`_NET_WM_FULLSCREEN_MONITORS`), so Linux takes it for both. GDK numbers
/// monitors the way tao enumerates them, so the index carries over.
///
/// Must run on the GTK main thread — the kick's `run_on_main_thread` closure.
#[cfg(target_os = "linux")]
fn fullscreen_on(w: &tauri::WebviewWindow, index: Option<usize>) {
    use gtk::prelude::*;
    if let (Some(i), Ok(gtk_win)) = (index, w.gtk_window()) {
        if let Some(screen) = gtk::gdk::Screen::default() {
            gtk_win.fullscreen_on_monitor(&screen, i as i32);
            return;
        }
    }
    let _ = w.set_fullscreen(true);
}

/// Windows and macOS: the `set_position` above already put the window on the
/// chosen monitor, so a plain fullscreen takes over the right one.
#[cfg(not(target_os = "linux"))]
fn fullscreen_on(w: &tauri::WebviewWindow, _index: Option<usize>) {
    fullscreen::enter(w);
}

fn monitor_rect(m: &tauri::Monitor) -> MonitorRect {
    let r = desktop_space::monitor_rect(m);
    MonitorRect {
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
    }
}

/// Put a windowed `win` over monitor `m`, for the fullscreen that follows.
fn cover(win: &tauri::WebviewWindow, m: MonitorRect) {
    let _ = win.set_position(desktop_space::position(m.x, m.y));
    let _ = win.set_size(desktop_space::size(m.w, m.h));
    // AppKit sizes a window from its bottom edge, so its top has moved.
    #[cfg(target_os = "macos")]
    let _ = win.set_position(desktop_space::position(m.x, m.y));
}

/// Every monitor with its name, in `available_monitors()` order — the order
/// `fullscreen_on`'s index counts in.
fn named_monitors(app: &AppHandle) -> Vec<(MonitorRect, Option<String>)> {
    app.available_monitors()
        .map(|ms| ms.iter().map(|m| (monitor_rect(m), m.name().cloned())).collect())
        .unwrap_or_default()
}

/// Resolve the monitor to hand the audience window, from the live app: its
/// index in `available_monitors()` order plus its rect. A remembered `pick`
/// wins while it is connected and there is a choice to make at all.
fn audience_monitor(
    app: &AppHandle,
    pick: Option<&MonitorPick>,
    speaker: &str,
) -> Option<(usize, MonitorRect)> {
    let named = named_monitors(app);
    let monitors: Vec<MonitorRect> = named.iter().map(|(m, _)| *m).collect();
    if let Some(index) = pick
        .filter(|_| monitors.len() >= 2)
        .and_then(|p| preferred_monitor_index(&named, p))
    {
        return Some((index, monitors[index]));
    }
    let main = app
        .get_webview_window(speaker)
        .or_else(|| app.get_webview_window(crate::services::window_service::MAIN_WINDOW_LABEL))
        .and_then(|w| w.current_monitor().ok().flatten())
        .map(|m| monitor_rect(&m));
    let index = choose_audience_monitor_index(&monitors, main)?;
    Some((index, monitors[index]))
}

// ── The privacy curtain ───────────────────────────────────────────────────────
//
// While a presentation window is open, every other app window draws an opaque
// curtain (`src/lib/window/privacyCurtain.ts`), so sharing the wrong window or
// the wrong screen in a call shares nothing (`docs/done/privacy_curtain_plan.md`).
// This side tells the windows when a presentation starts and ends, and sets the
// OS capture protection: Windows' `WDA_EXCLUDEFROMCAPTURE` and macOS'
// `NSWindowSharingNone` make a window black in captures, the share picker's
// thumbnail included — except that macOS 15's ScreenCaptureKit ignores it, so
// there the curtain is what covers. tao has no Linux equivalent (none exists on X11 or
// Wayland), so there the call does nothing and the curtain is the only cover.
//
// An app window's protection follows its own curtain (`privacy_curtain_set`):
// on while it is up, off when the user lifts it. A live browser window
// (`browser-*`) has no app IPC to draw a curtain with, so it is protected for
// as long as the presentation runs.

/// The event every window hears when presenting starts, ends or changes kind.
pub const PRESENTING_CHANGED: &str = "presenting-changed";

/// What `presenting_state` answers and `PRESENTING_CHANGED` carries.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentingState {
    pub presenting: bool,
    /// `"pdf"` or `"deck"` (`window_service::presenting_kind`).
    pub kind: Option<&'static str>,
    /// The setting `privacy_curtain_on_present` (unset is on).
    pub curtain: bool,
}

/// Whether the automatic curtain is on. An unreadable settings file reads as
/// on: the curtain is a cover, and a cover that drops on a bad file is no use.
pub fn curtain_on_present() -> bool {
    crate::storage::load_settings()
        .and_then(|s| s.privacy_curtain_on_present)
        .unwrap_or(true)
}

/// The state from the open windows; `excluding` is a window being destroyed,
/// which may still be listed.
fn presenting_state_of(app: &AppHandle, excluding: Option<&str>) -> PresentingState {
    let windows = app.webview_windows();
    let kind = crate::services::window_service::presenting_kind(
        windows
            .keys()
            .map(String::as_str)
            .filter(|l| Some(*l) != excluding),
    );
    PresentingState {
        presenting: kind.is_some(),
        kind,
        curtain: curtain_on_present(),
    }
}

/// Protect (or release) every live browser window from capture.
fn protect_browser_windows(app: &AppHandle, protected: bool) {
    for (label, win) in app.webview_windows() {
        if crate::services::window_service::is_browser_window(&label) {
            let _ = win.set_content_protected(protected);
        }
    }
}

/// Tell every window what is being presented now, and match the browser
/// windows' protection to it. Called when a present window opens, and from the
/// `Destroyed` hook in `desktop/run_events.rs` when one goes (`excluding` is that window).
pub fn announce_presenting(app: &AppHandle, excluding: Option<&str>) {
    use tauri::Emitter;
    let state = presenting_state_of(app, excluding);
    protect_browser_windows(app, state.presenting && state.curtain);
    let _ = app.emit(PRESENTING_CHANGED, state);
}

/// Whether a window opening now should start capture-protected: a popout
/// built mid-talk, before its renderer can raise its own curtain.
pub fn protect_new_window(app: &AppHandle) -> bool {
    let state = presenting_state_of(app, None);
    state.presenting && state.curtain
}

/// For a window that mounts mid-talk (a popout opened while presenting, a
/// reloaded renderer): what is being presented right now.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn presenting_state(app: AppHandle) -> PresentingState {
    presenting_state_of(&app, None)
}

/// The calling window raised (`up`) or lifted its curtain: match its capture
/// protection. The label is the CALLING webview's (`Ctx`), never a payload
/// value, and a presentation window is never protected — it is the one window
/// meant to be shared.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn privacy_curtain_set(app: AppHandle, ctx: crate::tauri_host::Ctx, up: bool) -> Result<(), String> {
    let app_core::Caller::Local(client) = &ctx.caller else {
        return Err("privacy_curtain_set: not a window".into());
    };
    let label = client.as_str();
    if label.starts_with("present-") {
        return Ok(());
    }
    let Some(win) = app.get_webview_window(label) else {
        return Ok(());
    };
    win.set_content_protected(up)
        .map_err(|e| format!("set capture protection: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scope_change_parks_deck_talk_windows_only() {
        assert!(is_talk_label("present-spk-1a2b"));
        assert!(is_talk_label("present-1a2b"));
        // A PDF present window is closed by the scope change, not parked.
        assert!(!is_talk_label("present-pdf-1a2b"));
        assert!(!is_talk_label("main"));
        assert!(!is_talk_label("detached-p1-g-1"));
    }

    #[test]
    fn a_parked_talk_crosses_in_camel_case() {
        let talk = ParkedTalk {
            label: "present-1a2b".into(),
            fullscreen: true,
            monitor: Some(1),
        };
        let json = serde_json::to_value(&talk).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "label": "present-1a2b", "fullscreen": true, "monitor": 1 })
        );
        assert_eq!(serde_json::from_value::<ParkedTalk>(json).unwrap(), talk);
        // A record from before the monitor was kept still reads.
        let old: ParkedTalk =
            serde_json::from_value(serde_json::json!({ "label": "present-1a2b", "fullscreen": false }))
                .unwrap();
        assert_eq!(old.monitor, None);
    }

    #[test]
    fn audience_monitor_index_names_the_chosen_output() {
        let monitors = [rect(0, 0), rect(1920, 0), rect(3840, 0)];
        // Main on the first → the second; main on the second → the first.
        assert_eq!(
            choose_audience_monitor_index(&monitors, Some(rect(0, 0))),
            Some(1)
        );
        assert_eq!(
            choose_audience_monitor_index(&monitors, Some(rect(1920, 0))),
            Some(0)
        );
        // Unknown main → the second; a single monitor → none.
        assert_eq!(choose_audience_monitor_index(&monitors, None), Some(1));
        assert_eq!(choose_audience_monitor_index(&monitors[..1], None), None);
    }

    fn rect(x: i32, y: i32) -> MonitorRect {
        MonitorRect {
            x,
            y,
            w: 1920,
            h: 1080,
        }
    }

    #[test]
    fn a_remembered_monitor_is_found_again() {
        let named = |x, n: &str| (rect(x, 0), Some(n.to_string()));
        let pick = |n: Option<&str>, x| MonitorPick {
            name: n.map(str::to_string),
            x,
            y: 0,
        };
        // Two identical panels share a name: the origin tells them apart.
        let ms = [named(0, "eDP-1"), named(1920, "DELL"), named(3840, "DELL")];
        assert_eq!(preferred_monitor_index(&ms, &pick(Some("DELL"), 3840)), Some(2));
        // Re-arranged: the name finds the panel at its new origin.
        assert_eq!(preferred_monitor_index(&ms, &pick(Some("eDP-1"), -1920)), Some(0));
        // Renamed by a driver update: the origin still finds it.
        assert_eq!(preferred_monitor_index(&ms, &pick(Some("HDMI-2"), 1920)), Some(1));
        // Unplugged: nothing, and the caller falls back to its default.
        assert_eq!(preferred_monitor_index(&ms, &pick(Some("BENQ"), 7680)), None);
        // An unnamed pick never matches an unnamed monitor by name alone.
        let unnamed = [(rect(0, 0), None), (rect(1920, 0), None)];
        assert_eq!(preferred_monitor_index(&unnamed, &pick(None, 7680)), None);
    }

    #[test]
    fn next_monitor_cycles_and_wraps() {
        let ms = [rect(0, 0), rect(1920, 0), rect(3840, 0)];
        assert_eq!(next_monitor_index(&ms, Some(rect(0, 0))), Some(1));
        assert_eq!(next_monitor_index(&ms, Some(rect(3840, 0))), Some(0));
        // Unknown current monitor → start at the first.
        assert_eq!(next_monitor_index(&ms, None), Some(0));
        assert_eq!(next_monitor_index(&ms, Some(rect(-500, 0))), Some(0));
        // One monitor: nowhere to go.
        assert_eq!(next_monitor_index(&ms[..1], Some(rect(0, 0))), None);
    }

    #[test]
    fn a_speaker_window_names_its_audience_window() {
        assert!(is_speaker_label("present-spk-1x2"));
        assert!(!is_speaker_label("present-1x2"));
        assert!(!is_speaker_label("present-pdf-1x2"));
        assert_eq!(audience_of_speaker("present-spk-1x2").as_deref(), Some("present-1x2"));
        assert_eq!(audience_of_speaker("present-1x2"), None);
        assert_eq!(audience_of_speaker("present-spk-"), None);
    }

    #[test]
    fn swapping_screens_trades_places_or_moves_the_audience_off_the_speaker() {
        let ms = [rect(0, 0), rect(1920, 0), rect(3840, 0)];
        // Apart: they trade places.
        assert_eq!(swap_screen_targets(&ms, Some(rect(0, 0)), Some(rect(1920, 0))), Some((1, Some(0))));
        assert_eq!(swap_screen_targets(&ms[..2], Some(rect(1920, 0)), Some(rect(0, 0))), Some((0, Some(1))));
        // Together (a windowed audience on the speaker's screen): only the
        // audience moves, off the speaker's screen.
        assert_eq!(swap_screen_targets(&ms, Some(rect(3840, 0)), Some(rect(3840, 0))), Some((0, None)));
        assert_eq!(swap_screen_targets(&ms, None, Some(rect(0, 0))), Some((1, None)));
        // Speaker unknown: the audience steps on.
        assert_eq!(swap_screen_targets(&ms, Some(rect(1920, 0)), None), Some((2, None)));
        assert_eq!(swap_screen_targets(&ms, None, None), Some((0, None)));
        // One monitor: nowhere to go.
        assert_eq!(swap_screen_targets(&ms[..1], Some(rect(0, 0)), Some(rect(0, 0))), None);
    }

    #[test]
    fn labels_are_validated() {
        assert!(valid_presenter_label("present-1a2b3c"));
        assert!(valid_presenter_label("present-A_b-9"));
        // The PDF present window shares the prefix — and must, since that prefix
        // is what `capabilities/default.json` grants window permissions by.
        assert!(valid_presenter_label("present-pdf-1a2b3c"));
        // Not a presenter window at all.
        assert!(!valid_presenter_label("main"));
        assert!(!valid_presenter_label("detached-p-g1"));
        // The prefix alone is not a label.
        assert!(!valid_presenter_label("present-"));
        // Path/query injection into the window URL.
        assert!(!valid_presenter_label("present-../../etc"));
        assert!(!valid_presenter_label("present-x?y=1"));
        assert!(!valid_presenter_label(&format!(
            "present-{}",
            "x".repeat(80)
        )));
    }

    #[test]
    fn query_carries_the_label() {
        assert_eq!(
            presenter_query("present-zz"),
            "index.html?present=present-zz"
        );
    }

    #[test]
    fn one_monitor_means_no_takeover() {
        assert_eq!(
            choose_audience_monitor(&[rect(0, 0)], Some(rect(0, 0))),
            None
        );
        assert_eq!(choose_audience_monitor(&[], None), None);
    }

    #[test]
    fn picks_the_monitor_the_main_window_is_not_on() {
        let ms = [rect(0, 0), rect(1920, 0)];
        assert_eq!(
            choose_audience_monitor(&ms, Some(rect(0, 0))),
            Some(rect(1920, 0))
        );
        assert_eq!(
            choose_audience_monitor(&ms, Some(rect(1920, 0))),
            Some(rect(0, 0))
        );
    }

    #[test]
    fn unknown_main_monitor_falls_back_to_the_second() {
        // Not the first: that is nearly always the built-in panel the speaker is
        // sitting at, i.e. the one surface the audience must NOT get.
        let ms = [rect(0, 0), rect(1920, 0), rect(3840, 0)];
        assert_eq!(choose_audience_monitor(&ms, None), Some(rect(1920, 0)));
    }

    #[test]
    fn linux_inhibit_blocks_on_cat_not_sleep() {
        let argv = linux_inhibit_argv("Talk\nwith\u{7} controls");
        assert_eq!(argv.last().map(String::as_str), Some("cat"));
        assert!(!argv.iter().any(|a| a == "sleep" || a == "infinity"));
        assert!(argv.contains(&"--mode=block".to_string()));
        let why = argv.iter().find(|a| a.starts_with("--why=")).unwrap();
        assert!(!why.chars().any(|c| c.is_control()), "{why}");
        let long = linux_inhibit_argv(&"x".repeat(500));
        let why = long.iter().find(|a| a.starts_with("--why=")).unwrap();
        assert_eq!(why.len(), "--why=".len() + 80);
    }

    /// The lifetime tie itself, without logind: a `cat` on a piped stdin exits
    /// once the write end is gone — which is what the kernel does to it when
    /// Tabtivity dies holding the handle.
    #[cfg(unix)]
    #[test]
    fn cat_exits_when_its_stdin_write_end_closes() {
        let mut child = std::process::Command::new("cat")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("cat is on every unix");
        drop(child.stdin.take());
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            if child.try_wait().unwrap().is_some() {
                break;
            }
            if std::time::Instant::now() >= deadline {
                let _ = child.kill();
                panic!("cat outlived its closed stdin");
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    #[test]
    fn releasing_an_unheld_inhibitor_is_not_an_error() {
        // The presenter's unmount races app exit's own release, and a talk that
        // never managed to inhibit at all (no systemd-inhibit on PATH) still
        // releases on the way out.
        assert!(presenter_release_sleep().is_ok());
        assert!(presenter_release_sleep().is_ok());
    }

    #[test]
    fn main_on_an_unknown_monitor_still_yields_one() {
        // The main window reported a monitor that is not in the list (a hot-plug
        // between the two reads). Any second screen beats refusing to open.
        let ms = [rect(0, 0), rect(1920, 0)];
        assert_eq!(
            choose_audience_monitor(&ms, Some(rect(-1080, 0))),
            Some(rect(0, 0))
        );
    }
}
