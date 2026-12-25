//! Downloading a model: the pull and its progress, pause and resume, the
//! record of interrupted pulls, and the partial layers they leave on disk.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use app_core::CoreCtx;

use super::{
    configured_models_dir, connect_ollama, fetch_registry_manifest, friendly_ollama_error, ollama_addr, ollama_http,
    system_ollama_models_dir,
};
use crate::tauri_host::Ctx;

// ── Interrupted-pull tracking ─────────────────────────────────────────────
// A pull that is in flight is recorded in a small JSON file so that if Tabtivity
// exits or crashes mid-download the model can be resumed on the next launch
// (Ollama's /api/pull continues a partially-fetched model). The entry is added
// when a pull starts and removed only on success; a caught error or a crash
// leaves it behind so the UI can offer "Continue".

fn pending_pulls_path() -> std::path::PathBuf {
    crate::storage::state_dir().join("ollama_pending_pulls.json")
}

fn read_pending_pulls() -> Vec<String> {
    crate::storage::read_json::<Vec<String>>(&pending_pulls_path()).unwrap_or_default()
}

fn mark_pending_pull(model: &str, active: bool) {
    let _ = mark_pending_pull_in(&pending_pulls_path(), model, active);
}

/// Add or drop `model` in one read-modify-write. A list that does not parse is
/// an error and stays as it is — never replaced by a one-entry list.
pub(super) fn mark_pending_pull_in(path: &std::path::Path, model: &str, active: bool) -> Result<(), String> {
    crate::storage::patch_private_json(path, Vec::<String>::new(), |list| {
        if active {
            if !list.iter().any(|m| m == model) {
                list.push(model.to_string());
            }
        } else {
            list.retain(|m| m != model);
        }
        Ok(())
    })
}

/// Model refs whose download was interrupted (Tabtivity closed/crashed mid-pull).
/// The UI reconciles these against the installed list and offers to resume them.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_pending_ollama_pulls() -> Vec<String> {
    read_pending_pulls()
}

/// An orphaned partial layer left in Ollama's blob cache by an interrupted pull.
/// Ollama keys blobs by content digest with no on-disk name link, so a partial
/// whose manifest was never written can't be mapped back to a model — we can
/// only surface it (size) and offer to delete it to reclaim space.
#[derive(serde::Serialize)]
pub struct PartialBlob {
    /// Short content digest, e.g. "6e9f90f02bb3".
    pub digest: String,
    /// Bytes on disk for the resumable partial layer.
    pub size: u64,
    /// Absolute path of the main `-partial` file (passed back to delete it).
    pub path: String,
}

/// Ollama blob directories to scan (env override, user home, system service),
/// de-duplicated and filtered to those that exist.
fn ollama_blob_dirs() -> Vec<std::path::PathBuf> {
    let override_dir = std::env::var_os("OLLAMA_MODELS").map(std::path::PathBuf::from);
    let mut dirs = ollama_model_dir_candidates(
        crate::paths::OsKind::current(),
        &crate::paths::home_dir(),
        override_dir.as_deref(),
    )
    .into_iter()
    .map(|dir| dir.join("blobs"))
    .collect::<Vec<_>>();
    // The user's configured dir belongs here too: it is where a server *Tabtivity*
    // spawns downloads to, but it is not on this process's `OLLAMA_MODELS`, so
    // the env-var candidate above would miss it and a paused download in the
    // custom dir would have no resumable partial to find.
    if let Some(cfg) = configured_models_dir() {
        dirs.push(cfg.join("blobs"));
    }
    if let Some(system) = system_ollama_models_dir() {
        dirs.push(system.join("blobs"));
    }
    let mut seen = std::collections::HashSet::new();
    dirs.into_iter()
        .filter(|d| d.is_dir() && seen.insert(d.clone()))
        .collect()
}

