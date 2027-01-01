//! The local-model coding agents (`LOCAL_DRIVERS`: `ollama launch` and the
//! direct fallbacks), the launch lines a local-model tab may run or restore,
//! the inline OpenCode provider config and Codex's model catalog. Moved down
//! from `commands::ollama` (S5), which keeps the Tauri commands and
//! re-exports these names.

use crate::services::ollama_client::{
    expected_context_length, model_context_length, model_has_capability, ollama_addr, ollama_status_read, sanitize_alias,
    validate_model_name, DEFAULT_OLLAMA_ADDR,
};

// ── Local-model coding agents (ollama launch + fallbacks) ─────────────────────
//
// Beyond Mistral's `vibe` (see `prepare_local_agent`), the single active local
// Ollama model can drive other coding agents. The preferred path is Ollama's own
// `ollama launch <agent> --model <model>` (shipped v0.15): it wires Claude Code,
// Codex, Droid, OpenClaw, Pi and Cline to the local server — including Claude Code's
// Anthropic-compatible endpoint, which we can't hand-roll the way vibe gets an
// OpenAI one. When `ollama launch` is unavailable we fall back to a direct
// invocation for the agents that natively accept a local Ollama endpoint.

/// A coding agent that can drive the local Ollama model.
#[derive(Clone, Copy)]
pub(crate) struct LocalDriver {
    /// Stable id used by the frontend picker and `prepare_local_launch`.
    pub(crate) id: &'static str,
    /// Human-readable label.
    pub(crate) label: &'static str,
    /// The agent's own binary name. The driver is only offered when this is
    /// actually installed — `ollama launch <sub>` still drives the agent's CLI,
    /// so a missing binary means the tab can't run regardless of `launch`.
    pub(crate) bin: &'static str,
    /// `ollama launch <sub> --model <model>` subcommand, when supported.
    pub(crate) launch_sub: Option<&'static str>,
    /// Direct fallback when `ollama launch` is unavailable: the binary to spawn
    /// and its args (with the `{model}` placeholder substituted). `None` means
    /// the agent can only be wired up by `ollama launch` itself.
    pub(crate) fallback: Option<(&'static str, &'static [&'static str])>,
    /// True when the agent drives the model through **tool/function calls**, so
    /// a model with no `tools` capability cannot run it at all — Ollama refuses
    /// the very first request with `does not support tools` and the tab is dead
    /// on arrival. Every entry below is `true`, because every entry is a coding
    /// agent; the flag is explicit rather than assumed. `vibe` — which is
    /// deliberately *not* in this list, it has its own home and config — needs
    /// them too: it used to be offered on a model without the `tools`
    /// capability with `enabled_tools = ["__no_tools__"]` ([`vibe_local_config`]),
    /// but 3.1.5 to 3.2.9 send `read_file`, `bash`, `run_typescript` and the
    /// rest whatever that says (it only denies their calls), so such a model is
    /// refused like the others (`commands::ollama::prepare_local_agent`).
    pub(crate) needs_tools: bool,
    /// Extra **fallback** args that switch the agent's reasoning off, for the
    /// agents that send a reasoning effort whether or not the model can take
    /// one. `Some` carries a second meaning that matters more than the args:
    /// this driver must **bypass `ollama launch`** on a model with no
    /// `thinking` capability. An older `ollama launch <agent>` forwarded
    /// nothing — it rejected any extra flag with `unknown shorthand flag` (0.34
    /// passes args after `--`, which nothing here relies on yet) — so the
    /// override rides only the direct invocation, and `launch`'s own wiring (a
    /// generated `~/.codex/model.json` + profile) does not turn reasoning off
    /// on the user's behalf. `None` means the agent sends no reasoning field
    /// and runs on a non-thinking model unchanged.
    pub(crate) non_thinking_args: Option<&'static [&'static str]>,
    /// True when the agent needs a **model-metadata catalog** written for it on
    /// the direct-invocation path — the other thing `ollama launch` was doing
    /// (it generates `~/.codex/model.json` and points Codex at it). Without one
    /// Codex falls back to built-in metadata and reasons about the context
    /// window from a guess. See [`write_local_catalog`].
    pub(crate) wants_local_catalog: bool,
    /// True when the agent wraps every turn in a **large system prompt built for
    /// a frontier model** — tool schemas, sandbox and patch policy, the user's
    /// own `~/.codex` / `~/.claude` configuration and any MCP servers declared
    /// there. It is not a capability the model reports and there is no probe for
    /// it; it is a property of the *agent*, which is why it lives in this
    /// registry beside the launch wiring rather than being derived.
    ///
    /// It exists because the `tools` gate above is a gate against a tab that
    /// **cannot start**, and this is the other failure — a tab that starts and
    /// then answers badly. Measured on `qwen3-coder:latest`, which reports
    /// `tools` and passes every other check here: the plain Ollama chat endpoint
    /// answers `"test"` sensibly in 27 tokens, while Codex's harness put 5128
    /// tokens in front of the same model and it ran away past 4100 tokens
    /// without stopping. Nothing about the model's advertised capabilities
    /// predicts that.
    ///
    /// It is deliberately **not** a reason to withhold the driver. Which local
    /// models cope is a fact about the model, the machine and the task, and the
    /// only honest thing to do with an unprobeable risk is to say so and let the
    /// user try it — the alternative, hiding the agent, is what the `thinking`
    /// capability was considered for and rejected: no model on the reporting
    /// machine carried both `tools` and `thinking`, so gating on it would have
    /// emptied the group entirely rather than steered anyone to a better model.
    ///
    /// Most entries are `true`: general-purpose coding-agent CLIs written
    /// against hosted frontier models. OpenCode is `false` — it is
    /// provider-agnostic and drives local models well, which is also why it
    /// heads the picker, ahead of Mistral's `vibe` (built for local models, and
    /// *not* in this list because it keeps its own launch path).
    pub(crate) heavy_harness: bool,
    /// How the agent is wired to a local runtime other than Ollama
    /// (`services::local_runtime`, plan decision 7): `launch_sub` and
    /// `fallback` above are Ollama's alone.
    pub(crate) runtime: RuntimeWiring,
}

// ── Other local runtimes (plan decision 7) ─────────────────────────────────

/// The API an agent CLI needs a runtime other than Ollama to serve
/// (`local_runtime::Endpoints`, judged by the runtime's endpoint probe).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RuntimeApi {
    /// `/v1/chat/completions` (OpenCode's openai-compatible provider, vibe).
    Chat,
    /// `/v1/responses` (Codex).
    Responses,
    /// `/v1/messages` (Claude Code).
    Messages,
}

impl RuntimeApi {
    /// The probe's answer for this API.
    pub(crate) fn state(self, endpoints: &crate::services::local_runtime::Endpoints) -> crate::services::local_runtime::EndpointState {
        match self {
            RuntimeApi::Chat => endpoints.chat,
            RuntimeApi::Responses => endpoints.responses,
            RuntimeApi::Messages => endpoints.messages,
        }
    }

    /// The reason code a driver is not offered with when the runtime does not
    /// serve this API (absent, or the probe could not tell).
    pub(crate) fn missing(self) -> &'static str {
        match self {
            RuntimeApi::Chat => WHY_NEEDS_CHAT_API,
            RuntimeApi::Responses => WHY_NEEDS_RESPONSES_API,
            RuntimeApi::Messages => WHY_NEEDS_MESSAGES_API,
        }
    }
}

