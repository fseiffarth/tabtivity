//! What each agent CLI's sessions take up in a scope's agent homes, and
//! deleting one CLI's — the Disk Usage pane's "Agent sessions" section.
//!
//! A scope's agents write into two homes (`agent_home`): its own and its
//! local-model tabs'. What counts as a CLI's sessions is
//! [`agent_history::ROOTS`] (the conversations a project bundle carries) plus
//! [`CACHES`], per-session leftovers that never travel (Claude's file
//! checkpoints, shell snapshots, …). Everything else in a home — logins,
//! settings, skills, hooks, plugins, the CLIs' prompt histories — is not
//! session data and is neither counted nor touched.
//!
//! **Kept on delete**: [`KEEP`] — Claude's per-folder auto memory lives inside
//! `.claude/projects/<folder>/memory`, beside the transcripts; it is what the
//! user taught the agent, not a session.
//!
//! A database file under a root goes whole, its `-wal`/`-shm`/`-journal` with
//! it (a stale WAL beside a fresh database is a corruption risk). Some of those
//! files also hold a little that is not conversation (OpenCode's granted
//! permissions, Codex's remote-control enrollments); the CLI recreates the file
//! and asks again. Logins are separate files and stay.
//!
//! The home is agent-writable, so every walk and delete goes through `home_io`
//! handles, never following a link: a link is counted as nothing and removed as
//! itself. The caller makes sure no tab of the CLI is open in the scope.
//!
//! AppHandle-free.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::services::agent_history::{self, Found};
use crate::services::agent_home;
use crate::services::home_io::HomeDir;
use crate::storage;

/// Session leftovers that are not conversation and never travel in a bundle,
/// in [`agent_history::ROOTS`]' pattern form.
pub const CACHES: &[&str] = &[
    // Claude Code: per-session file checkpoints (rewind), shell environment
    // snapshots, pasted blocks, per-session todo lists and debug logs.
    ".claude/file-history",
    ".claude/shell-snapshots",
    ".claude/session-env",
    ".claude/paste-cache",
    ".claude/todos",
    ".claude/debug",
    // Codex: shell snapshots and the thread-history projection it rebuilds
    // from the rollouts.
    ".codex/shell_snapshots",
    ".codex/thread_history_*.sqlite",
];

/// Inside a root, but never session data: left in place by a delete and not
/// counted.
pub const KEEP: &[&str] = &[".claude/projects/*/memory"];

/// Home-relative prefix → registry id (`agent_registry`), most specific first.
const CLI_PREFIXES: &[(&str, &str)] = &[
    (".claude/", "claude"),
    (".codex/", "codex"),
    (".copilot/", "copilot"),
    (".local/share/opencode/", "opencode"),
    (".local/state/opencode/", "opencode"),
    (".gemini/antigravity-cli/", "antigravity"),
    (".gemini/", "gemini"),
    (".qwen/", "qwen"),
    (".cursor/", "cursor-agent"),
    (".factory/", "droid"),
    (".pi/", "pi"),
    (".codebuddy/", "codebuddy"),
    (".kimi/", "kimi"),
    (".cline/", "cline"),
    (".continue/", "continue"),
    (".local/share/goose/", "goose"),
    (".vibe/", "vibe"),
    (".augment/", "auggie"),
    (".local/share/muse/", "muse"),
];

/// Deepest folder level walked below a root: past it a tree is an agent's
/// trap, not a session store.
const MAX_DEPTH: usize = 48;

/// SQLite's sidecars, removed and counted with their database.
const SIDECARS: &[&str] = &["-wal", "-shm", "-journal"];

/// One CLI's sessions in a scope.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliSessions {
    /// Registry id (`claude`, `codex`, …).
    pub cli: String,
    pub bytes: u64,
    pub files: u64,
}

/// The registry id whose store `rel` (home-relative) lies in.
pub fn cli_of(rel: &str) -> Option<&'static str> {
    CLI_PREFIXES
        .iter()
        .find(|(prefix, _)| rel.starts_with(prefix))
        .map(|(_, cli)| *cli)
}

