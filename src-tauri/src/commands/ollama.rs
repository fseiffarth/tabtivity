use std::io::Write;
use app_core::sync::LockExt;
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

// The Ollama client (endpoint, owner gate, HTTP, capability and locality
// reads) lives in `services::ollama_client`, the local-driver launch lines in
// `services::local_drivers` (S5); re-exported for the commands and their tests.
pub(crate) use crate::services::local_drivers::*;
pub(crate) use crate::services::ollama_client::*;

// ── Detailed model info ───────────────────────────────────────────────────

/// Full details for a locally installed Ollama model.
#[derive(serde::Serialize, Clone)]
pub struct OllamaModelInfo {
    pub name: String,
    /// Total disk size in bytes
    pub size: u64,
    /// e.g. "8B"
    pub parameter_size: Option<String>,
    /// e.g. "Q4_0"
    pub quantization: Option<String>,
    /// e.g. "llama"
    pub family: Option<String>,
    /// Currently loaded in memory
    pub running: bool,
    /// VRAM bytes in use (non-zero → GPU)
    pub size_vram: u64,
    /// Ollama's own capability list for this model — `"completion"`, `"tools"`,
    /// `"vision"`, `"thinking"`, `"embedding"`. Empty means *we could not ask*
    /// (server down mid-read, an Ollama too old to report them), never "none":
    /// every consumer treats an empty list as unknown, because hiding a working
    /// agent is a worse failure than offering one that then errors.
    pub capabilities: Vec<String>,
    /// The manifest digest `/api/tags` reports. Load-bearing twice over: it is
    /// what [`model_capabilities`] caches against (capabilities are a property
    /// of the manifest, so the cache can only go stale when this changes, i.e.
    /// on a re-pull), and it is the *same* value the registry answers for
    /// `<name>:<tag>`, which is what makes an update check one HEAD request.
    pub digest: String,
    /// Bytes the model holds while resident (`/api/ps` `size`, which is not
    /// the disk size: it includes the KV cache). `0` unless `running`.
    pub loaded_size: u64,
    /// `/api/ps` `expires_at`, verbatim. `None` unless `running`.
    pub expires_at: Option<String>,
    /// Resident with no expiry in sight — the `keep_alive: -1` loads, which
    /// Ollama reports as an `expires_at` centuries away. See [`keep_alive_of`].
    pub pinned: bool,
    /// Whole seconds until Ollama unloads it; `None` when pinned, idle, or the
    /// expiry is unreadable or already past.
    pub expires_in_secs: Option<u64>,
    /// The context window it is loaded with (`/api/ps` `context_length`), which
    /// is the server's choice, not the model's limit. `None` unless `running`,
    /// or when this Ollama does not report it.
    pub context_length: Option<u64>,
    /// An Ollama cloud model (its `/api/tags` entry names a `remote_host` /
    /// `remote_model`): listed, but there is nothing on this machine to load.
    pub remote: bool,
}


// ── New management commands ───────────────────────────────────────────────

// PATH lookups go through the shared, cross-platform `crate::paths::binary_on_path`
// (`where` on Windows, `which` elsewhere); see that module for the rationale.
use crate::paths::binary_on_path;
use crate::services::agent_latest;
use crate::tauri_host::Ctx;
use app_core::CoreCtx;

/// True when the `ollama` binary is available. Checks PATH first, then (on
/// Windows) the well-known per-user install location, since winget/the GUI
/// installer drop `ollama.exe` under `%LOCALAPPDATA%\Programs\Ollama` and a
/// running Tabtivity's inherited PATH won't pick it up until a new session.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_is_installed() -> bool {
    app_core::rt::blocking("probe", ollama_installed).await.unwrap_or(false)
}

/// The blocking body of [`ollama_is_installed`] (a PATH lookup spawns `which`).
fn ollama_installed() -> bool {
    if binary_on_path("ollama") {
        return true;
    }
    if cfg!(target_os = "windows") {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            if std::path::Path::new(&local)
                .join("Programs")
                .join("Ollama")
                .join("ollama.exe")
                .exists()
            {
                return true;
            }
        }
    }
    false
}

/// The manual download page, offered as a last-resort fallback on every OS.
pub const OLLAMA_DOWNLOAD_URL: &str = "https://ollama.com/download";


/// Install Ollama using the host OS's native package mechanism, streaming its
/// combined stdout+stderr to the frontend line-by-line via
/// `ollama-install-progress` events (`{ line }`) so the UI can show live progress.
///
/// Per-OS strategy (see [`ollama_install_cmd`]):
/// - **Windows**: `winget install --id Ollama.Ollama …` (silent, per-user). winget
///   ships with all supported Windows 10/11 builds; if it is absent or fails, the
///   UI falls back to the manual command + the ollama.com download link.
/// - **Linux**: the official `curl … install.sh | sh` script. It needs root
///   to drop the binary and register the systemd service; it invokes `sudo` itself,
///   so a non-interactive run only succeeds with passwordless sudo or as root.
/// - **macOS**: the same script, whose Darwin branch downloads `Ollama-darwin.zip`,
///   moves Ollama.app into /Applications (an admin account's right, no `sudo`),
///   then links `/usr/local/bin/ollama` — through `sudo` only when that dir is not
///   the user's, which fails without a terminal. That one step does not matter:
///   the app's CLI dir is on Tabtivity's PATH ([`crate::paths::MACOS_OLLAMA_CLI_DIR`]),
///   so a run that got the app in place installed Ollama ([`install_failed`]).
///
/// Returns the install log on success, or the tail of the output on failure.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn install_ollama(ctx: Ctx) -> Result<String, String> {
    let ctx = ctx.0;
    // The installer runs for minutes: its whole run stays off the runtime,
    // holding the install lock for exactly that long.
    crate::services::agent_install::run_locked("ollama", "Ollama", move || install_ollama_blocking(&ctx)).await
}

/// The blocking body of [`install_ollama`].
fn install_ollama_blocking(ctx: &CoreCtx) -> Result<String, String> {
    use std::io::{BufRead, BufReader};

    if ollama_installed() {
        return Ok("Ollama is already installed.".to_string());
    }

    let cmd = ollama_install_cmd();

    // Build the OS-native invocation. We merge stderr into stdout (`2>&1`) at the
    // shell level so a single reader sees every line in order. On unsupported
    // platforms there is no automated path — point at the manual download.
    let (program, args): (&str, Vec<String>) = if cfg!(target_os = "windows") {
        ("cmd", vec!["/D".into(), "/C".into(), format!("{cmd} 2>&1")])
    } else if cfg!(any(target_os = "linux", target_os = "macos")) {
        ("sh", vec!["-c".into(), format!("{cmd} 2>&1")])
    } else {
        return Err(format!(
            "Automatic install isn't supported on this OS. Download Ollama from {OLLAMA_DOWNLOAD_URL}."
        ));
    };

    // Per-OS hint appended to failure messages (the likely reason it didn't take).
    let fail_hint: &str = if cfg!(target_os = "windows") {
        "It may need winget (App Installer) or administrator rights"
    } else if cfg!(target_os = "macos") {
        "It may need an administrator account (it installs into /Applications)"
    } else {
        "It likely needs sudo"
    };

    let emit = |line: &str| {
        ctx.emit(
            "ollama-install-progress",
            serde_json::json!({ "line": line }),
        );
    };
    emit("Starting Ollama installer…");

    // `command_no_window` suppresses the transient console window the `cmd`/`sh`
    // wrapper would otherwise pop on Windows; progress is surfaced in-app via the
    // piped stdout below.
    let mut child = crate::paths::command_no_window(program)
        .args(&args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to launch installer: {e}"))?;

    let mut lines: Vec<String> = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        for line in BufReader::new(stdout).lines() {
            let line = match line {
                Ok(l) => l,
                Err(_) => break,
            };
            emit(&line);
            lines.push(line);
        }
    }

    let status = child
        .wait()
        .map_err(|e| format!("installer did not finish: {e}"))?;
    let combined = lines.join("\n");
    let combined = combined.trim().to_string();

    if install_failed(status.success(), cfg!(target_os = "macos"), ollama_installed) {
        let tail: Vec<&str> = combined.lines().rev().take(20).collect();
        let tail = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
        return Err(if tail.is_empty() {
            format!(
                "installer exited unsuccessfully ({status}). {fail_hint} — \
                run `{cmd}` in a terminal."
            )
        } else {
            tail
        });
    }

    // The post-install check is the real source of truth: an installer can print a
    // warning to stderr yet still have placed the binary, or vice versa.
    if !ollama_installed() {
        return Err(format!(
            "installer ran but `ollama` is still not detected. {fail_hint}, or it \
            may need a fresh session so the install dir is on PATH — run `{cmd}` in \
            a terminal.\n\n{combined}"
        ));
    }

    emit("Done.");
    Ok(if combined.is_empty() {
        "Ollama installed.".to_string()
    } else {
        combined
    })
}

/// Whether an Ollama installer run failed: it exited non-zero, except on
/// macOS when Ollama is detected anyway — `install.sh` then stopped only at
/// its `sudo ln` into /usr/local/bin, after Ollama.app was in place (see
/// [`install_ollama`]). `detected` runs only for that case.
fn install_failed(exited_ok: bool, macos: bool, detected: impl FnOnce() -> bool) -> bool {
    !exited_ok && !(macos && detected())
}

/// OS-appropriate install guidance for the frontend, so the UI can render the
/// right command and wording without hardcoding a platform. `auto` is true when
/// [`install_ollama`] can drive the install itself on this OS.
#[derive(serde::Serialize, Clone)]
pub struct OllamaInstallStrategy {
    /// "windows" | "macos" | "linux" | "unknown".
    pub os: String,
    /// The exact command Tabtivity runs / the user can copy-paste.
    pub command: String,
    /// Whether one-click `install_ollama` is supported on this OS.
    pub auto: bool,
    /// Manual download page, always provided as a last resort.
    pub download_url: String,
}

/// Report the OS-dependent Ollama install strategy (detect OS + suggest command).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_install_strategy() -> OllamaInstallStrategy {
    let os = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "unknown"
    };
    OllamaInstallStrategy {
        os: os.to_string(),
        command: ollama_install_cmd().to_string(),
        auto: cfg!(any(
            target_os = "windows",
            target_os = "linux",
            target_os = "macos"
        )),
        download_url: OLLAMA_DOWNLOAD_URL.to_string(),
    }
}

/// Return detailed info for every locally installed model, cross-referenced
/// with the running-models list from /api/ps.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_ollama_models_detailed() -> Result<Vec<OllamaModelInfo>, String> {
    app_core::rt::try_blocking("models", models_detailed).await
}

/// The blocking body of [`list_ollama_models_detailed`]: two status reads plus
/// one `/api/show` per model on a cold capability cache. Also Ollama's
/// `list_models` in the runtime seam (`services::local_runtime::ollama`).
pub(crate) fn models_detailed() -> Result<Vec<OllamaModelInfo>, String> {
    let tags_body = ollama_status_read("/api/tags")?;
    let tags: serde_json::Value =
        serde_json::from_str(&tags_body).map_err(|e| format!("tags json: {e}"))?;

    // What is resident, keyed by name; an /api/ps error reads as "nothing".
    let running = ollama_status_read("/api/ps")
        .map(|b| ps_entries(&b))
        .unwrap_or_default();

    let models = tags["models"]
        .as_array()
        .ok_or("no models field in /api/tags")?;

    let now = chrono::Utc::now();
    Ok(models
        .iter()
        .map(|m| {
            let name = m["name"].as_str().unwrap_or("").to_owned();
            let size = m["size"].as_u64().unwrap_or(0);
            let details = &m["details"];
            let ps = running.get(&name);
            let digest = m["digest"].as_str().unwrap_or("").to_owned();
            // One `/api/show` per model on a cold cache, none afterwards.
            let capabilities = model_capabilities(&name, &digest);
            let expires_at = ps.and_then(|p| p.expires_at.clone());
            let (pinned, expires_in_secs) = match ps {
                Some(_) => keep_alive_of(expires_at.as_deref(), now),
                None => (false, None),
            };
            OllamaModelInfo {
                size,
                parameter_size: details["parameter_size"].as_str().map(String::from),
                quantization: details["quantization_level"].as_str().map(String::from),
                family: details["family"].as_str().map(String::from),
                running: ps.is_some(),
                size_vram: ps.map_or(0, |p| p.vram),
                capabilities,
                digest,
                loaded_size: ps.map_or(0, |p| p.size),
                expires_at,
                pinned,
                expires_in_secs,
                context_length: ps.and_then(|p| p.context_length),
                remote: is_remote_entry(m),
                name,
            }
        })
        .collect())
}

/// One resident model as `/api/ps` reports it.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct PsEntry {
    /// `size_vram`: the bytes of it on the GPU.
    vram: u64,
    /// `size`: the bytes it holds in memory overall.
    size: u64,
    /// `expires_at`, verbatim (RFC 3339).
    expires_at: Option<String>,
    /// `context_length`: the context window it is loaded with.
    context_length: Option<u64>,
}

/// The resident models in an `/api/ps` body, keyed by name. A body that is not
/// one reads as "nothing resident". Pure + tested.
pub(crate) fn ps_entries(ps_body: &str) ->std::collections::HashMap<String, PsEntry> {
    serde_json::from_str::<serde_json::Value>(ps_body)
        .ok()
        .and_then(|v| v["models"].as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|m| {
            let name = m["name"].as_str()?.to_owned();
            Some((
                name,
                PsEntry {
                    vram: m["size_vram"].as_u64().unwrap_or(0),
                    size: m["size"].as_u64().unwrap_or(0),
                    expires_at: m["expires_at"].as_str().map(String::from),
                    context_length: m["context_length"].as_u64(),
                },
            ))
        })
        .collect()
}

/// An expiry further out than this is "stays loaded": Ollama has no "never" in
/// `/api/ps` and reports a `keep_alive: -1` load as expiring centuries away.
const PINNED_AFTER_SECS: i64 = 365 * 24 * 60 * 60;

/// `(pinned, seconds left)` for a resident model's `expires_at`. More than a
/// year away is pinned; a past or unreadable expiry is `(false, None)` — say
/// nothing rather than a wrong countdown. Pure + tested.
fn keep_alive_of(
    expires_at: Option<&str>,
    now: chrono::DateTime<chrono::Utc>,
) -> (bool, Option<u64>) {
    let Some(at) = expires_at.and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok()) else {
        return (false, None);
    };
    let secs = (at.with_timezone(&chrono::Utc) - now).num_seconds();
    if secs > PINNED_AFTER_SECS {
        (true, None)
    } else if secs > 0 {
        (false, Some(secs as u64))
    } else {
        (false, None)
    }
}


/// Unload a model from memory without deleting it (sets keep_alive=0), and
/// hold it there: suggestions, autocomplete and the editor's automatic
/// completions no longer load it back ([`hold_unloaded`]) until a Load.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn stop_ollama_model(model: String) -> Result<(), String> {
    app_core::rt::try_blocking("unload", move || unload_blocking(&model)).await
}

