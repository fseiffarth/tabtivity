//! The stored conversation behind an agent tab, read for the phone's Focus
//! view.
//!
//! Focus reads a session off the terminal screen: the rows tmux keeps, at
//! the desktop window's width, bounded by the pane's scrollback and cut short
//! by every full-screen redraw. The agent keeps a better record of the same
//! conversation — Claude's `~/.claude/projects/<cwd>/<id>.jsonl`, Codex's
//! rollout — in which every prompt and every answer is one record with a
//! timestamp, from the first turn on. This module turns that file into the
//! entries the phone lays out as a chat, resolved the same way the model tag
//! and the last-prompt line are ([`agent_session::read_agent_transcript`]):
//! the tab's own session, the live id (after a `/clear`) first — and, unlike
//! those, never the launch id's file once a live id is recorded, since after
//! a `/clear` that is the conversation the reader just cleared.
//!
//! What is read is deliberately narrow: the prompts the user submitted and
//! the text the agent answered with — and, the one tool call kept, a question
//! the agent put to the user with the answer it got. Other tool calls and their results, thinking
//! blocks, attachments, the reminders the CLI attaches to a prompt and the
//! notes it leaves for itself are not the conversation and are stepped over —
//! on a phone the answer is what is wanted, not the edit-by-edit status the
//! terminal shows beside it — except in the chats' own read
//! ([`agent_session_transcript_with`]), which adds each tool call as a `step`
//! and written-out reasoning as `thinking` ([`steps`]). Everything is bounded: a tail of the file, a cap
//! on the number of entries, a cap on the text of each. The file is written
//! by the agent and read onto a phone.
//!
//! A subagent the agent spawned is one `agent` entry in its place — what it
//! was sent to do and what kind of agent it is — carrying an opaque handle
//! ([`subagent_token`]) that reads *that* subagent's own conversation the same
//! way. Each CLI keeps them apart and says whose they are: Claude writes
//! `<session>/subagents/agent-<id>.jsonl` beside a `.meta.json` naming the tool
//! call that spawned it, Codex records a spawn edge per child thread in its
//! state store, OpenCode a `parent_id` per child session. A handle is only
//! ever resolved among the subagents of the tab's own session.
//!
//! A Claude `Workflow` call is one such `agent` entry too (`workflow`): its
//! handle opens a synthesized conversation of the run — one `agent` entry per
//! agent the run's `journal.jsonl` started, its phase as the kind — whose
//! agents open as subagents, their files in
//! `<session>/subagents/workflows/<run id>/`.
//!
//! A read answers with a `version` fingerprint of the file; a caller that
//! passes the one it last saw gets `unchanged` back without a parse, which is
//! what lets the phone poll while the agent is answering.

use app_core::sync::LockExt;
use serde_json::Value;
use std::path::{Path, PathBuf};

use crate::services::agent_session::{self, TranscriptKind};

/// How much of a transcript's tail is read. A Claude session with a day of
/// tool results behind it runs to tens of megabytes, most of it tool output
/// this never shows; the tail holds the conversation a phone reader is
/// actually catching up on, and what fell before it is announced as
/// `truncated` rather than silently missing.
const TAIL_BYTES: u64 = 6 * 1024 * 1024;
/// The entries one `TAIL_BYTES` of tail is read for: a caller asking for
/// more (the Reader's "Show earlier turns") gets a longer tail, or a session
/// whose tail holds fewer entries than the first ask would answer the same
/// read again however far back it asks.
const TAIL_STEP_ENTRIES: usize = 60;
/// The longest tail any read takes.
const MAX_TAIL_BYTES: u64 = 64 * 1024 * 1024;
/// Entries answered when the caller names no limit.
pub const DEFAULT_LIMIT: usize = 120;
/// The most entries one answer carries, whatever the caller asks for.
pub const MAX_LIMIT: usize = 1000;

/// The CLIs whose conversation is offered as a chat (the desktop Reader, the
/// phone's Chat view): the ones verified against their CLI (user,
/// 2026-11-25; Cursor, `cursor-agent`, with 2026.11.22). Every other agent —
/// Gemini among them, though its store is read for other uses — gets Terminal
/// only. Mistral (`vibe`) is on the list but has no transcript reader yet, so
/// its chat still answers `unsupported`.
/// The desktop's copy: `CHAT_AGENTS` in `src/lib/agents/agentReader.ts`.
pub const CHAT_AGENTS: &[&str] = &["claude", "codex", "opencode", "copilot", "muse", "vibe", "agy", "cursor-agent"];

