use std::path::Path;

#[cfg(unix)]
use super::source::formula_brew_for;
use super::source::{reinstall_line, source_for, upgrade_line, OllamaSource};
use crate::paths::OsKind;

#[cfg(unix)]
#[test]
fn the_formulas_ollama_on_a_mac_or_linux_is_updated_by_its_own_brew() {
    for prefix in ["/opt/homebrew", "/usr/local", "/home/linuxbrew/.linuxbrew"] {
        let real = Path::new(prefix).join("Cellar").join("ollama").join("0.14.0").join("bin").join("ollama");
        let brew = Path::new(prefix).join("bin").join("brew");
        for os in [OsKind::Macos, OsKind::Unix] {
            assert_eq!(formula_brew_for(os, &real), Some(brew.clone()));
            assert_eq!(source_for(os, &real, &real), OllamaSource::Brew(brew.clone()));
        }
        assert_eq!(formula_brew_for(OsKind::Windows, &real), None);
        let line = upgrade_line(&OllamaSource::Brew(brew.clone()), "installer").unwrap();
        assert!(line.ends_with(" upgrade ollama") && line.contains("brew"), "{line}");
        assert!(reinstall_line(&OllamaSource::Brew(brew), "installer").ends_with(" reinstall ollama"));
    }
    // The cask's link and the install script's both end in the app.
    let app = Path::new(crate::paths::MACOS_OLLAMA_CLI_DIR).join("ollama");
    assert_eq!(formula_brew_for(OsKind::Macos, &app), None);
    let other = Path::new("/opt/homebrew").join("Cellar").join("ollama-helper").join("bin").join("ollama");
    assert_eq!(formula_brew_for(OsKind::Macos, &other), None);
}

#[cfg(unix)]
#[test]
fn linux_updates_the_copy_in_use_or_says_the_script_cannot() {
    let linux = |found: &str, real: &str| source_for(OsKind::Unix, Path::new(found), Path::new(real));
    assert_eq!(linux("/usr/local/bin/ollama", "/usr/local/bin/ollama"), OllamaSource::Installer);
    assert_eq!(linux("/usr/bin/ollama", "/usr/bin/ollama"), OllamaSource::Installer);
    assert_eq!(linux("/snap/bin/ollama", "/usr/bin/snap"), OllamaSource::Snap);
    let own = linux("/home/u/.local/bin/ollama", "/home/u/.local/bin/ollama");
    assert_eq!(own, OllamaSource::Shadowing("/home/u/.local/bin/ollama".into()));
    assert_eq!(upgrade_line(&own, "installer"), None);
    assert_eq!(upgrade_line(&OllamaSource::Snap, "installer").as_deref(), Some("sudo snap refresh ollama"));
    // A link from a home folder to the script's copy is the script's copy.
    assert_eq!(linux("/home/u/.local/bin/ollama", "/usr/local/bin/ollama"), OllamaSource::Installer);
}

#[test]
fn windows_uses_scoop_or_chocolatey_when_the_program_is_theirs() {
    let win = |found: &str| source_for(OsKind::Windows, Path::new(found), Path::new(found));
    assert_eq!(win(r"C:\Users\u\scoop\shims\ollama.exe"), OllamaSource::Scoop { global: false });
    assert_eq!(win(r"C:\ProgramData\scoop\apps\ollama\current\ollama.exe"), OllamaSource::Scoop { global: true });
    assert_eq!(win(r"C:\ProgramData\chocolatey\bin\ollama.exe"), OllamaSource::Chocolatey);
    assert_eq!(win(r"C:\Users\u\AppData\Local\Programs\Ollama\ollama.exe"), OllamaSource::Installer);
    assert_eq!(upgrade_line(&OllamaSource::Scoop { global: false }, "winget").as_deref(), Some("scoop update ollama"));
    let choco = upgrade_line(&OllamaSource::Chocolatey, "winget").unwrap();
    assert!(choco.contains("-Verb RunAs") && choco.contains("choco upgrade ollama -y"), "{choco}");
}

#[test]
fn ollamas_own_copy_keeps_the_installers_lines() {
    assert_eq!(upgrade_line(&OllamaSource::Installer, "installer").as_deref(), Some("installer"));
    assert_eq!(reinstall_line(&OllamaSource::Installer, "installer"), "installer");
}
