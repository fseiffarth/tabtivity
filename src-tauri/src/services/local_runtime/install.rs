//! What Tabtivity offers to install for a runtime kind (`docs/local_runtimes_plan.md`,
//! Phase 4), as one command the renderer types into a visible install tab
//! (`runInstallInTab`): upstream's own installer, never a command the user
//! copies, and nothing of ours written into the other app's paths.
//!
//! The command is built **here**, from fixed constants: the renderer names a
//! kind and gets the text back, it never supplies a URL. A pinned download
//! carries its SHA-256, checked in the tab before anything is unpacked.
//!
//! * llama.cpp: Linux x86-64 — the release archive `llama-<tag>-bin-ubuntu-vulkan-x64`
//!   (measured; it starts without a GPU) unpacked into `<state_dir>/runtimes/llama-server`;
//!   macOS — `brew install llama.cpp` when Homebrew is there; Windows —
//!   `winget install llama.cpp`.
//! * LM Studio: upstream's `install.sh` with `--no-modify-path` (Linux and macOS;
//!   it unpacks to `~/.lmstudio`, LM Studio's own place, and edits no shell profile).
//! * Lemonade: Linux x86-64 — the embeddable archive (10 MB, no root) unpacked into
//!   `<state_dir>/runtimes/lemonade`.
//!
//! A kind and platform nobody measured gets no offer and a reason code, never a guess.
//! The pinned versions are listed in `docs/third_party_update_checklist.md`.

use super::{Answer, RuntimeKind};
use serde::Serialize;
use std::path::{Path, PathBuf};

/// The kind has nothing to install (a generic server is whatever the user runs).
pub const WHY_NO_INSTALL: &str = "no_install";
/// The install was measured on another platform only: install it by hand.
pub const WHY_INSTALL_UNMEASURED: &str = "install_unmeasured";
/// macOS installs llama.cpp through Homebrew, which is not here.
pub const WHY_NEEDS_HOMEBREW: &str = "needs_homebrew";

/// The llama.cpp build the archive offer pins (the newest release with a full
/// asset list the day it was measured; GitHub's "latest" carries none).
pub const LLAMA_TAG: &str = "b12952";
const LLAMA_URL: &str =
    "https://github.com/ggml-org/llama.cpp/releases/download/b12952/llama-b12952-bin-ubuntu-vulkan-x64.tar.gz";
const LLAMA_SHA256: &str = "2151907ee3a68e68465759e1780d7901787f75d323cce3b9c76287d790766523";

/// The Lemonade release the archive offer pins.
pub const LEMONADE_VERSION: &str = "2026.49.0";
const LEMONADE_URL: &str =
    "https://github.com/lemonade-sdk/lemonade/releases/download/v2026.49.0/lemonade-embeddable-2026.49.0-ubuntu-x64.tar.gz";
const LEMONADE_SHA256: &str = "3612addafe3e5dcb2dabb477876897cbb4bb27c4d375208333c8dba1859c51e3";

/// LM Studio's documented install script; `--no-modify-path` keeps it from
/// editing the shell profiles.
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

/// One install the renderer may run in a tab.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallOffer {
    /// The text typed into the tab's shell, shown to the user as it runs.
    pub command: String,
    /// `bash` (Linux and macOS) or `default` (Windows' own shell).
    pub shell: &'static str,
    /// The pinned upstream version, when the command pins one.
    pub version: Option<String>,
}

/// Where Tabtivity unpacks a kind's archive: a directory of its own under the
/// state dir. `None` for a kind installed elsewhere (LM Studio's own place,
/// a package manager).
pub fn install_root(kind: RuntimeKind, state_dir: &Path) -> Option<PathBuf> {
    let leaf = match kind {
        RuntimeKind::LlamaServer => "llama-server",
        RuntimeKind::Lemonade => "lemonade",
        RuntimeKind::LmStudio | RuntimeKind::OpenAiCompat => return None,
    };
    Some(state_dir.join("runtimes").join(leaf))
}

/// The tab command that downloads `url`, checks `sha256` and unpacks it into
/// `dir` (one top folder stripped). The archive is kept in `dir` while it is
/// checked, never in a shared temp dir.
fn archive_command(dir: &Path, url: &str, sha256: &str) -> String {
    let dir = crate::quote::posix(&dir.to_string_lossy());
    format!(
        "D={dir} && mkdir -p \"$D\" && T=\"$D/.download.tgz\" && curl -fL --proto '=https' -o \"$T\" '{url}' \
         && echo '{sha256}  '\"$T\" | sha256sum -c - && tar xzf \"$T\" -C \"$D\" --strip-components=1 \
         && rm -f \"$T\" && echo \"Installed in $D\""
    )
}

