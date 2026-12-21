//! What a server daemon, which never has a window, answers in a window's
//! place on the phone API: a catalog without the window's moves, and the
//! `501 server_no_window` refusal in place of `503 desktop_unavailable`.

use super::*;

/// A server daemon's catalog offers nothing only a window does
/// ([`without_window_moves`]); any other host's is as loaded.
pub(super) fn windowless_listing(state: &HostState, catalog: Catalog) -> Catalog {
    if state.web.on_server() {
        without_window_moves(catalog)
    } else {
        catalog
    }
}

/// A catalog as a host that never has a window lists it: the facts row's ⎇
/// worktree and locality moves are the window's — it stops the CLI, carries
/// the conversation and respawns the tab — so no tab offers them, and the
/// phone draws the plain branch.
fn without_window_moves(mut catalog: Catalog) -> Catalog {
    for tab in catalog.projects.iter_mut().flat_map(|project| project.tabs.iter_mut()) {
        tab.public.worktree_movable = false;
        tab.public.location_movable = false;
    }
    catalog
}

/// What a phone request that only a window can answer gets on a server
/// daemon, which never has one: `501 server_no_window` in place of `503
/// desktop_unavailable`. "The window is closed" would have the reader open
/// a desktop app the server does not run; the phone says the browser client
/// does this instead. Everything a window-less host answers itself (the
/// headless owner's paths) is untouched — only the refusal is renamed.
pub(super) const SERVER_NO_WINDOW: &str = "server_no_window";

/// The longest refusal body [`server_window_codes`] reads to tell what it is.
const WINDOW_CODE_BODY_MAX: usize = 4 * 1024;

/// [`SERVER_NO_WINDOW`] for a phone API answer on a server daemon; anything
/// else as it was. A `503` is the only status looked into.
pub(super) async fn server_window_codes(State(on_server): State<bool>, request: Request<Body>, next: Next) -> Response<Body> {
    let phone_api = request.uri().path().starts_with("/api/v1/");
    let response = next.run(request).await;
    if !on_server || !phone_api || response.status() != StatusCode::SERVICE_UNAVAILABLE {
        return response;
    }
    let (parts, body) = response.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, WINDOW_CODE_BODY_MAX).await else {
        return api_error(StatusCode::SERVICE_UNAVAILABLE, "desktop_unavailable").into_response();
    };
    if is_window_refusal(&bytes) {
        return api_error(StatusCode::NOT_IMPLEMENTED, SERVER_NO_WINDOW).into_response();
    }
    Response::from_parts(parts, Body::from(bytes))
}

/// Whether a refusal body is the phone API's `{ "error": "desktop_unavailable" }`.
pub(super) fn is_window_refusal(body: &[u8]) -> bool {
    serde_json::from_slice::<serde_json::Value>(body)
        .is_ok_and(|value| value.get("error").and_then(serde_json::Value::as_str) == Some("desktop_unavailable"))
}
