//! A live diagnostic, not a unit test: the real vendor installers, run through
//! the app's own install path (`install_agent` / `update_agent`, the install
//! fence, the fenced version probe) into a fresh state dir, one table row per
//! CLI. Started by hand in `.github/workflows/mac-installs.yml`; see
//! `docs/macos_first_run_2026_12_22.md`.
//!
//! Downloads and runs third-party code, so it needs `--ignored` **and**
//! `LIVE_INSTALL=1`:
//!
//! ```text
//! LIVE_INSTALL=1 LIVE_INSTALL_CLIS=claude,codex cargo test -p tabtivity \
//!   --no-default-features --lib -- --ignored --exact --nocapture \
//!   commands::agents::live_install::live_installers
//! ```
//!
//! | Variable | Meaning |
//! |---|---|
//! | `LIVE_INSTALL_CLIS` | comma list of registry ids; unset or `all` = every one; `none` = no CLI |
//! | `LIVE_INSTALL_LIMIT_SECS` | time limit of one step (install, probe, update); default 900 |
//! | `LIVE_INSTALL_PATH` | the `PATH` the app runs with, for a launchd-like one |
//! | `LIVE_INSTALL_OLLAMA` | comma list of `brew`, `app` (throwaway CI Macs only, see `ollama`) |
//!
//! Each CLI runs in a child process of its own (`live_child`, this same test
//! binary): its state dir is set by environment, its whole process tree can be
//! killed on a timeout, and one failure stops nothing else.

#![cfg(all(test, unix))]

use super::*;
use std::io::Write as _;
use std::os::unix::process::CommandExt as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

mod ollama;

/// The child's job: `cli:<id>` or `ollama:<case>`.
const CHILD: &str = "LIVE_INSTALL_CHILD";
/// The file the child reports its steps in.
const REPORT: &str = "LIVE_INSTALL_REPORT";
/// The prefix of every run's temp folder; the child refuses any other state dir.
const RUN_PREFIX: &str = ".live-";
const DEFAULT_LIMIT: Duration = Duration::from_secs(900);
/// The columns of the table that are steps, in order.
const STEPS: [&str; 4] = ["install", "version", "update", "version after"];

fn guard_open() -> bool {
    std::env::var("LIVE_INSTALL").is_ok_and(|v| v == "1")
}

// ── the child's report ──────────────────────────────────────────────────

/// One line of a child's report: a step that started (`state` = `start`) or
/// ended (`ok`, `warn`, `skip`, `fail`, or `none`: not offered here).
#[derive(Debug, Clone, PartialEq)]
struct Line {
    step: String,
    state: String,
    secs: u64,
    detail: String,
}

fn encode(line: &Line) -> String {
    let detail = line.detail.replace('\\', "\\\\").replace('\n', "\\n").replace('\t', " ").replace('\r', "");
    format!("{}\t{}\t{}\t{detail}\n", line.step, line.state, line.secs)
}

fn decode(text: &str) -> Vec<Line> {
    text.lines()
        .filter_map(|row| {
            let mut parts = row.splitn(4, '\t');
            let (step, state, secs) = (parts.next()?, parts.next()?, parts.next()?.parse().ok()?);
            let mut detail = String::new();
            let mut chars = parts.next()?.chars();
            while let Some(c) = chars.next() {
                detail.push(match c {
                    '\\' => match chars.next() {
                        Some('n') => '\n',
                        other => other.unwrap_or('\\'),
                    },
                    c => c,
                });
            }
            Some(Line { step: step.into(), state: state.into(), secs, detail })
        })
        .collect()
}

/// The child's side of the report.
pub(super) struct Report(PathBuf);

impl Report {
    fn write(&self, step: &str, state: &str, secs: u64, detail: &str) {
        println!("== {step}: {state} {detail}");
        let line = encode(&Line { step: step.into(), state: state.into(), secs, detail: detail.into() });
        let file = std::fs::OpenOptions::new().create(true).append(true).open(&self.0);
        file.and_then(|mut f| f.write_all(line.as_bytes())).expect("write the report");
    }

