//! Helper subagents on a server (`services::tab_helpers`): the daemon runs
//! them itself, so a helper finishes its task with no page open. It does what
//! the desktop window's `TabHelperHost` does: starts each live helper from the
//! host's own record, runs the lane's pass, types the fixed notice and ends the
//! helper's process with its record. A browser page only attaches to look.
//!
//! Each helper has a tmux session of its own (a CLI asks its terminal
//! questions, which tmux answers with nobody attached) whose pane ends with
//! the CLI. It never outlives the daemon: ended when the daemon stops, and what
//! a crash left is ended at the next start.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use super::*;
use crate::services::tab_helpers::{self, session};
use crate::services::{session_mux, tabs_mcp};

const EVERY: Duration = Duration::from_secs(2);

/// One started helper: its scope, its PTY id and its tmux session.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Run {
    scope: String,
    pty: String,
    tmux: String,
    uid: String,
}

/// Ends one PTY by its id.
pub(in super::super) type EndPty = Arc<dyn Fn(String) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> + Send + Sync>;

/// What the loop reaches the world through; a test records instead.
pub(in super::super) struct Seams {
    pub state_dir: PathBuf,
    pub runner: Arc<dyn scheduler::Runner>,
    pub launch: headless::HeadlessLaunch,
    /// End the PTY of a helper by its id.
    pub end: EndPty,
}

#[derive(Default)]
pub(in super::super) struct Runs {
    started: HashMap<String, Run>,
    /// Helpers with a claimed notice that is not typed yet.
    owed: HashSet<String>,
}

fn options(launch: session::Launch, scope: &str, tmux: &str) -> PtyOptions {
    PtyOptions {
        id: launch.pty_id, cmd: launch.cmd, args: launch.args, env: launch.env, cwd: launch.cwd, cols: 120, rows: 40,
        agent: true, project_id: Some(scope.to_string()), tmux_session: Some(tmux.to_string()),
        login: None, assistant: None, local_only: false, sandbox: false, remote_host_id: None, tmux_attach: None,
        host_bound_uid: None, user_started: false, host_runtime: None, local_model: false, local_runtime: None,
        schedule_target_id: None, host_session: false, api_key: None, mux_wrapped: false, mcp_mark: None,
    }
}

/// Whether the screen shows a choice an Enter would answer: a cursor before a
/// numbered or yes/no row. Asked only of a CLI whose hooks say nothing yet (a
/// folder-trust or sign-in dialog at its start).
fn asks_on_screen(screen: &str) -> bool {
    screen.lines().any(|line| {
        let row = line.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '│' | '┃' | '|'));
        let Some(rest) = row.strip_prefix(['❯', '›', '>', '●', '▶']) else { return false };
        let rest = rest.trim_start();
        let digits = rest.chars().take_while(char::is_ascii_digit).count();
        (digits > 0 && rest[digits..].starts_with(['.', ')'])) || rest.starts_with("Yes") || rest.starts_with("No,")
    })
}

/// Whether the notice may be typed into `run` now: the scheduler's idle gate,
/// and no dialog on the screen of a CLI without a hook record.
fn takes_notice(seams: &Seams, run: &Run, now: u64) -> bool {
    let Some(probe) = seams.runner.probe(&run.tmux) else { return false };
    let record = headless::turn_record(&seams.state_dir, &run.scope, &run.uid);
    scheduler::ready(record, probe, now) && (record.is_some() || !seams.runner.screen(&run.tmux).is_some_and(|s| asks_on_screen(&s)))
}

async fn end(seams: &Seams, run: Run) {
    (seams.end)(run.pty).await;
    let runner = seams.runner.clone();
    let _ = tokio::task::spawn_blocking(move || runner.kill(&run.tmux)).await;
}

