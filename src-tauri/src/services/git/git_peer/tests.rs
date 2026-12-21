use crate::brand::SLUG;
use super::*;
use crate::test_util::git_output;

/// Returns true when `git` is on PATH; probe tests skip gracefully otherwise.
fn git_available() -> bool {
    crate::paths::command_no_window("git")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[test]
fn a_failed_repo_check_reads_empty_only_on_an_explicit_no() {
    let remote = |exit| failed_repo_check_is_probe_error(true, true, exit, || false);
    let local = |exit| failed_repo_check_is_probe_error(false, true, exit, || false);
    // Explicit answers: git's not-a-repo over a folder with no `.git`, or (remote)
    // the `cd` that failed.
    assert!(!remote(Some(Some(128))));
    assert!(!remote(Some(Some(1))), "bash: cd failed");
    assert!(!remote(Some(Some(2))), "dash: cd failed");
    assert!(!local(Some(Some(128))));
    // ssh's own failure is never an empty host (#10).
    assert!(remote(Some(Some(255))));
    assert!(local(Some(Some(255))));
    // Nor is anything else: no git (127), a signal, a spawn failure.
    for exit in [Some(Some(127)), Some(Some(3)), Some(None), None] {
        assert!(remote(exit), "{exit:?}");
        assert!(local(exit), "{exit:?}");
    }
    // Locally there is no `cd`: 1/2 are not an answer.
    assert!(local(Some(Some(1))));
    // A missing local dir has no repo to destroy, whatever happened.
    assert!(!failed_repo_check_is_probe_error(false, false, None, || true));
    assert!(!failed_repo_check_is_probe_error(false, false, Some(Some(255)), || true));
    // A 128 over a `.git` is a repo git refused (another owner's, a damaged one) —
    // never empty, on either side.
    assert!(failed_repo_check_is_probe_error(true, true, Some(Some(128)), || true));
    assert!(failed_repo_check_is_probe_error(false, true, Some(Some(128)), || true));
    // The `.git` check runs only for a 128 (the other answers need no round trip).
    failed_repo_check_is_probe_error(true, true, Some(Some(255)), || panic!("asked"));
    failed_repo_check_is_probe_error(true, true, Some(Some(1)), || panic!("asked"));
}

/// git exits 128 for a repo it refuses — `safe.directory`'s "dubious ownership",
/// or a damaged `.git` — exactly as for "no repo here". Read as empty, pairing would
/// `git init` + `reset --hard` over a real repo. Driven through the real
/// [`PROBE_SCRIPT`] (git's own `GIT_TEST_ASSUME_DIFFERENT_OWNER` stands in for a
/// foreign owner) and the per-command probe.
#[cfg(unix)]
#[test]
fn a_repo_git_refuses_is_a_probe_error_not_an_empty_side() {
    if !git_available() {
        eprintln!("git not on PATH — skipping a_repo_git_refuses_is_a_probe_error_not_an_empty_side");
        return;
    }
    // The ownership check still passes a repo any protected config lists in
    // `safe.directory` (CI runners carry `*`), so the probe reads no ambient config.
    let refused = |dir: &Path| -> String {
        run_sh(
            dir,
            &format!(
                "GIT_TEST_ASSUME_DIFFERENT_OWNER=1 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null; \
                     export GIT_TEST_ASSUME_DIFFERENT_OWNER GIT_CONFIG_NOSYSTEM GIT_CONFIG_GLOBAL; \
                     unset GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT; {PROBE_SCRIPT}"
            ),
        )
    };
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    assert!(std::process::Command::new("git").args(["init", "-q"]).current_dir(&repo).status().unwrap().success());
    // The same refusal over a folder with no `.git` is an honest "no repo here".
    let plain = tmp.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    let snap = parse_probe_block(&refused(&plain)).expect("parses");
    assert!(!snap.is_repo && !snap.probe_error, "a plain folder is empty");

    let out = refused(&repo);
    let snap = parse_probe_block(&out).expect("parses");
    assert!(snap.probe_error, "a refused repo must not read as empty: {out:?}");
    assert!(matches!(classify_batched_probe(Some(0), &out), BatchedProbe::Answer(s) if s.probe_error));

    // A damaged `.git` (git cannot read it, exit 128): the batched and the
    // per-command probe both refuse to call it empty.
    let damaged = tmp.path().join("damaged");
    std::fs::create_dir_all(damaged.join(".git")).unwrap();
    assert!(parse_probe_block(&run_sh(&damaged, PROBE_SCRIPT)).expect("parses").probe_error);
    let snap = probe(&Peer::Local(damaged.clone()));
    assert!(snap.probe_error && !snap.is_repo, "{snap:?}");
    // A dangling `.git` link counts as an entry too; a plain folder stays empty.
    let linked = tmp.path().join("linked");
    std::fs::create_dir_all(&linked).unwrap();
    std::os::unix::fs::symlink(tmp.path().join("gone"), linked.join(".git")).unwrap();
    assert!(git_entry_present(&Peer::Local(linked.clone())));
    assert!(!git_entry_present(&Peer::Local(plain.clone())));
    assert!(!probe(&Peer::Local(plain.clone())).probe_error);

    // The remote `.git` check, run by a real shell: exit 0 only with no entry.
    let no_entry = |dir: &Path| {
        std::process::Command::new("sh")
            .arg("-c")
            .arg(no_git_entry_command(dir.to_str().unwrap()))
            .status()
            .unwrap()
            .success()
    };
    assert!(no_entry(&plain));
    assert!(!no_entry(&repo));
    assert!(!no_entry(&damaged));
    assert!(!no_entry(&linked));
    assert!(!no_entry(&tmp.path().join("missing")), "a failed cd is never \"no entry\"");

    // F-e(3): a folder *inside* a repo git refuses gets the same 128 from git's
    // upward search, with no `.git` of its own — still never empty. The walk is
    // over the physical path, so a link into such a repo is caught too.
    let sub = repo.join("sub").join("deeper");
    std::fs::create_dir_all(&sub).unwrap();
    let out = refused(&sub);
    let snap = parse_probe_block(&out).expect("parses");
    assert!(snap.probe_error && !snap.is_repo, "inside a refused repo: {out:?}");
    assert!(git_entry_present(&Peer::Local(sub.clone())));
    assert!(!no_entry(&sub));
    let alias = tmp.path().join("alias");
    std::os::unix::fs::symlink(&sub, &alias).unwrap();
    assert!(parse_probe_block(&refused(&alias)).expect("parses").probe_error);
    assert!(git_entry_present(&Peer::Local(alias.clone())));
    assert!(!no_entry(&alias));
    // Inside a damaged `.git`'s folder: git walks past the unreadable dir and
    // answers 128 — both probes refuse to call it empty.
    let damaged_sub = damaged.join("sub");
    std::fs::create_dir_all(&damaged_sub).unwrap();
    assert!(parse_probe_block(&run_sh(&damaged_sub, PROBE_SCRIPT)).expect("parses").probe_error);
    let snap = probe(&Peer::Local(damaged_sub.clone()));
    assert!(snap.probe_error && !snap.is_repo, "{snap:?}");
    assert!(!no_entry(&damaged_sub));
    // A folder below a plain one stays an honest empty side, in every probe.
    let plain_sub = plain.join("sub");
    std::fs::create_dir_all(&plain_sub).unwrap();
    let snap = parse_probe_block(&refused(&plain_sub)).expect("parses");
    assert!(!snap.is_repo && !snap.probe_error, "below a plain folder is empty");
    assert!(!git_entry_present(&Peer::Local(plain_sub.clone())));
    assert!(!probe(&Peer::Local(plain_sub.clone())).probe_error);
    assert!(no_entry(&plain_sub));
}

/// #10: a transfer never runs against a side whose probe failed — its empty branch
/// list would turn every source ref into an unchecked `update-ref` over the dest.
#[test]
fn a_transfer_against_an_unread_side_is_refused() {
    let seen = PeerSnapshot {
        is_repo: true,
        ..Default::default()
    };
    let unread = probe_error_snapshot();
    assert!(unread_transfer_side(true, &seen, &seen).is_ok());
    assert!(unread_transfer_side(true, &seen, &PeerSnapshot::default()).is_ok(), "an empty dest is a pairing dest");
    let dest = unread_transfer_side(true, &seen, &unread).unwrap_err();
    assert!(dest.contains("remote host"), "{dest}");
    let source = unread_transfer_side(false, &unread, &seen).unwrap_err();
    assert!(source.contains("remote host"), "{source}");
    assert!(unread_transfer_side(false, &seen, &unread).unwrap_err().contains("local mirror"));
}

/// The guard sits in front of every git and ssh call: an unread side fails the
/// transfer before anything is bundled, fetched or `update-ref`ed.
#[tokio::test]
async fn transfer_and_apply_refuses_an_unread_side_before_any_git() {
    let spec: RemoteSpec =
        serde_json::from_value(serde_json::json!({"host": "unread.invalid", "remote_path": "/srv/p"})).unwrap();
    let pool = crate::services::remote::new_pool();
    let manifest = SyncManifestState::default();
    let seen = PeerSnapshot {
        is_repo: true,
        branches: parse_refs("aaaa main\n"),
        ..Default::default()
    };
    let unread = probe_error_snapshot();
    for (source, dest) in [(&seen, &unread), (&unread, &seen)] {
        let got = transfer_and_apply(&pool, &manifest, "unread-transfer-test", &spec, true, source, dest, true).await;
        assert!(got.is_err_and(|e| e.contains("could not be read")));
    }
}

#[test]
fn the_batched_probe_trusts_only_a_clean_exit() {
    let block = "repo\u{1e}main\n\u{1e}abc\n\u{1e}abc main\n\u{1e}\u{1e}\u{1e}";
    assert!(matches!(classify_batched_probe(Some(0), block), BatchedProbe::Answer(s) if s.is_repo));
    assert!(matches!(classify_batched_probe(Some(0), "norepo"), BatchedProbe::Answer(s) if !s.is_repo && !s.probe_error));
    assert!(matches!(classify_batched_probe(Some(0), "garbage"), BatchedProbe::Fallback));
    // ssh exit 255: an error outright — even with parseable (maybe truncated)
    // output, and never re-dialled into an "empty" reading.
    for out in ["", "garbage", "norepo", block] {
        assert!(matches!(classify_batched_probe(Some(255), out), BatchedProbe::Error), "{out:?}");
        assert!(matches!(classify_batched_probe(None, out), BatchedProbe::Error), "{out:?}");
    }
    // A failed `cd` (or a shell that could not run the script): ask per command.
    assert!(matches!(classify_batched_probe(Some(1), ""), BatchedProbe::Fallback));
    assert!(matches!(classify_batched_probe(Some(2), ""), BatchedProbe::Fallback));
}

#[test]
fn probe_missing_local_dir_is_clean_empty_not_error() {
    // A local dir that does not exist is a legitimately-empty side (nothing to
    // destroy) — it must NOT flag `probe_error`, so pairing can still create it.
    let missing = std::path::PathBuf::from(concat!("/definitely/not/a/real/", crate::app_slug!(), "/dir/xyz"));
    let snap = probe(&Peer::Local(missing));
    assert!(!snap.is_repo);
    assert!(!snap.probe_error, "missing dir must read as clean-empty");
}

#[test]
fn probe_existing_non_repo_dir_is_clean_empty() {
    if !git_available() {
        eprintln!("git not on PATH — skipping probe_existing_non_repo_dir_is_clean_empty");
        return;
    }
    // An existing directory that is not a git repo: git runs and cleanly says
    // "no" → is_repo=false, but probe_error=false (safe to initialize).
    let tmp = tempfile::tempdir().expect("tempdir");
    let snap = probe(&Peer::Local(tmp.path().to_path_buf()));
    assert!(!snap.is_repo);
    assert!(
        !snap.probe_error,
        "an existing non-repo dir must be a clean-empty, not a probe error"
    );
}

#[test]
fn parse_refs_reads_sha_and_short_name() {
    let out = "abc123 main\ndef456 feature/x\n\n  \n";
    let refs = parse_refs(out);
    assert_eq!(refs.len(), 2);
    assert_eq!(
        refs[0],
        RefEntry {
            name: "main".into(),
            sha: "abc123".into()
        }
    );
    assert_eq!(refs[1].name, "feature/x");
}

/// Gap 123: what a host prints where a sha belongs is an object name or the line is
/// dropped — it would be an option of local `rev-list` and `bundle create`.
#[test]
fn a_ref_line_whose_sha_is_an_option_yields_no_entry() {
    for sha in ["--output=x", "--not", "--reflog", "--pretty=format:--not%n--reflog", "HEAD", "main", "ab..cd", "^ab", "-a"] {
        assert!(parse_refs(&format!("{sha} y\n")).is_empty(), "{sha}");
        let block = format!("repo{RS}main\n{RS}{sha}\n{RS}{sha} y\n{RS}{sha} v1\n{RS}{RS}{RS}");
        let snap = parse_probe_block(&block).expect("parses");
        assert!(snap.branches.is_empty() && snap.tags.is_empty(), "{sha}");
        assert_eq!(snap.head, Some(HeadRef::Unborn), "{sha}");
        assert!(!bundle_create_args("/b", &["--branches"], &[sha.to_string()]).iter().any(|a| a == sha || a == "--not"), "{sha}");
    }
    assert_eq!(parse_refs("--output=x y\nabc123 main\n").len(), 1);
}

/// Gap 123 against real git: `known_shas` neither writes the file an option names
/// nor echoes an option back for the bundle.
#[test]
fn known_shas_never_hands_git_an_option() {
    if !git_available() {
        eprintln!("git not on PATH — skipping known_shas_never_hands_git_an_option");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path().join("repo");
    std::fs::create_dir(&dir).unwrap();
    let peer = Peer::Local(dir.clone());
    for args in [&["init", "-q", "."][..], &["config", "user.email", "t@example.invalid"], &["config", "user.name", "t"]] {
        assert!(peer.run(args).expect("git").status.success(), "{args:?}");
    }
    std::fs::write(dir.join("a.txt"), b"a").unwrap();
    assert!(peer.run(&["add", "a.txt"]).expect("git").status.success());
    assert!(peer.run(&["commit", "-qm", "init"]).expect("git").status.success());
    let head = peer.answer(&["rev-parse", "HEAD"]).expect("head");

    let kept = tmp.path().join("kept.txt");
    let missing = tmp.path().join("missing.txt");
    std::fs::write(&kept, b"mine").unwrap();
    let hostile: Vec<String> = vec![
        format!("--output={}", kept.display()),
        format!("--output={}", missing.display()),
        "--pretty=format:--not%n--reflog".into(),
        "--not".into(),
        "--reflog".into(),
        head.clone(),
    ];
    assert_eq!(known_shas(&peer, &hostile), vec![head]);
    assert_eq!(std::fs::read(&kept).unwrap(), b"mine");
    assert!(!missing.exists());
    // Nothing but options: no git run at all.
    assert!(known_shas(&peer, &hostile[..5]).is_empty());
    // `known_shas` is guarded by itself, not only by `parse_refs`.
    assert_eq!(std::fs::read(&kept).unwrap(), b"mine");
}

#[test]
fn parse_head_branch_detached_unborn() {
    assert_eq!(
        parse_head("main\n", "abc\n"),
        HeadRef::Branch {
            name: "main".into(),
            sha: "abc".into()
        }
    );
    assert_eq!(
        parse_head("", "abc\n"),
        HeadRef::Detached { sha: "abc".into() }
    );
    assert_eq!(parse_head("", ""), HeadRef::Unborn);
}

#[test]
fn is_dirty_tracked_ignores_untracked() {
    assert!(!is_dirty_tracked("?? newfile.txt\n?? other\n"));
    assert!(is_dirty_tracked(" M tracked.rs\n"));
    assert!(is_dirty_tracked("M  staged.rs\n"));
    assert!(is_dirty_tracked("?? a\n M b\n")); // any tracked line
    assert!(!is_dirty_tracked(""));
}

#[test]
fn decide_truth_table() {
    assert_eq!(decide(None, "a", false, false), RefAction::CreateOnDest);
    assert_eq!(decide(Some("a"), "a", false, false), RefAction::InSync);
    assert_eq!(
        decide(Some("old"), "new", true, false),
        RefAction::FastForwardDest
    );
    assert_eq!(
        decide(Some("new"), "old", false, true),
        RefAction::DestAhead
    );
    assert_eq!(decide(Some("x"), "y", false, false), RefAction::Diverged);
}

#[test]
fn bundle_create_args_shape_never_all() {
    let excl = vec!["a1".to_string(), "--reflog".to_string(), "b2".to_string()];
    let args = bundle_create_args("/tmp/b.bundle", &["--branches", "--tags"], &excl);
    assert_eq!(&args[..3], &["bundle", "create", "/tmp/b.bundle"]);
    assert!(args.iter().any(|a| a == "--branches"));
    assert!(args.iter().any(|a| a == "--tags"));
    assert!(args.iter().any(|a| a == "--not"));
    assert!(
        args.iter().position(|a| a == "--not").unwrap()
            < args.iter().position(|a| a == "a1").unwrap()
    );
    assert!(!args.iter().any(|a| a == "--reflog"), "an exclude is an object name or nothing");
    // Guardrail: never `--all` (could pull odd refs), and no config/hook words.
    assert!(!args.iter().any(|a| a == "--all"));
    assert!(!args
        .iter()
        .any(|a| a.contains("config") || a.contains("hooks") || a.contains("remotes")));
}

#[test]
fn bundle_create_args_full_when_no_excludes() {
    let args = bundle_create_args("/tmp/b", &["--branches", "--tags"], &[]);
    assert!(!args.iter().any(|a| a == "--not"));
}

// ── #28p D11: distinguish an empty-bundle no-op from a real failure ──────

#[test]
fn empty_bundle_error_is_recognized_precisely() {
    // Git's own literal refusal text (verified against a real `git bundle create`).
    assert!(is_empty_bundle_error(
        "fatal: Refusing to create empty bundle.\n"
    ));
    // A genuine I/O failure must NOT be mistaken for the no-op case — that is
    // exactly the false-green D11 exists to close.
    assert!(!is_empty_bundle_error(
        "fatal: could not write bundle: No space left on device\n"
    ));
    assert!(!is_empty_bundle_error("fatal: bad revision 'HEAD'\n"));
    assert!(!is_empty_bundle_error(""));
}

#[test]
fn bundle_create_fails_empty_with_gits_exact_message() {
    // Pins the literal string `is_empty_bundle_error` matches against a real git,
    // so a future git release changing this wording fails loudly here rather than
    // silently making every genuine failure look like the safe no-op case.
    if !git_available() {
        eprintln!(
            "git not on PATH — skipping bundle_create_fails_empty_with_gits_exact_message"
        );
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let peer = Peer::Local(dir.to_path_buf());
    peer.run(&["init", "-q", "."]).expect("git init");
    peer.run(&["config", "user.email", "t@e"])
        .expect("git config");
    peer.run(&["config", "user.name", "t"]).expect("git config");
    std::fs::write(dir.join("a.txt"), b"x").unwrap();
    peer.run(&["add", "a.txt"]).expect("git add");
    peer.run(&["commit", "-qm", "init"]).expect("git commit");
    let head =
        String::from_utf8_lossy(&peer.run(&["rev-parse", "HEAD"]).expect("rev-parse").stdout)
            .trim()
            .to_string();

    let bundle_path = dir.join("out.bundle").to_string_lossy().to_string();
    let args = bundle_create_args(&bundle_path, &["--branches"], &[head]);
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = peer.run(&argv).expect("bundle create");
    assert!(!out.status.success());
    assert!(
        is_empty_bundle_error(&String::from_utf8_lossy(&out.stderr)),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn incoming_refspecs_are_namespaced() {
    let specs = incoming_fetch_refspecs();
    assert!(specs[0].ends_with(concat!(":refs/", crate::app_slug!(), "/incoming/heads/*")));
    assert!(specs[1].ends_with(concat!(":refs/", crate::app_slug!(), "/incoming/tags/*")));
    // Never target real refs/heads or refs/remotes on the receiver.
    assert!(specs.iter().all(|s| {
        let dst = s.split(':').nth(1).unwrap();
        dst.starts_with(concat!("refs/", crate::app_slug!(), "/incoming/")) && !dst.contains("refs/remotes")
    }));
    assert!(specs.iter().all(|s| s.starts_with('+')), "{specs:?}");
}

#[test]
fn changed_tracked_paths_handles_deletions_and_renames() {
    let ns = "M\tsrc/a.rs\nD\tsrc/gone.rs\nR100\told/name.rs\tnew/name.rs\nA\tadded.rs\n";
    let ch = changed_tracked_paths(ns);
    assert_eq!(ch.len(), 4);
    assert_eq!(
        ch[0],
        TrackedChange {
            path: "src/a.rs".into(),
            deleted: false
        }
    );
    assert_eq!(
        ch[1],
        TrackedChange {
            path: "src/gone.rs".into(),
            deleted: true
        }
    );
    assert_eq!(
        ch[2],
        TrackedChange {
            path: "new/name.rs".into(),
            deleted: false
        }
    );
    assert!(!ch[3].deleted);
}

#[test]
fn backup_ref_name_format() {
    assert_eq!(
        backup_ref_name("feature/x", 1735689600),
        concat!("refs/", crate::app_slug!(), "/backup/1735689600/feature/x")
    );
    // Tag conflicts back up under a `tags/` prefix so a branch and a same-named tag
    // never collide in the safety-ref namespace.
    assert_eq!(
        backup_ref_name("tags/v1", 1735689600),
        concat!("refs/", crate::app_slug!(), "/backup/1735689600/tags/v1")
    );
}

#[test]
fn only_a_ref_write_is_blocked_by_a_linked_worktree() {
    // A plain reconcile never writes a dest-ahead or diverged branch, so a linked
    // worktree holding one is not "left alone" — there was nothing to do. It used
    // to report a block (red pill) for every worktree that was merely ahead.
    assert!(!would_move_ref(RefAction::InSync, false));
    assert!(!would_move_ref(RefAction::DestAhead, false));
    assert!(!would_move_ref(RefAction::Diverged, false));
    // The writes: a create, a fast-forward, and anything a forced resolve resets.
    assert!(would_move_ref(RefAction::CreateOnDest, false));
    assert!(would_move_ref(RefAction::FastForwardDest, false));
    assert!(would_move_ref(RefAction::DestAhead, true));
    assert!(would_move_ref(RefAction::Diverged, true));
    assert!(!would_move_ref(RefAction::InSync, true));
}

#[test]
fn a_commit_is_not_a_checkout() {
    let on = |name: &str, sha: &str| {
        Some(HeadRef::Branch {
            name: name.into(),
            sha: sha.into(),
        })
    };
    let detached = |sha: &str| Some(HeadRef::Detached { sha: sha.into() });
    // Same branch, newer sha: a commit. `detect_and_sync` must hand this to the
    // fast-forward path, not replay `git checkout main` on the peer — which used
    // to switch the host's branch whenever it sat on a different one.
    assert!(!head_target_moved(&on("main", "a"), &on("main", "b")));
    assert!(!head_target_moved(&on("main", "a"), &on("main", "a")));
    // What IS a checkout: another branch, a detach, a re-attach, and — while
    // detached — another commit (the sha is the target there).
    assert!(head_target_moved(&on("main", "a"), &on("feat", "a")));
    assert!(head_target_moved(&on("main", "a"), &detached("a")));
    assert!(head_target_moved(&detached("a"), &on("main", "a")));
    assert!(head_target_moved(&detached("a"), &detached("b")));
    assert!(head_target_moved(&on("main", "a"), &Some(HeadRef::Unborn)));
    // No prior observation → nothing to compare → never a move.
    assert!(!head_target_moved(&None, &on("main", "a")));
}

#[test]
fn a_watcher_burst_that_moved_nothing_is_our_own() {
    let quiet = on_branch("main", "a");
    let sig = refs_signature(&quiet);
    assert!(watcher_burst_is_own(&sig, &refs_signature(&quiet), false));
    // A commit, a checkout, a `git add` (dirty bit) and a new branch all change
    // the signature and must wake the loop.
    assert!(!watcher_burst_is_own(&sig, &refs_signature(&on_branch("main", "b")), false));
    assert!(!watcher_burst_is_own(&sig, &refs_signature(&on_branch("feat", "a")), false));
    let mut dirty = on_branch("main", "a");
    dirty.dirty_tracked = true;
    assert!(!watcher_burst_is_own(&sig, &refs_signature(&dirty), false));
    // On a tagged host only a ref counts: an edit noticed is not a commit made.
    assert!(watcher_burst_is_own(&sig, &refs_signature(&dirty), true));
    assert!(!watcher_burst_is_own(&sig, &refs_signature(&on_branch("main", "b")), true));
    let mut branched = on_branch("main", "a");
    branched.branches.push(RefEntry {
        name: "feat".into(),
        sha: "c".into(),
    });
    assert!(!watcher_burst_is_own(&sig, &refs_signature(&branched), false));
}

#[test]
fn winner_is_local_defaults_to_local() {
    assert!(winner_is_local("local"));
    assert!(!winner_is_local("remote"));
    // Anything unexpected keeps the safer "my working copy wins" default.
    assert!(winner_is_local(""));
    assert!(winner_is_local("garbage"));
}

#[test]
fn decide_under_force_targets_diverged_and_dest_ahead() {
    // The resolution force path acts exactly on the two actions that a normal
    // reconcile leaves for the user: a real divergence, and the loser being ahead.
    // (`force_reset_branch` is IO; this pins which classifications route into it.)
    assert_eq!(decide(Some("x"), "y", false, false), RefAction::Diverged);
    assert_eq!(
        decide(Some("new"), "old", false, true),
        RefAction::DestAhead
    );
    // Fast-forwardable / create / in-sync never need forcing (no data loss).
    assert_eq!(
        decide(Some("old"), "new", true, false),
        RefAction::FastForwardDest
    );
    assert_eq!(decide(None, "a", false, false), RefAction::CreateOnDest);
    assert_eq!(decide(Some("a"), "a", false, false), RefAction::InSync);
}

// ── #28p D1/D2: the blocked-fast-forward stderr ──────────────────────────

#[test]
fn parse_untracked_overwrite_paths_reads_gits_list() {
    // Verbatim shape of a real `git merge --ff-only` refusal (captured from git).
    let stderr =
        "error: The following untracked working tree files would be overwritten by merge:\n\
                      \tnew.txt\n\
                      \tsp ace.txt\n\
                      \tsrc/deep/file.rs\n\
                      Please move or remove them before you merge.\n\
                      Aborting\n";
    assert_eq!(
        parse_untracked_overwrite_paths(stderr),
        vec!["new.txt", "sp ace.txt", "src/deep/file.rs"]
    );
}

#[test]
fn parse_untracked_overwrite_paths_unquotes_and_ignores_other_errors() {
    // core.quotePath wraps non-ASCII paths in C-escapes; \303\251 is "é".
    let stderr =
        "error: The following untracked working tree files would be overwritten by merge:\n\
                      \t\"caf\\303\\251.txt\"\n\
                      Please move or remove them before you merge.\n";
    assert_eq!(parse_untracked_overwrite_paths(stderr), vec!["café.txt"]);
    // A genuinely-dirty tree is a different message and yields no paths, so the
    // identical-content retry never fires for it.
    assert!(parse_untracked_overwrite_paths(
        "error: Your local changes to the following files would be overwritten by merge:\n\tsrc/a.rs\n"
    )
    .is_empty());
    assert!(parse_untracked_overwrite_paths("").is_empty());
}

#[test]
fn blocked_detail_names_the_untracked_files_not_uncommitted_changes() {
    let stderr =
        "error: The following untracked working tree files would be overwritten by merge:\n\
                      \ta.txt\n\tb.txt\n\tc.txt\n\td.txt\n\
                      Please move or remove them before you merge.\n";
    let d = blocked_detail("main", stderr);
    assert!(d.contains("untracked"), "{d}");
    assert!(d.contains("a.txt") && d.contains("c.txt"), "{d}");
    assert!(d.contains("+1 more"), "{d}");
    // The old message claimed uncommitted changes for every blocked ff — the lie D2
    // exists to kill.
    assert!(!d.contains("uncommitted"), "{d}");

    // A blocked ff with no untracked list still says what git said.
    let dirty = blocked_detail("main", "error: Your local changes would be overwritten\n");
    assert!(dirty.contains("local changes"), "{dirty}");
}

#[test]
fn unquote_git_path_passes_plain_paths_through() {
    assert_eq!(unquote_git_path("a/b c.txt"), "a/b c.txt");
    assert_eq!(unquote_git_path("\"a\\tb\""), "a\tb");
    assert_eq!(unquote_git_path("\"q\\\"uote\""), "q\"uote");
}

// ── #28p D1: lockstep owns the tracked tree ──────────────────────────────

#[test]
fn tracked_paths_lists_the_mirrors_tracked_files_only() {
    if !git_available() {
        eprintln!(
            "git not on PATH — skipping tracked_paths_lists_the_mirrors_tracked_files_only"
        );
        return;
    }
    // `tracked_paths` reads the mirror of a project id, so drive it through a repo
    // built at that exact path via the real `mirror_dir` mapping.
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let git = |args: &[&str]| {
        crate::paths::command_no_window("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git")
    };
    git(&["init", "-q", "."]);
    git(&["config", "user.email", "t@e"]);
    git(&["config", "user.name", "t"]);
    std::fs::write(dir.join("tracked.txt"), b"x").unwrap();
    std::fs::write(dir.join("untracked.txt"), b"y").unwrap();
    git(&["add", "tracked.txt"]);
    git(&["commit", "-qm", "x"]);

    let peer = Peer::Local(dir.to_path_buf());
    let out = peer.run(&["ls-files", "-z"]).expect("ls-files");
    let set: HashSet<String> = out
        .stdout
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).replace('\\', "/"))
        .collect();
    assert!(set.contains("tracked.txt"));
    assert!(
        !set.contains("untracked.txt"),
        "byte-sync keeps the untracked files"
    );
    assert!(!set.iter().any(|p| p.starts_with(".git/")));
}

/// Build a repo where `main` is one commit behind `feat`, `feat` adds `new.txt` +
/// `keep.txt`, and `main` is checked out. Returns the repo dir and `feat`'s sha —
/// the exact shape a byte-sync-outran-the-commit collision arrives in.
fn repo_behind_by_one(dir: &Path) -> String {
    let git = |args: &[&str]| {
        crate::paths::command_no_window("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git")
    };
    git(&["init", "-q", "-b", "main", "."]);
    git(&["config", "user.email", "t@e"]);
    git(&["config", "user.name", "t"]);
    std::fs::write(dir.join("base.txt"), b"base\n").unwrap();
    git(&["add", "-A"]);
    git(&["commit", "-qm", "base"]);
    git(&["checkout", "-q", "-b", "feat"]);
    std::fs::write(dir.join("new.txt"), b"incoming content\n").unwrap();
    std::fs::write(dir.join("keep.txt"), b"also incoming\n").unwrap();
    git(&["add", "-A"]);
    git(&["commit", "-qm", "feat"]);
    let sha = String::from_utf8_lossy(&git(&["rev-parse", "HEAD"]).stdout)
        .trim()
        .to_string();
    git(&["checkout", "-q", "main"]);
    sha
}

/// A worktree file as git *checked it out*, with the line endings its filters
/// applied normalized back out. Git for Windows defaults to `core.autocrlf=true`,
/// so a blob committed with LF lands on disk with CRLF — the assertions below are
/// about *which content* a fast-forward wrote, never about its line endings. The
/// lockstep code itself never compares raw worktree bytes for this reason: it asks
/// git (`hash-object`, which runs the same filters) whether the file already is the
/// blob — see `blob_matches_worktree`.
fn checked_out(path: &Path) -> Vec<u8> {
    let bytes = std::fs::read(path).unwrap();
    let mut out = Vec::with_capacity(bytes.len());
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\r' && bytes.get(i + 1) == Some(&b'\n') {
            continue;
        }
        out.push(b);
    }
    out
}

#[test]
fn deleted_between_names_only_what_a_move_removes() {
    // #28q: the audit's whole job is to name the files a HEAD move deletes from the
    // working tree. `feat` ADDS new.txt/keep.txt on top of `main`, so moving forward
    // deletes nothing — and moving BACK (a checkout of the older commit, a
    // `reset --hard` onto it, a restored backup) deletes both. A warning that fired
    // on the forward move would be crying wolf on every ordinary fast-forward.
    if !git_available() {
        eprintln!("git not on PATH — skipping deleted_between_names_only_what_a_move_removes");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let feat = repo_behind_by_one(dir);
    let peer = Peer::Local(dir.to_path_buf());
    let main =
        String::from_utf8_lossy(&peer.run(&["rev-parse", "HEAD"]).expect("rev-parse").stdout)
            .trim()
            .to_string();

    assert!(
        deleted_between(&peer, &main, &feat).is_empty(),
        "a fast-forward that only adds files must warn about nothing"
    );

    let mut back = deleted_between(&peer, &feat, &main);
    back.sort();
    assert_eq!(back, vec!["keep.txt".to_string(), "new.txt".to_string()]);

    // An unmoved HEAD (the op failed, or was a ref-only update on a branch that is
    // not checked out) is not a deletion of anything.
    assert!(deleted_between(&peer, &feat, &feat).is_empty());
}

/// The blocked `merge --ff-only` and its stderr, against a real git.
fn try_ff(peer: &Peer, sha: &str) -> (bool, String) {
    let o = peer.run(&["merge", "--ff-only", sha]).expect("merge");
    (
        o.status.success(),
        String::from_utf8_lossy(&o.stderr).to_string(),
    )
}

#[test]
fn ff_retry_clears_byte_identical_untracked_files_and_succeeds() {
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_retry_clears_byte_identical_untracked_files");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = repo_behind_by_one(dir);
    let peer = Peer::Local(dir.to_path_buf());

    // The D1 collision: byte-sync already delivered the files the incoming commit
    // carries, so they sit here untracked and byte-identical.
    std::fs::write(dir.join("new.txt"), b"incoming content\n").unwrap();
    std::fs::write(dir.join("keep.txt"), b"also incoming\n").unwrap();

    // Git refuses even though the bytes match — the behaviour the whole fix exists
    // for. (If this ever stops being true, the retry is dead code and should go.)
    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(
        !ok,
        "git is expected to refuse over identical untracked files"
    );
    assert!(!parse_untracked_overwrite_paths(&stderr).is_empty());

    // #28q: the retry reports WHICH files it deleted to get here, so the caller can
    // warn about them — a `git diff` never could, they were never tracked.
    let retry = retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new());
    let FfRetry::Cleared(cleared) = &retry else {
        panic!("identical untracked files must be cleared and the ff retried");
    };
    // Both collisions are named — the warning the caller files must not under-report
    // what it deleted just because the ff put identical bytes straight back.
    let mut named = cleared.clone();
    named.sort();
    assert_eq!(named, vec!["keep.txt".to_string(), "new.txt".to_string()]);
    // The fast-forward landed, and the files are now TRACKED at the incoming content.
    let head = probe(&peer);
    assert_eq!(
        head.head,
        Some(HeadRef::Branch {
            name: "main".into(),
            sha: sha.clone()
        })
    );
    assert_eq!(checked_out(&dir.join("new.txt")), b"incoming content\n");
    assert!(!head.dirty_tracked);
}

#[test]
fn ff_retry_refuses_when_any_colliding_file_differs() {
    if !git_available() {
        eprintln!(
            "git not on PATH — skipping ff_retry_refuses_when_any_colliding_file_differs"
        );
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = repo_behind_by_one(dir);
    let peer = Peer::Local(dir.to_path_buf());

    // One collision is identical; the other holds REAL unsynced work.
    std::fs::write(dir.join("new.txt"), b"incoming content\n").unwrap();
    std::fs::write(dir.join("keep.txt"), b"MY UNSAVED WORK\n").unwrap();

    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    assert!(
        matches!(
            retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new()),
            FfRetry::Refused
        ),
        "one differing file must abort the whole retry"
    );
    // All-or-nothing: nothing was deleted — not even the identical one — and the
    // branch did not move. The user's work is still there to be seen and merged.
    assert_eq!(
        std::fs::read(dir.join("keep.txt")).unwrap(),
        b"MY UNSAVED WORK\n"
    );
    assert_eq!(
        std::fs::read(dir.join("new.txt")).unwrap(),
        b"incoming content\n"
    );
    assert!(matches!(
        probe(&peer).head,
        Some(HeadRef::Branch { ref name, .. }) if name == "main"
    ));
    // And the message the user gets names the real culprit rather than inventing
    // uncommitted changes (D2).
    let detail = blocked_detail("main", &stderr);
    assert!(detail.contains("keep.txt"), "{detail}");
}

#[test]
fn back_up_and_replace_stashes_the_blockers_and_lets_the_ff_land() {
    if !git_available() {
        eprintln!("git not on PATH — skipping back_up_and_replace_stashes_the_blockers");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = repo_behind_by_one(dir);
    let peer = Peer::Local(dir.to_path_buf());

    // An early draft byte-synced before the commit, never committed anywhere: the
    // ff retry cannot prove it disposable and refuses.
    std::fs::write(dir.join("keep.txt"), b"OLD DRAFT\n").unwrap();
    std::fs::write(dir.join("unrelated.txt"), b"left alone\n").unwrap();
    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    assert!(matches!(
        retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new()),
        FfRetry::Refused
    ));
    let blockers = parse_untracked_overwrite_paths(&stderr);
    assert_eq!(blockers, vec!["keep.txt".to_string()]);

    // A path that is no longer there is skipped, not an error.
    let mut asked = blockers.clone();
    asked.push("gone.txt".into());
    let (stash, moved) = stash_untracked_blockers(&peer, "main", &asked)
        .expect("stash")
        .expect("something to stash");
    assert_eq!(moved, vec!["keep.txt".to_string()]);
    assert!(!dir.join("keep.txt").exists());
    // Only the named file moved.
    assert_eq!(std::fs::read(dir.join("unrelated.txt")).unwrap(), b"left alone\n");
    // Nothing lost: the draft is in the stash's untracked-files commit.
    let kept = git_output(dir, &["show", &format!("{stash}^3:keep.txt")]);
    assert!(kept.status.success());
    assert_eq!(kept.stdout, b"OLD DRAFT\n");

    // The fast-forward now lands.
    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(ok, "{stderr}");
    assert_eq!(checked_out(&dir.join("keep.txt")), b"also incoming\n");

    // Nothing left to move: Ok(None), no second stash entry.
    assert!(stash_untracked_blockers(&peer, "main", &blockers).unwrap().is_none());
}

#[test]
fn ff_retry_clears_a_differing_file_when_named_as_stale_residue() {
    // Case #12: `keep.txt` differs from the incoming commit, but the caller has
    // already proven (via the sync manifest) that it is byte-sync's own old copy —
    // this is what makes the retry succeed where the plain identical-only check
    // above refuses.
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_retry_clears_a_differing_file_when_named_as_stale_residue");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = repo_behind_by_one(dir);
    let peer = Peer::Local(dir.to_path_buf());

    std::fs::write(dir.join("new.txt"), b"incoming content\n").unwrap();
    std::fs::write(dir.join("keep.txt"), b"stale pre-commit copy\n").unwrap();

    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    let residue: HashSet<String> = ["keep.txt".to_string()].into_iter().collect();
    // Cleared *and named*: `keep.txt`'s old copy is the one thing this retry destroys
    // that the ff does not put back byte-for-byte, which is what the caller warns
    // about (#28q).
    assert!(
        matches!(
            retry_ff_clearing_identical(&peer, &sha, &stderr, &residue),
            FfRetry::Cleared(ref cleared) if cleared.contains(&"keep.txt".to_string())
        ),
        "a file named as proven stale residue must be cleared even though it differs"
    );
    assert_eq!(checked_out(&dir.join("keep.txt")), b"also incoming\n");
    assert!(matches!(
        probe(&peer).head,
        Some(HeadRef::Branch { sha: ref s, .. }) if s == &sha
    ));
}

#[tokio::test]
async fn stale_residue_recognizes_content_already_known_to_git() {
    // #28p D10: `f.txt` sits on the dest, untracked, holding content that WAS once
    // committed there (a prior commit, later untracked — the shape a byte-synced
    // leftover takes once lockstep starts owning the path). `g.txt` holds content
    // that has never been part of any commit — real, never-synced work — and must
    // never be treated as safe even though the manifest also has an entry for it.
    // `h.txt` holds git-known content too, but carries NO manifest entry, so the
    // scope gate must exclude it regardless of what its content proves.
    if !git_available() {
        eprintln!(
            "git not on PATH — skipping stale_residue_recognizes_content_already_known_to_git"
        );
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let git = |args: &[&str]| {
        crate::paths::command_no_window("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git")
    };
    git(&["init", "-q", "."]);
    git(&["config", "user.email", "t@e"]);
    git(&["config", "user.name", "t"]);
    std::fs::write(dir.join("f.txt"), b"old committed content\n").unwrap();
    std::fs::write(dir.join("h.txt"), b"old committed content\n").unwrap();
    git(&["add", "f.txt", "h.txt"]);
    git(&["commit", "-qm", "add"]);
    // Untrack both, then leave f.txt/h.txt holding that SAME (git-known) content,
    // and g.txt holding content nothing has ever recorded.
    git(&["rm", "-q", "--cached", "f.txt", "h.txt"]);
    git(&["commit", "-qm", "untrack"]);
    std::fs::write(dir.join("g.txt"), b"totally new, never committed\n").unwrap();

    let project_id = format!("d10-test-{}-{}", std::process::id(), line!());
    let manifest = remote_sync::new_manifest_state();
    {
        let mut g = manifest.lock().await;
        let m = remote_sync::ensure_loaded(&mut g, &project_id);
        m.insert("f.txt".to_string(), remote_sync::SyncEntry::default());
        m.insert("g.txt".to_string(), remote_sync::SyncEntry::default());
        // h.txt deliberately has no manifest entry.
    }

    let peer = Peer::Local(dir.to_path_buf());
    let paths = vec![
        "f.txt".to_string(),
        "g.txt".to_string(),
        "h.txt".to_string(),
    ];
    let residue = stale_byte_sync_residue(&manifest, &project_id, &peer, &paths).await;
    assert!(
        residue.contains("f.txt"),
        "content matching a git-known blob must be recognized as safe residue"
    );
    assert!(
        !residue.contains("g.txt"),
        "content nothing has ever recorded must never be treated as safe to delete, \
             manifest entry or not"
    );
    assert!(
        !residue.contains("h.txt"),
        "a path outside the manifest's scope must be excluded regardless of content"
    );

    forget_synced_paths(&manifest, &project_id, &paths).await;
    {
        let mut g = manifest.lock().await;
        let m = remote_sync::ensure_loaded(&mut g, &project_id);
        assert!(
            m.is_empty(),
            "the bases must be dropped once lockstep owns the paths"
        );
    }

    if let Some(parent) = remote_sync::manifest_path(&project_id).parent() {
        let _ = std::fs::remove_dir_all(parent);
    }
}

// ── #28p D3: pairing collisions + symmetric probe-error refusal ──────────

fn fp(size: u64, hash: Option<&str>) -> Fingerprint {
    Fingerprint {
        size,
        hash: hash.map(str::to_string),
    }
}

#[test]
fn pairing_collisions_only_flags_files_that_actually_differ() {
    let source: HashMap<String, Fingerprint> = [
        ("same.txt".to_string(), fp(3, Some("aaa"))),
        ("differs.txt".to_string(), fp(3, Some("bbb"))),
        ("bigger.txt".to_string(), fp(9, Some("ccc"))),
        ("source-only.txt".to_string(), fp(1, Some("ddd"))),
    ]
    .into_iter()
    .collect();
    let dest: HashMap<String, Fingerprint> = [
        // Byte-identical: the EXPECTED case when file-sync already mirrored the
        // tree — pairing must adopt these, not refuse over them.
        ("same.txt".to_string(), fp(3, Some("aaa"))),
        // Same size, different content → a real difference.
        ("differs.txt".to_string(), fp(3, Some("zzz"))),
        // Different size → differs without needing a hash at all.
        ("bigger.txt".to_string(), fp(4, None)),
        // Only on the dest → pairing doesn't touch it.
        ("dest-only.txt".to_string(), fp(2, Some("eee"))),
    ]
    .into_iter()
    .collect();
    assert_eq!(
        pairing_collisions(&source, &dest),
        vec!["bigger.txt", "differs.txt"]
    );
    // Nothing in common → nothing at risk.
    assert!(pairing_collisions(&source, &HashMap::new()).is_empty());
}

/// A confirmed pairing logs what it overwrote on whichever side was the dest: the
/// host's files when the mirror seeds it, the mirror's when the host seeds it.
#[test]
fn a_confirmed_pairing_logs_the_overwrite_on_the_dest_side() {
    assert_eq!(pair_overwrite_loss_kind(true), local_loss::LossKind::OverwrittenOnHost);
    assert_eq!(pair_overwrite_loss_kind(false), local_loss::LossKind::Overwritten);
}

#[test]
fn pairing_collisions_treat_an_unprovable_match_as_a_difference() {
    // Same size but the dest's hash couldn't be computed: `reset --hard` is
    // destructive, so "probably fine" is not good enough.
    let source: HashMap<String, Fingerprint> = [("f".to_string(), fp(3, Some("aaa")))]
        .into_iter()
        .collect();
    let dest: HashMap<String, Fingerprint> =
        [("f".to_string(), fp(3, None))].into_iter().collect();
    assert_eq!(pairing_collisions(&source, &dest), vec!["f"]);
}

#[test]
fn parse_ls_tree_long_reads_blobs_with_sizes() {
    let out = b"100644 blob aaa111    6\tsrc/a.rs\x00100755 blob bbb222   12\tb in.sh\x00160000 commit ccc333       -\tsub\x00";
    let m = parse_ls_tree_long(out);
    assert_eq!(
        m.len(),
        2,
        "submodules/commits carry no bytes and are skipped"
    );
    assert_eq!(m["src/a.rs"], fp(6, Some("aaa111")));
    assert_eq!(m["b in.sh"], fp(12, Some("bbb222")));
}

#[test]
fn pairing_dest_probe_error_is_symmetric() {
    let clean = PeerSnapshot::default();
    let errored = PeerSnapshot {
        probe_error: true,
        ..Default::default()
    };
    // Source local ⇒ the host is the side we'd init+reset: its probe error blocks.
    assert!(pairing_dest_probe_error(true, &clean, &errored));
    assert!(!pairing_dest_probe_error(true, &errored, &clean));
    // Source remote ⇒ the mirror is the dest (the case that was already guarded).
    assert!(pairing_dest_probe_error(false, &errored, &clean));
    assert!(!pairing_dest_probe_error(false, &clean, &errored));
    assert!(!pairing_dest_probe_error(true, &clean, &clean));
}

// ── #28p D4: disconnected ────────────────────────────────────────────────

#[tokio::test]
async fn cold_pool_reads_as_disconnected_not_connected() {
    // The gate every writing path checks: an empty pool is not a connection, so no
    // probe ever runs and no host state is believed (a dropped SSH exits non-zero,
    // which `probe` would otherwise read as "the host is a clean, empty side").
    let pool = crate::services::remote::new_pool();
    assert!(!connected(&pool, "no-such-project").await);
}

/// A lockstep operation leaves the runtime's thread for the blocking pool, its
/// awaits (the pool lock, a timer) still complete there, and a panic inside it
/// still reaches the caller.
#[tokio::test]
async fn a_lockstep_operation_runs_off_the_async_workers_and_still_awaits() {
    let worker = std::thread::current().id();
    let pool = crate::services::remote::new_pool();
    let (ran_on, answer) = off_worker(None, async move {
        let here = std::thread::current().id();
        tokio::time::sleep(Duration::from_millis(5)).await;
        (here, connected(&pool, "no-such-project").await)
    })
    .await
    .expect("ran");
    assert_ne!(ran_on, worker, "the operation must not run on the async worker");
    assert!(!answer);

    let joined = tokio::spawn(off_worker(None, async {
        if true {
            panic!("lockstep boom");
        }
    }))
    .await;
    assert!(joined.is_err_and(|e| e.is_panic()), "a panic must reach the caller");
}

/// A lockstep operation keeps running when its caller is dropped (it is on a
/// blocking thread), so it must keep the project's mutation lock until it
/// ends: released with the dropped caller, the next pass — or the other
/// process — would take the project while this one is still writing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dropped_caller_leaves_the_mutation_lock_with_the_running_operation() {
    let dir = tempfile::tempdir().expect("tempdir");
    let held = crate::services::sync_op::acquire_in(dir.path(), "off-worker-lock-test").await.expect("lock");
    let (started_tx, started_rx) = std::sync::mpsc::channel::<()>();
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let (done_tx, done_rx) = tokio::sync::oneshot::channel::<()>();
    let caller = tokio::spawn(off_worker(Some(held), async move {
        started_tx.send(()).unwrap();
        // A blocking git step, still running after the caller went away.
        release_rx.recv().unwrap();
        let _ = done_tx.send(());
    }));
    tokio::task::spawn_blocking(move || started_rx.recv().unwrap()).await.unwrap();
    caller.abort();
    let _ = caller.await;

    let second = tokio::time::timeout(
        Duration::from_millis(300),
        crate::services::sync_op::acquire_in(dir.path(), "off-worker-lock-test"),
    )
    .await;
    assert!(second.is_err(), "the lock must stay with the operation its dropped caller started");

    release_tx.send(()).unwrap();
    done_rx.await.expect("the operation ran to its end");
    tokio::time::timeout(
        Duration::from_secs(5),
        crate::services::sync_op::acquire_in(dir.path(), "off-worker-lock-test"),
    )
    .await
    .expect("released once the operation ended")
    .expect("lock");
}

#[test]
fn disconnected_state_keeps_heads_and_drops_the_early_out() {
    let prior = GitPeerState {
        enabled: true,
        status: SyncStatus::Synchronized,
        local_head: Some(HeadRef::Branch {
            name: "main".into(),
            sha: "a".into(),
        }),
        remote_head: Some(HeadRef::Branch {
            name: "main".into(),
            sha: "a".into(),
        }),
        local_sig: Some("sig".into()),
        remote_sig: Some("sig".into()),
        ..Default::default()
    };
    let s = disconnected_state(&prior);
    assert_eq!(s.status, SyncStatus::Disconnected);
    assert!(s.enabled, "the opt-in survives a dropped link");
    assert_eq!(
        s.local_head, prior.local_head,
        "last-known heads are still shown"
    );
    // Signatures must not persist across a disconnect, else the first pass after
    // reconnecting could early-out on a stale green.
    assert!(s.local_sig.is_none() && s.remote_sig.is_none());
}

// ── #28p D5: batched probe + ancestry + early-out ────────────────────────

#[test]
fn parse_probe_block_round_trips_a_synthesized_block() {
    let block = format!(
        "repo{RS}main\n{RS}abc123\n{RS}abc123 main\ndef456 feat\n{RS}e1e1 v1.0\n{RS} M src/a.rs\n?? new\n{RS}Fix the thing\n"
    );
    let s = parse_probe_block(&block).expect("parses");
    assert!(s.is_repo && !s.probe_error);
    assert_eq!(
        s.head,
        Some(HeadRef::Branch {
            name: "main".into(),
            sha: "abc123".into()
        })
    );
    assert_eq!(s.branches.len(), 2);
    assert_eq!(s.branches[1].name, "feat");
    assert_eq!(
        s.tags,
        vec![RefEntry {
            name: "v1.0".into(),
            sha: "e1e1".into()
        }]
    );
    assert!(
        s.dirty_tracked,
        "a tracked modification, despite the ?? line"
    );
    assert_eq!(s.head_subject.as_deref(), Some("Fix the thing"));
}

#[test]
fn parse_probe_block_tolerates_empty_sections_and_a_non_repo() {
    // Unborn HEAD, no branches, no tags, clean tree, no subject.
    let s = parse_probe_block(&format!("repo{RS}{RS}{RS}{RS}{RS}{RS}")).expect("parses");
    assert!(s.is_repo);
    assert_eq!(s.head, Some(HeadRef::Unborn));
    assert!(s.branches.is_empty() && s.tags.is_empty() && !s.dirty_tracked);
    assert!(s.head_subject.is_none());

    let none = parse_probe_block("norepo").expect("parses");
    assert!(!none.is_repo && !none.probe_error);

    // Garbage (no POSIX sh, or a link that died mid-script) → the caller must fall
    // back to the per-command probe rather than believe a half-read snapshot.
    assert!(parse_probe_block("").is_none());
    assert!(parse_probe_block("sh: 1: git: not found\n").is_none());
}

#[test]
fn ancestry_script_and_block_round_trip() {
    let pairs = vec![
        ("aaa".to_string(), "bbb".to_string()),
        ("ccc".to_string(), "ddd".to_string()),
    ];
    let script = ancestry_script(&pairs);
    assert!(script.contains("merge-base --is-ancestor aaa bbb"));
    assert!(script.contains("merge-base --is-ancestor bbb aaa"));

    assert_eq!(
        parse_ancestry_block("10\n01\n", 2),
        Some(vec![(true, false), (false, true)])
    );
    assert_eq!(
        parse_ancestry_block("00\n11\n", 2),
        Some(vec![(false, false), (true, true)])
    );
    // A misaligned answer is never used: a wrong bit here would misclassify a
    // divergence, so the caller falls back to per-branch checks instead.
    assert_eq!(parse_ancestry_block("10\n", 2), None);
    assert_eq!(parse_ancestry_block("", 1), None);
}

/// Run a script through a real POSIX `sh` in `dir`, exactly as
/// `ssh_exec::run_remote_script` has the remote shell run it. A syntax error here
/// would make every remote probe fall back to the six-round-trip path *silently* —
/// D5 would look implemented and do nothing.
#[cfg(unix)]
fn run_sh(dir: &Path, script: &str) -> String {
    let out = std::process::Command::new("sh")
        .arg("-c")
        .arg(format!("cd {} && {{ {script}\n}}", dir.display()))
        .output()
        .expect("sh");
    assert!(
        out.status.success(),
        "script failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).to_string()
}

#[cfg(unix)]
#[test]
fn probe_script_runs_in_a_real_shell_and_parses() {
    if !git_available() {
        eprintln!("git not on PATH — skipping probe_script_runs_in_a_real_shell_and_parses");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = repo_behind_by_one(dir); // leaves `main` checked out, `feat` ahead
    std::fs::write(dir.join("base.txt"), b"edited\n").unwrap(); // tracked, dirty

    // What the host runs: the script behind the hardening `git` function.
    let snap = parse_probe_block(&run_sh(dir, &hardened_remote_script(PROBE_SCRIPT)))
        .expect("the batched probe must parse its own script's output");
    assert!(snap.is_repo && !snap.probe_error);
    assert!(matches!(&snap.head, Some(HeadRef::Branch { name, .. }) if name == "main"));
    assert_eq!(snap.branches.len(), 2, "main + feat");
    assert!(snap
        .branches
        .iter()
        .any(|b| b.name == "feat" && b.sha == sha));
    assert!(snap.dirty_tracked);
    assert_eq!(snap.head_subject.as_deref(), Some("base"));

    // The one-round-trip answer must match the six-round-trip one it replaces.
    let per_cmd = probe_per_command(&Peer::Local(dir.to_path_buf()));
    assert_eq!(snap.head, per_cmd.head);
    assert_eq!(snap.dirty_tracked, per_cmd.dirty_tracked);
    assert_eq!(snap.branches.len(), per_cmd.branches.len());
}

/// #23 D1 — the single most valuable test in the worktree audit, and the one
/// whose absence let the corruption ship.
///
/// `git symbolic-ref HEAD` at the peer root answers for the MAIN worktree only,
/// so a branch checked out in a linked worktree read as an ordinary unattached
/// ref and every lockstep ref move for it went down the `update-ref` arm. That
/// arm does not refuse (verified: exit 0, silent) — unlike `git branch -f`,
/// which answers `fatal: cannot force update the branch 'feat' used by worktree
/// at '…'`. The worktree's HEAD moved under it and its index was left staging a
/// revert of the incoming change, which the commit UI's `git add -A` would then
/// commit.
///
/// The whole fix is upstream of the decision: the probe has to *see* the linked
/// checkout. So that is what this asserts, on both probe paths.
#[cfg(unix)]
#[test]
fn the_probe_sees_a_branch_checked_out_in_a_linked_worktree() {
    if !git_available() {
        eprintln!("git not on PATH — skipping");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    repo_behind_by_one(dir); // `main` checked out, `feat` ahead and unattached
    let wt = tmp.path().join("wt-feat");
    let out = std::process::Command::new("git")
        .args(["worktree", "add", &wt.to_string_lossy(), "feat"])
        .current_dir(dir)
        .output()
        .expect("git worktree add");
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );

    let snap = parse_probe_block(&run_sh(dir, PROBE_SCRIPT)).expect("parses");
    // HEAD alone still says only "main" — which is exactly the blind spot.
    assert!(matches!(&snap.head, Some(HeadRef::Branch { name, .. }) if name == "main"));
    assert!(
        snap.checked_out.iter().any(|b| b == "feat"),
        "the batched probe must report the linked worktree's branch: {:?}",
        snap.checked_out
    );
    assert!(snap.checked_out.iter().any(|b| b == "main"));

    // The per-command fallback must agree, or a peer that fell back would
    // silently lose the protection.
    let per_cmd = probe_per_command(&Peer::Local(dir.to_path_buf()));
    let mut a = snap.checked_out.clone();
    let mut b = per_cmd.checked_out.clone();
    a.sort();
    b.sort();
    assert_eq!(a, b);

    // And the guard derived from it names `feat` and only `feat`.
    let linked = linked_checkout_branches(&snap);
    assert!(linked.contains("feat"));
    assert!(
        !linked.contains("main"),
        "the MAIN worktree's branch is handled by the reset/merge arm, not blocked"
    );
}

#[test]
fn linked_checkout_branches_excludes_the_main_worktrees_head() {
    let snap = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Branch {
            name: "main".into(),
            sha: "abc".into(),
        }),
        checked_out: vec!["main".into(), "feat".into(), "wip".into()],
        ..Default::default()
    };
    let linked = linked_checkout_branches(&snap);
    assert_eq!(linked.len(), 2);
    assert!(linked.contains("feat") && linked.contains("wip"));

    // A detached peer has no HEAD branch to exclude, so every checkout is linked.
    let detached = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Detached { sha: "abc".into() }),
        checked_out: vec!["feat".into()],
        ..Default::default()
    };
    assert!(linked_checkout_branches(&detached).contains("feat"));

    // A peer whose git never answered reads as "nothing linked" — the pre-#23
    // behaviour, never a false block on every branch.
    assert!(linked_checkout_branches(&PeerSnapshot::default()).is_empty());
}

