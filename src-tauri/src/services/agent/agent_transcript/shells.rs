//! The shell commands an agent runs: those waiting on their result, and the
//! background ones, which run while some process holds their output file open.

use super::*;
use app_core::sync::LockExt;

/// The shells a transcript says are running: calls still waiting on their
/// result, and background ones that no notification has ended yet — each
/// with the output file its CLI named, by which [`running_outputs`] tells
/// whether it still runs.
#[derive(Debug, Default)]
pub(super) struct ShellCalls {
    pub(super) waiting: Vec<RunningShell>,
    /// The other tool calls still waiting on their result ([`WaitingTool`]).
    pub(super) tools: Vec<WaitingTool>,
    pub(super) background: Vec<(RunningShell, String)>,
    /// Every shell call read, in order ([`AgentTranscript::shells_run`]).
    pub(super) ran: Vec<RunningShell>,
}

/// Each transcript's background shells as last answered: the version, their
/// output files, and which of those still ran. A shell that died with its CLI
/// writes nothing to the transcript, so an unchanged file is answered
/// `unchanged` only while the same ones still run.
type BackgroundSeen = std::collections::HashMap<PathBuf, (String, Vec<String>, std::collections::HashSet<String>)>;
static BACKGROUND_SEEN: std::sync::LazyLock<std::sync::Mutex<BackgroundSeen>> = std::sync::LazyLock::new(Default::default);
/// Transcripts remembered at most; past it the memory starts over, which
/// costs one full read each.
pub(super) const BACKGROUND_SEEN_MAX: usize = 64;

/// Whether `path`'s background shells, at `version`, run as they did when
/// last answered.
pub(super) fn background_unchanged(path: &Path, version: &str) -> bool {
    let seen = BACKGROUND_SEEN.lock_ok();
    let Some((at, outputs, running)) = seen.get(path) else {
        return true;
    };
    if at != version {
        return true;
    }
    let outputs: Vec<&str> = outputs.iter().map(String::as_str).collect();
    running_outputs(&outputs) == *running
}

/// The shells to show: every call still waiting on its result, then the
/// background ones whose output file is still held open — remembered for
/// [`background_unchanged`].
pub(super) fn running_shells(path: &Path, version: &str, calls: ShellCalls) -> Vec<RunningShell> {
    let outputs: Vec<&str> = calls.background.iter().map(|(_, output)| output.as_str()).collect();
    let running = running_outputs(&outputs);
    let mut seen = BACKGROUND_SEEN.lock_ok();
    if outputs.is_empty() {
        seen.remove(path);
    } else {
        if seen.len() >= BACKGROUND_SEEN_MAX && !seen.contains_key(path) {
            seen.clear();
        }
        seen.insert(path.to_path_buf(), (version.to_string(), outputs.iter().map(|o| o.to_string()).collect(), running.clone()));
    }
    drop(seen);
    let mut shells = calls.waiting;
    shells.extend(calls.background.into_iter().filter(|(_, output)| running.contains(output)).map(|(shell, _)| shell));
    shells
}

/// The newest of `ran` that [`AgentTranscript::shells_run`] carries: at most
/// [`MAX_SHELLS_RUN`], their command lines within [`MAX_SHELLS_RUN_CHARS`]
/// together, oldest first.
pub(super) fn newest_shells(mut ran: Vec<RunningShell>) -> Vec<RunningShell> {
    ran.drain(..ran.len().saturating_sub(MAX_SHELLS_RUN));
    let mut chars = 0;
    let keep = ran
        .iter()
        .rev()
        .take_while(|shell| {
            chars += shell.command.chars().count();
            chars <= MAX_SHELLS_RUN_CHARS
        })
        .count();
    ran.drain(..ran.len() - keep);
    ran
}

/// A Claude `user` record's shell results that went to the background
/// (`toolUseResult.backgroundTaskId`): the call, and the output file the
/// result names — `<…>/<task id>.output`, written to while it runs. The
/// record's `backgroundOutputPath` names it where the CLI writes one;
/// otherwise the result's text does: a POSIX path, or on Windows a drive
/// path (`C:\…\tasks\<id>.output`), which may hold spaces.
pub(super) fn claude_backgrounded(value: &Value) -> Option<(String, String)> {
    let result_meta = value.get("toolUseResult")?;
    // A fixed shape (gap 182): the id is a file name's stem, never a paragraph.
    let task = result_meta.get("backgroundTaskId")?.as_str().filter(|id| steps::call_id_ok(id))?;
    let Some(Value::Array(blocks)) = value.get("message").and_then(|m| m.get("content")) else {
        return None;
    };
    let result = blocks.iter().find(|b| b.get("type").and_then(Value::as_str) == Some("tool_result"))?;
    let call = result.get("tool_use_id")?.as_str()?;
    let name = format!("{task}.output");
    let names_task = |path: &str| path.strip_suffix(&name).is_some_and(|dir| dir.ends_with(['/', '\\']));
    if let Some(path) = result_meta.get("backgroundOutputPath").and_then(Value::as_str).filter(|path| names_task(path)) {
        return Some((call.to_string(), path.to_string()));
    }
    let text = match result.get("content")? {
        Value::String(text) => text.clone(),
        Value::Array(parts) => parts.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n"),
        _ => return None,
    };
    let bytes = text.as_bytes();
    // One pass however many matches the text holds (gap 182): where the word
    // and the last drive path (`X:\` starting a word) before a match began.
    let (mut seen, mut word, mut drive) = (0, 0, None);
    let output = text.match_indices(&name).find_map(|(at, _)| {
        for (i, c) in text[seen..at].char_indices().map(|(i, c)| (seen + i, c)) {
            if c.is_whitespace() {
                word = i + c.len_utf8();
            } else if c.is_ascii_alphabetic() && bytes.get(i + 1) == Some(&b':') && matches!(bytes.get(i + 2), Some(b'\\' | b'/')) && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
                drive = Some(i);
            }
        }
        seen = at;
        let head = &text[..at + name.len()];
        let from = if head[word..].starts_with('/') { word } else { drive? };
        // No longer than a path can be (`PATH_MAX`).
        (names_task(head) && head.len() - from <= 4096).then(|| &head[from..])
    })?;
    Some((call.to_string(), output.to_string()))
}

