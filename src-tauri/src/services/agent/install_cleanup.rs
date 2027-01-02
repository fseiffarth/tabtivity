//! What an agent CLI's installer leaves behind, taken away after a run that
//! worked.
//!
//! Two things grew without end in the install home (`agent_install`, 13 GB on
//! one machine by 2027-01-01):
//!
//! - **Codex's releases.** Its installer unpacks each one (~560 MB) beside the
//!   others under `.codex/packages/standalone/releases/`, points the `current`
//!   link at it and removes none. Kept: the current one, the newest other (to
//!   go back to), and any a running program was started from.
//! - **The download caches** of npm and uv ([`CACHES`]). They only save a
//!   download an update makes anyway. Cleared only while no other install
//!   runs, which could be reading them.
//!
//! Nothing is deleted in place: each folder is renamed into the run's own temp
//! dir (`install_fence::RunTmp`, same filesystem), which goes when the run
//! ends; what a killed app leaves there, the next run sweeps. An installer
//! wrote this tree, so a folder is touched only where it really is
//! ([`real_dir_in`]), never through a link left in its path.
//!
//! Whether a release is in use is asked of the process table, not of the
//! rename: Windows lets a folder be renamed under the program running from it.
//!
//! AppHandle-free.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::services::{agent_install, agent_versions, proc_table};

/// Codex's standalone install, relative to the install home.
const CODEX_STANDALONE: &[&str] = &[".codex", "packages", "standalone"];

/// A download cache in the install home.
struct Cache {
    /// Where it lies, relative to the install home.
    rel: &'static [&'static str],
    uv: bool,
}

/// The caches npm and uv keep under the home an installer runs with
/// (`agent_install::install_env_for`). npm: the downloads only, not its logs.
const CACHES: &[Cache] = &[
    Cache { rel: &[".npm", "_cacache"], uv: false },
    Cache { rel: &["AppData", "Local", "npm-cache", "_cacache"], uv: false },
    Cache { rel: &[".cache", "uv"], uv: true },
    Cache { rel: &["AppData", "Local", "uv", "cache"], uv: true },
];

/// Clean up after `agent_id`'s installer ended well, while its install lock is
/// held: what goes is moved into `tmp`, the run's temp dir. Returns whether
/// anything was. Best effort: what cannot be moved stays for the next run.
pub fn after_install(agent_id: &str, root: &Path, tmp: &Path) -> bool {
    let mut moved = 0;
    // On a server every user runs these releases, and another user's programs
    // cannot be asked what they run from.
    let shared = crate::services::server::is_server() || crate::services::server::cli_root().is_some();
    if agent_id == "codex" && !shared {
        moved += drop_old_codex_releases(root, tmp, running_programs);
    }
    let uv_links = std::env::var("UV_LINK_MODE").is_ok_and(|mode| mode.trim().eq_ignore_ascii_case("symlink"));
    agent_install::while_alone(|| moved += drop_caches(root, tmp, uv_links));
    moved > 0
}

/// `base` joined with `rel`, when that is a real folder there: no part of
/// `rel` is a link (or a Windows junction) to somewhere else.
pub(crate) fn real_dir_in(base: &Path, rel: &[&str]) -> Option<PathBuf> {
    let real_base = base.canonicalize().ok()?;
    let want = rel.iter().fold(real_base, |p, seg| p.join(seg));
    (want.is_dir() && want.canonicalize().ok()? == want).then_some(want)
}

/// Move `dir` into `tmp` under a name of its own.
fn move_into(dir: &Path, tmp: &Path) -> bool {
    // The run could have put a link in its temp dir's place.
    if !std::fs::symlink_metadata(tmp).is_ok_and(|m| m.file_type().is_dir()) {
        return false;
    }
    let Ok(slot) = tempfile::Builder::new().prefix("old-").tempdir_in(tmp) else { return false };
    std::fs::rename(dir, slot.path().join("dir")).is_ok() && {
        // `tmp` removes it, once, at the end of the run.
        let _ = slot.keep();
        true
    }
}

fn drop_caches(root: &Path, tmp: &Path, uv_links: bool) -> usize {
    CACHES
        .iter()
        // With `UV_LINK_MODE=symlink` the installed tools are links into it.
        .filter(|cache| !(cache.uv && uv_links))
        .filter_map(|cache| real_dir_in(root, cache.rel))
        .filter(|dir| move_into(dir, tmp))
        .count()
}

