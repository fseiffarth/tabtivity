use std::path::Path;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::claude::RECURRING_MS;
use super::*;

const KEY: &str = "0b9c6a52-5d55-4c3e-9f57-3f2b1a0c9d11";
const STAMP: &str = "2026-12-01T10:00:00.000Z";

/// The fixed records' time.
fn made() -> i64 {
    chrono::DateTime::parse_from_rfc3339(STAMP).unwrap().timestamp_millis()
}

fn call(id: &str, name: &str, input: Value) -> Value {
    json!({
        "type": "assistant", "timestamp": STAMP,
        "message": { "content": [{ "type": "tool_use", "id": id, "name": name, "input": input }] },
    })
}

fn answer(id: &str, result: Value, is_error: bool) -> Value {
    json!({
        "type": "user", "timestamp": STAMP,
        "message": { "content": [{ "type": "tool_result", "tool_use_id": id, "is_error": is_error }] },
        "toolUseResult": result,
    })
}

fn create(call_id: &str, cron: &str, recurring: bool, next: i64) -> [Value; 2] {
    [
        call(call_id, "CronCreate", json!({ "cron": "2 5 * * *", "prompt": "p", "recurring": recurring })),
        answer(call_id, json!({ "id": cron, "recurring": recurring, "durable": false, "nextFireAt": next }), false),
    ]
}

fn wakeup(call_id: &str, fires: i64) -> [Value; 2] {
    [
        call(call_id, "ScheduleWakeup", json!({ "delaySeconds": 1200 })),
        answer(call_id, json!({ "scheduledFor": fires, "clampedDelaySeconds": 1200, "wasClamped": false }), false),
    ]
}

fn text(records: &[Value]) -> String {
    records.iter().map(|record| format!("{record}\n")).collect()
}

fn read(records: &[Value]) -> Timers {
    claude::parse(&mut text(records).as_bytes(), made()).unwrap()
}

/// [`pending_timer`]'s answer for a Claude transcript at `path`.
fn pending_in(path: &Path, now_ms: i64) -> bool {
    let read = match HomeFile::open_below(path, 1) {
        Some(file) => log_pending(&file, claude::parse, now_ms),
        None => Ok(false),
    };
    verdict(read)
}

#[test]
fn a_one_shot_cron_is_pending_until_it_fired_plus_the_grace() {
    let fires = made() + DAY_MS * 3;
    let timers = read(&create("toolu_1", "aaaa", false, fires));
    assert!(timers.pending(made()));
    assert!(timers.pending(fires + GRACE_MS));
    assert!(!timers.pending(fires + GRACE_MS + 1));
}

#[test]
fn a_recurring_cron_is_pending_for_thirty_days_whatever_its_next_fire() {
    let timers = read(&create("toolu_1", "aaaa", true, made() + MINUTE_MS));
    assert!(timers.pending(made() + RECURRING_MS + GRACE_MS));
    assert!(!timers.pending(made() + RECURRING_MS + GRACE_MS + 1));
}

#[test]
fn a_delete_removes_the_cron_it_names() {
    let mut records = create("toolu_1", "aaaa", true, made()).to_vec();
    records.extend(create("toolu_2", "bbbb", true, made()));
    records.push(call("toolu_3", "CronDelete", json!({ "id": "aaaa" })));
    records.push(answer("toolu_3", json!({ "id": "aaaa" }), false));
    assert!(read(&records).pending(made()));
    records.push(call("toolu_4", "CronDelete", json!({ "id": "bbbb" })));
    records.push(answer("toolu_4", json!({ "id": "bbbb" }), false));
    assert!(!read(&records).pending(made()));
}

#[test]
fn a_list_drops_every_cron_it_does_not_name() {
    let mut records = create("toolu_1", "aaaa", true, made()).to_vec();
    records.extend(create("toolu_2", "bbbb", true, made()));
    let list = |id: &str, result: Value| [call(id, "CronList", json!({})), answer(id, result, false)];
    let mut odd = records.clone();
    odd.extend(list("toolu_3", json!({ "jobs": [{ "cron": "* * * * *" }] })));
    odd.extend(list("toolu_4", json!("unreadable")));
    assert_eq!(read(&odd).crons.len(), 2);
    records.extend(list("toolu_3", json!({ "jobs": [{ "id": "bbbb", "cron": "* * * * *", "prompt": "p" }] })));
    assert_eq!(read(&records).crons.keys().collect::<Vec<_>>(), ["bbbb"]);
    records.extend(list("toolu_4", json!({ "jobs": [] })));
    assert!(!read(&records).pending(made()));
}

