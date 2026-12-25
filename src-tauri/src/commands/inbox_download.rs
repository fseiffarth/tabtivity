//! The global inbox for a browser client, which saves a file to the device the
//! user sits at where `mobile_control::global_inbox_open` would open it on this
//! machine's screen.

use crate::services::mobile_control::inbox;
use crate::storage;

/// One inbox file's bytes, base64: how the browser client saves it to the
/// device the user sits at, where [`global_inbox_open`] would open it on the
/// server's screen. Only a listed name (`inbox::global_file`), no longer than
/// the inbox takes.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn global_inbox_read(name: String) -> Result<String, String> {
    app_core::rt::try_blocking("inbox read", move || read_global_file(&storage::state_dir(), &name)).await
}

fn read_global_file(state_dir: &std::path::Path, name: &str) -> Result<String, String> {
    use base64::Engine;
    use std::io::Read;
    let path = inbox::global_file(state_dir, name).ok_or("file_not_found")?;
    let cap = inbox::MAX_INBOX_FILE as u64;
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(cap + 1).read_to_end(&mut bytes))
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > cap {
        return Err("file_too_large".into());
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_listed_name_within_the_cap_is_read() {
        let state = tempfile::tempdir().unwrap();
        assert_eq!(read_global_file(state.path(), "../settings.json").unwrap_err(), "file_not_found");
        assert_eq!(read_global_file(state.path(), "missing.pdf").unwrap_err(), "file_not_found");
    }
}
