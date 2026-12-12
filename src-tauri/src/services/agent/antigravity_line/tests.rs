use super::*;

const UID: &str = "0b9f6a52-3c1d-4e8a-9f00-1a2b3c4d5e6f";
#[cfg(unix)]
const CONV: &str = "34677561-c045-4e36-b9e9-1c368eda897d";
#[cfg(unix)]
const OTHER: &str = "26babe4f-3f07-4331-8d79-a1ae76515d08";

fn read_json(path: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn settings_in(home: &Path) -> PathBuf {
    home.join(".gemini").join("antigravity-cli").join("settings.json")
}

// ── Registration ───────────────────────────────────────────────────────────

#[test]
fn registration_adds_our_entry_beside_the_files_other_keys_and_is_idempotent() {
    let home = tempfile::tempdir().unwrap();
    let file = settings_in(home.path());
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, json!({"modelProvider": "gemini", "trustedWorkspaces": ["/w"]}).to_string()).unwrap();
    register_in_home_gated(home.path(), true);
    let root = read_json(&file);
    assert_eq!(root["modelProvider"], "gemini");
    assert_eq!(root["trustedWorkspaces"], json!(["/w"]));
    assert_eq!(root[KEY], entry(&status_line_command()));
    assert_eq!(root[KEY]["stack_with_default"], true, "without it the silent line would blank the footer");
    let before = std::fs::metadata(&file).unwrap().modified().unwrap();
    register_in_home_gated(home.path(), true);
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), before, "an unchanged file was rewritten");
    // A missing file is created with the entry alone.
    std::fs::remove_file(&file).unwrap();
    register_in_home_gated(home.path(), true);
    assert_eq!(read_json(&file), json!({ KEY: entry(&status_line_command()) }));
}

#[test]
fn a_status_line_the_user_set_stays_and_ours_is_replaced_by_name() {
    let home = tempfile::tempdir().unwrap();
    let file = settings_in(home.path());
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    // The user's own, with keys of its own: untouched, registered or not.
    let mine = json!({"type": "command", "command": "/usr/local/bin/my-line", "padding": 2});
    std::fs::write(&file, json!({ KEY: mine }).to_string()).unwrap();
    register_in_home_gated(home.path(), true);
    assert_eq!(read_json(&file)[KEY], mine);
    register_in_home_gated(home.path(), false);
    assert_eq!(read_json(&file)[KEY], mine);
    // A user's `null` is theirs too.
    std::fs::write(&file, json!({ KEY: null }).to_string()).unwrap();
    register_in_home_gated(home.path(), true);
    assert_eq!(read_json(&file)[KEY], Value::Null);
    // Ours from another state dir, or edited: put back as it is now.
    let old = json!({"type": "command", "command": format!("'/old state/hooks/{SCRIPT_NAME}'"), "stack_with_default": false});
    std::fs::write(&file, json!({ KEY: old, "x": 1 }).to_string()).unwrap();
    register_in_home_gated(home.path(), true);
    let root = read_json(&file);
    assert_eq!(root[KEY], entry(&status_line_command()));
    assert_eq!(root["x"], 1);
    // A release that sends no title: ours is taken out, nothing else.
    register_in_home_gated(home.path(), false);
    assert_eq!(read_json(&file), json!({ "x": 1 }));
}

#[test]
fn a_file_antigravity_could_not_read_as_json_is_left_untouched() {
    let home = tempfile::tempdir().unwrap();
    let file = settings_in(home.path());
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    for text in ["{\"modelProvider\": \"gemini\" // a comment\n}", "[1, 2]", "not json"] {
        std::fs::write(&file, text).unwrap();
        register_in_home_gated(home.path(), true);
        register_in_home_gated(home.path(), false);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
    }
}

#[test]
fn ours_is_told_by_the_scripts_name_not_by_a_lookalike() {
    let ours = |command: &str| is_ours(&json!({"command": command}));
    assert!(ours(&status_line_command()));
    assert!(ours(&format!("'/s/hooks/{SCRIPT_NAME}'")));
    assert!(ours(&format!("powershell -NoProfile -File \"C:\\s\\hooks\\{SCRIPT_NAME}\"")));
    assert!(!ours(&format!("echo {SCRIPT_NAME}")));
    assert!(!ours(&format!("/s/hooks/not_{SCRIPT_NAME}x")));
    assert!(!ours("/usr/bin/my-line"));
    assert!(!is_ours(&json!({"command": 5})));
    assert!(!is_ours(&json!({"type": "command"})));
    assert!(!is_ours(&json!("a string")));
    // Only a string command is ever written: a number makes agy exit at start.
    assert!(entry(&status_line_command())["command"].is_string());
}

