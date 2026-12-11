use super::*;
use crate::schema::Settings;
use serde_json::json;

fn settings_with(entries: serde_json::Value) -> Settings {
    serde_json::from_value(json!({ "local_runtimes": entries })).expect("settings parse")
}

fn record(id: &str, kind: &str, base_url: &str) -> serde_json::Value {
    json!({ "id": id, "kind": kind, "base_url": base_url })
}

// ── Addresses (decision 3) ──────────────────────────────────────────────────

#[test]
fn a_base_url_is_plain_http_with_a_port_and_a_plain_path() {
    let ok = |raw: &str| validate_base_url(raw, false).unwrap();
    assert_eq!(ok("http://127.0.0.1:1234").url(), "http://127.0.0.1:1234");
    assert_eq!(ok("127.0.0.1:1234/").url(), "http://127.0.0.1:1234", "no scheme, trailing slash");
    assert_eq!(ok("HTTP://LocalHost:8080/v1/").url(), "http://localhost:8080", "a trailing /v1 is the routes'");
    assert_eq!(ok("http://[::1]:1234/v1").addr(), "[::1]:1234");
    let dmr = ok("http://127.0.0.1:12434/engines/v1");
    assert_eq!((dmr.addr().as_str(), dmr.prefix.as_str()), ("127.0.0.1:12434", "/engines"));
    assert_eq!(ok("0.0.0.0:1234").host, "127.0.0.1", "a bind address reads as loopback");
    assert_eq!(ok("[::]:1234").host, "::1");
    assert!(ok("http://127.0.0.1:1234").loopback);
}

#[test]
fn a_base_url_refuses_what_changes_what_the_feature_is() {
    let err = |raw: &str| validate_base_url(raw, false).unwrap_err();
    assert!(err("https://127.0.0.1:1234").starts_with(HTTPS_REFUSED), "never a downgrade");
    assert!(err("HTTPS://127.0.0.1:1234").starts_with(HTTPS_REFUSED));
    assert!(err("gpu-box.example:1234").starts_with(REMOTE_REFUSED));
    assert!(err("http://far-box.example:1234").starts_with(REMOTE_REFUSED));
    let remote = validate_base_url("http://gpu-box.example:1234", true).unwrap();
    assert!(!remote.loopback, "with the opt-in another machine is allowed");
    for raw in [
        "",
        "ftp://127.0.0.1:1234",
        "127.0.0.1",
        "http://localhost/v1",
        "127.0.0.1:0",
        "127.0.0.1:99999",
        "::1:1234",
        "[zz]:1234",
        "[::1]",
        "user@127.0.0.1:1234",
        "127.0.0.1:1234/v1?x=1",
        "127.0.0.1:1234/#x",
        "127.0.0.1:1234/a%2fb",
        "127.0.0.1:1234/../x",
        "127.0.0.1:1234/a//b",
        "127.0.0.1:1234\\x",
        "127.0.0.1:1234\r\nHost: evil",
        "127.0.0.1:1234/a b",
        "127.0.0.1:1234/\"x",
        "exa_mple:1234",
    ] {
        assert!(err(raw).starts_with(INVALID_URL), "{raw:?}: {}", err(raw));
    }
    let long = format!("127.0.0.1:1234/{}", "a".repeat(MAX_BASE_URL_BYTES));
    assert!(err(&long).starts_with(INVALID_URL));
}

// ── Saved records, validated at read (decision 2) ───────────────────────────

