use super::*;

#[test]
fn add_days_rolls_month_and_year() {
    assert_eq!(add_days("2026-07-08", 1), "2026-07-09");
    assert_eq!(add_days("2026-07-31", 1), "2026-08-01");
    assert_eq!(add_days("2026-12-31", 1), "2027-01-01");
    assert_eq!(add_days("2026-01-01", -1), "2025-12-31");
    assert_eq!(add_days("2026-03-01", -1), "2026-02-28");
}

#[test]
fn add_days_handles_leap_february() {
    assert_eq!(add_days("2024-02-28", 1), "2024-02-29");
    assert_eq!(add_days("2024-03-01", -1), "2024-02-29");
    assert_eq!(add_days("2026-02-28", 1), "2026-03-01");
}

#[test]
fn add_days_leaves_garbage_alone() {
    assert_eq!(add_days("not-a-date", 1), "not-a-date");
}

#[test]
fn days_from_civil_counts_from_the_epoch() {
    assert_eq!(days_from_civil(1970, 1, 1), 0);
    assert_eq!(days_from_civil(2021, 1, 1), 18_628);
    assert_eq!(days_from_civil(2022, 1, 1), 18_993);
    assert_eq!(days_from_civil(1969, 12, 31), -1);
    assert_eq!(days_from_civil(2000, 2, 29), 11_016);
    // A day past the month's end rolls over, as the closed form always did.
    assert_eq!(days_from_civil(2026, 2, 31), days_from_civil(2026, 3, 3));
}

#[test]
fn days_between_spans_months_years_and_leap_days() {
    assert_eq!(days_between("2026-09-17", "2026-09-17"), Some(0));
    assert_eq!(days_between("2026-09-17", "2026-09-20"), Some(3));
    assert_eq!(days_between("2026-09-20", "2026-09-17"), Some(-3));
    assert_eq!(days_between("2024-02-28", "2024-03-01"), Some(2));
    assert_eq!(days_between("2026-02-28", "2026-03-01"), Some(1));
    assert_eq!(days_between("2025-12-31", "2026-01-01"), Some(1));
    // The `T…` suffix of a timed stamp is ignored, as `parse_date` does.
    assert_eq!(days_between("2026-09-17T23:00", "2026-09-18T01:00"), Some(1));
    assert_eq!(days_between("nonsense", "2026-09-17"), None);
}

#[test]
fn minutes_between_measures_a_span_across_midnight() {
    assert_eq!(minutes_between("2026-09-17T09:00", "2026-09-17T10:30"), Some(90));
    assert_eq!(minutes_between("2026-09-17T23:30", "2026-09-18T00:30"), Some(60));
    assert_eq!(minutes_between("2026-09-18T00:30", "2026-09-17T23:30"), Some(-60));
    // Its inverse: adding the span back lands on the far end.
    let (start, end) = ("2026-09-17T14:15", "2026-09-19T08:45");
    assert_eq!(add_minutes(start, minutes_between(start, end).unwrap()), end);
    assert_eq!(minutes_between("2026-09-17", "2026-09-18T09:00"), None);
}

#[test]
fn add_minutes_rolls_across_midnight() {
    assert_eq!(add_minutes("2026-07-08T09:00", 60), "2026-07-08T10:00");
    assert_eq!(add_minutes("2026-07-08T23:30", 60), "2026-07-09T00:30");
    assert_eq!(add_minutes("2026-07-08T00:15", -30), "2026-07-07T23:45");
    assert_eq!(add_minutes("2026-12-31T23:00", 120), "2027-01-01T01:00");
}

