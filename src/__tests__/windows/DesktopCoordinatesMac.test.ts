/**
 * macOS has no physical desktop grid: Tauri scales the pointer by the primary
 * screen and each window by its own. Here a 1440 pt wide Retina laptop (2x, the
 * primary) with a 1x screen on its right; every reading must come back in points.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { cursorPosition, primaryMonitor } from "@tauri-apps/api/window";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import {
  clientToPhys,
  desktopCursor,
  desktopPosition,
  physToClient,
  pointInOuter,
  snapshotFrame,
  startCursorPoll,
  windowRect,
} from "../../lib/window/coords";
import { startBoundsStream } from "../../lib/window/boundsStream";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => false) }));
vi.mock("../../lib/platform", async (original) => ({
  ...(await original<object>()),
  IS_LINUX: false,
  IS_MAC: true,
  PLATFORM: "macos",
}));
vi.mock("@tauri-apps/api/window", () => ({
  cursorPosition: vi.fn(),
  primaryMonitor: vi.fn(),
  getCurrentWindow: vi.fn(),
}));

/** A window as Tauri reports it: points times its own scale. */
const win = (scale: number, [x, y, w, h]: number[], title = 28) =>
  ({
    outerPosition: async () => ({ x: x * scale, y: y * scale }),
    innerPosition: async () => ({ x: x * scale, y: (y + title) * scale }),
    outerSize: async () => ({ width: w * scale, height: h * scale }),
    innerSize: async () => ({ width: w * scale, height: (h - title) * scale }),
    scaleFactor: async () => scale,
  }) as never;

const cursorAt = (x: number, y: number) =>
  vi.mocked(cursorPosition).mockResolvedValue({ x: x * 2, y: y * 2 } as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(primaryMonitor).mockResolvedValue({ scaleFactor: 2 } as never);
});

it("finds the pointer in a window on either screen", async () => {
  const laptop = await snapshotFrame(win(2, [100, 50, 800, 600]));
  const projector = await snapshotFrame(win(1, [1500, 50, 800, 600]));

  cursorAt(1600, 178);
  const p = await desktopCursor();
  expect(p).toEqual({ x: 1600, y: 178 });
  expect(pointInOuter(projector, p)).toBe(true);
  expect(pointInOuter(laptop, p)).toBe(false);
  // A CSS px is a point, whatever the screen.
  expect(physToClient(projector, p)).toEqual({ x: 100, y: 100 });
  expect(clientToPhys(laptop, { x: 10, y: 10 })).toEqual({ x: 110, y: 88 });
});

it("places a window in points", () => {
  const at = desktopPosition({ x: 1500.4, y: 20.6 });
  expect(at).toBeInstanceOf(LogicalPosition);
  expect(at).toMatchObject({ x: 1500, y: 21 });
});

it("saves the same rect for a window whichever screen it was read on", async () => {
  const rect = [1500, 50, 800, 600];
  await expect(windowRect(win(1, rect), "outer")).resolves.toEqual({ x: 1500, y: 50, w: 800, h: 600 });
  await expect(windowRect(win(2, rect), "outer")).resolves.toEqual({ x: 1500, y: 50, w: 800, h: 600 });
  await expect(windowRect(win(2, rect), "inner")).resolves.toEqual({ x: 1500, y: 50, w: 800, h: 572 });
});

it("looks the primary screen up once per poll", async () => {
  vi.useFakeTimers();
  cursorAt(30, 40);
  const ticks: unknown[] = [];
  const stop = startCursorPoll((p) => ticks.push(p));
  await vi.advanceTimersByTimeAsync(100);
  stop();
  vi.useRealTimers();
  expect(ticks.length).toBeGreaterThan(2);
  expect(ticks[0]).toEqual({ x: 30, y: 40 });
  expect(primaryMonitor).toHaveBeenCalledOnce();
});

it("streams a popout's rect from the window, not from payloads of two scales", async () => {
  vi.useFakeTimers();
  let moved: ((e: { payload: { x: number; y: number } }) => void) | undefined;
  const emitted: unknown[] = [];
  const stop = startBoundsStream(
    {
      ...(win(1, [1500, 50, 800, 600]) as object),
      isVisible: async () => true,
      isFullscreen: async () => false,
      isMinimized: async () => false,
      onMoved: async (h: typeof moved) => {
        moved = h;
        return () => {};
      },
      onResized: async () => () => {},
    } as never,
    (b) => emitted.push(b),
  );
  await vi.advanceTimersByTimeAsync(0);
  // Sent while the window still had the laptop's scale.
  moved?.({ payload: { x: 3000, y: 100 } });
  await vi.advanceTimersByTimeAsync(400);
  stop();
  vi.useRealTimers();
  expect(emitted).toEqual([{ x: 1500, y: 50, w: 800, h: 572 }]);
});
