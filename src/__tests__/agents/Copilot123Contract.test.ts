import { describe, expect, it } from "vitest";
import { looksLikeDecisionPromptStripped } from "../../lib/agents/prompt/prompt";

// Real GitHub Copilot CLI 1.0.123 (1.0.122 draws the same), a 30-line `create`
// approval in a 110x14 pane, from scripts/verify-cli/copilot/screens.sh: the
// box keeps its title and the selected answer and hides answers 2 and 3.
const CLIPPED = [
  "│   Create file                                                                                                  │",
  "│  b.txt  +30   -0                                                                                                 │",
  "│  ↓ 31 more lines below · pgdn/space to scroll                                                                │",
  "│  Do you want to create /work/b.txt?                                                                          │",
  "│    ❯   1. Yes                                                                                                      │",
  "│   ↑/↓  to navigate · pgup/pgdn to scroll · enter to select · esc to cancel                                     │",
].join("\n");

describe("Copilot 1.0.123 terminal contract", () => {
  it("lights the decision lamp for an approval clipped to its first answer", () => {
    expect(looksLikeDecisionPromptStripped(CLIPPED)).toBe(true);
  });

  it("does not light it for the scroll hint without a question, or a lone numbered row", () => {
    expect(looksLikeDecisionPromptStripped("  ↓ 31 more lines below · pgdn/space to scroll\n  Output so far")).toBe(false);
    expect(looksLikeDecisionPromptStripped("Do you want to create /work/b.txt?\n ❯ 1. Yes")).toBe(false);
  });
});
