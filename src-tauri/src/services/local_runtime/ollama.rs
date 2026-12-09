//! Ollama as one implementation of the runtime seam
//! (`docs/local_runtimes_plan.md`, decision 1): every answer **delegates** to
//! the function today's Ollama commands already run — `models_detailed`, the
//! `/api/ps` reading, `capabilities_of_at`, `unload_blocking`,
//! `delete_blocking`, `model_is_local_at` — so the seam and the commands
//! cannot drift. Nothing of Ollama moved here, and Ollama's own commands, UI
//! and settings keys stay as they are.
//!
//! Load and pull stay with Ollama's own commands (`load_ollama_model`,
//! `pull_ollama_model`): they report progress to every window and keep the
//! unload hold and the interrupted-pull list, which the seam does not carry.
//! Ollama's agents are wired by `ollama launch`, so there is no endpoint list
//! to give either.

use super::*;
use crate::commands::ollama as cmd;
use crate::services::ollama_client as oc;

/// The implicit Ollama runtime, at the endpoint `ollama_host` names.
pub struct Ollama;

impl LocalRuntime for Ollama {
    fn probe(&self) -> Result<Answer<EngineInfo>, String> {
        let body = oc::ollama_status_read("/api/version")?;
        let version = serde_json::from_str::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| v["version"].as_str().map(|s| s.chars().filter(|c| !c.is_control()).take(64).collect()));
        Ok(Answer::Known(EngineInfo { engine: "ollama".to_string(), version }))
    }

    fn list_models(&self) -> Result<Answer<Vec<RuntimeModel>>, String> {
        let models = cmd::models_detailed()?;
        Ok(Answer::Known(
            models
                .into_iter()
                .map(|m| RuntimeModel { id: m.name, size: Some(m.size), context_length: m.context_length })
                .collect(),
        ))
    }

    fn capabilities(&self, model: &str) -> Result<Answer<Capabilities>, String> {
        let caps = oc::capabilities_of_at(&oc::ollama_addr()?, model);
        // Empty is "could not ask", never "supports nothing" (`model_capabilities`):
        // say nothing rather than a list of `false`s.
        if caps.is_empty() {
            return Ok(Answer::unsupported(WHY_NO_CAPABILITY_LISTING));
        }
        let has = |c: &str| Some(caps.iter().any(|x| x == c));
        Ok(Answer::Known(Capabilities {
            tools: has("tools"),
            thinking: has("thinking"),
            vision: has("vision"),
            context_length: oc::model_context_length(model),
        }))
    }

    fn resident(&self) -> Result<Answer<Vec<String>>, String> {
        let body = oc::ollama_status_read("/api/ps")?;
        let mut names: Vec<String> = cmd::ps_entries(&body).into_keys().collect();
        names.sort();
        Ok(Answer::Known(names))
    }

    fn load(&self, _model: &str) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_OLLAMA_OWN_COMMANDS))
    }

    fn unload(&self, model: &str) -> Result<Answer<()>, String> {
        cmd::unload_blocking(model).map(Answer::Known)
    }

    fn pull(&self, _model: &str, _progress: &mut dyn FnMut(PullProgress)) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_OLLAMA_OWN_COMMANDS))
    }

    fn delete(&self, model: &str) -> Result<Answer<()>, String> {
        cmd::delete_blocking(model).map(Answer::Known)
    }

    /// `model_is_local_at` against today's endpoint: `Ok` is local, a verdict
    /// about the model is not, and "nothing answered" or a refused listener is
    /// an error (nothing is known).
    fn locality(&self, model: &str) -> Result<Answer<Locality>, String> {
        let addr = oc::ollama_addr()?;
        match oc::model_is_local_at(&addr, model) {
            Ok(()) => Ok(Answer::Known(Locality::Local)),
            Err(e) if e == oc::MODEL_NOT_RUNNING || e == oc::LISTENER_REFUSED => Err(e.to_string()),
            Err(e) => Ok(Answer::Known(Locality::NotLocal(e.to_string()))),
        }
    }

    fn endpoints(&self) -> Result<Answer<Endpoints>, String> {
        Ok(Answer::unsupported(WHY_OLLAMA_OWN_LAUNCH))
    }

    fn can_load(&self) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_OLLAMA_OWN_COMMANDS))
    }
}
