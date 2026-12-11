//! One queue for the local-model requests Tabtivity sends itself (the editor's
//! and the prompt's autocomplete, the next-prompt suggestion and its warm-ups,
//! the mail autocomplete and the mail assistant, a model load, the speed test).
//! Agent tabs talk to their model directly and never pass through here.
//!
//! Each feature may run on a model of its own (`ollama_roles`). Sent
//! uncoordinated, two features on two models make the server load one, evict
//! it for the other and load it again, which on a small GPU costs more than
//! the requests themselves. So, per endpoint:
//!
//! - **Grouped by model.** Requests for the model already running run
//!   together (the server batches or queues them itself); a request for
//!   another model waits until those are done, and then every waiting request
//!   for its model goes at once. Two models never run side by side. One step
//!   ([`Endpoint::admit`]) hands out all the turns that may start, so who
//!   goes does not depend on which waiting thread looks first.
//! - **Typing first.** When the endpoint is free, the model of the best
//!   waiting request is next: [`Class::Typing`] before [`Class::Asked`]
//!   before [`Class::Background`], oldest first within a class. A request
//!   for the running model also waits when a request for another model of
//!   the same or a better class is waiting, so the running model cannot keep
//!   the endpoint while another one is owed it.
//! - **No starvation.** A request that has waited [`AGED`] counts as typing.
//! - **Warm-ups stand back from typing.** Between two keystrokes nothing
//!   waits, so a queue that only ranked its waiters would start a warm-up in
//!   every such pause: the next completion would wait for it, behind a model
//!   swap or on the server's one slot, and find its prompt cache overwritten.
//!   So a [`Class::Background`] request starts only once no typing request
//!   has run or waited on the endpoint for [`REST`], however long it has
//!   waited itself, and a typing request that joins ends the ones that run
//!   (their own `Abort`, when they gave one; they answer `ABORTED`).
//! - **Bounded.** A waiter gives up after its class's [`Class::max_wait`]
//!   ([`BUSY`]), or at once when its request is aborted (`ollama_client::Abort`)
//!   or, for an async waiter, dropped.
//! - **Alone.** The speed test asks for the endpoint to itself
//!   ([`Ticket::alone`]), so nothing else is measured with it.
//!
//! Memory only; `AppHandle`-free, so the server daemon builds it too.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use app_core::sync::LockExt;

use crate::services::ollama_client::Abort;

/// The answer of a request that waited its class's whole [`Class::max_wait`].
pub(crate) const BUSY: &str = "busy: another local model is running";

/// How long a request waits before it counts as [`Class::Typing`].
pub(crate) const AGED: Duration = Duration::from_secs(20);

/// How long typing has to rest before a [`Class::Background`] request starts.
pub(crate) const REST: Duration = Duration::from_secs(5);

/// How often a blocking waiter looks at its abort handle.
const ABORT_POLL: Duration = Duration::from_millis(100);

/// Who is waiting on the answer, best first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Class {
    /// The user is typing and the answer is ghost text.
    Typing = 0,
    /// The user asked for it (a summary, a load, a speed test) or will read it
    /// at once (the suggestion when a turn ends).
    Asked = 1,
    /// Nobody waits on it: a warm-up that only fills the server's cache.
    Background = 2,
}

impl Class {
    /// How long a request of this class waits for its turn.
    pub(crate) fn max_wait(self) -> Duration {
        match self {
            Class::Typing => Duration::from_secs(30),
            Class::Asked => Duration::from_secs(600),
            Class::Background => Duration::from_secs(120),
        }
    }
}

/// What a request asks the queue for.
#[derive(Debug, Clone)]
pub(crate) struct Ticket {
    key: String,
    model: String,
    class: Class,
    alone: bool,
}

impl Ticket {
    /// A request to `model` on the server at `addr` (`host:port`).
    pub(crate) fn new(addr: &str, model: &str, class: Class) -> Self {
        Ticket { key: scoped(endpoint_key(addr)), model: model.trim().to_string(), class, alone: false }
    }

    /// The endpoint to itself: nothing else runs while it does.
    pub(crate) fn alone(mut self) -> Self {
        self.alone = true;
        self
    }
}

