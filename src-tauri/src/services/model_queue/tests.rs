use super::*;
use std::sync::atomic::{AtomicU16, Ordering};

fn waiter(id: u64, model: &str, class: Class, since: Instant) -> Waiter {
    Waiter { id, model: model.to_string(), class, alone: false, since, yields: None }
}

/// An endpoint with `current` running `running` asked requests and these waiters.
fn endpoint(current: Option<&str>, running: u64, waiting: Vec<Waiter>) -> Endpoint {
    let running = (0..running).map(|n| Turn { id: 1_000 + n, class: Class::Asked, taken: true, yields: None }).collect();
    Endpoint { current: current.map(str::to_string), running, alone: false, waiting, typed: None }
}

/// The waiters one look at `endpoint` hands a turn, in the order they joined.
fn admitted(mut endpoint: Endpoint, now: Instant) -> Vec<u64> {
    endpoint.admit(now);
    endpoint.running.iter().filter(|turn| !turn.taken).map(|turn| turn.id).collect()
}

/// A ticket on the endpoint's own key, which the threads of one test share
/// (`scoped` gives each thread its own).
fn ticket(addr: &str, model: &str, class: Class) -> Ticket {
    Ticket { key: endpoint_key(addr), ..Ticket::new(addr, model, class) }
}

/// A queue key no other test uses: the queue is process-wide.
fn fresh_addr() -> String {
    static PORT: AtomicU16 = AtomicU16::new(41_000);
    format!("127.0.0.1:{}", PORT.fetch_add(1, Ordering::SeqCst))
}

#[test]
fn a_free_endpoint_starts_every_waiter_of_the_best_waiters_model() {
    let t = Instant::now();
    let e = endpoint(None, 0, vec![
        waiter(1, "a", Class::Asked, t),
        waiter(2, "b", Class::Asked, t),
        waiter(3, "a", Class::Background, t),
    ]);
    // Same class: the oldest goes first, and with it the other `a`.
    assert_eq!(admitted(e, t), [1, 3]);
}

#[test]
fn a_group_starts_in_one_step_whichever_waiter_looks_first() {
    let t = Instant::now();
    let later = t + Duration::from_millis(1);
    let mut e = endpoint(None, 0, vec![
        waiter(1, "a", Class::Asked, t),
        waiter(2, "b", Class::Asked, later),
        waiter(3, "a", Class::Background, t),
    ]);
    // The background `a` looks first. Judged alone it would start, and the
    // asked `a` (the best waiter) would then stand aside for `b` until the
    // warm-up of its own model ended.
    assert_eq!(e.admit(later), 2);
    assert!(e.take(3));
    assert!(e.take(1), "the best waiter runs whoever looked first");
    assert_eq!((e.running.len(), e.current.as_deref()), (2, Some("a")));
    // Nothing more to hand out: `b` waits for both.
    assert_eq!(e.admit(later), 0);
    assert!(!e.take(2));
    e.finish(3, later);
    assert_eq!(e.admit(later), 0, "one `a` still runs");
    e.finish(1, later);
    assert_eq!(e.admit(later), 1);
    assert!(e.take(2));
    assert_eq!(e.current.as_deref(), Some("b"));
}

#[test]
fn a_turn_handed_out_and_not_taken_up_comes_back_when_its_waiter_gives_up() {
    let t = Instant::now();
    let mut e = endpoint(None, 0, vec![waiter(1, "a", Class::Asked, t), waiter(2, "a", Class::Background, t), waiter(3, "b", Class::Asked, t)]);
    assert_eq!(e.admit(t), 2);
    assert!(e.take(1));
    // 2 was aborted before its thread saw the turn.
    e.leave(2, t);
    assert_eq!(e.running.len(), 1);
    e.finish(1, t);
    assert_eq!((e.running.len(), e.current.as_deref()), (0, None));
    assert_eq!(admitted(e, t), [3]);
}

#[test]
fn typing_comes_before_asked_before_background_when_the_endpoint_is_free() {
    let t = Instant::now();
    let later = t + Duration::from_millis(5);
    let e = endpoint(None, 0, vec![waiter(1, "b", Class::Background, t), waiter(2, "c", Class::Typing, later)]);
    assert_eq!(admitted(e, later), [2]);
    let e = endpoint(None, 0, vec![waiter(1, "b", Class::Background, t), waiter(2, "c", Class::Asked, later)]);
    assert_eq!(admitted(e, later), [2]);
}

