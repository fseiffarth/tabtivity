/**
 * Lantern's shared model (`lib/lantern`): the look of a lamp per roster
 * state, the Tide's events and the Threads' pairs. Both builds draw from
 * these, so the rules are pinned here once.
 */
import { describe, expect, it } from "vitest";
import {
  LANTERN_KINDS,
  LOCAL_CLI,
  SHELL_CLI,
  lanternLook,
  lanternMonogram,
  threadPairs,
  threadStrength,
  tideEvents,
  tideNowIndex,
  TIDE_AHEAD_MS,
  TIDE_PAST_MS,
  THREAD_MESSAGE_MS,
} from "../../lib/lantern";
import { deriveAgentRosterState } from "../../lib/agents/agentRoster";
import type { ComingUpItem } from "../../lib/cockpit/tonight";
import { TRANSLATIONS } from "../../lib/i18n/all";

describe("lanternLook", () => {
  it("draws each roster state by ring, mark and motion, not by hue alone", () => {
    expect(lanternLook("working", "claude")).toMatchObject({ kind: "working", ring: "dotted", moving: true, mark: null, shape: "round" });
    expect(lanternLook("question", "claude")).toMatchObject({ kind: "asking", ring: "solid", moving: false, mark: "flame" });
    expect(lanternLook("done", "codex")).toMatchObject({ kind: "done", ring: "solid", mark: "unread" });
    expect(lanternLook("interrupted", "codex")).toMatchObject({ kind: "error", ring: "solid", core: "square" });
    expect(lanternLook("idle", "codex")).toMatchObject({ kind: "idle", ring: "thin", moving: false, core: "round" });
    // Every pair of kinds differs in something other than colour.
    const shapes = LANTERN_KINDS.map((kind) => {
      const state = { working: "working", asking: "question", done: "done", idle: "idle", error: "interrupted", shell: "shell-busy" }[kind];
      const l = lanternLook(state, kind === "shell" ? SHELL_CLI : "claude");
      return `${l.ring}/${l.shape}/${l.core}/${l.mark}`;
    });
    expect(new Set(shapes).size).toBe(LANTERN_KINDS.length);
  });

  it("takes the roster's own derivation as input", () => {
    const state = deriveAgentRosterState({ busy: false, attention: "decision", lastDoneAt: undefined, lastReadAt: undefined });
    expect(lanternLook(state, "claude").kind).toBe("asking");
  });

  it("draws a shell square, busy while it produces output", () => {
    expect(lanternLook("shell-busy", SHELL_CLI)).toMatchObject({ kind: "shell", ring: "dotted", shape: "square", monogram: ">" });
    expect(lanternLook("working", SHELL_CLI)).toMatchObject({ kind: "shell", shape: "square" });
    expect(lanternLook("shell-idle", SHELL_CLI)).toMatchObject({ kind: "idle", ring: "thin", shape: "square", moving: false });
  });

  it("reads an unknown state as idle", () => {
    expect(lanternLook("from-a-newer-api", "claude").kind).toBe("idle");
    expect(lanternLook(undefined, undefined).monogram).toBe("?");
  });

  it("names every state with a key the dictionary holds", () => {
    for (const kind of LANTERN_KINDS) {
      expect(TRANSLATIONS.en, kind).toHaveProperty([`lantern.state.${kind}`]);
    }
  });
});

describe("lanternMonogram", () => {
  it("uses the concept's fixed letters, then the id's first letter", () => {
    expect(["claude", "codex", "opencode", "gemini", "antigravity", LOCAL_CLI].map(lanternMonogram)).toEqual(["C", "X", "O", "G", "A", "L"]);
    expect(lanternMonogram("cursor-agent")).toBe("C");
    expect(lanternMonogram("  Qwen ")).toBe("Q");
    expect(lanternMonogram("")).toBe("?");
  });
});

