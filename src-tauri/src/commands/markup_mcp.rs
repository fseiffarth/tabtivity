//! The view's half of the markup MCP (`services::markup_mcp`), run in the
//! process that serves the lane — the window, or a server daemon for its
//! browser client and phone (`mobile_control::host::markup_here`): list a
//! markup's open asks from every tab (`docs/markup_objects_plan.md` §2.4),
//! answer one (the prompt is built here; the caller queues it for the asking
//! tab, `scheduleTargetId` of the answer, and reopens the ask with the
//! answer's receipt when queueing fails) or dismiss it. Payloads are
//! camelCase; errors are wire codes (`superseded`, `answered`, `gone`,
//! `invalid_answer`, `invalid_target`, `markup_failed`). The services ring
//! `markup-mcp-changed` and `markups-changed` through the hooks installed
//! here, so they stay context-free.
//!
//! **Two processes.** A tab's asks live in the process that spawned it: the
//! window, or the Mobile host for a tab it started with no window open
//! (`docs/headless_mcp_plan.md`, phase 1b). The window's commands below read
//! its own asks and then its peer's — the Mobile host's, over the admin
//! socket ([`use_host_peer`], `AdminRequest::Markup*`) — and merge; an
//! answer, reopen or dismissal goes to whichever process holds the ask. The
//! host and a server daemon set no peer and answer from their own store
//! (the host's phone routes ask the window themselves, `markup_call`). The
//! markups and their ticks are files both processes read.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::Serialize;
use app_core::CoreCtx;

use crate::services::markup_mcp::{self, Answer, AnswerError, AskView, Shown};
use crate::services::markups;
use crate::services::mobile_control::admin;
use crate::services::mobile_control::protocol::{AdminRequest, AdminResponse};

/// Called once from the listener's start (`commands::root_mcp::start`).
pub fn install_change_hook(ctx: &CoreCtx) {
    let asks = ctx.clone();
    markup_mcp::set_change_hook(Box::new(move || {
        asks.emit(markup_mcp::CHANGED_EVENT, ());
    }));
    let objects = ctx.clone();
    markups::set_change_hook(Box::new(move |project| {
        objects.emit(crate::commands::markups::CHANGED_EVENT, serde_json::json!({ "projectId": project }));
    }));
}

/// The Mobile host's admin socket, whose store holds the asks of the tabs it
/// spawned. Set by the window only; once.
static HOST_PEER: OnceLock<PathBuf> = OnceLock::new();
pub fn use_host_peer(socket: PathBuf) { let _ = HOST_PEER.set(socket); }
pub(crate) fn host_peer() -> Option<&'static Path> { HOST_PEER.get().map(PathBuf::as_path) }

fn valid_project(project_id: &str) -> Result<(), String> {
    crate::services::agent_tasks::validate_id("project", project_id).map_err(|_| "invalid_target".to_string())
}

fn valid_target(project_id: &str, schedule_target_id: &str) -> Result<(), String> {
    valid_project(project_id)
        .and_then(|_| crate::services::agent_tasks::validate_id("schedule target", schedule_target_id).map_err(|_| "invalid_target".to_string()))
}

/// One request to the peer. Anything but its answer — no peer, it is not
/// running, an older build that does not know the request — is `None`: the
/// peer holds nothing for this window to show.
async fn ask_peer(peer: Option<&Path>, request: AdminRequest) -> Option<AdminResponse> {
    admin::admin_call(peer?, &request).await.ok()
}

/// An answer the window sent the peer whose reply never came: the peer may
/// have closed the ask and handed back a prompt nobody will queue. Its
/// receipt reopens exactly that answer ([`markup_mcp::reopen`]), so it is
/// kept until the peer gives a definite reply to the reopen — tried at once,
/// then before every later list, answer or reopen against it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Undelivered { peer: PathBuf, project_id: String, ask_id: String, receipt: String }

/// At most this many are kept; the oldest go first (the ask expires anyway).
const MAX_UNDELIVERED: usize = 64;

static UNDELIVERED: std::sync::Mutex<Vec<Undelivered>> = std::sync::Mutex::new(Vec::new());