pub(super) fn ollama_model_dir_candidates(
    os: crate::paths::OsKind,
    home: &std::path::Path,
    override_dir: Option<&std::path::Path>,
) -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path) = override_dir.filter(|path| !path.as_os_str().is_empty()) {
        dirs.push(path.to_path_buf());
    }
    dirs.push(home.join(".ollama").join("models"));
    if os == crate::paths::OsKind::Unix {
        dirs.extend([
            std::path::PathBuf::from("/usr/share/ollama/.ollama/models"),
            std::path::PathBuf::from("/var/lib/ollama/.ollama/models"),
            std::path::PathBuf::from("/var/lib/ollama/models"),
        ]);
    }
    dirs
}

/// Orphaned partial download layers sitting in Ollama's blob cache, largest
/// first. Each is an interrupted download with no recoverable model name.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_orphan_partial_blobs() -> Vec<PartialBlob> {
    app_core::rt::blocking("blobs", orphan_partial_blobs).await.unwrap_or_default()
}

/// The blocking body of [`list_orphan_partial_blobs`]: a walk of the blob dirs.
fn orphan_partial_blobs() -> Vec<PartialBlob> {
    let mut out: Vec<PartialBlob> = Vec::new();
    for dir in ollama_blob_dirs() {
        let rd = match std::fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            // The main data file ends exactly in "-partial"; per-chunk metadata
            // files are "-partial-<N>", so counting only the former lists each
            // interrupted layer once.
            if !name.ends_with("-partial") {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            let digest = name
                .strip_suffix("-partial")
                .unwrap_or(&name)
                .strip_prefix("sha256-")
                .unwrap_or(&name)
                .chars()
                .take(12)
                .collect::<String>();
            out.push(PartialBlob {
                digest,
                size,
                path: entry.path().to_string_lossy().to_string(),
            });
        }
    }
    out.sort_by_key(|m| std::cmp::Reverse(m.size));
    out
}

/// Delete an orphaned partial layer (the main `-partial` file plus its per-chunk
/// `-partial-<N>` siblings) to reclaim disk. Validated to a file named `*-partial`
/// inside one of the known Ollama blob directories, so it can't be used to remove
/// anything else — the check matters because the removal may run elevated.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_partial_blob(path: String) -> Result<(), String> {
    app_core::rt::try_blocking("blobs", move || {
        remove_partial_blob(Path::new(&path), &ollama_blob_dirs())
    }).await
}

/// The blocking body of [`delete_partial_blob`] (it may ask for elevation).
pub(super) fn remove_partial_blob(path: &Path, blob_dirs: &[PathBuf]) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or("invalid path")?;
    let stem = name.strip_suffix("-partial").ok_or("not a partial blob")?;
    let dir = path.parent().ok_or("no parent directory")?;
    let canon = |d: &std::path::Path| std::fs::canonicalize(d).unwrap_or_else(|_| d.to_path_buf());
    let dir_canon = canon(dir);
    if !blob_dirs.iter().any(|d| canon(d) == dir_canon) {
        return Err("not inside an Ollama blobs directory".into());
    }
    let files = partial_blob_files(&dir_canon, |candidate| candidate == stem)
        .map_err(|e| e.to_string())?;
    if files.is_empty() {
        return Err("nothing to remove".into());
    }
    remove_blob_files(&files)
}

/// The stem of a main partial file or a chunk with an ASCII decimal index.
fn partial_blob_stem(name: &str) -> Option<&str> {
    if let Some(stem) = name.strip_suffix("-partial") {
        return Some(stem);
    }
    let (stem, chunk) = name.rsplit_once("-partial-")?;
    (!chunk.is_empty() && chunk.bytes().all(|b| b.is_ascii_digit())).then_some(stem)
}

fn partial_blob_files(dir: &Path, matches_stem: impl Fn(&str) -> bool) -> std::io::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(dir)?.flatten() {
        if entry.file_name().to_str().and_then(partial_blob_stem).is_some_and(&matches_stem) {
            files.push(entry.path());
        }
    }
    Ok(files)
}

