//! OpenCode's own session store: `~/.local/share/opencode/opencode.db`, read
//! for the phone's Focus view.
//!
//! OpenCode keeps no transcript file. Every session, message and message part
//! is a row in one SQLite database (OpenCode 2's `session_v2`,
//! `session_message`, `session_part`, each row's body a JSON `data` column),
//! shared by every OpenCode on the machine — fenced and containerized tabs
//! included, which mount the same directory. OpenCode 1.x is not supported: its
//! `session`/`message`/`part` tables, which a store OpenCode 2 migrated still
//! holds as a copy, are never read, and a store without `session_v2` is none.
//!
//! Which session is a tab's own is recorded by Tabtivity's OpenCode plugin
//! (`services::opencode_session`): the session its OpenCode last took a
//! prompt in, read first while the store still has it as a top-level,
//! unarchived session. A tab with no such record reads the newest top-level
//! session of its folder — what a tab from before the plugin was restored
//! into with `--continue` — and a tab opened fresh only the sessions created
//! since its launch: before its first prompt it has none, and the folder's
//! older conversation is somebody else's.
//!
//! A subagent OpenCode spawns (its `task` tool) runs as a child session —
//! `parent_id` naming the session that spawned it — and is one `agent` entry
//! in its parent's conversation, placed when it was created; its own
//! conversation is read by the handle on that entry, looked up only among the
//! tab's session's descendants.
//!
//! What is read is the conversation only: the user's messages (not the
//! `synthetic` ones OpenCode writes for itself, such as a file's content or its
//! auto-continue nudge) and the text parts of the assistant's finished
//! messages, each part one bubble. Reasoning, tool calls and compaction records
//! are stepped over — save the completed edit tool parts, which
//! [`session_changes`] reads for the desktop Reader's Changes panel. A message
//! still streaming is left out until it is finished, so a bubble never changes
//! once shown. A local-model tab's Chat read (`thinking`) is the exception:
//! it gets the reasoning parts and every tool call as a `step` entry, those of
//! the message still streaming too, so a long local turn shows its progress.
//!
//! The Reader's Resume menu lists a folder's top-level sessions by their first
//! prompt ([`folder_chats`]); a picked one is read as the `own` session is.
//!
//! The database also holds OpenCode's account tokens. Only the session and
//! message tables are ever queried, and the file is opened
//! strictly read-only: OpenCode is writing it while it is read. A missing
//! file or a schema that moved answers `None` — no session — never an error.

use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension};
use serde_json::Value;

use crate::services::agent_chats::FolderChat;
use crate::services::agent_changes::{opencode_v2_tool_changes, AgentChanges};
use crate::services::agent_transcript::{
    agent_entry, agents_unlisted, insert_by_time, prompt_cut_off, running_agents, subagent_token, transcript_entry, AgentTranscript, StepFacts, TranscriptEntry, MAX_SUBAGENT_DEPTH,
};
use crate::services::prompt_blame::epoch_ms_to_iso;

/// The most messages of one session read per answer: the newest ones. What
/// fell before them is announced as `truncated`.
const MESSAGE_TAIL: i64 = 2000;
/// The most edit tool parts of one session read for its changes.
const CHANGE_TAIL: i64 = 2000;

/// Components of the store below its home (`.local/share/opencode/opencode.db`).
const DB_DEPTH: usize = 4;
/// The names read from the store; each must be a table, never a view.
const STORE_TABLES: &[&str] = &["session_v2", "session_message", "session_part"];

fn table_exists(conn: &Connection, table: &str) -> bool {
    conn.query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [table], |_| Ok(()))
        .is_ok()
}

/// The store, with `session` a connection-local view of `session_v2` — over
/// the 1.x `session` table a migrated store still has, which it hides — so the
/// queries below read as plainly as the vendor's own. `None` without
/// `session_v2`: a store only OpenCode 1.x wrote.
fn open_store(db: &Path) -> Option<Connection> {
    let conn = crate::services::agent_sqlite::open_below(db, DB_DEPTH, STORE_TABLES)?;
    if !table_exists(&conn, "session_v2") {
        return None;
    }
    // A session's busy and idle stamps (2.5.0 has them; an older 2.x store
    // may not): NULL where the store lacks them, so nothing reads as at work.
    let stamps = ["time_busy", "time_idle"]
        .map(|column| if column_exists(&conn, "session_v2", column) { column.to_string() } else { format!("NULL AS {column}") })
        .join(", ");
    conn.execute_batch(&format!(
        "CREATE TEMP VIEW session AS SELECT id, parent_id, directory, time_created,
         time_updated, time_archived, title, agent, {stamps} FROM main.session_v2"
    ))
    .ok()?;
    Some(conn)
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> bool {
    conn.query_row("SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2", [table, column], |_| Ok(()))
        .is_ok()
}

/// Whether a session is at work by its own stamps: OpenCode 2.5 sets
/// `time_busy` when a turn starts and `time_idle` when it ends, and leaves
/// `time_idle` behind while it retries a failed model call (probed 2.5.0,
/// `scripts/verify-cli/opencode/subagent_stop.py`). A child killed with its
/// OpenCode keeps its busy stamp, and the restarted TUI lists it as a
/// subagent still: read the same way here, it can be stopped from the Chat.
/// (`time_suspended` is no stop: a child at work carries it.) `None` where it
/// never started or the store has no stamps.
fn session_busy(busy: Option<i64>, idle: Option<i64>) -> Option<bool> {
    let busy = busy?;
    Some(idle.is_none_or(|idle| idle < busy))
}

/// The scope's OpenCode database: `.local/share/opencode/opencode.db` of its
/// Tabtivity-owned agent home — where OpenCode's `xdg-basedir` puts it under the
/// `$HOME` the tab runs with. The chat assistant's OpenCode is only ever the
/// local-model profile (`assistant::AssistantCli::OpenCodeLocal`), which runs
/// in the scope's local-model home (`assistant.local`), so its store is
/// [`local_model_db_path_for`]: reading the cloud home's left a Tabby chat's
/// Chat at "not found" and its sent prompt at "Sending…" for good.
pub fn db_path_for(scope_id: Option<&str>) -> PathBuf {
    if scope_id.is_some_and(crate::storage::is_assistant_scope) {
        return local_model_db_path_for(scope_id);
    }
    db_in_home(&crate::services::agent_home::scope_home(scope_id))
}

/// The OpenCode database of the scope's local-model tabs (`ollama launch
/// opencode`), in the scope's local-model home.
pub fn local_model_db_path_for(scope_id: Option<&str>) -> PathBuf {
    db_in_home(&crate::services::agent_home::local_model_home(scope_id))
}

fn db_in_home(home: &Path) -> PathBuf {
    home.join(".local").join("share").join("opencode").join("opencode.db")
}

/// The `wellknown` sources `home`'s OpenCode 2 database holds: the origins
/// whose remote configuration (MCP servers, plugins, permissions) OpenCode
/// fetches and loads at every start. They are one JSON array of strings under
/// the `wellknown:sources` key of the `kv` table, put there by the legacy
/// `auth.json` import or by `integration.wellknown.add`. `None` when there is
/// no database, none can be read, or no source is recorded; at most a few
/// origins, each cut short, for display. Read-only through `agent_sqlite`.
pub fn wellknown_sources_in(home: &Path) -> Option<Vec<String>> {
    let conn = crate::services::agent_sqlite::open_below(&db_in_home(home), DB_DEPTH, &["kv"])?;
    let value: String = conn
        .query_row("SELECT value FROM kv WHERE key = 'wellknown:sources'", [], |row| row.get(0))
        .optional()
        .ok()??;
    let Value::Array(sources) = serde_json::from_str(&value).ok()? else { return None };
    let origins: Vec<String> = sources
        .iter()
        .filter_map(|s| s.as_str())
        .filter(|s| !s.is_empty())
        .take(8)
        .map(|s| s.chars().take(200).collect())
        .collect();
    (!origins.is_empty()).then_some(origins)
}

/// The conversation of the tab's `own` session (its plugin's record) while
/// the store has it, else of the newest top-level, unarchived session
/// OpenCode ran in `directory` — created at or after `since` (epoch ms) when
/// given: the last `limit` turns, or `unchanged` when `version` still names it as it is.
/// A folder with no such session yet is an available, empty transcript — a
/// tab before its first prompt. `subagent` reads, instead, the descendant of
/// that session whose handle it is. `None` when the store cannot be read at
/// all.
#[allow(clippy::too_many_arguments)]
pub fn session_transcript(
    db: &Path,
    directory: &str,
    since: Option<i64>,
    own: Option<&str>,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
) -> Option<AgentTranscript> {
    session_transcript_with(db, directory, since, own, &[], subagent, version, limit, false)
}

/// [`session_transcript`], with each finished `reasoning` part as a
/// `thinking` entry when `thinking` is set — the desktop and phone Chat of
/// a local-model tab, where the model's reasoning is the user's own machine
/// talking. Its fingerprint differs from a read without, so a version seen
/// by one never answers `unchanged` to the other.
#[allow(clippy::too_many_arguments)]
pub fn session_transcript_with(
    db: &Path,
    directory: &str,
    since: Option<i64>,
    own: Option<&str>,
    claimed: &[String],
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
    thinking: bool,
) -> Option<AgentTranscript> {
    let conn = open_store(db)?;
    let session = match tab_session(&conn, directory, since, own, claimed, subagent)? {
        TabSession::Id(id) => id,
        TabSession::NoSubagent => return Some(AgentTranscript::unavailable("no_subagent")),
        TabSession::None => {
            return Some(AgentTranscript {
                available: true,
                version: Some(format!("new:{directory}")),
                ..Default::default()
            })
        }
    };
    let mut current = fingerprint(&conn, &session)?;
    if thinking {
        current.push_str(":thinking");
    }
    if version == Some(current.as_str()) {
        return Some(AgentTranscript {
            available: true,
            version: Some(current),
            unchanged: true,
            ..Default::default()
        });
    }
    let (mut entries, mut truncated) = read_entries(&conn, &session, directory, thinking)?;
    let children = children(&conn, &session);
    let spawned: Vec<String> = children.iter().filter_map(|entry| entry.subagent.clone()).collect();
    insert_by_time(&mut entries, children, truncated);
    let running_agents = running_agents(&entries);
    let mut cut_prompt = None;
    if entries.len() > limit {
        let drop = entries.len() - limit;
        cut_prompt = prompt_cut_off(&entries, drop);
        entries.drain(..drop);
        truncated = true;
    }
    let agents_earlier = if truncated { agents_unlisted(&entries, &spawned) } else { 0 };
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
        usage: None,
        context_used: None,
        model: None,
        effort: None,
        tokens: None,
        shells: Vec::new(),
        waiting_tools: Vec::new(),
        shells_run: Vec::new(),
        context_card: None,
        cwd: None,
        running_cwds: Vec::new(),
        watched: false,
    })
}

