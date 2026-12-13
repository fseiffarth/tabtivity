//! LM Studio headless (`llmster`; `docs/local_runtimes_plan.md`), from what it
//! answered when measured (`docs/context/local_runtimes.md`, section 2.2).
//!
//! * **Identity:** `GET /lmstudio-greeting` → `{"lmstudio": true}`. **No HTTP
//!   route returns a version**, so the engine answer has none (never invented).
//! * **Listing:** `GET /api/v1/models`: `key` is the id; `type` (`llm` /
//!   `embedding`, the latter hidden); `capabilities.trained_for_tool_use` and
//!   `.vision`; `max_context_length`; loaded = a non-empty `loaded_instances`,
//!   whose `config.context_length` is the loaded window.
//! * **Every answer's body is read**, not just its status: LM Studio answers a
//!   route it lacks with **HTTP 200 and `{"error": …}`** ([`native::judge`]).
//! * **Load:** `POST /api/v1/models/load` with an **explicit
//!   `context_length`** and `parallel` ([`parallel::load_shape`], one slot
//!   unless the user asked for more): a chat on an unloaded model otherwise
//!   loads it itself at 8192 with 4 slots, which an agent's prompt does not
//!   fit. The slots share the context, so the window reported is one
//!   request's ([`parallel::share`]). The call blocks until the model is ready.
//! * **Unload:** `POST /api/v1/models/unload` takes an `instance_id`, which is
//!   read from the listing, never from the caller.
//! * **Locality is never `Local`:** the REST listing has no local/remote
//!   marker (LM Link can bring another machine's models; `lms ls --json` says,
//!   REST does not). So the answer is `Unsupported(locality_unattested)`.
//! * **Never returned:** nothing of the listing but the named fields below
//!   (the load answer echoes a whole prompt template and is not passed on).

use super::http_local::Target;
use super::native::{self, check_model, listed_id, window, Pace, LOAD_READ_TIMEOUT};
use super::*;
use serde_json::{json, Value};

/// One LM Studio server.
pub struct LmStudio {
    target: Target,
    prefix: String,
    pace: Pace,
    /// How many requests a model loaded from here answers at once.
    parallel: u32,
}

/// One listed model, reduced to what this adapter reads.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    key: String,
    size: Option<u64>,
    max_window: Option<u64>,
    /// `(instance id, window one request can rely on)` per loaded instance.
    instances: Vec<(String, Option<u64>)>,
    tools: Option<bool>,
    vision: Option<bool>,
    thinking: Option<bool>,
}

impl Entry {
    fn loaded(&self) -> bool {
        !self.instances.is_empty()
    }

    fn loaded_window(&self) -> Option<u64> {
        self.instances.iter().filter_map(|(_, w)| *w).max()
    }
}

