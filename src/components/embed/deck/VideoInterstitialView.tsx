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
 *
 * The speaker's live controls (`control`: pause, speed, jumps) act on the
 * playing element without restarting it; a paused clip never ends its stop.
 */

import { useEffect, useRef, useState } from "react";
import { type Interstitial, clipPasses, clipTextColor } from "../../../lib/viewers/deck/model";
import { basename } from "../../../lib/paths";
import { useT } from "../../../lib/i18n";
import { useVideoPosterStill } from "./deckAssets";
import { CLIP_PLAYING, type ClipControl, type ClipPosition } from "../../../lib/viewers/deck/clipControl";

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
  /** Whole seconds left of the clip (to its trim end, at its speed), when that changes. */
  onProgress?: (leftS: number) => void;
  /** The speaker's pause/speed/jump (`clipControl`). */
  control?: ClipControl;
  /** Every frame: where this copy is in the file. */
  onPosition?: (p: ClipPosition) => void;
  /** Called once the clip has its picture to show: its first frame, or the
   *  still or card of a clip that cannot play (`PresentedStop` fades it in then). */
  onReady?: () => void;
}

/** What the element's playing effect lets the control effects do. */
interface VideoHandle {
  seek: (ms: number) => void;
  setPaused: (paused: boolean) => void;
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
  control = CLIP_PLAYING,
  onPosition,
  onReady,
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
  const controlRef = useRef(control);
  controlRef.current = control;
  const positionRef = useRef(onPosition);
  positionRef.current = onPosition;
  const handleRef = useRef<VideoHandle | null>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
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
    let shown = false;
    let startAt = (clip.start ?? 0) / 1000;
    const endAt = clip.end != null ? clip.end / 1000 : null;

    const play = () => {
      v.muted = !soundRef.current;
      v.playbackRate = controlRef.current.rate;
      // A clip the speaker paused (also one that opened mid-pause) holds its frame.
      if (controlRef.current.paused) return;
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
    const fileEnd = () => endAt ?? (Number.isFinite(v.duration) ? v.duration : startAt);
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
      // The frame at the trim start is decoded (HAVE_CURRENT_DATA, no seek running).
      if (!shown && v.readyState >= 2 && !v.seeking) {
        shown = true;
        readyRef.current?.();
      }
      positionRef.current?.({
        posMs: v.currentTime * 1000,
        startMs: startAt * 1000,
        endMs: fileEnd() * 1000,
        ended: done,
      });
      // A clip that reached its end reports paused too, so `ended` is asked first.
      if (done || (v.paused && !v.ended)) return;
      if (progressRef.current) {
        const left = Math.max(0, Math.ceil((fileEnd() - v.currentTime) / (v.playbackRate || 1)));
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
    handleRef.current = {
      seek: (ms) => {
        if (v.readyState < 1) return;
        const to = Math.min(Math.max(ms / 1000, 0), Math.max(0, fileEnd() - 0.05));
        // Back to the start is a replay: the loop count starts over.
        if (to <= startAt + 0.001) seen = 0;
        done = false;
        v.currentTime = to;
        play();
      },
      setPaused: (paused) => {
        if (v.readyState < 1) return;
        if (paused) v.pause();
        else if (done) {
          seen = 0;
          done = false;
          begin();
        } else play();
      },
    };
    const timeout = window.setTimeout(() => setBroken(true), METADATA_TIMEOUT_MS);
    if (v.readyState >= 1) onMeta();
    else v.addEventListener("loadedmetadata", onMeta, { once: true });
    return () => {
      handleRef.current = null;
      window.clearTimeout(timeout);
      cancelAnimationFrame(raf);
      v.removeEventListener("loadedmetadata", onMeta);
      v.pause();
    };
  }, [url, clip.start, clip.end, loops, endsItself]);

  // The speaker's controls, on the element as it plays.
  // Only a change acts: the playing effect already honours the pause it opens
  // with, and a second play() on mount races its refused-sound fallback.
  const pausedRef = useRef(control.paused);
  useEffect(() => {
    if (pausedRef.current === control.paused) return;
    pausedRef.current = control.paused;
    handleRef.current?.setPaused(control.paused);
  }, [control.paused]);
  useEffect(() => {
    if (ref.current) ref.current.playbackRate = control.rate;
  }, [control.rate]);
  // Each jump once, by its counter: the position rides along in the ref.
  const seekN = control.seek?.n;
  useEffect(() => {
    const seek = controlRef.current.seek;
    if (seekN != null && seek) handleRef.current?.seek(seek.ms);
  }, [seekN]);

  // The talk never stops on a clip that cannot play.
  useEffect(() => {
    if (!cannotPlay || !drivesAdvance || clip.advance.on === "manual") return;
    const id = window.setTimeout(() => endedRef.current(), VIDEO_FAIL_ADVANCE_MS);
    return () => window.clearTimeout(id);
  }, [cannotPlay, drivesAdvance, clip.advance.on]);

  // The still or card of a clip that cannot play is its picture.
  useEffect(() => {
    if (cannotPlay) readyRef.current?.();
  }, [cannotPlay]);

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
