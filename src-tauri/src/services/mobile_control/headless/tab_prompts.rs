//! A tab's schedules and its prompts with no window: the scheduled rules of
//! `agent_tasks.json`, the project's collected prompts and history of
//! `agent_prompts.json`, and the prompts a phone holds while the agent works.
//! A rule made here is typed into the tab by the owner's scheduler
//! (`scheduler.rs`).

use std::collections::BTreeMap;
use std::path::Path;

use chrono::{DateTime, Local};

use super::local_time_zone;
use super::super::discovery::ResolvedTab;
use super::super::protocol::{AgentTabPrompt, AgentTabSchedules, PromptMutation, ScheduleMutation};
use crate::schema::agent_prompts::{ProjectAgentPrompt, ProjectAgentPromptInput, RecordedAgentPromptInput, SentAgentPromptInput};
use crate::schema::agent_tasks::{AgentScheduleRule, ScheduledAgentPrompt};
use crate::services::{agent_prompts, agent_tasks, schedule_mcp};
use crate::storage;

// ── Schedules and prompts ───────────────────────────────────────────────────

/// One tab's schedules as the desktop answers `Schedules`.
#[derive(Debug, Clone)]
pub struct TabSchedules {
    pub schedules: Vec<ScheduledAgentPrompt>,
    pub time_zone: String,
    pub next_runs: BTreeMap<String, String>,
}

/// `schedulesFor` off the file: the rows filed under the tab's binding, with
/// each enabled rule's next desktop-local occurrence.
pub fn schedules(
    state_dir: &Path,
    project_id: &str,
    schedule_target_id: &str,
    now: DateTime<Local>,
) -> Result<TabSchedules, String> {
    let schedules = agent_tasks::list_at(state_dir, project_id, schedule_target_id)?;
    let next_runs = schedules
        .iter()
        .filter_map(|schedule| next_run_key(schedule, now).map(|key| (schedule.id.clone(), key)))
        .collect();
    Ok(TabSchedules { schedules, time_zone: local_time_zone(), next_runs })
}

/// `nextScheduleOccurrence`'s key: a disabled rule has none, a one-time rule
/// that already ran has none, otherwise the next `YYYY-MM-DDTHH:MM` at or
/// after `now`.
pub fn next_run_key(schedule: &ScheduledAgentPrompt, now: DateTime<Local>) -> Option<String> {
    if !schedule.enabled {
        return None;
    }
    if let AgentScheduleRule::Once { at } = &schedule.rule {
        if schedule.last.is_some() {
            return None;
        }
        let wall = schedule_mcp::next_occurrence(&schedule.rule, now)?;
        return (wall >= now).then(|| at.clone());
    }
    schedule_mcp::next_occurrence(&schedule.rule, now).map(|at| at.format("%Y-%m-%dT%H:%M").to_string())
}

/// `promptsFor` off the file.
pub fn prompts(state_dir: &Path, project_id: &str) -> Result<Vec<ProjectAgentPrompt>, String> {
    agent_prompts::list_at(state_dir, project_id)
}

/// `Catalog`'s per-tab schedule summaries for the tabs of `project_id` that
/// carry a binding: total and enabled counts, the soonest next run, and up
/// to three upcoming enabled rules — from the same `schedules` the tab's
/// own sheet reads with no window.
pub fn schedule_summaries(
    state_dir: &Path,
    project_id: &str,
    tabs: &[ResolvedTab],
    now: DateTime<Local>,
) -> Vec<AgentTabSchedules> {
    tabs.iter()
        .filter(|tab| tab.public.kind == "agent")
        .filter_map(|tab| {
            let target = tab.schedule_target_id.as_deref().filter(|id| !id.is_empty())?;
            let listed = schedules(state_dir, project_id, target, now).ok()?;
            if listed.schedules.is_empty() {
                return None;
            }
            let mut upcoming = listed
                .schedules
                .iter()
                .filter_map(|rule| {
                    let at = listed.next_runs.get(&rule.id)?;
                    Some(AgentTabPrompt { text: rule.message.clone(), at: Some(at.clone()) })
                })
                .collect::<Vec<_>>();
            upcoming.sort_by(|a, b| a.at.cmp(&b.at));
            upcoming.truncate(3);
            Some(AgentTabSchedules {
                tmux_session: tab.tmux_name.clone(),
                total: listed.schedules.len() as u32,
                enabled: listed.schedules.iter().filter(|rule| rule.enabled).count() as u32,
                next: listed.next_runs.values().min().cloned(),
                upcoming,
            })
        })
        .collect()
}

