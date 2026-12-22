/**
 * The dual-window presenter's wire protocol — and the navigation arithmetic both
 * ends share.
 *
 * Two Tauri windows are two JS heaps: the audience window cannot read the
 * editor's store, so everything it needs crosses as an event payload. The split
 * that keeps it honest is **one owner**: the presenter (main) window owns the
 * current stop and the blank screen; the audience window renders what it is told
 * and forwards the keys pressed *in it* back as requests. A second copy of the
 * index in the audience window is what would let the two displays disagree —
 * which is the one failure the audience actually sees.
 *
 * The deck itself travels as its serialized sidecar text (small, and already the
 * canonical form). The heavy parts — the base PDF, images, GIF frames — are NOT
 * streamed: the audience window is given the deck's *path* and file scope and
 * loads them itself through the ordinary confined file commands, so a 40 MB
 * plate never becomes an event payload.
 *
 * Everything here is pure so both windows and the tests can share it.
 */

import { type Deck, type Interstitial, type Stop, isVideoInterstitial, stopGroup } from "./model";
import type { ClipControl, ClipOp } from "./clipControl";

/** Blank-screen modes; `null` = showing the slide. */
export type Blank = null | "black" | "white";

// --- window identity -------------------------------------------------------

/**
 * FNV-1a (32-bit), base36. Only needs to be deterministic and collision-shy
 * across the handful of decks one session opens — it names a window, it does not
 * secure anything.
 */
function hash32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * The audience window's Tauri label for a deck.
 *
 * Derived from the path rather than minted per click so that opening the second
 * display twice for one deck is idempotent (the backend returns the existing
 * window), and so a re-opened presenter re-seeds the window that is already on
 * the projector. The `present-` prefix is load-bearing: `capabilities/default.json`
 * grants window permissions by that glob.
 */
export function presenterLabel(path: string): string {
  return `present-${hash32(path)}`;
}

/**
 * The deck's **speaker window** label: the notes/timer console that opens
 * beside the editor, so the project stays usable during a talk. It shares the
 * audience window's hash, which is how the backend closes the audience window
 * when the speaker window goes (`commands/presenter.rs`). The speaker window
 * seeds from the editor over the same protocol the audience window seeds from
 * it.
 */
export function speakerLabel(path: string): string {
  return `present-spk-${hash32(path)}`;
}

export function isSpeakerLabel(label: string): boolean {
  return label.startsWith("present-spk-");
}

/**
 * Parse the `?present=<label>` query that selects the audience-window render
 * branch in `App`. Returns null when absent (→ the normal shell).
 */
export function parsePresentParam(search: string): string | null {
  const raw = new URLSearchParams(search).get("present");
  if (!raw) return null;
  return /^present-[A-Za-z0-9_-]+$/.test(raw) ? raw : null;
}

// --- events ----------------------------------------------------------------

/** Main → audience, namespaced: the whole deck + where to start. */
export const presentSeedEvent = (label: string) => `deck-present-seed-${label}`;
/** Main → audience, namespaced: the current stop / blank screen. */
export const presentStateEvent = (label: string) => `deck-present-state-${label}`;
/** Audience → main: "I am mounted, send me a seed" (carries its label). */
export const PRESENT_READY = "deck-present-ready";
/** Audience → main: a key was pressed over there; here is what it asked for. */
export const PRESENT_NAV = "deck-present-nav";
/** Audience → main: this window is going away (WM close), so drop back to one screen. */
export const PRESENT_CLOSED = "deck-present-closed";

export interface PresentSeed {
  /** The deck's sidecar path — the audience window resolves its own assets from it. */
  path: string;
  /** File scope (owning project id) for the confined file commands; null = root. */
  scope: string | null;
  /** The deck, serialized exactly as the sidecar stores it. */
  deck: string;
  index: number;
  blank: Blank;
  /** The video's live sound at the seed (`PresentState.sound`): a window that
   *  opens or reloads mid-clip must not fall back to the clip's own setting. */
  sound?: boolean;
  /** The clip's live controls at the seed (`PresentState.clip`). */
  clip?: ClipControl;
}

