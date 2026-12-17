//! The store: members, messages, the notices out for tabs, and the idle wake's
//! and Deliver's claims on them. The working copy lives here in memory; the
//! mailbox is mirrored in the scope's file ([`persist`]) with the order *check
//! under the world lock, patch the file, then change memory*: a failed write
//! answers `unavailable` and changes nothing.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use app_core::sync::LockExt;
use serde::Serialize;
use serde_json::Value;

use super::identity::{Binding, Class, Sender};
use super::persist::{self, Dest, Kind, Op, StoredMessage};
use super::{INBOX_PAGE, MAX_PER_PROCESS, MAX_PER_SCOPE, MAX_UNREAD_PER_TAB, WAKES_PER_HOUR};
use crate::services::root_mcp_security::{admit_keyed, RollingWindows, HOUR};

/// A moment on both clocks: the monotonic one for the budgets, the wall clock
/// (milliseconds since the epoch) for messages, which outlive the process.
#[derive(Clone, Copy, Debug)]
pub struct Now {
    pub at: Instant,
    pub ms: u64,
}

impl Now {
    pub fn real() -> Self {
        Now { at: Instant::now(), ms: crate::clock::now_ms() }
    }
    pub fn plus(self, d: Duration) -> Self {
        Now { at: self.at + d, ms: self.ms + d.as_millis() as u64 }
    }
}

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
    pub(super) state: PathBuf,
    pub(super) scope: String,
    pub(super) id: String,
    pub(super) kind: Kind,
    pub(super) from: Option<Sender>,
    /// The class the message is exchanged under (the sender's, for a tab's).
    pub(super) class: Class,
    pub(super) to: Dest,
    pub(super) sent_ms: u64,
    pub(super) reply_to: Option<String>,
    pub(super) text: String,
    pub(super) event: Option<Value>,
    pub(super) depth: u8,
    /// Saved tab ids that read (acked) it.
    pub(super) read_by: Vec<String>,
    /// A wake already covered it, or the recipient's inbox returned it (or it
    /// was loaded from the file at a start): no later wake is claimed for it
    /// ([`wake_claims_in`]).
    pub(super) woken: bool,
    /// Sent during the sender's wake-started turn: it never wakes anyone.
    pub(super) from_woken_turn: bool,
}

impl Message {
    pub(super) fn in_scope(&self, state: &Path, scope: &str) -> bool {
        self.state == state && self.scope == scope
    }
    pub(super) fn sender_tab(&self) -> Option<&str> {
        self.from.as_ref().map(|s| s.tab.as_str())
    }
    /// Addressed to `me` (or posted where `me` reads) under `me`'s class: a
    /// message sent under another class (the tab came back under a new one)
    /// is neither returned nor counted toward its inbox cap, nor acked by it.
    pub(super) fn readable_by(&self, me: &Binding) -> bool {
        self.in_scope(&me.seat.state, &me.seat.scope)
            && self.class == me.class
            && match &self.to {
                Dest::Tab(tab) => *tab == me.seat.id,
                Dest::Board => self.sender_tab() != Some(me.seat.id.as_str()),
            }
    }
    pub(super) fn read_by_tab(&self, tab: &str) -> bool {
        self.read_by.iter().any(|t| t == tab)
    }
    pub(super) fn unread_for(&self, me: &Binding) -> bool {
        self.readable_by(me) && !self.read_by_tab(&me.seat.id)
    }
    /// The recipient read a direct message (a board post is never "read" as a
    /// whole: each member has its own mark).
    pub(super) fn is_read(&self) -> bool {
        matches!(&self.to, Dest::Tab(tab) if self.read_by_tab(tab))
    }
    pub(super) fn expired(&self, now_ms: u64) -> bool {
        persist::is_expired(matches!(self.to, Dest::Board), self.is_read(), self.sent_ms, now_ms)
    }
    fn to_stored(&self) -> StoredMessage {
        StoredMessage {
            id: self.id.clone(),
            kind: self.kind,
            from: self.from.as_ref().map(Sender::to_stored),
            class: self.class.to_stored(),
            to: self.to.clone(),
            sent_at: self.sent_ms,
            reply_to: self.reply_to.clone(),
            text: (!self.text.is_empty()).then(|| self.text.clone()),
            event: self.event.clone(),
            depth: self.depth,
            read_by: self.read_by.clone(),
        }
    }
    /// A message read back from the file: covered, so a restart wakes nothing.
    fn from_stored(state: &Path, scope: &str, s: StoredMessage) -> Option<Message> {
        let from = match s.from {
            Some(sender) => Some(Sender::from_stored(&sender)?),
            None => None,
        };
        Some(Message {
            state: state.to_path_buf(),
            scope: scope.to_string(),
            id: s.id,
            kind: s.kind,
            from,
            class: Class::from_stored(&s.class)?,
            to: s.to,
            sent_ms: s.sent_at,
            reply_to: s.reply_to,
            text: s.text.unwrap_or_default(),
            event: s.event,
            depth: s.depth,
            read_by: s.read_by,
            woken: true,
            from_woken_turn: false,
        })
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
    /// The scopes (state dir, scope) whose file was read into `messages`.
    loaded: HashSet<(PathBuf, String)>,
}

/// The key of a saved tab across the store's maps and the wake budgets.
pub(super) fn seat_key(state: &Path, scope: &str, tab: &str) -> String {
    format!("{}\0{scope}\0{tab}", state.display())
}

pub(super) fn world() -> &'static Mutex<World> {
    static WORLD: OnceLock<Mutex<World>> = OnceLock::new();
    WORLD.get_or_init(Default::default)
}