#[test]
fn migrate_timed_legacy_event() {
    let data = migrate_legacy(vec![LegacyEvent {
        id: "a".into(),
        date: "2026-07-08".into(),
        time: "09:00".into(),
        title: "standup".into(),
        notes: "daily".into(),
        extra: HashMap::new(),
    }]);
    assert_eq!(data.version, CALENDAR_VERSION);
    assert_eq!(data.calendars.len(), 1);
    let ev = &data.events[0];
    assert_eq!(ev.start, "2026-07-08T09:00");
    assert_eq!(ev.end, "2026-07-08T10:00");
    assert!(!ev.all_day);
    assert_eq!(ev.title, "standup");
    assert_eq!(ev.notes, "daily");
    assert_eq!(ev.calendar_id, DEFAULT_CALENDAR_ID);
}

#[test]
fn migrate_all_day_legacy_event() {
    let data = migrate_legacy(vec![LegacyEvent {
        id: "a".into(),
        date: "2026-07-08".into(),
        time: String::new(),
        title: "holiday".into(),
        ..Default::default()
    }]);
    let ev = &data.events[0];
    assert!(ev.all_day);
    assert_eq!(ev.start, "2026-07-08");
    // Exclusive end: a one-day all-day event ends on the NEXT day.
    assert_eq!(ev.end, "2026-07-09");
}

#[test]
fn legacy_array_deserializes_through_untagged() {
    let raw = r#"[{"id":"a","date":"2026-07-08","time":"09:00","title":"standup"}]"#;
    let file: CalendarFile = serde_json::from_str(raw).unwrap();
    let data = file.into_data();
    assert_eq!(data.events.len(), 1);
    assert_eq!(data.events[0].start, "2026-07-08T09:00");
}

#[test]
fn current_object_deserializes_through_untagged() {
    let raw = r#"{"version":2,"calendars":[],"events":[],"tasks":[]}"#;
    let file: CalendarFile = serde_json::from_str(raw).unwrap();
    let data = file.into_data();
    // normalize() backfills the default calendar.
    assert_eq!(data.calendars.len(), 1);
    assert_eq!(data.calendars[0].id, DEFAULT_CALENDAR_ID);
}

#[test]
fn normalize_refiles_orphaned_events() {
    let mut data = CalendarData {
        rev: 0,
        version: CALENDAR_VERSION,
        calendars: vec![Calendar::default_calendar()],
        events: vec![CalendarEvent {
            id: "a".into(),
            calendar_id: "deleted-cal".into(),
            ..Default::default()
        }],
        tasks: vec![CalendarTask {
            id: "t".into(),
            calendar_id: "deleted-cal".into(),
            ..Default::default()
        }],
        task_columns: Vec::new(),
        board_upgrades: Vec::new(),
        extra: HashMap::new(),
    };
    data.normalize();
    assert_eq!(data.events[0].calendar_id, DEFAULT_CALENDAR_ID);
    assert_eq!(data.tasks[0].calendar_id, DEFAULT_CALENDAR_ID);
}

#[test]
fn unknown_keys_round_trip() {
    let raw = r#"{"version":2,"calendars":[],"events":[
            {"id":"a","calendar_id":"default","start":"2026-07-08T09:00",
             "end":"2026-07-08T10:00","title":"x","future_field":"keep me"}
        ],"tasks":[],"top_level_future":"also keep"}"#;
    let data: CalendarFile = serde_json::from_str(raw).unwrap();
    let data = data.into_data();
    let out = serde_json::to_string(&data).unwrap();
    assert!(out.contains("keep me"), "event extra must survive: {out}");
    assert!(out.contains("also keep"), "file extra must survive: {out}");
}

// ── Board: columns, placement, ranks ────────────────────────────────────

/// A store whose board already exists — the shape every board test starts
/// from, since the columns are seeded by the first board *write* rather than
/// by `normalize` (see `no_board_means_normalize_leaves_tasks_alone`).
fn board(tasks: Vec<CalendarTask>) -> CalendarData {
    CalendarData {
        rev: 0,
        version: CALENDAR_VERSION,
        calendars: vec![Calendar::default_calendar()],
        events: Vec::new(),
        tasks,
        task_columns: TaskColumn::default_set(),
        board_upgrades: Vec::new(),
        extra: HashMap::new(),
    }
}