export interface PresentState {
  index: number;
  blank: Blank;
  /**
   * Whether the video on screen plays its sound for the room, sent only while
   * the stop is a video clip. The speaker's window owns it (the clip's own
   * `sound`, flipped by the live toggle) and the audience window plays it;
   * absent = the clip's own setting.
   */
  sound?: boolean;
  /** The speaker's pause/speed/jump for the clip on screen (`clipControl`),
   *  sent only on a clip stop; absent = playing as authored. */
  clip?: ClipControl;
}

/**
 * What a key pressed in the audience window asks the presenter window to do.
 *
 * Every movement carries an optional `from`: **the stop the requester was
 * looking at when it asked**. `applyNav` refuses a request whose `from` no
 * longer matches, which makes navigation *idempotent* — two requests racing for
 * one advance move the talk one stop, not two.
 *
 * That matters because there are several ways to produce the race and all of
 * them happen in front of a room: a clicker that double-fires, a key forwarded
 * from the audience window arriving just after the same key was pressed locally,
 * and an auto-advancing GIF whose clip ends on both displays' own clocks. Without
 * it the deck skips a slide, nondeterministically, only in dual-window mode.
 */
export type NavAction =
  | { kind: "next"; from?: number }
  | { kind: "prev"; from?: number }
  | { kind: "first"; from?: number }
  | { kind: "last"; from?: number }
  | { kind: "slide"; delta: number; from?: number }
  | { kind: "goto"; slide: number; from?: number }
  | { kind: "blank"; mode: Exclude<Blank, null> }
  /** Turn the sound of the video now playing on or off (M). */
  | { kind: "sound" }
  /** Pause, restart, jump or change the speed of the clip now playing. */
  | { kind: "clip"; op: ClipOp }
  | { kind: "close" };

export interface PresentNav {
  label: string;
  action: NavAction;
}

export interface PresentReady {
  label: string;
}

// --- the phone as a clicker ------------------------------------------------
//
// A running presenter (in the editor's tab or in the speaker window) publishes
// where its talk is on a global event; the main window's registry
// (`stores/deckRemote`) keeps the latest per talk for the phone bridge, and the
// bridge answers a phone's press with a command addressed to one talk id. The
// id is minted when the presenter mounts and is the only identity that crosses:
// never the deck's path. A press names the stop the phone saw (`from`), so the
// presenter's `applyNav` refuses a stale or doubled one.

/** Presenter → registry: the talk's state (or `ended`). Global, like PRESENT_NAV. */
export const DECK_REMOTE_STATE = "deck-remote-state";
/** Bridge → presenter: one clicker press for one talk. */
export const DECK_REMOTE_CMD = "deck-remote-cmd";
/** A running presenter republishes at least this often; a long idle talk stays listed. */
export const REMOTE_HEARTBEAT_MS = 2000;
/** A talk not heard from for this long is dropped (a window killed by the WM sends no end). */
export const REMOTE_EXPIRY_MS = 6000;
/** Notes cap, as the sidecar re-caps it (`deck::MAX_NOTES`). */
export const REMOTE_NOTES_MAX = 8192;

/** The five presses a phone may send; never end, goto or the grid. */
export type RemoteAction = "next" | "prev" | "next_slide" | "prev_slide" | "black";

export interface RemoteTalkState {
  talk: string;
  /** The owning project's id; the bridge compares it, it never crosses to the phone. */
  scope: string;
  /** The deck's leaf name. */
  name: string;
  /** The deck file's path. Desktop-side only: the sidecar matches it against the
   *  phone's deck token and drops it; it never reaches the phone. */
  path?: string;
  /** 1-based frame number, and how many frames the talk has. */
  slide: number;
  total: number;
  /** The build step of the slide, 1-based, of how many. */
  step: number;
  steps: number;
  /** A Beamer frame's overlay page, only for a frame with several. */
  overlay?: number;
  overlays?: number;
  /** The stop index: what a press echoes as `from`. */
  stop: number;
  notes: string;
  black: boolean;
  elapsedMs: number;
  paused: boolean;
  /** Publisher's clock (epoch ms) when this was built. */
  at: number;
}

export type RemoteStateEvent = RemoteTalkState | { talk: string; ended: true };

export interface RemoteCommand {
  talk: string;
  action: RemoteAction;
  from?: number;
}