/// Whether `cmd`'s conversation may be shown as a chat ([`CHAT_AGENTS`]).
pub fn chat_offered(cmd: &str) -> bool {
    CHAT_AGENTS.contains(&cmd)
}
/// Longest text of one prompt. The full prompt is the user's own words, so
/// the bound is generous; a pasted log is cut and marked.
const MAX_PROMPT_CHARS: usize = 6_000;
/// Longest text of one answer record (its text blocks joined).
const MAX_ANSWER_CHARS: usize = 12_000;
/// Longest task line on a subagent's entry: what it was sent to do, as a
/// title — the whole task is the first prompt of its own conversation.
const MAX_AGENT_CHARS: usize = 200;
/// Longest subagent kind (`Explore`, a Codex role, an OpenCode agent).
const MAX_ROLE_CHARS: usize = 48;
/// Longest command line of a running shell; a heredoc script is cut.
const MAX_SHELL_CHARS: usize = 8_000;
/// Longest description of a running shell.
const MAX_SHELL_DESCRIPTION_CHARS: usize = 200;
/// Longest question, option label or note of a question the agent asked.
const MAX_QUESTION_CHARS: usize = 2_000;
/// Most lines and characters of one option's preview (the sample a question
/// shows beside a row, often a bit of code or a layout sketch): kept with its
/// line breaks, so it is cut here and not by [`bounded_line`].
const MAX_PREVIEW_LINES: usize = 40;
const MAX_PREVIEW_CHARS: usize = 2_000;
/// Longest name of a tool call the agent waits on; a longer one is no tool's.
const MAX_TOOL_NAME_CHARS: usize = 120;
/// Longest subject (file path, URL) of such a call, cut at one line.
pub(crate) const MAX_TOOL_SUBJECT_CHARS: usize = 500;
/// The most waiting calls one read lists, the newest.
pub(crate) const MAX_WAITING_TOOLS: usize = 16;
/// How many unanswered tool calls / asks the walk keeps at once (a bound on
/// the per-record rescans, not on what is shown).
const MAX_WALK_TOOLS: usize = 64;
/// The most shell calls one read lists in [`AgentTranscript::shells_run`]
/// (the newest), and the most characters their command lines carry together.
pub(crate) const MAX_SHELLS_RUN: usize = 200;
const MAX_SHELLS_RUN_CHARS: usize = 200_000;
const MAX_WALK_ASKS: usize = 8;
/// What one ask may hold: Claude's own tool takes 1-4 questions of 2-4 rows,
/// so these are far past use; the file is the agent's, and an ask is sent
/// again on every poll.
const MAX_ASK_QUESTIONS: usize = 8;
const MAX_ASK_OPTIONS: usize = 12;
/// All the text one ask may hold, in characters.
const MAX_ASK_CHARS: usize = 64_000;
/// How deep a subagent's own subagents are followed.
pub(crate) const MAX_SUBAGENT_DEPTH: usize = 8;

/// The stored conversation of the tab launched as `cmd` with launch id
/// `launch_id` in `tab_dir`: the last `limit` turns of its transcript, or
/// `unchanged` when `version` still names the file as it is. `subagent`, a
/// handle from one of its `agent` entries, reads that subagent's conversation
/// instead. `since` is the launch moment (epoch ms) of a tab opened fresh
/// rather than restored with its continue flag — only OpenCode, found by
/// folder, needs it. See [`AgentTranscript::reason`] for the ways this answers
/// without turns.
#[allow(clippy::too_many_arguments)]
pub fn agent_session_transcript(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
) -> AgentTranscript {
    agent_session_transcript_with(cmd, project_id, tab_dir, since, launch_id, subagent, version, limit, false)
}