#[test]
fn checked_out_branches_skips_detached_and_bare_worktrees() {
    let text = "worktree /r\nHEAD abc\nbranch refs/heads/main\n\n\
                    worktree /r/wt\nHEAD def\ndetached\n\n\
                    worktree /r/bare.git\nbare\n\n\
                    worktree /r/wt2\nHEAD ghi\nbranch refs/heads/feat\n";
    let mut got = checked_out_branches(text);
    got.sort();
    assert_eq!(got, vec!["feat".to_string(), "main".to_string()]);
}

#[cfg(unix)]
#[test]
fn probe_script_reports_a_non_repo_dir() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let snap = parse_probe_block(&run_sh(tmp.path(), PROBE_SCRIPT)).expect("parses");
    assert!(!snap.is_repo);
    // A clean "not a repo" is a legitimately-empty side we may pair into — it must
    // never be confused with a probe that could not run (which would license a wipe).
    assert!(!snap.probe_error);
}

#[cfg(unix)]
#[test]
fn ancestry_script_runs_in_a_real_shell_and_agrees_with_merge_base() {
    if !git_available() {
        eprintln!("git not on PATH — skipping ancestry_script_runs_in_a_real_shell");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let feat = repo_behind_by_one(dir);
    let peer = Peer::Local(dir.to_path_buf());
    let main = String::from_utf8_lossy(&peer.run(&["rev-parse", "main"]).unwrap().stdout)
        .trim()
        .to_string();

    // main is strictly behind feat → (dest=main is ancestor of source=feat) = true,
    // and the reverse false. Plus a self-pair, which is an ancestor of itself.
    let pairs = vec![(main.clone(), feat.clone()), (feat.clone(), feat.clone())];
    let out = run_sh(dir, &hardened_remote_script(&ancestry_script(&pairs)));
    let got = parse_ancestry_block(&out, 2).expect("batched ancestry must parse");
    assert_eq!(got, vec![(true, false), (true, true)]);

    // And it agrees with the per-pair `merge-base` calls it replaces.
    let fallback: Vec<(bool, bool)> = pairs
        .iter()
        .map(|(d, s)| (is_ancestor(&peer, d, s), is_ancestor(&peer, s, d)))
        .collect();
    assert_eq!(got, fallback);
}

#[test]
fn is_hex_sha_gates_what_reaches_the_shell() {
    assert!(is_hex_sha("abc123"));
    assert!(!is_hex_sha(""));
    assert!(!is_hex_sha("abc; rm -rf /"));
    assert!(!is_hex_sha("$(whoami)"));
}

#[test]
fn early_out_only_when_green_and_nothing_moved() {
    let snap = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Branch {
            name: "main".into(),
            sha: "a".into(),
        }),
        branches: vec![RefEntry {
            name: "main".into(),
            sha: "a".into(),
        }],
        ..Default::default()
    };
    let sig = refs_signature(&snap);
    let green = GitPeerState {
        status: SyncStatus::Synchronized,
        local_sig: Some(sig.clone()),
        remote_sig: Some(sig.clone()),
        ..Default::default()
    };
    assert!(can_early_out(&green, &sig, &sig, true, false));
    // A moved ref on either side.
    assert!(!can_early_out(&green, "other", &sig, true, false));
    assert!(!can_early_out(&green, &sig, "other", true, false));
    // A manual Retry always looks (the user may have cleared a blocker that moved
    // no ref at all — deleting an untracked collision, say).
    assert!(!can_early_out(&green, &sig, &sig, true, true));
    // Never skip a pass that has real work: a red state, or an unpaired side.
    let red = GitPeerState {
        status: SyncStatus::Desynchronized,
        ..green.clone()
    };
    assert!(!can_early_out(&red, &sig, &sig, true, false));
    assert!(!can_early_out(&green, &sig, &sig, false, false));
    // A first-ever pass has no signatures to compare against.
    assert!(!can_early_out(
        &GitPeerState::default(),
        &sig,
        &sig,
        true,
        false
    ));
}