describe("tideEvents", () => {
  const now = Date.UTC(2026, 11, 6, 14, 30);
  const min = 60_000;

  it("merges every source in time order, inside the window", () => {
    const comingUp: ComingUpItem[] = [
      { id: "schedule:t1:r1", kind: "schedule", at: now + 30 * min, title: "nightly benchmark", targetId: "t1", ptyId: "p:1", recurring: true },
      { id: "auto", kind: "autoContinue", at: null, title: "auto-continue" },
      { id: "far", kind: "warmup", at: now + TIDE_AHEAD_MS + min, title: "claude" },
    ];
    const events = tideEvents(
      {
        turns: [{ ptyId: "p:1", title: "ch4 figures", at: now - 20 * min, state: "done", cli: "claude" }, { ptyId: "p:2", title: "old", at: now - TIDE_PAST_MS - min, state: "done" }],
        milestones: [{ ptyId: "p:1", at: now - 10 * min, title: "tests pass" }],
        comingUp,
        events: [{ id: "e1", start: now + 60 * min, title: "group meeting" }],
        todos: [
          { id: "c1", due: now - 5 * min, title: "send slides" },
          { id: "c2", due: now + 90 * min, title: "done one", done: true },
        ],
      },
      now,
    );
    expect(events.map((e) => [e.kind, e.title, e.past])).toEqual([
      ["turn", "ch4 figures", true],
      ["milestone", "tests pass", true],
      ["todo", "send slides", true],
      ["schedule", "nightly benchmark", false],
      ["event", "group meeting", false],
    ]);
    expect(events[0]).toMatchObject({ target: { kind: "tab", ptyId: "p:1" }, state: "done", cli: "claude" });
    expect(events[2]).toMatchObject({ overdue: true, target: { kind: "todo", cardId: "c1" } });
    expect(events[3]).toMatchObject({ recurring: true, target: { kind: "schedule", targetId: "t1", ptyId: "p:1" } });
    expect(events[4].target).toEqual({ kind: "calendar", eventId: "e1" });
  });

  it("keeps one copy of an event that arrives twice, and a stable order at one instant", () => {
    const events = tideEvents(
      { comingUp: [{ id: "e1", kind: "event", at: now + min, title: "x" }], events: [{ id: "e1", start: now + min, title: "x" }], todos: [{ id: "a", due: now + min, title: "t" }] },
      now,
    );
    expect(events.map((e) => e.id)).toEqual(["event:e1", "todo:a"]);
  });

  it("skips times it cannot read and honours a narrower window", () => {
    expect(tideEvents({ todos: [{ id: "x", due: Number.NaN, title: "?" }] }, now)).toEqual([]);
    expect(tideEvents({ todos: [{ id: "x", due: now + 2 * 3_600_000, title: "t" }] }, now, { aheadMs: 3_600_000 })).toEqual([]);
  });

  it("finds where Now falls among the events", () => {
    const events = tideEvents({ todos: [{ id: "a", due: now - min, title: "a" }, { id: "b", due: now + min, title: "b" }] }, now);
    expect(tideNowIndex(events, now)).toBe(1);
    expect(tideNowIndex(events, now + 10 * min)).toBe(2);
    expect(tideNowIndex([], now)).toBe(0);
  });
});

describe("threadPairs", () => {
  const now = Date.UTC(2026, 11, 6, 14, 30);
  const iso = (ms: number) => new Date(ms).toISOString();

  it("joins two tabs once, either way round, from recent messages", () => {
    const pairs = threadPairs(
      [
        { fromTab: "b", toTab: "a", sentAt: iso(now - 60_000) },
        { fromTab: "a", toTab: "b", sentAt: iso(now - 2_000) },
        { fromTab: "c", toTab: "a", sentAt: iso(now - THREAD_MESSAGE_MS - 1) },
        { fromTab: "a", toTab: "a", sentAt: iso(now) },
      ],
      [],
      now,
    );
    expect(pairs).toEqual([{ key: "a|b", a: "a", b: "b", kind: "message", messages: 2, lastAt: now - 2_000, lastFrom: "a", fresh: true, toA: true, toB: true }]);
  });

  it("draws hand-offs at any age, and marks a pair joined both ways", () => {
    const pairs = threadPairs(
      [{ fromTab: "x", toTab: "y", sentAt: now - 120_000 }],
      [
        { fromTab: "y", toTab: "x", at: now - 60_000 },
        { fromTab: "p", toTab: "q", at: now - 86_400_000 },
      ],
      now,
    );
    expect(pairs.map((p) => [p.key, p.kind, p.lastFrom, p.fresh])).toEqual([
      ["x|y", "both", "y", false],
      ["p|q", "handoff", "p", false],
    ]);
  });

  it("skips an unreadable time", () => {
    expect(threadPairs([{ fromTab: "a", toTab: "b", sentAt: "not a date" }], [], now)).toEqual([]);
  });

  it("marks only the ends that received", () => {
    const [pair] = threadPairs([{ fromTab: "b", toTab: "a", sentAt: now - 1_000 }], [{ fromTab: "b", toTab: "a", at: now - 500 }], now);
    expect([pair.toA, pair.toB]).toEqual([true, false]);
  });

  it("fades a thread with age, fresh ones strongest", () => {
    expect(threadStrength({ fresh: true, lastAt: now }, now)).toBe(0.9);
    expect(threadStrength({ fresh: false, lastAt: now }, now)).toBe(0.6);
    expect(threadStrength({ fresh: false, lastAt: now - THREAD_MESSAGE_MS / 2 }, now)).toBeCloseTo(0.43, 2);
    expect(threadStrength({ fresh: false, lastAt: now - 10 * THREAD_MESSAGE_MS }, now)).toBe(0.25);
  });
});
