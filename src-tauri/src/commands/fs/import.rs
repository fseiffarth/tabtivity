//! Copying a file or folder from outside into a project: an OS drop, a paste
//! from the system clipboard, a download, "Send to project…".

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use app_core::sync::LockExt;

use serde::Serialize;

use super::{
    canonical, canonical_or_new, enforce_confinement, normalize_project_rel_path, pooled, remote_join_confined,
    unique_dest, validate_import_name, RemotePoolState, RemoteTarget,
};
use crate::services::copy_progress::{CopyMeter, CopyProgress, Watcher};
use crate::services::remote_import;
use crate::services::tree_copy::copy_tree_metered;
use crate::tauri_host::Ctx;

/// How far one import has come, for the window that started it.
pub const PROGRESS_EVENT: &str = "import-progress";

#[derive(Clone, Serialize)]
struct ImportProgress<'a> {
    id: &'a str,
    #[serde(flatten)]
    at: CopyProgress,
}

/// The stop flags of the imports running now, by `progress_id`.
static RUNNING: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> = LazyLock::new(Default::default);

/// One import's row in [`RUNNING`], gone when the import ends however it ends.
struct Running(String);

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.lock_ok().remove(&self.0);
    }
}

fn watch(ctx: &Ctx, id: String) -> (Watcher, Running) {
    let stop: Arc<AtomicBool> = Arc::default();
    RUNNING.lock_ok().insert(id.clone(), stop.clone());
    let (ctx, running) = (ctx.0.clone(), Running(id.clone()));
    let sink = Box::new(move |at| ctx.emit(PROGRESS_EVENT, ImportProgress { id: &id, at }));
    (Watcher { sink, stop }, running)
}

/// Stop the import started with `progress_id`: it removes what it copied so far
/// and fails. Nothing happens when it already ended.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn import_cancel(progress_id: String) {
    if let Some(stop) = RUNNING.lock_ok().get(&progress_id) {
        stop.store(true, Ordering::Relaxed);
    }
}

/// Import an external file or directory (dropped onto the side panel from the
/// OS file manager) into the project. Unlike [`copy_path`], the SOURCE is an
/// arbitrary absolute path outside the project, so it is not confined; only the
/// DESTINATION is confined to the project root. `dest_rel` is the project-
/// relative folder to drop into (empty = project root). On a name collision,
/// `replace=false` appends " (n)" before the extension (keep both); `replace=
/// true` overwrites the existing entry. Returns the final project-relative path
/// of the imported copy. Callers prompt the user (see `project_path_exists`)
/// before passing `replace=true`.
///
/// `dest_name` renames the copy on the way in — the collision prompt's "keep
/// both, as <name>", where the user names the second copy instead of accepting
/// " (n)". It is the *name* only, never a path (see `validate_import_name`), so
/// it can redirect the copy within the dropped-on folder and nowhere else; and
/// it still goes through `unique_dest` unless `replace`, so a chosen name that
/// also collides is suffixed rather than overwriting something.
///
/// `expected_size` is set for a source path an OS drop's frontend inferred
/// (`parseDroppedFiles`: WebKitGTK leaks only the first path of a multi-file
/// drop): it is imported only if it is a regular file of the dropped `File`'s
/// size, so a same-named file in the wrong folder is never copied.
///
/// A **remote** project (detected first, as [`list_dir`] does) gets the copy on
/// its host over SFTP (`services::remote_import`): same naming, same bounds,
/// links inside a copied folder left out.
///
/// With a `progress_id` (the caller mints it) the copy reports itself as
/// [`PROGRESS_EVENT`]s carrying that id, and [`import_cancel`] stops it.
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn import_external_file(
    project_dir: String,
    source_path: String,
    dest_rel: String,
    replace: bool,
    dest_name: Option<String>,
    expected_size: Option<u64>,
    progress_id: Option<String>,
    ctx: Ctx,
) -> Result<String, String> {
    let (watcher, _running) = progress_id.map(|id| watch(&ctx, id)).unzip();
    if let Some(target) = crate::services::remote::remote_target_for_dir(&project_dir) {
        let pool = ctx.get::<RemotePoolState>();
        let source = ImportSource { source_path, dest_name, expected_size };
        return import_external_remote(pool, &target, source, dest_rel, replace, watcher).await;
    }
    app_core::rt::try_blocking("fs", move || {
        if let Some(size) = expected_size {
            check_inferred_drop(&source_path, size)?;
        }
        import_local(project_dir, source_path, dest_rel, replace, dest_name, watcher)
    })
    .await
}

/// The local half of a remote import: where the bytes come from and what the
/// copy is called.
struct ImportSource {
    source_path: String,
    dest_name: Option<String>,
    expected_size: Option<u64>,
}

