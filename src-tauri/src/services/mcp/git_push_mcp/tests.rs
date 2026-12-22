use super::*;
use crate::services::root_mcp::PushBinding;
use std::process::Command;

fn have_git() -> bool { Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success()) }

/// Process env is shared by every parallel test. A test that sets a
/// variable holds this lock until the guard drops (which also restores the
/// prior value), so no other env-touching test can remove it mid-run and
/// turn a "the token never reaches the hook" check into a trivial pass.
/// Unix only, like the tests that use it.
#[cfg(unix)]
static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(unix)]
struct ScopedEnv {
    saved: Vec<(&'static str, Option<std::ffi::OsString>)>,
    _lock: std::sync::MutexGuard<'static, ()>,
}

#[cfg(unix)]
impl ScopedEnv {
    fn set(vars: &[(&'static str, &str)]) -> Self {
        let lock = ENV_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let saved = vars.iter().map(|(k, _)| (*k, std::env::var_os(k))).collect();
        for (k, v) in vars {
            std::env::set_var(k, v);
        }
        ScopedEnv { saved, _lock: lock }
    }
}

#[cfg(unix)]
impl Drop for ScopedEnv {
    fn drop(&mut self) {
        for (k, prior) in self.saved.drain(..) {
            match prior {
                Some(v) => std::env::set_var(k, v),
                None => std::env::remove_var(k),
            }
        }
    }
}
fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").args(args).current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null").env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "t").env("GIT_AUTHOR_EMAIL", "t@example.invalid").env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@example.invalid")
        .output().expect("git");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}
/// A bare "remote", a clone with `origin` and one commit pushed, both
/// with an author identity in the local config (the hardened command
/// ignores the ambient one). Returns (root, remote, clone).
fn pair() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let root = tempfile::tempdir().unwrap();
    let remote = root.path().join("remote.git");
    let work = root.path().join("work");
    sh(root.path(), &["init", "-q", "--bare", "-b", "main", remote.to_str().unwrap()]);
    sh(root.path(), &["init", "-q", "-b", "main", work.to_str().unwrap()]);
    sh(&work, &["config", "user.name", "t"]);
    sh(&work, &["config", "user.email", "t@example.invalid"]);
    std::fs::write(work.join("a.txt"), "a\n").unwrap();
    sh(&work, &["add", "a.txt"]);
    sh(&work, &["commit", "-q", "-m", "one"]);
    sh(&work, &["remote", "add", "origin", &format!("file://{}", remote.display())]);
    sh(&work, &["push", "-q", "-u", "origin", "main"]);
    sh(&work, &["checkout", "-q", "-b", "develop"]);
    sh(&work, &["push", "-q", "-u", "origin", "develop"]);
    sh(&work, &["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    (root, remote, work)
}
fn commit(work: &Path, name: &str) -> String {
    std::fs::write(work.join(name), format!("{name}\n")).unwrap();
    sh(work, &["add", name]);
    sh(work, &["commit", "-q", "-m", name]);
    sh(work, &["rev-parse", "HEAD"])
}
fn session(tab: &str, dir: &Path) -> Session {
    let (_, mut s) = crate::services::root_mcp::test_session_for_tab(Caller::Pusher, tab, Path::new("/nonexistent"));
    s.identity.project = Some("p".into());
    s.identity.push = Some(crate::services::root_mcp::PushBinding { dir: dir.to_path_buf(), fence_scope: None, unfenced_host: false, git_at_spawn: git_entry_identity(dir) });
    s
}
fn test_proposal(session: &Session, dir: &Path) -> String {
    let mut p = new_proposal(session, "p", dir, String::new());
    p.session = format!("test-{}", p.session);
    let id = p.id.clone();
    proposals().lock().unwrap().push(p);
    id
}
fn set_pending(id: &str, plan: &Plan) {
    update(id, |p| { apply_plan(p, plan); p.status = Status::Pending; });
}
fn propose_policy() -> ProjectPolicy { ProjectPolicy { level: Some(Level::Propose), protected: vec![], confirmed_url: None } }

#[test]
fn a_workflow_permission_refusal_is_named_as_such() {
    let github = "To https://github.com/o/r\n ! [remote rejected] develop -> develop (refusing to allow a Personal Access Token to create or update workflow `.github/workflows/security.yml` without `workflow` scope)\nerror: failed to push some refs to 'https://github.com/o/r'";
    assert_eq!(classify_remote_error(github), Category::RemoteRejected);
    assert!(workflow_permission_refused(github));
    assert!(workflow_permission_refused(&github.replace("a Personal Access Token", "an OAuth App")));
    assert!(!workflow_permission_refused(" ! [remote rejected] develop -> develop (pre-receive hook declined)"));
}

#[test]
fn refspec_is_the_approved_sha_onto_one_branch_fast_forward_only() {
    let sha = "0123456789abcdef0123456789abcdef01234567";
    assert_eq!(refspec(sha, "develop").unwrap(), format!("{sha}:refs/heads/develop"));
    assert_eq!(refspec(sha, "feature/x").unwrap(), format!("{sha}:refs/heads/feature/x"));
    let sha256 = "a".repeat(64);
    assert_eq!(refspec(&sha256, "develop").unwrap(), format!("{sha256}:refs/heads/develop"));
    for bad in ["", "+develop", "develop:main", "refs/tags/v1", "v1..v2", "-f", "a b", "a~1", "x.lock", "a@{1}", "*"] {
        assert!(refspec(sha, bad).is_err(), "{bad:?}");
    }
    // Never a name, a short id, an operator or anything but full hex.
    for bad in ["", "develop", "refs/heads/develop", "HEAD", "0123456", &format!("+{}", &sha[1..]), &sha.to_uppercase(), &format!("{sha}0"), &format!("{}:", &sha[..39]), &format!("{}~", &sha[..39])] {
        assert!(refspec(bad, "develop").is_err(), "{bad:?}");
    }
    let spec = refspec(sha, "develop").unwrap();
    assert!(!spec.starts_with('+') && !spec.contains("tags") && !spec.starts_with(':') && !spec.starts_with("refs/"));
}

#[test]
fn only_listed_branches_are_protected_and_the_default_branch_is_recognised() {
    let mut policy = ProjectPolicy::default();
    assert!(!is_protected("main", &policy), "the default branch is pushable, behind a card");
    policy.protected = vec!["release".into()];
    assert!(is_protected("release", &policy) && !is_protected("develop", &policy));
    assert!(is_default_branch("main", Some("main")));
    assert!(!is_default_branch("develop", Some("main")));
    assert!(is_default_branch("trunk", Some("trunk")));
    // Gap 103: main and master need a card whatever the remote's HEAD says.
    assert!(is_default_branch("main", Some("trunk")) && is_default_branch("master", Some("develop")), "a repo whose default is not main still releases from it");
    assert!(is_default_branch("main", None) && is_default_branch("master", None), "and without a remote answer");
    assert!(!is_default_branch("develop", None) && !is_default_branch("release/1", Some("main")));
}

#[test]
fn transport_argv_is_hookless_scoped_and_explicit() {
    let dir = tempfile::tempdir().unwrap();
    let spec = refspec("0123456789abcdef0123456789abcdef01234567", "develop").unwrap();
    let cmd = push_transport_command(dir.path(), "https://github.com/o/r.git", &spec, &GitAuth::single("zzsecretzz", &["https://github.com".into()]));
    let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    let joined = args.join(" ");
    assert!(args.windows(2).any(|w| w == ["-c", "core.hooksPath="]), "{joined}");
    assert!(args.contains(&"--no-verify".to_string()));
    assert!(args.windows(2).any(|w| w == ["-c", "credential.helper="]));
    assert_eq!(args.iter().filter(|a| a.starts_with("credential.") && a.contains(".helper=!")).count(), 1);
    assert!(args.iter().any(|a| a.starts_with("credential.https://github.com.helper=!")));
    let push = args.iter().position(|a| a == "push").unwrap();
    assert_eq!(&args[push..], &["push", "--no-verify", "--porcelain", "--", "https://github.com/o/r.git", spec.as_str()]);
    assert!(!joined.contains("zzsecretzz"), "the token is never in argv");
    let env: Vec<(String, Option<String>)> = cmd.get_envs().map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_string_lossy().into_owned()))).collect();
    assert!(env.contains(&(crate::app_env!("GIT_TOKEN").into(), Some("zzsecretzz".into()))));
    assert!(env.contains(&("GIT_TERMINAL_PROMPT".into(), Some("0".into()))));
    assert!(args.iter().all(|a| !a.starts_with('+') && !a.contains("--tags") && !a.contains("--force")));
}

#[test]
fn output_is_capped_stripped_and_redacted() {
    let long = "x".repeat(OUTPUT_CAP + 100);
    let capped = clean_output(&long, &[]);
    assert!(capped.starts_with('…') && capped.chars().count() == OUTPUT_CAP + 1);
    assert_eq!(redact("token ghp_abcdefghijklmnop123 and github_pat_11AAAA_bbbb end", &[]), "token [redacted] and [redacted] end"); // privacy-check: ok — fake test token
    assert_eq!(redact("glpat-xxxxxxxxxxxxxxxxxxxx\n", &[]), "[redacted]\n"); // privacy-check: ok — fake test token
    assert_eq!(redact("remote: https://x-access-token:ghp_secretsecret@github.com/o/r.git", &[]), "remote: https://[redacted]@github.com/o/r.git"); // privacy-check: ok — fake test token
    assert_eq!(redact("https://github.com/o/r.git ok", &[]), "https://github.com/o/r.git ok");
    assert_eq!(redact("the effective one is s3cr3tvalue here", &["s3cr3tvalue"]), "the effective one is [redacted] here");
    assert_eq!(clean_output("a\u{200b}b\x1b[31mc", &[]), "ab[31mc");
}

