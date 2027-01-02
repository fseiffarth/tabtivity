//! Making one entry (its text cleaned and bounded), and what is read off or done
//! to a list of them: the subagents at work, placing by time, what a cut leaves
//! out.

use super::*;

/// The folder of each of `entries`' subagents still at work, in order — one
/// per subagent, so a card can say how many share a worktree.
pub(crate) fn running_cwds(entries: &[TranscriptEntry]) -> Vec<String> {
    entries
        .iter()
        .filter(|entry| entry.kind == "agent" && entry.running)
        .filter_map(|entry| entry.cwd.clone())
        .collect()
}

/// How many of `entries`' subagents are still at work — counted over every
/// entry read, before the limit cuts the front off: a background one spawned
/// many turns ago can still be running.
pub(crate) fn running_agents(entries: &[TranscriptEntry]) -> u32 {
    entries.iter().filter(|entry| entry.kind == "agent" && entry.running).count() as u32
}

/// The prompt `entries[drop]` answers when a cut of the first `drop` entries
/// leaves it out: the newest prompt before the cut, unless the first kept
/// entry is a prompt of its own.
pub(crate) fn prompt_cut_off(entries: &[TranscriptEntry], drop: usize) -> Option<Box<TranscriptEntry>> {
    if entries.get(drop).is_none_or(|first| first.kind == "prompt") {
        return None;
    }
    entries[..drop].iter().rev().find(|entry| entry.kind == "prompt").map(|entry| Box::new(entry.clone()))
}

/// The most finished subagents [`AgentTranscript::agents_before`] carries; the
/// ones at work come whatever their number.
const MAX_AGENTS_BEFORE: usize = 500;

/// Cut the first `drop` entries off, the subagents among them going to the
/// end of `before` ([`AgentTranscript::agents_before`]).
pub(crate) fn cut_front(entries: &mut Vec<TranscriptEntry>, drop: usize, before: &mut Vec<TranscriptEntry>) {
    before.extend(entries.drain(..drop).filter(|entry| entry.kind == "agent"));
}

/// Keep the newest [`MAX_AGENTS_BEFORE`] of `before`, and every one at work.
pub(crate) fn bound_agents_before(before: &mut Vec<TranscriptEntry>) {
    let mut over = before.len().saturating_sub(MAX_AGENTS_BEFORE);
    before.retain(|entry| {
        let drop = over > 0 && !entry.running;
        over -= usize::from(drop);
        !drop
    });
}

/// Place `placed` among `entries` by time: each after the last entry that is
/// not later than it. One that predates what a tail read (`truncated`) kept is
/// handed back ([`AgentTranscript::agents_before`]) rather than shown at the
/// top of turns it came long before.
pub(crate) fn insert_by_time(entries: &mut Vec<TranscriptEntry>, placed: Vec<TranscriptEntry>, truncated: bool) -> Vec<TranscriptEntry> {
    fn epoch_ms(entry: &TranscriptEntry) -> Option<i64> {
        chrono::DateTime::parse_from_rfc3339(entry.at.as_deref()?).ok().map(|at| at.timestamp_millis())
    }
    let first = entries.iter().find_map(epoch_ms);
    let mut agents_before = Vec::new();
    for entry in placed {
        let Some(at) = epoch_ms(&entry) else {
            continue;
        };
        if truncated && first.is_none_or(|first| at < first) {
            agents_before.push(entry);
            continue;
        }
        let index = entries
            .iter()
            .rposition(|shown| epoch_ms(shown).is_some_and(|shown| shown <= at))
            .map_or(0, |index| index + 1);
        entries.insert(index, entry);
    }
    agents_before
}

/// A subagent's entry: its task as one bounded line, its kind beside it.
/// `None` when neither says anything.
pub(crate) fn agent_entry(task: &str, kind: Option<&str>, at: Option<String>) -> Option<TranscriptEntry> {
    let line = |raw: &str, bound: usize| -> Option<(String, bool)> {
        let text = clean_text(raw)?.split_whitespace().collect::<Vec<_>>().join(" ");
        let cut = text.chars().count() > bound;
        Some((if cut { text.chars().take(bound).collect() } else { text }, cut))
    };
    let (text, cut) = line(task, MAX_AGENT_CHARS).unwrap_or_default();
    let role = kind.and_then(|kind| line(kind, MAX_ROLE_CHARS)).map(|(role, _)| role);
    if text.is_empty() && role.is_none() {
        return None;
    }
    Some(TranscriptEntry { kind: "agent".to_string(), text, at, cut, role, ..Default::default() })
}

/// One turn as the phone shows it: `raw` cleaned (`clean_text`) and cut at
/// its kind's bound. `None` when nothing is left to show. Shared by every
/// reader, whatever the agent keeps its conversation in.
pub(crate) fn transcript_entry(role: &str, raw: &str, at: Option<String>) -> Option<TranscriptEntry> {
    let bound = if matches!(role, "answer" | "thinking") { MAX_ANSWER_CHARS } else { MAX_PROMPT_CHARS };
    let mut entry = TranscriptEntry {
        kind: role.to_string(),
        text: clean_text(raw)?,
        at,
        ..Default::default()
    };
    bound_entry(&mut entry, bound);
    Some(entry)
}

/// Cut `entry.text` at `bound` characters, marking the cut.
pub(super) fn bound_entry(entry: &mut TranscriptEntry, bound: usize) {
    if entry.text.chars().count() > bound {
        entry.text = entry.text.chars().take(bound).collect();
        entry.cut = true;
    }
}

/// The text fit to show: line endings normalized, control characters other
/// than the line break and the tab dropped, trimmed. Empty is no entry.
pub(super) fn clean_text(raw: &str) -> Option<String> {
    let text: String = raw
        .replace("\r\n", "\n")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .collect();
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}
