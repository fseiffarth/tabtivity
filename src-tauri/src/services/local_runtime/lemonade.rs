//! Lemonade (`lemond`; `docs/local_runtimes_plan.md`), from what it answered
//! when measured (`docs/context/local_runtimes.md`, section 2.3).
//!
//! * **Identity:** `GET /v1/health` (`status: "ok"` and a `version`, with the
//!   `websocket_port` / `all_models_loaded` fields only Lemonade has). **Never
//!   `/api/version`**: Lemonade's Ollama-compatible route answers a made-up
//!   Ollama version (`0.16.1`), and `/api/tags` a zero digest.
//! * **Listing:** `GET /v1/models` lists the *downloaded* models. `labels`
//!   say what a model can do (`chat`, `tool-calling`, `reasoning`, `vision`;
//!   only `chat` models are offered), `max_context_window` its trained maximum,
//!   `downloaded`, `source`, `checkpoint_status`, and, for a cloud model,
//!   `cloud_provider`.
//! * **Residency** and where a model runs are in `GET /v1/health`
//!   `all_models_loaded[]` (`model_name`, `device`, `recipe_options.ctx_size`).
//!   The device (`cpu`, …) is read nowhere yet: the rows show no CPU/GPU
//!   wording (plan, Design → Frontend).
//! * **Load:** `POST /v1/load` `{"model_name", "ctx_size"}` ([`load_context`];
//!   `ctx_size` only for a `llamacpp` model). It blocks until the model is
//!   ready.
//! * **Unload always sends `model_name`:** an empty body (or `{}`) unloads
//!   **every** model. A missing name is refused before any request, and the
//!   name has to be one the listing offers.
//! * **Locality:** `Local` only when the health route identified Lemonade and
//!   the listing marks the model downloaded, from a local source and with no
//!   `cloud_provider`.
//! * **Never returned:** `checkpoint`, `checkpoints` and the health's
//!   `launch_command` hold absolute paths; only the named fields are read.

use super::http_local::Target;
use super::native::{self, check_model, listed_id, window, Pace, LOAD_READ_TIMEOUT};
use super::*;
use serde_json::{json, Value};

/// One Lemonade server.
pub struct Lemonade {
    target: Target,
    prefix: String,
    pace: Pace,
}

/// The `source` values that mean weights on a disk (Lemonade's docs add
/// `local_path` and `local_upload` to the two measured).
const LOCAL_SOURCES: [&str; 5] = ["huggingface", "modelscope", "extra_models_dir", "local_path", "local_upload"];

/// One listed model, reduced to what this adapter reads.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Entry {
    id: String,
    /// GiB in the listing, as bytes.
    size: Option<u64>,
    max_window: Option<u64>,
    /// `context_length`: the loaded window while loaded, else the maximum again.
    window: Option<u64>,
    downloaded: bool,
    /// `labels` as listed; `None` when the entry has none.
    labels: Option<Vec<String>>,
    source: Option<String>,
    cloud: bool,
    /// Every required checkpoint file is present; `None` when the entry lists none.
    present: Option<bool>,
    llamacpp: bool,
}

impl Entry {
    fn label(&self, name: &str) -> Option<bool> {
        self.labels.as_ref().map(|l| l.iter().any(|x| x == name))
    }

    /// A model a chat can be had with: labelled `chat`, or not labelled at all.
    fn chat(&self) -> bool {
        self.label("chat").unwrap_or(true)
    }

    /// A model Lemonade downloaded from a hub, which it may delete; never a
    /// file the user pointed it at, and never a cloud entry.
    fn removable(&self) -> bool {
        !self.cloud && self.source.as_deref().is_some_and(|s| REMOVABLE_SOURCES.contains(&s))
    }
}

/// The `source` values of models Lemonade fetched itself.
const REMOVABLE_SOURCES: [&str; 2] = ["huggingface", "modelscope"];

/// Where a download job stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum JobState {
    Running(Option<u64>, Option<u64>),
    Done,
    Failed,
}

