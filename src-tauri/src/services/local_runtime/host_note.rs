//! The last owner refusal of a runtime on a connected machine, by runtime id
//! (`docs/remote_runtime_chat_plan.md` decision 6): which account the remote
//! owner check found on the server's port, for the `listener_refused` state's
//! sentence. In memory only, for this app session; nothing is persisted.

use std::collections::HashMap;
use std::sync::Mutex;

/// Notes kept at most (one per saved runtime is far below this).
const MAX_NOTES: usize = 64;
/// The longest account name kept, in characters.
const MAX_ACCOUNT_CHARS: usize = 64;

/// Who holds the remote port: the listener's uid and, when the machine said,
/// its account name (the machine's text: control characters dropped, cut).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRefusalNote {
    pub uid: u32,
    pub account: Option<String>,
}

static NOTES: Mutex<Option<HashMap<String, HostRefusalNote>>> = Mutex::new(None);

fn with<R>(f: impl FnOnce(&mut HashMap<String, HostRefusalNote>) -> R) -> R {
    let mut guard = NOTES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    f(guard.get_or_insert_with(HashMap::new))
}

/// Remember `note` as runtime `id`'s last refusal (replacing an older one).
/// An id that is not a runtime id, or a full map, keeps nothing.
pub fn note(id: &str, note: HostRefusalNote) {
    if !super::id_ok(id) {
        return;
    }
    let account = note
        .account
        .map(|a| a.chars().filter(|c| !c.is_control()).take(MAX_ACCOUNT_CHARS).collect::<String>())
        .filter(|a| !a.trim().is_empty());
    with(|notes| {
        if notes.len() < MAX_NOTES || notes.contains_key(id) {
            notes.insert(id.to_string(), HostRefusalNote { uid: note.uid, account });
        }
    });
}

/// Runtime `id`'s last refusal, if one is noted.
pub fn get(id: &str) -> Option<HostRefusalNote> {
    with(|notes| notes.get(id).cloned())
}

/// Forget runtime `id`'s refusal (the check passed, or the runtime went).
pub fn clear(id: &str) {
    with(|notes| notes.remove(id));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_note_is_kept_replaced_cleaned_and_cleared() {
        let id = "rt-notetest1";
        assert_eq!(get(id), None);
        note(id, HostRefusalNote { uid: 1001, account: Some("mallory".into()) });
        assert_eq!(get(id), Some(HostRefusalNote { uid: 1001, account: Some("mallory".into()) }));
        note(id, HostRefusalNote { uid: 1002, account: Some(format!("eve\u{1b}[31m{}", "x".repeat(100))) });
        let kept = get(id).unwrap();
        assert_eq!(kept.uid, 1002);
        let account = kept.account.unwrap();
        assert!(!account.contains('\u{1b}') && account.chars().count() == MAX_ACCOUNT_CHARS, "{account}");
        note(id, HostRefusalNote { uid: 7, account: Some(" ".into()) });
        assert_eq!(get(id).unwrap().account, None, "a blank name is none");
        clear(id);
        assert_eq!(get(id), None);
        note("not-a-runtime", HostRefusalNote { uid: 1, account: None });
        assert_eq!(get("not-a-runtime"), None);
    }
}
