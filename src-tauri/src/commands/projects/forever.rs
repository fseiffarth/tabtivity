//! "Delete for good" straight from a project's pill: what the project takes on
//! this computer, and its removal without the detour over the archive (which
//! copies a tree from another disk before it can be deleted).

use std::time::{Duration, Instant};

use super::*;

/// The size walk stops here; the dialog then says "more than".
const MEASURE_LIMIT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize)]
pub struct DeletePreview {
    /// Disk space the project's files take on this computer.
    pub bytes: u64,
    /// The walk ran into its limit: at least `bytes`.
    pub partial: bool,
    /// The user's own folders that would go. A VM's disk is not one.
    pub folders: Vec<String>,
    /// Commits only the local copy of a remote project holds.
    pub unsynced: UnsyncedReport,
}

/// What deleting the project for good would remove. An error is the reason it
/// cannot be deleted this way. Walks whole trees, so on a worker.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn project_delete_preview(project_id: String) -> Result<DeletePreview, String> {
    app_core::rt::try_blocking("project", move || project_delete_preview_blocking(project_id)).await
}

pub fn project_delete_preview_blocking(project_id: String) -> Result<DeletePreview, String> {
    let (entry, own, state) = deletable(&project_id)?;
    let unsynced = match entry_mirror(&entry).filter(|_| entry_is_remote(&entry)) {
        Some(mirror) => mirror_unsynced(Path::new(&mirror), &remote_project_state_dir(&project_id)),
        None => UnsyncedReport { total: 0, branches: vec![], verified: true },
    };
    let homes = crate::services::agent_home::scope_home(Some(&project_id));
    let mut measure = Measure { bytes: 0, until: Instant::now() + MEASURE_LIMIT, partial: false };
    own.iter().chain(&state).chain([&homes]).for_each(|dir| measure.add(dir));
    Ok(DeletePreview {
        bytes: measure.bytes,
        partial: measure.partial,
        folders: own.iter().map(|dir| dir.to_string_lossy().into_owned()).collect(),
        unsynced,
    })
}

/// Delete the project and its local files for good. A remote host's files are
/// never touched. The files go first: a removal that fails partway leaves the
/// project listed, so it can be tried again.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_project_forever(project_id: String) -> Result<(), String> {
    app_core::rt::try_blocking("project", move || delete_project_forever_blocking(project_id)).await
}

pub fn delete_project_forever_blocking(project_id: String) -> Result<(), String> {
    let (entry, own, state) = deletable(&project_id)?;
    let sandbox = entry.extra.get("sandbox").cloned();
    // Nothing may still write into the folders.
    crate::services::sandbox::down_for_project(&project_id);
    if crate::services::vm::vm_dir(&project_id).exists() {
        crate::services::vm::shutdown(&project_id);
    }
    for dir in own.iter().chain(&state) {
        remove_tree(dir)?;
    }
    patch_projects_list(|list| {
        list.retain(|project| project.id != project_id);
        Ok(())
    })?;
    // The project is gone from here on: what cannot be cleaned up is a leftover
    // nothing reads, no reason to call the deletion failed.
    let state_left = forget_project_state(&project_id, false);
    let homes_left = crate::services::agent_home::delete_scope_home(&project_id).map_err(|e| e.to_string());
    for error in [state_left.err(), homes_left.err()].into_iter().flatten() {
        eprintln!("delete project: {error}");
    }
    crate::services::sandbox::forget_project_image(&project_id, sandbox.as_ref());
    Ok(())
}

/// The entry, the user's folders and the app's own folders of a project that
/// may be deleted for good.
fn deletable(project_id: &str) -> Result<(ProjectEntry, Vec<PathBuf>, Vec<PathBuf>), String> {
    validate_project_id(project_id)?;
    let list = read_projects_list()?;
    let entry = list
        .iter()
        .find(|p| p.id == project_id)
        .cloned()
        .ok_or_else(|| format!("project '{project_id}' not found"))?;
    let (own, state) = project_folders(&entry);
    let others: Vec<(String, PathBuf)> = list
        .iter()
        .filter(|p| p.id != project_id)
        .flat_map(|p| project_folders(p).0.into_iter().map(|dir| (p.name.clone(), dir)))
        .collect();
    for dir in &own {
        refuse_shared(dir, &others, &[paths::home_dir(), storage::state_dir()])?;
    }
    Ok((entry, own, state))
}

/// A project's folders on this computer: the user's (its folder, or a remote
/// project's local copy) and the app's (a remote project's state, a VM's disk).
fn project_folders(entry: &ProjectEntry) -> (Vec<PathBuf>, Vec<PathBuf>) {
    if entry_is_remote(entry) {
        let own = entry_mirror(entry).map(PathBuf::from).into_iter().collect();
        return (own, vec![remote_project_state_dir(&entry.id), crate::services::vm::vm_dir(&entry.id)]);
    }
    (entry_directory(entry).map(PathBuf::from).into_iter().collect(), vec![])
}

