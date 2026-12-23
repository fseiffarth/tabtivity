//! Answers for the phone with no desktop window open (headless owner plan,
//! H0).
//!
//! The persisted-state request kinds — the to-do board, a calendar month, a
//! tab's schedules, a project's collected prompts and an agent transcript —
//! are read straight from the state dir and shaped exactly as the desktop's
//! `MobileBridgeHost` shapes them, opaque ids included (same host key, same
//! domains), so a phone that read a board through the window and reads it
//! again through this module sees the same ids. `host.rs` reaches for these
//! only once the desktop's control socket reported the window closed.
//!
//! Read-only but for one write (H1b): a create goes through the workspace
//! service's owner-side primitive (`workspace::create_tab_in`, under the
//! session file's lock), and nothing here touches `calendar.json` or
//! `agent_tasks.json`.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;

use serde_json::json;

use super::discovery::{key_id, ResolvedProject, ResolvedTab, ScopeKind};
use super::protocol::{AgentCatalogEntry, CreateTabKind, CreateTabRequest};
use crate::schema::project::TabEntry;
use crate::services::agent_session;
use crate::terminal::PtyOptions;
use crate::storage;

mod calendar;
pub use calendar::{calendar_month, todo_board};
pub(super) use calendar::project_names;
mod readings;
pub use readings::{
    agent_status, git_dot_for, mark_seen, transcript, transcript_with, turn_readings, ReadingCache, TurnReadings,
    READING_TTL,
};
pub(super) use readings::{turn_asks_async, turn_record};
mod tab_prompts;
pub use tab_prompts::{
    edit_held_prompt, hold_prompt, is_session_command, next_run_key, prompt_mutate, prompts, record_prompt,
    schedule_mutate, schedule_summaries, schedules, SendTarget, TabSchedules,
};
pub(super) use tab_prompts::queue_prompt;

// ── Catalog, activity, git dots and create (H1b) ────────────────────────────
//
// The rest of what the phone's project screen reads through the window, and
// the one write the owner can do on its own: `Create`. The catalog's agent
// list, the agent tabs' turn state, their schedule summaries and prompts and
// the project's git dot are read off the state dir and the tabs' own
// transcripts; a create is `workspace::create_tab_in` (the owner mints the
// id, the tmux name and an agent's schedule binding) followed by a detached
// spawn through the seam the host hands in — `launch_prep::prepare` plus
// the session mux's `spawn_detached` in production, a recorder in tests.

/// A built-in agent the phone may start with no window: the registry's
/// label and binary under the opaque id the desktop mints for it
/// (`mobile_opaque_id("agent", cmd)`), so the phone's pick resolves on
/// either side.
#[derive(Debug, Clone)]
pub struct AgentChoice {
    pub public: AgentCatalogEntry,
    pub bin: &'static str,
}

/// The `disabled_agents` list of `settings.json` (registry ids; a binary
/// name is accepted too, as the desktop's own filter reads them).
fn disabled_agents(state_dir: &Path) -> HashSet<String> {
    std::fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|settings| {
            settings.get("disabled_agents").and_then(|list| {
                list.as_array()
                    .map(|rows| rows.iter().filter_map(|row| row.as_str().map(str::to_string)).collect())
            })
        })
        .unwrap_or_default()
}

/// `default_agent_cmd` of `settings.json` — a registry id or a binary, as
/// the desktop's readers take it — "claude" when unset.
fn default_agent(state_dir: &Path) -> String {
    std::fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|settings| settings.get("default_agent_cmd")?.as_str().map(|cmd| cmd.trim().to_string()))
        .filter(|cmd| !cmd.is_empty())
        .unwrap_or_else(|| "claude".to_string())
}

/// `agentChoices` with no window: the resumable built-ins that are installed
/// (`installed`, the registry probe in production) and not switched off in
/// the settings. Custom agents need the desktop's own probe and are not
/// offered here; `modes` is empty, as the desktop sends it.
pub fn agents(state_dir: &Path, host_key: &[u8], installed: &dyn Fn(&str) -> bool) -> Vec<AgentChoice> {
    let disabled = disabled_agents(state_dir);
    let default = default_agent(state_dir);
    super::discovery::resumable_builtins()
        .into_iter()
        .filter_map(|bin| {
            let label = crate::services::agent_registry::agent_label_for_bin(bin)?;
            let id = crate::services::agent_registry::agent_id_for_bin(bin)?;
            if disabled.contains(id) || disabled.contains(bin) || !installed(bin) {
                return None;
            }
            Some(AgentChoice {
                public: AgentCatalogEntry {
                    id: key_id(host_key, "agent", &[bin]),
                    label: label.to_string(),
                    modes: Vec::new(),
                    default: default == bin || default == id,
                },
                bin,
            })
        })
        .collect()
}