#[test]
fn two_models_never_run_side_by_side() {
    let t = Instant::now();
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Typing, t)]);
    assert!(admitted(e, t).is_empty());
}

#[test]
fn the_running_model_takes_a_better_newcomer_but_stands_aside_for_an_owed_model() {
    let t = Instant::now();
    let later = t + Duration::from_millis(5);
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Asked, t), waiter(2, "a", Class::Typing, later)]);
    assert_eq!(admitted(e, later), [2], "typing on the running model goes ahead of an asked request for another");
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Asked, t), waiter(2, "a", Class::Asked, later)]);
    assert!(admitted(e, later).is_empty(), "an equal class for another model is owed the endpoint");
    let e = endpoint(Some("a"), 1, vec![waiter(2, "a", Class::Background, later)]);
    assert_eq!(admitted(e, later), [2], "nothing else waiting: it joins");
}

#[test]
fn a_request_that_waited_long_enough_counts_as_typing() {
    let t = Instant::now();
    let aged = t + AGED;
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Asked, t), waiter(2, "a", Class::Typing, aged)]);
    assert!(admitted(e, aged).is_empty());
    let e = endpoint(None, 0, vec![waiter(1, "b", Class::Asked, t), waiter(2, "a", Class::Typing, aged)]);
    assert_eq!(admitted(e, aged), [1]);
    let e = endpoint(None, 0, vec![waiter(1, "b", Class::Background, t), waiter(2, "a", Class::Asked, aged)]);
    assert_eq!(admitted(e, aged), [1], "with no typing going on a warm-up ages like any request");
}

#[test]
fn a_warm_up_does_not_go_with_typing_nor_before_typing_has_rested() {
    let t = Instant::now();
    let mut e = endpoint(None, 0, vec![waiter(1, "a", Class::Typing, t), waiter(2, "a", Class::Background, t), waiter(3, "b", Class::Background, t)]);
    assert_eq!(e.admit(t), 1, "its own model's warm-up does not ride along: the server would answer it first");
    assert!(e.take(1));
    assert_eq!(e.admit(t), 0, "nor join it");
    // The keystroke's completion ends; the next one is a pause away.
    e.finish(1, t);
    let almost = t + REST - Duration::from_millis(1);
    assert_eq!(e.admit(almost), 0, "the endpoint is free, and still no warm-up starts in the pause");
    let rested = t + REST;
    assert_eq!(e.admit(rested), 1);
    assert!(e.take(2), "typing rested: the oldest warm-up's model goes");
}

#[test]
fn the_rest_holds_only_warm_ups_and_holds_them_however_long_they_waited() {
    let t = Instant::now();
    let long = t + AGED + AGED;
    let typed = |waiting| Endpoint { typed: Some(long), ..endpoint(None, 0, waiting) };
    assert_eq!(admitted(typed(vec![waiter(1, "b", Class::Asked, long)]), long), [1], "what the user asked for goes in the pause");
    assert!(admitted(typed(vec![waiter(1, "b", Class::Background, t)]), long).is_empty(), "an aged warm-up is a warm-up");
    // Held, it is owed nothing either: the running model's newcomers join.
    let mut e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Background, t), waiter(2, "a", Class::Asked, long)]);
    e.typed = Some(long);
    assert_eq!(admitted(e, long), [2]);
}

#[test]
fn a_typing_request_that_gives_up_starts_the_rest_as_well() {
    let t = Instant::now();
    let mut e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Typing, t), waiter(2, "a", Class::Background, t)]);
    assert_eq!(e.admit(t), 0, "typing waits: the running model's warm-up does not join");
    // The next keystroke cancelled it.
    e.leave(1, t);
    assert_eq!(e.admit(t), 0);
    assert_eq!(e.admit(t + REST), 1);
    // An endpoint with nothing left is kept while its last typing counts.
    let mut e = endpoint(None, 0, vec![waiter(1, "a", Class::Typing, t)]);
    e.leave(1, t);
    assert!(!e.idle(t + REST - Duration::from_millis(1)));
    assert!(e.idle(t + REST));
}

