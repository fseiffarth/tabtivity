//! A helper in its asker's transcript reading (`docs/tab_coordination_plan.md`,
//! section 7, step 7c): the wrappers around the transcript, changes and watch
//! reads add one `agent` entry per helper of the tab whose launch uid is the
//! call's session id, and resolve a helper's handle to its own conversation,
//! read through its own CLI's reader (a Codex helper under a Claude parent).
//!
//! A handle is only ever resolved among that one tab's own helpers, so another
//! tab, project or class cannot open a helper's conversation with it.

use std::path::Path;

use crate::services::agent_transcript::{subagent_token, AgentTranscript, TranscriptEntry};

use super::Helper;

/// The task shown on an entry: the dock shows a line, the list a few.
const ENTRY_TEXT_CHARS: usize = 1_000;
/// Where the helpers' digest sits in a read's `version`.
const VERSION_MARK: &str = "+h";

/// Which process is asking: the window knows which helpers still run; any other
/// process (the phone's host with no window) reads the file and finds every
/// helper over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Window,
    Stored,
}

/// The helpers of one tab (`session_id` is the tab's launch uid).
#[derive(Clone, Debug, Default)]
pub struct Known {
    items: Vec<(Helper, bool)>,
    /// Ids of the live helpers whose own CLI's hook last said they wait on
    /// the user ([`super::waits_on_user`]); read when the helpers were.
    waiting: Vec<String>,
}

/// What a helper's conversation is read by.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    pub cmd: String,
    pub dir: String,
    pub since: i64,
    pub uid: String,
}

/// The helpers of the tab with launch uid `parent_uid` in project `project_id`
/// (a project's scope is its id). None for a remote read, a missing project or
/// an unreadable file: the reading is then the CLI's own, unchanged.
pub fn known(state: &Path, project_id: Option<&str>, parent_uid: &str, source: Source) -> Known {
    known_with(state, project_id, parent_uid, source, &super::waits_on_user)
}

/// [`known`] with the reading of a helper's turn passed in (`waits(uid)`).
pub fn known_with(state: &Path, project_id: Option<&str>, parent_uid: &str, source: Source, waits: &dyn Fn(&str) -> bool) -> Known {
    let Some(scope) = project_id.filter(|s| !s.is_empty() && !parent_uid.is_empty()) else { return Known::default() };
    let items = match source {
        Source::Window => super::of_parent(state, scope, parent_uid, crate::clock::now_ms()).unwrap_or_default(),
        Source::Stored => super::stored_of_parent(state, scope, parent_uid).into_iter().map(|h| (h, false)).collect(),
    };
    let waiting = items.iter().filter(|(h, live)| *live && waits(&h.uid)).map(|(h, _)| h.id.clone()).collect();
    Known { items, waiting }
}

/// [`known`] under this machine's state folder.
pub fn known_here(project_id: Option<&str>, parent_uid: &str, source: Source) -> Known {
    known(&crate::storage::state_dir(), project_id, parent_uid, source)
}

impl Known {
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// How many still run.
    pub fn live(&self) -> u32 {
        self.items.iter().filter(|(_, live)| *live).count() as u32
    }

    /// The conversation `token` names, if it is one of this tab's helpers.
    pub fn target(&self, token: &str) -> Option<Target> {
        self.items.iter().find(|(h, _)| subagent_token(&h.id) == token).map(|(h, _)| Target {
            cmd: h.cli.clone(),
            dir: h.cwd.clone(),
            since: i64::try_from(h.requested_at).unwrap_or(0),
            uid: h.uid.clone(),
        })
    }

    /// A short digest of which helpers exist, whether each runs and whether it
    /// waits on the user: a read's
    /// version carries it, so a helper that started or ended is never answered
    /// `unchanged`.
    pub fn digest(&self) -> String {
        let mut parts: Vec<String> = self.items.iter()
            .map(|(h, live)| format!("{}{}{}", h.id, u8::from(*live), u8::from(self.waiting.contains(&h.id))))
            .collect();
        parts.sort();
        crate::digest::sha256_hex(parts.join(",").as_bytes())[..8].to_string()
    }

