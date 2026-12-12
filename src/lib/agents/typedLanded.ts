import { sanitizeAgentMessage } from "../../../shared/agentComposer";

/**
 * Whether a prompt typed into an agent has reached its input box yet, read off
 * the pane's screen — for a local Windows pane, where it can take seconds.
 *
 * ConPTY hands a program its input as console key events, one per character,
 * bracketed paste included, and Codex (0.171.0) takes roughly 4 ms over each:
 * a 1200-character paste showed in its box after ~5 s, 2980 characters after
 * ~11 s (probed 2026-11-21 through the system ConPTY). The submit keys written
 * after the words queue up behind them, reach Codex inside the same burst, and
 * its paste-burst handling takes them as two more pasted characters: the box
 * read `[Pasted Content 1202 chars]` for a 1200-character prompt, and nothing
 * was sent. On Linux and macOS the paste is one event and lands at once.
 *
 * So the submit waits for the words to show: Codex folds a paste over 1000
 * characters into `[Pasted Content <n> chars]`, counted in code points;
 * anything shorter is drawn as typed, so the message's last characters,
 * compared without whitespace (the box wraps and indents), are on screen.
 * Counted against what the screen held before the typing — the same prompt
 * sent earlier may still be in view.
 */
export function typedMarks(screen: string, message: string): number {
  const text = sanitizeAgentMessage(message);
  if (!text) return 0;
  const placeholder = `[Pasted Content ${Array.from(text).length} chars]`;
  const tail = Array.from(squash(text)).slice(-TAIL_CHARS).join("");
  return occurrences(screen, placeholder) + occurrences(squash(screen), tail);
}

const TAIL_CHARS = 24;

function squash(s: string): string {
  return s.replace(/\s+/gu, "");
}

function occurrences(haystack: string, needle: string): number {
  let count = 0;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) count += 1;
  return count;
}

/** The longest wait for a prompt to show, from its length: well over the
 *  measured ~0.5 s + 3.7 ms per character, for a slower machine. */
export function typedLandingCapMs(message: string): number {
  return Math.min(LANDING_CAP_MAX_MS, LANDING_BASE_MS + LANDING_MS_PER_CHAR * Array.from(message).length);
}

/** The wait when the screen cannot be read (a hidden pane's output is not
 *  parsed): the measured rate with a margin. */
export function typedBlindWaitMs(message: string): number {
  return Math.min(LANDING_CAP_MAX_MS, BLIND_BASE_MS + BLIND_MS_PER_CHAR * Array.from(message).length);
}

const LANDING_BASE_MS = 2_000;
const LANDING_MS_PER_CHAR = 10;
const BLIND_BASE_MS = 1_000;
const BLIND_MS_PER_CHAR = 6;
const LANDING_CAP_MAX_MS = 120_000;
const LANDING_POLL_MS = 50;

/**
 * Take the screen's reading of `message` now, before it is typed; the
 * returned wait resolves once the screen holds one more of it
 * ({@link typedMarks}), or after {@link typedLandingCapMs}. `screen` returns
 * `null` while it cannot be read; a wait without a reading lasts
 * {@link typedBlindWaitMs}.
 */
export function watchTypedLanding(
  screen: () => string | null,
  message: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = Date.now,
): () => Promise<void> {
  const before = screen();
  const baseline = before === null ? null : typedMarks(before, message);
  return async () => {
    const start = now();
    const cap = start + typedLandingCapMs(message);
    const blind = start + typedBlindWaitMs(message);
    for (;;) {
      const shown = screen();
      const t = now();
      if (shown !== null && baseline !== null) {
        if (typedMarks(shown, message) > baseline) return;
        if (t >= cap) return;
      } else if (t >= blind) {
        return;
      }
      await sleep(LANDING_POLL_MS);
    }
  };
}
