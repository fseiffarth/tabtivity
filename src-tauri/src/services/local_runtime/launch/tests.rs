use super::*;
use crate::services::local_drivers::{identify_local_launch, local_launch_line_ok, runtime_launch_line_ok, vibe_local_config, vibe_runtime_config};
use serde_json::json;
use std::collections::HashMap;

const ID: &str = "rt-abcd1234";
const MODEL: &str = "qwen3:8b";

fn v(args: &[&str]) -> Vec<String> {
    args.iter().map(|a| a.to_string()).collect()
}

fn record(id: &str, kind: &str, base_url: &str) -> RuntimeRecord {
    let settings: crate::schema::Settings =
        serde_json::from_value(json!({ "local_runtimes": [{ "id": id, "kind": kind, "base_url": base_url, "label": "My LM" }] })).unwrap();
    super::super::runtime_for_in(false, Some(&settings), id).unwrap()
}

fn opts(cmd: &str, args: &[&str]) -> PtyOptions {
    PtyOptions {
        login: None,
        assistant: None,
        id: "p:tab".into(),
        cmd: cmd.to_string(),
        args: v(args),
        env: HashMap::new(),
        cwd: String::new(),
        cols: 80,
        rows: 24,
        local_only: true,
        sandbox: false,
        agent: true,
        project_id: Some("p".into()),
        remote_host_id: None,
        tmux_session: None,
        tmux_attach: None,
        host_bound_uid: None,
        local_model: false,
        local_runtime: Some(ID.into()),
        schedule_target_id: None,
        host_session: false,
        api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    }
}

fn vibe_opts(model: &str) -> PtyOptions {
    let mut o = opts("vibe", &[]);
    o.env.insert(crate::app_env!("LOCAL_MODEL").into(), model.into());
    o.env.insert("VIBE_ACTIVE_MODEL".into(), crate::services::ollama_client::sanitize_alias(model));
    o
}

// ── The launch-line allowlist (decision 8) ──────────────────────────────────

/// The runtime-aware allowlist accepts exactly the direct forms built for the
/// tab's recorded runtime id, and nothing with a URL in it.
#[test]
fn the_runtime_allowlist_accepts_exactly_the_new_forms() {
    let line = v(&["--model", &format!("{ID}/{MODEL}")]);
    assert!(runtime_launch_line_ok(ID, "opencode", MODEL, "opencode", &line));
    // A model with a namespace keeps its slashes after the runtime id.
    assert!(runtime_launch_line_ok(ID, "opencode", "qwen/qwen3-4b", "opencode", &v(&["--model", "rt-abcd1234/qwen/qwen3-4b"])));

    // Anything else: another runtime, Ollama's own forms, extra flags, another CLI.
    assert!(!runtime_launch_line_ok("rt-other999", "opencode", MODEL, "opencode", &line), "another runtime's id");
    assert!(!runtime_launch_line_ok(ID, "opencode", "other:1b", "opencode", &line), "another model");
    assert!(!runtime_launch_line_ok(ID, "opencode", MODEL, "opencode", &v(&["--model", "ollama/qwen3:8b"])));
    assert!(!runtime_launch_line_ok(ID, "opencode", MODEL, "ollama", &v(&["launch", "opencode", "--model", MODEL])));
    assert!(!runtime_launch_line_ok(ID, "opencode", MODEL, "opencode", &v(&["--model", &format!("{ID}/{MODEL}"), "--yes"])));
    assert!(!runtime_launch_line_ok(ID, "opencode", MODEL, "/usr/bin/opencode", &line), "the plain command only");
    assert!(!runtime_launch_line_ok(ID, "vibe", MODEL, "vibe", &[]), "vibe keeps no launch line");
    // Not wired in this step, or not offered at all.
    for driver in ["claude", "codex", "pi", "droid", "openclaw", "cline"] {
        for cmd in [driver, "ollama"] {
            assert!(!runtime_launch_line_ok(ID, driver, MODEL, cmd, &v(&["--model", MODEL])), "{driver} via {cmd}");
            assert!(!runtime_launch_line_ok(ID, driver, MODEL, cmd, &v(&["launch", driver, "--model", MODEL])), "{driver} via {cmd}");
        }
    }
    // Ids and models that could not ride the argv.
    assert!(!runtime_launch_line_ok("ollama", "opencode", MODEL, "opencode", &v(&["--model", "ollama/qwen3:8b"])), "never Ollama's provider");
    assert!(!runtime_launch_line_ok("rt-AB", "opencode", MODEL, "opencode", &v(&["--model", "rt-AB/qwen3:8b"])));
    assert!(!runtime_launch_line_ok(ID, "opencode", "-x", "opencode", &v(&["--model", "rt-abcd1234/-x"])));
    assert!(!runtime_launch_line_ok(ID, "opencode", "a b", "opencode", &v(&["--model", "rt-abcd1234/a b"])));
    assert!(!runtime_launch_line_ok(ID, "nope", MODEL, "opencode", &line), "an unknown driver");
}