/// Remove Ollama blob files, escalating once for the ones this user may not
/// delete. The system service (`ollama.service`) keeps its cache under
/// `/usr/share/ollama`, owned by the `ollama` user with a `755` blobs dir, so a
/// plain unlink gets EACCES and the partial reappears on every listing. Only
/// ever reached from an explicit Delete click, so the one `pkexec` prompt is
/// the user's own action, never a background one.
pub(super) fn remove_blob_files(files: &[std::path::PathBuf]) -> Result<(), String> {
    let mut denied: Vec<&std::path::PathBuf> = Vec::new();
    let mut last_err: Option<String> = None;
    for f in files {
        match std::fs::remove_file(f) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => denied.push(f),
            Err(e) => last_err = Some(e.to_string()),
        }
    }
    if !denied.is_empty() {
        remove_blob_files_elevated(&denied)?;
    }
    match last_err {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

#[cfg(target_os = "linux")]
fn remove_blob_files_elevated(files: &[&std::path::PathBuf]) -> Result<(), String> {
    // Both by absolute path: pkexec looks a bare `rm` up on this user's PATH.
    let Ok([pkexec, rm]) = crate::paths::pkexec_argv("rm") else {
        return Err(
            "permission denied: these files belong to the Ollama system service, and pkexec is not available to remove them".into(),
        );
    };
    let status = std::process::Command::new(pkexec)
        .arg(rm)
        .arg("-f")
        .arg("--")
        .args(files)
        .status()
        .map_err(|e| format!("pkexec: {e}"))?;
    match status.code() {
        Some(0) => Ok(()),
        // pkexec: 126 = the auth dialog was dismissed, 127 = not authorized.
        Some(126) | Some(127) => Err(
            "permission denied: these files belong to the Ollama system service, and authorization was not granted".into(),
        ),
        _ => Err(format!("removing the partial layer failed ({status})")),
    }
}

/// No `ollama.service` / `pkexec` here: a blob this user may not delete
/// belongs to another account or is held open (Windows locks a file Ollama
/// still has open), so the message names that, not a system service.
#[cfg(not(target_os = "linux"))]
fn remove_blob_files_elevated(_files: &[&std::path::PathBuf]) -> Result<(), String> {
    Err("permission denied: these files belong to another account or are locked by a running Ollama; quit Ollama or remove them as their owner".into())
}

/// Forget an interrupted pull (e.g. the user dismisses it, or it finished).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn clear_pending_ollama_pull(model: String) {
    let _ = app_core::rt::blocking("pulls", move || mark_pending_pull(&model, false)).await;
}

// ── Pausable pulls ────────────────────────────────────────────────────────
// Ollama's /api/pull has no native pause, but dropping the connection mid-stream
// leaves the partial blobs on disk, and a later /api/pull continues from them. We
// implement "pause" as a cooperative cancel: `pause_ollama_pull` records a model
// ref, and the streaming loop in `pull_ollama_model` notices it on its next chunk,
// stops reading, and returns — keeping the pending-pull record so the UI can offer
// Resume (re-pull) or Delete (drop the partials).

fn paused_pulls() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static S: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    S.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()))
}

/// Request that an in-flight pull of `model` pause at the next streamed chunk.
/// The partial download is preserved so it can be resumed later.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pause_ollama_pull(model: String) {
    if let Ok(mut set) = paused_pulls().lock() {
        set.insert(model);
    }
}

/// True (consuming the flag) if a pause was requested for `model`.
fn take_pause_request(model: &str) -> bool {
    paused_pulls()
        .lock()
        .map(|mut set| set.remove(model))
        .unwrap_or(false)
}

/// Delete a paused/interrupted download: clear its pending record, remove the
/// partial blobs it left in Ollama's cache, and delete any committed model of the
/// same ref. Best-effort — the partial blobs are resolved from the registry
/// manifest's layer digests, so a missing network leaves them for the orphan-blob
/// cleanup to reclaim instead. Always clears the pending record so the UI settles.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_ollama_pull(model: String) -> Result<(), String> {
    let pending = model.clone();
    app_core::rt::blocking("delete", move || {
        mark_pending_pull(&pending, false);
        // Drop any committed manifest/blobs (no-op 404 if the pull never got that far).
        let body = serde_json::json!({ "model": pending }).to_string();
        let _ = ollama_http("DELETE", "/api/delete", Some(&body));
    })
    .await?;
    // Remove the partial layers this model's pull was fetching.
    if let Ok(digests) = registry_layer_digests(&model).await {
        app_core::rt::blocking("delete", move || {
            delete_partials_for_digests(&digests, &ollama_blob_dirs())
        }).await?;
    }
    Ok(())
}

