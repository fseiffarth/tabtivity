//! What the scheduled warm-up (`commands::agents::agent_warmup`) learns from a
//! CLI that ends at once: a CLI in [`SIGNED_OUT`] prints a fixed line when it
//! has no login, and the warm-up says so instead of reporting "started" for a
//! run that did nothing (`docs/cli_new_features_plan.md`, F6).
//!
//! The warm-up pipes such a CLI's stderr instead of nulling it. Three rules
//! follow from that:
//!
//! - **The pipe is drained for the whole run.** A full pipe stalls the CLI, so
//!   a reader thread keeps reading for as long as the CLI runs and keeps only a
//!   bounded tail ([`TAIL_MAX`]).
//! - **The reader ends when the child does**, even if a grandchild keeps the
//!   write end open: on Unix it polls with a short timeout and looks at a stop
//!   flag, so it never sits in a read that nothing will end. Elsewhere a
//!   reader that cannot be stopped is given [`FINISH_GRACE`] and then
//!   abandoned; it ends when the last holder of the pipe does.
//! - **Nothing read leaves this module** but a yes/no ([`says_signed_out`]):
//!   not the text, not a log line.

use std::io::Read;
use std::process::ChildStderr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// How long `agent_warmup` waits for an early exit before it reports "started".
pub const EARLY_WAIT: Duration = Duration::from_secs(3);

/// How much of the end of stderr is kept. The signed-out line is the CLI's
/// last, and a chatty CLI must not grow this without bound.
const TAIL_MAX: usize = 8 * 1024;

/// How long [`StderrWatch::finish`] waits for the reader to end.
const FINISH_GRACE: Duration = Duration::from_secs(1);

/// How often the reader looks at its stop flag while the pipe is quiet.
const POLL_EVERY: Duration = Duration::from_millis(200);

/// After the child ended, at most this many more chunks are taken from a pipe
/// a grandchild still writes to.
const FINAL_READS: usize = 64;

/// The CLIs whose warm-up reports "not signed in" at once, and the lowercase
/// fragment of the error line each prints without a login. Codex 0.176+ exits
/// 1 after about 0.3 s with ``Error: Not logged in. Run `codex login` or set
/// CODEX_API_KEY.``; 0.175 and older retried for 15 s and ended on a 401,
/// which this does not match (the run is reported as started, as before).
const SIGNED_OUT: &[(&str, &str)] = &[("codex", "not logged in")];

/// Whether the warm-up of `agent_id` watches stderr for a signed-out line.
pub fn watches_stderr(agent_id: &str) -> bool {
    SIGNED_OUT.iter().any(|(id, _)| *id == agent_id)
}

/// Whether `tail` (the end of `agent_id`'s stderr) holds its signed-out error
/// line: a line that starts with `error` and carries the CLI's wording.
pub fn says_signed_out(agent_id: &str, tail: &str) -> bool {
    SIGNED_OUT
        .iter()
        .filter(|(id, _)| *id == agent_id)
        .any(|(_, fragment)| {
            tail.lines().any(|line| {
                let line = line.trim().to_lowercase();
                line.starts_with("error") && line.contains(fragment)
            })
        })
}

/// A pipe the reader can ask "would a read return now?" so that it never sits
/// in a read nothing will end.
pub trait WatchedPipe: Read + Send + 'static {
    /// True when a read would not block (data, end of stream or an error).
    /// False after `wait` with nothing to read.
    fn ready(&self, wait: Duration) -> bool;
}

impl WatchedPipe for ChildStderr {
    #[cfg(unix)]
    fn ready(&self, wait: Duration) -> bool {
        use std::os::fd::AsRawFd;
        let mut fd = libc::pollfd { fd: self.as_raw_fd(), events: libc::POLLIN, revents: 0 };
        let ms = wait.as_millis().min(i32::MAX as u128) as libc::c_int;
        // SAFETY: one valid `pollfd` on a descriptor `self` keeps open; the
        // call writes only `revents`.
        let n = unsafe { libc::poll(&mut fd, 1, ms) };
        // An interrupted or failed poll is "not ready": the loop asks again.
        n > 0
    }

    #[cfg(not(unix))]
    fn ready(&self, _wait: Duration) -> bool {
        // No cheap readiness probe: the read blocks, and `finish` abandons a
        // reader a grandchild holds.
        true
    }
}

