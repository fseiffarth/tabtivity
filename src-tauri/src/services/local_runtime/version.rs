//! The version of a runtime binary this app installed, asked of the program
//! itself (`llama-server --version`, `lemond --version`, `lms version`).
//!
//! The binary is a file the runtimes' install root holds (a runtime installer
//! wrote it), so the question is asked through the probe fence like an agent
//! CLI's `--version`: `install_fence::wrap_probe` with that root read-only
//! ([`probe_run`]; the agents' install root is not shown), never a bare host
//! spawn. Fail closed like the installer on Linux and macOS: where the fence
//! cannot start the answer is [`WHY_FENCE_UNAVAILABLE`], not an unfenced run.
//! (Windows has no fence and no install, so there is nothing to probe.)
//! The probe's home is a folder of its own (`<state>/local-runtimes/.probe`):
//! not the agent probe home, which holds the agents' logins. The HTTP identity
//! probe of a running runtime is separate and untouched.

use super::install::WHY_FENCE_UNAVAILABLE;
use super::process::{find_binary, run_bounded, tail, START_FAILED, WHY_NOT_INSTALLED};
use super::{Answer, RuntimeKind};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// The error of a version probe that did not run or did not finish.
pub const VERSION_FAILED: &str = "local_runtime_version_failed";
const LIMIT: Duration = Duration::from_secs(20);
/// The longest version text kept.
const KEPT: usize = 80;

/// The arguments that make the kind's binary print its version.
pub fn version_args(kind: RuntimeKind) -> Option<&'static [&'static str]> {
    match kind {
        RuntimeKind::LlamaServer | RuntimeKind::Lemonade => Some(&["--version"]),
        RuntimeKind::LmStudio => Some(&["version"]),
        RuntimeKind::Omlx | RuntimeKind::OpenAiCompat => None,
    }
}

/// The folder the probe runs in and calls `HOME`.
pub fn probe_dir(state_dir: &Path) -> PathBuf {
    state_dir.join("local-runtimes").join(".probe")
}

/// The probe fence of a version probe: the probe folder its home and work
/// folder, the runtimes' install root read-only (`ProbeRun::at`).
pub fn probe_run(state_dir: &Path, user_home: &Path) -> crate::services::install_fence::ProbeRun {
    let dir = probe_dir(state_dir);
    crate::services::install_fence::ProbeRun::at(super::install::install_root_of(state_dir), state_dir, user_home, &dir, &dir)
}

/// The version probe of `binary`, as the command that is then wrapped. Its
/// environment is only `HOME` (the probe folder) and, for an archive kind, the
/// libraries beside it. Pure + tested.
pub fn probe_command(kind: RuntimeKind, binary: &Path, state_dir: &Path) -> Option<std::process::Command> {
    let args = version_args(kind)?;
    let dir = probe_dir(state_dir);
    let mut cmd = crate::paths::command_no_window(binary);
    cmd.args(args).env("HOME", &dir).current_dir(&dir);
    if cfg!(target_os = "linux") && kind != RuntimeKind::LmStudio {
        if let Some(libs) = binary.parent() {
            cmd.env("LD_LIBRARY_PATH", libs);
        }
    }
    Some(cmd)
}

/// The first line of the program's own words that carries a digit, cut short.
pub fn parse_version(text: &str) -> Option<String> {
    let line = text.lines().map(str::trim).find(|l| l.chars().any(|c| c.is_ascii_digit()))?;
    let flat: String = line.chars().filter(|c| !c.is_control()).take(KEPT).collect();
    Some(flat)
}

/// What version the installed binary of `kind` reports: `known`, or
/// `unsupported` (`not_installed`, `fence_unavailable`). Blocking; the program
/// runs in the probe fence.
pub fn installed_version(kind: RuntimeKind) -> Result<Answer<String>, String> {
    use crate::services::install_fence::{is_refusal, wrap_probe};
    let Some(binary) = find_binary(kind) else { return Ok(Answer::unsupported(WHY_NOT_INSTALLED)) };
    let state_dir = crate::storage::state_dir();
    let Some(cmd) = probe_command(kind, &binary, &state_dir) else { return Ok(Answer::unsupported(WHY_NOT_INSTALLED)) };
    let dir = probe_dir(&state_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{VERSION_FAILED}: create {}: {e}", dir.display()))?;
    let run = probe_run(&state_dir, &crate::paths::home_dir());
    let fenced = match wrap_probe(cmd, &run) {
        Ok(fenced) => fenced,
        Err(e) if is_refusal(&e) => return Ok(Answer::unsupported(WHY_FENCE_UNAVAILABLE)),
        Err(e) => return Err(format!("{VERSION_FAILED}: {}", tail(&e))),
    };
    let (ok, text) = run_bounded(fenced, LIMIT).map_err(|e| e.replacen(START_FAILED, VERSION_FAILED, 1))?;
    match (ok, parse_version(&text)) {
        (true, Some(version)) => Ok(Answer::Known(version)),
        _ => Err(format!("{VERSION_FAILED}: {}", tail(&text))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_kind_asks_for_its_version_with_its_own_flag_and_a_generic_server_has_none() {
        assert_eq!(version_args(RuntimeKind::LlamaServer), Some(&["--version"][..]));
        assert_eq!(version_args(RuntimeKind::Lemonade), Some(&["--version"][..]));
        assert_eq!(version_args(RuntimeKind::LmStudio), Some(&["version"][..]));
        assert_eq!(version_args(RuntimeKind::OpenAiCompat), None);
    }

    #[test]
    fn the_probe_runs_by_absolute_path_in_its_own_home_not_the_users() {
        let state = PathBuf::from("state");
        let binary = super::super::install::install_root_of(&state).join("llama.cpp").join("b1").join("llama-server");
        let cmd = probe_command(RuntimeKind::LlamaServer, &binary, &state).unwrap();
        assert_eq!(cmd.get_program(), binary.as_os_str());
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), ["--version"]);
        let home = cmd.get_envs().find(|(k, _)| *k == "HOME").and_then(|(_, v)| v).map(PathBuf::from);
        assert_eq!(home, Some(probe_dir(&state)));
        assert!(!probe_dir(&state).starts_with(state.join("agent-homes")), "never the agents' probe home, which holds logins");
        assert!(probe_command(RuntimeKind::OpenAiCompat, &binary, &state).is_none());
    }

    #[test]
    fn the_version_is_the_first_line_with_a_digit_cut_short() {
        assert_eq!(parse_version("load_backend: x\nversion: 12952 (abc)\nbuilt with gcc").as_deref(), Some("version: 12952 (abc)"));
        assert_eq!(parse_version("no numbers here\n"), None);
        assert_eq!(parse_version(&format!("v1{}", "x".repeat(300))).unwrap().chars().count(), KEPT);
    }

    #[test]
    fn the_question_is_asked_through_the_probe_fence_and_fails_closed() {
        let source = include_str!("version.rs");
        let body = &source[source.find("pub fn installed_version").unwrap()..source.find("#[cfg(test)]").unwrap()];
        assert!(body.find("wrap_probe(").unwrap() < body.find("run_bounded(").unwrap(), "wrapped before it runs");
        assert_eq!(body.matches("run_bounded(").count(), 1);
        assert!(body.contains("is_refusal(&e)") && body.contains("WHY_FENCE_UNAVAILABLE"), "a missing fence is a reason, not a bare run");
    }
}