/// Refuse a folder that is not the project's alone: it is, or holds, another
/// project's folder, the home folder or the app's own state.
fn refuse_shared(dir: &Path, others: &[(String, PathBuf)], kept: &[PathBuf]) -> Result<(), String> {
    let real = |path: &Path| path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let target = real(dir);
    if !dir.is_absolute() || target.parent().is_none() {
        return Err(format!("'{}' is not a project folder.", dir.display()));
    }
    if let Some((name, _)) = others.iter().find(|(_, other)| real(other).starts_with(&target)) {
        return Err(format!("'{}' also holds the project “{name}”, so it cannot be deleted for good here.", dir.display()));
    }
    if kept.iter().any(|kept| real(kept).starts_with(&target)) {
        return Err(format!("'{}' holds more than this project, so it cannot be deleted for good here.", dir.display()));
    }
    Ok(())
}

/// Remove `dir`; one that is gone is fine. The project's programs were only
/// just told to stop, and may write or (on Windows) hold a file a moment longer.
fn remove_tree(dir: &Path) -> Result<(), String> {
    let mut left = 8;
    loop {
        match fs::remove_dir_all(dir) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && !dir.exists() => return Ok(()),
            Err(e) if left == 0 => return Err(format!("could not remove '{}': {e}", dir.display())),
            Err(_) => std::thread::sleep(Duration::from_millis(250)),
        }
        left -= 1;
    }
}

/// Adds up what files take on the disk (a sparse file only its written part).
struct Measure {
    bytes: u64,
    until: Instant,
    partial: bool,
}

impl Measure {
    /// Links are counted as links, never followed.
    fn add(&mut self, dir: &Path) {
        let mut stack = vec![dir.to_path_buf()];
        while let Some(dir) = stack.pop() {
            if Instant::now() >= self.until {
                self.partial = true;
                return;
            }
            for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
                match entry.file_type() {
                    Ok(kind) if kind.is_dir() => stack.push(entry.path()),
                    Ok(_) => self.bytes += entry.metadata().map_or(0, |m| on_disk(&m)),
                    Err(_) => {}
                }
            }
        }
    }
}

#[cfg(unix)]
fn on_disk(meta: &fs::Metadata) -> u64 {
    std::os::unix::fs::MetadataExt::blocks(meta) * 512
}

#[cfg(not(unix))]
fn on_disk(meta: &fs::Metadata) -> u64 {
    meta.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_holding_something_else_is_refused() {
        let temp = tempfile::tempdir().unwrap();
        let project = temp.path().join("work").join("a");
        let nested = project.join("sub").join("b");
        let sibling = temp.path().join("work").join("a-second");
        for dir in [&nested, &sibling] {
            fs::create_dir_all(dir).unwrap();
        }
        let other = |dir: &Path| vec![("B".to_string(), dir.to_path_buf())];
        assert!(refuse_shared(&project, &other(&sibling), &[]).is_ok(), "same start of the name only");
        assert!(refuse_shared(&nested, &other(&project), &[]).is_ok(), "inside another one");
        assert!(refuse_shared(&project, &other(&nested), &[]).unwrap_err().contains('B'));
        assert!(refuse_shared(&project, &other(&project), &[]).is_err(), "listed twice");
        assert!(refuse_shared(&project, &[], std::slice::from_ref(&nested)).is_err());
        assert!(refuse_shared(temp.path().ancestors().last().unwrap(), &[], &[]).is_err());
        assert!(refuse_shared(Path::new("a"), &[], &[]).is_err());
    }

    #[test]
    fn the_size_walk_adds_up_and_says_when_it_stopped() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir(temp.path().join("sub")).unwrap();
        fs::write(temp.path().join("sub").join("f"), vec![1u8; 100_000]).unwrap();
        let measure = |limit| {
            let mut m = Measure { bytes: 0, until: Instant::now() + limit, partial: false };
            m.add(temp.path());
            m.add(&temp.path().join("missing"));
            m
        };
        let whole = measure(Duration::from_secs(30));
        assert!(!whole.partial);
        #[cfg(not(unix))]
        assert_eq!(whole.bytes, 100_000);
        assert!(measure(Duration::ZERO).partial);
    }

    #[test]
    fn removing_a_tree_that_is_gone_is_fine() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("p");
        fs::create_dir_all(dir.join("x")).unwrap();
        remove_tree(&dir).unwrap();
        assert!(!dir.exists());
        remove_tree(&dir).unwrap();
    }
}
