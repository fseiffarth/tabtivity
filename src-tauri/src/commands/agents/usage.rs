//! Usage panel (the phone's agent status sheet): what a CLI says about its own
//! usage, whether Antigravity's login still works, and the CLI overview.

use super::{
    antigravity_has_login_command, antigravity_reads_usage_json, find_spec, find_spec_by_id_or_bin, into_probe_fence,
    resolve_spec_path, warmup_dir, AgentSpec,
};

/// What one agent CLI says about its own usage, plus enough identity for a
/// caller to render the answer *and* the refusals.
///
/// Not a `Result`: every branch here — unknown agent, no usage recipe, not
/// installed, CLI complained — is a thing the reader should see named, next to
/// the label of the agent it is about. Collapsing them into an error string
/// would leave the sheet with nothing to title itself with.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsageReport {
    /// Registry id the report is about (`claude`), as resolved from whatever
    /// the caller named the agent.
    pub agent: String,
    /// Display label (`Claude Code`), or the caller's own string for an agent
    /// the registry does not know.
    pub label: String,
    /// False when this CLI has no readable usage panel at all — the sheet says
    /// so rather than showing an empty one.
    pub supported: bool,
    /// The panel exactly as the CLI printed it. Parsed by the reader.
    pub raw: Option<String>,
    /// Why there is no panel, in the CLI's own words where it had any. For the
    /// desktop's own sheet; the phone is given `code` instead, because a CLI's
    /// stderr routinely names paths on this machine.
    pub error: Option<String>,
    /// The same reason as one fixed code: `unknown_agent`, `no_usage_readout`,
    /// `signed_out`, `cli_not_installed`, `cli_failed`, `cli_timeout`, `cli_error`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// True when this answer came from the short-lived cache rather than from a
    /// fresh run, so a reader can tell a stale figure from a live one.
    pub cached: bool,
    /// Unix milliseconds of the successful read, preserved across cache hits.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub read_at: Option<u64>,
}

impl AgentUsageReport {
    fn refused(agent: &str, label: &str, supported: bool, code: &str, error: String) -> Self {
        Self {
            agent: agent.to_string(),
            label: label.to_string(),
            supported,
            raw: None,
            error: Some(error),
            code: Some(code.to_string()),
            cached: false,
            read_at: None,
        }
    }

    fn failed_read(agent: &str, label: &str, code: &str, error: String) -> Self {
        let mut report = Self::refused(agent, label, true, code, error);
        report.raw = crate::services::agent_usage::last_reading(agent);
        report.cached = report.raw.is_some();
        report.read_at = crate::services::agent_usage::read_at(agent);
        report
    }
}

/// Why Antigravity's quota is not read at all: its `agy` is older than the
/// release whose `usage --json` is trustworthy (`no_usage_readout`, the CLI
/// cannot say), or no login is stored (`signed_out`, nothing is spawned).
/// `None` when it may be asked. A pure function of the two facts so the gate is
/// testable without a CLI.
pub(super) fn antigravity_usage_refusal(
    spec: &AgentSpec,
    version_ok: bool,
    login_stored: bool,
) -> Option<AgentUsageReport> {
    if !version_ok {
        return Some(AgentUsageReport::refused(
            spec.id,
            spec.label,
            false,
            "no_usage_readout",
            format!("{} reports its quota from version 1.5.29 on", spec.label),
        ));
    }
    if !login_stored {
        return Some(AgentUsageReport::refused(
            spec.id,
            spec.label,
            true,
            "signed_out",
            crate::services::agent_usage::SIGNED_OUT_MESSAGE.to_string(),
        ));
    }
    None
}

