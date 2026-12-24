//! Agent CLIs on a local model: Mistral's per-model home, the driver rows of
//! the Local Model menu and the launch line of each.

use std::io::Write;

use super::{
    fallback_spec, local_catalog_args, model_supports_thinking, model_supports_tools, non_thinking_override,
    ollama_addr, ollama_has_launch, sanitize_alias, tool_capable_models, validate_model_name, LocalLaunchSpec,
    DEFAULT_OLLAMA_ADDR, LOCAL_DRIVERS,
};

/// Result of preparing a local Ollama agent for vibe.
#[derive(serde::Serialize)]
pub struct LocalAgentPrep {
    /// Path to the dedicated per-model VIBE_HOME directory. Pass as `VIBE_HOME=<vibe_home>`.
    pub vibe_home: String,
    /// Model alias — also set as `VIBE_ACTIVE_MODEL=<alias>` for redundancy.
    pub alias: String,
}

/// Prepare a dedicated per-model VIBE_HOME for a local Ollama tab.
///
/// Creates `~/.local/share/tabtivity/vibe_local/{alias}/config.toml` with:
/// - `active_model = "{alias}"` so vibe selects the correct model even when
///   the `VIBE_ACTIVE_MODEL` env var is shadowed by the global `~/.vibe/config.toml`.
/// - Vibe's own tools on. A model Ollama says has no `tools` capability is
///   refused instead: Vibe offers its tools whatever its config says, and such a
///   model refuses a request carrying them (see [`prepare_local_agent_blocking`]).
///   A tab whose model wears the 🧠 menu's
///   "MCP" chip gets the MCP tools through Vibe's env layer (`services::root_mcp`).
/// - A single provider + model block for this Ollama model.
///
/// Each Ollama tab gets its own VIBE_HOME subdirectory so there is no shared
/// mutable config state and `active_model` is always unambiguous.
///
/// `runtime_id` (`runtimeId`) names a saved runtime other than Ollama
/// (`services::local_runtime`): the home is then `vibe_local/<id>.<model>`
/// with a provider named after the runtime (`local_runtime::launch::
/// prepare_vibe`), after checking the runtime lists the model and serves chat
/// completions. Refused on a hosted server; absent, everything is as before.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn prepare_local_agent(model: String, runtime_id: Option<String>) -> Result<LocalAgentPrep, String> {
    if runtime_id.is_some() && crate::services::server::is_server() {
        return Err(crate::services::local_runtime::SERVER_REFUSED.to_string());
    }
    // The capability read is HTTP: off the runtime.
    app_core::rt::blocking("prepare_local_agent", move || match runtime_id {
        None => prepare_local_agent_blocking(model),
        Some(id) => {
            let (home, alias) = crate::services::local_runtime::launch::prepare_vibe(&model, &id, &crate::storage::home_share_dir())?;
            Ok(LocalAgentPrep { vibe_home: home.to_string_lossy().into_owned(), alias })
        }
    })
    .await?
}

/// The refusal for an agent that drives its model through tool calls, on a
/// model Ollama says has no `tools` capability: Ollama answers the very first
/// request with `does not support tools`, which would reach the user as a raw
/// JSON error inside a terminal tab that then just sits there.
pub(super) fn no_tools_refusal(label: &str, model: &str) -> String {
    // Name the models that *would* work rather than a fixed list of ones
    // that wouldn't: which models are tool-capable is a fact about this
    // machine's installed set, and a hardcoded example list would age.
    let usable = tool_capable_models();
    let suggestion = if usable.is_empty() {
        "None of the models installed here support them — pull one that does \
         (its Ollama page lists `tools` under Capabilities)."
            .to_string()
    } else {
        format!(
            "Pick one of these in the Models & agents menu instead: {}.",
            usable.join(", ")
        )
    };
    format!("{label} drives a model through tool calls, and '{model}' doesn't support them. {suggestion}")
}