#[test]
fn every_field_is_validated_at_read() {
    let s = settings_with(json!([
        record("rt-good01", "lmstudio", "http://127.0.0.1:1234"),
        record("rt-tls001", "openai_compat", "https://127.0.0.1:8000"),
        record("rt-far001", "openai_compat", "http://gpu-box.example:8000"),
        record("rt-port01", "openai_compat", "127.0.0.1"),
        { "id": "rt-label1", "kind": "openai_compat", "base_url": "127.0.0.1:8000", "label": "bad\nname" },
        record("Rt-UPPER", "openai_compat", "127.0.0.1:8000"),
    ]));
    let good = runtime_for_in(false, Some(&s), "rt-good01").unwrap();
    assert_eq!((good.kind, good.base.url()), (RuntimeKind::LmStudio, "http://127.0.0.1:1234".to_string()));
    assert_eq!(good.target().addr, "127.0.0.1:1234");
    assert!(runtime_for_in(false, Some(&s), "rt-tls001").unwrap_err().starts_with(HTTPS_REFUSED));
    assert!(runtime_for_in(false, Some(&s), "rt-far001").unwrap_err().starts_with(REMOTE_REFUSED));
    assert!(runtime_for_in(false, Some(&s), "rt-port01").unwrap_err().starts_with(INVALID_URL));
    assert!(runtime_for_in(false, Some(&s), "rt-label1").unwrap_err().starts_with(INVALID_LABEL));
    assert_eq!(runtime_for_in(false, Some(&s), "Rt-UPPER").unwrap_err(), UNKNOWN_RUNTIME, "not a runtime id");
    assert_eq!(runtime_for_in(false, Some(&s), "rt-absent").unwrap_err(), UNKNOWN_RUNTIME);
    assert_eq!(runtime_for_in(false, None, "rt-good01").unwrap_err(), UNKNOWN_RUNTIME, "no settings, no runtimes");

    // The remote opt-in is read with the record: off again, the record is out.
    let mut on = s.clone();
    on.ollama_allow_remote_host = Some(true);
    assert!(runtime_for_in(false, Some(&on), "rt-far001").is_ok());

    let listed = list_in(&s);
    assert_eq!(listed.len(), 6);
    assert_eq!(listed[0].status, EntryStatus::Ok);
    assert_eq!(listed[0].base_url.as_deref(), Some("http://127.0.0.1:1234"));
    assert!(listed[1..].iter().all(|r| r.status == EntryStatus::Invalid && r.base_url.is_none() && r.problem.is_some()));
}

#[test]
fn an_unknown_kind_is_kept_listed_and_never_dialled() {
    let s = settings_with(json!([record("rt-future", "vllm_native", "http://127.0.0.1:8000")]));
    assert_eq!(runtime_for_in(false, Some(&s), "rt-future").unwrap_err(), UNSUPPORTED_KIND);
    let listed = list_in(&s);
    assert_eq!(listed[0].status, EntryStatus::UnsupportedKind);
    assert_eq!(listed[0].kind, "vllm_native");
    assert_eq!(listed[0].base_url, None);
    assert_eq!(draft("vllm_native", "127.0.0.1:8000", None, None, false).unwrap_err(), UNSUPPORTED_KIND);
}

#[test]
fn an_id_two_entries_share_or_an_unreadable_entry_is_refused() {
    let s = settings_with(json!([
        record("rt-twice1", "lmstudio", "127.0.0.1:1234"),
        record("rt-twice1", "openai_compat", "127.0.0.1:9999"),
        { "id": "rt-junk01", "kind": 5 },
        "not an object",
    ]));
    assert!(runtime_for_in(false, Some(&s), "rt-twice1").unwrap_err().starts_with(INVALID_RECORD));
    assert!(runtime_for_in(false, Some(&s), "rt-junk01").unwrap_err().starts_with(INVALID_RECORD));
    let listed = list_in(&s);
    assert_eq!(listed.len(), 3, "an entry without a string id is not listed");
    assert!(listed.iter().all(|r| r.status == EntryStatus::Invalid));
}

#[test]
fn a_hosted_server_has_no_runtimes() {
    let s = settings_with(json!([record("rt-good01", "lmstudio", "127.0.0.1:1234")]));
    assert_eq!(runtime_for_in(true, Some(&s), "rt-good01").unwrap_err(), SERVER_REFUSED);
}

#[test]
fn ollama_and_reserved_scopes_are_never_runtime_ids() {
    for id in ["ollama", "Ollama", "root", "assistant", "host", "rt-", "rt-abc", "rt-ABCD", "rt-ab_cd", "rt-ab/cd", &format!("rt-{}", "a".repeat(33))] {
        assert!(!id_ok(id), "{id}");
    }
    assert!(id_ok("rt-abcd") && id_ok("rt-0a1b2c3d4e"));
    let s = settings_with(json!([record("ollama", "openai_compat", "127.0.0.1:11434")]));
    assert_eq!(runtime_for_in(false, Some(&s), "ollama").unwrap_err(), UNKNOWN_RUNTIME);
    assert_eq!(list_in(&s)[0].status, EntryStatus::Invalid);
    for _ in 0..50 {
        let id = fresh_id(&[]).unwrap();
        assert!(id_ok(&id) && id.len() == 13, "{id}");
    }
}

// ── Add and remove (patch_json, rev += 1) ───────────────────────────────────

