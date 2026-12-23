//! Persistent **local** (tmux) sessions (TODO #85 extension).
//!
//! The remote half of persistent sessions runs tmux on the SSH host; this runs it
//! on the **local machine** so a local project's shell/script tab (a Python run, a
//! long build) keeps going if Tabtivity **crashes** — and reattaches on restart —
//! instead of dying with the PTY. It works because the tmux **server** is a
//! daemon: the PTY only holds a tmux *client*, so when Tabtivity (and the client)
//! goes away the session and its processes live on under the server, and a
//! respawn's `tmux new-session -A` reattaches them.
//!
//! **Unix only.** There is no tmux on Windows, so every entry point here no-ops
//! there (guarded by [`tmux_available`], which is `false` on Windows), leaving the
//! tab to spawn exactly as before.
//!
//! Unlike the remote wrap (which emits a `$SHELL -c` *string* for ssh), the local
//! wrap rewrites `PtyOptions.{cmd,args}` into a direct `tmux` **argv** — the PTY
//! spawns `tmux` itself, and the `cwd` set on the client is inherited by a
//! freshly-created session. Its `env` is **not**: tmux gives a new session the
//! *server's* global environment, so per-tab variables have to be handed to
//! `new-session` explicitly ([`local_tmux_args`]).

use std::collections::HashMap;

use crate::services::ssh_exec::{is_valid_env_key, shell_quote, TMUX_HISTORY_LINES};
use crate::terminal::PtyOptions;

/// Prefix reserved for tmux sessions Tabtivity creates on the local machine.
///
/// It is deliberately broad enough to include sessions created by a previous
/// Tabtivity run and whose tabs have not been opened in this run yet. A clean app
/// quit reaps these sessions ([`kill_app_sessions`]), while a crash leaves
/// them available for restore.
pub const LOCAL_TMUX_PREFIX: &str = crate::brand::TMUX_PREFIX;

/// What the tmux **client** can hand its server in one message. The argv is
/// sent as a single imsg and refused with `command too long` (the tab then
/// shows nothing but `[process exited]`) once every item plus its NUL
/// terminator exceeds `MAX_IMSGSIZE` (16384 in every tmux release). A fenced
/// agent tab hit this: the bubblewrap wrap emits one `--bind`/`--ro-bind`
/// item pair per `~/.claude`/`~/.codex` entry and per transcript dir, so a
/// well-used machine's fence alone runs to tens of kilobytes — and a
/// Mobile-reachable agent tab nests all of it inside the tmux command line.
pub const TMUX_ARGV_LIMIT: usize = 16384;

/// Above this the command line moves into a [`launcher_script`] instead of
/// riding the tmux argv. Well under [`TMUX_ARGV_LIMIT`]: the message also
/// carries a header and the client's own cwd/environment bookkeeping, and the
/// limit is an unrecoverable launch failure rather than a slowdown.
const TMUX_ARGV_BUDGET: usize = 12 * 1024;

/// The bytes a tmux client sends for `args` — each item and its terminator —
/// which is exactly what it measures against [`TMUX_ARGV_LIMIT`].
pub fn argv_bytes(args: &[String]) -> usize {
    args.iter().map(|a| a.len() + 1).sum()
}

/// Which of a `tmux ls` listing's sessions a clean quit ends: every session
/// Tabtivity minted, and nothing else. Pure, so the ownership rule is tested
/// without a tmux server.
pub fn sessions_to_reap<'a>(names: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    names
        .into_iter()
        .filter(|name| is_app_local_tmux_session(name))
        .map(str::to_string)
        .collect()
}

/// Whether a `tmux kill-session` failure means the session was already gone —
/// which is the desired end state, not an error. A session can exit between
/// `ls` and `kill-session`, and the server itself goes away with its last one —
/// a kill that reaches it while it is exiting reads "server exited
/// unexpectedly" (seen on CI's tmux, 2026-10-02). A server that still answers
/// but holds no session at all says "no current target" to a kill of any
/// name (tmux 3.6): that is the moment after the last session ended, which a
/// kill that reaped the pane's process first can hit (seen under load,
/// 2026-12-23).
pub fn kill_failure_is_already_gone(stderr: &str) -> bool {
    stderr.contains("can't find session")
        || stderr.contains("no current target")
        || stderr.contains("no server running")
        || stderr.contains("failed to connect to server")
        || stderr.contains("server exited unexpectedly")
}

/// The tmux client every local spawn, attach and probe runs: the app's PATH
/// (`paths::command_no_window`) and, in server mode, `-L <socket>` — the
/// dedicated server of `services::server::tmux_socket` (plan §3.1), so a
/// user's SSH-started tmux never hosts the app's sessions. The desktop passes
/// no `-L` and shares the default server as before.
pub fn tmux_command() -> std::process::Command {
    let mut cmd = crate::paths::command_no_window("tmux");
    cmd.args(socket_args());
    cmd
}

/// `["-L", "<socket>"]` in server mode, nothing otherwise — what a tmux argv
/// assembled by hand (the PTY's own client, `local_tmux_args_with`) starts with.
pub fn socket_args() -> Vec<String> {
    match crate::services::server::tmux_socket() {
        Some(socket) => vec!["-L".into(), socket],
        None => Vec::new(),
    }
}

