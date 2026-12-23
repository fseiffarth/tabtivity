//! Gap 189: no local git call enters a nested repository.

use std::path::{Path, PathBuf};

use super::submodules::{guard, CHILD_STATUS_FAILS};
use super::*;
#[cfg(unix)]
use crate::services::git_bounded as bounded;
use crate::test_util::{git, init_repo};

/// `outer`, with a repository in `inner` that its index names as a submodule
/// and a second branch, `side`.
struct Fixture {
    _tmp: tempfile::TempDir,
    outer: PathBuf,
    inner: PathBuf,
}

fn fixture() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let outer = tmp.path().join("outer");
    let inner = outer.join("inner");
    std::fs::create_dir_all(&inner).unwrap();
    init_repo(&outer);
    init_repo(&inner);
    std::fs::write(inner.join("f.txt"), "inner\n").unwrap();
    git(&inner, &["add", "-A"]);
    git(&inner, &["commit", "-q", "-m", "inner"]);
    std::fs::write(outer.join("a.txt"), "one\n").unwrap();
    // `ignore = none` is what makes the plain settings not enough.
    std::fs::write(
        outer.join(".gitmodules"),
        "[submodule \"lib\"]\n\tpath = inner\n\turl = ssh://example.test/x\n\tignore = none\n\tfetchRecurseSubmodules = true\n",
    )
    .unwrap();
    git(&outer, &["add", "-A"]);
    git(&outer, &["commit", "-q", "-m", "outer"]);
    git(&outer, &["checkout", "-q", "-b", "side"]);
    std::fs::write(outer.join("s.txt"), "side\n").unwrap();
    git(&outer, &["add", "s.txt"]);
    git(&outer, &["commit", "-q", "-m", "side"]);
    git(&outer, &["checkout", "-q", "main"]);
    Fixture { _tmp: tmp, outer, inner }
}

fn staged_pointer(outer: &Path) -> String {
    git(outer, &["rev-parse", ":inner"])
}

/// Unix only: the filter is a shell line git runs, and the shape tests below
/// run everywhere.
#[cfg(unix)]
mod programs {
    use super::*;

    impl Fixture {
        fn marker(&self) -> PathBuf {
            self.outer.with_file_name("ran")
        }

        /// The nested repository's config names programs, in every way git
        /// would read there; the outer one asks for recursion everywhere.
        fn hostile(self) -> Self {
            let program = format!("touch '{}'", self.marker().display());
            let filter = format!("{program}; cat");
            git(&self.inner, &["config", "filter.x.clean", &filter]);
            git(&self.inner, &["config", "filter.x.smudge", &filter]);
            git(&self.inner, &["config", "core.sshCommand", &program]);
            git(&self.inner, &["remote", "add", "origin", "ssh://example.test/x"]);
            let info = self.inner.join(".git").join("info");
            std::fs::create_dir_all(&info).unwrap();
            std::fs::write(info.join("attributes"), "* filter=x\n").unwrap();
            git(&self.outer, &["init", "-q", "--bare", "../origin"]);
            git(&self.outer, &["remote", "add", "origin", "../origin"]);
            for (key, value) in [
                ("submodule.lib.active", "true"),
                ("submodule.lib.ignore", "none"),
                ("submodule.recurse", "true"),
                ("status.submoduleSummary", "true"),
                ("diff.submodule", "diff"),
            ] {
                git(&self.outer, &["config", key, value]);
            }
            self
        }

        /// Same size, other time: git must run the filter to compare.
        fn arm(&self) {
            let file = std::fs::File::options().write(true).open(self.inner.join("f.txt")).unwrap();
            file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1)).unwrap();
            let _ = std::fs::remove_file(self.marker());
        }
    }

    fn edit(fx: &Fixture) {
        std::fs::write(fx.outer.join("a.txt"), "edited\n").unwrap();
    }

    fn diverge(fx: &Fixture) {
        edit(fx);
        git(&fx.outer, &["-c", "submodule.recurse=false", "commit", "-q", "-m", "more", "--", "a.txt"]);
    }

    #[test]
    fn no_verb_the_app_runs_enters_a_nested_repository() {
        type Prepare = fn(&Fixture);
        let nothing: Prepare = |_| {};
        // (arguments, hooks live, a plain git enters it, what to do first)
        let cases: &[(&[&str], bool, bool, Prepare)] = &[
            (&["status", "--porcelain", "--branch"], false, true, nothing),
            (&["status", "--porcelain", "--ignored", "--untracked-files=normal"], false, true, nothing),
            (&["diff", "--numstat", "HEAD"], false, true, nothing),
            (&["diff-files", "--raw", "-z", "--no-renames"], false, true, nothing),
            (&["add", "-A"], false, true, edit),
            (&["add", "--", ":(literal)a.txt"], false, false, edit),
            // Nothing staged: git prints a status.
            (&["commit", "-m", "x"], true, true, nothing),
            (&["commit", "-m", "x"], false, true, nothing),
            (&["checkout", "side"], false, true, nothing),
            (&["checkout", "-b", "new"], false, false, nothing),
            (&["merge", "--ff-only", "side"], false, false, nothing),
            (&["merge", "--no-edit", "side"], false, false, diverge),
            (&["merge", "--no-edit", "side"], true, false, diverge),
            (&["stash", "push", "--include-untracked", "-m", "x"], false, false, edit),
            (&["reset", "--hard", "side"], false, false, nothing),
            (&["fetch", "--", "origin"], false, true, nothing),
        ];
        for (args, hooked, enters, prepare) in cases {
            if *enters {
                let fx = fixture().hostile();
                prepare(&fx);
                fx.arm();
                crate::test_util::git_output(&fx.outer, args);
                assert!(fx.marker().exists(), "the control shows git {args:?} would run it");
            }
            let fx = fixture().hostile();
            prepare(&fx);
            fx.arm();
            let cmd = if *hooked { hooked_git_command_in(&fx.outer, args) } else { hardened_git_command_in(&fx.outer, args) };
            let out = bounded::output(cmd).unwrap();
            assert!(!fx.marker().exists(), "git {args:?} (hooks live: {hooked}) ran the nested repository's program");
            let stderr = String::from_utf8_lossy(&out.stderr);
            assert!(out.status.success() || args[0] == "commit", "git {args:?}: {stderr}");
            assert!(!stderr.contains("nested-repository-not-entered"), "stopped only by the last resort: git {args:?}");
        }
    }

    /// The list [`guard`] reads can be out of date by the time git runs.
    #[test]
    fn a_nested_repository_the_list_missed_stops_the_call() {
        let fx = fixture().hostile();
        edit(&fx);
        fx.arm();
        let mut cmd = git_command(&["-c", CHILD_STATUS_FAILS, "add", "-A"], Hooks::Off);
        cmd.current_dir(&fx.outer);
        let out = bounded::output(cmd).unwrap();
        assert!(!out.status.success());
        assert!(!fx.marker().exists());
    }
}

