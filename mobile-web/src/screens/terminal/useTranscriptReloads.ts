// The session read afresh while an agent the phone restarted comes back up:
// after a resume, a model switch, a move to a worktree or another machine.
import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { UNDO_RELOADS } from "./terminalShared";

/** Reads the session at once and at UNDO_RELOADS, whole (no version). The
 * reads belong to the tab the restart was asked in: they end when the screen
 * closes or shows another tab, a new run replaces the last one's, and an
 * answer that comes after the tab was left starts none. */
export function useTranscriptReloads(
  tabId: string,
  transcriptVersion: MutableRefObject<string | undefined>,
  setTranscriptReload: Dispatch<SetStateAction<number>>,
): () => void {
  const timers = useRef<number[]>([]);
  /** The tab on screen; null once the screen is closed. */
  const shown = useRef<string | null>(null);
  const clear = () => {
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
  };
  useEffect(() => {
    shown.current = tabId;
    return () => {
      shown.current = null;
      clear();
    };
  }, [tabId]);
  return () => {
    if (shown.current !== tabId) return;
    clear();
    timers.current = [0, ...UNDO_RELOADS].map((delay) => window.setTimeout(() => {
      transcriptVersion.current = undefined;
      setTranscriptReload((count) => count + 1);
    }, delay));
  };
}
