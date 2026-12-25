//! The shared tab set of a scope — the workspace service (headless owner plan,
//! H1, `docs/done/headless_owner_plan.md` §2).
//!
//! What every client must see identically is a scope's ordered tabs with
//! their persisted fields (`TerminalSession::tab_layout`). Until now each
//! client wrote that back **whole** (`save_tab_layout`): two writers erased
//! each other's tabs, and one client racing itself lost four. Here the file
//! carries a version, every tab a stable `id`, and a client sends its snapshot
//! together with the version it last saw. The difference between that
//! snapshot and what the client knew at that version is the per-operation
//! change it meant — create, close, edit, reorder — and only that is applied
//! onto the current set, so a tab another client created in the meantime
//! survives, and a tab another client closed stays closed.
//!
//! The desktop and the Mobile sidecar both run this against the same file,
//! serialised by the file's advisory lock, so no single owner *process* has to
//! be alive for a write to be safe — the versioned file is the authority.
//!
//! What stays a client's own: the pane tree, the focused tab and the open
//! session list (`tab_groups`, `active_tab_index`, `open_tab_sessions`). They
//! ride in the same file for now, written by the desktop as its layout; the
//! merge never reads them.
//!
//! Bookkeeping lives in the session's `extra` (`workspaceVersion`,
//! `workspaceClosed`) and each tab's (`id`, `createdVersion`), so a file
//! written by an older build reads as version 0 and is adopted on its first
//! sync — nothing about the on-disk shape changed for anyone else.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::schema::project::TabEntry;
use crate::schema::session::TerminalSession;
use crate::services::cockpit_meta;
use crate::services::terminal_service;
use crate::storage;

/// What a whole-snapshot writer is told once a scope is versioned.
pub const OWNED_ERROR: &str =
    "this scope's tab set is held by the workspace service; save it through workspace_sync";

/// `TerminalSession.extra`: the scope's version, `0`/absent for a file no
/// revision-aware build has synced yet.
pub const VERSION_KEY: &str = "workspaceVersion";
/// `TerminalSession.extra`: `[{id, version}]` of the tabs closed most
/// recently, so a client that still carries one of them (it had not seen the
/// close) does not bring it back.
pub const CLOSED_KEY: &str = "workspaceClosed";
/// `TabEntry.extra`: the tab's stable identity across clients and restarts.
/// The persisted `key` is not one — every restore mints a fresh key.
pub const TAB_ID_KEY: &str = "id";
/// `TabEntry.extra`: the version the service first saw the tab at. A client
/// whose base is older never knew it, so its snapshot lacking the tab is not
/// a close.
pub const TAB_CREATED_KEY: &str = "createdVersion";
/// `TabEntry.extra`: the version the tab's fields last changed at. A client
/// whose base is older than it holds a stale copy of the tab, and its
/// snapshot does not overwrite what it never saw (a phone's rename lands
/// through the sidecar; the desktop's next sync keeps it).
pub const TAB_UPDATED_KEY: &str = "updatedVersion";
/// Tombstones kept per scope; the oldest fall off.
const MAX_TOMBSTONES: usize = 64;

/// The persisted tab fields the owner mints when a created tab lacks them:
/// the tmux session a PTY tab runs in (`TabEntry.tmuxSession`, the shape
/// `discovery::expected_tmux` checks) and an agent tab's schedule binding
/// (`scheduleTargetId`). Both are inert until a spawn reads them.
const TMUX_SESSION_KEY: &str = "tmuxSession";
const TMUX_ATTACH_KEY: &str = "tmuxAttach";
const SCHEDULE_TARGET_KEY: &str = "scheduleTargetId";
const KIND_KEY: &str = "kind";

/// The version a session carries (`0` = never synced).
pub fn version_of(session: &TerminalSession) -> u64 {
    session.extra.get(VERSION_KEY).and_then(Value::as_u64).unwrap_or(0)
}

/// Whether the workspace service holds this scope's tab set — from its first
/// sync on. A whole-snapshot save is refused from then on.
pub fn is_owned(session: &TerminalSession) -> bool {
    version_of(session) > 0
}

pub fn tab_id(tab: &TabEntry) -> Option<&str> {
    tab.extra.get(TAB_ID_KEY).and_then(Value::as_str).filter(|id| !id.is_empty())
}

fn created_version(tab: &TabEntry) -> u64 {
    tab.extra.get(TAB_CREATED_KEY).and_then(Value::as_u64).unwrap_or(0)
}

fn updated_version(tab: &TabEntry) -> u64 {
    tab.extra.get(TAB_UPDATED_KEY).and_then(Value::as_u64).unwrap_or(0)
}

fn extra_str<'a>(tab: &'a TabEntry, key: &str) -> Option<&'a str> {
    tab.extra.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// The tab's tmux session name, or the session it attaches to — how the
/// phone names a tab (`discovery::ResolvedTab::tmux_name`).
pub fn tmux_of(tab: &TabEntry) -> Option<&str> {
    extra_str(tab, TMUX_SESSION_KEY).or_else(|| extra_str(tab, TMUX_ATTACH_KEY))
}