/// The blocking body of [`stop_ollama_model`]; also Ollama's `unload` in the
/// runtime seam (`services::local_runtime::ollama`).
pub(crate) fn unload_blocking(model: &str) -> Result<(), String> {
    let body = serde_json::json!({"model": model, "keep_alive": 0}).to_string();
    // Held before the request: a warm-up checking in between must not
    // reload what is being unloaded.
    hold_unloaded(model);
    ollama_http("POST", "/api/generate", Some(&body)).map(drop)
}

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
fn mark_pending_pull_in(path: &std::path::Path, model: &str, active: bool) -> Result<(), String> {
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

fn ollama_model_dir_candidates(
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
fn remove_partial_blob(path: &Path, blob_dirs: &[PathBuf]) -> Result<(), String> {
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
fn remove_blob_files(files: &[std::path::PathBuf]) -> Result<(), String> {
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
fn delete_partials_for_digests(digests: &[String], blob_dirs: &[PathBuf]) {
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

/// Which processor a load should put the model on.
///
/// The three values are genuinely three, not a bool with a default: `Auto` is
/// *Ollama's* decision (it weighs the model against free VRAM and may split the
/// layers), while `Gpu` and `Cpu` are the user's, and overriding a scheduler is
/// not the same act as deferring to it. They map onto the one option llama.cpp
/// exposes for this, `num_gpu` — the number of layers to offload:
///
/// * `Cpu`  → `0`, the only value that means "none of it", i.e. a real CPU run.
/// * `Gpu`  → [`MAX_GPU_LAYERS`], "as many as there are". Ollama clamps it to
///   the model's own layer count, so an over-large number is the documented way
///   to say *all* without having to know how many a model has.
/// * `Auto` → the option is **omitted**. Sending a computed number here would
///   be this app second-guessing the scheduler with strictly less information
///   than it has (it knows what else is resident; we do not).
///
/// `Gpu` is a *request*, and the honest limit is worth stating: it can only
/// distribute layers across the devices Ollama registered at startup. If the
/// server dropped the machine's only GPU (see [`ollama_gpu_status`]) there is no
/// device to offload to and the load still lands on the CPU — no per-request
/// option can undo a discovery-time decision.
#[derive(serde::Deserialize, Clone, Copy, Default, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum LoadDevice {
    #[default]
    Auto,
    Gpu,
    Cpu,
}

/// Stand-in for "every layer". Larger than any published model's layer count,
/// and clamped by Ollama, which is the documented way to ask for full offload.
const MAX_GPU_LAYERS: i64 = 999;

impl LoadDevice {
    /// The `num_gpu` option this device implies, or `None` to omit it entirely.
    fn num_gpu(self) -> Option<i64> {
        match self {
            LoadDevice::Auto => None,
            LoadDevice::Gpu => Some(MAX_GPU_LAYERS),
            LoadDevice::Cpu => Some(0),
        }
    }
}

/// Load a model into memory now (an empty `/api/generate` warms it) and keep it
/// resident until explicitly unloaded (`keep_alive: -1`), so the user controls
/// residency by button rather than relying on first use to trigger the load.
///
/// `device` is optional and defaults to [`LoadDevice::Auto`], so every existing
/// call site (the autoload store, the settings list) keeps its old meaning
/// exactly — a missing field deserializes to the default rather than to a
/// choice nobody made.
///
/// Ollama's warm-up call returns only once the model is fully resident and streams
/// no load percentage, so progress here is coarse: an `ollama-load-progress` event
/// (`{ model, status }`, status `loading`→`success`/`error`) is emitted around the
/// blocking call so any surface (the brain menu, the settings panel) can show a
/// live "Loading into memory…" indicator for a load started anywhere.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn load_ollama_model(
    ctx: Ctx,
    model: String,
    device: Option<LoadDevice>,
) -> Result<(), String> {
    let ctx = ctx.0;
    // The warm-up returns only once the model is resident: minutes, off the runtime.
    app_core::rt::try_blocking("load", move || run_load(&ctx, &model, device.unwrap_or_default())).await
}

/// The load itself, shared by [`load_ollama_model`] and
/// [`load_installed_ollama_model`]: `ollama-load-progress` `loading`, the
/// blocking warm-up with `keep_alive: -1`, then `success`/`error` — all keyed by
/// `model` exactly as given.
fn run_load(ctx: &CoreCtx, model: &str, device: LoadDevice) -> Result<(), String> {
    // A load is the model's first run (an empty generate): none while AI is off.
    crate::services::ai_switch::check()?;
    release_hold(model);
    ctx.emit(
        "ollama-load-progress",
        serde_json::json!({ "model": model, "status": "loading" }),
    );
    let mut payload = serde_json::json!({"model": model, "keep_alive": -1});
    if let Some(n) = device.num_gpu() {
        payload["options"] = serde_json::json!({ "num_gpu": n });
    }
    let body = payload.to_string();
    // A load is a request for its model like any other: it waits for another
    // model's work to finish instead of evicting it mid-answer.
    let result = ollama_addr().and_then(|addr| {
        let ticket = crate::services::model_queue::Ticket::new(&addr, model, crate::services::model_queue::Class::Asked);
        let _turn = crate::services::model_queue::wait_blocking(&ticket, None)?;
        ollama_http_at(&addr, "POST", "/api/generate", Some(&body), Duration::from_secs(600))
    });
    ctx.emit(
        "ollama-load-progress",
        match &result {
            Ok(_) => serde_json::json!({ "model": model, "status": "success" }),
            Err(e) => serde_json::json!({ "model": model, "status": "error", "error": e }),
        },
    );
    result?;
    Ok(())
}

/// Models a phone-started load ([`load_installed_ollama_model`]) is warming
/// right now. A second request for one of them starts nothing, which bounds the
/// blocking threads a phone can hold open (each may sit in a 600 s read) at one
/// per installed model.
fn phone_loads() -> &'static std::sync::Mutex<std::collections::HashSet<String>> {
    static S: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}

/// Whether a phone-started load of `listed` (the name as `/api/tags` lists
/// it) is warming right now — a server daemon's Local models list reads it,
/// having no window that tracks loads (`mobile_control::local_models`).
pub fn phone_loading(listed: &str) -> bool {
    phone_loads()
        .lock_ok()
        .contains(listed)
}

/// A claim on one [`phone_loads`] entry, released on drop — so a load that
/// errors or panics can never leave its model stuck as "already loading".
struct PhoneLoadClaim(String);

impl PhoneLoadClaim {
    /// Claim `model`, or `None` when a phone load of it is already running.
    fn claim(model: &str) -> Option<Self> {
        let mut set = phone_loads()
            .lock_ok();
        set.insert(model.to_owned())
            .then(|| PhoneLoadClaim(model.to_owned()))
    }
}

impl Drop for PhoneLoadClaim {
    fn drop(&mut self) {
        phone_loads()
            .lock_ok()
            .remove(&self.0);
    }
}

/// Load an **installed** model into memory (Ollama picks the device, kept
/// resident with `keep_alive: -1`) without waiting for it: the answer comes as
/// soon as the request checks out, and the load runs on a detached thread,
/// reporting through the same `ollama-load-progress` events as
/// [`load_ollama_model`]. Made for the phone, whose bridge deadline is seconds
/// while a load can take minutes.
///
/// The name must be one `/api/tags` lists (see [`installed_match`]) — that is the
/// no-download guarantee: whatever Ollama might do with an unknown name, this
/// never sends one. Refusals are bare codes: `ollama_not_running`,
/// `model_not_installed`, `model_not_local`. A model a phone load is already
/// warming is not loaded twice. Returns the name as listed (`llama3` →
/// `llama3:latest`), the key the progress events use.
///
/// Exit does not wait for the load thread; an owned server torn down at exit
/// makes its read fail.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn load_installed_ollama_model(
    ctx: Ctx,
    model: String,
) -> Result<String, String> {
    let ctx = ctx.0;
    validate_model_name(&model)?;
    let wanted = model.trim().to_owned();
    app_core::rt::try_blocking("load", move || {
        let tags = ollama_status_read("/api/tags").map_err(|e| {
            if e == "not_running" {
                "ollama_not_running".to_owned()
            } else {
                e
            }
        })?;
        let listed = installed_match(&tags, &wanted).map_err(str::to_owned)?;
        if let Some(claim) = PhoneLoadClaim::claim(&listed) {
            let name = listed.clone();
            std::thread::Builder::new()
                .name("ollama-phone-load".into())
                .spawn(move || {
                    let _claim = claim;
                    let _ = run_load(&ctx, &name, LoadDevice::Auto);
                })
                .map_err(|e| format!("could not start the load: {e}"))?;
        }
        Ok(listed)
    })
    .await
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
fn pull_connection_cut(e: &std::io::Error) -> bool {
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
fn is_missing_manifest(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("manifest") && (lower.contains("does not exist") || lower.contains("not found"))
}

// ── Update checks ─────────────────────────────────────────────────────────
//
// Ollama has no "is there a newer version of this model" API: `ollama pull`
// simply re-resolves the tag and downloads whatever it now points at, which
// means the only way to *ask* without transferring gigabytes is to compare
// manifest digests. `/api/tags` reports the digest of the manifest on disk and
// the registry answers the same value in the `ollama-content-digest` response
// header, so one HEAD per model settles it. Hugging Face sends no such header,
// so an `hf.co/` model's manifest is fetched (a few hundred bytes) and hashed.
//
// This is the one part of the local-model feature that reaches the network
// without a model being installed or run, so it is **on demand only** — a
// button in the 🧠 menu. It is deliberately not run on hover, on a timer, or at
// launch: a menu that phones a registry every time the pointer crosses the
// header is exactly the standing background traffic Energy Saver and the HPC
// tag exist to remove.

/// What an update check found for one installed model.
#[derive(serde::Serialize, Clone)]
pub struct OllamaModelUpdate {
    pub model: String,
    /// The digest of the manifest on disk, per `/api/tags`.
    pub local_digest: String,
    /// The digest the registry currently serves for the same `name:tag`.
    /// Empty when the registry could not be reached or did not answer with one.
    pub remote_digest: String,
    /// True only when both digests are known *and* differ. An unreachable
    /// registry reports `false` with an `error` — "we could not tell" must never
    /// render as an update badge the user cannot act on.
    pub update_available: bool,
    /// Unix seconds the registry says the current manifest was published
    /// (`ollama-push-time`), so the UI can say *how old* the new version is.
    pub pushed_at: Option<i64>,
    /// Why this model could not be checked, when it could not be.
    pub error: Option<String>,
}

/// Ask the registry for one model's current manifest digest and push time.
/// `curl -sSI` bounded by `--max-time` (no shell, args passed directly,
/// `validate_model_name` already restricting the characters that reach the
/// URL); its caller runs it off the async runtime.
fn registry_head(model: &str) -> Result<(String, Option<i64>), String> {
    let at = registry_ref(model)?;
    if at.hugging_face() {
        return Ok((hf::manifest_digest(&at.manifest_url())?, None));
    }
    let url = at.manifest_url();
    let output = crate::paths::command_no_window("curl")
        .args(["-sSI", "--max-time", "15", &url])
        .output()
        .map_err(|e| format!("failed to query registry: {e}"))?;
    if !output.status.success() {
        return Err("registry unreachable".to_string());
    }
    let head = String::from_utf8_lossy(&output.stdout);
    Ok((
        header_value(&head, "ollama-content-digest").unwrap_or_default(),
        header_value(&head, "ollama-push-time").and_then(|v| v.parse().ok()),
    ))
}

/// Pull one header out of a raw HTTP response head. Case-insensitive on the
/// name (HTTP/2 lowercases them, HTTP/1.1 does not) and tolerant of the several
/// head blocks a redirect leaves behind — the **last** occurrence wins, since
/// that is the response that actually carried the manifest.
fn header_value(head: &str, name: &str) -> Option<String> {
    head.lines()
        .filter_map(|line| {
            let (k, v) = line.split_once(':')?;
            k.trim()
                .eq_ignore_ascii_case(name)
                .then(|| v.trim().to_string())
        })
        .rfind(|v| !v.is_empty())
}

/// Check the given installed models for a newer published version, or every
/// installed model when `models` is empty.
///
/// One HEAD request per model, run only when the user asks. A model the
/// registry can't answer for comes back with `error` set and
/// `update_available: false` rather than being dropped, so the menu can say
/// "couldn't check" instead of silently implying "up to date".
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_check_updates(models: Vec<String>) -> Result<Vec<OllamaModelUpdate>, String> {
    let installed = list_ollama_models_detailed().await?;
    let wanted: Vec<(String, String)> = installed
        .into_iter()
        .filter(|m| models.is_empty() || models.iter().any(|w| w == &m.name))
        .map(|m| (m.name, m.digest))
        .collect();

    app_core::rt::blocking("update check failed", move || wanted_updates(wanted)).await
}

/// The blocking half of [`ollama_check_updates`] — `curl` per model, off the
/// async runtime's shoulders.
fn wanted_updates(models: Vec<(String, String)>) -> Vec<OllamaModelUpdate> {
    models
        .into_iter()
        .map(|(model, local_digest)| match registry_head(&model) {
            Ok((remote_digest, pushed_at)) if !remote_digest.is_empty() => {
                // A local digest we never read is not evidence of anything;
                // comparing it to a real remote one would report an update for
                // every model.
                let update_available = !local_digest.is_empty() && local_digest != remote_digest;
                OllamaModelUpdate {
                    model,
                    local_digest,
                    remote_digest,
                    update_available,
                    pushed_at,
                    error: None,
                }
            }
            Ok(_) => OllamaModelUpdate {
                model,
                local_digest,
                remote_digest: String::new(),
                update_available: false,
                pushed_at: None,
                error: Some("the registry didn't report a digest".to_string()),
            },
            Err(e) => OllamaModelUpdate {
                model,
                local_digest,
                remote_digest: String::new(),
                update_available: false,
                pushed_at: None,
                error: Some(e),
            },
        })
        .collect()
}

// ── The Ollama server's own version ───────────────────────────────────────
//
// Distinct from a *model* update and worth its own surface: a server several
// minor versions back is missing whole features rather than weights. The case
// that prompted this — `ollama launch`, which is the only wiring that stands up
// an Anthropic-compatible endpoint for Claude Code — simply does not exist
// before v0.15, so on an older server that agent is absent from the new-tab
// menu with nothing anywhere saying why.
//
// The **installed** version is free (a local `ollama --version`) and read
// whenever the menu opens. The **latest** version is a network request: made on
// the "Check for updates" click, and once a day by the agent CLIs' daily release
// check ([`daily_release_check`], `commands::agents::start_daily_update_check`).
// Either answer is stored beside the CLIs' (`agent_latest`, key
// [`agent_latest::OLLAMA_KEY`]), and the menu's local read hands it back.

/// Where the newest published version is read from: GitHub's releases rather
/// than ollama.com (whose `/api/version` answers `0.0.0`) — the same source the
/// project's own installer consults. The release page's redirect comes first
/// (`agent_latest::github_latest_page`): the REST API's unauthenticated quota is
/// 60 an hour per IP, and once spent every check failed with "couldn't reach the
/// release feed" (2026-10-02). The API stays as the fallback.
const OLLAMA_REPO: &str = "ollama/ollama";
const OLLAMA_RELEASES_URL: &str = "https://api.github.com/repos/ollama/ollama/releases/latest";

/// The newest Ollama release tag, e.g. `v0.35.1`: the release page's redirect,
/// else the API. `None` when neither answered with one.
fn latest_ollama_tag() -> Option<String> {
    use crate::services::agent_latest::{github_latest_page, tag_from_release_redirect};
    let from_redirect = crate::paths::command_no_window("curl")
        .args(["-sSI", "--max-time", "15", &github_latest_page(OLLAMA_REPO)])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| header_value(&String::from_utf8_lossy(&out.stdout), "location"))
        .and_then(|location| tag_from_release_redirect(&location));
    if from_redirect.is_some() {
        return from_redirect;
    }
    // GitHub rejects a request with no User-Agent, so one is sent. It names
    // the app and nothing else — no token, no account, no machine detail.
    crate::paths::command_no_window("curl")
        .args([
            "-fsSL",
            "--max-time",
            "15",
            "-H",
            concat!("User-Agent: ", crate::app_name!()),
            "-H",
            "Accept: application/vnd.github+json",
            OLLAMA_RELEASES_URL,
        ])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| serde_json::from_slice::<serde_json::Value>(&out.stdout).ok())
        .and_then(|v| v["tag_name"].as_str().map(String::from))
}

/// The installed and newest-published Ollama versions.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaVersionStatus {
    /// The installed version, e.g. `"0.14.3"`. Empty when Ollama isn't
    /// installed, or answered something we couldn't parse.
    pub current: String,
    /// The newest published version, e.g. `"0.32.5"`, from the last stored
    /// check. Empty when no check has answered yet — never a stand-in for
    /// `current`.
    pub latest: String,
    /// The version the running local server reports. Empty when none answered.
    /// Not equal to `current` right after an upgrade that left the old server
    /// running — the upgrade watcher's cue to restart it.
    pub server: String,
    /// True only when both versions parsed *and* `latest` is genuinely newer.
    /// An unreadable version on either side is not an update.
    pub update_available: bool,
    /// The one-click upgrade command ([`ollama_upgrade_cmd`]): `winget upgrade`
    /// on Windows, the install script elsewhere (it upgrades in place).
    pub install_cmd: String,
    /// Which shell `install_cmd` needs, for `runInstallInTab`.
    pub shell_kind: String,
    /// Why the newest version couldn't be read, when it couldn't.
    pub error: Option<String>,
}

/// Parse a version out of `ollama --version` output, or out of a release tag.
///
/// The command prints `ollama version is 0.14.3`, and prefixes a warning line
/// when the server isn't running — so this scans for the first token that
/// actually looks like a version rather than trusting a field position. A tag
/// arrives as `v0.32.5`; the `v` is stripped.
fn parse_version(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || c == '"' || c == ',')
        .filter_map(|tok| {
            let t = tok.trim().trim_start_matches('v');
            let core = t.split('-').next().unwrap_or(t);
            let looks_like = core.split('.').count() >= 2
                && core
                    .split('.')
                    .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
            looks_like.then(|| t.to_string())
        })
        .next()
}

/// The installed binary's version out of `ollama --version` output.
///
/// With a server running, the CLI's first line is the **server's** version and
/// the binary's own comes after as `Warning: client version is X` — printed
/// only when the two differ. That is exactly the state right after an upgrade
/// whose installer left the old server running (Windows' silent winget upgrade),
/// where taking the first version kept showing the replaced one. So the client
/// line wins when present.
fn installed_version(text: &str) -> Option<String> {
    text.lines()
        .find_map(|line| {
            let (_, rest) = line.split_once("client version is")?;
            parse_version(rest)
        })
        .or_else(|| parse_version(text))
}

/// The running local server's version out of the same `ollama --version`
/// output: its `ollama version is X` line. `None` when no server answered (the
/// CLI then says it could not connect, and prints only the client's version).
///
/// Differing from [`installed_version`] means the server still running is the
/// one an upgrade replaced on disk — which the upgrade watcher restarts.
fn server_version(text: &str) -> Option<String> {
    if text.contains("could not connect") {
        return None;
    }
    text.lines().find_map(|line| {
        let (_, rest) = line.split_once("ollama version is")?;
        parse_version(rest)
    })
}

/// Compare two dotted versions numerically. `None` when either side doesn't
/// parse — which the caller reports as "couldn't tell", never as an update.
///
/// Numeric and not lexical, which is the entire reason this exists rather than
/// a `<` on the strings: `"0.9.0" > "0.14.3"` as text, so a string compare
/// would announce a *downgrade* as an update for most of Ollama's history.
/// A pre-release suffix (`0.15.0-rc1`) is dropped before comparing rather than
/// ranked, because we only ever compare against the *latest stable* release.
fn version_is_newer(candidate: &str, current: &str) -> Option<bool> {
    fn parts(v: &str) -> Option<Vec<u64>> {
        let core = v.trim_start_matches('v').split('-').next()?;
        core.split('.').map(|p| p.parse::<u64>().ok()).collect()
    }
    let (a, b) = (parts(candidate)?, parts(current)?);
    let len = a.len().max(b.len());
    for i in 0..len {
        // A missing component is zero: 0.15 and 0.15.0 are the same version.
        let (x, y) = (
            a.get(i).copied().unwrap_or(0),
            b.get(i).copied().unwrap_or(0),
        );
        if x != y {
            return Some(x > y);
        }
    }
    Some(false)
}

/// The installed Ollama version against the newest published one.
///
/// `check_remote: false` touches no network at all, so the menu can show what is
/// installed the moment it opens; the newest version is then the last stored
/// check (the daily one or a click), if any. `true` is the "Check for updates"
/// click and costs one unauthenticated GitHub request (a `winget show` on
/// Windows: [`check_latest_ollama`]).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_version_status(check_remote: bool) -> OllamaVersionStatus {
    app_core::rt::spawn_blocking(move || {
        // Deliberately NOT pointed at `ollama_host`: this reads the version of
        // the **installed binary**, which is what the feature gate above is
        // about (`ollama launch` exists from v0.15), and the whole contract of
        // `check_remote: false` is that it touches no network. Handing it an
        // `OLLAMA_HOST` makes the CLI try to reach that server first — which for
        // an unreachable one blocks on the kernel's TCP retries for over two
        // minutes, inside a command the 🧠 menu calls on every open. The
        // server-unreachable case is already handled: `ollama --version` prints
        // a warning line and then the client version, which is exactly what
        // `parse_version` scans past.
        let text = crate::paths::command_no_window("ollama")
            .arg("--version")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| {
                format!(
                    "{}{}",
                    String::from_utf8_lossy(&o.stdout),
                    String::from_utf8_lossy(&o.stderr)
                )
            })
            .unwrap_or_default();

        let mut status = OllamaVersionStatus {
            current: installed_version(&text).unwrap_or_default(),
            server: server_version(&text).unwrap_or_default(),
            install_cmd: ollama_upgrade_cmd().to_string(),
            shell_kind: if cfg!(target_os = "windows") {
                "powershell"
            } else {
                "bash"
            }
            .to_string(),
            ..Default::default()
        };
        let checked = if check_remote {
            Some(check_latest_ollama())
        } else {
            agent_latest::load().remove(agent_latest::OLLAMA_KEY)
        };
        if let Some(checked) = checked {
            apply_checked(&mut status, &checked);
        }
        status
    })
    .await
    .unwrap_or_default()
}

/// Ask for the newest Ollama release and store the answer (a failure keeps the
/// last release seen, as for a CLI). Blocking: one `curl`, or on Windows one
/// `winget show` first.
///
/// On Windows the newest version is the one **winget** offers, because the
/// one-click upgrade is `winget upgrade` and can reach nothing newer: its
/// catalog trails GitHub by a day or more after each release, and reading
/// GitHub there announced an update the button then answered with "no
/// applicable upgrade found" (0.40.22 on GitHub, 0.40.21 in winget, 2026-12-11).
/// GitHub stays the fallback when winget is missing or doesn't answer.
fn check_latest_ollama() -> agent_latest::Checked {
    let from_winget = if cfg!(target_os = "windows") {
        winget_ollama_version()
    } else {
        None
    };
    let found = match from_winget {
        Some(latest) => Ok(latest),
        None => match latest_ollama_tag().as_deref().map(parse_version) {
            Some(Some(latest)) => Ok(latest),
            Some(None) => Err("couldn't read the latest version".to_string()),
            None => Err("couldn't reach the release feed".to_string()),
        },
    };
    agent_latest::remember(agent_latest::OLLAMA_KEY, Some(found))
}

/// The Ollama version winget's own catalog offers, from `winget show`. `None`
/// when winget is missing, fails, or prints nothing readable.
fn winget_ollama_version() -> Option<String> {
    let out = crate::paths::command_no_window("winget")
        .args([
            "show",
            "--id",
            "Ollama.Ollama",
            "-e",
            "--source",
            "winget",
            "--accept-source-agreements",
            "--disable-interactivity",
        ])
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    winget_show_version(&String::from_utf8_lossy(&out.stdout))
}

/// The version out of `winget show --id Ollama.Ollama` output. Its labels are
/// localized (`Found` / `Gefunden …`, `Version:` / `Versión:`), so this reads the
/// first version-shaped token after the package's `[Ollama.Ollama]` header line
/// rather than looking for a label; the progress spinner before it holds none.
fn winget_show_version(text: &str) -> Option<String> {
    let (_, after) = text.split_once("[Ollama.Ollama]")?;
    parse_version(after)
}

/// Fold a stored check into `status`, compared against the version installed
/// now — so an upgrade made since the check never shows as still pending.
fn apply_checked(status: &mut OllamaVersionStatus, checked: &agent_latest::Checked) {
    status.latest = checked.latest.clone().unwrap_or_default();
    status.update_available = !status.latest.is_empty()
        && version_is_newer(&status.latest, &status.current).unwrap_or(false);
    status.error = checked.error.clone();
}

/// Ollama's turn in the daily release check: when Ollama is installed and its
/// last check (clicked or daily) is a day old, ask once and store the answer.
/// True when it asked, so the caller tells the windows to re-read.
pub async fn daily_release_check() -> bool {
    app_core::rt::spawn_blocking(|| {
        let due = agent_latest::is_due(
            &agent_latest::load(),
            agent_latest::OLLAMA_KEY,
            crate::clock::now_secs(),
            agent_latest::DAILY_EVERY_SECS,
        );
        if !due || !ollama_installed() {
            return false;
        }
        check_latest_ollama();
        true
    })
    .await
    .unwrap_or(false)
}

/// Permanently delete a locally installed model.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_ollama_model(model: String) -> Result<(), String> {
    app_core::rt::try_blocking("delete", move || delete_blocking(&model)).await
}

/// The blocking body of [`delete_ollama_model`]; also Ollama's `delete` in the
/// runtime seam (`services::local_runtime::ollama`).
pub(crate) fn delete_blocking(model: &str) -> Result<(), String> {
    let body = serde_json::json!({"model": model}).to_string();
    ollama_http("DELETE", "/api/delete", Some(&body)).map(drop)
}

/// Ollama's own registry, where every model ref without a host lives.
const OLLAMA_REGISTRY: &str = "https://registry.ollama.ai/v2";

/// Where one model ref's manifest and blobs are served: the registry's `/v2`
/// root, the repo path under it and the tag.
#[derive(Debug, PartialEq)]
struct RegistryRef {
    base: &'static str,
    repo: String,
    tag: String,
}

impl RegistryRef {
    fn manifest_url(&self) -> String {
        format!("{}/{}/manifests/{}", self.base, self.repo, self.tag)
    }

    fn blob_url(&self, hex: &str) -> String {
        format!("{}/{}/blobs/sha256:{hex}", self.base, self.repo)
    }

    fn hugging_face(&self) -> bool {
        self.base == hf::REGISTRY
    }
}

/// Address a model ref on its registry, applying the implicit `library/`
/// namespace and defaulting the tag to `latest`. Shared by the manifest and
/// config-blob fetches so both address the exact same repo. A ref whose first
/// part is a host (`hf.co/user/repo:Q4_K_M`) is pulled by Ollama from that
/// host, so its manifest is read there too: Hugging Face is the one such host
/// answered; any other is refused rather than asked of Ollama's registry,
/// which would only ever say "not found".
fn registry_ref(model: &str) -> Result<RegistryRef, String> {
    validate_model_name(model)?;

    // The tag follows the last `:` of the last path part, so a host's port
    // (`host:5000/ns/m`) is never taken for one.
    let (name, tag) = match model.rsplit_once(':') {
        Some((n, t)) if !t.contains('/') => (n, t),
        _ => (model, "latest"),
    };
    if let Some((host, rest)) = name.split_once('/').filter(|(host, _)| host.contains('.')) {
        if !hf::is_hf_host(host) {
            return Err(format!("{host} is not a registry whose models can be looked up"));
        }
        return Ok(RegistryRef {
            base: hf::REGISTRY,
            repo: rest.to_string(),
            tag: tag.to_string(),
        });
    }
    // Bare names live under the implicit `library/` namespace on the registry.
    let repo = if name.contains('/') {
        name.to_string()
    } else {
        format!("library/{name}")
    };
    Ok(RegistryRef {
        base: OLLAMA_REGISTRY,
        repo,
        tag: tag.to_string(),
    })
}

fn registry_manifest_url(model: &str) -> Result<String, String> {
    Ok(registry_ref(model)?.manifest_url())
}

/// How long one request to the registry or ollama.com may take, connect
/// included. A manifest, a config blob and a search page are a few KB each.
const REGISTRY_TIMEOUT: Duration = Duration::from_secs(30);
/// The largest body [`registry_get`] reads: a manifest, a config blob and an
/// ollama.com search page are a few KB to a few hundred. A caller that
/// legitimately needs more passes its own cap to [`registry_response`].
const REGISTRY_MAX_BYTES: usize = 2 * 1024 * 1024;

/// `GET url` from Ollama's registry or ollama.com: HTTPS only, redirects
/// followed (the registry hands blobs to a CDN, which `curl -L` followed too),
/// and bounded by [`REGISTRY_TIMEOUT`] and [`REGISTRY_MAX_BYTES`]. The `curl`
/// this replaced had no time limit, so a stalled server held its caller for as
/// long as TCP kept the connection (code screen B2). `Ok(None)` is an HTTP
/// error status, what `curl -f` failed on. `headers` are sent as given (fixed
/// names and values).
async fn registry_get(url: &str, headers: &[(&str, &str)]) -> Result<Option<Vec<u8>>, String> {
    Ok(registry_response(url, headers, REGISTRY_MAX_BYTES).await?.map(|(_, body)| body))
}

/// Refuse a body whose declared `Content-Length` is over `cap` before any of
/// it is read.
fn declared_len_fits(declared: Option<u64>, cap: usize) -> Result<(), String> {
    match declared {
        Some(n) if n > cap as u64 => Err(format!("registry response too large ({n} bytes, at most {cap})")),
        _ => Ok(()),
    }
}

/// Append one streamed `chunk` to `body`, refusing once the total would pass
/// `cap` — a missing or lying `Content-Length` (or a compressed body that
/// expands) is caught here.
fn push_capped(body: &mut Vec<u8>, chunk: &[u8], cap: usize) -> Result<(), String> {
    if body.len().saturating_add(chunk.len()) > cap {
        return Err(format!("registry response too large (more than {cap} bytes)"));
    }
    body.extend_from_slice(chunk);
    Ok(())
}

/// [`registry_get`] with the response headers kept, for the Hugging Face
/// search, which hands its next page out in a `Link` header. The body is
/// read in chunks and refused past `max_bytes`.
async fn registry_response(
    url: &str,
    headers: &[(&str, &str)],
    max_bytes: usize,
) -> Result<Option<(reqwest::header::HeaderMap, Vec<u8>)>, String> {
    crate::services::mail_engine::install_crypto_provider();
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(REGISTRY_TIMEOUT)
        .https_only(true)
        .user_agent(crate::app_name!())
        .build()
        .map_err(|e| format!("failed to query registry: {e}"))?;
    let mut request = client.get(url);
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let mut response = request
        .send()
        .await
        .map_err(|e| format!("failed to query registry: {}", e.without_url()))?;
    if !response.status().is_success() {
        return Ok(None);
    }
    declared_len_fits(response.content_length(), max_bytes)?;
    let head = response.headers().clone();
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("failed to query registry: {}", e.without_url()))?
    {
        push_capped(&mut body, &chunk, max_bytes)?;
    }
    Ok(Some((head, body)))
}