/// The set of blob digests (`sha256:<hex>`) a model ref is composed of — its
/// config plus every layer — read from the Ollama registry manifest. Used to map
/// a paused download back to the specific `-partial` files it created.
async fn registry_layer_digests(model: &str) -> Result<Vec<String>, String> {
    let v = fetch_registry_manifest(model).await?;
    let mut out: Vec<String> = Vec::new();
    if let Some(d) = v["config"]["digest"].as_str() {
        out.push(d.to_string());
    }
    if let Some(arr) = v["layers"].as_array() {
        for l in arr {
            if let Some(d) = l["digest"].as_str() {
                out.push(d.to_string());
            }
        }
    }
    Ok(out)
}

/// Delete the `*-partial` (and per-chunk `*-partial-<N>`) files matching any of
/// the given `sha256:<hex>` digests, across all known blob directories. Files the
/// system service owns go through [`remove_blob_files`]'s one elevated retry —
/// this runs only from the user's Delete on a paused download.
pub(super) fn delete_partials_for_digests(digests: &[String], blob_dirs: &[PathBuf]) {
    // Blob files are named `sha256-<hex>`; the manifest gives `sha256:<hex>`.
    let stems: std::collections::HashSet<String> =
        digests.iter().map(|d| d.replace(':', "-")).collect();
    let mut files = Vec::new();
    for dir in blob_dirs {
        if let Ok(matches) = partial_blob_files(dir, |stem| stems.contains(stem)) {
            files.extend(matches);
        }
    }
    if !files.is_empty() {
        let _ = remove_blob_files(&files);
    }
}

/// Pull (download or update) a model from the Ollama registry, streaming
/// download progress to the frontend. Emits `ollama-pull-progress` events
/// (`{ model, status, completed, total }`) line-by-line as Ollama reports
/// them so the UI can show a live percentage. Blocks until complete — may
/// take minutes for large models.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn pull_ollama_model(ctx: Ctx, model: String) -> Result<(), String> {
    let ctx = ctx.0;
    // A pull reads the stream for as long as the download runs: off the runtime.
    app_core::rt::try_blocking("pull", move || pull_blocking(&ctx, &model)).await
}

