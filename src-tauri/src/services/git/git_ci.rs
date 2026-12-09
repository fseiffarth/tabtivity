//! Read-only CI for the `tabtivity-git` lane (`services::git_push_mcp`): a
//! fenced agent reads why a GitHub Actions run — the build, the tests, the
//! security workflow — failed, and which code-scanning alerts are open,
//! without the token entering its sandbox. Tabtivity asks api.github.com from the
//! host and hands back capped, redacted text. `docs/context/git_push_mcp.md`.
//! AppHandle-free.
//!
//! GitHub only. The repository is the checked-out branch's upstream URL (else
//! `origin`) — never an argument — and the lane reads it only once the user
//! confirmed that repo: it is the confirmed push URL's, or one allowed on an
//! "Allow CI" card (`git_push_mcp::ci_target`, gap 19). The API gets the token the project's git calls
//! would hand to github.com; without one, a public repo still
//! answers its runs, and anything else says where to add a token. Nothing here
//! writes: no re-run, no cancel, no dispatch. `tip_ci` is the same read for
//! the Release gate (`git_release::plan`).
use std::collections::HashMap;
use crate::services::root_mcp_security::{admit_keyed, RollingWindows, HOUR};
use app_core::sync::LockExt;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::services::git_push_mcp::{git, redact, tail, Category, Failure};

const API: &str = "https://api.github.com";
/// Reads per tab per rolling hour — well inside GitHub's own 5000/h.
const CI_RATE: usize = 60;
/// How much of a job log is downloaded at most (the tail is kept).
const LOG_DOWNLOAD_CAP: usize = 32 * 1024 * 1024;
/// What of it is kept in memory while reading: the last 4 MB.
const LOG_WINDOW: usize = 4 * 1024 * 1024;
/// The excerpt one failed job contributes to the answer.
const EXCERPT_CAP: usize = 12 * 1024;
/// Failed jobs whose logs are read per `ci_run`.
const LOG_JOBS: usize = 3;
const TEXT_CAP: usize = 600;

/// `owner/repo` of a github.com remote URL in any of git's spellings.
pub fn github_repo(url: &str) -> Option<(String, String)> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    let path = ["https://github.com/", "http://github.com/", "ssh://git@github.com/", "git@github.com:", "ssh://github.com/", "git://github.com/"]
        .iter()
        .find(|prefix| lower.starts_with(*prefix))
        .map(|prefix| &url[prefix.len()..])?;
    let path = path.trim_end_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts = path.split('/');
    let (owner, repo) = (parts.next()?, parts.next()?);
    let plain = |s: &str| !s.is_empty() && s.len() <= 100 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) && !s.starts_with('.');
    (parts.next().is_none() && plain(owner) && plain(repo)).then(|| (owner.to_string(), repo.to_string()))
}

/// The GitHub repository a CI read goes to, resolved once per call from the
/// checkout ([`resolve`]) and checked by the lane before any request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CiRepo {
    pub owner: String,
    pub repo: String,
    /// The checked-out branch, the default `ref` of `ci_runs`.
    pub branch: Option<String>,
    /// The raw `remote.<r>.url` it came from.
    pub url: String,
}

/// The repository this checkout pushes to, and the checked-out branch.
pub fn resolve(dir: &Path) -> Result<CiRepo, Failure> {
    let branch = git(dir, &["symbolic-ref", "--short", "-q", "HEAD"]).ok().filter(|b| !b.is_empty());
    let remote = branch.as_deref()
        .and_then(|b| git(dir, &["config", "--get", &format!("branch.{b}.remote")]).ok())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "origin".into());
    let url = git(dir, &["config", "--get", &format!("remote.{remote}.url")]).ok().filter(|s| !s.is_empty())
        .ok_or_else(|| Failure::new(Category::NoUpstream, format!("remote '{remote}' has no URL, so there is no CI to read.")))?;
    let (owner, repo) = github_repo(&url)
        .ok_or_else(|| Failure::new(Category::NotGithub, "CI can be read for GitHub repositories only, and this remote is not on github.com."))?;
    Ok(CiRepo { owner, repo, branch, url })
}

