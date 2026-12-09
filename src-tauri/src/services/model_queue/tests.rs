use super::*;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;

fn waiter(id: u64, model: &str, class: Class, since: Instant) -> Waiter {
    Waiter { id, model: model.to_string(), class, alone: false, since }
}

/// An endpoint with `current` running `running` requests and these waiters.
fn endpoint(current: Option<&str>, running: usize, waiting: Vec<Waiter>) -> Endpoint {
    Endpoint { current: current.map(str::to_string), running, alone: false, waiting }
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
    assert!(e.admits(1, t));
    assert!(e.admits(3, t));
    assert!(!e.admits(2, t));
}

#[test]
fn typing_comes_before_asked_before_background_when_the_endpoint_is_free() {
    let t = Instant::now();
    let later = t + Duration::from_millis(5);
    let e = endpoint(None, 0, vec![waiter(1, "b", Class::Background, t), waiter(2, "c", Class::Typing, later)]);
    assert!(e.admits(2, later));
    assert!(!e.admits(1, later));
    let e = endpoint(None, 0, vec![waiter(1, "b", Class::Background, t), waiter(2, "c", Class::Asked, later)]);
    assert!(e.admits(2, later));
}

#[test]
fn two_models_never_run_side_by_side() {
    let t = Instant::now();
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Typing, t)]);
    assert!(!e.admits(1, t));
}

#[test]
fn the_running_model_takes_a_better_newcomer_but_stands_aside_for_an_owed_model() {
    let t = Instant::now();
    let later = t + Duration::from_millis(5);
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Asked, t), waiter(2, "a", Class::Typing, later)]);
    assert!(e.admits(2, later), "typing on the running model goes ahead of an asked request for another");
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Asked, t), waiter(2, "a", Class::Asked, later)]);
    assert!(!e.admits(2, later), "an equal class for another model is owed the endpoint");
    let e = endpoint(Some("a"), 1, vec![waiter(2, "a", Class::Background, later)]);
    assert!(e.admits(2, later), "nothing else waiting: it joins");
}

#[test]
fn a_request_that_waited_long_enough_counts_as_typing() {
    let t = Instant::now();
    let aged = t + AGED;
    let e = endpoint(Some("a"), 1, vec![waiter(1, "b", Class::Background, t), waiter(2, "a", Class::Typing, aged)]);
    assert!(!e.admits(2, aged));
    let e = endpoint(None, 0, vec![waiter(1, "b", Class::Background, t), waiter(2, "a", Class::Typing, aged)]);
    assert!(e.admits(1, aged));
}

#[test]
fn an_alone_request_waits_for_a_free_endpoint_and_nothing_joins_it() {
    let t = Instant::now();
    let mut lone = waiter(1, "a", Class::Asked, t);
    lone.alone = true;
    let e = endpoint(Some("a"), 1, vec![lone]);
    assert!(!e.admits(1, t), "the running model's own requests do not let it in");
    let mut lone = waiter(1, "a", Class::Asked, t);
    lone.alone = true;
    let e = endpoint(None, 0, vec![lone, waiter(2, "a", Class::Asked, t + Duration::from_millis(1))]);
    assert!(e.admits(1, t));
    assert!(!e.admits(2, t), "the same model does not go with it");
    let mut running = endpoint(Some("a"), 1, vec![waiter(2, "a", Class::Typing, t)]);
    running.alone = true;
    assert!(!running.admits(2, t));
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
    let first = wait_blocking(&Ticket::new(&addr, "a", Class::Asked), None).unwrap();
    let same = wait_blocking(&Ticket::new(&addr, "a", Class::Asked), None).unwrap();
    let started = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let seen = started.clone();
    let other = {
        let addr = addr.clone();
        std::thread::spawn(move || {
            let permit = wait_blocking(&Ticket::new(&addr, "b", Class::Typing), None);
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
    let running = wait_blocking(&Ticket::new(&addr, "a", Class::Asked), None).unwrap();
    let abort = Arc::new(crate::services::ollama_client::Abort::default());
    let handle = abort.clone();
    let waiting = {
        let addr = addr.clone();
        std::thread::spawn(move || wait_blocking(&Ticket::new(&addr, "b", Class::Background), Some(&handle)).map(drop))
    };
    std::thread::sleep(Duration::from_millis(50));
    abort.abort();
    assert_eq!(waiting.join().unwrap().unwrap_err(), crate::services::ollama_client::ABORTED);
    // Gone from the queue: an equal-class request for the running model joins.
    let joined = wait_blocking(&Ticket::new(&addr, "a", Class::Background), None);
    assert!(joined.is_ok());
    drop(running);
}

#[tokio::test]
async fn a_dropped_async_wait_leaves_the_queue() {
    let addr = fresh_addr();
    let running = wait_blocking(&Ticket::new(&addr, "a", Class::Asked), None).unwrap();
    let ticket = Ticket::new(&addr, "b", Class::Typing);
    let gave_up = tokio::time::timeout(Duration::from_millis(50), wait(&ticket)).await;
    assert!(gave_up.is_err(), "b started beside a");
    // b's typing rank would hold back a's newcomers if it had stayed queued.
    let joined = wait(&Ticket::new(&addr, "a", Class::Asked)).await;
    assert!(joined.is_ok());
    drop(running);
}

#[tokio::test]
async fn an_async_wait_starts_when_the_other_model_is_done() {
    let addr = fresh_addr();
    let running = wait_blocking(&Ticket::new(&addr, "a", Class::Asked), None).unwrap();
    let ticket = Ticket::new(&addr, "b", Class::Typing);
    let waiting = tokio::spawn(async move { wait(&ticket).await.map(drop) });
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(!waiting.is_finished());
    drop(running);
    tokio::time::timeout(Duration::from_secs(2), waiting).await.unwrap().unwrap().unwrap();
}