/// Whether closing the tab may end its tmux session: only a session the tab
/// minted itself. An attach tab rides a session someone else started (the
/// Sessions view, possibly by hand), so its close must leave it running.
pub fn owns_tmux_session(tab: &TabEntry) -> bool {
    extra_str(tab, TMUX_ATTACH_KEY).is_none() && extra_str(tab, TMUX_SESSION_KEY).is_some()
}

fn kind_of(tab: &TabEntry) -> &str {
    extra_str(tab, KIND_KEY).unwrap_or("")
}

/// A tab whose launch must run once only: a vendor cloud session (`cloud`;
/// running `--cloud <task>` again starts a second session) or a sign-in
/// (`signIn`). Neither has a session to resume, so neither is kept for a
/// reopen or started again — the desktop's `canReopenAfterClose` rule.
pub fn is_one_shot(tab: &TabEntry) -> bool {
    ["cloud", "signIn"].iter().any(|key| tab.extra.get(*key).and_then(Value::as_bool) == Some(true))
}

// ── Owner-side minting ──────────────────────────────────────────────────────

/// Mint the tmux session name of a scope's new PTY tab:
/// `<slug>-<scope>--<shell|agent>-<uuid>`. The same shape the desktop minted
/// client-side (`lib/terminal/tmuxSession.ts::newTmuxSessionName`) and the one
/// the sidecar's catalog checks (`discovery::expected_tmux`): the scope after
/// the tmux prefix (`<slug>-`), reduced like every state-dir key, then `--`, then the kind
/// token at the front of the uuid half, so a host shared by several projects
/// can tell one project's sessions from another's.
pub fn mint_tmux_session(scope: &str, kind: &str) -> String {
    let token = if kind == "shell" { "shell" } else { "agent" };
    format!("{}{}--{token}-{}", crate::brand::TMUX_PREFIX, storage::project_key(scope), crate::storage::uuid_v4())
}

/// Give a freshly created tab what the owner mints for it: a tmux session
/// name for a PTY tab (shell, agent, local-model agent) that carries none and
/// attaches to none, and a schedule binding for an agent tab that has none.
/// A tab of another kind, or one that already carries them, is left alone.
fn mint_for_created(scope: &str, tab: &mut TabEntry) {
    let kind = kind_of(tab).to_string();
    let pty_tab = matches!(kind.as_str(), "shell" | "agent" | "local_agent");
    if !pty_tab {
        return;
    }
    // The chat assistant's scope takes no schedules (plan decision, "Call sites").
    if kind != "shell" && !storage::is_assistant_scope(scope) && extra_str(tab, SCHEDULE_TARGET_KEY).is_none() {
        tab.extra.insert(SCHEDULE_TARGET_KEY.to_string(), Value::String(crate::storage::uuid_v4()));
    }
    if tmux_of(tab).is_none() {
        tab.extra.insert(TMUX_SESSION_KEY.to_string(), Value::String(mint_tmux_session(scope, &kind)));
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Tombstone {
    id: String,
    version: u64,
}

fn tombstones(session: &TerminalSession) -> Vec<Tombstone> {
    session
        .extra
        .get(CLOSED_KEY)
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

fn set_tombstones(session: &mut TerminalSession, mut stones: Vec<Tombstone>) {
    if stones.len() > MAX_TOMBSTONES {
        stones.drain(..stones.len() - MAX_TOMBSTONES);
    }
    if stones.is_empty() {
        session.extra.remove(CLOSED_KEY);
    } else if let Ok(value) = serde_json::to_value(&stones) {
        session.extra.insert(CLOSED_KEY.to_string(), value);
    }
}

fn set_version(session: &mut TerminalSession, version: u64) {
    session.extra.insert(VERSION_KEY.to_string(), Value::from(version));
}

/// Give every tab without one a stable id, and an unversioned session version
/// 1. Returns whether anything changed. Pure; the caller writes.
pub fn adopt(session: &mut TerminalSession) -> bool {
    let mut changed = false;
    let version = version_of(session).max(1);
    let mut ids: HashSet<String> = session.tab_layout.iter().filter_map(tab_id).map(str::to_string).collect();
    for tab in session.tab_layout.iter_mut() {
        if tab_id(tab).is_none() {
            let id = fresh_id(&ids);
            ids.insert(id.clone());
            tab.extra.insert(TAB_ID_KEY.to_string(), Value::String(id));
            changed = true;
        }
        if !tab.extra.contains_key(TAB_CREATED_KEY) {
            tab.extra.insert(TAB_CREATED_KEY.to_string(), Value::from(version));
            changed = true;
        }
    }
    if version_of(session) == 0 {
        set_version(session, 1);
        changed = true;
    }
    changed
}

fn fresh_id(taken: &HashSet<String>) -> String {
    let mut id = crate::storage::uuid_v4();
    while taken.contains(&id) {
        id = crate::storage::uuid_v4();
    }
    id
}

// ── The protocol ────────────────────────────────────────────────────────────

/// A client's view of a scope: what it sends to sync, the tab set it holds at
/// `base_version` plus its own layout. Tauri payloads use the frontend's
/// camelCase keys.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientSync {
    /// The version the client last received (a snapshot or a sync answer);
    /// `0` for a client that never did.
    #[serde(default)]
    pub base_version: u64,
    pub tabs: Vec<TabEntry>,
    /// The client's pane tree; `None` leaves the stored one alone.
    #[serde(default)]
    pub groups: Option<Value>,
    /// The open agent-session list; `Some([])` clears it, `None` keeps it.
    #[serde(default)]
    pub sessions: Option<Value>,
    #[serde(default)]
    pub active_tab_index: Option<usize>,
    /// What lets an **empty** `tabs` close every tab the client knew, rather
    /// than reading as a client that had nothing loaded (see
    /// `terminal_service::write_terminal_session`).
    #[serde(default)]
    pub allow_clear: bool,
}

/// One change the merge applied, for the `workspace:patch` event.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    Created { id: String },
    Closed { id: String },
    Updated { id: String },
    Reordered,
}

/// What a sync answers: the version now on disk and the tab set as stored,
/// each tab carrying its `id` (the client learns the ids of the tabs it
/// created) under the `key` the client sent.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOutcome {
    pub version: u64,
    pub tabs: Vec<TabEntry>,
    pub ops: Vec<Op>,
    /// The client's base was behind: something else wrote in between, and
    /// its change was merged rather than applied verbatim.
    pub stale: bool,
}

