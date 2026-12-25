//! Keeps the app's local git calls out of nested repositories (gap 189).
//!
//! git looks for changes inside a gitlink by running `git status` *in* the
//! nested repository, which reads that repository's own config: a
//! `filter.<name>.clean` there is a program run on the host. The config
//! sanitizer only cleans the project's own repo, the fence only guards the
//! project's own `.git`, and an agent can make a nested repository at any time.
//! So no call may enter one, whatever is on disk:
//!
//! - `status`/`diff` & co. take `--ignore-submodules=dirty` ([`verb_flags`]): a
//!   moved submodule pointer is still reported, changes inside it are not. A
//!   flag, because a `.gitmodules` with `ignore = none` overrides
//!   `-c diff.ignoreSubmodules`.
//! - `checkout` is quiet: its list of local changes is the part that enters.
//! - `fetch`/`pull` do not recurse; `super::HARDENED_CONFIG` pins the rest of
//!   the recursion settings off.
//! - `add` has no such flag: [`guard`] excludes the nested repositories from it
//!   and [`stage_moved`] stages their pointers without entering them.
//! - `commit` (with nothing staged), `merge` and `stash` have none either:
//!   [`guard`] pins `submodule.<name>.ignore`, which outranks `.gitmodules`.
//! - Whatever slips past the lists ([`guard`] reads the index just before git
//!   does) is caught by [`CHILD_STATUS_FAILS`] where the verb allows it.

use std::path::{Path, PathBuf};
use std::process::Command;

use super::Hooks;
use crate::services::git_bounded as bounded;

/// Options put straight after `verb` on every call, local or on a host. A
/// caller's own later `--ignore-submodules=all` still wins.
pub(super) fn verb_flags(verb: &str) -> &'static [&'static str] {
    match verb {
        "status" | "diff" | "diff-files" | "diff-index" => &["--ignore-submodules=dirty"],
        "fetch" | "pull" => &["--no-recurse-submodules"],
        "checkout" | "switch" => &["-q"],
        _ => &[],
    }
}

/// A value `git status` dies on while reading its config, before it opens a
/// file. The verbs of [`FAILS_CLOSED`] never read the key themselves, but hand
/// their `-c` pairs to the `git status` they start in a nested repository: that
/// one stops there and the call fails, instead of a filter running.
pub(crate) const CHILD_STATUS_FAILS: &str = "status.showUntrackedFiles=nested-repository-not-entered";

/// The verbs that carry [`CHILD_STATUS_FAILS`]. Not `status`, `commit` and
/// `stash` (they read the key), nor `worktree` (it runs `git status` itself).
const FAILS_CLOSED: &[&str] = &["add", "checkout", "switch", "merge", "reset", "restore", "rm"];

/// The verbs [`guard`] looks up the nested repositories for.
const NEEDS_LIST: &[&str] = &["add", "commit", "merge", "stash"];

/// `args` with what keeps a local call in `dir` out of its nested repositories.
/// `Err` when that cannot be told: git must then not run.
///
/// With the hooks live [`CHILD_STATUS_FAILS`] is left out: a hook's own
/// `git status` would inherit it.
pub(super) fn guard<S: AsRef<str>>(dir: &Path, args: &[S], hooks: Hooks) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = args.iter().map(|a| a.as_ref().to_string()).collect();
    let Some(at) = verb_at(&out) else { return Ok(out) };
    let verb = out[at].clone();
    let mut pins: Vec<String> = Vec::new();
    if hooks == Hooks::Off && FAILS_CLOSED.contains(&verb.as_str()) {
        pins.push(CHILD_STATUS_FAILS.to_string());
    }
    if NEEDS_LIST.contains(&verb.as_str()) {
        let nested = nested_repos(dir, &[":/"])?;
        if nested.is_empty() {
            // Nothing to keep out of.
        } else if verb != "add" {
            pins.extend(ignore_pins(dir)?);
        } else if !out.iter().any(|a| a.starts_with("--pathspec-from-file")) {
            // git takes no pathspec beside a pathspec file; such a call has
            // only the pin above.
            for path in &nested {
                let path = std::str::from_utf8(path)
                    .map_err(|_| "git add was not run: a nested repository's path is not UTF-8.".to_string())?;
                out.push(format!(":(exclude,literal){path}"));
            }
        }
    }
    out.splice(at..at, pins.into_iter().flat_map(|kv| ["-c".to_string(), kv]));
    Ok(out)
}

