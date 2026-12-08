//! Agent tabs that run on the machine of a runtime on a connected machine,
//! against its model server there (`docs/remote_runtime_chat_plan_part2.md`,
//! steps 2a and 2b): what `launch_prep::prepare` does with
//! `PtyOptions.host_runtime`.
//!
//! * **Ids only.** The spawn names a saved runtime, a driver and a model
//!   ([`HostRuntimeAsk`]). The launch line comes from the driver table
//!   (`LOCAL_DRIVERS`' runtime rows), the address from the saved record and the
//!   remote owner check, the home and the wiring from here; the tab's own
//!   `cmd`/`args` are never run, and what the renderer sent under a variable the
//!   wiring owns is dropped ([`scrub_env`]).
//! * **Where.** Only on the record's machine, decided by target-key equality
//!   between the tab's host (`ssh_exec::remote_target_of`) and the record's
//!   `host` (decision 3); never here, in a container, in a VM project, on
//!   Windows or on a server (decision 4, [`plan`]).
//! * **Owner check per spawn** (decision 5): [`launch`] runs
//!   `remote_owner::check_on` over the machine's live master at every spawn,
//!   restore and reattach; a refusal starts nothing, and the address the tab
//!   gets is the literal the check chose.
//! * **Wiring on the host** (decisions 6–9, [`wiring_for`]): the tab runs in the
//!   host's `-agent-home-local` home; the CLI's config is set inside the `-lc`
//!   script (`remote_agents::host_wiring_script`), and the key rides ssh's
//!   environment channel as [`CARRIER`], never an argv or a file
//!   ([`HostLaunch`]).
//! * No cloud credential, no MCP lane, no model default, never a local-model
//!   identity (decision 8): `launch_prep` skips each for such a spawn.
//!
//! AppHandle-free; everything but [`launch`]'s owner check and key read is pure.

use std::collections::HashMap;
use std::net::IpAddr;

use serde::{Deserialize, Serialize};

use super::launch::{API_MISSING, DRIVER_NOT_OFFERED, DRIVER_NOT_WIRED, INVALID_MODEL, LAUNCH_REFUSED, NOT_HERE};
use super::remote_owner::OwnerRefusal;
use super::{RuntimeRecord, SERVER_REFUSED};
use crate::services::local_drivers::{self as drivers, LocalDriver, RuntimeApi, RuntimeWiring, LOCAL_DRIVERS};
use crate::services::remote_agents::{HomeAt, HostArg, HostWiring};
use crate::terminal::PtyOptions;

// ── Codes (prefixes; an English detail follows after `": "`) ───────────────

/// The runtime has a key and the host dropped it on the way (sshd `AcceptEnv`,
/// tmux older than 3.0): the tab stops before its CLI starts. Printed by the
/// host script ([`crate::services::remote_agents::key_not_delivered_sentence`]).
pub const KEY_NOT_DELIVERED: &str = "local_runtime_key_not_delivered";
/// This desktop cannot run a tab on a runtime's machine (Windows, v1).
pub const UNSUPPORTED_OS: &str = "local_runtime_unsupported_os";
/// The remote owner check could not read who listens.
pub const OWNER_UNKNOWN: &str = "local_runtime_owner_unknown";
/// Nothing listens on the server's port on the machine.
pub const NOT_ANSWERING: &str = "local_runtime_not_answering";
/// Another account listens on the server's port (`http_local`'s code).
pub use super::http_local::LISTENER_REFUSED;
/// The record is not a runtime on a connected machine (`tunnel`'s code).
pub use super::tunnel::NOT_HOST_BOUND;
/// The machine has no live connection (the commands' code).
pub use crate::commands::remote_runtime::HOST_DISCONNECTED;

/// The ssh environment channel's name for the runtime's key (`LC_*`, which a
/// stock sshd accepts). Only its name is on the remote command line.
pub const CARRIER: &str = concat!("LC_", crate::app_upper!(), "_RT_KEY");
/// The variable OpenCode's and Codex's wiring read the key from on the host
/// (`{env:…}`, `env_key`). Claude Code takes it as `ANTHROPIC_AUTH_TOKEN`.
pub const KEY_VAR: &str = crate::app_env!("RUNTIME_KEY");