#[test]
fn the_runtime_allowlist_refuses_a_url_anywhere_in_the_argv() {
    let url = "http://127.0.0.1:1234/v1";
    for args in [
        v(&["--model", &format!("{ID}/{MODEL}"), url]),
        v(&[url, "--model", &format!("{ID}/{MODEL}")]),
        v(&["--model", &format!("{ID}/{MODEL}"), &format!("--base-url={url}")]),
        v(&["--model", url]),
    ] {
        assert!(!runtime_launch_line_ok(ID, "opencode", MODEL, "opencode", &args), "{args:?}");
    }
    assert!(!runtime_launch_line_ok(ID, "opencode", MODEL, "http://evil/opencode", &v(&["--model", &format!("{ID}/{MODEL}")])));
    // A model name can never hold a URL to begin with.
    assert!(!crate::services::local_drivers::model_name_ok("http://x"));
}

/// `identify_local_launch` stays Ollama's: no runtime line is a verified local
/// launch, so a Local models only project's `vet` refuses each of them.
#[test]
fn identify_local_launch_names_no_runtime_line() {
    for driver in LOCAL_DRIVERS {
        if let Ok(spec) = drivers::runtime_launch_spec(driver, ID, MODEL) {
            assert!(identify_local_launch(&spec.cmd, &spec.args).is_none(), "{}", driver.id);
            assert!(!local_launch_line_ok(driver.id, MODEL, &spec.cmd, &spec.args), "{}", driver.id);
            assert!(!local_launch_line_ok(driver.id, &format!("{ID}/{MODEL}"), &spec.cmd, &spec.args), "{}", driver.id);
        }
    }
    let line = v(&["--model", &format!("{ID}/{MODEL}")]);
    assert!(identify_local_launch("opencode", &line).is_none());
    // The Ollama line still is one.
    assert_eq!(identify_local_launch("opencode", &v(&["--model", "ollama/qwen3:8b"])), Some(("opencode", MODEL.to_string())));
}

/// The table holds what this step wires: OpenCode on chat completions,
/// Claude Code and Codex waiting for C2, the launcher-only four never.
#[test]
fn the_runtime_wiring_table() {
    let wiring = |id: &str| LOCAL_DRIVERS.iter().find(|d| d.id == id).unwrap().runtime;
    assert_eq!(wiring_needs(wiring("opencode")), Ok(RuntimeApi::Chat));
    assert_eq!(wiring_needs(wiring("claude")), Err(drivers::WHY_NOT_WIRED_YET));
    assert_eq!(wiring_needs(wiring("codex")), Err(drivers::WHY_NOT_WIRED_YET));
    for id in ["pi", "cline", "droid", "openclaw"] {
        assert_eq!(wiring_needs(wiring(id)), Err(drivers::WHY_NOT_OFFERED_ON_RUNTIME), "{id}");
    }
    let spec = drivers::runtime_launch_spec(LOCAL_DRIVERS.iter().find(|d| d.id == "opencode").unwrap(), ID, MODEL).unwrap();
    assert_eq!((spec.cmd.as_str(), spec.args), ("opencode", v(&["--model", "rt-abcd1234/qwen3:8b"])));
}

