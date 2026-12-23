//! Local-model runtimes besides Ollama (`docs/local_runtimes_plan.md`): the
//! seam every runtime answers through, the saved runtimes
//! (`Settings::local_runtimes`) and the rules their addresses are held to.
//!
//! * [`LocalRuntime`] is the seam (decision 4). Every question a runtime cannot
//!   answer is [`Answer::Unsupported`] with a stable reason code (the UI words
//!   it), never a guess. Transport failures are `Err`.
//! * [`ollama`] is Ollama as one implementation, **delegating** to the existing
//!   `ollama_client`/`commands::ollama` functions; nothing of Ollama moved.
//! * [`openai_compat`] is the generic OpenAI-compatible server (and the sound
//!   route probe every kind shares); [`llama_server`], [`lmstudio`] and
//!   [`lemonade`] are the native adapters, each built from what that engine
//!   answered when it was measured (`docs/context/local_runtimes.md`);
//!   [`omlx`] (macOS, connect-only) is built from oMLX's source.
//! * [`http_local`] is the bounded plaintext transport they share with Ollama.
//! * [`launch`] starts agent tabs on a runtime: the driver rows, the launch
//!   lines and the spawn step for `PtyOptions.local_runtime`.
//! * [`process`] starts and stops a runtime this app brought up itself, and
//!   keeps the list of those for the quit teardown; [`install`] is the one-click
//!   install each kind is offered.
//!
//! The renderer can write `settings.json`, so a saved record is trusted for
//! nothing: [`runtime_for`] reads the file per call and validates every field
//! (decision 2). Only the id ever comes from the renderer or the phone; the
//! address is always rebuilt from the file. On a hosted server there are no
//! runtimes (decision 11): [`runtime_for`] answers none and every command
//! refuses. AppHandle-free and unit-testable.

pub mod host_bound;
pub mod host_note;
pub mod host_spawn;
pub mod http_local;
pub mod install;
pub mod launch;
pub mod lemonade;
pub mod llama_server;
pub mod lmstudio;
pub mod managed_omlx;
mod native;
pub mod ollama;
pub mod omlx;
pub mod omlx_models;
pub mod openai_compat;
pub mod parallel;
pub mod process;
pub mod remote_owner;
pub mod runtime_key;
pub mod tunnel;
pub mod version;

pub use host_bound::{HostBinding, HostInfo, HostSource, HostState, Machines, UNKNOWN_HOST};

use crate::schema::settings::{LocalRuntimeEntry, LocalRuntimeHostSetting, LocalRuntimeSetting};
use serde::Serialize;

// ── Error codes (prefixes; a detail may follow after `": "`) ───────────────

/// Refused on a hosted server: runtimes are desktop only (decision 11).
pub const SERVER_REFUSED: &str = "local_runtime_server_refused";
/// No saved runtime has this id.
pub const UNKNOWN_RUNTIME: &str = "local_runtime_unknown";
/// The saved record names a kind this build does not know; never dialled.
pub const UNSUPPORTED_KIND: &str = "local_runtime_unsupported_kind";
/// The saved record fails validation (id, address, label, a duplicate id).
pub const INVALID_RECORD: &str = "local_runtime_invalid";
/// The address is not a usable `http://host:port[/prefix]`.
pub const INVALID_URL: &str = "local_runtime_invalid_url";
/// The address asks for HTTPS, which this plaintext transport cannot speak.
pub const HTTPS_REFUSED: &str = "local_runtime_https_refused";
/// The address names another machine and `ollama_allow_remote_host` is off.
pub const REMOTE_REFUSED: &str = "local_runtime_remote_refused";
/// The name is not 1 to [`MAX_LABEL_CHARS`] characters without control ones.
pub const INVALID_LABEL: &str = "local_runtime_invalid_label";
/// A runtime with this kind and address is already saved.
pub const DUPLICATE: &str = "local_runtime_duplicate";
/// [`MAX_RUNTIMES`] are saved already.
pub const TOO_MANY: &str = "local_runtime_too_many";
/// The download name is not one this runtime's downloads take (a reference of
/// the wrong shape for the kind); nothing was sent.
pub const INVALID_MODEL_REF: &str = "local_runtime_invalid_model_ref";
/// The download did not finish: the runtime reported a failure.
pub const PULL_FAILED: &str = "local_runtime_pull_failed";
/// The model is not one the runtime lists.
pub const MODEL_NOT_LISTED: &str = "local_runtime_model_not_listed";
/// A load or unload named no model (an empty name must never reach a runtime:
/// Lemonade unloads every model for it).
pub const MODEL_REQUIRED: &str = "local_runtime_model_required";
/// The runtime took a load or unload but the model did not reach the asked
/// state in time (or the answer was cut off): read the residency again.
pub const NOT_SETTLED: &str = "local_runtime_not_settled";
/// The runtime says the model failed to load.
pub const LOAD_FAILED: &str = "local_runtime_load_failed";
pub use http_local::{BAD_RESPONSE, KEY_REJECTED, LISTENER_REFUSED, NEEDS_KEY, NOT_OMLX, NOT_RUNNING, TUNNEL_DOWN};

// ── Unsupported reasons (stable codes the UI words) ────────────────────────

