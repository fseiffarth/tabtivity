//! The views' commands on **markup objects** (`services::markups`,
//! `docs/markup_objects_plan.md` §2.2): list a project's open markups, read
//! one, save a change (page-level compare-and-swap), finish one, and set a
//! round's state. The project folder comes from `projects.json`, never the
//! in-folder `project.json`; a remote project is refused; a path is proved
//! exactly as the markup Submit proves it (`markup::resolve_local_source`),
//! and an outbox copy of a project file is that file's markup.
//!
//! Errors are wire codes: `conflict`, `markups_full`, `invalid_markup`,
//! `markup_not_found`, `project_not_found`, `remote_project`,
//! `markup_failed`, or the resolve codes (`outside_project`, `hidden_path`,
//! `file_not_found`). Every accepted write rings [`CHANGED_EVENT`]
//! (`{ projectId }`, no content) through the service's change hook
//! (`commands::markup_mcp::install_change_hook`).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::services::markups::{self, FileRef, MarkupChange, RoundState, Saved, Summary};
use crate::services::mobile_control::markup;

/// Rung to every window after any accepted write, `{ projectId }`.
pub const CHANGED_EVENT: &str = "markups-changed";

/// The local project folder `projects.json` records: a remote project or one
/// with no folder is refused. Pure, so the refusals are testable.
pub(crate) fn local_root(is_remote: bool, directory: Option<String>) -> Result<PathBuf, String> {
    if is_remote {
        return Err("remote_project".into());
    }
    directory.filter(|dir| !dir.is_empty()).map(PathBuf::from).ok_or_else(|| "project_not_found".into())
}

pub(crate) fn project_root(project_id: &str) -> Result<PathBuf, String> {
    crate::services::agent_tasks::validate_id("project", project_id).map_err(|_| "project_not_found".to_string())?;
    local_root(
        crate::services::remote::remote_target_for(project_id).is_some(),
        crate::services::remote::project_directory(project_id),
    )
}

/// The markup identity of the file a view shows by its absolute path.
pub(crate) fn file_of(root: &Path, path: &str) -> Result<FileRef, String> {
    let source = markup::resolve_local_source(root, Path::new(path)).map_err(|e| e.code().to_string())?;
    Ok(markups::identity(root, &source))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    app_core::rt::spawn_blocking(work).await.map_err(|_| "markup_failed".to_string())?
}

fn code(error: markups::MarkupsError) -> String {
    error.code().to_string()
}

/// The open asks per markup, this process's and the Mobile host's.
async fn asks_by_markup(project_id: &str) -> std::collections::BTreeMap<String, usize> {
    let asks = crate::commands::markup_mcp::asks_with(crate::commands::markup_mcp::host_peer(), project_id.to_string(), None).await.unwrap_or_default();
    let mut counts = std::collections::BTreeMap::new();
    for ask in asks {
        *counts.entry(ask.markup).or_insert(0) += 1;
    }
    counts
}

/// [`markups_list`] in a given state dir.
pub(crate) fn list_in(state_dir: &Path, project_id: &str, root: Option<&Path>, asks: &std::collections::BTreeMap<String, usize>) -> Result<Vec<Summary>, String> {
    let open = markups::list(state_dir, project_id).map_err(code)?;
    Ok(open.iter().map(|o| markups::summary(o, root, asks.get(&o.id).copied().unwrap_or(0))).collect())
}

/// `markups_list({ projectId })` → `MarkupSummary[]`, newest change first:
/// `{ id, kind, file, fileName, missing, rev, updated, unsent, sent, ticked,
/// asks, rounds: [{ id, at, target, state, mode }] }`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markups_list(project_id: String) -> Result<Vec<Summary>, String> {
    let asks = asks_by_markup(&project_id).await;
    blocking(move || {
        let root = project_root(&project_id)?;
        list_in(&crate::storage::state_dir(), &project_id, Some(&root), &asks)
    })
    .await
}

/// [`markups_read`] in a given state dir.
pub(crate) fn read_in(state_dir: &Path, project_id: &str, root: &Path, path: Option<&str>, id: Option<&str>) -> Result<Option<Value>, String> {
    let object = match (id.map(str::trim).filter(|i| !i.is_empty()), path.map(str::trim).filter(|p| !p.is_empty())) {
        (Some(id), _) => markups::get(state_dir, project_id, id).map_err(code)?,
        (None, Some(path)) => markups::find(state_dir, project_id, &file_of(root, path)?).map_err(code)?,
        (None, None) => return Err("invalid_markup".into()),
    };
    Ok(object.as_ref().map(markups::client_view))
}