/// End every tmux session Tabtivity created on the local machine — the clean-quit
/// reap (TODO #85). Blocking; callers off the main thread wrap it in
/// `spawn_blocking`, the exit path runs it inline.
///
/// This deliberately lists the daemon rather than only the tabs currently
/// hydrated in the frontend: a session recovered from an earlier crash may
/// belong to an inactive project and therefore have no mounted tab in this run
/// yet. The `tabtivity-` prefix is reserved for sessions Tabtivity mints, so
/// user-managed sessions are never affected.
///
/// Reached from two places on purpose: the frontend's close handler (the
/// window's ×) and the backend's `RunEvent::Exit` net, which also catches the
/// exits that never run frontend code — a SIGTERM/SIGINT from the dev launcher,
/// an `app.exit()`. A renderer or process crash reaches neither, leaving the
/// sessions alive for restore.
pub fn kill_app_sessions() -> Result<(), String> {
    if !tmux_available() {
        return Ok(());
    }
    let listed = tmux_command()
        .args(local_tmux_ls_args())
        .output()
        .map_err(|e| format!("could not list tmux sessions: {e}"))?;
    // `tmux ls` returns non-zero when no server is running, which is already
    // the desired end state for the quit path.
    if !listed.status.success() {
        return Ok(());
    }
    let sessions = crate::services::ssh_exec::parse_tmux_ls(&String::from_utf8_lossy(&listed.stdout));
    let mut failures = Vec::new();
    for name in sessions_to_reap(sessions.iter().map(|s| s.name.as_str())) {
        let output = tmux_command()
            .args(local_tmux_kill_args(&name))
            .output()
            .map_err(|e| format!("could not run tmux: {e}"))?;
        if !output.status.success() {
            let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
            if !kill_failure_is_already_gone(&detail) {
                failures.push(if detail.is_empty() {
                    name
                } else {
                    format!("{name}: {detail}")
                });
            }
        }
    }
    // Every Tabtivity session is ending here, so every launcher is stale too.
    let _ = std::fs::remove_dir_all(crate::storage::state_dir().join("tmux-launch"));
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!(
            concat!("could not stop every ", crate::app_name!(), " local tmux session: {}"),
            failures.join("; ")
        ))
    }
}

/// Whether a local tmux session is owned by Tabtivity.
///
/// Session names are minted by the frontend as `tabtivity-<scope>--…`; keeping the
/// ownership rule here means the quit path never touches a user-created session
/// such as `train` or `work`.
pub fn is_app_local_tmux_session(session: &str) -> bool {
    // Under the current prefix, or the one an older build minted.
    crate::services::brand_migration::compat::tmux_session_rest(&crate::brand::PAIR, session).is_some()
}

/// The tab variables worth putting in a session's environment, sorted so the
/// argv is deterministic (and testable).
///
/// `is_valid_env_key` keeps a key with shell metacharacters out of the `export`
/// fallback, where it would sit unquoted left of `=`. `TERM`/`COLORTERM` are
/// tmux's own to set per pane — feeding it the outer terminal's `TERM` is how a
/// pane ends up disagreeing with the terminal it is drawn in.
fn session_env_pairs(env: &HashMap<String, String>) -> Vec<(&str, &str)> {
    let mut pairs: Vec<(&str, &str)> = env
        .iter()
        .filter(|(k, _)| {
            is_valid_env_key(k) && k.as_str() != "TERM" && k.as_str() != "COLORTERM"
        })
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    pairs.sort_by(|a, b| a.0.cmp(b.0));
    pairs
}

/// Whether this machine's tmux understands `new-session -e` (added in 3.2).
/// Cached like [`tmux_available`]; the answer cannot change within a run.
#[cfg(unix)]
pub(crate) fn tmux_supports_session_env() -> bool {
    use std::sync::OnceLock;
    static SUPPORTED: OnceLock<bool> = OnceLock::new();
    *SUPPORTED.get_or_init(|| {
        crate::paths::command_no_window("tmux")
            .arg("-V")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| version_supports_session_env(&String::from_utf8_lossy(&o.stdout)))
            .unwrap_or(false)
    })
}

#[cfg(not(unix))]
pub(crate) fn tmux_supports_session_env() -> bool {
    false
}

/// Parse `tmux -V` output for the `new-session -e` floor (3.2). Unrecognized
/// output is treated as *not* supporting it: emitting an unknown flag would make
/// every persistent tab fail to start, while the `export` fallback keeps the
/// case that matters (an agent tab) working.
#[cfg(any(unix, test))]
fn version_supports_session_env(v_output: &str) -> bool {
    let rest = v_output.trim();
    let rest = rest.strip_prefix("tmux").unwrap_or(rest).trim();
    // Development builds ("master", "next-3.6") are past 3.2 by construction.
    let rest = match rest.strip_prefix("next-") {
        Some(r) => r,
        None if rest.starts_with("master") => return true,
        None => rest,
    };
    let digits: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let mut parts = digits.split('.');
    let major: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let minor: u32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor) >= (3, 2)
}

/// Whether a usable `tmux` is on `PATH`. A found tmux is cached for the run; a
/// missing one is probed again at most every [`TMUX_REPROBE`], so installing it
/// (the one-click install a Mac without tmux is offered, 2442r) takes effect
/// without a restart. Always `false` on Windows, which is what makes every wrap
/// here a no-op there.
#[cfg(unix)]
pub fn tmux_available() -> bool {
    use app_core::sync::LockExt;
    static PROBE: std::sync::Mutex<Option<(bool, std::time::Instant)>> = std::sync::Mutex::new(None);
    let mut probe = PROBE.lock_ok();
    let now = std::time::Instant::now();
    if let Some(answer) = cached_probe(*probe, now, TMUX_REPROBE) {
        return answer;
    }
    let found = crate::paths::command_no_window("tmux")
        .arg("-V")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    *probe = Some((found, now));
    found
}

/// How long a "no tmux" answer stands before [`tmux_available`] asks again.
#[cfg(unix)]
const TMUX_REPROBE: std::time::Duration = std::time::Duration::from_secs(30);

/// The cached answer still standing at `now`: a `true` forever, a `false`
/// until `ttl` has passed. Pure.
#[cfg(any(unix, test))]
fn cached_probe(cached: Option<(bool, std::time::Instant)>, now: std::time::Instant, ttl: std::time::Duration) -> Option<bool> {
    match cached {
        Some((true, _)) => Some(true),
        Some((false, at)) if now.duration_since(at) < ttl => Some(false),
        _ => None,
    }
}

#[cfg(not(unix))]
pub fn tmux_available() -> bool {
    false
}