/// The engine does not say which engine it is (a generic OpenAI-compatible server).
pub const WHY_ENGINE_UNIDENTIFIED: &str = "engine_unidentified";
/// The listing carries nothing about what a model can do.
pub const WHY_NO_CAPABILITY_LISTING: &str = "no_capability_listing";
/// The runtime has no API that says which models are loaded.
pub const WHY_NO_RESIDENCY_API: &str = "no_residency_api";
/// The runtime has no API to load or unload a model.
pub const WHY_NO_LOAD_API: &str = "no_load_api";
/// The runtime has no API to download a model.
pub const WHY_NO_PULL_API: &str = "no_pull_api";
/// The runtime has no API to delete a model.
pub const WHY_NO_DELETE_API: &str = "no_delete_api";
/// Where the model runs cannot be attested (decision 5: a proxy can hide a cloud upstream).
pub const WHY_LOCALITY_UNATTESTED: &str = "locality_unattested";
/// The runtime is on a connected machine: never this one
/// (`docs/remote_runtime_chat_plan.md` decision 12).
pub const WHY_OTHER_MACHINE: &str = "other_machine";
/// Ollama does this through its own commands (progress events, holds, resume).
pub const WHY_OLLAMA_OWN_COMMANDS: &str = "ollama_own_commands";
/// Ollama's agents are wired by `ollama launch`, which needs no endpoint list.
pub const WHY_OLLAMA_OWN_LAUNCH: &str = "ollama_own_launch";
/// llama-server answers a model's abilities only while the model is loaded.
pub const WHY_MODEL_NOT_LOADED: &str = "model_not_loaded";
/// Loading and unloading need llama-server's router mode (`--models-dir`).
pub const WHY_NOT_ROUTER: &str = "not_router";
/// The runtime has the API; this build does not use it yet.
pub const WHY_NOT_BUILT_YET: &str = "not_built_yet";
/// The model is one the runtime will not delete from here: llama-server only
/// removes what it downloaded into its cache, never a file in `--models-dir`;
/// Lemonade only a Hub model it downloaded, never a file the user pointed it at.
pub const WHY_NOT_REMOVABLE: &str = "not_removable";

// ── Limits ─────────────────────────────────────────────────────────────────

/// Saved runtimes at most.
pub const MAX_RUNTIMES: usize = 16;
/// Longest runtime name, in characters (as a custom endpoint's).
pub const MAX_LABEL_CHARS: usize = 48;
/// Longest base URL accepted.
pub const MAX_BASE_URL_BYTES: usize = 512;
/// The context window a runtime loads a model with when the user has not asked
/// for one: the smaller window a spawned Ollama gets (`spawned_context_length`),
/// which an agent's system prompt and tools (about 11 000 tokens) fit in. Never
/// the trained maximum: a 262144-token window of a 4 B model took 42 GB.
pub const DEFAULT_LOAD_CONTEXT: u64 = 32_768;

/// The window to load a model with: [`DEFAULT_LOAD_CONTEXT`], at most the
/// model's trained maximum when the listing says it, never below 2048.
pub fn load_context(trained_max: Option<u64>) -> u64 {
    trained_max.filter(|m| *m >= 2_048).map_or(DEFAULT_LOAD_CONTEXT, |m| m.min(DEFAULT_LOAD_CONTEXT))
}

/// Models kept from one listing, and the longest id (bytes): the custom
/// endpoints' limits (`agent_api_keys`).
pub use crate::services::agent::agent_api_keys::{MAX_LISTED_MODELS, MAX_MODEL_ID_BYTES};

// ── The seam ───────────────────────────────────────────────────────────────

/// The kinds a saved runtime may be (decision 2). Ollama is not one: it is
/// implicit and never saved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
pub enum RuntimeKind {
    #[serde(rename = "llama_server")]
    LlamaServer,
    #[serde(rename = "lmstudio")]
    LmStudio,
    #[serde(rename = "lemonade")]
    Lemonade,
    #[serde(rename = "omlx")]
    Omlx,
    #[serde(rename = "openai_compat")]
    OpenAiCompat,
}

impl RuntimeKind {
    pub const ALL: [RuntimeKind; 5] =
        [RuntimeKind::LlamaServer, RuntimeKind::LmStudio, RuntimeKind::Lemonade, RuntimeKind::Omlx, RuntimeKind::OpenAiCompat];

    /// The kind's token in `settings.json` and on the wire.
    pub fn as_str(self) -> &'static str {
        match self {
            RuntimeKind::LlamaServer => "llama_server",
            RuntimeKind::LmStudio => "lmstudio",
            RuntimeKind::Lemonade => "lemonade",
            RuntimeKind::Omlx => "omlx",
            RuntimeKind::OpenAiCompat => "openai_compat",
        }
    }

    /// The kind a token names; `None` for one this build does not know.
    pub fn parse(token: &str) -> Option<RuntimeKind> {
        RuntimeKind::ALL.into_iter().find(|k| k.as_str() == token)
    }
}

/// One answer of the seam: known, or a stable reason code why this runtime
/// cannot give it. Wire shape `{"state":"known","value":…}` /
/// `{"state":"unsupported","value":"<reason>"}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", content = "value", rename_all = "snake_case")]
pub enum Answer<T> {
    Known(T),
    Unsupported(String),
}

impl<T> Answer<T> {
    pub fn unsupported(reason: &str) -> Answer<T> {
        Answer::Unsupported(reason.to_string())
    }

    pub fn map<U>(self, f: impl FnOnce(T) -> U) -> Answer<U> {
        match self {
            Answer::Known(v) => Answer::Known(f(v)),
            Answer::Unsupported(why) => Answer::Unsupported(why),
        }
    }
}

/// Which engine answered, as its own identity probe says.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInfo {
    /// `ollama`, or a [`RuntimeKind`] token.
    pub engine: String,
    pub version: Option<String>,
}

/// One model a runtime offers. The id passed [`openai_compat::model_id_ok`]
/// (or is Ollama's own listing).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeModel {
    pub id: String,
    /// Bytes on disk, when the listing says.
    pub size: Option<u64>,
    /// The context window, when the listing says.
    pub context_length: Option<u64>,
}

/// What a model can do; `None` is "not said", never "no".
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub tools: Option<bool>,
    pub thinking: Option<bool>,
    pub vision: Option<bool>,
    pub context_length: Option<u64>,
}

/// Where a model runs (decision 5). Only `Local` satisfies a locality gate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "verdict", content = "reason", rename_all = "snake_case")]
pub enum Locality {
    Local,
    /// A reason code (`model_not_local`, `model_not_installed`, …).
    NotLocal(String),
}

/// Whether one API route answers (judged on status codes only).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EndpointState {
    Present,
    Absent,
    Unknown,
}

/// Which of the APIs an agent CLI needs the runtime serves (decision 7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Endpoints {
    /// `/v1/chat/completions`
    pub chat: EndpointState,
    /// `/v1/responses`
    pub responses: EndpointState,
    /// `/v1/messages`
    pub messages: EndpointState,
    /// `/infill`
    pub infill: EndpointState,
}

/// One progress report of a download (Phase 4).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullProgress {
    pub status: String,
    pub completed: Option<u64>,
    pub total: Option<u64>,
}

