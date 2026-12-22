//! The install fence: an agent CLI's installer, update and uninstall run in a
//! sandbox that writes only the install root (`docs/install_fence_plan.md`).
//!
//! `agent_install` points an installer's `HOME` and package prefixes at
//! `<state_dir>/agents/install`, which decides where its files go and confines
//! nothing: a compromised release, or the `postinstall` of any npm dependency,
//! would get the whole account at the click of Install. Here the same command
//! runs in the agent fence's own primitives (`agent_fence::bwrap_args`, the
//! state mask, the keyring seccomp filter and Landlock scope on Linux; a
//! Seatbelt profile on macOS), with:
//!
//! - **writable**: the install root and a per-run temp dir below it (`TMPDIR`,
//!   removed after the run by [`RunTmp`]); `/tmp` stays a tmpfs on Linux. The
//!   root is the run's ([`InstallRun::root`]): the agents' for an agent CLI,
//!   the local runtimes' own for a runtime ([`InstallRun::at`]), so neither
//!   kind of installer writes what the other installed;
//! - **hidden**: the user's home (a tmpfs over it) and the whole state dir but
//!   the install root;
//! - **readable**: `/` read-only plus the user's toolchain allowlist and the
//!   toolchain hops of the programs an installer calls, so an nvm Node works;
//! - **network**: on (installers download), shared with the host;
//! - **environment**: an allowlist ([`install_env_allowlist`]), never the
//!   app's own, so no ambient API key or token reaches an installer.
//!
//! No fence on Linux or macOS means no run: [`wrap`] answers an error that
//! starts with [`INSTALL_FENCE_UNAVAILABLE`], and the window offers a visible
//! terminal tab instead. Windows has no fence and passes the command through.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

/// The marker a refusal starts with when the fence cannot start. The frontend
/// (`lib/agents/agentFence.ts`) matches it, shows the rest as the reason and
/// offers **Run in a terminal tab**; no other install error starts with it.
pub const INSTALL_FENCE_UNAVAILABLE: &str = crate::app_env!("INSTALL_FENCE_UNAVAILABLE");

/// The programs an installer calls, whose toolchain hops (a Node under
/// `~/.nvm`, a `uv` under `~/.local/bin`) the fence shows read-only.
#[cfg(any(target_os = "linux", target_os = "macos"))]
const INSTALL_PROGRAMS: [&str; 9] = ["sh", "bash", "curl", "tar", "node", "npm", "python3", "pip", "uv"];

/// Where the per-run temp dirs live, relative to the install root.
const TMP_DIR: &str = ".tmp";

/// The folder in a run's temp dir that holds its `mktemp` shim (macOS).
#[cfg(any(target_os = "macos", all(test, unix)))]
const SHIM_DIR: &str = ".shims";

/// A run's dir older than this is left over from an app that died mid-install.
const STALE_AFTER: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

/// What one installer run needs to be fenced.
#[derive(Debug, Clone)]
pub struct InstallRun {
    /// The install root: the one writable tree, the run's `HOME`.
    pub root: PathBuf,
    /// The run's temp dir inside the root, its `TMPDIR`.
    pub tmp: PathBuf,
    /// The installer's `PATH` (`commands::agents::agent_install_path`).
    pub path: OsString,
    /// Tabtivity's state dir, hidden but for the root.
    pub state_dir: PathBuf,
    /// The user's home, hidden.
    pub home: PathBuf,
}

impl InstallRun {
    /// A run of an agent CLI's installer: the agents' install root
    /// (`agent_install::install_root_in`).
    pub fn new(state_dir: &Path, home: &Path, tmp: &RunTmp, path: OsString) -> Self {
        Self::at(crate::services::agent_install::install_root_in(state_dir), state_dir, home, tmp, path)
    }

    /// A run that writes `root` instead, its `HOME` and only writable tree:
    /// a local runtime's install (`local_runtime::install::install_root_of`),
    /// a root of its own that no agent-CLI install fence writes. `tmp` must be
    /// a [`RunTmp`] created in `root`.
    pub fn at(root: PathBuf, state_dir: &Path, home: &Path, tmp: &RunTmp, path: OsString) -> Self {
        Self {
            root,
            tmp: tmp.path().to_path_buf(),
            path,
            state_dir: state_dir.to_path_buf(),
            home: home.to_path_buf(),
        }
    }
}