/// One look: end what is over, start what is new, run the lane's pass and type
/// what it claimed.
pub(in super::super) async fn step(seams: &Seams, runs: &mut Runs) {
    let state = seams.state_dir.as_path();
    let live: Vec<(String, session::Live)> = session::scopes_with_live(state)
        .into_iter()
        .flat_map(|scope| session::live_in(state, &scope).into_iter().map(move |live| (scope.clone(), live)))
        .collect();
    let over: Vec<String> = runs.started.keys().filter(|id| !live.iter().any(|(_, l)| l.helper.id == **id)).cloned().collect();
    for id in over {
        runs.owed.remove(&id);
        if let Some(run) = runs.started.remove(&id) {
            end(seams, run).await;
        }
    }
    if live.is_empty() || crate::services::ai_switch::is_off_at(&state.join("settings.json")) {
        return;
    }
    for (scope, live) in &live {
        let id = &live.helper.id;
        if runs.started.contains_key(id) {
            continue;
        }
        let Ok(launch) = session::launch(state, id) else {
            let _ = tab_helpers::end(state, id, crate::clock::now_ms());
            continue;
        };
        let tmux = session::tmux_name(scope, id);
        runs.started.insert(id.clone(), Run { scope: scope.clone(), pty: launch.pty_id.clone(), tmux: tmux.clone(), uid: live.helper.uid.clone() });
        if let Err(error) = (seams.launch)(options(launch, scope, &tmux)).await {
            eprintln!("{}: helper '{id}' did not start: {error}", crate::brand::MOBILE_HOST_BIN);
            tabs_mcp::helper_not_started(state, scope, &live.helper);
        }
    }
    let scopes: HashSet<String> = live.into_iter().map(|(scope, _)| scope).collect();
    for scope in scopes {
        let (dir, asked) = (seams.state_dir.clone(), scope.clone());
        let Ok(tick) = tokio::task::spawn_blocking(move || crate::commands::tabs_mcp::helper_tick_in(&dir, &asked)).await else { continue };
        for notice in tick.deliveries {
            if notice.helper {
                runs.owed.insert(notice.target_id);
            } else if let Err(error) = headless::queue_prompt(state, &scope, &notice.target_id, tick.notice, None, None, chrono::Local::now()) {
                eprintln!("{}: a helper's notice was not queued: {error}", crate::brand::MOBILE_HOST_BIN);
            }
        }
    }
    for id in runs.owed.clone() {
        let Some(run) = runs.started.get(&id) else { continue };
        if !takes_notice(seams, run, crate::clock::now_secs()) {
            continue;
        }
        let (runner, tmux) = (seams.runner.clone(), run.tmux.clone());
        let typed = vec![scheduler::Submission { text: tabs_mcp::NOTICE.to_string(), bracketed: false, codex: false }];
        if matches!(tokio::task::spawn_blocking(move || runner.deliver(&tmux, &typed)).await, Ok(Ok(()))) {
            runs.owed.remove(&id);
        }
    }
}

/// The daemon's seams: a helper is spawned as the host's own PTY
/// (`Caller::System`), which no page owns or can end.
fn seams(state: &HostState) -> Seams {
    let ctx = state.web.ctx.with_caller(app_core::Caller::System);
    let ending = ctx.clone();
    Seams {
        state_dir: state.config.state_dir.clone(),
        runner: state.runner.clone(),
        launch: Arc::new(move |opts| {
            let ctx = crate::tauri_host::Ctx(ctx.clone());
            Box::pin(async move { crate::commands::terminal::pty_spawn(ctx, opts).await.map(|_| ()) })
        }),
        end: Arc::new(move |pty| {
            let ctx = crate::tauri_host::Ctx(ending.clone());
            Box::pin(async move {
                let _ = crate::commands::terminal::pty_kill(ctx, pty).await;
            })
        }),
    }
}

/// End the helper sessions an earlier run of this daemon left behind.
fn sweep_leftovers(runner: &dyn scheduler::Runner) {
    for row in session_mux::mux().list().unwrap_or_default() {
        if session::is_tmux_name(&row.name) {
            let _ = runner.kill(&row.name);
        }
    }
}

pub(in super::super) async fn run(state: HostState, mut shutdown: tokio::sync::watch::Receiver<bool>) {
    let (seams, mut runs) = (seams(&state), Runs::default());
    let runner = seams.runner.clone();
    let _ = tokio::task::spawn_blocking(move || sweep_leftovers(&*runner)).await;
    let mut every = tokio::time::interval(EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = every.tick() => step(&seams, &mut runs).await,
            changed = shutdown.changed() => {
                if changed.is_err() || *shutdown.borrow() { break; }
            }
        }
    }
    for (_, run) in runs.started.drain() {
        end(&seams, run).await;
    }
}

#[cfg(test)]
#[path = "helpers/tests.rs"]
mod tests;