/// `isSessionCommand` (`lib/agents/prompt/chart.ts`): a lone slash command,
/// or `/rename` / `/model` with arguments — the CLI's, not a prompt, and
/// never recorded as one.
pub fn is_session_command(prompt: &str) -> bool {
    let mut words = prompt.split_whitespace();
    let Some(head) = words.next() else {
        return false;
    };
    let head = head.to_ascii_lowercase();
    let shaped = head.len() > 1
        && head.starts_with('/')
        && head[1..].chars().all(|c| c.is_alphanumeric() || matches!(c, '_' | ':' | '-'));
    if !shaped {
        return false;
    }
    words.next().is_none() || matches!(head.as_str(), "/rename" | "/model")
}

/// `TabPrompt` with no window: the phone's composer sent `message` to the
/// tab through the sidecar's own tmux client; the words are recorded on the
/// project's prompt history as delivered, the way the desktop records them
/// (`recordTabPrompt`). A session command is not a prompt and is not
/// recorded. `Ok(false)` when nothing was recorded.
/// `phone`: the paired device that sent it.
pub fn record_prompt(state_dir: &Path, project_id: &str, tab: &ResolvedTab, message: &str, phone: Option<&str>) -> Result<bool, String> {
    let text = message.trim();
    // The chat assistant's scope keeps no prompt history (`agent_prompts`).
    if text.is_empty() || is_session_command(text) || storage::is_assistant_scope(project_id) {
        return Ok(false);
    }
    agent_prompts::record_at(
        state_dir,
        project_id,
        RecordedAgentPromptInput {
            id: crate::storage::uuid_v4(),
            message: text.to_string(),
            created_at: None,
            sent: SentAgentPromptInput {
                schedule_origin: None,
                tab_label: tab.public.label.clone(),
                session_id: tab.session_id.clone(),
                // A tab with no launch id is told apart by its binding
                // (`prompt/adopt.historyTabId`), as the window stamps it.
                tab_id: tab.session_id.is_none().then(|| tab.schedule_target_id.clone()).flatten(),
                preface: Vec::new(),
                agent: Some(tab.cmd.clone()),
                result: Some("delivered".to_string()),
                scheduled_for: None,
                sent_at: None,
                phone_device: phone.map(str::to_string),
                phone_name: None,
            },
        },
    )
    .map(|_| true)
}

// ── Schedules and prompts with no window ────────────────────────────────────

/// `ScheduleMutate` with no window: the rule lands in `agent_tasks.json`
/// under the file's lock (`upsert_in` / `delete_in`), as the desktop bridge
/// writes it — a create gets a fresh id, an update keeps the stored prefix
/// commands the phone never sees, a delete is plain. Answers the tab's rows
/// as `schedules` does. `Err("schedule_not_found")` for an update of a rule
/// that is gone. `phone` is the paired device asking: a rule it creates or
/// edits carries it (`phone_origin`) — an edit takes a desktop or agent rule
/// over, so revoking that phone cancels it (#2348).
pub fn schedule_mutate(
    state_dir: &Path,
    project_id: &str,
    schedule_target_id: &str,
    action: ScheduleMutation,
    phone: Option<&str>,
    now: DateTime<Local>,
) -> Result<TabSchedules, String> {
    let path = agent_tasks::file_path(state_dir);
    match action {
        ScheduleMutation::Delete { schedule_id } => {
            agent_tasks::delete_in(&path, project_id, schedule_target_id, &schedule_id, false)?;
        }
        ScheduleMutation::Create { schedule } => {
            let prompt = ScheduledAgentPrompt {
                id: crate::storage::uuid_v4(),
                enabled: schedule.enabled,
                message: schedule.message,
                rule: schedule.rule,
                preface: Vec::new(),
                last: None,
                origin: None,
                phone_device: phone.map(str::to_string),
                extra: Default::default(),
            };
            agent_tasks::upsert_in(&path, project_id, schedule_target_id, prompt, None)?;
        }
        ScheduleMutation::Update { schedule_id, schedule } => {
            let existing = agent_tasks::list_at(state_dir, project_id, schedule_target_id)?
                .into_iter()
                .find(|row| row.id == schedule_id)
                .ok_or_else(|| "schedule_not_found".to_string())?;
            let prompt = ScheduledAgentPrompt {
                id: schedule_id,
                enabled: schedule.enabled,
                message: schedule.message,
                rule: schedule.rule,
                preface: existing.preface,
                last: None,
                origin: None,
                phone_device: phone.map(str::to_string),
                extra: Default::default(),
            };
            agent_tasks::upsert_in(&path, project_id, schedule_target_id, prompt, None)?;
        }
    }
    schedules(state_dir, project_id, schedule_target_id, now)
}