/// The blocking body of [`prepare_local_agent`]. Vibe sends its own tools
/// (`read_file`, `bash`, `run_typescript`, …) with every request and 3.1.5 to
/// 3.2.9 have no setting that stops it (`enabled_tools = ["__no_tools__"]` only
/// denies their calls), so a model Ollama says has no `tools` capability is
/// refused here, as every other tool-calling agent is ([`local_launch`]); one it
/// cannot say anything about runs with them on.
fn prepare_local_agent_blocking(model: String) -> Result<LocalAgentPrep, String> {
    validate_model_name(&model)?;
    if model_supports_tools(&model) == Some(false) {
        return Err(no_tools_refusal("Mistral", &model));
    }
    let alias = sanitize_alias(&model);
    let vibe_home = app_vibe_local_dir_for(&alias)?;
    std::fs::create_dir_all(&vibe_home).map_err(|e| format!("create vibe_local dir: {e}"))?;

    let config_path = vibe_home.join("config.toml");
    let addr = ollama_addr().unwrap_or_else(|_| DEFAULT_OLLAMA_ADDR.to_string());
    let cfg = crate::services::local_drivers::vibe_local_config(&model, &alias, &addr, true);

    std::fs::write(&config_path, cfg).map_err(|e| format!("write vibe_local config: {e}"))?;
    crate::services::agent_session::register_vibe_hook_in(&vibe_home)
        .map_err(|e| format!("register vibe session hook: {e}"))?;

    Ok(LocalAgentPrep {
        vibe_home: vibe_home.to_string_lossy().into_owned(),
        alias,
    })
}

/// The refusal [`clear_local_model_conversations`] answers while a tab of the
/// model runs; the window names the tabs.
pub(crate) const LOCAL_MODEL_TAB_OPEN: &str = "local_model_tab_open";

/// The refusal [`clear_local_model_conversations`] answers when a tab of the
/// model started while the conversations were being deleted: they are gone,
/// but the read-mail mark is kept (the new tab may already read mail). The
/// window says exactly that.
pub(crate) const LOCAL_MODEL_TAB_STARTED: &str = "local_model_tab_started";

/// "Clear conversations" (local model menu): delete `model`'s stored Vibe
/// conversations — `logs/session/` of its per-model `VIBE_HOME`, where Vibe
/// keeps every session (the unified store and the older `session_*`
/// folders) — and then its read-mail taint marker
/// (`root_mcp::model_read_mail_marker`), together and in that order: the
/// marker only says that a conversation of the model holds mail, so it goes
/// only once no conversation can be continued (gap 33). Config, hooks, the
/// prompt history and logins in the home are left alone. Refused
/// ([`LOCAL_MODEL_TAB_OPEN`]) while any tab spawned with that home runs: its
/// context may hold mail, and Vibe is writing the store.
///
/// Models whose names share an alias share the home, so their conversations
/// (and marker) go together.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn clear_local_model_conversations(model: String) -> Result<(), String> {
    validate_model_name(&model)?;
    let model = model.trim().to_string();
    let home = app_vibe_local_dir_for(&sanitize_alias(&model))?;
    let marker = crate::services::root_mcp::model_read_mail_marker(&crate::storage::state_dir(), &model);
    app_core::rt::try_blocking("ollama", move || {
        let live = || crate::services::agent_fence::live_tabs_in_vibe_home(&home);
        clear_conversations_in(&home, &marker, &live)
    })
    .await
}

/// [`clear_local_model_conversations`] over its paths: refuse while `live`
/// names a tab, delete the session store, then the marker. `live` is asked
/// again just before the marker goes: a tab of the model that started while
/// the store was being deleted may already hold a conversation (one it
/// resumed, or a new one that reads mail), so the marker stays and the clear
/// answers [`LOCAL_MODEL_TAB_STARTED`] — the conversations *were* deleted.
/// Pure over the filesystem + tested.
pub(super) fn clear_conversations_in(
    home: &std::path::Path,
    marker: &std::path::Path,
    live: &dyn Fn() -> Vec<String>,
) -> Result<(), String> {
    if !live().is_empty() {
        return Err(LOCAL_MODEL_TAB_OPEN.to_string());
    }
    remove_vibe_sessions(home)?;
    if !live().is_empty() {
        return Err(LOCAL_MODEL_TAB_STARTED.to_string());
    }
    match std::fs::remove_file(marker) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove the read-mail marker: {e}")),
    }
}

