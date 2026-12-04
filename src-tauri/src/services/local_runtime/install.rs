//! What Tabtivity installs for a runtime kind (`docs/local_runtimes_plan.md`,
//! Phase 4), under the install-fence rule (`docs/install_fence_plan.md`, AGENTS.md
//! Invariants), applied to runtimes as to agent CLIs.
//!
//! The install runs **in the backend, inside `services::install_fence::wrap`**: a
//! sandbox that writes only the runtimes' own install root ([`install_root_of`],
//! `<state_dir>/local-runtimes/install`), with that root as its `HOME`. It is
//! not the agents' install root (`<state_dir>/agents/install`): every agent-CLI
//! install fence writes that one, and a runtime binary runs on the host
//! unfenced, so no agent-CLI installer (an npm `postinstall`) may be able to
//! replace it (user, 2026-12-04). Only a runtime install fence writes this
//! root; agent fences and agent installs never see it (the state mask), the
//! version probe sees it read-only. There is no
//! install tab and no copy-it-yourself line: where the fence cannot start (no
//! bubblewrap on Linux, no `sandbox-exec` on macOS) there is **no offer**, never
//! an unfenced install. The command is built here from fixed constants; the
//! renderer names a saved runtime and gets progress lines back.
//!
//! * llama.cpp (Linux x86-64): the pinned release archive, SHA-256 checked, unpacked
//!   into `<root>/llama.cpp/<tag>`.
//! * Lemonade (Linux x86-64): the pinned rootless embeddable archive, SHA-256 checked,
//!   unpacked into `<root>/lemonade/<version>`. The plan's sentence (the
//!   deb/PPA as a visible `sudo` tab) is not followed: Phase 0 found this archive,
//!   which needs no root and so can be fenced.
//! * LM Studio's `llmster` (Linux, macOS): upstream's `install.sh --no-modify-path`
//!   with `HOME` the install root, so it lands in `<root>/.lmstudio`, never in the
//!   user's own. A copy the user installed is connect-only (`process`).
//!
//! The runtime is never on `effective_path` nor `paths::agent_launch_path`: agents
//! reach a runtime over HTTP only. A kind or platform nobody measured, and
//! `brew` / `winget` (they install system-wide and cannot be confined to the
//! root), get a reason code, never a guess. Pins:
//! `docs/third_party_update_checklist.md`.

use super::{Answer, RuntimeKind};
use serde::Serialize;
use std::path::{Path, PathBuf};

/// The kind has nothing to install (a generic server is whatever the user runs).
pub const WHY_NO_INSTALL: &str = "no_install";
/// No install was measured on this platform: install it by hand, it is then connect-only.
pub const WHY_INSTALL_UNMEASURED: &str = "install_unmeasured";
/// The install sandbox cannot start here, so nothing is installed (never unfenced).
pub const WHY_FENCE_UNAVAILABLE: &str = "fence_unavailable";

/// The error of an install that ran and failed (its last lines follow the code).
pub const INSTALL_FAILED: &str = "local_runtime_install_failed";

/// The llama.cpp build the archive offer pins (the newest release with a full
/// asset list the day it was measured; GitHub's "latest" carries none). Also
/// the folder name under `<root>/llama.cpp/`.
pub const LLAMA_TAG: &str = "b12952";
const LLAMA_URL: &str =
    "https://github.com/ggml-org/llama.cpp/releases/download/b12952/llama-b12952-bin-ubuntu-vulkan-x64.tar.gz";
const LLAMA_SHA256: &str = "2151907ee3a68e68465759e1780d7901787f75d323cce3b9c76287d790766523";

/// The Lemonade release the archive offer pins; also its folder name.
pub const LEMONADE_VERSION: &str = "2026.49.0";
const LEMONADE_URL: &str =
    "https://github.com/lemonade-sdk/lemonade/releases/download/v2026.49.0/lemonade-embeddable-2026.49.0-ubuntu-x64.tar.gz";
const LEMONADE_SHA256: &str = "3612addafe3e5dcb2dabb477876897cbb4bb27c4d375208333c8dba1859c51e3";

/// LM Studio's documented install script; `--no-modify-path` keeps it from
/// editing the shell profiles (it would edit the install root's, which is
/// `HOME` in the fence, but nothing reads those).
const LMSTUDIO_SCRIPT: &str = "curl -fsSL https://lmstudio.ai/install.sh | bash -s -- --no-modify-path";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Linux,
    Macos,
    Windows,
    Other,
}

/// The machine an offer is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Platform {
    pub os: Os,
    pub x64: bool,
}

impl Platform {
    pub fn current() -> Platform {
        let os = if cfg!(target_os = "linux") {
            Os::Linux
        } else if cfg!(target_os = "macos") {
            Os::Macos
        } else if cfg!(windows) {
            Os::Windows
        } else {
            Os::Other
        };
        Platform { os, x64: std::env::consts::ARCH == "x86_64" }
    }
}