/// Which session a tab in `directory` reads: see [`session_transcript`].
enum TabSession {
    /// The folder has no session of the tab's yet.
    None,
    /// `subagent` names none of that session's descendants.
    NoSubagent,
    Id(String),
}

/// The tab's session — or, with `subagent`, its descendant of that handle:
/// `own`, else the folder's newest that no other tab has `claimed`.
/// `None` when the store cannot be queried.
fn tab_session(conn: &Connection, directory: &str, since: Option<i64>, own: Option<&str>, claimed: &[String], subagent: Option<&str>) -> Option<TabSession> {
    let session = match own.and_then(|id| top_level(conn, id)) {
        Some(id) => Some(id),
        None => newest_in(conn, directory, since, claimed)?,
    };
    let Some(session) = session else {
        return Some(if subagent.is_some() { TabSession::NoSubagent } else { TabSession::None });
    };
    Some(match subagent {
        None => TabSession::Id(session),
        Some(token) => match descendants(conn, &session).into_iter().find(|id| subagent_token(id) == token) {
            Some(child) => TabSession::Id(child),
            None => TabSession::NoSubagent,
        },
    })
}

/// Whether the store holds `id` as a top-level, unarchived session: one a
/// tab can be restored into (`--session`) and read as its own. False when the
/// store cannot be read.
pub fn resumable_session(db: &Path, id: &str) -> bool {
    open_store(db)
        .and_then(|conn| top_level(&conn, id))
        .is_some()
}

fn top_level(conn: &Connection, id: &str) -> Option<String> {
    conn.query_row(
        "SELECT id FROM session WHERE id = ?1 AND parent_id IS NULL AND time_archived IS NULL",
        [id],
        |row| row.get(0),
    )
    .optional()
    .ok()?
}

/// The newest top-level, unarchived session of `directory` created at or
/// after `since` that is not one of the `claimed`; `None` when the store
/// cannot be queried.
fn newest_in(conn: &Connection, directory: &str, since: Option<i64>, claimed: &[String]) -> Option<Option<String>> {
    let [given, real, given_slashed, real_slashed] = folder_dirs(directory);
    // Enough rows that one past every claimed session is among them.
    let rows = i64::try_from(claimed.len()).unwrap_or(i64::MAX).saturating_add(1);
    let mut query = conn
        .prepare(
            "SELECT id FROM session
              WHERE directory IN (?1, ?2, ?3, ?4) AND parent_id IS NULL AND time_archived IS NULL
                AND time_created >= ?5
              ORDER BY time_updated DESC LIMIT ?6",
        )
        .ok()?;
    let ids = query
        .query_map(
            rusqlite::params![given, real, given_slashed, real_slashed, since.unwrap_or(i64::MIN), rows],
            |row| row.get::<_, String>(0),
        )
        .ok()?
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    Some(ids.into_iter().find(|id| !claimed.contains(id)))
}

/// The ways a session's `directory` may name the folder: as given and
/// resolved (repeats when they agree), and on Windows both with forward
/// slashes, which is how OpenCode 2.2.0 stores it (`C:/Users/…`).
fn folder_dirs(directory: &str) -> [String; 4] {
    let real = std::fs::canonicalize(directory)
        .map(crate::paths::without_verbatim_prefix)
        .map(|real| real.to_string_lossy().into_owned())
        .unwrap_or_else(|_| directory.to_string());
    folder_spellings(directory, &real, cfg!(windows))
}

fn folder_spellings(given: &str, real: &str, windows: bool) -> [String; 4] {
    let slashed = |path: &str| if windows { path.replace('\\', "/") } else { path.to_string() };
    [given.to_string(), real.to_string(), slashed(given), slashed(real)]
}

/// Whether `id` is a top-level, unarchived session OpenCode ran in
/// `directory`: one of the folder's chats the Resume menu lists
/// (`services::agent_chats`). False when the store cannot be read.
pub fn folder_session(db: &Path, directory: &str, id: &str) -> bool {
    let Some(conn) = open_store(db) else {
        return false;
    };
    let [given, real, given_slashed, real_slashed] = folder_dirs(directory);
    conn.query_row(
        "SELECT 1 FROM session
          WHERE id = ?1 AND directory IN (?2, ?3, ?4, ?5) AND parent_id IS NULL AND time_archived IS NULL",
        rusqlite::params![id, given, real, given_slashed, real_slashed],
        |_| Ok(()),
    )
    .is_ok()
}

/// The folder's chats for the Resume menu: from the `offset`-th of its
/// top-level, unarchived sessions on, newest first, at most `limit` that a
/// prompt went into, of at most `scanned` sessions read; and where the next
/// page starts while older sessions are left. `None` when the store cannot
/// be read.
pub fn folder_chats(
    db: &Path,
    directory: &str,
    offset: usize,
    limit: usize,
    scanned: usize,
) -> Option<(Vec<FolderChat>, Option<usize>)> {
    let conn = open_store(db)?;
    let [given, real, given_slashed, real_slashed] = folder_dirs(directory);
    let mut stmt = conn
        .prepare(
            "SELECT id, time_updated FROM session
              WHERE directory IN (?1, ?2, ?3, ?4) AND parent_id IS NULL AND time_archived IS NULL
              ORDER BY time_updated DESC, id DESC LIMIT ?5 OFFSET ?6",
        )
        .ok()?;
    let rows: Vec<(String, i64)> = stmt
        .query_map(rusqlite::params![given, real, given_slashed, real_slashed, scanned as i64 + 1, offset as i64], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .ok()?
        .filter_map(Result::ok)
        .collect();
    let mut chats = Vec::new();
    let mut read = 0;
    for (id, updated) in rows.iter().take(scanned) {
        if chats.len() >= limit {
            break;
        }
        read += 1;
        let (first, last) = session_prompts(&conn, id);
        let Some((title, at)) = first else { continue };
        chats.push(FolderChat {
            id: id.clone(),
            title,
            last,
            started: Some(epoch_ms_to_iso(at)),
            updated: u64::try_from(*updated).unwrap_or(0),
        });
    }
    Some((chats, (read < rows.len()).then_some(offset + read)))
}

/// A `user` row's words as they were sent: without the `[Image N]` chip
/// OpenCode writes for each inbox picture the composer pasted beside them.
fn prompt_text(message: &Value) -> String {
    crate::services::agent_session::drop_inbox_picture_chips(message["text"].as_str().unwrap_or_default())
}

/// The session's first prompt with its moment (epoch ms), and its last one
/// when that is another message.
fn session_prompts(conn: &Connection, session: &str) -> (Option<(String, i64)>, Option<String>) {
    let prompt = |newest: bool| -> Option<(String, i64)> {
        let order = if newest { "DESC" } else { "ASC" };
        // 2.1.3 keeps the kind in the row's `type` column, earlier 2.x in `data`.
        let kind = if has_column(conn, "session_message", "type") {
            "coalesce(type, json_extract(data, '$.type'))"
        } else {
            "json_extract(data, '$.type')"
        };
        let (at, data): (i64, String) = conn
            .query_row(
                &format!(
                    "SELECT time_created, data FROM session_message
                      WHERE session_id = ?1 AND {kind} = 'user' ORDER BY seq {order} LIMIT 1"
                ),
                [session],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok()?;
        let message: Value = serde_json::from_str(&data).ok()?;
        let text = prompt_text(&message);
        (!text.trim().is_empty()).then_some((text, at))
    };
    let first = prompt(false);
    let last = first.as_ref().and_then(|_| prompt(true)).filter(|last| Some(last) != first.as_ref());
    (first, last.map(|(text, _)| text))
}

fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
    conn.prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))
        .ok()
        .and_then(|mut stmt| {
            stmt.query_map([], |row| row.get::<_, String>(0))
                .ok()
                .map(|mut rows| rows.any(|name| name.is_ok_and(|name| name == column)))
        })
        .unwrap_or(false)
}

