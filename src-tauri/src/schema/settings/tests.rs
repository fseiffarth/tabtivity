/// A settings file from before Lantern parses as Classic with calm off and
/// writes neither key back; set ones round-trip.
#[test]
fn the_lantern_fields_round_trip_and_stay_absent_when_unset() {
    let old: super::Settings = serde_json::from_str(r#"{"color_scheme":"dark"}"#).unwrap();
    assert_eq!((old.ui_style.as_deref(), old.lantern_calm), (None, None));
    let back = serde_json::to_value(&old).unwrap();
    assert!(back.get("ui_style").is_none());
    assert!(back.get("lantern_calm").is_none());
    let set: super::Settings = serde_json::from_str(r#"{"ui_style":"lantern","lantern_calm":true}"#).unwrap();
    let back = serde_json::to_value(&set).unwrap();
    assert_eq!(back["ui_style"], "lantern");
    assert_eq!(back["lantern_calm"], true);
    // Through `extra` before this field existed: no duplicate key now.
    assert!(!set.extra.contains_key("ui_style"));
}

/// A settings file from before **Apply marks directly** parses with the
/// switch unset (= on) and writes nothing new back; a set one round-trips.
#[test]
fn the_markup_direct_switch_round_trips_old_files() {
    let old: super::Settings = serde_json::from_str(r#"{"pdf_markup_ask":2}"#).unwrap();
    assert_eq!(old.pdf_markup_direct, None);
    assert!(serde_json::to_value(&old).unwrap().get("pdf_markup_direct").is_none());
    let off: super::Settings = serde_json::from_str(r#"{"pdf_markup_direct":false}"#).unwrap();
    assert_eq!(serde_json::to_value(&off).unwrap()["pdf_markup_direct"], serde_json::json!(false));
}

/// The serde key is a literal in the attribute; this ties it to the brand
/// module so the two cannot drift.
#[test]
fn the_mobile_host_key_is_the_brand_constant() {
    let json = format!(r#"{{"{}":{{"enabled":true}}}}"#, crate::brand::MOBILE_HOST_KEY);
    let s: super::Settings = serde_json::from_str(&json).unwrap();
    assert!(s.app_mobile_host.is_some());
    let back = serde_json::to_value(&s).unwrap();
    assert!(back.get(crate::brand::MOBILE_HOST_KEY).is_some());
}

/// The old key is NOT read here, and that is deliberate (no serde `alias`):
/// the migrator's `persisted-names` step renames it in the file before
/// anything reads it. Should a file still hold it — an older build wrote
/// the file afterwards — it is carried along untouched, never dropped, and
/// a file with BOTH keys still parses: with an alias it would fail as a
/// whole, and every reader falls back to empty defaults on a parse error.
#[test]
fn the_old_phone_host_key_is_carried_along_and_never_breaks_the_file() {
    if !crate::brand::PAIR.renamed() {
        return;
    }
    let old = crate::brand::LEGACY_MOBILE_HOST_KEY;
    let new = crate::brand::MOBILE_HOST_KEY;
    let only_old = format!(r#"{{"{old}":{{"enabled":true,"port":8742}},"theme":"dark"}}"#);
    let s: super::Settings = serde_json::from_str(&only_old).unwrap();
    assert!(s.app_mobile_host.is_none());
    let back = serde_json::to_value(&s).unwrap();
    assert_eq!(back[old]["port"], 8742, "an unknown key round-trips");
    assert!(back.get(new).is_none());

    let both = format!(r#"{{"{new}":{{"enabled":true}},"{old}":{{"enabled":false}},"theme":"dark"}}"#);
    let s: super::Settings = serde_json::from_str(&both).expect("both keys parse");
    assert!(s.app_mobile_host.is_some());
    let back = serde_json::to_value(&s).unwrap();
    assert_eq!(back[new]["enabled"], true);
    assert_eq!(back["theme"], "dark");
}

use super::Settings;

/// The experimental rule on an UNMARKED profile, backend side (the frontend
/// twin lives in `src/__tests__/shell/Experimental.test.ts`): unset still
/// defers to debug mode until the migration marks the profile, and an
/// explicit value wins in BOTH directions.
#[test]
fn unmarked_experimental_flags_default_to_debug_mode() {
    let off = Settings::default();
    assert!(!off.python_run_debug());
    assert!(!off.deck_presenter());
    assert!(!off.web_browser());

    let debug = Settings {
        debug: Some(true),
        ..Default::default()
    };
    assert!(debug.python_run_debug());
    assert!(debug.deck_presenter());
    assert!(debug.web_browser());

    let debug_but_off = Settings {
        debug: Some(true),
        python_run_debug: Some(false),
        ..Default::default()
    };
    assert!(!debug_but_off.python_run_debug());

    let opted_in = Settings {
        python_run_debug: Some(true),
        ..Default::default()
    };
    assert!(opted_in.python_run_debug());
}

/// Once a profile is marked `experimental_explicit`, Debug mode turns no
/// experiment on; an explicit value still wins in both directions.
#[test]
fn marked_experimental_flags_are_off_unless_ticked() {
    let marked_debug = Settings {
        debug: Some(true),
        experimental_explicit: Some(true),
        ..Default::default()
    };
    assert!(!marked_debug.python_run_debug());
    assert!(!marked_debug.deck_presenter());
    assert!(!marked_debug.web_browser());
    assert!(!marked_debug.copilot_completion());
    // Mail and the assistant are on by default, marked or not.
    assert!(marked_debug.mail_client());
    assert!(marked_debug.assistant_enabled());
    assert!(Settings::default().mail_client());
    assert!(Settings::default().assistant_enabled());

    let ticked = Settings {
        debug: Some(true),
        experimental_explicit: Some(true),
        web_browser: Some(true),
        copilot_completion: Some(true),
        mail_client: Some(false),
        ..Default::default()
    };
    assert!(ticked.web_browser());
    assert!(ticked.copilot_completion());
    assert!(!ticked.mail_client());

    // An explicit `false` marker is no marker: the old rule still holds.
    let unmarked = Settings {
        debug: Some(true),
        experimental_explicit: Some(false),
        ..Default::default()
    };
    assert!(unmarked.web_browser());
    assert!(unmarked.copilot_completion());
}

/// The marker is absent by default, an older settings file without it still
/// loads, it is a real field rather than an `extra` passenger, and it
/// survives a round trip.
#[test]
fn experimental_explicit_defaults_absent_and_round_trips() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(
        !raw.contains("experimental_explicit"),
        "default settings must omit experimental_explicit: {raw}"
    );
    let old: Settings =
        serde_json::from_str(r#"{"debug":true,"web_browser":true}"#).expect("parse old settings");
    assert_eq!(old.experimental_explicit, None);
    assert!(old.extra.is_empty(), "{:?}", old.extra.keys().collect::<Vec<_>>());
    let s: Settings =
        serde_json::from_str(r#"{"debug":true,"experimental_explicit":true}"#).expect("parse");
    assert_eq!(s.experimental_explicit, Some(true));
    assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys());
    let back: Settings =
        serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
    assert_eq!(back.experimental_explicit, Some(true));
    assert!(!back.web_browser());
}

/// The cockpit graduated out of the experiments: a profile that still carries
/// its old `cockpit` key must load, and the key rides in `extra` untouched
/// (nothing reads it any more).
#[test]
fn a_stored_cockpit_experiment_key_still_loads() {
    let s: Settings = serde_json::from_str(r#"{"cockpit":true,"experimental_explicit":true}"#)
        .expect("parse a profile that still has the cockpit key");
    assert_eq!(s.experimental_explicit, Some(true));
    assert_eq!(s.extra.get("cockpit"), Some(&serde_json::json!(true)));
}

/// The autocomplete delays round-trip, and a file without them loads and
/// writes back without the key.
#[test]
fn autocomplete_delays_round_trip_and_stay_absent_when_unset() {
    let old: Settings = serde_json::from_str(r#"{"language":"de"}"#).expect("an older file loads");
    assert_eq!(old.autocomplete_delay_ms, None);
    let written = serde_json::to_value(&old).unwrap();
    assert!(written.get("autocomplete_delay_ms").is_none(), "{written}");
    assert_eq!(written["language"], "de");

    let json = r#"{"autocomplete_delay_ms":{"ollama":400,"copilot":100,"later":1}}"#;
    let s: Settings = serde_json::from_str(json).expect("settings parse");
    let delays = s.autocomplete_delay_ms.clone().unwrap();
    assert_eq!((delays.ollama, delays.copilot), (Some(400), Some(100)));
    assert!(s.extra.is_empty(), "a real field, not an `extra` passenger");
    let back = serde_json::to_value(&s).unwrap();
    assert_eq!(back["autocomplete_delay_ms"], serde_json::json!({"ollama":400,"copilot":100,"later":1}));
    // One provider alone keeps the other absent.
    let one: Settings = serde_json::from_str(r#"{"autocomplete_delay_ms":{"copilot":200}}"#).unwrap();
    assert_eq!(serde_json::to_value(&one).unwrap()["autocomplete_delay_ms"], serde_json::json!({"copilot":200}));
}

/// A delay that is not a whole number of milliseconds (hand-edited, or
/// written by another client) is dropped, never a reason to fail the
/// whole file: `get_settings` would return an error and every reader that
/// falls back to defaults would run without the user's other settings.
#[test]
fn a_malformed_autocomplete_delay_is_dropped_not_fatal() {
    for bad in [
        r#"{"ollama":-5}"#,
        r#"{"ollama":600.5}"#,
        r#"{"copilot":"200"}"#,
        r#"{"ollama":99999999999}"#,
        r#"{"ollama":null,"copilot":true}"#,
        r#""fast""#,
        "7",
        "[600]",
        "null",
    ] {
        let json = format!(r#"{{"language":"de","autocomplete_delay_ms":{bad},"copilot_stay_signed_in":true}}"#);
        let s: Settings = serde_json::from_str(&json).unwrap_or_else(|e| panic!("{bad} failed the whole file: {e}"));
        assert_eq!(s.language.as_deref(), Some("de"), "{bad}");
        assert_eq!(s.copilot_stay_signed_in, Some(true), "{bad}");
        let delays = s.autocomplete_delay_ms.unwrap_or_default();
        assert_eq!((delays.ollama, delays.copilot), (None, None), "{bad}");
    }
    // The good half of a half-bad object stays, with its passengers.
    let s: Settings = serde_json::from_str(r#"{"autocomplete_delay_ms":{"ollama":-5,"copilot":400,"later":1}}"#).unwrap();
    let delays = s.autocomplete_delay_ms.clone().unwrap();
    assert_eq!((delays.ollama, delays.copilot), (None, Some(400)));
    assert_eq!(serde_json::to_value(&s).unwrap()["autocomplete_delay_ms"], serde_json::json!({"copilot":400,"later":1}));
    // The patch path (`merge_settings_patch`) parses a `Value`, not text.
    let patched: Settings = serde_json::from_value(serde_json::json!({"autocomplete_delay_ms":{"ollama":1.5,"copilot":100}})).unwrap();
    assert_eq!(patched.autocomplete_delay_ms.unwrap().copilot, Some(100));
}

/// "Stay signed in" is off unless written, and a real field.
#[test]
fn copilot_stay_signed_in_is_off_by_default_and_round_trips() {
    let old: Settings = serde_json::from_str("{}").unwrap();
    assert_eq!(old.copilot_stay_signed_in, None);
    assert!(serde_json::to_value(&old).unwrap().get("copilot_stay_signed_in").is_none());
    let on: Settings = serde_json::from_str(r#"{"copilot_stay_signed_in":true}"#).unwrap();
    assert!(on.extra.is_empty());
    assert_eq!(serde_json::to_value(&on).unwrap()["copilot_stay_signed_in"], true);
}

/// The browser's settings must be **named fields**, not `extra` passengers.
/// A key that only exists in the `#[serde(flatten)]` catch-all round-trips
/// perfectly and is invisible to `Settings::experimental()` and to every
/// typed reader — so the backend could never gate on it, and a misspelling
/// would be a silent no-op rather than a compile error. This test fails if
/// one is ever removed from the struct and left to ride in `extra`.
#[test]
fn the_browser_settings_are_real_fields_and_not_extra_passengers() {
    let json = r#"{
        "web_browser": true,
        "browser_home_url": "https://example.com/",
        "browser_search_template": "https://example.invalid/?q=%s",
        "browser_link_target": "in_app",
        "browser_restore_navigate": true
    }"#;
    let s: Settings = serde_json::from_str(json).expect("settings parse");
    assert_eq!(s.web_browser, Some(true));
    assert_eq!(s.browser_home_url.as_deref(), Some("https://example.com/"));
    assert_eq!(
        s.browser_search_template.as_deref(),
        Some("https://example.invalid/?q=%s")
    );
    assert_eq!(s.browser_link_target.as_deref(), Some("in_app"));
    assert_eq!(s.browser_restore_navigate, Some(true));
    assert!(
        s.extra.is_empty(),
        "a browser setting fell through to `extra`: {:?}",
        s.extra.keys().collect::<Vec<_>>()
    );
    assert!(s.web_browser());

    // And it survives a round trip, so an older file's keys are not dropped.
    let back: Settings =
        serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
    assert_eq!(back.browser_link_target.as_deref(), Some("in_app"));
}

/// Fast mode is **absent by default and never inferred**: a fresh
/// `settings.json` omits the key, and only an explicit `true` engages a mode
/// that removes features. It is a real named field rather than an `extra`
/// passenger so the frontend's `Settings` type declares it and a typo in the
/// key fails the round trip instead of being silently carried along.
#[test]
fn fast_mode_defaults_absent_and_is_a_real_field() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(
        !raw.contains("fast_mode"),
        "default settings must omit fast_mode: {raw}"
    );

    let off: Settings = serde_json::from_str(r#"{"fast_mode":false}"#).expect("parse");
    assert_eq!(off.fast_mode, Some(false));
    assert!(
        off.extra.is_empty(),
        "fast_mode fell through to `extra`: {:?}",
        off.extra.keys().collect::<Vec<_>>()
    );

    // An explicit `false` must survive a round trip as `false`, not be
    // normalized back to absent: the two read the same today, but a stored
    // `false` is what a deliberate "I turned this off" looks like.
    let s: Settings = serde_json::from_str(r#"{"fast_mode":true}"#).expect("parse");
    let back: Settings =
        serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
    assert_eq!(back.fast_mode, Some(true));
}

/// The sleeping-tabs delay is absent by default (the frontend reads 10
/// minutes), a real field rather than an `extra` passenger, and both an
/// explicit `0` (never) and a chosen value survive a round trip.
#[test]
fn sleep_tabs_after_min_defaults_absent_and_round_trips() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(
        !raw.contains("sleep_tabs_after_min"),
        "default settings must omit sleep_tabs_after_min: {raw}"
    );
    for n in [0u32, 30] {
        let s: Settings =
            serde_json::from_str(&format!(r#"{{"sleep_tabs_after_min":{n}}}"#)).expect("parse");
        assert_eq!(s.sleep_tabs_after_min, Some(n));
        assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys());
        let back: Settings =
            serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
        assert_eq!(back.sleep_tabs_after_min, Some(n));
    }
}

/// The three stop-agent-tab settings are absent by default (the frontend
/// reads its defaults), real fields rather than `extra` passengers, and an
/// explicit `0` (off) and a chosen value survive a round trip.
#[test]
fn stop_agent_tabs_settings_default_absent_and_round_trip() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(!raw.contains("stop_agent_tabs"), "default settings must omit stop_agent_tabs_*: {raw}");
    for n in [0u32, 30] {
        let s: Settings = serde_json::from_str(&format!(
            r#"{{"stop_agent_tabs_cap":{n},"stop_agent_tabs_idle_min":{n},"stop_agent_tabs_min_free_mb":{n}}}"#
        ))
        .expect("parse");
        assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys());
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
        assert_eq!(back.stop_agent_tabs_cap, Some(n));
        assert_eq!(back.stop_agent_tabs_idle_min, Some(n));
        assert_eq!(back.stop_agent_tabs_min_free_mb, Some(n));
    }
}

/// The shell scrollback is absent by default (the frontend reads 2,000),
/// an older settings file without it still loads, it is a real field
/// rather than an `extra` passenger, and a chosen value survives a round
/// trip.
#[test]
fn shell_scrollback_rows_defaults_absent_and_round_trips() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(
        !raw.contains("shell_scrollback_rows"),
        "default settings must omit shell_scrollback_rows: {raw}"
    );
    let old: Settings =
        serde_json::from_str(r#"{"sleep_tabs_after_min":10}"#).expect("parse old settings");
    assert_eq!(old.shell_scrollback_rows, None);
    for n in [1000u32, 10_000] {
        let s: Settings =
            serde_json::from_str(&format!(r#"{{"shell_scrollback_rows":{n}}}"#)).expect("parse");
        assert_eq!(s.shell_scrollback_rows, Some(n));
        assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys());
        let back: Settings =
            serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
        assert_eq!(back.shell_scrollback_rows, Some(n));
    }
}

/// Local-model mail reads are absent by default (off), a real field the MCP
/// policy can read, and an explicit `false` survives a round trip.
#[test]
fn root_mcp_mail_local_read_defaults_absent_and_is_a_real_field() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(!raw.contains("root_mcp_mail_local_read"), "{raw}");
    assert!(!Settings::default().root_mcp_mail_local_read());
    for (body, want) in [(r#"{"root_mcp_mail_local_read":true}"#, true), (r#"{"root_mcp_mail_local_read":false}"#, false)] {
        let s: Settings = serde_json::from_str(body).expect("parse");
        assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys().collect::<Vec<_>>());
        assert_eq!(s.root_mcp_mail_local_read(), want);
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
        assert_eq!(back.root_mcp_mail_local_read, Some(want));
    }
}

/// The mail tools' local-only companion is absent by default (reads off),
/// a real field rather than an `extra` passenger — so the MCP policy can
/// read it — and an explicit `false` survives a round trip as `false`.
#[test]
fn root_mcp_mail_local_only_defaults_absent_and_is_a_real_field() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(!raw.contains("root_mcp_mail_local_only"), "{raw}");
    assert!(!Settings::default().root_mcp_mail_local_only());

    for (body, want) in [(r#"{"root_mcp_mail_local_only":true}"#, true), (r#"{"root_mcp_mail_local_only":false}"#, false)] {
        let s: Settings = serde_json::from_str(body).expect("parse");
        assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys().collect::<Vec<_>>());
        assert_eq!(s.root_mcp_mail_local_only(), want);
        let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
        assert_eq!(back.root_mcp_mail_local_only, Some(want));
    }
    // Independent of the endpoint-wide switch and of mail itself.
    let s: Settings = serde_json::from_str(r#"{"root_mcp_mail_local_only":true}"#).unwrap();
    assert!(!s.root_mcp_local_only() && !s.root_mcp_mail());
}

/// The global Mail AI master switch (Group Q) is **absent by default** — a
/// fresh `settings.json` omits it, so nobody inherits a feature that runs a
/// model over their mail without turning it on. It is a real named field (not
/// an `extra` passenger), so `mail_ai_allow`, read in the backend sync, can be
/// gated on at all. The per-feature toggles moved to `schema::mail`.
#[test]
fn the_mail_ai_master_switch_defaults_absent_and_is_a_real_field() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(
        !raw.contains("mail_ai_allow"),
        "default settings must omit mail_ai_allow: {raw}"
    );

    let s: Settings = serde_json::from_str(r#"{"mail_ai_allow":true}"#).expect("parse");
    assert_eq!(s.mail_ai_allow, Some(true));
    assert!(
        s.extra.is_empty(),
        "mail_ai_allow fell through to `extra`: {:?}",
        s.extra.keys().collect::<Vec<_>>()
    );
}

#[test]
fn agent_fence_defaults_on_with_documented_paths_and_preserves_empty_override() {
    let defaults = Settings::default();
    assert!(!defaults.agent_fence_cargo_credentials.unwrap_or(false));
    let publishing: Settings = serde_json::from_str(r#"{"agent_fence_cargo_credentials":true}"#).unwrap();
    assert_eq!(publishing.agent_fence_cargo_credentials, Some(true));
    assert_eq!(serde_json::to_value(&publishing).unwrap()["agent_fence_cargo_credentials"], true);
    // The root fence's project view: off unless written, and it round-trips.
    assert!(!defaults.root_fence_projects_readable());
    assert!(serde_json::to_value(&defaults).unwrap().get("root_fence_projects_readable").is_none());
    let reading: Settings = serde_json::from_str(r#"{"root_fence_projects_readable":true}"#).unwrap();
    assert!(reading.root_fence_projects_readable());
    assert_eq!(defaults.agent_fence_paths(), super::default_agent_fence_paths(crate::paths::OsKind::current()));
    // A Mac adds its toolchain homes (2442z); elsewhere the shared list.
    let shared: Vec<String> = super::DEFAULT_AGENT_FENCE_PATHS.iter().map(|path| (*path).to_string()).collect();
    assert_eq!(super::default_agent_fence_paths(crate::paths::OsKind::Unix), shared);
    assert_eq!(super::default_agent_fence_paths(crate::paths::OsKind::Windows), shared);
    let mac = super::default_agent_fence_paths(crate::paths::OsKind::Macos);
    assert!(mac.starts_with(&shared) && mac.contains(&"~/Library/pnpm".to_string()) && mac.contains(&"~/.volta".to_string()));

    let off: Settings =
        serde_json::from_str(r#"{"agent_fence":false,"agent_fence_paths":[]}"#)
            .expect("agent fence settings parse");
    // The old switch round-trips but decides nothing any more.
    assert_eq!(off.agent_fence, Some(false));
    assert!(off.agent_fence_paths().is_empty());
    assert!(off.extra.is_empty());
}
