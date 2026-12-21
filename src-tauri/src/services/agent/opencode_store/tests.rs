use super::*;

fn unique_tmp(prefix: &str) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("{prefix}-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A store with OpenCode 2's own table shapes (the columns this reads, plus
/// the account table whose presence is why only the session and message
/// tables are read).
fn store() -> (PathBuf, Connection) {
    let dir = unique_tmp(concat!(crate::app_slug!(), "-opencode-store"));
    let db = dir.join("opencode.db");
    let conn = Connection::open(&db).unwrap();
    conn.execute_batch(
        "CREATE TABLE account (id TEXT PRIMARY KEY, access_token TEXT NOT NULL);
             INSERT INTO account VALUES ('a', 'secret-token');
             CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT,
               time_created INTEGER, time_updated INTEGER, time_archived INTEGER, title TEXT, agent TEXT);
             CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER,
               time_created INTEGER, time_updated INTEGER, data TEXT);",
    )
    .unwrap();
    (db, conn)
}

fn session(conn: &Connection, id: &str, parent: Option<&str>, dir: &str, updated: i64, archived: Option<i64>) {
    conn.execute(
        "INSERT INTO session_v2 VALUES (?1, ?2, ?3, ?4, ?4, ?5, NULL, NULL)",
        rusqlite::params![id, parent, dir, updated, archived],
    )
    .unwrap();
}

/// One `session_message` row, its `seq` the moment `at`.
fn message(conn: &Connection, id: &str, session: &str, at: i64, kind: &str, data: Value) {
    conn.execute(
        "INSERT INTO session_message VALUES (?1, ?2, ?3, ?4, ?4, ?4, ?5)",
        rusqlite::params![id, session, kind, at, data.to_string()],
    )
    .unwrap();
}

fn prompt(conn: &Connection, id: &str, session: &str, at: i64, text: &str) {
    message(conn, id, session, at, "user", serde_json::json!({ "text": text }));
}

fn answer(conn: &Connection, id: &str, session: &str, at: i64, text: &str) {
    let content = serde_json::json!([{ "type": "text", "text": text }]);
    message(conn, id, session, at, "assistant", serde_json::json!({ "content": content, "time": { "completed": at + 1 } }));
}

fn kinds(t: &AgentTranscript) -> Vec<(&str, &str)> {
    t.entries.iter().map(|e| (e.kind.as_str(), e.text.as_str())).collect()
}

#[test]
fn the_assistant_scope_reads_its_local_model_store() {
    let assistant = Some(crate::storage::ASSISTANT_SCOPE);
    assert_eq!(db_path_for(assistant), local_model_db_path_for(assistant));
    assert_eq!(db_path_for(Some("Assistant")), local_model_db_path_for(Some("Assistant")));
    assert_ne!(db_path_for(Some("p1")), local_model_db_path_for(Some("p1")));
    assert_ne!(db_path_for(None), local_model_db_path_for(None));
}