/// [`agent_session_transcript`], with each turn's tool calls as `step`
/// entries and the reasoning the CLI writes out as `thinking` ones when
/// `steps` is set: the chats' read (desktop Chat, phone), drawn as one work
/// block per turn. Claude and Codex read them off their own records
/// ([`steps`]); a local-model OpenCode tab reads them through
/// [`local_opencode_transcript`]; the other CLIs' records carry none here.
#[allow(clippy::too_many_arguments)]
pub fn agent_session_transcript_with(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> AgentTranscript {
    let limit = limit.clamp(1, MAX_LIMIT);
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return AgentTranscript::unavailable("no_subagent");
    }
    if cmd == "opencode" {
        let db = crate::services::opencode_store::db_path_for(project_id);
        let reader = crate::services::opencode_session::reader_session(project_id, Some(launch_id), since);
        return opencode_transcript(&db, runs_remote(project_id), tab_dir, &reader, subagent, version, limit, false);
    }
    if matches!(cmd, "gemini" | "agy") {
        if subagent.is_some() { return AgentTranscript::unavailable("no_subagent"); }
        let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
            return AgentTranscript::unavailable("no_session");
        };
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return AgentTranscript::unavailable("unsupported");
        }
        let home = crate::services::agent_home::scope_home(project_id);
        if cmd == "agy" {
            // The tab's hook record, where it is authoritative (`google_chat::tab_choice`).
            return crate::services::google_chat::antigravity_tab(&home, directory, project_id, launch_id, since, version, limit, steps);
        }
        return crate::services::google_chat::transcript(cmd, &home, directory, since, None, version, limit, steps);
    }
    if cmd == "muse" {
        if subagent.is_some() { return AgentTranscript::unavailable("no_subagent"); }
        let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
            return AgentTranscript::unavailable("no_session");
        };
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return AgentTranscript::unavailable("unsupported");
        }
        let home = crate::services::agent_home::scope_home(project_id);
        let own = crate::services::muse_session::recorded(project_id, launch_id);
        return crate::services::muse_session::transcript(&home, directory, since, own.as_ref(), version, limit, steps);
    }
    if cmd == "cursor-agent" {
        if subagent.is_some() { return AgentTranscript::unavailable("no_subagent"); }
        let Some(directory) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
            return AgentTranscript::unavailable("no_session");
        };
        if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
            return AgentTranscript::unavailable("unsupported");
        }
        let home = crate::services::agent_home::scope_home(project_id);
        let own = crate::services::cursor_session::recorded(project_id, launch_id);
        return crate::services::cursor_session::transcript(&home, directory, since, own.as_ref(), version, limit, steps);
    }
    if cmd == "copilot" {
        return copilot_transcript(project_id, launch_id, subagent, version, limit, steps);
    }
    let read = match cmd {
        "claude" => claude_transcript(project_id, launch_id, subagent, version, limit, steps),
        "codex" => codex_transcript(project_id, launch_id, subagent, version, limit, steps),
        _ => None,
    };
    if subagent.is_some() {
        return read.unwrap_or_else(|| AgentTranscript::unavailable("no_subagent"));
    }
    read.or_else(|| (cmd == "claude").then(|| fresh_claude_session(project_id, launch_id)).flatten())
        .or_else(|| (cmd == "codex").then(|| fresh_codex_session(project_id, launch_id)).flatten())
        .unwrap_or_else(|| {
            AgentTranscript::unavailable(if matches!(cmd, "claude" | "codex") {
                "no_transcript"
            } else {
                "unsupported"
            })
        })
}