/// A scope's state as a client receives it on connect.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub version: u64,
    #[serde(flatten)]
    pub session: TerminalSession,
}

/// The tab minus the service's own bookkeeping — what "changed" compares —
/// and minus the host-owned `cockpitMeta`: a client never authors it, so a
/// difference in it alone is never a client edit.
fn comparable(tab: &TabEntry) -> Value {
    let mut value = comparable_with_meta(tab);
    if let Some(obj) = value.as_object_mut() {
        obj.remove(cockpit_meta::KEY);
    }
    value
}

/// [`comparable`] including `cockpitMeta`: what a backend edit stamps
/// `updatedVersion` by, so an agent's metadata write moves the tab's version.
fn comparable_with_meta(tab: &TabEntry) -> Value {
    let mut value = serde_json::to_value(tab).unwrap_or(Value::Null);
    if let Some(obj) = value.as_object_mut() {
        obj.remove(TAB_CREATED_KEY);
        obj.remove(TAB_UPDATED_KEY);
    }
    value
}

/// Merge a client's snapshot onto `session` (already adopted), in memory.
///
/// - A client tab whose id the set holds is **kept** with the client's
///   fields — unless the held copy changed after the client's base
///   (`updatedVersion > base`): then the client's copy is older knowledge,
///   not an edit, and the held one stands.
/// - A client tab with no id, or an id the set never held, is **created** —
///   unless the id was closed after the client's base, in which case the
///   close stands. A created PTY tab lacking a tmux name is given one here
///   (`mint_for_created`).
/// - A held tab missing from the snapshot is **closed** if the client knew it
///   (`createdVersion <= base`) and **kept** if it was created after the
///   client's base, in its place next to the neighbour it had.
/// - The client's order applies to the tabs it knows.
/// - `cockpitMeta` is the host's, not the client's: a kept tab always takes
///   the held copy's (inserted or removed to match, whatever the client sent
///   and whether or not its base was stale), and a created tab has it stripped.
///
/// An empty snapshot without `allow_clear` is a client with nothing loaded:
/// nothing changes.
fn merge(scope: &str, session: &TerminalSession, client: &ClientSync) -> (Vec<TabEntry>, Vec<Op>, Vec<Tombstone>) {
    let version = version_of(session);
    let next_version = version + 1;
    let base = client.base_version;
    let current = &session.tab_layout;
    let mut stones = tombstones(session);
    if client.tabs.is_empty() && !client.allow_clear {
        return (current.clone(), Vec::new(), stones);
    }
    let current_by_id: HashMap<&str, &TabEntry> = current.iter().filter_map(|t| tab_id(t).map(|id| (id, t))).collect();
    let closed_after_base: HashSet<String> =
        stones.iter().filter(|s| s.version > base).map(|s| s.id.clone()).collect();
    let mut taken: HashSet<String> = current_by_id.keys().map(|id| id.to_string()).collect();
    for stone in &stones {
        taken.insert(stone.id.clone());
    }

    let mut result: Vec<TabEntry> = Vec::with_capacity(client.tabs.len());
    let mut ops: Vec<Op> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for tab in &client.tabs {
        let mut next = tab.clone();
        match tab_id(tab).map(str::to_string) {
            Some(id) if current_by_id.contains_key(id.as_str()) => {
                if !seen.insert(id.clone()) {
                    continue; // the client listed one tab twice
                }
                let held = current_by_id[id.as_str()];
                next.extra.insert(TAB_CREATED_KEY.to_string(), Value::from(created_version(held)));
                next.extra.insert(TAB_UPDATED_KEY.to_string(), Value::from(updated_version(held)));
                cockpit_meta::carry(&mut next, held);
                if comparable(&next) != comparable(held) {
                    if updated_version(held) > base {
                        // Changed by someone after this client last looked: the
                        // client's copy is older knowledge, not an edit.
                        result.push(held.clone());
                        continue;
                    }
                    next.extra.insert(TAB_UPDATED_KEY.to_string(), Value::from(next_version));
                    ops.push(Op::Updated { id });
                }
                result.push(next);
            }
            Some(id) if closed_after_base.contains(id.as_str()) => {
                // Closed elsewhere after this client last looked: the close wins.
                continue;
            }
            Some(id) => {
                if !seen.insert(id.clone()) {
                    continue;
                }
                // A client-minted id, or a tab this client re-opened: a create.
                taken.insert(id.clone());
                next.extra.insert(TAB_CREATED_KEY.to_string(), Value::from(next_version));
                next.extra.insert(TAB_UPDATED_KEY.to_string(), Value::from(next_version));
                cockpit_meta::strip(&mut next);
                mint_for_created(scope, &mut next);
                stones.retain(|s| s.id != id);
                ops.push(Op::Created { id });
                result.push(next);
            }
            None => {
                let id = fresh_id(&taken);
                taken.insert(id.clone());
                seen.insert(id.clone());
                next.extra.insert(TAB_ID_KEY.to_string(), Value::String(id.clone()));
                next.extra.insert(TAB_CREATED_KEY.to_string(), Value::from(next_version));
                next.extra.insert(TAB_UPDATED_KEY.to_string(), Value::from(next_version));
                cockpit_meta::strip(&mut next);
                mint_for_created(scope, &mut next);
                ops.push(Op::Created { id });
                result.push(next);
            }
        }
    }

    // Held tabs the client did not send: closed by it, or unknown to it.
    let mut inserted_after: Option<usize> = None;
    for (index, held) in current.iter().enumerate() {
        let Some(id) = tab_id(held) else { continue };
        if seen.contains(id) {
            continue;
        }
        if created_version(held) <= base {
            ops.push(Op::Closed { id: id.to_string() });
            stones.push(Tombstone { id: id.to_string(), version: next_version });
            continue;
        }
        // Created after the client's base: keep it where it was, after the
        // nearest earlier neighbour the result still holds.
        let neighbour = current[..index]
            .iter()
            .rev()
            .filter_map(tab_id)
            .find_map(|prev| result.iter().position(|t| tab_id(t) == Some(prev)));
        let at = match (neighbour, inserted_after) {
            (Some(n), _) => n + 1,
            (None, Some(last)) => last + 1,
            (None, None) => 0,
        };
        result.insert(at, held.clone());
        inserted_after = Some(at);
    }

    // Reordered: the tabs both sides hold, in a different order.
    let before: Vec<&str> = current.iter().filter_map(tab_id).filter(|id| seen.contains(*id)).collect();
    let after: Vec<&str> = result.iter().filter_map(tab_id).filter(|id| seen.contains(*id)).collect();
    if before != after {
        ops.push(Op::Reordered);
    }
    (result, ops, stones)
}

