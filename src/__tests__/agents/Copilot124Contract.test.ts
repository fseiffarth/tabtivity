import { describe, expect, it } from "vitest";
import { readReaderLive } from "../../lib/agents/readerLive";
import type { ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";

function plainBuffer(rows: string[]): ReadableBufferLike {
  return { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) };
}

const RULE = "─".repeat(110);

// Real GitHub Copilot CLI 1.0.124, an `ask_user` form whose question runs 41
// lines, from scripts/verify-cli/copilot/ask.sh. 1.0.123 scrolled the question's
// tail into view and cut the answers down to the selected one ("Alpha", no
// card); 1.0.124 keeps every answer on screen and hints `pgdn to scroll`.
const LONG_14 = [
  " [Current]  Sessions   Issues   Pull requests   Gists",
  "",
  " ".repeat(109) + "┃",
  RULE,
  " Copilot needs information.",
  " Detail line 1 of a long question about the plan.",
  " ↓ 40 more lines below · pgdn to scroll",
  "",
  " choice:",
  " ❯ Alpha",
  "   Beta",
  "",
  " ↑/↓ select · enter accept · ctrl+d decline · esc cancel",
  RULE,
];

describe("Copilot 1.0.124 terminal contract", () => {
  it("reads a long ask_user form's visible answers as a question", () => {
    const live = readReaderLive(plainBuffer(LONG_14), "Copilot", 110);
    expect(live.question?.options.map((o) => o.label)).toEqual(["Alpha", "Beta"]);
    expect(live.question?.current).toBe(0);
    expect(live.ask).toEqual(["choice:"]);
  });
});