/// The questions every local runtime answers (decision 4). Blocking: call from
/// a `*_blocking` body. `model` arguments are checked by the caller
/// (`validate_model_name`); an implementation never sends a model the runtime
/// did not list.
pub trait LocalRuntime: Send + Sync {
    /// Engine identity and version.
    fn probe(&self) -> Result<Answer<EngineInfo>, String>;
    /// The models the runtime offers.
    fn list_models(&self) -> Result<Answer<Vec<RuntimeModel>>, String>;
    /// Tools, thinking, vision and context length of `model`.
    fn capabilities(&self, model: &str) -> Result<Answer<Capabilities>, String>;
    /// The models loaded now.
    fn resident(&self) -> Result<Answer<Vec<String>>, String>;
    fn load(&self, model: &str) -> Result<Answer<()>, String>;
    fn unload(&self, model: &str) -> Result<Answer<()>, String>;
    /// Download `model`, reporting through `progress`.
    fn pull(&self, model: &str, progress: &mut dyn FnMut(PullProgress)) -> Result<Answer<()>, String>;
    fn delete(&self, model: &str) -> Result<Answer<()>, String>;
    /// Whether `model` runs on this machine (decision 5). Only
    /// `Known(Locality::Local)` is local; everything else fails closed.
    fn locality(&self, model: &str) -> Result<Answer<Locality>, String>;
    /// Which of chat, responses, messages and infill exist.
    fn endpoints(&self) -> Result<Answer<Endpoints>, String>;
    /// Whether [`load`](Self::load) and [`unload`](Self::unload) work against
    /// this server, without changing anything: `Known` or the reason why not.
    /// The rows show a Load/Unload control (or the reason) from it.
    fn can_load(&self) -> Result<Answer<()>, String> {
        Ok(Answer::unsupported(WHY_NO_LOAD_API))
    }
    /// The models, which are loaded and whether they can be loaded from here,
    /// as the rows show them. The default asks the three questions one by one;
    /// a native adapter answers from one listing.
    fn models_snapshot(&self) -> Result<ModelList, String> {
        Ok(ModelList {
            models: self.list_models()?,
            resident: self.resident()?,
            load: self.can_load()?,
            removable: Answer::unsupported(WHY_NO_DELETE_API),
        })
    }
}

// ── Addresses ──────────────────────────────────────────────────────────────

/// A validated runtime address: what is dialled (`host:port`) and the path
/// prefix the API routes sit under (`""`, or `/engines` for a server that
/// serves `/engines/v1/…`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BaseUrl {
    /// Lowercase; an IPv6 literal without brackets.
    pub host: String,
    pub port: u16,
    /// `""` or `/seg[/seg…]`, never ending in `/` or `/v1`.
    pub prefix: String,
    /// The host literal names this machine.
    pub loopback: bool,
}

impl BaseUrl {
    /// `host:port`, an IPv6 literal bracketed.
    pub fn addr(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }

    /// The canonical `http://host:port[/prefix]` saved and shown.
    pub fn url(&self) -> String {
        format!("http://{}{}", self.addr(), self.prefix)
    }
}

/// A runtime address as typed or as read back from `settings.json`
/// (decision 3, the 201a rules of `ollama_client::resolve_ollama_addr`):
///
/// * plain `http://` (or no scheme); `https://` is refused, never downgraded —
///   the transport is plaintext;
/// * a port is required (decision 10: ports are never assumed);
/// * a host on another machine only with `allow_remote`
///   (`ollama_allow_remote_host`), judged on the literal, never on DNS;
/// * no user info, query, fragment, escape or backslash; every path segment
///   plain (`[A-Za-z0-9._~-]`); a trailing `/v1` is dropped, since the
///   routes add it.
///
/// `0.0.0.0`/`::` (bind addresses pasted into a connect field) read as
/// loopback, as Ollama's do. Pure + tested.
pub fn validate_base_url(raw: &str, allow_remote: bool) -> Result<BaseUrl, String> {
    let bad = |why: &str| format!("{INVALID_URL}: {why}");
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(bad("the address is empty"));
    }
    if raw.len() > MAX_BASE_URL_BYTES {
        return Err(bad("the address is too long"));
    }
    if raw.chars().any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '%' | '?' | '#' | '@' | '"' | '\'' | '<' | '>' | '`')) {
        return Err(bad("the address holds a character an address cannot have"));
    }
    let lower = raw.to_ascii_lowercase();
    let rest = if lower.starts_with("https://") {
        return Err(format!(
            "{HTTPS_REFUSED}: the runtime transport speaks plain HTTP only; sending prompts in the clear to an address written as https:// is refused"
        ));
    } else if lower.starts_with("http://") {
        &raw["http://".len()..]
    } else if raw.contains("://") {
        return Err(bad("only http:// addresses are supported"));
    } else {
        raw
    };
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
        let (host, after) = inner.split_once(']').ok_or_else(|| bad("an unclosed [ in the host"))?;
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return Err(bad("the bracketed host is not an IPv6 address"));
        }
        (host, after.strip_prefix(':').ok_or_else(|| bad("name the port (host:port)"))?)
    } else {
        match authority.matches(':').count() {
            0 => return Err(bad("name the port (host:port)")),
            1 => authority.split_once(':').unwrap_or((authority, "")),
            _ => return Err(bad("write an IPv6 address in brackets: [::1]:port")),
        }
    };
    let port: u16 = port.parse().ok().filter(|p| *p != 0).ok_or_else(|| bad("the port is not a port number"))?;
    if host.is_empty() {
        return Err(bad("the address names no host"));
    }
    if !host.contains(':') && !host.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-')) {
        return Err(bad("the host holds a character a host name cannot have"));
    }
    let host = match host.to_ascii_lowercase().as_str() {
        "0.0.0.0" => "127.0.0.1".to_string(),
        "::" => "::1".to_string(),
        h => h.to_string(),
    };
    let loopback = crate::services::ollama_client::host_is_loopback(&host);
    if !loopback && !allow_remote {
        return Err(format!(
            "{REMOTE_REFUSED}: {host} is another machine, so every prompt and every file an agent reads would leave this one; \
             allow a server on another computer first"
        ));
    }
    let prefix = prefix_of(path).map_err(|why| bad(&why))?;
    Ok(BaseUrl { host, port, prefix, loopback })
}