/// The blocking body of [`pull_ollama_model`]. `pause_ollama_pull` reaches it
/// through [`paused_pulls`], which any thread can set.
fn pull_blocking(ctx: &CoreCtx, model: &str) -> Result<(), String> {
    use std::io::{BufRead, BufReader};

    let body = serde_json::json!({"model": model, "stream": true}).to_string();

    let addr = ollama_addr()?;
    // Judged by the owner of the socket reached, before the request is written.
    let stream = connect_ollama(&addr)?;
    // 10-minute read timeout accommodates large model pulls between chunks.
    stream
        .set_read_timeout(Some(Duration::from_secs(600)))
        .map_err(|e| format!("set timeout: {e}"))?;

    let req = format!(
        "POST /api/pull HTTP/1.0\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let mut writer = stream.try_clone().map_err(|e| format!("clone: {e}"))?;
    writer
        .write_all(req.as_bytes())
        .map_err(|e| format!("write: {e}"))?;

    // Record this as an in-flight pull; a crash/exit now leaves the entry behind
    // so the next launch can offer to resume it. Removed only on success below.
    mark_pending_pull(model, true);
    // Consume any stale pause flag from a previous run so this fresh pull (e.g. a
    // resume) isn't cancelled before it starts.
    take_pause_request(model);

    let mut reader = BufReader::new(stream);

    // Consume the HTTP status line + headers up to the blank separator,
    // capturing the status code so a 4xx/5xx can surface as an error.
    let mut status_code = 200u16;
    // A server that goes away mid-pull (Restart Ollama, a crash, the desktop
    // app quitting) ends the stream: the partial blobs and the pending record
    // stay, so the row turns into a resumable one instead of a raw socket error.
    let read_err = |e: std::io::Error| {
        if pull_connection_cut(&e) {
            pull_interrupted(ctx, model)
        } else {
            format!("read: {e}")
        }
    };
    let mut header = String::new();
    reader.read_line(&mut header).map_err(read_err)?;
    if let Some(code) = header
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
    {
        status_code = code;
    }
    loop {
        let mut h = String::new();
        let n = reader.read_line(&mut h).map_err(read_err)?;
        if n == 0 || h == "\r\n" || h == "\n" {
            break;
        }
    }

    // Stream the newline-delimited JSON body, forwarding each progress line.
    let mut last_err: Option<String> = None;
    // Ollama ends a finished pull with `{"status":"success"}`; a stream that
    // ends without it was cut, and must not clear the pending record.
    let mut finished = false;
    loop {
        // Cooperative pause: if the user asked to pause this pull, stop reading and
        // drop the connection. Ollama keeps the partial blobs, and the pending-pull
        // record is left in place so the UI can offer Resume or Delete.
        if take_pause_request(model) {
            ctx.emit(
                "ollama-pull-progress",
                serde_json::json!({ "model": model, "status": "paused" }),
            );
            return Ok(());
        }
        let mut line = String::new();
        let n = reader.read_line(&mut line).map_err(read_err)?;
        if n == 0 {
            break;
        }
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(line) {
            if let Some(err) = v["error"].as_str() {
                last_err = Some(err.to_string());
                continue;
            }
            if v["status"].as_str() == Some("success") {
                finished = true;
            }
            ctx.emit(
                "ollama-pull-progress",
                serde_json::json!({
                    "model": model,
                    "status": v["status"].as_str().unwrap_or_default(),
                    "completed": v["completed"].as_u64().unwrap_or(0),
                    "total": v["total"].as_u64().unwrap_or(0),
                }),
            );
        }
    }

    if let Some(err) = last_err {
        if is_missing_manifest(&err) {
            // The registry has no such ref (renamed or withdrawn tag, a typo):
            // no re-pull can ever succeed, so keeping the record would offer a
            // Continue that fails the same way on every open.
            mark_pending_pull(model, false);
            return Err(format!(
                "{model} is not on the registry (renamed or removed?), so it cannot be downloaded or resumed. Ollama said: {err}"
            ));
        }
        return Err(friendly_ollama_error(&err));
    }
    if status_code >= 400 {
        return Err(format!("HTTP {status_code}"));
    }
    if !finished {
        return Err(pull_interrupted(ctx, model));
    }
    // Completed cleanly — drop it from the interrupted-pull record.
    mark_pending_pull(model, false);
    Ok(())
}

/// The bare error of a pull the server cut off; the frontends word it.
pub(crate) const PULL_INTERRUPTED: &str = "ollama_pull_interrupted";

/// A read error that means the server closed the connection, not a slow one.
/// Windows reports a killed server as a reset (os error 10054), Linux and
/// macOS a stopped one as an early end of stream.
pub(super) fn pull_connection_cut(e: &std::io::Error) -> bool {
    use std::io::ErrorKind::*;
    matches!(e.kind(), ConnectionReset | ConnectionAborted | UnexpectedEof | BrokenPipe)
}

/// Move a cut-off pull into every surface's paused list (Resume / Delete), the
/// same event a user's pause sends, and return [`PULL_INTERRUPTED`].
fn pull_interrupted(ctx: &CoreCtx, model: &str) -> String {
    ctx.emit("ollama-pull-progress", serde_json::json!({ "model": model, "status": "paused" }));
    PULL_INTERRUPTED.to_owned()
}

/// Ollama's pull error for a ref the registry answers 404 for: its
/// `pullModelManifest` maps the 404 to `os.ErrNotExist`, so the stream says
/// `pull model manifest: file does not exist`.
pub(super) fn is_missing_manifest(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("manifest") && (lower.contains("does not exist") || lower.contains("not found"))
}
