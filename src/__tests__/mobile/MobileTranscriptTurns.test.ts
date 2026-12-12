import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { commandArgsInline, commandLabel, commandRuns, readableCommandLabel, slashCommand, stepText, transcriptTurns } from "../../../mobile-web/src/terminal/transcriptTurns";
import { BRAND } from "../../lib/brand";

const prompt = (text: string, at?: string): TranscriptEntry => ({ kind: "prompt", text, at });
const answer = (text: string, at?: string): TranscriptEntry => ({ kind: "answer", text, at });

describe(`${BRAND.display} Mobile stored-session turns`, () => {
  it("makes every record a bubble of its own: the next message is the next bubble", () => {
    const turns = transcriptTurns([
      prompt("fix the test", "10:00:00"),
      answer("Let me check the test.", "10:00:01"),
      answer("The assertion compares the wrong field.", "10:00:05"),
    ]);
    expect(turns.map((turn) => [turn.kind, turn.text, turn.index])).toEqual([
      ["prompt", "fix the test", 0],
      ["answer", "Let me check the test.", 1],
      ["answer", "The assertion compares the wrong field.", 2],
    ]);
  });

  it("carries the model an answer names, and only an answer's", () => {
    const turns = transcriptTurns([
      { ...prompt("go", "1"), model: "claude-x" },
      { ...answer("one", "2"), model: "claude-fable-5" },
      answer("two", "3"),
    ]);
    expect(turns.map((turn) => turn.model)).toEqual([undefined, "claude-fable-5", undefined]);
    expect("model" in turns[2]).toBe(false);
  });

  it("folds a run of tool calls into one turn that keeps its first call's key", () => {
    const step = (role: string, text: string, at: string, more: Partial<TranscriptEntry> = {}): TranscriptEntry => ({ kind: "step", role, text, at, ...more });
    const first = transcriptTurns([prompt("check", "1"), step("read", "a.tex", "2"), step("bash", "List files", "3")]);
    const later = transcriptTurns([
      prompt("check", "1"), step("read", "a.tex", "2"), step("bash", "List files", "3"), step("edit", "b.txt", "4", { error: true }),
      answer("Done.", "5"), step("grep", "grep", "6", { running: true }),
    ]);
    expect(later.map((turn) => [turn.kind, turn.steps?.length ?? 0])).toEqual([["prompt", 0], ["step", 3], ["answer", 0], ["step", 1]]);
    // Calls joining the run never re-key it: the line stays where it is.
    expect(later[1].key).toBe(first[1].key);
    expect(later[1].steps?.[2]).toEqual({ tool: "edit", text: "b.txt", running: false, error: true, at: "4" });
    expect(later[3].steps?.[0]).toEqual({ tool: "grep", text: "grep", running: true, error: false, at: "6" });
    // What the call came to rides along.
    const faceted = transcriptTurns([step("bash", "Run tests", "7", { step: { exit: 1, ms: 3200 } })]);
    expect(faceted[0].steps?.[0].facts).toEqual({ exit: 1, ms: 3200 });
    expect(stepText(later[3].steps![0])).toBe("");
  });

  it("leaves out the question the agent is blocked on: the live card shows it once", () => {
    const asking: TranscriptEntry = { kind: "answer", text: "Which one?", at: "10:00:03", blocking: true, questions: [{ question: "Which one?", options: [{ label: "A" }] }] };
    const turns = transcriptTurns([prompt("ask me", "10:00:00"), answer("Sure.", "10:00:01"), asking, { kind: "prompt", text: "next", pending: 2 }]);
    expect(turns.map((turn) => turn.text)).toEqual(["ask me", "Sure.", "next"]);
    // Positions are those of `entries`: the files sent after a record are placed by them.
    expect(turns.map((turn) => turn.index)).toEqual([0, 1, 3]);
    // Answered, the same record is the ordinary card; Codex's async one stays as it was.
    expect(transcriptTurns([{ ...asking, blocking: undefined, questions: [{ question: "Which one?", answer: "A" }] }])[0].questions).toHaveLength(1);
    expect(transcriptTurns([{ ...asking, blocking: undefined, asking: true }])[0].asking).toBe(true);
  });

  it("marks only an answer that is a plan", () => {
    const turns = transcriptTurns([prompt("plan it"), { ...answer("# Plan"), plan: true }, answer("ok"), { ...prompt("x"), plan: true }]);
    expect(turns.map((turn) => turn.plan === true)).toEqual([false, true, false, false]);
  });

  it("keeps each bubble's key and text when the oldest records drop off and new ones arrive", () => {
    const all = [
      prompt("one", "10:00:00"),
      answer("a", "10:00:01"),
      prompt("two", "10:01:00"),
      answer("b", "10:01:01"),
    ];
    const before = transcriptTurns(all);
    // The desktop sends the newest N: the window slid by one and the agent
    // wrote another message.
    const after = transcriptTurns([...all.slice(1), answer("c", "10:01:09")]);
    const shown = new Map(before.map((turn) => [turn.key, turn.text]));
    for (const turn of after) {
      if (shown.has(turn.key)) expect(turn.text).toBe(shown.get(turn.key));
    }
    expect(after.map((turn) => turn.text)).toEqual(["a", "two", "b", "c"]);
    expect(after.filter((turn) => shown.has(turn.key))).toHaveLength(3);
  });

  it("gives every bubble a distinct key, times missing or shared", () => {
    const turns = transcriptTurns([prompt("x"), answer("y"), prompt("z", "t"), answer("w", "t"), prompt("again", "t")]);
    expect(new Set(turns.map((turn) => turn.key)).size).toBe(turns.length);
  });
});

