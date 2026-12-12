//! Agent tabs on a saved runtime other than Ollama (`docs/local_runtimes_plan.md`,
//! decisions 5–8, step C1): what `list_local_drivers`, `prepare_local_launch`
//! and `prepare_local_agent` answer for a runtime id, and what
//! `launch_prep::prepare` does at spawn with `PtyOptions.local_runtime`.
//!
//! * Only the **id** comes from the renderer or the phone. The address is read
//!   from `settings.json` at spawn ([`super::runtime_for`]) and reaches the CLI
//!   through config Tabtivity writes — OpenCode's inline provider
//!   (`OPENCODE_CONFIG_CONTENT`), vibe's `vibe_local/<id>.<alias>` home — never
//!   through the argv (decision 8).
//! * A runtime tab is never a verified local launch: its vibe config is not one
//!   `agent_privacy::local_vibe_launch` vouches for, so it gets no local-model
//!   lane token and no runtime address becomes a `LocalModel` identity's
//!   endpoint (decision 5); a Local models only project refuses it outright
//!   (decision 6, `agent_privacy::gate`).
//! * Every model name passes `local_drivers::model_name_ok` before it reaches
//!   argv, a path, TOML or JSON; one that fails is refused, never quoted around.

use std::path::{Path, PathBuf};

use super::{runtime_for, Answer, Capabilities, EndpointState, Endpoints, LocalRuntime, RuntimeRecord, MODEL_NOT_LISTED, SERVER_REFUSED};
use crate::services::local_drivers::{self as drivers, LocalDriver, LocalLaunchSpec, RuntimeApi, RuntimeWiring, LOCAL_DRIVERS};
use crate::terminal::PtyOptions;

// ── Error codes (prefixes; an English detail follows after `": "`) ─────────

/// The agent is not offered on runtimes other than Ollama in v1 (Pi, Cline,
/// Droid, OpenClaw).
pub const DRIVER_NOT_OFFERED: &str = "local_runtime_driver_not_offered";
/// The agent's runtime wiring is not built yet (Claude Code and Codex until
/// step C2).
pub const DRIVER_NOT_WIRED: &str = "local_runtime_driver_not_wired";
/// The runtime does not serve the API the agent needs (or its probe could not
/// tell).
pub const API_MISSING: &str = "local_runtime_api_missing";
/// The spawn is not a launch Tabtivity builds for a runtime tab.
pub const LAUNCH_REFUSED: &str = "local_runtime_launch_refused";
/// The tab would run somewhere the runtime's loopback address means nothing:
/// another machine or the project's container.
pub const NOT_HERE: &str = "local_runtime_not_here";
/// The model name could not ride an argv, a path or a config file.
pub const INVALID_MODEL: &str = "local_runtime_invalid_model";
/// The model drives an agent through tool calls the model does not support.
pub const MODEL_LACKS_TOOLS: &str = "local_runtime_model_lacks_tools";

