use super::*;
use serde_json::json;

fn texts(read: &AgentTranscript) -> Vec<(&str, &str)> {
    read.entries.iter().map(|entry| (entry.kind.as_str(), entry.text.as_str())).collect()
}

fn gemini_file(home: &Path, directory: &str, name: &str, record: Value) {
    let hash = crate::digest::sha256_hex(directory.as_bytes());
    let chats = home.join(".gemini").join("tmp").join(&hash).join("chats");
    std::fs::create_dir_all(&chats).unwrap();
    std::fs::write(chats.join(name), serde_json::to_vec(&record).unwrap()).unwrap();
}

#[test]
fn gemini_reads_messages_with_times_and_model_and_excludes_tools_and_thoughts() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("project");
    let directory = dir.to_str().unwrap();
    gemini_file(home.path(), directory, "session-one.json", json!({
        "sessionId": "session-one", "projectHash": crate::digest::sha256_hex(directory.as_bytes()),
        "startTime": "2026-10-15T12:00:00Z", "messages": [
            {"type": "user", "timestamp": "2026-10-15T12:00:00Z", "content": "expanded private context", "displayContent": [{"text": "fix it"}]},
            {"type": "gemini", "timestamp": "2026-10-15T12:00:01Z", "model": "gemini-test", "content": [{"thought": true, "text": "private reasoning"}, {"text": "Fixed."}, {"functionCall": {"name": "read_file"}}], "toolCalls": [{"result": "tool output"}]},
            {"type": "info", "content": "startup logo"},
            {"type": "error", "timestamp": "2026-10-15T12:00:02Z", "content": "You have exhausted your capacity on this model."}
        ]
    }));
    let read = transcript("gemini", home.path(), directory, None, None, None, 60, false);
    assert!(read.available);
    assert_eq!(texts(&read), [("prompt", "fix it"), ("answer", "Fixed."), ("answer", "You have exhausted your capacity on this model.")]);
    assert_eq!(read.entries[0].at.as_deref(), Some("2026-10-15T12:00:00Z"));
    assert_eq!(read.model.as_deref(), Some("gemini-test"));
    assert!(!read.version.as_deref().unwrap().contains(directory));
    assert!(transcript("gemini", home.path(), directory, None, None, read.version.as_deref(), 60, false).unchanged);
    let tail = transcript("gemini", home.path(), directory, None, None, read.version.as_deref(), 1, false);
    assert!(!tail.unchanged);
    assert!(tail.truncated);
    assert_eq!(texts(&tail), [("answer", "You have exhausted your capacity on this model.")]);
    let fresh = transcript("gemini", home.path(), directory, Some(epoch("2026-10-15T13:00:00Z").unwrap()), None, None, 60, false);
    assert!(fresh.available && fresh.entries.is_empty());
    assert!(transcript("gemini", home.path(), home.path().to_str().unwrap(), None, None, None, 60, false).entries.is_empty());
}

#[test]
fn gemini_reads_a_jsonl_session_from_the_project_slug_registry() {
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().to_str().unwrap();
    let gemini = home.path().join(".gemini");
    let chats = gemini.join("tmp").join("project-slug").join("chats");
    std::fs::create_dir_all(&chats).unwrap();
    std::fs::write(gemini.join("projects.json"), json!({"projects": {directory: "project-slug"}}).to_string()).unwrap();
    let metadata = json!({"sessionId": "one", "projectHash": key(directory), "startTime": "2026-10-15T12:00:00Z"});
    let prompt = json!({"id": "p", "type": "user", "content": "fix it"});
    let answer = json!({"id": "a", "type": "gemini", "content": "Partial"});
    let patch = json!({"$patch": {"id": "a", "content": "Fixed."}});
    std::fs::write(chats.join("session-one.jsonl"), format!("{metadata}\n{prompt}\n{answer}\n{patch}\n")).unwrap();
    let read = transcript("gemini", home.path(), directory, None, None, None, 60, false);
    assert!(read.available);
    assert_eq!(texts(&read), [("prompt", "fix it"), ("answer", "Fixed.")]);
    assert!(!read.version.as_deref().unwrap().contains(directory));
}

#[test]
fn gemini_replays_jsonl_patches_removals_order_and_rewinds() {
    let raw = [
        json!({"sessionId": "one", "projectHash": "hash", "startTime": "2026-10-15T12:00:00Z"}),
        json!({"id": "p", "type": "user", "content": "fix it"}),
        json!({"id": "a", "type": "gemini", "content": "Partial"}),
        json!({"$patch": {"updates": [{"id": "a", "content": "Complete"}]}}),
        json!({"id": "remove", "type": "gemini", "content": "discard"}),
        json!({"$patch": {"removeIds": ["remove"], "orderIds": ["a", "p"]}}),
        json!({"$rewindTo": "p"}),
        json!({"$set": {"lastUpdated": "2026-10-15T12:00:02Z"}}),
    ].iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
    let parsed = gemini_record(&(raw + "\n{\"partial\":"), true).unwrap();
    assert_eq!(parsed["messages"], json!([{"id": "a", "type": "gemini", "content": "Complete"}]));
    assert_eq!(parsed["lastUpdated"], "2026-10-15T12:00:02Z");
    assert!(gemini_record("{broken}\n{}\n", true).is_none());
}

fn rows(read: &AgentTranscript) -> Vec<(&str, Option<&str>, &str)> {
    read.entries.iter().map(|entry| (entry.kind.as_str(), entry.role.as_deref(), entry.text.as_str())).collect()
}

