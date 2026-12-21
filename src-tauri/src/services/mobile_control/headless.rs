//! Answers for the phone with no desktop window open (headless owner plan,
//! H0).
//!
//! The persisted-state request kinds — the to-do board, a calendar month, a
//! tab's schedules, a project's collected prompts and an agent transcript —
//! are read straight from the state dir and shaped exactly as the desktop's
//! `MobileBridgeHost` shapes them, opaque ids included (same host key, same
//! domains), so a phone that read a board through the window and reads it
//! again through this module sees the same ids. `host.rs` reaches for these
//! only once the desktop's control socket reported the window closed.
//!
//! Read-only but for one write (H1b): a create goes through the workspace
//! service's owner-side primitive (`workspace::create_tab_in`, under the
//! session file's lock), and nothing here touches `calendar.json` or
//! `agent_tasks.json`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local};
use serde_json::json;

use super::discovery::{key_id, ResolvedProject, ResolvedTab, ScopeKind};
use super::protocol::{
    AgentCatalogEntry, AgentTabPrompt, AgentTabPrompts, AgentTabSchedules, AgentTabStatus,
    AgentTabTiming, CreateTabKind, CreateTabRequest, MobileCalendarEvent, MobileCalendarInfo,
    MobileCalendarSnapshot, PromptMutation, ScheduleMutation, TodoBoardSnapshot, TodoCalendar,
    TodoCard, TodoColumn, TodoProject, TodoSubtask,
};
use crate::schema::agent_prompts::{ProjectAgentPrompt, ProjectAgentPromptInput, RecordedAgentPromptInput, SentAgentPromptInput};
use crate::schema::agent_tasks::{AgentScheduleRule, ScheduledAgentPrompt};
use crate::schema::calendar::{Calendar, CalendarData};
use crate::schema::project::TabEntry;
use crate::services::agent_session;
use crate::services::agent_transcript::{self, AgentTranscript, DEFAULT_LIMIT};
use crate::services::agent_turn::{parse_turn_record, record_asks_async, TurnState, TURN_SUFFIX};
use crate::terminal::PtyOptions;
use crate::services::calendar_recurrence::{expand_events, month_window};
use crate::services::todo_board::{board_columns, column_of, fallback_column_id};
use crate::services::{agent_prompts, agent_tasks, schedule_mcp};
use crate::storage;

/// The desktop's cap on one month answer (`MOBILE_CALENDAR_EVENTS`).
const MOBILE_CALENDAR_EVENTS: usize = 400;

/// The category keys with a colour of their own (`calendarCategories.ts`).
const CATEGORY_KEYS: &[&str] = &["work", "personal", "meeting", "travel", "birthday", "holiday", "important"];

fn calendar_data(state_dir: &Path) -> Result<CalendarData, String> {
    crate::services::calendar_store::read_data(&state_dir.join("calendar.json"))
}

/// `boundedText`: at most `max_bytes`, cut on a character boundary.
fn bounded(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_string();
    }
    value[..value.floor_char_boundary(max_bytes)].to_string()
}

fn extra_string(extra: &std::collections::HashMap<String, serde_json::Value>, key: &str) -> bool {
    extra.get(key).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty())
}

/// `eventColor` over `calendarColor`: a known category's own swatch, else the
/// calendar's colour, else the accent.
fn event_color(category: &str, calendars: &[Calendar], calendar_id: &str) -> String {
    if CATEGORY_KEYS.contains(&category) {
        return format!("var(--cal-cat-{category})");
    }
    calendars
        .iter()
        .find(|c| c.id == calendar_id)
        .map(|c| c.color.clone())
        .unwrap_or_else(|| "var(--accent)".to_string())
}

// ── To-do board ─────────────────────────────────────────────────────────────

/// The board as `todoSnapshot` publishes it. `today` is the desktop-local
/// `"YYYY-MM-DD"` (or a full stamp) the date columns are read against.
pub fn todo_board(state_dir: &Path, host_key: &[u8], today: &str) -> Result<TodoBoardSnapshot, String> {
    let data = calendar_data(state_dir)?;
    let columns = board_columns(&data.task_columns);
    let intake = fallback_column_id(&columns);
    let id = |domain: &str, value: &str| key_id(host_key, domain, &[value]);
    Ok(TodoBoardSnapshot {
        columns: columns
            .iter()
            .map(|column| TodoColumn {
                id: column.id.clone(),
                name: column.name.clone(),
                position: column.position,
                done: column.done,
                archived: column.archived,
                intake: column.id == intake,
                overdue: column.overdue,
                due_today: column.due_today,
                color: (!column.color.is_empty()).then(|| column.color.clone()),
            })
            .collect(),
        tasks: data
            .tasks
            .iter()
            .map(|task| TodoCard {
                id: id("task", &task.id),
                title: task.title.clone(),
                column: column_of(task, &columns, today),
                done: task.percent >= 100,
                due: task.due.clone().filter(|d| !d.is_empty()),
                notes: Some(task.notes.clone()),
                priority: task.priority,
                percent: task.percent,
                rank: task.rank,
                calendar_id: id("calendar", &task.calendar_id),
                project_id: (!task.project_id.is_empty()).then(|| id("project", &task.project_id)),
                tags: task.tags.clone(),
                subtasks: task
                    .subtasks
                    .iter()
                    .map(|step| TodoSubtask { id: id("subtask", &step.id), title: step.title.clone(), done: step.done })
                    .collect(),
            })
            .collect(),
        calendars: data
            .calendars
            .iter()
            .map(|entry| TodoCalendar { id: id("calendar", &entry.id), name: entry.name.clone() })
            .collect(),
        projects: project_names(state_dir)
            .into_iter()
            .map(|(raw, name)| TodoProject { id: id("project", &raw), name })
            .collect(),
    })
}

/// Every registered project's `(id, name)`, in registry order — what the
/// board's project chips resolve against. Tolerant of any registry shape:
/// an entry without both strings is simply not offered.
pub(super) fn project_names(state_dir: &Path) -> Vec<(String, String)> {
    let Ok(bytes) = std::fs::read(state_dir.join("projects.json")) else {
        return Vec::new();
    };
    let Ok(rows) = serde_json::from_slice::<Vec<serde_json::Value>>(&bytes) else {
        return Vec::new();
    };
    rows.iter()
        .filter_map(|row| {
            let id = row.get("id")?.as_str()?;
            let name = row.get("name")?.as_str()?;
            Some((id.to_string(), name.to_string()))
        })
        .collect()
}

// ── Calendar month ──────────────────────────────────────────────────────────

/// A validated `YYYY-MM` as `(year, month)`.
fn parse_month(month: &str) -> Option<(i32, u32)> {
    if month.len() != 7 || !month.is_ascii() {
        return None;
    }
    let (year, mon) = month.split_once('-')?;
    let year: i32 = year.parse().ok()?;
    let mon: u32 = mon.parse().ok()?;
    ((1000..=9999).contains(&year) && (1..=12).contains(&mon)).then_some((year, mon))
}

