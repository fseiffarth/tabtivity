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
use super::persist::{self, Dest, Kind, Op, StoredClaim, StoredMessage};
use super::{
    INBOX_PAGE, MAX_BOARD_POSTS, MAX_HOST_EVENTS, MAX_PER_PROCESS, MAX_PER_SCOPE, MAX_ROUNDS, MAX_UNREAD_PER_TAB, WAKES_PER_HOUR,
};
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
    /// How many hops of an agent-to-agent chain this tab is in: after each
    /// read the highest `depth + 1` of the `tab` messages returned, 0 once the
    /// user's own message was. A wake is claimed only for a message whose
    /// depth is under [`MAX_ROUNDS`], so a chain the user started runs a
    /// bounded number of hops.
    pub(super) depth: u8,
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
                // A helper reads no board: it works for the tab that asked for it.
                Dest::Board => me.helper_of.is_none() && self.sender_tab() != Some(me.seat.id.as_str()),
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
        })
    }
}

/// One tab's claim on project paths, in memory (`tabs_claim`).
#[derive(Clone, Debug)]
pub(super) struct ClaimRec {
    pub(super) state: PathBuf,
    pub(super) scope: String,
    /// The claiming saved tab.
    pub(super) tab: String,
    pub(super) class: Class,
    /// Project-relative; a trailing `/` marks a folder.
    pub(super) paths: Vec<String>,
    pub(super) note: Option<String>,
    pub(super) at_ms: u64,
}

impl ClaimRec {
    fn to_stored(&self) -> StoredClaim {
        StoredClaim { tab: self.tab.clone(), class: self.class.to_stored(), paths: self.paths.clone(), note: self.note.clone(), at: self.at_ms }
    }
    fn from_stored(state: &Path, scope: &str, c: StoredClaim) -> Option<ClaimRec> {
        Some(ClaimRec { state: state.to_path_buf(), scope: scope.to_string(), tab: c.tab, class: Class::from_stored(&c.class)?, paths: c.paths, note: c.note, at_ms: c.at })
    }
    fn in_scope(&self, state: &Path, scope: &str) -> bool { self.state == state && self.scope == scope }
}

/// A notice queued for a tab and not yet answered by an inbox read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pending {
    /// The idle wake queued it.
    Wake,
    /// The user's Deliver click, or a user's post, queued it.
    Deliver,
    /// The host queued it for a helper and its parent ([`host_claim_in`]).
    Host,
}

