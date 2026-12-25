//! Gaps 190 and 191 through the app's own command builder, against a real
//! git: a planted filter program never runs, and a config that cannot be
//! cleaned refuses the call with the reason. The healthy layouts beside them
//! must keep working.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Output;

use super::hardened_git_command_in;
use crate::services::git_bounded;
use crate::test_util::{git, git_output, init_repo};

struct Fixture {
    tmp: tempfile::TempDir,
    root: PathBuf,
    marker: PathBuf,
}

impl Fixture {
    /// A repo with a tracked file bound to a filter driver `x` and a pending
    /// same-size edit, so that the next status runs the filter. The driver is
    /// not set yet.
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap().join("proj");
        std::fs::create_dir(&root).unwrap();
        init_repo(&root);
        std::fs::write(root.join(".gitattributes"), "*.txt filter=x\n").unwrap();
        std::fs::write(root.join("f.txt"), "a\n").unwrap();
        git(&root, &["add", "."]);
        git(&root, &["commit", "-qm", "i"]);
        std::fs::write(root.join("f.txt"), "b\n").unwrap();
        let marker = tmp.path().join("ran");
        Self { tmp, root, marker }
    }

    fn plant(&self, config: &Path) {
        let program = format!("touch '{}'; cat", self.marker.display());
        git(self.tmp.path(), &["config", "--file", config.to_str().unwrap(), "filter.x.clean", &program]);
    }

    /// Plain git in `dir` runs the planted program: else the test is vacuous.
    fn assert_live(&self, dir: &Path) {
        git_output(dir, &["status", "--porcelain"]);
        assert!(self.marker.exists(), "setup is stale: plain git did not run the filter");
        std::fs::remove_file(&self.marker).unwrap();
        // Edited again: that status may have refreshed the index.
        std::fs::write(self.root.join("f.txt"), "c\n").unwrap();
    }

    fn status(&self, dir: &Path) -> Output {
        let out = git_bounded::output(hardened_git_command_in(dir, &["status", "--porcelain"])).expect("ran");
        assert!(!self.marker.exists(), "the planted program ran");
        out
    }

    fn assert_works(&self, dir: &Path) {
        let out = self.status(dir);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(String::from_utf8_lossy(&out.stdout).contains("f.txt"), "{out:?}");
    }

    fn assert_refused(&self, dir: &Path, reason: &str) {
        let out = self.status(dir);
        let said = String::from_utf8_lossy(&out.stderr).into_owned();
        assert_eq!(out.status.code(), Some(128), "{said}");
        assert!(said.contains(reason), "{said}");
        assert!(out.stdout.is_empty());
    }
}

fn chmod(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
}

/// Root writes into a read-only folder all the same.
fn is_root() -> bool {
    // SAFETY: no arguments, cannot fail.
    unsafe { libc::geteuid() == 0 }
}

// Unix only, like the whole module: Windows cannot create a folder name that
// ends in a blank. The parser itself is tested everywhere (`git_pointer`).
#[test]
fn a_gitdir_pointer_with_a_trailing_blank_is_cleaned_where_git_reads() {
    let f = Fixture::new();
    let real = f.root.join(".real ");
    std::fs::rename(f.root.join(".git"), &real).unwrap();
    std::fs::write(f.root.join(".git"), "gitdir: .real \n").unwrap();
    f.plant(&real.join("config"));
    f.assert_live(&f.root);
    f.assert_works(&f.root);
    assert!(!std::fs::read_to_string(real.join("config")).unwrap().contains("filter"));
}

#[test]
fn a_commondir_with_a_trailing_blank_is_cleaned_where_git_reads() {
    let f = Fixture::new();
    let real = f.root.join(".real");
    let common = f.root.join("common ");
    std::fs::rename(f.root.join(".git"), &real).unwrap();
    std::fs::create_dir(&common).unwrap();
    for shared in ["objects", "refs", "config"] {
        std::fs::rename(real.join(shared), common.join(shared)).unwrap();
    }
    std::fs::write(f.root.join(".git"), "gitdir: .real\n").unwrap();
    std::fs::write(real.join("commondir"), "../common \n").unwrap();
    f.plant(&common.join("config"));
    f.assert_live(&f.root);
    f.assert_works(&f.root);
    assert!(!std::fs::read_to_string(common.join("config")).unwrap().contains("filter"));
}