#[test]
fn refs_signature_moves_when_dirty_flips() {
    // A dirty→clean transition can unblock a fast-forward, so it must not be
    // invisible to the early-out.
    let clean = PeerSnapshot {
        is_repo: true,
        ..Default::default()
    };
    let dirty = PeerSnapshot {
        is_repo: true,
        dirty_tracked: true,
        ..Default::default()
    };
    assert_ne!(refs_signature(&clean), refs_signature(&dirty));
}

// ── Out-of-step HEADs (live-QA case 17/19) ───────────────────────────────

fn on_branch(name: &str, sha: &str) -> PeerSnapshot {
    PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Branch {
            name: name.into(),
            sha: sha.into(),
        }),
        ..Default::default()
    }
}

#[test]
fn peers_on_the_same_head_are_in_step() {
    assert_eq!(
        head_mismatch(&on_branch("main", "aaa"), &on_branch("main", "aaa")),
        None
    );
    // Nothing observed on a side → nothing to claim.
    assert_eq!(
        head_mismatch(&on_branch("main", "aaa"), &PeerSnapshot::default()),
        None
    );
}

#[test]
fn peers_on_different_branches_are_not_green() {
    // The live failure: every ref matched on both sides, so `reconcile_with` — which
    // compares only refs — called it Synchronized while the mirror sat on `master`
    // and the host on `feat-x`. A half-landed checkout is not "in step".
    let msg = head_mismatch(&on_branch("master", "aaa"), &on_branch("feat-x", "bbb"))
        .expect("different branches must not be green");
    assert!(msg.contains("master") && msg.contains("feat-x"), "{msg}");
}