#[derive(Default)]
pub(super) struct World {
    pub(super) members: Vec<Member>,
    pub(super) messages: Vec<Message>,
    /// Who claims what ([`set_claim`]): at most one record per saved tab.
    pub(super) claims: Vec<ClaimRec>,
    /// Saved tabs ([`seat_key`]) a notice is out for. While one is, no wake is
    /// claimed for that tab, however many messages arrive: one notice covers
    /// them all. Cleared when the tab next reads its inbox, when it is
    /// respawned, and when its scope is purged.
    pub(super) pending: HashMap<String, Pending>,
    /// The scopes the user stopped (`set_hold`): no automatic turn is claimed.
    pub(super) held: HashSet<(PathBuf, String)>,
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
/// Ring the window: something the lane shows changed (helper requests do it too).
pub fn notify_changed() { changed(); }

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
    for stored in file.claims {
        if let Some(claim) = ClaimRec::from_stored(state, scope, stored).filter(|c| !persist::claim_expired(c.at_ms, now_ms)) {
            w.claims.push(claim);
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
    let before = world.messages.len() + world.claims.len();
    world.messages.retain(|m| !m.expired(now_ms));
    world.claims.retain(|c| !persist::claim_expired(c.at_ms, now_ms));
    world.messages.len() + world.claims.len() != before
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
    w.members.push(Member { binding, pty: pty.to_string(), session: session.to_string(), depth: 0 });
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
pub fn sweep() -> bool { sweep_with(&crate::services::root_mcp::session_alive, &tab_exists, Now::real()) }

/// Whether the saved tab of `b` is still in its scope's layout: a respawn
/// keeps it, a close does not. Anything but a plain "no such tab" counts as
/// still there.
fn tab_exists(b: &Binding) -> bool {
    tab_in_layout(&b.seat.state, &b.seat.scope, &b.seat.id)
}

/// [`tab_exists`] for a saved tab id of `scope` (the helpers' pass has no binding for an asker that left).
pub(super) fn tab_in_layout(state: &Path, scope: &str, tab: &str) -> bool {
    use crate::services::workspace::{read_tab_in, TAB_NOT_FOUND};
    let path = crate::services::mobile_control::headless::session_file(state, scope);
    !matches!(read_tab_in(&path, tab, || Ok(())), Err(e) if e == TAB_NOT_FOUND)
}

pub(super) fn sweep_with(alive: &dyn Fn(&str) -> bool, exists: &dyn Fn(&Binding) -> bool, now: Now) -> bool {
    let mut w = world().lock_ok();
    let before = w.members.len();
    let (kept, left): (Vec<Member>, Vec<Member>) = std::mem::take(&mut w.members).into_iter().partition(|m| alive(&m.session));
    w.members = kept;
    let gone = w.members.len() != before;
    // A claim ends when its tab is closed, not when it respawns: a left tab
    // that is still in the layout keeps its claim (until it expires).
    let closed: Vec<(PathBuf, String, String)> = left.iter().filter(|m| !exists(&m.binding))
        .map(|m| (m.binding.seat.state.clone(), m.binding.seat.scope.clone(), m.binding.seat.id.clone())).collect();
    for member in left.iter().filter(|m| !exists(&m.binding)) {
        let (state, scope, tab) = (&member.binding.seat.state, &member.binding.seat.scope, &member.binding.seat.id);
        if w.claims.iter().any(|c| c.in_scope(state, scope) && c.tab == *tab) {
            let _ = persist::apply(state, scope, &[Op::SetClaim { tab: tab.clone(), claim: None }], now.ms);
            w.claims.retain(|c| !(c.in_scope(state, scope) && c.tab == *tab));
        }
    }
    let expired = prune_at(&mut w, now.ms);
    drop(w);
    // Its helpers go with it (never while the lane's lock is held).
    for (state, scope, tab) in &closed { crate::services::tab_helpers::parent_closed(state, scope, tab, now.ms); }
    if gone || expired { changed(); }
    gone || expired
}

/// Empty `scope`'s mailbox, in every state dir this process serves: the
/// Local-models-only switch moved (`commands::agent_privacy`), or the user
/// cleared it in the window. Memory and file alike; how many messages went.
pub fn purge_scope(scope: &str) -> usize { purge_everywhere(scope, false) }

/// [`purge_scope`] for the Local-models-only flip: the scope's claims go too
/// (what the tabs of the old setting said about their work), not only the
/// messages.
pub fn purge_scope_and_claims(scope: &str) -> usize { purge_everywhere(scope, true) }

fn purge_everywhere(scope: &str, claims: bool) -> usize {
    let mut states = vec![crate::storage::state_dir()];
    {
        let w = world().lock_ok();
        let known = w.loaded.iter().filter(|(_, s)| s == scope).map(|(p, _)| p).chain(
            w.members.iter().filter(|m| m.binding.seat.scope == scope).map(|m| &m.binding.seat.state));
        for state in known {
            if !states.contains(state) { states.push(state.clone()); }
        }
    }
    states.iter().map(|state| purge_in(state, scope, claims)).sum()
}

/// [`purge_scope`] for one state dir.
pub fn purge_scope_in(state: &Path, scope: &str) -> usize { purge_in(state, scope, false) }

/// [`purge_scope_and_claims`] for one state dir.
pub fn purge_scope_and_claims_in(state: &Path, scope: &str) -> usize { purge_in(state, scope, true) }

fn purge_in(state: &Path, scope: &str, claims: bool) -> usize {
    let mut w = world().lock_ok();
    let before = w.messages.len();
    w.messages.retain(|m| !m.in_scope(state, scope));
    let prefix = format!("{}\0{scope}\0", state.display());
    w.pending.retain(|key, _| !key.starts_with(&prefix));
    let in_memory = before - w.messages.len();
    let claims_before = w.claims.len();
    if claims { w.claims.retain(|c| !c.in_scope(state, scope)); }
    let claims_gone = claims_before != w.claims.len();
    let on_disk = persist::clear(state, scope, claims);
    drop(w);
    let gone = in_memory.max(on_disk);
    if gone > 0 || claims_gone { changed(); }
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
    let tab_class = tab.and_then(|t| w.members.iter()
        .find(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && m.binding.seat.id == t)
        .map(|m| m.binding.class.clone()));
    let views = w.messages.iter()
        .filter(|m| m.in_scope(state, scope))
        .filter(|m| tab.is_none_or(|t| match &m.to {
            Dest::Tab(to) => to == t || m.sender_tab() == Some(t),
            Dest::Board => m.sender_tab() == Some(t) || tab_class.as_ref() == Some(&m.class),
        }))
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
/// was a direct message of a tab under [`MAX_ROUNDS`] hops, and its
/// [`WAKES_PER_HOUR`] budget admits one. Nothing is claimed while the scope is
/// held (Stop). Its unread messages are then covered and a notice is out for it until
/// it reads its inbox. The saved tab ids claimed, each at most once. The
/// caller has checked the project's opt-in; what it queues is the notice.
pub fn wake_claims_in(state: &Path, scope: &str, now: Now, alive: &dyn Fn(&str) -> bool) -> Vec<String> {
    let mut w = world().lock_ok();
    if ensure_loaded(&mut w, state, scope, now.ms).is_err() { return Vec::new(); }
    if w.held.contains(&(state.to_path_buf(), scope.to_string())) { return Vec::new(); }
    prune_at(&mut w, now.ms);
    // A helper and its asker are served by the host's own claim (`helper::tick_in`),
    // wake switched on or not: no idle wake for a helper, none for its messages.
    let live: Vec<Binding> = w.members.iter()
        .filter(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && alive(&m.session) && m.binding.helper_of.is_none())
        .map(|m| m.binding.clone())
        .collect();
    let mut claimed = Vec::new();
    for tab in live {
        let key = seat_key(state, scope, &tab.seat.id);
        if w.pending.contains_key(&key) { continue; }
        // Only a tab's direct message under the round bound can start a turn.
        let wakes = |m: &Message| {
            m.unread_for(&tab) && !m.woken && m.kind == Kind::Tab && matches!(m.to, Dest::Tab(_)) && m.depth < MAX_ROUNDS
                && !m.sender_tab().is_some_and(crate::services::tab_helpers::is_helper_id)
        };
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
    // Asked for by the user: their chain starts over for this tab.
    if let Some(member) = w.members.iter_mut().find(|m| m.binding.same_seat(&binding)) { member.depth = 0; }
    w.pending.insert(seat_key(state, scope, tab), Pending::Deliver);
    Ok(())
}

/// A notice for a helper's message to its parent or the reverse (plan step 7):
/// like [`deliver_claim_in`], left out by the host with the project's wake off
/// too, but **no person asked for it**: the tab's depth is kept, so a parent
/// and its helper cannot run each other forever, and a Stop holds it.
pub fn host_claim_in(state: &Path, scope: &str, tab: &str, alive: &dyn Fn(&str) -> bool) -> Result<(), &'static str> {
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, crate::clock::now_ms()).map_err(|()| "unavailable")?;
    if w.held.contains(&(state.to_path_buf(), scope.to_string())) { return Err("held"); }
    let Some(binding) = w.members.iter()
        .find(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && m.binding.seat.id == tab && alive(&m.session))
        .map(|m| m.binding.clone())
    else { return Err("not_found") };
    if !w.messages.iter().any(|m| m.unread_for(&binding)) { return Err("nothing_unread"); }
    // The same depth rule as the wake: a chain of host deliveries is bounded too.
    if !w.messages.iter().any(|m| m.unread_for(&binding) && m.kind == Kind::Tab && m.depth < MAX_ROUNDS) { return Err("rounds"); }
    w.pending.insert(seat_key(state, scope, tab), Pending::Host);
    Ok(())
}

/// The user typed into PTY `pty` (the window's `noteInputFrom`, desktop or
/// phone): a person started the turn, so the tab's rounds start over and a
/// Stop on its scope ends.
pub fn human_input(pty: &str) {
    let mut w = world().lock_ok();
    let mut scopes: Vec<(PathBuf, String)> = Vec::new();
    for member in w.members.iter_mut().filter(|m| m.pty == pty) {
        member.depth = 0;
        scopes.push((member.binding.seat.state.clone(), member.binding.seat.scope.clone()));
    }
    let mut resumed = false;
    for key in &scopes { resumed |= w.held.remove(key); }
    drop(w);
    if resumed { changed(); }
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

/// Where a tab's message goes.
pub(super) enum Target<'a> {
    /// One sibling of the sender.
    Tab(&'a Binding),
    /// The project's board, for every member of the sender's class.
    Board,
}

impl World {
    /// Whether everyone `m` is for has read it: a direct message's recipient,
    /// every live member a board post reaches (none left counts as read).
    fn fully_read(&self, m: &Message) -> bool {
        match &m.to {
            Dest::Tab(_) => m.is_read(),
            Dest::Board => self.members.iter()
                .filter(|member| m.readable_by(&member.binding))
                .all(|member| m.read_by_tab(&member.binding.seat.id)),
        }
    }

    /// The id of the message that makes room first among those `select` picks,
    /// other than the `off_limits` ones: the oldest fully read one, else the
    /// oldest unread one of the first of `droppable` kinds that has any. A
    /// `user` or `host` message is only ever given up when its kind is named.
    fn make_room(&self, select: &dyn Fn(&Message) -> bool, off_limits: &[String], droppable: &[Kind]) -> Option<String> {
        let free = |m: &&Message| select(m) && !off_limits.contains(&m.id);
        self.messages.iter().filter(free).find(|m| self.fully_read(m)).map(|m| m.id.clone()).or_else(|| {
            droppable.iter().find_map(|kind| self.messages.iter().filter(free).find(|m| m.kind == *kind).map(|m| m.id.clone()))
        })
    }
}

/// What a post needs besides where it goes.
struct Draft {
    kind: Kind,
    from: Option<Sender>,
    class: Class,
    to: Dest,
    text: String,
    reply_to: Option<String>,
    event: Option<Value>,
    depth: u8,
}

/// Store a new message in `state`'s `scope` ([`commit_all`] for one).
fn commit(w: &mut World, state: &Path, scope: &str, draft: Draft, now: Now) -> Result<String, Refusal> {
    commit_all(w, state, scope, vec![draft], now).map(|mut ids| ids.remove(0))
}

/// Store new messages in `state`'s `scope`, all or none: the caps are checked
/// (read messages make room first), then the file is patched once for every
/// insert and removal, then memory changes. The new messages' ids, in order.
///
/// The caps are for agents. A `tab` draft that meets a full cap gives up
/// nothing but read messages (and, on a full board, the oldest unread `tab`
/// post): a `user` message or a host event is never dropped to make room for a
/// tab's, and a tab whose cap is full is refused. A `user` draft always gets
/// through: it drops the oldest unread `tab` message of that recipient (or of
/// the scope, or of the process), then its own oldest unread ones, never a host
/// event. A board post, a host event and a user's message never claim a wake:
/// they are born covered, and leave the hook marker or a notice out instead.
fn commit_all(w: &mut World, state: &Path, scope: &str, drafts: Vec<Draft>, now: Now) -> Result<Vec<String>, Refusal> {
    ensure_loaded(w, state, scope, now.ms).map_err(|()| Refusal::Unavailable)?;
    prune_at(w, now.ms);
    // The new messages are appended to memory while the caps are checked (they
    // count), and cut off again when anything refuses or the file does.
    let before = w.messages.len();
    let mut evict: Vec<String> = Vec::new();
    let mut elsewhere: Vec<(PathBuf, String, String)> = Vec::new();
    let planned = plan_all(w, state, scope, drafts, now, &mut evict, &mut elsewhere);
    let ids = match planned {
        Ok(ids) => ids,
        Err(refusal) => { w.messages.truncate(before); return Err(refusal); }
    };
    let mut ops = vec![Op::Remove(evict.clone())];
    ops.extend(w.messages[before..].iter().map(|m| Op::Insert(Box::new(m.to_stored()))));
    if persist::apply(state, scope, &ops, now.ms).is_err() {
        w.messages.truncate(before);
        return Err(Refusal::Unavailable);
    }
    for (vstate, vscope, victim) in elsewhere {
        // Another project's message made room: best effort on its file.
        let _ = persist::apply(&vstate, &vscope, &[Op::Remove(vec![victim.clone()])], now.ms);
        w.messages.retain(|m| m.id != victim);
    }
    w.messages.retain(|m| !evict.contains(&m.id));
    Ok(ids)
}

/// Check the caps for each draft in turn and append its message to memory;
/// `evict` and `elsewhere` collect what makes room.
fn plan_all(
    w: &mut World, state: &Path, scope: &str, drafts: Vec<Draft>, now: Now,
    evict: &mut Vec<String>, elsewhere: &mut Vec<(PathBuf, String, String)>,
) -> Result<Vec<String>, Refusal> {
    let before = w.messages.len();
    let mut ids = Vec::new();
    for draft in drafts {
        let Some(id) = super::identity::new_message_id() else { return Err(Refusal::Unavailable) };
        let in_scope = |m: &Message| m.in_scope(state, scope);
        // What a draft may give up when a cap is full and nothing read can go.
        let person: &[Kind] = &[Kind::Tab, Kind::User];
        let user = draft.kind == Kind::User;
        // Never a victim: what already makes room, and the messages of this call.
        let off_limits = |evict: &[String], w: &World| -> Vec<String> {
            evict.iter().cloned().chain(w.messages[before..].iter().map(|m| m.id.clone())).collect()
        };
        match &draft.to {
            Dest::Tab(tab) if draft.kind != Kind::Host => {
                // Unread direct mail of the recipient (host events have a cap of their own).
                let unread = |m: &Message| in_scope(m) && m.class == draft.class && m.kind != Kind::Host
                    && matches!(&m.to, Dest::Tab(to) if to == tab) && !m.read_by_tab(tab);
                if w.messages.iter().filter(|m| unread(m) && !evict.contains(&m.id)).count() >= MAX_UNREAD_PER_TAB {
                    let off = off_limits(evict, w);
                    let victim = if user { person.iter().find_map(|k| w.messages.iter().find(|m| unread(m) && m.kind == *k && !off.contains(&m.id))) } else { None };
                    let Some(victim) = victim.map(|m| m.id.clone()) else {
                        return Err(Refusal::InboxFull("That tab has 20 unread messages. Wait until it has read them."));
                    };
                    evict.push(victim);
                }
            }
            Dest::Tab(_) => {}
            Dest::Board => {
                let board = |m: &Message| in_scope(m) && m.class == draft.class && matches!(m.to, Dest::Board);
                if w.messages.iter().filter(|m| board(m) && !evict.contains(&m.id)).count() >= MAX_BOARD_POSTS {
                    let droppable: &[Kind] = if user { person } else { &[Kind::Tab] };
                    let Some(victim) = w.make_room(&board, &off_limits(evict, w), droppable) else {
                        return Err(Refusal::InboxFull("The board holds 50 posts that cannot make room yet. Wait until they are read."));
                    };
                    evict.push(victim);
                }
            }
        }
        // The scope's and the process's caps: the oldest read messages make room.
        if w.messages.iter().filter(|m| in_scope(m) && !evict.contains(&m.id)).count() >= MAX_PER_SCOPE {
            let droppable: &[Kind] = if user { person } else { &[] };
            let Some(victim) = w.make_room(&in_scope, &off_limits(evict, w), droppable) else {
                return Err(Refusal::InboxFull("This project holds too many unread messages. Wait until they are read."));
            };
            evict.push(victim);
        }
        if w.messages.len() - evict.len() - elsewhere.len() >= MAX_PER_PROCESS {
            let off: Vec<String> = off_limits(evict, w).into_iter().chain(elsewhere.iter().map(|(_, _, id)| id.clone())).collect();
            let victim = w.make_room(&|_| true, &off, &[]).or_else(|| {
                if !user { return None; }
                w.make_room(&in_scope, &off, &[Kind::Tab]).or_else(|| w.make_room(&|_| true, &off, &[Kind::Tab]))
            });
            let Some(victim) = victim else {
                return Err(Refusal::InboxFull("Too many unread messages are waiting. Wait until they are read."));
            };
            match w.messages.iter().find(|m| m.id == victim) {
                Some(m) if in_scope(m) => evict.push(victim),
                Some(m) => elsewhere.push((m.state.clone(), m.scope.clone(), victim)),
                None => {}
            }
        }
        // Only a tab's direct message can start a turn by the wake.
        let woken = draft.kind != Kind::Tab || matches!(draft.to, Dest::Board);
        ids.push(id.clone());
        w.messages.push(Message {
            state: state.to_path_buf(), scope: scope.to_string(), id, kind: draft.kind, from: draft.from, class: draft.class,
            to: draft.to, sent_ms: now.ms, reply_to: draft.reply_to, text: draft.text, event: draft.event, depth: draft.depth,
            read_by: Vec::new(), woken,
        });
    }
    Ok(ids)
}

/// A tab leaves a sibling (or the board) a plain-text message. `from.kind` is
/// `tab` here and nowhere else: no argument of any tool reaches it.
pub(super) fn post_tab_message(me: &Binding, target: Target, text: String, reply_to: Option<String>, now: Now) -> Result<String, Refusal> {
    let mut w = world().lock_ok();
    let depth = w.members.iter().find(|m| m.binding.same_seat(me)).map_or(0, |m| m.depth);
    let to = match target {
        Target::Tab(to) => Dest::Tab(to.seat.id.clone()),
        Target::Board => Dest::Board,
    };
    let draft = Draft { kind: Kind::Tab, from: Some(me.sender()), class: me.class.clone(), to, text, reply_to, event: None, depth };
    commit(&mut w, &me.seat.state, &me.seat.scope, draft, now)
}

/// An event the app recorded for saved tab `tab` of `scope` (`kind` host): the
/// event's `event` name and its `tab` field (a saved tab id) name what it is
/// about, and a newer one of the same kind about the same tab replaces the
/// older. At most [`MAX_HOST_EVENTS`] stand per recipient, kept apart from the
/// 20 unread messages, so a sibling cannot fill an inbox with them. It leaves
/// the hook marker (`mark`, by PTY id) and never claims a wake. `false` when
/// the tab is not a live member or the scope's file refuses.
pub fn post_host_event(
    state: &Path, scope: &str, tab: &str, event: Value, now: Now, alive: &dyn Fn(&str) -> bool, mark: &dyn Fn(&str),
) -> bool {
    let mut w = world().lock_ok();
    let Some((class, pty)) = w.members.iter()
        .find(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && m.binding.seat.id == tab && alive(&m.session))
        .map(|m| (m.binding.class.clone(), m.pty.clone()))
    else { return false };
    if ensure_loaded(&mut w, state, scope, now.ms).is_err() { return false; }
    let same = |m: &Message| m.kind == Kind::Host && m.in_scope(state, scope) && matches!(&m.to, Dest::Tab(to) if to == tab) && m.class == class;
    let about = |m: &Message| m.event.as_ref().map(|e| (e.get("event"), e.get("tab"), e.get("helper"))) == Some((event.get("event"), event.get("tab"), event.get("helper")));
    let mut replaced: Vec<String> = w.messages.iter().filter(|m| same(m) && about(m)).map(|m| m.id.clone()).collect();
    let mut standing: Vec<&Message> = w.messages.iter().filter(|m| same(m) && !replaced.contains(&m.id)).collect();
    while standing.len() + 1 > MAX_HOST_EVENTS {
        replaced.push(standing.remove(0).id.clone());
    }
    let draft = Draft { kind: Kind::Host, from: None, class, to: Dest::Tab(tab.to_string()), text: String::new(), reply_to: None, event: Some(event), depth: 0 };
    // The replaced events go first, so the new one never meets a full store
    // with them still counted.
    if !replaced.is_empty() {
        if persist::apply(state, scope, &[Op::Remove(replaced.clone())], now.ms).is_err() { return false; }
        w.messages.retain(|m| !replaced.contains(&m.id));
    }
    let posted = commit(&mut w, state, scope, draft, now).is_ok();
    drop(w);
    if posted { mark(&pty); changed(); }
    posted
}

/// What the user's post reached.
#[derive(Debug, PartialEq, Eq)]
pub struct UserPost {
    /// The saved tabs a notice is now out for (the window queues the fixed
    /// notice through each one's idle gate).
    pub tabs: Vec<String>,
}

/// The user posts from the window (`kind` user): to one live tab, or to the
/// board, once per class that has live members (the user has none of their
/// own). Every live recipient gets a notice left out exactly as a Deliver
/// does, and a person's post resets their rounds and ends a Stop. The text is
/// never typed into a prompt by this path. `not_found` when no live tab fits.
pub fn post_user(
    state: &Path, scope: &str, to: Option<&str>, text: &str, now: Now, alive: &dyn Fn(&str) -> bool,
) -> Result<UserPost, &'static str> {
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, now.ms).map_err(|()| "unavailable")?;
    let live: Vec<(Binding, String)> = w.members.iter()
        .filter(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && alive(&m.session))
        // The user's posts reach tabs, never a helper (it works for its asker).
        .filter(|m| m.binding.helper_of.is_none())
        .filter(|m| to.is_none_or(|tab| m.binding.seat.id == tab))
        .map(|m| (m.binding.clone(), m.pty.clone()))
        .collect();
    if live.is_empty() { return Err("not_found"); }
    let refuse = |r: Refusal| match r { Refusal::Unavailable => "unavailable", Refusal::InboxFull(_) => "inbox_full" };
    let mut classes: Vec<Class> = Vec::new();
    for (binding, _) in &live {
        if !classes.contains(&binding.class) { classes.push(binding.class.clone()); }
    }
    let dest = match to {
        Some(tab) => Dest::Tab(tab.to_string()),
        None => Dest::Board,
    };
    // One class's message and another's are stored together or not at all: a
    // post that reached some tabs and not others would leave a message with no
    // notice.
    let drafts: Vec<Draft> = classes.iter()
        .map(|class| Draft { kind: Kind::User, from: None, class: class.clone(), to: dest.clone(), text: text.to_string(), reply_to: None, event: None, depth: 0 })
        .collect();
    commit_all(&mut w, state, scope, drafts, now).map_err(refuse)?;
    let mut tabs = Vec::new();
    for (binding, _) in &live {
        if let Some(member) = w.members.iter_mut().find(|m| m.binding.same_seat(binding)) { member.depth = 0; }
        w.pending.insert(seat_key(state, scope, &binding.seat.id), Pending::Deliver);
        tabs.push(binding.seat.id.clone());
    }
    w.held.remove(&(state.to_path_buf(), scope.to_string()));
    drop(w);
    changed();
    Ok(UserPost { tabs })
}

/// One message as `tabs_inbox` returns it.
pub(super) struct InboxRow {
    pub(super) id: String,
    pub(super) kind: Kind,
    pub(super) from: Option<Sender>,
    pub(super) sent_ms: u64,
    pub(super) reply_to: Option<String>,
    pub(super) text: String,
    pub(super) event: Option<Value>,
    pub(super) board: bool,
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
/// one page, with the total. **Depth travels with reading**, whatever the path
/// (wake, hint, a plain read): afterwards the tab's depth is the highest of
/// `depth + 1` over the `tab` messages returned, or 0 when a `user` message
/// to it was returned; host events and the user's board posts change nothing,
/// and a read with no such message leaves it as it was.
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
    // The notice out for this tab is answered.
    w.pending.remove(&seat_key(state, scope, &me.seat.id));
    // What the inbox returns has been seen: no later wake is claimed for it.
    for m in w.messages.iter_mut().filter(|m| m.unread_for(me)) { m.woken = true; }
    let unread: Vec<&Message> = w.messages.iter().filter(|m| m.unread_for(me)).collect();
    let total = unread.len();
    // Every unread message is covered by this read (marked above), not only the
    // page that is returned: a tab that never acks cannot keep its depth low by
    // having ten old, shallow messages in front of a deep one.
    let reached = if unread.iter().any(|m| m.kind == Kind::User && matches!(m.to, Dest::Tab(_))) {
        Some(0)
    } else {
        unread.iter().filter(|m| m.kind == Kind::Tab).map(|m| m.depth.saturating_add(1)).max()
    };
    let page: Vec<&Message> = unread.into_iter().take(INBOX_PAGE).collect();
    let rows = page.into_iter().map(|m| InboxRow {
        id: m.id.clone(), kind: m.kind, from: m.from.clone(), sent_ms: m.sent_ms, reply_to: m.reply_to.clone(),
        text: m.text.clone(), event: m.event.clone(), board: matches!(m.to, Dest::Board),
    }).collect();
    let mut pty = None;
    if let Some(member) = w.members.iter_mut().find(|m| m.binding.same_seat(me)) {
        if let Some(depth) = reached { member.depth = depth; }
        pty = Some(member.pty.clone());
    }
    Ok(Inbox { rows, total, pty, changed })
}

/// Replace everything `me` claims with `paths` (already cleaned; none releases
/// the claim). The file is patched before memory; the claim lasts
/// [`persist::CLAIM_LIFE`] from now.
pub(super) fn set_claim(me: &Binding, paths: Vec<String>, note: Option<String>, now: Now) -> Result<(), Refusal> {
    let (state, scope) = (&me.seat.state, &me.seat.scope);
    let mut w = world().lock_ok();
    ensure_loaded(&mut w, state, scope, now.ms).map_err(|()| Refusal::Unavailable)?;
    prune_at(&mut w, now.ms);
    let claim = (!paths.is_empty()).then(|| ClaimRec {
        state: state.clone(), scope: scope.clone(), tab: me.seat.id.clone(), class: me.class.clone(), paths, note, at_ms: now.ms,
    });
    persist::apply(state, scope, &[Op::SetClaim { tab: me.seat.id.clone(), claim: claim.as_ref().map(ClaimRec::to_stored) }], now.ms)
        .map_err(|_| Refusal::Unavailable)?;
    w.claims.retain(|c| !(c.in_scope(state, scope) && c.tab == me.seat.id));
    w.claims.extend(claim);
    Ok(())
}

/// The claims standing in `me`'s scope under `me`'s class, its own and its
/// siblings'.
pub(super) fn scope_claims(me: &Binding, now: Now) -> Vec<ClaimRec> {
    let (state, scope) = (&me.seat.state, &me.seat.scope);
    let mut w = world().lock_ok();
    if ensure_loaded(&mut w, state, scope, now.ms).is_err() { return Vec::new(); }
    prune_at(&mut w, now.ms);
    w.claims.iter().filter(|c| c.in_scope(state, scope) && c.class == me.class).cloned().collect()
}

/// How many hops `me`'s conversation has run (its depth).
pub(super) fn depth_of(me: &Binding) -> u8 {
    world().lock_ok().members.iter().find(|m| m.binding.same_seat(me)).map_or(0, |m| m.depth)
}

/// The board's round counter and Stop for the window.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BoardState {
    /// The scope's mailbox file can be read; `false` means Clear is offered.
    pub available: bool,
    /// Stop is on: no wake and no helper delivery is claimed for the scope.
    pub held: bool,
    /// The highest depth among the scope's live tabs.
    pub round: u8,
    pub max_rounds: u8,
    /// What live tabs of the scope claim (courtesy data, never a lock).
    pub claims: Vec<ClaimView>,
}

/// One tab's claim for the window's Board.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClaimView {
    /// The claiming saved tab id.
    pub tab: String,
    pub class: String,
    /// Project-relative; a trailing `/` marks a folder.
    pub paths: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Milliseconds since the epoch, of the last `tabs_claim`.
    pub at_ms: u64,
}

