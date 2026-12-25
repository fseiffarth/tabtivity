//! The phone's drop-box routes: the inbox (uploads and desktop pictures for a
//! tab, a project or the global box) and the outbox (list, open, delete, clear),
//! with the sandboxed page answer for an HTML file (`as_page`). `drop_box` is the
//! one rule for whose box a tab uses; a file crosses by its leaf name only.

use super::*;

/// The folder a file the phone adds for this tab lands in and is read back
/// from: the folder the tab works in, as the desktop's drop and paste pick it
/// (`commands::terminal::pty_drop_files`). That is the project's for a scope
/// with a folder, and a chat's own (`assistant::chat_dir`, by its uid) for the
/// assistant, whose scope has none. A chat folder is the one place its CLI
/// can read an `@` reference from; a missing one, or a link in its place, is
/// `not_a_project`, like any scope without a folder.
///
/// A box tab's is the root its own cwd sits in (`ResolvedTab::home`: the box
/// folder, or the member's root for a tab the desktop started there), because
/// the reference the phone gets back is relative and the agent resolves it from
/// its cwd; the desktop's own drop goes to the tab's cwd too. It is one of the
/// box's own canonical roots, re-checked here, and every writer opens it with
/// the guarded `ProjectDir::open_root`.
pub(super) fn drop_box(
    state_dir: &std::path::Path,
    project: &super::super::discovery::ResolvedProject,
    tab: &ResolvedTab,
) -> Result<PathBuf, (StatusCode, Json<serde_json::Value>)> {
    if project.public.kind == ScopeKind::Assistant {
        let chat = tab.session_id.as_deref().and_then(|uid| crate::services::assistant::chat_dir(state_dir, uid).ok());
        return match chat {
            Some(dir) if std::fs::symlink_metadata(&dir).is_ok_and(|meta| meta.is_dir()) => Ok(dir),
            _ => Err(api_error(StatusCode::NOT_FOUND, "not_a_project")),
        };
    }
    has_folder(project)?;
    if project.public.kind == ScopeKind::Box {
        if !project.roots.contains(&tab.home) {
            return Err(api_error(StatusCode::NOT_FOUND, "not_a_project"));
        }
        return Ok(tab.home.clone());
    }
    Ok(project.root.clone())
}

/// The raw project id of the box member whose root `tab` sits in, for the
/// window to resolve the same root from its live stores
/// (`MobileBridgeHost.attachDesktopImage`); `None` for the box folder and any
/// other scope.
fn tab_member_id<'a>(project: &'a super::super::discovery::ResolvedProject, tab: &ResolvedTab) -> Option<&'a str> {
    project.members.get(tab.member?).map(|member| member.raw_id.as_str())
}

/// A file is about to land in a Tabby chat's drop box: the chat has had an
/// attachment (`assistant_attach`, gap 78), whatever the phone types next. The
/// uid is the catalog's own (the tab's `sessionId`), never the request's.
/// Nothing for any other scope.
fn note_chat_file(state_dir: &std::path::Path, project: &super::super::discovery::ResolvedProject, tab: &ResolvedTab) {
    if project.public.kind != ScopeKind::Assistant {
        return;
    }
    if let Some(uid) = tab.session_id.as_deref() {
        crate::services::assistant_attach::note_attachment_in(state_dir, uid);
    }
}

#[derive(Deserialize)]
pub(super) struct InboxQuery {
    /// The phone's file name — a query parameter because a header cannot
    /// carry a non-Latin-1 name and the phone's photo library is not ASCII.
    #[serde(default)]
    name: String,
}

/// `POST /api/v1/tabs/{tab_id}/inbox` — the composer's **+ → From this phone**.
/// The raw body is the file; it lands in the tab's drop box (`drop_box`: its
/// project, or a Tabby chat's own folder) under `.tabtivity/inbox/` and the
/// phone gets the relative reference back to put after an `@`. The tab names
/// the folder and nothing else: a session that has ended can still receive a
/// file for the next one. See `inbox.rs` for why a relative reference may
/// cross the boundary.
pub(super) async fn inbox_upload(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<InboxQuery>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let Ok(catalog) = catalog(&state, &phone) else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
    };
    let Some((project, tab)) = catalog.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    // The mirror's inbox is not one a host agent can read.
    if let Err(error) = not_on_host(tab) {
        return error;
    }
    let root = match drop_box(&state.config.state_dir, project, tab) {
        Ok(root) => root,
        Err(error) => return error,
    };
    note_chat_file(&state.config.state_dir, project, tab);
    drop(catalog);
    store_in_project_inbox(root, query.name, body).await
}

