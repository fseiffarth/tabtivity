//! The phone's project-file routes: list, entry, search and raw read (this
//! computer's side and a remote host's), upload, folder, project docs, zip and
//! PDF remarks. `files_scope` is the one gate and a file is named only by a
//! sealed token (`files_rel`).

use super::*;

/// The root and raw id a file-browser request reads by (`files.rs`). Closed —
/// `files_off` — unless the host-wide switch is on, read per request; a box
/// or the root console is `files_unavailable`.
pub(super) fn files_scope(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
) -> Result<(PathBuf, String), (StatusCode, Json<serde_json::Value>)> {
    if !files::files_open(&state.config.state_dir) {
        return Err(api_error(StatusCode::NOT_FOUND, "files_off"));
    }
    let catalog = catalog(state, phone)?;
    let Some(project) = catalog.project(project_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "project_not_found"));
    };
    if !is_git_project(project) {
        return Err(api_error(StatusCode::NOT_FOUND, "files_unavailable"));
    }
    Ok((project.root.clone(), project.raw_id.clone()))
}

/// Whether a scope has a remote side the 📁 library may show: a remote (not
/// VM) project whose primary host has an absolute `remote_path`. Never on
/// Windows, which holds no ControlMaster to ride.
pub(super) fn has_host_files(project: &super::super::discovery::ResolvedProject) -> bool {
    !cfg!(target_os = "windows")
        && project.public.kind == ScopeKind::Project
        && project.host == super::super::discovery::ProjectHost::Remote
        && project.primary_host.as_ref().is_some_and(|spec| host_files::root_of(spec).is_some())
}

/// The rows of a listing the desktop side panel folds under "Hidden by
/// extension" — the project's `panel_hidden_endings` on its trusted
/// `projects.json` entry, never the in-folder `project.json` — as the names
/// the phone folds into its Hidden section. None where the registry has no
/// such project (a box) or cannot be read.
fn hidden_ext_of(raw_id: &str, rel: &str, names: &[String]) -> Vec<String> {
    let Ok(entry) = crate::services::remote::project_entry(raw_id) else { return Vec::new() };
    let list = |key: &str| -> Vec<String> {
        entry.extra.get(key).and_then(|value| value.as_array())
            .map(|items| items.iter().filter_map(|item| item.as_str().map(str::to_string)).collect())
            .unwrap_or_default()
    };
    files::hidden_by_ending(&list("panel_hidden_endings"), &list("panel_shown_paths"), rel, names.iter().map(String::as_str))
}

/// Whether a file-browser request asks for the remote side (`?on=host`).
pub(super) fn on_host_side(query: &HashMap<String, String>) -> bool {
    query.get("on").is_some_and(|side| side == "host")
}

/// What a remote-side request reads by: the host, its master's socket as the
/// refresher last found it, and the project's raw id.
type HostFilesScope = (crate::schema::project::RemoteSpec, Option<PathBuf>, String);

/// The [`HostFilesScope`] of a remote-side request — behind the same switch as
/// the local side; a scope with no remote side is `files_unavailable`.
fn host_files_scope(
    state: &HostState,
    phone: &Phone,
    project_id: &str,
) -> Result<HostFilesScope, (StatusCode, Json<serde_json::Value>)> {
    if !files::files_open(&state.config.state_dir) {
        return Err(api_error(StatusCode::NOT_FOUND, "files_off"));
    }
    let catalog = catalog(state, phone)?;
    let Some(project) = catalog.project(project_id) else {
        return Err(api_error(StatusCode::NOT_FOUND, "project_not_found"));
    };
    let Some(spec) = project.primary_host.clone().filter(|_| has_host_files(project)) else {
        return Err(api_error(StatusCode::NOT_FOUND, "files_unavailable"));
    };
    let known = state.catalog.lock_ok().host_control_path(&spec);
    Ok((spec, known, project.raw_id.clone()))
}

/// [`files_rel`] for a remote-side token.
fn host_files_rel(
    state: &HostState,
    raw_id: &str,
    token: Option<&String>,
) -> Result<String, (StatusCode, Json<serde_json::Value>)> {
    let Some(token) = token else {
        return Ok(String::new());
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    host_files::unseal(&key, raw_id, token).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "file_not_found"))
}