/// Build the `tmux` argv (the value of `PtyOptions.args`, with `cmd` = `"tmux"`)
/// that spawns-or-attaches the session named `session`. Pure + unit-testable.
///
/// `target_cmd` empty ⇒ a bare `new-session` whose command is tmux's default
/// (the login shell) — the shell-tab / typed-command case (e.g. a Python run typed
/// into the shell), where the shell **outlives** the command so the session
/// survives its completion. `target_cmd` set (a command tab) ⇒ tmux runs
/// `<cmd> <args>; exec "$SHELL" -l`, i.e. the command, then a login shell, so the
/// session likewise persists after the command exits (reattach shows the result
/// rather than re-running it — the resumable-command-tab guarantee).
///
/// `-A` = attach if it exists / create otherwise (one command that is both start
/// and resume). Attach is deliberately non-evicting so desktop and phone clients
/// coexist. `status off` / `mouse on` / `window-size` ([`window_size_policy`]) are session-scoped
/// after a literal `;` argv item (tmux splits its argv on a standalone `;`).
/// `history-limit` alone comes **before** `new-session` and is `-g`: a pane
/// copies the limit at creation, so a `-t`-scoped set after the fact would leave
/// the session's one pane at tmux's default 2000 — see
/// [`ssh_exec::TMUX_HISTORY_LINES`](crate::services::ssh_exec::TMUX_HISTORY_LINES),
/// which also sizes the phone replay.
/// `env` is the tab's own environment, which a pane does **not** otherwise get:
/// tmux builds a new session's environment from the *server's* global one (fixed
/// when the server started), not from the client that creates the session, so
/// every tab after the first inherited the founding tab's variables. That is what
/// silently broke agent resume — Claude's `SessionStart` hook keys by
/// `$TABTIVITY_TAB_UID`, saw the wrong value or none, wrote no
/// `live_sessions/<uid>` record, and `agent_session::resolve_*` then had nothing
/// to resume but the tab's original launch id (i.e. the conversation as it was
/// when the tab was first opened). See [`local_tmux_args_with`] for how the
/// variables are carried.
pub fn local_tmux_args(
    session: &str,
    target_cmd: &str,
    target_args: &[String],
    env: &HashMap<String, String>,
) -> Vec<String> {
    local_tmux_args_with(
        session,
        target_cmd,
        target_args,
        env,
        tmux_supports_session_env(),
    )
}

/// Testable core of [`local_tmux_args`]. `session_env` = the local tmux accepts
/// `new-session -e` (3.2+), which is the mechanism that carries `env` for **both**
/// tab kinds. Without it a command tab still gets its variables — they are
/// `export`ed at the head of the command line tmux runs — while a bare shell tab
/// keeps the pre-fix behavior, since there is no command line to prefix and
/// overriding tmux's `default-command` to synthesize one would take the user's
/// own `~/.tmux.conf` out of the loop. The [`SECRET_ENV`] tokens are the one
/// exception to `-e`: they reach the session through `update-environment` from
/// the client's environment, never as a value on argv (#864).
///
/// Only a freshly *created* session is reached either way: `-A` on an existing
/// one attaches, and its pane keeps the process (and environment) it was started
/// with. That is the intended resume behavior, not a gap in this.
fn local_tmux_args_with(
    session: &str,
    target_cmd: &str,
    target_args: &[String],
    env: &HashMap<String, String>,
    session_env: bool,
) -> Vec<String> {
    local_tmux_args_with_end(session, target_cmd, target_args, env, session_env, false)
}

/// [`local_tmux_args_with`], with `ends` = the pane ends when the command does
/// (an assistant chat: no trailing login shell, see [`local_tmux_args_on_end`]).
fn local_tmux_args_with_end(
    session: &str,
    target_cmd: &str,
    target_args: &[String],
    env: &HashMap<String, String>,
    session_env: bool,
    ends: bool,
) -> Vec<String> {
    let line = command_line(target_cmd, target_args, env, session_env);
    local_tmux_args_on_end(session, line.as_deref(), env, session_env, is_fence(target_cmd, env), ends, socket_args())
}

/// Whether the tab's command is an agent fence (`agent_fence` has already
/// rewritten a fenced agent's command to its sandbox launcher by now). On
/// Linux that launcher is a shell that `exec`s bwrap, so the fence's own
/// marker counts as well as the name.
fn is_fence(cmd: &str, env: &HashMap<String, String>) -> bool {
    env.contains_key(crate::app_env!("AGENT_FENCE"))
        || matches!(
            cmd.rsplit('/').next().unwrap_or(cmd),
            "bwrap" | "sandbox-exec"
        )
}

/// What an **unfenced** command tab's pane runs once its command has exited: a
/// login shell, which keeps a finished run reattachable. A fenced command gets
/// none (`local_tmux_args_on_end`: the pane stays, dead, with `remain-on-exit`
/// — a shell outside the fence is a shell the phone can type into). After an
/// unfenced command whose environment `carries` a key (the root console's Host
/// session, `agent_exec` in front of its CLI) the shell is the user's own and
/// keeps everything but the carriers: a key handed to that one agent is not
/// handed on to whatever the user runs next. (`env -u` is in GNU and BSD
/// `env`.)
fn trailing_shell(carries: bool) -> String {
    if !carries {
        return "exec \"${SHELL:-/bin/bash}\" -l".to_string();
    }
    // Every carrier `SECRET_ENV` knows: the proxy tokens'.
    let unset: String = SECRET_ENV
        .iter()
        .filter(|k| k.starts_with(crate::services::agent_exec::CARRIER_PREFIX))
        .map(|k| format!("-u {k} "))
        .collect();
    format!("exec env {unset}\"${{SHELL:-/bin/bash}}\" -l")
}

/// The inline `<cmd> <args>` half of a command tab's tmux target, with the
/// `export`s ahead of it when the tmux has no `new-session -e`. `None` for a
/// shell tab (no command). Everything is [`shell_quote`]d, so it is the same
/// text whether it lands on the tmux argv or in a [`launcher_script`].
fn command_line(
    target_cmd: &str,
    target_args: &[String],
    env: &HashMap<String, String>,
    session_env: bool,
) -> Option<String> {
    if target_cmd.is_empty() {
        return None;
    }
    let mut line = String::new();
    if !session_env {
        for (k, v) in session_env_pairs(env) {
            line.push_str(&format!("export {}={}; ", k, shell_quote(v)));
        }
    } else if let Some(path) = tab_path(env) {
        line.push_str(&format!("export PATH={}; ", shell_quote(path)));
    }
    line.push_str(&quoted_command(target_cmd, target_args));
    Some(line)
}

