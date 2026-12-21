/**
 * Animate's poster picker for a video interstitial: scrub the clip to the frame
 * the PDF export and a video that cannot play stand in with, then press **Use
 * this frame**.
 *
 * The clip is loaded by the editor only for this (`DeckView` `pickClip`): a deck
 * with many clips must not hold them all in memory to be edited. Scrubbing
 * changes nothing in the deck; only the button does, and it is also the one
 * moment the still is written to the deck's folder (`deckAssets.posterTarget`),
 * so a plain load or edit never touches the disk.
 */

import { useEffect, useRef, useState } from "react";
import { useT } from "../../../lib/i18n";
import { drawVideoFrame } from "./gifPlayback";

export interface DeckVideoPosterProps {
  /** Blob URL once the editor has loaded the clip; undefined before. */
  url: string | undefined;
  /** The read failed. */
  failed: boolean;
  /** The poster as saved on the interstitial, ms. */
  posterMs: number;
  /** Ask the editor to load the clip. */
  onLoad: () => void;
  /** The author chose this frame: its time (ms) and PNG (null when the webview
   *  drew nothing: the time is still kept). */
  onPick: (ms: number, png: Uint8Array | null) => void;
  /** The element could not play the file. */
  onBroken: () => void;
}

export function DeckVideoPoster({ url, failed, posterMs, onLoad, onPick, onBroken }: DeckVideoPosterProps) {
  const t = useT();
  const ref = useRef<HTMLVideoElement | null>(null);
  const [duration, setDuration] = useState(0);
  const [at, setAt] = useState(posterMs / 1000);

  // A new file starts from its own poster.
  useEffect(() => {
    setAt(posterMs / 1000);
    // Only when the clip (re)loads, not on every pick: the pick sets `at` itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  if (!url) {
    return (
      <div className="deck-field-row">
        <button
          className="deck-inspector-btn"
          onClick={onLoad}
          title={t("deckAnimate.posterPickTitle")}
          disabled={failed}
        >
          {t("deckAnimate.posterPickBtn")}
        </button>
        <span className="deck-animate-poster-at">{t("deckAnimate.posterAt", { s: (posterMs / 1000).toFixed(1) })}</span>
      </div>
    );
  }

  const seek = (s: number) => {
    setAt(s);
    if (ref.current) ref.current.currentTime = s;
  };
  const use = async () => {
    const v = ref.current;
    if (!v) return;
    // Right after a scrub the element still shows the old frame: wait for
    // the seek, or the still saved under the new time is the previous one.
    if (v.seeking) await new Promise<void>((done) => v.addEventListener("seeked", () => done(), { once: true }));
    const png = await drawVideoFrame(v);
    onPick(Math.round(v.currentTime * 1000), png);
  };

  return (
    <div className="deck-animate-poster">
      <video
        ref={ref}
        className="deck-animate-poster-video"
        src={url}
        muted
        playsInline
        preload="auto"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(Number.isFinite(v.duration) ? v.duration : 0);
          v.currentTime = Math.min(posterMs / 1000, Math.max(0, v.duration - 0.05));
        }}
        onError={onBroken}
      />
      <input
        type="range"
        min={0}
        max={duration || 0}
        step={0.1}
        value={Math.min(at, duration || 0)}
        disabled={duration <= 0}
        aria-label={t("deckAnimate.posterScrub")}
        onChange={(e) => seek(Number(e.target.value))}
      />
      <div className="deck-field-row">
        <button className="deck-inspector-btn" onClick={() => void use()} disabled={duration <= 0}>
          {t("deckAnimate.posterUseBtn")}
        </button>
        <span className="deck-animate-poster-at">
          {t("deckAnimate.posterScrubAt", { s: at.toFixed(1), total: duration.toFixed(1) })}
        </span>
      </div>
    </div>
  );
}
