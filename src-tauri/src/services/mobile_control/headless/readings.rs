//! What the phone is told about the agent tabs with no window, all of it read
//! here: a tab's transcript, its turn state, model, subagents and newest
//! prompts, the seen stamp that quiets a finished turn, the project's git dot,
//! and the cache the host keeps of them (`READING_TTL`).

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::super::discovery::{ResolvedProject, ResolvedTab};
use super::super::protocol::{AgentTabPrompt, AgentTabPrompts, AgentTabStatus, AgentTabTiming};
use crate::services::agent_session;
use crate::services::agent_transcript::{self, AgentTranscript, DEFAULT_LIMIT};
use crate::services::agent_turn::{parse_turn_record, record_asks_async, TurnState, TURN_SUFFIX};
use crate::storage;

// ── Transcript ──────────────────────────────────────────────────────────────

/// The agents whose conversation the phone's Chat reads (`TRANSCRIPT_AGENTS`):
/// the chat CLIs that have a transcript reader.
const TRANSCRIPT_AGENTS: &[&str] = &["claude", "codex", "copilot", "opencode", "agy", "muse", "cursor-agent"];

/// `agentTranscriptFor` off the tab record: the same two "not yet" answers
/// (`no_session` for a transcript family whose hook has not recorded a
/// session yet, `unsupported` for the rest — every CLI off the chat list
/// [`agent_transcript::CHAT_AGENTS`] included), then the CLI's own transcript.
/// An OpenCode tab reads its folder's newest session — begun since the
/// launch a headless create stamped (`ResolvedTab::since`), so a new tab is
/// a new chat rather than the folder's last conversation — and needs no
/// session id, which a local-model OpenCode tab never has; that one is read
/// from the scope's local-model home.
pub fn transcript(
    project_id: &str,
    tab: &ResolvedTab,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: Option<usize>,
) -> AgentTranscript {
    transcript_with(project_id, tab, subagent, version, limit, false)
}

/// [`transcript`], with each turn's tool calls as `step` entries and the
/// reasoning the CLI writes out as `thinking` ones when `thinking` is set
/// (`agent_transcript::agent_session_transcript_with`) — the phone chat's
/// read, as the window's bridge asks for it; a next-prompt suggestion reads
/// without.
pub fn transcript_with(
    project_id: &str,
    tab: &ResolvedTab,
    subagent: Option<&str>,
    version: Option<&str>,
    limit: Option<usize>,
    thinking: bool,
) -> AgentTranscript {
    // A host tab's transcript is on the host: nothing here describes it, and
    // its `cwd` is empty (`discovery::TabPlace`).
    if tab.place.on_host() {
        return AgentTranscript::unavailable("unsupported");
    }
    if !agent_transcript::chat_offered(&tab.cmd) {
        return AgentTranscript::unavailable("unsupported");
    }
    if tab.local_model && tab.cmd == "opencode" {
        return agent_transcript::local_opencode_transcript(
            Some(project_id),
            Some(&tab.cwd),
            tab.since,
            tab.session_id.as_deref(),
            subagent,
            version,
            limit.unwrap_or(DEFAULT_LIMIT),
            thinking,
        );
    }
    let session_id = tab.session_id.as_deref().filter(|id| !id.is_empty());
    let Some(session_id) = session_id.or(matches!(tab.cmd.as_str(), "opencode" | "agy" | "muse" | "cursor-agent").then_some("")) else {
        let reason = if TRANSCRIPT_AGENTS.contains(&tab.cmd.as_str()) { "no_session" } else { "unsupported" };
        return AgentTranscript::unavailable(reason);
    };
    // Helpers the tab asked for (`tabs_helper`), read off their file: with no
    // window every one of them is over (`tab_helpers::transcript`).
    use crate::services::tab_helpers::transcript::{known_here, Source};
    let helpers = known_here(Some(project_id), session_id, Source::Stored);
    let limit = limit.unwrap_or(DEFAULT_LIMIT);
    if let Some(token) = subagent {
        if let Some(read) = helpers.read(Some(project_id), token, version, limit) {
            return read;
        }
    }
    let own_read = subagent.is_none() && !helpers.is_empty();
    let inner_version = if own_read { helpers.inner_version(version) } else { version.map(str::to_string) };
    let read = agent_transcript::agent_session_transcript_with(
        &tab.cmd,
        Some(project_id),
        Some(&tab.cwd),
        tab.since,
        session_id,
        subagent,
        inner_version.as_deref(),
        limit,
        thinking,
    );
    if own_read { helpers.apply(read) } else { read }
}

