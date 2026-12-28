//! Bounds the package caches in the agent homes.
//!
//! Every scope's agents have a home of their own (`agent_home`), so what npm,
//! uv, pip, Playwright or Go cache there is kept once per project and nothing
//! trimmed it: 14 GB in one home (`docs/storage_cleanup_plan.md`). A home whose
//! caches pass [`CAP`], or that nothing used for [`UNUSED`], loses them;
//! `Settings::agent_cache_trim` turns that off.
//!
//! Only the folders in [`CACHES`] go, each whole: downloads a tool fetches
//! again. Conversations, memory, logins, settings and installed tools
//! (`.local`, npm prefixes, virtualenvs) are not on the list.
//!
//! Nothing goes from under a running agent. While the app runs it only
//! measures and writes down which homes are due ([`note_due`]); the next start
//! moves those caches aside, a rename each, before a tab can open
//! ([`set_due_aside`]), and deletes them on a thread. A home another process
//! uses ([`note_use`]) or a session that outlived the last run works in stays
//! as it is until a later start.
//!
//! The homes are agent-writable: folders are opened by handle, no link is
//! followed, and a scan is bounded in depth and in entries. AppHandle-free.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::services::home_io::HomeDir;
use crate::services::install_cache::{remove_aside, set_aside, Cache, ASIDE};
use crate::services::{agent_home, process_lease};
use crate::storage;

/// A home's caches may hold this much together.
const CAP: u64 = 2 * 1024 * 1024 * 1024;

/// Caches of a home nothing used for this long go whatever their size.
const UNUSED: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// The first look after a start, once the restored tabs have settled, and the
/// time between later ones.
const FIRST_LOOK: Duration = Duration::from_secs(5 * 60);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Deepest folder level and most entries looked at in one home. A home past
/// the second is as good as over the cap.
const MAX_DEPTH: usize = 48;
const MAX_ENTRIES: u64 = 2_000_000;

/// The caches, as (parent, name) under a home, on every OS. `Library/Caches`
/// by child: macOS apps keep other things there.
const CACHES: &[Cache] = &[
    (".npm", "_cacache"),
    (".npm", "_npx"),
    (".npm", "_logs"),
    ("", ".cache"),
    ("Library/Caches", "pip"),
    ("Library/Caches", "ms-playwright"),
    ("Library/Caches", "Homebrew"),
    ("Library/Caches", "go-build"),
    ("Library/Caches", "uv"),
    ("AppData/Local", "npm-cache"),
    ("AppData/Local/uv", "cache"),
    ("AppData/Local/pip", "Cache"),
    GO_MODULES,
];

/// Go keeps these read-only, folders too: they need their write bit back
/// before anything in them can be deleted.
const GO_MODULES: Cache = ("go/pkg", "mod");

/// The homes the last run found due, for the next start.
const DUE_FILE: &str = "agent-cache-due.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Due {
    /// The home's folder name under `agent-homes`.
    home: String,
    /// Due because nothing used it, so a use since then clears it.
    unused: bool,
}

/// What a scan of a home's caches found.
#[derive(Debug, Default)]
struct Seen {
    bytes: u64,
    entries: u64,
    newest: Option<SystemTime>,
}

impl Seen {
    fn full(&self, cap: u64) -> bool {
        self.bytes > cap || self.entries > MAX_ENTRIES
    }
}

/// The lease of a home in use. Not `agent_home`'s own preparation lock, which
/// is let go once the home is ready.
fn lease(state_dir: &Path, home: &Path) -> PathBuf {
    let key = home.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    process_lease::path_in(state_dir, &format!("home-use-{key}"))
}

/// The lease's lock file; its time is the home's last use.
fn use_file(state_dir: &Path, home: &Path) -> PathBuf {
    let mut path = lease(state_dir, home).into_os_string();
    path.push(".lock");
    path.into()
}

/// An agent is about to start in `home`: this process uses it until it ends.
pub fn note_use(state_dir: &Path, home: &Path) {
    process_lease::hold_at(&lease(state_dir, home));
    let touched = std::fs::OpenOptions::new()
        .write(true)
        .open(use_file(state_dir, home))
        .and_then(|file| file.set_modified(SystemTime::now()));
    if let Err(e) = touched {
        eprintln!("agent cache: note the use of {}: {e}", home.display());
    }
}

fn last_use(state_dir: &Path, home: &Path) -> Option<SystemTime> {
    std::fs::metadata(use_file(state_dir, home)).and_then(|meta| meta.modified()).ok()
}

fn unused_since(at: Option<SystemTime>, now: SystemTime) -> bool {
    at.and_then(|at| now.duration_since(at).ok()).is_some_and(|age| age > UNUSED)
}

/// Add up `path` until it is over `cap`; links count for nothing.
fn scan(path: &Path, depth: usize, cap: u64, seen: &mut Seen) {
    let Ok(entries) = std::fs::read_dir(path) else {
        return;
    };
    for entry in entries.flatten() {
        if seen.full(cap) {
            return;
        }
        seen.entries += 1;
        // `lstat`: a link is not followed.
        let Ok(meta) = entry.metadata() else { continue };
        if meta.is_dir() {
            if depth < MAX_DEPTH {
                scan(&entry.path(), depth + 1, cap, seen);
            }
        } else if meta.is_file() {
            seen.bytes += meta.len();
            seen.newest = seen.newest.max(meta.modified().ok());
        }
    }
}