/// The owner's spawn of a tab with no window: `PtyOptions` in, the process
/// running (detached, under the tab's tmux name) or the reason it is not.
pub type HeadlessLaunch =
    Arc<dyn Fn(PtyOptions) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;

/// Why a headless create was refused, as the phone's error code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CreateRefusal {
    /// The request needs the window: a sign-in, a worktree, a local model, a
    /// mode, a sign-in like a tab, or the root console.
    DesktopUnavailable,
    UnknownAgent,
    /// A cloud session the agent or scope does not offer
    /// (`unsupported_cloud`), or one whose launch takes a task and got none
    /// (`task_required`) — the desktop's own codes for the same requests.
    Cloud(&'static str),
    /// The tab would run where no local tmux session carries it (a remote
    /// host, a container, a VM): the phone cannot attach to it.
    NotAttachable,
    /// The assistant service or the scope's gate refused the chat: a fixed
    /// category (`assistant::Refusal::code`, or `assistant_off`), never text a
    /// client sent.
    Assistant(&'static str),
    /// A box create named a place the scope does not hold (or one that is no
    /// place: a container, a missing root). Never turned into the box folder.
    PlaceNotFound,
    /// The tab was minted and then taken back out: the spawn failed.
    LaunchFailed(String),
    Persist(String),
}

impl CreateRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::DesktopUnavailable => "desktop_unavailable",
            Self::UnknownAgent => "unknown_agent",
            Self::NotAttachable => "not_attachable",
            Self::PlaceNotFound => "place_not_found",
            Self::Assistant(code) | Self::Cloud(code) => code,
            Self::LaunchFailed(_) => "launch_failed",
            Self::Persist(_) => "persist_failed",
        }
    }
}

/// What a headless create answers: the tab's tmux name — the same answer the
/// desktop's `Created` carries — and whether the request had already been
/// answered (the phone retries a create until it sees the tab).
#[derive(Debug, Clone)]
pub struct HeadlessCreated {
    pub tmux_session: String,
    pub existed: bool,
}

/// A scope's session file under `state_dir`, as `terminal_service` keys it.
pub fn session_file(state_dir: &Path, raw_id: &str) -> std::path::PathBuf {
    state_dir.join("sessions").join(storage::project_key(raw_id)).join("terminals.json")
}

/// Start the tab the owner just minted, detached. A refused or failed launch
/// takes the record back out of the session file, so a tab that never ran is
/// not left for a window to restore.
pub(super) async fn launch_minted(state_dir: &Path, path: &Path, raw_id: &str, tab: &TabEntry, launch: &HeadlessLaunch) -> Result<(), CreateRefusal> {
    let launched = match launch_options(state_dir, raw_id, tab) {
        Ok(options) => launch(options).await.map_err(CreateRefusal::LaunchFailed),
        Err(NotAttachable) => Err(CreateRefusal::NotAttachable),
    };
    if launched.is_err() {
        let id = crate::services::workspace::tab_id(tab).map(str::to_string);
        let _ = crate::services::workspace::edit_in(path, raw_id, |session| {
            // project-tree-read: ok — the state-dir session file the owner just wrote, keyed by scope id.
            session.tab_layout.retain(|tab| crate::services::workspace::tab_id(tab) != id.as_deref());
            Ok(())
        });
    }
    launched
}