/// The chat models of a listing body, in order (embedding models are not
/// offered), for a runtime set to `parallel` requests. Pure + tested.
fn entries_in(body: &Value, parallel: u32) -> Vec<Entry> {
    let items = body["models"].as_array().map(Vec::as_slice).unwrap_or_default();
    native::cap_unique(
        items.iter().filter(|m| m["type"].as_str() != Some("embedding")).filter_map(|m| {
            let key = listed_id(&m["key"])?;
            let instances = m["loaded_instances"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default()
                .iter()
                .filter_map(|i| {
                    let config = &i["config"];
                    let one = window(&config["context_length"]).map(|all| parallel::share(all, config["parallel"].as_u64(), parallel));
                    Some((listed_id(&i["id"])?.to_string(), one))
                })
                .collect();
            let caps = &m["capabilities"];
            Some(Entry {
                key: key.to_string(),
                size: m["size_bytes"].as_u64().filter(|n| *n > 0),
                max_window: window(&m["max_context_length"]),
                instances,
                tools: caps["trained_for_tool_use"].as_bool(),
                vision: caps["vision"].as_bool(),
                // `capabilities.reasoning` is in the docs, not in anything
                // measured: only a positive is said.
                thinking: caps.get("reasoning").is_some_and(|r| !r.is_null()).then_some(true),
            })
        }),
        |e| e.key.as_str(),
    )
}

impl LmStudio {
    pub fn new(target: Target, prefix: String) -> LmStudio {
        LmStudio { target, prefix, pace: Pace::LIVE, parallel: 1 }
    }

    /// The same server with the user's number of parallel requests.
    pub fn with_parallel(mut self, parallel: u32) -> LmStudio {
        self.parallel = parallel;
        self
    }

    /// The same server with its own download pacing (tests poll at once).
    pub fn with_pace(mut self, pace: Pace) -> LmStudio {
        self.pace = pace;
        self
    }

    fn path(&self, route: &str) -> String {
        format!("{}{route}", self.prefix)
    }

    fn listing(&self) -> Result<Vec<Entry>, String> {
        Ok(entries_in(&native::get(&self.target, &self.path("/api/v1/models"))?, self.parallel))
    }

    fn entry_of<'a>(listing: &'a [Entry], model: &str) -> Result<&'a Entry, String> {
        listing.iter().find(|e| e.key == model).ok_or_else(|| MODEL_NOT_LISTED.to_string())
    }
}

impl LocalRuntime for LmStudio {
    fn probe(&self) -> Result<Answer<EngineInfo>, String> {
        let greeting = native::identity(&self.target, &self.path("/lmstudio-greeting"))?;
        Ok(match greeting {
            Some(g) if g["lmstudio"].as_bool() == Some(true) => {
                Answer::Known(EngineInfo { engine: RuntimeKind::LmStudio.as_str().to_string(), version: None })
            }
            _ => Answer::unsupported(WHY_ENGINE_UNIDENTIFIED),
        })
    }

    fn list_models(&self) -> Result<Answer<Vec<RuntimeModel>>, String> {
        Ok(Answer::Known(models_of(&self.listing()?)))
    }

    fn capabilities(&self, model: &str) -> Result<Answer<Capabilities>, String> {
        check_model(model)?;
        let listing = self.listing()?;
        let entry = Self::entry_of(&listing, model)?;
        let caps = Capabilities {
            tools: entry.tools,
            thinking: entry.thinking,
            vision: entry.vision,
            // What a chat gets now: the loaded window. An unloaded model would
            // be loaded by the chat at LM Studio's own default, not its maximum.
            context_length: entry.loaded_window(),
        };
        Ok(if caps == Capabilities::default() { Answer::unsupported(WHY_NO_CAPABILITY_LISTING) } else { Answer::Known(caps) })
    }

    fn resident(&self) -> Result<Answer<Vec<String>>, String> {
        Ok(Answer::Known(resident_of(&self.listing()?)))
    }

    fn load(&self, model: &str) -> Result<Answer<()>, String> {
        check_model(model)?;
        let listing = self.listing()?;
        let entry = Self::entry_of(&listing, model)?;
        if entry.loaded() {
            return Ok(Answer::Known(()));
        }
        let (context, slots) = parallel::load_shape(entry.max_window, self.parallel);
        let body = json!({
            "model": entry.key,
            "context_length": context,
            "parallel": slots,
            "echo_load_config": false,
        });
        let answer = native::send(&self.target, "POST", &self.path("/api/v1/models/load"), &body, LOAD_READ_TIMEOUT).map_err(native::settle_err)?;
        if answer["status"].as_str() != Some("loaded") {
            return Err(format!("{}: the server did not report the model loaded", http_local::BAD_RESPONSE));
        }
        Ok(Answer::Known(()))
    }

