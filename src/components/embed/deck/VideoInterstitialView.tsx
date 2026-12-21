/**
 * The video that plays between two slides: `InterstitialView`'s sibling for an
 * interstitial whose `src` is a video (`model.isVideoInterstitial`).
 *
 * The same rules as the GIF: loop count from `advance`, and **one owner** of the
 * advance — only the presenter window (`drivesAdvance`) steps the talk when the
 * clip ends; the audience window's copy loops on rather than freezing, since
 * the owner's advance is what ends the stop and may be a beat behind.
 *
 * A clip plays silent unless `sound` says otherwise (the clip's own flag, the
 * speaker's live toggle, and never the speaker window's copy while an audience
 * window plays it: `PresentedStop` works that out). A video that cannot play
 * (a codec the webview lacks, a read that failed) never stops the talk: the
 * room sees the author's saved poster still, or a plain card with the file's
 * name, and an `end`/`end-after` clip moves on by itself after 3 s.
 */

import { useEffect, useRef, useState } from "react";
import { type Interstitial, clipPasses, clipTextColor } from "../../../lib/viewers/deck/model";
import { basename } from "../../../lib/paths";
import { useT } from "../../../lib/i18n";
import { useVideoPosterStill } from "./deckAssets";

/** How long a clip that cannot play stays up before `end`/`end-after` moves on. */
export const VIDEO_FAIL_ADVANCE_MS = 3000;
/** A clip whose metadata has not arrived by now is not going to play. */
const METADATA_TIMEOUT_MS = 8000;

export interface VideoInterstitialViewProps {
  clip: Interstitial;
  /** Blob URL once loaded; undefined while it loads. */
  url: string | undefined;
  /** The read failed (`useDeckVideos`). */
  failed: boolean;
  /** The deck's sidecar path and file scope, to find the saved poster still. */
  deckPath: string;
  scope: string | null;
  /** Whether THIS window's copy plays its sound. */
  sound: boolean;
  /** True in the one window that steps the talk when the clip ends. */
  drivesAdvance?: boolean;
  onEnded: () => void;
  /** Whole seconds left of the clip (to its trim end), when that changes. */
  onProgress?: (leftS: number) => void;
}

export function VideoInterstitialView({
  clip,
  url,
  failed,
  deckPath,
  scope,
  sound,
  drivesAdvance = true,
  onEnded,
  onProgress,
}: VideoInterstitialViewProps) {
  const t = useT();
  const ref = useRef<HTMLVideoElement | null>(null);
  const [broken, setBroken] = useState(false);
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const drivesRef = useRef(drivesAdvance);
  drivesRef.current = drivesAdvance;
  const progressRef = useRef(onProgress);
  progressRef.current = onProgress;
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const cannotPlay = failed || broken;
  const loops = clipPasses(clip);
  // Only an `end`/`end-after` clip ends its stop; `manual` waits for the speaker.
  const endsItself = clip.advance.on !== "manual";

  // A replaced file is a new try.
  useEffect(() => setBroken(false), [url]);

  // Sound follows the toggle live, without restarting the clip.
  useEffect(() => {
    if (ref.current) ref.current.muted = !sound;
  }, [sound]);

  useEffect(() => {
    const v = ref.current;
    if (!v || !url) return;
    let seen = 0;
    let done = false;
    let raf = 0;
    let lastLeft = -1;
    let startAt = (clip.start ?? 0) / 1000;
    const endAt = clip.end != null ? clip.end / 1000 : null;

    const play = () => {
      v.muted = !soundRef.current;
      const p = v.play();
      p?.catch((e: unknown) => {
        const name = (e as { name?: string } | null)?.name;
        if (name === "AbortError") return;
        if (name === "NotAllowedError" && !v.muted) {
          // The webview refused sound it was not asked for by a gesture: the
          // picture still goes on, silent.
          v.muted = true;
          v.play()?.catch(() => setBroken(true));
          return;
        }
        setBroken(true);
      });
    };
    const begin = () => {
      v.currentTime = startAt;
      play();
    };
    const finishedPass = () => {
      seen += 1;
      // The mirroring copy of a clip that ends itself keeps looping; only the
      // owner ends the stop. A `manual` clip with `loop: false` holds its last
      // frame in both windows until the speaker advances.
      if (seen < loops || (endsItself && !drivesRef.current)) {
        begin();
        return;
      }
      done = true;
      v.pause();
      if (endsItself) endedRef.current();
    };
    const watch = () => {
      raf = requestAnimationFrame(watch);
      // A clip that reached its end reports paused too, so `ended` is asked first.
      if (done || (v.paused && !v.ended)) return;
      if (progressRef.current) {
        const total = endAt ?? (Number.isFinite(v.duration) ? v.duration : 0);
        const left = Math.max(0, Math.ceil(total - v.currentTime));
        if (left !== lastLeft) {
          lastLeft = left;
          progressRef.current(left);
        }
      }
      if (v.ended || (endAt != null && v.currentTime >= endAt)) finishedPass();
    };
    const onMeta = () => {
      window.clearTimeout(timeout);
      if (v.videoWidth === 0) {
        // Sound but no picture: no decoder for its video track here.
        setBroken(true);
        return;
      }
      // A trim that starts past the file's end would loop on the last frame
      // every frame: keep it inside.
      if (Number.isFinite(v.duration)) startAt = Math.min(startAt, Math.max(0, v.duration - 0.1));
      begin();
      raf = requestAnimationFrame(watch);
    };
    const timeout = window.setTimeout(() => setBroken(true), METADATA_TIMEOUT_MS);
    if (v.readyState >= 1) onMeta();
    else v.addEventListener("loadedmetadata", onMeta, { once: true });
    return () => {
      window.clearTimeout(timeout);
      cancelAnimationFrame(raf);
      v.removeEventListener("loadedmetadata", onMeta);
      v.pause();
    };
  }, [url, clip.start, clip.end, loops, endsItself]);

  // The talk never stops on a clip that cannot play.
  useEffect(() => {
    if (!cannotPlay || !drivesAdvance || clip.advance.on === "manual") return;
    const id = window.setTimeout(() => endedRef.current(), VIDEO_FAIL_ADVANCE_MS);
    return () => window.clearTimeout(id);
  }, [cannotPlay, drivesAdvance, clip.advance.on]);

  const still = useVideoPosterStill(deckPath, scope, cannotPlay ? clip : null);

  if (cannotPlay) {
    return (
      <div
        className="deck-presenter-fit deck-presenter-video-failed"
        style={{ background: clip.background, color: clipTextColor(clip.background) }}
      >
        {still ? (
          <img className="deck-presenter-video-poster" src={still} alt="" style={{ objectFit: clip.fit }} />
        ) : (
          <div className="deck-presenter-video-card">{basename(clip.src)}</div>
        )}
      </div>
    );
  }
  if (!url) {
    return (
      <div
        className="deck-presenter-fit deck-presenter-loading"
        style={{ background: clip.background, color: clipTextColor(clip.background) }}
      >
        {t("deckSlideView.loadingAnimation")}
      </div>
    );
  }
  return (
    <video
      key={url}
      ref={ref}
      className="deck-presenter-video"
      src={url}
      style={{ objectFit: clip.fit, background: clip.background }}
      muted
      playsInline
      preload="auto"
      onError={() => setBroken(true)}
    />
  );
}