/// The month as `calendarSnapshot` publishes it: the six-week grid's window,
/// visible calendars only, recurrence expanded, at most
/// [`MOBILE_CALENDAR_EVENTS`] occurrences.
pub fn calendar_month(state_dir: &Path, host_key: &[u8], month: &str) -> Result<MobileCalendarSnapshot, String> {
    let (year, mon) = parse_month(month).ok_or_else(|| "invalid_month".to_string())?;
    let data = calendar_data(state_dir)?;
    let week_start = calendar_week_start(state_dir);
    let (window_start, window_end) = month_window(year, mon, u32::from(week_start), 6);
    let visible: HashSet<String> = data.calendars.iter().filter(|c| c.visible).map(|c| c.id.clone()).collect();
    let mut occurrences = expand_events(&data.events, &window_start, &window_end, Some(&visible));
    // Cut day by day (`sortOccurrencesByDay`): `expand_events` puts every
    // all-day row of the window first, so a cap on it dropped later weeks'
    // timed events.
    occurrences.sort_by(|a, b| {
        a.start
            .get(..10)
            .cmp(&b.start.get(..10))
            .then_with(|| b.all_day.cmp(&a.all_day))
            .then_with(|| a.start.cmp(&b.start))
            .then_with(|| a.title.cmp(&b.title))
    });
    let shown = &occurrences[..occurrences.len().min(MOBILE_CALENDAR_EVENTS)];
    let id = |domain: &str, value: &str| key_id(host_key, domain, &[value]);
    let optional = |value: &str, max: usize| (!value.is_empty()).then(|| bounded(value, max));
    Ok(MobileCalendarSnapshot {
        month: month.to_string(),
        week_start,
        calendars: data
            .calendars
            .iter()
            .map(|entry| MobileCalendarInfo {
                id: id("calendar", &entry.id),
                name: bounded(&entry.name, 160),
                color: bounded(&entry.color, 64),
                visible: entry.visible,
                readonly: entry.readonly,
                // Only the fact: a feed URL routinely embeds a private token.
                subscribed: extra_string(&entry.extra, "source_url"),
                caldav: extra_string(&entry.extra, "caldav_account_id"),
            })
            .collect(),
        truncated: occurrences.len() > shown.len(),
        events: shown
            .iter()
            .map(|occurrence| {
                let color = bounded(&event_color(&occurrence.category, &data.calendars, &occurrence.calendar_id), 32);
                MobileCalendarEvent {
                    id: id("event", &occurrence.event_id),
                    calendar_id: id("calendar", &occurrence.calendar_id),
                    occurrence_start: bounded(&occurrence.occurrence_start, 32),
                    start: bounded(&occurrence.start, 32),
                    end: bounded(&occurrence.end, 32),
                    all_day: occurrence.all_day,
                    title: bounded(&occurrence.title, 240),
                    location: optional(&occurrence.location, 160),
                    notes: optional(&occurrence.notes, 16 * 1024),
                    conference: optional(&occurrence.conference, 2_000),
                    category: optional(&occurrence.category, 80),
                    color: if color.is_empty() { "#7c6cff".to_string() } else { color },
                    status: (occurrence.status == "cancelled").then(|| "cancelled".to_string()),
                    recurring: occurrence.recurring,
                }
            })
            .collect(),
    })
}

/// The desktop's week-start preference: 0 = Sunday, otherwise Monday.
fn calendar_week_start(state_dir: &Path) -> u8 {
    let settings: Option<crate::schema::Settings> = storage::read_json(&state_dir.join("settings.json")).ok();
    match settings.and_then(|s| s.calendar_week_start) {
        Some(0) => 0,
        _ => 1,
    }
}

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

// ── Catalog, activity, git dots and create (H1b) ────────────────────────────
//
// The rest of what the phone's project screen reads through the window, and
// the one write the owner can do on its own: `Create`. The catalog's agent
// list, the agent tabs' turn state, their schedule summaries and prompts and
// the project's git dot are read off the state dir and the tabs' own
// transcripts; a create is `workspace::create_tab_in` (the owner mints the
// id, the tmux name and an agent's schedule binding) followed by a detached
// spawn through the seam the host hands in — `launch_prep::prepare` plus
// the session mux's `spawn_detached` in production, a recorder in tests.

/// A built-in agent the phone may start with no window: the registry's
/// label and binary under the opaque id the desktop mints for it
/// (`mobile_opaque_id("agent", cmd)`), so the phone's pick resolves on
/// either side.
#[derive(Debug, Clone)]
pub struct AgentChoice {
    pub public: AgentCatalogEntry,
    pub bin: &'static str,
}

/// The `disabled_agents` list of `settings.json` (registry ids; a binary
/// name is accepted too, as the desktop's own filter reads them).
fn disabled_agents(state_dir: &Path) -> HashSet<String> {
    std::fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|settings| {
            settings.get("disabled_agents").and_then(|list| {
                list.as_array()
                    .map(|rows| rows.iter().filter_map(|row| row.as_str().map(str::to_string)).collect())
            })
        })
        .unwrap_or_default()
}

/// `default_agent_cmd` of `settings.json` — a registry id or a binary, as
/// the desktop's readers take it — "claude" when unset.
fn default_agent(state_dir: &Path) -> String {
    std::fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|settings| settings.get("default_agent_cmd")?.as_str().map(|cmd| cmd.trim().to_string()))
        .filter(|cmd| !cmd.is_empty())
        .unwrap_or_else(|| "claude".to_string())
}

