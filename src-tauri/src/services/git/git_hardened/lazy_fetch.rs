//! No hidden fetch from a git call that is not one (gap 192).
//!
//! In a repository that calls itself a partial clone (`extensions.partialClone`,
//! a promisor remote), any command that misses an object fetches it, and that
//! fetch runs the repo's `core.sshCommand`, `core.gitProxy` or
//! `remote.<name>.uploadpack`: a background `git status` starts a program. Two
//! variables stop it: `GIT_NO_LAZY_FETCH`, and for a git that does not know it
//! yet `GIT_ALLOW_PROTOCOL`, the list of transports git may use at all. The
//! config key `protocol.allow` would not do, the repo can set a narrower one.

use std::process::Command;

use super::Hooks;

/// What a call may connect to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Reach {
    /// Asked to fetch from a remote: objects included.
    Fetches,
    /// Talks to a remote, but has its own objects.
    Connects,
    /// A fetch from a file or folder on this computer (a lockstep bundle, a
    /// shared project's hub, `fetch .`).
    LocalFetch,
    /// Everything else.
    Nothing,
}

fn reach<S: AsRef<str>>(args: &[S]) -> Reach {
    match super::subcommand_of(args) {
        Some("fetch") if fetches_locally(args) => Reach::LocalFetch,
        Some("fetch" | "pull" | "clone" | "submodule") => Reach::Fetches,
        Some("push" | "ls-remote" | "remote") => Reach::Connects,
        _ => Reach::Nothing,
    }
}

/// Whether a `fetch` names a path or this very repo as its source.
fn fetches_locally<S: AsRef<str>>(args: &[S]) -> bool {
    args.iter()
        .map(AsRef::as_ref)
        .skip_while(|a| *a != "fetch")
        .skip(1)
        .find(|a| !a.starts_with('-'))
        .is_some_and(|source| source == "." || std::path::Path::new(source).is_absolute())
}

/// Keep `cmd` (built for `args`) from fetching behind the caller's back. A call
/// with the hooks live is left alone: `services::exec_trust` has asked about
/// those same config keys, as it has for a fetch from a remote.
pub(super) fn forbid<S: AsRef<str>>(cmd: &mut Command, args: &[S], hooks: Hooks) {
    let reach = reach(args);
    if hooks == Hooks::Live || reach == Reach::Fetches {
        return;
    }
    cmd.env("GIT_NO_LAZY_FETCH", "1");
    match reach {
        Reach::LocalFetch => cmd.env("GIT_ALLOW_PROTOCOL", "file"),
        // No transport has this name.
        Reach::Nothing => cmd.env("GIT_ALLOW_PROTOCOL", "none"),
        Reach::Connects | Reach::Fetches => cmd,
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_fetch_from_a_remote_may_fetch() {
        let here = std::env::temp_dir().join("x.bundle");
        let here = here.to_str().unwrap();
        for (args, want) in [
            (&["status", "--porcelain"][..], Reach::Nothing),
            (&["-c", "a.b=fetch", "diff", "HEAD"], Reach::Nothing),
            (&["checkout", "fetch"], Reach::Nothing),
            (&["fetch"], Reach::Fetches),
            (&["fetch", "--no-tags", "--", "origin"], Reach::Fetches),
            (&["-c", "a.b=c", "fetch", "--", "team/fork"], Reach::Fetches),
            (&["fetch", ".", "a:refs/heads/b"], Reach::LocalFetch),
            (&["fetch", "--quiet", here, "a:b"], Reach::LocalFetch),
            (&["push", "--", "origin", "main"], Reach::Connects),
            (&["ls-remote", "--", "origin"], Reach::Connects),
            (&[], Reach::Nothing),
        ] {
            assert_eq!(reach(args), want, "{args:?}");
        }
    }

    /// Gap 192. Unix only: the program is a shell script git starts through
    /// `core.sshCommand`; [`only_a_fetch_from_a_remote_may_fetch`] runs everywhere.
    #[cfg(unix)]
    #[test]
    fn a_partial_clone_starts_no_program_for_a_missing_object() {
        use crate::services::git_bounded as bounded;
        use crate::test_util::{git, git_output, init_repo};
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        let marker = tmp.path().join("ran");
        std::fs::create_dir(&repo).unwrap();
        init_repo(&repo);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        git(&repo, &["add", "-A"]);
        git(&repo, &["commit", "-q", "-m", "c"]);
        let program = format!("touch '{}'; false", marker.display());
        let blob = git(&repo, &["rev-parse", "HEAD:a.txt"]);
        let tree = git(&repo, &["rev-parse", "HEAD^{tree}"]);
        for (key, value) in [
            ("core.repositoryformatversion", "1"),
            ("extensions.partialClone", "origin"),
            ("remote.origin.promisor", "true"),
            ("remote.origin.url", "ssh://example.test/x"),
            ("core.sshCommand", program.as_str()),
            ("protocol.ssh.allow", "always"),
        ] {
            git(&repo, &["config", key, value]);
        }
        std::fs::write(repo.join("a.txt"), "two\n").unwrap();
        let drop_object = |oid: &str| std::fs::remove_file(repo.join(".git/objects").join(&oid[..2]).join(&oid[2..])).unwrap();
        let check = |args: &[&str]| {
            git_output(&repo, args);
            assert!(marker.exists(), "the control shows git {args:?} would run it");
            std::fs::remove_file(&marker).unwrap();
            // Each variable alone holds: a git from before the first knows the second.
            for without in ["NEITHER", "GIT_NO_LAZY_FETCH", "GIT_ALLOW_PROTOCOL"] {
                let mut cmd = super::super::hardened_git_command_in(&repo, args);
                cmd.env_remove(without);
                let out = bounded::output(cmd).unwrap();
                assert!(!marker.exists(), "git {args:?} ran it without {without:?}");
                assert!(!out.status.success(), "a missing object is an error, never an empty answer");
            }
        };
        drop_object(&blob);
        check(&["diff", "--numstat", "HEAD"]);
        drop_object(&tree);
        check(&["status", "--porcelain", "--branch"]);
    }
}
