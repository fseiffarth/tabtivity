//! What is on this machine or a project's host: agent binaries, custom
//! commands and Node.js.

use super::{find_spec, spec_is_installed};
use crate::tauri_host::Ctx;

/// Probe commands in the same login shell used by remote agent tabs. Never dial
/// a disconnected host just because its add-tab menu was opened.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn probe_remote_agent_binaries(
    ctx: Ctx, project_id: String, host_id: String, bins: Vec<String>,
) -> Result<Vec<String>, String> {
    use crate::services::{remote, ssh_exec};
    if !remote::is_connected_host(ctx.get::<remote::RemotePoolState>(), &project_id, &host_id).await {
        return Err("remote project host is not connected".into());
    }
    let target = remote::remote_target_for_host(&project_id, &host_id)
        .ok_or("not a remote project host")?;
    app_core::rt::try_blocking("remote agent probe", move || {
        let bins: Vec<_> = bins.into_iter().filter(|bin| !bin.is_empty() && !bin.starts_with('-') && !bin.contains(['\n', '\r'])).collect();
        let script = bins.iter().map(|bin| {
            let quoted = ssh_exec::shell_quote(bin);
            format!("if command -v {quoted} >/dev/null 2>&1; then printf '%s\\n' {quoted}; fi;")
        }).collect::<Vec<_>>().join(" ");
        let command = format!("exec \"${{SHELL:-/bin/sh}}\" -lc {}", ssh_exec::shell_quote(&script));
        let mut process = ssh_exec::remote_shell_command(&target.spec, &command)?;
        let out = crate::services::git_bounded::run(&mut process, crate::services::git_bounded::Opts {
            timeout: Some(std::time::Duration::from_secs(15)), no_precheck: true, ..Default::default()
        }).map_err(|error| error.to_string())?.output;
        if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).into_owned()); }
        Ok(String::from_utf8_lossy(&out.stdout).lines().filter(|line| bins.iter().any(|bin| bin == line)).map(str::to_owned).collect())
    }).await
}

/// True when the given agent (by id) is installed. Unknown ids return false.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_is_installed(id: String) -> bool {
    find_spec(&id).map(spec_is_installed).unwrap_or(false)
}

/// The oldest Node.js major the Manage Agents panel accepts without nudging:
/// the current LTS line. Agent CLIs track it closely — OpenClaw requires
/// 24.16+, and npm dependencies they pull in already reject Node 22 point
/// releases — so an older Node installs them with `EBADENGINE` warnings and
/// then fails at runtime. Raise this when a new line becomes LTS.
pub(super) const NODE_MIN_MAJOR: u32 = 24;

/// What the Manage Agents Node helper needs to know about the host's Node.js.
#[derive(serde::Serialize)]
pub struct NodeRuntimeStatus {
    /// `npm` is reachable on Tabtivity's PATH.
    npm: bool,
    /// `node --version` (e.g. `v22.22.1`), or `None` when Node is absent or
    /// didn't answer.
    version: Option<String>,
    pub(super) min_major: u32,
    /// Node answered with a version below `min_major`.
    pub(super) too_old: bool,
}

/// Probe the host's Node.js for the Manage Agents panel. Most agent CLIs
/// install via `npm install -g …`, so a missing npm or a Node below
/// [`NODE_MIN_MAJOR`] surfaces the "install Node first" helper.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn node_runtime_status() -> NodeRuntimeStatus {
    app_core::rt::spawn_blocking(|| {
        let version = crate::paths::command_no_window("node")
            .arg("--version")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|v| !v.is_empty());
        node_runtime_status_from(crate::paths::binary_on_path("npm"), version)
    })
    .await
    .unwrap_or(NodeRuntimeStatus {
        npm: true,
        version: None,
        min_major: NODE_MIN_MAJOR,
        too_old: false,
    })
}

/// Pure half of [`node_runtime_status`]. An unparseable version is never
/// "too old": the helper nudges only on a reading it understood.
pub(super) fn node_runtime_status_from(npm: bool, version: Option<String>) -> NodeRuntimeStatus {
    let too_old = version
        .as_deref()
        .and_then(crate::paths::parse_node_version)
        .is_some_and(|(major, _, _)| major < NODE_MIN_MAJOR);
    NodeRuntimeStatus {
        npm,
        version,
        min_major: NODE_MIN_MAJOR,
        too_old,
    }
}

/// Probe arbitrary commands (user-defined custom agents, which aren't in the
/// built-in `AGENTS` registry) for install status, returning the subset present.
/// A bare name is looked up on `PATH`; a value containing a path separator is
/// checked as a file path so a custom agent pointed at a full path resolves too.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn probe_binaries(bins: Vec<String>) -> Vec<String> {
    bins.into_iter()
        .filter(|b| {
            if b.contains('/') || b.contains('\\') {
                std::path::Path::new(b).exists()
            } else {
                crate::paths::binary_on_path(b)
            }
        })
        .collect()
}