#[test]
fn gemini_steps_carry_its_tool_calls_and_thoughts_only_when_asked() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("project");
    let directory = dir.to_str().unwrap();
    let file = dir.join("src").join("main.rs");
    let file = file.to_str().unwrap();
    let rel = Path::new("src").join("main.rs").to_string_lossy().into_owned();
    let response = |id: &str, name: &str, response: Value| json!([{"functionResponse": {"id": id, "name": name, "response": response}}]);
    gemini_file(home.path(), directory, "session-one.json", json!({
        "sessionId": "one", "projectHash": key(directory), "startTime": "2026-10-15T12:00:00Z", "messages": [
            {"type": "user", "timestamp": "2026-10-15T12:00:00Z", "content": "fix it"},
            {"type": "gemini", "timestamp": "2026-10-15T12:00:01Z", "model": "gemini-test", "content": "Looking.",
             "thoughts": [{"subject": "Plan", "description": "Read the file first.", "timestamp": "2026-10-15T12:00:01Z"}],
             "toolCalls": [
                {"id": "c1", "name": "read_file", "args": {"file_path": file}, "status": "success", "timestamp": "2026-10-15T12:00:02Z",
                 "result": response("c1", "read_file", json!({"output": "fn main() {}"}))},
                {"id": "c2", "name": "run_shell_command", "args": {"command": "cargo test\n--quiet", "description": "Run the tests"}, "status": "success",
                 "result": response("c2", "run_shell_command", json!({"output": "Output: 1 failed\nExit Code: 101\nProcess Group PGID: 42"}))},
                {"id": "c3", "name": "replace", "args": {"file_path": file, "old_string": "a", "new_string": "b"}, "status": "success",
                 "resultDisplay": {"fileDiff": "@@", "fileName": "main.rs", "filePath": file, "originalContent": "a", "newContent": "b",
                    "diffStat": {"model_added_lines": 2, "model_removed_lines": 1, "model_added_chars": 1, "model_removed_chars": 1,
                        "user_added_lines": 1, "user_removed_lines": 0, "user_added_chars": 1, "user_removed_chars": 0}}},
                {"id": "c4", "name": "web_fetch", "args": {"prompt": "Summarize https://example.com/page please"}, "status": "error",
                 "result": response("c4", "web_fetch", json!({"error": "fetch failed: 404"}))},
                {"id": "c5", "name": "activate_skill", "args": {"name": "private skill"}, "status": "success"},
                {"id": "c6", "name": "glob", "args": {"pattern": "**/*.md"}, "status": "scheduled"},
                {"id": "c7", "name": "write_todos", "args": {"todos": [{"description": "a", "status": "completed"}, {"description": "b", "status": "in_progress"}]}, "status": "success"},
                {"id": "c8", "name": "bad name!", "args": {}, "status": "success"}
             ]},
            {"type": "user", "timestamp": "2026-10-15T12:00:10Z", "content": "and the docs"},
            {"type": "gemini", "timestamp": "2026-10-15T12:00:11Z", "content": "",
             "toolCalls": [{"id": "c9", "name": "grep_search", "args": {"pattern": "TODO"}, "status": "executing"}]}
        ]
    }));
    // Without steps: the conversation as before.
    let plain = transcript("gemini", home.path(), directory, None, None, None, 60, false);
    assert_eq!(texts(&plain), [("prompt", "fix it"), ("answer", "Looking."), ("prompt", "and the docs")]);
    let read = transcript("gemini", home.path(), directory, None, None, None, 60, true);
    assert_ne!(read.version, plain.version);
    assert_eq!(rows(&read), [
        ("prompt", None, "fix it"),
        ("thinking", None, "Plan\n\nRead the file first."),
        ("answer", None, "Looking."),
        ("step", Some("read"), rel.as_str()),
        ("step", Some("bash"), "Run the tests"),
        ("step", Some("edit"), rel.as_str()),
        ("step", Some("webfetch"), "https://example.com/page"),
        ("step", Some("activate_skill"), "activate_skill"),
        ("step", Some("glob"), "**/*.md"),
        ("step", Some("todowrite"), "todowrite"),
        ("prompt", None, "and the docs"),
        ("step", Some("grep"), "TODO"),
    ]);
    let facts = |at: usize| read.entries[at].step.clone().unwrap_or_default();
    assert_eq!(read.entries[3].at.as_deref(), Some("2026-10-15T12:00:02Z"));
    assert!(read.entries[3].step.is_none() && !read.entries[3].error);
    assert_eq!((facts(4).command.as_deref(), facts(4).exit, facts(4).detail.as_deref()), (Some("cargo test"), Some(101), Some("1 failed")));
    assert!(read.entries[4].error, "a non-zero exit is an error");
    assert_eq!((facts(5).added, facts(5).removed), (Some(3), Some(1)));
    assert!(read.entries[6].error);
    assert_eq!(facts(6).detail.as_deref(), Some("fetch failed: 404"));
    assert_eq!((facts(9).done, facts(9).total), (Some(1), Some(2)));
    // No result: at work in the newest turn only.
    assert!(!read.entries[8].running && read.entries[11].running);
    assert_eq!(read.entries.iter().filter(|entry| entry.running).count(), 1);
    // The limit counts prompts and answers; the steps ride along.
    let tail = transcript("gemini", home.path(), directory, None, None, None, 1, true);
    assert!(tail.truncated);
    assert_eq!(rows(&tail), [("prompt", None, "and the docs"), ("step", Some("grep"), "TODO")]);
}