/// The tab's own PATH, which `new-session -e` cannot carry: tmux gives a new
/// session's first pane the creating client's PATH over the session's (checked
/// on 3.6), and the client keeps the host's on purpose (`terminal::build_command`,
/// so a server it starts never hands the agent PATH to shell tabs). A fenced
/// agent's PATH (`agent_fence::set_agent_path`) is what leads to Tabtivity's CLI
/// installs, so it is exported on the pane's own command line instead.
fn tab_path(env: &HashMap<String, String>) -> Option<&str> {
    env.get("PATH").map(String::as_str).filter(|p| !p.is_empty())
}

/// `<cmd> <args>`, each [`shell_quote`]d.
fn quoted_command(target_cmd: &str, target_args: &[String]) -> String {
    let mut line = shell_quote(target_cmd);
    for a in target_args {
        line.push(' ');
        line.push_str(&shell_quote(a));
    }
    line
}

/// A `#!/bin/sh` script that `exec`s the command tab's command — the carrier
/// for a command line too long for the tmux argv (see [`TMUX_ARGV_LIMIT`]).
/// tmux then runs `'<script>'; exec "$SHELL" -l`, which is the inline shape
/// with the long part moved out; the script `exec`s so the command replaces
/// the script's shell exactly as it replaced nothing before. Pure: the caller
/// writes it (see [`wrap_pty_options_local`]).
pub(crate) fn launcher_script(
    target_cmd: &str,
    target_args: &[String],
    env: &HashMap<String, String>,
    session_env: bool,
) -> String {
    let mut script = String::from("#!/bin/sh\n");
    if !session_env {
        for (k, v) in session_env_pairs(env) {
            if SECRET_ENV.contains(&k) {
                continue; // carried on the tmux line instead, see `launcher_line`
            }
            script.push_str(&format!("export {k}={}\n", shell_quote(v)));
        }
    } else if let Some(path) = tab_path(env) {
        // Not carried by `-e` either way (see `tab_path`).
        script.push_str(&format!("export PATH={}\n", shell_quote(path)));
    }
    // Exports are lines of their own above, so the command itself is `exec`'d
    // as one.
    script.push_str(&format!("exec {}\n", quoted_command(target_cmd, target_args)));
    script
}

/// Env values that must never be written into a [`launcher_script`] nor onto
/// any argv: the script sits on disk for the session's lifetime (and past a
/// crash), the root console's MCP token is documented as never written to
/// disk, and `/proc/<pid>/cmdline` is readable by EVERY local user (0444, not
/// same-uid) — the tmux client that carries the argv stays attached for the
/// tab's whole life (#864).
pub(crate) const SECRET_ENV: &[&str] = &[
    crate::services::root_mcp::TOKEN_ENV,
    crate::services::root_mcp::SCHEDULE_TOKEN_ENV,
    crate::services::root_mcp::GIT_TOKEN_ENV,
    crate::services::root_mcp::HELP_TOKEN_ENV,
    crate::services::copilot_auth::TOKEN_ENV,
    // Appended, not inserted: each key keeps its `update-environment` slot.
    crate::services::root_mcp::MARKUP_TOKEN_ENV,
    // API proxy tokens (`api_proxy`), slots 8636–8637, under their app-named
    // carriers (`agent_api_keys::CARRIERS`), never the CLIs' own names: like
    // every slot here they stay set on the user's default tmux server, where
    // a later session takes each listed variable from its client or drops it
    // — so a common name (`ANTHROPIC_AUTH_TOKEN`) would cost the user's own
    // sessions theirs. `agent_exec` maps a carrier to the CLI's name just
    // before the agent runs. (Builds of this branch before the proxy carried
    // raw keys in slots 8636–8639; none of them shipped.)
    crate::services::agent_api_keys::ANTHROPIC_CARRIER,
    crate::services::agent_api_keys::GEMINI_CARRIER,
    // (A hosted server's administrator's key reaches agents through the same
    // proxy tokens since #2389; the two raw-key carrier slots that followed
    // here never shipped.)
    // The assistant's web-lane token (`Caller::Web`), slot 8638: like every
    // lane token it is a bearer on a loopback MCP port, so it rides the
    // client's environment, never a `-e` value on the world-readable argv.
    // (`WEB_URL_ENV` is a loopback URL, not a secret.)
    crate::services::root_mcp::WEB_TOKEN_ENV,
    // Append to preserve every existing update-environment slot (8639).
    crate::services::agent_api_keys::OPENAI_CARRIER,
    // The cockpit lane's token (`Caller::Cockpit`), slot 8640 — appended.
    crate::services::root_mcp::COCKPIT_TOKEN_ENV,
    // The print lane's token (`Caller::Printer`), slot 8641 — appended.
    crate::services::root_mcp::PRINT_TOKEN_ENV,
    // Claude's long-lived token under its carrier (`claude_token`), slot 8642.
    crate::services::claude_token::CARRIER,
    // The tab messages lane's token (`Caller::Tabs`), slot 8643 — appended.
    crate::services::root_mcp::TABS_TOKEN_ENV,
    // The bearer header of Claude's trace exporter (`claude_otel`), slot 8644 —
    // appended; under its carrier, so the exporter's own variable stays free.
    crate::services::claude_otel::CARRIER,
    // The proxy tokens of OpenCode's custom endpoint slots 1–8
    // (`agent_api_keys::CUSTOM_CARRIER`), slots 8645–8652 — appended.
    crate::services::agent_api_keys::CUSTOM_CARRIER[0],
    crate::services::agent_api_keys::CUSTOM_CARRIER[1],
    crate::services::agent_api_keys::CUSTOM_CARRIER[2],
    crate::services::agent_api_keys::CUSTOM_CARRIER[3],
    crate::services::agent_api_keys::CUSTOM_CARRIER[4],
    crate::services::agent_api_keys::CUSTOM_CARRIER[5],
    crate::services::agent_api_keys::CUSTOM_CARRIER[6],
    crate::services::agent_api_keys::CUSTOM_CARRIER[7],
    // The relay token of a tab on a runtime on a connected machine
    // (`api_proxy` runtime route, Codex/OpenCode/vibe), slot 8653 — appended.
    crate::services::api_proxy::RUNTIME_TOKEN_CARRIER,
];

