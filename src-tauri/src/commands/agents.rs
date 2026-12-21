//! Agent-CLI management: detect and install the AI coding-agent command-line
//! tools Tabtivity can launch as agent tabs. The registry covers the major hosted,
//! open-source, and provider-agnostic terminal agents (Claude, Codex, Gemini,
//! Kiro, Cline, Goose, Pi, and more).
//!
//! This mirrors the Ollama installer in `commands::ollama`, but is registry-driven
//! so the set of agents lives in one
//! table (`AGENTS`). Each spec carries the binary name, the official one-line
//! install command, and any well-known user install locations to also check,
//! since Tabtivity's inherited `PATH` may omit `~/.local/bin` / npm's global bin
//! even when a login shell would include them.

use app_core::CoreCtx;
use crate::tauri_host::Ctx;

// The registry and its lookups/probes live in `services::agent_registry` (S5);
// every name keeps resolving here for the commands and their other callers.
pub use crate::services::agent_registry::*;

/// The shell a Windows install command must be run in, derived from the command
/// itself: `irm … | iex` is PowerShell-only; `npm`/`python` installs work in
/// either PowerShell or the classic Command Prompt.
fn windows_shell(cmd: &str) -> &'static str {
    if needs_powershell(cmd) {
        "PowerShell"
    } else {
        "PowerShell or Command Prompt"
    }
}

fn windows_shell_kind(cmd: &str) -> &'static str {
    if needs_powershell(cmd) {
        "powershell"
    } else {
        "default"
    }
}

/// A Windows install line only PowerShell runs: `irm … | iex`, its long
/// forms, and a download with `Invoke-WebRequest` (Goose's two-step install).
fn needs_powershell(cmd: &str) -> bool {
    cmd.contains("iex")
        || cmd.trim_start().starts_with("irm")
        || cmd.contains("Invoke-RestMethod")
        || cmd.contains("Invoke-Expression")
        || cmd.contains("Invoke-WebRequest")
}

/// The install command + the shell it runs in, for the host OS. On Windows the
/// command is `None` when no one-line installer exists.
fn platform_install(spec: &AgentSpec) -> (Option<&'static str>, String, &'static str) {
    if cfg!(target_os = "windows") {
        let shell = spec
            .install_cmd_windows
            .map(windows_shell)
            .unwrap_or("PowerShell")
            .to_string();
        let kind = spec
            .install_cmd_windows
            .map(windows_shell_kind)
            .unwrap_or("powershell");
        (spec.install_cmd_windows, shell, kind)
    } else {
        (Some(spec.install_cmd), "bash".to_string(), "bash")
    }
}

/// Public view of one agent + whether it is currently installed.
#[derive(serde::Serialize)]
pub struct AgentInfo {
    /// Discovered launch model IDs; never picker display labels.
    pub default_models: Vec<String>,
    pub launch_defaults: crate::services::agent_defaults::Capabilities,
    pub id: String,
    pub label: String,
    pub bin: String,
    /// The install command for the host OS, or empty when there is no one-line
    /// installer on this platform (Windows-only case — fall back to `docs`).
    pub install_cmd: String,
    /// The shell `install_cmd` is meant to run in: `bash` on Linux/macOS,
    /// `PowerShell` or `PowerShell or Command Prompt` on Windows.
    pub shell: String,
    /// Machine-readable terminal shell policy for the frontend.
    pub shell_kind: String,
    /// `npm uninstall -g <pkg>` for an npm-installed agent, empty otherwise —
    /// the terminal fallback the frontend offers next to "Remove" when the
    /// one-click uninstall hits a permission error (a system-wide npm global
    /// directory owned by root, common on non-nvm Linux Node installs, needs a
    /// sudo prompt Tabtivity cannot answer itself).
    pub uninstall_cmd: String,
    /// `install_cmd` prefixed with `sudo`, or empty when that wouldn't make
    /// sense (Windows, or a non-npm installer — see `sudo_variant`). Offered as
    /// a second one-click "run with elevated rights" terminal button beside the
    /// plain command, since the plain one is what most installs actually need
    /// (nvm and other per-user Node installs) and forcing `sudo` into the
    /// default one-click install would root-own files for that majority.
    pub install_cmd_sudo: String,
    /// `uninstall_cmd` prefixed with `sudo`, same rule as `install_cmd_sudo`.
    pub uninstall_cmd_sudo: String,
    pub docs: String,
    pub installed: bool,
    /// Whether the scheduled warm-up can drive this CLI: it has a known
    /// one-shot print/exec mode (`WARMUPS`). False greys the schedule toggle
    /// on the agent's card.
    pub warmup: bool,
}

/// POSIX login-shell script used by the explicit "install on remote machine"
/// action. Agent ids resolve through the same registry as local installation,
/// so the frontend never supplies executable text. Probe before and after: a
/// repeat click is harmless, and installer success without a reachable binary
/// is reported as failure rather than as a false green result.
fn remote_install_script(spec: &AgentSpec) -> String {
    format!(
        "if command -v {bin} >/dev/null 2>&1; then \
           echo '{label} is already installed on this machine.'; \
           exit 0; \
         fi; \
         echo 'Installing {label} on this machine...'; \
         {install}; \
         install_status=$?; \
         if [ \"$install_status\" -ne 0 ]; then exit \"$install_status\"; fi; \
         hash -r 2>/dev/null || true; \
         if command -v {bin} >/dev/null 2>&1; then \
           echo '{label} installed successfully.'; \
         else \
           echo '{label} installer finished, but {bin} is not on the login-shell PATH.' >&2; \
           exit 127; \
         fi",
        bin = spec.bin,
        label = spec.label,
        install = spec.install_cmd,
    )
}

/// Install a known agent CLI on one configured global remote machine.
///
/// This is an explicit user gesture, so the SSH dial is declared foreground.
/// Authentication follows the same saved-password/key/ControlMaster path as
/// the global machine monitor. The command itself is registry-owned and runs in
/// the remote account's login shell, where npm/nvm and user install paths live.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn install_agent_remote(agent_id: String, machine_id: String) -> Result<String, String> {
    app_core::rt::try_blocking("remote agent installer", move || {
        let spec = find_spec(&agent_id).ok_or_else(|| format!("unknown agent: {agent_id}"))?;
        let machine = crate::commands::global_machines::find_by_id(&machine_id)
            .ok_or_else(|| "remote machine is no longer configured".to_string())?;

        use crate::services::remote_credentials as creds;
        let _dial = crate::services::ssh_common::declared_dial(
            Some(false),
            &machine.user,
            &machine.host,
            machine.port,
        );
        let account = creds::ssh_account(&machine.user, &machine.host, machine.port);
        let password = creds::get(&account);
        let script = remote_install_script(spec);
        let quoted = crate::services::ssh_exec::shell_quote(&script);
        let command = format!("exec \"${{SHELL:-/bin/sh}}\" -lc {quoted}");
        crate::commands::ssh::run_ssh_auth(
            &machine.user,
            &machine.host,
            machine.port,
            password.as_deref(),
            &[&command],
        )
    })
    .await
}

/// The same install, as a command line for a **visible terminal tab** instead of
/// a headless run.
///
/// `install_agent_remote` reports one string when it is over and nothing while it
/// runs, which is the wrong shape for the thing that actually goes wrong here: an
/// npm install on someone else's machine takes minutes, prints its progress, and
/// can stop on a question (a `sudo` password, an nvm shell that has to be sourced,
/// a host key). All of that is invisible headlessly, so a slow install and a hung
/// one look identical and a prompt is simply never answered.
///
/// Same registry-owned script (`remote_install_script`) and the same machine
/// lookup — the frontend supplies an agent id and a machine id, never executable
/// text. What differs is only the transport: `ssh -t` into the login shell, typed
/// into a root-scope shell tab, where the user reads the output and answers what
/// it asks.
///
/// Deliberately **not** a login PTY (`commands::credentials`, `pty_spawn`'s
/// `login`): this command line does not stop at a login prompt, it goes on to run
/// an installer, so a "type my saved password" paste aimed at it could land in
/// whatever prompt the installer happens to be showing. The tab it is typed into
/// is an ordinary shell, never marked, so no saved secret can be pasted there; the
/// interactive login is still typed by hand, or ridden for free off the shared
/// ControlMaster.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn install_agent_remote_command(
    agent_id: String,
    machine_id: String,
) -> Result<String, String> {
    let spec = find_spec(&agent_id).ok_or_else(|| format!("unknown agent: {agent_id}"))?;
    let machine = crate::commands::global_machines::find_by_id(&machine_id)
        .ok_or_else(|| "remote machine is no longer configured".to_string())?;
    let script = remote_install_script(spec);
    let quoted = crate::services::ssh_exec::shell_quote(&script);
    let remote = format!("\"${{SHELL:-/bin/sh}}\" -lc {quoted}");
    crate::services::ssh_exec::interactive_exec_command(
        &machine.user,
        &machine.host,
        machine.port,
        &remote,
    )
}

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

/// Registry-owned installer for a project's primary or worker, in a visible tab.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn install_agent_project_command(
    ctx: Ctx, agent_id: String, project_id: String, host_id: String,
) -> Result<String, String> {
    use crate::services::{remote, ssh_exec};
    if !remote::is_connected_host(ctx.get::<remote::RemotePoolState>(), &project_id, &host_id).await {
        return Err("remote project host is not connected".into());
    }
    let spec = find_spec(&agent_id).ok_or("unknown agent")?;
    let target = remote::remote_target_for_host(&project_id, &host_id).ok_or("not a remote project host")?;
    // A host with an agent folder installs into it, as its agent tabs will run from it.
    let script = match target.spec.agent_home() {
        Some(home) => format!("{}\n{}", crate::services::remote_agents::home_prelude(&home), remote_install_script(spec)),
        None => remote_install_script(spec),
    };
    let command = format!("\"${{SHELL:-/bin/sh}}\" -lc {}", ssh_exec::shell_quote(&script));
    ssh_exec::interactive_exec_command(&target.spec.user, &target.spec.host, target.spec.port, &command)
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
const NODE_MIN_MAJOR: u32 = 24;

/// What the Manage Agents Node helper needs to know about the host's Node.js.
#[derive(serde::Serialize)]
pub struct NodeRuntimeStatus {
    /// `npm` is reachable on Tabtivity's PATH.
    npm: bool,
    /// `node --version` (e.g. `v22.22.1`), or `None` when Node is absent or
    /// didn't answer.
    version: Option<String>,
    min_major: u32,
    /// Node answered with a version below `min_major`.
    too_old: bool,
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
fn node_runtime_status_from(npm: bool, version: Option<String>) -> NodeRuntimeStatus {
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

/// Whether Codex is actually running Tabtivity's `SessionStart` hook — the precise
/// path for resuming a tab's *current* conversation. Codex gates user-level hooks
/// behind a one-time trust approval (`/hooks`), and an untrusted one never fires,
/// silently; Tabtivity then falls back to guessing the session from Codex's rollout
/// logs (`services::codex_bind`). The UI reads this to offer the one-click fix.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn codex_hook_status() -> crate::services::agent_session::CodexHookState {
    crate::services::agent_session::codex_hook_state()
}

/// Trust Tabtivity's own Codex hooks in every agent home at once — what `/hooks`
/// would record, in each scope's config rather than only the one tab's. Returns
/// the state afterwards, as [`codex_hook_status`] reports it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn codex_hook_trust() -> crate::services::agent_session::CodexHookState {
    app_core::rt::spawn_blocking(crate::services::agent_session::trust_codex_hooks)
        .await
        .unwrap_or_else(|_| crate::services::agent_session::codex_hook_state())
}

/// `cmd` prefixed with `sudo`, for the one-click "run with elevated rights"
/// terminal fallback beside a plain `npm install -g`/`npm uninstall -g`
/// command — the actual EACCES case (a system-wide, root-owned npm global
/// directory, the default on a non-nvm Linux/macOS Node install). Empty for
/// anything else: `sudo` doesn't exist on Windows, and a curl/irm/pip
/// installer targets the user's own home directory, where running it as root
/// would create root-owned files there instead of fixing anything.
fn sudo_variant(cmd: &str) -> String {
    if !cfg!(windows)
        && (cmd.starts_with("npm install -g ") || cmd.starts_with("npm uninstall -g "))
    {
        format!("sudo {cmd}")
    } else {
        String::new()
    }
}

/// List every known agent CLI with its current installed status.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_agents() -> Vec<AgentInfo> {
    app_core::rt::spawn_blocking(list_agents_blocking).await.unwrap_or_default()
}

fn list_agents_blocking() -> Vec<AgentInfo> {
    let installed: std::collections::HashSet<&str> =
        installed_specs().into_iter().map(|(spec, _)| spec.id).collect();
    AGENTS
        .iter()
        .map(|spec| {
            let (cmd, shell, shell_kind) = platform_install(spec);
            let install_cmd = cmd.unwrap_or("").to_string();
            let uninstall_cmd = cmd
                .and_then(npm_package_from_cmd)
                .map(|pkg| format!("npm uninstall -g {pkg}"))
                .unwrap_or_default();
            AgentInfo {
                default_models: if installed.contains(spec.id) {
                    crate::services::agent_defaults::discovered_models(spec.bin)
                } else {
                    Vec::new()
                },
                launch_defaults: crate::services::agent_defaults::capabilities(spec.bin),
                id: spec.id.to_string(),
                label: spec.label.to_string(),
                bin: spec.bin.to_string(),
                install_cmd_sudo: sudo_variant(&install_cmd),
                install_cmd,
                shell,
                shell_kind: shell_kind.to_string(),
                uninstall_cmd_sudo: sudo_variant(&uninstall_cmd),
                uninstall_cmd,
                docs: spec.docs.to_string(),
                installed: installed.contains(spec.id),
                warmup: warmup_args(spec).is_some(),
            }
        })
        .collect()
}

/// Build the process that runs `spec`'s installer for the host OS, with stdout
/// and stderr merged in-shell (the read loop only drains stdout — merging in the
/// shell keeps interleaving right and avoids a stderr-fill deadlock).
///
/// Linux/macOS run `install_cmd` via `sh`. Windows runs `install_cmd_windows`
/// via PowerShell when the command is PowerShell-only (`irm … | iex`), else via
/// `cmd /C` — plain `npm`/`python` installs may chain with `&&`, which Windows
/// PowerShell 5.1 does not parse but cmd does.
///
/// Every OS runs the installer into Tabtivity's own install home, never the
/// user's (`services::agent_install`): the home is created, the installer gets
/// its environment and a `PATH` with the home's launcher dirs first. On Linux
/// and macOS it runs in the install fence ([`into_install_fence`]), which
/// refuses when there is none.
fn installer_command(spec: &AgentSpec, tmp: &InstallTmp) -> Result<std::process::Command, String> {
    #[cfg(windows)]
    {
        let cmd_str = spec.install_cmd_windows.ok_or_else(|| {
            format!(
                "{} has no one-line Windows installer. See {}.",
                spec.label, spec.docs
            )
        })?;
        let mut c;
        if windows_shell_kind(cmd_str) == "powershell" {
            c = crate::paths::command_no_window("powershell");
            c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command"])
                // Scriptblock-wrap so `2>&1` merges the whole pipeline's error
                // stream, not just the last command's.
                .arg(format!("& {{ {cmd_str} }} 2>&1"));
        } else {
            c = crate::paths::command_no_window("cmd");
            // cmd doesn't take an argv — hand it the raw line un-requoted.
            use std::os::windows::process::CommandExt;
            c.raw_arg(format!("/D /C {cmd_str} 2>&1"));
        }
        into_install_fence(c, Some(spec), tmp)
    }
    #[cfg(not(windows))]
    {
        if !cfg!(any(target_os = "linux", target_os = "macos")) {
            return Err(format!(
                "Automatic install is not supported on this OS. See {}.",
                spec.docs
            ));
        }
        let mut c = crate::paths::command_no_window("sh");
        c.arg("-c").arg(format!("{} 2>&1", installer_shell_line(spec)));
        into_install_fence(c, Some(spec), tmp)
    }
}

/// The `sh` line of `spec`'s Unix installer: its own command behind
/// `agent_install::installer_prelude`, which checks in the shell, inside the
/// fence, what Tabtivity used to run from the install folder unfenced.
#[cfg(not(windows))]
fn installer_shell_line(spec: &AgentSpec) -> String {
    format!("{}{}", crate::services::agent_install::installer_prelude(spec.id), spec.install_cmd)
}

/// What brings the installed `spec` up to date: its installer again, or, for a
/// CLI whose installer cannot (`agent_install::self_update_argv`), its own
/// update verb on the copy every other command resolves to. The verb runs only
/// on a copy in Tabtivity's install home ([`update_target_in`]): a copy
/// somewhere else belongs to whoever installed it, and Tabtivity never edits
/// another app's paths. For that one the installer runs instead and puts a
/// fresh copy into the install home, whose launcher dirs lead an agent's PATH: its
/// "already installed" check looks only at its own target under the install
/// home's `HOME`/`LOCALAPPDATA` (Antigravity's `install.sh`/`install.ps1`).
/// On Windows every Antigravity install used to land in the user's
/// `%LOCALAPPDATA%\agy`, so Update was refused there every time.
fn update_command(spec: &AgentSpec, tmp: &InstallTmp) -> Result<std::process::Command, String> {
    let Some(argv) = crate::services::agent_install::self_update_argv(spec.id) else {
        return installer_command(spec, tmp);
    };
    let bin = resolve_spec_path(spec).ok_or_else(|| format!("{} is not installed.", spec.label))?;
    if !update_target_in(&bin, &crate::services::agent_install::install_root()) {
        return installer_command(spec, tmp);
    }
    let mut c = crate::paths::command_no_window(&bin);
    c.args(argv).stdin(std::process::Stdio::null());
    into_install_fence(c, Some(spec), tmp)
}

