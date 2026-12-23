//! The phone's routes on **markup objects** (`docs/markup_objects_plan.md`
//! §2.5, rationale in `docs/context/markup_objects.md`): a project's open
//! markups, one markup's object by the file the phone names, its page-level
//! compare-and-swap write, Finish, a round's state, the open asks on one
//! markup (from every tab) and their answers, and the counts Home shows.
//!
//! Every route goes through the phone's own catalog (`Catalog::for_device`)
//! and `has_folder`; a file is named only by a sealed files token (under the
//! file browser's gates) or an outbox leaf (`markup::validate_source`). What
//! leaves is a handle, a leaf, counts, the marks themselves and — when this
//! phone may open the file — the files drawer's row of it. Never a path, a
//! raw project id, a round's `listing` / `marked` / `owner`, a tick's `by`,
//! or a schedule target: a round's tab and an ask's asker leave as the
//! public tab id this phone knows, or null ([`PhoneObject`], [`PhoneSummary`],
//! [`PhoneAsk`] are the only shapes that cross).
//!
//! The objects are files under the state dir, so the host answers from them
//! itself, window open or not. The open asks live in the memory of the
//! process whose tab asked: this one's are read here, the window's through
//! `DesktopRequest::MarkupAsks` (answered by the window's bridge in Rust);
//! answering or dismissing one goes to the process that holds it through
//! [`markup_call`], keyed by the asking tab.

use std::collections::BTreeMap;

use super::*;
use crate::services::markup_mcp::{self as asks, AskView};
use crate::services::markups::{self, FileRef, MarkupObject, ViewChange};
use super::super::protocol::{MobileMarkupAsk, MobileMarkupChoice, MobileMarkupQuestion};

/// One project as a markup route reads it.
#[derive(Clone)]
pub(super) struct Scope {
    pub(super) raw_id: String,
    pub(super) root: PathBuf,
    pub(super) kind: ScopeKind,
    /// The host key, while the files drawer is open for this project: a
    /// project file's row may then cross ([`Scope::row`]).
    seal: Option<Vec<u8>>,
    /// The project's tabs this phone sees.
    tabs: Vec<ResolvedTab>,
}

impl Scope {
    /// The public id of the tab whose schedule target is `target`, when this
    /// phone sees it.
    pub(super) fn tab_of(&self, target: Option<&str>) -> Option<String> {
        self.tab_record(target?).map(|tab| tab.public.id.clone())
    }

    /// The project's tabs this phone sees (the Board maps saved tab ids to
    /// their public ids through them).
    pub(super) fn tabs(&self) -> &[ResolvedTab] {
        &self.tabs
    }

    pub(super) fn tab_record(&self, target: &str) -> Option<&ResolvedTab> {
        if target.is_empty() {
            return None;
        }
        self.tabs.iter().find(|tab| tab.schedule_target_id.as_deref() == Some(target))
    }

    /// The files drawer's row of a project file — never of an outbox copy,
    /// and only while the drawer is open for the project.
    fn row(&self, file: &FileRef) -> Option<MobileMarkupFile> {
        let (FileRef::Files(rel), Some(key)) = (file, self.seal.as_ref()) else { return None };
        file_row(&self.root, rel, key, &self.raw_id)
    }
}

/// The project `project_id` names, as this phone may see it.
pub(super) fn scope_of(state: &HostState, phone: &Phone, project_id: &str) -> Result<Scope, ApiRefusal> {
    let catalog = catalog(state, phone)?;
    let Some(project) = catalog.project(project_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "project_not_found"));
    };
    has_folder(project)?;
    if crate::storage::is_reserved_scope(&project.raw_id) {
        return Err(api_error(StatusCode::NOT_FOUND, "not_a_project"));
    }
    let seal = (is_git_project(project) && files::files_open(&state.config.state_dir)).then(|| state.auth.lock_ok().host_key().to_vec());
    Ok(Scope { raw_id: project.raw_id.clone(), root: project.root.clone(), kind: project.public.kind, seal, tabs: project.tabs.clone() })
}