fn note_undelivered(entry: Undelivered) {
    let mut list = UNDELIVERED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    list.retain(|e| e.peer != entry.peer || e.ask_id != entry.ask_id || e.project_id != entry.project_id);
    list.push(entry);
    let over = list.len().saturating_sub(MAX_UNDELIVERED);
    list.drain(..over);
}

/// Reopen every undelivered answer the peer still might hold closed. A
/// definite reply settles an entry; no reply keeps it and stops the round,
/// so a peer that is down costs one timeout, not one per entry. The lock is
/// never held across the call.
async fn settle_undelivered(peer: Option<&Path>) {
    let Some(peer) = peer else { return };
    loop {
        let next = UNDELIVERED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().find(|e| e.peer == peer).cloned();
        let Some(entry) = next else { return };
        let request = AdminRequest::MarkupReopen {
            project_id: entry.project_id.clone(),
            ask_id: entry.ask_id.clone(),
            receipt: entry.receipt.clone(),
        };
        match ask_peer(Some(peer), request).await {
            Some(AdminResponse::Ok | AdminResponse::MarkupRefused { .. }) => {
                UNDELIVERED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(|e| e != &entry);
            }
            _ => return,
        }
    }
}

impl Undelivered {
    fn new(peer: Option<&Path>, project_id: String, ask_id: String, receipt: String) -> Self {
        Undelivered { peer: peer.map(Path::to_path_buf).unwrap_or_default(), project_id, ask_id, receipt }
    }
}

/// The error a peer's reply other than the one asked for comes to: its
/// refusal code, or `gone` from an older peer that does not know the request.
fn peer_refusal(reply: AdminResponse) -> String {
    match reply {
        AdminResponse::MarkupRefused { code } => code,
        _ => AnswerError::Gone.code().to_string(),
    }
}

#[cfg(all(test, unix))]
fn undelivered_for(peer: &Path) -> usize {
    UNDELIVERED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().filter(|e| e.peer == peer).count()
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    app_core::rt::spawn_blocking(work).await.map_err(|_| "markup_failed".to_string())
}

/// This process's and the peer's open asks: on one markup, or (`None`) every
/// one of the project.
pub async fn asks_with(peer: Option<&Path>, project_id: String, markup_id: Option<String>) -> Result<Vec<AskView>, String> {
    valid_project(&project_id)?;
    if markup_id.as_deref().is_some_and(|id| !markups::valid_handle(id)) {
        return Err("invalid_target".into());
    }
    let (p, m) = (project_id.clone(), markup_id.clone());
    let here = blocking(move || match m {
        Some(m) => markup_mcp::list(&p, &m),
        None => markup_mcp::list_project(&p),
    }).await?;
    settle_undelivered(peer).await;
    let theirs = match ask_peer(peer, AdminRequest::MarkupList { project_id, markup_id }).await {
        Some(AdminResponse::MarkupAsks { asks }) => asks,
        _ => Vec::new(),
    };
    Ok(markup_mcp::merge_asks(here, theirs))
}

/// `markup_mcp_list({ projectId, markupId })` → the markup's open asks from
/// every tab, oldest first (`[{ id, markup, file, fileName, createdAt,
/// questions, asker: { scheduleTargetId } }]`; at most one per asking tab).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markup_mcp_list(project_id: String, markup_id: String) -> Result<Vec<AskView>, String> {
    asks_with(host_peer(), project_id, Some(markup_id)).await
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MarkupAnswered {
    pub prompt: String,
    /// Hands back to `markup_mcp_reopen` when `prompt` could not be queued.
    pub receipt: String,
    /// The asking tab: queue `prompt` for it.
    pub schedule_target_id: String,
}