/// One loopback server is one queue however its address is spelled
/// (`localhost`, `127.0.0.1`, `[::1]`); another host is its own.
fn endpoint_key(addr: &str) -> String {
    use crate::services::ollama_client::{host_is_loopback, split_host_port};
    let addr = addr.trim().trim_start_matches("http://").trim_end_matches('/');
    match split_host_port(addr) {
        Some((host, port)) if host_is_loopback(host) => format!("loopback:{port}"),
        _ => addr.to_ascii_lowercase(),
    }
}

/// The queue is process-wide and every feature's tests name the same loopback
/// server, so in tests each thread queues on a key of its own: one test's
/// typing must not hold back or end another test's warm-up.
#[cfg(test)]
fn scoped(key: String) -> String {
    format!("{key}@{:?}", std::thread::current().id())
}

#[cfg(not(test))]
fn scoped(key: String) -> String {
    key
}

struct Waiter {
    id: u64,
    model: String,
    class: Class,
    alone: bool,
    since: Instant,
    /// What ends this request once it runs and typing begins: a
    /// [`Class::Background`] request's own abort handle.
    yields: Option<Arc<Abort>>,
}

impl Waiter {
    fn rank(&self, now: Instant) -> (Class, Instant) {
        let class = if now.duration_since(self.since) >= AGED { Class::Typing } else { self.class };
        (class, self.since)
    }
}

/// A turn handed out and not ended yet.
struct Turn {
    id: u64,
    class: Class,
    /// Its waiter has seen it; until then the waiter may still give it back.
    taken: bool,
    yields: Option<Arc<Abort>>,
}

#[derive(Default)]
struct Endpoint {
    /// The model of what runs now, while anything does.
    current: Option<String>,
    running: Vec<Turn>,
    /// What runs now has the endpoint to itself.
    alone: bool,
    waiting: Vec<Waiter>,
    /// When the last typing request ended or gave up.
    typed: Option<Instant>,
}

impl Endpoint {
    /// Typing is going on: a typing request waits or runs, or the last one
    /// ended less than [`REST`] ago.
    fn typing(&self, now: Instant) -> bool {
        self.waiting.iter().any(|w| w.class == Class::Typing)
            || self.running.iter().any(|turn| turn.class == Class::Typing)
            || self.typed.is_some_and(|at| now.duration_since(at) < REST)
    }

    /// Hand out every turn that may start now, and say how many. Pure over
    /// the state and `now`, and one step for the whole endpoint: were each
    /// waiter judged when its own thread looked, the first of a group to
    /// start would make the endpoint a running one for the rest, and the rule
    /// for newcomers would hold some of them back.
    fn admit(&mut self, now: Instant) -> usize {
        // While typing goes on, the warm-ups are not in the line at all.
        let typing = self.typing(now);
        let held = move |w: &Waiter| typing && w.class == Class::Background;
        if self.running.is_empty() {
            // Free: the best waiter's model is next, and every waiter for it
            // goes with it (one alone goes by itself).
            let Some(best) = self.waiting.iter().filter(|w| !held(w)).min_by_key(|w| w.rank(now)) else { return 0 };
            let (id, model, alone) = (best.id, best.model.clone(), best.alone);
            let handed = self.grant(|w| !held(w) && if alone { w.id == id } else { !w.alone && w.model == model });
            self.current = Some(model);
            self.alone = alone;
            return handed;
        }
        if self.alone {
            return 0;
        }
        let Some(current) = self.current.clone() else { return 0 };
        // A newcomer for the running model joins it, unless another model is
        // owed the endpoint: one of its class or a better one is waiting.
        let other = |w: &&Waiter| !held(w) && (w.alone || w.model != current);
        let owed = self.waiting.iter().filter(other).map(|w| w.rank(now).0).min();
        self.grant(|w| !held(w) && !w.alone && w.model == current && owed.is_none_or(|owed| w.rank(now).0 < owed))
    }

    /// Move the waiters `goes` picks from the line to the running ones.
    fn grant(&mut self, goes: impl Fn(&Waiter) -> bool) -> usize {
        let before = self.running.len();
        let running = &mut self.running;
        self.waiting.retain_mut(|w| {
            let goes = goes(w);
            if goes {
                running.push(Turn { id: w.id, class: w.class, taken: false, yields: w.yields.take() });
            }
            !goes
        });
        self.running.len() - before
    }