/// The routes' prefix of an address's path (`""` or starting with `/`): every
/// segment plain (`[A-Za-z0-9._~-]`), trailing slashes and a trailing `/v1`
/// dropped. `Err` is the reason, without a code. Pure.
fn prefix_of(path: &str) -> Result<String, String> {
    let mut segments: Vec<&str> = path.split('/').skip(1).collect();
    while segments.last() == Some(&"") {
        segments.pop();
    }
    let plain = |s: &&str| {
        !s.is_empty() && *s != "." && *s != ".." && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'~'))
    };
    if !segments.iter().all(plain) {
        return Err("the path may hold only letters, digits and . _ - ~ between slashes".to_string());
    }
    if segments.last() == Some(&"v1") {
        segments.pop();
    }
    Ok(segments.iter().map(|s| format!("/{s}")).collect())
}

/// A runtime name: trimmed, 1 to [`MAX_LABEL_CHARS`] characters, no control
/// characters. Pure.
pub fn clean_label(raw: &str) -> Result<String, String> {
    let label = raw.trim();
    if label.is_empty() || label.chars().count() > MAX_LABEL_CHARS || label.chars().any(char::is_control) {
        return Err(format!("{INVALID_LABEL}: the name must be 1 to {MAX_LABEL_CHARS} characters, no control characters"));
    }
    Ok(label.to_string())
}

/// Whether `id` is a runtime id this build accepts: `rt-` and 4 to 32 of
/// `[a-z0-9]` — fit for an OpenCode provider name, a path leaf and a TOML key —
/// never a reserved scope id and never `ollama` (the id is OpenCode's provider
/// name, and `ollama/<m>` is the verified Ollama launch line). Pure.
pub fn id_ok(id: &str) -> bool {
    let Some(tail) = id.strip_prefix("rt-") else { return false };
    (4..=32).contains(&tail.len())
        && tail.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && !crate::storage::is_reserved_scope(id)
        && !id.eq_ignore_ascii_case("ollama")
}

/// A fresh `rt-<random>` id none of `taken` has.
fn fresh_id(taken: &[&str]) -> Result<String, String> {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    for _ in 0..16 {
        let mut bytes = [0u8; 10];
        getrandom::fill(&mut bytes).map_err(|e| format!("no randomness for an id: {e}"))?;
        let mut id = String::from("rt-");
        id.extend(bytes.iter().map(|b| char::from(CHARS[usize::from(*b) % CHARS.len()])));
        if id_ok(&id) && !taken.contains(&id.as_str()) {
            return Ok(id);
        }
    }
    Err("could not find a free runtime id".to_string())
}

// ── Saved runtimes ─────────────────────────────────────────────────────────

/// A saved runtime that passed every check of [`validate_record`] (or, on a
/// connected machine, of [`host_bound::validate_host_record`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeRecord {
    pub id: String,
    pub kind: RuntimeKind,
    /// The address dialled. For a runtime on a connected machine there is none:
    /// this is [`host_bound::no_local_address`], which nothing reaches.
    pub base: BaseUrl,
    pub listener_uid: Option<u32>,
    pub label: Option<String>,
    /// How many requests one loaded model answers at once, at least 1
    /// ([`parallel::of`]).
    pub parallel: u32,
    /// `Some` for a runtime on a connected machine (`host_bound`): never local,
    /// no process control, reached only through its forward.
    pub host: Option<HostBinding>,
}

impl RuntimeRecord {
    /// Where its requests go, with its own named uid for the owner gate and
    /// the pid of the process this run started for it, if it did, and the key
    /// its server demands ([`Self::local_key`]; gap 163). Reading a saved key
    /// can block on the keychain: never on an async worker. A runtime on
    /// a connected machine goes to its forward's socket
    /// ([`host_bound::host_target`]) with its key, or nowhere
    /// ([`TUNNEL_DOWN`]); never to an address.
    pub fn target(&self) -> http_local::Target {
        if let Some(remote) = self.remote_base(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)) {
            return http_local::Target {
                // The `Host:` line only: a tunnel target is never dialled at `addr`.
                addr: remote.addr(),
                listener_uid: None,
                trusted_pids: Vec::new(),
                runtime_key: None,
                tunnel: Some(http_local::Tunnel { runtime_id: self.id.clone(), socket: host_bound::host_target(self) }),
            };
        }
        http_local::Target {
            trusted_pids: process::trusted_pids(&self.id),
            runtime_key: self.local_key(),
            ..target_of(&self.base, self.listener_uid)
        }
    }

    /// Whether the user can save a key for this runtime on this computer: oMLX,
    /// whose app asks for one when it is set up, at a loopback address (a key
    /// never crosses the network in plain HTTP).
    pub fn saves_key(&self) -> bool {
        self.host.is_none() && self.kind == RuntimeKind::Omlx && self.base.loopback
    }

    /// The key a runtime on this computer demands, sent with the app's requests
    /// and handed to its agent tabs: the per-start one of a server this run
    /// started, else the one the user saved ([`Self::saves_key`]; blocking, the
    /// keychain). Never for a runtime on a connected machine.
    pub fn local_key(&self) -> Option<process::RuntimeKey> {
        if self.host.is_some() {
            return None;
        }
        process::runtime_key(&self.id)
            .or_else(|| self.saves_key().then(|| runtime_key::get(&self.id)).flatten().map(process::RuntimeKey::saved))
    }

    /// The server's address as the machine itself sees it — `ip` (the loopback
    /// literal the remote owner check chose), the remote port and the prefix —
    /// for a tab that runs on that machine. `None` for a runtime on this one.
    pub fn remote_base(&self, ip: std::net::IpAddr) -> Option<BaseUrl> {
        let host = self.host.as_ref()?;
        Some(BaseUrl { host: ip.to_string(), port: host.remote_port, prefix: host.remote_prefix.clone(), loopback: ip.is_loopback() })
    }

    /// The seam for this runtime.
    pub fn runtime(&self) -> Box<dyn LocalRuntime> {
        runtime_with(self.kind, self.target(), self.base.prefix.clone(), self.parallel)
    }
}