/// First `update-environment` array slot Tabtivity claims for [`SECRET_ENV`] (one
/// slot per key, fixed, so every tab re-sets the same entries instead of growing
/// the list). Far above tmux's defaults (0–8) and any hand-written list.
const SECRET_UPDATE_ENV_SLOT: usize = 8630;

/// The tmux command line that runs a launcher `path`. With `-e` the session env
/// carries every variable (the [`SECRET_ENV`] ones via `update-environment`, see
/// [`local_tmux_args_for`]); without it the script exports them, except the
/// [`SECRET_ENV`] ones, which ride on this line as an `env` prefix — never on
/// disk, and the line stays a few hundred bytes.
///
/// Known limit, on tmux < 3.2 only: this line (and the inline `export`s of
/// [`command_line`] when the argv is short enough to skip the script) is on the
/// tmux client's argv and is what tmux hands to `sh -c`, so for the tab's
/// lifetime the secrets are in those processes' argv — and `/proc/<pid>/cmdline`
/// is readable by every local user, not only this uid (#864). Keeping them off
/// the disk was the point; the ≥ 3.2 path keeps them off argv as well, by
/// letting tmux copy them from the client's *environment* (0400).
fn launcher_line(path: &str, env: &HashMap<String, String>, session_env: bool) -> String {
    let quoted = shell_quote(path);
    if session_env {
        return quoted;
    }
    let secrets: Vec<String> = session_env_pairs(env)
        .into_iter()
        .filter(|(k, _)| SECRET_ENV.contains(k))
        .map(|(k, v)| format!("{k}={}", shell_quote(v)))
        .collect();
    if secrets.is_empty() {
        quoted
    } else {
        format!("env {} {quoted}", secrets.join(" "))
    }
}

/// [`local_tmux_args_with`] with the command half already rendered: `line` is
/// what tmux runs before the trailing login shell, or `None` for a shell tab.
#[cfg(test)]
fn local_tmux_args_for(
    session: &str,
    line: Option<&str>,
    env: &HashMap<String, String>,
    session_env: bool,
    fenced: bool,
) -> Vec<String> {
    local_tmux_args_on_end(session, line, env, session_env, fenced, false, socket_args())
}

/// [`local_tmux_args_for`] on the tmux server `socket` names ([`socket_args`]).
#[cfg(test)]
fn local_tmux_args_on(
    session: &str,
    line: Option<&str>,
    env: &HashMap<String, String>,
    session_env: bool,
    fenced: bool,
    socket: Vec<String>,
) -> Vec<String> {
    local_tmux_args_on_end(session, line, env, session_env, fenced, false, socket)
}

/// The one builder: `ends` drops the trailing login shell, so the pane (and
/// its session) ends with the command. Only an assistant chat sets it: its
/// fence is the whole guarantee, and a login shell after the CLI exits would
/// be an unfenced host shell that the chat's composer (or a phone) types into.
fn local_tmux_args_on_end(
    session: &str,
    line: Option<&str>,
    env: &HashMap<String, String>,
    session_env: bool,
    fenced: bool,
    ends: bool,
    socket: Vec<String>,
) -> Vec<String> {
    let pairs = session_env_pairs(env);
    let mut args: Vec<String> = socket;
    args.extend([
        // UTF-8 whatever the locale: the client draws on the app's own xterm,
        // which is always UTF-8, and without a UTF-8 `LANG` (an app started
        // from Finder, `LANG=C` on Linux) tmux prints `_` for `✓` and `ü`.
        "-u".into(),
        "set-option".into(),
        "-g".into(),
        "history-limit".into(),
        TMUX_HISTORY_LINES.to_string(),
        ";".into(),
    ]);
    if session_env {
        // #864: a secret never rides `-e KEY=VALUE` — this client's argv is
        // world-readable for the tab's life. It is in the client's environment
        // instead (`build_command` puts `opts.env` there), and a key listed in the
        // global `update-environment` is copied from the creating (or attaching)
        // client's environment into the session's. A key the tab lacks is marked
        // removed, so a tab never inherits the token of the tab that started the
        // server. Fixed slots: idempotent, and the user's own entries are kept
        // — every name here is Tabtivity's own (a token, or a key's app-named
        // carrier), never a CLI's variable the user's own sessions could lose.
        for (i, key) in SECRET_ENV.iter().enumerate() {
            args.extend([
                "set-option".into(),
                "-g".into(),
                format!("update-environment[{}]", SECRET_UPDATE_ENV_SLOT + i),
                key.to_string(),
                ";".into(),
            ]);
        }
    }
    for name in stale_global_env() {
        args.extend(["set-environment".into(), "-g".into(), "-u".into(), name, ";".into()]);
    }
    args.push("new-session".into());
    args.push("-A".into());
    if session_env {
        for (k, v) in pairs.iter().filter(|(k, _)| !SECRET_ENV.contains(k)) {
            args.push("-e".into());
            // One argv item, so no quoting: a value with spaces, quotes or `;`
            // reaches tmux exactly as written.
            args.push(format!("{k}={v}"));
        }
    }
    args.push("-s".into());
    args.push(session.to_string());
    if let Some(line) = line {
        // One positional arg = the command line tmux runs via `sh -c`. Keeping a
        // login shell after it is what makes a finished run reattachable — for an
        // unfenced command. A fenced one ends with the pane (`remain-on-exit`
        // below keeps it visible, reattachable and dead): the shell that would
        // follow is outside the fence.
        if ends || fenced {
            args.push(line.to_string());
        } else {
            args.push(format!(
                "{line}; {}",
                trailing_shell(crate::services::agent_exec::has_carriers(env))
            ));
        }
    }
    // The first of the session options (standalone ';' tokens split argv): a
    // fenced command's pane stays when the command exits — shown dead, no input
    // taken, ended by the desktop's Restart / Open a shell here or a close.
    if fenced && line.is_some() && !ends {
        for tok in [";", "set-window-option", "-t", session, "remain-on-exit", "on"] {
            args.push(tok.to_string());
        }
    }
    for tok in [
        ";",
        "set-option",
        "-t",
        session,
        "status",
        "off",
        ";",
        "set-option",
        "-t",
        session,
        "mouse",
        "on",
        ";",
        "set-window-option",
        "-t",
        session,
        "window-size",
        window_size_policy(session_env),
        // A CLI that sees `$TMUX` wraps its OSC 52 copy in tmux's passthrough
        // (`ESC P tmux; …`), which tmux drops unless this is on — Mistral
        // Vibe's "copy this URL (press c)" then copied nothing. Passthrough
        // hands the pane's sequence to the pane's own xterm, where OSC 52 is
        // still focus-gated and sanitized (`decodeOsc52Clipboard`). A window
        // option on this session only: the tmux server is the user's own.
        // `-q`: a tmux older than 3.3 has no such option, and an error here
        // must not cut the chain short.
        ";",
        "set-window-option",
        "-q",
        "-t",
        session,
        "allow-passthrough",
        "on",
        // No prefix key on a Tabtivity session: nothing of Tabtivity's binds it,
        // and without one a phone's raw keystrokes reach the pane only, never
        // tmux's own command line (`docs/context/root_console.md`).
        ";",
        "set-option",
        "-t",
        session,
        "prefix",
        "None",
    ] {
        args.push(tok.to_string());
    }
    args
}