/// `POST /api/v1/projects/{project_id}/inbox` — the project screen's
/// **＋ → Send a file**: the same drop box as `inbox_upload`, named by the
/// project, because that screen has no tab to name — a project whose tabs are
/// all closed can still be sent a document for the next session.
pub(super) async fn project_inbox_upload(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<InboxQuery>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    match project_drop_box_root(&state, &phone, &project_id) {
        Ok(root) => store_in_project_inbox(root, query.name, body).await,
        Err(error) => error,
    }
}

/// One project-inbox write, answered with the stored name, the project-relative
/// reference and the size — never the root it was written under.
async fn store_in_project_inbox(
    root: PathBuf,
    name: String,
    body: Bytes,
) -> (StatusCode, Json<serde_json::Value>) {
    // The write is synchronous filesystem work of up to MAX_INBOX_FILE bytes;
    // keep it off the connection executor.
    let stored = tokio::task::spawn_blocking(move || inbox::store(&root, &name, &body))
        .await
        .unwrap_or_else(|error| Err(inbox::InboxError::Io(error.to_string())));
    match stored {
        Ok(stored) => (
            StatusCode::CREATED,
            Json(json!({ "attachment": {
                "name": stored.name,
                "reference": stored.reference,
                "size": stored.size,
            } })),
        ),
        Err(error) => inbox_error(error),
    }
}

/// An inbox write's refusal as the phone's status — one vocabulary for the
/// project inbox and the global one.
fn inbox_error(error: inbox::InboxError) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match error {
            inbox::InboxError::Empty => StatusCode::BAD_REQUEST,
            inbox::InboxError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            inbox::InboxError::Full => StatusCode::INSUFFICIENT_STORAGE,
            inbox::InboxError::Unavailable => StatusCode::CONFLICT,
            inbox::InboxError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        },
        error.code(),
    )
}

/// `POST /api/v1/inbox` — the phone's **Send to desktop**: a file that belongs
/// to no project. It lands in Tabtivity's own `<state_dir>/inbox/`, never in a
/// project folder, and the desktop's header lists it from there. The answer
/// carries the stored name and size only — there is nothing to reference.
pub(super) async fn global_inbox_upload(
    State(state): State<HostState>,
    headers: HeaderMap,
    Query(query): Query<InboxQuery>,
    body: Bytes,
) -> impl IntoResponse {
    if let Err(error) = authenticate(&headers, &state) {
        return error;
    }
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let state_dir = state.config.state_dir.clone();
    let stored =
        tokio::task::spawn_blocking(move || inbox::store_global(&state_dir, &query.name, &body))
            .await
            .unwrap_or_else(|error| Err(inbox::InboxError::Io(error.to_string())));
    match stored {
        Ok(stored) => (
            StatusCode::CREATED,
            Json(json!({ "file": { "name": stored.name, "size": stored.size } })),
        ),
        Err(error) => inbox_error(error),
    }
}

/// What the window needs of the tab an inbox-bound request names ([`inbox_project`]).
struct InboxProject {
    /// The scope's raw id.
    raw_id: String,
    /// A Tabby chat's uid.
    chat: Option<String>,
    /// The raw project id of the box member whose root the tab sits in
    /// ([`tab_member_id`]).
    member: Option<String>,
}

