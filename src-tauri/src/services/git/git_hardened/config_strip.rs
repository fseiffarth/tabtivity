//! The repo-config cleaner of the hardened git runner: strips the
//! [`CONFIG_DENYLIST`](super::CONFIG_DENYLIST) keys from every repo-scope
//! config file git will read, and **says so when it could not** (gap 191). A
//! planted `config.lock`, a read-only `.git` or a config git cannot list used
//! to leave the programs live; now the call is refused with the reason.
//!
//! What git reads at repo scope, and how each is covered:
//! - `config` and `config.worktree` of the git dir and of the common dir, as
//!   [`git_pointer::locate`](crate::services::git_pointer::locate) finds them;
//! - a config file that is a link: `git config --file` follows it, reading and
//!   writing, so the file git reads is the file cleaned;
//! - files pulled in by `include.path` / `includeIf.*.path`: never read, the
//!   directive itself is denylisted.
//!
//! The verdict comes from listing the file again after the strip, never from
//! the strip's own exit code. Left open: a program that rewrites the file
//! between that listing and git's own read.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use app_core::sync::LockExt;

use super::{is_denylisted_config_key, is_shared_program_key};
use crate::services::git_bounded::{self, Opts, RunError};
use crate::services::git_pointer::Repo;

/// How often a strip is tried before the call is refused: another git writing
/// the same config at that moment holds its lock for some milliseconds.
const TRIES: u64 = 4;
const RETRY: Duration = Duration::from_millis(50);

/// One strip at a time in this process: two polls of a repo with a content
/// filter (Git LFS) would otherwise fail on each other's lock.
static STRIPPING: Mutex<()> = Mutex::new(());

/// Every repo-scope config file git reads for `repo`. A linked worktree has
/// its own `config.worktree` and shares the common dir's `config`; both names
/// are looked at in both folders.
fn config_files(repo: &Repo) -> Vec<PathBuf> {
    let mut dirs = vec![&repo.git_dir];
    if repo.common != repo.git_dir {
        dirs.push(&repo.common);
    }
    dirs.iter().flat_map(|d| [d.join("config"), d.join("config.worktree")]).collect()
}

/// Strip `repo`'s config files. `Err` says why git must not run: a file could
/// not be listed, a denylisted key is still there, or (`shared`, a project
/// shared through a hosted server's hub) any other key names a program.
pub(super) fn strip_repo_config(repo: &Repo, shared: bool) -> Result<(), String> {
    for config in config_files(repo) {
        let keys = strip_file(&config)?;
        if !shared {
            continue;
        }
        if let Some(key) = keys.iter().map(|k| k.to_string_lossy()).find(|k| is_shared_program_key(k)) {
            let path = config.display();
            return Err(format!(
                "{path} sets {key}, which can make git run a program; git is not run in this shared project until it is removed (git config --file {path} --unset-all {key})"
            ));
        }
    }
    Ok(())
}

fn denylisted(keys: &[OsString]) -> Option<&OsString> {
    keys.iter().find(|k| is_denylisted_config_key(&k.to_string_lossy()))
}

/// Strip one file; the keys it still sets.
fn strip_file(config: &Path) -> Result<Vec<OsString>, String> {
    let mut keys = list_keys(config)?;
    let mut why = String::new();
    for attempt in 0..TRIES {
        if denylisted(&keys).is_none() {
            return Ok(keys);
        }
        std::thread::sleep(RETRY * attempt as u32);
        let _one = STRIPPING.lock_ok();
        // Listed again: the call before this one may have cleaned it.
        keys = list_keys(config)?;
        // `--unset-all` drops every line of a key, so the loop ends.
        while let Some(key) = denylisted(&keys).cloned() {
            why = match git_config_file(config, &["--unset-all".into(), key.clone()]) {
                Ok(out) => first_line(&out.stderr),
                Err(e) => e.to_string(),
            };
            keys.retain(|k| *k != key);
        }
        keys = list_keys(config)?;
    }
    let Some(key) = denylisted(&keys) else { return Ok(keys) };
    let (path, key) = (config.display(), key.to_string_lossy());
    let why = if why.is_empty() { "it is set again".to_string() } else { why };
    Err(format!(
        "git was not run: {path} sets {key}, which can make git run a program, and it could not be removed ({why}). Remove that line from the file by hand."
    ))
}

/// The keys one config file sets, listed as plain config: `--file` opens no
/// repo and follows no include. Empty when the file is missing (git reads
/// nothing there either) or there is no git to run at all.
fn list_keys(config: &Path) -> Result<Vec<OsString>, String> {
    let mut why = String::new();
    // Twice: on Windows a file being replaced can be unreadable for a moment.
    for attempt in 0..2 {
        std::thread::sleep(RETRY * attempt);
        match std::fs::metadata(config) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => {
                why = e.to_string();
                continue;
            }
            Ok(_) => {}
        }
        if let Some(what) = git_bounded::special(config) {
            return Err(git_bounded::refusal(config, what));
        }
        match git_config_file(config, &["--name-only", "-z", "--list", "--no-includes"].map(OsString::from)) {
            Ok(out) if out.status.success() => {
                return Ok(out.stdout.split(|b| *b == 0).filter(|k| !k.is_empty()).map(os_string).collect());
            }
            Ok(out) => why = first_line(&out.stderr),
            Err(RunError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => why = e.to_string(),
        }
    }
    Err(format!("git was not run: {} cannot be read as git config ({why})", config.display()))
}

/// `git config --file <config> <args>`, bounded.
fn git_config_file(config: &Path, args: &[OsString]) -> Result<std::process::Output, RunError> {
    // Bare on purpose: `config --file` reads or edits one file as plain
    // config, no repo. This is the cleaner the hardened builder runs.
    let mut cmd: Command = crate::paths::command_no_window("git");
    cmd.args(["config", "--file"]).arg(config).args(args);
    git_bounded::run(&mut cmd, Opts { timeout: Some(git_bounded::READ_TIMEOUT), ..Opts::default() }).map(|ran| ran.output)
}

fn first_line(stderr: &[u8]) -> String {
    String::from_utf8_lossy(stderr).lines().next().unwrap_or_default().trim().to_string()
}

/// A key as git printed it: a driver name need not be UTF-8.
fn os_string(bytes: &[u8]) -> OsString {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStringExt;
        OsString::from_vec(bytes.to_vec())
    }
    #[cfg(not(unix))]
    {
        String::from_utf8_lossy(bytes).into_owned().into()
    }
}
