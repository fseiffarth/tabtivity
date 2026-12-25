//! The `synctex_*` commands: reverse and forward search, the deck's page →
//! source-line anchors and the map's freshness, each off the main thread over
//! the native SyncTeX reader in `services::synctex` (S5).
//!
//! Every command first confines the PDF and the map beside it to the roots of
//! the viewer's project (`project_id`, as `read_file_bytes` does): the path
//! comes from the webview, and a map that is a link out of the project would
//! otherwise be read wherever it points.

use crate::services::{
    remote::{remote_target_for, RemotePoolState},
    remote_sync::is_under_mirror,
    synctex::remote::{load, RemoteMap},
};
use crate::tauri_host::Ctx;
use std::path::{Path, PathBuf};

use crate::paths::without_verbatim_prefix;
use crate::services::fs_confine::{allowed_roots, confine_abs_within, confine_remote_abs};
use crate::services::synctex::{is_network_path, map_candidates, page_lines, resolve, status, view, MAX_MAP_BYTES};
pub use crate::services::synctex::{MapStatus, PageLines, SyncRect, SyncSource};

/// Refuse `pdf` unless it, and each `.synctex(.gz)` beside it that exists, lies
/// inside `roots`.
fn confine_pdf(pdf: &Path, roots: &[PathBuf]) -> Result<(), String> {
    confine_abs_within(pdf, roots)?;
    for map in map_candidates(pdf).into_iter().flatten() {
        if std::fs::symlink_metadata(&map).is_ok() {
            confine_abs_within(&map, roots)?;
        }
    }
    Ok(())
}

/// `input`, a reverse search's answer, when it lies inside `roots`: an `Input:`
/// record is the map's own text (project content) and the frontend opens and
/// reads what it names (threat model gap 128). Only a regular file, or a name
/// nothing has yet.
fn input_inside(input: String, roots: &[PathBuf]) -> Option<String> {
    let path = Path::new(&input);
    // Lexical first: Windows would sign in to the host a UNC path names.
    if is_network_path(&input) && !roots.iter().any(|r| path.starts_with(without_verbatim_prefix(r.clone()))) {
        return None;
    }
    let real = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    confine_abs_within(&real, roots).ok()?;
    std::fs::metadata(&real).map_or(true, |m| m.is_file()).then_some(input)
}

/// The same for a remote project's answer, a path on its host: inside the
/// project's root there (`Spelling` already cleaned it of `..`).
fn host_input_inside(input: String, remote_root: &str) -> Option<String> {
    confine_remote_abs(remote_root, &input).ok()?;
    Some(input)
}

/// `read` on `pdf`, off the main thread (a sync command runs on it, and a large
/// document's map is megabytes to inflate), once [`confine_pdf`] passed against
/// the roots of `project_id`'s scope.
async fn on_confined_pdf<T: Default + Send + 'static>(
    pdf: String,
    project_id: Option<String>,
    ctx: Ctx,
    freshness: bool,
    input: Option<&str>,
    // With the project's root on the host, and the roots a local read is in.
    host_read: impl FnOnce(&RemoteMap, &Path, &str) -> T + Send + 'static,
    read: impl FnOnce(&Path, &[PathBuf]) -> T + Send + 'static,
) -> Result<T, String> {
    if is_network_path(&pdf) {
        return Err("network PDF paths are unavailable for SyncTeX".into());
    }
    let route_pdf = pdf.clone();
    let route_project = project_id.clone();
    let target = app_core::rt::try_blocking("synctex route", move || {
        Ok(route_project
            .as_deref()
            .and_then(remote_target_for)
            .filter(|target| !is_under_mirror(&target.project_id, &route_pdf)))
    })
    .await?;
    if let Some(target) = target {
        let map = load(
            ctx.get::<RemotePoolState>(),
            &target,
            &pdf,
            freshness,
            input,
        )
        .await?;
        let remote_root = target.spec.remote_path.clone();
        return app_core::rt::try_blocking("remote synctex search", move || {
            Ok(map
                .map(|m| host_read(&m, Path::new(&pdf), &remote_root))
                .unwrap_or_default())
        })
        .await;
    }
    app_core::rt::try_blocking("synctex", move || {
        let pdf = PathBuf::from(pdf);
        let roots = allowed_roots(project_id.as_deref());
        confine_pdf(&pdf, &roots)?;
        Ok(read(&pdf, &roots))
    })
    .await
}

