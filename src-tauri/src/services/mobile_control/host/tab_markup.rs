//! The phone's markup routes on a tab: Submit, its undo, and the questions an
//! agent asked about a marked file (list, answer, dismiss). The routes on markup
//! objects are `markup_objects.rs`.

use super::*;

/// `POST /api/v1/tabs/{tab_id}/markup` — the markup view's **Submit**
/// (`markup.rs`): the marks of a PDF or picture the phone marked up, whose
/// layer PNGs already went through this tab's inbox. Bakes a PDF's marked copy
/// into the same inbox and answers the prompt the phone sends into the chat.
/// The source is named by a sealed file token of this tab's project or an
/// outbox leaf, read only; the answer carries project-relative references and
/// never the root.
///
/// A request with `mode: "apply"` (**Apply marks directly**,
/// `docs/done/pdf_markup_direct_apply_plan.md`) takes an undo snapshot of the
/// project's work tree first (`services::markup_rounds`, owned by this tab and
/// its project; a remote project gets none). The answer adds `mode` (what the
/// round got), `undo` (the snapshot's id) and `noUndo` (why a requested
/// `apply` runs as `list`).
///
/// The Submit records its round on the file's markup object
/// (`docs/markup_objects_plan.md` §2.3): the object is made first so the
/// prompt names its handle; after the bake the round (sent to this tab,
/// origin phone) goes in with the request's `markup: { base, change }` in one
/// write, and the answer adds `markup: { id, rev, saved }`. A body without
/// `markup` (an older phone bundle) moves its pages' marks to the object's
/// sent side instead. A failed record leaves the Submit standing (`markup`
/// absent).
pub(super) async fn markup_submit(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(request) = request_body::parse_json::<markup::MarkupRequest>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, markup::MarkupError::Invalid.code());
    };
    if let Err(error) = markup::validate(&request) {
        return api_error(StatusCode::BAD_REQUEST, error.code());
    }
    let (root, inbox_root, raw_id, kind, send_back, target) = {
        let catalog = match catalog(&state, &phone) {
            Ok(catalog) => catalog,
            Err(error) => return error,
        };
        let Some((project, tab)) = catalog.tab(&tab_id) else {
            return api_error(StatusCode::NOT_FOUND, "tab_not_found");
        };
        // The marked copy lands in the mirror's inbox, out of a host agent's reach.
        if let Err(error) = not_on_host(tab) {
            return error;
        }
        if let Err(error) = has_folder(project) {
            return error;
        }
        // The layers the phone uploaded and the marked copy are in the tab's
        // own drop box; a box tab's source (an outbox leaf) is the box folder's.
        let inbox_root = match drop_box(&state.config.state_dir, project, tab) {
            Ok(root) => root,
            Err(error) => return error,
        };
        // The round remembers the tab it went to by its schedule target.
        let target = tab.schedule_target_id.clone().filter(|id| crate::services::agent_tasks::validate_id("schedule target", id).is_ok());
        // A tab with a session id is one `tabtivity-send` can answer into.
        (project.root.clone(), inbox_root, project.raw_id.clone(), project.public.kind, tab.session_id.is_some(), target)
    };
    let source = match &request.source {
        markup::MarkupSource::Files(token) => {
            // The file browser's own gates: the host-wide switch, projects only.
            if !files::files_open(&state.config.state_dir) {
                return api_error(StatusCode::NOT_FOUND, "files_off");
            }
            if kind != ScopeKind::Project {
                return api_error(StatusCode::NOT_FOUND, "files_unavailable");
            }
            match files_rel(&state, &raw_id, Some(token)) {
                Ok(rel) => markup::ResolvedSource::Files(rel),
                Err(error) => return error,
            }
        }
        markup::MarkupSource::Outbox(name) => markup::ResolvedSource::Outbox(name.clone()),
    };
    let state_dir = state.config.state_dir.clone();
    let owner = markup_rounds::Owner::Phone { tab: tab_id.clone(), project: raw_id.clone() };
    // Reads, a bake bounded by its own deadline, an inbox write, and an
    // `apply` round's snapshot (git calls bounded by theirs).
    let submitted = tokio::task::spawn_blocking(move || {
        let remote = crate::services::remote::remote_target_for(&raw_id).is_some();
        let undo = if remote { Err(markup_rounds::NoUndo::Remote) } else { Ok(markup::UndoTarget { state_dir: &state_dir, owner: owner.clone() }) };
        markup::not_foreign(&state_dir, &root, &source)?;
        submit_recorded(&state_dir, &raw_id, target, owner, &root, &inbox_root, &source, request, send_back, undo)
    })
    .await;
    match submitted {
        Ok(Ok((done, recorded))) => {
            let mut answer = json!({
                "prompt": done.prompt,
                "marked": done.marked,
                "mode": done.mode,
                "undo": done.undo,
                "noUndo": done.no_undo.map(markup_rounds::NoUndo::code),
            });
            if let Some(recorded) = recorded {
                answer["markup"] = json!(recorded);
            }
            (StatusCode::OK, Json(answer))
        }
        Ok(Err(markup::MarkupError::Files(error))) => files_error(error),
        Ok(Err(markup::MarkupError::Outbox(error))) => outbox_error(error),
        Ok(Err(error @ markup::MarkupError::Unsupported)) => api_error(StatusCode::UNSUPPORTED_MEDIA_TYPE, error.code()),
        Ok(Err(error)) => api_error(StatusCode::BAD_REQUEST, error.code()),
        Err(_) => api_error(StatusCode::INTERNAL_SERVER_ERROR, "markup_failed"),
    }
}

