/**
 * Scroll a phone drag through the session.  The emulator carries the desktop
 * tmux window's geometry, so its screen is usually taller *and* wider than the
 * phone's box: a vertical drag pans the box over the rows it hides before it
 * moves the buffer — one continuous gesture over `[scrollback] + [the rows
 * below the fold]` — and a horizontal one pans it over the columns off the
 * right edge.  A session that fits has no overflow to consume and scrolls
 * history from the first pixel, as before.
 *
 * Both axes are driven from here, and `.terminal` is `touch-action:none` to
 * say so.  Handing the horizontal one to the browser's own pan (`pan-x`) read
 * well but did not work: the browser arbitrates a touch-action gesture over
 * the first few pixels, and this handler had already claimed those pixels —
 * it scrolled on the first `pointermove`, before any axis was known, and took
 * pointer capture with it.  A sideways drag was consumed as a stunted vertical
 * scroll and the pan never started; when the browser did win the arbitration
 * it cancelled the pointer mid-drag, which is the vertical scroll that jumps
 * and then stops dead.  Nothing moves now until the drag has committed to an
 * axis, and the axis it commits to is one this file scrolls itself.
 *
 * Pointer Events are the reliable touch stream in current Android/iOS
 * browsers; some older embedded webviews only expose Touch Events, so keep
 * that path as a fallback.
 *
 * A drag let go while still moving carries on and slows down (`fling`), as
 * every native scroller on a phone does: without it a flick stopped dead the
 * instant the finger left the glass, and reaching history 10k lines back took
 * a drag per screenful.
 */
export interface TerminalScroller {
  scrollLines(lines: number): void;
  /** The height of one rendered row in CSS pixels, so a drag moves history at
   * the finger's speed. Unknown (or 0) falls back to `PIXELS_PER_LINE`. */
  lineHeight?(): number;
}

/** A 14px font's row is ~17px, not 14: with this as the only figure a drag
 * ran the buffer ahead of the finger, and visibly changed speed where the pan
 * over the hidden rows handed over to the buffer. Only the fallback now. */
const PIXELS_PER_LINE = 14;
/** How far a drag must travel before it commits to an axis. Below it nothing
 * moves at all, so the wobble in a tap stays a tap. */
const AXIS_SLACK = 8;
/** Horizontal room under this is no room: sub-pixel widths are normal. */
const PAN_SLACK = 2;
/** Only the last stretch of a drag says how fast it was let go. */
const VELOCITY_WINDOW_MS = 100;
/** A finger that rested this long before lifting was placing, not flicking. */
const REST_MS = 60;
/** Slower than this at release (px/ms) is a placed drag, not a flick. */
const FLING_MIN = 0.25;
/** A ceiling on the launch speed (px/ms): one jittery sample is not a throw. */
const FLING_MAX = 6;
/** Where a fling stops (px/ms). */
const FLING_STOP = 0.03;
/** Speed kept per millisecond: a native-feeling glide that settles in about a
 * second from a brisk flick. */
const FLING_DECAY = 0.996;

/** The axis a drag committed to, or "" while it is still under the slack. */
type Axis = "" | "x" | "y";