/// The assistant arm of [`create_tab`]: resolve the opaque launch, build the
/// record with `assistant::new_chat_record` (one path for the desktop command
/// and this), append it under the session file's lock and start it detached.
async fn create_chat(
    state_dir: &Path,
    host_key: &[u8],
    project: &ResolvedProject,
    request: &CreateTabRequest,
    choices: &[super::assistant::Choice],
    launch: &HeadlessLaunch,
) -> Result<HeadlessCreated, CreateRefusal> {
    let (Some(handle), true, CreateTabKind::Agent) =
        (request.assistant.as_deref(), project.public.kind == ScopeKind::Assistant, &request.kind)
    else {
        return Err(CreateRefusal::UnknownAgent);
    };
    // The perimeter again, at the point of use: the catalog that listed the
    // scope may be a few seconds old.
    if !super::discovery::assistant_open(state_dir) {
        return Err(CreateRefusal::Assistant("assistant_off"));
    }
    let chosen = super::assistant::resolve(choices, handle).ok_or(CreateRefusal::UnknownAgent)?;
    let request_hash = key_id(host_key, "request", &[&request.idempotency_key]);
    let uid = crate::storage::uuid_v4();
    let record = crate::services::assistant::new_chat_record(state_dir, &chosen, &uid, Some(&request_hash), request.assistant_device.as_deref())
        .map_err(|refusal| CreateRefusal::Assistant(refusal.code()))?;
    let path = session_file(state_dir, &project.raw_id);
    let created = crate::services::workspace::create_tab_in(&path, &project.raw_id, record, Some(&request_hash))
        .map_err(CreateRefusal::Persist)?;
    let tmux_session = crate::services::workspace::tmux_of(&created.tab)
        .ok_or_else(|| CreateRefusal::Persist("the owner minted no tmux name".to_string()))?
        .to_string();
    if created.existed {
        return Ok(HeadlessCreated { tmux_session, existed: true });
    }
    launch_minted(state_dir, &path, &project.raw_id, &created.tab, launch).await?;
    Ok(HeadlessCreated { tmux_session, existed: false })
}

/// The tab record a headless create appends — `buildStaticTabSpec`'s shape:
/// a shell is the bare login shell; an agent is its binary with a fresh
/// session uuid as `sessionId`, `<UPPER>_TAB_UID` and, for the CLIs that take
/// one at launch (Claude, Gemini), `--session-id`. The owner mints the id,
/// the tmux name and the schedule binding (`workspace::create_tab_in`); the
/// key is re-minted by every window that loads it.
pub(super) fn tab_record(kind: &CreateTabKind, agent: Option<&AgentChoice>, cwd: &Path, request_hash: &str) -> TabEntry {
    let mut extra: HashMap<String, serde_json::Value> = HashMap::new();
    let (label, cmd, session_id) = match (kind, agent) {
        (CreateTabKind::Agent, Some(agent)) => {
            let uuid = crate::storage::uuid_v4();
            let args = if matches!(agent.bin, "claude" | "gemini") {
                vec!["--session-id".to_string(), uuid.clone()]
            } else {
                Vec::new()
            };
            extra.insert("autoLabel".into(), json!(agent.public.label));
            extra.insert("kind".into(), json!("agent"));
            extra.insert("args".into(), json!(args));
            extra.insert("env".into(), json!({ crate::app_env!("TAB_UID"): uuid }));
            // The window's `launchedAt`: tells this tab's own OpenCode session
            // from the folder's older ones (`ResolvedTab::since`).
            extra.insert("launchedAt".into(), json!(crate::clock::now_ms() as i64));
            (agent.public.label.clone(), agent.bin.to_string(), Some(uuid))
        }
        _ => {
            extra.insert("kind".into(), json!("shell"));
            extra.insert("args".into(), json!([]));
            extra.insert("env".into(), json!({}));
            ("Shell".to_string(), String::new(), None)
        }
    };
    extra.insert("mobileRequestHash".into(), json!(request_hash));
    TabEntry {
        key: format!("headless-{}", crate::storage::uuid_v4()),
        label,
        cmd,
        cwd: cwd.to_string_lossy().into_owned(),
        session_id,
        extra,
    }
}

/// One vendor cloud launch a built-in agent offers: the desktop's
/// `CLOUD_LAUNCHES` (`src/lib/agents/cloudSessions.ts`), twinned for a create
/// with no window and held to it by a source scan in the tests. `args` come
/// first; a launch that takes the task (`task`) gets it as the last argument.
pub(super) struct CloudLaunch {
    pub bin: &'static str,
    pub action: &'static str,
    pub args: &'static [&'static str],
    pub task: bool,
}

pub(super) const CLOUD_LAUNCHES: &[CloudLaunch] = &[
    CloudLaunch { bin: "claude", action: "new", args: &["--cloud"], task: true },
    CloudLaunch { bin: "claude", action: "open", args: &["--teleport"], task: false },
    CloudLaunch { bin: "codex", action: "open", args: &["--cloud"], task: false },
    CloudLaunch { bin: "kiro-cli", action: "new", args: &["--cloud"], task: false },
    CloudLaunch { bin: "vibe", action: "new", args: &["--remote"], task: true },
    CloudLaunch { bin: "copilot", action: "open", args: &["--connect"], task: false },
];