/// Every pattern that is session data of `cli` (all CLIs for `None`).
fn patterns_for(cli: Option<&str>) -> Vec<&'static str> {
    agent_history::ROOTS
        .iter()
        .map(|root| root.path)
        .chain(CACHES.iter().copied())
        .filter(|path| cli.is_none() || cli_of(path) == cli)
        .collect()
}

fn kept(rel: &str) -> bool {
    KEEP.iter().any(|pattern| agent_history::under(pattern, rel))
}

/// Whether a [`KEEP`] entry lies strictly below the folder `rel`, so the
/// folder must be walked rather than removed whole.
fn holds_kept(rel: &str) -> bool {
    let depth = rel.split('/').count();
    KEEP.iter().any(|pattern| {
        let segs: Vec<&str> = pattern.split('/').collect();
        segs.len() > depth && agent_history::under(&segs[..depth].join("/"), rel)
    })
}

/// The homes a scope's agents write into.
fn scope_homes(state_dir: &Path, scope_id: &str) -> Result<[PathBuf; 2], String> {
    let id = scope_id.trim();
    if id.is_empty() || storage::is_reserved_scope(id) {
        return Err(format!("{id:?} is not a project"));
    }
    Ok([
        agent_home::scope_home_in(state_dir, id),
        agent_home::local_model_home_in(state_dir, id),
    ])
}

#[derive(Default)]
struct Tally {
    bytes: u64,
    files: u64,
}

fn size_dir(dir: &HomeDir, rel: &str, depth: usize, tally: &mut Tally) {
    if depth > MAX_DEPTH {
        return;
    }
    for name in dir.names() {
        let child = format!("{rel}/{name}");
        if kept(&child) {
            continue;
        }
        let Some(meta) = dir.file(&name).and_then(|f| f.metadata()) else { continue };
        if meta.is_symlink {
            continue;
        }
        if meta.is_dir {
            if let Some(sub) = dir.open_subdir(&name) {
                size_dir(&sub, &child, depth + 1, tally);
            }
        } else if meta.is_file {
            tally.bytes += meta.len;
            tally.files += 1;
        }
    }
}

fn sidecar_len(dir: &HomeDir, leaf: &str) -> u64 {
    SIDECARS
        .iter()
        .filter_map(|s| dir.file(&format!("{leaf}{s}"))?.metadata())
        .filter(|meta| meta.is_file && !meta.is_symlink)
        .map(|meta| meta.len)
        .sum()
}

fn leaf(rel: &str) -> &str {
    rel.rsplit('/').next().unwrap_or(rel)
}

/// Every CLI with session data in `scope_id`'s homes under `state_dir`,
/// largest first.
pub fn measure_in(state_dir: &Path, scope_id: &str) -> Result<Vec<CliSessions>, String> {
    let mut by_cli: Vec<CliSessions> = Vec::new();
    for home in scope_homes(state_dir, scope_id)? {
        agent_history::for_each_path(&home, &patterns_for(None), &mut |rel, found| {
            let Some(cli) = cli_of(rel) else { return Ok(()) };
            let mut tally = Tally::default();
            match found {
                Found::File(file) => {
                    if let Some(meta) = file.metadata() {
                        tally.bytes += meta.len + sidecar_len(file.dir(), leaf(rel));
                        tally.files += 1;
                    }
                }
                Found::Dir(dir) => size_dir(&dir, rel, 0, &mut tally),
                Found::Link | Found::Special => {}
            }
            if tally.files == 0 {
                return Ok(());
            }
            match by_cli.iter_mut().find(|row| row.cli == cli) {
                Some(row) => {
                    row.bytes += tally.bytes;
                    row.files += tally.files;
                }
                None => by_cli.push(CliSessions { cli: cli.to_string(), bytes: tally.bytes, files: tally.files }),
            }
            Ok(())
        })?;
    }
    by_cli.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.cli.cmp(&b.cli)));
    Ok(by_cli)
}

pub fn measure(scope_id: &str) -> Result<Vec<CliSessions>, String> {
    measure_in(&storage::state_dir(), scope_id)
}

