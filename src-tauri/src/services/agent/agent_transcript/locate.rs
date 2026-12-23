//! Which file a Claude or Codex conversation is stored in: the tab's own, an
//! earlier chat of its folder, or one of its subagents'.

use super::*;

/// The file the stored chat `chat` — or, with `subagent`, that subagent's
/// own — is kept in: [`conversation_file`] for an earlier conversation
/// (`services::agent_changes` reads it too).
pub(crate) fn stored_chat_file(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: &str,
    subagent: Option<&str>,
) -> Option<PathBuf> {
    let main = crate::services::agent_chats::chat_file(cmd, project_id, tab_dir, launch_id, chat)?;
    let Some(token) = subagent else {
        return Some(main);
    };
    match cmd {
        "claude" => claude_conversation_file(&main.with_extension("").join("subagents"), token),
        "codex" => {
            let stores = crate::services::codex_store::state_dbs(Some(project_id.unwrap_or("root")));
            let child = stores.iter().find_map(|db| {
                crate::services::codex_store::descendant_threads(db, chat, MAX_SUBAGENT_DEPTH)
                    .into_iter()
                    .find(|child| subagent_token(&child.id) == token)
            })?;
            codex_rollout(project_id, &child)
        }
        _ => None,
    }
}

/// The transcript file behind a Claude or Codex tab, resolved the way every
/// other read of it is ([`agent_session::read_agent_transcript_from`]), never
/// the launch id's once a live id is recorded.
pub(crate) fn session_file(cmd: &str, project_id: Option<&str>, launch_id: &str) -> Option<PathBuf> {
    agent_session::read_agent_transcript_from(
        cmd,
        project_id,
        launch_id,
        // Never the launch id's file once a live id is recorded: after a
        // `/clear` that file is the cleared conversation.
        false,
        |path, _| Some(path.to_path_buf()),
        // Codex's thread store keeps no messages (only a thread's first one),
        // so a release that writes no rollout has no conversation to read.
        |_, _| None,
    )
}

/// The file a Claude or Codex tab's conversation is stored in — or, with
/// `subagent`, that subagent's own — resolved as [`claude_transcript`] and
/// [`codex_transcript`] resolve it (`services::agent_changes` reads it too).
pub(crate) fn conversation_file(
    cmd: &str,
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
) -> Option<PathBuf> {
    let main = session_file(cmd, project_id, launch_id)?;
    let Some(token) = subagent else {
        return Some(main);
    };
    match cmd {
        "claude" => claude_conversation_file(&main.with_extension("").join("subagents"), token),
        "codex" => {
            let thread = agent_session::read_live_session_for(project_id, launch_id)?;
            let stores = crate::services::codex_store::state_dbs(Some(project_id.unwrap_or("root")));
            let child = stores.iter().find_map(|db| {
                crate::services::codex_store::descendant_threads(db, &thread, MAX_SUBAGENT_DEPTH)
                    .into_iter()
                    .find(|child| subagent_token(&child.id) == token)
            })?;
            codex_rollout(project_id, &child)
        }
        _ => None,
    }
}

/// A spawned thread's rollout: the path its row names, taken only when it is
/// a file under the scope's `.codex/sessions` whose name ends in the thread's id.
pub(super) fn codex_rollout(project_id: Option<&str>, thread: &crate::services::codex_store::SpawnedThread) -> Option<PathBuf> {
    codex_rollout_in(&agent_session::codex_sessions_root(project_id), thread)
}

/// Testable core of [`codex_rollout`] against an explicit sessions root.
/// Codex records the path as its own tab sees it — inside the fence the agent
/// home is mounted as `$HOME`, so the row says `/home/<user>/.codex/sessions/…`
/// while Tabtivity reads the same file under `<state_dir>/agent-homes/<key>` — so
/// the part after `.codex/sessions/` is re-rooted onto `root` first, and the
/// recorded path is tried as is only after that.
pub(super) fn codex_rollout_in(root: &Path, thread: &crate::services::codex_store::SpawnedThread) -> Option<PathBuf> {
    let root = std::fs::canonicalize(root).ok()?;
    let recorded = Path::new(thread.rollout_path.as_deref()?);
    let parts: Vec<_> = recorded.components().map(|part| part.as_os_str()).collect();
    let rerooted = parts
        .windows(2)
        .position(|pair| pair[0] == ".codex" && pair[1] == "sessions")
        .map(|at| root.join(parts[at + 2..].iter().collect::<PathBuf>()));
    let named = |path: &Path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.ends_with(&format!("{}.jsonl", thread.id)))
    };
    rerooted
        .into_iter()
        .chain(std::iter::once(recorded.to_path_buf()))
        .filter_map(|path| std::fs::canonicalize(path).ok())
        .find(|path| named(path) && path.starts_with(&root) && path.is_file())
}
