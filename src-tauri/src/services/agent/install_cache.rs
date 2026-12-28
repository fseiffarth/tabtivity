//! The download caches installers leave in Tabtivity's install homes.
//!
//! npm, uv and pip keep every package they ever fetched under the home an
//! installer runs with (`agent_install`, `local_runtime::install`). Only the
//! next install reads them, and nothing trimmed them: 11 GB of a 16 GB install
//! home on one machine (`docs/storage_cleanup_plan.md`). They go after a
//! successful install, update or removal and once at every start.
//!
//! Never under a running install: the folders are first moved aside, a rename
//! each, while no install runs in this process or another one
//! ([`agent_install::while_no_install_runs`]), and deleted after that. An
//! install that starts meanwhile finds no cache and makes its own. A deletion
//! cut short is finished by the next one.
//!
//! Installed tools stay whole: npm and uv copy, clone or hard-link out of
//! their caches. uv links into its cache only when told to (`link-mode`), so its
//! cache stays when an installed tool does ([`uv_links_in`]). An installer wrote these trees, so they are
//! opened by handle and no link is followed.

use std::path::{Path, PathBuf};

use crate::services::agent_install;
use crate::services::home_io::HomeDir;

/// What a folder on its way out is called: its name and this.
pub(super) const ASIDE: &str = ".cleared";

/// Deepest folder level looked at below uv's own folder.
const MAX_DEPTH: usize = 48;

/// A cache folder: its parent under a home, and its name.
pub(super) type Cache = (&'static str, &'static str);

/// uv's cache, on Linux and macOS and on Windows.
const UV: &[Cache] = &[(".cache", "uv"), ("AppData/Local/uv", "cache")];

/// The caches under an install home, on every OS.
const CACHES: &[Cache] = &[
    (".npm", "_cacache"),
    (".npm", "_npx"),
    (".npm", "_logs"),
    ("AppData/Local/npm-cache", "_cacache"),
    ("AppData/Local/npm-cache", "_npx"),
    ("AppData/Local/npm-cache", "_logs"),
    (".cache", "pip"),
    ("Library/Caches", "pip"),
    ("AppData/Local/pip", "Cache"),
];

/// Every cache folder; uv's only when nothing installed links into it.
fn caches(uv_links: bool) -> impl Iterator<Item = &'static Cache> {
    CACHES.iter().chain(if uv_links { &[] } else { UV })
}

/// Whether a tool uv installed under `root` is a link into uv's cache. Nothing
/// is followed on the way; a tree too deep to be a tool's counts as linked.
fn uv_links_in(root: &Path) -> bool {
    fn links(dir: &Path, caches: &[PathBuf], depth: usize) -> bool {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return false;
        };
        entries.flatten().any(|entry| match entry.file_type() {
            Ok(kind) if kind.is_symlink() => {
                entry.path().canonicalize().is_ok_and(|to| caches.iter().any(|cache| to.starts_with(cache)))
            }
            Ok(kind) if kind.is_dir() => depth >= MAX_DEPTH || links(&entry.path(), caches, depth + 1),
            _ => false,
        })
    }
    let caches: Vec<PathBuf> =
        UV.iter().filter_map(|(parent, name)| root.join(parent).join(name).canonicalize().ok()).collect();
    !caches.is_empty() && links(&root.join(".local").join("share").join("uv"), &caches, 0)
}

/// Rename each of `caches` under `root` out of the way.
pub(super) fn set_aside<'a>(root: &Path, caches: impl Iterator<Item = &'a Cache>) {
    for (parent, name) in caches {
        let Some(file) = HomeDir::open_existing(root, parent).and_then(|dir| dir.file(name)) else {
            continue;
        };
        if file.exists() {
            if let Err(e) = file.rename_aside(ASIDE) {
                eprintln!("install cache: {}: {e}", file.path().display());
            }
        }
    }
}

/// Delete what [`set_aside`] moved, now or in a run that was cut short.
pub(super) fn remove_aside<'a>(root: &Path, caches: impl Iterator<Item = &'a Cache>) {
    for (parent, name) in caches {
        let Some(dir) = HomeDir::open_existing(root, parent) else {
            continue;
        };
        let aside = format!("{name}{ASIDE}");
        for entry in dir.names().iter().filter(|entry| entry.starts_with(&aside)) {
            if let Err(e) = dir.remove_tree(entry) {
                eprintln!("install cache: {}: {e}", dir.path().join(entry).display());
            }
        }
    }
}

