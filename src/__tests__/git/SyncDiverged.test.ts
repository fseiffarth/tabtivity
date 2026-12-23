/**
 * The diverged (orange) list's direction badge. The verdict comes from the
 * backend's per-side base comparison (`host_diverged`/`local_diverged`), never
 * from comparing the two machines' mtimes against each other — clock skew
 * between a host and the local machine must not be able to pick the wrong
 * authority. The mtimes stay display metadata (the tooltip's "modified when").
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve([])) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

import { mtimeDivergenceCue, splitByDeleteSide, splitByNewerSide, splitByStanding, stillStands, withoutChangedOnBoth } from "../../lib/remote/divergedRows";
import type { TranslationKey } from "../../lib/i18n";
import type { SyncEntryStatus } from "../../stores/remote/sync";

// The cue's text is asserted as the raw key — the wording is i18n's business.
const t = (key: TranslationKey) => key as string;

describe("mtimeDivergenceCue", () => {
  it("both sides gone, host actually checked → goneBothSides, neutral", () => {
    const cue = mtimeDivergenceCue(t, null, null, false, true, true);
    expect(cue.text).toBe("projectFilesView.goneBothSides");
    expect(cue.tone).toBe("neutral");
  });

  it("both mtimes null but host NOT checked → deleted-locally badge, never a host claim", () => {
    // A cold pool reports every host mtime as null without asking the host;
    // "gone on both sides" would assert a deletion nobody verified.
    const cue = mtimeDivergenceCue(t, null, null, false, true, false);
    expect(cue.text).toBe("projectFilesView.localGoneHostUnchecked");
    expect(cue.tone).toBe("neutral");
  });

  it("host gone → localOnly, local tone", () => {
    const cue = mtimeDivergenceCue(t, null, 100, false, true, true);
    expect(cue.text).toBe("projectFilesView.localOnly");
    expect(cue.tone).toBe("local");
  });

  it("local gone → remoteOnly, remote tone", () => {
    const cue = mtimeDivergenceCue(t, 100, null, true, false, true);
    expect(cue.text).toBe("projectFilesView.remoteOnly");
    expect(cue.tone).toBe("remote");
  });

  it("both present, only the host moved → remote", () => {
    const cue = mtimeDivergenceCue(t, 100, 200, true, false, true);
    expect(cue.text).toBe("projectFilesView.remoteNewer");
    expect(cue.tone).toBe("remote");
  });

  it("both present, only the local moved → local", () => {
    const cue = mtimeDivergenceCue(t, 200, 100, false, true, true);
    expect(cue.text).toBe("projectFilesView.localNewer");
    expect(cue.tone).toBe("local");
  });

  it("both moved → bothChanged, neutral", () => {
    const cue = mtimeDivergenceCue(t, 100, 200, true, true, true);
    expect(cue.text).toBe("projectFilesView.bothChanged");
    expect(cue.tone).toBe("neutral");
  });

  it("the direction wins even when the mtime comparison says the opposite", () => {
    // Clock skew: the host's clock runs ahead (hostMtime > localMtime), but only
    // the LOCAL side moved from its recorded base — the badge must say local.
    const cue = mtimeDivergenceCue(t, 5000, 100, false, true, true);
    expect(cue.text).toBe("projectFilesView.localNewer");
    expect(cue.tone).toBe("local");
  });

  it("neither flagged (self-heal race) → sameTime, neutral", () => {
    const cue = mtimeDivergenceCue(t, 100, 100, false, false, true);
    expect(cue.text).toBe("projectFilesView.sameTime");
    expect(cue.tone).toBe("neutral");
  });
});

describe("splitByNewerSide", () => {
  const e = (hostMtime: number | null, localMtime: number | null, hostDiverged: boolean, localDiverged: boolean) =>
    ({ state: "amber", selected: true, isDir: false, auto: false, excluded: false, hostMtime, localMtime, hostDiverged, localDiverged, hostChecked: true }) as never;

  it("direction wins over mtimes, both-changed falls back to mtimes, deletions and ties are skipped", () => {
    const map = {
      "host.txt": e(100, 5000, true, false), // skewed clocks: only the host moved
      "local.txt": e(5000, 100, false, true),
      "both-host.txt": e(300, 200, true, true),
      "both-local.txt": e(200, 300, true, true),
      "tie.txt": e(100, 100, true, true),
      "gone-host.txt": e(null, 100, false, true),
      "gone-local.txt": e(100, null, true, false),
    };
    const out = splitByNewerSide(map, [...Object.keys(map), "unknown.txt"]);
    expect(out.host).toEqual(["host.txt", "both-host.txt"]);
    expect(out.local).toEqual(["local.txt", "both-local.txt"]);
  });
});

describe("withoutChangedOnBoth", () => {
  const e = (hostMtime: number | null, localMtime: number | null, hostDiverged: boolean, localDiverged: boolean) =>
    ({ state: "amber", selected: true, isDir: false, auto: false, excluded: false, hostMtime, localMtime, hostDiverged, localDiverged, hostChecked: true }) as never;

  it("drops only files both sides changed with both copies present, keeping order", () => {
    const map = {
      "a-host.txt": e(100, 200, true, false),
      "b-both.txt": e(100, 200, true, true),
      "c-local.txt": e(100, 200, false, true),
      "d-gone-host.txt": e(null, 200, true, true), // a deletion, not an edit on both
      "e-neither.txt": e(100, 100, false, false),
    };
    expect(withoutChangedOnBoth(map, [...Object.keys(map), "unknown.txt"])).toEqual([
      "a-host.txt",
      "c-local.txt",
      "d-gone-host.txt",
      "e-neither.txt",
      "unknown.txt",
    ]);
  });
});

describe("splitByDeleteSide", () => {
  const e = (hostMtime: number | null, localMtime: number | null, hostChecked: boolean) =>
    ({ state: "amber", selected: true, isDir: false, auto: false, excluded: false, hostMtime, localMtime, hostDiverged: false, localDiverged: true, hostChecked }) as never;

  it("deleted locally → host, deleted on a checked host → local; unchecked host, both sides and both gone are skipped", () => {
    const map = {
      "gone-local.txt": e(100, null, true),
      "gone-host.txt": e(null, 100, true),
      "cold-pool.txt": e(null, 100, false), // host never asked: no deletion to complete
      "both.txt": e(100, 200, true),
      "gone-both.txt": e(null, null, true),
    };
    const out = splitByDeleteSide(map, [...Object.keys(map), "unknown.txt"]);
    expect(out.host).toEqual(["gone-local.txt"]);
    expect(out.local).toEqual(["gone-host.txt"]);
  });
});

describe("what still stands", () => {
  const entry = (over: Partial<SyncEntryStatus>): SyncEntryStatus => ({
    state: "amber", selected: true, isDir: false, auto: false, excluded: false,
    hostMtime: 20, localMtime: 10, hostDiverged: true, localDiverged: false, hostChecked: true, ...over,
  });

  it.each([
    ["pull", entry({}), true],
    ["pull", entry({ hostMtime: null }), false],
    ["pull", entry({ state: "green" }), false],
    ["pull", undefined, false],
    ["push", entry({}), true],
    ["push", entry({ localMtime: null }), false],
    ["push", entry({ state: "localnew", hostMtime: null }), true],
    ["delete_host", entry({ localMtime: null }), true],
    ["delete_host", entry({}), false],
    ["delete_local", entry({ hostMtime: null }), true],
    ["delete_local", entry({ hostMtime: null, hostChecked: false }), false],
    ["delete_local", entry({}), false],
    ["forget", entry({ hostMtime: null, localMtime: null }), true],
    ["forget", entry({}), false],
  ] as const)("%s over %j is %s", (op, status, expected) => {
    expect(stillStands(op, status)).toBe(expected);
  });
});

describe("splitByStanding", () => {
  const entry = (over: Partial<SyncEntryStatus>): SyncEntryStatus => ({
    state: "amber", selected: true, isDir: false, auto: false, excluded: false,
    hostMtime: 20, localMtime: 10, hostDiverged: true, localDiverged: false, hostChecked: true, ...over,
  });
  const before = entry({});
  const one = (op: Parameters<typeof splitByStanding>[0], was: SyncEntryStatus, now: SyncEntryStatus | undefined) => {
    const split = splitByStanding(op, ["f"], { f: was }, now ? { f: now } : {});
    return (["standing", "moved", "unchecked"] as const).filter((k) => split[k].length > 0).join();
  };

  it.each([
    ["the same row, read again", entry({}), "standing"],
    ["a marker that says nothing about the bytes", entry({ auto: true }), "standing"],
    ["changed on both sides", entry({ hostMtime: 21, localMtime: 11 }), "moved"],
    ["deleted on the host", entry({ hostMtime: null }), "moved"],
    ["deleted locally", entry({ localMtime: null, localDiverged: true }), "moved"],
    ["in step by now", entry({ state: "green", hostDiverged: false }), "moved"],
    ["no longer listed", undefined, "moved"],
    ["a host nobody could ask", entry({ hostMtime: null, hostChecked: false }), "unchecked"],
  ])("%s", (_, now, verdict) => {
    expect(one("pull", before, now)).toBe(verdict);
    expect(one("push", before, now)).toBe(verdict);
  });

  it.each([
    ["the host's copy changed", { hostMtime: 21 }, "pull", "push"],
    ["the host's copy left its base with its time kept", { hostDiverged: false }, "pull", "push"],
    ["the local copy changed", { localMtime: 11 }, "push", "pull"],
    ["the local copy left its base with its time kept", { localDiverged: true }, "push", "pull"],
  ] as const)("%s: only the act that writes over it is held back", (_, change, taking, overwriting) => {
    expect(one(taking, before, entry(change))).toBe("standing");
    expect(one(overwriting, before, entry(change))).toBe("moved");
  });

  it.each([
    ["delete_host", { localMtime: null, localDiverged: true }],
    ["delete_local", { hostMtime: null }],
  ] as const)("a %s needs both sides as they were", (op, gone) => {
    const was = entry(gone);
    expect(one(op, was, entry(gone))).toBe("standing");
    for (const change of [{ hostMtime: 21 }, { localMtime: 11 }, { hostDiverged: false }, { localDiverged: !was.localDiverged }]) {
      expect(one(op, was, entry({ ...gone, ...change }))).toBe("moved");
    }
  });

  it("does not delete the mirror copy on a deletion the host did not confirm this time", () => {
    const gone = entry({ hostMtime: null });
    expect(one("delete_local", gone, entry({ hostMtime: null }))).toBe("standing");
    expect(one("delete_local", gone, entry({ hostMtime: null, hostChecked: false }))).toBe("unchecked");
  });

  it("does not take two reads that both missed the host for an unchanged file", () => {
    const unread = entry({ hostMtime: null, hostDiverged: false, localDiverged: true, hostChecked: false });
    expect(one("push", unread, { ...unread })).toBe("unchecked");
    // A new local file's row never asks the host, and its upload never forces.
    const fresh = entry({ state: "localnew", hostMtime: null, hostDiverged: false, localDiverged: true, hostChecked: false });
    expect(one("push", fresh, { ...fresh })).toBe("standing");
  });

  it("passes on an unchanged row the act never fitted, for the backend to name", () => {
    const gone = entry({ hostMtime: null });
    expect(one("pull", gone, entry({ hostMtime: null }))).toBe("standing");
  });

  // The confirmation prices and names what a transfer replaces: with nothing to
  // take it named nothing, so a source that is there by now has no yes for it.
  it.each([
    ["pull", { hostMtime: null }],
    ["push", { localMtime: null }],
  ] as const)("writes over no copy whose twin was missing when a %s was confirmed", (op, gone) => {
    expect(one(op, entry(gone), entry({}))).toBe("moved");
  });

  it("keeps each file's place in the list", () => {
    const was = { a: before, b: before, c: before };
    expect(splitByStanding("pull", ["a", "b", "c"], was, { ...was, b: entry({ localMtime: 11 }) }))
      .toEqual({ standing: ["a", "c"], moved: ["b"], unchecked: [] });
  });
});