#[test]
fn a_gemini_shell_result_says_its_output_and_exit() {
    assert_eq!(gemini_shell("Output: ok\nline two", true), ("ok\nline two".to_string(), Some(0)));
    assert_eq!(gemini_shell("Output: (empty)\nProcess Group PGID: 7", true), (String::new(), Some(0)));
    assert_eq!(gemini_shell("Output: half\nSignal: 9", true), ("half".to_string(), None));
    assert_eq!(gemini_shell("Output: x\nError: spawn failed\nExit Code: 127", false), ("x".to_string(), Some(127)));
    assert_eq!(gemini_shell("Command moved to background (PID: 4).", true), ("Command moved to background (PID: 4).".to_string(), None));
}

#[test]
fn a_jsonl_patch_fills_in_a_calls_result() {
    let raw = [
        json!({"sessionId": "one", "projectHash": "hash"}),
        json!({"id": "a", "type": "gemini", "content": "", "toolCalls": [{"id": "c1", "name": "read_file", "status": "success"}]}),
        json!({"$patch": {"id": "a", "toolCalls": [{"id": "c1", "result": [{"text": "done"}]}, {"id": "gone", "result": []}]}}),
    ].iter().map(Value::to_string).collect::<Vec<_>>().join("\n");
    let parsed = gemini_record(&raw, true).unwrap();
    assert_eq!(parsed["messages"][0]["toolCalls"], json!([{"id": "c1", "name": "read_file", "status": "success", "result": [{"text": "done"}]}]));
}

fn uint(mut value: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    while value >= 128 { bytes.push((value as u8 & 127) | 128); value >>= 7; }
    bytes.push(value as u8);
    bytes
}

fn bytes(field: u64, value: &[u8]) -> Vec<u8> {
    [uint(field << 3 | 2), uint(value.len() as u64), value.to_vec()].concat()
}

fn step(kind: u64, text: &str, seconds: u64) -> Vec<u8> {
    let timestamp = [uint(8), uint(seconds)].concat();
    let metadata = bytes(1, &timestamp);
    let message = bytes(if kind == 14 { 2 } else { 1 }, text.as_bytes());
    [uint(8), uint(kind), bytes(5, &metadata), bytes(if kind == 14 { 19 } else { 20 }, &message)].concat()
}

fn agy_db(home: &Path, directory: &str) -> (Connection, Connection) {
    let root = home.join(".gemini").join("antigravity-cli");
    let conversations = root.join("conversations");
    std::fs::create_dir_all(&conversations).unwrap();
    let summaries = Connection::open(root.join("conversation_summaries.db")).unwrap();
    summaries.execute_batch("CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT)").unwrap();
    summaries.execute("INSERT INTO conversation_summaries VALUES (?1, ?2, '2026-10-15', '')", rusqlite::params![
        "01234567-1234-1234-1234-0123456789ab",
        serde_json::to_string(&[url::Url::from_directory_path(directory).unwrap().to_string()]).unwrap()
    ]).unwrap();
    let conn = Connection::open(conversations.join("01234567-1234-1234-1234-0123456789ab.db")).unwrap();
    conn.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)").unwrap();
    (summaries, conn)
}

fn insert(conn: &Connection, index: i64, kind: u64, status: i64, text: &str) {
    conn.execute("INSERT INTO steps VALUES (?1, ?2, ?3, ?4)", rusqlite::params![index, kind as i64, status, step(kind, text, 1_791_979_200 + index as u64)]).unwrap();
}

#[test]
fn antigravity_reads_protobuf_messages_and_wal_updates_and_honours_folder_and_launch() {
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().to_str().unwrap();
    let (_summaries, conn) = agy_db(home.path(), directory);
    insert(&conn, 0, 14, 3, "fix it");
    insert(&conn, 1, 15, 3, "Fixed.");
    insert(&conn, 2, 132, 3, "tool output");
    insert(&conn, 3, 15, 1, "partial answer");
    let read = transcript("agy", home.path(), directory, None, None, None, 60, false);
    assert!(read.available);
    assert_eq!(texts(&read), [("prompt", "fix it"), ("answer", "Fixed.")]);
    assert!(read.entries.iter().all(|entry| entry.at.is_some()));
    assert!(transcript("agy", home.path(), directory, None, None, read.version.as_deref(), 60, false).unchanged);
    conn.execute("UPDATE steps SET status = 3 WHERE idx = 3", []).unwrap();
    let updated = transcript("agy", home.path(), directory, None, None, read.version.as_deref(), 60, false);
    assert!(!updated.unchanged);
    assert_eq!(updated.entries.last().unwrap().text, "partial answer");
    let fresh = transcript("agy", home.path(), directory, Some(1_791_979_201_000), None, None, 60, false);
    assert!(fresh.available && fresh.entries.is_empty());
    let other = home.path().join("other");
    assert!(transcript("agy", home.path(), other.to_str().unwrap(), None, None, None, 60, false).entries.is_empty());
    let tail = transcript("agy", home.path(), directory, None, None, updated.version.as_deref(), 1, false);
    assert!(tail.truncated);
    assert_eq!(texts(&tail), [("answer", "partial answer")]);
}

/// A Timestamp: seconds and milliseconds.
fn time(seconds: u64, millis: u64) -> Vec<u8> {
    [uint(8), uint(seconds), uint(16), uint(millis * 1_000_000)].concat()
}