/// Read the SyncTeX map beside `pdf` and report the source lines behind each page.
///
/// Returns an empty vector — never an error — when there is no map, or none
/// readable within the cap: a deck whose plate was imported, or compiled by
/// something that did not emit one, is an ordinary case that falls back to
/// content fingerprinting. A path outside the project is refused.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn synctex_page_lines(
    pdf: String,
    project_id: Option<String>,
    ctx: Ctx,
) -> Result<Vec<PageLines>, String> {
    on_confined_pdf(
        pdf,
        project_id,
        ctx,
        false,
        None,
        |map, pdf, _| map.pages(pdf),
        |pdf, _| page_lines(pdf, MAX_MAP_BYTES),
    )
    .await
}

/// [`resolve`] beside `pdf`, its answer held to `roots`.
fn local_source(pdf: &Path, page: u32, x: f64, y: f64, roots: &[PathBuf]) -> Option<SyncSource> {
    let (input, line) = resolve(pdf, page, x, y)?;
    Some(SyncSource { input: input_inside(input, roots)?, line })
}

/// Reverse search: which source line produced the point `(x, y)` (big points
/// from the page top-left) on `page` of `pdf`. `Ok(None)` when there is no map
/// or it has no answer, so the UI can degrade silently.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn synctex_edit(
    pdf: String,
    page: u32,
    x: f64,
    y: f64,
    project_id: Option<String>,
    ctx: Ctx,
) -> Result<Option<SyncSource>, String> {
    on_confined_pdf(
        pdf,
        project_id,
        ctx,
        false,
        None,
        move |map, _, remote_root| {
            let (input, line) = map.resolve(page, x, y)?;
            Some(SyncSource { input: host_input_inside(input, remote_root)?, line })
        },
        move |pdf, roots| local_source(pdf, page, x, y, roots),
    )
    .await
}

/// Why a SyncTeX jump did nothing, or landed on the wrong line: whether a map
/// exists beside `pdf`, whether the PDF outgrew it, and which local sources were
/// saved after it ({@link MapStatus}). The viewer asks after a miss — and after
/// a hit, to warn that the line it just jumped to belongs to the build before
/// the edit — and words a "recompile" notice from the answer.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn synctex_status(
    pdf: String,
    project_id: Option<String>,
    ctx: Ctx,
) -> Result<MapStatus, String> {
    on_confined_pdf(
        pdf,
        project_id,
        ctx,
        true,
        None,
        |map, _, _| map.status.clone(),
        |pdf, _| status(pdf),
    )
    .await
}

