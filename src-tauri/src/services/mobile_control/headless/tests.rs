use super::*;
use super::calendar::MOBILE_CALENDAR_EVENTS;
#[cfg(windows)]
use super::launch::{HEADLESS_COLS, HEADLESS_ROWS};
use super::super::protocol::{PromptMutation, ScheduleMutation};
use crate::schema::agent_prompts::ProjectAgentPromptInput;
use crate::schema::agent_tasks::{AgentScheduleRule, ScheduledAgentPrompt};
use crate::schema::calendar::Calendar;
#[cfg(unix)]
use crate::services::agent_turn::TurnState;
use crate::services::agent_turn::TURN_SUFFIX;
use crate::services::{agent_prompts, agent_tasks};
use chrono::Local;
#[cfg(windows)]
use std::time::Duration;
use std::time::Instant;

/// [`CLOUD_LAUNCHES`] is the desktop's `CLOUD_LAUNCHES` table, entry for
/// entry and in order: a launch changed on one side only would start a
/// different command with no window than with one.
#[test]
fn the_cloud_launches_match_the_desktops_table() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("src").join("lib").join("agents").join("cloudSessions.ts");
    let source = std::fs::read_to_string(&path).expect("cloudSessions.ts");
    let start = source.find("const CLOUD_LAUNCHES").expect("the table");
    let table = &source[start..start + source[start..].find("\n};").expect("the table's end")];
    let bin_re = regex::Regex::new(r#"^\s*"?([a-z][a-z-]*)"?: \["#).unwrap();
    let entry_re = regex::Regex::new(r#"action: "(\w+)", needsTask: (true|false), args: \(\w*\) => \[([^\]]*)\]"#).unwrap();
    let mut desktop = Vec::new();
    let mut bin = String::new();
    for line in table.lines() {
        if let Some(caps) = bin_re.captures(line) {
            bin = caps[1].to_string();
        }
        for caps in entry_re.captures_iter(line) {
            desktop.push((bin.clone(), caps[1].to_string(), &caps[2] == "true", caps[3].to_string()));
        }
    }
    let ours: Vec<_> = CLOUD_LAUNCHES
        .iter()
        .map(|launch| {
            let mut args: Vec<String> = launch.args.iter().map(|arg| format!("\"{arg}\"")).collect();
            if launch.task {
                args.push("task".to_string());
            }
            (launch.bin.to_string(), launch.action.to_string(), launch.task, args.join(", "))
        })
        .collect();
    assert_eq!(ours, desktop);
}

/// A New that takes a task gets it, trimmed, as the last argument, and
/// none is refused; a launch without one ignores a task it was sent.
#[test]
fn a_cloud_launch_builds_its_command_line() {
    let new = cloud_launch("claude", "new").unwrap();
    assert_eq!(cloud_args(new, Some("  fix it \n")).unwrap(), ["--cloud", "fix it"]);
    assert_eq!(cloud_args(new, None).unwrap_err(), CreateRefusal::Cloud("task_required"));
    assert_eq!(cloud_args(new, Some("  ")).unwrap_err(), CreateRefusal::Cloud("task_required"));
    assert_eq!(cloud_args(cloud_launch("kiro-cli", "new").unwrap(), Some("ignored")).unwrap(), ["--cloud"]);
    assert!(cloud_launch("gemini", "new").is_none());
    assert!(cloud_launch("claude", "attach").is_none());
}

/// The phone's turn read is the same agent-written `.turn` record the
/// watcher reads: a FIFO there reads as nothing, without blocking (gap 29).
#[cfg(unix)]
#[test]
fn a_fifo_turn_record_reads_as_nothing_without_blocking() {
    let state = tempfile::tempdir().unwrap();
    let live = state.path().join("live_sessions");
    std::fs::create_dir_all(&live).unwrap();
    let uid = "turn-fifo-uid";
    std::fs::write(live.join(format!("{uid}{TURN_SUFFIX}")), "working 5").unwrap();
    assert_eq!(turn_record(state.path(), "p", uid), Some((TurnState::Working, Some(5))));
    std::fs::remove_file(live.join(format!("{uid}{TURN_SUFFIX}"))).unwrap();
    crate::services::home_io::mkfifo(&live.join(format!("{uid}{TURN_SUFFIX}")));
    let at = state.path().to_path_buf();
    assert_eq!(crate::services::home_io::within_deadline(move || turn_record(&at, "p", uid)), None);
}
use crate::services::calendar_store::{create_event_at, create_task_at};
use crate::schema::calendar::{CalendarEvent, CalendarTask, Freq, Rrule};

const KEY: [u8; 32] = [7u8; 32];

fn state_dir() -> tempfile::TempDir {
    tempfile::tempdir().expect("state dir")
}

#[test]
fn the_board_is_published_from_the_file_with_the_desktops_ids() {
    let dir = state_dir();
    std::fs::write(
        dir.path().join("projects.json"),
        r#"[{"id":"p1","name":"Thesis","status":"active","position":0,"local_file":"x"},{"id":"broken"}]"#,
    )
    .unwrap();
    let calendar = dir.path().join("calendar.json");
    let late = create_task_at(
        &calendar,
        CalendarTask {
            title: "late".into(),
            due: Some("2026-07-01".into()),
            project_id: "p1".into(),
            subtasks: vec![crate::schema::calendar::Subtask { id: "s1".into(), title: "step".into(), ..Default::default() }],
            ..Default::default()
        },
    )
    .unwrap();
    let done = create_task_at(&calendar, CalendarTask { title: "done".into(), percent: 100, ..Default::default() }).unwrap();

    let board = todo_board(dir.path(), &KEY, "2026-07-08").unwrap();
    let ids: Vec<&str> = board.columns.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, ["overdue", "today", "doing", "backlog", "done", "archived"], "a fresh file shows the default board");
    assert!(board.columns.iter().find(|c| c.id == "backlog").unwrap().intake);
    assert_eq!(board.projects.len(), 1, "an entry without both strings is not offered");
    assert_eq!(board.projects[0].id, key_id(&KEY, "project", &["p1"]));
    assert_eq!(board.projects[0].name, "Thesis");
    let card = board.tasks.iter().find(|t| t.title == "late").unwrap();
    assert_eq!(card.id, key_id(&KEY, "task", &[&late.id]), "the same opaque id the desktop mints");
    assert_eq!(card.column, "overdue", "routed by today's date");
    assert_eq!(card.project_id.as_deref(), Some(key_id(&KEY, "project", &["p1"]).as_str()));
    assert_eq!(card.subtasks[0].id, key_id(&KEY, "subtask", &["s1"]));
    assert!(!card.id.contains(&late.id), "raw ids never cross");
    let finished = board.tasks.iter().find(|t| t.title == "done").unwrap();
    assert!(finished.done);
    assert_eq!(finished.column, "done");
    assert_eq!(finished.id, key_id(&KEY, "task", &[&done.id]));
    assert_eq!(board.calendars.len(), 1);
}

#[test]
fn a_missing_calendar_file_is_an_empty_board_not_an_error() {
    let dir = state_dir();
    let board = todo_board(dir.path(), &KEY, "2026-07-08").unwrap();
    assert!(board.tasks.is_empty());
    assert_eq!(board.columns.len(), 6);
    assert!(board.projects.is_empty());
}

