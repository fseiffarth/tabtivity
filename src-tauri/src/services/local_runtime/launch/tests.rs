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
        host_bound_uid: None, user_started: false, host_runtime: None,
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
    // Not offered at all.
    for driver in ["pi", "droid", "openclaw", "cline", "copilot"] {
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

const UUID: &str = "123e4567-e89b-12d3-a456-426614174000";

/// Claude Code's runtime line: `claude --model <m>`, then nothing, the tab's
/// `--session-id <uuid>` or its restore's `--resume <uuid>`.
#[test]
fn the_runtime_allowlist_accepts_exactly_the_claude_forms() {
    let ok = |args: &[&str]| runtime_launch_line_ok(ID, "claude", MODEL, "claude", &v(args));
    assert!(ok(&["--model", MODEL]));
    assert!(ok(&["--model", MODEL, "--session-id", UUID]));
    assert!(ok(&["--model", MODEL, "--resume", UUID]));
    assert!(runtime_launch_line_ok(ID, "claude", "qwen/qwen3-4b", "claude", &v(&["--model", "qwen/qwen3-4b"])));

    assert!(!ok(&["--model", MODEL, "--resume", "not-a-uuid"]));
    assert!(!ok(&["--model", MODEL, "--session-id"]), "a flag without its id");
    assert!(!ok(&["--model", MODEL, "--", "--session-id", UUID]), "never behind a `--`");
    assert!(!ok(&["--model", MODEL, "--continue"]), "an extra flag");
    assert!(!ok(&["--model", MODEL, "--session-id", UUID, "--resume", UUID]));
    assert!(!ok(&["--model", MODEL, "--permission-mode", "bypassPermissions"]), "the resolver's, never the renderer's");
    assert!(!ok(&["--model", MODEL, "--model", "other:1b"]), "another model flag");
    assert!(!ok(&["--model", MODEL, "--settings", "{}"]));
    assert!(!ok(&["-m", MODEL]));
    assert!(!ok(&["--model", "other:1b"]), "another model");
    assert!(!ok(&[]));
    assert!(!ok(&["--session-id", UUID, "--model", MODEL]), "the model first");
    assert!(!runtime_launch_line_ok(ID, "claude", MODEL, "/usr/bin/claude", &v(&["--model", MODEL])), "the plain command only");
    assert!(!runtime_launch_line_ok(ID, "claude", MODEL, "ollama", &v(&["launch", "claude", "--model", MODEL])), "Ollama's launcher");
    for url in ["http://127.0.0.1:1234", "--base-url=http://127.0.0.1:1234"] {
        assert!(!ok(&["--model", MODEL, url]), "{url}");
        assert!(!ok(&[url, "--model", MODEL]), "{url}");
    }
    assert!(!runtime_launch_line_ok(ID, "claude", "-x", "claude", &v(&["--model", "-x"])));
}

/// Codex's runtime line: exactly `codex -c model_provider="<id>" --model <m>`
/// (its session stays unkeyed: no resume form).
#[test]
fn the_runtime_allowlist_accepts_exactly_the_codex_form() {
    let provider = format!("model_provider=\"{ID}\"");
    let ok = |args: &[&str]| runtime_launch_line_ok(ID, "codex", MODEL, "codex", &v(args));
    assert!(ok(&["-c", &provider, "--model", MODEL]));

    assert!(!ok(&["-c", &provider, "-m", MODEL]), "the long model flag only");
    assert!(!ok(&["-c", "model_provider=\"rt-other999\"", "--model", MODEL]), "a foreign runtime id");
    assert!(!ok(&["-c", "model_provider=\"ollama\"", "--model", MODEL]), "Ollama's provider");
    assert!(!ok(&["-c", "model_provider=\"openai\"", "--model", MODEL]), "the cloud provider");
    assert!(!ok(&["-c", &format!("model_provider={ID}"), "--model", MODEL]), "unquoted");
    assert!(!ok(&["--model", MODEL]), "no provider");
    assert!(!ok(&["-c", &provider, "--model", MODEL, "--model", "other:1b"]), "another model flag");
    assert!(!ok(&["-c", &provider, "--model", MODEL, "-m", "other:1b"]));
    assert!(!ok(&["-c", &provider, "--model", MODEL, "-c", "model_provider=\"openai\""]), "an extra override");
    assert!(!ok(&["-c", &provider, "--model", MODEL, "--oss"]), "an extra flag");
    assert!(!ok(&["-c", &provider, "--model", MODEL, "--session-id", UUID]), "Codex has no session tail");
    assert!(!ok(&["-c", &provider, "--model", MODEL, "resume", UUID]));
    assert!(!ok(&["-c", "model_provider=\"rt-abcd1234\"", "-c", "oss_provider=\"lmstudio\"", "--model", MODEL]));
    assert!(!ok(&["-c", &provider, "--model", MODEL, "-c", "model_providers.rt-abcd1234.base_url=\"http://127.0.0.1:1/v1\""]), "an address");
    assert!(!runtime_launch_line_ok(ID, "codex", MODEL, "ollama", &v(&["launch", "codex", "--model", MODEL])));
    assert!(!runtime_launch_line_ok("rt-other999", "codex", MODEL, "codex", &v(&["-c", &provider, "--model", MODEL])));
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

/// The table holds what is wired: OpenCode on chat completions, Claude Code on
/// Anthropic messages, Codex on Responses, the launcher-only four never.
#[test]
fn the_runtime_wiring_table() {
    let wiring = |id: &str| LOCAL_DRIVERS.iter().find(|d| d.id == id).unwrap().runtime;
    let driver = |id: &str| LOCAL_DRIVERS.iter().find(|d| d.id == id).unwrap();
    assert_eq!(wiring_needs(wiring("opencode")), Ok(RuntimeApi::Chat));
    assert_eq!(wiring_needs(wiring("claude")), Ok(RuntimeApi::Messages));
    assert_eq!(wiring_needs(wiring("codex")), Ok(RuntimeApi::Responses));
    let claude = drivers::runtime_launch_spec(driver("claude"), ID, MODEL).unwrap();
    assert_eq!((claude.cmd.as_str(), claude.args), ("claude", v(&["--model", MODEL])));
    let codex = drivers::runtime_launch_spec(driver("codex"), ID, MODEL).unwrap();
    assert_eq!((codex.cmd.as_str(), codex.args), ("codex", v(&["-c", "model_provider=\"rt-abcd1234\"", "--model", MODEL])));
    for id in ["pi", "cline", "droid", "openclaw", "copilot"] {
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
    // A row that does not need tools is offered whatever the model has; none does today (vibe's
    // row asks for them: it sends its own whatever its config says).
    assert_eq!(row_verdict(chat, true, Ok(&all), false, true), (true, false, None));
    assert_eq!(
        row_verdict(Err(drivers::WHY_NOT_OFFERED_ON_RUNTIME), true, Ok(&all), true, false),
        (false, false, Some("not_offered_on_runtime".into()))
    );
    assert_eq!(row_verdict(Ok(RuntimeApi::Messages), true, Ok(&Endpoints { messages: EndpointState::Absent, ..all }), true, false).2.as_deref(), Some("needs_messages_api"));
    assert_eq!(row_verdict(Ok(RuntimeApi::Responses), true, Ok(&Endpoints { responses: EndpointState::Absent, ..all }), true, false).2.as_deref(), Some("needs_responses_api"));
    // Claude Code and Codex as the table wires them: each on its own API only.
    let wiring = |id: &str| wiring_needs(LOCAL_DRIVERS.iter().find(|d| d.id == id).unwrap().runtime);
    let chat_only = Endpoints { responses: EndpointState::Absent, messages: EndpointState::Absent, ..all };
    for (id, missing) in [("claude", "needs_messages_api"), ("codex", "needs_responses_api")] {
        assert_eq!(row_verdict(wiring(id), true, Ok(&all), true, false), (true, false, None), "{id}");
        assert_eq!(row_verdict(wiring(id), true, Ok(&chat_only), true, false).2.as_deref(), Some(missing), "{id}");
        let unknown = Endpoints { responses: EndpointState::Unknown, messages: EndpointState::Unknown, ..all };
        assert_eq!(row_verdict(wiring(id), true, Ok(&unknown), true, false).2.as_deref(), Some(missing), "{id}: unknown withholds");
    }
    let only_messages = Endpoints { responses: EndpointState::Absent, ..all };
    assert!(row_verdict(wiring("claude"), true, Ok(&only_messages), true, false).0);
    assert!(!row_verdict(wiring("codex"), true, Ok(&only_messages), true, false).0);
    let only_responses = Endpoints { messages: EndpointState::Absent, ..all };
    assert!(!row_verdict(wiring("claude"), true, Ok(&only_responses), true, false).0);
    assert!(row_verdict(wiring("codex"), true, Ok(&only_responses), true, false).0);
}

// ── Configs (decision 7) ────────────────────────────────────────────────────

#[test]
fn the_opencode_provider_is_named_after_the_runtime_with_a_placeholder_key() {
    let cfg: serde_json::Value =
        serde_json::from_str(&drivers::opencode_runtime_config(ID, "My LM", "http://127.0.0.1:1234", MODEL, Some(65536), Some(false), None).unwrap()).unwrap();
    let provider = &cfg["provider"][ID];
    assert_eq!(provider["npm"], "@ai-sdk/openai-compatible");
    assert_eq!(provider["name"], "My LM");
    assert_eq!(provider["options"]["baseURL"], "http://127.0.0.1:1234/v1");
    assert_eq!(provider["options"]["apiKey"], "placeholder", "never a key");
    assert_eq!(provider["options"]["headerTimeout"], 1_800_000, "not OpenCode's 5-minute header wait");
    assert_eq!(provider["models"][MODEL]["limit"], json!({ "context": 65536, "output": 8192 }));
    assert_eq!(provider["models"][MODEL]["modalities"], json!({ "input": ["text"], "output": ["text"] }), "no picture reaches a text model");
    assert_eq!(provider["whitelist"], json!([MODEL]));
    assert!(cfg["provider"].get("ollama").is_none(), "Ollama's provider is not asked for");
    let unknown: serde_json::Value =
        serde_json::from_str(&drivers::opencode_runtime_config(ID, "x", "http://127.0.0.1:1234/engines", MODEL, None, None, None).unwrap()).unwrap();
    assert!(unknown["provider"][ID]["models"][MODEL].get("limit").is_none(), "no window guessed");
    assert!(unknown["provider"][ID]["models"][MODEL].get("modalities").is_none(), "nor what it reads");
    assert_eq!(unknown["provider"][ID]["options"]["baseURL"], "http://127.0.0.1:1234/engines/v1");
    // Refused, never quoted around.
    assert!(drivers::opencode_runtime_config("ollama", "x", "http://127.0.0.1:1234", MODEL, None, None, None).is_none());
    assert!(drivers::opencode_runtime_config(ID, "x", "http://127.0.0.1:1234", "a\"b", None, None, None).is_none());
    assert!(drivers::opencode_runtime_config(ID, "x", "http://127.0.0.1:1234\"}", MODEL, None, None, None).is_none());
}

#[test]
fn a_runtime_vibe_config_is_named_after_the_runtime_and_not_an_ollama_one() {
    let alias = crate::services::ollama_client::sanitize_alias(MODEL);
    let cfg = vibe_runtime_config(MODEL, &alias, ID, "http://127.0.0.1:1234", true, None).unwrap();
    assert!(cfg.starts_with("active_model = \"qwen3-8b\"\n\n[[providers]]\nname = \"rt-abcd1234\"\napi_base = \"http://127.0.0.1:1234/v1\"\n"));
    assert!(cfg.contains("\n[[models]]\nname = \"qwen3:8b\"\nprovider = \"rt-abcd1234\"\nalias = \"qwen3-8b\"\n"));
    assert!(!cfg.contains("enabled_tools"));
    assert!(vibe_runtime_config(MODEL, &alias, ID, "http://127.0.0.1:1234", false, None).unwrap().contains("enabled_tools"));
    for tools in [true, false] {
        let runtime = vibe_runtime_config(MODEL, &alias, ID, "http://127.0.0.1:1234", tools, None).unwrap();
        assert_ne!(runtime, vibe_local_config(MODEL, &alias, "127.0.0.1:1234", tools));
        assert_ne!(runtime, vibe_local_config(MODEL, &alias, "127.0.0.1:1234", !tools));
    }
    assert!(vibe_runtime_config("a\"b", "a\"b", ID, "http://127.0.0.1:1234", true, None).is_none());
    assert!(vibe_runtime_config(MODEL, "other", ID, "http://127.0.0.1:1234", true, None).is_none(), "the alias is the model's");
    assert!(vibe_runtime_config(MODEL, &alias, "ollama", "http://127.0.0.1:1234", true, None).is_none());
}

#[test]
fn a_runtime_vibe_home_is_one_folder_apart_from_every_ollama_home() {
    let share = Path::new("share");
    assert_eq!(vibe_runtime_home(share, ID, MODEL), share.join("vibe_local").join("rt-abcd1234.qwen3+8b"));
    assert_eq!(vibe_home_leaf(ID, "hf.co/x/y:q4"), "rt-abcd1234.hf.co~x~y+q4", "never nested");
    assert_ne!(vibe_home_leaf(ID, MODEL), vibe_home_leaf("rt-other999", MODEL), "two runtimes never share one");
}

/// The leaf is one-to-one over model names: `:` and `/` are each written as
/// a character no model name holds, so the names an alias would fold
/// together (`a:b` and `a-b`) and the separators themselves never share a
/// home or a catalog.
#[test]
fn every_model_name_gets_its_own_runtime_leaf() {
    let names = ["a:b", "a-b", "a/b", "a.b", "a_b", "a@b", "a/b:c", "a:b/c", "a-b/c", "a/b-c", "a//b", "a::b"];
    let leaves: std::collections::BTreeSet<String> = names.iter().map(|m| vibe_home_leaf(ID, m)).collect();
    assert_eq!(leaves.len(), names.len(), "{leaves:?}");
    for name in names.iter().filter(|m| crate::services::local_drivers::model_name_ok(m)) {
        let leaf = vibe_home_leaf(ID, name);
        assert!(!leaf.contains('/') && !leaf.contains(':') && !leaf.contains('\\'), "one plain folder: {leaf}");
        assert_eq!(Path::new("vibe_local").join(&leaf).components().count(), 2, "{leaf}");
    }
    // `~` and `+` are what the separators become, so no model name holds them.
    for name in ["a~b", "a+b"] {
        assert!(!crate::services::local_drivers::model_name_ok(name), "{name}");
    }
    let catalog = |m: &str| crate::services::agent_home::codex_runtime_catalog_rel(ID, m);
    assert_ne!(catalog("a:b"), catalog("a-b"));
    assert_ne!(catalog("a/b"), catalog("a-b"));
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
    let caps = |_: &RuntimeRecord, _: &str| Some(Capabilities { tools: Some(true), ..Default::default() });
    prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &caps).unwrap();
    let home = vibe_runtime_home(share.path(), ID, MODEL);
    assert_eq!(o.env["VIBE_HOME"], home.to_string_lossy());
    assert_eq!(o.env["VIBE_ACTIVE_MODEL"], "qwen3-8b");
    assert!(!o.env.contains_key("VIBE_PROVIDERS"));
    assert!(o.local_model, "the local-model home, never the login one");
    let written = std::fs::read_to_string(home.join("config.toml")).unwrap();
    assert_eq!(written, vibe_runtime_config(MODEL, "qwen3-8b", ID, "http://127.0.0.1:9931", true, None).unwrap(), "from the saved record");
    assert!(home.join("hooks.toml").exists());
}

/// Vibe sends its own tools whatever its config says (3.1.5 to 3.2.3), so a
/// runtime that says the model has none gets no Mistral tab: the spawn is
/// refused with the code the menus word, and nothing is written. A runtime that
/// cannot say (a generic server) and a model that has tools both start.
#[test]
fn a_runtime_vibe_spawn_on_a_model_without_tools_is_refused() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "llama_server", "http://127.0.0.1:9931");
    for (tools, ok) in [(Some(false), false), (Some(true), true), (None, true)] {
        let mut o = vibe_opts(MODEL);
        let caps = move |_: &RuntimeRecord, _: &str| Some(Capabilities { tools, ..Default::default() });
        let spawn = prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &caps);
        assert_eq!(spawn.is_ok(), ok, "{tools:?}: {spawn:?}");
        if !ok {
            let why = spawn.unwrap_err();
            assert!(why.starts_with(MODEL_LACKS_TOOLS), "{why}");
            assert!(!vibe_runtime_home(share.path(), ID, MODEL).exists(), "nothing written");
        }
    }
    assert_eq!(refuse_vibe_without_tools(Some(false), MODEL).unwrap_err().split(':').next(), Some(MODEL_LACKS_TOOLS));
    assert!(refuse_vibe_without_tools(None, MODEL).is_ok());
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
    assert_eq!(cfg["compaction"]["reserved"], 4915, "not OpenCode's flat 16 000");
    assert!(o.local_model);
}

