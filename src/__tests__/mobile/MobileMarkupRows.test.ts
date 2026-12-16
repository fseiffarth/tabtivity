/**
 * What the phone's markup lists say (`markup/markupRows.ts`), the view's Next
 * chip (`markup/nextChip.ts`) and where a row's file opens
 * (`markup/openTarget.ts`): pure, no React.
 */
import { describe, expect, it } from "vitest";
import type { MarkupSummary } from "../../../mobile-web/src/markup/object";
import { markupFacts, markupSections, markupsOfTab, needsYouCount, nextMarkup, roundTab, sectionOf, tabStateOf } from "../../../mobile-web/src/markup/markupRows";
import { caughtUp, nextChip, questionStops } from "../../../mobile-web/src/markup/nextChip";
import { markupOpenOf, openKey } from "../../../mobile-web/src/markup/openTarget";
import { markupAttention } from "../../../mobile-web/src/markup/object";

type Row = MarkupSummary<null>;
const row = (id: string, extra: Partial<Row> = {}): Row => ({
  id, kind: "pdf", file: null, fileName: `${id}.pdf`, missing: false, rev: 1,
  updated: "2026-12-16T10:00:00Z", unsent: 0, sent: 0, ticked: 0, asks: 0, rounds: [], ...extra,
});
const TABS = [
  { id: "t-work", label: "Paper review", agent_label: "Claude", agent_status: "working" },
  { id: "t-idle", label: "Idle tab", agent_status: "done" },
];

describe("markupRows · sections and facts", () => {
  it("puts each row in its section, the sections in order, empty ones left out", () => {
    const rows = [
      row("mk-drafts", { unsent: 4 }),
      row("mk-sent", { sent: 5 }),
      row("mk-asks", { asks: 1, ticked: 3 }),
      row("mk-out", { sent: 2, rounds: [{ id: "r1", at: "2026-12-16T09:00:00Z", state: "out", tab: "t-work" }] }),
      row("mk-out-idle", { sent: 2, rounds: [{ id: "r2", at: "2026-12-16T09:00:00Z", state: "out", tab: "t-idle" }] }),
    ];
    const sections = markupSections(rows, tabStateOf(TABS));
    expect(sections.map((one) => [one.section, one.rows.map((r) => r.id)])).toEqual([
      ["needs", ["mk-asks"]],
      ["agent", ["mk-out"]],
      ["drafts", ["mk-drafts"]],
      // A round out to a tab that is not working is just sent.
      ["sent", ["mk-out-idle", "mk-sent"]],
    ]);
    expect(markupSections([], tabStateOf(TABS))).toEqual([]);
    expect(sectionOf("missing")).toBe("sent");
  });

  it("says at most two facts, the most urgent first", () => {
    const state = tabStateOf(TABS);
    const facts = (r: Row) => markupFacts(r, markupAttention(r, state), TABS);
    expect(facts(row("a", { asks: 1, ticked: 3, unsent: 2 }))).toEqual([{ key: "questions", count: 1 }, { key: "done", count: 3 }]);
    expect(facts(row("b", { sent: 5, rounds: [{ id: "r", at: "2026-12-16T09:00:00Z", state: "out", tab: "t-work" }] })))
      .toEqual([{ key: "working", agent: "Claude" }, { key: "marks", count: 5 }]);
    expect(facts(row("c", { unsent: 4 }))).toEqual([{ key: "unsent", count: 4 }]);
    expect(facts(row("d", { sent: 5 }))).toEqual([{ key: "sent", count: 5 }, { key: "ago", updated: "2026-12-16T10:00:00Z" }]);
    expect(facts(row("e", { missing: true, sent: 5 }))).toEqual([{ key: "missing" }, { key: "sent", count: 5 }]);
  });

  it("names the newest round's tab while it is listed", () => {
    const r = row("a", { rounds: [
      { id: "r1", at: "2026-12-16T08:00:00Z", state: "done", tab: "t-idle" },
      { id: "r2", at: "2026-12-16T09:00:00Z", state: "out", tab: "t-work" },
    ] });
    expect(roundTab(r, TABS)?.id).toBe("t-work");
    expect(roundTab(row("b", { rounds: [{ id: "r", at: "2026-12-16T09:00:00Z", state: "out", tab: "gone" }] }), TABS)).toBeNull();
  });

  it("counts what waits on the reader, finds the next one and a tab's markups", () => {
    const rows = [
      row("mk-a", { asks: 1, updated: "2026-12-16T09:00:00Z" }),
      row("mk-b", { ticked: 2, updated: "2026-12-16T11:00:00Z" }),
      row("mk-c", { unsent: 1, rounds: [{ id: "r", at: "2026-12-16T09:00:00Z", state: "out", tab: "t-work" }] }),
      row("mk-d", { sent: 1, rounds: [{ id: "r", at: "2026-12-16T09:00:00Z", state: "done", tab: "t-work" }] }),
    ];
    expect(needsYouCount(rows)).toBe(2);
    expect(nextMarkup(rows, "mk-a")?.id).toBe("mk-b");
    expect(nextMarkup(rows, null)?.id).toBe("mk-a");
    expect(nextMarkup([rows[0]], "mk-a")).toBeNull();
    expect(markupsOfTab(rows, "t-work").map((r) => r.id)).toEqual(["mk-c"]);
  });
});

