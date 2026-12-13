/**
 * The desktop chrome's pure model (plan step B): the project lamp's roll-up,
 * the Quay's cards and count, the bloom's petals, the Beam's scopes, the
 * Tide's scrub and the Threads / Surfacing geometry.
 */
import { describe, expect, it } from "vitest";

import { beamInput, beamScopes, parseBeam } from "../../lib/lantern/beam";
import { BLOOM_ORDER, bloomActions, bloomMoved, isBloomKey, petalOffset } from "../../lib/lantern/bloom";
import { newlySurfaced, quayCards, quayCount, quayHide, quayHideKey, quayPrimary, quayUnhidden, quayVisible } from "../../lib/lantern/quay";
import { rollupLantern } from "../../lib/lantern/rollup";
import { centreInside, centreOf, flipFrom, pointsAlong, threadCurve, visibleBox } from "../../lib/lantern/threadLayout";
import { tideChipTarget, tideCounts, tideHourTicks, tidePercent, tidePillAnchor, tideStep } from "../../lib/lantern/tideScrub";
import { TIDE_AHEAD_MS, TIDE_PAST_MS } from "../../lib/lantern/tide";

describe("rollupLantern", () => {
  it("speaks for the most urgent tab, the strip's order breaking ties", () => {
    expect(
      rollupLantern([
        { state: "working", cli: "codex" },
        { state: "question", cli: "claude" },
        { state: "question", cli: "gemini" },
      ]),
    ).toEqual({ state: "question", cli: "claude" });
    expect(rollupLantern([{ state: "done", cli: "a" }, { state: "interrupted", cli: "b" }])?.cli).toBe("b");
    expect(rollupLantern([{ state: "shell-busy", cli: "shell" }, { state: "idle", cli: "claude" }])?.state).toBe("shell-busy");
  });

  it("shows an idle agent but no lamp for nothing or for idle shells only", () => {
    expect(rollupLantern([])).toBeNull();
    expect(rollupLantern([{ state: "shell-idle", cli: "shell" }])).toBeNull();
    expect(rollupLantern([{ state: "shell-idle", cli: "shell" }, { state: "idle", cli: "codex" }])?.cli).toBe("codex");
  });
});

describe("the Quay", () => {
  const item = (id: string, at?: number) => ({ id, at, item: id });

  it("orders alerts, questions, approvals, markup, finished; oldest first within a kind", () => {
    const cards = quayCards({
      unseen: [item("u1", 1)],
      asking: [item("a2", 20), item("a1", 10)],
      agentAsks: [item("q1", 15)],
      schedule: [item("s1", 5)],
      push: [item("p1")],
      markup: [item("m1", 2)],
      interrupted: [item("i1", 30)],
      alerts: [item("x1", 40)],
    });
    expect(cards.map((card) => card.id)).toEqual(["i1", "x1", "a1", "q1", "a2", "s1", "p1", "m1", "u1"]);
    expect(cards.map((card) => card.kind)).toEqual([
      "alert", "alert", "question", "question", "question", "approval", "approval", "markup", "finished",
    ]);
    expect(cards[0].group).toBe("interrupted");
  });

  it("counts what waits apart from alerts and unseen turns", () => {
    const cards = quayCards({ asking: [item("a")], schedule: [item("s")], alerts: [item("x")], unseen: [item("u"), item("v")] });
    expect(quayCount(cards)).toEqual({ waiting: 2, alerts: 1, finished: 2 });
    expect(quayCount([])).toEqual({ waiting: 0, alerts: 0, finished: 0 });
  });

  it("shows the first five and counts the rest for +N more", () => {
    expect(quayVisible([1, 2, 3, 4, 5, 6, 7])).toEqual({ shown: [1, 2, 3, 4, 5], more: 2 });
    expect(quayVisible([1, 2])).toEqual({ shown: [1, 2], more: 0 });
  });

  it("hides a card until it starts waiting again", () => {
    const hidden = quayHide([], quayHideKey(item("unseen:p", 10)));
    expect(quayUnhidden([item("unseen:p", 10), item("asking:q", 5)], hidden)).toEqual({ cards: [item("asking:q", 5)], hidden: 1 });
    // The same tab finishing again later is a new card.
    expect(quayUnhidden([item("unseen:p", 20)], hidden)).toEqual({ cards: [item("unseen:p", 20)], hidden: 0 });
    // A card with no time is hidden by its id alone.
    expect(quayUnhidden([item("alert:x")], quayHide([], quayHideKey(item("alert:x"))))).toEqual({ cards: [], hidden: 1 });
  });

  it("keeps the hidden keys deduplicated and capped", () => {
    expect(quayHide(["a", "b"], "a")).toEqual(["b", "a"]);
    expect(quayHide(["a", "b", "c"], "d", 3)).toEqual(["b", "c", "d"]);
  });

  it("gives each chip one action, falling back to its whole card", () => {
    expect(quayPrimary("asking", { tab: true })).toBe("answer");
    expect(quayPrimary("agentAsks", { tab: true })).toBe("answer");
    expect(quayPrimary("interrupted", { tab: true, continuable: true })).toBe("continue");
    expect(quayPrimary("interrupted", { tab: true })).toBe("open");
    expect(quayPrimary("schedule", { tab: true })).toBe("review");
    expect(quayPrimary("push", { tab: false })).toBe("review");
    expect(quayPrimary("markup", { tab: false })).toBe("review");
    expect(quayPrimary("unseen", { tab: true })).toBe("open");
    expect(quayPrimary("unseen", { tab: false })).toBeNull();
    expect(quayPrimary("alerts", { tab: false, openable: true })).toBe("open");
    expect(quayPrimary("alerts", { tab: false, openable: false })).toBeNull();
  });

  it("surfaces only cards that arrived after the first reading", () => {
    expect(newlySurfaced(null, [{ id: "a" }])).toEqual([]);
    expect(newlySurfaced(new Set(["a"]), [{ id: "a" }, { id: "b" }])).toEqual(["b"]);
  });
});

