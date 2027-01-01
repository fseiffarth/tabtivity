//! Filesystem watcher for the side-panel file tree.
//!
//! The tree renders one directory level at a time, so we watch exactly that
//! directory (non-recursively) and emit `fs-change` whenever it changes. The
//! frontend (`FileTree.tsx`) re-fetches the listing on that event, giving live
//! updates for files created/removed by terminals, agents, or other processes.
//!
//! The folder alone misses every git change that moves the tree's markers
//! without touching a listed file — `add`, `commit`, `push`, `reset` only write
//! `.git/` — so the same watcher also follows the repo's index, `HEAD` and refs
//! ([`git_watch_paths`]), filtered down to real state changes
//! ([`is_git_state_event`]) so git merely *reading* them can't re-trigger it.
//!
//! One watcher per folder asked for, counted per asker: several trees are
//! mounted at once (a box's open member sections, a popout, a Files tab), and
//! with the single slot this module started with the last `watch_dir` won and
//! any tree's `unwatch_dir` ended the watch for all of them. `unwatch_dir`
//! releases the caller's own folder; the last release drops the watcher.
//!
//! `.git` and `commondir` are whatever an agent in the project left there
//! (threat model gap 133): both are read without following a link, never
//! blocking and capped (`home_io::read_record`), what they name is only ever
//! watched, and no file-system work runs while the watches are locked. The
//! commands run on their own ordered lane, off the main thread
//! (`persist_lane`).

use std::path::{Path, PathBuf};
use app_core::sync::LockExt;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::event::{AccessKind, AccessMode};
use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use crate::services::home_io::read_record;
use crate::tauri_host::Ctx;
use app_core::CoreCtx;

/// How long to coalesce a burst of raw `notify` events into a single
/// `fs-change` emit. A single write (or a `git status` touching `.git/*` while
/// the repo root is watched) fires many raw events back-to-back; without this
/// the frontend would receive a storm of `fs-change` events.
const DEBOUNCE: Duration = Duration::from_millis(200);

/// One watched folder: how many trees asked for it, and the live watcher
/// (dropping it unwatches).
pub struct Watched {
    askers: usize,
    /// Insertion order, for [`MAX_WATCHES`]' eviction, and the ticket of the
    /// call setting the watcher up.
    seq: u64,
    /// `None` while that call is still setting it up, or while it is given up
    /// for a rename ([`yield_below`]).
    live: Option<Live>,
}

/// A running watcher (dropping it unwatches) and what it takes to start it again.
struct Live {
    _watcher: RecommendedWatcher,
    /// The folders it holds open: the listed one and the git dirs, by real path.
    holds: Vec<PathBuf>,
    repo_dir: Option<String>,
}

/// The watched folders, keyed by the path as the frontend spelled it (the
/// `fs-change` payload). Empty when nothing is being watched.
#[derive(Default)]
pub struct Watches {
    by_path: std::collections::HashMap<String, Watched>,
    next_seq: u64,
}

pub type FsWatchState = Arc<Mutex<Watches>>;

pub fn new_state() -> FsWatchState {
    Arc::new(Mutex::new(Watches::default()))
}

/// The most folders watched at once. A tree that never released its watch (a
/// window that died, a client whose `unwatch_dir` named another spelling) must
/// not pin watchers forever: past this, the oldest watch goes. Far above what
/// one window mounts.
const MAX_WATCHES: usize = 64;

impl Watches {
    /// Count one more asker of `path`. `Some(ticket)` when nobody watches it
    /// yet: the caller builds the watcher, without the lock, and hands it to
    /// [`Self::finish`] (or gives up with [`Self::abandon`]).
    fn claim(&mut self, path: &str) -> Option<u64> {
        if let Some(w) = self.by_path.get_mut(path) {
            w.askers += 1;
            return None;
        }
        while self.by_path.len() >= MAX_WATCHES {
            let Some(oldest) = self.by_path.iter().min_by_key(|(_, w)| w.seq).map(|(k, _)| k.clone()) else {
                break;
            };
            self.by_path.remove(&oldest);
        }
        self.next_seq += 1;
        self.by_path.insert(path.to_string(), Watched { askers: 1, seq: self.next_seq, live: None });
        Some(self.next_seq)
    }

