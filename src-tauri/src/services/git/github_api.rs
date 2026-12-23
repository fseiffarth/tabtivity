//! The host's requests to api.github.com, shared by the CI reads
//! (`git_ci`), the pull-request tools (`git_pr`) and the CI watcher
//! (`ci_watch`). Redirects are off, the token is only ever a bearer header,
//! and no error carries a request URL or the token. AppHandle-free.
use std::time::Duration;

use serde_json::Value;

use crate::services::git_push_mcp::{redact, Category, Failure};

pub(crate) const API: &str = "https://api.github.com";
/// A title or message from GitHub, at most.
pub(crate) const TEXT_CAP: usize = 600;

pub(crate) fn client() -> Result<reqwest::Client, Failure> {
    // `reqwest` is built with `rustls-no-provider`; see `app_update::client`.
    crate::services::crypto_provider::install_crypto_provider();
    reqwest::Client::builder()
        .user_agent(crate::brand::user_agent())
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| Failure::new(Category::TransportFailed, e.to_string()))
}

/// Run `fut` to completion from the blocking worker the lane's handler runs
/// on (`spawn_blocking`), or on a private runtime where there is none.
pub(crate) fn block_on<F: std::future::Future>(fut: F) -> Result<F::Output, Failure> {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) => Ok(handle.block_on(fut)),
        Err(_) => tokio::runtime::Builder::new_current_thread().enable_all().build()
            .map(|rt| rt.block_on(fut))
            .map_err(|e| Failure::new(Category::TransportFailed, e.to_string())),
    }
}

pub(crate) fn status_failure(status: reqwest::StatusCode, body: &str, have_token: bool) -> Failure {
    let lower = body.to_ascii_lowercase();
    match status.as_u16() {
        401 => Failure::new(Category::AuthFailed, "GitHub refused the stored token. Ask the user to check it in Settings → Git Hosting."),
        403 | 429 if lower.contains("rate limit") => Failure::new(Category::RateLimited, "GitHub's API rate limit is used up; try again later."),
        403 | 404 if !have_token && crate::services::git_push_mcp::keyring_free() => Failure::new(Category::NotAvailable, concat!("GitHub did not show this without a token, and this tab was started by ", crate::app_name!(), " Mobile while no window was open, which reads CI without the stored token. Ask the user to restart this tab from the ", crate::app_name!(), " window to read it with the token.")),
        403 | 404 if !have_token => Failure::new(Category::NotAvailable, "GitHub did not show this without a token. Ask the user to add a GitHub token in Settings → Git Hosting."),
        403 => Failure::new(Category::NotAvailable, "GitHub refused this for the stored token (its scopes may not cover it)."),
        404 => Failure::new(Category::NotFound, "GitHub has no such run, job or feature for this repository."),
        _ => Failure::new(Category::TransportFailed, format!("GitHub answered {status}.")),
    }
}

/// A request that did not succeed: the HTTP status (0: no usable answer),
/// GitHub's own message (not yet cleaned) and the failure the agent reads.
#[derive(Debug)]
pub struct ApiError {
    pub status: u16,
    pub message: String,
    pub failure: Failure,
}

impl ApiError {
    fn transport(failure: Failure) -> Self { ApiError { status: 0, message: String::new(), failure } }
}

impl From<ApiError> for Failure {
    fn from(e: ApiError) -> Failure { e.failure }
}

async fn send(client: &reqwest::Client, path: &str, token: Option<&str>, body: Option<&Value>) -> Result<Value, ApiError> {
    let url = format!("{API}{path}");
    let mut request = match body {
        None => client.get(url),
        Some(body) => client.post(url).header("Content-Type", "application/json").body(body.to_string()),
    };
    request = request.header("Accept", "application/vnd.github+json").header("X-GitHub-Api-Version", "2022-11-28");
    if let Some(token) = token { request = request.bearer_auth(token); }
    let response = request.send().await.map_err(|_| ApiError::transport(Failure::new(Category::Network, "GitHub could not be reached; try again later.")))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let message = serde_json::from_str::<Value>(&text).ok().map(|v| {
            let details: Vec<&str> = v["errors"].as_array().into_iter().flatten().filter_map(|e| e["message"].as_str()).collect();
            std::iter::once(v["message"].as_str().unwrap_or_default()).chain(details).collect::<Vec<_>>().join(" ")
        }).unwrap_or_default();
        return Err(ApiError { status: status.as_u16(), message, failure: status_failure(status, &text, token.is_some()) });
    }
    serde_json::from_str(&text).map_err(|_| ApiError { status: status.as_u16(), message: String::new(), failure: Failure::new(Category::TransportFailed, "GitHub's answer was not JSON.") })
}

pub(crate) async fn get_json(client: &reqwest::Client, path: &str, token: Option<&str>) -> Result<Value, Failure> {
    Ok(send(client, path, token, None).await?)
}

/// GitHub as the pull-request tools and the CI watcher ask it: [`Rest`], or
/// an in-memory fake in tests. `path` starts at the API root (`/repos/…`).
pub trait GithubApi {
    fn get(&self, path: &str) -> Result<Value, ApiError>;
    fn post(&self, path: &str, body: &Value) -> Result<Value, ApiError>;
    /// The token the requests carry, for redacting what comes back.
    fn token(&self) -> Option<&str>;
}

/// The real API, with the project's github.com token (or none).
pub struct Rest {
    token: Option<String>,
}