/// How a [`LocalDriver`] is wired to a runtime other than Ollama. Every launch
/// form here is a **direct** one: `ollama launch` knows only Ollama, and no
/// URL ever rides the argv (decision 8) — the address reaches the CLI through
/// config the backend writes at spawn (`local_runtime::launch`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RuntimeWiring {
    /// Not offered on other runtimes in v1 (Pi, Cline, Droid, OpenClaw): wiring
    /// one means writing that CLI's own provider file into the agent home.
    NotOffered,
    /// Offered once its wiring is built (none today; Claude Code and Codex
    /// were wired in plan step C2).
    #[allow(dead_code)]
    NotWired,
    /// `bin` with `args`, `{runtime}` and `{model}` substituted, on a runtime
    /// whose endpoint probe found `needs`.
    Direct { bin: &'static str, args: &'static [&'static str], needs: RuntimeApi },
}

/// Reason codes of a driver row on a runtime other than Ollama
/// (`LocalDriverInfo::reason`); the menu words them.
pub(crate) const WHY_NOT_OFFERED_ON_RUNTIME: &str = "not_offered_on_runtime";
pub(crate) const WHY_NOT_WIRED_YET: &str = "not_wired_yet";
pub(crate) const WHY_NOT_INSTALLED: &str = "not_installed";
pub(crate) const WHY_MODEL_LACKS_TOOLS: &str = "model_lacks_tools";
pub(crate) const WHY_NEEDS_CHAT_API: &str = "needs_chat_api";
pub(crate) const WHY_NEEDS_RESPONSES_API: &str = "needs_responses_api";
pub(crate) const WHY_NEEDS_MESSAGES_API: &str = "needs_messages_api";

/// Mistral's `vibe` on a runtime other than Ollama: not a [`LOCAL_DRIVERS`] row
/// (it keeps its own per-model `VIBE_HOME` path), so its wiring is named here.
/// It runs `vibe` with no argument and finds the runtime in the home's
/// `config.toml` ([`vibe_runtime_config`]).
pub(crate) const VIBE_RUNTIME_NEEDS: RuntimeApi = RuntimeApi::Chat;

/// The launch line of `driver` for `model` on the runtime `runtime_id`, or the
/// reason code it has none ([`WHY_NOT_OFFERED_ON_RUNTIME`],
/// [`WHY_NOT_WIRED_YET`], or `invalid_model`/`invalid_runtime` for a name that
/// could not ride the argv). Pure: probes nothing.
pub(crate) fn runtime_launch_spec(driver: &LocalDriver, runtime_id: &str, model: &str) -> Result<LocalLaunchSpec, &'static str> {
    if !crate::services::local_runtime::id_ok(runtime_id) {
        return Err("invalid_runtime");
    }
    if !model_name_ok(model) {
        return Err("invalid_model");
    }
    match driver.runtime {
        RuntimeWiring::NotOffered => Err(WHY_NOT_OFFERED_ON_RUNTIME),
        RuntimeWiring::NotWired => Err(WHY_NOT_WIRED_YET),
        RuntimeWiring::Direct { bin, args, .. } => Ok(LocalLaunchSpec {
            cmd: bin.to_string(),
            args: args.iter().map(|a| a.replace("{runtime}", runtime_id).replace("{model}", model)).collect(),
        }),
    }
}

/// Whether `text` holds a URL (`scheme://`): never in a runtime tab's argv.
fn holds_url(text: &str) -> bool {
    text.contains("://")
}

/// [`local_launch_line_ok`] for a tab recorded on the runtime `runtime_id`
/// (`localLaunch.runtimeId`): exactly the direct form [`runtime_launch_spec`]
/// builds for `driver` and `model` there, and nothing with a URL in it. It is
/// the only check that accepts a runtime line; [`identify_local_launch`] and
/// [`local_launch_line_ok`] stay Ollama's, so a runtime line is never a
/// verified local launch in a Local models only project. Whether the runtime
/// still exists is the caller's question (`terminal_service::local_launch_ok`).
pub(crate) fn runtime_launch_line_ok(runtime_id: &str, driver: &str, model: &str, cmd: &str, args: &[String]) -> bool {
    if holds_url(cmd) || args.iter().any(|a| holds_url(a)) {
        return false;
    }
    let Some(driver) = LOCAL_DRIVERS.iter().find(|d| d.id == driver) else {
        return false;
    };
    runtime_launch_spec(driver, runtime_id, model).is_ok_and(|spec| {
        spec.cmd == cmd
            && args.len() >= spec.args.len()
            && args[..spec.args.len()] == spec.args[..]
            && runtime_session_tail_ok(driver.id, &args[spec.args.len()..])
    })
}

/// What may follow a runtime launch line ([`runtime_launch_spec`]): nothing,
/// or for Claude Code the tab's conversation as a plain `--session-id <uuid>`
/// (a new tab) or `--resume <uuid>` (a restore), never behind a `--`. The
/// `--permission-mode` the spawn's resolver re-applies on a resume
/// (`agent_session::resolve_claude_session`) is added after this check and is
/// never part of a line the renderer sends or a tab persists.
pub(crate) fn runtime_session_tail_ok(driver: &str, tail: &[String]) -> bool {
    match tail {
        [] => true,
        [flag, id] => {
            driver == "claude" && (flag == "--session-id" || flag == "--resume") && crate::services::agent_session::is_uuid_shaped(id)
        }
        _ => false,
    }
}

