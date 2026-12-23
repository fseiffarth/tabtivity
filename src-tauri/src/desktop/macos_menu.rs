//! The macOS menu bar: what is in it, as data, and its builder. Linux and
//! Windows get none.

/// One item of the explicit macOS menu bar, as data — so the one decision that
/// matters (what is in it, and what is not) is testable on Linux, where the
/// builder below cannot even compile.
#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MacMenuItem {
    About,
    Services,
    Hide,
    HideOthers,
    /// Tabtivity's own "Quit Tabtivity" (⌘Q, id [`MAC_MENU_QUIT_ID`]), not the
    /// predefined `terminate:` one.
    Quit,
    Undo,
    Redo,
    Cut,
    Copy,
    Paste,
    SelectAll,
    Minimize,
    Fullscreen,
    Separator,
}

#[cfg(any(target_os = "macos", test))]
const MAC_MENU_QUIT_ID: &str = concat!(crate::app_slug!(), "-quit");

/// The macOS menu bar: (submenu title, items). Tauri would otherwise install
/// its default menu, and that one is wrong for Tabtivity in two ways:
///
/// - It binds **⌘W to Close Window**. The webview sees the key first, but from
///   a terminal or editor the frontend used to let it pass, and the menu then
///   closed the main window — i.e. quit the whole app — for a "close tab".
///   So there is **no Close Window item anywhere** here, and ⌘W is the
///   frontend's close-tab (`useKeyboard`).
/// - Its Quit is `terminate:`, which skips the window's close handler (layout
///   flush, tmux reap). The custom Quit closes the main window instead, so
///   AppShell's `onCloseRequested` teardown runs, then `RunEvent::Exit`.
///
/// The **Edit submenu is mandatory**: its predefined Copy/Paste dispatch
/// `copy:`/`paste:` to WKWebView, which is how ⌘C/⌘V reach xterm and every
/// input. A frontend ⌘V handler instead would double-paste.
#[cfg(any(target_os = "macos", test))]
fn macos_menu_plan() -> Vec<(&'static str, Vec<MacMenuItem>)> {
    use MacMenuItem::*;
    vec![
        (
            crate::brand::DISPLAY,
            vec![About, Separator, Services, Separator, Hide, HideOthers, Separator, Quit],
        ),
        ("Edit", vec![Undo, Redo, Separator, Cut, Copy, Paste, SelectAll]),
        ("Window", vec![Minimize, Fullscreen]),
    ]
}

#[cfg(feature = "desktop")]
#[cfg(target_os = "macos")]
fn build_macos_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
    type Item = Box<dyn IsMenuItem<tauri::Wry>>;

    let mut submenus: Vec<Submenu<tauri::Wry>> = Vec::new();
    for (title, entries) in macos_menu_plan() {
        let mut items: Vec<Item> = Vec::new();
        for entry in entries {
            let item: Item = match entry {
                MacMenuItem::About => Box::new(PredefinedMenuItem::about(app, None, None)?),
                MacMenuItem::Services => Box::new(PredefinedMenuItem::services(app, None)?),
                MacMenuItem::Hide => Box::new(PredefinedMenuItem::hide(app, None)?),
                MacMenuItem::HideOthers => Box::new(PredefinedMenuItem::hide_others(app, None)?),
                MacMenuItem::Quit => Box::new(MenuItem::with_id(
                    app,
                    MAC_MENU_QUIT_ID,
                    concat!("Quit ", crate::app_name!()),
                    true,
                    Some("CmdOrCtrl+Q"),
                )?),
                MacMenuItem::Undo => Box::new(PredefinedMenuItem::undo(app, None)?),
                MacMenuItem::Redo => Box::new(PredefinedMenuItem::redo(app, None)?),
                MacMenuItem::Cut => Box::new(PredefinedMenuItem::cut(app, None)?),
                MacMenuItem::Copy => Box::new(PredefinedMenuItem::copy(app, None)?),
                MacMenuItem::Paste => Box::new(PredefinedMenuItem::paste(app, None)?),
                MacMenuItem::SelectAll => Box::new(PredefinedMenuItem::select_all(app, None)?),
                MacMenuItem::Minimize => Box::new(PredefinedMenuItem::minimize(app, None)?),
                MacMenuItem::Fullscreen => Box::new(PredefinedMenuItem::fullscreen(app, None)?),
                MacMenuItem::Separator => Box::new(PredefinedMenuItem::separator(app)?),
            };
            items.push(item);
        }
        let refs: Vec<&dyn IsMenuItem<tauri::Wry>> = items.iter().map(|i| i.as_ref()).collect();
        submenus.push(Submenu::with_items(app, title, true, &refs)?);
    }
    let refs: Vec<&dyn IsMenuItem<tauri::Wry>> = submenus
        .iter()
        .map(|s| s as &dyn IsMenuItem<tauri::Wry>)
        .collect();
    Menu::with_items(app, &refs)
}

/// macOS: install the explicit menu bar (see [`macos_menu_plan`]) and route its
/// custom Quit through the main window's close, so the frontend teardown runs.
#[cfg(feature = "desktop")]
#[cfg(target_os = "macos")]
pub(crate) fn with_macos_menu(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .menu(build_macos_menu)
        .on_menu_event(|app, event| {
            if event.id().0 != MAC_MENU_QUIT_ID {
                return;
            }
            use tauri::Manager;
            match app.get_webview_window("main") {
                Some(main) => {
                    if main.close().is_err() {
                        app.exit(0);
                    }
                }
                None => app.exit(0),
            }
        })
}

/// Linux and Windows get no menu bar: Tauri installs none there, and one would
/// draw into Windows' undecorated overlay header.
#[cfg(feature = "desktop")]
#[cfg(not(target_os = "macos"))]
pub(crate) fn with_macos_menu(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macos_menu_never_offers_close_window_and_keeps_edit() {
        let plan = macos_menu_plan();
        let titles: Vec<&str> = plan.iter().map(|(t, _)| *t).collect();
        assert_eq!(titles, [crate::brand::DISPLAY, "Edit", "Window"]);
        // No item of any submenu is a window close (⌘W is the frontend's).
        for (_, items) in &plan {
            for item in items {
                assert!(!format!("{item:?}").contains("Close"), "{item:?}");
            }
        }
        // Edit carries the four ⌘-editing items xterm and inputs rely on.
        let edit = &plan[1].1;
        for needed in [MacMenuItem::Copy, MacMenuItem::Paste, MacMenuItem::Cut, MacMenuItem::SelectAll] {
            assert!(edit.contains(&needed), "{needed:?}");
        }
        // Exactly one Quit, in the app menu, and it is Tabtivity's own.
        let quits: usize = plan
            .iter()
            .map(|(_, items)| items.iter().filter(|i| **i == MacMenuItem::Quit).count())
            .sum();
        assert_eq!(quits, 1);
        assert_eq!(plan[0].1.last(), Some(&MacMenuItem::Quit));
        assert!(!MAC_MENU_QUIT_ID.is_empty());
        assert!(plan[2].1.contains(&MacMenuItem::Minimize));
        assert!(plan[2].1.contains(&MacMenuItem::Fullscreen));
    }
}