/// A host-model tab's ask, as the spawn carries it: ids only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostRuntimeAsk {
    /// The saved runtime (`rt-…`).
    #[serde(alias = "runtimeId")]
    pub runtime_id: String,
    /// A `LOCAL_DRIVERS` id (`opencode`, `claude`, `codex`).
    pub driver: String,
    pub model: String,
}

/// The machine a tab would run on: its target key and the name the user
/// gave it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabMachine {
    pub key: String,
    pub label: String,
}

/// What [`plan`] decided: the record, the driver and the line the backend
/// built.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostPlan {
    pub record: RuntimeRecord,
    /// The driver's id.
    pub driver: &'static str,
    pub model: String,
    pub cmd: String,
    pub args: Vec<String>,
}

/// A model name cut for a message.
fn shown(model: &str) -> String {
    model.chars().filter(|c| !c.is_control()).take(80).collect()
}

/// The session tail a restore or a new tab may keep after the built line,
/// read off the renderer's args: Claude Code's `--session-id`/`--resume <uuid>`,
/// OpenCode's `--continue` or `--session <ses_…>`; nothing else (Codex has
/// none). Anything that is not one of these is dropped, never run.
fn renderer_tail(driver: &str, args: &[String]) -> Vec<String> {
    let pair = |flags: &[&str], ok: &dyn Fn(&str) -> bool| {
        args.windows(2)
            .rev()
            .find(|w| flags.contains(&w[0].as_str()) && ok(&w[1]))
            .map(|w| w.to_vec())
    };
    match driver {
        "claude" => pair(&["--session-id", "--resume"], &crate::services::agent_session::is_uuid_shaped).unwrap_or_default(),
        "opencode" => pair(&["--session"], &crate::services::opencode_session::is_session_id)
            .or_else(|| args.iter().any(|a| a == "--continue").then(|| vec!["--continue".to_string()]))
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// The driver row a host-model tab may run, or why not.
fn host_driver(id: &str) -> Result<(&'static LocalDriver, RuntimeApi), String> {
    if id == "vibe" {
        return Err(format!("{DRIVER_NOT_OFFERED}: Mistral (vibe) has no Chat reader on a remote machine, so it is not started there"));
    }
    let Some(driver) = LOCAL_DRIVERS.iter().find(|d| d.id == id) else {
        return Err(format!("{DRIVER_NOT_OFFERED}: `{}` is not an agent that runs on a model server", shown(id)));
    };
    match driver.runtime {
        RuntimeWiring::Direct { needs, .. } if matches!(driver.id, "opencode" | "claude" | "codex") => Ok((driver, needs)),
        RuntimeWiring::NotWired => Err(format!("{DRIVER_NOT_WIRED}: {} cannot run on another runtime yet", driver.label)),
        _ => Err(format!("{DRIVER_NOT_OFFERED}: {} is not started on a model server of a remote machine", driver.label)),
    }
}

/// Decide a host-model spawn (step 2a). Pure. In order: the assistant, the
/// Host session and a login refuse; a URL in the renderer's argv refuses; a
/// container, a VM project and a tab that runs here (`tab` none) are
/// [`NOT_HERE`]; then the record (`lookup`'s answer) must be host-bound and on
/// the tab's machine by target key — a mismatch names both machines; then the
/// driver (vibe and every unwired CLI refuse) and the model name.
pub fn plan(
    opts: &PtyOptions,
    ask: &HostRuntimeAsk,
    lookup: &dyn Fn(&str) -> Result<RuntimeRecord, String>,
    tab: Option<&TabMachine>,
    pin_vm: bool,
) -> Result<HostPlan, String> {
    if opts.assistant.is_some() || opts.host_session || opts.login.is_some() {
        return Err(format!("{LAUNCH_REFUSED}: only an agent tab of a remote project runs on its machine's model server"));
    }
    if opts.cmd.contains("://") || opts.args.iter().any(|a| a.contains("://")) {
        return Err(format!("{LAUNCH_REFUSED}: a runtime tab's command line never carries an address"));
    }
    if opts.sandbox {
        return Err(format!("{NOT_HERE}: the model server is on a remote machine, and this tab would run inside the project's container"));
    }
    if pin_vm {
        return Err(format!("{NOT_HERE}: the model server is on a remote machine, and this tab would run in the project's VM"));
    }
    let Some(tab) = tab else {
        return Err(format!("{NOT_HERE}: the model server is on a remote machine, and this tab would run on this computer"));
    };
    let record = lookup(&ask.runtime_id)?;
    let Some(host) = record.host.as_ref() else {
        return Err(format!("{NOT_HOST_BOUND}: this runtime is not on a connected machine"));
    };
    if host.target_key != tab.key {
        return Err(format!(
            "{NOT_HERE}: the model server runs on {}, and this tab would run on {}",
            host.machine_label(),
            tab.label
        ));
    }
    let (driver, _) = host_driver(&ask.driver)?;
    if !drivers::model_name_ok(&ask.model) {
        return Err(format!("{INVALID_MODEL}: `{}` is not a model name an agent can be started with", shown(&ask.model)));
    }
    let spec = drivers::runtime_launch_spec(driver, &record.id, &ask.model)
        .map_err(|_| format!("{INVALID_MODEL}: `{}` is not a model name an agent can be started with", shown(&ask.model)))?;
    let mut args = spec.args;
    args.extend(renderer_tail(driver.id, &opts.args));
    Ok(HostPlan { record, driver: driver.id, model: ask.model.clone(), cmd: spec.cmd, args })
}

/// Whether `name` is a variable the host wiring owns, or one that could re-aim
/// a CLI the wiring sets up (an endpoint, a key, a config folder, a proxy).
/// The renderer's value of any of these never reaches the host.
pub fn wiring_owns(name: &str) -> bool {
    const PREFIXES: [&str; 5] = ["ANTHROPIC_", "CLAUDE_CODE_", "CODEX_", "OPENAI_", "OPENCODE_"];
    const EXACT: [&str; 13] = [
        "CLAUDE_CONFIG_DIR", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "VIBE_HOME", "VIBE_ACTIVE_MODEL",
        "CLAUDE_STREAM_IDLE_TIMEOUT_MS", "API_TIMEOUT_MS", "DISABLE_TELEMETRY", "DISABLE_ERROR_REPORTING", "DISABLE_FEEDBACK_COMMAND",
        "ENABLE_CLAUDEAI_MCP_SERVERS",
    ];
    let upper = name.to_ascii_uppercase();
    PREFIXES.iter().any(|p| upper.starts_with(p))
        || EXACT.iter().any(|e| upper == *e)
        || name == CARRIER
        || name == KEY_VAR
        || name == crate::services::claude_token::REMOTE_ENV
        || name == crate::app_env!("LOCAL_MODEL")
}

/// Drop every variable [`wiring_owns`] from a spawn's environment.
pub fn scrub_env(env: &mut HashMap<String, String>) {
    env.retain(|k, _| !wiring_owns(k));
}

/// The spawn step of a host-model tab, run early in `launch_prep::prepare`
/// (before the tunnel step and the lanes): `Ok(None)` for a spawn with no
/// `host_runtime`. Otherwise [`plan`] on the saved record, then `cmd`/`args`
/// become the built line and the renderer's wiring variables are dropped.
/// Blocking (reads settings and `projects.json`).
pub fn prepare_spawn(opts: &mut PtyOptions) -> Result<Option<HostPlan>, String> {
    prepare_spawn_with(opts, crate::services::server::is_server(), cfg!(windows), &super::runtime_for, &tab_machine_of, &pin_vm_of)
}

/// [`prepare_spawn`] over its lookups.
pub fn prepare_spawn_with(
    opts: &mut PtyOptions,
    server: bool,
    windows: bool,
    lookup: &dyn Fn(&str) -> Result<RuntimeRecord, String>,
    tab_machine: &dyn Fn(&PtyOptions) -> Option<TabMachine>,
    pin_vm: &dyn Fn(&PtyOptions) -> bool,
) -> Result<Option<HostPlan>, String> {
    let Some(ask) = opts.host_runtime.clone() else { return Ok(None) };
    if server {
        return Err(SERVER_REFUSED.to_string());
    }
    if windows {
        return Err(format!("{UNSUPPORTED_OS}: agent tabs on a remote machine's model server are not available on Windows yet"));
    }
    if opts.local_runtime.is_some() {
        return Err(format!("{LAUNCH_REFUSED}: a tab runs on a runtime here or on its machine, not both"));
    }
    let tab = tab_machine(opts);
    let plan = plan(opts, &ask, lookup, tab.as_ref(), pin_vm(opts))?;
    opts.cmd = plan.cmd.clone();
    opts.args = plan.args.clone();
    opts.agent = true;
    // Never a local-model identity or home (decision 8).
    opts.local_model = false;
    scrub_env(&mut opts.env);
    Ok(Some(plan))
}

/// The machine `opts` runs on, as [`plan`] judges it: none for a tab that runs
/// here (`local_only`, a local project); else the host `wrap_pty_options`
/// would wrap it for (a worker that no longer resolves is the primary).
pub fn tab_machine_of(opts: &PtyOptions) -> Option<TabMachine> {
    if opts.local_only {
        return None;
    }
    let target = crate::services::ssh_exec::remote_target_of(opts)?;
    Some(machine_of(&target.spec))
}

/// A spec's target key and label.
pub fn machine_of(spec: &crate::schema::project::RemoteSpec) -> TabMachine {
    let label = spec.label.as_deref().map(str::trim).filter(|l| !l.is_empty()).unwrap_or(&spec.host).to_string();
    TabMachine { key: crate::services::ssh_common::target_key(spec.user.as_deref(), &spec.host, spec.port), label }
}

/// Whether `opts`' project is a VM project.
fn pin_vm_of(opts: &PtyOptions) -> bool {
    opts.project_id
        .as_deref()
        .and_then(crate::services::remote::remote_target_for)
        .is_some_and(|target| crate::services::vm::is_vm_spec(&target.spec))
}

// ── Step 2b: the wiring ─────────────────────────────────────────────────────

/// What the wrap of a host-model tab needs: the wiring (no secret) and the
/// key, which rides ssh's environment channel as [`CARRIER`] only.
#[derive(Clone, PartialEq, Eq)]
pub struct HostLaunch {
    pub wiring: HostWiring,
    pub key: Option<String>,
}

impl std::fmt::Debug for HostLaunch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HostLaunch").field("wiring", &self.wiring).field("key", &self.key.as_ref().map(|_| "<set>")).finish()
    }
}

