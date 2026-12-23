use super::*;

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
