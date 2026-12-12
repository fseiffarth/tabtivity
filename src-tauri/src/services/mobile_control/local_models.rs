//! Local models from the phone (`docs/done/mobile_local_model_control_plan.md`):
//! the sidecar's half of listing the desktop's Ollama models and loading,
//! unloading or starting them.
//!
//! On a desktop all the work runs in the window, over the desktop bridge
//! (`lib/mobileLocalModels.ts`), so every desktop surface shows a load the
//! phone started. The sidecar never talks to Ollama itself and has no headless
//! answer: with no window, the phone is told to open the app. A server daemon
//! has no window and answers itself ([`answer_here`], the bridge ported) —
//! for the administrator's phone only, since the shared Ollama is theirs
//! (hosted plan §3.3); every other account's phone is refused. What it does
//! here is refuse early — the host-wide switch, any action but load / unload /
//! start, a malformed model name — and shape the window's answer before it
//! crosses: model names and the listed fields only, never a path, a command or
//! an error's text.
//!
//! Downloading, updating and deleting stay desktop-only. There is no route,
//! request variant or bridge path for them; a `pull` is refused here as
//! `unsupported_action` and cannot be deserialized as a
//! [`LocalModelAction`] on either side.
//!
//! The saved runtimes besides Ollama (`docs/local_runtimes_plan.md`, Phase 5)
//! ride the same answer as a `runtimes` list and the same route with a
//! `runtime` id on a load or unload. The phone sees a runtime's `rt-…` id,
//! its name, its kind and state as codes and its model ids — never an address,
//! a port, a path or what a runtime said when it failed. Pull, delete,
//! install, start and stop have no variant here either; a server daemon has no
//! runtimes at all (the hosted plan keeps one shared Ollama).

use std::{fs, path::Path};

use axum::http::StatusCode;
use serde_json::{json, Map, Value};

use super::protocol::{LocalModelAction, MobileLocalModel, MobileLocalRuntime, MobileRuntimeLaunch, MobileRuntimeModel};

/// Most rows one answer carries (the window caps it too).
pub const MAX_MODELS: usize = 64;
/// Longest model reference accepted, in bytes.
pub const MAX_MODEL_REF: usize = 200;
/// Longest `parameter_size` / `quantization` label passed on, in characters.
const MAX_LABEL: usize = 32;

const SERVER_STATES: [&str; 5] = ["running", "starting", "stopped", "unreachable", "not_installed"];
const MODEL_STATES: [&str; 4] = ["idle", "loading", "loaded", "failed"];

/// Most runtimes one answer carries (the desktop saves at most 16).
pub const MAX_RUNTIMES: usize = 16;
/// Most agents one runtime group of the ＋ sheet lists.
const MAX_RUNTIME_AGENTS: usize = 16;
/// Longest runtime name passed on, in characters (the desktop's label cap).
const MAX_RUNTIME_LABEL: usize = 48;
const RUNTIME_STATES: [&str; 4] = ["running", "down", "refused", "unavailable"];
const RUNTIME_MODEL_STATES: [&str; 5] = ["unknown", "idle", "loading", "loaded", "failed"];
/// The kinds a saved runtime can have, as the desktop writes them; anything
/// else reads `other` (a record this build does not know).
const RUNTIME_KINDS: [&str; 5] = ["llama_server", "lmstudio", "lemonade", "omlx", "openai_compat"];
/// Why Load/Unload is not offered on a runtime, as the desktop words them;
/// anything else reads `unsupported`.
const LOAD_WHY: [&str; 4] = ["no_load_api", "not_router", "not_built_yet", "engine_unidentified"];
/// Why an agent of a runtime group cannot start, as codes; anything else
/// reads `unavailable`. (A driver that is never offered on a runtime is not
/// listed at all.)
const AGENT_WHY: [&str; 8] = [
    "not_installed",
    "needs_chat_api",
    "needs_responses_api",
    "needs_messages_api",
    "model_lacks_tools",
    "not_running",
    "refused",
    "unavailable",
];

/// Whether the host-wide switch is on: `[MOBILE_HOST_KEY].local_models` in
/// `settings.json`, read per request like `files::files_open` so turning it
/// off on the desktop closes the routes at once. Unset is **on** (like
/// `mail_read`); only an explicit `false` closes it. A missing or unreadable
/// settings file closes it too — fail closed.
pub fn local_models_open(state_dir: &Path) -> bool {
    let Some(settings) = fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .filter(Value::is_object)
    else {
        return false;
    };
    settings
        .get(crate::brand::MOBILE_HOST_KEY)
        .and_then(|host| host.get("local_models"))
        != Some(&Value::Bool(false))
}

/// A model reference the phone may name: 1–200 bytes of
/// `[A-Za-z0-9._:/@-]` (the desktop's `validate_model_name` charset), no
/// leading `/` and no `..`. The charset already excludes whitespace and
/// control characters.
pub fn valid_model_ref(model: &str) -> bool {
    (1..=MAX_MODEL_REF).contains(&model.len())
        && !model.starts_with('/')
        && !model.contains("..")
        && model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-' | b':' | b'/' | b'@'))
}

/// The phone's `{ "action": "load" | "unload" | "start", "model"?: string,
/// "runtime"?: string }`.
///
/// Any other action — `pull`, `delete`, `copy`, an empty string — is
/// `unsupported_action`, decided before anything else is looked at. A load or
/// unload without a valid model, a start carrying a `model` or a `runtime`
/// (serde would let that through on the unit variant), any other key, or a body
/// that is not an object with a string `action` is `invalid_request`. A
/// `runtime` must be a saved-runtime id's shape (`rt-…`, `local_runtime::id_ok`)
/// and turns the load or unload into the runtime's; whether it is saved is the
/// window's to say.
pub fn parse_action(body: &Value) -> Result<LocalModelAction, &'static str> {
    let fields = body.as_object().ok_or("invalid_request")?;
    let action = fields.get("action").and_then(Value::as_str).ok_or("invalid_request")?;
    if !matches!(action, "load" | "unload" | "start") {
        return Err("unsupported_action");
    }
    if fields.keys().any(|key| key != "action" && key != "model" && key != "runtime") {
        return Err("invalid_request");
    }
    let model = fields.get("model");
    let runtime = fields.get("runtime");
    if action == "start" {
        return match (model, runtime) {
            (None, None) => Ok(LocalModelAction::Start),
            _ => Err("invalid_request"),
        };
    }
    let model = model
        .and_then(Value::as_str)
        .filter(|model| valid_model_ref(model))
        .ok_or("invalid_request")?
        .to_string();
    let runtime = match runtime {
        None => None,
        Some(id) => Some(id.as_str().filter(|id| crate::services::local_runtime::id_ok(id)).ok_or("invalid_request")?.to_string()),
    };
    Ok(match (action, runtime) {
        ("load", None) => LocalModelAction::Load { model },
        ("load", Some(runtime)) => LocalModelAction::RuntimeLoad { runtime, model },
        (_, None) => LocalModelAction::Unload { model },
        (_, Some(runtime)) => LocalModelAction::RuntimeUnload { runtime, model },
    })
}