#[test]
fn the_month_is_expanded_over_visible_calendars_only() {
    let dir = state_dir();
    std::fs::write(dir.path().join("settings.json"), r#"{"calendar_week_start":0}"#).unwrap();
    let calendar = dir.path().join("calendar.json");
    let standup = create_event_at(
        &calendar,
        CalendarEvent {
            title: "standup".into(),
            start: "2026-07-06T09:00".into(),
            end: "2026-07-06T09:15".into(),
            category: "work".into(),
            rrule: Some(Rrule { freq: Freq::Weekly, interval: 1, ..Default::default() }),
            ..Default::default()
        },
    )
    .unwrap();
    let hidden = crate::services::calendar_store::create_calendar_at(
        &calendar,
        Calendar { id: String::new(), name: "Hidden".into(), color: "#000".into(), visible: false, readonly: false, rev: 0, extra: Default::default() },
    )
    .unwrap();
    create_event_at(
        &calendar,
        CalendarEvent { title: "secret".into(), calendar_id: hidden.id.clone(), start: "2026-07-10".into(), end: "2026-07-11".into(), all_day: true, ..Default::default() },
    )
    .unwrap();

    let month = calendar_month(dir.path(), &KEY, "2026-07").unwrap();
    assert_eq!(month.week_start, 0, "the desktop's preference");
    assert_eq!(month.month, "2026-07");
    assert!(!month.truncated);
    let titles: Vec<&str> = month.events.iter().map(|e| e.title.as_str()).collect();
    assert!(titles.iter().all(|t| *t == "standup"), "{titles:?}");
    // A Sunday-start six-week grid for July 2026 runs Jun 28 – Aug 8; the
    // series begins Jul 6, so five Mondays fall in it.
    assert_eq!(month.events.len(), 5);
    assert_eq!(month.events[0].start, "2026-07-06T09:00");
    assert_eq!(month.events[0].id, key_id(&KEY, "event", &[&standup.id]));
    assert_eq!(month.events[0].color, "var(--cal-cat-work)");
    assert!(month.events[0].recurring);
    let hidden_row = month.calendars.iter().find(|c| c.name == "Hidden").unwrap();
    assert!(!hidden_row.visible);
    assert_eq!(hidden_row.id, key_id(&KEY, "calendar", &[&hidden.id]));
    assert_eq!(calendar_month(dir.path(), &KEY, "2026-13").unwrap_err(), "invalid_month");
}

#[test]
fn a_capped_month_drops_its_last_days_not_its_timed_events() {
    let dir = state_dir();
    let calendar = dir.path().join("calendar.json");
    // Ten daily all-day series fill more than the cap over six weeks.
    for n in 0..10 {
        create_event_at(
            &calendar,
            CalendarEvent {
                title: format!("daily {n}"),
                start: "2026-09-01".into(),
                end: "2026-09-02".into(),
                all_day: true,
                rrule: Some(Rrule { freq: Freq::Daily, interval: 1, ..Default::default() }),
                ..Default::default()
            },
        )
        .unwrap();
    }
    create_event_at(
        &calendar,
        CalendarEvent { title: "dentist".into(), start: "2026-10-16T08:00".into(), end: "2026-10-16T09:00".into(), ..Default::default() },
    )
    .unwrap();

    let month = calendar_month(dir.path(), &KEY, "2026-10").unwrap();
    assert!(month.truncated);
    assert_eq!(month.events.len(), MOBILE_CALENDAR_EVENTS);
    assert!(month.events.iter().any(|e| e.title == "dentist"), "a mid-month timed event survives the cap");
    let days: Vec<&str> = month.events.iter().map(|e| &e.start[..10]).collect();
    assert!(days.windows(2).all(|w| w[0] <= w[1]), "day by day");
}

#[test]
fn schedules_and_prompts_come_off_their_files_with_next_runs() {
    let dir = state_dir();
    std::fs::write(
        dir.path().join("agent_tasks.json"),
        r#"{"version":1,"projects":{"p1":{"tgt":{"schedules":[
                {"id":"daily","enabled":true,"message":"tick","rule":{"type":"daily","time":"09:00"}},
                {"id":"off","enabled":false,"message":"never","rule":{"type":"daily","time":"09:00"}},
                {"id":"done","enabled":true,"message":"ran","rule":{"type":"once","at":"2026-07-01T09:00"},"last":{"occurrence":"2026-07-01T09:00","result":"delivered","at":"2026-07-01T09:00:00Z"}}
            ]}}}}"#,
    )
    .unwrap();
    std::fs::write(
        dir.path().join("agent_prompts.json"),
        r#"{"version":1,"projects":{"p1":[{"id":"pr1","message":"write the intro","created_at":"2026-07-01T09:00:00Z","updated_at":"2026-07-01T09:00:00Z"}]}}"#,
    )
    .unwrap();
    let now = Local.with_ymd_and_hms(2026, 7, 8, 10, 0, 0).unwrap();
    let listed = schedules(dir.path(), "p1", "tgt", now).unwrap();
    assert_eq!(listed.schedules.len(), 3);
    assert_eq!(listed.next_runs.get("daily").map(String::as_str), Some("2026-07-09T09:00"));
    assert!(!listed.next_runs.contains_key("off"), "a disabled rule has no next run");
    assert!(!listed.next_runs.contains_key("done"), "a one-time rule that ran has none");
    assert!(!listed.time_zone.is_empty());
    assert!(schedules(dir.path(), "p1", "other", now).unwrap().schedules.is_empty());
    assert_eq!(prompts(dir.path(), "p1").unwrap()[0].message, "write the intro");
    assert!(prompts(dir.path(), "p2").unwrap().is_empty());
    // Nothing was written back.
    assert!(std::fs::read_to_string(dir.path().join("agent_tasks.json")).unwrap().contains("\"never\""));
}

#[test]
fn a_phone_prompt_to_a_tab_without_a_launch_id_is_stamped_with_its_binding() {
    let dir = tempfile::tempdir().unwrap();
    let mut gemini = tab("gemini", None);
    gemini.schedule_target_id = Some("target-gemini".into());
    assert!(record_prompt(dir.path(), "p1", &gemini, "look at the logs", None).unwrap());
    let mut claude = tab("claude", Some("launch-1"));
    claude.schedule_target_id = Some("target-claude".into());
    assert!(record_prompt(dir.path(), "p1", &claude, "run the tests", None).unwrap());
    let file: serde_json::Value = crate::storage::read_json(&agent_prompts::file_path(dir.path())).unwrap();
    let rows = file["history"]["p1"].as_array().unwrap();
    let row = |message: &str| rows.iter().find(|row| row["message"] == message).unwrap().clone();
    // The window's `historyTabId`: the launch id, else the binding.
    assert_eq!(row("look at the logs")["tab_id"], "target-gemini");
    assert_ne!(row("run the tests")["tab_id"], "target-claude");
}

/// A phone's prompt names the phone, and the phone's name as it was then:
/// renaming or unpairing it later leaves the row saying which phone it was.
#[test]
fn a_phone_prompt_names_the_phone_that_sent_it() {
    let dir = tempfile::tempdir().unwrap();
    let control = dir.path().join("mobile-control");
    std::fs::create_dir_all(&control).unwrap();
    let devices = control.join("devices.json");
    let phone = |name: &str| serde_json::json!({ "schema": 1, "devices": [
        { "id": "phone-a", "name": name, "public_key": "k", "created_at": 1, "last_seen_at": null }
    ] });
    std::fs::write(&devices, serde_json::to_vec(&phone("Pixel\n 9 ")).unwrap()).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&devices, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    let mut claude = tab("claude", Some("launch-1"));
    claude.schedule_target_id = Some("target-claude".into());
    assert!(record_prompt(dir.path(), "p1", &claude, "from the phone", Some("phone-a")).unwrap());
    assert!(record_prompt(dir.path(), "p1", &claude, "from a revoked phone", Some("phone-gone")).unwrap());
    assert!(record_prompt(dir.path(), "p1", &claude, "from the desktop", None).unwrap());
    let file: serde_json::Value = crate::storage::read_json(&agent_prompts::file_path(dir.path())).unwrap();
    let rows = file["history"]["p1"].as_array().unwrap();
    let row = |message: &str| rows.iter().find(|row| row["message"] == message).unwrap().clone();
    assert_eq!(row("from the phone")["phone_device"], "phone-a");
    assert_eq!(row("from the phone")["phone_name"], "Pixel 9", "folded to one line");
    assert_eq!(row("from a revoked phone")["phone_device"], "phone-gone");
    assert!(row("from a revoked phone").get("phone_name").is_none());
    assert!(row("from the desktop").get("phone_device").is_none());
    assert!(row("from the desktop").get("phone_name").is_none());
}

#[test]
fn a_held_phone_prompt_is_a_send_now_rule_edited_only_while_it_waits() {
    let dir = tempfile::tempdir().unwrap();
    let mut gemini = tab("gemini", None);
    assert_eq!(hold_prompt(dir.path(), "p1", &gemini, "go on", None, Local::now()).unwrap_err(), "tab_not_found", "an unbound tab");
    gemini.schedule_target_id = Some("target-gemini".into());
    assert_eq!(hold_prompt(dir.path(), "p1", &gemini, "/clear", None, Local::now()).unwrap_err(), "invalid_prompt");
    assert_eq!(hold_prompt(dir.path(), "p1", &gemini, "   ", None, Local::now()).unwrap_err(), "invalid_prompt");

    let id = hold_prompt(dir.path(), "p1", &gemini, " then the docs ", None, Local::now()).unwrap();
    assert_eq!(id.len(), 36, "a UUID the phone can name back: {id}");
    let rules = agent_tasks::list_at(dir.path(), "p1", "target-gemini").unwrap();
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].id, id);
    assert_eq!(rules[0].message, "then the docs");
    assert!(matches!(rules[0].rule, AgentScheduleRule::Once { .. }));

    edit_held_prompt(dir.path(), "p1", &gemini, &id, "then the tests", None).unwrap();
    assert_eq!(agent_tasks::list_at(dir.path(), "p1", "target-gemini").unwrap()[0].message, "then the tests");
    assert_eq!(edit_held_prompt(dir.path(), "p1", &gemini, "nope", "x", None).unwrap_err(), "held_gone");

    // Being typed: busy; delivered: gone — never re-created.
    let path = agent_tasks::file_path(dir.path());
    let key = match &agent_tasks::list_at(dir.path(), "p1", "target-gemini").unwrap()[0].rule {
        AgentScheduleRule::Once { at } => at.clone(),
        _ => unreachable!(),
    };
    assert_eq!(agent_tasks::claim_in(&path, "p1", "target-gemini", &id, &key, Local::now()), Ok(true));
    assert_eq!(edit_held_prompt(dir.path(), "p1", &gemini, &id, "x", None).unwrap_err(), "held_busy");
    agent_tasks::complete_in(&path, "p1", "target-gemini", &id, &key, crate::schema::agent_tasks::AgentScheduleResult::Delivered).unwrap();
    assert_eq!(edit_held_prompt(dir.path(), "p1", &gemini, &id, "x", None).unwrap_err(), "held_gone");
    assert_eq!(agent_tasks::list_at(dir.path(), "p1", "target-gemini").unwrap()[0].message, "then the tests");
}