pub(super) fn files_error(error: files::FilesError) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match error {
            files::FilesError::Unavailable | files::FilesError::HostOffline => StatusCode::CONFLICT,
            files::FilesError::NotFound => StatusCode::NOT_FOUND,
            files::FilesError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            files::FilesError::TimedOut => StatusCode::GATEWAY_TIMEOUT,
            files::FilesError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        },
        error.code(),
    )
}

/// The relative path a request's token seals, or `file_not_found` — a forged,
/// replayed or stale token reads exactly like a path that is not there.
pub(super) fn files_rel(
    state: &HostState,
    raw_id: &str,
    token: Option<&String>,
) -> Result<String, (StatusCode, Json<serde_json::Value>)> {
    let Some(token) = token else {
        return Ok(String::new());
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    files::unseal(&key, raw_id, token).ok_or_else(|| api_error(StatusCode::NOT_FOUND, "file_not_found"))
}

/// `GET /api/v1/projects/{project_id}/files[?dir=<token>]` — one folder of the
/// project, read-only: sealed tokens, leaf names, kind, size, mtime. No `dir`
/// is the project root. No path appears in the answer. `uploads` says whether
/// **Upload here** may write into this folder (`project_files_upload`): the
/// switch is on and no segment of the folder starts with a dot. `remarks`
/// says whether the reader may write remarks into a PDF of it
/// (`project_files_remarks`). `decks` says whether the phone may open a deck
/// sidecar as an editor (`decks::deck_read`): the browser is on and so is the
/// desktop's deck presenter experiment. `hidden_ext` names the rows the desktop side
/// panel hides by ending (`hidden_ext_of`), which the phone folds away. A
/// file row with an open markup object carries `markup: "open" | "needs"`
/// (`needs`: a question waits on it or ticked marks wait for approval).
///
/// `&on=host` lists the remote side instead: the project's tree on its
/// primary host (`host_files`), with host-side tokens and never `uploads`.
pub(super) async fn project_files_list(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if on_host_side(&query) {
        let (spec, known, raw_id) = match host_files_scope(&state, &phone, &project_id) {
            Ok(scope) => scope,
            Err(error) => return error,
        };
        let rel = match host_files_rel(&state, &raw_id, query.get("dir")) {
            Ok(rel) => rel,
            Err(error) => return error,
        };
        let key = state.auth.lock_ok().host_key().to_vec();
        let (rule_id, rule_rel) = (raw_id.clone(), rel.clone());
        return match state.host_files.list(&spec, known, rel, key, raw_id).await {
            // Read-only: Upload here never writes to the host.
            Ok(listing) => {
                let names: Vec<String> = listing.entries.iter().map(|entry| entry.name.clone()).collect();
                let hidden_ext = deadline::local(move || Ok(hidden_ext_of(&rule_id, &rule_rel, &names))).await.unwrap_or_default();
                let mut answer = json!(listing);
                answer["hidden_ext"] = json!(hidden_ext);
                answer["uploads"] = json!(false);
                answer["remarks"] = json!(false);
                answer["decks"] = json!(false);
                (StatusCode::OK, Json(answer))
            }
            Err(error) => files_error(error),
        };
    }
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let rel = match files_rel(&state, &raw_id, query.get("dir")) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    let accepts = uploads::accepts(&rel);
    // The root also says where its catalog docs stand (the "Project docs"
    // group): names and states, read under the same deadline. A stalled read
    // leaves the array out, which the phone shows as the plain group.
    let docs_root = rel.is_empty().then(|| root.clone());
    let markers = markup_objects::file_markers(&state, &raw_id).await;
    let folder = rel.clone();
    // A directory walk that opens every kept file to type it: off the
    // executor, under the local deadline (a stalled mount answers `timeout`).
    let listed = deadline::local(move || {
        let listing = files::list(&root, &rel, &key, &raw_id)?;
        let names: Vec<String> = listing.entries.iter().map(|entry| entry.name.clone()).collect();
        let hidden_ext = hidden_ext_of(&raw_id, &rel, &names);
        Ok((listing, hidden_ext))
    })
    .await;
    match listed {
        Ok((listing, hidden_ext)) => {
            let marked: Vec<Option<&str>> = listing
                .entries
                .iter()
                .map(|entry| {
                    let rel = if folder.is_empty() { entry.name.clone() } else { format!("{folder}/{}", entry.name) };
                    (entry.kind != "dir").then(|| markers.get(&markups::FileRef::Files(rel)).copied()).flatten()
                })
                .collect();
            let mut answer = json!(listing);
            if let Some(rows) = answer["entries"].as_array_mut() {
                for (row, marker) in rows.iter_mut().zip(marked) {
                    if let Some(marker) = marker {
                        row["markup"] = json!(marker);
                    }
                }
            }
            answer["hidden_ext"] = json!(hidden_ext);
            if let Some(root) = docs_root {
                if let Ok(docs) = deadline::local(move || Ok(project_docs::status(&root))).await {
                    answer["docs"] = json!(docs);
                }
            }
            answer["uploads"] = json!(accepts && uploads::uploads_open(&state.config.state_dir));
            answer["remarks"] = json!(remarks::remarks_open(&state.config.state_dir));
            answer["decks"] = json!(deck::decks_open(&state.config.state_dir));
            (StatusCode::OK, Json(answer))
        }
        Err(error) => files_error(error),
    }
}

/// `GET /api/v1/projects/{project_id}/files/entry?name=<leaf>[&dir=<token>]` —
/// one file or folder of the folder `dir` seals (none: the root), as its
/// listing would row it (`files::lookup`): `{ "entry": … }`, or
/// `file_not_found` when it is no longer there. What the phone's favorites,
/// recents and Mark up's Reload ask instead of listing the whole folder again.
/// `name` is one leaf the browser would list; nothing else is accepted.
/// `&on=host` asks the remote side (`host_files::entry_on`).
pub(super) async fn project_files_entry(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    // The scope first, as every files route answers it: a name is judged
    // only where the files are open.
    let name = query.get("name").filter(|name| files::valid_segment(name)).cloned();
    if on_host_side(&query) {
        let (spec, known, raw_id) = match host_files_scope(&state, &phone, &project_id) {
            Ok(scope) => scope,
            Err(error) => return error,
        };
        let Some(name) = name else {
            return api_error(StatusCode::BAD_REQUEST, "invalid_request");
        };
        let dir = match host_files_rel(&state, &raw_id, query.get("dir")) {
            Ok(rel) => rel,
            Err(error) => return error,
        };
        let key = state.auth.lock_ok().host_key().to_vec();
        return match state.host_files.entry(&spec, known, files::child(&dir, &name), key, raw_id).await {
            Ok(entry) => (StatusCode::OK, Json(json!({ "entry": entry }))),
            Err(error) => files_error(error),
        };
    }
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let Some(name) = name else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let dir = match files_rel(&state, &raw_id, query.get("dir")) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    let rel = files::child(&dir, &name);
    // Opens and sniffs one file: off the executor, as a listing is.
    let found = deadline::local(move || Ok(files::lookup(&root, &rel, &key, &raw_id))).await;
    match found {
        Ok(Some(entry)) => (StatusCode::OK, Json(json!({ "entry": entry }))),
        Err(files::FilesError::TimedOut) => files_error(files::FilesError::TimedOut),
        Ok(None) | Err(_) => api_error(StatusCode::NOT_FOUND, "file_not_found"),
    }
}

/// `GET /api/v1/projects/{project_id}/files/search?q=<words>[&dir=<token>][&ignored=1]`
/// — the project's files and folders whose names hold every word, each with
/// the sealed trail of folders above it (`files::search_in`). `dir` keeps the
/// search inside that folder; `ignored=1` searches what git ignores too, by a
/// bounded walk. Read-only, like the listing; no path appears in the answer,
/// only the leaf names the drawer would show. `&on=host` searches the remote
/// side by a bounded walk (`host_files`), inside `dir` likewise; it has no
/// git listing, so `ignored` changes nothing there.
pub(super) async fn project_files_search(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let q = query.get("q").cloned().unwrap_or_default();
    if on_host_side(&query) {
        let (spec, known, raw_id) = match host_files_scope(&state, &phone, &project_id) {
            Ok(scope) => scope,
            Err(error) => return error,
        };
        if q.len() > files::MAX_QUERY {
            return api_error(StatusCode::BAD_REQUEST, "query_too_long");
        }
        let under = match host_files_rel(&state, &raw_id, query.get("dir")) {
            Ok(rel) => rel,
            Err(error) => return error,
        };
        let key = state.auth.lock_ok().host_key().to_vec();
        return match state.host_files.search(&spec, known, q, under, key, raw_id).await {
            Ok(found) => (StatusCode::OK, Json(json!(found))),
            Err(error) => files_error(error),
        };
    }
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if q.len() > files::MAX_QUERY {
        return api_error(StatusCode::BAD_REQUEST, "query_too_long");
    }
    let under = match files_rel(&state, &raw_id, query.get("dir")) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let scope = files::SearchScope { under, ignored: query.get("ignored").is_some_and(|on| on == "1") };
    let key = state.auth.lock_ok().host_key().to_vec();
    // A git listing or a walk of the whole tree: off the executor, under the
    // local deadline.
    let found = deadline::local(move || files::search_in(&root, &q, &key, &raw_id, &scope)).await;
    match found {
        Ok(found) => (StatusCode::OK, Json(json!(found))),
        Err(error) => files_error(error),
    }
}

/// `GET /api/v1/projects/{project_id}/files/raw?f=<token>[&download=1]` — one
/// file's bytes, typed by its head as the outbox types them (active formats are
/// inert text), for the same viewer. Read-only; the browser's one write is
/// `project_files_upload`, which only adds new files.
///
/// This computer's side streams the file from the descriptor it proved, with
/// no size cap (a text is served as its first `MAX_OUTBOX_FILE` bytes), and
/// answers one `Range` (206), `If-None-Match` (304) and `If-Range` against a
/// strong `ETag` (`serve`). `&on=host` reads a remote-side token's file from
/// the host (`host_files`): a range there is read on its own, at most
/// `MAX_OUTBOX_FILE` per answer; the whole file keeps that cap. `&page=1` or
/// `&page=net` opens an `.html` file as a sandboxed page (`as_page`), as on
/// the outbox and inbox routes.
pub(super) async fn project_files_raw(
    State(state): State<HostState>,
    headers: HeaderMap,
    uri: Uri,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    let phone = match authenticate_or_ticket(&headers, &state, &uri) {
        Ok(phone) => phone,
        Err(error) => return error.into_response(),
    };
    let no_token = || api_error(StatusCode::NOT_FOUND, "file_not_found").into_response();
    let download = query.get("download").is_some_and(|v| v == "1");
    let disposition = |kind: &str, leaf: &str| {
        if kind == "application/octet-stream" || download { attachment_disposition(leaf) } else { "inline".into() }
    };
    if on_host_side(&query) {
        let (spec, known, raw_id) = match host_files_scope(&state, &phone, &project_id) {
            Ok(scope) => scope,
            Err(error) => return error.into_response(),
        };
        let Some(token) = query.get("f") else { return no_token() };
        let rel = match host_files_rel(&state, &raw_id, Some(token)) {
            Ok(rel) => rel,
            Err(error) => return error.into_response(),
        };
        let leaf = rel.rsplit('/').next().unwrap_or_default().to_string();
        // No validator on this side, so an `If-Range` always asks for the whole.
        let range = headers
            .get(header::RANGE)
            .filter(|_| !headers.contains_key(header::IF_RANGE))
            .and_then(|value| value.to_str().ok())
            .map(str::to_string);
        let read = match range {
            Some(range) => state.host_files.read_range(&spec, known, rel, range).await,
            None => state.host_files.read(&spec, known, rel).await.map(|(bytes, kind)| host_files::HostRead::Whole(bytes, kind)),
        };
        let response = match read {
            Ok(host_files::HostRead::Whole(bytes, kind)) => {
                serve::from_bytes(&headers, bytes, &serve::Head { kind, disposition: disposition(kind, &leaf), etag: None })
            }
            Ok(host_files::HostRead::Part { bytes, kind, start, total }) => {
                serve::from_part(bytes, start, total, &serve::Head { kind, disposition: disposition(kind, &leaf), etag: None })
            }
            Ok(host_files::HostRead::Unsatisfiable { kind, total }) => {
                serve::out_of_range(total, &serve::Head { kind, disposition: disposition(kind, &leaf), etag: None })
            }
            Err(error) => files_error(error).into_response(),
        };
        return as_page(response, &leaf, &query);
    }
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error.into_response(),
    };
    let Some(token) = query.get("f") else { return no_token() };
    let rel = match files_rel(&state, &raw_id, Some(token)) {
        Ok(rel) => rel,
        Err(error) => return error.into_response(),
    };
    let leaf = rel.rsplit('/').next().unwrap_or_default().to_string();
    // Only the open and the type sniff wait on the disk here; the body then
    // streams from the descriptor proven by that open.
    match deadline::local(move || files::open_served(&root, &rel)).await {
        Ok(served) => {
            let etag = serve::etag(&served.meta);
            let head = serve::Head { kind: served.kind, disposition: disposition(served.kind, &leaf), etag: Some(&etag) };
            as_page(serve::from_file(&headers, served.file, served.len, &head).await, &leaf, &query)
        }
        Err(error) => files_error(error).into_response(),
    }
}

