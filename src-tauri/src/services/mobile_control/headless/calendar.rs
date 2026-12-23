//! The to-do board and one calendar month with no window, read off
//! `calendar.json` and shaped as `MobileBridgeHost` publishes them. The writes
//! are `headless_board.rs`.

use std::collections::HashSet;
use std::path::Path;

use super::super::discovery::key_id;
use super::super::protocol::{
    MobileCalendarEvent, MobileCalendarInfo, MobileCalendarSnapshot, TodoBoardSnapshot, TodoCalendar,
    TodoCard, TodoColumn, TodoProject, TodoSubtask,
};
use crate::schema::calendar::{Calendar, CalendarData};
use crate::services::calendar_recurrence::{expand_events, month_window};
use crate::services::todo_board::{board_columns, column_of, fallback_column_id};
use crate::storage;

/// The desktop's cap on one month answer (`MOBILE_CALENDAR_EVENTS`).
pub(super) const MOBILE_CALENDAR_EVENTS: usize = 400;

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
pub(in super::super) fn project_names(state_dir: &Path) -> Vec<(String, String)> {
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