    /// The watcher claimed with `ticket` is ready. It is dropped here when
    /// every asker released the folder meanwhile.
    fn finish(&mut self, path: &str, ticket: u64, live: Live) {
        if let Some(w) = self.by_path.get_mut(path).filter(|w| w.seq == ticket) {
            w.live = Some(live);
        }
    }

    /// Drop every watcher holding something strictly below `folder`; the claims
    /// stay. Returns what [`Self::finish`] needs to put each back.
    fn give_up_below(&mut self, folder: &Path) -> Vec<(String, u64, Option<String>)> {
        let mut given = Vec::new();
        for (path, w) in &mut self.by_path {
            let below = |h: &PathBuf| h != folder && h.starts_with(folder);
            if let Some(live) = w.live.take_if(|live| live.holds.iter().any(below)) {
                given.push((path.clone(), w.seq, live.repo_dir));
            }
        }
        given
    }

    /// The claim made with `ticket` could not be set up.
    fn abandon(&mut self, path: &str, ticket: u64) {
        if self.by_path.get(path).is_some_and(|w| w.seq == ticket) {
            self.by_path.remove(path);
        }
    }

    /// One asker of `path` is gone; the last one takes the watcher with it.
    fn release(&mut self, path: &str) {
        if let Some(w) = self.by_path.get_mut(path) {
            w.askers = w.askers.saturating_sub(1);
            if w.askers == 0 {
                self.by_path.remove(path);
            }
        }
    }
}

/// A ref tree bigger than this is not watched recursively (the index/`HEAD`
/// watch still covers add/commit/checkout). The refs dir is a project-folder
/// path, i.e. attacker-shaped: a crafted tree of thousands of dirs or files
/// must not hold the watch lane, and every other watch behind it, adding
/// watches.
const MAX_REF_DIRS: usize = 256;
/// The same for everything in the tree: the walk, and the recursive watch's
/// own, read every entry. Far above what a repo keeps loose.
const MAX_REF_ENTRIES: usize = 16 * 1024;

/// The folder a `.git` pointer or `commondir` in `base` names. The text is the
/// project's: it may only ever name a folder to watch. A network path to a
/// share other than `base`'s own is refused before it is touched (Windows
/// would sign in to whatever host it names).
fn named_dir(base: &Path, named: &str) -> Option<PathBuf> {
    let joined = base.join(named);
    let text = joined.to_string_lossy();
    if crate::services::synctex::is_network_path(&text) {
        let share = |p: &Path| crate::paths::without_verbatim_prefix(p.to_path_buf()).components().next().map(|c| c.as_os_str().to_owned());
        if !cfg!(windows) || share(&joined) != share(base) {
            return None;
        }
    }
    Some(joined)
}

/// `(git_dir, common_dir)` of the repo containing `start`, found the way git
/// finds it: the nearest ancestor holding `.git`, as a directory or as a
/// `gitdir:` file (worktrees, submodules), whose `commondir` names the shared
/// refs. Read as plain files — no git process, so no repo config runs.
fn find_git_dirs(start: &Path) -> Option<(PathBuf, PathBuf)> {
    use crate::services::git_pointer::{commondir_target, gitfile_target};
    let dot_git = start.ancestors().map(|a| a.join(".git")).find(|p| p.exists())?;
    let git_dir = if dot_git.is_dir() {
        dot_git
    } else {
        let target = gitfile_target(read_record(&dot_git)?.as_bytes())?;
        named_dir(dot_git.parent()?, target.to_str()?)?
    };
    let git_dir = std::fs::canonicalize(git_dir).ok()?;
    let common = match read_record(&git_dir.join("commondir")) {
        Some(rel) => std::fs::canonicalize(named_dir(&git_dir, commondir_target(rel.as_bytes())?.to_str()?)?).ok()?,
        None => git_dir.clone(),
    };
    Some((git_dir, common))
}

