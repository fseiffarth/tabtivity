//! A print request over the browser socket (`print_mcp`).

use super::*;

/// An agent's print request on a server: the browser lists it, gets the PDF
/// snapshot as a binary frame, and only its first claim wins.
#[tokio::test]
async fn a_print_request_and_its_pdf_reach_a_browser_and_are_claimed_once() {
    use tokio_tungstenite::tungstenite::Message as WsMessage;
    if run_in_isolated_process("a_print_request_and_its_pdf_reach_a_browser_and_are_claimed_once") {
        return;
    }
    let root = crate::storage::state_dir().join("project");
    std::fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    std::fs::write(root.join("report.pdf"), b"%PDF-1.7\nhello").unwrap();
    crate::storage::write_json(&crate::storage::projects_path(), &json!([{
        "id": "printed", "name": "Fixture", "status": "current", "position": 0,
        "local_file": root.join("project.json"), "directory": root,
    }])).unwrap();
    crate::storage::write_json(&crate::storage::settings_path(), &json!({})).unwrap();
    let (_, session) = crate::services::root_mcp::test_session_bound(crate::services::root_mcp::Caller::Printer, "printed:tab", "printed", "t");
    let asked = crate::services::print_mcp::handle_message(&session, &json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "print_request", "arguments": {"file": "report.pdf"}}})).unwrap();
    let request = asked["result"]["structuredContent"]["id"].as_str().expect("a pending request").to_string();

    let (mut socket, server) = open_test_socket(None).await;
    let ask = |id: u64, cmd: &'static str, args: Value| {
        let frame = json!({"t": "call", "id": id, "cmd": cmd, "args": args}).to_string();
        WsMessage::Text(frame.into())
    };
    let text = |answer: WsMessage| -> Value {
        let WsMessage::Text(text) = answer else { panic!("expected a text answer, got {answer:?}") };
        serde_json::from_str(&text).unwrap()
    };
    socket.send(ask(1, "print_mcp_requests", json!({}))).await.unwrap();
    assert_eq!(text(next_test_message(&mut socket).await)["ok"][0]["id"], request.as_str());
    socket.send(ask(2, "print_mcp_pdf", json!({"id": request}))).await.unwrap();
    let WsMessage::Binary(frame) = next_test_message(&mut socket).await else { panic!("expected the PDF's bytes") };
    assert_eq!(parse_binary_frame(&frame), Some((KIND_RET, 2, &b"%PDF-1.7\nhello"[..])));
    socket.send(ask(3, "print_mcp_decide", json!({"id": request, "outcome": "claim"}))).await.unwrap();
    assert!(text(next_test_message(&mut socket).await).get("err").is_none());
    socket.send(ask(4, "print_mcp_decide", json!({"id": request, "outcome": "claim"}))).await.unwrap();
    assert_eq!(text(next_test_message(&mut socket).await)["err"], "gone", "one claim wins");
    socket.send(ask(5, "print_mcp_pdf", json!({"id": request}))).await.unwrap();
    assert_eq!(text(next_test_message(&mut socket).await)["err"], "gone", "a claimed request hands out no more bytes");
    socket.close(None).await.unwrap();
    server.abort();
}