/// What the hooks' turn records and the tabs' transcripts say about a
/// project's agent tabs: the desktop's `statuses`, `timings` and `prompts`
/// rows of a `Catalog` answer, keyed by tmux name like those.
#[derive(Debug, Clone, Default)]
pub struct TurnReadings {
    pub statuses: Vec<AgentTabStatus>,
    pub timings: Vec<AgentTabTiming>,
    pub prompts: Vec<AgentTabPrompts>,
}

/// Exactly the inputs used to read and identify a local agent's rows. A host
/// tab's hooks and transcripts are on its own machine.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct ReadingTab {
    tmux_name: String,
    uid: String,
    cmd: String,
}

fn reading_tabs(tabs: &[ResolvedTab]) -> Vec<ReadingTab> {
    tabs.iter()
        .filter(|tab| tab.public.kind == "agent" && !tab.place.on_host())
        .filter_map(|tab| Some(ReadingTab {
            tmux_name: tab.tmux_name.clone(),
            uid: tab.session_id.as_ref().filter(|uid| !uid.is_empty())?.clone(),
            cmd: tab.cmd.clone(),
        }))
        .collect()
}

/// The newest turn record of a tab: the shared root's and, for a project
/// tab, the project's own slice (where a fenced agent's hook writes) — the
/// one with the later stamp wins. The record is `<state> <epoch seconds>`.
pub(in super::super) fn turn_record(state_dir: &Path, project_id: &str, uid: &str) -> Option<(TurnState, Option<u64>)> {
    newest_turn(state_dir, project_id, uid).map(|(state, at, _)| (state, at))
}

/// Whether that record's question is only Codex's async one.
pub(in super::super) fn turn_asks_async(state_dir: &Path, project_id: &str, uid: &str) -> bool {
    newest_turn(state_dir, project_id, uid).is_some_and(|(_, _, async_ask)| async_ask)
}

fn newest_turn(state_dir: &Path, project_id: &str, uid: &str) -> Option<(TurnState, Option<u64>, bool)> {
    if uid.is_empty() || uid.chars().any(|c| !(c.is_ascii_alphanumeric() || c == '-')) {
        return None;
    }
    let name = format!("{uid}{TURN_SUFFIX}");
    let live = state_dir.join("live_sessions");
    [live.join(&name), live.join(storage::project_key(project_id)).join(&name)]
        .iter()
        .filter_map(|path| {
            let text = crate::services::home_io::read_record(path)?;
            let state = parse_turn_record(&text)?;
            let at = text.split_whitespace().nth(1).and_then(|s| s.parse::<u64>().ok());
            Some((state, at, record_asks_async(&text)))
        })
        .max_by_key(|(_, at, _)| at.unwrap_or(0))
}

/// `Catalog`'s per-tab agent readings for `tabs` with no window: a turn in
/// flight is `working` (a decision pending, `question`), a finished one
/// `done`; an idle or unrecorded tab gets a timing row when its transcript
/// names a model or has subagents at work; every agent tab with a transcript
/// gets its newest prompts.
pub fn turn_readings(state_dir: &Path, project_id: &str, tabs: &[ResolvedTab]) -> TurnReadings {
    read_turns(state_dir, project_id, &reading_tabs(tabs))
}