#[test]
fn structured_messages_are_read_in_admission_order() {
    use serde_json::json;
    let (db, conn) = store();
    conn.execute_batch(
        "INSERT INTO session_v2 VALUES ('ses_v2', NULL, 'v2', 20, 30, NULL, 'Test', 'build');
             INSERT INTO session_v2 VALUES ('ses_child', 'ses_v2', 'v2', 21, 30, NULL, 'Explore', 'explore');",
    ).unwrap();
    // The kind is the row's `type` column; OpenCode 2.1.3 keeps none in `data`.
    for (seq, at, kind, data) in [
        (1, 30, "user", json!({"text":"question"})),
        (2, 20, "assistant", json!({"content":[{"type":"reasoning","text":"hidden"},{"type":"text","text":"answer"}],"time":{"completed":40}})),
        (3, 40, "synthetic", json!({"text":"hidden context"})),
        (4, 50, "assistant", json!({"content":[{"type":"text","text":"still streaming"}],"time":{}})),
        (5, 60, "assistant", json!({"content":[{"type":"tool","name":"edit","time":{"completed":61},"state":{"status":"completed","metadata":{"files":[{"file":"file.rs","patch":"@@ -1 +1 @@\n-old\n+new","status":"modified"}]}}}],"time":{"completed":62}})),
        (6, 70, "assistant", json!({"content":[
            {"type":"tool","name":"edit","time":{"completed":71},"state":{"status":"completed","input":{"filePath":"lib.rs","oldString":"a","newString":"b"},"metadata":{"diff":"Index: lib.rs\n--- lib.rs\n+++ lib.rs\n@@ -1 +1 @@\n-a\n+b\n"}}},
            {"type":"tool","name":"write","time":{"completed":72},"state":{"status":"completed","input":{"filePath":"new.rs","content":"fn x() {}\n"},"metadata":{"exists":false}}},
        ],"time":{"completed":73}})),
        // What 2.2.4 stores for a `write`: `path`, no `metadata.files`.
        (7, 75, "assistant", json!({"content":[
            {"type":"tool","name":"write","time":{"completed":76},"state":{"status":"completed","input":{"path":"created.txt","content":"one\ntwo\n"},"content":[{"type":"text","text":"Created file successfully: created.txt"}],"metadata":{"truncated":false}}},
            {"type":"tool","name":"write","time":{"completed":77},"state":{"status":"completed","input":{"path":"again.txt","content":"three\n"},"content":[{"type":"text","text":"Wrote file successfully: again.txt"}],"metadata":{"truncated":false}}},
            {"type":"tool","name":"write","time":{"completed":78},"state":{"status":"error","input":{"path":"refused.txt","content":"x"},"error":{"type":"permission.rejected","message":"no"}}},
        ],"time":{"completed":79}})),
        (8, 80, "idle", json!({"outcome":"succeeded"})),
    ] {
        conn.execute("INSERT INTO session_message VALUES (?1, 'ses_v2', ?2, ?3, ?4, ?4, ?5)",
            rusqlite::params![format!("msg_{seq}"), kind, seq, at, data.to_string()]).unwrap();
    }
    assert!(resumable_session(&db, "ses_v2"));
    assert!(!resumable_session(&db, "ses_child"));
    let transcript = session_transcript(&db, "v2", None, Some("ses_v2"), None, None, 100).unwrap();
    let turns: Vec<_> = kinds(&transcript).into_iter().filter(|(kind, _)| *kind != "agent").collect();
    assert_eq!(turns, [("prompt", "question"), ("answer", "answer")]);
    assert!(transcript.entries.iter().any(|e| e.kind == "agent" && e.subagent.is_some()));
    assert!(session_transcript(&db, "v2", None, Some("ses_v2"), None, transcript.version.as_deref(), 100).unwrap().unchanged);
    let changes = session_changes(&db, "v2", None, Some("ses_v2"), &[], None, None, 100).unwrap();
    let mut changed: Vec<_> = changes.changes.iter().map(|c| (c.path.as_str(), c.kind.as_str())).collect();
    changed.sort();
    assert_eq!(changed, [("again.txt", "write"), ("created.txt", "add"), ("file.rs", "edit"), ("lib.rs", "edit"), ("new.rs", "add")]);
    let created = changes.changes.iter().find(|c| c.path == "created.txt").unwrap();
    assert_eq!((created.added, created.diff.as_str()), (2, "@@ -0,0 +1,2 @@\n+one\n+two\n"));
    // Opening the read-only adapter creates no persistent views or tables.
    let views: i64 = conn.query_row("SELECT count(*) FROM sqlite_master WHERE type = 'view'", [], |r| r.get(0)).unwrap();
    assert_eq!(views, 0);
}

#[test]
fn the_1x_tables_are_never_read() {
    use serde_json::json;
    let (db, conn) = store();
    // What OpenCode 2 leaves of a store it migrated: the 1.x tables beside
    // its own. A session only they hold is not one.
    conn.execute_batch(
        "CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL,
               time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
             CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
               time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
             CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
               time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
             INSERT INTO session VALUES ('ses_old', NULL, '/p', 900, 900, NULL);",
    )
    .unwrap();
    conn.execute("INSERT INTO message VALUES ('m0', 'ses_old', 900, 900, ?1)", [json!({"role": "user"}).to_string()]).unwrap();
    conn.execute("INSERT INTO part VALUES ('p0', 'm0', 'ses_old', 900, 900, ?1)", [json!({"type": "text", "text": "1.x prompt"}).to_string()])
        .unwrap();
    session(&conn, "ses_new", None, "/p", 100, None);
    prompt(&conn, "u1", "ses_new", 100, "2.x prompt");
    let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
    assert_eq!(kinds(&t), [("prompt", "2.x prompt")]);
    assert!(!resumable_session(&db, "ses_old"));
    let (chats, _) = folder_chats(&db, "/p", 0, 10, 10).unwrap();
    assert_eq!(chats.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["ses_new"]);

    // A store only 1.x wrote is no store.
    conn.execute_batch("DROP TABLE session_v2; DROP TABLE session_message;").unwrap();
    assert!(session_transcript(&db, "/p", None, None, None, None, 120).is_none());
    assert!(!resumable_session(&db, "ses_old"));
}