/// The file a phone route names by `source` (`files:<token>` or
/// `outbox:<leaf>`): a files token is unsealed under the file browser's own
/// gates (the host-wide switch, projects only), as the markup Submit does.
pub(super) fn phone_source(state: &HostState, raw_id: &str, kind: ScopeKind, source: Option<&str>) -> Result<markup::ResolvedSource, ApiRefusal> {
    let invalid = || api_error(StatusCode::BAD_REQUEST, "invalid_source");
    let source = match source.and_then(|s| s.split_once(':')) {
        Some(("files", token)) => markup::MarkupSource::Files(token.to_string()),
        Some(("outbox", leaf)) => markup::MarkupSource::Outbox(leaf.to_string()),
        _ => return Err(invalid()),
    };
    if markup::validate_source(&source).is_err() {
        return Err(invalid());
    }
    match source {
        markup::MarkupSource::Files(token) => {
            if !files::files_open(&state.config.state_dir) {
                return Err(api_error(StatusCode::NOT_FOUND, "files_off"));
            }
            if kind != ScopeKind::Project {
                return Err(api_error(StatusCode::NOT_FOUND, "files_unavailable"));
            }
            let rel = files_rel(state, raw_id, Some(&token))?;
            if rel.is_empty() {
                // The root folder's own token names no file.
                return Err(invalid());
            }
            Ok(markup::ResolvedSource::Files(rel))
        }
        markup::MarkupSource::Outbox(leaf) => Ok(markup::ResolvedSource::Outbox(leaf)),
    }
}

/// A store refusal under the status the phone reads it by.
pub(super) fn markups_refusal(code: &str) -> ApiRefusal {
    let status = match code {
        "conflict" | "markups_full" => StatusCode::CONFLICT,
        "markup_not_found" | "project_not_found" | "file_not_found" | "not_a_project" => StatusCode::NOT_FOUND,
        "markup_failed" => StatusCode::INTERNAL_SERVER_ERROR,
        _ => StatusCode::BAD_REQUEST,
    };
    api_error(status, code)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, ApiRefusal> {
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(code)) => Err(markups_refusal(&code)),
        Err(_) => Err(api_error(StatusCode::INTERNAL_SERVER_ERROR, "markup_failed")),
    }
}

fn code(error: markups::MarkupsError) -> String {
    error.code().to_string()
}

// ── The open asks ───────────────────────────────────────────────────────────

/// Of the scopes `raw_ids`, those whose Mobile switch is on right now
/// (`phone_origin::open_scopes`), whatever the catalog snapshot still says.
async fn open_now(state: &HostState, raw_ids: &[String]) -> Vec<String> {
    let (dir, ids) = (state.config.state_dir.clone(), raw_ids.to_vec());
    tokio::task::spawn_blocking(move || super::super::phone_origin::open_scopes(&dir, &ids)).await.unwrap_or_default()
}

/// `400 project_ineligible` when the scope is not the phone's any more: asked
/// again right before an act on a markup's questions.
pub(super) async fn still_open(state: &HostState, raw_id: &str) -> Result<(), ApiRefusal> {
    if open_now(state, &[raw_id.to_string()]).await.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "project_ineligible"));
    }
    Ok(())
}

/// The open asks on the projects' markups (only the markup `markup`, when
/// given), keyed by raw project id: this process's, and on a desktop the
/// window's (`DesktopRequest::MarkupAsks`), merged as the window merges its
/// peer's (`markup_mcp::merge_asks`). A window that is not there, or does
/// not know the request, holds none. Only well-formed asks are kept. A scope
/// that is no longer the phone's ([`open_now`]) lists none, which does not
/// say that it has none: a write that ends a markup asks [`held_open`].
pub(super) async fn open_asks(state: &HostState, raw_ids: &[String], markup: Option<&str>) -> BTreeMap<String, Vec<AskView>> {
    if raw_ids.is_empty() {
        return BTreeMap::new();
    }
    let raw_ids = open_now(state, raw_ids).await;
    if raw_ids.is_empty() {
        return BTreeMap::new();
    }
    let ids = raw_ids.clone();
    let only = markup.map(str::to_string);
    let own: BTreeMap<String, Vec<AskView>> = tokio::task::spawn_blocking(move || {
        ids.into_iter()
            .map(|id| {
                let listed = match only.as_deref() {
                    Some(markup) => asks::list(&id, markup),
                    None => asks::list_project(&id),
                };
                (id, listed)
            })
            .collect()
    })
    .await
    .unwrap_or_default();
    let window = if state.web.on_server() {
        BTreeMap::new()
    } else {
        let request = DesktopRequest::MarkupAsks {
            request_id: new_request_id(),
            project_ids: raw_ids.iter().take(crate::commands::markup_mcp::MAX_ASKED_PROJECTS).cloned().collect(),
            markup_id: markup.map(str::to_string),
        };
        match admin::desktop_call(&state.config.control_dir.join("desktop-control.sock"), &request).await {
            Ok(DesktopResponse::MarkupAsks { projects }) => projects,
            _ => BTreeMap::new(),
        }
    };
    let mut out = BTreeMap::new();
    for id in &raw_ids {
        let merged: Vec<AskView> = asks::merge_asks(own.get(id).cloned().unwrap_or_default(), window.get(id).cloned().unwrap_or_default())
            .into_iter()
            .filter(|ask| valid_ask_id(&ask.id) && markups::valid_handle(&ask.markup) && markup.is_none_or(|m| ask.markup == m))
            .collect();
        if !merged.is_empty() {
            out.insert(id.clone(), merged);
        }
    }
    out
}

