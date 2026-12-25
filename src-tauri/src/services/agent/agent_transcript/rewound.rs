//! The records on branches Claude abandoned. Claude chains its records by
//! `parentUuid` and shows the chain that ends in the newest one. When it takes
//! a prompt back (an Esc before the turn answered puts the words back in its
//! input box, unsent, 2.1.318) or the user rewinds to an earlier prompt, what
//! is sent next hangs from the record the earlier prompt hung from. All that
//! was written in between is then off the conversation, and a chat that showed
//! it would claim the agent had it.
//!
//! Two signs of it:
//! - a prompt under a parent another prompt already hangs from; the first
//!   prompt of a session has none (`null`), and neither has its successor;
//! - on a rewind the `last-prompt` record with `"explicit":true` that follows
//!   the first records of the new branch (probed 2.1.355, `/rewind`,
//!   `scripts/verify-cli/claude/rewind.py`). It also marks what the prompts
//!   alone do not show: a slash command sent after the rewind, a rewind to a
//!   prompt the running turn had taken in (an `attachment`), and one to before
//!   the part of the file that was read.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::Value;

use super::claude_interrupt;
use crate::services::agent_session;

#[derive(Deserialize)]
struct Link {
    #[serde(rename = "type")]
    kind: Option<String>,
    uuid: Option<String>,
    #[serde(rename = "parentUuid")]
    parent: Option<String>,
}

fn link(line: &str) -> Option<Link> {
    serde_json::from_str(line.trim()).ok()
}