/// A ChatToolCall: id, name, arguments as JSON.
fn call(id: &str, name: &str, args: Value) -> Vec<u8> {
    [bytes(1, id.as_bytes()), bytes(2, name.as_bytes()), bytes(3, args.to_string().as_bytes())].concat()
}

/// A planner response step (15) with thinking, an answer and its calls.
fn planner(seconds: u64, thinking: &str, answer: &str, calls: &[Vec<u8>]) -> Vec<u8> {
    let response = [vec![bytes(1, answer.as_bytes()), bytes(3, thinking.as_bytes())], calls.iter().map(|c| bytes(7, c)).collect()].concat().concat();
    [uint(8), uint(15), bytes(5, &bytes(1, &time(seconds, 0))), bytes(20, &response)].concat()
}

/// A tool step of `kind` for `call`, started at `seconds`, completed
/// `ms` later when given, with the step's own field.
fn tool_step(kind: u64, call: &[u8], seconds: u64, ms: Option<u64>, rest: Vec<u8>) -> Vec<u8> {
    let mut metadata = [bytes(1, &time(seconds, 0)), bytes(32, &time(seconds, 0)), bytes(4, call)].concat();
    if let Some(ms) = ms {
        metadata.extend(bytes(8, &time(seconds + ms / 1000, ms % 1000)));
    }
    [uint(8), uint(kind), bytes(5, &metadata), rest].concat()
}

/// A generic step's (140) result: its text and render info.
fn generic(text: &str, render: Vec<u8>) -> Vec<u8> {
    bytes(140, &bytes(2, &[bytes(1, text.as_bytes()), bytes(3, &render)].concat()))
}

fn row(conn: &Connection, index: i64, kind: i64, status: i64, payload: Vec<u8>) {
    conn.execute("INSERT INTO steps VALUES (?1, ?2, ?3, ?4)", rusqlite::params![index, kind, status, payload]).unwrap();
}

#[test]
fn antigravity_steps_carry_its_tool_calls_and_thinking_only_when_asked() {
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().to_str().unwrap();
    let (_summaries, conn) = agy_db(home.path(), directory);
    let lib = home.path().join("src").join("lib.rs");
    let rel = Path::new("src").join("lib.rs").to_string_lossy().into_owned();
    let run = call("c1", "run_command", json!({"CommandLine": "cargo test\nmore", "toolSummary": "Test"}));
    let edit = call("c2", "edit_file", json!({"TargetFile": lib.to_str().unwrap()}));
    let read_file = call("c3", "read_file", json!({"AbsolutePath": lib.to_str().unwrap()}));
    let todo = call("c5", "update_steps", json!({"steps": [{"title": "a", "status": "done"}, {"title": "b", "status": "pending"}]}));
    let search = call("c4", "search_web", json!({"query": "rust"}));
    insert(&conn, 0, 14, 3, "fix it");
    row(&conn, 1, 15, 3, planner(1_791_979_201, "Need to test.", "Running.", &[run.clone(), edit.clone(), read_file.clone(), todo.clone()]));
    // The command: a terminal block (content block 10 → terminal 3) with exit 2.
    let terminal = [bytes(1, b"cargo test"), uint(24), uint(2), bytes(4, b"boom\n")].concat();
    row(&conn, 2, 132, 3, tool_step(132, &run, 1_791_979_202, Some(3500), generic("Command exited with code 2.", bytes(10, &bytes(3, &terminal)))));
    // The edit: a title part's file diff (9 → 4) with its stats (2).
    let diff = [bytes(1, b"file:///x"), bytes(2, &[uint(8), uint(5), uint(16), uint(2)].concat())].concat();
    row(&conn, 3, 132, 3, tool_step(132, &edit, 1_791_979_203, Some(10), generic("Edited.", bytes(9, &bytes(4, &diff)))));
    // A refused read: the error status and its details (31).
    row(&conn, 4, 8, 7, [tool_step(8, &read_file, 1_791_979_204, Some(5), Vec::new()), bytes(31, &bytes(1, b"denied"))].concat());
    row(&conn, 5, 132, 3, tool_step(132, &todo, 1_791_979_205, Some(1), generic("ok", Vec::new())));
    // A system message names no call.
    row(&conn, 6, 101, 3, [uint(8), uint(101), bytes(114, &bytes(1, b"hook text"))].concat());
    insert(&conn, 7, 14, 3, "more");
    // A call still running (no planner row read for it).
    row(&conn, 8, 132, 2, tool_step(132, &search, 1_791_979_208, None, Vec::new()));
    // Without steps: the conversation as before.
    let plain = transcript("agy", home.path(), directory, None, None, None, 60, false);
    assert_eq!(texts(&plain), [("prompt", "fix it"), ("answer", "Running."), ("prompt", "more")]);
    let read = transcript("agy", home.path(), directory, None, None, None, 60, true);
    assert_ne!(read.version, plain.version);
    assert_eq!(rows(&read), [
        ("prompt", None, "fix it"),
        ("thinking", None, "Need to test."),
        ("answer", None, "Running."),
        ("step", Some("bash"), "cargo test"),
        ("step", Some("edit"), rel.as_str()),
        ("step", Some("read"), rel.as_str()),
        ("step", Some("todowrite"), "todowrite"),
        ("prompt", None, "more"),
        ("step", Some("websearch"), "rust"),
    ]);
    let facts = |at: usize| read.entries[at].step.clone().unwrap_or_default();
    assert_eq!((facts(3).command.as_deref(), facts(3).exit, facts(3).detail.as_deref(), facts(3).ms), (Some("cargo test"), Some(2), Some("boom"), Some(3500)));
    assert!(read.entries[3].error, "a non-zero exit is an error");
    assert_eq!((facts(4).added, facts(4).removed, facts(4).ms), (Some(5), Some(2), Some(10)));
    assert!(!read.entries[4].error);
    assert!(read.entries[5].error);
    assert_eq!(facts(5).detail.as_deref(), Some("denied"));
    assert_eq!((facts(6).done, facts(6).total), (Some(1), Some(2)));
    assert!(read.entries[..8].iter().all(|entry| !entry.running) && read.entries[8].running);
    // The limit counts prompts and answers; the steps ride along.
    let tail = transcript("agy", home.path(), directory, None, None, None, 1, true);
    assert!(tail.truncated);
    assert_eq!(rows(&tail), [("prompt", None, "more"), ("step", Some("websearch"), "rust")]);
}

