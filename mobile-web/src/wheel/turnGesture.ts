/**
 * The two-finger turn that opens the project wheel and steps round it
 * (`ProjectWheel.tsx`). Two ways to turn, both tried out on a test page first:
 *
 * - **circle**: both fingers travel together; the turn is how far the direction
 *   of their midpoint's path has come round, so no centre has to be guessed.
 * - **twist**: the hand stays put and the line between the fingers rotates.
 *
 * Whichever reaches its angle first keeps the gesture until a finger lifts. A
 * scroll, a pinch or a scroll that turns back is neither. The wheel stays open
 * when the fingers lift; a second turn over the open wheel steps on from there,
 * at the first step's angle instead of the opening one.
 */
export interface Point { x: number; y: number }
export type TurnMode = "circle" | "twist";

/** Degrees before a closed wheel opens, and for each project after that. */
export const CIRCLE_OPEN = 120;
export const CIRCLE_STEP = 40;
export const TWIST_OPEN = 35;
export const TWIST_STEP = 25;

/** The midpoint's path is read in steps this long (px): shorter is finger noise. */
const PATH_STEP = 9;
/** A turn this sharp in one path step is a scroll going back, not a circle. */
const REVERSAL = 100;
/** A twist's midpoint stays within this (px), and its fingers this far apart
 * relative to where they landed; past either it is a scroll or a pinch. */
const TWIST_TRAVEL = 50;
const TWIST_SPREAD: readonly [number, number] = [0.72, 1.4];
/** How far past the halfway mark a turn must go before the choice moves, in
 * steps, so it does not flicker between two projects. */
const STEP_AT = 0.6;

const degrees = (x: number, y: number) => (Math.atan2(y, x) * 180) / Math.PI;
const wrap = (angle: number) => ((((angle + 180) % 360) + 360) % 360) - 180;

export interface TurnReading {
  /** Null until the turn is far enough to count. */
  mode: TurnMode | null;
  /** This move is the one that opened a closed wheel. */
  opened: boolean;
  /** Projects turned past since the wheel opened, or since the fingers landed
   * on an open one; clockwise is positive. */
  steps: number;
}

/** Pure: one two-finger gesture, fed the fingers' positions in a fixed order. */
export function trackTurn(first: Point, second: Point, wheelOpen: boolean): (first: Point, second: Point) => TurnReading {
  const see = (a: Point, b: Point) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    line: degrees(b.x - a.x, b.y - a.y),
    spread: Math.hypot(b.x - a.x, b.y - a.y),
  });
  const start = see(first, second);
  let line = start.line;
  let path = { x: start.x, y: start.y };
  let heading: number | null = null;
  let circle = 0;
  let twist = 0;
  let travel = 0;
  let mode: TurnMode | null = null;
  let steps = 0;
  const openAt = wheelOpen ? { circle: CIRCLE_STEP, twist: TWIST_STEP } : { circle: CIRCLE_OPEN, twist: TWIST_OPEN };
  return (a, b) => {
    const now = see(a, b);
    twist += wrap(now.line - line);
    line = now.line;
    travel = Math.max(travel, Math.hypot(now.x - start.x, now.y - start.y));
    const dx = now.x - path.x;
    const dy = now.y - path.y;
    if (Math.hypot(dx, dy) >= PATH_STEP) {
      const next = degrees(dx, dy);
      if (heading !== null) {
        const bend = wrap(next - heading);
        if (Math.abs(bend) <= REVERSAL) circle += bend;
        else if (!mode) circle = 0;
      }
      heading = next;
      path = { x: now.x, y: now.y };
    }
    let opened = false;
    if (!mode) {
      const spread = now.spread / (start.spread || 1);
      const still = travel < TWIST_TRAVEL && spread > TWIST_SPREAD[0] && spread < TWIST_SPREAD[1];
      if (still && Math.abs(twist) >= openAt.twist) mode = "twist";
      else if (Math.abs(circle) >= openAt.circle) mode = "circle";
      if (mode && !wheelOpen) {
        // The turn that opened it is spent: choosing starts from here.
        opened = true;
        circle = 0;
        twist = 0;
      }
    }
    if (mode) {
      const turned = mode === "circle" ? circle / CIRCLE_STEP : twist / TWIST_STEP;
      if (Math.abs(turned - steps) > STEP_AT) steps = Math.round(turned);
    }
    return { mode, opened, steps };
  };
}

/** The screens a turn opens the wheel on. */
const SCREENS = ".terminal-screen, .project-screen";
/** What keeps two fingers for itself there: sheets, the files library, the
 * viewers (pictures, PDFs, Mark up), a card's grip, and a text field, where
 * iOS moves the caret with two. */
