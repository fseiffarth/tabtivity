//! The in-memory store: members, messages, the notices out for tabs and the
//! idle wake's and Deliver's claims on them.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

use app_core::sync::LockExt;
use serde::Serialize;

use super::identity::Binding;
use crate::services::root_mcp_security::{admit_keyed, RollingWindows, HOUR};
use super::{LIFE, WAKES_PER_HOUR};

// ── The store ───────────────────────────────────────────────────────────────

/// A granted tab, while its session lives.
pub(super) struct Member {
    pub(super) binding: Binding,
    /// The PTY id the spawn runs under (`PtyOptions.id`): where the hook
    /// marker goes.
    pub(super) pty: String,
    /// The lane session's id (`Session::id`), checked live for listing.
    pub(super) session: String,
    /// The tab is in a turn an idle wake started: it read its inbox while a
    /// wake's notice was out for it, and the user has not typed into it since
    /// ([`human_input`]). What it sends then never wakes the recipient, so two
    /// opted-in tabs cannot keep waking each other.
    pub(super) woken_turn: bool,
}

pub(super) struct Message {
    pub(super) id: String,
    pub(super) from: Binding,
    /// The recipient's saved tab id (its seat shares the sender's state and
    /// scope).
    pub(super) to: String,
    pub(super) sent: Instant,
    pub(super) sent_at: String,
    pub(super) reply_to: Option<String>,
    pub(super) text: String,
    /// The recipient acked it: out of its inbox, still shown to the user.
    pub(super) acked: bool,
    /// A wake already covered it, or the recipient's inbox returned it: no
    /// later wake is claimed for it ([`wake_claims_in`]).
    pub(super) woken: bool,
    /// Sent during the sender's wake-started turn: it never wakes anyone.
    pub(super) from_woken_turn: bool,
}

impl Message {
    pub(super) fn in_scope(&self, state: &Path, scope: &str) -> bool { self.from.seat.state == state && self.from.seat.scope == scope }
    /// Unread by `me` and readable by it: a message sent under another class
    /// (the tab came back under a new one) is neither returned nor counted
    /// toward its inbox cap, nor acked by it.
    pub(super) fn unread_for(&self, me: &Binding) -> bool {
        !self.acked && self.to == me.seat.id && self.in_scope(&me.seat.state, &me.seat.scope) && self.from.class == me.class
    }
}

/// A notice queued for a tab and not yet answered by an inbox read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pending {
    /// The idle wake queued it: the turn it starts is a woken turn.
    Wake,
    /// The user's Deliver click queued it: a turn the user started.
    Deliver,
}

#[derive(Default)]
pub(super) struct World {
    pub(super) members: Vec<Member>,
    pub(super) messages: Vec<Message>,
    /// Saved tabs ([`seat_key`]) a notice is out for. While one is, no wake is
    /// claimed for that tab, however many messages arrive: one notice covers
    /// them all. Cleared when the tab next reads its inbox, when it is
    /// respawned, and when its scope is purged.
    pub(super) pending: HashMap<String, Pending>,
}

/// The key of a saved tab across the store's maps and the wake budgets.
pub(super) fn seat_key(state: &Path, scope: &str, tab: &str) -> String {
    format!("{}\0{scope}\0{tab}", state.display())
}

pub(super) fn world() -> &'static Mutex<World> {
    static WORLD: OnceLock<Mutex<World>> = OnceLock::new();
    WORLD.get_or_init(Default::default)
}

pub(super) static CHANGE_HOOK: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
/// Install the window's ring (`commands::tabs_mcp`), once per process.
pub fn set_change_hook(hook: Box<dyn Fn() + Send + Sync>) { let _ = CHANGE_HOOK.set(hook); }
pub(super) fn changed() { if let Some(hook) = CHANGE_HOOK.get() { hook(); } }

/// Drop messages past [`LIFE`] at `now`; whether any went.
pub(super) fn prune_at(world: &mut World, now: Instant) -> bool {
    let before = world.messages.len();
    world.messages.retain(|m| now.saturating_duration_since(m.sent) < LIFE);
    world.messages.len() != before
}

/// Seat a granted spawn: replaces the member of the same saved tab (a respawn
/// keeps handle and inbox; `register` already revoked the old token).
pub(crate) fn enrol(binding: Binding, pty: &str, session: &str) {
    let mut w = world().lock_ok();
    w.members.retain(|m| !m.binding.same_seat(&binding));
    // A notice queued for the old process may never be answered: a respawn
    // must not leave the tab unwakeable for good.
    w.pending.remove(&seat_key(&binding.seat.state, &binding.seat.scope, &binding.seat.id));
    w.members.push(Member { binding, pty: pty.to_string(), session: session.to_string(), woken_turn: false });
    drop(w);
    changed();
}

/// A reattached session keeps its lane tokens under a new PTY id
/// (`TokenStore::adopt`): the member seated for the old PTY id follows, so the
/// hook marker and a wake still reach the PTY that runs it now.
pub(crate) fn rebind_pty(old: &str, new: &str) {
    let mut w = world().lock_ok();
    for member in w.members.iter_mut().filter(|m| m.pty == old) {
        member.pty = new.to_string();
    }
}

/// Drop what has run out: members whose session is gone (a closed or exited
/// tab stops being listed) and messages past [`LIFE`]. Called at a PTY's exit
/// (`terminal`), and rings the window when anything went. A respawn of the
/// same saved tab is enrolled again and finds its unread.
pub fn sweep() -> bool { sweep_with(&crate::services::root_mcp::session_alive, Instant::now()) }

