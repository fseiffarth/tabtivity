//! Antigravity's status-line command: figures and an approval wait the hook
//! cannot see.
//!
//! From 1.5.29 Antigravity runs a `statusLine` command from its
//! `settings.json` on every redraw of its footer, with a JSON payload on stdin
//! (`scripts/verify-cli/antigravity/statusline.py`, probed on 1.5.29 against
//! the stub). With `stack_with_default: true` and a command that prints
//! nothing, every row of the footer stays as it is. Tabtivity registers a
//! silent script of its own there and reads what the payload says that
//! nothing else does:
//!
//! - **Context left** (`context_window.remaining_percentage`, of a window of
//!   `context_window_size`; the size is 0 before a model is chosen, which is no
//!   figure), **effort** (`model.effort`) and the **conversation title**
//!   (`conversation_title`, generated after the first answer): the script
//!   leaves them in `<uid>.agyline`, [`LINE_SUFFIX`]. `google_chat` puts the
//!   first two into the tab's transcript (`TranscriptUsage::context_left`,
//!   `AgentTranscript::effort`), so both facts rows show them, and
//!   `agent_tab_title` hands the third to the automatic tab name.
//! - **An approval wait.** `tool_confirmation_pending: true` (with
//!   `agent_state: "tool_use"`) is set while a tool waits on its approval, a
//!   subagent's too, and gone the moment it is answered or the turn is
//!   cancelled with Esc. The hook has no event for the wait (`PreToolUse`
//!   fires before the prompt, for every tool alike) and none for an Esc. The
//!   script writes the turn word `decision` into `<uid>.turn` only over
//!   `working`, and takes it back only over `decision`: to `done` when the
//!   payload says `idle` (the turn was cancelled, no `Stop` follows), else to
//!   `working`. A finished turn's `done` and a record the hook has not yet
//!   written are never touched, so a late run cannot bring a finished turn back
//!   to working or to a question. The probe's order, which this relies on:
//!   `PreToolUse` (hook) → the first payload with the flag; answered → a
//!   payload without it and `working` → `PostToolUse` → `PreInvocation` →
//!   `Stop` (hook) → `idle`; refused or cancelled → a payload without the flag
//!   and `idle`, no hook event.
//!
//! The script runs in the tab's own environment (`TAB_AGENT`, `TAB_UID`),
//! only for the conversation the hook recorded for the tab (a subagent's or a
//! `/clear`'s new one is ignored until the hook records it), and prints nothing.
//!
//! **Registration** merges one key into the scope home's
//! `.gemini/antigravity-cli/settings.json` (the file Antigravity writes its
//! trusted folders to): a `statusLine` the user set, ours or not, is left as it
//! is unless it is ours; a file that is not plain JSON is left untouched.
//! Gated on [`antigravity_status_line_json`]: an older or unknown release gets
//! none (its payload has no title) and has ours taken out. Probed: a `command`
//! that is no string makes Antigravity exit at start, which is why only a
//! string is ever written, and the command goes through a shell, so the path is
//! quoted like the hook's. The record is agent-writable: every field is read
//! through [`parse_line`], which checks it. AppHandle-free.
//!
//! [`antigravity_status_line_json`]: crate::services::agent_versions::antigravity_status_line_json

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::services::agent_session::{is_uuid_shaped, live_record_dir, live_sessions_dir};
use crate::services::home_io::HomeFile;
use crate::storage;

/// Antigravity's CLI settings in an agent home.
pub(crate) const SETTINGS_FILE: &str = ".gemini/antigravity-cli/settings.json";
/// The settings key of the status-line command.
const KEY: &str = "statusLine";
#[cfg(not(windows))]
const SCRIPT_NAME: &str = concat!(crate::app_slug!(), "_agy_line.sh");
#[cfg(windows)]
const SCRIPT_NAME: &str = concat!(crate::app_slug!(), "_agy_line.ps1");
#[cfg_attr(windows, allow(dead_code))]
const POSIX_TEMPLATE: &str = include_str!("antigravity_line/line.sh");
#[cfg_attr(not(windows), allow(dead_code))]
const POWERSHELL_TEMPLATE: &str = include_str!("antigravity_line/line.ps1");
/// Suffix of the record the script writes beside the tab's session record.
pub const LINE_SUFFIX: &str = ".agyline";
/// The longest title shown (characters), after cleaning.
const MAX_TITLE_CHARS: usize = 120;
/// The longest effort word taken.
const MAX_EFFORT: usize = 24;

