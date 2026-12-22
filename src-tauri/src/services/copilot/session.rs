//! One language server per consented project: handshake, document sync,
//! completion, feedback and teardown. Transport-generic so tests drive a duplex
//! instead of a process. Tokens and protocol payloads never leave this module:
//! callers see opaque candidate ids, a device code and coarse error codes.
use super::documents::{DocumentTicket, Documents, Position};
use app_core::sync::LockExt;
use super::credentials;
use super::process::ManagedProcess;
use super::rpc::{LogSink, RpcClient, RpcError};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::Mutex as AsyncMutex;

const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(30);
const COMPLETION_TIMEOUT: Duration = Duration::from_secs(15);
const ACCOUNT_TIMEOUT: Duration = Duration::from_secs(30);
/// The device flow waits for the user's browser; GitHub expires the code itself.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const MAX_ITEMS: usize = 8;
const MAX_STARTS: usize = 3;
const START_WINDOW: Duration = Duration::from_secs(5 * 60);
/// A server with no completion request for this long stops, while a
/// remembered sign-in lets its successor sign in by itself (plan B12).
const IDLE_SHUTDOWN: Duration = Duration::from_secs(10 * 60);
const REAP_EVERY: Duration = Duration::from_secs(60);

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// The server's own `didChangeStatus` kind (Normal/Warning/Error/Inactive).
    pub kind: String,
    /// Account, quota and billing text is the server's to word; shown verbatim.
    pub message: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    pub user_code: String,
    pub verification_uri: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMessage { pub id: u64, pub message: String, pub actions: Vec<String> }
struct MessageRequest { public: AccountMessage, rpc_id: Value, actions: Vec<Value> }

pub struct CompletionRequest<'a> {
    pub uri: &'a str,
    pub editor: &'a str,
    pub client_version: u64,
    pub text: &'a str,
    pub language: &'a str,
    /// The project's text-file consent, read with the rest of the policy.
    pub allow_text: bool,
    pub position: Position,
    pub automatic: bool,
    pub tab_size: u32,
    pub insert_spaces: bool,
}

pub fn error_code(error: RpcError) -> String {
    match error {
        RpcError::Server(1000) => "copilot_not_signed_in",
        // The server's own sign-in failures (device flow, token, account).
        RpcError::Server(1001 | 1004 | 1005 | 1006) => "copilot_sign_in_failed",
        // LSP's RequestCancelled and ServerCancelled.
        RpcError::Cancelled | RpcError::Server(-32800 | -32802) => "copilot_cancelled",
        // LSP's ContentModified: the document moved on under the request.
        RpcError::Server(-32801) => "copilot_stale_document",
        RpcError::Timeout => "copilot_timeout",
        RpcError::Closed | RpcError::InvalidFrame => "copilot_server_closed",
        RpcError::Server(_) => "copilot_server_error",
    }
    .into()
}

/// Log lines kept per project for `copilot_diagnostics`, and each line's
/// length after redaction.
const LOG_LINES: usize = 200;
const LOG_LINE_CHARS: usize = 500;

/// A project's newest server log lines, redacted. Kept by [`Sessions`], not by
/// the session, so they outlive a server that died or never finished starting.
type LogRing = Arc<Mutex<VecDeque<String>>>;

/// Whether a GitHub token (`gho_…`, `ghu_…`, `github_pat_…`) starts at the head
/// of `text`; returns the length of its prefix and of the whole token.
fn github_token_at(text: &str) -> Option<(usize, usize)> {
    let bytes = text.as_bytes();
    let prefix = if text.starts_with("github_pat_") {
        "github_pat_".len()
    } else if bytes.len() > 4 && bytes.starts_with(b"gh") && bytes[2].is_ascii_lowercase() && bytes[3] == b'_' {
        4
    } else {
        return None;
    };
    let body = bytes[prefix..].iter().take_while(|b| b.is_ascii_alphanumeric() || **b == b'_').count();
    (body > 0).then_some((prefix, prefix + body))
}

