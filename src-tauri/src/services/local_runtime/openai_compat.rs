//! The generic OpenAI-compatible runtime (`docs/local_runtimes_plan.md`): one
//! row for vLLM, SGLang, LocalAI, llama-swap, KoboldCpp, Jan, Docker Model
//! Runner, mlx-lm. It also holds the route probe every kind shares
//! ([`probe_routes`], [`judge_answer`]).
//!
//! What it can say, it reads from `GET <prefix>/v1/models`; everything else
//! is `Unsupported`:
//!
//! * the listing is capped ([`MAX_LISTED_MODELS`] ids of at most
//!   [`MAX_MODEL_ID_BYTES`]) and every id must pass `validate_model_name`
//!   exactly as listed: an id becomes argv, a path, TOML and a catalog slug
//!   later, so the allowlist is the injection defence, and a failing id is
//!   hidden, never offered;
//! * capabilities are only what an entry carries (a context window);
//! * the endpoint probe POSTs an empty JSON object and judges the status code
//!   **and** the body ([`judge_answer`]): a 200 proves nothing (LM Studio
//!   answers a missing route with 200 and an `error` body) and neither does
//!   `OPTIONS` (200/204 on routes that do not exist), so only a complaint
//!   about the request (400/422) or a plain answer is a route that exists;
//! * **locality is never `Local`** (decision 5): a proxy such as llama-swap or
//!   LiteLLM can hide a cloud upstream behind a loopback port.

use super::http_local::{self, Target, BAD_RESPONSE, LISTENER_REFUSED, NEEDS_KEY, NOT_RUNNING, STATUS_READ_TIMEOUT, TUNNEL_DOWN};
use super::*;

/// Whether `route` answers a POST of `{}`, judged by [`judge_answer`]. A
/// listener that is not there or was refused, or a connected machine's forward
/// that is down, fails the whole probe; a read that broke off or timed out
/// says nothing about the route.
fn route_state(target: &Target, prefix: &str, route: &str) -> Result<EndpointState, String> {
    match http_local::request(target, "POST", &format!("{prefix}{route}"), Some("{}"), STATUS_READ_TIMEOUT) {
        Ok(answer) => Ok(judge_answer(answer.status, &answer.body)),
        Err(e) if e == NOT_RUNNING || e.starts_with(LISTENER_REFUSED) || e.starts_with(TUNNEL_DOWN) => Err(e),
        Err(_) => Ok(EndpointState::Unknown),
    }
}

/// Which of chat, responses, messages and infill the server at `target` serves
/// under `prefix`: each route gets a POST of `{}` ([`route_state`]).
pub(super) fn probe_routes(target: &Target, prefix: &str) -> Result<Endpoints, String> {
    Ok(Endpoints {
        chat: route_state(target, prefix, "/v1/chat/completions")?,
        responses: route_state(target, prefix, "/v1/responses")?,
        messages: route_state(target, prefix, "/v1/messages")?,
        infill: route_state(target, prefix, "/infill")?,
    })
}

/// One OpenAI-compatible server.
pub struct OpenAiCompat {
    pub kind: RuntimeKind,
    pub target: Target,
    /// The path the `/v1/…` routes sit under (`""` or `/seg…`).
    pub prefix: String,
}

impl OpenAiCompat {
    pub fn new(kind: RuntimeKind, target: Target, prefix: String) -> OpenAiCompat {
        OpenAiCompat { kind, target, prefix }
    }

    /// `GET <prefix>/v1/models`, as JSON. A non-2xx answer is an error naming
    /// the status only: the body is another process's text. A runtime on a
    /// connected machine that answers 401 wants a key ([`NEEDS_KEY`]).
    fn listing(&self) -> Result<serde_json::Value, String> {
        let answer = http_local::request(&self.target, "GET", &format!("{}/v1/models", self.prefix), None, STATUS_READ_TIMEOUT)?;
        if answer.status == 401 && self.target.tunnel.is_some() {
            return Err(NEEDS_KEY.to_string());
        }
        if !answer.is_success() {
            return Err(format!("{BAD_RESPONSE}: HTTP {}", answer.status));
        }
        let body: serde_json::Value =
            serde_json::from_str(&answer.body).map_err(|_| format!("{BAD_RESPONSE}: the model list is not JSON"))?;
        // A server that answers a route it lacks with 200 and an error body
        // (LM Studio does) has not listed anything.
        if body.get("error").is_some() {
            return Err(format!("{BAD_RESPONSE}: the answer is an error"));
        }
        Ok(body)
    }
}

