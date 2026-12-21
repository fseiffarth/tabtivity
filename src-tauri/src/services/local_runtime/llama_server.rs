//! llama.cpp `llama-server` (`docs/local_runtimes_plan.md`), router mode and
//! single-model mode, from what it answered when measured
//! (`docs/context/local_runtimes.md`, section 2.1).
//!
//! * **Identity:** `GET /props` carries `build_info` and
//!   `default_generation_settings`; in router mode also `role: "router"`. The
//!   version is the build id (`b12952-445d5f041`).
//! * **Listing:** `GET /v1/models` (the same body as `GET /models`). In router
//!   mode each entry has `status.value` (`unloaded`, `loading`, `loaded`, …),
//!   `source` (`models_dir` or `cache`: the local-weights marker), the trained
//!   `context_length` and, while loaded, `meta.n_ctx` and `meta.size`. A
//!   single-model server lists without `status`: it still lists and chats, it
//!   just cannot load or unload, and says nothing about residency.
//! * **Abilities** are not in the listing. `chat_template_caps` and
//!   `modalities` come from `GET /props?model=<id>`, which the router proxies
//!   to the loaded child, so they exist only while the model is loaded
//!   (otherwise `Unsupported(model_not_loaded)`, never a guess).
//! * **Load / unload:** `POST /models/load` and `/models/unload` with
//!   `{"model": id}` return `{"success": true}` **before** the model is ready
//!   (unload is asynchronous too), so both poll the listing, bounded
//!   ([`Settle`]), and answer [`NOT_SETTLED`] when the state did not arrive.
//!   The router's own flags (`-c`, `-np`) decide the window: there is no
//!   per-load context to send. Tabtivity starting the router (step D) must pass
//!   `-c` and `-np` (`parallel`), or a model loads at its trained window.
//!   `meta.n_ctx` is the window of one slot, not `-c`.
//! * **Never returned:** `status.args`, `status.preset` and `/props`'s
//!   `model_path` hold absolute paths; only the named fields below are read.

use super::http_local::Target;
use super::native::{self, check_model, clean, listed_id, window};
use super::*;
use serde_json::{json, Value};
use std::time::Duration;

/// How long a load or unload that returns before it is done is waited for.
#[derive(Debug, Clone, Copy)]
pub struct Settle {
    pub every: Duration,
    pub load_polls: u32,
    pub unload_polls: u32,
    /// How long a download's event stream may stay silent before it is given up.
    pub idle: Duration,
    /// How long one download is followed at all: a stream that keeps sending
    /// other events (another model's, keep-alives) never goes idle, and the
    /// download holds a worker and the runtime's one job until it ends.
    pub total: Duration,
}

impl Settle {
    /// A load may take minutes (a 30 GB model from a slow disk); an unload
    /// seconds.
    pub const LIVE: Settle =
        Settle { every: Duration::from_secs(1), load_polls: 180, unload_polls: 15, idle: Duration::from_secs(180), total: Duration::from_secs(6 * 3600) };
}

/// One `llama-server`.
pub struct LlamaServer {
    target: Target,
    prefix: String,
    settle: Settle,
}

/// The sources the router marks as weights on this machine's disk.
const LOCAL_SOURCES: [&str; 2] = ["models_dir", "cache"];

/// One listed model, reduced to what this adapter reads.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    id: String,
    /// `status.value`; `None` for a server that does not report one.
    state: Option<String>,
    failed: bool,
    source: Option<String>,
    trained_window: Option<u64>,
    loaded_window: Option<u64>,
    size: Option<u64>,
    vision: Option<bool>,
    /// `can_remove`: a model the router downloaded into its cache, not a file of `--models-dir`.
    can_remove: bool,
}

impl Entry {
    fn loaded(&self) -> bool {
        self.state.as_deref() == Some("loaded")
    }
}

