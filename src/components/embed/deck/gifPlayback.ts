/**
 * Playing a GIF interstitial — the clip that runs *between* two slides, which is
 * the only way a TeX-generated PDF can carry animation at all.
 *
 * It reuses the repo's existing pure decoder (`lib/viewers/gif.ts`), so it adds
 * no dependency and inherits that module's delay conventions.
 *
 * **Decoded as it plays, never up front.** Every decoded frame is a full-canvas
 * RGBA picture: a 1600×900 clip costs 5.76 MB a frame, and a talk's animations
 * run to hundreds of frames (a 90 s clip at 50 ms is 1800 of them, 10 GB). The
 * player used to decode every frame to an `ImageBitmap` under a 48 MB cap, which
 * kept the first eight frames of such a clip: it flashed by in under half a
 * second and the talk moved on. Now a clip in memory is its file's bytes plus a
 * summary (`scanGif`, no pixels), and `playGif` decodes one frame at a time into
 * one reused buffer, as the clock reaches it. GIF frames are deltas on the
 * previous one, so they must be decoded in order; a loop reopens the stream.
 *
 * **Delays are authored, played by convention.** `effectiveDelayMs` maps the
 * sub-20 ms delays real files contain onto the 100 ms browsers actually use.
 *
 * The playback clock is `GifView`'s accumulator: it banks elapsed wall-clock,
 * may advance several frames in one tick and clamps the backlog, so a presenter
 * window that was occluded does not spin through minutes of animation. When
 * decoding cannot keep up, a tick stops after `DECODE_SLICE_MS` and the clip
 * plays slower rather than dropping a frame or freezing the window.
 */

import { type GifFrame, type GifStream, effectiveDelayMs, openGif, scanGif } from "../../../lib/viewers/gif";

/** The largest single decoded picture a clip may have (4096×4096 RGBA). Only one
 *  is held at a time, plus the composite the decoder draws on. */
export const INTERSTITIAL_FRAME_LIMIT = 64 * 1024 * 1024;

/** The most elapsed time one tick may bank, so an occluded window catches up
 *  rather than replaying minutes of animation. */
const MAX_CARRY_MS = 2000;

/** The decoding one tick may do before it yields to the next frame. */
const DECODE_SLICE_MS = 12;

/** A clip ready to play: the file and what it holds, no decoded pixels. */
export interface DecodedGif {
  bytes: Uint8Array;
  width: number;
  height: number;
  /** Frames in one pass. */
  frames: number;
  /** One pass, at the delays it plays at. */
  durationMs: number;
  loopCount: number;
  /** The file broke off before its end; `frames` is what plays. */
  truncated: boolean;
}

function openClip(bytes: Uint8Array): GifStream {
  return openGif(bytes, { maxPixelBytes: INTERSTITIAL_FRAME_LIMIT, reuseFrame: true });
}

/**
 * Read `bytes` as a clip: count its frames and length, and decode the first
 * frame so a file that cannot play fails here, at load, not in front of the
 * room. Throws `GifDecodeError` for a file that is not a playable GIF.
 */
export async function decodeInterstitial(bytes: Uint8Array): Promise<DecodedGif> {
  const summary = scanGif(bytes);
  // Throws for a picture over the limit or a first frame that will not decode.
  if (!openClip(bytes).nextFrame() || summary.frames === 0) throw new Error("GIF has no frames");
  return { bytes, ...summary };
}

export interface PlayOptions {
  /** Letterbox (`contain`) or fill and crop (`cover`). */
  fit: "contain" | "cover";
  /** Colour behind a letterboxed clip. */
  background: string;
  /** How many passes to play before it stops on the last frame; `Infinity`
   *  loops until the stop function is called. */
  passes: number;
  /** Called after every complete pass with how many have played, looping or
   *  not: an "advance after N loops" clip counts them here. */
  onPassEnd?: (passes: number) => void;
  /** The speaker's live controls, read every tick (`GifLive`). */
  live?: GifLive;
  /** Every tick: how far into the pass the clip is (ms) and whether it has
   *  played its passes and holds the last frame. */
  onTick?: (posMs: number, ended: boolean) => void;
}