/// What the answer to a POST of `{}` says about the route.
///
/// Observed (Phase 0, `docs/context/local_runtimes.md`): on llama-server, LM
/// Studio and Lemonade a route that exists answers `{}` with **400** (OpenAI,
/// Anthropic and `/infill` alike), one that does not with **404** (or 501 for
/// a route Lemonade names but refuses) — except LM Studio, which answers a
/// missing route with **HTTP 200 and `{"error":"Unexpected endpoint or method.
/// (POST …)"}`**. So:
///
/// * a body that says "Unexpected endpoint" is `Absent` whatever the status;
/// * 404 / 405 / 501 are `Absent`;
/// * 400 and 422 (the server read the request and found it wanting) are
///   `Present`;
/// * a 2xx is `Present` only for a JSON object without an `error` member (a
///   permissive server that answers `{}`); an error body, or text, is
///   `Unknown` — never promoted to a route that exists;
/// * everything else (an auth wall, a 5xx, a 415 that LM Studio also gave a
///   missing route) is `Unknown`, which no driver treats as available.
///
/// Pure + tested against the recorded bodies.
pub fn judge_answer(status: u16, body: &str) -> EndpointState {
    if body.contains("Unexpected endpoint") {
        return EndpointState::Absent;
    }
    match status {
        404 | 405 | 501 => EndpointState::Absent,
        400 | 422 => EndpointState::Present,
        200..=299 => match serde_json::from_str::<serde_json::Value>(body) {
            Ok(serde_json::Value::Object(map)) if !map.contains_key("error") => EndpointState::Present,
            _ => EndpointState::Unknown,
        },
        _ => EndpointState::Unknown,
    }
}

/// Whether a listed model id may be offered: at most [`MAX_MODEL_ID_BYTES`],
/// exactly as `validate_model_name` would accept it (no surrounding space
/// it would trim away). Pure.
pub fn model_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_MODEL_ID_BYTES && id.trim() == id && crate::services::ollama_client::validate_model_name(id).is_ok()
}

/// A context window an entry carries, under the names servers use for it
/// (`context_length`, `max_context_length`, vLLM's `max_model_len`,
/// llama-server's `meta.n_ctx_train`), when it is a sane number.
fn context_of(entry: &serde_json::Value) -> Option<u64> {
    [&entry["context_length"], &entry["max_context_length"], &entry["max_model_len"], &entry["meta"]["n_ctx_train"]]
        .into_iter()
        .find_map(serde_json::Value::as_u64)
        .filter(|n| (1..=100_000_000).contains(n))
}

/// The offerable models of a `/v1/models` body: `data[].id` that pass
/// [`model_id_ok`], first of any duplicate, at most [`MAX_LISTED_MODELS`], in
/// listing order. A body without a `data` array lists nothing. Pure + tested.
pub fn models_in(body: &serde_json::Value) -> Vec<RuntimeModel> {
    let mut seen = std::collections::HashSet::new();
    body["data"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(|entry| {
            let id = entry["id"].as_str().filter(|id| model_id_ok(id))?;
            seen.insert(id.to_string()).then(|| RuntimeModel { id: id.to_string(), size: None, context_length: context_of(entry) })
        })
        .take(MAX_LISTED_MODELS)
        .collect()
}

impl LocalRuntime for OpenAiCompat {
    /// A generic server does not say which engine it is; the probe still asks
    /// the listing, so an `Unsupported` answer means "it answered".
    fn probe(&self) -> Result<Answer<EngineInfo>, String> {
        self.listing()?;
        Ok(Answer::unsupported(WHY_ENGINE_UNIDENTIFIED))
    }

    fn list_models(&self) -> Result<Answer<Vec<RuntimeModel>>, String> {
        Ok(Answer::Known(models_in(&self.listing()?)))
    }

    fn capabilities(&self, model: &str) -> Result<Answer<Capabilities>, String> {
        let listing = self.listing()?;
        let entry = listing["data"]
            .as_array()
            .and_then(|data| data.iter().find(|e| e["id"].as_str() == Some(model) && model_id_ok(model)))
            .ok_or_else(|| MODEL_NOT_LISTED.to_string())?;
        Ok(match context_of(entry) {
            Some(context_length) => Answer::Known(Capabilities { context_length: Some(context_length), ..Default::default() }),
            None => Answer::unsupported(WHY_NO_CAPABILITY_LISTING),
        })
    }

    fn resident(&self) -> Result<Answer<Vec<String>>, String> {
        Ok(Answer::unsupported(WHY_NO_RESIDENCY_API))
    }

    fn load(&self, _model: &str) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_NO_LOAD_API))
    }

    fn unload(&self, _model: &str) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_NO_LOAD_API))
    }

    fn pull(&self, _model: &str, _progress: &mut dyn FnMut(PullProgress)) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_NO_PULL_API))
    }

    fn delete(&self, _model: &str) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_NO_DELETE_API))
    }

    /// Never `Local`, and nothing is asked: the answer would not change it. A
    /// runtime on a connected machine is known not to be on this one.
    fn locality(&self, _model: &str) -> Result<Answer<Locality>, String> {
        if self.target.tunnel.is_some() {
            return Ok(Answer::Known(Locality::NotLocal(WHY_OTHER_MACHINE.to_string())));
        }
        Ok(Answer::unsupported(WHY_LOCALITY_UNATTESTED))
    }

    fn endpoints(&self) -> Result<Answer<Endpoints>, String> {
        Ok(Answer::Known(probe_routes(&self.target, &self.prefix)?))
    }
}