/// Fetch the Ollama registry manifest (config + layers) for a model ref, through
/// [`registry_get`]; `model` may be `name`, `name:tag`, or `namespace/name:tag`,
/// with an absent tag defaulting to `latest`. Shared by the size hint and the
/// paused-download partial-blob resolver.
async fn fetch_registry_manifest(model: &str) -> Result<serde_json::Value, String> {
    // `validate_model_name` (inside) already restricts the characters that
    // reach the URL.
    let url = registry_manifest_url(model)?;
    let body = registry_get(&url, &[("accept", "application/vnd.docker.distribution.manifest.v2+json")])
        .await?
        .ok_or_else(|| format!("registry returned no manifest for {model}"))?;
    serde_json::from_slice(&body).map_err(|e| format!("manifest json: {e}"))
}

/// Fetch a registry blob (here: a manifest's config object) by digest. The
/// repo comes from [`registry_ref`] (already `validate_model_name`d) and the
/// digest is checked to be a bare `sha256:<hex>`, so nothing user-typed reaches
/// the URL unvalidated — the same bounded [`registry_get`] the manifest uses.
async fn fetch_registry_blob(at: &RegistryRef, digest: &str) -> Result<serde_json::Value, String> {
    let hex = digest
        .strip_prefix("sha256:")
        .filter(|h| !h.is_empty() && h.chars().all(|c| c.is_ascii_hexdigit()))
        .ok_or_else(|| "invalid config digest".to_string())?;
    let url = at.blob_url(hex);
    let body = registry_get(&url, &[])
        .await?
        .ok_or_else(|| "registry returned no config blob".to_string())?;
    serde_json::from_slice(&body).map_err(|e| format!("config json: {e}"))
}

/// A registry tag's headline facts, shown in the browse-registry list before a
/// pull so a model's fit can be judged in advance: its download size, its
/// parameter count and quantization, and whether it is a cloud model.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct RegistryDetails {
    /// Total local download size in bytes. `0` for a cloud model, whose weights
    /// live on Ollama's servers (its manifest carries no layers).
    pub size_bytes: u64,
    /// Parameter count as the registry states it, e.g. "8B", "756B". `None` when
    /// the config blob does not name one.
    pub params: Option<String>,
    /// Quantization / file type, e.g. "Q4_K_M". `None`/empty on cloud models.
    pub quant: Option<String>,
    /// True when the model runs remotely (no local weights to download).
    pub cloud: bool,
}

/// Size + parameter count + quantization for one installable tag, read from the
/// registry manifest (layer sizes) and its config blob (`model_type`/`file_type`).
/// This is what lets the browse list show the parameters and size of a model
/// that carries no size badge on the search card — including a cloud model,
/// whose parameter count (e.g. 756B) is the real "will it fit" answer even
/// though it has nothing to download. Two small HTTP reads, fetched lazily.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_registry_details(model: String) -> Result<RegistryDetails, String> {
    let at = registry_ref(&model)?;
    let manifest = fetch_registry_manifest(&model).await?;

    // Only the layer bytes are the download; the config blob is a few hundred
    // bytes of metadata, and for a cloud model it is the *only* object — so
    // summing it in would report ~290 B as the "size" of a 756B model.
    let size_bytes: u64 = manifest["layers"]
        .as_array()
        .map(|arr| arr.iter().filter_map(|l| l["size"].as_u64()).sum())
        .unwrap_or(0);
    let cloud = manifest["layers"]
        .as_array()
        .map(|a| a.is_empty())
        .unwrap_or(false);

    let (mut params, mut quant) = (None, None);
    if let Some(digest) = manifest["config"]["digest"].as_str() {
        if let Ok(cfg) = fetch_registry_blob(&at, digest).await {
            params = cfg["model_type"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            // Hugging Face writes `unknown` here: the tag is the quantization.
            quant = cfg["file_type"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("unknown"))
                .map(String::from);
        }
    }
    if quant.is_none() && at.hugging_face() && at.tag != "latest" {
        quant = Some(at.tag.to_ascii_uppercase());
    }

    Ok(RegistryDetails {
        size_bytes,
        params,
        quant,
        cloud,
    })
}

// ── Live registry browse (ollama.com/search) ─────────────────────────────────
//
// Ollama exposes no JSON catalog API, only its server-rendered search page. It
// used to carry `x-test-*` hooks, but a 2026 redesign dropped them, so we key
// off the one anchor every result card has: its title links to the model page,
// `/library/<name>` for an official model or `/<user>/<name>` for a community
// one, as `<a href="/…" class="group …">`. We fetch it with [`registry_get`]
// (as `fetch_registry_manifest` does) and parse that. Filtering and ordering
// are ollama.com's own (`c=` capabilities, all of them; `s=` download size;
// `o=` sort), so every page arrives already filtered and in order and the
// frontend can lazy-load page after page. Later pages are served only to an
// htmx request (`HX-Request: true`); without that header every `page=N` is
// page 1 again.

/// One model row parsed from an ollama.com/search results page.
#[derive(serde::Serialize, Clone, PartialEq, Debug)]
pub struct RegistryModel {
    /// The pullable name: `gemma4` for an official model, `<user>/<name>` for a
    /// community one.
    pub name: String,
    /// A community upload (`<user>/<name>`), not one of Ollama's library models.
    pub community: bool,
    pub description: String,
    /// Capability badges: e.g. "tools", "vision", "thinking", "embedding", "audio".
    pub capabilities: Vec<String>,
    /// Parameter-size tags e.g. ["8b", "70b"] (also "e2b" for Gemma-3n variants).
    pub sizes: Vec<String>,
    /// Human pull count as shown, e.g. "65.8K".
    pub pulls: String,
    /// Relative update label, e.g. "1 week ago".
    pub updated: String,
    /// A Hugging Face GGUF repo (`hf.co/<user>/<repo>`, [`hf`]), whose `sizes`
    /// are its quantization tags.
    pub hugging_face: bool,
    /// Parameter count when the search already says it ("7.6B"): Hugging Face
    /// only. An Ollama row's sizes are its parameter counts.
    pub params: Option<String>,
    /// A gated Hugging Face repo: Ollama's key must be added to the user's
    /// account before it pulls.
    pub gated: bool,
}

/// One page of ollama.com/search results.
#[derive(serde::Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RegistrySearchPage {
    pub models: Vec<RegistryModel>,
    /// The page ends in the "load the next page" placeholder: there is more.
    pub has_more: bool,
}

/// Percent-encode a search query for safe inclusion in the URL's query string.
/// Keeps RFC-3986 unreserved characters; everything else becomes %XX.
fn percent_encode_query(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push('%');
            out.push_str(&format!("{b:02X}"));
        }
    }
    out
}

/// Minimal HTML-entity unescape for the text fragments we extract (names,
/// descriptions): the named entities Ollama's templates emit and every numeric
/// one (`&#43;`, `&#x27;`). One pass, so `&amp;lt;` stays `&lt;`.
fn html_unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        let decoded = rest.find(';').filter(|&semi| semi <= 10).and_then(|semi| {
            let entity = &rest[1..semi];
            let c = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => {
                    let code = match entity.strip_prefix("#x").or_else(|| entity.strip_prefix("#X")) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok(),
                        None => entity.strip_prefix('#').and_then(|dec| dec.parse().ok()),
                    };
                    code.and_then(char::from_u32)
                }
            };
            c.map(|c| (c, semi))
        });
        match decoded {
            Some((c, semi)) => {
                out.push(c);
                rest = &rest[semi + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Text content right after an attribute marker: find `marker`, then the next
/// '>', then return text up to the following '<' (unescaped, trimmed).
fn tag_text_after(card: &str, marker: &str) -> Option<String> {
    let i = card.find(marker)?;
    let rest = &card[i + marker.len()..];
    let gt = rest.find('>')?;
    let after = &rest[gt + 1..];
    let lt = after.find('<')?;
    Some(html_unescape(after[..lt].trim()))
}

/// The capability/size badge texts within a single card. Each badge is a
/// `<span class="… rounded-md bg-… ">text</span>`; the exact Tailwind colour
/// (indigo/cyan for a capability, a blue for a size) is churn we don't lean on —
/// the text is partitioned by shape instead (`looks_like_size`).
fn badge_texts(card: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(i) = card[pos..].find("rounded-md bg-") {
        let start = pos + i;
        let Some(gt) = card[start..].find('>') else {
            break;
        };
        let after = start + gt + 1;
        let Some(lt) = card[after..].find('<') else {
            break;
        };
        let text = html_unescape(card[after..after + lt].trim());
        if !text.is_empty() {
            out.push(text);
        }
        pos = after + lt;
    }
    out
}

/// Whether a badge is a parameter-size tag (`8b`, `1.8b`, `405b`, `e2b`, `335m`)
/// rather than a capability word (`tools`, `vision`, `thinking`, `embedding`).
/// Classifying by shape keeps a *new* capability from being mistaken for a size.
fn looks_like_size(badge: &str) -> bool {
    let t = badge.to_ascii_lowercase();
    // Gemma-3n variants are "e2b"/"e4b"; every other size is plain digits.
    let core = t.strip_prefix('e').unwrap_or(&t);
    let Some(num) = core.strip_suffix('b').or_else(|| core.strip_suffix('m')) else {
        return false;
    };
    !num.is_empty() && num.chars().all(|c| c.is_ascii_digit() || c == '.')
}

/// Text of the value `<span>` immediately *before* a label — the "65.8K" in
/// `<span>65.8K</span> <span>…Pulls</span>`.
fn value_before_label(card: &str, label: &str) -> Option<String> {
    let li = card.find(label)?;
    let before = &card[..li];
    let close = before.rfind("</span>")?;
    let gt = before[..close].rfind('>')?;
    Some(html_unescape(before[gt + 1..close].trim()))
}

/// Text of the value `<span>` immediately *after* a label — the "1 week ago" in
/// `<span>Updated…</span> <span>1 week ago</span>`.
fn value_after_label(card: &str, label: &str) -> Option<String> {
    let li = card.find(label)?;
    let after = &card[li + label.len()..];
    let close = after.find("</span>")?;
    let rest = &after[close + "</span>".len()..];
    let gt = rest.find('>')?;
    let lt = rest[gt + 1..].find('<')?;
    Some(html_unescape(rest[gt + 1..gt + 1 + lt].trim()))
}

/// The pull count of a card. The current page carries it as
/// `<span title="27,871,499 downloads"><svg…/><span >27.9M</span></span>`; the
/// layout before it as `<span >65.8K</span><span>&nbsp;Pulls</span>`.
fn card_pulls(card: &str) -> Option<String> {
    let marker = ["downloads\"", "download\""]
        .into_iter()
        .find_map(|m| card.find(m).map(|i| i + m.len()));
    match marker {
        Some(i) => {
            let rest = &card[i..];
            let close = rest.find("</span>")?;
            let gt = rest[..close].rfind('>')?;
            Some(html_unescape(rest[gt + 1..close].trim()))
        }
        None => value_before_label(card, "Pulls"),
    }
}

/// The update label of a card, in the long form the frontend sorts by
/// ("1 week ago"). The current page shows a short one (`1w`, `2mo`) inside
/// `<span title="Updated October 12, 2026">`; the layout before it the long form
/// after an `Updated` label.
fn card_updated(card: &str) -> Option<String> {
    match tag_text_after(card, "title=\"Updated ") {
        Some(short) => Some(long_age_label(&short)),
        None => value_after_label(card, "Updated"),
    }
}

/// `1w` → "1 week ago", `2mo` → "2 months ago"; anything else unchanged.
fn long_age_label(short: &str) -> String {
    let digits = short.chars().take_while(|c| c.is_ascii_digit()).count();
    let (num, unit) = short.split_at(digits);
    let unit = match unit.trim() {
        "s" => "second",
        "m" | "min" => "minute",
        "h" => "hour",
        "d" => "day",
        "w" => "week",
        "mo" => "month",
        "y" => "year",
        _ => return short.to_string(),
    };
    match num.parse::<u32>() {
        Ok(1) => format!("1 {unit} ago"),
        Ok(n) => format!("{n} {unit}s ago"),
        Err(_) => short.to_string(),
    }
}

/// The model path a result card's title links to — `library/gemma4`,
/// `someone/gemma4-coder` — taken from `<a href="/<path>" class="group …">`.
/// Only a two-part path counts: a link to one of the page's own pages
/// (`/search`, `/pricing`) is not a model.
fn card_path(chunk: &str) -> Option<&str> {
    let end = chunk.find('"')?;
    let path = &chunk[..end];
    let rest = chunk[end + 1..].trim_start();
    if !rest.starts_with("class=\"group") {
        return None;
    }
    let (owner, name) = path.split_once('/')?;
    let part_ok = |p: &str| {
        !p.is_empty()
            && p != "."
            && p != ".."
            && p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    (part_ok(owner) && part_ok(name)).then_some(path)
}

/// Parse an ollama.com/search page (or the htmx fragment a later page is) into
/// model rows. Pure + tested. A card is a list item, cut at its `</li>` so no
/// card takes in the badges of the cards after it, whose first link is a
/// [`card_path`] anchor.
fn parse_search_html(html: &str) -> RegistrySearchPage {
    let models = html
        .split("<li")
        .skip(1)
        .filter_map(|item| {
            let card = item.split("</li>").next().unwrap_or(item);
            let (_, anchor) = card.split_once("<a href=\"/")?;
            let path = card_path(anchor)?;
            let (name, community) = match path.strip_prefix("library/") {
                Some(official) => (official.to_string(), false),
                None => (path.to_string(), true),
            };
            // The description is the card's first <p> (the `max-w-lg` one in
            // the layout before the current one).
            let description = tag_text_after(card, "class=\"max-w-lg")
                .or_else(|| tag_text_after(card, "<p "))
                .unwrap_or_default();
            let (sizes, capabilities): (Vec<String>, Vec<String>) = badge_texts(card)
                .into_iter()
                .partition(|b| looks_like_size(b));
            Some(RegistryModel {
                name,
                community,
                description,
                capabilities,
                sizes,
                pulls: card_pulls(card).unwrap_or_default(),
                updated: card_updated(card).unwrap_or_default(),
                hugging_face: false,
                params: None,
                gated: false,
            })
        })
        .collect();
    RegistrySearchPage {
        models,
        has_more: html.contains("hx-get=\"/search?page="),
    }
}

/// The ollama.com/search URL for one page. Only values ollama.com offers pass
/// through, so nothing else reaches the query string: `capabilities` are its
/// `c=` filters (a model must have all of them; `local`/`cloud` say where it
/// runs), `size` its download-size cap (`s=`), `sort` its order (`o=`).
fn search_url(query: &str, capabilities: &[String], size: &str, sort: &str, page: u32) -> String {
    const CAPS: [&str; 7] = ["tools", "vision", "thinking", "embedding", "audio", "local", "cloud"];
    const SIZES: [&str; 5] = ["8", "16", "32", "64", "over64"];
    const SORTS: [&str; 2] = ["newest", "name"];
    let mut url = format!(
        "https://ollama.com/search?q={}&page={}",
        percent_encode_query(query.trim()),
        page.max(1)
    );
    for cap in CAPS.iter().filter(|c| capabilities.iter().any(|w| w == *c)) {
        url.push_str(&format!("&c={cap}"));
    }
    if SIZES.contains(&size) {
        url.push_str(&format!("&s={size}"));
    }
    if SORTS.contains(&sort) {
        url.push_str(&format!("&o={sort}"));
    }
    url
}

/// Browse the full Ollama registry via its search page, one page (~20 rows) at
/// a time so the frontend can lazy-load. See [`search_url`] for the filters;
/// `page` is 1-based.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn search_ollama_registry(
    query: String,
    capabilities: Vec<String>,
    size: String,
    sort: String,
    page: u32,
) -> Result<RegistrySearchPage, String> {
    let url = search_url(&query, &capabilities, &size, &sort, page);
    let body = registry_get(&url, &[("hx-request", "true")])
        .await?
        .ok_or_else(|| "ollama.com search request failed".to_string())?;
    Ok(parse_search_html(&String::from_utf8_lossy(&body)))
}

/// Three-state health of the local Ollama server for the header status lamp:
/// - `"stopped"` — server unreachable (lamp red),
/// - `"idle"` — server up but no model loaded in memory (lamp yellow),
/// - `"loaded"` — at least one model currently loaded in memory (lamp green).
///
/// One round trip: `/api/ps` lists the models resident in memory, and a
/// successful response also proves the server is reachable, so it doubles as
/// the running check.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_status() -> &'static str {
    app_core::rt::blocking("status", status_lamp).await.unwrap_or("stopped")
}

/// The blocking body of [`ollama_status`].
fn status_lamp() -> &'static str {
    match ollama_status_read("/api/ps") {
        Err(_) => "stopped",
        Ok(body) => {
            let loaded = serde_json::from_str::<serde_json::Value>(&body)
                .ok()
                .and_then(|v| v["models"].as_array().map(|a| !a.is_empty()))
                .unwrap_or(false);
            if loaded {
                "loaded"
            } else {
                "idle"
            }
        }
    }
}

/// Total VRAM (bytes) currently in use across all models resident in Ollama's
/// memory, summed from `/api/ps`'s `size_vram`. Returns `0` when the server is
/// unreachable or no model is loaded on the GPU, so callers can treat it as a
/// plain "GPU bytes in use" gauge that degrades to zero rather than erroring.
pub fn total_vram_in_use() -> u64 {
    ollama_status_read("/api/ps")
        .ok()
        .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
        .and_then(|v| v["models"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .map(|m| m["size_vram"].as_u64().unwrap_or(0))
        .sum()
}

// ── Is Ollama actually using the GPU? ─────────────────────────────────────
//
// Ollama ≥0.32 **drops integrated GPUs by default**, logging "dropping
// integrated GPU; to enable, set OLLAMA_IGPU_ENABLE=1" and then reporting `cpu`
// as its only inference device. On a machine whose sole GPU is the APU that
// turns every model into a CPU model on the next update, and the only trace in
// the API is a `size_vram` of 0 — which is *also* what a model too large to fit
// looks like. So the diagnosis is never one fact: it is a resident model with
// nothing on the GPU, **and** a GPU that exists, **and** every GPU here being
// integrated, **and** a server old enough to still offer the flag. Reporting on
// less than all four would be the app blaming a setting for an ordinary
// out-of-VRAM, which is worse than saying nothing.

/// The environment variable that turns integrated GPUs back on.
const IGPU_ENABLE_VAR: &str = "OLLAMA_IGPU_ENABLE";

/// Whether Ollama is answering on the CPU while this machine holds a GPU it
/// could be using — and, when the integrated-GPU gate explains it, how to lift
/// it.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaGpuStatus {
    /// This machine has at least one GPU Tabtivity can read (`gpustat`). The
    /// frontend gates the whole CPU/GPU choice on this: with no GPU there is no
    /// choice to offer.
    pub gpu_present: bool,
    /// Every GPU here is **integrated** — it maps its pool out of system RAM
    /// (`shared_total > 0`), which on a discrete card is 0. False when no GPU
    /// was found at all, so it can never stand in for `gpu_present`.
    pub integrated_only: bool,
    /// A model is resident and *none* of it is on the GPU. False when nothing
    /// is loaded: an empty server is not a CPU one, and saying so would put a
    /// warning on the menu of anyone who simply hasn't loaded a model yet.
    pub model_on_cpu: bool,
    /// The installed server understands [`IGPU_ENABLE_VAR`], read from its own
    /// `ollama serve --help`. Asked rather than inferred from a version number,
    /// which would be a guess about when the flag landed.
    pub igpu_flag_supported: bool,
    /// All four facts line up: this is the integrated-GPU gate, not an ordinary
    /// out-of-VRAM. The only field the UI should raise a notice on.
    pub igpu_dropped: bool,
    /// The server runs as a systemd unit, so the variable has to reach *that*
    /// unit — a shell export or a login-session variable would not be read.
    pub systemd_service: bool,
    /// The one-click fix, for `runInstallInTab`. Empty when we have nothing
    /// honest to offer (no supported flag, or a server Tabtivity itself spawns and
    /// already sets the variable for), in which case the UI states the variable
    /// rather than running something that would not help.
    pub fix_cmd: String,
    /// Which shell `fix_cmd` needs.
    pub shell_kind: String,
}

/// Ask the installed server whether it still has the integrated-GPU flag.
///
/// `ollama serve --help` prints its environment variables, so this is the
/// server's own answer rather than a version comparison — one small spawn, and
/// it stays right across an Ollama update mid-session, which is precisely the
/// situation this whole diagnosis exists for.
fn igpu_flag_supported() -> bool {
    let bin = crate::paths::resolve_offpath_binary("ollama")
        .map(std::ffi::OsString::from)
        .unwrap_or_else(|| "ollama".into());
    crate::paths::command_no_window(&bin)
        .args(["serve", "--help"])
        .output()
        .ok()
        .map(|o| {
            let text = format!(
                "{}{}",
                String::from_utf8_lossy(&o.stdout),
                String::from_utf8_lossy(&o.stderr)
            );
            text.contains(IGPU_ENABLE_VAR)
        })
        .unwrap_or(false)
}

/// The systemd drop-in that puts the variable on the *service*, plus the reload
/// and restart that make it take effect.
///
/// A drop-in rather than an edit of `ollama.service`: the unit file belongs to
/// the Ollama installer and is rewritten by the next update, while a drop-in is
/// additive, survives it, and is undone by deleting one file. It is handed to a
/// terminal for the user to run — it needs a root password, and a command that
/// reconfigures a system service is one they are entitled to read first.
#[cfg(target_os = "linux")]
fn igpu_fix_command(systemd: bool) -> (String, String) {
    if !systemd {
        // Tabtivity's own `ollama serve` already sets the variable (see
        // `ensure_ollama_running`), so there is nothing to install — restarting
        // the server is the whole fix, and that is not ours to do behind the
        // user's back while their models are resident.
        return (String::new(), String::new());
    }
    (
        format!(
            "sudo mkdir -p /etc/systemd/system/ollama.service.d && \
             printf '[Service]\\nEnvironment=\"{IGPU_ENABLE_VAR}=1\"\\n' | \
             sudo tee /etc/systemd/system/ollama.service.d/{dropin} && \
             {drop_old}sudo systemctl daemon-reload && sudo systemctl restart ollama",
            dropin = crate::brand::OLLAMA_IGPU_DROPIN,
            drop_old = crate::services::brand_migration::compat::ollama_dropin_cleanup(
                &crate::brand::PAIR,
                crate::brand::Name::OLLAMA_IGPU_DROPIN,
            ),
        ),
        "bash".to_string(),
    )
}

#[cfg(target_os = "macos")]
fn igpu_fix_command(_systemd: bool) -> (String, String) {
    // The macOS app reads its environment from launchd, so a shell export would
    // not reach it; it has to be restarted afterwards to pick the value up.
    (
        format!("launchctl setenv {IGPU_ENABLE_VAR} 1"),
        "bash".to_string(),
    )
}

#[cfg(target_os = "windows")]
fn igpu_fix_command(_systemd: bool) -> (String, String) {
    (
        format!("setx {IGPU_ENABLE_VAR} 1"),
        "powershell".to_string(),
    )
}

/// Whether the local Ollama runs as a systemd service (Linux only).
fn ollama_under_systemd() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("systemctl")
            .args(["is-active", "--quiet", "ollama"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Report whether Ollama is running its models on the GPU, and diagnose the
/// integrated-GPU gate when it isn't.
///
/// On demand only — it spawns processes (`systemctl`, `ollama serve --help`),
/// so it belongs to a menu opening, never to a poll.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_gpu_status() -> OllamaGpuStatus {
    app_core::rt::spawn_blocking(|| {
        let gpus = crate::gpustat::snapshot();
        let mut status = OllamaGpuStatus {
            gpu_present: !gpus.is_empty(),
            integrated_only: !gpus.is_empty() && gpus.iter().all(|g| g.shared_total > 0),
            ..Default::default()
        };

        // A resident model with no GPU bytes anywhere. `/api/ps` unreachable, or
        // an empty one, leaves this false — "nothing loaded" is not "on the CPU".
        let loaded = ollama_status_read("/api/ps")
            .ok()
            .and_then(|b| serde_json::from_str::<serde_json::Value>(&b).ok())
            .and_then(|v| v["models"].as_array().cloned())
            .unwrap_or_default();
        status.model_on_cpu = !loaded.is_empty()
            && loaded
                .iter()
                .all(|m| m["size_vram"].as_u64().unwrap_or(0) == 0);

        // Everything below costs a process spawn, so it is only paid once the
        // symptom is actually present.
        if !(status.model_on_cpu && status.integrated_only) {
            return status;
        }
        status.igpu_flag_supported = igpu_flag_supported();
        status.igpu_dropped = status.igpu_flag_supported;
        if status.igpu_dropped {
            status.systemd_service = ollama_under_systemd();
            let (cmd, shell) = igpu_fix_command(status.systemd_service);
            status.fix_cmd = cmd;
            status.shell_kind = shell;
        }
        status
    })
    .await
    .unwrap_or_default()
}

/// Whether a chosen models path can be embedded in the terminal command that
/// reconfigures the *service* (a systemd drop-in). A directory carrying a double
/// quote, a `%`, a backslash or a control character is refused rather than
/// escaped through three nested quoting layers (shell → `printf` → systemd
/// `Environment="…"`, where `%` is a specifier): such a path is not a real
/// Ollama models directory, so the honest answer is to withhold the drop-in and
/// leave the setting itself — which reaches a Tabtivity-spawned server through a
/// plain `Command::env`, with no shell — unaffected.
fn models_path_is_safe(path: &str) -> bool {
    !path.is_empty()
        && !path
            .chars()
            .any(|c| c.is_control() || matches!(c, '"' | '%' | '\\'))
}

/// The terminal command that points the **running service** at `path`, plus the
/// shell it needs. Empty when there is nothing to run — no service (a server
/// Tabtivity spawns already honours the setting via `ensure_ollama_running`), or a
/// path too exotic to embed (`models_path_is_safe`).
///
/// A systemd drop-in, mirroring `igpu_fix_command`: additive, survives the
/// installer rewriting `ollama.service`, undone by deleting one file, and handed
/// to a terminal because it needs a root password and reconfigures a system
/// service the user is entitled to read first. The service user is read from the
/// unit itself (`systemctl show -p User`) rather than assumed, so the new dir is
/// chowned to whoever `ollama.service` actually runs as; existing models are
/// **not** moved — the panel says so.
fn models_dir_service_command(path: &str, systemd: bool) -> (String, String) {
    if !systemd || !models_path_is_safe(path) {
        return (String::new(), String::new());
    }
    let q = crate::quote::posix(path);
    (
        format!(
            "svc_user=$(systemctl show -p User --value ollama); \
             svc_user=${{svc_user:-ollama}}; \
             sudo mkdir -p /etc/systemd/system/ollama.service.d && \
             printf '[Service]\\nEnvironment=\"OLLAMA_MODELS=%s\"\\n' {q} | \
             sudo tee /etc/systemd/system/ollama.service.d/{dropin} && \
             sudo mkdir -p {q} && sudo chown \"$svc_user\": {q} && \
             {drop_old}sudo systemctl daemon-reload && sudo systemctl restart ollama",
            dropin = crate::brand::OLLAMA_MODELS_DROPIN,
            drop_old = crate::services::brand_migration::compat::ollama_dropin_cleanup(
                &crate::brand::PAIR,
                crate::brand::Name::OLLAMA_MODELS_DROPIN,
            ),
        ),
        "bash".to_string(),
    )
}

/// What the Settings panel needs to render the "Model download location" row:
/// the default it stands in for, whether the running server is systemd-managed
/// (so the setting cannot reach it on its own), and the one-click command that
/// makes it.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaModelsDirPlan {
    /// Ollama's own default (`~/.ollama/models`), for the field's placeholder.
    pub default_dir: String,
    /// The local Ollama runs as a systemd unit; the drop-in below is the only way
    /// a chosen location reaches it.
    pub systemd_service: bool,
    /// The "apply to the running service" command, for `runInstallInTab`. Empty
    /// when there is nothing to run — see [`models_dir_service_command`].
    pub service_cmd: String,
    /// Which shell `service_cmd` needs.
    pub shell_kind: String,
}

/// Describe how a chosen models directory would be applied. `path` is the
/// setting as it stands (or as the user just picked); an empty/absent one yields
/// no service command, since there is nothing to point anywhere.
///
/// On demand only — it spawns `systemctl` to learn whether the server is a unit,
/// so it belongs to the Settings panel opening, never to a poll.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_models_dir_plan(path: Option<String>) -> OllamaModelsDirPlan {
    app_core::rt::spawn_blocking(move || {
        let default_dir = crate::paths::home_dir()
            .join(".ollama")
            .join("models")
            .to_string_lossy()
            .into_owned();
        let systemd = ollama_under_systemd();
        let chosen = path.map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
        let (service_cmd, shell_kind) = chosen
            .as_deref()
            .map(|p| models_dir_service_command(p, systemd))
            .unwrap_or_default();
        OllamaModelsDirPlan {
            default_dir,
            systemd_service: systemd,
            service_cmd,
            shell_kind,
        }
    })
    .await
    .unwrap_or_default()
}

fn ollama_listening() -> bool {
    let Ok(addr) = ollama_addr() else {
        // A misconfigured endpoint is not a server that is down: say "not
        // listening" and let the caller's own resolve surface the reason.
        return false;
    };
    // `connect_timeout` needs a resolved `SocketAddr`, so a hostname is resolved
    // here — unlike the loopback judgement, which is about the literal.
    use std::net::ToSocketAddrs;
    addr.to_socket_addrs()
        .map(|mut it| {
            it.any(|sa| TcpStream::connect_timeout(&sa, Duration::from_millis(200)).is_ok())
        })
        .unwrap_or(false)
}

// ── What Tabtivity started, and therefore may stop ───────────────────────────

/// Whether the systemd unit is already active. Asked *before* `systemctl start`
/// so ownership is recorded only when this run genuinely brought the unit up: a
/// unit that was active but not answering at the address we were waiting on (a
/// half-started service, a unit bound elsewhere) is the machine's, not ours.
#[cfg(target_os = "linux")]
fn systemd_ollama_active() -> bool {
    std::process::Command::new("systemctl")
        .args(["is-active", "--quiet", "ollama"])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Ensure the Ollama server is running, starting it in the background if not.
/// Prefers the system service (`systemctl start ollama`) so that all models
/// installed by the system user are visible. Falls back to spawning
/// `ollama serve` with `OLLAMA_MODELS` pointing to the system models
/// directory when detected.
/// Waits up to 8 seconds for the server to become reachable.
///
/// Whatever it starts is recorded in [`OWNED_SERVER`] so that exactly that much
/// is torn down again at exit — see [`shutdown_owned_server`].
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ensure_ollama_running() -> Result<(), String> {
    // Waits for the server (and for a polkit prompt, if one is shown).
    app_core::rt::try_blocking("start", || ensure_running(true)).await
}

/// [`ensure_ollama_running`] for a start nobody is sitting at the desktop for
/// (the phone): the systemd step runs `systemctl --no-ask-password start`, so it
/// fails rather than popping a polkit dialog, and the owned `ollama serve`
/// fallback — torn down at exit like any other — takes over. Runs off the async
/// runtime: it can block for 16 s or more.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ensure_ollama_running_unattended() -> Result<(), String> {
    app_core::rt::try_blocking("start", || ensure_running(false)).await
}

/// The `systemctl` arguments that start the Ollama unit. Without
/// `ask_password`, `--no-ask-password` makes a start that needs authorization
/// fail instead of prompting. Pure + tested.
#[cfg(target_os = "linux")]
fn systemctl_start_args(ask_password: bool) -> &'static [&'static str] {
    if ask_password {
        &["start", "ollama"]
    } else {
        &["--no-ask-password", "start", "ollama"]
    }
}

