//! The saved API key of a runtime: one on a connected machine
//! (`docs/remote_runtime_chat_plan.md` decision 9; part 1, step 1e), or an
//! oMLX on this computer (`RuntimeRecord::saves_key`).
//!
//! The key lives in the OS keychain only, under `remote_credentials`' service
//! and the account `runtime-key:<rt-id>` ([`account`]): never in
//! `settings.json`, argv, an env file, a log, the renderer or the phone. Keys
//! exist for those two only ([`set_for`] refuses another record);
//! removing the runtime removes its key (`local_runtime::remove_at`).
//! `http_local` reads it per request and sends it as `Authorization: Bearer`;
//! `RuntimeInfo` carries only whether one is saved.
//!
//! No function here returns the key in an error string, and nothing here
//! logs: the error strings are fixed codes and sentences. Every read can
//! block on the Secret Service (bounded at 4 s by `remote_credentials::get`):
//! call it from a `*_blocking` body, never on an async worker.
//!
//! Tests never reach the real keychain: under `cfg(test)` the store is an
//! in-memory map per thread ([`test_store`]).

use super::RuntimeRecord;

/// [`set_for`] was asked for a runtime that takes no saved key.
pub const KEY_REFUSED: &str = "local_runtime_key_refused";
/// The key is not 1 to [`MAX_KEY_BYTES`] visible ASCII characters.
pub const INVALID_KEY: &str = "local_runtime_invalid_key";
/// The keyring is locked, so the key could not be removed (and the runtime
/// was kept with it).
pub const KEY_LOCKED: &str = "local_runtime_key_locked";

/// The longest key kept.
pub const MAX_KEY_BYTES: usize = 4096;

/// The keychain account of runtime `id`'s key.
pub fn account(id: &str) -> String {
    format!("runtime-key:{id}")
}

/// Whether `key` may be saved and sent: 1 to [`MAX_KEY_BYTES`] of visible
/// ASCII, no space — it goes into a request head, where a line break would be
/// a header of its own. Pure.
pub fn key_shape_ok(key: &str) -> bool {
    (1..=MAX_KEY_BYTES).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic())
}

/// Save `key` for the saved runtime `id`, which must be usable
/// (`runtime_for`) and take one ([`set_for`]). Blocking.
pub fn set(id: &str, key: &str) -> Result<(), String> {
    set_for(&super::runtime_for(id)?, key)
}

/// Save `key` for `record`: refused unless it is host-bound or an oMLX here
/// ([`KEY_REFUSED`]) or the key has the wrong shape ([`INVALID_KEY`]; the
/// key is not repeated). Surrounding space is trimmed. Blocking.
pub fn set_for(record: &RuntimeRecord, key: &str) -> Result<(), String> {
    if record.host.is_none() && !record.saves_key() {
        return Err(format!("{KEY_REFUSED}: this runtime takes no saved key"));
    }
    let key = key.trim();
    if !key_shape_ok(key) {
        return Err(format!("{INVALID_KEY}: a key is 1 to {MAX_KEY_BYTES} visible characters without spaces"));
    }
    store::set(&account(&record.id), Some(key))
}

/// The key saved for runtime `id`; `None` when there is none, the keychain is
/// locked or unavailable, or what is there could not be sent. Blocking,
/// bounded.
pub fn get(id: &str) -> Option<String> {
    if !super::id_ok(id) {
        return None;
    }
    store::get(&account(id)).filter(|key| key_shape_ok(key))
}

/// Whether a key is saved for runtime `id` (as [`get`] reads it).
pub fn has(id: &str) -> bool {
    get(id).is_some()
}

/// Remove runtime `id`'s key (nothing saved is fine). Blocking.
pub fn clear(id: &str) -> Result<(), String> {
    if !super::id_ok(id) {
        return Ok(());
    }
    store::set(&account(id), None)
}

/// [`clear`] as the runtime's removal runs it: a locked keyring refuses the
/// removal ([`KEY_LOCKED`]), so a key never outlives its record unseen; a
/// system with no keyring at all has nothing to remove.
pub fn clear_for_removal(id: &str) -> Result<(), String> {
    match clear(id) {
        Ok(()) => Ok(()),
        Err(_) if store::locked() => Err(format!("{KEY_LOCKED}: unlock the keyring, then remove the runtime again: its key is kept there")),
        Err(_) => Ok(()),
    }
}

#[cfg(not(test))]
mod store {
    use crate::services::remote_credentials;

    pub(super) fn get(account: &str) -> Option<String> {
        remote_credentials::get(account)
    }

    pub(super) fn set(account: &str, key: Option<&str>) -> Result<(), String> {
        remote_credentials::set(account, key)
    }

    pub(super) fn locked() -> bool {
        remote_credentials::keyring_state() == remote_credentials::KeyringState::Locked
    }
}

#[cfg(test)]
use test_store as store;

/// The keychain inside a test: a map per thread, and a switch that makes
/// writes fail as a locked keyring does. The real keychain is never touched.
#[cfg(test)]
pub(crate) mod test_store {
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;

    thread_local! {
        static KEYS: RefCell<HashMap<String, String>> = RefCell::new(HashMap::new());
        static LOCKED: Cell<bool> = const { Cell::new(false) };
    }

    pub(crate) fn get(account: &str) -> Option<String> {
        KEYS.with(|k| k.borrow().get(account).cloned())
    }

    pub(crate) fn set(account: &str, key: Option<&str>) -> Result<(), String> {
        if locked() {
            return Err("the OS keyring is locked, so nothing was saved".into());
        }
        KEYS.with(|k| match key {
            Some(key) => k.borrow_mut().insert(account.to_string(), key.to_string()),
            None => k.borrow_mut().remove(account),
        });
        Ok(())
    }

    pub(crate) fn locked() -> bool {
        LOCKED.with(Cell::get)
    }

    /// Make this thread's keychain locked (writes fail) or open again.
    pub(crate) fn set_locked(on: bool) {
        LOCKED.with(|l| l.set(on));
    }

    /// Put `key` under `account` directly (a key saved by an older build, or
    /// one of the wrong shape).
    pub(crate) fn plant(account: &str, key: &str) {
        KEYS.with(|k| k.borrow_mut().insert(account.to_string(), key.to_string()));
    }
}