/// Where a secret for a runtime tab goes in its environment: under `carrier`
/// on Linux and macOS (`agent_exec` maps it to the CLI's variable just before
/// the agent runs; `tmux_local::SECRET_ENV` keeps it off every tmux argv),
/// under the variable itself on Windows, which has neither step.
fn secret_var(carrier: &'static str) -> &'static str {
    if cfg!(unix) {
        carrier
    } else {
        carrier.strip_prefix(crate::services::agent_exec::CARRIER_PREFIX).unwrap_or(carrier)
    }
}

/// The code an error string starts with (`<code>` or `<code>: <detail>`).
pub fn code_of(error: &str) -> &str {
    error.split(": ").next().unwrap_or(error)
}

// ── vibe homes ───────────────────────────────────────────────────────────────

/// The leaf of a runtime's `vibe` home for `model` (and of its Codex catalog):
/// `<runtime id>.<model>` from the raw model name, with each `/` written `~`
/// and each `:` written `+`, so the home is one folder that never nests inside
/// another model's. Neither `~` nor `+` is a character a model name may hold
/// (`ollama_client::validate_model_name`), and both are plain in a folder name
/// on Linux, macOS and Windows and in the fence's mounts, so the mapping is
/// one-to-one: `a:b`, `a-b` and `a/b` get three leaves (the alias, which writes
/// `:` as `-`, would give the first two one). Apart from every Ollama home
/// (`vibe_local/<alias>[.<key>]`), so two runtimes serving one model name never
/// share a config, history or read-mail marker (decision 7).
pub fn vibe_home_leaf(runtime_id: &str, model: &str) -> String {
    let leaf: String = model
        .chars()
        .map(|c| match c {
            '/' => '~',
            ':' => '+',
            c => c,
        })
        .collect();
    format!("{runtime_id}.{leaf}")
}

/// The `vibe` home of `model` on the runtime `runtime_id`, under `share`
/// (`storage::home_share_dir()`).
pub fn vibe_runtime_home(share: &Path, runtime_id: &str, model: &str) -> PathBuf {
    share.join("vibe_local").join(vibe_home_leaf(runtime_id, model))
}

/// Create `vibe_runtime_home(share, record.id, model)` and write its one config
/// ([`drivers::vibe_runtime_config`]) and Vibe's session hook. A link planted
/// where the config goes is replaced, never written through. `base_url` is
/// where the tab is pointed ([`agent_wiring`]: the record's address, or the
/// relay's for a runtime on a connected machine, whose token variable the
/// config then names). `keyed`: the runtime demands this run's key (gap 163),
/// read from the same variable. Returns the home and the model's alias.
pub fn write_vibe_home(share: &Path, record: &RuntimeRecord, base_url: &str, model: &str, tools: bool, keyed: bool) -> Result<(PathBuf, String), String> {
    let alias = crate::services::ollama_client::sanitize_alias(model);
    let key_env = (record.host.is_some() || keyed).then_some(crate::services::api_proxy::RUNTIME_TOKEN_ENV);
    let config = drivers::vibe_runtime_config(model, &alias, &record.id, base_url, tools, key_env)
        .ok_or_else(|| format!("{INVALID_MODEL}: `{}` cannot be written into a Mistral (vibe) config", shown(model)))?;
    let home = vibe_runtime_home(share, &record.id, model);
    let fail = |e: std::io::Error| format!("could not prepare the Mistral (vibe) home for this runtime: {e}");
    if let Some(parent) = home.parent() {
        std::fs::create_dir_all(parent).map_err(fail)?;
    }
    crate::services::agent_home::create_private_dir(&home).map_err(fail)?;
    let path = home.join("config.toml");
    if std::fs::symlink_metadata(&path).is_ok_and(|m| !m.file_type().is_file()) {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::write(&path, config).map_err(fail)?;
    crate::services::agent_session::register_vibe_hook_in(&home).map_err(|e| format!("register vibe session hook: {e}"))?;
    Ok((home, alias))
}

/// A model name cut for a message.
fn shown(model: &str) -> String {
    model.chars().filter(|c| !c.is_control()).take(80).collect()
}

// ── Driver rows ─────────────────────────────────────────────────────────────

/// The API a runtime wiring needs, or the reason code it has no launch on a
/// runtime at all.
pub(crate) fn wiring_needs(wiring: RuntimeWiring) -> Result<RuntimeApi, &'static str> {
    match wiring {
        RuntimeWiring::NotOffered => Err(drivers::WHY_NOT_OFFERED_ON_RUNTIME),
        RuntimeWiring::NotWired => Err(drivers::WHY_NOT_WIRED_YET),
        RuntimeWiring::Direct { needs, .. } => Ok(needs),
    }
}

/// `(available, needs_tools_unsupported, reason)` of one driver row on a
/// runtime. Pure. In order: no runtime wiring (`needs` is the reason), the
/// CLI not installed, the runtime's endpoint answer missing (`endpoints` is
/// its reason code), the API not served (absent or unknown both withhold it:
/// a driver is offered only where the probe found what it needs), and last a
/// model positively known to lack tools, as the Ollama rows have it.
pub(crate) fn row_verdict(
    needs: Result<RuntimeApi, &'static str>,
    installed: bool,
    endpoints: Result<&Endpoints, &str>,
    needs_tools: bool,
    model_lacks_tools: bool,
) -> (bool, bool, Option<String>) {
    let no = |why: &str| (false, false, Some(why.to_string()));
    let api = match needs {
        Ok(api) => api,
        Err(why) => return no(why),
    };
    if !installed {
        return no(drivers::WHY_NOT_INSTALLED);
    }
    let endpoints = match endpoints {
        Ok(endpoints) => endpoints,
        Err(why) => return no(why),
    };
    if api.state(endpoints) != EndpointState::Present {
        return no(api.missing());
    }
    if needs_tools && model_lacks_tools {
        return (false, true, Some(drivers::WHY_MODEL_LACKS_TOOLS.to_string()));
    }
    (true, false, None)
}

/// The runtime's endpoint answer as [`row_verdict`] takes it: the endpoints,
/// or a reason code (`Unsupported`'s, or the error's code).
pub fn endpoints_of(runtime: &dyn LocalRuntime) -> Result<Endpoints, String> {
    match runtime.endpoints() {
        Ok(Answer::Known(endpoints)) => Ok(endpoints),
        Ok(Answer::Unsupported(why)) => Err(why),
        Err(e) => Err(code_of(&e).to_string()),
    }
}

/// What the runtime says `model` can do, or nothing (could not ask, or it
/// cannot say). Never a guess.
fn capabilities_of(runtime: &dyn LocalRuntime, model: &str) -> Option<Capabilities> {
    match runtime.capabilities(model) {
        Ok(Answer::Known(caps)) => Some(caps),
        _ => None,
    }
}

/// Refuse `model` unless the runtime lists it (a runtime that cannot list is
/// not second-guessed).
fn check_listed(runtime: &dyn LocalRuntime, model: &str) -> Result<(), String> {
    match runtime.list_models()? {
        Answer::Known(models) if !models.iter().any(|m| m.id == model) => {
            Err(format!("{MODEL_NOT_LISTED}: the runtime does not list `{}`", shown(model)))
        }
        _ => Ok(()),
    }
}

/// Refuse unless the runtime serves `needs` for `who`.
fn check_api(runtime: &dyn LocalRuntime, needs: RuntimeApi, who: &str) -> Result<(), String> {
    let endpoints = endpoints_of(runtime).map_err(|why| format!("{API_MISSING}: the runtime could not say which APIs it serves ({why})"))?;
    if needs.state(&endpoints) != EndpointState::Present {
        return Err(format!("{API_MISSING}: {who} needs an API this runtime does not serve ({})", needs.missing()));
    }
    Ok(())
}

/// The refusal for a driver [`drivers::runtime_launch_spec`] has no line for.
fn spec_refusal(driver: &LocalDriver, why: &str, model: &str) -> String {
    match why {
        drivers::WHY_NOT_OFFERED_ON_RUNTIME => {
            format!("{DRIVER_NOT_OFFERED}: {} runs on Ollama only for now; on another runtime it would need its own provider file", driver.label)
        }
        drivers::WHY_NOT_WIRED_YET => format!("{DRIVER_NOT_WIRED}: {} cannot run on another runtime yet", driver.label),
        "invalid_model" => format!("{INVALID_MODEL}: `{}` is not a model name an agent can be started with", shown(model)),
        _ => super::UNKNOWN_RUNTIME.to_string(),
    }
}

/// `prepare_local_launch` for a runtime: the driver's direct line on the saved
/// runtime `runtime_id`, after checking the runtime lists `model`, serves the
/// API the driver needs, and (for a tool-calling agent) that the model is not
/// positively known to lack tools. Blocking (asks the runtime).
pub fn launch_line(agent: &str, model: &str, runtime_id: &str) -> Result<LocalLaunchSpec, String> {
    if crate::services::server::is_server() {
        return Err(SERVER_REFUSED.to_string());
    }
    let record = runtime_for(runtime_id)?;
    let driver = LOCAL_DRIVERS.iter().find(|d| d.id == agent).ok_or_else(|| format!("unknown local driver: {agent}"))?;
    let spec = drivers::runtime_launch_spec(driver, &record.id, model).map_err(|why| spec_refusal(driver, why, model))?;
    let needs = wiring_needs(driver.runtime).map_err(|why| spec_refusal(driver, why, model))?;
    let runtime = record.runtime();
    check_listed(&*runtime, model)?;
    check_api(&*runtime, needs, driver.label)?;
    if driver.needs_tools && capabilities_of(&*runtime, model).and_then(|c| c.tools) == Some(false) {
        return Err(format!(
            "{MODEL_LACKS_TOOLS}: {} drives a model through tool calls, and `{}` does not support them",
            driver.label,
            shown(model)
        ));
    }
    Ok(spec)
}

/// The refusal for Mistral (vibe) on a model the runtime says has no tools: Vibe
/// sends its own tools whatever its config says (3.1.5 to 3.2.3: `enabled_tools`
/// only denies their calls), so the first request would fail. A runtime that
/// cannot say (`None`: a generic server) is not second-guessed.
fn refuse_vibe_without_tools(tools: Option<bool>, model: &str) -> Result<(), String> {
    if tools == Some(false) {
        return Err(format!("{MODEL_LACKS_TOOLS}: Mistral (vibe) drives a model through tool calls, and `{}` does not support them", shown(model)));
    }
    Ok(())
}

/// `prepare_local_agent` for a runtime: write `model`'s `vibe` home on the
/// saved runtime `runtime_id` under `share`, after checking the runtime lists
/// the model, serves chat completions and does not say the model has no tools
/// ([`refuse_vibe_without_tools`]; a generic server cannot say; Phase 0 ran
/// vibe with them on). Blocking (asks the runtime). Returns the home and the
/// alias. The spawn writes the same config again from the settings of that
/// moment ([`prepare_spawn`]).
pub fn prepare_vibe(model: &str, runtime_id: &str, share: &Path) -> Result<(PathBuf, String), String> {
    if crate::services::server::is_server() {
        return Err(SERVER_REFUSED.to_string());
    }
    let record = runtime_for(runtime_id)?;
    if !drivers::model_name_ok(model) {
        return Err(format!("{INVALID_MODEL}: `{}` is not a model name an agent can be started with", shown(model)));
    }
    let runtime = record.runtime();
    check_listed(&*runtime, model)?;
    check_api(&*runtime, drivers::VIBE_RUNTIME_NEEDS, "Mistral (vibe)")?;
    refuse_vibe_without_tools(capabilities_of(&*runtime, model).and_then(|c| c.tools), model)?;
    let (base, _) = agent_wiring(&record, &LiveRelay)?;
    write_vibe_home(share, &record, &base, model, true, started_key(&record).is_some())
}

// ── A runtime on a connected machine: the relay ─────────────────────────────

/// How a tab on a runtime on a connected machine reaches it: only through the
/// API proxy's runtime route (`api_proxy`, plan decision 10). The tab is
/// pointed at the relay's address and gets a relay token under its carrier
/// (`agent_exec`), never the key, the forward's socket or the record's
/// placeholder address.
pub trait Relay {
    /// The relay's address for runtime `id`
    /// (`http://127.0.0.1:<proxy port>/runtime/<id>`), or why no tab can be
    /// started on it now: no forward open ([`super::TUNNEL_DOWN`]), no relay
    /// in this process ([`crate::services::api_proxy::RELAY_DOWN`]). Asked
    /// before anything is written.
    fn base(&self, id: &str) -> Result<String, String>;
    /// A relay token for the tab `tab` (scope `scope`, local tmux session
    /// `tmux_session`) on runtime `id`, revoked with the tab or its session.
    fn token(&self, id: &str, scope: &str, tab: &str, tmux_session: Option<&str>) -> Result<String, String>;
}

/// The app's relay: the forward registry and this process's API proxy.
pub struct LiveRelay;

impl Relay for LiveRelay {
    fn base(&self, id: &str) -> Result<String, String> {
        // The token rides a carrier `agent_exec` maps; Windows has neither
        // that step nor a forward.
        if !cfg!(unix) {
            return Err(format!("{}: this system cannot reach a model server on another machine", super::TUNNEL_DOWN));
        }
        if crate::services::port_forward::row_for_runtime(id).is_none() {
            return Err(format!(
                "{}: the tunnel to this model server is not open; connect it in the Models view, then open the tab again",
                super::TUNNEL_DOWN
            ));
        }
        crate::services::api_proxy::runtime_base_url(id).ok_or_else(relay_down)
    }

    fn token(&self, id: &str, scope: &str, tab: &str, tmux_session: Option<&str>) -> Result<String, String> {
        let tmux = crate::services::api_proxy::tmux_binding(tmux_session);
        crate::services::api_proxy::issue_runtime(id, scope, tab, tmux.as_deref()).map(|(token, _)| token).ok_or_else(relay_down)
    }
}

/// No relay: a tab on a runtime on a connected machine is refused, as with no
/// forward ([`prepare_spawn_with`], whose callers start none).
pub struct NoRelay;

impl Relay for NoRelay {
    fn base(&self, _: &str) -> Result<String, String> {
        Err(format!("{}: the tunnel to this model server is not open", super::TUNNEL_DOWN))
    }

    fn token(&self, _: &str, _: &str, _: &str, _: Option<&str>) -> Result<String, String> {
        Err(relay_down())
    }
}

fn relay_down() -> String {
    format!(
        concat!("{}: ", crate::app_name!(), "'s relay to model servers on other machines is not running; restart ", crate::app_name!()),
        crate::services::api_proxy::RELAY_DOWN
    )
}

/// Where an agent tab on `record` is pointed, and whether it goes through the
/// relay: the record's own address for a runtime on this computer; the
/// relay's ([`Relay::base`]) for one on a connected machine, whose `base` is
/// a placeholder nothing may write or dial.
pub fn agent_wiring(record: &RuntimeRecord, relay: &dyn Relay) -> Result<(String, bool), String> {
    match record.host {
        Some(_) => Ok((relay.base(&record.id)?, true)),
        None => Ok((record.base.url(), false)),
    }
}

/// The per-start key of `record`'s server when this run started it (gap 163;
/// `process::runtime_key`); never for a runtime on a connected machine, whose
/// tabs get a relay token instead.
fn started_key(record: &RuntimeRecord) -> Option<super::process::RuntimeKey> {
    if record.host.is_some() {
        return None;
    }
    super::process::runtime_key(&record.id)
}

// ── The spawn ───────────────────────────────────────────────────────────────

/// Which runtime launch a spawn is, read off its own argv and env.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SpawnPlan {
    /// `vibe` (no args, `--continue` or `--resume <uuid>`) on the model the tab
    /// names in `<APP>_LOCAL_MODEL`.
    Vibe { model: String },
    /// `opencode --model <runtime id>/<model>`, with whatever resume flags the
    /// restore adds after it (never a second model).
    OpenCode { model: String },
    /// `claude --model <model>`, optionally followed by the tab's
    /// `--session-id <uuid>` or `--resume <uuid>` and nothing else.
    Claude { model: String },
    /// `codex -c model_provider="<runtime id>" --model <model>`, exactly.
    Codex { model: String },
}