static CHANGE_HOOK: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
/// Install the window's ring (`commands::tabs_mcp`), once per process.
pub fn set_change_hook(hook: Box<dyn Fn() + Send + Sync>) { let _ = CHANGE_HOOK.set(hook); }
pub(super) fn changed() { if let Some(hook) = CHANGE_HOOK.get() { hook(); } }

/// Read `scope`'s file into memory on its first use. `Err` when the file is
/// unreadable or unparsable: nothing is loaded, nothing is overwritten, and the
/// next call tries again (so Clear, or a repaired file, brings the scope back).
pub(super) fn ensure_loaded(w: &mut World, state: &Path, scope: &str, now_ms: u64) -> Result<(), ()> {
    let key = (state.to_path_buf(), scope.to_string());
    if w.loaded.contains(&key) { return Ok(()); }
    let file = persist::load(state, scope).map_err(|_| ())?;
    for stored in file.messages {
        if let Some(message) = Message::from_stored(state, scope, stored).filter(|m| !m.expired(now_ms)) {
            w.messages.push(message);
        }
    }
    w.loaded.insert(key);
    Ok(())
}

/// Whether `me`'s scope has a readable mailbox (loading it if need be).
pub(super) fn scope_available(me: &Binding, now: Now) -> bool {
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, &me.seat.state, &me.seat.scope, now.ms).is_ok()
}

/// Drop messages past their life at `now_ms`; whether any went.
pub(super) fn prune_at(world: &mut World, now_ms: u64) -> bool {
    let before = world.messages.len();
    world.messages.retain(|m| !m.expired(now_ms));
    world.messages.len() != before
}

/// Seat a granted spawn: replaces the member of the same saved tab (a respawn
/// keeps handle and inbox; `register` already revoked the old token). A tab
/// that comes up with unread mail gets the hook marker, so its next prompt
/// carries the hint (a restart wakes nothing, but the mail is not forgotten).
pub(crate) fn enrol(binding: Binding, pty: &str, session: &str) {
    enrol_with(binding, pty, session, &|pty| { let _ = crate::services::agent_turn::note_mail(pty); }, crate::clock::now_ms());
}