#[test]
fn a_thinking_read_keeps_its_reasoning_content() {
    use serde_json::json;
    let (db, conn) = store();
    session(&conn, "ses_v2", None, "v2", 20, None);
    prompt(&conn, "msg_1", "ses_v2", 1, "question");
    message(&conn, "msg_2", "ses_v2", 2, "assistant",
        json!({"content": [{"type": "reasoning", "text": "pondering"}, {"type": "text", "text": "answer"}], "time": {"completed": 40}}));
    let plain = session_transcript(&db, "v2", None, Some("ses_v2"), None, None, 100).unwrap();
    assert_eq!(kinds(&plain), [("prompt", "question"), ("answer", "answer")]);
    let thinking = session_transcript_with(&db, "v2", None, Some("ses_v2"), &[], None, None, 100, true).unwrap();
    assert_eq!(kinds(&thinking), [("prompt", "question"), ("thinking", "pondering"), ("answer", "answer")]);
    // One read's version never passes for the other's.
    assert_ne!(plain.version, thinking.version);
    assert!(!session_transcript_with(&db, "v2", None, Some("ses_v2"), &[], None, plain.version.as_deref(), 100, true).unwrap().unchanged);
    assert!(session_transcript_with(&db, "v2", None, Some("ses_v2"), &[], None, thinking.version.as_deref(), 100, true).unwrap().unchanged);
}

