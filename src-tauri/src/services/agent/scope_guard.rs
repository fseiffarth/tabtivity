//! The scope guard: on Windows, which has no agent fence, a Claude tab refuses
//! a tool call that names a path outside its project.
//!
//! Every such spawn gets `--settings <file>` with one `PreToolUse` hook that
//! runs `tabtivity --scope-guard <folders file>` ([`run`]) before each tool call. The hook
//! reads the call from stdin and exits 2 with the reason on stderr, which
//! Claude takes as a refusal in every permission mode. The settings are an
//! argument of the launch and live under the state dir, so neither a project's
//! own `.claude/settings.json` nor the scope's home can drop the hook (they also
//! overrule a `disableAllHooks` there, which would switch this one off too:
//! `scripts/verify-cli/claude/scope_guard.py`), and the guard itself refuses a
//! call that names those files.
//!
//! **It is a guard rail, not a boundary.** It sees the paths a call names: the
//! file tools' arguments and the literal paths in a shell command. A program
//! the agent runs (a script that builds a path, a variable) goes unseen, and
//! the process keeps the user's rights. A real fence for Windows is todo #2327.
//!
//! What a call may name: the scope's roots (`agent_fence::roots_for_scope`),
//! the folder the tab starts in, the scope's agent home and the temp folder.
//! Reading and running may also name the system's folders, the folders on the
//! agent's PATH and the usual per-user toolchains. Everything else is refused.
//! A path in a shell command counts only where something of it exists below the
//! drive (`C:\Users` aside), so a sample path in a text is not taken for one.

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

pub const MODE_FLAG: &str = "--scope-guard";
/// The folder under the state dir that holds the folder lists and the launch
/// settings, one pair for each distinct set of folders.
const DIR: &str = "scope-guard";
/// Claude waits this many seconds for the answer.
const TIMEOUT_SECS: u32 = 20;

/// Per-user toolchain folders (below the user's profile) a command may name.
const USER_TOOLS: [&str; 12] = [
    ".cargo",
    ".rustup",
    ".bun",
    ".dotnet",
    ".nuget",
    "scoop",
    ".gitconfig",
    r"AppData\Local\Programs",
    r"AppData\Local\Microsoft\WindowsApps",
    r"AppData\Local\ms-playwright",
    r"AppData\Roaming\npm",
    r"AppData\Roaming\Python",
];

/// The folders a tab may name, each cleaned by [`clean`].
#[derive(Debug, Default, PartialEq, Eq)]
struct Policy {
    allow: Vec<String>,
    read: Vec<String>,
}

/// What the disk says about a path, apart from the rules so they are testable
/// on every OS.
struct Seen {
    /// The path with its links and short names resolved as far as it exists.
    real: String,
    /// The deepest part of the path as asked that exists.
    existing: String,
}

type Look<'a> = &'a dyn Fn(&str) -> Option<Seen>;

/// `C:\a\b` for every spelling of an absolute Windows path a tool or a Git Bash
/// command uses (`C:/a/b`, `/c/a/b`, `\\?\C:\a\b`), `.` and `..` taken out and
/// in lower case, as the disk compares names. A relative one is taken from
/// `cwd`. `None` for anything else (`/usr/bin`, a share).
fn clean(path: &str, cwd: Option<&str>) -> Option<String> {
    let path = path.trim().replace('/', "\\");
    let path = path.strip_prefix(r"\\?\").or_else(|| path.strip_prefix(r"\\.\")).unwrap_or(&path);
    let bytes = path.as_bytes();
    let (drive, rest) = if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        (bytes[0], &path[2..])
    } else if bytes.len() >= 2 && bytes[0] == b'\\' && bytes[1].is_ascii_alphabetic() && (bytes.len() == 2 || bytes[2] == b'\\') {
        (bytes[1], &path[2..])
    } else if path.starts_with('\\') {
        return None;
    } else {
        return clean(&format!("{}\\{path}", cwd?), None);
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            // The disk drops trailing dots and blanks: `Users.` is `Users`.
            name => parts.push(name.trim_end_matches(['.', ' '])),
        }
    }
    Some(format!("{}:\\{}", drive as char, parts.join("\\")).to_lowercase())
}