/// The models of a listing body, in order. Pure + tested.
fn entries_in(body: &Value) -> Vec<Entry> {
    let items = body["data"].as_array().map(Vec::as_slice).unwrap_or_default();
    native::cap_unique(
        items.iter().filter_map(|m| {
            let id = listed_id(&m["id"])?;
            let state = m["status"]["value"].as_str().map(|s| clean(s, 24));
            let image = m["architecture"]["input_modalities"].as_array().map(|a| a.iter().any(|x| x.as_str() == Some("image")));
            Some(Entry {
                id: id.to_string(),
                failed: state.is_some() && m["status"]["failed"].as_bool() == Some(true),
                state,
                source: m["source"].as_str().map(|s| clean(s, 24)),
                trained_window: window(&m["context_length"]).or_else(|| window(&m["meta"]["n_ctx_train"])),
                loaded_window: window(&m["meta"]["n_ctx"]),
                size: m["meta"]["size"].as_u64().filter(|n| *n > 0),
                vision: image,
                can_remove: m["can_remove"].as_bool() == Some(true),
            })
        }),
        |e| e.id.as_str(),
    )
}

/// What the loaded child's `/props` says a model can do. Pure + tested.
fn capabilities_in(props: &Value, entry: &Entry) -> Capabilities {
    let caps = &props["chat_template_caps"];
    let tools = match (caps["supports_tool_calls"].as_bool(), caps["supports_tools"].as_bool()) {
        (Some(true), _) | (_, Some(true)) => Some(true),
        (Some(false), _) | (_, Some(false)) => Some(false),
        _ => None,
    };
    Capabilities {
        tools,
        // Effort levels are not all of thinking: only a positive is said.
        thinking: (caps["supports_reasoning_effort"].as_bool() == Some(true)).then_some(true),
        vision: props["modalities"]["vision"].as_bool().or(entry.vision),
        context_length: entry.loaded_window.or_else(|| window(&props["default_generation_settings"]["n_ctx"])),
    }
}

impl LlamaServer {
    pub fn new(target: Target, prefix: String) -> LlamaServer {
        LlamaServer { target, prefix, settle: Settle::LIVE }
    }

    /// The same server with its own pacing (tests poll at once).
    pub fn with_settle(mut self, settle: Settle) -> LlamaServer {
        self.settle = settle;
        self
    }

    fn path(&self, route: &str) -> String {
        format!("{}{route}", self.prefix)
    }

    fn listing(&self) -> Result<Vec<Entry>, String> {
        Ok(entries_in(&native::get(&self.target, &self.path("/v1/models"))?))
    }

    /// `GET /props[?model=<id>]` when it answers as llama-server's.
    fn props(&self, model: Option<&str>) -> Result<Option<Value>, String> {
        let route = match model {
            // A listed id: letters, digits and `. _ - : / @`, fit for a query as it is.
            Some(id) => format!("/props?model={id}"),
            None => "/props".to_string(),
        };
        Ok(native::identity(&self.target, &self.path(&route))?.filter(|p| p["build_info"].is_string() && p.get("default_generation_settings").is_some()))
    }

    /// Whether this is a router (`role: "router"`), the only mode that loads
    /// and unloads.
    fn is_router(&self) -> Result<bool, String> {
        Ok(self.props(None)?.is_some_and(|p| p["role"].as_str() == Some("router")))
    }

    /// Poll the listing until `model` is (not) loaded: the load and unload
    /// routes answer before the state changes.
    fn settle(&self, model: &str, want_loaded: bool, polls: u32) -> Result<Answer<()>, String> {
        for poll in 0..polls {
            let listing = self.listing()?;
            let entry = listing.iter().find(|e| e.id == model);
            match entry {
                Some(e) if want_loaded && e.failed => return Err(format!("{LOAD_FAILED}: the server could not load the model")),
                Some(e) if want_loaded && e.loaded() => return Ok(Answer::Known(())),
                Some(e) if !want_loaded && e.state.as_deref() == Some("unloaded") => return Ok(Answer::Known(())),
                None => return Err(MODEL_NOT_LISTED.to_string()),
                _ => {}
            }
            if poll + 1 < polls {
                std::thread::sleep(self.settle.every);
            }
        }
        Err(format!("{NOT_SETTLED}: the model did not reach the asked state yet"))
    }

