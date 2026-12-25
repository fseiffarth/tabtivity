//! A Codex thread kept in more than one rollout.
//!
//! Going back to an earlier prompt (Codex's Esc Esc, `mobile-web/src/terminal/
//! rewind/codex.ts`) keeps the thread id but starts a new rollout,
//! `rollout-<stamp>-<thread>_<segment>.jsonl`, whose `session_meta` says how
//! much of the one before it still holds:
//!
//! ```json
//! "history_base": {"thread_id": "<id>", "end_ordinal_exclusive": 25, "end_byte_offset": 42945}
//! ```
//!
//! `<id>` is the older rollout's segment id, or its thread id when it is the
//! thread's first; without a base nothing before it holds. A `/fork` names the
//! thread it came from the same way, under an id of its own. The older files
//! stay as they were, dropped turns included. Probed on 0.177.4 to 0.180.0
//! (`scripts/verify-cli/codex/rewind.py`).

use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::services::agent_session;

/// The most rollouts one conversation is put together from.
const MAX_SEGMENTS: usize = 64;
/// Longest `session_meta` line read: it carries Codex's instructions.
const SESSION_META_MAX: u64 = 4 * 1024 * 1024;

/// The rollout thread `uuid` goes on in: its newest segment (the ids are
/// time-ordered), or its only file.
pub(crate) fn current_rollout(root: &Path, uuid: &str) -> Option<PathBuf> {
    let whole = format!("-{uuid}.jsonl");
    let part = format!("-{uuid}_");
    newest(root, &|name| {
        if name.ends_with(&whole) {
            return Some(String::new());
        }
        let segment = name.split_once(&part)?.1.strip_suffix(".jsonl")?;
        agent_session::is_uuid_shaped(segment).then(|| segment.to_ascii_lowercase())
    })
}

/// The rollout file whose own id, thread or segment, is `id`.
fn rollout_of(root: &Path, id: &str) -> Option<PathBuf> {
    let (whole, part) = (format!("-{id}.jsonl"), format!("_{id}.jsonl"));
    newest(root, &|name| (name.ends_with(&whole) || name.ends_with(&part)).then(String::new))
}

/// The `.jsonl` under `root` that `rank` puts highest.
fn newest(root: &Path, rank: &dyn Fn(&str) -> Option<String>) -> Option<PathBuf> {
    fn walk(dir: &Path, depth: u8, rank: &dyn Fn(&str) -> Option<String>, best: &mut Option<(String, PathBuf)>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                if depth < 5 {
                    walk(&path, depth + 1, rank, best);
                }
            } else if let Some(key) = entry.file_name().to_str().and_then(rank) {
                if best.as_ref().is_none_or(|(held, _)| key > *held) {
                    *best = Some((key, path));
                }
            }
        }
    }
    let mut best = None;
    walk(root, 0, rank, &mut best);
    best.map(|(_, path)| path)
}

/// What a rollout holds from before it: the older one's id, and the bytes of
/// it that still count.
fn history_base(file: &mut std::fs::File) -> Option<(String, u64)> {
    file.seek(SeekFrom::Start(0)).ok()?;
    let mut first = Vec::new();
    BufReader::new(file.take(SESSION_META_MAX)).read_until(b'\n', &mut first).ok()?;
    let meta: Value = serde_json::from_slice(&first).ok()?;
    let payload = meta.get("payload").filter(|_| meta.get("type").and_then(Value::as_str) == Some("session_meta"))?;
    // A subagent's: the conversation before it is its parent's.
    if payload.get("subagent_history_start_ordinal").is_some() || payload.get("parent_thread_id").is_some_and(|id| !id.is_null()) {
        return None;
    }
    let base = payload.get("history_base")?;
    let id = base.get("thread_id")?.as_str().filter(|id| agent_session::is_uuid_shaped(id))?;
    Some((id.to_string(), base.get("end_byte_offset")?.as_u64()?))
}

/// The sessions folder the rollout at `path` lies in, `<root>/YYYY/MM/DD/`.
fn sessions_root(path: &Path) -> Option<&Path> {
    path.ancestors().nth(4).filter(|root| root.file_name().is_some_and(|name| name == "sessions"))
}

