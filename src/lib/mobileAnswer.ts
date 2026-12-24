/**
 * The desktop's half of answering from the phone's Inbox: the question beside
 * an asking tab's activity row, and the keys for the option the phone picked.
 * The phone never sends keys. Both read the live pane at the moment they run;
 * an answer goes in only while the question is the one the phone was shown,
 * and its Enter only once the highlight stands on the picked row.
 */

import { invoke } from "@tauri-apps/api/core";
import type { SessionTranscript } from "../../mobile-web/src/api";
import { answerRowKeys } from "../../mobile-web/src/terminal/selectPrompt";
import { typePaneKeys } from "./agents/paneKeys";
import { readInboxQuestion, type InboxQuestion, type InboxReading } from "./agents/inboxQuestion";

export interface MobileTabQuestion extends InboxQuestion { signature: string }

/** Why the phone may not act on the tab by now, in the sidecar's words. */
export type AnswerRefusal = "project_ineligible" | "tab_not_found" | "ai_off" | "authentication_required";

/** One agent tab as the phone reaches it. */
export interface AnswerTarget {
  ptyId: string;
  tmuxSession: string;
  agentLabel: string;
  /** Whether its lamp says it is asking. */
  asking: () => boolean;
  transcript: () => Promise<SessionTranscript | null>;
  /** The switches as they stand this instant; asked right before every key. */
  closed: () => AnswerRefusal | null;
  /** `closed`, and whether the phone that tapped is still paired. */
  access: () => Promise<AnswerRefusal | null>;
}

/** Questions read per activity poll, and how long one read may take: the
 * poll's own answer must not wait for them. */
const MAX_QUESTIONS = 8;
const READ_TIMEOUT_MS = 1_500;
/** How long the highlight may take to be drawn on the picked row. */
const HIGHLIGHT_TRIES = 12;
const HIGHLIGHT_WAIT_MS = 120;

/** The question each tab was last answered on: a second tap, or a second
 * phone, finds it spent while the dialog is still being taken down. */
const answered = new Map<string, string>();

export function _clearMobileAnswersForTest(): void {
  answered.clear();
}

async function signatureOf(ptyId: string, reading: InboxReading): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ptyId}\n${reading.identity}`));
  return Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function read(target: AnswerTarget, transcript?: SessionTranscript | null): Promise<{ reading: InboxReading; signature: string } | null> {
  if (!target.asking()) return null;
  const stored = transcript === undefined ? await target.transcript().catch(() => null) : transcript;
  // The screen is read last, so it is the newest thing the reading rests on.
  const screen = await invoke<string | null>("local_tmux_screen", { session: target.tmuxSession }).catch(() => null);
  const reading = screen ? readInboxQuestion(screen, target.agentLabel, stored) : null;
  return reading ? { reading, signature: await signatureOf(target.ptyId, reading) } : null;
}

async function questionOf(target: AnswerTarget): Promise<MobileTabQuestion | undefined> {
  const found = await read(target);
  if (!found || answered.get(target.ptyId) === found.signature) return undefined;
  return { ...found.reading.question, signature: found.signature };
}

/** What the asking tabs of `rows` ask, where it can be read. */
export async function tabQuestions(
  rows: readonly { tmux_session: string; status: string }[],
  target: (tmuxSession: string) => AnswerTarget | undefined,
): Promise<(MobileTabQuestion & { tmux_session: string })[]> {
  const asking = rows.flatMap((row) => (row.status === "question" ? target(row.tmux_session) ?? [] : [])).slice(0, MAX_QUESTIONS);
  const read = await Promise.all(asking.map(async (found) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const question = await Promise.race([
      questionOf(found).catch(() => undefined),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), READ_TIMEOUT_MS); }),
    ]);
    clearTimeout(timer);
    // Switched off while the pane was read: its words stay here.
    return question && !found.closed() ? [{ tmux_session: found.tmuxSession, ...question }] : [];
  }));
  return read.flat();
}

export type AnswerOutcome = "answered" | "question_changed" | AnswerRefusal;

/** Types `keys` unless the phone's access ended meanwhile: asked for again
 * after whatever was awaited, and once more as each key goes out. */
async function press(target: AnswerTarget, keys: string[]): Promise<AnswerRefusal | null> {
  let refusal = await target.access();
  if (refusal) return refusal;
  try {
    await typePaneKeys(target.ptyId, keys, undefined, () => !(refusal = target.closed()), "phone");
  } catch (error) {
    if (!refusal) throw error;
  }
  return refusal;
}

/**
 * Answers `target`'s question with its `option`th button, when the pane still
 * shows the question `signature` names. Runs one at a time (the bridge's
 * `answers` queue), so two taps cannot both pass the check.
 */
export async function answerTabQuestion(target: AnswerTarget, signature: string, option: number): Promise<AnswerOutcome> {
  const closed = target.closed();
  if (closed) return closed;
  if (answered.get(target.ptyId) === signature) return "question_changed";
  const transcript = await target.transcript().catch(() => null);
  const found = await read(target, transcript);
  if (!found || found.signature !== signature) return "question_changed";
  const pick = found.reading.picks[option];
  if (!pick || !Number.isInteger(option)) return "question_changed";
  answered.set(target.ptyId, signature);
  // Nothing was submitted: the question may be answered again.
  const give = (outcome: AnswerOutcome) => {
    answered.delete(target.ptyId);
    return outcome;
  };
  const keys = answerRowKeys(found.reading.prompt, pick);
  const moves = keys.slice(0, -1);
  if (moves.length > 0) {
    const refusal = await press(target, moves);
    if (refusal) return give(refusal);
  }
  // Enter only onto the picked row of the same question: the desktop user, or
  // the session, may have moved since.
  for (let attempt = 0; attempt < HIGHLIGHT_TRIES; attempt += 1) {
    if (attempt > 0 || moves.length > 0) await new Promise((resolve) => setTimeout(resolve, HIGHLIGHT_WAIT_MS));
    const now = await read(target, transcript);
    if (now?.signature === signature && !now.reading.prompt.stash && now.reading.prompt.current === pick.index) {
      const refusal = await press(target, ["\r"]);
      return refusal ? give(refusal) : "answered";
    }
  }
  return give("question_changed");
}