#[test]
fn a_driver_row_is_offered_only_where_the_runtime_serves_its_api() {
    let all = Endpoints { chat: EndpointState::Present, responses: EndpointState::Present, messages: EndpointState::Present, infill: EndpointState::Absent };
    let no_chat = Endpoints { chat: EndpointState::Unknown, ..all };
    let chat = Ok(RuntimeApi::Chat);
    assert_eq!(row_verdict(chat, true, Ok(&all), true, false), (true, false, None));
    assert_eq!(row_verdict(chat, false, Ok(&all), true, false), (false, false, Some("not_installed".into())));
    assert_eq!(row_verdict(chat, true, Ok(&no_chat), true, false), (false, false, Some("needs_chat_api".into())), "unknown withholds");
    assert_eq!(row_verdict(chat, true, Err("not_running"), true, false), (false, false, Some("not_running".into())));
    assert_eq!(row_verdict(chat, true, Ok(&all), true, true), (false, true, Some("model_lacks_tools".into())));
    assert_eq!(row_verdict(chat, true, Ok(&all), false, true), (true, false, None), "vibe turns its tools off instead");
    assert_eq!(
        row_verdict(Err(drivers::WHY_NOT_OFFERED_ON_RUNTIME), true, Ok(&all), true, false),
        (false, false, Some("not_offered_on_runtime".into()))
    );
    assert_eq!(row_verdict(Ok(RuntimeApi::Messages), true, Ok(&Endpoints { messages: EndpointState::Absent, ..all }), true, false).2.as_deref(), Some("needs_messages_api"));
    assert_eq!(row_verdict(Ok(RuntimeApi::Responses), true, Ok(&Endpoints { responses: EndpointState::Absent, ..all }), true, false).2.as_deref(), Some("needs_responses_api"));
}

// ── Configs (decision 7) ────────────────────────────────────────────────────

#[test]
fn the_opencode_provider_is_named_after_the_runtime_with_a_placeholder_key() {
    let cfg: serde_json::Value =
        serde_json::from_str(&drivers::opencode_runtime_config(ID, "My LM", "http://127.0.0.1:1234", MODEL, Some(65536)).unwrap()).unwrap();
    let provider = &cfg["provider"][ID];
    assert_eq!(provider["npm"], "@ai-sdk/openai-compatible");
    assert_eq!(provider["name"], "My LM");
    assert_eq!(provider["options"]["baseURL"], "http://127.0.0.1:1234/v1");
    assert_eq!(provider["options"]["apiKey"], "placeholder", "never a key");
    assert_eq!(provider["models"][MODEL]["limit"], json!({ "context": 65536, "output": 8192 }));
    assert_eq!(provider["whitelist"], json!([MODEL]));
    assert!(cfg["provider"].get("ollama").is_none(), "Ollama's provider is not asked for");
    let unknown: serde_json::Value =
        serde_json::from_str(&drivers::opencode_runtime_config(ID, "x", "http://127.0.0.1:1234/engines", MODEL, None).unwrap()).unwrap();
    assert!(unknown["provider"][ID]["models"][MODEL].get("limit").is_none(), "no window guessed");
    assert_eq!(unknown["provider"][ID]["options"]["baseURL"], "http://127.0.0.1:1234/engines/v1");
    // Refused, never quoted around.
    assert!(drivers::opencode_runtime_config("ollama", "x", "http://127.0.0.1:1234", MODEL, None).is_none());
    assert!(drivers::opencode_runtime_config(ID, "x", "http://127.0.0.1:1234", "a\"b", None).is_none());
    assert!(drivers::opencode_runtime_config(ID, "x", "http://127.0.0.1:1234\"}", MODEL, None).is_none());
}