#[test]
fn detached_peer_is_reported_against_a_branch() {
    let detached = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Detached {
            sha: "cafebabe1234".into(),
        }),
        ..Default::default()
    };
    let msg = head_mismatch(&on_branch("main", "aaa"), &detached).expect("out of step");
    assert!(msg.contains("detached at cafebabe"), "{msg}");
}

// ── #28p D6: backup refs ─────────────────────────────────────────────────

#[test]
fn backup_ref_name_round_trips_through_the_parser() {
    for branch in ["main", "feature/x", "tags/v1"] {
        let name = backup_ref_name(branch, 1735689600);
        assert_eq!(
            parse_backup_ref_name(&name),
            Some((1735689600, branch.to_string()))
        );
    }
    assert_eq!(parse_backup_ref_name("refs/heads/main"), None);
    assert_eq!(
        parse_backup_ref_name(concat!("refs/", crate::app_slug!(), "/backup/notanumber/x")),
        None
    );
}

#[test]
fn parse_backup_refs_reads_for_each_ref_output() {
    let out = concat!("aaa\trefs/", crate::app_slug!(), "/backup/100/main\tOld tip\n\
                   bbb\trefs/", crate::app_slug!(), "/backup/200/feature/x\tNewer tip\n\
                   ccc\trefs/heads/main\tnot a backup\n");
    let refs = parse_backup_refs("local", out);
    assert_eq!(refs.len(), 2);
    assert_eq!(refs[0].ts, 200, "newest first");
    assert_eq!(refs[0].branch, "feature/x");
    assert_eq!(refs[0].peer, "local");
    assert_eq!(refs[1].subject, "Old tip");
}

#[test]
fn select_prunable_keeps_the_newest_n_and_anything_recent() {
    let now = 1_800_000_000u64; // a plausible epoch; must exceed the ages below
    let day = 24 * 60 * 60;
    let mk = |ts: u64| BackupRef {
        peer: "local".into(),
        refname: format!("refs/{SLUG}/backup/{ts}/main"),
        ts,
        branch: "main".into(),
        sha: "a".into(),
        subject: String::new(),
    };
    // Three ancient, two recent.
    let refs = vec![
        mk(now - 100 * day),
        mk(now - 90 * day),
        mk(now - 80 * day),
        mk(now - 2 * day),
        mk(now - day),
    ];
    // keep_n=2 → the two newest survive on count; the recent ones survive on age
    // anyway; the three ancient ones beyond the count go.
    let pruned = select_prunable(&refs, now, 2, 30 * day);
    assert_eq!(pruned.len(), 3);
    assert!(pruned
        .iter()
        .all(|r| r.contains(&format!("{}", now - 100 * day))
            || r.contains(&format!("{}", now - 90 * day))
            || r.contains(&format!("{}", now - 80 * day))));

    // Age alone protects a ref even past the count.
    assert!(select_prunable(&refs, now, 0, 30 * day).len() == 3);
    // The newest is NEVER pruned, however aggressive the policy.
    let all_ancient = vec![mk(now - 100 * day), mk(now - 99 * day)];
    let pruned = select_prunable(&all_ancient, now, 0, 0);
    assert_eq!(pruned.len(), 1);
    assert!(pruned[0].contains(&format!("{}", now - 100 * day)));
    assert!(select_prunable(&[], now, 0, 0).is_empty());
}

// ── #28p D7: origin propagation ──────────────────────────────────────────

#[test]
fn origin_propagates_only_into_a_dest_that_has_none() {
    assert_eq!(
        should_propagate_origin(Some("git@github.com:me/p.git"), None),
        Some("git@github.com:me/p.git".to_string())
    );
    // The dest already has its own origin → never overwritten.
    assert_eq!(
        should_propagate_origin(Some("git@github.com:me/p.git"), Some("git@other:x.git")),
        None
    );
    // Nothing to propagate.
    assert_eq!(should_propagate_origin(None, None), None);
    assert_eq!(should_propagate_origin(Some("  "), None), None);
}

// ── #28p D8: peer refs for a hand-resolved divergence ────────────────────

#[test]
fn only_diverged_branches_park_a_peer_ref() {
    assert_eq!(peer_ref_op(RefAction::Diverged, false), PeerRefOp::Set);
    // Everything in step (or already resolved) clears the ref, so it never outlives
    // the divergence it documents.
    assert_eq!(peer_ref_op(RefAction::InSync, false), PeerRefOp::Delete);
    assert_eq!(
        peer_ref_op(RefAction::FastForwardDest, false),
        PeerRefOp::Delete
    );
    assert_eq!(
        peer_ref_op(RefAction::CreateOnDest, false),
        PeerRefOp::Delete
    );
    assert_eq!(peer_ref_op(RefAction::DestAhead, false), PeerRefOp::Delete);
    // A forced pass RESOLVES the divergence, so it clears rather than parks.
    assert_eq!(peer_ref_op(RefAction::Diverged, true), PeerRefOp::Delete);
    assert_eq!(peer_ref_name("feature/x"), concat!("refs/", crate::app_slug!(), "/peer/feature/x"));
}

// ── #28p D9: force-reset collisions ──────────────────────────────────────

/// A fresh repo at `dir` with one commit tracking `path` = `content`. Returns the
/// commit sha.
fn init_repo_with_file(dir: &Path, path: &str, content: &[u8]) -> String {
    let git = |args: &[&str]| {
        crate::paths::command_no_window("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git")
    };
    git(&["init", "-q", "."]);
    git(&["config", "user.email", "t@e"]);
    git(&["config", "user.name", "t"]);
    std::fs::write(dir.join(path), content).unwrap();
    git(&["add", path]);
    git(&["commit", "-qm", "add"]);
    String::from_utf8_lossy(&git(&["rev-parse", "HEAD"]).stdout)
        .trim()
        .to_string()
}

fn rev(dir: &Path, r: &str) -> String {
    String::from_utf8_lossy(&git_output(dir, &["rev-parse", r]).stdout)
        .trim()
        .to_string()
}