/// The token for api.github.com: the one the project's git calls would hand
/// to github.com (its own override, else the github.com host default).
fn api_token(project: &str) -> Option<String> {
    crate::services::git_push_mcp::creds(project).token_for("https://github.com").map(str::to_string)
}

/// Per-tab budget, taken at admission.
pub fn admit_rate(tab: &str) -> bool {
    static CALLS: OnceLock<Mutex<RollingWindows>> = OnceLock::new();
    let mut map = CALLS.get_or_init(Default::default).lock_ok();
    admit_in(&mut map, tab, Instant::now())
}

/// [`CI_RATE`] calls per tab in the rolling hour before `now`; a refused call
/// takes nothing. Tabs whose window has emptied are dropped, so a closed tab's
/// entry does not stay in the map for the life of the process.
fn admit_in(map: &mut RollingWindows, tab: &str, now: Instant) -> bool {
    admit_keyed(map, tab, CI_RATE, HOUR, now)
}

// ── HTTP ────────────────────────────────────────────────────────────────────

fn client() -> Result<reqwest::Client, Failure> {
    // `reqwest` is built with `rustls-no-provider`; see `app_update::client`.
    crate::services::mail_engine::install_crypto_provider();
    reqwest::Client::builder()
        .user_agent(crate::brand::user_agent())
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| Failure::new(Category::TransportFailed, e.to_string()))
}

/// Run `fut` to completion from the blocking worker the lane's handler runs
/// on (`spawn_blocking`), or on a private runtime where there is none.
fn block_on<F: std::future::Future>(fut: F) -> Result<F::Output, Failure> {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) => Ok(handle.block_on(fut)),
        Err(_) => tokio::runtime::Builder::new_current_thread().enable_all().build()
            .map(|rt| rt.block_on(fut))
            .map_err(|e| Failure::new(Category::TransportFailed, e.to_string())),
    }
}

fn status_failure(status: reqwest::StatusCode, body: &str, have_token: bool) -> Failure {
    let lower = body.to_ascii_lowercase();
    match status.as_u16() {
        401 => Failure::new(Category::AuthFailed, "GitHub refused the stored token. Ask the user to check it in Settings → Git Hosting."),
        403 | 429 if lower.contains("rate limit") => Failure::new(Category::RateLimited, "GitHub's API rate limit is used up; try again later."),
        403 | 404 if !have_token && crate::services::git_push_mcp::keyring_free() => Failure::new(Category::NotAvailable, concat!("GitHub did not show this without a token, and this tab was started by ", crate::app_name!(), " Mobile while no window was open, which reads CI without the stored token. Ask the user to restart this tab from the ", crate::app_name!(), " window to read it with the token.")),
        403 | 404 if !have_token => Failure::new(Category::NotAvailable, "GitHub did not show this without a token. Ask the user to add a GitHub token in Settings → Git Hosting."),
        403 => Failure::new(Category::NotAvailable, "GitHub refused this for the stored token (its scopes may not cover it)."),
        404 => Failure::new(Category::NotFound, "GitHub has no such run, job or feature for this repository."),
        _ => Failure::new(Category::TransportFailed, format!("GitHub answered {status}.")),
    }
}

async fn get_json(client: &reqwest::Client, path: &str, token: Option<&str>) -> Result<Value, Failure> {
    let mut request = client.get(format!("{API}{path}"))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(token) = token { request = request.bearer_auth(token); }
    let response = request.send().await.map_err(|_| Failure::new(Category::Network, "GitHub could not be reached; try again later."))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() { return Err(status_failure(status, &body, token.is_some())); }
    serde_json::from_str(&body).map_err(|_| Failure::new(Category::TransportFailed, "GitHub's answer was not JSON."))
}