/// The phone Submit's object half (§2.3), as the desktop's
/// (`commands::pdf_markup::submit_recorded`): the file's markup is made
/// first, so the prompt names its handle; a failed bake ends an object it
/// made that is still empty and asked about by nobody; after the bake the
/// round goes in with the request's `markup` change, or — an older bundle —
/// the request's pages move to the sent side.
#[allow(clippy::too_many_arguments)]
fn submit_recorded(
    state_dir: &std::path::Path,
    raw_id: &str,
    target: Option<String>,
    owner: markup_rounds::Owner,
    root: &std::path::Path,
    inbox_root: &std::path::Path,
    source: &markup::ResolvedSource,
    mut request: markup::MarkupRequest,
    send_back: bool,
    undo: Result<markup::UndoTarget<'_>, markup_rounds::NoUndo>,
) -> Result<(markup::Submitted, Option<markups::RoundRecorded>), markup::MarkupError> {
    let file = markups::identity(root, source);
    let handle = markups::ensure(state_dir, raw_id, &file, None).ok();
    request.handle = handle.clone();
    let change = request.markup.take();
    request.view = markups::view_for_submit(state_dir, raw_id, handle.as_deref(), change.as_ref().and_then(|c| c.change.view));
    let legacy: Vec<markups::SubmittedPage> = match change {
        Some(_) => Vec::new(),
        None => request.pages.iter().map(|p| markups::SubmittedPage { n: p.n, size: p.size, marks: p.marks.clone() }).collect(),
    };
    let done = match markup::submit_in(root, inbox_root, source, &request, send_back, undo) {
        Ok(done) => done,
        Err(error) => {
            if let Some(id) = &handle {
                let asked = !crate::services::markup_mcp::list(raw_id, id).is_empty();
                let _ = markups::end_if_empty(state_dir, raw_id, id, asked);
            }
            return Err(error);
        }
    };
    let entry = markups::Round {
        id: request.round.clone().filter(|r| markup::valid_round(r)).unwrap_or_else(markups::mint_round),
        at: chrono::Local::now().to_rfc3339(),
        target: target.clone(),
        origin: markups::Origin::Phone,
        mode: done.mode,
        undo: done.undo.clone(),
        no_undo: done.no_undo.map(|n| n.code().to_string()),
        marked: done.marked.clone(),
        listing: done.listing.clone(),
        state: markups::RoundState::Out,
        owner: done.undo.is_some().then_some(owner),
    };
    let recorded = match (&handle, change) {
        (Some(id), Some(change)) => markups::record_round(state_dir, raw_id, id, entry, Some((change.base, change.change))).ok(),
        (Some(_), None) => markups::record_legacy_submit(state_dir, raw_id, &file, &legacy, entry).ok(),
        (None, _) => None,
    };
    if let (Some(target), Some(recorded)) = (&target, &recorded) {
        crate::services::markup_mcp::note_markup(raw_id, target, &recorded.id);
    }
    Ok((done, recorded))
}

// ── Markup undo (`services::markup_rounds`, the phone's half) ───────────────

