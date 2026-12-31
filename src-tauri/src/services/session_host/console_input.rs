//! What two CLIs need changed in the bytes that go into their Windows
//! pseudoconsole. It sits on the console's own writer, so the desktop's
//! keyboard and Chat, the phone and the scheduler all go through it. Pure but
//! for [`wrap`], tested on every OS. Measured 2026-12-30 with
//! `scripts/verify-cli/conpty_chars.py`, `opencode/reset_lag.py` and
//! `opencode/submit_gap.py`.
//!
//! **Antigravity** (1.6.4, 1.6.6). The console turns a character the keyboard
//! layout lacks (`„ “ – … • ─`, emoji) into an Alt+numpad entry, and agy drops
//! those without a word. As win32-input-mode key records they all arrive.
//! After its first record the console holds a lone Escape back as the start of
//! the next one, so from then on Escape goes as a record too, or Stop is dead.
//!
//! **OpenCode** (2.6.7, 2.7.0). It inserts a paste after a key that follows
//! too closely, so the Enter 200 ms behind a prompt could find an empty box:
//! `/new` stayed unsent, a prompt went out without its picture. Two causes, two
//! changes: `openCodeBoxReset`'s 98 keys (`shared/agentComposer.ts`) become
//! four that empty the box in one go, and the submit key waits a little longer
//! behind a paste.

use std::io::{self, Write};
use std::time::{Duration, Instant};

const PASTE_START: &[u8] = b"\x1b[200~";
/// One line of `openCodeBoxReset`: Ctrl-E, Ctrl-U, Backspace.
const RESET_LINE: &[u8] = b"\x05\x15\x7f";
/// Shift+End, Backspace, Shift+Home, Backspace: the whole box, wherever the
/// cursor is. On an empty box it does nothing.
const RESET_BOX: &[u8] = b"\x1b[1;2F\x7f\x1b[1;2H\x7f";
/// Escape as key records, down and up.
const ESCAPE_RECORD: &[u8] = b"\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_";
/// How long OpenCode gets for a pasted prompt before the key that submits it
/// (36 of 36 went through; at 400 ms some did not).
const PASTE_HOLD: Duration = Duration::from_millis(800);
/// The same behind more than one paste: a picture's path, whose file it reads.
const PICTURE_HOLD: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Cli {
    Antigravity,
    OpenCode,
}

/// A program path's name without folder and extension, lower case. Splits on
/// both separators on every OS.
fn stem(program: &str) -> String {
    let name = program.rsplit(['/', '\\']).next().unwrap_or(program).to_ascii_lowercase();
    name.rsplit_once('.').map_or(name.clone(), |(stem, _)| stem.to_string())
}

/// The CLI `argv` starts, itself or as the script of an interpreter (an npm
/// shim). An `ssh`, `wsl` or container client is neither: its console input
/// goes on to another terminal, which would show the records as text.
fn cli_of(argv: &[String]) -> Option<Cli> {
    let named = |arg: &String| match stem(arg).as_str() {
        "agy" => Some(Cli::Antigravity),
        "opencode" => Some(Cli::OpenCode),
        _ => None,
    };
    let (program, args) = argv.split_first()?;
    let interpreter = matches!(stem(program).as_str(), "node" | "bun" | "cmd" | "powershell" | "pwsh");
    named(program).or_else(|| interpreter.then(|| args.iter().find_map(named)).flatten())
}

/// One session's input on its way into the console.
#[derive(Debug)]
struct ConsoleInput {
    cli: Cli,
    /// A UTF-8 character's first bytes, whose rest is in the next frame.
    partial: Vec<u8>,
    /// A key record went in.
    records: bool,
    /// Pastes since the last submit or reset, and when the last one went in.
    pastes: usize,
    pasted: Option<Instant>,
}

impl ConsoleInput {
    fn new(cli: Cli) -> Self {
        Self { cli, partial: Vec::new(), records: false, pastes: 0, pasted: None }
    }

    /// How long to wait before `frame`, and the bytes to write for it.
    fn feed(&mut self, frame: &[u8], now: Instant) -> (Duration, Vec<u8>) {
        match self.cli {
            Cli::Antigravity => (Duration::ZERO, self.key_records(frame)),
            Cli::OpenCode => (self.hold(frame, now), short_reset(frame)),
        }
    }

    fn key_records(&mut self, frame: &[u8]) -> Vec<u8> {
        let mut bytes = std::mem::take(&mut self.partial);
        bytes.extend_from_slice(frame);
        let mut out = Vec::with_capacity(bytes.len());
        let mut rest = &bytes[..];
        while !rest.is_empty() {
            let (text, bad) = match std::str::from_utf8(rest) {
                Ok(text) => (text, 0),
                Err(e) => {
                    let (valid, after) = rest.split_at(e.valid_up_to());
                    let bad = e.error_len().unwrap_or(0);
                    if bad == 0 {
                        self.partial = after.to_vec();
                    }
                    (std::str::from_utf8(valid).unwrap_or_default(), bad)
                }
            };
            self.push_text(&mut out, text);
            out.extend_from_slice(&rest[text.len()..text.len() + bad]);
            if bad == 0 {
                break;
            }
            rest = &rest[text.len() + bad..];
        }
        out
    }