/// Gap 163: a tab on a runtime this run started gets the start's key where a
/// relay token rides — under its carrier (Claude Code's
/// `ANTHROPIC_AUTH_TOKEN`'s, the others' `LOCAL_RUNTIME_TOKEN`'s), named by the
/// configs (`env_key`, `{env:…}`, `api_key_env_var`), never written into one —
/// and a tab on a runtime the user started keeps the placeholder. No variable
/// that can reach a tmux argv (one outside `tmux_local::SECRET_ENV`) and no
/// written file holds the key: the inline OpenCode config and Claude Code's
/// plain `ANTHROPIC_AUTH_TOKEN` ride `new-session -e` (regression: the first
/// version of this fix put the key in both, and in a plain variable).
#[test]
fn a_runtime_tab_gets_the_key_of_the_runtime_this_run_started() {
    use super::super::process::{forget_for_test, remember, RuntimeKey, Owned, own_list_for_test};
    use super::super::RuntimeKind;
    use crate::services::agent_api_keys::ANTHROPIC_CARRIER;
    use crate::services::api_proxy::{RUNTIME_TOKEN_CARRIER, RUNTIME_TOKEN_ENV};
    let _guard = own_list_for_test();
    // Its own id: the other spawn tests (no list lock) never see this key.
    const KID: &str = "rt-keyd5678";
    let on_kid = |mut o: PtyOptions| {
        o.local_runtime = Some(KID.into());
        o
    };
    let share = tempfile::tempdir().unwrap();
    let rec = record(KID, "llama_server", "http://127.0.0.1:9931");
    let key = "c0ffee0123456789";
    let lookup = |_: &str| Ok(rec.clone());
    let spawn = |o: &mut PtyOptions| prepare_spawn_with(o, false, &lookup, false, share.path(), &|_, _| None).unwrap().unwrap();
    let model_arg = format!("{KID}/{MODEL}");
    let provider = format!("model_provider=\"{KID}\"");
    // On Windows (no tmux, no carrier step) the key goes in under the variable itself.
    let slot = |carrier: &'static str| if cfg!(unix) { carrier } else { carrier.strip_prefix(crate::services::agent_exec::CARRIER_PREFIX).unwrap() };
    let off_argv = |o: &PtyOptions, spawn: &RuntimeSpawn, carrier: &'static str| {
        assert_eq!(o.env.get(slot(carrier)).map(String::as_str), Some(key), "{:?}", o.env.keys());
        for (k, v) in &o.env {
            if v.contains(key) {
                assert_eq!(k, slot(carrier), "the key rides only its carrier");
            }
        }
        if cfg!(unix) {
            assert!(crate::services::tmux_local::SECRET_ENV.contains(&carrier), "{carrier}");
        }
        assert!(o.args.iter().all(|a| !a.contains(key)), "never on the argv");
        assert!(spawn.opencode_config.as_deref().is_none_or(|c| !c.contains(key)), "never in the inline config");
        assert!(spawn.codex.as_ref().is_none_or(|c| !format!("{c:?}").contains(key)));
    };

    // Not started here: no key anywhere.
    let mut o = on_kid(opts("claude", &["--model", MODEL]));
    let s = spawn(&mut o);
    assert_eq!(o.env["ANTHROPIC_AUTH_TOKEN"], crate::services::local_drivers::RUNTIME_PLACEHOLDER_KEY);
    assert!(!o.env.contains_key(ANTHROPIC_CARRIER) && !o.env.contains_key(RUNTIME_TOKEN_CARRIER));
    assert!(s.codex.is_none());

    remember(KID, Owned::Process { pid: 4_242_426, kind: RuntimeKind::LlamaServer, key: RuntimeKey::of(key) });
    let mut o = on_kid(opts("claude", &["--model", MODEL]));
    let s = spawn(&mut o);
    off_argv(&o, &s, ANTHROPIC_CARRIER);
    if cfg!(unix) {
        assert!(!o.env.contains_key("ANTHROPIC_AUTH_TOKEN"), "no placeholder: the carrier sets it");
    }
    assert_eq!(o.env["ANTHROPIC_API_KEY"], "");

    let mut o = on_kid(opts("opencode", &["--model", &model_arg]));
    let s = spawn(&mut o);
    let cfg: serde_json::Value = serde_json::from_str(s.opencode_config.as_deref().unwrap()).unwrap();
    assert_eq!(cfg["provider"][KID]["options"]["apiKey"], format!("{{env:{RUNTIME_TOKEN_ENV}}}"));
    off_argv(&o, &s, RUNTIME_TOKEN_CARRIER);

    let mut o = on_kid(vibe_opts(MODEL));
    let s = spawn(&mut o);
    off_argv(&o, &s, RUNTIME_TOKEN_CARRIER);
    let written = std::fs::read_to_string(vibe_runtime_home(share.path(), KID, MODEL).join("config.toml")).unwrap();
    assert!(written.contains(&format!("api_key_env_var = \"{RUNTIME_TOKEN_ENV}\"")), "{written}");
    assert!(!written.contains(key), "the key never enters the file: {written}");

    let mut o = on_kid(opts("codex", &["-c", &provider, "--model", MODEL]));
    let s = spawn(&mut o);
    assert_eq!(s.codex.as_ref().unwrap().env_key.as_deref(), Some(RUNTIME_TOKEN_ENV));
    off_argv(&o, &s, RUNTIME_TOKEN_CARRIER);

    forget_for_test(KID);
    let mut o = on_kid(opts("codex", &["-c", &provider, "--model", MODEL]));
    assert_eq!(spawn(&mut o).codex.unwrap().env_key, None, "stopped: no key to name");
    assert!(!o.env.contains_key(RUNTIME_TOKEN_CARRIER));
}

