/**
 * The talks a deck presenter runs on the desktop, polled for the phone's
 * clicker (`docs/phone_deck_plan.md` decision 9). One hook for the project
 * screen's card (the screen's own cadence), the clicker (1 s while open) and
 * a deck viewer's head (`useDeckPresenting`): `useVisiblePoll`, so a hidden
 * page asks nothing.
 */
import { useCallback, useRef, useState } from "react";
import { ApiError, listPresenting, type PresentingTalk } from "../../api";
import { useVisiblePoll } from "../../visiblePoll";

/** The answers that mean "no clicker here for good": a project the phone may not
 *  list files of. Polling stops; any other error is a blip and the next tick asks. */
const TERMINAL = new Set(["project_not_found", "files_off", "files_unavailable"]);

export interface Presenting {
  /** The last answer's talks; `null` before the first one arrives. */
  talks: PresentingTalk[] | null;
  /** When that answer arrived (`Date.now()`), so a clock can run on from it. */
  receivedAt: number;
  /** `false`: the sidecar says no desktop window is open. */
  desktopAvailable: boolean;
  /** The last poll failed (the screen keeps what it had). */
  failed: boolean;
  /** Ask again now, after a press. */
  reload: () => void;
}

export function usePresenting(projectId: string, intervalMs: number, enabled = true, deckToken?: string): Presenting {
  const [state, setState] = useState<Omit<Presenting, "reload">>({ talks: null, receivedAt: 0, desktopAvailable: true, failed: false });
  const dead = useRef<string | null>(null);
  const run = useCallback((signal: AbortSignal) => {
    if (dead.current === projectId) return undefined;
    return listPresenting(projectId, signal, deckToken).then((answer) => {
      if (signal.aborted) return;
      setState({ talks: answer.talks, receivedAt: Date.now(), desktopAvailable: answer.desktop_available !== false, failed: false });
    }, (error: unknown) => {
      if (signal.aborted) return;
      if (error instanceof ApiError && TERMINAL.has(error.code)) {
        dead.current = projectId;
        setState({ talks: [], receivedAt: Date.now(), desktopAvailable: true, failed: false });
        return;
      }
      setState((prev) => (prev.failed ? prev : { ...prev, failed: true }));
    });
  }, [projectId, deckToken]);
  const now = useVisiblePoll(run, intervalMs, { enabled }, [projectId, deckToken]);
  return { ...state, reload: now };
}

/** The talk of this project showing the open deck, polled at the project
 *  screen's cadence: what a deck viewer's head needs to offer its Clicker.
 *  `deckToken` (the deck's files token) has the sidecar answer only that very
 *  file's talks; `deckName`, the leaf the presenter publishes, is checked too. */
export function useDeckPresenting(projectId: string, deckName: string, deckToken?: string, intervalMs = 5_000): PresentingTalk | null {
  const { talks } = usePresenting(projectId, intervalMs, true, deckToken);
  return talks?.find((talk) => talk.name === deckName) ?? null;
}