/// An earlier conversation `chat` of the tab's folder, picked in the Reader's
/// Resume menu (`services::agent_chats`), read as [`agent_session_transcript`]
/// reads the tab's own — its subagents' included. `no_transcript` for an id
/// that is not one of the folder's chats.
#[allow(clippy::too_many_arguments)]
pub fn stored_chat_transcript(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> AgentTranscript {
    let limit = limit.clamp(1, MAX_LIMIT);
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return AgentTranscript::unavailable("no_subagent");
    }
    if matches!(cmd, "opencode" | "agy" | "muse" | "cursor-agent") {
        if !crate::services::agent_chats::is_folder_chat(cmd, project_id, tab_dir, launch_id, chat) {
            return AgentTranscript::unavailable("no_transcript");
        }
        let dir = tab_dir.unwrap_or_default();
        if matches!(cmd, "agy" | "muse" | "cursor-agent") {
            if subagent.is_some() {
                return AgentTranscript::unavailable("no_subagent");
            }
            let home = crate::services::agent_home::scope_home(project_id);
            if cmd == "muse" {
                return crate::services::muse_session::chat(&home, dir, chat, version, limit, steps);
            }
            if cmd == "cursor-agent" {
                return crate::services::cursor_session::chat(&home, dir, chat, version, limit, steps);
            }
            return crate::services::google_chat::antigravity_chat(&home, dir, chat, version, limit, steps);
        }
        let db = crate::services::opencode_store::db_path_for(project_id);
        let reader = crate::services::opencode_session::ReaderSession { own: Some(chat.to_string()), ..Default::default() };
        return opencode_transcript(&db, runs_remote(project_id), tab_dir, &reader, subagent, version, limit, false);
    }
    let Some(main) = crate::services::agent_chats::chat_file(cmd, project_id, tab_dir, launch_id, chat) else {
        return AgentTranscript::unavailable("no_transcript");
    };
    let read = match cmd {
        "claude" => claude_transcript_at(&main, subagent, version, limit, steps),
        "codex" => codex_transcript_at(project_id, &main, chat, subagent, version, limit, steps),
        "copilot" if subagent.is_none() => read_transcript_in(&main, TranscriptKind::Copilot, &Spawns::None, false, version, limit, steps),
        _ => None,
    };
    read.unwrap_or_else(|| AgentTranscript::unavailable(if subagent.is_some() { "no_subagent" } else { "read_failed" }))
}

/// The whole output of the call `call` in the tab's conversation — or in the
/// earlier conversation `chat`, or `subagent`'s — for the desktop Chat's
/// "Show full output" ([`StepFacts::full`]). Claude and Codex only (the CLIs
/// whose steps carry the id); `None` for anything it cannot find.
pub(crate) fn tab_step_output(
    cmd: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    launch_id: &str,
    chat: Option<&str>,
    subagent: Option<&str>,
    call: &str,
) -> Option<steps::StepOutput> {
    let kind = match cmd {
        "claude" => TranscriptKind::Claude,
        "codex" => TranscriptKind::Codex,
        _ => return None,
    };
    if subagent.is_some_and(|token| !is_subagent_token(token)) || !steps::call_id_ok(call) {
        return None;
    }
    let file = match chat {
        Some(chat) => stored_chat_file(cmd, project_id, tab_dir, launch_id, chat, subagent)?,
        None => conversation_file(cmd, project_id, launch_id, subagent)?,
    };
    steps::step_output(&file, kind, call)
}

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

/// The handle a subagent's entry carries: a digest of the id its CLI gave it,
/// so no id of the CLI's — a resume handle — crosses to the phone, and a
/// handle read back can only be matched against the subagents of the session
/// asked about, never followed as a name.
///
/// The hash's context string is pinned (`PINNED_…`), like `gateway_id_of`'s:
/// a handle the phone already holds must still match after a rename, and the
/// string is never shown or written anywhere.
pub fn subagent_token(id: &str) -> String {
    crate::digest::sha256_hex(format!("{}{id}", crate::brand::PINNED_SUBAGENT_TOKEN_CONTEXT).as_bytes())[..16].to_string()
}

