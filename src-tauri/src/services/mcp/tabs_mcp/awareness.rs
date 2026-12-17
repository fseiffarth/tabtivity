//! Awareness: what `tabs_list` shows about a sibling beyond its label and CLI,
//! its turn state and its current activity line. Courtesy data, never used to
//! grant or refuse anything; a reading the host does not have is **absent**,
//! never empty or zero.

use super::identity::Binding;
use crate::services::cockpit_meta::{self as meta, Meta};

/// What the sibling's hooks last said about its turn (`working`, `decision`,
/// `done`, `idle`), by launch uid. `None` for a CLI without turn hooks, or one
/// that has not spoken.
pub(super) fn turn_state(uid: &str) -> Option<&'static str> {
    crate::services::agent_turn::state_of(uid).map(|state| state.as_str())
}

/// The activity line in `meta` when it is this spawn's own and still fresh:
/// the two filters `cockpit_get_info` applies to a tab's own line, applied to
/// a sibling's. Cleaned of invisible characters and bounded, because an agent
/// wrote it.
pub(super) fn activity_of(record: &Meta, spawn: &str, now_ms: u64) -> Option<String> {
    let line = record.activity.as_ref().filter(|a| a.spawn == spawn && meta::is_fresh(a.set_at, now_ms))?;
    // Stored text passed the same check when it was written; a line that does
    // not pass now (a hand-edited file) is left out rather than repaired.
    meta::clean_activity(&line.text)
}

/// A sibling's current activity line, read from its saved tab. Only called
/// for a tab that passed `may_exchange`; works with the cockpit lane switched
/// off (then nothing was ever published). The grant gives the tabs seat the
/// cockpit lane's spawn nonce, so the line a tab published is recognised.
pub(super) fn sibling_activity(b: &Binding) -> Option<String> {
    let out = meta::read_in(&b.seat.path(), &b.seat.id, || Ok(())).ok()?;
    activity_of(&out.meta, &b.seat.spawn, crate::clock::now_ms())
}
