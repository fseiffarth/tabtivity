//! From a stored tab record to the `PtyOptions` the owner starts it with: the
//! one table of what a launch with no window takes from the record and what it
//! refuses (`NotAttachable`). The assembly behind it, fence included, is
//! `launch_prep::prepare`, reached through the host's `HeadlessSpawner`.

use std::collections::HashMap;
use std::path::Path;

use crate::schema::project::TabEntry;
use crate::terminal::PtyOptions;

/// The size a session started with no window gets. Nobody looks at it at that
/// size, but the phone adopts the window's geometry, and at tmux's default
/// 80×24 a long footer — Claude's status line, which carries the model — was
/// cut off, so the phone showed "Agent is working…" with no model. A window
/// that attaches later resizes it to its own (`tmux_local::window_size_policy`).
pub(super) const HEADLESS_COLS: u16 = 200;
pub(super) const HEADLESS_ROWS: u16 = 50;

/// What a headless launch's PTY id starts with: the tab is `headless:<tmux>`,
/// the identity its MCP tokens are registered under in the Mobile host
/// (`docs/headless_mcp_plan.md`), so they can be revoked by tmux name.
pub(in super::super) const LAUNCH_ID_PREFIX: &str = "headless:";

/// The launch of a stored tab record, for the detached spawn: what the
/// window's `TerminalView` hands `pty_spawn`, at a fixed
/// [`HEADLESS_COLS`]×[`HEADLESS_ROWS`]. `project_id` is the raw scope id (a
/// project's or a box's).
///
/// It runs where the window would run the tab, read from the project's record
/// under `state_dir` and the tab's `kind`/`location` (`discovery::launch_place`,
/// the catalog's own table): a remote project's local tab is `local_only` in
/// the mirror (an agent defaults local), while a tab that belongs on the host,
/// in a container or in a VM is `Err(NotAttachable)` — no local tmux session
/// carries it, and spawning it here would put it somewhere the window never
/// would. Every other scope is unchanged.
///
/// The record is read raw, past the load sanitizer, so its `env` goes
/// through the same filter here (`terminal_service::strip_persisted_env`):
/// no loader or control variable from a stored layout reaches the spawn.
pub(in super::super) fn launch_options(state_dir: &Path, project_id: &str, tab: &TabEntry) -> Result<PtyOptions, NotAttachable> {
    options_for(state_dir, project_id, tab, false)
}

/// [`launch_options`] for the restart of a bound agent whose session is gone
/// (the scheduler's): the same, except that a container project's tab is
/// launched as recorded. `launch_prep` re-derives its `sandbox` flag from the
/// project record and `docker exec`s it into the project's container, which is
/// where the window runs it too, so a restart there is right; refusing it (as a
/// phone's create is refused, there being nothing to attach to) would lose a
/// scheduled prompt the base delivered. A tab on a remote host or in a VM stays
/// refused: with no window there is no pool to reach it, and the spawn failed.
pub(in super::super) fn restart_options(state_dir: &Path, project_id: &str, tab: &TabEntry) -> Result<PtyOptions, NotAttachable> {
    options_for(state_dir, project_id, tab, true)
}