fn task(id: &str) -> CalendarTask {
    CalendarTask {
        id: id.into(),
        calendar_id: DEFAULT_CALENDAR_ID.into(),
        title: id.into(),
        ..Default::default()
    }
}

fn done_column_id(data: &CalendarData) -> String {
    data.task_columns
        .iter()
        .find(|c| c.done)
        .map(|c| c.id.clone())
        .expect("seeded board has a done column")
}

#[test]
fn ensure_board_seeds_the_default_columns() {
    let mut data = CalendarData::default();
    data.ensure_board();
    assert_eq!(data.task_columns.len(), 6);
    assert_eq!(data.task_columns.iter().filter(|c| c.done).count(), 1);
    assert_eq!(data.task_columns.iter().filter(|c| c.archived).count(), 1);
    assert_eq!(data.task_columns.iter().filter(|c| c.overdue).count(), 1);
    assert_eq!(data.task_columns.iter().filter(|c| c.due_today).count(), 1);
    assert_eq!(data.task_columns.iter().filter(|c| c.intake).count(), 1);
    assert_eq!(done_column_id(&data), "done");
    // Deadline first, then intent — and the intake column is *not* the
    // leftmost open one any more, which is why it is flagged.
    assert_eq!(
        data.task_columns.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
        ["overdue", "today", "doing", "backlog", "done", "archived"],
    );
    assert_eq!(
        data.task_columns.iter().find(|c| c.intake).map(|c| c.id.as_str()),
        Some("backlog"),
    );

    // Idempotent: a second call must not duplicate or re-seed.
    let once = data.clone();
    data.ensure_board();
    assert_eq!(data, once);
}

/// The board that existed before the date columns did.
fn legacy_board() -> Vec<TaskColumn> {
    [
        ("backlog", false, false),
        ("today", false, false),
        ("doing", false, false),
        ("done", true, false),
        ("archived", false, true),
    ]
    .iter()
    .enumerate()
    .map(|(i, (id, done, archived))| TaskColumn {
        id: (*id).to_string(),
        name: (*id).to_string(),
        position: i as i64,
        done: *done,
        archived: *archived,
        ..Default::default()
    })
    .collect()
}

#[test]
fn an_old_board_gains_the_date_columns_once() {
    let mut data = board(vec![task("t")]);
    data.task_columns = legacy_board();
    data.normalize();

    assert_eq!(
        data.task_columns
            .iter()
            .map(|c| (c.id.as_str(), c.position))
            .collect::<Vec<_>>(),
        [
            ("backlog", 3),
            ("today", 1),
            ("doing", 2),
            ("done", 4),
            ("archived", 5),
            ("overdue", 0),
        ],
        "a stock board gets the stock order, wherever the new column was pushed"
    );
    assert!(data.task_columns.iter().find(|c| c.id == "today").unwrap().due_today);
    assert!(data.task_columns.iter().find(|c| c.id == "backlog").unwrap().intake);
    // The card's home must not have moved from under it.
    assert_eq!(data.tasks[0].column, "backlog");

    // Idempotent, and — the point of the marker — a column deleted *after*
    // the upgrade stays deleted.
    let once = data.clone();
    data.normalize();
    assert_eq!(data, once);
    data.task_columns.retain(|c| c.id != "overdue");
    data.normalize();
    assert!(
        !data.task_columns.iter().any(|c| c.overdue),
        "an upgrade must not resurrect a column the user removed"
    );
}

