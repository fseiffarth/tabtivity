use super::*;

/// The "default ON, only an explicit false opts out" trio: tmux for local
/// tabs, headless connections, and remote control. An older
/// `settings.json` without the keys keeps today's behaviour.
#[test]
fn default_on_switches_read_absent_as_on_and_only_explicit_false_as_off() {
    let absent = Settings::default();
    assert!(absent.persist_local_sessions());
    assert!(absent.connections_headless());
    assert!(absent.agent_remote_control());
    assert!(absent.daily_stats_recap());
    assert!(absent.daily_release_check());
    assert!(absent.agent_cache_trim());
    assert_eq!(absent.color_scheme(), "light_lavender");

    let off: Settings = serde_json::from_str(
        r#"{"persist_local_sessions":false,"connections_headless":false,
            "agent_remote_control":false,"daily_stats_recap":false,"daily_release_check":false,"agent_cache_trim":false,
            "color_scheme":"soft_dark"}"#,
    )
    .unwrap();
    assert!(!off.persist_local_sessions());
    assert!(!off.connections_headless());
    assert!(!off.agent_remote_control());
    assert!(!off.daily_stats_recap());
    assert!(!off.daily_release_check());
    assert!(!off.agent_cache_trim());
    assert_eq!(off.color_scheme(), "soft_dark");
    assert!(off.extra.is_empty(), "{:?}", off.extra.keys().collect::<Vec<_>>());
}

/// Live pages are the one browser surface that stays off in debug mode:
/// unset means off everywhere, even on an unmarked profile where the flag
/// that enables the browser still follows Debug mode.
#[test]
fn browser_live_pages_stay_off_even_in_debug_mode() {
    let debug = Settings {
        debug: Some(true),
        ..Default::default()
    };
    assert!(debug.web_browser());
    assert!(!debug.browser_live_pages());
    let marked = Settings {
        debug: Some(true),
        experimental_explicit: Some(true),
        ..Default::default()
    };
    assert!(!marked.web_browser());
    assert!(!marked.browser_live_pages());
    let on = Settings {
        browser_live_pages: Some(true),
        ..Default::default()
    };
    assert!(on.browser_live_pages());
}

/// GPU compositing is absent by default, a real field (not an `extra`
/// passenger), round-trips, and stays off in debug mode on an unmarked
/// profile.
#[test]
fn gpu_compositing_defaults_absent_and_round_trips() {
    let raw = serde_json::to_string(&Settings::default()).unwrap();
    assert!(!raw.contains("gpu_compositing"), "default settings must omit it: {raw}");
    let debug = Settings {
        debug: Some(true),
        ..Default::default()
    };
    assert!(!debug.gpu_compositing());
    let s: Settings = serde_json::from_str(r#"{"gpu_compositing":true}"#).expect("parse");
    assert!(s.gpu_compositing());
    assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys());
    let back: Settings =
        serde_json::from_str(&serde_json::to_string(&s).unwrap()).expect("round trip");
    assert_eq!(back.gpu_compositing, Some(true));
}