/// One log line as it may be kept: GitHub tokens and `Bearer` credentials
/// replaced, then cut to [`LOG_LINE_CHARS`] characters (after redaction, so a
/// cut never leaves half a token behind). Pure + tested.
pub fn redact_log_line(line: &str) -> String {
    const HIDDEN: &str = "[redacted]";
    let mut out = String::with_capacity(line.len().min(LOG_LINE_CHARS * 4));
    let mut rest = line;
    let mut after_word = false;
    while let Some(ch) = rest.chars().next() {
        if !after_word {
            if let Some((prefix, end)) = github_token_at(rest) {
                out.push_str(&rest[..prefix]);
                out.push_str(HIDDEN);
                rest = &rest[end..];
                after_word = true;
                continue;
            }
            if rest.get(..7).is_some_and(|head| head.eq_ignore_ascii_case("bearer ")) {
                let credential = rest[7..].trim_start();
                let skip = credential.find(char::is_whitespace).unwrap_or(credential.len());
                out.push_str(&rest[..6]);
                out.push(' ');
                out.push_str(HIDDEN);
                rest = &credential[skip..];
                after_word = true;
                continue;
            }
        }
        after_word = ch.is_alphanumeric() || ch == '_';
        out.push(ch);
        rest = &rest[ch.len_utf8()..];
    }
    match out.char_indices().nth(LOG_LINE_CHARS) {
        Some((cut, _)) => out[..cut].to_string(),
        None => out,
    }
}

fn push_log(ring: &LogRing, line: &str) {
    let line = redact_log_line(line.trim_end());
    if line.is_empty() {
        return;
    }
    let mut ring = ring.lock_ok();
    if ring.len() >= LOG_LINES {
        ring.pop_front();
    }
    ring.push_back(line);
}

/// The caret must name a real UTF-16 boundary of the text being synchronized;
/// a position past a line's end would let the server complete unrelated text.
fn position_in(text: &str, position: Position) -> bool {
    let Some(line) = text.split('\n').nth(position.line as usize) else {
        return false;
    };
    let line = line.strip_suffix('\r').unwrap_or(line);
    let mut units = 0u32;
    if position.character == 0 {
        return true;
    }
    for char in line.chars() {
        units += char.len_utf16() as u32;
        if units == position.character {
            return true;
        }
        if units > position.character {
            return false;
        }
    }
    false
}

struct Offer {
    editor: String,
    ticket: DocumentTicket,
    item: Value,
    shown: bool,
    accepted_length: u32,
    accepted: bool,
}

pub struct Session {
    id: u64,
    rpc: Arc<RpcClient>,
    root: PathBuf,
    documents: AsyncMutex<Documents>,
    inflight: Mutex<HashMap<String, u64>>,
    offers: Mutex<HashMap<String, Offer>>,
    status: Arc<Mutex<Status>>,
    messages: Arc<Mutex<VecDeque<MessageRequest>>>,
    pending_sign_in: Mutex<Option<Value>>,
    /// `checkStatus` answer and the status generation it was read under. The
    /// settings card polls; only a status change or a sign-in step asks again.
    account: Mutex<Option<(u64, Value)>>,
    account_generation: Arc<std::sync::atomic::AtomicU64>,
    browser_sign_in: Arc<std::sync::atomic::AtomicBool>,
    process: Option<ManagedProcess>,
    events: tokio::task::JoinHandle<()>,
    /// The project's log, for completion outcomes ([`Self::log_outcome`]).
    log: Option<LogSink>,
    last_outcome: Mutex<Option<String>>,
}

