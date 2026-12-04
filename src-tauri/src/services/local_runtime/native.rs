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
    [&error["type"], &error["code"]]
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
