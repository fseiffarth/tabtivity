/**
 * The speaker's clocks: the talk timer with its controls, and the wall clock.
 *
 * Each ticks in its own leaf, so the once-a-second re-render stays in these few
 * spans instead of re-rendering the whole presenter, slide included.
 */

import { useCallback, useEffect, useState } from "react";
import { useT } from "../../../../lib/i18n";
import { useUse24h } from "../../../../lib/timeFormat";
import {
  type TalkClock,
  clockElapsed,
  clockTone,
  formatClock,
  resetClock,
  startClock,
  toggleClock,
} from "../../../../lib/viewers/talkClock";
import { PauseIcon, PlayIcon, RefreshIcon, TextSizeIcon, TimerIcon } from "../../../common/icons/Icon";

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  return now;
}

/** In the app's clock (`lib/timeFormat`), not the locale's: the presenter is
 *  glanced at, and a format unlike every other clock in the app is one more
 *  thing to parse mid-sentence. */
function useWallTime(): (ms: number) => string {
  const use24h = useUse24h();
  return useCallback(
    (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: !use24h }),
    [use24h],
  );
}

/** The talk clock, running from mount. */
export function usePresenterClock() {
  const [clock, setClock] = useState<TalkClock>(() => startClock(Date.now()));
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const toggle = useCallback(() => setClock((c) => toggleClock(c, Date.now())), []);
  const reset = useCallback(() => {
    setClock((c) => resetClock(c, Date.now()));
    setStartedAt(Date.now());
  }, []);
  return { clock, startedAt, toggle, reset };
}

export interface TalkTimerProps {
  clock: TalkClock;
  startedAt: number;
  /** Target length in minutes; 0 = none. */
  target: number;
  onToggle: () => void;
  onReset: () => void;
  onTarget: () => void;
  onNotesSize: () => void;
}

/** The elapsed clock and its buttons. It has to be controllable: it once ran
 *  from mount with no pause or reset, so a laptop suspend added the sleep and a
 *  restarted rehearsal meant restarting the presenter (TODO V #126). */
export function TalkTimer({ clock, startedAt, target, onToggle, onReset, onTarget, onNotesSize }: TalkTimerProps) {
  const t = useT();
  const now = useNow();
  const wallTime = useWallTime();
  const paused = clock.since === null;
  const elapsed = clockElapsed(clock, now);
  const time = wallTime(startedAt);
  const pauseLabel = paused ? t("deckPresenter.resumeTimerTitle") : t("deckPresenter.pauseTimerTitle");
  return (
    <>
      <span
        className={`deck-presenter-timer is-${clockTone(elapsed, target, paused)}`}
        title={
          target > 0 ? t("deckPresenter.targetStartedTitle", { target, time }) : t("deckPresenter.startedAtTitle", { time })
        }
      >
        {formatClock(elapsed)}
      </span>
      {/* No focus on click: Space and Enter are talk keys (see `PresenterBar`). */}
      <span className="deck-presenter-timer-btns" onMouseDown={(e) => e.preventDefault()}>
        <button onClick={onToggle} title={pauseLabel} aria-label={pauseLabel}>
          {paused ? <PlayIcon /> : <PauseIcon />}
        </button>
        <button onClick={onReset} title={t("deckPresenter.resetTimerTitle")} aria-label={t("deckPresenter.resetTimerTitle")}>
          <RefreshIcon />
        </button>
        <button onClick={onTarget} title={t("deckPresenter.targetDurationTitle")} aria-label={t("deckPresenter.targetAria")}>
          {target > 0 ? t("deckPresenter.targetMinutes", { n: target }) : <TimerIcon />}
        </button>
        <button
          onClick={onNotesSize}
          title={t("deckPresenter.notesTextSizeTitle")}
          aria-label={t("deckPresenter.notesTextSizeTitle")}
        >
          <TextSizeIcon />
        </button>
      </span>
    </>
  );
}

export function WallClock() {
  const now = useNow();
  const wallTime = useWallTime();
  return <span className="deck-presenter-wall">{wallTime(now)}</span>;
}