/// The project an inbox-bound request is for, by its tab — the tab names the
/// project and nothing else, exactly as `inbox_upload` reads it — and, for a
/// Tabby chat, the chat's uid, which names its drop box to the window
/// (`drop_box`; the assistant scope has no folder of its own).
fn inbox_project(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
) -> Result<InboxProject, (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some((project, tab)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    not_on_host(tab)?;
    drop_box(&state.config.state_dir, project, tab)?;
    let chat = (project.public.kind == ScopeKind::Assistant).then(|| tab.session_id.clone()).flatten();
    Ok(InboxProject { raw_id: project.raw_id.clone(), chat, member: tab_member_id(project, tab).map(str::to_string) })
}

/// The desktop's refusal of a desktop-image request, as the phone's status.
/// The inbox codes map exactly as `inbox_upload` maps them, so the phone
/// reads one vocabulary for both ways of filling the inbox.
fn desktop_image_error(code: &str) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match code {
            "tab_not_found" | "project_ineligible" | "image_not_found" => StatusCode::NOT_FOUND,
            "no_clipboard_image" | "project_unavailable" => StatusCode::CONFLICT,
            "file_too_large" => StatusCode::PAYLOAD_TOO_LARGE,
            "inbox_full" => StatusCode::INSUFFICIENT_STORAGE,
            "desktop_unavailable" => StatusCode::SERVICE_UNAVAILABLE,
            "desktop_images_off" => StatusCode::FORBIDDEN,
            _ => StatusCode::BAD_REQUEST,
        },
        code,
    )
}

/// `GET /api/v1/tabs/{tab_id}/desktop-images` — the composer's **+ → From the
/// desktop**: what the desktop would copy into this tab's project inbox (its
/// clipboard image, recent screenshots and pictures). Opaque ids and folder
/// labels only; the desktop keeps every path. Closed unless the desktop's
/// "Desktop pictures on the phone" switch is on (`desktop_images_open`).
pub(super) async fn desktop_images(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !desktop_images_open(&state.config.state_dir) {
        return desktop_image_error("desktop_images_off");
    }
    let project_id = match inbox_project(&state, &phone, &tab_id) {
        Ok(target) => target.raw_id,
        Err(error) => return error,
    };
    let request_id = new_request_id();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::DesktopImages {
            request_id,
            project_id: project_id.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        // No window: the folders are listed here, without the clipboard
        // (headless owner plan, H3).
        if !desktop_images_open(&state.config.state_dir) {
            return desktop_image_error("desktop_images_off");
        }
        if let Err(error) = still_reached(&state, &phone, &project_id, None) {
            return error;
        }
        let state_dir = state.config.state_dir.clone();
        let images = tokio::task::spawn_blocking(move || headless::desktop_images(&state_dir)).await.unwrap_or_default();
        return (StatusCode::OK, Json(json!({ "images": images, "desktop_available": state.web.on_server() })));
    }
    match response {
        Ok(DesktopResponse::DesktopImages { images }) => {
            (StatusCode::OK, Json(json!({ "images": images })))
        }
        Ok(DesktopResponse::Error { code, .. }) => desktop_image_error(&code),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

#[derive(Deserialize)]
struct AttachDesktopImageBody {
    image_id: String,
}

/// `POST /api/v1/tabs/{tab_id}/desktop-images` — copy one listed image into
/// the tab's project inbox. Answers like `inbox_upload`: the stored name, the
/// project-relative `.tabtivity/inbox/<file>` reference, the size.
pub(super) async fn attach_desktop_image(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !desktop_images_open(&state.config.state_dir) {
        return desktop_image_error("desktop_images_off");
    }
    let Ok(request) = request_body::parse_json::<AttachDesktopImageBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if !desktop_images::valid_id(&request.image_id) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let InboxProject { raw_id: project_id, chat, member } = match inbox_project(&state, &phone, &tab_id) {
        Ok(target) => target,
        Err(error) => return error,
    };
    // This route puts a picture into a Tabby chat's folder (gap 78).
    if let Some(uid) = chat.as_deref() {
        crate::services::assistant_attach::note_attachment_in(&state.config.state_dir, uid);
    }
    let request_id = new_request_id();
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::AttachDesktopImage {
            request_id,
            project_id: project_id.clone(),
            chat,
            member,
            image_id: request.image_id.clone(),
        },
    )
    .await;
    if desktop_down(&response) {
        // No window: the file is copied into the tab's drop box here.
        if !desktop_images_open(&state.config.state_dir) {
            return desktop_image_error("desktop_images_off");
        }
        if let Err(error) = still_reached(&state, &phone, &project_id, None) {
            return error;
        }
        let Ok(snapshot) = catalog(&state, &phone) else {
            return api_error(StatusCode::SERVICE_UNAVAILABLE, "catalog_unavailable");
        };
        let Some((project, tab)) = snapshot.tab(&tab_id) else {
            return api_error(StatusCode::NOT_FOUND, "tab_not_found");
        };
        let root = match drop_box(&state.config.state_dir, project, tab) {
            Ok(root) => root,
            Err(error) => return error,
        };
        let (state_dir, image_id) = (state.config.state_dir.clone(), request.image_id);
        let attached = tokio::task::spawn_blocking(move || headless::attach_desktop_image(&state_dir, &root, &image_id))
            .await
            .unwrap_or_else(|_| Err("write_failed".to_string()));
        return match attached {
            Ok(attachment) => (StatusCode::CREATED, Json(json!({ "attachment": attachment, "desktop_available": state.web.on_server() }))),
            Err(code) => desktop_image_error(&code),
        };
    }
    match response {
        Ok(DesktopResponse::Attached { attachment }) => (
            StatusCode::CREATED,
            Json(json!({ "attachment": attachment })),
        ),
        Ok(DesktopResponse::Error { code, .. }) => desktop_image_error(&code),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// The project root an outbox request reads from, by its tab — the tab names
/// the project and nothing else, exactly as `inbox_upload` reads it: a
/// session that has ended still shows what it left for the phone.
fn outbox_root(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
) -> Result<PathBuf, (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some((project, _)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    has_folder(project)?;
    Ok(project.root.clone())
}

/// The folder an inbox read is answered from, by its tab: the drop box
/// `inbox_upload` wrote to (`drop_box`), so a Tabby chat's pictures come back
/// from its own folder.
pub(super) fn inbox_root(
    state: &HostState,
    phone: &Phone,
    tab_id: &str,
) -> Result<PathBuf, (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some((project, tab)) = catalog.tab(tab_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "tab_not_found"));
    };
    drop_box(&state.config.state_dir, project, tab)
}

/// The same root by the project itself, for the project screen's outbox and
/// its ＋ → Send a file. Both drop boxes belong to the project, not to one of
/// its sessions: a project whose tabs are all closed — or one that never had
/// an agent tab — still has them, and that screen has no tab to name.
fn project_drop_box_root(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
) -> Result<PathBuf, (StatusCode, Json<serde_json::Value>)> {
    let catalog = catalog(state, phone)?;
    let Some(project) = catalog.project(project_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "project_not_found"));
    };
    has_folder(project)?;
    Ok(project.root.clone())
}