pub(super) fn sweep_with(alive: &dyn Fn(&str) -> bool, now: Instant) -> bool {
    let mut w = world().lock_ok();
    let before = w.members.len();
    w.members.retain(|m| alive(&m.session));
    let gone = w.members.len() != before;
    let expired = prune_at(&mut w, now);
    drop(w);
    if gone || expired { changed(); }
    gone || expired
}

/// Empty `scope`'s mailbox, in every state dir this process serves: the
/// Local-models-only switch moved (`commands::agent_privacy`), or the user
/// cleared it in the window. How many messages went.
pub fn purge_scope(scope: &str) -> usize {
    let mut w = world().lock_ok();
    let before = w.messages.len();
    w.messages.retain(|m| m.from.seat.scope != scope);
    w.pending.retain(|key, _| key.split('\0').nth(1) != Some(scope));
    let gone = before - w.messages.len();
    drop(w);
    if gone > 0 { changed(); }
    gone
}

// ── The window's view ───────────────────────────────────────────────────────

/// One message as the window lists it (`commands::tabs_mcp`, class `client`):
/// the saved tab ids of sender and recipient, which the window maps to its
/// own tabs, and the full text, shown as plain text marked as written by the
/// sending agent. Never crosses the phone.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    pub from_tab: String,
    pub to_tab: String,
    /// RFC 3339, UTC.
    pub sent_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    pub text: String,
    /// The recipient acked it.
    pub read: bool,
}

/// `scope`'s messages in this process's state dir, oldest first: all of them,
/// or those `tab` (a saved tab id) sent or received.
pub fn traffic(scope: &str, tab: Option<&str>) -> Vec<MessageView> {
    traffic_in(&crate::storage::state_dir(), scope, tab)
}

/// [`traffic`] for a given state dir.
pub fn traffic_in(state: &Path, scope: &str, tab: Option<&str>) -> Vec<MessageView> {
    let mut w = world().lock_ok();
    let expired = prune_at(&mut w, Instant::now());
    let views = w.messages.iter()
        .filter(|m| m.in_scope(state, scope))
        .filter(|m| tab.is_none_or(|t| m.to == t || m.from.seat.id == t))
        .map(|m| MessageView {
            id: m.id.clone(), from_tab: m.from.seat.id.clone(), to_tab: m.to.clone(), sent_at: m.sent_at.clone(),
            reply_to: m.reply_to.clone(), text: m.text.clone(), read: m.acked,
        })
        .collect();
    drop(w);
    if expired { changed(); }
    views
}

pub(super) fn wake_budgets() -> &'static Mutex<RollingWindows> {
    static RATES: OnceLock<Mutex<RollingWindows>> = OnceLock::new();
    RATES.get_or_init(Default::default)
}

/// The per-project idle wake's host-side claims (plan step 7) for every live
/// tab of `scope` — a closed tab, or one whose spawn failed, is not woken: a
/// notice queued for it would wait for a tab that may never return. A tab is
/// claimed when no notice is already out for it, it has an unread message it
/// can read (its class) that no earlier wake or inbox read covered and that
/// was not sent from a woken turn, and its [`WAKES_PER_HOUR`] budget admits
/// one. Its unread messages are then covered and a notice is out for it until
/// it reads its inbox. The saved tab ids claimed, each at most once. The
/// caller has checked the project's opt-in; what it queues is [`NOTICE`].
pub fn wake_claims_in(state: &Path, scope: &str, now: Instant, alive: &dyn Fn(&str) -> bool) -> Vec<String> {
    let mut w = world().lock_ok();
    prune_at(&mut w, now);
    let live: Vec<Binding> = w.members.iter()
        .filter(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && alive(&m.session))
        .map(|m| m.binding.clone())
        .collect();
    let mut claimed = Vec::new();
    for tab in live {
        let key = seat_key(state, scope, &tab.seat.id);
        if w.pending.contains_key(&key) { continue; }
        let wakes = |m: &Message| m.unread_for(&tab) && !m.woken && !m.from_woken_turn;
        if !w.messages.iter().any(wakes) { continue; }
        if !admit_keyed(&mut wake_budgets().lock_ok(), &key, WAKES_PER_HOUR, HOUR, now) { continue; }
        for m in w.messages.iter_mut().filter(|m| m.unread_for(&tab)) { m.woken = true; }
        w.pending.insert(key, Pending::Wake);
        claimed.push(tab.seat.id.clone());
    }
    claimed
}

/// The user's Deliver click for saved tab `tab` of `scope`: `Ok` when the tab
/// is live and has an unread message it can read; a notice is then out for it
/// (so no wake doubles it) and the turn it starts counts as the user's.
/// Otherwise `not_found` (no live tab) or `nothing_unread`. Deliver is the
/// user's own choice, so it is never refused for a notice already out.
pub fn deliver_claim_in(state: &Path, scope: &str, tab: &str, alive: &dyn Fn(&str) -> bool) -> Result<(), &'static str> {
    let mut w = world().lock_ok();
    let Some(binding) = w.members.iter()
        .find(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && m.binding.seat.id == tab && alive(&m.session))
        .map(|m| m.binding.clone())
    else { return Err("not_found") };
    if !w.messages.iter().any(|m| m.unread_for(&binding)) { return Err("nothing_unread"); }
    // Asked for by the user: whatever the tab sends next may wake again.
    if let Some(member) = w.members.iter_mut().find(|m| m.binding.same_seat(&binding)) { member.woken_turn = false; }
    w.pending.insert(seat_key(state, scope, tab), Pending::Deliver);
    Ok(())
}

/// The user typed into PTY `pty` (the window's `noteInputFrom`, desktop or
/// phone): a turn the user started, so its tab's woken turn is over.
pub fn human_input(pty: &str) {
    let mut w = world().lock_ok();
    for member in w.members.iter_mut().filter(|m| m.pty == pty) { member.woken_turn = false; }
}
