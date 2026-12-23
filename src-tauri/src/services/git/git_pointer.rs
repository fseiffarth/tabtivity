//! Which repository git opens for a folder, worked out **exactly as git does**
//! and without running git in it (gap 190).
//!
//! The config cleaner (`git_hardened`), the FIFO check (`git_bounded`) and the
//! fence guard (`git_guard`) all have to look at the files git will read. A
//! reading that differs from git's in one byte makes them look at another
//! folder: `gitdir: .real ` (trailing blank) names `.real `, not `.real`, and
//! the filter programs in there stayed live. So there is one parser, and its
//! rules are git's own (`read_gitfile_gently`, `get_common_dir_noenv`,
//! `is_git_directory` in `setup.c`; checked against git 2.53):
//!
//! - `.git` file: `gitdir: ` (one blank) at byte 0, then the path up to the end
//!   of the file less trailing CR/LF. Blanks, tabs and inner line ends are part
//!   of the path. Relative to the folder holding `.git`, one hop only.
//! - `commondir`: the whole file less trailing CR/LF, relative to the git dir.
//!   Nothing but line ends names the git dir itself; an empty file is an error.
//! - A NUL cuts the path short in git. No path can hold one, so here it is
//!   simply refused.
//! - git walks up from the folder's **physical** path, not through the link it
//!   was named by.
//!
//! Where git would give up on what it found, or would walk on past a `.git`
//! folder that is not a whole one (to a repository above, which nobody
//! looked at), the answer is [`Unresolved`] and git is not run.

use std::path::{Path, PathBuf};

use crate::services::git_bounded::{read_small_regular, refusal, special};

/// The repository git opens for a folder.
#[derive(Debug)]
pub(crate) struct Repo {
    /// The folder holding the `.git` entry.
    pub top: PathBuf,
    pub git_dir: PathBuf,
    /// Where git reads `config`, hooks, refs and objects from: `git_dir`, or
    /// what a linked worktree's `commondir` names. A main `.git`'s `commondir`
    /// is not followed: `git_hardened::pin_common_dir` makes git ignore it.
    pub common: PathBuf,
    /// `git_dir` is a real `.git` directory: not a pointer file, not a link.
    pub main: bool,
}

/// Why there is no answer although a `.git` entry is there.
#[derive(Debug)]
pub(crate) enum Unresolved {
    /// It leads to nothing git can open.
    Broken(String),
    /// A file git reads on the way is a FIFO, socket or device.
    Blocks(String),
}

impl From<Unresolved> for String {
    fn from(why: Unresolved) -> String {
        match why {
            Unresolved::Broken(why) | Unresolved::Blocks(why) => why,
        }
    }
}

/// The repository git opens for a command run in `dir`; `Ok(None)` when no
/// `.git` entry is found.
pub(crate) fn locate(dir: &Path) -> Result<Option<Repo>, Unresolved> {
    let dir = physical(dir);
    for top in dir.ancestors() {
        let dot_git = top.join(".git");
        // Followed, as git's `stat` is; a dangling link, FIFO or device is
        // passed over, as git does.
        let Ok(meta) = std::fs::metadata(&dot_git) else { continue };
        let top = top.to_path_buf();
        if meta.is_dir() {
            let main = std::fs::symlink_metadata(&dot_git).is_ok_and(|m| m.is_dir());
            let common = if main { dot_git.clone() } else { common_dir(&dot_git)? };
            // Not a whole git dir: git would walk on to a repository above.
            if !is_git_dir(&dot_git, &common)? {
                return Err(not_a_repo(format!("{} is not a complete git folder", dot_git.display())));
            }
            return Ok(Some(Repo { top, git_dir: dot_git, common, main }));
        }
        if meta.is_file() {
            let target = read_small_regular(&dot_git)
                .and_then(|bytes| gitfile_target(&bytes))
                .ok_or_else(|| Unresolved::Broken(format!("git was not run: {} is not a valid gitfile", dot_git.display())))?;
            let git_dir = top.join(target); // an absolute target replaces the base
            let named = |what| not_a_repo(format!("{} names {}, which is {what}", dot_git.display(), git_dir.display()));
            if !git_dir.is_dir() {
                return Err(named("not a folder"));
            }
            let common = common_dir(&git_dir)?;
            if !is_git_dir(&git_dir, &common)? {
                return Err(named("not a complete git folder"));
            }
            return Ok(Some(Repo { top, git_dir, common, main: false }));
        }
    }
    Ok(None)
}