    /// Whether `id` was handed a turn; it is taken up with this.
    fn take(&mut self, id: u64) -> bool {
        let Some(turn) = self.running.iter_mut().find(|turn| turn.id == id && !turn.taken) else { return false };
        turn.taken = true;
        true
    }

    /// The turn `id` ended.
    fn finish(&mut self, id: u64, now: Instant) {
        let Some(at) = self.running.iter().position(|turn| turn.id == id) else { return };
        if self.running.swap_remove(at).class == Class::Typing {
            self.typed = Some(now);
        }
        if self.running.is_empty() {
            self.current = None;
            self.alone = false;
        }
    }

    /// `id` gives up: out of the line, or its turn back when it was handed
    /// one it had not taken up.
    fn leave(&mut self, id: u64, now: Instant) {
        if self.running.iter().any(|turn| turn.id == id && !turn.taken) {
            self.finish(id, now);
            return;
        }
        let left = self.waiting.iter().position(|w| w.id == id).map(|at| self.waiting.remove(at));
        if left.is_some_and(|w| w.class == Class::Typing) {
            self.typed = Some(now);
        }
    }

    /// Typing begins: the warm-ups that run are ended. One handed its turn
    /// and not started yet sees the abort before it sends.
    fn yield_to_typing(&self) {
        for abort in self.running.iter().filter_map(|turn| turn.yields.as_ref()) {
            abort.abort();
        }
    }

    /// Nothing runs or waits, and no typing is remembered that still counts.
    fn idle(&self, now: Instant) -> bool {
        self.running.is_empty() && self.waiting.is_empty() && !self.typing(now)
    }
}

/// What one look at an endpoint did ([`Queue::try_start`]).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct Look {
    mine: bool,
    others: bool,
}

#[derive(Default)]
struct Queue {
    endpoints: HashMap<String, Endpoint>,
    next_id: u64,
}

impl Queue {
    /// `abort` is what ends the request once it runs; only a
    /// [`Class::Background`] one is ever ended by the queue.
    fn join(&mut self, ticket: &Ticket, abort: Option<&Arc<Abort>>) -> u64 {
        self.next_id += 1;
        let id = self.next_id;
        let now = Instant::now();
        // An endpoint kept only for its last typing is dropped once that is old.
        self.endpoints.retain(|_, endpoint| !endpoint.idle(now));
        let endpoint = self.endpoints.entry(ticket.key.clone()).or_default();
        if ticket.class == Class::Typing {
            endpoint.yield_to_typing();
        }
        endpoint.waiting.push(Waiter {
            id,
            model: ticket.model.clone(),
            class: ticket.class,
            alone: ticket.alone,
            since: now,
            yields: abort.filter(|_| ticket.class == Class::Background).cloned(),
        });
        id
    }

    /// Hand out the turns that may start on `key` now. `mine`: `id` runs.
    /// `others`: another waiter was handed a turn and has to be woken for it.
    fn try_start(&mut self, key: &str, id: u64) -> Look {
        let Some(endpoint) = self.endpoints.get_mut(key) else { return Look::default() };
        // A turn an earlier look handed `id` is not one of this look's.
        let had = endpoint.take(id);
        let handed = endpoint.admit(Instant::now());
        let mine = had || endpoint.take(id);
        Look { mine, others: handed > usize::from(mine && !had) }
    }

    fn leave(&mut self, key: &str, id: u64) {
        let now = Instant::now();
        if let Some(endpoint) = self.endpoints.get_mut(key) {
            endpoint.leave(id, now);
            self.forget_if_idle(key, now);
        }
    }

    fn finish(&mut self, key: &str, id: u64) {
        let now = Instant::now();
        if let Some(endpoint) = self.endpoints.get_mut(key) {
            endpoint.finish(id, now);
            self.forget_if_idle(key, now);
        }
    }

    fn forget_if_idle(&mut self, key: &str, now: Instant) {
        if self.endpoints.get(key).is_some_and(|endpoint| endpoint.idle(now)) {
            self.endpoints.remove(key);
        }
    }
}

struct Shared {
    queue: Mutex<Queue>,
    changed: Condvar,
    notify: tokio::sync::Notify,
}