    pub(super) fn note(&self, text: &str) {
        self.write("note", "ok", 0, text);
    }

    /// Run `work` as `step`, reporting its start, outcome and time.
    pub(super) async fn step<F>(&self, step: &str, work: F) -> bool
    where
        F: std::future::Future<Output = Result<String, String>>,
    {
        self.write(step, "start", 0, "");
        let started = Instant::now();
        let result = work.await;
        let secs = started.elapsed().as_secs();
        match result {
            Ok(detail) => {
                self.write(step, "ok", secs, &detail);
                true
            }
            Err(error) => {
                self.write(step, "fail", secs, &error);
                false
            }
        }
    }

    pub(super) fn mark(&self, step: &str, state: &str, detail: &str) {
        self.write(step, state, 0, detail);
    }
}

// ── the child ───────────────────────────────────────────────────────────

/// Prints the installer's progress lines into the child's log.
struct PrintEvents;

impl app_core::EventSink for PrintEvents {
    fn emit_json(&self, _event: &str, payload: String) {
        let value: serde_json::Value = serde_json::from_str(&payload).unwrap_or_default();
        println!("{}", value["line"].as_str().unwrap_or(&payload));
    }
    fn emit_json_to(&self, _client: &app_core::ClientId, event: &str, payload: String) {
        self.emit_json(event, payload);
    }
}

pub(super) fn ctx() -> CoreCtx {
    CoreCtx::new(Arc::new(app_core::CoreState::new()), Arc::new(PrintEvents), app_core::Caller::System)
}

/// The end of an output, for a table cell.
pub(super) fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.trim().lines().collect();
    all[all.len().saturating_sub(lines)..].join("\n")
}

/// An installer error for the report: its first line, where the app says what
/// went wrong, and the end of the output.
fn gist(error: &str) -> String {
    let end = tail(error, 15);
    match error.trim().lines().next() {
        Some(first) if !end.starts_with(first) => format!("{first}\n…\n{end}"),
        _ => end,
    }
}

/// The copy of `spec` the app resolves, if it is the one in the install home.
fn installed_copy(spec: &'static AgentSpec) -> Result<PathBuf, String> {
    let path = resolve_spec_path(spec).ok_or_else(|| format!("`{}` is not found after the run", spec.bin))?;
    if !crate::services::agent_install::owns_path(&path) {
        return Err(format!("the app resolves {}, which is not in the install home", path.display()));
    }
    Ok(path)
}

/// The app's fenced version probe; for a CLI the app never asks, `--version`
/// through the same probe fence.
async fn version_of(spec: &'static AgentSpec, path: &Path) -> Result<String, String> {
    if crate::services::agent_versions::is_supported(spec.id) {
        return probe_agent_version(spec, path).await;
    }
    let cwd = warmup_dir()?;
    let mut cmd = crate::paths::command_no_window(path);
    cmd.arg("--version").current_dir(&cwd);
    let cmd = into_probe_fence(cmd, spec, &cwd).await?;
    let mut cmd = tokio::process::Command::from(cmd);
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    cmd.process_group(0);
    let child = cmd.spawn().map_err(|e| format!("cannot start: {e}"))?;
    let out = tokio::time::timeout(Duration::from_secs(60), child.wait_with_output())
        .await
        .map_err(|_| "no answer within 60s".to_string())?
        .map_err(|e| e.to_string())?;
    crate::services::agent_versions::version_text(
        &String::from_utf8_lossy(&out.stdout),
        &String::from_utf8_lossy(&out.stderr),
        out.status.code(),
    )
}