#[test]
fn typing_ends_the_warm_ups_that_run_and_nothing_else() {
    let addr = fresh_addr();
    let key = endpoint_key(&addr);
    let mut queue = Queue::default();
    let (warm, asked, typing) = (Arc::new(Abort::default()), Arc::new(Abort::default()), Arc::new(Abort::default()));
    let started = [
        queue.join(&ticket(&addr, "a", Class::Background), Some(&warm)),
        queue.join(&ticket(&addr, "a", Class::Asked), Some(&asked)),
    ];
    for id in started {
        assert!(queue.try_start(&key, id).mine);
    }
    // Asked for the running model, nothing changes for the warm-up.
    queue.join(&ticket(&addr, "a", Class::Asked), None);
    assert!(!warm.is_aborted());
    // A completion on another model: the warm-up is in its way.
    let other = queue.join(&ticket(&addr, "b", Class::Typing), Some(&typing));
    assert!(warm.is_aborted());
    assert!(!asked.is_aborted() && !typing.is_aborted());
    // Its request answers `aborted` and its turn ends.
    queue.finish(&key, started[0]);
    assert!(!queue.try_start(&key, other).mine, "the asked request still runs");
}

#[test]
fn an_alone_request_waits_for_a_free_endpoint_and_nothing_joins_it() {
    let t = Instant::now();
    let mut lone = waiter(1, "a", Class::Asked, t);
    lone.alone = true;
    let e = endpoint(Some("a"), 1, vec![lone]);
    assert!(admitted(e, t).is_empty(), "the running model's own requests do not let it in");
    let mut lone = waiter(1, "a", Class::Asked, t);
    lone.alone = true;
    let mut e = endpoint(None, 0, vec![lone, waiter(2, "a", Class::Asked, t + Duration::from_millis(1))]);
    assert_eq!(e.admit(t), 1);
    assert!(e.take(1));
    assert_eq!(e.admit(t), 0, "the same model does not go with it, nor join it");
    let mut lone = waiter(2, "a", Class::Background, t);
    lone.alone = true;
    let e = endpoint(None, 0, vec![waiter(1, "a", Class::Asked, t), lone, waiter(3, "a", Class::Background, t)]);
    assert_eq!(admitted(e, t), [1, 3], "one that waits to be alone does not go with its model's group");
}

#[test]
fn a_look_tells_when_others_were_handed_a_turn() {
    let addr = fresh_addr();
    let mut queue = Queue::default();
    let first = queue.join(&ticket(&addr, "a", Class::Asked), None);
    let other = queue.join(&ticket(&addr, "b", Class::Asked), None);
    let second = queue.join(&ticket(&addr, "a", Class::Background), None);
    let key = endpoint_key(&addr);
    // `b` looks first: the `a`s got their turns, and have to be woken for them.
    assert_eq!(queue.try_start(&key, other), Look { mine: false, others: true });
    assert_eq!(queue.try_start(&key, second), Look { mine: true, others: false });
    assert_eq!(queue.try_start(&key, first), Look { mine: true, others: false });
    queue.finish(&key, first);
    queue.finish(&key, second);
    assert_eq!(queue.try_start(&key, other), Look { mine: true, others: false });
    queue.finish(&key, other);
    assert!(queue.endpoints.is_empty(), "an idle endpoint is forgotten");
}

#[test]
fn every_spelling_of_a_loopback_server_is_one_queue() {
    let key = endpoint_key("127.0.0.1:11434");
    assert_eq!(endpoint_key("localhost:11434"), key);
    assert_eq!(endpoint_key("http://localhost:11434/"), key);
    assert_eq!(endpoint_key("[::1]:11434"), key);
    assert_ne!(endpoint_key("127.0.0.1:11435"), key);
    assert_ne!(endpoint_key("gpu-box:11434"), key);
}

