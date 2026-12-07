/**
 * The rounds list, the pure half (`docs/markup_usability_plan.md` step 4):
 * a new Submit moves the round before it into the list, and decides which
 * undo the new round holds — its own, or the one of a round it overlapped.
 */
import { describe, expect, it } from "vitest";

import {
  canUndo, canUndoPast, MAX_PAST_ROUNDS, pastHoldsUndo, pastRoundState, stackRound, startRound, stepRound, SETTLE_MS, undoLogIds, undonePast,
  type PastRound, type Round, type RoundUndo,
} from "../../../mobile-web/src/markup/submitState";

const undoOf = (n: number): RoundUndo => ({ id: `u${n}`, state: "ready", logId: `r${n}` });
/** A round the agent worked on and finished; `null` = a `list` round, no undo. */
const finished = (n: number, undo: RoundUndo | null = undoOf(n)): Round => {
  let round = startRound(false, 1000 * n, false, undo ?? undefined, `r${n}`);
  round = stepRound(round, "working", 1000 * n + 10);
  round = stepRound(round, "idle", 1000 * n + 20);
  return stepRound(round, "idle", 1000 * n + 20 + SETTLE_MS);
};
/** A round the agent is still working on. */
const working = (n: number, undo: RoundUndo | null = undoOf(n)): Round => stepRound(startRound(false, 1000 * n, false, undo ?? undefined, `r${n}`), "working", 1000 * n + 10);

describe("markup rounds list · a new Submit over the round before it", () => {
  it("leaves the list alone when no round was out", () => {
    expect(stackRound([], null, { logId: "r1", undo: undoOf(1) })).toEqual({ past: [], undo: undoOf(1) });
  });

  it("lists a finished round with its own undo, and the new round keeps its own", () => {
    const { past, undo } = stackRound([], finished(1), { logId: "r2", undo: undoOf(2) });
    expect(past).toEqual([{ logId: "r1", sentAt: 1000, finished: true, undo: undoOf(1) }]);
    expect(undo).toEqual(undoOf(2));
    expect(pastRoundState(past[0])).toBe("finished");
  });

  it("joins a round still under way into the new one: one undo for both, the earlier snapshot", () => {
    const { past, undo } = stackRound([], working(1), { logId: "r2", undo: undoOf(2) });
    expect(past).toEqual([{ logId: "r1", sentAt: 1000, finished: false, joined: true }]);
    // The new round's own snapshot was taken in the middle of round 1: unused.
    expect(undo).toEqual({ id: "u1", state: "ready", logId: "r2", also: ["r1"] });
    expect(undoLogIds(undo as RoundUndo)).toEqual(["r2", "r1"]);
    expect(pastRoundState(past[0])).toBe("joined");
  });

  it("carries a joined undo through a third round sent before the second finished", () => {
    const second = stackRound([], working(1), { logId: "r2", undo: undoOf(2) });
    const third = stackRound(second.past, working(2, second.undo ?? null), { logId: "r3", undo: undoOf(3) });
    expect(third.undo).toEqual({ id: "u1", state: "ready", logId: "r3", also: ["r2", "r1"] });
    expect(third.past.map((row) => [row.logId, row.joined])).toEqual([["r2", true], ["r1", true]]);
  });

  it("treats a round nothing confirmed as still under way", () => {
    const unconfirmed: Round = { ...startRound(false, 1000, false, undoOf(1), "r1"), phase: "unconfirmed" };
    expect(stackRound([], unconfirmed, { logId: "r2", undo: undoOf(2) }).undo?.id).toBe("u1");
  });

  it("gives an overlapped undo up when the new round has no snapshot to carry it", () => {
    const { past, undo } = stackRound([], working(1), { logId: "r2" });
    expect(undo).toBeUndefined();
    expect(past[0].undo).toBeUndefined();
  });

  it("lists a list round by its log id, with no undo, and keeps an undone one as undone", () => {
    const list = stackRound([], finished(1, null), { logId: "r2", undo: undoOf(2) });
    expect(list.past).toEqual([{ logId: "r1", sentAt: 1000, finished: true }]);
    const undone = stackRound([], { ...finished(1), undo: { ...undoOf(1), state: "done" } }, { logId: "r2" });
    expect(pastRoundState(undone.past[0])).toBe("undone");
  });

  it("keeps the follow-up flag and bounds the list", () => {
    const followUp: Round = { ...finished(1, null), applied: true };
    expect(stackRound([], followUp, { logId: "r2" }).past[0].applied).toBe(true);
    let past: PastRound[] = [];
    for (let n = 1; n <= MAX_PAST_ROUNDS + 3; n += 1) past = stackRound(past, finished(n), { logId: `r${n + 1}`, undo: undoOf(n + 1) }).past;
    expect(past).toHaveLength(MAX_PAST_ROUNDS);
    expect(past[0].logId).toBe(`r${MAX_PAST_ROUNDS + 3}`);
  });
});

describe("markup rounds list · undo comes off newest first", () => {
  const two = stackRound([], finished(1), { logId: "r2", undo: undoOf(2) });
  const three = stackRound(two.past, finished(2, two.undo ?? null), { logId: "r3", undo: undoOf(3) });

  it("offers no earlier round while the live one still has its undo or is under way", () => {
    expect(canUndo(finished(3))).toBe(true);
    expect(canUndoPast(three.past, finished(3), 0)).toBe(false);
    expect(canUndoPast(three.past, working(3, { ...undoOf(3), state: "done" }), 0)).toBe(false);
  });

  it("offers the newest earlier round once the live one is undone, then the one before", () => {
    const live: Round = { ...finished(3), undo: { ...undoOf(3), state: "done" } };
    expect(canUndoPast(three.past, live, 0)).toBe(true);
    expect(canUndoPast(three.past, live, 1)).toBe(false);
    const after = undonePast(three.past, "u2");
    expect(pastRoundState(after[0])).toBe("undone");
    expect(canUndoPast(after, live, 0)).toBe(false);
    expect(canUndoPast(after, live, 1)).toBe(true);
    expect(undonePast(after, "u2")).toEqual(after);
  });

  it("offers an earlier round when no round is live, and never a joined or list one", () => {
    expect(canUndoPast(three.past, null, 0)).toBe(true);
    const joined = stackRound([], working(1), { logId: "r2", undo: undoOf(2) }).past;
    expect(canUndoPast(joined, null, 0)).toBe(false);
    expect(canUndoPast([{ logId: "r1", sentAt: 1, finished: true }], null, 0)).toBe(false);
    expect(canUndoPast(three.past, null, 5)).toBe(false);
  });

  it("a list round between two undos does not hold the older one back", () => {
    const past: PastRound[] = [{ logId: "r2", sentAt: 2, finished: true }, { logId: "r1", sentAt: 1, finished: true, undo: undoOf(1) }];
    expect(canUndoPast(past, null, 1)).toBe(true);
  });

  it("knows which undo ids the list still holds", () => {
    expect(pastHoldsUndo(three.past, "u1")).toBe(true);
    expect(pastHoldsUndo(three.past, "u3")).toBe(false);
  });
});