#[derive(Deserialize)]
pub(super) struct UploadQuery {
    /// The folder's sealed token from its listing; none is the project root.
    #[serde(default)]
    dir: Option<String>,
    /// The phone's file name — a query parameter for the reason `InboxQuery`
    /// gives.
    #[serde(default)]
    name: String,
}

/// An upload's refusal as the phone's status (`uploads::UploadError::code`).
fn upload_error(error: uploads::UploadError) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match error {
            uploads::UploadError::Off | uploads::UploadError::NotFound => StatusCode::NOT_FOUND,
            uploads::UploadError::Refused => StatusCode::FORBIDDEN,
            uploads::UploadError::Empty => StatusCode::BAD_REQUEST,
            uploads::UploadError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            uploads::UploadError::Exists => StatusCode::CONFLICT,
            uploads::UploadError::Full | uploads::UploadError::FoldersFull => StatusCode::INSUFFICIENT_STORAGE,
            uploads::UploadError::Busy => StatusCode::TOO_MANY_REQUESTS,
            uploads::UploadError::Unavailable => StatusCode::CONFLICT,
            uploads::UploadError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        },
        error.code(),
    )
}

/// The project a file-browser write names, after the guards every write
/// shares: a session, the exact origin, the browser's scope (`files_off`,
/// a phone outside the project's list reads `project_not_found`), and the
/// upload switch (`uploads_off`), read per request.
fn upload_scope(
    state: &HostState,
    headers: &HeaderMap,
    project_id: &str,
) -> Result<(Phone, PathBuf, String), (StatusCode, Json<serde_json::Value>)> {
    let phone = authenticate(headers, state)?;
    if !exact_origin(headers, state) {
        return Err(api_error(StatusCode::FORBIDDEN, "invalid_origin"));
    }
    let (root, raw_id) = files_scope(state, &phone, project_id)?;
    if !uploads::uploads_open(&state.config.state_dir) {
        return Err(upload_error(uploads::UploadError::Off));
    }
    Ok((phone, root, raw_id))
}

