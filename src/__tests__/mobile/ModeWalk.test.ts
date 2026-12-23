import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { modeChoices, walkToMode, type ModeReading } from "../../../mobile-web/src/terminal/agentModes";
import { sessionStatus } from "../../../mobile-web/src/terminal/statusLine";

/** A session cycling `frames` on Shift+Tab, its redraw seen `delay` ms later. */
function session(frames: readonly (ModeReading | null)[], delay = 0) {
  let at = 0;
  let seen = frames[0];
  let presses = 0;
  return {
    read: () => seen,
    press: () => {
      presses += 1;
      at = (at + 1) % frames.length;
      const frame = frames[at];
      setTimeout(() => { seen = frame; }, delay);
      return true;
    },
    at: () => at,
    presses: () => presses,
  };
}

async function walk(label: string, value: string, on: ReturnType<typeof session>, live = () => true) {
  const outcome = walkToMode({ choices: modeChoices(undefined, label), value, read: on.read, press: on.press, live });
  await vi.advanceTimersByTimeAsync(30_000);
  return outcome;
}

const AGY = "Google Antigravity";
const CLAUDE = [{}, { mode: "accept edits" }, { mode: "plan" }, { mode: "auto" }];

describe("the permission-mode walk", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("reaches Auto on a phone-wide Antigravity pane, whose footer has no room for the mode", async () => {
    const frame = (box: string) => sessionStatus([{ text: box }, { text: "? for shortcuts" }], AGY);
    const on = session([
      frame("> Plan mode: research & plan onl..."),
      frame("> Accept-edits mode: file edits ..."),
      frame("> Auto mode: edits & safe comman..."),
    ]);
    expect(await walk(AGY, "auto", on)).toBe("reached");
    expect(on.presses()).toBe(2);
  });

  it("waits for a redraw slower than the settle instead of overshooting", async () => {
    const on = session(CLAUDE, 900);
    expect(await walk("Claude", "plan", on)).toBe("reached");
    expect(on.presses()).toBe(2);
    expect(on.at()).toBe(2);
  });

  it("ends a lap without the mode back where it started, from a silent mode too", async () => {
    const on = session(CLAUDE);
    expect(await walk("Claude", "bypass permissions", on)).toBe("failed");
    expect(on.at()).toBe(0);
    expect(on.presses()).toBe(4);
  });

  it("does not take a half-drawn frame for the silent mode it started in", async () => {
    const on = session([{}, { mode: "accept edits" }, { mode: "plan" }]);
    // The second press's redraw: the mode line goes at once, its new word 500 ms later.
    let blankUntil = 0;
    const press = () => {
      const sent = on.press();
      if (on.at() === 2) blankUntil = Date.now() + 500;
      return sent;
    };
    const flicker = { ...on, press, read: () => (Date.now() < blankUntil ? {} : on.read()) };
    expect(await walk("Claude", "plan", flicker)).toBe("reached");
    expect(on.at()).toBe(2);
  });

  it("stops when the sheet closes and presses nothing when already there", async () => {
    const closed = session(CLAUDE);
    expect(await walk("Claude", "auto", closed, () => false)).toBe("stopped");
    expect(closed.presses()).toBe(1);
    const there = session(CLAUDE);
    expect(await walk("Claude", "default", there)).toBe("reached");
    expect(there.presses()).toBe(0);
  });
});