/// The `window-size` a Tabtivity session's window gets: `latest` — the size of
/// the client that most recently typed, resized or attached — from tmux 3.2
/// (it exists since 3.1; 3.2 is the floor the probe here already knows), else
/// `largest`.
///
/// Every client of a session holds its own PTY with its own size (the desktop
/// window, each browser page — TODO #2347 — and the phone's bridge), but the
/// program in the pane sees one size per window, so the option decides whose.
/// `largest` gave the widest client a fit and panned every smaller one across
/// a window wider than its screen (a narrow browser page saw a cut-off slice);
/// `smallest` padded every larger one, and with the phone — which adopts the
/// window's geometry (`pty_bridge::window_size`) — it could never grow again;
/// `aggressive-resize` only weighs the clients *looking at* a window, which
/// all of these always are. `latest` gives the client in use an exact fit and
/// lets the others pan or pad until they are used, and with the phone it
/// changes nothing: the phone resizes only to the window's own size. One
/// client (the desktop alone) gets its own size under any of them.
pub fn window_size_policy(session_env: bool) -> &'static str {
    if session_env {
        "latest"
    } else {
        "largest"
    }
}

/// The `tmux` argv (the PTY's `cmd` is `tmux`) that attaches one more client
/// to the existing local session `session`, and never creates one: a server
/// client's own view of a tab another client runs (TODO #2347,
/// `terminal::join_tab`). `-u` as the phone's bridge has it: the sidecar is a
/// headless service with no guaranteed UTF-8 locale. `=` matches the name
/// exactly.
pub fn attach_argv(session: &str) -> Vec<String> {
    let mut args = socket_args();
    args.extend(["-u".into(), "attach-session".into(), "-t".into(), format!("={session}")]);
    args
}

/// `tmux kill-session -t =<session>` argv, for the explicit-close / Sessions-view
/// kill of a local persistent tab. `|| true` is unnecessary here (a missing
/// session just exits non-zero, which the fire-and-forget caller ignores). `=`
/// makes the match exact: an exited `train` must not prefix-match `train-2`.
pub fn local_tmux_kill_args(session: &str) -> Vec<String> {
    vec!["kill-session".into(), "-t".into(), format!("={session}")]
}

/// `tmux capture-pane -p -J -t =<session>:` argv: the session's visible screen
/// as plain lines, for reading an agent's status line off the live pane. A
/// hidden desktop pane's xterm stops receiving output, so its buffer is a stale
/// screen; tmux always holds the current one. `-J` joins the rows tmux wrapped
/// into the lines the agent printed — the lines the phone's reader parses
/// (`readableScreen` joins xterm's wrapped rows), so on a narrow pane a footer
/// wrapped over several rows reads as one line on both sides and the tab tag
/// names the model the phone's chip does. `=` makes the match exact — a
/// missing session fails instead of prefix-matching a sibling's.
pub fn local_tmux_screen_args(session: &str) -> Vec<String> {
    vec![
        "-u".into(),
        "capture-pane".into(),
        "-p".into(),
        "-J".into(),
        "-t".into(),
        format!("={session}:"),
    ]
}

/// `tmux display-message -p -t =<session>: #{pane_dead}` argv: `1` once the
/// session's pane has ended and `remain-on-exit` keeps it (a fenced agent that
/// quit, `local_tmux_args_on_end`), else `0`.
pub fn local_tmux_pane_dead_args(session: &str) -> Vec<String> {
    vec![
        "display-message".into(),
        "-p".into(),
        "-t".into(),
        format!("={session}:"),
        "#{pane_dead}".into(),
    ]
}

/// Whether a `display-message` answer to [`local_tmux_pane_dead_args`] says dead.
pub fn pane_dead_answer(stdout: &str) -> bool {
    stdout.trim() == "1"
}

/// `tmux rename-session -t =<old> <new>` argv; `=` matches `old` exactly.
pub fn local_tmux_rename_args(old: &str, new: &str) -> Vec<String> {
    vec![
        "rename-session".into(),
        "-t".into(),
        format!("={old}"),
        new.to_string(),
    ]
}

/// `tmux ls -F …` argv for listing local sessions (same format the remote path
/// parses via `ssh_exec::parse_tmux_ls`).
pub fn local_tmux_ls_args() -> Vec<String> {
    vec![
        "ls".into(),
        "-F".into(),
        "#{session_name}\t#{session_windows}\t#{session_created}\t#{session_attached}\t#{session_activity}\t#{pane_current_command}\t#{pane_current_path}".into(),
    ]
}

/// `tmux ls -F …` argv listing every session with the MCP stamp it was created
/// with (`root_mcp_mark::OPTION`; empty for a session with none) — one call
/// answers every tab of a restore ([`parse_mcp_marks`]).
pub fn mcp_marks_ls_args() -> Vec<String> {
    vec![
        "ls".into(),
        "-F".into(),
        format!("#{{session_name}}\t#{{{}}}", crate::services::root_mcp::root_mcp_mark::OPTION),
    ]
}