/// Whether `dir` holds at most `limit` directories (itself included) and
/// `entries` entries, without following symlinks — the walk stops as soon as it
/// knows the answer.
fn dir_count_within(dir: &Path, limit: usize, mut entries: usize) -> bool {
    let mut stack = vec![dir.to_path_buf()];
    let mut seen = 0;
    while let Some(d) = stack.pop() {
        seen += 1;
        if seen > limit {
            return false;
        }
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd {
            let Some(left) = entries.checked_sub(1) else { return false };
            entries = left;
            let Ok(e) = e else { continue };
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                stack.push(e.path());
            }
        }
    }
    true
}

/// The git metadata to watch alongside the listed folder: the per-worktree
/// git dir (its `index` and `HEAD`: add, commit, checkout, reset) and the
/// shared one (`packed-refs`) non-recursively, plus the shared `refs/` tree
/// recursively (a commit moves `refs/heads/…`, a push `refs/remotes/…`).
fn git_watch_paths(repo_dir: &Path) -> Vec<(PathBuf, RecursiveMode)> {
    let Some((git_dir, common)) = find_git_dirs(repo_dir) else {
        return Vec::new();
    };
    let mut paths = vec![(git_dir.clone(), RecursiveMode::NonRecursive)];
    if common != git_dir {
        paths.push((common.clone(), RecursiveMode::NonRecursive));
    }
    let refs = common.join("refs");
    if refs.is_dir() && dir_count_within(&refs, MAX_REF_DIRS, MAX_REF_ENTRIES) {
        paths.push((refs, RecursiveMode::Recursive));
    }
    paths
}

/// An open or a read-only close — inotify (`notify` ≥ 7) reports both, and
/// neither changes anything on disk.
fn is_read_only_access(kind: &EventKind) -> bool {
    matches!(kind, EventKind::Access(a) if *a != AccessKind::Close(AccessMode::Write))
}

/// Whether a (non-read) event under a watched git dir is a state change the
/// markers follow. Lock files come and go on every write attempt (and on an
/// optional-lock refresh that ends up writing nothing); the write that matters
/// lands as a rename onto the real name, reported on its own.
fn is_git_state_event(path: &Path, git_roots: &[PathBuf]) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if name.ends_with(".lock") {
        return false;
    }
    // Directly in a git dir only these three are state; the rest (FETCH_HEAD,
    // COMMIT_EDITMSG, logs, objects, gc droppings) either follows one of them
    // or moves nothing the tree shows. Anything deeper is under `refs/`.
    match path.parent() {
        Some(parent) if git_roots.iter().any(|r| r == parent) => {
            matches!(name, "index" | "HEAD" | "packed-refs")
        }
        _ => true,
    }
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn watch_dir(
    ctx: Ctx,
    path: String,
    repo_dir: Option<String>,
) -> Result<(), String> {
    let state = ctx.get::<FsWatchState>();
    // Mount-free remote (Phase 2): inotify cannot see a remote (SFTP) tree, and a
    // remote project's watched dir is its non-fs mountpoint root. No-op so the
    // remote file tree just relies on manual refresh; the frontend already skips
    // watching for remote projects, this is belt-and-suspenders.
    if crate::services::remote::remote_target_for_dir(&path).is_some() {
        return Ok(());
    }
    let Some(ticket) = state.lock_ok().claim(&path) else {
        return Ok(()); // already watching this directory: one more asker
    };
    // Set up unlocked: an `unwatch_dir` meanwhile takes the claim away, and
    // `finish` then drops the watcher.
    match folder_watcher(&ctx.0, &path, repo_dir.as_deref()) {
        Ok(live) => {
            state.lock_ok().finish(&path, ticket, live);
            Ok(())
        }
        Err(e) => {
            state.lock_ok().abandon(&path, ticket);
            Err(e)
        }
    }
}

/// Watches given up for a rename, put back when this is dropped.
#[must_use]
pub struct Yielded {
    ctx: CoreCtx,
    given: Vec<(String, u64, Option<String>)>,
}

