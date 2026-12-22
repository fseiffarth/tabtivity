//! The Ollama jobs of the live diagnostic. Not fenced and not confined to a
//! temp dir: Ollama's installer writes `/Applications`, Homebrew its prefix.
//! Only for a throwaway CI machine, which [`refuse_outside_ci`] insists on.
//!
//! - `brew` (Apple Silicon): Homebrew's formula, made to look outdated; the
//!   upgrade line the app offers must update the copy the app resolves.
//! - `app`: a plain one-click install, the version read back, the upgrade line
//!   run over it.
//!
//! In the table, "install" is the install, "version" the app's version status,
//! "update" the upgrade line the app offers, "version after" what it left.

use super::{ctx, tail, Report};
use std::path::{Path, PathBuf};

const APP: &str = "/Applications/Ollama.app";
/// The version the brew job's keg is renamed to, so an upgrade has work.
const OLD: &str = "0.0.1";

/// Refuse unless this is a Mac that says it is a CI runner.
pub(super) fn refuse_outside_ci(macos: bool, env: impl Fn(&str) -> Option<String>) -> Result<(), String> {
    let ci = ["CI", "GITHUB_ACTIONS"].iter().all(|name| env(name).as_deref() == Some("true"));
    if macos && ci {
        return Ok(());
    }
    Err("the Ollama jobs write /Applications: they run only on a macOS CI runner (CI and GITHUB_ACTIONS = true)".into())
}

/// Run a program with the app's `PATH`, its output printed into the log.
fn run_command(program: &str, args: &[&str]) -> Result<String, String> {
    println!("$ {program} {}", args.join(" "));
    let out = crate::paths::command_no_window(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| format!("cannot start {program}: {e}"))?;
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    println!("{text}");
    if !out.status.success() {
        return Err(format!("{program} {} failed ({}):\n{}", args.join(" "), out.status, tail(&text, 15)));
    }
    Ok(text)
}

/// The `ollama` the app runs, links resolved.
fn resolved() -> Result<PathBuf, String> {
    let found = crate::paths::resolve_executable("ollama").ok_or("the app finds no `ollama`")?;
    found.canonicalize().map_err(|e| format!("{}: {e}", found.display()))
}

/// The version the app reads, and the upgrade line it offers.
async fn status() -> (String, String) {
    let status = crate::commands::ollama::ollama_version_status(false).await;
    (status.current, status.install_cmd)
}

async fn version_step(report: &Report, step: &str) {
    report
        .step(step, async {
            let (current, _) = status().await;
            let path = resolved()?;
            if current.is_empty() {
                return Err(format!("the app reads no version from {}", path.display()));
            }
            Ok(format!("{current} ({})", path.display()))
        })
        .await;
}

async fn app_job(report: &Report) {
    let installed = report
        .step("install", async {
            if Path::new(APP).exists() || resolved().is_ok() {
                return Err("this machine already has Ollama: the job needs a clean one".into());
            }
            crate::commands::ollama::install_ollama(crate::tauri_host::Ctx(ctx())).await.map_err(|e| tail(&e, 15))?;
            resolved().map(|p| p.display().to_string())
        })
        .await;
    if !installed {
        return;
    }
    version_step(report, "version").await;
    report
        .step("update", async {
            let (_, line) = status().await;
            report.note(&format!("upgrade line: {line}"));
            run_command("sh", &["-c", &line]).map(|out| tail(&out, 3))
        })
        .await;
    version_step(report, "version after").await;
}

/// Install the formula, then rename its keg to an old version, so that Homebrew
/// holds it to be outdated. Answers the resolved (old) copy.
fn install_outdated_formula() -> Result<PathBuf, String> {
    run_command("brew", &["install", "ollama"])?;
    let cellar = PathBuf::from(run_command("brew", &["--cellar", "ollama"])?.trim());
    let keg = std::fs::read_dir(&cellar)
        .map_err(|e| format!("read {}: {e}", cellar.display()))?
        .flatten()
        .map(|entry| entry.path())
        .find(|path| path.is_dir())
        .ok_or_else(|| format!("no installed version in {}", cellar.display()))?;
    run_command("brew", &["unlink", "ollama"])?;
    std::fs::rename(&keg, cellar.join(OLD)).map_err(|e| format!("rename {}: {e}", keg.display()))?;
    run_command("brew", &["link", "ollama"])?;
    let copy = resolved()?;
    if !is_old_keg(&copy) {
        return Err(format!("the app resolves {}, not Homebrew's copy", copy.display()));
    }
    Ok(copy)
}

fn is_old_keg(path: &Path) -> bool {
    let parts: Vec<_> = path.components().map(|c| c.as_os_str().to_string_lossy()).collect();
    parts.windows(3).any(|w| w[0] == "Cellar" && w[1] == "ollama" && w[2] == OLD)
}

async fn brew_job(report: &Report) {
    let installed = report
        .step("install", async {
            if !cfg!(target_arch = "aarch64") {
                return Err("this job is for Apple Silicon (/opt/homebrew)".into());
            }
            if Path::new(APP).exists() {
                return Err(format!("{APP} is already there: the job needs Homebrew's copy alone"));
            }
            install_outdated_formula().map(|p| p.display().to_string())
        })
        .await;
    if !installed {
        return;
    }
    version_step(report, "version").await;
    report
        .step("update", async {
            let (_, line) = status().await;
            report.note(&format!("upgrade line: {line}"));
            run_command("sh", &["-c", &line])?;
            // By what it did, not by how the line is spelled: the copy the app
            // resolves is a newer one, and no second Ollama appeared.
            let after = resolved()?;
            if Path::new(APP).exists() {
                return Err(format!("the line installed {APP} beside Homebrew's copy; the app resolves {}", after.display()));
            }
            if is_old_keg(&after) {
                return Err(format!("the app still resolves the old copy, {}", after.display()));
            }
            Ok(after.display().to_string())
        })
        .await;
    version_step(report, "version after").await;
}

pub(super) async fn run(case: &str, report: &Report) {
    if let Err(refusal) = refuse_outside_ci(cfg!(target_os = "macos"), |name| std::env::var(name).ok()) {
        return report.mark("install", "fail", &refusal);
    }
    match case {
        "app" => app_job(report).await,
        "brew" => brew_job(report).await,
        other => report.mark("install", "fail", &format!("unknown Ollama case {other}")),
    }
}

#[test]
fn the_ollama_jobs_refuse_any_machine_but_a_mac_ci_runner() {
    let ci = |name: &str| ["CI", "GITHUB_ACTIONS"].contains(&name).then(|| "true".to_string());
    assert!(refuse_outside_ci(true, ci).is_ok());
    assert!(refuse_outside_ci(false, ci).is_err());
    assert!(refuse_outside_ci(true, |_| None).is_err());
    assert!(refuse_outside_ci(true, |name| (name == "CI").then(|| "true".to_string())).is_err());
    assert!(is_old_keg(Path::new("/opt/homebrew/Cellar/ollama/0.0.1/bin/ollama")));
    assert!(!is_old_keg(Path::new("/opt/homebrew/Cellar/ollama/0.40.2/bin/ollama")));
}