/// The program `cmd` runs (its file stem).
fn program(cmd: &str) -> &str {
    Path::new(cmd).file_stem().and_then(|s| s.to_str()).unwrap_or(cmd)
}

/// Decide what the runtime tab `opts` (on `runtime_id`) runs, or refuse it.
/// Pure. `remote_project`: the tab's project is a remote one.
///
/// Refused: a chat assistant, the Host session or a login PTY; a tab that
/// would run on another machine or in the project's container (the runtime's
/// address is this machine's loopback); a URL anywhere in the argv; a model
/// name that fails `model_name_ok`; a CLI with no runtime wiring (naming why);
/// any argv that is not the driver's direct form.
pub fn plan_spawn(opts: &PtyOptions, runtime_id: &str, remote_project: bool) -> Result<SpawnPlan, String> {
    let refuse = |why: &str| Err(format!("{LAUNCH_REFUSED}: {why}"));
    if opts.assistant.is_some() || opts.host_session || opts.login.is_some() {
        return refuse("only a local-model agent tab runs on a runtime");
    }
    let other_host = opts.remote_host_id.as_deref().is_some_and(|h| h != crate::services::remote::PRIMARY_HOST);
    if other_host || (remote_project && !opts.local_only) {
        return Err(format!("{NOT_HERE}: the runtime is on this computer, and this tab would run on another"));
    }
    if opts.sandbox {
        return Err(format!("{NOT_HERE}: the runtime is on this computer, and this tab would run inside the project's container"));
    }
    if opts.cmd.contains("://") || opts.args.iter().any(|a| a.contains("://")) {
        return refuse("a runtime tab's command line never carries an address");
    }
    let bad_model = |model: &str| format!("{INVALID_MODEL}: `{}` is not a model name an agent can be started with", shown(model));
    match program(&opts.cmd) {
        "vibe" => {
            if opts.cmd != "vibe" {
                return refuse("Mistral (vibe) on a runtime starts as the plain `vibe`");
            }
            if !crate::services::agent_privacy::vibe_args_ok(&opts.args) {
                return refuse("only a plain Mistral (vibe) launch runs on a runtime");
            }
            let model = opts.env.get(crate::app_env!("LOCAL_MODEL")).map(|m| m.trim()).filter(|m| !m.is_empty());
            let model = match model {
                Some(model) => model,
                None => return refuse("this Mistral (vibe) tab does not name a model"),
            };
            if !drivers::model_name_ok(model) {
                return Err(bad_model(model));
            }
            let alias = crate::services::ollama_client::sanitize_alias(model);
            if opts.env.get("VIBE_ACTIVE_MODEL").map(|a| a.trim()).is_some_and(|a| !a.is_empty() && a != alias) {
                return refuse("this Mistral (vibe) tab's model and its alias disagree");
            }
            Ok(SpawnPlan::Vibe { model: model.to_string() })
        }
        stem => {
            let Some(driver) = LOCAL_DRIVERS.iter().find(|d| d.bin == stem) else {
                return refuse(&format!(concat!("`{}` is not an agent ", crate::app_name!(), " starts on a runtime"), shown(stem)));
            };
            let template = match driver.runtime {
                RuntimeWiring::NotOffered => return Err(spec_refusal(driver, drivers::WHY_NOT_OFFERED_ON_RUNTIME, "")),
                RuntimeWiring::NotWired => return Err(spec_refusal(driver, drivers::WHY_NOT_WIRED_YET, "")),
                RuntimeWiring::Direct { args, .. } => args,
            };
            if driver.id != "opencode" {
                return plan_direct(opts, runtime_id, driver, template);
            }
            // OpenCode: the plain program (as for Claude Code and Codex: the
            // session resolver and the spawn's OpenCode steps know the name
            // only), `--model <id>/<m>` first, then exactly what a restore adds
            // ([`opencode_restore_tail_ok`]) — never a second model, a server
            // address or a folder.
            if opts.cmd != driver.bin {
                return refuse(&format!("{} on a runtime starts as the plain `{}`", driver.label, driver.bin));
            }
            let prefix = format!("{runtime_id}/");
            let model = match (opts.args.first().map(String::as_str), opts.args.get(1)) {
                (Some("--model"), Some(named)) => named.strip_prefix(&prefix),
                _ => None,
            };
            let Some(model) = model else {
                return refuse(&format!("{} on a runtime starts as `--model {runtime_id}/<model>`", driver.label));
            };
            if !drivers::model_name_ok(model) {
                return Err(bad_model(model));
            }
            let head = &opts.args[..2];
            if !drivers::runtime_launch_line_ok(runtime_id, driver.id, model, &opts.cmd, head) {
                return refuse(&format!(concat!("this is not the {} line ", crate::app_name!(), " builds for a runtime"), driver.label));
            }
            if !opencode_restore_tail_ok(&opts.args[2..]) {
                return refuse(&format!("{} on a runtime takes nothing after its model but its session", driver.label));
            }
            Ok(SpawnPlan::OpenCode { model: model.to_string() })
        }
    }
}