/**
 * Live controls of a playing clip, a mutable object the caller updates and
 * `playGif` reads each tick: pause, speed, and `restart`, a counter whose every
 * change plays the clip again from its first frame with its passes recounted.
 */
export interface GifLive {
  paused: boolean;
  rate: number;
  restart: number;
}

/**
 * Drive `gif` onto `canvas` until the returned function is called.
 *
 * Returns a stop function; it is safe to call more than once.
 */
export function playGif(
  canvas: HTMLCanvasElement,
  gif: DecodedGif,
  opts: PlayOptions,
): () => void {
  const ctx = canvas.getContext("2d");
  // The clip's own size: each decoded frame lands here, and is drawn scaled
  // onto the visible canvas (`putImageData` cannot scale).
  const frame = document.createElement("canvas");
  frame.width = gif.width;
  frame.height = gif.height;
  const fctx = frame.getContext("2d");
  if (!ctx || !fctx || gif.frames === 0) return () => {};

  let raf = 0;
  let stopped = false;
  let carry = 0;
  let last = 0;
  let ended = false;
  let passes = 0;
  let stream = openClip(gif.bytes);
  /** Wraps the stream's one buffer; a reopened stream has a new one. */
  let image: ImageData | null = null;
  /** How long the frame on screen stays. */
  let delay = 100;
  /** A frame was decoded that the visible canvas does not show yet. */
  let fresh = false;
  let drawnW = 0;
  let drawnH = 0;
  /** Time of this pass already shown, up to the frame on screen. */
  let shown = 0;
  /** The `live.restart` this player has acted on; the one it starts with is not a request. */
  let restarts = opts.live?.restart ?? 0;

  /** Decode the next frame of this pass; false once the pass is over. */
  const step = (): boolean => {
    let f: GifFrame | null;
    try {
      f = stream.nextFrame();
    } catch {
      f = null;
    }
    if (!f) return false;
    if (!image || image.data !== f.pixels) image = new ImageData(f.pixels, gif.width, gif.height);
    delay = effectiveDelayMs(f.delayMs);
    fresh = true;
    return true;
  };

  const paint = () => {
    const dpr = window.devicePixelRatio || 1;
    const cssW = canvas.clientWidth;
    const cssH = canvas.clientHeight;
    if (cssW <= 0 || cssH <= 0) return;
    const bw = Math.floor(cssW * dpr);
    const bh = Math.floor(cssH * dpr);
    if (!fresh && bw === drawnW && bh === drawnH) return;
    if (fresh && image) fctx.putImageData(image, 0, 0);
    fresh = false;
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    drawnW = bw;
    drawnH = bh;
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, bw, bh);
    const scale =
      opts.fit === "cover"
        ? Math.max(bw / gif.width, bh / gif.height)
        : Math.min(bw / gif.width, bh / gif.height);
    const w = gif.width * scale;
    const h = gif.height * scale;
    ctx.drawImage(frame, (bw - w) / 2, (bh - h) / 2, w, h);
  };

  const restart = () => {
    stream = openClip(gif.bytes);
    passes = 0;
    ended = false;
    carry = 0;
    shown = 0;
    if (!step()) ended = true;
  };

  const tick = (ts: number) => {
    if (stopped) return;
    if (last === 0) last = ts;
    const live = opts.live;
    if (live && live.restart !== restarts) {
      restarts = live.restart;
      restart();
    }
    if (!ended && !live?.paused) {
      carry = Math.min(carry + (ts - last) * (live?.rate ?? 1), MAX_CARRY_MS);
      const began = performance.now();
      while (carry >= delay) {
        carry -= delay;
        shown += delay;
        if (step()) {
          if (performance.now() - began > DECODE_SLICE_MS) {
            // Behind: show this frame and go on next tick, a little late.
            carry = Math.min(carry, delay);
            break;
          }
          continue;
        }
        // The last frame has had its time: one pass is over.
        passes += 1;
        opts.onPassEnd?.(passes);
        if (stopped) return;
        if (passes >= opts.passes) {
          ended = true;
          break;
        }
        stream = openClip(gif.bytes);
        shown = 0;
        if (!step()) {
          ended = true;
          break;
        }
      }
    }
    last = ts;
    paint();
    opts.onTick?.(Math.min(gif.durationMs, ended ? gif.durationMs : shown + carry), ended);
    raf = requestAnimationFrame(tick);
  };

  step();
  paint();
  raf = requestAnimationFrame(tick);

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
  };
}

