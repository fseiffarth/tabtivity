//! Each agent CLI's model list, as the CLI itself prints it outside any session.
//!
//! A model sheet listed what a session's own picker had drawn before
//! (`services::model_rows`), and that is kept per scope and per CLI build: a
//! new project, or every CLI update, started from nothing, and OpenCode's
//! picker, a scroll box over every connected provider's catalog, takes seconds
//! to walk. This keeps one list per CLI instead, which the CLI prints on its
//! own (`opencode models`, `codex debug models`), run in Tabtivity's probe home
//! (`agent_registry::into_probe_fence`: the stored logins, no hooks, no global
//! layer, in the probe fence) the way the `/usage` and `--version` probes run. No agent's screen or writable home is read, so no scope's agent
//! can plant a row in another scope's sheet (gap 95 stays closed).
//!
//! Refreshed in the background each time a tab of the CLI opens
//! ([`refresh`]: one run per CLI at a time, at most one per
//! [`MIN_INTERVAL`]); kept across CLI updates, since the live picker is still
//! the authority: a sheet lists these rows only until the picker is drawn,
//! and a row tapped before then is answered in the live picker by its label, or
//! not at all. Cache, not truth — deleting the file costs one slower sheet.
//! AppHandle-free.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::services::model_rows::Row;

/// The CLIs that print their model list without a session, and how.
fn listing_args(agent: &str) -> Option<&'static [&'static str]> {
    match agent {
        // `--standalone`: a private server that ends with the command, never
        // OpenCode's background service.
        "opencode" => Some(&["models", "--standalone"]),
        "codex" => Some(&["debug", "models"]),
        _ => None,
    }
}

/// Whether `agent` (a registry id or binary name) has a listing to refresh.
pub fn supported(agent: &str) -> bool {
    crate::services::agent_registry::find_spec_by_id_or_bin(agent).is_some_and(|spec| listing_args(spec.id).is_some())
}

/// How soon after a run the next tab of the same CLI runs it again: a relaunch
/// that restores ten OpenCode tabs runs it once.
const MIN_INTERVAL: Duration = Duration::from_secs(5 * 60);
/// OpenCode loads its providers before it prints (seconds on a cold start).
const LIST_TIMEOUT: Duration = Duration::from_secs(90);
/// Codex's catalog carries each model's instructions (about 1 MiB in 0.173).
const MAX_OUTPUT: u64 = 16 * 1024 * 1024;
const MAX_ROWS: usize = 600;
const MAX_LABEL: usize = 200;
const MAX_DESCRIPTION: usize = 400;
const MAX_LEVELS: usize = 16;

/// One reasoning level a model offers, as its picker names it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Level {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// The reasoning levels of one model: `id` is the name the session's status
/// line prints (Codex's slug), `label` the picker's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelLevels {
    pub id: String,
    pub label: String,
    pub levels: Vec<Level>,
}

/// One CLI's list.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    /// Unix seconds of the run that printed it.
    pub fetched: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub rows: Vec<Row>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<ModelLevels>,
}

type Store = HashMap<String, Catalog>;

/// `<state_dir>/model_catalog.json`.
pub fn store_path() -> PathBuf {
    crate::storage::state_dir().join("model_catalog.json")
}

fn clip(text: &str, max: usize) -> String {
    text.trim().chars().take(max).collect()
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The list kept for `agent` (a registry id).
pub fn catalog_in(path: &Path, agent: &str) -> Option<Catalog> {
    let mut store: Store = crate::storage::read_json(path).ok()?;
    store.remove(agent).filter(|catalog| !catalog.rows.is_empty())
}

fn keep_in(path: &Path, agent: &str, catalog: Catalog) -> Result<(), String> {
    if catalog.rows.is_empty() {
        return Ok(());
    }
    crate::storage::patch_json(path, Store::new(), |store| {
        store.insert(agent.to_string(), catalog);
        Ok(())
    })
}

/// `opencode models`: one `provider/model` per line. The picker names a row
/// by the model's display name, which this output lacks; the row carries the
/// model id and its provider, and a tap on it is matched to the live row by
/// the words they share (`modelRows` `liveModelPick`).
pub fn opencode_catalog(stdout: &str) -> Catalog {
    let mut seen = HashSet::new();
    let rows = stdout
        .lines()
        .map(str::trim)
        .filter_map(|line| {
            let (provider, model) = line.split_once('/')?;
            let plain = |part: &str| {
                !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || "._-:@+".contains(c))
            };
            let ok = plain(provider) && !model.is_empty() && !model.chars().any(|c| c.is_whitespace() || c.is_control());
            (ok && seen.insert(line.to_string())).then(|| Row {
                label: clip(model, MAX_LABEL),
                description: Some(clip(provider, MAX_DESCRIPTION)),
                number: None,
                unavailable: false,
            })
        })
        .take(MAX_ROWS)
        .collect();
    Catalog { fetched: now_secs(), title: Some("Select model".to_string()), rows, efforts: Vec::new() }
}