/// Whether an open ask may hold the markup `id` open, so that a write leaving
/// it empty must not end it. A scope switched off meanwhile lists no asks: its
/// markup counts as held.
async fn held_open(state: &HostState, raw_id: &str, id: &str) -> bool {
    !open_asks(state, &[raw_id.to_string()], Some(id)).await.is_empty() || still_open(state, raw_id).await.is_err()
}

/// How many open asks each markup has.
fn ask_counts(asks: &[AskView]) -> BTreeMap<String, usize> {
    let mut counts = BTreeMap::new();
    for ask in asks {
        *counts.entry(ask.markup.clone()).or_insert(0) += 1;
    }
    counts
}

// ── What crosses ────────────────────────────────────────────────────────────

/// One round of a list row: the tab it went to as this phone's public id.
#[derive(Debug, Serialize)]
pub(super) struct PhoneRound {
    id: String,
    at: String,
    tab: Option<String>,
    state: markups::RoundState,
}

/// A list row (`MobileMarkupSummary`): counts and the file's leaf, its row
/// when this phone may open it, its outbox leaf when it is an outbox copy.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PhoneSummary {
    id: String,
    file_name: String,
    kind: markups::Kind,
    rev: u64,
    updated: String,
    missing: bool,
    unsent: usize,
    sent: usize,
    ticked: usize,
    asks: usize,
    rounds: Vec<PhoneRound>,
    file: Option<MobileMarkupFile>,
    outbox: Option<String>,
}

/// One round of an object as the phone gets it: no `target`, `listing`,
/// `marked` or `owner`; the tab as its public id.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PhoneObjectRound {
    id: String,
    at: String,
    tab: Option<String>,
    origin: markups::Origin,
    mode: markup::Mode,
    undo: Option<String>,
    no_undo: Option<String>,
    state: markups::RoundState,
}

/// A tick as the phone gets it: no `by`.
#[derive(Debug, Serialize)]
pub(super) struct PhoneTick {
    round: String,
    page: u32,
    mark: u32,
    at: String,
}

/// The object as the phone gets it (`MobileMarkupObject`): the object minus
/// its path-bearing and server-only fields, plus the file's row and leaf.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PhoneObject {
    v: u32,
    id: String,
    kind: markups::Kind,
    file: Option<MobileMarkupFile>,
    file_name: String,
    outbox: Option<String>,
    created: String,
    updated: String,
    rev: u64,
    fingerprint: Option<markups::Fingerprint>,
    pages: BTreeMap<u32, markups::Page>,
    sent: markups::Sent,
    message: String,
    message_rev: u64,
    rounds: Vec<PhoneObjectRound>,
    ticks: Vec<PhoneTick>,
}

fn outbox_leaf(file: &FileRef) -> Option<String> {
    match file {
        FileRef::Outbox(leaf) => Some(leaf.clone()),
        FileRef::Files(_) => None,
    }
}