/// The install offered for `kind` on `platform`; `has_brew` is whether Homebrew
/// is on this Mac. Pure + tested.
pub fn offer_for(kind: RuntimeKind, platform: Platform, state_dir: &Path, has_brew: bool) -> Answer<InstallOffer> {
    let bash = |command: String, version: Option<&str>| {
        Answer::Known(InstallOffer { command, shell: "bash", version: version.map(str::to_string) })
    };
    let linux_x64 = platform.os == Os::Linux && platform.x64;
    match kind {
        RuntimeKind::OpenAiCompat => Answer::unsupported(WHY_NO_INSTALL),
        RuntimeKind::LlamaServer => match platform.os {
            Os::Linux if linux_x64 => {
                let dir = install_root(kind, state_dir).unwrap_or_default();
                bash(archive_command(&dir, LLAMA_URL, LLAMA_SHA256), Some(LLAMA_TAG))
            }
            Os::Macos if has_brew => bash("brew install llama.cpp".to_string(), None),
            Os::Macos => Answer::unsupported(WHY_NEEDS_HOMEBREW),
            Os::Windows => Answer::Known(InstallOffer { command: "winget install llama.cpp".to_string(), shell: "default", version: None }),
            _ => Answer::unsupported(WHY_INSTALL_UNMEASURED),
        },
        RuntimeKind::LmStudio => match platform.os {
            Os::Linux | Os::Macos => bash(LMSTUDIO_SCRIPT.to_string(), None),
            _ => Answer::unsupported(WHY_INSTALL_UNMEASURED),
        },
        RuntimeKind::Lemonade => {
            if linux_x64 {
                let dir = install_root(kind, state_dir).unwrap_or_default();
                bash(archive_command(&dir, LEMONADE_URL, LEMONADE_SHA256), Some(LEMONADE_VERSION))
            } else {
                Answer::unsupported(WHY_INSTALL_UNMEASURED)
            }
        }
    }
}

/// [`offer_for`] on this machine.
pub fn offer(kind: RuntimeKind) -> Answer<InstallOffer> {
    let has_brew = cfg!(target_os = "macos") && crate::paths::binary_on_path("brew");
    offer_for(kind, Platform::current(), &crate::storage::state_dir(), has_brew)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINUX: Platform = Platform { os: Os::Linux, x64: true };

    fn offer_of(kind: RuntimeKind, platform: Platform, brew: bool) -> Answer<InstallOffer> {
        offer_for(kind, platform, &PathBuf::from("state").join("dir with space"), brew)
    }

    fn command(answer: Answer<InstallOffer>) -> String {
        match answer {
            Answer::Known(o) => o.command,
            Answer::Unsupported(why) => panic!("no offer: {why}"),
        }
    }

    #[test]
    fn the_archives_are_pinned_and_checked_before_they_are_unpacked() {
        for (kind, url, sha, leaf) in [
            (RuntimeKind::LlamaServer, LLAMA_URL, LLAMA_SHA256, "llama-server"),
            (RuntimeKind::Lemonade, LEMONADE_URL, LEMONADE_SHA256, "lemonade"),
        ] {
            let cmd = command(offer_of(kind, LINUX, false));
            assert!(cmd.contains(&format!("'{url}'")), "{cmd}");
            assert!(url.starts_with("https://github.com/"));
            assert_eq!(sha.len(), 64);
            assert!(sha.bytes().all(|b| b.is_ascii_hexdigit()));
            let check = cmd.find("sha256sum -c").expect("checksum step");
            assert!(cmd.find("tar xzf").unwrap() > check, "unpacked only after the check: {cmd}");
            assert!(cmd.contains(sha), "{cmd}");
            // The destination is the kind's own directory under the state dir, quoted as one word.
            assert!(cmd.starts_with("D='"), "{cmd}");
            assert!(cmd.contains(&format!("runtimes{}{leaf}'", std::path::MAIN_SEPARATOR)) || cmd.contains(&format!("runtimes/{leaf}'")), "{cmd}");
            assert!(cmd.contains("dir with space"), "{cmd}");
        }
        assert!(LLAMA_URL.contains(LLAMA_TAG) && LEMONADE_URL.contains(LEMONADE_VERSION));
    }

    #[test]
    fn lm_studio_uses_its_own_script_without_touching_the_shell_profile() {
        for os in [Os::Linux, Os::Macos] {
            let cmd = command(offer_of(RuntimeKind::LmStudio, Platform { os, x64: false }, false));
            assert_eq!(cmd, "curl -fsSL https://lmstudio.ai/install.sh | bash -s -- --no-modify-path");
        }
        assert_eq!(offer_of(RuntimeKind::LmStudio, Platform { os: Os::Windows, x64: true }, false), Answer::unsupported(WHY_INSTALL_UNMEASURED));
    }

    #[test]
    fn a_platform_nobody_measured_gets_a_reason_not_a_guess() {
        let arm = Platform { os: Os::Linux, x64: false };
        for kind in [RuntimeKind::LlamaServer, RuntimeKind::Lemonade] {
            assert_eq!(offer_of(kind, arm, false), Answer::unsupported(WHY_INSTALL_UNMEASURED), "{kind:?}");
        }
        let mac = Platform { os: Os::Macos, x64: false };
        assert_eq!(offer_of(RuntimeKind::Lemonade, mac, true), Answer::unsupported(WHY_INSTALL_UNMEASURED));
        assert_eq!(offer_of(RuntimeKind::LlamaServer, mac, false), Answer::unsupported(WHY_NEEDS_HOMEBREW));
        assert_eq!(command(offer_of(RuntimeKind::LlamaServer, mac, true)), "brew install llama.cpp");
        assert_eq!(offer_of(RuntimeKind::OpenAiCompat, LINUX, true), Answer::unsupported(WHY_NO_INSTALL));
    }

    #[test]
    fn only_the_archive_kinds_have_an_install_root() {
        let state = PathBuf::from("s");
        assert_eq!(install_root(RuntimeKind::LlamaServer, &state), Some(state.join("runtimes").join("llama-server")));
        assert_eq!(install_root(RuntimeKind::Lemonade, &state), Some(state.join("runtimes").join("lemonade")));
        assert_eq!(install_root(RuntimeKind::LmStudio, &state), None);
        assert_eq!(install_root(RuntimeKind::OpenAiCompat, &state), None);
    }
}