/**
 * What a phone press asks the presenter, in the presenter's own navigation
 * vocabulary — the very actions its keys and the audience window's keys make, so
 * one path (`navCommand` → `applyNav`) decides builds, a blanked screen's
 * swallowed first press and the stale-`from` refusal.
 */
export function remoteNav(action: RemoteAction, from?: number, blank: Blank = null): NavAction {
  const stamp = (a: NavAction): NavAction => (typeof from === "number" && Number.isInteger(from) && from >= 0 ? withFrom(a, from) : a);
  switch (action) {
    case "next":
      return stamp({ kind: "next" });
    case "prev":
      return stamp({ kind: "prev" });
    case "next_slide":
      return stamp({ kind: "slide", delta: 1 });
    case "prev_slide":
      return stamp({ kind: "slide", delta: -1 });
    case "black":
      // The phone has one blank button: it clears whichever blank is up (a
      // white one too), else blacks the screen.
      return { kind: "blank", mode: blank ?? "black" };
  }
}

const REMOTE_ACTIONS: readonly string[] = ["next", "prev", "next_slide", "prev_slide", "black"];

/** A command event's payload, checked (it crossed an event bus). */
export function parseRemoteCommand(raw: unknown): RemoteCommand | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.talk !== "string" || typeof r.action !== "string" || !REMOTE_ACTIONS.includes(r.action)) return null;
  const from = typeof r.from === "number" ? r.from : undefined;
  return { talk: r.talk, action: r.action as RemoteAction, ...(from === undefined ? {} : { from }) };
}

// --- ink: the speaker's laser and marker, mirrored -------------------------
//
// The speaker draws in their own window; the room has to see it. Coordinates
// cross as fractions of the SLIDE's rendered rect (`[data-ink-frame]`), not of
// either window's stage: the speaker stage has a notes column and the slide is
// letterboxed differently in each window, so stage fractions would put the dot
// beside what the speaker points at. Geometry and the receiver's reducer are in
// `deck/ink.ts`.

/** Main → audience, namespaced: laser samples and marker strokes. */
export const presentInkEvent = (label: string) => `deck-present-ink-${label}`;
/** Audience → main: "my ink layer is listening, send me the strokes" (carries
 *  its label). Lets a window opened mid-talk show what is already drawn. */
export const PRESENT_INK_READY = "deck-present-ink-ready";

/** `[x, y]` as fractions of the slide's rendered width/height: 0..1 is on the
 *  slide; a marker point may lie outside (it is clipped where it is drawn). */
export type InkPoint = [number, number];

/** A box on the slide, `[x0, y0, x1, y1]` as slide fractions (x0 < x1,
 *  y0 < y1, clamped to the slide). */
export type InkBox = [number, number, number, number];

export interface InkStroke {
  color: string;
  /** Line width as a fraction of the slide's rendered width — so a stroke is
   *  as thick, relative to the slide, on the projector as on the laptop. */
  w: number;
  /** Ink opacity, 0..1. */
  a: number;
  pts: InkPoint[];
}

export type PresentInk =
  /** Laser samples since the last message (`pts`, oldest first, on the slide
   *  only) and where the dot now rests; `head: null` hides the dot (the pointer
   *  left the slide, the laser was put away, or the stop is an interstitial). */
  | { kind: "laser"; color: string; pts: InkPoint[]; head: InkPoint | null }
  /** The stroke being drawn, streamed: `pts` continue it from point `start`.
   *  A part that does not join up (a lost message) is ignored — the commit's
   *  `strokes` message carries the whole stroke anyway. */
  | { kind: "draft"; id: number; color: string; w: number; a: number; start: number; pts: InkPoint[] }
  /** Every committed stroke on screen, replacing what the receiver shows; ends
   *  any draft. Sent on commit, undo, clear, a slide change and a resync. */
  | { kind: "strokes"; strokes: InkStroke[] }
  /** A laser line (left button held with the laser), streamed like `draft`:
   *  `pts` continue line `id` from point `start`; `done` = the button came up,
   *  so the receiver starts fading it on its own clock. Drawn in the laser's
   *  colour. */
  | { kind: "laserLine"; id: number; start: number; pts: InkPoint[]; done: boolean }
  /** Drop every laser line at once (the talk moved to another slide). */
  | { kind: "laserClear" }
  /** The speaker's Focus and Zoom boxes, replacing what the receiver shows:
   *  `focus` blurs the slide outside it, `zoom` magnifies it to fill the stage;
   *  null = none. Sent on every change, a slide change and a resync. */
  | { kind: "view"; focus: InkBox | null; zoom: InkBox | null }
  /** The presenter closed the link (audience dropped, talk ended): wipe all. */
  | { kind: "off" };