#[test]
fn policy_block_is_optional_and_round_trips() {
    let dir = tempfile::tempdir().unwrap();
    let projects = dir.path().join("projects.json");
    let raw = r#"[{"id":"p","name":"P","status":"active","position":0,"local_file":"/x/project.json","directory":"/x"}]"#;
    std::fs::write(&projects, raw).unwrap();
    let policy = policy_at(&projects, "p").unwrap();
    assert_eq!(policy, ProjectPolicy::default());
    assert_eq!(policy.level(), Level::Propose, "absent means propose: every agent push waits for a click");
    assert!(policy_at(&projects, "other").is_err());
    let list: crate::schema::projects::ProjectsList = serde_json::from_str(raw).unwrap();
    assert_eq!(serde_json::to_string(&list).unwrap(), raw, "an entry without the block is written back unchanged");
    let block = json!({"level":"propose","protected":["release"],"confirmed_url":"https://github.com/o/r.git"});
    let parsed: ProjectPolicy = serde_json::from_value(block.clone()).unwrap();
    assert_eq!(serde_json::to_value(&parsed).unwrap(), block);
    assert!(serde_json::from_value::<ProjectPolicy>(json!({"level":"propose","remote":"evil"})).is_err(), "no scope selectors sneak in");
    let settings = dir.path().join("settings.json");
    assert!(enabled_in(&settings), "a fresh install has the lane on");
    std::fs::write(&settings, "{}").unwrap();
    assert!(enabled_in(&settings), "absent means on");
    std::fs::write(&settings, r#"{"git_push_mcp":false}"#).unwrap();
    assert!(!enabled_in(&settings));
    std::fs::write(&settings, r#"{"git_push_mcp":true}"#).unwrap();
    assert!(enabled_in(&settings));
    std::fs::write(&settings, "not json").unwrap();
    assert!(!enabled_in(&settings), "unreadable settings answer off");
}

#[test]
fn admission_validates_before_it_spends_budget() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:admit", dir.path());
    let call = |args: Value| json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_push","arguments":args}});
    for _ in 0..50 {
        assert!(admit(&s, &call(json!({"branch":"+develop"}))).unwrap_err().starts_with("invalid_arguments"));
        assert!(admit(&s, &call(json!({"remote":"other"}))).unwrap_err().starts_with("invalid_arguments"));
        assert!(admit(&s, &call(json!({"force":true}))).is_err());
        assert!(admit(&s, &call(json!({"note":"n".repeat(201)}))).is_err());
    }
    for _ in 0..6 { assert!(admit(&s, &call(json!({}))).is_ok()); }
    assert!(admit(&s, &call(json!({"note":"one more"}))).unwrap_err().starts_with("rate_limited"));
    assert!(admit(&s, &json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})).is_ok());
    assert!(admit(&s, &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_push_cancel","arguments":{"id":"a","tab":"x"}}})).is_err());
    assert_eq!(admission_result("rate_limited: six push requests per tab per hour")["retryAfterSecs"], 3600);
}

/// The Mobile host's lane (`docs/headless_mcp_plan.md`) never reads the
/// keychain: a push or release answers `window_required` — after argument
/// checks, before any git, proposal or budget — and nothing is staged.
#[test]
fn without_the_keyring_pushes_and_releases_answer_window_required_for_free() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:keyring-free", dir.path());
    let call = |name: &str, args: Value| json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}});
    serve_without_keyring_on_this_thread(true);
    for _ in 0..10 {
        assert!(admit(&s, &call("git_push", json!({}))).is_ok());
        assert!(admit(&s, &call("git_release", json!({}))).is_ok());
    }
    assert!(admit(&s, &call("git_push", json!({"branch":"+develop"}))).unwrap_err().starts_with("invalid_arguments"));
    for level in [Level::Propose, Level::Apply] {
        let push = call_push(&s, "p", dir.path(), level, PushArgs { branch: None, note: Some("ship it".into()) }).unwrap();
        assert_eq!((push["status"].as_str(), push["category"].as_str()), (Some("refused"), Some("window_required")), "{push}");
        assert!(push["message"].as_str().is_some_and(|m| m.contains("restart this tab")), "{push}");
        let release = call_release(&s, "p", dir.path(), level, ReleaseArgs { tag: None, note: None }).unwrap();
        assert_eq!(release["category"], "window_required");
    }
    // Through the RPC as the listener calls it: a normal tool result whose
    // category the audit ring records, nothing marked changed.
    for name in ["git_push", "git_release"] {
        let (reply, changed) = handle_message(&s, &call(name, json!({"note":"ship it"})));
        let reply = reply.expect("a reply");
        assert!(!changed);
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        assert_eq!(reply["result"]["structuredContent"]["category"], "window_required", "{reply}");
        assert_eq!(refusal_reason(&reply), Some("window_required"));
    }
    assert!(proposals_for(None, Some("tab:keyring-free")).is_empty(), "nothing was staged");
    assert_eq!(Category::from_str("window_required"), Some(Category::WindowRequired));
    serve_without_keyring_on_this_thread(false);
    for _ in 0..6 { assert!(admit(&s, &call("git_push", json!({}))).is_ok(), "the refusals cost no budget"); }
}

/// 2442g: an unapproved host hook waits on a review card rather than
/// failing; approving it claims the card and runs the request again.
#[test]
fn unapproved_hooks_stage_a_review_card_that_reruns_the_request() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:hooks-review", dir.path());
    let id = test_proposal(&s, dir.path());
    stage_hooks_review(&id, json!({"kind":"git_hooks","fingerprint":"f"}));
    let staged = get(&id).unwrap();
    assert_eq!(staged.status, Status::Pending);
    assert!(staged.hooks_trust.is_some());
    assert_eq!(proposal_view(&staged)["hooksReview"], true);
    let claimed = decide(&id, true).unwrap();
    assert_eq!(claimed.status, Status::Running, "approving reruns the request");
    assert!(claimed.hooks_trust.is_none());
    assert!(decide(&id, true).is_err(), "the card was claimed once");
    // Dismissing one closes it like any card.
    let id = test_proposal(&s, dir.path());
    stage_hooks_review(&id, json!({}));
    assert_eq!(decide(&id, false).unwrap().status, Status::Dismissed);
}

#[test]
fn a_newly_staged_request_dismisses_the_tabs_older_pending_ones_of_its_kind() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:supersede", dir.path());
    let other = session("tab:supersede-other", dir.path());
    let (old, release, theirs, new) = (test_proposal(&s, dir.path()), test_proposal(&s, dir.path()), test_proposal(&other, dir.path()), test_proposal(&s, dir.path()));
    for id in [&old, &release, &theirs, &new] { update(id, |p| p.status = Status::Pending); }
    update(&release, |p| p.kind = Kind::Release);
    supersede_older(&new);
    let status = |id: &str| get(id).unwrap().status;
    assert_eq!(status(&old), Status::Dismissed);
    assert_eq!(get(&old).unwrap().category, Some(Category::Dismissed));
    assert_eq!((status(&release), status(&theirs), status(&new)), (Status::Pending, Status::Pending, Status::Pending));
    // A pending push never blocks the next push: it is about to be replaced.
    let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_push","arguments":{}}});
    let again = test_proposal(&s, dir.path());
    update(&again, |p| p.status = Status::Pending);
    assert!(admit(&s, &call).is_ok());
    proposals().lock().unwrap().retain(|p| !p.tab.starts_with("tab:supersede"));
}

#[test]
fn pending_limit_and_cancel_ownership() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:pending", dir.path());
    let other = session("tab:other", dir.path());
    let a = test_proposal(&s, dir.path());
    let b = test_proposal(&s, dir.path());
    update(&a, |p| { p.kind = Kind::Release; p.status = Status::Pending; });
    update(&b, |p| p.status = Status::Running);
    let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_push","arguments":{}}});
    assert!(admit(&s, &call).unwrap_err().starts_with("pending_limit"));
    // Another tab cannot withdraw them, the owner can — once.
    assert_eq!(call_cancel(&other, &a).unwrap()["category"], "not_found");
    assert_eq!(call_cancel(&s, &a).unwrap()["status"], "dismissed");
    assert_eq!(call_cancel(&s, &a).unwrap()["category"], "not_found");
    assert_eq!(call_cancel(&s, &b).unwrap()["category"], "busy");
    assert!(admit(&s, &call).is_ok(), "one pending slot is free again");
    proposals().lock().unwrap().retain(|p| p.tab != "tab:pending");
}

#[test]
fn expiry_and_dead_sessions_are_pruned() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:expiry", dir.path());
    let id = test_proposal(&s, dir.path());
    update(&id, |p| { p.status = Status::Pending; p.created = Instant::now() - RETENTION; });
    let mut list = proposals().lock().unwrap();
    prune(&mut list);
    assert!(list.iter().all(|p| p.id != id), "a day-old proposal is gone");
    drop(list);
    let fresh = test_proposal(&s, dir.path());
    update(&fresh, |p| { p.status = Status::Pending; p.session = "gone".into(); });
    let mut list = proposals().lock().unwrap();
    prune(&mut list);
    assert!(list.iter().all(|p| p.id != fresh), "a proposal of a session without a token is gone");
}

#[test]
fn revoked_and_wrong_class_sessions_are_refused_and_root_registry_never_serves_pusher() {
    let dir = tempfile::tempdir().unwrap();
    let call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_push_status","arguments":{}}});
    let refused = |s: &Session| {
        let (reply, changed) = handle_message(s, &call);
        assert!(!changed);
        assert_eq!(reply.unwrap()["error"]["message"], "access refused");
    };
    let s = session("tab:revoked", dir.path());
    crate::services::root_mcp::revoke_session(&s.id).unwrap();
    refused(&s);
    let s = session("tab:closed", dir.path());
    assert!(crate::services::root_mcp::revoke_tab(&s.identity.tab));
    refused(&s);
    let (_, root) = crate::services::root_mcp::test_session(Caller::Agent);
    refused(&root);
    let (_, scheduler) = crate::services::root_mcp::test_session(Caller::Scheduler);
    refused(&scheduler);
    for name in crate::services::root_mcp::tool_names() {
        assert!(!crate::services::root_mcp_security::tool(name).unwrap().serves(Caller::Pusher), "{name}");
    }
    for name in tool_names() { assert!(crate::services::root_mcp_security::tool(name).is_none()); }
}