/// Which of `outputs` some process still holds open — a background shell
/// writes its output file until it exits, and a CLI that quit took its
/// shells with it without a notification. Read off `/proc/<pid>/fd`, whose
/// links name the file as the process sees it — the path its CLI wrote down,
/// inside a fence or a container too. Those links are resolved paths, though:
/// when the path written down runs through a symlink (a symlinked `$TMPDIR`
/// or home), its real path is matched as well. Elsewhere nothing is known to
/// run.
///
/// The pids come from the shared process table (`services::proc_table`, at
/// most a second old) rather than a walk of their own, shells first: the
/// holder of a running shell's output is the Bash tool's wrapper shell, so
/// while the shells still run the look ends there; every other process is
/// still looked at before an output is called closed (a command that
/// `exec`ed out of its shell holds it too). The fds are read live, so only a
/// process the table does not list yet can hold what the look missed — and a
/// read the transcript watch fires on the record that started a shell comes
/// within a second of that start: before an output is called closed, the
/// processes a fresh walk adds are looked at too.
///
/// On Windows there is no `/proc`, but an open handle holds a sharing mode:
/// the shell writing an output keeps it open for writing until it exits
/// ([`outputs_held_for_writing`]).
fn running_outputs(outputs: &[&str]) -> std::collections::HashSet<String> {
    use crate::services::proc_table;
    let mut open = std::collections::HashSet::new();
    if outputs.is_empty() {
        return open;
    }
    if cfg!(windows) {
        return outputs_held_for_writing(outputs);
    }
    if !cfg!(target_os = "linux") {
        return open;
    }
    // Each output under the name it was written down as and, where that runs
    // through a symlink, under its real path too — the one an fd link shows.
    let mut names: Vec<(std::ffi::OsString, &str)> = Vec::new();
    for output in outputs {
        names.push(((*output).into(), *output));
        if let Ok(real) = std::fs::canonicalize(output) {
            if real.as_os_str() != std::ffi::OsStr::new(output) {
                names.push((real.into_os_string(), *output));
            }
        }
    }
    let table = proc_table::snapshot();
    let is_shell = |comm: &str| matches!(comm, "bash" | "sh" | "dash" | "zsh" | "fish" | "ksh" | "mksh");
    let (shells, rest): (Vec<_>, Vec<_>) = table.procs().partition(|p| is_shell(&p.comm));
    if holders_of(shells.into_iter().chain(rest).map(|p| p.pid), &names, outputs.len(), &mut open) {
        return open;
    }
    let fresh = proc_table::snapshot_within(std::time::Duration::ZERO);
    let new = fresh
        .procs()
        .filter(|p| table.get(p.pid).is_none_or(|seen| seen.start != p.start))
        .map(|p| p.pid);
    holders_of(new, &names, outputs.len(), &mut open);
    open
}

/// Which of `outputs` some process holds open for writing, on Windows: an
/// open asking for read access that refuses to share write access fails
/// with a sharing violation exactly while a writer's handle is open — the
/// background shell's, inherited by whatever it runs (measured 2026-12-15 on
/// Windows 11: held while the shell ran, free once it ended or was stopped). A
/// reader's handle (the CLI tailing the output) shares reading and does not
/// count. The paths come from a file the agent writes, so only a regular
/// file on a drive path (`X:\…\<id>.output`) is opened: never a share
/// (`\\host\…`, which would reach the network) or a device.
#[cfg(windows)]
fn outputs_held_for_writing(outputs: &[&str]) -> std::collections::HashSet<String> {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 0x1;
    const FILE_SHARE_DELETE: u32 = 0x4;
    const ERROR_SHARING_VIOLATION: i32 = 32;
    let on_a_drive = |path: &str| {
        let bytes = path.as_bytes();
        bytes.len() > 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/')
    };
    outputs
        .iter()
        .filter(|output| on_a_drive(output) && output.ends_with(".output"))
        .filter(|output| std::fs::symlink_metadata(output).is_ok_and(|meta| meta.is_file()))
        .filter(|output| {
            std::fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_DELETE)
                .open(output)
                .is_err_and(|err| err.raw_os_error() == Some(ERROR_SHARING_VIOLATION))
        })
        .map(|output| output.to_string())
        .collect()
}

#[cfg(not(windows))]
fn outputs_held_for_writing(_outputs: &[&str]) -> std::collections::HashSet<String> {
    std::collections::HashSet::new()
}

/// Add to `open` each output one of `pids` holds open under one of its
/// `names` (an fd link → the output it names); true once all `wanted` are.
fn holders_of(
    pids: impl Iterator<Item = u32>,
    names: &[(std::ffi::OsString, &str)],
    wanted: usize,
    open: &mut std::collections::HashSet<String>,
) -> bool {
    for pid in pids {
        if open.len() == wanted {
            break;
        }
        let Ok(fds) = std::fs::read_dir(format!("/proc/{pid}/fd")) else {
            continue;
        };
        for fd in fds.flatten() {
            if let Ok(target) = std::fs::read_link(fd.path()) {
                if let Some((_, output)) = names.iter().find(|(name, _)| target.as_os_str() == name) {
                    open.insert(output.to_string());
                }
            }
        }
    }
    open.len() == wanted
}