/// A list row for the phone. Blocking: it looks whether the file is there
/// and seals its row.
pub(super) fn phone_summary(object: &MarkupObject, scope: &Scope, asks: usize) -> PhoneSummary {
    let summary = markups::summary(object, Some(&scope.root), asks);
    PhoneSummary {
        id: summary.id,
        file_name: summary.file_name,
        kind: summary.kind,
        rev: summary.rev,
        updated: summary.updated,
        missing: summary.missing,
        unsent: summary.unsent,
        sent: summary.sent,
        ticked: summary.ticked,
        asks: summary.asks,
        rounds: object.rounds.iter().map(|r| PhoneRound { id: r.id.clone(), at: r.at.clone(), tab: scope.tab_of(r.target.as_deref()), state: r.state }).collect(),
        file: scope.row(&object.file),
        outbox: outbox_leaf(&object.file),
    }
}

/// The object for the phone. Blocking, as [`phone_summary`].
pub(super) fn phone_object(object: &MarkupObject, scope: &Scope) -> PhoneObject {
    PhoneObject {
        v: object.v,
        id: object.id.clone(),
        kind: object.kind,
        file: scope.row(&object.file),
        file_name: object.file.file_name(),
        outbox: outbox_leaf(&object.file),
        created: object.created.clone(),
        updated: object.updated.clone(),
        rev: object.rev,
        fingerprint: object.fingerprint,
        pages: object.pages.clone(),
        sent: object.sent.clone(),
        message: object.message.clone(),
        message_rev: object.message_rev,
        rounds: object
            .rounds
            .iter()
            .map(|r| PhoneObjectRound {
                id: r.id.clone(),
                at: r.at.clone(),
                tab: scope.tab_of(r.target.as_deref()),
                origin: r.origin,
                mode: r.mode,
                undo: r.undo.clone(),
                no_undo: r.no_undo.clone(),
                state: r.state,
            })
            .collect(),
        ticks: object.ticks.iter().map(|t| PhoneTick { round: t.round.clone(), page: t.page, mark: t.mark, at: t.at.clone() }).collect(),
    }
}

/// An open ask as the phone gets it: its id, its file's bare leaf, its
/// questions and the asking tab's public id (null: a tab this phone does not
/// see). Never its path, markup or schedule target.
#[derive(Debug, Serialize)]
pub(super) struct PhoneAsk {
    #[serde(flatten)]
    ask: MobileMarkupAsk,
    tab: Option<String>,
}

/// An ask's view as the phone's markup card shows it (`MobileMarkupAsk`),
/// with no path and no row.
pub(super) fn mobile_ask(ask: &AskView) -> MobileMarkupAsk {
    MobileMarkupAsk {
        id: ask.id.clone(),
        file_name: ask.file_name.as_deref().and_then(markup_file_name),
        path: None,
        file_row: None,
        questions: ask
            .questions
            .iter()
            .map(|q| MobileMarkupQuestion {
                question: q.question.clone(),
                header: q.header.clone(),
                options: q.options.iter().map(|o| MobileMarkupChoice { label: o.label.clone(), description: o.description.clone() }).collect(),
                multi_select: q.multi_select,
                page: q.page,
                quote: q.quote.clone(),
            })
            .collect(),
    }
}

pub(super) fn phone_ask(ask: &AskView, scope: &Scope) -> PhoneAsk {
    PhoneAsk { ask: mobile_ask(ask), tab: scope.tab_of(Some(&ask.asker.schedule_target_id)) }
}

/// The marker a listing row of a marked file gets: `needs` while a question
/// waits on its markup or marks are ticked and not approved, else `open`.
pub(super) type Markers = BTreeMap<FileRef, &'static str>;

/// The markers of the project's marked files, by markup identity. Empty
/// (and no window asked) when the project has no open markup.
pub(super) async fn file_markers(state: &HostState, raw_id: &str) -> Markers {
    let (dir, raw) = (state.config.state_dir.clone(), raw_id.to_string());
    let objects = tokio::task::spawn_blocking(move || markups::list(&dir, &raw).unwrap_or_default()).await.unwrap_or_default();
    if objects.is_empty() {
        return Markers::new();
    }
    let asked = open_asks(state, &[raw_id.to_string()], None).await;
    let counts = ask_counts(asked.get(raw_id).map(Vec::as_slice).unwrap_or_default());
    objects
        .into_iter()
        .map(|object| {
            let needs = counts.contains_key(&object.id) || object.ticked() > 0;
            (object.file, if needs { "needs" } else { "open" })
        })
        .collect()
}