/// The programs running now, or `None` when that cannot be told: no process
/// table, or a Codex whose program is not readable (it can switch that off for
/// itself on Linux).
fn running_programs() -> Option<Vec<PathBuf>> {
    let table = proc_table::snapshot_within(std::time::Duration::ZERO);
    let mut programs = Vec::new();
    for proc_ in table.procs() {
        match proc_table::image_path(proc_.pid) {
            Some(path) => programs.push(path),
            None if proc_.comm.starts_with("codex") => return None,
            None => {}
        }
    }
    (!programs.is_empty()).then_some(programs)
}

fn drop_old_codex_releases(root: &Path, tmp: &Path, running: impl FnOnce() -> Option<Vec<PathBuf>>) -> usize {
    let Some(standalone) = real_dir_in(root, CODEX_STANDALONE) else { return 0 };
    let Some(releases) = real_dir_in(&standalone, &["releases"]) else { return 0 };
    // No `current` among them: not the layout this knows, so nothing goes.
    let Some(current) = standalone.join("current").canonicalize().ok().filter(|c| c.parent() == Some(&releases)) else {
        return 0;
    };
    let Ok(entries) = std::fs::read_dir(&releases) else { return 0 };
    let names: Vec<OsString> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| e.file_name())
        .collect();
    let old = old_releases(&names, current.file_name().unwrap_or_default());
    if old.is_empty() {
        return 0;
    }
    let Some(running) = running() else { return 0 };
    // As the kernel names them and resolved: a path may come back either way.
    let running: Vec<PathBuf> = running.into_iter().flat_map(|p| p.canonicalize().ok().into_iter().chain([p])).collect();
    old.iter()
        .map(|name| releases.join(name))
        .filter(|dir| !running.iter().any(|program| program.starts_with(dir)))
        .filter(|dir| move_into(dir, tmp))
        .count()
}

