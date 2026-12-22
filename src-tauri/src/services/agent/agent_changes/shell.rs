//! Which files a Claude shell command names, for the changes recorded around
//! it (`bashEditDiff`). The command and the paths are the agent's own words
//! and the desktop Chat reads them by itself, so both lookups stay linear
//! (threat model gap 187).

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use serde_json::Value;

use super::FileChange;

/// The longest command looked through; a real one is a few KiB. A longer one
/// counts as naming every file: listing another process's edit as the chat's
/// is harmless, while the other answer would let a padded command hide the
/// agent's own edits from the list of what it changed.
const MAX_COMMAND_BYTES: usize = 64 * 1024;
/// The longest path compared with a command (Linux's `PATH_MAX`); a longer one
/// counts as named, as above.
const MAX_PATH_BYTES: usize = 4096;

/// One record's shell changes (a range of the read's changes), the line it is
/// on and the call it is the result of.
pub(super) struct ShellResult {
    changes: Range<usize>,
    line: usize,
    call: Option<String>,
}

impl ShellResult {
    pub(super) fn new(value: &Value, line: usize, changes: Range<usize>) -> Self {
        let call = value
            .pointer("/message/content")
            .and_then(Value::as_array)
            .and_then(|blocks| blocks.iter().find_map(|block| block.get("tool_use_id").and_then(Value::as_str)))
            .map(str::to_string);
        Self { changes, line, call }
    }
}

/// Set [`FileChange::unnamed`] on the shell changes from `kept` on (the ones
/// the answer carries): those their command does not name, or whose command
/// the read starts past.
pub(super) fn mark_unnamed(changes: &mut [FileChange], kept: usize, results: &[ShellResult], lines: &[&str]) {
    let wanted: HashSet<&str> = results.iter().filter(|result| result.changes.end > kept).filter_map(|result| result.call.as_deref()).collect();
    let commands = commands_of(lines, &wanted);
    for result in results.iter().filter(|result| result.changes.end > kept) {
        // The nearest record before the result.
        let command = result.call.as_deref().and_then(|call| {
            let found = commands.get(call)?;
            let before = found.partition_point(|(line, _)| *line < result.line);
            found.get(before.checked_sub(1)?).map(|(_, command)| command.as_str())
        });
        for change in changes[result.changes.start.max(kept)..result.changes.end].iter_mut().filter(|change| change.shell) {
            change.unnamed = command.is_none_or(|command| !names_file(command, &change.path));
        }
    }
}

/// The commands of the `tool_use`s whose id is in `wanted`, by id, each with
/// its line, in order. One pass; only a line naming a wanted id is parsed.
fn commands_of(lines: &[&str], wanted: &HashSet<&str>) -> HashMap<String, Vec<(usize, String)>> {
    let mut commands: HashMap<String, Vec<(usize, String)>> = HashMap::new();
    if wanted.is_empty() {
        return commands;
    }
    for (at, line) in lines.iter().enumerate() {
        if !line.contains("\"tool_use\"") || !ids_in(line).any(|id| wanted.contains(id)) {
            continue;
        }
        let Ok(record) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        for block in record.pointer("/message/content").and_then(Value::as_array).into_iter().flatten() {
            let Some(id) = block.get("id").and_then(Value::as_str).filter(|id| wanted.contains(id)) else {
                continue;
            };
            let Some(command) = block.pointer("/input/command").and_then(Value::as_str) else {
                continue;
            };
            let found = commands.entry(id.to_string()).or_default();
            if found.last().is_none_or(|(line, _)| *line != at) {
                found.push((at, command.to_string()));
            }
        }
    }
    commands
}

/// The string values of a JSON line's `"id"` keys, without parsing it.
fn ids_in(line: &str) -> impl Iterator<Item = &str> {
    line.match_indices("\"id\"").filter_map(|(at, key)| {
        let value = line[at + key.len()..].trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
        value.split_once('"').map(|(id, _)| id)
    })
}