pub(super) fn outbox_error(error: outbox::OutboxError) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match error {
            outbox::OutboxError::Unavailable => StatusCode::CONFLICT,
            outbox::OutboxError::NotFound => StatusCode::NOT_FOUND,
            outbox::OutboxError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        },
        error.code(),
    )
}

/// `GET /api/v1/tabs/{tab_id}/outbox` — the files the agent left in the
/// project's `.tabtivity/outbox/` for the phone to see (`outbox.rs`): leaf name,
/// kind, size and mtime, newest first. Read from disk by the sidecar itself,
/// like the inbox write — no desktop round trip, and no path in the answer.
pub(super) async fn outbox_list(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let catalog = match catalog(&state, &phone) {
        Ok(catalog) => catalog,
        Err(error) => return error,
    };
    let Some((project, tab)) = catalog.tab(&tab_id) else {
        return api_error(StatusCode::NOT_FOUND, "tab_not_found");
    };
    if let Err(error) = has_folder(project) {
        return error;
    }
    // Every file is listed — the gallery holds them all — but only what this
    // tab sent is marked `from_tab`, the files its chat shows.
    let rows = row_seal(&state, project);
    let (root, session) = (project.root.clone(), tab.session_id.clone());
    let markers = markup_objects::file_markers(&state, &project.raw_id).await;
    outbox_listing(root, session, rows, markers).await
}