/// Read account usage through the CLI: Claude print mode, Codex account RPC or
/// Antigravity's `usage --json` (1.5.29 and later, a stored login only).
///
/// Free in every sense that matters: the run is client-side (Claude's envelope
/// comes back with `num_turns: 0` and zero tokens), it needs no tab, no PTY and
/// no project, and a successful read is cached for `CACHE_TTL` so reopening the
/// sheet does not spawn anything. `refresh` skips the cache — that is what the
/// sheet's own refresh means.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_usage(agent: String, refresh: Option<bool>) -> AgentUsageReport {
    use crate::services::agent_usage as usage;

    let Some(spec) = find_spec_by_id_or_bin(&agent) else {
        return AgentUsageReport::refused(&agent, &agent, false, "unknown_agent", format!("unknown agent: {agent}"));
    };
    let Some(argv) = usage::usage_argv(spec.id) else {
        return AgentUsageReport::refused(
            spec.id,
            spec.label,
            false,
            "no_usage_readout",
            format!("{} has no usage readout that can be read without a tab", spec.label),
        );
    };
    if spec.id == "antigravity" {
        // Before the cache and the spawn: a stored reading must not outlive the
        // login, and a signed-out CLI is never started to be told so.
        let version_ok = antigravity_reads_usage_json();
        let login_stored = app_core::rt::spawn_blocking(|| {
            crate::services::agent_auth::signed_in_in(&crate::storage::state_dir(), "antigravity")
        })
        .await
        .unwrap_or(false);
        if let Some(refusal) = antigravity_usage_refusal(spec, version_ok, login_stored) {
            return refusal;
        }
    }
    let _read = usage::read_lock(spec.id).await;
    // A refresh still consults the cache, at a much shorter window: it means
    // "ask the CLI again", not "spawn one process per tap".
    let window = if refresh.unwrap_or(false) {
        usage::REFRESH_FLOOR
    } else {
        usage::CACHE_TTL
    };
    if let Some(raw) = usage::cached_within(spec.id, window) {
        return AgentUsageReport {
            agent: spec.id.to_string(),
            label: spec.label.to_string(),
            supported: true,
            raw: Some(raw),
            error: None,
            code: None,
            cached: true,
            read_at: usage::read_at(spec.id),
        };
    }
    if let Some(error) = usage::recent_failure(spec.id) {
        if error == usage::SIGNED_OUT_MESSAGE {
            return AgentUsageReport::refused(spec.id, spec.label, true, "signed_out", error);
        }
        return AgentUsageReport::failed_read(spec.id, spec.label, "cli_error", error);
    }
    let Some(path) = resolve_spec_path(spec) else {
        return AgentUsageReport::refused(
            spec.id,
            spec.label,
            true,
            "cli_not_installed",
            format!("{} is not installed", spec.label),
        );
    };
    // The state dir, not a project: a usage window is per account, and running
    // in a project folder would put a CLI's first-run trust prompt in the way of
    // a question that has nothing to do with that folder.
    let cwd = match warmup_dir() {
        Ok(dir) => dir,
        Err(error) => return AgentUsageReport::refused(spec.id, spec.label, true, "cli_failed", error),
    };

    // The same probe home the version probes and the warm-up run in, so the
    // usage windows come from the login the plan row is read from.
    let mut std_cmd = crate::paths::command_no_window(&path);
    std_cmd.args(&argv).current_dir(&cwd);
    let std_cmd = match into_probe_fence(std_cmd, spec, &cwd).await {
        Ok(cmd) => cmd,
        Err(error) => return AgentUsageReport::refused(spec.id, spec.label, true, "cli_failed", error),
    };
    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        // Its own process group, for the reason the warm-up spawn gives: a
        // Ctrl+C in Tabtivity's launcher shell must not be what reaches this first.
        cmd.process_group(0);
    }
    if spec.id == "codex" {
        return match usage::read_codex_limits(&mut cmd).await {
            Ok(raw) => {
                usage::remember(spec.id, &raw);
                AgentUsageReport {
                    agent: spec.id.to_string(), label: spec.label.to_string(), supported: true,
                    raw: Some(raw), error: None, code: None, cached: false,
                    read_at: usage::read_at(spec.id),
                }
            }
            Err(error) => {
                usage::remember_failure(spec.id, &error);
                AgentUsageReport::failed_read(spec.id, spec.label, "cli_error", error)
            }
        };
    }
    let output = match tokio::time::timeout(usage::USAGE_TIMEOUT, async {
        cmd.spawn()
            .map_err(|e| format!("cannot start {}: {e}", path.display()))?
            .wait_with_output()
            .await
            .map_err(|e| format!("{} did not run: {e}", spec.label))
    })
    .await
    {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return AgentUsageReport::refused(spec.id, spec.label, true, "cli_failed", error),
        // `kill_on_drop` reaps the child as the future is dropped here.
        Err(_) => {
            return AgentUsageReport::refused(
                spec.id,
                spec.label,
                true,
                "cli_timeout",
                format!(
                    "{} did not answer within {}s",
                    spec.label,
                    usage::USAGE_TIMEOUT.as_secs()
                ),
            )
        }
    };
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if spec.id == "antigravity" {
        return match usage::antigravity_outcome(&stdout, &stderr, output.status.code()) {
            Ok(raw) => {
                usage::remember(spec.id, &raw);
                AgentUsageReport {
                    agent: spec.id.to_string(), label: spec.label.to_string(), supported: true,
                    raw: Some(raw), error: None, code: None, cached: false,
                    read_at: usage::read_at(spec.id),
                }
            }
            Err((code, error)) => {
                use crate::services::antigravity_login as login;
                let (code, error) = if code == "signed_out" {
                    // Asked anew: a kept answer may predate an expiry.
                    login::forget();
                    login::usage_failure(code, error, antigravity_login_check().await)
                } else {
                    (code, error)
                };
                // Remembered for the refresh floor, so a polling view does not
                // start the CLI again on every tick.
                usage::remember_failure(spec.id, &error);
                if code == "signed_out" {
                    AgentUsageReport::refused(spec.id, spec.label, true, code, error)
                } else {
                    AgentUsageReport::failed_read(spec.id, spec.label, code, error)
                }
            }
        };
    }
    match usage::report_text(&stdout, &stderr, output.status.code()) {
        Ok(raw) => {
            usage::remember(spec.id, &raw);
            AgentUsageReport {
                agent: spec.id.to_string(),
                label: spec.label.to_string(),
                supported: true,
                raw: Some(raw),
                error: None,
                code: None,
                cached: false,
                read_at: usage::read_at(spec.id),
            }
        }
        Err(error) => AgentUsageReport::failed_read(spec.id, spec.label, "cli_error", error),
    }
}