/// Held across a whole [`ensure_running`]. Without it two starts that overlap
/// (the autoload store and a local tab at launch, or a phone Start racing a
/// desktop one) both see nothing listening and both spawn `ollama serve`; the
/// loser exits on the taken port, but its pid replaces the winner's in
/// [`OWNED_SERVER`], and the live server then outlives the quit. Serialized,
/// the second caller waits and finds the first one's server listening.
static START_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The core of [`ensure_ollama_running`] / [`ensure_ollama_running_unattended`].
/// `ask_password` only matters to the Linux systemd step.
fn ensure_running(ask_password: bool) -> Result<(), String> {
    #[cfg(not(target_os = "linux"))]
    let _ = ask_password;

    // Resolve first, so a misconfigured `ollama_host` reports *that* instead of
    // "started but did not become reachable" eight seconds later.
    let addr = ollama_addr()?;

    let _one_start = START_LOCK
        .lock_ok();

    if ollama_listening() {
        return owner_gate(&addr);
    }

    // A server on another machine is not ours to start, and starting a local one
    // would answer a question nobody asked — the caller would then talk to a
    // second server at an address it was not pointed at.
    if !addr_is_loopback(&addr) {
        return Err(format!(
            "No Ollama server is answering at {addr}. It is on another machine, \
             so {app} cannot start it — start it there.", app = crate::brand::DISPLAY
        ));
    }

    // Try the system service first (Linux only) — it runs as the ollama user and
    // sees all system-wide models (e.g. /usr/share/ollama/.ollama/models). Only
    // for the default address: the unit binds whatever *it* is configured with,
    // so starting it to satisfy a request for port 11500 would report success
    // for a server that is not the one being waited on.
    #[cfg(target_os = "linux")]
    if addr == DEFAULT_OLLAMA_ADDR {
        let was_active = systemd_ollama_active();
        let service_started = std::process::Command::new("systemctl")
            .args(systemctl_start_args(ask_password))
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if service_started {
            let deadline = Instant::now() + Duration::from_secs(8);
            if wait_for_ollama(deadline) {
                if !was_active {
                    record_owned_server(OwnedServer::SystemdUnit);
                }
                return owner_gate(&addr);
            }
        }
    }

    // Fall back to spawning a user process, but point it at the system models
    // directory if it exists so models installed via the system service are
    // visible. Resolve `ollama` to an absolute path: on Windows the winget/GUI
    // installer drops `ollama.exe` under %LOCALAPPDATA%\Programs\Ollama, which is
    // detected by `ollama_is_installed` but is not on this process's PATH.
    let ollama_bin = crate::paths::resolve_offpath_binary("ollama")
        .map(std::ffi::OsString::from)
        .unwrap_or_else(|| "ollama".into());
    let mut cmd = crate::paths::command_no_window(&ollama_bin);
    cmd.arg("serve")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    // The user's chosen download location wins over the system dir: they asked
    // for it explicitly, and this is the one server whose `OLLAMA_MODELS` Tabtivity
    // controls. Create it first — Ollama would otherwise fail its first pull
    // against a directory that does not exist. A systemd-managed server never
    // reaches this branch (it is started via the unit above), which is what the
    // Settings panel's "Apply to the service" drop-in is for.
    if let Some(dir) = configured_models_dir() {
        let _ = std::fs::create_dir_all(&dir);
        cmd.env("OLLAMA_MODELS", dir);
    } else if let Some(sys_models) = system_ollama_models_dir() {
        cmd.env("OLLAMA_MODELS", sys_models);
    }

    // Bind where we are about to look. Without this a non-default `ollama_host`
    // spawns a server on 11434, waits 8 s for the configured port, and reports a
    // timeout for a server that came up perfectly.
    if addr != DEFAULT_OLLAMA_ADDR {
        cmd.env("OLLAMA_HOST", &addr);
    }

    // Ollama ≥0.32 drops **integrated** GPUs unless this is set, and answers on
    // the CPU instead — which on a machine whose only GPU is the APU turns every
    // model that ran on the GPU yesterday into a CPU one after an update, with
    // nothing but a `size_vram: 0` to say so. A server *Tabtivity* starts is one we
    // are entitled to configure, so it opts in. An explicit value in the
    // environment is left alone: a user who set `0` meant it (an iGPU that is
    // genuinely slower than the CPU is a real machine, just not this one).
    if std::env::var_os(IGPU_ENABLE_VAR).is_none() {
        cmd.env(IGPU_ENABLE_VAR, "1");
    }

    // The same entitlement, for the context window: the user's choice, else
    // [`spawned_context_length`]. A value set in the environment is left alone.
    // Either way the window is remembered, so a local OpenCode tab can be told
    // it before its model is loaded (`local_drivers::opencode_loaded_models_config`).
    let mut spawned_context = std::env::var(CONTEXT_LENGTH_VAR).ok().and_then(|v| v.trim().parse::<u32>().ok());
    if std::env::var_os(CONTEXT_LENGTH_VAR).is_none() {
        if let Some(n) = configured_context(
            crate::services::ollama_client::configured_context_length(),
            max_vram_total(),
            ram_total(),
        ) {
            cmd.env(CONTEXT_LENGTH_VAR, n.to_string());
            spawned_context = Some(n);
        }
    }

    // And for how long a model stays loaded after its last request.
    if std::env::var_os(KEEP_ALIVE_VAR).is_none() {
        if let Some(value) = configured_keep_alive(crate::services::ollama_client::configured_keep_alive().as_deref()) {
            cmd.env(KEEP_ALIVE_VAR, value);
        }
    }

    // And for how compactly it stores context and the prompts it caches.
    if std::env::var_os(KV_CACHE_TYPE_VAR).is_none() {
        if let Some(value) =
            configured_kv_cache_type(crate::services::ollama_client::configured_kv_cache_type().as_deref())
        {
            cmd.env(KV_CACHE_TYPE_VAR, value);
            if std::env::var_os(FLASH_ATTENTION_VAR).is_none() {
                cmd.env(FLASH_ATTENTION_VAR, "1");
            }
        }
    }

    let pid = crate::paths::spawn_reaped(cmd)
        .map_err(|e| format!("failed to start ollama serve: {e}"))?;
    // Recorded before the wait, not after: a server that came up too slowly for
    // the 8 s deadline is still *ours* and still running, and forgetting it here
    // is precisely how one outlives the app.
    record_owned_server(OwnedServer::Process(pid));
    crate::services::ollama_client::record_spawned_context(spawned_context.filter(|n| *n > 0));

    let deadline = Instant::now() + Duration::from_secs(8);
    if wait_for_ollama(deadline) {
        // Ours may have lost the port to whoever held it first.
        return owner_gate(&addr);
    }

    Err("ollama serve started but did not become reachable within 8 s".to_string())
}

/// What stops an Ollama server this run did not start: the desktop app first,
/// which would otherwise bring its server straight back. Matched by exact
/// process name, so nothing but Ollama's own programs is touched.
#[cfg(target_os = "windows")]
const STOP_UNOWNED_SERVER: &[(&str, &[&str])] = &[
    ("taskkill", &["/F", "/IM", "ollama app.exe"]),
    ("taskkill", &["/F", "/T", "/IM", "ollama.exe"]),
];
#[cfg(target_os = "macos")]
const STOP_UNOWNED_SERVER: &[(&str, &[&str])] =
    &[("pkill", &["-x", "Ollama"]), ("pkill", &["-x", "ollama"])];
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const STOP_UNOWNED_SERVER: &[(&str, &[&str])] = &[("pkill", &["-x", "ollama"])];

/// Stop the local Ollama server and start it again, whoever started it. The one
/// place a server Tabtivity only *used* is stopped ([`OwnedServer`]): the user
/// pressed Restart and confirmed that it stops everything Ollama is doing.
///
/// Refusal: `ollama_remote` for a server on another machine. The bare code
/// `ollama_still_running` means it outlived the stop.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn restart_ollama_server() -> Result<(), String> {
    // Waits for the old server to go and the new one to answer.
    app_core::rt::try_blocking("restart", restart_server).await
}

fn restart_server() -> Result<(), String> {
    let addr = ollama_addr()?;
    if !addr_is_loopback(&addr) {
        return Err("ollama_remote".to_owned());
    }

    // The unit keeps its own environment, and whatever this run owned of it.
    #[cfg(target_os = "linux")]
    if addr == DEFAULT_OLLAMA_ADDR && ollama_under_systemd() {
        let restarted = std::process::Command::new("systemctl")
            .args(["restart", "ollama"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if restarted && wait_for_ollama(Instant::now() + Duration::from_secs(8)) {
            return owner_gate(&addr);
        }
        return Err("ollama serve restarted but did not become reachable within 8 s".to_string());
    }

    shutdown_owned_server();
    if ollama_listening() {
        for (bin, args) in STOP_UNOWNED_SERVER {
            let _ = crate::paths::command_no_window(bin)
                .args(*args)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }

    let deadline = Instant::now() + Duration::from_secs(10);
    while ollama_listening() {
        if Instant::now() >= deadline {
            return Err("ollama_still_running".to_owned());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    ensure_running(true)
}

/// The environment variable that sets a server's default context window.
const CONTEXT_LENGTH_VAR: &str = "OLLAMA_CONTEXT_LENGTH";

/// The context window a server Tabtivity spawns gets, or `None` to keep Ollama's
/// own default. Pure + tested.
///
/// Ollama's default follows VRAM alone: 4096 below 24 GiB, 32768 below 48 GiB,
/// 262144 above. OpenCode's system prompt and tools alone run to about 11 000
/// tokens, and the excess is cut with no error: the agent loses the user's
/// message and every tool result. Nothing on the OpenAI-compatible API can
/// raise it: `/v1` ignores `num_ctx`, and its next request reloads a model
/// warmed with a larger one back to the default. So it has to be the server's
/// default.
///
/// 32768 still runs out after a few file reads, so a machine with the memory
/// for it gets 65536 (Ollama's own advice for agents and coding tools). The
/// window is reserved at load for every model, and its cost per token differs
/// about tenfold between models, so 131072 stays a choice the user makes.
///
/// The memory counted is RAM plus dedicated VRAM: an iGPU's BIOS carve-out is
/// missing from the RAM the OS reports (a 32 GB laptop with 4 GB reserved shows
/// 28), and a discrete card's VRAM is memory a model and its window can use.
/// Apple silicon and an iGPU without a carve-out report no dedicated VRAM, so
/// their unified or shared pool is the RAM itself. That holds a large Mac,
/// which Ollama alone would give 262144, at 65536 on purpose: a window that
/// size can reserve tens of GB on a dense model.
fn spawned_context_length(vram_total: u64, ram_total: u64) -> Option<u32> {
    const GIB: u64 = 1024 * 1024 * 1024;
    const OLLAMA_LARGEST_DEFAULT_VRAM: u64 = 48 * GIB;
    // A machine sold as 32 GB reports a little less than 32 GiB.
    const ROOM_FOR_A_LARGER_WINDOW: u64 = 30 * GIB;
    if vram_total >= OLLAMA_LARGEST_DEFAULT_VRAM {
        return None;
    }
    let memory = ram_total.saturating_add(vram_total);
    Some(if memory >= ROOM_FOR_A_LARGER_WINDOW { 65_536 } else { 32_768 })
}

/// The smallest and largest context window a setting may ask for. Below the
/// floor no agent prompt fits; a value outside the range is treated as unset
/// rather than clamped, since it was never chosen in the UI.
const CONTEXT_LENGTH_RANGE: std::ops::RangeInclusive<u32> = 2_048..=1_048_576;

/// The context window a server Tabtivity spawns gets, from the user's setting
/// or else automatically. Pure + tested.
fn configured_context(setting: Option<u32>, vram_total: u64, ram_total: u64) -> Option<u32> {
    setting
        .filter(|n| CONTEXT_LENGTH_RANGE.contains(n))
        .or_else(|| spawned_context_length(vram_total, ram_total))
}

/// The largest GPU's VRAM, 0 without one.
fn max_vram_total() -> u64 {
    crate::gpustat::snapshot().iter().map(|g| g.vram_total).max().unwrap_or(0)
}

/// The machine's RAM, 0 where it cannot be read (the smaller window then).
fn ram_total() -> u64 {
    crate::sysstat::machine_load().mem_total_kib.saturating_mul(1024)
}

/// What the context field on the Local models page needs to say truthfully.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaContextPlan {
    /// `OLLAMA_CONTEXT_LENGTH` as this process sees it, which every server it
    /// starts inherits and the setting never overrides.
    pub env: Option<String>,
    /// What the automatic choice gives a spawned server; `None` keeps Ollama's
    /// own default (a GPU with 48 GiB or more already defaults higher).
    pub auto: Option<u32>,
    /// A systemd unit runs the server, keeping its own environment.
    pub systemd: bool,
}

/// The facts behind the context setting. On demand (a page opening), never a
/// poll: it may spawn `systemctl`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_context_plan() -> OllamaContextPlan {
    app_core::rt::spawn_blocking(|| OllamaContextPlan {
        env: std::env::var(CONTEXT_LENGTH_VAR).ok().filter(|v| !v.trim().is_empty()),
        auto: spawned_context_length(max_vram_total(), ram_total()),
        systemd: ollama_under_systemd(),
    })
    .await
    .unwrap_or_default()
}

/// The variable that sets how long a server keeps a model loaded after its
/// last request (Ollama's default: 5 minutes). A request can ask for its own,
/// but agents talk to Ollama through `/v1`, which cannot — so an idle local
/// OpenCode tab's model was gone after 5 minutes, and with it the prompt Ollama
/// had already read (`docs/done/cli_caching_plan.md` phase 5).
const KEEP_ALIVE_VAR: &str = "OLLAMA_KEEP_ALIVE";

/// The values the setting may hold; anything else (a hand edit) is unset.
const KEEP_ALIVE_CHOICES: &[&str] = &["30m", "1h", "-1"];

/// The setting as a value to hand Ollama, or `None` for its default. Pure +
/// tested: only the listed choices reach an environment or a drop-in.
fn configured_keep_alive(setting: Option<&str>) -> Option<&'static str> {
    let setting = setting?.trim();
    KEEP_ALIVE_CHOICES.iter().copied().find(|c| *c == setting)
}

/// The systemd drop-in that sets it on the service. Its own file, so it is
/// undone by deleting one file and never touches the models or iGPU ones.
const KEEP_ALIVE_DROPIN: &str = concat!(crate::app_slug!(), "-keep-alive.conf");

/// The terminal command that gives the **service** `value` (or, for `None`,
/// takes the drop-in back out), then restarts it — which unloads every model.
/// Empty when there is no service to configure.
fn keep_alive_service_command(value: Option<&str>, systemd: bool) -> String {
    let vars: Vec<(&str, &str)> = value
        .and_then(|v| configured_keep_alive(Some(v)))
        .map(|v| vec![(KEEP_ALIVE_VAR, v)])
        .unwrap_or_default();
    service_dropin_command(KEEP_ALIVE_DROPIN, &vars, systemd)
}

/// The terminal command that writes `vars` into the service's drop-in `dropin`
/// (or, with none, deletes that file), then reloads and restarts the service —
/// which unloads every model. Empty without a service. It runs in a root
/// shell, so every value must come from a fixed choice list. Pure + tested.
fn service_dropin_command(dropin: &str, vars: &[(&str, &str)], systemd: bool) -> String {
    if !systemd {
        return String::new();
    }
    let path = format!("/etc/systemd/system/ollama.service.d/{dropin}");
    let write = if vars.is_empty() {
        format!("sudo rm -f {path} && ")
    } else {
        let lines: String = vars.iter().map(|(k, v)| format!("Environment=\"{k}={v}\"\\n")).collect();
        format!("sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\\n{lines}' | sudo tee {path} && ")
    };
    format!("{write}sudo systemctl daemon-reload && sudo systemctl restart ollama")
}

/// `var` among the `Environment=` assignments `systemctl show` prints for the
/// service (space-separated `KEY=value` pairs). Pure + tested.
#[cfg(any(target_os = "linux", test))]
fn var_in_unit_env(env: &str, var: &str) -> Option<String> {
    env.split_whitespace()
        .find_map(|pair| pair.strip_prefix(var)?.strip_prefix('='))
        .map(str::to_string)
}

/// What a Local models page field backed by one of the server's environment
/// variables (keep-alive, KV cache type) needs to say truthfully.
#[derive(serde::Serialize, Clone, Default)]
pub struct OllamaServicePlan {
    /// The variable as this process sees it, which every server it starts
    /// inherits and the setting never overrides.
    pub env: Option<String>,
    /// A systemd unit runs the server, keeping its own environment.
    pub systemd: bool,
    /// The service's own value, from its unit and drop-ins; `None` is
    /// Ollama's default.
    pub service_value: Option<String>,
    /// The command that gives the service the picked value, for
    /// `runInstallInTab`; empty without a service.
    pub service_cmd: String,
    pub shell_kind: String,
}

/// The facts behind a setting carried by `var`, with `service_cmd` building
/// the drop-in command once it is known whether a service runs Ollama.
/// Blocking: it spawns `systemctl`.
fn service_env_plan(var: &str, service_cmd: impl FnOnce(bool) -> String) -> OllamaServicePlan {
    let systemd = ollama_under_systemd();
    #[cfg(target_os = "linux")]
    let service_value = if systemd {
        std::process::Command::new("systemctl")
            .args(["show", "-p", "Environment", "--value", "ollama"])
            .stderr(std::process::Stdio::null())
            .output()
            .ok()
            .and_then(|out| var_in_unit_env(&String::from_utf8_lossy(&out.stdout), var))
    } else {
        None
    };
    #[cfg(not(target_os = "linux"))]
    let service_value = None;
    let service_cmd = service_cmd(systemd);
    OllamaServicePlan {
        env: std::env::var(var).ok().filter(|v| !v.trim().is_empty()),
        systemd,
        service_value,
        shell_kind: if service_cmd.is_empty() { String::new() } else { "bash".to_string() },
        service_cmd,
    }
}

/// The facts behind the keep-alive setting, for `value` (the setting as it
/// stands or as just picked). On demand (a page opening, a pick), never a
/// poll: it spawns `systemctl`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_keep_alive_plan(value: Option<String>) -> OllamaServicePlan {
    app_core::rt::spawn_blocking(move || {
        service_env_plan(KEEP_ALIVE_VAR, |systemd| keep_alive_service_command(value.as_deref(), systemd))
    })
    .await
    .unwrap_or_default()
}

// ── KV cache type ─────────────────────────────────────────────────────────────

/// How Ollama stores a loaded model's context, and with it each prompt
/// llama-server saves to its RAM prompt cache between conversations (`f16`
/// unless set). That cache is capped at 8 GiB, and on qwen3-coder:30b a 40k-token
/// conversation is ~3.6 GiB at f16, so only two fit: measured 2026-11-25, two
/// forks of one Claude Code tab plus a third conversation kept evicting each
/// other, and every switch re-read 12k–23k tokens for minutes. `q8_0` halves
/// every saved prompt and the loaded context (`q4_0` quarters them, with a
/// larger quality cost).
const KV_CACHE_TYPE_VAR: &str = "OLLAMA_KV_CACHE_TYPE";

/// Ollama applies a quantized cache type only with flash attention on (its FAQ),
/// so a choice sets both.
const FLASH_ATTENTION_VAR: &str = "OLLAMA_FLASH_ATTENTION";

/// The values the setting may hold; anything else (a hand edit) is unset.
const KV_CACHE_CHOICES: &[&str] = &["q8_0", "q4_0"];

/// The setting as a value to hand Ollama, or `None` for its default. Pure +
/// tested: only the listed choices reach an environment or a drop-in.
fn configured_kv_cache_type(setting: Option<&str>) -> Option<&'static str> {
    let setting = setting?.trim();
    KV_CACHE_CHOICES.iter().copied().find(|c| *c == setting)
}