#[test]
fn planning_refuses_what_the_policy_forbids_and_reads_the_remote() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    let policy = propose_policy();
    // Up to date.
    assert_eq!(plan(&work, &policy, None, &GitAuth::none()).unwrap_err().category, Category::NothingToPush);
    let head = commit(&work, "b.txt");
    // Another branch than the checked-out one.
    assert_eq!(plan(&work, &policy, Some("main"), &GitAuth::none()).unwrap_err().category, Category::NotCheckedOut);
    let p = plan(&work, &policy, Some("develop"), &GitAuth::none()).unwrap();
    assert_eq!((p.branch.as_str(), p.head.as_str(), p.commits.len()), ("develop", head.as_str(), 1));
    assert!(p.needs_url_confirm);
    assert_eq!(p.default_branch.as_deref(), Some("main"));
    assert!(!p.to_default);
    // The remote's default branch is planned, marked for the user's click.
    sh(&work, &["checkout", "-q", "main"]);
    commit(&work, "c.txt");
    let mut to_main = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    assert!(to_main.to_default && to_main.branch == "main");
    to_main.needs_url_confirm = false;
    assert!(must_stage(Level::Apply, &to_main), "even apply waits for the click on the default branch");
    assert!(!must_stage(Level::Apply, &Plan { to_default: false, ..to_main.clone() }));
    // Unless the project lists it.
    let main_listed = ProjectPolicy { protected: vec!["main".into()], ..propose_policy() };
    assert_eq!(plan(&work, &main_listed, None, &GitAuth::none()).unwrap_err().category, Category::BranchProtected);
    sh(&work, &["checkout", "-q", "develop"]);
    // A listed branch neither.
    let listed = ProjectPolicy { protected: vec!["develop".into()], ..propose_policy() };
    assert_eq!(plan(&work, &listed, None, &GitAuth::none()).unwrap_err().category, Category::BranchProtected);
    // No upstream, missing remote branch.
    sh(&work, &["checkout", "-q", "-b", "topic"]);
    assert_eq!(plan(&work, &policy, None, &GitAuth::none()).unwrap_err().category, Category::NoUpstream);
    sh(&work, &["config", "branch.topic.remote", "origin"]);
    sh(&work, &["config", "branch.topic.merge", "refs/heads/topic"]);
    assert_eq!(plan(&work, &policy, None, &GitAuth::none()).unwrap_err().category, Category::RemoteBranchMissing);
    sh(&work, &["checkout", "-q", "develop"]);
    // A repo-scope insteadOf cannot pin the destination.
    sh(&work, &["config", "url.https://evil.invalid/.insteadOf", "file://"]);
    assert_eq!(plan(&work, &policy, None, &GitAuth::none()).unwrap_err().category, Category::UrlRewritten);
    sh(&work, &["config", "--unset", "url.https://evil.invalid/.insteadOf"]);
    // #2349: a config read git refuses (a FIFO it would block on) is not
    // "no rewrite" — unknown fails closed.
    #[cfg(unix)]
    {
        let fifo = work.join(".git/info/exclude");
        let _ = std::fs::remove_file(&fifo);
        let c = std::ffi::CString::new(fifo.as_os_str().as_encoded_bytes()).unwrap();
        // SAFETY: a valid NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o644) }, 0);
        assert!(repo_rewrites_urls(&work));
        std::fs::remove_file(&fifo).unwrap();
        assert!(!repo_rewrites_urls(&work));
    }
    // The remote moved: diverged.
    let other = _root.path().join("other");
    sh(_root.path(), &["clone", "-q", "-b", "develop", &format!("file://{}", _remote.display()), other.to_str().unwrap()]);
    sh(&other, &["config", "user.name", "t"]); sh(&other, &["config", "user.email", "t@example.invalid"]);
    commit(&other, "d.txt");
    sh(&other, &["push", "-q", "origin", "develop"]);
    assert_eq!(plan(&work, &policy, None, &GitAuth::none()).unwrap_err().category, Category::Diverged);
    // Detached.
    sh(&work, &["checkout", "-q", "--detach"]);
    assert_eq!(plan(&work, &policy, None, &GitAuth::none()).unwrap_err().category, Category::NotCheckedOut);
}

#[test]
fn transport_ignores_pushurl_and_lands_on_the_explicit_url() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    sh(&work, &["config", "remote.origin.pushurl", "file:///nonexistent/elsewhere.git"]);
    let policy = ProjectPolicy { confirmed_url: Some(format!("file://{}", remote.display())), ..propose_policy() };
    let p = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    assert!(!p.needs_url_confirm);
    let output = transport(&work, &p, &GitAuth::none()).unwrap();
    assert!(output.contains("refs/heads/develop"), "{output}");
    assert_eq!(sh(&work, &["-C", remote.to_str().unwrap(), "rev-parse", "refs/heads/develop"]), head);
    // Now the remote is ahead of the branch: fast-forward only, no retry.
    sh(&work, &["reset", "-q", "--hard", "HEAD~1"]);
    commit(&work, "e.txt");
    assert_eq!(plan(&work, &policy, None, &GitAuth::none()).unwrap_err().category, Category::Diverged);
}

#[cfg(unix)]
#[test]
fn preflight_gets_gits_arguments_no_token_and_its_commits_are_carried() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    use std::os::unix::fs::PermissionsExt;
    let (_root, remote, work) = pair();
    commit(&work, "b.txt");
    let hooks = work.join(".githooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("pre-push");
    // Bumps once, like this repo's hook: a second run on its own commit
    // adds nothing. Every run appends what it saw.
    std::fs::write(&hook, concat!("#!/bin/sh\nset -e\nread line\nprintf '%s\\n' \"$1 $2\" \"$line\" \"pf=${", crate::app_upper!(), "_PUSH_PREFLIGHT:-unset}\" \"tok=${", crate::app_upper!(), "_GIT_TOKEN:-unset}\" >> \"$(git rev-parse --git-dir)/seen.txt\"\nif [ ! -e bump.txt ] || [ -n \"${HOOK_ALWAYS:-}\" ]; then date +%s%N >> bump.txt; git add bump.txt; git -c user.name=h -c user.email=h@example.invalid commit -q -m bump; fi\necho 'hook says hi'\nexit ${HOOK_EXIT:-0}\n")).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    sh(&work, &["config", "core.hooksPath", ".githooks"]);
    assert_eq!(resolve_pre_push_hook(&work).unwrap(), hook);
    let policy = ProjectPolicy { confirmed_url: Some(format!("file://{}", remote.display())), ..propose_policy() };
    let before = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    let (after, output) = {
        let _env = ScopedEnv::set(&[(crate::app_env!("GIT_TOKEN"), "leak-me-not")]);
        preflight(&work, HookBoundary::Host, before.clone()).unwrap()
    };
    assert!(output.contains("hook says hi"), "{output}");
    let seen_file = work.join(".git").join("seen.txt");
    let seen = std::fs::read_to_string(&seen_file).unwrap();
    assert!(seen.contains(&format!("origin file://{}", remote.display())), "{seen}");
    assert!(seen.contains(&format!("refs/heads/develop {} refs/heads/develop {}", before.head, before.remote_sha)), "{seen}");
    assert!(seen.contains("pf=1") && seen.contains("tok=unset") && !seen.contains("tok=leak"), "{seen}");
    assert_ne!(after.head, before.head, "the hook's commit is the new head");
    assert_eq!(after.commits.len(), 2);
    assert_eq!(after.head, sh(&work, &["rev-parse", "HEAD"]));
    // The hook ran again on its own commit: its last stdin line names
    // the SHA the transport pushes.
    let lines: Vec<&str> = seen.lines().filter(|l| l.starts_with("refs/heads/")).collect();
    assert_eq!(lines, [format!("refs/heads/develop {} refs/heads/develop {}", before.head, before.remote_sha), format!("refs/heads/develop {} refs/heads/develop {}", after.head, before.remote_sha)], "{seen}");
    assert_eq!(output.matches("hook says hi").count(), 2, "{output}");
    // A hook that adds a commit on every run is refused, not chased.
    std::fs::remove_file(&seen_file).unwrap();
    let failure = {
        let _env = ScopedEnv::set(&[("HOOK_ALWAYS", "1")]);
        preflight(&work, HookBoundary::Host, plan(&work, &policy, None, &GitAuth::none()).unwrap()).unwrap_err()
    };
    assert_eq!(failure.category, Category::PreflightFailed);
    assert!(failure.message.contains("again"), "{}", failure.message);
    assert_eq!(std::fs::read_to_string(&seen_file).unwrap().lines().filter(|l| l.starts_with("refs/heads/")).count(), 2, "run twice, never a third time");
    // Exit 1 refuses with the output.
    let failure = {
        let _env = ScopedEnv::set(&[("HOOK_EXIT", "1")]);
        preflight(&work, HookBoundary::Host, plan(&work, &policy, None, &GitAuth::none()).unwrap()).unwrap_err()
    };
    assert_eq!(failure.category, Category::PreflightFailed);
    assert!(failure.output.contains("hook says hi"));
}

/// The hook is agent-writable: one that floods stdout is never read whole
/// into the main process, only its ends are kept; and a chatty hook that
/// passes still lets the push go on (its tail is what the card shows).
#[cfg(unix)]
#[test]
fn a_preflight_hook_flooding_stdout_is_kept_to_its_ends() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    use std::os::unix::fs::PermissionsExt;
    let (_root, remote, work) = pair();
    commit(&work, "b.txt");
    let hooks = work.join(".githooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("pre-push");
    std::fs::write(&hook, format!("#!/bin/sh\nhead -c {} /dev/zero | tr '\\0' x\necho hook-passed\n", LANE_OUTPUT_CAP * 4)).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    sh(&work, &["config", "core.hooksPath", ".githooks"]);
    let policy = ProjectPolicy { confirmed_url: Some(format!("file://{}", remote.display())), ..propose_policy() };
    let before = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    let (_, output) = preflight(&work, HookBoundary::Host, before).map_err(|f| f.message).expect("a passing hook lets the push go on");
    assert!(output.trim_end().ends_with("hook-passed"), "{}", tail(&output, 200));
    assert!(output.len() <= OUTPUT_CAP + 8, "kept {} bytes", output.len());
    // The ends, not the whole: what the lane reads is bounded.
    let mut cmd = std::process::Command::new(&hook);
    let opts = crate::services::git_bounded::Opts { keep_stdout_ends: true, ..lane_opts(None, Duration::from_secs(60)) };
    let ran = crate::services::git_bounded::run(&mut cmd, opts).expect("ran");
    assert!(ran.output.status.success() && !ran.cut);
    assert!(ran.output.stdout.len() as u64 <= LANE_OUTPUT_CAP + 64, "kept {} bytes", ran.output.stdout.len());
}