/// Before `folder` is renamed or moved: let go of what these watches hold open
/// below it. Windows refuses to rename a folder while anything inside is open,
/// and a watch is an open handle, on the repo's `.git` too. Nothing elsewhere.
/// The handles close a moment later: rename with `paths::rename_settled`.
pub fn yield_below(ctx: &Ctx, folder: &Path) -> Option<Yielded> {
    if !cfg!(windows) {
        return None;
    }
    let folder = std::fs::canonicalize(folder).ok()?;
    let given = ctx.get::<FsWatchState>().lock_ok().give_up_below(&folder);
    (!given.is_empty()).then(|| Yielded { ctx: ctx.0.clone(), given })
}

/// [`yield_below`] for the folders of a project about to be renamed, moved or
/// archived.
pub(crate) fn yield_project_folders(ctx: &Ctx, project_id: &str) -> Vec<Yielded> {
    use crate::commands::projects::{entry_directory, entry_is_remote};
    let Ok(entry) = crate::services::remote::project_entry(project_id) else { return Vec::new() };
    let mirror = entry_is_remote(&entry).then(|| crate::services::remote_sync::mirror_dir(project_id));
    let folders = entry_directory(&entry).map(PathBuf::from).into_iter().chain(mirror);
    folders.filter_map(|f| yield_below(ctx, &f)).collect()
}

impl Drop for Yielded {
    fn drop(&mut self) {
        let (ctx, given) = (self.ctx.clone(), std::mem::take(&mut self.given));
        std::thread::spawn(move || {
            for (path, ticket, repo_dir) in given {
                // A folder that moved away has nothing left to watch; its tree
                // re-lists on the event and says so.
                if let Ok(live) = folder_watcher(&ctx, &path, repo_dir.as_deref()) {
                    ctx.get::<FsWatchState>().lock_ok().finish(&path, ticket, live);
                }
                ctx.emit("fs-change", &path);
            }
        });
    }
}