// ── File-level entry points ─────────────────────────────────────────────────

fn read_session(path: &Path) -> Result<TerminalSession, String> {
    if !path.exists() {
        return Ok(TerminalSession::default());
    }
    storage::read_json(path).map_err(|e| format!("read {}: {e}", path.display()))
}

fn write_session(path: &Path, session: &TerminalSession) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("create session dir: {e}"))?;
    }
    storage::write_json_atomic(path, session).map_err(|e| e.to_string())
}

/// Read a scope's state for a client. A file with tabs that predates the
/// service is adopted (ids, version 1) and written back; an absent or empty
/// one stays version 0, so a scope nobody ever opened grows no file.
pub fn snapshot_in(path: &Path) -> Result<Snapshot, String> {
    let _lock = storage::FileLock::exclusive(path).map_err(|e| format!("lock {}: {e}", path.display()))?;
    let mut session = read_session(path)?;
    if !session.tab_layout.is_empty() && adopt(&mut session) {
        write_session(path, &session)?;
    }
    Ok(Snapshot { version: version_of(&session), session })
}

/// Apply a client's snapshot onto the file: read, adopt, merge, write — all
/// under the file's lock, so a second process cannot interleave. Nothing is
/// written when nothing changed. `scope` is the scope id the file belongs to
/// (a project id, `box:<id>`, or `root`): what a minted tmux name carries.
pub fn sync_in(path: &Path, scope: &str, client: ClientSync) -> Result<SyncOutcome, String> {
    let _lock = storage::FileLock::exclusive(path).map_err(|e| format!("lock {}: {e}", path.display()))?;
    let mut session = read_session(path)?;
    let adopted = adopt(&mut session);
    let version = version_of(&session);
    let stale = client.base_version < version && client.base_version > 0;
    let (tabs, ops, stones) = merge(scope, &session, &client);

    let mut next_groups = session.tab_groups.clone();
    if tabs.is_empty() {
        next_groups = None;
    } else if client.groups.is_some() {
        next_groups = client.groups.clone();
    }
    let next_sessions = match &client.sessions {
        Some(s) if s.as_array().is_some_and(|a| a.is_empty()) => None,
        Some(s) => Some(s.clone()),
        None => session.open_tab_sessions.clone(),
    };
    let next_active = client.active_tab_index.unwrap_or(session.active_tab_index);
    let layout_changed = next_groups != session.tab_groups
        || next_sessions != session.open_tab_sessions
        || next_active != session.active_tab_index;

    if ops.is_empty() && !layout_changed && !adopted {
        return Ok(SyncOutcome { version, tabs: session.tab_layout, ops, stale });
    }
    session.tab_layout = tabs;
    session.tab_groups = next_groups;
    session.open_tab_sessions = next_sessions;
    session.active_tab_index = next_active;
    set_tombstones(&mut session, stones);
    // A layout-only change moves the version too: the version names the file,
    // not just the tab set, so a client can tell any write from none.
    set_version(&mut session, version + 1);
    write_session(path, &session)?;
    Ok(SyncOutcome { version: version + 1, tabs: session.tab_layout, ops, stale })
}