/// Whether an update verb may run on `bin`: it lives (links resolved) in
/// `root`, Tabtivity's install home.
fn update_target_in(bin: &std::path::Path, root: &std::path::Path) -> bool {
    let real = |p: &std::path::Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    real(bin).starts_with(real(root))
}

/// An installer run's temp dir, removed when it drops.
use crate::services::install_fence::RunTmp as InstallTmp;

/// Run `c` (an installer, an update verb or an uninstall) in Tabtivity's own
/// install home, and in the install fence where there is one
/// (`services::install_fence`): the home is created, the run gets its
/// environment and [`agent_install_path`] (for `spec`'s installer, when one
/// runs), and its temp dir is `tmp`. Linux and macOS without a working fence
/// answer an error that starts with `INSTALL_FENCE_UNAVAILABLE`, so no
/// installer ever runs unfenced there; Windows has no fence and runs it as
/// before.
fn into_install_fence(
    c: std::process::Command,
    spec: Option<&AgentSpec>,
    tmp: &InstallTmp,
) -> Result<std::process::Command, String> {
    let state_dir = crate::storage::state_dir();
    let root = crate::services::agent_install::install_root_in(&state_dir);
    std::fs::create_dir_all(&root).map_err(|e| format!("create {}: {e}", root.display()))?;
    #[allow(unused_mut)]
    let mut c = c;
    // Windows has no fence: the environment goes on the command itself.
    #[cfg(windows)]
    {
        let env = crate::services::agent_install::install_env();
        // The Windows `APPDATA` stand-in must exist: npm and PowerShell write
        // into it without creating it first. `AppData\Local` too: `USERPROFILE`
        // moves it, .NET answers "" for a missing one, and PowerShell's module
        // cache then lands relative to the working directory.
        if let Some((_, appdata)) = env.iter().find(|(k, _)| k == "APPDATA") {
            std::fs::create_dir_all(appdata).map_err(|e| format!("create {appdata}: {e}"))?;
            let local = root.join("AppData").join("Local");
            std::fs::create_dir_all(&local).map_err(|e| format!("create {}: {e}", local.display()))?;
        }
        c.envs(env);
        c.env("PATH", agent_install_path(spec));
        // Never the directory Tabtivity was started from (`src-tauri` in dev).
        c.current_dir(&root);
    }
    let run = crate::services::install_fence::InstallRun::new(
        &state_dir,
        &crate::paths::home_dir(),
        tmp,
        agent_install_path(spec),
    );
    crate::services::install_fence::wrap(c, &run)
}

/// PATH for an installer: the install home's launcher dirs first, so a
/// second installer of the same vendor finds the first's tools there. For
/// `spec`'s installer, without the dirs of a host copy it would mistake for
/// its own (`agent_install::installer_path_dirs`). Never the `agent_bin` shim
/// dir: a shim would start a CLI in a nested agent fence.
fn agent_install_path(spec: Option<&AgentSpec>) -> std::ffi::OsString {
    let state_dir = crate::storage::state_dir();
    let mut dirs = crate::services::agent_install::bin_dirs_in(&state_dir);
    if let Some(path) = crate::paths::effective_path() {
        dirs.extend(std::env::split_paths(&path));
    }
    let shims = crate::services::agent_bin::bin_dir();
    dirs.retain(|dir| *dir != shims);
    if let Some(spec) = spec {
        let root = crate::services::agent_install::install_root_in(&state_dir);
        dirs = crate::services::agent_install::installer_path_dirs(spec.id, spec.bin, &root, dirs);
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

/// The command string to suggest re-running manually when the installer fails,
/// for the host OS.
fn manual_install_cmd(spec: &AgentSpec) -> &'static str {
    if cfg!(windows) {
        spec.install_cmd_windows.unwrap_or(spec.install_cmd)
    } else {
        spec.install_cmd
    }
}

/// Install an agent CLI via its official install command.
///
/// Streams the installer's combined stdout+stderr to the frontend line-by-line
/// via `agent-install-progress` events (`{ id, line }`) so the UI can show live
/// progress. Returns the install log on success, or the tail of the output on
/// failure. The post-install probe is the real source of truth.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn install_agent(ctx: Ctx, id: String) -> Result<String, String> {
    let spec = find_spec(&id).ok_or_else(|| format!("unknown agent: {id}"))?;
    let running = crate::services::agent_install::begin_install(spec.id, spec.label)?;

    if spec_is_installed(spec) {
        return Ok(format!("{} is already installed.", spec.label));
    }
    prefetch_release(&ctx.0, spec).await;
    let ctx = ctx.0;
    running.run(move || run_installer(ctx, spec, installer_command)).await
}

/// Update an installed agent CLI: its official installer run again, which
/// fetches the newest release — into Tabtivity's install home, whose launcher
/// dirs come ahead of any host copy on an agent's PATH (`services::agent_install`) — or
/// its own update verb where the installer cannot ([`update_command`]). Same
/// `agent-install-progress` stream as [`install_agent`].
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn update_agent(ctx: Ctx, id: String) -> Result<String, String> {
    let spec = find_spec(&id).ok_or_else(|| format!("unknown agent: {id}"))?;
    let running = crate::services::agent_install::begin_install(spec.id, spec.label)?;
    if !spec_is_installed(spec) {
        return Err(format!("{} is not installed.", spec.label));
    }
    prefetch_release(&ctx.0, spec).await;
    let ctx = ctx.0;
    running.run(move || run_installer(ctx, spec, update_command)).await
}

/// The line that runs `id`'s install, update (`action` unset or `"install"`) or
/// npm removal (`"remove"`) in a visible root terminal tab: the install home's
/// environment on the command line, the install home as its directory, the
/// same script the headless run would give the fence. The way out when the
/// install fence cannot start (`INSTALL_FENCE_UNAVAILABLE`): the tab runs with
/// the user's rights, in view, where they answer its prompts. Update goes
/// through the CLI's own verb where its installer cannot update
/// ([`update_command`]).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn agent_install_terminal_command(id: String, action: Option<String>) -> Result<String, String> {
    let spec = find_spec(&id).ok_or_else(|| format!("unknown agent: {id}"))?;
    server_installs_are_the_helpers(spec.id)?;
    let state_dir = crate::storage::state_dir();
    let root = crate::services::agent_install::install_root_in(&state_dir);
    let env = crate::services::agent_install::install_env_in(&state_dir);
    let path = agent_install_path(Some(spec)).to_string_lossy().into_owned();
    let script = if action.as_deref() == Some("remove") {
        let pkg = npm_package_from_cmd(manual_install_cmd(spec))
            .ok_or_else(|| format!("{} was not installed with npm: there is nothing to remove this way.", spec.label))?;
        format!("npm uninstall -g {pkg}")
    } else {
        terminal_install_script(spec, &root)?
    };
    let kind = if cfg!(windows) { windows_shell_kind(&script) } else { "bash" };
    Ok(terminal_line_for(cfg!(windows), kind, &env, &path, &root, &script))
}

/// What a terminal tab runs to install or update `spec`.
fn terminal_install_script(spec: &AgentSpec, root: &std::path::Path) -> Result<String, String> {
    #[cfg(windows)]
    {
        let _ = root;
        spec.install_cmd_windows
            .map(str::to_string)
            .ok_or_else(|| format!("{} has no one-line Windows installer. See {}.", spec.label, spec.docs))
    }
    #[cfg(not(windows))]
    {
        let quote = crate::services::ssh_exec::shell_quote;
        if let (Some(argv), Some(bin)) = (crate::services::agent_install::self_update_argv(spec.id), resolve_spec_path(spec)) {
            if update_target_in(&bin, root) {
                return Ok(format!("{} {}", quote(&bin.to_string_lossy()), argv.join(" ")));
            }
        }
        Ok(installer_shell_line(spec))
    }
}

/// A shell line that runs `script` as an install into `root`, with `env`
/// (the install home's variables) and `path` set for it alone. POSIX: `mkdir
/// -p`, `cd`, then `env K='v' … sh -c '<script>'`; Windows: PowerShell
/// (`kind` `"powershell"`) assigns `$env:` variables, else `cmd` `set`s them.
fn terminal_line_for(
    windows: bool,
    kind: &str,
    env: &[(String, String)],
    path: &str,
    root: &std::path::Path,
    script: &str,
) -> String {
    let root = root.to_string_lossy();
    let vars = env.iter().map(|(k, v)| (k.as_str(), v.as_str())).chain(std::iter::once(("PATH", path)));
    if !windows {
        let quote = crate::services::ssh_exec::shell_quote;
        let assigns: Vec<String> = vars.map(|(k, v)| format!("{k}={}", quote(v))).collect();
        return format!(
            "mkdir -p {root} && cd {root} && env {} sh -c {}",
            assigns.join(" "),
            quote(script),
            root = quote(&root),
        );
    }
    if kind == "powershell" {
        let quote = |v: &str| format!("'{}'", v.replace('\'', "''"));
        let assigns: Vec<String> = vars.map(|(k, v)| format!("$env:{k} = {}", quote(v))).collect();
        return format!(
            "New-Item -ItemType Directory -Force -Path {root} | Out-Null; Set-Location {root}; {}; {script}",
            assigns.join("; "),
            root = quote(&root),
        );
    }
    let assigns: Vec<String> = vars.map(|(k, v)| format!("set \"{k}={v}\"")).collect();
    format!("mkdir \"{root}\" 2>nul & cd /d \"{root}\" && {} && {script}", assigns.join(" && "))
}

/// Get Codex's package down before its installer runs, whose own download gives
/// up on a slow line (`services::codex_package`). Only a head start: when it
/// fails, the installer still has its own download.
#[cfg(unix)]
async fn prefetch_release(ctx: &CoreCtx, spec: &'static AgentSpec) {
    if spec.id != "codex" || server_installs_are_the_helpers(spec.id).is_err() {
        return;
    }
    let emit = |line: &str| {
        ctx.emit("agent-install-progress", serde_json::json!({ "id": spec.id, "line": line }));
    };
    let home = crate::services::agent_install::install_root();
    if let Err(error) = crate::services::codex_package::prefetch(&home, emit).await {
        emit(&format!("Couldn't fetch the package ({error}); leaving it to the installer."));
    }
}

#[cfg(not(unix))]
async fn prefetch_release(_ctx: &CoreCtx, _spec: &'static AgentSpec) {}

/// On a server (hosted plan §5.1) the CLI install root belongs to the CLI
/// account, not to any user's daemon — not even the admin's: installs,
/// updates and removals go through the admin helper on the server itself.
fn server_installs_are_the_helpers(id: &str) -> Result<(), String> {
    if crate::services::server::is_server() {
        return Err(format!(
            "On this server agent CLIs are installed by the administrator: sudo {}admin-helper cli-install {id}",
            crate::brand::SERVER_ACCOUNT_PREFIX
        ));
    }
    Ok(())
}

/// Run `spec`'s installer (or `command`'s stand-in for it), streaming its
/// output; the body of [`install_agent`] and [`update_agent`].
fn run_installer(
    ctx: CoreCtx,
    spec: &'static AgentSpec,
    command: fn(&AgentSpec, &InstallTmp) -> Result<std::process::Command, String>,
) -> Result<String, String> {
    use std::io::{BufRead, BufReader};

    server_installs_are_the_helpers(spec.id)?;
    // The run's temp dir, gone when this function returns, whichever way.
    let tmp = InstallTmp::create(&crate::services::agent_install::install_root())?;

    let id_owned = spec.id.to_string();
    let emit = move |line: &str| {
        ctx.emit(
            "agent-install-progress",
            serde_json::json!({ "id": id_owned, "line": line }),
        );
    };
    emit(&format!("Starting {} installer…", spec.label));

    let mut lines: Vec<String> = Vec::new();
    let mut retried_npm_reify = false;
    let status = loop {
        let mut child = command(spec, &tmp)?
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("failed to launch installer: {e}"))?;

        // An installer's shell line merges this into stdout; a CLI's own update
        // verb does not, and says why it failed here.
        let stderr = child.stderr.take().map(|stderr| {
            let emit = emit.clone();
            std::thread::spawn(move || {
                let lines = BufReader::new(stderr).lines().map_while(Result::ok);
                lines.inspect(|line| emit(line)).collect::<Vec<String>>()
            })
        });
        if let Some(stdout) = child.stdout.take() {
            for line in BufReader::new(stdout).lines() {
                let line = match line {
                    Ok(l) => l,
                    Err(_) => break,
                };
                emit(&line);
                lines.push(crate::services::install_fence::defang(&line));
            }
        }
        if let Some(Ok(errors)) = stderr.map(std::thread::JoinHandle::join) {
            lines.extend(errors.iter().map(|line| crate::services::install_fence::defang(line)));
        }

        let status = child
            .wait()
            .map_err(|e| format!("installer did not finish: {e}"))?;
        let output = lines.join("\n");
        if !status.success() && !retried_npm_reify && should_retry_npm_install(spec, &output) {
            retried_npm_reify = true;
            emit(
                "npm hit a stale reify staging directory; retrying the install once with a fresh staging path…",
            );
            continue;
        }
        break status;
    };
    let combined = lines.join("\n").trim().to_string();

    if !status.success() {
        let tail: Vec<&str> = combined.lines().rev().take(20).collect();
        let tail = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
        let mut msg = if tail.is_empty() {
            format!(
                "installer exited unsuccessfully ({status}). Run `{}` in a terminal.",
                manual_install_cmd(spec)
            )
        } else {
            tail
        };
        // EACCES on a headless install is almost always a root-owned npm global
        // directory (system-wide Node, no nvm) — this process has no TTY to run
        // `sudo` through, so point at the terminal fallback that can.
        let sudo_cmd = sudo_variant(manual_install_cmd(spec));
        if !sudo_cmd.is_empty() && is_permission_error(&msg) {
            msg.push_str(&format!(
                "\n\nThis needs elevated rights (a system-wide npm global directory owned by \
                root — common when Node was installed system-wide rather than per-user). {app} \
                never prompts for a password itself: use the \"Run with sudo\" button below, or \
                run `{sudo_cmd}` yourself in a terminal.", app = crate::brand::DISPLAY
            ));
        }
        return Err(msg);
    }

    // The post-install check is the real source of truth.
    if !spec_is_installed(spec) {
        return Err(format!(
            "installer ran but `{}` is still not detected. It may need a new shell so \
            the install dir is on PATH — run `{}` in a terminal.\n\n{combined}",
            spec.bin,
            manual_install_cmd(spec)
        ));
    }

    emit("Done.");
    Ok(if combined.is_empty() {
        format!("{} installed.", spec.label)
    } else {
        combined
    })
}

/// The npm package spec an `npm install -g <pkg>` command installs, or `None`
/// for a curl/irm script installer (which has no npm package to remove — its
/// binary is deleted directly instead). Used so uninstall targets the exact
/// package the installer added rather than guessing from the agent id. Of a
/// `&&` chain, the install that ends it.
fn npm_package_from_cmd(cmd: &str) -> Option<&str> {
    cmd.rsplit("&&")
        .next()?
        .trim()
        .strip_prefix("npm install -g ")?
        .split_whitespace()
        .next()
}

/// Run `cmd` to completion and return its combined stdout+stderr, trimmed.
/// `Err` carries that same output (or a status-only message when the command
/// produced none) on a non-zero exit.
fn run_capture(mut cmd: std::process::Command) -> Result<String, String> {
    let output = cmd
        .output()
        .map_err(|e| format!("failed to run command: {e}"))?;
    let mut combined = String::from_utf8_lossy(&output.stdout).into_owned();
    combined.push_str(&String::from_utf8_lossy(&output.stderr));
    let combined = crate::services::install_fence::defang(combined.trim());
    if !output.status.success() {
        return Err(if combined.is_empty() {
            format!("command exited unsuccessfully ({})", output.status)
        } else {
            combined
        });
    }
    Ok(combined)
}

/// True when an error message reads as a permission/lock failure rather than
/// a genuine "nothing to remove" — `EACCES`/"permission denied" (a system-wide
/// npm global directory owned by root, the default on a non-nvm Linux Node
/// install) and `EPERM`/`EBUSY` (a file locked by a running process, common on
/// Windows). Used to swap in guidance pointing at a terminal Tabtivity can't
/// elevate on the user's behalf, instead of a bare stack of npm's own output.
fn is_permission_error(msg: &str) -> bool {
    let lower = msg.to_lowercase();
    ["eacces", "eperm", "ebusy", "permission denied"]
        .iter()
        .any(|needle| lower.contains(needle))
}