/// The key the user saved for an oMLX on this computer rides the same way.
#[test]
fn a_tab_on_an_omlx_gets_the_saved_key_and_no_file_or_argv_holds_it() {
    use super::super::runtime_key;
    use crate::services::api_proxy::{RUNTIME_TOKEN_CARRIER, RUNTIME_TOKEN_ENV};
    const KID: &str = "rt-omlx5678";
    let key = "sk-omlx-SECRET-42";
    let rec = record(KID, "omlx", "http://127.0.0.1:8000");
    let share = tempfile::tempdir().unwrap();
    let lookup = |_: &str| Ok(rec.clone());
    let spawn = |cmd: &str, args: &[&str]| {
        let mut o = opts(cmd, args);
        o.local_runtime = Some(KID.into());
        let s = prepare_spawn_with(&mut o, false, &lookup, false, share.path(), &|_, _| None).unwrap().unwrap();
        (o, s)
    };
    let model_arg = format!("{KID}/{MODEL}");
    let (o, _) = spawn("opencode", &["--model", &model_arg]);
    assert!(!o.env.values().any(|v| v.contains(key)), "none saved");

    runtime_key::set_for(&rec, key).unwrap();
    for (cmd, args, carrier) in [
        ("claude", vec!["--model", MODEL], crate::services::agent_api_keys::ANTHROPIC_CARRIER),
        ("opencode", vec!["--model", model_arg.as_str()], RUNTIME_TOKEN_CARRIER),
    ] {
        let (o, s) = spawn(cmd, &args);
        let holders: Vec<&str> = o.env.iter().filter(|(_, v)| v.contains(key)).map(|(k, _)| k.as_str()).collect();
        assert_eq!(holders, [secret_var(carrier)], "{cmd}");
        assert!(o.args.iter().all(|a| !a.contains(key)), "{cmd}: never on the argv");
        if let Some(config) = s.opencode_config {
            assert!(config.contains(&format!("{{env:{RUNTIME_TOKEN_ENV}}}")) && !config.contains(key));
        }
    }
    runtime_key::clear(KID).unwrap();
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

    let provider = format!("model_provider=\"{ID}\"");
    assert_eq!(ok(&opts("claude", &["--model", MODEL])), Ok(SpawnPlan::Claude { model: MODEL.into() }));
    assert_eq!(ok(&opts("claude", &["--model", MODEL, "--session-id", UUID])), Ok(SpawnPlan::Claude { model: MODEL.into() }));
    assert_eq!(ok(&opts("claude", &["--model", MODEL, "--resume", UUID])), Ok(SpawnPlan::Claude { model: MODEL.into() }));
    assert_eq!(ok(&opts("codex", &["-c", &provider, "--model", MODEL])), Ok(SpawnPlan::Codex { model: MODEL.into() }));

    let code = |o: &PtyOptions| code_of(&ok(o).unwrap_err()).to_string();
    assert_eq!(code(&opts("claude", &["-m", MODEL])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("claude", &[])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("claude", &["--model", MODEL, "--continue"])), LAUNCH_REFUSED, "an extra flag");
    assert_eq!(code(&opts("claude", &["--model", MODEL, "--model", "x"])), LAUNCH_REFUSED, "a second model");
    assert_eq!(code(&opts("claude", &["--model", MODEL, "--", "--session-id", UUID])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("claude", &["--model", MODEL, "http://127.0.0.1:1"])), LAUNCH_REFUSED, "a URL");
    assert_eq!(code(&opts("claude", &["--model", "-x"])), INVALID_MODEL);
    assert_eq!(code(&opts("/usr/local/bin/claude", &["--model", MODEL])), LAUNCH_REFUSED, "the plain program only");
    assert_eq!(code(&opts("ollama", &["launch", "claude", "--model", MODEL])), LAUNCH_REFUSED, "Ollama's launcher");
    assert_eq!(code(&opts("codex", &["-m", MODEL])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("codex", &["-c", &provider, "-m", MODEL])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("codex", &["-c", "model_provider=\"rt-other999\"", "--model", MODEL])), LAUNCH_REFUSED, "a foreign provider id");
    assert_eq!(code(&opts("codex", &["-c", "model_provider=\"ollama\"", "--model", MODEL])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("codex", &["-c", &provider, "--model", MODEL, "--oss"])), LAUNCH_REFUSED, "an extra flag");
    assert_eq!(code(&opts("codex", &["-c", &provider, "--model", MODEL, "-c", "x=1"])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("codex", &["-c", &provider, "--model", "a b"])), INVALID_MODEL);
    assert_eq!(code(&opts("pi", &["--model", MODEL])), DRIVER_NOT_OFFERED);
    assert_eq!(code(&opts("ollama", &["launch", "opencode", "--model", MODEL])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("bash", &[])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("opencode", &["--model", "ollama/qwen3:8b"])), LAUNCH_REFUSED, "Ollama's provider on a runtime tab");
    assert_eq!(code(&opts("opencode", &["--model", "rt-other999/qwen3:8b"])), LAUNCH_REFUSED, "another runtime's provider");
    assert_eq!(code(&opts("opencode", &["--model", &model_arg, "-m", "ollama/x"])), LAUNCH_REFUSED, "a second model");
    assert_eq!(code(&opts("opencode", &["--model", &model_arg, "--model=x"])), LAUNCH_REFUSED);
    assert_eq!(code(&opts("opencode", &["--model", &model_arg, "http://127.0.0.1:1/v1"])), LAUNCH_REFUSED, "a URL");
    assert_eq!(code(&opts("opencode", &["--model", "rt-abcd1234/-x"])), INVALID_MODEL);
    // OpenCode: the plain program, and after the model only a restore's session.
    assert!(ok(&opts("opencode", &["--model", &model_arg, "--continue"])).is_ok(), "the frontend's restore");
    let abs = if cfg!(windows) { r"C:\tools\opencode.exe" } else { "/usr/local/bin/opencode" };
    assert_eq!(code(&opts(abs, &["--model", &model_arg])), LAUNCH_REFUSED, "the plain program only");
    assert_eq!(code(&opts("opencode.sh", &["--model", &model_arg])), LAUNCH_REFUSED);
    for tail in [
        &["--hostname", "0.0.0.0", "--port", "1"][..],
        &["/some/where"][..],
        &["."][..],
        &["--continue", "--continue"][..],
        &["-c"][..],
        &["--session", "ses_a", "--port", "1"][..],
        &["--session", "not-a-session"][..],
        &["--session"][..],
        &["--prompt", "x"][..],
    ] {
        let mut args = vec!["--model", model_arg.as_str()];
        args.extend_from_slice(tail);
        assert_eq!(code(&opts("opencode", &args)), LAUNCH_REFUSED, "{tail:?}");
    }
    // Mistral: the plain `vibe` too.
    let mut script = vibe_opts(MODEL);
    script.cmd = "vibe.sh".into();
    assert_eq!(code(&script), LAUNCH_REFUSED);
    let mut abs_vibe = vibe_opts(MODEL);
    abs_vibe.cmd = if cfg!(windows) { r"C:\tools\vibe.exe" } else { "/usr/local/bin/vibe" }.into();
    assert_eq!(code(&abs_vibe), LAUNCH_REFUSED);
    let mut continued = vibe_opts(MODEL);
    continued.args = v(&["--continue"]);
    assert!(ok(&continued).is_ok(), "the frontend's restore");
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

// ── Claude Code and Codex on a runtime (plan step C2) ───────────────────────

fn env_of(o: &PtyOptions, key: &str) -> Option<String> {
    o.env.get(key).cloned()
}

#[test]
fn a_runtime_claude_spawn_gets_the_records_env_and_drops_the_renderers() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "llama_server", "http://127.0.0.1:18080");
    let mut o = opts("claude", &["--model", MODEL, "--session-id", UUID]);
    for (k, val) in [
        ("ANTHROPIC_BASE_URL", "https://api.anthropic.com"),
        ("ANTHROPIC_API_KEY", "sk-ant-test-not-a-key"),
        ("anthropic_auth_token", "renderer-token"),
        ("ANTHROPIC_CUSTOM_HEADERS", "X-Org: 1"),
        ("CLAUDE_CODE_USE_BEDROCK", "1"),
        ("CLAUDE_CODE_OAUTH_TOKEN", "oauth-test"),
        ("CLAUDE_CONFIG_DIR", "/elsewhere"),
        ("HTTPS_PROXY", "http://proxy.example:3128"),
        ("NO_PROXY", "*"),
        ("KEEP_ME", "1"),
    ] {
        o.env.insert(k.into(), val.into());
    }
    let caps = |_: &RuntimeRecord, _: &str| Some(Capabilities { context_length: Some(65536), ..Default::default() });
    let spawn = prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &caps).unwrap().unwrap();
    assert!(spawn.opencode_config.is_none() && spawn.codex.is_none());
    assert!(o.local_model, "the local-model home, never the login one");
    assert_eq!(o.args, v(&["--model", MODEL, "--session-id", UUID]), "the argv is never touched");

    let want = [
        ("ANTHROPIC_BASE_URL", "http://127.0.0.1:18080"),
        ("ANTHROPIC_AUTH_TOKEN", "placeholder"),
        ("ANTHROPIC_API_KEY", ""),
        ("ANTHROPIC_MODEL", MODEL),
        ("ANTHROPIC_DEFAULT_SONNET_MODEL", MODEL),
        ("ANTHROPIC_DEFAULT_OPUS_MODEL", MODEL),
        ("ANTHROPIC_DEFAULT_HAIKU_MODEL", MODEL),
        ("ANTHROPIC_DEFAULT_FABLE_MODEL", MODEL),
        ("CLAUDE_CODE_SUBAGENT_MODEL", MODEL),
        ("CLAUDE_CODE_USE_BEDROCK", ""),
        ("CLAUDE_CODE_USE_VERTEX", ""),
        ("HTTPS_PROXY", ""),
        ("NO_PROXY", "127.0.0.1,localhost,::1"),
        ("CLAUDE_CODE_ATTRIBUTION_HEADER", "0"),
        ("CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "1"),
        ("DISABLE_TELEMETRY", "1"),
        ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1"),
        ("CLAUDE_CODE_MAX_CONTEXT_TOKENS", "65536"),
        ("KEEP_ME", "1"),
    ];
    for (k, val) in want {
        assert_eq!(env_of(&o, k).as_deref(), Some(val), "{k}");
    }
    for gone in ["anthropic_auth_token", "ANTHROPIC_CUSTOM_HEADERS", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CONFIG_DIR"] {
        assert!(!o.env.contains_key(gone) || o.env[gone].is_empty(), "{gone} is the renderer's: dropped, not merged");
    }
    assert!(o.env.values().all(|val| !val.contains("sk-ant") && !val.contains("api.anthropic.com") && !val.contains("proxy.example")), "{:?}", o.env);
    assert!(!o.env.values().any(|val| val.contains("/v1")), "the root, never /v1");
}