/// The version step: a failure of a CLI the app never probes is only a warning.
async fn version_step(report: &Report, step: &str, spec: &'static AgentSpec) {
    report.mark(step, "start", "");
    let result = match installed_copy(spec) {
        Ok(path) => version_of(spec, &path).await,
        Err(error) => Err(error),
    };
    match result {
        Ok(version) => report.mark(step, "ok", &tail(&version, 1)),
        Err(error) if crate::services::agent_versions::is_supported(spec.id) => report.mark(step, "fail", &error),
        Err(error) => report.mark(step, "warn", &format!("the app does not probe this CLI; --version: {error}")),
    }
}

async fn run_cli(id: &str, report: &Report) {
    let Some(spec) = find_spec(id) else {
        return report.mark("install", "fail", "not a registry id");
    };
    // The registry is read at run time: a CLI the app offers no installer for
    // on this OS is listed as that, not run and not failed.
    if install_cmd_for(spec, crate::paths::OsKind::current()).is_none() {
        return report.mark("install", "none", "no one-click install on this OS");
    }
    // A copy the machine already has makes Install answer "already installed";
    // the app then offers Update, which runs the installer into its own home.
    let host = resolve_spec_path(spec).filter(|p| !crate::services::agent_install::owns_path(p));
    if let Some(path) = &host {
        report.note(&format!("the machine already has {}: installed through Update", path.display()));
    }
    let installed = report
        .step("install", async {
            let ran = if host.is_some() {
                update_agent(Ctx(ctx()), spec.id.into()).await
            } else {
                install_agent(Ctx(ctx()), spec.id.into()).await
            };
            ran.map_err(|e| gist(&e))?;
            installed_copy(spec).map(|p| p.display().to_string())
        })
        .await;
    if !installed {
        for step in &STEPS[1..] {
            report.mark(step, "skip", "install failed");
        }
        return;
    }
    version_step(report, "version", spec).await;
    report
        .step("update", async {
            update_agent(Ctx(ctx()), spec.id.into()).await.map_err(|e| gist(&e))?;
            installed_copy(spec).map(|p| p.display().to_string())
        })
        .await;
    version_step(report, "version after", spec).await;
}

/// One job, in its own process. Does nothing unless [`live_installers`]
/// started it.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "downloads and runs third-party installers; started by live_installers"]
async fn live_child() {
    let (Ok(job), Some(report)) = (std::env::var(CHILD), std::env::var_os(REPORT)) else {
        return;
    };
    assert!(guard_open(), "LIVE_INSTALL=1 is not set");
    // Never the real state dir.
    let state = crate::storage::state_dir_override().expect("a state dir override");
    assert!(state.to_string_lossy().contains(RUN_PREFIX), "not a run's state dir: {}", state.display());
    assert_eq!(crate::storage::state_dir(), state);
    let report = Report(PathBuf::from(report));
    match job.split_once(':') {
        Some(("cli", id)) => run_cli(id, &report).await,
        Some(("ollama", case)) => ollama::run(case, &report).await,
        _ => panic!("unknown job {job}"),
    }
}

// ── the parent ──────────────────────────────────────────────────────────

/// Every process below `root`, from `(pid, parent)` pairs.
fn descendants(root: i32, pairs: &[(i32, i32)]) -> Vec<i32> {
    let mut found = vec![root];
    let mut next = 0;
    while next < found.len() {
        let parent = found[next];
        next += 1;
        for &(pid, of) in pairs {
            if of == parent && !found.contains(&pid) {
                found.push(pid);
            }
        }
    }
    found.split_off(1)
}

/// Kill `child`, its process group and every descendant that left the group.
/// The tree is read first: once a parent dies its children are re-parented.
fn kill_tree(child: &mut std::process::Child) {
    let pairs: Vec<(i32, i32)> = Command::new("ps")
        .args(["-A", "-o", "pid=,ppid="])
        .output()
        .map(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .filter_map(|row| {
                    let mut parts = row.split_whitespace();
                    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
                })
                .collect()
        })
        .unwrap_or_default();
    let pid = child.id() as i32;
    let below = descendants(pid, &pairs);
    // SAFETY: plain signals to processes this test started (its child's group
    // and the descendants `ps` just listed).
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
        for other in below {
            libc::kill(other, libc::SIGKILL);
        }
    }
    let _ = child.wait();
}