/// A job's raw log: the API answers with a redirect to a short-lived storage
/// URL, fetched without the token. Only the last [`LOG_WINDOW`] bytes of at
/// most [`LOG_DOWNLOAD_CAP`] are kept.
async fn job_log(client: &reqwest::Client, owner: &str, repo: &str, job: u64, token: Option<&str>) -> Result<String, Failure> {
    let mut request = client.get(format!("{API}/repos/{owner}/{repo}/actions/jobs/{job}/logs"))
        .header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(token) = token { request = request.bearer_auth(token); }
    let response = request.send().await.map_err(|_| Failure::new(Category::Network, "GitHub could not be reached; try again later."))?;
    let mut response = if response.status().is_redirection() {
        let location = response.headers().get(reqwest::header::LOCATION).and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
        if !location.starts_with("https://") {
            return Err(Failure::new(Category::TransportFailed, "GitHub pointed the log somewhere unexpected."));
        }
        client.get(location).send().await.map_err(|_| Failure::new(Category::Network, "The log could not be downloaded; try again later."))?
    } else {
        response
    };
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(status_failure(status, &body, token.is_some()));
    }
    let mut kept: Vec<u8> = Vec::new();
    let mut total = 0usize;
    while let Some(chunk) = response.chunk().await.map_err(|_| Failure::new(Category::Network, "The log download broke off."))? {
        total += chunk.len();
        kept.extend_from_slice(&chunk);
        if kept.len() > LOG_WINDOW { kept.drain(..kept.len() - LOG_WINDOW); }
        if total >= LOG_DOWNLOAD_CAP { break; }
    }
    Ok(String::from_utf8_lossy(&kept).into_owned())
}

// ── Text hygiene ────────────────────────────────────────────────────────────

/// A log line without its runner timestamp and ANSI colour codes.
fn plain_line(line: &str) -> String {
    let line = match line.split_once(' ') {
        Some((stamp, rest)) if stamp.len() >= 20 && stamp.ends_with('Z') && stamp.as_bytes()[4] == b'-' && stamp.contains('T') => rest,
        _ => line,
    };
    let mut out = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.peek() == Some(&'[') {
                chars.next();
                while let Some(&n) = chars.peek() {
                    chars.next();
                    if n.is_ascii_alphabetic() { break; }
                }
            }
            continue;
        }
        out.push(c);
    }
    out
}

/// The part of a job log that explains the failure: from 120 lines before the
/// first `##[error]` through 20 after the last one, or the last 150 lines
/// when the log marks no error. Capped from the front, redacted.
pub fn log_excerpt(raw: &str, token: Option<&str>) -> String {
    let lines: Vec<String> = raw.lines().map(plain_line).collect();
    let errors: Vec<usize> = lines.iter().enumerate().filter(|(_, l)| l.contains("##[error]")).map(|(i, _)| i).collect();
    let (start, end) = match (errors.first(), errors.last()) {
        (Some(&first), Some(&last)) => (first.saturating_sub(120), (last + 21).min(lines.len())),
        _ => (lines.len().saturating_sub(150), lines.len()),
    };
    let text = lines[start..end].join("\n");
    tail(&redact(&crate::services::root_mcp_mail::strip_invisible(&text), token.as_slice()), EXCERPT_CAP)
}

/// Short, single-line, redacted text from GitHub (titles, messages).
fn short(value: &Value, token: Option<&str>) -> Value {
    match value.as_str() {
        Some(s) => {
            let clean: String = crate::services::root_mcp_mail::strip_invisible(s).split_whitespace().collect::<Vec<_>>().join(" ");
            let clean = redact(&clean, token.as_slice());
            Value::String(if clean.chars().count() > TEXT_CAP { format!("{}…", clean.chars().take(TEXT_CAP).collect::<String>()) } else { clean })
        }
        None => Value::Null,
    }
}

fn run_row(run: &Value, token: Option<&str>) -> Value {
    json!({
        "id": run["id"], "workflow": short(&run["name"], token), "title": short(&run["display_title"], token),
        "event": run["event"], "status": run["status"], "conclusion": run["conclusion"],
        "ref": short(&run["head_branch"], token), "sha": run["head_sha"], "runNumber": run["run_number"],
        "attempt": run["run_attempt"], "createdAt": run["created_at"], "url": run["html_url"],
    })
}

fn failed(conclusion: &Value) -> bool {
    matches!(conclusion.as_str(), Some("failure" | "timed_out" | "startup_failure" | "action_required"))
}