/// What may follow a runtime OpenCode tab's `--model <id>/<m>`, exactly: nothing
/// (a new tab), `--continue` (a restore, the frontend's `RESUMABLE_AGENTS`
/// resume), or `--session <ses_…>` (a session named outright). The spawn's own
/// additions (`opencode_session::resolve`'s `--session`, OpenCode 2's `mini` and
/// `--standalone`) come after this check.
fn opencode_restore_tail_ok(tail: &[String]) -> bool {
    match tail {
        [] => true,
        [flag] => flag == "--continue",
        [flag, id] => flag == "--session" && crate::services::opencode_session::is_session_id(id),
        _ => false,
    }
}

/// [`plan_spawn`] for Claude Code and Codex: the program exactly the driver's
/// (no path: the session resolver and the spawn's Claude and Codex steps
/// recognise the plain name only), its direct line exactly as
/// [`drivers::runtime_launch_line_ok`] accepts it for `runtime_id` — Claude
/// Code's with the tab's `--session-id`/`--resume <uuid>` after it, Codex's with
/// nothing — and the model in it a name [`drivers::model_name_ok`] passes.
fn plan_direct(opts: &PtyOptions, runtime_id: &str, driver: &LocalDriver, template: &[&str]) -> Result<SpawnPlan, String> {
    let refuse = |why: String| Err(format!("{LAUNCH_REFUSED}: {why}"));
    let form = template.join(" ").replace("{runtime}", runtime_id);
    if opts.cmd != driver.bin {
        return refuse(format!("{} on a runtime starts as the plain `{}`", driver.label, driver.bin));
    }
    let Some(at) = template.iter().position(|a| *a == "{model}") else {
        return refuse(format!("{} has no runtime line", driver.label));
    };
    let Some(model) = opts.args.get(at) else {
        return refuse(format!("{} on a runtime starts as `{} {form}`", driver.label, driver.bin));
    };
    if !drivers::model_name_ok(model) {
        return Err(format!("{INVALID_MODEL}: `{}` is not a model name an agent can be started with", shown(model)));
    }
    if !drivers::runtime_launch_line_ok(runtime_id, driver.id, model, driver.bin, &opts.args) {
        return refuse(format!(concat!("this is not the {} line ", crate::app_name!(), " builds for a runtime (`{} {}`)"), driver.label, driver.bin, form));
    }
    let model = model.to_string();
    Ok(match driver.id {
        "claude" => SpawnPlan::Claude { model },
        "codex" => SpawnPlan::Codex { model },
        _ => return refuse(format!("{} has no runtime line", driver.label)),
    })
}

