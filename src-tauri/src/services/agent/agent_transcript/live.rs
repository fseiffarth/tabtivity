//! What the phone's tab cards ask of a running tab: how many subagents are at
//! work, and in which folders. Each answer is remembered by the transcript's
//! version.

use super::*;
use app_core::sync::LockExt;

/// How many subagents the Claude tab launched with `launch_id` has at work
/// right now ([`AgentTranscript::running_agents`]), for the phone's tab cards
/// when no window answers for them. Only Claude's record says whether a
/// subagent is still at work, so any other CLI is zero without a read. A
/// transcript unchanged since the tab's last count is answered from it.
pub fn running_subagents(cmd: &str, project_id: Option<&str>, launch_id: &str) -> u32 {
    if cmd != "claude" {
        return 0;
    }
    let counted = || RUNNING_COUNTED.lock_ok();
    let known = counted().get(launch_id).cloned();
    let read = agent_session_transcript(cmd, project_id, None, None, launch_id, None, known.as_ref().map(|(version, _)| version.as_str()), 1);
    if read.unchanged {
        return known.map_or(0, |(_, count)| count);
    }
    let mut counted = counted();
    if counted.len() >= BACKGROUND_SEEN_MAX {
        counted.clear();
    }
    match read.version {
        Some(version) if read.available => {
            counted.insert(launch_id.to_string(), (version, read.running_agents));
        }
        _ => {
            counted.remove(launch_id);
        }
    }
    read.running_agents
}

/// Each tab's last [`running_subagents`] answer: the transcript version it
/// was counted at, and the count.
static RUNNING_COUNTED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, (String, u32)>>> =
    std::sync::LazyLock::new(Default::default);

/// Where a tab's agent works and where its subagents at work do
/// ([`AgentTranscript::cwd`], [`AgentTranscript::running_cwds`]) — paths,
/// which the phone's tab cards name by worktree.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LiveFolders {
    pub cwd: Option<String>,
    pub subagents: Vec<String>,
}

/// How long a tab's [`live_folders`] answer stands: the project screen polls
/// every 1.5 s, and a session at work moves its file on every record.
const FOLDERS_FLOOR: std::time::Duration = std::time::Duration::from_secs(10);

/// [`LiveFolders`] of the Claude or Codex tab launched with `launch_id`,
/// window or not. Read at most once per [`FOLDERS_FLOOR`] per tab, and only
/// stat-checked while its transcript sits still. Empty for any other CLI and
/// a tab with no transcript yet — its card falls back to where it launched.
pub fn live_folders(cmd: &str, project_id: Option<&str>, launch_id: &str) -> LiveFolders {
    if !matches!(cmd, "claude" | "codex") {
        return LiveFolders::default();
    }
    let read_folders = || FOLDERS_READ.lock_ok();
    let known = read_folders().get(launch_id).cloned();
    let now = std::time::Instant::now();
    if let Some((_, at, folders)) = &known {
        if now.duration_since(*at) < FOLDERS_FLOOR {
            return folders.clone();
        }
    }
    let version = known.as_ref().map(|(version, _, _)| version.as_str());
    let read = agent_session_transcript(cmd, project_id, None, None, launch_id, None, version, 1);
    let folders = if read.unchanged {
        known.map(|(_, _, folders)| folders).unwrap_or_default()
    } else if read.available {
        LiveFolders { cwd: read.cwd, subagents: read.running_cwds }
    } else {
        LiveFolders::default()
    };
    let mut seen = read_folders();
    if seen.len() >= BACKGROUND_SEEN_MAX && !seen.contains_key(launch_id) {
        seen.clear();
    }
    match read.version {
        Some(version) if read.available => {
            seen.insert(launch_id.to_string(), (version, now, folders.clone()));
        }
        _ => {
            seen.remove(launch_id);
        }
    }
    folders
}

/// Each tab's last [`live_folders`] answer: the transcript version, when it
/// was read, and the folders.
type FoldersRead = std::collections::HashMap<String, (String, std::time::Instant, LiveFolders)>;
static FOLDERS_READ: std::sync::LazyLock<std::sync::Mutex<FoldersRead>> = std::sync::LazyLock::new(Default::default);
