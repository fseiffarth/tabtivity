//! The tab requests a server answers itself: archive and restore, the
//! earlier chats of a tab's folder, and the move between worktrees.
// A refusal is the answer itself, carried as the `Err` of a lookup.
#![allow(clippy::result_large_err)]

use serde_json::json;

use super::*;
use crate::schema::project::TabEntry;
use crate::schema::session::TerminalSession;
use crate::services::{agent_chats, tab_archive, workspace};

fn record_of(state: &HostState, raw_id: &str, tmux: &str) -> Option<TabEntry> {
    let path = headless::session_file(&state.config.state_dir, raw_id);
    // project-tree-read: ok — the state-dir session file, keyed by scope id.
    let session: TerminalSession = crate::storage::read_json(&path).ok()?;
    session.tab_layout.into_iter().find(|tab| workspace::tmux_of(tab) == Some(tmux))
}

async fn end_session(state: &HostState, tmux: &str) {
    let (runner, name) = (state.runner.clone(), tmux.to_string());
    let ended = tokio::task::spawn_blocking(move || runner.kill(&name)).await;
    if let Ok(Err(error)) = ended {
        eprintln!("mobile: a tab's session did not end: {error}");
    }
    crate::services::root_mcp::revoke_tab(&format!("{}{tmux}", headless::LAUNCH_ID_PREFIX));
}

/// What the desktop's `canArchiveTab` keeps: a tab a restart would bring
/// back, never a sign-in, cloud or login one.
fn archivable(tab: &TabEntry) -> bool {
    let flag = |key: &str| tab.extra.get(key).is_some_and(|v| !v.is_null() && v != &json!(false));
    !workspace::is_one_shot(tab) && !["hostSession", "signIn", "cloud", "login"].iter().any(|key| flag(key))
}

pub(super) async fn archive(state: &HostState, raw_id: &str, tmux: &str) -> DesktopResponse {
    let Some(record) = record_of(state, raw_id, tmux) else {
        return refused("tab_not_found");
    };
    if crate::storage::is_assistant_scope(raw_id) || !archivable(&record) {
        return refused("not_archivable");
    }
    let mut kept = record.clone();
    for key in ["id", "mobileRequestHash", "tmuxSession"] {
        kept.extra.remove(key);
    }
    let archive = tab_archive::archive_path_in(&state.config.state_dir, raw_id);
    if tab_archive::add_at(&archive, vec![kept], crate::clock::now_ms()).is_err() {
        return refused("archive_failed");
    }
    let path = headless::session_file(&state.config.state_dir, raw_id);
    if workspace::close_tab_in(&path, raw_id, tmux, crate::clock::now_ms()).is_err() {
        return refused("archive_failed");
    }
    // An archived tab is in the archive, not also under "Recently closed".
    let _ = workspace::edit_in(&path, raw_id, |session| {
        let mut closed = workspace::closed_tabs(session);
        closed.retain(|entry| workspace::tmux_of(&entry.tab) != Some(tmux));
        workspace::set_closed_tabs(session, closed);
        Ok(())
    });
    end_session(state, tmux).await;
    catalog_stale(state);
    DesktopResponse::Closed
}

pub(super) async fn restore(state: &HostState, raw_id: &str, archive_id: &str) -> DesktopResponse {
    let archive = tab_archive::archive_path_in(&state.config.state_dir, raw_id);
    let taken = match tab_archive::take_at(&archive, archive_id) {
        Ok(Some(taken)) => taken,
        Ok(None) => return refused("nothing_to_restore"),
        Err(_) => return refused("restore_failed"),
    };
    let original = taken.tab.clone();
    let mut record = taken.tab;
    crate::services::terminal_service::sanitize_loaded_layout(std::slice::from_mut(&mut record));
    let put_back = |code: &str| {
        let _ = tab_archive::add_at(&archive, vec![original.clone()], taken.archived_at);
        refused(code)
    };
    let path = headless::session_file(&state.config.state_dir, raw_id);
    // A conversation already open in another tab is not opened twice.
    if let Some(uid) = record.session_id.as_deref().filter(|id| !id.is_empty()) {
        // project-tree-read: ok — the state-dir session file, keyed by scope id.
        let open = crate::storage::read_json::<TerminalSession>(&path).unwrap_or_default();
        if open.tab_layout.iter().any(|tab| tab.session_id.as_deref() == Some(uid) && tab.cmd == record.cmd) {
            return DesktopResponse::Activated;
        }
        let args = headless::resume_args(&record.cmd, uid);
        record.extra.insert("args".into(), json!(args));
    }
    record.key = format!("headless-{}", crate::storage::uuid_v4());
    record.extra.remove("launchedAt");
    if headless::launch_options(&state.config.state_dir, raw_id, &record).is_err() {
        return put_back("not_attachable");
    }
    let Ok(created) = workspace::create_tab_in(&path, raw_id, record, None) else {
        return put_back("restore_failed");
    };
    let Some(tmux) = workspace::tmux_of(&created.tab).map(str::to_string) else {
        return put_back("restore_failed");
    };
    if headless::launch_minted(&state.config.state_dir, &path, raw_id, &created.tab, &state.spawner.launch).await.is_err() {
        return put_back("restore_failed");
    }
    catalog_stale(state);
    DesktopResponse::Created { tmux_session: tmux }
}