/// What [`prepare_spawn`] built for the rest of the spawn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeSpawn {
    pub runtime_id: String,
    /// OpenCode's inline provider for the runtime, before the lanes' MCP
    /// servers are merged into it (`launch_prep`): set **instead of** the
    /// loaded-Ollama-models config, which is never asked for.
    pub opencode_config: Option<String>,
    /// Codex's provider block and model catalog for the runtime, placed into
    /// the local-model home the spawn gets (`agent_home::place_codex_runtime`,
    /// after the home's preparation and its `agent_global` merge, so it is the
    /// last word), the catalog then named on the argv.
    pub codex: Option<CodexRuntime>,
}

/// What a Codex tab on a runtime needs in its local-model home: a
/// `[model_providers.<provider_id>]` block (`name`, `base_url = <base_url>/v1`,
/// `wire_api = "responses"`) in `.codex/config.toml`, selected by the argv's
/// `-c model_provider="<provider_id>"`, and the model catalog `catalog` (built
/// from what the runtime says about the model) at
/// `.codex/runtime-catalogs/<provider_id>.<model>.json` ([`vibe_home_leaf`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodexRuntime {
    /// The runtime id (`local_runtime::id_ok`).
    pub provider_id: String,
    /// What the user calls the runtime (`RuntimeRecord::display_name`).
    pub name: String,
    /// The saved record's canonical root, without `/v1` — for a runtime on a
    /// connected machine, the relay's address ([`agent_wiring`]).
    pub base_url: String,
    pub model: String,
    /// The catalog JSON (`local_drivers::local_catalog_json`).
    pub catalog: String,
    /// The block's `env_key`: the variable Codex sends as its bearer
    /// (`api_proxy::RUNTIME_TOKEN_ENV`) — a runtime on a connected machine's
    /// relay token, or the key of a runtime this run started (gap 163), which
    /// rides the tab's environment only. `None`: no key.
    pub env_key: Option<String>,
}