// ── The three reads ─────────────────────────────────────────────────────────

/// A plain ref name for the `branch` filter (a branch or a tag).
fn validate_ref(name: &str) -> Result<(), Failure> {
    let ok = !name.is_empty() && name.len() <= 200 && !name.starts_with('-')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'));
    if ok { Ok(()) } else { Err(Failure::new(Category::InvalidArguments, format!("'{name}' is not a plain branch or tag name"))) }
}

/// Recent workflow runs of a ref (default: the checked-out branch), newest
/// first; `failed_only` keeps the red ones.
pub fn runs(target: &CiRepo, project: &str, reference: Option<&str>, limit: Option<u64>, failed_only: bool) -> Result<Value, Failure> {
    let CiRepo { owner, repo, branch, .. } = target;
    let reference = reference.map(str::to_string).or_else(|| branch.clone());
    if let Some(r) = &reference { validate_ref(r)?; }
    let limit = limit.unwrap_or(10).clamp(1, 30);
    let token = api_token(project);
    let mut path = format!("/repos/{owner}/{repo}/actions/runs?per_page={}", if failed_only { 30 } else { limit });
    if let Some(r) = &reference { path.push_str(&format!("&branch={r}")); }
    let body = block_on(async { get_json(&client()?, &path, token.as_deref()).await })??;
    let rows: Vec<Value> = body["workflow_runs"].as_array().into_iter().flatten()
        .filter(|run| !failed_only || failed(&run["conclusion"]))
        .take(limit as usize)
        .map(|run| run_row(run, token.as_deref()))
        .collect();
    Ok(json!({"repository": format!("{owner}/{repo}"), "ref": reference, "runs": rows}))
}

/// One run: its jobs and steps, and for up to three failed jobs their
/// annotations and the log excerpt around the error.
pub fn run(target: &CiRepo, project: &str, id: u64) -> Result<Value, Failure> {
    let (owner, repo) = (&target.owner, &target.repo);
    let token = api_token(project);
    let tok = token.as_deref();
    block_on(async {
        let client = client()?;
        let run = get_json(&client, &format!("/repos/{owner}/{repo}/actions/runs/{id}"), tok).await?;
        let jobs = get_json(&client, &format!("/repos/{owner}/{repo}/actions/runs/{id}/jobs?per_page=100&filter=latest"), tok).await?;
        let mut rows = Vec::new();
        let mut logs_read = 0;
        for job in jobs["jobs"].as_array().into_iter().flatten() {
            let steps: Vec<Value> = job["steps"].as_array().into_iter().flatten()
                .map(|s| json!({"name": short(&s["name"], tok), "status": s["status"], "conclusion": s["conclusion"]}))
                .collect();
            let mut row = json!({"id": job["id"], "name": short(&job["name"], tok), "status": job["status"], "conclusion": job["conclusion"], "url": job["html_url"], "steps": steps});
            if failed(&job["conclusion"]) && logs_read < LOG_JOBS {
                if let Some(job_id) = job["id"].as_u64() {
                    logs_read += 1;
                    row["annotations"] = match get_json(&client, &format!("/repos/{owner}/{repo}/check-runs/{job_id}/annotations?per_page=50"), tok).await {
                        Ok(list) => Value::Array(list.as_array().into_iter().flatten().map(|a| json!({
                            "level": a["annotation_level"], "path": short(&a["path"], tok), "line": a["start_line"],
                            "title": short(&a["title"], tok), "message": short(&a["message"], tok),
                        })).collect()),
                        Err(f) => json!({"unavailable": f.message}),
                    };
                    row["log"] = match job_log(&client, owner, repo, job_id, tok).await {
                        Ok(raw) => Value::String(log_excerpt(&raw, tok)),
                        Err(f) => json!({"unavailable": f.message}),
                    };
                }
            }
            rows.push(row);
        }
        Ok::<Value, Failure>(json!({"repository": format!("{owner}/{repo}"), "run": run_row(&run, tok), "jobs": rows}))
    })?
}