// ── Routes ──────────────────────────────────────────────────────────────────

/// `GET /api/v1/projects/{project_id}/markups` → `{ markups: [{ id,
/// fileName, kind, rev, updated, missing, unsent, sent, ticked, asks,
/// rounds: [{ id, at, tab, state }], file, outbox }] }`, newest change
/// first.
pub(super) async fn project_markups(State(state): State<HostState>, headers: HeaderMap, Path(project_id): Path<String>) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let (dir, raw) = (state.config.state_dir.clone(), scope.raw_id.clone());
    let objects = match blocking(move || markups::list(&dir, &raw).map_err(code)).await {
        Ok(objects) => objects,
        Err(error) => return error,
    };
    let asked = if objects.is_empty() { BTreeMap::new() } else { open_asks(&state, std::slice::from_ref(&scope.raw_id), None).await };
    let counts = ask_counts(asked.get(&scope.raw_id).map(Vec::as_slice).unwrap_or_default());
    let rows = blocking(move || Ok(objects.iter().map(|o| phone_summary(o, &scope, counts.get(&o.id).copied().unwrap_or(0))).collect::<Vec<_>>())).await;
    match rows {
        Ok(rows) => (StatusCode::OK, Json(json!({ "markups": rows }))),
        Err(error) => error,
    }
}

/// `GET /api/v1/projects/{project_id}/markups/at?source=files:<token>|outbox:<leaf>`
/// → `{ markup: MobileMarkupObject | null }`. An outbox copy of a project
/// file reads that file's markup (`markups::identity`).
pub(super) async fn markup_at(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let source = match phone_source(&state, &scope.raw_id, scope.kind, query.get("source").map(String::as_str)) {
        Ok(source) => source,
        Err(error) => return error,
    };
    let dir = state.config.state_dir.clone();
    let read = blocking(move || {
        let file = markups::identity(&scope.root, &source);
        let object = markups::find(&dir, &scope.raw_id, &file).map_err(code)?;
        Ok(object.map(|object| phone_object(&object, &scope)))
    })
    .await;
    match read {
        Ok(object) => (StatusCode::OK, Json(json!({ "markup": object }))),
        Err(error) => error,
    }
}

/// `PUT /api/v1/projects/{project_id}/markups/at?source=…` with `{ base,
/// change }` (§1.2; at most `markup::MAX_MARKUP_BODY`) → `{ id, rev, ended
/// }`. `409 conflict` when a piece it names moved on since `base` (re-read,
/// rebase, save again), `409 markups_full`, `400 invalid_markup`, `404
/// file_not_found` for a first write on a file that is not there. A write
/// that leaves the markup empty ends it when no ask holds it open.
pub(super) async fn markup_at_save(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(write) = request_body::parse_json::<ViewChange>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_markup");
    };
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let source = match phone_source(&state, &scope.raw_id, scope.kind, query.get("source").map(String::as_str)) {
        Ok(source) => source,
        Err(error) => return error,
    };
    let (dir, raw) = (state.config.state_dir.clone(), scope.raw_id.clone());
    let saved = blocking(move || {
        let file = markups::identity(&scope.root, &source);
        if markups::find(&dir, &scope.raw_id, &file).map_err(code)?.is_none() && !file.exists(&scope.root) {
            return Err("file_not_found".to_string());
        }
        markups::save(&dir, &scope.raw_id, &file, write.base, write.change).map_err(code)
    })
    .await;
    let mut saved = match saved {
        Ok(saved) => saved,
        Err(error) => return error,
    };
    if saved.empty && !saved.id.is_empty() && !held_open(&state, &raw, &saved.id).await {
        let (dir, id) = (state.config.state_dir.clone(), saved.id.clone());
        saved.ended = blocking(move || markups::end_if_empty(&dir, &raw, &id, false).map_err(code)).await.unwrap_or(false);
    }
    (StatusCode::OK, Json(json!({ "id": saved.id, "rev": saved.rev, "ended": saved.ended })))
}

/// The markup handle a route names, or `404 markup_not_found`.
fn handle(id: &str) -> Result<(), ApiRefusal> {
    if markups::valid_handle(id) {
        Ok(())
    } else {
        Err(api_error(StatusCode::NOT_FOUND, "markup_not_found"))
    }
}