impl Session {
    pub async fn start<R, W>(
        reader: R,
        writer: W,
        process: Option<ManagedProcess>,
        root: &Path,
    ) -> Result<Self, String>
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        Self::start_logged(reader, writer, process, root, None).await
    }

    /// [`start`](Self::start), handing the server's log messages to `log`.
    pub async fn start_logged<R, W>(
        reader: R,
        writer: W,
        process: Option<ManagedProcess>,
        root: &Path,
        log: Option<LogSink>,
    ) -> Result<Self, String>
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        static NEXT_SESSION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let session_id = NEXT_SESSION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let (rpc, mut receive) = RpcClient::connect_logged(reader, writer, log.clone());
        let rpc = Arc::new(rpc);
        let status = Arc::new(Mutex::new(Status::default()));
        let messages = Arc::new(Mutex::new(VecDeque::<MessageRequest>::new()));
        let browser_sign_in = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let browser_request = browser_sign_in.clone();
        let server_messages = messages.clone();
        let account_generation = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let account_changed = account_generation.clone();
        let (replies, seen) = (rpc.clone(), status.clone());
        let events = tokio::spawn(async move {
            static NEXT_MESSAGE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
            while let Some(message) = receive.recv().await {
                let method = message.get("method").and_then(Value::as_str).unwrap_or("");
                let params = message.get("params");
                if method == "didChangeStatus" {
                    account_changed.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
                    let text = |key: &str| params.and_then(|p| p.get(key)).and_then(Value::as_str);
                    *seen.lock_ok() = Status {
                        kind: text("kind").unwrap_or("").chars().take(32).collect(),
                        message: text("message").map(|m| m.chars().take(500).collect()),
                    };
                }
                // The server blocks on its own requests. Answer every one, and
                // grant no editor settings or document access. The device URL
                // is already handled by the caller before finishing sign-in.
                if let Some(id) = message.get("id").cloned() {
                    if method == "window/showMessageRequest" {
                        let params = params.unwrap_or(&Value::Null);
                        let actions: Vec<Value> = params.get("actions").and_then(Value::as_array)
                            .into_iter().flatten().filter(|a| a.get("title").and_then(Value::as_str).is_some())
                            .take(8).cloned().collect();
                        let public = AccountMessage { id: NEXT_MESSAGE.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
                            message: params.get("message").and_then(Value::as_str).unwrap_or("").chars().take(2000).collect(),
                            actions: actions.iter().map(|a| a["title"].as_str().unwrap().chars().take(200).collect()).collect() };
                        let evicted = {
                            let mut queue = server_messages.lock_ok();
                            let evicted = if queue.len() >= 16 { queue.pop_front() } else { None };
                            queue.push_back(MessageRequest { public, rpc_id: id, actions });
                            evicted
                        };
                        if let Some(evicted) = evicted { let _ = replies.reply(evicted.rpc_id, Value::Null).await; }
                        continue;
                    }
                    let result = match method {
                        "workspace/configuration" => {
                            let items = params.and_then(|p| p.get("items")).and_then(Value::as_array);
                            json!(vec![Value::Null; items.map_or(0, Vec::len)])
                        }
                        "window/showDocument" => json!({"success":
                            params.and_then(|p| p.get("uri")).and_then(Value::as_str)
                                == Some("https://github.com/login/device")
                            && browser_request.swap(false, std::sync::atomic::Ordering::AcqRel)
                        }),
                        _ => Value::Null,
                    };
                    if replies.reply(id, result).await.is_err() {
                        break;
                    }
                }
            }
        });
        let session = Self {
            id: session_id,
            rpc,
            root: root.to_owned(),
            documents: AsyncMutex::default(),
            inflight: Mutex::default(),
            offers: Mutex::default(),
            status,
            messages,
            pending_sign_in: Mutex::default(),
            account: Mutex::default(),
            account_generation,
            browser_sign_in,
            process,
            events,
            log,
            last_outcome: Mutex::default(),
        };
        let uri = url::Url::from_directory_path(root).map_err(|_| "copilot_invalid_project")?;
        let version = env!("CARGO_PKG_VERSION");
        let initialized = session
            .request("initialize", json!({
                // The server has its own PID namespace. A host PID is not a
                // client there and makes LSP's parent monitor terminate it.
                // The pipe and ManagedProcess own lifetime instead.
                "processId": null,
                "workspaceFolders": [{"uri": uri.as_str(), "name": "project"}],
                "capabilities": {"workspace": {"workspaceFolders": true}, "window":{"showDocument":{"support":true}}},
                "initializationOptions": {
                    "editorInfo": {"name": crate::brand::DISPLAY, "version": version},
                    "editorPluginInfo": {"name": concat!(crate::app_name!(), " autocomplete"), "version": version},
                },
            }), INITIALIZE_TIMEOUT)
            .await?;
        if initialized.pointer("/serverInfo/version").and_then(Value::as_str) != Some(super::process::SERVER_VERSION) {
            return Err("copilot_version_mismatch".into());
        }
        session.notify("initialized", json!({})).await?;
        session
            .notify("workspace/didChangeConfiguration", json!({
                "settings": {"telemetry": {"telemetryLevel": "off"}},
            }))
            .await?;
        Ok(session)
    }

    async fn request(&self, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let id = self.rpc.next_id();
        self.rpc.request(id, method, params, timeout).await.map_err(error_code)
    }

    async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.rpc.notify(method, params).await.map_err(error_code)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn alive(&self) -> bool {
        !self.rpc.is_closed() && self.process.as_ref().is_none_or(ManagedProcess::alive)
    }

    pub fn status(&self) -> Status {
        self.status.lock_ok().clone()
    }

    /// Returns `{id, insertText, range}` per candidate. The untouched server
    /// item stays here, keyed by that id, for shown/accepted feedback.
    pub async fn complete(&self, request: CompletionRequest<'_>) -> Result<Vec<Value>, String> {
        let (_sender, signal) = tokio::sync::watch::channel(false);
        self.complete_cancellable(request, signal).await
    }

    pub async fn complete_cancellable(&self, request: CompletionRequest<'_>, signal: tokio::sync::watch::Receiver<bool>) -> Result<Vec<Value>, String> {
        let result = self.complete_inner(request, signal).await;
        self.log_outcome(&result);
        result
    }

    /// One log line when a completion's outcome differs from the last one
    /// (a count or an error code, never candidate text), so the Details log
    /// shows what the editor's requests get without a line per keystroke.
    /// Cancelled and outdated requests are the editor moving on: not logged.
    fn log_outcome(&self, result: &Result<Vec<Value>, String>) {
        let Some(log) = &self.log else { return };
        let outcome = match result {
            Err(code) if code == "copilot_cancelled" || code == "copilot_stale_document" => return,
            Err(code) => format!("completion: failed ({code})"),
            Ok(items) if items.is_empty() => "completion: no suggestion".to_owned(),
            Ok(_) => "completion: suggestions received".to_owned(),
        };
        let mut last = self.last_outcome.lock_ok();
        if last.as_deref() != Some(outcome.as_str()) {
            log(outcome.clone());
            *last = Some(outcome);
        }
    }

    async fn complete_inner(&self, request: CompletionRequest<'_>, mut signal: tokio::sync::watch::Receiver<bool>) -> Result<Vec<Value>, String> {
        if !position_in(request.text, request.position) {
            return Err("copilot_invalid_position".into());
        }
        let (ticket, id) = {
            // Hold the lock across the writes: two editors' notifications must
            // reach the server in the order their versions were allocated.
            let mut documents = tokio::select! {
                biased;
                _ = super::requests::cancelled(&mut signal) => return Err("copilot_cancelled".into()),
                documents = self.documents.lock() => documents,
            };
            // Only the wait for the lock is cancellable. Abandoning the writes
            // would leave `Documents` ahead of the server, or tear a frame and
            // close the connection along with its RAM-only sign-in.
            let (ticket, notifications) = documents.synchronize(
                request.uri, request.editor, request.client_version, request.text, request.language, request.allow_text)?;
            for (method, params) in notifications {
                self.notify(method, params).await?;
            }
            (ticket, self.rpc.next_id())
        };
        if super::requests::is_cancelled(&signal) {
            return Err("copilot_cancelled".into());
        }
        let previous = self.inflight.lock_ok().insert(request.editor.to_owned(), id);
        if let Some(previous) = previous {
            let _ = self.rpc.cancel(previous).await;
        }
        self.offers.lock_ok().retain(|_, offer| offer.editor != request.editor);
        let params = json!({
            "textDocument": {"uri": ticket.uri, "version": ticket.server_version},
            "position": request.position,
            "context": {"triggerKind": if request.automatic { 2 } else { 1 }},
            "formattingOptions": {"tabSize": request.tab_size, "insertSpaces": request.insert_spaces},
        });
        // The request is polled first so it is registered and written before a
        // cancellation can name it, and it is never dropped: a frame abandoned
        // mid-write closes the connection. `cancel` resolves it instead.
        let pending = self.rpc.request(id, "textDocument/inlineCompletion", params, COMPLETION_TIMEOUT);
        tokio::pin!(pending);
        let reply = tokio::select! {
            biased;
            reply = &mut pending => reply,
            _ = super::requests::cancelled(&mut signal) => {
                let (_, reply) = tokio::join!(self.rpc.cancel(id), &mut pending);
                reply.and(Err(RpcError::Cancelled))
            }
        };
        {
            let mut inflight = self.inflight.lock_ok();
            if inflight.get(request.editor) == Some(&id) {
                inflight.remove(request.editor);
            }
        }
        let reply = reply.map_err(error_code)?;
        if !self.documents.lock().await.current(&ticket) {
            return Err("copilot_stale_document".into());
        }
        let items = reply.get("items").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut offers = self.offers.lock_ok();
        Ok(items.into_iter().take(MAX_ITEMS).enumerate().filter_map(|(index, item)| {
            let text = item.get("insertText")?.as_str()?.to_owned();
            let candidate = format!("{}:{id}:{index}", self.id);
            let result = json!({"id": candidate, "insertText": text, "range": item.get("range")});
            offers.insert(candidate, Offer { editor: request.editor.to_owned(), ticket: ticket.clone(), item,
                shown: false, accepted_length: 0, accepted: false });
            Some(result)
        }).collect())
    }

    pub async fn cancel(&self, editor: &str) {
        let id = self.inflight.lock_ok().remove(editor);
        if let Some(id) = id {
            let _ = self.rpc.cancel(id).await;
        }
    }

    /// Hidden pane, closed tab, provider change: the server forgets the text.
    pub async fn close_editor(&self, editor: &str) {
        self.cancel(editor).await;
        self.offers.lock_ok().retain(|_, offer| offer.editor != editor);
        let closed = self.documents.lock().await.close_editor(editor);
        for params in closed {
            let _ = self.notify("textDocument/didClose", params).await;
        }
    }

    async fn offered(&self, editor: &str, candidate: &str) -> Option<Value> {
        let (ticket, item) = {
            let offers = self.offers.lock_ok();
            let offer = offers.get(candidate).filter(|offer| offer.editor == editor)?;
            (offer.ticket.clone(), offer.item.clone())
        };
        self.documents.lock().await.current(&ticket).then_some(item)
    }

    pub async fn shown(&self, editor: &str, candidate: &str) -> Result<(), String> {
        let Some(item) = self.offered(editor, candidate).await else { return Ok(()); };
        {
            let mut offers = self.offers.lock_ok();
            let Some(offer) = offers.get_mut(candidate) else { return Ok(()); };
            if offer.shown || offer.accepted { return Ok(()); }
            offer.shown = true;
        }
        self.notify("textDocument/didShowCompletion", json!({"item": item})).await
    }

    /// `accepted_length` counts UTF-16 units of the original `insertText`;
    /// `None` is the full acceptance, reported once through the item's command.
    pub async fn accepted(&self, editor: &str, candidate: &str, accepted_length: Option<u32>) -> Result<(), String> {
        let Some(item) = self.offered(editor, candidate).await else { return Ok(()); };
        {
            let mut offers = self.offers.lock_ok();
            let Some(offer) = offers.get_mut(candidate) else { return Ok(()); };
            if offer.accepted { return Ok(()); }
            if let Some(length) = accepted_length {
                let text = item.get("insertText").and_then(Value::as_str).unwrap_or("");
                let mut boundary = 0;
                let valid = length == 0 || text.chars().any(|ch| { boundary += ch.len_utf16() as u32; boundary == length });
                if length <= offer.accepted_length || !valid { return Ok(()); }
                offer.accepted_length = length;
            } else { offer.accepted = true; }
        }
        if let Some(accepted_length) = accepted_length {
            return self.notify("textDocument/didPartiallyAcceptCompletion",
                json!({"item": item, "acceptedLength": accepted_length})).await;
        }
        self.offers.lock_ok().remove(candidate);
        let Some(command) = item.get("command") else { return Ok(()); };
        self.request("workspace/executeCommand", json!({
            "command": command.get("command"), "arguments": command.get("arguments"),
        }), ACCOUNT_TIMEOUT).await.map(|_| ())
    }

    pub async fn account(&self) -> Result<Value, String> {
        let generation = self.account_generation.load(std::sync::atomic::Ordering::Acquire);
        if let Some((_, account)) = self.account.lock_ok().as_ref().filter(|(seen, _)| *seen == generation) {
            return Ok(account.clone());
        }
        let reply = self.request("checkStatus", json!({}), ACCOUNT_TIMEOUT).await?;
        let account = json!({"status": reply.get("status"), "user": reply.get("user")});
        // Filed under the generation it was asked in: a change that raced the
        // reply makes the next poll ask again.
        *self.account.lock_ok() = Some((generation, account.clone()));
        Ok(account)
    }

    fn account_changed(&self) {
        self.account_generation.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    }

    /// Step one of the device flow. The finishing command stays in the backend.
    pub async fn sign_in(&self) -> Result<Option<DeviceCode>, String> {
        self.browser_sign_in.store(false, std::sync::atomic::Ordering::Release);
        *self.pending_sign_in.lock_ok() = None;
        let reply = self.request("signIn", json!({}), ACCOUNT_TIMEOUT).await?;
        let text = |key: &str| reply.get(key).and_then(Value::as_str).map(str::to_owned);
        let Some(user_code) = text("userCode") else {
            return if matches!(reply.get("status").and_then(Value::as_str), Some("OK" | "AlreadySignedIn")) {
                Ok(None)
            } else { Err("copilot_server_error".into()) };
        };
        // Upstream's documented response need not contain verificationUri.
        let verification_uri = text("verificationUri").unwrap_or_else(|| "https://github.com/login/device".into());
        if verification_uri != "https://github.com/login/device" || user_code.len() > 64 || user_code.is_empty()
            || reply.pointer("/command/command").and_then(Value::as_str) != Some("github.copilot.finishDeviceFlow") {
            return Err("copilot_server_error".into());
        }
        *self.pending_sign_in.lock_ok() = reply.get("command").cloned();
        Ok(Some(DeviceCode { user_code, verification_uri }))
    }

    /// Step two: resolves once the user approved the code in their browser.
    pub async fn finish_sign_in(&self) -> Result<(), String> {
        let command = self.pending_sign_in.lock_ok().take().ok_or("copilot_no_sign_in")?;
        self.browser_sign_in.store(true, std::sync::atomic::Ordering::Release);
        let result = self.request("workspace/executeCommand", json!({
            "command": command.get("command"), "arguments": command.get("arguments"),
        }), SIGN_IN_TIMEOUT).await.map(|_| ());
        self.browser_sign_in.store(false, std::sync::atomic::Ordering::Release);
        self.account_changed();
        result
    }

    pub async fn sign_out(&self) -> Result<(), String> {
        let result = self.request("signOut", json!({}), ACCOUNT_TIMEOUT).await.map(|_| ());
        self.account_changed();
        result
    }

    /// `auth/getGitHubToken`: the signed-in account's GitHub token, for the
    /// keychain only (`credentials`). `None` when the server has no session.
    pub async fn github_token(&self) -> Result<Option<String>, String> {
        let reply = self.request("auth/getGitHubToken", json!({}), ACCOUNT_TIMEOUT).await?;
        Ok(reply.get("token").and_then(Value::as_str).filter(|token| !token.is_empty()).map(str::to_owned))
    }

    /// `signInWithGithubToken`: whether the server took the token. Only a
    /// reply of `NotSignedIn` (or one without a status) is a refusal: that is
    /// what the pinned server answers when GitHub turned the token down (HTTP
    /// 401). An error it sent, a timeout or a closed server is an `Err`:
    /// nothing was judged. The server answers with an error when its own
    /// token fetch threw (no network, DNS, a proxy, HTTP 429), and a refusal
    /// there would delete the remembered sign-in of every user who starts a
    /// server offline.
    pub async fn sign_in_with_token(&self, token: &str, user: &str) -> Result<bool, String> {
        let id = self.rpc.next_id();
        let params = json!({"githubToken": token, "user": user});
        let reply = self.rpc.request(id, "signInWithGithubToken", params, ACCOUNT_TIMEOUT).await;
        self.account_changed();
        match reply {
            Ok(reply) => Ok(!matches!(reply.get("status").and_then(Value::as_str), None | Some("NotSignedIn"))),
            Err(error) => Err(error_code(error)),
        }
    }

    pub fn account_messages(&self) -> Vec<AccountMessage> {
        self.messages.lock_ok().iter().map(|message| message.public.clone()).collect()
    }

    pub async fn answer_message(&self, id: u64, action: Option<usize>) -> Result<(), String> {
        let message = {
            let mut messages = self.messages.lock_ok();
            let Some(index) = messages.iter().position(|m| m.public.id == id) else { return Ok(()); };
            messages.remove(index).unwrap()
        };
        let result = action.and_then(|index| message.actions.get(index)).cloned().unwrap_or(Value::Null);
        self.rpc.reply(message.rpc_id, result).await.map_err(error_code)
    }

    pub fn stop(&self) {
        self.rpc.close();
        self.events.abort();
        if let Some(process) = &self.process {
            process.stop();
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Project id → running session. Revoked consent and app exit stop processes
/// here; a server that keeps dying is not restarted forever.
pub struct Sessions {
    entries: Mutex<HashMap<String, Arc<Session>>>,
    starts: Mutex<HashMap<String, VecDeque<Instant>>>,
    launching: AsyncMutex<()>,
    invalidated: tokio::sync::watch::Sender<Invalidations>,
    /// Per project, across its servers (see [`LogRing`]).
    logs: Mutex<HashMap<String, LogRing>>,
    /// When each running project last asked for a completion (or started).
    used: Mutex<HashMap<String, Instant>>,
    /// The idle-shutdown timer; [`Sessions::stop_all`] ends it at exit.
    reaper: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

/// One project's revocation must not cancel another project's launch.
#[derive(Default)]
struct Invalidations { all: u64, projects: HashMap<String, u64> }

impl Default for Sessions {
    fn default() -> Self {
        let (invalidated, _) = tokio::sync::watch::channel(Invalidations::default());
        Self {
            entries: Mutex::default(),
            starts: Mutex::default(),
            launching: AsyncMutex::default(),
            invalidated,
            logs: Mutex::default(),
            used: Mutex::default(),
            reaper: Mutex::default(),
        }
    }
}

pub fn sessions() -> &'static Sessions {
    static SESSIONS: OnceLock<Sessions> = OnceLock::new();
    SESSIONS.get_or_init(Sessions::default)
}

impl Sessions {
    /// Whether the project's restart budget allows another server now.
    fn may_start(&self, project_id: &str, now: Instant) -> bool {
        let mut starts = self.starts.lock_ok();
        let recent = starts.entry(project_id.to_owned()).or_default();
        while recent.front().is_some_and(|at| now.duration_since(*at) > START_WINDOW) {
            recent.pop_front();
        }
        recent.len() < MAX_STARTS
    }

    /// Spend one start of the budget: only for a launch that produced a
    /// process, so "not installed" keeps saying so instead of turning into
    /// the restart limit.
    fn record_start(&self, project_id: &str, now: Instant) {
        self.starts.lock_ok().entry(project_id.to_owned()).or_default().push_back(now);
    }

    fn log_ring(&self, project_id: &str) -> LogRing {
        self.logs.lock_ok().entry(project_id.to_owned()).or_default().clone()
    }

    /// Where a project's server, and its process's stderr, log to.
    fn log_sink(&self, project_id: &str) -> LogSink {
        let ring = self.log_ring(project_id);
        Arc::new(move |line: String| push_log(&ring, &line))
    }

    /// The project's newest log lines, oldest first, already redacted. Memory
    /// only; never starts a server.
    pub fn diagnostics(&self, project_id: &str) -> Vec<String> {
        let ring = self.logs.lock_ok().get(project_id).cloned();
        ring.map(|ring| ring.lock_ok().iter().cloned().collect()).unwrap_or_default()
    }

    fn epoch(&self, project_id: &str) -> (u64, u64) {
        let seen = self.invalidated.borrow();
        (seen.all, seen.projects.get(project_id).copied().unwrap_or(0))
    }

    /// Resolves once this project, or everything, was stopped after `epoch`.
    async fn invalidated_since(&self, changes: &mut tokio::sync::watch::Receiver<Invalidations>, project_id: &str, epoch: (u64, u64)) {
        while changes.changed().await.is_ok() && self.epoch(project_id) == epoch {}
    }

    fn running(&self, project_id: &str, root: &Path) -> Option<Arc<Session>> {
        let mut entries = self.entries.lock_ok();
        let session = entries.get(project_id)?;
        if session.alive() && session.root() == root {
            return Some(session.clone());
        }
        session.stop();
        entries.remove(project_id);
        None
    }

    /// `root` is the directory `policy::authorize_project` just returned.
    /// With "Stay signed in" on, a new server is signed in from the keychain
    /// before it is handed out (`credentials::restore`).
    pub async fn get_or_start(&self, project_id: &str, root: &Path) -> Result<Arc<Session>, String> {
        if let Some(session) = self.running(project_id, root) {
            return Ok(session);
        }
        let restore = credentials::stay_signed_in().await.then(credentials::keychain);
        let session = self.get_or_start_with(project_id, root, restore, |root, log| {
            let (process, output, input) = ManagedProcess::launch(root, Some(log))?;
            Ok((Some(process), output, input))
        })
        .await?;
        if std::ptr::eq(self, sessions()) {
            sessions().start_reaper(credentials::keychain(), credentials::enabled, REAP_EVERY, Instant::now);
        }
        Ok(session)
    }

    /// [`get_or_start`](Self::get_or_start) with the launch passed in, so a
    /// test can launch something other than the installed server.
    async fn get_or_start_with<R, W>(
        &self,
        project_id: &str,
        root: &Path,
        restore: Option<credentials::Store>,
        launch: impl FnOnce(&Path, LogSink) -> Result<(Option<ManagedProcess>, R, W), String>,
    ) -> Result<Arc<Session>, String>
    where
        R: AsyncRead + Unpin + Send + 'static,
        W: AsyncWrite + Unpin + Send + 'static,
    {
        // A running project never queues behind another project's launch.
        if let Some(session) = self.running(project_id, root) {
            return Ok(session);
        }
        let mut changes = self.invalidated.subscribe();
        let epoch = self.epoch(project_id);
        let _launch = tokio::select! {
            biased;
            _ = self.invalidated_since(&mut changes, project_id, epoch) => return Err("copilot_cancelled".into()),
            guard = self.launching.lock() => guard,
        };
        if let Some(session) = self.running(project_id, root) {
            return Ok(session);
        }
        if !self.may_start(project_id, Instant::now()) {
            return Err("copilot_restart_limit".into());
        }
        let log = self.log_sink(project_id);
        let (process, output, input) = launch(root, log.clone())?;
        self.record_start(project_id, Instant::now());
        let session = tokio::select! {
            biased;
            _ = self.invalidated_since(&mut changes, project_id, epoch) => return Err("copilot_cancelled".into()),
            session = async {
                let session = Session::start_logged(output, input, process, root, Some(log.clone())).await?;
                if let Some(store) = &restore {
                    // The server stays up signed out; the code (never the
                    // token) goes to the project's diagnostics.
                    if let Err(error) = credentials::restore(&session, store).await {
                        log(format!("keychain sign-in: {error}"));
                    }
                }
                Ok::<_, String>(session)
            } => Arc::new(session?),
        };
        // The settings command may invalidate just as initialization finishes.
        let mut entries = self.entries.lock_ok();
        if self.epoch(project_id) != epoch {
            session.stop();
            return Err("copilot_cancelled".into());
        }
        entries.insert(project_id.to_owned(), session.clone());
        self.used.lock_ok().insert(project_id.to_owned(), Instant::now());
        Ok(session)
    }

    /// A completion request reached the project's server.
    pub fn note_use(&self, project_id: &str) {
        self.note_use_at(project_id, Instant::now());
    }

    fn note_use_at(&self, project_id: &str, now: Instant) {
        let entries = self.entries.lock_ok();
        if entries.contains_key(project_id) {
            self.used.lock_ok().insert(project_id.to_owned(), now);
        }
    }

    /// Stop every server idle for [`IDLE_SHUTDOWN`] at `now`, but only while a
    /// sign-in is `remembered`: then its successor signs in by itself.
    /// Without one a server lives until quit, as a restart would sign it out.
    /// Judged and removed under one lock, so a request that just noted its
    /// use keeps its server. Returns the projects stopped.
    fn reap_idle(&self, now: Instant, remembered: bool) -> Vec<String> {
        if !remembered {
            return Vec::new();
        }
        let mut entries = self.entries.lock_ok();
        let mut used = self.used.lock_ok();
        let idle: Vec<String> = entries
            .keys()
            .filter(|project| used.get(*project).is_none_or(|at| now.saturating_duration_since(*at) >= IDLE_SHUTDOWN))
            .cloned()
            .collect();
        for project in &idle {
            self.invalidated.send_modify(|seen| *seen.projects.entry(project.clone()).or_default() += 1);
            if let Some(session) = entries.remove(project) {
                session.stop();
            }
            used.remove(project);
        }
        idle
    }

    /// Start the idle-shutdown timer once: every `every` it asks whether the
    /// next server would sign in by itself (`stay` on and a sign-in
    /// remembered) and stops the idle servers. With `stay` off it never reads
    /// the keychain. It holds no lock between rounds and ends with
    /// [`Sessions::stop_all`] at exit.
    fn start_reaper(&'static self, store: credentials::Store, stay: fn() -> bool, every: Duration, clock: fn() -> Instant) {
        let mut reaper = self.reaper.lock_ok();
        if reaper.as_ref().is_some_and(|task| !task.is_finished()) {
            return;
        }
        *reaper = Some(app_core::rt::spawn(async move {
            loop {
                tokio::time::sleep(every).await;
                if self.entries.lock_ok().is_empty() {
                    continue;
                }
                let stay = app_core::rt::blocking("Copilot settings", stay).await.unwrap_or(false);
                let remembered = credentials::restorable(stay, &store).await;
                self.reap_idle(clock(), remembered);
            }
        }));
    }

    /// Every live server, any project.
    pub fn all_running(&self) -> Vec<Arc<Session>> {
        self.entries.lock_ok().values().filter(|session| session.alive()).cloned().collect()
    }

    pub async fn existing(&self, project_id: &str) -> Option<Arc<Session>> {
        self.entries.lock_ok().get(project_id).cloned()
    }

    /// Consent withdrawn, provider changed, project closed or made remote.
    pub async fn stop(&self, project_id: &str) {
        let mut entries = self.entries.lock_ok();
        self.invalidated.send_modify(|seen| *seen.projects.entry(project_id.to_owned()).or_default() += 1);
        if let Some(session) = entries.remove(project_id) {
            session.stop();
        }
        self.used.lock_ok().remove(project_id);
        self.starts.lock_ok().remove(project_id);
    }

    /// `RunEvent::Exit`: every server, and the idle-shutdown timer.
    pub async fn stop_all(&self) {
        if let Some(reaper) = self.reaper.lock_ok().take() {
            reaper.abort();
        }
        self.stop_all_now();
    }

    /// Called synchronously after a settings commit. No initialization lock or
    /// server reply can delay revocation; pending launches are cancelled too.
    pub fn stop_all_now(&self) {
        let mut entries = self.entries.lock_ok();
        self.invalidated.send_modify(|seen| seen.all += 1);
        super::requests::cancel_all();
        for (_, session) in entries.drain() {
            session.stop();
        }
        self.used.lock_ok().clear();
    }
}

#[cfg(test)]
mod tests;