fn cloud_launch(bin: &str, action: &str) -> Option<&'static CloudLaunch> {
    CLOUD_LAUNCHES.iter().find(|launch| launch.bin == bin && launch.action == action)
}

/// The launch's command line. The task's text was bounded by the request's
/// shape check (`CreateTabRequest::launch_shape_ok`: plain text, no leading
/// `-` a CLI would read as a flag); a launch that takes one refuses none.
fn cloud_args(launch: &CloudLaunch, task: Option<&str>) -> Result<Vec<String>, CreateRefusal> {
    let mut args: Vec<String> = launch.args.iter().map(|arg| arg.to_string()).collect();
    if launch.task {
        let task = task.map(str::trim).filter(|task| !task.is_empty()).ok_or(CreateRefusal::Cloud("task_required"))?;
        args.push(task.to_string());
    }
    Ok(args)
}

/// A cloud tab's record, as the desktop's `buildCloudTabSpec` writes it: no
/// session id and no `TAB_UID` — the session is the vendor's, and a tab
/// without one is never resumed or relaunched into a second cloud session
/// (`workspace::is_one_shot`). The label is the window's English
/// `newTabMenu.cloudTabLabel`, as a shell's "Shell" is.
fn cloud_record(agent: &AgentChoice, args: Vec<String>, cwd: &Path, request_hash: &str) -> TabEntry {
    let extra = HashMap::from([
        ("kind".to_string(), json!("agent")),
        ("args".to_string(), json!(args)),
        ("env".to_string(), json!({})),
        ("cloud".to_string(), json!(true)),
        ("mobileRequestHash".to_string(), json!(request_hash)),
    ]);
    TabEntry {
        key: format!("headless-{}", crate::storage::uuid_v4()),
        label: format!("{} (cloud)", agent.public.label),
        cmd: agent.bin.to_string(),
        cwd: cwd.to_string_lossy().into_owned(),
        session_id: None,
        extra,
    }
}

/// The ＋ sheet's cloud rows with no window: each offered agent's cloud
/// launches, agents first, as the desktop's `launchOptions` lists them. The
/// caller offers them only for a project that is not pinned to its host.
pub fn cloud_options(agents: &[AgentChoice]) -> Vec<super::protocol::MobileCloudLaunch> {
    agents
        .iter()
        .flat_map(|agent| {
            CLOUD_LAUNCHES.iter().filter(|launch| launch.bin == agent.bin).map(|launch| super::protocol::MobileCloudLaunch {
                agent_id: agent.public.id.clone(),
                action: launch.action.to_string(),
                task: launch.task,
            })
        })
        .collect()
}

/// The size a session started with no window gets. Nobody looks at it at that
/// size, but the phone adopts the window's geometry, and at tmux's default
/// 80×24 a long footer — Claude's status line, which carries the model — was
/// cut off, so the phone showed "Agent is working…" with no model. A window
/// that attaches later resizes it to its own (`tmux_local::window_size_policy`).
const HEADLESS_COLS: u16 = 200;
const HEADLESS_ROWS: u16 = 50;