/// A run's private temp dir, `<install root>/.tmp/run-<random>`, removed when
/// this guard drops, however the run ends (a type, not a trailing call: an
/// early `?` or a panic still cleans up). Large downloads land here, not in
/// the `/tmp` tmpfs, which is RAM.
#[derive(Debug)]
pub struct RunTmp {
    dir: tempfile::TempDir,
}

impl RunTmp {
    pub fn create(root: &Path) -> Result<Self, String> {
        let parent = root.join(TMP_DIR);
        // An installer wrote the root: `.tmp` may be a link it left to
        // somewhere else (the user's home), which the sweep below must never
        // walk. A link or file is unlinked, never followed.
        if std::fs::symlink_metadata(&parent).is_ok_and(|m| !m.file_type().is_dir()) {
            std::fs::remove_file(&parent)
                .or_else(|_| std::fs::remove_dir(&parent))
                .map_err(|e| format!("replace {}: {e}", parent.display()))?;
        }
        std::fs::create_dir_all(&parent).map_err(|e| format!("create {}: {e}", parent.display()))?;
        sweep_stale(&parent, STALE_AFTER);
        let dir = tempfile::Builder::new()
            .prefix("run-")
            .tempdir_in(&parent)
            .map_err(|e| format!("create a temp dir in {}: {e}", parent.display()))?;
        // Here, before anything of the run has started, and never again for a
        // retry: later the run could have a link in the folder's place.
        #[cfg(target_os = "macos")]
        crate::services::agent_bin::install_mktemp_shim(&dir.path().join(SHIM_DIR))
            .map_err(|e| format!("write the mktemp shim in {}: {e}", dir.path().display()))?;
        Ok(Self { dir })
    }

    pub fn path(&self) -> &Path {
        self.dir.path()
    }
}