#[test]
fn a_runtime_vibe_config_is_named_after_the_runtime_and_not_an_ollama_one() {
    let alias = crate::services::ollama_client::sanitize_alias(MODEL);
    let cfg = vibe_runtime_config(MODEL, &alias, ID, "http://127.0.0.1:1234", true).unwrap();
    assert!(cfg.starts_with("active_model = \"qwen3-8b\"\n\n[[providers]]\nname = \"rt-abcd1234\"\napi_base = \"http://127.0.0.1:1234/v1\"\n"));
    assert!(cfg.contains("\n[[models]]\nname = \"qwen3:8b\"\nprovider = \"rt-abcd1234\"\nalias = \"qwen3-8b\"\n"));
    assert!(!cfg.contains("enabled_tools"));
    assert!(vibe_runtime_config(MODEL, &alias, ID, "http://127.0.0.1:1234", false).unwrap().contains("enabled_tools"));
    for tools in [true, false] {
        let runtime = vibe_runtime_config(MODEL, &alias, ID, "http://127.0.0.1:1234", tools).unwrap();
        assert_ne!(runtime, vibe_local_config(MODEL, &alias, "127.0.0.1:1234", tools));
        assert_ne!(runtime, vibe_local_config(MODEL, &alias, "127.0.0.1:1234", !tools));
    }
    assert!(vibe_runtime_config("a\"b", "a\"b", ID, "http://127.0.0.1:1234", true).is_none());
    assert!(vibe_runtime_config(MODEL, "other", ID, "http://127.0.0.1:1234", true).is_none(), "the alias is the model's");
    assert!(vibe_runtime_config(MODEL, &alias, "ollama", "http://127.0.0.1:1234", true).is_none());
}

#[test]
fn a_runtime_vibe_home_is_one_folder_apart_from_every_ollama_home() {
    let share = Path::new("share");
    assert_eq!(vibe_runtime_home(share, ID, MODEL), share.join("vibe_local").join("rt-abcd1234.qwen3-8b"));
    assert_eq!(vibe_home_leaf(ID, "hf.co/x/y:q4"), "rt-abcd1234.hf.co~x~y-q4", "never nested");
    assert_ne!(vibe_home_leaf(ID, MODEL), vibe_home_leaf("rt-other999", MODEL), "two runtimes never share one");
}

// ── Decision 5: a runtime tab is never a verified local launch ───────────────

/// A runtime's vibe home and config are not a `local_vibe_launch`, whether or
/// not the spawn says which runtime it is on (and so `root_mcp::grant_root`
/// hands it no lane token and no runtime address becomes an endpoint).
#[test]
fn a_runtime_vibe_is_not_a_local_vibe_launch() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "lmstudio", "http://127.0.0.1:1234");
    let mut o = vibe_opts(MODEL);
    let spawn = prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap().unwrap();
    assert!(spawn.opencode_config.is_none());
    assert!(crate::services::agent_privacy::local_vibe_launch(&o, share.path()).is_none());
    o.local_runtime = None;
    assert!(crate::services::agent_privacy::local_vibe_launch(&o, share.path()).is_none(), "the home alone says it");
    // Even a model named like the runtime, whose leaf would read as `<alias>.<key>`.
    let mut o = vibe_opts(ID);
    prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap();
    o.local_runtime = None;
    assert!(crate::services::agent_privacy::local_vibe_launch(&o, share.path()).is_none());
}

// ── The spawn (decision 8) ──────────────────────────────────────────────────

#[test]
fn a_runtime_vibe_spawn_gets_the_runtime_home_and_drops_the_renderers_vibe_env() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "llama_server", "http://127.0.0.1:9931");
    let mut o = vibe_opts(MODEL);
    o.env.insert("VIBE_HOME".into(), "/elsewhere".into());
    o.env.insert("VIBE_PROVIDERS".into(), "[{\"api_base\":\"http://cloud\"}]".into());
    let caps = |_: &RuntimeRecord, _: &str| Some(Capabilities { tools: Some(false), ..Default::default() });
    prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &caps).unwrap();
    let home = vibe_runtime_home(share.path(), ID, MODEL);
    assert_eq!(o.env["VIBE_HOME"], home.to_string_lossy());
    assert_eq!(o.env["VIBE_ACTIVE_MODEL"], "qwen3-8b");
    assert!(!o.env.contains_key("VIBE_PROVIDERS"));
    assert!(o.local_model, "the local-model home, never the login one");
    let written = std::fs::read_to_string(home.join("config.toml")).unwrap();
    assert_eq!(written, vibe_runtime_config(MODEL, "qwen3-8b", ID, "http://127.0.0.1:9931", false).unwrap(), "from the saved record");
    assert!(home.join("hooks.toml").exists());
}