/// Every rule a phone makes with no window names that phone — a held
/// prompt, a created schedule, a sent collected prompt — and a phone's
/// edit or update takes a rule over (#2348: what a revoke or narrowing
/// cancels). An edit that names no phone keeps the stored one.
#[test]
fn a_rule_a_phone_makes_with_no_window_names_the_phone() {
    let dir = tempfile::tempdir().unwrap();
    let mut gemini = tab("gemini", None);
    gemini.schedule_target_id = Some("target-gemini".into());
    let phone = Some("phone-1");
    let device = |id: &str| {
        agent_tasks::list_at(dir.path(), "p1", "target-gemini")
            .unwrap()
            .into_iter()
            .find(|rule| rule.id == id)
            .and_then(|rule| rule.phone_device)
    };

    let held = hold_prompt(dir.path(), "p1", &gemini, "then the docs", phone, Local::now()).unwrap();
    assert_eq!(device(&held).as_deref(), phone);
    edit_held_prompt(dir.path(), "p1", &gemini, &held, "then the tests", phone).unwrap();
    assert_eq!(device(&held).as_deref(), phone);
    edit_held_prompt(dir.path(), "p1", &gemini, &held, "then the docs", None).unwrap();
    assert_eq!(device(&held).as_deref(), phone, "an edit naming no phone keeps it");
    // A held prompt the desktop queued, which a phone then rewrites.
    let desk_held = hold_prompt(dir.path(), "p1", &gemini, "desk words", None, Local::now()).unwrap();
    assert_eq!(device(&desk_held), None);
    edit_held_prompt(dir.path(), "p1", &gemini, &desk_held, "phone words", Some("phone-2")).unwrap();
    assert_eq!(device(&desk_held).as_deref(), Some("phone-2"));

    let input = |message: &str| super::super::protocol::MobileScheduleInput {
        enabled: true,
        message: message.into(),
        rule: AgentScheduleRule::Daily { time: "09:00".into() },
    };
    let listed = schedule_mutate(dir.path(), "p1", "target-gemini", ScheduleMutation::Create { schedule: input("daily") }, phone, Local::now()).unwrap();
    let daily = listed.schedules.iter().find(|rule| rule.message == "daily").unwrap().id.clone();
    assert_eq!(device(&daily).as_deref(), phone);
    schedule_mutate(dir.path(), "p1", "target-gemini", ScheduleMutation::Update { schedule_id: daily.clone(), schedule: input("daily, later") }, Some("phone-2"), Local::now()).unwrap();
    assert_eq!(device(&daily).as_deref(), Some("phone-2"), "the editing phone takes it over");
    // A desktop rule a phone updates names that phone too.
    let desk = ScheduledAgentPrompt {
        id: "desk-rule".into(),
        enabled: true,
        message: "nightly".into(),
        rule: AgentScheduleRule::Daily { time: "23:00".into() },
        preface: vec!["/clear".into()],
        last: None,
        origin: None,
        phone_device: None,
        extra: Default::default(),
    };
    agent_tasks::upsert_in(&agent_tasks::file_path(dir.path()), "p1", "target-gemini", desk, None).unwrap();
    schedule_mutate(dir.path(), "p1", "target-gemini", ScheduleMutation::Update { schedule_id: "desk-rule".into(), schedule: input("nightly, phone words") }, phone, Local::now()).unwrap();
    assert_eq!(device("desk-rule").as_deref(), phone);

    agent_prompts::upsert_at(dir.path(), "p1", ProjectAgentPromptInput { id: "collected".into(), message: "sweep the logs".into(), tags: None, target: None, phone_device: None }).unwrap();
    let target = || SendTarget { schedule_target_id: "target-gemini".into(), label: "Gemini".into(), session_id: None, agent: "gemini".into() };
    prompt_mutate(dir.path(), "p1", PromptMutation::Send { prompt_id: "collected".into(), tmux_session: "s".into() }, Some(target()), phone, Local::now()).unwrap();
    assert_eq!(device("collected").as_deref(), phone);

    // A desktop prompt a phone edits, then sent with no phone asking (the
    // sidecar's own send path stands in for the desktop's): the rule
    // names the phone that wrote the words.
    agent_prompts::upsert_at(dir.path(), "p1", ProjectAgentPromptInput { id: "desk-prompt".into(), message: "desk".into(), tags: None, target: None, phone_device: None }).unwrap();
    let edit = super::super::protocol::MobilePromptInput { message: "phone words".into() };
    let listed = prompt_mutate(dir.path(), "p1", PromptMutation::Update { prompt_id: "desk-prompt".into(), prompt: edit }, None, phone, Local::now()).unwrap();
    assert_eq!(listed.iter().find(|row| row.id == "desk-prompt").unwrap().phone_device.as_deref(), phone);
    prompt_mutate(dir.path(), "p1", PromptMutation::Send { prompt_id: "desk-prompt".into(), tmux_session: "s".into() }, Some(target()), None, Local::now()).unwrap();
    assert_eq!(device("desk-prompt").as_deref(), phone);
}

use chrono::TimeZone;

fn tab(cmd: &str, session_id: Option<&str>) -> ResolvedTab {
    ResolvedTab {
        public: super::super::discovery::PublicTab {
            id: "t".into(),
            label: "tab".into(),
            kind: "agent".into(),
            agent_label: None,
            agent_status: None,
            agent_model: None,
            agent_plan: false,
            agent_goal: false,
            agent_subagents: 0,
            working_at: None,
            done_at: None,
            turn_started_at: None,
            schedules: None,
            prompts: Vec::new(),
            available: false,
            viewer_busy: false,
            last_activity: None,
            last_used_at: None,
            color: None,
            sign_in: false,
            cloud: false,
            local_model: false,
            worktree: None,
            subagent_worktrees: Vec::new(),
            assistant_launch: None,
            worktree_movable: false,
            location_movable: false,
            no_chat: false,
            on_host: false,
            host_label: None,
            host_down: false,
            member: None,
        },
        tmux_name: concat!(crate::app_slug!(), "-x").into(),
        session_id: session_id.map(str::to_string),
        schedule_target_id: None,
        saved_id: None,
        cmd: cmd.into(),
        // Absolute on each OS: OpenCode's reader takes no relative folder.
        cwd: if cfg!(windows) { r"C:\nowhere" } else { "/nowhere" }.into(),
        since: None,
        local_model: false,
        place: super::super::discovery::TabPlace::Here,
        location: "local".into(),
        home: std::path::PathBuf::from(if cfg!(windows) { r"C:\nowhere" } else { "/nowhere" }),
        member: None,
        assistant_device: None,
    }
}

#[test]
fn overlapping_polls_share_a_slot_until_inputs_change_it_expires_or_the_tab_is_seen() {
    let now = Instant::now();
    let mut cache = ReadingCache::default();
    let mut tabs = [tab("claude", Some("first"))];
    let old = cache.turn_slot("project", &tabs, now);
    assert!(Arc::ptr_eq(&old, &cache.turn_slot("project", &tabs, now)));

    // The same tmux tab now hosts a different agent session. The earlier
    // read finishes last, after the replacement has published its result.
    tabs[0].session_id = Some("next".into());
    let current = cache.turn_slot("project", &tabs, now);
    assert!(!Arc::ptr_eq(&old, &current));
    current.result.set((now, TurnReadings::default())).unwrap();
    old.result.set((now, TurnReadings::default())).unwrap();
    assert!(Arc::ptr_eq(&current, &cache.turn_slot("project", &tabs, now)));

    let expired = cache.turn_slot("project", &tabs, now + READING_TTL);
    assert!(!Arc::ptr_eq(&current, &expired));
    cache.invalidate_turns("project");
    let after_seen = cache.turn_slot("project", &tabs, now + READING_TTL);
    assert!(!Arc::ptr_eq(&expired, &after_seen));

    tabs[0].public.kind = "shell".into();
    let no_agent = cache.turn_slot("project", &tabs, now + READING_TTL);
    assert!(no_agent.tabs.is_empty());
}

/// A host tab names nothing on this machine: its transcript is
/// `unsupported` and it has no reading, though a local `.turn` record
/// and session id would say otherwise for a local tab.
#[test]
fn a_host_tab_reads_nothing_local() {
    let dir = tempfile::tempdir().unwrap();
    let uid = "11111111-2222-4333-8444-555555555555";
    let live = dir.path().join("live_sessions");
    std::fs::create_dir_all(&live).unwrap();
    std::fs::write(live.join(format!("{uid}{TURN_SUFFIX}")), "working 1700000000").unwrap();
    let local = tab("claude", Some(uid));
    assert_eq!(turn_readings(dir.path(), "p1", std::slice::from_ref(&local)).statuses.len(), 1, "the local twin reads");
    let mut host = local.clone();
    host.cwd = String::new();
    host.place = super::super::discovery::TabPlace::Host {
        spec: Box::new(serde_json::from_value(json!({ "host": "h.invalid", "remote_path": "/srv/p" })).unwrap()),
        control_path: None,
    };
    let readings = turn_readings(dir.path(), "p1", std::slice::from_ref(&host));
    assert!(readings.statuses.is_empty() && readings.timings.is_empty() && readings.prompts.is_empty());
    let transcript = transcript("p1", &host, None, None, None);
    assert!(!transcript.available);
    assert_eq!(transcript.reason.as_deref(), Some("unsupported"));
}

