/**
 * The speaker's controls for the clip on screen (a GIF or a video between two
 * slides), in the notes column: where it is, play/pause, restart, 5 s jumps
 * (video), and its speed. Every button is also a key (K, R, J, L, [ and ]).
 *
 * The position is read off the speaker's own copy through a ref the clip writes
 * every frame, sampled here a few times a second: the presenter does not
 * re-render at the clip's frame rate.
 */

import { type MouseEvent, type MutableRefObject, useEffect, useState } from "react";
import { useT } from "../../../../lib/i18n";
import {
  type ClipControl,
  type ClipOp,
  type ClipPosition,
  CLIP_RATES,
  clipTime,
  rateLabel,
} from "../../../../lib/viewers/deck/clipControl";
import { MinusIcon, PauseIcon, PlayIcon, PlusIcon, RefreshIcon } from "../../../common/icons/Icon";
import { UntestedTag } from "../../../common/UntestedTag";

/** How often the strip samples the clip's position. */
const SAMPLE_MS = 250;

export interface PresenterClipControlsProps {
  control: ClipControl;
  /** The clip can jump anywhere (a video); a GIF only restarts. */
  video: boolean;
  /** The speaker's copy's position, written by the clip every frame. */
  position: MutableRefObject<ClipPosition | null>;
  onOp: (op: ClipOp) => void;
  /** Jump to `ms` in the file (video only). */
  onSeek: (ms: number) => void;
}

function usePosition(ref: MutableRefObject<ClipPosition | null>): ClipPosition | null {
  const [pos, setPos] = useState<ClipPosition | null>(ref.current);
  useEffect(() => {
    const id = window.setInterval(() => {
      const p = ref.current;
      setPos((was) =>
        was && p && Math.floor(was.posMs / SAMPLE_MS) === Math.floor(p.posMs / SAMPLE_MS) && was.ended === p.ended && was.endMs === p.endMs
          ? was
          : p && { ...p },
      );
    }, SAMPLE_MS);
    return () => window.clearInterval(id);
  }, [ref]);
  return pos;
}

export function PresenterClipControls({ control, video, position, onOp, onSeek }: PresenterClipControlsProps) {
  const t = useT();
  const pos = usePosition(position);
  const span = pos ? Math.max(0, pos.endMs - pos.startMs) : 0;
  const into = pos ? Math.min(span, Math.max(0, pos.posMs - pos.startMs)) : 0;
  const fraction = span > 0 ? into / span : 0;
  const playing = !control.paused && !pos?.ended;
  const playLabel = t(playing ? "deckPresenter.clipPauseTitle" : "deckPresenter.clipPlayTitle");

  const seekAt = (e: MouseEvent<HTMLDivElement>) => {
    if (!video || !pos || span <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const f = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeek(pos.startMs + f * span);
  };

  return (
    // No focus on click: Space and Enter are talk keys (see `PresenterBar`).
    <div className="deck-clip-controls" onMouseDown={(e) => e.preventDefault()}>
      <div
        className={`deck-clip-track${video ? " is-seekable" : ""}`}
        onClick={seekAt}
        title={video ? t("deckPresenter.clipSeekTitle") : undefined}
        role="progressbar"
        aria-label={t("deckPresenter.clipProgressAria")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(fraction * 100)}
      >
        <div className="deck-clip-fill" style={{ width: `${fraction * 100}%` }} />
      </div>
      <div className="deck-clip-row">
        <button onClick={() => onOp("restart")} title={t("deckPresenter.clipRestartTitle")} aria-label={t("deckPresenter.clipRestartTitle")}>
          <RefreshIcon />
        </button>
        {video && (
          <button onClick={() => onOp("back")} title={t("deckPresenter.clipBackTitle")} aria-label={t("deckPresenter.clipBackTitle")}>
            {t("deckPresenter.clipBack")}
          </button>
        )}
        <button className={playing ? "" : "active"} onClick={() => onOp("toggle")} title={playLabel} aria-label={playLabel}>
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        {video && (
          <button onClick={() => onOp("forward")} title={t("deckPresenter.clipForwardTitle")} aria-label={t("deckPresenter.clipForwardTitle")}>
            {t("deckPresenter.clipForward")}
          </button>
        )}
        <span className="deck-clip-time">{pos ? `${clipTime(into)} / ${clipTime(span)}` : "–:–– / –:––"}</span>
        <span className="deck-clip-speed">
          <button
            onClick={() => onOp("slower")}
            disabled={control.rate <= CLIP_RATES[0]}
            title={t("deckPresenter.clipSlowerTitle")}
            aria-label={t("deckPresenter.clipSlowerTitle")}
          >
            <MinusIcon />
          </button>
          <span className={`deck-clip-rate${control.rate !== 1 ? " is-changed" : ""}`} title={t("deckPresenter.clipSpeedTitle")}>
            {rateLabel(control.rate)}
          </span>
          <button
            onClick={() => onOp("faster")}
            disabled={control.rate >= CLIP_RATES[CLIP_RATES.length - 1]}
            title={t("deckPresenter.clipFasterTitle")}
            aria-label={t("deckPresenter.clipFasterTitle")}
          >
            <PlusIcon />
          </button>
        </span>
        <UntestedTag id="deckPresenter.clipControls" />
      </div>
    </div>
  );
}
