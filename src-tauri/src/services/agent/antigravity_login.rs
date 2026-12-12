//! Whether Antigravity's stored login still works, asked of the CLI itself.
//!
//! The store's file only says a login was once written (`agent_auth`): an
//! expired or revoked one is still a non-empty file. `agy login --status`
//! (1.5.28 and later) exits 0 when signed in and 1 when not, so it can say what
//! the file cannot. The answer refines `signed_in` for Antigravity in Manage CLIs
//! and the CLIs overview (`commands::agents::refine_antigravity_login`):
//!
//! - **Exit 0** signed in, **exit 1** not, **anything else** (a crash, a
//!   timeout, a CLI that did not start, an older `agy` that has no `login`)
//!   unknown, which keeps the file's answer. Only the exit code is read: the
//!   words it prints (a keyring warning, `Error: not signed in; …`) are never
//!   kept or shown.
//! - **Never without a login.** The check is asked only of a store that holds
//!   one (`agent_auth::signed_in_in`) and only of a host `agy` that has the
//!   subcommand (`agent_registry::antigravity_has_login_command`).
//! - **Cached** like the usage read, keyed by the stored login file's
//!   fingerprint (size and mtime): a sign-in tab that ends writes a new file
//!   (`agent_auth` places it), so the next read asks again at once instead of
//!   waiting out the answer for the old one. The cache is also bounded in time
//!   ([`remembered`]), since an expiry changes no file.
//!
//! The spawn itself is in `commands::agents` (it needs the probe fence);
//! everything that can be decided without a CLI is here. AppHandle-free.

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

/// The agent id its login is kept under (`agent_auth`).
pub const AGENT_ID: &str = "antigravity";

/// The arguments of the check. A subcommand of the CLI, never a prompt.
pub const STATUS_ARGV: [&str; 2] = ["login", "--status"];

/// How long the CLI gets to answer. The check makes no network call that this
/// build knows of, but a slow keyring lookup (`dial unix …/bus`) is why it is
/// bounded at all.
pub const CHECK_TIMEOUT: Duration = Duration::from_secs(10);

/// What the CLI said about the stored login.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginCheck {
    SignedIn,
    SignedOut,
    /// No answer worth acting on: the file's answer stands.
    Unknown,
}

/// The check's answer from the exit code of `agy login --status`: 0 signed in,
/// 1 not, anything else (including no code, a signal) unknown.
pub fn from_exit(code: Option<i32>) -> LoginCheck {
    match code {
        Some(0) => LoginCheck::SignedIn,
        Some(1) => LoginCheck::SignedOut,
        _ => LoginCheck::Unknown,
    }
}

/// The `signed_in` a row shows once the CLI has been asked: the file's answer,
/// unless the CLI says it is signed out. A CLI that says signed in does not
/// make an empty store a login, and one that cannot say changes nothing.
pub fn refine(file_says: bool, check: LoginCheck) -> bool {
    file_says && check != LoginCheck::SignedOut
}

/// A stand-in for the stored login's identity: its size and modification time.
/// `None` when the store holds no login file, which is also the answer to
/// "must the CLI be asked": it is not.
pub fn fingerprint_in(state_dir: &Path) -> Option<String> {
    if !crate::services::agent_auth::signed_in_in(state_dir, AGENT_ID) {
        return None;
    }
    let paths = crate::services::agent_registry::auth_registry()
        .into_iter()
        .find(|(id, _)| *id == AGENT_ID)
        .map(|(_, paths)| paths)?;
    let mut parts = Vec::new();
    for path in paths {
        let meta = std::fs::metadata(crate::services::agent_auth::store_path_in(state_dir, AGENT_ID, path)).ok();
        let (len, at) = meta
            .map(|m| {
                let at = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_nanos());
                (m.len(), at)
            })
            .unwrap_or((0, 0));
        parts.push(format!("{len}:{at}"));
    }
    Some(parts.join(","))
}

/// How long an answer is kept while the login file stays as it is. A signed-in
/// answer is the common one and the CLI is slow to start, so it is kept longer;
/// a signed-out one is looked at again sooner (the user may have just signed in
/// from a tab that has not been placed yet); an unknown one is not retried on
/// every redraw of a view.
pub fn keep_for(check: LoginCheck) -> Duration {
    match check {
        LoginCheck::SignedIn => Duration::from_secs(300),
        LoginCheck::SignedOut => Duration::from_secs(60),
        LoginCheck::Unknown => Duration::from_secs(30),
    }
}

struct Remembered {
    fingerprint: String,
    check: LoginCheck,
    at: Instant,
}