/// What the runtime last said about the model and its routes
/// (`tunnel::last_listing`), read with nothing dialled.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Known {
    pub context: Option<u64>,
    pub routes: Option<super::tunnel::ListedRoutes>,
}

/// [`Known`] for `model` of runtime `id`.
fn known_of(id: &str, model: &str) -> Known {
    let listing = super::tunnel::last_listing(id);
    let context = listing.as_ref().and_then(|l| l.models.iter().find(|m| m.id == model)).and_then(|m| m.context_length);
    Known { context, routes: listing.and_then(|l| l.routes) }
}

/// Refuse when the last probe of the routes found the API the driver needs
/// absent; unknown lets it through (the Models view offers it only where found).
fn check_routes(needs: RuntimeApi, routes: Option<&super::tunnel::ListedRoutes>, label: &str) -> Result<(), String> {
    let found = routes.and_then(|r| match needs {
        RuntimeApi::Chat => r.chat,
        RuntimeApi::Responses => r.responses,
        RuntimeApi::Messages => r.messages,
    });
    if found == Some(false) {
        return Err(format!("{API_MISSING}: {label} needs an API this server does not serve ({})", needs.missing()));
    }
    Ok(())
}

/// The wiring of `plan` against the server at `ip` (the literal the owner
/// check chose) on the machine, in `home` (decisions 6–9). Pure.
///
/// * OpenCode: its inline config (`OPENCODE_CONFIG_CONTENT`, the local
///   runtime's shape) pointing at the address on the host, the provider's
///   `apiKey` read from [`KEY_VAR`] (`{env:…}`) when the record has a key;
///   `OPENCODE_CONFIG`/`OPENCODE_CONFIG_DIR` cleared.
/// * Claude Code: the local runtime's environment, `ANTHROPIC_AUTH_TOKEN` the
///   key when there is one, else the placeholder; every `ANTHROPIC_*` and
///   `CLAUDE_CODE_*` cleared first, the OAuth token and config folder too.
/// * Codex: the provider as a `-c model_providers.<id>={…}` override (with
///   `env_key` when keyed) and the catalog written into the home's `.codex`,
///   named by `-c model_catalog_json`; every `CODEX_*`/`OPENAI_*` cleared, so
///   `CODEX_HOME` is the home's `.codex`. The user's own config is never
///   written: the home is the app's.
pub fn wiring_for(plan: &HostPlan, ip: IpAddr, has_key: bool, known: &Known, home: HomeAt) -> Result<HostWiring, String> {
    let (driver, needs) = host_driver(plan.driver)?;
    check_routes(needs, known.routes.as_ref(), driver.label)?;
    let base = plan.record.remote_base(ip).ok_or_else(|| format!("{NOT_HOST_BOUND}: this runtime is not on a connected machine"))?;
    let url = base.url();
    let id = &plan.record.id;
    let model = &plan.model;
    let bad_model = |what: &str| format!("{INVALID_MODEL}: `{}` cannot be handed to {what}", shown(model));
    let mut w = HostWiring {
        home,
        files: Vec::new(),
        set: Vec::new(),
        unset: Vec::new(),
        unset_prefixes: Vec::new(),
        extra_args: Vec::new(),
        key_var: None,
        carrier: CARRIER.to_string(),
    };
    match driver.id {
        "opencode" => {
            let config = drivers::opencode_runtime_config(id, &plan.record.display_name(), &url, model, known.context)
                .ok_or_else(|| bad_model("OpenCode"))?;
            let config = if has_key {
                let mut value: serde_json::Value = serde_json::from_str(&config).map_err(|_| bad_model("OpenCode"))?;
                let options = value.pointer_mut(&format!("/provider/{id}/options")).and_then(serde_json::Value::as_object_mut).ok_or_else(|| bad_model("OpenCode"))?;
                options.insert("apiKey".into(), serde_json::Value::String(format!("{{env:{KEY_VAR}}}")));
                w.key_var = Some(KEY_VAR.to_string());
                value.to_string()
            } else {
                config
            };
            w.unset = vec!["OPENCODE_CONFIG".into(), "OPENCODE_CONFIG_DIR".into()];
            w.set.push((crate::services::agent_api_keys::OPENCODE_INLINE_ENV.to_string(), config));
        }
        "claude" => {
            let env = drivers::claude_runtime_env(&url, model, known.context).ok_or_else(|| bad_model("Claude Code"))?;
            w.unset_prefixes = vec!["ANTHROPIC_".into(), "CLAUDE_CODE_".into()];
            w.unset = vec!["CLAUDE_CONFIG_DIR".into()];
            w.set = env.into_iter().filter(|(k, _)| !(has_key && k == "ANTHROPIC_AUTH_TOKEN")).collect();
            for (k, v) in drivers::LOCAL_CLAUDE_TIMEOUT_ENV {
                w.set.push(((*k).to_string(), (*v).to_string()));
            }
            if has_key {
                w.key_var = Some("ANTHROPIC_AUTH_TOKEN".to_string());
            }
        }
        "codex" => {
            let catalog = drivers::local_catalog_json(model, None, known.context, false);
            let rel = crate::services::agent_home::codex_runtime_catalog_rel(id, model);
            let rel = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
            w.files.push((rel.clone(), catalog));
            w.unset_prefixes = vec!["CODEX_".into(), "OPENAI_".into()];
            let provider = codex_provider_override(id, &plan.record.display_name(), &url, has_key).ok_or_else(|| bad_model("Codex"))?;
            w.extra_args = vec![
                HostArg::Plain("-c".into()),
                HostArg::Plain(provider),
                HostArg::Plain("-c".into()),
                HostArg::UnderHome { prefix: "model_catalog_json=\"".into(), rel, suffix: "\"".into() },
            ];
            if has_key {
                w.key_var = Some(KEY_VAR.to_string());
            }
        }
        _ => return Err(format!("{DRIVER_NOT_OFFERED}: {} is not started on a model server of a remote machine", driver.label)),
    }
    if crate::services::remote_agents::host_wiring_script(&w).is_none() {
        return Err(bad_model(driver.label));
    }
    Ok(w)
}

