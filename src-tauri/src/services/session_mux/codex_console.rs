//! A prompt typed into Codex on the Windows session host, as the keys Codex
//! submits. Pure, tested on every OS; the desktop's twin is
//! `shared/codexConsole.ts`.
//!
//! Some Codex processes get a paste from the pseudoconsole whole, others as one
//! key event per character, the paste markers dropped, and take up to 30 ms
//! over each on a busy machine. Whatever follows closely counts as more of the
//! same paste: the Enter 200 ms behind an 80-character prompt became a line
//! break, so the prompt stayed in the box and the next one was appended to it;
//! a `\n` between two lines was dropped. A key that is no character ends that,
//! however late Codex reads it: End before the Enter, Alt+Enter as the line
//! break. The markers stay: without them every Codex reads a key at a time
//! (probed 0.180.0, 2026-12-30, `scripts/verify-cli/codex/conpty_send.py`).

/// End, then Enter.
pub const SUBMIT: &[u8] = b"\x1b[F\r";
/// Alt+Enter: a line break in Codex's box, never a submit. One write, or its
/// Esc is the key that stops a turn.
const LINE_BREAK: &[u8] = b"\x1b\r";

const PASTE_START: &[u8] = b"\x1b[200~";
const PASTE_END: &[u8] = b"\x1b[201~";

/// Whether `cmd` launches Codex.
pub fn is_codex(cmd: &str) -> bool {
    cmd.to_ascii_lowercase().contains("codex")
}

/// `text` with every line break as [`LINE_BREAK`].
pub fn words(text: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let mut rest = text;
    while let Some((&byte, after)) = rest.split_first() {
        rest = after;
        match byte {
            b'\r' | b'\n' => {
                out.extend_from_slice(LINE_BREAK);
                if byte == b'\r' {
                    rest = rest.strip_prefix(b"\n").unwrap_or(rest);
                }
            }
            _ => out.push(byte),
        }
    }
    out
}

/// A viewer's input frames on their way into the pane.
#[derive(Debug, Default)]
pub struct CodexConsole {
    /// Words went in since the last key: an Enter now would join them.
    typed: bool,
}

impl CodexConsole {
    /// What goes into the pane for `frame`. Only a paste, a lone line break and
    /// the Enter behind words change: a key, a character typed by hand and the
    /// Enter that picks a dialog's row go in as they are.
    pub fn feed(&mut self, frame: &[u8]) -> Vec<u8> {
        if let Some(text) = frame.strip_prefix(PASTE_START).and_then(|rest| rest.strip_suffix(PASTE_END)) {
            self.typed = true;
            return [PASTE_START, &words(text), PASTE_END].concat();
        }
        match frame {
            b"\r" if std::mem::take(&mut self.typed) => SUBMIT.to_vec(),
            b"\n" => LINE_BREAK.to_vec(),
            [first, ..] if *first < 0x20 || *first == 0x7f => {
                self.typed = false;
                frame.to_vec()
            }
            _ => {
                self.typed |= frame.len() > 1;
                frame.to_vec()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fed(frames: &[&[u8]]) -> Vec<Vec<u8>> {
        let mut console = CodexConsole::default();
        frames.iter().map(|frame| console.feed(frame)).collect()
    }

    #[test]
    fn a_pasted_prompt_ends_its_burst_before_the_enter() {
        let sent = fed(&[b"\x01\x0b", b"\x1b[200~one\ntwo\r\n\r\nthree\x1b[201~", b"\r"]);
        assert_eq!(sent, [&b"\x01\x0b"[..], b"\x1b[200~one\x1b\rtwo\x1b\r\x1b\rthree\x1b[201~", b"\x1b[F\r"]);
    }

    #[test]
    fn a_typed_prompt_does_too_whatever_its_last_piece() {
        let sent = fed(&[b"\x01\x0b", b"first line", b"\n", b"x", b"\r"]);
        assert_eq!(sent, [&b"\x01\x0b"[..], b"first line", b"\x1b\r", b"x", b"\x1b[F\r"]);
    }

    #[test]
    fn keys_and_hand_typing_go_in_as_they_are() {
        // End would move a dialog's highlighted row: no End behind an arrow, a
        // digit, or an Enter that already submitted the words.
        for frames in [&[&b"\x1b[B"[..], b"\r"][..], &[b"2", b"\r"], &[b"\x1b"], &[b"\x03"], &[b"\t", b"\r"]] {
            assert_eq!(fed(frames), frames);
        }
        assert_eq!(fed(&[b"words", b"\r", b"\r"])[2], b"\r");
        assert_eq!(fed(&[b"words", b"\x1b[A", b"\r"])[2], b"\r");
    }

    #[test]
    fn codex_is_told_by_its_command() {
        assert!(is_codex("codex") && is_codex(r"C:\bin\Codex.exe"));
        assert!(!is_codex("claude") && !is_codex("opencode"));
    }
}