/// The live watcher of `path` and of the git state of the repo at `repo_dir`
/// (`path`'s own without one), emitting `fs-change` until it is dropped.
fn folder_watcher(ctx: &CoreCtx, path: &str, repo_dir: Option<&str>) -> Result<Live, String> {
    let canonical = std::fs::canonicalize(path).map_err(|e| e.to_string())?;

    // The payload is the path exactly as the frontend asked for it, not the
    // canonical one: a tree compares it with its own folder to ignore events
    // meant for another tree (every window hears every watch), and only
    // the backend can canonicalize (perf plan §3.4).
    let emit_path = path.to_string();
    // Trailing-edge debounce: each raw event bumps a shared generation, and ONE
    // long-lived thread waits out `DEBOUNCE` and emits only if no newer event
    // arrived meanwhile. A burst of raw events thus collapses into a single
    // `fs-change`.
    //
    // The generation counter used to be paired with a `std::thread::spawn` *per
    // raw event*. That is fine at a handful of events and pathological at a burst:
    // an unpacking install or a recursive size walk in the watched directory turns
    // into thousands of thread spawns a second, each one only to sleep 200ms and
    // find itself outdated. One parked thread does the same job at a fixed cost.
    let generation = Arc::new(AtomicU64::new(0));
    let (tx, rx) = std::sync::mpsc::channel::<u64>();
    {
        let generation = Arc::clone(&generation);
        // The debounce thread outlives this call: it keeps its own context.
        let ctx = ctx.clone();
        std::thread::spawn(move || {
            // Ends when the watcher (and with it the sender) is dropped.
            while let Ok(mut seen) = rx.recv() {
                // Greedily drain the queue to the newest generation before (and
                // after) each sleep. The previous shape slept once PER QUEUED
                // MESSAGE (recv → sleep → generation check), i.e. drained a burst
                // at 5 events/second — 600 raw events from an archive extraction
                // or a `git checkout` meant ~2 minutes with no emit, presenting
                // as "the file tree stopped updating". Draining first costs one
                // sleep per burst instead of one per event.
                loop {
                    while let Ok(newer) = rx.try_recv() {
                        seen = newer;
                    }
                    std::thread::sleep(DEBOUNCE);
                    // Only the last event of a burst still matches; anything newer
                    // means the burst is still going — drain and wait again.
                    if generation.load(Ordering::SeqCst) == seen {
                        ctx.emit("fs-change", &emit_path);
                        break;
                    }
                }
            }
        });
    }
    // Git state lives in the repo containing the project, not necessarily in
    // one containing the listed subfolder (a nested repo shows up in the tree
    // but is not what its markers come from).
    // By its real path, as the listed folder is: macOS's FSEvents reports
    // events under real paths, so a git dir reached through a symlink would
    // never match its root and every write in it would count.
    let repo = repo_dir.map_or_else(|| canonical.clone(), |dir| {
        std::fs::canonicalize(dir).unwrap_or_else(|_| PathBuf::from(dir))
    });
    let git_paths = git_watch_paths(&repo);
    let git_roots: Vec<PathBuf> = git_paths
        .iter()
        .filter(|(_, mode)| *mode == RecursiveMode::NonRecursive)
        .map(|(p, _)| p.clone())
        .collect();
    let listed = canonical.clone();
    let handler = move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else {
            return;
        };
        // Opens and read-closes change nothing, and listing the folder (or
        // `git status` reading the index) is itself one: counting them let a
        // re-list re-trigger itself. Past that, anything in the listed folder
        // counts; under the git dirs only a state change does.
        if is_read_only_access(&event.kind) {
            return;
        }
        let relevant = event.paths.iter().any(|p| {
            p.parent() == Some(listed.as_path())
                || p == &listed
                || !git_roots.is_empty() && is_git_state_event(p, &git_roots)
        });
        if !relevant {
            return;
        }
        let my_gen = generation.fetch_add(1, Ordering::SeqCst) + 1;
        let _ = tx.send(my_gen);
    };
    // Links inside `refs/` are not followed (`notify` follows them by default):
    // one to `/` would have the recursive watch walk the whole disk, past the
    // bounds `dir_count_within` counted.
    let config = Config::default().with_follow_symlinks(false);
    let mut watcher = RecommendedWatcher::new(handler, config).map_err(|e| e.to_string())?;

    watcher
        .watch(&canonical, RecursiveMode::NonRecursive)
        .map_err(|e| e.to_string())?;
    // Best-effort: a git dir that can't be watched only costs the live markers.
    for (p, mode) in &git_paths {
        let _ = watcher.watch(p, *mode);
    }

    let holds = std::iter::once(canonical).chain(git_paths.into_iter().map(|(p, _)| p)).collect();
    Ok(Live { _watcher: watcher, holds, repo_dir: repo_dir.map(str::to_string) })
}

