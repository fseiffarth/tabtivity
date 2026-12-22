//! The account's 5-hour and weekly limits for Claude tabs on the saved
//! long-lived token (`claude_token`).
//!
//! `claude -p "/usage"` (`agent_usage`) reads them through the full login
//! only. On a `claude setup-token` token it prints a cost summary without a
//! figure (2.1.355), so once the shared login is over both facts rows would
//! lose the limits while every tab goes on working. Claude still gets them
//! with each answer and hands them to its status-line command
//! (`rate_limits.five_hour` / `.seven_day`: `used_percentage`, `resets_at`),
//! on the token too; none before the session's first answer, none on an API
//! key. No hook payload and no transcript record carries them.
//!
//! So a tab that is given the token also gets a status-line command of ours,
//! `--settings '{"statusLine": …}'` on its argv ([`inject_launch`]): no
//! settings file is changed, and a tab on the shared login is left alone. The
//! script (`claude_limits/line.sh`) notes the figures beside the tab's session
//! record and then runs the status line the scope home's `settings.json`
//! names, on the same payload; with none it prints nothing and Claude draws no
//! line. The user's command is read at the launch: one set with `/statusline`
//! meanwhile shows when the tab is opened again. A project that brings a
//! status line of its own keeps it, unrecorded, since the flag would hide it.
//!
//! The figures are the account's, so a scope's sessions share one record
//! ([`SHARED_RECORD`]) and a tab with no answer yet shows them too.
//! `agent_transcript` puts them into the tab's `TranscriptUsage`, which both
//! facts rows fall back to when the usage panel has none. The record is
//! agent-writable: checked in [`parse`], only ever displayed, and never an
//! input to `agent_usage` (which the resets and warm-ups go by).
//!
//! Unix only: a Windows tab has no script here yet. AppHandle-free.
#![cfg_attr(windows, allow(dead_code))]

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde_json::{json, Value};

use crate::services::agent_session::{live_sessions_dir, project_live_sessions_dir};
use crate::services::agent_transcript::{TranscriptUsage, UsageWindow};
use crate::services::home_io::{read_record, HomeFile};
use crate::storage;

/// Suffix of what one session last said, beside its session record.
pub const LIMITS_SUFFIX: &str = ".limits";
/// What the scope's sessions last said.
const SHARED_RECORD: &str = "claude.limits";
/// A record older than this is not shown: the weekly figure has moved on.
const MAX_AGE: Duration = Duration::from_secs(24 * 60 * 60);
const SCRIPT_NAME: &str = concat!(crate::app_slug!(), "_claude_line.sh");
const TEMPLATE: &str = include_str!("claude_limits/line.sh");
const KEY: &str = "statusLine";
/// The largest settings file read, and the longest user command taken over.
const SETTINGS_CAP: u64 = 1024 * 1024;
const MAX_COMMAND: usize = 4096;

fn script_path() -> PathBuf {
    storage::state_dir().join("hooks").join(SCRIPT_NAME)
}

fn script_in(live_dir: &str) -> String {
    TEMPLATE
        .replace("@DISPLAY@", crate::brand::DISPLAY)
        .replace("@ENV@", concat!(crate::app_upper!(), "_"))
        .replace("@LIVE_DIR@", &crate::quote::posix(live_dir))
        .replace("@LIVE_SLICE@", &crate::services::hook_shell::live_slice_sh())
}

/// Write the script beside the hook's. Idempotent; part of
/// `agent_session::install_session_start_hook`.
pub fn write_script() -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = script_path();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let body = script_in(&live_sessions_dir().to_string_lossy());
        if std::fs::read(&path).ok().as_deref() != Some(body.as_bytes()) {
            std::fs::write(&path, body)?;
        }
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))?;
    }
    Ok(())
}

/// `claude_token::inject_launch`, and for a spawn that got the token the
/// status line that notes its limits. `home` is the scope home it runs in.
pub(crate) fn inject_launch(opts: &mut crate::terminal::PtyOptions, home: &Path) -> bool {
    let on_token = crate::services::claude_token::inject_launch(opts);
    if on_token && cfg!(unix) && script_path().is_file() {
        let user = HomeFile::open_existing(home, ".claude/settings.json").and_then(|file| file.read_capped(SETTINGS_CAP));
        add_settings(&mut opts.args, user.as_deref(), project_has_line(Path::new(&opts.cwd)), &script_path());
    }
    on_token
}

/// Whether the project's own Claude settings name a status line.
fn project_has_line(cwd: &Path) -> bool {
    ["settings.json", "settings.local.json"].iter().any(|name| {
        crate::services::home_io::read_record_capped(&cwd.join(".claude").join(name), SETTINGS_CAP)
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .is_some_and(|settings| settings.get(KEY).is_some())
    })
}