fn read_turns(state_dir: &Path, project_id: &str, tabs: &[ReadingTab]) -> TurnReadings {
    let mut readings = TurnReadings::default();
    for tab in tabs {
        let uid = &tab.uid;
        let model = agent_session::agent_session_model(&tab.cmd, Some(project_id), uid);
        let subagents = agent_transcript::running_subagents(&tab.cmd, Some(project_id), uid);
        let record = turn_record(state_dir, project_id, uid);
        let ms = |at: Option<u64>| at.map(|secs| secs.saturating_mul(1000));
        match record {
            Some((TurnState::Working, at)) | Some((TurnState::Decision, at)) => {
                let status = if matches!(record, Some((TurnState::Decision, _))) { "question" } else { "working" };
                readings.statuses.push(AgentTabStatus {
                    tmux_session: tab.tmux_name.clone(),
                    status: status.to_string(),
                    model: model.clone(),
                    plan: false,
                    goal: false,
                    working_at: ms(at),
                    done_at: None,
                    turn_started_at: None,
                    subagents,
                });
            }
            // A finished turn the phone already watched (`mark_seen`, H3) is a
            // read one: it keeps its timing and its model, not its status.
            Some((TurnState::Done, at)) if seen_at(state_dir, uid).is_some_and(|seen| at.unwrap_or(0) <= seen) => {
                readings.timings.push(AgentTabTiming {
                    tmux_session: tab.tmux_name.clone(),
                    model: model.clone(),
                    plan: false,
                    goal: false,
                    working_at: None,
                    done_at: ms(at),
                    turn_started_at: None,
                    subagents,
                });
            }
            Some((TurnState::Done, at)) => readings.statuses.push(AgentTabStatus {
                tmux_session: tab.tmux_name.clone(),
                status: "done".to_string(),
                model: model.clone(),
                plan: false,
                goal: false,
                working_at: None,
                done_at: ms(at),
                turn_started_at: None,
                subagents,
            }),
            _ => {
                if model.is_some() || subagents > 0 {
                    readings.timings.push(AgentTabTiming {
                        tmux_session: tab.tmux_name.clone(),
                        model: model.clone(),
                        plan: false,
                        goal: false,
                        working_at: None,
                        done_at: None,
                        turn_started_at: None,
                        subagents,
                    });
                }
            }
        }
        let prompts = agent_session::agent_session_recent_prompts(&tab.cmd, Some(project_id), uid);
        if !prompts.is_empty() {
            readings.prompts.push(AgentTabPrompts {
                tmux_session: tab.tmux_name.clone(),
                prompts: prompts
                    .into_iter()
                    .map(|prompt| AgentTabPrompt { text: prompt.text, at: Some(prompt.at) })
                    .collect(),
            });
        }
    }
    readings
}

/// The project pill's git dot, probed here rather than read off the pills:
/// `gitDirtyState`'s ladder (untracked or unstaged ▸ staged ▸ unpushed),
/// none for a clean tree or no repo. Blocking — one hardened git spawn (a
/// clean branch with no upstream pays the namesake lookup too) — so the host
/// runs it off the async thread and caches it.
pub fn git_dot_for(dir: &Path) -> Option<&'static str> {
    let dir = dir.to_string_lossy().into_owned();
    let status = crate::commands::git::git_status_probe(dir.clone(), false).ok()?;
    if !status.is_repo {
        return None;
    }
    if status.untracked > 0 || status.unstaged > 0 {
        return Some("dirty");
    }
    if status.staged > 0 {
        return Some("staged");
    }
    (crate::commands::git::unpushed_count(&status, dir) > 0).then_some("unpushed")
}

/// How long a headless reading stands before it is taken again: the phone
/// polls the project list and screen every few seconds, and each git dot is
/// two git spawns, each turn reading a transcript walk per agent tab.
/// Long under test: a loaded machine can take 10 s over a few requests, and the
/// expiry has its own test with a made-up clock.
pub const READING_TTL: Duration = Duration::from_secs(if cfg!(test) { 600 } else { 10 });

/// The host's cache of the headless readings, per raw project id.
#[derive(Debug, Default)]
pub struct ReadingCache {
    git: HashMap<String, (Instant, Option<&'static str>)>,
    readings: HashMap<String, Arc<TurnSlot>>,
}

/// Concurrent polls for the same inputs await one disk read. Replacing the
/// slot detaches an older worker, which can only fill its own cell.
#[derive(Debug, Default)]
pub(in super::super) struct TurnSlot {
    pub(super) tabs: Vec<ReadingTab>,
    pub(super) result: tokio::sync::OnceCell<(Instant, TurnReadings)>,
}

impl TurnSlot {
    pub(in super::super) async fn read(self: &Arc<Self>, state_dir: &Path, project_id: &str) -> TurnReadings {
        if self.tabs.is_empty() {
            return TurnReadings::default();
        }
        let result = self.result.get_or_try_init(|| {
            let slot = self.clone();
            let dir = state_dir.to_owned();
            let id = project_id.to_owned();
            tokio::task::spawn_blocking(move || {
                let rows = read_turns(&dir, &id, &slot.tabs);
                (Instant::now(), rows)
            })
        }).await;
        result.map(|(_, rows)| rows.clone()).unwrap_or_default()
    }
}

impl ReadingCache {
    /// The cached git dot of `raw_id` while it is fresh.
    pub fn git(&self, raw_id: &str, now: Instant) -> Option<Option<&'static str>> {
        self.git.get(raw_id).filter(|(at, _)| now.duration_since(*at) < READING_TTL).map(|(_, dot)| *dot)
    }