/// Whether the cleaned `path` is `dir` or lies in it.
fn under(path: &str, dir: &str) -> bool {
    path.strip_prefix(dir).is_some_and(|rest| rest.is_empty() || rest.starts_with('\\') || dir.ends_with('\\'))
}

fn in_any(path: &str, dirs: &[String]) -> bool {
    dirs.iter().any(|dir| under(path, dir))
}

/// How many folders deep a cleaned path is (`c:\` is 0).
fn depth(path: &str) -> usize {
    path.split('\\').skip(1).filter(|part| !part.is_empty()).count()
}

impl Policy {
    /// Whether a call may name this cleaned path. Its resolved form decides
    /// where the disk knows one, so a link out of the project is no way out.
    fn permits(&self, path: &str, write: bool, look: Look) -> bool {
        let real = look(path).map(|seen| seen.real).unwrap_or_else(|| path.to_string());
        in_any(&real, &self.allow) || (!write && in_any(&real, &self.read))
    }

    /// Why this call is refused: the path it names, as it spelled it.
    fn refused(&self, call: &Value, look: Look) -> Result<(), String> {
        let tool = call.get("tool_name").and_then(Value::as_str).ok_or("(no tool name)")?;
        // An MCP server's arguments are its own; the app's servers check them.
        if tool.starts_with("mcp__") {
            return Ok(());
        }
        let cwd = call.get("cwd").and_then(Value::as_str);
        let input = call.get("tool_input").cloned().unwrap_or_default();
        let write = matches!(tool, "Write" | "Edit" | "MultiEdit" | "NotebookEdit");
        for key in ["file_path", "notebook_path", "path"] {
            let Some(path) = input.get(key).and_then(Value::as_str).filter(|path| !path.is_empty()) else { continue };
            // `/tmp/x` and `~/x` are no Windows path: the tool resolves or fails them.
            let named = clean(path, cwd);
            let foreign_share = path.replace('/', "\\").starts_with(r"\\") && named.is_none();
            if foreign_share || named.is_some_and(|named| !self.permits(&named, write, look)) {
                return Err(path.to_string());
            }
        }
        if tool == "Glob" {
            if let Some(pattern) = input.get("pattern").and_then(Value::as_str) {
                self.scan(pattern, cwd, look)?;
            }
        }
        match input.get("command").and_then(Value::as_str) {
            Some(command) => self.scan(command, cwd, look),
            None => Ok(()),
        }
    }

    /// The first literal path in a command that it may not name.
    fn scan(&self, command: &str, cwd: Option<&str>, look: Look) -> Result<(), String> {
        for word in paths_in(command) {
            let Some(named) = clean(&word, cwd) else { continue };
            let Some(seen) = look(&named) else { continue };
            let users_only = depth(&seen.existing) == 1 && seen.existing.ends_with(r"\users") && named != seen.existing;
            if depth(&seen.existing) == 0 || users_only {
                continue;
            }
            if !self.permits(&named, false, look) {
                return Err(word);
            }
        }
        Ok(())
    }
}