#[test]
fn a_runtime_claude_spawn_names_no_window_the_runtime_did_not_report() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "lmstudio", "http://127.0.0.1:1234");
    let mut o = opts("claude", &["--model", MODEL]);
    prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap();
    assert!(!o.env.contains_key("CLAUDE_CODE_MAX_CONTEXT_TOKENS"), "never a guess");
    assert_eq!(env_of(&o, "ANTHROPIC_AUTH_TOKEN").as_deref(), Some("placeholder"));
    // A prefix is part of the root.
    let rec = record(ID, "openai_compat", "http://127.0.0.1:8000/engines");
    let mut o = opts("claude", &["--model", MODEL]);
    prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap();
    assert_eq!(env_of(&o, "ANTHROPIC_BASE_URL").as_deref(), Some("http://127.0.0.1:8000/engines"));
}

#[test]
fn the_claude_runtime_env_is_refused_for_what_fails_its_checks() {
    assert!(drivers::claude_runtime_env("http://127.0.0.1:1234", MODEL, None).is_some());
    assert!(drivers::claude_runtime_env("http://127.0.0.1:1234/v1", MODEL, None).is_none(), "the canonical root only");
    assert!(drivers::claude_runtime_env("https://api.example", MODEL, None).is_none());
    assert!(drivers::claude_runtime_env("http://127.0.0.1:1234", "a\nb", None).is_none());
    assert!(drivers::claude_runtime_env("http://127.0.0.1:1234", MODEL, Some(0)).unwrap().iter().all(|(k, _)| k != "CLAUDE_CODE_MAX_CONTEXT_TOKENS"));
    let env = drivers::claude_runtime_env("http://127.0.0.1:1234", MODEL, None).unwrap();
    let names: Vec<&str> = env.iter().map(|(k, _)| k.as_str()).collect();
    let mut unique = names.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), names.len(), "each variable once");
    assert!(!names.iter().any(|k| k.ends_with("_API_KEY") && env.iter().any(|(n, val)| n == k && !val.is_empty())), "no key");
    // What the renderer may not keep, and what the app's own environment has emptied.
    for name in ["ANTHROPIC_BASE_URL", "anthropic_api_key", "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CONFIG_DIR", "http_proxy", "NO_PROXY"] {
        assert!(drivers::claude_runtime_env_dropped(name), "{name}");
    }
    for name in ["PATH", "HOME", "KEEP_ME", "TERM"] {
        assert!(!drivers::claude_runtime_env_dropped(name), "{name}");
    }
    assert!(drivers::claude_runtime_inherited_emptied("ANTHROPIC_CUSTOM_HEADERS"));
    assert!(drivers::claude_runtime_inherited_emptied("CLAUDE_CODE_OAUTH_TOKEN"));
    assert!(!drivers::claude_runtime_inherited_emptied("CLAUDE_CODE_GIT_BASH_PATH"), "the platform's own");
}