fn options_for(state_dir: &Path, project_id: &str, tab: &TabEntry, restart: bool) -> Result<PtyOptions, NotAttachable> {
    // The chat assistant's scope trusts nothing of the record but the validated
    // launch block and the chat's uid: the CLI line, its env and its folder are
    // rebuilt by `launch_prep`'s assistant gate from `PtyOptions.assistant` and
    // `TAB_UID`. This seam serves a create, a reopen, an undo-clear relaunch and
    // the scheduler's relaunch alike, so none of them can feed it `args`/`env`.
    if super::super::discovery::is_assistant_scope_id(project_id) {
        return Ok(assistant_launch_options(tab));
    }
    // A tab on a local runtime other than Ollama (`localRuntime`,
    // `localLaunch.runtimeId`) starts only in the window, which turns the id
    // into the runtime's address, env and config at spawn
    // (`PtyOptions::local_runtime`). Rebuilt from the record here it would run
    // its CLI with none of that — a Claude Code resumed on the cloud with the
    // home's login — so it is never started without a window: not reopened,
    // not relaunched, not offered as closed.
    if crate::services::terminal_service::record_runtime(
        tab.extra.get(crate::services::terminal_service::LOCAL_RUNTIME_KEY),
        tab.extra.get(crate::services::terminal_service::LOCAL_LAUNCH_KEY),
    ) != Ok(None)
    {
        return Err(NotAttachable);
    }
    // So is a tab on its machine's own model server (`hostModel`,
    // `local_runtime::host_spawn`): rebuilt here it would run its CLI on the
    // machine's ordinary home and login, with none of its wiring.
    if tab.extra.contains_key(crate::services::terminal_service::HOST_MODEL_KEY) {
        return Err(NotAttachable);
    }
    let mut filtered = tab.clone();
    crate::services::terminal_service::strip_persisted_env(
        &mut filtered,
        &crate::services::terminal_service::custom_agent_specs(),
    );
    let tab = &filtered;
    let strings = |key: &str| -> Vec<String> {
        tab.extra
            .get(key)
            .and_then(serde_json::Value::as_array)
            .map(|rows| rows.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default()
    };
    let env = tab
        .extra
        .get("env")
        .and_then(serde_json::Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string())))
                .collect::<HashMap<_, _>>()
        })
        .unwrap_or_default();
    let tmux = crate::services::workspace::tmux_of(tab).unwrap_or_default().to_string();
    let kind = tab.extra.get("kind").and_then(serde_json::Value::as_str);
    // A record with no kind is read as a shell, the kind that defaults remote.
    let location = tab.extra.get("location").and_then(serde_json::Value::as_str);
    let (local_only, cwd) = match super::super::discovery::launch_place(state_dir, project_id, kind.unwrap_or("shell"), location) {
        super::super::discovery::LaunchPlace::AsRecorded => (false, tab.cwd.clone()),
        super::super::discovery::LaunchPlace::InContainer if restart => (false, tab.cwd.clone()),
        super::super::discovery::LaunchPlace::InContainer => return Err(NotAttachable),
        super::super::discovery::LaunchPlace::LocalMirror(mirror) => (true, mirror.to_string_lossy().into_owned()),
        super::super::discovery::LaunchPlace::NotAttachable => return Err(NotAttachable),
    };
    Ok(PtyOptions {
        login: None,
        assistant: None,
        id: format!("{LAUNCH_ID_PREFIX}{tmux}"),
        cmd: tab.cmd.clone(),
        args: strings("args"),
        env,
        cwd,
        cols: HEADLESS_COLS,
        rows: HEADLESS_ROWS,
        local_only,
        sandbox: false,
        agent: kind == Some("agent"),
        project_id: Some(project_id.to_string()),
        schedule_target_id: tab.extra.get("scheduleTargetId").and_then(serde_json::Value::as_str).map(str::to_string),
        remote_host_id: None,
        tmux_session: Some(tmux),
        tmux_attach: None,
        // The window's own id for the tab's host-bound grant: a container
        // project's local-model tab runs on the host, in the fence (and is the
        // only agent a Local models only container project starts). Only an
        // id: the grant is the marker file `sandbox::enforce_spawn_authority`
        // looks up in the state dir, so a record cannot invent one.
        host_bound_uid: tab.extra.get("hostBoundUid").and_then(serde_json::Value::as_str).map(str::to_string),
        // A headless restore is never a gesture: it opens no runtime tunnel.
        user_started: false, host_runtime: None,
        local_model: kind == Some("local_agent"),
        local_runtime: None,
        host_session: false,
        // The ＋ menu's login-or-key pick, as the window would pass it.
        api_key: tab.extra.get(crate::services::terminal_service::API_KEY_KEY).and_then(serde_json::Value::as_bool),
        mux_wrapped: false,
        mcp_mark: None,
    })
}

/// [`launch_options`] found the tab belongs where the phone cannot attach to
/// it (`discovery::LaunchPlace::NotAttachable`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in super::super) struct NotAttachable;

impl std::fmt::Display for NotAttachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("not_attachable: the tab runs on a remote host, in a container or in a VM")
    }
}

/// [`launch_options`] for a chat of the assistant scope. A record without a
/// valid launch (`assistant::record_launch`: strict block, offered profile,
/// good model, matching `cmd`, uuid `sessionId`) gets `assistant: None`, which
/// the spawn gate refuses — a plain shell or agent never starts in this scope.
fn assistant_launch_options(tab: &TabEntry) -> PtyOptions {
    let launch = crate::services::assistant::record_launch(tab);
    let uid = launch.as_ref().and(tab.session_id.clone());
    let tmux = crate::services::workspace::tmux_of(tab).unwrap_or_default().to_string();
    PtyOptions {
        login: None,
        id: format!("{LAUNCH_ID_PREFIX}{tmux}"),
        // The gate rewrites these from the launch; they are only the record's
        // honest values, never `args`/`env` from the file.
        cmd: launch.as_ref().map(|l| l.cli.bin().to_string()).unwrap_or_default(),
        args: Vec::new(),
        env: uid.map(|uid| HashMap::from([(crate::app_env!("TAB_UID").to_string(), uid)])).unwrap_or_default(),
        cwd: tab.cwd.clone(),
        cols: HEADLESS_COLS,
        rows: HEADLESS_ROWS,
        local_only: false,
        sandbox: false,
        agent: true,
        project_id: Some(crate::storage::ASSISTANT_SCOPE.to_string()),
        schedule_target_id: None,
        remote_host_id: None,
        tmux_session: Some(tmux),
        tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        host_session: false,
        api_key: None,
        assistant: launch,
        mux_wrapped: false,
        mcp_mark: None,
    }
}
