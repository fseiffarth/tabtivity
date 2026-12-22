//! `ci_watch` and `ci_unwatch`: a tab sleeps until a CI run finishes
//! (`services::ci_watch` polls and wakes it). Both, and the lane's push at
//! once, are gated by the project's self-expiring "Fix CI while I'm away"
//! switch.
use std::path::Path;
use std::time::Instant;

use app_core::sync::LockExt;
use serde::Deserialize;
use serde_json::{json, Value};

use super::*;
use crate::services::ci_watch::{self, NewWatch};
use crate::services::git_ci::CiRepo;
use crate::services::github_api::{GithubApi, Rest};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WatchArgs { run: Option<u64> }
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UnwatchArgs { run: u64 }

/// With the switch on, a Propose project's push runs as Apply; everything
/// [`must_stage`] always cards still does, and Off stays off.
pub(super) fn push_level(level: Level, autopilot: bool) -> Level {
    if autopilot && level == Level::Propose { Level::Apply } else { level }
}

pub(super) fn admit(session: &Session, name: &str, args: Value) -> Result<(), String> {
    let invalid = |e: serde_json::Error| format!("invalid_arguments: {e}");
    if name == "ci_unwatch" { return serde_json::from_value::<UnwatchArgs>(args).map(|_| ()).map_err(invalid); }
    serde_json::from_value::<WatchArgs>(args).map_err(invalid)?;
    // Refused as `window_required`; a refusal costs nothing.
    if keyring_free() { return Ok(()); }
    if !crate::services::git_ci::admit_rate(&session.identity.tab) { return Err("rate_limited: sixty CI reads per tab per hour".into()); }
    Ok(())
}

pub(super) fn tools() -> Vec<Value> {
    let object = |properties: Value, required: Value| json!({"type":"object","properties":properties,"required":required,"additionalProperties":false});
    vec![
        json!({"name":"ci_watch","description":format!("Be woken when a GitHub Actions run finishes, only while the user's \"Fix CI while I'm away\" switch is on (autopilot_off otherwise). Then end your turn: a fixed notice arrives once the run is over; read the result with ci_runs or ci_run. At most {} watches per tab, {} notices a day; a watch ends after six hours.", ci_watch::WATCHES_PER_TAB, ci_watch::WAKES_PER_DAY),
            "inputSchema":object(json!({"run":{"type":"integer","minimum":1,"description":"The run id from ci_runs. Default: the newest run of the checked-out branch's tip."}}),json!([]))}),
        json!({"name":"ci_unwatch","description":"Stop watching a run.",
            "inputSchema":object(json!({"run":{"type":"integer","minimum":1,"description":"The run id ci_watch returned."}}),json!(["run"]))}),
    ]
}

fn refused(category: Category, message: impl Into<String>) -> Value {
    json!({"status":"refused","category":category,"message":message.into(),"output":"","state":Value::Null})
}

pub(super) fn call(session: &Session, project: &str, dir: &Path, policy: &ProjectPolicy, name: &str, args: Value) -> Result<Value, String> {
    let tab = &session.identity.tab;
    if name == "ci_unwatch" {
        let a: UnwatchArgs = serde_json::from_value(args).map_err(|e| e.to_string())?;
        return Ok(if ci_watch::store().lock_ok().unwatch(tab, a.run, Instant::now()) {
            json!({"status":"dropped","run":a.run})
        } else {
            refused(Category::NotFound, "This tab is not watching that run.")
        });
    }
    let a: WatchArgs = serde_json::from_value(args).map_err(|e| e.to_string())?;
    if keyring_free() { return Ok(window_required(dir)); }
    if !ci_watch::autopilot_on(project) {
        return Ok(refused(Category::AutopilotOff, "CI watching is off for this project. Ask the user to turn on \"Fix CI while I'm away\" (project pill menu or git bar); it turns itself off again."));
    }
    let target = match ci_target(session, project, dir, policy, &ci_repos(project)) {
        Ok(target) => target,
        Err(refusal) => return Ok(refusal),
    };
    let value = watch_run(session, project, dir, &target, a.run, &Rest::for_project(project));
    if value["status"] == "watching" { ci_watch::ensure_poller(); }
    Ok(value)
}

