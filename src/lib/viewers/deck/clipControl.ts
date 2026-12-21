/**
 * The speaker's live playback controls for the clip on screen (a GIF or a
 * video between two slides): pause, speed, restart and, for a video, a jump.
 *
 * Pure data, owned by the presenter window and mirrored to the audience window
 * on the state message (`PresentState.clip`), so both copies of the clip are
 * told the same thing. Each window plays its own copy on its own clock, so a
 * jump is sent as a position (`seek.ms`, read off the speaker's copy) with a
 * counter (`seek.n`): each window applies a jump once, and both land on the
 * same frame. Pausing a video sends the speaker's position too, so the two
 * copies freeze together. None of it is written to the deck; leaving the stop
 * forgets it.
 */

export interface ClipControl {
  /** Held on its frame; a paused clip that ends itself does not advance. */
  paused: boolean;
  /** Playback speed, 1 = as authored (`CLIP_RATES`). */
  rate: number;
  /** The last jump: `n` counts them so each window applies one once; `ms` is
   *  the position in the file (video) or 0 = from the start (GIF). */
  seek: { n: number; ms: number } | null;
}

export const CLIP_PLAYING: ClipControl = { paused: false, rate: 1, seek: null };

/** The speeds the speaker steps through. */
export const CLIP_RATES: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/** How far one jump moves a video. */
export const CLIP_JUMP_MS = 5000;

/** What the speaker asked of the clip (a key, a button). */
export type ClipOp = "toggle" | "restart" | "back" | "forward" | "slower" | "faster";

/** Where the speaker's copy of the clip is, as its view reports it. */
export interface ClipPosition {
  /** Position in the file (video) or in the pass (GIF), ms. */
  posMs: number;
  /** The clip's first and last ms: a video's trim (or 0 and its length), a
   *  GIF's pass. */
  startMs: number;
  endMs: number;
  /** It played to its end and holds the last frame. */
  ended: boolean;
}

function clamp(ms: number, pos: ClipPosition): number {
  return Math.min(Math.max(ms, pos.startMs), Math.max(pos.startMs, pos.endMs));
}

function jump(ctl: ClipControl, ms: number, paused = ctl.paused): ClipControl {
  return { ...ctl, paused, seek: { n: (ctl.seek?.n ?? 0) + 1, ms } };
}

/**
 * The controls after `op`. `pos` is the speaker's copy (null until it reports);
 * `video` = the clip can jump to any position (a GIF only restarts, since its
 * frames decode in order).
 */
export function clipAfter(ctl: ClipControl, op: ClipOp, pos: ClipPosition | null, video: boolean): ClipControl {
  switch (op) {
    case "toggle":
      // Play on a clip that has finished plays it again.
      if (pos?.ended) return jump(ctl, pos.startMs, false);
      // Pausing a video carries the speaker's frame, so both copies hold it.
      if (!ctl.paused && video && pos) return jump(ctl, clamp(pos.posMs, pos), true);
      return { ...ctl, paused: !ctl.paused };
    case "restart":
      return jump(ctl, pos?.startMs ?? 0, false);
    case "back":
    case "forward": {
      if (!video || !pos) return ctl;
      const to = clamp(pos.posMs + (op === "back" ? -CLIP_JUMP_MS : CLIP_JUMP_MS), pos);
      return jump(ctl, to);
    }
    case "slower":
    case "faster":
      return { ...ctl, rate: nextRate(ctl.rate, op === "faster" ? 1 : -1) };
  }
}

/** A jump to `ms` (the speaker's scrubber), video only. */
export function clipSeekTo(ctl: ClipControl, ms: number, pos: ClipPosition | null): ClipControl {
  return jump(ctl, pos ? clamp(ms, pos) : Math.max(0, ms));
}

/** The next speed of `CLIP_RATES` up or down from `rate`, held at the ends. */
export function nextRate(rate: number, dir: 1 | -1): number {
  const i = CLIP_RATES.findIndex((r) => r >= rate - 1e-9);
  const at = i < 0 ? CLIP_RATES.length - 1 : i;
  // A rate between two steps goes to the nearer one in that direction.
  const from = CLIP_RATES[at] > rate + 1e-9 && dir > 0 ? at - 1 : at;
  return CLIP_RATES[Math.min(Math.max(from + dir, 0), CLIP_RATES.length - 1)];
}

/** "1.5×", the speed as the speaker reads it. */
export function rateLabel(rate: number): string {
  return `${Number(rate.toFixed(2))}×`;
}

/** m:ss of a length in ms. */
export function clipTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