/// `agentChoices` with no window: the resumable built-ins that are installed
/// (`installed`, the registry probe in production) and not switched off in
/// the settings. Custom agents need the desktop's own probe and are not
/// offered here; `modes` is empty, as the desktop sends it.
pub fn agents(state_dir: &Path, host_key: &[u8], installed: &dyn Fn(&str) -> bool) -> Vec<AgentChoice> {
    let disabled = disabled_agents(state_dir);
    let default = default_agent(state_dir);
    super::discovery::resumable_builtins()
        .into_iter()
        .filter_map(|bin| {
            let label = crate::services::agent_registry::agent_label_for_bin(bin)?;
            let id = crate::services::agent_registry::agent_id_for_bin(bin)?;
            if disabled.contains(id) || disabled.contains(bin) || !installed(bin) {
                return None;
            }
            Some(AgentChoice {
                public: AgentCatalogEntry {
                    id: key_id(host_key, "agent", &[bin]),
                    label: label.to_string(),
                    modes: Vec::new(),
                    default: default == bin || default == id,
                },
                bin,
            })
        })
        .collect()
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
struct ReadingTab {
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
pub(super) fn turn_record(state_dir: &Path, project_id: &str, uid: &str) -> Option<(TurnState, Option<u64>)> {
    newest_turn(state_dir, project_id, uid).map(|(state, at, _)| (state, at))
}

/// Whether that record's question is only Codex's async one.
pub(super) fn turn_asks_async(state_dir: &Path, project_id: &str, uid: &str) -> bool {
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
pub const READING_TTL: Duration = Duration::from_secs(10);

/// The host's cache of the headless readings, per raw project id.
#[derive(Debug, Default)]
pub struct ReadingCache {
    git: HashMap<String, (Instant, Option<&'static str>)>,
    readings: HashMap<String, Arc<TurnSlot>>,
}

/// Concurrent polls for the same inputs await one disk read. Replacing the
/// slot detaches an older worker, which can only fill its own cell.
#[derive(Debug, Default)]
pub(super) struct TurnSlot {
    tabs: Vec<ReadingTab>,
    result: tokio::sync::OnceCell<(Instant, TurnReadings)>,
}

impl TurnSlot {
    pub(super) async fn read(self: &Arc<Self>, state_dir: &Path, project_id: &str) -> TurnReadings {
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

    pub(super) fn turn_slot(&mut self, raw_id: &str, tabs: &[ResolvedTab], now: Instant) -> Arc<TurnSlot> {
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

    pub(super) fn invalidate_turns(&mut self, raw_id: &str) {
        self.readings.remove(raw_id);
    }
}

/// The owner's spawn of a tab with no window: `PtyOptions` in, the process
/// running (detached, under the tab's tmux name) or the reason it is not.
pub type HeadlessLaunch =
    Arc<dyn Fn(PtyOptions) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;

/// Why a headless create was refused, as the phone's error code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CreateRefusal {
    /// The request needs the window: a sign-in, a worktree, a local model, a
    /// mode, a sign-in like a tab, or the root console.
    DesktopUnavailable,
    UnknownAgent,
    /// A cloud session the agent or scope does not offer
    /// (`unsupported_cloud`), or one whose launch takes a task and got none
    /// (`task_required`) — the desktop's own codes for the same requests.
    Cloud(&'static str),
    /// The tab would run where no local tmux session carries it (a remote
    /// host, a container, a VM): the phone cannot attach to it.
    NotAttachable,
    /// The assistant service or the scope's gate refused the chat: a fixed
    /// category (`assistant::Refusal::code`, or `assistant_off`), never text a
    /// client sent.
    Assistant(&'static str),
    /// A box create named a place the scope does not hold (or one that is no
    /// place: a container, a missing root). Never turned into the box folder.
    PlaceNotFound,
    /// The tab was minted and then taken back out: the spawn failed.
    LaunchFailed(String),
    Persist(String),
    /// The worktree the ＋ sheet named is not one of the project's now.
    WorktreeNotFound,
}

impl CreateRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::DesktopUnavailable => "desktop_unavailable",
            Self::WorktreeNotFound => "worktree_not_found",
            Self::UnknownAgent => "unknown_agent",
            Self::NotAttachable => "not_attachable",
            Self::PlaceNotFound => "place_not_found",
            Self::Assistant(code) | Self::Cloud(code) => code,
            Self::LaunchFailed(_) => "launch_failed",
            Self::Persist(_) => "persist_failed",
        }
    }
}

/// What a headless create answers: the tab's tmux name — the same answer the
/// desktop's `Created` carries — and whether the request had already been
/// answered (the phone retries a create until it sees the tab).
#[derive(Debug, Clone)]
pub struct HeadlessCreated {
    pub tmux_session: String,
    pub existed: bool,
}

/// A scope's session file under `state_dir`, as `terminal_service` keys it.
pub fn session_file(state_dir: &Path, raw_id: &str) -> std::path::PathBuf {
    state_dir.join("sessions").join(storage::project_key(raw_id)).join("terminals.json")
}

/// Start the tab the owner just minted, detached. A refused or failed launch
/// takes the record back out of the session file, so a tab that never ran is
/// not left for a window to restore.
async fn launch_minted(state_dir: &Path, path: &Path, raw_id: &str, tab: &TabEntry, launch: &HeadlessLaunch) -> Result<(), CreateRefusal> {
    let launched = match launch_options(state_dir, raw_id, tab) {
        Ok(options) => launch(options).await.map_err(CreateRefusal::LaunchFailed),
        Err(NotAttachable) => Err(CreateRefusal::NotAttachable),
    };
    if launched.is_err() {
        let id = crate::services::workspace::tab_id(tab).map(str::to_string);
        let _ = crate::services::workspace::edit_in(path, raw_id, |session| {
            // project-tree-read: ok — the state-dir session file the owner just wrote, keyed by scope id.
            session.tab_layout.retain(|tab| crate::services::workspace::tab_id(tab) != id.as_deref());
            Ok(())
        });
    }
    launched
}

/// The assistant arm of [`create_tab`]: resolve the opaque launch, build the
/// record with `assistant::new_chat_record` (one path for the desktop command
/// and this), append it under the session file's lock and start it detached.
async fn create_chat(
    state_dir: &Path,
    host_key: &[u8],
    project: &ResolvedProject,
    request: &CreateTabRequest,
    choices: &[super::assistant::Choice],
    launch: &HeadlessLaunch,
) -> Result<HeadlessCreated, CreateRefusal> {
    let (Some(handle), true, CreateTabKind::Agent) =
        (request.assistant.as_deref(), project.public.kind == ScopeKind::Assistant, &request.kind)
    else {
        return Err(CreateRefusal::UnknownAgent);
    };
    // The perimeter again, at the point of use: the catalog that listed the
    // scope may be a few seconds old.
    if !super::discovery::assistant_open(state_dir) {
        return Err(CreateRefusal::Assistant("assistant_off"));
    }
    let chosen = super::assistant::resolve(choices, handle).ok_or(CreateRefusal::UnknownAgent)?;
    let request_hash = key_id(host_key, "request", &[&request.idempotency_key]);
    let uid = crate::storage::uuid_v4();
    let record = crate::services::assistant::new_chat_record(state_dir, &chosen, &uid, Some(&request_hash), request.assistant_device.as_deref())
        .map_err(|refusal| CreateRefusal::Assistant(refusal.code()))?;
    let path = session_file(state_dir, &project.raw_id);
    let created = crate::services::workspace::create_tab_in(&path, &project.raw_id, record, Some(&request_hash))
        .map_err(CreateRefusal::Persist)?;
    let tmux_session = crate::services::workspace::tmux_of(&created.tab)
        .ok_or_else(|| CreateRefusal::Persist("the owner minted no tmux name".to_string()))?
        .to_string();
    if created.existed {
        return Ok(HeadlessCreated { tmux_session, existed: true });
    }
    launch_minted(state_dir, &path, &project.raw_id, &created.tab, launch).await?;
    Ok(HeadlessCreated { tmux_session, existed: false })
}

/// The tab record a headless create appends — `buildStaticTabSpec`'s shape:
/// a shell is the bare login shell; an agent is its binary with a fresh
/// session uuid as `sessionId`, `<UPPER>_TAB_UID` and, for the CLIs that take
/// one at launch (Claude, Gemini), `--session-id`. The owner mints the id,
/// the tmux name and the schedule binding (`workspace::create_tab_in`); the
/// key is re-minted by every window that loads it.
fn tab_record(kind: &CreateTabKind, agent: Option<&AgentChoice>, cwd: &Path, request_hash: &str) -> TabEntry {
    let mut extra: HashMap<String, serde_json::Value> = HashMap::new();
    let (label, cmd, session_id) = match (kind, agent) {
        (CreateTabKind::Agent, Some(agent)) => {
            let uuid = crate::storage::uuid_v4();
            let args = if matches!(agent.bin, "claude" | "gemini") {
                vec!["--session-id".to_string(), uuid.clone()]
            } else {
                Vec::new()
            };
            extra.insert("autoLabel".into(), json!(agent.public.label));
            extra.insert("kind".into(), json!("agent"));
            extra.insert("args".into(), json!(args));
            extra.insert("env".into(), json!({ crate::app_env!("TAB_UID"): uuid }));
            // The window's `launchedAt`: tells this tab's own OpenCode session
            // from the folder's older ones (`ResolvedTab::since`).
            extra.insert("launchedAt".into(), json!(crate::clock::now_ms() as i64));
            (agent.public.label.clone(), agent.bin.to_string(), Some(uuid))
        }
        _ => {
            extra.insert("kind".into(), json!("shell"));
            extra.insert("args".into(), json!([]));
            extra.insert("env".into(), json!({}));
            ("Shell".to_string(), String::new(), None)
        }
    };
    extra.insert("mobileRequestHash".into(), json!(request_hash));
    TabEntry {
        key: format!("headless-{}", crate::storage::uuid_v4()),
        label,
        cmd,
        cwd: cwd.to_string_lossy().into_owned(),
        session_id,
        extra,
    }
}

/// One vendor cloud launch a built-in agent offers: the desktop's
/// `CLOUD_LAUNCHES` (`src/lib/agents/cloudSessions.ts`), twinned for a create
/// with no window and held to it by a source scan in the tests. `args` come
/// first; a launch that takes the task (`task`) gets it as the last argument.
pub(super) struct CloudLaunch {
    pub bin: &'static str,
    pub action: &'static str,
    pub args: &'static [&'static str],
    pub task: bool,
}

pub(super) const CLOUD_LAUNCHES: &[CloudLaunch] = &[
    CloudLaunch { bin: "claude", action: "new", args: &["--cloud"], task: true },
    CloudLaunch { bin: "claude", action: "open", args: &["--teleport"], task: false },
    CloudLaunch { bin: "codex", action: "open", args: &["--cloud"], task: false },
    CloudLaunch { bin: "kiro-cli", action: "new", args: &["--cloud"], task: false },
    CloudLaunch { bin: "vibe", action: "new", args: &["--remote"], task: true },
    CloudLaunch { bin: "copilot", action: "open", args: &["--connect"], task: false },
];

fn cloud_launch(bin: &str, action: &str) -> Option<&'static CloudLaunch> {
    CLOUD_LAUNCHES.iter().find(|launch| launch.bin == bin && launch.action == action)
}

/// The launch's command line. The task's text was bounded by the request's
/// shape check (`CreateTabRequest::launch_shape_ok`: plain text, no leading
/// `-` a CLI would read as a flag); a launch that takes one refuses none.
fn cloud_args(launch: &CloudLaunch, task: Option<&str>) -> Result<Vec<String>, CreateRefusal> {
    let mut args: Vec<String> = launch.args.iter().map(|arg| arg.to_string()).collect();
    if launch.task {
        let task = task.map(str::trim).filter(|task| !task.is_empty()).ok_or(CreateRefusal::Cloud("task_required"))?;
        args.push(task.to_string());
    }
    Ok(args)
}

/// A cloud tab's record, as the desktop's `buildCloudTabSpec` writes it: no
/// session id and no `TAB_UID` — the session is the vendor's, and a tab
/// without one is never resumed or relaunched into a second cloud session
/// (`workspace::is_one_shot`). The label is the window's English
/// `newTabMenu.cloudTabLabel`, as a shell's "Shell" is.
fn cloud_record(agent: &AgentChoice, args: Vec<String>, cwd: &Path, request_hash: &str) -> TabEntry {
    let extra = HashMap::from([
        ("kind".to_string(), json!("agent")),
        ("args".to_string(), json!(args)),
        ("env".to_string(), json!({})),
        ("cloud".to_string(), json!(true)),
        ("mobileRequestHash".to_string(), json!(request_hash)),
    ]);
    TabEntry {
        key: format!("headless-{}", crate::storage::uuid_v4()),
        label: format!("{} (cloud)", agent.public.label),
        cmd: agent.bin.to_string(),
        cwd: cwd.to_string_lossy().into_owned(),
        session_id: None,
        extra,
    }
}

/// The ＋ sheet's cloud rows with no window: each offered agent's cloud
/// launches, agents first, as the desktop's `launchOptions` lists them. The
/// caller offers them only for a project that is not pinned to its host.
pub fn cloud_options(agents: &[AgentChoice]) -> Vec<super::protocol::MobileCloudLaunch> {
    agents
        .iter()
        .flat_map(|agent| {
            CLOUD_LAUNCHES.iter().filter(|launch| launch.bin == agent.bin).map(|launch| super::protocol::MobileCloudLaunch {
                agent_id: agent.public.id.clone(),
                action: launch.action.to_string(),
                task: launch.task,
            })
        })
        .collect()
}

/// The size a session started with no window gets. Nobody looks at it at that
/// size, but the phone adopts the window's geometry, and at tmux's default
/// 80×24 a long footer — Claude's status line, which carries the model — was
/// cut off, so the phone showed "Agent is working…" with no model. A window
/// that attaches later resizes it to its own (`tmux_local::window_size_policy`).
const HEADLESS_COLS: u16 = 200;
const HEADLESS_ROWS: u16 = 50;

/// What a headless launch's PTY id starts with: the tab is `headless:<tmux>`,
/// the identity its MCP tokens are registered under in the Mobile host
/// (`docs/headless_mcp_plan.md`), so they can be revoked by tmux name.
pub(super) const LAUNCH_ID_PREFIX: &str = "headless:";

/// The launch of a stored tab record, for the detached spawn: what the
/// window's `TerminalView` hands `pty_spawn`, at a fixed
/// [`HEADLESS_COLS`]×[`HEADLESS_ROWS`]. `project_id` is the raw scope id (a
/// project's or a box's).
///
/// It runs where the window would run the tab, read from the project's record
/// under `state_dir` and the tab's `kind`/`location` (`discovery::launch_place`,
/// the catalog's own table): a remote project's local tab is `local_only` in
/// the mirror (an agent defaults local), while a tab that belongs on the host,
/// in a container or in a VM is `Err(NotAttachable)` — no local tmux session
/// carries it, and spawning it here would put it somewhere the window never
/// would. Every other scope is unchanged.
///
/// The record is read raw, past the load sanitizer, so its `env` goes
/// through the same filter here (`terminal_service::strip_persisted_env`):
/// no loader or control variable from a stored layout reaches the spawn.
pub(super) fn launch_options(state_dir: &Path, project_id: &str, tab: &TabEntry) -> Result<PtyOptions, NotAttachable> {
    options_for(state_dir, project_id, tab, false)
}

/// [`launch_options`] for the restart of a bound agent whose session is gone
/// (the scheduler's): the same, except that a container project's tab is
/// launched as recorded. `launch_prep` re-derives its `sandbox` flag from the
/// project record and `docker exec`s it into the project's container, which is
/// where the window runs it too, so a restart there is right; refusing it (as a
/// phone's create is refused, there being nothing to attach to) would lose a
/// scheduled prompt the base delivered. A tab on a remote host or in a VM stays
/// refused: with no window there is no pool to reach it, and the spawn failed.
pub(super) fn restart_options(state_dir: &Path, project_id: &str, tab: &TabEntry) -> Result<PtyOptions, NotAttachable> {
    options_for(state_dir, project_id, tab, true)
}

fn options_for(state_dir: &Path, project_id: &str, tab: &TabEntry, restart: bool) -> Result<PtyOptions, NotAttachable> {
    // The chat assistant's scope trusts nothing of the record but the validated
    // launch block and the chat's uid: the CLI line, its env and its folder are
    // rebuilt by `launch_prep`'s assistant gate from `PtyOptions.assistant` and
    // `TAB_UID`. This seam serves a create, a reopen, an undo-clear relaunch and
    // the scheduler's relaunch alike, so none of them can feed it `args`/`env`.
    if super::discovery::is_assistant_scope_id(project_id) {
        return Ok(assistant_launch_options(tab));
    }
    // A tab on a local runtime other than Ollama (`localRuntime`,
    // `localLaunch.runtimeId`) starts only in the window, which turns the id
    // into the runtime's address, env and config at spawn
    // (`PtyOptions::local_runtime`). Rebuilt from the record here it would run
    // its CLI with none of that — a Claude Code resumed on the cloud with the
    // home's login — so it is never started without a window: not reopened,
    // not relaunched, not offered as closed.
    if crate::services::terminal_service::record_runtime(
        tab.extra.get(crate::services::terminal_service::LOCAL_RUNTIME_KEY),
        tab.extra.get(crate::services::terminal_service::LOCAL_LAUNCH_KEY),
    ) != Ok(None)
    {
        return Err(NotAttachable);
    }
    // So is a tab on its machine's own model server (`hostModel`,
    // `local_runtime::host_spawn`): rebuilt here it would run its CLI on the
    // machine's ordinary home and login, with none of its wiring.
    if tab.extra.contains_key(crate::services::terminal_service::HOST_MODEL_KEY) {
        return Err(NotAttachable);
    }
    let mut filtered = tab.clone();
    crate::services::terminal_service::strip_persisted_env(
        &mut filtered,
        &crate::services::terminal_service::custom_agent_specs(),
    );
    let tab = &filtered;
    let strings = |key: &str| -> Vec<String> {
        tab.extra
            .get(key)
            .and_then(serde_json::Value::as_array)
            .map(|rows| rows.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default()
    };
    let env = tab
        .extra
        .get("env")
        .and_then(serde_json::Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(k, v)| v.as_str().map(|v| (k.clone(), v.to_string())))
                .collect::<HashMap<_, _>>()
        })
        .unwrap_or_default();
    let tmux = crate::services::workspace::tmux_of(tab).unwrap_or_default().to_string();
    let kind = tab.extra.get("kind").and_then(serde_json::Value::as_str);
    // A record with no kind is read as a shell, the kind that defaults remote.
    let location = tab.extra.get("location").and_then(serde_json::Value::as_str);
    let (local_only, cwd) = match super::discovery::launch_place(state_dir, project_id, kind.unwrap_or("shell"), location) {
        super::discovery::LaunchPlace::AsRecorded => (false, tab.cwd.clone()),
        super::discovery::LaunchPlace::InContainer if restart => (false, tab.cwd.clone()),
        super::discovery::LaunchPlace::InContainer => return Err(NotAttachable),
        super::discovery::LaunchPlace::LocalMirror(mirror) => (true, mirror.to_string_lossy().into_owned()),
        super::discovery::LaunchPlace::NotAttachable => return Err(NotAttachable),
    };
    Ok(PtyOptions {
        login: None,
        assistant: None,
        id: format!("{LAUNCH_ID_PREFIX}{tmux}"),
        cmd: tab.cmd.clone(),
        args: strings("args"),
        env,
        cwd,
        cols: HEADLESS_COLS,
        rows: HEADLESS_ROWS,
        local_only,
        sandbox: false,
        agent: kind == Some("agent"),
        project_id: Some(project_id.to_string()),
        schedule_target_id: tab.extra.get("scheduleTargetId").and_then(serde_json::Value::as_str).map(str::to_string),
        remote_host_id: None,
        tmux_session: Some(tmux),
        tmux_attach: None,
        // The window's own id for the tab's host-bound grant: a container
        // project's local-model tab runs on the host, in the fence (and is the
        // only agent a Local models only container project starts). Only an
        // id: the grant is the marker file `sandbox::enforce_spawn_authority`
        // looks up in the state dir, so a record cannot invent one.
        host_bound_uid: tab.extra.get("hostBoundUid").and_then(serde_json::Value::as_str).map(str::to_string),
        // A headless restore is never a gesture: it opens no runtime tunnel.
        user_started: false, host_runtime: None,
        local_model: kind == Some("local_agent"),
        local_runtime: None,
        host_session: false,
        // The ＋ menu's login-or-key pick, as the window would pass it.
        api_key: tab.extra.get(crate::services::terminal_service::API_KEY_KEY).and_then(serde_json::Value::as_bool),
        mux_wrapped: false,
        mcp_mark: None,
    })
}

/// [`launch_options`] found the tab belongs where the phone cannot attach to
/// it (`discovery::LaunchPlace::NotAttachable`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct NotAttachable;

impl std::fmt::Display for NotAttachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("not_attachable: the tab runs on a remote host, in a container or in a VM")
    }
}