/// What the panel shows of an install it may start: the pinned version, when
/// the install pins one. The command itself never leaves the backend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOffer {
    pub version: Option<String>,
}

/// One install, as the script the fence runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallPlan {
    /// The `sh -c` text, run inside `install_fence::wrap` with `HOME` the install root.
    pub script: String,
    pub version: Option<String>,
    /// Where it lands, under the install root.
    pub dir: PathBuf,
}

/// The runtimes' install root, `<state_dir>/local-runtimes/install`: the one
/// tree a runtime install fence writes ([`fence_run`]), `HOME` of every `lms`
/// run, the only place [`super::process::find_binary`] looks. Beside the
/// per-runtime folders (`local-runtimes/<id>`, ids start `rt-`) and the probe
/// home (`local-runtimes/.probe`), never inside the agents' install root.
pub fn install_root_of(state_dir: &Path) -> PathBuf {
    state_dir.join("local-runtimes").join("install")
}

/// The fence of a runtime install: [`install_root_of`] the one writable tree
/// and `HOME` (`install_fence::InstallRun::at`), never the agents' root.
/// `tmp` was created in that root.
pub fn fence_run(
    state_dir: &Path,
    home: &Path,
    tmp: &crate::services::install_fence::RunTmp,
    path: std::ffi::OsString,
) -> crate::services::install_fence::InstallRun {
    crate::services::install_fence::InstallRun::at(install_root_of(state_dir), state_dir, home, tmp, path)
}

/// The folder an archive kind unpacks into: `<root>/llama.cpp/<tag>`,
/// `<root>/lemonade/<version>`; LM Studio's own place under the root's `HOME`
/// (`<root>/.lmstudio`). `None` for a generic server.
pub fn install_dir(kind: RuntimeKind, root: &Path) -> Option<PathBuf> {
    match kind {
        RuntimeKind::LlamaServer => Some(runtimes_dir(kind, root)?.join(LLAMA_TAG)),
        RuntimeKind::Lemonade => Some(runtimes_dir(kind, root)?.join(LEMONADE_VERSION)),
        RuntimeKind::LmStudio => Some(root.join(".lmstudio")),
        RuntimeKind::OpenAiCompat => None,
    }
}

/// The folder holding one folder per installed version of an archive kind.
pub fn runtimes_dir(kind: RuntimeKind, root: &Path) -> Option<PathBuf> {
    let leaf = match kind {
        RuntimeKind::LlamaServer => "llama.cpp",
        RuntimeKind::Lemonade => "lemonade",
        RuntimeKind::LmStudio | RuntimeKind::OpenAiCompat => return None,
    };
    Some(root.join(leaf))
}

/// The script that downloads `url` into the run's temp dir (`TMPDIR`, inside the
/// root, not the RAM-backed `/tmp`), checks `sha256`, unpacks it (one top folder
/// stripped) next to `dir` and moves it into place, so a half-unpacked archive
/// never looks installed. Runs in the fence, nowhere else.
fn archive_script(dir: &Path, url: &str, sha256: &str, binary: &str) -> String {
    let dir = crate::quote::posix(&dir.to_string_lossy());
    format!(
        "set -e; D={dir}; P=\"$D.partial\"; rm -rf \"$P\"; mkdir -p \"$P\"; \
         T=\"${{TMPDIR:-$P}}/runtime.download.tgz\"; \
         curl -fL --proto '=https' -o \"$T\" '{url}'; \
         echo '{sha256}  '\"$T\" | sha256sum -c -; \
         tar xzf \"$T\" -C \"$P\" --strip-components=1; rm -f \"$T\"; \
         test -x \"$P/{binary}\"; rm -rf \"$D\"; mv \"$P\" \"$D\"; echo \"Installed in $D\""
    )
}

/// The install of `kind` on `platform` into `root`, or the reason there is none.
/// Pure + tested. The fence is not asked here ([`offer_for`]).
pub fn plan_for(kind: RuntimeKind, platform: Platform, root: &Path) -> Answer<InstallPlan> {
    let linux_x64 = platform.os == Os::Linux && platform.x64;
    let Some(dir) = install_dir(kind, root) else { return Answer::unsupported(WHY_NO_INSTALL) };
    let plan = |script: String, version: Option<&str>| {
        Answer::Known(InstallPlan { script, version: version.map(str::to_string), dir: dir.clone() })
    };
    match kind {
        RuntimeKind::OpenAiCompat => Answer::unsupported(WHY_NO_INSTALL),
        RuntimeKind::LlamaServer if linux_x64 => {
            plan(archive_script(&dir, LLAMA_URL, LLAMA_SHA256, "llama-server"), Some(LLAMA_TAG))
        }
        RuntimeKind::Lemonade if linux_x64 => {
            plan(archive_script(&dir, LEMONADE_URL, LEMONADE_SHA256, "lemond"), Some(LEMONADE_VERSION))
        }
        RuntimeKind::LmStudio if matches!(platform.os, Os::Linux | Os::Macos) => plan(LMSTUDIO_SCRIPT.to_string(), None),
        _ => Answer::unsupported(WHY_INSTALL_UNMEASURED),
    }
}