/// `markups_read({ projectId, path })` or `({ projectId, id })` → the
/// markup object (without its rounds' server-only owner), or `null`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markups_read(project_id: String, path: Option<String>, id: Option<String>) -> Result<Option<Value>, String> {
    blocking(move || {
        let root = project_root(&project_id)?;
        read_in(&crate::storage::state_dir(), &project_id, &root, path.as_deref(), id.as_deref())
    })
    .await
}

/// [`markups_save`] in a given state dir. A write that leaves the object
/// empty ends it when no ask holds it open (`asks_open`, asked only then).
pub(crate) fn save_in(state_dir: &Path, project_id: &str, root: &Path, path: &str, base: Option<u64>, change: MarkupChange, asks_open: &dyn Fn(&str) -> bool) -> Result<Saved, String> {
    let file = file_of(root, path)?;
    let mut saved = markups::save(state_dir, project_id, &file, base, change).map_err(code)?;
    if saved.empty && !saved.id.is_empty() && !asks_open(&saved.id) {
        saved.ended = markups::end_if_empty(state_dir, project_id, &saved.id, false).map_err(code)?;
    }
    Ok(saved)
}

/// `markups_save({ projectId, path, base, change })` → `{ id, rev, ended }`:
/// `base` the revision the view last saw (`null`: none — its first mark),
/// `change` only what it changed (`{ kind?, fingerprint?, pages?,
/// sentPages?, sentRounds?, log?, message? }`, a `null` page removes it).
/// Rejects `conflict` (re-read, rebase, save again), `markups_full`,
/// `invalid_markup`, or a resolve code.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markups_save(project_id: String, path: String, base: Option<u64>, change: MarkupChange) -> Result<Saved, String> {
    let asks = asks_by_markup(&project_id).await;
    blocking(move || {
        let root = project_root(&project_id)?;
        save_in(&crate::storage::state_dir(), &project_id, &root, &path, base, change, &|id| asks.contains_key(id))
    })
    .await
}

/// `markups_finish({ projectId, id })` → `null`: the user's **Finish** —
/// the markup ends with whatever it holds, and its open asks close with it
/// (plan §1.1: nothing is left to answer on a markup that is gone).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markups_finish(project_id: String, id: String) -> Result<(), String> {
    let (project, markup) = (project_id.clone(), id.clone());
    blocking(move || {
        project_root(&project_id)?;
        markups::finish(&crate::storage::state_dir(), &project_id, &id).map_err(code)
    })
    .await?;
    crate::commands::markup_mcp::dismiss_markup_asks(crate::commands::markup_mcp::host_peer(), project, markup).await;
    Ok(())
}

/// A round's new state as a view sets it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SettledState {
    Done,
    Undone,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RoundStateSet {
    pub rev: u64,
    pub ended: bool,
}

/// [`markups_round_state`] in a given state dir.
pub(crate) fn round_state_in(state_dir: &Path, project_id: &str, id: &str, round: &str, state: SettledState, asks_open: bool) -> Result<RoundStateSet, String> {
    let state = match state {
        SettledState::Done => RoundState::Done,
        SettledState::Undone => RoundState::Undone,
    };
    let saved = markups::set_round_state(state_dir, project_id, id, round, state).map_err(code)?;
    let ended = saved.empty && markups::end_if_empty(state_dir, project_id, id, asks_open).map_err(code)?;
    Ok(RoundStateSet { rev: saved.rev, ended })
}