#[test]
fn repeated_protobuf_fields_are_all_read_and_none_from_a_malformed_message() {
    let message = [bytes(7, b"one"), bytes(1, b"x"), bytes(7, b"two")].concat();
    assert_eq!(proto_all(&message, 7), [&b"one"[..], &b"two"[..]]);
    assert!(proto_all(&[message.as_slice(), &[0xff_u8][..]].concat(), 7).is_empty());
    assert_eq!(timestamp_ms(&time(2, 5)), Some(2005));
}

/// A `gen_metadata` row as 1.5.9 writes one: the request in field 3, its
/// model id in that request's field 28, among other fields.
fn gen_metadata(model: &[u8]) -> Vec<u8> {
    let request = [bytes(1, b"context"), bytes(28, model), bytes(30, b"more")].concat();
    [bytes(1, b"header"), bytes(3, &request)].concat()
}

#[test]
fn antigravity_reads_the_model_its_newest_call_went_to() {
    const ID: &str = "01234567-1234-1234-1234-0123456789ab";
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().to_str().unwrap();
    let (_summaries, conn) = agy_db(home.path(), directory);
    insert(&conn, 0, 14, 3, "fix it");
    insert(&conn, 1, 15, 3, "Fixed.");
    // No table yet (a conversation before its first call): no model.
    assert_eq!(transcript("agy", home.path(), directory, None, None, None, 60, false).model, None);
    conn.execute_batch("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER NOT NULL DEFAULT 0)").unwrap();
    let row = |index: i64, data: Vec<u8>| conn.execute("INSERT INTO gen_metadata (idx, data) VALUES (?1, ?2)", rusqlite::params![index, data]).unwrap();
    row(0, gen_metadata(b"gemini-3.1-pro-low"));
    row(1, gen_metadata(b"gemini-3.8-flash-high"));
    let read = transcript("agy", home.path(), directory, None, None, None, 60, false);
    assert_eq!(read.model.as_deref(), Some("gemini-3.8-flash-high"));
    assert_eq!(agy_conversation_model(home.path(), ID).as_deref(), Some("gemini-3.8-flash-high"));
    // What is not a model id is not taken, and a row with no request is none.
    row(2, gen_metadata(b"Gemini 3.8 Flash"));
    assert_eq!(agy_conversation_model(home.path(), ID), None);
    row(3, gen_metadata(&[b'a'; MAX_MODEL_ID + 1]));
    assert_eq!(agy_conversation_model(home.path(), ID), None);
    row(4, bytes(1, b"header"));
    assert_eq!(agy_conversation_model(home.path(), ID), None);
    row(5, gen_metadata(b"claude-opus-4-6-thinking"));
    assert_eq!(agy_conversation_model(home.path(), ID).as_deref(), Some("claude-opus-4-6-thinking"));
    // An unknown conversation has none.
    assert_eq!(agy_conversation_model(home.path(), "11111111-1234-1234-1234-0123456789ab"), None);
}

/// A second conversation of `directory`, modified after the fixture's.
fn agy_second(home: &Path, summaries: &Connection, directory: &str, id: &str) -> Connection {
    summaries.execute("INSERT INTO conversation_summaries VALUES (?1, ?2, '2026-10-16', '')", rusqlite::params![
        id, serde_json::to_string(&[url::Url::from_directory_path(directory).unwrap().to_string()]).unwrap()
    ]).unwrap();
    let conn = Connection::open(home.join(".gemini").join("antigravity-cli").join("conversations").join(format!("{id}.db"))).unwrap();
    conn.execute_batch("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)").unwrap();
    conn
}

