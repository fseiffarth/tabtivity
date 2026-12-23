//! Re-pointing a repository's linked worktrees after a folder moved, without
//! `git worktree repair`.
//!
//! A linked worktree and its repository name each other by path: the pointer
//! `<worktree>/.git` (`gitdir: <common>/worktrees/<id>`) and the entry's
//! `<common>/worktrees/<id>/gitdir` (`<worktree>/.git`). A renamed folder
//! breaks whichever of the two names it.
//!
//! `git worktree repair` is not used: whatever paths it is given, it walks
//! every entry and writes a `.git` pointer into the folder each one names. The
//! entries are the project's own text, so an unpacked project (or a fenced
//! agent) could have the app put a `.git` into the user's home, and the next
//! plain `git` there would run the project's program. Here a file is written
//! only when the folder an entry names **already** holds a regular `.git` file
//! that points back at that very entry, before or after the move. Everything
//! else is left as it is and said.

use std::path::{Component, Path, PathBuf};

use crate::services::home_io::{HomeDir, HomeFile};

/// The most of a `gitdir` file or a `.git` pointer that is read: one path.
const MAX_LINK_BYTES: u64 = 16 * 1024;
/// The most worktree entries looked at in one repository.
const MAX_ENTRIES: usize = 4096;

/// What one [`relink_moved`] did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Relinked {
    /// Worktrees whose link was re-pointed, in one or both directions.
    pub repaired: usize,
    /// The entries that were left alone, and why.
    pub left: Vec<String>,
}

/// The repository's common git dir, absolute; `None` when `root` is not in a
/// repository.
pub fn git_common_dir(root: &Path) -> Option<PathBuf> {
    let dir = crate::services::git_hardened::stdout(None, root, &["rev-parse", "--git-common-dir"])?;
    if dir.is_empty() {
        return None;
    }
    Some(root.join(dir))
}

/// The folder `old` is now `new`: re-point the worktrees of the repository
/// whose common git dir is `common` (its path now, inside `new` or not). An
/// entry the move did not touch is not followed: nothing of the folder it
/// names is read.
pub fn relink_moved(common: &Path, old: &Path, new: &Path) -> Relinked {
    let mut report = Relinked::default();
    let (Ok(common), Ok(new_real)) = (common.canonicalize(), new.canonicalize()) else {
        report.left.push("worktree links: the moved folder or its git folder could not be found".into());
        return report;
    };
    let Some(entries) = HomeDir::open_existing(&common, "worktrees") else {
        if std::fs::symlink_metadata(common.join("worktrees")).is_ok() {
            report.left.push("worktree links: the git folder's `worktrees` is not a plain folder".into());
        }
        return report;
    };
    let moved = Move { old, new: &new_real, old_parent: old.parent().and_then(|dir| dir.canonicalize().ok()) };
    let common_before = match common.strip_prefix(&new_real) {
        Ok(rest) => old.join(rest),
        Err(_) => common.clone(),
    };
    let ids = entries.names_capped(MAX_ENTRIES + 1);
    if ids.len() > MAX_ENTRIES {
        report.left.push(format!("worktree links: only {MAX_ENTRIES} entries were looked at"));
    }
    for id in ids.iter().take(MAX_ENTRIES) {
        let at = Entry {
            now: common.join("worktrees").join(id),
            before: common_before.join("worktrees").join(id),
            repo_moved: common_before != common,
        };
        let done = match entries.open_subdir(id) {
            Some(entry) => relink_entry(&entry, &at, &moved),
            None => Err("it is not a plain folder".into()),
        };
        match done {
            Ok(true) => report.repaired += 1,
            Ok(false) => {}
            Err(why) => report.left.push(format!("worktree entry {id:?} left alone: {why}")),
        }
    }
    report
}

/// The rename that happened.
struct Move<'a> {
    old: &'a Path,
    /// Every link resolved.
    new: &'a Path,
    old_parent: Option<PathBuf>,
}

impl Move<'_> {
    /// Where `path` is now, when it was in the old folder. git records real
    /// paths and `old` may be spelled through a link, so the folder's parent,
    /// which still exists, is compared resolved.
    fn applied_to(&self, path: &Path) -> Option<PathBuf> {
        let rest = path.strip_prefix(self.old).ok().or_else(|| {
            let (leaf, parent) = (self.old.file_name()?, self.old_parent.as_ref()?);
            let was = path
                .ancestors()
                .filter(|dir| dir.file_name() == Some(leaf))
                .find(|dir| dir.parent().and_then(|up| up.canonicalize().ok()).as_ref() == Some(parent))?;
            path.strip_prefix(was).ok()
        })?;
        Some(self.new.join(rest))
    }
}

