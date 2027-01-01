/**
 * The desktop chrome's pure model (plan step B): the project lamp's roll-up,
 * the Quay's cards and count, the bloom's petals, the Beam's scopes and the
 * Threads / Surfacing geometry.
 */
import { describe, expect, it } from "vitest";

import { beamInput, beamScopes, parseBeam } from "../../lib/lantern/beam";
import { BLOOM_ORDER, bloomActions, bloomCentre, bloomMoved, isBloomKey, petalOffset } from "../../lib/lantern/bloom";
import { newlySurfaced, quayCards, quayCount, quayHide, quayHideKey, quayPrimary, quayUnhidden, quayVisible } from "../../lib/lantern/quay";
import { rollupLantern } from "../../lib/lantern/rollup";
import { centreInside, centreOf, flipFrom, layoutRails, RAIL_PORT, RAIL_STEP, RAIL_TOP, railChevron, railPointsAlong, visibleBox } from "../../lib/lantern/threadLayout";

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

  it("moves inward at every window edge and stays on the lamp elsewhere", () => {
    const reach = { left: 130, right: 112, top: 79, bottom: 112 };
    const view = { width: 1000, height: 800 };
    expect(bloomCentre({ x: 500, y: 400 }, reach, view)).toEqual({ x: 500, y: 400 });
    expect(bloomCentre({ x: 20, y: 50 }, reach, view)).toEqual({ x: 138, y: 87 });
    expect(bloomCentre({ x: 990, y: 790 }, reach, view)).toEqual({ x: 880, y: 680 });
    expect(bloomCentre({ x: 50, y: 50 }, reach, { width: 150, height: 100 })).toEqual({ x: 138, y: 87 });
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

describe("thread and flight geometry", () => {
  const lamp = (x: number, y = 30) => ({ left: x - 6, top: y - 6, width: 12, height: 12 });
  const input = (key: string, ax: number, bx: number, ids = [`l${ax}`, `l${bx}`], base = 50) => ({
    key,
    a: { id: ids[0], box: lamp(ax) },
    b: { id: ids[1], box: lamp(bx) },
    base,
  });

  it("drops a rail from both lamps to a lane under the strip", () => {
    const [rail] = layoutRails([input("ab", 200, 100)]);
    expect(rail.lane).toBe(0);
    expect(rail.y).toBe(50 + RAIL_TOP);
    expect(rail.aTip).toEqual({ x: 200, y: 37 });
    expect(rail.bTip).toEqual({ x: 100, y: 37 });
    expect(rail.d).toBe("M 100 37 V 51 Q 100 54 103 54 H 197 Q 200 54 200 51 V 37");
    expect(railChevron(rail.bTip, rail.y)).toBe("M 97.4 40.6 L 100 37.6 L 102.6 40.6");
  });

  it("runs nested spans nearer the tabs, so they never cross", () => {
    const rails = layoutRails([input("outer", 0, 300), input("inner", 100, 200), input("apart", 400, 500)]);
    const lane = (key: string) => rails.find((r) => r.key === key)?.lane;
    expect([lane("inner"), lane("outer"), lane("apart")]).toEqual([0, 1, 0]);
    expect(rails.find((r) => r.key === "outer")?.y).toBe(50 + RAIL_TOP + RAIL_STEP);
  });

  it("gives each rail at a shared lamp its own port, the shallower lane outermost", () => {
    // Three rails arrive at the lamp at 600 from the left: lane 0 takes the left port.
    const rails = layoutRails([
      input("near", 500, 600, ["l500", "c"]),
      input("mid", 300, 600, ["l300", "c"]),
      input("far", 100, 600, ["l100", "c"]),
    ]);
    const tip = (key: string) => rails.find((r) => r.key === key)?.bTip.x;
    expect([tip("near"), tip("mid"), tip("far")]).toEqual([600 - RAIL_PORT, 600, 600 + RAIL_PORT]);
  });

  it("joins a lamp below the lane from above, the chevron pointing down", () => {
    const [rail] = layoutRails([{ key: "rows", a: { id: "a", box: lamp(100) }, b: { id: "b", box: lamp(300, 200) }, base: 50 }]);
    expect(rail.bTip).toEqual({ x: 300, y: 193 });
    expect(railChevron(rail.bTip, rail.y)).toBe("M 297.4 189.4 L 300 192.4 L 302.6 189.4");
  });

  it("walks the rail from either end", () => {
    const [rail] = layoutRails([input("ab", 0, 100)]);
    const forward = railPointsAlong(rail, 5);
    expect(forward[0]).toEqual(rail.aTip);
    expect(forward[4]).toEqual(rail.bTip);
    expect(forward[2]).toEqual({ x: 50, y: rail.y });
    expect(railPointsAlong(rail, 5, "b")[0]).toEqual(rail.bTip);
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