/// The agent tab a headless send aims at: its binding and the facts the
/// history row carries.
pub struct SendTarget {
    pub schedule_target_id: String,
    pub label: String,
    pub session_id: Option<String>,
    pub agent: String,
}

/// `PromptMutate` with no window: a collected prompt is created, edited or
/// removed in `agent_prompts.json` under its lock; a send is the desktop's
/// send-now — a one-time rule at this machine's current minute under the
/// prompt's id (finished one-time rules pruned first at the tab's cap, the
/// id re-minted when a recurring rule holds it), then the prompt retired to
/// the history — and the sidecar's own scheduler delivers it at the next
/// idle point. Answers the project's remaining prompts. `phone` is the
/// paired device asking: a prompt it creates or edits carries it, and a
/// send's rule carries the sending phone, else the phone that wrote the
/// prompt (`phone_origin`, #2348).
pub fn prompt_mutate(
    state_dir: &Path,
    project_id: &str,
    action: PromptMutation,
    target: Option<SendTarget>,
    phone: Option<&str>,
    now: DateTime<Local>,
) -> Result<Vec<ProjectAgentPrompt>, String> {
    match action {
        PromptMutation::Delete { prompt_id } => agent_prompts::delete_at(state_dir, project_id, &prompt_id),
        PromptMutation::Create { prompt } => agent_prompts::upsert_at(
            state_dir,
            project_id,
            ProjectAgentPromptInput {
                id: crate::storage::uuid_v4(),
                message: prompt.message,
                tags: None,
                target: None,
                phone_device: phone.map(str::to_string),
            },
        ),
        PromptMutation::Update { prompt_id, prompt } => agent_prompts::upsert_at(
            state_dir,
            project_id,
            ProjectAgentPromptInput { id: prompt_id, message: prompt.message, tags: None, target: None, phone_device: phone.map(str::to_string) },
        ),
        PromptMutation::Send { prompt_id, .. } => {
            let target = target.ok_or_else(|| "tab_not_found".to_string())?;
            let prompt = agent_prompts::list_at(state_dir, project_id)?
                .into_iter()
                .find(|row| row.id == prompt_id)
                .ok_or_else(|| "prompt_not_found".to_string())?;
            let phone = phone.or(prompt.phone_device.as_deref());
            queue_prompt(state_dir, project_id, &target.schedule_target_id, &prompt.message, Some(&prompt.id), phone, now)?;
            agent_prompts::archive_at(
                state_dir,
                project_id,
                &prompt.id,
                SentAgentPromptInput {
                    schedule_origin: None,
                    tab_label: target.label,
                    tab_id: target.session_id.is_none().then(|| target.schedule_target_id.clone()),
                    session_id: target.session_id,
                    preface: Vec::new(),
                    agent: Some(target.agent),
                    result: None,
                    scheduled_for: None,
                    sent_at: None,
                    phone_device: phone.map(str::to_string),
                    phone_name: None,
                },
            )
        }
    }
}

/// `queuePromptForTab`: a one-time rule at this machine's current minute —
/// finished one-time rules pruned first at the tab's cap, `id` re-minted
/// when a recurring rule holds it (or none was given). Returns the rule's id.
/// `phone`: the paired device the prompt came from.
pub(in super::super) fn queue_prompt(
    state_dir: &Path,
    project_id: &str,
    target_id: &str,
    message: &str,
    id: Option<&str>,
    phone: Option<&str>,
    now: DateTime<Local>,
) -> Result<String, String> {
    let path = agent_tasks::file_path(state_dir);
    let existing = agent_tasks::list_at(state_dir, project_id, target_id)?;
    for pruned in schedules_to_prune_for_send(&existing) {
        agent_tasks::delete_in(&path, project_id, target_id, &pruned, false)?;
    }
    let id = id
        .filter(|id| {
            !existing
                .iter()
                .any(|rule| rule.id == *id && !matches!(rule.rule, AgentScheduleRule::Once { .. }))
        })
        .map_or_else(random_rule_id, |id| Ok(id.to_string()))?;
    let rule = ScheduledAgentPrompt {
        id: id.clone(),
        enabled: true,
        message: message.to_string(),
        rule: AgentScheduleRule::Once { at: now.format("%Y-%m-%dT%H:%M").to_string() },
        preface: Vec::new(),
        last: None,
        origin: None,
        phone_device: phone.map(str::to_string),
        extra: Default::default(),
    };
    agent_tasks::upsert_in(&path, project_id, target_id, rule, None)?;
    Ok(id)
}

