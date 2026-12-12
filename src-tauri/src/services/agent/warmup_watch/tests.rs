use super::*;
use std::io::Cursor;

/// stderr of 0.177.1 signed out, as probed 2026-12-12 (the first line is the
/// probe's own scratch-home noise).
const CODEX_0_177_SIGNED_OUT: &str = "WARNING: proceeding, even though we could not create PATH aliases: Cannot create Codex helper binaries\nReading additional input from stdin...\nError: Not logged in. Run `codex login` or set CODEX_API_KEY.\n";

/// stderr of 0.175.0 signed out: it retried for 15 s and ended on a 401.
const CODEX_0_175_SIGNED_OUT: &str = "Reading additional input from stdin...\nERROR: Reconnecting... 5/5\nwarning: Falling back from WebSockets to HTTPS transport. unexpected status 401 Unauthorized: Missing bearer or basic authentication in header\nERROR: unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses\n";

#[test]
fn the_signed_out_line_of_both_codex_versions_is_matched_or_left_alone() {
    assert!(says_signed_out("codex", CODEX_0_177_SIGNED_OUT));
    // 0.175 ends on a 401 after 15 s: no early answer, the run is "started".
    assert!(!says_signed_out("codex", CODEX_0_175_SIGNED_OUT));
}

#[test]
fn only_an_error_line_of_a_listed_cli_counts() {
    assert!(!says_signed_out("codex", ""));
    assert!(!says_signed_out("codex", "the user was not logged in earlier\n"));
    assert!(!says_signed_out("claude", CODEX_0_177_SIGNED_OUT));
    assert!(says_signed_out("codex", "  error: NOT LOGGED IN. run codex login\n"));
    assert!(watches_stderr("codex"));
    assert!(!watches_stderr("claude"));
}

/// A pipe over a buffer, always readable.
struct Buffer(Cursor<Vec<u8>>);

impl Read for Buffer {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(out)
    }
}

impl WatchedPipe for Buffer {
    fn ready(&self, _wait: Duration) -> bool {
        true
    }
}