/// `GET /api/v1/projects/{project_id}/outbox` — the same listing by the
/// project, for the project screen's shelf under the tab cards.
pub(super) async fn project_outbox_list(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let catalog = match catalog(&state, &phone) {
        Ok(catalog) => catalog,
        Err(error) => return error,
    };
    let Some(project) = catalog.project(&project_id) else {
        return api_error(StatusCode::NOT_FOUND, "project_not_found");
    };
    if let Err(error) = has_folder(project) {
        return error;
    }
    let rows = row_seal(&state, project);
    let root = project.root.clone();
    let markers = markup_objects::file_markers(&state, &project.raw_id).await;
    outbox_listing(root, None, rows, markers).await
}

/// One outbox file as a listing hands it to the phone: the file's own fields
/// and, for a copy `tabtivity-send` made of a project file the files drawer
/// would list, that file's sealed row — the phone opens the project file in
/// its place, so its marks are the drawer's (one layer per project file, not
/// one per copy). The path the copy recorded never crosses. `markup`: the
/// copy's markup object (its project file's, for a copy of one) is open —
/// `"needs"` while a question or ticked marks wait on it.
#[derive(Serialize)]
struct ListedOutboxFile {
    #[serde(flatten)]
    file: outbox::OutboxFile,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_row: Option<MobileMarkupFile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    markup: Option<&'static str>,
}

/// What a listing seals a copy's project file with — the project's raw id
/// and the host key — or `None` unless the drawer is open (`files_open`) and
/// the scope is a real project: the same gates as `markup_banner_files`.
fn row_seal(state: &HostState, project: &super::super::discovery::ResolvedProject) -> Option<(String, Vec<u8>)> {
    if !is_git_project(project) || !files::files_open(&state.config.state_dir) {
        return None;
    }
    let key = state.auth.lock_ok().host_key().to_vec();
    Some((project.raw_id.clone(), key))
}

async fn outbox_listing(
    root: PathBuf,
    tab: Option<String>,
    rows: Option<(String, Vec<u8>)>,
    markers: markup_objects::Markers,
) -> (StatusCode, Json<serde_json::Value>) {
    // A directory walk that opens every candidate, and each copy's project
    // file proven and sealed: off the connection executor.
    let listed = tokio::task::spawn_blocking(move || {
        let files = outbox::list_for(&root, tab.as_deref())?;
        Ok::<_, outbox::OutboxError>(files
            .into_iter()
            .map(|file| {
                let file_row = rows.as_ref().zip(file.source.as_deref())
                    .and_then(|((raw_id, key), rel)| file_row(&root, rel, key, raw_id));
                let markup = if markers.is_empty() {
                    None
                } else {
                    markers.get(&markups::identity(&root, &markup::ResolvedSource::Outbox(file.name.clone()))).copied()
                };
                ListedOutboxFile { file, file_row, markup }
            })
            .collect::<Vec<_>>())
    })
    .await
    .unwrap_or_else(|error| Err(outbox::OutboxError::Io(error.to_string())));
    match listed {
        Ok(files) => (StatusCode::OK, Json(json!({ "files": files }))),
        Err(error) => outbox_error(error),
    }
}