/// A display label, without control characters and cut to [`MAX_LABEL`]
/// characters; nothing left is `null`.
fn label(value: Option<&str>) -> Value {
    let text: String = value
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_LABEL)
        .collect();
    let text = text.trim();
    if text.is_empty() {
        Value::Null
    } else {
        Value::String(text.to_string())
    }
}

fn row(model: &MobileLocalModel) -> Value {
    let state = if MODEL_STATES.contains(&model.state.as_str()) { model.state.as_str() } else { "idle" };
    let mut out = Map::new();
    out.insert("name".into(), json!(model.name));
    out.insert("size".into(), json!(model.size));
    out.insert("parameter_size".into(), label(model.parameter_size.as_deref()));
    out.insert("quantization".into(), label(model.quantization.as_deref()));
    out.insert("state".into(), json!(state));
    // Residency means something only while the model is in memory.
    if state == "loaded" {
        let pinned = model.pinned == Some(true);
        out.insert("loaded_size".into(), json!(model.loaded_size.unwrap_or(0)));
        out.insert("vram".into(), json!(model.vram.unwrap_or(0)));
        out.insert("pinned".into(), json!(pinned));
        out.insert("expires_in".into(), if pinned { Value::Null } else { json!(model.expires_in) });
    }
    out.insert("for_tabs".into(), json!(model.for_tabs));
    out.insert("remote".into(), json!(model.remote));
    Value::Object(out)
}

/// The window's `LocalModels` answer as the phone gets it: `server` forced
/// into its five values (anything else is `unreachable`), `can_start` only
/// while `stopped`, `start_failed` never while running or starting; rows
/// whose name is not a valid model reference dropped, then at most
/// [`MAX_MODELS`]; each row's `state` forced into its four values (anything
/// else is `idle`), its labels clamped, and its residency fields kept only
/// while `loaded`. Unknown fields never come through: the rows are rebuilt.
pub fn sanitize(server: &str, can_start: bool, start_failed: bool, models: &[MobileLocalModel]) -> Value {
    sanitize_with(server, can_start, start_failed, models, &[])
}

/// [`sanitize`] with the saved runtimes besides Ollama: a `runtimes` list is
/// added only when one is saved, so a desktop without any answers as it always
/// did. Each runtime is rebuilt by [`runtime_row`].
pub fn sanitize_with(server: &str, can_start: bool, start_failed: bool, models: &[MobileLocalModel], runtimes: &[MobileLocalRuntime]) -> Value {
    let mut out = sanitize_ollama(server, can_start, start_failed, models);
    let runtimes: Vec<Value> = runtimes.iter().filter_map(runtime_row).take(MAX_RUNTIMES).collect();
    if !runtimes.is_empty() {
        out["runtimes"] = Value::Array(runtimes);
    }
    out
}

fn sanitize_ollama(server: &str, can_start: bool, start_failed: bool, models: &[MobileLocalModel]) -> Value {
    let server = if SERVER_STATES.contains(&server) { server } else { "unreachable" };
    let models: Vec<Value> = models
        .iter()
        .filter(|model| valid_model_ref(&model.name))
        .take(MAX_MODELS)
        .map(row)
        .collect();
    json!({
        "server": server,
        "can_start": can_start && server == "stopped",
        "start_failed": start_failed && server != "running" && server != "starting",
        "models": models,
    })
}

/// A runtime's display name: no control characters, cut to
/// [`MAX_RUNTIME_LABEL`] characters, trimmed (an empty one stays empty: the
/// phone then names the kind).
fn runtime_label(value: &str) -> String {
    let text: String = value.chars().filter(|c| !c.is_control()).take(MAX_RUNTIME_LABEL).collect();
    let text = text.trim();
    // The name is the user's own words, but an address typed into it must not
    // ride to a browser: such a name reads as none, and the phone names the kind.
    if text.contains("://") {
        return String::new();
    }
    text.to_string()
}

fn runtime_kind(kind: &str) -> &str {
    if RUNTIME_KINDS.contains(&kind) { kind } else { "other" }
}

/// One saved runtime as the phone gets it, or `None` for an id that is not a
/// saved-runtime id's shape. `state` is forced into its four values (anything
/// else is `unavailable`); only a running runtime carries models, at most
/// [`MAX_MODELS`], every name a valid model reference and a duplicate dropped;
/// `can_load` only while running, with the reason code (or `unsupported`)
/// when it is false.
pub fn runtime_row(runtime: &MobileLocalRuntime) -> Option<Value> {
    if !crate::services::local_runtime::id_ok(&runtime.id) {
        return None;
    }
    let state = phone_runtime_state(&runtime.state);
    let state = if RUNTIME_STATES.contains(&state) { state } else { "unavailable" };
    let running = state == "running";
    let mut out = Map::new();
    out.insert("id".into(), json!(runtime.id));
    out.insert("label".into(), json!(runtime_label(&runtime.label)));
    out.insert("kind".into(), json!(runtime_kind(&runtime.kind)));
    out.insert("state".into(), json!(state));
    let can_load = running && runtime.can_load;
    out.insert("can_load".into(), json!(can_load));
    if running && !can_load {
        let why = runtime.load_why.as_deref().filter(|why| LOAD_WHY.contains(why)).unwrap_or("unsupported");
        out.insert("load_why".into(), json!(why));
    }
    let mut seen = std::collections::HashSet::new();
    let models: Vec<Value> = if running {
        runtime
            .models
            .iter()
            .filter(|model| valid_model_ref(&model.name) && seen.insert(model.name.as_str()))
            .take(MAX_MODELS)
            .map(runtime_model_row)
            .collect()
    } else {
        Vec::new()
    };
    out.insert("models".into(), Value::Array(models));
    Some(Value::Object(out))
}

fn runtime_model_row(model: &MobileRuntimeModel) -> Value {
    let state = if RUNTIME_MODEL_STATES.contains(&model.state.as_str()) { model.state.as_str() } else { "unknown" };
    let mut out = Map::new();
    out.insert("name".into(), json!(model.name));
    // An absent reading is unknown, never zero: omit it.
    if let Some(size) = model.size.filter(|size| *size > 0) {
        out.insert("size".into(), json!(size));
    }
    if let Some(window) = model.context_length.filter(|window| *window > 0) {
        out.insert("context_length".into(), json!(window));
    }
    out.insert("state".into(), json!(state));
    Value::Object(out)
}