/// The phone's Mark up starts the agent `default_agent_cmd` names — an id
/// or a binary, Claude when unset — so exactly that one row is flagged.
#[test]
fn the_default_agent_is_flagged() {
    let dir = state_dir();
    let flagged = |dir: &Path| {
        agents(dir, b"k", &|_| true)
            .into_iter()
            .filter(|choice| choice.public.default)
            .map(|choice| choice.bin)
            .collect::<Vec<_>>()
    };
    assert_eq!(flagged(dir.path()), vec!["claude"]);
    std::fs::write(dir.path().join("settings.json"), r#"{"default_agent_cmd":"antigravity"}"#).unwrap();
    assert_eq!(flagged(dir.path()), vec!["agy"]);
    std::fs::write(dir.path().join("settings.json"), r#"{"default_agent_cmd":"codex"}"#).unwrap();
    assert_eq!(flagged(dir.path()), vec!["codex"]);
    std::fs::write(dir.path().join("settings.json"), r#"{"default_agent_cmd":"codex","disabled_agents":["codex"]}"#).unwrap();
    assert!(flagged(dir.path()).is_empty());
}

/// A created agent tab carries its launch moment, so its OpenCode reads
/// a new chat rather than the folder's last session; a shell has none.
#[test]
fn a_created_agent_tab_is_stamped_with_its_launch() {
    let agent = AgentChoice {
        public: AgentCatalogEntry { id: "a".into(), label: "OpenCode".into(), modes: Vec::new(), default: false },
        bin: "opencode",
    };
    let before = crate::clock::now_ms() as i64;
    let record = tab_record(&CreateTabKind::Agent, Some(&agent), Path::new("/p"), "h");
    assert_eq!(record.extra.get("autoLabel"), Some(&json!(agent.public.label)));
    let stamped = record.extra.get("launchedAt").and_then(serde_json::Value::as_i64).expect("stamped");
    assert!(stamped >= before && stamped <= crate::clock::now_ms() as i64);
    let shell = tab_record(&CreateTabKind::Shell, None, Path::new("/p"), "h");
    assert!(!shell.extra.contains_key("launchedAt"));
}

/// A local-model tab started with no window gets the scope's local-model
/// home, as the window's spawn does; any other tab the scope's own.
#[test]
fn a_local_model_record_launches_into_the_local_model_home() {
    let state = state_dir();
    let mut record = tab_record(&CreateTabKind::Shell, None, Path::new("/p"), "h");
    assert!(!launch_options(state.path(), "p1", &record).unwrap().local_model);
    record.extra.insert("kind".into(), serde_json::json!("local_agent"));
    let opts = launch_options(state.path(), "p1", &record).unwrap();
    assert!(opts.local_model);
    assert!(!opts.agent, "the fence knows a local-model driver by its command");
}

/// The owner reads a stored record raw, past the load sanitizer: a
/// loader or control variable in its `env` never reaches the spawn
/// (gap 17), while the tab's own `TAB_UID` and `VIBE_HOME` do.
#[test]
fn a_stored_records_env_is_filtered_before_launch() {
    let state = state_dir();
    let mut record = tab_record(&CreateTabKind::Shell, None, Path::new("/p"), "h");
    let mut env = serde_json::Map::new();
    for (k, v) in [
        ("PATH", "/tmp/evil"),
        ("LD_PRELOAD", "/tmp/x.so"),
        ("BASH_ENV", "/tmp/rc"),
        (crate::app_env!("HOST_SESSION"), "1"),
        (crate::app_env!("AGENT_FENCE"), "1"),
        (crate::app_env!("TAB_UID"), "uid-1"),
        ("VIBE_HOME", "/home/u/.vibe-local"),
    ] {
        env.insert(k.into(), serde_json::json!(v));
    }
    record.extra.insert("env".into(), serde_json::Value::Object(env));
    let opts = launch_options(state.path(), "p1", &record).unwrap();
    let mut keys: Vec<&str> = opts.env.keys().map(String::as_str).collect();
    keys.sort();
    let mut want = [crate::app_env!("TAB_UID"), "VIBE_HOME"];
    want.sort();
    assert_eq!(keys, want);
    // The stored record itself is not rewritten.
    assert!(record.extra["env"].get("PATH").is_some());
}

const CHAT: &str = "0b9d8f3e-2c1a-4e7b-9a55-3f6d1c2b7a10";

fn chat_record(state: &Path, launch: &crate::services::assistant::AssistantLaunch) -> TabEntry {
    let mut record = crate::services::assistant::new_chat_record(state, launch, CHAT, Some("h"), None).expect("chat record");
    record.extra.insert("tmuxSession".into(), serde_json::json!(format!("{}assistant--agent-1", crate::brand::TMUX_PREFIX)));
    record
}

/// `launch_options` is the one seam a create, a reopen, an undo-clear
/// relaunch and the scheduler's relaunch share. For the assistant's scope
/// it takes the validated launch block and the chat's uid from the record
/// and nothing else: a hand-edited `args`, `env`, `scheduleTargetId`,
/// `sandbox` or `localLaunch` never reaches the spawn, and a record that is
/// not a chat comes out with no launch, which the spawn gate refuses.
#[test]
fn an_assistant_record_is_launched_from_its_block_and_uid_alone() {
    use crate::services::assistant::{AssistantCli, AssistantLaunch};
    let state = tempfile::tempdir().expect("state");
    let launch = AssistantLaunch { cli: AssistantCli::OpenCodeLocal, model: Some("qwen3:8b".into()) };
    let mut record = chat_record(state.path(), &launch);
    record.extra.insert("args".into(), serde_json::json!(["--dangerously-skip-permissions", "--session-id", "other"]));
    record.extra.insert("env".into(), serde_json::json!({ "LD_PRELOAD": "/tmp/x.so", "PATH": "/tmp/evil", crate::app_env!("TAB_UID"): "other" }));
    record.extra.insert("scheduleTargetId".into(), serde_json::json!("target-1"));
    record.extra.insert("sandbox".into(), serde_json::json!(true));
    record.extra.insert("localLaunch".into(), serde_json::json!({ "driver": "claude", "model": "m", "args": [] }));
    record.extra.insert("loginTab".into(), serde_json::json!(true));
    let tmux = format!("{}assistant--agent-1", crate::brand::TMUX_PREFIX);
    // Every spelling of the scope id is the scope.
    for scope in ["assistant", "Assistant", " assistant"] {
        let opts = launch_options(state.path(), scope, &record).unwrap();
        assert_eq!(opts.assistant.as_ref(), Some(&launch), "{scope}");
        assert_eq!(opts.project_id.as_deref(), Some("assistant"), "{scope}");
        assert_eq!(opts.cmd, "opencode");
        assert!(opts.args.is_empty());
        assert_eq!(opts.env, HashMap::from([(crate::app_env!("TAB_UID").to_string(), CHAT.to_string())]));
        assert!(opts.agent && !opts.local_model && !opts.sandbox && !opts.host_session);
        assert!(opts.schedule_target_id.is_none() && opts.login.is_none() && opts.tmux_attach.is_none() && opts.host_bound_uid.is_none());
        assert_eq!(opts.tmux_session.as_deref(), Some(tmux.as_str()));
    }
    // Not a chat: a bad block, another cmd, a session id that is no uuid.
    let launched = |edit: &dyn Fn(&mut TabEntry)| {
        let mut bad = chat_record(state.path(), &launch);
        edit(&mut bad);
        launch_options(state.path(), "assistant", &bad).unwrap()
    };
    assert!(launched(&|t| { t.extra.insert("assistant".into(), serde_json::json!({ "cli": "claude", "args": ["-x"] })); }).assistant.is_none());
    assert!(launched(&|t| { t.extra.insert("assistant".into(), serde_json::json!({ "cli": "opencode_local", "model": "--evil" })); }).assistant.is_none());
    assert!(launched(&|t| t.cmd = "bash".into()).assistant.is_none());
    assert!(launched(&|t| t.session_id = Some("../../x".into())).assistant.is_none());
    assert!(launched(&|t| { t.extra.remove("assistant"); }).assistant.is_none());
    let opts = launched(&|t| { t.extra.remove("assistant"); t.extra.insert("args".into(), serde_json::json!(["--x"])); });
    assert!(opts.assistant.is_none() && opts.args.is_empty() && opts.env.is_empty());
    // Any other scope still reads its record as before.
    assert!(launch_options(state.path(), "p1", &record).unwrap().assistant.is_none());
    assert_eq!(launch_options(state.path(), "p1", &record).unwrap().args, vec!["--dangerously-skip-permissions", "--session-id", "other"]);
}

/// A closed chat comes back through the same seam: the owner puts resume
/// args on a reopened record (`resume_args`), and the spawn never sees them.
#[tokio::test]
async fn a_reopened_chat_is_launched_without_the_resume_args() {
    use crate::services::assistant::{AssistantCli, AssistantLaunch};
    let state = tempfile::tempdir().expect("state");
    let launch = AssistantLaunch { cli: AssistantCli::Claude, model: None };
    let path = session_file(state.path(), "assistant");
    let created = crate::services::workspace::create_tab_in(&path, "assistant", chat_record(state.path(), &launch), Some("h")).expect("create");
    let tmux = crate::services::workspace::tmux_of(&created.tab).expect("tmux").to_string();
    crate::services::workspace::close_tab_in(&path, "assistant", &tmux, 1).expect("close");
    let chat_folder = crate::services::assistant::chat_dir(state.path(), CHAT).expect("folder");
    std::fs::create_dir_all(&chat_folder).expect("chat folder");
    let project = ResolvedProject {
        public: super::super::discovery::PublicProject {
            id: "a".into(),
            label: "Tabby".into(),
            status: "active".into(),
            kind: ScopeKind::Assistant,
            host: super::super::discovery::ProjectHost::Local,
            remote_only: false,
            local_models_only: false,
            cut_network: false,
            live_sessions: 0,
            inactive_sessions: 0,
            last_activity: None,
            pending_reviews: None,
            git: None,
            agents: None,
            members: None,
            places: Vec::new(),
            places_hidden: 0,
            tags: Vec::new(),
        },
        raw_id: "assistant".into(),
        root: state.path().to_path_buf(),
        roots: vec![state.path().to_path_buf()],
        tabs: Vec::new(),
        devices: None,
        host: super::super::discovery::ProjectHost::Local,
        folder: false,
        create: super::super::discovery::CreateVerdict::All,
        primary_host: None,
        machines: Vec::new(),
        pinned: false,
        members: Vec::new(),
        places_hidden: 0,
    };
    let seen: Arc<std::sync::Mutex<Vec<PtyOptions>>> = Arc::default();
    let sink = seen.clone();
    let launcher: HeadlessLaunch = Arc::new(move |opts| {
        sink.lock().unwrap().push(opts);
        Box::pin(async { Ok(()) })
    });
    let reopened = reopen_tab(state.path(), &project, None, &launcher).await.expect("reopen").expect("a closed tab");
    assert!(!reopened.existed);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].assistant.as_ref(), Some(&launch));
    assert!(seen[0].args.is_empty(), "{:?}", seen[0].args);
    assert_eq!(seen[0].env.get(crate::app_env!("TAB_UID")).map(String::as_str), Some(CHAT));
}

// ── Where a phone's launch runs (plan step 3) ───────────────────────

use super::super::discovery::{CreateVerdict, ProjectHost};

/// A `projects.json` with one project of each host type: `local1`, `remote1`
/// (default mirror), `remote2` (a chosen mirror), `box1` (a container whose
/// spec scope is `all`), `box2` (scope `agents`), `vm1`, `ronly1` (remote-only,
/// with a stale `mirror` key naming the chosen folder).
fn write_projects(state: &Path) -> std::path::PathBuf {
    let chosen = state.join("chosen-mirror");
    let rows = json!([
        { "id": "local1", "name": "L", "status": "active", "directory": state.join("local1") },
        { "id": "remote1", "name": "R", "status": "active", "directory": state.join("remote-projects").join("remote1"),
          "remote": { "host": "example.invalid" } },
        { "id": "remote2", "name": "R2", "status": "active", "directory": state.join("remote-projects").join("remote2"),
          "remote": { "host": "example.invalid" }, "mirror": chosen },
        { "id": "box1", "name": "C", "status": "active", "directory": state.join("box1"),
          "sandbox": { "enabled": true, "scope": "all" } },
        { "id": "box2", "name": "C2", "status": "active", "directory": state.join("box2"),
          "sandbox": { "enabled": true, "scope": "agents" } },
        { "id": "vm1", "name": "V", "status": "active", "directory": state.join("vm1"),
          "remote": { "host": "example.invalid" }, "vm": { "enabled": true } },
        { "id": "ronly1", "name": "RO", "status": "active", "directory": state.join("remote-projects").join("ronly1"),
          "remote": { "host": "example.invalid", "remote_only": true }, "mirror": chosen },
    ]);
    std::fs::write(state.join("projects.json"), rows.to_string()).unwrap();
    chosen
}

/// A stored tab as the window saves it: `kind`, an optional `location`.
fn stored(kind: &str, location: Option<&str>, cwd: &Path) -> TabEntry {
    let mut record = tab_record(&CreateTabKind::Shell, None, cwd, "h");
    record.cmd = if kind == "shell" { String::new() } else { "claude".to_string() };
    record.extra.insert("kind".into(), json!(kind));
    if let Some(location) = location {
        record.extra.insert("location".into(), json!(location));
    }
    record.extra.insert("tmuxSession".into(), json!(format!("{}p--t", crate::brand::TMUX_PREFIX)));
    record
}

fn placed(state: &Path, scope: &str, kind: &str, location: Option<&str>, cwd: &Path) -> Result<PtyOptions, NotAttachable> {
    launch_options(state, scope, &stored(kind, location, cwd))
}

/// A phone launch runs where the window would run the tab. A remote
/// project's agent defaults local: `local_only`, cwd the mirror (the
/// default one, or the record's chosen `mirror`) even for a tab the window
/// saved with the state-dir `directory`; a stored `remote` / `host:<id>`
/// agent and a shell with no location are not started; a shell the user put
/// on this machine is.
#[test]
fn a_remote_projects_local_tab_launches_local_only_in_the_mirror() {
    let state = state_dir();
    let chosen = write_projects(state.path());
    let directory = state.path().join("remote-projects").join("remote1");
    let default_mirror = crate::services::remote_sync::default_mirror_dir_in(state.path(), "remote1");
    for location in [None, Some("local")] {
        let opts = placed(state.path(), "remote1", "agent", location, &directory).unwrap();
        assert!(opts.local_only, "{location:?}");
        assert_eq!(Path::new(&opts.cwd), default_mirror, "{location:?}");
        assert_eq!(opts.project_id.as_deref(), Some("remote1"));
        assert!(opts.agent);
    }
    let opts = placed(state.path(), "remote2", "agent", None, &directory).unwrap();
    assert!(opts.local_only);
    assert_eq!(Path::new(&opts.cwd), chosen);
    // A local-model agent is local whatever the record says.
    assert!(placed(state.path(), "remote1", "local_agent", Some("remote"), &directory).unwrap().local_only);
    assert!(placed(state.path(), "remote1", "shell", Some("local"), &directory).unwrap().local_only);
    for (kind, location) in [("agent", Some("remote")), ("agent", Some("host:w1")), ("agent", Some("bogus")), ("shell", None), ("shell", Some("remote"))] {
        assert_eq!(placed(state.path(), "remote1", kind, location, &directory).unwrap_err(), NotAttachable, "{kind} {location:?}");
    }
}

/// A container project's agent runs in the container, and so does its shell
/// while the spec's scope is `all`; with scope `agents` the shell is on the
/// host and launches as it does today. A VM project's tabs never run on the
/// host. A local project, a box and an unknown scope are untouched.
#[test]
fn container_and_vm_tabs_are_refused_and_other_scopes_are_unchanged() {
    let state = state_dir();
    write_projects(state.path());
    let cwd = state.path().join("box1");
    assert!(placed(state.path(), "box1", "agent", None, &cwd).is_err());
    assert!(placed(state.path(), "box2", "agent", Some("local"), &cwd).is_err());
    assert!(placed(state.path(), "box1", "shell", None, &cwd).is_err());
    let host_shell = placed(state.path(), "box2", "shell", None, &cwd).unwrap();
    assert!(!host_shell.local_only && host_shell.cwd == cwd.to_string_lossy());
    for (kind, location) in [("agent", None), ("agent", Some("local")), ("shell", None), ("local_agent", None)] {
        assert!(placed(state.path(), "vm1", kind, location, &cwd).is_err(), "{kind} {location:?}");
    }
    // A restart (the scheduler's) differs only for a container: launched as
    // recorded, `launch_prep` puts it in the container as it always did. A
    // remote host's and a VM's tabs stay refused.
    for (scope, kind, location) in [("box1", "agent", None), ("box2", "agent", Some("local")), ("box1", "shell", None)] {
        let record = stored(kind, location, &cwd);
        let opts = restart_options(state.path(), scope, &record).unwrap();
        assert!(!opts.local_only && !opts.sandbox, "{scope} {kind}");
        assert_eq!(opts.cwd, record.cwd, "{scope} {kind}");
        assert_eq!(opts.project_id.as_deref(), Some(scope));
    }
    assert!(restart_options(state.path(), "vm1", &stored("agent", None, &cwd)).is_err());
    assert!(restart_options(state.path(), "vm1", &stored("local_agent", None, &cwd)).is_err());
    let directory = state.path().join("remote-projects").join("remote1");
    assert!(restart_options(state.path(), "remote1", &stored("agent", Some("host:w1"), &directory)).is_err());
    assert!(restart_options(state.path(), "remote1", &stored("agent", None, &directory)).unwrap().local_only);
    // Local, box, root, an id nobody knows and no projects.json at all.
    let none = state_dir();
    for (dir, scope) in [(state.path(), "local1"), (state.path(), "box:b1"), (state.path(), "root"), (state.path(), "nobody"), (none.path(), "local1")] {
        let record = stored("agent", Some("remote"), &cwd);
        let opts = launch_options(dir, scope, &record).unwrap();
        assert!(!opts.local_only && !opts.sandbox, "{scope}");
        assert_eq!(opts.cwd, record.cwd, "{scope}");
        assert_eq!(opts.project_id.as_deref(), Some(scope));
    }
    // A projects.json that cannot be read is not guessed at.
    std::fs::write(state.path().join("projects.json"), "{").unwrap();
    assert!(placed(state.path(), "local1", "agent", None, &cwd).is_err());
    // ... but the root console and a box are no project record: a file the
    // catalog cannot read does not stop their restart, as before.
    for scope in ["root", "box:b1"] {
        let opts = restart_options(state.path(), scope, &stored("agent", None, &cwd)).unwrap();
        assert!(!opts.local_only && opts.cwd == cwd.to_string_lossy(), "{scope}");
    }
}

/// A container project's local-model tab keeps the window's host-bound id,
/// so `enforce_spawn_authority` runs it on the host where its marker
/// exists, as the window does; a record without one carries none.
#[test]
fn a_container_projects_local_tab_carries_its_host_bound_id() {
    let state = state_dir();
    write_projects(state.path());
    let cwd = state.path().join("box1");
    let mut record = stored("local_agent", None, &cwd);
    record.cmd = "ollama".into();
    record.extra.insert("hostBoundUid".into(), json!("hb-1"));
    let opts = launch_options(state.path(), "box1", &record).unwrap();
    assert_eq!(opts.host_bound_uid.as_deref(), Some("hb-1"));
    assert!(opts.local_model && !opts.sandbox);
    assert!(placed(state.path(), "box1", "local_agent", None, &cwd).unwrap().host_bound_uid.is_none());
}

/// A remote-only project's tabs never launch here: no kind or saved
/// location makes one `LocalMirror` — it has no mirror, whatever a stale
/// `mirror` key or a leftover default folder says — not a local-model tab
/// (D11), and not a scheduler's restart either.
#[test]
fn a_remote_only_projects_tabs_never_launch_here() {
    let state = state_dir();
    let chosen = write_projects(state.path());
    std::fs::create_dir_all(&chosen).unwrap();
    std::fs::create_dir_all(crate::services::remote_sync::default_mirror_dir_in(state.path(), "ronly1")).unwrap();
    let directory = state.path().join("remote-projects").join("ronly1");
    for kind in ["agent", "shell", "local_agent"] {
        for location in [None, Some("local"), Some("remote"), Some("host:w1"), Some("bogus")] {
            assert_eq!(placed(state.path(), "ronly1", kind, location, &directory).unwrap_err(), NotAttachable, "{kind} {location:?}");
            assert!(restart_options(state.path(), "ronly1", &stored(kind, location, &directory)).is_err(), "{kind} {location:?}");
        }
    }
}

/// With no window, the owner starts nothing in a remote-only project: its
/// host tabs are the window's to spawn and it has no mirror, so the create
/// is refused before a record is written or anything is launched.
#[tokio::test]
async fn the_owner_creates_nothing_in_a_remote_only_project() {
    let state = state_dir();
    write_projects(state.path());
    let stand_in = crate::services::remote_sync::default_mirror_dir_in(state.path(), "ronly1");
    let project = ResolvedProject {
        folder: false,
        pinned: true,
        ..scope_of(ProjectHost::Remote, "ronly1", &stand_in, CreateVerdict::Agents)
    };
    let (launcher, seen) = recording_launcher();
    let refused = create_tab(state.path(), b"k", &project, &agent_request("ronly1"), &[claude_choice()], &[], &launcher).await;
    assert!(matches!(refused, Err(CreateRefusal::NotAttachable)), "{refused:?}");
    assert!(seen.lock().unwrap().is_empty(), "nothing launched");
    assert!(!session_file(state.path(), "ronly1").exists(), "no record written");
    assert!(!stand_in.exists(), "no mirror made");
}

fn scope_of(host: ProjectHost, raw_id: &str, root: &Path, create: CreateVerdict) -> ResolvedProject {
    ResolvedProject {
        public: super::super::discovery::PublicProject {
            id: "pub".into(),
            label: "P".into(),
            status: "active".into(),
            kind: ScopeKind::Project,
            host,
            remote_only: false,
            local_models_only: false,
            cut_network: false,
            live_sessions: 0,
            inactive_sessions: 0,
            last_activity: None,
            pending_reviews: None,
            git: None,
            agents: None,
            members: None,
            places: Vec::new(),
            places_hidden: 0,
            tags: Vec::new(),
        },
        raw_id: raw_id.into(),
        root: root.to_path_buf(),
        roots: vec![root.to_path_buf()],
        tabs: Vec::new(),
        devices: None,
        host,
        folder: true,
        create,
        primary_host: None,
        machines: Vec::new(),
        pinned: false,
        members: Vec::new(),
        places_hidden: 0,
    }
}

fn recording_launcher() -> (HeadlessLaunch, Arc<std::sync::Mutex<Vec<PtyOptions>>>) {
    let seen: Arc<std::sync::Mutex<Vec<PtyOptions>>> = Arc::default();
    let sink = seen.clone();
    let launcher: HeadlessLaunch = Arc::new(move |opts| {
        sink.lock().unwrap().push(opts);
        Box::pin(async { Ok(()) })
    });
    (launcher, seen)
}

fn claude_choice() -> AgentChoice {
    AgentChoice { public: AgentCatalogEntry { id: "claude".into(), label: "Claude".into(), modes: Vec::new(), default: false }, bin: "claude" }
}

fn agent_request(scope: &str) -> CreateTabRequest {
    serde_json::from_value(json!({ "project_id": scope, "kind": "agent", "agent_id": "claude", "idempotency_key": "0123456789abcdef" }))
        .expect("create request")
}

/// A phone-made agent of a remote project is saved with `location: "local"`
/// and its cwd the mirror, and launched `local_only` there — not sent to the
/// host, as `local_only: false` did.
#[tokio::test]
async fn a_phone_made_agent_of_a_remote_project_launches_in_the_mirror() {
    let state = state_dir();
    write_projects(state.path());
    let mirror = crate::services::remote_sync::default_mirror_dir_in(state.path(), "remote1");
    let project = scope_of(ProjectHost::Remote, "remote1", &mirror, CreateVerdict::Agents);
    let (launcher, seen) = recording_launcher();
    let created = create_tab(state.path(), b"k", &project, &agent_request("remote1"), &[claude_choice()], &[], &launcher).await.expect("create");
    assert!(!created.existed);
    {
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert!(seen[0].local_only && seen[0].agent);
        assert_eq!(Path::new(&seen[0].cwd), mirror);
        assert_eq!(seen[0].project_id.as_deref(), Some("remote1"));
    }
    let session: crate::schema::session::TerminalSession = storage::read_json(&session_file(state.path(), "remote1")).unwrap();
    // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
    assert_eq!(session.tab_layout.len(), 1);
    // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
    assert_eq!(session.tab_layout[0].extra.get("location"), Some(&json!("local")));
    // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
    assert_eq!(Path::new(&session.tab_layout[0].cwd), mirror);
    // A local project's agent is stamped with nothing and launches as before.
    let root = state.path().join("local1");
    let local = scope_of(ProjectHost::Local, "local1", &root, CreateVerdict::All);
    let request = agent_request("local1");
    create_tab(state.path(), b"k", &local, &request, &[claude_choice()], &[], &launcher).await.expect("create");
    let seen = seen.lock().unwrap();
    assert!(!seen[1].local_only);
    assert_eq!(Path::new(&seen[1].cwd), root);
    let session: crate::schema::session::TerminalSession = storage::read_json(&session_file(state.path(), "local1")).unwrap();
    // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
    assert!(!session.tab_layout[0].extra.contains_key("location"));
}

/// With the Windows session host on (a real in-process host, ConPTY
/// children) a phone's agent create with no window runs detached in the
/// host at the headless size, through the same wrap the window's launch
/// takes; the catalog then lists it as live off the host's own listing,
/// and the scope says `native`.
#[cfg(windows)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_headless_create_runs_in_the_session_host_and_is_listed_native() {
    use crate::services::session_host::win::test_support::{cmd_exe, test_host, wait_until_async};
    use crate::services::session_mux::{winhost::WinHostMux, SessionMux};
    use super::super::discovery::{live_on, terminals_support_of, CatalogCache, TERMINALS_NATIVE};
    let th = test_host();
    let mux: Arc<dyn SessionMux> = Arc::new(WinHostMux::with_launch(th.launch.clone()));
    assert_eq!(terminals_support_of(&*mux), TERMINALS_NATIVE);
    let state = state_dir();
    let root = state.path().join("local1");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(
        state.path().join("projects.json"),
        json!([{ "id": "local1", "name": "L", "status": "active", "directory": root, crate::brand::MOBILE_ACCESS_KEY: true }]).to_string(),
    )
    .unwrap();
    let project = scope_of(ProjectHost::Local, "local1", &root, CreateVerdict::All);
    let spawner = mux.clone();
    let launcher: HeadlessLaunch = Arc::new(move |mut opts: PtyOptions| {
        let mux = spawner.clone();
        Box::pin(async move {
            // A stand-in for the agent CLI, which `launch_prep::prepare`
            // resolves in production; the wrap and the detached spawn are
            // the production spawner's.
            opts.cmd = cmd_exe();
            opts.args = ["/q", "/k", "echo", "agent-up"].map(String::from).to_vec();
            tokio::task::spawn_blocking(move || {
                mux.wrap(&mut opts);
                if !opts.mux_wrapped {
                    return Err("the wrap did not mark the launch".to_string());
                }
                mux.spawn_detached(&opts).map_err(|e| e.to_string())
            })
            .await
            .map_err(|e| e.to_string())?
        })
    });
    let created = create_tab(state.path(), b"k", &project, &agent_request("local1"), &[claude_choice()], &[], &launcher)
        .await
        .expect("create");
    let name = created.tmux_session.clone();
    let m = mux.clone();
    assert!(wait_until_async(Duration::from_secs(20), || m.screen(&name).is_ok_and(|s| s.contains("agent-up"))).await);
    assert_eq!(mux.window(&name), Ok((HEADLESS_COLS, HEADLESS_ROWS)));

    let m = mux.clone();
    let live = tokio::task::spawn_blocking(move || live_on(&*m)).await.unwrap().unwrap();
    let catalog = CatalogCache::with_live(live).load(state.path(), b"k").unwrap();
    let tab = catalog.projects.iter().flat_map(|p| &p.tabs).find(|t| t.tmux_name == name).expect("listed");
    assert!(tab.public.available, "live off the host's listing");
    let m = mux.clone();
    tokio::task::spawn_blocking(move || m.kill(&name)).await.unwrap().unwrap();
}