/// The variables a runtime Codex keeps from the renderer: none of Codex's own
/// (`CODEX_HOME` would point it at a config without the runtime's block) and
/// none of OpenAI's (`OPENAI_BASE_URL`, `OPENAI_API_KEY`, …).
fn scrub_codex_env(env: &mut std::collections::HashMap<String, String>) {
    env.retain(|k, _| {
        let upper = k.to_ascii_uppercase();
        !upper.starts_with("CODEX_") && !upper.starts_with("OPENAI_")
    });
}

/// The variables a runtime `vibe` keeps from the renderer: none of Vibe's own
/// (`VIBE_PROVIDERS`, `VIBE_MODELS`, … can each re-aim the model). The home
/// and alias are set here, the MCP pair by the lanes later.
fn scrub_vibe_env(env: &mut std::collections::HashMap<String, String>) {
    env.retain(|k, _| !k.to_ascii_uppercase().starts_with("VIBE_"));
}

/// Which loopback address an agent may be wired to on `port`
/// (`loopback_owner::pick`): `None` where the owner cannot be told (off Linux).
pub type OwnerPick<'a> = &'a dyn Fn(&[std::net::IpAddr], u16) -> Option<crate::services::loopback_owner::Pick>;

/// The address an agent tab on `record` is wired to: the listener the owner
/// gate judges is the listener the agent reaches (gap 156's rule, applied to
/// agent traffic, which carries every prompt and file an agent reads).
///
/// * A host **name** (`localhost`, `*.localhost`) is replaced by the loopback
///   literal whose listeners all pass: the CLI's own resolver would otherwise
///   pick the family, and a fenced squatter on the family the server left free
///   (`[::1]:P` beside a server on `127.0.0.1:P`) would get the tab's prompts.
///   Nothing listening: the first candidate (`127.0.0.1`; a down runtime still
///   spawns, and this app starts a `localhost` runtime on `127.0.0.1`).
/// * A listener the gate refuses ([`super::LISTENER_REFUSED`]) on every
///   candidate refuses the spawn, literal or name.
/// * Off Linux (`pick` answers `None`) and for a host on another machine the
///   record is unchanged: address-only trust, as for every request there.
///
/// Pure over `pick`.
pub fn agent_endpoint(mut record: RuntimeRecord, pick: OwnerPick<'_>) -> Result<RuntimeRecord, String> {
    use crate::services::loopback_owner::{targets_of, Pick};
    if !record.base.loopback {
        return Ok(record);
    }
    let candidates = targets_of(&record.base.host);
    let Some(first) = candidates.first().copied() else { return Ok(record) };
    let named = record.base.host.parse::<std::net::IpAddr>().is_err();
    let chosen = match pick(&candidates, record.base.port) {
        None => return Ok(record),
        Some(Pick::Refused(refusal)) => {
            return Err(format!("{}: {}", super::LISTENER_REFUSED, refusal.describe(&record.base.addr())));
        }
        Some(Pick::At(ip)) => ip,
        Some(Pick::Nobody) => first,
    };
    if named {
        record.base.host = chosen.to_string();
    }
    Ok(record)
}

