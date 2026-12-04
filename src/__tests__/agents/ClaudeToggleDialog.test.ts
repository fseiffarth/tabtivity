import { describe, expect, it } from "vitest";
import { answerKeys, readReaderLive } from "../../lib/agents/readerLive";
import { selectSignature } from "../../../mobile-web/src/terminal/selectPrompt";
import type { ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";

function plainBuffer(rows: string[]): ReadableBufferLike {
  return { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) };
}

const DOWN = "\u001b[B";
const UP = "\u001b[A";

/** Claude Code's settings form after a finished turn, as the user's screen showed it (2026-12-03). */
function form(marked: number, history = "on"): string[] {
  const rows = [
    ["How you use Claude here", "Mixed"],
    ["Also scan shell history", history],
    ["Also scan your other repos", "off"],
  ];
  return [
    "⏺ What does a home-row key type when you press it, for example A on the left?",
    "",
    "✻ Sautéed for 2m 34s · done 15:18",
    "─".repeat(100),
    " Teach auto mode about your environment?",
    "",
    " Claude Code reads this project, your recent Claude sessions, and optionally your shell history and other repositories.",
    " Claude analyzes this data and customizes auto mode to make better decisions.",
    "",
    ...rows.map(([label, value], index) => `${index === marked ? " ❯ " : "   "}${label.padEnd(28)}${value}`),
    "",
    `${marked === 3 ? " ❯ " : "   "}Continue`,
    "",
    " ↑/↓ to navigate · Space to toggle · Esc to cancel",
  ];
}

describe("Claude Code's toggle form in the Chat card", () => {
  it("reads the settings as toggles and Continue as the action, under the form's own heading", () => {
    const live = readReaderLive(plainBuffer(form(2)), "Claude", 120);
    const question = live.question!;
    expect(question.options.map((option) => [option.label, option.description, option.toggle ?? false])).toEqual([
      ["How you use Claude here", "Mixed", true],
      ["Also scan shell history", "on", true],
      ["Also scan your other repos", "off", true],
      ["Continue", undefined, false],
    ]);
    expect(question.current).toBe(2);
    // The finished turn's row is the session's, not the form's.
    expect(live.context).toEqual([" Teach auto mode about your environment?"]);
    expect(live.ask.join(" ")).toMatch(/^Claude Code reads this project/u);
  });

  it("walks to a setting and presses Space; walks to Continue and presses Enter", () => {
    const question = readReaderLive(plainBuffer(form(2)), "Claude", 120).question!;
    expect(answerKeys(question, question.options[0])).toEqual([UP, UP, " "]);
    expect(answerKeys(question, question.options[2])).toEqual([" "]);
    expect(answerKeys(question, question.options[3])).toEqual([DOWN, "\r"]);
  });

  it("reads a toggled value as a new step, so the card takes the next click", () => {
    const before = readReaderLive(plainBuffer(form(1, "on")), "Claude", 120).question!;
    const after = readReaderLive(plainBuffer(form(1, "off")), "Claude", 120).question!;
    expect(selectSignature(after)).not.toBe(selectSignature(before));
  });
});