/// [`import_external_file`] onto a remote project's host: resolve and walk the
/// local source (blocking), confine the destination folder under the project
/// root, then upload on the pooled session, or a one-shot one when the pool is
/// cold. Returns the project-relative path of the copy.
async fn import_external_remote(
    pool: &RemotePoolState,
    target: &RemoteTarget,
    source: ImportSource,
    dest_rel: String,
    replace: bool,
    watcher: Option<Watcher>,
) -> Result<String, String> {
    let rel_dir = normalize_project_rel_path(&dest_rel)?;
    let dest_dir = remote_join_confined(&target.spec.remote_path, &rel_dir)?;
    let (src, file_name, plan) = app_core::rt::try_blocking("fs", move || {
        if let Some(size) = source.expected_size {
            check_inferred_drop(&source.source_path, size)?;
        }
        let src = canonical(&source.source_path)?;
        let file_name = import_file_name(&src, source.dest_name.as_deref())?;
        let plan = remote_import::plan_source(&src)?;
        Ok((src, file_name, plan))
    })
    .await?;
    let mut meter = CopyMeter::new(watcher, plan.files, plan.bytes);
    let landed = match pooled(pool, target).await {
        Some(sftp) => remote_import::upload_on(&sftp, src, &plan, &dest_dir, &file_name, replace, &mut meter).await?,
        None => {
            let s = &target.spec;
            crate::services::sftp::with_oneshot(&s.user, &s.host, s.port, None, |sftp| async move {
                let r = remote_import::upload_on(&sftp, src, &plan, &dest_dir, &file_name, replace, &mut meter).await;
                (sftp, r)
            })
            .await?
        }
    };
    Ok(if rel_dir.is_empty() { landed } else { format!("{rel_dir}/{landed}") })
}

/// The name an import lands under: the typed `dest_name` (a name, never a path)
/// or the source's own.
fn import_file_name(src: &Path, dest_name: Option<&str>) -> Result<String, String> {
    match dest_name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => validate_import_name(n),
        None => src
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .ok_or_else(|| "source has no file name".to_string()),
    }
}

pub(super) fn check_inferred_drop(source_path: &str, size: u64) -> Result<(), String> {
    match fs::metadata(source_path) {
        Ok(meta) if meta.is_file() && meta.len() == size => Ok(()),
        _ => Err("the dropped file is not where it was inferred to be".to_string()),
    }
}

pub fn import_external_file_blocking(
    project_dir: String,
    source_path: String,
    dest_rel: String,
    replace: bool,
    dest_name: Option<String>,
) -> Result<String, String> {
    import_local(project_dir, source_path, dest_rel, replace, dest_name, None)
}

fn import_local(
    project_dir: String,
    source_path: String,
    dest_rel: String,
    replace: bool,
    dest_name: Option<String>,
    watcher: Option<Watcher>,
) -> Result<String, String> {
    let src = canonical(&source_path)?;
    let root = canonical(&project_dir)?;

    let rel_dir = normalize_project_rel_path(&dest_rel)?;
    let dest_dir = if rel_dir.is_empty() {
        root.clone()
    } else {
        root.join(&rel_dir)
    };
    let dest_dir_c = canonical_or_new(&dest_dir)?;
    enforce_confinement(&root, &dest_dir_c)?;
    // Block copying a directory into its own subtree (would recurse forever).
    if dest_dir_c.starts_with(&src) {
        return Err("cannot copy a folder into itself".to_string());
    }

    let file_name = import_file_name(&src, dest_name.as_deref())?;
    let dest = if replace {
        dest_dir_c.join(&file_name)
    } else {
        unique_dest(&dest_dir_c, &file_name)
    };
    enforce_confinement(&root, &canonical_or_new(&dest)?)?;

    fs::create_dir_all(&dest_dir_c).map_err(|e| e.to_string())?;
    if replace && dest.exists() {
        // Clear the existing entry first so a file→dir (or dir→file) replace is
        // clean rather than merging into a stale tree.
        if dest.is_dir() {
            fs::remove_dir_all(&dest).map_err(|e| e.to_string())?;
        } else {
            fs::remove_file(&dest).map_err(|e| e.to_string())?;
        }
    }
    // Counted only for a caller that shows it; an uncountable source copies with
    // unknown totals, and the copy itself says what is wrong with it.
    let (files, bytes) = match watcher {
        Some(_) => remote_import::plan_source(&src).map_or((0, 0), |plan| (plan.files, plan.bytes)),
        None => (0, 0),
    };
    let report = copy_tree_metered(&src, &dest, &mut CopyMeter::new(watcher, files, bytes)).map_err(|e| e.to_string())?;
    if report.skipped_count > 0 {
        eprintln!("import: {} item(s) not copied from the dropped folder: {}", report.skipped_count, report.summary());
    }

    Ok(dest
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or(file_name))
}