/// Where requests to `base` go, with `listener_uid` for the owner gate. No
/// trusted pids and no key: a saved runtime's own come from [`RuntimeRecord::target`].
pub fn target_of(base: &BaseUrl, listener_uid: Option<u32>) -> http_local::Target {
    http_local::Target { addr: base.addr(), listener_uid, trusted_pids: Vec::new(), runtime_key: None, tunnel: None }
}

/// The seam for a runtime of `kind` at `base` — the one place a kind picks
/// its implementation, for saved runtimes and the Add dialog's probe alike.
/// The native kinds answer from their own engine's routes; the generic
/// OpenAI-compatible one never claims locality or anything its listing does
/// not carry.
pub fn runtime_of(kind: RuntimeKind, base: &BaseUrl, listener_uid: Option<u32>) -> Box<dyn LocalRuntime> {
    runtime_with(kind, target_of(base, listener_uid), base.prefix.clone(), 1)
}

/// The seam of `kind` over a prepared target. `parallel` matters to the kind
/// whose load names it (LM Studio); a llama.cpp server gets it at its start.
fn runtime_with(kind: RuntimeKind, target: http_local::Target, prefix: String, parallel: u32) -> Box<dyn LocalRuntime> {
    match kind {
        RuntimeKind::LlamaServer => Box::new(llama_server::LlamaServer::new(target, prefix)),
        RuntimeKind::LmStudio => Box::new(lmstudio::LmStudio::new(target, prefix).with_parallel(parallel)),
        RuntimeKind::Lemonade => Box::new(lemonade::Lemonade::new(target, prefix)),
        RuntimeKind::Omlx => Box::new(omlx::Omlx::new(target, prefix)),
        RuntimeKind::OpenAiCompat => Box::new(openai_compat::OpenAiCompat::new(kind, target, prefix)),
    }
}

/// Why a saved entry is not usable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EntryStatus {
    Ok,
    UnsupportedKind,
    Invalid,
}

/// Validate one saved record: id, kind, address (with today's remote opt-in)
/// and name. `Err` carries the status and the error string. Pure.
pub fn validate_record(record: &LocalRuntimeSetting, allow_remote: bool) -> Result<RuntimeRecord, (EntryStatus, String)> {
    let invalid = |why: String| (EntryStatus::Invalid, format!("{INVALID_RECORD}: {why}"));
    if !id_ok(&record.id) {
        return Err(invalid("the id is not a runtime id".to_string()));
    }
    let Some(kind) = RuntimeKind::parse(&record.kind) else {
        return Err((EntryStatus::UnsupportedKind, UNSUPPORTED_KIND.to_string()));
    };
    if record.extra.contains_key("host") {
        return Err(invalid("the entry names both an address and a machine".to_string()));
    }
    let base = validate_base_url(&record.base_url, allow_remote).map_err(|e| (EntryStatus::Invalid, e))?;
    let label = match record.label.as_deref() {
        None => None,
        Some(raw) => Some(clean_label(raw).map_err(|e| (EntryStatus::Invalid, e))?),
    };
    let parallel = parallel::of(kind, &base, record.parallel);
    Ok(RuntimeRecord { id: record.id.clone(), kind, base, listener_uid: record.listener_uid, label, parallel, host: None })
}

/// Whether `settings` allows a runtime on another machine.
fn allow_remote(settings: &crate::schema::Settings) -> bool {
    settings.ollama_allow_remote_host.unwrap_or(false)
}

/// The configured machines, read at most once per call that needs them: only
/// a host-bound entry asks.
struct LazyMachines<'a> {
    load: &'a dyn Fn() -> Machines,
    cell: std::cell::OnceCell<Machines>,
}