    /// The `version` the wrapped read may pass on: the CLI's own part when the
    /// caller's digest still matches, else none (a full read).
    pub fn inner_version(&self, version: Option<&str>) -> Option<String> {
        let (base, mark) = version?.rsplit_once(VERSION_MARK)?;
        (mark == self.digest()).then(|| base.to_string())
    }

    /// `token`'s conversation read through its own CLI's reader, with the
    /// caller's own `version` (the helper's file is a different one from the
    /// parent's): `None` when the token names none of this tab's helpers.
    pub fn read(&self, project_id: Option<&str>, token: &str, version: Option<&str>, limit: usize) -> Option<AgentTranscript> {
        let t = self.target(token)?;
        Some(crate::services::agent_transcript::agent_session_transcript(&t.cmd, project_id, Some(&t.dir), Some(t.since), &t.uid, None, version, limit))
    }

    fn entry(h: &Helper, live: bool, waiting: bool) -> TranscriptEntry {
        let text: String = h.task.chars().take(ENTRY_TEXT_CHARS).collect();
        let role = match h.model.as_deref().filter(|m| !m.is_empty()) {
            Some(model) => format!("{} · {model}", h.cli),
            None => h.cli.clone(),
        };
        TranscriptEntry {
            kind: "agent".into(),
            cut: text.chars().count() < h.task.chars().count(),
            text,
            at: chrono::DateTime::from_timestamp_millis(i64::try_from(h.requested_at).unwrap_or(0))
                .map(|t| t.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
            subagent: Some(subagent_token(&h.id)),
            role: Some(role),
            // At work while it lives, and "background" so the dock keeps it at
            // work after the parent's own turn ended (`subagentAtWork`).
            running: live,
            finished: !live,
            background: true,
            helper: true,
            decision: live && waiting,
            ..TranscriptEntry::default()
        }
    }

    /// `read` (the tab's own conversation) with its helpers: one `agent` entry
    /// each in time order (one older than a cut-off reading goes to
    /// `agents_before`), the running ones in `running_agents`, the
    /// helpers' digest in `version`, and no filesystem watch while one runs (the
    /// Reader's own clock rereads it, since a helper's state is no file).
    pub fn apply(&self, mut read: AgentTranscript) -> AgentTranscript {
        if self.is_empty() || !read.available {
            return read;
        }
        if let Some(version) = read.version.take() {
            read.version = Some(format!("{version}{VERSION_MARK}{}", self.digest()));
        }
        if read.unchanged {
            return read;
        }
        let at_ms = |entry: &TranscriptEntry| entry.at.as_deref().and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok()).map(|t| t.timestamp_millis());
        let first = read.entries.iter().find_map(at_ms);
        let mut items: Vec<&(Helper, bool)> = self.items.iter().collect();
        items.sort_by_key(|(h, _)| h.requested_at);
        for (h, live) in items {
            let when = i64::try_from(h.requested_at).unwrap_or(0);
            if live_cut(read.truncated, first, when) {
                read.agents_before.push(Self::entry(h, *live, self.waiting.contains(&h.id)));
                continue;
            }
            let at = read.entries.iter().position(|e| at_ms(e).is_some_and(|t| t > when)).unwrap_or(read.entries.len());
            read.entries.insert(at, Self::entry(h, *live, self.waiting.contains(&h.id)));
        }
        read.running_agents += self.live();
        if self.live() > 0 {
            read.watched = false;
        }
        read
    }
}

/// Whether a helper is older than the first entry of a cut-off reading.
fn live_cut(truncated: bool, first: Option<i64>, when: i64) -> bool {
    truncated && first.is_some_and(|first| when < first)
}

#[cfg(test)]
mod tests;
