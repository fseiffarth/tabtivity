//! What a Reader watches for changes to the conversation it shows.

use super::*;

/// What a Reader of the stored chat `chat` watches ([`watch_targets`] for it).
pub fn stored_chat_watch_targets(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: &str,
    subagent: Option<&str>,
) -> Vec<crate::services::transcript_watch::Target> {
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return Vec::new();
    }
    if cmd == "opencode" {
        // Its store, as the tab's own session is watched.
        return if crate::services::agent_chats::is_folder_chat(cmd, project_id, tab_dir, launch_id, chat) {
            watch_targets(cmd, project_id, launch_id, subagent, false)
        } else {
            Vec::new()
        };
    }
    if cmd == "cursor-agent" {
        let (Some(dir), None) = (tab_dir.filter(|dir| Path::new(dir).is_absolute()), subagent) else { return Vec::new() };
        if !crate::services::agent_chats::is_folder_chat(cmd, project_id, tab_dir, launch_id, chat) {
            return Vec::new();
        }
        let home = crate::services::agent_home::scope_home(project_id);
        return crate::services::cursor_session::chat_watch_targets(&home, dir, chat);
    }
    stored_chat_file(cmd, project_id, tab_dir, launch_id, chat, subagent)
        .map(|file| conversation_targets(cmd, &file, subagent.is_some()))
        .unwrap_or_default()
}

/// What a Reader of this conversation watches for changes
/// (`services::transcript_watch`): the file a read of it goes by, the folder a
/// `/clear` writes the next transcript into, and — for Claude — the subagents
/// folder whose `.meta.json`s are part of the read's version. OpenCode's is
/// its store and the store's `-wal`. Empty when there is nothing on disk to
/// watch yet (a session before its first turn, a remote tab's): the caller
/// then reads on its own clock.
pub fn watch_targets(
    cmd: &str,
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
    local_model: bool,
) -> Vec<crate::services::transcript_watch::Target> {
    use crate::services::transcript_watch::{Rule, Target};
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return Vec::new();
    }
    if cmd == "opencode" {
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return Vec::new();
        }
        let db = if local_model {
            crate::services::opencode_store::local_model_db_path_for(project_id)
        } else {
            crate::services::opencode_store::db_path_for(project_id)
        };
        let (Some(dir), Some(name)) = (db.parent(), db.file_name().and_then(|n| n.to_str())) else {
            return Vec::new();
        };
        if !db.is_file() {
            return Vec::new();
        }
        return vec![Target { dir: dir.to_path_buf(), rule: Rule::Prefix(name.to_string()) }];
    }
    if !matches!(cmd, "claude" | "codex" | "copilot") {
        return Vec::new();
    }
    if cmd == "copilot" && project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
        return Vec::new();
    }
    match conversation_file(cmd, project_id, launch_id, subagent) {
        Some(file) => {
            let mut targets = conversation_targets(cmd, &file, subagent.is_some());
            if subagent.is_none() {
                let mut dirs = vec![crate::services::agent_session::live_sessions_dir()];
                dirs.extend(project_id.map(crate::services::agent_session::project_live_sessions_dir));
                targets.extend(record_targets(&dirs, launch_id));
            }
            targets
        }
        None => Vec::new(),
    }
}

/// The tab's live-session record in each of `dirs` that exists (the shared
/// root, the project's slice): a resume — in the CLI's own picker, or the
/// Resume menu's typed `/resume <id>` — moves the record onto another
/// conversation's file without writing the one watched, so the move itself is
/// what tells the Reader to read the tab's chat again.
pub(super) fn record_targets(dirs: &[PathBuf], uid: &str) -> Vec<crate::services::transcript_watch::Target> {
    use crate::services::transcript_watch::{Rule, Target};
    if !crate::services::agent_session::is_uuid_shaped(uid) {
        return Vec::new();
    }
    dirs.iter()
        .filter(|dir| dir.is_dir())
        .map(|dir| Target { dir: dir.clone(), rule: Rule::Exact(uid.into()) })
        .collect()
}

/// [`watch_targets`] for the tab launched as `cmd` working in `tab_dir`: the
/// CLIs that keep their chats by folder (Cursor) need the folder and the launch
/// moment, as [`agent_session_transcript`] does, to say which chat the tab reads.
pub fn tab_watch_targets(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: &str,
    subagent: Option<&str>,
    local_model: bool,
) -> Vec<crate::services::transcript_watch::Target> {
    if cmd != "cursor-agent" {
        return watch_targets(cmd, project_id, launch_id, subagent, local_model);
    }
    let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else { return Vec::new() };
    if subagent.is_some() || project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
        return Vec::new();
    }
    let home = crate::services::agent_home::scope_home(project_id);
    let own = crate::services::cursor_session::recorded(project_id, launch_id);
    crate::services::cursor_session::watch_targets(&home, directory, since, own.as_ref())
}

/// [`watch_targets`] for a Claude or Codex conversation stored in `file`.
pub(super) fn conversation_targets(cmd: &str, file: &Path, subagent: bool) -> Vec<crate::services::transcript_watch::Target> {
    use crate::services::transcript_watch::{Rule, Target};
    let (Some(own), Some(dir)) = (Target::file(file), file.parent()) else {
        return Vec::new();
    };
    if subagent {
        // A Claude subagent's read is versioned by its whole folder.
        return if cmd == "claude" { vec![Target { dir: dir.to_path_buf(), rule: Rule::Any }] } else { vec![own] };
    }
    // A Copilot `/new` starts the next session in a folder of its own beside this one.
    let next = if cmd == "copilot" { dir.parent().unwrap_or(dir) } else { dir };
    let mut targets = vec![own, Target { dir: next.to_path_buf(), rule: Rule::Created }];
    let folder = file.with_extension("").join("subagents");
    if cmd == "claude" && folder.is_dir() {
        targets.push(Target { dir: folder, rule: Rule::Any });
    }
    targets
}