/// [`markup_mcp_answer`] against a given peer: this process's ask first; one
/// it does not hold (`gone`) is the peer's to take.
pub async fn answer_with(peer: Option<&Path>, project_id: String, ask_id: String, answers: Vec<Answer>) -> Result<MarkupAnswered, String> {
    valid_project(&project_id)?;
    let (p, a, ans) = (project_id.clone(), ask_id.clone(), answers.clone());
    let here = blocking(move || markup_mcp::answer(&p, &a, &ans)).await?;
    match here {
        Ok(taken) => Ok(MarkupAnswered { prompt: taken.prompt, receipt: taken.receipt, schedule_target_id: taken.target }),
        Err(AnswerError::Gone) => {
            if peer.is_none() { return Err(AnswerError::Gone.code().to_string()); }
            settle_undelivered(peer).await;
            // Minted here, so a reply lost on the way back still leaves the
            // window able to undo the answer the peer may have taken.
            let receipt = markup_mcp::mint_receipt();
            let request = AdminRequest::MarkupAnswer { project_id: project_id.clone(), ask_id: ask_id.clone(), answers, receipt: Some(receipt.clone()) };
            match ask_peer(peer, request).await {
                Some(AdminResponse::MarkupAnswered { prompt, receipt, target }) => Ok(MarkupAnswered { prompt, receipt, schedule_target_id: target }),
                Some(other) => Err(peer_refusal(other)),
                None => {
                    note_undelivered(Undelivered::new(peer, project_id, ask_id, receipt));
                    settle_undelivered(peer).await;
                    Err("markup_failed".to_string())
                }
            }
        }
        Err(other) => Err(other.code().to_string()),
    }
}

/// `markup_mcp_answer({ projectId, askId, answers: [{ options: number[],
/// other? }] })` → `{ prompt, receipt, scheduleTargetId }`, one answer per
/// question in order. The ask is closed before the prompt is returned; a
/// caller that then fails to queue the prompt for `scheduleTargetId`
/// reopens it with `receipt`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markup_mcp_answer(project_id: String, ask_id: String, answers: Vec<Answer>) -> Result<MarkupAnswered, String> {
    answer_with(host_peer(), project_id, ask_id, answers).await
}

/// [`markup_mcp_reopen`] against a given peer.
pub async fn reopen_with(peer: Option<&Path>, project_id: String, ask_id: String, receipt: String) -> Result<(), String> {
    valid_project(&project_id)?;
    let (p, a, r) = (project_id.clone(), ask_id.clone(), receipt.clone());
    let here = blocking(move || markup_mcp::reopen(&p, &a, &r)).await?;
    match here {
        Ok(()) => Ok(()),
        Err(AnswerError::Gone) if peer.is_some() => {
            settle_undelivered(peer).await;
            let request = AdminRequest::MarkupReopen { project_id: project_id.clone(), ask_id: ask_id.clone(), receipt: receipt.clone() };
            match ask_peer(peer, request).await {
                Some(AdminResponse::Ok) => Ok(()),
                Some(other) => Err(peer_refusal(other)),
                // No reply: the ask may still be closed there; keep trying.
                None => {
                    note_undelivered(Undelivered::new(peer, project_id, ask_id, receipt));
                    Err("markup_failed".to_string())
                }
            }
        }
        Err(other) => Err(other.code().to_string()),
    }
}

/// `markup_mcp_reopen({ projectId, askId, receipt })`: the prompt of the
/// answer `receipt` names never reached the tab — open the ask again so its
/// card stays usable. Refused (`answered`, `superseded`, `gone`) when
/// anything else closed or replaced it since.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markup_mcp_reopen(project_id: String, ask_id: String, receipt: String) -> Result<(), String> {
    reopen_with(host_peer(), project_id, ask_id, receipt).await
}

/// [`markup_mcp_dismiss`] against a given peer: both processes close it (an
/// ask id is held by at most one, and dismissing an unknown one is not an
/// error).
pub async fn dismiss_with(peer: Option<&Path>, project_id: String, ask_id: String) -> Result<(), String> {
    valid_project(&project_id)?;
    let (p, a) = (project_id.clone(), ask_id.clone());
    blocking(move || markup_mcp::dismiss(&p, &a)).await?.map_err(|e| e.code().to_string())?;
    ask_peer(peer, AdminRequest::MarkupDismiss { project_id, ask_id }).await;
    Ok(())
}

/// `markup_mcp_dismiss({ projectId, askId })`: **Answer in chat instead**.
/// Idempotent.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn markup_mcp_dismiss(project_id: String, ask_id: String) -> Result<(), String> {
    dismiss_with(host_peer(), project_id, ask_id).await
}

