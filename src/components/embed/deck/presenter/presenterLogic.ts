/**
 * What a key means in the speaker's presenter window, as pure data, so the
 * layering rules can be tested without a DOM.
 *
 * The speaker's keys are the audience window's (`keyToAction`, shared so a
 * clicker means the same thing on either display) plus the ones this window
 * owns alone: the overview grid (G), notes (N), the second display (D), swapping
 * the two displays (S), the shortcut list (?), typed goto numbers, and Escape peeling one layer at a time.
 * The clip keys (K, R, J, L, [ and ]) are shared: they reach the clip on screen
 * from either window, and do nothing off a clip.
 */

import {
  type Deck,
  type Interstitial,
  type Slide,
  type Stop,
  isVideoInterstitial,
  maxBuildStep,
  talkFrame,
} from "../../../../lib/viewers/deck/model";
import {
  type Blank,
  type NavAction,
  REMOTE_NOTES_MAX,
  type RemoteTalkState,
  keyToAction,
  nextSlideOf,
} from "../../../../lib/viewers/deck/present";
import type { ClipOp } from "../../../../lib/viewers/deck/clipControl";
import { basename } from "../../../../lib/paths";
import { type TalkClock, clockElapsed } from "../../../../lib/viewers/talkClock";

/** A layer Escape takes down, topmost first. */
export type Layer = "help" | "goto" | "grid" | "blank";

export type PresenterCommand =
  | { kind: "toggle"; what: "grid" | "notes" | "audience" | "help" | "sound" }
  /** Trade the audience window's screen for the speaker's. */
  | { kind: "swapScreens" }
  | { kind: "peel"; layer: Layer }
  /** End the talk (and close the audience window). */
  | { kind: "end" }
  /** Jump to slide `slide` (0-based) and close the grid and goto prompt. */
  | { kind: "goto"; slide: number }
  /** Move the overview grid's cursor; the talk stays where it is. */
  | { kind: "pick"; slide: number }
  /** The goto number typed so far ("" clears it). */
  | { kind: "typed"; goto: string }
  | { kind: "blank"; mode: Exclude<Blank, null> }
  /** Lift the blank screen without moving the talk. */
  | { kind: "wake" }
  | { kind: "move"; action: NavAction }
  /** Pause, restart, jump or re-speed the clip on screen (ignored elsewhere). */
  | { kind: "clip"; op: ClipOp }
  /** Jump the video on screen to `ms` in its file (the speaker's scrubber). */
  | { kind: "clipSeek"; ms: number };

export interface KeyContext {
  help: boolean;
  grid: boolean;
  blank: Blank;
  goto: string;
  /** The grid cursor (a slide index). */
  pick: number;
  slideCount: number;
  /** A marker or laser is armed (`isToolArmed()`). */
  toolArmed: boolean;
}

const MODIFIERS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock"]);

/**
 * A navigation request, from either window's keys, once the grid is out of the
 * way. A blanked screen swallows the first next/prev: the key that wakes the
 * room's screen must not also move the talk on behind it.
 */
export function navCommand(action: NavAction, blank: Blank): PresenterCommand {
  if (action.kind === "close") return { kind: "end" };
  if (action.kind === "blank") return { kind: "blank", mode: action.mode };
  if (action.kind === "sound") return { kind: "toggle", what: "sound" };
  if (action.kind === "clip") return { kind: "clip", op: action.op };
  if (blank && (action.kind === "next" || action.kind === "prev")) return { kind: "wake" };
  return { kind: "move", action };
}

/** Where a movement puts the grid cursor, clamped to the deck; null for a non-movement. */
export function gridPickAfter(action: NavAction, pick: number, slideCount: number): number | null {
  const last = Math.max(0, slideCount - 1);
  const clamp = (n: number) => Math.min(Math.max(0, n), last);
  switch (action.kind) {
    case "next":
      return clamp(pick + 1);
    case "prev":
      return clamp(pick - 1);
    case "slide":
      return clamp(pick + action.delta);
    case "first":
      return 0;
    case "last":
      return last;
    default:
      return null;
  }
}

/** The command a key press in the speaker's window asks for, or null to leave
 *  the key alone (it then reaches the overlay, the shell or the browser). */