/// The files the tab's session — or `subagent`'s — changed, from its
/// completed edit tool parts (`services::agent_changes`): the newest
/// [`CHANGE_TAIL`] such parts, the last `limit` changes of those.
#[allow(clippy::too_many_arguments)]
pub fn session_changes(
    db: &Path,
    directory: &str,
    since: Option<i64>,
    own: Option<&str>,
    claimed: &[String],
    subagent: Option<&str>,
    version: Option<&str>,
    limit: usize,
) -> Option<AgentChanges> {
    let conn = open_store(db)?;
    let session = match tab_session(&conn, directory, since, own, claimed, subagent)? {
        TabSession::Id(id) => id,
        TabSession::NoSubagent => return Some(AgentChanges::unavailable("no_subagent")),
        TabSession::None => return Some(AgentChanges::read(format!("new:{directory}"), Vec::new(), false, limit)),
    };
    let current = fingerprint(&conn, &session)?;
    if version == Some(current.as_str()) {
        return Some(AgentChanges {
            available: true,
            version: Some(current),
            unchanged: true,
            ..Default::default()
        });
    }
    let (messages, truncated) = v2_messages(&conn, &session, CHANGE_TAIL)?;
    let changes = messages.iter().flat_map(|(at, message)| {
        message.get("content").and_then(Value::as_array).into_iter().flatten()
            .filter(|part| part["type"] == "tool")
            .flat_map(move |part| opencode_v2_tool_changes(*at, part))
    }).collect();
    Some(AgentChanges::read(current, changes, truncated, limit))
}

/// The sessions `session` spawned, as its `agent` entries: the task its title
/// names (without the ` (@explore subagent)` OpenCode appends), the agent it
/// ran as, and whether it is at work by its own stamps ([`session_busy`]).
/// OpenCode 2.5 runs a subagent in the background — the session's turn ends
/// while it works on — so one at work is marked `background` too. A store
/// whose `session` table lacks those columns has none.
fn children(conn: &Connection, session: &str) -> Vec<TranscriptEntry> {
    let Ok(mut stmt) = conn.prepare(
        "SELECT id, title, agent, time_created, time_busy, time_idle FROM session
          WHERE parent_id = ?1 ORDER BY time_created, id LIMIT 500",
    ) else {
        return Vec::new();
    };
    stmt.query_map([session], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
            row.get::<_, i64>(3)?,
            session_busy(row.get(4)?, row.get(5)?),
        ))
    })
    .map(|rows| {
        rows.filter_map(Result::ok)
            .filter_map(|(id, title, agent, created, busy)| {
                let title = title.unwrap_or_default();
                let mut entry = agent_entry(task_of(&title), agent.as_deref(), Some(epoch_ms_to_iso(created)))?;
                entry.subagent = Some(subagent_token(&id));
                match busy {
                    Some(true) => {
                        entry.running = true;
                        entry.background = true;
                    }
                    Some(false) => entry.finished = true,
                    None => {}
                }
                Some(entry)
            })
            .collect()
    })
    .unwrap_or_default()
}

/// A child session's title without the ` (@<agent> subagent)` OpenCode ends
/// it with.
fn task_of(title: &str) -> &str {
    let title = title.trim_end();
    title
        .strip_suffix(" subagent)")
        .and_then(|rest| rest.rfind(" (@").map(|at| rest[..at].trim_end()))
        .unwrap_or(title)
}

/// Every session under `session`: its children, theirs, and so on.
fn descendants(conn: &Connection, session: &str) -> Vec<String> {
    let Ok(mut stmt) = conn.prepare(
        "WITH RECURSIVE tree(id, depth) AS (
             SELECT id, 1 FROM session WHERE parent_id = ?1
             UNION
             SELECT s.id, tree.depth + 1 FROM session s JOIN tree ON s.parent_id = tree.id
              WHERE tree.depth < ?2)
         SELECT id FROM tree LIMIT 500",
    ) else {
        return Vec::new();
    };
    stmt.query_map(rusqlite::params![session, MAX_SUBAGENT_DEPTH as i64], |row| row.get::<_, String>(0))
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

/// Moves whenever the session gains a message or a part, or either is updated
/// (a streaming answer, a finished one) — two indexed aggregates, no bodies.
fn fingerprint(conn: &Connection, session: &str) -> Option<String> {
    let (count, updated): (i64, Option<i64>) = conn.query_row(
        "SELECT count(*), max(time_updated) FROM session_message WHERE session_id = ?1",
        [session], |row| Ok((row.get(0)?, row.get(1)?)),
    ).ok()?;
    let (parts, part_at): (i64, Option<i64>) = if table_exists(conn, "session_part") {
        conn.query_row(
            "SELECT count(*), max(time_updated) FROM session_part WHERE session_id = ?1",
            [session], |row| Ok((row.get(0)?, row.get(1)?)),
        ).ok()?
    } else {
        (0, None)
    };
    Some(format!("oc2:{session}:{count}:{}:{parts}:{}", updated.unwrap_or(0), part_at.unwrap_or(0)))
}

/// The session's newest [`MESSAGE_TAIL`] messages as turns, oldest first, and
/// whether older messages exist beyond them. `thinking`: reasoning parts and
/// the turn's tool calls too (`step` entries, [`step_entry`]), paths in them
/// read against `directory`.
fn read_entries(conn: &Connection, session: &str, directory: &str, thinking: bool) -> Option<(Vec<TranscriptEntry>, bool)> {
    let (messages, truncated) = v2_messages(conn, session, MESSAGE_TAIL)?;
    let mut entries: Vec<TranscriptEntry> = messages.iter().flat_map(|(created, message)| v2_message_entries(message, *created, directory, thinking)).collect();
    keep_last_steps(&mut entries, MAX_STEPS_RUN);
    bound_step_details(&mut entries, STEP_DETAILS_CHARS);
    Some((entries, truncated))
}

/// The most `step` entries one unbroken run of them keeps: its newest. A local
/// model can make hundreds of tool calls in one turn, and the read's entry
/// limit is the conversation's, not theirs.
const MAX_STEPS_RUN: usize = 40;

/// Drop all but the newest `keep` of each run of consecutive `step` entries;
/// the first one a run keeps says how many it left out (`dropped`), so the
/// chat can say so rather than lose them silently.
fn keep_last_steps(entries: &mut Vec<TranscriptEntry>, keep: usize) {
    let mut run = 0usize;
    let mut drop = vec![false; entries.len()];
    // (index of the run's first kept step, how many were left out)
    let mut dropped: Vec<(usize, u64)> = Vec::new();
    for at in (0..entries.len()).rev() {
        if entries[at].kind == "step" {
            run += 1;
            drop[at] = run > keep;
        } else {
            if run > keep {
                dropped.push((at + 1 + (run - keep), (run - keep) as u64));
            }
            run = 0;
        }
    }
    if run > keep {
        dropped.push((run - keep, (run - keep) as u64));
    }
    for (first, count) in dropped {
        entries[first].step.get_or_insert_with(StepFacts::default).dropped = Some(count);
    }
    let mut flags = drop.into_iter();
    entries.retain(|_| !flags.next().unwrap_or(false));
}

/// The most characters the steps' details and command lines of one read carry
/// together: the newest keep theirs, older ones lose them (a local turn can
/// make hundreds of calls, and the read is polled while it works).
const STEP_DETAILS_CHARS: usize = 48 * 1024;

fn bound_step_details(entries: &mut [TranscriptEntry], budget: usize) {
    let mut used = 0usize;
    for facts in entries.iter_mut().rev().filter_map(|entry| entry.step.as_mut()) {
        let size = facts.detail.as_deref().map_or(0, str::len) + facts.command.as_deref().map_or(0, str::len);
        if used + size > budget {
            facts.detail = None;
            facts.command = None;
        } else {
            used += size;
        }
    }
}

/// Public V2 message shapes: user text is direct, assistant content is typed.
/// Synthetic/system/compaction records never become user turns. Query by seq
/// (the durable admission order), not IDs that can precede queued prompts.
/// The kind is the row's `type` column — `data` holds no `type` of its own
/// (OpenCode 2.1.3) — put back into the message as `type`. An assistant
/// message's `session_part` rows, when it has any, are its `content`, as
/// OpenCode reads them back: 2.2.4 still writes inline and only keeps part rows
/// up to date, for a later release to move `content` there and leave it empty.
fn v2_messages(conn: &Connection, session: &str, tail: i64) -> Option<(Vec<(i64, Value)>, bool)> {
    let mut stmt = conn.prepare(
        "SELECT id, time_created, type, data FROM session_message WHERE session_id = ?1
         ORDER BY seq DESC LIMIT ?2",
    ).ok()?;
    let mut rows: Vec<(String, i64, Option<String>, String)> = stmt.query_map(rusqlite::params![session, tail + 1], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
    }).ok()?.filter_map(Result::ok).collect();
    let truncated = rows.len() as i64 > tail;
    rows.truncate(tail as usize);
    rows.reverse();
    let mut parts = table_exists(conn, "session_part").then(|| {
        conn.prepare("SELECT data FROM session_part WHERE message_id = ?1 ORDER BY ordinal")
    }).transpose().ok()?;
    let messages = rows.into_iter().filter_map(|(id, at, kind, data)| {
        let mut message: Value = serde_json::from_str(&data).ok()?;
        if let (Some(kind), Some(fields)) = (kind, message.as_object_mut()) {
            fields.entry("type").or_insert(Value::String(kind));
        }
        if message["type"] == "assistant" && message.get("content").is_some() {
            let content: Vec<Value> = parts.as_mut().and_then(|stmt| {
                let rows = stmt.query_map([&id], |row| row.get::<_, String>(0)).ok()?;
                Some(rows.filter_map(Result::ok).filter_map(|part| serde_json::from_str(&part).ok()).collect())
            }).unwrap_or_default();
            if !content.is_empty() {
                message["content"] = Value::Array(content);
            }
        }
        Some((at, message))
    }).collect();
    Some((messages, truncated))
}

