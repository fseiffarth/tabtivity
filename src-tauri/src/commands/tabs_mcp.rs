//! The user's half of tab messaging (`services::tabs_mcp`): list a scope's
//! messages for the cockpit's Messages fold and the hover card, hand the
//! Deliver button and the per-project idle wake the host's fixed
//! [`tabs_mcp::NOTICE`] with the tab's schedule target, take the user's own
//! posts (`kind` user) and the board's Stop, clear a scope's mailbox, run the
//! helper requests, and store the wake opt-in. All `core`: the lane is served
//! by the window and by a server daemon (`Runtime::serves_tabs`), so its state
//! lives where the agents run and nothing crosses the phone. A browser on a
//! desktop's Mobile host gets an empty view and changes nothing ([`served`]):
//! the window holds that desktop's mailboxes. The service rings
//! `tabs-mcp-changed` through the hook installed here.
//!
//! Several browser pages may show one daemon. Every claim of a notice (wake,
//! helper pass, print) is made once in the backend, and each live helper's
//! terminal is run by one page ([`hosts_helper`]).
//!
//! What may reach a prompt is the notice and nothing else: no message text,
//! sender label or anything an agent chose. The window queues it through the
//! scheduler's idle gate (`queuePromptForTab`).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use app_core::sync::LockExt;
use app_core::{Caller, ClientId, CoreCtx};
use serde::Serialize;
use serde_json::Value;

use crate::services::tab_helpers::{self, Decision, HelperView};
use crate::services::tabs_mcp::{self, BoardState, ChangedView, MessageView};

/// The `projects.json` key of the per-project idle wake (absent = off). Never
/// copied into the project tree: authority stays in the registry.
pub const WAKE_KEY: &str = "tab_messages_wake";

/// Whether `caller` reaches the lane of this process: the window always; a
/// browser client only where this process grants the lane itself (a server
/// daemon) — on a desktop's Mobile host the mailboxes are the window's.
fn served(caller: &Caller, runtime: Option<&crate::services::root_mcp::Runtime>) -> bool {
    !matches!(caller, Caller::Client(_)) || runtime.is_some_and(|r| r.serves_tabs())
}

/// [`served`] for `scope`, which a reserved one (root, the assistant) never is.
fn lane(ctx: &CoreCtx, scope: &str) -> bool {
    lane_in(&ctx.caller, crate::services::root_mcp::runtime(), scope)
}

fn lane_in(caller: &Caller, runtime: Option<&crate::services::root_mcp::Runtime>, scope: &str) -> bool {
    !crate::storage::is_reserved_scope(scope) && served(caller, runtime)
}

/// The client that runs each launched helper's terminal, by helper id: the
/// first to ask for its launch, for as long as the helper lives. Ids are never
/// reused.
fn helper_hosts() -> &'static Mutex<HashMap<String, ClientId>> {
    static HOSTS: OnceLock<Mutex<HashMap<String, ClientId>>> = OnceLock::new();
    HOSTS.get_or_init(Default::default)
}

/// Claim helper `id` for `caller`; whether it is the one that runs it. The
/// host's own work ([`Caller::System`]) always is.
fn claim_helper(id: &str, caller: &Caller) -> bool {
    let Some(client) = caller.client() else { return true };
    helper_hosts().lock_ok().entry(id.to_string()).or_insert_with(|| client.clone()) == client
}

/// A browser page is gone for good: what it claimed is free again, so a helper
/// it never got to start is run by the next page that asks.
pub fn helper_client_gone(client: &ClientId) {
    helper_hosts().lock_ok().retain(|_, host| host != client);
}

/// Whether `caller` runs helper `id`: only then may its pass claim a notice for
/// the helper's own pane, which no other page has.
fn hosts_helper(id: &str, caller: &Caller) -> bool {
    caller.client().is_none_or(|client| helper_hosts().lock_ok().get(id) == Some(client))
}