/// The ＋ sheet's runtime groups as the phone gets them. A group is kept only
/// with a saved-runtime id's shape and either `blocked: locked` or a valid
/// model and at least one agent; agent ids are the desktop's opaque ones
/// (1–128 bytes), names cut like a model label, and a `why` outside the known
/// codes reads `unavailable`. At most [`MAX_RUNTIMES`] groups of
/// [`MAX_RUNTIME_AGENTS`] agents.
pub fn sanitize_launch(runtimes: &[MobileRuntimeLaunch]) -> Vec<Value> {
    runtimes
        .iter()
        .filter(|group| crate::services::local_runtime::id_ok(&group.id))
        .filter_map(|group| {
            let mut out = Map::new();
            out.insert("id".into(), json!(group.id));
            out.insert("label".into(), json!(runtime_label(&group.label)));
            out.insert("kind".into(), json!(runtime_kind(&group.kind)));
            if group.blocked.as_deref() == Some("locked") {
                out.insert("blocked".into(), json!("locked"));
                out.insert("model".into(), json!(""));
                out.insert("ready".into(), json!(true));
                out.insert("agents".into(), json!([]));
                return Some(Value::Object(out));
            }
            if !valid_model_ref(&group.model) {
                return None;
            }
            let agents: Vec<Value> = group
                .agents
                .iter()
                .filter(|agent| (1..=128).contains(&agent.id.len()) && !agent.id.chars().any(char::is_control))
                .take(MAX_RUNTIME_AGENTS)
                .filter_map(|agent| {
                    let name = label(Some(&agent.label));
                    if name.is_null() {
                        return None;
                    }
                    let mut item = Map::new();
                    item.insert("id".into(), json!(agent.id));
                    item.insert("label".into(), name);
                    item.insert("caution".into(), json!(agent.caution));
                    if let Some(why) = &agent.why {
                        let why = phone_agent_why(why);
                        item.insert("why".into(), json!(if AGENT_WHY.contains(&why) { why } else { "unavailable" }));
                    }
                    Some(Value::Object(item))
                })
                .collect();
            if agents.is_empty() {
                return None;
            }
            out.insert("model".into(), json!(group.model));
            out.insert("ready".into(), json!(group.ready));
            out.insert("agents".into(), Value::Array(agents));
            Some(Value::Object(out))
        })
        .take(MAX_RUNTIMES)
        .collect()
}