/// What the panel is offered: the plan's version, or why nothing. A fence that
/// cannot start is a reason too ([`WHY_FENCE_UNAVAILABLE`]), never an unfenced run.
pub fn offer_for(kind: RuntimeKind, platform: Platform, root: &Path, fence_ok: bool) -> Answer<InstallOffer> {
    match plan_for(kind, platform, root) {
        Answer::Unsupported(why) => Answer::Unsupported(why),
        Answer::Known(_) if !fence_ok => Answer::unsupported(WHY_FENCE_UNAVAILABLE),
        Answer::Known(plan) => Answer::Known(InstallOffer { version: plan.version }),
    }
}

/// Whether the install fence can start on this machine: a working bubblewrap
/// (Linux) or `sandbox-exec` (macOS). Windows has none, and nothing is offered there.
pub fn fence_available() -> bool {
    cfg!(any(target_os = "linux", target_os = "macos")) && crate::services::agent_fence::bwrap_available()
}

/// [`offer_for`] on this machine.
pub fn offer(kind: RuntimeKind) -> Answer<InstallOffer> {
    offer_for(kind, Platform::current(), &install_root_of(&crate::storage::state_dir()), fence_available())
}

/// Longest line forwarded as progress.
const LINE_CAP: usize = 240;

/// Run the install of `kind` inside the install fence, forwarding its output
/// lines to `emit`. `known` once the binary is where [`super::process::find_binary`]
/// looks; `unsupported` when there is no install or no fence; `Err` with
/// [`INSTALL_FAILED`] and the last lines when it ran and failed. Blocking.
pub fn run(kind: RuntimeKind, emit: &dyn Fn(&str)) -> Result<Answer<()>, String> {
    use crate::services::install_fence;
    use std::io::{BufRead, BufReader};
    let state_dir = crate::storage::state_dir();
    let root = install_root_of(&state_dir);
    let plan = match plan_for(kind, Platform::current(), &root) {
        Answer::Known(plan) => plan,
        Answer::Unsupported(why) => return Ok(Answer::Unsupported(why)),
    };
    if !fence_available() {
        return Ok(Answer::unsupported(WHY_FENCE_UNAVAILABLE));
    }
    let label = kind.as_str();
    let _lock = crate::services::agent_install::begin_install(&format!("runtime-{label}"), label)?;
    std::fs::create_dir_all(&root).map_err(|e| format!("{INSTALL_FAILED}: create {}: {e}", root.display()))?;
    let tmp = install_fence::RunTmp::create(&root)?;
    let mut cmd = crate::paths::command_no_window("sh");
    cmd.arg("-c").arg(format!("{} 2>&1", plan.script));
    // The host's own search path: nothing of the install root leads it.
    let path = crate::paths::effective_path().unwrap_or_default();
    let run = fence_run(&state_dir, &crate::paths::home_dir(), &tmp, path);
    let mut fenced = match install_fence::wrap(cmd, &run) {
        Ok(fenced) => fenced,
        Err(e) if e.starts_with(install_fence::INSTALL_FENCE_UNAVAILABLE) => {
            return Ok(Answer::unsupported(WHY_FENCE_UNAVAILABLE));
        }
        Err(e) => return Err(format!("{INSTALL_FAILED}: {}", install_fence::defang(&e))),
    };
    emit(&format!("Installing into {}", plan.dir.display()));
    let mut child = fenced
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("{INSTALL_FAILED}: {e}"))?;
    let stderr = child.stderr.take().map(|pipe| {
        std::thread::spawn(move || BufReader::new(pipe).lines().map_while(Result::ok).take(200).collect::<Vec<String>>())
    });
    let mut last: Vec<String> = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let line = capped(&install_fence::defang(&line));
            emit(&line);
            last.push(line);
            if last.len() > 20 {
                last.remove(0);
            }
        }
    }
    if let Some(Ok(errors)) = stderr.map(std::thread::JoinHandle::join) {
        last.extend(errors.iter().map(|l| capped(&install_fence::defang(l))));
    }
    let status = child.wait().map_err(|e| format!("{INSTALL_FAILED}: {e}"))?;
    if !status.success() {
        let tail: Vec<&str> = last.iter().rev().take(8).map(String::as_str).collect::<Vec<_>>().into_iter().rev().collect();
        return Err(format!("{INSTALL_FAILED}: {}", tail.join(" / ")));
    }
    if super::process::find_binary(kind).is_none() {
        return Err(format!("{INSTALL_FAILED}: the installer ran but the program is not where it should be ({})", plan.dir.display()));
    }
    emit("Done.");
    Ok(Answer::Known(()))
}

fn capped(line: &str) -> String {
    line.chars().filter(|c| !c.is_control()).take(LINE_CAP).collect()
}

#[cfg(test)]
mod tests;