/// The KV cache type's own drop-in, beside the keep-alive one.
const KV_CACHE_DROPIN: &str = concat!(crate::app_slug!(), "-kv-cache.conf");

/// The terminal command that gives the **service** the cache type `value` with
/// flash attention (or, for `None`, takes the drop-in back out), then restarts
/// it. Empty when there is no service to configure.
fn kv_cache_service_command(value: Option<&str>, systemd: bool) -> String {
    let vars: Vec<(&str, &str)> = value
        .and_then(|v| configured_kv_cache_type(Some(v)))
        .map(|v| vec![(KV_CACHE_TYPE_VAR, v), (FLASH_ATTENTION_VAR, "1")])
        .unwrap_or_default();
    service_dropin_command(KV_CACHE_DROPIN, &vars, systemd)
}

/// The facts behind the KV cache setting, for `value` (the setting as it
/// stands or as just picked). On demand, never a poll: it spawns `systemctl`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_kv_cache_plan(value: Option<String>) -> OllamaServicePlan {
    app_core::rt::spawn_blocking(move || {
        service_env_plan(KV_CACHE_TYPE_VAR, |systemd| kv_cache_service_command(value.as_deref(), systemd))
    })
    .await
    .unwrap_or_default()
}

/// Whether an already-resolved `host:port` points at this machine. Takes the
/// output of [`resolve_ollama_addr`], so the host half is whatever survived its
/// checks — including a bracketed IPv6 literal.
fn addr_is_loopback(addr: &str) -> bool {
    split_host_port(addr).is_some_and(|(host, _)| host_is_loopback(host))
}

/// `"local"` or `"remote"` for an already-resolved address. Pure + tested.
fn server_kind(addr: &str) -> &'static str {
    if addr_is_loopback(addr) {
        "local"
    } else {
        "remote"
    }
}

/// Whether the configured Ollama server is on this machine (`"local"`) or
/// another (`"remote"`); a bad `ollama_host` is the `Err`. Lets the phone
/// bridge tell a stopped local server (startable) from one it can do nothing
/// about, without re-implementing [`resolve_ollama_addr`].
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_server_kind() -> Result<&'static str, String> {
    Ok(server_kind(&ollama_addr()?))
}

fn wait_for_ollama(deadline: Instant) -> bool {
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(300));
        if ollama_listening() {
            return true;
        }
    }
    false
}

/// Returns the path to the system-wide Ollama models directory if it exists
/// and contains at least one model manifest.
fn system_ollama_models_dir() -> Option<std::path::PathBuf> {
    #[cfg(target_os = "linux")]
    {
        for path in [
            "/usr/share/ollama/.ollama/models",
            "/var/lib/ollama/.ollama/models",
            "/var/lib/ollama/models",
        ] {
            let p = std::path::Path::new(path);
            if p.join("manifests").exists() {
                return Some(p.to_owned());
            }
        }
    }
    None
}


// ── Local code/text autocomplete (TODO Group M #45) ──────────────────────────
//
// Opt-in completion uses the configured, policy-checked Ollama endpoint, with
// no cloud fallback. Native insert-capable models use /api/generate; chat models
// use a dedicated system role. Both streams are cancellable at the socket.

/// System message that turns a general instruct/chat model into a fill-in-the-
/// middle completion engine: it must INSERT between BEFORE and AFTER (not author a
/// fresh reply). How *much* to insert is left to the per-request TASK hint (see
/// [`CompletionMode`]) so the same engine serves sentence, block, and whole-scope
/// completions. Verified against llama3.2:3b. Pure + sent as the chat `system` role.
const COMPLETION_SYSTEM: &str = "You are a fill-in-the-middle autocomplete engine inside a code/text \
editor. You receive the text BEFORE the cursor and the text AFTER the cursor. Output ONLY the raw text \
to INSERT at the cursor so that BEFORE + your insertion + AFTER reads as one correct, natural, continuous \
piece of text. Continue directly from the end of BEFORE and join smoothly into the start of AFTER. Insert \
exactly what the TASK asks for and no more. Never repeat, rewrite, or quote any text from BEFORE or AFTER. \
Keep the natural language of the surrounding document; never translate it. \
No preamble, no quotes, no code fences, no explanations, no labels.";

/// How much of a completion to generate (#45 modes). Chosen per file type in
/// settings and cycled live with Shift+Tab while a suggestion is showing. Drives
/// both the TASK hint in [`completion_prompt`] and the `num_predict` output cap.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum CompletionMode {
    /// Finish the current word/sentence/line only (default; least intrusive).
    Sentence,
    /// Finish the current code block / paragraph (may span several lines).
    Block,
    /// Complete the whole enclosing function or scope.
    Scope,
}

impl CompletionMode {
    /// Parse the frontend's mode string; anything unknown/absent falls back to the
    /// conservative `Sentence` mode.
    fn parse(s: &str) -> Self {
        match s {
            "block" => Self::Block,
            "scope" => Self::Scope,
            _ => Self::Sentence,
        }
    }

    /// Output cap (tokens). Larger modes need more room, but each stays bounded so
    /// a local model can't run away generating the rest of the file.
    fn num_predict(self) -> u32 {
        match self {
            Self::Sentence => 128,
            Self::Block => 256,
            Self::Scope => 512,
        }
    }
}

/// True when the cursor sits in the middle of a sentence — i.e. the last
/// non-space/tab character of `prefix` is a word/comma rather than a sentence
/// terminator, a newline, or the start of the document. Used to bias the model
/// toward finishing the current sentence first. Pure + tested.
fn is_mid_sentence(prefix: &str) -> bool {
    match prefix.trim_end_matches([' ', '\t']).chars().last() {
        None => false,
        Some(c) => !matches!(c, '.' | '!' | '?' | ':' | ';' | '\n'),
    }
}

/// Natural-language text: sentence stops, and on the chat prompt (a model
/// without `insert`) the keep-the-language-and-markup instruction.
fn is_completion_prose(language: &str) -> bool {
    matches!(language.to_ascii_lowercase().as_str(), "" | "text" | "plain" | "txt" | "markdown" | "md" | "mdx" | "tex" | "latex" | "rst")
}

/// Byte boundary of the first line/sentence end. Wait for lookahead after a
/// period so a decimal split across stream chunks is not cut in half.
fn completion_stop(text: &str, prose: bool, done: bool) -> Option<usize> {
    for (at, ch) in text.char_indices() {
        if ch == '\n' || ch == '\r' { return Some(at); }
        if prose && matches!(ch, '.' | '!' | '?' | '。' | '！' | '？') {
            let end = at + ch.len_utf8();
            let next = text[end..].chars().next();
            if matches!(ch, '。' | '！' | '？')
                || next.is_some_and(char::is_whitespace)
                || (done && next.is_none())
            {
                return Some(end);
            }
        }
    }
    None
}

/// Line-comment tokens used to recognise code-intent comments. Prose headings
/// are not comments; unknown code languages use the two most common tokens.
fn line_comment_tokens(language: &str) -> &'static [&'static str] {
    match language.to_ascii_lowercase().as_str() {
        "rust" | "c" | "cpp" | "c++" | "h" | "hpp" | "java" | "javascript" | "js" | "jsx"
        | "typescript" | "ts" | "tsx" | "go" | "swift" | "kotlin" | "kt" | "scala" | "dart"
        | "php" | "csharp" | "cs" | "c#" | "objc" | "objectivec" | "groovy" | "rust-objc" => {
            &["//"]
        }
        "python" | "py" | "ruby" | "rb" | "bash" | "sh" | "shell" | "zsh" | "perl" | "pl" | "r"
        | "yaml" | "yml" | "toml" | "makefile" | "make" | "dockerfile" | "elixir" | "ex"
        | "nix" => &["#"],
        "sql" | "lua" | "haskell" | "hs" | "ada" | "elm" => &["--"],
        "lisp" | "clojure" | "clj" | "scheme" | "racket" | "asm" => &[";"],
        "tex" | "latex" | "matlab" | "erlang" | "erl" => &["%"],
        // Prose / unknown-empty: do not treat any line as a code-intent comment.
        "" | "markdown" | "md" | "mdx" | "text" | "plain" | "txt" | "rst" | "html" | "xml"
        | "css" => &[],
        // Some other named code-ish language we don't have a table entry for.
        _ => &["//", "#"],
    }
}

/// If `line` is a single comment line, return its human-readable body (comment
/// token, any repeated token chars like `///`/`##`, surrounding `/* */`, and
/// whitespace stripped); otherwise `None`. Pure + tested.
fn strip_comment_line(line: &str, tokens: &[&str]) -> Option<String> {
    let t = line.trim();
    // Single-line block comment `/* … */` (C-family only).
    if tokens.contains(&"//") && t.starts_with("/*") {
        let body = t.trim_start_matches("/*").trim_end_matches("*/").trim();
        return Some(body.to_string());
    }
    for tok in tokens {
        if let Some(rest) = t.strip_prefix(tok) {
            // Drop extra repeats of the token's first char (`///`, `##`, `--!`).
            let lead = tok.chars().next().unwrap_or(' ');
            return Some(rest.trim_start_matches(lead).trim().to_string());
        }
    }
    None
}

/// Detect an "intent comment" sitting immediately before the caret and return its
/// combined text, so [`completion_prompt`] can switch from continuing prose to
/// *implementing the comment as code*. Fires when the caret is on a fresh (blank or
/// indent-only) line directly below a run of comment lines, or at the end of a
/// comment line itself; consecutive comment lines above are merged into one
/// instruction. Returns `None` for non-code languages, when there is no comment, or
/// when the text doesn't read like an instruction (needs ≥2 words and ≥3 letters,
/// so a lone `//` or a `// ----` divider never triggers). Pure + tested.
fn trailing_comment_intent(prefix: &str, language: &str) -> Option<String> {
    let tokens = line_comment_tokens(language);
    if is_completion_prose(language) || tokens.is_empty() {
        return None;
    }
    let lines: Vec<&str> = prefix.split('\n').collect();
    let n = lines.len();
    if n == 0 {
        return None;
    }
    // Index of the last comment line of the block to read.
    let last = if lines[n - 1].trim().is_empty() {
        // Caret on its own fresh line: the comment block is just above it.
        if n < 2 {
            return None;
        }
        n - 2
    } else if strip_comment_line(lines[n - 1], tokens).is_some() {
        // Caret at the end of a comment line itself.
        n - 1
    } else {
        return None;
    };
    // Walk up the consecutive run of comment lines ending at `last`.
    let mut texts = Vec::new();
    let mut i = last as isize;
    while i >= 0 {
        match strip_comment_line(lines[i as usize], tokens) {
            Some(t) => texts.push(t),
            None => break,
        }
        i -= 1;
    }
    texts.reverse();
    let intent = texts
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let letters = intent.chars().filter(|c| c.is_alphabetic()).count();
    if letters >= 3 && intent.split_whitespace().count() >= 2 {
        Some(intent)
    } else {
        None
    }
}

/// A reference file the user attached to inform a completion (#45 context files).
/// Its `content` is included (size-capped) as read-only CONTEXT in the prompt so
/// the local model can draw on sibling project files when completing the current
/// one. Deserialized from the frontend's `context` array.
#[derive(serde::Deserialize)]
pub struct ContextFile {
    pub name: String,
    pub content: String,
}

/// Per-file and total caps (bytes) on attached context, so a few large files can't
/// blow past a small local model's context window. Each file is truncated to the
/// per-file cap; files are included in order until the total cap is reached.
const MAX_CONTEXT_PER_FILE: usize = 6000;
const MAX_CONTEXT_TOTAL: usize = 24000;

/// Truncate `s` to at most `max` bytes, backing off to the nearest char boundary
/// so the result is always valid UTF-8. Pure.
fn truncate_chars(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    s[..s.floor_char_boundary(max)].to_string()
}

/// Build the read-only CONTEXT preamble from attached reference files, size-capped
/// (see [`MAX_CONTEXT_PER_FILE`]/[`MAX_CONTEXT_TOTAL`]). Each file becomes a labelled
/// `--- <name> ---` block; empty/whitespace-only files are skipped. Returns an empty
/// string when there is nothing to include, so [`completion_prompt`] can omit the
/// section entirely. Pure + tested.
fn build_context_block(files: &[ContextFile]) -> String {
    let mut out = String::new();
    for (name, body) in capped_references(files, |_| true) {
        out.push_str("--- ");
        out.push_str(name);
        out.push_str(" ---\n");
        out.push_str(&body);
        out.push_str("\n\n");
    }
    out
}

/// The references a request may carry, in order, each trimmed and truncated
/// to [`MAX_CONTEXT_PER_FILE`] until [`MAX_CONTEXT_TOTAL`] is spent. Empty
/// files and those `keep` refuses are skipped and cost nothing. Pure.
fn capped_references(files: &[ContextFile], keep: impl Fn(&ContextFile) -> bool) -> Vec<(&str, String)> {
    let mut out = Vec::new();
    let mut total = 0usize;
    for f in files {
        if total >= MAX_CONTEXT_TOTAL {
            break;
        }
        if !keep(f) {
            continue;
        }
        let cap = MAX_CONTEXT_PER_FILE.min(MAX_CONTEXT_TOTAL - total);
        let body = truncate_chars(f.content.trim(), cap);
        if body.is_empty() {
            continue;
        }
        total += body.len();
        out.push((f.name.trim(), body));
    }
    out
}

/// A FIM model family whose trained multi-file layout is known, so references
/// can travel on the FIM path through `raw: true` (plan, fixed decision 2).
struct FimLayout {
    /// Matched against the model's family key ([`fim_family_key`]).
    starts_with: &'static str,
    repo_name: &'static str,
    file_sep: &'static str,
    fim_prefix: &'static str,
    fim_suffix: &'static str,
    fim_middle: &'static str,
    /// The family's other control tokens, sent as stop strings too.
    extra_stops: &'static [&'static str],
}

impl FimLayout {
    /// Every control token: what a raw prompt stops at and what no reference,
    /// file name or caret text may contain.
    fn tokens(&self) -> impl Iterator<Item = &'static str> + '_ {
        [self.repo_name, self.file_sep, self.fim_prefix, self.fim_suffix, self.fim_middle]
            .into_iter()
            .chain(self.extra_stops.iter().copied())
    }

    fn holds_token(&self, text: &str) -> bool {
        self.tokens().any(|token| text.contains(token))
    }
}

/// Families with a known layout. `qwen2.5-coder` is Qwen's repository-level
/// layout (`<|repo_name|>`, `<|file_sep|>`, then the FIM tokens), as the
/// model card describes it.
const FIM_LAYOUTS: &[FimLayout] = &[FimLayout {
    starts_with: "qwen2.5-coder",
    repo_name: "<|repo_name|>",
    file_sep: "<|file_sep|>",
    fim_prefix: "<|fim_prefix|>",
    fim_suffix: "<|fim_suffix|>",
    fim_middle: "<|fim_middle|>",
    extra_stops: &["<|endoftext|>", "<|fim_pad|>"],
}];

/// A model name's family key: lower case, between the last `/` and the `:`
/// (`registry.example/ns/Qwen2.5-Coder:1.5b` → `qwen2.5-coder`). Pure.
fn fim_family_key(model: &str) -> String {
    let name = model.trim().rsplit('/').next().unwrap_or("");
    name.split(':').next().unwrap_or("").to_ascii_lowercase()
}

fn fim_layout(model: &str) -> Option<&'static FimLayout> {
    let key = fim_family_key(model);
    FIM_LAYOUTS.iter().find(|layout| key.starts_with(layout.starts_with))
}

/// Build the user message paired with [`COMPLETION_SYSTEM`]: a per-caret TASK hint
/// plus the text before the caret (`prefix`) and after it (`suffix`) as labelled
/// sections, so the model inserts at the cursor rather than rewriting the document.
/// The TASK is selected by `mode`: `Sentence` keeps the insertion to the current
/// word/sentence/line (and, when mid-sentence, biases toward finishing it first),
/// `Block` completes the current block/paragraph, and `Scope` the whole enclosing
/// function or scope. When `context` is non-empty it is inserted as a read-only
/// REFERENCE FILES section before AFTER/BEFORE. Section order is
/// `Language / references / AFTER / BEFORE / TASK`, so the text that changes
/// while typing is last (plan B4). Pure + tested.
fn completion_prompt(
    prefix: &str,
    suffix: &str,
    language: &str,
    mode: CompletionMode,
    context: &str,
) -> String {
    let lang = if language.is_empty() {
        "text"
    } else {
        language
    };
    // When the caret sits just after a natural-language comment, switch from
    // continuing text to *implementing that comment as code* (#45 intent comments).
    let task: String = if let Some(desc) = trailing_comment_intent(prefix, language) {
        format!(
            "TASK: The comment line(s) immediately above the cursor describe the code to write \
next: \"{desc}\". Output the {lang} code that implements that description, starting on a new line \
below the comment, matching the surrounding indentation and style, and joining smoothly into AFTER. \
Write only that code — do not repeat, rewrite, or extend the comment, and add no explanations."
        )
    } else {
        match mode {
            CompletionMode::Sentence => {
                if is_mid_sentence(prefix) {
                    "TASK: The cursor is in the middle of a sentence. Output only what completes the \
current word and sentence so it joins smoothly into AFTER. Keep it to a single sentence or line; do \
not begin a new paragraph."
                } else {
                    "TASK: Continue from the end of BEFORE with a brief, on-topic insertion that leads \
into AFTER. Keep it to one sentence or line; do not begin a new paragraph or topic."
                }
            }
            CompletionMode::Block => {
                "TASK: Continue from the end of BEFORE, completing the current line and the rest of the \
current code block, statement, or paragraph. You may span several lines, but stop at the end of that \
block — do not write the remainder of the document."
            }
            CompletionMode::Scope => {
                "TASK: Continue from the end of BEFORE, completing the entire enclosing function, block, \
or scope — its full body, with balanced brackets and indentation — so it joins into AFTER. Stop at \
the end of that function or scope; do not continue past it."
            }
        }
        .to_string()
    };
    let reference = if context.is_empty() {
        String::new()
    } else {
        format!(
            "REFERENCE FILES (read-only context from the project — use only to inform the \
insertion; never output, quote, or repeat them):\n{context}\n"
        )
    };
    let prose = if is_completion_prose(language) {
        "Continue prose in the natural language of BEFORE and AFTER, even when references use another language. Preserve Markdown/LaTeX markup. Do not translate or switch to English.\n"
    } else { "" };
    // What changes while the user types goes last: the prefix's tail, and the
    // TASK, which switches at a line start and at `;` or `:`. Everything before
    // the first changed token is served from the model's prompt cache.
    format!("Language: {lang}\n{prose}\n{reference}AFTER:\n{suffix}\n\nBEFORE:\n{prefix}\n\n{task}")
}