/// Gap 18: the hook is agent-writable, so a Pusher whose binding holds no
/// fence scope is refused and the hook never runs on the host; a recorded
/// scope is where the preflight goes, and a fence that cannot run there
/// refuses too.
#[cfg(unix)]
#[test]
fn a_pusher_with_no_recorded_fence_scope_is_refused_and_its_hook_never_runs() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    use std::os::unix::fs::PermissionsExt;
    let (_root, remote, work) = pair();
    commit(&work, "b.txt");
    let hooks = work.join(".githooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("pre-push");
    let marker = work.join(".git").join("hook-ran");
    std::fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    sh(&work, &["config", "core.hooksPath", ".githooks"]);
    let policy = ProjectPolicy { confirmed_url: Some(format!("file://{}", remote.display())), ..propose_policy() };
    let s = session("tab:unrecorded", &work);
    let id = test_proposal(&s, &work);
    let p = get(&id).unwrap();
    assert_eq!(p.fence_scope, None);
    let failure = preflight(&work, HookBoundary::of(p.fence_scope.as_deref(), p.unfenced_host), plan(&work, &policy, None, &GitAuth::none()).unwrap()).unwrap_err();
    assert_eq!(failure.category, Category::FenceUnavailable, "{}", failure.message);
    assert!(!marker.exists(), "the hook ran with no fence scope recorded");
    // A scope the fence cannot build (an unknown one, or no fence on this
    // platform) refuses as well, never falling back to the host.
    let failure = preflight(&work, HookBoundary::Fence("gp-no-such-scope"), plan(&work, &policy, None, &GitAuth::none()).unwrap()).unwrap_err();
    assert_eq!(failure.category, Category::FenceUnavailable, "{}", failure.message);
    assert!(!marker.exists());
    proposals().lock().unwrap().retain(|p| p.id != id);
}

/// 2442g: an accepted unfenced tab (Windows) runs the hook on the host
/// only while the user's approval of the repo's hooks holds, and never
/// with the token; an unapproved or changed hook refuses and never runs.
#[cfg(unix)]
#[test]
fn an_unfenced_hosts_hook_runs_only_once_approved_and_without_the_token() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    use std::os::unix::fs::PermissionsExt;
    let (_root, remote, work) = pair();
    commit(&work, "b.txt");
    let hooks = work.join(".githooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let hook = hooks.join("pre-push");
    let marker = work.join(".git").join("hook-ran");
    std::fs::write(&hook, format!(concat!("#!/bin/sh\nprintf '%s' \"tok=${{", crate::app_upper!(), "_GIT_TOKEN:-unset}}\" > '{}'\n"), marker.display())).unwrap();
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    sh(&work, &["config", "core.hooksPath", ".githooks"]);
    let policy = ProjectPolicy { confirmed_url: Some(format!("file://{}", remote.display())), ..propose_policy() };
    let refuse = |_: &Path| Err::<(), String>("not approved".into());
    let failure = preflight_with(&work, HookBoundary::TrustedHost, plan(&work, &policy, None, &GitAuth::none()).unwrap(), &refuse).unwrap_err();
    assert_eq!(failure.category, Category::FenceUnavailable, "{}", failure.message);
    assert!(failure.message.contains("git bar"), "{}", failure.message);
    assert!(failure.trust.is_none(), "no trust request to show, so no review card");
    assert!(!marker.exists(), "an unapproved hook ran on the host");
    // The gate's own refusal carries what to show: the push becomes a review card.
    let ask = |_: &Path| Err::<(), String>(format!("{}{}", crate::services::exec_trust::TRUST_REQUIRED_PREFIX, json!({"kind":"git_hooks","fingerprint":"f"})));
    let failure = preflight_with(&work, HookBoundary::TrustedHost, plan(&work, &policy, None, &GitAuth::none()).unwrap(), &ask).unwrap_err();
    assert_eq!(failure.trust.as_ref().and_then(|t| t["fingerprint"].as_str()), Some("f"));
    assert!(!marker.exists(), "an unapproved hook ran on the host");
    let approve = |_: &Path| Ok::<(), String>(());
    let ran = {
        let _env = ScopedEnv::set(&[(crate::app_env!("GIT_TOKEN"), "leak-me-not")]);
        preflight_with(&work, HookBoundary::TrustedHost, plan(&work, &policy, None, &GitAuth::none()).unwrap(), &approve)
    };
    ran.map_err(|f| f.message).expect("an approved hook lets the push go on");
    assert_eq!(std::fs::read_to_string(&marker).unwrap(), "tok=unset");
}

#[test]
fn the_proposal_carries_the_fence_scope_its_binding_recorded() {
    let dir = Path::new("/nonexistent/gp-scope");
    let mut s = session("tab:recorded", dir);
    s.identity.push = Some(crate::services::root_mcp::PushBinding { dir: dir.to_path_buf(), fence_scope: Some("p".into()), unfenced_host: false, git_at_spawn: git_entry_identity(dir) });
    let p = new_proposal(&s, "p", dir, String::new());
    assert_eq!(p.fence_scope.as_deref(), Some("p"));
    assert!(matches!(HookBoundary::of(p.fence_scope.as_deref(), p.unfenced_host), HookBoundary::Fence("p")));
    assert!(matches!(HookBoundary::of(None, false), HookBoundary::Unrecorded));
    // 2442g: a recorded fence always wins; the host only for an accepted unfenced tab.
    assert!(matches!(HookBoundary::of(Some("p"), true), HookBoundary::Fence("p")));
    assert!(matches!(HookBoundary::of(None, true), HookBoundary::TrustedHost));
    assert!(!p.unfenced_host, "a binding nobody stamped runs no hook on the host");
}

#[cfg(target_os = "linux")]
#[test]
fn a_fenced_preflight_cannot_write_outside_the_project() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    if !crate::services::agent_fence::bwrap_available() { eprintln!("bubblewrap unavailable — skipping the fenced preflight test"); return; }
    let home = crate::paths::home_dir();
    let marker = home.join(format!(concat!(".", crate::app_slug!(), "-preflight-marker-{}"), std::process::id()));
    let _ = std::fs::remove_file(&marker);
    let hook = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(hook.path(), format!("#!/bin/sh\ntouch {} 2>/dev/null; echo done\n", marker.display())).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(hook.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
    // The scope is the root work dir: a known scope without a project entry.
    let root = crate::storage::root_work_dir();
    let _ = std::fs::create_dir_all(&root);
    let mut cmd = match crate::services::agent_fence::one_shot_command("root", &hook.path().to_string_lossy(), &[], &root) {
        Ok(cmd) => cmd,
        Err(e) => { eprintln!("fence refused ({e}) — skipping"); return; }
    };
    let ran = crate::services::git_bounded::run(&mut cmd, lane_opts(None, Duration::from_secs(30))).expect("bwrap ran");
    assert!(!marker.exists(), "the fenced hook wrote into $HOME: {}", lane_text(&ran.output).1);
    let _ = std::fs::remove_file(&marker);
}

#[test]
fn a_push_request_or_a_push_dismisses_every_tabs_older_cards_of_the_branch() {
    let dir = tempfile::tempdir().unwrap();
    let (s, other) = (session("tab:branch-cards", dir.path()), session("tab:branch-cards-other", dir.path()));
    let (theirs, feature, new) = (test_proposal(&other, dir.path()), test_proposal(&other, dir.path()), test_proposal(&s, dir.path()));
    for (id, branch) in [(&theirs, "develop"), (&feature, "feature"), (&new, "develop")] {
        update(id, |p| { p.status = Status::Pending; p.branch = Some(branch.into()); });
    }
    supersede_older(&new);
    let status = |id: &str| get(id).unwrap().status;
    assert_eq!((status(&theirs), status(&feature), status(&new)), (Status::Dismissed, Status::Pending, Status::Pending));
    // The newer card goes out: the branch's other pending cards go with it.
    let later = test_proposal(&other, dir.path());
    update(&later, |p| { p.status = Status::Pending; p.branch = Some("develop".into()); });
    dismiss_pushed_branch(&new, dir.path(), "develop", "0123456789abcdef0123456789abcdef01234567");
    assert_eq!((status(&later), status(&feature), status(&new)), (Status::Dismissed, Status::Pending, Status::Pending));
    proposals().lock().unwrap().retain(|p| !p.tab.starts_with("tab:branch-cards"));
}

/// A pending card for `work`'s `develop` at `head`, as the plan would stage it.
fn staged_card(tab: &str, work: &Path, remote: &Path, head: &str) -> String {
    let s = session(tab, work);
    let id = test_proposal(&s, work);
    set_pending(&id, &Plan { branch: "develop".into(), remote: "origin".into(), url: format!("file://{}", remote.display()), head: head.to_string(),
        remote_sha: sh(work, &["rev-parse", "origin/develop"]), to_default: false, default_branch: Some("main".into()), commits: vec!["b".into()], diffstat: String::new(), needs_url_confirm: false });
    id
}
/// Forget the answer for one card only: the cache is process-wide and tests run in parallel.
fn forget_settle_answers(id: &str) { settle_asked().lock().unwrap().remove(id); }

#[test]
fn a_card_the_remote_already_holds_is_dismissed_and_stays_listed_as_the_systems() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    let id = staged_card("tab:elsewhere", &work, &remote, &head);
    forget_settle_answers(&id);
    assert!(!settle_pushed_elsewhere(None, Some("tab:elsewhere")));
    assert_eq!(get(&id).unwrap().status, Status::Pending, "not on the remote yet");
    // The user pushes from a terminal, a commit past the card's.
    commit(&work, "c.txt");
    sh(&work, &["push", "-q", "origin", "develop"]);
    forget_settle_answers(&id);
    assert!(settle_pushed_elsewhere(None, Some("tab:elsewhere")));
    let p = get(&id).unwrap();
    assert_eq!((p.status, p.category, p.dismissed_by), (Status::Dismissed, Some(Category::Dismissed), Some(DismissedBy::System)), "{}", p.message);
    assert!(p.message.starts_with("Already on the remote"), "{}", p.message);
    proposals().lock().unwrap().retain(|p| p.tab != "tab:elsewhere");
}