    /// Ask the router to load or unload `model` (which the listing offers),
    /// then wait for the state.
    fn move_model(&self, model: &str, load: bool) -> Result<Answer<()>, String> {
        check_model(model)?;
        if !self.is_router()? {
            return Ok(Answer::unsupported(WHY_NOT_ROUTER));
        }
        let listing = self.listing()?;
        let entry = listing.iter().find(|e| e.id == model).ok_or_else(|| MODEL_NOT_LISTED.to_string())?;
        let settled = if load { entry.loaded() } else { entry.state.as_deref() == Some("unloaded") };
        if settled {
            return Ok(Answer::Known(()));
        }
        let route = if load { "/models/load" } else { "/models/unload" };
        let answer = native::send(&self.target, "POST", &self.path(route), &json!({ "model": model }), http_local::STATUS_READ_TIMEOUT)?;
        if answer["success"].as_bool() != Some(true) {
            return Err(format!("{}: the router did not accept the request", http_local::BAD_RESPONSE));
        }
        self.settle(model, load, if load { self.settle.load_polls } else { self.settle.unload_polls })
    }
}

impl LocalRuntime for LlamaServer {
    fn probe(&self) -> Result<Answer<EngineInfo>, String> {
        Ok(match self.props(None)? {
            Some(props) => {
                let version = props["build_info"].as_str().and_then(native::version_text);
                Answer::Known(EngineInfo { engine: RuntimeKind::LlamaServer.as_str().to_string(), version })
            }
            None => Answer::unsupported(WHY_ENGINE_UNIDENTIFIED),
        })
    }

    fn list_models(&self) -> Result<Answer<Vec<RuntimeModel>>, String> {
        Ok(Answer::Known(models_of(&self.listing()?)))
    }

    fn capabilities(&self, model: &str) -> Result<Answer<Capabilities>, String> {
        check_model(model)?;
        let listing = self.listing()?;
        let entry = listing.iter().find(|e| e.id == model).ok_or_else(|| MODEL_NOT_LISTED.to_string())?;
        // The router proxies `/props?model=` to the child, which exists only
        // while the model is loaded (and asking would not load it, but would
        // answer the router's stub): say so rather than guess.
        let props = match entry.state.as_deref() {
            Some("loaded") => self.props(Some(model))?,
            Some(_) => return Ok(Answer::unsupported(WHY_MODEL_NOT_LOADED)),
            None => self.props(None)?,
        };
        Ok(match props {
            Some(props) => Answer::Known(capabilities_in(&props, entry)),
            None => Answer::unsupported(WHY_NO_CAPABILITY_LISTING),
        })
    }

    fn resident(&self) -> Result<Answer<Vec<String>>, String> {
        Ok(resident_of(&self.listing()?))
    }

    fn load(&self, model: &str) -> Result<Answer<()>, String> {
        self.move_model(model, true)
    }

    fn unload(&self, model: &str) -> Result<Answer<()>, String> {
        self.move_model(model, false)
    }

