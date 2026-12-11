import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { arrivedPending, pendingPrompt, recordedRun, recordsPrompt, withPending } from "../../../mobile-web/src/terminal/pendingPrompts";

describe("a sent prompt's record", () => {
  it("is the same words, or a cut record's opening", () => {
    expect(recordsPrompt({ text: "fix  the\nparser" }, "fix the parser")).toBe(true);
    expect(recordsPrompt({ text: "fix the" }, "fix the parser")).toBe(false);
    expect(recordsPrompt({ text: "fix the", cut: true }, "fix the parser")).toBe(true);
    expect(recordsPrompt({ text: "fix a", cut: true }, "fix the parser")).toBe(false);
    expect(recordsPrompt({ text: "", cut: true }, "fix the parser")).toBe(false);
  });

  it("is the same words when the CLI dropped a pasted table's tabs", () => {
    const sent = "Selection:\nHost\tCells\tStatus\nmlai23\tL runs (12 runs)\tRunning\nstart it now";
    expect(recordsPrompt({ text: "Selection:\nHostCellsStatus\nmlai23L runs (12 runs)Running\nstart it now" }, sent)).toBe(true);
    expect(recordsPrompt({ text: "Selection:\nHost    Cells    Status\nmlai23    L runs (12 runs)    Running\nstart it now" }, sent)).toBe(true);
    expect(recordsPrompt({ text: "Selection:\nHostCells", cut: true }, sent)).toBe(true);
    expect(recordsPrompt({ text: "Selection:\nHostCellsStatus [Pasted text #1] start it now" }, sent)).toBe(true);
    expect(recordsPrompt({ text: "Selection:\nHostCellsState\nmlai23L runs (12 runs)Running\nstart it now" }, sent)).toBe(false);
  });

  it("takes a part the CLI recorded as a paste for the words sent there", () => {
    const sent = "there are problems\n[14:20] a very long log line\n[14:21] FAIL";
    expect(recordsPrompt({ text: "there are problems\n[Pasted text #1]\n[14:21] FAIL" }, sent)).toBe(true);
    expect(recordsPrompt({ text: "[Pasted text #1 +2 lines]" }, sent)).toBe(true);
    expect(recordsPrompt({ text: "there are problems [Pasted text #1] FAIL" }, sent)).toBe(true);
    expect(recordsPrompt({ text: "there are problems [Pasted text #1] [14:2", cut: true }, sent)).toBe(true);
    expect(recordsPrompt({ text: "other words [Pasted text #1] FAIL" }, sent)).toBe(false);
    expect(recordsPrompt({ text: "there are problems [Pasted text #1] OK" }, sent)).toBe(false);
  });

  it("takes a long prompt's cut record for its arrival: one bubble, not two", () => {
    const before: TranscriptEntry[] = [{ kind: "answer", text: "Done.", at: "2026-10-14T10:00:00Z" }];
    const long = `${"a long prompt ".repeat(500)}and its end`;
    const sent = pendingPrompt(1, long, before);
    const after: TranscriptEntry[] = [...before, { kind: "prompt", text: long.slice(0, 6000).trim(), cut: true, at: "2026-10-14T10:01:00Z" }];
    expect([...arrivedPending(after, [sent])]).toEqual([1]);
    expect(withPending(after, [sent]).filter((entry) => entry.kind === "prompt")).toHaveLength(1);
  });
});

describe("one record for several held prompts", () => {
  const held = (id: number, text: string) => ({ ...pendingPrompt(id, text, []), held: `h${id}` });

  it("gives each its bubble in the record's place: Codex sends a stopped queue as one", () => {
    const pending = [held(1, "second"), held(2, "third")];
    const entries: TranscriptEntry[] = [
      { kind: "prompt", text: "first" },
      { kind: "prompt", text: "second\nthird" },
      { kind: "answer", text: "done" },
    ];
    expect(arrivedPending(entries, pending)).toEqual(new Set([1, 2]));
    const shown = withPending(entries, pending);
    expect(shown.map((entry) => entry.text)).toEqual(["first", "second", "third", "done"]);
    expect(shown.some((entry) => entry.queued)).toBe(false);
  });

  it("leaves a third prompt outside the record queued", () => {
    const pending = [held(1, "second"), held(2, "third"), held(3, "fourth")];
    const entries: TranscriptEntry[] = [{ kind: "prompt", text: "second\nthird" }];
    expect(arrivedPending(entries, pending)).toEqual(new Set([1, 2]));
    const shown = withPending(entries, pending);
    expect(shown[shown.length - 1]).toMatchObject({ text: "fourth", queued: true });
  });

  it("names the run a record holds", () => {
    expect(recordedRun({ text: "b\nc" }, ["a", "b", "c", "d"])).toEqual([1, 2]);
    expect(recordedRun({ text: "b" }, ["a", "b"])).toEqual([]);
    expect(recordedRun({ text: "c\nb" }, ["b", "c"])).toEqual([]);
  });
});

describe("a prompt sent just after a desktop command the phone had not read", () => {
  it("stands below that command once the session records both", () => {
    const before: TranscriptEntry[] = [{ kind: "answer", text: "Done.", at: "2026-11-17T07:00:00Z" }];
    const sent = pendingPrompt(1, "Fix: the order", before);
    const after: TranscriptEntry[] = [
      ...before,
      { kind: "prompt", text: "/model", at: "2026-11-17T07:03:30Z" },
      { kind: "prompt", text: "Fix: the order", at: "2026-11-17T07:03:32Z" },
      { kind: "answer", text: "On it.", at: "2026-11-17T07:03:40Z" },
    ];
    expect(withPending(after, [sent]).map((entry) => entry.text)).toEqual(["Done.", "/model", "Fix: the order", "On it."]);
  });

  it("keeps its bubble where it was sent until its record arrives", () => {
    const before: TranscriptEntry[] = [{ kind: "answer", text: "Done.", at: "2026-11-17T07:00:00Z" }];
    const sent = pendingPrompt(1, "Fix: the order", before);
    expect(withPending(before, [sent]).map((entry) => entry.text)).toEqual(["Done.", "Fix: the order"]);
  });
});
