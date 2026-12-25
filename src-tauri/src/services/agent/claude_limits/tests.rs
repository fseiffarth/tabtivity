use super::*;
use crate::services::agent_transcript::AgentTranscript;

fn window(used: u8, resets_at: u64) -> Option<UsageWindow> {
    Some(UsageWindow { used, resets_at: Some(resets_at) })
}

#[test]
fn a_record_is_checked_field_by_field() {
    assert_eq!(parse("42 1797945321 17.6 1798238121\n"), Some((window(42, 1_797_945_321), window(18, 1_798_238_121))));
    assert_eq!(parse("- - 17 -"), Some((None, Some(UsageWindow { used: 17, resets_at: None }))));
    assert_eq!(parse("250 99999999999999 - -"), Some((Some(UsageWindow { used: 100, resets_at: None }), None)));
    for bad in ["", "- - - -", "42 1 17", "42 1 17 2 3", "-5 1 NaN 2", "inf 1 x 2", "<b> 1 $(id) 2"] {
        assert_eq!(parse(bad), None, "{bad:?}");
    }
}

fn settings_of(args: &[String]) -> Value {
    let at = args.iter().position(|a| a == "--settings").expect("--settings");
    serde_json::from_str(&args[at + 1]).unwrap()
}

#[test]
fn the_users_line_is_wrapped_and_keeps_its_other_fields() {
    let script = Path::new("/s t/line.sh");
    let mut args = vec!["--session-id".to_string(), "x".to_string()];
    add_settings(&mut args, None, false, script);
    assert_eq!(settings_of(&args), json!({ KEY: { "type": "command", "command": "'/s t/line.sh'" } }));

    let user = json!({ "model": "opus", KEY: { "type": "command", "command": "echo 'a b'", "refreshInterval": 60, "padding": 1 } }).to_string();
    let mut args = vec!["--".to_string(), "prompt".to_string()];
    add_settings(&mut args, Some(user.as_bytes()), false, script);
    let line = &settings_of(&args)[KEY];
    assert_eq!((line["refreshInterval"].as_u64(), line["padding"].as_u64()), (Some(60), Some(1)));
    assert_eq!(line["command"].as_str().unwrap(), format!("'/s t/line.sh' {}", crate::quote::posix("echo 'a b'")));
    assert_eq!(settings_of(&args).as_object().unwrap().len(), 1, "only the status line is passed");
    assert_eq!(args[2..], ["--", "prompt"], "before the end of the flags");
}

#[test]
fn a_line_that_is_not_ours_to_replace_stays() {
    let script = Path::new("/s/line.sh");
    let added = |args: &[&str], user: Option<&str>, project: bool| {
        let mut args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        let before = args.len();
        add_settings(&mut args, user.map(str::as_bytes), project, script);
        args.len() > before
    };
    assert!(added(&[], Some("{}"), false));
    assert!(!added(&[], None, true), "the project's own line");
    assert!(!added(&["--settings", "{}"], None, false));
    assert!(!added(&["--settings=x.json"], None, false));
    for user in [r#"{"statusLine":{"type":"command"}}"#, r#"{"statusLine":{"type":"other","command":"x"}}"#, r#"{"statusLine":{"type":"command","command":" "}}"#, r#"{"statusLine":null}"#] {
        assert!(!added(&[], Some(user), false), "{user}");
    }
}

#[test]
fn a_projects_own_line_is_seen_in_either_settings_file() {
    let dir = tempfile::tempdir().unwrap();
    let claude = dir.path().join(".claude");
    std::fs::create_dir(&claude).unwrap();
    std::fs::write(claude.join("settings.json"), "{}").unwrap();
    assert!(!project_has_line(dir.path()));
    std::fs::write(claude.join("settings.local.json"), r#"{"statusLine":{"type":"command","command":"x"}}"#).unwrap();
    assert!(project_has_line(dir.path()));
}

#[test]
fn the_newer_record_counts_until_it_is_a_day_old() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = [dir.path().join("root"), dir.path().join("slice")];
    let now = SystemTime::now();
    assert!(read_in(&dirs, now).is_none());
    for (at, text, age) in [(&dirs[0], "10 1797945321 5 1798238121", 60), (&dirs[1], "42 1797945321 17 1798238121", 5)] {
        std::fs::create_dir(at).unwrap();
        std::fs::write(at.join(SHARED_RECORD), text).unwrap();
        std::fs::File::options().write(true).open(at.join(SHARED_RECORD)).unwrap().set_modified(now - Duration::from_secs(age)).unwrap();
    }
    assert_eq!(read_in(&dirs, now).unwrap().session, window(42, 1_797_945_321));
    assert!(read_in(&dirs, now + MAX_AGE).is_none());
}