#[test]
fn a_runtime_codex_spawn_carries_its_provider_block_and_catalog() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "llama_server", "http://127.0.0.1:18080");
    let provider = format!("model_provider=\"{ID}\"");
    let mut o = opts("codex", &["-c", &provider, "--model", MODEL]);
    o.env.insert("OPENAI_BASE_URL".into(), "https://api.openai.com/v1".into());
    o.env.insert("OPENAI_API_KEY".into(), "sk-test-not-a-key".into());
    o.env.insert("CODEX_HOME".into(), "/elsewhere".into());
    o.env.insert("KEEP_ME".into(), "1".into());
    let caps = |_: &RuntimeRecord, _: &str| Some(Capabilities { context_length: Some(32768), thinking: Some(true), vision: Some(true), ..Default::default() });
    let spawn = prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &caps).unwrap().unwrap();
    assert!(o.local_model);
    assert_eq!(o.args, v(&["-c", &provider, "--model", MODEL]), "the catalog is named once the home is placed");
    for gone in ["OPENAI_BASE_URL", "OPENAI_API_KEY", "CODEX_HOME"] {
        assert!(!o.env.contains_key(gone), "{gone}");
    }
    assert_eq!(env_of(&o, "KEEP_ME").as_deref(), Some("1"));
    let codex = spawn.codex.expect("a Codex block");
    assert_eq!((codex.provider_id.as_str(), codex.name.as_str(), codex.base_url.as_str(), codex.model.as_str()), (ID, "My LM", "http://127.0.0.1:18080", MODEL));
    assert_eq!(codex.catalog, drivers::local_catalog_json(MODEL, Some(true), Some(32768), true), "from what the runtime says");
    let catalog: serde_json::Value = serde_json::from_str(&codex.catalog).unwrap();
    assert!(codex.catalog.contains("32768"), "{catalog}");
    // Nothing the runtime cannot say is guessed.
    let mut o = opts("codex", &["-c", &provider, "--model", MODEL]);
    let spawn = prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap().unwrap();
    assert_eq!(spawn.codex.unwrap().catalog, drivers::local_catalog_json(MODEL, None, None, false));
}