/// A well-formed [`subagent_token`]: sixteen lowercase hex digits.
pub fn is_subagent_token(token: &str) -> bool {
    token.len() == 16 && token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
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

/// A Claude tab's conversation, or one of its subagents'. Claude keeps every
/// subagent of a session — a subagent's own included — in one folder beside
/// the session's file, `<id>/subagents/agent-<agent id>.jsonl`.
fn claude_transcript(
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    let main = session_file("claude", project_id, launch_id)?;
    if subagent.is_some() {
        return claude_transcript_at(&main, subagent, version, limit, steps);
    }
    // The account's limits, which only a tab on the saved token records.
    let limits = crate::services::claude_limits::recorded(project_id);
    let version = crate::services::claude_limits::asked(version, limits.as_ref());
    let mut read = claude_transcript_at(&main, None, version, limit, steps)?;
    apply_window(&mut read, agent_session::read_live_window_for(project_id, launch_id));
    crate::services::claude_limits::apply(&mut read, limits);
    Some(read)
}

/// [`claude_transcript`] of the session stored in `main` — a host tab's
/// local copy too (`services::remote_transcript`).
pub(crate) fn claude_transcript_at(main: &Path, subagent: Option<&str>, version: Option<&str>, limit: usize, steps: bool) -> Option<AgentTranscript> {
    let folder = main.with_extension("").join("subagents");
    let spawns = Spawns::Claude(&folder);
    match subagent {
        None => read_transcript_in(main, TranscriptKind::Claude, &spawns, false, version, limit, steps),
        Some(token) => match claude_subagent_file(&folder, token) {
            Some(file) => read_transcript_in(&file, TranscriptKind::Claude, &spawns, true, version, limit, steps),
            None => workflow_transcript(&claude_workflow_dir(&folder, token)?, version, limit),
        },
    }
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
fn record_targets(dirs: &[PathBuf], uid: &str) -> Vec<crate::services::transcript_watch::Target> {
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
fn conversation_targets(cmd: &str, file: &Path, subagent: bool) -> Vec<crate::services::transcript_watch::Target> {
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

/// A Codex tab's conversation, or one of its subagents'. A subagent is a
/// thread of its own with a rollout of its own; which threads a thread
/// spawned is the state store's spawn-edge table
/// ([`crate::services::codex_store::spawned_threads`]).
fn codex_transcript(
    project_id: Option<&str>,
    launch_id: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    let main = session_file("codex", project_id, launch_id)?;
    let thread = agent_session::read_live_session_for(project_id, launch_id)?;
    codex_transcript_at(project_id, &main, &thread, subagent, version, limit, steps)
}

/// [`codex_transcript`] of the thread `thread`, stored in `main`.
fn codex_transcript_at(
    project_id: Option<&str>,
    main: &Path,
    thread: &str,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    let home = crate::services::agent_home::scope_home(project_id);
    let stores = crate::services::codex_store::state_dbs(Some(project_id.unwrap_or("root")));
    let Some(token) = subagent else {
        let spawns = Spawns::Codex { stores: &stores, home: &home, thread };
        return read_transcript_in(main, TranscriptKind::Codex, &spawns, false, version, limit, steps);
    };
    let child = stores.iter().find_map(|db| {
        crate::services::codex_store::descendant_threads(db, thread, MAX_SUBAGENT_DEPTH)
            .into_iter()
            .find(|child| subagent_token(&child.id) == token)
    })?;
    let rollout = codex_rollout(project_id, &child)?;
    let spawns = Spawns::Codex { stores: &stores, home: &home, thread: &child.id };
    read_transcript_in(&rollout, TranscriptKind::Codex, &spawns, false, version, limit, steps)
}

/// A host Codex tab's rollout, from its local copy `main`
/// (`services::remote_transcript::codex`). Its spawned threads are listed in
/// the host's state store, which is not copied: no subagent cards.
pub(crate) fn codex_host_transcript_at(main: &Path, version: Option<&str>, limit: usize) -> Option<AgentTranscript> {
    read_transcript_in(main, TranscriptKind::Codex, &Spawns::None, false, version, limit, false)
}

/// A spawned thread's rollout: the path its row names, taken only when it is
/// a file under the scope's `.codex/sessions` whose name ends in the thread's id.
fn codex_rollout(project_id: Option<&str>, thread: &crate::services::codex_store::SpawnedThread) -> Option<PathBuf> {
    codex_rollout_in(&agent_session::codex_sessions_root(project_id), thread)
}

/// Testable core of [`codex_rollout`] against an explicit sessions root.
/// Codex records the path as its own tab sees it — inside the fence the agent
/// home is mounted as `$HOME`, so the row says `/home/<user>/.codex/sessions/…`
/// while Tabtivity reads the same file under `<state_dir>/agent-homes/<key>` — so
/// the part after `.codex/sessions/` is re-rooted onto `root` first, and the
/// recorded path is tried as is only after that.
fn codex_rollout_in(root: &Path, thread: &crate::services::codex_store::SpawnedThread) -> Option<PathBuf> {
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

/// A Copilot tab's conversation, from its pinned session's event log
/// (`services::copilot_session`). Copilot writes the log with the first
/// prompt, so a tab before it is available and empty. A remote tab's Copilot
/// keeps its store on the far host. Its subagents' events ride in the same
/// log, tagged with their call, but have no conversation of their own to open.
fn copilot_transcript(project_id: Option<&str>, launch_id: &str, subagent: Option<&str>, version: Option<&str>, limit: usize, steps: bool) -> AgentTranscript {
    if subagent.is_some() {
        return AgentTranscript::unavailable("no_subagent");
    }
    if project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some()) {
        return AgentTranscript::unavailable("unsupported");
    }
    let Some(live) = crate::services::copilot_session::live_id(project_id, launch_id) else {
        return AgentTranscript::unavailable("no_session");
    };
    match crate::services::copilot_session::events_file(project_id, &live) {
        Some(path) => read_transcript_in(&path, TranscriptKind::Copilot, &Spawns::None, false, version, limit, steps).unwrap_or_else(|| AgentTranscript::unavailable("read_failed")),
        None => AgentTranscript { available: true, version: Some(format!("new:{live}")), ..Default::default() },
    }
}

/// A Claude session the hook has recorded but Claude has not written yet —
/// right after a `/clear`, or a launch before its first turn: available and
/// empty, so the phone shows a fresh chat rather than the screen or the
/// conversation before it.
fn fresh_claude_session(project_id: Option<&str>, launch_id: &str) -> Option<AgentTranscript> {
    if !agent_session::is_uuid_shaped(launch_id) {
        return None;
    }
    let live = agent_session::read_live_session_for(project_id, launch_id)?;
    Some(AgentTranscript {
        available: true,
        version: Some(format!("new:{live}")),
        ..Default::default()
    })
}

/// A Codex tab whose session has not started yet: Codex mints its session id
/// itself and reports it to the hook only once the session starts, with its
/// first turn — so a new or restored tab has no id recorded until then.
/// Available and empty, as a fresh Claude session is, rather than "not found"
/// on every Codex tab until it is prompted. Local tabs only: a remote tab's
/// hook records on the remote host, never here, so it would wait forever.
fn fresh_codex_session(project_id: Option<&str>, launch_id: &str) -> Option<AgentTranscript> {
    if !agent_session::is_uuid_shaped(launch_id)
        || agent_session::read_live_session_for(project_id, launch_id).is_some()
        || project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some())
    {
        return None;
    }
    Some(AgentTranscript {
        available: true,
        version: Some(format!("new:{launch_id}")),
        ..Default::default()
    })
}

/// An OpenCode tab's conversation, from OpenCode's session store
/// (`services::opencode_store`): its `own` recorded session
/// (`services::opencode_session`), else the newest session of the tab's
/// folder — created since `since` for a tab opened fresh, so it never shows
/// the folder's previous conversation — or, with `subagent`, one of the child
/// sessions it spawned. A remote tab's OpenCode writes a store on
/// the remote host, so it has none here to read.
/// A local-model OpenCode tab's conversation (`ollama launch opencode`): what
/// [`agent_session_transcript`] answers for `opencode`, read from the scope's
/// local-model home, where such a tab's OpenCode keeps its sessions. `launch_id`
/// names its recorded session; a tab from before it had one is read by folder.
/// Such a tab runs on this machine even in a remote project (its spawn is
/// `local_only`), so the project being remote does not put its store away.
/// `thinking` adds the model's reasoning as `thinking` entries (the desktop
/// Chat asks for it; the phone, the handoff and the next-prompt reads do not).
#[allow(clippy::too_many_arguments)]
pub fn local_opencode_transcript(
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    launch_id: Option<&str>,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    thinking: bool,
) -> AgentTranscript {
    if subagent.is_some_and(|token| !is_subagent_token(token)) {
        return AgentTranscript::unavailable("no_subagent");
    }
    let db = crate::services::opencode_store::local_model_db_path_for(project_id);
    let reader = crate::services::opencode_session::reader_session(project_id, launch_id, since);
    opencode_transcript(&db, false, tab_dir, &reader, subagent, version, limit.clamp(1, MAX_LIMIT), thinking)
}

#[allow(clippy::too_many_arguments)]
fn opencode_transcript(
    db: &Path,
    remote: bool,
    tab_dir: Option<&str>,
    reader: &crate::services::opencode_session::ReaderSession,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    thinking: bool,
) -> AgentTranscript {
    let Some(dir) = tab_dir.filter(|dir| Path::new(dir).is_absolute()) else {
        return AgentTranscript::unavailable("no_session");
    };
    if remote {
        return AgentTranscript::unavailable("unsupported");
    }
    if !db.is_file() {
        return AgentTranscript::unavailable("no_transcript");
    }
    crate::services::opencode_store::session_transcript_with(
        db,
        dir,
        reader.since,
        reader.own.as_deref(),
        &reader.claimed,
        subagent,
        version,
        limit,
        thinking,
    )
        .unwrap_or_else(|| AgentTranscript::unavailable("read_failed"))
}

/// Whether a tab of `project_id` runs its agent on a remote host — every
/// agent tab of a remote project but a local-model one — so its CLI's store
/// is there and not here.
pub(crate) fn runs_remote(project_id: Option<&str>) -> bool {
    project_id.is_some_and(|id| crate::services::remote::remote_target_for(id).is_some())
}

/// The file's fingerprint: its length and modification time. Both move on
/// every append, and neither costs a read.
pub(crate) fn fingerprint(meta: &std::fs::Metadata) -> String {
    let stamp = meta
        .modified()
        .ok()
        .and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{}:{stamp}", meta.len())
}

/// Where the subagents a transcript's agent spawned are found.
enum Spawns<'a> {
    /// None looked for.
    None,
    /// Claude: each `Agent` tool call in the transcript, matched to its
    /// subagent by the `.meta.json` Claude writes beside that subagent's file
    /// in this folder, naming the call.
    Claude(&'a Path),
    /// Codex: the threads `thread` spawned, per its state stores.
    Codex { stores: &'a [PathBuf], home: &'a Path, thread: &'a str },
}

/// How much of a transcript's tail a read for `limit` entries takes: one
/// `TAIL_BYTES` per `TAIL_STEP_ENTRIES`, at most `MAX_TAIL_BYTES`.
fn tail_bytes(limit: usize) -> u64 {
    let steps = limit.div_ceil(TAIL_STEP_ENTRIES).max(1) as u64;
    TAIL_BYTES.saturating_mul(steps).min(MAX_TAIL_BYTES)
}

/// Read the transcript at `path` — its tail, then the last `limit` entries.
/// `None` only when the file cannot be read; a session with no turn yet is an
/// empty, available transcript.
pub fn read_transcript(
    path: &Path,
    kind: TranscriptKind,
    version: Option<&str>,
    limit: usize,
) -> Option<AgentTranscript> {
    read_transcript_in(path, kind, &Spawns::None, false, version, limit, false)
}

/// [`read_transcript`], with the subagents it spawned as `agent` entries.
/// `sidechain` reads a Claude subagent's own file, every record of which is
/// flagged as one — the flag that keeps them out of the session's
/// conversation is what they all share there. `steps` adds the tool calls and
/// written-out reasoning ([`steps`]); `limit` counts neither.
fn read_transcript_in(
    path: &Path,
    kind: TranscriptKind,
    spawns: &Spawns,
    sidechain: bool,
    version: Option<&str>,
    limit: usize,
    steps: bool,
) -> Option<AgentTranscript> {
    // The agent writes its transcript: never a link, a FIFO or another special
    // file (threat model gap 29).
    let mut file = crate::services::home_io::open_regular(path)?;
    let meta = file.metadata().ok()?;
    let mut current = fingerprint(&meta);
    // A subagent's `.meta.json` can land after the call that spawned it was
    // written, while the session's file sits still until the subagent is done.
    if let Spawns::Claude(folder) = spawns {
        if let Ok(folder) = std::fs::metadata(folder) {
            current = format!("{current}:{}", fingerprint(&folder));
        }
    }
    if version == Some(current.as_str()) && background_unchanged(path, &current) {
        return Some(AgentTranscript {
            available: true,
            version: Some(current),
            unchanged: true,
            ..Default::default()
        });
    }
    let from = match kind {
        TranscriptKind::Codex => codex_own_history_start(path, &mut file),
        TranscriptKind::Claude | TranscriptKind::Copilot => 0,
    };
    let (text, mut truncated) = match kind {
        TranscriptKind::Codex => crate::services::codex_segments::read_tail(path, &mut file, meta.len(), tail_bytes(limit), from)?,
        _ => agent_session::read_conversation_tail_from(&mut file, meta.len(), tail_bytes(limit), from)?,
    };
    let lines: Vec<&str> = text.lines().collect();
    let mut usage = match kind {
        TranscriptKind::Codex => codex_usage(&lines),
        TranscriptKind::Claude | TranscriptKind::Copilot => None,
    };
    // A subagent's own cache is not the one the user's next message meets.
    if let Some(cache) = (!sidechain).then(|| newest_prompt_cache(&lines, kind)).flatten() {
        usage.get_or_insert_with(Default::default).cache = Some(cache);
    }
    let context_used = (kind == TranscriptKind::Claude && !sidechain).then(|| claude_context_used(&lines)).flatten();
    let model = newest_model(&lines, kind);
    let effort = newest_effort(&lines, kind);
    let tokens = newest_tokens(&lines, kind);
    let context_card = newest_context_card(&lines, kind);
    let history = match spawns {
        Spawns::Codex { home, thread, .. } => Some((*home, *thread)),
        _ => None,
    };
    let (mut entries, calls, mut shell_calls) = parse_entries(&lines, kind, sidechain, history, steps);
    let waiting_tools = shell_calls.tools.clone();
    let shells_run = std::mem::take(&mut shell_calls.ran);
    let shells = running_shells(path, &current, shell_calls);
    // Every subagent the session spawned, as tokens, for `agents_earlier`.
    let mut spawned_tokens: Vec<String> = Vec::new();
    match spawns {
        Spawns::None => {}
        Spawns::Claude(folder) => {
            // The session's own read only: a subagent's file shares the folder
            // but spawned none of what it lists.
            if !calls.is_empty() || (truncated && !sidechain) {
                let spawned = claude_spawned(folder);
                for (index, call) in calls {
                    let Some(spawn) = spawned.get(&call) else {
                        continue;
                    };
                    entries[index].subagent = Some(subagent_token(&spawn.id));
                    if spawn.worktree.is_some() {
                        entries[index].cwd = spawn.worktree.clone();
                    }
                }
                // A subagent's own spawns answer to a call in its file, never
                // this one's: no read of the session lists them.
                if !sidechain {
                    spawned_tokens = spawned.values().filter(|spawn| !spawn.nested).map(|spawn| subagent_token(&spawn.id)).collect();
                }
            }
        }
        Spawns::Codex { stores, thread, .. } => {
            let children = stores
                .iter()
                .map(|db| crate::services::codex_store::spawned_threads(db, thread))
                .find(|children| !children.is_empty())
                .unwrap_or_default();
            let placed: Vec<TranscriptEntry> = children.iter().filter_map(codex_agent_entry).collect();
            spawned_tokens = placed.iter().filter_map(|entry| entry.subagent.clone()).collect();
            insert_by_time(&mut entries, placed, truncated);
        }
    }
    let running_agents = running_agents(&entries);
    let running_cwds = running_cwds(&entries);
    let cwd = newest_cwd(&text, kind, sidechain);
    let mut cut_prompt = None;
    // Tool calls and reasoning ride along: `limit` counts the conversation.
    let drop = steps::conversation_cut(&entries, limit);
    if drop > 0 {
        cut_prompt = prompt_cut_off(&entries, drop);
        entries.drain(..drop);
        truncated = true;
    }
    if steps {
        steps::bound_steps(&mut entries);
        steps::relativize(&mut entries, cwd.as_deref());
    }
    let agents_earlier = if truncated { agents_unlisted(&entries, &spawned_tokens) } else { 0 };
    Some(AgentTranscript {
        available: true,
        reason: None,
        version: Some(current),
        unchanged: false,
        entries,
        truncated,
        agents_earlier,
        cut_prompt,
        running_agents,
        usage,
        context_used,
        model,
        effort,
        tokens,
        shells,
        waiting_tools,
        shells_run,
        context_card,
        cwd,
        running_cwds,
        watched: false,
    })
}

mod background_agents;
mod claude;
mod claude_subagents;
mod codex;
mod entries;
mod facts;
mod questions;
mod rewound;
mod shells;
pub(crate) mod steps;
mod turns;
mod types;
use background_agents::*;
use claude::*;
use claude_subagents::*;
pub(crate) use codex::*;
pub(crate) use entries::*;
pub(crate) use facts::*;
use questions::*;
use shells::*;
use turns::*;
pub use types::*;

#[cfg(test)]
mod tests;