/// A job object's state: `complete` is done, a job that stopped without
/// completing is a failure, a running one reports the bytes over all its
/// files (`overall_bytes_downloaded` of `total_download_size`). Pure + tested.
fn job_state(job: &Value) -> JobState {
    if job["complete"].as_bool() == Some(true) || job["status"].as_str() == Some("completed") {
        return JobState::Done;
    }
    if job["running"].as_bool() == Some(false) {
        return JobState::Failed;
    }
    let (completed, total) = native::bytes(job["overall_bytes_downloaded"].as_u64(), job["total_download_size"].as_u64());
    JobState::Running(completed, total)
}

/// The downloaded chat models of a listing body, in order. Pure + tested.
fn entries_in(body: &Value) -> Vec<Entry> {
    let items = body["data"].as_array().map(Vec::as_slice).unwrap_or_default();
    let entries = native::cap_unique(
        items.iter().filter_map(|m| {
            let id = listed_id(&m["id"])?;
            let labels = m["labels"].as_array().map(|a| a.iter().filter_map(|l| l.as_str().map(|l| native::clean(l, 32))).collect());
            let required: Vec<bool> = m["checkpoint_status"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default()
                .iter()
                .filter(|c| c["required"].as_bool() != Some(false))
                .filter_map(|c| c["present"].as_bool())
                .collect();
            Some(Entry {
                id: id.to_string(),
                size: m["size"].as_f64().filter(|g| g.is_finite() && *g > 0.0 && *g < 100_000.0).map(|g| (g * 1_073_741_824.0) as u64),
                max_window: window(&m["max_context_window"]),
                window: window(&m["context_length"]),
                // A listing of downloaded models; an entry that says it is not is skipped below.
                downloaded: m["downloaded"].as_bool().unwrap_or(true),
                labels,
                source: m["source"].as_str().map(|s| native::clean(s, 32)),
                cloud: m.get("cloud_provider").is_some_and(|c| !c.is_null()),
                present: (!required.is_empty()).then(|| required.iter().all(|p| *p)),
                llamacpp: m["recipe"].as_str() == Some("llamacpp"),
            })
        }),
        |e| e.id.as_str(),
    );
    entries.into_iter().filter(|e| e.downloaded && e.chat()).collect()
}

/// The models `GET /v1/health` lists as loaded: `(name, loaded ctx_size)`.
/// `None` when the answer has no such list. Pure + tested.
fn loaded_in(health: &Value) -> Option<Vec<(String, Option<u64>)>> {
    let list = health["all_models_loaded"].as_array()?;
    Some(
        list.iter()
            .filter_map(|m| Some((listed_id(&m["model_name"])?.to_string(), window(&m["recipe_options"]["ctx_size"]))))
            .collect(),
    )
}

impl Lemonade {
    pub fn new(target: Target, prefix: String) -> Lemonade {
        Lemonade { target, prefix, pace: Pace::LIVE }
    }

    /// The same server with its own download pacing (tests poll at once).
    pub fn with_pace(mut self, pace: Pace) -> Lemonade {
        self.pace = pace;
        self
    }

    fn path(&self, route: &str) -> String {
        format!("{}{route}", self.prefix)
    }

    fn listing(&self) -> Result<Vec<Entry>, String> {
        Ok(entries_in(&native::get(&self.target, &self.path("/v1/models"))?))
    }

    /// `GET /v1/health` when it answers as Lemonade's.
    fn health(&self) -> Result<Option<Value>, String> {
        let health = native::identity(&self.target, &self.path("/v1/health"))?;
        Ok(health.filter(|h| {
            h["status"].as_str() == Some("ok") && h["version"].is_string() && (h["websocket_port"].is_number() || h["all_models_loaded"].is_array())
        }))
    }

    /// The loaded models, from a health answer that is Lemonade's.
    fn loaded(&self) -> Result<Vec<(String, Option<u64>)>, String> {
        let health = self.health()?.ok_or_else(|| format!("{}: the health route did not answer as Lemonade's", http_local::BAD_RESPONSE))?;
        loaded_in(&health).ok_or_else(|| format!("{}: the health answer lists no models", http_local::BAD_RESPONSE))
    }

    fn entry_of<'a>(listing: &'a [Entry], model: &str) -> Result<&'a Entry, String> {
        listing.iter().find(|e| e.id == model).ok_or_else(|| MODEL_NOT_LISTED.to_string())
    }
}