/// Release the caller's watch of `path` (as it spelled it to `watch_dir`).
/// Without a path — a frontend from before watches were per folder — every
/// watch goes, which is what that frontend's one slot meant.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn unwatch_dir(ctx: Ctx, path: Option<String>) -> Result<(), String> {
    let state = ctx.get::<FsWatchState>();
    let mut guard = state.lock_ok();
    match path {
        Some(path) => guard.release(&path),
        // The counter stays: a claim still being set up must not be taken
        // for a later one.
        None => guard.by_path.clear(),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{CreateKind, ModifyKind};

    fn idle_watcher() -> Live {
        let watcher = notify::recommended_watcher(|_: notify::Result<notify::Event>| {}).expect("a watcher");
        Live { _watcher: watcher, holds: Vec::new(), repo_dir: None }
    }

    /// Renaming a folder gives up the watches on what is inside it (a subfolder
    /// another tree shows, the repo's `.git`), keeps the claims, and leaves the
    /// folder's own watch and a neighbour's alone.
    #[test]
    fn a_rename_gives_up_only_the_watches_inside_the_folder() {
        let project = PathBuf::from("project");
        let mut w = Watches::default();
        let mut hold = |path: &str, holds: Vec<PathBuf>| {
            let ticket = w.claim(path).unwrap();
            w.finish(path, ticket, Live { holds, repo_dir: Some("repo".into()), ..idle_watcher() });
        };
        hold("root", vec![project.clone(), project.join(".git")]);
        hold("game", vec![project.join("game")]);
        hold("stl", vec![project.join("game").join("stl")]);
        hold("games", vec![project.join("games")]);

        let given = w.give_up_below(&project.join("game"));
        assert_eq!(given.iter().map(|(p, ..)| p.as_str()).collect::<Vec<_>>(), ["stl"]);
        assert!(w.by_path["stl"].live.is_none() && w.by_path["game"].live.is_some());
        let (path, ticket, repo) = given.into_iter().next().unwrap();
        assert_eq!(repo.as_deref(), Some("repo"));
        w.finish(&path, ticket, idle_watcher());
        assert!(w.by_path["stl"].live.is_some(), "put back under the same claim");

        let mut all: Vec<_> = w.give_up_below(&project).into_iter().map(|(p, ..)| p).collect();
        all.sort();
        assert_eq!(all, ["game", "games", "root"], "the whole project: its .git counts");
    }

    fn watch(w: &mut Watches, path: &str) {
        if let Some(ticket) = w.claim(path) {
            w.finish(path, ticket, idle_watcher());
        }
    }

    /// Two trees side by side each keep their watch: one releasing its own
    /// folder leaves the other's alone, and a folder asked for twice lives
    /// until both askers are gone.
    #[test]
    fn each_folder_has_its_own_watch_counted_per_asker() {
        let mut w = Watches::default();
        watch(&mut w, "a");
        watch(&mut w, "b");
        assert!(w.claim("a").is_none(), "a second tree on the same folder");
        w.release("b");
        assert!(w.by_path.contains_key("a") && !w.by_path.contains_key("b"));
        w.release("a");
        assert!(w.by_path.contains_key("a"), "one asker of a is left");
        w.release("a");
        assert!(w.by_path.is_empty());
        w.release("never-watched");
    }

    #[test]
    fn an_unwatch_during_the_setup_leaves_no_watcher() {
        let mut w = Watches::default();
        let ticket = w.claim("a").expect("first asker");
        w.release("a");
        w.finish("a", ticket, idle_watcher());
        assert!(w.by_path.is_empty());

        // Released and asked for again: the first call's watcher and failure
        // are not the second's.
        let first = w.claim("a").unwrap();
        w.release("a");
        let second = w.claim("a").unwrap();
        w.finish("a", first, idle_watcher());
        assert!(w.by_path["a"].live.is_none());
        w.abandon("a", first);
        w.finish("a", second, idle_watcher());
        assert!(w.by_path["a"].live.is_some());

        // A second asker during the setup is counted.
        let ticket = w.claim("b").unwrap();
        assert!(w.claim("b").is_none());
        w.release("b");
        w.finish("b", ticket, idle_watcher());
        assert!(w.by_path["b"].live.is_some());
        w.release("b");
        assert!(!w.by_path.contains_key("b"));
    }

    #[test]
    fn the_oldest_watch_goes_past_the_cap() {
        let mut w = Watches::default();
        for i in 0..=MAX_WATCHES {
            watch(&mut w, &format!("d{i}"));
        }
        assert_eq!(w.by_path.len(), MAX_WATCHES);
        assert!(!w.by_path.contains_key("d0"));
        assert!(w.by_path.contains_key(&format!("d{MAX_WATCHES}")));
    }

    #[test]
    fn a_plain_repo_and_a_submodule_are_followed() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let top = tmp.path().join("top");
        let git = top.join(".git");
        std::fs::create_dir_all(git.join("refs")).unwrap();
        let real = std::fs::canonicalize(&git).unwrap();
        assert_eq!(find_git_dirs(&top), Some((real.clone(), real)));

        let module = git.join("modules").join("sub");
        std::fs::create_dir_all(&module).unwrap();
        let sub = top.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join(".git"), "gitdir: ../.git/modules/sub\n").unwrap();
        let real = std::fs::canonicalize(&module).unwrap();
        assert_eq!(find_git_dirs(&sub), Some((real.clone(), real)));
    }

    #[cfg(unix)]
    #[test]
    fn a_planted_fifo_never_blocks_the_watch() {
        use crate::services::home_io::{mkfifo, within_deadline};
        let tmp = tempfile::tempdir().expect("tempdir");
        let pointer = tmp.path().join("pointer");
        std::fs::create_dir_all(&pointer).unwrap();
        mkfifo(&pointer.join(".git"));
        assert_eq!(within_deadline(move || git_watch_paths(&pointer)), Vec::new());

        let repo = tmp.path().join("common");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        mkfifo(&repo.join(".git").join("commondir"));
        let git = std::fs::canonicalize(repo.join(".git")).unwrap();
        assert_eq!(within_deadline(move || find_git_dirs(&repo)), Some((git.clone(), git)));
    }

    #[test]
    fn only_state_changes_under_the_git_dir_count() {
        let git = PathBuf::from("/r/.git");
        let roots = vec![git.clone()];
        assert!(is_git_state_event(&git.join("index"), &roots));
        assert!(is_git_state_event(&git.join("HEAD"), &roots));
        assert!(is_git_state_event(&git.join("packed-refs"), &roots));
        assert!(is_git_state_event(&git.join("refs/remotes/origin/develop"), &roots));
        assert!(!is_git_state_event(&git.join("index.lock"), &roots));
        assert!(!is_git_state_event(&git.join("refs/heads/main.lock"), &roots));
        assert!(!is_git_state_event(&git.join("FETCH_HEAD"), &roots));
        assert!(!is_git_state_event(&git.join("COMMIT_EDITMSG"), &roots));
    }

    #[test]
    fn opens_and_read_closes_are_not_changes() {
        assert!(is_read_only_access(&EventKind::Access(AccessKind::Open(
            notify::event::AccessMode::Any
        ))));
        assert!(is_read_only_access(&EventKind::Access(AccessKind::Close(AccessMode::Read))));
        assert!(!is_read_only_access(&EventKind::Access(AccessKind::Close(AccessMode::Write))));
        assert!(!is_read_only_access(&EventKind::Create(CreateKind::File)));
        assert!(!is_read_only_access(&EventKind::Modify(ModifyKind::Any)));
    }

    #[test]
    fn git_dirs_resolve_through_a_worktree_gitdir_file() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let main = tmp.path().join("main/.git");
        let wt_git = main.join("worktrees/wt");
        std::fs::create_dir_all(main.join("refs/heads")).unwrap();
        std::fs::create_dir_all(&wt_git).unwrap();
        std::fs::write(wt_git.join("commondir"), "../..\n").unwrap();
        let wt = tmp.path().join("wt");
        std::fs::create_dir_all(wt.join("sub")).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}\n", wt_git.display())).unwrap();

        let (git_dir, common) = find_git_dirs(&wt.join("sub")).expect("git dirs");
        assert_eq!(git_dir, std::fs::canonicalize(&wt_git).unwrap());
        assert_eq!(common, std::fs::canonicalize(&main).unwrap());
        let paths = git_watch_paths(&wt);
        assert_eq!(paths.len(), 3);
        assert_eq!(paths[2], (std::fs::canonicalize(&main).unwrap().join("refs"), RecursiveMode::Recursive));
    }

    #[test]
    fn a_huge_ref_tree_is_not_walked_past_the_cap() {
        let tmp = tempfile::tempdir().expect("tempdir");
        for i in 0..5 {
            std::fs::create_dir_all(tmp.path().join(format!("d{i}"))).unwrap();
        }
        assert!(dir_count_within(tmp.path(), 6, 5));
        assert!(!dir_count_within(tmp.path(), 5, 5));
        assert!(!dir_count_within(tmp.path(), 6, 4));
    }
}