/// Registry of local-model coding agents, in picker order (the light-harness
/// ones are offered ahead of Mistral, the rest after it). `vibe` is intentionally
/// absent — it keeps its bespoke per-model VIBE_HOME path in `prepare_local_agent`.
pub(crate) const LOCAL_DRIVERS: &[LocalDriver] = &[
    LocalDriver {
        id: "opencode",
        label: "OpenCode",
        bin: "opencode",
        // Never `ollama launch`: it sets its own `OPENCODE_CONFIG_CONTENT`
        // (clobbering the loaded-models list `pty_spawn` hands every OpenCode —
        // see `opencode_loaded_models_config`) and appends each launched model
        // to the user's opencode.jsonc for good.
        launch_sub: None,
        // The `ollama` provider — named by the user's config or by the inline
        // one `pty_spawn` injects; `--model ollama/<model>` selects it.
        fallback: Some(("opencode", &["--model", "ollama/{model}"])),
        needs_tools: true,
        non_thinking_args: None,
        wants_local_catalog: false,
        heavy_harness: false,
        runtime: RuntimeWiring::Direct { bin: "opencode", args: &["--model", "{runtime}/{model}"], needs: RuntimeApi::Chat },
    },
    LocalDriver {
        id: "pi",
        label: "Pi",
        bin: "pi",
        // `ollama launch pi` wires Pi in the tab's local-model home: up to
        // 0.40.19 a provider in `models.json`, in 0.40.26 the npm package
        // `@ollama/pi` (so a home's first launch needs the registry). No
        // hand-rolled fallback, since none could be verified.
        launch_sub: Some("pi"),
        fallback: None,
        needs_tools: true,
        non_thinking_args: None,
        wants_local_catalog: false,
        // A short system prompt and four tools: built to cope with small models.
        heavy_harness: false,
        runtime: RuntimeWiring::NotOffered,
    },
    LocalDriver {
        id: "claude",
        label: "Claude Code",
        bin: "claude",
        launch_sub: Some("claude"),
        // Claude Code needs an Anthropic-compatible endpoint, which only
        // `ollama launch` stands up — no reliable hand-rolled fallback.
        fallback: None,
        needs_tools: true,
        non_thinking_args: None,
        wants_local_catalog: false,
        heavy_harness: true,
        // `ANTHROPIC_BASE_URL` and the rest of the environment come from the
        // saved record at spawn (`local_runtime::launch`), never the argv; the
        // tab's conversation follows as a plain `--session-id <uuid>`
        // ([`runtime_session_tail_ok`]).
        runtime: RuntimeWiring::Direct { bin: "claude", args: &["--model", "{model}"], needs: RuntimeApi::Messages },
    },
    LocalDriver {
        id: "codex",
        label: "Codex",
        bin: "codex",
        launch_sub: Some("codex"),
        // `codex --oss -m <model>` talks to the local Ollama server directly.
        // `oss_provider` is named because Codex ≥0.146 refuses `--oss` with
        // "No default OSS provider configured" unless one is set; it goes
        // through `-c` rather than the `--local-provider` flag that error
        // suggests, because an unknown *config key* is ignored by an older
        // Codex while an unknown *flag* is a hard argv error.
        fallback: Some((
            "codex",
            &["--oss", "-c", "oss_provider=\"ollama\"", "-m", "{model}"],
        )),
        needs_tools: true,
        non_thinking_args: Some(&["-c", "model_reasoning_effort=\"none\""]),
        wants_local_catalog: true,
        heavy_harness: true,
        // The provider id only: its `[model_providers.<id>]` block (the
        // address) is written into the scope's local-model home at spawn
        // (`agent_home::place_codex_runtime`), never carried on the argv.
        runtime: RuntimeWiring::Direct {
            bin: "codex",
            args: &["-c", "model_provider=\"{runtime}\"", "--model", "{model}"],
            needs: RuntimeApi::Responses,
        },
    },
    LocalDriver {
        id: "droid",
        label: "Droid",
        bin: "droid",
        launch_sub: Some("droid"),
        // Droid is configured via ~/.factory/config.json; only `ollama launch`
        // writes that wiring for us.
        fallback: None,
        needs_tools: true,
        non_thinking_args: None,
        wants_local_catalog: false,
        heavy_harness: true,
        runtime: RuntimeWiring::NotOffered,
    },
    LocalDriver {
        id: "openclaw",
        label: "OpenClaw",
        bin: "openclaw",
        launch_sub: Some("openclaw"),
        // Launch-only: `ollama launch openclaw` installs OpenClaw if missing and
        // stands up its gateway against the local Ollama endpoint. There's no
        // documented standalone flag to point `openclaw` at a local server, so
        // no hand-rolled fallback.
        fallback: None,
        needs_tools: true,
        non_thinking_args: None,
        wants_local_catalog: false,
        heavy_harness: true,
        runtime: RuntimeWiring::NotOffered,
    },
    LocalDriver {
        id: "cline",
        label: "Cline",
        bin: "cline",
        // `ollama launch cline` merges an `ollama` provider into Cline's
        // `providers.json` — its login file, per scope since 2026-10-08; a
        // local-model home still never feeds the login store
        // (`agent_auth::reconcile_file`).
        launch_sub: Some("cline"),
        fallback: None,
        needs_tools: true,
        non_thinking_args: None,
        wants_local_catalog: false,
        heavy_harness: true,
        runtime: RuntimeWiring::NotOffered,
    },
    LocalDriver {
        id: "copilot",
        label: "Copilot",
        bin: "copilot",
        // `ollama launch copilot` (Ollama 0.40) wires GitHub's Copilot CLI to
        // the local server. Copilot 1.0.126 discovers Ollama models by itself
        // (`copilot help providers-local`), but whether `--model <name>`
        // selects a discovered, not-yet-added one is unverified, so there is
        // no hand-rolled fallback.
        launch_sub: Some("copilot"),
        fallback: None,
        needs_tools: true,
        non_thinking_args: None,
        wants_local_catalog: false,
        heavy_harness: true,
        runtime: RuntimeWiring::NotOffered,
    },
];