/// Whether npm failed while atomically swapping a global package directory.
///
/// npm's reifier retires the old package as a hidden sibling before it moves
/// the replacement into place.  If an earlier npm process was interrupted at
/// exactly that point, a stale `.package-random` directory can make the first
/// later install fail with `ENOTEMPTY` on `rename`.  The retired-name suffix is
/// fresh on every invocation, so one retry is safe and normally completes the
/// update without Tabtivity deleting anything from the user's global npm prefix.
fn is_npm_reify_rename_collision(msg: &str) -> bool {
    let lower = msg.to_lowercase();
    lower.contains("enotempty") && lower.contains("syscall rename")
}

/// Npm packages are the only installers that use Arborist/reify.  Keep the
/// retry narrow: a failed curl, PowerShell, or pip installer must retain its
/// original failure rather than being run a second time.
fn should_retry_npm_install(spec: &AgentSpec, output: &str) -> bool {
    npm_package_from_cmd(manual_install_cmd(spec)).is_some()
        && is_npm_reify_rename_collision(output)
}

/// Build the `npm uninstall -g <pkg>` process for the host OS (same shell
/// choice as the npm branch of `installer_command`: `cmd /C` on Windows, `sh -c`
/// elsewhere). A CLI Tabtivity installed is removed from its install home's
/// npm prefix (the installer's own environment); `npm -g` there would
/// otherwise mean the user's prefix, missing the copy that was found.
fn npm_uninstall_command(
    pkg: &str,
    tmp: Option<&InstallTmp>,
) -> Result<std::process::Command, String> {
    #[cfg(windows)]
    let c = {
        use std::os::windows::process::CommandExt;
        let mut c = crate::paths::command_no_window("cmd");
        c.raw_arg(format!("/D /C npm uninstall -g {pkg} 2>&1"));
        c
    };
    #[cfg(not(windows))]
    let c = {
        let mut c = crate::paths::command_no_window("sh");
        c.arg("-c").arg(format!("npm uninstall -g {pkg} 2>&1"));
        c
    };
    match tmp {
        // A copy in the install home: removed from there, in the fence.
        Some(tmp) => into_install_fence(c, None, tmp),
        None => Ok(c),
    }
}

/// Remove an installed agent CLI so it can be cleanly reinstalled — the
/// "Remove" action in Manage Agents, and the first half of "Reinstall".
///
/// An agent installed via `npm install -g <pkg>` is removed with the matching
/// `npm uninstall -g` — deleting just the PATH shim would leave the package
/// registered, so a subsequent install becomes a no-op re-link instead of a
/// fresh fetch. Every other agent (curl/irm script installers) drops exactly
/// the binary/shim `resolve_spec_path` found — enough to flip
/// `spec_is_installed` back to false and let the official installer run again
/// from scratch; any support files the installer left behind (an updater, a
/// packages cache) are none of Tabtivity's business to guess at and clean up.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn uninstall_agent(id: String) -> Result<String, String> {
    let spec = find_spec(&id).ok_or_else(|| format!("unknown agent: {id}"))?;
    // The install lock: a removal never races an install or update of it.
    crate::services::agent_install::run_locked(spec.id, spec.label, move || {
        uninstall_agent_blocking(spec)
    })
    .await
}

/// The blocking body of [`uninstall_agent`] (npm runs, files go).
fn uninstall_agent_blocking(spec: &'static AgentSpec) -> Result<String, String> {
    server_installs_are_the_helpers(spec.id)?;

    let cmd_for_platform = if cfg!(windows) {
        spec.install_cmd_windows.unwrap_or(spec.install_cmd)
    } else {
        spec.install_cmd
    };

    if let Some(pkg) = npm_package_from_cmd(cmd_for_platform) {
        let Some(found) = resolve_spec_path(spec) else {
            return Ok(format!("{} is not installed.", spec.label));
        };
        let in_install_home = crate::services::agent_install::owns_path(&found);
        let tmp = if in_install_home {
            Some(InstallTmp::create(&crate::services::agent_install::install_root())?)
        } else {
            None
        };
        let out = run_capture(npm_uninstall_command(pkg, tmp.as_ref())?).map_err(|e| {
            if is_permission_error(&e) {
                format!(
                    "Permission denied — this machine's npm global directory needs \
                    elevated rights (common when Node was installed system-wide rather \
                    than per-user). {app} never prompts for a password itself: run \
                    `npm uninstall -g {pkg}` yourself in an elevated terminal (or via \
                    the terminal button below).\n\n{e}", app = crate::brand::DISPLAY
                )
            } else {
                e
            }
        })?;
        if spec_is_installed(spec) {
            return Err(format!(
                "npm uninstall ran but `{}` is still detected on PATH.\n\n{out}",
                spec.bin
            ));
        }
        return Ok(if out.is_empty() {
            format!("{} removed.", spec.label)
        } else {
            out
        });
    }

    let path =
        resolve_spec_path(spec).ok_or_else(|| format!("{} is not installed.", spec.label))?;
    std::fs::remove_file(&path).map_err(|e| {
        let shown = path.display();
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            format!(
                "Permission denied removing {shown} — it's owned by another user \
                (likely installed as root/admin). Remove it yourself in an elevated \
                terminal (`rm {shown}`, or the OS equivalent)."
            )
        } else {
            format!("failed to remove {shown}: {e}")
        }
    })?;
    Ok(format!("{} removed ({}).", spec.label, path.display()))
}

// ---------------------------------------------------------------------------
// Scheduled warm-up (Manage CLIs → Scheduled warm-up)
// ---------------------------------------------------------------------------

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
const WARMUPS: &[(&str, &[&str])] = &[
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
fn warmup_args(spec: &AgentSpec) -> Option<&'static [&'static str]> {
    WARMUPS
        .iter()
        .find(|(id, _)| *id == spec.id)
        .map(|(_, args)| *args)
}

/// The full argv (without the binary) of one warm-up run: the recipe, then the
/// message as its own final argument — never interpolated into a shell line.
fn warmup_argv(spec: &AgentSpec, message: &str) -> Option<Vec<String>> {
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

// ---------------------------------------------------------------------------
// Usage panel (the phone's agent status sheet)
// ---------------------------------------------------------------------------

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
fn antigravity_usage_refusal(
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

/// Which model the tab launched as `agent` with launch id `session_id` last
/// answered with, read from the CLI's own transcript
/// (`services::agent_session::agent_session_model`). `None` when the agent
/// keeps no transcript Tabtivity reads, or it holds no answer yet — the Agents
/// view then shows no tag rather than a guessed one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_model(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Option<String> {
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        let kind = host_transcript_kind(&agent);
        return read_host_copy(copy, move |path| {
            crate::services::agent_session::last_model_in_transcript(path, kind)
        })
        .await
        .flatten();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_model(
            &agent,
            project_id.as_deref(),
            &session_id,
        )
    })
    .await
    .ok()
    .flatten()
}

/// Whether the tab launched as `agent` with launch id `session_id` is
/// pursuing a `/goal`, read from the session's own record
/// (`services::agent_session::agent_session_goal`). `None` when the agent
/// keeps none Tabtivity reads; the GOAL mark then goes by the tab's footer.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_goal(
    agent: String,
    project_id: Option<String>,
    session_id: String,
) -> Option<bool> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_goal(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// The title Antigravity gave the conversation of the tab launched as `agent`
/// with launch id `session_id` (`services::agent_session::agent_session_title`):
/// what names the tab while it holds its automatic name. `None` for any other
/// CLI, or while there is no title.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_title(
    agent: String,
    project_id: Option<String>,
    session_id: String,
) -> Option<String> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_title(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// The usage limit the tab launched as `agent` with launch id `session_id`
/// stands on: its last turn ended on the CLI's limit error and nothing went in
/// since (`services::agent_session::agent_session_limit`). Claude only; `None`
/// for a tab that is not limited, or whose transcript Tabtivity does not read.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_limit(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Option<crate::services::agent_session::TranscriptLimit> {
    if agent != "claude" {
        return None;
    }
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        return read_host_copy(copy, crate::services::agent_session::claude_limit_in_transcript)
            .await
            .flatten();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_limit(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// The last prompt the tab launched as `agent` with launch id `session_id`
/// was given, however it was submitted — typed in the terminal included —
/// read from the CLI's own transcript
/// (`services::agent_session::agent_session_last_prompt`). `None` when the
/// agent keeps no transcript Tabtivity reads, or it holds no prompt yet.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_last_prompt(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Option<String> {
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        let kind = host_transcript_kind(&agent);
        return read_host_copy(copy, move |path| {
            crate::services::agent_session::last_prompt_in_transcript(path, kind)
        })
        .await
        .flatten();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_last_prompt(
            &agent,
            project_id.as_deref(),
            &session_id,
        )
    })
    .await
    .ok()
    .flatten()
}

/// The newest prompts the tab launched as `agent` with launch id `session_id`
/// was given, each with the moment its transcript says it went — messages
/// sent while the agent was working included
/// (`services::agent_session::agent_session_recent_prompts`). What the prompt
/// chart adopts typed prompts from; empty when there is no transcript to read.
/// `remote_host`, on this and the two reads above, is the host a remote
/// project's tab runs on (as for [`agent_tab_transcript`]): the tail is read
/// off the local copy of that host's transcript.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_recent_prompts(
    agent: String,
    project_id: Option<String>,
    session_id: String,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> Vec<crate::services::agent_session::TranscriptPrompt> {
    if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
        let kind = host_transcript_kind(&agent);
        return read_host_copy(copy, move |path| {
            crate::services::agent_session::recent_prompts_in_transcript(path, kind)
        })
        .await
        .flatten()
        .unwrap_or_default();
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::agent_session_recent_prompts(
            &agent,
            project_id.as_deref(),
            &session_id,
        )
    })
    .await
    .unwrap_or_default()
}

/// The local copy of the conversation of a tab on a remote project's host
/// (`services::remote_transcript`), grown first: `Some(None)` when there is
/// nothing to read yet (or it cannot be read), `None` for a tab that runs here.
async fn host_tab_copy(
    ctx: &Ctx,
    agent: &str,
    project_id: Option<&str>,
    remote_host: Option<&str>,
    session_id: &str,
    host_model: Option<bool>,
) -> Option<Option<std::path::PathBuf>> {
    let (project, host) = (project_id?, remote_host?);
    note_host_model(session_id, host_model);
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    use crate::services::remote_transcript::HostCopy;
    match crate::services::remote_transcript::host_tab_copy(pool, agent, project, host, session_id).await? {
        HostCopy::At(path) => Some(Some(path)),
        HostCopy::NotYet | HostCopy::Unavailable(_) => Some(None),
    }
}

/// A reader's `hostModel`: the tab with launch id `session_id` runs on its
/// machine's own model server (`local_runtime::host_spawn`), so its store is
/// read below the machine's `-agent-home-local` home. A spawn of this process
/// notes it too; this covers a tab read before it was spawned again.
fn note_host_model(session_id: &str, host_model: Option<bool>) {
    if host_model == Some(true) {
        crate::services::local_runtime::host_spawn::remember_tab(session_id);
    }
}

/// How a host tab's local copy ([`host_tab_copy`]) is parsed: a Codex
/// rollout, else Claude's transcript (the only other CLI copied that way).
fn host_transcript_kind(agent: &str) -> crate::services::agent_session::TranscriptKind {
    use crate::services::agent_session::TranscriptKind;
    if agent == "codex" { TranscriptKind::Codex } else { TranscriptKind::Claude }
}

/// `read` of a host tab's local copy, off the async runtime.
async fn read_host_copy<T: Send + 'static>(
    copy: Option<std::path::PathBuf>,
    read: impl FnOnce(&std::path::Path) -> T + Send + 'static,
) -> Option<T> {
    let path = copy?;
    app_core::rt::spawn_blocking(move || read(&path)).await.ok()
}

/// The plan or notes an Antigravity chat wrote and linked from an answer
/// (`[plan.md](file:///…/brain/<id>/plan.md)`), for the Chat's read-only
/// document dialog: the text of that file of **this tab's own conversation**
/// (`services::agent_artifacts` — the conversation comes from the tab's hook
/// record, never from `target`), or `None` for anything else. `session_id` is
/// the tab's launch id, as `agent_tab_transcript` takes it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_artifact(
    project_id: Option<String>,
    tab_dir: String,
    session_id: String,
    target: String,
) -> Option<crate::services::agent_artifacts::Artifact> {
    if target.is_empty() || target.len() > 1024 {
        return None;
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_artifacts::read_for_tab(project_id.as_deref(), &tab_dir, &session_id, &target)
    })
    .await
    .ok()
    .flatten()
}

/// The whole output of one tool call of the tab's conversation (`call`, a
/// step's `full` id): the desktop Chat's "Show full output" under a cut
/// detail. Takes `agent_tab_transcript`'s arguments for which conversation
/// (`chat`, `subagent`; a remote project's tab reads the local copy of its
/// host's conversation). `None` when the call is not found.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_tab_step_output(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    subagent: Option<String>,
    chat: Option<String>,
    remote_host: Option<String>,
    host_model: Option<bool>,
    call: String,
    ctx: Ctx,
) -> Option<crate::services::agent_transcript::steps::StepOutput> {
    use crate::services::agent_transcript;
    if !agent_transcript::steps::call_id_ok(&call) {
        return None;
    }
    if chat.is_none() {
        if let Some(copy) = host_tab_copy(&ctx, &agent, project_id.as_deref(), remote_host.as_deref(), &session_id, host_model).await {
            // The host copy is the tab's own conversation only.
            if subagent.is_some() {
                return None;
            }
            let kind = host_transcript_kind(&agent);
            return read_host_copy(copy, move |path| agent_transcript::steps::step_output(path, kind, &call)).await.flatten();
        }
    }
    app_core::rt::spawn_blocking(move || {
        agent_transcript::tab_step_output(&agent, project_id.as_deref(), tab_dir.as_deref(), &session_id, chat.as_deref(), subagent.as_deref(), &call)
    })
    .await
    .ok()
    .flatten()
}

