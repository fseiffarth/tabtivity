//! The probe mode of the install fence (`docs/install_fence_plan.md`, Phase 2).
//!
//! Tabtivity runs an installed agent CLI for a few questions with no tab
//! around it: `--version`, the usage panel, the warm-up turn, the model
//! listing, `claude doctor`. The binary is a file the install folder holds (an
//! installer, or an npm dependency's `postinstall`, wrote it), so these runs
//! are fenced too; only the filesystem view changes, the environment is the
//! probe's own (`agent_registry::apply_probe_home`):
//!
//! - **writable**: the probe home (the logins live there; the CLI writes its
//!   config, cache and session files into it) and the warm-up folder the run
//!   starts in;
//! - **read-only**: the install root (the CLI's own files), `/`, the user's
//!   toolchain allowlist and the hops of the CLI's launcher;
//! - **hidden**: the user's home (a tmpfs over it) and the whole state dir but
//!   those three;
//! - **network**: on, shared with the host, as the CLI needs its API.
//!
//! Fail closed like the installer: Linux or macOS without a working fence
//! answers an error that starts with [`PROBE_REFUSAL`], never an unfenced run.
//! Windows has no fence and passes the command through.

#[cfg(any(target_os = "linux", target_os = "macos"))]
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

/// What a probe's refusal starts with when there is no fence. Callers that
/// store a probe's answer (the version cache) leave a refusal out: it says
/// nothing about the CLI, and installing the fence fixes it.
pub const PROBE_REFUSAL: &str = "Probe sandbox:";

/// What one fenced probe run needs.
#[derive(Debug, Clone)]
pub struct ProbeRun {
    /// The probe home (`agent_home::probe_home`): writable, the run's `HOME`.
    pub home: PathBuf,
    /// The folder the run starts in (`agent_registry::warmup_dir`): writable.
    pub work: PathBuf,
    /// The install root: read-only.
    pub root: PathBuf,
    /// Tabtivity's state dir, hidden but for the three above.
    pub state_dir: PathBuf,
    /// The user's home, hidden.
    pub user_home: PathBuf,
}

impl ProbeRun {
    /// A probe of an agent CLI: the agents' install root read-only.
    pub fn new(state_dir: &Path, user_home: &Path, probe_home: &Path, work: &Path) -> Self {
        Self::at(crate::services::agent_install::install_root_in(state_dir), state_dir, user_home, probe_home, work)
    }

    /// A probe that shows `root` read-only instead: a local runtime's
    /// (`local_runtime::install::install_root_of`), so the agents' root and
    /// their logins stay hidden from it.
    pub fn at(root: PathBuf, state_dir: &Path, user_home: &Path, probe_home: &Path, work: &Path) -> Self {
        Self {
            home: probe_home.to_path_buf(),
            work: work.to_path_buf(),
            root,
            state_dir: state_dir.to_path_buf(),
            user_home: user_home.to_path_buf(),
        }
    }

    /// The folder of Claude's `security` shim, for a probe of an agent CLI; a
    /// local runtime's has no login.
    #[cfg(any(target_os = "macos", test))]
    fn keychain_shim(&self) -> Option<PathBuf> {
        (self.root == crate::services::agent_install::install_root_in(&self.state_dir))
            .then(|| crate::services::agent::keychain_shim::probe_dir_in(&self.state_dir))
    }

    /// The mounts of the run: the probe home and the work folder (unless the
    /// home holds it) read-write, the install root read-only.
    #[cfg(any(target_os = "linux", test))]
    fn mounts(&self) -> Vec<crate::services::agent_fence::BindMount> {
        use crate::services::agent_fence::BindMount;
        let text = |p: &Path| p.to_string_lossy().into_owned();
        let mut mounts = vec![BindMount { src: text(&self.home), dst: text(&self.home), read_only: false }];
        if !self.work.starts_with(&self.home) {
            mounts.push(BindMount { src: text(&self.work), dst: text(&self.work), read_only: false });
        }
        mounts.push(BindMount { src: text(&self.root), dst: text(&self.root), read_only: true });
        mounts
    }