#[test]
fn a_codex_catalog_is_keyed_by_runtime_and_model() {
    let rel = crate::services::agent_home::codex_runtime_catalog_rel(ID, MODEL);
    assert_eq!(rel, Path::new(".codex").join("runtime-catalogs").join("rt-abcd1234.qwen3+8b.json"));
    assert_ne!(rel, crate::services::agent_home::codex_runtime_catalog_rel("rt-other999", MODEL), "two runtimes, two catalogs");
    assert_ne!(rel, crate::services::agent_home::codex_runtime_catalog_rel(ID, "qwen3:14b"));
    let nested = crate::services::agent_home::codex_runtime_catalog_rel(ID, "hf.co/x/y:q4");
    assert_eq!(nested.components().count(), 3, "one file, never nested: {nested:?}");
}

#[test]
fn a_claude_or_codex_runtime_spawn_is_refused_on_a_server_and_off_this_machine() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "lmstudio", "http://127.0.0.1:1234");
    let provider = format!("model_provider=\"{ID}\"");
    for (cmd, args) in [("claude", v(&["--model", MODEL])), ("codex", v(&["-c", &provider, "--model", MODEL]))] {
        let fresh = || {
            let mut o = opts(cmd, &[]);
            o.args = args.clone();
            o
        };
        let mut o = fresh();
        let before = format!("{o:?}");
        assert_eq!(prepare_spawn_with(&mut o, true, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap_err(), SERVER_REFUSED, "{cmd}");
        assert_eq!(format!("{o:?}"), before, "{cmd}: nothing set for a refused spawn");
        let gone = |_: &str| Err(super::super::UNKNOWN_RUNTIME.to_string());
        assert_eq!(prepare_spawn_with(&mut fresh(), false, &gone, false, share.path(), &|_, _| None).unwrap_err(), super::super::UNKNOWN_RUNTIME, "{cmd}: a restored tab whose runtime is gone");
        let mut sandboxed = fresh();
        sandboxed.sandbox = true;
        assert_eq!(code_of(&plan_spawn(&sandboxed, ID, false).unwrap_err()), NOT_HERE, "{cmd}");
        let mut worker = fresh();
        worker.remote_host_id = Some("gpu".into());
        assert_eq!(code_of(&plan_spawn(&worker, ID, false).unwrap_err()), NOT_HERE, "{cmd}");
        let mut assistant = fresh();
        assistant.host_session = true;
        assert_eq!(code_of(&plan_spawn(&assistant, ID, false).unwrap_err()), LAUNCH_REFUSED, "{cmd}");
    }
}

/// Decision 5 for Claude Code and Codex: no runtime line is a verified local
/// launch, and no runtime address becomes a `LocalModel` identity endpoint.
#[test]
fn a_runtime_claude_or_codex_tab_is_never_a_verified_local_launch() {
    let share = tempfile::tempdir().unwrap();
    let rec = record(ID, "llama_server", "http://127.0.0.1:18080");
    let provider = format!("model_provider=\"{ID}\"");
    for (cmd, args) in [
        ("claude", v(&["--model", MODEL])),
        ("claude", v(&["--model", MODEL, "--session-id", UUID])),
        ("claude", v(&["--model", MODEL, "--resume", UUID])),
        ("codex", v(&["-c", &provider, "--model", MODEL])),
    ] {
        assert!(identify_local_launch(cmd, &args).is_none(), "{cmd} {args:?}");
        let mut o = opts(cmd, &[]);
        o.args = args.clone();
        prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap();
        assert!(crate::services::agent_privacy::local_vibe_launch(&o, share.path()).is_none(), "{cmd}");
        assert!(!crate::services::agent_privacy::stamped(&o), "{cmd}: never verified");
        assert!(o.env.values().all(|val| !val.contains("18080") || val == "http://127.0.0.1:18080"), "{cmd}: the address in the base URL only");
    }
}