/**
 * Encode one frame as PNG bytes — the poster the PDF export writes in place of
 * the animation, since a GIF cannot be a PDF page. Decodes up to that frame.
 *
 * Lives here rather than in `deck/export.ts` because it needs a canvas, and
 * keeping the exporter DOM-free is what makes it testable.
 */
export async function posterPng(gif: DecodedGif, frame: number): Promise<Uint8Array | null> {
  const want = Math.min(Math.max(frame, 0), gif.frames - 1);
  const stream = openClip(gif.bytes);
  let f: GifFrame | null = null;
  for (let i = 0; i <= want; i += 1) {
    const next = stream.nextFrame();
    if (!next) break;
    f = next;
  }
  if (!f) return null;
  const canvas = document.createElement("canvas");
  canvas.width = gif.width;
  canvas.height = gif.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.putImageData(new ImageData(f.pixels, gif.width, gif.height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return new Uint8Array(await blob.arrayBuffer());
}

/** The widest a saved video poster is drawn: a still for a rail, a handout page
 *  and a failure card, not a screenshot to project. */
export const VIDEO_POSTER_MAX_WIDTH = 1280;

/** Draw the frame `video` is showing as PNG bytes, or null when it has no
 *  picture (not decoded yet, or a tainted canvas). */
export async function drawVideoFrame(video: HTMLVideoElement): Promise<Uint8Array | null> {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return null;
  const scale = Math.min(1, VIDEO_POSTER_MAX_WIDTH / w);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

/**
 * The frame `ms` milliseconds into the video at `url`, as PNG bytes; null when
 * the webview cannot decode it or nothing arrives within `timeoutMs` (a clip
 * that cannot play must not hang the export). The element is never attached to
 * the page and is released before this returns.
 */
export function captureVideoFrame(url: string, ms: number, timeoutMs = 8000): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    v.playsInline = true;
    let settled = false;
    const finish = (png: Uint8Array | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      v.removeAttribute("src");
      v.load();
      resolve(png);
    };
    const grab = () => void drawVideoFrame(v).then(finish, () => finish(null));
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    v.addEventListener("error", () => finish(null), { once: true });
    v.addEventListener(
      "loadedmetadata",
      () => {
        if (!v.videoWidth) return finish(null);
        const at = Math.min(Math.max(0, ms / 1000), Math.max(0, (Number.isFinite(v.duration) ? v.duration : 0) - 0.05));
        if (at <= 0.001) {
          // Already there: a seek to 0 may not report back, the first frame will.
          if (v.readyState >= 2) grab();
          else v.addEventListener("loadeddata", grab, { once: true });
        } else {
          v.addEventListener("seeked", grab, { once: true });
          v.currentTime = at;
        }
      },
      { once: true },
    );
    v.src = url;
  });
}

/**
 * The still that stands for an interstitial where it cannot play (the rail, the
 * PDF export): a GIF's `poster` frame, or the video's frame at `poster` ms.
 */
export function posterOf(
  clip: { poster: number },
  from: { gif: DecodedGif } | { videoUrl: string },
): Promise<Uint8Array | null> {
  return "gif" in from ? posterPng(from.gif, clip.poster) : captureVideoFrame(from.videoUrl, clip.poster);
}