// ── Release gate ────────────────────────────────────────────────────────────

/// What GitHub Actions says about a commit a release would tag
/// (`git_release::plan`): a tag goes out only once the branch push's CI has
/// passed. `Unknown` (not GitHub, no access, offline) does not gate — the
/// repo's own release workflow is the server-side check.
#[derive(Debug, PartialEq, Eq)]
pub enum TipCi {
    Green,
    /// Workflow names still queued or running.
    Pending(Vec<String>),
    /// Workflow names that did not pass (failed, cancelled, timed out, …).
    Failed(Vec<String>),
    Unknown,
}

/// The verdict over a `/actions/runs` answer: the latest run of each workflow
/// that the push of `branch` started on `sha`. A commit no workflow ran on is
/// green — the project has no CI for that branch.
pub fn tip_verdict(body: &Value, branch: &str, sha: &str) -> TipCi {
    let mut latest: HashMap<u64, &Value> = HashMap::new();
    for run in body["workflow_runs"].as_array().into_iter().flatten() {
        if run["head_sha"].as_str() != Some(sha) || run["head_branch"].as_str() != Some(branch) || run["event"].as_str() != Some("push") { continue; }
        let (Some(workflow), Some(id)) = (run["workflow_id"].as_u64(), run["id"].as_u64()) else { continue };
        if latest.get(&workflow).and_then(|r| r["id"].as_u64()).is_none_or(|seen| id > seen) {
            latest.insert(workflow, run);
        }
    }
    let name = |run: &Value| short(&run["name"], None).as_str().unwrap_or("?").to_string();
    let mut pending: Vec<String> = latest.values().filter(|r| r["status"].as_str() != Some("completed")).map(|r| name(r)).collect();
    let mut failing: Vec<String> = latest.values()
        .filter(|r| r["status"].as_str() == Some("completed") && !matches!(r["conclusion"].as_str(), Some("success" | "skipped" | "neutral")))
        .map(|r| name(r)).collect();
    pending.sort();
    failing.sort();
    if !failing.is_empty() { TipCi::Failed(failing) } else if !pending.is_empty() { TipCi::Pending(pending) } else { TipCi::Green }
}

/// [`tip_verdict`] for `sha` on `branch` of the GitHub repo at `url`, asked
/// with `token` (already filtered to github.com by the caller).
pub fn tip_ci(url: &str, branch: &str, sha: &str, token: Option<&str>) -> TipCi {
    let Some((owner, repo)) = github_repo(url) else { return TipCi::Unknown };
    if sha.len() != 40 || !sha.chars().all(|c| c.is_ascii_hexdigit()) { return TipCi::Unknown; }
    let path = format!("/repos/{owner}/{repo}/actions/runs?head_sha={sha}&event=push&per_page=100");
    match block_on(async { get_json(&client()?, &path, token).await }) {
        Ok(Ok(body)) => tip_verdict(&body, branch, sha),
        _ => TipCi::Unknown,
    }
}

/// Open code-scanning alerts (CodeQL and other SARIF uploads), optionally for
/// one ref, most severe first as GitHub sorts them.
pub fn security_alerts(target: &CiRepo, project: &str, reference: Option<&str>, limit: Option<u64>) -> Result<Value, Failure> {
    let (owner, repo) = (&target.owner, &target.repo);
    if let Some(r) = reference { validate_ref(r)?; }
    let limit = limit.unwrap_or(30).clamp(1, 100);
    let token = api_token(project);
    let tok = token.as_deref();
    let mut path = format!("/repos/{owner}/{repo}/code-scanning/alerts?state=open&per_page={limit}");
    if let Some(r) = reference {
        let full = if r.starts_with("refs/") { r.to_string() } else { format!("refs/heads/{r}") };
        path.push_str(&format!("&ref={full}"));
    }
    let body = block_on(async { get_json(&client()?, &path, tok).await })?.map_err(|f| match f.category {
        Category::NotFound => Failure::new(Category::NotAvailable, "Code scanning is not set up for this repository, or has no analysis yet."),
        _ => f,
    })?;
    let rows: Vec<Value> = body.as_array().into_iter().flatten().map(|a| {
        let at = &a["most_recent_instance"];
        json!({
            "number": a["number"], "rule": short(&a["rule"]["id"], tok), "severity": a["rule"]["security_severity_level"].as_str().or(a["rule"]["severity"].as_str()),
            "description": short(&a["rule"]["description"], tok), "tool": short(&a["tool"]["name"], tok),
            "path": short(&at["location"]["path"], tok), "line": at["location"]["start_line"],
            "message": short(&at["message"]["text"], tok), "ref": short(&at["ref"], tok), "url": a["html_url"],
        })
    }).collect();
    Ok(json!({"repository": format!("{owner}/{repo}"), "alerts": rows}))
}