#[test]
fn a_wakeup_has_one_slot_and_stop_clears_it() {
    let mut records = wakeup("toolu_1", made() + DAY_MS).to_vec();
    records.extend(wakeup("toolu_2", made() + MINUTE_MS));
    let timers = read(&records);
    assert!(timers.pending(made() + MINUTE_MS + GRACE_MS));
    assert!(!timers.pending(made() + MINUTE_MS + GRACE_MS + 1));
    records.push(call("toolu_3", "ScheduleWakeup", json!({ "stop": true })));
    let mut failed = records.clone();
    failed.push(answer("toolu_3", json!("no"), true));
    assert!(read(&failed).pending(made()));
    records.push(answer("toolu_3", json!({}), false));
    assert!(!read(&records).pending(made()));
}

#[test]
fn a_rejected_or_unanswered_call_makes_no_timer() {
    let records = [
        call("toolu_1", "CronCreate", json!({ "cron": "bad" })),
        answer("toolu_1", json!("InputValidationError"), true),
        call("toolu_2", "ScheduleWakeup", json!({})),
        answer("toolu_2", json!("rejected"), true),
        call("toolu_3", "CronCreate", json!({ "cron": "* * * * *" })),
    ];
    assert!(!read(&records).pending(made()));
}

#[test]
fn an_odd_success_without_a_fire_time_stands_for_a_day() {
    for result in [json!("done"), json!(null), json!({ "recurring": false, "nextFireAt": "soon" })] {
        let timers = read(&[call("toolu_1", "CronCreate", json!({ "recurring": false })), answer("toolu_1", result, false)]);
        assert!(timers.pending(made() + UNREAD_MS));
        assert!(!timers.pending(made() + UNREAD_MS + 1));
    }
    let timers = read(&[call("toolu_1", "ScheduleWakeup", json!({})), answer("toolu_1", json!([1]), false)]);
    assert!(timers.pending(made() + UNREAD_MS));
    assert!(!timers.pending(made() + UNREAD_MS + 1));
}

#[test]
fn only_the_main_conversations_assistant_and_user_records_count() {
    let [mut asked, mut answered] = create("toolu_1", "aaaa", true, made());
    for kind in ["api-request-blob", "call-started", "tools-used"] {
        let mut other = asked.clone();
        other["type"] = json!(kind);
        assert!(!read(&[other, answered.clone()]).pending(made()), "{kind}");
        let mut other = answered.clone();
        other["type"] = json!(kind);
        assert!(!read(&[asked.clone(), other]).pending(made()), "{kind}");
    }
    asked["isSidechain"] = json!(true);
    answered["isSidechain"] = json!(true);
    assert!(!read(&[asked, answered]).pending(made()));
}

#[test]
fn a_partial_last_line_is_skipped_and_a_grown_file_read_again() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    let whole = text(&create("toolu_1", "aaaa", true, made()));
    std::fs::write(&path, &whole[..whole.len() - 20]).unwrap();
    assert!(!pending_in(&path, made()));
    std::fs::write(&path, &whole).unwrap();
    assert!(pending_in(&path, made()));
    // The cached timers are still held against the clock of the asking.
    assert!(!pending_in(&path, made() + RECURRING_MS + DAY_MS));
}

#[test]
fn a_missing_file_is_nothing_pending_and_an_unreadable_one_is() {
    let dir = tempfile::tempdir().unwrap();
    assert!(!pending_in(&dir.path().join("none.jsonl"), made()));
    // A folder cannot be read as a transcript on any OS.
    let folder = dir.path().join("folder.jsonl");
    std::fs::create_dir(&folder).unwrap();
    assert!(pending_in(&folder, made()));
}

#[test]
fn a_cli_without_timers_or_a_bad_key_is_nothing_pending() {
    for agent in ["codex", "my-agent"] {
        assert!(!pending_timer(agent, Some("p"), KEY), "{agent}");
    }
    for agent in ["claude", "vibe", "opencode", "copilot", "muse", "agy", "cursor-agent"] {
        assert!(!pending_timer(agent, Some("p"), "../../etc"), "{agent}");
        assert!(!pending_timer(agent, Some("p"), ""), "{agent}");
    }
}

fn event(kind: &str, data: Value) -> Value {
    json!({ "type": kind, "id": "3f0c1d52-0000-4000-8000-000000000001", "timestamp": STAMP, "parentId": null, "data": data })
}

fn copilot_read(records: &[Value]) -> Timers {
    copilot::parse(&mut text(records).as_bytes(), made()).unwrap()
}