/// Strip wrapping artefacts a chat model sometimes adds around a raw completion:
/// a leading conversational preamble line ("Here is the continuation:") and
/// leading/trailing code fences. Conservative — a preamble line is dropped only
/// when it clearly reads as a preface AND ends with ':', so real first lines are
/// never eaten. Pure + tested.
fn clean_completion(raw: &str) -> String {
    let mut s = raw.trim_matches('\n').to_string();

    // Defense in depth (the system prompt already forbids it): drop a leading
    // preamble line if the model added one anyway.
    if let Some(nl) = s.find('\n') {
        let first = s[..nl].trim();
        let lower = first.to_ascii_lowercase();
        let is_preamble = first.ends_with(':')
            && [
                "here is",
                "here's",
                "here are",
                "sure",
                "certainly",
                "of course",
                "the continuation",
                "continuation",
                "the reformatted",
                "the completed",
            ]
            .iter()
            .any(|p| lower.starts_with(p));
        if is_preamble {
            s = s[nl + 1..].trim_start_matches('\n').to_string();
        }
    }

    // Drop a leading ```lang fence and a trailing ``` if the model wrapped it.
    if s.starts_with("```") {
        if let Some(nl) = s.find('\n') {
            s = s[nl + 1..].to_string();
        }
        if let Some(idx) = s.rfind("```") {
            s = s[..idx].to_string();
        }
    }
    s
}

/// Smallest overlap we bother trimming, in chars — short enough to catch a
/// repeated word/operator ("fox", "a +") but above incidental 1–2 char matches.
const MIN_SEAM_OVERLAP: usize = 3;

/// Largest number of leading chars of `b` that are also a suffix of `a` (aligned
/// on char boundaries); 0 when there is no overlap. Completions are short, so the
/// quadratic scan is cheap. Pure + tested.
fn overlap_len(a: &str, b: &str) -> usize {
    let max = a.len().min(b.len());
    for k in (1..=max).rev() {
        if b.is_char_boundary(k) && a.is_char_boundary(a.len() - k) && a[a.len() - k..] == b[..k] {
            return k;
        }
    }
    0
}

/// The model starting the caret's word over: BEFORE ends in the fragment "co"
/// and the answer begins "convex", which would read "coconvex". The fragment
/// (the whole run of word chars at the end of BEFORE) is dropped from the very
/// start of the answer, however short — the one seam below
/// [`MIN_SEAM_OVERLAP`] trimmed, since a chat model restarts a half-typed word
/// far more often than it continues one with the same letters. A number is
/// left alone ("1" then "10" is either). An answer that is still a piece of
/// the fragment (the "c" of a streamed "co…") is nothing yet. `None` when the
/// answer does not restart the word. Pure + tested.
fn strip_word_restart<'a>(prefix: &str, completion: &'a str) -> Option<&'a str> {
    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    let start = prefix.char_indices().rev().take_while(|&(_, c)| is_word(c)).last()?.0;
    let fragment = &prefix[start..];
    if fragment.chars().all(char::is_numeric) {
        return None;
    }
    if let Some(rest) = completion.strip_prefix(fragment) {
        return Some(rest);
    }
    (!completion.is_empty() && fragment.starts_with(completion)).then_some("")
}

/// Remove text the model echoed from the surrounding context, so only the genuinely
/// new insertion remains. Small models often repeat the word/line just before the
/// cursor (BEFORE "…return " → completion "return a + b") or pre-echo the text just
/// after it. Trims a leading run of `completion` that repeats the tail of `prefix`
/// and a trailing run that repeats the head of `suffix`, ignoring whitespace at the
/// seam. With `keep_break` (see [`keeps_line_break`]) a line break after the
/// echoed tail survives with the next line's indentation, so code written below
/// an echoed comment lands on its own line, not inside the comment. Pure + tested.
fn trim_context_overlap(prefix: &str, suffix: &str, completion: &str, keep_break: bool) -> String {
    // Leading overlap with the end of BEFORE.
    let head = completion.trim_start();
    let p = prefix.trim_end();
    let mut c = match overlap_len(p, head) {
        n if n >= MIN_SEAM_OVERLAP => {
            let rest = &head[n..];
            let body = rest.trim_start();
            let gap = &rest[..rest.len() - body.len()];
            match gap.rfind('\n') {
                // The last line break (with its `\r`), then the next line's indent.
                Some(nl) if keep_break && !body.is_empty() => {
                    &rest[if gap[..nl].ends_with('\r') { nl - 1 } else { nl }..]
                }
                // BEFORE ends inside its last word ("…brown fox" → "fox jumps"):
                // the space after the echo is the insertion's own.
                None if p.len() == prefix.len() && !body.is_empty() => rest,
                _ => body,
            }
        }
        _ => strip_word_restart(prefix, completion).unwrap_or(completion),
    };

    // Trailing overlap with the start of AFTER.
    let tail = c.trim_end();
    let s = suffix.trim_start();
    if overlap_len(tail, s) >= MIN_SEAM_OVERLAP {
        let m = overlap_len(tail, s);
        c = tail[..tail.len() - m].trim_end();
    }
    c.to_string()
}

/// Reserve before starting so a frontend abort can cancel even before the
/// generation command has arrived. Reservations expire if the caller disappears.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn prepare_text_completion() -> Result<String, String> {
    crate::services::text_completion::reserve()
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub fn cancel_text_completion(request_id: String) {
    crate::services::text_completion::cancel(&request_id);
}

/// Whether a chat answer's leading line break is part of the insertion: only
/// when the caret's line has text before it (else the break would double) and
/// the sentence stop is off (else [`completion_stop`] would cut the answer at
/// that break and return nothing). Pure.
fn keeps_line_break(prefix: &str, sentence: bool) -> bool {
    !sentence && !prefix.ends_with('\n')
}

/// Preserve native FIM whitespace. Chat output still needs conservative wrapper
/// cleanup; withhold incomplete fence/preamble lines while tokens arrive. With
/// `keep_break` one leading line break of the answer is set aside, the wrapper
/// handling runs on the rest, and the break is put back: a completion that
/// starts on the next line (code below an intent comment) stays there.
fn completion_preview(raw: &str, fim: bool, done: bool, prefix: &str, suffix: &str, keep_break: bool) -> String {
    if fim {
        return raw.to_string();
    }
    let lead = if !keep_break {
        ""
    } else if raw.starts_with("\r\n") {
        "\r\n"
    } else if raw.starts_with('\n') {
        "\n"
    } else {
        ""
    };
    let rest = chat_preview(&raw[lead.len()..], done, prefix, suffix, keep_break);
    // Nothing to show yet, or the rest brought its own break (an echoed line).
    if rest.is_empty() || rest.starts_with(['\n', '\r']) {
        return rest;
    }
    format!("{lead}{rest}")
}

/// [`completion_preview`] of a chat answer without its kept line break.
fn chat_preview(raw: &str, done: bool, prefix: &str, suffix: &str, keep_break: bool) -> String {
    if !done && !raw.contains('\n') {
        let first = raw.trim_start().to_ascii_lowercase();
        if first.starts_with('`')
            || [
                "here is",
                "here's",
                "here are",
                "sure",
                "certainly",
                "of course",
                "continuation",
                "the continuation",
                "the completed",
                "the reformatted",
            ]
            .iter()
            .any(|p| p.starts_with(&first) || first.starts_with(p))
        {
            return String::new();
        }
    }
    let cleaned = clean_completion(raw);
    // Do not flicker by removing a suffix match that may still grow. The final
    // snapshot applies both seams before the frontend marks it finished.
    trim_context_overlap(prefix, if done { suffix } else { "" }, &cleaned, keep_break)
}

/// `text-completion-stats-<requestId>`: how one completion went, emitted once
/// before `complete_text` returns successfully (the plan's IPC contract). The
/// Ollama counts are absent when the socket was dropped before its final
/// record (sentence stop, time budget).
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct CompletionStats {
    endpoint: &'static str,
    model: String,
    /// `done` (the model finished), `line` (sentence stop), `budget` (time budget).
    stop: &'static str,
    first_token_ms: Option<u64>,
    total_ms: u64,
    reference_bytes: usize,
    references_dropped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_eval_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_eval_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eval_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    eval_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    load_ms: Option<u64>,
}

impl CompletionStats {
    #[allow(clippy::too_many_arguments)]
    fn new(
        endpoint: &'static str,
        model: &str,
        stop: &'static str,
        first_token: Option<Duration>,
        total: Duration,
        reference_bytes: usize,
        references_dropped: bool,
        record: Option<&crate::services::text_completion::FinalRecord>,
    ) -> Self {
        let ms = |ns: Option<u64>| ns.map(|ns| ns / 1_000_000);
        Self {
            endpoint,
            model: model.to_string(),
            stop,
            first_token_ms: first_token.map(|d| d.as_millis() as u64),
            total_ms: total.as_millis() as u64,
            reference_bytes,
            references_dropped,
            prompt_eval_count: record.and_then(|r| r.prompt_eval_count),
            prompt_eval_ms: ms(record.and_then(|r| r.prompt_eval_duration)),
            eval_count: record.and_then(|r| r.eval_count),
            eval_ms: ms(record.and_then(|r| r.eval_duration)),
            load_ms: ms(record.and_then(|r| r.load_duration)),
        }
    }
}

/// What the editor shows for the answer so far, and whether the sentence stop
/// ended it (the stream is then dropped). `sentence` is the stop being on:
/// Sentence mode without an intent comment. Pure + tested.
fn completion_snapshot(
    raw: &str,
    fim: bool,
    done: bool,
    prefix: &str,
    suffix: &str,
    sentence: bool,
    prose: bool,
) -> (String, bool) {
    let mut text = completion_preview(raw, fim, done, prefix, suffix, keeps_line_break(prefix, sentence));
    let stop = sentence.then(|| completion_stop(&text, prose, done)).flatten();
    if let Some(end) = stop {
        text.truncate(end);
    }
    (text, stop.is_some())
}

/// How long an automatic request may stream after its first token before it
/// settles for the complete lines it has (plan B6). Sentence mode reaches it
/// only for an intent comment, where its line stop is off.
fn completion_budget(mode: CompletionMode) -> Duration {
    match mode {
        CompletionMode::Sentence => Duration::from_millis(1500),
        CompletionMode::Block => Duration::from_secs(3),
        CompletionMode::Scope => Duration::from_secs(6),
    }
}

/// Where `text` ends after its complete lines: at its last line break (`\r`
/// included), when non-blank text comes before it. Pure.
fn complete_lines_end(text: &str) -> Option<usize> {
    let nl = text.rfind('\n')?;
    let end = if text[..nl].ends_with('\r') { nl - 1 } else { nl };
    (!text[..end].trim().is_empty()).then_some(end)
}

/// The time budget's verdict for an automatic request: where to cut `text`
/// once `since_first_token` passed the mode's budget and the text holds a
/// complete line, else `None` (keep streaming). Pure + tested.
fn budget_cut(mode: CompletionMode, since_first_token: Duration, text: &str) -> Option<usize> {
    if since_first_token < completion_budget(mode) {
        return None;
    }
    complete_lines_end(text)
}

/// The final text of a request the time budget stopped: the complete lines
/// its last preview showed (the same snapshot of the same answer, cut at the
/// same place), and only then the seam against AFTER that a final chat text
/// gets. The other order trims a half-written echo of AFTER first and then
/// cuts one complete line more than the preview did. Pure + tested.
fn budget_text(raw: &str, fim: bool, prefix: &str, suffix: &str, sentence: bool, prose: bool) -> String {
    let mut text = completion_snapshot(raw, fim, false, prefix, suffix, sentence, prose).0;
    if let Some(end) = complete_lines_end(&text) {
        text.truncate(end);
    }
    if fim {
        return text;
    }
    // The leading seam is already trimmed; an empty BEFORE leaves it alone.
    trim_context_overlap("", suffix, &text, false)
}

/// The endpoint one completion request may use, or why it may not run: the
/// policy block `complete_text` runs before any client exists. A local-models-
/// only project (`services::agent_privacy`) is completed by this machine's
/// models only: loopback host, a model the endpoint lists without a remote (an
/// Ollama cloud model answers on ollama.com). Every request then asks `gate`
/// (`pinned_dial`) whose listener the address is and which literal address to
/// dial, so source text never reaches a process squatting on the loopback
/// port: the HTTP client cannot be handed a stream judged after its connect
/// (gap 162), so it dials the literal whose listener was judged, and no
/// listener at all is refused. Answers the endpoint (the model queue's key)
/// and the address to dial. `refusal` and `gate` are parameters because a
/// unit test can make neither real one refuse on demand.
fn completion_endpoint(
    settings: &crate::schema::Settings,
    locked: bool,
    project_id: Option<&str>,
    model: &str,
    refusal: &dyn Fn(&str, &str) -> Option<String>,
    gate: &dyn Fn(&str) -> Result<String, String>,
) -> Result<(String, String), String> {
    let local_only = locked
        || project_id
            .and_then(|id| settings.completion_project_policies.as_ref()?.get(id))
            .is_some_and(|policy| policy.local_only);
    let (host, allow_remote) = host_setting(settings);
    let addr = resolve_ollama_addr(host, !local_only && allow_remote)?;
    if locked {
        if let Some(refusal) = refusal(&addr, model) {
            return Err(refusal);
        }
    }
    let dial = gate(&addr)?;
    Ok((addr, dial))
}

fn completion_body(
    prefix: &str,
    suffix: &str,
    model: &str,
    language: &str,
    mode: CompletionMode,
    context: &str,
    fim: bool,
) -> serde_json::Value {
    let intent = trailing_comment_intent(prefix, language).is_some();
    let cap = if intent {
        mode.num_predict().max(CompletionMode::Block.num_predict())
    } else {
        mode.num_predict()
    };
    // No penalties: code repeats identifiers and brackets by nature. The first
    // candidate is greedy (`top_k` 1); [`sample_candidate`] widens alternates.
    let mut body = serde_json::json!({
        "model": model, "stream": true, "think": false,
        "options": {
            "temperature": 0.1, "num_predict": cap, "top_k": 1,
            "repeat_penalty": 1.0, "presence_penalty": 0,
        }
    });
    if fim {
        body["prompt"] = prefix.into();
        body["suffix"] = suffix.into();
        if mode == CompletionMode::Sentence && !intent {
            body["options"]["stop"] = serde_json::json!(["\n"]);
        }
    } else {
        body["messages"] = serde_json::json!([
            { "role": "system", "content": COMPLETION_SYSTEM },
            { "role": "user", "content": completion_prompt(prefix, suffix, language, mode, context) }
        ]);
    }
    body
}

/// Alt+[ / Alt+] cycle through up to three candidates: each has its own seed,
/// and an alternate samples at temperature 0.5 with the model's own `top_k`
/// rather than the first candidate's greedy pick. Pure + tested.
fn sample_candidate(body: &mut serde_json::Value, candidate: u32) {
    let candidate = candidate.min(2);
    body["options"]["seed"] = serde_json::json!(candidate + 1);
    if candidate > 0 {
        body["options"]["temperature"] = serde_json::json!(0.5);
        if let Some(options) = body["options"].as_object_mut() {
            options.remove("top_k");
        }
    }
}

/// Whether a request goes the FIM way first (plan, fixed decision 1): a model
/// with `insert` always does, prose included. On the chat prompt a small FIM
/// model (qwen2.5-coder 1.5b) answers a TeX abstract with the `\end{abstract}`
/// after the caret; through FIM it continues the sentence. Pure.
fn uses_fim(insert: bool) -> bool {
    insert
}

/// What one attempt sends: the endpoint, the body, the bytes of references it
/// carries and whether this path drops references (a FIM model without a known
/// layout: true whether or not any were attached, so the editor can stop
/// sending them).
#[derive(Debug)]
struct CompletionPlan {
    endpoint: &'static str,
    body: serde_json::Value,
    reference_bytes: usize,
    references_dropped: bool,
}

/// One attempt's request (plan B3). `fim` comes from [`uses_fim`], false for
/// the chat retry after a FIM refusal. On FIM an empty suffix is sent as
/// `"\n"`: the published templates take the FIM branch only for a non-empty
/// `.Suffix`. References ride along only for a family in [`FIM_LAYOUTS`],
/// through `raw: true` in its trained repository layout, which bypasses the
/// model's template; a reference whose name or text holds one of the family's
/// control tokens is left out, and caret text or a file name holding one
/// keeps the templated body without references. Pure + tested.
#[allow(clippy::too_many_arguments)]
fn completion_plan(
    prefix: &str,
    suffix: &str,
    model: &str,
    language: &str,
    mode: CompletionMode,
    references: &[ContextFile],
    file_name: Option<&str>,
    fim: bool,
) -> CompletionPlan {
    if !fim {
        let carried = capped_references(references, |_| true);
        let context = build_context_block(references);
        return CompletionPlan {
            endpoint: "chat",
            body: completion_body(prefix, suffix, model, language, mode, &context, false),
            reference_bytes: carried.iter().map(|(_, body)| body.len()).sum(),
            references_dropped: false,
        };
    }
    let suffix = if suffix.is_empty() { "\n" } else { suffix };
    let mut body = completion_body(prefix, suffix, model, language, mode, "", true);
    let Some(layout) = fim_layout(model) else {
        return CompletionPlan { endpoint: "generate", body, reference_bytes: 0, references_dropped: true };
    };
    let file_name = file_name.map(str::trim).filter(|name| !name.is_empty()).unwrap_or("file");
    let carried = capped_references(references, |f| !layout.holds_token(&f.name) && !layout.holds_token(&f.content));
    let unsafe_text = [prefix, suffix, file_name].iter().any(|text| layout.holds_token(text))
        || file_name.contains(['\n', '\r']);
    if carried.is_empty() || unsafe_text {
        return CompletionPlan { endpoint: "generate", body, reference_bytes: 0, references_dropped: false };
    }
    let mut prompt = format!("{}project\n", layout.repo_name);
    for (name, content) in &carried {
        prompt.push_str(&format!("{}{name}\n{content}\n", layout.file_sep));
    }
    prompt.push_str(&format!(
        "{}{file_name}\n{}{prefix}{}{suffix}{}",
        layout.file_sep, layout.fim_prefix, layout.fim_suffix, layout.fim_middle
    ));
    let line_stop = body["options"].get("stop").is_some();
    let mut stops: Vec<&str> = layout.tokens().collect();
    if line_stop {
        stops.push("\n");
    }
    if let Some(fields) = body.as_object_mut() {
        fields.remove("suffix");
    }
    body["prompt"] = prompt.into();
    body["raw"] = true.into();
    body["options"]["stop"] = serde_json::json!(stops);
    CompletionPlan {
        endpoint: "generate",
        body,
        reference_bytes: carried.iter().map(|(_, content)| content.len()).sum(),
        references_dropped: false,
    }
}

/// A FIM refusal the chat retry may answer: Ollama's 400 for a model without
/// insert support, matched exactly rather than any text holding "400".
fn fim_refused(error: &str) -> bool {
    error == "ollama HTTP 400" || error.contains("does not support insert")
}

/// Streaming completion through the configured Ollama endpoint. Insert support
/// comes from /api/show capabilities, carried by list_ollama_models_detailed.
/// A model with `insert` completes code through FIM (`/api/generate`), with
/// references only for a family whose layout [`completion_plan`] knows; prose
/// and other models use chat. Unsupported FIM falls back to chat before any
/// ghost is published. `trigger` is `auto` or `manual` (missing: manual);
/// `file_name` is the edited file's project-relative path for the reference
/// layout (missing: `file`).
#[cfg_attr(feature = "desktop", tauri::command)]
#[allow(clippy::too_many_arguments)]
pub async fn complete_text(
    ctx: Ctx,
    prefix: String,
    suffix: String,
    model: String,
    language: String,
    mode: Option<String>,
    context: Option<Vec<ContextFile>>,
    insert: Option<bool>,
    request_id: String,
    candidate: Option<u32>,
    project_id: Option<String>,
    file_name: Option<String>,
    trigger: Option<String>,
) -> Result<String, String> {
    use crate::services::text_completion;
    crate::services::ai_switch::check()?;
    let event = format!("text-completion-{request_id}");
    let stats_event = format!("text-completion-stats-{request_id}");
    text_completion::run(request_id, async move {
        // Judged afresh for every request, off the async worker: a cached lock
        // verdict would let a project that was just locked reach a remote host.
        let (checked_project, checked_model) = (project_id.clone(), model.clone());
        let (addr, dial) = app_core::rt::try_blocking("Completion endpoint", move || {
            let settings = crate::storage::load_settings().unwrap_or_default();
            let locked = crate::services::agent_privacy::completion_locked(checked_project.as_deref());
            completion_endpoint(
                &settings,
                locked,
                checked_project.as_deref(),
                &checked_model,
                &|addr, model| crate::services::agent_privacy::completion_refusal(true, addr, model),
                &crate::services::ollama_client::pinned_dial,
            )
        })
        .await?;
        let client = text_completion::client()?;
        let mode = CompletionMode::parse(mode.as_deref().unwrap_or("sentence"));
        let references = context.unwrap_or_default();
        // Bound independently of the UI for callers other than the text viewer.
        let prefix = bounded_completion_prefix(&prefix);
        let suffix = truncate_chars(&suffix, 4096);
        let prose = is_completion_prose(&language);
        let sentence = mode == CompletionMode::Sentence && trailing_comment_intent(&prefix, &language).is_none();
        let fim = uses_fim(insert == Some(true));
        let automatic = trigger.as_deref() == Some("auto");
        // An automatic completion never loads a model the user unloaded.
        if automatic && is_held(&model) {
            return Err(MODEL_HELD.to_string());
        }
        for use_fim in if fim { vec![true, false] } else { vec![false] } {
            let CompletionPlan { endpoint, mut body, reference_bytes, references_dropped } = completion_plan(
                &prefix, &suffix, &model, &language, mode, &references, file_name.as_deref(), use_fim,
            );
            sample_candidate(&mut body, candidate.unwrap_or(0));
            let mut published = false;
            let started = Instant::now();
            let mut first_token: Option<Duration> = None;
            let mut over_budget = false;
            // Its turn among the other local-model work (`services::model_queue`):
            // a cancelled completion drops its wait with the future.
            let ticket = crate::services::model_queue::Ticket::new(&addr, &model, crate::services::model_queue::Class::Typing);
            let _turn = crate::services::model_queue::wait(&ticket).await?;
            let result = text_completion::stream(
                &client,
                &format!("http://{dial}/api/{endpoint}"),
                &body,
                |raw, done| {
                    if first_token.is_none() && !raw.is_empty() {
                        first_token = Some(started.elapsed());
                    }
                    let (mut text, mut stopped) =
                        completion_snapshot(raw, use_fim, done, &prefix, &suffix, sentence, prose);
                    if automatic && !stopped && !done {
                        let since_first = first_token.map_or(Duration::ZERO, |at| started.elapsed().saturating_sub(at));
                        if let Some(end) = budget_cut(mode, since_first, &text) {
                            text.truncate(end);
                            (stopped, over_budget) = (true, true);
                        }
                    }
                    published |= !text.is_empty();
                    // Target only the requesting editor's client (the calling
                    // window). IPC Channels bypass the embedded browser's origin
                    // ACL (see browser.rs tests).
                    ctx.emit_to_caller(&event, text);
                    Ok(stopped)
                },
            )
            .await;
            match result {
                Ok(streamed) => {
                    let stop = if streamed.record.is_some() {
                        "done"
                    } else if over_budget {
                        "budget"
                    } else {
                        "line"
                    };
                    let text = if stop == "budget" {
                        budget_text(&streamed.text, use_fim, &prefix, &suffix, sentence, prose)
                    } else {
                        completion_snapshot(&streamed.text, use_fim, true, &prefix, &suffix, sentence, prose).0
                    };
                    let stats = CompletionStats::new(endpoint, &model, stop, first_token, started.elapsed(), reference_bytes, references_dropped, streamed.record.as_ref());
                    // Once, before the final text, on its own event: an older
                    // frontend ignores it, and the return value stays the text.
                    ctx.emit_to_caller(&stats_event, stats);
                    return Ok(text);
                }
                Err(e)
                    if use_fim
                        && !published
                        && fim_refused(&e) =>
                {
                    continue
                }
                Err(e) => return Err(e),
            }
        }
        unreachable!("chat always returns")
    })
    .await
}