/// `GET /api/v1/tabs/{tab_id}/outbox/{name}` — one listed file's bytes,
/// typed by what its header says it is, never by its name. Loaded by an
/// `<img>` on the PWA's own origin, so the session cookie is the credential
/// and the CSP's `img-src 'self'` is what lets it render; the middleware's
/// `nosniff` applies as to every `/api/` answer, and `no-store` unless the
/// read names the file's version (`outbox_bytes`). Anything the
/// listing would not offer — a symlink, an oversized file, a name with a
/// separator — is `file_not_found`, not a different error.
pub(super) async fn outbox_file(
    State(state): State<HostState>,
    headers: HeaderMap,
    uri: Uri,
    Path((tab_id, name)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    let phone = match authenticate_or_ticket(&headers, &state, &uri) {
        Ok(phone) => phone,
        Err(error) => return error.into_response(),
    };
    let root = match outbox_root(&state, &phone, &tab_id) {
        Ok(root) => root,
        Err(error) => return error.into_response(),
    };
    outbox_bytes(root, name, &query, &headers).await
}

/// `GET /api/v1/projects/{project_id}/outbox/{name}` — the same bytes by the
/// project, so the shelf's thumbnails load without naming a session.
pub(super) async fn project_outbox_file(
    State(state): State<HostState>,
    headers: HeaderMap,
    uri: Uri,
    Path((project_id, name)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    let phone = match authenticate_or_ticket(&headers, &state, &uri) {
        Ok(phone) => phone,
        Err(error) => return error.into_response(),
    };
    let root = match project_drop_box_root(&state, &phone, &project_id) {
        Ok(root) => root,
        Err(error) => return error.into_response(),
    };
    outbox_bytes(root, name, &query, &headers).await
}

/// `DELETE /api/v1/tabs/{tab_id}/outbox/{name}` — drop one of the files the
/// desktop published to this phone.
///
/// What the reader can see, the reader can clear: nothing prunes
/// `.tabtivity/outbox/`, and a picture that has been looked at could only be
/// removed from a shell on the desktop until now. Only a leaf the listing
/// handed out is deletable (`outbox::remove` re-proves it exactly as a read
/// does), and the exact-origin check every mutating route here carries applies
/// — a `GET` is the session cookie alone, a delete is not.
pub(super) async fn outbox_delete(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, name)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    match outbox_root(&state, &phone, &tab_id) {
        Ok(root) => outbox_removal(root, name).await,
        Err(error) => error,
    }
}

/// `DELETE /api/v1/projects/{project_id}/outbox/{name}` — the same removal by
/// the project, for the shelf on the project screen, whose files outlive every
/// session they were sent from.
pub(super) async fn project_outbox_delete(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((project_id, name)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    match project_drop_box_root(&state, &phone, &project_id) {
        Ok(root) => outbox_removal(root, name).await,
        Err(error) => error,
    }
}

/// `DELETE /api/v1/tabs/{tab_id}/outbox` — the gallery's Delete all: every
/// file the desktop published to the phone in this tab's project, to free the
/// space. Same gates as one file's removal; `outbox::remove_all` clears only
/// what a read would serve, past the listing's cap too.
pub(super) async fn outbox_clear(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    match outbox_root(&state, &phone, &tab_id) {
        Ok(root) => outbox_clearing(root).await,
        Err(error) => error,
    }
}

/// `DELETE /api/v1/projects/{project_id}/outbox` — the same Delete all by the
/// project, for the project screen's gallery.
pub(super) async fn project_outbox_clear(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    match project_drop_box_root(&state, &phone, &project_id) {
        Ok(root) => outbox_clearing(root).await,
        Err(error) => error,
    }
}

async fn outbox_clearing(root: PathBuf) -> (StatusCode, Json<serde_json::Value>) {
    let cleared = tokio::task::spawn_blocking(move || outbox::remove_all(&root))
        .await
        .unwrap_or_else(|error| Err(outbox::OutboxError::Io(error.to_string())));
    match cleared {
        Ok(cleared) => (StatusCode::OK, Json(json!({ "removed": cleared.files, "freed": cleared.bytes }))),
        Err(outbox::OutboxError::Io(_)) => {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "delete_failed")
        }
        Err(error) => outbox_error(error),
    }
}

async fn outbox_removal(root: PathBuf, name: String) -> (StatusCode, Json<serde_json::Value>) {
    if !outbox::valid_name(&name) {
        return api_error(StatusCode::NOT_FOUND, "file_not_found");
    }
    let removed = tokio::task::spawn_blocking(move || outbox::remove(&root, &name))
        .await
        .unwrap_or_else(|error| Err(outbox::OutboxError::Io(error.to_string())));
    match removed {
        Ok(()) => (StatusCode::OK, Json(json!({ "removed": true }))),
        // The shared code for an I/O error here is `read_failed`, which the
        // phone words as "could not be loaded" — not what a delete failed at.
        Err(outbox::OutboxError::Io(_)) => {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "delete_failed")
        }
        Err(error) => outbox_error(error),
    }
}