/// Empty `dir` (at `rel`), leaving [`KEEP`] entries and the folders that lead
/// to them. Failures are counted, not fatal: as much goes as can.
fn clear_dir(dir: &HomeDir, rel: &str, depth: usize, failed: &mut usize) {
    for name in dir.names() {
        let child = format!("{rel}/{name}");
        if kept(&child) {
            continue;
        }
        if holds_kept(&child) && depth < MAX_DEPTH {
            if let Some(sub) = dir.open_subdir(&name) {
                clear_dir(&sub, &child, depth + 1, failed);
                // A folder with nothing kept in it goes too.
                if sub.names().is_empty() {
                    let _ = dir.remove_tree(&name);
                }
                continue;
            }
        }
        if let Err(e) = dir.remove_tree(&name) {
            if e.kind() != std::io::ErrorKind::NotFound {
                *failed += 1;
            }
        }
    }
}

/// Delete `cli`'s sessions from `scope_id`'s homes under `state_dir`. Returns
/// the bytes it measured before deleting. A root folder itself stays, empty.
pub fn clear_in(state_dir: &Path, scope_id: &str, cli: &str) -> Result<u64, String> {
    if !CLI_PREFIXES.iter().any(|(_, id)| *id == cli) {
        return Err(format!("unknown agent CLI {cli:?}"));
    }
    let before: u64 = measure_in(state_dir, scope_id)?
        .iter()
        .filter(|row| row.cli == cli)
        .map(|row| row.bytes)
        .sum();
    let mut failed = 0usize;
    for home in scope_homes(state_dir, scope_id)? {
        agent_history::for_each_path(&home, &patterns_for(Some(cli)), &mut |rel, found| {
            match found {
                Found::File(file) => {
                    let dir = file.dir();
                    for s in SIDECARS {
                        if let Some(side) = dir.file(&format!("{}{s}", leaf(rel))) {
                            let _ = side.remove();
                        }
                    }
                    if file.remove().is_err() && file.exists() {
                        failed += 1;
                    }
                }
                // A link or socket where a root should be is removed as itself.
                Found::Link | Found::Special => {
                    if let Some(parent) = rel.rsplit_once('/').map(|(p, _)| p) {
                        if let Some(dir) = HomeDir::open_existing(&home, parent) {
                            let _ = dir.remove_tree(leaf(rel));
                        }
                    }
                }
                Found::Dir(dir) => clear_dir(&dir, rel, 0, &mut failed),
            }
            Ok(())
        })?;
    }
    if failed > 0 {
        return Err(format!("{failed} entries could not be deleted"));
    }
    Ok(before)
}