/// `POST /api/v1/projects/{project_id}/markups/{id}/finish` → `{}`: the
/// user's **Finish** — the markup ends with whatever it holds, and its open
/// asks close with it, in whichever process holds them. Refused for a scope
/// switched off meanwhile, whose asks could not be closed with it.
pub(super) async fn markup_finish(State(state): State<HostState>, headers: HeaderMap, Path((project_id, id)): Path<(String, String)>) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if let Err(error) = handle(&id) {
        return error;
    }
    if let Err(error) = still_open(&state, &scope.raw_id).await {
        return error;
    }
    let (dir, raw, markup) = (state.config.state_dir.clone(), scope.raw_id.clone(), id.clone());
    if let Err(error) = blocking(move || markups::finish(&dir, &raw, &markup).map_err(code)).await {
        return error;
    }
    // After the end, so a closing ask cannot end the markup first.
    for ask in open_asks(&state, std::slice::from_ref(&scope.raw_id), Some(&id)).await.remove(&scope.raw_id).unwrap_or_default() {
        match scope.tab_record(&ask.asker.schedule_target_id) {
            Some(tab) => {
                let request = DesktopRequest::MarkupDismiss { request_id: new_request_id(), project_id: scope.raw_id.clone(), tmux_session: tab.tmux_name.clone(), ask_id: ask.id };
                let _ = markup_call(&state, request, tab).await;
            }
            None => {
                let _ = asks::dismiss(&scope.raw_id, &ask.id);
            }
        }
    }
    (StatusCode::OK, Json(json!({})))
}

/// `POST /api/v1/projects/{project_id}/markups/{id}/rounds/{round}` with
/// `{ state: "done" | "undone" }` → `{ rev, ended }`: a view saw the round's
/// tab finish its turn, or its Undo went through. An object left with
/// nothing ends unless an ask holds it open.
pub(super) async fn markup_round(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((project_id, id, round)): Path<(String, String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct RoundBody {
        state: crate::commands::markups::SettledState,
    }
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(request) = request_body::parse_json::<RoundBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if let Err(error) = handle(&id) {
        return error;
    }
    if !markup::valid_round(&round) {
        return api_error(StatusCode::NOT_FOUND, "markup_not_found");
    }
    let asked = held_open(&state, &scope.raw_id, &id).await;
    let dir = state.config.state_dir.clone();
    let set = blocking(move || crate::commands::markups::round_state_in(&dir, &scope.raw_id, &id, &round, request.state, asked)).await;
    match set {
        Ok(set) => (StatusCode::OK, Json(json!(set))),
        Err(error) => error,
    }
}

/// `GET /api/v1/projects/{project_id}/markups/{id}/questions` → `{ asks: [{
/// id, file_name, questions, tab }] }`: the markup's open asks from every
/// agent tab of the project, oldest first, each with the asking tab's
/// public id (null: a tab this phone does not see).
pub(super) async fn markup_questions_of(State(state): State<HostState>, headers: HeaderMap, Path((project_id, id)): Path<(String, String)>) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if let Err(error) = handle(&id) {
        return error;
    }
    let asked = open_asks(&state, std::slice::from_ref(&scope.raw_id), Some(&id)).await.remove(&scope.raw_id).unwrap_or_default();
    let shown: Vec<PhoneAsk> = asked.iter().map(|ask| phone_ask(ask, &scope)).collect();
    (StatusCode::OK, Json(json!({ "asks": shown })))
}

/// The open ask `ask_id` on markup `id` and the tab that asked, which takes
/// the answer: `409 gone` when it is not open on that markup (`400
/// project_ineligible` when that is because the scope was switched off), `404
/// tab_not_found` when its tab is not one this phone sees.
async fn asking_tab(state: &HostState, scope: &Scope, id: &str, ask_id: &str) -> Result<ResolvedTab, ApiRefusal> {
    let asked = open_asks(state, std::slice::from_ref(&scope.raw_id), Some(id)).await.remove(&scope.raw_id).unwrap_or_default();
    let Some(ask) = asked.into_iter().find(|ask| ask.id == ask_id) else {
        still_open(state, &scope.raw_id).await?;
        return Err(api_error(StatusCode::CONFLICT, "gone"));
    };
    scope.tab_record(&ask.asker.schedule_target_id).cloned().ok_or_else(|| api_error(StatusCode::NOT_FOUND, "tab_not_found"))
}

