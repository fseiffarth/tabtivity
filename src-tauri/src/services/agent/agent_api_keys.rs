//! Provider API keys for agent CLIs (`docs/api_chat_plan.md`, Parts A and C).
//!
//! A user who pays per token rather than by subscription gives Tabtivity a
//! provider key once (Manage CLIs → API keys). It lives in the OS keychain
//! under `remote_credentials`' service, account `agent-key:<provider>` (an
//! Anthropic key that is not scoped to a workspace keeps the one its requests
//! name beside it, `agent-key:anthropic:workspace`), and nowhere else: not in `settings.json`, a session dir, a launcher script, an
//! argv, a log, the phone API — or an agent process (Part C, C2).
//!
//! A keyed spawn of a CLI the user switched on (`Settings::agent_api_key_clis`)
//! gets a **proxy token** and the CLI's **base-URL variable** instead
//! ([`CLI_ROUTES`]): `services::api_proxy`, a loopback listener inside
//! Tabtivity, swaps the token for the real key and forwards only to the
//! provider's own API host. On Linux and macOS the token travels under an
//! app-named carrier ([`CARRIERS`], the only names in
//! `tmux_local::SECRET_ENV`), which `services::agent_exec` turns into the CLI's
//! variable just before the agent runs (C1); on Windows (no tmux, no fence) it
//! goes in under the CLI's own name. The base URL is not a secret and rides as
//! a plain variable.
//!
//! **Custom endpoints** (`docs/opencode_api_keys_plan.md`, Phase 1): up to
//! [`MAX_CUSTOM`] OpenAI-compatible Chat Completions servers the user types in
//! (`Settings::agent_api_custom_endpoints`: name, base URL, the model ids the
//! endpoint listed), each a [`Provider::Custom`] slot `custom-<n>` with its key
//! under `agent-key:custom-<n>`, a limit in `agent_api_token_limits` and a
//! ledger row of its own. The base URL is checked when saved and again at
//! every use ([`validate_base_url`]); [`add_custom`], [`refresh_custom`] and
//! [`remove_custom`] are the one way in and out. A hosted server has none.
//! Each configured slot is a route of the `opencode` CLI only
//! ([`routes_with`], [`CUSTOM_ROUTES`]): a proxy token under a per-slot
//! carrier and variable, and a block `provider["tt-custom-<n>"]` in OpenCode's
//! inline config ([`custom_block`]) whose `apiKey` is `{env:<variable>}`.
//!
//! Rules:
//!
//! - **Only proxyable CLIs.** A CLI is in [`CLI_ROUTES`] only if the spawn
//!   alone can point it at the proxy (decision 2 of Part C): Claude
//!   (`ANTHROPIC_BASE_URL`), Gemini (`GOOGLE_GEMINI_BASE_URL`), Codex
//!   (launch-only custom provider, `OPENAI_BASE_URL`) and OpenCode (all three
//!   providers, in its inline config `OPENCODE_CONFIG_CONTENT` merged over
//!   the Ollama models Tabtivity puts there, the token read from the
//!   environment: [`route_opencode`]). Mistral Vibe documents no such
//!   variable and gets no key.
//! - **Off per CLI by default.** A key reaching a CLI moves its billing.
//! - **A keyed tab runs on the key only.** OpenCode holds logins of its own
//!   (Copilot, ChatGPT, Zen) and reopens its last model; a keyed OpenCode tab
//!   enables only the keyed providers and local Ollama ([`only_keyed_providers`]).
//! - **A value the user set wins** — the CLI's credential or base-URL
//!   variable, or another name for the same provider's credential, in the
//!   spawn's environment or Tabtivity's own ([`Route::user_names`]).
//! - **Local sessions only.** Remote and container spawns never reach the
//!   injection points; local-model tabs ([`is_local_model`]) and CLI
//!   subcommands (sign-in tabs, `claude auth login`) are skipped here. So is a
//!   CLI typed into a shell tab: the `--agent-shim` process runs no proxy.
//! - **The CLI's own prompts stay the CLI's.** Claude takes
//!   `ANTHROPIC_AUTH_TOKEN` without its "Detected a custom API key" dialog
//!   (verified, 2.1.288); Gemini needs "Use Gemini API key" picked in its
//!   `/auth`. Nothing here answers or pre-writes those.
//!
//! Every spawn-time read goes through [`inject_env`], which reads the settings
//! first and the keychain (through `api_proxy`'s cache) only for a CLI the
//! user switched on.

use std::collections::HashMap;

use serde::Serialize;

/// How many custom endpoint slots there are (`custom-1`..`custom-8`).
pub const MAX_CUSTOM: u8 = 8;

/// The static ids of the custom slots, so [`Provider::id`] stays
/// `&'static str`.
const CUSTOM_IDS: [&str; MAX_CUSTOM as usize] =
    ["custom-1", "custom-2", "custom-3", "custom-4", "custom-5", "custom-6", "custom-7", "custom-8"];

/// OpenCode's provider ids of the custom slots (`tt-custom-<n>`, decision 8 of
/// `docs/opencode_api_keys_plan.md`).
const CUSTOM_OPENCODE_IDS: [&str; MAX_CUSTOM as usize] = [
    "tt-custom-1",
    "tt-custom-2",
    "tt-custom-3",
    "tt-custom-4",
    "tt-custom-5",
    "tt-custom-6",
    "tt-custom-7",
    "tt-custom-8",
];

/// A provider whose key Tabtivity can hold. One key serves every CLI of its
/// provider; a custom slot is one OpenAI-compatible endpoint the user typed
/// in (`Settings::agent_api_custom_endpoints`) with a key of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Provider {
    Anthropic,
    Gemini,
    OpenAi,
    /// Slot `1..=`[`MAX_CUSTOM`]; build one with [`Provider::custom`].
    Custom(u8),
}

impl Provider {
    /// The built-in providers. A custom slot is in [`Provider::configured`]
    /// only.
    pub const ALL: [Provider; 3] = [Provider::Anthropic, Provider::Gemini, Provider::OpenAi];
    /// Every provider a per-provider table needs a cell for: the built-ins,
    /// then each custom slot ([`Provider::index`]).
    pub const SLOTS: usize = Self::ALL.len() + MAX_CUSTOM as usize;

    /// The custom slot `slot`, if it is one of `1..=`[`MAX_CUSTOM`].
    pub fn custom(slot: u8) -> Option<Self> {
        (1..=MAX_CUSTOM).contains(&slot).then_some(Provider::Custom(slot))
    }

    pub fn is_custom(self) -> bool {
        matches!(self, Provider::Custom(_))
    }

    /// The slot number of a custom provider.
    pub fn slot(self) -> Option<u8> {
        match self {
            Provider::Custom(n) => Some(n),
            _ => None,
        }
    }

    /// Whether `api_prices` can price this provider's answers. A custom
    /// endpoint has no price table: its answers carry no dollar figure and
    /// the token limit is the only guard.
    pub fn priced(self) -> bool {
        !self.is_custom()
    }

    /// Whether the provider's key goes in `Authorization: Bearer`.
    pub fn bearer(self) -> bool {
        matches!(self, Provider::OpenAi | Provider::Custom(_))
    }

    /// The cell of this provider in a table of [`Provider::SLOTS`].
    pub fn index(self) -> usize {
        match self {
            Provider::Anthropic => 0,
            Provider::Gemini => 1,
            Provider::OpenAi => 2,
            Provider::Custom(n) => Self::ALL.len() + usize::from(n).saturating_sub(1).min(usize::from(MAX_CUSTOM) - 1),
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Provider::Anthropic => "anthropic",
            Provider::Gemini => "gemini",
            Provider::OpenAi => "openai",
            Provider::Custom(n) => CUSTOM_IDS.get(usize::from(n).wrapping_sub(1)).copied().unwrap_or("custom-0"),
        }
    }

    /// OpenCode's provider id of a custom slot (`tt-custom-<n>`); `None` for
    /// a built-in (OpenCode's own `anthropic`/`google`/`openai`).
    pub fn opencode_custom_id(self) -> Option<&'static str> {
        match self {
            Provider::Custom(n) => CUSTOM_OPENCODE_IDS.get(usize::from(n).wrapping_sub(1)).copied(),
            _ => None,
        }
    }

    /// Parses [`Provider::id`]: the three built-ins and `custom-1`..`custom-8`
    /// spelled exactly so.
    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|p| p.id() == id)
            .or_else(|| CUSTOM_IDS.iter().position(|c| *c == id).and_then(|i| Self::custom(i as u8 + 1)))
    }

    /// The built-ins plus every custom slot in settings: what the status
    /// panel and the limits list. Reads `settings.json`.
    pub fn configured() -> Vec<Provider> {
        Self::configured_with(&custom_endpoints())
    }

    /// [`Provider::configured`] over the given endpoints. Pure.
    pub fn configured_with(endpoints: &[crate::schema::settings::CustomEndpoint]) -> Vec<Provider> {
        Self::ALL.into_iter().chain(endpoints.iter().filter_map(|e| Self::custom(e.slot))).collect()
    }

    /// The keychain account under `remote_credentials`' service.
    pub fn account(self) -> String {
        format!("agent-key:{}", self.id())
    }

    /// The keychain account of the workspace an Anthropic key that is not
    /// scoped to one names on every request (`anthropic-workspace-id`),
    /// chosen when the key was saved. Kept and removed with the key.
    pub fn workspace_account(self) -> String {
        format!("agent-key:{}:workspace", self.id())
    }

    /// Every variable that already carries this provider's credential: set by
    /// the user, any of them means nothing is injected for this provider.
    pub fn credential_names(self) -> &'static [&'static str] {
        match self {
            Provider::Anthropic => &["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"],
            Provider::Gemini => &["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
            Provider::OpenAi => &["OPENAI_API_KEY", "CODEX_API_KEY"],
            // A custom endpoint has no credential name of the user's to
            // shadow: its token and base variables are its own (`CUSTOM_TOKEN_ENV`).
            Provider::Custom(_) => &[],
        }
    }
}

/// Claude's bearer credential: sent as `Authorization: Bearer`, used at once,
/// no approval dialog (`ANTHROPIC_API_KEY` raises one, default *No*, even
/// against a custom base URL — both checked with 2.1.288).
pub const ANTHROPIC_TOKEN_ENV: &str = "ANTHROPIC_AUTH_TOKEN";
pub const ANTHROPIC_BASE_ENV: &str = "ANTHROPIC_BASE_URL";
/// Gemini CLI's key variable; `@google/genai` sends it as `x-goog-api-key`.
pub const GEMINI_TOKEN_ENV: &str = "GEMINI_API_KEY";
/// geminicli.com configuration reference: "Overrides the default base URL for
/// Gemini API requests (when using `gemini-api-key` authentication)".
pub const GEMINI_BASE_ENV: &str = "GOOGLE_GEMINI_BASE_URL";
pub const OPENAI_TOKEN_ENV: &str = "OPENAI_API_KEY";
pub const OPENAI_BASE_ENV: &str = "OPENAI_BASE_URL";

/// Every variable a token ends up in: [`inject_env`] sets it directly on
/// Windows, `agent_exec` from its carrier elsewhere (these are
/// `agent_exec::targets`). Never in `tmux_local::SECRET_ENV` — those slots
/// stay set on the user's own tmux server, where a common name would cost
/// their own sessions the variable.
pub const ENV_VARS: &[&str] = &[
    ANTHROPIC_TOKEN_ENV,
    GEMINI_TOKEN_ENV,
    OPENAI_TOKEN_ENV,
    CUSTOM_TOKEN_ENV[0],
    CUSTOM_TOKEN_ENV[1],
    CUSTOM_TOKEN_ENV[2],
    CUSTOM_TOKEN_ENV[3],
    CUSTOM_TOKEN_ENV[4],
    CUSTOM_TOKEN_ENV[5],
    CUSTOM_TOKEN_ENV[6],
    CUSTOM_TOKEN_ENV[7],
];

/// The variable OpenCode's `{env:…}` reference reads a custom slot's proxy
/// token from, per slot (`tt-custom-<n>`'s `apiKey`). Not app-named, unlike
/// its carrier: `agent_exec` maps a carrier to the name after
/// [`crate::services::agent_exec::CARRIER_PREFIX`], as for every built-in.
pub const CUSTOM_TOKEN_ENV: [&str; MAX_CUSTOM as usize] = [
    "CUSTOM_ENDPOINT_KEY_1",
    "CUSTOM_ENDPOINT_KEY_2",
    "CUSTOM_ENDPOINT_KEY_3",
    "CUSTOM_ENDPOINT_KEY_4",
    "CUSTOM_ENDPOINT_KEY_5",
    "CUSTOM_ENDPOINT_KEY_6",
    "CUSTOM_ENDPOINT_KEY_7",
    "CUSTOM_ENDPOINT_KEY_8",
];

/// A custom slot's proxy base URL while the spawn is assembled: OpenCode reads
/// no such variable, so [`route_opencode`] moves it into the inline config's
/// `baseURL` and removes it again.
const CUSTOM_BASE_ENV: [&str; MAX_CUSTOM as usize] = [
    crate::app_env!("CUSTOM_ENDPOINT_BASE_1"),
    crate::app_env!("CUSTOM_ENDPOINT_BASE_2"),
    crate::app_env!("CUSTOM_ENDPOINT_BASE_3"),
    crate::app_env!("CUSTOM_ENDPOINT_BASE_4"),
    crate::app_env!("CUSTOM_ENDPOINT_BASE_5"),
    crate::app_env!("CUSTOM_ENDPOINT_BASE_6"),
    crate::app_env!("CUSTOM_ENDPOINT_BASE_7"),
    crate::app_env!("CUSTOM_ENDPOINT_BASE_8"),
];

/// The carriers of [`CUSTOM_TOKEN_ENV`], slot for slot.
pub const CUSTOM_CARRIER: [&str; MAX_CUSTOM as usize] = [
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_1"),
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_2"),
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_3"),
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_4"),
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_5"),
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_6"),
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_7"),
    crate::app_env!("AGENT_SECRET_CUSTOM_ENDPOINT_KEY_8"),
];

// The carriers of [`ENV_VARS`], index for index: `agent_exec::CARRIER_PREFIX`
// and the variable's name (a test holds them to it). `SECRET` in the name
// keeps `brand::Pair::export_both` from twinning one under the old prefix.
pub const ANTHROPIC_CARRIER: &str = crate::app_env!("AGENT_SECRET_ANTHROPIC_AUTH_TOKEN");
pub const GEMINI_CARRIER: &str = crate::app_env!("AGENT_SECRET_GEMINI_API_KEY");
pub const OPENAI_CARRIER: &str = crate::app_env!("AGENT_SECRET_OPENAI_API_KEY");

/// Every variable [`inject_env`] can set a secret under on Linux and macOS.
/// `tmux_local::SECRET_ENV` lists the same consts (a test holds the two
/// together), so none rides a tmux argv.
pub const CARRIERS: &[&str] = &[
    ANTHROPIC_CARRIER,
    GEMINI_CARRIER,
    OPENAI_CARRIER,
    CUSTOM_CARRIER[0],
    CUSTOM_CARRIER[1],
    CUSTOM_CARRIER[2],
    CUSTOM_CARRIER[3],
    CUSTOM_CARRIER[4],
    CUSTOM_CARRIER[5],
    CUSTOM_CARRIER[6],
    CUSTOM_CARRIER[7],
];

/// Whether a token travels under its carrier: everywhere but Windows.
const CARRY: bool = cfg!(unix);

/// The carrier of `var`, one of [`ENV_VARS`].
fn carrier_of(var: &str) -> &'static str {
    ENV_VARS
        .iter()
        .position(|v| *v == var)
        .map(|i| CARRIERS[i])
        .expect("every injected variable has a carrier")
}

/// How one CLI reaches one provider through the proxy.
#[derive(Debug, Clone, Copy)]
pub struct Route {
    pub provider: Provider,
    /// The variable the CLI sends as its credential: the proxy token goes here.
    pub token_var: &'static str,
    /// The variable that points the CLI at another API base URL: the proxy's.
    pub base_var: &'static str,
}

impl Route {
    /// The names that, set by the user, mean this route is theirs: the
    /// provider's credentials and the CLI's base URL.
    fn user_names(&self) -> impl Iterator<Item = &'static str> {
        self.provider.credential_names().iter().copied().chain(std::iter::once(self.base_var))
    }
}

/// The CLIs (by registry id) that take a key through the proxy. Codex also
/// gets a launch-only custom provider so a stored ChatGPT login cannot win.
const CLI_ROUTES: &[(&str, &[Route])] = &[
    (
        "claude",
        &[Route { provider: Provider::Anthropic, token_var: ANTHROPIC_TOKEN_ENV, base_var: ANTHROPIC_BASE_ENV }],
    ),
    (
        "gemini",
        &[Route { provider: Provider::Gemini, token_var: GEMINI_TOKEN_ENV, base_var: GEMINI_BASE_ENV }],
    ),
    (
        "codex",
        &[Route { provider: Provider::OpenAi, token_var: OPENAI_TOKEN_ENV, base_var: OPENAI_BASE_ENV }],
    ),
    // The same variables as the CLIs above, so a user's own key or base URL
    // for a provider still wins; OpenCode reads the base URLs and tokens off
    // its inline config ([`route_opencode`]), not these names.
    (
        "opencode",
        &[
            Route { provider: Provider::Anthropic, token_var: ANTHROPIC_TOKEN_ENV, base_var: ANTHROPIC_BASE_ENV },
            Route { provider: Provider::Gemini, token_var: GEMINI_TOKEN_ENV, base_var: GEMINI_BASE_ENV },
            Route { provider: Provider::OpenAi, token_var: OPENAI_TOKEN_ENV, base_var: OPENAI_BASE_ENV },
        ],
    ),
];