/// `POST /api/v1/projects/{project_id}/files/upload?name=<leaf>[&dir=<token>]`
/// — the drawer's **Upload here**: the raw body becomes a new file in the
/// folder the phone stands in, under the phone's name (a clash takes a
/// `-2` suffix; nothing is overwritten). Add-only, into an existing folder
/// with no dot segment, logged for the desktop's notice and both undos
/// (`uploads.rs`). The answer is the new file's listing row.
pub(super) async fn project_files_upload(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<UploadQuery>,
    body: Body,
) -> impl IntoResponse {
    let (phone, root, raw_id) = match upload_scope(&state, &headers, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let rel_dir = match files_rel(&state, &raw_id, query.dir.as_ref()) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    // Refused before a byte is staged: a folder that takes none, or a body
    // that says it is past the cap.
    if !uploads::accepts(&rel_dir) {
        return upload_error(uploads::UploadError::Refused);
    }
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > uploads::MAX_UPLOAD_FILE) {
        return upload_error(uploads::UploadError::TooLarge);
    }
    // The room is claimed before a byte is staged: the declared length
    // against the day's budget left after the bodies already on their way
    // (`Full`), and only so many bodies at once (`Busy`). Held until the
    // file has landed or the request has failed.
    // Off the connection executor: it reads the log under the lock a copy
    // into a project holds for its whole length.
    let reserved = {
        let (state_dir, raw_id) = (state.config.state_dir.clone(), raw_id.clone());
        tokio::task::spawn_blocking(move || uploads::reserve(&state_dir, &raw_id, declared)).await
    };
    let reservation = match reserved.unwrap_or_else(|error| Err(uploads::UploadError::Io(error.to_string()))) {
        Ok(reservation) => reservation,
        Err(error) => return upload_error(error),
    };
    // Staged in the sidecar's private folder as it arrives, hashed on the
    // way: never held whole in memory; a body past its claim is cut off.
    let staged = match uploads::stage_body(&state.config.state_dir, body, &reservation).await {
        Ok(staged) => staged,
        Err(error) => return upload_error(error),
    };
    // The device label for the desktop's notice, and the key the answer's
    // row is sealed with.
    let (label, key) = {
        let auth = state.auth.lock_ok();
        let label = auth.devices().into_iter().find(|device| device.id == phone.device_id()).map(|device| device.name);
        (label, auth.host_key().to_vec())
    };
    let state_dir = state.config.state_dir.clone();
    // The staged body copied into the project under the sidecar-wide log
    // lock: off the connection executor. The staging file goes with `staged`.
    let landed = tokio::task::spawn_blocking(move || {
        // The claim goes once the file is logged (or has failed to be).
        let _reservation = reservation;
        uploads::store_staged(&state_dir, &root, &raw_id, &rel_dir, &query.name, &staged, label.as_deref())
            .map(|landed| files::entry(&root, &landed.rel, &key, &raw_id))
    })
    .await
    .unwrap_or_else(|error| Err(uploads::UploadError::Io(error.to_string())));
    match landed {
        Ok(Some(file)) => (StatusCode::CREATED, Json(json!({ "file": file }))),
        Ok(None) => upload_error(uploads::UploadError::NotFound),
        Err(error) => upload_error(error),
    }
}