pub(super) fn enrol_with(binding: Binding, pty: &str, session: &str, mark: &dyn Fn(&str), now_ms: u64) {
    let mut w = world().lock_ok();
    w.members.retain(|m| !m.binding.same_seat(&binding));
    // A notice queued for the old process may never be answered: a respawn
    // must not leave the tab unwakeable for good.
    w.pending.remove(&seat_key(&binding.seat.state, &binding.seat.scope, &binding.seat.id));
    let loaded = ensure_loaded(&mut w, &binding.seat.state, &binding.seat.scope, now_ms).is_ok();
    let unread = loaded && w.messages.iter().any(|m| m.unread_for(&binding) && !m.expired(now_ms));
    w.members.push(Member { binding, pty: pty.to_string(), session: session.to_string(), woken_turn: false });
    drop(w);
    if unread { mark(pty); }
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
/// tab stops being listed) and messages past their life. Called at a PTY's
/// exit (`terminal`), and rings the window when anything went. A respawn of
/// the same saved tab is enrolled again and finds its unread.
pub fn sweep() -> bool { sweep_with(&crate::services::root_mcp::session_alive, Now::real()) }

pub(super) fn sweep_with(alive: &dyn Fn(&str) -> bool, now: Now) -> bool {
    let mut w = world().lock_ok();
    let before = w.members.len();
    w.members.retain(|m| alive(&m.session));
    let gone = w.members.len() != before;
    let expired = prune_at(&mut w, now.ms);
    drop(w);
    if gone || expired { changed(); }
    gone || expired
}

/// Empty `scope`'s mailbox, in every state dir this process serves: the
/// Local-models-only switch moved (`commands::agent_privacy`), or the user
/// cleared it in the window. Memory and file alike; how many messages went.
pub fn purge_scope(scope: &str) -> usize {
    let mut states = vec![crate::storage::state_dir()];
    {
        let w = world().lock_ok();
        let known = w.loaded.iter().filter(|(_, s)| s == scope).map(|(p, _)| p).chain(
            w.members.iter().filter(|m| m.binding.seat.scope == scope).map(|m| &m.binding.seat.state));
        for state in known {
            if !states.contains(state) { states.push(state.clone()); }
        }
    }
    states.iter().map(|state| purge_scope_in(state, scope)).sum()
}

/// [`purge_scope`] for one state dir.
pub fn purge_scope_in(state: &Path, scope: &str) -> usize {
    let mut w = world().lock_ok();
    let before = w.messages.len();
    w.messages.retain(|m| !m.in_scope(state, scope));
    let prefix = format!("{}\0{scope}\0", state.display());
    w.pending.retain(|key, _| !key.starts_with(&prefix));
    let in_memory = before - w.messages.len();
    let on_disk = persist::clear(state, scope);
    drop(w);
    let gone = in_memory.max(on_disk);
    if gone > 0 { changed(); }
    gone
}

// ── The window's view ───────────────────────────────────────────────────────

/// One message as the window lists it (`commands::tabs_mcp`, class `client`):
/// the saved tab ids of sender and recipient, which the window maps to its
/// own tabs, and the full text, shown as plain text marked as written by the
/// sending agent. Never crosses the phone. An empty `from_tab` is a `user` or
/// `host` message; an empty `to_tab` a board post.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MessageView {
    pub id: String,
    pub kind: Kind,
    pub from_tab: String,
    pub to_tab: String,
    /// A post on the project's board.
    pub board: bool,
    /// The class it is exchanged under: `cloud`, `local` or `locked:<project>`.
    pub class: String,
    /// RFC 3339, UTC.
    pub sent_at: String,
    /// Milliseconds since the epoch.
    pub sent_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    pub text: String,
    /// A host event's structured fields (saved tab ids, not handles).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub event: Option<Value>,
    pub depth: u8,
    /// Saved tab ids that read it.
    pub read_by: Vec<String>,
    /// The recipient acked it (a board post: somebody did).
    pub read: bool,
}

pub(super) fn rfc3339(ms: u64) -> String {
    chrono::DateTime::from_timestamp_millis(ms as i64)
        .map_or_else(String::new, |t| t.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

impl Message {
    fn view(&self) -> MessageView {
        let board = matches!(self.to, Dest::Board);
        MessageView {
            id: self.id.clone(),
            kind: self.kind,
            from_tab: self.sender_tab().unwrap_or_default().to_string(),
            to_tab: match &self.to { Dest::Tab(tab) => tab.clone(), Dest::Board => String::new() },
            board,
            class: self.class.to_stored(),
            sent_at: rfc3339(self.sent_ms),
            sent_at_ms: self.sent_ms,
            reply_to: self.reply_to.clone(),
            text: self.text.clone(),
            event: self.event.clone(),
            depth: self.depth,
            read_by: self.read_by.clone(),
            read: if board { !self.read_by.is_empty() } else { self.is_read() },
        }
    }
}

/// `scope`'s messages in this process's state dir, oldest first: all of them,
/// or those `tab` (a saved tab id) sent or received. `Err("unavailable")`
/// when the scope's file cannot be read (the window then offers Clear).
pub fn traffic(scope: &str, tab: Option<&str>) -> Result<Vec<MessageView>, &'static str> {
    traffic_in(&crate::storage::state_dir(), scope, tab)
}

/// [`traffic`] for a given state dir.
pub fn traffic_in(state: &Path, scope: &str, tab: Option<&str>) -> Result<Vec<MessageView>, &'static str> {
    let now = Now::real();
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, now.ms).map_err(|()| "unavailable")?;
    let expired = prune_at(&mut w, now.ms);
    let views = w.messages.iter()
        .filter(|m| m.in_scope(state, scope))
        .filter(|m| tab.is_none_or(|t| matches!(&m.to, Dest::Tab(to) if to == t) || m.sender_tab() == Some(t)))
        .map(Message::view)
        .collect();
    drop(w);
    if expired { changed(); }
    Ok(views)
}

