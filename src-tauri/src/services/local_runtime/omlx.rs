//! oMLX (`omlx serve`, the oMLX app; Apple Silicon Macs only), from its source
//! at 0.8.6rc1 (`docs/context/local_runtimes.md`, oMLX): unlike the other
//! native kinds no running server was measured, so every answer is held to the
//! named fields below and anything else is an error or "not said".
//!
//! * **Connect-only:** the app neither installs nor starts it.
//! * **Identity:** `GET /api/status` (`status: "ok"`, a `version` and
//!   `models_discovered`). `/health` names no version and no engine.
//! * **Listing:** two reads. `GET /v1/models/status` has the details of every
//!   model, hidden ones, drafters and embedding models included; `GET
//!   /v1/models` says which are offered, under their alias when they have one.
//!   Offered here: the `llm` and `vlm` models of the first that the second
//!   lists, by their own id (chat takes both names, load and unload only that
//!   one).
//! * **Profiles:** a profile shown as a model (`source_model_id`) runs on its
//!   base model's engine, so it is loaded and unloaded through the base.
//! * **Load:** `POST /v1/models/<id>/load` blocks until the model is ready and
//!   takes no window: the KV cache grows, `max_context_window` is the limit a
//!   chat gets whether the model is loaded or not.
//! * **Unload:** `POST /v1/models/<id>/unload` answers 202 while it still aborts
//!   running requests: the listing is then polled.
//! * **Key:** every route read here answers 401 without the key the user set
//!   ([`NEEDS_KEY`]; [`KEY_REJECTED`] when one was sent); the saved one rides
//!   each request (`RuntimeRecord::local_key`).
//! * **The key is sent only after a greeting** ([`Omlx::greet`]): macOS has no
//!   listener-owner gate and 8000 is a common port, so a keyless `GET /health`
//!   must answer in oMLX's shape first. That keeps the key from another
//!   program by accident, not from one that poses as oMLX (threat model 174).
//! * **Only `/v1` and `/api/status`.** Downloads and deletes exist only in its
//!   admin API, which wants the *main* key; that API also changes the server's
//!   settings, and a saved key reaches the agent tabs, so a sub key must do.
//! * **Locality is never attested:** a paired Mac or PC may compute part of a
//!   prompt (its Prefill Accelerator) and no `/v1` answer says so.
//! * **Never returned:** `model_path`, `source_path`.

use super::http_local::{Response, Target, STATUS_READ_TIMEOUT};
use super::native::{self, check_model, listed_id, window, Pace, LOAD_READ_TIMEOUT};
use super::*;
use serde_json::Value;
use std::time::Duration;

/// One oMLX server.
pub struct Omlx {
    target: Target,
    prefix: String,
    settle: Pace,
    /// The server greeted as an oMLX: asked once per adapter.
    greeted: std::sync::OnceLock<()>,
}

/// How long an unload that was only queued is followed.
const SETTLE: Pace = Pace { every: Duration::from_millis(500), polls: 30 };

/// One offered model, reduced to what this adapter reads.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    id: String,
    /// The model a profile runs on; `None` for a model of its own.
    base: Option<String>,
    size: Option<u64>,
    window: Option<u64>,
    vision: bool,
    /// The chat template has a thinking switch.
    thinking: bool,
    loaded: bool,
    /// Split across several Macs.
    distributed: bool,
}

impl Entry {
    /// The id load and unload take.
    fn engine_id(&self) -> &str {
        self.base.as_deref().unwrap_or(&self.id)
    }
}

/// The chat models of a `/v1/models/status` body that the `/v1/models` body
/// `offered` lists, in order. Pure + tested.
fn entries_in(status: &Value, offered: &Value) -> Vec<Entry> {
    let items = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let names: std::collections::HashSet<String> = items(&offered["data"]).iter().filter_map(|m| m["id"].as_str().map(str::to_string)).collect();
    let shown = |v: &Value| v.as_str().is_some_and(|name| names.contains(name));
    native::cap_unique(
        items(&status["models"]).iter().filter_map(|m| {
            let vision = match m["model_type"].as_str() {
                Some("llm") => false,
                Some("vlm") => true,
                _ => return None,
            };
            if !shown(&m["id"]) && !shown(&m["model_alias"]) {
                return None;
            }
            let base = match &m["source_model_id"] {
                Value::Null => None,
                named => Some(listed_id(named)?.to_string()),
            };
            Some(Entry {
                id: listed_id(&m["id"])?.to_string(),
                base,
                size: m["estimated_size"].as_u64().filter(|n| *n > 0),
                window: window(&m["max_context_window"]),
                vision,
                thinking: m["thinking_default"].is_boolean(),
                loaded: m["loaded"].as_bool() == Some(true),
                distributed: m["distributed"].as_bool() == Some(true),
            })
        }),
        |e| e.id.as_str(),
    )
}

impl Omlx {
    pub fn new(target: Target, prefix: String) -> Omlx {
        Omlx { target, prefix, settle: SETTLE, greeted: Default::default() }
    }