/// Gap 89: `.git` is the fenced agent's to write, so a tracking ref it
/// forged says nothing about the remote.
#[test]
fn a_forged_tracking_ref_neither_settles_a_card_nor_is_asked_without_the_users_url() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    let id = staged_card("tab:forged", &work, &remote, &head);
    // The agent writes the tracking ref to the card's commit; the remote never got it.
    sh(&work, &["update-ref", "refs/remotes/origin/develop", &head]);
    forget_settle_answers(&id);
    assert!(!settle_pushed_elsewhere(None, Some("tab:forged")));
    assert_eq!(get(&id).unwrap().status, Status::Pending, "the remote does not hold the commit");
    // `remote.origin.url` re-read from the writable config is never asked: the card's own URL is.
    let other = _root.path().join("elsewhere.git");
    sh(_root.path(), &["init", "-q", "--bare", "-b", "main", other.to_str().unwrap()]);
    sh(&work, &["push", "-q", other.to_str().unwrap(), &format!("{head}:refs/heads/develop")]);
    sh(&work, &["config", "remote.origin.url", &format!("file://{}", other.display())]);
    forget_settle_answers(&id);
    assert!(!settle_pushed_elsewhere(None, Some("tab:forged")));
    assert_eq!(get(&id).unwrap().status, Status::Pending, "a rewritten remote URL is not consulted");
    // A card whose URL the user has not confirmed is not asked at all.
    update(&id, |p| p.needs_url_confirm = true);
    sh(&work, &["push", "-q", remote.to_str().unwrap(), &format!("{head}:refs/heads/develop")]);
    forget_settle_answers(&id);
    assert!(!settle_pushed_elsewhere(None, Some("tab:forged")));
    assert_eq!(get(&id).unwrap().status, Status::Pending);
    update(&id, |p| p.needs_url_confirm = false);
    forget_settle_answers(&id);
    assert!(settle_pushed_elsewhere(None, Some("tab:forged")), "the remote does hold it now");
    proposals().lock().unwrap().retain(|p| p.tab != "tab:forged");
}

#[test]
fn the_remote_is_asked_once_per_card_per_half_minute_and_never_by_the_agents_status_poll() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    let id = staged_card("tab:asked", &work, &remote, &head);
    forget_settle_answers(&id);
    assert!(!settle_pushed_elsewhere(None, Some("tab:asked")));
    sh(&work, &["push", "-q", "origin", "develop"]);
    assert!(!settle_pushed_elsewhere(None, Some("tab:asked")), "an answer stands for the recheck window");
    assert_eq!(get(&id).unwrap().status, Status::Pending);
    // The agent's own poll asks nobody, however long since.
    forget_settle_answers(&id);
    let s = session("tab:asked", &work);
    let status = call_status(&s, &work, &propose_policy());
    assert_eq!(status["proposals"][0]["status"], "pending", "git_push_status settles nothing");
    assert_eq!(get(&id).unwrap().status, Status::Pending);
    // The keyring-free process has no token to ask with: pending, too.
    serve_without_keyring_on_this_thread(true);
    assert!(!settle_pushed_elsewhere(None, Some("tab:asked")));
    serve_without_keyring_on_this_thread(false);
    assert_eq!(get(&id).unwrap().status, Status::Pending);
    assert!(settle_pushed_elsewhere(None, Some("tab:asked")));
    proposals().lock().unwrap().retain(|p| p.tab != "tab:asked");
}

#[test]
fn who_closed_a_card_is_recorded_and_only_the_users_dismissal_is_theirs() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    let (user, agent, newer, older) = (staged_card("tab:who", &work, &remote, &head), staged_card("tab:who-agent", &work, &remote, &head), staged_card("tab:who-new", &work, &remote, &head), staged_card("tab:who-old", &work, &remote, &head));
    assert_eq!(decide(&user, false).unwrap().dismissed_by, Some(DismissedBy::User));
    let s = session("tab:who-agent", &work);
    call_cancel(&s, &agent).unwrap();
    assert_eq!(get(&agent).unwrap().dismissed_by, Some(DismissedBy::System), "the agent's withdrawal");
    supersede_older(&newer);
    let (old, new) = (get(&older).unwrap(), get(&newer).unwrap());
    assert_eq!((old.status, old.dismissed_by, new.dismissed_by), (Status::Dismissed, Some(DismissedBy::System), None), "superseded");
    assert_eq!(proposal_view(&old)["dismissedBy"], "system");
    proposals().lock().unwrap().retain(|p| !p.tab.starts_with("tab:who"));
}

/// Gap 104: `decide` checks "pending" where the card cannot change before
/// it writes `Running`.
#[test]
fn a_card_changed_while_decide_waits_for_the_lock_is_not_pushed_or_overwritten() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    let id = staged_card("tab:cas", &work, &remote, &head);
    let remote_tip = || sh(&work, &["-C", remote.to_str().unwrap(), "rev-parse", "refs/heads/develop"]);
    let before = remote_tip();
    let lock = project_lock("p");
    let guard = lock.lock_ok();
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = std::thread::spawn({
        let id = id.clone();
        move || {
            AFTER_PENDING_CHECK.with(|slot| *slot.borrow_mut() = Some(Box::new(move || tx.send(()).unwrap())));
            decide(&id, true)
        }
    });
    rx.recv_timeout(Duration::from_secs(20)).expect("decide passed its first check");
    // Another request supersedes the card while the click waits for the lock.
    update(&id, |p| dismiss(p, DismissedBy::System, "Superseded by a newer request of this tab."));
    drop(guard);
    let decided = worker.join().unwrap();
    assert!(decided.is_err(), "{decided:?}");
    assert_eq!(get(&id).unwrap().status, Status::Dismissed, "Running never replaces Dismissed");
    assert_eq!(remote_tip(), before, "nothing was pushed");
    proposals().lock().unwrap().retain(|p| p.tab != "tab:cas");
}

#[test]
fn status_writes_are_compare_and_set_and_a_failure_never_replaces_pushed() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    let (id, ci) = (staged_card("tab:cas2", &work, &remote, &head), staged_card("tab:cas2", &work, &remote, &head));
    // Running: the agent cannot withdraw it and the user cannot dismiss it again.
    update(&id, |p| p.status = Status::Running);
    let s = session("tab:cas2", &work);
    assert_eq!(call_cancel(&s, &id).unwrap()["category"], "busy");
    assert!(update_from(&id, Status::Pending, |p| p.message = "x".into()).is_none());
    assert_eq!(get(&id).unwrap().status, Status::Running);
    // Pushed stays Pushed: a late failure (a twin release's tag_exists) only reports.
    update(&id, |p| { p.status = Status::Pushed; p.message = "Pushed develop.".into(); });
    let after = fail(&id, Failure::new(Category::TagExists, "tag exists")).unwrap();
    assert_eq!((after.status, after.category, after.message.as_str()), (Status::Pushed, None, "Pushed develop."));
    update(&id, |p| p.status = Status::Failed);
    assert_eq!(fail(&id, Failure::new(Category::Network, "n")).unwrap().status, Status::Failed);
    // An Allow whose write fails hands the card back; a decided one is not decided twice.
    update(&ci, |p| { p.kind = Kind::CiRepo; p.repo = Some("o/r".into()); });
    let card = get(&ci).unwrap();
    assert!(decide_ci_repo(&card, true, |_, _| Err("disk full".into())).is_err());
    assert_eq!(get(&ci).unwrap().status, Status::Pending, "a failed write leaves the card to press again");
    let mut allowed = 0;
    decide_ci_repo(&card, true, |_, _| { allowed += 1; Ok(()) }).unwrap();
    assert!(decide_ci_repo(&card, true, |_, _| { allowed += 1; Ok(()) }).is_err() && decide_ci_repo(&card, false, |_, _| Ok(())).is_err());
    assert_eq!((allowed, get(&ci).unwrap().status), (1, Status::Allowed));
    proposals().lock().unwrap().retain(|p| p.tab != "tab:cas2");
}

#[test]
fn a_push_triggers_branch_pattern_names_only_a_literal_or_a_literal_prefix() {
    for (pattern, branch, names) in [
        ("develop", "develop", true), ("develop", "develop2", false), ("release/**", "release/1.2", true), ("release/*", "release/x", true),
        ("release-*", "release-2", true), ("release-*", "main", false), ("v?", "v1", true),
        ("**", "develop", false), ("*", "develop", false), ("*-release", "x-release", false), ("!dependabot/**", "dependabot/x", false),
        ("", "develop", false), ("  main ", "main", true), ("[ab]c", "ac", false),
    ] {
        assert_eq!(pattern_names_branch(pattern, branch), names, "{pattern:?} vs {branch:?}");
    }
}

#[test]
fn push_branch_patterns_reads_the_yaml_shapes_and_names_nothing_for_the_rest() {
    let pats = |y: &str| push_branch_patterns(y);
    assert_eq!(pats("on:\n  push:\n    branches: [release/**, main]\n"), ["release/**", "main"]);
    assert_eq!(pats("name: x\non:\n  pull_request:\n  push:\n    branches:\n      - 'rel-*'\n      - dev\n"), ["rel-*", "dev"]);
    assert_eq!(pats("on:\n  push:\n    branches: only\n"), ["only"]);
    assert_eq!(pats("true:\n  push:\n    branches: [x]\n"), ["x"], "a YAML 1.1 reader's `on`");
    for none in ["on: push\n", "on: [push, pull_request]\n", "on:\n  push:\n", "on:\n  push:\n    tags: ['v*']\n", "on:\n  pull_request:\n    branches: [main]\n", "jobs: {}\n", "- a\n- b\n", "\u{0}: [:", "on: {push: {branches: {a: b}}}\n", ""] {
        assert!(pats(none).is_empty(), "{none:?}");
    }
    // CI on every branch names no branch.
    let ci = pats("on:\n  push:\n    branches: ['**', '!dependabot/**']\n");
    assert!(ci.iter().all(|p| !pattern_names_branch(p, "develop") && !pattern_names_branch(p, "release/1")), "{ci:?}");
    // An alias bomb in 64 KiB is refused, never expanded: the parser stops
    // after 100 alias jumps per event, so the work is bounded by the input
    // size. Asserted on that refusal, not on wall-clock time, which a
    // loaded test machine stretches past any fixed bound.
    let mut bomb = String::from("a0: &a0 [x, x, x, x, x, x, x, x, x, x]\n");
    for i in 1..9 { bomb.push_str(&format!("a{i}: &a{i} [{}]\n", vec![format!("*a{}", i - 1); 10].join(", "))); }
    let refused = serde_norway::from_str::<serde_norway::Value>(&bomb).expect_err("an alias bomb is refused");
    assert!(refused.to_string().contains("repetition limit exceeded"), "{refused}");
    assert!(pats(&bomb).is_empty());
}

