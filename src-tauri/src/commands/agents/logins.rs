//! Logins, API keys, the Claude token and the app-wide agent config layer, as
//! Manage CLIs shows and sets them.

use super::{refine_antigravity_login, sign_in_ways, SignInWays};
use crate::tauri_host::Ctx;

/// Whether Codex is actually running Tabtivity's `SessionStart` hook — the precise
/// path for resuming a tab's *current* conversation. Codex gates user-level hooks
/// behind a one-time trust approval (`/hooks`), and an untrusted one never fires,
/// silently; Tabtivity then falls back to guessing the session from Codex's rollout
/// logs (`services::codex_bind`). The UI reads this to offer the one-click fix.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn codex_hook_status() -> crate::services::agent_session::CodexHookState {
    crate::services::agent_session::codex_hook_state()
}

/// Trust Tabtivity's own Codex hooks in every agent home at once — what `/hooks`
/// would record, in each scope's config rather than only the one tab's. Returns
/// the state afterwards, as [`codex_hook_status`] reports it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn codex_hook_trust() -> crate::services::agent_session::CodexHookState {
    app_core::rt::spawn_blocking(crate::services::agent_session::trust_codex_hooks)
        .await
        .unwrap_or_else(|_| crate::services::agent_session::codex_hook_state())
}

/// How each CLI whose sign-in depends on its version signs in on this host
/// ([`SignInWays`]): what the desktop's sign-in tabs read before they pick
/// `signInLaunch`'s launch. The phone reads the same answer from its status.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_sign_in_ways() -> SignInWays {
    sign_in_ways()
}

/// Whether Claude already trusts `cwd`, i.e. it will NOT open its "Is this a
/// project you created or one you trust?" dialog there.
///
/// The caller is a tab's auto-typed launch line (a flow's opening prompt or
/// slash command), which is submitted with a bare Enter. On that dialog, Enter confirms the highlighted
/// default — `No, exit` — so an agent tab opened in an untrusted folder killed
/// itself on launch. Answering the question is the user's alone; Tabtivity only
/// asks whether the question is coming, and stays quiet when it is.
/// Off the main thread: a `.claude.json` carries a scope's prompt history
/// and grows into the megabytes, and this is asked once per new Claude tab —
/// parsing it inline would jank the window at launch. `sandbox` and
/// `local_only` are accepted for older callers; the answer is the scope
/// home's either way (`services::agent_home`). A tab of a remote project
/// (`remote_host`: `primary` or a worker id; not `local_only`) runs Claude on
/// that host, whose own `.claude.json` answers
/// (`services::remote_transcript::claude_host_folder_trusted`): this machine's
/// trust for a folder at the same path made the tab answer the host's dialog
/// `No, exit` by itself. `host_model`: the tab runs on that machine's own
/// model server, in its `-agent-home-local` home (`local_runtime::host_spawn`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_folder_trusted(
    cwd: String,
    project_id: Option<String>,
    sandbox: Option<bool>,
    local_only: Option<bool>,
    remote_host: Option<String>,
    host_model: Option<bool>,
    ctx: Ctx,
) -> bool {
    let _ = sandbox;
    if let (Some(project), false) = (project_id.as_deref(), local_only == Some(true)) {
        let pool = ctx.get::<crate::services::remote::RemotePoolState>();
        let host = remote_host.as_deref().unwrap_or(crate::services::remote::PRIMARY_HOST);
        if let Some(trusted) = crate::services::remote_transcript::claude_host_folder_trusted(pool, project, host, host_model == Some(true)).await {
            return trusted;
        }
    }
    app_core::rt::spawn_blocking(move || {
        crate::services::sandbox::claude_folder_trusted(&cwd, project_id.as_deref())
    })
    .await
    .unwrap_or(false)
}

/// Every CLI's shared login as the Manage CLIs panel shows it
/// (`services::agent_auth`). Never a token.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_logins() -> Vec<crate::services::agent_auth::LoginStatus> {
    let mut logins = agent_logins_stored().await;
    refine_antigravity_login(&mut logins).await;
    logins
}

/// [`agent_logins`] as the stores hold them, before Antigravity's own say.
async fn agent_logins_stored() -> Vec<crate::services::agent_auth::LoginStatus> {
    app_core::rt::spawn_blocking(|| {
        let mut logins = crate::services::agent_auth::status();
        // Which CLIs start on a stored API key: read here, not in
        // `agent_auth::status_in`, whose tests stay keyring-free. With no CLI
        // switched on this reads no keychain entry at all.
        let ready = crate::services::agent_api_keys::ready_clis();
        // The ones a key could run, switched on or not: the ＋ menu's API
        // section. Only providers with a limit set are looked up.
        let keyable = crate::services::agent_api_keys::keyable_clis();
        // Of both, the ones whose provider is out of budget this month (or
        // has no limit): their keyed tabs are refused.
        let mut either = ready.clone();
        either.extend(keyable.iter().copied().filter(|id| !ready.contains(id)));
        let blocked = crate::services::agent_api_keys::budget_blocked_clis(&either);
        for login in &mut logins {
            login.api_key = ready.contains(&login.id.as_str());
            login.api_key_saved = keyable.contains(&login.id.as_str());
            login.api_budget_reached = blocked.contains(&login.id.as_str());
        }
        logins
    })
    .await
    .unwrap_or_default()
}

