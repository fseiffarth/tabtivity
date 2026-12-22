use super::*;

/// `core_state` keys the singletons by type. Two aliases over one
/// underlying type (`Arc<Mutex<HashMap<String, …>>>` twice, say) would
/// make `manage` panic at startup — which this build cannot observe, so
/// hold the list here. Keep it in step with `core_state`'s parameters.
#[test]
fn core_state_types_are_distinct() {
    use std::any::TypeId;
    let ids = [
        TypeId::of::<RegistryState>(),
        TypeId::of::<WindowRegistryState>(),
        TypeId::of::<WorkspaceStateArc>(),
        TypeId::of::<commands::fs_watch::FsWatchState>(),
        TypeId::of::<services::remote::RemotePoolState>(),
        TypeId::of::<services::remote_sync::SyncManifestState>(),
        TypeId::of::<services::sync_auto::AutoSyncState>(),
        TypeId::of::<services::git_peer::GitPeerRegistry>(),
        TypeId::of::<services::worker_sync::WorkerSyncState>(),
        TypeId::of::<commands::disk_usage::DuScanState>(),
        TypeId::of::<commands::mail::MailState>(),
        TypeId::of::<commands::caldav::CalDavState>(),
        TypeId::of::<services::usage_stats::UsageWatchState>(),
        TypeId::of::<commands::mobile_control::MobileDesktopState>(),
        TypeId::of::<services::pick_grants::PickGrantsState>(),
    ];
    let distinct: std::collections::HashSet<_> = ids.iter().collect();
    assert_eq!(distinct.len(), ids.len(), "two managed singletons share a type");
}

/// tauri-utils merges `tauri.macos.conf.json` over the base config with RFC
/// 7396 merge-patch, which REPLACES arrays: a `windows` array there drops
/// every key of the base window it does not repeat. `visible: false` is the
/// one that matters — the window must stay hidden until
/// `restore_main_window` has placed it.
#[test]
fn every_window_config_starts_hidden() {
    for (name, text) in [
        ("tauri.conf.json", include_str!("../tauri.conf.json")),
        ("tauri.macos.conf.json", include_str!("../tauri.macos.conf.json")),
    ] {
        let conf: serde_json::Value = serde_json::from_str(text).unwrap();
        let windows = conf["app"]["windows"].as_array().unwrap();
        assert!(!windows.is_empty(), "{name}");
        for w in windows {
            assert_eq!(w["visible"], serde_json::Value::Bool(false), "{name}: {w}");
        }
    }
}

/// WebKit suspends a hidden or minimised window's page after about five
/// minutes; the main window's page runs scheduled prompts, auto-continue and
/// the phone's requests. Read through Tauri's own type, so a key it stops
/// knowing fails here.
#[cfg(feature = "desktop")]
#[test]
fn the_macos_main_window_is_never_throttled_in_the_background() {
    use tauri::utils::config::{BackgroundThrottlingPolicy, WindowConfig};
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.macos.conf.json")).unwrap();
    let windows: Vec<WindowConfig> = serde_json::from_value(conf["app"]["windows"].clone()).unwrap();
    let main = windows.iter().find(|w| w.label == services::window_service::MAIN_WINDOW_LABEL).unwrap();
    assert_eq!(main.background_throttling, Some(BackgroundThrottlingPolicy::Disabled));
}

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

#[test]
fn renderer_reload_budget_allows_five() {
    assert!((0..MAX_RENDERER_RELOADS).all(renderer_reload_allowed));
    assert!(!renderer_reload_allowed(MAX_RENDERER_RELOADS));
    assert!(!renderer_reload_allowed(u32::MAX));
}

#[test]
fn renderer_reload_budgets_are_per_window() {
    let mut counts = std::collections::BTreeMap::new();
    // A popout crash-looping spends only its own budget …
    for _ in 0..MAX_RENDERER_RELOADS {
        assert!(bump_renderer_reloads(&mut counts, "detached-p-g1"));
    }
    assert!(!bump_renderer_reloads(&mut counts, "detached-p-g1"));
    // … and the main window still gets all of its reloads.
    for _ in 0..MAX_RENDERER_RELOADS {
        assert!(bump_renderer_reloads(&mut counts, "main"));
    }
    assert!(!bump_renderer_reloads(&mut counts, "main"));
}
