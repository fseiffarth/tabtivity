import { describe, expect, it } from "vitest";
import { typedBlindWaitMs, typedLandingCapMs, typedMarks, watchTypedLanding } from "../../lib/agents/typedLanded";

/** A fake clock whose sleep advances it. */
function clock() {
  let t = 0;
  return { now: () => t, sleep: (ms: number) => { t += ms; return Promise.resolve(); }, at: () => t };
}

describe("typedMarks", () => {
  it("reads Codex's placeholder for a long paste, by its code-point count", () => {
    const message = "x".repeat(1199) + "é";
    expect(typedMarks("› [Pasted Content 1200 chars]", message)).toBe(1);
    // The submit keys swallowed into the paste: not this message.
    expect(typedMarks("› [Pasted Content 1202 chars]", message)).toBe(0);
  });

  it("finds a short prompt's tail across the box's wrapping and indent", () => {
    const message = "lorem ipsum dolor sit amet lorem ipsum dolor sit amet end";
    expect(typedMarks("› lorem ipsum dolor sit amet lorem ipsum dolor\n  sit amet end", message)).toBe(1);
    expect(typedMarks("› lorem ipsum dolor sit amet", message)).toBe(0);
  });
});

describe("watchTypedLanding", () => {
  it("resolves once the screen holds one more copy than before the typing", async () => {
    const message = "fix the build please";
    const screens = ["› fix the build please\n• done\n› Ask Codex", "› fix the build please\n• done\n› Ask Codex", "› fix the build please\n• done\n› fix the build please"];
    let reads = 0;
    const c = clock();
    const wait = watchTypedLanding(() => screens[Math.min(reads++, screens.length - 1)], message, c.sleep, c.now);
    await wait();
    // The earlier, identical prompt in view did not count as this one.
    expect(reads).toBeGreaterThanOrEqual(3);
    expect(c.at()).toBeLessThan(typedLandingCapMs(message));
  });

  it("gives up at the cap when the words never show", async () => {
    const c = clock();
    await watchTypedLanding(() => "› Ask Codex", "never drawn", c.sleep, c.now)();
    expect(c.at()).toBeGreaterThanOrEqual(typedLandingCapMs("never drawn"));
  });

  it("waits by length alone while the pane cannot be read", async () => {
    const c = clock();
    const message = "y".repeat(3000);
    await watchTypedLanding(() => null, message, c.sleep, c.now)();
    expect(c.at()).toBeGreaterThanOrEqual(typedBlindWaitMs(message));
    expect(c.at()).toBeLessThan(typedLandingCapMs(message));
  });
});