    fn push_text(&mut self, out: &mut Vec<u8>, text: &str) {
        let mut chars = text.chars().peekable();
        while let Some(c) = chars.next() {
            if !c.is_ascii() {
                self.records = true;
                for unit in c.encode_utf16(&mut [0; 2]) {
                    out.extend_from_slice(format!("\x1b[0;0;{unit};1;0;1_\x1b[0;0;{unit};0;0;1_").as_bytes());
                }
            } else if c == '\x1b' && self.records && matches!(chars.peek(), None | Some('\x1b')) {
                out.extend_from_slice(ESCAPE_RECORD);
            } else {
                out.push(c as u8);
            }
        }
    }

    fn hold(&mut self, frame: &[u8], now: Instant) -> Duration {
        let pastes = frame.windows(PASTE_START.len()).filter(|w| *w == PASTE_START).count();
        if pastes > 0 {
            self.pastes += pastes;
            self.pasted = Some(now);
            return Duration::ZERO;
        }
        // Enter, or the Ctrl+X in front of it that queues the prompt
        // (`agentQueueWrites`). Any other key leaves the paste pending.
        if !matches!(frame, b"\r" | b"\x18") {
            if frame.starts_with(RESET_LINE) || frame.starts_with(b"\x01\x0b") {
                (self.pastes, self.pasted) = (0, None);
            }
            return Duration::ZERO;
        }
        let hold = if std::mem::take(&mut self.pastes) > 1 { PICTURE_HOLD } else { PASTE_HOLD };
        self.pasted.take().map_or(Duration::ZERO, |at| hold.saturating_sub(now.saturating_duration_since(at)))
    }
}

/// `frame` with a leading `openCodeBoxReset` as [`RESET_BOX`]; its closing
/// Ctrl-A Ctrl-K stays.
fn short_reset(frame: &[u8]) -> Vec<u8> {
    let mut rest = frame;
    let mut lines = 0;
    while let Some(after) = rest.strip_prefix(RESET_LINE) {
        (rest, lines) = (after, lines + 1);
    }
    if lines < 2 {
        return frame.to_vec();
    }
    [RESET_BOX, rest].concat()
}

struct ConsoleWriter {
    inner: Box<dyn Write + Send>,
    input: ConsoleInput,
}