fn wake_budgets() -> &'static Mutex<RollingWindows> {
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
/// caller has checked the project's opt-in; what it queues is the notice.
pub fn wake_claims_in(state: &Path, scope: &str, now: Now, alive: &dyn Fn(&str) -> bool) -> Vec<String> {
    let mut w = world().lock_ok();
    if ensure_loaded(&mut w, state, scope, now.ms).is_err() { return Vec::new(); }
    prune_at(&mut w, now.ms);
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
        if !admit_keyed(&mut wake_budgets().lock_ok(), &key, WAKES_PER_HOUR, HOUR, now.at) { continue; }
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
    ensure_loaded(&mut w, state, scope, crate::clock::now_ms()).map_err(|()| "unavailable")?;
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

// ── What the tools do ───────────────────────────────────────────────────────

/// Why a store call refused.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Refusal {
    /// The scope's file cannot be read or written.
    Unavailable,
    /// A cap is full.
    InboxFull(&'static str),
}

/// The id of the oldest read direct message `select` picks, other than those
/// already chosen.
fn oldest_read(messages: &[Message], select: &dyn Fn(&Message) -> bool, chosen: &[String]) -> Option<String> {
    messages.iter().find(|m| m.is_read() && select(m) && !chosen.contains(&m.id)).map(|m| m.id.clone())
}

/// Leave `to` (a sibling of `me`) a plain-text message: the caps are checked,
/// then the file patched, then memory changed. The new message's id.
pub(super) fn post_tab_message(me: &Binding, to: &Binding, text: String, reply_to: Option<String>, now: Now) -> Result<String, Refusal> {
    let Some(id) = super::identity::new_message_id() else { return Err(Refusal::Unavailable) };
    let (state, scope) = (&me.seat.state, &me.seat.scope);
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, now.ms).map_err(|()| Refusal::Unavailable)?;
    prune_at(&mut w, now.ms);
    let from_woken_turn = w.members.iter().any(|m| m.binding.same_seat(me) && m.woken_turn);
    let unread = w.messages.iter().filter(|m| m.unread_for(to)).count();
    if unread >= MAX_UNREAD_PER_TAB {
        return Err(Refusal::InboxFull("That tab has 20 unread messages. Wait until it has read them."));
    }
    // The scope's and the process's caps: the oldest read messages make room;
    // a store full of unread ones refuses.
    let mut evict: Vec<String> = Vec::new();
    let in_scope = |m: &Message| m.in_scope(state, scope);
    if w.messages.iter().filter(|m| in_scope(m)).count() >= MAX_PER_SCOPE {
        let Some(victim) = oldest_read(&w.messages, &in_scope, &evict) else {
            return Err(Refusal::InboxFull("This project holds too many unread messages. Wait until they are read."));
        };
        evict.push(victim);
    }
    let mut elsewhere: Option<(PathBuf, String, String)> = None;
    if w.messages.len() - evict.len() >= MAX_PER_PROCESS {
        let Some(victim) = oldest_read(&w.messages, &|_| true, &evict) else {
            return Err(Refusal::InboxFull("Too many unread messages are waiting. Wait until they are read."));
        };
        if let Some(m) = w.messages.iter().find(|m| m.id == victim) {
            if in_scope(m) { evict.push(victim); } else { elsewhere = Some((m.state.clone(), m.scope.clone(), victim)); }
        }
    }
    let message = Message {
        state: state.clone(), scope: scope.clone(), id: id.clone(), kind: Kind::Tab, from: Some(me.sender()), class: me.class.clone(),
        to: Dest::Tab(to.seat.id.clone()), sent_ms: now.ms, reply_to, text, event: None, depth: 0, read_by: Vec::new(),
        woken: false, from_woken_turn,
    };
    persist::apply(state, scope, &[Op::Remove(evict.clone()), Op::Insert(Box::new(message.to_stored()))], now.ms)
        .map_err(|_| Refusal::Unavailable)?;
    if let Some((vstate, vscope, victim)) = elsewhere {
        // Another project's read message made room: best effort on its file.
        let _ = persist::apply(&vstate, &vscope, &[Op::Remove(vec![victim.clone()])], now.ms);
        w.messages.retain(|m| m.id != victim);
    }
    w.messages.retain(|m| !evict.contains(&m.id));
    w.messages.push(message);
    Ok(id)
}

