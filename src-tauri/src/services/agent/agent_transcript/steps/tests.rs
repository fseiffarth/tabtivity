//! Hostile transcripts against "Show full output" (gap 186) and the
//! background-shell path scan (gap 182): the agent writes its own transcript.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::super::{claude_backgrounded, TranscriptKind};
use super::step_output;

/// `f`, failing the test rather than hanging it past `limit`.
fn within<T: Send + 'static>(limit: Duration, f: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(limit).expect("too slow")
}

fn result(call: &str, text: &str) -> String {
    let record = json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": call, "content": text}]}});
    format!("{record}\n")
}

fn read(path: &Path, call: &'static str) -> Option<String> {
    let path = path.to_path_buf();
    within(Duration::from_secs(30), move || step_output(&path, TranscriptKind::Claude, call)).map(|out| out.text)
}

#[test]
fn the_last_record_of_a_call_wins() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    std::fs::write(&path, result("toolu_A", "old") + &result("toolu_B", "other") + &result("toolu_A", "new")).unwrap();
    assert_eq!(read(&path, "toolu_A").as_deref(), Some("new"));
    assert_eq!(read(&path, "toolu_C"), None);
}

/// A sparse hole far past the read budget: only the file's end is read.
/// Unix only: elsewhere writing past `set_len` may write the zeros out.
#[cfg(unix)]
#[test]
fn a_hole_before_the_records_is_not_read() {
    use std::io::{Seek, SeekFrom, Write};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    let mut file = std::fs::File::create(&path).unwrap();
    file.write_all(result("toolu_EARLY", "before the hole").as_bytes()).unwrap();
    file.set_len(1 << 30).unwrap();
    file.seek(SeekFrom::End(0)).unwrap();
    file.write_all(format!("\n{}", result("toolu_LATE", "after the hole")).as_bytes()).unwrap();
    drop(file);
    assert_eq!(read(&path, "toolu_LATE").as_deref(), Some("after the hole"));
    // Past the budget, counted from the end: not found, so never read.
    assert_eq!(read(&path, "toolu_EARLY"), None);
}

#[test]
fn an_over_long_line_is_skipped_and_hides_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("s.jsonl");
    let huge = result("toolu_A", &"x".repeat(17 * 1024 * 1024));
    // A genuine result of several MiB is still a record.
    let big = result("toolu_BIG", &"y".repeat(5 * 1024 * 1024));
    std::fs::write(&path, format!("{}{huge}{big}{}", result("toolu_A", "kept"), result("toolu_Z", "after"))).unwrap();
    assert_eq!(read(&path, "toolu_A").as_deref(), Some("kept"));
    assert_eq!(read(&path, "toolu_Z").as_deref(), Some("after"));
    assert_eq!(read(&path, "toolu_BIG").map(|text| text.len()), Some(super::FULL_OUTPUT_CHARS));
}

#[cfg(unix)]
#[test]
fn a_link_or_a_fifo_answers_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real.jsonl");
    std::fs::write(&real, result("toolu_A", "secret")).unwrap();
    let link = dir.path().join("link.jsonl");
    std::os::unix::fs::symlink(&real, &link).unwrap();
    assert_eq!(read(&link, "toolu_A"), None);
    let fifo = dir.path().join("fifo.jsonl");
    crate::services::home_io::mkfifo(&fifo);
    assert_eq!(read(&fifo, "toolu_A"), None);
}

fn background(task: &str, text: &str) -> Value {
    json!({"type": "user", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_bg", "content": text}]}, "toolUseResult": {"backgroundTaskId": task}})
}

#[test]
fn a_flood_of_output_names_is_scanned_once() {
    // No drive and no root: each match used to scan back to the start.
    for unit in ["x\\b1.output ", "x/b1.output,"] {
        let record = background("b1", &unit.repeat((1 << 20) / unit.len()));
        assert_eq!(within(Duration::from_secs(10), move || claude_backgrounded(&record)), None, "{unit}");
    }
}

#[test]
fn the_output_path_is_still_found_among_other_matches() {
    let text = "xb1.output rel\\b1.output C:\\a b\\tasks\\b1.output";
    assert_eq!(claude_backgrounded(&background("b1", text)).unwrap().1, "C:\\a b\\tasks\\b1.output");
    let text = "größe\u{a0}/t/tasks/b1.output. done";
    assert_eq!(claude_backgrounded(&background("b1", text)).unwrap().1, "/t/tasks/b1.output");
    // A task id is a file name's stem, not a sentence.
    assert_eq!(claude_backgrounded(&background("a b", "/t/a b.output")), None);
}