#[test]
fn antigravity_lists_the_folders_conversations_and_reads_one_by_id() {
    const OLD: &str = "01234567-1234-1234-1234-0123456789ab";
    const NEW: &str = "11234567-1234-1234-1234-0123456789ab";
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().to_str().unwrap();
    let (summaries, conn) = agy_db(home.path(), directory);
    insert(&conn, 0, 14, 3, "fix it");
    insert(&conn, 1, 15, 3, "Fixed.");
    insert(&conn, 2, 14, 3, "and the tests");
    let second = agy_second(home.path(), &summaries, directory, NEW);
    insert(&second, 10, 14, 3, "new question");
    // A summary of a conversation never begun has no database: skipped.
    summaries.execute("INSERT INTO conversation_summaries VALUES ('21234567-1234-1234-1234-0123456789ab', ?1, '2026-10-17', '')", rusqlite::params![
        serde_json::to_string(&[url::Url::from_directory_path(directory).unwrap().to_string()]).unwrap()
    ]).unwrap();
    let (chats, next) = antigravity_chats(home.path(), directory, 0, 10, 10).unwrap();
    let rows: Vec<_> = chats.iter().map(|c| (c.id.as_str(), c.title.as_str(), c.last.as_deref())).collect();
    assert_eq!(rows, [(NEW, "new question", None), (OLD, "fix it", Some("and the tests"))]);
    assert_eq!(next, None);
    assert!(chats.iter().all(|chat| chat.started.is_some() && chat.updated > 0));
    let (page, next) = antigravity_chats(home.path(), directory, 0, 1, 10).unwrap();
    assert_eq!((page.len(), next), (1, Some(2)));
    assert!(antigravity_folder_chat(home.path(), directory, OLD));
    assert!(!antigravity_folder_chat(home.path(), home.path().join("other").to_str().unwrap(), OLD));
    let read = antigravity_chat(home.path(), directory, OLD, None, 60, false);
    assert_eq!(texts(&read), [("prompt", "fix it"), ("answer", "Fixed."), ("prompt", "and the tests")]);
    assert!(antigravity_chat(home.path(), directory, OLD, read.version.as_deref(), 60, false).unchanged);
    assert_eq!(antigravity_chat(home.path(), home.path().join("other").to_str().unwrap(), OLD, None, 60, false).reason.as_deref(), Some("no_transcript"));
}

#[test]
fn a_resumed_tab_reads_its_recorded_conversation_until_it_begins_another() {
    const OLD: &str = "01234567-1234-1234-1234-0123456789ab";
    const NEW: &str = "11234567-1234-1234-1234-0123456789ab";
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().to_str().unwrap();
    let (summaries, conn) = agy_db(home.path(), directory);
    insert(&conn, 0, 14, 3, "old question");
    let second = agy_second(home.path(), &summaries, directory, NEW);
    insert(&second, 10, 14, 3, "new question");
    let recorded = 1_791_979_212_000;
    // The newer conversation began before the record: the recorded one is the tab's.
    let read = transcript("agy", home.path(), directory, None, Some((OLD, recorded)), None, 60, false);
    assert_eq!(texts(&read), [("prompt", "old question")]);
    let store = agy_store(home.path()).unwrap();
    let ids = agy_folder(&store, directory).unwrap();
    assert_eq!(agy_tab_conversation(&store, &ids, None, Some((OLD, recorded))).as_deref(), Some(OLD));
    // One begun since the record (a /new in the tab) takes over.
    assert_eq!(agy_tab_conversation(&store, &ids, None, Some((OLD, 1_791_979_209_000))).as_deref(), Some(NEW));
    // A record naming no conversation of the folder is no record.
    assert_eq!(agy_tab_conversation(&store, &ids, None, Some(("31234567-1234-1234-1234-0123456789ab", recorded))).as_deref(), Some(NEW));
    assert_eq!(agy_tab_conversation(&store, &ids, Some(1_791_979_211_000), None), None);
}

const UID_A: &str = "0b9f6a52-3c1d-4e8a-9f00-1a2b3c4d5e6f";
const UID_B: &str = "1b9f6a52-3c1d-4e8a-9f00-1a2b3c4d5e6f";
const UID_C: &str = "2b9f6a52-3c1d-4e8a-9f00-1a2b3c4d5e6f";

fn agy_opts(args: &[&str], uid: Option<&str>) -> PtyOptions {
    let mut o = PtyOptions {
        login: None,
        assistant: None,
        id: "t".to_string(),
        cmd: "agy".to_string(),
        args: args.iter().map(|a| a.to_string()).collect(),
        env: Default::default(),
        cwd: "/".to_string(),
        cols: 80,
        rows: 24,
        local_only: false,
        sandbox: false,
        agent: true,
        project_id: None,
        remote_host_id: None,
        tmux_session: None,
        tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None,
        local_model: false,
        local_runtime: None,
        schedule_target_id: None,
        host_session: false,
        api_key: None,
        mux_wrapped: false,
        mcp_mark: None,
    };
    if let Some(uid) = uid {
        o.env.insert(crate::app_env!("TAB_UID").to_string(), uid.to_string());
    }
    o
}

#[test]
fn a_sign_in_launch_is_left_alone() {
    let opts = agy_opts(&["login", "--no-browser"], Some(UID_A));
    let resolved = resolve(opts.clone());
    assert_eq!(resolved.args, opts.args);
    assert!(!resolved.env.contains_key(crate::services::agent_session::TAB_AGENT_ENV), "no session env for a sign-in");
    // Anything else that merely mentions it is still a session.
    assert!(!is_login_launch(&["--continue".to_string(), "login".to_string()]));
    assert!(is_login_launch(&["login".to_string()]));
}

/// A folder with OLD (begun at +0 s) and NEW (+10 s), and a subagent of OLD.
fn two_conversations(home: &Path) -> (AgyStore, Vec<String>) {
    const OLD: &str = "01234567-1234-1234-1234-0123456789ab";
    const NEW: &str = "11234567-1234-1234-1234-0123456789ab";
    let directory = home.to_str().unwrap();
    let (summaries, conn) = agy_db(home, directory);
    insert(&conn, 0, 14, 3, "old question");
    let second = agy_second(home, &summaries, directory, NEW);
    insert(&second, 10, 14, 3, "new question");
    summaries.execute("INSERT INTO conversation_summaries VALUES (?1, ?2, '2026-10-17', ?3)", rusqlite::params![
        "41234567-1234-1234-1234-0123456789ab",
        serde_json::to_string(&[url::Url::from_directory_path(directory).unwrap().to_string()]).unwrap(),
        OLD
    ]).unwrap();
    let store = agy_store(home).unwrap();
    let ids = agy_folder(&store, directory).unwrap();
    assert_eq!(ids, [NEW, OLD], "a subagent is no conversation of the folder");
    (store, ids)
}

