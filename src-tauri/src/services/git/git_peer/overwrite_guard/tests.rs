//! Real-git tests of the moves lockstep makes over files git does not track.

use super::super::{
    deleted_between, mirror_pairing_dest, retry_ff_clearing_identical, FfRetry, HeadRef, SyncStatus,
};
use super::*;
use crate::test_util::{git, git_output};
use std::path::PathBuf;

/// The two-sided shape every case starts from: `main` (checked out, one commit whose
/// `.gitignore` names `ignore`) and `feat`, one commit ahead of it, holding `incoming`.
struct Repo {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    peer: Peer,
    base: String,
    sha: String,
}

/// `None` (and a note) when there is no git to run.
fn repo(ignore: &str, incoming: &[(&str, &str)]) -> Option<Repo> {
    if !super::super::tests::git_available() {
        crate::test_util::skip_or_fail("git", "git not on PATH");
        return None;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path().to_path_buf();
    git(&dir, &["init", "-q", "-b", "main"]);
    for (key, value) in [("user.name", "t"), ("user.email", "t@example.invalid"), ("core.autocrlf", "false")] {
        git(&dir, &["config", key, value]);
    }
    put(&dir, ".gitignore", ignore);
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-qm", "base"]);
    let base = git(&dir, &["rev-parse", "HEAD"]);
    git(&dir, &["checkout", "-q", "-b", "feat"]);
    let sha = commit(&dir, incoming);
    git(&dir, &["checkout", "-q", "main"]);
    let peer = Peer::Local(dir.clone());
    Some(Repo { _tmp: tmp, dir, peer, base, sha })
}

/// Commit `files` on the current branch, ignored or not; the new tip.
fn commit(dir: &Path, files: &[(&str, &str)]) -> String {
    for (rel, text) in files {
        put(dir, rel, text);
    }
    git(dir, &["add", "-f", "-A"]);
    git(dir, &["commit", "-qm", "incoming"]);
    git(dir, &["rev-parse", "HEAD"])
}

fn at(dir: &Path, rel: &str) -> PathBuf {
    rel.split('/').fold(dir.to_path_buf(), |p, part| p.join(part))
}

fn put(dir: &Path, rel: &str, text: &str) {
    let path = at(dir, rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn read(dir: &Path, rel: &str) -> String {
    std::fs::read_to_string(at(dir, rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

fn refusal(out: Result<Output, String>) -> String {
    let out = out.expect("git ran");
    assert!(!out.status.success(), "the move went through");
    String::from_utf8_lossy(&out.stderr).to_string()
}

fn landed(out: Result<Output, String>) {
    let out = out.expect("git ran");
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
}

/// The losses filed for a project of this test's own, and the file gone again.
fn losses(project_id: &str) -> Vec<local_loss::LocalLoss> {
    let found = local_loss::load(project_id);
    if let Some(parent) = local_loss::log_path(project_id).parent() {
        let _ = std::fs::remove_dir_all(parent);
    }
    found
}

fn project(name: &str) -> String {
    format!("overwrite-guard-{name}-{}", std::process::id())
}

#[test]
fn a_fast_forward_never_replaces_an_ignored_file() {
    let Some(r) = repo(".env\n", &[(".env", "HOST\n"), ("new.txt", "n\n")]) else { return };
    put(&r.dir, ".env", "LOCAL\n");

    let stderr = refusal(fast_forward(&r.peer, &r.sha));
    let blockers = parse_untracked_overwrite_paths(&stderr);
    assert_eq!(blockers, [".env"]);
    assert!(matches!(
        retry_ff_clearing_identical(&r.peer, &r.sha, &stderr, &HashSet::new()),
        FfRetry::Refused
    ));
    assert_eq!(read(&r.dir, ".env"), "LOCAL\n");
    assert_eq!(git(&r.dir, &["rev-parse", "HEAD"]), r.base);
    // The audit of a finished move could never have named it.
    assert!(deleted_between(&r.peer, &r.base, &r.sha).is_empty());

    // Back up and replace: the content is in a stash, on record, and the move lands.
    let (stash, moved) = stash_untracked_blockers(&r.peer, "main", &blockers).unwrap().expect("moved");
    assert_eq!(moved, [".env"]);
    assert_eq!(git(&r.dir, &["show", &format!("{stash}^3:.env")]), "LOCAL");
    let id = project("ff");
    record_moved_aside(&id, false, &stash, moved);
    let filed = losses(&id);
    assert_eq!(filed.len(), 1);
    assert_eq!(filed[0].kind, local_loss::LossKind::Overwritten);
    assert_eq!(filed[0].paths, [".env"]);
    assert!(filed[0].recovery.as_ref().is_some_and(|r| r.contains(&stash[..12])));
    landed(fast_forward(&r.peer, &r.sha));
    assert_eq!(read(&r.dir, ".env"), "HOST\n");
}

#[test]
fn a_fast_forward_never_replaces_an_ignored_folder_with_a_file() {
    let Some(r) = repo("data\n*.log\n", &[("data", "a file now\n")]) else { return };
    put(&r.dir, "data/r.csv", "1\n");
    put(&r.dir, "data/deep/s.csv", "2\n");
    put(&r.dir, "keep.log", "left alone\n");

    let stderr = refusal(fast_forward(&r.peer, &r.sha));
    let blockers = parse_untracked_overwrite_paths(&stderr);
    assert_eq!(blockers, ["data/"]);
    assert!(super::super::blocked_detail("main", &stderr).contains("data/"));
    assert!(matches!(
        retry_ff_clearing_identical(&r.peer, &r.sha, &stderr, &HashSet::new()),
        FfRetry::Refused
    ));
    assert_eq!(read(&r.dir, "data/r.csv"), "1\n");
    assert_eq!(read(&r.dir, "data/deep/s.csv"), "2\n");

    let (stash, moved) = stash_untracked_blockers(&r.peer, "main", &blockers).unwrap().expect("moved");
    assert_eq!(moved, ["data/deep/s.csv", "data/r.csv"]);
    assert_eq!(git(&r.dir, &["show", &format!("{stash}^3:data/deep/s.csv")]), "2");
    assert_eq!(read(&r.dir, "keep.log"), "left alone\n");
    landed(fast_forward(&r.peer, &r.sha));
    assert_eq!(read(&r.dir, "data"), "a file now\n");
}

#[test]
fn a_fast_forward_never_replaces_an_ignored_file_with_a_folder() {
    let Some(r) = repo("notes\n", &[("notes/a.md", "a\n"), ("notes/b.md", "b\n")]) else { return };
    put(&r.dir, "notes", "LOCAL\n");
    let blockers = parse_untracked_overwrite_paths(&refusal(fast_forward(&r.peer, &r.sha)));
    // git names it once per incoming file.
    assert_eq!(blockers, ["notes"]);
    assert_eq!(read(&r.dir, "notes"), "LOCAL\n");
    let (_, moved) = stash_untracked_blockers(&r.peer, "main", &blockers).unwrap().expect("moved");
    assert_eq!(moved, ["notes"]);
    landed(fast_forward(&r.peer, &r.sha));
}

/// The other side ignores a path in one commit and adds it in the next: after the
/// first pass any untracked file is an ignored one.
#[test]
fn ignoring_a_path_first_does_not_make_an_untracked_file_expendable() {
    let Some(r) = repo("", &[(".gitignore", "results.csv\n")]) else { return };
    git(&r.dir, &["checkout", "-q", "feat"]);
    let second = commit(&r.dir, &[("results.csv", "HOST\n")]);
    git(&r.dir, &["checkout", "-q", "main"]);
    put(&r.dir, "results.csv", "LOCAL\n");

    landed(fast_forward(&r.peer, &r.sha));
    let stderr = refusal(fast_forward(&r.peer, &second));
    assert_eq!(parse_untracked_overwrite_paths(&stderr), ["results.csv"]);
    assert_eq!(read(&r.dir, "results.csv"), "LOCAL\n");
}

#[test]
fn an_ordinary_fast_forward_and_checkout_still_go_through() {
    let Some(r) = repo(".env\ndata\n", &[("src/new.txt", "n\n")]) else { return };
    put(&r.dir, ".env", "LOCAL\n");
    put(&r.dir, "data/r.csv", "1\n");
    landed(guarded_checkout(&r.peer, "feat"));
    landed(guarded_checkout(&r.peer, "main"));
    landed(fast_forward(&r.peer, &r.sha));
    assert_eq!(read(&r.dir, "src/new.txt"), "n\n");
    assert_eq!(read(&r.dir, ".env"), "LOCAL\n");
    assert_eq!(read(&r.dir, "data/r.csv"), "1\n");
    // A detached target, as the host's detached HEAD is replayed.
    landed(guarded_checkout(&r.peer, &r.base));
    assert_eq!(git(&r.dir, &["rev-parse", "HEAD"]), r.base);
}

/// The byte-synced twin of a force-added file: ignored, identical, in nobody's way.
#[test]
fn an_identical_ignored_file_blocks_neither_move() {
    let Some(r) = repo(".env\n", &[(".env", "SAME\n")]) else { return };
    put(&r.dir, ".env", "SAME\n");
    landed(guarded_checkout(&r.peer, "feat"));
    assert_eq!(git(&r.dir, &["status", "--porcelain"]), "");

    git(&r.dir, &["checkout", "-q", "main"]);
    put(&r.dir, ".env", "SAME\n");
    let stderr = refusal(fast_forward(&r.peer, &r.sha));
    assert!(matches!(
        retry_ff_clearing_identical(&r.peer, &r.sha, &stderr, &HashSet::new()),
        FfRetry::Cleared(_)
    ));
    assert_eq!(read(&r.dir, ".env"), "SAME\n");
    assert_eq!(git(&r.dir, &["rev-parse", "HEAD"]), r.sha);
}

#[test]
fn a_replayed_checkout_keeps_ignored_files_and_offers_the_way_out() {
    let incoming = [(".env", "HOST\n"), ("data", "a file now\n"), ("same.log", "SAME\n")];
    let Some(r) = repo(".env\ndata\n*.log\n", &incoming) else { return };
    put(&r.dir, ".env", "LOCAL\n");
    put(&r.dir, "data/r.csv", "1\n");
    put(&r.dir, "same.log", "SAME\n");

    let stderr = refusal(guarded_checkout(&r.peer, "feat"));
    assert_eq!(read(&r.dir, ".env"), "LOCAL\n");
    assert_eq!(read(&r.dir, "data/r.csv"), "1\n");
    // All or nothing: the identical one was not staged for a move that cannot land.
    assert_eq!(git(&r.dir, &["status", "--porcelain"]), "");
    assert_eq!(git(&r.dir, &["symbolic-ref", "--short", "HEAD"]), "main");

    let detail = checkout_refusal("local", "feat", &stderr);
    assert!(detail.contains(".env") && detail.contains("data/") && !detail.contains("uncommitted"), "{detail}");
    let block = checkout_block(false, "feat", &stderr).expect("a block");
    assert_eq!((block.on_host, block.branch.as_str()), (false, "feat"));
    let mut paths = block.paths.clone();
    paths.sort();
    assert_eq!(paths, [".env", "data/", "same.log"]);

    let (stash, moved) = stash_untracked_blockers(&r.peer, "feat", &block.paths).unwrap().expect("moved");
    assert_eq!(moved, [".env", "data/r.csv", "same.log"]);
    assert_eq!(git(&r.dir, &["show", &format!("{stash}^3:.env")]), "LOCAL");
    landed(guarded_checkout(&r.peer, "feat"));
    assert_eq!(read(&r.dir, ".env"), "HOST\n");
}

/// Without `--` a target that is no branch is a pathspec, and git puts the file of that
/// name back to its committed content.
#[test]
fn a_checkout_target_is_never_read_as_a_file() {
    let Some(r) = repo("", &[("x", "x\n")]) else { return };
    commit(&r.dir, &[("notes", "committed\n")]);
    put(&r.dir, "notes", "EDITED\n");
    refusal(guarded_checkout(&r.peer, "notes"));
    assert_eq!(read(&r.dir, "notes"), "EDITED\n");
    assert!(guarded_checkout(&r.peer, "--force").is_err());
}

#[test]
fn tracked_edits_keep_a_blocked_checkout_as_it_was() {
    let Some(r) = repo(".env\n", &[(".env", "SAME\n"), (".gitignore", "changed\n")]) else { return };
    put(&r.dir, ".env", "SAME\n");
    put(&r.dir, ".gitignore", ".env\nedited\n");
    let stderr = refusal(guarded_checkout(&r.peer, "feat"));
    assert_eq!(git(&r.dir, &["status", "--porcelain"]), "M .gitignore");
    assert!(checkout_refusal("local", "feat", &stderr).contains("uncommitted"));
}

#[test]
fn back_up_refuses_what_a_stash_cannot_hold() {
    let Some(r) = repo("data\n", &[("x", "x\n")]) else { return };
    let nested = at(&r.dir, "data/sub");
    std::fs::create_dir_all(&nested).unwrap();
    git(&nested, &["init", "-q"]);
    put(&nested, "f", "work\n");
    let e = stash_untracked_blockers(&r.peer, "main", &["data/".to_string()]).unwrap_err();
    assert!(e.contains("data/sub/"), "{e}");
    assert_eq!(read(&nested, "f"), "work\n");
    std::fs::remove_dir_all(at(&r.dir, "data")).unwrap();

    // An edited tracked file under a folder in the way is not swept along.
    commit(&r.dir, &[("trk/t", "t\n")]);
    put(&r.dir, "trk/t", "EDITED\n");
    put(&r.dir, "trk/loose", "L\n");
    let e = stash_untracked_blockers(&r.peer, "main", &["trk/".to_string()]).unwrap_err();
    assert!(e.contains("trk/"), "{e}");
    assert_eq!(read(&r.dir, "trk/t"), "EDITED\n");
    assert_eq!(read(&r.dir, "trk/loose"), "L\n");
    assert!(!git_output(&r.dir, &["rev-parse", "-q", "--verify", "refs/stash"]).status.success());
}

#[test]
fn a_reset_collides_with_folders_files_and_repositories_too() {
    let incoming = [("data", "file\n"), ("notes/a.md", "a\n"), ("nest/f", "f\n"), ("same", "s\n"), ("sub/x", "x\n")];
    let Some(r) = repo("data\nnotes\n", &incoming) else { return };
    assert!(reset_collisions(&r.peer, &r.peer, &r.sha).unwrap().is_empty());
    put(&r.dir, "data/deep/r.csv", "1\n");
    put(&r.dir, "data/s.csv", "2\n");
    put(&r.dir, "notes", "LOCAL\n");
    put(&r.dir, "same", "s\n");
    put(&r.dir, "sub/other", "in nobody's way\n");
    git(&r.dir, &["init", "-q", "nest"]);
    put(&r.dir, "nest/f", "WORK\n");
    assert_eq!(reset_collisions(&r.peer, &r.peer, &r.sha).unwrap(), ["data", "nest", "notes"]);
}

#[test]
fn a_reset_collides_with_a_file_where_a_submodule_goes() {
    let Some(r) = repo("sub\n", &[("x", "x\n")]) else { return };
    git(&r.dir, &["checkout", "-q", "feat"]);
    git(&r.dir, &["update-index", "--add", "--cacheinfo", &format!("160000,{},sub", r.base)]);
    git(&r.dir, &["commit", "-qm", "submodule"]);
    let sha = git(&r.dir, &["rev-parse", "HEAD"]);
    git(&r.dir, &["checkout", "-q", "main"]);
    let _ = std::fs::remove_dir(at(&r.dir, "sub"));
    put(&r.dir, "sub", "LOCAL\n");
    assert_eq!(reset_collisions(&r.peer, &r.peer, &sha).unwrap(), ["sub"]);
}

#[test]
fn pairing_stops_at_a_folder_or_file_of_the_other_kind() {
    let print = || Fingerprint { size: 1, hash: None };
    let source: HashMap<String, Fingerprint> =
        [("data".to_string(), print()), ("notes/a.md".to_string(), print())].into();
    let tmp = tempfile::tempdir().unwrap();
    std::fs::create_dir(tmp.path().join("data")).unwrap();
    assert!(mirror_pairing_dest(&source, tmp.path()).unwrap().is_empty(), "an empty folder holds nothing");
    put(tmp.path(), "data/r.csv", "1\n");
    assert_eq!(mirror_pairing_dest(&source, tmp.path()).unwrap_err(), folder_in_the_way("data"));
    std::fs::remove_dir_all(tmp.path().join("data")).unwrap();
    put(tmp.path(), "notes", "LOCAL\n");
    assert_eq!(mirror_pairing_dest(&source, tmp.path()).unwrap_err(), file_in_the_way("notes"));
}

#[tokio::test]
async fn host_pairing_stops_at_a_folder_or_file_of_the_other_kind() {
    use super::super::host_pairing_dest;
    use crate::services::sftp::{RawEntry, SyncKind};
    let raw = |name: &str, kind| RawEntry { name: name.into(), kind, size: 1, modified_secs: None, mode: None };
    let source: HashMap<String, Fingerprint> = ["data", "notes/a.md"]
        .map(|p| (p.to_string(), Fingerprint { size: 1, hash: None }))
        .into();
    // What the host holds at `data` and `notes`, and what is inside `data`.
    let host = |data: SyncKind, notes: SyncKind, full: bool| {
        let root = vec![raw("data", data), raw("notes", notes)];
        let inside = if full { vec![raw("r.csv", SyncKind::File)] } else { Vec::new() };
        move |dir: String| {
            let listed = match dir.as_str() {
                "" => root.clone(),
                "data" => inside.clone(),
                _ => Vec::new(),
            };
            async move { Ok::<_, String>(listed) }
        }
    };
    let found = host_pairing_dest(&source, host(SyncKind::File, SyncKind::Dir, false)).await.unwrap();
    assert_eq!(found.keys().collect::<Vec<_>>(), ["data"]);
    assert!(host_pairing_dest(&source, host(SyncKind::Dir, SyncKind::Dir, false)).await.unwrap().is_empty());
    let e = host_pairing_dest(&source, host(SyncKind::Dir, SyncKind::Dir, true)).await.unwrap_err();
    assert_eq!(e, folder_in_the_way("data"));
    let e = host_pairing_dest(&source, host(SyncKind::File, SyncKind::File, false)).await.unwrap_err();
    assert_eq!(e, file_in_the_way("notes"));
}

#[test]
fn the_parser_reads_every_kind_of_refusal_once() {
    let stderr = "error: Updating the following directories would lose untracked files in them:\n\
                  \tdata\n\
                  \n\
                  error: The following untracked working tree files would be overwritten by checkout:\n\
                  \tnotes\n\
                  \tnotes\n\
                  Please move or remove them before you switch branches.\n\
                  error: The following untracked working tree files would be removed by checkout:\n\
                  \told.txt\n\
                  Please move or remove them before you switch branches.\n\
                  Aborting\n";
    assert_eq!(parse_untracked_overwrite_paths(stderr), ["notes", "old.txt", "data/"]);
}

/// A refused replay stays on offer until the checkout happened; a fast-forward's block
/// is never carried, its next pass finds it again.
#[test]
fn a_refused_checkout_stays_on_offer_until_it_happened() {
    let on = |name: &str| PeerSnapshot {
        head: Some(HeadRef::Branch { name: name.into(), sha: "a".repeat(40) }),
        ..Default::default()
    };
    let block = |on_host| UntrackedBlock { on_host, branch: "feat".into(), paths: vec![".env".into()] };
    let (main, feat) = (on("main"), on("feat"));
    assert_eq!(pending_checkout(&block(false), false, &main, &feat), Some("remote"));
    assert_eq!(pending_checkout(&block(true), false, &feat, &main), Some("local"));
    assert_eq!(pending_checkout(&block(true), true, &feat, &main), Some("local"));
    // The mirror never follows the host while it is the authority.
    assert_eq!(pending_checkout(&block(false), true, &main, &feat), None);
    // Happened, or was a fast-forward of a branch both have checked out.
    assert_eq!(pending_checkout(&block(false), false, &feat, &feat), None);
    assert_eq!(pending_checkout(&block(false), false, &feat, &main), None);

    let prior = GitPeerState {
        status: SyncStatus::Desynchronized,
        untracked_block: Some(block(false)),
        ..Default::default()
    };
    assert_eq!(kept_block(None, &prior, &main, &feat), Some(block(false)));
    assert_eq!(kept_block(None, &prior, &feat, &feat), None);
    assert_eq!(kept_block(Some(block(true)), &prior, &main, &feat), Some(block(true)));
}

#[test]
fn a_file_cleared_or_replaced_on_either_side_is_on_record() {
    let id = project("record");
    record_replaced_residue(&id, true, vec!["a.txt".into()]);
    record_replaced_residue(&id, false, Vec::new());
    record_cleared_for_nothing(&id, false, "/repo", &"b".repeat(40), vec!["b.txt".into()]);
    let filed: Vec<_> = losses(&id).into_iter().map(|l| (l.kind, l.paths)).collect();
    assert_eq!(
        filed,
        [
            (local_loss::LossKind::Deleted, vec!["b.txt".to_string()]),
            (local_loss::LossKind::OverwrittenOnHost, vec!["a.txt".to_string()]),
        ]
    );
}

/// A bare verb in the lockstep code would bring the silent overwrite back.
#[test]
fn lockstep_moves_a_working_tree_only_through_the_guards() {
    let source = include_str!("../../git_peer.rs");
    for verb in ["merge", "checkout", "switch", "pull", "rebase", "restore", "read-tree"] {
        assert!(!source.contains(&format!("&[\"{verb}\"")), "bare `git {verb}` in git_peer.rs");
    }
}