/// A backend-side edit of the whole session (a path rewrite, an adoption from
/// a project folder, a tab the sidecar creates): applied under the lock, ids
/// and tmux names assigned to new tabs, the version bumped, every tab the edit
/// changed stamped `updatedVersion` (so a client holding the old copy merges
/// rather than overwrites), tabs that vanished tombstoned. Returns what was
/// stored.
pub fn edit_in(
    path: &Path,
    scope: &str,
    edit: impl FnOnce(&mut TerminalSession) -> Result<(), String>,
) -> Result<TerminalSession, String> {
    edit_in_if(path, scope, |session| edit(session).map(|()| true))?
        .ok_or_else(|| "edit: nothing stored".to_string())
}

/// [`edit_in`] for an edit that may find nothing to do: `edit` answers
/// whether to write. `Ok(false)` writes nothing, moves no version and
/// answers `None`; `Ok(true)` is an [`edit_in`] and answers what was stored.
pub fn edit_in_if(
    path: &Path,
    scope: &str,
    edit: impl FnOnce(&mut TerminalSession) -> Result<bool, String>,
) -> Result<Option<TerminalSession>, String> {
    let _lock = storage::FileLock::exclusive(path).map_err(|e| format!("lock {}: {e}", path.display()))?;
    let mut session = read_session(path)?;
    adopt(&mut session);
    let version = version_of(&session);
    let before: HashMap<String, Value> = session
        .tab_layout
        .iter()
        .filter_map(|t| tab_id(t).map(|id| (id.to_string(), comparable_with_meta(t))))
        .collect();
    if !edit(&mut session)? {
        return Ok(None);
    }
    let mut ids: HashSet<String> = session.tab_layout.iter().filter_map(tab_id).map(str::to_string).collect();
    for tab in session.tab_layout.iter_mut() {
        match tab_id(tab).map(str::to_string) {
            None => {
                let id = fresh_id(&ids);
                ids.insert(id.clone());
                tab.extra.insert(TAB_ID_KEY.to_string(), Value::String(id));
                tab.extra.insert(TAB_CREATED_KEY.to_string(), Value::from(version + 1));
                tab.extra.insert(TAB_UPDATED_KEY.to_string(), Value::from(version + 1));
                mint_for_created(scope, tab);
            }
            Some(id) => {
                if !tab.extra.contains_key(TAB_CREATED_KEY) {
                    tab.extra.insert(TAB_CREATED_KEY.to_string(), Value::from(version + 1));
                }
                // A field the edit changed: stamped, so a client holding the
                // old copy does not write it back.
                if before.get(&id).is_none_or(|was| *was != comparable_with_meta(tab)) {
                    tab.extra.insert(TAB_UPDATED_KEY.to_string(), Value::from(version + 1));
                }
            }
        }
    }
    let mut stones = tombstones(&session);
    for id in before.keys().filter(|id| !ids.contains(*id)) {
        stones.push(Tombstone { id: id.clone(), version: version + 1 });
    }
    set_tombstones(&mut session, stones);
    set_version(&mut session, version + 1);
    write_session(path, &session)?;
    Ok(Some(session))
}

/// What the sidecar's headless create answers with: the tab as stored, with
/// its owner-minted `id` and tmux name, and whether it was already there — a
/// repeat of the same request (`mobileRequestHash`) opens nothing twice.
#[derive(Debug, Clone)]
pub struct CreatedTab {
    pub tab: TabEntry,
    pub existed: bool,
}

/// Append `tab` to the scope's set (owner-side create, headless owner plan
/// H1b): the tab gets its id, its tmux name and — for an agent — its schedule
/// binding from the owner, and the version moves so a window that opens
/// later merges it in rather than overwriting it. When a tab already carries
/// `request_hash` under `mobileRequestHash`, that tab is answered instead and
/// nothing is written: the phone retries a create until it sees the tab.
pub fn create_tab_in(path: &Path, scope: &str, mut tab: TabEntry, request_hash: Option<&str>) -> Result<CreatedTab, String> {
    // A new tab carries no agent metadata, whoever built the record.
    cockpit_meta::strip(&mut tab);
    // The closure runs under the lock, so the check and the append are one
    // step; a hit writes nothing and is answered below.
    let mut found: Option<TabEntry> = None;
    let stored = edit_in_if(path, scope, |session| {
        if let Some(hash) = request_hash {
            if let Some(existing) = session.tab_layout.iter().find(|t| extra_str(t, "mobileRequestHash") == Some(hash)) {
                found = Some(existing.clone());
                return Ok(false);
            }
        }
        session.tab_layout.push(tab);
        Ok(true)
    })?;
    match stored {
        None => found.map(|tab| CreatedTab { tab, existed: true }).ok_or_else(|| "create: tab not stored".to_string()),
        Some(stored) => {
            let tab = stored.tab_layout.last().cloned().ok_or_else(|| "create: tab not stored".to_string())?;
            Ok(CreatedTab { tab, existed: false })
        }
    }
}