describe("slashCommand", () => {
  it("splits a slash command into its name and text", () => {
    expect(slashCommand("/clear")).toEqual({ name: "/clear", args: "" });
    expect(slashCommand("  /model opus\n")).toEqual({ name: "/model", args: "opus" });
    expect(slashCommand("/plugin:skill-name go")).toEqual({ name: "/plugin:skill-name", args: "go" });
    expect(slashCommand("/plan")).toEqual({ name: "/plan", args: "" });
    expect(slashCommand("/goal make the chat look like a chat\nleft the model")).toEqual({
      name: "/goal",
      args: "make the chat look like a chat\nleft the model",
    });
  });
  it("leaves a prompt that is not one a bubble", () => {
    expect(slashCommand("/home/me/x is broken")).toBeNull();
    expect(slashCommand("please run /clear")).toBeNull();
    expect(slashCommand("/")).toBeNull();
    expect(slashCommand("//comment")).toBeNull();
  });
  it("keeps a one-word setting on the rule and makes real text a message", () => {
    expect(commandArgsInline("")).toBe(true);
    expect(commandArgsInline("opus")).toBe(true);
    expect(commandArgsInline("fix tests")).toBe(false);
    expect(commandArgsInline("make the chat look like a chat")).toBe(false);
  });
  it("names what a picker command left set on its rule", () => {
    const [model, typed, plain] = transcriptTurns([
      { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "1" },
      { kind: "prompt", text: "/model opus", setting: "Opus 5.5", at: "2" },
      { kind: "prompt", text: "/clear", at: "3" },
    ]);
    expect(commandLabel(model.command!)).toBe("/model → Fable 5.2");
    expect(commandLabel(typed.command!)).toBe("/model opus → Opus 5.5");
    expect(commandLabel(plain.command!)).toBe("/clear");
  });
  it("folds commands sent one after another onto one rule", () => {
    const turns = transcriptTurns([
      { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "1" },
      { kind: "prompt", text: "/effort high", setting: "high", at: "2" },
      { kind: "prompt", text: "/plan write up a plan", at: "3" },
      { kind: "prompt", text: "/clear", at: "4" },
      { kind: "answer", text: "ok", at: "5" },
      { kind: "prompt", text: "/compact", at: "6" },
    ]);
    const runs = commandRuns(turns);
    expect([...runs.folded]).toEqual([0, 1]);
    expect(runs.lead.get(2)).toBe("/model → Fable 5.2 · /effort high → high");
    // A command with words under its rule ends the run: /clear stands alone.
    expect(runs.lead.has(3)).toBe(false);
    expect(runs.lead.has(5)).toBe(false);
    // A day chip between two commands keeps them apart.
    expect(commandRuns(turns, new Set([1])).folded.has(0)).toBe(false);
    expect([...commandRuns(turns, new Set([1])).folded]).toEqual([1]);
  });
  it("draws a repeated model pick and an effort as one rule, as both chats label it", () => {
    const names = { model: "Model", effort: "Effort" };
    const turns = transcriptTurns([
      { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "1" },
      { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "2" },
      { kind: "prompt", text: "/effort high", setting: "high", at: "3" },
      { kind: "prompt", text: "/clear", at: "4" },
    ]);
    const label = (command: Parameters<typeof readableCommandLabel>[0]) => readableCommandLabel(command, names);
    const runs = commandRuns(turns, new Set(), label);
    expect([...runs.folded]).toEqual([0, 1]);
    expect(`${runs.lead.get(2)} · ${label(turns[2].command!)}`).toBe("Model: Fable 5.2 · Effort: high");
    expect(label(turns[3].command!)).toBe("clear");
  });
  it("shows only the final model choice among consecutive settings", () => {
    const turns = transcriptTurns([
      { kind: "prompt", text: "/model", setting: "Fable 5.2", at: "1" },
      { kind: "prompt", text: "/effort high", at: "2" },
      { kind: "prompt", text: "/models", setting: "Opus 5.5", at: "3" },
      { kind: "prompt", text: "/model sonnet", setting: "Sonnet 5", at: "4" },
      { kind: "prompt", text: "/plan", at: "5" },
    ]);
    const runs = commandRuns(turns);
    expect([...runs.folded]).toEqual([0, 1, 2, 3]);
    expect(runs.lead.get(4)).toBe("/effort high · /model sonnet → Sonnet 5");
    expect([...runs.lead.keys()]).toEqual([4]);
    // When a model choice ends the run, it is rendered by that turn itself.
    expect(commandRuns(turns.slice(0, 4)).lead.get(3)).toBe("/effort high");
    expect(commandRuns([turns[0], turns[2]]).lead.size).toBe(0);
  });
  it("keeps repeated one-off and custom commands separate from settings", () => {
    const turns = transcriptTurns([
      { kind: "prompt", text: "/effort low", at: "1" },
      { kind: "prompt", text: "/effort high", at: "2" },
      { kind: "prompt", text: "/compact", at: "3" },
      { kind: "prompt", text: "/compact", at: "4" },
      { kind: "prompt", text: "/custom:skill", at: "5" },
      { kind: "prompt", text: "/model opus", at: "6" },
    ]);
    const runs = commandRuns(turns);
    expect([...runs.folded]).toEqual([0]);
    expect(runs.lead.size).toBe(0);
  });
  it("preserves model changes across conversation, days, and pending sends", () => {
    const first = { kind: "prompt", text: "/models", setting: "Fable 5.2", at: "1" } as const;
    const last = { kind: "prompt", text: "/models", setting: "Opus 5.5", at: "3" } as const;
    for (const middle of [
      { kind: "prompt", text: "hello", at: "2" } as const,
      { kind: "answer", text: "hello", at: "2" } as const,
      { kind: "prompt", text: "/models", pending: 1, at: "2" } as const,
    ]) {
      expect(commandRuns(transcriptTurns([first, middle, last])).folded.size).toBe(0);
    }
    expect(commandRuns(transcriptTurns([first, last]), new Set([1])).folded.size).toBe(0);
  });
  it("marks only prompts as commands", () => {
    const turns = transcriptTurns([
      { kind: "prompt", text: "/goal ship it", at: "1" },
      { kind: "answer", text: "/goal ship it", at: "2" },
      { kind: "prompt", text: "hello", at: "3" },
    ] as TranscriptEntry[]);
    expect(turns.map((turn) => turn.command)).toEqual([{ name: "/goal", args: "ship it" }, null, null]);
  });
});