/// An agent tab is wired to the listener the owner gate judged (gap 156's
/// rule): `localhost` becomes the literal of the family whose listener passes,
/// so a fenced squatter on the family the server left free never gets the
/// tab's prompts; a refused listener refuses the spawn.
#[test]
fn an_agent_is_wired_to_the_literal_address_the_owner_gate_judged() {
    use crate::services::loopback_owner::{Pick, Refusal};
    use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
    let v4: IpAddr = Ipv4Addr::LOCALHOST.into();
    let v6: IpAddr = Ipv6Addr::LOCALHOST.into();
    let named = record(ID, "lmstudio", "http://localhost:1234");
    // The real server on ::1, a squatter on 127.0.0.1 (or the other way round): the judged family.
    let at = |ip: IpAddr| move |c: &[IpAddr], p: u16| { assert_eq!((c, p), (&[v4, v6][..], 1234)); Some(Pick::At(ip)) };
    assert_eq!(agent_endpoint(named.clone(), &at(v6)).unwrap().base.url(), "http://[::1]:1234");
    assert_eq!(agent_endpoint(named.clone(), &at(v4)).unwrap().base.url(), "http://127.0.0.1:1234");
    // Down: IPv4, where this app starts a `localhost` runtime; never the name.
    assert_eq!(agent_endpoint(named.clone(), &|_, _| Some(Pick::Nobody)).unwrap().base.url(), "http://127.0.0.1:1234");
    // Refused on every family: no spawn.
    let err = agent_endpoint(named.clone(), &|_, _| Some(Pick::Refused(Refusal::Fenced))).unwrap_err();
    assert!(err.starts_with(super::super::LISTENER_REFUSED), "{err}");
    // A literal is judged too and kept; off Linux nothing can be told.
    let literal = record(ID, "lmstudio", "http://127.0.0.1:1234");
    assert_eq!(agent_endpoint(literal.clone(), &|_, _| Some(Pick::At(v4))).unwrap(), literal);
    assert!(agent_endpoint(literal.clone(), &|_, _| Some(Pick::Refused(Refusal::Other { uid: 1002 }))).is_err());
    assert_eq!(agent_endpoint(named.clone(), &|_, _| None).unwrap(), named);
    // The spawn goes through it, and so every config it writes carries the literal.
    let source = include_str!("../launch.rs");
    let body = &source[source.find("pub fn prepare_spawn(").unwrap()..source.find("pub fn prepare_spawn_with(").unwrap()];
    assert!(body.contains("&saved_endpoint,"), "the spawn's lookup pins the address");
    let share = tempfile::tempdir().unwrap();
    let pinned = agent_endpoint(named, &at(v6)).unwrap();
    let mut o = opts("claude", &["--model", MODEL]);
    prepare_spawn_with(&mut o, false, &|_| Ok(pinned.clone()), false, share.path(), &|_, _| None).unwrap();
    assert_eq!(o.env.get("ANTHROPIC_BASE_URL").map(String::as_str), Some("http://[::1]:1234"));
}

// ── A runtime on a connected machine: the relay (step 1f) ───────────────────

const RELAY: &str = "http://127.0.0.1:4321/runtime/rt-abcd1234";
/// A fake relay token, never a real-looking shape.
const RELAY_TOKEN: &str = "relay-token-fake-0001";

/// `rt-abcd1234` on the Machines entry `bob@lab.example:22`, port 8000.
fn host_record() -> RuntimeRecord {
    let settings: crate::schema::Settings = serde_json::from_value(json!({ "local_runtimes": [
        { "id": ID, "kind": "openai_compat", "label": "My LM", "host": "bob@lab.example:22", "remote_port": 8000, "remote_prefix": "/engines" }
    ] }))
    .unwrap();
    let machines = || super::super::host_bound::Machines {
        projects: std::sync::Arc::new(serde_json::from_value(json!([])).unwrap()),
        globals: vec![crate::schema::global_machine::GlobalMachine {
            id: "m1".into(),
            user: Some("bob".into()),
            host: "lab.example".into(),
            port: None,
            label: None,
            auto_connect: None,
        }],
    };
    let record = super::super::runtime_for_with(false, Some(&settings), &machines, ID).unwrap();
    assert!(record.host.is_some() && record.base.port == 0);
    record
}

/// One issued grant: runtime id, scope, tab, tmux session.
type Issued = (String, String, String, Option<String>);

/// A relay with a forward open, recording the grants it issued.
#[derive(Default)]
struct OpenRelay {
    issued: std::cell::RefCell<Vec<Issued>>,
}

impl Relay for OpenRelay {
    fn base(&self, id: &str) -> Result<String, String> {
        assert_eq!(id, ID);
        Ok(RELAY.to_string())
    }
    fn token(&self, id: &str, scope: &str, tab: &str, tmux: Option<&str>) -> Result<String, String> {
        self.issued.borrow_mut().push((id.into(), scope.into(), tab.into(), tmux.map(str::to_string)));
        Ok(RELAY_TOKEN.to_string())
    }
}

/// Everything a spawn wrote under `dir`, as text.
fn written_under(dir: &Path) -> String {
    let mut all = String::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(next) = stack.pop() {
        for entry in std::fs::read_dir(&next).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else {
                all.push_str(&std::fs::read_to_string(&path).unwrap_or_default());
            }
        }
    }
    all
}

/// The token, and any placeholder `:0` address, in none of what a spawn
/// leaves outside the environment carrier.
fn no_token_and_no_zero_port(o: &PtyOptions, carrier: &str, spawn: &RuntimeSpawn, share: &Path, cli: &str) {
    assert!(o.args.iter().all(|a| !a.contains(RELAY_TOKEN)), "{cli}: the token is never on the argv");
    assert_eq!(o.env.get(carrier).map(String::as_str), Some(RELAY_TOKEN), "{cli}: under its carrier");
    for (k, val) in &o.env {
        assert!(k == carrier || !val.contains(RELAY_TOKEN), "{cli}: {k} holds the token");
        assert!(!val.contains("127.0.0.1:0") && !val.contains(":0/"), "{cli}: {k}={val}");
    }
    let spawned = format!("{spawn:?}");
    assert!(!spawned.contains(RELAY_TOKEN), "{cli}: never in a config");
    assert!(!spawned.contains("127.0.0.1:0") && !spawned.contains(":0/"), "{cli}: {spawned}");
    let files = written_under(share);
    assert!(!files.contains(RELAY_TOKEN) && !files.contains("127.0.0.1:0"), "{cli}: {files}");
}