/// Of the release folders `names` (`<version>-<target>`), those neither
/// `current` nor the newest other. Another name (a staging folder) is no
/// release and is left alone.
fn old_releases(names: &[OsString], current: &std::ffi::OsStr) -> Vec<String> {
    let mut others: Vec<String> = names
        .iter()
        .filter(|name| name.as_os_str() != current)
        .filter_map(|name| name.to_str())
        .filter(|name| name.starts_with(|c: char| c.is_ascii_digit()) && name.contains('.') && name.contains('-'))
        .map(str::to_string)
        .collect();
    others.sort_by(|a, b| agent_versions::version_cmp(b, a));
    others.into_iter().skip(1).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const TARGET: &str = "x86_64-test";

    fn link_dir(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        // A junction, as the installer makes: a symlink needs a privilege.
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let line = format!("/D /C mklink /J \"{}\" \"{}\"", link.display(), target.display());
            assert!(std::process::Command::new("cmd").raw_arg(line).output().unwrap().status.success());
        }
    }

    struct Fixture {
        _dir: tempfile::TempDir,
        root: PathBuf,
        tmp: PathBuf,
        releases: PathBuf,
    }

    /// An install home with these Codex releases, the last one current.
    fn codex(versions: &[&str]) -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("install");
        let tmp = root.join(".tmp").join("run-1");
        let standalone = CODEX_STANDALONE.iter().fold(root.clone(), |p, s| p.join(s));
        let releases = standalone.join("releases");
        std::fs::create_dir_all(&tmp).unwrap();
        for version in versions {
            let bin = releases.join(format!("{version}-{TARGET}")).join("bin");
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("codex"), version).unwrap();
        }
        link_dir(&releases.join(format!("{}-{TARGET}", versions.last().unwrap())), &standalone.join("current"));
        Fixture { _dir: dir, root, tmp, releases }
    }

    fn left(fx: &Fixture) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&fx.releases)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().replace(&format!("-{TARGET}"), ""))
            .collect();
        names.sort();
        names
    }

    fn elsewhere() -> Option<Vec<PathBuf>> {
        Some(vec![PathBuf::from("elsewhere")])
    }

    #[test]
    fn the_current_and_the_newest_other_codex_release_stay() {
        // 0.99 sorts after 0.100 as text.
        let fx = codex(&["0.98.0", "0.99.0", "0.100.0", "0.101.0"]);
        std::fs::create_dir(fx.releases.join(".staging.0.102.0")).unwrap();
        assert_eq!(drop_old_codex_releases(&fx.root, &fx.tmp, elsewhere), 2);
        assert_eq!(left(&fx), [".staging.0.102.0", "0.100.0", "0.101.0"]);
        // Moved, not yet deleted: the run's temp dir takes them along.
        assert_eq!(std::fs::read_dir(&fx.tmp).unwrap().count(), 2);
        assert_eq!(drop_old_codex_releases(&fx.root, &fx.tmp, elsewhere), 0);
    }

    #[test]
    fn a_codex_release_in_use_stays() {
        let fx = codex(&["0.1.0", "0.2.0", "0.3.0", "0.4.0"]);
        let program = fx.releases.join(format!("0.1.0-{TARGET}")).join("bin").join("codex");
        assert_eq!(drop_old_codex_releases(&fx.root, &fx.tmp, || Some(vec![program])), 1);
        assert_eq!(left(&fx), ["0.1.0", "0.3.0", "0.4.0"]);
    }

    #[test]
    fn nothing_goes_when_the_running_programs_or_the_current_release_are_unknown() {
        let fx = codex(&["0.1.0", "0.2.0", "0.3.0"]);
        assert_eq!(drop_old_codex_releases(&fx.root, &fx.tmp, || None), 0);
        let current = fx.releases.parent().unwrap().join("current");
        std::fs::remove_dir(&current).or_else(|_| std::fs::remove_file(&current)).unwrap();
        assert_eq!(drop_old_codex_releases(&fx.root, &fx.tmp, elsewhere), 0);
        assert_eq!(left(&fx), ["0.1.0", "0.2.0", "0.3.0"]);
    }

    #[test]
    fn the_running_programs_include_this_one() {
        let own = std::env::current_exe().unwrap().canonicalize().unwrap();
        // `None` is an answer too: a Codex may run on the machine.
        if let Some(programs) = running_programs() {
            assert!(programs.iter().any(|p| p.canonicalize().is_ok_and(|p| p == own)), "{own:?}");
        }
    }

    fn make_caches(root: &Path) {
        for cache in CACHES {
            let dir = cache.rel.iter().fold(root.to_path_buf(), |p, s| p.join(s));
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("blob"), "x").unwrap();
        }
    }

    #[test]
    fn the_download_caches_go_and_what_lies_beside_them_stays() {
        let fx = codex(&["0.1.0"]);
        make_caches(&fx.root);
        let tools = fx.root.join("npm").join("node_modules");
        let logs = fx.root.join(".npm").join("_logs");
        std::fs::create_dir_all(&tools).unwrap();
        std::fs::create_dir_all(&logs).unwrap();
        assert_eq!(drop_caches(&fx.root, &fx.tmp, false), CACHES.len());
        assert!(tools.is_dir() && logs.is_dir());
        assert!(CACHES.iter().all(|c| real_dir_in(&fx.root, c.rel).is_none()));
    }

    #[test]
    fn uvs_cache_stays_when_the_tools_are_links_into_it() {
        let fx = codex(&["0.1.0"]);
        make_caches(&fx.root);
        drop_caches(&fx.root, &fx.tmp, true);
        for cache in CACHES {
            assert_eq!(real_dir_in(&fx.root, cache.rel).is_some(), cache.uv, "{:?}", cache.rel);
        }
    }

    #[test]
    fn a_link_an_installer_left_is_never_followed() {
        let fx = codex(&["0.1.0"]);
        let outside = fx._dir.path().join("outside");
        std::fs::create_dir_all(outside.join("_cacache")).unwrap();
        link_dir(&outside, &fx.root.join(".npm"));
        assert_eq!(drop_caches(&fx.root, &fx.tmp, false), 0);
        assert!(outside.join("_cacache").is_dir());
        // Nor is the run's temp dir, when a link took its place.
        make_caches(&fx.root.join("other"));
        std::fs::remove_dir(&fx.tmp).unwrap();
        link_dir(&outside, &fx.tmp);
        assert_eq!(drop_caches(&fx.root.join("other"), &fx.tmp, false), 0);
    }
}