// ── Earlier chats ───────────────────────────────────────────────────────────

/// The tab a resume sheet is for: a local agent tab of a CLI that lists its
/// chats, with a session of its own.
fn chats_tab(state: &HostState, raw_id: &str, tmux: &str) -> Result<(ResolvedProject, ResolvedTab, String), DesktopResponse> {
    let Some((project, tab)) = scope_tab(state, raw_id, tmux) else {
        return Err(refused("tab_not_found"));
    };
    if tab.place.on_host() {
        return Err(refused("remote_tab"));
    }
    match tab.session_id.clone().filter(|id| !id.is_empty()) {
        Some(uid) if tab.public.kind == "agent" => Ok((project, tab, uid)),
        _ => Err(refused("chats_unsupported")),
    }
}

async fn list_chats(raw_id: &str, tab: &ResolvedTab, uid: &str, offset: usize) -> agent_chats::ChatList {
    let (cmd, project, dir, uid) = (tab.cmd.clone(), raw_id.to_string(), tab.cwd.clone(), uid.to_string());
    tokio::task::spawn_blocking(move || {
        agent_chats::list_chats(&cmd, Some(&project), Some(&dir), &uid, offset, agent_chats::PAGE)
    })
    .await
    .unwrap_or_default()
}

/// The opaque id of one chat of one tab (`lib/mobileChats` `chatIdValue`).
fn chat_token(state: &HostState, uid: &str, chat: &str) -> Option<String> {
    opaque(state, "chat", &format!("{uid}\n{chat}"))
}

pub(super) async fn chats(state: &HostState, raw_id: &str, tmux: &str, offset: usize) -> DesktopResponse {
    let (_, tab, uid) = match chats_tab(state, raw_id, tmux) {
        Ok(found) => found,
        Err(refusal) => return refusal,
    };
    let page = list_chats(raw_id, &tab, &uid, offset).await;
    let chats = page
        .chats
        .into_iter()
        .filter_map(|chat| {
            Some(MobileChat {
                id: chat_token(state, &uid, &chat.id)?,
                title: chat.title,
                last: chat.last,
                started: chat.started,
                updated: chat.updated,
                current: chat.current,
            })
        })
        .collect();
    DesktopResponse::TabChats { supported: page.supported, chats, next: page.next }
}

/// Pages a pick or a `/resume <words>` is looked for in, as the window reads.
const FIND_PAGES: usize = 4;

/// Whether `words` name `chat`: every word in its first or last prompt.
fn chat_matches(chat: &agent_chats::StoredChat, words: &[String]) -> bool {
    let text = format!("{}\n{}", chat.title, chat.last.as_deref().unwrap_or_default()).to_lowercase();
    !words.is_empty() && words.iter().all(|word| text.contains(word))
}

/// The one chat a pick's id or the typed words name, else the refusal.
fn pick_chat(
    chats: &[agent_chats::StoredChat],
    token: Option<&str>,
    query: Option<&str>,
    token_of: impl Fn(&str) -> Option<String>,
) -> Result<agent_chats::StoredChat, &'static str> {
    if let Some(token) = token {
        return chats.iter().find(|chat| token_of(&chat.id).as_deref() == Some(token)).cloned().ok_or("chat_not_found");
    }
    let query = query.unwrap_or_default().trim().to_lowercase();
    if let Some(exact) = chats.iter().find(|chat| chat.id.to_lowercase() == query) {
        return Ok(exact.clone());
    }
    let words: Vec<String> = query.split_whitespace().map(str::to_string).collect();
    let mut found = chats.iter().filter(|chat| chat_matches(chat, &words));
    match (found.next(), found.next()) {
        (Some(one), None) => Ok(one.clone()),
        (Some(_), Some(_)) => Err("chat_ambiguous"),
        _ => Err("chat_not_found"),
    }
}

/// Whether the agent is at work or waiting for an answer.
fn busy(state: &HostState, raw_id: &str, uid: &str) -> bool {
    use crate::services::agent_turn::TurnState;
    matches!(
        headless::turn_record(&state.config.state_dir, raw_id, uid),
        Some((TurnState::Working | TurnState::Decision, _))
    )
}