#[test]
fn add_and_remove_round_trip_what_they_do_not_own() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    let on_disk = json!({
        "language": "de",
        "rev": 7,
        "local_runtimes": [
            { "id": "rt-future", "kind": "vllm_native", "base_url": "http://127.0.0.1:8000", "later": [1, 2] },
            "not an object"
        ]
    });
    std::fs::write(&path, serde_json::to_string(&on_disk).unwrap()).unwrap();

    let d = draft("lmstudio", "http://localhost:1234/v1", Some("  LM  "), Some(1500), false).unwrap();
    let added = add_at(&path, &d).unwrap();
    assert!(id_ok(&added.id));
    assert_eq!((added.label.as_deref(), added.base_url.as_deref()), (Some("LM"), Some("http://localhost:1234")));
    assert!(add_at(&path, &d).unwrap_err().starts_with(DUPLICATE));

    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(read["rev"], 8, "the revision moved, so a stale whole-document save is refused");
    assert_eq!(read["local_runtimes"][0], on_disk["local_runtimes"][0], "an unknown kind is kept as written");
    assert_eq!(read["local_runtimes"][1], on_disk["local_runtimes"][1]);
    assert_eq!(read["local_runtimes"][2]["listener_uid"], 1500);
    assert_eq!(read["language"], "de");

    assert_eq!(remove_at(&path, &added.id), Ok(true));
    assert_eq!(remove_at(&path, &added.id), Ok(false));
    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(read["rev"], 9, "only a removal that removed moves it");
    assert_eq!(read["local_runtimes"], on_disk["local_runtimes"]);

    assert_eq!(remove_at(&path, "rt-future"), Ok(true), "an entry this build cannot use can still be removed");
}

#[test]
fn an_absent_key_stays_absent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    std::fs::write(&path, r#"{"language":"de"}"#).unwrap();
    assert_eq!(remove_at(&path, "rt-abcd1234"), Ok(false));
    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert!(read.get("local_runtimes").is_none() && read.get("rev").is_none(), "{read}");
    assert!(list_in(&serde_json::from_value(read).unwrap()).is_empty());

    let d = draft("openai_compat", "127.0.0.1:8000", Some(""), None, false).unwrap();
    assert_eq!(d.label, None, "an empty name is no name");
    let added = add_at(&path, &d).unwrap();
    assert_eq!(remove_at(&path, &added.id), Ok(true));
    let read: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert!(read.get("local_runtimes").is_none(), "an emptied list leaves the key absent: {read}");
}

#[test]
fn a_full_list_refuses_another() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.json");
    for port in 0..MAX_RUNTIMES {
        add_at(&path, &draft("openai_compat", &format!("127.0.0.1:{}", 8000 + port), None, None, false).unwrap()).unwrap();
    }
    let err = add_at(&path, &draft("openai_compat", "127.0.0.1:7999", None, None, false).unwrap()).unwrap_err();
    assert!(err.starts_with(TOO_MANY), "{err}");
}

// ── The generic kind ────────────────────────────────────────────────────────

#[test]
fn a_listing_offers_only_ids_fit_for_argv_paths_and_toml() {
    let body = json!({ "data": [
        { "id": "qwen3-coder:30b", "context_length": 32768 },
        { "id": "org/model@sha256:abc", "meta": { "n_ctx_train": 4096 } },
        { "id": "qwen3-coder:30b" },
        { "id": "has space" },
        { "id": " lead" },
        { "id": "../escape" },
        { "id": "/abs" },
        { "id": "quote\"" },
        { "id": "line\nbreak" },
        { "id": "x".repeat(MAX_MODEL_ID_BYTES + 1) },
        { "id": 5 },
        { "nothing": true },
        { "id": "huge-ctx", "max_model_len": 1_000_000_000u64 }
    ]});
    let models = models_in_body(&body);
    let ids: Vec<&str> = models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["qwen3-coder:30b", "org/model@sha256:abc", "huge-ctx"]);
    assert_eq!(models[0].context_length, Some(32768));
    assert_eq!(models[1].context_length, Some(4096));
    assert_eq!(models[2].context_length, None, "an absurd window is not said");
    assert!(models_in_body(&json!({ "models": [] })).is_empty());

    let many = json!({ "data": (0..MAX_LISTED_MODELS + 20).map(|i| json!({ "id": format!("m-{i}") })).collect::<Vec<_>>() });
    assert_eq!(models_in_body(&many).len(), MAX_LISTED_MODELS);
}