/// The route of custom slot index `i` (slot `i + 1`): its own token and base
/// variables, from the static arrays.
const fn custom_route(i: usize) -> Route {
    Route { provider: Provider::Custom(i as u8 + 1), token_var: CUSTOM_TOKEN_ENV[i], base_var: CUSTOM_BASE_ENV[i] }
}

/// The routes of the eight custom slots. Only the `opencode` CLI has them, and
/// only the ones whose slot is configured ([`routes_with`]): `CLI_ROUTES`
/// stays the built-ins'.
const CUSTOM_ROUTES: [Route; MAX_CUSTOM as usize] = [
    custom_route(0),
    custom_route(1),
    custom_route(2),
    custom_route(3),
    custom_route(4),
    custom_route(5),
    custom_route(6),
    custom_route(7),
];

/// The routes of CLI `id` with the configured custom slots: `CLI_ROUTES`' for
/// the built-ins, then (OpenCode only) one per endpoint of `endpoints`, by
/// slot. A slot that is not configured is no route, so it never costs a
/// keychain read or a grant. Pure.
fn routes_with(id: &str, endpoints: &[CustomEndpoint]) -> Vec<Route> {
    let mut routes = routes_of(id).to_vec();
    if id == "opencode" {
        routes.extend(CUSTOM_ROUTES.iter().filter(|r| r.provider.slot().is_some_and(|n| endpoints.iter().any(|e| e.slot == n))));
    }
    routes
}

/// The base-URL variable that rides beside token carrier `carrier`, and the
/// provider it points at — for a spawn that has to drop the token again
/// (tmux < 3.2) and must not leave the CLI pointed at a proxy it holds no
/// token for.
pub fn base_of_carrier(carrier: &str) -> Option<(&'static str, Provider)> {
    CLI_ROUTES
        .iter()
        .flat_map(|(_, routes)| routes.iter())
        .chain(CUSTOM_ROUTES.iter())
        .find(|r| carrier_of(r.token_var) == carrier)
        .map(|r| (r.base_var, r.provider))
}

/// Longest key accepted; every provider's is far shorter.
const MAX_KEY_BYTES: usize = 512;

/// The registry id of the CLI `cmd` runs (a bare name, a path, a `.exe`), or
/// `None` for a command the agent registry does not list (`ollama`, a shell).
pub fn cli_of(cmd: &str) -> Option<&'static str> {
    let bin = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd);
    let bin = bin.strip_suffix(".exe").unwrap_or(bin);
    crate::services::agent_registry::agent_id_for_bin(bin)
}

/// Whether the proxy serves CLI `id` (registry id) at all — what an API key,
/// the user's own or a server administrator's, can run (#2389).
pub fn proxies(id: &str) -> bool {
    !routes_of(id).is_empty()
}

/// Every variable that carries a provider credential, by any provider: a
/// value under one of these never rides an argv (`sandbox`'s `docker exec`).
pub fn credential_names() -> impl Iterator<Item = &'static str> {
    Provider::ALL.into_iter().flat_map(|p| p.credential_names().iter().copied())
}

/// The routes of CLI `id`; empty for one not in the table.
fn routes_of(id: &str) -> &'static [Route] {
    CLI_ROUTES
        .iter()
        .find(|(cli, _)| *cli == id)
        .map(|(_, routes)| *routes)
        .unwrap_or(&[])
}

/// Whether a spawn is a local-model tab: one Tabtivity pointed at Ollama. Those
/// can run the real `vibe` (its own `VIBE_HOME`) or `opencode` binary, so the
/// command alone does not say it; the tab's host-bound marker, the model label
/// the frontend sets on every such tab, or Vibe's model alias do. A tab on
/// another local runtime (`PtyOptions::local_runtime`) is one too: it gets no
/// key, and its OpenCode provider is the runtime's.
pub fn is_local_model(opts: &crate::terminal::PtyOptions) -> bool {
    opts.local_runtime.is_some()
        || opts.host_bound_uid.is_some()
        || opts.env.contains_key(crate::app_env!("LOCAL_MODEL"))
        || opts.env.contains_key("VIBE_ACTIVE_MODEL")
}

/// A plausible key: non-empty, no whitespace or control characters, bounded.
/// Not a format check — providers change their shapes.
pub fn key_shape_ok(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= MAX_KEY_BYTES
        && !key.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Whether `id` looks like an Anthropic workspace id (`wrkspc_` and an
/// alphanumeric tail): the only thing ever sent as `anthropic-workspace-id`.
pub fn workspace_shape_ok(id: &str) -> bool {
    id.strip_prefix("wrkspc_")
        .is_some_and(|tail| !tail.is_empty() && tail.len() <= 64 && tail.chars().all(|c| c.is_ascii_alphanumeric()))
}

/// Store (`Some`) or remove (`None`) `provider`'s key, with the workspace it
/// names on every request (`Some` only for a key that is not scoped to one;
/// a stored workspace without one is removed). A locked or missing keyring
/// refuses with `remote_credentials`' own message; there is no file
/// fallback.
pub fn set_key(provider: Provider, key: Option<&str>, workspace: Option<&str>) -> Result<(), String> {
    if let Some(key) = key {
        if !key_shape_ok(key) {
            return Err("not a usable API key (empty, too long, or contains spaces)".into());
        }
    }
    if workspace.is_some_and(|w| !workspace_shape_ok(w)) {
        return Err("not a workspace id (it starts with wrkspc_)".into());
    }
    let custom = provider.is_custom();
    if custom {
        // A key only goes beside an endpoint the user added (`add_custom`),
        // never under a slot nothing names.
        if workspace.is_some() {
            return Err("a custom endpoint's key names no workspace".into());
        }
        if key.is_some() && provider.slot().and_then(custom_endpoint).is_none() {
            return Err("this custom endpoint does not exist: add it first".into());
        }
    }
    let saved = crate::services::remote_credentials::set(&provider.account(), key).and_then(|()| {
        if custom {
            return Ok(());
        }
        crate::services::remote_credentials::set(&provider.workspace_account(), workspace.filter(|_| key.is_some()))
    });
    // Saved or not, the proxy reads the keychain again at its next use: a
    // removed key stops running keyed tabs at their next request.
    crate::services::api_proxy::forget_key(provider);
    if !custom {
        // What OpenCode's picker hides was the old key's: list the new one's.
        crate::services::opencode_models::forget(provider);
        if saved.is_ok() && key.is_some() {
            crate::services::opencode_models::refresh(vec![provider]);
        }
    }
    saved
}

/// Whether a key is stored for `provider`. Reads "no" while the keyring is
/// locked; ask [`status`]'s `readable` before taking that as a fact.
pub fn has_key(provider: Provider) -> bool {
    get_key(provider).is_some()
}

/// The stored key, bounded at 4 s and never prompting (`remote_credentials::get`).
pub fn get_key(provider: Provider) -> Option<String> {
    crate::services::remote_credentials::get(&provider.account()).filter(|k| key_shape_ok(k))
}

/// The workspace stored beside `provider`'s key ([`set_key`]), if any.
pub fn get_workspace(provider: Provider) -> Option<String> {
    if provider != Provider::Anthropic {
        return None;
    }
    crate::services::remote_credentials::get(&provider.workspace_account()).filter(|w| workspace_shape_ok(w))
}

fn settings() -> crate::schema::Settings {
    crate::storage::read_json(&crate::storage::settings_path()).unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Custom endpoints (`docs/opencode_api_keys_plan.md`, Phase 1)

use crate::schema::settings::CustomEndpoint;

/// Longest base URL accepted.
const MAX_BASE_URL_BYTES: usize = 512;
/// Longest endpoint label accepted, in characters.
const MAX_LABEL_CHARS: usize = 48;
/// Model ids kept from an endpoint's listing, and the longest one (bytes).
pub const MAX_LISTED_MODELS: usize = 200;
pub const MAX_MODEL_ID_BYTES: usize = 128;

/// A custom endpoint's base URL as it is saved and again at every use:
/// `https://host[:port][/path]`, or `http://` only to `127.0.0.1`,
/// `localhost` or `[::1]`. No user info, query or fragment; every path
/// segment plain (`[A-Za-z0-9._~-]`, no empty, `.` or `..` one). Returns the
/// URL rebuilt from its parts with a trailing `/` trimmed
/// (`https://llm.example.org/v1`). Pure.
pub fn validate_base_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > MAX_BASE_URL_BYTES || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("not a usable address (it must be a single https:// URL)".into());
    }
    // As typed, before the URL parser tidies it: no backslash (read as a
    // slash), no percent-escape, no `.` or `..` segment (resolved away).
    if raw.contains(['\\', '%']) {
        return Err("the address must not contain \\ or % escapes".into());
    }
    // `https:host`, `https:///host` and the like are read by the parser as
    // something else than they say: only `scheme://host…` is an address.
    let Some((_, after_scheme)) = raw.split_once("://").filter(|(_, rest)| !rest.starts_with('/')) else {
        return Err("not a usable address (it must look like https://host/v1)".into());
    };
    let typed_path = after_scheme.find('/').map_or("", |i| &after_scheme[i..]);
    if typed_path.split('/').any(|segment| segment == "." || segment == "..") {
        return Err("the address path must not contain . or .. segments".into());
    }
    let url =url::Url::parse(raw).map_err(|_| "not a usable address (it must look like https://host/v1)".to_string())?;
    let secure = match url.scheme() {
        "https" => true,
        "http" => false,
        _ => return Err("the address must start with https:// (http:// only for this computer: 127.0.0.1, localhost or [::1])".into()),
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Err("the address must not contain a user name or password: the API key is entered apart".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("the address must not contain a query (?…) or a fragment (#…)".into());
    }
    let Some(host) = url.host() else {
        return Err("the address names no host".into());
    };
    let loopback = match &host {
        url::Host::Domain(d) => *d == "localhost",
        url::Host::Ipv4(ip) => *ip == std::net::Ipv4Addr::LOCALHOST,
        url::Host::Ipv6(ip) => *ip == std::net::Ipv6Addr::LOCALHOST,
    };
    if !secure && !loopback {
        return Err("http:// is only allowed for this computer (127.0.0.1, localhost or [::1]): use https://".into());
    }
    let path = url.path();
    let path = path.strip_suffix('/').unwrap_or(path);
    if !path.is_empty() {
        let plain = |s: &str| {
            !s.is_empty() && s != "." && s != ".." && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'~'))
        };
        if !path[1..].split('/').all(plain) {
            return Err("the address path may hold only letters, digits and . _ - ~ between slashes".into());
        }
    }
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    Ok(format!("{}://{}{port}{path}", url.scheme(), url.host_str().unwrap_or_default()))
}

/// The host (and port) of a validated base URL, for showing.
pub fn base_url_host(base_url: &str) -> String {
    url::Url::parse(base_url)
        .ok()
        .map(|u| match (u.host_str(), u.port()) {
            (Some(h), Some(p)) => format!("{h}:{p}"),
            (Some(h), None) => h.to_string(),
            _ => String::new(),
        })
        .unwrap_or_default()
}

/// An endpoint label: trimmed, 1 to [`MAX_LABEL_CHARS`] characters, no
/// control characters.
fn clean_label(raw: &str) -> Result<String, String> {
    let label = raw.trim();
    if label.is_empty() || label.chars().count() > MAX_LABEL_CHARS || label.chars().any(char::is_control) {
        return Err(format!("the name must be 1 to {MAX_LABEL_CHARS} characters, no control characters"));
    }
    Ok(label.to_string())
}

/// Model ids fit to keep from an endpoint's listing: at most
/// [`MAX_LISTED_MODELS`], each 1 to [`MAX_MODEL_ID_BYTES`] bytes of plain
/// characters (`[A-Za-z0-9._:/@+-]`), no duplicates, in the listing's order.
/// A listing is the endpoint's word, never trusted: an id with anything else
/// in it is dropped. Pure.
pub fn clean_model_ids(listed: impl IntoIterator<Item = String>) -> Vec<String> {
    let plain = |id: &str| {
        !id.is_empty()
            && id.len() <= MAX_MODEL_ID_BYTES
            && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'/' | b'@' | b'+' | b'-'))
    };
    let mut seen = std::collections::HashSet::new();
    listed.into_iter().filter(|id| plain(id) && seen.insert(id.clone())).take(MAX_LISTED_MODELS).collect()
}

/// The custom endpoints of `settings`: slots in range, the first of any slot
/// listed twice, by slot. Pure.
pub fn custom_endpoints_in(settings: &crate::schema::Settings) -> Vec<CustomEndpoint> {
    let mut out: Vec<CustomEndpoint> = Vec::new();
    for endpoint in settings.agent_api_custom_endpoints.iter().flatten() {
        if Provider::custom(endpoint.slot).is_some() && !out.iter().any(|e| e.slot == endpoint.slot) {
            out.push(endpoint.clone());
        }
    }
    out.sort_by_key(|e| e.slot);
    out
}

type SettingsStamp = Option<(std::time::SystemTime, u64)>;
type CachedEndpoints = (SettingsStamp, std::time::Instant, Vec<CustomEndpoint>);

static ENDPOINTS: std::sync::Mutex<Option<CachedEndpoints>> = std::sync::Mutex::new(None);

/// A cached read of the endpoints is trusted this long even when the
/// settings file's stamp did not change (as `api_usage::limit_for`).
const ENDPOINTS_FRESH: std::time::Duration = std::time::Duration::from_secs(10);

/// The custom endpoints in `settings.json`, re-read when the file's
/// modification time or size changed, [`ENDPOINTS_FRESH`] after the last
/// read, or after [`forget_endpoints`] — the proxy asks per request, so this
/// costs one `stat` while nothing changed. None on a hosted server, which
/// has no custom endpoints in this phase.
pub fn custom_endpoints() -> Vec<CustomEndpoint> {
    use app_core::sync::LockExt;
    if crate::services::server::is_server() {
        return Vec::new();
    }
    let path = crate::storage::settings_path();
    let stamp: SettingsStamp = std::fs::metadata(&path).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
    let mut cache = ENDPOINTS.lock_ok();
    let fresh = matches!(&*cache, Some((s, read, _)) if stamp.is_some() && *s == stamp && read.elapsed() < ENDPOINTS_FRESH);
    if !fresh {
        *cache = Some((stamp, std::time::Instant::now(), custom_endpoints_in(&settings())));
    }
    cache.as_ref().map(|(_, _, list)| list.clone()).unwrap_or_default()
}

/// The settings changed under us (an add, a removal, a refresh): read again.
fn forget_endpoints() {
    use app_core::sync::LockExt;
    *ENDPOINTS.lock_ok() = None;
}

/// Custom slot `slot`, if one is configured.
pub fn custom_endpoint(slot: u8) -> Option<CustomEndpoint> {
    custom_endpoints().into_iter().find(|e| e.slot == slot)
}

/// Where requests for custom slot `slot` go: its base URL, validated again
/// (decision 3: at save and at every use). `None` when the slot is gone or
/// its saved URL no longer validates — a settings file edited by hand.
pub fn custom_base(slot: u8) -> Option<String> {
    custom_endpoint(slot).and_then(|e| validate_base_url(&e.base_url).ok())
}

/// A custom endpoint to add, validated (nothing checked with the network,
/// nothing saved).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomDraft {
    pub label: String,
    /// [`validate_base_url`]'s answer.
    pub base_url: String,
    /// The monthly limit in billed tokens, valid.
    pub limit_tokens: u64,
}

/// Validate what the "Add endpoint" form holds, but for the key.
pub fn custom_draft(label: &str, base_url: &str, limit_tokens: u64) -> Result<CustomDraft, String> {
    if !crate::services::api_usage::valid_limit(limit_tokens) {
        return Err("set a monthly token limit for this endpoint before saving its key".into());
    }
    Ok(CustomDraft { label: clean_label(label)?, base_url: validate_base_url(base_url)?, limit_tokens })
}

/// The custom slots whose ledger entry holds use this month: a removed slot
/// among them is not handed out again until the month turns, so its use never
/// lands on another endpoint's row. Pure.
pub fn ledger_slots(ledger: &crate::services::api_usage::Ledger) -> std::collections::BTreeSet<u8> {
    (1..=MAX_CUSTOM)
        .filter(|n| {
            ledger
                .providers
                .get(CUSTOM_IDS[usize::from(*n) - 1])
                .is_some_and(|u| u.billed > 0 || !u.models.is_empty())
        })
        .collect()
}

/// The lowest slot neither configured nor held by the ledger. Pure.
fn free_slot(endpoints: &[CustomEndpoint], held: &std::collections::BTreeSet<u8>) -> Option<u8> {
    (1..=MAX_CUSTOM).find(|n| !held.contains(n) && !endpoints.iter().any(|e| e.slot == *n))
}

/// Add `draft` under the lowest free slot — chosen, with its limit, inside
/// one settings write under the settings file's lock, so two adds never take
/// one slot. `held` is [`ledger_slots`].
fn add_custom_at(
    path: &std::path::Path,
    draft: &CustomDraft,
    models: Vec<String>,
    held: &std::collections::BTreeSet<u8>,
) -> Result<CustomEndpoint, String> {
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let existing = custom_endpoints_in(settings);
        let Some(slot) = free_slot(&existing, held) else {
            return Err(format!("at most {MAX_CUSTOM} custom endpoints: remove one first"));
        };
        let endpoint = CustomEndpoint {
            slot,
            label: draft.label.clone(),
            base_url: draft.base_url.clone(),
            models: clean_model_ids(models),
        };
        settings.agent_api_custom_endpoints.get_or_insert_with(Vec::new).push(endpoint.clone());
        settings
            .agent_api_token_limits
            .get_or_insert_with(Default::default)
            .insert(Provider::Custom(slot).id().to_string(), draft.limit_tokens);
        settings.rev += 1;
        Ok(endpoint)
    })
}

