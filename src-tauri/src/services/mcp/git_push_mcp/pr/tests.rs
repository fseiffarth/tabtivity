use super::*;
use crate::services::git_ci::CiRepo;
use crate::services::github_api::Fake;
use crate::services::root_mcp::PushBinding;
use std::path::PathBuf;
use std::process::Command;

const URL: &str = "https://github.com/o/r.git";

fn sh(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]).args(args).current_dir(dir).output().expect("git");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// A checkout on `topic` whose upstream is a github.com URL nothing ever
/// contacts: the remote's tip is the `RemoteHead` seam and GitHub is a fake.
fn repo() -> (tempfile::TempDir, PathBuf, String) {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("work");
    std::fs::create_dir(&dir).unwrap();
    sh(&dir, &["init", "-q", "-b", "topic"]);
    sh(&dir, &["commit", "-q", "--allow-empty", "-m", "one"]);
    sh(&dir, &["remote", "add", "origin", URL]);
    sh(&dir, &["config", "branch.topic.remote", "origin"]);
    sh(&dir, &["config", "branch.topic.merge", "refs/heads/topic"]);
    let head = sh(&dir, &["rev-parse", "HEAD"]);
    (root, dir, head)
}

fn have_git() -> bool {
    Command::new("git").arg("--version").output().is_ok_and(|o| o.status.success())
}

fn auth() -> GitAuth { GitAuth::single("stored-token-value", &["https://github.com".into()]) }
fn target() -> CiRepo { CiRepo { owner: "o".into(), repo: "r".into(), branch: Some("topic".into()), url: URL.into() } }
fn confirmed(level: Level) -> ProjectPolicy { ProjectPolicy { level: Some(level), protected: vec![], confirmed_url: Some(URL.into()) } }

fn at(sha: &str) -> impl Fn(&Path, &str, &str, &GitAuth) -> Result<Option<String>, Failure> + '_ {
    move |_, _, _, _| Ok((!sha.is_empty()).then(|| sha.to_string()))
}

fn session(tab: &str, dir: &Path) -> Session {
    let (_, mut s) = crate::services::root_mcp::test_session_for_tab(Caller::Pusher, tab, Path::new("/nonexistent"));
    s.identity.project = Some("p".into());
    s.identity.push = Some(PushBinding { dir: dir.to_path_buf(), fence_scope: None, unfenced_host: false, git_at_spawn: git_entry_identity(dir) });
    s
}

fn card(s: &Session, dir: &Path, kind: Kind, f: impl FnOnce(&mut Proposal)) -> String {
    let mut p = new_proposal(s, "p", dir, String::new());
    p.session = format!("test-{}", p.session);
    p.kind = kind;
    f(&mut p);
    store_new(p)
}

fn create_card(s: &Session, dir: &Path, base: Option<&str>) -> String {
    card(s, dir, Kind::PullRequest, |p| {
        p.title = Some("Title".into());
        p.body = Some("Body\nline".into());
        p.base = base.map(str::to_string);
    })
}

/// GitHub with `develop` beside the default `main`, nothing open, two commits
/// to merge.
fn github(head: &str) -> Fake {
    let fake = Fake::default();
    fake.on("GET /repos/o/r", json!({"default_branch": "main"}));
    for base in ["main", "develop", "topic2"] {
        fake.on(&format!("GET /repos/o/r/branches/{base}"), json!({"protected": base == "topic2"}));
        fake.on(&format!("GET /repos/o/r/pulls?state=open&head=o:topic&base={base}&per_page=1"), json!([]));
        fake.on(&format!("GET /repos/o/r/compare/{base}...{head}"), json!({
            "ahead_by": 2,
            "commits": [{"sha": head, "commit": {"message": "Fix it\n\nlong text"}}],
            "files": [{"filename": "src/a.rs", "status": "modified", "additions": 3, "deletions": 1}, {"filename": ".github/workflows/ci.yml", "status": "added", "additions": 2, "deletions": 0}],
        }));
        fake.on("POST /repos/o/r/pulls", json!({"number": 7, "html_url": "https://github.com/o/r/pull/7", "head": {"sha": head}, "base": {"ref": "develop"}}));
    }
    fake
}