const IGNORE = "[role='dialog'], .sheet-backdrop, .ln-bloom-backdrop, .focus-menu-backdrop, .files-library, .outbox-viewer, .markup-host, .tab-card-grip, input, textarea, select";
/** The wheel itself, once open. */
export const WHEEL_SELECTOR = ".project-wheel";

function elementOf(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
}

/** Pure but for the DOM it reads: whether a finger landing here may turn. */
export function turnsHere(target: EventTarget | null, wheelOpen: boolean): boolean {
  const element = elementOf(target);
  if (!element) return false;
  if (wheelOpen) return element.closest(WHEEL_SELECTOR) !== null;
  return element.closest(SCREENS) !== null && element.closest(IGNORE) === null;
}

export interface TurnHandlers {
  isOpen: () => boolean;
  /** Two fingers are down where a turn counts: a one-finger drag is off. */
  onStart: () => void;
  /** `y`: where the fingers are, so the wheel opens clear of them. */
  onOpen: (y: number) => void;
  onSteps: (steps: number) => void;
  /** A finger lifted after a turn. The wheel stays as it is. */
  onEnd: () => void;
}

/**
 * Listens for the turn on the whole document. The listeners are not passive:
 * a browser that pans or zooms with the fingers reports their moves only every
 * 200 ms or so (Chrome), which is too coarse to read a circle from. They
 * prevent nothing until a second finger is down on a screen that turns.
 *
 * The fingers' own targets are listened to as well: a chat that redraws under
 * them takes their element out of the page, and its touches then never reach
 * the document again.
 */
export function installTurnGesture(handlers: TurnHandlers): () => void {
  let track: ReturnType<typeof trackTurn> | null = null;
  let ids: [number, number] = [0, 0];
  let targets: EventTarget[] = [];
  let turned = false;
  let steps = 0;
  /** The last event handled: the document and the target both hear it. */
  let handled: Event | null = null;

  const point = (event: TouchEvent, id: number): Point | null => {
    for (const touch of Array.from(event.touches)) if (touch.identifier === id) return { x: touch.clientX, y: touch.clientY };
    return null;
  };
  const block = (event: Event) => { if (event.cancelable) event.preventDefault(); };
  const stop = () => {
    for (const target of targets) {
      target.removeEventListener("touchmove", move as EventListener);
      target.removeEventListener("touchend", end as EventListener);
      target.removeEventListener("touchcancel", end as EventListener);
    }
    targets = [];
    track = null;
  };
  const start = (event: TouchEvent) => {
    if (track) {
      // A third finger: none of this is a turn any more.
      const wasTurned = turned;
      stop();
      if (wasTurned) handlers.onEnd();
      return;
    }
    if (event.touches.length !== 2) return;
    const [one, two] = [event.touches[0], event.touches[1]];
    const open = handlers.isOpen();
    if (!turnsHere(one.target, open) || !turnsHere(two.target, open)) return;
    block(event);
    ids = [one.identifier, two.identifier];
    track = trackTurn({ x: one.clientX, y: one.clientY }, { x: two.clientX, y: two.clientY }, open);
    turned = false;
    steps = 0;
    targets = [...new Set([one.target, two.target])];
    for (const target of targets) {
      target.addEventListener("touchmove", move as EventListener, { passive: false });
      target.addEventListener("touchend", end as EventListener, { passive: false });
      target.addEventListener("touchcancel", end as EventListener);
    }
    handlers.onStart();
  };
  const move = (event: TouchEvent) => {
    if (!track || handled === event) return;
    handled = event;
    block(event);
    const a = point(event, ids[0]);
    const b = point(event, ids[1]);
    if (!a || !b) return;
    const reading = track(a, b);
    if (!reading.mode) return;
    turned = true;
    if (reading.opened) handlers.onOpen((a.y + b.y) / 2);
    if (reading.steps !== steps) {
      steps = reading.steps;
      handlers.onSteps(steps);
    }
  };
  const end = (event: TouchEvent) => {
    if (!track || handled === event) return;
    handled = event;
    if (turned) block(event);
    stop();
    if (turned) handlers.onEnd();
  };
  /** Safari's own pinch, which a prevented touch does not always stop. */
  const pinch = (event: Event) => { if (track) block(event); };

  const options: AddEventListenerOptions = { capture: true, passive: false };
  document.addEventListener("touchstart", start, options);
  document.addEventListener("touchmove", move, options);
  document.addEventListener("touchend", end, options);
  document.addEventListener("touchcancel", end, options);
  document.addEventListener("gesturestart", pinch, options);
  document.addEventListener("gesturechange", pinch, options);
  return () => {
    stop();
    document.removeEventListener("touchstart", start, true);
    document.removeEventListener("touchmove", move, true);
    document.removeEventListener("touchend", end, true);
    document.removeEventListener("touchcancel", end, true);
    document.removeEventListener("gesturestart", pinch, true);
    document.removeEventListener("gesturechange", pinch, true);
  };
}