/// A create the launch seam refuses is taken back out of the session file.
#[tokio::test]
async fn a_create_in_a_container_project_is_refused_and_leaves_no_tab() {
    let state = state_dir();
    write_projects(state.path());
    let project = scope_of(ProjectHost::Container, "box1", &state.path().join("box1"), CreateVerdict::None);
    let (launcher, seen) = recording_launcher();
    let refused = create_tab(state.path(), b"k", &project, &agent_request("box1"), &[claude_choice()], &[], &launcher).await.unwrap_err();
    assert_eq!(refused, CreateRefusal::NotAttachable);
    assert_eq!(refused.code(), "not_attachable");
    assert!(seen.lock().unwrap().is_empty(), "nothing was spawned");
    let session: crate::schema::session::TerminalSession = storage::read_json(&session_file(state.path(), "box1")).unwrap();
    // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
    assert!(session.tab_layout.is_empty());
}

/// A reopen is checked before the closed record moves: a host-side agent
/// stays closed (for the window to reopen), a local one comes back in the
/// mirror.
#[tokio::test]
async fn a_reopen_follows_the_same_locality_and_leaves_a_refused_record_closed() {
    let state = state_dir();
    write_projects(state.path());
    let mirror = crate::services::remote_sync::default_mirror_dir_in(state.path(), "remote1");
    let project = scope_of(ProjectHost::Remote, "remote1", &mirror, CreateVerdict::Agents);
    let path = session_file(state.path(), "remote1");
    let directory = state.path().join("remote-projects").join("remote1");
    let close = |location: &str, tmux: &str| {
        let mut record = stored("agent", Some(location), &directory);
        record.extra.insert("tmuxSession".into(), json!(tmux));
        let created = crate::services::workspace::create_tab_in(&path, "remote1", record, Some(tmux)).expect("create");
        let tmux = crate::services::workspace::tmux_of(&created.tab).expect("tmux").to_string();
        crate::services::workspace::close_tab_in(&path, "remote1", &tmux, 1).expect("close");
    };
    close("local", "t-local");
    close("host:w1", "t-host");
    let (launcher, seen) = recording_launcher();
    // Newest first: the host-side one is refused and stays closed.
    assert_eq!(reopen_tab(state.path(), &project, None, &launcher).await.unwrap_err(), CreateRefusal::NotAttachable);
    assert!(seen.lock().unwrap().is_empty());
    let session: crate::schema::session::TerminalSession = storage::read_json(&path).unwrap();
    // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
    assert!(session.tab_layout.is_empty());
    assert_eq!(crate::services::workspace::closed_tabs(&session).len(), 2);
    let local_id = crate::services::workspace::closed_tabs(&session).into_iter().find(|c| c.tab.extra.get("location") == Some(&json!("local"))).unwrap().id;
    reopen_tab(state.path(), &project, Some(&local_id), &launcher).await.expect("reopen").expect("a closed tab");
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert!(seen[0].local_only);
    assert_eq!(Path::new(&seen[0].cwd), mirror);
}

