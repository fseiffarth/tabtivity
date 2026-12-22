//! The phone's **Board** route (`docs/tab_coordination_plan.md`, section 9):
//! a project's tab messages (posts to every tab, direct messages, the user's
//! own posts, app events) and the files its tabs claim, read-only.
//!
//! The route is in the shape of `markup_objects.rs`: authenticate, the
//! device's own catalog (`scope_of`: a project this phone may not see answers
//! exactly like an unknown one), the project by its public id. The data is the
//! project's `tab_messages.json`, which only the process serving the lane
//! (the window, or a server daemon) writes: this
//! host is another process (or the sidecar, with no window open), so it reads
//! that file through `tabs_mcp::snapshot_in` and never the window's memory.
//! The round counter and Stop live only in that memory, so they are not here.
//!
//! What crosses ([`MobileBoard`]): every tab as this phone's public tab id
//! (null for one it does not see, e.g. a closed one), its label, and every
//! text through `shell_mask` (a floor: agent text can still carry odd
//! tokens). Never a handle, a raw project id, a saved tab id, an absolute
//! path or a schedule target; a host event passes only the few fields below.

use std::collections::HashMap;

use super::markup_objects::scope_of;
use super::*;
use crate::services::tabs_mcp::{self, Kind, Snapshot};
use super::super::protocol::{MobileBoard, MobileBoardClaim, MobileBoardEvent, MobileBoardMessage, MobileBoardTab};

/// How many messages the route returns (the file holds at most 200 a scope).
const MAX_MESSAGES: usize = 200;
/// How many paths of one host event or claim cross, and how long one may be.
const MAX_PATHS: usize = 20;
const MAX_PATH_CHARS: usize = 300;
/// The longest message text (the lane's own bound) and claim note.
const MAX_TEXT_CHARS: usize = tabs_mcp::MAX_TEXT_CHARS;
const MAX_NOTE_CHARS: usize = 300;

/// A saved tab id as this phone knows the tab: its public id and label.
type Known<'a> = HashMap<&'a str, (&'a str, &'a str)>;

fn word(value: &str, max: usize) -> Option<String> {
    (!value.is_empty() && value.len() <= max && value.chars().all(|c| c.is_ascii_lowercase() || c == '_')).then(|| value.to_string())
}

/// A host event as the phone gets it: its name, the tab it is about as a
/// public id, its paths masked and a status word. Nothing else of it.
fn event_view(event: &serde_json::Value, known: &Known<'_>, folders: &[&str]) -> Option<MobileBoardEvent> {
    let name = word(event.get("event")?.as_str()?, 32)?;
    let tab = event.get("tab").and_then(serde_json::Value::as_str).and_then(|saved| known.get(saved)).map(|(public, _)| (*public).to_string());
    let paths = event
        .get("paths")
        .and_then(serde_json::Value::as_array)
        .map(|rows| rows.iter().filter_map(serde_json::Value::as_str).take(MAX_PATHS).map(|p| mask(p, folders, MAX_PATH_CHARS)).collect())
        .unwrap_or_default();
    let status = event.get("status").and_then(serde_json::Value::as_str).and_then(|s| word(s, 16));
    Some(MobileBoardEvent { event: name, tab, paths, status })
}

fn mask(text: &str, folders: &[&str], max: usize) -> String {
    shell_mask::mask_command(text, folders).chars().take(max).collect()
}