/// Remove the run dirs (`run-*`) in `parent` untouched for `older_than`: the
/// leftovers of a run whose app was killed. Best effort; a live run's dir is
/// never that old. `parent` is in the installer-writable root, so it must be a
/// real directory (never a link an installer left) and only `run-*` entries go.
fn sweep_stale(parent: &Path, older_than: std::time::Duration) {
    if !std::fs::symlink_metadata(parent).is_ok_and(|m| m.file_type().is_dir()) {
        return;
    }
    let Ok(entries) = std::fs::read_dir(parent) else { return };
    for entry in entries.flatten() {
        if !entry.file_name().to_string_lossy().starts_with("run-") {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > older_than);
        if old && entry.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// The host variables an installer keeps: locale, terminal, time zone, the
/// proxy and CA settings downloads need, and the nvm home a Node under it
/// needs. Nothing else: no API key, token or agent socket. Pure over `host`.
pub fn install_env_allowlist(host: impl Fn(&str) -> Option<OsString>) -> Vec<(String, OsString)> {
    const NAMES: &[&str] = &[
        "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_COLLATE", "LC_MESSAGES", "LC_MONETARY", "LC_NUMERIC", "LC_TIME",
        "LC_PAPER", "LC_NAME", "LC_ADDRESS", "LC_TELEPHONE", "LC_MEASUREMENT", "LC_IDENTIFICATION",
        "TERM", "TZ",
        "http_proxy", "https_proxy", "all_proxy", "no_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
        "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE",
        "NVM_DIR",
    ];
    NAMES
        .iter()
        .filter_map(|name| host(name).filter(|v| !v.is_empty()).map(|v| ((*name).to_string(), v)))
        .collect()
}

/// The whole environment of a fenced run: the allowlist, the install home's
/// variables (`HOME`, the prefixes, all under the run's own root), the
/// installer's `PATH` and its `TMPDIR`.
pub fn command_env(run: &InstallRun, host: impl Fn(&str) -> Option<OsString>) -> Vec<(OsString, OsString)> {
    let mut env: Vec<(OsString, OsString)> = install_env_allowlist(host)
        .into_iter()
        .map(|(k, v)| (OsString::from(k), v))
        .collect();
    env.extend(
        crate::services::agent_install::install_env_under(cfg!(windows), &run.root)
            .into_iter()
            .map(|(k, v)| (OsString::from(k), OsString::from(v))),
    );
    env.push(("PATH".into(), run.path.clone()));
    env.push(("TMPDIR".into(), run.tmp.clone().into_os_string()));
    env
}

/// What a macOS run gets on top of [`command_env`]: the run's `mktemp` shim
/// first on its PATH, and the marker the shim acts on. Vendor scripts call a
/// bare `mktemp`, which on macOS ignores `$TMPDIR` for a folder the profile
/// hides (`agent_bin::mktemp_shim_script`). The CLI shims stay off the PATH.
#[cfg(any(target_os = "macos", all(test, unix)))]
fn mktemp_shim_env(run: &InstallRun) -> [(&'static str, OsString); 2] {
    let dirs = std::iter::once(run.tmp.join(SHIM_DIR)).chain(std::env::split_paths(&run.path));
    let path = std::env::join_paths(dirs).unwrap_or_else(|_| run.path.clone());
    [("PATH", path), (crate::app_env!("AGENT_FENCE"), "1".into())]
}

/// `text`, an installer's own output, with [`INSTALL_FENCE_UNAVAILABLE`] taken
/// out. The window offers an unfenced terminal run for an error that carries
/// the marker, so a release that prints it must not be able to ask for one.
pub fn defang(text: &str) -> String {
    text.replace(INSTALL_FENCE_UNAVAILABLE, "[install sandbox marker]")
}

/// The refusal when there is no fence, as a pure function of what is known.
pub fn unavailable_message_for(tool: &str, install_cmd: Option<&str>, macos: bool) -> String {
    let how = match (macos, install_cmd) {
        (true, _) => String::new(),
        (false, Some(cmd)) => format!(" Install it with `{cmd}`."),
        (false, None) => format!(" Install the {tool} package with your distribution's package manager."),
    };
    format!("{INSTALL_FENCE_UNAVAILABLE} Install sandbox: {tool} is unavailable, so nothing was installed.{how}")
}

/// [`unavailable_message_for`] on this machine.
pub fn unavailable_message() -> String {
    let fence = crate::services::agent_fence::fence_tool_name();
    unavailable_message_for(
        fence,
        crate::services::agent_fence::fence_install_cmd().as_deref(),
        cfg!(target_os = "macos"),
    )
}

/// `cmd`'s program and arguments as text, for the fence's argv.
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn split_command(cmd: &Command) -> (String, Vec<String>) {
    (
        cmd.get_program().to_string_lossy().into_owned(),
        cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect(),
    )
}

/// What the fenced process is started with: an empty environment but the
/// allowlist, the install root as its directory, no stdin.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn finish(c: &mut Command, run: &InstallRun) {
    c.env_clear();
    c.envs(command_env(run, |name| std::env::var_os(name)));
    c.current_dir(&run.root);
    c.stdin(std::process::Stdio::null());
}

/// Run `cmd` in the install fence of `run`. The returned command carries the
/// fenced environment itself (set none on `cmd`, whose own settings but its
/// program and arguments are dropped; the caller sets its pipes after).
/// Linux: bubblewrap. macOS: `sandbox-exec`. Windows: `cmd` unchanged — the
/// caller gives it its environment (`commands::agents::into_install_fence`).
/// Fail closed on the other two: no fence, no run.
pub fn wrap(cmd: Command, run: &InstallRun) -> Result<Command, String> {
    #[cfg(target_os = "linux")]
    {
        wrap_linux(&cmd, run)
    }
    #[cfg(target_os = "macos")]
    {
        wrap_macos(&cmd, run)
    }
    #[cfg(windows)]
    {
        let _ = run;
        Ok(cmd)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    {
        let _ = (cmd, run);
        Err(unavailable_message())
    }
}

// ── Linux ───────────────────────────────────────────────────────────────

/// The bubblewrap argv of a run. Pure, so every OS tests its shape. The same
/// primitives as the agent fence's one-shot: an empty home, `/` read-only,
/// the allowlist, then the state dir masked — and the install root bound
/// read-write *after* the mask, the one thing in the state dir a run sees.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn bwrap_argv(
    run: &InstallRun,
    program: &str,
    args: &[String],
    extra_ro: &[String],
    cargo_hidden: Vec<String>,
    locked: &[PathBuf],
) -> Vec<String> {
    use crate::services::agent_fence as fence;
    let root = run.root.to_string_lossy().into_owned();
    let mounts = [fence::BindMount { src: root.clone(), dst: root.clone(), read_only: false }];
    let mut argv = fence::bwrap_args(&run.home.to_string_lossy(), None, &root, program, args, &[], extra_ro, &mounts);
    fence::mask_cargo_credentials(&mut argv, cargo_hidden);
    fence::mask_state(&mut argv, &run.state_dir, &mounts, false);
    fence::mask_local_models_only(&mut argv, locked);
    argv
}

/// `(program, args)` that start bubblewrap through the keyring seccomp
/// filter, behind Landlock's scope step where this kernel has one — the agent
/// fence's launcher, `scope_helper` being `fence_scope::helper_for`'s answer.
#[cfg(any(target_os = "linux", all(test, unix)))]
pub(crate) fn launcher(
    bwrap: &str,
    scope_helper: Option<String>,
    filter: &Path,
    argv: Vec<String>,
) -> (String, Vec<String>) {
    use crate::services::agent_fence as fence;
    // No secret to map here: the step is the scope's or none, so the
    // running-binary callback is never called. Not `fence_scope::running_binary`:
    // that module is Linux-only and this also builds in macOS tests.
    let step = fence::launcher_step(scope_helper, false, String::new);
    fence::seccomp_launcher(bwrap, step.as_ref().map(|(helper, mode)| (helper.as_str(), *mode)), filter, argv)
}

/// The user's toolchain allowlist plus the hops of every one of `programs`
/// (searched on `path`), `shown` excluded: the dirs the fence mounts itself.
/// An installer passes the programs it calls ([`INSTALL_PROGRAMS`], and its
/// own); a probe, the CLI it runs. `shown` and every install root under
/// `state_dir` are data: a file in one leads the walk out of it only into a
/// toolchain home (`agent_fence::INSTALL_ROOT_TOOLCHAINS`, gap 164).
#[cfg(any(target_os = "linux", target_os = "macos", all(test, unix)))]
pub(crate) fn toolchain_read_only(
    home: &Path,
    shown: &Path,
    state_dir: &Path,
    path: &std::ffi::OsStr,
    programs: &[&str],
) -> Vec<String> {
    use crate::services::agent_fence as fence;
    let mut out = fence::configured_read_only_paths();
    let mut visible = out.clone();
    visible.push(shown.to_string_lossy().into_owned());
    let mut data_roots = fence::install_data_roots(state_dir);
    data_roots.push(shown.to_path_buf());
    let search: Vec<PathBuf> = std::env::split_paths(path).collect();
    for name in programs {
        for hop in fence::command_bind_paths(name, &search, home, &visible, &data_roots) {
            if !out.contains(&hop) {
                out.push(hop);
            }
        }
    }
    out
}

/// [`toolchain_read_only`] for an installer run of `program`.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn installer_read_only(run: &InstallRun, program: &str) -> Vec<String> {
    // What an earlier installer left in the install root is its own data: a
    // link or `#!` line in it must not choose which of the user's folders the
    // next run is shown. The hops come from the host's copies of the programs
    // (the root's own tree is mounted anyway), and an update verb's own file
    // in the root is not followed.
    let host_path: Vec<PathBuf> = std::env::split_paths(&run.path).filter(|dir| !dir.starts_with(&run.root)).collect();
    let host_path = std::env::join_paths(host_path).unwrap_or_default();
    let own = (!Path::new(program).starts_with(&run.root)).then_some(program);
    let programs: Vec<&str> = INSTALL_PROGRAMS.iter().copied().chain(own).collect();
    toolchain_read_only(&run.home, &run.root, &run.state_dir, &host_path, &programs)
}

#[cfg(target_os = "linux")]
fn wrap_linux(cmd: &Command, run: &InstallRun) -> Result<Command, String> {
    use crate::services::agent_fence as fence;
    if !fence::bwrap_available() {
        return Err(unavailable_message());
    }
    let bwrap = crate::paths::system_executable("bwrap").ok_or_else(unavailable_message)?;
    let (program, args) = split_command(cmd);
    let extra_ro = installer_read_only(run, &program);
    let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from);
    let cargo_hidden = fence::cargo_credential_paths(&run.home, cargo_home.as_deref(), &run.root, false);
    // Every local-models-only project's folder, wherever it is bound from.
    let locked = crate::services::agent_privacy::mask_dirs_now(None)?;
    let argv = bwrap_argv(run, &program, &args, &extra_ro, cargo_hidden, &locked);
    let filter = fence::write_keyring_filter_in(&run.state_dir)?;
    let scope = crate::services::fence_scope::helper_for(&bwrap);
    let (outer, outer_args) = launcher(&bwrap.to_string_lossy(), scope, &filter, argv);
    let mut command = Command::new(outer);
    command.args(outer_args);
    finish(&mut command, run);
    Ok(command)
}