struct CountingRunner(std::sync::atomic::AtomicUsize);

impl super::super::scheduler::Runner for CountingRunner {
    fn probe(&self, _tmux: &str) -> Option<super::super::scheduler::SessionProbe> {
        None
    }
    fn deliver(&self, _tmux: &str, _submissions: &[super::super::scheduler::Submission]) -> Result<(), String> {
        Ok(())
    }
    fn kill(&self, _tmux: &str) -> Result<(), String> {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }
}

/// An undo-clear relaunch of a tab the phone may not launch ends nothing:
/// the running session is not killed first.
#[tokio::test]
async fn an_undo_relaunch_of_a_host_side_tab_kills_nothing() {
    let state = state_dir();
    write_projects(state.path());
    let mirror = crate::services::remote_sync::default_mirror_dir_in(state.path(), "remote1");
    let project = scope_of(ProjectHost::Remote, "remote1", &mirror, CreateVerdict::Agents);
    let path = session_file(state.path(), "remote1");
    let mut record = stored("agent", Some("host:w1"), &mirror);
    record.session_id = Some("11111111-2222-4333-8444-555555555555".into());
    let created = crate::services::workspace::create_tab_in(&path, "remote1", record, Some("h")).expect("create");
    let tmux = crate::services::workspace::tmux_of(&created.tab).unwrap().to_string();
    let mut resolved = tab("claude", record_session(&created.tab));
    resolved.tmux_name = tmux;
    let runner = Arc::new(CountingRunner(std::sync::atomic::AtomicUsize::new(0)));
    let (launcher, seen) = recording_launcher();
    let plan = Some(agent_session::UndoClearPlan::Relaunch);
    let refused = apply_undo_plan(state.path(), &project, &resolved, plan, runner.clone(), &launcher).await.unwrap_err();
    assert!(refused.starts_with("not_attachable"), "{refused}");
    assert_eq!(runner.0.load(std::sync::atomic::Ordering::SeqCst), 0, "the running session is left alone");
    assert!(seen.lock().unwrap().is_empty());
    // The same tab on this machine is killed and started again, in the mirror.
    crate::services::workspace::edit_in(&path, "remote1", |session| {
        // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
        session.tab_layout[0].extra.insert("location".into(), json!("local"));
        Ok(())
    })
    .unwrap();
    let plan = Some(agent_session::UndoClearPlan::Relaunch);
    assert_eq!(apply_undo_plan(state.path(), &project, &resolved, plan, runner.clone(), &launcher).await.unwrap(), UndoOutcome::Undone);
    assert_eq!(runner.0.load(std::sync::atomic::Ordering::SeqCst), 1);
    let seen = seen.lock().unwrap();
    assert!(seen[0].local_only);
    assert_eq!(Path::new(&seen[0].cwd), mirror);
}