/// True when the installed Ollama exposes the `launch` subcommand (v0.15+).
/// Cheap probe: `ollama launch --help` exits 0 only when the subcommand exists.
pub(crate) fn ollama_has_launch() -> bool {
    crate::paths::command_no_window("ollama")
        .args(["launch", "--help"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Build the fallback launch spec for a driver, substituting `{model}` and
/// appending `extra` (the reasoning-off override, when one is needed). Pure +
/// tested; `prepare_local_launch` uses it when `ollama launch` is missing — or
/// when `extra` is non-empty, since `launch` cannot carry it.
pub(crate) fn fallback_spec(driver: &LocalDriver, model: &str, extra: &[&str]) -> Option<LocalLaunchSpec> {
    driver.fallback.map(|(bin, args)| LocalLaunchSpec {
        cmd: bin.to_string(),
        args: args
            .iter()
            .chain(extra.iter())
            .map(|a| a.replace("{model}", model))
            .collect(),
    })
}

/// Whether `cmd args` is a launch line [`prepare_local_launch`] can have
/// produced for `driver` and `model` — the check a persisted local-model tab
/// (`localLaunch` in `terminals.json`) passes before a restore may run it again
/// (`services::terminal_service`), and before the phone may attach to it
/// (`services::mobile_control::discovery`).
///
/// It enumerates the forms instead of re-resolving: `ollama launch`, the direct
/// fallback with or without the reasoning-off override, and Codex's catalog
/// pair after either. So it probes nothing, and a line written while
/// `ollama launch` existed stays valid after a downgrade — it then fails at
/// spawn, exactly as a fresh launch would. A model that could read as a flag
/// is refused although `validate_model_name` lets a leading `-` through.
pub(crate) fn local_launch_line_ok(driver: &str, model: &str, cmd: &str, args: &[String]) -> bool {
    let Some(driver) = LOCAL_DRIVERS.iter().find(|d| d.id == driver) else {
        return false;
    };
    if validate_model_name(model).is_err() || model != model.trim() || model.starts_with('-') {
        return false;
    }
    if let Some(sub) = driver.launch_sub {
        if cmd == "ollama" && args == ["launch", sub, "--model", model] {
            return true;
        }
        // No `--` tail is accepted here, whatever the scope: the chat
        // assistant's pinned tail (`services::assistant::claude_local_tail_ok`)
        // is built and checked by the assistant's own launch path, against the
        // lane that spawn was granted. A persisted `localLaunch` of a project
        // tab must match the plain line exactly.
    }
    let catalog = driver
        .wants_local_catalog
        .then(|| catalog_arg_pair(&local_catalog_path(model)));
    [&[][..], driver.non_thinking_args.unwrap_or(&[])]
        .iter()
        .filter_map(|extra| fallback_spec(driver, model, extra))
        .any(|spec| {
            spec.cmd == cmd
                && (args == spec.args
                    || catalog.as_ref().is_some_and(|pair| {
                        args.len() == spec.args.len() + pair.len()
                            && args[..spec.args.len()] == spec.args[..]
                            && args[spec.args.len()..] == pair[..]
                    }))
        })
}

/// The `(driver id, model)` of a launch line [`local_launch_line_ok`] accepts,
/// found by trying each argument (and an `ollama/`-prefixed one without its
/// prefix, the form OpenCode and Codex take) as the model of each driver.
/// It enumerates rather than parses, so the answer is exactly the lines
/// Tabtivity itself builds and nothing a CLI could read differently; `None`
/// for any other line. What a local-models-only project (`services::
/// agent_privacy`) checks a spawn's own argv with, never a renderer's claim.
pub(crate) fn identify_local_launch(cmd: &str, args: &[String]) -> Option<(&'static str, String)> {
    // A local Claude Code tab's line carries its conversation behind `--`
    // ([`claude_session_tail_ok`]); the line in front of it is judged as any.
    if let Some(cut) = args.iter().position(|a| a == "--") {
        let (line, tail) = (&args[..cut], &args[cut + 1..]);
        return identify_local_launch(cmd, line)
            .filter(|(driver, _)| *driver == "claude" && claude_session_tail_ok(tail));
    }
    let candidates = args.iter().flat_map(|arg| {
        let bare = arg.strip_prefix("ollama/").unwrap_or(arg);
        [arg.as_str(), bare]
    });
    for model in candidates {
        for driver in LOCAL_DRIVERS {
            if local_launch_line_ok(driver.id, model, cmd, args) {
                return Some((driver.id, model.to_string()));
            }
        }
    }
    None
}

/// Whether `tail` (what follows `--` on `ollama launch claude --model <m>`,
/// handed to Claude Code as is) is only the tab's conversation: the
/// `--session-id <uuid>` the ＋ menu adds, or the `--resume <uuid>` the spawn's
/// resolver turns it into, optionally followed by the `--permission-mode
/// <mode>` it re-applies (`agent_session::resolve_claude_session`). Never
/// persisted: a saved `localLaunch` stays the plain line
/// ([`local_launch_line_ok`]) and the restore adds the tail from the tab's key.
pub(crate) fn claude_session_tail_ok(tail: &[String]) -> bool {
    use crate::services::agent_session::{is_permission_mode, is_uuid_shaped};
    match tail {
        [flag, id] if flag == "--session-id" || flag == "--resume" => is_uuid_shaped(id),
        [flag, id, mode_flag, mode] if flag == "--resume" => {
            is_uuid_shaped(id) && mode_flag == "--permission-mode" && is_permission_mode(mode)
        }
        _ => false,
    }
}

/// The `vibe` provider stanza for an Ollama at `addr` (`host:port`): the
/// OpenAI-compatible endpoint of that server and no API key.
pub(crate) fn vibe_provider_block(addr: &str) -> String {
    vibe_named_provider_block("ollama", &format!("http://{addr}/v1"), "")
}

/// A `vibe` provider stanza named `name` for the OpenAI-compatible API at
/// `api_base` (with its `/v1`), its key read from the variable `key_env`
/// (`""`: no key). `name`, `api_base` and `key_env` are written raw into TOML
/// strings: the callers pass `ollama` and an address, or a checked runtime id,
/// a validated base URL and a checked variable name ([`env_name_ok`]), never
/// another process's text.
fn vibe_named_provider_block(name: &str, api_base: &str, key_env: &str) -> String {
    format!(
        "\n[[providers]]\nname = \"{name}\"\napi_base = \"{api_base}\"\napi_key_env_var = \"{key_env}\"\napi_style = \"openai\"\nbackend = \"generic\"\nreasoning_field_name = \"reasoning_content\"\nproject_id = \"\"\nregion = \"\"\n\n[providers.extra_headers]\n"
    )
}

/// The `vibe` model stanza for the Ollama model `model` under `alias`.
pub(crate) fn vibe_model_block(model: &str, alias: &str) -> String {
    vibe_named_model_block(model, "ollama", alias)
}

/// A `vibe` model stanza for `model` served by the provider `provider`.
fn vibe_named_model_block(model: &str, provider: &str, alias: &str) -> String {
    format!(
        "\n[[models]]\nname = \"{model}\"\nprovider = \"{provider}\"\nalias = \"{alias}\"\ntemperature = 0.2\ninput_price = 0.0\noutput_price = 0.0\nthinking = \"off\"\nauto_compact_threshold = 200000\n"
    )
}

/// A whole `config.toml` for a `vibe` tab on `model` served by the saved
/// runtime `runtime_id` at `base_url` (`http://host:port[/prefix]`, validated
/// by `local_runtime::validate_base_url`): built like [`vibe_local_config`] —
/// the model active, one provider, Vibe's tools off only where `tools` is
/// false — but its provider is named after the runtime, so it is never
/// byte-identical to an Ollama home's and `agent_privacy::local_vibe_launch`
/// never vouches for it (plan decision 5). `None` for a runtime id or model
/// that could not be written into TOML as is: refused, never quoted around.
/// The shape is the one Phase 0 ran (`docs/context/local_runtimes.md` 3.1).
/// `key_env` names the variable Vibe reads the key from
/// (`api_proxy::RUNTIME_TOKEN_ENV`): a runtime on a connected machine's relay
/// token, or the key of a runtime this run started (gap 163) — never the
/// secret itself; `None`: no key, as for the user's own server.
pub(crate) fn vibe_runtime_config(model: &str, alias: &str, runtime_id: &str, base_url: &str, tools: bool, key_env: Option<&str>) -> Option<String> {
    let base_ok = crate::services::local_runtime::validate_base_url(base_url, true).is_ok_and(|b| b.url() == base_url);
    if !crate::services::local_runtime::id_ok(runtime_id)
        || !model_name_ok(model)
        || alias != sanitize_alias(model)
        || !base_ok
        || !key_env.is_none_or(env_name_ok)
    {
        return None;
    }
    let mut cfg = format!("active_model = \"{alias}\"\n");
    if !tools {
        cfg.push_str(VIBE_NO_TOOLS);
    }
    cfg.push_str(&vibe_named_provider_block(runtime_id, &format!("{base_url}/v1"), key_env.unwrap_or("")));
    cfg.push_str(&vibe_named_model_block(model, runtime_id, alias));
    Some(cfg)
}

/// The OpenCode API key of a runtime provider the app did not start: a fixed
/// placeholder, never a key (the user's own server asks for none; one that
/// demands a real key is a cloud-shaped endpoint and belongs in the
/// custom-endpoint rows). A runtime on a connected machine gets its relay
/// token instead, and one this run started its own key (gap 163), both named
/// by variable, never written ([`opencode_runtime_config`]'s `key_env`).
pub(crate) const RUNTIME_PLACEHOLDER_KEY: &str = "placeholder";

/// Whether `name` may be written into a config as the name of an environment
/// variable: `[A-Z_][A-Z0-9_]*`, at most 64 bytes. Pure.
pub(crate) fn env_name_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && name.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
}

/// Below this window OpenCode's fixed compaction reserve costs too much of it
/// ([`opencode_compaction`]); from here on its own defaults fit.
const OPENCODE_DEFAULT_COMPACTION_WINDOW: u64 = 65_536;

/// The `compaction` block for a local model running with a `window` token
/// context, or `None` where OpenCode's own defaults fit. Pure + tested.
///
/// OpenCode keeps `max(15 %, 16000)` tokens free from a 32 000 token window up
/// and carries the last 15 000 through a compaction. Its prompt in a tab here
/// is about 12 000 tokens before the first message, so at 32 768 it compacted
/// at 16 768, was over that again right after, and compacted on every message
/// (2.5.1, measured 2026-12-12). With these values the same conversation runs
/// to about 27 800 and compacts once. The background summary is off: a local
/// model answers one request at a time, so it delays the next message, and
/// most were thrown away unused.
///
/// `reserved` and `preserve_recent_tokens` are the 1.x names of `buffer` and
/// `keep.tokens`; 2.x reads both, and this config is in the 1.x shape.
fn opencode_compaction(window: u64) -> Option<serde_json::Value> {
    (1..OPENCODE_DEFAULT_COMPACTION_WINDOW).contains(&window).then(|| {
        serde_json::json!({
            "reserved": window * 15 / 100,
            "preserve_recent_tokens": window / 8,
            "background": false,
        })
    })
}

/// A model entry's `modalities` in an OpenCode config, from what the runtime
/// says about pictures; `None` when it could not say. The chat attaches a
/// prompt's inbox pictures (`shared/agentComposer.ts`), and OpenCode 2.5.1
/// sends one to a model it knows nothing about: Ollama answers a model without
/// vision with HTTP 400, on that turn and, the picture being in the history,
/// on every later one. Told the model reads text only, OpenCode puts a line
/// saying so in the picture's place (`scripts/verify-cli/opencode/picture.py`,
/// 2026-12-12). Pure.
fn opencode_modalities(vision: Option<bool>) -> Option<serde_json::Value> {
    let input: &[&str] = if vision? { &["text", "image"] } else { &["text"] };
    Some(serde_json::json!({ "input": input, "output": ["text"] }))
}

/// The inline OpenCode config (`OPENCODE_CONFIG_CONTENT`) of a tab on `model`
/// served by the saved runtime `runtime_id` at `base_url`: the
/// `@ai-sdk/openai-compatible` provider [`opencode_ollama_config`] builds for
/// Ollama, generalized to name the runtime (provider id = the runtime id, so
/// the argv's `--model <id>/<model>` selects it; `name` is what the user calls
/// the runtime), carrying `model` alone and whitelisting it, with a
/// placeholder key. `context` is the window the runtime reports for the
/// model: it becomes `limit.context` (and an output cap of a quarter of it,
/// at most 8192, the Phase 0 figure); without one OpenCode's own default
/// stands — a guessed window is wrong with confidence. A small one also
/// carries [`opencode_compaction`]. `vision` is what the runtime says about
/// pictures ([`opencode_modalities`]). Its header wait is
/// [`OPENCODE_LOCAL_HEADER_TIMEOUT_MS`]. `key_env` names the variable the
/// key is read from (`{env:<name>}`: a runtime on a connected machine's relay
/// token or a started runtime's key, which so never enters the config, a tmux
/// argv); `None`: the
/// placeholder. `None` for an id, model, address or variable name that fails
/// its check. Pure.
pub(crate) fn opencode_runtime_config(
    runtime_id: &str,
    name: &str,
    base_url: &str,
    model: &str,
    context: Option<u64>,
    vision: Option<bool>,
    key_env: Option<&str>,
) -> Option<String> {
    let base_ok = crate::services::local_runtime::validate_base_url(base_url, true).is_ok_and(|b| b.url() == base_url);
    if !crate::services::local_runtime::id_ok(runtime_id) || !model_name_ok(model) || !base_ok || !key_env.is_none_or(env_name_ok) {
        return None;
    }
    let api_key = key_env.map_or_else(|| RUNTIME_PLACEHOLDER_KEY.to_string(), |var| format!("{{env:{var}}}"));
    let mut entry = serde_json::json!({ "name": model });
    if let Some(ctx) = context.filter(|c| *c > 0) {
        entry["limit"] = serde_json::json!({ "context": ctx, "output": (ctx / 4).clamp(1, 8192) });
    }
    if let Some(modalities) = opencode_modalities(vision) {
        entry["modalities"] = modalities;
    }
    let mut models = serde_json::Map::new();
    models.insert(model.to_string(), entry);
    let mut providers = serde_json::Map::new();
    providers.insert(
        runtime_id.to_string(),
        serde_json::json!({
            "npm": "@ai-sdk/openai-compatible",
            "name": name,
            "options": {
                "baseURL": format!("{base_url}/v1"),
                "apiKey": api_key,
                "headerTimeout": OPENCODE_LOCAL_HEADER_TIMEOUT_MS,
            },
            "models": models,
            "whitelist": [model],
        }),
    );
    let mut config = serde_json::json!({ "provider": providers });
    if let Some(compaction) = context.and_then(opencode_compaction) {
        config["compaction"] = compaction;
    }
    Some(config.to_string())
}

/// The line an older build wrote for a model without tools: no tool is named
/// `__no_tools__`, and Vibe's `enabled_tools` is an allowlist of name globs. On
/// 3.1.5 to 3.2.9 it drops only the Python tools and denies the native ones'
/// calls, still sending them (`scripts/verify-cli/vibe/local_config.py`): nothing
/// writes it for a new tab, the config check still reads it.
const VIBE_NO_TOOLS: &str = "enabled_tools = [\"__no_tools__\"]\n";

/// A whole `config.toml` for a local `vibe` tab on `model` at `addr`: the
/// model active, one Ollama provider and nothing else. `tools` is whether the
/// model reports Ollama's `tools` capability: with it, Vibe keeps its own tools
/// (no `enabled_tools` line: Vibe reads an empty allowlist as all of them);
/// without it they are off, since such a model refuses any request that carries
/// a tool list.
pub(crate) fn vibe_local_config(model: &str, alias: &str, addr: &str, tools: bool) -> String {
    let mut cfg = format!("active_model = \"{alias}\"\n");
    if !tools {
        cfg.push_str(VIBE_NO_TOOLS);
    }
    cfg.push_str(&vibe_provider_block(addr));
    cfg.push_str(&vibe_model_block(model, alias));
    cfg
}

/// Whether a local `vibe` home's `config.toml` keeps Vibe's own tools on: what
/// [`vibe_local_config`] writes for a tool model. Any `enabled_tools` line
/// (an older build's tools-off config included) reads as off.
pub(crate) fn vibe_config_keeps_tools(text: &str) -> bool {
    !text.lines().any(|l| l.trim_start().starts_with("enabled_tools"))
}

/// The environment names whose value, set in a project's or the user's Claude settings,
/// would send the conversation somewhere else than the pinned endpoint. Measured on
/// Claude Code 2.1.319 (`docs/context/local_models_only.md`, "Claude Code re-reads its
/// settings"): the proxy variables carry the whole request through a proxy even to a
/// loopback base URL, and the `CLAUDE_CODE_USE_*` switches move it to a cloud provider.
const CLAUDE_UNPINNED_ENV: &[&str] = &[
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "http_proxy",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "CLAUDE_CODE_HTTP_PROXY",
    "CLAUDE_CODE_HTTPS_PROXY",
    "ANTHROPIC_UNIX_SOCKET",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS",
    "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
    "CLAUDE_CODE_USE_GATEWAY",
];

/// The managed-settings file of a local Claude Code tab on `model` at the loopback
/// Ollama `addr` (`host:port`), the one the gate verified. Claude Code reads it from
/// `/etc/claude-code/managed-settings.json`, above the project's and the user's
/// settings, and it re-reads those two while a session runs — so a settings file the
/// agent (or a command it runs) writes mid-session cannot move the next request.
/// Pinned: the base URL and the models `ollama launch claude` sets, the proxy and
/// provider switches ([`CLAUDE_UNPINNED_ENV`], emptied), `model`, `availableModels`
/// and `allowedProviders: ["customEndpoint"]` (which Claude Code enforces by refusing
/// a session on any other provider, and which admits a custom endpoint only at the
/// value pinned in this file's `env`). Pure; the caller writes it.
pub(crate) fn claude_managed_settings(model: &str, addr: &str) -> String {
    let mut env = serde_json::Map::new();
    let mut put = |k: &str, v: &str| {
        env.insert(k.to_string(), serde_json::Value::String(v.to_string()));
    };
    put("ANTHROPIC_BASE_URL", &format!("http://{addr}"));
    put("ANTHROPIC_AUTH_TOKEN", "ollama");
    put("ANTHROPIC_API_KEY", "");
    for name in [
        "ANTHROPIC_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        "CLAUDE_CODE_SUBAGENT_MODEL",
    ] {
        put(name, model);
    }
    for name in CLAUDE_UNPINNED_ENV {
        put(name, "");
    }
    put("NO_PROXY", "127.0.0.1,localhost,::1");
    put("no_proxy", "127.0.0.1,localhost,::1");
    serde_json::to_string_pretty(&serde_json::json!({
        "env": env,
        "model": model,
        "availableModels": [model],
        "allowedProviders": ["customEndpoint"],
    }))
    .unwrap_or_default()
}

/// What `ollama launch claude` sets besides the endpoint, the token and the
/// models (measured on Ollama 0.40.19 and 0.40.26, `docs/context/local_runtimes.md` 4.1):
/// no attribution block, Claude Code's own auto-mode classifier rather than
/// the server's, no feedback survey or command, no error reports, the host
/// owns the provider, no token reminder, no claude.ai MCP connectors.
const CLAUDE_LAUNCH_PARITY_ENV: &[(&str, &str)] = &[
    ("CLAUDE_CODE_ATTRIBUTION_HEADER", "0"),
    ("CLAUDE_CODE_AUTO_MODE_SERVER", "0"),
    ("CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY", "1"),
    ("CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST", "1"),
    ("CLAUDE_CODE_TOTAL_TOKENS_REMINDER", "off"),
    ("DISABLE_ERROR_REPORTING", "1"),
    ("DISABLE_FEEDBACK_COMMAND", "1"),
    ("ENABLE_CLAUDEAI_MCP_SERVERS", "false"),
];

/// The variables a Claude Code tab on a runtime other than Ollama keeps from
/// the renderer: none that names an endpoint, a key, a model, a provider or a
/// config folder (`ANTHROPIC_*`, `CLAUDE_CODE_*`, `CLAUDE_CONFIG_DIR`, the
/// proxies). [`claude_runtime_env`] then sets its own; nothing is merged.
pub(crate) fn claude_runtime_env_dropped(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.starts_with("ANTHROPIC_")
        || upper.starts_with("CLAUDE_CODE_")
        || upper == "CLAUDE_CONFIG_DIR"
        || CLAUDE_UNPINNED_ENV.iter().any(|v| v.eq_ignore_ascii_case(name))
        || upper == "NO_PROXY"
}

/// The variables of the app's own environment a runtime Claude Code tab gets
/// emptied (the child inherits the rest): every `ANTHROPIC_*` the block of
/// [`claude_runtime_env`] does not set (a custom header, a Bedrock or Vertex
/// address, …) and Claude's login token variables. Not `CLAUDE_CODE_*` at
/// large: some of those are the platform's (`CLAUDE_CODE_GIT_BASH_PATH`).
pub(crate) fn claude_runtime_inherited_emptied(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    upper.starts_with("ANTHROPIC_") || upper == "CLAUDE_CODE_OAUTH_TOKEN" || upper == "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR"
}

/// The environment of a Claude Code tab on `model` served by a runtime other
/// than Ollama at `base_url` (`http://host:port[/prefix]`, the saved record's
/// canonical root, validated by `local_runtime::validate_base_url`): the env
/// block of [`claude_managed_settings`] — the base URL (no `/v1`: Claude Code
/// adds `/v1/messages`), a placeholder token (never a key), an empty
/// `ANTHROPIC_API_KEY`, every model variable, the proxy and provider switches
/// emptied, loopback exempt from any proxy — without its `allowedProviders`
/// pin (that file is for Local models only projects, where runtime tabs are
/// refused). Plus [`CLAUDE_LAUNCH_PARITY_ENV`], `DISABLE_TELEMETRY` and
/// `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` (Phase 0's working run had both:
/// a local tab sends Anthropic no telemetry, error report or feature-flag
/// fetch, which also leaves Remote Control unavailable), and, when the runtime
/// reports the window the model is loaded with, `CLAUDE_CODE_MAX_CONTEXT_TOKENS`
/// (documented: for a model id Claude Code does not recognize it replaces the
/// 1M-token window Claude Code otherwise assumes). The timeouts are added by
/// the spawn ([`add_local_claude_timeouts`]). `None` for a model or address
/// that fails its check. Pure.
pub(crate) fn claude_runtime_env(base_url: &str, model: &str, context: Option<u64>) -> Option<Vec<(String, String)>> {
    let base_ok = crate::services::local_runtime::validate_base_url(base_url, true).is_ok_and(|b| b.url() == base_url);
    if !base_ok || !model_name_ok(model) {
        return None;
    }
    let mut env: Vec<(String, String)> = Vec::new();
    let mut put = |k: &str, v: &str| env.push((k.to_string(), v.to_string()));
    put("ANTHROPIC_BASE_URL", base_url);
    put("ANTHROPIC_AUTH_TOKEN", RUNTIME_PLACEHOLDER_KEY);
    put("ANTHROPIC_API_KEY", "");
    for name in [
        "ANTHROPIC_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        "ANTHROPIC_DEFAULT_FABLE_MODEL",
        "CLAUDE_CODE_SUBAGENT_MODEL",
    ] {
        put(name, model);
    }
    for name in CLAUDE_UNPINNED_ENV {
        put(name, "");
    }
    put("NO_PROXY", "127.0.0.1,localhost,::1");
    put("no_proxy", "127.0.0.1,localhost,::1");
    for (name, value) in CLAUDE_LAUNCH_PARITY_ENV {
        put(name, value);
    }
    put("DISABLE_TELEMETRY", "1");
    put("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
    if let Some(window) = context.filter(|w| *w > 0) {
        put("CLAUDE_CODE_MAX_CONTEXT_TOKENS", &window.to_string());
    }
    Some(env)
}

/// The timeouts a local-model Claude Code gets, 30 minutes each (the most Claude Code
/// accepts for the idle one). Claude Code drops a response after 5 minutes with no
/// streamed byte, and Ollama streams nothing while it re-reads a prompt: measured
/// 2026-11-25, two forks of one qwen3-coder:30b tab on the 890M kept evicting each
/// other's prompt cache, each re-read 12k–23k tokens at 55–110 t/s, and every request
/// died at 5 min 20 s–5 min 50 s and started over. The retry re-reads the same prompt,
/// so the default turns a slow answer into none.
pub(crate) const LOCAL_CLAUDE_TIMEOUT_ENV: &[(&str, &str)] =
    &[("CLAUDE_STREAM_IDLE_TIMEOUT_MS", "1800000"), ("API_TIMEOUT_MS", "1800000")];

/// The `headerTimeout` (ms) a local-model OpenCode provider gets: 30 minutes, as
/// [`LOCAL_CLAUDE_TIMEOUT_ENV`]. OpenCode 2.4.4 aborts a request whose response
/// headers take over 5 minutes, and Ollama's `/v1/chat/completions` sends its
/// headers only with the first token, after reading the whole prompt: a 28k-token
/// turn of `qwen3-coder-next` died with "Timed out waiting for response headers"
/// (2026-12-06). OpenCode's own 15-minute idle limit between chunks stays.
pub(crate) const OPENCODE_LOCAL_HEADER_TIMEOUT_MS: u64 = 1_800_000;

/// Whether `cmd args` starts a local-model Claude Code: `ollama launch claude`, its
/// only launch form ([`LOCAL_DRIVERS`]). Pure.
pub(crate) fn is_local_claude_line(cmd: &str, args: &[String]) -> bool {
    let bin = std::path::Path::new(cmd).file_stem().and_then(|s| s.to_str()).unwrap_or(cmd);
    bin == "ollama" && args.first().is_some_and(|a| a == "launch") && args.get(1).is_some_and(|a| a == "claude")
}

/// Adds [`LOCAL_CLAUDE_TIMEOUT_ENV`] to a local Claude Code's spawn `env`, leaving a
/// value already there or in `inherited` (the environment the app runs in) alone.
pub(crate) fn add_local_claude_timeouts(
    env: &mut std::collections::HashMap<String, String>,
    inherited: impl Fn(&str) -> bool,
) {
    for (name, value) in LOCAL_CLAUDE_TIMEOUT_ENV {
        if !inherited(name) {
            env.entry((*name).to_string()).or_insert_with(|| (*value).to_string());
        }
    }
}

/// The CLI a local driver runs (`claude` for `"claude"`), for naming the agent
/// of a persisted local-model tab whose own `cmd` may be `ollama`.
pub(crate) fn local_driver_bin(driver: &str) -> Option<&'static str> {
    LOCAL_DRIVERS.iter().find(|d| d.id == driver).map(|d| d.bin)
}

/// The launch line of local `driver` for `model` as [`prepare_local_launch`]
/// builds it, without its probes (installed `ollama launch`, the model's tool
/// and thinking capabilities): `ollama launch <sub> --model <m>` for a driver
/// that has one, else the direct fallback with no reasoning override. `None`
/// for an unknown driver, one with neither form, or a model
/// [`local_launch_line_ok`] would refuse. The chat assistant builds its line
/// from this instead of copying the driver table (`services::assistant`).
pub(crate) fn pinned_local_line(driver: &str, model: &str) -> Option<LocalLaunchSpec> {
    let driver = LOCAL_DRIVERS.iter().find(|d| d.id == driver)?;
    if !model_name_ok(model) {
        return None;
    }
    if let Some(sub) = driver.launch_sub {
        return Some(LocalLaunchSpec {
            cmd: "ollama".to_string(),
            args: ["launch", sub, "--model", model].map(str::to_string).to_vec(),
        });
    }
    fallback_spec(driver, model, &[])
}

/// Whether `model` is a name Tabtivity passes to an agent CLI as a discrete
/// argument: [`validate_model_name`]'s character set, no surrounding space
/// and no leading `-` (which a CLI would read as a flag).
pub(crate) fn model_name_ok(model: &str) -> bool {
    validate_model_name(model).is_ok() && model == model.trim() && !model.starts_with('-')
}

/// The extra args this driver needs for `model`, and whether they force the
/// direct invocation. Pure so the rule is testable without an Ollama:
/// `thinking` is the already-narrowed [`model_supports_thinking`] answer, so
/// "could not tell" arrives as `None` and changes nothing — an agent that
/// errors is recoverable, one silently stripped of reasoning is not.
pub(crate) fn non_thinking_override(driver: &LocalDriver, thinking: Option<bool>) -> &[&'static str] {
    match (driver.non_thinking_args, thinking) {
        (Some(args), Some(false)) => args,
        _ => &[],
    }
}

// ── OpenCode: the loaded Ollama models, handed over at launch ─────────────────
//
// OpenCode's `ollama` provider lists whatever models its config names — a list
// that goes stale the moment another model is loaded (`ollama launch opencode`
// appends to it and never prunes). Tabtivity never edits OpenCode's config, so an
// OpenCode spawn gets `OPENCODE_CONFIG_CONTENT` instead: an inline config
// OpenCode deep-merges over the user's own, naming the models resident in
// Ollama right now and whitelisting only those.

/// The model an OpenCode spawn asks for, or `None` when `cmd`/`args` do not
/// start OpenCode at all. The inner `Option` is the requested **Ollama** model
/// — `opencode --model ollama/<m>` (the direct fallback) or `ollama launch
/// opencode --model <m>` — which is whitelisted even when not loaded yet, since
/// Ollama loads it on the first request and hiding it would kill the tab.
pub(crate) fn opencode_spawn_model(cmd: &str, args: &[String]) -> Option<Option<String>> {
    let bin = std::path::Path::new(cmd)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(cmd);
    let via_launch = match bin {
        "opencode" => false,
        "ollama" if args.first().map(String::as_str) == Some("launch")
            && args.get(1).map(String::as_str) == Some("opencode") =>
        {
            true
        }
        _ => return None,
    };
    let model = args.iter().enumerate().find_map(|(i, a)| {
        a.strip_prefix("--model=")
            .map(str::to_string)
            .or_else(|| (a == "--model" || a == "-m").then(|| args.get(i + 1).cloned()).flatten())
    });
    Some(model.and_then(|m| {
        if via_launch {
            Some(m)
        } else {
            m.strip_prefix("ollama/").map(str::to_string)
        }
    }))
}

/// A model resident in Ollama, from `/api/ps`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LoadedModel {
    pub name: String,
    /// The context window it is loaded with (`context_length`): the server's
    /// choice (`OLLAMA_CONTEXT_LENGTH`, the context setting), not the model's
    /// trained limit. `None` when this Ollama does not report it.
    pub context: Option<u64>,
}

/// The resident models in an `/api/ps` body, or `None` when the body is not one.
pub(crate) fn loaded_models(ps_body: &str) -> Option<Vec<LoadedModel>> {
    let v = serde_json::from_str::<serde_json::Value>(ps_body).ok()?;
    Some(
        v["models"]
            .as_array()?
            .iter()
            .filter_map(|m| {
                let name = m["name"].as_str().or_else(|| m["model"].as_str())?;
                Some(LoadedModel {
                    name: name.to_string(),
                    context: m["context_length"].as_u64().filter(|n| *n > 0),
                })
            })
            .collect(),
    )
}

/// The inline OpenCode config: the `ollama` provider pointed at `addr`, carrying
/// `loaded` (plus `requested`) as its models and whitelisting exactly those, so
/// models the user's config names but Ollama has not loaded drop out of the
/// picker. An empty list is kept deliberately: nothing loaded means no Ollama
/// models to offer. Pure + tested.
///
/// A loaded model also carries `limit.context`: the window Ollama runs it
/// with. OpenCode 2 discovers Ollama's
/// models itself and takes each one's *trained* window from `/api/show`
/// (262 144 for `qwen3-coder`), so its context % and its compaction measured
/// against a window the server never gave — Ollama runs it at 32 768, or what
/// the context setting says, and silently cuts the rest. A config `limit` wins
/// over that discovery (checked on 2.3.2). A requested model not loaded
/// yet carries `requested_window`, the window its first load will get
/// ([`expected_context_length`]); without one it is left to OpenCode's own
/// figure. `vision` answers for each model whether it reads pictures
/// ([`opencode_modalities`]). Its header wait is
/// [`OPENCODE_LOCAL_HEADER_TIMEOUT_MS`].
///
/// `compaction` ([`opencode_compaction`]) is one setting for the whole tab, so
/// it follows the requested model's window, or the smallest one on offer when
/// the tab names none.
pub(crate) fn opencode_ollama_config(
    addr: &str,
    loaded: &[LoadedModel],
    requested: Option<&str>,
    requested_window: Option<u64>,
    vision: impl Fn(&str) -> Option<bool>,
) -> String {
    let mut names: Vec<&str> = loaded.iter().map(|m| m.name.as_str()).collect();
    let mut unloaded = None;
    if let Some(r) = requested.filter(|r| !r.is_empty() && !names.contains(r)) {
        names.push(r);
        unloaded = Some(r);
    }
    let window = |name: &str| {
        loaded
            .iter()
            .find(|m| m.name == name)
            .and_then(|m| m.context)
            .or_else(|| requested_window.filter(|_| unloaded == Some(name)))
    };
    let models: serde_json::Map<String, serde_json::Value> = names
        .iter()
        .map(|n| {
            let mut entry = serde_json::json!({ "name": n });
            if let Some(ctx) = window(n) {
                entry["limit"] = serde_json::json!({ "context": ctx });
            }
            if let Some(modalities) = opencode_modalities(vision(n)) {
                entry["modalities"] = modalities;
            }
            (n.to_string(), entry)
        })
        .collect();
    let tab_window = match requested.filter(|r| !r.is_empty()) {
        Some(r) => window(r),
        None => loaded.iter().filter_map(|m| m.context).min(),
    };
    let mut config = serde_json::json!({
        "provider": {
            "ollama": {
                "npm": "@ai-sdk/openai-compatible",
                "name": "Ollama (local)",
                "options": {
                    "baseURL": format!("http://{addr}/v1"),
                    "headerTimeout": OPENCODE_LOCAL_HEADER_TIMEOUT_MS,
                },
                "models": models,
                "whitelist": names,
            }
        }
    });
    if let Some(compaction) = tab_window.and_then(opencode_compaction) {
        config["compaction"] = compaction;
    }
    config.to_string()
}

/// `OPENCODE_CONFIG_CONTENT` for an OpenCode spawn asking for `requested`, or
/// `None` when Ollama cannot be asked — an unreachable server leaves the user's
/// own config alone rather than emptying its model list on a guess.
pub(crate) fn opencode_loaded_models_config(requested: Option<&str>) -> Option<String> {
    let loaded = loaded_models(&ollama_status_read("/api/ps").ok()?)?;
    let addr = ollama_addr().ok()?;
    let requested_window = requested
        .filter(|r| !r.is_empty() && !loaded.iter().any(|m| m.name == *r))
        .and_then(expected_context_length);
    Some(opencode_ollama_config(&addr, &loaded, requested, requested_window, |m| model_has_capability(m, "vision")))
}

/// The inline OpenCode config an assistant chat merges its own settings into:
/// [`opencode_loaded_models_config`], or — when Ollama cannot be asked — the
/// same `ollama` provider block with no loaded models and `requested` alone,
/// since the assistant home holds no config of the user's to fall back on.
pub(crate) fn opencode_assistant_provider(requested: &str) -> String {
    opencode_loaded_models_config(Some(requested)).unwrap_or_else(|| {
        let addr = ollama_addr().unwrap_or_else(|_| DEFAULT_OLLAMA_ADDR.to_string());
        opencode_ollama_config(&addr, &[], Some(requested), None, |_| None)
    })
}

/// The command + args to spawn for a local-model agent tab.
#[derive(serde::Serialize)]
pub struct LocalLaunchSpec {
    pub cmd: String,
    pub args: Vec<String>,
}

/// The catalog `-c` args for a direct Codex launch, or nothing if we couldn't
/// write one. See [`write_local_catalog`].
pub(crate) fn local_catalog_args(model: &str, thinking: Option<bool>) -> Vec<String> {
    match write_local_catalog(model, thinking) {
        Ok(path) => catalog_arg_pair(&path),
        Err(_) => Vec::new(),
    }
}

/// `-c model_catalog_json=<toml string>` for `path`. A JSON string literal is
/// a valid TOML basic string, and serde does the escaping — the path is
/// Tabtivity's own but it descends from `$HOME`, which we do not get to assume is
/// free of quotes or backslashes.
pub(crate) fn catalog_arg_pair(path: &std::path::Path) -> Vec<String> {
    vec![
        "-c".to_string(),
        format!(
            "model_catalog_json={}",
            serde_json::Value::from(path.to_string_lossy().as_ref())
        ),
    ]
}

/// Where [`write_local_catalog`] keeps `model`'s catalog.
pub(crate) fn local_catalog_path(model: &str) -> std::path::PathBuf {
    crate::storage::home_share_dir()
        .join("codex_local")
        .join(sanitize_alias(model))
        .join("model.json")
}

/// Write the model-metadata catalog Codex asks for, into **Tabtivity's own** state
/// dir — never `~/.codex`, which is another application's to manage.
///
/// Without it Codex prints `Model metadata for '<model>' not found. Defaulting
/// to fallback metadata` and then reasons about the context window from a
/// built-in guess: it does not know that `qwen3-coder` holds 262 144 tokens, so
/// it compacts against the wrong number — either throwing away context that
/// still fit, or overrunning the model's window and getting a truncation Ollama
/// never reports back as one. `ollama launch` generates exactly this file
/// (`~/.codex/model.json`); the direct invocation that a non-thinking model
/// forces us onto is what left the agent without it.
///
/// The field set is Ollama's own for that generated file — the shape its
/// authors established Codex accepts — with the two model-dependent facts read
/// off Ollama rather than assumed: the context window (the one Ollama runs the
/// model with, [`served_context_length`]), and whether any reasoning level may
/// be offered at all.
pub(crate) fn write_local_catalog(model: &str, thinking: Option<bool>) -> Result<std::path::PathBuf, String> {
    validate_model_name(model)?;
    let path = local_catalog_path(model);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("catalog dir: {e}"))?;
    }

    let body = local_catalog_json(
        model,
        thinking,
        served_context_length(model),
        model_has_capability(model, "vision") == Some(true),
    );
    std::fs::write(&path, body).map_err(|e| format!("catalog write: {e}"))?;
    Ok(path)
}

