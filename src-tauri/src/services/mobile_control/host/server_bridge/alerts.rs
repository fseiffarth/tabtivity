//! The phone's Alerts on a server: the desktop strip's feed (`lib/alerts`,
//! `useAlertsFeed`) off the calendar file and the mail store, and its ✓
//! (`lib/alertDone`).

use std::collections::HashSet;

use serde_json::Value;

use super::*;
use crate::schema::calendar::{CalendarData, CalendarTask};
use crate::schema::mail::{MailHeader, MailPriority, MailPrioritySource};
use crate::services::calendar_recurrence::{add_days, expand_events};
use crate::services::server::{feature_on, Feature};

const ALERT_LIMIT: usize = 12;
const TASK_LOOKAHEAD_DAYS: i64 = 7;
const MAX_MUTED: usize = 200;

/// One row with the ids behind it, which never leave this module.
pub(super) struct Row {
    /// `"{kind}:{source id}"`, the desktop's `AlertItem.id`.
    pub(super) id: String,
    pub(super) source: String,
    pub(super) item: MobileAlertItem,
}

pub(super) struct Wanted {
    mail: bool,
    events: bool,
    tasks: bool,
    lookahead: i64,
    muted: HashSet<String>,
}

fn wanted(state: &HostState) -> Wanted {
    let settings = settings(state);
    let flag = |value: Option<&Value>| value.and_then(Value::as_bool).unwrap_or(true);
    let on = flag(settings.get("files_alerts"));
    let source = |key: &str| on && flag(settings.get("files_alerts_sources").and_then(|s| s.get(key)));
    let mail_read = settings.get(crate::brand::MOBILE_HOST_KEY).and_then(|h| h.get("mail_read")).and_then(Value::as_bool);
    Wanted {
        mail: source("mail") && mail_read != Some(false) && feature_on(Feature::Mail),
        events: source("events") && feature_on(Feature::Calendar),
        tasks: source("tasks") && feature_on(Feature::Todo),
        lookahead: settings.get("files_alerts_days").and_then(Value::as_i64).filter(|d| *d != 0).unwrap_or(7).clamp(1, 60),
        muted: settings
            .get("files_alerts_muted")
            .and_then(Value::as_array)
            .map(|ids| ids.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
    }
}

fn parse(stamp: &str) -> Option<(chrono::NaiveDateTime, bool)> {
    let date = chrono::NaiveDate::parse_from_str(stamp.get(..10)?, "%Y-%m-%d").ok()?;
    let time = stamp.get(10..16).and_then(|t| chrono::NaiveTime::parse_from_str(t, "T%H:%M").ok());
    Some((date.and_time(time.unwrap_or_default()), time.is_none()))
}

fn severity(minutes: i64, all_day: bool) -> &'static str {
    match (all_day, minutes) {
        (_, m) if m < 0 => "overdue",
        (true, m) if m <= 1440 => "now",
        (true, m) if m <= 2880 => "soon",
        (false, m) if m <= 60 => "now",
        (false, m) if m <= 1440 => "soon",
        _ => "upcoming",
    }
}

fn text(value: &str) -> String {
    let clean: String = value.chars().filter(|c| !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}')).collect();
    mail::bounded(clean.trim(), 400)
}

fn titled(value: &str) -> String {
    let title = text(value);
    if title.is_empty() { "—".to_string() } else { title }
}