#[test]
fn the_resolve_table_row_by_row() {
    const OLD: &str = "01234567-1234-1234-1234-0123456789ab";
    const NEW: &str = "11234567-1234-1234-1234-0123456789ab";
    const SUB: &str = "41234567-1234-1234-1234-0123456789ab";
    const GONE: &str = "31234567-1234-1234-1234-0123456789ab";
    let home = tempfile::tempdir().unwrap();
    let (store, ids) = two_conversations(home.path());
    let main = |id: &str| agy_main(&store, &ids, id);
    let before_new = 1_791_979_201_000;
    let after_new = 1_791_979_212_000;
    // A launch note and a record of the folder's: that conversation, though
    // a newer one began since the record ("began none since" is skipped).
    let own = tab_choice(true, || unreachable!(), Some((OLD.into(), before_new)), main);
    assert_eq!(own, TabChoice::Own(OLD.into()));
    assert_eq!(continue_onto(&store, &ids, own), Some(Some(OLD.into())));
    // A subagent's id in the record stands for the conversation it ran in.
    assert_eq!(tab_choice(true, || unreachable!(), Some((SUB.into(), 0)), main), TabChoice::Own(OLD.into()));
    // No note: today's rule, the Resume menu's pick while the tab began none since.
    let picked = tab_choice(false, || unreachable!(), Some((OLD.into(), before_new)), main);
    assert_eq!(picked, TabChoice::Picked(OLD.into(), before_new));
    assert_eq!(continue_onto(&store, &ids, picked), None);
    let picked = tab_choice(false, || unreachable!(), Some((OLD.into(), after_new)), main);
    assert_eq!(continue_onto(&store, &ids, picked), Some(Some(OLD.into())));
    // A note, no record of the folder's, the hook proven in the scope: fresh.
    for record in [None, Some((GONE.to_string(), after_new))] {
        assert_eq!(tab_choice(true, || true, record, main), TabChoice::Fresh);
    }
    assert_eq!(continue_onto(&store, &ids, TabChoice::Fresh), Some(None));
    // Otherwise: today's fallback, the flag as it is.
    assert_eq!(tab_choice(true, || false, None, main), TabChoice::Unknown);
    assert_eq!(tab_choice(false, || true, Some((GONE.into(), 0)), main), TabChoice::Unknown);
    assert_eq!(continue_onto(&store, &ids, TabChoice::Unknown), None);
    assert_eq!(choice_conversation(&store, &ids, TabChoice::Own(NEW.into())).as_deref(), Some(NEW));
}

#[test]
fn two_tabs_of_one_folder_come_back_to_their_own_conversations() {
    const OLD: &str = "01234567-1234-1234-1234-0123456789ab";
    const NEW: &str = "11234567-1234-1234-1234-0123456789ab";
    use crate::services::antigravity_session::{read_launch_in, Launch};
    let home = tempfile::tempdir().unwrap();
    let notes = tempfile::tempdir().unwrap();
    let (store, ids) = two_conversations(home.path());
    let records = |uid: &str| match uid {
        UID_A => Some((OLD.to_string(), 0)),
        UID_B => Some((NEW.to_string(), 0)),
        _ => None,
    };
    let spawn = |args: &[&str], uid: &str| {
        resolve_in(agy_opts(args, Some(uid)), notes.path(), true, |uid, notes| {
            let noted = read_launch_in(notes, uid).is_some();
            continue_onto(&store, &ids, tab_choice(noted, || true, records(uid), |id| agy_main(&store, &ids, id)))
        })
    };
    // Each tab's first launch: no flag to resolve, noted, and told it is Antigravity.
    for uid in [UID_A, UID_B, UID_C] {
        let first = spawn(&[], uid);
        assert!(first.args.is_empty());
        assert_eq!(first.env.get(crate::services::agent_session::TAB_AGENT_ENV).map(String::as_str), Some("agy"));
        assert!(matches!(read_launch_in(notes.path(), uid), Some(Launch::Fresh(_))));
    }
    // Restored with the continue flag: each into its own; the one that never
    // took a prompt starts fresh rather than in a sibling's.
    assert_eq!(spawn(&["--model", "m", "--continue"], UID_A).args, ["--model", "m", "--conversation", OLD]);
    assert_eq!(spawn(&["-c"], UID_B).args, ["--conversation", NEW]);
    assert!(spawn(&["--continue"], UID_C).args.is_empty());
}

#[test]
fn a_tab_from_before_the_hook_keeps_its_continue_and_is_noted_only_when_registered() {
    use crate::services::antigravity_session::{read_launch_in, Launch};
    let notes = tempfile::tempdir().unwrap();
    let out = resolve_in(agy_opts(&["--continue"], Some(UID_A)), notes.path(), false, |_, _| None);
    assert_eq!(out.args, ["--continue"]);
    assert_eq!(read_launch_in(notes.path(), UID_A), None);
    let out = resolve_in(agy_opts(&["--continue"], Some(UID_A)), notes.path(), true, |_, _| None);
    assert_eq!(out.args, ["--continue"]);
    assert_eq!(read_launch_in(notes.path(), UID_A), Some(Launch::Continued));
    // No tab key: nothing resolved, nothing noted, the CLI still named.
    let out = resolve_in(agy_opts(&["--continue"], None), notes.path(), true, |_, _| unreachable!());
    assert_eq!(out.args, ["--continue"]);
    assert_eq!(out.env.get(crate::services::agent_session::TAB_AGENT_ENV).map(String::as_str), Some("agy"));
    let bad = resolve_in(agy_opts(&["--continue"], Some("../x")), notes.path(), true, |_, _| unreachable!());
    assert_eq!(bad.args, ["--continue"]);
}