impl<'a> LazyMachines<'a> {
    fn new(load: &'a dyn Fn() -> Machines) -> LazyMachines<'a> {
        LazyMachines { load, cell: std::cell::OnceCell::new() }
    }

    fn get(&self) -> &Machines {
        self.cell.get_or_init(self.load)
    }
}

/// The saved runtime `id`, validated now (decision 2). Reads `settings.json`
/// on every call: a settings write is not an event this module hears; a
/// host-bound one reads the configured machines too. Answers none
/// ([`SERVER_REFUSED`]) on a hosted server (decision 11).
pub fn runtime_for(id: &str) -> Result<RuntimeRecord, String> {
    let server = crate::services::server::is_server();
    if server {
        return Err(SERVER_REFUSED.to_string());
    }
    runtime_for_in(server, crate::storage::load_settings().as_ref(), id)
}

/// [`runtime_for`] over a settings snapshot. An id two entries share is
/// refused (which one would be meant cannot be told). Pure unless the entry is
/// host-bound: then the configured machines are read
/// ([`runtime_for_with`] takes them).
pub fn runtime_for_in(server: bool, settings: Option<&crate::schema::Settings>, id: &str) -> Result<RuntimeRecord, String> {
    runtime_for_with(server, settings, &Machines::read, id)
}

/// [`runtime_for_in`] with the configured machines from `machines` (asked
/// only for a host-bound entry). Pure over its arguments.
pub fn runtime_for_with(server: bool, settings: Option<&crate::schema::Settings>, machines: &dyn Fn() -> Machines, id: &str) -> Result<RuntimeRecord, String> {
    if server {
        return Err(SERVER_REFUSED.to_string());
    }
    if !id_ok(id) {
        return Err(UNKNOWN_RUNTIME.to_string());
    }
    let Some(settings) = settings else { return Err(UNKNOWN_RUNTIME.to_string()) };
    runtime_in_entries(settings.local_runtimes.as_deref().unwrap_or_default(), allow_remote(settings), &LazyMachines::new(machines), id)
}

/// The saved runtime `id` among `entries`, validated against `allow_remote`
/// (and a host-bound one against the configured machines). Pure.
fn runtime_in_entries(entries: &[LocalRuntimeEntry], allow_remote: bool, machines: &LazyMachines<'_>, id: &str) -> Result<RuntimeRecord, String> {
    if !id_ok(id) {
        return Err(UNKNOWN_RUNTIME.to_string());
    }
    let mut matching = entries.iter().filter(|e| e.id() == Some(id));
    let Some(entry) = matching.next() else { return Err(UNKNOWN_RUNTIME.to_string()) };
    if matching.next().is_some() {
        return Err(format!("{INVALID_RECORD}: two saved runtimes share this id"));
    }
    match entry {
        LocalRuntimeEntry::Record(record) => validate_record(record, allow_remote).map_err(|(_, e)| e),
        LocalRuntimeEntry::HostBound(record) => host_bound::validate_host_record(record, machines.get()).map_err(|(_, e)| e),
        LocalRuntimeEntry::Unreadable(_) => Err(format!("{INVALID_RECORD}: the saved entry is not a runtime record")),
    }
}

/// [`runtime_for_in`] over `settings.json` read raw (a JSON value), for the
/// phone's sidecar, which reads that file without the typed schema
/// (`mobile_control::discovery`): only `local_runtimes` and
/// `ollama_allow_remote_host` are looked at, and a `local_runtimes` that is
/// not a list holds no runtime. A host-bound entry is judged against this
/// app's configured machines ([`runtime_in_raw_with`] takes them). Pure
/// otherwise.
pub fn runtime_in_raw(server: bool, settings: &serde_json::Value, id: &str) -> Result<RuntimeRecord, String> {
    runtime_in_raw_with(server, settings, &Machines::read, id)
}

/// [`runtime_in_raw`] with the configured machines from `machines`.
pub fn runtime_in_raw_with(server: bool, settings: &serde_json::Value, machines: &dyn Fn() -> Machines, id: &str) -> Result<RuntimeRecord, String> {
    if server {
        return Err(SERVER_REFUSED.to_string());
    }
    let entries: Vec<LocalRuntimeEntry> = settings
        .get("local_runtimes")
        .and_then(|list| serde_json::from_value(list.clone()).ok())
        .unwrap_or_default();
    let allow_remote = settings.get("ollama_allow_remote_host").and_then(serde_json::Value::as_bool).unwrap_or(false);
    runtime_in_entries(&entries, allow_remote, &LazyMachines::new(machines), id)
}

/// Whether the runtime `id` is saved and usable in `<state_dir>/settings.json`,
/// read raw ([`runtime_in_raw`]; a host-bound one against that state dir's
/// machines): the phone sidecar's check that a runtime tab's runtime still
/// exists. Unreadable settings and a hosted server answer no.
pub fn saved_in(state_dir: &std::path::Path, id: &str) -> bool {
    std::fs::read(state_dir.join("settings.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|settings| runtime_in_raw_with(crate::services::server::is_server(), &settings, &|| Machines::read_in(state_dir), id).is_ok())
}

/// The English name of a kind, for a runtime with no name of its own in a
/// backend message or an agent's provider label.
pub fn kind_name(kind: RuntimeKind) -> &'static str {
    match kind {
        RuntimeKind::LlamaServer => "llama.cpp",
        RuntimeKind::LmStudio => "LM Studio",
        RuntimeKind::Lemonade => "Lemonade",
        RuntimeKind::Omlx => "oMLX",
        RuntimeKind::OpenAiCompat => "OpenAI-compatible server",
    }
}

impl RuntimeRecord {
    /// What the user calls the runtime: its name, else its kind's.
    pub fn display_name(&self) -> String {
        self.label.clone().unwrap_or_else(|| kind_name(self.kind).to_string())
    }
}

/// One saved runtime as the Models view lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub id: String,
    /// As saved; a kind this build does not know is shown as it is.
    pub kind: String,
    pub label: Option<String>,
    /// The canonical address; `None` when the record is not usable.
    pub base_url: Option<String>,
    pub listener_uid: Option<u32>,
    /// The address names another machine, or the runtime is on a connected
    /// machine.
    pub remote: bool,
    pub status: EntryStatus,
    /// The error string when `status` is not `ok`.
    pub problem: Option<String>,
    /// A usable runtime on a connected machine: which machine, its state, and
    /// whether a key is saved. Absent from the wire otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<HostInfo>,
    /// Whether a key is saved, for a runtime on this computer that takes one
    /// ([`RuntimeRecord::saves_key`]). Absent from the wire otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_key: Option<bool>,
    /// How many requests one loaded model answers at once, for a runtime that
    /// takes the setting ([`parallel::takes`]). Absent from the wire otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parallel: Option<u32>,
}

/// Cut `text` to at most `max` characters, for showing a saved string that
/// failed validation.
fn shown(text: &str, max: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(max).collect()
}

/// Every saved runtime with a string id, in file order, each judged as
/// [`runtime_for_in`] would. Pure unless a host-bound entry is saved: then the
/// configured machines are read ([`list_with`] takes them).
pub fn list_in(settings: &crate::schema::Settings) -> Vec<RuntimeInfo> {
    list_with(settings, &Machines::read)
}

/// [`list_in`] with the configured machines from `machines` (asked only for a
/// host-bound entry). A usable host-bound runtime carries its [`HostInfo`]:
/// the machine's label, its state ([`host_bound::host_state`]), whether a
/// key is saved ([`runtime_key::has`], never the key), the refusal note and
/// the last listing.
pub fn list_with(settings: &crate::schema::Settings, machines: &dyn Fn() -> Machines) -> Vec<RuntimeInfo> {
    let entries = settings.local_runtimes.as_deref().unwrap_or_default();
    let remote_ok = allow_remote(settings);
    let machines = LazyMachines::new(machines);
    let shared_problem = || (EntryStatus::Invalid, format!("{INVALID_RECORD}: two saved runtimes share this id"));
    entries
        .iter()
        .filter_map(|entry| {
            let id = entry.id()?;
            let shared = entries.iter().filter(|e| e.id() == Some(id)).count() > 1;
            Some(match entry {
                LocalRuntimeEntry::Record(record) => {
                    let judged = if shared { Err(shared_problem()) } else { validate_record(record, remote_ok) };
                    match judged {
                        Ok(ok) => RuntimeInfo {
                            has_key: ok.saves_key().then(|| runtime_key::has(&ok.id)),
                            parallel: parallel::takes(ok.kind, &ok.base).then_some(ok.parallel),
                            id: ok.id,
                            kind: ok.kind.as_str().to_string(),
                            label: ok.label,
                            base_url: Some(ok.base.url()),
                            listener_uid: ok.listener_uid,
                            remote: !ok.base.loopback,
                            status: EntryStatus::Ok,
                            problem: None,
                            host: None,
                        },
                        Err((status, problem)) => RuntimeInfo {
                            id: shown(id, 64),
                            kind: shown(&record.kind, 64),
                            label: record.label.as_deref().map(|l| shown(l, MAX_LABEL_CHARS)),
                            base_url: None,
                            listener_uid: record.listener_uid,
                            remote: false,
                            status,
                            problem: Some(problem),
                            host: None,
                            has_key: None,
                            parallel: None,
                        },
                    }
                }
                LocalRuntimeEntry::HostBound(record) => {
                    let judged = if shared { Err(shared_problem()) } else { host_bound::validate_host_record(record, machines.get()) };
                    host_info_row(id, record, judged)
                }
                LocalRuntimeEntry::Unreadable(_) => RuntimeInfo {
                    id: shown(id, 64),
                    kind: String::new(),
                    label: None,
                    base_url: None,
                    listener_uid: None,
                    remote: false,
                    status: EntryStatus::Invalid,
                    problem: Some(format!("{INVALID_RECORD}: the saved entry is not a runtime record")),
                    host: None,
                    has_key: None,
                    parallel: None,
                },
            })
        })
        .collect()
}

/// The listed row of a host-bound entry, judged. It has no address of its
/// own (`base_url` none) and is always `remote`.
fn host_info_row(id: &str, record: &LocalRuntimeHostSetting, judged: Result<RuntimeRecord, (EntryStatus, String)>) -> RuntimeInfo {
    match judged {
        Ok(ok) => {
            let host = ok.host.as_ref().map(|binding| {
                let state = host_bound::host_state(&ok.id);
                HostInfo {
                    label: binding.machine_label(),
                    remote_port: binding.remote_port,
                    state,
                    has_key: runtime_key::has(&ok.id),
                    source: binding.source.clone(),
                    note: tunnel::note_for(&ok.id, state),
                    last_listing: tunnel::last_listing(&ok.id),
                }
            });
            RuntimeInfo {
                kind: ok.kind.as_str().to_string(),
                label: ok.label.clone(),
                base_url: None,
                listener_uid: None,
                remote: true,
                status: EntryStatus::Ok,
                problem: None,
                host,
                has_key: None,
                parallel: None,
                id: ok.id,
            }
        }
        Err((status, problem)) => RuntimeInfo {
            id: shown(id, 64),
            kind: shown(&record.kind, 64),
            label: record.label.as_deref().map(|l| shown(l, MAX_LABEL_CHARS)),
            base_url: None,
            listener_uid: None,
            remote: true,
            status,
            problem: Some(problem),
            host: None,
            has_key: None,
            parallel: None,
        },
    }
}

/// What the Add dialog sends, validated: kind, address and name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Draft {
    pub kind: RuntimeKind,
    pub base: BaseUrl,
    pub label: Option<String>,
    pub listener_uid: Option<u32>,
}