fn v2_message_entries(message: &Value, created: i64, directory: &str, thinking: bool) -> Vec<TranscriptEntry> {
    let finished = message.pointer("/time/completed").is_some_and(|t| !t.is_null());
    match message["type"].as_str() {
        Some("user") => transcript_entry("prompt", &prompt_text(message), Some(epoch_ms_to_iso(created)))
            .into_iter().collect(),
        // The message still streaming: only its tool calls, which are the
        // turn's progress; its text waits until it is finished.
        Some("assistant") if !finished && thinking => message["content"].as_array().into_iter().flatten()
            .filter_map(|part| step_entry(part, created, directory))
            .collect(),
        Some("assistant") if finished => {
            let mut entries: Vec<_> = message["content"].as_array().into_iter().flatten()
                .filter_map(|part| {
                    if thinking && part["type"] == "tool" {
                        return step_entry(part, created, directory);
                    }
                    let role = part_role(part, thinking)?;
                    transcript_entry(role, part["text"].as_str()?, Some(epoch_ms_to_iso(created)))
                })
                .collect();
            // Why the turn ended early (a usage limit, a rejected key).
            if let Some(text) = message.pointer("/error/message").and_then(Value::as_str) {
                entries.extend(transcript_entry("answer", text, Some(epoch_ms_to_iso(created))));
            }
            entries
        }
        _ => Vec::new(),
    }
}

/// A `tool` part as a `step` entry: the tool's name as its `role`, and as its
/// text what it worked on — a file (relative to `directory`, else its leaf), a
/// search pattern, an address, or the description a shell call gives itself;
/// never a shell command line, which the phone's chat may only see masked.
/// `running` until the call has its result, `error` when it ended in one.
/// A `task` call is left out: its subagent is an `agent` entry.
fn step_entry(part: &Value, created: i64, directory: &str) -> Option<TranscriptEntry> {
    let tool = part["name"].as_str().or_else(|| part["tool"].as_str())?.trim();
    // A subagent is its `agent` entry (`children`), not a step.
    if tool.is_empty() || tool == "task" || tool == "subagent" {
        return None;
    }
    let state = &part["state"];
    let input = |key: &str| state.pointer(&format!("/input/{key}")).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let shell = matches!(tool, "bash" | "shell");
    let subject = if shell {
        input("description").map(str::to_string)
    } else if tool == "skill" {
        // The skill it loaded: OpenCode 2 names it `id`, 1.x `name`.
        input("id").or_else(|| input("name")).map(str::to_string)
    } else {
        input("filePath").or_else(|| input("path")).or_else(|| input("file_path")).map(|path| step_path(path, directory))
            .or_else(|| input("pattern").map(str::to_string))
            .or_else(|| input("url").or_else(|| input("query")).map(str::to_string))
            .or_else(|| state["title"].as_str().map(str::trim).filter(|t| !t.is_empty()).map(|t| step_path(t, directory)))
    };
    let at = part.pointer("/time/start").or_else(|| part.pointer("/time/created")).or_else(|| state.pointer("/time/start")).and_then(Value::as_i64).unwrap_or(created);
    let subject = subject.filter(|text| !text.is_empty());
    let mut entry = transcript_entry("step", subject.as_deref().unwrap_or(tool), Some(epoch_ms_to_iso(at)))?;
    entry.text = entry.text.lines().next().unwrap_or_default().chars().take(STEP_CHARS).collect();
    entry.role = Some(tool.to_string());
    match state["status"].as_str() {
        Some("completed") => {}
        Some("error") => entry.error = true,
        _ => entry.running = true,
    }
    entry.step = Some(step_facts(part, tool)).filter(|facts| !facts.is_empty());
    Some(entry)
}

/// What a tool part came to, as far as it says: how long it ran, the lines an
/// edit or write added and removed, a search's hits, a shell's exit code and
/// command line, the to-dos done, and a few lines of detail — a shell's output
/// tail, a search's first hits, or the error. OpenCode 2 keeps the call's
/// times on the part (`time.ran`/`created` → `completed`) and its output as
/// `state.content` text items; 1.x kept `state.time.start/end` and
/// `state.output`. Raw here: the phone's API masks the command and detail.
fn step_facts(part: &Value, tool: &str) -> StepFacts {
    let state = &part["state"];
    let meta = &state["metadata"];
    let mut facts = StepFacts::default();
    let start = part.pointer("/time/ran").or_else(|| part.pointer("/time/created")).or_else(|| state.pointer("/time/start")).and_then(Value::as_i64);
    let end = part.pointer("/time/completed").or_else(|| state.pointer("/time/end")).and_then(Value::as_i64);
    if let (Some(start), Some(end)) = (start, end) {
        facts.ms = u64::try_from(end - start).ok();
    }
    let input = |key: &str| state.pointer(&format!("/input/{key}")).and_then(Value::as_str);
    match tool {
        "bash" | "shell" => {
            facts.exit = meta["exit"].as_i64();
            facts.command = input("command").and_then(|command| command.lines().map(str::trim).find(|line| !line.is_empty()))
                .map(|line| line.chars().take(STEP_COMMAND_CHARS).collect());
        }
        "edit" | "write" | "patch" | "multiedit" | "apply_patch" => {
            if let Some((added, removed)) = edit_counts(state, tool) {
                facts.added = Some(added);
                facts.removed = Some(removed);
            }
        }
        "grep" | "glob" | "codesearch" => facts.matches = meta["matches"].as_u64().or_else(|| meta["count"].as_u64()),
        "todowrite" => {
            if let Some(todos) = meta["todos"].as_array().or_else(|| state.pointer("/input/todos").and_then(Value::as_array)) {
                facts.total = Some(todos.len() as u64);
                facts.done = Some(todos.iter().filter(|todo| todo["status"] == "completed").count() as u64);
            }
        }
        _ => {}
    }
    let error = state["error"].as_str().or_else(|| state.pointer("/error/message").and_then(Value::as_str));
    facts.detail = match (error, tool) {
        (Some(error), _) => Some(head_lines(error, STEP_DETAIL_LINES)),
        (None, "bash" | "shell") => tool_output(state).map(|output| tail_lines(&output, STEP_DETAIL_LINES)),
        (None, "grep" | "glob" | "codesearch") => tool_output(state).map(|output| head_lines(&output, STEP_DETAIL_LINES)),
        _ => None,
    }
    .filter(|detail| !detail.trim().is_empty());
    facts
}

/// The longest command line a step keeps.
const STEP_COMMAND_CHARS: usize = 400;
/// The most lines and characters of a step's detail.
const STEP_DETAIL_LINES: usize = 12;
const STEP_DETAIL_CHARS: usize = 1500;

/// What a tool call gave back as text: OpenCode 2's `content` text items
/// (without the `<tool-repair>` note it puts before a renamed call's
/// output), else 1.x's `output`, else the shell's `metadata.output`.
fn tool_output(state: &Value) -> Option<String> {
    if let Some(items) = state["content"].as_array() {
        let text: Vec<&str> = items.iter()
            .filter(|item| item["type"] == "text")
            .filter_map(|item| item["text"].as_str())
            .filter(|text| !text.trim_start().starts_with("<tool-repair>"))
            .collect();
        if !text.is_empty() {
            return Some(text.join("\n"));
        }
    }
    state["output"].as_str().or_else(|| state.pointer("/metadata/output").and_then(Value::as_str)).map(str::to_string)
}

/// The lines an edit added and removed: OpenCode 2's per-file `additions` /
/// `deletions` (or its patch counted), 1.x's `filediff`/`diff`, and for a
/// write with no diff the lines of a new file it wrote.
fn edit_counts(state: &Value, tool: &str) -> Option<(u64, u64)> {
    let meta = &state["metadata"];
    let files: Vec<&Value> = match meta["files"].as_array() {
        Some(files) => files.iter().collect(),
        None => meta.get("filediff").filter(|diff| diff.is_object()).into_iter().collect(),
    };
    let counted: Vec<(u64, u64)> = files.iter().filter_map(|file| match (file["additions"].as_u64(), file["deletions"].as_u64()) {
        (Some(added), Some(removed)) => Some((added, removed)),
        _ => file["patch"].as_str().map(patch_counts),
    }).collect();
    if !counted.is_empty() {
        return Some(counted.iter().fold((0, 0), |(a, r), (added, removed)| (a + added, r + removed)));
    }
    if let Some(diff) = meta["diff"].as_str() {
        return Some(patch_counts(diff));
    }
    if tool == "write" && meta["exists"] != true {
        let content = state.pointer("/input/content").and_then(Value::as_str)?;
        return Some((content.lines().count() as u64, 0));
    }
    None
}

/// The `+` and `-` lines of a unified diff, its `+++`/`---` headers left out.
fn patch_counts(patch: &str) -> (u64, u64) {
    patch.lines().fold((0, 0), |(added, removed), line| {
        if line.starts_with('+') && !line.starts_with("+++") {
            (added + 1, removed)
        } else if line.starts_with('-') && !line.starts_with("---") {
            (added, removed + 1)
        } else {
            (added, removed)
        }
    })
}

/// The first `lines` lines of `text` (terminal escapes taken out), within
/// [`STEP_DETAIL_CHARS`].
fn head_lines(text: &str, lines: usize) -> String {
    let plain = strip_escapes(text);
    let kept: Vec<&str> = plain.lines().take(lines).collect();
    kept.join("\n").chars().take(STEP_DETAIL_CHARS).collect()
}

/// The last `lines` lines of `text` (terminal escapes taken out), within
/// [`STEP_DETAIL_CHARS`] counted from the end.
fn tail_lines(text: &str, lines: usize) -> String {
    let plain = strip_escapes(text);
    let all: Vec<&str> = plain.trim_end().lines().collect();
    let tail = all[all.len().saturating_sub(lines)..].join("\n");
    let skip = tail.chars().count().saturating_sub(STEP_DETAIL_CHARS);
    tail.chars().skip(skip).collect()
}

/// `text` without CSI/OSC terminal escapes and other control characters
/// (tabs and newlines stay).
fn strip_escapes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.peek() {
                Some('[') => {
                    chars.next();
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                            break;
                        }
                    }
                }
                _ => {
                    chars.next();
                }
            },
            c if c.is_control() && c != '\n' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

