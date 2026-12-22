/**
 * The editor's half of the speaker window (`DeckSpeakerApp`): Present opens
 * the talk in an OS window of its own, beside the editor, so the project stays
 * usable while it runs. This hook opens that window, answers its seed request,
 * re-seeds it whenever the deck changes (an edit made here reaches the running
 * talk, and through it the audience window), and hears when it closes.
 *
 * The speaker window owns the talk once seeded; nothing here tracks the stop.
 * Unmounting does not close it: a talk survives its tab being hidden, slept or
 * closed — it only stops receiving edits.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../../../hooks/useTauriListener";
import type { Deck } from "../../../../lib/viewers/deck/model";
import {
  type PresentReady,
  type PresentSeed,
  PRESENT_CLOSED,
  PRESENT_READY,
  presentSeedEvent,
  speakerLabel,
} from "../../../../lib/viewers/deck/present";
import { serializeDeck } from "../../../../lib/viewers/deck/sidecar";

const RESEED_MS = 300;

export interface SpeakerWindow {
  /** The open speaker window's label, or null. */
  speaker: string | null;
  /** Open (or focus) the speaker window starting at stop `startAt`. False when
   *  no window could open (a browser client): present in the tab instead. */
  open: (startAt: number) => Promise<boolean>;
}

export function useSpeakerWindow(deck: Deck | null, path: string, scope: string | null): SpeakerWindow {
  const [speaker, setSpeaker] = useState<string | null>(null);
  const label = useMemo(() => speakerLabel(path), [path]);
  const startRef = useRef(0);

  const open = useCallback(
    async (startAt: number) => {
      startRef.current = startAt;
      try {
        await invoke("open_presenter_window", { label });
      } catch {
        return false;
      }
      setSpeaker(label);
      return true;
    },
    [label],
  );

  const seed = useCallback(() => {
    if (!speaker || !deck) return;
    const payload: PresentSeed = {
      path,
      scope,
      // The sidecar text: the one shape both windows agree on, and this window
      // may hold edits the autosave has not written yet.
      deck: serializeDeck(deck),
      // Read by the speaker window from its first seed only.
      index: startRef.current,
      blank: null,
    };
    void emit(presentSeedEvent(speaker), payload);
  }, [speaker, deck, path, scope]);

  // Seed when the window asks (it asks until answered), and on every edit.
  useEffect(() => {
    if (!speaker) return;
    return subscribeTauri(() =>
      listen<PresentReady>(PRESENT_READY, (e) => {
        if (e.payload.label === speaker) seed();
      }),
    );
  }, [speaker, seed]);

  // An edit re-seeds after a short pause: a drag changes the deck every frame,
  // and each seed is the whole sidecar, parsed again over there.
  useEffect(() => {
    const timer = setTimeout(seed, RESEED_MS);
    return () => clearTimeout(timer);
  }, [seed]);

  useEffect(() => {
    if (!speaker) return;
    return subscribeTauri(() =>
      listen<{ label: string }>(PRESENT_CLOSED, (e) => {
        if (e.payload.label === speaker) setSpeaker(null);
      }),
    );
  }, [speaker]);

  return { speaker, open };
}