/// The provider API keys and the CLIs switched on for them
/// (`services::agent_api_keys`), for Manage CLIs. Never a key.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_keys_status() -> Result<crate::services::agent_api_keys::ApiKeyStatus, String> {
    app_core::rt::blocking("agent", crate::services::agent_api_keys::status).await
}

/// The pending "the API proxy's remembered port is taken" notice
/// (`services::api_proxy_port`), if the last start left one. Cheap: one small
/// file, no keychain.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn api_proxy_port_notice() -> Option<crate::services::api_proxy_port::PortNotice> {
    crate::services::api_proxy_port::read_notice()
}

/// The user saw the notice: forget it.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn api_proxy_port_notice_ack() {
    crate::services::api_proxy_port::ack_notice();
}

fn api_key_provider(provider: &str) -> Result<crate::services::agent_api_keys::Provider, String> {
    crate::services::agent_api_keys::Provider::from_id(provider)
        .ok_or_else(|| format!("unknown API key provider: {provider}"))
}

/// What saving a key came to: saved, or an Anthropic key that is not scoped
/// to a workspace and could not be given one by itself — nothing is saved
/// until the user picks one of `workspaces` (or types an id, when the key
/// could list none) and saves again with it.
#[derive(Debug, serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ApiKeySave {
    Saved,
    PickWorkspace { workspaces: Vec<crate::services::api_proxy::Workspace> },
}

/// Save `provider`'s API key in the OS keychain, with the workspace an
/// Anthropic key that is not scoped to one names (`workspace`, or the only
/// one it lists). A locked or missing keyring refuses (its own message);
/// there is no other place a key is kept. A key is only saved beside a
/// monthly token limit (`Settings::agent_api_token_limits`, written first by
/// Manage CLIs): refused without one. A key the provider refuses
/// (`api_proxy::check_key`) is not saved.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_key_set(provider: String, key: String, workspace: Option<String>) -> Result<ApiKeySave, String> {
    use crate::services::api_proxy::KeyCheck;
    let provider = api_key_provider(&provider)?;
    app_core::rt::try_blocking("agent", move || crate::services::agent_api_keys::require_limit(provider)).await?;
    let key = key.trim().to_string();
    let workspace = workspace.map(|w| w.trim().to_string()).filter(|w| !w.is_empty());
    let workspace = match crate::services::api_proxy::check_key(provider, &key, workspace.as_deref()).await? {
        KeyCheck::Save { workspace } => workspace,
        KeyCheck::PickWorkspace(workspaces) => return Ok(ApiKeySave::PickWorkspace { workspaces }),
    };
    app_core::rt::try_blocking("agent", move || {
        crate::services::agent_api_keys::set_key(provider, Some(&key), workspace.as_deref())
    })
    .await?;
    Ok(ApiKeySave::Saved)
}

/// Remove `provider`'s API key (and its workspace) from the OS keychain. A
/// custom endpoint's slot is refused: dropping only its key would leave an
/// endpoint that can never run, so the UI's Remove goes through
/// `agent_api_custom_endpoint_remove` (key, endpoint and limit together).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_key_clear(provider: String) -> Result<(), String> {
    let provider = api_key_provider(&provider)?;
    if provider.is_custom() {
        return Err("a custom endpoint's key is removed together with the endpoint: use Remove endpoint".into());
    }
    app_core::rt::try_blocking("agent", move || crate::services::agent_api_keys::set_key(provider, None, None))
        .await
}

/// Add a custom OpenAI-compatible endpoint for OpenCode
/// (`agent_api_keys::add_custom`): checks the base URL and the key against
/// `GET <base>/models`, picks the slot, saves the endpoint, its monthly token
/// limit (`limitTokens`, billed tokens) and the key (keychain only). The
/// answer is the saved endpoint, its model list possibly empty.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_custom_endpoint_add(
    label: String,
    base_url: String,
    key: String,
    limit_tokens: u64,
) -> Result<crate::schema::settings::CustomEndpoint, String> {
    crate::services::agent_api_keys::add_custom(label, base_url, key, limit_tokens).await
}

/// Remove custom endpoint `slot`: its key, the endpoint and its limit.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_custom_endpoint_remove(slot: u8) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_api_keys::remove_custom(slot)).await
}