/// The most characters of a step's text, one line.
const STEP_CHARS: usize = 160;

/// A path a tool named: relative to `directory` when inside it, a bare leaf
/// when it is some other absolute path, as given otherwise.
fn step_path(path: &str, directory: &str) -> String {
    let given = Path::new(path);
    if !given.is_absolute() {
        return path.to_string();
    }
    match given.strip_prefix(directory) {
        Ok(inside) if !inside.as_os_str().is_empty() => inside.to_string_lossy().into_owned(),
        _ => given.file_name().map(|leaf| leaf.to_string_lossy().into_owned()).unwrap_or_default(),
    }
}

/// The entry kind an assistant part is shown as: a text part an `answer`, a
/// reasoning part `thinking` when the read asks for it; anything else none.
fn part_role(part: &Value, thinking: bool) -> Option<&'static str> {
    match part.get("type").and_then(Value::as_str)? {
        "text" => Some("answer"),
        "reasoning" if thinking => Some("thinking"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_tmp(prefix: &str) -> PathBuf {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("{prefix}-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A store with OpenCode 2's own table shapes (the columns this reads, plus
    /// the account table whose presence is why only the session and message
    /// tables are read).
    fn store() -> (PathBuf, Connection) {
        let dir = unique_tmp(concat!(crate::app_slug!(), "-opencode-store"));
        let db = dir.join("opencode.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute_batch(
            "CREATE TABLE account (id TEXT PRIMARY KEY, access_token TEXT NOT NULL);
             INSERT INTO account VALUES ('a', 'secret-token');
             CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT,
               time_created INTEGER, time_updated INTEGER, time_archived INTEGER, title TEXT, agent TEXT);
             CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
               time_created INTEGER, time_updated INTEGER, data TEXT);",
        )
        .unwrap();
        (db, conn)
    }

    fn session(conn: &Connection, id: &str, parent: Option<&str>, dir: &str, updated: i64, archived: Option<i64>) {
        conn.execute(
            "INSERT INTO session_v2 VALUES (?1, ?2, ?3, ?4, ?4, ?5, NULL, NULL)",
            rusqlite::params![id, parent, dir, updated, archived],
        )
        .unwrap();
    }

    /// One `session_message` row, its `seq` the moment `at`.
    fn message(conn: &Connection, id: &str, session: &str, at: i64, kind: &str, data: Value) {
        conn.execute(
            "INSERT INTO session_message VALUES (?1, ?2, ?3, ?4, ?4, ?4, ?5)",
            rusqlite::params![id, session, kind, at, data.to_string()],
        )
        .unwrap();
    }

    fn prompt(conn: &Connection, id: &str, session: &str, at: i64, text: &str) {
        message(conn, id, session, at, "user", serde_json::json!({ "text": text }));
    }

    fn answer(conn: &Connection, id: &str, session: &str, at: i64, text: &str) {
        let content = serde_json::json!([{ "type": "text", "text": text }]);
        message(conn, id, session, at, "assistant", serde_json::json!({ "content": content, "time": { "completed": at + 1 } }));
    }

    fn kinds(t: &AgentTranscript) -> Vec<(&str, &str)> {
        t.entries.iter().map(|e| (e.kind.as_str(), e.text.as_str())).collect()
    }

    #[test]
    fn the_assistant_scope_reads_its_local_model_store() {
        let assistant = Some(crate::storage::ASSISTANT_SCOPE);
        assert_eq!(db_path_for(assistant), local_model_db_path_for(assistant));
        assert_eq!(db_path_for(Some("Assistant")), local_model_db_path_for(Some("Assistant")));
        assert_ne!(db_path_for(Some("p1")), local_model_db_path_for(Some("p1")));
        assert_ne!(db_path_for(None), local_model_db_path_for(None));
    }

    #[test]
    fn structured_messages_are_read_in_admission_order() {
        use serde_json::json;
        let (db, conn) = store();
        conn.execute_batch(
            "INSERT INTO session_v2 VALUES ('ses_v2', NULL, 'v2', 20, 30, NULL, 'Test', 'build');
             INSERT INTO session_v2 VALUES ('ses_child', 'ses_v2', 'v2', 21, 30, NULL, 'Explore', 'explore');",
        ).unwrap();
        // The kind is the row's `type` column; OpenCode 2.1.3 keeps none in `data`.
        for (seq, at, kind, data) in [
            (1, 30, "user", json!({"text":"question"})),
            (2, 20, "assistant", json!({"content":[{"type":"reasoning","text":"hidden"},{"type":"text","text":"answer"}],"time":{"completed":40}})),
            (3, 40, "synthetic", json!({"text":"hidden context"})),
            (4, 50, "assistant", json!({"content":[{"type":"text","text":"still streaming"}],"time":{}})),
            (5, 60, "assistant", json!({"content":[{"type":"tool","name":"edit","time":{"completed":61},"state":{"status":"completed","metadata":{"files":[{"file":"file.rs","patch":"@@ -1 +1 @@\n-old\n+new","status":"modified"}]}}}],"time":{"completed":62}})),
            (6, 70, "assistant", json!({"content":[
                {"type":"tool","name":"edit","time":{"completed":71},"state":{"status":"completed","input":{"filePath":"lib.rs","oldString":"a","newString":"b"},"metadata":{"diff":"Index: lib.rs\n--- lib.rs\n+++ lib.rs\n@@ -1 +1 @@\n-a\n+b\n"}}},
                {"type":"tool","name":"write","time":{"completed":72},"state":{"status":"completed","input":{"filePath":"new.rs","content":"fn x() {}\n"},"metadata":{"exists":false}}},
            ],"time":{"completed":73}})),
            // What 2.2.4 stores for a `write`: `path`, no `metadata.files`.
            (7, 75, "assistant", json!({"content":[
                {"type":"tool","name":"write","time":{"completed":76},"state":{"status":"completed","input":{"path":"created.txt","content":"one\ntwo\n"},"content":[{"type":"text","text":"Created file successfully: created.txt"}],"metadata":{"truncated":false}}},
                {"type":"tool","name":"write","time":{"completed":77},"state":{"status":"completed","input":{"path":"again.txt","content":"three\n"},"content":[{"type":"text","text":"Wrote file successfully: again.txt"}],"metadata":{"truncated":false}}},
                {"type":"tool","name":"write","time":{"completed":78},"state":{"status":"error","input":{"path":"refused.txt","content":"x"},"error":{"type":"permission.rejected","message":"no"}}},
            ],"time":{"completed":79}})),
            (8, 80, "idle", json!({"outcome":"succeeded"})),
        ] {
            conn.execute("INSERT INTO session_message VALUES (?1, 'ses_v2', ?2, ?3, ?4, ?4, ?5)",
                rusqlite::params![format!("msg_{seq}"), kind, seq, at, data.to_string()]).unwrap();
        }
        assert!(resumable_session(&db, "ses_v2"));
        assert!(!resumable_session(&db, "ses_child"));
        let transcript = session_transcript(&db, "v2", None, Some("ses_v2"), None, None, 100).unwrap();
        let turns: Vec<_> = kinds(&transcript).into_iter().filter(|(kind, _)| *kind != "agent").collect();
        assert_eq!(turns, [("prompt", "question"), ("answer", "answer")]);
        assert!(transcript.entries.iter().any(|e| e.kind == "agent" && e.subagent.is_some()));
        assert!(session_transcript(&db, "v2", None, Some("ses_v2"), None, transcript.version.as_deref(), 100).unwrap().unchanged);
        let changes = session_changes(&db, "v2", None, Some("ses_v2"), &[], None, None, 100).unwrap();
        let mut changed: Vec<_> = changes.changes.iter().map(|c| (c.path.as_str(), c.kind.as_str())).collect();
        changed.sort();
        assert_eq!(changed, [("again.txt", "write"), ("created.txt", "add"), ("file.rs", "edit"), ("lib.rs", "edit"), ("new.rs", "add")]);
        let created = changes.changes.iter().find(|c| c.path == "created.txt").unwrap();
        assert_eq!((created.added, created.diff.as_str()), (2, "@@ -0,0 +1,2 @@\n+one\n+two\n"));
        // Opening the read-only adapter creates no persistent views or tables.
        let views: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'view'", [], |r| r.get(0)).unwrap();
        assert_eq!(views, 0);
    }

    #[test]
    fn the_1x_tables_are_never_read() {
        use serde_json::json;
        let (db, conn) = store();
        // What OpenCode 2 leaves of a store it migrated: the 1.x tables beside
        // its own. A session only they hold is not one.
        conn.execute_batch(
            "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL,
               time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
             CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
               time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
             CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
               time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
             INSERT INTO session VALUES ('ses_old', NULL, '/p', 900, 900, NULL);",
        )
        .unwrap();
        conn.execute("INSERT INTO message VALUES ('m0', 'ses_old', 900, 900, ?1)", [json!({"role": "user"}).to_string()]).unwrap();
        conn.execute("INSERT INTO part VALUES ('p0', 'm0', 'ses_old', 900, 900, ?1)", [json!({"type": "text", "text": "1.x prompt"}).to_string()])
            .unwrap();
        session(&conn, "ses_new", None, "/p", 100, None);
        prompt(&conn, "u1", "ses_new", 100, "2.x prompt");
        let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
        assert_eq!(kinds(&t), [("prompt", "2.x prompt")]);
        assert!(!resumable_session(&db, "ses_old"));
        let (chats, _) = folder_chats(&db, "/p", 0, 10, 10).unwrap();
        assert_eq!(chats.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["ses_new"]);

        // A store only 1.x wrote is no store.
        conn.execute_batch("DROP TABLE session_v2; DROP TABLE session_message;").unwrap();
        assert!(session_transcript(&db, "/p", None, None, None, None, 120).is_none());
        assert!(!resumable_session(&db, "ses_old"));
    }

    #[test]
    fn a_thinking_read_keeps_its_reasoning_content() {
        use serde_json::json;
        let (db, conn) = store();
        session(&conn, "ses_v2", None, "v2", 20, None);
        prompt(&conn, "msg_1", "ses_v2", 1, "question");
        message(&conn, "msg_2", "ses_v2", 2, "assistant",
            json!({"content": [{"type": "reasoning", "text": "pondering"}, {"type": "text", "text": "answer"}], "time": {"completed": 40}}));
        let plain = session_transcript(&db, "v2", None, Some("ses_v2"), None, None, 100).unwrap();
        assert_eq!(kinds(&plain), [("prompt", "question"), ("answer", "answer")]);
        let thinking = session_transcript_with(&db, "v2", None, Some("ses_v2"), &[], None, None, 100, true).unwrap();
        assert_eq!(kinds(&thinking), [("prompt", "question"), ("thinking", "pondering"), ("answer", "answer")]);
        // One read's version never passes for the other's.
        assert_ne!(plain.version, thinking.version);
        assert!(!session_transcript_with(&db, "v2", None, Some("ses_v2"), &[], None, plain.version.as_deref(), 100, true).unwrap().unchanged);
        assert!(session_transcript_with(&db, "v2", None, Some("ses_v2"), &[], None, thinking.version.as_deref(), 100, true).unwrap().unchanged);
    }

    #[test]
    fn a_thinking_read_shows_the_turns_tool_calls_as_steps_the_running_one_too() {
        use serde_json::json;
        let (db, conn) = store();
        let root = if cfg!(windows) { r"C:\" } else { "/" };
        let dir_path = Path::new(root).join("work").join("p");
        let dir = dir_path.to_str().unwrap();
        let file = |path: &Path| path.to_string_lossy().into_owned();
        let slides = file(&dir_path.join("slides").join("a.tex"));
        let comments = file(&dir_path.join("comments.txt"));
        let elsewhere = file(&Path::new(root).join("elsewhere").join("notes.md"));
        session(&conn, "ses_s", None, dir, 20, None);
        prompt(&conn, "msg_1", "ses_s", 1, "check the slides");
        message(&conn, "msg_2", "ses_s", 2, "assistant", json!({"content": [
            {"type": "tool", "name": "read", "state": {"status": "completed", "input": {"filePath": slides}}},
            {"type": "tool", "name": "bash", "state": {"status": "completed", "input": {"command": "rm -rf /secret/x", "description": "Clean the build"}}},
            {"type": "tool", "name": "read", "state": {"status": "error", "input": {"filePath": elsewhere}}},
            {"type": "tool", "name": "task", "state": {"status": "completed", "input": {"description": "Explore"}}},
            {"type": "tool", "name": "skill", "state": {"status": "completed", "input": {"id": "pdf"}}},
            {"type": "tool", "name": "skill", "state": {"status": "completed", "input": {"name": "docx"}}},
            {"type": "text", "text": "Reading done."},
        ], "time": {"completed": 40}}));
        // Still streaming: its tool calls show, its text does not yet.
        message(&conn, "msg_3", "ses_s", 3, "assistant", json!({"content": [
            {"type": "tool", "name": "grep", "state": {"status": "completed", "input": {"pattern": "TODO"}}},
            {"type": "tool", "name": "edit", "state": {"status": "running", "input": {"filePath": comments}}},
            {"type": "text", "text": "half an answ"},
        ], "time": {"completed": null}}));
        let plain = session_transcript(&db, dir, None, Some("ses_s"), None, None, 100).unwrap();
        assert_eq!(kinds(&plain), [("prompt", "check the slides"), ("answer", "Reading done.")]);
        let read = session_transcript_with(&db, dir, None, Some("ses_s"), &[], None, None, 100, true).unwrap();
        assert_eq!(kinds(&read), [
            ("prompt", "check the slides"),
            ("step", file(&Path::new("slides").join("a.tex")).as_str()),
            ("step", "Clean the build"),
            ("step", "notes.md"),
            ("step", "pdf"),
            ("step", "docx"),
            ("answer", "Reading done."),
            ("step", "TODO"),
            ("step", "comments.txt"),
        ]);
        let steps: Vec<_> = read.entries.iter().filter(|e| e.kind == "step").map(|e| (e.role.as_deref().unwrap(), e.running, e.error)).collect();
        assert_eq!(steps, [("read", false, false), ("bash", false, false), ("read", false, true), ("skill", false, false), ("skill", false, false), ("grep", false, false), ("edit", true, false)]);
        assert!(!read.entries.iter().any(|e| e.text.contains("rm -rf")), "a shell command line never shows");
    }

    #[test]
    fn a_long_run_of_steps_keeps_its_newest() {
        let step = |text: &str| TranscriptEntry { kind: "step".into(), text: text.into(), ..Default::default() };
        let other = |kind: &str| TranscriptEntry { kind: kind.into(), text: kind.into(), ..Default::default() };
        let mut entries = vec![other("prompt"), step("a"), step("b"), step("c"), other("answer"), step("d")];
        keep_last_steps(&mut entries, 2);
        let texts: Vec<_> = entries.iter().map(|e| e.text.as_str()).collect();
        assert_eq!(texts, ["prompt", "b", "c", "answer", "d"]);
        // The first step kept says how many earlier ones were left out.
        let dropped: Vec<_> = entries.iter().map(|e| e.step.as_ref().and_then(|f| f.dropped)).collect();
        assert_eq!(dropped, [None, Some(1), None, None, None]);
        let mut leading = vec![step("a"), step("b"), step("c"), other("answer")];
        keep_last_steps(&mut leading, 1);
        assert_eq!(leading[0].text, "c");
        assert_eq!(leading[0].step.as_ref().and_then(|f| f.dropped), Some(2));
    }

    #[test]
    fn a_steps_facts_come_from_opencode_2s_stored_part() {
        use serde_json::json;
        let facts = |part: Value| step_facts(&part, part["name"].as_str().unwrap());
        // Shapes as OpenCode 2.4 stores them (`session_part`).
        let shell = facts(json!({"type": "tool", "name": "shell", "time": {"created": 1000, "ran": 1100, "completed": 4300},
            "state": {"status": "completed", "input": {"command": "  \nnpx vitest run src/a.test.ts\necho done", "description": "Run the tests"},
                "content": [{"type": "text", "text": "<tool-repair>\nThere is no \"bash\" tool.\n</tool-repair>"},
                            {"type": "text", "text": "\u{1b}[31m FAIL\u{1b}[0m a.test.ts\n Tests 1 failed\n"}],
                "metadata": {"status": "completed", "exit": 1, "truncated": false}}}));
        assert_eq!(shell.ms, Some(3200));
        assert_eq!(shell.exit, Some(1));
        assert_eq!(shell.command.as_deref(), Some("npx vitest run src/a.test.ts"));
        assert_eq!(shell.detail.as_deref(), Some(" FAIL a.test.ts\n Tests 1 failed"));

        let edit = facts(json!({"type": "tool", "name": "edit", "state": {"status": "completed", "input": {"path": "a.rs"},
            "metadata": {"files": [{"file": "a.rs", "patch": "", "additions": 29, "deletions": 15}, {"file": "b.rs", "patch": "--- b.rs\n+++ b.rs\n@@\n-x\n+y\n+z"}]}}}));
        assert_eq!((edit.added, edit.removed), (Some(31), Some(16)));
        let old_edit = facts(json!({"type": "tool", "name": "edit", "state": {"status": "completed", "metadata": {"diff": "--- a\n+++ a\n@@ -1 +1 @@\n-a\n+b\n"}}}));
        assert_eq!((old_edit.added, old_edit.removed), (Some(1), Some(1)));
        let new_file = facts(json!({"type": "tool", "name": "write", "state": {"status": "completed", "input": {"path": "n.txt", "content": "one\ntwo\n"}, "metadata": {"exists": false}}}));
        assert_eq!((new_file.added, new_file.removed), (Some(2), Some(0)));

        let grep = facts(json!({"type": "tool", "name": "grep", "state": {"status": "completed", "input": {"pattern": "x"},
            "content": [{"type": "text", "text": "Found 9 matches\na.rs:\n  Line 1: x"}], "metadata": {"matches": 9}}}));
        assert_eq!(grep.matches, Some(9));
        assert_eq!(grep.detail.as_deref(), Some("Found 9 matches\na.rs:\n  Line 1: x"));
        assert_eq!(facts(json!({"type": "tool", "name": "glob", "state": {"status": "completed", "metadata": {"count": 2}}})).matches, Some(2));

        let todos = facts(json!({"type": "tool", "name": "todowrite", "state": {"status": "completed",
            "metadata": {"todos": [{"status": "completed"}, {"status": "in_progress"}, {"status": "pending"}]}}}));
        assert_eq!((todos.done, todos.total), (Some(1), Some(3)));

        let failed = facts(json!({"type": "tool", "name": "edit", "time": {"created": 5, "completed": 9}, "state": {"status": "error", "input": {"path": "w.txt"},
            "error": {"type": "tool.execution", "message": "Could not find oldString in w.txt.\n\nThe closest lines"}}}));
        assert_eq!(failed.detail.as_deref(), Some("Could not find oldString in w.txt.\n\nThe closest lines"));
        assert_eq!(failed.ms, Some(4));
        // A read says nothing more than its path: no facts, no field.
        assert!(facts(json!({"type": "tool", "name": "read", "state": {"status": "completed", "input": {"path": "a"}, "content": [{"type": "text", "text": "file body"}]}})).is_empty());
    }

    #[test]
    fn a_shells_output_keeps_its_tail_and_the_reads_details_stay_within_their_budget() {
        let long: String = (1..=40).map(|n| format!("line {n}\n")).collect();
        let tail = tail_lines(&long, STEP_DETAIL_LINES);
        assert_eq!(tail.lines().count(), STEP_DETAIL_LINES);
        assert!(tail.ends_with("line 40"));
        assert_eq!(strip_escapes("a\u{1b}]0;title\u{7}b\u{1b}[1;32mc\rd"), "abcd");
        let with = |detail: &str| TranscriptEntry { kind: "step".into(), step: Some(StepFacts { detail: Some(detail.into()), ..Default::default() }), ..Default::default() };
        let mut entries = vec![with("old one"), with("newer"), with("newest")];
        bound_step_details(&mut entries, 12);
        let kept: Vec<_> = entries.iter().map(|e| e.step.as_ref().unwrap().detail.as_deref()).collect();
        assert_eq!(kept, [None, Some("newer"), Some("newest")]);
    }

    #[test]
    fn reads_the_newest_top_level_session_of_the_folder_as_prompts_and_answers() {
        let (db, conn) = store();
        let dir = "/work/project";
        session(&conn, "ses_old", None, dir, 100, None);
        session(&conn, "ses_new", None, dir, 300, None);
        session(&conn, "ses_child", Some("ses_new"), dir, 900, None);
        session(&conn, "ses_archived", None, dir, 800, Some(801));
        session(&conn, "ses_elsewhere", None, "/work/other", 950, None);
        prompt(&conn, "m0", "ses_old", 10, "old prompt");
        prompt(&conn, "m1", "ses_new", 1_000, "fix the tests");
        answer(&conn, "m2", "ses_new", 3_000, "Fixed.");

        let t = session_transcript(&db, dir, None, None, None, None, 120).unwrap();
        assert!(t.available);
        assert_eq!(kinds(&t), vec![("prompt", "fix the tests"), ("answer", "Fixed.")]);
        assert_eq!(t.entries[0].at.as_deref(), Some("1970-01-01T00:00:01.000Z"));
        assert_eq!(t.entries[1].at.as_deref(), Some("1970-01-01T00:00:03.000Z"));
        assert!(!t.truncated);
    }

    #[test]
    fn a_message_ended_by_an_error_shows_it_after_its_text() {
        let (db, conn) = store();
        session(&conn, "s", None, "/p", 1, None);
        prompt(&conn, "m1", "s", 1_000, "go");
        message(&conn, "m2", "s", 2_000, "assistant", serde_json::json!({"content": [], "time": {"completed": 2_500},
            "error": {"type": "provider.error", "message": "Usage limit reached. Try again at 3:20 PM."}}));
        let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
        assert_eq!(kinds(&t), vec![("prompt", "go"), ("answer", "Usage limit reached. Try again at 3:20 PM.")]);
    }

    #[test]
    fn a_folder_with_no_session_is_a_fresh_empty_chat_and_a_missing_store_is_none() {
        let (db, _conn) = store();
        let t = session_transcript(&db, "/nothing/here", None, None, None, None, 120).unwrap();
        assert!(t.available && t.entries.is_empty());
        assert!(session_transcript(&db.with_file_name("absent.db"), "/p", None, None, None, None, 120).is_none());
    }

    #[test]
    fn a_windows_folder_is_also_looked_up_with_forward_slashes() {
        let spellings = folder_spellings(r"C:\Users\me\proj", r"C:\Users\Me\proj", true);
        assert_eq!(spellings[2], "C:/Users/me/proj");
        assert_eq!(spellings[3], "C:/Users/Me/proj");
        let (given, real) = (r"/odd\name", r"/real\name");
        assert_eq!(folder_spellings(given, real, false), [given, real, given, real]);
    }

    #[test]
    fn a_fresh_tab_reads_only_sessions_created_since_its_launch() {
        let (db, conn) = store();
        session(&conn, "ses_before", None, "/p", 100, None);
        prompt(&conn, "m0", "ses_before", 100, "yesterday's chat");
        let fresh = session_transcript(&db, "/p", Some(500), None, None, None, 120).unwrap();
        assert!(fresh.available && fresh.entries.is_empty());
        session(&conn, "ses_mine", None, "/p", 600, None);
        prompt(&conn, "m1", "ses_mine", 600, "new question");
        let mine = session_transcript(&db, "/p", Some(500), None, None, fresh.version.as_deref(), 120).unwrap();
        assert_eq!(kinds(&mine), vec![("prompt", "new question")]);
    }

    /// Three tabs launched together, one prompted: the other two read no
    /// session rather than its — and once one of them prompts without a
    /// record yet, its own.
    #[test]
    fn a_fresh_tab_never_reads_a_session_another_tab_claimed() {
        let (db, conn) = store();
        session(&conn, "ses_sibling", None, "/p", 600, None);
        prompt(&conn, "m1", "ses_sibling", 600, "their prompt");
        let claimed = ["ses_sibling".to_string()];
        let read = |claimed: &[String]| session_transcript_with(&db, "/p", Some(500), None, claimed, None, None, 120, false).unwrap();
        assert_eq!(kinds(&read(&[])), vec![("prompt", "their prompt")]);
        let none = read(&claimed);
        assert!(none.available && none.entries.is_empty());
        session(&conn, "ses_mine", None, "/p", 700, None);
        prompt(&conn, "m2", "ses_mine", 700, "my prompt");
        prompt(&conn, "m3", "ses_sibling", 800, "their newer prompt");
        conn.execute("UPDATE session_v2 SET time_updated = 800 WHERE id = 'ses_sibling'", []).unwrap();
        assert_eq!(kinds(&read(&claimed)), vec![("prompt", "my prompt")]);
        let changes = session_changes(&db, "/p", Some(500), None, &claimed, None, None, 100).unwrap();
        assert!(changes.available);
    }

    #[test]
    fn a_tab_reads_its_recorded_session_not_its_siblings_newer_one() {
        let (db, conn) = store();
        session(&conn, "ses_mine", None, "/p", 100, None);
        session(&conn, "ses_sibling", None, "/p", 900, None);
        session(&conn, "ses_kid", Some("ses_mine"), "/p", 950, None);
        session(&conn, "ses_shelved", None, "/p", 50, Some(60));
        prompt(&conn, "m1", "ses_mine", 100, "my prompt");
        prompt(&conn, "m2", "ses_sibling", 100, "their prompt");
        let mine = session_transcript(&db, "/p", None, Some("ses_mine"), None, None, 120).unwrap();
        assert_eq!(kinds(&mine), vec![("prompt", "my prompt")]);
        // A record naming a child, an archived or a vanished session falls
        // back to the folder's newest.
        for stale in ["ses_kid", "ses_shelved", "ses_gone"] {
            let t = session_transcript(&db, "/p", None, Some(stale), None, None, 120).unwrap();
            assert_eq!(kinds(&t), vec![("prompt", "their prompt")], "{stale}");
        }
        assert!(resumable_session(&db, "ses_mine"));
        assert!(!resumable_session(&db, "ses_kid") && !resumable_session(&db, "ses_shelved") && !resumable_session(&db, "ses_gone"));
        assert!(!resumable_session(&db.with_file_name("absent.db"), "ses_mine"));
    }

    #[test]
    fn an_unchanged_session_answers_unchanged_and_a_new_message_moves_the_version() {
        let (db, conn) = store();
        session(&conn, "s", None, "/p", 1, None);
        prompt(&conn, "m1", "s", 1_000, "hi");
        let first = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
        let again = session_transcript(&db, "/p", None, None, None, first.version.as_deref(), 120).unwrap();
        assert!(again.unchanged && again.entries.is_empty());
        answer(&conn, "m2", "s", 1_500, "hello");
        let moved = session_transcript(&db, "/p", None, None, None, first.version.as_deref(), 120).unwrap();
        assert!(!moved.unchanged);
        assert_eq!(kinds(&moved), vec![("prompt", "hi"), ("answer", "hello")]);
    }

    #[test]
    fn the_limit_keeps_the_newest_turns_and_says_so() {
        let (db, conn) = store();
        session(&conn, "s", None, "/p", 1, None);
        for i in 0..5i64 {
            prompt(&conn, &format!("m{i}"), "s", 1_000 * (i + 1), &format!("prompt {i}"));
        }
        let t = session_transcript(&db, "/p", None, None, None, None, 2).unwrap();
        assert_eq!(kinds(&t), vec![("prompt", "prompt 3"), ("prompt", "prompt 4")]);
        assert!(t.truncated);
    }

    #[test]
    fn a_task_subagent_is_an_entry_and_its_session_reads_by_handle() {
        let (db, conn) = store();
        session(&conn, "root", None, "/p", 100, None);
        session(&conn, "kid", Some("root"), "/p", 150, None);
        session(&conn, "grandkid", Some("kid"), "/p", 170, None);
        session(&conn, "other", None, "/q", 90, None);
        session(&conn, "strangers-kid", Some("other"), "/q", 95, None);
        conn.execute("UPDATE session_v2 SET title = 'Explore the repo (@explore subagent)', agent = 'explore' WHERE id = 'kid'", []).unwrap();
        prompt(&conn, "m1", "root", 110, "map it");
        answer(&conn, "m2", "root", 200, "Mapped.");
        prompt(&conn, "k1", "kid", 151, "look at src");
        answer(&conn, "k2", "kid", 160, "src holds the app.");

        let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
        assert_eq!(kinds(&t), vec![("prompt", "map it"), ("agent", "Explore the repo"), ("answer", "Mapped.")]);
        assert_eq!(t.entries[1].role.as_deref(), Some("explore"));
        let token = t.entries[1].subagent.clone().expect("handle");

        let sub = session_transcript(&db, "/p", None, None, Some(&token), None, 120).unwrap();
        assert_eq!(kinds(&sub), vec![("prompt", "look at src"), ("answer", "src holds the app.")]);
        // Deeper descendants read too; another folder's are not this tab's.
        assert!(session_transcript(&db, "/p", None, None, Some(&subagent_token("grandkid")), None, 120).unwrap().available);
        let foreign = session_transcript(&db, "/p", None, None, Some(&subagent_token("strangers-kid")), None, 120).unwrap();
        assert_eq!(foreign.reason.as_deref(), Some("no_subagent"));
    }

    #[test]
    fn a_child_session_at_work_by_its_stamps_is_a_background_agent_at_work() {
        let (db, conn) = store();
        session(&conn, "root", None, "/p", 100, None);
        prompt(&conn, "m1", "root", 110, "fan out");
        for (id, at) in [("kid", 150), ("done", 160), ("again", 170), ("parked", 180)] {
            session(&conn, id, Some("root"), "/p", at, None);
        }
        conn.execute("UPDATE session_v2 SET title = id, agent = 'general' WHERE parent_id = 'root'", []).unwrap();
        // Without the stamps (an older 2.x store) nothing is known either way.
        let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
        let agents: Vec<_> = t.entries.iter().filter(|e| e.kind == "agent").map(|e| (e.running, e.background, e.finished)).collect();
        assert_eq!(agents, [(false, false, false); 4]);

        conn.execute_batch(
            "ALTER TABLE session_v2 ADD COLUMN time_busy INTEGER;
             ALTER TABLE session_v2 ADD COLUMN time_idle INTEGER;
             UPDATE session_v2 SET time_busy = 150 WHERE id = 'kid';
             UPDATE session_v2 SET time_busy = 160, time_idle = 165 WHERE id = 'done';
             UPDATE session_v2 SET time_busy = 175, time_idle = 172 WHERE id = 'again';
             UPDATE session_v2 SET time_busy = 180, time_idle = 180 WHERE id = 'parked';",
        )
        .unwrap();
        // Busy with no idle stamp (a retrying session stays so), busy again
        // since its last idle: at work, in the background. Idle since (in
        // the same millisecond too): not.
        let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
        let agents: Vec<_> = t.entries.iter().filter(|e| e.kind == "agent").map(|e| (e.running, e.background, e.finished)).collect();
        assert_eq!(agents, [(true, true, false), (false, false, true), (true, true, false), (false, false, true)]);
        assert_eq!(t.running_agents, 2);
    }

    #[test]
    fn a_child_title_loses_the_suffix_opencode_appends() {
        assert_eq!(task_of("Explore codebase structure (@explore subagent)"), "Explore codebase structure");
        assert_eq!(task_of("Plain title"), "Plain title");
        assert_eq!(task_of("(@x subagent)"), "(@x subagent)");
    }

    #[test]
    fn a_folders_prompted_top_level_sessions_are_its_chats_newest_first() {
        use serde_json::json;
        let (db, conn) = store();
        session(&conn, "ses_old", None, "dir", 10, None);
        prompt(&conn, "msg_a", "ses_old", 10, "first ask");
        message(&conn, "msg_s", "ses_old", 11, "synthetic", json!({"text": "file body"}));
        answer(&conn, "msg_b", "ses_old", 11, "ok");
        prompt(&conn, "msg_c", "ses_old", 12, "then this");
        session(&conn, "ses_new", None, "dir", 20, None);
        prompt(&conn, "msg_d", "ses_new", 20, "only ask");
        session(&conn, "ses_empty", None, "dir", 30, None);
        session(&conn, "ses_child", Some("ses_new"), "dir", 40, None);
        session(&conn, "ses_gone", None, "dir", 50, Some(50));
        session(&conn, "ses_else", None, "other", 60, None);
        let (chats, next) = folder_chats(&db, "dir", 0, 10, 10).unwrap();
        let rows: Vec<_> = chats.iter().map(|c| (c.id.as_str(), c.title.as_str(), c.last.as_deref())).collect();
        assert_eq!(rows, [("ses_new", "only ask", None), ("ses_old", "first ask", Some("then this"))]);
        assert_eq!(next, None);
        assert_eq!(chats[1].updated, 10);
        // A page ends at its limit and says where the next begins.
        let (page, next) = folder_chats(&db, "dir", 0, 1, 10).unwrap();
        assert_eq!(page.len(), 1);
        let (rest, _) = folder_chats(&db, "dir", next.unwrap(), 1, 10).unwrap();
        assert_eq!(rest[0].id, "ses_old");
        assert!(folder_session(&db, "dir", "ses_empty"));
        for id in ["ses_child", "ses_gone", "ses_else", "ses_missing"] {
            assert!(!folder_session(&db, "dir", id), "{id}");
        }
    }

    #[test]
    fn a_sessions_prompts_are_read_from_the_type_column_or_its_data() {
        use serde_json::json;
        let (db, conn) = store();
        conn.execute("INSERT INTO session_v2 VALUES ('ses_v2', NULL, 'dir', 20, 30, NULL, 'Test', 'build')", []).unwrap();
        for (seq, kind, data) in [
            (1, Some("user"), json!({"text":"question"})),
            (2, Some("assistant"), json!({"content":[]})),
            (3, None, json!({"type":"user","text":"follow-up"})),
        ] {
            conn.execute("INSERT INTO session_message VALUES (?1, 'ses_v2', ?2, ?3, ?3, ?3, ?4)",
                rusqlite::params![format!("msg_{seq}"), kind, seq, data.to_string()]).unwrap();
        }
        let (chats, _) = folder_chats(&db, "dir", 0, 10, 10).unwrap();
        assert_eq!(chats.len(), 1);
        assert_eq!((chats[0].title.as_str(), chats[0].last.as_deref()), ("question", Some("follow-up")));
        assert_eq!(chats[0].updated, 30);
    }

    #[test]
    fn an_assistant_message_reads_its_part_rows_over_an_empty_content() {
        use serde_json::json;
        let (db, conn) = store();
        conn.execute_batch(
            "CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT,
               time_created INTEGER, time_updated INTEGER, data TEXT);
             INSERT INTO session_v2 VALUES ('ses_v2', NULL, 'v2', 20, 30, NULL, 'Test', 'build');",
        ).unwrap();
        for (seq, kind, data) in [
            (1, "user", json!({"text":"question"})),
            (2, "assistant", json!({"content":[],"time":{"completed":40}})),
            (3, "assistant", json!({"content":[{"type":"text","text":"inline"}],"time":{"completed":50}})),
        ] {
            conn.execute("INSERT INTO session_message VALUES (?1, 'ses_v2', ?2, ?3, ?3, ?3, ?4)",
                rusqlite::params![format!("msg_{seq}"), kind, seq, data.to_string()]).unwrap();
        }
        let part = |ordinal: i64, data: serde_json::Value| {
            conn.execute("INSERT INTO session_part VALUES ('msg_2', 'ses_v2', ?1, 'text', NULL, 40, 40, ?2)",
                rusqlite::params![ordinal, data.to_string()]).unwrap();
        };
        part(1, json!({"type":"text","text":"second"}));
        part(0, json!({"type":"text","text":"first"}));
        let transcript = session_transcript(&db, "v2", None, Some("ses_v2"), None, None, 100).unwrap();
        let turns: Vec<_> = kinds(&transcript).into_iter().filter(|(kind, _)| *kind != "agent").collect();
        assert_eq!(turns, [("prompt", "question"), ("answer", "first"), ("answer", "second"), ("answer", "inline")]);
        // A part alone moves the session on: its message row need not change.
        part(2, json!({"type":"text","text":"third"}));
        assert!(!session_transcript(&db, "v2", None, Some("ses_v2"), None, transcript.version.as_deref(), 100).unwrap().unchanged);
    }

    /// A real OpenCode store, read the way the phone Chat and the Reader read
    /// it: `VERIFY_OPENCODE_DB=<home>/.local/share/opencode/opencode.db
    /// VERIFY_OPENCODE_DIR=<work folder> VERIFY_OPENCODE_SESSION=<the plugin's
    /// record>` from a `scripts/verify-cli/opencode/turns.py` run. Prints each
    /// entry's kind and text, the subagent read through its handle and the
    /// completed changes, for comparing two versions' stores.
    #[test]
    #[ignore = "needs a captured OpenCode store (scripts/verify-cli/opencode)"]
    fn verify_cli_reads_a_captured_store() {
        let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
        let (db, dir, own) = (PathBuf::from(var("VERIFY_OPENCODE_DB")), var("VERIFY_OPENCODE_DIR"), var("VERIFY_OPENCODE_SESSION"));
        let transcript = session_transcript(&db, &dir, None, Some(&own), None, None, 500).expect("store readable");
        assert!(transcript.available, "{:?}", transcript.reason);
        for entry in &transcript.entries {
            let text: String = entry.text.chars().take(70).collect();
            println!("entry {} {:?} running={} finished={}", entry.kind, text, entry.running, entry.finished);
        }
        let handles: Vec<_> = transcript.entries.iter().filter_map(|entry| entry.subagent.clone()).collect();
        for handle in &handles {
            let child = session_transcript(&db, &dir, None, Some(&own), Some(handle), None, 500).expect("subagent readable");
            println!("subagent {} entries {:?}", child.entries.len(), child.entries.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>());
        }
        let changes = session_changes(&db, &dir, None, Some(&own), &[], None, None, 500).expect("changes readable");
        println!(
            "{} transcript entries; {} subagent(s); running_agents {}; {} completed file changes",
            transcript.entries.len(),
            handles.len(),
            transcript.running_agents,
            changes.changes.len()
        );
    }
}
