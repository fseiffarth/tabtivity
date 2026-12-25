//! The ＋ sheet on a server: the project's worktrees and the sign-in tabs,
//! beside the shells, agents and cloud sessions `headless` already starts.

use std::collections::HashMap;

use serde_json::json;

use super::*;
use crate::schema::project::TabEntry;
use crate::services::workspace;

/// One sign-in launch of a built-in CLI: the desktop's `signInLaunch.ts`
/// table, twinned and held to it by a source scan in the tests.
pub(in super::super) struct SignIn {
    pub(in super::super) bin: &'static str,
    pub(in super::super) args: &'static [&'static str],
    pub(in super::super) env: &'static [(&'static str, &'static str)],
    pub(in super::super) exits: bool,
    /// The CLI's other way in: what the phone calls it, and its arguments.
    pub(in super::super) alternate: Option<(&'static str, &'static [&'static str])>,
}

pub(in super::super) const SIGN_IN_LAUNCHES: &[SignIn] = &[
    SignIn { bin: "claude", args: &["auth", "login", "--claudeai"], env: &[], exits: true, alternate: Some(("console", &["auth", "login", "--console"])) },
    SignIn { bin: "codex", args: &["login", "--device-auth"], env: &[], exits: true, alternate: Some(("browser", &["login"])) },
    SignIn { bin: "copilot", args: &["login", "--device-code"], env: &[], exits: true, alternate: None },
    SignIn { bin: "cursor-agent", args: &["login"], env: &[("NO_OPEN_BROWSER", "1")], exits: true, alternate: None },
    SignIn { bin: "opencode", args: &["auth", "login"], env: &[], exits: true, alternate: None },
    SignIn { bin: "amp", args: &["login"], env: &[], exits: true, alternate: None },
    SignIn { bin: "gemini", args: &[], env: &[("NO_BROWSER", "true")], exits: false, alternate: None },
];

/// `agy` 1.5.28 and later (`signInLaunch.ts`'s versioned row).
pub(in super::super) const AGY_SIGN_IN: SignIn =
    SignIn { bin: "agy", args: &["login", "--no-browser"], env: &[], exits: true, alternate: None };

fn sign_in_of(bin: &str) -> Option<&'static SignIn> {
    if bin == AGY_SIGN_IN.bin && crate::services::agent_registry::sign_in_ways().antigravity_login {
        return Some(&AGY_SIGN_IN);
    }
    SIGN_IN_LAUNCHES.iter().find(|row| row.bin == bin)
}

fn agents(state: &HostState) -> Vec<headless::AgentChoice> {
    headless::agents(&state.config.state_dir, &host_key(state), &*state.spawner.installed)
}

pub(super) async fn options(state: &HostState, raw_id: &str) -> DesktopResponse {
    let Some(project) = scope(state, raw_id) else {
        return refused("project_ineligible");
    };
    let worktrees = tabs::worktree_rows(state, &tabs::worktree_choices(&project).await);
    let agents = agents(state);
    let cloud = if project.public.kind == ScopeKind::Project && !project.pinned {
        headless::cloud_options(&agents)
    } else {
        Vec::new()
    };
    let logins = crate::commands::agents::agent_logins().await;
    let sign_in = if project.pinned {
        Vec::new()
    } else {
        agents
            .iter()
            .map(|choice| {
                let id = crate::services::agent_registry::agent_id_for_bin(choice.bin).unwrap_or(choice.bin);
                let login = logins.iter().find(|row| row.id == id);
                let keyed = login.is_some_and(|row| row.api_key || row.uses_admin_key);
                let shared = login.is_some_and(|row| row.shared);
                MobileSignInOption {
                    agent_id: choice.public.id.clone(),
                    signed_in: (shared || keyed).then(|| keyed || login.is_some_and(|row| row.signed_in)),
                    account: login.filter(|row| row.shared && row.signed_in).and_then(|row| row.account.clone()),
                    alternate: sign_in_of(choice.bin).and_then(|row| row.alternate).map(|(kind, _)| kind.to_string()),
                    api_key: keyed.then_some(true),
                    api_budget_reached: None,
                }
            })
            .collect()
    };
    DesktopResponse::LaunchOptions {
        worktrees,
        cloud,
        sign_in,
        local: None,
        api_key: Vec::new(),
        local_runtimes: Vec::new(),
    }
}

/// What a create asks for that a server does not start.
fn refusal(request: &CreateTabRequest) -> Option<&'static str> {
    if request.assistant.is_some() {
        Some("assistant_off")
    } else if request.local.is_some() || request.local_runtime.is_some() {
        Some("local_models_disabled")
    } else if request.api_key {
        Some("api_key_unavailable")
    } else if request.mode.is_some() {
        Some("unsupported_mode")
    } else if request.teleport.is_some() {
        Some("unsupported_teleport")
    } else if request.host.is_some() {
        Some("not_attachable")
    } else {
        None
    }
}