    /// `POST /models` `{"model": "<user>/<repo>[:quant]"}` starts a background download
    /// into the router's cache; its progress is `GET /models/sse`, opened **first** so no
    /// event is missed. Ends on `download_finished` (or the model's status leaving
    /// `downloading`), fails on `download_failed`, and ends with [`NOT_SETTLED`] when the
    /// stream goes quiet (read the list again).
    fn pull(&self, model: &str, progress: &mut dyn FnMut(PullProgress)) -> Result<Answer<()>, String> {
        let reference = native::hf_ref(model)?;
        if !self.is_router()? {
            return Ok(Answer::unsupported(WHY_NOT_ROUTER));
        }
        let mut events = http_local::open_lines(&self.target, &self.path("/models/sse"), self.settle.idle)?;
        let accepted = native::send(&self.target, "POST", &self.path("/models"), &json!({ "model": reference.text() }), http_local::STATUS_READ_TIMEOUT)?;
        if accepted["success"].as_bool() != Some(true) {
            return Err(format!("{}: the router did not accept the download", http_local::BAD_RESPONSE));
        }
        let repo = reference.repo_id().to_ascii_lowercase();
        let mut downloading = false;
        let started = std::time::Instant::now();
        loop {
            let line = match events.next_line() {
                Ok(Some(line)) => line,
                Ok(None) => return Err(format!("{NOT_SETTLED}: the event stream ended")),
                Err(e) if e == http_local::IDLE => return Err(format!("{NOT_SETTLED}: no event arrived in time")),
                Err(e) => return Err(e),
            };
            if started.elapsed() >= self.settle.total {
                return Err(format!("{NOT_SETTLED}: the download did not end in time"));
            }
            match sse_event(&line, &repo) {
                Some(PullEvent::Progress { completed, total }) => {
                    downloading = true;
                    progress(PullProgress { status: "downloading".to_string(), completed, total });
                }
                Some(PullEvent::Status(status)) => match status.as_str() {
                    "downloading" => downloading = true,
                    "failed" | "error" => return Err(format!("{PULL_FAILED}: the router reported the download failed")),
                    // The model left `downloading` for another state: it is on disk.
                    _ if downloading => return Ok(Answer::Known(())),
                    _ => {}
                },
                Some(PullEvent::Finished) => return Ok(Answer::Known(())),
                Some(PullEvent::Failed) => return Err(format!("{PULL_FAILED}: the router reported the download failed")),
                None => {}
            }
        }
    }

    /// `DELETE /models?model=<id>` (the id **in the query string**; a body is refused). Only a
    /// model the router downloaded into its cache goes: one from `--models-dir` is
    /// [`WHY_NOT_REMOVABLE`] and nothing is sent.
    fn delete(&self, model: &str) -> Result<Answer<()>, String> {
        check_model(model)?;
        if !self.is_router()? {
            return Ok(Answer::unsupported(WHY_NOT_ROUTER));
        }
        let listing = self.listing()?;
        let entry = listing.iter().find(|e| e.id == model).ok_or_else(|| MODEL_NOT_LISTED.to_string())?;
        if !entry.can_remove {
            return Ok(Answer::unsupported(WHY_NOT_REMOVABLE));
        }
        let route = self.path(&format!("/models?model={}", query_escape(model)));
        let answer = native::judge(http_local::request(&self.target, "DELETE", &route, None, http_local::STATUS_READ_TIMEOUT)?)?;
        if answer["success"].as_bool() != Some(true) {
            return Err(format!("{}: the router did not report the model removed", http_local::BAD_RESPONSE));
        }
        Ok(Answer::Known(()))
    }

    /// `Local` only when `/props` is llama-server's and the router's listing
    /// marks the model `models_dir` or `cache`. A server that reports no
    /// source (single-model mode) cannot attest it.
    fn locality(&self, model: &str) -> Result<Answer<Locality>, String> {
        check_model(model)?;
        if self.props(None)?.is_none() {
            return Ok(Answer::unsupported(WHY_LOCALITY_UNATTESTED));
        }
        let listing = self.listing()?;
        let Some(entry) = listing.iter().find(|e| e.id == model) else {
            return Ok(Answer::Known(Locality::NotLocal("model_not_installed".to_string())));
        };
        Ok(match entry.source.as_deref() {
            Some(source) if LOCAL_SOURCES.contains(&source) => Answer::Known(Locality::Local),
            Some(_) => Answer::Known(Locality::NotLocal("model_not_local".to_string())),
            None => Answer::unsupported(WHY_LOCALITY_UNATTESTED),
        })
    }