/// The feed: the desktop's `selectAlerts` over urgent mail, events and cards.
pub(super) fn build(
    wanted: &Wanted,
    now: chrono::NaiveDateTime,
    data: &CalendarData,
    urgent: &[MailHeader],
    project_name: impl Fn(&str) -> Option<String>,
) -> Vec<Row> {
    let alerting: HashSet<String> = data
        .calendars
        .iter()
        .filter(|c| c.visible && c.extra.get("alerts_off").and_then(Value::as_bool) != Some(true))
        .map(|c| c.id.clone())
        .collect();
    let mut rows: Vec<Row> = Vec::new();
    // `(at, all_day)` → the row's time columns, or nothing outside the window.
    let timing = |at: &str| -> Option<(i64, i64, bool)> {
        let (when, all_day) = parse(at)?;
        let days = (when.date() - now.date()).num_days();
        let end = if all_day { (when.date() + chrono::Duration::days(1)).and_time(Default::default()) } else { when };
        (days <= wanted.lookahead).then(|| ((end - now).num_minutes(), days, all_day))
    };
    let mut push = |kind: &str, source: &str, severity: &str, title: String, detail: String, at: Option<String>, all_day: bool, minutes: Option<i64>, days: Option<i64>| {
        rows.push(Row {
            id: format!("{kind}:{source}"),
            source: source.to_string(),
            item: MobileAlertItem {
                kind: kind.to_string(),
                severity: severity.to_string(),
                title,
                detail,
                at,
                all_day,
                minutes_away: minutes,
                days_away: days,
                task_id: None,
                alert_id: None,
            },
        });
    };
    if wanted.mail {
        let converted: HashSet<&str> = data
            .tasks
            .iter()
            .filter(|t| t.percent < 100)
            .filter_map(|t| t.extra.get("mail").and_then(|m| m.get("message_id")).and_then(Value::as_str))
            .collect();
        for header in urgent.iter().filter(|h| h.priority_source == Some(MailPrioritySource::User) && !converted.contains(h.id.as_str())) {
            let at = chrono::DateTime::parse_from_rfc3339(&header.date)
                .ok()
                .map(|d| d.with_timezone(&chrono::Local).naive_local());
            let minutes = at.map(|at| (at - now).num_minutes());
            let level = match minutes {
                Some(m) if m < 0 => "overdue",
                _ => "now",
            };
            let from = header.from.name.clone().filter(|n| !n.is_empty()).map_or_else(
                || header.from.address.clone(),
                |name| format!("{name} <{}>", header.from.address),
            );
            push("mail", &header.id, level, titled(&header.subject), text(&from),
                at.map(|d| d.format("%Y-%m-%dT%H:%M").to_string()), false, minutes, at.map(|d| (d.date() - now.date()).num_days()));
        }
    }
    if wanted.events {
        let today = now.format("%Y-%m-%d").to_string();
        let until = add_days(&today, wanted.lookahead + 1);
        let stamp = now.format("%Y-%m-%dT%H:%M").to_string();
        let mut seen = HashSet::new();
        for occurrence in expand_events(&data.events, &today, &until, Some(&alerting)) {
            if seen.contains(&occurrence.event_id) || occurrence.status == "cancelled" {
                continue;
            }
            // An appointment already over is not an alert.
            let ended = match parse(&occurrence.end) {
                Some((_, true)) => occurrence.end.get(..10).is_some_and(|end| end < today.as_str()),
                _ => occurrence.end.as_str() <= stamp.as_str(),
            };
            if ended {
                continue;
            }
            let at = if occurrence.all_day { occurrence.start.get(..10).unwrap_or_default() } else { &occurrence.start };
            let Some((minutes, days, all_day)) = timing(at) else { continue };
            seen.insert(occurrence.event_id.clone());
            let detail = if occurrence.location.is_empty() { &occurrence.category } else { &occurrence.location };
            push("event", &occurrence.event_id, severity(minutes, all_day), titled(&occurrence.title), text(detail),
                Some(at.to_string()), all_day, Some(minutes), Some(days));
        }
    }
    if wanted.tasks {
        for task in data.tasks.iter().filter(|t| t.percent < 100 && t.completed.is_none() && alerting.contains(&t.calendar_id)) {
            let Some(stamp) = task.due.as_deref().filter(|s| !s.is_empty()).or(task.start.as_deref()) else { continue };
            let Some((_, date_only)) = parse(stamp) else { continue };
            let at = if date_only { stamp.get(..10).unwrap_or_default() } else { stamp };
            let Some((minutes, days, all_day)) = timing(at) else { continue };
            if days >= TASK_LOOKAHEAD_DAYS {
                continue;
            }
            push("task", &task.id, severity(minutes, all_day), titled(&task.title), task_detail(task, &project_name),
                Some(at.to_string()), all_day, Some(minutes), Some(days));
        }
    }
    let moment = |row: &Row| -> String {
        match &row.item.at {
            Some(at) if row.item.kind == "task" && row.item.all_day => format!("{}T00:00", add_days(at, 1)),
            Some(at) => at.clone(),
            None => "~".to_string(),
        }
    };
    rows.sort_by(|a, b| moment(a).cmp(&moment(b)).then_with(|| a.id.cmp(&b.id)));
    rows.retain(|row| !wanted.muted.contains(&row.id));
    rows.truncate(ALERT_LIMIT);
    rows
}