/// [`launch_options`] for a chat of the assistant scope. A record without a
/// valid launch (`assistant::record_launch`: strict block, offered profile,
/// good model, matching `cmd`, uuid `sessionId`) gets `assistant: None`, which
/// the spawn gate refuses — a plain shell or agent never starts in this scope.
fn assistant_launch_options(tab: &TabEntry) -> PtyOptions {
    let launch = crate::services::assistant::record_launch(tab);
    let uid = launch.as_ref().and(tab.session_id.clone());
    let tmux = crate::services::workspace::tmux_of(tab).unwrap_or_default().to_string();
    PtyOptions {
        login: None,
        id: format!("{LAUNCH_ID_PREFIX}{tmux}"),
        // The gate rewrites these from the launch; they are only the record's
        // honest values, never `args`/`env` from the file.
        cmd: launch.as_ref().map(|l| l.cli.bin().to_string()).unwrap_or_default(),
        args: Vec::new(),
        env: uid.map(|uid| HashMap::from([(crate::app_env!("TAB_UID").to_string(), uid)])).unwrap_or_default(),
        cwd: tab.cwd.clone(),
        cols: HEADLESS_COLS,
        rows: HEADLESS_ROWS,
        local_only: false,
        sandbox: false,
        agent: true,
        project_id: Some(crate::storage::ASSISTANT_SCOPE.to_string()),
        schedule_target_id: None,
        remote_host_id: None,
        tmux_session: Some(tmux),
        tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        host_session: false,
        api_key: None,
        assistant: launch,
        mux_wrapped: false,
        mcp_mark: None,
    }
}