/// Wait for `child`, killing its tree when `progress` (the report's length)
/// has not changed for `limit`: each step gets the whole limit. `true` when it
/// was killed for that.
fn wait_within(child: &mut std::process::Child, limit: Duration, progress: impl Fn() -> u64) -> bool {
    let mut seen = progress();
    let mut since = Instant::now();
    loop {
        if child.try_wait().expect("wait for the child").is_some() {
            return false;
        }
        let now = progress();
        if now != seen {
            (seen, since) = (now, Instant::now());
        }
        if since.elapsed() >= limit {
            kill_tree(child);
            return true;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// The variables of the CI runner that no installer has a use for.
fn runner_only(name: &str) -> bool {
    name.starts_with("ACTIONS_") || (name.starts_with("GITHUB_") && name != "GITHUB_ACTIONS")
}

struct Outcome {
    name: String,
    lines: Vec<Line>,
    secs: u64,
    log_tail: String,
}

impl Outcome {
    /// The step's last state: `timeout` when it started and never ended.
    fn step(&self, step: &str) -> (String, String) {
        match self.lines.iter().rfind(|l| l.step == step) {
            Some(l) if l.state == "start" => ("timeout".into(), "did not finish".into()),
            Some(l) => (l.state.clone(), l.detail.clone()),
            None => ("-".into(), String::new()),
        }
    }

    fn failed(&self) -> bool {
        // A child that reported no step at all died before its first one.
        let steps: Vec<String> = STEPS.iter().map(|s| self.step(s).0).collect();
        steps.iter().any(|s| s == "fail" || s == "timeout") || steps.iter().all(|s| s == "-")
    }

    fn cell(&self, step: &str) -> String {
        let (state, detail) = self.step(step);
        let secs = self.lines.iter().rfind(|l| l.step == step).map_or(0, |l| l.secs);
        match state.as_str() {
            "ok" if step.starts_with("version") => escape(&detail),
            "ok" if secs > 0 => format!("ok ({secs}s)"),
            "fail" => "FAIL".into(),
            "timeout" => "TIMEOUT".into(),
            "none" => "not offered".into(),
            other => other.into(),
        }
    }

    fn row(&self) -> String {
        let notes: Vec<String> = self
            .lines
            .iter()
            .filter(|l| l.step == "note" || (l.state == "none" && l.step == "install"))
            .map(|l| escape(&l.detail))
            .collect();
        let cells: Vec<String> = STEPS.iter().map(|s| self.cell(s)).collect();
        format!("| {} | {} | {}s | {} |", self.name, cells.join(" | "), self.secs, notes.join("; "))
    }

    /// What a failed row's reader needs: each failed step's own error and the
    /// end of the run's output.
    fn details(&self) -> Option<String> {
        if !self.failed() {
            return None;
        }
        let mut body = String::new();
        for step in STEPS {
            let (state, detail) = self.step(step);
            if matches!(state.as_str(), "fail" | "timeout" | "warn") {
                body.push_str(&format!("[{step}: {state}]\n{detail}\n"));
            }
        }
        body.push_str(&format!("[last output]\n{}\n", self.log_tail));
        Some(format!("<details><summary>{}</summary>\n\n````text\n{}````\n\n</details>", self.name, body.replace("````", "```")))
    }
}

fn escape(cell: &str) -> String {
    cell.replace('|', "\\|").replace('\n', " ")
}

fn table_head() -> String {
    format!("| job | {} | time | notes |\n|{}", STEPS.join(" | "), "---|".repeat(STEPS.len() + 3))
}

/// Append to the run's summary page, row by row, so a job cut off by its own
/// timeout still shows what finished.
fn summary(text: &str) {
    println!("{text}");
    let Some(path) = std::env::var_os("GITHUB_STEP_SUMMARY") else { return };
    let file = std::fs::OpenOptions::new().create(true).append(true).open(path);
    if let Err(error) = file.and_then(|mut f| writeln!(f, "{text}")) {
        eprintln!("write the step summary: {error}");
    }
}

/// Run one job in a child of this test binary, with a fresh state dir.
fn run_job(job: &str, limit: Duration) -> Outcome {
    // Under the crate, never `$TMPDIR`: the Seatbelt profile hides that.
    let dir = tempfile::Builder::new()
        .prefix(RUN_PREFIX)
        .tempdir_in(env!("CARGO_MANIFEST_DIR"))
        .expect("a run folder");
    // The real state dir on macOS has a space in its path, which several
    // installers and hooks have tripped on.
    let state = if cfg!(target_os = "macos") {
        dir.path().join("Application Support").join("state")
    } else {
        dir.path().join("state")
    };
    std::fs::create_dir_all(&state).expect("the state dir");
    let report = dir.path().join("report.tsv");
    let log = dir.path().join("log.txt");
    let out = std::fs::File::create(&log).expect("the log");

    let mut command = Command::new(std::env::current_exe().expect("this test binary"));
    command
        .args(["--exact", "commands::agents::live_install::live_child", "--ignored", "--nocapture"])
        .env(crate::app_env!("STATE_DIR"), &state)
        .env(CHILD, job)
        .env(REPORT, &report)
        .stdin(Stdio::null())
        .stdout(out.try_clone().expect("the log"))
        .stderr(out)
        .process_group(0);
    if let Some(path) = std::env::var_os("LIVE_INSTALL_PATH").filter(|p| !p.is_empty()) {
        command.env("PATH", path);
    }
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(runner_only) {
            command.env_remove(&name);
        }
    }

    println!("::group::{job}");
    let started = Instant::now();
    let mut child = command.spawn().expect("start the child");
    let length = |path: &Path| std::fs::metadata(path).map_or(0, |m| m.len());
    let timed_out = wait_within(&mut child, limit, || length(&report));
    // Whatever an installer left running in the child's group.
    // SAFETY: a signal to the group this test made for its own child.
    unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
    let status = child.wait().ok();
    let secs = started.elapsed().as_secs();
    let output = String::from_utf8_lossy(&std::fs::read(&log).unwrap_or_default()).into_owned();
    println!("{}\n::endgroup::", tail(&output, 200));

    let mut lines = decode(&std::fs::read_to_string(&report).unwrap_or_default());
    if !timed_out && !status.is_some_and(|s| s.success()) {
        lines.push(Line { step: "note".into(), state: "ok".into(), secs: 0, detail: "the run's process failed".into() });
        lines.push(Line { step: "install".into(), state: "fail".into(), secs: 0, detail: "the run's process failed".into() });
    }
    let name = job.split_once(':').map_or(job, |(kind, id)| if kind == "cli" { id } else { job });
    Outcome { name: name.into(), lines, secs, log_tail: tail(&output, 25) }
}

/// The comma list in `name`; `all` (the default for `unset`) = `every`.
fn choose(value: Option<String>, every: &[&str]) -> Vec<String> {
    let value = value.unwrap_or_default();
    match value.trim() {
        "none" => Vec::new(),
        "" | "all" => every.iter().map(ToString::to_string).collect(),
        list => list.split(',').map(str::trim).filter(|s| !s.is_empty()).map(Into::into).collect(),
    }
}

#[test]
#[ignore = "downloads and runs third-party installers; needs LIVE_INSTALL=1"]
fn live_installers() {
    if !guard_open() {
        eprintln!("LIVE_INSTALL=1 is not set: nothing was installed");
        return;
    }
    let limit = std::env::var("LIVE_INSTALL_LIMIT_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .map_or(DEFAULT_LIMIT, Duration::from_secs);
    let every: Vec<&str> = AGENTS.iter().map(|a| a.id).collect();
    let mut jobs: Vec<String> = choose(std::env::var("LIVE_INSTALL_CLIS").ok(), &every)
        .into_iter()
        .map(|id| format!("cli:{id}"))
        .collect();
    let ollama_cases = std::env::var("LIVE_INSTALL_OLLAMA").unwrap_or_else(|_| "none".into());
    let ollama_cases = if ollama_cases.trim().is_empty() { "none".into() } else { ollama_cases };
    let ollama_cases = choose(Some(ollama_cases), &[]);
    if !ollama_cases.is_empty() {
        // Before anything runs: this writes /Applications and is not fenced.
        ollama::refuse_outside_ci(cfg!(target_os = "macos"), |name| std::env::var(name).ok()).unwrap();
        jobs.extend(ollama_cases.iter().map(|case| format!("ollama:{case}")));
    }
    assert!(!jobs.is_empty(), "nothing chosen");

    summary(&format!("\n### Live installs on {} {}\n\n{}", std::env::consts::OS, std::env::consts::ARCH, table_head()));
    let outcomes: Vec<Outcome> = jobs
        .iter()
        .map(|job| {
            let outcome = run_job(job, limit);
            summary(&outcome.row());
            outcome
        })
        .collect();
    summary("");
    for details in outcomes.iter().filter_map(Outcome::details) {
        summary(&details);
    }
    // The whole table once more, after the output groups.
    println!("\n{}", table_head());
    outcomes.iter().for_each(|o| println!("{}", o.row()));
    let failed: Vec<&str> = outcomes.iter().filter(|o| o.failed()).map(|o| o.name.as_str()).collect();
    assert!(failed.is_empty(), "failed: {}", failed.join(", "));
}

// ── the harness's own tests (these run with the suite; nothing is fetched) ──

#[test]
fn a_report_round_trips_and_an_unfinished_step_is_a_timeout() {
    let lines = [
        Line { step: "install".into(), state: "ok".into(), secs: 3, detail: "a\\n\nb | c".into() },
        Line { step: "update".into(), state: "start".into(), secs: 0, detail: String::new() },
    ];
    let text: String = lines.iter().map(encode).collect();
    assert_eq!(decode(&text), lines);
    let outcome = Outcome { name: "x".into(), lines: lines.to_vec(), secs: 4, log_tail: String::new() };
    assert!(outcome.failed());
    assert_eq!(outcome.row(), "| x | ok (3s) | - | TIMEOUT | - | 4s |  |");
}

#[test]
fn a_stalled_job_is_killed_with_its_children() {
    let dir = tempfile::tempdir().unwrap();
    let pids = dir.path().join("pids");
    let mut child = Command::new("sh")
        .args(["-c", "sleep 60 & echo $! > \"$0\"; wait"])
        .arg(&pids)
        .process_group(0)
        .spawn()
        .unwrap();
    assert!(crate::test_util::wait_until(crate::test_util::PATIENCE, || {
        std::fs::read_to_string(&pids).is_ok_and(|s| s.ends_with('\n'))
    }));
    assert!(wait_within(&mut child, Duration::from_millis(300), || 0));
    let grandchild: i32 = std::fs::read_to_string(&pids).unwrap().trim().parse().unwrap();
    // Gone, or a zombie its new parent has yet to reap.
    assert!(crate::test_util::wait_until(crate::test_util::PATIENCE, || {
        let out = Command::new("ps").args(["-o", "stat=", "-p", &grandchild.to_string()]).output().unwrap();
        let stat = String::from_utf8_lossy(&out.stdout);
        stat.trim().is_empty() || stat.trim().starts_with('Z')
    }));
}
