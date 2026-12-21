/**
 * The talk timer's live state for a presenter surface: the stopwatch
 * (`lib/viewers/talkClock`), the target length, the time on the current
 * sheet, and the one-second tick that re-renders them.
 *
 * - The clock starts once, the first time `started` is true (the PDF window:
 *   the first painted sheet; a slow file open is not part of the talk).
 * - Time on the sheet restarts whenever `sheet` changes.
 * - The tick runs only while `ticking` (something on screen shows the time): a
 *   bare projector has nothing to re-render. The clock itself is timestamps,
 *   so it keeps counting while nothing ticks.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { type TalkClock, nextTarget, resetClock, startClock, toggleClock } from "../../../lib/viewers/talkClock";

export interface TalkTimer {
  clock: TalkClock;
  /** Target talk length in minutes; 0 = none. */
  target: number;
  /** Epoch ms of the last tick. */
  now: number;
  /** When the current sheet was turned to (epoch ms). */
  sheetSince: number;
  toggle: () => void;
  reset: () => void;
  cycleTarget: () => void;
}

export function useTalkTimer({
  started,
  sheet,
  ticking,
}: {
  started: boolean;
  sheet: number;
  ticking: boolean;
}): TalkTimer {
  const [clock, setClock] = useState<TalkClock>(() => ({ banked: 0, since: null }));
  const [target, setTarget] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [sheetSince, setSheetSince] = useState(() => Date.now());

  const startedRef = useRef(false);
  useEffect(() => {
    if (!started || startedRef.current) return;
    startedRef.current = true;
    setClock(startClock(Date.now()));
  }, [started]);

  useEffect(() => {
    setSheetSince(Date.now());
  }, [sheet]);

  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [ticking]);

  const toggle = useCallback(() => setClock((c) => toggleClock(c, Date.now())), []);
  const reset = useCallback(() => {
    setClock((c) => resetClock(c, Date.now()));
    setNow(Date.now());
  }, []);
  const cycleTarget = useCallback(() => setTarget(nextTarget), []);

  return { clock, target, now, sheetSince, toggle, reset, cycleTarget };
}