#[test]
fn a_copilot_recurring_schedule_stands_until_cancelled() {
    let mut records = vec![
        event("session.schedule_created", json!({ "id": 1, "intervalMs": 60000, "prompt": "p", "recurring": true })),
        event("session.schedule_created", json!({ "id": 2, "cron": "0 9 * * *", "tz": "UTC", "prompt": "p", "recurring": true })),
        event("session.schedule_cancelled", json!({ "id": 1 })),
    ];
    assert!(copilot_read(&records).pending(made() + 400 * DAY_MS));
    records.push(event("session.schedule_cancelled", json!({ "id": 2 })));
    assert!(!copilot_read(&records).pending(made()));
}

#[test]
fn a_copilot_one_shot_is_bounded_by_its_time() {
    let at = made() + DAY_MS;
    for data in [
        json!({ "id": 1, "at": at, "prompt": "p", "recurring": false }),
        json!({ "id": 1, "intervalMs": DAY_MS, "prompt": "p", "recurring": false }),
    ] {
        let timers = copilot_read(&[event("session.schedule_created", data)]);
        assert!(timers.pending(at + GRACE_MS));
        assert!(!timers.pending(at + GRACE_MS + 1));
    }
    let records = [
        event("session.schedule_created", json!({ "id": 1, "at": made(), "prompt": "p", "recurring": false })),
        event("session.schedule_rearmed", json!({ "id": 1, "nextRunAt": at })),
    ];
    assert!(copilot_read(&records).pending(at));
}

fn cron_record(kind: &str, payload: Value) -> Value {
    json!({ "schema_version": 1, "record_type": "event", "payload_type": kind, "payload": payload })
}

#[test]
fn a_muse_cron_stands_until_removed_or_expired() {
    let expires = made() + DAY_MS;
    let defined = |job: &str, expires: Value| {
        cron_record("session.cron.job_defined", json!({ "job_id": job, "cron_expr": "0 9 * * *", "recurring": true, "expires_at_ms": expires }))
    };
    let parse = |records: &[Value]| muse::parse(&mut text(records).as_bytes(), made()).unwrap();
    let mut records = vec![defined("a", json!(expires))];
    assert!(parse(&records).pending(expires + GRACE_MS));
    assert!(!parse(&records).pending(expires + GRACE_MS + 1));
    records.push(defined("b", Value::Null));
    assert!(parse(&records).pending(expires + 400 * DAY_MS));
    records.push(cron_record("session.cron.job_removed", json!({ "job_id": "b", "reason": "deleted" })));
    records.push(cron_record("session.cron.job_removed", json!({ "record": { "job_id": "a", "reason": "final_fire" } })));
    assert!(!parse(&records).pending(made()));
}

#[test]
fn a_muse_cron_db_counts_its_active_jobs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("cron.db");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE cron_jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL, expires_at_ms INTEGER)").unwrap();
    let pending = || muse::pending(None, HomeFile::open_below(&path, 1).as_ref(), made()).unwrap();
    assert!(!pending());
    db.execute("INSERT INTO cron_jobs VALUES ('a', 'paused', NULL), ('b', 'active', 1)", []).unwrap();
    assert!(!pending());
    db.execute("INSERT INTO cron_jobs VALUES ('c', 'active', NULL)", []).unwrap();
    assert!(pending());
    // What 1.5 leaves of a store it converted.
    db.execute_batch("DROP TABLE cron_jobs; CREATE TABLE cron_jobs (converted TEXT)").unwrap();
    assert!(!pending());
}

#[test]
fn a_vibe_session_with_a_stored_loop_is_pending() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(".vibe").join("logs").join("session").join("unified").join(KEY);
    assert!(!verdict(vibe::pending(home.path(), KEY)));
    std::fs::create_dir_all(&dir).unwrap();
    assert!(!verdict(vibe::pending(home.path(), KEY)));
    let path = dir.join("scheduled-loops.json");
    let store = |loops: Value| json!({ "format": "vibe.scheduled-loops/v1", "loops": loops }).to_string();
    std::fs::write(&path, store(json!([]))).unwrap();
    assert!(!verdict(vibe::pending(home.path(), KEY)));
    let one = json!([{ "id": "a1", "interval_seconds": 600, "prompt": "p", "next_fire_at": 1.0, "created_at": 0.0 }]);
    std::fs::write(&path, store(one)).unwrap();
    assert!(verdict(vibe::pending(home.path(), KEY)));
    std::fs::write(&path, "{").unwrap();
    assert!(verdict(vibe::pending(home.path(), KEY)));
}