describe("nextChip · the walk through what needs you", () => {
  it("walks the questions, then the ticked groups, then the next markup", () => {
    const next = { id: "mk-b", fileName: "slides.pdf" };
    expect(nextChip({ questions: 2, questionAt: 1, groups: 3, groupAt: 0, next })).toEqual({ kind: "question", at: 1, count: 2 });
    // Wraps round when a question went meanwhile.
    expect(nextChip({ questions: 1, questionAt: 1, groups: 0, groupAt: 0, next })).toEqual({ kind: "question", at: 0, count: 1 });
    expect(nextChip({ questions: 0, questionAt: 0, groups: 3, groupAt: 4, next })).toEqual({ kind: "review", at: 1, count: 3 });
    expect(nextChip({ questions: 0, questionAt: 0, groups: 0, groupAt: 0, next })).toEqual({ kind: "next", id: "mk-b", name: "slides.pdf" });
    expect(nextChip({ questions: 0, questionAt: 0, groups: 0, groupAt: 0, next: null })).toBeNull();
  });

  it("is caught up only when a chip goes away", () => {
    expect(caughtUp({ kind: "review", at: 0, count: 1 }, null)).toBe(true);
    expect(caughtUp(null, null)).toBe(false);
    expect(caughtUp({ kind: "review", at: 0, count: 1 }, { kind: "next", id: "x", name: "x" })).toBe(false);
  });

  it("lists every question, ask by ask, with its page", () => {
    expect(questionStops([{ id: "a1", questions: [{ page: 2 }, {}] }, { id: "a2", questions: [{ page: 5 }] }]))
      .toEqual([{ askId: "a1", index: 0, page: 2 }, { askId: "a1", index: 1 }, { askId: "a2", index: 0, page: 5 }]);
  });
});

describe("openTarget · where a row's file opens", () => {
  it("opens a project file through its listing token, an outbox file by its leaf, else nothing", () => {
    const file = { token: "tok-a", name: "paper.pdf", kind: "application/pdf", size: 7, modified: 8, place: "docs", folder: "tok-docs" };
    const open = markupOpenOf("p1", { id: "mk-1", kind: "pdf", file, outbox: null });
    expect(open).toMatchObject({ id: "mk-1", scope: { files: "p1" }, file: { name: "paper.pdf", ref: "tok-a" }, place: "docs", folder: "tok-docs" });
    const picture = markupOpenOf("p1", { id: "mk-2", kind: "image", file: null, outbox: "20261001-plot.png" });
    expect(picture).toMatchObject({ scope: { project: "p1" }, file: { name: "20261001-plot.png", kind: "image/png" } });
    expect(markupOpenOf("p1", { id: "mk-3", kind: "pdf", file: null, outbox: null })).toBeNull();
    expect(markupOpenOf("tab:t1", { id: "mk-4", kind: "pdf", file: null, outbox: "a.pdf" })).toBeNull();
    expect(openKey(open!)).not.toBe(openKey(picture!));
  });
});
