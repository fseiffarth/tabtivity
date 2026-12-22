//! The calls answered with a binary frame instead of JSON, so bytes never
//! cross as number arrays. The class check ran before (`handle_call`).

use super::*;

pub(super) async fn answer(ctx: &CoreCtx, id: u64, cmd: &str, args: &Value) -> Answer {
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_string);
    let bytes = match cmd {
        "print_mcp_pdf" => crate::commands::print_mcp::print_mcp_pdf_bytes(&text("id").unwrap_or_default()),
        _ => crate::commands::fs::read_file_bytes_for(ctx, text("path").unwrap_or_default(), text("projectId")).await,
    };
    match bytes {
        Ok(bytes) => Answer::Binary(binary_frame(KIND_RET, id, &bytes)),
        Err(e) => Answer::Text(ret_frame(id, &Err(Value::String(e)))),
    }
}