/// Put `--settings` with our status line on `args`, over the one `user` (the
/// home's `settings.json`) names. Nothing for a tab with a `--settings` of its
/// own, a project with its own line, or a user's line that cannot be handed
/// over: that one is then left to Claude.
fn add_settings(args: &mut Vec<String>, user: Option<&[u8]>, project_line: bool, script: &Path) {
    if project_line || args.iter().any(|a| a == "--settings" || a.starts_with("--settings=")) {
        return;
    }
    let user = user.and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok()).and_then(|settings| settings.get(KEY).cloned());
    let Some(line) = entry(user, script) else { return };
    let at = args.iter().position(|a| a == "--").unwrap_or(args.len());
    args.splice(at..at, ["--settings".to_string(), json!({ KEY: line }).to_string()]);
}

/// Our `statusLine` value: the user's with the command wrapped (its padding
/// and refresh interval stay), or a silent one.
fn entry(user: Option<Value>, script: &Path) -> Option<Value> {
    let script = crate::quote::posix(&script.to_string_lossy());
    let Some(mut line) = user else {
        return Some(json!({ "type": "command", "command": script }));
    };
    let command = line.get("command")?.as_str()?;
    if line.get("type").and_then(Value::as_str) != Some("command") || command.trim().is_empty() || command.len() > MAX_COMMAND || command.contains('\0') {
        return None;
    }
    let wrapped = format!("{script} {}", crate::quote::posix(command));
    line["command"] = Value::String(wrapped);
    Some(line)
}

/// The 5-hour and the weekly window of a record. Agent-writable, so each
/// figure is checked; `None` when neither says anything.
fn parse(text: &str) -> Option<(Option<UsageWindow>, Option<UsageWindow>)> {
    let fields: Vec<&str> = text.split_whitespace().collect();
    let [session, session_reset, week, week_reset] = fields[..] else { return None };
    let window = |used: &str, reset: &str| {
        let used = used.parse::<f64>().ok().filter(|used| used.is_finite() && *used >= 0.0)?;
        // Whole seconds of this century, or no reset.
        let resets_at = reset.parse::<f64>().ok().filter(|at| (0.0..4_102_444_800.0).contains(at)).map(|at| at as u64);
        Some(UsageWindow { used: used.min(100.0).round() as u8, resets_at })
    };
    let read = (window(session, session_reset), window(week, week_reset));
    (read.0.is_some() || read.1.is_some()).then_some(read)
}

/// The scope's limits as its sessions last said them.
pub(crate) struct Limits {
    session: Option<UsageWindow>,
    week: Option<UsageWindow>,
    /// Part of the transcript's version: figures that moved alone are a change.
    tag: String,
}

/// The newer of the records in `dirs`, unless it is too old at `now`.
fn read_in(dirs: &[PathBuf], now: SystemTime) -> Option<Limits> {
    let (_, text) = dirs
        .iter()
        .filter_map(|dir| {
            let path = dir.join(SHARED_RECORD);
            let at = std::fs::symlink_metadata(&path).ok()?.modified().ok()?;
            now.duration_since(at).map_or(true, |age| age < MAX_AGE).then_some(())?;
            Some((at, read_record(&path)?))
        })
        .max_by_key(|(at, _)| *at)?;
    let (session, week) = parse(&text)?;
    Some(Limits { session, week, tag: format!(":limits-{}", &crate::digest::sha256_hex(text.trim().as_bytes())[..12]) })
}

/// The limits the project's (or root's) Claude sessions last recorded: in its
/// slice from inside a fence, in the shared folder elsewhere.
pub(crate) fn recorded(project_id: Option<&str>) -> Option<Limits> {
    let scope = crate::services::agent_home::scope_of(project_id);
    read_in(&[live_sessions_dir(), project_live_sessions_dir(&scope)], SystemTime::now())
}

/// The version to ask a transcript with, out of the caller's: without the
/// limits' part while that still names `limits`, none once they moved.
pub(crate) fn asked<'a>(version: Option<&'a str>, limits: Option<&Limits>) -> Option<&'a str> {
    version?.strip_suffix(limits.map_or("", |limits| limits.tag.as_str()))
}

/// Put `limits` into a read of the tab's own conversation.
pub(crate) fn apply(read: &mut crate::services::agent_transcript::AgentTranscript, limits: Option<Limits>) {
    let Some(limits) = limits else { return };
    if let Some(version) = read.version.as_mut() {
        version.push_str(&limits.tag);
    }
    if read.available && !read.unchanged {
        let usage = read.usage.get_or_insert_with(TranscriptUsage::default);
        usage.session = limits.session;
        usage.week = limits.week;
    }
}

#[cfg(test)]
mod tests;
