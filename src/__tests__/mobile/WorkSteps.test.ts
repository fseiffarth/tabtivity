import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { transcriptTurns } from "../../../mobile-web/src/terminal/transcriptTurns";
import { blockIndex, blockLive, callSubject, editedFiles, stepDuration, stepKind, toolActions, workBlocks } from "../../../mobile-web/src/terminal/workSteps";

const at = (second: number) => `2026-12-09T10:00:${String(second).padStart(2, "0")}Z`;
const prompt = (text: string, second: number, more: Partial<TranscriptEntry> = {}): TranscriptEntry => ({ kind: "prompt", text, at: at(second), ...more });
const answer = (text: string, second: number, more: Partial<TranscriptEntry> = {}): TranscriptEntry => ({ kind: "answer", text, at: at(second), ...more });
const thinking = (text: string, second: number): TranscriptEntry => ({ kind: "thinking", text, at: at(second) });
const step = (role: string, text: string, second: number, more: Partial<TranscriptEntry> = {}): TranscriptEntry => ({ kind: "step", role, text, at: at(second), ...more });

describe("a local-model turn's work block", () => {
  it("gathers the calls, reasoning and words between them, and leaves the final answer a bubble", () => {
    const turns = transcriptTurns([
      prompt("fix the tests", 0),
      thinking("Look at the parser.", 1),
      step("read", "src/parser.ts", 2),
      step("read", "src/parser.test.ts", 3),
      answer("The trailing comma leaves an empty part.", 4),
      step("edit", "src/parser.ts", 5, { step: { added: 6, removed: 2 } }),
      step("shell", "Run the tests", 6, { step: { exit: 0, ms: 2900 } }),
      answer("Fixed.", 10),
    ]);
    const blocks = workBlocks(turns);
    expect(blocks).toHaveLength(1);
    const [block] = blocks;
    expect(turns[block.first].kind).toBe("thinking");
    expect(turns[block.last].kind).toBe("step");
    expect(turns[block.last + 1].text).toBe("Fixed.");
    expect(block.items.map((item) => item.kind === "calls" ? `${item.stepKind}×${item.steps.length}` : item.kind)).toEqual([
      "read×2", "text", "edit×1", "shell×1",
    ]);
    // The reasoning rides on the row it led to.
    expect(block.items[0]).toMatchObject({ kind: "calls", thought: { text: "Look at the parser.", cut: false } });
    expect(block.summary).toMatchObject({ calls: 4, failed: 0, files: 1, added: 6, removed: 2, running: null });
    expect(block.summary.lastShell?.facts?.exit).toBe(0);
    // From its first record to the last call's end.
    expect(block.summary.startedAt).toBe(Date.parse(at(1)));
    expect(block.summary.endedAt).toBe(Date.parse(at(6)) + 2900);
    const { starts, inside } = blockIndex(blocks);
    expect(starts.get(block.first)).toBe(block);
    expect([...inside]).toEqual([2, 3, 4]);
  });

  it("puts reasoning on the call after it and keeps a row only where no call follows", () => {
    const [block] = workBlocks(transcriptTurns([
      prompt("go", 0),
      thinking("First.", 1), thinking("Second.", 2), step("shell", "Run", 3),
      thinking("Why.", 4), answer("Words.", 5), step("read", "a", 6),
      thinking("Last.", 7),
    ]));
    expect(block.items.map((item) => item.kind === "calls" ? `${item.stepKind}${item.thought ? "+thought" : ""}` : item.kind)).toEqual([
      "shell+thought", "thinking", "text", "read", "thinking",
    ]);
    expect(block.items[0]).toMatchObject({ thought: { text: "First.\n\nSecond." } });
  });

  it("leaves an answer its turn ended with a bubble when a background job wakes the agent", () => {
    const entries = [
      prompt("fix it", 0),
      step("edit", "a.ts", 1),
      answer("Let me start the tests.", 2),
      step("shell", "Start the tests", 3),
      answer("Fixed; the tests are still running.", 4, { ended: true }),
    ];
    // Woken, nothing done yet: the finished block is not at work again.
    const woken = transcriptTurns(entries);
    expect(blockLive(workBlocks(woken)[0], woken, true)).toBe(false);
    const turns = transcriptTurns([...entries, step("shell", "Read the result", 5), answer("All pass.", 6, { ended: true })]);
    const blocks = workBlocks(turns);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].items.map((item) => item.kind)).toEqual(["calls", "text", "calls"]);
    expect(blocks[1].items.map((item) => item.kind)).toEqual(["calls"]);
    expect(new Set(blocks.map((block) => block.key)).size).toBe(2);
    const covered = new Set(blocks.flatMap((block) => turns.slice(block.first, block.last + 1)));
    expect(turns.filter((turn) => !covered.has(turn)).map((turn) => turn.text)).toEqual(["fix it", "Fixed; the tests are still running.", "All pass."]);
  });

    it("keeps its key while calls join it and its oldest are left out", () => {
    const early = workBlocks(transcriptTurns([prompt("go", 0), step("read", "a", 1), step("read", "b", 2)]));
    const later = workBlocks(transcriptTurns([prompt("go", 0), step("read", "b", 2, { step: { dropped: 1 } }), step("grep", "x", 3, { running: true })]));
    expect(later[0].key).toBe(early[0].key);
    expect(later[0].items[0]).toMatchObject({ kind: "dropped", count: 1 });
    expect(later[0].summary.calls).toBe(3);
    expect(later[0].summary.running?.tool).toBe("grep");
  });

  it("folds back-to-back reads but never edits, a running call or a failed one", () => {
    const [block] = workBlocks(transcriptTurns([
      prompt("go", 0),
      step("read", "a", 1), step("read", "b", 2), step("read", "c", 3, { error: true }),
      step("edit", "a", 4), step("edit", "b", 5),
      step("grep", "x", 6), step("grep", "y", 7, { running: true }),
    ]));
    expect(block.items.map((item) => item.kind === "calls" ? `${item.stepKind}×${item.steps.length}` : item.kind)).toEqual([
      "read×2", "read×1", "edit×1", "edit×1", "search×1", "search×1",
    ]);
    expect(block.summary).toMatchObject({ failed: 1, files: 2 });
  });

  it("is ended by a prompt, a subagent or a question, and needs a call", () => {
    const turns = transcriptTurns([
      prompt("one", 0), step("read", "a", 1), answer("Done.", 2),
      prompt("two", 3), thinking("Hm.", 4), answer("Just words.", 5),
      prompt("three", 6), step("read", "b", 7), { kind: "agent", text: "Explore", at: at(8) }, step("read", "c", 9),
    ]);
    const blocks = workBlocks(turns);
    expect(blocks.map((block) => [block.first, block.last])).toEqual([[1, 1], [7, 7], [9, 9]]);
    // A new prompt starts the count again; a second block after one prompt is #1.
    expect(blocks[1].key).not.toBe(blocks[2].key);
    expect(blocks[2].key.endsWith("#1")).toBe(true);
  });

  it("is live while the agent works and nothing but answers came after it", () => {
    const turns = transcriptTurns([prompt("go", 0), step("read", "a", 1), answer("Reading.", 2), prompt("more", 3, { pending: 1 })]);
    const [block] = workBlocks(turns);
    expect(blockLive(block, turns, true)).toBe(true);
    expect(blockLive(block, turns, false)).toBe(false);
    const asked = transcriptTurns([prompt("go", 0), step("read", "a", 1), prompt("next", 3)]);
    expect(blockLive(workBlocks(asked)[0], asked, true)).toBe(false);
  });

  it("names kinds, subjects and durations as the rows show them", () => {
    expect(["read", "grep", "glob", "bash", "shell", "edit", "write", "webfetch", "todowrite", "question", "lsp"].map(stepKind)).toEqual([
      "read", "search", "search", "shell", "shell", "edit", "edit", "web", "todo", "ask", "other",
    ]);
    const steps = ["a.ts", "b.ts", "c.ts", "d.ts"].map((text) => ({ tool: "read", text, running: false, error: false }));
    expect(callSubject(steps)).toEqual({ text: "a.ts, b.ts", more: 2 });
    expect(callSubject([{ tool: "todowrite", text: "todowrite", running: false, error: false }])).toEqual({ text: "", more: 0 });
    expect([undefined, 850, 3200, 12_400, 65_000].map(stepDuration)).toEqual(["", "850ms", "3.2s", "12s", "1m 05s"]);
  });
});