/// Stage the moved pointer of every nested repository `args` (an `add` that has
/// just succeeded) names, which [`guard`] excluded from it. `update-index` reads
/// the nested HEAD itself and starts nothing there. Not part of [`guard`]: a
/// caller may point the built command at an index of its own.
pub(super) fn stage_moved<S: AsRef<str>>(dir: &Path, args: &[S]) -> Result<(), String> {
    let args: Vec<&str> = args.iter().map(AsRef::as_ref).collect();
    let Some(at) = verb_at(&args).filter(|&at| args[at] == "add") else { return Ok(()) };
    let named: Vec<&str> = match args.iter().position(|a| *a == "--") {
        Some(end) => args[end + 1..].to_vec(),
        None => args[at + 1..].iter().copied().filter(|a| !a.starts_with('-')).collect(),
    };
    let nested = nested_repos(dir, if named.is_empty() { &[":/"] } else { &named })?;
    if nested.is_empty() {
        return Ok(());
    }
    let mut cmd = plain(dir, &["update-index", "-z", "--stdin"]);
    let opts = bounded::Opts { stdin: Some(nul_list(&nested)), ..Default::default() };
    let ran = bounded::run(&mut cmd, opts)?;
    if ran.output.status.success() {
        Ok(())
    } else {
        Err(String::from_utf8_lossy(&ran.output.stderr).trim().to_string())
    }
}

/// `paths` as git reads them with `-z --stdin`.
pub(crate) fn nul_list(paths: &[Vec<u8>]) -> Vec<u8> {
    paths.iter().flat_map(|p| p.iter().copied().chain(std::iter::once(0))).collect()
}

/// Where the verb is: behind any leading `-c <key>=<value>` pairs.
fn verb_at<S: AsRef<str>>(args: &[S]) -> Option<usize> {
    let mut at = 0;
    while args.get(at)?.as_ref() == "-c" {
        at += 2;
    }
    (at < args.len()).then_some(at)
}

/// A hardened command in `dir` whose verb cannot enter a nested repository, so
/// it needs no [`guard`]. The caller's `git_command_in` ran the sanitizer.
fn plain<S: AsRef<str>>(dir: &Path, args: &[S]) -> Command {
    let mut cmd = super::git_command(args, Hooks::Off);
    cmd.current_dir(dir);
    super::pin_common_dir(&mut cmd, dir);
    cmd
}

/// The gitlinks under `specs` with a repository in their folder, relative to
/// `dir`. A failed listing is an empty one: the call it is for reads the same
/// index and fails with git's own words. `Err` when git could not run or was
/// stopped.
fn nested_repos(dir: &Path, specs: &[&str]) -> Result<Vec<Vec<u8>>, String> {
    let mut args = vec!["ls-files", "-s", "-z", "--"];
    args.extend(specs);
    let out = bounded::output(plain(dir, &args))?;
    if !out.status.success() {
        return Ok(Vec::new());
    }
    Ok(populated_gitlinks(dir, &out.stdout))
}

/// The gitlinks in an `ls-files -s -z` listing whose folder under `dir` holds a
/// `.git`. One without is no repository: git does not enter it, and an `add`
/// may have to record its removal.
pub(crate) fn populated_gitlinks(dir: &Path, listing: &[u8]) -> Vec<Vec<u8>> {
    let mut found: Vec<Vec<u8>> = listing
        .split(|b| *b == 0)
        .filter(|line| line.starts_with(b"160000 "))
        .filter_map(|line| line.iter().position(|b| *b == b'\t').map(|tab| line[tab + 1..].to_vec()))
        .filter(|path| {
            let folder = dir.join(crate::services::checkpoints::store::rel_path(path));
            std::fs::symlink_metadata(folder.join(".git")).is_ok()
        })
        .collect();
    found.dedup(); // one line per stage of a conflicted entry
    found
}

/// `submodule.<name>.ignore=dirty` for every submodule a `.gitmodules` names:
/// git reads the work tree's, else the index's, else HEAD's, so all three count.
fn ignore_pins(dir: &Path) -> Result<Vec<String>, String> {
    let mut sources: Vec<[String; 2]> = Vec::new();
    let top = bounded::output(plain(dir, &["rev-parse", "--show-toplevel"]))?;
    let top = PathBuf::from(String::from_utf8_lossy(&top.stdout).trim_end_matches(['\r', '\n']));
    let file = top.join(".gitmodules");
    // Regular files only: a pipe would block the listing.
    if file.is_file() {
        sources.push(["--file".into(), crate::paths::display_path(&file)]);
    }
    for blob in [":.gitmodules", "HEAD:.gitmodules"] {
        sources.push(["--blob".into(), blob.into()]);
    }
    let mut names = std::collections::BTreeSet::new();
    for [from, what] in &sources {
        let args = ["config", from, what, "-z", "--name-only", "--get-regexp", r"^submodule\..*\.path$"];
        // Fails when the source is not there or names none.
        let out = bounded::output(plain(dir, &args))?;
        for key in out.stdout.split(|b| *b == 0).filter(|key| !key.is_empty()) {
            let name = std::str::from_utf8(key)
                .ok()
                .and_then(|key| key.strip_prefix("submodule.")?.strip_suffix(".path"))
                // `-c` ends the key at the first `=`.
                .filter(|name| !name.contains('='))
                .ok_or("git was not run: .gitmodules has a submodule name that cannot be passed to git.")?;
            names.insert(name.to_string());
        }
    }
    Ok(names.into_iter().map(|name| format!("submodule.{name}.ignore=dirty")).collect())
}