export function installTerminalTouchScroll(host: HTMLElement, terminal: TerminalScroller) {
  let activeId: number | undefined;
  let axis: Axis = "";
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let remainder = 0;
  /** The committed axis's recent positions, for the release speed. */
  let samples: { at: number; position: number }[] = [];
  let flingFrame = 0;
  /** When the finger went down: the commit sample's time, so the slack the
   * drag crossed before it had an axis is not read as instant speed. */
  let downAt = 0;

  const lineHeight = () => {
    const measured = terminal.lineHeight?.() ?? 0;
    return measured > 0 ? measured : PIXELS_PER_LINE;
  };

  /**
   * Moves the box over the emulated screen and returns the pixels it could not
   * take, so a drag that runs out of hidden rows continues into the buffer.
   * `.terminal` is `overflow-y:hidden` — user scrolling is this function, not
   * the browser's — but a hidden box still scrolls programmatically.
   */
  const panRows = (delta: number) => {
    const room = host.scrollHeight - host.clientHeight;
    if (room <= 0) return delta;
    const before = host.scrollTop;
    host.scrollTop = Math.min(room, Math.max(0, before + delta));
    return delta - (host.scrollTop - before);
  };
  /**
   * Pans the box across the desktop-width screen. There is nothing past the
   * last column to continue into, so unlike `panRows` this consumes the drag
   * and stops at the edge. A browser clamps the assignment itself; clamping
   * here keeps the arithmetic the same wherever it runs.
   */
  const panColumns = (delta: number) => {
    const room = host.scrollWidth - host.clientWidth;
    if (room <= 0) return;
    host.scrollLeft = Math.min(room, Math.max(0, host.scrollLeft + delta));
  };
  /** One vertical step of a drag or a fling: the hidden rows first, then
   * whole rows of history; the part of a row left over waits for the next. */
  const scrollRows = (delta: number) => {
    remainder = panRows(remainder + delta);
    const row = lineHeight();
    const lines = remainder < 0 ? Math.ceil(remainder / row) : Math.floor(remainder / row);
    if (lines) {
      terminal.scrollLines(lines);
      remainder -= lines * row;
    }
  };
  const step = (along: Axis, delta: number) => {
    if (along === "x") panColumns(delta);
    else scrollRows(delta);
  };
  const stopFling = () => {
    if (flingFrame) cancelAnimationFrame(flingFrame);
    flingFrame = 0;
  };
  /** Carries a released drag on along its axis, slowing each frame. A new
   * touch stops it (`begin`), as on any phone scroller. */
  const fling = (along: Axis, speed: number) => {
    stopFling();
    if (typeof requestAnimationFrame !== "function") return;
    let velocity = Math.max(-FLING_MAX, Math.min(FLING_MAX, speed));
    let last: number | undefined;
    const frame = (time: number) => {
      const elapsed = last === undefined ? 16 : Math.min(64, Math.max(0, time - last));
      last = time;
      step(along, velocity * elapsed);
      velocity *= FLING_DECAY ** elapsed;
      flingFrame = Math.abs(velocity) < FLING_STOP ? 0 : requestAnimationFrame(frame);
    };
    flingFrame = requestAnimationFrame(frame);
  };
  const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const sample = (position: number) => {
    const at = now();
    samples.push({ at, position });
    while (samples.length > 2 && at - samples[0].at > VELOCITY_WINDOW_MS) samples.shift();
  };
  /** Release speed along the committed axis, in drag-delta terms (positive
   * moves toward the newest row / the right edge); 0 when there is none. */
  const releaseSpeed = () => {
    if (samples.length < 2) return 0;
    const first = samples[0];
    const latest = samples[samples.length - 1];
    if (now() - latest.at > REST_MS) return 0;
    const elapsed = latest.at - first.at;
    if (!(elapsed > 0)) return 0;
    return (first.position - latest.position) / elapsed;
  };
  const begin = (id: number, clientX: number, clientY: number) => {
    if (activeId !== undefined) return false;
    stopFling();
    activeId = id;
    downAt = now();
    startX = clientX;
    startY = clientY;
    lastX = clientX;
    lastY = clientY;
    axis = "";
    remainder = 0;
    samples = [];
    return true;
  };
  /** Whether the drag is this handler's; a `true` is swallowed and prevented. */
  const move = (id: number, clientX: number, clientY: number) => {
    if (id !== activeId) return false;
    if (!axis) {
      // Decided once per gesture, and only once the finger has left the slack
      // — the pixels before that belong to no axis and move nothing. The whole
      // delta from the touch-down is applied when it does commit, so the view
      // stays under the finger rather than lagging it by the slack.
      const sideways = Math.abs(clientX - startX);
      const upright = Math.abs(clientY - startY);
      if (sideways <= AXIS_SLACK && upright <= AXIS_SLACK) return true;
      // Sideways only where there is something to pan to. A screen that fits
      // the phone's width has no columns to reveal, and locking a thumb's
      // diagonal drag onto that axis left the whole gesture moving nothing.
      const canPan = host.scrollWidth - host.clientWidth > PAN_SLACK;
      axis = canPan && sideways > upright ? "x" : "y";
      samples = [{ at: downAt, position: axis === "x" ? startX : startY }];
    }
    const delta = axis === "x" ? lastX - clientX : lastY - clientY;
    lastX = clientX;
    lastY = clientY;
    sample(axis === "x" ? clientX : clientY);
    step(axis, delta);
    return true;
  };
  const end = (id: number, cancelled = false) => {
    if (id !== activeId) return false;
    const along = axis;
    const speed = along && !cancelled ? releaseSpeed() : 0;
    activeId = undefined;
    axis = "";
    samples = [];
    if (along && Math.abs(speed) >= FLING_MIN) fling(along, speed);
    else remainder = 0;
    return true;
  };

  const pointerStart = (event: PointerEvent) => {
    // A pen (the iPad's Pencil) drags like a finger; only a mouse is xterm's.
    if (event.pointerType === "mouse") return;
    if (!begin(event.pointerId, event.clientX, event.clientY)) return;
    // Do not let xterm turn this drag into a terminal mouse gesture. Capture
    // waits for the first move: taking the pointer on the down event would
    // claim every tap, including the ones xterm answers itself.
    event.stopPropagation();
  };
  const pointerMove = (event: PointerEvent) => {
    if (!move(event.pointerId, event.clientX, event.clientY)) return;
    host.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  };
  const pointerEnd = (event: PointerEvent) => {
    if (!end(event.pointerId, event.type === "pointercancel")) return;
    if (host.hasPointerCapture?.(event.pointerId)) host.releasePointerCapture?.(event.pointerId);
    event.stopPropagation();
  };

  const touchAt = (touches: TouchList, identifier: number) => {
    for (let index = 0; index < touches.length; index += 1) {
      const touch = touches.item(index);
      if (touch?.identifier === identifier) return touch;
    }
    return null;
  };
  const touchStart = (event: TouchEvent) => {
    const touch = event.changedTouches.item(0);
    if (!touch || !begin(touch.identifier, touch.clientX, touch.clientY)) return;
    event.stopPropagation();
  };
  const touchMove = (event: TouchEvent) => {
    if (activeId === undefined) return;
    const touch = touchAt(event.touches, activeId);
    if (!touch || !move(touch.identifier, touch.clientX, touch.clientY)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const touchEnd = (event: TouchEvent) => {
    if (activeId === undefined || !touchAt(event.changedTouches, activeId)) return;
    end(activeId, event.type === "touchcancel");
    event.stopPropagation();
  };

  const options: AddEventListenerOptions = { capture: true, passive: false };
  if ("PointerEvent" in window) {
    // A phone fires Touch Events alongside Pointer Events, and stopping the
    // pointer stream does nothing to the touch one. xterm listens for
    // `touchstart`/`touchmove` on its own element and scrolls its viewport by
    // the raw finger delta — so a drag that this handler already turned into
    // `scrollLines` was scrolled a second time by xterm, at a different rate.
    const swallowTouch = (event: TouchEvent) => event.stopPropagation();
    const touchOptions: AddEventListenerOptions = { capture: true, passive: true };
    host.addEventListener("pointerdown", pointerStart, options);
    host.addEventListener("pointermove", pointerMove, options);
    host.addEventListener("pointerup", pointerEnd, options);
    host.addEventListener("pointercancel", pointerEnd, options);
    host.addEventListener("touchstart", swallowTouch, touchOptions);
    host.addEventListener("touchmove", swallowTouch, touchOptions);
    return () => {
      stopFling();
      host.removeEventListener("pointerdown", pointerStart, true);
      host.removeEventListener("pointermove", pointerMove, true);
      host.removeEventListener("pointerup", pointerEnd, true);
      host.removeEventListener("pointercancel", pointerEnd, true);
      host.removeEventListener("touchstart", swallowTouch, true);
      host.removeEventListener("touchmove", swallowTouch, true);
    };
  }
  host.addEventListener("touchstart", touchStart, options);
  host.addEventListener("touchmove", touchMove, options);
  host.addEventListener("touchend", touchEnd, options);
  host.addEventListener("touchcancel", touchEnd, options);
  return () => {
    stopFling();
    host.removeEventListener("touchstart", touchStart, true);
    host.removeEventListener("touchmove", touchMove, true);
    host.removeEventListener("touchend", touchEnd, true);
    host.removeEventListener("touchcancel", touchEnd, true);
  };
}