/// Resolve the run (the one named, else the newest still going on the
/// checked-out tip, else its newest) and watch it.
fn watch_run(session: &Session, project: &str, dir: &Path, target: &CiRepo, run: Option<u64>, api: &dyn GithubApi) -> Value {
    let Some(schedule) = session.identity.schedule_target.as_ref() else {
        return refused(Category::NotAvailable, "This tab cannot be woken: it has no schedule target. Ask the user to restart it.");
    };
    let repo = format!("/repos/{}/{}/actions/runs", target.owner, target.repo);
    let found = match run {
        Some(id) => api.get(&format!("{repo}/{id}")).map_err(Failure::from),
        None => {
            let Some(branch) = target.branch.as_deref().filter(|b| validate_branch(b).is_ok()) else {
                return refused(Category::NotCheckedOut, "HEAD is detached; name the run.");
            };
            let Ok(sha) = git(dir, &["rev-parse", "--verify", &format!("refs/heads/{branch}^{{commit}}")]) else {
                return refused(Category::NotCheckedOut, "The branch has no commit.");
            };
            match api.get(&format!("{repo}?head_sha={sha}&per_page=30")) {
                Ok(body) => {
                    let runs: Vec<&Value> = body["workflow_runs"].as_array().into_iter().flatten().filter(|r| r["head_sha"].as_str() == Some(sha.as_str())).collect();
                    match runs.iter().find(|r| r["status"] != "completed").or_else(|| runs.first()) {
                        Some(run) => Ok((*run).clone()),
                        None => return refused(Category::NoRun, "No CI run has started for this commit yet; try again in a moment."),
                    }
                }
                Err(e) => Err(e.into()),
            }
        }
    };
    let found = match found {
        Ok(found) => found,
        Err(f) => return ci_result(Err(f)),
    };
    let (Some(id), Some(sha)) = (found["id"].as_u64(), found["head_sha"].as_str().filter(|s| validate_sha(s).is_ok())) else {
        return ci_result(Err(Failure::new(Category::TransportFailed, "GitHub's answer named no run.")));
    };
    if found["status"] == "completed" {
        return json!({"status":"completed","run":id,"sha":sha,"message":"That run is already over; read it with ci_run."});
    }
    let new = NewWatch {
        session: session.id.clone(), tab: session.identity.tab.clone(), project: project.to_string(), target: schedule.target.clone(),
        owner: target.owner.clone(), repo: target.repo.clone(), run: id, sha: sha.to_string(),
    };
    let watch = ci_watch::store().lock_ok().add(new, Instant::now());
    match watch {
        Some(watch) => json!({"status":"watching","run":watch.run,"sha":watch.sha,"message":"End your turn: a notice arrives when the run is over."}),
        None => refused(Category::WatchLimit, format!("This tab already watches {} runs; ci_unwatch one first.", ci_watch::WATCHES_PER_TAB)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::github_api::Fake;

    fn watcher(tab: &str, target: Option<&str>) -> Session {
        let (_, mut s) = crate::services::root_mcp::test_session_for_tab(Caller::Pusher, tab, Path::new("/nonexistent"));
        s.identity.project = Some("p".into());
        s.identity.schedule_target = target.map(|t| crate::services::root_mcp::ScheduleBinding { target: t.into(), agent: "claude".into() });
        s
    }

    fn repo() -> CiRepo {
        CiRepo { owner: "o".into(), repo: "r".into(), branch: None, url: "https://github.com/o/r.git".into() }
    }

    #[test]
    fn the_switch_runs_a_propose_push_as_apply_and_nothing_else() {
        assert_eq!(push_level(Level::Propose, true), Level::Apply);
        assert_eq!(push_level(Level::Propose, false), Level::Propose);
        assert_eq!(push_level(Level::Off, true), Level::Off);
        assert_eq!(push_level(Level::Apply, false), Level::Apply);
    }

    #[test]
    fn a_named_run_is_watched_until_the_tab_has_two() {
        let s = watcher("tab:watch-run", Some("target-1"));
        let dir = tempfile::tempdir().unwrap();
        let fake = Fake::default();
        let sha = "a".repeat(40);
        for id in 1..=3u64 {
            fake.on(&format!("GET /repos/o/r/actions/runs/{id}"), json!({"id": id, "head_sha": sha, "status": "queued"}));
        }
        fake.on("GET /repos/o/r/actions/runs/4", json!({"id": 4, "head_sha": sha, "status": "completed"}));
        let call = |run| watch_run(&s, "p-watch-run", dir.path(), &repo(), Some(run), &fake);
        assert_eq!((call(1)["status"].clone(), call(2)["status"].clone()), (json!("watching"), json!("watching")));
        assert_eq!(call(3)["category"], "watch_limit");
        assert_eq!(call(4)["status"], "completed");
        assert_eq!(call(9)["category"], "not_found");
        let none = watcher("tab:watch-none", None);
        assert_eq!(watch_run(&none, "p", dir.path(), &repo(), Some(1), &fake)["category"], "not_available");
        ci_watch::store().lock_ok().remove_session(&s.id);
    }

    #[test]
    fn the_tools_refuse_bad_arguments_the_switch_off_and_no_window() {
        let s = watcher("tab:watch-gate", Some("t"));
        let dir = tempfile::tempdir().unwrap();
        assert!(admit(&s, "ci_watch", json!({"run": "1"})).unwrap_err().starts_with("invalid_arguments"));
        assert!(admit(&s, "ci_watch", json!({"sha": "x"})).is_err());
        assert!(admit(&s, "ci_unwatch", json!({})).is_err());
        let policy = ProjectPolicy::default();
        // No such project: the switch reads as off.
        let off = call(&s, "no-such-project", dir.path(), &policy, "ci_watch", json!({})).unwrap();
        assert_eq!(off["category"], "autopilot_off");
        assert_eq!(call(&s, "p", dir.path(), &policy, "ci_unwatch", json!({"run": 5})).unwrap()["category"], "not_found");
        serve_without_keyring_on_this_thread(true);
        assert_eq!(call(&s, "p", dir.path(), &policy, "ci_watch", json!({})).unwrap()["category"], "window_required");
        serve_without_keyring_on_this_thread(false);
    }
}