/// `Create` with no window (headless owner plan, H1b): what the window's
/// bridge does for a shell or a plain agent tab, done by the owner — the
/// tab is minted into the scope's session file first (so a window opening
/// meanwhile merges it in rather than overwriting it), then started
/// detached through `launch`; a launch that fails takes the record back out.
/// A project's vendor cloud session is the owner's too ([`CLOUD_LAUNCHES`]).
/// Everything else that needs the window — a sign-in, a local model, a
/// mode, an API key, the root console — is refused with
/// `desktop_unavailable`, as before this existed. Idempotent on the
/// request's key, like the desktop's create. A worktree is refused too;
/// [`create_tab_at`] takes the ones it may start in.
pub async fn create_tab(
    state_dir: &Path,
    host_key: &[u8],
    project: &ResolvedProject,
    request: &CreateTabRequest,
    agents: &[AgentChoice],
    assistant: &[super::assistant::Choice],
    launch: &HeadlessLaunch,
) -> Result<HeadlessCreated, CreateRefusal> {
    create_tab_at(state_dir, host_key, project, request, agents, assistant, &[], launch).await
}

/// Whether the owner may start `project`'s agent in one of its linked
/// worktrees with no window: a local project's only. A remote project's
/// agent runs in the mirror's root (`discovery::launch_place`), which a
/// worktree's folder would not survive, and the other kinds have none.
pub fn worktree_launches(project: &ResolvedProject) -> bool {
    project.public.kind == ScopeKind::Project
        && project.host == super::discovery::ProjectHost::Local
        && !project.pinned
        && project.has_folder()
}

