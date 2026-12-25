//! What a relaunch plan (`undo_clear_plan`, `resume_chat_plan`) wrote over in a
//! tab's live-session record. The plan points the record at the conversation the
//! relaunch is to resume while the old session still runs. When that relaunch is
//! refused the session goes on, so its record has to name its own conversation
//! again: the turn hooks ignore a session the record does not name, the Chat view
//! reads the one it does, and a restart resumes it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use app_core::sync::LockExt;

use super::{write_live_record, write_live_session_in, LIVE_SOURCE_SUFFIX};
use crate::services::home_io::{read_record, HomeFile};

struct Replaced {
    dir: PathBuf,
    /// The conversation the plan pointed the record at.
    to: String,
    session: Option<String>,
    source: Option<String>,
}

/// By tab uid: at most one per tab, dropped when its relaunch is settled.
static REPLACED: Mutex<Option<HashMap<String, Replaced>>> = Mutex::new(None);

/// Note what `uid`'s record in `dir` holds, before it is pointed at `to`. A plan
/// made again over a record that already names `to` keeps the first note.
pub(super) fn keep(dir: &Path, uid: &str, to: &str) {
    let session = read_record(&dir.join(uid));
    let mut all = REPLACED.lock_ok();
    let all = all.get_or_insert_default();
    let again = session.as_deref().map(str::trim) == Some(to) && all.get(uid).is_some_and(|r| r.to == to && r.dir == dir);
    if !again {
        let source = read_record(&dir.join(format!("{uid}{LIVE_SOURCE_SUFFIX}")));
        all.insert(uid.to_string(), Replaced { dir: dir.to_path_buf(), to: to.to_string(), session, source });
    }
}

/// Point `uid`'s record back at `cleared` and call its start a resume, so the
/// relaunch resumes that conversation and no second undo is offered for it.
pub(super) fn restore_cleared_in(dir: &Path, uid: &str, cleared: &str) -> std::io::Result<()> {
    keep(dir, uid, cleared);
    write_live_record(dir, &format!("{uid}{LIVE_SOURCE_SUFFIX}"), "resume")?;
    write_live_session_in(dir, uid, cleared)
}

/// The old session has ended: the record now names what the tab resumes.
pub(crate) fn settle(uid: &str) {
    REPLACED.lock_ok().get_or_insert_default().remove(uid);
}

/// The relaunch did not happen: give `uid`'s record back what the plan wrote
/// over, unless something else has written it since.
pub(crate) fn put_back(uid: &str) {
    let Some(was) = REPLACED.lock_ok().get_or_insert_default().remove(uid) else {
        return;
    };
    if read_record(&was.dir.join(uid)).as_deref().map(str::trim) != Some(was.to.as_str()) {
        return;
    }
    // The source first, as every writer of the pair does.
    for (name, text) in [(format!("{uid}{LIVE_SOURCE_SUFFIX}"), was.source), (uid.to_string(), was.session)] {
        let done = match text {
            Some(text) => write_live_record(&was.dir, &name, &text),
            None => HomeFile::open_below(&was.dir.join(&name), 1).filter(HomeFile::exists).map_or(Ok(()), |file| file.remove()),
        };
        if let Err(e) = done {
            eprintln!("agent_session: could not put back a tab's session record: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::{read_live_session_in, read_live_source_in};
    use super::*;

    const LIVE: &str = "aaaaaaaa-1111-4111-8111-111111111111";
    const CLEARED: &str = "dddddddd-4444-4444-8444-444444444444";

    fn pointed_at_cleared(dir: &Path, uid: &str) {
        restore_cleared_in(dir, uid, CLEARED).unwrap();
    }

    #[test]
    fn a_relaunch_that_did_not_happen_gives_the_record_back() {
        let dir = tempfile::tempdir().unwrap();
        let uid = "11111111-aaaa-4aaa-8aaa-000000000001";
        write_live_session_in(dir.path(), uid, LIVE).unwrap();
        write_live_record(dir.path(), &format!("{uid}{LIVE_SOURCE_SUFFIX}"), "clear").unwrap();
        // Planned twice (two taps): the second finds the first one's record.
        pointed_at_cleared(dir.path(), uid);
        pointed_at_cleared(dir.path(), uid);
        put_back(uid);
        assert_eq!(read_live_session_in(dir.path(), uid).as_deref(), Some(LIVE));
        assert_eq!(read_live_source_in(dir.path(), uid).as_deref(), Some("clear"));
    }

    #[test]
    fn a_tab_that_had_no_record_has_none_again() {
        let dir = tempfile::tempdir().unwrap();
        let uid = "11111111-aaaa-4aaa-8aaa-000000000002";
        pointed_at_cleared(dir.path(), uid);
        put_back(uid);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn a_settled_relaunch_and_a_record_written_since_stay() {
        let dir = tempfile::tempdir().unwrap();
        let (settled, moved) = ("11111111-aaaa-4aaa-8aaa-000000000003", "11111111-aaaa-4aaa-8aaa-000000000004");
        write_live_session_in(dir.path(), settled, LIVE).unwrap();
        pointed_at_cleared(dir.path(), settled);
        settle(settled);
        put_back(settled);
        assert_eq!(read_live_session_in(dir.path(), settled).as_deref(), Some(CLEARED));

        let newer = "eeeeeeee-5555-4555-8555-555555555555";
        write_live_session_in(dir.path(), moved, LIVE).unwrap();
        pointed_at_cleared(dir.path(), moved);
        write_live_session_in(dir.path(), moved, newer).unwrap();
        put_back(moved);
        assert_eq!(read_live_session_in(dir.path(), moved).as_deref(), Some(newer));
    }
}