/// `POST /api/v1/projects/{project_id}/files/folder?name=<name>[&dir=<token>]`
/// — the library's **New folder**: an empty folder under the phone's name in
/// the folder it stands in, behind the upload guards (session, exact origin,
/// both switches) and the same rules (no dot folder, no dot name). Add-only:
/// a taken name is `already_exists`. Answers the folder's listing row.
pub(super) async fn project_files_folder(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<UploadQuery>,
) -> impl IntoResponse {
    let (phone, root, raw_id) = match upload_scope(&state, &headers, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let rel_dir = match files_rel(&state, &raw_id, query.dir.as_ref()) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let (label, key) = {
        let auth = state.auth.lock_ok();
        let label = auth.devices().into_iter().find(|device| device.id == phone.device_id()).map(|device| device.name);
        (label, auth.host_key().to_vec())
    };
    let state_dir = state.config.state_dir.clone();
    let made = tokio::task::spawn_blocking(move || {
        uploads::make_folder(&state_dir, &root, &raw_id, &rel_dir, &query.name, label.as_deref())
            .map(|rel| files::lookup(&root, &rel, &key, &raw_id))
    })
    .await
    .unwrap_or_else(|error| Err(uploads::UploadError::Io(error.to_string())));
    match made {
        Ok(Some(entry)) => (StatusCode::CREATED, Json(json!({ "entry": entry }))),
        Ok(None) => upload_error(uploads::UploadError::NotFound),
        Err(error) => upload_error(error),
    }
}

/// `POST /api/v1/projects/{project_id}/files/docs?name=<leaf>` — a ghost row's
/// **Create** in the "Project docs" group: the catalog doc `name` written into
/// the project root from its template, behind the upload guards (session,
/// exact origin, both switches). Create-new: a taken name is `already_exists`
/// and nothing is touched; a name outside the catalog's creatable docs is
/// `invalid_request`. No upload-log entry and no Undo — it is a template file
/// the user can delete. The answer is the new file's listing row.
pub(super) async fn project_files_docs_create(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<UploadQuery>,
) -> impl IntoResponse {
    let (_, root, raw_id) = match upload_scope(&state, &headers, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    let name = query.name;
    // Creates a file (and opens the new one to type it): off the executor,
    // under the local deadline.
    let made = deadline::local(move || {
        Ok(project_docs::create(&root, &name).map(|()| files::lookup(&root, &name, &key, &raw_id)))
    })
    .await;
    match made {
        Ok(Ok(Some(entry))) => (StatusCode::CREATED, Json(json!({ "entry": entry }))),
        Ok(Ok(None)) => api_error(StatusCode::NOT_FOUND, "file_not_found"),
        Ok(Err(error)) => api_error(
            match error {
                project_docs::CreateError::NotCreatable => StatusCode::BAD_REQUEST,
                project_docs::CreateError::Exists => StatusCode::CONFLICT,
                project_docs::CreateError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
            },
            error.code(),
        ),
        Err(error) => files_error(error),
    }
}

/// `DELETE /api/v1/projects/{project_id}/files/folder?f=<token>` — **Undo** of
/// a **New folder**: only a folder the phone made within the hour, and only
/// while it is still empty (`uploads::remove_made_folder`).
pub(super) async fn project_files_folder_undo(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let (_, root, raw_id) = match upload_scope(&state, &headers, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let Some(token) = query.get("f") else {
        return upload_error(uploads::UploadError::NotFound);
    };
    let rel = match files_rel(&state, &raw_id, Some(token)) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let removed = tokio::task::spawn_blocking(move || uploads::remove_made_folder(&root, &raw_id, &rel))
        .await
        .unwrap_or_else(|error| Err(uploads::UploadError::Io(error.to_string())));
    match removed {
        Ok(()) => (StatusCode::OK, Json(json!({ "removed": true }))),
        Err(error) => upload_error(error),
    }
}

/// `GET /api/v1/projects/{project_id}/files/zip[?dir=<token>][&check=1]` —
/// **Download as zip**: the folder's files as a stored zip, streamed
/// (`files_zip`). This computer's side only; past `files_zip::MAX_ZIP_FILES`
/// files or `MAX_ZIP_BYTES` bytes it is `folder_too_large`, before anything
/// is sent. `check=1` answers only `{ files, bytes, skipped }` (or the
/// refusal), so the phone can say so before it hands the browser a download,
/// and how many files `files_zip::unsafe_entry` leaves out of it by name.
pub(super) async fn project_files_zip(
    State(state): State<HostState>,
    headers: HeaderMap,
    uri: Uri,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response<Body> {
    let phone = match authenticate_or_ticket(&headers, &state, &uri) {
        Ok(phone) => phone,
        Err(error) => return error.into_response(),
    };
    if on_host_side(&query) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request").into_response();
    }
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error.into_response(),
    };
    let rel = match files_rel(&state, &raw_id, query.get("dir")) {
        Ok(rel) => rel,
        Err(error) => return error.into_response(),
    };
    let leaf = if rel.is_empty() { "files".to_string() } else { rel.rsplit('/').next().unwrap_or("files").to_string() };
    let planned = {
        let (root, rel) = (root.clone(), rel.clone());
        deadline::local(move || files_zip::plan(&root, &rel)).await
    };
    let planned = match planned {
        Ok(planned) => planned,
        Err(files::FilesError::TooLarge) => return api_error(StatusCode::PAYLOAD_TOO_LARGE, "folder_too_large").into_response(),
        Err(error) => return files_error(error).into_response(),
    };
    if query.get("check").is_some_and(|on| on == "1") {
        return (StatusCode::OK, Json(json!({ "files": planned.count(), "bytes": planned.bytes, "skipped": planned.skipped }))).into_response();
    }
    let (sender, mut receiver) = tokio::sync::mpsc::channel::<std::io::Result<Bytes>>(4);
    tokio::task::spawn_blocking(move || {
        let writer = files_zip::ChannelWriter::new(sender.clone());
        if let Err(error) = files_zip::write(&root, &planned, writer) {
            // The phone gone is no error worth a send; anything else cuts the body.
            let _ = sender.blocking_send(Err(error));
        }
    });
    let stream = futures_util::stream::poll_fn(move |context| receiver.poll_recv(context));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(header::CONTENT_DISPOSITION, attachment_disposition(&format!("{leaf}.zip")))
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "read_failed").into_response())
}