pub fn board_state_in(state: &Path, scope: &str, alive: &dyn Fn(&str) -> bool) -> BoardState {
    let mut w = world().lock_ok();
    let available = ensure_loaded(&mut w, state, scope, crate::clock::now_ms()).is_ok();
    let round = w.members.iter()
        .filter(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && alive(&m.session))
        .map(|m| m.depth).max().unwrap_or(0);
    let claims = w.claims.iter()
        .filter(|c| c.in_scope(state, scope))
        .filter(|c| w.members.iter().any(|m| m.binding.seat.state == state && m.binding.seat.scope == scope && m.binding.seat.id == c.tab && alive(&m.session)))
        .map(|c| ClaimView { tab: c.tab.clone(), class: c.class.to_stored(), paths: c.paths.clone(), note: c.note.clone(), at_ms: c.at_ms })
        .collect();
    BoardState { available, held: w.held.contains(&(state.to_path_buf(), scope.to_string())), round, max_rounds: MAX_ROUNDS, claims }
}

/// Stop (`true`) or Resume (`false`) the automatic turns of `scope`: while
/// held, no wake and no helper delivery is claimed. Messages keep flowing.
pub fn set_hold(state: &Path, scope: &str, hold: bool) {
    let mut w = world().lock_ok();
    let key = (state.to_path_buf(), scope.to_string());
    let moved = if hold { w.held.insert(key) } else { w.held.remove(&key) };
    drop(w);
    if moved { changed(); }
}

/// A restart of the process, for a test: everything held in memory for
/// `state` goes (members, messages, notices, the loaded scopes); the files stay.
#[cfg(test)]
pub(super) fn forget_state(state: &Path) {
    let mut w = world().lock_ok();
    w.members.retain(|m| m.binding.seat.state != state);
    w.messages.retain(|m| m.state != state);
    w.claims.retain(|c| c.state != state);
    w.loaded.retain(|(s, _)| s != state);
    let prefix = format!("{}\0", state.display());
    w.pending.retain(|key, _| !key.starts_with(&prefix));
    w.held.retain(|(s, _)| s != state);
}
