/**
 * #42: canonical cross-window coordinate space for the detached drag-drop system.
 *
 * THE CANONICAL SPACE IS PHYSICAL DESKTOP PIXELS. Five of the six Tauri geometry
 * primitives the drag pipeline uses (`cursorPosition`, `outerPosition`,
 * `outerSize`, `innerPosition`, `setPosition`) are physical and live in
 * one global desktop frame, so we standardise on physical and ELIMINATE the only
 * platform-divergent quantity — DOM `screenX/screenY`, whose units differ between
 * WebKitGTK (Linux), WebView2 (Windows), and WKWebView (macOS) under DPI scaling.
 *
 * Why physical and not "logical desktop px" (the old implicit convention)? Logical
 * desktop px is ill-defined under mixed-DPI multi-monitor: it divides a global
 * cursor by one window's scale and subtracts another window's origin divided by a
 * DIFFERENT scale. Physical has no such ambiguity — each window converts physical
 * → its-own-client px AT THE LEAF, dividing by ITS OWN scale, the only DPI-correct
 * place to divide. At the common `scaleFactor == 1` (e.g. the dev Linux box)
 * physical == logical, so adopting physical changes nothing observable there.
 * Native Wayland exposes no desktop coordinates; the capability guard below
 * refuses its dummy readings. Local tab gestures must use DOM client coordinates.
 *
 * macOS is the exception: its desktop has no physical grid. The global space is
 * logical points, and Tauri multiplies each reading by a scale of its own — the
 * pointer by the primary screen's, a window's rect by that window's — so with a
 * Retina and a 1x screen two "physical" readings of one spot differ. There every
 * reading is taken back to POINTS as it comes in (`toShared`) and positions go
 * out as points (`desktopPosition`); a frame then has scale 1, a point being a
 * CSS px. The Rust half is `services::desktop_space`; everything between the two,
 * saved rects included, only ever sees this one space.
 */
import { cursorPosition, getCurrentWindow, primaryMonitor } from "@tauri-apps/api/window";
import { LogicalPosition, PhysicalPosition } from "@tauri-apps/api/dpi";
import type { Window } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { IS_LINUX } from "../platform";
import { isMacApp } from "./macApp";

// A native Wayland window has no global origin, and tao's cursorPosition returns
// a successful dummy (0, 0). Never feed those values into cross-window hit tests.
// Older backends cannot answer: keep local dragging available and decline global
// geometry on Linux until the user deliberately restarts into the updated binary.
let coordinateSupport: Promise<boolean> | undefined;
export function desktopCoordinatesSupported(): Promise<boolean> {
  return coordinateSupport ??= IS_LINUX
    ? invoke<boolean>("desktop_coordinates_supported").then((supported) => supported === true).catch(() => false)
    : Promise.resolve(true);
}

async function requireDesktopCoordinates() {
  if (!(await desktopCoordinatesSupported())) throw new Error("Desktop coordinates unavailable");
}

/** `v`, which Tauri reported with `scale`, in the canonical space. */
const toShared = (v: number, scale: number): number => (isMacApp() ? v / (scale || 1) : v);

/** A canonical point, in the unit `setPosition` places a window with. */
export const desktopPosition = (p: PhysPoint): PhysicalPosition | LogicalPosition =>
  isMacApp()
    ? new LogicalPosition(Math.round(p.x), Math.round(p.y))
    : new PhysicalPosition(Math.round(p.x), Math.round(p.y));

/** A point in physical desktop px (the canonical cross-window space; points on
 *  macOS, as everything named `phys` here). */
export interface PhysPoint {
  x: number;
  y: number;
}
/** A point in a window's own CSS/client px (its `getBoundingClientRect` space). */
export interface ClientPoint {
  x: number;
  y: number;
}

/**
 * A window's geometry snapshot, captured ONCE at gesture start (a window doesn't
 * move/rescale mid-gesture for our purposes — and when it does, the dock-back
 * follow re-snapshots). All `*Phys` fields are physical desktop px.
 */
export interface WindowFrame {
  /** Client-area (content) top-left, physical px. The ONLY origin used to map a
   *  cursor into this window's client px — never `outerPhys`, so an invisible
   *  frame/shadow (Windows) or title-bar area (macOS) can't skew the mapping. */
  innerPhys: PhysPoint;
  /** Window top-left INCLUDING the frame, physical px. Used only for the outer
   *  AABB hit-test (is the cursor over this window at all). */
  outerPhys: PhysPoint;
  /** Outer window size, physical px. */
  outerSize: { w: number; h: number };
  /** Canonical units per client px: the window's scale factor; 1 on macOS. */
  scale: number;
}