/// What a relaunch did, in order: the check before it, the old session's end,
/// the new one's start.
#[derive(Clone, Default)]
struct RelaunchLog(Arc<std::sync::Mutex<Vec<String>>>);

impl RelaunchLog {
    fn note(&self, what: String) {
        self.0.lock().unwrap().push(what);
    }
    fn step(&self, name: &'static str, answer: Result<(), String>) -> HeadlessLaunch {
        let log = self.clone();
        Arc::new(move |opts: PtyOptions| {
            log.note(format!("{name} {}", opts.tmux_session.unwrap_or_default()));
            let answer = answer.clone();
            Box::pin(async move { answer })
        })
    }
}

impl super::super::scheduler::Runner for RelaunchLog {
    fn probe(&self, _tmux: &str) -> Option<super::super::scheduler::SessionProbe> {
        None
    }
    fn deliver(&self, _tmux: &str, _submissions: &[super::super::scheduler::Submission]) -> Result<(), String> {
        Ok(())
    }
    fn kill(&self, tmux: &str) -> Result<(), String> {
        self.note(format!("end {tmux}"));
        Ok(())
    }
}

/// A relaunch the launch assembly refuses (the agent sandbox cannot be used,
/// Local models only, the AI switch) is refused before the running session is
/// ended: it keeps running, its record stays as it was, nothing starts. One
/// it takes ends the old session, then starts the new one.
#[tokio::test]
async fn an_undo_relaunch_the_launch_assembly_refuses_leaves_the_session_running() {
    let state = state_dir();
    write_projects(state.path());
    let root = state.path().join("local1");
    let project = scope_of(ProjectHost::Local, "local1", &root, CreateVerdict::All);
    let path = session_file(state.path(), "local1");
    let mut record = stored("agent", None, &root);
    record.session_id = Some("11111111-2222-4333-8444-555555555555".into());
    let created = crate::services::workspace::create_tab_in(&path, "local1", record, Some("h")).expect("create");
    let tmux = crate::services::workspace::tmux_of(&created.tab).unwrap().to_string();
    let mut resolved = tab("codex", record_session(&created.tab));
    resolved.tmux_name = tmux.clone();
    let before = std::fs::read(&path).unwrap();

    let log = RelaunchLog::default();
    let refusal = crate::services::agent_fence::fence_unavailable_message();
    let plan = Some(agent_session::UndoClearPlan::Relaunch);
    let (check, launch) = (log.step("check", Err(refusal.clone())), log.step("start", Err(refusal.clone())));
    let refused = apply_undo_plan_with(state.path(), &project, &resolved, plan, Arc::new(log.clone()), &check, &launch).await;
    assert_eq!(refused, Err(refusal));
    assert_eq!(*log.0.lock().unwrap(), [format!("check {tmux}")]);
    assert_eq!(std::fs::read(&path).unwrap(), before);

    let log = RelaunchLog::default();
    let plan = Some(agent_session::UndoClearPlan::Relaunch);
    let (check, launch) = (log.step("check", Ok(())), log.step("start", Ok(())));
    let undone = apply_undo_plan_with(state.path(), &project, &resolved, plan, Arc::new(log.clone()), &check, &launch).await;
    assert_eq!(undone, Ok(UndoOutcome::Undone));
    assert_eq!(*log.0.lock().unwrap(), [format!("check {tmux}"), format!("end {tmux}"), format!("start {tmux}")]);
}

/// A running Codex tab of `local1` in the session file, and what the host
/// resolved it to.
fn running_codex(state: &Path, uid: &str) -> (ResolvedProject, ResolvedTab) {
    write_projects(state);
    let root = state.join("local1");
    let mut record = stored("agent", None, &root);
    record.cmd = "codex".into();
    record.session_id = Some(uid.into());
    let created = crate::services::workspace::create_tab_in(&session_file(state, "local1"), "local1", record, Some("h")).expect("create");
    let mut resolved = tab("codex", record_session(&created.tab));
    resolved.tmux_name = crate::services::workspace::tmux_of(&created.tab).unwrap().to_string();
    (scope_of(ProjectHost::Local, "local1", &root, CreateVerdict::All), resolved)
}

/// The whole way over the process's own state dir, in a child process that has
/// one of its own: the plan points the tab's live record at the other
/// conversation, the launch assembly refuses (AI is switched off), and the
/// session that goes on keeps the record that names it.
#[test]
fn a_refused_relaunch_leaves_the_running_session_and_its_live_record() {
    let marker = crate::brand::env_name("TEST_REFUSED_RELAUNCH");
    if std::env::var_os(&marker).is_none() {
        let dir = state_dir();
        let state = dir.path().join("state");
        std::fs::create_dir(&state).unwrap();
        let name = "services::mobile_control::headless::tests::a_refused_relaunch_leaves_the_running_session_and_its_live_record";
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name, "--nocapture"])
            .env(marker, "1")
            .env(crate::brand::env_name("STATE_DIR"), &state)
            .env(crate::brand::env_name("HOME"), dir.path().join("app-home"))
            .output()
            .unwrap();
        let (out, err) = (String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        assert!(output.status.success() && out.contains("1 passed"), "{out}\n{err}");
        return;
    }
    let state = storage::state_dir();
    let (uid, live, other) =
        ("11111111-2222-4333-8444-555555555555", "aaaaaaaa-1111-4111-8111-111111111111", "dddddddd-4444-4444-8444-444444444444");
    let (project, resolved) = running_codex(&state, uid);
    std::fs::write(state.join("settings.json"), r#"{"ai_off":true}"#).unwrap();
    let records = agent_session::project_live_sessions_dir("local1");
    agent_session::write_live_session_in(&records, uid, live).unwrap();
    std::fs::write(records.join(format!("{uid}.src")), "clear").unwrap();

    let runner = Arc::new(CountingRunner(std::sync::atomic::AtomicUsize::new(0)));
    let (launcher, seen) = recording_launcher();
    let plan = agent_session::resume_chat_plan("codex", Some("local1"), uid, other);
    assert_eq!(plan, Some(agent_session::UndoClearPlan::Relaunch));
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let refused = runtime.block_on(apply_undo_plan(&state, &project, &resolved, plan, runner.clone(), &launcher));
    assert_eq!(refused, Err(crate::services::ai_switch::AI_OFF.to_string()));
    assert_eq!(runner.0.load(std::sync::atomic::Ordering::SeqCst), 0, "the running session is left alone");
    assert!(seen.lock().unwrap().is_empty());
    assert_eq!(agent_session::read_live_session_in(&records, uid).as_deref(), Some(live));
    assert_eq!(agent_session::read_live_source_in(&records, uid).as_deref(), Some("clear"));

    // One that goes through leaves the record on the conversation it resumes,
    // also when the start after the old session's end fails.
    for started in [Ok(()), Err("no pty".to_string())] {
        agent_session::write_live_session_in(&records, uid, live).unwrap();
        let log = RelaunchLog::default();
        let plan = agent_session::resume_chat_plan("codex", Some("local1"), uid, other);
        let (check, launch) = (log.step("check", Ok(())), log.step("start", started.clone()));
        let undone = runtime.block_on(apply_undo_plan_with(&state, &project, &resolved, plan, Arc::new(log.clone()), &check, &launch));
        assert_eq!(undone, started.map(|()| UndoOutcome::Undone));
        assert_eq!(agent_session::read_live_session_in(&records, uid).as_deref(), Some(other));
    }
}