fn bounded_completion_prefix(prefix: &str) -> String {
    prefix[prefix.ceil_char_boundary(prefix.len().saturating_sub(16_384))..].to_string()
}

/// Result of preparing a local Ollama agent for vibe.
#[derive(serde::Serialize)]
pub struct LocalAgentPrep {
    /// Path to the dedicated per-model VIBE_HOME directory. Pass as `VIBE_HOME=<vibe_home>`.
    pub vibe_home: String,
    /// Model alias — also set as `VIBE_ACTIVE_MODEL=<alias>` for redundancy.
    pub alias: String,
}

/// Prepare a dedicated per-model VIBE_HOME for a local Ollama tab.
///
/// Creates `~/.local/share/tabtivity/vibe_local/{alias}/config.toml` with:
/// - `active_model = "{alias}"` so vibe selects the correct model even when
///   the `VIBE_ACTIVE_MODEL` env var is shadowed by the global `~/.vibe/config.toml`.
/// - Vibe's own tools on. A model Ollama says has no `tools` capability is
///   refused instead: Vibe offers its tools whatever its config says, and such a
///   model refuses a request carrying them (see [`prepare_local_agent_blocking`]).
///   A tab whose model wears the 🧠 menu's
///   "MCP" chip gets the MCP tools through Vibe's env layer (`services::root_mcp`).
/// - A single provider + model block for this Ollama model.
///
/// Each Ollama tab gets its own VIBE_HOME subdirectory so there is no shared
/// mutable config state and `active_model` is always unambiguous.
///
/// `runtime_id` (`runtimeId`) names a saved runtime other than Ollama
/// (`services::local_runtime`): the home is then `vibe_local/<id>.<model>`
/// with a provider named after the runtime (`local_runtime::launch::
/// prepare_vibe`), after checking the runtime lists the model and serves chat
/// completions. Refused on a hosted server; absent, everything is as before.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn prepare_local_agent(model: String, runtime_id: Option<String>) -> Result<LocalAgentPrep, String> {
    if runtime_id.is_some() && crate::services::server::is_server() {
        return Err(crate::services::local_runtime::SERVER_REFUSED.to_string());
    }
    // The capability read is HTTP: off the runtime.
    app_core::rt::blocking("prepare_local_agent", move || match runtime_id {
        None => prepare_local_agent_blocking(model),
        Some(id) => {
            let (home, alias) = crate::services::local_runtime::launch::prepare_vibe(&model, &id, &crate::storage::home_share_dir())?;
            Ok(LocalAgentPrep { vibe_home: home.to_string_lossy().into_owned(), alias })
        }
    })
    .await?
}

/// The refusal for an agent that drives its model through tool calls, on a
/// model Ollama says has no `tools` capability: Ollama answers the very first
/// request with `does not support tools`, which would reach the user as a raw
/// JSON error inside a terminal tab that then just sits there.
fn no_tools_refusal(label: &str, model: &str) -> String {
    // Name the models that *would* work rather than a fixed list of ones
    // that wouldn't: which models are tool-capable is a fact about this
    // machine's installed set, and a hardcoded example list would age.
    let usable = tool_capable_models();
    let suggestion = if usable.is_empty() {
        "None of the models installed here support them — pull one that does \
         (its Ollama page lists `tools` under Capabilities)."
            .to_string()
    } else {
        format!(
            "Pick one of these in the Models & agents menu instead: {}.",
            usable.join(", ")
        )
    };
    format!("{label} drives a model through tool calls, and '{model}' doesn't support them. {suggestion}")
}

/// The blocking body of [`prepare_local_agent`]. Vibe sends its own tools
/// (`read_file`, `bash`, `run_typescript`, …) with every request and 3.1.5 to
/// 3.2.3 have no setting that stops it (`enabled_tools = ["__no_tools__"]` only
/// denies their calls), so a model Ollama says has no `tools` capability is
/// refused here, as every other tool-calling agent is ([`local_launch`]); one it
/// cannot say anything about runs with them on.
fn prepare_local_agent_blocking(model: String) -> Result<LocalAgentPrep, String> {
    validate_model_name(&model)?;
    if model_supports_tools(&model) == Some(false) {
        return Err(no_tools_refusal("Mistral", &model));
    }
    let alias = sanitize_alias(&model);
    let vibe_home = app_vibe_local_dir_for(&alias)?;
    std::fs::create_dir_all(&vibe_home).map_err(|e| format!("create vibe_local dir: {e}"))?;

    let config_path = vibe_home.join("config.toml");
    let addr = ollama_addr().unwrap_or_else(|_| DEFAULT_OLLAMA_ADDR.to_string());
    let cfg = crate::services::local_drivers::vibe_local_config(&model, &alias, &addr, true);

    std::fs::write(&config_path, cfg).map_err(|e| format!("write vibe_local config: {e}"))?;
    crate::services::agent_session::register_vibe_hook_in(&vibe_home)
        .map_err(|e| format!("register vibe session hook: {e}"))?;

    Ok(LocalAgentPrep {
        vibe_home: vibe_home.to_string_lossy().into_owned(),
        alias,
    })
}

/// The refusal [`clear_local_model_conversations`] answers while a tab of the
/// model runs; the window names the tabs.
pub(crate) const LOCAL_MODEL_TAB_OPEN: &str = "local_model_tab_open";

/// The refusal [`clear_local_model_conversations`] answers when a tab of the
/// model started while the conversations were being deleted: they are gone,
/// but the read-mail mark is kept (the new tab may already read mail). The
/// window says exactly that.
pub(crate) const LOCAL_MODEL_TAB_STARTED: &str = "local_model_tab_started";

/// "Clear conversations" (local model menu): delete `model`'s stored Vibe
/// conversations — `logs/session/` of its per-model `VIBE_HOME`, where Vibe
/// keeps every session (the unified store and the older `session_*`
/// folders) — and then its read-mail taint marker
/// (`root_mcp::model_read_mail_marker`), together and in that order: the
/// marker only says that a conversation of the model holds mail, so it goes
/// only once no conversation can be continued (gap 33). Config, hooks, the
/// prompt history and logins in the home are left alone. Refused
/// ([`LOCAL_MODEL_TAB_OPEN`]) while any tab spawned with that home runs: its
/// context may hold mail, and Vibe is writing the store.
///
/// Models whose names share an alias share the home, so their conversations
/// (and marker) go together.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn clear_local_model_conversations(model: String) -> Result<(), String> {
    validate_model_name(&model)?;
    let model = model.trim().to_string();
    let home = app_vibe_local_dir_for(&sanitize_alias(&model))?;
    let marker = crate::services::root_mcp::model_read_mail_marker(&crate::storage::state_dir(), &model);
    app_core::rt::try_blocking("ollama", move || {
        let live = || crate::services::agent_fence::live_tabs_in_vibe_home(&home);
        clear_conversations_in(&home, &marker, &live)
    })
    .await
}

/// [`clear_local_model_conversations`] over its paths: refuse while `live`
/// names a tab, delete the session store, then the marker. `live` is asked
/// again just before the marker goes: a tab of the model that started while
/// the store was being deleted may already hold a conversation (one it
/// resumed, or a new one that reads mail), so the marker stays and the clear
/// answers [`LOCAL_MODEL_TAB_STARTED`] — the conversations *were* deleted.
/// Pure over the filesystem + tested.
fn clear_conversations_in(
    home: &std::path::Path,
    marker: &std::path::Path,
    live: &dyn Fn() -> Vec<String>,
) -> Result<(), String> {
    if !live().is_empty() {
        return Err(LOCAL_MODEL_TAB_OPEN.to_string());
    }
    remove_vibe_sessions(home)?;
    if !live().is_empty() {
        return Err(LOCAL_MODEL_TAB_STARTED.to_string());
    }
    match std::fs::remove_file(marker) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("remove the read-mail marker: {e}")),
    }
}

/// Delete `<home>/logs/session`, never through a link: the home is written by
/// the model's (fenced) tabs, so `logs` or `session` (or anything below) may
/// be a link planted there — also between a check and the delete. So the
/// delete goes through directory handles (`services::home_io`), opened
/// without following a link at every component: a linked `logs` or `session`
/// is removed as the link itself (all Vibe would read through), a link below
/// is unlinked, and a folder swapped for a link mid-walk fails the clear
/// instead of redirecting it. The home itself must be a plain folder. A
/// missing home, `logs` or store is nothing to clear.
fn remove_vibe_sessions(home: &std::path::Path) -> Result<(), String> {
    use crate::services::home_io::HomeDir;
    use std::io::ErrorKind::NotFound;
    match std::fs::symlink_metadata(home) {
        Err(e) if e.kind() == NotFound => return Ok(()),
        Err(e) => return Err(format!("read {}: {e}", home.display())),
        Ok(meta) if !meta.is_dir() => return Err(format!("{} is not a plain folder", home.display())),
        Ok(_) => {}
    }
    let root = HomeDir::open_existing(home, "").ok_or_else(|| format!("open {}", home.display()))?;
    // Only a `logs` that is not there is nothing to clear: one that cannot be
    // looked at (the home's search permission taken away, say) fails the
    // clear, or the marker would go while the conversations stay.
    let logs_path = home.join("logs");
    let logs = match root.file("logs").ok_or(()).map(|f| f.lstat()) {
        Ok(Ok(meta)) => meta,
        Ok(Err(e)) if e.kind() == NotFound => return Ok(()),
        Ok(Err(e)) => return Err(format!("read {}: {e}", logs_path.display())),
        Err(()) => return Err(format!("open {}", home.display())),
    };
    let gone = |result: std::io::Result<()>, what: &std::path::Path| match result {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == NotFound => Ok(()),
        Err(e) => Err(format!("remove {}: {e}", what.display())),
    };
    if logs.is_symlink {
        return gone(root.remove_tree("logs"), &logs_path);
    }
    if !logs.is_dir {
        return Ok(());
    }
    let dir = root
        .subdir_existing("logs")
        .ok_or_else(|| format!("{} changed while it was being cleared", logs_path.display()))?;
    gone(dir.remove_tree("session"), &logs_path.join("session"))
}

/// Ensure the Ollama provider and the given model are registered in
/// `~/.vibe/config.toml` so that `VIBE_ACTIVE_MODEL=<alias>` works.
/// Returns the alias string to pass as `VIBE_ACTIVE_MODEL`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ensure_vibe_ollama_model(model: String) -> Result<String, String> {
    validate_model_name(&model)?;
    let alias = sanitize_alias(&model);

    let config_path = dirs_vibe_config()?;

    let content = std::fs::read_to_string(&config_path).unwrap_or_default();

    let mut appended = String::new();

    if !content.contains("name = \"ollama\"") {
        appended.push_str(&ollama_provider_block());
    }

    let model_marker = format!("alias = \"{}\"", alias);
    if !content.contains(&model_marker) {
        appended.push_str(&ollama_model_block(&model, &alias));
    }

    if !appended.is_empty() {
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&config_path)
            .map_err(|e| format!("open vibe config: {e}"))?;
        file.write_all(appended.as_bytes())
            .map_err(|e| format!("write vibe config: {e}"))?;
    }

    Ok(alias)
}



/// One local-model driver plus whether Tabtivity currently has a way to launch it.
#[derive(serde::Serialize)]
pub struct LocalDriverInfo {
    pub id: String,
    pub label: String,
    /// True when the agent's binary is installed, Tabtivity has a way to wire it to
    /// the local model (`ollama launch` supports it, or a direct fallback
    /// exists), **and** the model given to [`list_local_drivers`] can actually
    /// drive it. The menu hides drivers that aren't available.
    pub available: bool,
    /// Set when the *only* thing standing in the way is the model: the agent is
    /// installed and wireable, but the model has no `tools` capability. It
    /// separates "you don't have this agent" from "this agent can't run on the
    /// model you picked", which are different problems with different fixes.
    pub needs_tools_unsupported: bool,
    /// The model given is positively known to lack the `tools` capability — on
    /// every row alike, installed agent or not. What the menus read to withhold
    /// Mistral, which has no row of its own on an Ollama model (`needs_tools_unsupported`
    /// is only set where the agent is installed): Vibe sends its tools whatever its
    /// config says, so it is not offered on such a model.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub model_lacks_tools: bool,
    /// [`LocalDriver::heavy_harness`], passed through so the menu can caution
    /// that this agent's prompt was built for a frontier model. Never a reason
    /// to hide the row — `available` is the only field that withholds one.
    pub heavy_harness: bool,
    /// Why the row is not available, as a stable code the menu words — set
    /// only on a runtime other than Ollama (`runtime_id`): `not_offered_on_runtime`,
    /// `not_wired_yet`, `not_installed`, `needs_chat_api`/`needs_responses_api`/
    /// `needs_messages_api`, `model_lacks_tools`, or the runtime's own error or
    /// unsupported code (`not_running`, `local_runtime_unknown`, …).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// List the local-model coding agents ([`LOCAL_DRIVERS`]) with
/// their availability, so the Local Model menu can offer them alongside
/// Mistral/vibe. Probes `ollama launch` once.
///
/// `model` is the local model the tab would run — the active one, as chosen in
/// the 🧠 menu. Passing it is what lets an agent be withheld from a model that
/// cannot drive it: these are all tool-calling agents, and Ollama answers the
/// first request against a completion-only model (`llama3` is one) with
/// `does not support tools`, i.e. the tab dies on arrival with an error only a
/// reader of the raw API response could act on. Omitting `model` skips that
/// filter entirely rather than guessing.
///
/// The gate is **`tools` capability and nothing else**, which is narrower than
/// the question "will this model be any good at driving an agent". Ollama's own
/// launcher asks the second one and has its own opinion: `ollama launch claude
/// --model deepseek-r1` puts up an interactive "does not work well with Claude
/// Code … Launch anyway?" menu, even though that model advertises `tools` and so
/// passes here. Both `deepcoder` and `deepseek-r1` are in that gap — they report
/// `tools`, this gate lets them through, and the launcher then asks. That is
/// deliberately left alone: the prompt lands in a real PTY the user can answer,
/// and the only lever `ollama launch` offers is a blanket `-y` that would also
/// auto-accept its "Upgrade to use <agent>?" prompt, i.e. silently upgrade the
/// user's agent CLI. Mirroring the launcher's list here instead would mean
/// hardcoding models, which is the thing [`prepare_local_launch`] already
/// refuses to do because such a list ages.
///
/// The filter runs on **positive knowledge only**. If Ollama is down, or too old
/// to report capabilities, the model's list comes back empty and every driver
/// stays offered — an agent that errors is a worse outcome than a menu that is
/// briefly wrong, but an agent that silently vanishes because a probe timed out
/// is worse than both.
///
/// `runtime_id` (`runtimeId`) asks the same for a saved runtime other than
/// Ollama ([`runtime_drivers`]); refused on a hosted server (every row
/// unavailable with `local_runtime_server_refused`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn list_local_drivers(model: Option<String>, runtime_id: Option<String>) -> Vec<LocalDriverInfo> {
    // `ollama launch --help`, PATH lookups and a capability read: off the runtime.
    app_core::rt::blocking("drivers", move || match runtime_id {
        None => local_drivers(model),
        Some(id) => runtime_drivers(model, &id),
    })
    .await
    .unwrap_or_default()
}

/// The driver rows for the saved runtime `runtime_id`
/// (`docs/local_runtimes_plan.md`, decision 7): every [`LOCAL_DRIVERS`] row and
/// Mistral (`vibe`, id `vibe`) last, each available only where it has runtime
/// wiring, its CLI is installed, the runtime's endpoint probe found the API it
/// needs and (for a tool-calling agent) the model is not known to lack tools;
/// else `reason` says why. An unknown runtime, a server or a runtime that does
/// not answer leaves every row unavailable with that code.
fn runtime_drivers(model: Option<String>, runtime_id: &str) -> Vec<LocalDriverInfo> {
    use crate::services::local_drivers::RuntimeApi;
    use crate::services::local_runtime::launch;
    let looked_up = if crate::services::server::is_server() {
        Err(crate::services::local_runtime::SERVER_REFUSED.to_string())
    } else {
        crate::services::local_runtime::runtime_for(runtime_id)
    };
    let (endpoints, lacks_tools) = match &looked_up {
        Ok(record) => {
            let runtime = record.runtime();
            let endpoints = launch::endpoints_of(&*runtime);
            let tools = model
                .as_deref()
                .filter(|m| endpoints.is_ok() && crate::services::local_drivers::model_name_ok(m))
                .and_then(|m| match runtime.capabilities(m) {
                    Ok(crate::services::local_runtime::Answer::Known(caps)) => caps.tools,
                    _ => None,
                });
            (endpoints, tools == Some(false))
        }
        Err(e) => (Err(launch::code_of(e).to_string()), false),
    };
    let row = |id: &str, label: &str, bin: &str, needs: Result<RuntimeApi, &'static str>, needs_tools: bool, heavy_harness: bool| {
        let (available, needs_tools_unsupported, reason) = launch::row_verdict(
            needs,
            crate::commands::agents::binary_is_installed(bin),
            endpoints.as_ref().map_err(String::as_str),
            needs_tools,
            lacks_tools,
        );
        LocalDriverInfo { id: id.to_string(), label: label.to_string(), available, needs_tools_unsupported, model_lacks_tools: lacks_tools, heavy_harness, reason }
    };
    LOCAL_DRIVERS
        .iter()
        .map(|d| row(d.id, d.label, d.bin, launch::wiring_needs(d.runtime), d.needs_tools, d.heavy_harness))
        // vibe drives its model through tool calls like the rest: it sends its own tools
        // whatever its config says (3.1.5 to 3.2.3).
        .chain(std::iter::once(row("vibe", "Mistral (vibe)", "vibe", Ok(crate::services::local_drivers::VIBE_RUNTIME_NEEDS), true, false)))
        .collect()
}

/// The blocking body of [`list_local_drivers`].
fn local_drivers(model: Option<String>) -> Vec<LocalDriverInfo> {
    let has_launch = ollama_has_launch();
    // `None` — no model given, or Ollama couldn't say — means "don't filter".
    let tools = model
        .as_deref()
        .filter(|m| !m.trim().is_empty())
        .and_then(model_supports_tools);
    let model_lacks_tools = tools == Some(false);

    LOCAL_DRIVERS
        .iter()
        .map(|d| {
            // Both must hold: the agent itself is installed, and we have a wiring
            // path (ollama launch or a direct fallback). A driver whose binary is
            // missing (e.g. Droid) is no longer offered.
            let wireable = crate::commands::agents::binary_is_installed(d.bin)
                && ((d.launch_sub.is_some() && has_launch) || d.fallback.is_some());
            let (available, needs_tools_unsupported) =
                driver_verdict(d.needs_tools, wireable, model_lacks_tools);
            LocalDriverInfo {
                id: d.id.to_string(),
                label: d.label.to_string(),
                available,
                needs_tools_unsupported,
                model_lacks_tools,
                heavy_harness: d.heavy_harness,
                reason: None,
            }
        })
        .collect()
}

/// `(available, needs_tools_unsupported)` for one driver. Pure, so the rule the
/// menu depends on is testable without an Ollama: an agent is withheld **only**
/// when it is otherwise launchable and the model is positively known to lack
/// tools — `model_lacks_tools` is already the narrowed form of
/// [`model_supports_tools`]'s `Option`, so "couldn't tell" arrives here as
/// `false` and changes nothing.
fn driver_verdict(needs_tools: bool, wireable: bool, model_lacks_tools: bool) -> (bool, bool) {
    let blocked_by_model = needs_tools && model_lacks_tools;
    (wireable && !blocked_by_model, wireable && blocked_by_model)
}


/// Resolve how to drive the local Ollama `model` through `agent` (one of the
/// [`LOCAL_DRIVERS`] ids). Prefers `ollama launch <agent> --model <model>`; falls
/// back to a direct invocation when launch is unavailable. Errors when the agent
/// is unknown, or it is launch-only and `ollama launch` is missing. The model is
/// validated and passed as a discrete arg (no shell), so it can't inject.
///
/// `runtime_id` (`runtimeId`) names a saved runtime other than Ollama: the
/// driver's direct line there (`local_runtime::launch::launch_line`, never
/// `ollama launch` and never a URL). Refused on a hosted server.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn prepare_local_launch(agent: String, model: String, runtime_id: Option<String>) -> Result<LocalLaunchSpec, String> {
    if runtime_id.is_some() && crate::services::server::is_server() {
        return Err(crate::services::local_runtime::SERVER_REFUSED.to_string());
    }
    app_core::rt::try_blocking("launch", move || match runtime_id {
        None => local_launch(agent, model),
        Some(id) => crate::services::local_runtime::launch::launch_line(&agent, &model, &id),
    })
    .await
}