describe("the bloom", () => {
  it("always offers the four petals in clock order, each enabled by its own rule", () => {
    const asking = bloomActions({ state: "question", working: false, canHandoff: true });
    expect(asking.map((a) => a.id)).toEqual(["answer", "open", "stop", "continue"]);
    expect(asking.map((a) => a.enabled)).toEqual([true, true, false, true]);
    const working = bloomActions({ state: "working", working: true, canHandoff: true });
    expect(working.map((a) => a.enabled)).toEqual([false, true, true, false]);
    const shell = bloomActions({ state: "shell-idle", working: false, canHandoff: false });
    expect(shell.map((a) => a.enabled)).toEqual([false, true, false, false]);
  });

  it("puts Answer at 12, Open at 3, Stop at 6 and Continue at 9 o'clock", () => {
    expect(BLOOM_ORDER.map((id) => petalOffset(id, 50))).toEqual([
      { x: 0, y: -50 },
      { x: 50, y: 0 },
      { x: 0, y: 50 },
      { x: -50, y: 0 },
    ]);
  });

  it("reads a press that travels as a drag and the context keys as a bloom", () => {
    expect(bloomMoved({ x: 0, y: 0 }, { x: 3, y: 3 })).toBe(false);
    expect(bloomMoved({ x: 0, y: 0 }, { x: 8, y: 0 })).toBe(true);
    expect(isBloomKey({ key: "ContextMenu" })).toBe(true);
    expect(isBloomKey({ key: "F10", shiftKey: true })).toBe(true);
    expect(isBloomKey({ key: "F10" })).toBe(false);
    expect(isBloomKey({ key: "Enter" })).toBe(false);
  });
});

describe("the Beam's scopes", () => {
  const lantern = { lantern: true, ask: true };
  const classic = { lantern: false, ask: true };

  it("reads all four prefixes under Lantern", () => {
    expect(parseBeam("#main.tex", lantern)).toEqual({ scope: "files", query: "main.tex" });
    expect(parseBeam("@ claude", lantern)).toEqual({ scope: "tabs", query: "claude" });
    expect(parseBeam(">split", lantern)).toEqual({ scope: "actions", query: "split" });
    expect(parseBeam("?how do I sync", lantern)).toEqual({ scope: "ask", query: "how do I sync" });
    expect(parseBeam("  thesis ", lantern)).toEqual({ scope: "all", query: "thesis" });
  });

  it("keeps Classic to its own two prefixes", () => {
    expect(parseBeam(">split", classic)).toEqual({ scope: "all", query: ">split" });
    expect(parseBeam("?x", classic)).toEqual({ scope: "all", query: "?x" });
    expect(parseBeam("#a", classic).scope).toBe("files");
    expect(beamScopes(classic)).toEqual(["all", "files", "tabs"]);
  });

  it("offers ? only with the assistant on", () => {
    expect(beamScopes({ lantern: true, ask: false })).toEqual(["all", "files", "tabs", "actions"]);
    expect(parseBeam("?x", { lantern: true, ask: false })).toEqual({ scope: "all", query: "?x" });
  });

  it("puts a picked chip's prefix in front of the query", () => {
    expect(beamInput("actions", "split")).toBe(">split");
    expect(beamInput("all", "split")).toBe("split");
    expect(parseBeam(beamInput("ask", "why"), lantern)).toEqual({ scope: "ask", query: "why" });
  });
});