// ── macOS ───────────────────────────────────────────────────────────────

/// The Seatbelt inputs of a run. Pure, so Linux's test run checks them.
/// Writes: the install root (`own_home`, allowed last, as a scope's home is)
/// and the run's temp dir inside it, nothing else, `/tmp` included. Reads:
/// the user's home is denied but for the toolchain allowlist; the whole state
/// dir and the user's own `$TMPDIR` are hidden, the install root allowed again
/// after them.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn seatbelt_inputs(
    run: &InstallRun,
    readable: Vec<String>,
    cargo_hidden: Vec<String>,
    locked: &[PathBuf],
    user_tmpdir: Option<&str>,
) -> crate::services::agent_fence::SeatbeltInputs {
    use crate::services::agent_fence as fence;
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let mut hidden = cargo_hidden;
    hidden.extend(fence::private_state_paths(&run.state_dir).iter().map(|p| text(p)));
    hidden.extend(locked.iter().map(|p| text(p)));
    hidden.extend(fence::seatbelt_user_tmp_hidden(user_tmpdir));
    crate::services::agent_fence::SeatbeltInputs {
        home: text(&run.home),
        readable,
        hidden,
        own_home: Some(text(&run.root)),
        private_tmp: Some(text(&run.tmp)),
        ..Default::default()
    }
}