fn script_path() -> PathBuf {
    storage::state_dir().join("hooks").join(SCRIPT_NAME)
}

/// The command `settings.json` runs. Antigravity hands it to a shell (probed:
/// a path with a space or a quote fails bare, runs quoted).
fn status_line_command() -> String {
    let path = script_path();
    #[cfg(windows)]
    {
        format!("powershell -NoProfile -ExecutionPolicy Bypass -File \"{}\"", path.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        crate::quote::posix(&path.to_string_lossy())
    }
}

fn fill(template: &str, live_dir: &str, quote: fn(&str) -> String) -> String {
    template
        .replace("@DISPLAY@", crate::brand::DISPLAY)
        .replace("@ENV@", concat!(crate::app_upper!(), "_"))
        .replace("@LIVE_DIR@", &quote(live_dir))
        .replace("@LIVE_SLICE@", &crate::services::hook_shell::live_slice_sh())
}

/// The POSIX script, recording under `live_dir`.
#[cfg_attr(windows, allow(dead_code))]
fn posix_script_in(live_dir: &str) -> String {
    fill(POSIX_TEMPLATE, live_dir, crate::quote::posix)
}

/// The PowerShell twin, for a Windows host.
#[cfg_attr(not(windows), allow(dead_code))]
fn powershell_script_in(live_dir: &str) -> String {
    fill(POWERSHELL_TEMPLATE, live_dir, crate::quote::powershell).replace("\r\n", "\n").replace('\n', "\r\n")
}

/// Write the script beside the hook's. Idempotent; part of
/// `agent_session::install_session_start_hook` (through
/// `antigravity_session::write_script`).
pub fn write_script() -> std::io::Result<()> {
    let path = script_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let live = live_sessions_dir().to_string_lossy().into_owned();
    #[cfg(windows)]
    let body = powershell_script_in(&live);
    #[cfg(not(windows))]
    let body = posix_script_in(&live);
    if std::fs::read(&path).ok().as_deref() != Some(body.as_bytes()) {
        std::fs::write(&path, body)?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mut perm = std::fs::metadata(&path)?.permissions();
        if perm.mode() & 0o777 != 0o755 {
            perm.set_mode(0o755);
            std::fs::set_permissions(&path, perm)?;
        }
    }
    Ok(())
}

/// Whether the host's `agy` sends the payload the record reads, from the
/// version store; at a spawn (`refresh`) a missing or day-old entry is
/// refreshed in the background, otherwise the store is only read.
fn installed_sends_status_line(refresh: bool) -> bool {
    if refresh {
        return crate::services::agent_registry::antigravity_sends_status_line();
    }
    crate::services::agent_versions::antigravity_status_line_json(crate::services::agent_versions::load().get("antigravity"))
}

/// Register the script in one agent home when the installed Antigravity sends
/// the payload, take it out otherwise. Never waits on a probe.
pub fn register_in_home(home: &Path) {
    register_in_home_gated(home, installed_sends_status_line(false));
}

/// [`register_in_home`] at an Antigravity tab's spawn, which also refreshes a
/// stale version entry in the background.
pub fn register_for_spawn(home: &Path) {
    register_in_home_gated(home, installed_sends_status_line(true));
}

fn register_in_home_gated(home: &Path, runs: bool) {
    let Some(file) = HomeFile::open(home, SETTINGS_FILE) else {
        eprintln!("antigravity_line: {SETTINGS_FILE} in {} is not a plain path; skipped", home.display());
        return;
    };
    let command = status_line_command();
    let result = crate::services::agent_hint::merge_json(&file, |root| {
        if runs { add_entry(root, &command) } else { remove_entry(root) }
    });
    if let Err(e) = result {
        eprintln!("antigravity_line: register the status line in {}: {e}", home.display());
    }
}

/// `{"type": "command", "command": "<command>", "stack_with_default": true}`:
/// stacked on the default footer, which the silent script leaves as it is.
fn entry(command: &str) -> Value {
    json!({ "type": "command", "command": command, "stack_with_default": true })
}

/// Whether a `statusLine` value is Tabtivity's: its command runs a script of
/// ours by name, wherever the state dir was (an earlier install's path is
/// replaced). Anything else is the user's.
fn is_ours(value: &Value) -> bool {
    let Some(command) = value.get("command").and_then(Value::as_str) else { return false };
    let command = command.trim_end_matches(['\'', '"']);
    command
        .strip_suffix(SCRIPT_NAME)
        .and_then(|head| head.chars().last())
        .is_some_and(|sep| matches!(sep, '/' | '\\'))
}

/// Make our entry exactly [`entry`] where there is none or it is ours; a
/// `statusLine` of the user's stays. False when nothing changes.
fn add_entry(root: &mut Value, command: &str) -> bool {
    let Some(map) = root.as_object_mut() else { return false };
    let wanted = entry(command);
    match map.get(KEY) {
        None => {}
        Some(current) if is_ours(current) && *current != wanted => {}
        Some(_) => return false,
    }
    map.insert(KEY.to_string(), wanted);
    true
}

fn remove_entry(root: &mut Value) -> bool {
    let Some(map) = root.as_object_mut() else { return false };
    if map.get(KEY).is_some_and(is_ours) {
        map.remove(KEY);
        return true;
    }
    false
}

/// What the script recorded for a conversation, each field checked.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Line {
    /// Percent of the context window left; none while the window's size is 0
    /// (before a model is chosen) or the figure is out of range.
    pub context_left: Option<u8>,
    /// The model's reasoning effort word (`low`, `high`, …).
    pub effort: Option<String>,
    /// The conversation's title, as one clean line.
    pub title: Option<String>,
}