/// The name Codex's picker gives a reasoning level.
fn codex_level_label(effort: &str) -> String {
    match effort {
        "xhigh" => "Extra high".to_string(),
        other => {
            let mut chars = other.chars();
            chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
        }
    }
}

/// `codex debug models`: the catalog as JSON. Only the models Codex lists in
/// its picker (`visibility: "list"`), by display name, with their reasoning
/// levels.
pub fn codex_catalog(stdout: &str) -> Option<Catalog> {
    let value: serde_json::Value = serde_json::from_str(stdout.trim()).ok()?;
    let mut rows = Vec::new();
    let mut efforts = Vec::new();
    for model in value.get("models")?.as_array()? {
        if model.get("visibility").and_then(|v| v.as_str()) != Some("list") {
            continue;
        }
        let Some(slug) = model.get("slug").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let label = model.get("display_name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).unwrap_or(slug);
        let label = clip(label, MAX_LABEL);
        if rows.iter().any(|row: &Row| row.label == label) {
            continue;
        }
        let description = model.get("description").and_then(|v| v.as_str()).map(|d| clip(d, MAX_DESCRIPTION)).filter(|d| !d.is_empty());
        let levels: Vec<Level> = model
            .get("supported_reasoning_levels")
            .and_then(|v| v.as_array())
            .into_iter()
            .flatten()
            .filter_map(|level| {
                let effort = level.get("effort")?.as_str()?.trim();
                (!effort.is_empty() && effort.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then(|| Level {
                    label: clip(&codex_level_label(effort), MAX_LABEL),
                    description: level.get("description").and_then(|v| v.as_str()).map(|d| clip(d, MAX_DESCRIPTION)).filter(|d| !d.is_empty()),
                })
            })
            .take(MAX_LEVELS)
            .collect();
        if !levels.is_empty() {
            efforts.push(ModelLevels { id: clip(slug, MAX_LABEL), label: label.clone(), levels });
        }
        rows.push(Row { label, description, number: None, unavailable: false });
        if rows.len() == MAX_ROWS {
            break;
        }
    }
    Some(Catalog { fetched: now_secs(), title: Some("Select Model and Effort".to_string()), rows, efforts })
}

/// What `agent`'s listing printed, as its list.
fn parse(agent: &str, stdout: &str) -> Option<Catalog> {
    match agent {
        "opencode" => Some(opencode_catalog(stdout)),
        "codex" => codex_catalog(stdout),
        _ => None,
    }
}

/// The CLIs whose listing runs now, and when each last started one.
fn running() -> &'static Mutex<HashMap<&'static str, (bool, Instant)>> {
    static RUNNING: std::sync::OnceLock<Mutex<HashMap<&'static str, (bool, Instant)>>> = std::sync::OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whether `catalog` was printed within [`MIN_INTERVAL`].
fn fresh(catalog: &Catalog) -> bool {
    now_secs().saturating_sub(catalog.fetched) < MIN_INTERVAL.as_secs()
}

/// Whether a run may start for `agent` now: none running and none started in
/// this process within [`MIN_INTERVAL`].
fn claim(agent: &'static str) -> bool {
    let mut running = running().lock().unwrap_or_else(|e| e.into_inner());
    if let Some((busy, at)) = running.get(agent) {
        if *busy || at.elapsed() < MIN_INTERVAL {
            return false;
        }
    }
    running.insert(agent, (true, Instant::now()));
    true
}

/// The run is over; `ran`: it asked the CLI, so the interval holds. A run
/// that never asked leaves the next tab free to.
fn release(agent: &'static str, ran: bool) {
    let mut running = running().lock().unwrap_or_else(|e| e.into_inner());
    if ran {
        if let Some(entry) = running.get_mut(agent) {
            entry.0 = false;
        }
    } else {
        running.remove(agent);
    }
}

/// A tab of `agent` opened in `project` (none: a box, the root): run the CLI's
/// listing in the background, unless it ran lately or is running. Not for a
/// local-models-only project's tab: the listing asks the CLI's providers.
/// Never waits, so it may sit on a spawn's path; a failure leaves the kept
/// list as it was.
pub fn refresh(agent: &str, project: Option<&str>) {
    if crate::services::ai_switch::is_off() {
        return;
    }
    let Some(spec) = crate::services::agent_registry::find_spec_by_id_or_bin(agent) else { return };
    let Some(args) = listing_args(spec.id) else { return };
    if !claim(spec.id) {
        return;
    }
    let project = project.map(str::to_string);
    app_core::rt::spawn(async move {
        let path = store_path();
        let checked = {
            let path = path.clone();
            app_core::rt::spawn_blocking(move || {
                !crate::services::agent_privacy::completion_locked(project.as_deref())
                    && !catalog_in(&path, spec.id).is_some_and(|kept| fresh(&kept))
            })
            .await
            .unwrap_or(false)
        };
        if !checked {
            release(spec.id, false);
            return;
        }
        if let Ok(stdout) = list(spec, args).await {
            if let Some(catalog) = parse(spec.id, &stdout) {
                let id = spec.id;
                let _ = app_core::rt::spawn_blocking(move || keep_in(&path, id, catalog)).await;
            }
        }
        // A failed run keeps the kept list; the next tab past the interval tries again.
        release(spec.id, true);
    });
}

/// The listing's standard output. The probe's spawn shape
/// (`agent_registry::probe_agent_version`): argv, stdin closed, its own
/// process group, reaped on timeout, the warm-up folder as cwd, in the probe fence.
async fn list(spec: &'static crate::services::agent_registry::AgentSpec, args: &[&str]) -> Result<String, String> {
    use tokio::io::AsyncReadExt;
    use crate::services::agent_registry as registry;

    let program = registry::resolve_spec_path(spec).ok_or_else(|| format!("{} is not installed", spec.label))?;
    let cwd = registry::warmup_dir()?;
    let mut std_cmd = crate::paths::command_no_window(&program);
    std_cmd.args(args).current_dir(&cwd);
    let std_cmd = registry::into_probe_fence(std_cmd, spec, &cwd).await?;
    let mut cmd = tokio::process::Command::from(std_cmd);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        cmd.process_group(0);
    }
    let run = async {
        let mut child = cmd.spawn().map_err(|e| format!("cannot start {}: {e}", program.display()))?;
        let mut stdout = child.stdout.take().ok_or("no output")?;
        let mut bytes = Vec::new();
        (&mut stdout).take(MAX_OUTPUT + 1).read_to_end(&mut bytes).await.map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_OUTPUT {
            return Err("the listing printed more than a model list".to_string());
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("the listing ended with {status}"));
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    };
    tokio::time::timeout(LIST_TIMEOUT, run)
        .await
        .map_err(|_| format!("{} did not list its models within {}s", spec.label, LIST_TIMEOUT.as_secs()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_lines_become_rows_with_their_provider() {
        let out = "opencode/seaglass-alpha-free\nollama/qwen3.5:9b\n\nWARN something\nopencode/seaglass-alpha-free\nbad line/with space\n";
        let catalog = opencode_catalog(out);
        let rows: Vec<(&str, Option<&str>)> = catalog.rows.iter().map(|r| (r.label.as_str(), r.description.as_deref())).collect();
        assert_eq!(rows, vec![("seaglass-alpha-free", Some("opencode")), ("qwen3.5:9b", Some("ollama"))]);
        assert_eq!(catalog.title.as_deref(), Some("Select model"));
    }

    #[test]
    fn codex_lists_only_picker_models_with_their_levels() {
        let out = serde_json::json!({"models": [
            {"slug": "gpt-6-sol", "display_name": "GPT-6-Sol", "description": "Frontier", "visibility": "list",
             "supported_reasoning_levels": [{"effort": "low", "description": "Fast"}, {"effort": "xhigh"}]},
            {"slug": "codex-auto-review", "display_name": "Codex Auto Review", "visibility": "hide"},
            {"slug": "gpt-5.5", "visibility": "list"},
        ]})
        .to_string();
        let catalog = codex_catalog(&out).expect("a catalog");
        let labels: Vec<&str> = catalog.rows.iter().map(|r| r.label.as_str()).collect();
        assert_eq!(labels, vec!["GPT-6-Sol", "gpt-5.5"]);
        assert_eq!(catalog.rows[0].description.as_deref(), Some("Frontier"));
        assert_eq!(catalog.efforts.len(), 1);
        assert_eq!(catalog.efforts[0].id, "gpt-6-sol");
        let levels: Vec<&str> = catalog.efforts[0].levels.iter().map(|l| l.label.as_str()).collect();
        assert_eq!(levels, vec!["Low", "Extra high"]);
        assert!(codex_catalog("not json").is_none());
    }

    #[test]
    fn a_kept_list_round_trips_and_an_empty_one_is_not_kept() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().join("model_catalog.json");
        keep_in(&path, "opencode", Catalog::default()).expect("no-op");
        assert!(catalog_in(&path, "opencode").is_none());
        let catalog = opencode_catalog("opencode/big-pickle\n");
        keep_in(&path, "opencode", catalog.clone()).expect("kept");
        assert_eq!(catalog_in(&path, "opencode"), Some(catalog));
        assert!(catalog_in(&path, "codex").is_none());
    }

    #[test]
    fn a_run_is_claimed_once_per_interval() {
        assert!(fresh(&Catalog { fetched: now_secs(), ..Catalog::default() }));
        assert!(!fresh(&Catalog { fetched: now_secs() - MIN_INTERVAL.as_secs() - 1, ..Catalog::default() }));
        assert!(claim("test-claim"));
        assert!(!claim("test-claim"), "one run at a time");
        release("test-claim", true);
        assert!(!claim("test-claim"), "and not again within the interval");
        assert!(claim("test-unrun"));
        release("test-unrun", false);
        assert!(claim("test-unrun"), "a run that never asked frees the next tab");
    }

    #[test]
    fn only_listing_clis_are_supported() {
        assert!(listing_args("opencode").is_some());
        assert!(listing_args("codex").is_some());
        assert!(listing_args("claude").is_none());
    }
}