static LAST: Mutex<Option<Remembered>> = Mutex::new(None);
static READ: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// One check at a time: a second caller waits, then finds the first's answer in
/// the cache instead of starting the CLI again.
pub async fn read_lock() -> tokio::sync::MutexGuard<'static, ()> {
    READ.lock().await
}

/// The answer kept for this login file, while it is young enough.
pub fn remembered(fingerprint: &str) -> Option<LoginCheck> {
    remembered_at(fingerprint, Instant::now())
}

fn remembered_at(fingerprint: &str, now: Instant) -> Option<LoginCheck> {
    let last = LAST.lock().ok()?;
    let kept = last.as_ref().filter(|kept| kept.fingerprint == fingerprint)?;
    (now.saturating_duration_since(kept.at) < keep_for(kept.check)).then_some(kept.check)
}

/// Keep the answer for `fingerprint`, replacing any other.
pub fn remember(fingerprint: &str, check: LoginCheck) {
    if let Ok(mut last) = LAST.lock() {
        *last = Some(Remembered { fingerprint: fingerprint.to_string(), check, at: Instant::now() });
    }
}

/// Forget the kept answer (a sign-out or a test).
pub fn forget() {
    if let Ok(mut last) = LAST.lock() {
        *last = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The kept answer is process-wide: the tests that touch it run one at a time.
    static SERIAL: Mutex<()> = Mutex::new(());

    #[test]
    fn the_exit_code_is_the_whole_answer() {
        assert_eq!(from_exit(Some(0)), LoginCheck::SignedIn);
        assert_eq!(from_exit(Some(1)), LoginCheck::SignedOut);
        for other in [Some(2), Some(127), Some(-1), Some(255), None] {
            assert_eq!(from_exit(other), LoginCheck::Unknown, "{other:?}");
        }
    }

    #[test]
    fn only_a_signed_out_answer_overrules_the_file() {
        assert!(refine(true, LoginCheck::SignedIn));
        assert!(refine(true, LoginCheck::Unknown));
        assert!(!refine(true, LoginCheck::SignedOut));
        // Never the other way: no file, no login, whatever the CLI says.
        assert!(!refine(false, LoginCheck::SignedIn));
        assert!(!refine(false, LoginCheck::Unknown));
        assert!(!refine(false, LoginCheck::SignedOut));
    }

    #[test]
    fn no_stored_login_has_no_fingerprint_and_so_no_spawn() {
        let state = tempfile::tempdir().unwrap();
        assert_eq!(fingerprint_in(state.path()), None);
        // An empty file is no login either (`agent_auth::store_holds_login`).
        let path = crate::services::agent_registry::auth_registry()
            .into_iter()
            .find(|(id, _)| *id == AGENT_ID)
            .map(|(_, paths)| crate::services::agent_auth::store_path_in(state.path(), AGENT_ID, &paths[0]))
            .unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"").unwrap();
        assert_eq!(fingerprint_in(state.path()), None);
    }

    #[test]
    fn a_stored_login_has_a_fingerprint_that_moves_with_the_file() {
        let state = tempfile::tempdir().unwrap();
        let path = crate::services::agent_registry::auth_registry()
            .into_iter()
            .find(|(id, _)| *id == AGENT_ID)
            .map(|(_, paths)| crate::services::agent_auth::store_path_in(state.path(), AGENT_ID, &paths[0]))
            .unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{\"made-up\":1}").unwrap();
        let first = fingerprint_in(state.path()).expect("a stored login");
        assert_eq!(fingerprint_in(state.path()).as_deref(), Some(first.as_str()));
        std::fs::write(&path, b"{\"made-up\":123456}").unwrap();
        assert_ne!(fingerprint_in(state.path()).as_deref(), Some(first.as_str()));
    }

    #[test]
    fn an_answer_is_kept_for_its_own_login_file_and_for_a_while() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        forget();
        assert_eq!(remembered("a"), None);
        remember("a", LoginCheck::SignedOut);
        assert_eq!(remembered("a"), Some(LoginCheck::SignedOut));
        // Another login file (a sign-in tab ended and wrote a new one): ask again.
        assert_eq!(remembered("b"), None);
        // A signed-out answer is looked at again sooner than a signed-in one.
        let now = Instant::now();
        assert_eq!(remembered_at("a", now + Duration::from_secs(61)), None);
        remember("a", LoginCheck::SignedIn);
        assert_eq!(remembered_at("a", now + Duration::from_secs(61)), Some(LoginCheck::SignedIn));
        assert_eq!(remembered_at("a", now + Duration::from_secs(301)), None);
        assert!(keep_for(LoginCheck::SignedOut) < keep_for(LoginCheck::SignedIn));
        forget();
    }

    #[test]
    fn the_check_is_a_subcommand_never_a_prompt() {
        assert_eq!(STATUS_ARGV, ["login", "--status"]);
    }
}