/// The blocking body of [`prepare_local_launch`]: capability reads against the
/// server and an `ollama launch --help`.
fn local_launch(agent: String, model: String) -> Result<LocalLaunchSpec, String> {
    validate_model_name(&model)?;
    let driver = LOCAL_DRIVERS
        .iter()
        .find(|d| d.id == agent)
        .ok_or_else(|| format!("unknown local driver: {agent}"))?;

    // The menu already withholds a tool-calling agent from a model that has no
    // `tools` capability, but the menu is a cache: it is built once and the
    // active model changes under it. Refusing here is what makes the guard true
    // rather than merely usually true — and the message has to name the fix,
    // because Ollama's own (`… does not support tools`) reaches the user as a
    // raw JSON error inside a terminal tab that then just sits there.
    if driver.needs_tools && model_supports_tools(&model) == Some(false) {
        return Err(no_tools_refusal(driver.label, &model));
    }

    // The second thing a model can refuse. Unlike `tools` this is not a reason
    // to withhold the agent — the agent runs fine, it just must not *ask* for
    // reasoning — so it changes the launch line instead of raising an error.
    let thinking = model_supports_thinking(&model);
    let extra = non_thinking_override(driver, thinking);

    if let Some(sub) = driver.launch_sub {
        // `ollama launch` is preferred, but an older one forwards nothing to
        // the agent, so it is not trusted to carry the reasoning-off override. When one is needed, the
        // direct invocation is the *only* working path, not a downgrade.
        if extra.is_empty() && ollama_has_launch() {
            return Ok(LocalLaunchSpec {
                cmd: "ollama".to_string(),
                args: vec![
                    "launch".to_string(),
                    sub.to_string(),
                    "--model".to_string(),
                    model,
                ],
            });
        }
    }

    let mut spec = fallback_spec(driver, &model, extra).ok_or_else(|| {
        format!(
            "{} can only drive a local model through `ollama launch`, which isn't \
             available. Update Ollama (v0.15+) to enable it.",
            driver.label
        )
    })?;

    // The other half of what `ollama launch` did for us. Best-effort by
    // construction: a catalog we could not write costs a warning and worse
    // context accounting, so it must never turn into a refusal to open the tab.
    if driver.wants_local_catalog {
        spec.args.extend(local_catalog_args(&model, thinking));
    }
    Ok(spec)
}



/// Return the per-model VIBE_HOME path: `~/.local/share/tabtivity/vibe_local/{alias}/`.
/// Each Ollama tab gets its own subdirectory so the configs are independent
/// and `active_model` is always unambiguous.
fn app_vibe_local_dir_for(alias: &str) -> Result<std::path::PathBuf, String> {
    Ok(crate::storage::home_share_dir()
        .join("vibe_local")
        .join(alias))
}

fn dirs_vibe_config() -> Result<std::path::PathBuf, String> {
    let vibe_home = std::env::var_os("VIBE_HOME")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| crate::paths::home_dir().join(".vibe"));
    Ok(vibe_home.join("config.toml"))
}

/// The `vibe` provider stanza. `api_base` follows `ollama_host`, because a
/// config file naming 11434 while Tabtivity's own reads go to 11500 is the same
/// class of bug as the setting doing nothing — it just fails one layer further
/// out, inside the agent, where the message is somebody else's.
fn ollama_provider_block() -> String {
    let base = ollama_addr().unwrap_or_else(|_| DEFAULT_OLLAMA_ADDR.to_string());
    crate::services::local_drivers::vibe_provider_block(&base)
}

fn ollama_model_block(model: &str, alias: &str) -> String {
    crate::services::local_drivers::vibe_model_block(model, alias)
}

#[cfg(all(test, unix))]
mod owned_server_tests {
    use super::*;

    /// The whole shutdown contract in one pass, deliberately as a single test:
    /// `OWNED_SERVER` is process-global, so two tests taking turns with it would
    /// race and each would occasionally reap the other's child.
    #[test]
    fn shutdown_reaps_only_a_server_this_run_started() {
        // The reap walks (and invalidates) the shared process-tree cache the
        // sysstat tests seed synthetic entries into — share their lock.
        let _cache_guard = crate::sysstat::lock_cache_for_test();

        // SAFETY: `kill(pid, 0)` probes existence without signalling.
        let alive = |pid: u32| unsafe { libc::kill(pid as libc::pid_t, 0) == 0 };

        // Nothing started → nothing stopped, and no panic on the empty slot.
        assert!(OWNED_SERVER.lock().unwrap().is_none());
        shutdown_owned_server();

        // Stand in for `ollama serve` + its runner child: the trailing `; true`
        // defeats the shell's exec optimization, so `sleep` is a real child of
        // the pid we recorded rather than the pid itself.
        let mut cmd = std::process::Command::new("sh");
        cmd.args(["-c", "sleep 300; true"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let leader = crate::paths::spawn_reaped(cmd).expect("spawn stand-in server");
        record_owned_server(OwnedServer::Process(leader));

        let mut child = None;
        for _ in 0..100 {
            crate::sysstat::invalidate_descendant_cache();
            if let Some(&pid) = crate::sysstat::descendant_pids(&[leader])
                .iter()
                .find(|&&p| p != leader)
            {
                child = Some(pid);
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        let child = child.expect("the stand-in server should have spawned a child");

        shutdown_owned_server();

        // The subtree is gone — the leader *and* the child holding the weights.
        for pid in [leader, child] {
            let mut gone = false;
            for _ in 0..250 {
                if !alive(pid) {
                    gone = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            assert!(gone, "pid {pid} must not outlive the app");
        }

        // Ownership is consumed, so a second teardown pass cannot signal a pid
        // the OS has since handed to somebody else.
        assert!(OWNED_SERVER.lock().unwrap().is_none());
    }
}

pub mod hf;

/// Search the Hugging Face Hub's GGUF repos, one page at a time (body in
/// [`hf::search_huggingface_models_in`]). Declared here, not in `hf.rs`, so the
/// core dispatcher's generator sees it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn search_huggingface_models(
    query: String,
    sort: String,
    cursor: Option<String>,
) -> Result<hf::HfSearchPage, String> {
    hf::search_huggingface_models_in(query, sort, cursor).await
}

/// Ollama's public key, for a gated Hugging Face repo ([`hf::OllamaPublicKey`]).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn ollama_public_key() -> hf::OllamaPublicKey {
    app_core::rt::spawn_blocking(hf::ollama_public_key_blocking)
        .await
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod phone_control_tests {
    use super::*;

    /// The body shape the live server (0.34.4) answers, trimmed.
    const PS_BODY: &str = r#"{"models":[{"name":"nemotron-3.5-lightning:30b","model":"nemotron-3.5-lightning:30b","size":26783818710,"digest":"e7a6","details":{"parameter_size":"32.9B","quantization_level":"Q4_K_M"},"expires_at":"2319-01-14T10:20:46.070730299+01:00","size_vram":26783818710,"context_length":262144},{"name":"qwen3:8b","size":7100000000,"size_vram":0}]}"#;

    fn at(s: &str) -> chrono::DateTime<chrono::Utc> {
        chrono::DateTime::parse_from_rfc3339(s).unwrap().with_timezone(&chrono::Utc)
    }

    #[test]
    fn ps_entries_reads_name_size_vram_and_expiry() {
        let ps = ps_entries(PS_BODY);
        assert_eq!(ps.len(), 2);
        assert_eq!(
            ps["nemotron-3.5-lightning:30b"],
            PsEntry {
                vram: 26_783_818_710,
                size: 26_783_818_710,
                expires_at: Some("2319-01-14T10:20:46.070730299+01:00".into()),
                context_length: Some(262_144),
            }
        );
        assert_eq!(
            ps["qwen3:8b"],
            PsEntry { vram: 0, size: 7_100_000_000, expires_at: None, context_length: None }
        );
        assert!(ps_entries("garbage").is_empty());
        assert!(ps_entries(r#"{"models":[]}"#).is_empty());
    }

    #[test]
    fn keep_alive_tells_pinned_from_a_countdown() {
        let now = at("2026-10-04T12:00:00Z");
        // `keep_alive: -1`, as the live server reports it.
        assert_eq!(
            keep_alive_of(Some("2319-01-14T10:20:46.070730299+01:00"), now),
            (true, None)
        );
        assert_eq!(keep_alive_of(Some("2026-10-04T12:04:00Z"), now), (false, Some(240)));
        assert_eq!(
            keep_alive_of(Some("2026-10-04T14:04:00+02:00"), now),
            (false, Some(240)),
            "the offset is honoured"
        );
        assert_eq!(keep_alive_of(Some("2026-10-04T11:59:00Z"), now), (false, None));
        assert_eq!(keep_alive_of(None, now), (false, None));
        assert_eq!(keep_alive_of(Some("soon"), now), (false, None));
    }

    const TAGS_BODY: &str = r#"{"models":[
        {"name":"llama3:latest","model":"llama3:latest","size":1},
        {"name":"qwen3.5:9b","model":"qwen3.5:9b","size":2},
        {"name":"hf.co/u/m:q4","size":3},
        {"name":"reg.example:5000/ns/m:latest","size":5},
        {"name":"gpt-oss:120b-cloud","remote_model":"gpt-oss:120b","remote_host":"https://ollama.com:443","size":4}
    ]}"#;

    #[test]
    fn installed_match_is_exact_or_latest_never_a_prefix() {
        assert_eq!(installed_match(TAGS_BODY, "qwen3.5:9b"), Ok("qwen3.5:9b".into()));
        assert_eq!(installed_match(TAGS_BODY, "hf.co/u/m:q4"), Ok("hf.co/u/m:q4".into()));
        // An untagged name means `:latest`, and the listed spelling comes back.
        assert_eq!(installed_match(TAGS_BODY, "llama3"), Ok("llama3:latest".into()));
        assert_eq!(installed_match(TAGS_BODY, "llama3:latest"), Ok("llama3:latest".into()));
        // A registry port is not a tag.
        assert_eq!(
            installed_match(TAGS_BODY, "reg.example:5000/ns/m"),
            Ok("reg.example:5000/ns/m:latest".into())
        );
        assert_eq!(installed_match(TAGS_BODY, "hf.co/u/m"), Err("model_not_installed"));
        // No prefix match, in either direction.
        assert_eq!(installed_match(TAGS_BODY, "qwen3"), Err("model_not_installed"));
        assert_eq!(installed_match(TAGS_BODY, "qwen3.5"), Err("model_not_installed"));
        assert_eq!(installed_match(TAGS_BODY, "llama3:8b"), Err("model_not_installed"));
        assert_eq!(installed_match(TAGS_BODY, "mistral"), Err("model_not_installed"));
        // A cloud model is listed but has nothing here to load.
        assert_eq!(installed_match(TAGS_BODY, "gpt-oss:120b-cloud"), Err("model_not_local"));
        // An unreadable list fails closed.
        assert_eq!(installed_match("garbage", "llama3"), Err("model_not_installed"));
        assert_eq!(installed_match("{}", "llama3"), Err("model_not_installed"));
    }

    #[test]
    fn remote_entries_name_a_remote() {
        assert!(is_remote_entry(&serde_json::json!({"name":"a","remote_host":"https://x"})));
        assert!(is_remote_entry(&serde_json::json!({"name":"a","remote_model":"b"})));
        assert!(!is_remote_entry(&serde_json::json!({"name":"a"})));
        assert!(!is_remote_entry(&serde_json::json!({"name":"a","remote_host":""})));
        assert!(!is_remote_entry(&serde_json::json!({"name":"a","remote_host":null})));
        // The tag alone is enough, whatever the list leaves out.
        assert!(is_remote_entry(&serde_json::json!({"name":"gpt-oss:120b-cloud"})));
    }

    #[test]
    fn cloud_names_are_judged_by_their_tag() {
        for name in ["gpt-oss:120b-cloud", "qwen3-coder:cloud", "ns/m:480B-CLOUD", " deepseek-v3.1:671b-cloud "] {
            assert!(is_cloud_name(name), "{name}");
        }
        for name in ["llama3", "llama3:latest", "cloud", "my-cloud", "cloudy:7b", "reg.example:5000/cloud/m", "m@sha256:abc-cloud"] {
            assert!(!is_cloud_name(name), "{name}");
        }
    }

    /// Gap 25: only a listed model with no remote is local; a cloud model,
    /// an unlisted one and an unreadable or absent list are refused.
    #[test]
    fn a_model_is_local_only_when_the_list_says_so() {
        assert_eq!(model_is_local_in(Ok(TAGS_BODY), "llama3"), Ok(()));
        assert_eq!(model_is_local_in(Ok(TAGS_BODY), "qwen3.5:9b"), Ok(()));
        assert_eq!(model_is_local_in(Ok(TAGS_BODY), "gpt-oss:120b-cloud"), Err("model_not_local"));
        // A cloud entry copied under a plain name: the list's fields decide.
        let copied = r#"{"models":[{"name":"mine:latest","remote_host":"https://ollama.com:443","remote_model":"gpt-oss:120b"}]}"#;
        assert_eq!(model_is_local_in(Ok(copied), "mine"), Err("model_not_local"));
        // The tag refuses before the list is consulted at all.
        assert_eq!(model_is_local_in(Err(MODEL_NOT_RUNNING), "kimi-k2:1t-cloud"), Err("model_not_local"));
        assert_eq!(model_is_local_in(Ok(TAGS_BODY), "mistral"), Err("model_not_installed"));
        assert_eq!(model_is_local_in(Ok(""), "llama3"), Err("model_not_installed"), "an empty body fails closed");
        assert_eq!(model_is_local_in(Ok(r#"{"models":[]}"#), "llama3"), Err("model_not_installed"));
        // A broken-off or timed-out read is "not running", not "not installed".
        assert_eq!(model_is_local_in(Err("read: reset"), "llama3"), Err(MODEL_NOT_RUNNING));
        assert_eq!(model_is_local_in(Err("read: Resource temporarily unavailable (os error 11)"), "llama3"), Err(MODEL_NOT_RUNNING));
        assert_eq!(model_is_local_in(Err("write: Broken pipe"), "llama3"), Err(MODEL_NOT_RUNNING));
        assert_eq!(model_is_local_in(Err(MODEL_NOT_RUNNING), "llama3"), Err(MODEL_NOT_RUNNING));
        // An error the server sent is still a list that could not be read.
        assert_eq!(model_is_local_in(Err("HTTP 500"), "llama3"), Err("model_not_installed"));
    }

    /// Step 5 review: a tab's model whose alias another installed model shares
    /// (its Vibe home and taint are keyed by the alias) is refused; the mail
    /// assistant, which names its model directly, is not affected.
    #[test]
    fn a_tab_model_sharing_its_alias_with_another_installed_model_is_refused() {
        let tags = r#"{"models":[{"name":"a:b-c"},{"name":"a-b:c"},{"name":"solo:7b"},{"name":"x-y:latest"},{"name":"x:y"}]}"#;
        assert_eq!(tab_model_is_local_in(Ok(tags), "a:b-c"), Err(MODEL_ALIAS_SHARED));
        assert_eq!(tab_model_is_local_in(Ok(tags), "a-b:c"), Err(MODEL_ALIAS_SHARED));
        assert_eq!(model_is_local_in(Ok(tags), "a:b-c"), Ok(()));
        assert_eq!(tab_model_is_local_in(Ok(tags), "solo:7b"), Ok(()));
        // `x-y:latest` answers to `x-y` as well, which is `x:y`'s alias.
        assert_eq!(tab_model_is_local_in(Ok(tags), "x:y"), Err(MODEL_ALIAS_SHARED));
        assert_eq!(tab_model_is_local_in(Ok(tags), "x-y"), Err(MODEL_ALIAS_SHARED));
        // A local model named like a cloud model's alias: refused.
        let cloud_twin = r#"{"models":[{"name":"gpt-oss-120b-cloud:latest"},{"name":"gpt-oss:120b-cloud","remote_host":"https://ollama.com:443"}]}"#;
        assert_eq!(tab_model_is_local_in(Ok(cloud_twin), "gpt-oss-120b-cloud:latest"), Ok(()));
        assert_eq!(tab_model_is_local_in(Ok(cloud_twin), "gpt-oss-120b-cloud"), Err(MODEL_ALIAS_SHARED));
        // The base rules still come first.
        assert_eq!(tab_model_is_local_in(Ok(tags), "mistral"), Err("model_not_installed"));
        assert_eq!(tab_model_is_local_in(Err("read: timed out"), "solo:7b"), Err(MODEL_NOT_RUNNING));
        test_tags::set(Some(tags));
        assert_eq!(tab_model_is_local_at("127.0.0.1:11434", "a:b-c"), Err(MODEL_ALIAS_SHARED));
        assert_eq!(model_is_local_at("127.0.0.1:11434", "a:b-c"), Ok(()));
        test_tags::set(None);
    }

    #[test]
    fn a_listener_nobody_vouches_for_is_not_a_server_that_is_not_running() {
        let refused = format!("{LISTENER_REFUSED}: another account (uid 1002) is listening");
        assert_eq!(model_is_local_in(Err(&refused), "llama3"), Err(LISTENER_REFUSED));
        assert_eq!(tab_model_is_local_in(Err(&refused), "llama3"), Err(LISTENER_REFUSED));
        assert!(!is_transport_failure(&refused));
    }

    #[test]
    fn the_owner_gate_judges_loopback_listeners_only() {
        // Another machine, and a port nobody listens on: nothing to judge.
        assert_eq!(owner_gate("gpu-box.example:11434"), Ok(()));
        // A port nothing can listen on while this test runs: the local end of a
        // live connection. The kernel refuses to bind a listener there (the
        // connected socket has no SO_REUSEADDR), so no parallel test or other
        // process can take it between the pick and the probe. A port freed by
        // dropping a listener could be taken, and a listener that came and went
        // in between read as an unidentifiable holder.
        let peer = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let held = std::net::TcpStream::connect(peer.local_addr().unwrap()).unwrap();
        let port = held.local_addr().unwrap().port();
        assert_eq!(owner_gate(&format!("127.0.0.1:{port}")), Ok(()));
        drop((held, peer));
        // This test process's own listener, in its own namespace, passes.
        let own = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        assert_eq!(owner_gate(&format!("127.0.0.1:{}", own.local_addr().unwrap().port())), Ok(()));
    }

    /// B1: a completion asks the owner gate before its client exists, so a
    /// refused listener never sees a connection, let alone the source text.
    #[test]
    fn a_completion_asks_the_owner_gate_before_it_connects() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let settings = crate::schema::Settings { ollama_host: Some(addr.clone()), ..Default::default() };
        let asked = std::cell::RefCell::new(Vec::new());
        let refusing = |a: &str| -> Result<String, String> {
            asked.borrow_mut().push(a.to_string());
            Err(format!("{LISTENER_REFUSED}: another account (uid 1002) is listening"))
        };
        let never = |_: &str, _: &str| -> Option<String> { panic!("an unlocked project asks no locality") };
        for project in [None, Some("p1")] {
            let err = completion_endpoint(&settings, false, project, "coder", &never, &refusing).unwrap_err();
            assert!(err.starts_with(LISTENER_REFUSED), "{err}");
        }
        assert_eq!(*asked.borrow(), vec![addr.clone(), addr.clone()]);
        assert_eq!(
            listener.accept().map(|_| ()).unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock,
            "the refused listener was never connected to"
        );

        // A passing gate hands the address to dial on; a locked project's
        // refusal comes first and the gate is not asked at all.
        let pinned = |_: &str| -> Result<String, String> { Ok("[::1]:1".into()) };
        assert_eq!(completion_endpoint(&settings, false, None, "coder", &never, &pinned), Ok((addr.clone(), "[::1]:1".to_string())));
        let refuse_locked = |_: &str, m: &str| Some(format!("refused {m}"));
        let gate_unasked = |_: &str| -> Result<String, String> { panic!("refused before the gate") };
        assert_eq!(
            completion_endpoint(&settings, true, Some("p1"), "big:cloud", &refuse_locked, &gate_unasked),
            Err("refused big:cloud".into())
        );
    }

    #[test]
    fn locality_verdicts_are_kept_a_minute_and_failures_not_at_all() {
        let mut cache = LocalityCache::default();
        let t0 = Instant::now();
        cache.put("127.0.0.1:11434", "llama3", false, t0, Ok(()));
        cache.put("127.0.0.1:11434", "big:cloud", false, t0, Err("model_not_local"));
        cache.put("127.0.0.1:11434", "gone", false, t0, Err("model_not_installed"));
        cache.put("127.0.0.1:11434", "down", false, t0, Err(MODEL_NOT_RUNNING));
        cache.put("127.0.0.1:11434", "twin", true, t0, Err(MODEL_ALIAS_SHARED));
        assert_eq!(cache.get("127.0.0.1:11434", "llama3", false, t0 + Duration::from_secs(59)), Some(Ok(())));
        assert_eq!(cache.get("127.0.0.1:11434", "big:cloud", false, t0), Some(Err("model_not_local")));
        assert_eq!(cache.get("127.0.0.1:11434", "gone", false, t0), None);
        assert_eq!(cache.get("127.0.0.1:11434", "down", false, t0), None);
        assert_eq!(cache.get("127.0.0.1:11434", "twin", true, t0), None, "a shared alias is asked again");
        assert_eq!(cache.get("127.0.0.1:11434", "llama3", true, t0), None, "the tab rule is kept apart");
        assert_eq!(cache.get("127.0.0.1:11500", "llama3", false, t0), None, "per endpoint");
        assert_eq!(cache.get("127.0.0.1:11434", "llama3", false, t0 + LOCALITY_TTL), None, "expired");
    }

    #[test]
    fn the_test_tags_hook_fails_closed_until_set() {
        assert_eq!(model_is_local_at("127.0.0.1:11434", "llama3"), Err(MODEL_NOT_RUNNING));
        test_tags::set(Some(TAGS_BODY));
        assert_eq!(model_is_local_at("127.0.0.1:11434", "llama3"), Ok(()));
        assert_eq!(model_is_local_at("127.0.0.1:11434", "gpt-oss:120b-cloud"), Err("model_not_local"));
        test_tags::set(None);
        assert_eq!(model_is_local_at("127.0.0.1:11434", "llama3"), Err(MODEL_NOT_RUNNING));
    }

    #[test]
    fn server_kind_judges_the_resolved_literal() {
        for local in ["127.0.0.1:11434", "localhost:11434", "[::1]:11434", "127.0.0.1:11500"] {
            assert_eq!(server_kind(local), "local", "{local}");
        }
        for remote in ["192.0.2.7:11434", "gpu-box:11434", "[2001:db8::1]:11434"] {
            assert_eq!(server_kind(remote), "remote", "{remote}");
        }
        // What the resolver hands over for the default and for bind-all.
        assert_eq!(server_kind(&resolve_ollama_addr(None, false).unwrap()), "local");
        assert_eq!(server_kind(&resolve_ollama_addr(Some("0.0.0.0:11434"), false).unwrap()), "local");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn an_unattended_start_never_asks_for_a_password() {
        assert!(systemctl_start_args(false).contains(&"--no-ask-password"));
        assert!(!systemctl_start_args(true).contains(&"--no-ask-password"));
        for ask in [false, true] {
            assert!(systemctl_start_args(ask).ends_with(&["start", "ollama"]));
        }
    }

    #[test]
    fn a_phone_load_claim_dedupes_and_releases_on_drop() {
        let model = "phone-claim-test:1b";
        let first = PhoneLoadClaim::claim(model).expect("a free model can be claimed");
        assert!(PhoneLoadClaim::claim(model).is_none(), "a running load is not started twice");
        let other = PhoneLoadClaim::claim("phone-claim-test:2b");
        assert!(other.is_some(), "claims are per model");
        drop(first);
        assert!(
            PhoneLoadClaim::claim(model).is_some(),
            "the entry goes with the claim, whatever ended the load"
        );

        // A panicking load thread releases it too.
        let claim = PhoneLoadClaim::claim(model).unwrap();
        let _ = std::thread::spawn(move || {
            let _claim = claim;
            panic!("load blew up");
        })
        .join();
        assert!(PhoneLoadClaim::claim(model).is_some());
    }
}