/// One message as `tabs_inbox` returns it.
pub(super) struct InboxRow {
    pub(super) id: String,
    pub(super) from: Sender,
    pub(super) sent_ms: u64,
    pub(super) reply_to: Option<String>,
    pub(super) text: String,
}

pub(super) struct Inbox {
    pub(super) rows: Vec<InboxRow>,
    pub(super) total: usize,
    /// The PTY id whose hook marker the read clears.
    pub(super) pty: Option<String>,
    /// Anything changed (an ack or an expiry): the window is rung.
    pub(super) changed: bool,
}

/// The inbox of `me`: the ids in `ack` that are `me`'s are acked first (the
/// file patched before memory), then what is unread is returned, oldest first,
/// one page, with the total.
pub(super) fn read_inbox(me: &Binding, ack: &[String], now: Now) -> Result<Inbox, Refusal> {
    let (state, scope) = (&me.seat.state, &me.seat.scope);
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, now.ms).map_err(|()| Refusal::Unavailable)?;
    let mut changed = prune_at(&mut w, now.ms);
    let acked: Vec<String> = w.messages.iter().filter(|m| m.unread_for(me) && ack.contains(&m.id)).map(|m| m.id.clone()).collect();
    if !acked.is_empty() {
        persist::apply(state, scope, &[Op::Read { ids: acked.clone(), tab: me.seat.id.clone() }], now.ms)
            .map_err(|_| Refusal::Unavailable)?;
        for m in w.messages.iter_mut().filter(|m| acked.contains(&m.id)) { m.read_by.push(me.seat.id.clone()); }
        changed = true;
    }
    // The notice out for this tab is answered. A wake's starts a woken turn.
    let answered = w.pending.remove(&seat_key(state, scope, &me.seat.id));
    let mut pty = None;
    if let Some(member) = w.members.iter_mut().find(|m| m.binding.same_seat(me)) {
        if answered == Some(Pending::Wake) { member.woken_turn = true; }
        pty = Some(member.pty.clone());
    }
    // What the inbox returns has been seen: no later wake is claimed for it.
    for m in w.messages.iter_mut().filter(|m| m.unread_for(me)) { m.woken = true; }
    let unread: Vec<&Message> = w.messages.iter().filter(|m| m.unread_for(me)).collect();
    let total = unread.len();
    let rows = unread.into_iter().take(INBOX_PAGE).filter_map(|m| {
        Some(InboxRow { id: m.id.clone(), from: m.from.clone()?, sent_ms: m.sent_ms, reply_to: m.reply_to.clone(), text: m.text.clone() })
    }).collect();
    Ok(Inbox { rows, total, pty, changed })
}

/// A restart of the process, for a test: everything held in memory for
/// `state` goes (members, messages, notices, the loaded scopes); the files stay.
#[cfg(test)]
pub(super) fn forget_state(state: &Path) {
    let mut w = world().lock_ok();
    w.members.retain(|m| m.binding.seat.state != state);
    w.messages.retain(|m| m.state != state);
    w.loaded.retain(|(s, _)| s != state);
    let prefix = format!("{}\0", state.display());
    w.pending.retain(|key, _| !key.starts_with(&prefix));
}