/// The stored conversation of the tab launched as `agent` with launch id
/// `session_id` in `tab_dir` — its prompts and answers, read from the CLI's
/// own transcript or session store (`services::agent_transcript`) for the
/// phone's Focus view — or, with `subagent` (the handle on one of its `agent`
/// entries), the conversation of a subagent it spawned. `since` is the launch
/// moment (epoch ms) of a tab opened fresh rather than restored. `version` is
/// the fingerprint the caller last saw; a matching one is answered
/// `unchanged` without a parse. `local_model` marks a local-model tab, whose
/// OpenCode keeps its sessions in the scope's local-model home. Always
/// answers: an agent with no readable transcript comes back
/// `available: false` with the reason, never an error. `remote_host` is the
/// host (`primary` or a worker id) a remote project's tab runs on, whose
/// conversation is on that host (`services::remote_transcript`); unset for a
/// tab that runs here. `thinking` adds each turn's tool calls as `step`
/// entries and the reasoning the CLI writes out as `thinking` ones — a
/// local-model OpenCode tab's, Claude's and Codex's (the desktop and phone
/// Chat's reads; nothing else asks).
/// `host_model` marks a tab on its machine's own model server
/// (`local_runtime::host_spawn`): its store is in that machine's
/// `-agent-home-local` home (this, and the four reads above, take it).
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_tab_transcript(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    since: Option<i64>,
    session_id: String,
    subagent: Option<String>,
    version: Option<String>,
    limit: Option<usize>,
    local_model: Option<bool>,
    watch: Option<String>,
    chat: Option<String>,
    remote_host: Option<String>,
    thinking: Option<bool>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> crate::services::agent_transcript::AgentTranscript {
    use crate::services::agent_transcript::{self, AgentTranscript, DEFAULT_LIMIT};
    note_host_model(&session_id, host_model);
    if let (Some(project), Some(host), None, false) = (project_id.as_deref(), remote_host.as_deref(), chat.as_deref(), local_model == Some(true)) {
        let pool = ctx.get::<crate::services::remote::RemotePoolState>();
        let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, agent_transcript::MAX_LIMIT);
        let tab = crate::services::remote_transcript::HostTab {
            pool,
            project_id: project,
            host_id: host,
            launch_id: &session_id,
            tab_dir: tab_dir.as_deref(),
            since,
        };
        let read = crate::services::remote_transcript::host_tab_transcript(
            &tab,
            &agent,
            subagent.as_deref(),
            version.as_deref(),
            limit,
        )
        .await;
        // Nothing on disk here to watch: the Reader reads on its own clock.
        if let Some(read) = read {
            return read;
        }
    }
    app_core::rt::spawn_blocking(move || {
        if let Some(chat) = chat {
            let mut read = agent_transcript::stored_chat_transcript(
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
                thinking == Some(true),
            );
            read.watched = arm_stored_chat_watch(
                watch.as_deref(),
                read.unchanged,
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
            );
            return read;
        }
        // Helpers the tab asked for (`tabs_helper`): a helper's own handle reads
        // its conversation through its own CLI, the tab's reading lists them.
        use crate::services::tab_helpers::transcript::{known_here, Source};
        let helpers = known_here(project_id.as_deref(), &session_id, Source::Window);
        if let Some(target) = subagent.as_deref().and_then(|token| helpers.target(token)) {
            let mut read = agent_transcript::agent_session_transcript(
                &target.cmd,
                project_id.as_deref(),
                Some(&target.dir),
                Some(target.since),
                &target.uid,
                None,
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
            read.watched = arm_transcript_watch(watch.as_deref(), read.unchanged, &target.cmd, project_id.as_deref(), Some(&target.dir), Some(target.since), &target.uid, None, false);
            return read;
        }
        let own_read = subagent.is_none() && !helpers.is_empty();
        let version = if own_read { helpers.inner_version(version.as_deref()) } else { version };
        // A live helper is no file: the Reader's own clock rereads the tab.
        let watch = if own_read && helpers.live() > 0 { None } else { watch };
        let local = local_model == Some(true) && agent == "opencode";
        let mut read = if local {
            agent_transcript::local_opencode_transcript(
                project_id.as_deref(),
                tab_dir.as_deref(),
                since,
                Some(&session_id),
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
                thinking == Some(true),
            )
        } else {
            // The chats' read (`thinking`): every CLI's tool calls too.
            agent_transcript::agent_session_transcript_with(
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                since,
                &session_id,
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
                thinking == Some(true),
            )
        };
        read.watched = arm_transcript_watch(
            watch.as_deref(),
            read.unchanged,
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            since,
            &session_id,
            subagent.as_deref(),
            local,
        );
        if own_read {
            read = helpers.apply(read);
        }
        read
    })
    .await
    .unwrap_or_else(|_| AgentTranscript::unavailable("read_failed"))
}

/// Arm (or keep) the Reader's watch `watch` on what a read of this
/// conversation goes by (`services::transcript_watch`), answering whether it
/// is armed. A read answered `unchanged` went by the same files, so an armed
/// watch is kept as it is; any other read re-points it — which is how a
/// `/clear`'s new transcript is followed.
#[allow(clippy::too_many_arguments)]
fn arm_transcript_watch(
    watch: Option<&str>,
    unchanged: bool,
    agent: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    since: Option<i64>,
    session_id: &str,
    subagent: Option<&str>,
    local_model: bool,
) -> bool {
    use crate::services::{agent_transcript, transcript_watch};
    let Some(id) = watch.filter(|id| transcript_watch::valid_id(id)) else {
        return false;
    };
    if unchanged && transcript_watch::keep(id) {
        return true;
    }
    let targets = agent_transcript::tab_watch_targets(agent, project_id, tab_dir, since, session_id, subagent, local_model);
    transcript_watch::arm(id, targets)
}

/// [`arm_transcript_watch`] for `chat`, an earlier conversation of the tab's
/// folder the Reader shows.
#[allow(clippy::too_many_arguments)]
fn arm_stored_chat_watch(
    watch: Option<&str>,
    unchanged: bool,
    agent: &str,
    project_id: Option<&str>,
    tab_dir: Option<&str>,
    session_id: &str,
    chat: &str,
    subagent: Option<&str>,
) -> bool {
    use crate::services::{agent_transcript, transcript_watch};
    let Some(id) = watch.filter(|id| transcript_watch::valid_id(id)) else {
        return false;
    };
    if unchanged && transcript_watch::keep(id) {
        return true;
    }
    let targets = agent_transcript::stored_chat_watch_targets(agent, project_id, tab_dir, session_id, chat, subagent);
    transcript_watch::arm(id, targets)
}

/// Stop the Reader's watch `watch_id` (its pane hid, or it moved to another
/// conversation).
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn agent_transcript_unwatch(watch_id: String) {
    crate::services::transcript_watch::disarm(&watch_id);
}

/// Entries read for a next-prompt suggestion: enough for a long turn whole.
const NEXT_PROMPT_LIMIT: usize = 400;

/// The local-model "what's next" suggestion for the tab's newest turn
/// (`services::next_prompt`): `phase` `warm` feeds the turn so far to the
/// loopback Ollama while the agent works, `final` writes the one line the
/// user would likely type next once the turn has ended — cached per turn, one
/// run at a time per session; `complete` writes how `draft`, the prompt being
/// typed, goes on (`text` is what to append; an ended turn read a moment ago
/// is not read again). Takes `agent_tab_transcript`'s tab identity (`since`,
/// the launch moment of a fresh tab, is optional here) and no model: the
/// Suggestions role is resolved backend-side. Always answers with a status,
/// never an error.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_next_prompt(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    local_model: Option<bool>,
    remote_host: Option<String>,
    phase: String,
    since: Option<i64>,
    draft: Option<String>,
    ctx: Ctx,
) -> crate::services::next_prompt::NextPrompt {
    use crate::services::next_prompt::{complete_kept_blocking, desktop_key, Ask, NextPrompt, Phase, Status};
    let Some(phase) = Phase::parse(&phase) else {
        return NextPrompt::status(Status::Unavailable);
    };
    let local_model = local_model == Some(true);
    if phase == Phase::Warm && local_model {
        return NextPrompt::status(Status::Skipped);
    }
    let Some(key) = desktop_key(&agent, project_id.as_deref(), &session_id, tab_dir.as_deref(), since, remote_host.as_deref()) else {
        return NextPrompt::status(Status::Unavailable);
    };
    // A draft belongs to `complete` alone; the turn it goes on from is not
    // read again while the session's slot still holds it.
    let draft = draft.filter(|_| phase == Phase::Complete);
    if phase == Phase::Complete {
        let (key, agent, draft) = (key.clone(), agent.clone(), draft.clone());
        let kept = app_core::rt::spawn_blocking(move || {
            complete_kept_blocking(&Ask { key: &key, agent: &agent, phase, local_model, draft: draft.as_deref() })
        })
        .await;
        match kept {
            Ok(Some(answer)) => return answer,
            Ok(None) => {}
            Err(_) => return NextPrompt::status(Status::Unavailable),
        }
    }
    let transcript = agent_tab_transcript(
        agent.clone(),
        project_id,
        tab_dir,
        since,
        session_id,
        None,
        None,
        Some(NEXT_PROMPT_LIMIT),
        Some(local_model),
        None,
        None,
        remote_host,
        None,
        None,
        ctx,
    )
    .await;
    app_core::rt::spawn_blocking(move || {
        agent_next_prompt_blocking(&Ask { key: &key, agent: &agent, phase, local_model, draft: draft.as_deref() }, &transcript)
    })
    .await
    .unwrap_or_else(|_| NextPrompt::status(Status::Unavailable))
}

/// [`agent_next_prompt`]'s Ollama run, off the async runtime.
fn agent_next_prompt_blocking(
    ask: &crate::services::next_prompt::Ask<'_>,
    transcript: &crate::services::agent_transcript::AgentTranscript,
) -> crate::services::next_prompt::NextPrompt {
    crate::services::next_prompt::suggest_blocking(ask, transcript)
}

/// The files the tab's conversation — or `subagent`'s — changed, as the
/// diffs its CLI recorded (`services::agent_changes`): the desktop Reader's
/// Diffs tab. Takes `agent_tab_transcript`'s arguments; the phone reads the
/// same through `mobile_control::chat_changes`.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_tab_changes(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    since: Option<i64>,
    session_id: String,
    subagent: Option<String>,
    version: Option<String>,
    limit: Option<usize>,
    watch: Option<String>,
    local_model: Option<bool>,
    chat: Option<String>,
) -> crate::services::agent_changes::AgentChanges {
    use crate::services::agent_changes::{self, AgentChanges, DEFAULT_LIMIT};
    app_core::rt::spawn_blocking(move || {
        if let Some(chat) = chat {
            let mut read = agent_changes::stored_chat_changes(
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
            read.watched = arm_stored_chat_watch(
                watch.as_deref(),
                read.unchanged,
                &agent,
                project_id.as_deref(),
                tab_dir.as_deref(),
                &session_id,
                &chat,
                subagent.as_deref(),
            );
            return read;
        }
        // A local-model OpenCode tab's changes come from its own store and arm
        // no watch: `watched` stays false, so the panel keeps its 2 s poll.
        if local_model == Some(true) && agent == "opencode" {
            return agent_changes::local_opencode_changes(
                project_id.as_deref(),
                tab_dir.as_deref(),
                since,
                Some(&session_id),
                subagent.as_deref(),
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
        }
        // A helper's own handle: its conversation's changes, through its own CLI.
        let helpers = crate::services::tab_helpers::transcript::known_here(project_id.as_deref(), &session_id, crate::services::tab_helpers::transcript::Source::Window);
        if let Some(target) = subagent.as_deref().and_then(|token| helpers.target(token)) {
            let mut read = agent_changes::agent_session_changes(
                &target.cmd,
                project_id.as_deref(),
                Some(&target.dir),
                Some(target.since),
                &target.uid,
                None,
                version.as_deref(),
                limit.unwrap_or(DEFAULT_LIMIT),
            );
            read.watched = arm_transcript_watch(watch.as_deref(), read.unchanged, &target.cmd, project_id.as_deref(), Some(&target.dir), Some(target.since), &target.uid, None, false);
            return read;
        }
        let mut read = agent_changes::agent_session_changes(
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            since,
            &session_id,
            subagent.as_deref(),
            version.as_deref(),
            limit.unwrap_or(DEFAULT_LIMIT),
        );
        read.watched = arm_transcript_watch(
            watch.as_deref(),
            read.unchanged,
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            since,
            &session_id,
            subagent.as_deref(),
            false,
        );
        read
    })
    .await
    .unwrap_or_else(|_| AgentChanges::unavailable("read_failed"))
}

/// "Continue with another CLI": the tab's conversation, its cockpit notes and
/// its working tree written as `HANDOFF.md` in the scope's agent home
/// (`services::agent_cli_handoff`), answered as the path the next agent opens
/// (`~/handoff/cli-<id>/HANDOFF.md`) beside what is in it. The tab is named by
/// the identity `agent_tab_transcript` takes, plus `tab_id` (the saved tab's
/// stable id, for its notes); `target` is the binary of the CLI to continue
/// with, checked against the registry. `preview_only` writes nothing and
/// answers the counts alone. `summary_nonce` names the summary prompt the
/// dialog sent the tab: its answer goes into the file as the previous agent's
/// own summary. `until` names the message the file ends on, by the Chat's key
/// for it. An `Err` is a short code: `unknown_target`, `message_gone`,
/// `unsupported` (a remote host's tab, an unreadable CLI), `no_session`,
/// `no_transcript`, `read_failed`, or the text of a failed write.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn agent_cli_handoff_prepare(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    since: Option<i64>,
    session_id: String,
    local_model: Option<bool>,
    remote_host: Option<String>,
    tab_id: Option<String>,
    target: String,
    preview_only: bool,
    summary_nonce: Option<String>,
    until: Option<String>,
) -> Result<crate::services::agent_cli_handoff::Prepared, String> {
    app_core::rt::try_blocking("agent", move || {
        agent_cli_handoff_prepare_blocking(crate::services::agent_cli_handoff::Request {
            agent,
            project_id,
            tab_dir,
            since,
            session_id,
            local_model: local_model == Some(true),
            remote_host,
            tab_id,
            target,
            preview_only,
            summary_nonce,
            until,
        })
    })
    .await
}

fn agent_cli_handoff_prepare_blocking(
    request: crate::services::agent_cli_handoff::Request,
) -> Result<crate::services::agent_cli_handoff::Prepared, String> {
    let suffix = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0)
        & 0xffff) as u16;
    crate::services::agent_cli_handoff::prepare(&crate::storage::state_dir(), &request, chrono::Utc::now(), suffix)
}

/// How to take back the tab's last `/clear` (`services::agent_session::undo_clear_plan`):
/// Claude types `/resume <id>` of the conversation it ended; Codex has its
/// record pointed back at that conversation and is relaunched onto it. `None`
/// once there is nothing to undo, or for an agent this does not know — the
/// window relaunches the other resumable agents on their own resume flag.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_undo_clear(
    agent: String,
    project_id: Option<String>,
    session_id: String,
) -> Option<crate::services::agent_session::UndoClearPlan> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_session::undo_clear_plan(&agent, project_id.as_deref(), &session_id)
    })
    .await
    .ok()
    .flatten()
}

/// Whether the local agent tab launched as `agent` with key `session_id` in
/// `cwd` would, respawned now, resume the conversation it is in
/// (`services::agent_resume_pinned`): the window's stop sweep stops an idle tab
/// only then. Reads the CLI's stores under a short wait; no answer is `false`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_resume_pinned(agent: String, project_id: Option<String>, session_id: String, cwd: String) -> bool {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_sqlite::bounded(std::time::Duration::from_secs(3), move || {
            crate::services::agent_resume_pinned::resume_pinned(&agent, project_id.as_deref(), &session_id, &cwd)
        })
        .unwrap_or(false)
    })
    .await
    .unwrap_or(false)
}

/// The earlier conversations of the folder the tab launched as `agent` with
/// launch id `session_id` runs in (`services::agent_chats`): the Reader's
/// Resume menu, a page from the `offset`-th stored session on, newest first.
/// Never reaches the phone.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_chats(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    offset: Option<usize>,
    limit: Option<usize>,
) -> crate::services::agent_chats::ChatList {
    use crate::services::agent_chats;
    app_core::rt::spawn_blocking(move || {
        agent_chats::list_chats(
            &agent,
            project_id.as_deref(),
            tab_dir.as_deref(),
            &session_id,
            offset.unwrap_or(0),
            limit.unwrap_or(agent_chats::PAGE),
        )
    })
    .await
    .unwrap_or_default()
}

/// How to take the tab onto `chat`, one of its folder's earlier conversations
/// (`agent_tab_chats`): `agent_tab_undo_clear`'s two ways
/// (`services::agent_session::resume_chat_plan`). `None` when `chat` is not
/// one of the folder's chats, or the agent resumes none by id.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_resume_chat(
    agent: String,
    project_id: Option<String>,
    tab_dir: Option<String>,
    session_id: String,
    chat: String,
) -> Option<crate::services::agent_session::UndoClearPlan> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_chats::is_folder_chat(&agent, project_id.as_deref(), tab_dir.as_deref(), &session_id, &chat)
            .then_some(())?;
        crate::services::agent_session::resume_chat_plan(&agent, project_id.as_deref(), &session_id, &chat)
    })
    .await
    .ok()
    .flatten()
}