/// What a 403 or 404 from the Dependabot alerts endpoint means. Without a
/// token the shared no-token wording stands.
fn dependabot_failure(failure: Failure, have_token: bool) -> Failure {
    match failure.category {
        Category::NotFound => Failure::new(Category::NotAvailable, "Dependabot alerts are not enabled for this repository."),
        Category::NotAvailable if have_token => Failure::new(Category::NotAvailable, "GitHub refused Dependabot alerts for the stored token. Ask the user to give it \"Dependabot alerts: Read-only\" (fine-grained token; a classic token needs `repo`) in Settings → Git Hosting."),
        _ => failure,
    }
}

/// One Dependabot alert, as short redacted fields.
fn dependabot_row(a: &Value, tok: Option<&str>) -> Value {
    let dep = &a["dependency"];
    let vuln = &a["security_vulnerability"];
    let advisory = &a["security_advisory"];
    let scope = dep["scope"].as_str().filter(|s| matches!(*s, "runtime" | "development"));
    let severity = vuln["severity"].as_str().or(advisory["severity"].as_str())
        .filter(|s| matches!(*s, "critical" | "high" | "medium" | "low"));
    json!({
        "number": a["number"], "severity": severity,
        "ecosystem": short(&dep["package"]["ecosystem"], tok), "package": short(&dep["package"]["name"], tok),
        "manifest": short(&dep["manifest_path"], tok), "scope": scope,
        "vulnerable": short(&vuln["vulnerable_version_range"], tok), "patched": short(&vuln["first_patched_version"]["identifier"], tok),
        "ghsa": short(&advisory["ghsa_id"], tok), "cve": short(&advisory["cve_id"], tok),
        "summary": short(&advisory["summary"], tok), "url": a["html_url"],
    })
}