/// The largest model list a phone keeps (`POST …/model-rows`): OpenCode's
/// picker lists every connected provider's catalog, past the control-message
/// cap with a few keys; `model_rows` bounds the rows after parsing.
pub(super) const MODEL_ROWS_BODY: usize = 512 * 1024;

/// The largest remarks body: a page's worth of highlights and notes is a few
/// KB; the markup bounds (`markup::validate_body`) apply after parsing.
pub(super) const REMARKS_BODY: usize = 2 * 1024 * 1024;

/// `POST /api/v1/projects/{project_id}/files/remarks?f=<token>` — the PDF
/// reader's **Annotate → Save**: highlights and sticky notes appended to the
/// project PDF itself as an incremental update (`remarks.rs`). Same guards as
/// an upload — session, exact origin, the browser's scope — and its own switch
/// (`remarks_off`). The body names the size and mtime the phone read; a file
/// changed since is `409 file_changed`. The answer is the file's fresh row.
pub(super) async fn project_files_remarks(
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
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if !remarks::remarks_open(&state.config.state_dir) {
        return remarks_error(remarks::RemarksError::Off);
    }
    let Some(token) = query.get("f") else {
        return remarks_error(remarks::RemarksError::NotFound);
    };
    let rel = match files_rel(&state, &raw_id, Some(token)) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let Ok(request) = request_body::parse_json::<remarks::RemarksRequest>(&body) else {
        return remarks_error(remarks::RemarksError::Invalid);
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    // Reads and bakes up to MAX_OUTBOX_FILE bytes: off the executor.
    let saved = tokio::task::spawn_blocking(move || {
        remarks::save(&root, &rel, request).map(|()| files::entry(&root, &rel, &key, &raw_id))
    })
    .await
    .unwrap_or_else(|error| Err(remarks::RemarksError::Io(error.to_string())));
    match saved {
        Ok(Some(file)) => (StatusCode::OK, Json(json!({ "file": file }))),
        Ok(None) => remarks_error(remarks::RemarksError::NotFound),
        Err(error) => remarks_error(error),
    }
}

fn remarks_error(error: remarks::RemarksError) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match error {
            remarks::RemarksError::Off | remarks::RemarksError::NotFound => StatusCode::NOT_FOUND,
            remarks::RemarksError::Invalid | remarks::RemarksError::PageMissing => StatusCode::BAD_REQUEST,
            remarks::RemarksError::Unsupported => StatusCode::UNSUPPORTED_MEDIA_TYPE,
            remarks::RemarksError::Changed => StatusCode::CONFLICT,
            remarks::RemarksError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            remarks::RemarksError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        },
        error.code(),
    )
}