/// Take the conversation of the tab launched as `agent` with launch id
/// `session_id` from the folder `from` to `to`, another worktree of the
/// project (`services::agent_relocate`), before the window respawns the tab
/// there. The window has stopped the tab's CLI. `fresh` when the CLI cannot
/// take it along and starts a new one there.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_move_session(
    agent: String,
    project_id: String,
    session_id: String,
    from: String,
    to: String,
) -> Result<crate::services::agent_relocate::Moved, String> {
    app_core::rt::spawn_blocking(move || {
        crate::services::agent_relocate::move_session(&agent, &project_id, &session_id, &from, &to)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Take the conversation of a remote project's agent tab along when the tab
/// changes where it runs (`services::agent_host_move`): `from` and `to` are a
/// host id (`"primary"` or a worker's), unset for this machine. The window has
/// stopped the tab's terminal; `tmux_session` is the tab's session on a host,
/// ended here. `fresh` when the CLI cannot take it along and starts a new one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_tab_move_host(
    agent: String,
    project_id: String,
    session_id: String,
    from: Option<String>,
    to: Option<String>,
    tmux_session: Option<String>,
    ctx: Ctx,
) -> Result<crate::services::agent_relocate::Moved, String> {
    let pool = ctx.get::<crate::services::remote::RemotePoolState>();
    crate::services::agent_host_move::move_session(
        pool,
        &agent,
        &project_id,
        &session_id,
        from.as_deref(),
        to.as_deref(),
        tmux_session.as_deref(),
    )
    .await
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
async fn refine_antigravity_login(logins: &mut [crate::services::agent_auth::LoginStatus]) {
    use crate::services::antigravity_login as login;
    if !logins.iter().any(|l| l.id == login::AGENT_ID && l.signed_in) {
        return;
    }
    let check = antigravity_login_check().await;
    for row in logins.iter_mut().filter(|l| l.id == login::AGENT_ID) {
        row.signed_in = login::refine(row.signed_in, check);
    }
}

/// How each CLI whose sign-in depends on its version signs in on this host
/// ([`SignInWays`]): what the desktop's sign-in tabs read before they pick
/// `signInLaunch`'s launch. The phone reads the same answer from its status.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_sign_in_ways() -> SignInWays {
    sign_in_ways()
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

/// What version of each *installed* agent CLI is on this machine, against the
/// releases Tabtivity's flags and parsers were verified with.
///
/// Reported, never enforced: nothing here updates a CLI or refuses to launch
/// one. It exists so "somebody else's CLI moved under us" is a line in Manage
/// Agents (and in `cargo run --example agent_versions`) instead of a mystery
/// the next time a TUI parses wrong.
///
/// Only installed agents are probed, at most once a day per unchanged
/// executable (`PROBE_TTL`), all of them concurrently. `refresh` skips the
/// cache; that is what the panel's own re-check means. Each row carries the
/// CLI's last stored "Check for update", judged against this answer, so a card
/// shows it again without a request and a release since installed is not offered.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_versions(
    refresh: Option<bool>,
) -> Vec<crate::services::agent_versions::VersionReport> {
    use crate::services::{agent_latest, agent_versions as versions};

    let refresh = refresh.unwrap_or(false);
    let store = versions::load();
    let mut ready: std::collections::HashMap<&str, versions::VersionReport> =
        std::collections::HashMap::new();
    let mut probes = Vec::new();

    let installed = installed_specs();
    for (spec, path) in installed.iter().cloned() {
        // Installed, but nobody has checked what it answers: say so rather than
        // guessing a flag at a binary that may open a TUI instead.
        if !versions::is_supported(spec.id) {
            ready.insert(
                spec.id,
                versions::VersionReport::unread(spec.id, spec.label, true, None),
            );
            continue;
        }
        if !refresh {
            if let Some(seen) = store
                .get(spec.id)
                .filter(|seen| versions::fresh_for_path(seen, versions::PROBE_TTL, &path))
            {
                ready.insert(
                    spec.id,
                    versions::VersionReport::from_seen(spec.id, spec.label, seen, true),
                );
                continue;
            }
        }
        probes.push(tokio::spawn(async move {
            let result = probe_agent_version(spec, &path).await;
            (spec, path, result)
        }));
    }

    for probe in probes {
        let Ok((spec, path, result)) = probe.await else {
            continue;
        };
        // No fence to probe in: say so on the row, and keep it out of the
        // cache, so installing the fence is all the next read needs.
        if let Err(refusal) = &result {
            if crate::services::install_fence::is_refusal(refusal) {
                ready.insert(
                    spec.id,
                    versions::VersionReport::unread(spec.id, spec.label, true, Some(refusal.clone())),
                );
                continue;
            }
        }
        let seen = versions::remember(spec.id, result, &path);
        ready.insert(
            spec.id,
            versions::VersionReport::from_seen(spec.id, spec.label, &seen, false),
        );
    }

    // Registry order, so the rows line up with the Manage Agents list.
    let checks = agent_latest::load();
    installed
        .into_iter()
        .filter_map(|(spec, path)| {
            let mut report = ready.remove(spec.id)?;
            report.update = checks.get(spec.id).map(|checked| {
                let current = agent_latest::current_version(spec.id, &path, report.version.clone());
                agent_latest::UpdateReport::new(spec.id, current, checked)
            });
            Some(report)
        })
        .collect()
}

/// Ask installed CLIs' registries for their newest release — each Manage CLIs
/// card's "Check for update" (`id`), or every installed CLI when `id` is
/// `None`; the agent twin of `check_ollama_updates`. On a click (and once a
/// day without one, [`start_daily_update_check`]): one request per CLI that has a known registry, all at once, each settled on its
/// own so one registry being down costs only its row. The installed versions
/// are re-read first, so a CLI that updated itself since the last probe is not
/// offered the update it already has. Each answer is stored for `agent_versions`
/// to hand back.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn check_agent_updates(id: Option<String>) -> Vec<crate::services::agent_latest::UpdateReport> {
    check_updates_of(|spec_id| id.as_deref().is_none_or(|id| id == spec_id), true).await
}

/// Check the registries of the installed CLIs `wanted` picks, all at once, and
/// store each answer. `refresh` re-probes every installed version first (a
/// click: the CLI may have updated itself since); the daily check takes the
/// cached probes, which `agent_versions` re-reads whenever an executable
/// changed, rather than spawning every CLI once a day in the background.
async fn check_updates_of(
    wanted: impl Fn(&str) -> bool,
    refresh: bool,
) -> Vec<crate::services::agent_latest::UpdateReport> {
    use crate::services::agent_latest;

    let mut probed: std::collections::HashMap<String, Option<String>> = agent_versions(Some(refresh))
        .await
        .into_iter()
        .map(|report| (report.agent, report.version))
        .collect();
    let mut checks = Vec::new();
    let installed = installed_specs();
    for (spec, path) in installed.into_iter().filter(|(spec, _)| wanted(spec.id)) {
        let source = agent_latest::source_for(spec.id);
        let current = agent_latest::current_version(spec.id, &path, probed.remove(spec.id).flatten());
        checks.push(tokio::spawn(async move {
            let latest = match source {
                Some(source) => Some(agent_latest::fetch_latest(source).await),
                None => None,
            };
            (spec.id, current, latest)
        }));
    }

    let mut reports = Vec::new();
    for check in checks {
        let Ok((agent, current, latest)) = check.await else {
            continue;
        };
        let checked = agent_latest::remember(agent, latest);
        reports.push(agent_latest::UpdateReport::new(agent, current, &checked));
    }
    reports
}

/// The event every window hears after the daily check stored new answers; the
/// payload is the checked rows (`UpdateReport`), and a window re-reads
/// `agent_versions` for the whole picture.
pub const AGENT_UPDATES_CHECKED_EVENT: &str = "agent-updates-checked";

/// The event every window hears after the daily check stored a new answer for
/// Ollama's own release; no payload, a window re-reads `ollama_version_status`.
pub const OLLAMA_RELEASE_CHECKED_EVENT: &str = "ollama-release-checked";

/// The event every window hears after the daily check stored a new answer for
/// the app's own release; no payload, a window re-reads `app_release_status`.
pub const APP_RELEASE_CHECKED_EVENT: &str = "app-release-checked";

/// How long after launch the first daily check waits, so it never competes
/// with the window restoring its tabs.
const DAILY_CHECK_FIRST_DELAY: std::time::Duration = std::time::Duration::from_secs(90);

/// How often the daily check looks for a CLI whose last check is a day old.
/// Hourly, so a machine that sleeps or an app opened late still checks that day.
const DAILY_CHECK_TICK: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// Once a day per installed CLI, the "Check for update" a Manage CLIs card
/// offers, without the click: shortly after launch and then hourly, every
/// installed CLI with a known registry whose last check (clicked or not) is a
/// day old is asked ([`crate::services::agent_latest::due_agents`]), and so are
/// an installed Ollama ([`crate::commands::ollama::daily_release_check`]) and
/// the app's own release ([`crate::services::app_update::daily_release_check`]).
/// One request per due one, nothing else leaves the machine; nothing is installed. When
/// anything was asked, every window hears [`AGENT_UPDATES_CHECKED_EVENT`] and
/// re-reads the stored answers: the Models & agents menu and a new tab of the
/// CLI show them. Off with `Settings::daily_release_check` (Manage CLIs), read at
/// every tick: then nothing is asked until a click.
pub fn start_daily_update_check(ctx: CoreCtx) {
    app_core::rt::spawn(async move {
        tokio::time::sleep(DAILY_CHECK_FIRST_DELAY).await;
        loop {
            run_daily_update_check(&ctx).await;
            tokio::time::sleep(DAILY_CHECK_TICK).await;
        }
    });
}

/// Whether the user lets the app look up releases by itself
/// (`Settings::daily_release_check`, Manage CLIs). No settings file is the
/// default, on; a file that cannot be read counts as off, since the switch
/// cannot be told and a lookup is a request out.
fn release_check_enabled_in(path: &std::path::Path) -> bool {
    if !path.exists() {
        return crate::schema::Settings::default().daily_release_check();
    }
    crate::storage::read_json::<crate::schema::Settings>(path).is_ok_and(|settings| settings.daily_release_check())
}

async fn run_daily_update_check(ctx: &CoreCtx) {
    use crate::services::agent_latest;

    // The switch is read at every tick, so a change applies without a restart.
    // Off: neither Ollama's nor any CLI's registry is asked; a click still is.
    let on = app_core::rt::spawn_blocking(|| release_check_enabled_in(&crate::storage::settings_path()))
        .await
        .unwrap_or(false);
    if !on {
        return;
    }

    // Ollama's own release, beside the CLIs' (`commands::ollama`); windows
    // re-read it through `ollama_version_status`.
    if crate::commands::ollama::daily_release_check().await {
        ctx.emit(OLLAMA_RELEASE_CHECKED_EVENT, ());
    }

    // The app's own release (`services::app_update`); windows re-read it
    // through `app_release_status` and show the update card.
    if crate::services::app_update::daily_release_check().await {
        ctx.emit(APP_RELEASE_CHECKED_EVENT, ());
    }

    let installed = installed_specs();
    let store = agent_latest::load();
    let due: std::collections::HashSet<&str> = agent_latest::due_agents(
        &store,
        installed.iter().map(|(spec, _)| spec.id),
        crate::clock::now_secs(),
        agent_latest::DAILY_EVERY_SECS,
    )
    .into_iter()
    .collect();
    if due.is_empty() {
        return;
    }
    let reports = check_updates_of(|id| due.contains(id), false).await;
    ctx.emit(AGENT_UPDATES_CHECKED_EVENT, &reports);
}

/// Stop reminding the user that `agent`'s installed version has moved past what
/// Tabtivity was verified against.
///
/// Keyed by the version, not by a flag: the notice comes back on the *next*
/// release, which is the only time it has something new to say.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn dismiss_agent_version(agent: String, version: String) -> Result<(), String> {
    let spec = find_spec_by_id_or_bin(&agent).ok_or_else(|| format!("unknown agent: {agent}"))?;
    if version.trim().is_empty() {
        return Err("no version to dismiss".into());
    }
    crate::services::agent_versions::dismiss(spec.id, version.trim());
    Ok(())
}

/// `remembered_model_rows({ agent, scope })` → `{ title?, rows }`, what
/// `agent`'s own model picker drew last time in this build of it, in a session
/// of the same `scope` (`services::model_rows`), for a model sheet to list
/// while the session draws its picker; `null` when none. Never what another
/// scope's screen drew (gap 95).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remembered_model_rows(agent: String, scope: String) -> Option<crate::services::model_rows::Rows> {
    use crate::services::model_rows;
    app_core::rt::spawn_blocking(move || {
        let (id, source) = installed_source(&agent)?;
        model_rows::rows_in(&model_rows::store_path(), id, &scope, Some(&source))
    })
    .await
    .ok()
    .flatten()
}

/// `remember_model_rows({ agent, scope, rows: { title?, rows } })`: keep what
/// `agent`'s picker just drew for its installed build, under the `scope` of
/// the tab it was read in. A patch of that one entry.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn remember_model_rows(agent: String, scope: String, rows: crate::services::model_rows::Rows) -> Result<(), String> {
    use crate::services::model_rows;
    app_core::rt::spawn_blocking(move || {
        let (id, source) = installed_source(&agent).ok_or_else(|| format!("unknown agent: {agent}"))?;
        model_rows::remember_rows_in(&model_rows::store_path(), id, &scope, Some(&source), rows)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `model_catalog({ agent })` → `{ fetched, title?, rows, efforts }`, the model
/// list `agent` printed on its own in Tabtivity's probe home
/// (`services::model_catalog`), for a model sheet to list while the session
/// draws its picker; `null` when none is kept or the CLI has no listing.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn model_catalog(agent: String) -> Option<crate::services::model_catalog::Catalog> {
    use crate::services::model_catalog;
    app_core::rt::spawn_blocking(move || {
        let spec = crate::services::agent_registry::find_spec_by_id_or_bin(&agent)?;
        model_catalog::catalog_in(&model_catalog::store_path(), spec.id)
    })
    .await
    .ok()
    .flatten()
}

/// Whether Claude already trusts `cwd`, i.e. it will NOT open its "Is this a
/// project you created or one you trust?" dialog there.
///
/// The caller is a tab's auto-typed launch line (a flow's opening prompt or
/// slash command), which is submitted with a bare Enter. On that dialog, Enter confirms the highlighted
/// default — `No, exit` — so an agent tab opened in an untrusted folder killed
/// itself on launch. Answering the question is the user's alone; Tabtivity only
/// asks whether the question is coming, and stays quiet when it is.
/// Off the main thread: a `.claude.json` carries a scope's prompt history
/// and grows into the megabytes, and this is asked once per new Claude tab —
/// parsing it inline would jank the window at launch. `sandbox` and
/// `local_only` are accepted for older callers; the answer is the scope
/// home's either way (`services::agent_home`). A tab of a remote project
/// (`remote_host`: `primary` or a worker id; not `local_only`) runs Claude on
/// that host, whose own `.claude.json` answers
/// (`services::remote_transcript::claude_host_folder_trusted`): this machine's
/// trust for a folder at the same path made the tab answer the host's dialog
/// `No, exit` by itself. `host_model`: the tab runs on that machine's own
/// model server, in its `-agent-home-local` home (`local_runtime::host_spawn`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_folder_trusted(
    cwd: String,
    project_id: Option<String>,
    sandbox: Option<bool>,
    local_only: Option<bool>,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> bool {
    let _ = sandbox;
    if let (Some(project), false) = (project_id.as_deref(), local_only == Some(true)) {
        let pool = ctx.get::<crate::services::remote::RemotePoolState>();
        let host = remote_host.as_deref().unwrap_or(crate::services::remote::PRIMARY_HOST);
        if let Some(trusted) = crate::services::remote_transcript::claude_host_folder_trusted(pool, project, host, host_model == Some(true)).await {
            return trusted;
        }
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::sandbox::claude_folder_trusted(&cwd, project_id.as_deref())
    })
    .await
    .unwrap_or(false)
}

/// Every CLI's shared login as the Manage CLIs panel shows it
/// (`services::agent_auth`). Never a token.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_logins() -> Vec<crate::services::agent_auth::LoginStatus> {
    let mut logins = agent_logins_stored().await;
    refine_antigravity_login(&mut logins).await;
    logins
}

/// [`agent_logins`] as the stores hold them, before Antigravity's own say.
async fn agent_logins_stored() -> Vec<crate::services::agent_auth::LoginStatus> {
    app_core::rt::spawn_blocking(|| {
        let mut logins = crate::services::agent_auth::status();
        // Which CLIs start on a stored API key: read here, not in
        // `agent_auth::status_in`, whose tests stay keyring-free. With no CLI
        // switched on this reads no keychain entry at all.
        let ready = crate::services::agent_api_keys::ready_clis();
        // The ones a key could run, switched on or not: the ＋ menu's API
        // section. Only providers with a limit set are looked up.
        let keyable = crate::services::agent_api_keys::keyable_clis();
        // Of both, the ones whose provider is out of budget this month (or
        // has no limit): their keyed tabs are refused.
        let mut either = ready.clone();
        either.extend(keyable.iter().copied().filter(|id| !ready.contains(id)));
        let blocked = crate::services::agent_api_keys::budget_blocked_clis(&either);
        for login in &mut logins {
            login.api_key = ready.contains(&login.id.as_str());
            login.api_key_saved = keyable.contains(&login.id.as_str());
            login.api_budget_reached = blocked.contains(&login.id.as_str());
        }
        logins
    })
    .await
    .unwrap_or_default()
}

/// The provider API keys and the CLIs switched on for them
/// (`services::agent_api_keys`), for Manage CLIs. Never a key.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_keys_status() -> Result<crate::services::agent_api_keys::ApiKeyStatus, String> {
    app_core::rt::blocking("agent", crate::services::agent_api_keys::status).await
}

/// The pending "the API proxy's remembered port is taken" notice
/// (`services::api_proxy_port`), if the last start left one. Cheap: one small
/// file, no keychain.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn api_proxy_port_notice() -> Option<crate::services::api_proxy_port::PortNotice> {
    crate::services::api_proxy_port::read_notice()
}

/// The user saw the notice: forget it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn api_proxy_port_notice_ack() {
    crate::services::api_proxy_port::ack_notice();
}

fn api_key_provider(provider: &str) -> Result<crate::services::agent_api_keys::Provider, String> {
    crate::services::agent_api_keys::Provider::from_id(provider)
        .ok_or_else(|| format!("unknown API key provider: {provider}"))
}

/// What saving a key came to: saved, or an Anthropic key that is not scoped
/// to a workspace and could not be given one by itself — nothing is saved
/// until the user picks one of `workspaces` (or types an id, when the key
/// could list none) and saves again with it.
#[derive(Debug, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ApiKeySave {
    Saved,
    PickWorkspace { workspaces: Vec<crate::services::api_proxy::Workspace> },
}

/// Save `provider`'s API key in the OS keychain, with the workspace an
/// Anthropic key that is not scoped to one names (`workspace`, or the only
/// one it lists). A locked or missing keyring refuses (its own message);
/// there is no other place a key is kept. A key is only saved beside a
/// monthly token limit (`Settings::agent_api_token_limits`, written first by
/// Manage CLIs): refused without one. A key the provider refuses
/// (`api_proxy::check_key`) is not saved.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_key_set(provider: String, key: String, workspace: Option<String>) -> Result<ApiKeySave, String> {
    use crate::services::api_proxy::KeyCheck;
    let provider = api_key_provider(&provider)?;
    app_core::rt::try_blocking("agent", move || crate::services::agent_api_keys::require_limit(provider)).await?;
    let key = key.trim().to_string();
    let workspace = workspace.map(|w| w.trim().to_string()).filter(|w| !w.is_empty());
    let workspace = match crate::services::api_proxy::check_key(provider, &key, workspace.as_deref()).await? {
        KeyCheck::Save { workspace } => workspace,
        KeyCheck::PickWorkspace(workspaces) => return Ok(ApiKeySave::PickWorkspace { workspaces }),
    };
    app_core::rt::try_blocking("agent", move || {
        crate::services::agent_api_keys::set_key(provider, Some(&key), workspace.as_deref())
    })
    .await?;
    Ok(ApiKeySave::Saved)
}