/// Open Dependabot alerts, most recent first as GitHub sorts them. GitHub
/// raises them on the default branch only, so a fix already on another branch
/// still shows here until it is merged.
pub fn dependabot_alerts(target: &CiRepo, project: &str, limit: Option<u64>) -> Result<Value, Failure> {
    let (owner, repo) = (&target.owner, &target.repo);
    let limit = limit.unwrap_or(30).clamp(1, 100);
    let token = api_token(project);
    let tok = token.as_deref();
    let path = format!("/repos/{owner}/{repo}/dependabot/alerts?state=open&per_page={limit}");
    let body = block_on(async { get_json(&client()?, &path, tok).await })?.map_err(|f| dependabot_failure(f, tok.is_some()))?;
    let rows: Vec<Value> = body.as_array().into_iter().flatten().map(|a| dependabot_row(a, tok)).collect();
    Ok(json!({"repository": format!("{owner}/{repo}"), "branch": "default", "alerts": rows}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_urls_in_every_spelling() {
        let want = Some(("octo-org".to_string(), "some-repo".to_string()));
        for url in ["https://github.com/octo-org/some-repo", "https://github.com/octo-org/some-repo.git", "git@github.com:octo-org/some-repo.git",
                    "ssh://git@github.com/octo-org/some-repo.git", "https://GitHub.com/octo-org/some-repo/"] {
            assert_eq!(github_repo(url), want, "{url}");
        }
        for url in ["https://gitlab.com/o/r", "https://github.com.evil.example/o/r", "https://github.com/o", "https://github.com/o/r/extra",
                    "file:///tmp/r", "https://github.com/../r", "https://github.com/o/r?x=1"] {
            assert_eq!(github_repo(url), None, "{url}");
        }
        assert_eq!(github_repo(&format!("https://{}@github.com/o/r", "someone")), None, "userinfo is refused");
    }

    #[test]
    fn excerpt_keeps_the_error_neighbourhood_without_noise() {
        let mut log = String::new();
        for i in 0..400 { log.push_str(&format!("2026-09-25T10:00:00.1234567Z line {i}\n")); }
        log.push_str("2026-09-25T10:00:01.0000000Z \u{1b}[31merror[E0308]\u{1b}[0m: mismatched types\n");
        log.push_str("2026-09-25T10:00:01.0000000Z ##[error]Process completed with exit code 101.\n");
        for i in 0..100 { log.push_str(&format!("2026-09-25T10:00:02.0000000Z post {i}\n")); }
        let excerpt = log_excerpt(&log, None);
        assert!(excerpt.contains("error[E0308]: mismatched types"), "ANSI stripped");
        assert!(excerpt.contains("##[error]Process completed"));
        assert!(!excerpt.contains("2026-09-25T"), "timestamps stripped");
        assert!(excerpt.contains("line 399") && !excerpt.contains("line 200\n"), "120 lines of lead-in only");
        assert!(excerpt.contains("post 19") && !excerpt.contains("post 20"), "20 lines after");

        let quiet: String = (0..500).map(|i| format!("x {i}\n")).collect();
        let excerpt = log_excerpt(&quiet, None);
        assert!(excerpt.starts_with("x 350") && excerpt.ends_with("x 499"));
        let fake = format!("gh{}_{}", "p", "abcdefghijklmnop1234");
        assert_eq!(log_excerpt(&format!("token {fake} used"), None), "token [redacted] used");
    }

    #[test]
    fn short_text_is_one_capped_redacted_line() {
        let long = "a ".repeat(TEXT_CAP);
        assert!(short(&json!(long), None).as_str().unwrap().ends_with('…'));
        let fake = format!("gh{}_{}", "p", "abcdefghijklmnop1234");
        assert_eq!(short(&json!(format!("fix\n\tthe{} thing  {fake}", '\u{200b}')), None), json!("fix the thing [redacted]"));
        assert_eq!(short(&Value::Null, None), Value::Null);
    }

    #[test]
    fn a_dependabot_alert_becomes_one_short_row() {
        let fake = format!("gh{}_{}", "p", "abcdefghijklmnop1234");
        let alert = json!({
            "number": 11, "state": "open", "html_url": "https://github.com/o/r/security/dependabot/11",
            "dependency": {"package": {"ecosystem": "npm", "name": "cross-spawn"}, "manifest_path": "package-lock.json", "scope": "development"},
            "security_vulnerability": {"severity": "critical", "vulnerable_version_range": ">= 7.0.0, < 7.1.0", "first_patched_version": {"identifier": "7.1.0"}},
            "security_advisory": {"ghsa_id": "GHSA-aaaa-bbbb-cccc", "cve_id": null, "severity": "critical", "summary": format!("Command\ninjection {fake}")},
        });
        assert_eq!(dependabot_row(&alert, None), json!({
            "number": 11, "severity": "critical", "ecosystem": "npm", "package": "cross-spawn", "manifest": "package-lock.json",
            "scope": "development", "vulnerable": ">= 7.0.0, < 7.1.0", "patched": "7.1.0", "ghsa": "GHSA-aaaa-bbbb-cccc", "cve": null,
            "summary": "Command injection [redacted]", "url": "https://github.com/o/r/security/dependabot/11",
        }));
        // No patched version yet, an unknown scope and severity: nulls, never a guess.
        let open = json!({"number": 14, "dependency": {"scope": "weird"}, "security_vulnerability": {"severity": "urgent", "first_patched_version": null}});
        let row = dependabot_row(&open, None);
        assert_eq!((row["patched"].clone(), row["scope"].clone(), row["severity"].clone()), (Value::Null, Value::Null, Value::Null));
    }

    #[test]
    fn dependabot_refusals_name_what_to_fix() {
        let off = dependabot_failure(Failure::new(Category::NotFound, "x"), true);
        assert_eq!(off.category, Category::NotAvailable);
        assert!(off.message.contains("not enabled"), "{}", off.message);
        let scope = dependabot_failure(Failure::new(Category::NotAvailable, "x"), true);
        assert!(scope.message.contains("Dependabot alerts: Read-only"), "{}", scope.message);
        // Without a token the shared no-token wording is kept.
        let anon = dependabot_failure(Failure::new(Category::NotAvailable, "no token"), false);
        assert_eq!(anon.message, "no token");
        let other = dependabot_failure(Failure::new(Category::RateLimited, "later"), true);
        assert_eq!(other.category, Category::RateLimited);
    }

    #[test]
    fn refs_are_plain() {
        assert!(validate_ref("develop").is_ok() && validate_ref("v0.1.86").is_ok() && validate_ref("feature/x").is_ok());
        for bad in ["", "-x", "a&b=c", "a b", "a?b", "a#b"] { assert!(validate_ref(bad).is_err(), "{bad}"); }
    }

    #[test]
    fn release_gate_reads_the_latest_push_run_of_each_workflow() {
        let sha = "a".repeat(40);
        let run = |id: u64, workflow: u64, name: &str, branch: &str, event: &str, status: &str, conclusion: Value| json!({
            "id": id, "workflow_id": workflow, "name": name, "head_branch": branch, "head_sha": sha,
            "event": event, "status": status, "conclusion": conclusion,
        });
        let body = |runs: Vec<Value>| json!({"workflow_runs": runs});
        assert_eq!(tip_verdict(&body(vec![]), "develop", &sha), TipCi::Green, "no CI on the branch");
        let green = body(vec![
            run(1, 10, "ci-cd", "develop", "push", "completed", json!("failure")),
            run(5, 10, "ci-cd", "develop", "push", "completed", json!("success")),
            run(2, 20, "security", "develop", "push", "completed", json!("skipped")),
            run(3, 30, "ci-cd", "v1", "push", "completed", json!("failure")),
            run(4, 40, "pr", "develop", "pull_request", "completed", json!("failure")),
        ]);
        assert_eq!(tip_verdict(&green, "develop", &sha), TipCi::Green, "an older attempt, a tag push and a PR run don't count");
        let pending = body(vec![
            run(1, 10, "ci-cd", "develop", "push", "in_progress", Value::Null),
            run(2, 20, "security", "develop", "push", "completed", json!("success")),
        ]);
        assert_eq!(tip_verdict(&pending, "develop", &sha), TipCi::Pending(vec!["ci-cd".into()]));
        let failed = body(vec![
            run(1, 10, "ci-cd", "develop", "push", "in_progress", Value::Null),
            run(2, 20, "security", "develop", "push", "completed", json!("cancelled")),
        ]);
        assert_eq!(tip_verdict(&failed, "develop", &sha), TipCi::Failed(vec!["security".into()]), "a failure outranks a run still going");
        assert_eq!(tip_verdict(&failed, "develop", &"b".repeat(40)), TipCi::Green, "another commit's runs");
        assert_eq!(tip_ci("file:///tmp/r", "develop", &sha, None), TipCi::Unknown, "not GitHub: no request");
    }

    #[test]
    fn budget_is_per_tab() {
        for _ in 0..CI_RATE { assert!(admit_rate("test-ci-tab")); }
        assert!(!admit_rate("test-ci-tab"));
        assert!(admit_rate("test-ci-other"));
    }

    #[test]
    fn a_tab_whose_hour_has_passed_leaves_the_budget_map() {
        let mut map = HashMap::new();
        let start = Instant::now();
        assert!(admit_in(&mut map, "closed-tab", start));
        assert!(map.contains_key("closed-tab"));
        let later = start + Duration::from_secs(3601);
        assert!(admit_in(&mut map, "other-tab", later));
        assert!(!map.contains_key("closed-tab"), "an emptied window is pruned");
        assert_eq!(map.len(), 1);
    }
}
