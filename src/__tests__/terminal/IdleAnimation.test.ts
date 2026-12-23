import { describe, expect, it } from "vitest";
import { paintsOnlySnow } from "../../lib/terminal/idleAnimation";
import snowFrames from "../fixtures/claude-snow-frames.json";

/** Frames of an idle Claude Code 2.1.356 with `/snow` on, as the PTY sent them. */
describe("paintsOnlySnow", () => {
  it("knows every recorded snow frame, and a digest of several", () => {
    expect(snowFrames.filter((frame) => !paintsOnlySnow(frame))).toEqual([]);
    expect(paintsOnlySnow(snowFrames.join(""))).toBe(true);
  });

  it("leaves the agent's own output alone", () => {
    expect(paintsOnlySnow("")).toBe(false);
    expect(paintsOnlySnow("\x1b[10;1H\x1b[38;5;174m✻\x1b[m")).toBe(false);
    expect(paintsOnlySnow("✻ Thinking… (3s)")).toBe(false);
    expect(paintsOnlySnow(`${snowFrames[0]}\x1b[4;1H* a list item`)).toBe(false);
  });
});
