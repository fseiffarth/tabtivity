//! What the three native adapters (`llama_server`, `lmstudio`, `lemonade`)
//! share: reading an answer without trusting its status alone, naming a server
//! error without repeating its text, and the guards every model argument
//! passes before a request carries it.
//!
//! A server's answer is another process's text and its listings carry absolute
//! paths (`status.args`, `model_path`, `checkpoint`): the adapters copy named
//! fields out of the JSON into their own types and never hand the JSON on.

use super::http_local::{self, Response, Target, BAD_RESPONSE, LISTENER_REFUSED, NOT_RUNNING, STATUS_READ_TIMEOUT};
use super::openai_compat::model_id_ok;
use super::*;
use serde_json::Value;
use std::time::Duration;

/// How long a load that blocks until the model is ready waits for its answer
/// (per read; the server sends nothing meanwhile).
pub(super) const LOAD_READ_TIMEOUT: Duration = Duration::from_secs(300);

/// The longest version text kept.
const MAX_VERSION_CHARS: usize = 64;

/// Whether a JSON answer is an error object: LM Studio answers a missing route
/// with HTTP 200 and `{"error": …}`, so a status alone never says it worked.
pub(super) fn has_error(body: &Value) -> bool {
    body.get("error").is_some_and(|e| !e.is_null())
}

/// The server's short error type or code (`model_not_found`), only when it is
/// a plain token: never the message, which is the server's own text and can
/// carry a path.
fn error_token(body: &Value) -> Option<String> {
    let error = body.get("error")?;
    // Lemonade's flat `{"code": "unknown_model", "error": "<text>"}` carries the token beside the text.
    [&error["type"], &error["code"], &body["code"]]
        .into_iter()
        .filter_map(Value::as_str)
        .find(|t| (1..=40).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-' | b'.')))
        .map(str::to_string)
}

/// An answer as JSON, or an error naming the status (and the server's error
/// token) only. A 2xx with an `error` body is an error too.
pub(super) fn judge(answer: Response) -> Result<Value, String> {
    let parsed = serde_json::from_str::<Value>(&answer.body).ok();
    let token = parsed.as_ref().and_then(error_token).map(|t| format!(" ({t})")).unwrap_or_default();
    if !answer.is_success() {
        return Err(format!("{BAD_RESPONSE}: HTTP {}{token}", answer.status));
    }
    let body = parsed.ok_or_else(|| format!("{BAD_RESPONSE}: the answer is not JSON"))?;
    if has_error(&body) {
        return Err(format!("{BAD_RESPONSE}: the answer is an error{token}"));
    }
    Ok(body)
}

/// `GET path` as JSON.
pub(super) fn get(target: &Target, path: &str) -> Result<Value, String> {
    judge(http_local::request(target, "GET", path, None, STATUS_READ_TIMEOUT)?)
}

/// `method path` with a JSON body, as JSON.
pub(super) fn send(target: &Target, method: &str, path: &str, body: &Value, timeout: Duration) -> Result<Value, String> {
    judge(http_local::request(target, method, path, Some(&body.to_string()), timeout)?)
}

/// An identity read: the JSON object `path` answers, or `None` when the
/// server answered something else (a 404, an error body, text — it is not the
/// engine that route belongs to). Only "nothing there" and "listener refused"
/// are errors.
pub(super) fn identity(target: &Target, path: &str) -> Result<Option<Value>, String> {
    match http_local::request(target, "GET", path, None, STATUS_READ_TIMEOUT) {
        Ok(answer) => Ok(judge(answer).ok().filter(Value::is_object)),
        Err(e) if e == NOT_RUNNING || e.starts_with(LISTENER_REFUSED) => Err(e),
        Err(_) => Ok(None),
    }
}

/// A load or unload that cannot say whether it happened (the read broke off or
/// timed out) is [`NOT_SETTLED`]; the errors that mean something stay.
pub(super) fn settle_err(e: String) -> String {
    if e == NOT_RUNNING || e.starts_with(LISTENER_REFUSED) || e.starts_with(BAD_RESPONSE) {
        e
    } else {
        format!("{NOT_SETTLED}: no answer arrived in time")
    }
}

/// Text of the server's, without control characters, cut to `max` characters.
pub(super) fn clean(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// The version string of an identity answer, cleaned.
pub(super) fn version_text(text: &str) -> Option<String> {
    Some(clean(text, MAX_VERSION_CHARS)).filter(|v| !v.is_empty())
}

/// The guard every `model` argument passes before any request: a name (an
/// empty one must never go out), shaped like an id a listing may offer.
pub(super) fn check_model(model: &str) -> Result<(), String> {
    if model.trim().is_empty() {
        return Err(format!("{MODEL_REQUIRED}: name the model"));
    }
    if !model_id_ok(model) {
        return Err(MODEL_NOT_LISTED.to_string());
    }
    Ok(())
}

/// A sane context window (1 to 100 million tokens), as a listing says it.
pub(super) fn window(value: &Value) -> Option<u64> {
    value.as_u64().filter(|n| (1..=100_000_000).contains(n))
}

/// A listed id, when it may be offered ([`model_id_ok`]).
pub(super) fn listed_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| model_id_ok(id))
}