// ── The phone's tab operations (headless owner plan, H3) ────────────────────
//
// What the sidecar applies to the file when no window is open to apply it
// to a store: named by tmux session, as every mobile tab request is. Each is
// one [`edit_in`], so the version moves and a client holding the old copy
// merges rather than overwrites (`updatedVersion`).

/// What a tab operation is told when the tab is not in the set.
pub const TAB_NOT_FOUND: &str = "tab_not_found";
/// `TerminalSession.extra`: the agent tabs closed with no window open, newest
/// first, for the phone's "Recently closed" row and a headless reopen
/// (`[{ id, closedAt, tab }]`, at most [`MAX_CLOSED_TABS`]). The window keeps
/// its own closed list in memory; this is the owner's.
pub const CLOSED_TABS_KEY: &str = "workspaceClosedTabs";
/// Closed agent tabs kept per scope — the window keeps ten too.
const MAX_CLOSED_TABS: usize = 10;

/// One closed agent tab as the owner remembers it for a reopen: an opaque id
/// minted at close (never the session id), when it closed (ms since the
/// epoch), and the record itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedTab {
    pub id: String,
    pub closed_at: u64,
    pub tab: TabEntry,
}

/// The scope's owner-closed agent tabs, newest first.
pub fn closed_tabs(session: &TerminalSession) -> Vec<ClosedTab> {
    session
        .extra
        .get(CLOSED_TABS_KEY)
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default()
}

pub(crate) fn set_closed_tabs(session: &mut TerminalSession, closed: Vec<ClosedTab>) {
    if closed.is_empty() {
        session.extra.remove(CLOSED_TABS_KEY);
    } else {
        session.extra.insert(CLOSED_TABS_KEY.to_string(), serde_json::to_value(closed).unwrap_or(Value::Null));
    }
}

/// The opaque id a closed tab is reopened by: 32 hex characters, never the
/// session id (the phone echoes it back, bounded by the host's id check).
fn closed_id() -> String {
    let mut bytes = [0u8; 16];
    let _ = getrandom::fill(&mut bytes);
    crate::digest::hex(&bytes)
}

fn edit_tab_in(
    path: &Path,
    scope: &str,
    tmux: &str,
    edit: impl FnOnce(&mut TerminalSession, usize) -> Result<(), String>,
) -> Result<TerminalSession, String> {
    edit_tab_in_if(path, scope, tmux, |session, index| edit(session, index).map(|()| true))?
        .ok_or_else(|| "edit: nothing stored".to_string())
}

/// [`edit_tab_in`] through [`edit_in_if`]: `edit` answers whether to write.
fn edit_tab_in_if(
    path: &Path,
    scope: &str,
    tmux: &str,
    edit: impl FnOnce(&mut TerminalSession, usize) -> Result<bool, String>,
) -> Result<Option<TerminalSession>, String> {
    edit_in_if(path, scope, |session| {
        let index = session
            .tab_layout
            .iter()
            .position(|t| tmux_of(t) == Some(tmux))
            .ok_or_else(|| TAB_NOT_FOUND.to_string())?;
        edit(session, index)
    })
}

/// The label accepted by both the phone and the cockpit MCP. Display text only.
pub fn clean_tab_label(raw: &str) -> Option<String> {
    let label = raw.trim();
    (!label.is_empty()
        && label.chars().count() <= super::mobile_control::protocol::MAX_TAB_LABEL
        && !label.chars().any(char::is_control)
        && super::root_mcp_mail::strip_invisible(label) == label)
        .then(|| label.to_string())
}

/// Rename one saved identity without changing any other tab fields but what
/// `stamp` adds to the renamed record (the cockpit's note of who named it).
/// The check runs inside the workspace lock; a no-op does not advance the
/// version and runs no stamp.
pub fn rename_tab_id_in(
    path: &Path, scope: &str, id: &str, label: &str, expected: Option<&str>,
    check: impl FnOnce() -> Result<(), String>, stamp: impl FnOnce(&mut TabEntry),
) -> Result<(bool, u64), String> {
    let mut version = 0;
    let stored = edit_in_if(path, scope, |session| {
        check()?;
        version = version_of(session);
        let tab = session.tab_layout.iter_mut().find(|t| tab_id(t) == Some(id))
            .ok_or_else(|| TAB_NOT_FOUND.to_string())?;
        if expected.is_some_and(|old| old != tab.label) { return Err("conflict".into()); }
        if tab.label == label { return Ok(false); }
        tab.label = label.to_string();
        stamp(tab);
        Ok(true)
    })?;
    Ok(match stored {
        Some(session) => (true, version_of(&session)),
        None => (false, version),
    })
}