/// A [`mcp_marks_ls_args`] answer: each session with its raw stamp, `None`
/// when it has none. A line without the tab (or with no name) is skipped.
pub fn parse_mcp_marks(stdout: &str) -> Vec<(String, Option<String>)> {
    stdout
        .lines()
        .filter_map(|line| {
            let (name, value) = line.split_once('\t')?;
            let value = value.trim();
            (!name.is_empty()).then(|| (name.to_string(), (!value.is_empty()).then(|| value.to_string())))
        })
        .collect()
}

/// The argv tail that stamps a freshly created `session` with `mark`
/// (`PtyOptions::mcp_mark`): one more command of the same tmux invocation.
///
/// `-o` sets the option only where it is unset, so it rides a create alone:
/// `new-session -A` attaches instead when the session appeared after the
/// listing that judged it absent (the Mobile host created it inside the 3 s
/// cache, or two spawns of one id raced), and an attach must never overwrite
/// the stamp of the grant its agent really holds. `-q` keeps that refusal
/// silent and successful: an error would end tmux's command chain there, show
/// on the attached client and fail a detached spawn's exit status.
fn mcp_mark_args(session: &str, mark: &str) -> Vec<String> {
    [";", "set-option", "-q", "-o", "-t", session, crate::services::root_mcp::root_mcp_mark::OPTION, mark]
        .into_iter()
        .map(str::to_string)
        .collect()
}

/// `set-option -t =<session>: <option> <mark>`: overwrite a live session's
/// stamp (a revival renews it with this run's nonce, `root_mcp_reattach`).
/// The exact target, never a prefix match onto another session.
pub fn mcp_restamp_args(session: &str, mark: &str) -> Vec<String> {
    vec![
        "set-option".to_string(),
        "-t".to_string(),
        format!("={session}:"),
        crate::services::root_mcp::root_mcp_mark::OPTION.to_string(),
        mark.to_string(),
    ]
}

/// Rewrite `opts` to spawn the tab inside a **local** tmux session when it carries
/// a `tmux_session` name and tmux is available. No-op otherwise (no name, or no
/// tmux — including all of Windows), leaving the tab to spawn exactly as before.
///
/// Only the resolved local command is rewritten. `cwd` is left for
/// `build_command` to apply to the `tmux` client, which a freshly-created session
/// does take its start directory from; `env` is **also** written into the session
/// explicitly, because that half is *not* inherited from the client (see
/// [`local_tmux_args`]). Callers must ensure this runs only for a **local** spawn
/// (not an `ssh`/`docker`-wrapped one) — see `commands::terminal::pty_spawn`, which
/// runs it last, after the session/fence rewrites have put their variables in
/// `opts.env`.
pub fn wrap_pty_options_local(opts: &mut PtyOptions) {
    if !tmux_available() {
        return;
    }
    let Some(session) = opts.tmux_session.clone() else {
        return;
    };
    let args = local_tmux_argv(&session, opts, false);
    opts.cmd = "tmux".to_string();
    opts.args = args;
    opts.mux_wrapped = true;
}

/// The `tmux` argv that starts (or, with `-A`, re-attaches) `session` running
/// `opts`'s command: [`wrap_pty_options_local`]'s argv, and with `detached`
/// the same with `-d` right after `-A` — a session started by no terminal
/// (the Mobile sidecar's headless spawn, [`spawn_detached_with`]), which the
/// window later attaches to through the ordinary wrap. Past
/// [`TMUX_ARGV_BUDGET`] the command moves into a [`launcher_script`] either
/// way.
pub fn local_tmux_argv(session: &str, opts: &PtyOptions, detached: bool) -> Vec<String> {
    let session_env = tmux_supports_session_env();
    // An assistant chat's or a helper's pane ends with its CLI: no unfenced
    // login shell after.
    let ends = opts.assistant.is_some() || crate::services::tab_helpers::session::is_pty_id(&opts.id);
    let mut args = local_tmux_args_with_end(session, &opts.cmd, &opts.args, &opts.env, session_env, ends);
    if !opts.cmd.is_empty() && argv_bytes(&args) > TMUX_ARGV_BUDGET {
        // Past the client's message limit, tmux would exit with `command too
        // long` and the tab with `[process exited]`. Move the command into a
        // script and hand tmux its path instead.
        let script = launcher_script(&opts.cmd, &opts.args, &opts.env, session_env);
        match write_launcher(session, &script) {
            Ok(path) => {
                let line = launcher_line(&path.to_string_lossy(), &opts.env, session_env);
                args = local_tmux_args_on_end(
                    session,
                    Some(&line),
                    &opts.env,
                    session_env,
                    is_fence(&opts.cmd, &opts.env),
                    ends,
                    socket_args(),
                );
            }
            Err(e) => {
                // Leave the long argv in place: tmux's own error is the honest
                // report, and the tab shows it.
                eprintln!("tmux_local: could not write launcher for '{session}': {e}");
            }
        }
    }
    // A session this launch creates is stamped with the MCP grant it was
    // given; `prepare` sets the mark only when the session did not exist, so
    // an attach never rewrites it.
    if let Some(mark) = opts.mcp_mark.as_deref() {
        args.extend(mcp_mark_args(session, mark));
    }
    if detached {
        detach(&mut args, opts.cols, opts.rows);
    }
    args
}

/// `-d` right after `new-session -A`: the session is created without
/// attaching the calling client. A no-op on an argv that already has it.
/// With no client, tmux gives the window its `default-size` (80×24), and the
/// phone adopts the window's geometry (`pty_bridge::window_size`) — so a
/// detached session also gets `-x cols -y rows`, or an agent's long footer
/// (Claude's status line with the model in it) is cut at 80 columns.
fn detach(args: &mut Vec<String>, cols: u16, rows: u16) {
    if let Some(at) = args.iter().position(|a| a == "-A") {
        if args.get(at + 1).map(String::as_str) != Some("-d") {
            args.insert(at + 1, "-d".into());
        }
        if cols > 0 && rows > 0 && !args.iter().any(|a| a == "-x") {
            let size = ["-x".to_string(), cols.to_string(), "-y".to_string(), rows.to_string()];
            args.splice(at + 2..at + 2, size);
        }
    }
}

