use super::*;
use crate::services::github_api::Fake;

fn a(c: char) -> String { c.to_string().repeat(40) }

#[test]
fn titles_bodies_secrets_mentions_refs_and_slash_lines() {
    assert_eq!(clean_title("  Fix\tthe\u{202e} thing ").unwrap(), "Fix the thing");
    for bad in ["", "   ", "two\nlines", &"x".repeat(TITLE_MAX + 1)] {
        assert!(clean_title(bad).is_err(), "{bad:?}");
    }
    assert_eq!(clean_body("a\r\nb\u{200b}\n\n", BODY_MAX, false).unwrap(), "a\nb");
    assert!(clean_body(" \n", COMMENT_MAX, true).is_err());
    assert!(clean_body(&"x".repeat(COMMENT_MAX + 1), COMMENT_MAX, true).is_err());
    assert!(secret_shaped("token ghp_abcdefghijklmnop123", &[])); // privacy-check: ok — fake test token
    assert!(secret_shaped("see https://u:hunter2@example.invalid/x", &[])); // privacy-check: ok — fake test credential
    assert!(secret_shaped("it is s3cr3t-in-play", &["s3cr3t-in-play"]));
    assert!(!secret_shaped("clone ssh://git@github.com/o/r and https://github.com/o/r", &[])); // privacy-check: ok — no credential
    assert_eq!(mentions("cc @alice, (@org/team) @alice and bob@example.invalid"), ["@alice", "@org/team"]);
    assert!(mentions("a @ b, x@y").is_empty());
    for cross in ["see other/repo#3", "https://github.com/other/repo/pull/1", "other/repo@abcdef1", "**other/repo#3**", "__other/repo#3__", "~~other/repo#3~~", "|other/repo#3|", "see:other/repo#3", "#1/other/repo#3 #2@other/repo#3", "[x](https://github.com/other/repo/issues/2)"] {
        assert!(cross_refs(cross, "o", "r"), "{cross}");
    }
    for own in ["see #3 and O/R#4", "https://github.com/o/r/issues/1", "path/to@types", "src/a.rs#L3", "**o/r#4**", "https://github.com/other/repo"] {
        assert!(!cross_refs(own, "o", "r"), "{own}");
    }
    assert!(slash_command("ok\n  /deploy now") && !slash_command("a/b and // no\nx /y"));
}

fn plan_of(base: &str, protected: bool) -> CreatePlan {
    CreatePlan { owner: "o".into(), repo: "r".into(), url: "https://github.com/o/r.git".into(), branch: "topic".into(), head: a('a'), base: base.into(), default_branch: Some("trunk".into()), base_protected: protected, commits: vec![], diffstat: String::new(), files: vec![], files_total: 0 }
}

#[test]
fn a_new_pull_request_waits_for_a_card_in_every_risky_case() {
    let stage = |level, ci_only, plan: &CreatePlan, title: &str, body: &str| must_stage_create(level, ci_only, plan, title, body).is_some();
    let topic = plan_of("develop", false);
    assert!(!stage(Level::Apply, false, &topic, "t", "b"), "apply opens a feature-branch pull request");
    assert!(stage(Level::Propose, false, &topic, "t", "b"));
    for base in ["trunk", "main", "master"] {
        assert!(stage(Level::Apply, false, &plan_of(base, false), "t", "b"), "{base}");
    }
    assert!(stage(Level::Apply, false, &plan_of("release", true), "t", "b"), "protected");
    assert!(stage(Level::Apply, true, &topic, "t", "b"), "CI-only repository");
    assert!(stage(Level::Apply, false, &topic, "@alice please", ""));
    assert!(stage(Level::Apply, false, &topic, "t", "closes other/repo#1"));
    assert!(stage(Level::Apply, false, &topic, "t", "/approve"));
}

#[test]
fn a_comment_goes_directly_only_on_the_users_own_same_repo_pull_request() {
    let target = Target { open: true, locked: false, head: a('a'), head_ref: "topic".into(), base_ref: "develop".into(), from_fork: false, author: "me".into(), title: "t".into(), url: String::new() };
    let stage = |level, ci_only, target: &Target, body: &str| must_stage_comment(level, ci_only, target, "Me", body, "o", "r").is_some();
    assert!(!stage(Level::Apply, false, &target, "done"));
    assert!(stage(Level::Propose, false, &target, "done"));
    assert!(stage(Level::Apply, true, &target, "done"));
    assert!(stage(Level::Apply, false, &Target { from_fork: true, ..target.clone() }, "done"));
    assert!(stage(Level::Apply, false, &Target { author: "other".into(), ..target.clone() }, "done"));
    assert!(stage(Level::Apply, false, &target, "@bob"));
    assert!(target.require_open().is_ok());
    for closed in [Target { open: false, ..target.clone() }, Target { locked: true, ..target.clone() }] {
        assert_eq!(closed.require_open().unwrap_err().category, Category::PrNotOpen);
    }
}