pub(super) async fn create(state: &HostState, request: &CreateTabRequest) -> DesktopResponse {
    if let Some(code) = refusal(request) {
        return refused(code);
    }
    let Some(project) = scope(state, &request.project_id) else {
        return refused("project_ineligible");
    };
    if project.public.kind == ScopeKind::Root {
        return refused("not_attachable");
    }
    if request.sign_in.is_none() && request.worktree.is_none() {
        // A shell, a plain agent or a cloud session: the route's own create.
        return refused("desktop_unavailable");
    }
    if project.pinned || project.public.kind == ScopeKind::Box && request.worktree.is_some() {
        return refused("not_attachable");
    }
    let agents = agents(state);
    let request_hash = crate::services::mobile_control::discovery::key_id(&host_key(state), "request", &[&request.idempotency_key]);
    let record = if let Some(way) = request.sign_in.as_deref() {
        // The CLI the phone picked, or the one the named tab runs.
        let bin = match &request.like_tab {
            Some(tmux) => project.tabs.iter().find(|tab| &tab.tmux_name == tmux).map(|tab| tab.cmd.clone()),
            None => agents.iter().find(|a| request.agent_id.as_deref() == Some(a.public.id.as_str())).map(|a| a.bin.to_string()),
        };
        let Some(bin) = bin else {
            return refused("unknown_agent");
        };
        let Some(label) = crate::services::agent_registry::agent_label_for_bin(&bin) else {
            return refused("unsupported_sign_in");
        };
        sign_in_record(&bin, label, way == "alternate", &project.root, &request_hash)
    } else {
        let list = tabs::worktree_choices(&project).await;
        let Some(wt) = list
            .iter()
            .find(|wt| opaque(state, "worktree", &wt.path).is_some_and(|id| Some(id.as_str()) == request.worktree.as_deref()))
        else {
            return refused("worktree_not_found");
        };
        let Some(agent) = agents.iter().find(|a| request.agent_id.as_deref() == Some(a.public.id.as_str())) else {
            return refused("unknown_agent");
        };
        let branch = if wt.branch.is_empty() { tabs::leaf(&wt.path) } else { wt.branch.clone() };
        let cwd = if wt.is_main { project.root.clone() } else { std::path::PathBuf::from(&wt.path) };
        let mut record = headless::tab_record(&CreateTabKind::Agent, Some(agent), &cwd, &request_hash);
        if !wt.is_main {
            record.label = format!("{} · {branch}", record.label);
        }
        record
    };
    let path = headless::session_file(&state.config.state_dir, &project.raw_id);
    let Ok(created) = workspace::create_tab_in(&path, &project.raw_id, record, Some(&request_hash)) else {
        return refused("persist_failed");
    };
    let Some(tmux_session) = workspace::tmux_of(&created.tab).map(str::to_string) else {
        return refused("persist_failed");
    };
    if !created.existed
        && headless::launch_minted(&state.config.state_dir, &path, &project.raw_id, &created.tab, &state.spawner.launch)
            .await
            .is_err()
    {
        return refused("launch_failed");
    }
    poke_window(state, Some(&project.raw_id), &["workspace"]);
    DesktopResponse::Created { tmux_session }
}

/// `buildSignInTabSpec`'s record: the CLI's own login command, one-shot.
fn sign_in_record(bin: &str, label: &str, alternate: bool, cwd: &std::path::Path, request_hash: &str) -> TabEntry {
    let row = sign_in_of(bin);
    let (args, env): (&[&str], &[(&str, &str)]) = match row {
        Some(row) => match row.alternate.filter(|_| alternate) {
            Some((_, args)) => (args, &[]),
            None => (row.args, row.env),
        },
        None => (&[], &[]),
    };
    let label = if row.is_some_and(|row| row.exits) { format!("Sign in · {label}") } else { label.to_string() };
    let mut extra: HashMap<String, serde_json::Value> = HashMap::new();
    extra.insert("kind".into(), json!("agent"));
    extra.insert("args".into(), json!(args));
    extra.insert("env".into(), json!(env.iter().copied().collect::<HashMap<_, _>>()));
    extra.insert("signIn".into(), json!(true));
    extra.insert("mobileRequestHash".into(), json!(request_hash));
    TabEntry {
        key: format!("headless-{}", crate::storage::uuid_v4()),
        label,
        cmd: bin.to_string(),
        cwd: cwd.to_string_lossy().into_owned(),
        session_id: None,
        extra,
    }
}