/// Whether `opts` is already the tmux client's launch — what
/// [`wrap_pty_options_local`] (and so `launch_prep::prepare`) leaves behind,
/// marked explicitly (`PtyOptions::mux_wrapped`), never guessed from `cmd`.
fn is_tmux_wrapped(opts: &PtyOptions) -> bool {
    opts.mux_wrapped
}

/// The argv [`spawn_detached_with`] hands the tmux client for `session`.
/// A launch that `launch_prep::prepare` wrapped already carries the full
/// `new-session -A … '<fenced command>; exec "$SHELL" -l'` argv, so only
/// `-d` is added — wrapping it a second time put a `tmux new-session -A`
/// *inside* the session, which refused to nest ("unset $TMUX to force")
/// and left the pane on the trailing login shell instead of the agent. An
/// unwrapped launch is wrapped here, detached.
pub fn detached_argv(session: &str, opts: &PtyOptions) -> Vec<String> {
    if is_tmux_wrapped(opts) {
        let mut args = opts.args.clone();
        detach(&mut args, opts.cols, opts.rows);
        args
    } else {
        local_tmux_argv(session, opts, true)
    }
}

/// Whether the tab variable `key` goes into the environment of the tmux
/// *client*. A server that client starts keeps its environment as the global
/// one, which every later session of any tab inherits: a fenced tab's
/// `AGENT_FENCE` there made the shim of a later shell tab run a typed CLI
/// unfenced, and its `HOME` (Seatbelt) made tmux read `.tmux.conf` out of a
/// folder the agent writes. So only what `update-environment` copies from the
/// client goes there; the rest rides `new-session -e`. PATH stays the host's:
/// the pane gets the tab's exported on its command line ([`tab_path`]). A tmux
/// without `-e` still needs the others for a shell tab.
pub(crate) fn client_takes(key: &str) -> bool {
    #[cfg(unix)]
    return SECRET_ENV.contains(&key) || (!matches!(key, "PATH" | "HOME") && !tmux_supports_session_env());
    #[cfg(not(unix))]
    return key != "PATH";
}

/// What an earlier build's client left in the global environment of a server
/// that is still running (the user's own sessions keep it up): the variables
/// that decide whether a typed CLI is fenced, and where a hook records.
fn stale_global_env() -> Vec<String> {
    [
        crate::app_env!("AGENT_FENCE"),
        crate::app_env!("HOST_SESSION"),
        crate::services::agent_shim::UNFENCED_ENV,
        crate::services::hook_shell::LIVE_SLICE_ENV,
    ]
    .iter()
    .flat_map(|name| {
        let bare = name.strip_prefix(crate::brand::ENV_PREFIX).unwrap_or(name);
        std::iter::once(name.to_string()).chain(crate::brand::PAIR.legacy_env_name(bare))
    })
    .collect()
}

/// Start `opts`'s command in a **detached** local tmux session named by
/// `opts.tmux_session`, with no PTY and no window (headless owner plan, H1b:
/// the sidecar's spawn). The client gets what the PTY's `build_command` gives
/// one — the tab's `cwd`, `TERM`, `COLORTERM`, Tabtivity's PATH, then what
/// [`client_takes`] of `opts.env` — so the session's environment is what an attached spawn's would be; the
/// per-tab secrets reach the session through the client environment and
/// `update-environment`, never the argv (#864). `socket` names a private tmux
/// server (`-L`), for tests only: production passes `None` and shares the
/// default server with the window's spawns. `opts` must already be prepared
/// (`launch_prep::prepare`), which tmux-wraps it; the argv is then used as
/// is plus `-d` ([`detached_argv`]), never wrapped a second time.
#[cfg(unix)]
pub fn spawn_detached_with(opts: &PtyOptions, socket: Option<&str>) -> Result<(), String> {
    let Some(session) = opts.tmux_session.as_deref() else {
        return Err(format!("terminal: tab '{}' has no tmux session to start", opts.id));
    };
    if !tmux_available() {
        return Err("terminal: tmux is not installed".to_string());
    }
    let args = detached_argv(session, opts);
    let mut cmd = crate::paths::command_no_window("tmux");
    match socket {
        Some(socket) => {
            cmd.args(["-L", socket, "-f", "/dev/null"]);
        }
        None => {
            cmd.args(socket_args());
        }
    }
    cmd.args(&args);
    if !opts.cwd.is_empty() {
        cmd.current_dir(&opts.cwd);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if let Some(path) = crate::paths::effective_path() {
        cmd.env("PATH", path);
    }
    for (k, v) in &opts.env {
        if client_takes(k) {
            cmd.env(k, v);
        }
    }
    cmd.stdin(std::process::Stdio::null());
    let out = cmd
        .output()
        .map_err(|e| format!("terminal: could not run tmux for '{session}': {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(format!("terminal: tmux refused to start '{session}': {err}"))
    }
}

/// Where a session's [`launcher_script`] lives:
/// `<state_dir>/tmux-launch/<session>.sh`. Keyed by the session name so a
/// respawn of the same tab overwrites its own script, and sanitized like the
/// other state-dir keys so a session name never becomes a path.
fn launcher_path(session: &str) -> std::path::PathBuf {
    crate::storage::state_dir()
        .join("tmux-launch")
        .join(format!("{}.sh", crate::storage::project_key(session)))
}

/// Write `script` as the session's launcher, executable by its owner only.
fn write_launcher(session: &str, script: &str) -> std::io::Result<std::path::PathBuf> {
    write_launcher_at(launcher_path(session), script)
}

fn write_launcher_at(path: std::path::PathBuf, script: &str) -> std::io::Result<std::path::PathBuf> {
    crate::storage::write_private_atomic_mode(&path, script.as_bytes(), 0o700).map_err(std::io::Error::other)?;
    Ok(path)
}

/// Drop a session's launcher once the session is gone. The script only
/// matters while `new-session -A` might still *create* the session; a
/// respawn writes a fresh one, so nothing is lost by removing it early.
pub fn remove_launcher(session: &str) {
    let _ = std::fs::remove_file(launcher_path(session));
}

/// The text of a session's launcher script, if one is still on disk: where a
/// tmux without `new-session -e` keeps the session's plain environment.
pub(crate) fn launcher_text(session: &str) -> Option<String> {
    std::fs::read_to_string(launcher_path(session)).ok()
}

#[cfg(test)]
mod tests;