/// A finished markup's open asks close with it (`docs/markup_objects_plan.md`
/// §1.1): this process's and the peer's. Best-effort; nothing is typed.
pub async fn dismiss_markup_asks(peer: Option<&Path>, project_id: String, markup_id: String) {
    for ask in asks_with(peer, project_id.clone(), Some(markup_id)).await.unwrap_or_default() {
        let _ = dismiss_with(peer, project_id.clone(), ask.id).await;
    }
}

/// The most projects one `DesktopRequest::MarkupAsks` may name.
pub const MAX_ASKED_PROJECTS: usize = 512;

/// The window's answer to the Mobile host's `DesktopRequest::MarkupAsks`
/// (`docs/markup_objects_plan.md` §2.5): the open asks this process holds,
/// per project asked — on the markup `markup_id`, or every one — never the
/// peer's (the host asking holds those itself). Answered by the window's
/// bridge in Rust (`commands::mobile_control`), so no webview is involved —
/// nor its reach gate: a project whose Mobile switch is off in `state_dir` by
/// now is left out here, whatever the host's snapshot still said.
/// Blocking: a list prunes, and a pruned ask may end its empty markup.
pub fn own_asks(state_dir: &Path, project_ids: &[String], markup_id: Option<&str>) -> crate::services::mobile_control::protocol::DesktopResponse {
    use crate::services::mobile_control::protocol::DesktopResponse;
    if project_ids.len() > MAX_ASKED_PROJECTS || markup_id.is_some_and(|id| !markups::valid_handle(id)) {
        return DesktopResponse::Error { code: "invalid_request".into(), message: "Not a markup ask listing".into() };
    }
    let mut projects = std::collections::BTreeMap::new();
    for project in &crate::services::mobile_control::phone_origin::open_scopes(state_dir, project_ids) {
        if valid_project(project).is_err() {
            continue;
        }
        let asks = match markup_id {
            Some(id) => markup_mcp::list(project, id),
            None => markup_mcp::list_project(project),
        };
        if !asks.is_empty() {
            projects.insert(project.clone(), asks);
        }
    }
    DesktopResponse::MarkupAsks { projects }
}

// ── Tab-scoped adapters (plan decision 13) ──────────────────────────────────
//
// The phone's old routes (`…/tabs/{id}/markup/questions|answer|dismiss`,
// `host.rs` `markup_here`) still ask per agent tab and per file. These read
// the asks one tab made and the ticks of the file's markup.

/// The markup identity of the file a tab-scoped view shows (the desktop's
/// absolute path or the phone bridge's project-relative one), with the
/// project folder; `None` when it does not resolve under the project.
fn view_file(project_id: &str, path: &str) -> Option<(PathBuf, String, markups::FileRef)> {
    let root = markup_mcp::project_root(project_id)?;
    let rel = markup_mcp::resolve_file(&root, path, false).ok()?;
    let source = match rel.strip_prefix(crate::services::mobile_control::outbox::OUTBOX_DIR).and_then(|r| r.strip_prefix('/')) {
        Some(leaf) => crate::services::mobile_control::markup::ResolvedSource::Outbox(leaf.to_string()),
        None => crate::services::mobile_control::markup::ResolvedSource::Files(rel.clone()),
    };
    let file = markups::identity(&root, &source);
    Some((root, rel, file))
}

/// The open asks the tab `schedule_target_id` made, for the file `path`
/// shows (every file's without one; none for a path outside the project),
/// this process's and the peer's.
pub async fn tab_asks(peer: Option<&Path>, project_id: String, schedule_target_id: String, path: Option<String>) -> Result<Vec<AskView>, String> {
    valid_target(&project_id, &schedule_target_id)?;
    let (p, t, pa) = (project_id.clone(), schedule_target_id.clone(), path.clone());
    let here = blocking(move || {
        let shown = pa.as_deref().map(str::trim).filter(|x| !x.is_empty()).map(|x| view_file(&p, x).map(|(_, rel, _)| rel));
        match &shown {
            None => markup_mcp::list_asker(&p, &t, Shown::All),
            Some(Some(rel)) => markup_mcp::list_asker(&p, &t, Shown::File(rel)),
            Some(None) => markup_mcp::list_asker(&p, &t, Shown::Elsewhere),
        }
    }).await?;
    let theirs = asks_with(peer, project_id, None).await.unwrap_or_default();
    let theirs: Vec<AskView> = theirs.into_iter().filter(|a| a.asker.schedule_target_id == schedule_target_id && !here.iter().any(|h| h.id == a.id)).collect();
    // The peer's are filtered by tab only: a file filter there would need
    // its path, and a tab asks of one process.
    Ok(if here.is_empty() { theirs } else { here })
}