#[test]
fn force_reset_branch_moves_head_and_keeps_a_backup() {
    if !git_available() {
        eprintln!("git not on PATH — skipping force_reset_branch_moves_head_and_keeps_a_backup");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let first = init_repo_with_file(dir, "a.txt", b"one\n");
    std::fs::write(dir.join("a.txt"), b"two\n").unwrap();
    git_output(dir, &["commit", "-qam", "two"]);
    let second = rev(dir, "HEAD");
    let branch = String::from_utf8_lossy(&git_output(dir, &["branch", "--show-current"]).stdout)
        .trim()
        .to_string();
    let peer = Peer::Local(dir.to_path_buf());

    force_reset_branch(&peer, &branch, &first, &second, true, 1_700_000_000).expect("reset");
    assert_eq!(rev(dir, "HEAD"), first);
    assert_eq!(rev(dir, &backup_ref_name(&branch, 1_700_000_000)), second);
}

#[test]
fn force_reset_branch_reports_a_reset_that_did_not_happen() {
    if !git_available() {
        eprintln!("git not on PATH — skipping force_reset_branch_reports_a_reset_that_did_not_happen");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let head = init_repo_with_file(dir, "a.txt", b"one\n");
    let branch = String::from_utf8_lossy(&git_output(dir, &["branch", "--show-current"]).stdout)
        .trim()
        .to_string();
    let peer = Peer::Local(dir.to_path_buf());
    // The winner's commit never reached this side — the shape of a failed bundle
    // fetch. This used to be ignored and counted as applied.
    let missing = "0123456789abcdef0123456789abcdef01234567";

    let err = force_reset_branch(&peer, &branch, missing, &head, true, 1_700_000_001)
        .expect_err("a reset onto an unknown commit must fail");
    assert!(err.contains("resetting"), "{err}");
    assert_eq!(rev(dir, "HEAD"), head, "HEAD must not have moved");

    let err = force_reset_branch(&peer, &branch, missing, &head, false, 1_700_000_002)
        .expect_err("a ref move onto an unknown commit must fail");
    assert!(err.contains("moving"), "{err}");
    assert_eq!(rev(dir, &format!("refs/heads/{branch}")), head);
}

/// Make `backup_ref_name(<anything>, ts)` unwritable in `dir`: a plain ref at the
/// batch's own name leaves no room for refs below it.
fn block_backup_batch(dir: &Path, ts: u64, sha: &str) {
    let batch = format!("{}/{ts}", crate::brand::GIT_REF_BACKUP);
    assert!(git_output(dir, &["update-ref", &batch, sha]).status.success());
}

#[test]
fn force_reset_branch_does_not_move_without_its_backup() {
    if !git_available() {
        eprintln!("git not on PATH — skipping force_reset_branch_does_not_move_without_its_backup");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let first = init_repo_with_file(dir, "a.txt", b"one\n");
    std::fs::write(dir.join("a.txt"), b"two\n").unwrap();
    git_output(dir, &["commit", "-qam", "two"]);
    let second = rev(dir, "HEAD");
    let branch = String::from_utf8_lossy(&git_output(dir, &["branch", "--show-current"]).stdout)
        .trim()
        .to_string();
    let peer = Peer::Local(dir.to_path_buf());
    block_backup_batch(dir, 1_700_000_003, &first);

    let err = force_reset_branch(&peer, &branch, &first, &second, true, 1_700_000_003)
        .expect_err("a failed backup must stop the reset");
    assert!(err.contains("backing up"), "{err}");
    assert_eq!(rev(dir, "HEAD"), second, "HEAD must not have moved");
}

#[test]
fn force_move_tag_does_not_move_without_its_backup() {
    if !git_available() {
        eprintln!("git not on PATH — skipping force_move_tag_does_not_move_without_its_backup");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let first = init_repo_with_file(dir, "a.txt", b"one\n");
    git_output(dir, &["tag", "v1"]);
    std::fs::write(dir.join("a.txt"), b"two\n").unwrap();
    git_output(dir, &["commit", "-qam", "two"]);
    let second = rev(dir, "HEAD");
    let peer = Peer::Local(dir.to_path_buf());
    block_backup_batch(dir, 1_700_000_004, &first);

    let err = force_move_tag(&peer, "v1", &second, &first, 1_700_000_004)
        .expect_err("a failed backup must stop the tag move");
    assert!(err.contains("backing up"), "{err}");
    assert_eq!(rev(dir, "refs/tags/v1"), first, "the tag must not have moved");

    force_move_tag(&peer, "v1", &second, &first, 1_700_000_005).expect("move");
    assert_eq!(rev(dir, "refs/tags/v1"), second);
    assert_eq!(rev(dir, &backup_ref_name("tags/v1", 1_700_000_005)), first);
}

#[test]
fn back_up_branches_reports_a_backup_that_did_not_land() {
    if !git_available() {
        eprintln!("git not on PATH — skipping back_up_branches_reports_a_backup_that_did_not_land");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let head = init_repo_with_file(dir, "a.txt", b"one\n");
    let peer = Peer::Local(dir.to_path_buf());
    let branches = vec![RefEntry { name: "main".into(), sha: head.clone() }];

    back_up_branches(&peer, &branches, 1_700_000_006).expect("backup");
    assert_eq!(rev(dir, &backup_ref_name("main", 1_700_000_006)), head);

    block_backup_batch(dir, 1_700_000_007, &head);
    let err = back_up_branches(&peer, &branches, 1_700_000_007)
        .expect_err("a backup that did not land must stop the pairing");
    assert!(err.contains("backing up"), "{err}");
}

#[test]
fn create_tag_never_moves_a_tag_that_appeared_since_the_probe() {
    if !git_available() {
        eprintln!("git not on PATH — skipping create_tag_never_moves_a_tag_that_appeared_since_the_probe");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let first = init_repo_with_file(dir, "a.txt", b"one\n");
    git_output(dir, &["tag", "v1"]);
    std::fs::write(dir.join("a.txt"), b"two\n").unwrap();
    git_output(dir, &["commit", "-qam", "two"]);
    let second = rev(dir, "HEAD");
    let peer = Peer::Local(dir.to_path_buf());

    let err = create_tag(&peer, "v1", &second).expect_err("an existing tag is not a create");
    assert!(err.contains("creating tag"), "{err}");
    assert_eq!(rev(dir, "refs/tags/v1"), first, "the tag must not have moved");
    create_tag(&peer, "v2", &second).expect("create");
    assert_eq!(rev(dir, "refs/tags/v2"), second);
}

/// A branch create the dest refuses is an error the pass reports as blocked —
/// it used to be ignored and counted as applied — and a branch made on the
/// dest since the probe is never overwritten.
#[test]
fn create_branch_never_moves_a_branch_that_appeared_since_the_probe() {
    if !git_available() {
        eprintln!("git not on PATH — skipping create_branch_never_moves_a_branch_that_appeared_since_the_probe");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let first = init_repo_with_file(dir, "a.txt", b"one\n");
    git_output(dir, &["branch", "side"]);
    std::fs::write(dir.join("a.txt"), b"two\n").unwrap();
    git_output(dir, &["commit", "-qam", "two"]);
    let second = rev(dir, "HEAD");
    let peer = Peer::Local(dir.to_path_buf());

    let err = create_branch(&peer, "side", &second).expect_err("an existing branch is not a create");
    assert!(err.contains("creating 'side'"), "{err}");
    assert_eq!(rev(dir, "refs/heads/side"), first, "the branch must not have moved");
    create_branch(&peer, "fresh", &second).expect("create");
    assert_eq!(rev(dir, "refs/heads/fresh"), second);
}

/// A ref the initial pairing's transfer could not create is the pairing's
/// report, not dropped: `init_pairing` used to discard the transfer's
/// `blocked`, so a pairing that left a branch behind read as green. (The
/// pairing itself needs an SSH peer; this pins the translation it reports.)
#[test]
fn a_ref_the_pairing_could_not_create_is_reported() {
    let refused = TransferResult {
        blocked: Some("creating 'Feature' failed: cannot lock ref".to_string()),
        ..Default::default()
    };
    let said = pairing_left_behind(refused).expect("a refused create is reported");
    assert!(said.contains("creating 'Feature'"), "{said}");
    assert_eq!(pairing_left_behind(TransferResult { applied: 3, ..Default::default() }), None);
}

/// A fast-forward of a branch that is not checked out is guarded by the tip the
/// probe saw: one that moved since is left where it is and reported, never
/// counted as applied.
#[test]
fn fast_forward_branch_ref_reports_a_branch_that_moved_since_the_probe() {
    if !git_available() {
        eprintln!("git not on PATH — skipping fast_forward_branch_ref_reports_a_branch_that_moved_since_the_probe");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let first = init_repo_with_file(dir, "a.txt", b"one\n");
    git_output(dir, &["branch", "side"]);
    std::fs::write(dir.join("a.txt"), b"two\n").unwrap();
    git_output(dir, &["commit", "-qam", "two"]);
    let second = rev(dir, "HEAD");
    std::fs::write(dir.join("a.txt"), b"three\n").unwrap();
    git_output(dir, &["commit", "-qam", "three"]);
    let third = rev(dir, "HEAD");
    // The probe saw `side` at `first`; something moved it on since.
    git_output(dir, &["branch", "-f", "side", &second]);
    let peer = Peer::Local(dir.to_path_buf());

    let err = fast_forward_branch_ref(&peer, "side", &third, &first).expect_err("a stale old value");
    assert!(err.contains("fast-forwarding 'side'"), "{err}");
    assert_eq!(rev(dir, "refs/heads/side"), second, "the moved branch stays where it is");
    fast_forward_branch_ref(&peer, "side", &third, &second).expect("fast-forward");
    assert_eq!(rev(dir, "refs/heads/side"), third);
}

/// A lockstep state file that does not parse is never replaced by the
/// default-derived state a later save carries; a readable one is.
#[test]
fn save_state_never_replaces_an_unreadable_state_file() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let path = tmp.path().join("git_peer.json");
    let newer = r#"{"enabled":true,"localAuthoritative":true,"status":"fromANewerBuild","detail":null}"#;
    std::fs::write(&path, newer).unwrap();
    assert!(save_state_at(&path, &GitPeerState::default()).is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), newer);

    std::fs::remove_file(&path).unwrap();
    let on = GitPeerState { enabled: true, local_authoritative: true, ..GitPeerState::default() };
    save_state_at(&path, &on).unwrap();
    let back: GitPeerState = crate::storage::read_json(&path).unwrap();
    assert!(back.enabled && back.local_authoritative);
    save_state_at(&path, &GitPeerState::default()).unwrap();
    let back: GitPeerState = crate::storage::read_json(&path).unwrap();
    assert!(!back.enabled);
}

#[test]
fn dirty_tracked_reads_a_short_non_ascii_status_line_without_panicking() {
    assert!(is_dirty_tracked("?é"));
    assert!(!is_dirty_tracked("?? new.txt\n"));
    assert!(is_dirty_tracked(" M a.txt\n"));
}

#[test]
fn dirty_tracked_paths_names_tracked_edits_only() {
    if !git_available() {
        eprintln!("git not on PATH — skipping dirty_tracked_paths_names_tracked_edits_only");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    init_repo_with_file(dir, "a.txt", b"one\n");
    std::fs::write(dir.join("a.txt"), b"edited\n").unwrap();
    std::fs::write(dir.join("new.txt"), b"untracked\n").unwrap();
    assert_eq!(dirty_tracked_paths(&Peer::Local(dir.to_path_buf())), vec!["a.txt"]);
}

#[test]
fn name_list_caps_and_counts_the_rest() {
    assert_eq!(name_list(&[], 3, ": "), "");
    let paths: Vec<String> = ["a", "b", "c", "d"].iter().map(|s| s.to_string()).collect();
    assert_eq!(name_list(&paths, 2, ": "), ": a, b (+2 more)");
    assert_eq!(name_list(&paths[..1], 2, ": "), ": a");
}

#[test]
fn local_authoritative_defaults_off_for_older_state_files() {
    let old = r#"{"enabled":true,"status":"synchronized","detail":null,"localHead":null,"remoteHead":null,"lastSyncTs":null}"#;
    let s: GitPeerState = serde_json::from_str(old).expect("older state parses");
    assert!(s.enabled);
    assert!(!s.local_authoritative);
}

#[test]
fn reset_collisions_flags_only_the_differing_source_tracked_path() {
    if !git_available() {
        eprintln!("git not on PATH — skipping reset_collisions_flags_only_the_differing_source_tracked_path");
        return;
    }
    let src_tmp = tempfile::tempdir().expect("tempdir");
    let sha = init_repo_with_file(src_tmp.path(), "keep.txt", b"committed content\n");
    let source = Peer::Local(src_tmp.path().to_path_buf());

    let dst_tmp = tempfile::tempdir().expect("tempdir");
    let dst = dst_tmp.path();
    crate::paths::command_no_window("git")
        .args(["init", "-q", "."])
        .current_dir(dst)
        .output()
        .expect("git init");
    // Differs from what the target sha tracks → at risk.
    std::fs::write(dst.join("keep.txt"), b"MY UNSAVED WORK\n").unwrap();
    // Untracked but not something the source's tree even mentions → never at risk.
    std::fs::write(dst.join("other.txt"), b"unrelated\n").unwrap();
    let dest = Peer::Local(dst.to_path_buf());

    assert_eq!(reset_collisions(&source, &dest, &sha).unwrap(), vec!["keep.txt"]);
    // A side git cannot list is not a side without collisions.
    let gone = Peer::Local(std::env::temp_dir().join("no-such-repo-for-reset-collisions"));
    assert!(reset_collisions(&gone, &dest, &sha).is_err());
    assert!(reset_collisions(&source, &gone, &sha).is_err());
}

#[test]
fn reset_collisions_allows_byte_identical_untracked_files() {
    if !git_available() {
        eprintln!(
            "git not on PATH — skipping reset_collisions_allows_byte_identical_untracked_files"
        );
        return;
    }
    let src_tmp = tempfile::tempdir().expect("tempdir");
    let sha = init_repo_with_file(src_tmp.path(), "keep.txt", b"committed content\n");
    let source = Peer::Local(src_tmp.path().to_path_buf());

    let dst_tmp = tempfile::tempdir().expect("tempdir");
    let dst = dst_tmp.path();
    crate::paths::command_no_window("git")
        .args(["init", "-q", "."])
        .current_dir(dst)
        .output()
        .expect("git init");
    std::fs::write(dst.join("keep.txt"), b"committed content\n").unwrap();
    let dest = Peer::Local(dst.to_path_buf());

    assert!(
        reset_collisions(&source, &dest, &sha).unwrap().is_empty(),
        "byte-identical untracked content is a no-op for reset --hard, not a collision"
    );
}

#[test]
fn reset_collisions_within_a_single_peer_detects_the_restore_backup_case() {
    // `restore_backup` calls this with source_peer == dest_peer: the backup ref
    // and the untracked collision live on the same repo.
    if !git_available() {
        eprintln!("git not on PATH — skipping reset_collisions_within_a_single_peer_detects_the_restore_backup_case");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let backup_sha = init_repo_with_file(dir, "secret.env", b"old committed secret\n");
    let git = |args: &[&str]| {
        crate::paths::command_no_window("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git")
    };
    // A later commit untracks the path (the shape restoring an OLDER backup onto
    // a repo that has since moved on produces), then the now-untracked file is
    // edited — real, never-committed work sitting where the backup would land it.
    git(&["rm", "-q", "--cached", "secret.env"]);
    git(&["commit", "-qm", "untrack secret"]);
    std::fs::write(dir.join("secret.env"), b"NEW LOCAL WORK\n").unwrap();

    let peer = Peer::Local(dir.to_path_buf());
    assert_eq!(
        reset_collisions(&peer, &peer, &backup_sha).unwrap(),
        vec!["secret.env"]
    );
}

#[test]
fn state_default_is_disabled_and_never_synced() {
    let s = GitPeerState::default();
    assert!(!s.enabled);
    assert_eq!(s.status, SyncStatus::NeverSynced);
}

/// Green needs a finished pass that saw a commit on both sides; a red or a
/// disconnected state is left as it is.
#[test]
fn a_green_nothing_computed_reads_as_never_synced() {
    let head = |sha: &str| Some(HeadRef::Branch { name: "main".into(), sha: sha.into() });
    let green = GitPeerState {
        status: SyncStatus::Synchronized,
        last_sync_ts: Some(7),
        local_head: head("a"),
        remote_head: head("a"),
        ..Default::default()
    };
    assert_eq!(green.clone().honest().status, SyncStatus::Synchronized);
    for never in [
        GitPeerState { last_sync_ts: None, ..green.clone() },
        GitPeerState { remote_head: None, ..green.clone() },
        GitPeerState { remote_head: Some(HeadRef::Unborn), ..green.clone() },
        GitPeerState { local_head: Some(HeadRef::Unborn), ..green.clone() },
    ] {
        assert_eq!(never.honest().status, SyncStatus::NeverSynced);
    }
    for status in [SyncStatus::Desynchronized, SyncStatus::Disconnected, SyncStatus::Syncing] {
        assert_eq!(GitPeerState { status, ..Default::default() }.honest().status, status);
    }
}

/// On disk a never-synced state is the `synchronized` an older build can read.
#[test]
fn a_never_synced_state_is_stored_in_words_every_build_reads() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("git_peer.json");
    save_state_at(&path, &GitPeerState { enabled: true, ..Default::default() }).unwrap();
    let json = std::fs::read_to_string(&path).unwrap();
    assert!(json.contains("\"synchronized\"") && !json.contains("neverSynced"), "{json}");
    let back: GitPeerState = crate::storage::read_json(&path).unwrap();
    assert!(back.enabled);
    assert_eq!(back.honest().status, SyncStatus::NeverSynced);
}

/// `local_pending` from local git alone: commits past the host's last seen HEAD,
/// uncommitted tracked files, whether a file is tracked.
#[test]
fn pending_counts_what_only_the_mirror_holds() {
    if !git_available() {
        eprintln!("git not on PATH — skipping pending_counts_what_only_the_mirror_holds");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("mirror");
    std::fs::create_dir(&dir).unwrap();
    let peer = Peer::Local(dir.clone());
    let git = |args: &[&str]| assert!(peer.run(args).expect("git").status.success(), "{args:?}");
    git(&["init", "-q", "."]);
    git(&["config", "user.email", "t@example.invalid"]);
    git(&["config", "user.name", "t"]);
    std::fs::write(dir.join("a.txt"), b"a").unwrap();
    std::fs::write(dir.join("b.txt"), b"b").unwrap();
    git(&["add", "."]);
    git(&["commit", "-qm", "one"]);
    let first = peer.answer(&["rev-parse", "HEAD"]).unwrap();
    let state = |sha: &str| GitPeerState {
        enabled: true,
        status: SyncStatus::Synchronized,
        remote_head: Some(HeadRef::Branch { name: "main".into(), sha: sha.into() }),
        ..Default::default()
    };
    let p = pending_of(&peer, state(&first), Some("a.txt"));
    assert_eq!((p.ahead, p.uncommitted, p.tracked), (Some(0), Some(0), Some(true)));

    std::fs::write(dir.join("a.txt"), b"a2").unwrap();
    git(&["commit", "-qam", "two"]);
    std::fs::write(dir.join("a.txt"), b"a3").unwrap();
    git(&["mv", "b.txt", "c.txt"]);
    std::fs::write(dir.join("new.slurm"), b"#SBATCH").unwrap();
    let p = pending_of(&peer, state(&first), Some("new.slurm"));
    assert_eq!((p.ahead, p.uncommitted, p.tracked), (Some(1), Some(2), Some(false)));

    // Nothing seen on the host, a commit of its own this side lacks, or a value that
    // is no object name at all: unknown, never zero.
    assert_eq!(pending_of(&peer, GitPeerState::default(), None).ahead, None);
    assert_eq!(pending_of(&peer, state("0123456789012345678901234567890123456789"), None).ahead, None);
    assert_eq!(pending_of(&peer, state("--output=x"), None).ahead, None);
    assert!(!dir.join("x..HEAD").exists());
}

/// The folders the pairing check lists: those of tracked files and their parents,
/// never a dataset beside them.
/// A host folder that cannot be listed fails the check instead of reading as empty:
/// pairing would `reset --hard` over the files nobody saw. Folders no tracked file
/// lives in are never listed, so theirs cannot fail it.
#[tokio::test]
async fn a_host_folder_that_cannot_be_listed_is_not_an_empty_one() {
    use sftp::SyncKind;
    let raw = |name: &str, kind, size| sftp::RawEntry {
        name: name.into(),
        kind,
        size,
        modified_secs: None,
        mode: None,
    };
    let source: HashMap<String, Fingerprint> =
        [("top.txt".to_string(), fp(3, Some("aaa"))), ("src/a.txt".to_string(), fp(5, Some("bbb")))].into();
    let list = |broken: &'static str| {
        move |dir: String| async move {
            if dir == broken {
                return Err(format!("no permission on '{dir}'"));
            }
            match dir.as_str() {
                "" => Ok(vec![
                    raw("top.txt", SyncKind::File, 4),
                    raw("host-only.txt", SyncKind::File, 1),
                    raw("src", SyncKind::Dir, 0),
                    raw("dataset", SyncKind::Dir, 0),
                ]),
                "src" => Ok(vec![raw("a.txt", SyncKind::File, 5)]),
                other => Err(format!("'{other}' must not be listed")),
            }
        }
    };
    let found = host_pairing_dest(&source, list("dataset")).await.unwrap();
    let mut names: Vec<&str> = found.keys().map(String::as_str).collect();
    names.sort();
    assert_eq!(names, ["src/a.txt", "top.txt"]);
    assert_eq!(found["top.txt"].size, 4);
    for broken in ["", "src"] {
        assert!(host_pairing_dest(&source, list(broken)).await.is_err(), "{broken:?}");
    }
}

#[test]
fn the_mirror_check_tells_a_missing_file_from_an_unreadable_one() {
    let tmp = tempfile::tempdir().unwrap();
    std::fs::write(tmp.path().join("top.txt"), b"1234").unwrap();
    let source: HashMap<String, Fingerprint> =
        [("top.txt".to_string(), fp(3, None)), ("src/gone.txt".to_string(), fp(5, None))].into();
    let found = mirror_pairing_dest(&source, tmp.path()).unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found["top.txt"].size, 4);
    assert!(mirror_pairing_dest(&source, &tmp.path().join("no-mirror")).unwrap().is_empty());
    // A file where a tracked folder goes: pairing would replace it, so it is no "missing".
    if cfg!(unix) {
        std::fs::write(tmp.path().join("src"), b"a file").unwrap();
        assert!(mirror_pairing_dest(&source, tmp.path()).is_err());
    }
}

#[test]
fn parent_dirs_names_only_the_way_to_tracked_files() {
    let paths: Vec<String> = ["README.md", "src/a/b.py", "src/a/c.py", "docs/x.md"].map(String::from).into();
    let mut dirs: Vec<&str> = parent_dirs(paths.iter()).into_iter().collect();
    dirs.sort();
    assert_eq!(dirs, ["docs", "src", "src/a"]);
}

/// A script the window wrote to both sides and the user then commits here unchanged:
/// the host's untracked twin does not hold the fast-forward up.
#[test]
fn an_identical_untracked_script_on_the_host_never_blocks_its_commit() {
    if !git_available() {
        eprintln!("git not on PATH — skipping an_identical_untracked_script_on_the_host_never_blocks_its_commit");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let (here, host) = (tmp.path().join("here"), tmp.path().join("host"));
    std::fs::create_dir(&here).unwrap();
    let git = |dir: &Path, args: &[&str]| {
        let out = Peer::Local(dir.to_path_buf()).run(args).expect("git");
        (out.status.success(), String::from_utf8_lossy(&out.stderr).to_string())
    };
    for args in [&["init", "-q", "."][..], &["config", "user.email", "t@example.invalid"], &["config", "user.name", "t"]] {
        assert!(git(&here, args).0, "{args:?}");
    }
    std::fs::write(here.join("README.md"), b"r").unwrap();
    assert!(git(&here, &["add", "."]).0);
    assert!(git(&here, &["commit", "-qm", "scaffold"]).0);
    // Git for Windows turns `core.autocrlf` on, which would check the script out
    // with CRLF: the clone pins it off, as the host's Linux git has it.
    assert!(git(tmp.path(), &["clone", "-q", "--config", "core.autocrlf=false", "here", "host"]).0);

    let script = b"#!/bin/bash\n#SBATCH --time=1\n";
    std::fs::write(here.join("job.slurm"), script).unwrap();
    std::fs::write(host.join("job.slurm"), script).unwrap();
    assert!(git(&here, &["add", "."]).0);
    assert!(git(&here, &["commit", "-qm", "job"]).0);
    let sha = Peer::Local(here.clone()).answer(&["rev-parse", "HEAD"]).unwrap();
    assert!(git(&host, &["fetch", "-q", "origin"]).0);
    let (ok, stderr) = git(&host, &["merge", "--ff-only", &sha]);
    assert!(!ok, "git refuses even an identical file");
    let cleared = retry_ff_clearing_identical(&Peer::Local(host.clone()), &sha, &stderr, &HashSet::new());
    assert!(matches!(cleared, FfRetry::Cleared(ref p) if p == &["job.slurm"]));
    assert_eq!(Peer::Local(host.clone()).answer(&["rev-parse", "HEAD"]).unwrap(), sha);
    assert_eq!(std::fs::read(host.join("job.slurm")).unwrap(), script);
}

/// The lockstep task's schedule, driven with counters for effects.
struct LoopProbe {
    tagged: std::sync::atomic::AtomicBool,
    /// Every pass, `true` = the forced first one.
    passes: std::sync::Mutex<Vec<bool>>,
    sig: std::sync::Mutex<String>,
    fan_outs: std::sync::atomic::AtomicUsize,
    attached: std::sync::atomic::AtomicUsize,
    /// The window's Commit action marked the next burst (taken by the loop).
    user_commit: std::sync::atomic::AtomicBool,
    /// Every `waiting` call: `Some(left)` a pass held, `None` the hold over.
    waits: std::sync::Mutex<Vec<Option<Duration>>>,
    tx: mpsc::UnboundedSender<()>,
    cancel: Arc<Notify>,
}

impl LoopProbe {
    const POLL: Duration = Duration::from_millis(40);

    fn start(tagged: bool) -> (Arc<Self>, tokio::task::JoinHandle<()>) {
        Self::start_with(tagged, Duration::ZERO)
    }

    /// With `hpc_gap` between ref-move passes on a tagged host.
    fn start_with(tagged: bool, hpc_gap: Duration) -> (Arc<Self>, tokio::task::JoinHandle<()>) {
        use std::sync::atomic::Ordering::SeqCst;
        let (tx, mut rx) = mpsc::unbounded_channel();
        let probe = Arc::new(LoopProbe {
            tagged: tagged.into(),
            passes: Default::default(),
            sig: std::sync::Mutex::new("hmain=a|b:main:a|0".into()),
            fan_outs: Default::default(),
            attached: Default::default(),
            user_commit: Default::default(),
            waits: Default::default(),
            tx,
            cancel: Arc::new(Notify::new()),
        });
        let p = probe.clone();
        let join = tokio::spawn(async move {
            lockstep_loop(
                LoopTimes { poll: Self::POLL, debounce: Duration::from_millis(5), hpc_gap },
                &mut rx,
                &p.cancel,
                || p.tagged.load(SeqCst),
                || p.user_commit.swap(false, SeqCst),
                |left| p.waits.lock().unwrap().push(left),
                || {
                    p.attached.fetch_add(1, SeqCst);
                },
                || async { p.sig.lock().unwrap().clone() },
                |forced| {
                    p.passes.lock().unwrap().push(forced);
                    async { true }
                },
                || async {
                    p.fan_outs.fetch_add(1, SeqCst);
                },
            )
            .await;
        });
        (probe, join)
    }

    fn git_event(&self, sig: &str) {
        *self.sig.lock().unwrap() = sig.into();
        self.tx.send(()).unwrap();
    }

    fn passes(&self) -> Vec<bool> {
        self.passes.lock().unwrap().clone()
    }

    async fn polls(n: u32) {
        tokio::time::sleep(Self::POLL * n).await;
    }

    async fn until(&self, what: &str, done: impl Fn(&Self) -> bool) {
        for _ in 0..200 {
            if done(self) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("never: {what} ({:?})", self.passes());
    }
}

/// A host tagged HPC: one pass on connect, one per commit here, none on a timer.
#[tokio::test]
async fn a_tagged_host_syncs_on_connect_and_commit_but_never_on_the_poll() {
    let (p, task) = LoopProbe::start(true);
    p.until("the first pass", |p| p.passes() == [true]).await;
    p.until("its fan-out", |p| p.fan_outs.load(std::sync::atomic::Ordering::SeqCst) == 1).await;
    LoopProbe::polls(6).await;
    assert_eq!(p.passes(), [true], "a tick contacted the host");
    // The ticks still keep the local watcher attached.
    assert!(p.attached.load(std::sync::atomic::Ordering::SeqCst) > 2);

    // An edit git noticed is not a commit.
    p.git_event("hmain=a|b:main:a|1");
    LoopProbe::polls(4).await;
    assert_eq!(p.passes(), [true]);

    p.git_event("hmain=b|b:main:b|0");
    p.until("the commit's pass", |p| p.passes() == [true, false]).await;
    // Whatever that pass came to, nothing retries it.
    LoopProbe::polls(6).await;
    assert_eq!(p.passes(), [true, false]);
    p.cancel.notify_one();
    task.await.unwrap();
}

/// Gap 161 (todo #2492): on a tagged host an agent committing in a loop gets one
/// pass per window, not one a second. A burst of ref moves runs one pass; moves
/// right after it are held (and said to wait), then carried by one pass no sooner
/// than the window allows; the window's own Commit action still syncs at once.
#[tokio::test]
async fn a_tagged_host_runs_ref_move_passes_at_most_once_per_window() {
    use std::sync::atomic::Ordering::SeqCst;
    let gap = Duration::from_millis(600);
    let (p, task) = LoopProbe::start_with(true, gap);
    p.until("the connect pass", |p| p.passes() == [true]).await;
    p.until("its fan-out", |p| p.fan_outs.load(SeqCst) == 1).await;
    // A burst of commits: one pass.
    for sha in ["b", "c", "d"] {
        p.git_event(&format!("hmain={sha}|b:main:{sha}|0"));
    }
    p.until("the burst's pass", |p| p.passes() == [true, false]).await;
    let first = tokio::time::Instant::now();
    // More commits right after: held, and the status says so.
    for sha in ["e", "f", "g", "h"] {
        p.git_event(&format!("hmain={sha}|b:main:{sha}|0"));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    p.until("the hold is said", |p| p.waits.lock().unwrap().first().is_some_and(Option::is_some)).await;
    LoopProbe::polls(4).await;
    assert_eq!(p.passes(), [true, false], "a pass ran inside the window");
    // The window ends: one pass carries every held move.
    p.until("the held pass", |p| p.passes().len() == 3).await;
    assert!(first.elapsed() >= gap - Duration::from_millis(50), "the second pass came after {:?}", first.elapsed());
    p.until("the hold is over", |p| p.waits.lock().unwrap().last() == Some(&None)).await;
    assert_eq!(p.waits.lock().unwrap().iter().filter(|w| w.is_some()).count(), 1, "one hold for the whole window");
    LoopProbe::polls(4).await;
    assert_eq!(p.passes().len(), 3);
    // A commit through the window's own Commit action does not wait.
    p.user_commit.store(true, SeqCst);
    p.git_event("hmain=i|b:main:i|0");
    p.until("the user's commit syncs", |p| p.passes().len() == 4).await;
    assert!(p.waits.lock().unwrap().iter().filter(|w| w.is_some()).count() == 1);
    // An agent's commit right after it waits again.
    p.git_event("hmain=j|b:main:j|0");
    p.until("held again", |p| p.waits.lock().unwrap().iter().filter(|w| w.is_some()).count() == 2).await;
    assert_eq!(p.passes().len(), 4);
    p.cancel.notify_one();
    task.await.unwrap();
}

/// Untagged, the window does not exist: every ref move passes as before.
#[tokio::test]
async fn an_untagged_host_has_no_ref_move_window() {
    let (p, task) = LoopProbe::start_with(false, Duration::from_secs(600));
    p.until("the connect pass", |p| p.passes().first() == Some(&true)).await;
    let before = p.passes().len();
    p.git_event("hmain=b|b:main:b|0");
    p.until("the commit's pass", |p| p.passes().len() > before).await;
    let before = p.passes().len();
    p.git_event("hmain=c|b:main:c|0");
    p.until("the next commit's pass", |p| p.passes().len() > before).await;
    assert!(p.waits.lock().unwrap().is_empty());
    p.cancel.notify_one();
    task.await.unwrap();
}

/// The tag is read live, both ways: tagging stops the poll without ending the task,
/// untagging starts it.
#[tokio::test]
async fn tagging_and_untagging_take_effect_mid_session() {
    use std::sync::atomic::Ordering::SeqCst;
    let (p, task) = LoopProbe::start(false);
    p.until("a poll", |p| p.passes().len() >= 4).await;
    p.tagged.store(true, SeqCst);
    LoopProbe::polls(2).await;
    let at_tag = p.passes().len();
    LoopProbe::polls(5).await;
    assert_eq!(p.passes().len(), at_tag, "the poll ran on after the tag");
    p.git_event("hmain=b|b:main:b|0");
    p.until("a commit still syncs", |p| p.passes().len() == at_tag + 1).await;
    p.tagged.store(false, SeqCst);
    p.until("the poll is back", |p| p.passes().len() > at_tag + 2).await;
    assert!(!task.is_finished());
    p.cancel.notify_one();
    task.await.unwrap();
}

#[test]
fn state_roundtrips_camelcase() {
    let s = GitPeerState {
        enabled: true,
        local_authoritative: false,
        status: SyncStatus::Desynchronized,
        detail: Some("Diverged: main".into()),
        local_head: Some(HeadRef::Branch {
            name: "main".into(),
            sha: "a".into(),
        }),
        remote_head: Some(HeadRef::Detached { sha: "b".into() }),
        last_sync_ts: Some(42),
        local_subject: Some("Fix it".into()),
        remote_subject: None,
        pairing_conflict: Some(PairingConflict {
            source_is_local: true,
            paths: vec!["README.md".into()],
        }),
        untracked_block: Some(UntrackedBlock {
            on_host: true,
            branch: "main".into(),
            paths: vec!["bench/main.cpp".into()],
        }),
        local_sig: None,
        remote_sig: None,
    };
    let json = serde_json::to_string(&s).unwrap();
    assert!(json.contains("\"lastSyncTs\":42"));
    assert!(json.contains("\"localHead\""));
    assert!(json.contains("\"kind\":\"branch\""));
    assert!(json.contains("\"desynchronized\""));
    assert!(json.contains("\"pairingConflict\""));
    assert!(json.contains("\"sourceIsLocal\":true"));
    let back: GitPeerState = serde_json::from_str(&json).unwrap();
    assert_eq!(back.status, SyncStatus::Desynchronized);
    assert_eq!(
        back.remote_head,
        Some(HeadRef::Detached { sha: "b".into() })
    );
    assert_eq!(back.pairing_conflict.unwrap().paths, vec!["README.md"]);
}

#[test]
fn state_from_before_28p_still_loads() {
    // Every field #28p added is `#[serde(default)]`, so a `git_peer.json` written by
    // the shipped #28n build keeps working instead of resetting the opt-in.
    let old = r#"{"enabled":true,"status":"synchronized","detail":null,
                      "localHead":{"kind":"unborn"},"remoteHead":null,"lastSyncTs":7}"#;
    let s: GitPeerState = serde_json::from_str(old).unwrap();
    assert!(s.enabled);
    assert_eq!(s.status, SyncStatus::Synchronized);
    assert!(s.pairing_conflict.is_none() && s.local_sig.is_none());
}

// ── The half-seeded host: `git init` ran, the checkout never did ─────────
//
// Live failure (DemoProj, extend-local-to-remote): the host ended up holding a
// `.git` and an empty working tree, permanently, and the pill blamed a branch that
// existed on neither side ("the mirror is on 'transfer-learning', the host is on
// 'master'"). Three bugs in series; one test each, plus the gate that repairs it.

/// Bug 1. `git rev-parse HEAD` on an unborn repo prints the literal `HEAD` to
/// **stdout** and reports the failure only in its exit status. `PROBE_SCRIPT`
/// discarded that status, so `parse_head` was handed `("master", "HEAD")` and built
/// `Branch { name: "master", sha: "HEAD" }` — a branch nobody has, at a sha that is
/// not a sha. `parse_head` now demands a real object name, so no probe, however
/// broken, can fabricate a checked-out branch again.
#[test]
fn parse_head_never_invents_a_branch_from_a_non_sha() {
    assert_eq!(parse_head("master", "HEAD"), HeadRef::Unborn);
    assert_eq!(parse_head("", "HEAD"), HeadRef::Unborn);
    assert_eq!(parse_head("main", ""), HeadRef::Unborn);
    assert_eq!(parse_head("main", "not-a-sha"), HeadRef::Unborn);
    // …while a real head still parses exactly as before.
    assert_eq!(
        parse_head("main", "abc123"),
        HeadRef::Branch {
            name: "main".into(),
            sha: "abc123".into()
        }
    );
    assert_eq!(
        parse_head("", "abc123"),
        HeadRef::Detached {
            sha: "abc123".into()
        }
    );
}

/// Bug 1, at the level that actually shipped. `parse_probe_block_tolerates_empty_
/// sections_and_a_non_repo` already asserted "unborn → `HeadRef::Unborn`", and passed
/// throughout — because it *synthesized* the block by hand with an empty sha section,
/// encoding the very assumption that was false. So: drive the real `PROBE_SCRIPT`
/// through a real `sh` against a real `git init`ed repo, and read what git actually
/// prints. This is the test that would have caught it.
#[cfg(unix)]
#[test]
fn probe_script_reports_a_real_unborn_repo_as_unborn() {
    if !git_available() {
        eprintln!("git not on PATH — skipping probe_script_reports_a_real_unborn_repo");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    crate::paths::command_no_window("git")
        .args(["init", "-q", "-b", "master", "."])
        .current_dir(dir)
        .output()
        .expect("git init");

    let snap = parse_probe_block(&run_sh(dir, PROBE_SCRIPT)).expect("parses");
    assert!(snap.is_repo, "a bare `git init` IS a repo…");
    assert_eq!(
        snap.head,
        Some(HeadRef::Unborn),
        "…but its HEAD is unborn — NOT `Branch {{ name: \"master\", sha: \"HEAD\" }}`"
    );
    assert!(snap.branches.is_empty() && snap.head_subject.is_none());
    // The batched remote probe and the per-command local one must agree about what
    // unborn looks like, or the bug simply moves to whichever path a peer takes.
    assert_eq!(
        snap.head,
        probe_per_command(&Peer::Local(dir.to_path_buf())).head
    );
    // And the whole point: this side is not seeded, so it is still pairable.
    assert!(!is_seeded(&snap));
}

/// Bug 2. The pairing gate keyed on `is_repo`, but `git init` is pairing's own first
/// step — so a seed that died after it flipped the gate shut behind itself. The dest
/// was a repo forever after, "exactly one side is a repo" never fired again, and the
/// steady-state path only ever moves refs (`update-ref`); it never positions HEAD or
/// checks out. Hence: objects and refs on the host, empty tree, forever.
#[test]
fn a_bare_git_init_is_not_seeded_and_stays_pairable() {
    let unborn = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Unborn),
        ..Default::default()
    };
    let seeded = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Branch {
            name: "transfer-learning".into(),
            sha: "a5b535d".into(),
        }),
        branches: vec![RefEntry {
            name: "transfer-learning".into(),
            sha: "a5b535d".into(),
        }],
        ..Default::default()
    };
    let absent = PeerSnapshot::default();

    assert!(!is_seeded(&absent), "not a repo");
    assert!(!is_seeded(&unborn), "a repo, but nothing is checked out");
    assert!(is_seeded(&seeded));
    assert!(is_seeded(&PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Detached {
            sha: "abc123".into()
        }),
        ..Default::default()
    }));

    // The live case: mirror seeded, host `git init`ed and never checked out.
    assert_eq!(
        pair_plan(&seeded, &unborn),
        PairPlan::Pair {
            source_is_local: true
        },
        "the half-seeded host must be re-paired, not treated as a peer"
    );
    // Under the old `is_repo` gate this was `Sync` — which moved refs and never a
    // single file, which is exactly how it wedged.
    assert!(
        seeded.is_repo && unborn.is_repo,
        "…and both ARE repos, which is the trap"
    );

    assert_eq!(
        pair_plan(&seeded, &absent),
        PairPlan::Pair {
            source_is_local: true
        }
    );
    assert_eq!(
        pair_plan(&absent, &seeded),
        PairPlan::Pair {
            source_is_local: false
        }
    );
    assert_eq!(pair_plan(&seeded, &seeded), PairPlan::Sync);
    assert_eq!(pair_plan(&absent, &absent), PairPlan::Nothing);
    assert_eq!(
        pair_plan(&unborn, &unborn),
        PairPlan::Nothing,
        "nothing to move either way"
    );
}

/// The nastiest shape of bug 2: the refs DID land (the steady-state pass creates them
/// with `update-ref`), so the host looks populated by every measure except the only
/// one that matters — whether anything is checked out. A gate that looked at branches
/// rather than HEAD would call this seeded and wedge exactly as before.
#[test]
fn a_host_with_refs_but_no_checkout_is_still_unseeded() {
    let mirror = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Branch {
            name: "transfer-learning".into(),
            sha: "a5b535d".into(),
        }),
        branches: vec![RefEntry {
            name: "transfer-learning".into(),
            sha: "a5b535d".into(),
        }],
        ..Default::default()
    };
    // Every ref arrived; HEAD is still unborn. Empty working tree.
    let host = PeerSnapshot {
        is_repo: true,
        head: Some(HeadRef::Unborn),
        branches: vec![
            RefEntry {
                name: "transfer-learning".into(),
                sha: "a5b535d".into(),
            },
            RefEntry {
                name: "main".into(),
                sha: "64bd1c3".into(),
            },
        ],
        ..Default::default()
    };
    assert!(!is_seeded(&host), "refs are not a checkout");
    assert_eq!(
        pair_plan(&mirror, &host),
        PairPlan::Pair {
            source_is_local: true
        }
    );
}

/// Bug 3's other half: a half-seeded side must never be able to *early-out* of the
/// very pass that would repair it. `can_early_out` now gates on both sides being
/// seeded, not on both being repos.
#[test]
fn early_out_never_skips_a_half_seeded_side() {
    let prior = GitPeerState {
        status: SyncStatus::Synchronized,
        local_sig: Some("sig".into()),
        remote_sig: Some("sig".into()),
        ..Default::default()
    };
    assert!(
        can_early_out(&prior, "sig", "sig", true, false),
        "both seeded + green + unmoved → skip, as before"
    );
    assert!(
        !can_early_out(&prior, "sig", "sig", false, false),
        "a side that was never checked out must always be re-examined"
    );
}

/// The constraint on the repair: it must never cost the user a local file. When the
/// mirror is the unseeded side, pairing writes *it* — so the D3 collision guard is
/// what stands between `reset --hard` and the user's untracked work, and it must fail
/// CLOSED. A dest file that cannot be proven byte-identical to what the source would
/// write over it (`hash: None` — the hash could not be computed) is a conflict, which
/// blocks the pairing and raises the prompt instead of clobbering.
#[test]
fn pairing_into_the_mirror_refuses_to_clobber_unproven_local_files() {
    let source: HashMap<String, Fingerprint> = [
        (
            "README.md".to_string(),
            Fingerprint {
                size: 10,
                hash: Some("aaa".into()),
            },
        ),
        (
            "src/a.rs".to_string(),
            Fingerprint {
                size: 20,
                hash: Some("bbb".into()),
            },
        ),
    ]
    .into_iter()
    .collect();

    // Same path, same size, but the hash could not be established → NOT provably
    // identical → refused rather than overwritten.
    let unproven: HashMap<String, Fingerprint> = [(
        "README.md".to_string(),
        Fingerprint {
            size: 10,
            hash: None,
        },
    )]
    .into_iter()
    .collect();
    assert_eq!(
        pairing_collisions(&source, &unproven),
        vec!["README.md".to_string()]
    );

    // Differing content → refused.
    let differs: HashMap<String, Fingerprint> = [(
        "src/a.rs".to_string(),
        Fingerprint {
            size: 20,
            hash: Some("zzz".into()),
        },
    )]
    .into_iter()
    .collect();
    assert_eq!(
        pairing_collisions(&source, &differs),
        vec!["src/a.rs".to_string()]
    );

    // Byte-identical → adopting it is a no-op, so pairing proceeds (the intended
    // "the mirror already holds these files" path).
    let identical: HashMap<String, Fingerprint> = [(
        "README.md".to_string(),
        Fingerprint {
            size: 10,
            hash: Some("aaa".into()),
        },
    )]
    .into_iter()
    .collect();
    assert!(pairing_collisions(&source, &identical).is_empty());

    // A local file the source does not track is not a collision at all — and
    // `reset --hard` never removes untracked paths, so it survives the pairing.
    let untracked: HashMap<String, Fingerprint> = [(
        "data/big.npz".to_string(),
        Fingerprint {
            size: 999,
            hash: None,
        },
    )]
    .into_iter()
    .collect();
    assert!(pairing_collisions(&source, &untracked).is_empty());
}

/// A remote-only project (a VM included) has no mirror for lockstep to pair: every
/// mirror-touching lockstep command refuses with the sentinel, and `start` no-ops.
#[test]
fn lockstep_refuses_a_remote_only_project() {
    let spec = |extra: serde_json::Value| -> RemoteSpec {
        let mut v = serde_json::json!({ "host": "host.example", "remote_path": "/srv/p" });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    };
    assert_eq!(lockstep_refusal(&spec(serde_json::json!({}))), None);
    assert_eq!(lockstep_refusal(&spec(serde_json::json!({ "remote_only": false }))), None);
    for posture in [serde_json::json!({ "remote_only": true }), serde_json::json!({ "vm": true })] {
        let refusal = lockstep_refusal(&spec(posture.clone())).unwrap_or_default();
        assert!(refusal.starts_with(concat!(crate::app_upper!(), "_REMOTE_ONLY:")), "{posture}: {refusal}");
    }
}

/// `Peer::Remote` runs its background verbs (`status`, `checkout`, `merge`,
/// `commit`) hardened like `Peer::Local`: hooks pinned off and no fsmonitor, all as
/// `-c` pairs before the verb, which is followed by the caller's args unchanged.
#[test]
fn the_remote_peer_runs_git_hardened_with_hooks_off() {
    let args = remote_git_args(&["merge", "--ff-only", "-q", "abc123"]);
    let verb = args.iter().position(|a| a == "merge").expect("the verb survives");
    assert_eq!(&args[verb..], ["merge", "--ff-only", "-q", "abc123"]);
    let pairs = &args[..verb];
    assert!(pairs.len().is_multiple_of(2) && pairs.chunks(2).all(|p| p[0] == "-c"), "{pairs:?}");
    let has = |kv: &str| pairs.chunks(2).any(|p| p[1] == kv);
    assert!(has("core.hooksPath="), "hooks off: {pairs:?}");
    assert!(has("core.fsmonitor=false"), "{pairs:?}");
    assert!(has("protocol.ext.allow=never"), "{pairs:?}");
    // Byte-identical to what the local arm hands git, so both parse the same.
    assert_eq!(args, crate::services::git_hardened::hardened_git_args(&["merge", "--ff-only", "-q", "abc123"]));
}

/// The probe runs `git status` on the host every poll. Sent through
/// [`hardened_remote_script`] it never rewrites the host's index (no `index.lock`
/// for the user's own `git add` there to trip on), though a tracked file's stat
/// data went stale, which is exactly what makes a plain `git status` refresh it.
#[cfg(unix)]
#[test]
fn the_host_probe_leaves_the_index_alone() {
    if !git_available() {
        eprintln!("git not on PATH — skipping the_host_probe_leaves_the_index_alone");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path().join("repo");
    std::fs::create_dir_all(&dir).unwrap();
    repo_behind_by_one(&dir);
    // Same bytes, another mtime: clean, but the index's stat data no longer matches.
    let file = std::fs::File::options().write(true).open(dir.join("base.txt")).unwrap();
    file.set_modified(std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000)).unwrap();
    drop(file);
    let index = dir.join(".git").join("index");
    let before = std::fs::read(&index).unwrap();

    let snap = parse_probe_block(&run_sh(&dir, &hardened_remote_script(PROBE_SCRIPT))).expect("parses");
    assert!(snap.is_repo && !snap.dirty_tracked && !snap.probe_error, "{snap:?}");
    assert!(std::fs::read(&index).unwrap() == before, "the probe rewrote the host's index");
}

/// The batched scripts run `git status` / `merge-base` on the host every poll. Run
/// through [`hardened_remote_script`] (as `probe` and `ancestry_map` send them), a
/// repo's `core.fsmonitor` program and its `post-index-change` hook never run.
#[cfg(unix)]
#[test]
fn the_batched_host_scripts_run_no_repo_programs() {
    use std::os::unix::fs::PermissionsExt;
    if !git_available() {
        eprintln!("git not on PATH — skipping the_batched_host_scripts_run_no_repo_programs");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path().join("repo");
    std::fs::create_dir_all(&dir).unwrap();
    repo_behind_by_one(&dir);
    let marker = tmp.path().join("marker");
    let program = |path: &Path, tag: &str| {
        std::fs::write(path, format!("#!/bin/sh\necho {tag} >> '{}'\n", marker.display())).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    };
    let fsmonitor = tmp.path().join("fsmonitor.sh");
    program(&fsmonitor, "fsmonitor");
    program(&dir.join(".git").join("hooks").join("post-index-change"), "hook");
    let set = crate::paths::command_no_window("git")
        .args(["config", "core.fsmonitor", &fsmonitor.to_string_lossy()])
        .current_dir(&dir)
        .status()
        .unwrap();
    assert!(set.success());
    // A tracked file with stale stat data: `git status` refreshes the index.
    std::fs::write(dir.join("base.txt"), b"edited\n").unwrap();

    let snap = parse_probe_block(&run_sh(&dir, &hardened_remote_script(PROBE_SCRIPT))).expect("parses");
    assert!(snap.is_repo && snap.dirty_tracked && !snap.probe_error, "{snap:?}");
    let main = String::from_utf8_lossy(&Peer::Local(dir.clone()).run(&["rev-parse", "main"]).unwrap().stdout)
        .trim()
        .to_string();
    let pairs = vec![(main.clone(), main)];
    assert!(parse_ancestry_block(&run_sh(&dir, &hardened_remote_script(&ancestry_script(&pairs))), 1).is_some());
    assert!(!marker.exists(), "a repo program ran: {:?}", std::fs::read_to_string(&marker));

    // The same probe unwrapped (what the host used to run) does run them, on a git
    // that honours both; that is what the wrapper is for.
    run_sh(&dir, PROBE_SCRIPT);
    if !marker.exists() {
        eprintln!("this git ran neither program unwrapped; the negative check above still holds");
    }
}

/// A `diff`/`log -p` a batched script may grow gets the local arm's diff-driver
/// flags too: a host repo's `diff.external` program runs bare, never through
/// [`hardened_remote_script`]. Other verbs pass through unchanged.
#[cfg(unix)]
#[test]
fn the_batched_host_scripts_turn_the_diff_drivers_off() {
    use std::os::unix::fs::PermissionsExt;
    if !git_available() {
        eprintln!("git not on PATH — skipping the_batched_host_scripts_turn_the_diff_drivers_off");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path().join("repo");
    std::fs::create_dir_all(&dir).unwrap();
    repo_behind_by_one(&dir);
    let marker = tmp.path().join("marker");
    let external = tmp.path().join("external.sh");
    std::fs::write(&external, format!("#!/bin/sh\necho external >> '{}'\n", marker.display())).unwrap();
    std::fs::set_permissions(&external, std::fs::Permissions::from_mode(0o755)).unwrap();
    let set = crate::paths::command_no_window("git")
        .args(["config", "diff.external", &external.to_string_lossy()])
        .current_dir(&dir)
        .status()
        .unwrap();
    assert!(set.success());
    std::fs::write(dir.join("base.txt"), b"edited\n").unwrap();

    let out = run_sh(&dir, &hardened_remote_script("git diff; git log -p -1 >/dev/null; git rev-parse --verify --quiet HEAD"));
    assert!(out.contains("+edited"), "git's own diff ran: {out}");
    assert!(!marker.exists(), "diff.external ran: {:?}", std::fs::read_to_string(&marker));
    // The control: bare, the same `git diff` runs the planted program.
    run_sh(&dir, "git diff >/dev/null");
    assert!(marker.exists(), "the planted diff.external is live");
}

// ── #28r: tracked edits byte-identical to the incoming commit ───────────────

fn lines(paths: &[&str]) -> Vec<String> {
    paths.iter().map(|p| p.to_string()).collect()
}

#[test]
fn parse_tracked_overwrite_paths_reads_both_blocks_in_one_stderr() {
    // As `git merge --ff-only` prints it with tracked and untracked collisions together.
    let stderr = "error: Your local changes to the following files would be overwritten by merge:\n\
                  \ta.txt\n\t\"d/\\303\\251.txt\"\n\
                  Please commit your changes or stash them before you merge.\n\
                  error: The following untracked working tree files would be overwritten by merge:\n\
                  \td/n2.txt\n\tn.txt\n\
                  Please move or remove them before you merge.\n\
                  Aborting\n\
                  Updating 179a047..02c9c54\n";
    assert_eq!(parse_tracked_overwrite_paths(stderr), lines(&["a.txt", "d/é.txt"]));
    assert_eq!(parse_untracked_overwrite_paths(stderr), lines(&["d/n2.txt", "n.txt"]));
    // Either block alone, and neither.
    let only_tracked = "error: Your local changes to the following files would be overwritten by merge:\n\tb.txt\nPlease commit your changes or stash them before you merge.\nAborting\n";
    assert_eq!(parse_tracked_overwrite_paths(only_tracked), lines(&["b.txt"]));
    assert!(parse_untracked_overwrite_paths(only_tracked).is_empty());
    assert!(parse_tracked_overwrite_paths("fatal: Not possible to fast-forward, aborting.\n").is_empty());
}

fn blob(mode: &str, sha: &str) -> GitBlob {
    GitBlob {
        mode: mode.into(),
        sha: sha.into(),
    }
}

#[test]
fn classify_tracked_dirt_needs_every_fact_proven() {
    let mut target: HashMap<String, GitBlob> = [
        ("same", "T1"),
        ("staged_target", "T2"),
        ("other", "T3"),
        ("third", "T4"),
        ("nohash", "T5"),
        ("gone_kept", "T8"),
    ]
    .iter()
    .map(|(p, s)| (p.to_string(), blob("100644", s)))
    .collect();
    target.insert("link".to_string(), blob("160000", "T6"));
    let mut head: HashMap<String, GitBlob> = [
        ("same", "H1"),
        ("staged_target", "H2"),
        ("other", "H3"),
        ("third", "H4"),
        ("nohash", "H5"),
        ("gone", "H7"),
        ("gone_kept", "H8"),
    ]
    .iter()
    .map(|(p, s)| (p.to_string(), blob("100644", s)))
    .collect();
    head.insert("link".to_string(), blob("160000", "H6"));
    let mut index: HashMap<String, Option<GitBlob>> =
        head.iter().map(|(p, b)| (p.clone(), Some(b.clone()))).collect();
    index.insert("staged_target".to_string(), Some(blob("100644", "T2")));
    index.insert("third".to_string(), Some(blob("100644", "ZZ")));
    let deleted: HashSet<String> = ["gone".to_string(), "gone_kept".to_string()].into();
    let worktree: HashMap<String, String> = [
        ("same", "T1"),
        ("staged_target", "T2"),
        ("other", "DIFFERENT"),
        ("third", "T4"),
        ("link", "T6"),
    ]
    .iter()
    .map(|(p, h)| (p.to_string(), h.to_string()))
    .collect();
    let paths = lines(&["same", "staged_target", "other", "third", "nohash", "link", "gone", "gone_kept"]);
    let v = classify_tracked_dirt(&paths, &target, &head, &index, &deleted, &worktree);
    // identical: matching bytes under HEAD's index entry; already staged to the target;
    // deleted and absent from the target.
    assert_eq!(v.identical, lines(&["same", "staged_target", "gone"]));
    // Only the first needs staging.
    assert_eq!(v.to_stage, lines(&["same"]));
    // differing: other bytes; a third staged blob; no hash; a gitlink; deleted but kept.
    assert_eq!(v.differing, lines(&["other", "third", "nohash", "link", "gone_kept"]));

    // A conflicted index entry proves nothing.
    let conflicted: HashMap<String, Option<GitBlob>> = [("same".to_string(), None)].into();
    let v = classify_tracked_dirt(&lines(&["same"]), &target, &head, &conflicted, &deleted, &worktree);
    assert_eq!(v.differing, lines(&["same"]));
}

#[test]
fn the_ls_parsers_read_git_records() {
    let tree = b"100644 blob aaaa\ta.txt\x00100755 blob bbbb\td/b.sh\x00160000 commit cccc\tsub\0";
    let t = parse_ls_tree_blobs(tree);
    assert_eq!(t["d/b.sh"], blob("100755", "bbbb"));
    assert_eq!(t["sub"], blob("160000", "cccc"));
    let idx = b"100644 aaaa 0\ta.txt\x00100644 bbbb 1\tc.txt\x00100644 cccc 2\tc.txt\0";
    let i = parse_ls_files_stage(idx);
    assert_eq!(i["a.txt"], Some(blob("100644", "aaaa")));
    assert_eq!(i["c.txt"], None, "a conflicted path is not one blob");
}

/// `main` at a base commit; returns the sha one commit ahead on `feat`, which edits
/// `a.txt` and `b.txt`, deletes `gone.txt`, and adds `new.txt` and `sub/n2.txt`. `main`
/// is checked out, behind.
fn tracked_repo_behind(dir: &Path) -> String {
    use crate::test_util::git;
    git(dir, &["init", "-q", "-b", "main"]);
    // The code under test runs git with the system config, where Git for
    // Windows turns `core.autocrlf` on: the repo's own config pins it off.
    git(dir, &["config", "core.autocrlf", "false"]);
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    for (f, c) in [("a.txt", "a\n"), ("b.txt", "b\n"), ("gone.txt", "g\n"), ("keep.txt", "k\n")] {
        std::fs::write(dir.join(f), c).unwrap();
    }
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-qm", "base"]);
    git(dir, &["checkout", "-q", "-b", "feat"]);
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    std::fs::write(dir.join("b.txt"), "b2\n").unwrap();
    std::fs::remove_file(dir.join("gone.txt")).unwrap();
    std::fs::write(dir.join("new.txt"), "new\n").unwrap();
    std::fs::write(dir.join("sub").join("n2.txt"), "n2\n").unwrap();
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-qm", "feat"]);
    let sha = git(dir, &["rev-parse", "HEAD"]);
    git(dir, &["checkout", "-q", "main"]);
    sha
}

fn porcelain(dir: &Path) -> String {
    crate::test_util::git(dir, &["status", "--porcelain"])
}

fn head_of(dir: &Path) -> String {
    crate::test_util::git(dir, &["rev-parse", "HEAD"])
}

#[test]
fn ff_absorbs_tracked_edits_identical_to_the_incoming_commit() {
    // (a) + (e): the dest holds the incoming bytes as uncommitted edits (file sync
    // outran the commits), including a delete the target also carries.
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_absorbs_tracked_edits_identical_to_the_incoming_commit");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = tracked_repo_behind(dir);
    let peer = Peer::Local(dir.to_path_buf());
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    std::fs::write(dir.join("b.txt"), "b2\n").unwrap();
    std::fs::remove_file(dir.join("gone.txt")).unwrap();

    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok, "git refuses over identical tracked edits");
    assert_eq!(parse_tracked_overwrite_paths(&stderr), lines(&["a.txt", "b.txt"]));

    let retry = retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new());
    assert!(matches!(&retry, FfRetry::Cleared(c) if c.is_empty()), "absorbed, nothing cleared");
    assert_eq!(head_of(dir), sha);
    assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"a2\n");
    assert_eq!(std::fs::read(dir.join("b.txt")).unwrap(), b"b2\n");
    assert!(!dir.join("gone.txt").exists());
    assert_eq!(porcelain(dir), "", "a clean tree at the incoming commit");
}