/// The saved runtime `id` as an agent tab is wired to it: [`runtime_for`],
/// then [`agent_endpoint`] judged on this machine's listeners with the
/// runtime's own named uid and the pid this run started it as.
fn saved_endpoint(id: &str) -> Result<RuntimeRecord, String> {
    let record = runtime_for(id)?;
    let policy = crate::services::loopback_owner::Policy::current(record.listener_uid);
    let trusted = super::process::trusted_pids(&record.id);
    let pick = |candidates: &[std::net::IpAddr], port: u16| crate::services::loopback_owner::pick(candidates, port, &policy, &trusted);
    agent_endpoint(record, &pick)
}

/// The spawn step of a runtime tab, run in `launch_prep::prepare` right after
/// the Local models only gate (which refuses every runtime tab in such a
/// project): `Ok(None)` for a tab with no `local_runtime` (Ollama: nothing
/// changes). Otherwise the id is looked up now, the launch decided
/// ([`plan_spawn`]) and the runtime's config written from the saved record:
/// a `vibe` home with `VIBE_HOME`/`VIBE_ACTIVE_MODEL` pointing at it (the
/// renderer's own `VIBE_*` dropped), or OpenCode's inline provider (a
/// renderer's `OPENCODE_CONFIG_CONTENT` dropped). The tab always gets the
/// scope's local-model home (`local_model`). Blocking: reads settings and
/// asks the runtime what the model can do.
pub fn prepare_spawn(opts: &mut PtyOptions) -> Result<Option<RuntimeSpawn>, String> {
    if opts.local_runtime.is_none() {
        return Ok(None);
    }
    let remote_project = opts
        .project_id
        .as_deref()
        .is_some_and(|id| crate::services::remote::remote_target_for(id).is_some());
    let capabilities = |record: &RuntimeRecord, model: &str| capabilities_of(&*record.runtime(), model);
    prepare_spawn_via(
        opts,
        crate::services::server::is_server(),
        &saved_endpoint,
        remote_project,
        &crate::storage::home_share_dir(),
        &capabilities,
        &LiveRelay,
    )
}

/// [`prepare_spawn`] over its lookups, with no relay ([`NoRelay`]): a tab on a
/// runtime on a connected machine is refused. `lookup` is [`saved_endpoint`]
/// (`runtime_for` with the address pinned to the judged listener,
/// [`agent_endpoint`]); `capabilities` asks the runtime about a model.
pub fn prepare_spawn_with(
    opts: &mut PtyOptions,
    server: bool,
    lookup: &dyn Fn(&str) -> Result<RuntimeRecord, String>,
    remote_project: bool,
    share: &Path,
    capabilities: &dyn Fn(&RuntimeRecord, &str) -> Option<Capabilities>,
) -> Result<Option<RuntimeSpawn>, String> {
    prepare_spawn_via(opts, server, lookup, remote_project, share, capabilities, &NoRelay)
}

