//! Which installation the `ollama` in use belongs to, so the update line is one
//! that changes that copy and not one that writes another beside it.

use std::path::{Path, PathBuf};

use crate::paths::OsKind;

/// Who installed the `ollama` a bare spawn runs here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum OllamaSource {
    /// ollama.com's own installer (winget, `install.sh`, the Mac app), and
    /// whatever its update line can replace.
    Installer,
    /// Homebrew's formula; the `brew` that owns it.
    Brew(PathBuf),
    /// The Linux snap.
    Snap,
    /// Scoop (Windows); `global` under `ProgramData`.
    Scoop { global: bool },
    /// Chocolatey (Windows).
    Chocolatey,
    /// Linux: a copy somewhere the install script does not write, and which
    /// comes before anything it would.
    Shadowing(PathBuf),
}

/// Where `install.sh` puts the program (`/usr/local/bin`, else `/usr/bin`, `/bin`).
const SCRIPT_DIRS: &[&str] = &["/usr/local/bin", "/usr/bin", "/bin"];

/// The `brew` that owns `real` (the `ollama` in use, links resolved), when it
/// is Homebrew's formula: a file in `<prefix>/Cellar/ollama/…`, on a Mac or
/// with Homebrew on Linux. The cask's `ollama` resolves into Ollama.app, so it
/// is none. Pure.
pub(super) fn formula_brew_for(os: OsKind, real: &Path) -> Option<PathBuf> {
    if os == OsKind::Windows {
        return None;
    }
    let parts: Vec<_> = real.components().collect();
    let cellar = parts
        .windows(2)
        .position(|w| w[0].as_os_str() == "Cellar" && w[1].as_os_str() == "ollama")?;
    let prefix: PathBuf = parts[..cellar].iter().collect();
    Some(prefix.join("bin").join("brew"))
}

/// The source of the program found at `found`, which resolves to `real`. Pure.
pub(super) fn source_for(os: OsKind, found: &Path, real: &Path) -> OllamaSource {
    if let Some(brew) = formula_brew_for(os, real) {
        return OllamaSource::Brew(brew);
    }
    match os {
        OsKind::Macos => OllamaSource::Installer,
        OsKind::Unix => {
            // `/snap/bin/ollama` is a link to the `snap` program itself.
            let snap = found.starts_with("/snap")
                || found.starts_with("/var/lib/snapd/snap")
                || real.file_name().is_some_and(|name| name == "snap");
            if snap {
                OllamaSource::Snap
            } else if real.parent().is_some_and(|dir| SCRIPT_DIRS.iter().any(|s| dir == Path::new(s))) {
                OllamaSource::Installer
            } else {
                OllamaSource::Shadowing(found.to_path_buf())
            }
        }
        OsKind::Windows => {
            // Split by hand: a Windows path, on whatever OS this is tested.
            let text = found.to_string_lossy().to_ascii_lowercase();
            let parts: Vec<&str> = text.split(['\\', '/']).collect();
            let pair = |a: &str, b: &[&str]| parts.windows(2).any(|w| w[0] == a && b.contains(&w[1]));
            if pair("scoop", &["shims", "apps"]) {
                OllamaSource::Scoop { global: parts.contains(&"programdata") }
            } else if pair("chocolatey", &["bin", "lib"]) {
                OllamaSource::Chocolatey
            } else {
                OllamaSource::Installer
            }
        }
    }
}

/// [`source_for`] the `ollama` in use on this machine.
pub(crate) fn current() -> OllamaSource {
    let Some(found) = crate::paths::resolve_executable("ollama") else {
        return OllamaSource::Installer;
    };
    let real = found.canonicalize().unwrap_or_else(|_| found.clone());
    source_for(OsKind::current(), &found, &real)
}

/// `brew <verb> ollama` with the brew named absolutely: a tab's PATH may lack it.
fn brew_formula_line(brew: &Path, verb: &str) -> String {
    let brew = crate::services::ssh_exec::shell_quote(&brew.to_string_lossy());
    format!("{brew} {verb} ollama")
}

/// A PowerShell line that runs `command` as administrator, in a window that
/// stays open.
fn elevated(command: &str) -> String {
    format!("Start-Process powershell -Verb RunAs -ArgumentList '-NoExit','-Command','{command}'")
}

/// The line that updates `source`, `installer` being ollama.com's own. `None`
/// for a copy no line run here would change. Pure.
pub(super) fn upgrade_line(source: &OllamaSource, installer: &str) -> Option<String> {
    Some(match source {
        OllamaSource::Installer => installer.to_string(),
        OllamaSource::Brew(brew) => brew_formula_line(brew, "upgrade"),
        OllamaSource::Snap => "sudo snap refresh ollama".to_string(),
        OllamaSource::Scoop { global: false } => "scoop update ollama".to_string(),
        OllamaSource::Scoop { global: true } => elevated("scoop update ollama --global"),
        OllamaSource::Chocolatey => elevated("choco upgrade ollama -y"),
        OllamaSource::Shadowing(_) => return None,
    })
}

/// The line that reinstalls a broken `source`, `installer` being the install
/// command. A copy that shadows it gets that too: nothing better is known.
pub(super) fn reinstall_line(source: &OllamaSource, installer: &str) -> String {
    match source {
        OllamaSource::Brew(brew) => brew_formula_line(brew, "reinstall"),
        OllamaSource::Installer | OllamaSource::Shadowing(_) => installer.to_string(),
        other => upgrade_line(other, installer).unwrap_or_else(|| installer.to_string()),
    }
}