/// Remove `provider`'s API key (and its workspace) from the OS keychain. A
/// custom endpoint's slot is refused: dropping only its key would leave an
/// endpoint that can never run, so the UI's Remove goes through
/// `agent_api_custom_endpoint_remove` (key, endpoint and limit together).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_key_clear(provider: String) -> Result<(), String> {
    let provider = api_key_provider(&provider)?;
    if provider.is_custom() {
        return Err("a custom endpoint's key is removed together with the endpoint: use Remove endpoint".into());
    }
    app_core::rt::try_blocking("agent", move || crate::services::agent_api_keys::set_key(provider, None, None))
        .await
}

/// Add a custom OpenAI-compatible endpoint for OpenCode
/// (`agent_api_keys::add_custom`): checks the base URL and the key against
/// `GET <base>/models`, picks the slot, saves the endpoint, its monthly token
/// limit (`limitTokens`, billed tokens) and the key (keychain only). The
/// answer is the saved endpoint, its model list possibly empty.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_custom_endpoint_add(
    label: String,
    base_url: String,
    key: String,
    limit_tokens: u64,
) -> Result<crate::schema::settings::CustomEndpoint, String> {
    crate::services::agent_api_keys::add_custom(label, base_url, key, limit_tokens).await
}

/// Remove custom endpoint `slot`: its key, the endpoint and its limit.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_custom_endpoint_remove(slot: u8) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_api_keys::remove_custom(slot)).await
}

/// Fetch custom endpoint `slot`'s model list again with its stored key.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_custom_endpoint_refresh_models(
    slot: u8,
) -> Result<crate::schema::settings::CustomEndpoint, String> {
    crate::services::agent_api_keys::refresh_custom(slot).await
}

/// Copy this computer's login files for `id` into Tabtivity's store — the one
/// safe direction — and link them into every agent home. Returns how many
/// files were taken.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_import(id: String) -> Result<usize, String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_auth::import_from_user_home(&id))
        .await
}

/// Forget the shared login of `id` everywhere.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_sign_out(id: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_auth::sign_out(&id)).await
}

/// Claude's saved long-lived token (`services::claude_token`): whether one is
/// saved and in use. Never the token.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_token_status() -> Result<crate::services::claude_token::ClaudeTokenStatus, String> {
    app_core::rt::try_blocking("agent", || Ok(crate::services::claude_token::status())).await
}

/// Run `claude doctor` in the probe home and read its "API connectivity"
/// section (`services::claude_doctor`): whether the API answers from this
/// machine, with the HTTP status or the error, or why nothing was tested.
/// A Claude older than 2.1.331 prints no such section (`verdict: missing`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_api_check() -> Result<crate::services::claude_doctor::ApiCheck, String> {
    crate::services::claude_doctor::check().await
}

/// Save a token `claude setup-token` printed (pasted by the user).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_token_save(token: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::claude_token::save(&token)).await
}

/// Forget the saved token.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_token_clear() -> Result<(), String> {
    app_core::rt::try_blocking("agent", crate::services::claude_token::clear).await
}

/// Sign OpenCode out of one scope whose database the startup sweep flagged as
/// holding a `wellknown` source (`agent_auth::sign_out_scope`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_scope_sign_out(scope: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_auth::sign_out_scope(&scope)).await
}

/// On a hosted server: run `id`'s agents on the administrator's API key
/// (`on`) or on the user's own login (hosted plan §5.2). The user's own
/// choice, per CLI; refused off a server, for a CLI that takes no key by
/// environment, and (switching on) when no key is on offer.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_use_admin_key(id: String, on: bool) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::server::agent_keys::choose(&id, on))
        .await
}

/// The Tabtivity-wide agent config layer (`services::agent_global`): where it is
/// and how many files it holds.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_status() -> Result<crate::services::agent_global::LayerStatus, String> {
    app_core::rt::blocking("agent", crate::services::agent_global::status).await
}

/// Fill the Tabtivity-wide layer from the user's own `~/.claude`, `~/.codex` and
/// `~/.gemini`; every agent home picks it up at its next tab start.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_import() -> Result<crate::services::agent_global::ImportReport, String> {
    app_core::rt::blocking("agent", crate::services::agent_global::import_from_user_home).await?
        .map_err(|e| e.to_string())
}

/// The first-start question of a fresh install (`services::agent_import_offer`):
/// whether it is open, and which logins and config folders this computer
/// holds to import. Names only, never a login's content.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_import_offer() -> Result<crate::services::agent_import_offer::Offer, String> {
    app_core::rt::blocking("agent", crate::services::agent_import_offer::offer).await
}

/// The user's answer to it: import the ticked logins (registry ids) and, with
/// `config`, the config layer. Closes the question whatever was ticked.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_import_offer_answer(
    logins: Vec<String>,
    config: bool,
) -> Result<crate::services::agent_import_offer::Outcome, String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_import_offer::answer(&logins, config))
        .await
}

/// The Manage CLIs switch for Codex auto-review in the Tabtivity-wide layer;
/// every Codex tab picks it up at its next start.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_set_codex_auto_review(enabled: bool) -> Result<(), String> {
    app_core::rt::blocking("agent", move || crate::services::agent_global::set_codex_auto_review(enabled))
        .await?
        .map_err(|e| e.to_string())
}

/// The Manage CLIs switch for OpenCode's cache warming in the Tabtivity-wide
/// layer; every OpenCode tab picks it up at its next start.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_set_opencode_warming(enabled: bool) -> Result<(), String> {
    app_core::rt::blocking("agent", move || crate::services::agent_global::set_opencode_warming(enabled))
        .await?
        .map_err(|e| e.to_string())
}

/// Open the Tabtivity-wide layer's folder in the file manager, creating it first.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_open() -> Result<(), String> {
    app_core::rt::try_blocking("agent", || {
        let dir = crate::services::agent_global::ensure_dir().map_err(|e| e.to_string())?;
        opener::open(&dir).map_err(|e| e.to_string())
    })
    .await
}

/// Extensions an exported conversation may be saved under.
const SESSION_EXPORT_EXTENSIONS: [&str; 5] = ["md", "markdown", "txt", "html", "htm"];
/// The largest export written: a thousand entries at their read bounds
/// stay well under it.
const MAX_SESSION_EXPORT_BYTES: usize = 32 * 1024 * 1024;

/// Write the Prompts panel's export (the whole session as Markdown or as a
/// chat-looking HTML page, or only the user's prompts, rendered by the renderer) to the path the user picked
/// in the save dialog. The renderer's file writers are confined to the known
/// roots; this is the calendar export's narrow door (`calendar_write_ics`)
/// for a text file instead: a Markdown, text or HTML extension only, a size cap,
/// and never through a link.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_session_export_write(path: String, content: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || session_export_write_blocking(&path, &content)).await
}