/// Take slot `slot` and its limit out of the settings. Whether it was there.
fn remove_custom_at(path: &std::path::Path, slot: u8) -> Result<bool, String> {
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let before = settings.agent_api_custom_endpoints.as_ref().map_or(0, Vec::len);
        if let Some(list) = settings.agent_api_custom_endpoints.as_mut() {
            list.retain(|e| e.slot != slot);
            if list.is_empty() {
                settings.agent_api_custom_endpoints = None;
            }
        }
        let had_limit = Provider::custom(slot)
            .and_then(|p| settings.agent_api_token_limits.as_mut().and_then(|l| l.remove(p.id())))
            .is_some();
        let removed = settings.agent_api_custom_endpoints.as_ref().map_or(0, Vec::len) < before;
        if removed || had_limit {
            settings.rev += 1;
        }
        Ok(removed)
    })
}

/// Replace slot `slot`'s model list.
fn set_custom_models_at(path: &std::path::Path, slot: u8, models: Vec<String>) -> Result<CustomEndpoint, String> {
    crate::storage::patch_json(path, crate::schema::Settings::default(), |settings| {
        let endpoint = settings
            .agent_api_custom_endpoints
            .iter_mut()
            .flatten()
            .find(|e| e.slot == slot)
            .ok_or_else(|| "this custom endpoint does not exist".to_string())?;
        endpoint.models = clean_model_ids(models);
        let saved = endpoint.clone();
        settings.rev += 1;
        Ok(saved)
    })
}

fn refuse_on_server() -> Result<(), String> {
    if crate::services::server::is_server() {
        return Err("custom endpoints are not available on a hosted server".into());
    }
    Ok(())
}

/// Add a custom endpoint: validate the form, check `key` against the
/// endpoint's `GET <base>/models` (a refused key saves nothing,
/// `api_proxy::custom_check`), then save the endpoint, its limit and the key
/// under the lowest free slot. Returns the saved endpoint — its `models` may
/// be empty (an endpoint with no listing; the UI warns). The key goes to the
/// keychain only; if that fails the endpoint is taken out of the settings
/// again.
pub async fn add_custom(label: String, base_url: String, key: String, limit_tokens: u64) -> Result<CustomEndpoint, String> {
    refuse_on_server()?;
    let draft = custom_draft(&label, &base_url, limit_tokens)?;
    let key = key.trim().to_string();
    if !key_shape_ok(&key) {
        return Err("not a usable API key (empty, too long, or contains spaces)".into());
    }
    let models = crate::services::api_proxy::custom_check(&draft.base_url, &key).await?;
    app_core::rt::try_blocking("agent", move || add_custom_blocking(&draft, &key, models)).await
}

fn add_custom_blocking(draft: &CustomDraft, key: &str, models: Vec<String>) -> Result<CustomEndpoint, String> {
    let held = ledger_slots(&crate::services::api_usage::book().snapshot(chrono::Utc::now()));
    let path = crate::storage::settings_path();
    let endpoint = add_custom_at(&path, draft, models, &held);
    forget_endpoints();
    let endpoint = endpoint?;
    let provider = Provider::Custom(endpoint.slot);
    // A slot that is new here has no grants: one a hand edit of the settings
    // took out from under a running tab would still hold a token for it.
    crate::services::api_proxy::revoke_provider(provider);
    if let Err(e) = set_key(provider, Some(key), None) {
        // No half-added endpoint: without its key it could never run.
        let _ = remove_custom_at(&path, endpoint.slot);
        forget_endpoints();
        crate::services::api_proxy::revoke_provider(provider);
        return Err(e);
    }
    Ok(endpoint)
}

/// Remove custom slot `slot`: its key from the keychain first (a locked
/// keyring refuses, with its own message, and nothing changes), then the
/// endpoint and its limit from the settings. Its ledger entry stays for the
/// rest of the month. Every proxy token the slot ever got is revoked at once:
/// a tab that started before must never send to an endpoint added under the
/// same number later.
pub fn remove_custom(slot: u8) -> Result<(), String> {
    refuse_on_server()?;
    remove_custom_in(&crate::storage::settings_path(), slot, |provider| set_key(provider, None, None))
}

/// [`remove_custom`] over a settings file, with the way the key is cleared
/// given: the keychain in production.
fn remove_custom_in(
    path: &std::path::Path,
    slot: u8,
    clear_key: impl FnOnce(Provider) -> Result<(), String>,
) -> Result<(), String> {
    let provider = Provider::custom(slot).ok_or_else(|| "unknown custom endpoint".to_string())?;
    clear_key(provider)?;
    // Right after the key goes, not after the write: the slot has no key to
    // send with from here on, and its grants must not outlive that.
    crate::services::api_proxy::revoke_provider(provider);
    let result = remove_custom_at(path, slot).map(|_| ());
    forget_endpoints();
    result
}

/// Fetch slot `slot`'s model listing again with its stored key and keep it.
/// A refused key or an unreachable endpoint changes nothing.
pub async fn refresh_custom(slot: u8) -> Result<CustomEndpoint, String> {
    refuse_on_server()?;
    let (endpoint, key) = app_core::rt::try_blocking("agent", move || {
        let provider = Provider::custom(slot).ok_or_else(|| "unknown custom endpoint".to_string())?;
        let endpoint = custom_endpoint(slot).ok_or_else(|| "this custom endpoint does not exist".to_string())?;
        let key = get_key(provider).ok_or_else(|| "no API key is saved for this endpoint (or the key store is locked)".to_string())?;
        Ok((endpoint, key))
    })
    .await?;
    let base = validate_base_url(&endpoint.base_url)?;
    let models = crate::services::api_proxy::custom_check(&base, &key).await?;
    app_core::rt::try_blocking("agent", move || {
        let saved = set_custom_models_at(&crate::storage::settings_path(), slot, models);
        forget_endpoints();
        saved
    })
    .await
}

/// The CLIs the user switched on, from `settings.json` — readable in the
/// `--agent-shim` process too, which has no app state.
pub fn enabled_clis() -> Vec<String> {
    settings().agent_api_key_clis.unwrap_or_default()
}

/// `enabled` (the switched-on CLIs) as one spawn of `cmd` sees it: the tab's
/// own pick (`PtyOptions::api_key`, the ＋ menu's API section or a plain row)
/// puts its CLI in or takes it out; `None` leaves the switch to decide.
fn with_pick(mut enabled: Vec<String>, cmd: &str, pick: Option<bool>) -> Vec<String> {
    if let (Some(id), Some(on)) = (cli_of(cmd), pick) {
        enabled.retain(|c| c != id);
        if on {
            enabled.push(id.to_string());
        }
    }
    enabled
}

/// The custom endpoints a spawn may route to: those of `settings`, none on a
/// hosted server (as [`custom_endpoints`]).
fn spawn_endpoints(settings: &crate::schema::Settings) -> Vec<CustomEndpoint> {
    if crate::services::server::is_server() {
        Vec::new()
    } else {
        custom_endpoints_in(settings)
    }
}

/// Whether CLI `cmd` is in the table and takes the key on this spawn: the
/// tab's `pick` when it made one, else switched on. Settings only, no
/// keychain.
pub fn applies_to(cmd: &str, pick: Option<bool>, settings: &crate::schema::Settings) -> bool {
    cli_of(cmd).is_some_and(|id| {
        !routes_of(id).is_empty()
            && with_pick(settings.agent_api_key_clis.clone().unwrap_or_default(), cmd, pick)
                .iter()
                .any(|c| c == id)
    })
}

/// Whether a local session of `cmd` would start on the proxy: picked or
/// switched on ([`applies_to`]), the proxy running in this process, and one of
/// its providers keyed. Reads the keychain (once, then `api_proxy`'s cache)
/// only when it applies.
pub fn keyed(cmd: &str, pick: Option<bool>, settings: &crate::schema::Settings) -> bool {
    applies_to(cmd, pick, settings)
        && crate::services::api_proxy::running()
        && cli_of(cmd).is_some_and(|id| {
            // A custom slot counts as one of OpenCode's keys.
            routes_with(id, &spawn_endpoints(settings))
                .iter()
                .any(|r| crate::services::api_proxy::key_for(r.provider).is_some())
        })
}

/// Whether one of the route's user names is set, non-empty, in the spawn's
/// environment or (`ambient`) Tabtivity's own.
fn user_set(route: &Route, env: &HashMap<String, String>, ambient: &impl Fn(&str) -> bool) -> bool {
    route
        .user_names()
        .any(|k| env.get(k).is_some_and(|v| !v.is_empty()) || ambient(k))
}

/// Where a spawn's grants are bound (`api_proxy::Grant`).
#[derive(Debug, Clone, Copy)]
pub struct Binding<'a> {
    /// The PTY id.
    pub tab: &'a str,
    /// The agent home's scope.
    pub scope: &'a str,
    /// The local tmux session the agent will run in, if any.
    pub tmux: Option<&'a str>,
}

/// The pure core of [`inject_env`]. Nothing for a local-model tab, a CLI
/// subcommand, or a CLI neither in `enabled` nor on a server administrator's
/// key (`admin`, the CLI id `server::agent_keys::admin_for_spawn` passed);
/// otherwise each of the CLI's routes the user did not set gets
/// `grant(provider)` — a proxy token and base URL — when that has one: the
/// token under its carrier with `carry`, else under the CLI's own name, the
/// base URL under the CLI's variable. Returns the names it set. OpenCode's
/// routes also include one per custom slot of `endpoints` ([`routes_with`]).
#[allow(clippy::too_many_arguments)]
pub(crate) fn inject_env_at(
    cmd: &str,
    subcommand: bool,
    local_model: bool,
    enabled: &[String],
    admin: Option<&'static str>,
    env: &mut HashMap<String, String>,
    carry: bool,
    ambient: impl Fn(&str) -> bool,
    mut grant: impl FnMut(Provider) -> Option<(String, String)>,
    endpoints: &[CustomEndpoint],
) -> Vec<&'static str> {
    if local_model || subcommand {
        return Vec::new();
    }
    let Some(id) = cli_of(cmd) else {
        return Vec::new();
    };
    if admin != Some(id) && !enabled.iter().any(|c| c == id) {
        return Vec::new();
    }
    let mut set = Vec::new();
    for route in &routes_with(id, endpoints) {
        if user_set(route, env, &ambient) {
            continue;
        }
        if let Some((token, base)) = grant(route.provider) {
            let name = if carry { carrier_of(route.token_var) } else { route.token_var };
            env.insert(name.to_string(), token);
            env.insert(route.base_var.to_string(), base);
            set.push(name);
            set.push(route.base_var);
        }
    }
    set
}

/// [`inject_env_at`] for the built-in providers only: no custom slot is
/// configured. The built-ins' tests use it.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn inject_env_with(
    cmd: &str,
    subcommand: bool,
    local_model: bool,
    enabled: &[String],
    admin: Option<&'static str>,
    env: &mut HashMap<String, String>,
    carry: bool,
    ambient: impl Fn(&str) -> bool,
    grant: impl FnMut(Provider) -> Option<(String, String)>,
) -> Vec<&'static str> {
    inject_env_at(cmd, subcommand, local_model, enabled, admin, env, carry, ambient, grant, &[])
}

/// Point a local agent session of `cmd` at the proxy for its keyed providers.
/// `subcommand` is `agent_fence::runs_subcommand` of the CLI's own argv, taken
/// before a fence rewrites it. `pick` is the tab's own login-or-key choice
/// ([`with_pick`]). `admin` is the CLI a hosted server's user runs
/// on the administrator's key (`server::agent_keys::admin_for_spawn`, which
/// checked the offer): its grants forward with that key, whatever the
/// own-key switches say. Settings first, so a spawn of a CLI nobody switched
/// on never touches the keyring; nothing at all where the proxy is not running
/// (the `--agent-shim` process).
pub fn inject_env(
    cmd: &str,
    subcommand: bool,
    local_model: bool,
    pick: Option<bool>,
    admin: Option<&'static str>,
    binding: Binding<'_>,
    env: &mut HashMap<String, String>,
) -> Vec<&'static str> {
    if local_model
        || subcommand
        || !crate::services::api_proxy::running()
        || cli_of(cmd).is_none_or(|id| routes_of(id).is_empty())
    {
        return Vec::new();
    }
    // Nothing is logged: in the `--agent-shim` process stderr is the user's
    // own terminal, and a token is a secret too.
    let settings = settings();
    inject_env_at(
        cmd,
        subcommand,
        local_model,
        &with_pick(settings.agent_api_key_clis.clone().unwrap_or_default(), cmd, pick),
        admin,
        env,
        CARRY,
        |k| std::env::var_os(k).is_some_and(|v| !v.is_empty()),
        |provider| crate::services::api_proxy::issue(provider, admin, binding.scope, binding.tab, binding.tmux),
        &spawn_endpoints(&settings),
    )
}

/// A launch-only provider selects API authentication even when Codex has a
/// saved ChatGPT login. Only the public URL and variable name ride argv;
/// the token stays in the environment and no Codex config/auth file changes.
pub(crate) fn codex_proxy_args(base: &str) -> Vec<String> {
    let settings = [
        "model_provider=\"api_key\"".to_string(),
        "model_providers.api_key.name=\"OpenAI\"".to_string(),
        format!("model_providers.api_key.base_url={}", serde_json::to_string(&format!("{base}/v1")).expect("URL string")),
        format!("model_providers.api_key.env_key=\"{OPENAI_TOKEN_ENV}\""),
        "model_providers.api_key.wire_api=\"responses\"".to_string(),
        "model_providers.api_key.requires_openai_auth=false".to_string(),
        // The proxy relays HTTP SSE and meters each response, never upgrades.
        "model_providers.api_key.supports_websockets=false".to_string(),
    ];
    settings.into_iter().flat_map(|s| ["-c".to_string(), s]).collect()
}

/// Must run while opts still names the CLI, before a fence copies its argv.
pub fn inject_launch(opts: &mut crate::terminal::PtyOptions, admin: Option<&'static str>, binding: Binding<'_>) {
    let subcommand = keyless_subcommand(&opts.cmd, &opts.args);
    let local_model = is_local_model(opts);
    let injected = inject_env(&opts.cmd, subcommand, local_model, opts.api_key, admin, binding, &mut opts.env);
    match cli_of(&opts.cmd) {
        Some("codex") if injected.contains(&OPENAI_BASE_ENV) => {
            // Put global overrides before `resume`/`fork` and their positional id.
            let mut args = codex_proxy_args(&opts.env[OPENAI_BASE_ENV]);
            args.append(&mut opts.args);
            opts.args = args;
        }
        Some("opencode") if !injected.is_empty() => {
            let ambient = std::env::var(OPENCODE_INLINE_ENV).ok();
            let endpoints = spawn_endpoints(&settings());
            // The cached listings are the user's own keys': an administrator's
            // key hides nothing. A custom slot has no catalog to hide from
            // (`routes_of` lists the built-ins only).
            let picker = match admin {
                None => {
                    let keyed: Vec<Provider> =
                        routes_of("opencode").iter().filter(|r| injected.contains(&r.base_var)).map(|r| r.provider).collect();
                    Picker {
                        hidden: crate::services::opencode_models::hidden_for(&keyed),
                        extra: crate::services::opencode_models::extra_for(&keyed),
                    }
                }
                Some(_) => Picker::default(),
            };
            route_opencode_with(&mut opts.env, &injected, ambient.as_deref(), &picker, &endpoints);
        }
        _ => {}
    }
}

/// OpenCode's inline config, deep-merged over its config files.
pub const OPENCODE_INLINE_ENV: &str = "OPENCODE_CONFIG_CONTENT";

/// OpenCode's id for `provider`, and the path its SDK expects at the end of
/// the base URL (checked against OpenCode 1.19: `/v1/messages`,
/// `/v1beta/models/…:streamGenerateContent`, `/v1/responses`).
fn opencode_provider(provider: Provider) -> (&'static str, &'static str) {
    match provider {
        Provider::Anthropic => ("anthropic", "/v1"),
        Provider::Gemini => ("google", "/v1beta"),
        Provider::OpenAi => ("openai", "/v1"),
        // A custom slot's block (`tt-custom-<n>`, the proxy base as `baseURL`
        // with no path suffix: the proxy's paths start at `/chat/completions`)
        // is built by [`custom_block`].
        Provider::Custom(_) => (provider.opencode_custom_id().unwrap_or("tt-custom-0"), ""),
    }
}