#[test]
fn the_scripts_name_the_apps_variables_and_quote_the_live_dir() {
    let sh = posix_script_in("/state/live o'dir");
    assert!(sh.starts_with("#!/bin/sh\n"));
    assert!(sh.contains(&format!("\"${{{}-}}\" = agy", crate::app_env!("TAB_AGENT"))));
    assert!(sh.contains(&format!("uid=${{{}-}}", crate::app_env!("TAB_UID"))));
    assert!(sh.contains("dir='/state/live o'\\''dir'"));
    assert!(!sh.contains('@'), "a placeholder left: {sh}");
    let ps = powershell_script_in("C:\\state\\live");
    assert!(ps.contains(&format!("$env:{} -ne 'agy'", crate::app_env!("TAB_AGENT"))));
    assert!(ps.contains("$dir = 'C:\\state\\live'"));
    assert!(!ps.contains('@') && !ps.replace("\r\n", "").contains('\n'));
}

// ── The record ─────────────────────────────────────────────────────────────

const REC_CONV: &str = "34677561-c045-4e36-b9e9-1c368eda897d";

#[test]
fn a_record_reads_back_as_the_conversations_figures() {
    let line = parse_line(&format!(r#"{{"c":"{REC_CONV}","w":1048576,"p":98.1536865234375,"e":"low","t":"Fix the reader"}}"#), REC_CONV).unwrap();
    assert_eq!(line, Line { context_left: Some(98), effort: Some("low".into()), title: Some("Fix the reader".into()) });
    // The newline the script ends the file with.
    assert!(parse_line(&format!("{{\"c\":\"{REC_CONV}\",\"w\":1,\"p\":0.2,\"e\":\"\",\"t\":\"\"}}\n"), REC_CONV).is_some_and(|l| l.context_left == Some(0)));
}

#[test]
fn a_record_of_another_conversation_or_without_a_window_gives_no_figure() {
    let text = format!(r#"{{"c":"{REC_CONV}","w":1048576,"p":50,"e":"low","t":"x"}}"#);
    assert_eq!(parse_line(&text, "26babe4f-3f07-4331-8d79-a1ae76515d08"), None);
    // Before a model is chosen the window is 0 wide and its remainder 0: never "0% left".
    let before = parse_line(&format!(r#"{{"c":"{REC_CONV}","w":0,"p":0,"e":"","t":""}}"#), REC_CONV);
    assert_eq!(before, None);
    let no_size = parse_line(&format!(r#"{{"c":"{REC_CONV}","w":null,"p":40,"e":"high","t":""}}"#), REC_CONV).unwrap();
    assert_eq!((no_size.context_left, no_size.effort.as_deref()), (None, Some("high")));
    for p in ["101", "-1", "null", "true", "\"50\""] {
        let line = parse_line(&format!(r#"{{"c":"{REC_CONV}","w":9,"p":{p},"e":"","t":"t"}}"#), REC_CONV).unwrap();
        assert_eq!(line.context_left, None, "p={p}");
    }
    // A number JSON cannot hold makes the whole record unreadable: no figure at all.
    assert_eq!(parse_line(&format!(r#"{{"c":"{REC_CONV}","w":9,"p":1e400,"e":"low","t":"t"}}"#), REC_CONV), None);
}

#[test]
fn a_hostile_record_is_only_ever_shown_clean() {
    let line = |t: &str, e: &str| {
        let text = json!({"c": REC_CONV, "w": 9, "p": 10, "e": e, "t": t}).to_string();
        parse_line(&text, REC_CONV)
    };
    // A title with a line break, a bidi override, a zero-width space and a control.
    let title = line("Fix\nthe \u{202e}reader\u{200b}\u{7} now", "low").unwrap().title.unwrap();
    assert_eq!(title, "Fix the reader now");
    // Bounded.
    let long = "x".repeat(5000);
    assert_eq!(line(&long, "").unwrap().title.unwrap().chars().count(), MAX_TITLE_CHARS);
    // Nothing printable left: no title.
    assert_eq!(line("\u{202e}\u{200b}\n", "").unwrap().title, None);
    // An effort that is no word is dropped, the rest stays.
    let bad = line("t", "high; rm -rf").unwrap();
    assert_eq!((bad.effort, bad.title.as_deref()), (None, Some("t")));
    assert_eq!(line("t", &"a".repeat(MAX_EFFORT + 1)).unwrap().effort, None);
    // Not a record at all.
    for text in ["", "null", "[1]", "{\"c\": 5}", "not json", "{\"c\":\"34677561-c045-4e36-b9e9-1c368eda897d\""] {
        assert_eq!(parse_line(text, REC_CONV), None, "{text}");
    }
}

#[test]
fn the_record_is_read_through_the_guarded_reader_and_refuses_a_bad_key() {
    let dir = tempfile::tempdir().unwrap();
    let text = format!(r#"{{"c":"{REC_CONV}","w":9,"p":10,"e":"low","t":"x"}}"#);
    std::fs::write(dir.path().join(format!("{UID}{LINE_SUFFIX}")), &text).unwrap();
    assert!(read_line_in(dir.path(), UID, REC_CONV).is_some_and(|(l, t)| l.context_left == Some(10) && t == text));
    assert!(read_line_in(dir.path(), "../x", REC_CONV).is_none());
    assert!(read_line_in(dir.path(), UID, "../x").is_none());
    // A directory, an oversized file and a link are no record.
    let other = "1111aaaa-2222-4333-8444-555566667777";
    std::fs::create_dir(dir.path().join(format!("{other}{LINE_SUFFIX}"))).unwrap();
    assert!(read_line_in(dir.path(), other, REC_CONV).is_none());
    let big = "2222aaaa-2222-4333-8444-555566667777";
    std::fs::write(dir.path().join(format!("{big}{LINE_SUFFIX}")), format!("{text}{}", " ".repeat(200_000))).unwrap();
    assert!(read_line_in(dir.path(), big, REC_CONV).is_none());
    #[cfg(unix)]
    {
        let link = "3333aaaa-2222-4333-8444-555566667777";
        std::os::unix::fs::symlink(dir.path().join(format!("{UID}{LINE_SUFFIX}")), dir.path().join(format!("{link}{LINE_SUFFIX}"))).unwrap();
        assert!(read_line_in(dir.path(), link, REC_CONV).is_none());
    }
}

// ── The script, run for real ───────────────────────────────────────────────

/// The POSIX script in a scratch folder, beside the hook's records.
#[cfg(unix)]
struct Script {
    _dir: tempfile::TempDir,
    live: PathBuf,
    script: PathBuf,
}

#[cfg(unix)]
impl Script {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let live = dir.path().join("live");
        std::fs::create_dir(&live).unwrap();
        let script = dir.path().join("line.sh");
        std::fs::write(&script, posix_script_in(&live.to_string_lossy())).unwrap();
        Script { _dir: dir, live, script }
    }

    /// Run it as `settings.json` does, with `json` on stdin and `env` (and
    /// `PATH`) only; what it printed.
    fn run(&self, json: &str, env: &[(&str, &str)]) -> String {
        use std::io::Write;
        use std::process::Stdio;
        let mut cmd = std::process::Command::new("sh");
        cmd.arg(&self.script).env_clear().env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        for (k, v) in env {
            cmd.env(k, v);
        }
        let mut child = cmd.spawn().unwrap();
        match child.stdin.take().unwrap().write_all(json.as_bytes()) {
            Err(e) if e.kind() != std::io::ErrorKind::BrokenPipe => panic!("{e}"),
            _ => {}
        }
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(out.stderr.is_empty(), "stderr: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }

    /// A run as the tab's own Antigravity, which must print nothing.
    fn tab(&self, json: &str) {
        let out = self.run(json, &tab_env());
        assert!(out.is_empty(), "the status line printed {out:?}");
    }

    /// What the hook leaves: the tab's recorded conversation and its turn word.
    fn hook(&self, conv: Option<&str>, turn: Option<&str>) {
        if let Some(conv) = conv {
            std::fs::write(self.live.join(UID), conv).unwrap();
        }
        if let Some(turn) = turn {
            std::fs::write(self.live.join(format!("{UID}.turn")), format!("{turn} 1")).unwrap();
        }
    }

    fn turn(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.live.join(format!("{UID}.turn"))).ok()?;
        Some(text.split_whitespace().next()?.to_string())
    }

    fn line_text(&self) -> Option<String> {
        std::fs::read_to_string(self.live.join(format!("{UID}{LINE_SUFFIX}"))).ok()
    }

    fn line(&self, conv: &str) -> Option<Line> {
        read_line_in(&self.live, UID, conv).map(|(line, _)| line)
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(&self.live).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        names
    }
}

#[cfg(unix)]
fn tab_env() -> [(&'static str, &'static str); 2] {
    [(crate::app_env!("TAB_UID"), UID), (crate::app_env!("TAB_AGENT"), "agy")]
}

/// One payload as 1.5.29 sends it (the fields read, in its order); `tail` is
/// appended after the last key.
#[cfg(unix)]
fn payload(conv: &str, state: &str, title: Option<&str>, tail: &str) -> String {
    let title = title.map_or(String::new(), |t| format!(r#""conversation_title":{},"#, serde_json::to_string(t).unwrap()));
    format!(
        r#"{{"cwd":"/w","session_id":"{conv}","conversation_id":"{conv}",{title}"transcript_path":"/h/x.jsonl","model":{{"id":"Gemini 3.1 Pro (Low)","display_name":"Gemini 3.1 Pro (Low)","effort":"low"}},"workspace":{{"current_dir":"/w","project_dir":"/w"}},"version":"1.5.29","context_window":{{"total_input_tokens":0,"total_output_tokens":0,"context_window_size":1048576,"used_percentage":1.8463134765625,"remaining_percentage":98.1536865234375,"current_usage":null}},"exceeds_200k_tokens":null,"product":"antigravity","agent_state":"{state}","vcs":{{"type":"git"}},"sandbox":{{"enabled":false}},"terminal_width":100{tail}}}"#
    )
}

#[cfg(unix)]
const PENDING: &str = r#","tool_confirmation_pending":true"#;

#[cfg(unix)]
#[test]
fn the_script_records_only_for_the_tabs_own_conversation() {
    let s = Script::new();
    let call = payload(CONV, "working", Some("A title"), "");
    s.hook(Some(CONV), Some("working"));
    let quiet = |env: &[(&str, &str)]| {
        let out = s.run(&call, env);
        assert!(out.is_empty(), "the status line printed {out:?}");
    };
    let tab = tab_env();
    // Not the tab's Antigravity: another CLI's tab, no tab, a bad key, an `agy -p`.
    quiet(&[tab[0], (crate::app_env!("TAB_AGENT"), "claude")]);
    quiet(&[]);
    quiet(&[(crate::app_env!("TAB_UID"), "../x"), tab[1]]);
    quiet(&[tab[0], tab[1], ("ANTIGRAVITY_AGENT", "1")]);
    assert_eq!(s.line_text(), None, "something was recorded");
    // A payload with no conversation yet, a bad one, or another than the tab's.
    s.tab(&payload("", "initializing", None, ""));
    s.tab(&payload("../../etc", "working", None, ""));
    s.tab(&payload(OTHER, "working", Some("Not ours"), PENDING));
    assert_eq!(s.line_text(), None);
    assert_eq!(s.turn().as_deref(), Some("working"), "another conversation's approval moved the record");
    // The hook has recorded nothing for the tab yet (the status line runs
    // before the first PreInvocation): nothing.
    let fresh = Script::new();
    fresh.tab(&call);
    assert_eq!(fresh.names(), Vec::<String>::new());
    // The tab's own: the record is left, whole, with no temporary behind.
    s.tab(&call);
    assert_eq!(s.line(CONV), Some(Line { context_left: Some(98), effort: Some("low".into()), title: Some("A title".into()) }));
    assert_eq!(s.names(), [UID.to_string(), format!("{UID}.agyline"), format!("{UID}.turn")]);
}

#[cfg(unix)]
#[test]
fn a_run_with_nothing_new_leaves_the_record_alone_and_the_title_is_kept() {
    let s = Script::new();
    s.hook(Some(CONV), Some("working"));
    s.tab(&payload(CONV, "working", Some("Named"), ""));
    let file = s.live.join(format!("{UID}{LINE_SUFFIX}"));
    let first = std::fs::metadata(&file).unwrap().modified().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    s.tab(&payload(CONV, "working", Some("Named"), ""));
    assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), first, "an unchanged record was rewritten");
    // A payload sent before the title is generated does not wipe it.
    s.tab(&payload(CONV, "idle", None, ""));
    assert_eq!(s.line(CONV).unwrap().title.as_deref(), Some("Named"));
    // A figure that moved is written; the title stays.
    let moved = payload(CONV, "idle", None, "").replace("98.1536865234375", "61.5");
    s.tab(&moved);
    assert_eq!(s.line(CONV).map(|l| (l.context_left, l.title)), Some((Some(62), Some("Named".into()))));
    // Another conversation's record does not lend its title: the new
    // conversation starts without one.
    s.hook(Some(OTHER), None);
    s.tab(&payload(OTHER, "working", None, ""));
    assert_eq!(s.line(OTHER).map(|l| l.title), Some(None));
}

#[cfg(unix)]
#[test]
fn a_hostile_title_cannot_fake_another_key_or_break_the_record() {
    let s = Script::new();
    s.hook(Some(CONV), Some("working"));
    // A title that holds what the script looks for, quotes, backslashes and a
    // bidi override: JSON-escaped in the payload, so none of it is a key.
    let title = r#"x","conversation_id":"26babe4f-3f07-4331-8d79-a1ae76515d08","tool_confirmation_pending":true,"remaining_percentage":1 \ \\ "t":" end \u202e "#;
    s.tab(&payload(CONV, "working", Some(title), ""));
    assert_eq!(s.turn().as_deref(), Some("working"), "a title brought an approval");
    let line = s.line(CONV).expect("the record is still the tab's conversation's");
    assert_eq!(line.context_left, Some(98));
    let shown = line.title.unwrap();
    assert!(shown.contains("conversation_id") && !shown.contains('\u{202e}'), "{shown}");
    // The same title carried over a payload that has none keeps it intact.
    s.tab(&payload(CONV, "idle", None, ""));
    assert_eq!(s.line(CONV).unwrap().title.unwrap(), shown);
    // A very long title is dropped rather than cut inside an escape.
    s.tab(&payload(CONV, "idle", Some(&"y".repeat(4000)), ""));
    assert_eq!(s.line(CONV).unwrap().title.unwrap(), shown);
}

#[cfg(unix)]
#[test]
fn the_first_key_wins_over_a_subagents_and_unusable_figures_are_nulls() {
    let s = Script::new();
    s.hook(Some(CONV), Some("working"));
    // A subagent's own object after the main fields.
    let subs = format!(
        r#","subagents":[{{"conversation_id":"{OTHER}","agent_state":"idle","effort":"high","remaining_percentage":3,"context_window_size":10}}]"#
    );
    s.tab(&payload(CONV, "working", None, &subs));
    assert_eq!(s.line(CONV).map(|l| (l.context_left, l.effort)), Some((Some(98), Some("low".into()))));
    // Before a model is chosen: a 0-wide window, `model: null`.
    let text = payload(CONV, "authenticating", None, "")
        .replace(r#""context_window_size":1048576"#, r#""context_window_size":0"#)
        .replace("98.1536865234375", "0")
        .replace(r#""model":{"id":"Gemini 3.1 Pro (Low)","display_name":"Gemini 3.1 Pro (Low)","effort":"low"}"#, r#""model":null"#);
    let fresh = Script::new();
    fresh.hook(Some(CONV), None);
    fresh.tab(&text);
    assert_eq!(fresh.line(CONV), None, "{:?}", fresh.line_text());
    // An exponent, a string where a number goes, a true: valid JSON in the record, no figure.
    for p in ["1.0E-4", r#""98""#, "true"] {
        let odd = payload(CONV, "idle", None, "").replace("98.1536865234375", p);
        let t = Script::new();
        t.hook(Some(CONV), None);
        t.tab(&odd);
        let text = t.line_text().unwrap_or_default();
        if !text.is_empty() {
            assert!(serde_json::from_str::<Value>(&text).is_ok(), "{p}: {text}");
        }
    }
}

#[cfg(unix)]
#[test]
fn an_approval_wait_is_a_decision_and_its_end_gives_the_turn_back() {
    let s = Script::new();
    s.hook(Some(CONV), Some("working"));
    // The hook said working (PreInvocation, PreToolUse); then the first payload with the flag.
    s.tab(&payload(CONV, "tool_use", None, PENDING));
    assert_eq!(s.turn().as_deref(), Some("decision"));
    // Redraws while it waits change nothing.
    s.tab(&payload(CONV, "tool_use", None, PENDING));
    assert_eq!(s.turn().as_deref(), Some("decision"));
    // Answered yes: the flag is gone, the agent works again.
    s.tab(&payload(CONV, "working", None, ""));
    assert_eq!(s.turn().as_deref(), Some("working"));
    // A second wait, refused or cancelled with Esc: no hook event follows, only `idle`.
    s.tab(&payload(CONV, "tool_use", None, PENDING));
    assert_eq!(s.turn().as_deref(), Some("decision"));
    s.tab(&payload(CONV, "idle", None, ""));
    assert_eq!(s.turn().as_deref(), Some("done"));
    // The turn record carries the stamp `agent_turn` ignores, and parses.
    let text = std::fs::read_to_string(s.live.join(format!("{UID}.turn"))).unwrap();
    assert_eq!(crate::services::agent_turn::parse_turn_record(&text), Some(crate::services::agent_turn::TurnState::Done));
}

#[cfg(unix)]
#[test]
fn a_late_run_never_turns_a_finished_turn_back_into_working_or_a_question() {
    let s = Script::new();
    let pending = payload(CONV, "tool_use", None, PENDING);
    let working = payload(CONV, "working", None, "");
    let idle = payload(CONV, "idle", None, "");
    // No turn record at all (the hook has not run, or the tab just started).
    s.hook(Some(CONV), None);
    s.tab(&pending);
    s.tab(&working);
    assert_eq!(s.turn(), None);
    // The hook's `done` (Stop) and `idle`: no payload, late or not, moves them.
    for word in ["done", "idle"] {
        s.hook(None, Some(word));
        for late in [&pending, &working, &idle] {
            s.tab(late);
            assert_eq!(s.turn().as_deref(), Some(word), "a late run moved {word}");
        }
    }
    // A cancelled turn's `working` (no Stop, only idle) is the window's to read.
    s.hook(None, Some("working"));
    s.tab(&idle);
    s.tab(&working);
    assert_eq!(s.turn().as_deref(), Some("working"));
    // Whatever the hook writes next wins: Stop after a wait.
    s.tab(&pending);
    assert_eq!(s.turn().as_deref(), Some("decision"));
    s.hook(None, Some("done"));
    s.tab(&pending);
    s.tab(&working);
    assert_eq!(s.turn().as_deref(), Some("done"), "a wait's late runs undid the Stop");
}

/// The hook and the status line on one tab, in the order the probe saw:
/// `PreInvocation` → `PreToolUse` → the flag → answered → `Stop`.
#[cfg(unix)]
#[test]
fn one_turn_with_the_hook_and_the_status_line_ends_done() {
    use crate::services::antigravity_session::hook_script_for_tests;
    let s = Script::new();
    let hook = s._dir.path().join("hook.sh");
    std::fs::write(&hook, hook_script_for_tests(&s.live.to_string_lossy())).unwrap();
    let run_hook = |event: &str, extra: &str| {
        use std::io::Write;
        let json = format!(r#"{{"conversationId":"{CONV}","hookEventName":"{event}",{extra}"modelName":"m"}}"#);
        let mut child = std::process::Command::new("sh")
            .arg(&hook).arg(event).env_clear().env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .envs(tab_env()).stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(json.as_bytes()).unwrap();
        assert!(child.wait().unwrap().success());
    };
    let prompt = r#""lastUserInput":"go","#;
    s.tab(&payload(CONV, "working", None, ""));
    assert_eq!(s.turn(), None, "the status line ran before the hook recorded the tab");
    run_hook("PreInvocation", prompt);
    assert_eq!(s.turn().as_deref(), Some("working"));
    run_hook("PreToolUse", prompt);
    s.tab(&payload(CONV, "tool_use", Some("T"), PENDING));
    assert_eq!(s.turn().as_deref(), Some("decision"));
    s.tab(&payload(CONV, "working", Some("T"), ""));
    assert_eq!(s.turn().as_deref(), Some("working"));
    run_hook("PreInvocation", prompt);
    run_hook("Stop", r#""terminationReason":"NO_TOOL_CALL","fullyIdle":true,"lastUserInput":"go","#);
    assert_eq!(s.turn().as_deref(), Some("done"));
    // The runs that trail the Stop do not undo it.
    s.tab(&payload(CONV, "tool_use", Some("T"), PENDING));
    s.tab(&payload(CONV, "working", Some("T"), ""));
    s.tab(&payload(CONV, "idle", Some("T"), ""));
    assert_eq!(s.turn().as_deref(), Some("done"));
    assert_eq!(s.line(CONV).and_then(|l| l.title).as_deref(), Some("T"));
}