fn shared() -> &'static Shared {
    static SHARED: OnceLock<Shared> = OnceLock::new();
    SHARED.get_or_init(|| Shared {
        queue: Mutex::new(Queue::default()),
        changed: Condvar::new(),
        notify: tokio::sync::Notify::new(),
    })
}

fn wake_all(shared: &Shared) {
    shared.changed.notify_all();
    shared.notify.notify_waiters();
}

/// [`Queue::try_start`] for the waiter `id`: true once it runs. Whoever was
/// handed a turn with it is woken, since a look that only time prompted (an
/// aged rank) follows no change that woke them.
fn look(shared: &Shared, queue: &mut Queue, key: &str, id: u64) -> bool {
    let Look { mine, others } = queue.try_start(key, id);
    if others {
        wake_all(shared);
    }
    mine
}

/// A request's turn: it holds its place among the running ones until dropped.
#[must_use = "the turn ends when the permit is dropped"]
pub(crate) struct Permit {
    key: String,
    id: u64,
}

impl Drop for Permit {
    fn drop(&mut self) {
        let shared = shared();
        shared.queue.lock_ok().finish(&self.key, self.id);
        wake_all(shared);
    }
}

/// Wait for `ticket`'s turn on this thread. Answers `ollama_client::ABORTED`
/// as soon as `abort` is aborted, and [`BUSY`] past the class's wait. `abort`
/// has to be the handle the request itself is sent with: for a
/// [`Class::Background`] ticket the queue aborts it when typing begins while
/// the request runs.
pub(crate) fn wait_blocking(ticket: &Ticket, abort: Option<&Arc<Abort>>) -> Result<Permit, String> {
    let shared = shared();
    let deadline = Instant::now() + ticket.class.max_wait();
    let mut queue = shared.queue.lock_ok();
    let id = queue.join(ticket, abort);
    loop {
        if abort.is_some_and(|a| a.is_aborted()) {
            queue.leave(&ticket.key, id);
            drop(queue);
            wake_all(shared);
            return Err(crate::services::ollama_client::ABORTED.to_string());
        }
        if look(shared, &mut queue, &ticket.key, id) {
            return Ok(Permit { key: ticket.key.clone(), id });
        }
        let now = Instant::now();
        if now >= deadline {
            queue.leave(&ticket.key, id);
            drop(queue);
            wake_all(shared);
            return Err(BUSY.to_string());
        }
        // Woken by every change; the timeout also lets an abort, an aged rank
        // and the end of typing's rest be seen without one.
        let step = (deadline - now).min(ABORT_POLL);
        queue = match shared.changed.wait_timeout(queue, step) {
            Ok((guard, _)) => guard,
            Err(poisoned) => poisoned.into_inner().0,
        };
    }
}

/// Takes a waiter out of the queue when an async wait is dropped unfinished.
struct Leave<'a> {
    key: &'a str,
    id: u64,
    armed: bool,
}

impl Drop for Leave<'_> {
    fn drop(&mut self) {
        if self.armed {
            let shared = shared();
            shared.queue.lock_ok().leave(self.key, self.id);
            wake_all(shared);
        }
    }
}

/// [`wait_blocking`] for async work: dropping the future leaves the queue.
pub(crate) async fn wait(ticket: &Ticket) -> Result<Permit, String> {
    let shared = shared();
    let deadline = tokio::time::Instant::now() + ticket.class.max_wait();
    let id = shared.queue.lock_ok().join(ticket, None);
    let mut leave = Leave { key: &ticket.key, id, armed: true };
    loop {
        let notified = shared.notify.notified();
        tokio::pin!(notified);
        // Registered before the check, so a wake between the two is not lost.
        notified.as_mut().enable();
        if look(shared, &mut shared.queue.lock_ok(), &ticket.key, id) {
            leave.armed = false;
            return Ok(Permit { key: ticket.key.clone(), id });
        }
        // Ranks age with time alone, so look again now and then.
        let step = tokio::time::Instant::now() + Duration::from_secs(1);
        tokio::select! {
            () = &mut notified => {}
            () = tokio::time::sleep_until(step.min(deadline)) => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(BUSY.to_string());
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "model_queue/tests.rs"]
mod tests;