/// Delete `<home>/logs/session`, never through a link: the home is written by
/// the model's (fenced) tabs, so `logs` or `session` (or anything below) may
/// be a link planted there — also between a check and the delete. So the
/// delete goes through directory handles (`services::home_io`), opened
/// without following a link at every component: a linked `logs` or `session`
/// is removed as the link itself (all Vibe would read through), a link below
/// is unlinked, and a folder swapped for a link mid-walk fails the clear
/// instead of redirecting it. The home itself must be a plain folder. A
/// missing home, `logs` or store is nothing to clear.
fn remove_vibe_sessions(home: &std::path::Path) -> Result<(), String> {
    use crate::services::home_io::HomeDir;
    use std::io::ErrorKind::NotFound;
    match std::fs::symlink_metadata(home) {
        Err(e) if e.kind() == NotFound => return Ok(()),
        Err(e) => return Err(format!("read {}: {e}", home.display())),
        Ok(meta) if !meta.is_dir() => return Err(format!("{} is not a plain folder", home.display())),
        Ok(_) => {}
    }
    let root = HomeDir::open_existing(home, "").ok_or_else(|| format!("open {}", home.display()))?;
    // Only a `logs` that is not there is nothing to clear: one that cannot be
    // looked at (the home's search permission taken away, say) fails the
    // clear, or the marker would go while the conversations stay.
    let logs_path = home.join("logs");
    let logs = match root.file("logs").ok_or(()).map(|f| f.lstat()) {
        Ok(Ok(meta)) => meta,
        Ok(Err(e)) if e.kind() == NotFound => return Ok(()),
        Ok(Err(e)) => return Err(format!("read {}: {e}", logs_path.display())),
        Err(()) => return Err(format!("open {}", home.display())),
    };
    let gone = |result: std::io::Result<()>, what: &std::path::Path| match result {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == NotFound => Ok(()),
        Err(e) => Err(format!("remove {}: {e}", what.display())),
    };
    if logs.is_symlink {
        return gone(root.remove_tree("logs"), &logs_path);
    }
    if !logs.is_dir {
        return Ok(());
    }
    let dir = root
        .subdir_existing("logs")
        .ok_or_else(|| format!("{} changed while it was being cleared", logs_path.display()))?;
    gone(dir.remove_tree("session"), &logs_path.join("session"))
}

/// Ensure the Ollama provider and the given model are registered in
/// `~/.vibe/config.toml` so that `VIBE_ACTIVE_MODEL=<alias>` works.
/// Returns the alias string to pass as `VIBE_ACTIVE_MODEL`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ensure_vibe_ollama_model(model: String) -> Result<String, String> {
    validate_model_name(&model)?;
    let alias = sanitize_alias(&model);

    let config_path = dirs_vibe_config()?;

    let content = std::fs::read_to_string(&config_path).unwrap_or_default();

    let mut appended = String::new();

    if !content.contains("name = \"ollama\"") {
        appended.push_str(&ollama_provider_block());
    }

    let model_marker = format!("alias = \"{}\"", alias);
    if !content.contains(&model_marker) {
        appended.push_str(&ollama_model_block(&model, &alias));
    }

    if !appended.is_empty() {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&config_path)
            .map_err(|e| format!("open vibe config: {e}"))?;
        file.write_all(appended.as_bytes())
            .map_err(|e| format!("write vibe config: {e}"))?;
    }

    Ok(alias)
}



