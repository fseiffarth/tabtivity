//! A live helper's session (`docs/tab_coordination_plan.md`, section 7, step
//! 7b): what the window spawns for it, how its launch is found again by its
//! uid, and the host's books on it. Child of the request store: it reads the
//! store's own working copy, so a record is never trusted from the renderer.

use std::collections::HashMap;
use std::path::Path;

use app_core::sync::LockExt;
use serde::Serialize;

use super::{world, Flags, Helper, State};

/// The PTY id a helper's session runs under: the scope and the helper id, the
/// shape every pane's id has, so the registry and the exit teardown treat it
/// like any tab's. Its key (`h_…`) is no tab's key, so nothing in the tabs
/// store matches it.
pub fn pty_id(scope: &str, id: &str) -> String {
    format!("{scope}:{id}")
}

/// Whether `id` is the PTY id of a helper ([`pty_id`]).
pub fn is_pty_id(id: &str) -> bool {
    id.rsplit_once(':').is_some_and(|(_, key)| super::is_helper_id(key))
}

const TMUX_TOKEN: &str = "--helper-";

/// The tmux session a server daemon runs helper `id` in.
pub fn tmux_name(scope: &str, id: &str) -> String {
    format!("{}{}{TMUX_TOKEN}{}", crate::brand::TMUX_PREFIX, crate::storage::project_key(scope), id.trim_start_matches("h_"))
}

/// Whether `name` is a session [`tmux_name`] minted.
pub fn is_tmux_name(name: &str) -> bool {
    crate::services::tmux_local::is_app_local_tmux_session(name)
        && name.rsplit_once(TMUX_TOKEN).is_some_and(|(_, hex)| super::is_helper_id(&format!("h_{hex}")))
}

/// What the window spawns for a live helper, built backend-side from its own
/// record: the registry binary, the host's launch arguments, the launch uid
/// and the project folder. Never the renderer's idea of the helper. The CLI's
/// own permission mode is its own: no mode flag is ever added here.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Launch {
    pub pty_id: String,
    pub cmd: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub cwd: String,
    /// The key the pane registers its prompt input under (the helper id): the
    /// window's idle gate types the fixed notice through it.
    pub target_id: String,
}

/// The arguments that make a CLI's conversation id the launch uid, as the
/// tab menu's static table does for an ordinary tab (so the Reader finds it).
fn session_args(cli: &str, uid: &str) -> Vec<String> {
    match crate::services::agent_defaults::stem(cli) {
        "claude" | "gemini" => vec!["--session-id".to_string(), uid.to_string()],
        _ => Vec::new(),
    }
}

/// The launch of live helper `id` under `state`; `not_found` unless it is live,
/// `invalid` for a CLI that is no longer a registry agent binary.
pub fn launch(state: &Path, id: &str) -> Result<Launch, &'static str> {
    let w = world().lock_ok();
    let rec = w.records.iter().find(|r| r.state == state && r.h.id == id && r.h.state == State::Live).ok_or("not_found")?;
    let h = &rec.h;
    if !super::valid_cli_name(&h.cli) || !crate::services::agent_registry::is_agent_bin(&h.cli) {
        return Err("invalid");
    }
    let mut args = session_args(&h.cli, &h.uid);
    args.extend(h.args.iter().cloned());
    let env = HashMap::from([(crate::app_env!("TAB_UID").to_string(), h.uid.clone())]);
    Ok(Launch { pty_id: pty_id(&rec.scope, &h.id), cmd: h.cli.clone(), args, env, cwd: h.cwd.clone(), target_id: h.id.clone() })
}

/// The live helper whose launch uid is `uid`, with its scope: how the tabs lane
/// binds a helper's spawn (no saved tab holds that uid).
pub fn live_by_uid(state: &Path, uid: &str) -> Option<(String, Helper)> {
    world().lock_ok().records.iter()
        .find(|r| r.state == state && r.h.state == State::Live && r.h.uid == uid)
        .map(|r| (r.scope.clone(), r.h.clone()))
}

/// A live helper of `scope` with the host's books on it.
#[derive(Clone, Debug)]
pub struct Live {
    pub helper: Helper,
    pub flags: Flags,
}

/// The live helpers of `scope`, oldest first.
pub fn live_in(state: &Path, scope: &str) -> Vec<Live> {
    let mut live: Vec<Live> = world().lock_ok().records.iter()
        .filter(|r| r.state == state && r.scope == scope && r.h.state == State::Live)
        .map(|r| Live { helper: r.h.clone(), flags: r.flags })
        .collect();
    live.sort_by_key(|l| l.helper.requested_at);
    live
}

/// The live helpers of every scope under `state`, for the window's reconcile.
pub fn scopes_with_live(state: &Path) -> Vec<String> {
    let mut scopes: Vec<String> = world().lock_ok().records.iter()
        .filter(|r| r.state == state && r.h.state == State::Live)
        .map(|r| r.scope.clone())
        .collect();
    scopes.sort();
    scopes.dedup();
    scopes
}

/// Change the books of live helper `id`.
pub fn update_flags(state: &Path, id: &str, change: impl FnOnce(&mut Flags)) {
    if let Some(rec) = world().lock_ok().records.iter_mut().find(|r| r.state == state && r.h.id == id) {
        change(&mut rec.flags);
    }
}

/// The label of helper `id` (any state), cleaned when it was asked for: what
/// the lane shows beside its handle.
pub fn label_of(state: &Path, scope: &str, id: &str) -> Option<String> {
    world().lock_ok().records.iter()
        .find(|r| r.state == state && r.scope == scope && r.h.id == id)
        .map(|r| r.h.label.clone())
}
