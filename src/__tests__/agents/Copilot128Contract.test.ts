import { describe, expect, it } from "vitest";
import { looksLikeDecisionPromptStripped } from "../../lib/agents/prompt/prompt";
import { readReaderLive } from "../../lib/agents/readerLive";
import type { ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";

function plainBuffer(rows: string[]): ReadableBufferLike {
  return { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) };
}

const W = 110;
const row = (text: string) => `│ ${text}`.padEnd(W - 1) + "│";
const RULE = `╭${"─".repeat(W - 2)}╮`;
const END = `╰${"─".repeat(W - 2)}╯`;

// Real GitHub Copilot CLI 1.0.128 (1.0.127 draws the same), the `Allow path
// access` approval under Assisted Permissions (`/permissions`, option 2), from
// scripts/verify-cli/copilot/assisted.sh: an `Approval check` row above the box,
// a third answer `No (Esc)` and `ctrl+e explain` in the key hints. The stub gives
// no safety verdict, so the judge's own summary of a compound command (1.0.128's
// "Assisted shell approval prompts summarize what long or compound commands do")
// was not drawn.
const ASSISTED = [
  "   Approval check",
  "     └ ! Confirmation required for shell path (/etc, hostname, +3 more)",
  "",
  RULE,
  row("Allow path access"),
  row("─".repeat(W - 4)),
  row("compound command touching paths outside the folder"),
  row(""),
  row("This action may read or write the following paths outside the paths currently allowed for this session."),
  row(""),
  row("/etc"),
  row(""),
  row("Do you want to allow this?"),
  row(""),
  row("❯ 1. Yes"),
  row("  2. Yes, and remember these paths for this session"),
  row("  3. No (Esc)"),
  row(""),
  row("↑/↓ navigate · ctrl+e explain · enter select · esc cancel"),
  END,
];

describe("Copilot 1.0.128 terminal contract", () => {
  it("reads the Assisted Permissions path approval as a three-answer question", () => {
    const live = readReaderLive(plainBuffer(ASSISTED), "Copilot", W);
    expect(live.question?.options.map((o) => o.label)).toEqual([
      "Yes",
      "Yes, and remember these paths for this session",
      "No (Esc)",
    ]);
    expect(live.question?.current).toBe(0);
    expect(live.ask).toEqual(["Do you want to allow this?"]);
  });

  it("lights the decision lamp for it", () => {
    expect(looksLikeDecisionPromptStripped(ASSISTED.join("\n"))).toBe(true);
  });
});