/// One local-model driver plus whether Tabtivity currently has a way to launch it.
#[derive(serde::Serialize)]
pub struct LocalDriverInfo {
    pub id: String,
    pub label: String,
    /// True when the agent's binary is installed, Tabtivity has a way to wire it to
    /// the local model (`ollama launch` supports it, or a direct fallback
    /// exists), **and** the model given to [`list_local_drivers`] can actually
    /// drive it. The menu hides drivers that aren't available.
    pub available: bool,
    /// Set when the *only* thing standing in the way is the model: the agent is
    /// installed and wireable, but the model has no `tools` capability. It
    /// separates "you don't have this agent" from "this agent can't run on the
    /// model you picked", which are different problems with different fixes.
    pub needs_tools_unsupported: bool,
    /// The model given is positively known to lack the `tools` capability — on
    /// every row alike, installed agent or not. What the menus read to withhold
    /// Mistral, which has no row of its own on an Ollama model (`needs_tools_unsupported`
    /// is only set where the agent is installed): Vibe sends its tools whatever its
    /// config says, so it is not offered on such a model.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub model_lacks_tools: bool,
    /// [`LocalDriver::heavy_harness`], passed through so the menu can caution
    /// that this agent's prompt was built for a frontier model. Never a reason
    /// to hide the row — `available` is the only field that withholds one.
    pub heavy_harness: bool,
    /// Why the row is not available, as a stable code the menu words — set
    /// only on a runtime other than Ollama (`runtime_id`): `not_offered_on_runtime`,
    /// `not_wired_yet`, `not_installed`, `needs_chat_api`/`needs_responses_api`/
    /// `needs_messages_api`, `model_lacks_tools`, or the runtime's own error or
    /// unsupported code (`not_running`, `local_runtime_unknown`, …).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// List the local-model coding agents ([`LOCAL_DRIVERS`]) with
/// their availability, so the Local Model menu can offer them alongside
/// Mistral/vibe. Probes `ollama launch` once.
///
/// `model` is the local model the tab would run — the active one, as chosen in
/// the 🧠 menu. Passing it is what lets an agent be withheld from a model that
/// cannot drive it: these are all tool-calling agents, and Ollama answers the
/// first request against a completion-only model (`llama3` is one) with
/// `does not support tools`, i.e. the tab dies on arrival with an error only a
/// reader of the raw API response could act on. Omitting `model` skips that
/// filter entirely rather than guessing.
///
/// The gate is **`tools` capability and nothing else**, which is narrower than
/// the question "will this model be any good at driving an agent". Ollama's own
/// launcher asks the second one and has its own opinion: `ollama launch claude
/// --model deepseek-r1` puts up an interactive "does not work well with Claude
/// Code … Launch anyway?" menu, even though that model advertises `tools` and so
/// passes here. Both `deepcoder` and `deepseek-r1` are in that gap — they report
/// `tools`, this gate lets them through, and the launcher then asks. That is
/// deliberately left alone: the prompt lands in a real PTY the user can answer,
/// and the only lever `ollama launch` offers is a blanket `-y` that would also
/// auto-accept its "Upgrade to use <agent>?" prompt, i.e. silently upgrade the
/// user's agent CLI. Mirroring the launcher's list here instead would mean
/// hardcoding models, which is the thing [`prepare_local_launch`] already
/// refuses to do because such a list ages.
///
/// The filter runs on **positive knowledge only**. If Ollama is down, or too old
/// to report capabilities, the model's list comes back empty and every driver
/// stays offered — an agent that errors is a worse outcome than a menu that is
/// briefly wrong, but an agent that silently vanishes because a probe timed out
/// is worse than both.
///
/// `runtime_id` (`runtimeId`) asks the same for a saved runtime other than
/// Ollama ([`runtime_drivers`]); refused on a hosted server (every row
/// unavailable with `local_runtime_server_refused`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_local_drivers(model: Option<String>, runtime_id: Option<String>) -> Vec<LocalDriverInfo> {
    // `ollama launch --help`, PATH lookups and a capability read: off the runtime.
    app_core::rt::blocking("drivers", move || match runtime_id {
        None => local_drivers(model),
        Some(id) => runtime_drivers(model, &id),
    })
    .await
    .unwrap_or_default()
}