/// `markups_round_state({ projectId, id, round, state: "done" | "undone" })`
/// → `{ rev, ended }`: a view saw the round's target tab finish its turn
/// (`done`, on the edge it already settles the undo snapshot on), or its
/// Undo went through (`undone`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markups_round_state(project_id: String, id: String, round: String, state: SettledState) -> Result<RoundStateSet, String> {
    let asks = asks_by_markup(&project_id).await;
    blocking(move || {
        project_root(&project_id)?;
        let open = asks.contains_key(&id);
        round_state_in(&crate::storage::state_dir(), &project_id, &id, &round, state, open)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn project() -> (tempfile::TempDir, PathBuf, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join("docs")).unwrap();
        std::fs::write(root.join("docs").join("paper.pdf"), b"%PDF-1.4\n").unwrap();
        (dir, root, tempfile::tempdir().unwrap())
    }

    fn change(marks: Value) -> MarkupChange {
        serde_json::from_value(json!({"pages": {"1": {"size": [600, 800], "marks": marks}}})).unwrap()
    }

    fn ink() -> Value {
        json!([{"kind": "ink", "color": "red", "width": 2, "points": [[10, 10, 0.5]]}])
    }

    #[test]
    fn remote_and_unknown_projects_are_refused() {
        assert_eq!(local_root(true, Some("/home/u/p".into())), Err("remote_project".into()));
        assert_eq!(local_root(false, None), Err("project_not_found".into()));
        assert_eq!(local_root(false, Some(String::new())), Err("project_not_found".into()));
        assert_eq!(project_root("a\nb"), Err("project_not_found".into()));
    }

    #[test]
    fn a_view_saves_reads_lists_and_finishes_by_path() {
        let (_dir, root, state) = project();
        let s = state.path();
        let path = root.join("docs").join("paper.pdf").to_string_lossy().into_owned();
        let none = |_: &str| false;
        assert_eq!(read_in(s, "p", &root, Some(&path), None), Ok(None));
        let saved = save_in(s, "p", &root, &path, None, change(ink()), &none).unwrap();
        assert_eq!((saved.rev, saved.ended), (1, false));
        let wire = serde_json::to_value(&saved).unwrap();
        assert_eq!(wire, json!({"id": saved.id, "rev": 1, "ended": false}));
        let read = read_in(s, "p", &root, Some(&path), None).unwrap().unwrap();
        assert_eq!((read["id"].as_str(), read["file"]["files"].as_str(), read["rev"].as_u64()), (Some(saved.id.as_str()), Some("docs/paper.pdf"), Some(1)));
        assert_eq!(read_in(s, "p", &root, None, Some(&saved.id)).unwrap().unwrap(), read);
        assert_eq!(read_in(s, "p", &root, None, None), Err("invalid_markup".into()));
        let rows = list_in(s, "p", Some(&root), &[(saved.id.clone(), 2)].into_iter().collect()).unwrap();
        let row = serde_json::to_value(&rows[0]).unwrap();
        assert_eq!((row["fileName"].as_str(), row["unsent"].as_u64(), row["asks"].as_u64(), row["missing"].as_bool()), (Some("paper.pdf"), Some(1), Some(2), Some(false)));
        // A stale base conflicts.
        assert_eq!(save_in(s, "p", &root, &path, Some(0), change(json!([])), &none), Err("conflict".into()));
        // Paths are proved as a Submit's are.
        for (bad, code) in [("docs/paper.pdf".to_string(), "outside_project"), (root.join(".git").join("x.pdf").to_string_lossy().into_owned(), "hidden_path")] {
            assert_eq!(save_in(s, "p", &root, &bad, None, change(ink()), &none), Err(code.into()), "{bad}");
        }
        // Emptied while an ask is open: kept; with none: ended.
        let kept = save_in(s, "p", &root, &path, Some(1), change(json!([])), &|_| true).unwrap();
        assert!(!kept.ended);
        let ended = save_in(s, "p", &root, &path, Some(2), MarkupChange::default(), &none).unwrap();
        assert!(ended.ended, "an empty object with no ask ends at its next write");
        assert_eq!(read_in(s, "p", &root, Some(&path), None), Ok(None));
        // Finish.
        let again = save_in(s, "p", &root, &path, None, change(ink()), &none).unwrap();
        markups::finish(s, "p", &again.id).unwrap();
        assert!(list_in(s, "p", None, &Default::default()).unwrap().is_empty());
    }

    #[test]
    fn a_round_state_is_set_and_an_empty_settled_markup_ends() {
        let (_dir, root, state) = project();
        let s = state.path();
        let file = FileRef::Files("docs/paper.pdf".into());
        let pages = [markups::SubmittedPage { n: 1, size: [600.0, 800.0], marks: vec![] }];
        let round = markups::Round {
            id: "r1".into(), at: "2026-12-16T10:00:00+01:00".into(), target: None, origin: markups::Origin::Desktop, mode: markup::Mode::List,
            undo: None, no_undo: None, marked: None, listing: String::new(), state: RoundState::Out, owner: None,
        };
        let rec = markups::record_legacy_submit(s, "p", &file, &pages, round).unwrap();
        assert_eq!(round_state_in(s, "p", &rec.id, "r9", SettledState::Done, false), Err("markup_not_found".into()));
        let set = round_state_in(s, "p", &rec.id, "r1", SettledState::Done, true).unwrap();
        assert!(!set.ended, "an ask holds it");
        let set = round_state_in(s, "p", &rec.id, "r1", SettledState::Undone, false).unwrap();
        assert!(set.ended);
        let _ = root;
        assert!(serde_json::from_value::<SettledState>(json!("out")).is_err(), "a view never sets a round out");
    }
}