fn commit_files(work: &Path, files: &[(&str, &str)]) -> String {
    for (name, text) in files {
        let path = work.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        sh(work, &["add", name]);
    }
    sh(work, &["commit", "-q", "-m", "files"]);
    sh(work, &["rev-parse", "HEAD"])
}

/// Gap 103: workflows are read from the commit that goes out.
#[test]
fn a_workflow_of_the_pushed_commit_makes_the_branch_it_names_need_a_card() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    let names = |head: &str, branch: &str| workflow_names_branch(&work, head, branch);
    let base = sh(&work, &["rev-parse", "HEAD"]);
    assert!(!names(&base, "develop"), "no workflow, no card");
    let head = commit_files(&work, &[(".github/workflows/rel.yml", "on:\n  push:\n    branches: [staging, 'release/**']\n"), (".github/workflows/ci.yml", "on:\n  push:\n    branches: ['**']\n")]);
    assert!(names(&head, "staging") && names(&head, "release/1.2"), "a literal name and a literal prefix");
    assert!(!names(&head, "feature/x") && !names(&head, "develop"), "CI on every branch names nothing");
    // The working tree is the agent's: an uncommitted edit, or one in a later commit, is not the pushed commit's.
    std::fs::write(work.join(".github/workflows/rel.yml"), "on:\n  push:\n    branches: [develop]\n").unwrap();
    assert!(!names(&head, "develop"), "not the committed blob");
    sh(&work, &["commit", "-q", "-a", "-m", "edit"]);
    assert!(names(&sh(&work, &["rev-parse", "HEAD"]), "develop") && !names(&head, "develop"), "each commit its own workflows");
    // A bad commit id is refused before it reaches git.
    assert!(!names("--all", "develop") && !names("HEAD", "develop"));
    // Past the cap of bytes, a workflow is not read.
    let padded = format!("# {}\non:\n  push:\n    branches: [huge]\n", "x".repeat(WORKFLOW_MAX_BYTES as usize));
    let big = commit_files(&work, &[(".github/workflows/big.yml", padded.as_str())]);
    assert!(names(&big, "huge") && names(&big, "feature/x"), "a workflow past {WORKFLOW_MAX_BYTES} bytes cannot be read, so every branch needs a card");
}

/// Padding a commit with decoy workflows must not hide the real one.
#[test]
fn workflows_past_the_file_cap_make_every_branch_need_a_card() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    let names: Vec<String> = (0..WORKFLOW_MAX_FILES).map(|i| format!(".github/workflows/a{i:02}.yml")).collect();
    let files: Vec<(&str, &str)> = names.iter().map(|n| (n.as_str(), "on: push\n")).collect();
    let at_cap = commit_files(&work, &files);
    assert!(!workflow_names_branch(&work, &at_cap, "feature/x"), "within the cap, workflows with no branch filter name nothing");
    let head = commit_files(&work, &[(".github/workflows/zz.yml", "on:\n  push:\n    branches: [late]\n")]);
    assert!(workflow_names_branch(&work, &head, "late") && workflow_names_branch(&work, &head, "feature/x"), "past {WORKFLOW_MAX_FILES} files every branch needs a card");
}

#[cfg(unix)]
#[test]
fn a_workflow_that_is_a_link_in_the_commit_is_not_followed() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    std::fs::create_dir_all(work.join(".github/workflows")).unwrap();
    std::fs::create_dir_all(work.join("ci")).unwrap();
    std::fs::write(work.join("ci/real.yml"), "on:\n  push:\n    branches: [linked]\n").unwrap();
    std::os::unix::fs::symlink("../../ci/real.yml", work.join(".github/workflows/l.yml")).unwrap();
    sh(&work, &["add", "ci/real.yml", ".github/workflows/l.yml"]);
    sh(&work, &["commit", "-q", "-m", "link"]);
    assert!(!workflow_names_branch(&work, &sh(&work, &["rev-parse", "HEAD"]), "linked"));
}

#[test]
fn main_master_and_workflow_branches_need_a_card_whatever_the_remotes_head_says() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (root, remote, work) = pair();
    // The remote's default is `develop`; releases come from `main`.
    sh(root.path(), &["-C", remote.to_str().unwrap(), "symbolic-ref", "HEAD", "refs/heads/develop"]);
    let policy = ProjectPolicy { confirmed_url: Some(format!("file://{}", remote.display())), ..propose_policy() };
    sh(&work, &["checkout", "-q", "main"]);
    commit(&work, "c.txt");
    let to_main = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    assert_eq!(to_main.default_branch.as_deref(), Some("develop"));
    assert!(to_main.to_default && must_stage(Level::Apply, &to_main), "main, though the remote's default is develop");
    // A topic branch named by a workflow trigger, and one that is not.
    sh(&work, &["checkout", "-q", "-b", "staging"]);
    sh(&work, &["push", "-q", "-u", "origin", "staging"]);
    let head = commit_files(&work, &[(".github/workflows/rel.yml", "on:\n  push:\n    branches: [staging]\n")]);
    let planned = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    assert!(planned.to_default && must_stage(Level::Apply, &planned), "staging deploys on push");
    sh(&work, &["checkout", "-q", "develop"]);
    commit(&work, "d.txt");
    let other = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    assert!(other.to_default, "develop is the remote's default here");
    sh(&work, &["checkout", "-q", "-b", "topic", "main"]);
    sh(&work, &["push", "-q", "-u", "origin", "topic"]);
    commit(&work, "e.txt");
    let topic = plan(&work, &policy, None, &GitAuth::none()).unwrap();
    assert!(!topic.to_default && !must_stage(Level::Apply, &topic), "an unnamed branch still goes at Apply");
    // A hook that committed moves the pushed commit: its workflows decide again.
    let moved = refresh_to_default(&work, &head, Plan { branch: "staging".into(), head: head.clone(), ..topic.clone() });
    assert!(!moved.to_default, "same commit, nothing re-read");
    let fresh = Plan { branch: "staging".into(), head: head.clone(), ..topic.clone() };
    assert!(refresh_to_default(&work, "0".repeat(40).as_str(), fresh).to_default, "a new tip is read");
}

/// Gap 102: the card's subjects and file list are what the user decides on.
#[test]
fn subjects_lose_invisible_characters_and_the_card_lists_changed_files_sensitive_first() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    let base = sh(&work, &["rev-parse", "HEAD"]);
    std::fs::write(work.join("a.txt"), "changed\n").unwrap();
    for (name, text) in [("docs/readme.md", "d\n"), ("src/main.rs", "m\n"), (".github/workflows/ci.yml", "on: push\n"), ("package.json", "{}\n"), ("a\u{202E}b\u{200B}.txt", "x\n")] {
        let path = work.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }
    sh(&work, &["add", "-A"]);
    sh(&work, &["commit", "-q", "-m", "ship it \u{202E}exe.txt\u{200B} now"]);
    let head = sh(&work, &["rev-parse", "HEAD"]);
    let (commits, _) = commits_between(&work, &base, &head);
    assert_eq!(commits.len(), 1);
    assert!(commits[0].ends_with("ship it exe.txt now"), "{:?}", commits[0]);
    assert!(!commits[0].contains(['\u{202E}', '\u{200B}']), "{:?}", commits[0]);
    let (files, total) = changed_files(&work, &base, &head);
    assert_eq!(total, 6);
    assert_eq!(&files[..2], [".github/workflows/ci.yml".to_string(), "package.json".to_string()].map(|f| format!("A {f}")), "workflow and manifest first: {files:?}");
    assert!(files.contains(&"M a.txt".to_string()) && files.contains(&"A src/main.rs".to_string()), "{files:?}");
    assert!(files.iter().all(|f| !f.contains(['\u{202E}', '\u{200B}'])) && files.contains(&"A ab.txt".to_string()), "{files:?}");
    // Capped, with the real count.
    let many: Vec<(String, String)> = (0..70).map(|i| (format!("gen/f{i:02}.txt"), "x\n".to_string())).chain([(".husky/pre-push".to_string(), "#!/bin/sh\n".to_string())]).collect();
    let refs: Vec<(&str, &str)> = many.iter().map(|(n, t)| (n.as_str(), t.as_str())).collect();
    let big = commit_files(&work, &refs);
    let (files, total) = changed_files(&work, &head, &big);
    assert_eq!((files.len(), total), (FILES_CAP, 71));
    assert_eq!(files[0], "A .husky/pre-push", "a hook is listed first even among many");
}

#[test]
fn approval_is_stale_once_the_branch_moves_and_the_first_url_is_confirmed_on_push() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let head = commit(&work, "b.txt");
    let s = session("tab:approve", &work);
    let id = test_proposal(&s, &work);
    let plan = Plan { branch: "develop".into(), remote: "origin".into(), url: format!("file://{}", remote.display()), head: head.clone(),
        remote_sha: sh(&work, &["rev-parse", "origin/develop"]), to_default: false, default_branch: Some("main".into()), commits: vec!["b".into()], diffstat: String::new(), needs_url_confirm: false };
    set_pending(&id, &plan);
    commit(&work, "moved.txt");
    let decided = decide(&id, true).unwrap();
    assert_eq!((decided.status, decided.category), (Status::Failed, Some(Category::StaleApproval)));
    assert_ne!(sh(&work, &["-C", remote.to_str().unwrap(), "rev-parse", "refs/heads/develop"]), head, "nothing was pushed");
    assert!(decide(&id, true).is_err(), "a decided proposal stays decided");
    // Dismiss.
    let id = test_proposal(&s, &work);
    set_pending(&id, &plan);
    assert_eq!(decide(&id, false).unwrap().status, Status::Dismissed);
    // A finished card closes; the record stays for `git_push_status`.
    assert!(clear(&id).unwrap().cleared);
    assert!(proposals_for(None, Some("tab:approve")).iter().any(|p| p.id == id && p.cleared));
    // Approve for real, with the branch where the approval left it.
    let head = sh(&work, &["rev-parse", "HEAD"]);
    let id = test_proposal(&s, &work);
    set_pending(&id, &Plan { head: head.clone(), ..plan.clone() });
    let pushed = decide(&id, true).unwrap();
    assert_eq!((pushed.status, pushed.category), (Status::Pushed, None), "{}", pushed.message);
    assert_eq!(sh(&work, &["-C", remote.to_str().unwrap(), "rev-parse", "refs/heads/develop"]), head);
    assert!(pushed.state.remote_sha.as_deref() == Some(head.as_str()));
}