/// `existing` (an inline config, or none) with each of `keyed` — a provider,
/// the variable holding its token and the proxy base URL — pointed at the
/// proxy: `baseURL`, and the key field naming the variable (`{env:<var>}`),
/// so the token itself never enters the config (which rides a tmux argv).
/// Over a stored OpenCode login too: the inline config outranks `auth.json`,
/// key or OAuth (OpenCode 1.19.3 and 2.1.3).
/// A provider whose block in `existing` already names a base URL or key keeps
/// it — OpenCode 2's own `providers` block too — and every one does when
/// `existing` is not a JSON object. A routed provider's catalog models its
/// key cannot call (`picker`) are hidden as well ([`hide_in_picker`]).
/// A custom slot of `keyed` becomes the block `provider["tt-custom-<n>"]`
/// ([`custom_block`], from its entry in `endpoints`); a config that already
/// has a block of that name (either shape), or no entry for the slot, leaves
/// it out.
/// Returns the config when something was added, and the providers left out.
/// Pure.
fn opencode_inline_with(
    existing: Option<&str>,
    keyed: &[(Provider, &str, String)],
    picker: &Picker,
    endpoints: &[CustomEndpoint],
) -> (Option<String>, Vec<Provider>) {
    let all = || keyed.iter().map(|(p, _, _)| *p).collect();
    let mut config = match existing.map(serde_json::from_str::<serde_json::Value>) {
        None => serde_json::json!({}),
        Some(Ok(v)) if v.is_object() => v,
        Some(_) => return (None, all()),
    };
    let native_claimed = |config: &serde_json::Value, name: &str| {
        let settings = &config["providers"][name]["settings"];
        settings.get("baseURL").is_some() || settings.get("apiKey").is_some()
    };
    let mut left_out = Vec::new();
    for (provider, token_var, base) in keyed {
        let (name, path) = opencode_provider(*provider);
        if let Provider::Custom(slot) = provider {
            let taken = config["provider"].get(name).is_some() || config["providers"].get(name).is_some();
            let Some(endpoint) = endpoints.iter().find(|e| e.slot == *slot).filter(|_| !taken) else {
                left_out.push(*provider);
                continue;
            };
            let Some(providers) = config
                .as_object_mut()
                .map(|root| root.entry("provider").or_insert_with(|| serde_json::json!({})))
                .and_then(serde_json::Value::as_object_mut)
            else {
                return (None, all());
            };
            providers.insert(name.to_string(), custom_block(endpoint, token_var, base));
            continue;
        }
        if native_claimed(&config, name) {
            left_out.push(*provider);
            continue;
        }
        let Some(providers) = config
            .as_object_mut()
            .map(|root| root.entry("provider").or_insert_with(|| serde_json::json!({})))
            .and_then(serde_json::Value::as_object_mut)
        else {
            return (None, all());
        };
        let options = providers
            .entry(name)
            .or_insert_with(|| serde_json::json!({}))
            .as_object_mut()
            .map(|block| block.entry("options").or_insert_with(|| serde_json::json!({})))
            .and_then(serde_json::Value::as_object_mut);
        let Some(options) = options.filter(|o| !o.contains_key("baseURL") && !o.contains_key("apiKey")) else {
            left_out.push(*provider);
            continue;
        };
        let settings = serde_json::json!({ "baseURL": format!("{base}{path}"), "apiKey": format!("{{env:{token_var}}}") });
        options.extend(settings.as_object().cloned().unwrap_or_default());
        let hidden = picker.hidden.get(provider).map(Vec::as_slice).unwrap_or_default();
        let extra = picker.extra.get(provider).map(Vec::as_slice).unwrap_or_default();
        // OpenCode 2's own block for the provider outranks the legacy one,
        // so one the user's config has must carry the route too.
        if !hidden.is_empty() || !extra.is_empty() || config["providers"][name].is_object() {
            hide_in_picker(&mut config, name, &settings, hidden, extra);
        }
    }
    let added = left_out.len() < keyed.len();
    if added {
        only_keyed_providers(&mut config, keyed);
    }
    (added.then(|| config.to_string()), left_out)
}

/// OpenCode's block for custom endpoint `endpoint`: an OpenAI-compatible
/// provider (`@ai-sdk/openai-compatible`) at the proxy's `base`, the key
/// named by `{env:<token_var>}` — never the token — and `includeUsage`, which
/// puts `stream_options.include_usage` on every streamed request (the proxy
/// refuses one without it, its `NoUsage` refusal).
/// Its models are the saved listing, each under its exact id. Checked with
/// OpenCode 2.4.2: the legacy `provider` block is all OpenCode 2 needs, there
/// is no `providers` twin to add.
fn custom_block(endpoint: &CustomEndpoint, token_var: &str, base: &str) -> serde_json::Value {
    let models: serde_json::Map<String, serde_json::Value> =
        endpoint.models.iter().map(|id| (id.clone(), serde_json::json!({ "name": id }))).collect();
    serde_json::json!({
        "npm": "@ai-sdk/openai-compatible",
        "name": endpoint.label,
        "options": { "baseURL": base, "apiKey": format!("{{env:{token_var}}}"), "includeUsage": true },
        "models": models,
    })
}

/// A keyed tab runs on the key, never on OpenCode's own logins: without this
/// it reopens its last model, and a Copilot, ChatGPT or Zen one bills that
/// login instead. `enabled_providers` (OpenCode 2.4.1 turns it into a
/// deny-all `provider.use` policy) names the keyed providers — a user-routed
/// one too, it is still theirs — and Tabtivity's local Ollama block when the
/// config has one. It replaces a list the user set: theirs could reopen one.
fn only_keyed_providers(config: &mut serde_json::Value, keyed: &[(Provider, &str, String)]) {
    let mut allowed: Vec<&str> = keyed.iter().map(|(p, _, _)| opencode_provider(*p).0).collect();
    if config["provider"].get("ollama").is_some() || config["providers"].get("ollama").is_some() {
        allowed.push("ollama");
    }
    if let Some(root) = config.as_object_mut() {
        root.insert("enabled_providers".into(), serde_json::json!(allowed));
    }
}

/// What a keyed OpenCode spawn hides from its model picker
/// (`opencode_models`): by provider, the catalog models its key cannot call.
#[derive(Debug, Default)]
pub(crate) struct Picker {
    pub hidden: HashMap<Provider, Vec<String>>,
    /// By provider, the models its key can call that the catalog lacks
    /// (`opencode_models::extra`): offered under their exact id.
    pub extra: HashMap<Provider, Vec<String>>,
}

/// Hide `hidden` of provider `name` from OpenCode's model list and offer
/// `extra` — models the key calls that the catalog lacks — under their exact
/// id: `providers.<name>.models.<id>.disabled` — in OpenCode 2's own
/// `providers` block,
/// which outranks the legacy one for that provider, so it carries the same
/// `settings` (checked with 2.1.2) — also with nothing to hide, for a block
/// the user's config has. A model entry the config already has keeps its own
/// `disabled` and `name`.
fn hide_in_picker(
    config: &mut serde_json::Value,
    name: &str,
    settings: &serde_json::Value,
    hidden: &[String],
    extra: &[String],
) {
    let Some(block) = config
        .as_object_mut()
        .map(|root| root.entry("providers").or_insert_with(|| serde_json::json!({})))
        .and_then(serde_json::Value::as_object_mut)
        .and_then(|providers| providers.entry(name).or_insert_with(|| serde_json::json!({})).as_object_mut())
    else {
        return;
    };
    if let Some(own) = block.entry("settings").or_insert_with(|| serde_json::json!({})).as_object_mut() {
        own.extend(settings.as_object().cloned().unwrap_or_default());
    }
    if hidden.is_empty() && extra.is_empty() {
        return;
    }
    let Some(models) = block.entry("models").or_insert_with(|| serde_json::json!({})).as_object_mut() else {
        return;
    };
    for id in extra {
        models.entry(id.as_str()).or_insert_with(|| serde_json::json!({ "name": id }));
    }
    for id in hidden {
        if let Some(entry) = models.entry(id.as_str()).or_insert_with(|| serde_json::json!({})).as_object_mut() {
            entry.entry("disabled").or_insert(true.into());
        }
    }
}

/// OpenCode reads none of its routes' base-URL variables: each route
/// [`inject_env`] set (`injected`) goes into its inline config instead
/// ([`opencode_inline_with`]), merged over the one already in `env` —
/// Tabtivity's Ollama models — or else (`ambient`) the user's own from
/// Tabtivity's environment. A route that config keeps for itself loses its
/// token and base URL again, so the CLI stays on what the user set.
///
/// A custom slot of `endpoints` is such a route too: its per-slot base
/// variable ([`CUSTOM_BASE_ENV`]) only carries the proxy URL here, and is
/// removed from `env` again whatever happens, so it never reaches the CLI
/// except as its block's `baseURL`.
fn route_opencode_with(
    env: &mut HashMap<String, String>,
    injected: &[&'static str],
    ambient: Option<&str>,
    picker: &Picker,
    endpoints: &[CustomEndpoint],
) {
    let routes = routes_with("opencode", endpoints);
    let keyed: Vec<(Provider, &str, String)> = routes
        .iter()
        .filter(|r| injected.contains(&r.base_var))
        .map(|r| (r.provider, r.token_var, env[r.base_var].clone()))
        .collect();
    let existing = env.get(OPENCODE_INLINE_ENV).cloned().or_else(|| ambient.map(str::to_string));
    let (config, left_out) = opencode_inline_with(existing.as_deref(), &keyed, picker, endpoints);
    if let Some(config) = config {
        env.insert(OPENCODE_INLINE_ENV.to_string(), config);
    }
    for route in routes.iter().filter(|r| left_out.contains(&r.provider)) {
        env.remove(route.base_var);
        env.remove(route.token_var);
        env.remove(carrier_of(route.token_var));
    }
    for route in routes.iter().filter(|r| r.provider.is_custom()) {
        env.remove(route.base_var);
    }
}

/// [`route_opencode_with`] for the built-in providers only.
#[cfg(test)]
fn route_opencode(env: &mut HashMap<String, String>, injected: &[&'static str], ambient: Option<&str>, picker: &Picker) {
    route_opencode_with(env, injected, ambient, picker, &[]);
}

/// Whether `env`'s OpenCode inline config points a provider at the proxy
/// ([`route_opencode`]): a spawn that cannot carry the token (tmux < 3.2)
/// must not start that way, or each request would reach the proxy with none.
pub fn opencode_routed(env: &HashMap<String, String>) -> bool {
    let Some(config) = env.get(OPENCODE_INLINE_ENV).and_then(|c| serde_json::from_str::<serde_json::Value>(c).ok()) else {
        return false;
    };
    // The custom slots too: `tt-custom-<n>` at the proxy's `/custom-<n>`.
    let slots = (1..=MAX_CUSTOM).filter_map(Provider::custom);
    Provider::ALL.into_iter().chain(slots).any(|p| {
        let (name, path) = opencode_provider(p);
        config["provider"][name]["options"]["baseURL"]
            .as_str()
            .and_then(|url| url.strip_suffix(path))
            .is_some_and(|base| crate::services::api_proxy::is_proxy_base(base, p))
    })
}

pub(crate) fn keyless_subcommand(cmd: &str, args: &[String]) -> bool {
    if cli_of(cmd) == Some("codex") {
        !crate::services::agent_versions::codex_runs_tui(args)
    } else {
        crate::services::agent_fence::runs_subcommand(args)
    }
}

/// A project-container spawn of `cmd` (`sandbox`): refused when the CLI runs
/// on an API key — the user's own (picked by the tab or switched on, with a
/// key saved) or a server administrator's — since the container cannot reach
/// this process's loopback proxy and no key is ever put into one (#2389). The
/// message names the way out. `keyless`: a spawn that never takes a key (a
/// local-model tab, a CLI subcommand such as a sign-in). Settings first: the
/// keychain is read only for a CLI the key applies to.
pub fn refuse_in_container(cmd: &str, pick: Option<bool>, keyless: bool) -> Result<(), String> {
    if keyless {
        return Ok(());
    }
    let Some(id) = cli_of(cmd).filter(|id| proxies(id)) else {
        return Ok(());
    };
    let admin = crate::services::server::is_server()
        && crate::services::server::agent_keys::chosen_in(&crate::storage::state_dir()).contains(id);
    let settings = settings();
    let own = applies_to(cmd, pick, &settings) && routes_with(id, &spawn_endpoints(&settings)).iter().any(|r| has_key(r.provider));
    if admin || own {
        let label = crate::services::agent_registry::agent_label_for_id(id).unwrap_or(id);
        return Err(format!(
            "{label} runs on an API key, which never goes into a project container: turn the container off for this project, or switch {label} back to its own login in Settings → Manage CLIs"
        ));
    }
    Ok(())
}

/// Switch CLI `id`'s own API key off (`Settings::agent_api_key_clis`): a
/// server user choosing the administrator's key for it (one credential per
/// CLI, `server::agent_keys::choose`).
pub fn switch_off(id: &str) -> Result<(), String> {
    let path = crate::storage::settings_path();
    if !settings().agent_api_key_clis.is_some_and(|on| on.iter().any(|c| c == id)) {
        return Ok(());
    }
    // Under the settings file's own lock, as `patch_settings` writes it.
    crate::storage::patch_json(&path, crate::schema::Settings::default(), |settings| {
        if let Some(on) = settings.agent_api_key_clis.as_mut() {
            on.retain(|c| c != id);
        }
        settings.rev += 1;
        Ok(())
    })
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub id: &'static str,
    pub saved: bool,
    /// The monthly limit in billed tokens (`Settings::agent_api_token_limits`),
    /// if a valid one is set.
    pub limit_tokens: Option<u64>,
    /// Billed tokens this month (the limit's unit).
    pub billed: u64,
    /// What they cost by `api_prices`: an estimate, shown beside the tokens.
    pub spent_usd: f64,
    /// An older build's dollar limit, while no token limit is set: a hint
    /// for choosing one, never enforced.
    pub legacy_limit_usd: Option<f64>,
    /// `api_usage::Verdict::id`: `open`, `reached`, or `noLimit` (requests
    /// are refused until a limit is set).
    pub budget: &'static str,
    /// Models used this month that the price table does not know: priced at
    /// the provider's highest rate.
    pub unknown_models: Vec<String>,
    /// This month's use by model, most billed first: what the one billed
    /// count is made of (input and output are priced apart).
    pub models: Vec<ModelStatus>,
    /// The workspace a saved Anthropic key that is not scoped to one names.
    pub workspace: Option<String>,
    /// Whether `api_prices` prices this provider's answers; `false` for a
    /// custom endpoint, whose row shows "no price" (its `spent_usd` is 0 and
    /// the token limit is the only guard).
    pub priced: bool,
    /// A custom slot's own details; absent for a built-in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub endpoint: Option<EndpointStatus>,
}

/// A custom endpoint as the panel shows it. Never the key.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EndpointStatus {
    pub slot: u8,
    pub label: String,
    pub base_url: String,
    /// The base URL's host (and port), for the row.
    pub host: String,
    pub model_count: usize,
}

/// One model's month from `api_usage::ModelUsage`, in the panel's casing.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub model: String,
    pub input: u64,
    pub output: u64,
    pub cache_write: u64,
    pub cache_read: u64,
    pub requests: u64,
    pub billed: u64,
    pub usd: f64,
}

/// `ledger`'s models for `provider`, most billed first.
fn model_statuses(ledger: &crate::services::api_usage::Ledger, provider: Provider) -> Vec<ModelStatus> {
    let mut models: Vec<ModelStatus> = ledger
        .providers
        .get(provider.id())
        .map(|u| {
            u.models
                .iter()
                .map(|(name, m)| ModelStatus {
                    model: name.clone(),
                    input: m.input,
                    output: m.output,
                    cache_write: m.cache_write,
                    cache_read: m.cache_read,
                    requests: m.requests,
                    billed: m.billed,
                    usd: m.usd,
                })
                .collect()
        })
        .unwrap_or_default();
    models.sort_by(|a, b| b.billed.cmp(&a.billed).then_with(|| a.model.cmp(&b.model)));
    models
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    /// The CLI's registry id.
    pub id: &'static str,
    pub enabled: bool,
    /// The provider ids it takes a key for.
    pub providers: Vec<&'static str>,
    /// Switched on and at least one of its providers has a key.
    pub ready: bool,
    /// A hosted server's administrator offers this user a key for the CLI
    /// (`server::agent_keys::offered`); always false on a desktop.
    pub admin_offered: bool,
    /// This user runs the CLI on the administrator's key (#2389: one
    /// credential per CLI — login, own key, or this).
    pub uses_admin: bool,
    /// Through the server's key broker: this month's use and budget.
    pub admin_broker: Option<crate::services::server::keys_wire::MonthUsage>,
}

/// What Manage CLIs shows. Never a key.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    /// The keyring can be read now. While it cannot, every `saved` reads
    /// false, so the panel says "locked" instead of "not saved".
    pub readable: bool,
    /// Where keys are kept: `keychain` (the OS's, on a desktop) or `vault`
    /// (a server daemon's sealed store, opened by a paired device — no
    /// unlock button can open it).
    pub store: &'static str,
    pub providers: Vec<ProviderStatus>,
    pub clis: Vec<CliStatus>,
    /// The UTC month the spending is counted for (`YYYY-MM`).
    pub month: String,
    /// When the count starts again (`YYYY-MM-01`, UTC).
    pub resets_on: String,
    /// When this month's count restarted because the ledger file could not
    /// be read (RFC 3339).
    pub ledger_restarted: Option<String>,
    /// When the price table was read off the vendors' pages.
    pub prices_date: &'static str,
}

/// [`status`] over a given `saved` answer, switched-on list, limits and
/// ledger. Pure.
#[allow(clippy::too_many_arguments)]
fn status_with(
    readable: bool,
    store: &'static str,
    saved: impl Fn(Provider) -> bool,
    enabled: &[String],
    limits: &std::collections::BTreeMap<String, u64>,
    legacy_usd: &std::collections::BTreeMap<String, f64>,
    ledger: &crate::services::api_usage::Ledger,
    endpoints: &[CustomEndpoint],
) -> ApiKeyStatus {
    let providers: Vec<ProviderStatus> = Provider::configured_with(endpoints)
        .into_iter()
        .map(|p| {
            let limit_tokens = limits.get(p.id()).copied();
            let billed = ledger.billed(p);
            ProviderStatus {
                id: p.id(),
                saved: saved(p),
                limit_tokens,
                billed,
                spent_usd: ledger.spent_usd(p),
                legacy_limit_usd: limit_tokens.is_none().then(|| legacy_usd.get(p.id()).copied()).flatten(),
                budget: crate::services::api_usage::Verdict::of(billed, limit_tokens).id(),
                unknown_models: ledger.unknown_models(p),
                models: model_statuses(ledger, p),
                workspace: None,
                priced: p.priced(),
                endpoint: p.slot().and_then(|slot| endpoints.iter().find(|e| e.slot == slot)).map(|e| EndpointStatus {
                    slot: e.slot,
                    label: e.label.clone(),
                    base_url: e.base_url.clone(),
                    host: base_url_host(&e.base_url),
                    model_count: e.models.len(),
                }),
            }
        })
        .collect();
    let is_saved = |p: Provider| providers.iter().any(|s| s.id == p.id() && s.saved);
    let clis = CLI_ROUTES
        .iter()
        .map(|&(id, _)| {
            let routes = routes_with(id, endpoints);
            let enabled = enabled.iter().any(|c| c == id);
            CliStatus {
                id,
                enabled,
                providers: routes.iter().map(|r| r.provider.id()).collect(),
                ready: enabled && routes.iter().any(|r| is_saved(r.provider)),
                admin_offered: false,
                uses_admin: false,
                admin_broker: None,
            }
        })
        .collect();
    ApiKeyStatus {
        readable,
        store,
        providers,
        clis,
        month: ledger.month.clone(),
        resets_on: crate::services::api_usage::resets_on(&ledger.month),
        ledger_restarted: ledger.restarted.clone(),
        prices_date: crate::services::api_prices::PRICES_DATE,
    }
}

