//! What the agents' hook scripts and the commands that start them need from
//! the shell: the script's path as one word, and the folder a script records in.

use std::collections::HashMap;

/// Names the scope's slice of `agent_session::live_sessions_dir` to the hook scripts of a
/// tab fenced by Seatbelt. bubblewrap and Docker mount the slice over the
/// shared folder, so a script writing the shared path lands in it; Seatbelt
/// cannot redirect a path and refuses the write. Set by
/// `agent_fence::wrap_pty_options_sandbox_exec` alone, through [`name_live_slice`].
pub(crate) const LIVE_SLICE_ENV: &str = crate::app_env!("LIVE_SLICE");

/// The line after a POSIX hook script's `dir=…` that moves `$dir` into the
/// slice [`LIVE_SLICE_ENV`] names. The folder itself stays a literal: a hook
/// runs under an environment the project can shape, so the variable may only
/// pick a plain name inside it.
pub(crate) fn live_slice_sh() -> String {
    live_slice_sh_from(&format!("${{{LIVE_SLICE_ENV}-}}"))
}

/// [`live_slice_sh`] reading the name from the shell word `value`.
pub(crate) fn live_slice_sh_from(value: &str) -> String {
    format!("case \"{value}\" in \"\"|*[!a-zA-Z0-9_-]*) ;; *) dir=\"$dir/{value}\" ;; esac")
}

/// Put `scope_id`'s slice into a Seatbelt tab's environment.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) fn name_live_slice(env: &mut HashMap<String, String>, scope_id: &str) {
    env.insert(LIVE_SLICE_ENV.to_string(), crate::storage::project_key(scope_id));
}

/// `path` as one word of a POSIX shell command: as it is when a shell reads it
/// as one word, else double-quoted (Codex's config holds the command in a TOML
/// `'…'` literal, which cannot hold a single quote).
#[cfg_attr(windows, allow(dead_code))]
pub(crate) fn hook_shell_word(path: &str) -> String {
    let plain = |c: char| c.is_alphanumeric() || "/._-+:@%,=".contains(c);
    if path.chars().all(plain) {
        return path.to_string();
    }
    let mut word = String::from("\"");
    for c in path.chars() {
        if matches!(c, '"' | '\\' | '$' | '`') {
            word.push('\\');
        }
        word.push(c);
    }
    word.push('"');
    word
}

/// The command earlier builds registered for `cmd`: the bare path, which the
/// shell splits at the space in macOS's `Application Support`. `None` when
/// `cmd` is not a quoted path.
pub(crate) fn unquoted_hook_command(cmd: &str) -> Option<&str> {
    let bare = cmd.strip_prefix('"')?.strip_suffix('"')?;
    (!bare.contains(['"', '\\'])).then_some(bare)
}

/// Quote [`unquoted_hook_command`]'s entries in one event's Claude `hooks`
/// groups. Whether any changed.
pub(crate) fn requote_groups(groups: &mut Vec<serde_json::Value>, cmd: &str) -> bool {
    let Some(bare) = unquoted_hook_command(cmd) else { return false };
    let runs = |hook: &serde_json::Value, c: &str| hook.get("command").and_then(|v| v.as_str()) == Some(c);
    let hooks_of = |g: &serde_json::Value| g.get("hooks").and_then(|h| h.as_array()).cloned().unwrap_or_default();
    // An older build run in between added the bare entry beside ours again.
    if groups.iter().flat_map(hooks_of).any(|h| runs(&h, cmd)) {
        let before = groups.len();
        groups.retain(|g| !matches!(hooks_of(g).as_slice(), [only] if runs(only, bare)));
        return groups.len() != before;
    }
    let mut changed = false;
    for hook in groups.iter_mut().filter_map(|g| g.get_mut("hooks")?.as_array_mut()).flatten() {
        if runs(hook, bare) {
            hook["command"] = serde_json::json!(cmd);
            changed = true;
        }
    }
    changed
}

/// The same for a Codex `config.toml`, `None` when nothing needs it. Codex
/// trusts a hook by a hash over its command: an approval of the bare command,
/// known by exactly its hash, is carried over to the same script quoted. Left
/// as it was, Codex would ask again while the app read the hook as trusted.
pub(crate) fn requote_toml(content: &str, cmd: &str) -> Option<String> {
    use crate::services::agent_session::{codex_event_label, codex_hook_hash, CODEX_HOOK_EVENTS, CODEX_START_MATCHER};
    let bare = unquoted_hook_command(cmd)?;
    let mut out = content.replace(&format!("command = '{bare}'"), &format!("command = '{cmd}'"));
    if out != content {
        for event in CODEX_HOOK_EVENTS {
            let Some((label, _)) = codex_event_label(event) else { continue };
            let matcher = (event == "SessionStart").then_some(CODEX_START_MATCHER);
            let hash = |command: &str| codex_hook_hash(label, matcher, command, Some(10));
            out = out.replace(&hash(bare), &hash(cmd));
        }
    }
    (out != content).then_some(out)
}

/// The `command` Vibe gets for the session hook. Vibe hands it to `/bin/sh` as
/// written (3.1.2: `…/hooks dir/x.sh` ran as `…/hooks`, "not found",
/// `scripts/verify-cli/vibe/resume.py`), so a path a shell would split is
/// quoted: macOS keeps the script under `~/Library/Application Support`. On
/// Windows it is a PowerShell line whose path is quoted already.
pub(crate) fn vibe_shell_command(command: &str) -> String {
    let plain = |c: char| c.is_ascii_alphanumeric() || "/._-+:@%,=".contains(c);
    // [`hook_shell_word`]'s quotes off again, so the entry stays what Vibe has.
    let command = unquoted_hook_command(command).unwrap_or(command);
    if cfg!(windows) || command.starts_with('"') || command.chars().all(plain) {
        command.to_string()
    } else {
        crate::quote::posix(command)
    }
}