/**
 * Snapshot a window's frame. Reads `innerPosition`, `outerPosition`, `outerSize`,
 * and `scaleFactor` (all permitted via `core:default` — no capability change).
 * Defaults to the current window.
 */
export async function snapshotFrame(win: Window = getCurrentWindow()): Promise<WindowFrame> {
  await requireDesktopCoordinates();
  const [inner, outer, size, scale] = await Promise.all([
    win.innerPosition(),
    win.outerPosition(),
    win.outerSize(),
    win.scaleFactor(),
  ]);
  const at = (v: number) => toShared(v, scale);
  return {
    innerPhys: { x: at(inner.x), y: at(inner.y) },
    outerPhys: { x: at(outer.x), y: at(outer.y) },
    outerSize: { w: at(size.width), h: at(size.height) },
    scale: isMacApp() ? 1 : scale || 1,
  };
}

/** `win`'s outer position with its outer or inner size, in the canonical space:
 *  a rect to save and place it at again. */
export async function windowRect(
  win: Pick<Window, "outerPosition" | "outerSize" | "innerSize" | "scaleFactor">,
  which: "outer" | "inner",
): Promise<{ x: number; y: number; w: number; h: number }> {
  const [pos, size, scale] = await Promise.all([
    win.outerPosition(),
    which === "outer" ? win.outerSize() : win.innerSize(),
    isMacApp() ? win.scaleFactor() : 1,
  ]);
  const at = (v: number) => (isMacApp() ? Math.round(toShared(v, scale)) : v);
  return { x: at(pos.x), y: at(pos.y), w: at(size.width), h: at(size.height) };
}

/** physical desktop px → this window's client CSS px. Uses `innerPhys` (NOT
 *  `outerPhys`), so the frame/title-bar offset never enters the mapping. */
export const physToClient = (f: WindowFrame, p: PhysPoint): ClientPoint => ({
  x: (p.x - f.innerPhys.x) / f.scale,
  y: (p.y - f.innerPhys.y) / f.scale,
});

/** this window's client CSS px → physical desktop px. Valid for points OUTSIDE
 *  the viewport too (pure linear extrapolation), so it can seed a gesture from a
 *  DOM `clientX/clientY` that began inside the window. */
export const clientToPhys = (f: WindowFrame, c: ClientPoint): PhysPoint => ({
  x: f.innerPhys.x + c.x * f.scale,
  y: f.innerPhys.y + c.y * f.scale,
});

/** Is the physical point inside this window's OUTER rect? Pure AABB, no scale
 *  involved (both operands are physical). */
export const pointInOuter = (f: WindowFrame, p: PhysPoint): boolean =>
  p.x >= f.outerPhys.x &&
  p.x <= f.outerPhys.x + f.outerSize.w &&
  p.y >= f.outerPhys.y &&
  p.y <= f.outerPhys.y + f.outerSize.h;

/** The scale `cursorPosition` was multiplied by: the primary screen's, wherever
 *  the pointer is. Only macOS has to undo it. */
export const cursorScale = async (): Promise<number> =>
  isMacApp() ? await primaryMonitor().then((m) => m?.scaleFactor ?? 1, () => 1) : 1;

/** The OS cursor in physical desktop px (`cursorPosition` is already physical and
 *  is the proven cross-platform position source for the dock-back path). `scale`
 *  spares a poll the screen lookup per tick. */
export const desktopCursor = async (scale: Promise<number> = cursorScale()): Promise<PhysPoint> => {
  await requireDesktopCoordinates();
  const [p, s] = await Promise.all([cursorPosition(), scale]);
  return { x: toShared(p.x, s), y: toShared(p.y, s) };
};

/**
 * Poll `cursorPosition()` every ~16ms and report each reading (physical px). This
 * is the SOURCE OF TRUTH for cross-window position: DOM pointer events don't
 * reliably cross OS window boundaries (WebKitGTK) and report divergent units
 * (WebView2/WKWebView), whereas `cursorPosition()` is desktop-global and physical
 * on every engine. Returns a stop function. Uses `setInterval` (NOT rAF — must
 * keep firing while the source window is unfocused) with a re-entrancy guard so a
 * slow `cursorPosition()` await can't overlap itself.
 */
export function startCursorPoll(onTick: (p: PhysPoint) => void): () => void {
  let stopped = false;
  let inFlight = false;
  const scale = cursorScale();
  const id = window.setInterval(() => {
    if (inFlight) return;
    inFlight = true;
    void desktopCursor(scale)
      .then((p) => {
        if (!stopped) onTick({ x: p.x, y: p.y });
      })
      .catch(() => {})
      .finally(() => {
        inFlight = false;
      });
  }, 16);
  return () => {
    stopped = true;
    window.clearInterval(id);
  };
}