/// `POST /api/v1/projects/{project_id}/markups/{id}/answer` — `{ ask_id,
/// answers: [{ options, other? }] }`, as the tab-scoped answer: the prompt is
/// built and queued into the tab that asked by the process that holds the
/// ask. `{ answered: true }`; `409` with the ask's code when it does not
/// take the answer.
pub(super) async fn markup_answer_of(State(state): State<HostState>, headers: HeaderMap, Path((project_id, id)): Path<(String, String)>, body: Bytes) -> impl IntoResponse {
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
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if let Err(error) = handle(&id) {
        return error;
    }
    let tab = match asking_tab(&state, &scope, &id, &request.ask_id).await {
        Ok(tab) => tab,
        Err(error) => return error,
    };
    let call = DesktopRequest::MarkupAnswer {
        request_id: new_request_id(),
        project_id: scope.raw_id.clone(),
        tmux_session: tab.tmux_name.clone(),
        ask_id: request.ask_id,
        answers: request.answers,
        device_id: Some(phone.device_id().to_string()),
    };
    match markup_call(&state, call, &tab).await {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "answered": true }))),
        Ok(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        Err(error) => error,
    }
}

/// `POST /api/v1/projects/{project_id}/markups/{id}/dismiss` — `{ ask_id }`:
/// **Answer in chat instead**. `{ dismissed: true }`; idempotent (an ask that
/// is no longer open is dismissed already).
pub(super) async fn markup_dismiss_of(State(state): State<HostState>, headers: HeaderMap, Path((project_id, id)): Path<(String, String)>, body: Bytes) -> impl IntoResponse {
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
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if let Err(error) = handle(&id) {
        return error;
    }
    let tab = match asking_tab(&state, &scope, &id, &ask_id).await {
        Ok(tab) => tab,
        Err((StatusCode::CONFLICT, _)) => return (StatusCode::OK, Json(json!({ "dismissed": true }))),
        Err(error) => return error,
    };
    let call = DesktopRequest::MarkupDismiss { request_id: new_request_id(), project_id: scope.raw_id.clone(), tmux_session: tab.tmux_name.clone(), ask_id };
    match markup_call(&state, call, &tab).await {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "dismissed": true }))),
        Ok(_) => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
        Err(error) => error,
    }
}

/// `GET /api/v1/markups/attention` → `{ projects: { <public project id>: {
/// asks, ticked } } }` for Home: every project this phone sees with an open
/// question on one of its markups or ticked marks not approved yet (absent:
/// none).
pub(super) async fn markups_attention(State(state): State<HostState>, headers: HeaderMap) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let catalog = match catalog(&state, &phone) {
        Ok(catalog) => catalog,
        Err(error) => return error,
    };
    let scopes: Vec<(String, String)> = catalog
        .projects
        .iter()
        .filter(|project| project.has_folder() && !crate::storage::is_reserved_scope(&project.raw_id))
        .map(|project| (project.public.id.clone(), project.raw_id.clone()))
        .collect();
    let dir = state.config.state_dir.clone();
    // Per project with an open markup: its markups' handles and ticked marks.
    let counted = tokio::task::spawn_blocking(move || {
        scopes
            .into_iter()
            .filter_map(|(public, raw)| {
                let objects = markups::list(&dir, &raw).ok().filter(|objects| !objects.is_empty())?;
                let ticked = objects.iter().map(MarkupObject::ticked).sum::<usize>();
                let ids: std::collections::BTreeSet<String> = objects.into_iter().map(|o| o.id).collect();
                Some((public, raw, ids, ticked))
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    let raw_ids: Vec<String> = counted.iter().map(|(_, raw, _, _)| raw.clone()).collect();
    let asked = open_asks(&state, &raw_ids, None).await;
    let mut projects = serde_json::Map::new();
    for (public, raw, ids, ticked) in counted {
        // Only asks on one of the project's open markups count.
        let open = asked.get(&raw).map_or(0, |asks| asks.iter().filter(|ask| ids.contains(&ask.markup)).count());
        if open > 0 || ticked > 0 {
            projects.insert(public, json!({ "asks": open, "ticked": ticked }));
        }
    }
    (StatusCode::OK, Json(json!({ "projects": projects })))
}