// --- navigation (pure) -----------------------------------------------------

export function clampStop(stops: readonly Stop[], i: number): number {
  return Math.min(Math.max(i, 0), Math.max(0, stops.length - 1));
}

/**
 * Stamp a movement request with the stop it was made from, so the owner can
 * refuse it if the talk has moved on since — see {@link NavAction}.
 *
 * `blank` and `close` pass through unstamped: they are toggles, not movements,
 * and a blackout request arriving a beat late still means "black the screen".
 * Written as an explicit switch rather than a spread so each branch keeps its own
 * shape instead of collapsing into a union of optional fields.
 */
export function withFrom(action: NavAction, from: number): NavAction {
  switch (action.kind) {
    case "next":
    case "prev":
    case "first":
    case "last":
      return { kind: action.kind, from };
    case "slide":
      return { kind: "slide", delta: action.delta, from };
    case "goto":
      return { kind: "goto", slide: action.slide, from };
    default:
      return action;
  }
}

/**
 * The index of the *entry* stop of slide `n` (its step 0), or -1.
 *
 * Deliberately the entry stop and not "any stop on that slide": jumping to a
 * slide must show it as the audience first saw it, with its builds un-run.
 */
export function slideStopIndex(stops: readonly Stop[], n: number): number {
  return stops.findIndex((s) => s.kind === "slide" && s.slide === n && s.step === 0);
}

/**
 * Move a whole slide (the ↑/↓ behaviour): skip whatever builds remain rather
 * than stepping through them. Staying put when there is no such slide is
 * deliberate — running off the end of the deck mid-talk should do nothing.
 *
 * A "slide" here is what the speaker counts: a Beamer frame's overlay pages
 * are one ({@link stopGroup}), so ↓ on its second step goes to the next frame,
 * and ↑ to the previous frame's first page. Moves along the talk, so a slide
 * kept out of it (`skip`) is passed over rather than stopping the move.
 */
export function stepSlide(stops: readonly Stop[], i: number, delta: number): number {
  const cur = stops[i];
  if (!cur || delta === 0) return i;
  // The groups in talk order, each with its entry stop.
  const entries: number[] = [];
  let here = -1;
  stops.forEach((s, k) => {
    const g = stopGroup(s);
    if (entries.length === 0 || stopGroup(stops[entries[entries.length - 1]]) !== g) entries.push(k);
    if (k === i) here = entries.length - 1;
  });
  const to = here + delta;
  return to >= 0 && to < entries.length ? entries[to] : i;
}

/**
 * The index of the **next different slide** after stop `index`, or -1.
 *
 * "Different" is the whole point, and the reason this is a named function rather
 * than an inline `find` in the presenter's JSX. On a slide with builds, the next
 * `kind: "slide"` stop is the *same slide's* next build step — so a naive search
 * makes the speaker console's "next slide" preview show the slide the room is
 * already looking at, labelled with the wrong number, precisely while stepping
 * builds. That is the core of what the second display is for.
 */
export function nextSlideOf(stops: readonly Stop[], index: number): number {
  const cur = stops[index];
  if (!cur) return -1;
  // A Beamer frame's later overlay pages are the same slide as far as the
  // speaker is concerned, like build steps: the preview shows the next FRAME.
  const group = stopGroup(cur);
  for (let i = index + 1; i < stops.length; i += 1) {
    const s = stops[i];
    if (s.kind === "slide" && stopGroup(s) !== group) return s.slide;
  }
  return -1;
}

