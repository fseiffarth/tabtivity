//! Hostile transcripts against the Changes read (gaps 182 and 187): the agent
//! writes its own transcript, and the desktop Chat reads it by itself.

use std::time::Duration;

use serde_json::{json, Value};

use super::*;

/// `f`, failing the test rather than hanging it past `limit`.
fn within<T: Send + 'static>(limit: Duration, f: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(limit).expect("too slow")
}

fn call(id: &str, command: &str) -> String {
    json!({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "tool_use", "id": id, "name": "Bash", "input": {"command": command}}]}}).to_string()
}

fn shell_result(id: &str, record: Value) -> String {
    json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": id, "content": ""}]}, "toolUseResult": {"stdout": "", "bashEditDiff": record}}).to_string()
}

fn read(lines: &[String]) -> AgentChanges {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, lines.join("\n") + "\n").unwrap();
    within(Duration::from_secs(15), move || {
        let _dir = dir;
        read_changes(&path, Store::Claude, None, MAX_LIMIT).unwrap()
    })
}

#[test]
fn a_long_command_repeating_the_name_is_not_rescanned() {
    let command = "ba.".repeat((1 << 20) / 3);
    let lines = [call("t1", &command), shell_result("t1", json!({"changedFiles": ["a"]}))];
    // A command too long to look through lists the file as the chat's own.
    assert!(!read(&lines).changes[0].unnamed);
}

#[test]
fn names_are_found_in_linear_time_for_every_shape_a_command_can_hold() {
    let kib = 64 * 1024 - 8;
    // (command, a file it does not name)
    let shapes = [
        ("ba.".repeat(kib / 3), "a".to_string()),
        (format!("{}{}", "./".repeat(kib / 4), "a.".repeat(kib / 4)), "x/a".to_string()),
        (format!("${}", "a.".repeat(kib / 2)), "x/a".to_string()),
        ("a/".repeat(kib / 2), format!("b/{}a", "a/".repeat(2000))),
    ];
    for (command, path) in shapes {
        let lines: Vec<String> = [call("t1", &command), shell_result("t1", json!({"changedFiles": (0..40).map(|n| format!("{n}/{path}")).collect::<Vec<_>>()}))].into();
        assert_eq!(read(&lines).changes.len(), 40);
    }
}

#[test]
fn many_shell_results_do_not_each_search_the_whole_read() {
    // Lines that hold the id beside `tool_use` without being its call.
    let decoy = json!({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "Read", "input": {}}]}}).to_string();
    let mut lines = vec![decoy; 3000];
    lines.extend(vec![shell_result("t1", json!({"changedFiles": ["/p/a"]})); 3000]);
    assert!(read(&lines).changes.iter().all(|change| change.unnamed));
}

#[test]
fn a_shell_results_command_is_the_nearest_one_before_it() {
    let lines = [
        call("t1", "touch a.rs"),
        shell_result("t1", json!({"changedFiles": ["/p/a.rs"]})),
        call("t1", "touch b.rs"),
        // Holds the id, but no command: the one before it still answers.
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "Read", "input": {}}]}}).to_string(),
        shell_result("t1", json!({"changedFiles": ["/p/b.rs"]})),
        shell_result("t2", json!({"changedFiles": ["/p/c.rs"]})),
        call("t2", "touch c.rs"),
    ];
    let marked: Vec<bool> = read(&lines).changes.iter().map(|change| change.unnamed).collect();
    assert_eq!(marked, [false, false, true]);
}

#[test]
fn a_flood_of_listed_paths_is_capped_before_the_merge() {
    let names = |from: usize| (from..from + 40_000).map(|n| format!("f{n}")).collect::<Vec<_>>();
    let record = json!({"changedFiles": names(0), "createdFiles": names(40_000), "deletedFiles": names(80_000)});
    let read = read(&[shell_result("t1", record)]);
    assert_eq!(read.changes.len(), MAX_LIMIT);
    assert!(read.truncated);
}

fn copilot(edits: Vec<Value>, detailed: &str) -> Vec<FileChange> {
    let record = json!({"type": "tool.execution_complete", "data": {"success": true, "fileEdits": edits, "result": {"detailedContent": detailed}}});
    within(Duration::from_secs(15), move || {
        let mut changes = Vec::new();
        copilot_changes(&record, &mut changes);
        changes
    })
}

/// Many edits none of which a header names: each used to search every section.
#[test]
fn many_copilot_edits_do_not_each_search_every_section() {
    let edits = (0..40_000).map(|n| json!({"path": format!("/w/e{n}"), "kind": "edit"})).collect();
    let sections: String = (0..40_000).map(|n| format!("diff --git a/w/s{n} b/w/s{n}\n@@ -1,1 +1,1 @@\n-a\n+b\n")).collect();
    assert_eq!(copilot(edits, &sections).len(), 40_000);
}

#[test]
fn a_copilot_edit_takes_the_section_that_names_it() {
    let section = |a: &str, b: &str, line: &str| format!("diff --git a/{a} b/{b}\n@@ -0,0 +1,1 @@\n+{line}\n");
    // Out of order, a longer name first, a name holding ` b/`, a deletion.
    let detailed = [
        section("w/a.tsx", "w/a.tsx", "tsx"),
        section("w/a.ts", "w/a.ts", "ts"),
        section("w/x b/y", "w/x b/y", "space"),
        section("w/gone", "dev/null", "gone"),
        section("w/new", "w/new", "by position"),
    ]
    .concat();
    let edits = ["/w/a.ts", "/w/a.tsx", "/w/gone", "/w/x b/y", "/w/unnamed"].iter().map(|path| json!({"path": path, "kind": "edit"})).collect();
    let got: Vec<String> = copilot(edits, &detailed).into_iter().map(|change| change.diff.lines().last().unwrap_or_default().to_string()).collect();
    assert_eq!(got, ["+ts", "+tsx", "+gone", "+space", "+by position"]);
}
