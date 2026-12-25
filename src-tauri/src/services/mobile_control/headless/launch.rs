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

/// Why a relaunch of `options` would be refused, asked while the session it
/// replaces still runs. `launch_options` knows only where the tab would run;
/// the rest (the AI switch, Local models only, a scope or folder that is gone,
/// an unusable agent sandbox) is `launch_prep::prepare`'s to refuse, so that
/// runs here in full, on [`rehearsal`]'s options, and its launch is dropped:
/// nothing is spawned, and what it was granted ends with the drop as for any
/// spawn that failed.
///
/// `prepare` judges by this process's own state dir. A host kept in another
/// one (a test's, whose spawn seam is a stand-in too) has nothing to ask it.
pub(super) fn relaunch_check(state_dir: &Path) -> super::HeadlessLaunch {
    let own = crate::storage::state_dir() == state_dir;
    std::sync::Arc::new(move |options| {
        Box::pin(async move {
            if own {
                rehearse(&options).await?;
            }
            Ok(())
        })
    })
}

async fn rehearse(options: &PtyOptions) -> Result<(), String> {
    let trial = rehearsal(options);
    let chat = trial.assistant.as_ref().and_then(|_| trial.env.get(crate::app_env!("TAB_UID")).cloned());
    let prepared = crate::services::launch_prep::prepare(trial, None).await;
    // A chat's gate made the trial's own, empty folder.
    if let Some(dir) = chat.and_then(|uid| crate::services::assistant::chat_dir(&crate::storage::state_dir(), &uid).ok()) {
        let _ = std::fs::remove_dir(dir);
    }
    let prepared = prepared?;
    // The Windows session host starts only what `prepare` marked for it.
    if crate::services::session_mux::mux().kind() == crate::services::session_mux::MuxKind::WinHost && !prepared.opts.mux_wrapped {
        return Err("the session host does not take this launch".to_string());
    }
    // What a long command line's wrap wrote for the session that never starts.
    if let Some(session) = prepared.opts.tmux_session.as_deref() {
        crate::services::tmux_local::remove_launcher(session);
        crate::services::api_proxy::on_tmux_session_gone(session);
    }
    Ok(())
}

/// `options` under an identity of its own: everything `prepare` keeps per tab
/// (tokens, the Local models only record, the turn binding) is keyed by the PTY
/// id, the tab's uid and the session name, and the running tab's must stay as
/// they are. With a name no session has, it is judged as the new session it
/// will be, not as a reattach of the one still running.
fn rehearsal(options: &PtyOptions) -> PtyOptions {
    let mut trial = options.clone();
    trial.id = format!("{}-check", options.id);
    trial.tmux_session = options.tmux_session.as_ref().map(|session| format!("{session}-check"));
    let uid = crate::app_env!("TAB_UID").to_string();
    trial.env.remove(&uid);
    // A chat is refused without one (and names its session by it).
    if trial.assistant.is_some() {
        trial.env.insert(uid, crate::storage::uuid_v4());
    }
    trial
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::assistant::{AssistantCli, AssistantLaunch};

    fn uid_of(options: &PtyOptions) -> Option<&str> {
        options.env.get(crate::app_env!("TAB_UID")).map(String::as_str)
    }

    fn codex_tab(session: &str) -> TabEntry {
        serde_json::from_value(serde_json::json!({
            "label": "Codex", "cmd": "codex", "cwd": "/", "sessionId": "11111111-2222-4333-8444-555555555555",
            "kind": "agent", "tmuxSession": session, "scheduleTargetId": "target",
            "env": { crate::app_env!("TAB_UID"): "11111111-2222-4333-8444-555555555555", "OTHER": "kept" },
        }))
        .expect("tab record")
    }

    /// The trial shares no key with the running tab's state, and nothing else
    /// of the launch differs.
    #[test]
    fn a_rehearsal_has_an_identity_of_its_own() {
        let state = tempfile::tempdir().unwrap();
        let session = format!("{}p1--agent-1", crate::brand::TMUX_PREFIX);
        let options = launch_options(state.path(), "p1", &codex_tab(&session)).expect("launchable");
        let trial = rehearsal(&options);
        assert_ne!(trial.id, options.id);
        assert_ne!(trial.tmux_session, options.tmux_session);
        assert!(crate::services::tmux_local::is_app_local_tmux_session(trial.tmux_session.as_deref().unwrap()));
        assert_eq!((uid_of(&trial), trial.env.get("OTHER").map(String::as_str)), (None, Some("kept")));
        assert_eq!(
            (&trial.cmd, &trial.args, &trial.cwd, &trial.project_id, trial.agent, trial.local_only, trial.local_model),
            (&options.cmd, &options.args, &options.cwd, &options.project_id, options.agent, options.local_only, options.local_model),
        );

        // A chat keeps a uid, its own: the gate refuses one without.
        let chat = PtyOptions { assistant: Some(AssistantLaunch { cli: AssistantCli::Codex, model: None }), ..options };
        let uid = uid_of(&rehearsal(&chat)).map(str::to_string).expect("a uid");
        assert!(crate::services::agent_session::is_uuid_shaped(&uid));
        assert_ne!(Some(uid.as_str()), uid_of(&chat));
    }

    /// The check is `launch_prep::prepare`'s own answer (here its first refusal
    /// that needs no project: a plain agent in the assistant's scope), and a
    /// host over another state dir is not judged by this process's.
    #[tokio::test]
    async fn a_relaunch_is_checked_by_the_launch_assembly() {
        let state = tempfile::tempdir().unwrap();
        let session = format!("{}p1--agent-1", crate::brand::TMUX_PREFIX);
        let mut options = launch_options(state.path(), "p1", &codex_tab(&session)).expect("launchable");
        options.project_id = Some(crate::storage::ASSISTANT_SCOPE.to_string());
        let refused = relaunch_check(&crate::storage::state_dir())(options.clone()).await.unwrap_err();
        assert!(refused.contains("needs its launch"), "{refused}");
        assert_eq!(relaunch_check(state.path())(options).await, Ok(()));
    }
}
