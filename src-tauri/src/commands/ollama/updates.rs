//! Update checks: a newer version of an installed model, and of Ollama itself.

use super::{
    hf, list_ollama_models_detailed, ollama_installed, ollama_shadowing_copy, ollama_upgrade_cmd, registry_ref,
};
use crate::services::agent_latest;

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
pub(super) fn header_value(head: &str, name: &str) -> Option<String> {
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
pub(super) fn wanted_updates(models: Vec<(String, String)>) -> Vec<OllamaModelUpdate> {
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
    /// on Windows, the install script elsewhere (it upgrades in place), or
    /// the owning package manager's. Empty with `shadowing_copy`.
    pub install_cmd: String,
    /// The program in use when no upgrade here would change it (Linux).
    pub shadowing_copy: String,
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
pub(super) fn parse_version(text: &str) -> Option<String> {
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
pub(super) fn installed_version(text: &str) -> Option<String> {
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
pub(super) fn server_version(text: &str) -> Option<String> {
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
pub(super) fn version_is_newer(candidate: &str, current: &str) -> Option<bool> {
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
            install_cmd: ollama_upgrade_cmd(),
            shadowing_copy: ollama_shadowing_copy().map(|p| p.display().to_string()).unwrap_or_default(),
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
pub(super) fn winget_show_version(text: &str) -> Option<String> {
    let (_, after) = text.split_once("[Ollama.Ollama]")?;
    parse_version(after)
}

/// Fold a stored check into `status`, compared against the version installed
/// now — so an upgrade made since the check never shows as still pending.
pub(super) fn apply_checked(status: &mut OllamaVersionStatus, checked: &agent_latest::Checked) {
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