/// Clear the caches of both install homes, unless an install is running (it
/// clears them when it is done). Blocking: gigabytes of small files.
pub fn clear() {
    // A server's install home is the administrator's.
    if crate::services::server::is_server() {
        return;
    }
    let state_dir = crate::storage::state_dir();
    let roots = [
        agent_install::install_root_in(&state_dir),
        crate::services::local_runtime::install::install_root_of(&state_dir),
    ];
    // Read before the lock: an install waits for what runs under it.
    let linked = roots.each_ref().map(|root| uv_links_in(root));
    let moved = agent_install::while_no_install_runs(|| {
        roots.iter().zip(linked).for_each(|(root, uv_links)| set_aside(root, caches(uv_links)));
    });
    if moved.is_some() {
        roots.iter().for_each(|root| remove_aside(root, caches(false)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, parts: &[&str]) -> PathBuf {
        let path = parts.iter().fold(root.to_path_buf(), |p, part| p.join(part));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "x").unwrap();
        path
    }

    #[test]
    fn only_the_caches_go() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let gone = [
            put(root, &[".npm", "_cacache", "content-v2", "a"]),
            put(root, &[".npm", "_npx", "1", "package.json"]),
            put(root, &[".cache", "uv", "wheels", "a"]),
            put(root, &["AppData", "Local", "uv", "cache", "a"]),
            put(root, &["Library", "Caches", "pip", "a"]),
            // Left by a run that was cut short.
            put(root, &[".npm", "_cacache.cleared", "a"]),
            put(root, &[".npm", "_cacache.cleared.1", "a"]),
        ];
        let kept = [
            put(root, &["npm", "lib", "node_modules", "tool", "index.js"]),
            put(root, &[".local", "share", "uv", "tools", "t", "bin", "t"]),
            put(root, &[".cache", "opencode", "bin", "rg"]),
            put(root, &["Library", "Caches", "other", "a"]),
            put(root, &[".npm", "_update-notifier-last-checked"]),
            put(root, &[".claude.json"]),
        ];
        set_aside(root, caches(false));
        assert!(!root.join(".npm").join("_cacache").exists(), "free for an install that starts now");
        remove_aside(root, caches(false));
        for path in &gone {
            assert!(!path.exists(), "{}", path.display());
        }
        for path in &kept {
            assert!(path.is_file(), "{}", path.display());
        }
        let names = HomeDir::open_existing(root, ".npm").unwrap().names();
        assert_eq!(names, ["_update-notifier-last-checked"]);
        // Nothing there: nothing to do.
        set_aside(&root.join("missing"), caches(false));
        remove_aside(&root.join("missing"), caches(false));
        assert!(!root.join("missing").exists());
    }

    #[test]
    fn a_uv_cache_that_tools_link_into_stays() {
        let tmp = tempfile::tempdir().unwrap();
        let uv = put(tmp.path(), &[".cache", "uv", "a"]);
        let npm = put(tmp.path(), &[".npm", "_cacache", "a"]);
        set_aside(tmp.path(), caches(true));
        remove_aside(tmp.path(), caches(false));
        assert!(uv.is_file() && !npm.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_tool_that_links_into_the_uv_cache_is_seen() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let cached = put(root, &[".cache", "uv", "archive-v0", "a.py"]);
        let tool = put(root, &[".local", "share", "uv", "tools", "t", "lib", "own.py"]);
        // What every uv tool has: a link to its interpreter, elsewhere.
        symlink(&tool, tool.with_file_name("python")).unwrap();
        assert!(!uv_links_in(root));
        symlink(&cached, tool.with_file_name("a.py")).unwrap();
        assert!(uv_links_in(root));
    }

    #[cfg(unix)]
    #[test]
    fn a_planted_link_is_never_followed() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("root");
        let outside = put(tmp.path(), &["outside", "uv", "keep"]);
        std::fs::create_dir_all(root.join(".npm")).unwrap();
        symlink(tmp.path().join("outside"), root.join(".cache")).unwrap();
        symlink(tmp.path().join("outside"), root.join(".npm").join("_cacache")).unwrap();
        set_aside(&root, caches(false));
        remove_aside(&root, caches(false));
        assert!(outside.is_file());
        assert!(root.join(".npm").join("_cacache").symlink_metadata().is_err(), "the link itself goes");
    }
}