    fn unload(&self, model: &str) -> Result<Answer<()>, String> {
        check_model(model)?;
        let listing = self.listing()?;
        let entry = Self::entry_of(&listing, model)?;
        // The instance ids are the listing's: a caller never names one.
        for (instance, _) in &entry.instances {
            let answer = native::send(&self.target, "POST", &self.path("/api/v1/models/unload"), &json!({ "instance_id": instance }), http_local::STATUS_READ_TIMEOUT)?;
            if answer["instance_id"].as_str() != Some(instance.as_str()) {
                return Err(format!("{}: the server did not report the model unloaded", http_local::BAD_RESPONSE));
            }
        }
        Ok(Answer::Known(()))
    }

    /// `POST /api/v1/models/download` with the Hub URL built from the checked
    /// `user/repo[:quant]` (the backend writes the URL, never the caller), then
    /// `GET /api/v1/models/download/status/<job_id>` once a pace until
    /// `completed`. The job id is the server's: it goes into the path only
    /// when it is a plain token.
    fn pull(&self, model: &str, progress: &mut dyn FnMut(PullProgress)) -> Result<Answer<()>, String> {
        let reference = native::hf_ref(model)?;
        let mut body = json!({ "model": format!("https://huggingface.co/{}", reference.repo_id()) });
        if let Some(quant) = &reference.quant {
            body["quantization"] = json!(quant);
        }
        let started = native::send(&self.target, "POST", &self.path("/api/v1/models/download"), &body, http_local::STATUS_READ_TIMEOUT)?;
        let mut job = started;
        for poll in 0..self.pace.polls {
            match job_state(&job) {
                JobState::Done => return Ok(Answer::Known(())),
                JobState::Failed => return Err(format!("{PULL_FAILED}: LM Studio reported the download failed")),
                JobState::Running(completed, total) => progress(PullProgress { status: "downloading".to_string(), completed, total }),
            }
            let id = job["job_id"].as_str().filter(|id| native::job_id_ok(id)).ok_or_else(|| format!("{}: the download has no job id", http_local::BAD_RESPONSE))?;
            if poll + 1 < self.pace.polls {
                std::thread::sleep(self.pace.every);
            }
            job = native::get(&self.target, &self.path(&format!("/api/v1/models/download/status/{id}")))?;
        }
        Err(format!("{NOT_SETTLED}: the download is still going"))
    }

    fn delete(&self, _model: &str) -> Result<Answer<()>, String> {
        // No delete route in REST or in `lms` (measured).
        Ok(Answer::unsupported(WHY_NO_DELETE_API))
    }

    /// Never `Local`, and nothing is asked: the REST listing has no marker.
    fn locality(&self, _model: &str) -> Result<Answer<Locality>, String> {
        Ok(Answer::unsupported(WHY_LOCALITY_UNATTESTED))
    }

    fn endpoints(&self) -> Result<Answer<Endpoints>, String> {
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

/// Where a download job stands, from its status body.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JobState {
    Running(Option<u64>, Option<u64>),
    Done,
    Failed,
}

/// A job body's state: `completed` (or a file already there) is done,
/// `failed`/`cancelled`/`error` (or no status at all) are failures, anything
/// else (`downloading`, a queued or paused job) is still going and reports its
/// bytes. Pure + tested.
fn job_state(job: &Value) -> JobState {
    match job["status"].as_str() {
        Some("completed" | "already_downloaded") => JobState::Done,
        Some("failed" | "cancelled" | "canceled" | "error") | None => JobState::Failed,
        Some(_) => {
            let (completed, total) = native::bytes(job["downloaded_bytes"].as_u64(), job["total_size_bytes"].as_u64());
            JobState::Running(completed, total)
        }
    }
}

fn models_of(listing: &[Entry]) -> Vec<RuntimeModel> {
    listing
        .iter()
        .map(|e| RuntimeModel { id: e.key.clone(), size: e.size, context_length: e.loaded_window().or(e.max_window) })
        .collect()
}

fn resident_of(listing: &[Entry]) -> Vec<String> {
    listing.iter().filter(|e| e.loaded()).map(|e| e.key.clone()).collect()
}