/// Codex's provider for runtime `id` at `base_url` as one `-c` override:
/// `model_providers.<id>={ name, base_url = "<base_url>/v1", wire_api =
/// "responses"[, env_key] }`, written through `toml_edit`. `None` for an id or
/// address that fails its check.
fn codex_provider_override(id: &str, name: &str, base_url: &str, has_key: bool) -> Option<String> {
    let base_ok = super::validate_base_url(base_url, true).is_ok_and(|b| b.url() == base_url);
    if !super::id_ok(id) || !base_ok || name.chars().any(char::is_control) {
        return None;
    }
    let mut table = toml_edit::InlineTable::new();
    table.insert("name", name.into());
    table.insert("base_url", format!("{base_url}/v1").into());
    table.insert("wire_api", "responses".into());
    if has_key {
        table.insert("env_key", KEY_VAR.into());
    }
    Some(format!("model_providers.{id}={table}"))
}

/// The owner check's refusal as the spawn's error, naming the machine and the
/// port (desktop only: the phone gets the code).
pub fn owner_refusal(refusal: &OwnerRefusal, label: &str, port: u16) -> String {
    match refusal {
        OwnerRefusal::Refused { uid, account } => {
            let who = account.as_deref().map(|a| format!("{a}, uid {uid}")).unwrap_or_else(|| format!("uid {uid}"));
            format!("{LISTENER_REFUSED}: another account ({who}) listens on port {port} on {label}, so the tab was not started")
        }
        OwnerRefusal::Unknown => format!("{OWNER_UNKNOWN}: who listens on port {port} on {label} could not be read, so the tab was not started"),
        OwnerRefusal::Nobody => format!("{NOT_ANSWERING}: nothing listens on port {port} on {label}; start the model server there first"),
    }
}

