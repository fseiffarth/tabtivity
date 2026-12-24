//! Does the tab's conversation hold a timer of its CLI's own that has yet to
//! fire? Those fire only while the CLI's process lives, so the window's stop
//! sweep asks before it ends an idle tab's process and leaves such a tab
//! running.
//!
//! One reader per CLI, each resolving the tab's own session the way that CLI's
//! resume does, never the folder's newest. Timers of an earlier process of the
//! same conversation may look pending; that errs towards not stopping, as does
//! every failure to read what is there. Nothing of a conversation's text is
//! kept, logged or returned.
//!
//! Codex (0.180.0) has none: its binary holds no schedule tool and no schedule
//! table, `clock.sleep` waits inside the running turn, and
//! `ScheduledTaskSummary` is a plugin's listing.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader};
use std::path::PathBuf;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::SystemTime;

use app_core::sync::LockExt;

use crate::services::agent_home::scope_home;
use crate::services::agent_session::{self, is_uuid_shaped, read_live_session_for};
use crate::services::home_io::HomeFile;

mod agy;
mod claude;
mod copilot;
mod cursor;
mod muse;
mod opencode;
mod vibe;

const MINUTE_MS: i64 = 60 * 1000;
const DAY_MS: i64 = 24 * 60 * MINUTE_MS;
/// Timers fire late while the CLI is busy or the machine slept.
const GRACE_MS: i64 = 15 * MINUTE_MS;
/// How long a timer with no readable fire time stands.
const UNREAD_MS: i64 = DAY_MS;
/// How many logs' timers are remembered.
const CACHE_MAX: usize = 256;

/// The timers a log leaves behind, each as the time (ms epoch) up to which it
/// counts as pending. `now` is applied to these, never cached.
#[derive(Debug, Default)]
struct Timers {
    crons: HashMap<String, i64>,
    wakeup: Option<i64>,
}

impl Timers {
    fn pending(&self, now_ms: i64) -> bool {
        self.crons.values().copied().chain(self.wakeup).any(|until| now_ms <= until)
    }
}

/// Whether the tab of `agent` (its binary) keyed `uid` (its `sessionId`) has a
/// timer pending, or it cannot be told. `false` for a CLI with no such timer,
/// a key of the wrong shape, or a tab with no conversation.
pub fn pending_timer(agent: &str, project_id: Option<&str>, uid: &str) -> bool {
    if !is_uuid_shaped(uid) {
        return false;
    }
    let now = chrono::Utc::now().timestamp_millis();
    let read = match agent {
        // The live conversation's file, as every other read of it resolves it.
        "claude" => match crate::services::agent_transcript::session_file(agent, project_id, uid) {
            Some(path) => HomeFile::open_below(&path, 1)
                .ok_or_else(unreadable)
                .and_then(|file| log_pending(&file, claude::parse, now)),
            None => Ok(false),
        },
        "copilot" => match crate::services::copilot_session::tab_events(project_id, uid) {
            Some(path) => HomeFile::open_below(&path, 1)
                .ok_or_else(unreadable)
                .and_then(|file| log_pending(&file, copilot::parse, now)),
            None => Ok(false),
        },
        "muse" => match crate::services::muse_session::tab_files(&scope_home(project_id), project_id, uid) {
            Some((log, store)) => muse::pending(log.as_ref(), store.as_ref(), now),
            None => Ok(false),
        },
        "vibe" => {
            let home = scope_home(project_id);
            let vibe_home = home.join(".vibe");
            // `agent_resume_pinned`'s choice: the recorded session, else the key.
            let id = read_live_session_for(project_id, uid)
                .filter(|id| agent_session::vibe_session_exists(&vibe_home, id))
                .unwrap_or_else(|| uid.to_string());
            vibe::pending(&home, &id)
        }
        "opencode" => match crate::services::opencode_session::recorded_session(project_id, uid) {
            Some(id) => opencode::pending(&crate::services::opencode_store::db_path_for(project_id), &id, now),
            None => Ok(false),
        },
        "agy" => match crate::services::google_chat::recorded_conversation(project_id, uid) {
            Some((id, _)) => agy::pending(&scope_home(project_id), &id, now),
            None => Ok(false),
        },
        "cursor-agent" => cursor::pending(&scope_home(project_id), project_id, uid, now),
        _ => Ok(false),
    };
    verdict(read)
}

/// A read that found nothing to read is no timer; any other failure holds.
fn verdict(read: io::Result<bool>) -> bool {
    read.unwrap_or_else(|error| error.kind() != io::ErrorKind::NotFound)
}

/// A store that is there and could not be opened or queried.
fn unreadable() -> io::Error {
    io::Error::other("unreadable agent store")
}

/// A reader of one CLI's line log. Its second argument, the file's
/// modification time, stands in for a record with no time of its own.
type Parse = fn(&mut dyn BufRead, i64) -> io::Result<Timers>;

type Stamp = (u64, Option<SystemTime>);
type Cache = HashMap<PathBuf, (Stamp, Arc<Timers>)>;

/// Each log's timers, at the length and modification time it was read at: the
/// sweep asks once a minute.
static CACHE: LazyLock<Mutex<Cache>> = LazyLock::new(Default::default);

/// Whether the log `file` leaves a timer pending at `now_ms`.
fn log_pending(file: &HomeFile, parse: Parse, now_ms: i64) -> io::Result<bool> {
    // Regular files only, never through a link or a planted FIFO.
    let open = file.open_read().ok_or_else(|| file.lstat().err().unwrap_or_else(unreadable))?;
    let meta = open.metadata()?;
    let stamp: Stamp = (meta.len(), meta.modified().ok());
    let path = file.path();
    if let Some((at, known)) = CACHE.lock_ok().get(&path) {
        if *at == stamp {
            return Ok(known.pending(now_ms));
        }
    }
    let written = stamp.1.map_or(now_ms, epoch_ms);
    let read = Arc::new(parse(&mut BufReader::new(open), written)?);
    let mut cache = CACHE.lock_ok();
    if cache.len() >= CACHE_MAX && !cache.contains_key(&path) {
        cache.clear();
    }
    cache.insert(path, (stamp, read.clone()));
    Ok(read.pending(now_ms))
}

fn epoch_ms(at: SystemTime) -> i64 {
    at.duration_since(SystemTime::UNIX_EPOCH).map_or(0, |since| since.as_millis() as i64)
}

/// Calls `each` for every line of `reader` that holds `mark`, as JSON. A line
/// that is not whole JSON (the last one, mid-write) is skipped.
fn marked_records(reader: &mut dyn BufRead, mark: &str, mut each: impl FnMut(&serde_json::Value)) -> io::Result<()> {
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            return Ok(());
        }
        let text = String::from_utf8_lossy(&line);
        if !text.contains(mark) {
            continue;
        }
        if let Ok(record) = serde_json::from_str(&text) {
            each(&record);
        }
    }
}

#[cfg(test)]
mod tests;