/// What a headless launch's PTY id starts with: the tab is `headless:<tmux>`,
/// the identity its MCP tokens are registered under in the Mobile host
/// (`docs/headless_mcp_plan.md`), so they can be revoked by tmux name.
pub(super) const LAUNCH_ID_PREFIX: &str = "headless:";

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
pub(super) fn launch_options(state_dir: &Path, project_id: &str, tab: &TabEntry) -> Result<PtyOptions, NotAttachable> {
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
pub(super) fn restart_options(state_dir: &Path, project_id: &str, tab: &TabEntry) -> Result<PtyOptions, NotAttachable> {
    options_for(state_dir, project_id, tab, true)
}

fn options_for(state_dir: &Path, project_id: &str, tab: &TabEntry, restart: bool) -> Result<PtyOptions, NotAttachable> {
    // The chat assistant's scope trusts nothing of the record but the validated
    // launch block and the chat's uid: the CLI line, its env and its folder are
    // rebuilt by `launch_prep`'s assistant gate from `PtyOptions.assistant` and
    // `TAB_UID`. This seam serves a create, a reopen, an undo-clear relaunch and
    // the scheduler's relaunch alike, so none of them can feed it `args`/`env`.
    if super::discovery::is_assistant_scope_id(project_id) {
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
    let (local_only, cwd) = match super::discovery::launch_place(state_dir, project_id, kind.unwrap_or("shell"), location) {
        super::discovery::LaunchPlace::AsRecorded => (false, tab.cwd.clone()),
        super::discovery::LaunchPlace::InContainer if restart => (false, tab.cwd.clone()),
        super::discovery::LaunchPlace::InContainer => return Err(NotAttachable),
        super::discovery::LaunchPlace::LocalMirror(mirror) => (true, mirror.to_string_lossy().into_owned()),
        super::discovery::LaunchPlace::NotAttachable => return Err(NotAttachable),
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
pub(super) struct NotAttachable;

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

/// `Create` with no window (headless owner plan, H1b): what the window's
/// bridge does for a shell or a plain agent tab, done by the owner — the
/// tab is minted into the scope's session file first (so a window opening
/// meanwhile merges it in rather than overwriting it), then started
/// detached through `launch`; a launch that fails takes the record back out.
/// A project's vendor cloud session is the owner's too ([`CLOUD_LAUNCHES`]).
/// Everything else that needs the window — a sign-in, a worktree, a local
/// model, a mode, an API key, the root console — is refused with
/// `desktop_unavailable`, as before this existed. Idempotent on the
/// request's key, like the desktop's create.
pub async fn create_tab(
    state_dir: &Path,
    host_key: &[u8],
    project: &ResolvedProject,
    request: &CreateTabRequest,
    agents: &[AgentChoice],
    assistant: &[super::assistant::Choice],
    launch: &HeadlessLaunch,
) -> Result<HeadlessCreated, CreateRefusal> {
    // The chat assistant (decision 12): the one scope that may start with no
    // window besides a project or box. Its tab is a chat record built by the
    // assistant service from a launch the phone named by opaque id — the
    // request's `agent_id`, `mode`, `local` and the rest are not read, and
    // `launch_shape_ok` already refused a body that carries them. A plain
    // shell or agent in the scope is refused, and so is a chat anywhere else.
    if project.public.kind == ScopeKind::Assistant || request.assistant.is_some() {
        return create_chat(state_dir, host_key, project, request, assistant, launch).await;
    }
    if request.sign_in.is_some()
        || request.worktree.is_some()
        || request.local.is_some()
        || request.like_tab.is_some()
        || request.mode.is_some()
        || request.api_key
        || request.host.is_some()
        || project.public.kind == ScopeKind::Root
    {
        return Err(CreateRefusal::DesktopUnavailable);
    }
    // A project that lives only on its host (a remote-only one) has no mirror
    // for the owner to start a tab in, and its host tabs are the window's to
    // spawn: refused before a record is written, never a `LocalMirror` launch
    // (`discovery::launch_place` answers `NotAttachable` for all of it too).
    if project.pinned {
        return Err(CreateRefusal::NotAttachable);
    }
    let agent = match request.kind {
        CreateTabKind::Shell => None,
        CreateTabKind::Agent => Some(
            agents
                .iter()
                .find(|choice| request.agent_id.as_deref() == Some(choice.public.id.as_str()))
                .ok_or(CreateRefusal::UnknownAgent)?,
        ),
    };
    let request_hash = key_id(host_key, "request", &[&request.idempotency_key]);
    // A box create in a member starts in that member's canonical root, as the
    // sidecar resolved it; one the scope does not hold as a place is refused,
    // never started in the box folder. (The host route has rewritten the
    // phone's opaque id to the member's project id.)
    let cwd: &Path = match request.place.as_deref() {
        None => &project.root,
        Some(member) if project.public.kind == ScopeKind::Box => project
            .members
            .iter()
            .find(|entry| entry.startable && entry.raw_id == member)
            .map(|entry| entry.root.as_path())
            .ok_or(CreateRefusal::PlaceNotFound)?,
        Some(_) => return Err(CreateRefusal::PlaceNotFound),
    };
    let mut record = match (request.cloud.as_deref(), agent) {
        (None, _) => tab_record(&request.kind, agent, cwd, &request_hash),
        // A cloud session clones the project's repository: a project's
        // only, as the desktop's `launchOptions` lists it.
        (Some(action), Some(agent)) if project.public.kind == ScopeKind::Project => {
            let launch = cloud_launch(agent.bin, action).ok_or(CreateRefusal::Cloud("unsupported_cloud"))?;
            cloud_record(agent, cloud_args(launch, request.task.as_deref())?, &project.root, &request_hash)
        }
        (Some(_), _) => return Err(CreateRefusal::Cloud("unsupported_cloud")),
    };
    // A remote project's agent runs in the mirror (`project.root`), as the
    // window runs it; said on the record so a later change of the default
    // cannot move it (`discovery::tab_is_local`).
    if project.public.host == super::discovery::ProjectHost::Remote && agent.is_some() {
        record.extra.insert("location".into(), json!("local"));
    }
    let path = session_file(state_dir, &project.raw_id);
    let created = crate::services::workspace::create_tab_in(&path, &project.raw_id, record, Some(&request_hash))
        .map_err(CreateRefusal::Persist)?;
    let tmux_session = crate::services::workspace::tmux_of(&created.tab)
        .ok_or_else(|| CreateRefusal::Persist("the owner minted no tmux name".to_string()))?
        .to_string();
    if created.existed {
        return Ok(HeadlessCreated { tmux_session, existed: true });
    }
    launch_minted(state_dir, &path, &project.raw_id, &created.tab, launch).await?;
    Ok(HeadlessCreated { tmux_session, existed: false })
}

// ── The remaining tab requests (headless owner plan, H3) ────────────────────

/// The scope's owner-closed agent tabs as the catalog's `closed` rows: the
/// opaque id minted at close, the label, the agent and the close stamp. Only
/// the ones a reopen here could start: a remote-host tab the phone closed
/// stays closed for the window (`reopen_tab` refuses it), so "Recently
/// closed" offers it no more than the window's list does.
pub fn closed_tabs(state_dir: &Path, raw_id: &str) -> Vec<super::protocol::ClosedAgentTab> {
    let path = session_file(state_dir, raw_id);
    // project-tree-read: ok — the state-dir session file, keyed by scope id.
    let Ok(session) = storage::read_json::<crate::schema::session::TerminalSession>(&path) else {
        return Vec::new();
    };
    crate::services::workspace::closed_tabs(&session)
        .into_iter()
        .filter(|closed| !crate::services::workspace::is_one_shot(&closed.tab) && launch_options(state_dir, raw_id, &closed.tab).is_ok())
        .map(|closed| super::protocol::ClosedAgentTab {
            id: closed.id,
            label: closed.tab.label,
            agent: closed.tab.cmd,
            closed_at: closed.closed_at,
        })
        .collect()
}

/// The launch args that bring a resumable agent tab's conversation back — the
/// registry's `Resume` (`services::agent_registry`, the frontend's `RESUMABLE_AGENTS`).
/// Claude's `--resume <launch id>` is upgraded to the live id by `launch_prep`
/// as at every restart; Codex resolves its own from `<UPPER>_TAB_UID`; the
/// rest continue their latest.
pub(super) fn resume_args(cmd: &str, session_id: &str) -> Vec<String> {
    crate::services::agent_registry::resume_args_for_bin(cmd, session_id).unwrap_or_default()
}

/// `ReopenTab` with no window: the closed record comes back as a new tab
/// (`workspace::reopen_tab_in` — fresh id and tmux name, same session id)
/// on the resume args a restart would give it, started detached through
/// `launch`; a launch that fails takes it back out, as the create does.
/// `Ok(None)` when the scope has nothing to reopen.
pub async fn reopen_tab(
    state_dir: &Path,
    project: &ResolvedProject,
    closed_id: Option<&str>,
    launch: &HeadlessLaunch,
) -> Result<Option<HeadlessCreated>, CreateRefusal> {
    if project.public.kind == ScopeKind::Root {
        return Err(CreateRefusal::DesktopUnavailable);
    }
    let path = session_file(state_dir, &project.raw_id);
    // Where the closed record would run, asked before the record moves: a tab
    // that belongs on a host, in a container or in a VM stays closed for the
    // window to reopen, rather than being taken out for good by a failed launch.
    // project-tree-read: ok — the state-dir session file, keyed by scope id.
    if let Ok(session) = storage::read_json::<crate::schema::session::TerminalSession>(&path) {
        let closed = crate::services::workspace::closed_tabs(&session);
        let wanted = match closed_id {
            Some(id) => closed.iter().find(|c| c.id == id),
            None => closed.first(),
        };
        // A cloud or sign-in record an older build kept would start a second
        // cloud session (or sign-in): left closed, like a host tab.
        if wanted.is_some_and(|c| crate::services::workspace::is_one_shot(&c.tab) || launch_options(state_dir, &project.raw_id, &c.tab).is_err()) {
            return Err(CreateRefusal::NotAttachable);
        }
    }
    let Some(mut tab) = crate::services::workspace::reopen_tab_in(&path, &project.raw_id, closed_id).map_err(CreateRefusal::Persist)?
    else {
        return Ok(None);
    };
    if let Some(uid) = tab.session_id.as_deref().filter(|id| !id.is_empty()) {
        tab.extra.insert("args".into(), json!(resume_args(&tab.cmd, uid)));
    }
    let tmux_session = crate::services::workspace::tmux_of(&tab)
        .ok_or_else(|| CreateRefusal::Persist("the owner minted no tmux name".to_string()))?
        .to_string();
    launch_minted(state_dir, &path, &project.raw_id, &tab, launch).await?;
    Ok(Some(HeadlessCreated { tmux_session, existed: false }))
}

/// `Activate` of one chat of the assistant's scope with no window: a chat's
/// process (and tmux session) ends with its CLI, and a restored one has none
/// until asked for, so the owner starts the stored chat again, detached, from
/// the record's validated launch (`launch_options`, which `launch_prep`'s gate
/// turns into the pinned line; Claude resumes by its uid). The caller has
/// checked the chat is not running. Refused when the gate is closed, the tab
/// is not one of the scope's chats, or its record no longer validates.
pub async fn start_chat(
    state_dir: &Path,
    project: &ResolvedProject,
    tmux_session: &str,
    launch: &HeadlessLaunch,
) -> Result<(), CreateRefusal> {
    if project.public.kind != ScopeKind::Assistant {
        return Err(CreateRefusal::UnknownAgent);
    }
    if !super::discovery::assistant_open(state_dir) {
        return Err(CreateRefusal::Assistant("assistant_off"));
    }
    let path = session_file(state_dir, &project.raw_id);
    // project-tree-read: ok — the state-dir session file, keyed by scope id.
    let session: crate::schema::session::TerminalSession = storage::read_json(&path).map_err(|e| CreateRefusal::Persist(format!("read session: {e}")))?;
    let record = session
        .tab_layout
        .iter()
        .find(|tab| crate::services::workspace::tmux_of(tab) == Some(tmux_session))
        .ok_or(CreateRefusal::UnknownAgent)?;
    if crate::services::assistant::record_launch(record).is_none() {
        return Err(CreateRefusal::Assistant(crate::services::assistant::Refusal::Config.code()));
    }
    let options = launch_options(state_dir, &project.raw_id, record).map_err(|NotAttachable| CreateRefusal::NotAttachable)?;
    launch(options).await.map_err(CreateRefusal::LaunchFailed)
}

/// `Activate` with no window: the registry entry's `status` becomes
/// `active` under the file's lock (`storage::patch_json`), so the next
/// window restores the project open. Boxes and the root console have no
/// such status.
pub fn activate(state_dir: &Path, raw_id: &str) -> Result<(), String> {
    let path = state_dir.join("projects.json");
    storage::patch_json(&path, Vec::<serde_json::Value>::new(), |list| {
        let entry = list
            .iter_mut()
            .find(|row| row.get("id").and_then(serde_json::Value::as_str) == Some(raw_id))
            .ok_or_else(|| "project_not_found".to_string())?;
        if let Some(obj) = entry.as_object_mut() {
            obj.insert("status".into(), json!("active"));
        }
        Ok(())
    })
    .map(|_| ())
}

/// What a headless undo answered (`undoAgentClear`'s results).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UndoOutcome {
    Undone,
    NothingToUndo,
    /// The tab's session is not there to type into.
    TabNotReady,
}

/// `UndoClear` with no window, given the plan `agent_session::undo_clear_plan`
/// made: Claude's `/resume <id>` is typed into the running session through
/// the tmux runner (the composer reset, the paste, Enter — one submission,
/// never bracketed); a relaunch ends the session and starts the tab again
/// on its resume args, which its record now resolves to the cleared
/// conversation. Blocking on the runner; the caller runs it off-thread.
pub async fn apply_undo_plan(
    state_dir: &Path,
    project: &ResolvedProject,
    tab: &ResolvedTab,
    plan: Option<agent_session::UndoClearPlan>,
    runner: Arc<dyn super::scheduler::Runner>,
    launch: &HeadlessLaunch,
) -> Result<UndoOutcome, String> {
    let Some(plan) = plan else {
        return Ok(UndoOutcome::NothingToUndo);
    };
    let tmux = tab.tmux_name.clone();
    match plan {
        agent_session::UndoClearPlan::Type { command } => {
            let typed = tokio::task::spawn_blocking(move || {
                if runner.probe(&tmux).is_none() {
                    return Ok(false);
                }
                runner.deliver(&tmux, &[super::scheduler::Submission { text: command, bracketed: false }]).map(|()| true)
            })
            .await
            .map_err(|e| e.to_string())??;
            Ok(if typed { UndoOutcome::Undone } else { UndoOutcome::TabNotReady })
        }
        agent_session::UndoClearPlan::Relaunch => {
            let path = session_file(state_dir, &project.raw_id);
            // project-tree-read: ok — the state-dir session file, keyed by scope id.
            let session: crate::schema::session::TerminalSession =
                storage::read_json(&path).map_err(|e| format!("read session: {e}"))?;
            let Some(record) = session.tab_layout.iter().find(|t| crate::services::workspace::tmux_of(t) == Some(tab.tmux_name.as_str())).cloned()
            else {
                return Ok(UndoOutcome::TabNotReady);
            };
            let mut record = record;
            if let Some(uid) = record.session_id.as_deref().filter(|id| !id.is_empty()) {
                record.extra.insert("args".into(), json!(resume_args(&record.cmd, uid)));
            }
            // Before the old session is ended: a tab the phone may not launch
            // keeps running.
            let options = launch_options(state_dir, &project.raw_id, &record).map_err(|e| e.to_string())?;
            let ended = tokio::task::spawn_blocking(move || runner.kill(&tmux)).await.map_err(|e| e.to_string())?;
            ended?;
            launch(options).await?;
            Ok(UndoOutcome::Undone)
        }
    }
}

// ── Desktop images with no window ───────────────────────────────────────────

/// `DesktopImages` with no window: the same folders the desktop lists,
/// minus the clipboard (reading it needs a display connection the sidecar
/// has not).
pub fn desktop_images(state_dir: &Path) -> Vec<crate::services::desktop_images::DesktopImage> {
    let folders = crate::services::desktop_images::default_folders(state_dir);
    crate::services::desktop_images::list(&folders, std::time::SystemTime::now())
}

/// `AttachDesktopImage` with no window: copy the listed file into the
/// project's inbox. The `Err` is the wire code the phone maps to a
/// sentence; the clipboard's image needs the window.
pub fn attach_desktop_image(state_dir: &Path, root: &Path, image_id: &str) -> Result<super::protocol::MobileInboxAttachment, String> {
    use crate::services::desktop_images;
    if !desktop_images::valid_id(image_id) {
        return Err("image_not_found".into());
    }
    if image_id == desktop_images::CLIPBOARD_ID {
        return Err("desktop_unavailable".into());
    }
    let (name, bytes) = desktop_images::read_listed(&desktop_images::default_folders(state_dir), image_id).ok_or_else(|| "image_not_found".to_string())?;
    super::inbox::store(root, &name, &bytes)
        .map(|stored| super::protocol::MobileInboxAttachment { name: stored.name, reference: stored.reference, size: stored.size })
        .map_err(|error| error.code().to_string())
}

// ── Time zone ───────────────────────────────────────────────────────────────

/// `desktopTimeZone` for a process with no `Intl`: the IANA name from `TZ`,
/// `/etc/timezone`, or the `/etc/localtime` link, else `"local"` — the
/// frontend's own fallback.
pub fn local_time_zone() -> String {
    if let Some(zone) = std::env::var("TZ").ok().and_then(|tz| zone_name(&tz)) {
        return zone;
    }
    #[cfg(unix)]
    {
        if let Some(zone) = std::fs::read_to_string("/etc/timezone").ok().and_then(|text| zone_name(text.trim())) {
            return zone;
        }
        if let Some(zone) = std::fs::read_link("/etc/localtime").ok().and_then(|target| zone_from_localtime_target(&target)) {
            return zone;
        }
    }
    "local".to_string()
}

/// An IANA `Area/City` name, or nothing: a POSIX rule string (`CET-1CEST`)
/// or a `:`-prefixed path is not one the phone can show.
fn zone_name(value: &str) -> Option<String> {
    let value = value.trim().trim_start_matches(':');
    let ok = !value.is_empty()
        && value.contains('/')
        && !value.starts_with('/')
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'+'));
    ok.then(|| value.to_string())
}

/// `…/zoneinfo/Europe/Berlin` → `Europe/Berlin`.
#[cfg(any(unix, test))]
fn zone_from_localtime_target(target: &Path) -> Option<String> {
    let text = target.to_string_lossy();
    let (_, zone) = text.rsplit_once("zoneinfo/")?;
    zone_name(zone)
}

#[cfg(test)]
mod tests;