#[test]
fn a_thinking_read_shows_the_turns_tool_calls_as_steps_the_running_one_too() {
    use serde_json::json;
    let (db, conn) = store();
    let root = if cfg!(windows) { r"C:\" } else { "/" };
    let dir_path = Path::new(root).join("work").join("p");
    let dir = dir_path.to_str().unwrap();
    let file = |path: &Path| path.to_string_lossy().into_owned();
    let slides = file(&dir_path.join("slides").join("a.tex"));
    let comments = file(&dir_path.join("comments.txt"));
    let elsewhere = file(&Path::new(root).join("elsewhere").join("notes.md"));
    session(&conn, "ses_s", None, dir, 20, None);
    prompt(&conn, "msg_1", "ses_s", 1, "check the slides");
    message(&conn, "msg_2", "ses_s", 2, "assistant", json!({"content": [
        {"type": "tool", "name": "read", "state": {"status": "completed", "input": {"filePath": slides}}},
        {"type": "tool", "name": "bash", "state": {"status": "completed", "input": {"command": "rm -rf /secret/x", "description": "Clean the build"}}},
        {"type": "tool", "name": "read", "state": {"status": "error", "input": {"filePath": elsewhere}}},
        {"type": "tool", "name": "task", "state": {"status": "completed", "input": {"description": "Explore"}}},
        {"type": "tool", "name": "skill", "state": {"status": "completed", "input": {"id": "pdf"}}},
        {"type": "tool", "name": "skill", "state": {"status": "completed", "input": {"name": "docx"}}},
        {"type": "text", "text": "Reading done."},
    ], "time": {"completed": 40}}));
    // Still streaming: its tool calls show, its text does not yet.
    message(&conn, "msg_3", "ses_s", 3, "assistant", json!({"content": [
        {"type": "tool", "name": "grep", "state": {"status": "completed", "input": {"pattern": "TODO"}}},
        {"type": "tool", "name": "edit", "state": {"status": "running", "input": {"filePath": comments}}},
        {"type": "text", "text": "half an answ"},
    ], "time": {"completed": null}}));
    let plain = session_transcript(&db, dir, None, Some("ses_s"), None, None, 100).unwrap();
    assert_eq!(kinds(&plain), [("prompt", "check the slides"), ("answer", "Reading done.")]);
    let read = session_transcript_with(&db, dir, None, Some("ses_s"), &[], None, None, 100, true).unwrap();
    assert_eq!(kinds(&read), [
        ("prompt", "check the slides"),
        ("step", file(&Path::new("slides").join("a.tex")).as_str()),
        ("step", "Clean the build"),
        ("step", "notes.md"),
        ("step", "pdf"),
        ("step", "docx"),
        ("answer", "Reading done."),
        ("step", "TODO"),
        ("step", "comments.txt"),
    ]);
    let steps: Vec<_> = read.entries.iter().filter(|e| e.kind == "step").map(|e| (e.role.as_deref().unwrap(), e.running, e.error)).collect();
    assert_eq!(steps, [("read", false, false), ("bash", false, false), ("read", false, true), ("skill", false, false), ("skill", false, false), ("grep", false, false), ("edit", true, false)]);
    assert!(!read.entries.iter().any(|e| e.text.contains("rm -rf")), "a shell command line never shows");
}

#[test]
fn a_long_run_of_steps_keeps_its_newest() {
    let step = |text: &str| TranscriptEntry { kind: "step".into(), text: text.into(), ..Default::default() };
    let other = |kind: &str| TranscriptEntry { kind: kind.into(), text: kind.into(), ..Default::default() };
    let mut entries = vec![other("prompt"), step("a"), step("b"), step("c"), other("answer"), step("d")];
    keep_last_steps(&mut entries, 2);
    let texts: Vec<_> = entries.iter().map(|e| e.text.as_str()).collect();
    assert_eq!(texts, ["prompt", "b", "c", "answer", "d"]);
    // The first step kept says how many earlier ones were left out.
    let dropped: Vec<_> = entries.iter().map(|e| e.step.as_ref().and_then(|f| f.dropped)).collect();
    assert_eq!(dropped, [None, Some(1), None, None, None]);
    let mut leading = vec![step("a"), step("b"), step("c"), other("answer")];
    keep_last_steps(&mut leading, 1);
    assert_eq!(leading[0].text, "c");
    assert_eq!(leading[0].step.as_ref().and_then(|f| f.dropped), Some(2));
}

#[test]
fn a_steps_facts_come_from_opencode_2s_stored_part() {
    use serde_json::json;
    let facts = |part: Value| step_facts(&part, part["name"].as_str().unwrap());
    // Shapes as OpenCode 2.4 stores them (`session_part`).
    let shell = facts(json!({"type": "tool", "name": "shell", "time": {"created": 1000, "ran": 1100, "completed": 4300},
        "state": {"status": "completed", "input": {"command": "  \nnpx vitest run src/a.test.ts\necho done", "description": "Run the tests"},
            "content": [{"type": "text", "text": "<tool-repair>\nThere is no \"bash\" tool.\n</tool-repair>"},
                        {"type": "text", "text": "\u{1b}[31m FAIL\u{1b}[0m a.test.ts\n Tests 1 failed\n"}],
            "metadata": {"status": "completed", "exit": 1, "truncated": false}}}));
    assert_eq!(shell.ms, Some(3200));
    assert_eq!(shell.exit, Some(1));
    assert_eq!(shell.command.as_deref(), Some("npx vitest run src/a.test.ts"));
    assert_eq!(shell.detail.as_deref(), Some(" FAIL a.test.ts\n Tests 1 failed"));

    let edit = facts(json!({"type": "tool", "name": "edit", "state": {"status": "completed", "input": {"path": "a.rs"},
        "metadata": {"files": [{"file": "a.rs", "patch": "", "additions": 29, "deletions": 15}, {"file": "b.rs", "patch": "--- b.rs\n+++ b.rs\n@@\n-x\n+y\n+z"}]}}}));
    assert_eq!((edit.added, edit.removed), (Some(31), Some(16)));
    let old_edit = facts(json!({"type": "tool", "name": "edit", "state": {"status": "completed", "metadata": {"diff": "--- a\n+++ a\n@@ -1 +1 @@\n-a\n+b\n"}}}));
    assert_eq!((old_edit.added, old_edit.removed), (Some(1), Some(1)));
    let new_file = facts(json!({"type": "tool", "name": "write", "state": {"status": "completed", "input": {"path": "n.txt", "content": "one\ntwo\n"}, "metadata": {"exists": false}}}));
    assert_eq!((new_file.added, new_file.removed), (Some(2), Some(0)));

    let grep = facts(json!({"type": "tool", "name": "grep", "state": {"status": "completed", "input": {"pattern": "x"},
        "content": [{"type": "text", "text": "Found 9 matches\na.rs:\n  Line 1: x"}], "metadata": {"matches": 9}}}));
    assert_eq!(grep.matches, Some(9));
    assert_eq!(grep.detail.as_deref(), Some("Found 9 matches\na.rs:\n  Line 1: x"));
    assert_eq!(facts(json!({"type": "tool", "name": "glob", "state": {"status": "completed", "metadata": {"count": 2}}})).matches, Some(2));

    let todos = facts(json!({"type": "tool", "name": "todowrite", "state": {"status": "completed",
        "metadata": {"todos": [{"status": "completed"}, {"status": "in_progress"}, {"status": "pending"}]}}}));
    assert_eq!((todos.done, todos.total), (Some(1), Some(3)));

    let failed = facts(json!({"type": "tool", "name": "edit", "time": {"created": 5, "completed": 9}, "state": {"status": "error", "input": {"path": "w.txt"},
        "error": {"type": "tool.execution", "message": "Could not find oldString in w.txt.\n\nThe closest lines"}}}));
    assert_eq!(failed.detail.as_deref(), Some("Could not find oldString in w.txt.\n\nThe closest lines"));
    assert_eq!(failed.ms, Some(4));
    // A read says nothing more than its path: no facts, no field.
    assert!(facts(json!({"type": "tool", "name": "read", "state": {"status": "completed", "input": {"path": "a"}, "content": [{"type": "text", "text": "file body"}]}})).is_empty());
}

#[test]
fn a_shells_output_keeps_its_tail_and_the_reads_details_stay_within_their_budget() {
    let long: String = (1..=40).map(|n| format!("line {n}\n")).collect();
    let tail = tail_lines(&long, STEP_DETAIL_LINES);
    assert_eq!(tail.lines().count(), STEP_DETAIL_LINES);
    assert!(tail.ends_with("line 40"));
    assert_eq!(strip_escapes("a\u{1b}]0;title\u{7}b\u{1b}[1;32mc\rd"), "abcd");
    let with = |detail: &str| TranscriptEntry { kind: "step".into(), step: Some(StepFacts { detail: Some(detail.into()), ..Default::default() }), ..Default::default() };
    let mut entries = vec![with("old one"), with("newer"), with("newest")];
    bound_step_details(&mut entries, 12);
    let kept: Vec<_> = entries.iter().map(|e| e.step.as_ref().unwrap().detail.as_deref()).collect();
    assert_eq!(kept, [None, Some("newer"), Some("newest")]);
}

#[test]
fn reads_the_newest_top_level_session_of_the_folder_as_prompts_and_answers() {
    let (db, conn) = store();
    let dir = "/work/project";
    session(&conn, "ses_old", None, dir, 100, None);
    session(&conn, "ses_new", None, dir, 300, None);
    session(&conn, "ses_child", Some("ses_new"), dir, 900, None);
    session(&conn, "ses_archived", None, dir, 800, Some(801));
    session(&conn, "ses_elsewhere", None, "/work/other", 950, None);
    prompt(&conn, "m0", "ses_old", 10, "old prompt");
    prompt(&conn, "m1", "ses_new", 1_000, "fix the tests");
    answer(&conn, "m2", "ses_new", 3_000, "Fixed.");

    let t = session_transcript(&db, dir, None, None, None, None, 120).unwrap();
    assert!(t.available);
    assert_eq!(kinds(&t), vec![("prompt", "fix the tests"), ("answer", "Fixed.")]);
    assert_eq!(t.entries[0].at.as_deref(), Some("1970-01-01T00:00:01.000Z"));
    assert_eq!(t.entries[1].at.as_deref(), Some("1970-01-01T00:00:03.000Z"));
    assert!(!t.truncated);
}

#[test]
fn a_message_ended_by_an_error_shows_it_after_its_text() {
    let (db, conn) = store();
    session(&conn, "s", None, "/p", 1, None);
    prompt(&conn, "m1", "s", 1_000, "go");
    message(&conn, "m2", "s", 2_000, "assistant", serde_json::json!({"content": [], "time": {"completed": 2_500},
        "error": {"type": "provider.error", "message": "Usage limit reached. Try again at 3:20 PM."}}));
    let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
    assert_eq!(kinds(&t), vec![("prompt", "go"), ("answer", "Usage limit reached. Try again at 3:20 PM.")]);
}

#[test]
fn a_folder_with_no_session_is_a_fresh_empty_chat_and_a_missing_store_is_none() {
    let (db, _conn) = store();
    let t = session_transcript(&db, "/nothing/here", None, None, None, None, 120).unwrap();
    assert!(t.available && t.entries.is_empty());
    assert!(session_transcript(&db.with_file_name("absent.db"), "/p", None, None, None, None, 120).is_none());
}

#[test]
fn a_windows_folder_is_also_looked_up_with_forward_slashes() {
    let spellings = folder_spellings(r"C:\Users\me\proj", r"C:\Users\Me\proj", true);
    assert_eq!(spellings[2], "C:/Users/me/proj");
    assert_eq!(spellings[3], "C:/Users/Me/proj");
    let (given, real) = (r"/odd\name", r"/real\name");
    assert_eq!(folder_spellings(given, real, false), [given, real, given, real]);
}

#[test]
fn a_fresh_tab_reads_only_sessions_created_since_its_launch() {
    let (db, conn) = store();
    session(&conn, "ses_before", None, "/p", 100, None);
    prompt(&conn, "m0", "ses_before", 100, "yesterday's chat");
    let fresh = session_transcript(&db, "/p", Some(500), None, None, None, 120).unwrap();
    assert!(fresh.available && fresh.entries.is_empty());
    session(&conn, "ses_mine", None, "/p", 600, None);
    prompt(&conn, "m1", "ses_mine", 600, "new question");
    let mine = session_transcript(&db, "/p", Some(500), None, None, fresh.version.as_deref(), 120).unwrap();
    assert_eq!(kinds(&mine), vec![("prompt", "new question")]);
}

/// Three tabs launched together, one prompted: the other two read no
/// session rather than its — and once one of them prompts without a
/// record yet, its own.
#[test]
fn a_fresh_tab_never_reads_a_session_another_tab_claimed() {
    let (db, conn) = store();
    session(&conn, "ses_sibling", None, "/p", 600, None);
    prompt(&conn, "m1", "ses_sibling", 600, "their prompt");
    let claimed = ["ses_sibling".to_string()];
    let read = |claimed: &[String]| session_transcript_with(&db, "/p", Some(500), None, claimed, None, None, 120, false).unwrap();
    assert_eq!(kinds(&read(&[])), vec![("prompt", "their prompt")]);
    let none = read(&claimed);
    assert!(none.available && none.entries.is_empty());
    session(&conn, "ses_mine", None, "/p", 700, None);
    prompt(&conn, "m2", "ses_mine", 700, "my prompt");
    prompt(&conn, "m3", "ses_sibling", 800, "their newer prompt");
    conn.execute("UPDATE session_v2 SET time_updated = 800 WHERE id = 'ses_sibling'", []).unwrap();
    assert_eq!(kinds(&read(&claimed)), vec![("prompt", "my prompt")]);
    let changes = session_changes(&db, "/p", Some(500), None, &claimed, None, None, 100).unwrap();
    assert!(changes.available);
}

#[test]
fn a_tab_reads_its_recorded_session_not_its_siblings_newer_one() {
    let (db, conn) = store();
    session(&conn, "ses_mine", None, "/p", 100, None);
    session(&conn, "ses_sibling", None, "/p", 900, None);
    session(&conn, "ses_kid", Some("ses_mine"), "/p", 950, None);
    session(&conn, "ses_shelved", None, "/p", 50, Some(60));
    prompt(&conn, "m1", "ses_mine", 100, "my prompt");
    prompt(&conn, "m2", "ses_sibling", 100, "their prompt");
    let mine = session_transcript(&db, "/p", None, Some("ses_mine"), None, None, 120).unwrap();
    assert_eq!(kinds(&mine), vec![("prompt", "my prompt")]);
    // A record naming a child, an archived or a vanished session falls
    // back to the folder's newest.
    for stale in ["ses_kid", "ses_shelved", "ses_gone"] {
        let t = session_transcript(&db, "/p", None, Some(stale), None, None, 120).unwrap();
        assert_eq!(kinds(&t), vec![("prompt", "their prompt")], "{stale}");
    }
    assert!(resumable_session(&db, "ses_mine"));
    assert!(!resumable_session(&db, "ses_kid") && !resumable_session(&db, "ses_shelved") && !resumable_session(&db, "ses_gone"));
    assert!(!resumable_session(&db.with_file_name("absent.db"), "ses_mine"));
}

#[test]
fn an_unchanged_session_answers_unchanged_and_a_new_message_moves_the_version() {
    let (db, conn) = store();
    session(&conn, "s", None, "/p", 1, None);
    prompt(&conn, "m1", "s", 1_000, "hi");
    let first = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
    let again = session_transcript(&db, "/p", None, None, None, first.version.as_deref(), 120).unwrap();
    assert!(again.unchanged && again.entries.is_empty());
    answer(&conn, "m2", "s", 1_500, "hello");
    let moved = session_transcript(&db, "/p", None, None, None, first.version.as_deref(), 120).unwrap();
    assert!(!moved.unchanged);
    assert_eq!(kinds(&moved), vec![("prompt", "hi"), ("answer", "hello")]);
}

#[test]
fn the_limit_keeps_the_newest_turns_and_says_so() {
    let (db, conn) = store();
    session(&conn, "s", None, "/p", 1, None);
    for i in 0..5i64 {
        prompt(&conn, &format!("m{i}"), "s", 1_000 * (i + 1), &format!("prompt {i}"));
    }
    let t = session_transcript(&db, "/p", None, None, None, None, 2).unwrap();
    assert_eq!(kinds(&t), vec![("prompt", "prompt 3"), ("prompt", "prompt 4")]);
    assert!(t.truncated);
}

#[test]
fn a_task_subagent_is_an_entry_and_its_session_reads_by_handle() {
    let (db, conn) = store();
    session(&conn, "root", None, "/p", 100, None);
    session(&conn, "kid", Some("root"), "/p", 150, None);
    session(&conn, "grandkid", Some("kid"), "/p", 170, None);
    session(&conn, "other", None, "/q", 90, None);
    session(&conn, "strangers-kid", Some("other"), "/q", 95, None);
    conn.execute("UPDATE session_v2 SET title = 'Explore the repo (@explore subagent)', agent = 'explore' WHERE id = 'kid'", []).unwrap();
    prompt(&conn, "m1", "root", 110, "map it");
    answer(&conn, "m2", "root", 200, "Mapped.");
    prompt(&conn, "k1", "kid", 151, "look at src");
    answer(&conn, "k2", "kid", 160, "src holds the app.");

    let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
    assert_eq!(kinds(&t), vec![("prompt", "map it"), ("agent", "Explore the repo"), ("answer", "Mapped.")]);
    assert_eq!(t.entries[1].role.as_deref(), Some("explore"));
    let token = t.entries[1].subagent.clone().expect("handle");

    let sub = session_transcript(&db, "/p", None, None, Some(&token), None, 120).unwrap();
    assert_eq!(kinds(&sub), vec![("prompt", "look at src"), ("answer", "src holds the app.")]);
    // Deeper descendants read too; another folder's are not this tab's.
    assert!(session_transcript(&db, "/p", None, None, Some(&subagent_token("grandkid")), None, 120).unwrap().available);
    let foreign = session_transcript(&db, "/p", None, None, Some(&subagent_token("strangers-kid")), None, 120).unwrap();
    assert_eq!(foreign.reason.as_deref(), Some("no_subagent"));
}

#[test]
fn a_child_session_at_work_by_its_stamps_is_a_background_agent_at_work() {
    let (db, conn) = store();
    session(&conn, "root", None, "/p", 100, None);
    prompt(&conn, "m1", "root", 110, "fan out");
    for (id, at) in [("kid", 150), ("done", 160), ("again", 170), ("parked", 180)] {
        session(&conn, id, Some("root"), "/p", at, None);
    }
    conn.execute("UPDATE session_v2 SET title = id, agent = 'general' WHERE parent_id = 'root'", []).unwrap();
    // Without the stamps (an older 2.x store) nothing is known either way.
    let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
    let agents: Vec<_> = t.entries.iter().filter(|e| e.kind == "agent").map(|e| (e.running, e.background, e.finished)).collect();
    assert_eq!(agents, [(false, false, false); 4]);

    conn.execute_batch(
        "ALTER TABLE session_v2 ADD COLUMN time_busy INTEGER;
             ALTER TABLE session_v2 ADD COLUMN time_idle INTEGER;
             UPDATE session_v2 SET time_busy = 150 WHERE id = 'kid';
             UPDATE session_v2 SET time_busy = 160, time_idle = 165 WHERE id = 'done';
             UPDATE session_v2 SET time_busy = 175, time_idle = 172 WHERE id = 'again';
             UPDATE session_v2 SET time_busy = 180, time_idle = 180 WHERE id = 'parked';",
    )
    .unwrap();
    // Busy with no idle stamp (a retrying session stays so), busy again
    // since its last idle: at work, in the background. Idle since (in
    // the same millisecond too): not.
    let t = session_transcript(&db, "/p", None, None, None, None, 120).unwrap();
    let agents: Vec<_> = t.entries.iter().filter(|e| e.kind == "agent").map(|e| (e.running, e.background, e.finished)).collect();
    assert_eq!(agents, [(true, true, false), (false, false, true), (true, true, false), (false, false, true)]);
    assert_eq!(t.running_agents, 2);
}

#[test]
fn a_child_title_loses_the_suffix_opencode_appends() {
    assert_eq!(task_of("Explore codebase structure (@explore subagent)"), "Explore codebase structure");
    assert_eq!(task_of("Plain title"), "Plain title");
    assert_eq!(task_of("(@x subagent)"), "(@x subagent)");
}

#[test]
fn a_folders_prompted_top_level_sessions_are_its_chats_newest_first() {
    use serde_json::json;
    let (db, conn) = store();
    session(&conn, "ses_old", None, "dir", 10, None);
    prompt(&conn, "msg_a", "ses_old", 10, "first ask");
    message(&conn, "msg_s", "ses_old", 11, "synthetic", json!({"text": "file body"}));
    answer(&conn, "msg_b", "ses_old", 11, "ok");
    prompt(&conn, "msg_c", "ses_old", 12, "then this");
    session(&conn, "ses_new", None, "dir", 20, None);
    prompt(&conn, "msg_d", "ses_new", 20, "only ask");
    session(&conn, "ses_empty", None, "dir", 30, None);
    session(&conn, "ses_child", Some("ses_new"), "dir", 40, None);
    session(&conn, "ses_gone", None, "dir", 50, Some(50));
    session(&conn, "ses_else", None, "other", 60, None);
    let (chats, next) = folder_chats(&db, "dir", 0, 10, 10).unwrap();
    let rows: Vec<_> = chats.iter().map(|c| (c.id.as_str(), c.title.as_str(), c.last.as_deref())).collect();
    assert_eq!(rows, [("ses_new", "only ask", None), ("ses_old", "first ask", Some("then this"))]);
    assert_eq!(next, None);
    assert_eq!(chats[1].updated, 10);
    // A page ends at its limit and says where the next begins.
    let (page, next) = folder_chats(&db, "dir", 0, 1, 10).unwrap();
    assert_eq!(page.len(), 1);
    let (rest, _) = folder_chats(&db, "dir", next.unwrap(), 1, 10).unwrap();
    assert_eq!(rest[0].id, "ses_old");
    assert!(folder_session(&db, "dir", "ses_empty"));
    for id in ["ses_child", "ses_gone", "ses_else", "ses_missing"] {
        assert!(!folder_session(&db, "dir", id), "{id}");
    }
}

#[test]
fn a_sessions_prompts_are_read_from_the_type_column_or_its_data() {
    use serde_json::json;
    let (db, conn) = store();
    conn.execute("INSERT INTO session_v2 VALUES ('ses_v2', NULL, 'dir', 20, 30, NULL, 'Test', 'build')", []).unwrap();
    for (seq, kind, data) in [
        (1, Some("user"), json!({"text":"question"})),
        (2, Some("assistant"), json!({"content":[]})),
        (3, None, json!({"type":"user","text":"follow-up"})),
    ] {
        conn.execute("INSERT INTO session_message VALUES (?1, 'ses_v2', ?2, ?3, ?3, ?3, ?4)",
            rusqlite::params![format!("msg_{seq}"), kind, seq, data.to_string()]).unwrap();
    }
    let (chats, _) = folder_chats(&db, "dir", 0, 10, 10).unwrap();
    assert_eq!(chats.len(), 1);
    assert_eq!((chats[0].title.as_str(), chats[0].last.as_deref()), ("question", Some("follow-up")));
    assert_eq!(chats[0].updated, 30);
}

#[test]
fn an_assistant_message_reads_its_part_rows_over_an_empty_content() {
    use serde_json::json;
    let (db, conn) = store();
    conn.execute_batch(
        "CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, call_id TEXT,
               time_created INTEGER, time_updated INTEGER, data TEXT);
             INSERT INTO session_v2 VALUES ('ses_v2', NULL, 'v2', 20, 30, NULL, 'Test', 'build');",
    ).unwrap();
    for (seq, kind, data) in [
        (1, "user", json!({"text":"question"})),
        (2, "assistant", json!({"content":[],"time":{"completed":40}})),
        (3, "assistant", json!({"content":[{"type":"text","text":"inline"}],"time":{"completed":50}})),
    ] {
        conn.execute("INSERT INTO session_message VALUES (?1, 'ses_v2', ?2, ?3, ?3, ?3, ?4)",
            rusqlite::params![format!("msg_{seq}"), kind, seq, data.to_string()]).unwrap();
    }
    let part = |ordinal: i64, data: serde_json::Value| {
        conn.execute("INSERT INTO session_part VALUES ('msg_2', 'ses_v2', ?1, 'text', NULL, 40, 40, ?2)",
            rusqlite::params![ordinal, data.to_string()]).unwrap();
    };
    part(1, json!({"type":"text","text":"second"}));
    part(0, json!({"type":"text","text":"first"}));
    let transcript = session_transcript(&db, "v2", None, Some("ses_v2"), None, None, 100).unwrap();
    let turns: Vec<_> = kinds(&transcript).into_iter().filter(|(kind, _)| *kind != "agent").collect();
    assert_eq!(turns, [("prompt", "question"), ("answer", "first"), ("answer", "second"), ("answer", "inline")]);
    // A part alone moves the session on: its message row need not change.
    part(2, json!({"type":"text","text":"third"}));
    assert!(!session_transcript(&db, "v2", None, Some("ses_v2"), None, transcript.version.as_deref(), 100).unwrap().unchanged);
}