/// Ask Antigravity whether its stored login still works
/// (`agy login --status`, [`antigravity_login`](crate::services::antigravity_login)).
/// `Unknown` — never spawned — when no login is stored or the host `agy` is
/// older than 1.5.28; otherwise the CLI's answer, in the probe fence, with a
/// timeout, one at a time and cached against the stored login file.
async fn antigravity_login_check() -> crate::services::antigravity_login::LoginCheck {
    use crate::services::antigravity_login as login;
    if !antigravity_has_login_command() {
        return login::LoginCheck::Unknown;
    }
    let fingerprint = app_core::rt::spawn_blocking(|| login::fingerprint_in(&crate::storage::state_dir()))
        .await
        .ok()
        .flatten();
    let Some(fingerprint) = fingerprint else {
        return login::LoginCheck::Unknown;
    };
    let _read = login::read_lock().await;
    if let Some(kept) = login::remembered(&fingerprint) {
        return kept;
    }
    let Some(spec) = find_spec(login::AGENT_ID) else {
        return login::LoginCheck::Unknown;
    };
    let Some(path) = resolve_spec_path(spec) else {
        return login::LoginCheck::Unknown;
    };
    let Ok(cwd) = warmup_dir() else {
        return login::LoginCheck::Unknown;
    };
    let mut std_cmd = crate::paths::command_no_window(&path);
    std_cmd.args(login::STATUS_ARGV).current_dir(&cwd);
    let Ok(std_cmd) = into_probe_fence(std_cmd, spec, &cwd).await else {
        return login::LoginCheck::Unknown;
    };
    let mut cmd = tokio::process::Command::from(std_cmd);
    // stderr only tells a signed-out exit 1 from a check that could not be made.
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    let output = tokio::time::timeout(login::CHECK_TIMEOUT, async { cmd.spawn().ok()?.wait_with_output().await.ok() })
        .await
        .ok()
        .flatten();
    let check = output.map_or(login::LoginCheck::Unknown, |run| {
        login::from_run(run.status.code(), &String::from_utf8_lossy(&run.stderr))
    });
    login::remember(&fingerprint, check);
    check
}

/// An Antigravity login the CLI says is signed out reads "Signed out": the
/// file outlives an expiry. Any other answer leaves the row as the store has it.
pub(super) async fn refine_antigravity_login(logins: &mut [crate::services::agent_auth::LoginStatus]) {
    use crate::services::antigravity_login as login;
    if !logins.iter().any(|l| l.id == login::AGENT_ID && l.signed_in) {
        return;
    }
    let check = antigravity_login_check().await;
    for row in logins.iter_mut().filter(|l| l.id == login::AGENT_ID) {
        row.signed_in = login::refine(row.signed_in, check);
    }
}

/// The CLIs whose `agent_usage` panel the overview adds to their row.
const OVERVIEW_USAGE_CLIS: [&str; 2] = ["claude", "antigravity"];

/// The CLI overview (`services::cli_overview`): per CLI in use, its plan,
/// account and usage windows — the side panel's CLIs view and the phone's
/// CLIs section. Claude's and Antigravity's windows are their `agent_usage`
/// panels, each read only when that CLI is signed in, both at once; `refresh`
/// is those reads' (still floored). A CLI that cannot say (`no_usage_readout`,
/// an `agy` older than 1.5.29) gets no panel, which the views word as "no usage
/// figures" rather than as a failed read.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_overview(refresh: Option<bool>) -> Vec<crate::services::cli_overview::CliOverviewRow> {
    let mut logins = app_core::rt::spawn_blocking(crate::services::agent_auth::status)
        .await
        .unwrap_or_default();
    refine_antigravity_login(&mut logins).await;
    let mut rows = app_core::rt::spawn_blocking(move || {
        crate::services::cli_overview::rows_in(&crate::storage::state_dir(), &logins)
    })
    .await
    .unwrap_or_default();
    let reads = rows
        .iter()
        .filter(|row| row.signed_in && OVERVIEW_USAGE_CLIS.contains(&row.id.as_str()))
        .map(|row| row.id.clone())
        .map(|id| async move { (id.clone(), agent_usage(id, refresh).await) });
    for (id, report) in futures_util::future::join_all(reads).await {
        if report.code.as_deref() == Some("no_usage_readout") {
            continue;
        }
        if let Some(row) = rows.iter_mut().find(|row| row.id == id) {
            row.usage = Some(crate::services::cli_overview::CliUsagePanel {
                raw: report.raw,
                code: report.code,
                cached: report.cached,
            });
        }
    }
    rows
}
