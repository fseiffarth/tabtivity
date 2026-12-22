//! The phone's routes on **decks** (`docs/phone_deck_plan.md`): reading a deck
//! sidecar with its sealed assets, saving it back under a content
//! compare-and-swap, and the clicker relay to the window's presenter.
//!
//! The logic is `deck.rs` (no `HostState`); this file is the guards, the
//! status codes and the desktop call. Every route goes through the phone's own
//! catalog (`files_scope`) and a file is named only by a sealed files token.
//! Nothing path-shaped or raw leaves: the rows are `files::entry` rows, a talk
//! is an opaque id and the deck's leaf name.

use super::*;
use super::super::protocol::{MobilePresentTalk, PresentAction};

/// `GET /api/v1/projects/{project_id}/files/deck?f=<token>` — the deck sidecar
/// the token names: `{ text, version, base, assets }`. `version` is the
/// SHA-256 of the bytes read, which the save names to prove the file is still
/// the one the phone edited. `base` is the base PDF's files row and `assets`
/// the images the deck draws (by the `src` the deck wrote), or none: never a
/// path. Closed (`decks_off`) unless the desktop's deck presenter experiment
/// and the browser are on; local side only.
pub(super) async fn deck_read(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if on_host_side(&query) || !deck::decks_open(&state.config.state_dir) {
        return deck_error(deck::DeckError::Off);
    }
    let Some(token) = query.get("f") else {
        return deck_error(deck::DeckError::NotFound);
    };
    let rel = match files_rel(&state, &raw_id, Some(token)) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    // Reads up to `MAX_DECK` bytes and types the assets: off the executor,
    // under the local deadline (a stalled mount answers `timeout`).
    match deadline::local(move || Ok(deck::read(&root, &rel, &key, &raw_id))).await {
        Ok(Ok(read)) => (StatusCode::OK, Json(json!(read))),
        Ok(Err(error)) => deck_error(error),
        Err(error) => files_error(error),
    }
}

/// `POST /api/v1/projects/{project_id}/files/deck?f=<token>&version=<hex>` —
/// the deck editor's save: the **raw deck text as the body** written over the
/// deck file the token names, provided its bytes still hash to `version` (the
/// one the phone read; else `409 file_changed`). Same guards as an upload —
/// session, exact origin, the browser's scope — plus `decks_off`, and the
/// upload switch and a folder that takes uploads (`403 uploads_off`). Never
/// creates a file, never writes anything but a deck's own name, never takes
/// the remote side. Answers `{ version, file }`: the new version and the
/// file's fresh row.
pub(super) async fn deck_save(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if on_host_side(&query) || !deck::decks_open(&state.config.state_dir) {
        return deck_error(deck::DeckError::Off);
    }
    if !uploads::uploads_open(&state.config.state_dir) {
        return api_error(StatusCode::FORBIDDEN, "uploads_off");
    }
    let Some(token) = query.get("f") else {
        return deck_error(deck::DeckError::NotFound);
    };
    let rel = match files_rel(&state, &raw_id, Some(token)) {
        Ok(rel) => rel,
        Err(error) => return error,
    };
    // The folder takes uploads (no dot segment) — the same word the listing's
    // `uploads` flag says; `save` refuses a hidden segment on its own, too.
    let parent = rel.rsplit_once('/').map_or("", |(parent, _)| parent);
    if !uploads::accepts(parent) {
        return api_error(StatusCode::FORBIDDEN, "uploads_off");
    }
    let Some(version) = query.get("version").cloned() else {
        return deck_error(deck::DeckError::Invalid);
    };
    let key = state.auth.lock_ok().host_key().to_vec();
    // Reads, compares and writes up to `MAX_DECK` bytes: off the executor,
    // and not abandoned at a deadline — a write must end one way or the other.
    let saved = tokio::task::spawn_blocking(move || {
        deck::save(&root, &rel, &version, &body).map(|version| (version, files::entry(&root, &rel, &key, &raw_id)))
    })
    .await
    .unwrap_or_else(|error| Err(deck::DeckError::Io(error.to_string())));
    match saved {
        Ok((version, Some(file))) => (StatusCode::OK, Json(json!({ "version": version, "file": file }))),
        // Written, and then gone or swapped for a link before the row was read.
        Ok((_, None)) => deck_error(deck::DeckError::NotFound),
        Err(error) => deck_error(error),
    }
}

fn deck_error(error: deck::DeckError) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match error {
            deck::DeckError::Off | deck::DeckError::NotFound => StatusCode::NOT_FOUND,
            deck::DeckError::Unsupported => StatusCode::UNSUPPORTED_MEDIA_TYPE,
            deck::DeckError::Invalid => StatusCode::BAD_REQUEST,
            deck::DeckError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            deck::DeckError::Changed => StatusCode::CONFLICT,
            deck::DeckError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        },
        error.code(),
    )
}