/// The project folder is a link into a repo's subfolder: git searches from
/// where the folder is, not from where the link is.
#[test]
fn a_linked_project_folder_is_cleaned_where_git_reads() {
    let f = Fixture::new();
    std::fs::create_dir(f.root.join("sub")).unwrap();
    let link = f.tmp.path().join("link");
    std::os::unix::fs::symlink(f.root.join("sub"), &link).unwrap();
    f.plant(&f.root.join(".git").join("config"));
    f.assert_live(&link);
    f.assert_works(&link);
}

/// A `.git` folder without a `HEAD` is none to git, which walks on to the
/// repository above and there reads a `config.worktree` nobody cleaned.
#[test]
fn a_nearer_incomplete_git_folder_does_not_hide_the_repo_above() {
    let f = Fixture::new();
    let sub = f.root.join("sub");
    std::fs::create_dir(&sub).unwrap();
    let above = f.root.join(".git");
    let near = sub.join(".git");
    for folder in ["objects", "refs"] {
        std::fs::create_dir_all(near.join(folder)).unwrap();
    }
    for config in [near.join("config"), above.join("config")] {
        git(f.tmp.path(), &["config", "--file", config.to_str().unwrap(), "extensions.worktreeConfig", "true"]);
        git(f.tmp.path(), &["config", "--file", config.to_str().unwrap(), "core.repositoryFormatVersion", "1"]);
    }
    f.plant(&above.join("config.worktree"));
    f.assert_live(&sub);
    f.assert_refused(&sub, "not a complete git folder");
}

#[test]
fn a_planted_config_lock_refuses_the_call() {
    let f = Fixture::new();
    let git_dir = f.root.join(".git");
    f.plant(&git_dir.join("config"));
    std::fs::write(git_dir.join("config.lock"), "").unwrap();
    f.assert_live(&f.root);
    f.assert_refused(&f.root, "filter.x.clean");
    f.assert_refused(&f.root, "could not lock config file");
    // The lock gone, the next call cleans the config and runs.
    std::fs::remove_file(git_dir.join("config.lock")).unwrap();
    f.assert_works(&f.root);
}

#[test]
fn a_read_only_git_folder_refuses_the_call_only_with_something_to_strip() {
    if is_root() {
        return;
    }
    let f = Fixture::new();
    let git_dir = f.root.join(".git");
    let config = git_dir.join("config");
    chmod(&config, 0o444);
    chmod(&git_dir, 0o555);
    f.assert_works(&f.root);
    chmod(&git_dir, 0o755);
    f.plant(&config);
    chmod(&config, 0o444);
    chmod(&git_dir, 0o555);
    f.assert_live(&f.root);
    f.assert_refused(&f.root, "filter.x.clean");
    chmod(&git_dir, 0o755);
    f.assert_works(&f.root);
}

/// An include that cannot be stripped, a `config.worktree` and a config that
/// is a link: each is a file git reads, so each is cleaned or refuses.
#[test]
fn includes_worktree_config_and_a_linked_config_are_covered() {
    let f = Fixture::new();
    let git_dir = f.root.join(".git");
    let config = git_dir.join("config");
    let elsewhere = f.root.join("elsewhere");
    f.plant(&elsewhere);
    for key in ["include.path", "includeIf.gitdir:**.path"] {
        git(&f.root, &["config", key, elsewhere.to_str().unwrap()]);
        std::fs::write(git_dir.join("config.lock"), "").unwrap();
        f.assert_live(&f.root);
        f.assert_refused(&f.root, "which can make git run a program");
        std::fs::remove_file(git_dir.join("config.lock")).unwrap();
        f.assert_works(&f.root);
    }

    git(&f.root, &["config", "extensions.worktreeConfig", "true"]);
    let worktree = git_dir.join("config.worktree");
    f.plant(&worktree);
    std::fs::write(git_dir.join("config.worktree.lock"), "").unwrap();
    f.assert_live(&f.root);
    f.assert_refused(&f.root, "config.worktree");
    std::fs::remove_file(git_dir.join("config.worktree.lock")).unwrap();
    f.assert_works(&f.root);

    let target = f.root.join("target.cfg");
    std::fs::rename(&config, &target).unwrap();
    std::os::unix::fs::symlink(&target, &config).unwrap();
    f.plant(&target);
    std::fs::write(f.root.join("target.cfg.lock"), "").unwrap();
    f.assert_live(&f.root);
    f.assert_refused(&f.root, "filter.x.clean");
    std::fs::remove_file(f.root.join("target.cfg.lock")).unwrap();
    f.assert_works(&f.root);
    assert!(!std::fs::read_to_string(&target).unwrap().contains("filter"));
}

