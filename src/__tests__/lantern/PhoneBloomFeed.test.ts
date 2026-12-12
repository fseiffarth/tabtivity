/**
 * What the phone's bloom shows of its tab (`bloomFeed`), pure: the ring of
 * changed and sent files around the lamp, and the chat card's turns.
 */
import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { BLOOM_PETAL } from "../../../mobile-web/src/components/lantern/bloom";
import { chatTurns, ORBIT_ANGLES, orbitSlots, orbitVector, turnKeys } from "../../../mobile-web/src/components/lantern/bloomFeed";

const PETAL_ANGLE = { top: 0, right: 90, bottom: 180, left: 270 } as const;

describe("the bloom's file ring", () => {
  it("puts changed files on the right and sent ones on the left, newest nearest 12", () => {
    const slots = orbitSlots(["a.ts", "b.ts"], ["plot.png"]);
    expect(slots.map((slot) => [slot.from, slot.name, slot.angle])).toEqual([
      ["changed", "a.ts", 45],
      ["changed", "b.ts", 72],
      ["sent", "plot.png", 315],
    ]);
  });

  it("shows four a side, the fourth counting the rest", () => {
    const slots = orbitSlots(["1", "2", "3", "4", "5", "6"], ["x", "y", "z", "w"]);
    const changed = slots.filter((slot) => slot.from === "changed");
    expect(changed.map((slot) => slot.name ?? `+${slot.more}`)).toEqual(["1", "2", "3", "+3"]);
    // Exactly four fit without a count.
    expect(slots.filter((slot) => slot.from === "sent").map((slot) => slot.name)).toEqual(["x", "y", "z", "w"]);
  });

  it("keeps every stop clear of the petals at 12, 3, 6 and 9", () => {
    const petals = Object.values(BLOOM_PETAL).map((at) => PETAL_ANGLE[at]);
    for (const angle of [...ORBIT_ANGLES.changed, ...ORBIT_ANGLES.sent]) {
      for (const petal of petals) {
        const apart = Math.min(Math.abs(angle - petal), 360 - Math.abs(angle - petal));
        expect(apart).toBeGreaterThanOrEqual(18);
      }
    }
  });

  it("gives unique keys even for two files of one name", () => {
    const keys = orbitSlots(["index.ts", "index.ts"], ["index.ts"]).map((slot) => slot.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("turns an angle into a downward-y unit vector", () => {
    expect(orbitVector(0)).toEqual({ x: 0, y: -1 });
    expect(orbitVector(90)).toEqual({ x: 1, y: 0 });
    expect(orbitVector(270)).toEqual({ x: -1, y: 0 });
  });
});

describe("the bloom's chat card", () => {
  const entry = (kind: TranscriptEntry["kind"], text: string, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({ kind, text, ...extra });

  it("keeps every prompt and answer, oldest first", () => {
    const entries = [
      entry("prompt", "one"), entry("answer", "two"), entry("step", "src/a.ts"),
      entry("prompt", "three"), entry("thinking", "hmm"), entry("answer", "four"),
    ];
    expect(chatTurns(entries).map((row) => row.text)).toEqual(["one", "two", "three", "four"]);
  });

  it("leaves out subagents, a question still on screen and empty text", () => {
    const entries = [
      entry("answer", "mine"),
      entry("answer", "theirs", { subagent: "s1" }),
      entry("answer", "  "),
      entry("answer", "Which one?", { blocking: true }),
    ];
    expect(chatTurns(entries).map((row) => row.text)).toEqual(["mine"]);
  });

  it("keeps a turn's key when earlier ones are read in, twins included", () => {
    const late = [entry("prompt", "go on"), entry("answer", "done", { at: "2026-12-12T10:00:00Z" })];
    const more = [entry("prompt", "go on"), entry("answer", "first", { at: "2026-12-12T09:00:00Z" }), ...late];
    const keys = turnKeys(more);
    expect(keys.slice(-2)).toEqual(turnKeys(late));
    expect(new Set(keys).size).toBe(4);
  });
});