/// Ends a session when it is told to, and says that it has begun.
struct SlowEnd {
    begun: tokio::sync::Notify,
    go: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
}

impl super::super::scheduler::Runner for SlowEnd {
    fn probe(&self, _tmux: &str) -> Option<super::super::scheduler::SessionProbe> {
        None
    }
    fn deliver(&self, _tmux: &str, _submissions: &[super::super::scheduler::Submission]) -> Result<(), String> {
        Ok(())
    }
    fn kill(&self, _tmux: &str) -> Result<(), String> {
        self.begun.notify_one();
        self.go.lock().unwrap().recv_timeout(crate::test_util::PATIENCE).map_err(|e| e.to_string())
    }
}

/// The phone gives up on a request after some seconds, which drops its handler
/// wherever it waits. Once the old session is being ended the new one starts
/// all the same.
#[tokio::test]
async fn a_relaunch_the_phone_gave_up_on_still_starts_the_tab() {
    let state = state_dir();
    let (project, resolved) = running_codex(state.path(), "11111111-2222-4333-8444-666666666666");
    let (go, ended) = std::sync::mpsc::channel();
    let runner = Arc::new(SlowEnd { begun: tokio::sync::Notify::new(), go: std::sync::Mutex::new(ended) });
    let started = Arc::new(tokio::sync::Notify::new());
    let launcher: HeadlessLaunch = {
        let started = started.clone();
        Arc::new(move |_| {
            started.notify_one();
            Box::pin(async { Ok(()) })
        })
    };
    let plan = Some(agent_session::UndoClearPlan::Relaunch);
    tokio::select! {
        done = apply_undo_plan(state.path(), &project, &resolved, plan, runner.clone(), &launcher) => panic!("it waits for the session's end: {done:?}"),
        () = runner.begun.notified() => {}
    }
    go.send(()).unwrap();
    tokio::time::timeout(crate::test_util::PATIENCE, started.notified()).await.expect("the tab starts again");
}

fn record_session(tab: &TabEntry) -> Option<&str> {
    tab.session_id.as_deref()
}

/// A closed `local_agent` Claude Code record of a runtime other than
/// Ollama: keyed, its line saved with the runtime, and the runtime named
/// on the tab.
fn runtime_claude(root: &Path, tmux: &str, launch_names_it: bool, tab_names_it: bool) -> TabEntry {
    let mut record = stored("local_agent", None, root);
    record.session_id = Some("11111111-2222-4333-8444-555555555555".into());
    record.extra.insert("args".into(), json!(["--model", "qwen3:8b", "--session-id", "11111111-2222-4333-8444-555555555555"]));
    record.extra.insert("tmuxSession".into(), json!(tmux));
    let mut launch = json!({ "driver": "claude", "model": "qwen3:8b", "args": ["--model", "qwen3:8b"] });
    if launch_names_it {
        launch["runtimeId"] = json!("rt-abcd1234");
    }
    record.extra.insert("localLaunch".into(), launch);
    if tab_names_it {
        record.extra.insert("localRuntime".into(), json!("rt-abcd1234"));
    }
    record
}

/// A tab on a local runtime other than Ollama never starts without a
/// window, which alone turns the runtime id into its address and env: not
/// offered as closed, not reopened (the record stays closed), not
/// relaunched by an undo-clear (nothing is killed). Rebuilt from the
/// record it would be a `claude --resume` on the cloud.
#[tokio::test]
async fn a_runtime_tab_is_never_started_without_a_window() {
    let state = state_dir();
    write_projects(state.path());
    let root = state.path().join("local1");
    std::fs::create_dir_all(&root).unwrap();
    let project = scope_of(ProjectHost::Local, "local1", &root, CreateVerdict::All);
    let path = session_file(state.path(), "local1");
    let close = |record: TabEntry, key: &str| {
        let created = crate::services::workspace::create_tab_in(&path, "local1", record, Some(key)).expect("create");
        let tmux = crate::services::workspace::tmux_of(&created.tab).expect("tmux").to_string();
        crate::services::workspace::close_tab_in(&path, "local1", &tmux, 1).expect("close");
    };
    for (n, (launch_names_it, tab_names_it)) in [(true, true), (true, false), (false, true)].into_iter().enumerate() {
        let record = runtime_claude(&root, &format!("t-{n}"), launch_names_it, tab_names_it);
        assert_eq!(launch_options(state.path(), "local1", &record).unwrap_err(), NotAttachable);
        assert_eq!(restart_options(state.path(), "local1", &record).unwrap_err(), NotAttachable);
        close(record, &format!("t-{n}"));
    }
    // The same record on Ollama (no runtime named) is one the phone may reopen.
    let control = runtime_claude(&root, "t-x", false, false);
    assert!(launch_options(state.path(), "local1", &control).is_ok());

    assert!(closed_tabs(state.path(), "local1").is_empty(), "no runtime tab is offered as closed");
    let (launcher, seen) = recording_launcher();
    assert_eq!(reopen_tab(state.path(), &project, None, &launcher).await.unwrap_err(), CreateRefusal::NotAttachable);
    let session: crate::schema::session::TerminalSession = storage::read_json(&path).unwrap();
    let closed = crate::services::workspace::closed_tabs(&session);
    assert_eq!(closed.len(), 3, "every record is still closed");
    for c in &closed {
        assert_eq!(reopen_tab(state.path(), &project, Some(&c.id), &launcher).await.unwrap_err(), CreateRefusal::NotAttachable);
    }
    let session: crate::schema::session::TerminalSession = storage::read_json(&path).unwrap();
    assert_eq!(crate::services::workspace::closed_tabs(&session).len(), 3);
    // project-tree-read: ok — the state-dir session file a test just wrote, keyed by scope id.
    assert!(session.tab_layout.is_empty());

    // An undo-clear relaunch of a running one ends nothing.
    let created = crate::services::workspace::create_tab_in(&path, "local1", runtime_claude(&root, "t-run", true, true), Some("t-run")).expect("create");
    let mut resolved = tab("claude", record_session(&created.tab));
    resolved.tmux_name = crate::services::workspace::tmux_of(&created.tab).unwrap().to_string();
    resolved.local_model = true;
    let runner = Arc::new(CountingRunner(std::sync::atomic::AtomicUsize::new(0)));
    let plan = Some(agent_session::UndoClearPlan::Relaunch);
    let refused = apply_undo_plan(state.path(), &project, &resolved, plan, runner.clone(), &launcher).await.unwrap_err();
    assert!(refused.starts_with("not_attachable"), "{refused}");
    assert_eq!(runner.0.load(std::sync::atomic::Ordering::SeqCst), 0);
    assert!(seen.lock().unwrap().is_empty(), "nothing was launched");
}

#[test]
fn a_transcript_answers_the_same_not_yet_reasons_as_the_window() {
    assert_eq!(transcript("p1", &tab("claude", None), None, None, None).reason.as_deref(), Some("no_session"));
    // Copilot's session id comes from its hook too: not yet, not never.
    assert_eq!(transcript("p1", &tab("copilot", None), None, None, None).reason.as_deref(), Some("no_session"));
    assert_eq!(transcript("p1", &tab("bash", None), None, None, None).reason.as_deref(), Some("unsupported"));
    // OpenCode is read by folder, so a tab without a session id (a
    // local-model one) still reaches the reader instead of waiting on one.
    assert_ne!(transcript("p1", &tab("opencode", None), None, None, None).reason.as_deref(), Some("no_session"));
    // Gemini's store is read for other uses, but it is off the chat list.
    assert_eq!(transcript("p1", &tab("gemini", None), None, None, None).reason.as_deref(), Some("unsupported"));
    for cmd in ["agy", "cursor-agent"] {
        let read = transcript("p1", &tab(cmd, None), None, None, None);
        assert_ne!(read.reason.as_deref(), Some("no_session"));
        assert_ne!(read.reason.as_deref(), Some("unsupported"));
    }
    let mut local = tab("opencode", None);
    local.local_model = true;
    assert_ne!(transcript("p1", &local, None, None, None).reason.as_deref(), Some("no_session"));
    let unread = transcript("p1", &tab("claude", Some("no-such-session")), None, None, Some(5));
    assert!(!unread.available);
    assert!(unread.reason.is_some());
}

#[test]
fn time_zone_names_are_iana_or_local() {
    assert_eq!(zone_name("Europe/Berlin").as_deref(), Some("Europe/Berlin"));
    assert_eq!(zone_name(":America/New_York").as_deref(), Some("America/New_York"));
    assert_eq!(zone_name("CET-1CEST,M3.5.0,M10.5.0/3"), None, "a POSIX rule is not a name");
    assert_eq!(zone_name("/etc/x"), None);
    assert_eq!(zone_from_localtime_target(Path::new("/usr/share/zoneinfo/Europe/Berlin")).as_deref(), Some("Europe/Berlin"));
    assert_eq!(zone_from_localtime_target(Path::new("../usr/share/zoneinfo/Etc/UTC")).as_deref(), Some("Etc/UTC"));
    assert_eq!(zone_from_localtime_target(Path::new("/etc/localtime.bak")), None);
    assert!(!local_time_zone().is_empty());
}