pub(super) async fn resume(
    state: &HostState,
    raw_id: &str,
    tmux: &str,
    token: Option<&str>,
    query: Option<&str>,
) -> DesktopResponse {
    let (project, tab, uid) = match chats_tab(state, raw_id, tmux) {
        Ok(found) => found,
        Err(refusal) => return refusal,
    };
    if busy(state, raw_id, &uid) {
        return refused("tab_busy");
    }
    let mut read = Vec::new();
    let mut offset = Some(0);
    for _ in 0..FIND_PAGES {
        let Some(at) = offset else { break };
        let page = list_chats(raw_id, &tab, &uid, at).await;
        if !page.supported {
            return refused("chats_unsupported");
        }
        read.extend(page.chats);
        offset = page.next;
    }
    let target = match pick_chat(&read, token, query, |chat| chat_token(state, &uid, chat)) {
        Ok(target) => target,
        Err(code) => return refused(code),
    };
    if target.current {
        return refused("chat_current");
    }
    let plan = {
        let (cmd, project_id, dir, uid, chat) = (tab.cmd.clone(), raw_id.to_string(), tab.cwd.clone(), uid.clone(), target.id);
        tokio::task::spawn_blocking(move || {
            agent_chats::is_folder_chat(&cmd, Some(&project_id), Some(&dir), &uid, &chat).then_some(())?;
            crate::services::agent_session::resume_chat_plan(&cmd, Some(&project_id), &uid, &chat)
        })
        .await
        .ok()
        .flatten()
    };
    if plan.is_none() {
        return refused("chat_not_found");
    }
    let applied = headless::apply_undo_plan(
        &state.config.state_dir,
        &project,
        &tab,
        plan,
        state.runner.clone(),
        &state.spawner.launch,
    )
    .await;
    match applied {
        Ok(headless::UndoOutcome::Undone) => DesktopResponse::Seen,
        _ => refused("tab_not_ready"),
    }
}

// ── Worktrees ───────────────────────────────────────────────────────────────

/// A scope's linked worktrees an agent may run in, main first, empty when
/// there is no linked one (`agentSwitchChoices`).
pub(super) async fn worktree_choices(project: &ResolvedProject) -> Vec<crate::services::git_worktrees::Worktree> {
    if project.public.kind != ScopeKind::Project || project.pinned || !project.folder {
        return Vec::new();
    }
    let dir = project.root.to_string_lossy().into_owned();
    let list = crate::commands::git::git_worktree_list(dir.clone(), Some("mirror".into()), None).await.unwrap_or_default();
    let worktrees = project.root.join(format!(".{}", crate::brand::SLUG)).join("worktrees");
    let usable: Vec<_> = list
        .into_iter()
        .filter(|wt| !wt.is_bare && !wt.is_prunable)
        .filter(|wt| {
            let path = std::path::Path::new(&wt.path);
            let Ok(path) = path.canonicalize() else { return false };
            if wt.is_main {
                project.root.canonicalize().is_ok_and(|root| root == path)
            } else {
                worktrees.canonicalize().is_ok_and(|dir| path.parent() == Some(dir.as_path()))
            }
        })
        .collect();
    if usable.iter().any(|wt| !wt.is_main) { usable } else { Vec::new() }
}

/// `worktree_choices` under the phone's opaque ids, as its rows.
pub(super) fn worktree_rows(
    state: &HostState,
    list: &[crate::services::git_worktrees::Worktree],
) -> Vec<MobileWorktree> {
    list.iter()
        .filter_map(|wt| {
            Some(MobileWorktree {
                id: opaque(state, "worktree", &wt.path)?,
                label: if wt.is_main { String::new() } else { leaf(&wt.path) },
                branch: (!wt.branch.is_empty()).then(|| wt.branch.clone()),
                main: wt.is_main,
            })
        })
        .collect()
}