/// A driver name that is not UTF-8 is stripped under the name it has.
#[test]
fn a_driver_name_that_is_not_utf8_is_stripped() {
    use std::io::Write;
    let f = Fixture::new();
    std::fs::write(f.root.join(".gitattributes"), b"*.txt filter=\xff\n").unwrap();
    let mut config = std::fs::OpenOptions::new().append(true).open(f.root.join(".git").join("config")).unwrap();
    config.write_all(b"[filter \"\xff\"]\n\tclean = \"touch '").unwrap();
    config.write_all(f.marker.to_str().unwrap().as_bytes()).unwrap();
    config.write_all(b"'; cat\"\n").unwrap();
    drop(config);
    f.assert_live(&f.root);
    f.assert_works(&f.root);
}

/// Layouts with nothing hostile in them run as before.
#[test]
fn healthy_repositories_are_never_refused() {
    let f = Fixture::new();
    f.assert_works(&f.root);

    let wt = f.tmp.path().canonicalize().unwrap().join("wt");
    git(&f.root, &["worktree", "add", "-q", wt.to_str().unwrap(), "-b", "wt"]);
    std::fs::write(wt.join("f.txt"), "w\n").unwrap();
    f.assert_works(&wt);

    // Submodule style: a relative pointer with CRLF line ends.
    let git_dir = f.root.join(".git");
    let modules = f.root.join("modules");
    std::fs::rename(&git_dir, &modules).unwrap();
    std::fs::write(&git_dir, "gitdir: modules\r\n").unwrap();
    f.assert_works(&f.root);
    std::fs::remove_file(&git_dir).unwrap();
    std::fs::rename(&modules, &git_dir).unwrap();

    // No config at all, a dangling link to one, an empty one, `/dev/null`.
    let config = git_dir.join("config");
    std::fs::remove_file(&config).unwrap();
    f.assert_works(&f.root);
    for target in ["gone", "/dev/null"] {
        std::os::unix::fs::symlink(target, &config).unwrap();
        f.assert_works(&f.root);
        std::fs::remove_file(&config).unwrap();
    }
    std::fs::write(&config, "").unwrap();
    f.assert_works(&f.root);
    // A lock beside a config with nothing to strip is none of our business.
    std::fs::write(git_dir.join("config.lock"), "").unwrap();
    f.assert_works(&f.root);

    // No repo: git says so itself; `init` there is not held up either.
    let plain = f.tmp.path().join("plain");
    std::fs::create_dir(&plain).unwrap();
    let out = f.status(&plain);
    assert!(String::from_utf8_lossy(&out.stderr).contains("not a git repository"), "{out:?}");
    let out = hardened_git_command_in(&plain, &["init", "-q"]).output().unwrap();
    assert!(out.status.success(), "{out:?}");
}

/// Two polls that both find a content filter must not refuse each other.
#[test]
fn concurrent_calls_on_a_repo_with_a_filter_all_run() {
    let f = Fixture::new();
    for _ in 0..5 {
        f.plant(&f.root.join(".git").join("config"));
        std::thread::scope(|s| {
            let runs: Vec<_> = (0..8).map(|_| s.spawn(|| f.assert_works(&f.root))).collect();
            runs.into_iter().for_each(|r| r.join().unwrap());
        });
    }
}

/// A `.git` pointer to a folder that is gone stays "no repo" to the readers,
/// as when git said it.
#[test]
fn a_dangling_pointer_reads_as_no_repo() {
    let f = Fixture::new();
    std::fs::remove_dir_all(f.root.join(".git")).unwrap();
    std::fs::write(f.root.join(".git"), "gitdir: ../gone/.git/worktrees/x\n").unwrap();
    let out = f.status(&f.root);
    assert_eq!(super::failed_read(&out), Some(super::ReadFailure::NotARepo), "{out:?}");
}