    pub fn set_git(&mut self, raw_id: &str, dot: Option<&'static str>, now: Instant) {
        self.git.insert(raw_id.to_string(), (now, dot));
    }

    pub(in super::super) fn turn_slot(&mut self, raw_id: &str, tabs: &[ResolvedTab], now: Instant) -> Arc<TurnSlot> {
        let inputs = reading_tabs(tabs);
        if let Some(slot) = self.readings.get(raw_id) {
            let fresh = slot.result.get().is_none_or(|(at, _)| now.duration_since(*at) < READING_TTL);
            if fresh && slot.tabs == inputs {
                return slot.clone();
            }
        }
        let slot = Arc::new(TurnSlot { tabs: inputs, result: Default::default() });
        self.readings.insert(raw_id.to_owned(), slot.clone());
        slot
    }

    pub(in super::super) fn invalidate_turns(&mut self, raw_id: &str) {
        self.readings.remove(raw_id);
    }
}

/// `TabSeen` with no window: when the phone last had the tab on screen,
/// stamped per session uid at `<state_dir>/mobile-control/seen/<uid>` (epoch
/// seconds). A turn that finished at or before the stamp is not reported
/// `done` again by the headless readings — the desktop's `clearAttention`,
/// remembered on disk since the sidecar answers from files.
pub fn mark_seen(state_dir: &Path, uid: &str, now_secs: u64) {
    if uid.is_empty() || uid.chars().any(|c| !(c.is_ascii_alphanumeric() || c == '-')) {
        return;
    }
    let dir = state_dir.join("mobile-control").join("seen");
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let _ = std::fs::write(dir.join(uid), now_secs.to_string());
}

// ── Agent status with no window ─────────────────────────────────────────────

/// `AgentStatus` with no window: the state off the hooks' turn record (the
/// catalog's reading for the tab), today's tally off `usage_stats.json`
/// (the same UTC day the desktop recap calls today), and no usage panel —
/// reading one runs the agent's CLI, which needs the window's agent home.
pub fn agent_status(state_dir: &Path, project: &ResolvedProject, tab: &ResolvedTab) -> super::super::protocol::MobileAgentStatus {
    let readings = turn_readings(state_dir, &project.raw_id, std::slice::from_ref(tab));
    let state = readings
        .statuses
        .into_iter()
        .find(|row| row.tmux_session == tab.tmux_name)
        .map(|row| row.status)
        .unwrap_or_else(|| "idle".to_string());
    let stats: crate::schema::usage_stats::UsageStats = storage::read_json(&state_dir.join(crate::schema::usage_stats::STATS_FILE)).unwrap_or_default();
    let day = stats
        .daily_for(&project.raw_id)
        .remove(&chrono::Utc::now().format("%Y-%m-%d").to_string())
        .unwrap_or_default();
    let count = |key: &str| day.get(key).copied().unwrap_or(0);
    super::super::protocol::MobileAgentStatus {
        state,
        label: tab.public.label.clone(),
        agent: tab.public.agent_label.clone(),
        project: project.public.label.clone(),
        today: super::super::protocol::MobileAgentTally {
            prompts: count(&format!("agent.prompt.{}", tab.cmd)),
            worked_s: count("agent.worked_s"),
            decisions: count("agent.decision"),
            done: count("agent.done"),
        },
        usage: super::super::protocol::MobileAgentUsage {
            label: tab.public.agent_label.clone().unwrap_or_else(|| tab.cmd.clone()),
            supported: false,
            raw: None,
            error: Some("desktop_unavailable".to_string()),
            cached: false,
        },
    }
}

fn seen_at(state_dir: &Path, uid: &str) -> Option<u64> {
    if uid.is_empty() || uid.chars().any(|c| !(c.is_ascii_alphanumeric() || c == '-')) {
        return None;
    }
    std::fs::read_to_string(state_dir.join("mobile-control").join("seen").join(uid))
        .ok()?
        .trim()
        .parse()
        .ok()
}