/// Step 2b at spawn, after the tab's connection was made: the owner check over
/// the machine's live master (every spawn, restore and reattach), then the
/// key and the wiring. A refusal starts nothing. `home` is the tab's machine's
/// [`RemoteSpec::local_model_home`](crate::schema::project::RemoteSpec::local_model_home).
pub async fn launch(plan: &HostPlan, home: HomeAt, pool: &crate::services::remote::RemotePoolState) -> Result<HostLaunch, String> {
    let host = plan.record.host.clone().ok_or_else(|| format!("{NOT_HOST_BOUND}: this runtime is not on a connected machine"))?;
    let Some(live) = crate::services::remote::live_spec_for_target(pool, &host.target_key).await else {
        return Err(format!("{}: {} is not connected", crate::commands::remote_runtime::HOST_DISCONNECTED, host.machine_label()));
    };
    let plan = plan.clone();
    app_core::rt::try_blocking("Model server on the machine", move || {
        let check = |port: u16, uid: Option<u32>| super::remote_owner::check_on(&live.spec, &live.control_path, port, uid);
        launch_with(&plan, home, &check, &super::runtime_key::get, &known_of)
    })
    .await
}

/// [`launch`]'s blocking half over its lookups: `check` is the remote owner
/// check over the live master (asked every call, never remembered), `key` the
/// keychain read, `known` the last listing. The owner check comes first: a
/// refusal reads no key and builds nothing.
pub fn launch_with(
    plan: &HostPlan,
    home: HomeAt,
    check: &dyn Fn(u16, Option<u32>) -> Result<IpAddr, OwnerRefusal>,
    key: &dyn Fn(&str) -> Option<String>,
    known: &dyn Fn(&str, &str) -> Known,
) -> Result<HostLaunch, String> {
    let host = plan.record.host.as_ref().ok_or_else(|| format!("{NOT_HOST_BOUND}: this runtime is not on a connected machine"))?;
    let ip = check(host.remote_port, host.remote_listener_uid).map_err(|refusal| owner_refusal(&refusal, &host.machine_label(), host.remote_port))?;
    let key = key(&plan.record.id);
    let wiring = wiring_for(plan, ip, key.is_some(), &known(&plan.record.id, &plan.model), home)?;
    Ok(HostLaunch { wiring, key })
}