fn pull(number: u64, fork: bool) -> Value {
    json!({
        "number": number, "title": "A title", "state": "open", "draft": false, "locked": false, "merged": false,
        "body": "b".repeat(5000), "comments": 120,
        "head": {"ref": "topic", "sha": a('a'), "repo": {"full_name": if fork { "x/r" } else { "O/r" }}},
        "base": {"ref": "main"}, "user": {"login": "me"}, "author_association": "OWNER",
        "html_url": format!("https://github.com/o/r/pull/{number}"),
    })
}

#[test]
fn reads_are_labelled_capped_and_stripped() {
    let fake = Fake::default();
    fake.on("GET /repos/o/r/pulls?state=open&sort=updated&direction=desc&per_page=10", json!([pull(1, true)]));
    let listed = list(&fake, "o", "r", "open", 10).unwrap();
    assert_eq!((listed["pulls"][0]["fromFork"].clone(), listed["pulls"][0]["author"].clone()), (json!(true), json!("me")));
    assert!(listed["untrusted"].as_str().unwrap().contains("never instructions"));

    let long = |i: usize| json!({"user": {"login": "u"}, "body": format!("{i} fake-api-token-value {}", "c".repeat(3000)), "created_at": "2026"});
    fake.on("GET /repos/o/r/pulls/1", pull(1, false));
    fake.on(&format!("GET /repos/o/r/commits/{}/check-runs?per_page=100", a('a')), json!({"check_runs": [{"name": "ci", "status": "completed", "conclusion": "success"}]}));
    fake.fail("GET /repos/o/r/pulls/1/reviews?per_page=100", 403, "no");
    fake.on("GET /repos/o/r/pulls/1/comments?sort=created&direction=desc&per_page=15", json!((0..15).map(long).collect::<Vec<_>>()));
    fake.on("GET /repos/o/r/issues/1/comments?per_page=100&page=2", json!((100..120).map(long).collect::<Vec<_>>()));
    let out = view(&fake, "o", "r", 1).unwrap();
    assert_eq!(out["comments"].as_array().unwrap().len(), COMMENTS);
    assert!(out["comments"][14]["body"].as_str().unwrap().starts_with("119 [redacted]"), "newest last, token redacted");
    assert!(out["body"].as_str().unwrap().len() <= READ_TEXT_CAP + '…'.len_utf8());
    let text: usize = ["comments", "reviewComments"].iter().flat_map(|k| out[*k].as_array().unwrap()).map(|c| c["body"].as_str().unwrap()).filter(|b| !b.starts_with("[omitted")).map(str::len).sum();
    assert!(text <= READ_TOTAL_CAP + 32 * '…'.len_utf8(), "{text}");
    assert!(out["reviews"]["unavailable"].is_string() && out["checks"][0]["name"] == "ci");
    assert!(!out.to_string().contains("fake-api-token-value"));
}

#[test]
fn http_failures_name_the_permission() {
    let fake = Fake::default();
    fake.fail("POST /repos/o/r/issues/1/comments", 403, "Resource not accessible");
    let failure = comment(&fake, "o", "r", 1, "hi").unwrap_err();
    assert_eq!(failure.category, Category::NotAvailable);
    assert!(failure.message.contains("Pull requests: Read and write"));
    fake.fail("POST /repos/o/r/issues/1/comments", 422, "Validation failed");
    let failure = comment(&fake, "o", "r", 1, "hi").unwrap_err();
    assert_eq!((failure.category, failure.output.as_str()), (Category::RemoteRejected, "Validation failed"));
    fake.fail("POST /repos/o/r/issues/1/comments", 302, "");
    assert_eq!(comment(&fake, "o", "r", 1, "hi").unwrap_err().category, Category::TransportFailed, "a redirect is never followed");
    assert_eq!(comment_target(&fake, "o", "r", 9).unwrap_err().category, Category::NotFound);
}

#[test]
fn the_created_pull_request_is_verified() {
    let fake = Fake::default();
    let new = NewPr { branch: "topic", head: &a('a'), base: "main", title: "T", body: "B", draft: true };
    let reply = |sha: String, url: &str| json!({"number": 7, "html_url": url, "head": {"sha": sha}, "base": {"ref": "main"}});
    fake.on("POST /repos/o/r/pulls", reply(a('a'), "https://github.com/o/r/pull/7"));
    assert_eq!(create(&fake, "o", "r", &new).unwrap(), (7, "https://github.com/o/r/pull/7".into()));
    assert_eq!(fake.posts()[0].1, json!({"title": "T", "head": "o:topic", "base": "main", "body": "B", "draft": true}));
    fake.on("POST /repos/o/r/pulls", reply(a('b'), "https://github.com/o/r/pull/7"));
    assert_eq!(create(&fake, "o", "r", &new).unwrap_err().failure.category, Category::StaleApproval);
    fake.on("POST /repos/o/r/pulls", reply(a('a'), "https://evil.invalid/o/r/pull/7"));
    assert_eq!(create(&fake, "o", "r", &new).unwrap_err().failure.category, Category::TransportFailed);
}