/// The phrase is git's own: callers read it as "no repo here"
/// (`git_hardened::read_failure`), as they did when git said it.
fn not_a_repo(why: String) -> Unresolved {
    Unresolved::Broken(format!("not a git repository: {why}"))
}

/// `dir` as git's `getcwd` spells it. Windows keeps the caller's spelling:
/// resolving would turn a mapped drive into a network path.
fn physical(dir: &Path) -> PathBuf {
    if cfg!(windows) {
        let dir = std::path::absolute(dir).unwrap_or_else(|_| dir.to_path_buf());
        return crate::paths::without_verbatim_prefix(dir);
    }
    dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf())
}

/// The path a `.git` pointer file's `bytes` name, not yet joined to its
/// folder; `None` when git would refuse the file. Pure.
pub(crate) fn gitfile_target(bytes: &[u8]) -> Option<PathBuf> {
    let target = without_line_end(bytes).strip_prefix(b"gitdir: ")?;
    (!target.is_empty()).then(|| as_path(target)).flatten()
}

/// The path a `commondir` file's `bytes` name, not yet joined to its git dir
/// (empty: the git dir itself); `None` when git would refuse the file. Pure.
pub(crate) fn commondir_target(bytes: &[u8]) -> Option<PathBuf> {
    (!bytes.is_empty()).then(|| as_path(without_line_end(bytes))).flatten()
}

fn without_line_end(mut bytes: &[u8]) -> &[u8] {
    while let Some(rest) = bytes.strip_suffix(b"\n").or_else(|| bytes.strip_suffix(b"\r")) {
        bytes = rest;
    }
    bytes
}

fn as_path(bytes: &[u8]) -> Option<PathBuf> {
    if bytes.contains(&0) {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        Some(PathBuf::from(std::ffi::OsStr::from_bytes(bytes)))
    }
    #[cfg(not(unix))]
    {
        std::str::from_utf8(bytes).ok().map(PathBuf::from)
    }
}

/// The common dir a git dir reached through a pointer or link has.
fn common_dir(git_dir: &Path) -> Result<PathBuf, Unresolved> {
    let file = git_dir.join("commondir");
    // `lstat`, as git: a dangling link is a file git fails to read.
    if std::fs::symlink_metadata(&file).is_err() {
        return Ok(git_dir.to_path_buf());
    }
    if let Some(what) = special(&file) {
        return Err(Unresolved::Blocks(refusal(&file, what)));
    }
    read_small_regular(&file)
        .and_then(|bytes| commondir_target(&bytes))
        .map(|named| git_dir.join(named))
        .ok_or_else(|| Unresolved::Broken(format!("git was not run: {} cannot be read", file.display())))
}

/// git's `is_git_directory`: a `HEAD` that names a ref or a commit, and
/// `objects` and `refs` folders that can be entered.
fn is_git_dir(git_dir: &Path, common: &Path) -> Result<bool, Unresolved> {
    let enter = |name: &str| std::fs::metadata(common.join(name).join(".")).is_ok();
    Ok(has_head(git_dir)? && enter("objects") && enter("refs"))
}