#[test]
fn a_runtime_opencode_spawn_gets_the_runtime_provider_and_drops_the_renderers() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "lemonade", "http://127.0.0.1:13305");
    let model_arg = format!("{ID}/{MODEL}");
    let mut o = opts("opencode", &["--model", &model_arg, "--session", "ses_1"]);
    o.env.insert("OPENCODE_CONFIG_CONTENT".into(), "{\"provider\":{}}".into());
    let caps = |_: &RuntimeRecord, _: &str| Some(Capabilities { context_length: Some(32768), ..Default::default() });
    let spawn = prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &caps).unwrap().unwrap();
    assert!(!o.env.contains_key("OPENCODE_CONFIG_CONTENT"), "the lanes merge into the runtime's own later");
    let cfg: serde_json::Value = serde_json::from_str(&spawn.opencode_config.unwrap()).unwrap();
    assert_eq!(cfg["provider"][ID]["options"]["baseURL"], "http://127.0.0.1:13305/v1");
    assert_eq!(cfg["provider"][ID]["name"], "My LM");
    assert_eq!(cfg["provider"][ID]["models"][MODEL]["limit"]["context"], 32768);
    assert!(o.local_model);
}

#[test]
fn a_spawn_without_a_runtime_is_untouched() {
    let share = tempfile::tempdir().unwrap();
    let mut o = opts("opencode", &["--model", "ollama/qwen3:8b"]);
    o.local_runtime = None;
    let before = format!("{o:?}");
    let lookup = |_: &str| -> Result<RuntimeRecord, String> { panic!("no lookup for an Ollama tab") };
    assert_eq!(prepare_spawn_with(&mut o, true, &lookup, false, share.path(), &|_, _| None), Ok(None));
    assert_eq!(format!("{o:?}"), before);
}

#[test]
fn a_runtime_spawn_is_refused_on_a_server_and_for_an_unknown_or_removed_runtime() {
    let share = tempfile::tempdir().unwrap();
    let mut o = vibe_opts(MODEL);
    let unknown = |_: &str| Err(super::super::UNKNOWN_RUNTIME.to_string());
    assert_eq!(prepare_spawn_with(&mut o, true, &unknown, false, share.path(), &|_, _| None).unwrap_err(), SERVER_REFUSED);
    assert_eq!(prepare_spawn_with(&mut o, false, &unknown, false, share.path(), &|_, _| None).unwrap_err(), super::super::UNKNOWN_RUNTIME);
    // The live lookup reads settings: an id no settings file names is unknown.
    let none: Option<&crate::schema::Settings> = None;
    assert_eq!(super::super::runtime_for_in(false, none, ID).unwrap_err(), super::super::UNKNOWN_RUNTIME);
    assert!(!vibe_runtime_home(share.path(), ID, MODEL).exists(), "nothing written for a refused spawn");
}