/// A tick as the tab-scoped routes give it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct TickView {
    pub round: String,
    pub page: u32,
    pub mark: u32,
}

/// The ticks of the markup of the file `path` shows (all of its ticks,
/// whichever tab made them: the round id ties a tick to its Submit); without
/// a path, the ticks of rounds sent to the tab. From the objects on disk.
pub async fn tab_ticks(state_dir: PathBuf, project_id: String, schedule_target_id: String, path: Option<String>) -> Result<Vec<TickView>, String> {
    valid_target(&project_id, &schedule_target_id)?;
    blocking(move || {
        let view = |t: &markups::Tick| TickView { round: t.round.clone(), page: t.page, mark: t.mark };
        match path.as_deref().map(str::trim).filter(|x| !x.is_empty()) {
            Some(path) => view_file(&project_id, path)
                .and_then(|(_, _, file)| markups::find(&state_dir, &project_id, &file).ok().flatten())
                .map(|o| o.ticks.iter().map(view).collect())
                .unwrap_or_default(),
            None => markups::list(&state_dir, &project_id)
                .unwrap_or_default()
                .iter()
                .flat_map(|o| {
                    let rounds: Vec<&str> = o.rounds.iter().filter(|r| r.target.as_deref() == Some(schedule_target_id.as_str())).map(|r| r.id.as_str()).collect();
                    o.ticks.iter().filter(move |t| rounds.contains(&t.round.as_str())).map(view).collect::<Vec<_>>()
                })
                .collect(),
        }
    }).await
}