/// The driver rows for the saved runtime `runtime_id`
/// (`docs/local_runtimes_plan.md`, decision 7): every [`LOCAL_DRIVERS`] row and
/// Mistral (`vibe`, id `vibe`) last, each available only where it has runtime
/// wiring, its CLI is installed, the runtime's endpoint probe found the API it
/// needs and (for a tool-calling agent) the model is not known to lack tools;
/// else `reason` says why. An unknown runtime, a server or a runtime that does
/// not answer leaves every row unavailable with that code.
fn runtime_drivers(model: Option<String>, runtime_id: &str) -> Vec<LocalDriverInfo> {
    use crate::services::local_drivers::RuntimeApi;
    use crate::services::local_runtime::launch;
    let looked_up = if crate::services::server::is_server() {
        Err(crate::services::local_runtime::SERVER_REFUSED.to_string())
    } else {
        crate::services::local_runtime::runtime_for(runtime_id)
    };
    let (endpoints, lacks_tools) = match &looked_up {
        Ok(record) => {
            let runtime = record.runtime();
            let endpoints = launch::endpoints_of(&*runtime);
            let tools = model
                .as_deref()
                .filter(|m| endpoints.is_ok() && crate::services::local_drivers::model_name_ok(m))
                .and_then(|m| match runtime.capabilities(m) {
                    Ok(crate::services::local_runtime::Answer::Known(caps)) => caps.tools,
                    _ => None,
                });
            (endpoints, tools == Some(false))
        }
        Err(e) => (Err(launch::code_of(e).to_string()), false),
    };
    let row = |id: &str, label: &str, bin: &str, needs: Result<RuntimeApi, &'static str>, needs_tools: bool, heavy_harness: bool| {
        let (available, needs_tools_unsupported, reason) = launch::row_verdict(
            needs,
            crate::commands::agents::binary_is_installed(bin),
            endpoints.as_ref().map_err(String::as_str),
            needs_tools,
            lacks_tools,
        );
        LocalDriverInfo { id: id.to_string(), label: label.to_string(), available, needs_tools_unsupported, model_lacks_tools: lacks_tools, heavy_harness, reason }
    };
    LOCAL_DRIVERS
        .iter()
        .map(|d| row(d.id, d.label, d.bin, launch::wiring_needs(d.runtime), d.needs_tools, d.heavy_harness))
        // vibe drives its model through tool calls like the rest: it sends its own tools
        // whatever its config says (3.1.5 to 3.2.9).
        .chain(std::iter::once(row("vibe", "Mistral (vibe)", "vibe", Ok(crate::services::local_drivers::VIBE_RUNTIME_NEEDS), true, false)))
        .collect()
}

/// The blocking body of [`list_local_drivers`].
fn local_drivers(model: Option<String>) -> Vec<LocalDriverInfo> {
    let has_launch = ollama_has_launch();
    // `None` — no model given, or Ollama couldn't say — means "don't filter".
    let tools = model
        .as_deref()
        .filter(|m| !m.trim().is_empty())
        .and_then(model_supports_tools);
    let model_lacks_tools = tools == Some(false);

    LOCAL_DRIVERS
        .iter()
        .map(|d| {
            // Both must hold: the agent itself is installed, and we have a wiring
            // path (ollama launch or a direct fallback). A driver whose binary is
            // missing (e.g. Droid) is no longer offered.
            let wireable = crate::commands::agents::binary_is_installed(d.bin)
                && ((d.launch_sub.is_some() && has_launch) || d.fallback.is_some());
            let (available, needs_tools_unsupported) =
                driver_verdict(d.needs_tools, wireable, model_lacks_tools);
            LocalDriverInfo {
                id: d.id.to_string(),
                label: d.label.to_string(),
                available,
                needs_tools_unsupported,
                model_lacks_tools,
                heavy_harness: d.heavy_harness,
                reason: None,
            }
        })
        .collect()
}

/// `(available, needs_tools_unsupported)` for one driver. Pure, so the rule the
/// menu depends on is testable without an Ollama: an agent is withheld **only**
/// when it is otherwise launchable and the model is positively known to lack
/// tools — `model_lacks_tools` is already the narrowed form of
/// [`model_supports_tools`]'s `Option`, so "couldn't tell" arrives here as
/// `false` and changes nothing.
pub(super) fn driver_verdict(needs_tools: bool, wireable: bool, model_lacks_tools: bool) -> (bool, bool) {
    let blocked_by_model = needs_tools && model_lacks_tools;
    (wireable && !blocked_by_model, wireable && blocked_by_model)
}


/// Resolve how to drive the local Ollama `model` through `agent` (one of the
/// [`LOCAL_DRIVERS`] ids). Prefers `ollama launch <agent> --model <model>`; falls
/// back to a direct invocation when launch is unavailable. Errors when the agent
/// is unknown, or it is launch-only and `ollama launch` is missing. The model is
/// validated and passed as a discrete arg (no shell), so it can't inject.
///
/// `runtime_id` (`runtimeId`) names a saved runtime other than Ollama: the
/// driver's direct line there (`local_runtime::launch::launch_line`, never
/// `ollama launch` and never a URL). Refused on a hosted server.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn prepare_local_launch(agent: String, model: String, runtime_id: Option<String>) -> Result<LocalLaunchSpec, String> {
    if runtime_id.is_some() && crate::services::server::is_server() {
        return Err(crate::services::local_runtime::SERVER_REFUSED.to_string());
    }
    app_core::rt::try_blocking("launch", move || match runtime_id {
        None => local_launch(agent, model),
        Some(id) => crate::services::local_runtime::launch::launch_line(&agent, &model, &id),
    })
    .await
}

