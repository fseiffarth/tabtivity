//! One npm download cache for every agent home, on Windows.
//!
//! npm keeps its downloads under `%LOCALAPPDATA%`, which an agent tab has
//! pointed at its scope's own home (`agent_home::windows_profile_env`), so each
//! project filled a cache of its own with the same packages. `npm_config_cache`
//! sends them all to `<state_dir>/agent-cache/npm` instead.
//!
//! **Windows only, on purpose.** An agent there runs with the user's full
//! rights, so a shared folder opens nothing new. On Linux and macOS the fence
//! keeps projects apart, and a cache every project can write would let one
//! project's agent change what another installs: npm checks a download against
//! the cache's own index unless a lockfile names its hash.
//!
//! AppHandle-free.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::services::agent_home::HOMES_DIR;
use crate::services::install_cleanup::real_dir_in;

/// npm's own variable; it reads the name in any case, as Windows does.
const CACHE_VAR: &str = "npm_config_cache";

/// npm's default cache in a Windows home, and the downloads in any cache.
const HOME_CACHE: &[&str] = &["AppData", "Local", "npm-cache"];
const DOWNLOADS: &str = "_cacache";

/// How long a home's old cache must be untouched before it is taken away: an
/// agent that outlived an update of the app still installs through it.
#[cfg_attr(not(windows), allow(dead_code))]
const IDLE: Duration = Duration::from_secs(60 * 60);

fn shared_dir_in(state_dir: &Path) -> PathBuf {
    state_dir.join("agent-cache").join("npm")
}

/// The variable for an agent whose home is `scope_home`; `None` off Windows
/// and for a folder that is not one of the agent homes. npm creates the folder.
pub fn env_for(windows: bool, scope_home: &Path) -> Option<(String, String)> {
    let homes = scope_home.parent().filter(|_| windows)?;
    if homes.file_name()? != HOMES_DIR {
        return None;
    }
    Some((CACHE_VAR.to_string(), shared_dir_in(homes.parent()?).to_string_lossy().into_owned()))
}

/// Startup, off the main thread: the caches the agent homes filled before they
/// shared one. The last used becomes the shared one when there is none yet,
/// the others' downloads are deleted.
#[cfg(windows)]
pub fn adopt_home_caches() {
    adopt_home_caches_in(&crate::storage::state_dir(), IDLE);
}

#[cfg_attr(not(windows), allow(dead_code))]
fn adopt_home_caches_in(state_dir: &Path, idle: Duration) {
    let Ok(homes) = std::fs::read_dir(state_dir.join(HOMES_DIR)) else { return };
    let mut caches: Vec<(SystemTime, PathBuf)> = homes
        .flatten()
        .filter(|home| home.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|home| real_dir_in(&home.path(), HOME_CACHE))
        .filter_map(|cache| Some((last_used(&cache)?, real_dir_in(&cache, &[DOWNLOADS])?)))
        .filter(|(used, _)| used.elapsed().is_ok_and(|age| age >= idle))
        .collect();
    caches.sort_by_key(|(used, _)| std::cmp::Reverse(*used));
    let shared = shared_dir_in(state_dir);
    for (_, downloads) in caches {
        let target = shared.join(DOWNLOADS);
        if !target.exists() && std::fs::create_dir_all(&shared).is_ok() && std::fs::rename(&downloads, &target).is_ok() {
            continue;
        }
        if let Err(e) = std::fs::remove_dir_all(&downloads) {
            eprintln!("npm_cache: remove {}: {e}", downloads.display());
        }
    }
}

/// When npm last ran with `cache`: every run writes a log, every download
/// passes through the temp folder.
fn last_used(cache: &Path) -> Option<SystemTime> {
    let downloads = cache.join(DOWNLOADS);
    [cache.to_path_buf(), cache.join("_logs"), downloads.join("tmp"), downloads]
        .iter()
        .filter_map(|dir| std::fs::metadata(dir).and_then(|m| m.modified()).ok())
        .max()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home_cache(state: &Path, scope: &str, text: &str) -> PathBuf {
        let cache = HOME_CACHE.iter().fold(state.join(HOMES_DIR).join(scope), |p, s| p.join(s));
        std::fs::create_dir_all(cache.join(DOWNLOADS)).unwrap();
        std::fs::create_dir_all(cache.join("_npx")).unwrap();
        std::fs::write(cache.join(DOWNLOADS).join("blob"), text).unwrap();
        cache
    }

    #[test]
    fn every_windows_agent_home_gets_the_same_cache_and_no_other_os_does() {
        let state = Path::new("state");
        let homes = state.join(HOMES_DIR);
        let one = env_for(true, &homes.join("a")).unwrap();
        assert_eq!(one.0, "npm_config_cache");
        assert_eq!(Path::new(&one.1), state.join("agent-cache").join("npm"));
        assert_eq!(env_for(true, &homes.join("b.local")), Some(one));
        assert_eq!(env_for(false, &homes.join("a")), None);
        assert_eq!(env_for(true, &state.join("elsewhere")), None);
    }

    #[test]
    fn one_home_cache_becomes_the_shared_one_and_the_others_go() {
        let tmp = tempfile::tempdir().unwrap();
        let state = tmp.path();
        let caches = [home_cache(state, "a", "a"), home_cache(state, "b", "b")];
        adopt_home_caches_in(state, Duration::ZERO);
        let shared = shared_dir_in(state).join(DOWNLOADS).join("blob");
        let text = std::fs::read_to_string(&shared).unwrap();
        assert!(text == "a" || text == "b", "{text}");
        for cache in &caches {
            assert!(!cache.join(DOWNLOADS).exists());
            // What `npx` installed there may be running: only downloads go.
            assert!(cache.join("_npx").is_dir());
        }
        // A later start keeps the shared one and clears what an old tab wrote.
        let again = home_cache(state, "a", "late");
        adopt_home_caches_in(state, Duration::ZERO);
        assert!(!again.join(DOWNLOADS).exists());
        assert_eq!(std::fs::read_to_string(&shared).unwrap(), text);
    }

    #[test]
    fn a_cache_used_lately_is_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = home_cache(tmp.path(), "a", "a");
        adopt_home_caches_in(tmp.path(), IDLE);
        assert!(cache.join(DOWNLOADS).join("blob").is_file());
        assert!(!shared_dir_in(tmp.path()).exists());
    }
}