/// The CLIs that start on a stored key now: switched on, with a key saved for
/// one of their providers. Reads the keychain only for providers of a
/// switched-on CLI, so with nothing switched on it never touches it.
pub fn ready_clis() -> Vec<&'static str> {
    let settings = settings();
    let enabled = settings.agent_api_key_clis.clone().unwrap_or_default();
    ready_clis_with(&enabled, &spawn_endpoints(&settings), has_key)
}

/// The CLIs the ＋ menu's API section offers: served by the proxy, which runs
/// in this process, with a key saved for one of their providers — switched on
/// or not. Only a provider with a monthly limit set is looked up (a key is
/// saved only beside one, [`require_limit`]), so a user who never saved a key
/// never has the keychain read; the lookups go through `api_proxy`'s cache.
pub fn keyable_clis() -> Vec<&'static str> {
    if !crate::services::api_proxy::running() {
        return Vec::new();
    }
    let settings = settings();
    let limits = crate::services::api_usage::limits_in(&settings);
    let all: Vec<String> = CLI_ROUTES.iter().map(|(id, _)| id.to_string()).collect();
    ready_clis_with(&all, &spawn_endpoints(&settings), |p| {
        limits.contains_key(p.id()) && crate::services::api_proxy::key_for(p).is_some()
    })
}

/// [`ready_clis`] over `enabled`, with OpenCode's custom slots of `endpoints`
/// counted as its keys; `has` is asked once per provider, and never for a
/// custom slot nobody configured.
fn ready_clis_with(enabled: &[String], endpoints: &[CustomEndpoint], has: impl Fn(Provider) -> bool) -> Vec<&'static str> {
    let mut known: HashMap<Provider, bool> = HashMap::new();
    CLI_ROUTES
        .iter()
        .filter(|(id, _)| enabled.iter().any(|c| c == id))
        .filter(|(id, _)| {
            routes_with(id, endpoints).iter().any(|r| *known.entry(r.provider).or_insert_with(|| has(r.provider)))
        })
        .map(|(id, _)| *id)
        .collect()
}

pub fn status() -> ApiKeyStatus {
    let settings = settings();
    let mut status = status_with(
        crate::services::remote_credentials::store_readable(),
        if crate::services::server::vault::vault().is_some() { "vault" } else { "keychain" },
        has_key,
        &settings.agent_api_key_clis.clone().unwrap_or_default(),
        &crate::services::api_usage::limits_in(&settings),
        &crate::services::api_usage::legacy_usd_limits_in(&settings),
        &crate::services::api_usage::book().snapshot(chrono::Utc::now()),
        &spawn_endpoints(&settings),
    );
    // On a hosted server no custom slot is ever listed (`custom_endpoints`).
    if crate::services::server::is_server() {
        status.providers.retain(|p| p.endpoint.is_none());
    }
    for p in &mut status.providers {
        if p.saved {
            p.workspace = Provider::from_id(p.id).and_then(get_workspace);
        }
    }
    // A hosted server's administrator's keys: the third choice per CLI.
    if crate::services::server::is_server() {
        use crate::services::server::agent_keys;
        let offered = agent_keys::offered();
        let chosen = agent_keys::chosen_in(&crate::storage::state_dir());
        let mut brokered = agent_keys::broker_usage(&chosen);
        for cli in &mut status.clis {
            cli.admin_offered = offered.contains(cli.id);
            cli.uses_admin = chosen.contains(cli.id);
            cli.admin_broker = brokered.remove(cli.id);
        }
    }
    status
}