/// Forward search: where in `pdf` the source line `input:line` landed, as every
/// box it produced ({@link view}); the frontend picks the one for the caret's
/// column. Empty when there is no map or no answer.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn synctex_view(
    pdf: String,
    input: String,
    line: u32,
    project_id: Option<String>,
    ctx: Ctx,
) -> Result<Vec<SyncRect>, String> {
    let host_input = input.clone();
    let local_input = input.clone();
    on_confined_pdf(
        pdf,
        project_id,
        ctx,
        false,
        Some(&input),
        move |map, _, _| map.view(&host_input, line),
        move |pdf, _| view(pdf, &local_input, line),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pdf_and_its_map_are_read_only_inside_the_roots() {
        let project = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let roots = vec![root.clone()];
        let pdf = root.join("main.pdf");
        std::fs::write(&pdf, b"%PDF").unwrap();
        assert_eq!(confine_pdf(&pdf, &roots), Ok(()));
        // No project open: nothing is readable.
        assert!(confine_pdf(&pdf, &[]).is_err());
        // A PDF outside the project.
        let stray = outside.path().join("other.pdf");
        std::fs::write(&stray, b"%PDF").unwrap();
        assert!(confine_pdf(&stray, &roots).is_err());
        // A `..` walk out of it.
        assert!(confine_pdf(
            &root.join("sub").join("..").join("..").join("x.pdf"),
            &roots
        )
        .is_err());
    }

    /// Gap 128: a map's `Input:` record is its own text, so a reverse search
    /// answers only with a file inside the roots.
    #[test]
    fn reverse_search_drops_a_source_outside_the_roots() {
        let project = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let roots = vec![root.clone()];
        let base = without_verbatim_prefix(root);
        let answer = |input: &Path| {
            let pdf = base.join("main.pdf");
            std::fs::write(&pdf, b"%PDF").unwrap();
            let map = format!(
                "SyncTeX Version:1\nInput:1:{}\nMagnification:1000\nUnit:1\nX Offset:0\nY Offset:0\nContent:\n{{1\n[1,7:4736286,46220574:26673152,41484288,0\n(1,3:8799518,8865054:22609920,455111,0\nh1,3:8799518,8865054\n)\n]\n}}1\nPostamble:\n",
                input.display()
            );
            std::fs::write(base.join("main.synctex"), map).unwrap();
            // The line box's own corner, in big points.
            let bp = |sp: f64| sp / 65536.0 * 72.0 / 72.27;
            local_source(&pdf, 1, bp(8_900_000.0), bp(8_700_000.0), &roots)
        };
        let inside = base.join("main.tex");
        std::fs::write(&inside, "x\n").unwrap();
        assert!(resolve_answered(&answer(&inside), "main.tex"));
        let stray = outside.path().join("secret.tex");
        std::fs::write(&stray, "x\n").unwrap();
        assert!(answer(&stray).is_none());
        assert!(answer(&base.join("..").join("elsewhere.tex")).is_none());
        #[cfg(unix)]
        {
            assert!(answer(Path::new("/dev/zero")).is_none());
            let link = base.join("zero.tex");
            std::os::unix::fs::symlink("/dev/zero", &link).unwrap();
            assert!(answer(&link).is_none());
            let pipe = base.join("pipe.tex");
            crate::services::home_io::mkfifo(&pipe);
            assert!(answer(&pipe).is_none());
        }
        assert_eq!(host_input_inside("/srv/proj/a.tex".into(), "/srv/proj").as_deref(), Some("/srv/proj/a.tex"));
        assert!(host_input_inside("/dev/zero".into(), "/srv/proj").is_none());
        assert!(host_input_inside("/srv/proj/../a.tex".into(), "/srv/proj").is_none());
    }

    fn resolve_answered(source: &Option<SyncSource>, name: &str) -> bool {
        source.as_ref().is_some_and(|s| Path::new(&s.input).file_name().is_some_and(|n| n == name))
    }

    #[cfg(unix)]
    #[test]
    fn a_map_that_links_out_of_the_project_is_refused() {
        let project = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = project.path().canonicalize().unwrap();
        let roots = vec![root.clone()];
        let pdf = root.join("main.pdf");
        std::fs::write(&pdf, b"%PDF").unwrap();
        let secret = outside.path().join("secret");
        std::fs::write(&secret, b"x").unwrap();
        std::os::unix::fs::symlink(&secret, root.join("main.synctex.gz")).unwrap();
        assert!(confine_pdf(&pdf, &roots).is_err());
        // A map inside the project still reads.
        std::fs::remove_file(root.join("main.synctex.gz")).unwrap();
        std::fs::write(root.join("main.synctex"), b"SyncTeX Version:1\n").unwrap();
        assert_eq!(confine_pdf(&pdf, &roots), Ok(()));
    }
}
