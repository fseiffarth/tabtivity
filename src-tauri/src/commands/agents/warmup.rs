//! Scheduled warm-up (Manage CLIs → Scheduled warm-up): one message through a
//! CLI's print mode, with no tab.

use super::{find_spec_by_id_or_bin, into_probe_fence, resolve_spec_path, warmup_dir, AgentSpec};

/// Per-agent argv prefix that runs the CLI **once, non-interactively**, on a
/// message passed as the final argument — Claude's `-p`, Codex's `exec`, and so
/// on. This is what the scheduled warm-up (`agent_warmup`) runs: the point of a
/// warm-up is to open the CLI's usage window, and its print/exec mode does that
/// as surely as a keystroke in a tab would while needing no PTY, no tab, no
/// project, and no window — it starts, answers once, and exits.
///
/// Only agents whose one-shot mode is documented are listed; one that is not
/// here cannot be scheduled (`AgentInfo::warmup` says so and the panel greys
/// the toggle). Guessing a flag would either open an interactive TUI on a
/// null stdin that then sits there forever, or run nothing at all while the
/// schedule looks armed — so an unknown recipe is a refusal, never a fallback.
///
/// The message goes **last** on purpose: a prefix ending in a value flag
/// (`goose run -t`) reads it as that flag's value, and one ending in a mode
/// (`opencode run`) reads it as the positional prompt. Keyed by the registry
/// `id`, so `find_spec` is the only lookup.
pub(super) const WARMUPS: &[(&str, &[&str])] = &[
    ("claude", &["-p"]),
    ("codex", &["exec", "--skip-git-repo-check"]),
    ("gemini", &["-p"]),
    ("qwen", &["-p"]),
    ("copilot", &["-p"]),
    ("cursor-agent", &["-p"]),
    ("grok", &["-p"]),
    ("kimi", &["-p"]),
    ("vibe", &["-p"]),
    ("pi", &["-p"]),
    ("amp", &["-x"]),
    ("opencode", &["run"]),
    ("droid", &["exec"]),
    ("continue", &["-p"]),
    ("codebuddy", &["--print"]),
    ("goose", &["run", "-t"]),
    ("crush", &["run"]),
];

/// How long a warm-up process may live before it is killed. A print-mode run
/// answering "Test" takes seconds; the ceiling only exists so a CLI that hangs
/// on a first-run prompt (a trust dialog, a login) does not leave a process
/// behind per scheduled slot for as long as Tabtivity runs.
const WARMUP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10 * 60);

/// Longest message a warm-up may send. The frontend sends a fixed four-letter
/// word; the bound is here so this command can never be turned into "run an
/// agent on arbitrary text" by anything holding the IPC.
const WARMUP_MESSAGE_MAX: usize = 200;

/// The one-shot argv prefix for `spec`, or `None` when its print mode is not
/// known (see `WARMUPS`).
pub(super) fn warmup_args(spec: &AgentSpec) -> Option<&'static [&'static str]> {
    WARMUPS
        .iter()
        .find(|(id, _)| *id == spec.id)
        .map(|(_, args)| *args)
}

/// The full argv (without the binary) of one warm-up run: the recipe, then the
/// message as its own final argument — never interpolated into a shell line.
pub(super) fn warmup_argv(spec: &AgentSpec, message: &str) -> Option<Vec<String>> {
    let mut argv: Vec<String> = warmup_args(spec)?.iter().map(|s| s.to_string()).collect();
    argv.push(message.to_string());
    Some(argv)
}

/// The refusal `agent_warmup` answers when a watched CLI (`warmup_watch`) ended
/// at once on its "not signed in" line. A fixed wording, never the CLI's own
/// text: the frontend recognises the `signed_out` prefix
/// (`lib/agents/agentCronRun.ts`).
fn warmup_signed_out_refusal(label: &str) -> String {
    format!("signed_out: {label} is not signed in; sign in from Manage CLIs")
}