#[test]
fn only_a_bounded_tail_of_a_chatty_stderr_is_kept() {
    let mut text = "x".repeat(1_000_000).into_bytes();
    text.extend_from_slice(b"\nError: Not logged in. Run `codex login`.\n");
    let watch = StderrWatch::start(Buffer(Cursor::new(text)));
    // Wait until the reader has taken it all: `finish` takes only what is
    // already in a pipe, a bounded number of reads.
    let started = std::time::Instant::now();
    while !watch.tail().contains("codex login") {
        assert!(started.elapsed() < Duration::from_secs(10), "the reader did not finish");
        std::thread::sleep(Duration::from_millis(5));
    }
    let tail = watch.finish();
    assert!(tail.len() <= TAIL_MAX, "{} bytes kept", tail.len());
    assert!(says_signed_out("codex", &tail));
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    use std::time::Instant;

    fn sh(script: &str) -> std::process::Child {
        Command::new("sh")
            .args(["-c", script])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap()
    }

    /// Wait for `child` the way `agent_warmup` does, but fail rather than hang.
    fn wait_within(child: &mut std::process::Child, limit: Duration) -> std::process::ExitStatus {
        let started = Instant::now();
        loop {
            if let Some(status) = child.try_wait().unwrap() {
                return status;
            }
            assert!(started.elapsed() < limit, "the child stalled (a full stderr pipe?)");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn a_real_child_that_prints_the_line_and_exits_one_is_read() {
        let mut child = sh("echo 'Error: Not logged in. Run `codex login`.' >&2; exit 1");
        let watch = StderrWatch::start(child.stderr.take().unwrap());
        let status = wait_within(&mut child, Duration::from_secs(10));
        assert!(!status.success());
        assert!(says_signed_out("codex", &watch.finish()));
    }

    #[test]
    fn a_chatty_child_never_stalls_on_a_full_pipe() {
        // A megabyte is sixteen times a pipe's buffer: without a reader the
        // child blocks in its write and never exits.
        let mut child = sh("head -c 1000000 /dev/zero | tr '\\0' x >&2; echo >&2; echo 'Error: Not logged in.' >&2; exit 1");
        let watch = StderrWatch::start(child.stderr.take().unwrap());
        wait_within(&mut child, Duration::from_secs(20));
        let tail = watch.finish();
        assert!(tail.len() <= TAIL_MAX);
        assert!(says_signed_out("codex", &tail), "tail ends {:?}", &tail[tail.len().saturating_sub(80)..]);
    }

    #[test]
    fn the_reader_ends_with_the_child_even_when_a_grandchild_holds_the_pipe() {
        // `sleep` inherits stderr and outlives the shell by four seconds.
        let mut child = sh("echo 'Error: Not logged in.' >&2; sleep 4 & exit 1");
        let watch = StderrWatch::start(child.stderr.take().unwrap());
        wait_within(&mut child, Duration::from_secs(10));
        let started = Instant::now();
        let tail = watch.finish();
        assert!(started.elapsed() < Duration::from_secs(3), "finish waited for the grandchild");
        assert!(says_signed_out("codex", &tail));
    }

    fn supervised(script: &str, early_wait: Duration, limit: Duration) -> (bool, Duration, std::thread::JoinHandle<()>) {
        let mut child = sh(script);
        let watch = StderrWatch::start(child.stderr.take().unwrap());
        let (tx, rx) = mpsc::channel();
        let started = Instant::now();
        let thread = std::thread::spawn(move || supervise(child, "Codex", "codex", Some(watch), tx, early_wait, limit));
        let answer = rx.recv_timeout(Duration::from_secs(20)).expect("an answer");
        (answer, started.elapsed(), thread)
    }

    #[test]
    fn a_failed_exit_on_the_signed_out_line_is_answered_at_once() {
        let (answer, took, thread) = supervised(
            "echo 'Error: Not logged in. Run `codex login`.' >&2; exit 1",
            EARLY_WAIT,
            Duration::from_secs(60),
        );
        assert!(answer);
        assert!(took < Duration::from_secs(2), "answered after {took:?}");
        thread.join().unwrap();
    }

    #[test]
    fn the_line_on_a_successful_exit_or_another_failure_is_not_signed_out() {
        for script in [
            "echo 'Error: Not logged in.' >&2; exit 0",
            "echo 'Error: something else' >&2; exit 1",
            "exit 1",
        ] {
            let (answer, _, thread) = supervised(script, EARLY_WAIT, Duration::from_secs(60));
            assert!(!answer, "{script}");
            thread.join().unwrap();
        }
    }

    #[test]
    fn a_run_that_stays_alive_is_started_and_is_still_drained_and_reaped() {
        // Alive past the early window, chatty enough to fill a pipe, then gone:
        // 0.175's 15 s retry that ends on a 401 is this shape.
        let (answer, took, thread) = supervised(
            "sleep 1; head -c 300000 /dev/zero | tr '\\0' x >&2; echo >&2; echo 'Error: Not logged in.' >&2; exit 1",
            Duration::from_millis(300),
            Duration::from_secs(60),
        );
        assert!(!answer, "a late exit is not an early answer");
        assert!(took < Duration::from_secs(1), "the early window answered after {took:?}");
        // The thread still reaps the child: it ends, which it cannot do with a
        // blocked child.
        thread.join().unwrap();
    }

    #[test]
    fn a_run_past_its_limit_is_killed_and_the_thread_ends() {
        let (answer, _, thread) = supervised("sleep 30", Duration::from_millis(200), Duration::from_millis(1500));
        assert!(!answer);
        let started = Instant::now();
        thread.join().unwrap();
        assert!(started.elapsed() < Duration::from_secs(10), "the thread outlived the kill");
    }
}