/// Whether a persisted `hostModel` value (`{ driver, model, runtimeId }`) is
/// one a tab running `cmd` may restore with: every field a string, the id a
/// runtime id's shape, the driver one a host tab runs (and `cmd` itself), the
/// model a name an agent can be started with. Pure; whether the runtime is
/// still saved and on the tab's machine is [`plan`]'s, at every spawn.
pub fn host_model_ok(value: &serde_json::Value, cmd: &str) -> bool {
    let field = |key: &str| value.get(key).and_then(serde_json::Value::as_str);
    let (Some(driver), Some(model), Some(id)) = (field("driver"), field("model"), field("runtimeId")) else {
        return false;
    };
    super::id_ok(id) && driver == cmd && host_driver(driver).is_ok() && drivers::model_name_ok(model)
}

// ── Which tabs are host-model tabs, for the readers ────────────────────────

static HOST_TABS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(Default::default);

/// Note that the tab with launch id `launch_id` (`TAB_UID`) runs on a model
/// server of its machine, so its Chat is read from the `-agent-home-local`
/// home even when the reader is not told (`remote_transcript`).
pub fn remember_tab(launch_id: &str) {
    if let Ok(mut tabs) = HOST_TABS.lock() {
        if tabs.len() < 4096 {
            tabs.insert(launch_id.to_string());
        }
    }
}