#[test]
fn a_moved_pointer_is_shown_and_staged_and_changes_inside_are_not() {
    let fx = fixture();
    let dir = fx.outer.to_str().unwrap();
    let run = |args: &[&str]| {
        let out = run_git(None, dir, args).unwrap();
        assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    std::fs::write(fx.inner.join("f.txt"), "changed inside\n").unwrap();
    assert_eq!(run(&["status", "--porcelain"]), "");
    git(&fx.inner, &["commit", "-q", "-a", "-m", "moved"]);
    let (old, new) = (staged_pointer(&fx.outer), git(&fx.inner, &["rev-parse", "HEAD"]));
    assert_ne!(old, new);
    std::fs::write(fx.outer.join("a.txt"), "edited\n").unwrap();
    assert_eq!(run(&["status", "--porcelain"]), " M a.txt\n M inner\n");

    run(&["add", "--", ":(literal)a.txt"]);
    assert_eq!(run(&["status", "--porcelain"]), "M  a.txt\n M inner\n", "only what was named");
    run(&["add", "--", ":(literal)inner"]);
    assert_eq!(staged_pointer(&fx.outer), new);
    git(&fx.outer, &["reset", "-q"]);
    run(&["add", "-A"]);
    assert_eq!(run(&["status", "--porcelain"]), "M  a.txt\nM  inner\n");

    // A removed submodule is no repository any more: `add` records it.
    std::fs::remove_dir_all(&fx.inner).unwrap();
    run(&["add", "-A"]);
    assert_eq!(run(&["status", "--porcelain"]), "M  a.txt\nD  inner\n");
}

#[test]
fn the_guard_excludes_or_pins_what_the_index_and_gitmodules_name() {
    let fx = fixture();
    let last_resort = ["-c", CHILD_STATUS_FAILS];
    let guarded = |dir: &Path, args: &[&str], hooks| guard(dir, args, hooks).unwrap();
    assert_eq!(
        guarded(&fx.outer, &["-c", "a.b=c", "add", "-A"], Hooks::Off),
        ["-c", "a.b=c", last_resort[0], last_resort[1], "add", "-A", ":(exclude,literal)inner"]
    );
    assert_eq!(
        guarded(&fx.outer, &["add", "--pathspec-from-file=x"], Hooks::Off),
        [last_resort[0], last_resort[1], "add", "--pathspec-from-file=x"],
        "git takes no pathspec beside the file"
    );
    // The hooks would inherit the last resort.
    let pinned = ["-c", "submodule.lib.ignore=dirty", "commit", "-m", "x"];
    assert_eq!(guarded(&fx.outer, &["commit", "-m", "x"], Hooks::Live), pinned);
    // git falls back to the index's copy of a missing `.gitmodules`.
    std::fs::remove_file(fx.outer.join(".gitmodules")).unwrap();
    assert_eq!(guarded(&fx.outer, &["commit", "-m", "x"], Hooks::Live), pinned);
    // Reads pay for no listing, and a repository without submodules gets no pin.
    assert_eq!(guarded(&fx.outer, &["log", "-1"], Hooks::Off), ["log", "-1"]);
    assert_eq!(guarded(&fx.inner, &["commit", "-m", "x"], Hooks::Off), ["commit", "-m", "x"]);
    // A name `-c` cannot carry: refused, not run without the pin.
    std::fs::write(fx.outer.join(".gitmodules"), "[submodule \"a=b\"]\n\tpath = inner\n").unwrap();
    assert!(guard(&fx.outer, &["commit", "-m", "x"], Hooks::Live).is_err());
}

#[test]
fn verbs_with_a_flag_for_it_carry_the_flag() {
    let flagged = |args: &[&str]| {
        let built = hardened_git_args(args);
        let at = built.iter().position(|a| a == args[0]).unwrap();
        built[at + 1..].to_vec()
    };
    for (args, want) in [
        (&["status", "-z"][..], &["--ignore-submodules=dirty", "-z"][..]),
        // The caller's own later flag wins in git.
        (&["diff-files", "--ignore-submodules=all"], &["--ignore-submodules=dirty", "--ignore-submodules=all"]),
        (&["fetch", "--", "origin"], &["--no-recurse-submodules", "--", "origin"]),
        (&["checkout", "main"], &["-q", "main"]),
        (&["log", "-1"], &["--no-ext-diff", "--no-textconv", "-1"]),
    ] {
        assert_eq!(flagged(args), want);
    }
}