/// The record's text read as the conversation `conversation`'s [`Line`]:
/// `None` when it names another conversation, is no JSON object, or says
/// nothing usable. The file is agent-writable, so every field is validated and
/// nothing in it is ever more than displayed.
pub(crate) fn parse_line(text: &str, conversation: &str) -> Option<Line> {
    let record: Value = serde_json::from_str(text.trim()).ok()?;
    let record = record.as_object()?;
    if record.get("c").and_then(Value::as_str) != Some(conversation) {
        return None;
    }
    let size = record.get("w").and_then(Value::as_u64).unwrap_or(0);
    let context_left = record
        .get("p")
        .and_then(Value::as_f64)
        .filter(|left| size > 0 && left.is_finite() && (0.0..=100.0).contains(left))
        .map(|left| left.round() as u8);
    let effort = record
        .get("e")
        .and_then(Value::as_str)
        .filter(|e| !e.is_empty() && e.len() <= MAX_EFFORT && e.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'))
        .map(str::to_string);
    let title = record.get("t").and_then(Value::as_str).and_then(clean_title);
    let line = Line { context_left, effort, title };
    (line != Line::default()).then_some(line)
}

/// A title as one clean line: control, bidi and zero-width characters turned
/// to spaces, whitespace collapsed, cut at [`MAX_TITLE_CHARS`]. It is model
/// output; it only ever names a tab.
fn clean_title(raw: &str) -> Option<String> {
    let line = crate::services::next_prompt::inert(raw);
    if line.is_empty() {
        return None;
    }
    Some(line.chars().take(MAX_TITLE_CHARS).collect())
}

/// The tab `uid`'s record in `dir`, as conversation `conversation`'s [`Line`],
/// with the text it was read from (what the transcript's version follows).
pub(crate) fn read_line_in(dir: &Path, uid: &str, conversation: &str) -> Option<(Line, String)> {
    if !is_uuid_shaped(uid) || !is_uuid_shaped(conversation) {
        return None;
    }
    let text = crate::services::home_io::read_record(&dir.join(format!("{uid}{LINE_SUFFIX}")))?;
    let line = parse_line(&text, conversation)?;
    Some((line, text))
}

/// The tab `uid`'s record (of the root or the project's slice, wherever its
/// session record is) as `conversation`'s.
pub(crate) fn recorded_line(project_id: Option<&str>, uid: &str, conversation: &str) -> Option<(Line, String)> {
    read_line_in(&live_record_dir(project_id, uid)?, uid, conversation)
}

/// The title of the conversation the Antigravity tab `uid` recorded, for the
/// automatic tab name. `None` while it has none, or the record names another
/// conversation than the tab's.
pub fn tab_title(project_id: Option<&str>, uid: &str) -> Option<String> {
    let (conversation, _) = crate::services::google_chat::recorded_conversation(project_id, uid)?;
    recorded_line(project_id, uid, &conversation)?.0.title
}

#[cfg(test)]
mod tests;