/// The Mobile host's answer to the window's markup requests
/// (`AdminRequest::Markup*`): this process's own asks only, never its
/// peer's.
pub fn admin_markup(request: &AdminRequest) -> AdminResponse {
    let refused = |code: &str| AdminResponse::MarkupRefused { code: code.to_string() };
    let checked = |project: &str| valid_project(project).is_ok();
    match request {
        AdminRequest::MarkupList { project_id, markup_id } if checked(project_id) => match markup_id {
            Some(id) if markups::valid_handle(id) => AdminResponse::MarkupAsks { asks: markup_mcp::list(project_id, id) },
            Some(_) => refused("invalid_target"),
            None => AdminResponse::MarkupAsks { asks: markup_mcp::list_project(project_id) },
        },
        AdminRequest::MarkupAnswer { project_id, ask_id, answers, receipt } if checked(project_id) => {
            match markup_mcp::answer_as(project_id, ask_id, answers, receipt.as_deref()) {
                Ok(taken) => AdminResponse::MarkupAnswered { prompt: taken.prompt, receipt: taken.receipt, target: taken.target },
                Err(error) => refused(error.code()),
            }
        }
        AdminRequest::MarkupReopen { project_id, ask_id, receipt } if checked(project_id) => match markup_mcp::reopen(project_id, ask_id, receipt) {
            Ok(()) => AdminResponse::Ok,
            Err(error) => refused(error.code()),
        },
        AdminRequest::MarkupDismiss { project_id, ask_id } if checked(project_id) => match markup_mcp::dismiss(project_id, ask_id) {
            Ok(()) => AdminResponse::Ok,
            Err(error) => refused(error.code()),
        },
        AdminRequest::MarkupList { .. } | AdminRequest::MarkupAnswer { .. } | AdminRequest::MarkupReopen { .. } | AdminRequest::MarkupDismiss { .. } => {
            refused("invalid_target")
        }
        _ => AdminResponse::Error { message: "not a markup request".into() },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn projects_are_bounded_and_answers_are_camel_case_and_closed() {
        assert!(valid_project("p").is_ok());
        assert_eq!(valid_project(""), Err("invalid_target".into()));
        assert_eq!(valid_target("p", "a\nb"), Err("invalid_target".into()));
        let answers: Vec<Answer> = serde_json::from_str(r#"[{"options":[1]},{"options":[],"other":"x"},{}]"#).unwrap();
        assert_eq!(answers[0], Answer { options: vec![1], other: None });
        assert_eq!(answers[2], Answer::default());
        for bad in [r#"[{"options":[-1]}]"#, r#"[{"options":[0],"extra":1}]"#, r#"[{"option":[0]}]"#] {
            assert!(serde_json::from_str::<Vec<Answer>>(bad).is_err(), "{bad}");
        }
        let wire = serde_json::to_value(MarkupAnswered { prompt: "p".into(), receipt: "r".into(), schedule_target_id: "t".into() }).unwrap();
        assert_eq!(wire, serde_json::json!({"prompt": "p", "receipt": "r", "scheduleTargetId": "t"}));
        use app_core::rt::block_on;
        assert_eq!(block_on(markup_mcp_answer("p".into(), "ask-none".into(), vec![])), Err("gone".into()));
        assert_eq!(block_on(markup_mcp_dismiss("p".into(), "ask-none".into())), Ok(()));
        assert_eq!(block_on(markup_mcp_reopen("p".into(), "ask-none".into(), "r".into())), Err("gone".into()));
        assert_eq!(block_on(markup_mcp_reopen("".into(), "ask-none".into(), "r".into())), Err("invalid_target".into()));
        assert_eq!(block_on(markup_mcp_list("p".into(), "../x".into())), Err("invalid_target".into()));
    }

    /// The window and the Mobile host are two processes, each with its own
    /// asks (`markup_mcp::as_host` models the second store here): the
    /// window's commands read, answer, reopen and dismiss the host's through
    /// its admin socket, and its own through memory.
    #[cfg(unix)]
    #[tokio::test]
    async fn the_window_reaches_the_asks_the_host_holds() {
        use crate::services::markup_mcp::{as_host, test_open_ask};
        use crate::services::mobile_control::auth::AuthStore;
        use std::sync::{Arc, Mutex};
        let dir = tempfile::tempdir().unwrap();
        let auth = AuthStore::open(&dir.path().join("mobile-control"), "https://desk.example".into()).expect("auth store");
        let (shutdown, _watch) = tokio::sync::watch::channel(false);
        let socket = dir.path().join("admin.sock");
        let context = admin::AdminContext {
            auth: Arc::new(Mutex::new(auth)),
            port: 8443,
            origin: None,
            shutdown,
            agent_tab: None,
            presence: None,
            state_dir: None,
            markup: Some(Arc::new(|request: &AdminRequest| as_host::run(|| admin_markup(request)))),
        };
        let served = socket.clone();
        let server = tokio::spawn(async move { let _ = admin::serve(&served, context).await; });
        while !socket.exists() { tokio::time::sleep(std::time::Duration::from_millis(10)).await; }

        let state = tempfile::tempdir().unwrap();
        let files = tempfile::tempdir().unwrap();
        std::fs::write(files.path().join("draft.pdf"), b"%PDF-1.4\n%%EOF\n").unwrap();
        let project = "p-two-processes";
        let (host_tab, window_tab) = ("t-two-host", "t-two-window");
        let questions = |question: &str| serde_json::json!([{ "question": question, "options": [{ "label": "Figure" }, { "label": "Paragraph" }] }]);
        // The host's tab and the window's asked about the same file: one markup.
        let host_ask = as_host::run(|| test_open_ask("two-host", project, host_tab, state.path(), files.path(), "draft.pdf", questions("Which, host?")));
        let window_ask = test_open_ask("two-window", project, window_tab, state.path(), files.path(), "draft.pdf", questions("Which, window?"));
        let handle = markups::list(state.path(), project).unwrap()[0].id.clone();

        let peer = Some(socket.as_path());
        let seen = asks_with(peer, project.into(), Some(handle.clone())).await.unwrap();
        let mut ids: Vec<&str> = seen.iter().map(|a| a.id.as_str()).collect();
        ids.sort_unstable();
        let mut want = vec![host_ask.as_str(), window_ask.as_str()];
        want.sort_unstable();
        assert_eq!(ids, want, "both tabs' asks on the markup");
        // No Mobile host running: the window shows what it holds itself.
        let nobody = dir.path().join("nobody.sock");
        let nobody = nobody.as_path();
        assert_eq!(asks_with(Some(nobody), project.into(), Some(handle.clone())).await.unwrap().len(), 1);
        // The tab-scoped adapter finds the host tab's ask through the peer.
        assert_eq!(tab_asks(peer, project.into(), host_tab.into(), None).await.unwrap()[0].id, host_ask);

        // The host's answer: the prompt comes back for the window to queue
        // for the asking tab; the host's ask is closed.
        let one = || vec![Answer { options: vec![1], other: None }];
        let answered = answer_with(peer, project.into(), host_ask.clone(), one()).await.unwrap();
        assert!(answered.prompt.contains("Paragraph"), "{}", answered.prompt);
        assert_eq!(answered.schedule_target_id, host_tab);
        assert!(as_host::run(|| markup_mcp::list(project, &handle)).is_empty());
        assert_eq!(answer_with(peer, project.into(), host_ask.clone(), one()).await, Err("answered".into()));
        reopen_with(peer, project.into(), host_ask.clone(), answered.receipt.clone()).await.unwrap();
        assert_eq!(as_host::run(|| markup_mcp::list(project, &handle)).len(), 1, "open again");
        assert_eq!(answer_with(None, project.into(), host_ask.clone(), one()).await, Err("gone".into()));
        assert_eq!(answer_with(peer, project.into(), host_ask.clone(), vec![]).await, Err("invalid_answer".into()));
        let own = answer_with(Some(nobody), project.into(), window_ask.clone(), one()).await.unwrap();
        assert_eq!(own.schedule_target_id, window_tab);
        dismiss_with(peer, project.into(), host_ask.clone()).await.unwrap();
        assert!(as_host::run(|| markup_mcp::list(project, &handle)).is_empty());
        dismiss_with(peer, project.into(), "ask-unknown".into()).await.unwrap();

        // The Mobile host's `MarkupAsks`: the window answers its own asks
        // only (the host holds the rest itself), per project asked.
        use crate::services::mobile_control::protocol::DesktopResponse;
        let host_again = as_host::run(|| test_open_ask("two-host", project, host_tab, state.path(), files.path(), "draft.pdf", questions("Again, host?")));
        let window_again = test_open_ask("two-window", project, window_tab, state.path(), files.path(), "draft.pdf", questions("Again, window?"));
        // The first markup ended with its last ask: these opened a new one.
        let handle = markups::list(state.path(), project).unwrap()[0].id.clone();
        let switch = |on: bool| {
            let entry = serde_json::json!([{ "id": project, "name": "P", "status": "active", "directory": files.path(), crate::brand::MOBILE_ACCESS_KEY: on }]);
            std::fs::write(state.path().join("projects.json"), entry.to_string()).unwrap();
        };
        switch(true);
        let DesktopResponse::MarkupAsks { projects } = own_asks(state.path(), &[project.to_string(), "p-nothing".into()], Some(&handle)) else { panic!("asks") };
        assert_eq!(projects.keys().collect::<Vec<_>>(), [project], "a project with none is left out");
        assert_eq!(projects[project].iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), [window_again.as_str()]);
        let DesktopResponse::MarkupAsks { projects } = own_asks(state.path(), &[project.to_string()], None) else { panic!("asks") };
        assert_eq!(projects[project].len(), 1);
        // Switched off for the phone a moment ago: the host may still name it.
        switch(false);
        for on in [Some(handle.as_str()), None] {
            let DesktopResponse::MarkupAsks { projects } = own_asks(state.path(), &[project.to_string()], on) else { panic!("asks") };
            assert!(projects.is_empty(), "{projects:?}");
        }
        assert!(matches!(own_asks(state.path(), &[project.to_string()], Some("../x")), DesktopResponse::Error { .. }));
        assert!(matches!(own_asks(state.path(), &vec![project.to_string(); MAX_ASKED_PROJECTS + 1], None), DesktopResponse::Error { .. }));
        // Finish closes the markup's asks in both processes (plan §1.1).
        dismiss_markup_asks(peer, project.into(), handle.clone()).await;
        assert!(markup_mcp::list(project, &handle).is_empty(), "the window's ask closed");
        assert!(as_host::run(|| markup_mcp::list(project, &handle)).is_empty(), "the host's ask closed");
        let _ = (host_again, window_again);
        assert!(matches!(admin_markup(&AdminRequest::Status), AdminResponse::Error { .. }));
        let bad = AdminRequest::MarkupDismiss { project_id: "".into(), ask_id: "x".into() };
        assert!(matches!(admin_markup(&bad), AdminResponse::MarkupRefused { code } if code == "invalid_target"));
        server.abort();
    }

    /// The host took the window's answer but its reply never arrived: the
    /// window minted the receipt, so it reopens that answer — at once, or,
    /// while the host does not answer at all, on its next contact.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_lost_reply_to_a_host_answer_reopens_the_ask() {
        use crate::services::markup_mcp::{as_host, test_open_ask};
        use std::sync::atomic::{AtomicU8, Ordering};
        use std::sync::Arc;
        let mode = Arc::new(AtomicU8::new(1));
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("lossy.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let served = mode.clone();
        let server = tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let Ok(request) = admin::read_frame::<AdminRequest>(&mut stream).await else { continue };
                let lossy = served.load(Ordering::SeqCst) == 1;
                if lossy && !matches!(request, AdminRequest::MarkupAnswer { .. }) { continue; }
                let response = as_host::run(|| admin_markup(&request));
                if lossy { continue; }
                let _ = admin::write_frame(&mut stream, &response).await;
            }
        });
        let peer = Some(socket.as_path());
        let state = tempfile::tempdir().unwrap();
        let files = tempfile::tempdir().unwrap();
        std::fs::write(files.path().join("draft.pdf"), b"%PDF-1.4\n%%EOF\n").unwrap();
        let (project, tab) = ("p-lost-reply", "t-lost-reply");
        let questions = serde_json::json!([{ "question": "Which?", "options": [{ "label": "Figure" }, { "label": "Paragraph" }] }]);
        let ask = as_host::run(|| test_open_ask("lost-reply", project, tab, state.path(), files.path(), "draft.pdf", questions));
        let held = || as_host::run(|| markup_mcp::list_project(project)).len();
        let one = || vec![Answer { options: vec![0], other: None }];

        assert_eq!(answer_with(peer, project.into(), ask.clone(), one()).await, Err("markup_failed".into()));
        assert_eq!(held(), 0, "the host closed the ask");
        assert_eq!(undelivered_for(&socket), 1);
        mode.store(0, Ordering::SeqCst);
        let seen = asks_with(peer, project.into(), None).await.unwrap();
        assert_eq!(seen.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), [ask.as_str()]);
        assert_eq!(undelivered_for(&socket), 0, "settled");
        let answered = answer_with(peer, project.into(), ask.clone(), one()).await.unwrap();
        assert!(answered.prompt.contains("Figure"), "{}", answered.prompt);

        as_host::run(|| markup_mcp::reopen(project, &ask, &answered.receipt)).unwrap();
        mode.store(1, Ordering::SeqCst);
        assert_eq!(answer_with(peer, project.into(), ask.clone(), one()).await, Err("markup_failed".into()));
        assert_eq!((held(), undelivered_for(&socket)), (0, 1));
        mode.store(0, Ordering::SeqCst);
        let other = reopen_with(peer, project.into(), "ask-unrelated".into(), "r".repeat(16)).await;
        assert_eq!(other, Err("gone".into()));
        assert_eq!((held(), undelivered_for(&socket)), (1, 0), "open again, settled");

        let planted = AdminRequest::MarkupAnswer { project_id: project.into(), ask_id: ask.clone(), answers: one(), receipt: Some("a/b".into()) };
        assert!(matches!(admin_markup(&planted), AdminResponse::MarkupRefused { code } if code == "invalid_answer"));
        server.abort();
    }
}