/// The HTTP status and the code the phone gets for the window's refusal.
/// Only the codes this feature defines (and the bridge's own) cross as they
/// are; anything else becomes `desktop_error`, so no desktop text ever does.
pub fn refusal(code: &str) -> (StatusCode, &'static str) {
    match code {
        "desktop_unavailable" => (StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        "local_models_disabled" => (StatusCode::FORBIDDEN, "local_models_disabled"),
        "model_not_installed" => (StatusCode::NOT_FOUND, "model_not_installed"),
        "model_not_local" => (StatusCode::BAD_REQUEST, "model_not_local"),
        "model_loading" => (StatusCode::CONFLICT, "model_loading"),
        "ollama_not_running" => (StatusCode::CONFLICT, "ollama_not_running"),
        "start_unavailable" => (StatusCode::CONFLICT, "start_unavailable"),
        // A saved runtime besides Ollama (`docs/local_runtimes_plan.md`): not
        // saved (any more), down, refused by the owner gate, unable to load
        // or unload, or failing — the desktop's words for these stay on the
        // desktop.
        "runtime_not_found" => (StatusCode::NOT_FOUND, "runtime_not_found"),
        "runtime_not_running" => (StatusCode::CONFLICT, "runtime_not_running"),
        "runtime_refused" => (StatusCode::CONFLICT, "runtime_refused"),
        "runtime_unsupported" => (StatusCode::CONFLICT, "runtime_unsupported"),
        "runtime_failed" => (StatusCode::BAD_GATEWAY, "runtime_failed"),
        // Ollama on the desktop did not answer the window.
        "unreachable" => (StatusCode::BAD_GATEWAY, "unreachable"),
        // A window whose page lacks the request. (A build older than this
        // feature cannot parse it and drops the connection instead, which
        // `local_models_response` answers as `desktop_unavailable`.)
        "unknown_request" => (StatusCode::BAD_REQUEST, "unknown_request"),
        // The bridge's own, as every list-answering route forwards them: a
        // write the window made whose fresh list could not be relayed must
        // keep its code, or the phone offers to send it again instead of
        // reloading (`reloadIfApplied` in `api.ts`).
        "applied_response_too_large" => (StatusCode::BAD_REQUEST, "applied_response_too_large"),
        "response_too_large" => (StatusCode::BAD_REQUEST, "response_too_large"),
        other => host_refusal(other).unwrap_or((StatusCode::BAD_GATEWAY, "desktop_error")),
    }
}

// ── A runtime on a connected machine, and a tab on its model server ────────
//
// The desktop's `HostState`s (`local_runtime::host_bound`) and the codes a
// runtime on a connected machine or a tab on its model server refuses with
// (`local_runtime::host_spawn`, `http_local`, `tunnel`) map onto the phone's
// existing codes. Nothing of the machine crosses: no host, port, machine
// name, owner or key state, only the fixed words below.

/// A runtime row's `state` for the phone: a host state is `running` once
/// listed, `refused` when the owner check or the key stops it, `down` while
/// the machine, its forward or its server is not there, `unavailable` where
/// this desktop cannot reach it at all; every other value is kept for the
/// [`RUNTIME_STATES`] check.
fn phone_runtime_state(state: &str) -> &str {
    match state {
        "ok" => "running",
        "listener_refused" | "owner_unknown" | "needs_key" => "refused",
        "host_disconnected" | "tunnel_down" | "not_answering" => "down",
        "unsupported_os" => "unavailable",
        other => other,
    }
}

/// An agent's `why` for the phone: a host state that stops it is
/// `not_running` or `refused`, as [`phone_runtime_state`] words the runtime.
fn phone_agent_why(why: &str) -> &str {
    match phone_runtime_state(why) {
        "down" => "not_running",
        "refused" => "refused",
        "running" => "unavailable",
        other => other,
    }
}

/// The phone's code for a refusal of a runtime on a connected machine or of a
/// tab on its model server, read off the code (anything after a `:` is the
/// desktop's words and never crosses). `None` for every other code.
fn host_refusal(code: &str) -> Option<(StatusCode, &'static str)> {
    use crate::services::local_runtime::{host_spawn, http_local, launch};
    let code = code.split(':').next().unwrap_or(code).trim();
    let not_running = [http_local::TUNNEL_DOWN, host_spawn::HOST_DISCONNECTED, host_spawn::NOT_ANSWERING];
    let refused = [
        http_local::LISTENER_REFUSED,
        host_spawn::OWNER_UNKNOWN,
        http_local::NEEDS_KEY,
        http_local::KEY_REJECTED,
        http_local::NOT_OMLX,
        launch::LAUNCH_REFUSED,
    ];
    let unsupported = [
        launch::NOT_HERE,
        host_spawn::UNSUPPORTED_OS,
        host_spawn::KEY_NOT_DELIVERED,
        host_spawn::NOT_HOST_BOUND,
        launch::DRIVER_NOT_OFFERED,
        launch::DRIVER_NOT_WIRED,
        launch::API_MISSING,
    ];
    if not_running.contains(&code) {
        Some((StatusCode::CONFLICT, "runtime_not_running"))
    } else if refused.contains(&code) {
        Some((StatusCode::CONFLICT, "runtime_refused"))
    } else if unsupported.contains(&code) {
        Some((StatusCode::CONFLICT, "runtime_unsupported"))
    } else if code == crate::services::local_runtime::UNKNOWN_RUNTIME {
        Some((StatusCode::NOT_FOUND, "runtime_not_found"))
    } else {
        None
    }
}
// ── end of the machine mapping ──────────────────────────────────────────────

// ── A server daemon's own answer (no window) ────────────────────────────────

/// A Start the admin's phone asked for runs past its answer (it can take 16 s
/// or more); these say how it is going, as the bridge's module state does.
static START_PENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static START_FAILED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// One list read, classified: the rows, or the server state a failure means
/// (`snapshot` in `mobileLocalModels.ts`).
pub enum Snapshot {
    Rows(Vec<crate::commands::ollama::OllamaModelInfo>),
    Down(&'static str),
}

async fn snapshot() -> Snapshot {
    use crate::commands::ollama;
    match ollama::list_ollama_models_detailed().await {
        Ok(rows) => Snapshot::Rows(rows),
        Err(error) => {
            let local = ollama::ollama_server_kind().await.is_ok_and(|kind| kind == "local");
            if !local || error != "not_running" {
                Snapshot::Down("unreachable")
            } else if ollama::ollama_is_installed().await {
                Snapshot::Down("stopped")
            } else {
                Snapshot::Down("not_installed")
            }
        }
    }
}

/// Whether `listed` (an `/api/tags` name, always tagged) is the model `wanted`
/// names: exact, or `wanted:latest` for an untagged ref (`isListedModel`).
pub fn is_listed_model(listed: &str, wanted: &str) -> bool {
    if listed == wanted {
        return true;
    }
    let leaf = wanted.rsplit('/').next().unwrap_or(wanted);
    !leaf.contains(':') && listed == format!("{wanted}:latest")
}

/// The answer for `snap` (`listFrom`): `tabs_model` is the account's model for
/// local-model tabs, `loading` whether a phone load of a listed name runs.
pub fn list_from(
    snap: &Snapshot,
    tabs_model: Option<&str>,
    loading: impl Fn(&str) -> bool,
    start_pending: bool,
    start_failed: bool,
) -> super::protocol::DesktopResponse {
    use super::protocol::DesktopResponse;
    let rows = match snap {
        Snapshot::Down(server) => {
            let server = if start_pending { "starting" } else { server };
            return DesktopResponse::LocalModels {
                server: server.to_string(),
                can_start: server == "stopped",
                start_failed: start_failed && server != "starting",
                models: Vec::new(),
                runtimes: Vec::new(),
            };
        }
        Snapshot::Rows(rows) => rows,
    };
    let models = rows
        .iter()
        .filter(|row| !row.name.is_empty())
        .take(MAX_MODELS)
        .map(|row| {
            // Resident wins over a load in flight.
            let state = if row.running {
                "loaded"
            } else if loading(&row.name) {
                "loading"
            } else {
                "idle"
            };
            MobileLocalModel {
                name: row.name.clone(),
                size: row.size,
                parameter_size: row.parameter_size.clone(),
                quantization: row.quantization.clone(),
                state: state.to_string(),
                loaded_size: row.running.then_some(row.loaded_size),
                vram: row.running.then_some(row.size_vram),
                pinned: row.running.then_some(row.pinned),
                expires_in: if row.running && !row.pinned { row.expires_in_secs } else { None },
                for_tabs: tabs_model.is_some_and(|m| is_listed_model(&row.name, m)),
                remote: row.remote,
            }
        })
        .collect();
    DesktopResponse::LocalModels { server: "running".into(), can_start: false, start_failed: false, models, runtimes: Vec::new() }
}

fn refused(code: &str) -> super::protocol::DesktopResponse {
    super::protocol::DesktopResponse::Error { code: code.to_string(), message: String::new() }
}

/// The account's model for local-model tabs: `ollama_roles.tabs`, else
/// `ollama_model`.
fn tabs_model(state_dir: &Path) -> Option<String> {
    let settings: crate::schema::Settings = crate::storage::read_json(&state_dir.join("settings.json")).ok()?;
    settings.ollama_roles.as_ref().and_then(|roles| roles.get("tabs").cloned()).or(settings.ollama_model)
}

async fn answer(state_dir: &Path) -> super::protocol::DesktopResponse {
    let snap = snapshot().await;
    answer_from(&snap, state_dir)
}

fn answer_from(snap: &Snapshot, state_dir: &Path) -> super::protocol::DesktopResponse {
    use std::sync::atomic::Ordering;
    let failed = START_FAILED.load(Ordering::Acquire);
    if matches!(snap, Snapshot::Rows(_)) {
        START_FAILED.store(false, Ordering::Release);
    }
    list_from(snap, tabs_model(state_dir).as_deref(), crate::commands::ollama::phone_loading, START_PENDING.load(Ordering::Acquire), failed)
}

/// `LocalModels` (`action` none) or `LocalModelMutate` answered in this
/// process — a server daemon's, for the administrator's phone (the caller
/// checks the role and the switch). The bridge's steps
/// (`localModelsList` / `localModelMutate`): load through
/// `load_installed_ollama_model` (installed names only, never a download),
/// unload through `stop_ollama_model`, start through
/// `ensure_ollama_running_unattended` on a task that outlives the answer.
pub async fn answer_here(ctx: app_core::CoreCtx, state_dir: &Path, action: Option<LocalModelAction>) -> super::protocol::DesktopResponse {
    use crate::commands::ollama;
    use std::sync::atomic::Ordering;
    let Some(action) = action else { return answer(state_dir).await };
    // A server daemon keeps one shared Ollama and no other runtime
    // (`local_runtime::runtime_for` refuses there): nothing to load or unload.
    if matches!(action, LocalModelAction::RuntimeLoad { .. } | LocalModelAction::RuntimeUnload { .. }) {
        return refused("runtime_not_found");
    }
    let snap = snapshot().await;
    let rows = match (&action, &snap) {
        (LocalModelAction::Start, Snapshot::Rows(_)) => return answer_from(&snap, state_dir),
        (LocalModelAction::Start, Snapshot::Down(server)) => {
            if START_PENDING.load(Ordering::Acquire) {
                return answer_from(&snap, state_dir);
            }
            if *server != "stopped" {
                return refused("start_unavailable");
            }
            START_FAILED.store(false, Ordering::Release);
            START_PENDING.store(true, Ordering::Release);
            tokio::spawn(async {
                let started = ollama::ensure_ollama_running_unattended().await;
                START_FAILED.store(started.is_err(), Ordering::Release);
                START_PENDING.store(false, Ordering::Release);
            });
            return answer_from(&snap, state_dir);
        }
        (_, Snapshot::Down(_)) => return refused("ollama_not_running"),
        (_, Snapshot::Rows(rows)) => rows,
    };
    let (LocalModelAction::Load { model: wanted } | LocalModelAction::Unload { model: wanted }) = &action else {
        return answer_from(&snap, state_dir);
    };
    let Some(row) = rows.iter().find(|r| r.name == *wanted).or_else(|| rows.iter().find(|r| is_listed_model(&r.name, wanted))) else {
        return refused("model_not_installed");
    };
    if row.remote {
        return refused("model_not_local");
    }
    match action {
        LocalModelAction::Load { .. } => {
            if let Err(code) = ollama::load_installed_ollama_model(crate::tauri_host::Ctx(ctx), row.name.clone()).await {
                let known = ["ollama_not_running", "model_not_installed", "model_not_local"];
                return refused(if known.contains(&code.as_str()) { &code } else { "unreachable" });
            }
        }
        LocalModelAction::Unload { .. } => {
            if !row.running {
                return if ollama::phone_loading(&row.name) { refused("model_loading") } else { answer_from(&snap, state_dir) };
            }
            if let Err(error) = ollama::stop_ollama_model(row.name.clone()).await {
                return refused(if error == "not_running" { "ollama_not_running" } else { "unreachable" });
            }
        }
        LocalModelAction::Start | LocalModelAction::RuntimeLoad { .. } | LocalModelAction::RuntimeUnload { .. } => {}
    }
    answer(state_dir).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write_settings(dir: &Path, body: &str) {
        fs::write(dir.join("settings.json"), body).expect("write settings");
    }

    #[test]
    fn the_switch_is_on_unless_set_false_and_closed_without_settings() {
        let dir = tempfile::tempdir().expect("state dir");
        assert!(!local_models_open(dir.path()), "missing file fails closed");
        write_settings(dir.path(), "{ not json");
        assert!(!local_models_open(dir.path()), "unparseable file fails closed");
        write_settings(dir.path(), "[]");
        assert!(!local_models_open(dir.path()), "a non-object fails closed");
        let key = crate::brand::MOBILE_HOST_KEY;
        for (settings, open) in [
            (json!({}), true),
            (json!({ key: { "enabled": true } }), true),
            (json!({ key: { "enabled": true, "local_models": true } }), true),
            (json!({ key: { "enabled": true, "local_models": null } }), true),
            (json!({ key: { "enabled": true, "local_models": false } }), false),
        ] {
            write_settings(dir.path(), &settings.to_string());
            assert_eq!(local_models_open(dir.path()), open, "{settings}");
        }
    }

    #[test]
    fn model_refs_follow_the_desktop_charset_with_a_length_cap() {
        let digest = format!("llama3@sha256:{}", "0123abcd".repeat(8));
        for ok in [
            "hf.co/u/m:q4",
            "hf.co/bartowski/Qwen2.5-7B-Instruct-GGUF:Q4_K_M",
            "namespace/model:tag",
            "registry.example.com:5000/ns/model:tag",
            "qwen3.5:9b",
            "llama3",
            "library/llama3:latest",
            "m@sha256",
            &digest,
            "gpt-oss:120b-cloud",
            "phi-4_x",
            &"a".repeat(200),
        ] {
            assert!(valid_model_ref(ok), "{ok} refused");
        }
        for bad in [
            "",
            "..",
            "a/../b",
            "/abs",
            "m\nx",
            "m\0",
            "with space",
            "a\"b",
            "semi;colon",
            "ünï",
            &"a".repeat(201),
        ] {
            assert!(!valid_model_ref(bad), "{bad:?} accepted");
        }
    }

    #[test]
    fn only_load_unload_and_start_parse() {
        assert_eq!(parse_action(&json!({ "action": "load", "model": "llama3" })), Ok(LocalModelAction::Load { model: "llama3".into() }));
        assert_eq!(
            parse_action(&json!({ "action": "unload", "model": "hf.co/u/m:q4" })),
            Ok(LocalModelAction::Unload { model: "hf.co/u/m:q4".into() })
        );
        assert_eq!(parse_action(&json!({ "action": "start" })), Ok(LocalModelAction::Start));

        for action in ["pull", "download", "delete", "remove", "copy", "create", "push", "update", "", "Load", "LOAD"] {
            assert_eq!(parse_action(&json!({ "action": action, "model": "llama3" })), Err("unsupported_action"), "{action}");
            assert_eq!(parse_action(&json!({ "action": action })), Err("unsupported_action"), "{action}");
        }
        // Decided before anything else: an unknown action with stray keys is
        // still the unsupported one.
        assert_eq!(parse_action(&json!({ "action": "pull", "insecure": true })), Err("unsupported_action"));

        for bad in [
            json!({ "action": "load" }),
            json!({ "action": "load", "model": null }),
            json!({ "action": "load", "model": 7 }),
            json!({ "action": "load", "model": "" }),
            json!({ "action": "unload", "model": "../x" }),
            json!({ "action": "load", "model": "a b" }),
            json!({ "action": "load", "model": "x".repeat(201) }),
            json!({ "action": "start", "model": "llama3" }),
            json!({ "action": "start", "model": null }),
            json!({ "action": "load", "model": "llama3", "device": "gpu" }),
            json!({ "action": "start", "extra": 1 }),
            json!({ "model": "llama3" }),
            json!({ "action": 1 }),
            json!(["load"]),
            json!("load"),
            Value::Null,
        ] {
            assert_eq!(parse_action(&bad), Err("invalid_request"), "{bad}");
        }
    }

    fn model(name: &str, state: &str) -> MobileLocalModel {
        MobileLocalModel {
            name: name.into(),
            size: 42,
            parameter_size: Some("9B".into()),
            quantization: Some("Q4_K_M".into()),
            state: state.into(),
            loaded_size: Some(100),
            vram: Some(60),
            pinned: Some(false),
            expires_in: Some(240),
            for_tabs: false,
            remote: false,
        }
    }

    #[test]
    fn sanitize_caps_drops_clamps_and_forces_the_states() {
        let mut models: Vec<MobileLocalModel> = (0..70).map(|n| model(&format!("m{n}:latest"), "idle")).collect();
        models.insert(0, model("../etc/passwd", "idle"));
        models.insert(1, model("/abs", "idle"));
        models.insert(2, model("has space", "idle"));
        let out = sanitize("running", true, true, &models);
        let rows = out["models"].as_array().unwrap();
        assert_eq!(rows.len(), MAX_MODELS);
        assert_eq!(rows[0]["name"], "m0:latest", "invalid names dropped before the cap");
        assert_eq!(out["can_start"], false, "only while stopped");
        assert_eq!(out["start_failed"], false, "never while running");

        let mut long = model("long:latest", "warming_up");
        long.parameter_size = Some(format!("9B\n{}", "x".repeat(60)));
        long.quantization = Some("\u{7}".into());
        let out = sanitize("on_fire", true, true, &[long]);
        assert_eq!(out["server"], "unreachable");
        assert_eq!(out["can_start"], false);
        assert_eq!(out["start_failed"], true);
        let row = &out["models"][0];
        assert_eq!(row["state"], "idle");
        assert_eq!(row["parameter_size"].as_str().unwrap().chars().count(), MAX_LABEL);
        assert!(!row["parameter_size"].as_str().unwrap().contains('\n'));
        assert_eq!(row["quantization"], Value::Null);
        for key in ["loaded_size", "vram", "pinned", "expires_in"] {
            assert!(row.get(key).is_none(), "{key} kept while not loaded: {row}");
        }

        let out = sanitize("stopped", true, true, &[]);
        assert_eq!((out["can_start"].clone(), out["start_failed"].clone()), (json!(true), json!(true)));
        let out = sanitize("starting", true, true, &[]);
        assert_eq!((out["can_start"].clone(), out["start_failed"].clone()), (json!(false), json!(false)));

        let mut pinned = model("q:9b", "loaded");
        pinned.pinned = Some(true);
        pinned.for_tabs = true;
        let out = sanitize("running", false, false, &[model("a:1", "loaded"), pinned]);
        let (timed, kept) = (&out["models"][0], &out["models"][1]);
        assert_eq!(timed["loaded_size"], 100);
        assert_eq!(timed["vram"], 60);
        assert_eq!(timed["pinned"], false);
        assert_eq!(timed["expires_in"], 240);
        assert_eq!(kept["pinned"], true);
        assert_eq!(kept["expires_in"], Value::Null, "a pinned model has no expiry");
        assert_eq!(kept["for_tabs"], true);
        let keys: Vec<&String> = kept.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 11, "only the listed fields: {keys:?}");
    }

    #[test]
    fn a_runtime_load_or_unload_names_a_saved_runtime_id_and_nothing_else_changes() {
        assert_eq!(
            parse_action(&json!({ "action": "load", "model": "qwen3-4b", "runtime": "rt-abcd1234" })),
            Ok(LocalModelAction::RuntimeLoad { runtime: "rt-abcd1234".into(), model: "qwen3-4b".into() })
        );
        assert_eq!(
            parse_action(&json!({ "action": "unload", "model": "ggml-org/m:Q4_K_M", "runtime": "rt-abcd1234" })),
            Ok(LocalModelAction::RuntimeUnload { runtime: "rt-abcd1234".into(), model: "ggml-org/m:Q4_K_M".into() })
        );
        // Without a runtime they are Ollama's, as before.
        assert_eq!(parse_action(&json!({ "action": "load", "model": "m" })), Ok(LocalModelAction::Load { model: "m".into() }));
        // A runtime id has one shape: `rt-` and 4-32 of [a-z0-9]; never `ollama`,
        // a reserved scope, a URL, a path or a number.
        for bad in [
            json!("ollama"),
            json!("root"),
            json!("rt-"),
            json!("rt-ab"),
            json!("rt-ABCD1234"),
            json!("rt-abcd/../x"),
            json!("http://127.0.0.1:1234"),
            json!("rt-abcd1234 "),
            json!("rt-".to_string() + &"a".repeat(33)),
            json!(7),
            Value::Null,
        ] {
            assert_eq!(parse_action(&json!({ "action": "load", "model": "m", "runtime": bad })), Err("invalid_request"), "{bad}");
        }
        // The model check is the desktop's charset on a runtime's load too.
        for model in ["", "a b", "../x", "/abs", "m\n"] {
            assert_eq!(parse_action(&json!({ "action": "load", "model": model, "runtime": "rt-abcd1234" })), Err("invalid_request"), "{model:?}");
        }
        // A start names no runtime (a runtime is started on the desktop only),
        // and what stays desktop-only still has no verb, runtime or not.
        assert_eq!(parse_action(&json!({ "action": "start", "runtime": "rt-abcd1234" })), Err("invalid_request"));
        for action in ["pull", "delete", "install", "stop", "download", "remove"] {
            assert_eq!(
                parse_action(&json!({ "action": action, "model": "m", "runtime": "rt-abcd1234" })),
                Err("unsupported_action"),
                "{action}"
            );
        }
        assert_eq!(parse_action(&json!({ "action": "load", "model": "m", "runtime": "rt-abcd1234", "url": "http://x" })), Err("invalid_request"));
    }

    #[test]
    fn a_host_state_crosses_as_one_of_the_phones_words() {
        for (desktop, phone) in [
            ("ok", "running"),
            ("listener_refused", "refused"),
            ("owner_unknown", "refused"),
            ("needs_key", "refused"),
            ("host_disconnected", "down"),
            ("tunnel_down", "down"),
            ("not_answering", "down"),
            ("unsupported_os", "unavailable"),
        ] {
            let row = runtime_row(&runtime("rt-abcd1234", desktop)).unwrap();
            assert_eq!(row["state"], phone, "{desktop}");
        }
        assert_eq!(phone_agent_why("tunnel_down"), "not_running");
        assert_eq!(phone_agent_why("owner_unknown"), "refused");
        assert_eq!(phone_agent_why("needs_chat_api"), "needs_chat_api");
    }

    #[test]
    fn a_host_refusal_crosses_as_a_code_and_never_its_words() {
        let detail = ": another account (mallory, uid 1001) listens on port 8000 on Lab box";
        for (code, phone) in [
            ("local_runtime_tunnel_down", "runtime_not_running"),
            ("local_runtime_host_disconnected", "runtime_not_running"),
            ("local_runtime_not_answering", "runtime_not_running"),
            ("local_runtime_listener_refused", "runtime_refused"),
            ("local_runtime_owner_unknown", "runtime_refused"),
            ("local_runtime_needs_key", "runtime_refused"),
            ("local_runtime_key_rejected", "runtime_refused"),
            ("local_runtime_not_omlx", "runtime_refused"),
            ("local_runtime_not_here", "runtime_unsupported"),
            ("local_runtime_unsupported_os", "runtime_unsupported"),
            ("local_runtime_key_not_delivered", "runtime_unsupported"),
            ("local_runtime_not_host_bound", "runtime_unsupported"),
            ("local_runtime_unknown", "runtime_not_found"),
        ] {
            assert_eq!(refusal(code).1, phone, "{code}");
            assert_eq!(refusal(&format!("{code}{detail}")).1, phone, "{code} with its words");
        }
        assert_eq!(refusal("something else: Lab box").1, "desktop_error");
        // A refusal with the owner's words crosses as its code only.
        let owned = refusal("local_runtime_listener_refused: port 1234 is owned by uid 0 (/usr/bin/x)");
        assert_eq!(owned, (StatusCode::CONFLICT, "runtime_refused"));
    }

    /// Nothing of a machine crosses: the phone's mapping reads no address,
    /// port, machine name, owner or key field (a source scan of its section).
    #[test]
    fn the_host_mapping_names_no_machine_fact() {
        let source = include_str!("local_models.rs");
        let start = source.find("// ── A runtime on a connected machine").unwrap();
        let end = start + source[start..].find("// ── end of the machine mapping").unwrap();
        let code: String = source[start..end].lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
        for word in ["remote_port", "target_key", "machine_label", "runtime_key", "has_key", "base_url", "HostInfo", "note", "spec"] {
            assert!(!code.contains(word), "{word}");
        }
    }

    fn runtime(id: &str, state: &str) -> MobileLocalRuntime {
        MobileLocalRuntime {
            id: id.into(),
            label: "Studio".into(),
            kind: "lmstudio".into(),
            state: state.into(),
            can_load: true,
            load_why: None,
            models: vec![
                MobileRuntimeModel { name: "qwen3-4b".into(), size: Some(2_500_000_000), context_length: Some(32_768), state: "loaded".into() },
                MobileRuntimeModel { name: "gemma-3".into(), size: None, context_length: None, state: "unknown".into() },
            ],
        }
    }

    #[test]
    fn a_runtime_crosses_as_id_label_kind_state_and_its_models_only() {
        // No runtime saved: the answer is Ollama's alone, key for key.
        let plain = sanitize("running", false, false, &[model("a:1", "idle")]);
        assert_eq!(sanitize_with("running", false, false, &[model("a:1", "idle")], &[]), plain);
        assert!(plain.get("runtimes").is_none());

        let out = sanitize_with("running", false, false, &[], &[runtime("rt-abcd1234", "running")]);
        let group = &out["runtimes"][0];
        assert_eq!(
            group,
            &json!({
                "id": "rt-abcd1234", "label": "Studio", "kind": "lmstudio", "state": "running", "can_load": true,
                "models": [
                    { "name": "qwen3-4b", "size": 2_500_000_000u64, "context_length": 32_768, "state": "loaded" },
                    { "name": "gemma-3", "state": "unknown" },
                ],
            }),
            "an absent size or window is left out, never zero"
        );
        let keys: Vec<&String> = group.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 6, "only the listed fields: {keys:?}");
    }

    #[test]
    fn a_runtime_is_rebuilt_never_trusted() {
        // A foreign id, a path, an address or a bare word is not a runtime.
        for id in ["", "ollama", "rt-", "../x", "http://127.0.0.1:1234", "rt-ABCD1234", "root"] {
            assert!(runtime_row(&runtime(id, "running")).is_none(), "{id:?}");
        }
        // Kind, state and model state are forced into their sets.
        let mut odd = runtime("rt-abcd1234", "on_fire");
        odd.kind = "http://runtime.example.test:8080".into();
        odd.models[0].state = "warming".into();
        let row = runtime_row(&odd).expect("kept");
        assert_eq!((row["kind"].as_str(), row["state"].as_str()), (Some("other"), Some("unavailable")));
        assert_eq!(row["models"], json!([]), "only a running runtime lists models");
        assert_eq!(row["can_load"], false, "nor loads");
        odd.state = "running".into();
        assert_eq!(runtime_row(&odd).unwrap()["models"][0]["state"], "unknown");
        // A down runtime stays listed, with nothing else.
        let down = runtime_row(&runtime("rt-abcd1234", "down")).unwrap();
        assert_eq!((down["state"].as_str(), down["can_load"].clone(), down["models"].clone()), (Some("down"), json!(false), json!([])));
        // A name carrying an address reads as none; control characters go; the length is cut.
        for (label, want) in [("http://127.0.0.1:1234", ""), ("My\u{7} GPU", "My GPU"), ("  ", ""), (&"x".repeat(80), &"x".repeat(MAX_RUNTIME_LABEL))] {
            let mut named = runtime("rt-abcd1234", "running");
            named.label = label.to_string();
            assert_eq!(runtime_row(&named).unwrap()["label"], *want, "{label:?}");
        }
        // Model ids: the desktop's charset, duplicates once, at most MAX_MODELS.
        let mut many = runtime("rt-abcd1234", "running");
        many.models = (0..70).map(|n| MobileRuntimeModel { name: format!("m{n}"), state: "idle".into(), ..Default::default() }).collect();
        many.models.insert(0, MobileRuntimeModel { name: "../etc/passwd".into(), ..Default::default() });
        many.models.insert(1, MobileRuntimeModel { name: "has space".into(), ..Default::default() });
        many.models.insert(2, MobileRuntimeModel { name: "m0".into(), ..Default::default() });
        many.models.insert(3, MobileRuntimeModel { name: "C:\\models\\x.gguf".into(), ..Default::default() });
        let models = runtime_row(&many).unwrap()["models"].as_array().unwrap().clone();
        assert_eq!(models.len(), MAX_MODELS);
        assert_eq!(models[0]["name"], "m0", "hidden names are dropped before the cap, a duplicate once");
        assert_eq!(models[1]["name"], "m1");
        // Why a load is not offered: a known code, else `unsupported`; nothing when it is.
        let mut no_load = runtime("rt-abcd1234", "running");
        no_load.can_load = false;
        no_load.load_why = Some("not_router".into());
        assert_eq!(runtime_row(&no_load).unwrap()["load_why"], "not_router");
        no_load.load_why = Some("connect ECONNREFUSED 127.0.0.1:8080".into());
        assert_eq!(runtime_row(&no_load).unwrap()["load_why"], "unsupported");
        assert!(runtime_row(&runtime("rt-abcd1234", "running")).unwrap().get("load_why").is_none());
        // Sixteen runtimes at most.
        let crowd: Vec<MobileLocalRuntime> = (0..20).map(|n| runtime(&format!("rt-abcd{n:04}"), "down")).collect();
        assert_eq!(sanitize_with("running", false, false, &[], &crowd)["runtimes"].as_array().unwrap().len(), MAX_RUNTIMES);
    }

    #[test]
    fn the_new_tab_groups_cross_as_opaque_ids_labels_and_codes() {
        let agent = |id: &str, label: &str, why: Option<&str>| super::super::protocol::MobileRuntimeAgent {
            id: id.into(),
            label: label.into(),
            caution: false,
            why: why.map(str::to_string),
        };
        let group = |id: &str, model: &str, agents: Vec<super::super::protocol::MobileRuntimeAgent>| MobileRuntimeLaunch {
            id: id.into(),
            label: "Studio".into(),
            kind: "lmstudio".into(),
            blocked: None,
            model: model.into(),
            ready: false,
            agents,
        };
        let out = sanitize_launch(&[
            group("rt-abcd1234", "qwen3-4b", vec![agent("a-1", "Mistral", None), agent("a-2", "Claude Code", Some("needs_messages_api")), agent("a-3", "Codex", Some("connect ECONNREFUSED 127.0.0.1:1234")), agent("", "No id", None), agent("a-4", "  ", None)]),
            group("not-an-id", "m", vec![agent("a-1", "Mistral", None)]),
            group("rt-bad00001", "../escape", vec![agent("a-1", "Mistral", None)]),
            group("rt-nothing01", "m", vec![]),
        ]);
        assert_eq!(out.len(), 1, "{out:?}");
        let group = &out[0];
        assert_eq!((group["model"].as_str(), group["ready"].as_bool()), (Some("qwen3-4b"), Some(false)));
        let agents = group["agents"].as_array().unwrap();
        assert_eq!(agents.len(), 3, "an agent with no id or no name is dropped");
        assert!(agents[0].get("why").is_none());
        assert_eq!(agents[1]["why"], "needs_messages_api");
        assert_eq!(agents[2]["why"], "unavailable", "a reason outside the known codes never crosses as text");
        assert!(!group.to_string().contains("ECONNREFUSED") && !group.to_string().contains("127.0.0.1"));
        // A locked project's group names no model and no agent.
        let locked = sanitize_launch(&[MobileRuntimeLaunch { blocked: Some("locked".into()), model: "leak:1".into(), ..group_of("rt-abcd1234") }]);
        assert_eq!(locked[0], json!({ "id": "rt-abcd1234", "label": "Studio", "kind": "lmstudio", "blocked": "locked", "model": "", "ready": true, "agents": [] }));
        // A blocked word the phone does not know blocks nothing it did not ask for.
        assert!(sanitize_launch(&[MobileRuntimeLaunch { blocked: Some("whatever".into()), ..group_of("rt-abcd1234") }]).is_empty());
        let crowd: Vec<MobileRuntimeLaunch> = (0..20).map(|n| MobileRuntimeLaunch { blocked: Some("locked".into()), ..group_of(&format!("rt-abcd{n:04}")) }).collect();
        assert_eq!(sanitize_launch(&crowd).len(), MAX_RUNTIMES);
    }

    fn group_of(id: &str) -> MobileRuntimeLaunch {
        MobileRuntimeLaunch { id: id.into(), label: "Studio".into(), kind: "lmstudio".into(), ..Default::default() }
    }

    #[test]
    fn only_known_refusals_cross_as_themselves() {
        for (code, status) in [
            ("runtime_not_found", StatusCode::NOT_FOUND),
            ("runtime_not_running", StatusCode::CONFLICT),
            ("runtime_refused", StatusCode::CONFLICT),
            ("runtime_unsupported", StatusCode::CONFLICT),
            ("runtime_failed", StatusCode::BAD_GATEWAY),
        ] {
            assert_eq!(refusal(code), (status, code));
        }
        // What a runtime or the backend said never does: an address, a path and a
        // backend error string are each only `desktop_error`.
        for text in [
            "local_runtime_bad_response: HTTP 500 (http://127.0.0.1:1234/v1/models)",
            "not_running",
            "local_runtime_load_failed",
        ] {
            assert_eq!(refusal(text), (StatusCode::BAD_GATEWAY, "desktop_error"), "{text}");
        }
        // The Ollama ones, unchanged.
        assert_eq!(refusal("desktop_unavailable"), (StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"));
        assert_eq!(refusal("local_models_disabled"), (StatusCode::FORBIDDEN, "local_models_disabled"));
        assert_eq!(refusal("model_not_installed"), (StatusCode::NOT_FOUND, "model_not_installed"));
        assert_eq!(refusal("model_not_local"), (StatusCode::BAD_REQUEST, "model_not_local"));
        for code in ["model_loading", "ollama_not_running", "start_unavailable"] {
            assert_eq!(refusal(code), (StatusCode::CONFLICT, code));
        }
        assert_eq!(refusal("unknown_request").0, StatusCode::BAD_REQUEST);
        for code in ["applied_response_too_large", "response_too_large"] {
            assert_eq!(refusal(code), (StatusCode::BAD_REQUEST, code));
        }
        assert_eq!(refusal("unreachable").0, StatusCode::BAD_GATEWAY);
        assert_eq!(refusal("connect ECONNREFUSED 127.0.0.1:11434 /home/u/.ollama"), (StatusCode::BAD_GATEWAY, "desktop_error"));
    }

    fn info(name: &str, running: bool) -> crate::commands::ollama::OllamaModelInfo {
        crate::commands::ollama::OllamaModelInfo {
            name: name.into(),
            size: 5,
            parameter_size: Some("8B".into()),
            quantization: Some("Q4_K_M".into()),
            family: None,
            running,
            size_vram: if running { 3 } else { 0 },
            capabilities: Vec::new(),
            digest: "d".into(),
            loaded_size: if running { 4 } else { 0 },
            expires_at: None,
            pinned: false,
            expires_in_secs: running.then_some(240),
            context_length: None,
            remote: false,
        }
    }

    /// A server daemon's own list (`list_from`, the bridge's `listFrom`
    /// ported): resident wins over a load in flight, the tab model is marked
    /// by the listed name, and a down server says whether Start can help.
    #[test]
    fn a_server_lists_like_the_window_bridge() {
        use super::super::protocol::DesktopResponse;
        assert!(is_listed_model("llama3:latest", "llama3"));
        assert!(is_listed_model("reg:5000/ns/m:latest", "reg:5000/ns/m"));
        assert!(!is_listed_model("qwen3.5:9b", "qwen3"));
        assert!(!is_listed_model("llama3:8b", "llama3"));

        let rows = Snapshot::Rows(vec![info("llama3:latest", false), info("qwen3:4b", true), info("mistral:7b", false), info("", false)]);
        let DesktopResponse::LocalModels { server, can_start, models, .. } = list_from(&rows, Some("llama3"), |name| name == "llama3:latest" || name == "qwen3:4b", false, true) else {
            panic!("a list")
        };
        assert_eq!((server.as_str(), can_start), ("running", false));
        assert_eq!(models.len(), 3, "a nameless row is dropped");
        assert_eq!((models[0].state.as_str(), models[0].for_tabs), ("loading", true));
        assert_eq!(models[0].loaded_size, None, "only a resident model has sizes");
        assert_eq!(models[1].state, "loaded", "resident wins over a load in flight");
        assert_eq!((models[1].loaded_size, models[1].vram, models[1].expires_in), (Some(4), Some(3), Some(240)));
        assert_eq!(models[2].state, "idle");

        let down = |server, pending, failed| match list_from(&Snapshot::Down(server), None, |_| false, pending, failed) {
            DesktopResponse::LocalModels { server, can_start, start_failed, models, .. } => (server, can_start, start_failed, models.len()),
            _ => panic!("a list"),
        };
        assert_eq!(down("stopped", false, false), ("stopped".into(), true, false, 0));
        assert_eq!(down("stopped", false, true), ("stopped".into(), true, true, 0), "a failed Start is said");
        assert_eq!(down("stopped", true, true), ("starting".into(), false, false, 0), "a Start in flight");
        assert_eq!(down("unreachable", false, false), ("unreachable".into(), false, false, 0));
    }
}