/// One `worktrees/<id>` folder.
struct Entry {
    now: PathBuf,
    before: PathBuf,
    repo_moved: bool,
}

/// `Ok(true)` when a link was re-pointed, `Ok(false)` when the move broke
/// nothing here, `Err(why)` when the entry is refused.
fn relink_entry(entry: &HomeDir, at: &Entry, moved: &Move) -> Result<bool, String> {
    let gitdir = entry.file("gitdir").ok_or("its `gitdir` could not be opened")?;
    let (named, gitdir_mode) = read_line(&gitdir).ok_or("its `gitdir` is not a small text file")?;
    let was = lexical(&at.before.join(&named));
    let now = moved.applied_to(&was);
    if now.is_none() && !at.repo_moved {
        return Ok(false);
    }
    let now = now.unwrap_or_else(|| was.clone());
    let (Some(folder_was), Some(folder)) = (was.parent(), now.parent()) else {
        return Err("it names no folder".into());
    };
    if now.file_name() != Some(".git".as_ref()) {
        return Err("it does not name a `.git` file".into());
    }

    // The proof that the folder is this entry's worktree is what the folder
    // itself already holds. Read and, below, written through one handle.
    let pointer = HomeDir::open_existing(folder, "")
        .and_then(|dir| dir.file(".git"))
        .ok_or_else(|| format!("{} is not there", folder.display()))?;
    let foreign = || format!("{} is not a worktree of this repository", folder.display());
    let (line, pointer_mode) = read_line(&pointer).ok_or_else(foreign)?;
    let target = line.strip_prefix("gitdir: ").ok_or_else(foreign)?;
    let target_was = lexical(&folder_was.join(target));
    let points_back = |path: &Path| path.canonicalize().is_ok_and(|path| path == at.now);
    if !moved.applied_to(&target_was).is_some_and(|path| points_back(&path)) && !points_back(&target_was) {
        return Err(foreign());
    }

    let mut changed = false;
    if !points_back(&lexical(&folder.join(target))) {
        let line = format!("gitdir: {}\n", spelled(target, folder, &at.now)?);
        pointer.write_keeping_mode(line.as_bytes(), pointer_mode).map_err(|e| format!("its pointer: {e}"))?;
        changed = true;
    }
    if lexical(&at.now.join(&named)) != now {
        let line = format!("{}\n", spelled(&named, &at.now, &now)?);
        gitdir.write_keeping_mode(line.as_bytes(), gitdir_mode).map_err(|e| format!("its `gitdir`: {e}"))?;
        changed = true;
    }
    Ok(changed)
}

/// The one line of a small regular file, and the file's permission bits.
fn read_line(file: &HomeFile) -> Option<(String, Option<u32>)> {
    let mode = file.metadata()?.mode;
    let text = String::from_utf8(file.read_capped(MAX_LINK_BYTES)?).ok()?;
    let line = text.trim_end_matches(['\n', '\r']);
    let plain = !line.is_empty() && !line.contains(['\n', '\r', '\0']);
    plain.then(|| (line.to_string(), Some(mode)))
}

/// `to` as git writes it: `/`-separated on every OS, without Windows'
/// verbatim prefix, and relative to `from` where the `replaced` text was
/// relative (`worktree.useRelativePaths`).
fn spelled(replaced: &str, from: &Path, to: &Path) -> Result<String, String> {
    let to = crate::paths::without_verbatim_prefix(to.to_path_buf());
    let from = crate::paths::without_verbatim_prefix(from.to_path_buf());
    let path = if Path::new(replaced).is_relative() { relative(&from, &to).unwrap_or(to) } else { to };
    let text = path.to_str().ok_or("its path is not UTF-8 text")?;
    if text.contains(['\n', '\r']) {
        return Err("its path has a line break".into());
    }
    Ok(if cfg!(windows) { text.replace('\\', "/") } else { text.to_string() })
}

/// The way from the folder `from` to `to`; `None` when they share no root.
fn relative(from: &Path, to: &Path) -> Option<PathBuf> {
    let shared = from.components().zip(to.components()).take_while(|(a, b)| a == b).count();
    if shared == 0 {
        return None;
    }
    let up = from.components().skip(shared).map(|_| Component::ParentDir);
    Some(up.chain(to.components().skip(shared)).collect())
}

/// `path` with `.` and `..` folded away without touching the disk.
fn lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            // At the root there is nothing to pop, and `pop` does nothing.
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests;