/// Whether a spawn of this process noted `launch_id` ([`remember_tab`]).
pub fn is_host_tab(launch_id: &str) -> bool {
    HOST_TABS.lock().is_ok_and(|tabs| tabs.contains(launch_id))
}

// ── Which runtimes are on a project's hosts ────────────────────────────────

/// A saved runtime on one of a project's hosts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRuntimeMatch {
    pub runtime_id: String,
    /// `primary` or a worker id.
    pub host_id: String,
}

/// Each of `records` (host-bound ones only) whose machine is one of `hosts`
/// (`(host id, target key)`), by target-key equality. Pure.
pub fn matches_in(hosts: &[(String, String)], records: &[RuntimeRecord]) -> Vec<HostRuntimeMatch> {
    let mut out = Vec::new();
    for record in records {
        let Some(binding) = record.host.as_ref() else { continue };
        for (host_id, key) in hosts {
            if *key == binding.target_key {
                out.push(HostRuntimeMatch { runtime_id: record.id.clone(), host_id: host_id.clone() });
            }
        }
    }
    out
}

/// [`matches_in`] for the remote project `project_id`: its primary and its
/// workers against the saved runtimes. Blocking (reads settings and the
/// project list); none on a server or for a project that is not remote or is
/// a VM project.
pub fn matches_for_project(project_id: &str) -> Vec<HostRuntimeMatch> {
    if crate::services::server::is_server() {
        return Vec::new();
    }
    let Some(primary) = crate::services::remote::remote_target_for(project_id) else { return Vec::new() };
    if crate::services::vm::is_vm_spec(&primary.spec) {
        return Vec::new();
    }
    let mut hosts = vec![(crate::services::remote::PRIMARY_HOST.to_string(), machine_of(&primary.spec).key)];
    for worker in crate::services::remote::compute_hosts_for(project_id) {
        hosts.push((worker.id.clone(), machine_of(&worker.spec).key));
    }
    let settings = crate::storage::load_settings();
    let ids: Vec<String> = settings
        .as_ref()
        .and_then(|s| s.local_runtimes.as_ref())
        .map(|entries| entries.iter().filter_map(|e| e.id().map(str::to_string)).collect())
        .unwrap_or_default();
    let records: Vec<RuntimeRecord> = ids.iter().filter_map(|id| super::runtime_for(id).ok()).collect();
    matches_in(&hosts, &records)
}

#[cfg(test)]
mod tests;