/// The literal paths in a shell command: `C:\…`, `C:/…` and `/c/…` where a word
/// begins, and words that climb (`../x`, `a/../../x`). A quoted one runs to its
/// quote, a bare one to the next blank or operator.
fn paths_in(command: &str) -> Vec<String> {
    let chars: Vec<char> = command.chars().collect();
    let slash = |at: usize| matches!(chars.get(at), Some('/' | '\\'));
    let mut found = Vec::new();
    let mut at = 0;
    while at < chars.len() {
        let before = at.checked_sub(1).map(|i| chars[i]);
        let begins = !before.is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '/' | '\\' | '-' | '~' | '}'))
            // `file:///C:/x`
            || (before == Some('/') && chars.get(at + 1) == Some(&':'));
        let letter = chars[at].is_ascii_alphabetic();
        let drive = letter && chars.get(at + 1) == Some(&':') && slash(at + 2) && chars.get(at + 3).is_some();
        let bash_drive = chars[at] == '/' && chars.get(at + 1).is_some_and(char::is_ascii_alphabetic) && slash(at + 2);
        let relative = !drive && !bash_drive && (letter || matches!(chars[at], '.' | '_'));
        if !begins || !(drive || bash_drive || relative) {
            at += 1;
            continue;
        }
        let quote = before.filter(|c| matches!(c, '"' | '\'' | '`'));
        let mut word = String::new();
        let mut end = at;
        while let Some(&c) = chars.get(end) {
            let stop = match quote {
                Some(quote) => c == quote || c == '\n',
                // `\ ` is a blank inside a bare Bash word.
                None if c == '\\' && chars.get(end + 1) == Some(&' ') => {
                    word.push(' ');
                    end += 2;
                    continue;
                }
                None => c.is_whitespace() || "\"'`;|&<>(),".contains(c),
            };
            if stop {
                break;
            }
            word.push(c);
            end += 1;
        }
        let climbs = word.replace('\\', "/").split('/').any(|part| part == "..");
        if drive || bash_drive || climbs {
            found.push(word);
            at = end.max(at + 1);
        } else {
            // A quoted text may still hold a path further on.
            at += 1;
        }
    }
    found
}

/// What the disk knows of a cleaned path.
fn look_on_disk(path: &str) -> Option<Seen> {
    let mut head = PathBuf::from(path);
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if let Ok(real) = std::fs::canonicalize(&head) {
            let mut full = real;
            full.extend(tail.iter().rev());
            let real = clean(&full.to_string_lossy(), None).unwrap_or_else(|| full.to_string_lossy().to_lowercase());
            return Some(Seen { real, existing: head.to_string_lossy().into_owned() });
        }
        tail.push(head.file_name()?.to_os_string());
        if !head.pop() {
            return None;
        }
    }
}

/// The answer to one call: `None` lets it run.
fn answer(policy: &Policy, stdin: &str, look: Look) -> Option<String> {
    let app = crate::brand::DISPLAY;
    let Ok(call) = serde_json::from_str::<Value>(stdin) else {
        return Some(format!("{app}: this tool call could not be checked against the project's folders, so it was refused."));
    };
    let path = policy.refused(&call, look).err()?;
    let roots = policy.allow.first().map(String::as_str).unwrap_or("none");
    Some(format!(
        "{app} refused this: {path} is outside this tab's project ({roots}). An agent works only inside its own project. \
         Do not try another way; tell the user. They can open a tab in the project that folder belongs to, or put both projects in one box."
    ))
}

/// The policy a folders file states. A folder that is no Windows path is left
/// out; without a readable file no folder is allowed and every path is refused.
fn policy_from(file: Option<&Path>) -> Policy {
    let lists: Value = file.and_then(|file| std::fs::read(file).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    let dirs = |key: &str| {
        let listed = lists.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        listed
            .filter_map(|dir| clean(dir, None))
            // Both spellings: a root may itself be reached through a link.
            .flat_map(|dir| {
                let real = look_on_disk(&dir).map(|seen| seen.real).filter(|real| *real != dir);
                std::iter::once(dir).chain(real)
            })
            .collect()
    };
    Policy { allow: dirs("allow"), read: dirs("read") }
}

/// The entry point behind `tabtivity --scope-guard`: 0 lets the call run, 2
/// refuses it with the reason on stderr.
pub fn run(args: &[String]) -> i32 {
    let mut stdin = String::new();
    let read = std::io::Read::read_to_string(&mut std::io::stdin(), &mut stdin);
    match answer(&policy_from(args.first().map(Path::new)), if read.is_ok() { &stdin } else { "" }, &look_on_disk) {
        Some(reason) => {
            eprintln!("{reason}");
            2
        }
        None => 0,
    }
}

/// The folders a command may read and run from besides the project's: the
/// system's, the ones on the agent's PATH and the user's toolchains. A PATH
/// entry that holds the user's whole profile is left out.
fn readable(profile: &Path, state_dir: &Path, path: Option<std::ffi::OsString>, system: &[PathBuf]) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = system.to_vec();
    dirs.extend(USER_TOOLS.iter().map(|tool| profile.join(tool)));
    dirs.extend(["bin", "hooks", "agents"].iter().map(|dir| state_dir.join(dir)));
    dirs.extend(path.iter().flat_map(|path| std::env::split_paths(path)).filter(|dir| dir.is_absolute() && !profile.starts_with(dir)));
    let mut seen = std::collections::HashSet::new();
    dirs.retain(|dir| seen.insert(dir.clone()));
    dirs
}

