// The phone Chat's resume sheet (`screens/ResumeSheet`): which `/resume` it
// is open for, and what a resume does to the Chat. Its setters and refs are
// the screen's, stable across renders.
import { useEffect, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { type SessionTranscript, type TabRow } from "../../api";
import { type TranslationKey } from "../../../../src/lib/i18n";
import { type ClearMark } from "../../terminal/clearedSession";
import { readHeld } from "../../terminal/heldPrompts";
import { type PendingPrompt } from "../../terminal/pendingPrompts";
import { TRANSCRIPT_STEP, UNDO_RELOADS } from "./terminalShared";

/** A composer `/resume` the sheet is open for: its words, and the line as typed. */
export interface ResumeAsk { query: string; line: string }

export function useResumeSheet({
  tab, setTranscript, setTranscriptLimit, setTranscriptReload, transcriptVersion, holdStaleTranscript,
  setPending, setClearedAt, setUndoable, setUndoNote, commandSentAt,
}: {
  tab: TabRow;
  setTranscript: Dispatch<SetStateAction<SessionTranscript | null>>;
  setTranscriptLimit: Dispatch<SetStateAction<number>>;
  setTranscriptReload: Dispatch<SetStateAction<number>>;
  transcriptVersion: MutableRefObject<string | undefined>;
  holdStaleTranscript: () => void;
  setPending: Dispatch<SetStateAction<PendingPrompt[]>>;
  setClearedAt: Dispatch<SetStateAction<ClearMark | null>>;
  setUndoable: Dispatch<SetStateAction<boolean>>;
  setUndoNote: Dispatch<SetStateAction<TranslationKey | "">>;
  commandSentAt: MutableRefObject<number>;
}) {
  const [resumeAsk, setResumeAsk] = useState<ResumeAsk | null>(null);
  useEffect(() => setResumeAsk(null), [tab.id]);
  /** The tab went onto another chat: nothing of the one it left stays — its
   * turns, the bubbles still waiting in it, a Clear's mark and its Undo — and
   * the Chat reads the resumed one at once and again while a relaunched CLI
   * comes up (reads still answering the old chat are held back). */
  const chatResumed = () => {
    holdStaleTranscript();
    // What the desktop holds for the tab is still the reader's (it goes into
    // the resumed chat); the rest waited in the old one.
    setPending(readHeld(tab.id));
    setClearedAt(null);
    setUndoable(false);
    setUndoNote("");
    setTranscript(null);
    setTranscriptLimit(TRANSCRIPT_STEP);
    // The desktop typed the resume, or relaunched the CLI: the next message
    // waits for the screen to settle, as after any command.
    commandSentAt.current = Date.now();
    for (const delay of [0, ...UNDO_RELOADS]) {
      window.setTimeout(() => {
        transcriptVersion.current = undefined;
        setTranscriptReload((count) => count + 1);
      }, delay);
    }
  };
  return { resumeAsk, openResumeSheet: setResumeAsk, closeResumeSheet: () => setResumeAsk(null), chatResumed };
}