describe("the files a chat's edits changed", () => {
  it("lists each edited file once, the last edited first, with its lines summed; failed edits stay out", () => {
    const files = editedFiles(transcriptTurns([
      prompt("fix it", 0),
      step("edit", "src/a.ts", 1, { step: { added: 3, removed: 1 } }),
      step("read", "src/b.ts", 2),
      step("edit", "src/b.ts", 3, { step: { added: 2 } }),
      step("edit", "src/c.ts", 4, { error: true }),
      answer("Done.", 5),
      prompt("again", 6),
      step("write", "src/a.ts", 7, { step: { added: 1, removed: 4 } }),
      answer("Done again.", 8),
    ]));
    expect(files).toEqual([
      { path: "src/a.ts", edits: 2, added: 4, removed: 5 },
      { path: "src/b.ts", edits: 1, added: 2, removed: 0 },
    ]);
  });

  it("marks a file created when its first finished edit made it, whatever came after", () => {
    const files = editedFiles(transcriptTurns([
      prompt("make them", 0),
      step("write", "new.json", 1, { step: { added: 1, created: true } }),
      step("edit", "old.ts", 2, { step: { added: 1 } }),
      step("edit", "new.json", 3, { step: { added: 2, removed: 1 } }),
      step("write", "old.ts", 4, { step: { added: 3, created: true } }),
      answer("Done.", 5),
    ]));
    expect(files).toEqual([
      { path: "old.ts", edits: 2, added: 4, removed: 0 },
      { path: "new.json", edits: 2, added: 3, removed: 1, created: true },
    ]);
  });
});

describe("the chat's tool actions", () => {
  it("lists the tools that act, with their work block, and leaves out look-ups, the files' and the shells' calls", () => {
    const turns = transcriptTurns([
      prompt("tell the others", 0),
      step("tab_get_info", "tab_get_info", 1),
      step("tab_rename", "Skip gates", 2),
      step("tabs_list", "tabs_list", 3),
      step("read", "src/a.ts", 4),
      step("bash", "Run the tests", 5),
      step("tabs_send", "Skip the gates", 6, { step: { to: "all" } }),
      step("git_push_status", "git_push_status", 7),
      step("tab_set_activity", "Waiting", 8, { running: true }),
      answer("Posted.", 9),
      prompt("push", 10),
      step("git_push", "git_push", 11, { error: true }),
      answer("Refused.", 12),
    ]);
    const blocks = workBlocks(turns);
    const actions = toolActions(turns, blocks);
    expect(actions.map(({ step }) => [step.tool, step.text, step.facts?.to, step.error])).toEqual([
      ["tab_rename", "Skip gates", undefined, false],
      ["tabs_send", "Skip the gates", "all", false],
      ["git_push", "git_push", undefined, true],
    ]);
    expect(actions.map((action) => action.block)).toEqual([blocks[0].key, blocks[0].key, blocks[1].key]);
    expect(new Set(actions.map((action) => action.key)).size).toBe(3);
  });
});