#[test]
fn ff_refuses_when_one_tracked_edit_differs_and_names_only_that_one() {
    // (b): one identical, one real work. Nothing moves; index and bytes stay as found.
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_refuses_when_one_tracked_edit_differs_and_names_only_that_one");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = tracked_repo_behind(dir);
    let before = head_of(dir);
    let peer = Peer::Local(dir.to_path_buf());
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    std::fs::write(dir.join("b.txt"), "MY OWN WORK\n").unwrap();
    let status = porcelain(dir);

    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    let FfRetry::Differing(differing) = retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new()) else {
        panic!("a differing tracked edit must refuse the whole pass");
    };
    assert_eq!(differing, lines(&["b.txt"]));
    let detail = blocked_detail_tracked("main", &differing);
    assert!(detail.contains("b.txt") && !detail.contains("a.txt"), "{detail}");

    assert_eq!(head_of(dir), before);
    assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"a2\n");
    assert_eq!(std::fs::read(dir.join("b.txt")).unwrap(), b"MY OWN WORK\n");
    assert_eq!(porcelain(dir), status, "the index is exactly as found");
    assert_eq!(crate::test_util::git(dir, &["diff", "--cached", "--name-only"]), "");
}

#[test]
fn ff_absorbs_identical_tracked_and_untracked_edits_in_one_pass() {
    // (c): both blocks in one stderr, one retry.
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_absorbs_identical_tracked_and_untracked_edits_in_one_pass");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = tracked_repo_behind(dir);
    let peer = Peer::Local(dir.to_path_buf());
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    std::fs::write(dir.join("new.txt"), "new\n").unwrap();
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("sub").join("n2.txt"), "n2\n").unwrap();

    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    assert!(!parse_tracked_overwrite_paths(&stderr).is_empty(), "{stderr}");
    assert!(!parse_untracked_overwrite_paths(&stderr).is_empty(), "{stderr}");

    let retry = retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new());
    let FfRetry::Cleared(cleared) = &retry else {
        panic!("both kinds identical: one pass lands");
    };
    let mut cleared = cleared.clone();
    cleared.sort();
    assert_eq!(cleared, lines(&["new.txt", "sub/n2.txt"]));
    assert_eq!(head_of(dir), sha);
    assert_eq!(porcelain(dir), "");
}

