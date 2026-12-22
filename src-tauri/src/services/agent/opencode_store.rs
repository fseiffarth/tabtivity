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
mod tests;