/// The owner of the undo snapshot `undo_id` a phone route names, and the
/// round of the project's markup that recorded it (to mark it undone): any
/// round of this tab's project recorded on a markup object goes under the
/// owner it was taken by — another tab's, a desktop Submit's — so Undo works
/// from every view of the markup (§2.3); one no object records is this tab's.
/// A malformed id is `round_not_found`, as another project's round is
/// (`markup_rounds::load`).
fn markup_undo_owner(state: &HostState, phone: &Phone, tab_id: &str, undo_id: &str) -> Result<UndoOwner, ApiRefusal> {
    if !markup_rounds::valid_id(undo_id) {
        return Err(api_error(StatusCode::NOT_FOUND, markup_rounds::RoundError::NotFound.code()));
    }
    let catalog = catalog(state, phone)?;
    let Some((project, _)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    has_folder(project)?;
    let raw_id = project.raw_id.clone();
    let mine = markup_rounds::Owner::Phone { tab: tab_id.to_string(), project: raw_id.clone() };
    Ok(match markups::round_by_undo(&state.config.state_dir, &raw_id, undo_id) {
        Some((markup, round)) => UndoOwner { raw_id, owner: round.owner.unwrap_or(mine), round: Some((markup, round.id)) },
        None => UndoOwner { raw_id, owner: mine, round: None },
    })
}

/// Whose snapshot a phone undo route acts on: the tab's project (raw id),
/// the owner the snapshot was taken under, and the markup round that
/// recorded it (markup handle, round id), when one did.
struct UndoOwner {
    raw_id: String,
    owner: markup_rounds::Owner,
    round: Option<(String, String)>,
}

/// A refused settle, preview or undo under the status the phone reads it by:
/// `undo_conflict` (409) carries the project-relative files changed since
/// and how many more.
fn markup_undo_error(error: markup_rounds::RoundError) -> ApiRefusal {
    let code = error.code();
    match error {
        markup_rounds::RoundError::Conflict { files, more } => {
            (StatusCode::CONFLICT, Json(json!({ "error": code, "files": files, "more": more })))
        }
        markup_rounds::RoundError::NotFound => api_error(StatusCode::NOT_FOUND, code),
        markup_rounds::RoundError::Gone => api_error(StatusCode::GONE, code),
        markup_rounds::RoundError::NotReady => api_error(StatusCode::CONFLICT, code),
        markup_rounds::RoundError::Failed => api_error(StatusCode::INTERNAL_SERVER_ERROR, code),
    }
}

/// One undo call for a phone route, after its gates: off the async runtime.
/// `undoes`: a call that, done, sets the markup's round `undone`.
async fn markup_undo_call<T: Serialize + Send + 'static>(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
    undo_id: String,
    undoes: bool,
    call: fn(&std::path::Path, &str, &markup_rounds::Owner) -> Result<T, markup_rounds::RoundError>,
) -> ApiRefusal {
    let UndoOwner { raw_id, owner, round } = match markup_undo_owner(state, phone, tab_id, &undo_id) {
        Ok(found) => found,
        Err(error) => return error,
    };
    let state_dir = state.config.state_dir.clone();
    let ran = tokio::task::spawn_blocking(move || {
        let done = call(&state_dir, &undo_id, &owner)?;
        if let (true, Some((markup, round))) = (undoes, round) {
            let _ = markups::set_round_state(&state_dir, &raw_id, &markup, &round, markups::RoundState::Undone);
        }
        Ok(done)
    });
    match ran.await {
        Ok(Ok(answer)) => (StatusCode::OK, Json(json!(answer))),
        Ok(Err(error)) => markup_undo_error(error),
        Err(_) => api_error(StatusCode::INTERNAL_SERVER_ERROR, "markup_failed"),
    }
}

/// `POST /api/v1/tabs/{tab_id}/markup/undo/{undo_id}/settle` → `{}` — the
/// round's after-snapshot, each time its turn finishes (the last one wins).
pub(super) async fn markup_undo_settle(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, undo_id)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let settle = |dir: &std::path::Path, id: &str, owner: &markup_rounds::Owner| {
        markup_rounds::settle(dir, id, owner).map(|()| serde_json::Map::new())
    };
    markup_undo_call(&state, &phone, &tab_id, undo_id, false, settle).await
}

/// `GET /api/v1/tabs/{tab_id}/markup/undo/{undo_id}` → `{ files: [{ path,
/// change }], more, pdf, outsideMore }` — what an undo would put back,
/// project-relative (settles first when the round has not). Files changed
/// outside the project folder are only counted (`outsideMore`): a phone may
/// be scoped to this project, and those names can be a sibling's.
pub(super) async fn markup_undo_preview(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, undo_id)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let preview = |dir: &std::path::Path, id: &str, owner: &markup_rounds::Owner| {
        markup_rounds::preview(dir, id, owner).map(markup_rounds::Changes::outside_counted)
    };
    markup_undo_call(&state, &phone, &tab_id, undo_id, false, preview).await
}