    /// The three folders must exist before they are mounted or allowed: the
    /// install root may be empty (the CLI is the host's own), and a bind of a
    /// missing source is an error.
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    fn create_dirs(&self) -> Result<(), String> {
        for dir in [&self.home, &self.work, &self.root] {
            std::fs::create_dir_all(dir).map_err(|e| format!("create {}: {e}", dir.display()))?;
        }
        Ok(())
    }
}

/// The refusal when there is no fence, as a pure function of what is known.
#[cfg(any(not(windows), test))]
pub fn refusal_for(tool: &str, install_cmd: Option<&str>, macos: bool) -> String {
    let how = match (macos, install_cmd) {
        (true, _) => String::new(),
        (false, Some(cmd)) => format!(" Install it with `{cmd}`."),
        (false, None) => format!(" Install the {tool} package with your distribution's package manager."),
    };
    format!("{PROBE_REFUSAL} {tool} is unavailable, so the CLI was not run.{how}")
}

/// [`refusal_for`] on this machine.
#[cfg(not(windows))]
fn refusal() -> String {
    let fence = crate::services::agent_fence::fence_tool_name();
    refusal_for(fence, crate::services::agent_fence::fence_install_cmd().as_deref(), cfg!(target_os = "macos"))
}

/// Whether `text` is a probe's refusal for a missing fence.
pub fn is_refusal(text: &str) -> bool {
    text.starts_with(PROBE_REFUSAL)
}

/// Give `fenced` what `original` carried that a wrapped command would lose:
/// its environment changes (the probe's `HOME`, the variables it removed, the
/// caller's own), nothing else of the host's changes, and its directory, which
/// is `work` when it had none. Its pipes and process group are the caller's,
/// set on the returned command.
#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn carry_over(original: &Command, fenced: &mut Command, work: &Path) {
    for (name, value) in original.get_envs() {
        match value {
            Some(value) => fenced.env(name, value),
            None => fenced.env_remove(name),
        };
    }
    fenced.current_dir(original.get_current_dir().unwrap_or(work));
}

/// The `PATH` the fenced program resolves its own helpers on: the command's,
/// else the app's.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn path_of(cmd: &Command) -> OsString {
    cmd.get_envs()
        .find(|(name, _)| *name == "PATH")
        .and_then(|(_, value)| value.map(OsString::from))
        .or_else(|| std::env::var_os("PATH"))
        .unwrap_or_default()
}

/// Run `cmd`, an agent CLI started for a probe, in the probe fence of `run`.
/// `cmd` has its program, arguments, environment and directory; the returned
/// command carries them into the fence, and the caller sets its pipes and
/// process group after. Linux: bubblewrap. macOS: `sandbox-exec`. Windows:
/// `cmd` unchanged. No fence on the first two: [`PROBE_REFUSAL`].
pub fn wrap_probe(cmd: Command, run: &ProbeRun) -> Result<Command, String> {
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
        Err(refusal())
    }
}

// ── Linux ───────────────────────────────────────────────────────────────

/// The bubblewrap argv of a probe. Pure, so every OS tests its shape: the same
/// primitives as the installer's ([`super::bwrap_argv`]), the state dir masked
/// and then the probe home and work folder bound read-write and the install
/// root read-only after the mask.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn bwrap_argv(
    run: &ProbeRun,
    program: &str,
    args: &[String],
    extra_ro: &[String],
    cargo_hidden: Vec<String>,
    locked: &[PathBuf],
) -> Vec<String> {
    use crate::services::agent_fence as fence;
    let mounts = run.mounts();
    let work = run.work.to_string_lossy().into_owned();
    let mut argv =
        fence::bwrap_args(&run.user_home.to_string_lossy(), None, &work, program, args, &[], extra_ro, &mounts);
    fence::mask_cargo_credentials(&mut argv, cargo_hidden);
    fence::mask_state(&mut argv, &run.state_dir, &mounts, false);
    fence::mask_local_models_only(&mut argv, locked);
    argv
}