/// [`create_tab`] that may also start an agent in one of `worktrees` (the
/// ＋ sheet's `launch-options` list, `git_overview::launch_worktrees`), the
/// way the window's bridge does: the folder the request's opaque id names,
/// the tab labelled "<agent> · <branch>" (the main checkout: a plain agent
/// tab). Only where [`worktree_launches`] allows it; a stale id is
/// `worktree_not_found`.
#[allow(clippy::too_many_arguments)]
pub async fn create_tab_at(
    state_dir: &Path,
    host_key: &[u8],
    project: &ResolvedProject,
    request: &CreateTabRequest,
    agents: &[AgentChoice],
    assistant: &[super::assistant::Choice],
    worktrees: &[super::git_overview::LaunchWorktree],
    launch: &HeadlessLaunch,
) -> Result<HeadlessCreated, CreateRefusal> {
    // The chat assistant (decision 12): the one scope that may start with no
    // window besides a project or box. Its tab is a chat record built by the
    // assistant service from a launch the phone named by opaque id — the
    // request's `agent_id`, `mode`, `local` and the rest are not read, and
    // `launch_shape_ok` already refused a body that carries them. A plain
    // shell or agent in the scope is refused, and so is a chat anywhere else.
    if project.public.kind == ScopeKind::Assistant || request.assistant.is_some() {
        return create_chat(state_dir, host_key, project, request, assistant, launch).await;
    }
    if request.sign_in.is_some()
        || (request.worktree.is_some() && (request.cloud.is_some() || !worktree_launches(project)))
        || request.local.is_some()
        || request.like_tab.is_some()
        || request.mode.is_some()
        || request.api_key
        || request.host.is_some()
        || project.public.kind == ScopeKind::Root
    {
        return Err(CreateRefusal::DesktopUnavailable);
    }
    // A project that lives only on its host (a remote-only one) has no mirror
    // for the owner to start a tab in, and its host tabs are the window's to
    // spawn: refused before a record is written, never a `LocalMirror` launch
    // (`discovery::launch_place` answers `NotAttachable` for all of it too).
    if project.pinned {
        return Err(CreateRefusal::NotAttachable);
    }
    // `launch_shape_ok` keeps a worktree to an agent request.
    let linked = match request.worktree.as_deref() {
        None => None,
        Some(id) => {
            let chosen = worktrees.iter().find(|wt| wt.row.id == id).ok_or(CreateRefusal::WorktreeNotFound)?;
            (!chosen.row.main).then_some(chosen)
        }
    };
    let agent = match request.kind {
        CreateTabKind::Shell => None,
        CreateTabKind::Agent => Some(
            agents
                .iter()
                .find(|choice| request.agent_id.as_deref() == Some(choice.public.id.as_str()))
                .ok_or(CreateRefusal::UnknownAgent)?,
        ),
    };
    let request_hash = key_id(host_key, "request", &[&request.idempotency_key]);
    // A box create in a member starts in that member's canonical root, as the
    // sidecar resolved it; one the scope does not hold as a place is refused,
    // never started in the box folder. (The host route has rewritten the
    // phone's opaque id to the member's project id.) A linked worktree is a
    // project's only (`worktree_launches`), so the two never meet.
    let cwd: std::path::PathBuf = match (request.place.as_deref(), linked) {
        (None, None) => project.root.clone(),
        (None, Some(wt)) => std::path::PathBuf::from(&wt.path),
        (Some(member), _) if project.public.kind == ScopeKind::Box => project
            .members
            .iter()
            .find(|entry| entry.startable && entry.raw_id == member)
            .map(|entry| entry.root.clone())
            .ok_or(CreateRefusal::PlaceNotFound)?,
        (Some(_), _) => return Err(CreateRefusal::PlaceNotFound),
    };
    let mut record = match (request.cloud.as_deref(), agent) {
        (None, _) => tab_record(&request.kind, agent, &cwd, &request_hash),
        // A cloud session clones the project's repository: a project's
        // only, as the desktop's `launchOptions` lists it.
        (Some(action), Some(agent)) if project.public.kind == ScopeKind::Project => {
            let launch = cloud_launch(agent.bin, action).ok_or(CreateRefusal::Cloud("unsupported_cloud"))?;
            cloud_record(agent, cloud_args(launch, request.task.as_deref())?, &project.root, &request_hash)
        }
        (Some(_), _) => return Err(CreateRefusal::Cloud("unsupported_cloud")),
    };
    // The window's `worktreeAgentSpec` label: the branch, else the folder.
    if let (Some(wt), Some(agent)) = (linked, agent) {
        let branch = wt.row.branch.as_deref().unwrap_or(&wt.row.label);
        record.label = format!("{} · {branch}", agent.public.label);
    }
    // A remote project's agent runs in the mirror (`project.root`), as the
    // window runs it; said on the record so a later change of the default
    // cannot move it (`discovery::tab_is_local`).
    if project.public.host == super::discovery::ProjectHost::Remote && agent.is_some() {
        record.extra.insert("location".into(), json!("local"));
    }
    let path = session_file(state_dir, &project.raw_id);
    let created = crate::services::workspace::create_tab_in(&path, &project.raw_id, record, Some(&request_hash))
        .map_err(CreateRefusal::Persist)?;
    let tmux_session = crate::services::workspace::tmux_of(&created.tab)
        .ok_or_else(|| CreateRefusal::Persist("the owner minted no tmux name".to_string()))?
        .to_string();
    if created.existed {
        return Ok(HeadlessCreated { tmux_session, existed: true });
    }
    launch_minted(state_dir, &path, &project.raw_id, &created.tab, launch).await?;
    Ok(HeadlessCreated { tmux_session, existed: false })
}