/// Validate the Add dialog's fields against `allow_remote`. An empty name is
/// no name. Pure.
pub fn draft(kind: &str, base_url: &str, label: Option<&str>, listener_uid: Option<u32>, allow_remote: bool) -> Result<Draft, String> {
    let kind = RuntimeKind::parse(kind).ok_or_else(|| UNSUPPORTED_KIND.to_string())?;
    let base = validate_base_url(base_url, allow_remote)?;
    let label = match label.map(str::trim).filter(|l| !l.is_empty()) {
        None => None,
        Some(l) => Some(clean_label(l)?),
    };
    Ok(Draft { kind, base, label, listener_uid })
}

/// Save `draft` under a fresh id in one read-modify-write of `path`, moving
/// the revision so a stale whole-document save is refused. Returns the saved
/// runtime as listed. Refused when [`MAX_RUNTIMES`] are saved, or a runtime of
/// the same kind already has this address.
pub fn add_at(path: &std::path::Path, draft: &Draft) -> Result<RuntimeInfo, String> {
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let list = settings.local_runtimes.get_or_insert_with(Vec::new);
        if list.len() >= MAX_RUNTIMES {
            return Err(format!("{TOO_MANY}: at most {MAX_RUNTIMES} runtimes; remove one first"));
        }
        let url = draft.base.url();
        let same = |e: &LocalRuntimeEntry| match e {
            LocalRuntimeEntry::Record(r) => r.kind == draft.kind.as_str() && validate_base_url(&r.base_url, true).is_ok_and(|b| b.url() == url),
            LocalRuntimeEntry::HostBound(_) | LocalRuntimeEntry::Unreadable(_) => false,
        };
        if list.iter().any(same) {
            return Err(DUPLICATE.to_string());
        }
        let taken: Vec<&str> = list.iter().filter_map(LocalRuntimeEntry::id).collect();
        let id = fresh_id(&taken)?;
        let record = LocalRuntimeSetting {
            id: id.clone(),
            kind: draft.kind.as_str().to_string(),
            base_url: url.clone(),
            listener_uid: draft.listener_uid,
            label: draft.label.clone(),
            parallel: None,
            extra: Default::default(),
        };
        list.push(LocalRuntimeEntry::Record(record));
        settings.rev += 1;
        Ok(RuntimeInfo {
            id,
            kind: draft.kind.as_str().to_string(),
            label: draft.label.clone(),
            base_url: Some(url),
            listener_uid: draft.listener_uid,
            remote: !draft.base.loopback,
            status: EntryStatus::Ok,
            problem: None,
            host: None,
            // A fresh id: nothing is saved for it yet.
            has_key: (draft.kind == RuntimeKind::Omlx && draft.base.loopback).then_some(false),
            parallel: parallel::takes(draft.kind, &draft.base).then_some(1),
        })
    })
}

/// What the Add dialog sends for a runtime on a connected machine (validated
/// by [`add_host_bound_at`] against the configured machines).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostDraft {
    pub kind: String,
    /// The machine's target key (`ssh_common::target_key`), built by the
    /// backend from the machine the user picked.
    pub target_key: String,
    pub remote_port: u16,
    pub remote_prefix: Option<String>,
    pub label: Option<String>,
    pub remote_listener_uid: Option<u32>,
}