/// The reader of one child's stderr: drains it, keeps the tail.
pub struct StderrWatch {
    tail: Arc<Mutex<Vec<u8>>>,
    stop: Arc<AtomicBool>,
    ended: Receiver<()>,
}

impl StderrWatch {
    /// Start draining `pipe` on a thread of its own.
    pub fn start<R: WatchedPipe>(pipe: R) -> Self {
        let tail = Arc::new(Mutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let (done, ended) = mpsc::channel();
        let (kept, flag) = (Arc::clone(&tail), Arc::clone(&stop));
        std::thread::spawn(move || {
            drain(pipe, &kept, &flag);
            let _ = done.send(());
        });
        Self { tail, stop, ended }
    }

    /// The end of what the CLI wrote so far, lossily decoded.
    pub fn tail(&self) -> String {
        let kept = self.tail.lock().unwrap_or_else(|e| e.into_inner());
        String::from_utf8_lossy(&kept).into_owned()
    }

    /// The child has ended: take what is left in the pipe, stop the reader and
    /// wait for it (a moment at most). Returns the tail.
    pub fn finish(self) -> String {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.ended.recv_timeout(FINISH_GRACE);
        self.tail()
    }
}

/// What a warm-up thread does with its child, from the spawn to the end: wait
/// for it, reap it, kill its whole subtree at `limit`, and answer `early` once.
///
/// With a `watch` (a CLI in [`SIGNED_OUT`]) the answer is `true` when the child
/// failed within `early_wait` and its stderr holds the signed-out line, and
/// `false` as soon as `early_wait` passes with the child still running or when
/// it ended any other way. Without one, `early` is dropped unanswered (nobody
/// waits for it). The `watch` is finished on every path, so the reader ends
/// with the child.
pub fn supervise(
    mut child: std::process::Child,
    label: &str,
    agent_id: &str,
    watch: Option<StderrWatch>,
    early: mpsc::Sender<bool>,
    early_wait: Duration,
    limit: Duration,
) {
    let pid = child.id();
    let started = std::time::Instant::now();
    let mut early = Some(early);
    let mut signed_out = false;
    let mut watch = watch;
    loop {
        let waiting_early = early.is_some() && watch.is_some();
        match child.try_wait() {
            Ok(Some(status)) => {
                if let Some(watch) = watch.take() {
                    // The CLI is gone: take what is left of its stderr, end the reader.
                    let tail = watch.finish();
                    signed_out = !status.success() && says_signed_out(agent_id, &tail);
                }
                break;
            }
            Err(_) => break,
            Ok(None) if started.elapsed() > limit => {
                eprintln!("agent warm-up: {label} (pid {pid}) still running after {limit:?}, killing");
                // The whole subtree: a CLI's own children would outlive the leader.
                crate::terminal::reap_child_subtree(pid, crate::terminal::ReapMode::Immediate);
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            Ok(None) => {
                if waiting_early && started.elapsed() >= early_wait {
                    // Still running: it started, as for any other CLI.
                    if let Some(tx) = early.take() {
                        let _ = tx.send(false);
                    }
                }
                std::thread::sleep(Duration::from_millis(if waiting_early { 50 } else { 1000 }));
            }
        }
    }
    if let Some(watch) = watch {
        watch.finish();
    }
    if let Some(tx) = early.take() {
        let _ = tx.send(signed_out);
    }
}

/// The reader's loop: read while the pipe has anything, until its end or the
/// stop flag; after the flag only what is already there.
fn drain<R: WatchedPipe>(mut pipe: R, kept: &Mutex<Vec<u8>>, stop: &AtomicBool) {
    let mut chunk = [0u8; 4096];
    let mut after_stop = 0usize;
    loop {
        let stopping = stop.load(Ordering::Relaxed);
        if stopping {
            after_stop += 1;
            if after_stop > FINAL_READS {
                return;
            }
        }
        if !pipe.ready(if stopping { Duration::ZERO } else { POLL_EVERY }) {
            if stopping {
                return;
            }
            continue;
        }
        match pipe.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                let mut tail = kept.lock().unwrap_or_else(|e| e.into_inner());
                tail.extend_from_slice(&chunk[..n]);
                if tail.len() > TAIL_MAX {
                    let drop = tail.len() - TAIL_MAX;
                    tail.drain(..drop);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