pub fn clear(scope_id: &str, cli: &str) -> Result<u64, String> {
    clear_in(&storage::state_dir(), scope_id, cli)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn write(home: &Path, rel: &str, bytes: usize) {
        let mut path = home.to_path_buf();
        for part in rel.split('/') {
            path = path.join(part);
        }
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, vec![b'x'; bytes]).unwrap();
    }

    fn exists(home: &Path, rel: &str) -> bool {
        rel.split('/').fold(home.to_path_buf(), |p, part| p.join(part)).exists()
    }

    #[test]
    fn every_session_store_belongs_to_a_registry_cli() {
        for pattern in patterns_for(None) {
            let cli = cli_of(pattern).unwrap_or_else(|| panic!("{pattern} has no CLI"));
            assert!(
                crate::services::agent_registry::agent_label_for_id(cli).is_some(),
                "{cli} ({pattern}) is not a registry id"
            );
        }
    }

    #[test]
    fn sessions_are_counted_per_cli_across_both_homes_and_memory_is_not() {
        let state = tempfile::tempdir().unwrap();
        let home = agent_home::scope_home_in(state.path(), "p1");
        let local = agent_home::local_model_home_in(state.path(), "p1");
        write(&home, ".claude/projects/-a/s1.jsonl", 100);
        write(&home, ".claude/projects/-a/memory/MEMORY.md", 1000);
        write(&home, ".claude/file-history/s1/f", 10);
        write(&home, ".claude/settings.json", 5000);
        write(&home, ".codex/state_5.sqlite", 40);
        write(&home, ".codex/state_5.sqlite-wal", 2);
        write(&local, ".vibe/logs/session/a.json", 7);
        write(&home, ".gemini/antigravity-cli/history.jsonl", 3);

        let rows = measure_in(state.path(), "p1").unwrap();
        assert_eq!(
            rows,
            vec![
                CliSessions { cli: "claude".into(), bytes: 110, files: 2 },
                CliSessions { cli: "codex".into(), bytes: 42, files: 1 },
                CliSessions { cli: "vibe".into(), bytes: 7, files: 1 },
                CliSessions { cli: "antigravity".into(), bytes: 3, files: 1 },
            ]
        );
    }

    #[test]
    fn clearing_one_cli_keeps_its_memory_settings_and_other_clis() {
        let state = tempfile::tempdir().unwrap();
        let home = agent_home::scope_home_in(state.path(), "p1");
        write(&home, ".claude/projects/-a/s1.jsonl", 100);
        write(&home, ".claude/projects/-a/s1/subagents/x.jsonl", 10);
        write(&home, ".claude/projects/-a/memory/MEMORY.md", 1000);
        write(&home, ".claude/projects/-b/s2.jsonl", 5);
        write(&home, ".claude/file-history/s1/f", 10);
        write(&home, ".claude/settings.json", 50);
        write(&home, ".claude/.credentials.json", 50);
        write(&home, ".codex/sessions/r.jsonl", 40);

        assert_eq!(clear_in(state.path(), "p1", "claude"), Ok(125));
        assert!(!exists(&home, ".claude/projects/-a/s1.jsonl"));
        assert!(!exists(&home, ".claude/projects/-a/s1"));
        assert!(!exists(&home, ".claude/projects/-b"));
        assert!(!exists(&home, ".claude/file-history/s1"));
        assert!(exists(&home, ".claude/projects/-a/memory/MEMORY.md"));
        assert!(exists(&home, ".claude/settings.json"));
        assert!(exists(&home, ".claude/.credentials.json"));
        assert!(exists(&home, ".codex/sessions/r.jsonl"));
        let rows = measure_in(state.path(), "p1").unwrap();
        assert_eq!(rows, vec![CliSessions { cli: "codex".into(), bytes: 40, files: 1 }]);
    }

    #[test]
    fn a_database_goes_with_its_sidecars() {
        let state = tempfile::tempdir().unwrap();
        let home = agent_home::scope_home_in(state.path(), "p1");
        write(&home, ".local/share/opencode/opencode.db", 30);
        write(&home, ".local/share/opencode/opencode.db-wal", 3);
        write(&home, ".local/share/opencode/auth.json", 9);
        assert_eq!(clear_in(state.path(), "p1", "opencode"), Ok(33));
        assert!(!exists(&home, ".local/share/opencode/opencode.db"));
        assert!(!exists(&home, ".local/share/opencode/opencode.db-wal"));
        assert!(exists(&home, ".local/share/opencode/auth.json"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_inside_a_store_is_removed_as_itself() {
        let state = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("precious"), b"keep").unwrap();
        let home = agent_home::scope_home_in(state.path(), "p1");
        write(&home, ".claude/projects/-a/s1.jsonl", 1);
        std::os::unix::fs::symlink(outside.path(), home.join(".claude").join("projects").join("-a").join("out")).unwrap();
        assert_eq!(measure_in(state.path(), "p1").unwrap()[0].bytes, 1);
        clear_in(state.path(), "p1", "claude").unwrap();
        assert!(outside.path().join("precious").exists());
        assert!(!exists(&home, ".claude/projects/-a/out"));
    }

    #[test]
    fn reserved_scopes_and_unknown_clis_are_refused() {
        let state = tempfile::tempdir().unwrap();
        assert!(measure_in(state.path(), "root").is_err());
        assert!(measure_in(state.path(), "assistant").is_err());
        assert!(measure_in(state.path(), " ").is_err());
        assert!(clear_in(state.path(), "p1", "rm -rf").is_err());
        assert_eq!(measure_in(state.path(), "never-ran"), Ok(Vec::new()));
    }
}