/// A board someone arranged themselves is not rearranged: it gains Overdue at
/// its left edge and keeps everything else exactly where it was — including
/// which column unplaced cards land in.
#[test]
fn upgrading_a_custom_board_only_adds_the_new_column() {
    let mut data = board(vec![task("t")]);
    data.task_columns = vec![
        TaskColumn {
            id: "inbox".into(),
            name: "Inbox".into(),
            position: 0,
            ..Default::default()
        },
        TaskColumn {
            id: "doing".into(),
            name: "Doing".into(),
            position: 1,
            ..Default::default()
        },
    ];
    data.normalize();

    assert_eq!(data.task_columns.len(), 3);
    let added = data.task_columns.iter().find(|c| c.overdue).unwrap();
    assert_eq!(added.id, "overdue");
    assert!(added.position < 0, "the new column sits at the left edge");
    assert!(
        !data.task_columns.iter().any(|c| c.due_today),
        "a Today column is flagged, never invented"
    );
    assert_eq!(
        data.task_columns.iter().find(|c| c.intake).map(|c| c.id.as_str()),
        Some("inbox"),
        "the board's existing fallback keeps taking unplaced cards"
    );
    assert_eq!(data.tasks[0].column, "inbox");
}

/// An unplaced card is filed into the intake column, never into a date one:
/// `normalize` has no clock, and "due today" is not a thing it can know.
#[test]
fn an_unplaced_card_is_never_filed_into_a_date_column() {
    let mut data = board(vec![CalendarTask {
        due: Some("2026-01-01".into()),
        ..task("t")
    }]);
    data.task_columns = TaskColumn::default_set();
    data.normalize();
    assert_eq!(data.tasks[0].column, "backlog");
}

/// The rule that keeps a calendar-only user's file clean: reading (which is
/// what `normalize` runs on) must never create a board, or every plain read
/// would silently rewrite the store with board state its owner never asked
/// for.
#[test]
fn no_board_means_normalize_leaves_tasks_unplaced() {
    let mut data = CalendarData {
        rev: 0,
        version: CALENDAR_VERSION,
        calendars: vec![Calendar::default_calendar()],
        events: Vec::new(),
        tasks: vec![task("t")],
        task_columns: Vec::new(),
        board_upgrades: Vec::new(),
        extra: HashMap::new(),
    };
    data.normalize();
    assert!(
        data.task_columns.is_empty(),
        "a read must not create a board"
    );
    assert!(data.tasks[0].column.is_empty());
    assert_eq!(data.tasks[0].rank, None);
}

/// …but the task-level tidying is not board state, so it still runs.
#[test]
fn tags_and_subtask_ids_normalize_without_a_board() {
    let mut data = CalendarData {
        rev: 0,
        version: CALENDAR_VERSION,
        calendars: vec![Calendar::default_calendar()],
        events: Vec::new(),
        tasks: vec![CalendarTask {
            tags: vec![" Work ".into(), "work".into()],
            subtasks: vec![Subtask {
                title: "s".into(),
                ..Default::default()
            }],
            ..task("t")
        }],
        task_columns: Vec::new(),
        board_upgrades: Vec::new(),
        extra: HashMap::new(),
    };
    data.normalize();
    assert_eq!(data.tasks[0].tags, vec!["Work"]);
    assert_eq!(data.tasks[0].subtasks[0].id, "t-0");
}

#[test]
fn normalize_is_idempotent() {
    let mut data = board(vec![
        task("open"),
        CalendarTask {
            percent: 100,
            ..task("finished")
        },
        CalendarTask {
            column: "gone".into(),
            ..task("orphan")
        },
        CalendarTask {
            tags: vec![" Work ".into(), "work".into(), String::new()],
            subtasks: vec![Subtask {
                title: "step".into(),
                ..Default::default()
            }],
            ..task("messy")
        },
    ]);
    data.normalize();
    let once = data.clone();
    data.normalize();
    assert_eq!(data, once, "normalize must be a no-op the second time");
}

#[test]
fn unplaced_tasks_are_filed_by_percent_not_by_due() {
    let mut data = board(vec![
        CalendarTask {
            due: Some("1999-01-01".into()),
            ..task("long-overdue")
        },
        CalendarTask {
            percent: 100,
            ..task("finished")
        },
    ]);
    data.normalize();
    // The overdue one lands in the leftmost open column — NOT in "today",
    // which is what a due-date-derived rule would have done.
    assert_eq!(data.tasks[0].column, "backlog");
    assert_eq!(data.tasks[1].column, done_column_id(&data));
}