/// [`agent_session::read_conversation_tail_from`] of the conversation in the
/// rollout `file` at `path`: once its own records leave some of `budget`, what
/// it keeps of the rollouts before it goes in front of them. The flag says
/// something older was left out.
pub(crate) fn read_tail(path: &Path, file: &mut std::fs::File, len: u64, budget: u64, from: u64) -> Option<(String, bool)> {
    let (mut text, mut truncated) = agent_session::read_conversation_tail_from(file, len, budget, from)?;
    let Some(root) = sessions_root(path) else {
        return Some((text, truncated));
    };
    let mut base = if from == 0 { history_base(file) } else { None };
    for _ in 1..MAX_SEGMENTS {
        let Some((id, end)) = base.take().filter(|_| !truncated) else { break };
        let left = budget.saturating_sub(text.len() as u64);
        let older = (left > 0).then(|| {
            let mut file = crate::services::home_io::open_regular(&rollout_of(root, &id)?)?;
            let end = end.min(file.metadata().ok()?.len());
            let read = agent_session::read_conversation_tail_from(&mut file, end, left, 0)?;
            Some((read, history_base(&mut file)))
        });
        // No room for it, or its file is gone: older turns are missing.
        let Some(((mut before, cut), next)) = older.flatten() else {
            truncated = true;
            break;
        };
        before.push_str(&text);
        text = before;
        truncated = cut;
        base = next;
    }
    Some((text, truncated || base.is_some()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::agent_session::TranscriptKind;
    use crate::services::agent_transcript::read_transcript;

    const THREAD: &str = "01a29c6c-eefd-7401-9a85-5e8cfacf5357";
    const SECOND: &str = "01a29c6d-36a7-7092-b097-8849d3aadfb5";
    const THIRD: &str = "01a29c6d-627b-73f3-a25e-707d11ac5067";
    const FORK: &str = "01a29c71-04b2-7170-a864-015d660dfeef";

    fn meta(id: &str, base: Option<(&str, u64)>) -> String {
        let mut payload = serde_json::json!({ "id": id, "session_id": id, "cwd": "/w", "history_mode": "paginated" });
        if let Some((thread, end)) = base {
            payload["history_base"] = serde_json::json!({ "thread_id": thread, "end_ordinal_exclusive": 1, "end_byte_offset": end });
        }
        format!("{}\n", serde_json::json!({ "type": "session_meta", "payload": payload }))
    }

    fn turn(prompt: &str) -> String {
        let message = |role: &str, kind: &str, text: &str| {
            serde_json::json!({ "type": "response_item", "payload": { "type": "message", "role": role, "content": [{ "type": kind, "text": text }] } })
        };
        format!("{}\n{}\n", message("user", "input_text", prompt), message("assistant", "output_text", &format!("re {prompt}")))
    }

    fn write(root: &Path, day: &str, name: &str, text: &str) -> PathBuf {
        let dir = root.join("2026").join("12").join(day);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("rollout-2026-12-{day}T07-00-00-{name}.jsonl"));
        std::fs::write(&path, text).unwrap();
        path
    }

    fn prompts(path: &Path) -> (Vec<String>, bool) {
        let read = read_transcript(path, TranscriptKind::Codex, None, 100).unwrap();
        (read.entries.into_iter().filter(|e| e.kind == "prompt").map(|e| e.text).collect(), read.truncated)
    }

    /// A thread gone back in twice: `one two three`, back to before `three`,
    /// `edited more`, back to before `more`, `last`.
    fn twice(root: &Path) -> PathBuf {
        let kept = format!("{}{}{}", meta(THREAD, None), turn("one"), turn("two"));
        write(root, "21", THREAD, &format!("{kept}{}", turn("three")));
        let second = format!("{}{}", meta(THREAD, Some((THREAD, kept.len() as u64))), turn("edited"));
        write(root, "22", &format!("{THREAD}_{SECOND}"), &format!("{second}{}", turn("more")));
        let third = format!("{}{}", meta(THREAD, Some((SECOND, second.len() as u64))), turn("last"));
        write(root, "22", &format!("{THREAD}_{THIRD}"), &third)
    }

    #[test]
    fn the_thread_goes_on_in_its_newest_segment() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sessions");
        let third = twice(&root);
        write(&root, "22", FORK, &meta(FORK, Some((THIRD, 1))));
        assert_eq!(current_rollout(&root, THREAD), Some(third.clone()));
        assert_eq!(rollout_of(&root, THIRD), Some(third));
        assert_eq!(rollout_of(&root, THREAD).unwrap().parent().unwrap().file_name().unwrap(), "21");
        assert_eq!(current_rollout(&root, SECOND), None);
    }

    #[test]
    fn the_turns_a_rewind_dropped_are_gone_and_those_before_it_stay() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sessions");
        let third = twice(&root);
        assert_eq!(prompts(&third), (["one", "two", "edited", "last"].map(String::from).to_vec(), false));
        // Back to before the first prompt: no base, nothing of the thread left.
        let first = write(&root, "23", &format!("{THREAD}_{FORK}"), &format!("{}{}", meta(THREAD, None), turn("anew")));
        assert_eq!(prompts(&first), (vec!["anew".to_string()], false));
    }

    #[test]
    fn a_fork_reads_on_from_the_segment_it_came_from() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sessions");
        let third = twice(&root);
        let end = std::fs::metadata(&third).unwrap().len();
        let fork = write(&root, "22", FORK, &format!("{}{}", meta(FORK, Some((THIRD, end))), turn("aside")));
        assert_eq!(prompts(&fork).0, ["one", "two", "edited", "last", "aside"]);
    }

    #[test]
    fn a_missing_or_looping_base_only_says_that_turns_are_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sessions");
        let gone = write(&root, "22", FORK, &format!("{}{}", meta(FORK, Some((SECOND, 9))), turn("aside")));
        assert_eq!(prompts(&gone), (vec!["aside".to_string()], true));
        let own = format!("{}{}", meta(THREAD, Some((THREAD, u64::MAX))), turn("round"));
        let looped = write(&root, "22", THREAD, &own);
        let (found, truncated) = prompts(&looped);
        assert!(truncated && found.len() <= MAX_SEGMENTS);
    }

    #[test]
    fn a_small_budget_leaves_the_older_rollouts_out() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("sessions");
        let third = twice(&root);
        let mut file = std::fs::File::open(&third).unwrap();
        let len = file.metadata().unwrap().len();
        let (text, truncated) = read_tail(&third, &mut file, len, len, 0).unwrap();
        assert!(truncated && text.contains("last") && !text.contains("edited"));
    }
}