#[test]
fn an_opencode_session_with_an_active_schedule_is_pending() {
    let home = tempfile::tempdir().unwrap();
    // A symlinked temp dir (macOS) would refuse SQLite's no-follow open.
    let root = std::fs::canonicalize(home.path()).unwrap();
    let dir = root.join(".local").join("share").join("opencode");
    let path = dir.join("opencode.db");
    let pending = |now| verdict(opencode::pending(&path, "ses_a", now));
    assert!(!pending(made()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Connection::open(&path).unwrap();
    assert!(!pending(made()));
    db.execute_batch(
        "CREATE TABLE schedule (id TEXT PRIMARY KEY, session_id TEXT, status TEXT NOT NULL,
         next_due_at INTEGER, retry_at INTEGER, ends_at INTEGER, remaining_runs INTEGER)",
    )
    .unwrap();
    let add = |id: &str, session: &str, status: &str, next: Option<i64>, ends: Option<i64>, left: Option<i64>| {
        db.execute(
            "INSERT INTO schedule VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6)",
            rusqlite::params![id, session, status, next, ends, left],
        )
        .unwrap();
    };
    add("1", "ses_b", "active", Some(made()), None, None);
    add("2", "ses_a", "completed", Some(made()), None, None);
    add("3", "ses_a", "active", None, None, None);
    add("4", "ses_a", "active", Some(made()), Some(made() - DAY_MS), None);
    add("5", "ses_a", "active", Some(made()), None, Some(0));
    assert!(!pending(made()));
    add("6", "ses_a", "active", Some(made()), Some(made() + DAY_MS), Some(1));
    assert!(pending(made()));
    assert!(!pending(made() + 2 * DAY_MS));
}

/// A protobuf length-delimited field.
fn field(number: u64, bytes: &[u8]) -> Vec<u8> {
    let varint = |mut value: u64, out: &mut Vec<u8>| {
        while value >= 0x80 {
            out.push((value as u8) | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
    };
    let mut out = Vec::new();
    varint(number << 3 | 2, &mut out);
    varint(bytes.len() as u64, &mut out);
    out.extend_from_slice(bytes);
    out
}

#[test]
fn an_antigravity_timer_holds_until_its_time_and_a_cron_for_a_day() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join(".gemini").join("antigravity-cli").join("conversations");
    let ask = |now| verdict(agy::pending(home.path(), KEY, now));
    assert!(!ask(made()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Connection::open(dir.join(format!("{KEY}.db"))).unwrap();
    db.execute_batch("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)").unwrap();
    let add = |name: &str, args: &str| {
        let call = [field(1, b"c1"), field(2, name.as_bytes()), field(3, args.as_bytes())].concat();
        db.execute("INSERT INTO steps (step_type, step_payload) VALUES (15, ?1)", [field(20, &field(7, &call))]).unwrap();
    };
    // The step has no time of its own, so the file's stands in.
    let now = chrono::Utc::now().timestamp_millis();
    add("run_command", r#"{"DurationSeconds":999999}"#);
    assert!(!ask(now));
    add("schedule", r#"{"DurationSeconds":172800,"Prompt":"p"}"#);
    assert!(ask(now + DAY_MS + MINUTE_MS * 60));
    assert!(!ask(now + 3 * DAY_MS));
    db.execute("DELETE FROM steps", []).unwrap();
    add("schedule", r#"{"CronExpression":"0 9 * * *","Prompt":"p"}"#);
    assert!(ask(now));
    assert!(!ask(now + 2 * DAY_MS));
}

#[test]
fn a_cursor_chat_holds_only_for_the_loop_skills_shell() {
    let call = |tool: &str, args: Value| {
        json!({ "role": "assistant", "content": [{ "type": "tool-call", "toolCallId": "c", "toolName": tool, "args": args }] })
    };
    assert!(cursor::arms_loop(&call("Shell", json!({ "command": "sleep 60; echo 'AGENT_LOOP_WAKE_ci {}'" }))));
    assert!(cursor::arms_loop(&call("Shell", json!({ "command": "tail -f x", "notify_on_output": { "pattern": "^x" } }))));
    assert!(!cursor::arms_loop(&call("Shell", json!({ "command": "sleep 60" }))));
    assert!(!cursor::arms_loop(&call("Read", json!({ "command": "AGENT_LOOP_WAKE_ci" }))));
    assert!(!cursor::arms_loop(&json!({ "role": "user", "content": "AGENT_LOOP_TICK_x" })));
}