/// `window_state` written before `maximized` existed reads as not
/// maximized, and there is no `fullscreen` key to strand the window with.
#[test]
fn window_state_defaults_maximized_off_and_has_no_fullscreen_key() {
    let w: WindowState = serde_json::from_str(r#"{"x":10,"y":20,"w":800,"h":600}"#).unwrap();
    assert!(!w.maximized);
    let out = serde_json::to_value(w).unwrap();
    assert!(out.get("fullscreen").is_none());
    assert_eq!(out["maximized"], false);
    let s: Settings =
        serde_json::from_str(r#"{"window_state":{"x":0,"y":0,"w":1,"h":1,"maximized":true}}"#)
            .unwrap();
    assert!(s.window_state.unwrap().maximized);
}

/// A chord writes only the modifiers that are on, and reads a missing
/// modifier as off — the JSON stays compact and older files load.
#[test]
fn chords_write_only_the_modifiers_that_are_on() {
    let c: ChordDescriptor = serde_json::from_str(r#"{"key":"k","ctrl":true}"#).unwrap();
    assert!(c.ctrl && !c.shift && !c.alt && !c.meta);
    assert_eq!(
        serde_json::to_value(&c).unwrap(),
        serde_json::json!({"key":"k","ctrl":true})
    );
    let plain = ChordDescriptor {
        key: "F9".into(),
        ..Default::default()
    };
    assert_eq!(serde_json::to_value(&plain).unwrap(), serde_json::json!({"key":"F9"}));
    // AltGr round-trips under its frontend name.
    let gr: ChordDescriptor = serde_json::from_str(r#"{"key":"Tab","altGr":true}"#).unwrap();
    assert!(gr.alt_gr && !gr.alt);
    assert_eq!(serde_json::to_value(&gr).unwrap(), serde_json::json!({"key":"Tab","altGr":true}));
}

/// The per-type viewer prefs and the alert sources are all tri-state and
/// write nothing by default — so a fresh install's file carries neither a
/// spurious `false` (alerts: absent means ON) nor a spurious `true`.
#[test]
fn viewer_prefs_and_alert_sources_write_nothing_by_default() {
    assert_eq!(serde_json::to_value(ViewerPref::default()).unwrap(), serde_json::json!({}));
    assert_eq!(serde_json::to_value(AlertSources::default()).unwrap(), serde_json::json!({}));
    let src: AlertSources = serde_json::from_str(r#"{"mail":false}"#).unwrap();
    assert_eq!(src.mail, Some(false));
    assert!(src.events.is_none() && src.tasks.is_none());
    let pref: ViewerPref =
        serde_json::from_str(r#"{"autocomplete":true,"font_size":14.5,"hover_preview":false}"#)
            .unwrap();
    assert_eq!(pref.font_size, Some(14.5));
    assert_eq!(pref.hover_preview, Some(false));
    assert!(pref.spell_check.is_none());
}

/// The Mobile host block is off by default, loads from `{}`, and writes
/// its mail gates only when they have been set.
#[test]
fn mobile_host_settings_default_off_and_omit_unset_gates() {
    let m: AppMobileHostSettings = serde_json::from_str("{}").unwrap();
    assert!(!m.enabled);
    assert!(m.mail_actions.is_none() && m.mail_reply.is_none());
    assert_eq!(
        serde_json::to_value(&m).unwrap(),
        serde_json::json!({"enabled": false})
    );
    let s: Settings = serde_json::from_str(
        concat!(r#"{""#, crate::app_slug!(), r#"_mobile_host":{"enabled":true,"port":8443,"mail_reply":true}}"#),
    )
    .unwrap();
    let host = s.app_mobile_host.unwrap();
    assert_eq!(host.port, Some(8443));
    assert_eq!(host.mail_reply, Some(true));
    assert!(host.mail_actions.is_none(), "reply and actions are independent");
}

/// The phone's local-model switch: unset stays unset (which means on), and
/// an explicit `false` survives a read → write.
#[test]
fn mobile_host_local_models_switch_round_trips() {
    let key = crate::brand::MOBILE_HOST_KEY;
    let s: Settings = serde_json::from_str(&format!(r#"{{"{key}":{{"enabled":true}}}}"#)).unwrap();
    assert!(s.app_mobile_host.as_ref().unwrap().local_models.is_none());
    let back = serde_json::to_value(&s).unwrap();
    // Pin the object first: on a wrong key `back[key]` is `Null`, whose
    // `.get` is `None` too, and the absence check would pass vacuously.
    assert_eq!(back[key]["enabled"], serde_json::json!(true));
    assert!(back[key].get("local_models").is_none(), "absent stays absent");

    let s: Settings = serde_json::from_str(&format!(
        r#"{{"{key}":{{"enabled":true,"local_models":false}}}}"#
    ))
    .unwrap();
    assert_eq!(s.app_mobile_host.as_ref().unwrap().local_models, Some(false));
    let written = serde_json::to_value(&s).unwrap();
    assert_eq!(written[key]["local_models"], serde_json::json!(false), "written as false");
    let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    assert_eq!(back.app_mobile_host.unwrap().local_models, Some(false));
}

/// `global_apps` entries keep foreign keys through `extra`, and a settings
/// file with keys this build does not know round-trips them untouched.
#[test]
fn unknown_settings_keys_survive_a_round_trip() {
    let raw = r#"{"global_apps":{"code":{"exec":"code","visible":true,"icon":"vscode"}},
                  "some_future_setting":{"a":[1,2]}}"#;
    let s: Settings = serde_json::from_str(raw).unwrap();
    assert_eq!(s.global_apps.as_ref().unwrap()["code"].extra["icon"], "vscode");
    assert_eq!(s.extra["some_future_setting"]["a"][1], 2);
    let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    assert_eq!(back.extra["some_future_setting"]["a"][1], 2);
    assert_eq!(back.global_apps.unwrap()["code"].extra["icon"], "vscode");
}

/// `agent_api_key_clis` is optional on the way in and absent on the way
/// out when unset, so a settings file from before it existed is untouched.
#[test]
fn agent_api_key_clis_round_trip_and_stay_absent_when_unset() {
    let raw = r#"{"root_mcp_agents":["claude"],"disabled_agents":["codex"]}"#;
    let s: Settings = serde_json::from_str(raw).unwrap();
    assert!(s.agent_api_key_clis.is_none());
    let out = serde_json::to_string(&s).unwrap();
    assert!(!out.contains("agent_api_key_clis"), "{out}");
    assert!(out.contains("disabled_agents"), "{out}");

    let s: Settings = serde_json::from_str(r#"{"agent_api_key_clis":["claude","gemini"]}"#).unwrap();
    let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    assert_eq!(back.agent_api_key_clis.unwrap(), ["claude", "gemini"]);
}

/// `agent_api_limits` likewise: absent when unset, numbers kept as they are.
#[test]
fn agent_api_limits_round_trip_and_stay_absent_when_unset() {
    let s: Settings = serde_json::from_str(r#"{"agent_api_key_clis":["claude"]}"#).unwrap();
    assert!(s.agent_api_limits.is_none());
    assert!(!serde_json::to_string(&s).unwrap().contains("agent_api_limits"));
    let s: Settings = serde_json::from_str(r#"{"agent_api_limits":{"anthropic":20,"gemini":7.5}}"#).unwrap();
    let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    let limits = back.agent_api_limits.unwrap();
    assert_eq!(limits["anthropic"], 20.0);
    assert_eq!(limits["gemini"], 7.5);
}

/// The token limits (#2389) beside a USD map from an older build: both
/// round-trip, and neither appears while unset.
#[test]
fn agent_api_token_limits_round_trip_beside_the_old_usd_ones() {
    let s: Settings = serde_json::from_str(r#"{"agent_api_key_clis":["claude"]}"#).unwrap();
    assert!(s.agent_api_token_limits.is_none());
    assert!(!serde_json::to_string(&s).unwrap().contains("agent_api_token_limits"));
    let s: Settings = serde_json::from_str(
        r#"{"agent_api_limits":{"anthropic":20},"agent_api_token_limits":{"anthropic":5000000,"gemini":250000}}"#,
    )
    .unwrap();
    let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    assert_eq!(back.agent_api_limits.unwrap()["anthropic"], 20.0);
    let tokens = back.agent_api_token_limits.unwrap();
    assert_eq!(tokens["anthropic"], 5_000_000);
    assert_eq!(tokens["gemini"], 250_000);
}

/// The custom endpoints are absent until one exists, and round-trip.
#[test]
fn agent_api_custom_endpoints_round_trip_and_stay_absent_when_unset() {
    let s: Settings = serde_json::from_str(r#"{"agent_api_token_limits":{"anthropic":5}}"#).unwrap();
    assert!(s.agent_api_custom_endpoints.is_none());
    assert!(!serde_json::to_string(&s).unwrap().contains("agent_api_custom_endpoints"));
    let raw = r#"{"agent_api_custom_endpoints":[{"slot":2,"label":"Lab","base_url":"https://llm.example.org/v1","models":["m-1","m-2"]},{"slot":3,"label":"No list","base_url":"http://127.0.0.1:8080"}]}"#;
    let s: Settings = serde_json::from_str(raw).unwrap();
    let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    let list = back.agent_api_custom_endpoints.unwrap();
    assert_eq!(list.len(), 2);
    assert_eq!(
        list[0],
        CustomEndpoint {
            slot: 2,
            label: "Lab".into(),
            base_url: "https://llm.example.org/v1".into(),
            models: vec!["m-1".into(), "m-2".into()]
        }
    );
    assert!(list[1].models.is_empty(), "a missing list reads as empty");
    // An empty list is written as it is, not dropped.
    let s = Settings { agent_api_custom_endpoints: Some(Vec::new()), ..Settings::default() };
    assert!(serde_json::to_string(&s).unwrap().contains("\"agent_api_custom_endpoints\":[]"));
}

/// `ide_launchers` is optional on the way in and absent on the way out
/// when unset, so a settings file from before it existed is untouched.
#[test]
fn ide_launchers_round_trip_and_stay_absent_when_unset() {
    let s: Settings = serde_json::from_str("{}").unwrap();
    assert!(s.ide_launchers.is_none());
    assert!(!serde_json::to_string(&s).unwrap().contains("ide_launchers"));

    let raw = r#"{"ide_launchers":{"pycharm":"/opt/pycharm/bin/pycharm.sh"}}"#;
    let s: Settings = serde_json::from_str(raw).unwrap();
    let back: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    assert_eq!(back.ide_launchers.unwrap()["pycharm"], "/opt/pycharm/bin/pycharm.sh");
}

/// The assistant's flag and options are named fields that an older
/// settings file does without, and both survive a round trip with the
/// unknown keys a newer build wrote beside them.
#[test]
fn assistant_settings_round_trip_and_stay_absent_when_unset() {
    let old: Settings = serde_json::from_str(r#"{"debug":true}"#).unwrap();
    assert!(old.assistant.is_none() && old.assistant_settings.is_none());
    let raw = serde_json::to_string(&old).unwrap();
    assert!(!raw.contains("assistant"), "{raw}");
    assert!(old.extra.is_empty());

    let raw = r#"{"assistant":true,"assistant_settings":{"default_cli":"claude","default_model":"m","future":1,
        "search":{"kind":"searxng","searxng_url":"http://s.example/","future":2}}}"#;
    let s: Settings = serde_json::from_str(raw).unwrap();
    assert!(s.extra.is_empty(), "fell through to `extra`: {:?}", s.extra.keys());
    let block = s.assistant_settings.as_ref().unwrap();
    assert_eq!(block.default_cli.as_deref(), Some("claude"));
    assert_eq!(block.search.as_ref().unwrap().searxng_url.as_deref(), Some("http://s.example/"));
    let back: serde_json::Value = serde_json::to_value(&s).unwrap();
    assert_eq!(back["assistant_settings"]["future"], 1);
    assert_eq!(back["assistant_settings"]["search"]["future"], 2);
    assert_eq!(back["assistant"], true);
}

/// The assistant is on by default (unset is on, Debug mode or not), an
/// explicit value wins. The phone gate adds `assistant_access`, which is
/// on unless written `false`.
#[test]
fn the_assistant_gates_follow_the_flag_and_the_phone_switch() {
    assert!(Settings::default().assistant_enabled());
    assert!(Settings::default().assistant_phone_open());
    let marked = Settings { debug: Some(true), experimental_explicit: Some(true), ..Default::default() };
    assert!(marked.assistant_enabled());
    let unmarked_debug = Settings { debug: Some(true), ..Default::default() };
    assert!(unmarked_debug.assistant_enabled());
    let on = Settings { assistant: Some(true), ..Default::default() };
    assert!(on.assistant_enabled() && on.assistant_phone_open(), "the phone switch is on unless written false");
    let host = |access: Option<bool>| AppMobileHostSettings { assistant_access: access, ..Default::default() };
    for (access, open) in [(None, true), (Some(true), true), (Some(false), false)] {
        let s = Settings { assistant: Some(true), app_mobile_host: Some(host(access)), ..Default::default() };
        assert!(s.assistant_enabled());
        assert_eq!(s.assistant_phone_open(), open, "{access:?}");
    }
    let off = Settings { assistant: Some(false), debug: Some(true), app_mobile_host: Some(host(Some(true))), ..Default::default() };
    assert!(!off.assistant_enabled() && !off.assistant_phone_open(), "the flag outranks the switch");
    // The key is the phone switch's, under the brand-built host key.
    let json = format!(r#"{{"{}":{{"assistant_access":false}}}}"#, crate::brand::MOBILE_HOST_KEY);
    let s: Settings = serde_json::from_str(&json).unwrap();
    assert_eq!(s.app_mobile_host.unwrap().assistant_access, Some(false));
}

/// `local_runtimes` is a real field: absent stays absent, a record of a
/// kind this build does not know and an entry of the wrong shape load and
/// write back as they were, and neither makes the file unreadable.
#[test]
fn local_runtimes_round_trip_with_unknown_kinds_and_odd_entries() {
    let old: Settings = serde_json::from_str(r#"{"language":"de"}"#).unwrap();
    assert!(old.local_runtimes.is_none());
    assert!(serde_json::to_value(&old).unwrap().get("local_runtimes").is_none());

    let json = r#"{"local_runtimes":[
        {"id":"rt-abc123","kind":"lmstudio","base_url":"http://127.0.0.1:1234","label":"LM"},
        {"id":"rt-future1","kind":"vllm_native","base_url":"http://127.0.0.1:8000","later":{"x":1}},
        {"id":"rt-odd","kind":"openai_compat","base_url":7},
        "not even an object"
    ]}"#;
    let s: Settings = serde_json::from_str(json).expect("odd entries never make the file unreadable");
    assert!(s.extra.is_empty(), "a real field, not an `extra` passenger: {:?}", s.extra.keys());
    let list = s.local_runtimes.clone().unwrap();
    assert!(matches!(&list[0], LocalRuntimeEntry::Record(r) if r.kind == "lmstudio" && r.label.as_deref() == Some("LM")));
    assert!(matches!(&list[1], LocalRuntimeEntry::Record(r) if r.kind == "vllm_native" && r.extra.contains_key("later")));
    assert!(matches!(&list[2], LocalRuntimeEntry::Unreadable(_)));
    assert_eq!(list[2].id(), Some("rt-odd"));
    assert_eq!(list[3].id(), None);
    let back = serde_json::to_value(&s).unwrap();
    let want: Value = serde_json::from_str(json).unwrap();
    assert_eq!(back["local_runtimes"], want["local_runtimes"]);
}

/// A runtime on a connected machine (no `base_url`) is its own shape, with
/// and without its optional fields, and round-trips as written; an entry
/// with both `base_url` and `host` stays a record carrying `host` as an
/// extra (refused later); an existing record is untouched by the new shape.
#[test]
fn host_bound_runtimes_round_trip_beside_records() {
    let json = r#"{"local_runtimes":[
        {"id":"rt-abc123","kind":"openai_compat","base_url":"http://127.0.0.1:8000","label":"Here","listener_uid":1500},
        {"id":"rt-host01","kind":"openai_compat","host":"alice@gpu.example:22","remote_port":8000},
        {"id":"rt-host02","kind":"openai_compat","label":"vLLM","host":"@gpu.example:2222","remote_port":8001,
         "remote_prefix":"/engines","remote_listener_uid":2001,"later":{"x":1}},
        {"id":"rt-both01","kind":"openai_compat","base_url":"http://127.0.0.1:8000","host":"@gpu.example:22","remote_port":8000},
        {"id":"rt-port99","kind":"openai_compat","host":"@gpu.example:22","remote_port":70000}
    ]}"#;
    let s: Settings = serde_json::from_str(json).unwrap();
    let list = s.local_runtimes.clone().unwrap();
    assert!(matches!(&list[0], LocalRuntimeEntry::Record(r) if r.listener_uid == Some(1500)));
    assert!(matches!(&list[1], LocalRuntimeEntry::HostBound(r)
        if r.host == "alice@gpu.example:22" && r.remote_port == 8000 && r.remote_prefix.is_none() && r.label.is_none()));
    assert!(matches!(&list[2], LocalRuntimeEntry::HostBound(r)
        if r.remote_prefix.as_deref() == Some("/engines") && r.remote_listener_uid == Some(2001) && r.extra.contains_key("later")));
    assert!(matches!(&list[3], LocalRuntimeEntry::Record(r) if r.extra.contains_key("host")), "both: a record with a stray host");
    assert!(matches!(&list[4], LocalRuntimeEntry::Unreadable(_)), "a port that is not a port is kept as written");
    assert_eq!(list.iter().map(LocalRuntimeEntry::id).collect::<Vec<_>>(), [Some("rt-abc123"), Some("rt-host01"), Some("rt-host02"), Some("rt-both01"), Some("rt-port99")]);
    let back = serde_json::to_value(&s).unwrap();
    let want: Value = serde_json::from_str(json).unwrap();
    assert_eq!(back["local_runtimes"], want["local_runtimes"]);
    // An existing record writes back the same bytes.
    let one = r#"{"id":"rt-abc123","kind":"lmstudio","base_url":"http://127.0.0.1:1234","listener_uid":7,"label":"LM","parallel":4}"#;
    let entry: LocalRuntimeEntry = serde_json::from_str(one).unwrap();
    assert_eq!(serde_json::to_string(&entry).unwrap(), one);
}

/// What a build from before host-bound runtimes does with one: its entry
/// type was `Record | Unreadable`, and a `Record` needs a string
/// `base_url`, so the entry falls to `Unreadable` — kept as written (its id
/// still read, so it is listed as invalid and can be removed), never
/// dialled.
#[test]
fn an_older_build_keeps_a_host_bound_entry_as_written() {
    #[derive(Debug, Serialize, Deserialize)]
    #[serde(untagged)]
    enum OlderEntry {
        Record(LocalRuntimeSetting),
        Unreadable(Value),
    }
    let raw = serde_json::json!({"id":"rt-host01","kind":"openai_compat","host":"@gpu.example:22","remote_port":8000,"remote_prefix":"/x"});
    let older: OlderEntry = serde_json::from_value(raw.clone()).unwrap();
    assert!(matches!(&older, OlderEntry::Unreadable(v) if v.get("id").and_then(Value::as_str) == Some("rt-host01")));
    assert_eq!(serde_json::to_value(&older).unwrap(), raw);
}