async fn outbox_bytes(root: PathBuf, name: String, query: &HashMap<String, String>, headers: &HeaderMap) -> Response<Body> {
    if !outbox::valid_name(&name) {
        return api_error(StatusCode::NOT_FOUND, "file_not_found").into_response();
    }
    let download = query.get("download").is_some_and(|v| v == "1");
    // Saved under the name it was sent as, not the stamped leaf.
    let filename = outbox::sent_name(&name).to_string();
    let read = tokio::task::spawn_blocking(move || outbox::read(&root, &name))
        .await
        .unwrap_or_else(|error| Err(outbox::OutboxError::Io(error.to_string())));
    let mut response = file_response(read, &filename, download, headers);
    // A leaf can be rewritten under its name, so only a read the phone named
    // by its version (`?v=<modified>-<size>`, `outboxFileUrl`) may be kept:
    // without it the chat's album, the viewer and its Share each pulled the
    // whole picture down the link again, side by side.
    if kept_answer(response.status()) && !download && query.contains_key("v") {
        response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(INBOX_FILE_CACHE));
    }
    as_page(response, &filename, query)
}

/// What `?page=` asks of an HTML file: to be opened in the browser's own tab
/// as a page rather than as its inert text (`as_page`). `Net` is the phone's
/// reader having approved the outside addresses the page loads from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PageMode {
    Offline,
    Net,
}

fn page_mode(query: &HashMap<String, String>) -> Option<PageMode> {
    match query.get("page").map(String::as_str) {
        Some("1") => Some(PageMode::Offline),
        Some("net") => Some(PageMode::Net),
        _ => None,
    }
}

/// The policy of an HTML file opened as a page. `sandbox` without
/// `allow-same-origin` runs it in an opaque origin: the session cookie
/// (`SameSite=Strict`) never rides its requests, no answer of this host is
/// readable to it, and every mutating route refuses its `Origin: null`. Its
/// scripts run; nothing loads from outside, and no form or `<base>`.
pub(super) const PAGE_CSP: &str = "sandbox allow-scripts allow-modals allow-popups; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// [`PAGE_CSP`] once the reader allowed the page's outside loads (a chart
/// library from a CDN, web fonts, pictures): `https:` for those, nothing more.
pub(super) const PAGE_CSP_NET: &str = "sandbox allow-scripts allow-modals allow-popups; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob: https:; style-src 'unsafe-inline' data: blob: https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; worker-src blob:; connect-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// A file answer turned into a page when `?page=` asks for one: only a whole
/// answer for a `.html`/`.htm` leaf the sniff typed as UTF-8 text, never a
/// download. Served as `text/html` under its own sandbox ([`PAGE_CSP`]), which
/// `security_headers` keeps, and never kept by the browser. Anything else is
/// answered unchanged, as its inert text.
pub(super) fn as_page(mut response: Response<Body>, leaf: &str, query: &HashMap<String, String>) -> Response<Body> {
    let Some(mode) = page_mode(query) else { return response };
    let lower = leaf.to_ascii_lowercase();
    let html = lower.ends_with(".html") || lower.ends_with(".htm");
    if !html || query.get("download").is_some_and(|v| v == "1") || response.status() != StatusCode::OK {
        return response;
    }
    let headers = response.headers_mut();
    if headers.get(header::CONTENT_TYPE).map(HeaderValue::as_bytes) != Some(b"text/plain; charset=utf-8") {
        return response;
    }
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("inline"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    let policy = match mode {
        PageMode::Offline => PAGE_CSP,
        PageMode::Net => PAGE_CSP_NET,
    };
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(policy));
    response
}