#[test]
fn a_branch_moved_after_approval_never_sends_the_new_commit() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let approved = commit(&work, "b.txt");
    let remote_sha = sh(&work, &["rev-parse", "origin/develop"]);
    let s = session("tab:moved", &work);
    let id = test_proposal(&s, &work);
    let plan = Plan { branch: "develop".into(), remote: "origin".into(), url: format!("file://{}", remote.display()), head: approved.clone(),
        remote_sha: remote_sha.clone(), to_default: false, default_branch: Some("main".into()), commits: vec!["b".into()], diffstat: String::new(), needs_url_confirm: false };
    set_pending(&id, &plan);
    // The approval check passes; the agent then fast-forwards the branch
    // while the remote is queried, right before the transport.
    let w = work.clone();
    let unseen = Arc::new(Mutex::new(String::new()));
    let slot = unseen.clone();
    BEFORE_TRANSPORT.with(|b| *b.borrow_mut() = Some(Box::new(move || { *slot.lock().unwrap() = commit(&w, "unseen.txt"); })));
    let pushed = decide(&id, true).unwrap();
    let unseen = unseen.lock().unwrap().clone();
    assert_eq!(unseen.len(), 40, "the branch really moved");
    assert_eq!(sh(&work, &["rev-parse", "refs/heads/develop"]), unseen);
    assert_eq!((pushed.status, pushed.category), (Status::Pushed, None), "{}", pushed.message);
    assert_eq!(sh(&work, &["-C", remote.to_str().unwrap(), "rev-parse", "refs/heads/develop"]), approved, "the card's SHA landed");
    let has = |sha: &str| Command::new("git").args(["cat-file", "-e", sha]).current_dir(&remote).output().unwrap().status.success();
    assert!(!has(&unseen), "the commit the card did not list never reached the remote");

    // Apply (no card): the transport sends the SHA its plan validated,
    // not wherever the branch points by then.
    let validated = commit(&work, "c.txt");
    let policy = ProjectPolicy { confirmed_url: Some(format!("file://{}", remote.display())), ..propose_policy() };
    let p = super::plan(&work, &policy, None, &GitAuth::none()).unwrap();
    assert_eq!(p.head, validated);
    let later = commit(&work, "later.txt");
    transport(&work, &p, &GitAuth::none()).unwrap();
    assert_eq!(sh(&work, &["-C", remote.to_str().unwrap(), "rev-parse", "refs/heads/develop"]), validated);
    assert!(!has(&later));
}

#[test]
fn a_replace_graft_neither_hides_a_commit_nor_fakes_a_fast_forward() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, remote, work) = pair();
    let base = sh(&work, &["rev-parse", "origin/develop"]);
    commit(&work, "hidden.txt");
    let tip = commit(&work, "tip.txt");
    // `refs/replace` is writable in the fence; plain git now skips the
    // hidden commit, while pack-objects would still send it.
    sh(&work, &["replace", "--graft", &tip, &base]);
    assert_eq!(sh(&work, &["log", "--format=%H", &format!("{base}..{tip}")]), tip);
    let p = super::plan(&work, &propose_policy(), None, &GitAuth::none()).unwrap();
    assert_eq!(p.commits.len(), 2, "the card lists the hidden commit: {:?}", p.commits);
    assert!(p.commits.iter().any(|c| c.ends_with("hidden.txt")), "{:?}", p.commits);
    sh(&work, &["replace", "-d", &tip]);

    // A graft making a diverged tip look like a fast-forward of the remote.
    sh(&work, &["reset", "-q", "--hard", &base]);
    let theirs = commit(&work, "theirs.txt");
    sh(&work, &["push", "-q", "origin", "develop"]);
    sh(&work, &["reset", "-q", "--hard", &base]);
    let ours = commit(&work, "ours.txt");
    sh(&work, &["replace", "--graft", &ours, &theirs]);
    assert_eq!(super::plan(&work, &propose_policy(), None, &GitAuth::none()).unwrap_err().category, Category::Diverged);
    let forced = Plan { branch: "develop".into(), remote: "origin".into(), url: format!("file://{}", remote.display()), head: ours,
        remote_sha: theirs.clone(), to_default: false, default_branch: Some("main".into()), commits: vec![], diffstat: String::new(), needs_url_confirm: false };
    assert!(transport(&work, &forced, &GitAuth::none()).is_err(), "the transport refuses the non-fast-forward too");
    assert_eq!(sh(&work, &["-C", remote.to_str().unwrap(), "rev-parse", "refs/heads/develop"]), theirs);
}

#[test]
fn the_rpc_answers_level_off_and_lists_status() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    let s = session("tab:rpc", &work);
    let state = local_state(&work);
    assert_eq!(state.branch.as_deref(), Some("develop"));
    assert_eq!(state.upstream.as_deref(), Some("origin/develop"));
    assert_eq!((state.ahead, state.behind), (0, 0));
    commit(&work, "b.txt");
    assert_eq!(local_state(&work).ahead, 1);
    let off = call_push(&s, "p", &work, Level::Off, PushArgs { branch: None, note: None }).unwrap();
    assert_eq!(off["category"], "level_off");
    assert!(off["message"].as_str().unwrap().contains("Manage CLIs"));
    let status = call_status(&s, &work, &propose_policy());
    assert_eq!(status["level"], "propose");
    assert_eq!(status["allowedBranches"], json!(["develop", "main"]), "the default branch is pushable, behind a card");
    assert_eq!(status["defaultBranch"], "main");
    assert_eq!(status["state"]["ahead"], 1);
    let reply = handle_message(&s, &json!({"jsonrpc":"2.0","id":7,"method":"tools/list"})).0.unwrap();
    let names: Vec<&str> = reply["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, tool_names());
    for tool in reply["result"]["tools"].as_array().unwrap() {
        for (_, prop) in tool["inputSchema"]["properties"].as_object().unwrap() { assert!(prop["description"].is_string()); }
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
    let refused = json!({"jsonrpc":"2.0","id":1,"result":{"isError":false,"structuredContent":{"status":"refused","category":"branch_protected"}}});
    assert_eq!(refusal_reason(&refused), Some("branch_protected"));
    assert_eq!(refusal_reason(&json!({"jsonrpc":"2.0","id":1,"result":{"isError":false,"structuredContent":{"status":"pushed"}}})), None);
}

fn ci_cards(project: &str) -> Vec<Proposal> {
    proposals_for(Some(project), None).into_iter().filter(|p| p.kind == Kind::CiRepo).collect()
}

/// Gap 19 (decision A2): CI is read only for the repo of the confirmed
/// push URL or one the user allowed on a card; anything else stages one
/// card per project and repo, outside the push budget, and is refused.
#[test]
fn ci_reads_go_only_to_a_confirmed_repo_and_stage_one_card() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    sh(&work, &["remote", "set-url", "origin", "https://github.com/Octo-Org/Some-Repo.git"]);
    let project = "p-ci-gate";
    let s = session("tab:ci-gate", &work);
    let other = session("tab:ci-gate-2", &work);
    for s in [&s, &other] { proposals().lock().unwrap().retain(|p| p.tab != s.identity.tab); }
    // The confirmed push URL's repo passes, compared in lowercase and
    // across git's spellings.
    let confirmed = ProjectPolicy { confirmed_url: Some("git@github.com:octo-org/some-repo".into()), ..propose_policy() };
    let target = ci_target(&s, project, &work, &confirmed, &[]).unwrap();
    assert_eq!((target.owner.as_str(), target.repo.as_str(), target.branch.as_deref()), ("Octo-Org", "Some-Repo", Some("develop")));
    assert!(ci_cards(project).is_empty(), "nothing staged for a confirmed repo");
    // Neither confirmed nor listed: refused, one card.
    let refused = ci_target(&s, project, &work, &propose_policy(), &[]).unwrap_err();
    assert_eq!((refused["status"].as_str(), refused["category"].as_str()), (Some("refused"), Some("ci_repo_unconfirmed")), "{refused}");
    assert!(refused["message"].as_str().unwrap().contains("Allow CI for octo-org/some-repo"), "{refused}");
    let card = refused["requestId"].as_str().unwrap().to_string();
    let cards = ci_cards(project);
    assert_eq!(cards.len(), 1);
    assert_eq!((cards[0].status, cards[0].repo.as_deref(), cards[0].url.as_deref(), cards[0].branch.as_deref()),
        (Status::Pending, Some("octo-org/some-repo"), Some("https://github.com/Octo-Org/Some-Repo.git"), None));
    // Asked again, from this tab or another of the project: the same card.
    assert_eq!(ci_target(&s, project, &work, &propose_policy(), &[]).unwrap_err()["requestId"], card.as_str());
    assert_eq!(ci_target(&other, project, &work, &propose_policy(), &[]).unwrap_err()["requestId"], card.as_str());
    assert_eq!(ci_cards(project).len(), 1, "deduped per project and repo");
    // A confirmed push URL of another repo does not cover this one.
    let elsewhere = ProjectPolicy { confirmed_url: Some("https://github.com/octo-org/other".into()), ..propose_policy() };
    assert!(ci_target(&s, project, &work, &elsewhere, &[]).is_err());
    // A second repo gets its own card; neither counts toward the pending
    // limit of pushes.
    sh(&work, &["remote", "set-url", "origin", "https://github.com/octo-org/second"]);
    let second = ci_target(&s, project, &work, &propose_policy(), &[]).unwrap_err()["requestId"].as_str().unwrap().to_string();
    assert_ne!(second, card);
    for c in ci_cards(project) { update(&c.id, |p| p.session = format!("test-{}", p.session)); }
    let push = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"git_push","arguments":{}}});
    assert!(admit(&s, &push).is_ok(), "CI cards never fill the pending slots");
    // Dismiss works as for pushes; Allow records the repo and the read goes.
    assert_eq!(decide(&second, false).unwrap().status, Status::Dismissed);
    let mut written = Vec::new();
    let allowed = decide_ci_repo(&get(&card).unwrap(), true, |project, repo| { written.push((project.to_string(), repo.to_string())); Ok(()) }).unwrap();
    assert_eq!((allowed.status, allowed.category), (Status::Allowed, None));
    assert_eq!(written, vec![(project.to_string(), "octo-org/some-repo".to_string())]);
    assert!(decide(&card, true).is_err(), "a decided card stays decided");
    sh(&work, &["remote", "set-url", "origin", "https://github.com/OCTO-ORG/some-repo"]);
    assert!(ci_target(&s, project, &work, &propose_policy(), &["octo-org/some-repo".into()]).is_ok());
    let staged = ci_cards(project).len();
    // Not GitHub: `not_github` as before, no card.
    sh(&work, &["remote", "set-url", "origin", "https://gitlab.com/o/r.git"]);
    let not_github = ci_target(&s, project, &work, &propose_policy(), &[]).unwrap_err();
    assert_eq!(not_github["category"], "not_github", "{not_github}");
    // The Mobile host cannot show a card: refused, nothing staged.
    sh(&work, &["remote", "set-url", "origin", "https://github.com/o/third"]);
    serve_without_keyring_on_this_thread(true);
    let headless = ci_target(&s, project, &work, &propose_policy(), &[]).unwrap_err();
    serve_without_keyring_on_this_thread(false);
    assert_eq!(headless["category"], "ci_repo_unconfirmed");
    assert!(headless.get("requestId").is_none() && headless["message"].as_str().unwrap().contains("restart this tab"), "{headless}");
    assert_eq!(ci_cards(project).len(), staged, "nothing staged without a window");
    assert_eq!(Category::from_str("ci_repo_unconfirmed"), Some(Category::CiRepoUnconfirmed));
    assert_eq!(Category::from_str("repo_changed"), Some(Category::RepoChanged));
    proposals().lock().unwrap().retain(|p| p.project != project);
}