/// Save a runtime on a connected machine under a fresh id in one
/// read-modify-write of `path` (`patch_json`, the revision moves), after it
/// passed [`host_bound::validate_host_record`] against `machines`; nothing is
/// written otherwise. An empty name or prefix is none. Refused when
/// [`MAX_RUNTIMES`] are saved, or a runtime of the same kind on the same
/// machine and remote port already is ([`DUPLICATE`]). Returns the record as
/// [`runtime_for`] would.
pub fn add_host_bound_at(path: &std::path::Path, draft: &HostDraft, machines: &Machines) -> Result<RuntimeRecord, String> {
    let target_key = draft.target_key.trim().to_string();
    let prefix = host_bound::clean_remote_prefix(draft.remote_prefix.as_deref())?;
    let label = match draft.label.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
        None => None,
        Some(l) => Some(clean_label(l)?),
    };
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let list = settings.local_runtimes.get_or_insert_with(Vec::new);
        if list.len() >= MAX_RUNTIMES {
            return Err(format!("{TOO_MANY}: at most {MAX_RUNTIMES} runtimes; remove one first"));
        }
        let same = |e: &LocalRuntimeEntry| {
            matches!(e, LocalRuntimeEntry::HostBound(r)
                if r.kind == draft.kind && r.host == target_key && r.remote_port == draft.remote_port)
        };
        if list.iter().any(same) {
            return Err(DUPLICATE.to_string());
        }
        let taken: Vec<&str> = list.iter().filter_map(LocalRuntimeEntry::id).collect();
        let setting = LocalRuntimeHostSetting {
            id: fresh_id(&taken)?,
            kind: draft.kind.clone(),
            label: label.clone(),
            host: target_key.clone(),
            remote_port: draft.remote_port,
            remote_prefix: Some(prefix.clone()).filter(|p| !p.is_empty()),
            remote_listener_uid: draft.remote_listener_uid,
            extra: Default::default(),
        };
        let record = host_bound::validate_host_record(&setting, machines).map_err(|(_, e)| e)?;
        list.push(LocalRuntimeEntry::HostBound(setting));
        settings.rev += 1;
        Ok(record)
    })
}

/// Set (or with `None` drop) the remote listener uid of the host-bound runtime
/// `id` in `path` (`patch_json`; the revision moves only on a change).
/// [`UNKNOWN_RUNTIME`] when no host-bound entry has this id.
pub fn set_remote_listener_uid_at(path: &std::path::Path, id: &str, uid: Option<u32>) -> Result<(), String> {
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let entry = settings.local_runtimes.as_mut().and_then(|list| {
            list.iter_mut().find_map(|e| match e {
                LocalRuntimeEntry::HostBound(r) if r.id == id => Some(r),
                _ => None,
            })
        });
        let Some(entry) = entry else { return Err(UNKNOWN_RUNTIME.to_string()) };
        if entry.remote_listener_uid != uid {
            entry.remote_listener_uid = uid;
            settings.rev += 1;
        }
        Ok(())
    })
}

/// Whether a key or notes may be kept for `entry`, to go with it: anything but
/// a plain address record of a kind that takes no saved key.
fn may_have_key(entry: &LocalRuntimeEntry) -> bool {
    !matches!(entry, LocalRuntimeEntry::Record(r) if !r.extra.contains_key("host") && r.kind != RuntimeKind::Omlx.as_str())
}

/// Take every entry with id `id` out of `path` (an invalid one too: the user
/// must be able to remove what cannot be used). Whether one was there; the
/// revision moves only then, and an emptied list leaves the key absent. A
/// runtime on a connected machine, or an oMLX, takes its key with it
/// ([`runtime_key::clear_for_removal`], before anything is written: a locked
/// keyring keeps both) and its owner note.
pub fn remove_at(path: &std::path::Path, id: &str) -> Result<bool, String> {
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let Some(list) = settings.local_runtimes.as_mut() else { return Ok(false) };
        if id_ok(id) && list.iter().any(|e| e.id() == Some(id) && may_have_key(e)) {
            runtime_key::clear_for_removal(id)?;
            host_note::clear(id);
        }
        let before = list.len();
        list.retain(|e| e.id() != Some(id));
        let removed = list.len() < before;
        if list.is_empty() {
            settings.local_runtimes = None;
        }
        if removed {
            settings.rev += 1;
        }
        Ok(removed)
    })
}

/// What a probe found: engine identity, the APIs served, and how many models
/// the runtime lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub engine: Answer<EngineInfo>,
    pub endpoints: Answer<Endpoints>,
    pub model_count: Answer<usize>,
}

/// Probe `runtime`: the listing first (nothing answering ends the probe with
/// its error), then identity and endpoints.
pub fn probe(runtime: &dyn LocalRuntime) -> Result<ProbeReport, String> {
    let model_count = runtime.list_models()?.map(|models| models.len());
    Ok(ProbeReport { engine: runtime.probe()?, endpoints: runtime.endpoints()?, model_count })
}

/// A runtime's models and which of them are loaded, for the Models view and
/// the dropdown's runtime block.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelList {
    pub models: Answer<Vec<RuntimeModel>>,
    pub resident: Answer<Vec<String>>,
    /// `Known` when a model can be loaded and unloaded from here, else why not.
    pub load: Answer<()>,
    /// The ids of the models Delete works on, or why the runtime has no delete.
    /// A listed model missing from the `Known` list is one it will not remove.
    pub removable: Answer<Vec<String>>,
}

/// [`ModelList`] of `runtime`.
pub fn model_list(runtime: &dyn LocalRuntime) -> Result<ModelList, String> {
    runtime.models_snapshot()
}

/// The recorded body of `fixtures/<dir>/<file>` (what the servers answered when
/// measured; `docs/context/local_runtimes.md`).
#[cfg(test)]
macro_rules! fixture {
    ($dir:literal, $file:literal) => {
        include_str!(concat!("fixtures/", $dir, "/", $file))
    };
}

#[cfg(test)]
mod host_bound_tests;
#[cfg(test)]
mod native_tests;
#[cfg(test)]
mod tests;