/// Fetch custom endpoint `slot`'s model list again with its stored key.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_api_custom_endpoint_refresh_models(
    slot: u8,
) -> Result<crate::schema::settings::CustomEndpoint, String> {
    crate::services::agent_api_keys::refresh_custom(slot).await
}

/// Copy this computer's login files for `id` into Tabtivity's store — the one
/// safe direction — and link them into every agent home. Returns how many
/// files were taken.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_import(id: String) -> Result<usize, String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_auth::import_from_user_home(&id))
        .await
}

/// Forget the shared login of `id` everywhere.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_sign_out(id: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_auth::sign_out(&id)).await
}

/// Claude's saved long-lived token (`services::claude_token`): whether one is
/// saved and in use. Never the token.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_token_status() -> Result<crate::services::claude_token::ClaudeTokenStatus, String> {
    app_core::rt::try_blocking("agent", || Ok(crate::services::claude_token::status())).await
}

/// Run `claude doctor` in the probe home and read its "API connectivity"
/// section (`services::claude_doctor`): whether the API answers from this
/// machine, with the HTTP status or the error, or why nothing was tested.
/// A Claude older than 2.1.331 prints no such section (`verdict: missing`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_api_check() -> Result<crate::services::claude_doctor::ApiCheck, String> {
    crate::services::claude_doctor::check().await
}

/// Save a token `claude setup-token` printed (pasted by the user).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_token_save(token: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::claude_token::save(&token)).await
}

/// Forget the saved token.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claude_token_clear() -> Result<(), String> {
    app_core::rt::try_blocking("agent", crate::services::claude_token::clear).await
}

/// Sign OpenCode out of one scope whose database the startup sweep flagged as
/// holding a `wellknown` source (`agent_auth::sign_out_scope`).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_scope_sign_out(scope: String) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_auth::sign_out_scope(&scope)).await
}

/// On a hosted server: run `id`'s agents on the administrator's API key
/// (`on`) or on the user's own login (hosted plan §5.2). The user's own
/// choice, per CLI; refused off a server, for a CLI that takes no key by
/// environment, and (switching on) when no key is on offer.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_login_use_admin_key(id: String, on: bool) -> Result<(), String> {
    app_core::rt::try_blocking("agent", move || crate::services::server::agent_keys::choose(&id, on))
        .await
}

/// The Tabtivity-wide agent config layer (`services::agent_global`): where it is
/// and how many files it holds.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_status() -> Result<crate::services::agent_global::LayerStatus, String> {
    app_core::rt::blocking("agent", crate::services::agent_global::status).await
}

/// Fill the Tabtivity-wide layer from the user's own `~/.claude`, `~/.codex` and
/// `~/.gemini`; every agent home picks it up at its next tab start.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_import() -> Result<crate::services::agent_global::ImportReport, String> {
    app_core::rt::blocking("agent", crate::services::agent_global::import_from_user_home).await?
        .map_err(|e| e.to_string())
}

/// The first-start question of a fresh install (`services::agent_import_offer`):
/// whether it is open, and which logins and config folders this computer
/// holds to import. Names only, never a login's content.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_import_offer() -> Result<crate::services::agent_import_offer::Offer, String> {
    app_core::rt::blocking("agent", crate::services::agent_import_offer::offer).await
}

/// The user's answer to it: import the ticked logins (registry ids) and, with
/// `config`, the config layer. Closes the question whatever was ticked.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_import_offer_answer(
    logins: Vec<String>,
    config: bool,
) -> Result<crate::services::agent_import_offer::Outcome, String> {
    app_core::rt::try_blocking("agent", move || crate::services::agent_import_offer::answer(&logins, config))
        .await
}

/// The Manage CLIs switch for Codex auto-review in the Tabtivity-wide layer;
/// every Codex tab picks it up at its next start.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_set_codex_auto_review(enabled: bool) -> Result<(), String> {
    app_core::rt::blocking("agent", move || crate::services::agent_global::set_codex_auto_review(enabled))
        .await?
        .map_err(|e| e.to_string())
}

/// The Manage CLIs switch for OpenCode's cache warming in the Tabtivity-wide
/// layer; every OpenCode tab picks it up at its next start.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_set_opencode_warming(enabled: bool) -> Result<(), String> {
    app_core::rt::blocking("agent", move || crate::services::agent_global::set_opencode_warming(enabled))
        .await?
        .map_err(|e| e.to_string())
}

/// Open the Tabtivity-wide layer's folder in the file manager, creating it first.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn agent_global_open() -> Result<(), String> {
    app_core::rt::try_blocking("agent", || {
        let dir = crate::services::agent_global::ensure_dir().map_err(|e| e.to_string())?;
        opener::open(&dir).map_err(|e| e.to_string())
    })
    .await
}