#[cfg(target_os = "linux")]
fn wrap_linux(cmd: &Command, run: &ProbeRun) -> Result<Command, String> {
    use crate::services::agent_fence as fence;
    if !fence::bwrap_available() {
        return Err(refusal());
    }
    let bwrap = crate::paths::system_executable("bwrap").ok_or_else(refusal)?;
    run.create_dirs()?;
    let (program, args) = super::split_command(cmd);
    let extra_ro = super::toolchain_read_only(&run.user_home, &run.root, &run.state_dir, &path_of(cmd), &[&program]);
    let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from);
    let cargo_hidden = fence::cargo_credential_paths(&run.user_home, cargo_home.as_deref(), &run.work, false);
    // Every local-models-only project's folder, wherever it is bound from.
    let locked = crate::services::agent_privacy::mask_dirs_now(None)?;
    let argv = bwrap_argv(run, &program, &args, &extra_ro, cargo_hidden, &locked);
    let filter = fence::write_keyring_filter_in(&run.state_dir)?;
    let scope = crate::services::fence_scope::helper_for(&bwrap);
    let (outer, outer_args) = super::launcher(&bwrap.to_string_lossy(), scope, &filter, argv);
    let mut command = Command::new(outer);
    command.args(outer_args);
    carry_over(cmd, &mut command, &run.work);
    Ok(command)
}

// ── macOS ───────────────────────────────────────────────────────────────

/// The Seatbelt inputs of a probe. Pure, so Linux's test run checks them.
/// Writes: the probe home and the work folder, nothing else, `/tmp` included.
/// Reads: the user's home is denied but for the toolchain allowlist; the whole
/// state dir and the user's own `$TMPDIR` are hidden, then the probe home and
/// work folder allowed again, and the install root and Claude's `security`
/// shim read-only.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn seatbelt_inputs(
    run: &ProbeRun,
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
    let mut restored_rw = vec![text(&run.home)];
    if !run.work.starts_with(&run.home) {
        restored_rw.push(text(&run.work));
    }
    fence::SeatbeltInputs {
        home: text(&run.user_home),
        readable,
        hidden,
        // `/tmp` as the agent fence has it, for a CLI that names it outright
        // (its sockets stay out of reach); the user's own `$TMPDIR` is hidden.
        writable: fence::seatbelt_temp_dirs(None),
        restored_ro: std::iter::once(text(&run.root)).chain(run.keychain_shim().map(|p| text(&p))).collect(),
        restored_rw,
        ..Default::default()
    }
}

#[cfg(target_os = "macos")]
fn wrap_macos(cmd: &Command, run: &ProbeRun) -> Result<Command, String> {
    use crate::services::agent_fence as fence;
    if !fence::bwrap_available() {
        return Err(refusal());
    }
    run.create_dirs()?;
    let (program, args) = super::split_command(cmd);
    let cargo_home = std::env::var_os("CARGO_HOME").map(PathBuf::from);
    let cargo_hidden = fence::cargo_credential_paths(&run.user_home, cargo_home.as_deref(), &run.work, false);
    let locked = crate::services::agent_privacy::mask_dirs_now(None)?;
    let user_tmp = std::env::var_os("TMPDIR").map(|dir| dir.to_string_lossy().into_owned());
    let readable = super::toolchain_read_only(&run.user_home, &run.root, &run.state_dir, &path_of(cmd), &[&program]);
    let mut inputs = seatbelt_inputs(run, readable, cargo_hidden, &locked, user_tmp.as_deref());
    fence::add_canonical_spellings(&mut inputs, &fence::seatbelt_read_link);
    // The profile goes on the command line, not into a file: nothing the probe
    // can write could rewrite it before it is read.
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.arg("-p").arg(fence::sandbox_exec_profile(&inputs)).arg(program).args(args);
    carry_over(cmd, &mut command, &run.work);
    // The user's `$TMPDIR` is hidden: the probe's is a folder of its home.
    let tmp = run.home.join(".tmp");
    std::fs::create_dir_all(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
    command.envs(fence::seatbelt_temp_env(&tmp));
    if let Some(shim) = run.keychain_shim() {
        command.env("PATH", crate::services::agent::keychain_shim::in_front_of(&shim, &path_of(cmd)));
    }
    Ok(command)
}

#[cfg(test)]
mod tests;