fn models_in_body(body: &serde_json::Value) -> Vec<RuntimeModel> {
    openai_compat::models_in(body)
}

#[test]
fn a_route_is_judged_on_the_status_and_the_body() {
    use openai_compat::judge_answer;
    // A route that exists answers `{}` with a complaint (400), on all three servers.
    assert_eq!(judge_answer(400, fixture!("llama-server", "err_chat_empty_object.json")), EndpointState::Present);
    assert_eq!(judge_answer(400, fixture!("lemonade", "err_chat_empty_body.json")), EndpointState::Present);
    assert_eq!(judge_answer(422, "{}"), EndpointState::Present);
    // A route that does not: 404 / 405 / 501 ...
    assert_eq!(judge_answer(404, fixture!("llama-server", "err_not_found.json")), EndpointState::Absent);
    assert_eq!(judge_answer(404, fixture!("lemonade", "count_tokens_min.json")), EndpointState::Absent);
    assert_eq!(judge_answer(404, fixture!("lmstudio", "err_unknown_route_http404.json")), EndpointState::Absent);
    assert_eq!(judge_answer(405, ""), EndpointState::Absent);
    assert_eq!(judge_answer(501, ""), EndpointState::Absent);
    // ... and LM Studio's "HTTP 200 with an error body", which a status-only probe read as present.
    assert_eq!(judge_answer(200, fixture!("lmstudio", "count_tokens_min.json")), EndpointState::Absent);
    assert_eq!(judge_answer(200, fixture!("lmstudio", "err_unknown_route_http200.json")), EndpointState::Absent);
    // A 2xx is a route only when it answers like one; an error object or text is not promoted.
    assert_eq!(judge_answer(200, r#"{"id":"x"}"#), EndpointState::Present);
    assert_eq!(judge_answer(200, r#"{"error":"nope"}"#), EndpointState::Unknown);
    assert_eq!(judge_answer(200, "<html>app</html>"), EndpointState::Unknown);
    assert_eq!(judge_answer(200, ""), EndpointState::Unknown);
    // The rest says nothing (a 415 is also what LM Studio gave its missing routes).
    for status in [401, 403, 415, 429, 500, 503, 302] {
        assert_eq!(judge_answer(status, "{}"), EndpointState::Unknown, "{status}");
    }
}

#[test]
fn the_generic_kind_asks_only_its_listing_and_routes() {
    use http_local::test_http;
    let s = settings_with(json!([record("rt-dmr001", "openai_compat", "http://127.0.0.1:12434/engines")]));
    let runtime = runtime_for_in(false, Some(&s), "rt-dmr001").unwrap().runtime();
    test_http::set(Some(Box::new(|_addr: &str, method: &str, path: &str, _body: Option<&str>| match (method, path) {
        ("GET", "/engines/v1/models") => test_http::ok(r#"{"data":[{"id":"m:1","max_model_len":8192},{"id":"bad id"}]}"#),
        ("POST", "/engines/v1/chat/completions") => test_http::status(400),
        ("POST", "/engines/v1/responses") => test_http::status(404),
        ("POST", "/engines/v1/messages") => test_http::status(401),
        ("POST", "/engines/infill") => Err("read: timed out".to_string()),
        other => Err(format!("unexpected {other:?}")),
    })));
    let report = probe(runtime.as_ref());
    let models = runtime.list_models();
    let caps = runtime.capabilities("m:1");
    let unlisted = runtime.capabilities("bad id");
    let seen_before_locality = test_http::seen().len();
    let locality = runtime.locality("m:1");
    let resident = runtime.resident();
    let load = runtime.load("m:1");
    let seen = test_http::seen();
    test_http::set(None);

    let report = report.unwrap();
    assert_eq!(report.model_count, Answer::Known(1));
    assert_eq!(report.engine, Answer::unsupported(WHY_ENGINE_UNIDENTIFIED));
    assert_eq!(
        report.endpoints,
        Answer::Known(Endpoints {
            chat: EndpointState::Present,
            responses: EndpointState::Absent,
            messages: EndpointState::Unknown,
            infill: EndpointState::Unknown,
        })
    );
    assert!(seen.iter().all(|(addr, ..)| addr == "127.0.0.1:12434"), "{seen:?}");
    assert!(seen.iter().filter(|(_, m, ..)| m == "POST").all(|(.., body)| body.as_deref() == Some("{}")), "an empty body only");
    assert_eq!(models.unwrap(), Answer::Known(vec![RuntimeModel { id: "m:1".into(), size: None, context_length: Some(8192) }]));
    assert_eq!(caps.unwrap(), Answer::Known(Capabilities { context_length: Some(8192), ..Default::default() }));
    assert_eq!(unlisted.unwrap_err(), MODEL_NOT_LISTED, "an id the listing hides is never asked about");
    assert_eq!(locality.unwrap(), Answer::unsupported(WHY_LOCALITY_UNATTESTED), "never Local");
    assert_eq!(seen.len(), seen_before_locality, "locality, residency and load ask nothing");
    assert_eq!(resident.unwrap(), Answer::unsupported(WHY_NO_RESIDENCY_API));
    assert_eq!(load.unwrap(), Answer::unsupported(WHY_NO_LOAD_API));
}

#[test]
fn a_failing_listing_is_an_error_without_the_servers_text() {
    use http_local::test_http;
    let s = settings_with(json!([record("rt-down001", "lemonade", "127.0.0.1:13305")]));
    let runtime = runtime_for_in(false, Some(&s), "rt-down001").unwrap().runtime();
    test_http::set(Some(Box::new(|_: &str, _: &str, _: &str, _: Option<&str>| {
        Ok(http_local::Response { status: 500, body: "secret upstream text".into() })
    })));
    let err = probe(runtime.as_ref()).unwrap_err();
    test_http::set(Some(Box::new(|_: &str, _: &str, _: &str, _: Option<&str>| Err(NOT_RUNNING.to_string()))));
    let down = model_list(runtime.as_ref()).unwrap_err();
    test_http::set(None);
    assert_eq!(err, format!("{BAD_RESPONSE}: HTTP 500"));
    assert_eq!(down, NOT_RUNNING);
}

// ── Ollama through the seam: the same functions its commands run ────────────

#[test]
fn ollama_through_the_seam_answers_what_its_commands_answer() {
    use crate::services::ollama_client::{self as oc, test_http};
    const TAGS: &str = r#"{"models":[
        {"name":"seam-a:latest","size":100,"digest":"sha256:seam-parity-a","details":{}},
        {"name":"seam-b:7b","size":200,"digest":"sha256:seam-parity-b","details":{}}
    ]}"#;
    const PS: &str = r#"{"models":[{"name":"seam-b:7b","size":300,"size_vram":300,"context_length":4096}]}"#;
    test_http::set(Some(Box::new(|_addr: &str, method: &str, path: &str| match (method, path) {
        ("GET", "/api/tags") => Ok(TAGS.into()),
        ("GET", "/api/ps") => Ok(PS.into()),
        ("GET", "/api/version") => Ok(r#"{"version":"0.13.5"}"#.into()),
        ("POST", "/api/show") => Ok(r#"{"capabilities":["completion","tools"]}"#.into()),
        ("POST", "/api/generate") | ("DELETE", "/api/delete") => Ok("{}".into()),
        other => Err(format!("unexpected {other:?}")),
    })));
    let direct = crate::commands::ollama::models_detailed();
    let seam = ollama::Ollama.list_models();
    let resident = ollama::Ollama.resident();
    let engine = ollama::Ollama.probe();
    test_http::set(Some(Box::new(|_addr: &str, method: &str, path: &str| match (method, path) {
        ("POST", "/api/generate") | ("DELETE", "/api/delete") => Ok("{}".into()),
        other => Err(format!("unexpected {other:?}")),
    })));
    let unload = ollama::Ollama.unload("seam-b:7b");
    let delete = ollama::Ollama.delete("seam-a:latest");
    let seen = test_http::seen();
    test_http::set(None);
    let held = oc::is_held("seam-b:7b");
    oc::release_hold("seam-b:7b");

    // The listing is `list_ollama_models_detailed`'s, model for model.
    let direct = direct.unwrap();
    let Answer::Known(seam) = seam.unwrap() else { panic!("Ollama lists its models") };
    let pairs: Vec<(String, Option<u64>, Option<u64>)> = direct.iter().map(|m| (m.name.clone(), Some(m.size), m.context_length)).collect();
    let via_seam: Vec<(String, Option<u64>, Option<u64>)> = seam.into_iter().map(|m| (m.id, m.size, m.context_length)).collect();
    assert_eq!(via_seam, pairs);
    // Residency is `/api/ps`, as the list's `running` flag says.
    let running: Vec<String> = direct.iter().filter(|m| m.running).map(|m| m.name.clone()).collect();
    assert_eq!(resident.unwrap(), Answer::Known(running));
    assert_eq!(engine.unwrap(), Answer::Known(EngineInfo { engine: "ollama".into(), version: Some("0.13.5".into()) }));
    // Unload and delete are `stop_ollama_model`'s and `delete_ollama_model`'s bodies.
    assert_eq!((unload, delete), (Ok(Answer::Known(())), Ok(Answer::Known(()))));
    let requests: Vec<(&str, &str)> = seen.iter().map(|(_, m, p)| (m.as_str(), p.as_str())).collect();
    assert_eq!(requests, [("POST", "/api/generate"), ("DELETE", "/api/delete")]);
    assert!(held, "an unload through the seam holds the model, as the command does");
    // Load and pull stay with Ollama's own commands; endpoints with `ollama launch`.
    assert_eq!(ollama::Ollama.load("x").unwrap(), Answer::unsupported(WHY_OLLAMA_OWN_COMMANDS));
    assert_eq!(ollama::Ollama.endpoints().unwrap(), Answer::unsupported(WHY_OLLAMA_OWN_LAUNCH));
}

#[test]
fn ollama_locality_is_model_is_local_at() {
    use crate::services::ollama_client::test_tags;
    test_tags::set(Some(r#"{"models":[{"name":"here:latest"},{"name":"there:cloud"}]}"#));
    let here = ollama::Ollama.locality("here");
    let cloud = ollama::Ollama.locality("there:cloud");
    let missing = ollama::Ollama.locality("nowhere");
    test_tags::set(None);
    let down = ollama::Ollama.locality("here");
    test_tags::fail("read: reset");
    let broke = ollama::Ollama.locality("here");
    test_tags::set(None);
    assert_eq!(here.unwrap(), Answer::Known(Locality::Local));
    assert_eq!(cloud.unwrap(), Answer::Known(Locality::NotLocal("model_not_local".into())));
    assert_eq!(missing.unwrap(), Answer::Known(Locality::NotLocal("model_not_installed".into())));
    assert_eq!(down.unwrap_err(), NOT_RUNNING);
    assert_eq!(broke.unwrap_err(), NOT_RUNNING);
}

// ── The owner gate (decision 3) ─────────────────────────────────────────────

/// An address on another machine has no owner to judge; this process's own
/// loopback listener passes.
#[test]
fn the_owner_gate_skips_other_machines_and_accepts_this_process() {
    assert_eq!(crate::services::ollama_client::owner_gate_for("gpu-box.example:1234", None, &[]), Ok(()));
    let own = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let target = http_local::Target { addr: own.local_addr().unwrap().to_string(), listener_uid: None, trusted_pids: Vec::new(), runtime_key: None, tunnel: None };
    // Other tests fork while this listener is open; the walk can see a child
    // between fork and exec for a moment, so look again until it settles.
    let mut verdict = http_local::owner_gate(&target);
    for _ in 0..100 {
        if verdict.is_ok() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
        verdict = http_local::owner_gate(&target);
    }
    assert_eq!(verdict, Ok(()));
}

/// A listener of this account whose holder cannot be identified (a
/// non-dumpable process hides its `/proc/<pid>/fd`) is refused before a byte
/// is sent, in the runtime-neutral wording.
#[cfg(target_os = "linux")]
#[test]
fn an_unidentified_listener_is_refused() {
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    // SAFETY: zeroed is a valid sockaddr_in.
    let mut sin: libc::sockaddr_in = unsafe { std::mem::zeroed() };
    sin.sin_family = libc::AF_INET as libc::sa_family_t;
    sin.sin_port = port.to_be();
    sin.sin_addr = libc::in_addr { s_addr: u32::from(std::net::Ipv4Addr::LOCALHOST).to_be() };
    // SAFETY: the child calls only async-signal-safe functions, then exits.
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0, "fork");
    if pid == 0 {
        // SAFETY: plain system calls on values owned by the child.
        unsafe {
            libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
            let fd = libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0);
            let one: libc::c_int = 1;
            libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_REUSEADDR, std::ptr::addr_of!(one).cast(), std::mem::size_of::<libc::c_int>() as libc::socklen_t);
            let ok = fd >= 0
                && libc::bind(fd, std::ptr::addr_of!(sin).cast(), std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t) == 0
                && libc::listen(fd, 4) == 0;
            if ok {
                libc::sleep(10);
            }
            libc::_exit(0);
        }
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let listening = loop {
        let up = crate::services::loopback_owner::read_tables()
            .iter()
            .flat_map(|t| crate::services::loopback_owner::listeners(t))
            .any(|l| l.port == port);
        if up || std::time::Instant::now() > deadline {
            break up;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    let addr = format!("127.0.0.1:{port}");
    let neutral = crate::services::ollama_client::owner_gate_for(&addr, None, &[]);
    let target = http_local::Target { addr: addr.clone(), listener_uid: None, trusted_pids: Vec::new(), runtime_key: None, tunnel: None };
    let gate = http_local::owner_gate(&target);
    // SAFETY: the child is ours to end and reap.
    unsafe {
        libc::kill(pid, libc::SIGKILL);
        libc::waitpid(pid, std::ptr::null_mut(), 0);
    }
    assert!(listening, "the child never listened on {port}");
    assert_eq!(neutral, Err(crate::services::loopback_owner::Refusal::Unknown));
    let err = gate.unwrap_err();
    assert!(err.starts_with(LISTENER_REFUSED) && err.contains(&addr), "{err}");
    assert!(!err.to_ascii_lowercase().contains("ollama"), "a runtime's refusal names no Ollama setting: {err}");
}

/// Gap 162: a request's connection is judged by the socket it reached. A
/// squatter that accepts and closes its listener passed the listener table;
/// now it is refused in the runtime wording and is sent nothing.
#[cfg(target_os = "linux")]
#[test]
fn a_request_to_an_accept_then_close_squatter_sends_nothing() {
    use crate::services::loopback_owner::squatter;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap().to_string();
    let squatter = squatter::Squatter::start(listener);
    let target = http_local::Target { addr: addr.clone(), listener_uid: None, trusted_pids: Vec::new(), runtime_key: None, tunnel: None };
    let err = http_local::request(&target, "POST", "/v1/chat/completions", Some("{\"secret\":1}"), std::time::Duration::from_secs(5)).unwrap_err();
    assert!(err.starts_with(LISTENER_REFUSED) && err.contains(&addr), "{err}");
    assert_eq!(squatter.wait(), squatter::READ_NOTHING);
}

/// Gap 162's second variant: `localhost` names both families; a squatter on
/// `[::1]:P` beside the real server on `127.0.0.1:P` accepts and closes. The
/// connection it took is refused and dropped unwritten, and the next address
/// (the real server's) is the one handed back.
#[cfg(target_os = "linux")]
#[test]
fn a_squatter_on_the_other_family_receives_nothing() {
    use crate::services::loopback_owner::{squatter, Policy};
    use std::net::SocketAddr;
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = server.local_addr().unwrap().port();
    let Ok(beside) = std::net::TcpListener::bind(("::1", port)) else {
        eprintln!("no IPv6 loopback here; skipped");
        return;
    };
    let squatter = squatter::Squatter::start(beside);
    let accepting = std::thread::spawn(move || server.incoming().take(6).filter_map(Result::ok).collect::<Vec<_>>());
    let v6 = SocketAddr::from((std::net::Ipv6Addr::LOCALHOST, port));
    let v4 = SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, port));
    let policy = Policy::current(None);
    let timeout = std::time::Duration::from_secs(4);
    // The resolver's order for `localhost` here: IPv6 first.
    let first = http_local::connect_judged_to([v6, v4], timeout, &policy, &[]);
    // This process's own server end can be seen held by a forked child of
    // another test for a moment (fork before exec); ask again on v4 alone.
    let mut reached = first.as_ref().ok().and_then(|s| s.peer_addr().ok());
    let mut held = Vec::new();
    held.extend(first);
    for _ in 0..4 {
        if reached.is_some() {
            break;
        }
        let again = http_local::connect_judged_to([v4], timeout, &policy, &[]);
        reached = again.as_ref().ok().and_then(|s| s.peer_addr().ok());
        held.extend(again);
    }
    while held.len() < 6 && std::net::TcpStream::connect(v4).map(|s| held.push(s)).is_ok() {}
    drop(accepting.join());
    assert_eq!(reached, Some(v4), "the real server is the one reached");
    let read = squatter.wait();
    assert_eq!(read, squatter::READ_NOTHING, "the squatter was sent nothing (not {})", squatter::READ_DATA);
}