// ── The remaining tab requests (headless owner plan, H3) ────────────────────

/// The scope's owner-closed agent tabs as the catalog's `closed` rows: the
/// opaque id minted at close, the label, the agent and the close stamp. Only
/// the ones a reopen here could start: a remote-host tab the phone closed
/// stays closed for the window (`reopen_tab` refuses it), so "Recently
/// closed" offers it no more than the window's list does.
pub fn closed_tabs(state_dir: &Path, raw_id: &str) -> Vec<super::protocol::ClosedAgentTab> {
    let path = session_file(state_dir, raw_id);
    // project-tree-read: ok — the state-dir session file, keyed by scope id.
    let Ok(session) = storage::read_json::<crate::schema::session::TerminalSession>(&path) else {
        return Vec::new();
    };
    crate::services::workspace::closed_tabs(&session)
        .into_iter()
        .filter(|closed| !crate::services::workspace::is_one_shot(&closed.tab) && launch_options(state_dir, raw_id, &closed.tab).is_ok())
        .map(|closed| super::protocol::ClosedAgentTab {
            id: closed.id,
            label: closed.tab.label,
            agent: closed.tab.cmd,
            closed_at: closed.closed_at,
        })
        .collect()
}

/// The launch args that bring a resumable agent tab's conversation back — the
/// registry's `Resume` (`services::agent_registry`, the frontend's `RESUMABLE_AGENTS`).
/// Claude's `--resume <launch id>` is upgraded to the live id by `launch_prep`
/// as at every restart; Codex resolves its own from `<UPPER>_TAB_UID`; the
/// rest continue their latest.
pub(super) fn resume_args(cmd: &str, session_id: &str) -> Vec<String> {
    crate::services::agent_registry::resume_args_for_bin(cmd, session_id).unwrap_or_default()
}

/// `ReopenTab` with no window: the closed record comes back as a new tab
/// (`workspace::reopen_tab_in` — fresh id and tmux name, same session id)
/// on the resume args a restart would give it, started detached through
/// `launch`; a launch that fails takes it back out, as the create does.
/// `Ok(None)` when the scope has nothing to reopen.
pub async fn reopen_tab(
    state_dir: &Path,
    project: &ResolvedProject,
    closed_id: Option<&str>,
    launch: &HeadlessLaunch,
) -> Result<Option<HeadlessCreated>, CreateRefusal> {
    if project.public.kind == ScopeKind::Root {
        return Err(CreateRefusal::DesktopUnavailable);
    }
    let path = session_file(state_dir, &project.raw_id);
    // Where the closed record would run, asked before the record moves: a tab
    // that belongs on a host, in a container or in a VM stays closed for the
    // window to reopen, rather than being taken out for good by a failed launch.
    // project-tree-read: ok — the state-dir session file, keyed by scope id.
    if let Ok(session) = storage::read_json::<crate::schema::session::TerminalSession>(&path) {
        let closed = crate::services::workspace::closed_tabs(&session);
        let wanted = match closed_id {
            Some(id) => closed.iter().find(|c| c.id == id),
            None => closed.first(),
        };
        // A cloud or sign-in record an older build kept would start a second
        // cloud session (or sign-in): left closed, like a host tab.
        if wanted.is_some_and(|c| crate::services::workspace::is_one_shot(&c.tab) || launch_options(state_dir, &project.raw_id, &c.tab).is_err()) {
            return Err(CreateRefusal::NotAttachable);
        }
    }
    let Some(mut tab) = crate::services::workspace::reopen_tab_in(&path, &project.raw_id, closed_id).map_err(CreateRefusal::Persist)?
    else {
        return Ok(None);
    };
    if let Some(uid) = tab.session_id.as_deref().filter(|id| !id.is_empty()) {
        tab.extra.insert("args".into(), json!(resume_args(&tab.cmd, uid)));
    }
    let tmux_session = crate::services::workspace::tmux_of(&tab)
        .ok_or_else(|| CreateRefusal::Persist("the owner minted no tmux name".to_string()))?
        .to_string();
    launch_minted(state_dir, &path, &project.raw_id, &tab, launch).await?;
    Ok(Some(HeadlessCreated { tmux_session, existed: false }))
}

/// `Activate` of one chat of the assistant's scope with no window: a chat's
/// process (and tmux session) ends with its CLI, and a restored one has none
/// until asked for, so the owner starts the stored chat again, detached, from
/// the record's validated launch (`launch_options`, which `launch_prep`'s gate
/// turns into the pinned line; Claude resumes by its uid). The caller has
/// checked the chat is not running. Refused when the gate is closed, the tab
/// is not one of the scope's chats, or its record no longer validates.
pub async fn start_chat(
    state_dir: &Path,
    project: &ResolvedProject,
    tmux_session: &str,
    launch: &HeadlessLaunch,
) -> Result<(), CreateRefusal> {
    if project.public.kind != ScopeKind::Assistant {
        return Err(CreateRefusal::UnknownAgent);
    }
    if !super::discovery::assistant_open(state_dir) {
        return Err(CreateRefusal::Assistant("assistant_off"));
    }
    let path = session_file(state_dir, &project.raw_id);
    // project-tree-read: ok — the state-dir session file, keyed by scope id.
    let session: crate::schema::session::TerminalSession = storage::read_json(&path).map_err(|e| CreateRefusal::Persist(format!("read session: {e}")))?;
    let record = session
        .tab_layout
        .iter()
        .find(|tab| crate::services::workspace::tmux_of(tab) == Some(tmux_session))
        .ok_or(CreateRefusal::UnknownAgent)?;
    if crate::services::assistant::record_launch(record).is_none() {
        return Err(CreateRefusal::Assistant(crate::services::assistant::Refusal::Config.code()));
    }
    let options = launch_options(state_dir, &project.raw_id, record).map_err(|NotAttachable| CreateRefusal::NotAttachable)?;
    launch(options).await.map_err(CreateRefusal::LaunchFailed)
}

/// `Activate` with no window: the registry entry's `status` becomes
/// `active` under the file's lock (`storage::patch_json`), so the next
/// window restores the project open. Boxes and the root console have no
/// such status.
pub fn activate(state_dir: &Path, raw_id: &str) -> Result<(), String> {
    let path = state_dir.join("projects.json");
    storage::patch_json(&path, Vec::<serde_json::Value>::new(), |list| {
        let entry = list
            .iter_mut()
            .find(|row| row.get("id").and_then(serde_json::Value::as_str) == Some(raw_id))
            .ok_or_else(|| "project_not_found".to_string())?;
        if let Some(obj) = entry.as_object_mut() {
            obj.insert("status".into(), json!("active"));
        }
        Ok(())
    })
    .map(|_| ())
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

/// What a headless undo answered (`undoAgentClear`'s results).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UndoOutcome {
    Undone,
    NothingToUndo,
    /// The tab's session is not there to type into.
    TabNotReady,
}