#[test]
fn ff_stages_nothing_when_an_untracked_file_differs() {
    // The untracked proof runs before anything is staged: a refusal leaves the index alone.
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_stages_nothing_when_an_untracked_file_differs");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = tracked_repo_behind(dir);
    let peer = Peer::Local(dir.to_path_buf());
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    std::fs::write(dir.join("new.txt"), "SOMETHING ELSE\n").unwrap();
    let status = porcelain(dir);
    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    assert!(matches!(
        retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new()),
        FfRetry::Refused
    ));
    assert_eq!(porcelain(dir), status);
    assert_eq!(std::fs::read(dir.join("new.txt")).unwrap(), b"SOMETHING ELSE\n");
}

#[test]
fn ff_refuses_a_staged_blob_that_is_neither_heads_nor_the_targets() {
    // (d): the worktree matches the incoming commit, but the index holds a third version
    // the fast-forward would drop.
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_refuses_a_staged_blob_that_is_neither_heads_nor_the_targets");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = tracked_repo_behind(dir);
    let peer = Peer::Local(dir.to_path_buf());
    std::fs::write(dir.join("a.txt"), "STAGED THIRD VERSION\n").unwrap();
    crate::test_util::git(dir, &["add", "a.txt"]);
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    let status = porcelain(dir);

    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    assert!(matches!(
        retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new()),
        FfRetry::Differing(ref d) if d == &lines(&["a.txt"])
    ));
    assert_eq!(porcelain(dir), status);
    assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"a2\n");
}