#[test]
fn the_reader_reads_the_authoritative_record_and_nothing_for_a_fresh_tab() {
    const OLD: &str = "01234567-1234-1234-1234-0123456789ab";
    let home = tempfile::tempdir().unwrap();
    two_conversations(home.path());
    let directory = home.path().to_str().unwrap();
    let read = |choice: TabChoice, since: Option<i64>| antigravity_tab_by(home.path(), directory, since, None, 60, false, |_, _| choice, |_| None);
    // The tab's own conversation, though the folder has a newer one begun
    // since its launch.
    let own = read(TabChoice::Own(OLD.into()), Some(1_791_979_205_000));
    assert_eq!(texts(&own), [("prompt", "old question")]);
    assert!(antigravity_tab_by(home.path(), directory, None, own.version.as_deref(), 60, false, |_, _| TabChoice::Own(OLD.into()), |_| None).unchanged);
    // A fresh tab has none yet, not a sibling's.
    let fresh = read(TabChoice::Fresh, None);
    assert!(fresh.available && fresh.entries.is_empty());
    // No telling: the folder's newest, as before.
    assert_eq!(texts(&read(TabChoice::Unknown, None)), [("prompt", "new question")]);
    assert_eq!(texts(&read(TabChoice::Picked(OLD.into(), 1_791_979_212_000), None)), [("prompt", "old question")]);
}

#[test]
fn the_status_lines_figures_ride_on_the_tabs_own_conversation_and_move_its_version() {
    use crate::services::antigravity_line::Line;
    const OLD: &str = "01234567-1234-1234-1234-0123456789ab";
    let home = tempfile::tempdir().unwrap();
    two_conversations(home.path());
    let directory = home.path().to_str().unwrap();
    let read = |version: Option<&str>, record: Option<(u8, &'static str)>| {
        antigravity_tab_by(home.path(), directory, None, version, 60, false, |_, _| TabChoice::Own(OLD.into()), move |_| {
            record.map(|(left, text)| (Line { context_left: Some(left), effort: Some("high".into()), title: None }, text.to_string()))
        })
    };
    // No record: no figure, as before.
    let bare = read(None, None);
    assert!(bare.usage.is_none() && bare.effort.is_none());
    // A record: the context left in the usage, the effort beside the model.
    let with = read(None, Some((62, "a")));
    assert_eq!(with.usage, Some(TranscriptUsage { context_left: Some(62), ..Default::default() }));
    assert_eq!(with.effort.as_deref(), Some("high"));
    assert_eq!(texts(&with), [("prompt", "old question")]);
    // The same record is unchanged; a figure that moved alone is a change of version.
    assert!(read(with.version.as_deref(), Some((62, "a"))).unchanged);
    let moved = read(with.version.as_deref(), Some((40, "b")));
    assert!(!moved.unchanged && moved.usage.as_ref().and_then(|usage| usage.context_left) == Some(40));
    // A record with no figure leaves the usage empty rather than drawing one.
    let none = antigravity_tab_by(home.path(), directory, None, None, 60, false, |_, _| TabChoice::Own(OLD.into()),
        |_| Some((Line { context_left: None, effort: None, title: Some("T".into()) }, "t".into())));
    assert!(none.usage.is_none() && none.effort.is_none());
    // Another choice than the tab's own never takes the record.
    let folder = antigravity_tab_by(home.path(), directory, None, None, 60, false, |_, _| TabChoice::Unknown, |_| unreachable!());
    assert!(folder.usage.is_none());
}

#[test]
fn continuing_a_recorded_conversation_names_it() {
    let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
    assert_eq!(continued_onto(&args(&["--model", "m", "--continue"]), "id"), args(&["--model", "m", "--conversation", "id"]));
    assert_eq!(continued_onto(&args(&["-c"]), "id"), args(&["--conversation", "id"]));
}

#[test]
fn malformed_protobuf_never_reads_unrelated_fields_or_panics() {
    for payload in [&[][..], &[0], &[0xff; 20], &[10, 255], &[11, 0], &[10, 10, 1]] {
        assert!(proto_bytes(payload, 1).is_none());
        assert!(step_time(payload).is_none());
    }
    assert_eq!(proto_bytes(&bytes(3, b"private thinking"), 1), None);
}

#[cfg(unix)]
#[test]
fn gemini_does_not_follow_a_session_symlink() {
    let home = tempfile::tempdir().unwrap();
    let directory = home.path().to_str().unwrap();
    gemini_file(home.path(), directory, "session-one.json", json!({}));
    let hash = crate::digest::sha256_hex(directory.as_bytes());
    let path = home.path().join(".gemini").join("tmp").join(hash).join("chats").join("session-one.json");
    std::fs::remove_file(&path).unwrap();
    let outside = home.path().join("outside.json");
    std::fs::write(&outside, "private data").unwrap();
    std::os::unix::fs::symlink(outside, path).unwrap();
    let read = transcript("gemini", home.path(), directory, None, None, None, 60, false);
    assert!(read.available && read.entries.is_empty());
}