    fn endpoints(&self) -> Result<Answer<Endpoints>, String> {
        native::endpoints(&self.target, &self.prefix)
    }

    fn can_load(&self) -> Result<Answer<()>, String> {
        Ok(if self.is_router()? { Answer::Known(()) } else { Answer::unsupported(WHY_NOT_ROUTER) })
    }

    fn models_snapshot(&self) -> Result<ModelList, String> {
        let listing = self.listing()?;
        let load = self.can_load()?;
        let removable = match &load {
            Answer::Known(()) => Answer::Known(listing.iter().filter(|e| e.can_remove).map(|e| e.id.clone()).collect()),
            Answer::Unsupported(why) => Answer::Unsupported(why.clone()),
        };
        Ok(ModelList { models: Answer::Known(models_of(&listing)), resident: resident_of(&listing), load, removable })
    }
}

/// One event of the router's `GET /models/sse` stream that concerns the download.
#[derive(Debug, Clone, PartialEq, Eq)]
enum PullEvent {
    Progress { completed: Option<u64>, total: Option<u64> },
    Status(String),
    Finished,
    Failed,
}

/// The download event a stream line carries for the repo `repo` (`user/repo`,
/// lowercase), or `None` for another model's event, a comment, a partial line
/// or an event kind this does not use. Progress sums every file of the repo
/// (`{url: {done, total}}`). Pure + tested.
fn sse_event(line: &str, repo: &str) -> Option<PullEvent> {
    let json = line.strip_prefix("data:")?.trim();
    let event: Value = serde_json::from_str(json).ok()?;
    let model = event["model"].as_str()?.to_ascii_lowercase();
    if model.split(':').next()? != repo {
        return None;
    }
    match event["event"].as_str()? {
        "download_progress" => {
            let files = event["data"]["progress"].as_object()?;
            let done: u64 = files.values().filter_map(|f| f["done"].as_u64()).sum();
            let total: u64 = files.values().filter_map(|f| f["total"].as_u64()).sum();
            let (completed, total) = native::bytes(Some(done), Some(total));
            Some(PullEvent::Progress { completed, total })
        }
        "model_status" => Some(PullEvent::Status(clean(event["data"]["status"].as_str()?, 24))),
        "download_finished" => Some(PullEvent::Finished),
        "download_failed" => Some(PullEvent::Failed),
        _ => None,
    }
}

/// `text` as a query value: everything but unreserved characters and `/ :` percent-escaped.
fn query_escape(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/' | b':') { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn models_of(listing: &[Entry]) -> Vec<RuntimeModel> {
    listing
        .iter()
        // The window a chat gets is the loaded one; an unloaded model shows its trained maximum.
        .map(|e| RuntimeModel { id: e.id.clone(), size: e.size, context_length: e.loaded_window.or(e.trained_window) })
        .collect()
}

/// Residency from `status.value`; a server that reports none cannot say.
fn resident_of(listing: &[Entry]) -> Answer<Vec<String>> {
    if listing.iter().all(|e| e.state.is_none()) && !listing.is_empty() {
        return Answer::unsupported(WHY_NO_RESIDENCY_API);
    }
    Answer::Known(listing.iter().filter(|e| e.loaded()).map(|e| e.id.clone()).collect())
}

#[cfg(test)]
pub(super) mod test_support {
    use super::*;

    /// A server that polls at once, for tests.
    pub fn instant(target: Target, prefix: &str) -> LlamaServer {
        LlamaServer::new(target, prefix.to_string()).with_settle(Settle {
            every: Duration::ZERO,
            load_polls: 3,
            unload_polls: 3,
            idle: Duration::from_secs(1),
            total: Duration::from_secs(60),
        })
    }
}