/// Keep the first of any duplicate id and at most [`MAX_LISTED_MODELS`].
pub(super) fn cap_unique<T>(items: impl Iterator<Item = T>, id: impl Fn(&T) -> &str) -> Vec<T> {
    let mut seen = std::collections::HashSet::new();
    items.filter(|item| seen.insert(id(item).to_string())).take(MAX_LISTED_MODELS).collect()
}

/// The route probe the native kinds share with the generic one.
pub(super) fn endpoints(target: &Target, prefix: &str) -> Result<Answer<Endpoints>, String> {
    Ok(Answer::Known(super::openai_compat::probe_routes(target, prefix)?))
}

// ── Downloads ──────────────────────────────────────────────────────────────

/// How a download that the server runs in the background is followed: one
/// status read per `every`, at most `polls` of them (a bound, so a stalled job
/// never holds a worker forever).
#[derive(Debug, Clone, Copy)]
pub struct Pace {
    pub every: Duration,
    pub polls: u32,
}

impl Pace {
    /// One read a second for up to six hours.
    pub const LIVE: Pace = Pace { every: Duration::from_secs(1), polls: 21_600 };
}

/// The longest download name taken.
const MAX_REF_BYTES: usize = 200;

/// A Hugging Face model reference `user/repo[:quant]`: the one shape the
/// llama.cpp router and LM Studio's downloads are given, so a backend builds
/// the request itself from checked parts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct HfRef {
    pub user: String,
    pub repo: String,
    pub quant: Option<String>,
}

impl HfRef {
    /// `user/repo` or `user/repo:quant`, as llama-server's `POST /models` takes it.
    pub fn text(&self) -> String {
        match &self.quant {
            Some(q) => format!("{}/{}:{q}", self.user, self.repo),
            None => format!("{}/{}", self.user, self.repo),
        }
    }

    /// `user/repo`.
    pub fn repo_id(&self) -> String {
        format!("{}/{}", self.user, self.repo)
    }
}

/// A plain name part: `[A-Za-z0-9._-]`, starting with a letter or digit, no `..`.
fn name_part(part: &str, max: usize) -> bool {
    (1..=max).contains(&part.len())
        && part.bytes().next().is_some_and(|b| b.is_ascii_alphanumeric())
        && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !part.contains("..")
}

/// A model reference of the Hugging Face form, or [`INVALID_MODEL_REF`]. Pure + tested.
pub(super) fn hf_ref(text: &str) -> Result<HfRef, String> {
    let bad = |why: &str| format!("{INVALID_MODEL_REF}: {why}");
    let text = text.trim();
    if text.is_empty() {
        return Err(bad("name the model to download"));
    }
    if text.len() > MAX_REF_BYTES {
        return Err(bad("the name is too long"));
    }
    let (repo_id, quant) = match text.split_once(':') {
        Some((repo, quant)) => (repo, Some(quant)),
        None => (text, None),
    };
    let (user, repo) = repo_id.split_once('/').ok_or_else(|| bad("write it as user/repo or user/repo:quant"))?;
    if !name_part(user, 96) || !name_part(repo, 96) {
        return Err(bad("the user and the repo are letters, digits and . _ - only"));
    }
    if quant.is_some_and(|q| !name_part(q, 32)) {
        return Err(bad("the quantization is letters, digits and . _ - only"));
    }
    Ok(HfRef { user: user.to_string(), repo: repo.to_string(), quant: quant.map(str::to_string) })
}

/// A catalog model name (Lemonade's `Qwen3-0.6B-GGUF`, `user.Name`), or [`INVALID_MODEL_REF`].
pub(super) fn catalog_name(text: &str) -> Result<&str, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err(format!("{INVALID_MODEL_REF}: name the model to download"));
    }
    if text.len() > MAX_REF_BYTES || !name_part(text, MAX_REF_BYTES) {
        return Err(format!("{INVALID_MODEL_REF}: a model name is letters, digits and . _ - only"));
    }
    Ok(text)
}

/// A job id a server handed out, fit for a URL path: `[A-Za-z0-9_-]{1,64}`.
pub(super) fn job_id_ok(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// `completed` of `total` bytes, for a progress report: a total of zero or a
/// completed count past the total is "not known".
pub(super) fn bytes(completed: Option<u64>, total: Option<u64>) -> (Option<u64>, Option<u64>) {
    let total = total.filter(|t| *t > 0);
    (completed.map(|c| total.map_or(c, |t| c.min(t))), total)
}