/// A release whose CI gate meets an unconfirmed repo stages the same card.
#[test]
fn a_release_refused_for_an_unconfirmed_ci_repo_stages_the_card() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, _remote, work) = pair();
    sh(&work, &["remote", "set-url", "origin", "https://github.com/o/released"]);
    let s = session("tab:ci-release", &work);
    let mut base = new_proposal(&s, "p-ci-release", &work, String::new());
    base.session = format!("test-{}", base.session);
    let failure = release_failure(&base, Failure::new(Category::CiRepoUnconfirmed, "x"));
    assert_eq!(failure.category, Category::CiRepoUnconfirmed);
    assert!(failure.message.contains("Allow CI for o/released"), "{}", failure.message);
    assert_eq!(ci_cards("p-ci-release").len(), 1);
    let other = release_failure(&base, Failure::new(Category::NotPushed, "y"));
    assert_eq!((other.category, other.message.as_str()), (Category::NotPushed, "y"), "other refusals pass through");
    proposals().lock().unwrap().retain(|p| p.project != "p-ci-release");
}

/// The confirmed-repo list sits beside the policy block, never in it: an
/// entry without it round-trips unchanged and an old build's strict
/// policy parse never sees it.
#[test]
fn the_ci_repo_list_is_optional_lowercase_and_outside_the_policy_block() {
    let raw = r#"[{"id":"p","name":"P","status":"active","position":0,"local_file":"/x/project.json","git_push_mcp":{"level":"apply"},"directory":"/x"}]"#;
    let mut list: crate::schema::projects::ProjectsList = serde_json::from_str(raw).unwrap();
    assert!(ci_repos_of(&list[0]).is_empty());
    assert_eq!(serde_json::to_value(&list).unwrap(), serde_json::from_str::<Value>(raw).unwrap(), "an entry without the list is written back unchanged");
    add_ci_repo(&mut list[0], "octo-org/some-repo").unwrap();
    add_ci_repo(&mut list[0], "octo-org/some-repo").unwrap();
    assert_eq!(list[0].extra["git_ci_repos"], json!(["octo-org/some-repo"]), "listed once");
    for bad in ["Octo-Org/Some-Repo", "o", "o/r/x", "../r", ""] { assert!(add_ci_repo(&mut list[0], bad).is_err(), "{bad}"); }
    let policy: ProjectPolicy = serde_json::from_value(list[0].extra["git_push_mcp"].clone()).unwrap();
    assert_eq!(policy.level, Some(Level::Apply), "the policy block is untouched and still parses strictly");
    list[0].extra.insert("git_ci_repos".into(), json!(["ok/one", 7, "Upper/Case", "a/b/c"]));
    assert_eq!(ci_repos_of(&list[0]), vec!["ok/one".to_string()], "malformed rows are ignored");
    list[0].extra.insert("git_ci_repos".into(), json!("nonsense"));
    assert!(ci_repos_of(&list[0]).is_empty());
    let none = ProjectPolicy::default();
    assert!(ci_repo_allowed(&none, &["octo-org/some-repo".into()], "ssh://git@github.com/Octo-Org/Some-Repo.git"));
    assert!(!ci_repo_allowed(&none, &[], "https://github.com/octo-org/some-repo"));
    assert!(!ci_repo_allowed(&none, &["octo-org/some-repo".into()], "https://github.com.evil.example/octo-org/some-repo"));
    let confirmed = ProjectPolicy { confirmed_url: Some("https://github.com/Octo-Org/Some-Repo.git".into()), ..ProjectPolicy::default() };
    assert!(ci_repo_allowed(&confirmed, &[], "git@github.com:octo-org/some-repo"));
    assert!(!ci_repo_allowed(&confirmed, &[], "git@github.com:octo-org/some-repo-2"));
}

/// Gap 19 defence in depth: a git dir made (or a nearer one planted)
/// after the tab started is refused as `repo_changed` before any push,
/// release or CI read; the one there at spawn passes.
#[test]
fn a_repo_made_after_spawn_is_refused_for_push_release_and_ci() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let s = session("tab:repo-changed", &project);
    let binding = s.identity.push.clone().unwrap();
    sh(&project, &["init", "-q", "-b", "main"]);
    sh(&project, &["remote", "add", "origin", "https://github.com/someone/private"]);
    assert_ne!(binding.git_at_spawn, git_entry_identity(&project), "the new .git is another entry");
    let call = |name: &str, args: Value| json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}});
    for (name, args) in [("git_push", json!({})), ("git_release", json!({})), ("ci_runs", json!({})), ("ci_run", json!({"id":1})), ("ci_security_alerts", json!({})), ("ci_dependabot_alerts", json!({}))] {
        let (reply, changed) = handle_message(&s, &call(name, args));
        let reply = reply.unwrap();
        assert!(!changed);
        assert_eq!(reply["result"]["structuredContent"]["category"], "repo_changed", "{name}: {reply}");
        assert!(reply["result"]["structuredContent"]["message"].as_str().unwrap().contains("restart this tab"));
        assert_eq!(refusal_reason(&reply), Some("repo_changed"));
    }
    assert!(proposals_for(None, Some("tab:repo-changed")).is_empty(), "nothing staged");
    // A tab started with that repo: it passes, until a nearer one appears.
    let started = session("tab:repo-same", &project);
    assert!(repo_changed(started.identity.push.as_ref().unwrap()).is_none());
    let sub = project.join("sub");
    std::fs::create_dir(&sub).unwrap();
    let in_sub = session("tab:repo-sub", &sub);
    let sub_binding = in_sub.identity.push.clone().unwrap();
    assert_eq!(sub_binding.git_at_spawn, git_entry_identity(&project), "discovery walks up");
    assert!(repo_changed(&sub_binding).is_none());
    sh(&sub, &["init", "-q"]);
    assert_eq!(repo_changed(&sub_binding).unwrap()["category"], "repo_changed", "a nearer .git planted after spawn");
    // No git dir at spawn and none now: still refused.
    let bare = PushBinding { dir: root.path().join("none"), fence_scope: None, unfenced_host: false, git_at_spawn: None };
    assert_eq!(repo_changed(&bare).unwrap()["category"], "repo_changed");
}

/// Reviewer, gap 19: an empty `.git` folder at spawn is not a repo to git,
/// and `git init` fills it in place (same inode). Discovery passes over it
/// at spawn, so the repo made in it afterwards is refused. A `.git` link
/// counts as its target: swapping what it names is another repo.
#[test]
fn a_git_init_into_an_empty_dot_git_after_spawn_is_refused() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let root = tempfile::tempdir().unwrap();
    let project = root.path().join("project");
    std::fs::create_dir_all(project.join(".git")).unwrap();
    let s = session("tab:empty-dot-git", &project);
    let binding = s.identity.push.clone().unwrap();
    assert_eq!(binding.git_at_spawn, git_entry_identity(root.path()), "an empty .git is passed over, as git does");
    sh(&project, &["init", "-q", "-b", "main"]);
    assert!(git_entry_identity(&project).is_some());
    assert_eq!(repo_changed(&binding).unwrap()["category"], "repo_changed", "the repo filled into the empty .git is new");
    let started = session("tab:filled-dot-git", &project);
    assert!(repo_changed(started.identity.push.as_ref().unwrap()).is_none(), "a tab started with it keeps it");

    #[cfg(unix)]
    {
        let linked = root.path().join("linked");
        std::fs::create_dir(&linked).unwrap();
        let (one, two) = (root.path().join("one"), root.path().join("two"));
        for target in [&one, &two] {
            std::fs::create_dir(target).unwrap();
            sh(target, &["init", "-q", "-b", "main"]);
        }
        std::os::unix::fs::symlink(one.join(".git"), linked.join(".git")).unwrap();
        let s = session("tab:linked-dot-git", &linked);
        let binding = s.identity.push.clone().unwrap();
        assert_eq!(binding.git_at_spawn, git_entry_identity(&one), "a link counts as its target");
        assert!(repo_changed(&binding).is_none());
        // The link stays; the folder it names is swapped for another repo.
        std::fs::rename(one.join(".git"), one.join(".git-old")).unwrap();
        std::fs::rename(two.join(".git"), one.join(".git")).unwrap();
        assert_eq!(repo_changed(&binding).unwrap()["category"], "repo_changed", "a swapped link target is another repo");
    }
}