/// The window Ollama runs `model` with: as loaded now, else as its next load
/// will give it, else its trained window. The trained one alone made Codex
/// compact against 262 144 tokens for a `qwen3-coder` Ollama ran at 32 768 and
/// silently cut; it stays only as the last resort it was before.
fn served_context_length(model: &str) -> Option<u64> {
    ollama_status_read("/api/ps")
        .ok()
        .and_then(|body| loaded_models(&body))
        .and_then(|loaded| loaded.into_iter().find(|m| m.name == model)?.context)
        .or_else(|| expected_context_length(model))
        .or_else(|| model_context_length(model))
}

/// The catalog document itself — pure, so the shape Codex is handed is a unit
/// test rather than a thing only observable by launching an agent.
pub(crate) fn local_catalog_json(
    model: &str,
    thinking: Option<bool>,
    context_window: Option<u64>,
    vision: bool,
) -> String {
    // A model positively known to lack `thinking` gets an empty level list, so
    // Codex has the fact rather than only the `-c model_reasoning_effort` order
    // to obey. "Could not tell" leaves the standard levels, matching the rest
    // of the capability rules: absence of an answer never removes a capability.
    //
    // `description` is required (`ReasoningEffortPreset`): Codex reads the
    // catalog as part of its config, so a level without one makes it exit on
    // "missing field `description`" before the TUI opens.
    let levels: Vec<serde_json::Value> = if thinking == Some(false) {
        Vec::new()
    } else {
        [
            ("low", "Fast responses with lighter reasoning"),
            ("medium", "Balances speed and reasoning depth"),
            ("high", "Greater reasoning depth for complex problems"),
        ]
        .iter()
        .map(|(effort, description)| serde_json::json!({ "effort": effort, "description": description }))
        .collect()
    };
    let mut modalities = vec!["text"];
    if vision {
        modalities.push("image");
    }

    let mut entry = serde_json::json!({
        "slug": model,
        "display_name": model,
        "base_instructions": "",
        "default_verbosity": "low",
        "support_verbosity": true,
        "experimental_supported_tools": [],
        "input_modalities": modalities,
        "priority": 0,
        "shell_type": "default",
        "supported_in_api": true,
        "supported_reasoning_levels": levels,
        "supports_parallel_tool_calls": false,
        "supports_reasoning_summaries": false,
        "truncation_policy": { "mode": "bytes", "limit": 10000 },
        "visibility": "list",
    });
    // Omitted rather than guessed when Ollama won't say: a wrong context window
    // is worse than the fallback, because it is wrong with confidence.
    if let Some(ctx) = context_window {
        entry["context_window"] = serde_json::json!(ctx);
    }
    serde_json::json!({ "models": [entry] }).to_string()
}