impl Rest {
    pub fn for_project(project: &str) -> Rest { Rest { token: api_token(project) } }
    fn request(&self, path: &str, body: Option<&Value>) -> Result<Value, ApiError> {
        block_on(async { send(&client().map_err(ApiError::transport)?, path, self.token.as_deref(), body).await }).map_err(ApiError::transport)?
    }
}

impl GithubApi for Rest {
    fn get(&self, path: &str) -> Result<Value, ApiError> { self.request(path, None) }
    fn post(&self, path: &str, body: &Value) -> Result<Value, ApiError> { self.request(path, Some(body)) }
    fn token(&self) -> Option<&str> { self.token.as_deref() }
}

/// The token for api.github.com: the one the project's git calls would hand
/// to github.com (its own override, else the github.com host default).
pub(crate) fn api_token(project: &str) -> Option<String> {
    crate::services::git_push_mcp::creds(project).token_for("https://github.com").map(str::to_string)
}

/// Short, single-line, redacted text from GitHub (titles, messages).
pub(crate) fn short(value: &Value, token: Option<&str>) -> Value {
    match value.as_str() {
        Some(s) => {
            let clean: String = crate::services::root_mcp_mail::strip_invisible(s).split_whitespace().collect::<Vec<_>>().join(" ");
            let clean = redact(&clean, token.as_slice());
            Value::String(if clean.chars().count() > TEXT_CAP { format!("{}…", clean.chars().take(TEXT_CAP).collect::<String>()) } else { clean })
        }
        None => Value::Null,
    }
}

/// Multi-line text from GitHub (bodies, comments): invisible characters
/// stripped, credentials redacted, at most `cap` bytes.
pub(crate) fn long_text(text: &str, cap: usize, token: Option<&str>) -> String {
    let clean = redact(&crate::services::root_mcp_mail::strip_invisible(text), token.as_slice());
    if clean.len() <= cap { return clean; }
    format!("{}…", &clean[..clean.floor_char_boundary(cap)])
}

/// In-memory GitHub for tests: exact `"GET /path"` / `"POST /path"` routes,
/// every call recorded; an unrouted one answers 404.
#[cfg(test)]
type FakeRoutes = std::collections::HashMap<String, Result<Value, (u16, String)>>;

#[cfg(test)]
pub(crate) struct Fake {
    pub routes: std::sync::Mutex<FakeRoutes>,
    pub calls: std::sync::Mutex<Vec<(String, Option<Value>)>>,
    pub token: Option<String>,
}

#[cfg(test)]
impl Default for Fake {
    fn default() -> Self {
        Fake { routes: Default::default(), calls: Default::default(), token: Some("fake-api-token-value".into()) }
    }
}

#[cfg(test)]
impl Fake {
    pub fn on(&self, route: &str, answer: Value) { self.routes.lock().unwrap().insert(route.into(), Ok(answer)); }
    pub fn fail(&self, route: &str, status: u16, message: &str) { self.routes.lock().unwrap().insert(route.into(), Err((status, message.into()))); }
    pub fn posts(&self) -> Vec<(String, Value)> {
        self.calls.lock().unwrap().iter().filter_map(|(route, body)| body.clone().map(|b| (route.clone(), b))).collect()
    }
    fn answer(&self, route: String, body: Option<&Value>) -> Result<Value, ApiError> {
        self.calls.lock().unwrap().push((route.clone(), body.cloned()));
        let (status, message) = match self.routes.lock().unwrap().get(&route) {
            Some(Ok(value)) => return Ok(value.clone()),
            Some(Err((status, message))) => (*status, message.clone()),
            None => (404, "Not Found".to_string()),
        };
        let failure = status_failure(reqwest::StatusCode::from_u16(status).unwrap(), &message, self.token.is_some());
        Err(ApiError { status, message, failure })
    }
}

#[cfg(test)]
impl GithubApi for Fake {
    fn get(&self, path: &str) -> Result<Value, ApiError> { self.answer(format!("GET {path}"), None) }
    fn post(&self, path: &str, body: &Value) -> Result<Value, ApiError> { self.answer(format!("POST {path}"), Some(body)) }
    fn token(&self) -> Option<&str> { self.token.as_deref() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_statuses_map_to_the_agents_categories() {
        let category = |status: u16, body: &str, token: bool| status_failure(reqwest::StatusCode::from_u16(status).unwrap(), body, token).category;
        assert_eq!(category(401, "", true), Category::AuthFailed);
        assert_eq!(category(403, "API rate limit exceeded", true), Category::RateLimited);
        assert_eq!(category(429, "secondary rate limit", true), Category::RateLimited);
        assert_eq!(category(403, "no", true), Category::NotAvailable);
        assert_eq!(category(404, "", true), Category::NotFound);
        assert_eq!(category(404, "", false), Category::NotAvailable);
        // Redirects are never followed: a 3xx is a failed request.
        assert_eq!(category(301, "", true), Category::TransportFailed);
        assert_eq!(category(500, "", true), Category::TransportFailed);
    }

    #[test]
    fn long_text_keeps_lines_and_drops_secrets_and_invisibles() {
        assert_eq!(long_text("a\r\nb\u{200b} t0ken-value", 100, Some("t0ken-value")), "a\nb [redacted]");
        assert_eq!(long_text("abcdef", 3, None), "abc…");
    }
}