describe("the Tide scrub", () => {
  const now = 1_000_000_000_000;
  const events = [{ at: now - 3_000, past: true }, { at: now - 1_000, past: true }, { at: now + 1_000, past: false }];

  it("steps from Now to the newest past event or the first one ahead", () => {
    expect(tideStep(events, null, -1, now)).toBe(1);
    expect(tideStep(events, null, 1, now)).toBe(2);
    expect(tideStep(events, null, -2, now)).toBe(0);
  });

  it("steps event to event and stays on the ends", () => {
    expect(tideStep(events, 1, -1, now)).toBe(0);
    expect(tideStep(events, 0, -1, now)).toBe(0);
    expect(tideStep(events, 2, 1, now)).toBe(2);
    expect(tideStep(events, 1, 0, now)).toBe(1);
  });

  it("stays at Now with nothing on that side", () => {
    const past = events.slice(0, 2);
    expect(tideStep(past, null, 1, now)).toBeNull();
    expect(tideStep(events.slice(2), null, -1, now)).toBeNull();
    expect(tideStep([], null, -1, now)).toBeNull();
  });

  it("places times on the strip, clamped to its ends", () => {
    expect(tidePercent(now, now)).toBeCloseTo((TIDE_PAST_MS / (TIDE_PAST_MS + TIDE_AHEAD_MS)) * 100, 1);
    expect(tidePercent(now - TIDE_PAST_MS * 2, now)).toBe(0);
    expect(tidePercent(now + TIDE_AHEAD_MS * 2, now)).toBe(100);
    expect(tidePercent(now, now, { pastMs: 1000, aheadMs: 1000 })).toBe(50);
  });

  it("counts the past and the ahead", () => {
    expect(tideCounts(events)).toEqual({ past: 2, ahead: 1 });
  });

  it("sends a count chip to the nearest event on its side", () => {
    expect(tideChipTarget(events, "past", now)).toBe(1);
    expect(tideChipTarget(events, "ahead", now)).toBe(2);
    expect(tideChipTarget(events.slice(0, 2), "ahead", now)).toBeNull();
    expect(tideChipTarget([], "past", now)).toBeNull();
  });

  it("opens the pick's pill inward at either end of the strip", () => {
    expect(tidePillAnchor(0)).toBe("start");
    expect(tidePillAnchor(11.9)).toBe("start");
    expect(tidePillAnchor(50)).toBe("middle");
    expect(tidePillAnchor(88)).toBe("middle");
    expect(tidePillAnchor(100)).toBe("end");
  });

  it("ticks whole hours inside the window", () => {
    const ticks = tideHourTicks(now, {}, 1);
    expect(ticks.length).toBeGreaterThanOrEqual(17);
    for (const tick of ticks) {
      expect(new Date(tick.at).getMinutes()).toBe(0);
      expect(tick.percent).toBeGreaterThanOrEqual(0);
      expect(tick.percent).toBeLessThanOrEqual(100);
    }
    expect(tideHourTicks(now, {}, 3).every((tick) => new Date(tick.at).getHours() % 3 === 0)).toBe(true);
  });
});

describe("thread and flight geometry", () => {
  it("bows a thread above its two lamps, left to right", () => {
    const curve = threadCurve({ x: 200, y: 40 }, { x: 100, y: 40 }, 12);
    expect(curve.from).toEqual({ x: 100, y: 40 });
    expect(curve.to).toEqual({ x: 200, y: 40 });
    expect(curve.control.x).toBe(150);
    expect(curve.control.y).toBeLessThan(40 - 12);
    expect(curve.d).toBe(`M 100 40 Q 150 ${curve.control.y} 200 40`);
  });

  it("never bows above the ceiling", () => {
    expect(threadCurve({ x: 0, y: 10 }, { x: 900, y: 10 }, 12, 2).control.y).toBe(2);
  });

  it("walks the curve from either end", () => {
    const curve = threadCurve({ x: 0, y: 50 }, { x: 100, y: 50 });
    const forward = pointsAlong(curve, 5);
    expect(forward[0]).toEqual({ x: 0, y: 50 });
    expect(forward[4]).toEqual({ x: 100, y: 50 });
    expect(forward[2].x).toBe(50);
    expect(forward[2].y).toBeLessThan(50);
    const back = pointsAlong(curve, 5, curve.to);
    expect(back[0]).toEqual({ x: 100, y: 50 });
    expect(back[4]).toEqual({ x: 0, y: 50 });
  });

  it("inverts a flight from the tab's lamp to the card's", () => {
    const from = { left: 10, top: 100, width: 20, height: 20 };
    const to = { left: 300, top: 40, width: 20, height: 20 };
    expect(centreOf(from)).toEqual({ x: 20, y: 110 });
    expect(flipFrom(from, to)).toEqual({ dx: -290, dy: 60, scale: 1 });
    expect(flipFrom({ ...from, width: 40, height: 40 }, to).scale).toBe(2);
  });

  it("flies only from a lamp on screen", () => {
    const viewport = { width: 800, height: 600 };
    expect(visibleBox({ left: 10, top: 10, width: 20, height: 20 }, viewport)).toBe(true);
    expect(visibleBox({ left: 10, top: 10, width: 0, height: 0 }, viewport)).toBe(false);
    expect(visibleBox({ left: -40, top: 10, width: 20, height: 20 }, viewport)).toBe(false);
    expect(visibleBox({ left: 900, top: 10, width: 20, height: 20 }, viewport)).toBe(false);
  });

  it("keeps a lamp only while its centre is inside its strip", () => {
    const strip = { left: 100, top: 0, width: 200, height: 40 };
    expect(centreInside({ left: 285, top: 10, width: 20, height: 20 }, strip)).toBe(true);
    expect(centreInside({ left: 295, top: 10, width: 20, height: 20 }, strip)).toBe(false);
    expect(centreInside({ left: 80, top: 10, width: 20, height: 20 }, strip)).toBe(false);
  });
});