/// The launch settings: one hook for every tool, started without a shell. The
/// folders are in a file of their own, as Claude prints a refusing hook's whole
/// command line. A `disableAllHooks` of the project or the user is overruled.
fn settings(exe: &Path, folders: &Path) -> Value {
    json!({ "disableAllHooks": false, "hooks": { "PreToolUse": [{ "hooks": [
        { "type": "command", "command": exe.to_string_lossy(), "args": [MODE_FLAG, folders.to_string_lossy()], "timeout": TIMEOUT_SECS }
    ] }] } })
}

/// Give a Claude tab on Windows its guard. An error stops the spawn: a tab
/// that should be guarded never starts without it.
pub fn inject_launch(opts: &mut crate::terminal::PtyOptions, roots: &[PathBuf], home: &Path) -> Result<(), String> {
    let cli = Path::new(&opts.cmd).file_stem().map(|stem| stem.to_string_lossy().to_lowercase());
    if !cfg!(windows) || cli.as_deref() != Some("claude") {
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| format!("Scope guard: {e}"))?;
    let state_dir = crate::storage::state_dir();
    let mut allow = roots.to_vec();
    allow.extend([PathBuf::from(&opts.cwd), home.to_path_buf(), std::env::temp_dir()]);
    let system: Vec<PathBuf> =
        ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"].iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
    let read = readable(&crate::paths::home_dir(), &state_dir, crate::paths::agent_launch_path(), &system);
    add_settings(&mut opts.args, &state_dir.join(DIR), &exe, &allow, &read)
}

/// Write the folders and the settings under `dir` and put the settings on `args`.
fn add_settings(args: &mut Vec<String>, dir: &Path, exe: &Path, allow: &[PathBuf], read: &[PathBuf]) -> Result<(), String> {
    // Claude takes one `--settings`: the guard's would drop out or drop the tab's.
    if args.iter().take_while(|arg| *arg != "--").any(|arg| arg == "--settings" || arg.starts_with("--settings=")) {
        return Err("Scope guard: this tab names its own --settings, so its project guard cannot be added. Put those settings in the project's .claude/settings.json instead.".into());
    }
    let lossy = |dirs: &[PathBuf]| dirs.iter().map(|dir| dir.to_string_lossy().into_owned()).collect::<Vec<_>>();
    let folders = write_named(dir, "folders", &json!({ "allow": lossy(allow), "read": lossy(read) }))?;
    let file = write_named(dir, "settings", &settings(exe, &folders))?;
    let at = args.iter().position(|arg| arg == "--").unwrap_or(args.len());
    args.splice(at..at, ["--settings".to_string(), file.to_string_lossy().into_owned()]);
    Ok(())
}

/// Write `value` under `dir`, named by its content: tabs that agree share a
/// file, and none is rewritten under a running tab.
fn write_named(dir: &Path, kind: &str, value: &Value) -> Result<PathBuf, String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| format!("Scope guard: {e}"))?;
    let digest: String = <sha2::Sha256 as sha2::Digest>::digest(&bytes).iter().take(8).map(|byte| format!("{byte:02x}")).collect();
    let file = dir.join(format!("{kind}-{digest}.json"));
    if std::fs::read(&file).ok().as_deref() != Some(&bytes[..]) {
        std::fs::create_dir_all(dir).map_err(|e| format!("Scope guard: {e}"))?;
        crate::storage::write_private_atomic(&file, &bytes)?;
    }
    Ok(file)
}

#[cfg(test)]
mod tests;