/// The helper requests this window's backend holds, oldest first: with a
/// scope, that project's (its file is read when it was not yet, so an ended
/// helper is still listed after a restart); without, every scope loaded so
/// far, for the approval card. The label and task are the asking agent's:
/// plain text. Never carries what launches a helper.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_helper_requests(ctx: crate::tauri_host::Ctx, scope: Option<String>) -> Result<Vec<HelperView>, String> {
    if !served(&ctx.caller, crate::services::root_mcp::runtime()) || scope.as_deref().is_some_and(crate::storage::is_reserved_scope) {
        return Ok(Vec::new());
    }
    app_core::rt::spawn_blocking(move || tab_helpers::list(&crate::storage::state_dir(), scope.as_deref(), crate::clock::now_ms()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(str::to_string)
}

/// The user's decision on pending helper `id`: Approve (with the card's
/// changes to `cli` and `model`, checked as a request is) or Reject. The
/// asking tab hears of it in its inbox. `not_found` when it is not waiting,
/// `invalid` for a CLI that is not installed or a model that CLI cannot take,
/// `limit` when too many helpers run, `unavailable` when its file refuses.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_helper_decide(ctx: crate::tauri_host::Ctx, id: String, approve: bool, cli: Option<String>, model: Option<String>) -> Result<HelperView, String> {
    if !served(&ctx.caller, crate::services::root_mcp::runtime()) { return Err("not_found".into()); }
    app_core::rt::spawn_blocking(move || {
        let installed = |cli: &str| crate::services::agent_registry::binary_is_installed(cli);
        let discovered = |cli: &str| crate::services::agent_defaults::discovered_models(cli);
        let deps = tab_helpers::Deps { installed: &installed, discovered: &discovered };
        let decision = Decision { approve, cli, model };
        tab_helpers::decide(&crate::storage::state_dir(), &id, &decision, &deps, crate::clock::now_ms())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(str::to_string)
}

/// End a live helper (its row's End). `not_found` unless it is live.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_helper_end(ctx: crate::tauri_host::Ctx, id: String) -> Result<HelperView, String> {
    if !served(&ctx.caller, crate::services::root_mcp::runtime()) { return Err("not_found".into()); }
    app_core::rt::spawn_blocking(move || tab_helpers::end(&crate::storage::state_dir(), &id, crate::clock::now_ms()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(str::to_string)
}

/// What a window or page runs for a live helper.
#[derive(Debug, Serialize)]
pub struct HelperLaunch {
    #[serde(flatten)]
    pub launch: tab_helpers::session::Launch,
    /// Another client runs it: attach to its terminal to look, never spawn.
    pub attach: bool,
}

/// What the window spawns for live helper `id` (its pane runs it hidden, like
/// a background tab, but it is no tab): the registry binary, the host's
/// arguments, the launch uid and the project folder, built from the helper's
/// own record. The first client to ask runs it; another is told to attach.
/// `not_found` unless it is live.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_helper_launch(ctx: crate::tauri_host::Ctx, id: String) -> Result<HelperLaunch, String> {
    if !served(&ctx.caller, crate::services::root_mcp::runtime()) { return Err("not_found".into()); }
    let asked = id.clone();
    let launch = app_core::rt::spawn_blocking(move || tab_helpers::session::launch(&crate::storage::state_dir(), &asked))
        .await
        .map_err(|e| e.to_string())?
        .map_err(str::to_string)?;
    Ok(HelperLaunch { attach: !claim_helper(&id, &ctx.caller), launch })
}

/// A notice for one side of a helper pair: the saved tab of the asker's
/// schedule target, or the helper's own pane.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HelperNotice {
    /// The asker's schedule target, or the helper id when `helper` is set.
    pub target_id: String,
    pub helper: bool,
}

/// What the window does after a helper pass: the fixed notice and where to type it.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HelperTickView {
    pub notice: &'static str,
    pub deliveries: Vec<HelperNotice>,
}