    /// The same server with its own unload pacing (tests poll at once).
    #[cfg(test)]
    pub fn with_settle(mut self, settle: Pace) -> Omlx {
        self.settle = settle;
        self
    }

    /// Before the key goes out: what listens must answer a keyless `GET
    /// /health` (which oMLX serves without a key, with 503 while it starts) in
    /// oMLX's shape, else [`NOT_OMLX`]. Nothing to ask without a key.
    fn greet(&self) -> Result<(), String> {
        if self.target.runtime_key.is_none() || self.greeted.get().is_some() {
            return Ok(());
        }
        let keyless = Target { runtime_key: None, ..self.target.clone() };
        let answer = http_local::request(&keyless, "GET", &format!("{}/health", self.prefix), None, STATUS_READ_TIMEOUT)?;
        let health: Value = serde_json::from_str(&answer.body).unwrap_or(Value::Null);
        let shaped = matches!(answer.status, 200 | 503)
            && matches!(health["status"].as_str(), Some("healthy" | "loading"))
            && health["pid"].is_u64()
            && ["engine_pool", "mcp", "default_model"].iter().all(|field| health.get(field).is_some());
        if !shaped {
            return Err(format!("{NOT_OMLX}: the saved key was not sent"));
        }
        let _ = self.greeted.set(());
        Ok(())
    }

    /// One request, after [`Self::greet`]; a 401 is [`NEEDS_KEY`] with no key
    /// saved, [`KEY_REJECTED`] with one.
    fn ask(&self, method: &str, route: &str, timeout: Duration) -> Result<Response, String> {
        self.greet()?;
        let answer = http_local::request(&self.target, method, &format!("{}{route}", self.prefix), None, timeout)?;
        if answer.status == 401 {
            let code = if self.target.runtime_key.is_some() { KEY_REJECTED } else { NEEDS_KEY };
            return Err(code.to_string());
        }
        Ok(answer)
    }

    fn get(&self, route: &str) -> Result<Value, String> {
        native::judge(self.ask("GET", route, STATUS_READ_TIMEOUT)?)
    }

    fn listing(&self) -> Result<Vec<Entry>, String> {
        let offered = self.get("/v1/models")?;
        let status = self.get("/v1/models/status")?;
        if !status["models"].is_array() {
            return Err(format!("{BAD_RESPONSE}: the status answer lists no models"));
        }
        Ok(entries_in(&status, &offered))
    }

    fn entry(&self, model: &str) -> Result<Entry, String> {
        check_model(model)?;
        self.listing()?.into_iter().find(|e| e.id == model).ok_or_else(|| MODEL_NOT_LISTED.to_string())
    }

    /// The error of a load or unload that was sent: one that says nothing of
    /// the outcome is [`NOT_SETTLED`].
    fn moved_err(e: String) -> String {
        if [NEEDS_KEY, KEY_REJECTED, NOT_OMLX].iter().any(|code| e.starts_with(code)) {
            return e;
        }
        native::settle_err(e)
    }

    /// The route that moves `entry`, or `None` for an id with a `/` in it,
    /// which that route cannot carry (a chat still loads such a model). Any
    /// other listed id is letters, digits and `. _ - : @`: fit for a path.
    fn move_route(entry: &Entry, verb: &str) -> Option<String> {
        let id = entry.engine_id();
        (!id.contains('/')).then(|| format!("/v1/models/{id}/{verb}"))
    }

    /// Poll the listing until `model` is out of memory.
    fn settle_unloaded(&self, model: &str) -> Result<Answer<()>, String> {
        for poll in 0..self.settle.polls {
            if !self.entry(model)?.loaded {
                return Ok(Answer::Known(()));
            }
            if poll + 1 < self.settle.polls {
                std::thread::sleep(self.settle.every);
            }
        }
        Err(format!("{NOT_SETTLED}: the model is still being unloaded"))
    }
}

impl LocalRuntime for Omlx {
    fn probe(&self) -> Result<Answer<EngineInfo>, String> {
        let answer = match self.ask("GET", "/api/status", STATUS_READ_TIMEOUT) {
            Err(e) if e.starts_with(NOT_OMLX) => return Ok(Answer::unsupported(WHY_ENGINE_UNIDENTIFIED)),
            answer => answer?,
        };
        let status = native::judge(answer).ok().filter(|s| s["status"].as_str() == Some("ok") && s["version"].is_string() && s["models_discovered"].is_u64());
        Ok(match status {
            Some(status) => {
                let version = status["version"].as_str().and_then(native::version_text);
                Answer::Known(EngineInfo { engine: RuntimeKind::Omlx.as_str().to_string(), version })
            }
            None => Answer::unsupported(WHY_ENGINE_UNIDENTIFIED),
        })
    }

    fn list_models(&self) -> Result<Answer<Vec<RuntimeModel>>, String> {
        Ok(Answer::Known(models_of(&self.listing()?)))
    }

