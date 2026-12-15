/**
 * How a `?present=` window gets what to show: it announces itself on
 * `readyEvent` and the window that opened it answers on `seedEvent` (namespaced
 * by this window's label). Shared by the deck's audience window and the PDF
 * present window.
 *
 * It asks, and keeps asking until answered: this window and the opener's
 * listener race on open, and a dropped first request would leave a black
 * projector with nothing to press. After `NO_ANSWER_MS` without a seed it
 * reports `unanswered` so the window can say so (the opener may be gone, e.g.
 * its tab closed or its renderer crashed) and name the way out. It keeps asking
 * after that: an opener that comes back still finds it.
 */

import { useEffect, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../../hooks/useTauriListener";

/** How often to re-announce readiness until a seed lands. */
export const READY_RETRY_MS = 400;

/** How long an unanswered window waits before saying nobody answered. A live
 *  opener answers within one retry or two. */
export const NO_ANSWER_MS = 8000;

export interface SeedRequest<T> {
  label: string;
  seedEvent: string;
  readyEvent: string;
  /** Every seed, the first and any re-seed. Need not be stable. */
  onSeed: (seed: T) => void;
  /** A seed this window already holds (the PDF window reopened from the
   *  curtain): applied at mount, and then nothing is asked. Read once. */
  heldSeed?: () => T | null;
}

export function useSeedRequest<T>({
  label,
  seedEvent,
  readyEvent,
  onSeed,
  heldSeed,
}: SeedRequest<T>): { unanswered: boolean } {
  const onSeedRef = useRef(onSeed);
  onSeedRef.current = onSeed;
  const heldSeedRef = useRef(heldSeed);
  const [unanswered, setUnanswered] = useState(false);

  useEffect(() => {
    let seeded = false;
    const apply = (seed: T) => {
      seeded = true;
      setUnanswered(false);
      onSeedRef.current(seed);
    };
    const unlisten = subscribeTauri(() => listen<T>(seedEvent, (e) => apply(e.payload)));

    const held = heldSeedRef.current?.();
    if (held) apply(held);

    const ask = () => {
      if (!seeded) void emit(readyEvent, { label }).catch(() => {});
    };
    ask();
    const retry = setInterval(ask, READY_RETRY_MS);
    const patience = setTimeout(() => {
      if (!seeded) setUnanswered(true);
    }, NO_ANSWER_MS);

    return () => {
      clearInterval(retry);
      clearTimeout(patience);
      unlisten();
    };
  }, [label, seedEvent, readyEvent]);

  return { unanswered };
}
