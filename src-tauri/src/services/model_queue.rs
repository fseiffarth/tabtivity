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
//!   for its model goes at once. Two models never run side by side.
//! - **Typing first.** When the endpoint is free, the model of the best
//!   waiting request is next: [`Class::Typing`] before [`Class::Asked`]
//!   before [`Class::Background`], oldest first within a class. A request
//!   for the running model also waits when a request for another model of
//!   the same or a better class is waiting, so the running model cannot keep
//!   the endpoint while another one is owed it.
//! - **No starvation.** A request that has waited [`AGED`] counts as typing.
//! - **Bounded.** A waiter gives up after its class's [`Class::max_wait`]
//!   ([`BUSY`]), or at once when its request is aborted (`ollama_client::Abort`)
//!   or, for an async waiter, dropped.
//! - **Alone.** The speed test asks for the endpoint to itself
//!   ([`Ticket::alone`]), so nothing else is measured with it.
//!
//! Memory only; `AppHandle`-free, so the server daemon builds it too.

use std::collections::HashMap;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use app_core::sync::LockExt;

/// The answer of a request that waited its class's whole [`Class::max_wait`].
pub(crate) const BUSY: &str = "busy: another local model is running";

/// How long a request waits before it counts as [`Class::Typing`].
pub(crate) const AGED: Duration = Duration::from_secs(20);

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
        Ticket { key: endpoint_key(addr), model: model.trim().to_string(), class, alone: false }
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

#[derive(Debug)]
struct Waiter {
    id: u64,
    model: String,
    class: Class,
    alone: bool,
    since: Instant,
}

impl Waiter {
    fn rank(&self, now: Instant) -> (Class, Instant) {
        let class = if now.duration_since(self.since) >= AGED { Class::Typing } else { self.class };
        (class, self.since)
    }
}

#[derive(Debug, Default)]
struct Endpoint {
    /// The model of what runs now, while anything does.
    current: Option<String>,
    running: usize,
    /// What runs now has the endpoint to itself.
    alone: bool,
    waiting: Vec<Waiter>,
}

impl Endpoint {
    /// Whether the waiter `id` may start now. Pure over the state and `now`.
    fn admits(&self, id: u64, now: Instant) -> bool {
        let Some(me) = self.waiting.iter().find(|w| w.id == id) else { return false };
        if self.running == 0 {
            // Free: the best waiter's model is next, and every waiter for it
            // goes with it (one alone goes by itself).
            let Some(best) = self.waiting.iter().min_by_key(|w| w.rank(now)) else { return false };
            if best.alone || me.alone {
                return best.id == me.id;
            }
            return best.model == me.model;
        }
        if self.alone || me.alone || self.current.as_deref() != Some(me.model.as_str()) {
            return false;
        }
        // The running model, unless another model is owed the endpoint.
        let mine = me.rank(now).0;
        !self.waiting.iter().any(|w| (w.model != me.model || w.alone) && w.rank(now).0 <= mine)
    }

    fn start(&mut self, id: u64) {
        if let Some(at) = self.waiting.iter().position(|w| w.id == id) {
            let me = self.waiting.remove(at);
            self.running += 1;
            self.alone = me.alone;
            self.current = Some(me.model);
        }
    }

    fn finish(&mut self) {
        self.running = self.running.saturating_sub(1);
        if self.running == 0 {
            self.current = None;
            self.alone = false;
        }
    }

    fn leave(&mut self, id: u64) {
        self.waiting.retain(|w| w.id != id);
    }
}

#[derive(Default)]
struct Queue {
    endpoints: HashMap<String, Endpoint>,
    next_id: u64,
}

impl Queue {
    fn join(&mut self, ticket: &Ticket) -> u64 {
        self.next_id += 1;
        let id = self.next_id;
        self.endpoints.entry(ticket.key.clone()).or_default().waiting.push(Waiter {
            id,
            model: ticket.model.clone(),
            class: ticket.class,
            alone: ticket.alone,
            since: Instant::now(),
        });
        id
    }

    /// Start `id` if it may: true once it runs.
    fn try_start(&mut self, key: &str, id: u64) -> bool {
        let Some(endpoint) = self.endpoints.get_mut(key) else { return false };
        if !endpoint.admits(id, Instant::now()) {
            return false;
        }
        endpoint.start(id);
        true
    }

    fn leave(&mut self, key: &str, id: u64) {
        if let Some(endpoint) = self.endpoints.get_mut(key) {
            endpoint.leave(id);
            self.forget_if_idle(key);
        }
    }

    fn finish(&mut self, key: &str) {
        if let Some(endpoint) = self.endpoints.get_mut(key) {
            endpoint.finish();
            self.forget_if_idle(key);
        }
    }

    fn forget_if_idle(&mut self, key: &str) {
        if self.endpoints.get(key).is_some_and(|e| e.running == 0 && e.waiting.is_empty()) {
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

/// A request's turn: it holds its place among the running ones until dropped.
#[must_use = "the turn ends when the permit is dropped"]
pub(crate) struct Permit {
    key: String,
}

impl Drop for Permit {
    fn drop(&mut self) {
        let shared = shared();
        shared.queue.lock_ok().finish(&self.key);
        wake_all(shared);
    }
}

/// Wait for `ticket`'s turn on this thread. Answers `ollama_client::ABORTED`
/// as soon as `abort` is aborted, and [`BUSY`] past the class's wait.
pub(crate) fn wait_blocking(
    ticket: &Ticket,
    abort: Option<&crate::services::ollama_client::Abort>,
) -> Result<Permit, String> {
    let shared = shared();
    let deadline = Instant::now() + ticket.class.max_wait();
    let mut queue = shared.queue.lock_ok();
    let id = queue.join(ticket);
    loop {
        if abort.is_some_and(|a| a.is_aborted()) {
            queue.leave(&ticket.key, id);
            drop(queue);
            wake_all(shared);
            return Err(crate::services::ollama_client::ABORTED.to_string());
        }
        if queue.try_start(&ticket.key, id) {
            drop(queue);
            // The rest of its model's group may go with it.
            wake_all(shared);
            return Ok(Permit { key: ticket.key.clone() });
        }
        let now = Instant::now();
        if now >= deadline {
            queue.leave(&ticket.key, id);
            drop(queue);
            wake_all(shared);
            return Err(BUSY.to_string());
        }
        // Woken by every change; the timeout also lets an abort and an aged
        // rank be seen without one.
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
    let id = shared.queue.lock_ok().join(ticket);
    let mut leave = Leave { key: &ticket.key, id, armed: true };
    loop {
        let notified = shared.notify.notified();
        tokio::pin!(notified);
        // Registered before the check, so a wake between the two is not lost.
        notified.as_mut().enable();
        if shared.queue.lock_ok().try_start(&ticket.key, id) {
            leave.armed = false;
            wake_all(shared);
            return Ok(Permit { key: ticket.key.clone() });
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