/// Each CLI on a runtime on a connected machine is pointed at the relay, its
/// token under a carrier and named (never written) by its config; the
/// record's placeholder `127.0.0.1:0` reaches nothing.
#[test]
fn every_driver_on_a_connected_machine_names_the_relay_and_never_the_placeholder() {
    use crate::services::agent_api_keys::ANTHROPIC_CARRIER;
    use crate::services::api_proxy::{RUNTIME_TOKEN_CARRIER, RUNTIME_TOKEN_ENV};
    let rec = host_record();
    assert_eq!(rec.base.url(), "http://127.0.0.1:0/engines", "the placeholder the relay replaces");
    let provider = format!("model_provider=\"{ID}\"");
    let model_arg = format!("{ID}/{MODEL}");

    // Claude Code: the relay as its base, the token as ANTHROPIC_AUTH_TOKEN's carrier.
    let share = tempfile::tempdir().unwrap();
    let relay = OpenRelay::default();
    let mut o = opts("claude", &["--model", MODEL]);
    o.tmux_session = Some("tab-session".into());
    let spawn = prepare_spawn_via(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None, &relay).unwrap().unwrap();
    assert_eq!(env_of(&o, "ANTHROPIC_BASE_URL").as_deref(), Some(RELAY));
    assert!(!o.env.contains_key("ANTHROPIC_AUTH_TOKEN"), "no placeholder: the carrier sets it");
    assert_eq!(env_of(&o, "NO_PROXY").as_deref(), Some("127.0.0.1,localhost,::1"), "the relay is reached directly");
    no_token_and_no_zero_port(&o, ANTHROPIC_CARRIER, &spawn, share.path(), "claude");
    let scope = crate::services::agent_home::scope_of(Some("p"));
    assert_eq!(relay.issued.borrow().as_slice(), &[(ID.to_string(), scope.clone(), "p:tab".to_string(), Some("tab-session".to_string()))]);

    // Codex: the block's base_url and env_key.
    let share = tempfile::tempdir().unwrap();
    let mut o = opts("codex", &["-c", &provider, "--model", MODEL]);
    let spawn = prepare_spawn_via(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None, &OpenRelay::default()).unwrap().unwrap();
    let codex = spawn.codex.clone().unwrap();
    assert_eq!((codex.base_url.as_str(), codex.env_key.as_deref()), (RELAY, Some(RUNTIME_TOKEN_ENV)));
    no_token_and_no_zero_port(&o, RUNTIME_TOKEN_CARRIER, &spawn, share.path(), "codex");
    let block = crate::services::agent_home::with_codex_runtime_provider("", ID, &codex.name, &codex.base_url, codex.env_key.as_deref(), &|_| true).unwrap();
    assert!(block.contains(&format!("base_url = \"{RELAY}/v1\"")) && block.contains("env_key = \"LOCAL_RUNTIME_TOKEN\""), "{block}");
    assert!(!block.contains(RELAY_TOKEN) && !block.contains(":0/"), "{block}");

    // OpenCode: the provider's baseURL, its key as `{env:…}`.
    let share = tempfile::tempdir().unwrap();
    let mut o = opts("opencode", &["--model", &model_arg]);
    let spawn = prepare_spawn_via(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None, &OpenRelay::default()).unwrap().unwrap();
    let cfg: serde_json::Value = serde_json::from_str(spawn.opencode_config.as_deref().unwrap()).unwrap();
    assert_eq!(cfg["provider"][ID]["options"]["baseURL"], format!("{RELAY}/v1"));
    assert_eq!(cfg["provider"][ID]["options"]["apiKey"], "{env:LOCAL_RUNTIME_TOKEN}");
    no_token_and_no_zero_port(&o, RUNTIME_TOKEN_CARRIER, &spawn, share.path(), "opencode");

    // vibe: api_base and api_key_env_var in the written config.
    let share = tempfile::tempdir().unwrap();
    let mut o = vibe_opts(MODEL);
    let spawn = prepare_spawn_via(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None, &OpenRelay::default()).unwrap().unwrap();
    let written = std::fs::read_to_string(vibe_runtime_home(share.path(), ID, MODEL).join("config.toml")).unwrap();
    assert!(written.contains(&format!("api_base = \"{RELAY}/v1\"")) && written.contains("api_key_env_var = \"LOCAL_RUNTIME_TOKEN\""), "{written}");
    no_token_and_no_zero_port(&o, RUNTIME_TOKEN_CARRIER, &spawn, share.path(), "vibe");

    // The carrier is the one `agent_exec` maps to the variable the configs name.
    assert_eq!(RUNTIME_TOKEN_CARRIER, crate::services::agent_exec::carrier_name(RUNTIME_TOKEN_ENV));
    assert!(crate::services::agent_exec::targets().contains(&RUNTIME_TOKEN_ENV));
    assert!(crate::services::tmux_local::SECRET_ENV.contains(&RUNTIME_TOKEN_CARRIER));
}

/// No forward (or no relay): the spawn is refused with the tunnel-down code,
/// before anything is written or any grant issued.
#[test]
fn a_spawn_on_a_connected_machine_with_no_forward_is_refused_and_writes_nothing() {
    let rec = host_record();
    let provider = format!("model_provider=\"{ID}\"");
    let model_arg = format!("{ID}/{MODEL}");
    for mut o in [opts("claude", &["--model", MODEL]), opts("codex", &["-c", &provider, "--model", MODEL]), opts("opencode", &["--model", &model_arg]), vibe_opts(MODEL)] {
        let share = tempfile::tempdir().unwrap();
        let before = format!("{o:?}");
        let err = prepare_spawn_with(&mut o, false, &|_| Ok(rec.clone()), false, share.path(), &|_, _| None).unwrap_err();
        assert!(err.starts_with(super::super::TUNNEL_DOWN), "{}: {err}", o.cmd);
        assert_eq!(format!("{o:?}"), before, "{}: nothing set", o.cmd);
        assert_eq!(std::fs::read_dir(share.path()).unwrap().count(), 0, "{}: nothing written", o.cmd);
    }
    // The live relay with no registry row says the same.
    let err = LiveRelay.base("rt-nofwd001").unwrap_err();
    assert!(err.starts_with(super::super::TUNNEL_DOWN), "{err}");
    // A runtime on this computer never asks the relay.
    struct Panics;
    impl Relay for Panics {
        fn base(&self, _: &str) -> Result<String, String> {
            panic!("a local runtime asked the relay")
        }
        fn token(&self, _: &str, _: &str, _: &str, _: Option<&str>) -> Result<String, String> {
            panic!("a local runtime asked the relay")
        }
    }
    let local = record(ID, "lmstudio", "http://127.0.0.1:1234");
    let share = tempfile::tempdir().unwrap();
    let mut o = opts("claude", &["--model", MODEL]);
    prepare_spawn_via(&mut o, false, &|_| Ok(local.clone()), false, share.path(), &|_, _| None, &Panics).unwrap();
    assert_eq!(env_of(&o, "ANTHROPIC_AUTH_TOKEN").as_deref(), Some("placeholder"));
}

/// The token never enters the argv, a config or a message: the spawn code
/// only inserts it into the environment under its carrier.
#[test]
fn the_relay_token_is_only_ever_inserted_under_its_carrier() {
    let source = include_str!("../launch.rs");
    let code = &source[..source.find("#[cfg(test)]").unwrap_or(source.len())];
    let uses: Vec<&str> = code.lines().filter(|l| l.contains("token") && !l.trim_start().starts_with("//")).collect();
    assert!(uses.iter().any(|l| l.contains("opts.env.insert(carrier.to_string(), token);")), "{uses:#?}");
    for line in &uses {
        assert!(!line.contains("args") && !line.contains("format!(") && !line.contains("eprintln!"), "{line}");
    }
}