/// One saved tab by stable id, read under the shared lock. `check` runs inside
/// it (revocation); an absent file or id is [`TAB_NOT_FOUND`]. Writes nothing.
pub fn read_tab_in(path: &Path, id: &str, check: impl FnOnce() -> Result<(), String>) -> Result<TabEntry, String> {
    if !path.exists() {
        check()?;
        return Err(TAB_NOT_FOUND.to_string());
    }
    let _lock = storage::FileLock::shared(path).map_err(|e| format!("lock {}: {e}", path.display()))?;
    check()?;
    read_session(path)?
        .tab_layout
        .into_iter()
        .find(|t| tab_id(t) == Some(id))
        .ok_or_else(|| TAB_NOT_FOUND.to_string())
}

/// Rename the tab behind `tmux`. `label` is already cleaned by the caller.
pub fn rename_tab_in(path: &Path, scope: &str, tmux: &str, label: &str) -> Result<TerminalSession, String> {
    edit_tab_in(path, scope, tmux, |session, i| {
        session.tab_layout[i].label = label.to_string();
        Ok(())
    })
}

/// Colour the tab behind `tmux` with a palette id, or clear it with `None`.
pub fn color_tab_in(path: &Path, scope: &str, tmux: &str, color: Option<&str>) -> Result<TerminalSession, String> {
    edit_tab_in(path, scope, tmux, |session, i| {
        match color {
            Some(color) => {
                session.tab_layout[i].extra.insert("color".to_string(), Value::String(color.to_string()));
            }
            None => {
                session.tab_layout[i].extra.remove("color");
            }
        }
        Ok(())
    })
}

/// The `tabKeys` of every pane (group node) of a saved pane tree
/// (`tab_groups`), left to right.
fn pane_keys_mut<'a>(node: &'a mut Value, out: &mut Vec<&'a mut Vec<Value>>) {
    let Some(obj) = node.as_object_mut() else { return };
    if obj.get("type").and_then(Value::as_str) == Some("group") {
        if let Some(Value::Array(keys)) = obj.get_mut("tabKeys") {
            out.push(keys);
        }
        return;
    }
    if let Some(Value::Array(children)) = obj.get_mut("children") {
        for child in children {
            pane_keys_mut(child, out);
        }
    }
}

/// Move the tab behind `tmux` next to the one behind `anchor`, before or
/// after it. A refused move (no anchor) changes nothing.
///
/// The shared order is the saved pane tree's, left to right (a window saves
/// its tabs in that order and restores from the tree), so the tree moves
/// with it: a window that restores later, or that takes this move into its
/// panes (`followSharedOrder`), shows it rather than sending its own older
/// order back. A tab the tree does not place is placed first where a restore
/// puts it — the end of the first pane, in set order. A move between two
/// panes has no slot to land in, as in the window's own reorder, and leaves
/// everything as it is.
pub fn reorder_tab_in(path: &Path, scope: &str, tmux: &str, anchor: &str, after: bool) -> Result<TerminalSession, String> {
    let place = |keys: &mut Vec<Value>, key: &str, anchor_key: &str| {
        let Some(from) = keys.iter().position(|k| k.as_str() == Some(key)) else { return };
        let moved = keys.remove(from);
        if let Some(at) = keys.iter().position(|k| k.as_str() == Some(anchor_key)) {
            keys.insert(if after { at + 1 } else { at }, moved);
        }
    };
    let edited = edit_tab_in_if(path, scope, tmux, |session, i| {
        let key = session.tab_layout[i].key.clone();
        let anchor_key = session
            .tab_layout
            .iter()
            .enumerate()
            .find(|(j, t)| *j != i && tmux_of(t) == Some(anchor))
            .map(|(_, t)| t.key.clone())
            .ok_or_else(|| TAB_NOT_FOUND.to_string())?;
        if let Some(tree) = session.tab_groups.as_mut() {
            let mut panes = Vec::new();
            pane_keys_mut(tree, &mut panes);
            if !panes.is_empty() {
                let mut placed: HashSet<String> = panes.iter().flat_map(|p| p.iter().filter_map(Value::as_str).map(str::to_string)).collect();
                for tab in &session.tab_layout {
                    if placed.insert(tab.key.clone()) {
                        panes[0].push(Value::String(tab.key.clone()));
                    }
                }
                let pane_of = |k: &str| panes.iter().position(|p| p.iter().any(|v| v.as_str() == Some(k)));
                let (from, to) = (pane_of(&key), pane_of(&anchor_key));
                if from != to {
                    return Ok(false);
                }
                if let Some(pane) = from {
                    place(panes[pane], &key, &anchor_key);
                }
            }
        }
        let tab = session.tab_layout.remove(i);
        let at = session
            .tab_layout
            .iter()
            .position(|t| tmux_of(t) == Some(anchor))
            .ok_or_else(|| TAB_NOT_FOUND.to_string())?;
        session.tab_layout.insert(if after { at + 1 } else { at }, tab);
        Ok(true)
    })?;
    match edited {
        Some(stored) => Ok(stored),
        None => read_session(path),
    }
}