fn has_head(git_dir: &Path) -> Result<bool, Unresolved> {
    let head = git_dir.join("HEAD");
    if std::fs::read_link(&head).is_ok_and(|to| to.as_os_str().as_encoded_bytes().starts_with(b"refs/")) {
        return Ok(true);
    }
    if let Some(what) = special(&head) {
        return Err(Unresolved::Blocks(refusal(&head, what)));
    }
    Ok(read_small_regular(&head).is_some_and(|text| match text.strip_prefix(b"ref:") {
        Some(name) => name.trim_ascii_start().starts_with(b"refs/"),
        None => text.len() >= 40 && text[..40].iter().all(u8::is_ascii_hexdigit),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_util::git;
    use std::fs;

    #[test]
    fn a_gitfile_is_parsed_byte_for_byte_as_git_does() {
        let named = |bytes: &[u8]| gitfile_target(bytes);
        for text in ["gitdir: .real", "gitdir: .real\n", "gitdir: .real\r\n", "gitdir: .real\r\n\n\r"] {
            assert_eq!(named(text.as_bytes()), Some(PathBuf::from(".real")), "{text:?}");
        }
        // Everything between the prefix and the final line ends is the path.
        assert_eq!(named(b"gitdir: .real \n"), Some(PathBuf::from(".real ")));
        assert_eq!(named(b"gitdir: .real\t\r\n"), Some(PathBuf::from(".real\t")));
        assert_eq!(named(b"gitdir:  .real\n"), Some(PathBuf::from(" .real")));
        assert_eq!(named(b"gitdir: .real\n#c\n"), Some(PathBuf::from(".real\n#c")));
        // Not at byte 0, no blank, no path, a NUL: git refuses or cuts it.
        for bad in [&b"\ngitdir: .real\n"[..], b"x\ngitdir: .real\n", b"gitdir:.real\n", b"gitdir: \n", b"", b"gitdir: .real\0x\n"] {
            assert_eq!(named(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_commondir_is_parsed_byte_for_byte_as_git_does() {
        assert_eq!(commondir_target(b"../..\n"), Some(PathBuf::from("../..")));
        assert_eq!(commondir_target(b"../..\r\n"), Some(PathBuf::from("../..")));
        assert_eq!(commondir_target(b"../c \n"), Some(PathBuf::from("../c ")));
        assert_eq!(commondir_target(b"\n"), Some(PathBuf::new()));
        assert_eq!(commondir_target(b""), None);
        assert_eq!(commondir_target(b"../c\0x\n"), None);
    }

    fn repo() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = physical(tmp.path()).join("repo");
        fs::create_dir_all(root.join("sub")).unwrap();
        git(&root, &["init", "-q"]);
        git(&root, &["-c", "user.name=T", "-c", "user.email=t@example.test", "commit", "-q", "--allow-empty", "-m", "i"]);
        (tmp, root)
    }

    #[test]
    fn healthy_layouts_resolve() {
        let (tmp, root) = repo();
        for from in [root.clone(), root.join("sub")] {
            let found = locate(&from).unwrap().expect("found");
            assert_eq!((found.top, &found.git_dir, found.main), (root.clone(), &root.join(".git"), true));
            assert_eq!(found.common, found.git_dir);
        }
        // Detached.
        git(&root, &["checkout", "-q", "--detach"]);
        assert!(locate(&root).unwrap().is_some());

        // A linked worktree: `commondir` leads back to the main git dir.
        git(&root, &["worktree", "add", "-q", "../wt", "-b", "wt"]);
        let wt = locate(&root.parent().unwrap().join("wt")).unwrap().expect("found");
        assert!(!wt.main);
        assert_eq!(wt.common.canonicalize().unwrap(), root.join(".git").canonicalize().unwrap());

        // Submodule style: a relative pointer, also with CRLF line ends.
        let sub = tmp.path().join("moved");
        fs::create_dir(&sub).unwrap();
        for text in ["gitdir: ../repo/.git\n", "gitdir: ../repo/.git\r\n"] {
            fs::write(sub.join(".git"), text).unwrap();
            let found = locate(&sub).unwrap().expect("found");
            assert_eq!(found.git_dir.canonicalize().unwrap(), root.join(".git").canonicalize().unwrap());
        }

        let plain = tmp.path().join("plain");
        fs::create_dir(&plain).unwrap();
        assert!(locate(&plain).unwrap().is_none());
    }

    #[test]
    fn what_git_cannot_open_is_unresolved_not_nothing() {
        let (_tmp, root) = repo();
        let sub = root.join("sub");
        let broken = |what: &str| match locate(&sub) {
            Err(Unresolved::Broken(why)) => why,
            other => panic!("{what}: {other:?}"),
        };
        fs::write(sub.join(".git"), "gitdir: gone\n").unwrap();
        assert!(broken("a missing target").starts_with("not a git repository"));
        fs::write(sub.join(".git"), "junk\n").unwrap();
        assert!(broken("junk").contains("not a valid gitfile"));
        // Git would walk past a `.git` folder without a `HEAD` to the
        // repository above, which nobody looked at.
        fs::remove_file(sub.join(".git")).unwrap();
        fs::create_dir(sub.join(".git")).unwrap();
        assert!(broken("an empty .git").contains("not a complete git folder"));
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_reached_through_a_link_is_searched_from_where_it_is() {
        let (tmp, root) = repo();
        let link = tmp.path().join("link");
        std::os::unix::fs::symlink(root.join("sub"), &link).unwrap();
        assert_eq!(locate(&link).unwrap().expect("found").top, root);
    }

    #[cfg(unix)]
    #[test]
    fn a_fifo_head_blocks_and_a_fifo_dot_git_is_passed_over() {
        use crate::services::home_io::mkfifo;
        let (_tmp, root) = repo();
        mkfifo(&root.join("sub").join(".git"));
        assert_eq!(locate(&root.join("sub")).unwrap().expect("found").top, root);
        fs::remove_file(root.join(".git").join("HEAD")).unwrap();
        mkfifo(&root.join(".git").join("HEAD"));
        assert!(matches!(locate(&root), Err(Unresolved::Blocks(why)) if why.contains("named pipe")));
    }
}