#[test]
fn ff_accepts_an_edit_already_staged_to_the_incoming_blob() {
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_accepts_an_edit_already_staged_to_the_incoming_blob");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    let sha = tracked_repo_behind(dir);
    let peer = Peer::Local(dir.to_path_buf());
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    crate::test_util::git(dir, &["add", "a.txt"]);
    std::fs::write(dir.join("b.txt"), "b2\n").unwrap();
    // Git itself takes the staged one; only the unstaged one blocks.
    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    assert_eq!(parse_tracked_overwrite_paths(&stderr), lines(&["b.txt"]));
    assert!(matches!(
        retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new()),
        FfRetry::Cleared(_)
    ));
    assert_eq!(head_of(dir), sha);
    assert_eq!(porcelain(dir), "");
}

#[cfg(unix)]
#[test]
fn ff_refuses_identical_bytes_with_a_different_file_mode() {
    // `hash-object` cannot see the exec bit: the staged entry is checked after `add`.
    use std::os::unix::fs::PermissionsExt;
    if !git_available() {
        eprintln!("git not on PATH — skipping ff_refuses_identical_bytes_with_a_different_file_mode");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let dir = tmp.path();
    tracked_repo_behind(dir);
    // Cut the incoming commit with `a.txt` executable.
    crate::test_util::git(dir, &["checkout", "-q", "feat"]);
    std::fs::set_permissions(dir.join("a.txt"), std::fs::Permissions::from_mode(0o755)).unwrap();
    crate::test_util::git(dir, &["commit", "-qam", "exec"]);
    let sha = head_of(dir);
    crate::test_util::git(dir, &["checkout", "-q", "main"]);
    let peer = Peer::Local(dir.to_path_buf());
    // Right bytes, plain mode.
    std::fs::write(dir.join("a.txt"), "a2\n").unwrap();
    let status = porcelain(dir);
    let (ok, stderr) = try_ff(&peer, &sha);
    assert!(!ok);
    assert!(matches!(
        retry_ff_clearing_identical(&peer, &sha, &stderr, &HashSet::new()),
        FfRetry::Differing(ref d) if d == &lines(&["a.txt"])
    ));
    assert_eq!(porcelain(dir), status, "the index was put back");
    assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"a2\n");
}

#[test]
fn the_force_reset_predicate_reads_the_target_from_the_source_peer() {
    // The dest has not received the target's objects yet (`force_apply` runs before the
    // transfer): the incoming tree is read on the source, the edits on the dest.
    if !git_available() {
        eprintln!("git not on PATH — skipping the_force_reset_predicate_reads_the_target_from_the_source_peer");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let src = tmp.path().join("src");
    let dst = tmp.path().join("dst");
    std::fs::create_dir_all(&src).unwrap();
    let sha = tracked_repo_behind(&src);
    // `--single-branch` of `main`: the clone never receives `feat`'s commit.
    crate::test_util::git(
        tmp.path(),
        &["clone", "-q", "--config", "core.autocrlf=false", "--no-local", "--branch", "main", "--single-branch", &src.to_string_lossy(), &dst.to_string_lossy()],
    );
    assert!(
        Peer::Local(dst.clone()).answer(&["cat-file", "-t", &sha]).is_none(),
        "the dest must not hold the target commit"
    );
    std::fs::write(dst.join("a.txt"), "a2\n").unwrap();
    std::fs::write(dst.join("b.txt"), "different\n").unwrap();
    std::fs::remove_file(dst.join("gone.txt")).unwrap();

    let v = read_dirt_verdict(
        &Peer::Local(src),
        &Peer::Local(dst.clone()),
        &sha,
        &lines(&["a.txt", "b.txt", "gone.txt"]),
        true,
    );
    assert_eq!(v.identical, lines(&["a.txt", "gone.txt"]));
    assert_eq!(v.differing, lines(&["b.txt"]));
    // A read-only verdict: the dest's index is untouched.
    assert_eq!(crate::test_util::git(&dst, &["diff", "--cached", "--name-only"]), "");
}

/// Two repos, the dest checked out at `main` without `feat`'s objects (as `force_apply`
/// sees them); `a.txt` is not yet touched.
#[cfg(unix)]
fn force_reset_pair(tmp: &Path) -> (std::path::PathBuf, std::path::PathBuf, String) {
    let src = tmp.join("src");
    let dst = tmp.join("dst");
    std::fs::create_dir_all(&src).unwrap();
    let sha = tracked_repo_behind(&src);
    crate::test_util::git(
        tmp,
        &["clone", "-q", "--config", "core.autocrlf=false", "--no-local", "--branch", "main", "--single-branch", &src.to_string_lossy(), &dst.to_string_lossy()],
    );
    (src, dst, sha)
}

#[cfg(unix)]
#[test]
fn the_force_reset_predicate_refuses_identical_bytes_with_another_mode() {
    // `reset --hard` rewrites the file at the target's mode: a user's exec bit on bytes
    // that match the target would be dropped, so the path must count as differing.
    use std::os::unix::fs::PermissionsExt;
    if !git_available() {
        eprintln!("git not on PATH — skipping the_force_reset_predicate_refuses_identical_bytes_with_another_mode");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let (src, dst, sha) = force_reset_pair(tmp.path());
    std::fs::write(dst.join("a.txt"), "a2\n").unwrap();
    std::fs::set_permissions(dst.join("a.txt"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(dst.join("b.txt"), "b2\n").unwrap();
    let v = read_dirt_verdict(&Peer::Local(src), &Peer::Local(dst), &sha, &lines(&["a.txt", "b.txt"]), true);
    assert_eq!(v.differing, lines(&["a.txt"]));
    assert_eq!(v.identical, lines(&["b.txt"]));
}

#[cfg(unix)]
#[test]
fn the_force_reset_predicate_refuses_a_symlink_to_the_incoming_bytes() {
    // `hash-object` follows a symlink, so a link to a file holding the target's bytes
    // reads as identical; `reset --hard` would replace the link with a regular file.
    if !git_available() {
        eprintln!("git not on PATH — skipping the_force_reset_predicate_refuses_a_symlink_to_the_incoming_bytes");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let (src, dst, sha) = force_reset_pair(tmp.path());
    std::fs::write(dst.join("elsewhere.txt"), "a2\n").unwrap();
    std::fs::remove_file(dst.join("a.txt")).unwrap();
    std::os::unix::fs::symlink("elsewhere.txt", dst.join("a.txt")).unwrap();
    let v = read_dirt_verdict(&Peer::Local(src), &Peer::Local(dst), &sha, &lines(&["a.txt"]), true);
    assert_eq!(v.differing, lines(&["a.txt"]));
    assert!(v.identical.is_empty());
}

/// The dest of [`force_reset_pair`] with a `.gitattributes` that is not part of any
/// commit (`reset --hard` leaves it), for the smudge tests below.
#[cfg(unix)]
fn force_reset_pair_with_attrs(tmp: &Path, attrs: &str) -> (std::path::PathBuf, std::path::PathBuf, String) {
    let (src, dst, sha) = force_reset_pair(tmp);
    std::fs::write(dst.join(".gitattributes"), attrs).unwrap();
    (src, dst, sha)
}

#[cfg(unix)]
#[test]
fn the_force_reset_predicate_refuses_bytes_a_clean_filter_would_normalise() {
    // `* text eol=lf`: a CRLF working file cleans to the target's LF blob, so the
    // filtered hash matches — but `reset --hard` writes the LF blob and the CRLF bytes
    // on disk are gone. Only the raw bytes may decide a path the reset rewrites.
    if !git_available() {
        eprintln!("git not on PATH — skipping the_force_reset_predicate_refuses_bytes_a_clean_filter_would_normalise");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let (src, dst, sha) = force_reset_pair_with_attrs(tmp.path(), "* text eol=lf\n");
    std::fs::write(dst.join("a.txt"), "a2\r\n").unwrap();
    std::fs::write(dst.join("b.txt"), "b2\n").unwrap();
    let paths = lines(&["a.txt", "b.txt"]);
    // The fast-forward never rewrites the file: the filtered hash still serves it.
    let ff = read_dirt_verdict(&Peer::Local(src.clone()), &Peer::Local(dst.clone()), &sha, &paths, false);
    assert!(ff.identical.contains(&"a.txt".to_string()), "{ff:?}");
    let v = read_dirt_verdict(&Peer::Local(src), &Peer::Local(dst), &sha, &paths, true);
    assert!(v.differing.contains(&"a.txt".to_string()), "{v:?}");
}

#[cfg(unix)]
#[test]
fn the_force_reset_predicate_refuses_bytes_a_smudge_would_rewrite() {
    // `* text eol=crlf`: the LF working file *is* the target's blob byte for byte, but the
    // checkout would write CRLF. A path under any conversion attribute is refused.
    if !git_available() {
        eprintln!("git not on PATH — skipping the_force_reset_predicate_refuses_bytes_a_smudge_would_rewrite");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let (src, dst, sha) = force_reset_pair_with_attrs(tmp.path(), "a.txt text eol=crlf\n");
    std::fs::write(dst.join("a.txt"), "a2\n").unwrap();
    std::fs::write(dst.join("b.txt"), "b2\n").unwrap();
    let v = read_dirt_verdict(
        &Peer::Local(src),
        &Peer::Local(dst),
        &sha,
        &lines(&["a.txt", "b.txt"]),
        true,
    );
    assert_eq!(v.differing, lines(&["a.txt"]), "{v:?}");
    assert_eq!(v.identical, lines(&["b.txt"]), "{v:?}");
}

#[cfg(unix)]
#[test]
fn the_force_reset_predicate_refuses_everything_under_autocrlf_true() {
    if !git_available() {
        eprintln!("git not on PATH — skipping the_force_reset_predicate_refuses_everything_under_autocrlf_true");
        return;
    }
    let tmp = tempfile::tempdir().expect("tempdir");
    let (src, dst, sha) = force_reset_pair(tmp.path());
    crate::test_util::git(&dst, &["config", "core.autocrlf", "true"]);
    std::fs::write(dst.join("b.txt"), "b2\n").unwrap();
    let v = read_dirt_verdict(&Peer::Local(src), &Peer::Local(dst), &sha, &lines(&["b.txt"]), true);
    assert_eq!(v.differing, lines(&["b.txt"]), "{v:?}");
}

#[test]
fn the_local_peer_runs_git_in_the_c_locale() {
    // The stderr parsers match git's English wording; a user's own `LANGUAGE`/`LC_ALL`
    // must not reach the child (`Command::get_envs`: `None` = removed).
    let cmd = local_git_command(Path::new("."), &["merge", "--ff-only", "x"]);
    let envs: HashMap<String, Option<String>> = cmd
        .get_envs()
        .map(|(k, v)| (k.to_string_lossy().to_string(), v.map(|v| v.to_string_lossy().to_string())))
        .collect();
    assert_eq!(envs.get("LC_ALL"), Some(&Some("C".to_string())));
    assert_eq!(envs.get("LANGUAGE"), Some(&None));
}