/// What `agent_warmup` started, for the scheduler's log line.
#[derive(serde::Serialize)]
pub struct AgentWarmupLaunch {
    pub pid: u32,
    /// The command line as run, for display only (args are passed as argv).
    pub command: String,
    pub cwd: String,
}

/// Send one warm-up message to `agent` by running its CLI's print mode as a
/// detached background process — no terminal, no tab, no window.
///
/// Refuses (rather than improvises) when the agent is unknown, has no known
/// one-shot mode, or is not installed, so the scheduler can say which. The
/// process is reaped by a thread of its own: `std::process::Child` left
/// unwaited is a zombie on Unix, and the same thread enforces
/// `WARMUP_TIMEOUT`.
///
/// A CLI in `warmup_watch`'s table (Codex) has its stderr piped and drained for
/// the whole run, and the reply waits up to `warmup_watch::EARLY_WAIT` for an
/// early exit: a failed exit that printed the CLI's signed-out line answers
/// `Err(signed_out…)`; anything else, a run still going included, is "started"
/// as for every other CLI. Nothing the CLI printed is returned or logged.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_warmup(agent: String, message: String) -> Result<AgentWarmupLaunch, String> {
    crate::services::ai_switch::check()?;
    let message = message.trim().to_string();
    if message.is_empty() || message.len() > WARMUP_MESSAGE_MAX || message.contains(['\n', '\r']) {
        return Err("warm-up message must be one short line".into());
    }
    let spec = find_spec_by_id_or_bin(&agent).ok_or_else(|| format!("unknown agent: {agent}"))?;
    let mut argv = warmup_argv(spec, &message)
        .ok_or_else(|| format!("{} has no known non-interactive mode", spec.label))?;
    let path = resolve_spec_path(spec).ok_or_else(|| format!("{} is not installed", spec.label))?;
    // A warm-up answers one message; it never updates somebody else's CLI.
    crate::services::agent_install::apply_fence_args(spec.bin, Some(&path), &mut argv);
    let cwd = warmup_dir()?;

    let mut cmd = crate::paths::command_no_window(&path);
    cmd.args(&argv).current_dir(&cwd);
    // Tabtivity's probe home with the stored login, not the user's own `$HOME`,
    // and the probe fence around it.
    let mut cmd = into_probe_fence(cmd, spec, &cwd).await?;
    let watched = crate::services::warmup_watch::watches_stderr(spec.id);
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(
        if watched { std::process::Stdio::piped() } else { std::process::Stdio::null() },
    );
    #[cfg(unix)]
    {
        // Its own process group: a signal aimed at Tabtivity's terminal group (a
        // Ctrl+C in the launcher shell) must not take a half-sent warm-up with
        // it, and a warm-up must never be what a Ctrl+C reaches first.
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("cannot start {}: {e}", path.display()))?;
    let pid = child.id();
    let label = spec.label;
    let spec_id = spec.id;
    // Drained from the start, so a CLI that writes a lot never blocks on a full pipe.
    let watch = if watched {
        child.stderr.take().map(crate::services::warmup_watch::StderrWatch::start)
    } else {
        None
    };
    let (early_tx, early_rx) = std::sync::mpsc::channel::<bool>();
    std::thread::spawn(move || {
        crate::services::warmup_watch::supervise(
            child,
            label,
            spec_id,
            watch,
            early_tx,
            crate::services::warmup_watch::EARLY_WAIT,
            WARMUP_TIMEOUT,
        );
    });
    if watched {
        // The thread answers within the early window plus one poll; a closed
        // channel (the thread died) is "started".
        let ended_signed_out = tokio::task::spawn_blocking(move || early_rx.recv().unwrap_or(false))
            .await
            .unwrap_or(false);
        if ended_signed_out {
            return Err(warmup_signed_out_refusal(label));
        }
    }

    Ok(AgentWarmupLaunch {
        pid,
        command: std::iter::once(path.display().to_string())
            .chain(argv)
            .collect::<Vec<_>>()
            .join(" "),
        cwd: cwd.display().to_string(),
    })
}