impl Write for ConsoleWriter {
    /// One call is one frame: the callers write each with `write_all`.
    fn write(&mut self, frame: &[u8]) -> io::Result<usize> {
        let (wait, bytes) = self.input.feed(frame, Instant::now());
        if !wait.is_zero() {
            std::thread::sleep(wait);
        }
        self.inner.write_all(&bytes)?;
        Ok(frame.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

/// `writer` into the console `argv` was started in, with what its CLI needs.
/// Only on Windows, and only for a writer thread: a write may sleep.
pub fn wrap(writer: Box<dyn Write + Send>, argv: &[String]) -> Box<dyn Write + Send> {
    match cli_of(argv).filter(|_| cfg!(windows)) {
        Some(cli) => Box::new(ConsoleWriter { inner: writer, input: ConsoleInput::new(cli) }),
        None => writer,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(args: &[&str]) -> Vec<String> {
        args.iter().map(|a| a.to_string()).collect()
    }

    fn agy(frames: &[&[u8]]) -> Vec<String> {
        let mut input = ConsoleInput::new(Cli::Antigravity);
        frames.iter().map(|f| String::from_utf8(input.feed(f, Instant::now()).1).unwrap()).collect()
    }

    #[test]
    fn the_cli_is_told_by_the_program_or_an_interpreters_script() {
        assert_eq!(cli_of(&argv(&[r"C:\x\agy\bin\agy.exe", "--continue"])), Some(Cli::Antigravity));
        assert_eq!(cli_of(&argv(&["/opt/opencode"])), Some(Cli::OpenCode));
        assert_eq!(cli_of(&argv(&[r"C:\n\node.exe", r"C:\npm\node_modules\opencode-ai\bin\opencode"])), Some(Cli::OpenCode));
        assert_eq!(cli_of(&argv(&["cmd.exe", "/C", r"C:\npm\OpenCode.cmd"])), Some(Cli::OpenCode));
        // Another terminal reads these, or another program works in that folder.
        for other in [&["ssh", "host", "agy"][..], &["wsl.exe", "opencode"], &["claude.exe", "--add-dir", r"C:\opencode"], &[]] {
            assert_eq!(cli_of(&argv(other)), None, "{other:?}");
        }
    }

    #[test]
    fn characters_the_console_would_lose_go_in_as_key_records() {
        let sent = agy(&["\x1b[200~a“b\x1b[201~".as_bytes(), b"\r"]);
        assert_eq!(sent[0], "\x1b[200~a\x1b[0;0;8220;1;0;1_\x1b[0;0;8220;0;0;1_b\x1b[201~");
        assert_eq!(sent[1], "\r");
        // An emoji is two UTF-16 units, each its own record.
        let emoji = &agy(&["😀".as_bytes()])[0];
        assert!(emoji.starts_with("\x1b[0;0;55357;1;0;1_") && emoji.contains("\x1b[0;0;56832;1;0;1_"));
    }

    #[test]
    fn escape_goes_as_a_record_only_after_the_first_one() {
        let escape = String::from_utf8(ESCAPE_RECORD.to_vec()).unwrap();
        let sent = agy(&[b"\x1b", "–".as_bytes(), b"\x1b", b"\x1b[A", b"\x1b\x1b", b"\x03"]);
        assert_eq!(sent[0], "\x1b");
        assert_eq!(sent[2..], [escape.clone(), "\x1b[A".into(), escape.repeat(2), "\x03".into()]);
    }

    #[test]
    fn a_character_split_over_two_frames_arrives_whole_and_other_bytes_as_they_are() {
        let dash = "–".as_bytes();
        let sent = agy(&[&[b"x", &dash[..2]].concat(), &[&dash[2..], b"y"].concat()]);
        assert_eq!(sent, ["x", "\x1b[0;0;8211;1;0;1_\x1b[0;0;8211;0;0;1_y"]);
        let mut input = ConsoleInput::new(Cli::Antigravity);
        assert_eq!(input.feed(b"a\xffb", Instant::now()).1, b"a\xffb");
    }

    #[test]
    fn opencodes_long_box_reset_becomes_four_keys() {
        let long = [&RESET_LINE.repeat(32)[..], b"\x01\x0b"].concat();
        assert_eq!(short_reset(&long), [RESET_BOX, b"\x01\x0b"].concat());
        assert_eq!(short_reset(&[&long[..], b"\x1b[200~hi\x1b[201~"].concat()), [RESET_BOX, b"\x01\x0b\x1b[200~hi\x1b[201~"].concat());
        // Keys of the user's own.
        for keys in [&b"\x01\x0b"[..], b"\x05", RESET_LINE, b"hi"] {
            assert_eq!(short_reset(keys), keys);
        }
    }

    #[test]
    fn the_submit_key_waits_out_opencodes_paste_once() {
        let (mut input, t) = (ConsoleInput::new(Cli::OpenCode), Instant::now());
        let at = |ms| t + Duration::from_millis(ms);
        let mut wait = |frame: &[u8], ms| input.feed(frame, at(ms)).0.as_millis();
        assert_eq!(wait(b"\r", 0), 0);
        assert_eq!(wait(b"\x1b[200~say hi\x1b[201~", 0), 0);
        assert_eq!(wait(b"\r", 200), 600);
        assert_eq!(wait(b"\r", 900), 0);
        // Queued: Ctrl+X takes the wait, the Enter behind it does not.
        wait(b"\x1b[200~say hi\x1b[201~", 1000);
        assert_eq!((wait(b"\x18", 1200), wait(b"\r", 1900)), (600, 0));
        // A picture's path is a second paste.
        wait(b"\x1b[200~look\x1b[201~", 3000);
        wait(b"\x1b[200~shot.png\x1b[201~", 3000);
        assert_eq!(wait(b"\r", 3200), 1300);
        // An old paste holds nothing, and a reset forgets one.
        wait(b"\x1b[200~a\x1b[201~", 5000);
        assert_eq!(wait(b"\r", 9000), 0);
        wait(b"\x1b[200~a\x1b[201~", 9100);
        wait(b"\x01\x0b", 9150);
        assert_eq!(wait(b"\r", 9200), 0);
    }

    /// What a frame becomes on the way through the writer both consoles use.
    #[cfg(windows)]
    #[test]
    fn the_wrapped_writer_reports_the_frame_and_writes_the_change() {
        use std::sync::{Arc, Mutex};
        #[derive(Clone, Default)]
        struct Sink(Arc<Mutex<Vec<u8>>>);
        impl Write for Sink {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(buf);
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        let sink = Sink::default();
        wrap(Box::new(sink.clone()), &argv(&["agy.exe"])).write_all("“".as_bytes()).unwrap();
        wrap(Box::new(sink.clone()), &argv(&["claude.exe"])).write_all("“".as_bytes()).unwrap();
        assert_eq!(String::from_utf8(sink.0.lock().unwrap().clone()).unwrap(), "\x1b[0;0;8220;1;0;1_\x1b[0;0;8220;0;0;1_“");
    }
}