/**
 * The video clips a window should hold in memory while the talk is at stop
 * `index`: the clip whose stop is the next one, the clip being played, and the
 * clip just left (one step back). Everything else is freed.
 *
 * "One stop away" counts the slide before a clip as one, and that slide is its
 * whole Beamer frame (`stopGroup`): a clip of up to 256 MiB takes seconds to
 * read, and a TeX deck's clip follows the LAST overlay page of its frame. Keyed
 * to that one page, the read started a step before the clip and the room saw
 * seconds of black the first time it played. So a clip is wanted from the
 * first stop of its frame up to the stop after it (the way back), which keeps
 * at most two loaded per window.
 */
export function videoWindow(deck: Deck, stops: readonly Stop[], index: number): Interstitial[] {
  return clipWindow(deck, stops, index, true);
}

/** The GIF clips a window should hold, by the same rule as {@link videoWindow}:
 *  a GIF is held as its file (decoded only while it plays), so a deck with a
 *  dozen long animations does not keep a dozen files in every window. */
export function gifWindow(deck: Deck, stops: readonly Stop[], index: number): Interstitial[] {
  return clipWindow(deck, stops, index, false);
}

function clipWindow(deck: Deck, stops: readonly Stop[], index: number, video: boolean): Interstitial[] {
  const out: Interstitial[] = [];
  stops.forEach((s, p) => {
    if (s.kind !== "interstitial") return;
    const clip = deck.slides[s.slide]?.after;
    if (!clip || isVideoInterstitial(clip) !== video) return;
    const group = stopGroup(s);
    const first = stops.findIndex((o) => stopGroup(o) === group);
    if (index >= first && index <= p + 1) out.push(clip);
  });
  return out;
}

/**
 * Apply a navigation request from the audience window. Returns the new stop
 * index; `close` is not a movement and is handled by the caller (it returns the
 * index unchanged), and so is `blank`.
 */
export function applyNav(stops: readonly Stop[], index: number, action: NavAction): number {
  // A request that names the stop it was made from is honoured only while that is
  // still where we are. See {@link NavAction} for the races this closes.
  if ("from" in action && action.from != null && action.from !== index) return index;
  switch (action.kind) {
    case "next":
      return clampStop(stops, index + 1);
    case "prev":
      return clampStop(stops, index - 1);
    case "first":
      return 0;
    case "last":
      return clampStop(stops, stops.length - 1);
    case "slide":
      return stepSlide(stops, index, action.delta);
    case "goto": {
      const found = slideStopIndex(stops, action.slide);
      return found >= 0 ? found : index;
    }
    default:
      return index;
  }
}

/**
 * The key → action mapping the audience window forwards.
 *
 * Shared with the presenter window's own handler so the two keyboards cannot
 * drift: whichever display has focus, the same key does the same thing. Returns
 * null for a key this surface does not claim (so it stays available to the
 * browser/WM), and `digit` for a keystroke that is building a goto number —
 * which only the caller can accumulate.
 */
export function keyToAction(key: string): NavAction | { kind: "digit"; digit: string } | null {
  if (/^[0-9]$/.test(key)) return { kind: "digit", digit: key };
  switch (key) {
    case " ":
    case "ArrowRight":
    case "PageDown":
      return { kind: "next" };
    case "ArrowLeft":
    case "PageUp":
      return { kind: "prev" };
    case "ArrowDown":
      return { kind: "slide", delta: 1 };
    case "ArrowUp":
      return { kind: "slide", delta: -1 };
    case "Home":
      return { kind: "first" };
    case "End":
      return { kind: "last" };
    case "b":
    case "B":
      return { kind: "blank", mode: "black" };
    case "w":
    case "W":
      return { kind: "blank", mode: "white" };
    case "m":
    case "M":
      return { kind: "sound" };
    case "k":
    case "K":
      return { kind: "clip", op: "toggle" };
    case "r":
    case "R":
      return { kind: "clip", op: "restart" };
    case "j":
    case "J":
      return { kind: "clip", op: "back" };
    case "l":
    case "L":
      return { kind: "clip", op: "forward" };
    case "[":
    case "<":
      return { kind: "clip", op: "slower" };
    case "]":
    case ">":
      return { kind: "clip", op: "faster" };
    case "Escape":
      return { kind: "close" };
    default:
      return null;
  }
}
