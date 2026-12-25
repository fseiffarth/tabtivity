//! A Claude session's `subagents/` folder: the files its subagents and workflow
//! runs are stored in, and a run's journal read as a conversation.

use super::*;

/// The subagent file whose handle is `token`: in `folder`, or in one of its
/// workflow runs' folders (`workflows/<run id>/`), where a `Workflow`'s agents
/// are written.
pub(super) fn claude_subagent_file(folder: &Path, token: &str) -> Option<PathBuf> {
    let named = |dir: &Path| {
        std::fs::read_dir(dir).ok()?.flatten().map(|entry| entry.path()).find(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_prefix("agent-")?.strip_suffix(".jsonl"))
                .is_some_and(|id| subagent_token(id) == token)
        })
    };
    named(folder).or_else(|| claude_workflow_dirs(folder).iter().find_map(|run| named(run)))
}

/// The folders of the workflow runs in `folder` (`workflows/<run id>/`),
/// real directories only — the agent writes them, a link is not followed.
fn claude_workflow_dirs(folder: &Path) -> Vec<PathBuf> {
    let Ok(runs) = std::fs::read_dir(folder.join("workflows")) else {
        return Vec::new();
    };
    runs.flatten().filter(|run| run.file_type().is_ok_and(|kind| kind.is_dir())).map(|run| run.path()).collect()
}

/// The run folder whose run id has the handle `token`.
pub(super) fn claude_workflow_dir(folder: &Path, token: &str) -> Option<PathBuf> {
    claude_workflow_dirs(folder)
        .into_iter()
        .find(|run| run.file_name().and_then(|name| name.to_str()).is_some_and(|id| subagent_token(id) == token))
}

/// What a subagent handle's conversation is stored in: its file, or — for a
/// workflow run — the run's journal, which the watch and the changes read go
/// by (it changes with every agent the run starts or ends).
pub(super) fn claude_conversation_file(folder: &Path, token: &str) -> Option<PathBuf> {
    claude_subagent_file(folder, token).or_else(|| Some(claude_workflow_dir(folder, token)?.join("journal.jsonl")))
}

/// The most of a run's `journal.jsonl` read; it holds every agent's result.
const MAX_JOURNAL_BYTES: u64 = 32 * 1024 * 1024;

/// A workflow run as a conversation: one `agent` entry per agent its journal
/// says started, in that order, the phase as the kind and the label as the
/// task. An agent is at work until the journal has its result. Only one whose
/// file is written yet can be opened.
pub(super) fn workflow_transcript(run: &Path, version: Option<&str>, limit: usize) -> Option<AgentTranscript> {
    use std::io::{BufRead, Read};
    let journal = run.join("journal.jsonl");
    let mut current = std::fs::metadata(run).map(|meta| fingerprint(&meta)).unwrap_or_default();
    let file = crate::services::home_io::open_regular(&journal);
    if let Some(meta) = file.as_ref().and_then(|file| file.metadata().ok()) {
        current = format!("{current}:{}", fingerprint(&meta));
    }
    if version == Some(current.as_str()) {
        return Some(AgentTranscript { available: true, version: Some(current), unchanged: true, ..Default::default() });
    }
    let mut entries: Vec<TranscriptEntry> = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    for line in std::io::BufReader::new(file?.take(MAX_JOURNAL_BYTES)).lines().map_while(Result::ok) {
        let Ok(record) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let text = |key: &str| record.get(key).and_then(Value::as_str);
        let Some(id) = text("agentId").filter(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric())) else {
            continue;
        };
        match text("type") {
            Some("started") => {
                let Some(mut entry) = agent_entry(text("label").unwrap_or_default(), text("phase"), None) else {
                    continue;
                };
                entry.running = true;
                entry.background = true;
                if run.join(format!("agent-{id}.jsonl")).is_file() {
                    entry.subagent = Some(subagent_token(id));
                }
                ids.push(id.to_string());
                entries.push(entry);
            }
            Some("result") => {
                if let Some(entry) = ids.iter().position(|known| known == id).map(|at| &mut entries[at]) {
                    entry.running = false;
                    entry.finished = true;
                }
            }
            _ => {}
        }
    }
    let running_agents = running_agents(&entries);
    let truncated = entries.len() > limit;
    if truncated {
        entries.drain(..entries.len() - limit);
    }
    Some(AgentTranscript { available: true, version: Some(current), entries, truncated, running_agents, ..Default::default() })
}

/// A subagent in a Claude session's folder: the agent id its file is named
/// by, and the worktree Claude made for it, when it made one.
pub(super) struct ClaudeSpawn {
    pub(super) id: String,
    pub(super) worktree: Option<String>,
    /// Spawned by another subagent (`parentAgentId`), not the session.
    pub(super) nested: bool,
}

/// The subagents in a Claude session's `folder`, by the tool call that
/// spawned each: `toolu_…` → its [`ClaudeSpawn`].
pub(super) fn claude_spawned(folder: &Path) -> std::collections::HashMap<String, ClaudeSpawn> {
    let mut spawned = std::collections::HashMap::new();
    let Ok(entries) = std::fs::read_dir(folder) else {
        return spawned;
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        let Some(id) = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| name.strip_prefix("agent-")?.strip_suffix(".meta.json"))
        else {
            continue;
        };
        // A few hundred bytes; anything past a record's cap is not Claude's.
        // Agent-written: never a link or a FIFO (gap 29).
        let Some(meta) = crate::services::home_io::read_record(&path).and_then(|text| serde_json::from_str::<Value>(&text).ok()) else {
            continue;
        };
        let text = |key: &str| meta.get(key).and_then(Value::as_str).filter(|value| !value.is_empty()).map(str::to_string);
        if let Some(call) = text("toolUseId") {
            let nested = text("parentAgentId").is_some() || meta.get("spawnDepth").and_then(Value::as_u64).is_some_and(|depth| depth > 1);
            spawned.insert(call, ClaudeSpawn { id: id.to_string(), worktree: text("worktreePath"), nested });
        }
    }
    spawned
}