/// [`prepare_spawn_with`] with `relay` for a runtime on a connected machine
/// ([`LiveRelay`] in [`prepare_spawn`]). Such a tab is pointed at the relay
/// ([`agent_wiring`], asked before anything is written: no forward refuses
/// the spawn with [`super::TUNNEL_DOWN`]) and gets its relay token under a
/// carrier `agent_exec` maps just before the CLI runs — Claude Code's
/// `ANTHROPIC_AUTH_TOKEN` (in place of the placeholder), the others'
/// [`crate::services::api_proxy::RUNTIME_TOKEN_ENV`], which Codex's `env_key`,
/// OpenCode's `{env:…}` and vibe's `api_key_env_var` name. The token is never
/// on the argv or in a written config. A tab on a runtime this run started
/// gets that server's per-start key the same way (gap 163).
pub fn prepare_spawn_via(
    opts: &mut PtyOptions,
    server: bool,
    lookup: &dyn Fn(&str) -> Result<RuntimeRecord, String>,
    remote_project: bool,
    share: &Path,
    capabilities: &dyn Fn(&RuntimeRecord, &str) -> Option<Capabilities>,
    relay: &dyn Relay,
) -> Result<Option<RuntimeSpawn>, String> {
    let Some(id) = opts.local_runtime.clone() else { return Ok(None) };
    if server {
        return Err(SERVER_REFUSED.to_string());
    }
    let record = lookup(&id)?;
    let plan = plan_spawn(opts, &record.id, remote_project)?;
    let (base, relayed) = agent_wiring(&record, relay)?;
    // The key of a runtime this run started (gap 163) rides where a relay
    // token does: the same variable, under the same carrier, never a config
    // file, the inline config or the argv.
    let started = started_key(&record);
    let key_env = (relayed || started.is_some()).then_some(crate::services::api_proxy::RUNTIME_TOKEN_ENV);
    let carrier = match plan {
        SpawnPlan::Claude { .. } => crate::services::agent_api_keys::ANTHROPIC_CARRIER,
        _ => crate::services::api_proxy::RUNTIME_TOKEN_CARRIER,
    };
    // Picks the scope's local-model home (`agent_home::local_model_home`),
    // which holds the shared CLI logins like every agent home: what keeps a
    // runtime tab off the cloud is the runtime's wiring below, not this flag.
    // It grants no `LocalModel` identity (`root_mcp`, `agent_privacy`).
    opts.local_model = true;
    let spawn = match plan {
        SpawnPlan::Vibe { model } => {
            refuse_vibe_without_tools(capabilities(&record, &model).and_then(|c| c.tools), &model)?;
            let (home, alias) = write_vibe_home(share, &record, &base, &model, true, started.is_some())?;
            scrub_vibe_env(&mut opts.env);
            opts.env.insert("VIBE_HOME".to_string(), home.to_string_lossy().into_owned());
            opts.env.insert("VIBE_ACTIVE_MODEL".to_string(), alias);
            RuntimeSpawn { runtime_id: record.id.clone(), opencode_config: None, codex: None }
        }
        SpawnPlan::OpenCode { model } => {
            let (context, vision) = capabilities(&record, &model).map_or((None, None), |c| (c.context_length, c.vision));
            let config = drivers::opencode_runtime_config(&record.id, &record.display_name(), &base, &model, context, vision, key_env)
                .ok_or_else(|| format!("{INVALID_MODEL}: `{}` cannot be written into an OpenCode config", shown(&model)))?;
            opts.env.remove(crate::services::agent_api_keys::OPENCODE_INLINE_ENV);
            RuntimeSpawn { runtime_id: record.id.clone(), opencode_config: Some(config), codex: None }
        }
        SpawnPlan::Claude { model } => {
            let context = capabilities(&record, &model).and_then(|c| c.context_length);
            let mut env = drivers::claude_runtime_env(&base, &model, context)
                .ok_or_else(|| format!("{INVALID_MODEL}: `{}` cannot be handed to Claude Code", shown(&model)))?;
            if relayed || started.is_some() {
                // The relay token or the started runtime's key takes the
                // placeholder's place, under its carrier (below).
                env.retain(|(k, _)| k != "ANTHROPIC_AUTH_TOKEN");
            }
            opts.env.retain(|k, _| !drivers::claude_runtime_env_dropped(k));
            opts.env.extend(env);
            // What the app itself inherited (a header, a cloud endpoint, a
            // login token) would reach the child too: emptied, not merged.
            let inherited = std::env::vars_os().filter_map(|(k, _)| k.into_string().ok());
            for name in inherited.filter(|k| drivers::claude_runtime_inherited_emptied(k)).collect::<Vec<_>>() {
                opts.env.entry(name).or_default();
            }
            RuntimeSpawn { runtime_id: record.id.clone(), opencode_config: None, codex: None }
        }
        SpawnPlan::Codex { model } => {
            let caps = capabilities(&record, &model).unwrap_or_default();
            let catalog = drivers::local_catalog_json(&model, caps.thinking, caps.context_length, caps.vision == Some(true));
            scrub_codex_env(&mut opts.env);
            let codex = CodexRuntime {
                provider_id: record.id.clone(),
                name: record.display_name(),
                base_url: base.clone(),
                model,
                catalog,
                env_key: key_env.map(str::to_string),
            };
            RuntimeSpawn { runtime_id: record.id.clone(), opencode_config: None, codex: Some(codex) }
        }
    };
    if relayed {
        // Last: a spawn refused above holds no grant.
        let scope = crate::services::agent_home::scope_of(opts.project_id.as_deref());
        let token = relay.token(&record.id, &scope, &opts.id, opts.tmux_session.as_deref())?;
        opts.env.insert(carrier.to_string(), token);
    } else if let Some(key) = started {
        opts.env.insert(secret_var(carrier).to_string(), key.as_str().to_string());
    }
    Ok(Some(spawn))
}

#[cfg(test)]
mod tests;