/// Take the tab behind `tmux` out of the set and hand it back, so the caller
/// can end the session behind it (the desktop's own × ends a local session
/// the tab minted). An agent tab joins the scope's closed list, under a fresh
/// opaque id, for a reopen — not a one-shot one ([`is_one_shot`]). `now_ms`
/// is the close stamp.
pub fn close_tab_in(path: &Path, scope: &str, tmux: &str, now_ms: u64) -> Result<TabEntry, String> {
    let mut removed: Option<TabEntry> = None;
    edit_tab_in(path, scope, tmux, |session, i| {
        let tab = session.tab_layout.remove(i);
        if matches!(kind_of(&tab), "agent" | "local_agent") && !is_one_shot(&tab) {
            let mut closed = closed_tabs(session);
            closed.insert(0, ClosedTab { id: closed_id(), closed_at: now_ms, tab: tab.clone() });
            closed.truncate(MAX_CLOSED_TABS);
            set_closed_tabs(session, closed);
        }
        removed = Some(tab);
        Ok(())
    })?;
    removed.ok_or_else(|| TAB_NOT_FOUND.to_string())
}

/// Put a closed agent tab back — the newest, or the one `closed_id` names —
/// at the end of the set, as a **new** tab: a fresh id (the old one is
/// tombstoned, and a window whose base predates the close would otherwise
/// read its own stale snapshot as closing it again) and a fresh tmux name
/// (the close ended the old session). `Ok(None)` when there is nothing to
/// reopen. The record keeps its `sessionId`, so the launch resumes the
/// conversation.
pub fn reopen_tab_in(path: &Path, scope: &str, closed_id: Option<&str>) -> Result<Option<TabEntry>, String> {
    let stored = edit_in_if(path, scope, |session| {
        let mut closed = closed_tabs(session);
        let index = match closed_id {
            Some(id) => closed.iter().position(|c| c.id == id),
            None => (!closed.is_empty()).then_some(0),
        };
        let Some(index) = index else {
            return Ok(false);
        };
        let mut tab = closed.remove(index).tab;
        set_closed_tabs(session, closed);
        for key in [TAB_ID_KEY, TAB_CREATED_KEY, TAB_UPDATED_KEY, TMUX_SESSION_KEY, "mobileRequestHash", "launchedAt"] {
            tab.extra.remove(key);
        }
        // A new identity: the old spawn's activity and blocker are not its
        // own and its progress is a past report (the handoff, results and
        // verification stay, as historical notes).
        cockpit_meta::drop_transient(&mut tab);
        tab.key = format!("headless-{}", crate::storage::uuid_v4());
        session.tab_layout.push(tab);
        Ok(true)
    })?;
    Ok(stored.and_then(|stored| stored.tab_layout.last().cloned()))
}

/// Bump the version of a session held as raw JSON (the path rewrite keeps
/// fields this build does not model). A no-op for an unversioned file.
pub fn bump_raw_version(session: &mut Value) {
    if let Some(version) = session.get(VERSION_KEY).and_then(Value::as_u64) {
        session[VERSION_KEY] = Value::from(version + 1);
    }
}

// ── Project-keyed wrappers ──────────────────────────────────────────────────

/// [`snapshot_in`] for a project scope, sanitized like every load.
pub fn snapshot(project_id: &str) -> Result<Snapshot, String> {
    let mut snapshot = snapshot_in(&terminal_service::state_session_path(project_id))?;
    terminal_service::sanitize_loaded_layout(&mut snapshot.session.tab_layout);
    terminal_service::sanitize_scope_layout(project_id, &mut snapshot.session.tab_layout, &storage::state_dir());
    Ok(snapshot)
}

/// [`sync_in`] for a project scope, then the state-dir write's companions:
/// stale host-bound markers pruned and the project-tree export copy refreshed
/// (`terminal_service::store_state_session`).
pub fn sync(project_id: &str, local_file: &str, mut client: ClientSync) -> Result<SyncOutcome, String> {
    let path = terminal_service::state_session_path(project_id);
    // What a client sends for the chat assistant's scope is cut down to
    // validated chats before the merge; it has no project folder to copy to.
    terminal_service::sanitize_scope_layout(project_id, &mut client.tabs, &storage::state_dir());
    let outcome = sync_in(&path, project_id, client)?;
    if !outcome.ops.is_empty() {
        terminal_service::after_state_session_write(project_id, local_file);
    }
    Ok(outcome)
}

/// [`edit_in`] for a project scope, with the same companions as [`sync`].
pub fn edit(
    project_id: &str,
    local_file: &str,
    edit: impl FnOnce(&mut TerminalSession) -> Result<(), String>,
) -> Result<TerminalSession, String> {
    let session = edit_in(&terminal_service::state_session_path(project_id), project_id, edit)?;
    terminal_service::after_state_session_write(project_id, local_file);
    Ok(session)
}

#[cfg(test)]
mod tests;