/// `POST /api/v1/tabs/{tab_id}/markup/undo/{undo_id}` → `{ files, more, pdf,
/// outsideMore }` — puts the round's changes back, or 409 `undo_conflict`
/// with the files changed since and nothing touched. Outside the project
/// folder: a count only, as the preview.
pub(super) async fn markup_undo(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, undo_id)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let undo = |dir: &std::path::Path, id: &str, owner: &markup_rounds::Owner| {
        markup_rounds::undo(dir, id, owner).map(markup_rounds::Changes::outside_counted)
    };
    markup_undo_call(&state, &phone, &tab_id, undo_id, true, undo).await
}

// ── Markup questions (`services::markup_mcp`, the phone's half) ──────────────

/// Longest body a markup answer may carry: four **Other…** texts of 500
/// characters, four bytes each at worst, the option indices and the ask id.
pub(super) const MAX_MARKUP_ANSWER_BODY: usize = 16 * 1024;

/// `?source=files:<token>` (a project file's sealed token) or
/// `?source=outbox:<leaf>` — the file the phone's markup view shows. Left out
/// by the Focus banner, which asks for every open ask of the tab.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(super) struct MarkupQuestionsQuery {
    source: Option<String>,
}

/// An ask id as `services::markup_mcp` mints it: `ask-` and hex digits.
pub(super) fn valid_ask_id(id: &str) -> bool {
    id.len() <= 64
        && id
            .strip_prefix("ask-")
            .is_some_and(|hex| !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// A tick as `services::markup_mcp` records it: a round id a view minted
/// (`markup::valid_round`) and a 1-based page and mark within its bounds.
fn valid_tick(tick: &MobileMarkupTick) -> bool {
    markup::valid_round(&tick.round)
        && (1..=crate::services::markup_mcp::MAX_PAGE).contains(&tick.page)
        && (1..=crate::services::markup_mcp::MAX_MARK).contains(&tick.mark)
}

/// A refusal as a route answers it.
pub(super) type ApiRefusal = (StatusCode, Json<serde_json::Value>);

/// The agent tab a markup question route names — its raw project id and
/// record — and, given the view's `source`, the file it shows: a files token
/// unsealed under the file browser's own gates (as the markup Submit does),
/// or an outbox leaf (`markup::validate_source`). Nothing of it goes back.
fn markup_tab(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
    source: Option<&str>,
) -> Result<(String, PathBuf, ResolvedTab, Option<markup::ResolvedSource>), ApiRefusal> {
    let catalog = catalog(state, phone)?;
    let Some((project, tab)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    has_folder(project)?;
    if tab.public.kind != "agent" {
        return Err(api_error(StatusCode::BAD_REQUEST, "agent_tab_required"));
    }
    let (raw_id, root, kind, tab) = (project.raw_id.clone(), project.root.clone(), project.public.kind, tab.clone());
    let Some(source) = source else {
        return Ok((raw_id, root, tab, None));
    };
    let source = markup_objects::phone_source(state, &raw_id, kind, Some(source))?;
    Ok((raw_id, root, tab, Some(source)))
}

/// The shape-checked body of a markup answer (`{ ask_id, answers }`), the
/// tab-scoped route's and the markup-scoped one's: `invalid_request` for a
/// body that is not one, `invalid_answer` for answers no ask could take.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct MarkupAnswerBody {
    pub(super) ask_id: String,
    pub(super) answers: Vec<super::super::protocol::MobileMarkupAnswer>,
}

pub(super) fn answer_body(body: &[u8]) -> Result<MarkupAnswerBody, ApiRefusal> {
    use crate::services::markup_mcp::{MAX_OPTIONS, MAX_OTHER_CHARS, MAX_QUESTIONS};
    let Ok(request) = request_body::parse_json::<MarkupAnswerBody>(body) else {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_request"));
    };
    if !valid_ask_id(&request.ask_id) {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_request"));
    }
    let shaped = !request.answers.is_empty()
        && request.answers.len() <= MAX_QUESTIONS
        && request.answers.iter().all(|answer| {
            answer.options.len() <= MAX_OPTIONS
                && answer.options.iter().all(|&index| (index as usize) < MAX_OPTIONS)
                && answer.other.as_deref().is_none_or(|text| {
                    text.chars().count() <= MAX_OTHER_CHARS && !text.chars().any(char::is_control)
                })
        });
    if !shaped {
        return Err(api_error(StatusCode::BAD_REQUEST, "invalid_answer"));
    }
    Ok(request)
}

/// The ask id of a dismissal body (`{ ask_id }`), or `invalid_request`.
pub(super) fn dismiss_body(body: &[u8]) -> Result<String, ApiRefusal> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct DismissBody {
        ask_id: String,
    }
    match request_body::parse_json::<DismissBody>(body) {
        Ok(request) if valid_ask_id(&request.ask_id) => Ok(request.ask_id),
        _ => Err(api_error(StatusCode::BAD_REQUEST, "invalid_request")),
    }
}

/// The name the phone is shown for an ask's file: its bare leaf, without the
/// send stamps an outbox copy carries — whatever the desktop answered, no
/// folder crosses.
pub(super) fn markup_file_name(name: &str) -> Option<String> {
    let leaf = outbox::sent_name(name.rsplit(['/', '\\']).next().unwrap_or(name));
    (!leaf.is_empty()).then(|| leaf.to_string())
}

/// A markup question refusal under the status the phone reads it by. The
/// ask's own refusals are conflicts: the card re-lists and goes on.
fn markup_desktop_error(code: &str) -> ApiRefusal {
    api_error(
        match code {
            "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
            "tab_not_found" => StatusCode::NOT_FOUND,
            "superseded" | "answered" | "gone" | "delivery_failed" | "not_delivered" => StatusCode::CONFLICT,
            _ => StatusCode::BAD_REQUEST,
        },
        code,
    )
}

/// Ask the window. The asks of a tab it spawned live in its process, beside
/// the root MCP listener that took them; its markup commands also read the
/// asks of the tabs this host spawned (`commands::markup_mcp`, over the admin
/// socket), so an open window answers for both. With no window open, the asks
/// this process holds for the tab are answered here ([`markup_here`]) — a tab
/// the host spawned asks with no window at all — and a tab that has none is
/// `desktop_unavailable`, which the phone reads as "no card". Never an error
/// the phone would show. A server daemon has no window and serves the markup
/// lane itself (`Runtime::serves_markup`), so it always answers from its own
/// asks. A scope switched off since the catalog snapshot is refused before
/// anything is forwarded, and again after the wait for the window
/// ([`markup_scope_open`]).
pub(super) async fn markup_call(state: &HostState, request: DesktopRequest, tab: &ResolvedTab) -> Result<DesktopResponse, ApiRefusal> {
    markup_scope_open(state, &request).await?;
    let response = if state.web.on_server() {
        Ok(markup_here(state, request, tab).await)
    } else {
        let desktop_socket = state.config.control_dir.join("desktop-control.sock");
        let asked = server_bridge::desktop_call(state, &desktop_socket, &request).await;
        // No window, or one that does not know the tab (a tab this host just
        // spawned): what this process holds for the tab is the answer.
        let lacks_tab = matches!(&asked, Ok(DesktopResponse::Error { code, .. }) if code == "tab_not_found");
        if (desktop_down(&asked) || lacks_tab) && markup_held_here(&request, tab).await {
            markup_scope_open(state, &request).await?;
            Ok(markup_here(state, request, tab).await)
        } else {
            asked
        }
    };
    if desktop_down(&response) {
        return Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"));
    }
    match response {
        Ok(DesktopResponse::Error { code, .. }) => Err(markup_desktop_error(&code)),
        Ok(answer) => Ok(answer),
        Err(_) => Err(api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable")),
    }
}

/// `project_ineligible` when the Mobile switch of the scope an answer or a
/// dismissal names is off by now, read fresh.
async fn markup_scope_open(state: &HostState, request: &DesktopRequest) -> Result<(), ApiRefusal> {
    match request {
        DesktopRequest::MarkupAnswer { project_id, .. } | DesktopRequest::MarkupDismiss { project_id, .. } => markup_objects::still_open(state, project_id).await,
        _ => Ok(()),
    }
}

/// Whether this process holds the open ask an answer or a dismissal names,
/// asked by the tab the request names. Asked before [`markup_here`] answers
/// in a window's place, so a tab with nothing to answer stays the quiet
/// `desktop_unavailable`.
async fn markup_held_here(request: &DesktopRequest, tab: &ResolvedTab) -> bool {
    let Some(target) = tab.schedule_target_id.clone().filter(|id| !id.is_empty()) else { return false };
    let (project_id, ask_id) = match request {
        DesktopRequest::MarkupAnswer { project_id, ask_id, .. } | DesktopRequest::MarkupDismiss { project_id, ask_id, .. } => (project_id.clone(), ask_id.clone()),
        _ => return false,
    };
    tokio::task::spawn_blocking(move || asked_here_by(&project_id, &ask_id, &target)).await.unwrap_or(false)
}

/// Whether the open ask `ask_id` of the project, held in this process, was
/// asked by the tab `target` — the one an answer's prompt would be held for.
fn asked_here_by(project_id: &str, ask_id: &str, target: &str) -> bool {
    crate::services::markup_mcp::list_project(project_id).iter().any(|ask| ask.id == ask_id && ask.asker.schedule_target_id == target)
}

/// Whether the open ask `ask_id` of the project, held in this process, is
/// another tab's than `target`: neither answered nor dismissed through it.
async fn asked_here_by_another(project_id: &str, ask_id: &str, target: &str) -> bool {
    let (project_id, ask_id, target) = (project_id.to_string(), ask_id.to_string(), target.to_string());
    let asked = move || crate::services::markup_mcp::list_project(&project_id).iter().any(|ask| ask.id == ask_id && ask.asker.schedule_target_id != target);
    tokio::task::spawn_blocking(asked).await.unwrap_or(false)
}

/// The tab-scoped answer and dismiss routes take a question of their own tab
/// only: one another tab has open, in this process or the window's, is
/// refused as the object routes refuse it, before anything is forwarded. With
/// no window to ask, its asks are unknown here; the request then reaches none.
async fn not_this_tabs(state: &HostState, project_id: &str, tab: &ResolvedTab, ask_id: &str) -> Result<(), ApiRefusal> {
    let Some(target) = tab.schedule_target_id.as_deref().filter(|id| !id.is_empty()) else { return Ok(()) };
    let raw_id = project_id.to_string();
    let asked = markup_objects::open_asks(state, std::slice::from_ref(&raw_id), None).await;
    let others = asked.get(&raw_id).is_some_and(|asks| asks.iter().any(|ask| ask.id == ask_id && ask.asker.schedule_target_id != target));
    if others { Err(api_error(StatusCode::CONFLICT, "gone")) } else { Ok(()) }
}

/// A markup answer or dismissal taken in this process — a server daemon's,
/// or a desktop's Mobile host with no window open: it holds the asks its tabs
/// made (`services::markup_mcp`). The window's bridge steps
/// (`MobileBridgeHost.tsx`: `answerMarkupFromPhone`,
/// `dismissMarkupFromPhone`) over the same `markup_mcp_*` commands; an
/// answer's prompt is held for the asking tab as a phone prompt is with no
/// window (`headless::hold_prompt`), and a hold that fails reopens the ask.
/// An ask another tab made is `gone` here, to answer or to dismiss: it is
/// not this tab's.
/// (The asks themselves are read by the routes from both processes,
/// `markup_objects::open_asks`.)
async fn markup_here(state: &HostState, request: DesktopRequest, tab: &ResolvedTab) -> DesktopResponse {
    use crate::commands::markup_mcp as commands;
    use crate::services::markup_mcp::Answer;
    let error = |code: &str, message: &str| DesktopResponse::Error { code: code.to_string(), message: message.to_string() };
    let Some(target) = tab.schedule_target_id.clone().filter(|id| !id.is_empty()) else {
        return error("tab_not_found", "Agent tab is unavailable");
    };
    let ask_codes = ["superseded", "answered", "gone", "invalid_answer"];
    match request {
        DesktopRequest::MarkupAnswer { project_id, ask_id, answers, device_id, .. } => {
            // An open ask another tab made: its prompt is not this tab's.
            if asked_here_by_another(&project_id, &ask_id, &target).await {
                return error("gone", "The agent's questions did not take this answer");
            }
            let answers: Vec<Answer> = answers
                .into_iter()
                .map(|a| Answer { options: a.options.into_iter().map(|i| i as usize).collect(), other: a.other })
                .collect();
            let taken = match commands::answer_with(None, project_id.clone(), ask_id.clone(), answers).await {
                Ok(taken) => taken,
                Err(code) if ask_codes.contains(&code.as_str()) => return error(&code, "The agent's questions did not take this answer"),
                Err(code) => return error(&code, "The answer could not be taken"),
            };
            let state_dir = state.config.state_dir.clone();
            let held = headless::hold_prompt(&state_dir, &project_id, tab, &taken.prompt, device_id.as_deref(), chrono::Local::now());
            match held {
                Ok(held_id) => {
                    state.holds.hold(&held_id);
                    DesktopResponse::Seen
                }
                Err(why) => {
                    eprintln!("mobile: holding a markup answer failed: {why}");
                    match commands::reopen_with(None, project_id, ask_id, taken.receipt).await {
                        Ok(()) => error("delivery_failed", "The answer could not be queued; the questions are open again"),
                        Err(_) => error("not_delivered", "The answer could not be queued, and the questions have closed"),
                    }
                }
            }
        }
        DesktopRequest::MarkupDismiss { project_id, ask_id, .. } => {
            if asked_here_by_another(&project_id, &ask_id, &target).await {
                return error("gone", "The agent's questions are no longer open");
            }
            match commands::dismiss_with(None, project_id, ask_id).await {
                Ok(()) => DesktopResponse::Seen,
                Err(code) if ask_codes.contains(&code.as_str()) => error(&code, "The agent's questions are no longer open"),
                Err(code) => error(&code, "The questions could not be closed"),
            }
        }
        _ => error("unknown_request", "Not a markup request"),
    }
}

/// `GET /api/v1/tabs/{tab_id}/markup/questions[?source=…]` — the agent tab's
/// open markup questions (`services::markup_mcp`) for the phone's markup card:
/// with a `source`, its asks on that file's markup; without, every open one
/// it asked, for the Focus banner. Each ask carries its random id, its
/// questions and its file's leaf name — never a path; for the banner, a
/// project file the drawer could open is handed over as its row. Beside
/// them, `ticks: [{ round, page, mark }]`: the marks ticked off on the
/// file's markup (with a source; whichever tab ticked them, the round ties
/// a tick to its Submit) or on rounds sent to this tab (the banner), which
/// the phone maps onto the marks it sent in that round.
///
/// Plan decision 13: a thin adapter over the markup objects, answered by
/// this process from the objects on disk and the open asks of both
/// processes (`markup_objects::open_asks`), window open or not.
pub(super) async fn markup_questions(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<MarkupQuestionsQuery>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (project_id, root, tab, source) = match markup_tab(&state, &phone, &tab_id, query.source.as_deref()) {
        Ok(target) => target,
        Err(error) => return error,
    };
    let nothing = || (StatusCode::OK, Json(json!({ "asks": [], "ticks": [] })));
    let Some(target) = tab.schedule_target_id.clone().filter(|id| !id.is_empty()) else { return nothing() };
    let banner = source.is_none();
    let (dir, raw, to) = (state.config.state_dir.clone(), project_id.clone(), target.clone());
    // The file's markup (with a source: `None` when the file has none) and
    // the ticks the card maps.
    let read = tokio::task::spawn_blocking(move || {
        let view = |t: &markups::Tick| MobileMarkupTick { round: t.round.clone(), page: t.page, mark: t.mark };
        match source {
            Some(source) => {
                let file = markups::identity(&root, &source);
                let object = markups::find(&dir, &raw, &file).ok().flatten();
                let ticks = object.as_ref().map(|o| o.ticks.iter().map(view).collect::<Vec<_>>()).unwrap_or_default();
                (Some(object.map(|o| o.id)), ticks)
            }
            None => {
                let ticks = markups::list(&dir, &raw)
                    .unwrap_or_default()
                    .iter()
                    .flat_map(|o| {
                        let rounds: Vec<&str> = o.rounds.iter().filter(|r| r.target.as_deref() == Some(to.as_str())).map(|r| r.id.as_str()).collect();
                        o.ticks.iter().filter(|t| rounds.contains(&t.round.as_str())).map(view).collect::<Vec<_>>()
                    })
                    .collect();
                (None, ticks)
            }
        }
    })
    .await;
    let Ok((markup, ticks)) = read else { return nothing() };
    let ticks: Vec<MobileMarkupTick> = ticks.into_iter().filter(valid_tick).collect();
    let markup: Option<String> = match markup {
        // A file with no markup has no asks on it.
        Some(None) => return (StatusCode::OK, Json(json!({ "asks": [], "ticks": ticks }))),
        Some(Some(id)) => Some(id),
        None => None,
    };
    let asked = markup_objects::open_asks(&state, std::slice::from_ref(&project_id), markup.as_deref()).await.remove(&project_id).unwrap_or_default();
    let asked: Vec<_> = asked.into_iter().filter(|ask| ask.asker.schedule_target_id == target).collect();
    let mut asks: Vec<super::super::protocol::MobileMarkupAsk> = asked.iter().map(markup_objects::mobile_ask).collect();
    if banner {
        let paths = asked.into_iter().map(|ask| ask.file).collect();
        let rows = markup_banner_files(&state, &phone, &tab_id, &project_id, paths).await;
        for (ask, row) in asks.iter_mut().zip(rows) {
            ask.file_row = row;
        }
    }
    (StatusCode::OK, Json(json!({ "asks": asks, "ticks": ticks })))
}

/// The Focus banner's file rows: each ask's project-relative path sealed as
/// the files drawer would row it (`files::entry`), with its folder's token
/// and folder trail. Only while the drawer is open for the project
/// (`files_scope`), never for an outbox copy (the phone finds those in its
/// own gallery), and `None` for a file the drawer would not list.
async fn markup_banner_files(state: &HostState, phone: &Phone, tab_id: &str, raw_id: &str, paths: Vec<Option<String>>) -> Vec<Option<MobileMarkupFile>> {
    let none = || vec![None; paths.len()];
    if paths.iter().all(Option::is_none) || !files::files_open(&state.config.state_dir) {
        return none();
    }
    let Ok(catalog) = catalog(state, phone) else { return none() };
    let Some((project, _)) = catalog.tab(tab_id) else { return none() };
    if !is_git_project(project) || project.raw_id != raw_id {
        return none();
    }
    let root = project.root.clone();
    let raw_id = raw_id.to_string();
    let key = state.auth.lock_ok().host_key().to_vec();
    tokio::task::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|path| file_row(&root, &path?, &key, &raw_id))
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// The project file at root-relative `rel` as the files drawer would row it
/// (`files::entry`, which proves it: a regular file reached with no link on
/// the way, nothing the browser hides), sealed with its folder's token and
/// the folder trail the phone keys its markup layer by. `None` for anything
/// the drawer would not list, and for the outbox — a copy there is the
/// gallery's, not a project file.
pub(super) fn file_row(root: &std::path::Path, rel: &str, key: &[u8], raw_id: &str) -> Option<MobileMarkupFile> {
    if rel.starts_with(&format!("{}/", outbox::OUTBOX_DIR)) {
        return None;
    }
    let entry = files::entry(root, rel, key, raw_id)?;
    let place = rel.rsplit_once('/').map(|(parent, _)| parent.to_string()).unwrap_or_default();
    // No randomness for the folder token: left out, like the entry itself.
    let folder = if place.is_empty() { None } else { Some(files::seal(key, raw_id, &place).ok()?) };
    Some(MobileMarkupFile {
        token: entry.token,
        name: entry.name,
        kind: entry.kind.to_string(),
        size: entry.size,
        modified: entry.modified,
        folder,
        place,
    })
}

/// `POST /api/v1/tabs/{tab_id}/markup/answer` — `{ ask_id, answers: [{
/// options: number[], other? }] }`, one per question in order. The desktop
/// checks it against the ask, builds the prompt and queues it into the tab;
/// the phone never sends prompt text here. `409` with the ask's code when it
/// does not take the answer (`superseded`, `answered`, `gone`), or when the
/// prompt could not be queued (`delivery_failed`: the ask is open again).
pub(super) async fn markup_answer(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if let Err(error) = ai_off_guard(&state) {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let request = match answer_body(&body) {
        Ok(request) => request,
        Err(error) => return error,
    };
    let (project_id, _, tab, _) = match markup_tab(&state, &phone, &tab_id, None) {
        Ok(target) => target,
        Err(error) => return error,
    };
    if let Err(error) = not_this_tabs(&state, &project_id, &tab, &request.ask_id).await {
        return error;
    }
    let request_id = new_request_id();
    let request = DesktopRequest::MarkupAnswer {
        request_id,
        project_id,
        tmux_session: tab.tmux_name.clone(),
        ask_id: request.ask_id,
        answers: request.answers,
        device_id: Some(phone.device_id().to_string()),
    };
    match markup_call(&state, request, &tab).await {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "answered": true }))),
        Ok(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        Err(error) => error,
    }
}

/// `POST /api/v1/tabs/{tab_id}/markup/dismiss` — `{ ask_id }`: **Answer in
/// chat instead**. The ask closes everywhere; nothing is typed. Idempotent;
/// `409 gone` for a question another tab has open.
pub(super) async fn markup_dismiss(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let ask_id = match dismiss_body(&body) {
        Ok(ask_id) => ask_id,
        Err(error) => return error,
    };
    let (project_id, _, tab, _) = match markup_tab(&state, &phone, &tab_id, None) {
        Ok(target) => target,
        Err(error) => return error,
    };
    if let Err(error) = not_this_tabs(&state, &project_id, &tab, &ask_id).await {
        return error;
    }
    let request_id = new_request_id();
    let request = DesktopRequest::MarkupDismiss { request_id, project_id, tmux_session: tab.tmux_name.clone(), ask_id };
    match markup_call(&state, request, &tab).await {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "dismissed": true }))),
        Ok(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        Err(error) => error,
    }
}