impl LocalRuntime for Lemonade {
    fn probe(&self) -> Result<Answer<EngineInfo>, String> {
        Ok(match self.health()? {
            Some(health) => {
                let version = health["version"].as_str().and_then(native::version_text);
                Answer::Known(EngineInfo { engine: RuntimeKind::Lemonade.as_str().to_string(), version })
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
        let entry = Self::entry_of(&listing, model)?;
        let Some(labels) = &entry.labels else { return Ok(Answer::unsupported(WHY_NO_CAPABILITY_LISTING)) };
        let has = |l: &str| labels.iter().any(|x| x == l);
        // The window a chat gets now: what the health says it is loaded with.
        let context_length = self.loaded()?.into_iter().find(|(name, _)| name == model).and_then(|(_, ctx)| ctx);
        Ok(Answer::Known(Capabilities {
            tools: Some(has("tool-calling")),
            thinking: has("reasoning").then_some(true),
            vision: Some(has("vision")),
            context_length,
        }))
    }

    fn resident(&self) -> Result<Answer<Vec<String>>, String> {
        Ok(Answer::Known(self.loaded()?.into_iter().map(|(name, _)| name).collect()))
    }

    fn load(&self, model: &str) -> Result<Answer<()>, String> {
        check_model(model)?;
        let listing = self.listing()?;
        let entry = Self::entry_of(&listing, model)?;
        if self.loaded()?.iter().any(|(name, _)| name == model) {
            return Ok(Answer::Known(()));
        }
        let mut body = json!({ "model_name": entry.id });
        if entry.llamacpp {
            body["ctx_size"] = json!(load_context(entry.max_window));
        }
        let answer = native::send(&self.target, "POST", &self.path("/v1/load"), &body, LOAD_READ_TIMEOUT).map_err(native::settle_err)?;
        if answer["status"].as_str() != Some("success") {
            return Err(format!("{}: the server did not report the model loaded", http_local::BAD_RESPONSE));
        }
        Ok(Answer::Known(()))
    }

    /// Always names the model: an empty body unloads every model. The name is
    /// checked before any request, and only a model that is loaded is sent.
    fn unload(&self, model: &str) -> Result<Answer<()>, String> {
        check_model(model)?;
        let listing = self.listing()?;
        let entry = Self::entry_of(&listing, model)?;
        if !self.loaded()?.iter().any(|(name, _)| name == model) {
            return Ok(Answer::Known(()));
        }
        let answer =
            native::send(&self.target, "POST", &self.path("/v1/unload"), &json!({ "model_name": entry.id }), http_local::STATUS_READ_TIMEOUT)?;
        // `{"message":"All models unloaded successfully"}` has no model name: not what was asked.
        if answer["status"].as_str() != Some("success") || answer["model_name"].as_str() != Some(entry.id.as_str()) {
            return Err(format!("{}: the server did not report the model unloaded", http_local::BAD_RESPONSE));
        }
        Ok(Answer::Known(()))
    }

    /// `POST /v1/pull` `{"model_name", "stream": true, "subscribe": false}` answers a
    /// snapshot of the download job at once (`stream` without `subscribe` would hold the
    /// request open); the job is then followed by `GET /v1/downloads` (an array of jobs,
    /// ours is `id: "model:<name>"`) until it is `complete`. A job that vanished from the
    /// list is judged by the listing: downloaded means done.
    fn pull(&self, model: &str, progress: &mut dyn FnMut(PullProgress)) -> Result<Answer<()>, String> {
        let name = native::catalog_name(model)?;
        let started = native::send(
            &self.target,
            "POST",
            &self.path("/v1/pull"),
            &json!({ "model_name": name, "stream": true, "subscribe": false }),
            http_local::STATUS_READ_TIMEOUT,
        )?;
        let mut job = Some(started);
        for poll in 0..self.pace.polls {
            match job.as_ref().map(job_state) {
                Some(JobState::Done) => return Ok(Answer::Known(())),
                Some(JobState::Failed) => return Err(format!("{PULL_FAILED}: Lemonade reported the download failed")),
                Some(JobState::Running(completed, total)) => progress(PullProgress { status: "downloading".to_string(), completed, total }),
                None => {
                    // No such job in the list any more: the listing says whether it finished.
                    return if self.listing()?.iter().any(|e| e.id == name) {
                        Ok(Answer::Known(()))
                    } else {
                        Err(format!("{NOT_SETTLED}: the download is not in Lemonade's list"))
                    };
                }
            }
            if poll + 1 < self.pace.polls {
                std::thread::sleep(self.pace.every);
            }
            let jobs = native::get(&self.target, &self.path("/v1/downloads"))?;
            let wanted = format!("model:{name}");
            job = jobs.as_array().and_then(|jobs| jobs.iter().find(|j| j["id"].as_str() == Some(wanted.as_str()))).cloned();
        }
        Err(format!("{NOT_SETTLED}: the download is still going"))
    }

    /// `POST /v1/delete` `{"model_name"}`, only for a model Lemonade downloaded from a hub
    /// (`huggingface`, `modelscope`): a file the user pointed it at (`extra_models_dir`,
    /// a local path) is [`WHY_NOT_REMOVABLE`] and nothing is sent.
    fn delete(&self, model: &str) -> Result<Answer<()>, String> {
        check_model(model)?;
        let listing = self.listing()?;
        let entry = listing.iter().find(|e| e.id == model).ok_or_else(|| MODEL_NOT_LISTED.to_string())?;
        if !entry.removable() {
            return Ok(Answer::unsupported(WHY_NOT_REMOVABLE));
        }
        let answer = native::send(&self.target, "POST", &self.path("/v1/delete"), &json!({ "model_name": entry.id }), http_local::STATUS_READ_TIMEOUT)?;
        if answer["status"].as_str() != Some("success") {
            return Err(format!("{}: the server did not report the model deleted", http_local::BAD_RESPONSE));
        }
        Ok(Answer::Known(()))
    }

    fn locality(&self, model: &str) -> Result<Answer<Locality>, String> {
        check_model(model)?;
        if self.health()?.is_none() {
            return Ok(Answer::unsupported(WHY_LOCALITY_UNATTESTED));
        }
        let listing = self.listing()?;
        let Some(entry) = listing.iter().find(|e| e.id == model) else {
            return Ok(Answer::Known(Locality::NotLocal("model_not_installed".to_string())));
        };
        let from_disk = entry.source.as_deref().is_some_and(|s| LOCAL_SOURCES.contains(&s));
        if entry.cloud || !from_disk {
            return Ok(Answer::Known(Locality::NotLocal("model_not_local".to_string())));
        }
        Ok(match entry.present {
            Some(true) => Answer::Known(Locality::Local),
            Some(false) => Answer::Known(Locality::NotLocal("model_not_installed".to_string())),
            None => Answer::unsupported(WHY_LOCALITY_UNATTESTED),
        })
    }

    fn endpoints(&self) -> Result<Answer<Endpoints>, String> {
        native::endpoints(&self.target, &self.prefix)
    }

    fn can_load(&self) -> Result<Answer<()>, String> {
        Ok(Answer::Known(()))
    }

    fn models_snapshot(&self) -> Result<ModelList, String> {
        let listing = self.listing()?;
        let resident = self.loaded()?.into_iter().map(|(name, _)| name).collect();
        let removable = Answer::Known(listing.iter().filter(|e| e.removable()).map(|e| e.id.clone()).collect());
        Ok(ModelList { models: Answer::Known(models_of(&listing)), resident: Answer::Known(resident), load: self.can_load()?, removable })
    }
}

fn models_of(listing: &[Entry]) -> Vec<RuntimeModel> {
    listing
        .iter()
        // `context_length` is the loaded window while loaded, else the maximum again.
        .map(|e| RuntimeModel { id: e.id.clone(), size: e.size, context_length: e.window.or(e.max_window) })
        .collect()
}