/// The blocking body of [`prepare_local_launch`]: capability reads against the
/// server and an `ollama launch --help`.
fn local_launch(agent: String, model: String) -> Result<LocalLaunchSpec, String> {
    validate_model_name(&model)?;
    let driver = LOCAL_DRIVERS
        .iter()
        .find(|d| d.id == agent)
        .ok_or_else(|| format!("unknown local driver: {agent}"))?;

    // The menu already withholds a tool-calling agent from a model that has no
    // `tools` capability, but the menu is a cache: it is built once and the
    // active model changes under it. Refusing here is what makes the guard true
    // rather than merely usually true — and the message has to name the fix,
    // because Ollama's own (`… does not support tools`) reaches the user as a
    // raw JSON error inside a terminal tab that then just sits there.
    if driver.needs_tools && model_supports_tools(&model) == Some(false) {
        return Err(no_tools_refusal(driver.label, &model));
    }

    // The second thing a model can refuse. Unlike `tools` this is not a reason
    // to withhold the agent — the agent runs fine, it just must not *ask* for
    // reasoning — so it changes the launch line instead of raising an error.
    let thinking = model_supports_thinking(&model);
    let extra = non_thinking_override(driver, thinking);

    if let Some(sub) = driver.launch_sub {
        // `ollama launch` is preferred, but an older one forwards nothing to
        // the agent, so it is not trusted to carry the reasoning-off override. When one is needed, the
        // direct invocation is the *only* working path, not a downgrade.
        if extra.is_empty() && ollama_has_launch() {
            return Ok(LocalLaunchSpec {
                cmd: "ollama".to_string(),
                args: vec![
                    "launch".to_string(),
                    sub.to_string(),
                    "--model".to_string(),
                    model,
                ],
            });
        }
    }

    let mut spec = fallback_spec(driver, &model, extra).ok_or_else(|| {
        format!(
            "{} can only drive a local model through `ollama launch`, which isn't \
             available. Update Ollama (v0.15+) to enable it.",
            driver.label
        )
    })?;

    // The other half of what `ollama launch` did for us. Best-effort by
    // construction: a catalog we could not write costs a warning and worse
    // context accounting, so it must never turn into a refusal to open the tab.
    if driver.wants_local_catalog {
        spec.args.extend(local_catalog_args(&model, thinking));
    }
    Ok(spec)
}



/// Return the per-model VIBE_HOME path: `~/.local/share/tabtivity/vibe_local/{alias}/`.
/// Each Ollama tab gets its own subdirectory so the configs are independent
/// and `active_model` is always unambiguous.
fn app_vibe_local_dir_for(alias: &str) -> Result<std::path::PathBuf, String> {
    Ok(crate::storage::home_share_dir()
        .join("vibe_local")
        .join(alias))
}

fn dirs_vibe_config() -> Result<std::path::PathBuf, String> {
    let vibe_home = std::env::var_os("VIBE_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| crate::paths::home_dir().join(".vibe"));
    Ok(vibe_home.join("config.toml"))
}

/// The `vibe` provider stanza. `api_base` follows `ollama_host`, because a
/// config file naming 11434 while Tabtivity's own reads go to 11500 is the same
/// class of bug as the setting doing nothing — it just fails one layer further
/// out, inside the agent, where the message is somebody else's.
pub(super) fn ollama_provider_block() -> String {
    let base = ollama_addr().unwrap_or_else(|_| DEFAULT_OLLAMA_ADDR.to_string());
    crate::services::local_drivers::vibe_provider_block(&base)
}

pub(super) fn ollama_model_block(model: &str, alias: &str) -> String {
    crate::services::local_drivers::vibe_model_block(model, alias)
}
