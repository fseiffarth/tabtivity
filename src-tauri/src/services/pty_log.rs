//! `<state_dir>/pty.log`: one line per PTY lifecycle event, so a tab that
//! shows `[process exited]` can be traced afterwards — a spawn, the spawn that
//! replaced it, the kill that took it (and which call site asked), or the exit
//! the program made by itself, with its code and how long it ran.
//!
//! Local diagnostics only: nothing reads it back. Values are clipped and never
//! carry a command line (argv may hold tokens or prompts) — only the program's
//! name and a resumed session id. The file rolls over to `pty.log.1` past
//! [`MAX_BYTES`]. Writes are best-effort: a failed write is dropped, never an
//! error for the PTY it describes.

use std::borrow::Cow;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// The log's file name in the state dir.
pub const FILE: &str = "pty.log";
/// Past this size the log moves to `pty.log.1` (replacing an older one).
pub const MAX_BYTES: u64 = 2 * 1024 * 1024;
/// The longest value a field keeps.
const MAX_VALUE: usize = 200;

/// Serializes appends and the rollover across threads.
static LOCK: Mutex<()> = Mutex::new(());

/// The log's path.
pub fn path() -> PathBuf {
    crate::storage::state_dir().join(FILE)
}

/// Append one event for PTY `id`. No-op under `cfg(test)`, so a test that
/// spawns PTYs never writes a developer's log.
pub fn record(event: &str, id: &str, fields: &[(&str, String)]) {
    if cfg!(test) {
        return;
    }
    record_in(&path(), &stamp(), event, id, fields);
}

/// [`record`] into `file`, stamped `at`.
pub fn record_in(file: &Path, at: &str, event: &str, id: &str, fields: &[(&str, String)]) {
    let line = format_line(at, event, id, fields);
    let _held = LOCK.lock();
    if std::fs::metadata(file).is_ok_and(|m| m.len() >= MAX_BYTES) {
        let mut rolled = file.as_os_str().to_owned();
        rolled.push(".1");
        let _ = std::fs::rename(file, PathBuf::from(rolled));
    }
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(file) {
        let _ = writeln!(f, "{line}");
    }
}

/// UTC, millisecond precision: spawns of one tab can be milliseconds apart.
fn stamp() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// `<at> <event> id=<id> k=v …`; a value with spaces, quotes or `=` is quoted.
fn format_line(at: &str, event: &str, id: &str, fields: &[(&str, String)]) -> String {
    let mut line = format!("{at} {event} id={}", value(id));
    for (key, val) in fields {
        line.push(' ');
        line.push_str(key);
        line.push('=');
        line.push_str(&value(val));
    }
    line
}

fn value(raw: &str) -> Cow<'_, str> {
    let clipped: Cow<'_, str> = if raw.chars().nth(MAX_VALUE).is_some() {
        Cow::Owned(format!("{}…", raw.chars().take(MAX_VALUE).collect::<String>()))
    } else {
        Cow::Borrowed(raw)
    };
    if clipped.is_empty() || clipped.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"' || c == '=') {
        Cow::Owned(format!("{clipped:?}"))
    } else {
        clipped
    }
}

/// The program's name as a log field: the file stem, without a path or an
/// `.exe`/`.cmd`.
pub fn program(cmd: &str) -> String {
    Path::new(cmd).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The conversation a spawn resumes, read off its args: the value after
/// `--session`/`-s`/`--session-id`/`--resume`/`-r` (or the `--flag=value`
/// form), or Codex's `resume <id>`. Only that one value is logged, never
/// the rest of the command line.
pub fn resumed_session(args: &[String]) -> Option<String> {
    const FLAGS: [&str; 5] = ["--session", "-s", "--session-id", "--resume", "-r"];
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        if FLAGS.contains(&arg.as_str()) || arg == "resume" {
            return rest.next().filter(|v| !v.starts_with('-')).cloned();
        }
        if let Some((flag, val)) = arg.split_once('=') {
            if FLAGS.contains(&flag) {
                return Some(val.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|a| a.to_string()).collect()
    }

    #[test]
    fn a_line_names_the_event_the_tab_and_its_fields() {
        let line = format_line("T", "exit", "p:local_agent-1", &[("code", "0".into()), ("err", "no such file".into())]);
        assert_eq!(line, "T exit id=p:local_agent-1 code=0 err=\"no such file\"");
    }

    #[test]
    fn values_are_clipped_and_newlines_cannot_split_a_line() {
        let long = "x".repeat(MAX_VALUE + 10);
        let line = format_line("T", "spawn_failed", "a", &[("err", long), ("why", "one\ntwo".into())]);
        assert!(line.contains(&format!("err={}…", "x".repeat(MAX_VALUE))));
        assert!(line.contains("why=\"one\\ntwo\""));
        assert_eq!(line.lines().count(), 1);
    }

    #[test]
    fn only_the_resumed_session_is_read_off_the_args() {
        assert_eq!(resumed_session(&s(&["--session", "ses_1", "--standalone"])), Some("ses_1".into()));
        assert_eq!(resumed_session(&s(&["--resume=abc"])), Some("abc".into()));
        assert_eq!(resumed_session(&s(&["resume", "019a"])), Some("019a".into()));
        assert_eq!(resumed_session(&s(&["--model", "ollama/q", "--standalone"])), None);
        assert_eq!(resumed_session(&s(&["--resume", "--verbose"])), None);
    }

    #[test]
    fn the_program_is_its_stem() {
        let full = if cfg!(windows) { r"C:\bin\opencode.cmd" } else { "/usr/bin/opencode" };
        assert_eq!(program(full), "opencode");
        assert_eq!(program("claude"), "claude");
    }

    #[test]
    fn the_log_appends_and_rolls_over_past_its_cap() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(FILE);
        record_in(&file, "T1", "spawn", "a", &[]);
        record_in(&file, "T2", "exit", "a", &[]);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "T1 spawn id=a\nT2 exit id=a\n");
        std::fs::write(&file, vec![b'.'; MAX_BYTES as usize]).unwrap();
        record_in(&file, "T3", "kill", "a", &[]);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "T3 kill id=a\n");
        assert_eq!(std::fs::metadata(dir.path().join(format!("{FILE}.1"))).unwrap().len(), MAX_BYTES);
    }
}