fn session_export_write_blocking(path: &str, content: &str) -> Result<(), String> {
    let target = std::path::PathBuf::from(path);
    if !target.is_absolute() {
        return Err("export path must be absolute".to_string());
    }
    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if !SESSION_EXPORT_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "not a text file: expected one of {}, got '{}'",
            SESSION_EXPORT_EXTENSIONS.join(", "),
            if ext.is_empty() { "no extension" } else { &ext }
        ));
    }
    if content.len() > MAX_SESSION_EXPORT_BYTES {
        return Err(format!("export too large ({} bytes; limit {MAX_SESSION_EXPORT_BYTES})", content.len()));
    }
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if !meta.file_type().is_file() {
            return Err("the export path is not a regular file".to_string());
        }
    }
    std::fs::write(&target, content).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clearing_the_key_of_a_custom_endpoint_is_refused_and_points_at_remove() {
        // Refused before any keychain access: dropping only the key would
        // strand an endpoint that can never run.
        let refused = app_core::rt::block_on(agent_api_key_clear("custom-3".into())).expect_err("refused");
        assert!(refused.contains("Remove endpoint"), "{refused}");
        // An id that is no slot keeps its own error.
        let unknown = app_core::rt::block_on(agent_api_key_clear("custom-9".into())).expect_err("unknown");
        assert!(unknown.contains("unknown API key provider"), "{unknown}");
    }

    #[test]
    fn a_session_export_writes_only_a_text_file_and_never_through_a_link() {
        let dir = tempfile::tempdir().expect("tempdir");
        let md = dir.path().join("session.md");
        session_export_write_blocking(&md.to_string_lossy(), "# hi\n").expect("md is written");
        let html = dir.path().join("session.html");
        session_export_write_blocking(&html.to_string_lossy(), "<!doctype html>").expect("html is written");
        assert_eq!(std::fs::read_to_string(&md).expect("read back"), "# hi\n");
        // An existing export is overwritten (the save dialog asked).
        session_export_write_blocking(&md.to_string_lossy(), "again").expect("overwrite");
        assert_eq!(std::fs::read_to_string(&md).expect("read back"), "again");
        for refused in ["key", "config.json", "session"] {
            let path = dir.path().join(refused);
            assert!(session_export_write_blocking(&path.to_string_lossy(), "x").is_err(), "{refused}");
            assert!(!path.exists());
        }
        assert!(session_export_write_blocking("session.md", "x").is_err(), "a relative path is refused");
        // A folder named like an export is not written over.
        let folder = dir.path().join("folder.md");
        std::fs::create_dir(&folder).expect("mkdir");
        assert!(session_export_write_blocking(&folder.to_string_lossy(), "x").is_err());
        #[cfg(unix)]
        {
            let outside = dir.path().join("victim.txt");
            std::fs::write(&outside, "keep").expect("write");
            let link = dir.path().join("link.md");
            std::os::unix::fs::symlink(&outside, &link).expect("symlink");
            assert!(session_export_write_blocking(&link.to_string_lossy(), "x").is_err());
            assert_eq!(std::fs::read_to_string(&outside).expect("read"), "keep");
        }
    }

    #[test]
    fn the_generated_agent_cli_table_ts_is_current() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("src")
            .join("lib")
            .join("agents")
            .join("agentCliTable.ts");
        let expected = agent_cli_table_ts();
        if std::env::var_os("UPDATE_AGENT_CLI_TABLE").is_some() {
            std::fs::write(&path, &expected).expect("write agentCliTable.ts");
        }
        // Compared without carriage returns: a Windows checkout may convert.
        let actual = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
        assert_eq!(
            actual, expected,
            "src/lib/agents/agentCliTable.ts is stale; regenerate with\n  UPDATE_AGENT_CLI_TABLE=1 cargo test --manifest-path src-tauri/Cargo.toml -q --lib -- the_generated_agent_cli_table_ts_is_current"
        );
    }

    #[test]
    fn resume_args_come_from_the_registry() {
        assert_eq!(resume_args_for_bin("claude", "abc"), Some(vec!["--resume".to_string(), "abc".to_string()]));
        assert_eq!(resume_args_for_bin("codex", "abc"), Some(Vec::new()));
        assert_eq!(resume_args_for_bin("gemini", "abc"), Some(vec!["--resume".to_string(), "latest".to_string()]));
        assert_eq!(resume_args_for_bin("agy", "abc"), Some(vec!["--continue".to_string()]));
        assert_eq!(resume_args_for_bin("muse", "abc"), Some(vec!["resume".to_string(), "--last".to_string()]));
        assert_eq!(resume_args_for_bin("aider", "abc"), None);
        assert_eq!(resume_args_for_bin("not-an-agent", "abc"), None);
        assert!(is_resumable_bin("droid"));
        assert!(!is_resumable_bin("kiro-cli"));
        // Every bin and id is unique: a tab's `cmd` names one agent.
        let bins: std::collections::HashSet<_> = AGENTS.iter().map(|a| a.bin).collect();
        let ids: std::collections::HashSet<_> = AGENTS.iter().map(|a| a.id).collect();
        assert_eq!(bins.len(), AGENTS.len());
        assert_eq!(ids.len(), AGENTS.len());
    }

    #[test]
    fn every_warmup_recipe_names_a_registry_agent_and_puts_the_message_last() {
        for (id, args) in WARMUPS {
            let spec = find_spec(id).unwrap_or_else(|| panic!("warm-up recipe for unknown agent {id}"));
            let argv = warmup_argv(spec, "Test").expect("recipe resolves");
            assert_eq!(argv.len(), args.len() + 1, "{id}");
            assert_eq!(argv.last().map(String::as_str), Some("Test"), "{id}");
            assert_eq!(&argv[..args.len()], *args, "{id}");
            assert!(args.iter().all(|a| !a.is_empty()), "{id}: empty arg");
        }
    }

    /// Gap 93: an update verb runs only on a copy in the install home; a copy
    /// elsewhere gets the installer (a fresh copy in the install home) instead.
    #[test]
    fn the_update_verb_runs_only_on_a_binary_in_the_install_home() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("install");
        let host = tmp.path().join("host");
        for dir in [&root.join(".local").join("bin"), &host] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let ours = root.join(".local").join("bin").join("agy");
        let theirs = host.join("agy");
        std::fs::write(&ours, b"").unwrap();
        std::fs::write(&theirs, b"").unwrap();

        assert!(update_target_in(&ours, &root));
        assert!(!update_target_in(&theirs, &root));
        // A launcher in the install home that links to a copy elsewhere is that copy.
        #[cfg(unix)]
        {
            let link = root.join(".local").join("bin").join("agy-link");
            std::os::unix::fs::symlink(&theirs, &link).unwrap();
            assert!(!update_target_in(&link, &root));
        }
        // A sibling folder sharing the prefix is not inside.
        let near = tmp.path().join("install-other");
        std::fs::create_dir_all(&near).unwrap();
        std::fs::write(near.join("agy"), b"").unwrap();
        assert!(!update_target_in(&near.join("agy"), &root));
    }

    /// Gap 93: a probe command carries the probe home, and none of the
    /// variables that would point the CLI at the user's own config.
    #[cfg(unix)]
    #[test]
    fn a_probe_command_runs_with_the_probe_home_as_home() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path();
        let cwd = state.join("agent-cron");
        std::fs::create_dir_all(&cwd).unwrap();
        let home = crate::services::agent_home::prepare_probe_home_in(state, &cwd).unwrap().dir;
        let claude = find_spec("claude").expect("claude in registry");

        let mut cmd = crate::paths::command_no_window("sh");
        cmd.env("HOME", "/the/users/real/home").env("CLAUDE_CONFIG_DIR", "/the/users/real/.claude");
        cmd.args(["-c", "printf '%s|%s' \"$HOME\" \"${CLAUDE_CONFIG_DIR-unset}\""]);
        apply_probe_home(&mut cmd, claude, &home);
        let out = cmd.output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout), format!("{}|unset", home.display()));
    }

    /// Gap 93 and the install fence's Phase 2: every probe of an installed CLI
    /// goes through the probe home *and* the probe fence, on a command that
    /// already holds its arguments (the fence is built from them), and spawns
    /// only what the fence returned. A source scan, as for the other spawn
    /// paths: the spawn itself needs a real CLI.
    #[test]
    fn usage_version_warmup_models_and_doctor_spawns_use_the_probe_fence() {
        fn body<'a>(src: &'a str, head: &str) -> &'a str {
            let start = src.find(head).unwrap_or_else(|| panic!("{head} not found"));
            let end = src[start..].find("\n}\n").map_or(src.len(), |e| start + e);
            &src[start..end]
        }
        let this = include_str!("agents.rs");
        let registry = include_str!("../services/agent/agent_registry.rs");
        let catalog = include_str!("../services/agent/model_catalog.rs");
        let doctor = include_str!("../services/agent/claude_doctor.rs");
        for (what, text) in [
            ("agent_warmup", body(this, "pub async fn agent_warmup(")),
            ("agent_usage", body(this, "pub async fn agent_usage(")),
            ("antigravity_login_check", body(this, "async fn antigravity_login_check(")),
            ("probe_agent_version", body(registry, "pub(crate) async fn probe_agent_version(")),
            ("model_catalog::list", body(catalog, "async fn list(")),
            ("claude_doctor::check", body(doctor, "pub async fn check(")),
        ] {
            let fence = text.find("into_probe_fence(").unwrap_or_else(|| panic!("{what} must run in the probe fence"));
            // Arguments, environment and directory go on before the fence; the
            // command that comes back is only given its pipes.
            let arguments = text.find(".arg").unwrap_or_else(|| panic!("{what} sets its arguments"));
            assert!(arguments < fence, "{what} must set its arguments before it is fenced");
            for spawn in [".spawn()", ".output()", ".status()"] {
                if let Some(at) = text.find(spawn) {
                    assert!(fence < at, "{what} runs a command that was not fenced ({spawn})");
                }
            }
            assert!(!text.contains("into_probe_home("), "{what} still uses the unfenced probe home");
        }
        // The one place a probe's command is wrapped.
        let fenced = body(registry, "pub(crate) async fn into_probe_fence(");
        assert!(fenced.contains("prepare_probe_home(") && fenced.contains("wrap_probe("));
        assert!(!registry.contains("fn into_probe_home"), "the unfenced entry is gone");
    }

    /// Antigravity's quota is asked only of an `agy` that has the 1.5.29 JSON and
    /// only with a login stored; the gate runs before the cache and any spawn.
    #[test]
    fn antigravity_usage_is_never_asked_without_a_login_or_an_old_enough_cli() {
        let spec = find_spec("antigravity").unwrap();
        let old = antigravity_usage_refusal(spec, false, true).unwrap();
        assert_eq!((old.code.as_deref(), old.supported), (Some("no_usage_readout"), false));
        let unknown_version_and_no_login = antigravity_usage_refusal(spec, false, false).unwrap();
        assert_eq!(unknown_version_and_no_login.code.as_deref(), Some("no_usage_readout"));
        let signed_out = antigravity_usage_refusal(spec, true, false).unwrap();
        assert_eq!((signed_out.code.as_deref(), signed_out.supported), (Some("signed_out"), true));
        assert_eq!(signed_out.error.as_deref(), Some(crate::services::agent_usage::SIGNED_OUT_MESSAGE));
        assert!(signed_out.raw.is_none());
        assert!(antigravity_usage_refusal(spec, true, true).is_none());

        let this = include_str!("agents.rs");
        let start = this.find("pub async fn agent_usage(").unwrap();
        let body = &this[start..start + this[start..].find("\n}\n").unwrap()];
        let gate = body.find("antigravity_usage_refusal(").expect("agent_usage applies the gate");
        for later in ["read_lock(", "cached_within(", "into_probe_fence(", ".spawn()"] {
            assert!(gate < body.find(later).unwrap(), "the gate comes before {later}");
        }
    }

    /// `agy login --status` is asked only of an `agy` that has `login`, only with
    /// a login stored, after the cache, in the probe fence and under a timeout;
    /// its words only reach `from_run`, and only a signed-out answer changes a row.
    #[test]
    fn antigravity_login_is_never_asked_without_a_login_a_new_enough_cli_or_the_fence() {
        let this = include_str!("agents.rs");
        let start = this.find("async fn antigravity_login_check(").unwrap();
        let body = &this[start..start + this[start..].find("\n}\n").unwrap()];
        let order = [
            "antigravity_has_login_command()",
            "fingerprint_in(",
            "read_lock()",
            "remembered(",
            "into_probe_fence(",
            "CHECK_TIMEOUT",
            ".spawn()",
            "remember(&fingerprint",
        ];
        let at: Vec<usize> = order.iter().map(|part| body.find(part).unwrap_or_else(|| panic!("{part} missing"))).collect();
        assert!(at.windows(2).all(|pair| pair[0] < pair[1]), "the gates come before the spawn, in order: {at:?}");
        assert_eq!(body.matches("stderr)").count(), 1, "what the CLI prints is only compared, in from_run");
        assert!(!body.contains(".stdout)") && !body.contains("println!"));
        // The quota read's own "sign in" is checked the same way.
        let usage = fn_body(this, "pub async fn agent_usage(");
        assert!(usage.contains("login::usage_failure(code, error, antigravity_login_check().await)"));
        assert!(body.contains("STATUS_ARGV"));
        // Both views that show a login apply it, after the store's own answer.
        for (what, head) in [("agent_logins", "pub async fn agent_logins("), ("agent_overview", "pub async fn agent_overview(")] {
            let at = this.find(head).unwrap();
            let text = &this[at..at + this[at..].find("\n}\n").unwrap()];
            assert!(text.contains("refine_antigravity_login("), "{what} applies the CLI's own say");
        }
    }

    /// A row that is not signed in is never asked about: the CLI is not started.
    #[tokio::test]
    async fn a_row_that_is_signed_out_stays_so_without_asking_the_cli() {
        let row = |id: &str, signed_in: bool| crate::services::agent_auth::LoginStatus {
            id: id.to_string(), signed_in, account: None, login_changed_at: None, importable: false, blocked: None, shared: true,
            admin_key_capable: false, admin_key_offered: false, uses_admin_key: false,
            api_key: false, api_budget_reached: false, api_key_saved: false, wellknown_homes: Vec::new(),
        };
        let mut logins = vec![row("antigravity", false), row("claude", true)];
        refine_antigravity_login(&mut logins).await;
        assert!(!logins[0].signed_in && logins[1].signed_in);
    }

    /// The text of the `fn` whose signature starts with `head`, up to its
    /// closing brace at column 0.
    fn fn_body<'a>(src: &'a str, head: &str) -> &'a str {
        let start = src.find(head).unwrap_or_else(|| panic!("{head} not found"));
        let end = src[start..].find("\n}\n").map_or(src.len(), |e| start + e);
        &src[start..end]
    }

    /// No installer, update verb or removal of a copy in the install home
    /// runs unfenced: each builder hands its `Command` to `into_install_fence`
    /// and spawns nothing itself, and `run_installer` spawns only what a
    /// builder returned. A source scan, since a real vendor installer must
    /// never run in a test (`services::install_fence` has the process tests).
    #[test]
    fn every_command_run_installer_spawns_comes_from_into_install_fence() {
        let this = include_str!("agents.rs");
        let production = &this[..this.find("#[cfg(test)]").unwrap()];
        for head in [
            "fn installer_command(",
            "fn update_command(",
            "fn npm_uninstall_command(",
        ] {
            let body = fn_body(production, head);
            assert!(body.contains("into_install_fence("), "{head} must wrap its command in the fence");
            for spawn in [".spawn()", ".output()", ".status()"] {
                assert!(!body.contains(spawn), "{head} must only build a command, not run it ({spawn})");
            }
        }
        // `update_command`'s verb is the one command it builds itself.
        let update = fn_body(production, "fn update_command(");
        assert_eq!(update.matches("command_no_window(").count(), 1);
        assert!(update.find("command_no_window(").unwrap() < update.rfind("into_install_fence(").unwrap());

        let run = fn_body(production, "fn run_installer(");
        assert_eq!(run.matches(".spawn()").count(), 1, "one spawn, of the builder's command");
        assert!(run.contains("command(spec, &tmp)?"), "the spawned command is the builder's");
        for own in ["command_no_window(", "Command::new(", "tokio::process"] {
            assert!(!run.contains(own), "run_installer must not build a command itself ({own})");
        }
        assert!(!production.contains("fn into_install_home"), "the unfenced helper is gone");
    }

    /// An agent CLI's installer script (the registry's one-line command) is
    /// spawned in this module only: no other `commands/` module builds a shell
    /// from it or from a vendor install script. Ollama's own install and
    /// upgrade (`commands/ollama`) are the documented exception: a root-owned
    /// system service, not an agent CLI, installed from a terminal tab.
    #[test]
    fn no_other_command_module_runs_an_installer_script() {
        fn walk(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if path.is_dir() {
                    if name != "tests" && name != "ollama" {
                        walk(&path, out);
                    }
                } else if name.ends_with(".rs") && name != "tests.rs" && name != "ollama.rs" && name != "agents.rs" {
                    out.push(path);
                }
            }
        }
        let mut files = Vec::new();
        walk(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("commands"), &mut files);
        assert!(files.len() > 40, "the scan must see the commands modules");
        let needles = [
            "install_cmd",
            "installer_shell_line",
            "manual_install_cmd(",
            "| bash",
            "| sh\"",
            "| iex",
            "install.sh",
            "install.ps1",
        ];
        for file in files {
            let text = std::fs::read_to_string(&file).unwrap();
            let production = &text[..text.find("#[cfg(test)]").unwrap_or(text.len())];
            for (n, line) in production.lines().enumerate() {
                if line.trim_start().starts_with("//") {
                    continue;
                }
                for needle in needles {
                    assert!(
                        !line.contains(needle),
                        "{}:{} runs or names an installer script ({needle}); agent installers are spawned only by commands/agents.rs through the install fence",
                        file.display(),
                        n + 1
                    );
                }
            }
        }
    }

    /// The daily release check's switch: absent is on, only an explicit false
    /// is off, an unreadable file is off, and an old `agent_limit_auto_handoff`
    /// beside it changes nothing.
    #[test]
    fn the_release_check_switch_reads_absent_as_on_and_false_as_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        assert!(release_check_enabled_in(&path), "no settings file: the default, on");
        for (json, want) in [
            ("{}", true),
            (r#"{"daily_release_check":true}"#, true),
            (r#"{"daily_release_check":false}"#, false),
            (r#"{"agent_limit_auto_handoff":true}"#, true),
            ("{not json", false),
        ] {
            std::fs::write(&path, json).unwrap();
            assert_eq!(release_check_enabled_in(&path), want, "{json}");
        }
    }

    /// The tick reads the switch before it asks Ollama or any registry, and
    /// those requests have no other background caller.
    #[test]
    fn the_daily_tick_reads_the_switch_before_any_request() {
        let this = include_str!("agents.rs");
        let start = this.find("async fn run_daily_update_check(").expect("tick");
        let end = this[start..].find("\n}\n").map_or(this.len(), |e| start + e);
        let tick = &this[start..end];
        let gate = tick.find("release_check_enabled_in(").expect("the tick reads the switch");
        assert!(gate < tick.find("ollama::daily_release_check().await").unwrap());
        assert!(gate < tick.find("app_update::daily_release_check().await").unwrap());
        assert!(gate < tick.find("check_updates_of(").unwrap());
        assert!(tick.contains("if !on {\n        return;"));
        let production = &this[..this.find("#[cfg(test)]").unwrap()];
        assert_eq!(production.matches("ollama::daily_release_check().await").count(), 1);
        assert_eq!(production.matches("app_update::daily_release_check().await").count(), 1);
        // The app's lookup has no other caller either.
        let service = include_str!("../services/app_update.rs");
        let service = &service[..service.find("#[cfg(test)]").unwrap()];
        assert_eq!(service.matches("daily_release_check().await").count(), 0);
        assert_eq!(production.matches("run_daily_update_check(&ctx)").count(), 1);
    }

    #[test]
    fn warmup_is_refused_for_agents_without_a_known_print_mode() {
        let aider = find_spec("aider").expect("aider in registry");
        assert!(warmup_args(aider).is_none());
        assert!(warmup_argv(aider, "Test").is_none());
        let claude = find_spec("claude").expect("claude in registry");
        assert_eq!(
            warmup_argv(claude, "Test").unwrap(),
            vec!["-p".to_string(), "Test".to_string()]
        );
        assert_eq!(
            warmup_argv(find_spec("codex").unwrap(), "Test").unwrap(),
            vec!["exec", "--skip-git-repo-check", "Test"]
        );
    }

    #[test]
    fn warmup_resolves_an_agent_by_id_or_by_binary() {
        assert_eq!(find_spec_by_id_or_bin("antigravity").map(|s| s.id), Some("antigravity"));
        assert_eq!(find_spec_by_id_or_bin("agy").map(|s| s.id), Some("antigravity"));
        assert_eq!(find_spec_by_id_or_bin("claude").map(|s| s.id), Some("claude"));
        assert!(find_spec_by_id_or_bin("not-an-agent").is_none());
    }

    #[test]
    fn installed_specs_answers_as_the_single_resolver_does() {
        let installed = installed_specs();
        for spec in AGENTS {
            let found = installed.iter().find(|(s, _)| s.id == spec.id).map(|(_, path)| path.clone());
            assert_eq!(found, resolve_spec_path(spec), "{}", spec.id);
        }
    }

    #[test]
    fn a_path_lookup_finds_a_cli_in_its_install_home() {
        let home = tempfile::tempdir().unwrap();
        let spec = find_spec("claude").unwrap();
        let path = home.path().join(spec.extra_paths[0]);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "").unwrap();
        let lookup = crate::paths::PathLookup::current();
        let homes = [home.path().to_path_buf()];
        assert_eq!(spec_path_in_homes(spec, &homes, &|p| lookup.exists(p)), Some(path));
        let other = find_spec("codex").unwrap();
        assert_eq!(spec_path_in_homes(other, &homes, &|p| lookup.exists(p)), None);
    }

    /// Vibe is detected by the registry like every CLI, with no probe of its
    /// own (`vibe_is_installed` is gone): the user's own `~/.local/bin/vibe`,
    /// which the vendor script and `uv tool install` write, still counts, and
    /// so does a copy in Tabtivity's install home. Its install location is the
    /// first of the two homes the registry reads.
    #[test]
    fn a_vibe_in_the_users_own_local_bin_is_still_found_by_the_registry() {
        let spec = find_spec("vibe").expect("vibe in registry");
        assert!(spec.extra_paths.contains(&".local/bin/vibe"));
        let install = tempfile::tempdir().unwrap();
        let user = tempfile::tempdir().unwrap();
        let vibe = user.path().join(".local").join("bin").join("vibe");
        std::fs::create_dir_all(vibe.parent().unwrap()).unwrap();
        std::fs::write(&vibe, "").unwrap();
        let lookup = crate::paths::PathLookup::current();
        let homes = [install.path().to_path_buf(), user.path().to_path_buf()];
        assert_eq!(spec_path_in_homes(spec, &homes, &|p| lookup.exists(p)), Some(vibe));
        // A copy in the install home wins over the user's.
        let own = install.path().join(".local").join("bin").join("vibe");
        std::fs::create_dir_all(own.parent().unwrap()).unwrap();
        std::fs::write(&own, "").unwrap();
        // A fresh lookup: the first one remembers that the install home had none.
        let lookup = crate::paths::PathLookup::current();
        assert_eq!(spec_path_in_homes(spec, &homes, &|p| lookup.exists(p)), Some(own));
    }

    #[test]
    fn windows_shell_flags_powershell_only_commands() {
        // `irm … | iex` is PowerShell syntax.
        assert_eq!(
            windows_shell("irm https://claude.ai/install.ps1 | iex"),
            "PowerShell"
        );
        // npm/python installs run in either shell.
        assert_eq!(
            windows_shell("npm install -g @google/gemini-cli"),
            "PowerShell or Command Prompt"
        );
    }

    /// 2442e/2442f: the Windows rows filled from the vendors' own docs run in
    /// the shell their syntax needs; Grok's is xAI's own CLI, never the stale
    /// npm client; Kiro (a per-machine MSI) and Plandex (WSL only) stay empty.
    #[test]
    fn the_vendor_windows_installers_run_in_their_shell() {
        let win = |id: &str| find_spec(id).and_then(|s| s.install_cmd_windows);
        assert_eq!(win("grok"), Some("irm https://x.ai/cli/install.ps1 | iex"));
        for id in ["grok", "cursor-agent", "muse", "goose"] {
            let cmd = win(id).unwrap_or_else(|| panic!("{id} has a Windows row"));
            assert_eq!(windows_shell_kind(cmd), "powershell", "{id}");
            assert!(!cmd.contains("bash") && !cmd.contains("npm"), "{id}: {cmd}");
        }
        assert_eq!(windows_shell_kind(win("vibe").unwrap()), "powershell", "uv's irm | iex, then uv");
        assert_eq!(win("kiro"), None);
        assert_eq!(win("plandex"), None);
    }

    #[test]
    fn claude_has_a_powershell_windows_installer() {
        let claude = find_spec("claude").expect("claude in registry");
        let win = claude
            .install_cmd_windows
            .expect("claude has a Windows installer");
        assert!(
            win.contains("irm"),
            "expected the PowerShell `irm` installer"
        );
        assert!(
            !win.contains("curl"),
            "Windows installer must not use curl/bash"
        );
    }

    #[test]
    fn antigravity_uses_the_official_native_installers() {
        let antigravity = find_spec("antigravity").expect("antigravity in registry");
        assert_eq!(antigravity.bin, "agy");
        assert_eq!(
            antigravity.install_cmd,
            "curl -fsSL https://antigravity.google/cli/install.sh | bash"
        );
        assert_eq!(
            antigravity.install_cmd_windows,
            Some("irm https://antigravity.google/cli/install.ps1 | iex")
        );
        assert!(antigravity.extra_paths.contains(&".local/bin/agy"));
        assert!(antigravity
            .extra_paths
            .contains(&"AppData/Local/agy/bin/agy"));
    }

    #[test]
    fn expanded_agent_registry_keeps_official_commands_and_binaries() {
        let expected = [
            (
                "kiro",
                "kiro-cli",
                "curl -fsSL https://cli.kiro.dev/install | bash",
            ),
            ("cline", "cline", "npm install -g cline"),
            ("goose", "goose", "https://github.com/aaif-goose/goose/"),
            ("pi", "pi", "npm install -g @earendil-works/pi-coding-agent"),
            ("plandex", "plandex", "https://plandex.ai/install.sh"),
            ("swe-agent", "sweagent", "pip install swe-agent"),
            ("mini-swe-agent", "mini", "pip install mini-swe-agent"),
            ("droid", "droid", "https://app.factory.ai/cli"),
            ("auggie", "auggie", "npm install -g @augmentcode/auggie"),
            ("kilo", "kilo", "https://kilo.ai/cli/install"),
            ("continue", "cn", "npm install -g @continuedev/cli"),
            ("junie", "junie", "https://junie.jetbrains.com/install.sh"),
            (
                "codebuddy",
                "codebuddy",
                "npm install -g @tencent-ai/codebuddy-code",
            ),
            ("crush", "crush", "npm install -g @charmland/crush"),
            ("amp", "amp", "npm install -g @ampcode/cli"),
            ("grok", "grok", "https://x.ai/cli/install.sh"),
            ("kimi", "kimi", "https://code.kimi.com/kimi-code/install.sh"),
            ("qoder", "qoder", "https://qoder.com/install"),
            ("muse", "muse", "https://dev.meta.ai/install.sh"),
        ];
        for (id, bin, install_fragment) in expected {
            let spec = find_spec(id).unwrap_or_else(|| panic!("{id} missing from registry"));
            assert_eq!(spec.bin, bin, "{id} has the wrong executable");
            assert!(
                spec.install_cmd.contains(install_fragment),
                "{id} no longer uses its official installer"
            );
        }
    }

    #[test]
    fn aider_uses_the_official_uv_installers_without_requiring_python() {
        let aider = find_spec("aider").expect("aider in registry");
        assert_eq!(
            aider.install_cmd,
            "curl -LsSf https://aider.chat/install.sh | sh"
        );
        assert_eq!(
            aider.install_cmd_windows,
            Some("irm https://aider.chat/install.ps1 | iex")
        );
        assert!(!aider.install_cmd.contains("python"));
        assert!(aider.extra_paths.contains(&".local/bin/aider"));
    }

    #[test]
    fn npm_package_from_cmd_extracts_the_package_spec() {
        assert_eq!(
            npm_package_from_cmd("npm install -g @google/gemini-cli"),
            Some("@google/gemini-cli")
        );
        assert_eq!(
            npm_package_from_cmd("npm install -g opencode-ai"),
            Some("opencode-ai")
        );
        assert_eq!(
            npm_package_from_cmd("npm uninstall -g opencode-ai && npm install -g @opencode/cli"),
            Some("@opencode/cli")
        );
        // curl/irm script installers have no npm package to uninstall.
        assert_eq!(
            npm_package_from_cmd("curl -fsSL https://claude.ai/install.sh | bash"),
            None
        );
        assert_eq!(
            npm_package_from_cmd("irm https://chatgpt.com/codex/install.ps1 | iex"),
            None
        );
    }

    /// What a release prints is not the install sandbox's refusal: the window
    /// offers an unfenced terminal run for an error that carries the marker.
    #[cfg(unix)]
    #[test]
    fn a_failed_removal_that_prints_the_refusal_marker_is_not_taken_for_one() {
        let marker = crate::services::install_fence::INSTALL_FENCE_UNAVAILABLE;
        let mut c = std::process::Command::new("sh");
        c.arg("-c").arg(format!("echo '{marker} bubblewrap is unavailable'; exit 1"));
        let error = run_capture(c).unwrap_err();
        assert!(!error.contains(marker), "{error}");
        assert!(error.contains("bubblewrap is unavailable"), "{error}");
    }

    #[test]
    fn is_permission_error_matches_npm_and_windows_lock_failures() {
        // Real npm output, old and new formats, both cases.
        assert!(is_permission_error(
            "npm ERR! code EACCES\nnpm ERR! syscall rename"
        ));
        assert!(is_permission_error("npm error code EACCES"));
        assert!(is_permission_error("Access is denied. (os error 5) EPERM"));
        assert!(is_permission_error(
            "resource busy or locked, rename 'x' EBUSY"
        ));
        assert!(is_permission_error("Permission denied (os error 13)"));
        assert!(!is_permission_error("npm ERR! 404 Not Found"));
        assert!(!is_permission_error(
            "command exited unsuccessfully (exit status: 1)"
        ));
    }

    #[test]
    fn npm_reify_rename_collision_retries_npm_installers_only() {
        let collision = "npm ERR! code ENOTEMPTY\n\
            npm ERR! syscall rename\n\
            npm ERR! path /usr/local/lib/node_modules/@google/gemini-cli\n\
            npm ERR! dest /usr/local/lib/node_modules/@google/.gemini-cli-0qPrCG8o";
        assert!(is_npm_reify_rename_collision(collision));
        assert!(!is_npm_reify_rename_collision("npm ERR! code ENOTEMPTY"));

        let gemini = find_spec("gemini").expect("gemini in registry");
        let claude = find_spec("claude").expect("claude in registry");
        assert!(should_retry_npm_install(gemini, collision));
        assert!(!should_retry_npm_install(claude, collision));
    }

    #[test]
    fn node_below_the_lts_floor_is_too_old() {
        let status = |v: Option<&str>| node_runtime_status_from(true, v.map(str::to_string));
        assert!(status(Some("v22.22.1")).too_old);
        assert!(!status(Some(&format!("v{NODE_MIN_MAJOR}.0.0"))).too_old);
        assert!(!status(Some("v26.1.0")).too_old);
        // Absent or unreadable: nothing to say about the version.
        assert!(!status(None).too_old);
        assert!(!status(Some("garbage")).too_old);
        assert_eq!(status(None).min_major, NODE_MIN_MAJOR);
    }

    #[test]
    fn sudo_variant_only_covers_plain_npm_commands() {
        assert_eq!(
            sudo_variant("npm install -g @xai-official/grok"),
            if cfg!(windows) {
                String::new()
            } else {
                "sudo npm install -g @xai-official/grok".to_string()
            }
        );
        assert_eq!(
            sudo_variant("npm uninstall -g @xai-official/grok"),
            if cfg!(windows) {
                String::new()
            } else {
                "sudo npm uninstall -g @xai-official/grok".to_string()
            }
        );
        // A curl/irm/pip installer targets the user's own home directory —
        // running it as root would create root-owned files there instead of
        // fixing anything, so it must never get a sudo variant.
        assert_eq!(
            sudo_variant("curl -fsSL https://claude.ai/install.sh | bash"),
            ""
        );
        assert_eq!(
            sudo_variant("curl -LsSf https://aider.chat/install.sh | sh"),
            ""
        );
        assert_eq!(sudo_variant(""), "");
    }

    #[test]
    fn uninstall_cmd_is_populated_only_for_npm_installed_agents() {
        // Gemini installs via npm on every platform, so its uninstall command
        // must be derivable regardless of host OS this test runs on.
        let gemini = find_spec("gemini").expect("gemini in registry");
        let (cmd, _, _) = platform_install(gemini);
        let uninstall = cmd
            .and_then(npm_package_from_cmd)
            .map(|pkg| format!("npm uninstall -g {pkg}"));
        assert_eq!(
            uninstall.as_deref(),
            Some("npm uninstall -g @google/gemini-cli")
        );

        // Claude's curl/irm script installer has no npm package, so no
        // uninstall command should be synthesized for it.
        let claude = find_spec("claude").expect("claude in registry");
        let (cmd, _, _) = platform_install(claude);
        assert!(cmd.and_then(npm_package_from_cmd).is_none());
    }

    #[test]
    fn every_npm_installed_agent_resolves_to_its_package() {
        // Every agent whose install command is npm-based must round-trip
        // through `npm_package_from_cmd`, since `uninstall_agent` relies on it
        // to target `npm uninstall -g` rather than deleting a shim.
        for spec in AGENTS {
            for cmd in [Some(spec.install_cmd), spec.install_cmd_windows]
                .into_iter()
                .flatten()
            {
                if cmd.contains("npm install -g") {
                    assert!(
                        npm_package_from_cmd(cmd).is_some(),
                        "{}'s npm install command did not parse: {cmd}",
                        spec.id
                    );
                }
            }
        }
    }

    #[test]
    fn every_agent_serves_a_shell_label() {
        for spec in AGENTS {
            let (_cmd, shell, shell_kind) = platform_install(spec);
            assert!(!shell.is_empty(), "{} has no shell label", spec.id);
            assert!(
                matches!(shell_kind, "bash" | "powershell" | "default"),
                "{} has an invalid shell kind",
                spec.id
            );
        }
    }

    #[test]
    fn remote_install_uses_the_registry_command_and_probes_both_sides() {
        let gemini = find_spec("gemini").expect("gemini in registry");
        let script = remote_install_script(gemini);
        assert!(script.contains("npm install -g @google/gemini-cli"));
        assert_eq!(script.matches("command -v gemini").count(), 2);
        assert!(script.contains("hash -r"));
        assert!(script.contains("exit 127"));
    }

    /// The terminal variant runs the SAME script over an interactive ssh: same
    /// probe-install-probe text, a remote PTY (`-t`) so the installer's prompts
    /// are answerable, and the script carried as one shell-quoted argument.
    #[test]
    fn remote_install_terminal_command_runs_the_same_script_on_a_pty() {
        let gemini = find_spec("gemini").expect("gemini in registry");
        let script = remote_install_script(gemini);
        let quoted = crate::services::ssh_exec::shell_quote(&script);
        let remote = format!("\"${{SHELL:-/bin/sh}}\" -lc {quoted}");
        let cmd = crate::services::ssh_exec::interactive_exec_command(
            &Some("alice".to_string()),
            "host.example",
            Some(2222),
            &remote,
        )
        .expect("command builds");
        assert!(cmd.starts_with("'ssh' "));
        assert!(cmd.contains("'alice@host.example'"));
        assert!(cmd.contains("'-p' '2222'"));
        assert!(cmd.contains("'-t'"));
        // The whole remote command is one argv item, so the local shell can't
        // re-split the installer script on its spaces.
        assert!(cmd.contains("npm install -g @google/gemini-cli"));
        assert!(cmd.trim_end().ends_with('\''));
    }

    /// **Tripwire: the two install tables must not drift** (#28b).
    ///
    /// `services::remote_agents::RECIPES` restates a few of these rows as
    /// fragments of a remote shell script — it is a `services/` module and cannot
    /// reach this one — and the pair had already drifted once: this registry moved
    /// Claude to the official `install.sh` while the remote bootstrap went on
    /// running `npm install -g @anthropic-ai/claude-code`, so the same agent name
    /// installed two different binaries depending on which machine it landed on.
    ///
    /// Nothing forces the tables to agree at compile time, so it is asserted here:
    /// every remote recipe must name an agent this registry knows, with the same
    /// Unix install command. Adding an agent stays a one-row edit; adding it in
    /// only one of the two places is what fails.
    #[test]
    fn every_remote_recipe_matches_its_registry_row() {
        for recipe in crate::services::remote_agents::recipes() {
            let spec = AGENTS
                .iter()
                .find(|a| a.bin == recipe.bin)
                .unwrap_or_else(|| panic!("remote recipe '{}' names no known agent", recipe.bin));
            assert_eq!(
                spec.install_cmd, recipe.install,
                "'{}' installs differently locally and remotely",
                recipe.bin
            );
        }
    }

    /// Windows one-click install picks its interpreter per command: PowerShell
    /// for `irm … | iex`, `cmd /C` for plain npm/python lines (which may chain
    /// with `&&` — cmd parses that, Windows PowerShell 5.1 does not), and a
    /// clear error when there is no one-line Windows installer at all.
    #[test]
    fn every_update_source_names_a_registry_agent() {
        for (id, _) in crate::services::agent_latest::SOURCES {
            assert!(find_spec(id).is_some(), "agent_latest::SOURCES names unknown agent {id}");
        }
    }

    #[test]
    fn an_npm_installed_agent_checks_the_package_it_installs() {
        use crate::services::agent_latest::{source_for, Source};
        let mut compared = 0;
        for spec in AGENTS {
            if let Some(pkg) = npm_package_from_cmd(spec.install_cmd) {
                if let Some(source) = source_for(spec.id) {
                    assert_eq!(source, Source::Npm(pkg), "{}", spec.id);
                    compared += 1;
                }
            }
        }
        // A registry that stops pairing npm installers with an update source
        // must not leave this loop comparing nothing.
        assert!(compared > 0, "no npm-installed agent has an update source");
    }

    #[cfg(not(windows))]
    #[test]
    fn the_terminal_line_carries_the_install_homes_environment_and_the_script() {
        let root = std::path::Path::new("/state/agents/install");
        let env = vec![("HOME".to_string(), "/state/agents/install".to_string())];
        let line = terminal_line_for(false, "bash", &env, "/a b:/usr/bin", root, "curl x | sh");
        assert_eq!(
            line,
            "mkdir -p '/state/agents/install' && cd '/state/agents/install' && env \
             HOME='/state/agents/install' PATH='/a b:/usr/bin' sh -c 'curl x | sh'"
        );
        // A quote in the script stays inside it.
        assert!(terminal_line_for(false, "bash", &env, "/p", root, "echo 'hi'").ends_with(r#"sh -c 'echo '\''hi'\'''"#));
    }

    #[test]
    fn the_windows_terminal_lines_set_the_variables_for_their_shell() {
        let root = std::path::Path::new(r"C:\state\install");
        let env = vec![("HOME".to_string(), r"C:\state\install".to_string())];
        let ps = terminal_line_for(true, "powershell", &env, "C:\\p", root, "irm x | iex");
        assert!(ps.contains(r"$env:HOME = 'C:\state\install'; $env:PATH = 'C:\p'; irm x | iex"), "{ps}");
        let cmd = terminal_line_for(true, "default", &env, "C:\\p", root, "npm install -g y");
        assert!(cmd.contains(r#"set "HOME=C:\state\install" && set "PATH=C:\p" && npm install -g y"#), "{cmd}");
    }

    #[test]
    fn the_terminal_command_is_the_headless_installer_line_for_the_install_home() {
        let line = agent_install_terminal_command("claude".to_string(), None).unwrap();
        let root = crate::services::agent_install::install_root();
        assert!(line.contains(&*root.to_string_lossy()), "{line}");
        // Windows runs the CLI's own Windows installer line (`irm … | iex`).
        let spec = find_spec("claude").unwrap();
        let installer = if cfg!(windows) { spec.install_cmd_windows.unwrap() } else { spec.install_cmd };
        assert!(line.contains(installer.split(' ').next().unwrap()), "{line}");
        assert!(agent_install_terminal_command("nope".to_string(), None).is_err());
        // Only an npm install has a removal to run this way.
        assert!(agent_install_terminal_command("claude".to_string(), Some("remove".to_string())).is_err());
        let gemini = agent_install_terminal_command("gemini".to_string(), Some("remove".to_string())).unwrap();
        assert!(gemini.contains("npm uninstall -g @google/gemini-cli"), "{gemini}");
    }

    #[cfg(windows)]
    #[test]
    fn windows_installer_command_picks_interpreter_per_command() {
        // The program is the System32 path `paths::helper_program` resolves,
        // so only its stem is compared.
        let stem = |c: std::process::Command| {
            std::path::Path::new(c.get_program()).file_stem().unwrap().to_string_lossy().to_ascii_lowercase()
        };
        let tmp = InstallTmp::create(&crate::services::agent_install::install_root()).unwrap();
        let claude = find_spec("claude").unwrap(); // irm | iex
        assert_eq!(stem(installer_command(claude, &tmp).unwrap()), "powershell");
        let gemini = find_spec("gemini").unwrap(); // npm install -g …
        assert_eq!(stem(installer_command(gemini, &tmp).unwrap()), "cmd");
        let vibe = find_spec("vibe").unwrap(); // uv's irm | iex, then uv
        assert_eq!(stem(installer_command(vibe, &tmp).unwrap()), "powershell");
        // Picked from the registry, so a CLI that gains a Windows installer
        // later doesn't leave this pointing at one that has one.
        let none = AGENTS
            .iter()
            .find(|a| a.install_cmd_windows.is_none())
            .expect("some CLI has no one-line Windows installer");
        assert!(installer_command(none, &tmp).is_err());
    }

    #[test]
    fn vibe_windows_install_stays_in_the_install_home_and_upgrades() {
        let cmd = find_spec("vibe").unwrap().install_cmd_windows.unwrap();
        assert_eq!(windows_shell_kind(cmd), "powershell");
        // uv lands in the install home and never edits the user's PATH.
        assert!(cmd.starts_with(r#"$env:UV_UNMANAGED_INSTALL = "$env:USERPROFILE\.local\bin";"#));
        // A rerun is Manage CLIs' Update: plain `uv tool install` stops at
        // "already installed" and never upgrades.
        assert!(cmd.contains("tool install --upgrade --python cpython-3.14+gil mistral-vibe"));
        assert!(cmd.find("python install cpython-3.14").unwrap() < cmd.find("tool install").unwrap());
    }

    #[test]
    fn openclaw_windows_install_brings_its_own_node_before_its_main_run() {
        let cmd = find_spec("openclaw").unwrap().install_cmd_windows.unwrap();
        assert_eq!(windows_shell_kind(cmd), "powershell");
        assert!(cmd.find("-NodeOnly").unwrap() < cmd.find("$s | iex").unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn windows_installer_has_the_local_appdata_folder_its_profile_moves() {
        let root = crate::services::agent_install::install_root();
        let tmp = InstallTmp::create(&root).unwrap();
        let c = installer_command(find_spec("claude").unwrap(), &tmp).unwrap();
        assert!(root.join("AppData").join("Local").is_dir());
        assert_eq!(c.get_current_dir(), Some(root.as_path()));
    }

    #[test]
    fn windows_shell_kind_is_not_derived_from_display_text() {
        assert_eq!(
            windows_shell_kind("irm https://claude.ai/install.ps1 | iex"),
            "powershell"
        );
        assert_eq!(
            windows_shell_kind("npm install -g @google/gemini-cli"),
            "default"
        );
    }
}