/// The board of `snapshot` for a phone that sees `known` (saved tab id →
/// public id and label) in a project whose folders are `folders`. Pure.
pub(super) fn phone_board(snapshot: Snapshot, known: &Known<'_>, folders: &[&str]) -> MobileBoard {
    let public = |saved: &str| known.get(saved).map(|(public, _)| (*public).to_string());
    let skip = snapshot.messages.len().saturating_sub(MAX_MESSAGES);
    let messages: Vec<MobileBoardMessage> = snapshot
        .messages
        .into_iter()
        .skip(skip)
        .map(|m| MobileBoardMessage {
            id: m.id,
            kind: match m.kind {
                Kind::Tab => "tab",
                Kind::User => "user",
                Kind::Host => "host",
            },
            from: m.from_tab.as_deref().and_then(public),
            to: m.to_tab.as_deref().and_then(public),
            board: m.board,
            at_ms: m.sent_ms,
            reply_to: m.reply_to,
            text: mask(&m.text, folders, MAX_TEXT_CHARS),
            event: m.event.as_ref().and_then(|e| event_view(e, known, folders)),
            read_by: m.read_by.iter().filter_map(|saved| public(saved)).collect(),
            read: m.read,
        })
        .collect();
    // Only the claims of tabs this phone sees: a closed tab's claim is stale.
    let claims: Vec<MobileBoardClaim> = snapshot
        .claims
        .into_iter()
        .filter_map(|c| {
            Some(MobileBoardClaim {
                tab: public(&c.tab)?,
                paths: c.paths.iter().take(MAX_PATHS).map(|p| mask(p, folders, MAX_PATH_CHARS)).collect(),
                note: c.note.as_deref().map(|n| mask(n, folders, MAX_NOTE_CHARS)).filter(|n| !n.is_empty()),
                at_ms: c.at_ms,
            })
        })
        .collect();
    // The labels of the tabs the rows name, and only those.
    let mut named: Vec<&str> = Vec::new();
    for id in messages
        .iter()
        .flat_map(|m| [m.from.as_deref(), m.to.as_deref(), m.event.as_ref().and_then(|e| e.tab.as_deref())].into_iter().flatten().chain(m.read_by.iter().map(String::as_str)))
        .chain(claims.iter().map(|c| c.tab.as_str()))
    {
        if !named.contains(&id) {
            named.push(id);
        }
    }
    let mut tabs: Vec<MobileBoardTab> = known
        .values()
        .filter(|(public, _)| named.contains(public))
        .map(|(public, label)| MobileBoardTab { id: (*public).to_string(), label: (*label).to_string() })
        .collect();
    tabs.sort_by(|a, b| a.id.cmp(&b.id));
    MobileBoard { on: true, available: true, tabs, messages, claims }
}

/// The board of a project whose mailbox is off or unreadable: nothing listed.
fn empty_board(on: bool, available: bool) -> MobileBoard {
    MobileBoard { on, available, tabs: Vec::new(), messages: Vec::new(), claims: Vec::new() }
}

/// `GET /api/v1/projects/{project_id}/board` → `{ on, available, tabs: [{ id,
/// label }], messages: [{ id, kind, from, to, board, atMs, replyTo, text,
/// event?, readBy, read }], claims: [{ tab, paths, note?, atMs }] }`, oldest
/// message first. No window needed; no write route exists.
pub(super) async fn project_board(State(state): State<HostState>, headers: HeaderMap, Path(project_id): Path<String>) -> impl IntoResponse {
    let phone = match authenticate(&headers, &state) {
        Ok(phone) => phone,
        Err(error) => return error,
    };
    let scope = match scope_of(&state, &phone, &project_id) {
        Ok(scope) => scope,
        Err(error) => return error,
    };
    let dir = state.config.state_dir.clone();
    if !tabs_mcp::enabled_in(&dir.join("settings.json")) {
        return (StatusCode::OK, Json(json!(empty_board(false, true))));
    }
    let raw = scope.raw_id.clone();
    let read = tokio::task::spawn_blocking(move || tabs_mcp::snapshot_in(&dir, &raw, crate::clock::now_ms())).await;
    let snapshot = match read {
        Ok(Ok(snapshot)) => snapshot,
        Ok(Err(_)) => return (StatusCode::OK, Json(json!(empty_board(true, false)))),
        Err(_) => return api_error(StatusCode::INTERNAL_SERVER_ERROR, "board_failed"),
    };
    let known: Known<'_> = scope
        .tabs()
        .iter()
        .filter_map(|tab| Some((tab.saved_id.as_deref()?, (tab.public.id.as_str(), tab.public.label.as_str()))))
        .collect();
    let mut folders: Vec<String> = vec![scope.root.to_string_lossy().into_owned()];
    folders.extend(scope.tabs().iter().map(|tab| tab.cwd.clone()));
    let folders = folder_spellings(&folders);
    let folders: Vec<&str> = folders.iter().map(String::as_str).collect();
    (StatusCode::OK, Json(json!(phone_board(snapshot, &known, &folders))))
}