/// The desktop's refusal of a clicker request, as the phone's status.
fn present_error(code: &str) -> (StatusCode, Json<serde_json::Value>) {
    api_error(
        match code {
            "not_presenting" => StatusCode::NOT_FOUND,
            // A window older than this host does not know the kind.
            "desktop_unavailable" | "unknown_request" => StatusCode::SERVICE_UNAVAILABLE,
            _ => StatusCode::BAD_REQUEST,
        },
        match code {
            "not_presenting" => "not_presenting",
            "unknown_request" => "desktop_unavailable",
            "desktop_unavailable" => "desktop_unavailable",
            _ => "invalid_request",
        },
    )
}

/// `GET /api/v1/projects/{project_id}/presenting` — the talks a deck presenter
/// runs in the desktop window for this project:
/// `{ talks: [{ id, name, slide, total, step, steps, overlay?, overlays?, stop,
/// notes, black, elapsedMs, paused }], desktop_available? }`. An idle project
/// screen polls this, so it answers `{ talks: [] }` **without** a desktop round
/// trip while the deck experiment (or the browser) is off, and with
/// `desktop_available: false` when no window is open. Only a phone that may
/// reach the project's files (`files_scope`) sees a talk. `?f=<deck token>`
/// answers only the talks of that deck file; without it, talks sharing a name
/// carry their folder's leaf (`deck::place_talks`).
pub(super) async fn presenting(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path(project_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    if !deck::decks_open(&state.config.state_dir) {
        return (StatusCode::OK, Json(json!({ "talks": [] })));
    }
    let (root, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    // `f`: the deck the phone has open — only its own talk is answered.
    let open = match query.get("f") {
        Some(token) => match files_rel(&state, &raw_id, Some(token)) {
            Ok(rel) => Some(rel),
            Err(error) => return error,
        },
        None => None,
    };
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = super::server_bridge::desktop_call(&state, &desktop_socket, &DesktopRequest::PresentState { request_id: new_request_id(), project_id: raw_id }).await;
    if desktop_down(&response) {
        return (StatusCode::OK, Json(json!({ "talks": [], "desktop_available": false })));
    }
    match response {
        Ok(DesktopResponse::PresentState { talks }) => {
            let talks: Vec<MobilePresentTalk> = deck::place_talks(&root, deck::clean_talks(talks), open.as_deref());
            (StatusCode::OK, Json(json!({ "talks": talks })))
        }
        // A window that predates the clicker has no talks to show.
        Ok(DesktopResponse::Error { code, .. }) if code == "unknown_request" => (StatusCode::OK, Json(json!({ "talks": [] }))),
        Ok(DesktopResponse::Error { code, .. }) => present_error(&code),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}

/// The clicker press's body: one of the five actions and, optionally, the stop
/// the phone saw (`stop` of the talk row), which the presenter honours so a
/// double tap or a retry moves the talk one stop, not two.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PresentStepBody {
    action: PresentAction,
    #[serde(default)]
    from: Option<u32>,
}

/// `POST /api/v1/projects/{project_id}/presenting/{talk}/step` — one clicker
/// press: `{ action: "next" | "prev" | "next_slide" | "prev_slide" | "black",
/// from?: number }`. Answers `{ "seen": true }`; `404 not_presenting` when the
/// talk ended or is another project's, `503 desktop_unavailable` with no
/// window. Never end, goto or the grid: the body takes only those five.
pub(super) async fn presenting_step(
    State(state): State<HostState>,
    headers: HeaderMap,
    Path((project_id, talk)): Path<(String, String)>,
    body: Bytes,
) -> impl IntoResponse {
    let phone = match mutation_guard(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let (_, raw_id) = match files_scope(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    if !deck::decks_open(&state.config.state_dir) {
        return deck_error(deck::DeckError::Off);
    }
    let Ok(step) = request_body::parse_json::<PresentStepBody>(&body) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    };
    if !deck::valid_talk_id(&talk) {
        return api_error(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let desktop_socket = state.config.control_dir.join("desktop-control.sock");
    let response = super::server_bridge::desktop_call(&state,
        &desktop_socket,
        &DesktopRequest::PresentStep { request_id: new_request_id(), project_id: raw_id, talk, action: step.action, from: step.from },
    )
    .await;
    if desktop_down(&response) {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable");
    }
    match response {
        Ok(DesktopResponse::Seen) => (StatusCode::OK, Json(json!({ "seen": true }))),
        Ok(DesktopResponse::Error { code, .. }) => present_error(&code),
        _ => api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable"),
    }
}