/// The host's pass over `scope`'s live helpers, asked on every change of the
/// lane: stores each enrolled helper's task, posts the `done` / `failed`
/// events, and claims a notice for a helper or its asker with a new message
/// from the other (the project's wake switched off too: the approval covers
/// both ways). Depth is kept and Stop holds it; the window types only the
/// notice, through each target's idle gate.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_helper_tick(ctx: crate::tauri_host::Ctx, scope: String) -> Result<HelperTickView, String> {
    if !lane(&ctx, &scope) { return Ok(HelperTickView { notice: tabs_mcp::NOTICE, deliveries: Vec::new() }); }
    let caller = ctx.caller.clone();
    app_core::rt::spawn_blocking(move || helper_tick_in(&crate::storage::state_dir(), &scope, &|id| hosts_helper(id, &caller)))
        .await
        .map_err(|e| e.to_string())
}

fn helper_tick_in(state: &std::path::Path, scope: &str, mine: &dyn Fn(&str) -> bool) -> HelperTickView {
    let mut view = HelperTickView { notice: tabs_mcp::NOTICE, deliveries: Vec::new() };
    if !tabs_mcp::enabled_in(&state.join("settings.json")) { return view; }
    view.deliveries = tabs_mcp::helper_tick(state, scope, mine).deliveries.into_iter()
        .filter_map(|d| {
            let target_id = if d.helper { Some(d.tab) } else { schedule_target_in(state, scope, &d.tab) };
            target_id.map(|target_id| HelperNotice { target_id, helper: d.helper })
        })
        .collect();
    view
}

/// Store the per-project switch that lets helpers start without a card in
/// `projects.json` (off removes the key: absent = off). Never mirrored into
/// the project's own `project.json`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_tab_helpers_auto(project_id: String, on: bool) -> Result<(), String> {
    crate::services::project_registry::patch_project_entry(&project_id, |entry| {
        if on { entry.extra.insert(tab_helpers::AUTO_KEY.into(), Value::Bool(true)); } else { entry.extra.remove(tab_helpers::AUTO_KEY); }
        Ok(())
    })
}

/// Called once from the listener start of the window or a server daemon
/// (`commands::root_mcp`).
pub fn install_change_hook(ctx: &CoreCtx) {
    let ctx = ctx.clone();
    tabs_mcp::set_change_hook(Box::new(move || {
        ctx.emit(tabs_mcp::CHANGED_EVENT, ());
    }));
}

/// What the window queues: the host's notice for one tab's schedule target.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub notice: &'static str,
    pub schedule_target_id: String,
}

/// The wake's claims for one scope: the notice and the schedule targets to
/// queue it for (empty when the opt-in is off or nothing new is unread).
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Wake {
    pub notice: &'static str,
    pub schedule_target_ids: Vec<String>,
}

/// What the window queues after the user's post: the notice, through the
/// idle gate of each live recipient's schedule target. The user's text is
/// stored and read by the tabs through their inbox; it is never typed.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Post {
    pub notice: &'static str,
    pub schedule_target_ids: Vec<String>,
}

/// `scope`'s messages, oldest first: all of them, or those the saved tab
/// `tab_id` sent or received. Shown as plain text, marked as written by the
/// sending agent.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_traffic(ctx: crate::tauri_host::Ctx, scope: String, tab_id: Option<String>) -> Result<Vec<MessageView>, String> {
    if !lane(&ctx, &scope) { return Ok(Vec::new()); }
    app_core::rt::spawn_blocking(move || tabs_mcp::traffic(&scope, tab_id.as_deref()))
        .await
        .map_err(|e| e.to_string())?
        .map_err(str::to_string)
}