/// A drop-box read as the phone gets it: typed by the bytes, inline unless it
/// is bytes the phone cannot show or a download was asked for; one range of
/// it when asked (`serve::from_bytes`), so a short film in the chat plays on
/// iOS.
fn file_response(
    read: Result<(Vec<u8>, &'static str), outbox::OutboxError>,
    filename: &str,
    download: bool,
    headers: &HeaderMap,
) -> Response<Body> {
    match read {
        Ok((bytes, kind)) => {
            let disposition = if kind == "application/octet-stream" || download { format!("attachment; filename=\"{filename}\"") } else { "inline".into() };
            serve::from_bytes(headers, bytes, &serve::Head { kind, disposition, etag: None })
        }
        Err(error) => outbox_error(error).into_response(),
    }
}

/// Whether a file answer is one a cache policy applies to: the whole, or a
/// range of it.
fn kept_answer(status: StatusCode) -> bool {
    status == StatusCode::OK || status == StatusCode::PARTIAL_CONTENT
}

/// `GET /api/v1/tabs/{tab_id}/inbox?names=a,b` — what the phone sent into this
/// tab's project inbox, described for the chat's previews: the leaves are the
/// ones its own `@` references name (the composer's, the chat's), each typed
/// by its bytes (`inbox::describe`). Leaves the inbox does not hold are left
/// out. No listing of the whole inbox: the phone asks only for what it wrote.
pub(super) async fn inbox_described(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(tab_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let root = match inbox_root(&state, &phone, &tab_id) {
        Ok(root) => root,
        Err(error) => return error,
    };
    let names = query.get("names").cloned().unwrap_or_default();
    let described = tokio::task::spawn_blocking(move || {
        let names: Vec<&str> = names.split(',').filter(|name| !name.is_empty()).collect();
        inbox::describe(&root, &names)
    })
    .await
    .unwrap_or_else(|error| Err(outbox::OutboxError::Io(error.to_string())));
    match described {
        Ok(files) => (StatusCode::OK, Json(json!({ "files": files }))),
        Err(error) => outbox_error(error),
    }
}

/// `GET /api/v1/tabs/{tab_id}/inbox/{name}` — the bytes of one file the phone
/// sent into this tab's project inbox, for its picture in the chat and the
/// composer. Served exactly as an outbox file is (`outbox_bytes`): typed by
/// its header, a symlink or an unlisted name is `file_not_found`.
pub(super) async fn inbox_file(
    State(state): State<HostState>,
    headers: HeaderMap,
    uri: Uri,
    Path((tab_id, name)): Path<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    let phone = match authenticate_or_ticket(&headers, &state, &uri) {
        Ok(phone) => phone,
        Err(error) => return error.into_response(),
    };
    let root = match inbox_root(&state, &phone, &tab_id) {
        Ok(root) => root,
        Err(error) => return error.into_response(),
    };
    if !inbox::valid_stored_name(&name) {
        return api_error(StatusCode::NOT_FOUND, "file_not_found").into_response();
    }
    let download = query.get("download").is_some_and(|v| v == "1");
    let filename = outbox::sent_name(&name).to_string();
    let read = tokio::task::spawn_blocking(move || inbox::read(&root, &name))
        .await
        .unwrap_or_else(|error| Err(outbox::OutboxError::Io(error.to_string())));
    let mut response = file_response(read, &filename, download, &headers);
    // A leaf carries its arrival stamp and is never rewritten, so the phone
    // may keep its picture: without this every API answer is `no-store` and
    // each remount of the chat pulled the whole original down the link again.
    if kept_answer(response.status()) && !download {
        response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static(INBOX_FILE_CACHE));
    }
    as_page(response, &filename, &query)
}

/// `DELETE /api/v1/tabs/{tab_id}/inbox/{name}` — drop one file the phone sent
/// into this tab's project inbox (a hold on its card in the chat → Delete).
/// The same guards as an outbox delete (`outbox_delete`): the session and the
/// exact origin, and only a leaf `inbox::read` would serve is removed.
pub(super) async fn inbox_delete(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((tab_id, name)): Path<(String, String)>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !exact_origin(&headers, &state) {
        return api_error(StatusCode::FORBIDDEN, "invalid_origin");
    }
    let root = match inbox_root(&state, &phone, &tab_id) {
        Ok(root) => root,
        Err(error) => return error,
    };
    if !inbox::valid_stored_name(&name) {
        return api_error(StatusCode::NOT_FOUND, "file_not_found");
    }
    let removed = tokio::task::spawn_blocking(move || inbox::remove(&root, &name))
        .await
        .unwrap_or_else(|error| Err(outbox::OutboxError::Io(error.to_string())));
    match removed {
        Ok(()) => (StatusCode::OK, Json(json!({ "removed": true }))),
        Err(outbox::OutboxError::Io(_)) => api_error(StatusCode::INTERNAL_SERVER_ERROR, "delete_failed"),
        Err(error) => outbox_error(error),
    }
}

/// How long the phone may keep an inbox picture (`inbox_file`) or a
/// versioned outbox one (`outbox_bytes`): this device only, a day.
pub(super) const INBOX_FILE_CACHE: &str = "private, max-age=86400, immutable";