/// The card's project by name (never its id), else its category or tags.
fn task_detail(task: &CalendarTask, project_name: &impl Fn(&str) -> Option<String>) -> String {
    if let Some(name) = task.extra.get("project_id").and_then(Value::as_str).filter(|id| !id.is_empty()).and_then(|id| project_name(id)) {
        return text(&name);
    }
    if !task.project_id.is_empty() {
        return project_name(&task.project_id).map(|name| text(&name)).unwrap_or_default();
    }
    if !task.category.is_empty() {
        return text(&task.category);
    }
    text(&task.tags.join(" · "))
}

async fn feed(state: &HostState) -> (Wanted, Vec<Row>) {
    let wanted = wanted(state);
    let urgent = if wanted.mail {
        // A locked or absent mail store leaves the other rows.
        crate::commands::mail::mail_priority_page(ctx(state), MailPriority::Urgent, 0, 50, None, None, None, None)
            .await
            .map(|page| page.items)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let data = crate::services::calendar_store::read_data(&state.config.state_dir.join("calendar.json")).unwrap_or_default();
    let projects = headless::project_names(&state.config.state_dir);
    let rows = build(&wanted, chrono::Local::now().naive_local(), &data, &urgent, |id| {
        projects.iter().find(|(raw, _)| raw == id).map(|(_, name)| name.clone())
    });
    (wanted, rows)
}

fn published(state: &HostState, wanted: &Wanted, rows: Vec<Row>) -> MobileAlertsSnapshot {
    MobileAlertsSnapshot {
        enabled: wanted.mail || wanted.events || wanted.tasks,
        items: rows
            .into_iter()
            .map(|row| {
                let mut item = row.item;
                if item.kind == "task" {
                    item.task_id = opaque(state, "task", &row.source);
                }
                item.alert_id = opaque(state, "alert", &row.id);
                item
            })
            .collect(),
    }
}

pub(super) async fn snapshot(state: &HostState) -> DesktopResponse {
    let (wanted, rows) = feed(state).await;
    DesktopResponse::Alerts { alerts: published(state, &wanted, rows) }
}

pub(super) async fn resolve(state: &HostState, alert_id: &str) -> DesktopResponse {
    let (wanted, mut rows) = feed(state).await;
    let Some(at) = rows.iter().position(|row| opaque(state, "alert", &row.id).as_deref() == Some(alert_id)) else {
        return refused("alert_gone");
    };
    let row = rows.remove(at);
    let done = match row.item.kind.as_str() {
        "mail" => crate::commands::mail::mail_priority_set(ctx(state), row.source.clone(), None).await.map(|_| ()),
        // An appointment is not completed: the strip's mute.
        "event" => mute(state, &row.id),
        _ => complete_task(state, &row.source),
    };
    if let Err(error) = done {
        eprintln!("mobile: an alert's ✓ failed: {error}");
        return refused("alert_resolve_failed");
    }
    poke_window(state, None, &["calendar"]);
    DesktopResponse::Alerts { alerts: published(state, &wanted, rows) }
}

fn mute(state: &HostState, id: &str) -> Result<(), String> {
    let path = state.config.state_dir.join("settings.json");
    crate::storage::patch_json(&path, serde_json::Map::new(), |settings| {
        let mut muted: Vec<Value> = settings.get("files_alerts_muted").and_then(Value::as_array).cloned().unwrap_or_default();
        muted.retain(|have| have.as_str() != Some(id));
        muted.push(Value::String(id.to_string()));
        let extra = muted.len().saturating_sub(MAX_MUTED);
        muted.drain(..extra);
        settings.insert("files_alerts_muted".into(), Value::Array(muted));
        Ok(())
    })
}

fn complete_task(state: &HostState, task_id: &str) -> Result<(), String> {
    let key = host_key(state);
    let opaque_task = crate::services::mobile_control::discovery::key_id(&key, "task", &[task_id]);
    let projects = headless::project_names(&state.config.state_dir);
    crate::services::mobile_control::headless_board::todo_mutate(
        &state.config.state_dir,
        &key,
        &projects,
        TodoAction::Toggle { task_id: opaque_task },
    )
    .map_err(|refused| refused.0.to_string())
}