/// The user's Deliver click: the notice and the tab's schedule target, which
/// the window queues through the idle gate. `off` when the lane is switched
/// off, `nothing_unread` when the tab has no unread message it can read,
/// `not_found` when the tab is not open or its schedule target is gone.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_deliver(ctx: crate::tauri_host::Ctx, scope: String, tab_id: String) -> Result<Delivery, String> {
    if !lane(&ctx, &scope) { return Err("not_found".into()); }
    app_core::rt::spawn_blocking(move || {
        deliver_in(&crate::storage::state_dir(), &scope, &tab_id, &crate::services::root_mcp::session_alive)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn deliver_in(state: &std::path::Path, scope: &str, tab_id: &str, alive: &dyn Fn(&str) -> bool) -> Result<Delivery, String> {
    if !tabs_mcp::enabled_in(&state.join("settings.json")) { return Err("off".into()); }
    let schedule_target_id = schedule_target_in(state, scope, tab_id).ok_or("not_found")?;
    tabs_mcp::deliver_claim_in(state, scope, tab_id, alive)?;
    Ok(Delivery { notice: tabs_mcp::NOTICE, schedule_target_id })
}

/// The schedule target of saved tab `tab_id` of `scope` (its
/// `scheduleTargetId`), read under the workspace's shared lock.
fn schedule_target_in(state: &std::path::Path, scope: &str, tab_id: &str) -> Option<String> {
    let path = crate::services::mobile_control::headless::session_file(state, scope);
    let tab = crate::services::workspace::read_tab_in(&path, tab_id, || Ok(())).ok()?;
    tab.extra.get("scheduleTargetId").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The user posts into the lane (`kind` user): to one live tab (`to_tab_id`,
/// a saved tab id) or, without it, to the board once per class that has live
/// members. Leaves a notice out for every live recipient exactly as Deliver
/// does, and a person's post starts their rounds over and ends a Stop.
/// `off`, `invalid`, `too_large`, `not_found` (no live tab fits),
/// `inbox_full` or `unavailable` otherwise.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_post(ctx: crate::tauri_host::Ctx, scope: String, to_tab_id: Option<String>, text: String) -> Result<Post, String> {
    if !lane(&ctx, &scope) { return Err("not_found".into()); }
    app_core::rt::spawn_blocking(move || {
        post_in(&crate::storage::state_dir(), &scope, to_tab_id.as_deref(), &text, &crate::services::root_mcp::session_alive)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn post_in(state: &std::path::Path, scope: &str, to: Option<&str>, text: &str, alive: &dyn Fn(&str) -> bool) -> Result<Post, String> {
    if !tabs_mcp::enabled_in(&state.join("settings.json")) { return Err("off".into()); }
    tabs_mcp::check_text(text).map_err(str::to_string)?;
    let posted = tabs_mcp::post_user(state, scope, to, text, tabs_mcp::Now::real(), alive).map_err(str::to_string)?;
    let schedule_target_ids = posted.tabs.iter().filter_map(|tab| schedule_target_in(state, scope, tab)).collect();
    Ok(Post { notice: tabs_mcp::NOTICE, schedule_target_ids })
}

/// The board's round counter and Stop for `scope`, and whether its mailbox
/// can be read at all (when it cannot, the window offers Clear).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_board(ctx: crate::tauri_host::Ctx, scope: String) -> Result<BoardState, String> {
    if !lane(&ctx, &scope) { return Err("unavailable".into()); }
    app_core::rt::spawn_blocking(move || {
        tabs_mcp::board_state_in(&crate::storage::state_dir(), &scope, &crate::services::root_mcp::session_alive)
    })
    .await
    .map_err(|e| e.to_string())
}

/// What each live tab of `scope` changed and has not committed, for the
/// Board's overlap warnings (the reading `tabs_files` uses: cached about ten
/// seconds per tab, three seconds for the whole call). A tab without a
/// reading is absent. Asked while the Board is on screen, never in the
/// background.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_changed(ctx: crate::tauri_host::Ctx, scope: String) -> Result<ChangedView, String> {
    if !lane(&ctx, &scope) { return Err("unavailable".into()); }
    app_core::rt::spawn_blocking(move || {
        tabs_mcp::changed_overview(&crate::storage::state_dir(), &scope, &crate::services::root_mcp::session_alive)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Stop (`hold` true) or Resume (false) the automatic turns of `scope`: no
/// wake and no helper delivery is claimed while held; messages keep flowing.
/// The user typing into one of its tabs, or posting, resumes it too.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_hold(ctx: crate::tauri_host::Ctx, scope: String, hold: bool) -> Result<(), String> {
    if !lane(&ctx, &scope) { return Err("unavailable".into()); }
    app_core::rt::spawn_blocking(move || tabs_mcp::set_hold(&crate::storage::state_dir(), &scope, hold))
        .await
        .map_err(|e| e.to_string())
}

/// Empty `scope`'s mailbox (the fold's Clear). How many messages went.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_clear(ctx: crate::tauri_host::Ctx, scope: String) -> Result<usize, String> {
    if !lane(&ctx, &scope) { return Err("unavailable".into()); }
    app_core::rt::spawn_blocking(move || tabs_mcp::purge_scope(&scope)).await.map_err(|e| e.to_string())
}

/// The per-project idle wake's claim (plan step 7), asked by the window's
/// `TabMessagesHost` on every change: re-reads the opt-in and the switch,
/// then claims one wake per unread batch per listed tab (12 per tab per hour).
/// The window queues the notice for each target returned, and nothing else.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_wake_claim(ctx: crate::tauri_host::Ctx, scope: String) -> Result<Wake, String> {
    if !lane(&ctx, &scope) { return Ok(Wake { notice: tabs_mcp::NOTICE, schedule_target_ids: Vec::new() }); }
    app_core::rt::spawn_blocking(move || {
        wake_in(&crate::storage::state_dir(), &scope, wake_enabled(&scope), &crate::services::root_mcp::session_alive)
    })
        .await
        .map_err(|e| e.to_string())
}

/// Whether `scope`'s registry entry opts in to the wake. Unreadable is off.
fn wake_enabled(scope: &str) -> bool {
    crate::services::remote::project_entry(scope).is_ok_and(|entry| wake_opted_in(&entry.extra))
}

fn wake_opted_in(extra: &std::collections::HashMap<String, Value>) -> bool {
    extra.get(WAKE_KEY).and_then(Value::as_bool).unwrap_or(false)
}

fn wake_in(state: &std::path::Path, scope: &str, opted_in: bool, alive: &dyn Fn(&str) -> bool) -> Wake {
    let mut wake = Wake { notice: tabs_mcp::NOTICE, schedule_target_ids: Vec::new() };
    if !opted_in || !tabs_mcp::enabled_in(&state.join("settings.json")) { return wake; }
    wake.schedule_target_ids = tabs_mcp::wake_claims_in(state, scope, tabs_mcp::Now::real(), alive)
        .iter()
        .filter_map(|tab| schedule_target_in(state, scope, tab))
        .collect();
    wake
}

/// The user typed into tab PTY `id` (desktop or phone; the window reports it
/// only while some project opts in to the wake): its woken turn, if any, is
/// over, so what it sends next may wake its recipient again.
/// Async over a blocking body: it takes the store's lock, which another call
/// may hold while it patches the mailbox file.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn tabs_mcp_human_input(ctx: crate::tauri_host::Ctx, id: String) {
    let id = crate::commands::terminal::pty_id_for(&ctx, ctx.get::<crate::terminal::RegistryState>(), id);
    let _ = app_core::rt::spawn_blocking(move || tabs_mcp::human_input(&id)).await;
}

/// Store the per-project wake opt-in in `projects.json` (off removes the key:
/// absent = off). Never mirrored into the project's own `project.json`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn set_project_tab_messages_wake(project_id: String, on: bool) -> Result<(), String> {
    crate::services::project_registry::patch_project_entry(&project_id, |entry| {
        if on { entry.extra.insert(WAKE_KEY.into(), Value::Bool(true)); } else { entry.extra.remove(WAKE_KEY); }
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(id: &str) -> Caller {
        Caller::Client(ClientId::new(id))
    }

    #[test]
    fn a_browser_reaches_the_lane_only_where_this_process_serves_it() {
        let runtime = |serves_root| crate::services::root_mcp::Runtime {
            port: 1, serves_root, serves_markup: true, serves_web: false, generation: "test-generation".into(),
        };
        assert!(served(&page("web-1"), Some(&runtime(true))), "a server daemon");
        assert!(!served(&page("web-1"), Some(&runtime(false))), "a desktop's Mobile host: the window holds the mailboxes");
        assert!(!served(&page("web-1"), None), "no listener");
        assert!(served(&Caller::Local(ClientId::main()), None), "the window, as before");
        // A user's browser never names a reserved scope's mailbox.
        let daemon = runtime(true);
        assert!(lane_in(&page("web-1"), Some(&daemon), "a-project"));
        for reserved in ["root", "assistant"] {
            assert!(!lane_in(&page("web-1"), Some(&daemon), reserved), "{reserved}");
        }
    }

    #[test]
    fn a_helper_is_run_by_the_first_client_that_asks_alone() {
        let (one, two) = (page("web-1"), page("web-2"));
        assert!(!hosts_helper("h_claims", &one), "nobody runs it before a launch");
        assert!(claim_helper("h_claims", &one));
        assert!(!claim_helper("h_claims", &two), "the second page attaches");
        assert!(claim_helper("h_claims", &one), "the same page asking again");
        assert!(hosts_helper("h_claims", &one) && !hosts_helper("h_claims", &two));
        helper_client_gone(&ClientId::new("web-1"));
        assert!(claim_helper("h_claims", &two), "its page is gone: the next one runs it");
        assert!(claim_helper("h_claims", &Caller::System) && hosts_helper("h_claims", &Caller::System));
    }

    #[test]
    fn the_wake_opt_in_is_a_true_bool_only() {
        let mut extra = std::collections::HashMap::new();
        assert!(!wake_opted_in(&extra), "absent is off");
        extra.insert(WAKE_KEY.to_string(), Value::String("true".into()));
        assert!(!wake_opted_in(&extra), "a string is off");
        extra.insert(WAKE_KEY.to_string(), Value::Bool(true));
        assert!(wake_opted_in(&extra));
    }

    #[test]
    fn deliver_and_wake_carry_the_notice_and_nothing_else() {
        let state = tempfile::tempdir().unwrap();
        std::fs::write(state.path().join("settings.json"), "{}").unwrap();
        // No message: nothing to deliver, nothing to wake.
        assert_eq!(deliver_in(state.path(), "p", "t1", &|_| true), Err("not_found".to_string()), "no saved tab");
        let wake = wake_in(state.path(), "p", true, &|_| true);
        assert_eq!(wake.notice, tabs_mcp::NOTICE);
        assert!(wake.schedule_target_ids.is_empty());
        // Opted out: nothing is claimed.
        assert!(wake_in(state.path(), "p", false, &|_| true).schedule_target_ids.is_empty());
        // The serialized shapes carry the fixed notice under fixed keys.
        let json = serde_json::to_value(Delivery { notice: tabs_mcp::NOTICE, schedule_target_id: "s".into() }).unwrap();
        assert_eq!(json, serde_json::json!({"notice": tabs_mcp::NOTICE, "scheduleTargetId": "s"}));
    }

    #[test]
    fn the_users_post_is_checked_and_needs_a_live_tab() {
        let state = tempfile::tempdir().unwrap();
        std::fs::write(state.path().join("settings.json"), "{}").unwrap();
        let post = |to: Option<&str>, text: &str| post_in(state.path(), "p", to, text, &|_| true);
        assert_eq!(post(None, "  "), Err("invalid".to_string()));
        assert_eq!(post(None, &"x".repeat(tabs_mcp::MAX_TEXT_CHARS + 1)), Err("too_large".to_string()));
        assert_eq!(post(Some("t1"), "hello"), Err("not_found".to_string()), "no live tab");
        assert_eq!(post(None, "hello"), Err("not_found".to_string()), "no live tab on the board either");
        std::fs::write(state.path().join("settings.json"), r#"{"tabs_mcp": false}"#).unwrap();
        assert_eq!(post(None, "hello"), Err("off".to_string()));
        let json = serde_json::to_value(Post { notice: tabs_mcp::NOTICE, schedule_target_ids: vec!["s".into()] }).unwrap();
        assert_eq!(json, serde_json::json!({"notice": tabs_mcp::NOTICE, "scheduleTargetIds": ["s"]}));
    }

    #[test]
    fn switched_off_delivers_nothing() {
        let state = tempfile::tempdir().unwrap();
        std::fs::write(state.path().join("settings.json"), r#"{"tabs_mcp": false}"#).unwrap();
        assert_eq!(deliver_in(state.path(), "p", "t1", &|_| true), Err("off".to_string()));
    }
}