/// The uuids of every record in `lines` that is off Claude's conversation.
pub(super) fn claude_rewound(lines: &[&str]) -> HashSet<String> {
    let mut dead: HashSet<String> = HashSet::new();
    // The parents prompts hang from. Only prompt lines are parsed whole here.
    let mut prompt_under: HashSet<Option<String>> = HashSet::new();
    for (index, line) in lines.iter().enumerate() {
        if is_rewind_marker(line) {
            if let Some((start, parent)) = branch_start(&lines[..index]) {
                abandon(lines, start, parent.as_deref(), &mut dead);
            }
            continue;
        }
        if !line.contains("\"type\":\"user\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else { continue };
        if claude_interrupt(&value).is_some() || agent_session::claude_prompt_in_record(&value).is_none() {
            continue;
        }
        // Records without links (older transcripts) have no chain to leave.
        let (Some(_), Some(parent)) = (value.get("uuid").and_then(Value::as_str), value.get("parentUuid")) else {
            continue;
        };
        let parent = parent.as_str().map(str::to_string);
        if !prompt_under.insert(parent.clone()) {
            abandon(lines, index, parent.as_deref(), &mut dead);
        }
    }
    dead
}

fn is_rewind_marker(line: &str) -> bool {
    line.len() < 1024 && line.contains("\"type\":\"last-prompt\"") && line.contains("\"explicit\":true")
}

/// The first record of the branch `before` ends in, and its parent: the
/// newest that does not hang from the record written just before it. None past
/// an answer, where the branch is no longer a new one.
fn branch_start(before: &[&str]) -> Option<(usize, Option<String>)> {
    let mut next: Option<(usize, Option<String>)> = None;
    for (index, line) in before.iter().enumerate().rev() {
        let Some(Link { kind, uuid: Some(uuid), parent }) = link(line) else { continue };
        if next.as_ref().is_some_and(|(_, parent)| parent.as_deref() != Some(uuid.as_str())) {
            return next;
        }
        if kind.as_deref() == Some("assistant") {
            return None;
        }
        next = Some((index, parent));
    }
    None
}

/// Marks what was written between `parent` and the record at `start` that now
/// hangs from it; without a parent, or with one before `lines`, all of it.
fn abandon(lines: &[&str], start: usize, parent: Option<&str>, dead: &mut HashSet<String>) {
    let from = parent
        .map(|parent| format!("\"uuid\":\"{parent}\""))
        .and_then(|own| lines[..start].iter().rposition(|line| line.contains(&own)))
        .map_or(0, |at| at + 1);
    dead.extend(lines[from..start].iter().filter_map(|line| link(line)?.uuid));
}

#[cfg(test)]
mod tests {
    use super::super::{read_transcript, TranscriptKind, DEFAULT_LIMIT};
    use serde_json::{json, Value};

    /// Claude 2.1.355's record shapes, cut to what the reader looks at.
    #[derive(Default)]
    struct Log(Vec<Value>);

    impl Log {
        fn prompt(&mut self, uuid: &str, parent: Option<&str>, text: &str) {
            self.0.push(json!({"parentUuid": parent, "type": "user", "message": {"role": "user", "content": text}, "uuid": uuid}));
        }
        fn answer(&mut self, uuid: &str, parent: &str, text: &str) {
            self.0.push(json!({"parentUuid": parent, "type": "assistant",
                "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}, "uuid": uuid}));
        }
        fn attachment(&mut self, uuid: &str, parent: &str, attachment: Value) {
            self.0.push(json!({"parentUuid": parent, "attachment": attachment, "type": "attachment", "uuid": uuid}));
        }
        fn marker(&mut self) {
            self.0.push(json!({"type": "last-prompt", "leafUuid": "00000000-0000-0000-0000-000000000000", "explicit": true}));
        }
        fn shown(&self) -> Vec<String> {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("s.jsonl");
            std::fs::write(&path, self.0.iter().map(|record| format!("{record}\n")).collect::<String>()).unwrap();
            let read = read_transcript(&path, TranscriptKind::Claude, None, DEFAULT_LIMIT).unwrap();
            read.entries.into_iter().map(|entry| entry.text).collect()
        }
    }

    /// The edited first prompt has no parent, as the one it replaces.
    #[test]
    fn a_rewind_to_the_first_prompt_leaves_nothing_before_it() {
        let mut log = Log::default();
        log.prompt("p1", None, "first");
        log.answer("a1", "p1", "one");
        log.prompt("p2", Some("a1"), "second");
        log.answer("a2", "p2", "two");
        log.prompt("p3", None, "edited first");
        assert_eq!(log.shown(), ["edited first"]);
        log.marker();
        log.answer("a3", "p3", "three");
        log.prompt("p4", Some("a3"), "after");
        assert_eq!(log.shown(), ["edited first", "three", "after"]);
    }

    /// Several rewinds, each to further back than the last.
    #[test]
    fn rewinds_one_after_another_keep_the_newest_branch() {
        let mut log = Log::default();
        log.prompt("p1", None, "first");
        log.answer("a1", "p1", "one");
        log.prompt("p2", Some("a1"), "second");
        log.answer("a2", "p2", "two");
        log.prompt("p3", Some("a2"), "third");
        log.answer("a3", "p3", "three");
        log.prompt("p4", Some("a2"), "edited third");
        log.marker();
        log.answer("a4", "p4", "four");
        log.prompt("p5", Some("a1"), "edited second");
        log.marker();
        log.answer("a5", "p5", "five");
        assert_eq!(log.shown(), ["first", "one", "edited second", "five"]);
    }

    /// `/context` after a rewind: its records are no prompt, and the next
    /// prompt hangs from them.
    #[test]
    fn a_command_sent_after_a_rewind_leaves_the_old_branch() {
        let mut log = Log::default();
        log.prompt("p1", None, "first");
        log.answer("a1", "p1", "one");
        log.prompt("p2", Some("a1"), "second");
        log.answer("a2", "p2", "two");
        log.0.push(json!({"parentUuid": "a1", "type": "system", "subtype": "informational", "content": "Unknown command: /nosuch", "uuid": "s1"}));
        log.marker();
        log.prompt("p3", Some("s1"), "third");
        log.answer("a3", "p3", "three");
        assert_eq!(log.shown(), ["first", "one", "/nosuch", "Unknown command: /nosuch", "third", "three"]);
    }

    /// A prompt the running turn took in is an attachment.
    #[test]
    fn a_rewind_to_a_prompt_taken_in_mid_turn_drops_it() {
        let mut log = Log::default();
        log.prompt("p1", None, "first");
        log.answer("a1", "p1", "one");
        log.attachment("q1", "a1", json!({"type": "queued_command", "prompt": "mid-turn", "commandMode": "prompt"}));
        log.answer("a2", "q1", "two");
        assert_eq!(log.shown(), ["first", "one", "mid-turn", "two"]);
        log.prompt("p2", Some("a1"), "edited mid-turn");
        log.marker();
        log.answer("a3", "p2", "three");
        assert_eq!(log.shown(), ["first", "one", "edited mid-turn", "three"]);
    }

    /// A long session is read from its tail: the parent of the edited prompt
    /// may lie before it.
    #[test]
    fn a_rewind_to_before_the_part_read_drops_all_of_it() {
        let mut log = Log::default();
        log.answer("a7", "p7", "seven");
        log.prompt("p8", Some("a7"), "eighth");
        log.answer("a8", "p8", "eight");
        log.prompt("p9", Some("a3"), "edited fourth");
        log.marker();
        log.answer("a9", "p9", "nine");
        assert_eq!(log.shown(), ["edited fourth", "nine"]);
    }

    /// The marker alone drops nothing: records of parallel calls hang from
    /// one another out of file order, but behind an answer.
    #[test]
    fn a_marker_without_a_new_branch_drops_nothing() {
        let mut log = Log::default();
        log.prompt("p1", None, "first");
        log.marker();
        log.answer("a1", "p1", "one");
        log.answer("b1", "p1", "beside");
        log.prompt("p2", Some("b1"), "second");
        log.marker();
        log.answer("a2", "p2", "two");
        assert_eq!(log.shown(), ["first", "one", "beside", "second", "two"]);
    }
}