pub(super) fn leaf(path: &str) -> String {
    std::path::Path::new(path).file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

fn same_dir(a: &str, b: &str) -> bool {
    let canonical = |path: &str| std::path::Path::new(path).canonicalize().ok();
    canonical(a).is_some() && canonical(a) == canonical(b)
}

async fn movable(
    state: &HostState,
    raw_id: &str,
    tmux: &str,
) -> Result<(ResolvedProject, ResolvedTab, Vec<crate::services::git_worktrees::Worktree>), DesktopResponse> {
    let Some((project, tab)) = scope_tab(state, raw_id, tmux) else {
        return Err(refused("tab_not_found"));
    };
    if !tab.public.worktree_movable || tab.place.on_host() {
        return Err(refused("not_movable"));
    }
    let list = worktree_choices(&project).await;
    Ok((project, tab, list))
}

pub(super) async fn worktrees(state: &HostState, raw_id: &str, tmux: &str) -> DesktopResponse {
    let (_, tab, list) = match movable(state, raw_id, tmux).await {
        Ok(found) => found,
        Err(refusal) => return refusal,
    };
    let current = list.iter().find(|wt| same_dir(&wt.path, &tab.cwd)).and_then(|wt| opaque(state, "worktree", &wt.path));
    DesktopResponse::TabWorktrees {
        worktrees: worktree_rows(state, &list),
        current,
        carries: crate::services::agent_relocate::carries(&tab.cmd),
    }
}

pub(super) async fn move_worktree(state: &HostState, raw_id: &str, tmux: &str, wanted: &str) -> DesktopResponse {
    let (_, tab, list) = match movable(state, raw_id, tmux).await {
        Ok(found) => found,
        Err(refusal) => return refusal,
    };
    let Some(to) = list.iter().find(|wt| opaque(state, "worktree", &wt.path).as_deref() == Some(wanted)) else {
        return refused("worktree_not_found");
    };
    if same_dir(&to.path, &tab.cwd) {
        return DesktopResponse::WorktreeMoved { moved: "carried".into() };
    }
    let uid = tab.session_id.clone().unwrap_or_default();
    if busy(state, raw_id, &uid) {
        return refused("tab_busy");
    }
    let Some(record) = record_of(state, raw_id, tmux) else {
        return refused("tab_not_found");
    };
    let relaunched = |cwd: &str| {
        let mut next = record.clone();
        next.cwd = cwd.to_string();
        if let Some(uid) = next.session_id.as_deref().filter(|id| !id.is_empty()) {
            let args = headless::resume_args(&next.cmd, uid);
            next.extra.insert("args".into(), json!(args));
        }
        headless::launch_options(&state.config.state_dir, raw_id, &next)
    };
    // Before the old session ends: a tab the phone may not launch keeps running.
    if relaunched(&to.path).is_err() {
        return refused("not_movable");
    }
    end_session(state, tmux).await;
    let moved = {
        let (cmd, project, uid, from, dest) =
            (tab.cmd.clone(), raw_id.to_string(), uid, tab.cwd.clone(), to.path.clone());
        tokio::task::spawn_blocking(move || crate::services::agent_relocate::move_session(&cmd, &project, &uid, &from, &dest))
            .await
            .map_err(|e| e.to_string())
            .and_then(|moved| moved)
    };
    // A failed move restarts the tab where it was.
    let cwd = if moved.is_ok() { to.path.clone() } else { record.cwd.clone() };
    let path = headless::session_file(&state.config.state_dir, raw_id);
    let saved = workspace::edit_in(&path, raw_id, |session| {
        // project-tree-read: ok — the state-dir session file, keyed by scope id.
        if let Some(tab) = session.tab_layout.iter_mut().find(|t| workspace::tmux_of(t) == Some(tmux)) {
            tab.cwd = cwd.clone();
        }
        Ok(())
    });
    let started = match relaunched(&cwd) {
        Ok(options) => (state.spawner.launch)(options).await,
        Err(error) => Err(error.to_string()),
    };
    catalog_stale(state);
    match (moved, saved, started) {
        (Ok(moved), Ok(_), Ok(())) => DesktopResponse::WorktreeMoved {
            moved: match moved {
                crate::services::agent_relocate::Moved::Carried => "carried".into(),
                crate::services::agent_relocate::Moved::Fresh => "fresh".into(),
            },
        },
        _ => refused("move_failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pick_names_one_chat_or_says_why_not() {
        let chat = |id: &str, title: &str| agent_chats::StoredChat {
            id: id.into(),
            title: title.into(),
            last: None,
            started: None,
            updated: 0,
            current: false,
        };
        let chats = [chat("aaa", "fix the parser"), chat("bbb", "fix the plot")];
        let token = |id: &str| Some(format!("t-{id}"));
        let pick = |wanted: Option<&str>, query: Option<&str>| pick_chat(&chats, wanted, query, token).map(|c| c.id);
        assert_eq!(pick(Some("t-bbb"), None), Ok("bbb".into()));
        assert_eq!(pick(Some("bbb"), None), Err("chat_not_found"), "a raw id is no pick");
        assert_eq!(pick(None, Some("Parser")), Ok("aaa".into()));
        assert_eq!(pick(None, Some("aaa")), Ok("aaa".into()));
        assert_eq!(pick(None, Some("fix")), Err("chat_ambiguous"));
        assert_eq!(pick(None, Some("nothing")), Err("chat_not_found"));
    }
}