/// A real OpenCode store, read the way the phone Chat and the Reader read
/// it: `VERIFY_OPENCODE_DB=<home>/.local/share/opencode/opencode.db
/// VERIFY_OPENCODE_DIR=<work folder> VERIFY_OPENCODE_SESSION=<the plugin's
/// record>` from a `scripts/verify-cli/opencode/turns.py` run. Prints each
/// entry's kind and text, the subagent read through its handle and the
/// completed changes, for comparing two versions' stores.
#[test]
#[ignore = "needs a captured OpenCode store (scripts/verify-cli/opencode)"]
fn verify_cli_reads_a_captured_store() {
    let var = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("set {name}"));
    let (db, dir, own) = (PathBuf::from(var("VERIFY_OPENCODE_DB")), var("VERIFY_OPENCODE_DIR"), var("VERIFY_OPENCODE_SESSION"));
    let transcript = session_transcript(&db, &dir, None, Some(&own), None, None, 500).expect("store readable");
    assert!(transcript.available, "{:?}", transcript.reason);
    for entry in &transcript.entries {
        let text: String = entry.text.chars().take(70).collect();
        println!("entry {} {:?} running={} finished={}", entry.kind, text, entry.running, entry.finished);
    }
    let handles: Vec<_> = transcript.entries.iter().filter_map(|entry| entry.subagent.clone()).collect();
    for handle in &handles {
        let child = session_transcript(&db, &dir, None, Some(&own), Some(handle), None, 500).expect("subagent readable");
        println!("subagent {} entries {:?}", child.entries.len(), child.entries.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>());
    }
    let changes = session_changes(&db, &dir, None, Some(&own), &[], None, None, 500).expect("changes readable");
    println!(
        "{} transcript entries; {} subagent(s); running_agents {}; {} completed file changes",
        transcript.entries.len(),
        handles.len(),
        transcript.running_agents,
        changes.changes.len()
    );
}