#[test]
fn the_spawn_plan_refuses_what_is_not_a_runtime_launch() {
    let model_arg = format!("{ID}/{MODEL}");
    let ok = |o: &PtyOptions| plan_spawn(o, ID, false);
    assert_eq!(ok(&vibe_opts(MODEL)), Ok(SpawnPlan::Vibe { model: MODEL.into() }));
    let mut resumed = vibe_opts(MODEL);
    resumed.args = v(&["--resume", "123e4567-e89b-12d3-a456-426614174000"]);
    assert!(ok(&resumed).is_ok());
    assert_eq!(ok(&opts("opencode", &["--model", &model_arg])), Ok(SpawnPlan::OpenCode { model: MODEL.into() }));
    assert!(ok(&opts("opencode", &["--model", &model_arg, "--session", "ses_1"])).is_ok(), "a restore's session");

    let code = |o: &PtyOptions| code_of(&ok(o).unwrap_err()).to_string();
    assert_eq!(code(&opts("claude", &["--model", MODEL])), DRIVER_NOT_WIRED);
    assert_eq!(code(&opts("codex", &["-m", MODEL])), DRIVER_NOT_WIRED);
    assert_eq!(code(&opts("pi", &["--model", MODEL])), DRIVER_NOT_OFFERED);
    assert_eq!(code(&opts("ollama", &["launch", "opencode", "--model", MODEL])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("bash", &[])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("opencode", &["--model", "ollama/qwen3:8b"])), LAUNCH_REFUSED, "Ollama's provider on a runtime tab");
    assert_eq!(code(&opts("opencode", &["--model", "rt-other999/qwen3:8b"])), LAUNCH_REFUSED, "another runtime's provider");
    assert_eq!(code(&opts("opencode", &["--model", &model_arg, "-m", "ollama/x"])), LAUNCH_REFUSED, "a second model");
    assert_eq!(code(&opts("opencode", &["--model", &model_arg, "--model=x"])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("opencode", &["--model", &model_arg, "http://127.0.0.1:1/v1"])), LAUNCH_REFUSED, "a URL");
    assert_eq!(code(&opts("opencode", &["--model", "rt-abcd1234/-x"])), INVALID_MODEL);
    let mut flags = vibe_opts(MODEL);
    flags.args = v(&["--agent", "x"]);
    assert_eq!(code(&flags), LAUNCH_REFUSED);
    let mut unnamed = vibe_opts(MODEL);
    unnamed.env.clear();
    assert_eq!(code(&unnamed), LAUNCH_REFUSED);
    assert_eq!(code(&vibe_opts("a\"b")), INVALID_MODEL);
    let mut disagree = vibe_opts(MODEL);
    disagree.env.insert("VIBE_ACTIVE_MODEL".into(), "other".into());
    assert_eq!(code(&disagree), LAUNCH_REFUSED);

    // Where the runtime's loopback address means nothing.
    let mut sandboxed = vibe_opts(MODEL);
    sandboxed.sandbox = true;
    assert_eq!(code(&sandboxed), NOT_HERE);
    let mut worker = vibe_opts(MODEL);
    worker.remote_host_id = Some("gpu".into());
    assert_eq!(code(&worker), NOT_HERE);
    let mut remote = vibe_opts(MODEL);
    remote.local_only = false;
    assert_eq!(code_of(&plan_spawn(&remote, ID, true).unwrap_err()), NOT_HERE);
    assert!(plan_spawn(&vibe_opts(MODEL), ID, true).is_ok(), "a local tab of a remote project runs here");
    let mut host = vibe_opts(MODEL);
    host.host_session = true;
    assert_eq!(code(&host), LAUNCH_REFUSED);
}

// ── The sidecar's raw read ──────────────────────────────────────────────────

#[test]
fn the_raw_settings_read_finds_exactly_the_saved_runtimes() {
    let raw = json!({ "local_runtimes": [{ "id": ID, "kind": "lmstudio", "base_url": "http://127.0.0.1:1234" },
                                         { "id": "rt-far00001", "kind": "openai_compat", "base_url": "http://gpu-box.example:8000" },
                                         { "id": "rt-odd00001", "kind": "future_kind", "base_url": "http://127.0.0.1:1" },
                                         "junk"] });
    assert_eq!(super::super::runtime_in_raw(false, &raw, ID).unwrap().base.url(), "http://127.0.0.1:1234");
    assert_eq!(super::super::runtime_in_raw(true, &raw, ID).unwrap_err(), SERVER_REFUSED);
    assert_eq!(super::super::runtime_in_raw(false, &raw, "rt-gone0001").unwrap_err(), super::super::UNKNOWN_RUNTIME);
    assert!(super::super::runtime_in_raw(false, &raw, "rt-far00001").is_err(), "remote without the opt-in");
    let mut allowed = raw.clone();
    allowed["ollama_allow_remote_host"] = json!(true);
    assert!(super::super::runtime_in_raw(false, &allowed, "rt-far00001").is_ok());
    assert!(super::super::runtime_in_raw(false, &raw, "rt-odd00001").is_err(), "a kind this build does not know");
    assert!(super::super::runtime_in_raw(false, &json!({ "local_runtimes": "x" }), ID).is_err());
    assert!(super::super::runtime_in_raw(false, &json!({}), ID).is_err());
}
