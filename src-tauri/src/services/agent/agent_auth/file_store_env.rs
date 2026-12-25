//! The variables that make a CLI keep its login in the file `agent_auth`
//! shares, instead of a system credential store.

use crate::paths::OsKind;

/// Environment that makes a CLI keep its login in its file instead of a
/// keyring the fence hides (or that fails inside it), by command basename.
pub fn fence_env(bin: &str) -> &'static [(&'static str, &'static str)] {
    fence_env_on(OsKind::current(), bin)
}

pub(super) fn fence_env_on(os: OsKind, bin: &str) -> &'static [(&'static str, &'static str)] {
    match bin {
        // macOS only: its login keychain follows `$HOME`, so there would be one
        // per scope. Claude has no such switch (`keychain_shim`).
        "agy" if os == OsKind::Macos => &[("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")],
        "cursor-agent" if os == OsKind::Macos => &[("AGENT_CLI_CREDENTIAL_STORE", "file")],
        "muse" => &[("TBH_CREDENTIAL_BACKEND", "file")],
        "droid" => &[("FACTORY_DISABLE_KEYRING", "1")],
        "goose" => &[("GOOSE_DISABLE_KEYRING", "1")],
        "gemini" => &[("GEMINI_FORCE_FILE_STORAGE", "true")],
        "qwen" => &[("QWEN_CODE_FORCE_FILE_STORAGE", "true")],
        "qodercli" => &[("QODER_FORCE_FILE_STORAGE", "true")],
        // `fail`, not `null`: the null backend drops writes silently.
        "vibe" => &[("PYTHON_KEYRING_BACKEND", "keyring.backends.fail.Keyring")],
        _ => &[],
    }
}

/// Apply [`fence_env`] for the spawn's command to its environment. A value
/// the user already set wins.
pub fn apply_fence_env(cmd: &str, env: &mut std::collections::HashMap<String, String>) {
    let bin = cmd.rsplit(['/', '\\']).next().unwrap_or(cmd);
    let bin = bin.strip_suffix(".exe").unwrap_or(bin);
    for (k, v) in fence_env(bin) {
        env.entry((*k).to_string()).or_insert_with(|| (*v).to_string());
    }
}