#[test]
fn backfill_does_not_depend_on_the_clock() {
    // The same task, once with a due date far in the past and once far in the
    // future, must be filed identically — the property that lets normalize
    // run on every read.
    let mut past = board(vec![CalendarTask {
        due: Some("1999-01-01".into()),
        ..task("t")
    }]);
    let mut future = board(vec![CalendarTask {
        due: Some("2999-01-01".into()),
        ..task("t")
    }]);
    past.normalize();
    future.normalize();
    assert_eq!(past.tasks[0].column, future.tasks[0].column);
}

#[test]
fn normalize_refiles_orphan_columns() {
    let mut data = board(vec![CalendarTask {
        column: "deleted-col".into(),
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].column, "backlog");
}

#[test]
fn completing_a_task_moves_it_to_the_done_column() {
    let mut data = board(vec![CalendarTask {
        column: "doing".into(),
        rank: Some(RANK_GAP),
        percent: 100,
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].column, done_column_id(&data));
}

#[test]
fn uncompleting_a_task_moves_it_out_of_done() {
    let mut data = board(vec![CalendarTask {
        column: "done".into(),
        rank: Some(RANK_GAP),
        percent: 0,
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].column, "backlog");
}

#[test]
fn an_archived_card_stays_put_when_complete() {
    // The whole point of the archive: a finished card filed there is NOT
    // pulled back into Done by the completion coupling.
    let mut data = board(vec![CalendarTask {
        column: "archived".into(),
        rank: Some(RANK_GAP),
        percent: 100,
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].column, "archived");
}

#[test]
fn an_incomplete_card_may_rest_in_the_archive() {
    // And an abandoned (not-done) card may sit there too — the archive has
    // no completion coupling in either direction.
    let mut data = board(vec![CalendarTask {
        column: "archived".into(),
        rank: Some(RANK_GAP),
        percent: 0,
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].column, "archived");
}

#[test]
fn an_unplaced_card_is_never_filed_into_the_archive() {
    // The fallback for a homeless card is the leftmost *open* column, never
    // the archive — archiving is a deliberate move, not a resting default.
    let mut data = board(vec![task("t")]);
    data.normalize();
    assert_eq!(data.tasks[0].column, "backlog");
}

#[test]
fn normalize_never_writes_percent_or_completed() {
    // A card sitting in Done with percent 0 gets *moved*; its completion
    // fields are left exactly as they were, because normalize has no clock
    // and percent/completed are the authoritative half.
    let mut data = board(vec![CalendarTask {
        column: "done".into(),
        percent: 0,
        completed: None,
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].percent, 0);
    assert_eq!(data.tasks[0].completed, None);
}

#[test]
fn no_done_column_disables_the_coupling() {
    let mut data = board(vec![CalendarTask {
        column: "doing".into(),
        percent: 100,
        ..task("t")
    }]);
    data.task_columns = TaskColumn::default_set()
        .into_iter()
        .filter(|c| !c.done)
        .collect();
    data.normalize();
    assert_eq!(data.tasks[0].column, "doing", "no Done column, no move");
}

#[test]
fn at_most_one_done_column_survives() {
    let mut data = board(Vec::new());
    data.task_columns = vec![
        TaskColumn {
            id: "a".into(),
            name: "A".into(),
            done: true,
            ..Default::default()
        },
        TaskColumn {
            id: "b".into(),
            name: "B".into(),
            position: 1,
            done: true,
            ..Default::default()
        },
    ];
    data.normalize();
    assert_eq!(data.task_columns.iter().filter(|c| c.done).count(), 1);
    assert_eq!(done_column_id(&data), "a", "the first one wins");
}

#[test]
fn ranks_backfill_in_a_deterministic_order() {
    // Due date first (undated last), then priority, then file order.
    let mut data = board(vec![
        task("undated"),
        CalendarTask {
            due: Some("2026-08-01".into()),
            ..task("later")
        },
        CalendarTask {
            due: Some("2026-07-01".into()),
            ..task("sooner")
        },
    ]);
    data.normalize();
    let mut ordered: Vec<&CalendarTask> = data.tasks.iter().collect();
    ordered.sort_by(|a, b| a.rank.unwrap().total_cmp(&b.rank.unwrap()));
    let ids: Vec<&str> = ordered.iter().map(|t| t.id.as_str()).collect();
    assert_eq!(ids, vec!["sooner", "later", "undated"]);
}

#[test]
fn non_finite_ranks_are_dropped() {
    let mut data = board(vec![CalendarTask {
        column: "backlog".into(),
        rank: Some(f64::NAN),
        ..task("t")
    }]);
    data.normalize();
    assert!(data.tasks[0].rank.is_some_and(|r| r.is_finite()));
    // The reflexivity trap: a NaN anywhere makes `PartialEq` non-reflexive,
    // which would silently break every round-trip assertion in this suite.
    assert_eq!(data, data.clone());
}

#[test]
fn tags_are_trimmed_deduped_and_capped() {
    let mut data = board(vec![CalendarTask {
        tags: vec![" Work ".into(), "work".into(), String::new(), "home".into()],
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].tags, vec!["Work", "home"]);

    let mut many = board(vec![CalendarTask {
        tags: (0..40).map(|i| format!("tag{i}")).collect(),
        ..task("t")
    }]);
    many.normalize();
    assert_eq!(many.tasks[0].tags.len(), MAX_TAGS);
}

#[test]
fn empty_subtask_ids_are_backfilled() {
    let mut data = board(vec![CalendarTask {
        subtasks: vec![
            Subtask {
                title: "one".into(),
                ..Default::default()
            },
            Subtask {
                id: "kept".into(),
                title: "two".into(),
                ..Default::default()
            },
        ],
        ..task("t")
    }]);
    data.normalize();
    assert_eq!(data.tasks[0].subtasks[0].id, "t-0");
    assert_eq!(data.tasks[0].subtasks[1].id, "kept");
}

#[test]
fn a_file_written_without_board_fields_still_loads() {
    let raw = r#"{"version":2,"calendars":[],"events":[],"tasks":[
            {"id":"t","calendar_id":"default","title":"old"}
        ]}"#;
    let data: CalendarFile = serde_json::from_str(raw).unwrap();
    let mut data = data.into_data();
    // Loading alone leaves it unplaced — reading creates no board.
    assert!(data.tasks[0].column.is_empty());
    // Once a board exists, the pre-existing task is filed and ranked without
    // anyone having had to migrate it.
    data.ensure_board();
    data.normalize();
    assert_eq!(data.tasks[0].column, "backlog");
    assert!(data.tasks[0].rank.is_some());
}

#[test]
fn board_fields_are_omitted_when_empty() {
    // A calendar that never opened the board must not grow board keys.
    let out = serde_json::to_string(&CalendarData::default()).unwrap();
    for key in ["task_columns", "column", "rank", "tags", "subtasks", "mail"] {
        assert!(!out.contains(key), "{key} must not be written: {out}");
    }
}

/// The "an older Tabtivity does not lose data" claim, mechanically: a build that
/// has never heard of the board fields keeps them in its `extra` flatten and
/// writes them back out.
#[test]
fn an_older_build_round_trips_the_board_fields() {
    #[derive(Serialize, Deserialize)]
    struct OldTask {
        id: String,
        #[serde(default)]
        calendar_id: String,
        title: String,
        #[serde(default)]
        percent: u8,
        #[serde(flatten)]
        extra: HashMap<String, Value>,
    }

    let mine = CalendarTask {
        column: "doing".into(),
        rank: Some(2048.0),
        tags: vec!["v2".into()],
        mail: Some(TaskMailLink {
            message_id: "inbox-42".into(),
            subject: "hi".into(),
            ..Default::default()
        }),
        event: Some(TaskEventLink {
            event_id: "ev-7".into(),
            occurrence_start: "2026-07-30T09:00".into(),
            ..Default::default()
        }),
        file: Some(TaskFileLink {
            project_id: "proj".into(),
            path: "src/lib.rs".into(),
            line: Some(9),
            text: "snapshot".into(),
        }),
        project_id: "proj".into(),
        ..task("t")
    };
    let json = serde_json::to_string(&mine).unwrap();

    // Old build reads it, then writes it back untouched.
    let old: OldTask = serde_json::from_str(&json).unwrap();
    let rewritten = serde_json::to_string(&old).unwrap();

    // New build reads what the old build wrote.
    let back: CalendarTask = serde_json::from_str(&rewritten).unwrap();
    assert_eq!(back.column, "doing");
    assert_eq!(back.rank, Some(2048.0));
    assert_eq!(back.tags, vec!["v2"]);
    assert_eq!(back.project_id, "proj");
    assert_eq!(back.file.as_ref().map(|f| f.path.as_str()), Some("src/lib.rs"));
    assert_eq!(back.mail.unwrap().message_id, "inbox-42");
    let event = back.event.unwrap();
    assert_eq!(event.event_id, "ev-7");
    assert_eq!(event.occurrence_start, "2026-07-30T09:00");
}

#[test]
fn board_fields_survive_an_unknown_key_round_trip() {
    let raw = r#"{"version":3,"calendars":[],"events":[],
            "task_columns":[{"id":"a","name":"A","col_future":"keep col"}],
            "tasks":[{"id":"t","calendar_id":"default","title":"x","column":"a",
                      "tags":["k"],"subtasks":[{"title":"s","sub_future":"keep sub"}],
                      "task_future":"keep task"}]}"#;
    let data: CalendarFile = serde_json::from_str(raw).unwrap();
    let data = data.into_data();
    let out = serde_json::to_string(&data).unwrap();
    for expected in ["keep col", "keep sub", "keep task"] {
        assert!(out.contains(expected), "{expected} must survive: {out}");
    }
}

#[test]
fn version_is_stamped_but_never_branched_on() {
    // Two files claiming wildly different versions normalize identically —
    // the property that makes an older build's write-back harmless.
    let mk = |v: u32| {
        let raw = format!(
            r#"{{"version":{v},"calendars":[],"events":[],"tasks":[
                    {{"id":"t","calendar_id":"default","title":"x"}}]}}"#
        );
        serde_json::from_str::<CalendarFile>(&raw)
            .unwrap()
            .into_data()
    };
    let old = mk(1);
    let future = mk(99);
    assert_eq!(old, future);
    assert_eq!(old.version, CALENDAR_VERSION);
}

#[test]
fn rrule_numbered_weekdays_round_trip_and_old_rules_still_load() {
    let raw = r#"{"freq":"monthly","interval":1,"bynthweekday":[{"n":2,"day":2},{"n":-1,"day":5}],"ics_value":"FREQ=MONTHLY;BYDAY=2TU,-1FR;BYHOUR=9"}"#;
    let rule: Rrule = serde_json::from_str(raw).unwrap();
    assert_eq!(
        rule.bynthweekday,
        vec![NthWeekday { n: 2, day: 2 }, NthWeekday { n: -1, day: 5 }]
    );
    assert_eq!(rule.ics_value.as_deref(), Some("FREQ=MONTHLY;BYDAY=2TU,-1FR;BYHOUR=9"));
    assert!(rule.extra.is_empty());
    let back: Rrule = serde_json::from_str(&serde_json::to_string(&rule).unwrap()).unwrap();
    assert_eq!(back, rule);

    // A rule written before either field existed loads, and writes neither.
    let old: Rrule = serde_json::from_str(r#"{"freq":"weekly","interval":2,"byweekday":[1]}"#).unwrap();
    assert!(old.bynthweekday.is_empty() && old.ics_value.is_none());
    let out = serde_json::to_string(&old).unwrap();
    assert!(!out.contains("bynthweekday") && !out.contains("ics_value"), "{out}");
}