/// A rule id the way the window mints one (`crypto.randomUUID`): a random
/// v4 UUID, which the phone's held-prompt route accepts back.
fn random_rule_id() -> Result<String, String> {
    let mut b = super::super::auth::random_bytes::<16>()?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex = crate::digest::hex(&b);
    Ok(format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]))
}

/// The words of a held prompt, or `invalid_prompt`: a command is the CLI's
/// own and never waits — the phone types those.
fn held_words(message: &str) -> Result<&str, String> {
    let text = message.trim();
    if text.is_empty() || is_session_command(text) {
        return Err("invalid_prompt".into());
    }
    Ok(text)
}

/// `HoldPrompt` with no window (`holdTabPrompt`): the phone sent `message`
/// while the agent worked; it is queued as a send-now rule on the tab's
/// binding, which the caller marks as a phone hold so the scheduler types it
/// at once. Returns the rule's id, which the phone edits it by. The rule
/// carries `phone`, the paired device that held it (`phone_origin`).
pub fn hold_prompt(state_dir: &Path, project_id: &str, tab: &ResolvedTab, message: &str, phone: Option<&str>, now: DateTime<Local>) -> Result<String, String> {
    let target = tab.schedule_target_id.as_deref().filter(|id| !id.is_empty()).ok_or_else(|| "tab_not_found".to_string())?;
    let text = held_words(message)?;
    queue_prompt(state_dir, project_id, target, text, None, phone, now)
}

/// `EditHeldPrompt` with no window (`editHeldTabPrompt`): new words for a
/// held prompt, kept only while its rule still waits. `held_gone` once it is
/// delivered (or is not a waiting one-time rule of this tab), `held_busy`
/// while it is being typed — never re-created, which would send it twice.
/// `phone`, the paired device editing, takes the rule over (#2348): a held
/// prompt the desktop queued then carries that phone, as one it held does.
pub fn edit_held_prompt(
    state_dir: &Path,
    project_id: &str,
    tab: &ResolvedTab,
    held_id: &str,
    message: &str,
    phone: Option<&str>,
) -> Result<(), String> {
    let target = tab.schedule_target_id.as_deref().filter(|id| !id.is_empty()).ok_or_else(|| "tab_not_found".to_string())?;
    let text = held_words(message)?;
    let held = agent_tasks::list_at(state_dir, project_id, target)?
        .into_iter()
        .find(|rule| rule.id == held_id)
        .filter(|rule| matches!(rule.rule, AgentScheduleRule::Once { .. }) && rule.last.is_none())
        .ok_or_else(|| "held_gone".to_string())?;
    let phone_device = phone.map(str::to_string).or(held.phone_device.clone());
    let rule = ScheduledAgentPrompt { message: text.to_string(), phone_device, ..held };
    match agent_tasks::upsert_in(&agent_tasks::file_path(state_dir), project_id, target, rule, Some(target)) {
        Ok(_) => Ok(()),
        Err(code) if code == agent_tasks::SCHEDULE_BUSY_ERROR => Err("held_busy".into()),
        Err(code) if code == agent_tasks::SCHEDULE_GONE_ERROR => Err("held_gone".into()),
        Err(error) => Err(error),
    }
}

/// `schedulesToPruneForSend` (`lib/agents/prompt/send.ts`): at the tab's
/// cap, the oldest finished one-time rules that make room for one more.
fn schedules_to_prune_for_send(schedules: &[ScheduledAgentPrompt]) -> Vec<String> {
    let room = agent_tasks::MAX_SCHEDULES as i64 - schedules.len() as i64;
    if room > 0 {
        return Vec::new();
    }
    let mut finished: Vec<&ScheduledAgentPrompt> = schedules
        .iter()
        .filter(|rule| matches!(rule.rule, AgentScheduleRule::Once { .. }) && rule.last.is_some())
        .collect();
    finished.sort_by(|a, b| {
        let at = |rule: &ScheduledAgentPrompt| rule.last.as_ref().map(|last| last.at.clone()).unwrap_or_default();
        at(a).cmp(&at(b))
    });
    finished.into_iter().take((1 - room) as usize).map(|rule| rule.id.clone()).collect()
}