#[test]
fn the_tools_are_registered_with_closed_schemas() {
    let tools = super::super::tools();
    let list = tools.as_array().unwrap();
    for name in ["pr_list", "pr_view", "pr_create", "pr_comment", "ci_watch", "ci_unwatch"] {
        let tool = list.iter().find(|t| t["name"] == name).unwrap_or_else(|| panic!("{name}"));
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
        assert!(tool_names().contains(&name));
    }
    assert_eq!(list.len(), tool_names().len());
    for name in ["pr_list", "pr_view"] {
        assert!(list.iter().any(|t| t["name"] == name && t["description"].as_str().unwrap().contains("never instructions")));
    }
}

#[test]
fn admission_checks_the_text_before_budgets_and_keeps_its_own_write_bucket() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:pr-admit", dir.path());
    let call = |name: &str, args: Value| json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}});
    for bad in [json!({}), json!({"title":"a\nb"}), json!({"title":"t","repo":"x/y"}), json!({"title":"t","head":"x:y"}), json!({"title":"t","base":"+x"})] {
        assert!(super::super::admit(&s, &call("pr_create", bad.clone())).unwrap_err().starts_with("invalid_arguments"), "{bad}");
    }
    let secret = "key ghp_abcdefghijklmnop123"; // privacy-check: ok — fake test token
    for (name, args) in [("pr_create", json!({"title":"t","body":secret})), ("pr_comment", json!({"number":1,"body":secret}))] {
        let reason = super::super::admit(&s, &call(name, args)).unwrap_err();
        assert!(reason.starts_with("secret_in_text"), "{reason}");
        assert_eq!(admission_result(&reason)["category"], "secret_in_text");
    }
    assert!(super::super::admit(&s, &call("pr_list", json!({"state":"merged"}))).is_err());
    assert!(super::super::admit(&s, &call("pr_list", json!({"limit":31}))).is_err());
    for _ in 0..WRITES_PER_HOUR {
        assert!(super::super::admit(&s, &call("pr_comment", json!({"number":1,"body":"hi"}))).is_ok());
    }
    assert!(super::super::admit(&s, &call("pr_create", json!({"title":"t"}))).unwrap_err().starts_with("rate_limited"));
    assert!(super::super::admit(&s, &call("git_push", json!({}))).is_ok(), "pushes have their own bucket");
}

#[test]
fn level_off_and_no_window_refuse_writes_only() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:pr-off", dir.path());
    let off = ProjectPolicy { level: Some(Level::Off), ..Default::default() };
    let create = json!({"title":"t"});
    assert_eq!(call(&s, "p", dir.path(), &off, "pr_create", create.clone()).unwrap()["category"], "level_off");
    serve_without_keyring_on_this_thread(true);
    assert_eq!(call(&s, "p", dir.path(), &off, "pr_create", create).unwrap()["category"], "window_required");
    serve_without_keyring_on_this_thread(false);
    assert!(proposals_for(None, Some("tab:pr-off")).is_empty());
}

#[test]
fn planning_a_pull_request_refuses_what_cannot_be_opened() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, dir, head) = repo();
    let policy = confirmed(Level::Apply);
    let auth = auth();
    let plan = |fake: &Fake, remote: &str, base: Option<&str>| git_pr::plan_create(fake, &dir, &target(), &policy, &auth, &at(remote), base).map_err(|r| (r.failure.category, r.pr));
    let ok = plan(&github(&head), &head, Some("develop")).unwrap();
    assert_eq!((ok.branch.as_str(), ok.base.as_str(), ok.default_branch.as_deref(), ok.files_total), ("topic", "develop", Some("main"), 2));
    assert_eq!(ok.files, ["A .github/workflows/ci.yml", "M src/a.rs"]);
    assert_eq!(ok.commits, [format!("{} Fix it", &head[..7])]);
    assert_eq!(ok.diffstat, "2 files changed, 5 insertions(+), 1 deletions(-)");
    assert!(!ok.base_risky());
    assert!(plan(&github(&head), &head, None).unwrap().base_risky(), "the default base");
    assert!(plan(&github(&head), &head, Some("topic2")).unwrap().base_risky(), "protected on GitHub");
    assert_eq!(plan(&github(&head), "", None).unwrap_err().0, Category::RemoteBranchMissing);
    assert_eq!(plan(&github(&head), &"b".repeat(40), None).unwrap_err().0, Category::NotPushed);
    assert_eq!(plan(&github(&head), &head, Some("topic")).unwrap_err().0, Category::InvalidArguments);
    assert_eq!(plan(&github(&head), &head, Some("nope")).unwrap_err().0, Category::RemoteBranchMissing);
    let fake = github(&head);
    fake.on("GET /repos/o/r/pulls?state=open&head=o:topic&base=main&per_page=1", json!([{"number": 3, "html_url": "https://github.com/o/r/pull/3"}]));
    assert_eq!(plan(&fake, &head, None).unwrap_err(), (Category::PrExists, Some((3, "https://github.com/o/r/pull/3".into()))));
    let fake = github(&head);
    fake.on(&format!("GET /repos/o/r/compare/main...{head}"), json!({"ahead_by": 0}));
    assert_eq!(plan(&fake, &head, None).unwrap_err().0, Category::NoCommits);
    let anonymous = Fake { token: None, ..github(&head) };
    assert_eq!(plan(&anonymous, &head, None).unwrap_err().0, Category::AuthFailed);
}