    /// Whether the model can call tools is not listed (its chat template
    /// decides), so it is not said.
    fn capabilities(&self, model: &str) -> Result<Answer<Capabilities>, String> {
        let entry = self.entry(model)?;
        Ok(Answer::Known(Capabilities {
            tools: None,
            thinking: entry.thinking.then_some(true),
            vision: Some(entry.vision),
            context_length: entry.window,
        }))
    }

    fn resident(&self) -> Result<Answer<Vec<String>>, String> {
        Ok(Answer::Known(resident_of(&self.listing()?)))
    }

    fn load(&self, model: &str) -> Result<Answer<()>, String> {
        let entry = self.entry(model)?;
        // Asked even for a model listed as loaded: one whose unload is queued
        // still lists so, and only the server tells them apart.
        let Some(route) = Self::move_route(&entry, "load") else {
            return Ok(if entry.loaded { Answer::Known(()) } else { Answer::unsupported(WHY_NO_LOAD_API) });
        };
        let answer = self.ask("POST", &route, LOAD_READ_TIMEOUT).map_err(Self::moved_err)?;
        match answer.status {
            404 => return Err(MODEL_NOT_LISTED.to_string()),
            // Too large, not enough memory, busy or broken: its text can carry a path.
            status if !answer.is_success() => return Err(format!("{LOAD_FAILED}: HTTP {status}")),
            _ => {}
        }
        if native::judge(answer)?["status"].as_str() != Some("ok") {
            return Err(format!("{BAD_RESPONSE}: the server did not report the model loaded"));
        }
        Ok(Answer::Known(()))
    }

    fn unload(&self, model: &str) -> Result<Answer<()>, String> {
        let entry = self.entry(model)?;
        if !entry.loaded {
            return Ok(Answer::Known(()));
        }
        let Some(route) = Self::move_route(&entry, "unload") else { return Ok(Answer::unsupported(WHY_NO_LOAD_API)) };
        let answer = match self.ask("POST", &route, STATUS_READ_TIMEOUT).map_err(Self::moved_err) {
            // It waits for a load in progress and may well happen: the list says.
            Err(e) if e.starts_with(NOT_SETTLED) => return self.settle_unloaded(model),
            answer => answer?,
        };
        match answer.status {
            // Queued behind the requests it aborts, or gone since the listing: the list says.
            202 | 400 => self.settle_unloaded(model),
            404 => Err(MODEL_NOT_LISTED.to_string()),
            409 => Err(format!("{NOT_SETTLED}: the model is still loading")),
            _ => match native::judge(answer)?["status"].as_str() {
                Some("ok") => Ok(Answer::Known(())),
                _ => Err(format!("{BAD_RESPONSE}: the server did not report the model unloaded")),
            },
        }
    }

    fn pull(&self, _model: &str, _progress: &mut dyn FnMut(PullProgress)) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_NO_PULL_API))
    }

    fn delete(&self, _model: &str) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_NO_DELETE_API))
    }

    fn locality(&self, model: &str) -> Result<Answer<Locality>, String> {
        check_model(model)?;
        Ok(match self.listing()?.iter().find(|e| e.id == model) {
            None => Answer::Known(Locality::NotLocal("model_not_installed".to_string())),
            Some(e) if e.distributed => Answer::Known(Locality::NotLocal("model_not_local".to_string())),
            Some(_) => Answer::unsupported(WHY_LOCALITY_UNATTESTED),
        })
    }

    fn endpoints(&self) -> Result<Answer<Endpoints>, String> {
        self.greet()?;
        native::endpoints(&self.target, &self.prefix)
    }

    fn can_load(&self) -> Result<Answer<()>, String> {
        Ok(Answer::Known(()))
    }

    fn models_snapshot(&self) -> Result<ModelList, String> {
        let listing = self.listing()?;
        Ok(ModelList {
            models: Answer::Known(models_of(&listing)),
            resident: Answer::Known(resident_of(&listing)),
            load: self.can_load()?,
            removable: Answer::unsupported(WHY_NO_DELETE_API),
        })
    }
}

/// Whether the saved key of `record` may be handed to an agent tab, which then
/// sends it by itself: an oMLX with a key must greet as one. Nobody listening
/// is fine, as for every runtime. Blocking.
pub(super) fn vet_for_tab(record: &RuntimeRecord) -> Result<(), String> {
    if !record.saves_key() {
        return Ok(());
    }
    match Omlx::new(record.target(), record.base.prefix.clone()).greet() {
        Err(e) if e != NOT_RUNNING => Err(e),
        _ => Ok(()),
    }
}

fn models_of(listing: &[Entry]) -> Vec<RuntimeModel> {
    listing.iter().map(|e| RuntimeModel { id: e.id.clone(), size: e.size, context_length: e.window }).collect()
}

fn resident_of(listing: &[Entry]) -> Vec<String> {
    listing.iter().filter(|e| e.loaded).map(|e| e.id.clone()).collect()
}