/// `DELETE /api/v1/projects/{project_id}/files/upload?f=<token>` — the landed
/// row's **Undo**: deletes the file only while the upload log names it and it
/// is byte-for-byte what the phone sent; anything else is `file_not_found`.
/// Answers `{ "undone": true }`.
pub(super) async fn project_files_upload_undo(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let (_, root, raw_id) = match upload_scope(&state, &headers, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let Some(token) = query.get("f") else {
        return upload_error(uploads::UploadError::NotFound);
    };
    let rel = match files_rel(&state, &raw_id, Some(token)) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let state_dir = state.config.state_dir.clone();
    // Re-hashes the file (up to MAX_INBOX_FILE bytes): off the executor.
    let undone = tokio::task::spawn_blocking(move || uploads::undo(&state_dir, &root, &raw_id, &rel))
        .await
        .unwrap_or_else(|error| Err(uploads::UploadError::Io(error.to_string())));
    match undone {
        // A body, not a 204: the phone's `api()` reads every answer as JSON.
        Ok(()) => (StatusCode::OK, Json(json!({ "undone": true }))),
        Err(error) => upload_error(error),
    }
}

/// `attachment` with the leaf as the saved name. A project file's name is any
/// UTF-8 (unlike an outbox leaf), so it goes as RFC 6266's `filename*`, with a
/// plain-ASCII `filename` beside it for a browser that reads only that.
fn attachment_disposition(name: &str) -> String {
    let ascii: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') { c } else { '_' })
        .collect();
    let mut encoded = String::new();
    for byte in name.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}