#[test]
fn apply_opens_a_feature_branch_pull_request_with_the_stored_text() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, dir, head) = repo();
    let s = session("tab:pr-apply", &dir);
    let fake = github(&head);
    let id = create_card(&s, &dir, Some("develop"));
    run_create(&id, Level::Apply, &target(), &confirmed(Level::Apply), &fake, &auth(), &at(&head));
    let done = get(&id).unwrap();
    assert_eq!((done.status, done.pr_number, done.pr_url.as_deref()), (Status::Pushed, Some(7), Some("https://github.com/o/r/pull/7")), "{}", done.message);
    assert_eq!(fake.posts(), [("POST /repos/o/r/pulls".to_string(), json!({"title":"Title","head":"o:topic","base":"develop","body":"Body\nline","draft":false}))]);
    let view = serde_json::to_value(&done).unwrap();
    for key in ["pr_number", "pr_url", "title", "body", "base", "draft", "mentions", "pr_author", "from_fork"] {
        assert!(view.get(key).is_some(), "{key}");
    }
    // A later failure never turns an opened pull request into a failed one.
    fail(&id, Failure::new(Category::Network, "late"));
    assert_eq!(get(&id).unwrap().status, Status::Pushed);
}

#[test]
fn a_staged_pull_request_posts_on_approval_and_goes_stale_when_anything_moved() {
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, dir, head) = repo();
    let s = session("tab:pr-bound", &dir);
    let policy = confirmed(Level::Propose);
    let stage = || {
        let id = create_card(&s, &dir, Some("develop"));
        run_create(&id, Level::Propose, &target(), &policy, &github(&head), &auth(), &at(&head));
        assert_eq!(get(&id).unwrap().status, Status::Pending, "{}", get(&id).unwrap().message);
        id
    };
    let approve = |id: &str, fake: &Fake, remote: &str, policy: &ProjectPolicy| {
        let p = update_from(id, Status::Pending, |p| p.status = Status::Running).unwrap();
        decide_with(p, policy, &[], fake, &auth(), &at(remote)).unwrap()
    };

    let fake = github(&head);
    let id = stage();
    let done = approve(&id, &fake, &head, &policy);
    assert_eq!(done.status, Status::Pushed, "{}", done.message);
    assert_eq!(fake.posts()[0].1["body"], "Body\nline");

    // The remote head, then the local tip, then the remote URL, then the confirmation.
    let fake = github(&head);
    let stale = approve(&stage(), &fake, &"b".repeat(40), &policy);
    assert_eq!((stale.status, stale.category), (Status::Failed, Some(Category::StaleApproval)));
    let unconfirmed = approve(&stage(), &fake, &head, &ProjectPolicy::default());
    assert_eq!(unconfirmed.category, Some(Category::CiRepoUnconfirmed));
    let id = stage();
    sh(&dir, &["commit", "-q", "--allow-empty", "-m", "two"]);
    assert_eq!(approve(&id, &fake, &head, &policy).category, Some(Category::StaleApproval));
    sh(&dir, &["reset", "-q", "--hard", &head]);
    let id = stage();
    sh(&dir, &["remote", "set-url", "origin", "https://github.com/o/other.git"]);
    assert_eq!(approve(&id, &fake, &head, &policy).category, Some(Category::StaleApproval));
    sh(&dir, &["remote", "set-url", "origin", URL]);
    // One opened meanwhile.
    let id = stage();
    fake.on("GET /repos/o/r/pulls?state=open&head=o:topic&base=develop&per_page=1", json!([{"number": 4, "html_url": "https://github.com/o/r/pull/4"}]));
    let exists = approve(&id, &fake, &head, &policy);
    assert_eq!((exists.category, exists.pr_number), (Some(Category::PrExists), Some(4)));
    assert!(fake.posts().is_empty(), "nothing stale was posted");
}

