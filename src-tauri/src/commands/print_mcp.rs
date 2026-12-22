//! The user's half of the print MCP (`services::print_mcp`): list the pending
//! agent print requests (the Print Manager tab and the toast), hand the
//! preview a request's PDF snapshot, and record the user's Approve (claim,
//! then printed or release) or Reject. All three are `core`: the window and a
//! server daemon grant the lane (`Runtime::serves_print`), and a browser
//! client approves in its own print preview and prints through the browser on
//! the machine the user sits at. A desktop's Mobile host grants nothing, so
//! its browser client only ever sees an empty list. The service rings
//! `print-mcp-changed` through the hook installed here, so it stays
//! context-free.

use app_core::CoreCtx;

use crate::services::print_mcp::{self, RequestView, State};

/// Called once from the listener start of the window or a server daemon
/// (`commands::root_mcp`).
pub fn install_change_hook(ctx: &CoreCtx) {
    let ctx = ctx.clone();
    print_mcp::set_change_hook(Box::new(move || {
        ctx.emit(print_mcp::CHANGED_EVENT, ());
    }));
}

/// The requests waiting for the user, oldest first.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_mcp_requests() -> Result<Vec<RequestView>, String> {
    app_core::rt::spawn_blocking(print_mcp::pending).await.map_err(|e| e.to_string())
}

/// The PDF a pending request snapshotted at the agent's call, as a raw IPC
/// body (an `ArrayBuffer`, as `read_file_bytes`). `gone` once it ended.
#[cfg(feature = "desktop")]
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_mcp_pdf(id: String) -> Result<tauri::ipc::Response, String> {
    print_mcp_pdf_bytes(&id).map(tauri::ipc::Response::new)
}

/// [`print_mcp_pdf`] for a host that is not Tauri: a browser's call is
/// answered with a binary frame by `mobile_control::web_client`.
pub fn print_mcp_pdf_bytes(id: &str) -> Result<Vec<u8>, String> {
    let bytes = print_mcp::pdf(id).map_err(|e| e.code().to_string())?;
    Ok(bytes.as_ref().clone())
}

/// The user's decision, in steps: `claim` on Approve & print, before anything
/// is laid out or sent (only one window wins it); then `printed` once the
/// system print dialog took the job, or `release` when nothing was sent (the
/// layout failed, the dialog was cancelled). `rejected` for Reject. `gone`
/// when the request is not in the state the step needs (withdrawn, expired,
/// its tab closed, decided or claimed elsewhere).
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn print_mcp_decide(id: String, outcome: String) -> Result<(), String> {
    let result = match outcome.as_str() {
        "claim" => print_mcp::claim(&id),
        "release" => print_mcp::release(&id),
        "printed" => print_mcp::decide(&id, State::Printed),
        "rejected" => print_mcp::decide(&id, State::Rejected),
        _ => return Err("invalid_outcome".into()),
    };
    result.map_err(|e| e.code().to_string())
}
