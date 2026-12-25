use std::time::{Duration, Instant};

// The Ollama client (endpoint, owner gate, HTTP, capability and locality
// reads) lives in `services::ollama_client`, the local-driver launch lines in
// `services::local_drivers` (S5); re-exported for the commands and their tests.
pub(crate) use crate::services::local_drivers::*;
pub(crate) use crate::services::ollama_client::*;

// The parts of this module. Every name keeps resolving here, for the commands,
// the generated dispatcher and the other callers.
mod completion;
mod gpu;
mod loads;
mod local_agents;
mod pulls;
mod registry;
mod server;
mod service_settings;
mod updates;
pub use completion::*;
pub use gpu::*;
pub use loads::*;
pub use local_agents::*;
pub use pulls::*;
pub use registry::*;
pub use server::*;
pub use service_settings::*;
pub use updates::*;
// Named, because `services::ollama_client` (glob above) has functions of the
// same names: the raw settings these two check.
use service_settings::{configured_keep_alive, configured_kv_cache_type};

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

mod brew_service;
mod desktop_app;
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