#[cfg(target_os = "macos")]
fn wrap_macos(cmd: &Command, run: &InstallRun) -> Result<Command, String> {
    use crate::services::agent_fence as fence;
    if !fence::bwrap_available() {
        return Err(unavailable_message());
    }
    let (program, args) = split_command(cmd);
    let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from);
    let cargo_hidden = fence::cargo_credential_paths(&run.home, cargo_home.as_deref(), &run.root, false);
    let locked = crate::services::agent_privacy::mask_dirs_now(None)?;
    let user_tmp = std::env::var_os("TMPDIR").map(|dir| dir.to_string_lossy().into_owned());
    let mut inputs = seatbelt_inputs(run, installer_read_only(run, &program), cargo_hidden, &locked, user_tmp.as_deref());
    fence::add_canonical_spellings(&mut inputs, &fence::seatbelt_read_link);
    // The profile goes on the command line, not into a file: nothing in the
    // writable root can rewrite it before it is read.
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.arg("-p").arg(fence::sandbox_exec_profile(&inputs)).arg(program).args(args);
    finish(&mut command, run);
    command.envs(mktemp_shim_env(run));
    Ok(command)
}

mod probe;
pub use probe::{is_refusal, wrap_probe, ProbeRun, PROBE_REFUSAL};
/// The probe fence's pure argv and Seatbelt inputs, for the runtime root's tests.
#[cfg(test)]
pub(crate) use probe::{bwrap_argv as probe_bwrap_argv, seatbelt_inputs as probe_seatbelt_inputs};

#[cfg(test)]
mod tests;