/// Whether the caches of `home` should go, and why. Reads only.
fn due(state_dir: &Path, home: &Path, cap: u64, now: SystemTime) -> Option<Due> {
    let mut seen = Seen::default();
    for (parent, name) in CACHES {
        if let Some(dir) = HomeDir::open_existing(home, parent).and_then(|dir| dir.subdir_existing(name)) {
            scan(dir.path(), 0, cap, &mut seen);
        }
    }
    let over = seen.full(cap);
    let unused = seen.bytes > 0 && unused_since(seen.newest.max(last_use(state_dir, home)), now);
    (over || unused).then(|| Due {
        home: home.file_name().unwrap_or_default().to_string_lossy().into_owned(),
        unused: !over,
    })
}

/// Measure every home and write down which are due at the next start.
fn note_due(state_dir: &Path, cap: u64, now: SystemTime) {
    let due: Vec<Due> =
        agent_home::existing_homes_in(state_dir).iter().filter_map(|home| due(state_dir, home, cap, now)).collect();
    let file = state_dir.join(DUE_FILE);
    let done = if due.is_empty() {
        forget_due(&file)
    } else {
        storage::write_json_atomic(&file, &due).map_err(|e| e.to_string())
    };
    if let Err(e) = done {
        eprintln!("agent cache: {}: {e}", file.display());
    }
}

fn forget_due(file: &Path) -> Result<(), String> {
    match std::fs::remove_file(file) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Whether a session named `<scope>--…` (its app prefix taken off) works in
/// the home `key`. The Host session is the root console's.
fn session_uses(rest: &str, key: &str) -> bool {
    let key = key.strip_suffix(agent_home::LOCAL_MODEL_SUFFIX).unwrap_or(key);
    let scope = if key == agent_home::HOST_SCOPE_KEY { storage::ROOT_SCOPE } else { key };
    rest.strip_prefix(scope).is_some_and(|tail| tail.starts_with("--"))
}

/// The app's sessions that outlived the last run, without the app's prefix;
/// `None` when that cannot be told.
fn surviving_sessions() -> Option<Vec<String>> {
    use crate::services::brand_migration::compat::tmux_session_rest;
    use crate::services::session_mux::{mux, MuxError};
    match mux().list() {
        Ok(sessions) => {
            Some(sessions.iter().filter_map(|s| tmux_session_rest(&crate::brand::PAIR, &s.name)).map(str::to_string).collect())
        }
        Err(MuxError::NoServer | MuxError::Unavailable(_)) => Some(Vec::new()),
        Err(_) => None,
    }
}

/// Move the caches of the homes the last run found due out of the way.
fn set_due_aside(state_dir: &Path, sessions: impl FnOnce() -> Option<Vec<String>>, now: SystemTime) {
    let file = state_dir.join(DUE_FILE);
    let Ok(due) = storage::read_json::<Vec<Due>>(&file) else {
        return;
    };
    let Some(sessions) = sessions() else {
        return;
    };
    // By what is there, never by a path out of the file.
    for home in agent_home::existing_homes_in(state_dir) {
        let key = home.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let Some(why) = due.iter().find(|due| due.home == key) else {
            continue;
        };
        let used_since = why.unused && last_use(state_dir, &home).is_some_and(|at| !unused_since(Some(at), now));
        if used_since || sessions.iter().any(|rest| session_uses(rest, &key)) {
            continue;
        }
        if let Some(_free) = process_lease::free_to_tear_down_at(&lease(state_dir, &home)) {
            set_aside(&home, CACHES.iter());
        }
    }
    if let Err(e) = forget_due(&file) {
        eprintln!("agent cache: {}: {e}", file.display());
    }
}

/// Delete what was moved aside in `home`, now or in a run that was cut short.
fn delete_aside(home: &Path) {
    let (parent, name) = GO_MODULES;
    if let Some(dir) = HomeDir::open_existing(home, parent) {
        for entry in dir.names().iter().filter(|entry| entry.starts_with(&format!("{name}{ASIDE}"))) {
            if let Some(modules) = dir.subdir_existing(entry) {
                make_writable(&modules, 0);
            }
        }
    }
    remove_aside(home, CACHES.iter());
}

fn make_writable(dir: &HomeDir, depth: usize) {
    if depth > MAX_DEPTH || dir.set_private().is_err() {
        return;
    }
    for name in dir.names() {
        if let Some(sub) = dir.subdir_existing(&name) {
            make_writable(&sub, depth + 1);
        }
    }
}

/// On unless the user turned it off; not while the settings cannot be read.
fn enabled() -> bool {
    storage::load_settings().is_some_and(|settings| settings.agent_cache_trim())
}

/// At start, before a tab can open: move the due caches aside, then delete them
/// and keep measuring on a thread of its own.
pub fn start() {
    let state_dir = storage::state_dir();
    if enabled() {
        set_due_aside(&state_dir, surviving_sessions, SystemTime::now());
    }
    let spawned = std::thread::Builder::new().name("agent-cache".into()).spawn(move || {
        agent_home::existing_homes_in(&state_dir).iter().for_each(|home| delete_aside(home));
        std::thread::sleep(FIRST_LOOK);
        loop {
            if enabled() {
                note_due(&state_dir, CAP, SystemTime::now());
            }
            std::thread::sleep(EVERY);
        }
    });
    if let Err(e) = spawned {
        eprintln!("agent cache: not started: {e}");
    }
}

#[cfg(test)]
mod tests;