/// `UndoClear` with no window, given the plan `agent_session::undo_clear_plan`
/// made: Claude's `/resume <id>` is typed into the running session through
/// the tmux runner (the composer reset, the paste, Enter — one submission,
/// never bracketed); a relaunch ends the session and starts the tab again
/// on its resume args, which its record now resolves to the cleared
/// conversation. Blocking on the runner; the caller runs it off-thread.
pub async fn apply_undo_plan(
    state_dir: &Path,
    project: &ResolvedProject,
    tab: &ResolvedTab,
    plan: Option<agent_session::UndoClearPlan>,
    runner: Arc<dyn super::scheduler::Runner>,
    launch: &HeadlessLaunch,
) -> Result<UndoOutcome, String> {
    let Some(plan) = plan else {
        return Ok(UndoOutcome::NothingToUndo);
    };
    let tmux = tab.tmux_name.clone();
    match plan {
        agent_session::UndoClearPlan::Type { command } => {
            let typed = tokio::task::spawn_blocking(move || {
                if runner.probe(&tmux).is_none() {
                    return Ok(false);
                }
                runner.deliver(&tmux, &[super::scheduler::Submission { text: command, bracketed: false }]).map(|()| true)
            })
            .await
            .map_err(|e| e.to_string())??;
            Ok(if typed { UndoOutcome::Undone } else { UndoOutcome::TabNotReady })
        }
        agent_session::UndoClearPlan::Relaunch => {
            let path = session_file(state_dir, &project.raw_id);
            // project-tree-read: ok — the state-dir session file, keyed by scope id.
            let session: crate::schema::session::TerminalSession =
                storage::read_json(&path).map_err(|e| format!("read session: {e}"))?;
            let Some(record) = session.tab_layout.iter().find(|t| crate::services::workspace::tmux_of(t) == Some(tab.tmux_name.as_str())).cloned()
            else {
                return Ok(UndoOutcome::TabNotReady);
            };
            let mut record = record;
            if let Some(uid) = record.session_id.as_deref().filter(|id| !id.is_empty()) {
                record.extra.insert("args".into(), json!(resume_args(&record.cmd, uid)));
            }
            // Before the old session is ended: a tab the phone may not launch
            // keeps running.
            let options = launch_options(state_dir, &project.raw_id, &record).map_err(|e| e.to_string())?;
            let ended = tokio::task::spawn_blocking(move || runner.kill(&tmux)).await.map_err(|e| e.to_string())?;
            ended?;
            launch(options).await?;
            Ok(UndoOutcome::Undone)
        }
    }
}

// ── Desktop images with no window ───────────────────────────────────────────

/// `DesktopImages` with no window: the same folders the desktop lists,
/// minus the clipboard (reading it needs a display connection the sidecar
/// has not).
pub fn desktop_images(state_dir: &Path) -> Vec<crate::services::desktop_images::DesktopImage> {
    let folders = crate::services::desktop_images::default_folders(state_dir);
    crate::services::desktop_images::list(&folders, std::time::SystemTime::now())
}

/// `AttachDesktopImage` with no window: copy the listed file into the
/// project's inbox. The `Err` is the wire code the phone maps to a
/// sentence; the clipboard's image needs the window.
pub fn attach_desktop_image(state_dir: &Path, root: &Path, image_id: &str) -> Result<super::protocol::MobileInboxAttachment, String> {
    use crate::services::desktop_images;
    if !desktop_images::valid_id(image_id) {
        return Err("image_not_found".into());
    }
    if image_id == desktop_images::CLIPBOARD_ID {
        return Err("desktop_unavailable".into());
    }
    let (name, bytes) = desktop_images::read_listed(&desktop_images::default_folders(state_dir), image_id).ok_or_else(|| "image_not_found".to_string())?;
    super::inbox::store(root, &name, &bytes)
        .map(|stored| super::protocol::MobileInboxAttachment { name: stored.name, reference: stored.reference, size: stored.size })
        .map_err(|error| error.code().to_string())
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
fn queue_prompt(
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
    let mut b = super::auth::random_bytes::<16>()?;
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

// ── Agent status with no window ─────────────────────────────────────────────

/// `AgentStatus` with no window: the state off the hooks' turn record (the
/// catalog's reading for the tab), today's tally off `usage_stats.json`
/// (the same UTC day the desktop recap calls today), and no usage panel —
/// reading one runs the agent's CLI, which needs the window's agent home.
pub fn agent_status(state_dir: &Path, project: &ResolvedProject, tab: &ResolvedTab) -> super::protocol::MobileAgentStatus {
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
    super::protocol::MobileAgentStatus {
        state,
        label: tab.public.label.clone(),
        agent: tab.public.agent_label.clone(),
        project: project.public.label.clone(),
        today: super::protocol::MobileAgentTally {
            prompts: count(&format!("agent.prompt.{}", tab.cmd)),
            worked_s: count("agent.worked_s"),
            decisions: count("agent.decision"),
            done: count("agent.done"),
        },
        usage: super::protocol::MobileAgentUsage {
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

// ── Time zone ───────────────────────────────────────────────────────────────

/// `desktopTimeZone` for a process with no `Intl`: the IANA name from `TZ`,
/// `/etc/timezone`, or the `/etc/localtime` link, else `"local"` — the
/// frontend's own fallback.
pub fn local_time_zone() -> String {
    if let Some(zone) = std::env::var("TZ").ok().and_then(|tz| zone_name(&tz)) {
        return zone;
    }
    #[cfg(unix)]
    {
        if let Some(zone) = std::fs::read_to_string("/etc/timezone").ok().and_then(|text| zone_name(text.trim())) {
            return zone;
        }
        if let Some(zone) = std::fs::read_link("/etc/localtime").ok().and_then(|target| zone_from_localtime_target(&target)) {
            return zone;
        }
    }
    "local".to_string()
}

/// An IANA `Area/City` name, or nothing: a POSIX rule string (`CET-1CEST`)
/// or a `:`-prefixed path is not one the phone can show.
fn zone_name(value: &str) -> Option<String> {
    let value = value.trim().trim_start_matches(':');
    let ok = !value.is_empty()
        && value.contains('/')
        && !value.starts_with('/')
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'_' | b'-' | b'+'));
    ok.then(|| value.to_string())
}

/// `…/zoneinfo/Europe/Berlin` → `Europe/Berlin`.
#[cfg(any(unix, test))]
fn zone_from_localtime_target(target: &Path) -> Option<String> {
    let text = target.to_string_lossy();
    let (_, zone) = text.rsplit_once("zoneinfo/")?;
    zone_name(zone)
}

#[cfg(test)]
mod tests;