#[test]
fn figures_that_moved_alone_are_a_change() {
    let limits = |used: u8| Limits { session: window(used, 1_797_945_321), week: None, tag: format!(":limits-{used}") };
    let mut read = AgentTranscript { available: true, version: Some("v1".into()), ..Default::default() };
    apply(&mut read, Some(limits(42)));
    assert_eq!(read.version.as_deref(), Some("v1:limits-42"));
    assert_eq!(read.usage.unwrap().session, window(42, 1_797_945_321));

    assert_eq!(asked(Some("v1:limits-42"), Some(&limits(42))), Some("v1"), "the same figures: only the file decides");
    assert_eq!(asked(Some("v1:limits-42"), Some(&limits(43))), None, "moved: read again");
    assert_eq!(asked(Some("v1"), Some(&limits(42))), None, "the first figures");
    assert_eq!(asked(Some("v1"), None), Some("v1"));
    assert_eq!(asked(None, Some(&limits(42))), None);

    let mut unchanged = AgentTranscript { available: true, unchanged: true, version: Some("v1".into()), ..Default::default() };
    apply(&mut unchanged, Some(limits(42)));
    assert_eq!((unchanged.version.as_deref(), unchanged.usage), (Some("v1:limits-42"), None));
}

// ── The script, run for real ───────────────────────────────────────────────

#[cfg(unix)]
mod script {
    use super::*;
    use std::io::Write;
    use std::process::{Command, Stdio};

    const UID: &str = "7bf0dc34-81e9-4917-8894-c8100403fb34";
    const OTHER: &str = "11111111-81e9-4917-8894-c8100403fb34";

    /// A payload as 2.1.355 sends it, `limits` as its `rate_limits` member.
    fn payload(limits: &str) -> String {
        format!(r#"{{"session_id":"{UID}","session_name":"a \"rate_limits\":{{\"five_hour\":{{\"used_percentage\":99}}}} b","cwd":"/w","context_window":{{"used_percentage":3,"remaining_percentage":97}}{limits}}}"#)
    }

    fn limits(five: &str, week: &str) -> String {
        format!(r#","rate_limits":{{"five_hour":{{"used_percentage":{five},"resets_at":1797945321}},"seven_day":{{"used_percentage":{week},"resets_at":1798238121}}}}"#)
    }

    /// Run the command Claude would, through a shell, with `json` on stdin.
    fn run(live: &Path, uid: &str, user: Option<&str>, json: &str) -> String {
        let script = live.join("line's.sh");
        if !script.exists() {
            std::fs::write(&script, script_in(&live.to_string_lossy())).unwrap();
        }
        let user = user.map(|command| json!({ "type": "command", "command": command }));
        let line = entry(user, &script).unwrap();
        let mut child = Command::new("sh")
            .arg("-c")
            .arg(format!("sh {}", line["command"].as_str().unwrap()))
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env(crate::app_env!("TAB_UID"), uid)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(json.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.stderr.is_empty(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }

    fn shared(live: &Path) -> Option<String> {
        std::fs::read_to_string(live.join(SHARED_RECORD)).ok()
    }

    #[test]
    fn it_notes_the_figures_and_runs_the_users_line_on_the_same_payload() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path();
        let json = payload(&limits("42.5", "17"));
        assert_eq!(run(live, UID, None, &json), "", "silent without a line of the user's");
        assert_eq!(shared(live).as_deref(), Some("42.5 1797945321 17 1798238121\n"));
        assert_eq!(run(live, UID, Some("cat; printf ' it'\\''s \"mine\"'"), &json), format!("{json} it's \"mine\""));
    }

    #[test]
    fn nothing_is_noted_without_figures_or_a_tab() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path();
        // Before the first answer; the session's name only looks like figures.
        run(live, UID, None, &payload(""));
        run(live, UID, None, &payload(r#","rate_limits":null"#));
        run(live, "../x", None, &payload(&limits("42", "17")));
        assert_eq!(shared(live), None);
        // One window alone.
        run(live, UID, None, &payload(r#","rate_limits": {"seven_day": {"resets_at": 1798238121, "used_percentage": 17}}"#));
        assert_eq!(shared(live).as_deref(), Some("- - 17 1798238121\n"));
    }

    #[test]
    fn an_idle_session_never_puts_old_figures_over_newer_ones() {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path();
        let old = payload(&limits("10", "5"));
        run(live, UID, None, &old);
        run(live, OTHER, None, &payload(&limits("42", "17")));
        run(live, UID, None, &old);
        assert_eq!(shared(live).as_deref(), Some("42 1797945321 17 1798238121\n"));
        let left: Vec<_> = std::fs::read_dir(live).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).filter(|n| n.starts_with('.')).collect();
        assert!(left.is_empty(), "{left:?}");
    }
}