/// Whether `command` names the file at `path`: its name, alone or at the end
/// of a path that fits `path`'s own, or — for a name put together in the
/// command (`f"i18n/{lang}.ts"` over `en`, `de`) or matched by a `*` — its
/// folder with the name's stem as a word, or with a `*` behind it.
pub(super) fn names_file(command: &str, path: &str) -> bool {
    if command.len() > MAX_COMMAND_BYTES || path.len() > MAX_PATH_BYTES {
        return true;
    }
    let (command, path) = (command.replace('\\', "/"), path.replace('\\', "/"));
    let (folders, leaf) = path.rsplit_once('/').unwrap_or(("", &path));
    if leaf.is_empty() {
        return false;
    }
    let word = |c: char| c.is_alphanumeric() || c == '_' || c == '-';
    let in_path = |c: char| word(c) || matches!(c, '.' | '/' | '@' | '~');
    let mut shared = None;
    // Of the run of path characters a match is in: where it starts, its first
    // `/`, and where its leading `../`s end. All only move on with the matches.
    let (mut seen, mut start, mut slash, mut lead) = (0, 0, None, 0);
    let leaf_named = command.match_indices(leaf).any(|(at, _)| {
        for (i, c) in command[seen..at].char_indices() {
            if !in_path(c) {
                (start, slash) = (seen + i + c.len_utf8(), None);
            } else if c == '/' {
                slash.get_or_insert(seen + i);
            }
        }
        seen = at;
        let end = at + leaf.len();
        if command[end..].starts_with(word) {
            return false;
        }
        // `$DIR/en.ts`: what the variable holds is not known, the rest counts.
        let base = match slash {
            Some(slash) if command[..start].ends_with('$') => slash + 1,
            _ => start,
        };
        lead = lead.max(base);
        while let Some(skip) = ["../", "./", "~/", "/"].iter().find(|skip| command[lead..at].starts_with(**skip)) {
            lead += skip.len();
        }
        // `command[lead..end]` is `path`, or its end from a folder on.
        let named = end - lead;
        let shared = shared.get_or_insert_with(|| CommonSuffix::new(&command, &path));
        named <= shared.before(end) && (named == path.len() || path.as_bytes()[path.len() - named - 1] == b'/')
    });
    if leaf_named {
        return true;
    }
    let folder = folders.rsplit('/').next().unwrap_or_default();
    let stem = leaf.split('.').next().unwrap_or_default();
    if folder.is_empty() || stem.is_empty() {
        return false;
    }
    let folder = format!("{folder}/");
    command.contains(&folder)
        && (command.contains(&format!("{folder}*"))
            || command.match_indices(stem).any(|(at, _)| {
                let after = &command[at + stem.len()..];
                // `en.tsx` is another file's whole name, not the stem alone.
                let other = after.strip_prefix('.').is_some_and(|rest| rest.starts_with(word));
                !command[..at].ends_with(word) && !after.starts_with(word) && !other
            }))
}

/// How many bytes before each place in a text are also how `tail` ends: the
/// Z-function of both, reversed, so each comparison is not made anew.
struct CommonSuffix {
    z: Vec<usize>,
}

impl CommonSuffix {
    fn new(text: &str, tail: &str) -> Self {
        // 0xff is in no UTF-8, so a common run stops at the end of `tail`.
        let both: Vec<u8> = tail.bytes().rev().chain([0xff]).chain(text.bytes().rev()).collect();
        let mut z = vec![0; both.len()];
        let (mut left, mut right) = (0, 0);
        for i in 1..both.len() {
            let mut run = if i < right { z[i - left].min(right - i) } else { 0 };
            while i + run < both.len() && both[run] == both[i + run] {
                run += 1;
            }
            z[i] = run;
            if i + run > right {
                (left, right) = (i, i + run);
            }
        }
        Self { z }
    }

    /// For the text's place `end`, which is past its start.
    fn before(&self, end: usize) -> usize {
        self.z[self.z.len() - end]
    }
}