export function presenterKey(key: string, ctx: KeyContext): PresenterCommand | null {
  if (MODIFIERS.has(key)) return null;
  switch (key) {
    case "Escape":
      // An armed marker/laser is a layer too, but another component's: three
      // window listeners see this key and none can see the others, so the
      // presenter declines and the overlay's own handler disarms (TODO V #98).
      if (ctx.toolArmed) return null;
      if (ctx.help) return { kind: "peel", layer: "help" };
      if (ctx.goto) return { kind: "peel", layer: "goto" };
      if (ctx.grid) return { kind: "peel", layer: "grid" };
      if (ctx.blank) return { kind: "peel", layer: "blank" };
      return { kind: "end" };
    case "Enter":
      if (ctx.goto) return { kind: "goto", slide: Number(ctx.goto) - 1 };
      // In the grid, arrows browse and Enter commits (TODO V #102).
      if (ctx.grid) return { kind: "goto", slide: ctx.pick };
      return null;
    case "g":
    case "G":
      return { kind: "toggle", what: "grid" };
    case "n":
    case "N":
      return { kind: "toggle", what: "notes" };
    case "d":
    case "D":
      return { kind: "toggle", what: "audience" };
    case "m":
    case "M":
      // Sound of the video now playing; the presenter ignores it elsewhere.
      return { kind: "toggle", what: "sound" };
    case "s":
    case "S":
      return { kind: "swapScreens" };
    case "?":
      return { kind: "toggle", what: "help" };
    default:
      break;
  }

  const action = keyToAction(key);
  if (!action) return ctx.goto ? { kind: "typed", goto: "" } : null;
  if (action.kind === "digit") return { kind: "typed", goto: (ctx.goto + action.digit).slice(-4) };
  // The grid is a place to look, not to navigate from: browsing it used to
  // advance the live talk (TODO V #102). Blank, close and the clip keys still act.
  if (ctx.grid && action.kind !== "blank" && action.kind !== "close" && action.kind !== "clip") {
    const pick = gridPickAfter(action, ctx.pick, ctx.slideCount);
    return pick === null ? null : { kind: "pick", slide: pick };
  }
  return navCommand(action, ctx.blank);
}

/** The clip (GIF or video) the talk is on at `stop`, or null on any other stop. */
export function clipAt(deck: Deck, stop: Stop | undefined): Interstitial | null {
  if (!stop || stop.kind !== "interstitial") return null;
  return deck.slides[stop.slide]?.after ?? null;
}

/** The video interstitial the talk is on at `stop`, or null on any other stop. */
export function videoClipAt(deck: Deck, stop: Stop | undefined): Interstitial | null {
  if (!stop || stop.kind !== "interstitial") return null;
  const clip = deck.slides[stop.slide]?.after;
  return clip && isVideoInterstitial(clip) ? clip : null;
}

/**
 * Whether the clip plays its sound for the room: its own setting, flipped by
 * the speaker's live toggle on this stop (`flipped`). The toggle is per stop
 * and never edits the deck.
 */
export function clipSoundOn(clip: Interstitial, flipped: boolean): boolean {
  return (clip.sound === true) !== flipped;
}

/**
 * The next DIFFERENT slide after stop `at` and its 1-based place in the talk,
 * or null on the last slide. Different, because the next stop of a slide with
 * builds is the same slide's next step (TODO V #101), and the next page of a
 * Beamer frame with overlays the same frame's next step; its talk place (in
 * frames) read off that slide itself, not "this one + 1".
 */
/**
 * The motion a slide carries that its PDF page cannot show: how many GIF images
 * sit on it, and the file name of the clip played after it (or null). The
 * speaker view marks both, so a GIF is never a surprise on the projector.
 */
export function slideAnimations(slide: Slide): { gifs: number; after: string | null } {
  const gifs = slide.objects.filter((o) => o.kind === "image" && !o.hidden && /\.gif$/i.test(o.src)).length;
  return { gifs, after: slide.after ? basename(slide.after.src) : null };
}

export function nextTalkSlide(deck: Deck, stops: readonly Stop[], at: number): { slide: number; n: number } | null {
  const slide = nextSlideOf(stops, at);
  if (slide < 0) return null;
  return { slide, n: talkFrame(deck, slide).pos + 1 };
}

/**
 * The talk as the phone's clicker reads it: the frame's place in the talk, the
 * build and overlay steps of the stop, the slide's notes, the blank screen and
 * the clock. The deck's leaf name is the only thing of its path that leaves.
 * Null when the stop index points at nothing (an empty deck).
 */
export function remoteTalkState(
  talk: string,
  scope: string,
  path: string,
  deck: Deck,
  stops: readonly Stop[],
  at: number,
  blank: Blank,
  clock: TalkClock,
  now: number,
): RemoteTalkState | null {
  const stop = stops[at];
  const slide = stop ? deck.slides[stop.slide] : undefined;
  if (!stop || !slide) return null;
  const frame = talkFrame(deck, stop.slide);
  const builds = maxBuildStep(slide) + 1;
  return {
    talk,
    scope,
    name: basename(path),
    path,
    slide: frame.pos + 1,
    total: frame.total,
    step: stop.kind === "slide" ? stop.step + 1 : builds,
    steps: builds,
    ...(frame.steps > 1 ? { overlay: frame.step, overlays: frame.steps } : {}),
    stop: at,
    notes: slide.notes.slice(0, REMOTE_NOTES_MAX),
    black: blank !== null,
    elapsedMs: Math.round(clockElapsed(clock, now)),
    paused: clock.since === null,
    at: now,
  };
}