/// Of `ready` (from [`ready_clis`]), the CLIs whose every provider is out of
/// budget this month, or has no limit set: their keyed tabs are refused.
pub fn budget_blocked_clis(ready: &[&'static str]) -> Vec<&'static str> {
    let settings = settings();
    let limits = crate::services::api_usage::limits_in(&settings);
    let ledger = crate::services::api_usage::book().snapshot(chrono::Utc::now());
    budget_blocked_with(ready, &spawn_endpoints(&settings), &limits, &ledger)
}

fn budget_blocked_with(
    ready: &[&'static str],
    endpoints: &[CustomEndpoint],
    limits: &std::collections::BTreeMap<String, u64>,
    ledger: &crate::services::api_usage::Ledger,
) -> Vec<&'static str> {
    ready
        .iter()
        .copied()
        .filter(|id| {
            let routes = routes_with(id, endpoints);
            !routes.is_empty()
                && routes.iter().all(|r| {
                    crate::services::api_usage::Verdict::of(ledger.billed(r.provider), limits.get(r.provider.id()).copied())
                        != crate::services::api_usage::Verdict::Open
                })
        })
        .collect()
}

/// The monthly limit saving `provider`'s key requires: refused without one.
pub fn require_limit(provider: Provider) -> Result<u64, String> {
    crate::services::api_usage::limit_for(provider)
        .ok_or_else(|| "set a monthly token limit for this provider before saving its key".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    // Fake test tokens, never a real-looking provider shape.
    const FAKE_TOKEN: &str = "test-proxy-token-fake";
    const BASE: &str = "http://127.0.0.1:9/";

    fn on(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }

    /// The proxy's answer for a keyed provider: Anthropic and Gemini both.
    fn proxied(p: Provider) -> Option<(String, String)> {
        Some((format!("{FAKE_TOKEN}-{}", p.id()), format!("{BASE}{}", p.id())))
    }

    fn inject(cmd: &str, enabled: &[&str], env: &mut HashMap<String, String>) -> Vec<&'static str> {
        inject_env_with(cmd, false, false, &on(enabled), None, env, false, |_| false, proxied)
    }

    /// Administrator-key CLIs must have proxy routes; Codex currently supports
    /// the user's own key only (the keeper does not offer OpenAI keys).
    #[test]
    fn the_keepers_key_clis_all_have_proxy_routes() {
        let ours: Vec<&str> = CLI_ROUTES.iter().map(|(id, _)| *id).collect();
        assert!(crate::services::server::keys_wire::KEY_CLIS.iter().all(|cli| ours.contains(cli)));
    }

    /// #2389: a CLI a server user runs on the administrator's key gets a
    /// grant though its own-key switch is off, and only that CLI does.
    #[test]
    fn a_cli_on_the_administrators_key_gets_a_grant_without_its_own_switch() {
        let mut env = HashMap::new();
        let set = inject_env_with("claude", false, false, &[], Some("claude"), &mut env, true, |_| false, proxied);
        assert_eq!(set, vec![ANTHROPIC_CARRIER, ANTHROPIC_BASE_ENV]);
        let mut env = HashMap::new();
        assert!(inject_env_with("gemini", false, false, &[], Some("claude"), &mut env, true, |_| false, proxied).is_empty());
        // A subcommand (a sign-in) or a local-model tab still gets nothing.
        assert!(inject_env_with("claude", true, false, &[], Some("claude"), &mut env, true, |_| false, proxied).is_empty());
        assert!(inject_env_with("claude", false, true, &[], Some("claude"), &mut env, true, |_| false, proxied).is_empty());
        assert!(env.is_empty());
        assert!(proxies("claude") && proxies("gemini") && !proxies("vibe") && proxies("codex") && proxies("opencode"));
    }

    #[test]
    fn only_a_switched_on_cli_gets_a_token_and_the_proxy_url() {
        let mut env = HashMap::new();
        assert!(inject("claude", &[], &mut env).is_empty());
        assert!(inject("claude", &["gemini"], &mut env).is_empty());
        assert!(env.is_empty());
        assert_eq!(inject("claude", &["claude"], &mut env), vec![ANTHROPIC_TOKEN_ENV, ANTHROPIC_BASE_ENV]);
        assert_eq!(env[ANTHROPIC_TOKEN_ENV], "test-proxy-token-fake-anthropic");
        assert_eq!(env[ANTHROPIC_BASE_ENV], "http://127.0.0.1:9/anthropic");
        // Never the CLI's API-key name: that one raises Claude's dialog.
        assert!(!env.contains_key("ANTHROPIC_API_KEY"));
        let mut env = HashMap::new();
        assert_eq!(inject("gemini", &["gemini"], &mut env), vec![GEMINI_TOKEN_ENV, GEMINI_BASE_ENV]);
        assert_eq!(env[GEMINI_BASE_ENV], "http://127.0.0.1:9/gemini");
    }

    #[test]
    fn a_value_the_user_set_wins_credential_or_base_url() {
        for var in ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL"] {
            let mut env = HashMap::from([(var.to_string(), "mine".to_string())]);
            assert!(inject("claude", &["claude"], &mut env).is_empty(), "{var}");
            assert_eq!(env.len(), 1, "{var}");
        }
        for var in [GEMINI_TOKEN_ENV, "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", GEMINI_BASE_ENV] {
            let mut env = HashMap::from([(var.to_string(), "mine".to_string())]);
            assert!(inject("gemini", &["gemini"], &mut env).is_empty(), "{var}");
        }
        // Tabtivity's own environment counts too.
        let mut env = HashMap::new();
        let set = inject_env_with("claude", false, false, &on(&["claude"]), None, &mut env, false, |k| k == ANTHROPIC_BASE_ENV, proxied);
        assert!(set.is_empty() && env.is_empty());
        // An empty value is not a choice.
        let mut env = HashMap::from([(ANTHROPIC_TOKEN_ENV.to_string(), String::new())]);
        assert_eq!(inject("claude", &["claude"], &mut env), vec![ANTHROPIC_TOKEN_ENV, ANTHROPIC_BASE_ENV]);
    }

    #[test]
    fn no_grant_sets_nothing() {
        let mut env = HashMap::new();
        let set = inject_env_with("claude", false, false, &on(&["claude"]), None, &mut env, true, |_| false, |_| None);
        assert!(set.is_empty() && env.is_empty());
    }

    #[test]
    fn paths_and_exe_suffixes_name_the_same_cli() {
        for cmd in ["/usr/local/bin/claude", "claude.exe", r"C:\bin\claude.exe"] {
            let mut env = HashMap::new();
            assert_eq!(inject(cmd, &["claude"], &mut env), vec![ANTHROPIC_TOKEN_ENV, ANTHROPIC_BASE_ENV], "{cmd}");
        }
        assert_eq!(cli_of("ollama"), None);
        let mut env = HashMap::new();
        assert!(inject("ollama", &["claude", "gemini"], &mut env).is_empty());
        // Not in the table, switched on or not: nothing points it at the
        // proxy.
        assert!(inject("vibe", &["vibe"], &mut env).is_empty());
        assert!(env.is_empty());
    }

    #[test]
    fn local_model_tabs_and_subcommands_get_nothing() {
        let mut env = HashMap::new();
        let all = on(&["claude", "gemini"]);
        assert!(inject_env_with("claude", false, true, &all, None, &mut env, true, |_| false, proxied).is_empty());
        assert!(inject_env_with("claude", true, false, &all, None, &mut env, true, |_| false, proxied).is_empty());
        assert!(env.is_empty());
        let args = vec!["auth".to_string(), "login".to_string()];
        assert!(crate::services::agent_fence::runs_subcommand(&args));
    }

    #[test]
    fn local_model_spawns_are_recognised_by_marker_label_or_alias() {
        let mut opts: crate::terminal::PtyOptions = serde_json::from_value(serde_json::json!({
            "id": "t", "cmd": "opencode", "args": [], "cwd": "/", "cols": 80, "rows": 24
        }))
        .unwrap();
        assert!(!is_local_model(&opts));
        opts.host_bound_uid = Some("u".into());
        assert!(is_local_model(&opts));
        opts.host_bound_uid = None;
        opts.env.insert(crate::app_env!("LOCAL_MODEL").into(), "gemma".into());
        assert!(is_local_model(&opts));
        opts.env.clear();
        opts.env.insert("VIBE_ACTIVE_MODEL".into(), "gemma".into());
        assert!(is_local_model(&opts));
    }

    #[test]
    fn key_shape() {
        assert!(key_shape_ok("sk-test-anthropic-fake"));
        assert!(!key_shape_ok(""));
        assert!(!key_shape_ok("sk-test fake"));
        assert!(!key_shape_ok("sk-test-fake\n"));
        assert!(!key_shape_ok(&"x".repeat(MAX_KEY_BYTES + 1)));
    }

    #[test]
    fn carriers_not_common_names_are_the_tmux_secrets() {
        assert_eq!(CARRIERS.len(), ENV_VARS.len());
        for (carrier, var) in CARRIERS.iter().zip(ENV_VARS) {
            assert_eq!(*carrier, crate::services::agent_exec::carrier_name(var));
            assert_eq!(carrier_of(var), *carrier);
            assert!(crate::services::tmux_local::SECRET_ENV.contains(carrier), "{carrier}");
            // The common name stays off the user's tmux server.
            assert!(!crate::services::tmux_local::SECRET_ENV.contains(var), "{var}");
        }
        for (_, routes) in CLI_ROUTES {
            for route in *routes {
                assert!(ENV_VARS.contains(&route.token_var), "{}", route.token_var);
                // The base URL is no secret and is no carrier target either.
                assert!(!ENV_VARS.contains(&route.base_var));
            }
        }
    }

    #[test]
    fn a_carried_token_goes_in_under_its_carrier_and_maps_back() {
        let mut env = HashMap::new();
        let set = inject_env_with("claude", false, false, &on(&["claude"]), None, &mut env, true, |_| false, proxied);
        assert_eq!(set, vec![ANTHROPIC_CARRIER, ANTHROPIC_BASE_ENV]);
        assert!(!env.contains_key(ANTHROPIC_TOKEN_ENV));
        assert_eq!(env[ANTHROPIC_CARRIER], "test-proxy-token-fake-anthropic");
        // The base URL rides plain.
        assert_eq!(env[ANTHROPIC_BASE_ENV], "http://127.0.0.1:9/anthropic");
        // `agent_exec` turns the carrier back into the CLI's own variable.
        let m = crate::services::agent_exec::mapping(
            env.iter().map(|(k, v)| (std::ffi::OsStr::new(k), std::ffi::OsStr::new(v))),
        );
        let set: Vec<(String, String)> = m
            .set
            .into_iter()
            .map(|(k, v)| (k.into_string().unwrap(), v.into_string().unwrap()))
            .collect();
        assert_eq!(set, vec![(ANTHROPIC_TOKEN_ENV.to_string(), "test-proxy-token-fake-anthropic".to_string())]);
        assert_eq!(m.remove.len(), 1);
        // A value the user set under the CLI's name still wins over a carrier.
        let mut env = HashMap::from([("ANTHROPIC_API_KEY".to_string(), "mine".to_string())]);
        assert!(inject_env_with("claude", false, false, &on(&["claude"]), None, &mut env, true, |_| false, proxied).is_empty());
        assert!(!env.contains_key(ANTHROPIC_CARRIER));
    }

    #[test]
    fn without_a_running_proxy_nothing_is_injected() {
        // The test binary never starts the listener, as the `--agent-shim`
        // process never does.
        assert!(!crate::services::api_proxy::running());
        let mut env = HashMap::new();
        let binding = Binding { tab: "t", scope: "s", tmux: None };
        assert!(inject_env("claude", false, false, Some(true), None, binding, &mut env).is_empty());
        assert!(env.is_empty());
    }

    #[test]
    fn only_a_workspace_id_is_a_workspace() {
        assert!(workspace_shape_ok("wrkspc_01JwQvzr7rXLA5AGx3HKfFUJ"));
        for bad in ["", "wrkspc_", "01JwQvzr7rXLA5AGx3HKfFUJ", "wrkspc_01 J", "wrkspc_01\r\nx-api-key: y", "WRKSPC_01"] {
            assert!(!workspace_shape_ok(bad), "{bad:?}");
        }
        assert!(!workspace_shape_ok(&format!("wrkspc_{}", "a".repeat(65))));
    }

    #[test]
    fn providers_round_trip_their_ids_and_accounts() {
        for p in Provider::ALL {
            assert_eq!(Provider::from_id(p.id()), Some(p));
            assert_eq!(p.account(), format!("agent-key:{}", p.id()));
            assert_eq!(p.workspace_account(), format!("agent-key:{}:workspace", p.id()));
        }
        assert_eq!(Provider::from_id("copilot"), None);
        assert_eq!(Provider::from_id("openai"), Some(Provider::OpenAi));
        assert_eq!(Provider::from_id("mistral"), None);
    }

    #[test]
    fn custom_slots_parse_and_format_their_static_ids() {
        for n in 1..=MAX_CUSTOM {
            let p = Provider::custom(n).unwrap();
            assert_eq!(p, Provider::Custom(n));
            assert_eq!(p.id(), format!("custom-{n}"));
            assert_eq!(Provider::from_id(p.id()), Some(p));
            assert_eq!(p.account(), format!("agent-key:custom-{n}"));
            assert_eq!(p.opencode_custom_id(), Some(format!("tt-custom-{n}").as_str()));
            assert_eq!((p.slot(), p.is_custom(), p.priced(), p.bearer()), (Some(n), true, false, true));
            assert!(p.credential_names().is_empty());
        }
        for bad in ["custom-0", "custom-9", "custom-01", "custom-", "custom", "Custom-1", "custom-1 ", "custom--1", "custom-+1", "custom-10", "tt-custom-1"] {
            assert_eq!(Provider::from_id(bad), None, "{bad:?}");
        }
        assert_eq!(Provider::custom(0), None);
        assert_eq!(Provider::custom(MAX_CUSTOM + 1), None);
        // The three built-ins are what `ALL` lists; a built-in is priced and
        // has no slot.
        assert_eq!(Provider::ALL.len(), 3);
        assert!(Provider::ALL.iter().all(|p| p.priced() && p.slot().is_none() && p.opencode_custom_id().is_none()));
        assert!(Provider::OpenAi.bearer() && !Provider::Anthropic.bearer() && !Provider::Gemini.bearer());
        // A value built by hand out of range cannot index outside the table.
        assert!(Provider::Custom(0).index() < Provider::SLOTS && Provider::Custom(200).index() < Provider::SLOTS);
    }

    fn endpoint(slot: u8, label: &str) -> CustomEndpoint {
        CustomEndpoint { slot, label: label.into(), base_url: format!("https://llm{slot}.example.org/v1"), models: vec!["m-1".into()] }
    }

    #[test]
    fn configured_providers_are_the_built_ins_and_the_slots_in_settings() {
        assert_eq!(Provider::configured_with(&[]), Provider::ALL.to_vec());
        let all = Provider::configured_with(&[endpoint(3, "A"), endpoint(1, "B")]);
        assert_eq!(&all[..3], &Provider::ALL);
        assert_eq!(&all[3..], [Provider::Custom(3), Provider::Custom(1)]);
        // The settings' own list: slots in range, the first of a repeated
        // slot, by slot.
        let settings = crate::schema::Settings {
            agent_api_custom_endpoints: Some(vec![endpoint(5, "five"), endpoint(0, "zero"), endpoint(2, "two"), endpoint(5, "again"), endpoint(9, "nine")]),
            ..Default::default()
        };
        let list = custom_endpoints_in(&settings);
        assert_eq!(list.iter().map(|e| (e.slot, e.label.as_str())).collect::<Vec<_>>(), [(2, "two"), (5, "five")]);
        assert!(custom_endpoints_in(&crate::schema::Settings::default()).is_empty());
    }

    #[test]
    fn a_base_url_is_https_or_loopback_http_with_no_userinfo_query_or_fragment() {
        let ok = |raw: &str| validate_base_url(raw).unwrap_or_else(|e| panic!("{raw}: {e}"));
        assert_eq!(ok("https://llm.example.org/v1"), "https://llm.example.org/v1");
        assert_eq!(ok("  https://llm.example.org/v1/  "), "https://llm.example.org/v1", "trimmed, trailing slash dropped");
        assert_eq!(ok("https://llm.example.org"), "https://llm.example.org");
        assert_eq!(ok("https://llm.example.org/"), "https://llm.example.org");
        assert_eq!(ok("HTTPS://LLM.Example.ORG:8443/api/v1.2/x_y-z~"), "https://llm.example.org:8443/api/v1.2/x_y-z~");
        assert_eq!(ok("https://llm.example.org:443/v1"), "https://llm.example.org/v1", "the default port is implied");
        assert_eq!(ok("http://127.0.0.1:8080/v1"), "http://127.0.0.1:8080/v1");
        assert_eq!(ok("http://localhost:11434/v1"), "http://localhost:11434/v1");
        assert_eq!(ok("http://[::1]:8000"), "http://[::1]:8000");
        assert_eq!(ok("https://[::1]:8000/v1"), "https://[::1]:8000/v1");
        assert_eq!(ok("https://203.0.113.5/v1"), "https://203.0.113.5/v1", "https is not restricted to names");
        for bad in [
            "",
            "   ",
            "llm.example.org/v1",
            "ftp://llm.example.org/v1",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "wss://llm.example.org/v1",
            // http to anything but this computer
            "http://llm.example.org/v1",
            "http://example.com",
            "http://127.0.0.2/v1",
            "http://203.0.113.6/v1",
            "http://localhost.example.org/v1",
            "http://localhost./v1",
            "http://[::2]/v1",
            "http://0.0.0.0/v1",
            // user info
            "https://user@llm.example.org/v1",
            "https://user:pass@llm.example.org/v1",
            "https://:pass@llm.example.org/v1",
            "http://127.0.0.1@evil.example.org/v1",
            "https://llm.example.org@evil.example.org/v1",
            // query and fragment, even empty ones
            "https://llm.example.org/v1?key=1",
            "https://llm.example.org/v1?",
            "https://llm.example.org/v1#frag",
            "https://llm.example.org/v1#",
            // path trickery
            "https://llm.example.org//v1",
            "https://llm.example.org/v1//",
            "https://llm.example.org/v1/%2e%2e/x",
            "https://llm.example.org/v1/a%20b",
            "https://llm.example.org/v1/a;b",
            "https://llm.example.org/v1/a:b",
            "https://llm.example.org/v1\\x",
            // whitespace and control characters inside
            "https://llm.example.org/ v1",
            "https://llm.example.org/v1\nx",
            "https://llm.exa\tmple.org/v1",
            // no host
            "https://",
            "https:///v1",
        ] {
            assert!(validate_base_url(bad).is_err(), "{bad:?} must be refused");
        }
        assert!(validate_base_url(&format!("https://llm.example.org/{}", "a".repeat(600))).is_err());
        // Validating twice changes nothing.
        let once = ok("https://llm.example.org:8443/v1/");
        assert_eq!(ok(&once), once);
        assert_eq!(base_url_host(&once), "llm.example.org:8443");
        assert_eq!(base_url_host("https://llm.example.org/v1"), "llm.example.org");
    }

    #[test]
    fn a_models_listing_is_bounded_and_plain() {
        let ids = |v: &[&str]| clean_model_ids(v.iter().map(|s| s.to_string()));
        assert_eq!(ids(&["gpt-4o", "meta-llama/Llama-3.1-8B-Instruct", "qwen2.5:7b", "org/m@rev+1", "a_b.c"]).len(), 5);
        assert_eq!(ids(&["a", "a", "b", "a"]), ["a", "b"], "no duplicates, listing order");
        assert_eq!(ids(&["", "has space", "new\nline", "quote\"", "uni\u{e9}", "semi;colon", "ok", "back\\slash", "<tag>"]), ["ok"]);
        assert!(ids(&[&"x".repeat(MAX_MODEL_ID_BYTES + 1)]).is_empty());
        assert_eq!(ids(&[&"x".repeat(MAX_MODEL_ID_BYTES)]).len(), 1);
        let many: Vec<String> = (0..MAX_LISTED_MODELS + 50).map(|i| format!("model-{i}")).collect();
        let kept = clean_model_ids(many);
        assert_eq!(kept.len(), MAX_LISTED_MODELS);
        assert_eq!(kept[0], "model-0");
    }

    #[test]
    fn the_add_form_is_validated_before_anything_is_asked_or_saved() {
        let ok = custom_draft("  Institute  ", "https://llm.example.org/v1/", 5_000_000).unwrap();
        assert_eq!(ok, CustomDraft { label: "Institute".into(), base_url: "https://llm.example.org/v1".into(), limit_tokens: 5_000_000 });
        assert!(custom_draft("", "https://llm.example.org/v1", 1).is_err());
        assert!(custom_draft("   ", "https://llm.example.org/v1", 1).is_err());
        assert!(custom_draft(&"x".repeat(MAX_LABEL_CHARS + 1), "https://llm.example.org/v1", 1).is_err());
        assert!(custom_draft("bad\nlabel", "https://llm.example.org/v1", 1).is_err());
        assert!(custom_draft("Lab", "http://llm.example.org/v1", 1).is_err());
        assert!(custom_draft("Lab", "https://llm.example.org/v1", 0).is_err(), "a limit is required, as for the others");
        assert!(custom_draft("Lab", "https://llm.example.org/v1", crate::services::api_usage::MAX_LIMIT + 1).is_err());
    }

    fn temp_settings() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        (dir, path)
    }

    fn read(path: &std::path::Path) -> crate::schema::Settings {
        crate::storage::read_json(path).unwrap()
    }

    #[test]
    fn adding_an_endpoint_takes_the_lowest_free_slot_with_its_limit_and_keeps_the_rest_of_the_file() {
        let (_dir, path) = temp_settings();
        let existing = r#"{"agent_api_key_clis":["opencode"],"agent_api_token_limits":{"anthropic":7},"some_future_setting":{"a":1}}"#;
        std::fs::write(&path, existing).unwrap();
        let draft = custom_draft("One", "https://one.example.org/v1", 1_000).unwrap();
        let held = std::collections::BTreeSet::new();
        let one = add_custom_at(&path, &draft, vec!["m-1".into(), "bad id".into()], &held).unwrap();
        assert_eq!((one.slot, one.label.as_str(), one.base_url.as_str()), (1, "One", "https://one.example.org/v1"));
        assert_eq!(one.models, ["m-1"], "the listing is cleaned");
        let two = add_custom_at(&path, &custom_draft("Two", "http://127.0.0.1:8080", 2_000).unwrap(), vec![], &held).unwrap();
        assert_eq!(two.slot, 2);
        let s = read(&path);
        assert_eq!(custom_endpoints_in(&s), vec![one.clone(), two.clone()]);
        let limits = s.agent_api_token_limits.unwrap();
        assert_eq!((limits["anthropic"], limits["custom-1"], limits["custom-2"]), (7, 1_000, 2_000));
        assert_eq!(s.agent_api_key_clis.unwrap(), ["opencode"]);
        assert_eq!(s.extra["some_future_setting"]["a"], 1);
        // A removed slot's number is free again, the lowest first.
        assert!(remove_custom_at(&path, 1).unwrap());
        let again = add_custom_at(&path, &draft, vec![], &held).unwrap();
        assert_eq!(again.slot, 1);
        // But not while the ledger holds its use this month.
        assert!(remove_custom_at(&path, 1).unwrap());
        let held = std::collections::BTreeSet::from([1]);
        let third = add_custom_at(&path, &draft, vec![], &held).unwrap();
        assert_eq!(third.slot, 3, "slot 1 is held by its ledger entry, slot 2 is in use");
    }

    #[test]
    fn at_most_eight_endpoints_and_a_removal_takes_the_limit_with_it() {
        let (_dir, path) = temp_settings();
        let draft = custom_draft("E", "https://e.example.org", 10).unwrap();
        let held = std::collections::BTreeSet::new();
        for n in 1..=MAX_CUSTOM {
            assert_eq!(add_custom_at(&path, &draft, vec![], &held).unwrap().slot, n);
        }
        let err = add_custom_at(&path, &draft, vec![], &held).unwrap_err();
        assert!(err.contains("at most 8"), "{err}");
        assert_eq!(read(&path).agent_api_custom_endpoints.unwrap().len(), 8, "a refused add changes nothing");
        assert!(remove_custom_at(&path, 4).unwrap());
        assert!(!remove_custom_at(&path, 4).unwrap(), "already gone");
        let s = read(&path);
        assert!(!s.agent_api_token_limits.as_ref().unwrap().contains_key("custom-4"));
        assert!(s.agent_api_token_limits.unwrap().contains_key("custom-5"));
        for n in [1, 2, 3, 5, 6, 7, 8] {
            assert!(remove_custom_at(&path, n).unwrap());
        }
        let s = read(&path);
        assert!(s.agent_api_custom_endpoints.is_none(), "an empty list is not kept");
        assert!(!std::fs::read_to_string(&path).unwrap().contains("agent_api_custom_endpoints"));
    }

    #[test]
    fn a_refresh_replaces_only_the_models_of_an_existing_slot() {
        let (_dir, path) = temp_settings();
        let draft = custom_draft("E", "https://e.example.org/v1", 10).unwrap();
        let held = std::collections::BTreeSet::new();
        add_custom_at(&path, &draft, vec!["old".into()], &held).unwrap();
        let saved = set_custom_models_at(&path, 1, vec!["new-1".into(), "bad id".into(), "new-2".into()]).unwrap();
        assert_eq!(saved.models, ["new-1", "new-2"]);
        assert_eq!((saved.label.as_str(), saved.base_url.as_str()), ("E", "https://e.example.org/v1"));
        assert!(set_custom_models_at(&path, 2, vec![]).is_err());
        assert_eq!(read(&path).agent_api_custom_endpoints.unwrap()[0].models, ["new-1", "new-2"]);
    }

    #[test]
    fn the_ledger_holds_the_slots_that_have_use_this_month() {
        use crate::services::api_prices::Charge;
        let mut ledger = crate::services::api_usage::Ledger { month: "2026-10".into(), ..Default::default() };
        assert!(ledger_slots(&ledger).is_empty());
        let charge = Charge { model: "m".into(), output: 5, ..Charge::default() };
        ledger.add(Provider::Custom(2), &charge);
        ledger.add(Provider::Anthropic, &charge);
        assert_eq!(ledger_slots(&ledger), std::collections::BTreeSet::from([2]));
        assert_eq!(free_slot(&[endpoint(1, "x")], &ledger_slots(&ledger)), Some(3));
        assert_eq!(free_slot(&[], &Default::default()), Some(1));
    }

    #[test]
    fn status_lists_the_configured_custom_slots_without_a_price() {
        let ledger = crate::services::api_usage::Ledger { month: "2026-10".into(), ..Default::default() };
        let mut one = endpoint(1, "Institute");
        one.base_url = "https://llm.example.org:8443/v1".into();
        let limits = std::collections::BTreeMap::from([("custom-1".to_string(), 9_000)]);
        let s = status_with(true, "keychain", |p| p == Provider::Custom(1), &[], &limits, &Default::default(), &ledger, &[one]);
        assert_eq!(s.providers.iter().map(|p| p.id).collect::<Vec<_>>(), ["anthropic", "gemini", "openai", "custom-1"]);
        let row = &s.providers[3];
        assert!(row.saved && !row.priced);
        assert_eq!((row.limit_tokens, row.budget, row.spent_usd), (Some(9_000), "open", 0.0));
        let endpoint = row.endpoint.as_ref().unwrap();
        assert_eq!((endpoint.slot, endpoint.label.as_str(), endpoint.host.as_str(), endpoint.model_count), (1, "Institute", "llm.example.org:8443", 1));
        assert!(s.providers[..3].iter().all(|p| p.priced && p.endpoint.is_none()));
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["providers"][3]["priced"], false);
        assert_eq!(json["providers"][3]["endpoint"]["modelCount"], 1);
        assert_eq!(json["providers"][3]["endpoint"]["baseUrl"], "https://llm.example.org:8443/v1");
        assert!(json["providers"][0].get("endpoint").is_none(), "absent for a built-in");
        // A configured slot is one of OpenCode's keys, and only OpenCode's.
        let opencode = s.clis.iter().find(|c| c.id == "opencode").unwrap();
        assert_eq!(opencode.providers, vec!["anthropic", "gemini", "openai", "custom-1"]);
        assert!(s.clis.iter().filter(|c| c.id != "opencode").all(|c| !c.providers.iter().any(|p| p.starts_with("custom-"))));
    }

    /// A custom slot with a saved key makes a switched-on OpenCode ready on
    /// its own, and a slot nobody configured is never even asked about.
    #[test]
    fn a_custom_slot_is_a_key_of_opencodes_and_an_unconfigured_one_is_not_asked() {
        let ledger = crate::services::api_usage::Ledger { month: "2026-10".into(), ..Default::default() };
        let one = endpoint(1, "Lab");
        let status = |enabled: &[&str], endpoints: &[CustomEndpoint]| {
            status_with(true, "keychain", |p| p == Provider::Custom(1), &on(enabled), &Default::default(), &Default::default(), &ledger, endpoints)
        };
        let opencode = |s: &ApiKeyStatus| s.clis.iter().find(|c| c.id == "opencode").unwrap().ready;
        assert!(opencode(&status(&["opencode"], std::slice::from_ref(&one))));
        assert!(!opencode(&status(&["opencode"], &[])), "no endpoint, no route");
        assert!(!opencode(&status(&[], std::slice::from_ref(&one))), "off stays off");
        let asked = std::cell::RefCell::new(Vec::new());
        let ready = ready_clis_with(&on(&["opencode", "claude"]), std::slice::from_ref(&one), |p| {
            asked.borrow_mut().push(p.id());
            p == Provider::Custom(1)
        });
        assert_eq!(ready, vec!["opencode"]);
        assert!(!asked.borrow().contains(&"custom-2"), "{asked:?}");
        asked.borrow_mut().clear();
        assert!(ready_clis_with(&on(&["opencode"]), &[], |p| { asked.borrow_mut().push(p.id()); false }).is_empty());
        assert!(asked.borrow().iter().all(|id| !id.starts_with("custom-")), "{asked:?}");
        // Budget: the custom slot's open limit keeps OpenCode unblocked while
        // every built-in has none.
        let limits = std::collections::BTreeMap::from([("custom-1".to_string(), 1_000)]);
        assert!(budget_blocked_with(&["opencode"], std::slice::from_ref(&one), &limits, &ledger).is_empty());
        assert_eq!(budget_blocked_with(&["opencode"], &[], &limits, &ledger), vec!["opencode"]);
    }

    #[test]
    fn a_key_never_goes_under_a_workspace_for_a_custom_slot() {
        assert!(set_key(Provider::Custom(2), Some("sk-test-fake"), Some("wrkspc_01AAAAAAAAAAAAAAAAAAAAAAAA")).is_err());
    }

    #[test]
    fn codex_gets_only_a_token_and_launch_only_provider_settings() {
        for carry in [false, true] {
            let mut env = HashMap::new();
            let set = inject_env_with("codex", false, false, &on(&["codex"]), None, &mut env, carry, |_| false, proxied);
            let token_var = if carry { OPENAI_CARRIER } else { OPENAI_TOKEN_ENV };
            assert_eq!(set, [token_var, OPENAI_BASE_ENV]);
            assert_eq!(env[token_var], format!("{FAKE_TOKEN}-openai"));
            let args = codex_proxy_args(&env[OPENAI_BASE_ENV]);
            assert!(args.iter().any(|s| s == "model_provider=\"api_key\""));
            assert!(args.iter().any(|s| s == "model_providers.api_key.env_key=\"OPENAI_API_KEY\""));
            assert!(args.iter().any(|s| s.contains("/openai/v1")));
            assert!(!args.join(" ").contains(FAKE_TOKEN));
        }
        for name in [OPENAI_TOKEN_ENV, OPENAI_BASE_ENV, "CODEX_API_KEY"] {
            let mut env = HashMap::from([(name.to_string(), "user-value".to_string())]);
            assert!(inject("codex", &["codex"], &mut env).is_empty(), "{name}");
            assert_eq!(env.len(), 1, "user settings win");
        }
    }

    /// OpenCode gets every keyed provider as an inline-config route over the
    /// models already there, the token only as an `{env:…}` reference; the
    /// carriers and base URLs stay for `agent_exec` and the old-tmux check.
    #[test]
    fn opencode_routes_every_keyed_provider_through_its_inline_config() {
        let ollama = r#"{"provider":{"ollama":{"name":"Ollama (local)","options":{"baseURL":"http://127.0.0.1:11434/v1"}}}}"#;
        let mut env = HashMap::from([(OPENCODE_INLINE_ENV.to_string(), ollama.to_string())]);
        let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, proxied);
        assert_eq!(set, [ANTHROPIC_CARRIER, ANTHROPIC_BASE_ENV, GEMINI_CARRIER, GEMINI_BASE_ENV, OPENAI_CARRIER, OPENAI_BASE_ENV]);
        route_opencode(&mut env, &set, None, &Picker::default());
        let text = &env[OPENCODE_INLINE_ENV];
        assert!(!text.contains(FAKE_TOKEN), "no token in the config: {text}");
        let config: serde_json::Value = serde_json::from_str(text).unwrap();
        let p = &config["provider"];
        assert_eq!(p["ollama"]["options"]["baseURL"], "http://127.0.0.1:11434/v1");
        assert_eq!(p["anthropic"]["options"]["baseURL"], "http://127.0.0.1:9/anthropic/v1");
        assert_eq!(p["anthropic"]["options"]["apiKey"], "{env:ANTHROPIC_AUTH_TOKEN}");
        assert_eq!(p["google"]["options"]["baseURL"], "http://127.0.0.1:9/gemini/v1beta");
        assert_eq!(p["google"]["options"]["apiKey"], "{env:GEMINI_API_KEY}");
        assert_eq!(p["openai"]["options"]["baseURL"], "http://127.0.0.1:9/openai/v1");
        assert_eq!(p["openai"]["options"]["apiKey"], "{env:OPENAI_API_KEY}");
        assert_eq!(env[ANTHROPIC_CARRIER], format!("{FAKE_TOKEN}-anthropic"));
        assert!(opencode_routed(&env));
        // Only the keyed providers: the others stay on OpenCode's own login.
        let mut env = HashMap::new();
        let anthropic_only = |p: Provider| (p == Provider::Anthropic).then(|| proxied(p)).flatten();
        let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, anthropic_only);
        route_opencode(&mut env, &set, None, &Picker::default());
        let config: serde_json::Value = serde_json::from_str(&env[OPENCODE_INLINE_ENV]).unwrap();
        assert_eq!(config["provider"].as_object().unwrap().keys().collect::<Vec<_>>(), ["anthropic"]);
        assert!(proxies("opencode"));
    }

    /// A keyed tab reaches only the keyed providers (and Tabtivity's local
    /// Ollama models): a last-used Copilot model must not bill that login.
    #[test]
    fn a_keyed_opencode_tab_enables_only_the_keyed_providers() {
        let anthropic_only = |p: Provider| (p == Provider::Anthropic).then(|| proxied(p)).flatten();
        let routed = |existing: Option<&str>| {
            let mut env = HashMap::new();
            if let Some(e) = existing {
                env.insert(OPENCODE_INLINE_ENV.to_string(), e.to_string());
            }
            let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, anthropic_only);
            route_opencode(&mut env, &set, None, &Picker::default());
            serde_json::from_str::<serde_json::Value>(&env[OPENCODE_INLINE_ENV]).unwrap()
        };
        assert_eq!(routed(None)["enabled_providers"], serde_json::json!(["anthropic"]));
        let ollama = r#"{"provider":{"ollama":{"options":{"baseURL":"http://127.0.0.1:11434/v1"}}}}"#;
        assert_eq!(routed(Some(ollama))["enabled_providers"], serde_json::json!(["anthropic", "ollama"]));
        let mine = r#"{"enabled_providers":["github-copilot","anthropic"]}"#;
        assert_eq!(routed(Some(mine))["enabled_providers"], serde_json::json!(["anthropic"]));
        // Nothing routed, nothing restricted: the tab stays on its own logins.
        let mine = r#"{"provider":{"anthropic":{"options":{"baseURL":"https://gateway.example/v1"}}}}"#;
        let mut env = HashMap::new();
        let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, anthropic_only);
        route_opencode(&mut env, &set, Some(mine), &Picker::default());
        assert!(!env.contains_key(OPENCODE_INLINE_ENV));
    }

    #[test]
    fn a_provider_the_users_inline_config_points_somewhere_keeps_it() {
        let mine = r#"{"provider":{"anthropic":{"options":{"baseURL":"https://gateway.example/v1"}}},"model":"anthropic/x"}"#;
        let mut env = HashMap::new();
        let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, proxied);
        route_opencode(&mut env, &set, Some(mine), &Picker::default());
        let config: serde_json::Value = serde_json::from_str(&env[OPENCODE_INLINE_ENV]).unwrap();
        assert_eq!(config["provider"]["anthropic"]["options"]["baseURL"], "https://gateway.example/v1");
        assert!(config["provider"]["anthropic"]["options"].get("apiKey").is_none());
        assert_eq!(config["model"], "anthropic/x");
        assert_eq!(config["provider"]["google"]["options"]["apiKey"], "{env:GEMINI_API_KEY}");
        assert!(!env.contains_key(ANTHROPIC_CARRIER) && !env.contains_key(ANTHROPIC_BASE_ENV));
        assert!(env.contains_key(GEMINI_CARRIER) && env.contains_key(OPENAI_CARRIER));
        // An inline config that is not a JSON object is left alone, and so is
        // every route: nothing points the CLI anywhere.
        for broken in ["not json", "[1]", r#"{"provider":"x"}"#] {
            let mut env = HashMap::new();
            let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, proxied);
            route_opencode(&mut env, &set, Some(broken), &Picker::default());
            assert!(env.is_empty(), "{broken}: {env:?}");
        }
    }

    /// What a key cannot call leaves OpenCode's picker through its own
    /// `providers` block, carrying the proxy settings too. A provider without a
    /// list, or one the user routed, is left as it was.
    #[test]
    fn opencode_hides_the_catalog_models_a_key_cannot_call() {
        let hidden = HashMap::from([(Provider::Anthropic, vec!["claude-sonnet-5".to_string(), "claude-sonnet-5-fast".to_string()])]);
        let routed = |picker: &Picker, ambient: Option<&str>| {
            let mut env = HashMap::new();
            let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, proxied);
            route_opencode(&mut env, &set, ambient, picker);
            serde_json::from_str::<serde_json::Value>(&env[OPENCODE_INLINE_ENV]).unwrap()
        };
        let v2 = routed(&Picker { hidden: hidden.clone(), ..Default::default() }, None);
        let native = &v2["providers"]["anthropic"];
        assert_eq!(native["models"]["claude-sonnet-5"]["disabled"], true);
        assert_eq!(native["models"]["claude-sonnet-5-fast"]["disabled"], true);
        assert_eq!(native["settings"]["baseURL"], "http://127.0.0.1:9/anthropic/v1");
        assert_eq!(native["settings"]["apiKey"], "{env:ANTHROPIC_AUTH_TOKEN}");
        assert_eq!(v2["provider"]["anthropic"]["options"]["baseURL"], "http://127.0.0.1:9/anthropic/v1");
        assert!(v2["provider"]["anthropic"].get("blacklist").is_none());
        assert_eq!(v2["providers"].as_object().unwrap().len(), 1, "no list, no native block: {v2}");

        // The user's own model entries stay theirs.
        let mine = r#"{"providers":{"anthropic":{"models":{"claude-sonnet-5":{"disabled":false}}}}}"#;
        let kept = routed(&Picker { hidden: hidden.clone(), ..Default::default() }, Some(mine));
        assert_eq!(kept["providers"]["anthropic"]["models"]["claude-sonnet-5"]["disabled"], false);
        assert_eq!(kept["providers"]["anthropic"]["models"]["claude-sonnet-5-fast"]["disabled"], true);
        // A provider OpenCode 2's own block points somewhere is not routed at all.
        let mine = r#"{"providers":{"anthropic":{"settings":{"baseURL":"https://gateway.example/v1"}}}}"#;
        let mut env = HashMap::new();
        let set = inject_env_with("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, proxied);
        route_opencode(&mut env, &set, Some(mine), &Picker { hidden, ..Default::default() });
        let config: serde_json::Value = serde_json::from_str(&env[OPENCODE_INLINE_ENV]).unwrap();
        assert_eq!(config["providers"]["anthropic"], serde_json::json!({"settings":{"baseURL":"https://gateway.example/v1"}}));
        assert!(config["provider"].get("anthropic").is_none_or(|b| b["options"].get("baseURL").is_none()));
        assert!(!env.contains_key(ANTHROPIC_CARRIER) && env.contains_key(GEMINI_CARRIER));
        // The user's 2.x block without a route gets the proxy's, list or not.
        let mine = r#"{"providers":{"google":{"name":"Mine"}}}"#;
        let config = routed(&Picker { hidden: HashMap::new(), ..Default::default() }, Some(mine));
        assert_eq!(config["providers"]["google"]["settings"]["apiKey"], "{env:GEMINI_API_KEY}");
        assert_eq!(config["providers"]["google"]["name"], "Mine");
        assert!(config["providers"]["google"].get("models").is_none());
        assert!(config["providers"].get("anthropic").is_none());
    }

    #[test]
    fn a_model_the_catalog_lacks_is_offered_under_its_exact_id() {
        let extra = HashMap::from([(Provider::Anthropic, vec!["claude-sonnet-5-5".to_string()])]);
        let mut config = serde_json::json!({"provider":{"anthropic":{"options":{}}}});
        let settings = serde_json::json!({"baseURL": "http://127.0.0.1:9/anthropic/v1"});
        hide_in_picker(&mut config, "anthropic", &settings, &[], &extra[&Provider::Anthropic]);
        assert_eq!(config["providers"]["anthropic"]["models"]["claude-sonnet-5-5"]["name"], "claude-sonnet-5-5");
        assert_eq!(config["providers"]["anthropic"]["settings"], settings);
        let mut config = serde_json::json!({"providers":{"anthropic":{"models":{"claude-sonnet-5-5":{"name":"Mine"}}}}});
        hide_in_picker(&mut config, "anthropic", &settings, &["old".into()], &["claude-sonnet-5-5".into(), "claude-x".into()]);
        let models = &config["providers"]["anthropic"]["models"];
        assert_eq!(models["claude-sonnet-5-5"]["name"], "Mine");
        assert_eq!(models["claude-x"]["name"], "claude-x");
        assert_eq!(models["old"]["disabled"], true);
    }

    /// A grant for the listed providers only, as the proxy gives one to a
    /// provider that has a key.
    fn proxied_only(ids: &'static [Provider]) -> impl FnMut(Provider) -> Option<(String, String)> {
        move |p| ids.contains(&p).then(|| proxied(p)).flatten()
    }

    fn lab(slot: u8) -> CustomEndpoint {
        CustomEndpoint {
            slot,
            label: "Lab LLM".into(),
            base_url: "https://llm.example.org/v1".into(),
            models: vec!["llama-3.3-70b".into(), "qwen3-32b".into()],
        }
    }

    /// Route OpenCode over `eps` with `grant`, as a spawn does.
    fn routed_opencode(
        eps: &[CustomEndpoint],
        grant: impl FnMut(Provider) -> Option<(String, String)>,
        carry: bool,
        existing: Option<&str>,
    ) -> (HashMap<String, String>, Vec<&'static str>) {
        let mut env = HashMap::new();
        let set = inject_env_at("opencode", false, false, &on(&["opencode"]), None, &mut env, carry, |_| false, grant, eps);
        route_opencode_with(&mut env, &set, existing, &Picker::default(), eps);
        (env, set)
    }

    fn config_of(env: &HashMap<String, String>) -> serde_json::Value {
        serde_json::from_str(&env[OPENCODE_INLINE_ENV]).unwrap()
    }

    #[test]
    fn a_custom_slot_alone_becomes_an_opencode_block_that_never_holds_its_token() {
        const ONLY_2: &[Provider] = &[Provider::Custom(2)];
        for carry in [true, false] {
            let (env, set) = routed_opencode(&[lab(2)], proxied_only(ONLY_2), carry, None);
            let token_name = if carry { CUSTOM_CARRIER[1] } else { CUSTOM_TOKEN_ENV[1] };
            assert_eq!(set, [token_name, CUSTOM_BASE_ENV[1]]);
            assert_eq!(env[token_name], format!("{FAKE_TOKEN}-custom-2"));
            // The base variable only carried the URL into the config.
            assert!(!env.contains_key(CUSTOM_BASE_ENV[1]), "{env:?}");
            let text = &env[OPENCODE_INLINE_ENV];
            assert!(!text.contains(FAKE_TOKEN), "no token in the config: {text}");
            let config = config_of(&env);
            let block = &config["provider"]["tt-custom-2"];
            assert_eq!(block["npm"], "@ai-sdk/openai-compatible");
            assert_eq!(block["name"], "Lab LLM");
            assert_eq!(block["options"]["baseURL"], "http://127.0.0.1:9/custom-2");
            assert_eq!(block["options"]["apiKey"], format!("{{env:{}}}", CUSTOM_TOKEN_ENV[1]));
            assert_eq!(block["options"]["includeUsage"], true);
            assert_eq!(block["models"], serde_json::json!({"llama-3.3-70b": {"name": "llama-3.3-70b"}, "qwen3-32b": {"name": "qwen3-32b"}}));
            assert_eq!(config["provider"].as_object().unwrap().len(), 1);
            // OpenCode 2 needs no `providers` twin: the legacy block is converted.
            assert!(config.get("providers").is_none(), "{config}");
            assert_eq!(config["enabled_providers"], serde_json::json!(["tt-custom-2"]));
            assert!(opencode_routed(&env));
        }
    }

    #[test]
    fn a_custom_slot_beside_a_built_in_key_adds_one_block_and_one_enabled_provider() {
        const BOTH: &[Provider] = &[Provider::OpenAi, Provider::Custom(1), Provider::Custom(3)];
        let ollama = r#"{"provider":{"ollama":{"options":{"baseURL":"http://127.0.0.1:11434/v1"}}}}"#;
        let (env, set) = routed_opencode(&[lab(1), lab(3)], proxied_only(BOTH), true, Some(ollama));
        // The built-ins first, then the slots by number.
        assert_eq!(
            set,
            [OPENAI_CARRIER, OPENAI_BASE_ENV, CUSTOM_CARRIER[0], CUSTOM_BASE_ENV[0], CUSTOM_CARRIER[2], CUSTOM_BASE_ENV[2]]
        );
        let config = config_of(&env);
        assert_eq!(config["provider"]["openai"]["options"]["baseURL"], "http://127.0.0.1:9/openai/v1");
        assert_eq!(config["provider"]["openai"]["options"]["apiKey"], "{env:OPENAI_API_KEY}");
        assert_eq!(config["provider"]["tt-custom-1"]["options"]["baseURL"], "http://127.0.0.1:9/custom-1");
        assert_eq!(config["provider"]["tt-custom-3"]["options"]["apiKey"], format!("{{env:{}}}", CUSTOM_TOKEN_ENV[2]));
        assert_eq!(config["provider"]["ollama"]["options"]["baseURL"], "http://127.0.0.1:11434/v1");
        assert_eq!(config["enabled_providers"], serde_json::json!(["openai", "tt-custom-1", "tt-custom-3", "ollama"]));
        assert!(!env[OPENCODE_INLINE_ENV].contains(FAKE_TOKEN));
        for var in [CUSTOM_BASE_ENV[0], CUSTOM_BASE_ENV[2], OPENAI_BASE_ENV] {
            assert_eq!(env.contains_key(var), var == OPENAI_BASE_ENV, "{var}");
        }
        // Each token only under its own carrier.
        assert_eq!(env[CUSTOM_CARRIER[0]], format!("{FAKE_TOKEN}-custom-1"));
        assert_eq!(env[CUSTOM_CARRIER[2]], format!("{FAKE_TOKEN}-custom-3"));
        assert!(!env.contains_key(CUSTOM_CARRIER[1]));
        // A built-in's picker lists reach only the built-in.
        let hidden = HashMap::from([(Provider::OpenAi, vec!["gpt-x".to_string()])]);
        let eps = [lab(1)];
        let mut env = HashMap::new();
        let set = inject_env_at("opencode", false, false, &on(&["opencode"]), None, &mut env, true, |_| false, proxied_only(BOTH), &eps);
        route_opencode_with(&mut env, &set, None, &Picker { hidden, ..Default::default() }, &eps);
        let config = config_of(&env);
        assert_eq!(config["providers"]["openai"]["models"]["gpt-x"]["disabled"], true);
        assert!(config["providers"].get("tt-custom-1").is_none(), "{config}");
        assert!(config["provider"]["tt-custom-1"]["models"]["qwen3-32b"].get("disabled").is_none());
    }

    #[test]
    fn a_users_own_block_for_a_custom_slot_keeps_it_and_loses_its_token() {
        const BOTH: &[Provider] = &[Provider::OpenAi, Provider::Custom(1)];
        let mine = r#"{"provider":{"tt-custom-1":{"npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://gateway.example.org/v1"}}},"model":"tt-custom-1/x"}"#;
        let (env, _) = routed_opencode(&[lab(1)], proxied_only(BOTH), true, Some(mine));
        let config = config_of(&env);
        assert_eq!(
            config["provider"]["tt-custom-1"],
            serde_json::json!({"npm":"@ai-sdk/openai-compatible","options":{"baseURL":"https://gateway.example.org/v1"}})
        );
        assert_eq!(config["model"], "tt-custom-1/x");
        // Still theirs, so still allowed; the proxy token and base are gone.
        assert_eq!(config["enabled_providers"], serde_json::json!(["openai", "tt-custom-1"]));
        for var in [CUSTOM_CARRIER[0], CUSTOM_TOKEN_ENV[0], CUSTOM_BASE_ENV[0]] {
            assert!(!env.contains_key(var), "{var}");
        }
        assert!(env.contains_key(OPENAI_CARRIER), "the built-in is still routed");
        // OpenCode 2's own block of that name counts as theirs as well.
        let native = r#"{"providers":{"tt-custom-1":{"name":"Mine"}}}"#;
        let (env, _) = routed_opencode(&[lab(1)], proxied_only(&[Provider::Custom(1)]), true, Some(native));
        assert!(!env.contains_key(OPENCODE_INLINE_ENV), "nothing was routed, nothing is restricted: {env:?}");
        assert!(!env.contains_key(CUSTOM_CARRIER[0]) && !env.contains_key(CUSTOM_BASE_ENV[0]));
        // An inline config that is no JSON object is left alone too.
        for broken in ["not json", "[1]", r#"{"provider":"x"}"#] {
            let (env, _) = routed_opencode(&[lab(1)], proxied_only(&[Provider::Custom(1)]), true, Some(broken));
            assert!(env.is_empty(), "{broken}: {env:?}");
        }
    }

    #[test]
    fn only_a_configured_slot_is_a_route_and_only_of_opencode() {
        assert!(routes_with("opencode", &[]).iter().all(|r| !r.provider.is_custom()));
        let routes = routes_with("opencode", &[lab(5), lab(2)]);
        assert_eq!(routes.iter().filter(|r| r.provider.is_custom()).map(|r| r.provider).collect::<Vec<_>>(), [Provider::Custom(2), Provider::Custom(5)]);
        for id in ["claude", "gemini", "codex"] {
            assert_eq!(routes_with(id, &[lab(2)]).len(), routes_of(id).len(), "{id}");
        }
        // With nothing granted for a configured slot (no key), nothing is set.
        let (env, set) = routed_opencode(&[lab(2)], proxied_only(&[]), true, None);
        assert!(set.is_empty() && env.is_empty());
    }

    #[test]
    fn opencode_is_routed_when_only_a_custom_slot_points_at_the_proxy() {
        let with = |config: &str| HashMap::from([(OPENCODE_INLINE_ENV.to_string(), config.to_string())]);
        assert!(opencode_routed(&with(r#"{"provider":{"tt-custom-4":{"options":{"baseURL":"http://127.0.0.1:4242/custom-4"}}}}"#)));
        // Another slot's path, a foreign host, another provider's name.
        assert!(!opencode_routed(&with(r#"{"provider":{"tt-custom-4":{"options":{"baseURL":"http://127.0.0.1:4242/custom-5"}}}}"#)));
        assert!(!opencode_routed(&with(r#"{"provider":{"tt-custom-4":{"options":{"baseURL":"https://llm.example.org/custom-4"}}}}"#)));
        assert!(!opencode_routed(&with(r#"{"provider":{"ollama":{"options":{"baseURL":"http://127.0.0.1:4242/custom-4"}}}}"#)));
        // The routed spawn of a custom slot alone is recognised end to end.
        let (env, _) = routed_opencode(&[lab(6)], proxied_only(&[Provider::Custom(6)]), true, None);
        assert!(opencode_routed(&env));
    }

    #[test]
    fn the_custom_carriers_stay_in_step_with_the_token_variables_and_the_tmux_secrets() {
        assert_eq!(CUSTOM_CARRIER.len(), CUSTOM_TOKEN_ENV.len());
        for (i, route) in CUSTOM_ROUTES.iter().enumerate() {
            let slot = i as u8 + 1;
            assert_eq!(route.provider, Provider::Custom(slot));
            assert_eq!((route.token_var, route.base_var), (CUSTOM_TOKEN_ENV[i], CUSTOM_BASE_ENV[i]));
            assert_eq!(CUSTOM_CARRIER[i], crate::services::agent_exec::carrier_name(CUSTOM_TOKEN_ENV[i]));
            assert!(ENV_VARS.contains(&route.token_var) && CARRIERS.contains(&CUSTOM_CARRIER[i]));
            assert_eq!(carrier_of(route.token_var), CUSTOM_CARRIER[i]);
            assert!(!ENV_VARS.contains(&route.base_var), "the base URL is no carrier target");
            assert!(crate::services::tmux_local::SECRET_ENV.contains(&CUSTOM_CARRIER[i]), "{}", CUSTOM_CARRIER[i]);
            assert!(!crate::services::tmux_local::SECRET_ENV.contains(&route.token_var));
            assert!(!crate::services::tmux_local::SECRET_ENV.contains(&route.base_var));
            assert!(crate::services::agent_exec::targets().contains(&route.token_var), "agent_exec maps the carrier");
            assert_eq!(base_of_carrier(CUSTOM_CARRIER[i]), Some((CUSTOM_BASE_ENV[i], Provider::Custom(slot))));
        }
        // The token variables and carriers are distinct names.
        let mut all: Vec<&str> = ENV_VARS.iter().chain(CARRIERS).chain(CUSTOM_BASE_ENV.iter()).copied().collect();
        let n = all.len();
        all.sort_unstable();
        all.dedup();
        assert_eq!(all.len(), n);
        // `agent_exec` turns a custom carrier into exactly its token variable.
        let env = HashMap::from([(CUSTOM_CARRIER[2].to_string(), "t".to_string())]);
        let mapping = crate::services::agent_exec::mapping(env.iter().map(|(k, v)| (std::ffi::OsStr::new(k), std::ffi::OsStr::new(v))));
        assert_eq!(mapping.set, vec![(std::ffi::OsString::from(CUSTOM_TOKEN_ENV[2]), std::ffi::OsString::from("t"))]);
        assert_eq!(mapping.remove.len(), 1);
    }

    /// Removing a slot revokes every proxy grant it ever got at once: a tab
    /// that started before must never send to an endpoint added under the
    /// same number later.
    #[test]
    fn removing_a_custom_slot_revokes_its_grants_and_only_its_grants() {
        let (_dir, path) = temp_settings();
        // Slot 8: no `api_proxy` test holds grants for it (they share the map).
        let slot = 8;
        let settings = crate::schema::Settings { agent_api_custom_endpoints: Some(vec![lab(slot), lab(1)]), ..Default::default() };
        crate::storage::write_json_atomic(&path, &settings).unwrap();
        let provider = Provider::Custom(slot);
        let old_tab = crate::services::api_proxy::issue_provider_for_test(provider, "p1", "tab-remove-a").unwrap();
        let other_tab = crate::services::api_proxy::issue_provider_for_test(provider, "p1", "tab-remove-b").unwrap();
        let neighbour = crate::services::api_proxy::issue_provider_for_test(Provider::Gemini, "p1", "tab-remove-a").unwrap();
        // A refused key removal (locked keyring) changes nothing, grants included.
        assert!(remove_custom_in(&path, slot, |_| Err("keyring locked".into())).is_err());
        assert!(crate::services::api_proxy::token_live(&old_tab));
        assert_eq!(custom_endpoints_in(&read(&path)).len(), 2);
        // The removal.
        remove_custom_in(&path, slot, |p| {
            assert_eq!(p, provider);
            Ok(())
        })
        .unwrap();
        assert!(!crate::services::api_proxy::token_live(&old_tab));
        assert!(!crate::services::api_proxy::token_live(&other_tab));
        assert!(crate::services::api_proxy::token_live(&neighbour), "another provider's grants stay");
        assert_eq!(custom_endpoints_in(&read(&path)).iter().map(|e| e.slot).collect::<Vec<_>>(), [1]);
        // The slot added again later gets no old token back.
        let fresh = crate::services::api_proxy::issue_provider_for_test(provider, "p1", "tab-remove-a").unwrap();
        assert_ne!(fresh, old_tab);
        assert!(remove_custom_in(&path, 9, |_| Ok(())).is_err(), "a number that is no slot");
        crate::services::api_proxy::revoke_provider(provider);
        crate::services::api_proxy::on_tab_gone("tab-remove-a");
    }

    #[test]
    fn only_a_proxy_base_counts_as_an_opencode_route() {
        let with = |config: &str| HashMap::from([(OPENCODE_INLINE_ENV.to_string(), config.to_string())]);
        assert!(!opencode_routed(&HashMap::new()));
        assert!(!opencode_routed(&with(r#"{"provider":{"ollama":{"options":{"baseURL":"http://127.0.0.1:11434/v1"}}}}"#)));
        assert!(!opencode_routed(&with(r#"{"provider":{"anthropic":{"options":{"baseURL":"https://api.anthropic.com/v1"}}}}"#)));
        assert!(opencode_routed(&with(r#"{"provider":{"google":{"options":{"baseURL":"http://127.0.0.1:4242/gemini/v1beta"}}}}"#)));
        assert!(!opencode_routed(&with("not json")));
    }

    #[test]
    fn codex_resumed_and_forked_conversations_take_keys_but_sign_in_does_not() {
        for args in [vec![], on(&["resume", "session-id"]), on(&["fork", "session-id"]), on(&["--no-daemon", "resume", "session-id"])] {
            assert!(!keyless_subcommand("codex", &args), "{args:?}");
        }
        for args in [on(&["login", "--with-api-key"]), on(&["logout"]), on(&["exec", "prompt"])] {
            assert!(keyless_subcommand("codex", &args), "{args:?}");
        }
    }

    #[test]
    fn status_is_ready_only_for_a_switched_on_cli_with_a_key() {
        let ledger = crate::services::api_usage::Ledger { month: "2026-10".into(), ..Default::default() };
        let s = status_with(true, "keychain", |p| p == Provider::Anthropic, &on(&["claude", "gemini"]), &Default::default(), &Default::default(), &ledger, &[]);
        let cli = |id: &str| s.clis.iter().find(|c| c.id == id).unwrap().clone();
        assert!(cli("claude").ready);
        assert!(!cli("gemini").ready, "on, but no Gemini key");
        assert_eq!(cli("claude").providers, vec!["anthropic"]);
        assert!(s.providers.iter().any(|p| p.id == "anthropic" && p.saved));
        assert!(!s.clis.iter().any(|c| c.id == "vibe"));
        // A CLI of several providers is ready on any one key.
        let s = status_with(true, "keychain", |p| p == Provider::OpenAi, &on(&["opencode"]), &Default::default(), &Default::default(), &ledger, &[]);
        let opencode = s.clis.iter().find(|c| c.id == "opencode").unwrap();
        assert!(opencode.ready);
        assert_eq!(opencode.providers, vec!["anthropic", "gemini", "openai"]);
        assert_eq!(s.providers.len(), 3);
        let json = serde_json::to_value(&s).unwrap();
        assert!(json.get("readable").is_some() && json["clis"][0].get("ready").is_some());
        assert_eq!(json["resetsOn"], "2026-11-01");
    }

    #[test]
    fn status_shows_the_budget_per_provider() {
        use crate::services::api_prices::Charge;
        use crate::services::api_usage::Ledger;
        let mut ledger = Ledger { month: "2026-10".into(), ..Default::default() };
        // `output` tokens billed in full; `usd` the estimate beside them.
        let charge = |model: &str, output: u64, usd: f64, known: bool| Charge {
            model: model.into(),
            known,
            output,
            usd,
            ..Charge::default()
        };
        ledger.add(Provider::Anthropic, &charge("claude-opus-5-5", 12_000, 12.0, true));
        ledger.add(Provider::Anthropic, &charge("claude-new", 8_000, 8.0, false));
        ledger.add(Provider::Gemini, &charge("gemini-2.5-pro", 1_000, 1.0, true));
        ledger.restarted = Some("2026-10-04T12:00:00Z".into());
        let limits = std::collections::BTreeMap::from([("anthropic".to_string(), 20_000)]);
        // An older build's dollar limits: shown only where no token limit is.
        let legacy = std::collections::BTreeMap::from([("anthropic".to_string(), 20.0), ("gemini".to_string(), 7.5)]);
        let s = status_with(true, "vault", |_| true, &on(&["claude", "gemini"]), &limits, &legacy, &ledger, &[]);
        let anthropic = &s.providers[0];
        assert_eq!((anthropic.id, anthropic.limit_tokens, anthropic.budget), ("anthropic", Some(20_000), "reached"));
        assert_eq!(anthropic.billed, 20_000);
        assert!((anthropic.spent_usd - 20.0).abs() < 1e-9);
        assert_eq!(anthropic.legacy_limit_usd, None, "a token limit is set");
        assert_eq!(anthropic.unknown_models, ["claude-new"]);
        // By model, most billed first, input and output kept apart.
        let models: Vec<_> = anthropic.models.iter().map(|m| (m.model.as_str(), m.input, m.output, m.billed)).collect();
        assert_eq!(models, [("claude-opus-5-5", 0, 12_000, 12_000), ("claude-new", 0, 8_000, 8_000)]);
        let gemini = &s.providers[1];
        assert_eq!((gemini.limit_tokens, gemini.budget, gemini.legacy_limit_usd), (None, "noLimit", Some(7.5)));
        assert_eq!(s.ledger_restarted.as_deref(), Some("2026-10-04T12:00:00Z"));
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["providers"][0]["limitTokens"], 20_000);
        assert_eq!(json["providers"][0]["billed"], 20_000);
        assert_eq!(json["providers"][1]["legacyLimitUsd"], 7.5);
        assert_eq!(json["providers"][1]["budget"], "noLimit");
        assert_eq!(json["providers"][0]["models"][0]["cacheRead"], 0);
        assert_eq!(json["providers"][2]["models"], serde_json::json!([]));
        assert_eq!(json["store"], "vault");
        // Claude's only provider is out of budget, Gemini's has no limit:
        // both are blocked; with a limit and room, Gemini is not.
        assert_eq!(budget_blocked_with(&["claude", "gemini"], &[], &limits, &ledger), vec!["claude", "gemini"]);
        let limits = std::collections::BTreeMap::from([("anthropic".to_string(), 50_000), ("gemini".to_string(), 5_000)]);
        assert!(budget_blocked_with(&["claude", "gemini"], &[], &limits, &ledger).is_empty());
    }

    #[test]
    fn ready_clis_ask_the_keychain_only_for_switched_on_clis() {
        let asked = std::cell::RefCell::new(Vec::new());
        let has = |p: Provider| {
            asked.borrow_mut().push(p);
            p == Provider::Anthropic
        };
        assert!(ready_clis_with(&[], &[], has).is_empty());
        assert!(asked.borrow().is_empty(), "nothing switched on, nothing read");
        let ready = ready_clis_with(&on(&["claude", "gemini", "vibe"]), &[], has);
        assert_eq!(ready, vec!["claude"]);
        // Each provider read at most once.
        let mut seen = asked.borrow().clone();
        let before = seen.len();
        seen.sort_by_key(|p| p.id());
        seen.dedup();
        assert_eq!(seen.len(), before);
    }

    #[test]
    fn applies_to_reads_only_the_settings() {
        let mut settings = crate::schema::Settings::default();
        assert!(!applies_to("claude", None, &settings));
        settings.agent_api_key_clis = Some(on(&["claude", "codex", "vibe"]));
        assert!(applies_to("claude", None, &settings));
        assert!(applies_to("/opt/bin/claude", None, &settings));
        assert!(applies_to("codex", None, &settings));
        assert!(!applies_to("vibe", None, &settings), "dropped: no proxy route");
        assert!(!applies_to("gemini", None, &settings));
    }

    #[test]
    fn a_tabs_own_pick_outranks_the_switch() {
        let mut settings = crate::schema::Settings::default();
        // The ＋ menu's API section: the key with the switch off.
        assert!(applies_to("claude", Some(true), &settings));
        assert!(!applies_to("gemini", Some(false), &settings));
        settings.agent_api_key_clis = Some(on(&["claude", "gemini"]));
        // A plain row: the login with the switch on, for its own CLI only.
        assert!(!applies_to("claude", Some(false), &settings));
        assert!(applies_to("gemini", None, &settings));
        // A pick never reaches a CLI the proxy cannot serve.
        assert!(!applies_to("vibe", Some(true), &settings));
        assert_eq!(with_pick(on(&["claude", "gemini"]), "/opt/bin/claude", Some(false)), on(&["gemini"]));
        assert_eq!(with_pick(on(&["gemini"]), "claude", Some(true)), on(&["gemini", "claude"]));
        assert_eq!(with_pick(on(&["claude"]), "claude", Some(true)), on(&["claude"]));
        assert_eq!(with_pick(on(&["claude"]), "bash", Some(false)), on(&["claude"]));
    }
}