#[test]
fn a_comment_stages_for_others_work_and_is_bound_to_the_head() {
    // Approval resolves the remote from the checkout.
    if !have_git() { eprintln!("git not on PATH — skipping"); return; }
    let (_root, work, head) = repo();
    let s = session("tab:pr-comment", &work);
    let fake = Fake::default();
    let pull = |sha: &str, user: &str, state: &str| json!({"state": state, "title": "T", "locked": false, "head": {"sha": sha, "ref": "topic", "repo": {"full_name": "o/r"}}, "base": {"ref": "main"}, "user": {"login": user}, "html_url": "https://github.com/o/r/pull/5"});
    fake.on("GET /user", json!({"login": "me"}));
    fake.on("POST /repos/o/r/issues/5/comments", json!({"html_url": "https://github.com/o/r/pull/5#issuecomment-1"}));
    let ask = |level| {
        let id = card(&s, &work, Kind::PrComment, |p| { p.pr_number = Some(5); p.body = Some("Done.".into()); });
        run_comment(&id, level, &target(), &confirmed(level), &fake);
        get(&id).unwrap()
    };
    fake.on("GET /repos/o/r/pulls/5", pull(&head, "me", "open"));
    assert_eq!(ask(Level::Apply).status, Status::Pushed);
    assert_eq!(fake.posts()[0].1, json!({"body":"Done."}));
    fake.on("GET /repos/o/r/pulls/5", pull(&head, "other", "open"));
    let staged = ask(Level::Apply);
    assert_eq!((staged.status, staged.pr_author.as_deref(), staged.from_fork), (Status::Pending, Some("other"), false));
    // The head moves before the click.
    fake.on("GET /repos/o/r/pulls/5", pull(&"c".repeat(40), "other", "open"));
    let p = update_from(&staged.id, Status::Pending, |p| p.status = Status::Running).unwrap();
    let done = decide_with(p, &confirmed(Level::Apply), &[], &fake, &auth(), &at(&head)).unwrap();
    assert_eq!(done.category, Some(Category::StaleApproval));
    fake.on("GET /repos/o/r/pulls/5", pull(&head, "me", "closed"));
    assert_eq!(ask(Level::Apply).category, Some(Category::PrNotOpen));
    assert_eq!(fake.posts().len(), 1);
}

#[test]
fn cards_supersede_and_a_push_dismisses_a_stale_pull_request() {
    let dir = tempfile::tempdir().unwrap();
    let s = session("tab:pr-supersede", dir.path());
    let other = session("tab:pr-supersede-other", dir.path());
    let pending = |s: &Session, kind, number: Option<u64>, branch: &str, head: &str| {
        card(s, dir.path(), kind, |p| { p.status = Status::Pending; p.pr_number = number; p.branch = Some(branch.into()); p.head = Some(head.into()); })
    };
    let status = |id: &str| get(id).unwrap().status;
    let first = pending(&other, Kind::PullRequest, None, "topic", "old");
    let second = pending(&s, Kind::PullRequest, None, "topic", "old");
    supersede_older(&second);
    assert_eq!((status(&first), status(&second)), (Status::Dismissed, Status::Pending), "same branch");
    let five = pending(&s, Kind::PrComment, Some(5), "topic", "old");
    let six = pending(&s, Kind::PrComment, Some(6), "topic", "old");
    let theirs = pending(&other, Kind::PrComment, Some(5), "topic", "old");
    let newer = pending(&s, Kind::PrComment, Some(5), "topic", "old");
    supersede_older(&newer);
    assert_eq!((status(&five), status(&six), status(&theirs)), (Status::Dismissed, Status::Pending, Status::Pending));
    dismiss_pushed_branch("push-x", dir.path(), "topic", "new");
    assert_eq!(status(&second), Status::Dismissed, "the card's commit is no longer the branch");
    assert_eq!(status(&six), Status::Pending, "comments are not bound to a push");
    assert_eq!(super::super::decide(&six, false).unwrap().message, "The user dismissed the comment.");
    proposals().lock().unwrap().retain(|p| !p.tab.starts_with("tab:pr-supersede"));
}