#[test]
fn another_model_waits_for_the_permit_to_drop_then_runs() {
    let addr = fresh_addr();
    let first = wait_blocking(&ticket(&addr, "a", Class::Asked), None).unwrap();
    let same = wait_blocking(&ticket(&addr, "a", Class::Asked), None).unwrap();
    let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let seen = started.clone();
    let other = {
        let addr = addr.clone();
        std::thread::spawn(move || {
            let permit = wait_blocking(&ticket(&addr, "b", Class::Typing), None);
            seen.store(true, Ordering::SeqCst);
            permit.map(drop)
        })
    };
    std::thread::sleep(Duration::from_millis(150));
    assert!(!started.load(Ordering::SeqCst), "b ran beside a");
    drop(first);
    std::thread::sleep(Duration::from_millis(150));
    assert!(!started.load(Ordering::SeqCst), "b ran while one a was still running");
    drop(same);
    other.join().unwrap().unwrap();
    assert!(started.load(Ordering::SeqCst));
}

#[test]
fn an_aborted_wait_answers_aborted_and_leaves_the_queue() {
    let addr = fresh_addr();
    let running = wait_blocking(&ticket(&addr, "a", Class::Asked), None).unwrap();
    let abort = Arc::new(Abort::default());
    let handle = abort.clone();
    let waiting = {
        let addr = addr.clone();
        std::thread::spawn(move || wait_blocking(&ticket(&addr, "b", Class::Background), Some(&handle)).map(drop))
    };
    std::thread::sleep(Duration::from_millis(50));
    abort.abort();
    assert_eq!(waiting.join().unwrap().unwrap_err(), crate::services::ollama_client::ABORTED);
    // Gone from the queue: an equal-class request for the running model joins.
    let joined = wait_blocking(&ticket(&addr, "a", Class::Background), None);
    assert!(joined.is_ok());
    drop(running);
}

#[tokio::test]
async fn a_dropped_async_wait_leaves_the_queue() {
    let addr = fresh_addr();
    let running = wait_blocking(&ticket(&addr, "a", Class::Asked), None).unwrap();
    let typing = ticket(&addr, "b", Class::Typing);
    let gave_up = tokio::time::timeout(Duration::from_millis(50), wait(&typing)).await;
    assert!(gave_up.is_err(), "b started beside a");
    // b's typing rank would hold back a's newcomers if it had stayed queued.
    let joined = wait(&ticket(&addr, "a", Class::Asked)).await;
    assert!(joined.is_ok());
    drop(running);
}

#[tokio::test]
async fn an_async_wait_starts_when_the_other_model_is_done() {
    let addr = fresh_addr();
    let running = wait_blocking(&ticket(&addr, "a", Class::Asked), None).unwrap();
    let typing = ticket(&addr, "b", Class::Typing);
    let waiting = tokio::spawn(async move { wait(&typing).await.map(drop) });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!waiting.is_finished());
    drop(running);
    tokio::time::timeout(Duration::from_secs(2), waiting).await.unwrap().unwrap().unwrap();
}

#[test]
fn a_running_warm_up_is_ended_for_a_completion_and_the_next_one_waits_out_the_rest() {
    let addr = fresh_addr();
    let warm = Arc::new(Abort::default());
    let running = wait_blocking(&ticket(&addr, "a", Class::Background), Some(&warm)).unwrap();
    let typing = {
        let addr = addr.clone();
        std::thread::spawn(move || wait_blocking(&ticket(&addr, "b", Class::Typing), None).map(drop))
    };
    let seen_by = Instant::now() + Duration::from_secs(5);
    while !warm.is_aborted() && Instant::now() < seen_by {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(warm.is_aborted(), "the completion did not end the warm-up in its way");
    // The warm-up's request answers `aborted`, and its turn ends with it.
    drop(running);
    typing.join().unwrap().unwrap();
    // The endpoint is free, and the next warm-up still does not start.
    let again = Arc::new(Abort::default());
    let handle = again.clone();
    let waiting = std::thread::spawn(move || wait_blocking(&ticket(&addr, "a", Class::Background), Some(&handle)).map(drop));
    std::thread::sleep(Duration::from_millis(250));
    assert!(!waiting.is_finished(), "a warm-up started in the pause after typing");
    again.abort();
    assert_eq!(waiting.join().unwrap().unwrap_err(), crate::services::ollama_client::ABORTED);
}
