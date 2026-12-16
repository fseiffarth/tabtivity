import { describe, expect, it } from "vitest";
import { looksLikeDecisionPromptStripped } from "../../lib/agents/prompt/prompt";

// Real GitHub Copilot CLI 1.0.127 (1.0.125 draws the same words), approvals in
// a 110x14 pane, from scripts/verify-cli/copilot/scroll.sh: a 30-line shell
// command ("pgdn/space to view before approving": Enter does nothing until it
// is scrolled to the end; 1.0.126 draws the Yes unhighlighted until then, the
// text is the same) and a long `create` after Page Down.
const SHELL_CLIPPED = [
  "│ write a file                                                                                               │",
  "│ │ printf '%s' 'line 1 of the new file                                                                    │ │",
  "│ │ line 2 of the new file                                                                                 │ │",
  "│ ↓ 29 more lines below · pgdn/space to view before approving                                                │",
  "│ Do you want to run this command?                                                                           │",
  "│ ❯ 1. Yes                                                                                                   │",
  "│ ↑/↓ to navigate · pgup/pgdn to scroll · enter to select · esc to cancel                                    │",
].join("\n");

const SHELL_SCROLLED = SHELL_CLIPPED.replace(
  "↓ 29 more lines below · pgdn/space to view before approving",
  "↑ 8 above · ↓ 21 more lines below · pgdn/space to view before approving",
);

const CREATE_SCROLLED = [
  "│ Create file                                                                                                │",
  "│  3 +   line 3 of the new file                                                                              │",
  "│ ↑ 4 above · ↓ 27 more lines below · pgup/pgdn to scroll                                                    │",
  "│ Do you want to create /work/c.txt?                                                                         │",
  "│ ❯ 1. Yes                                                                                                   │",
  "│ ↑/↓ to navigate · pgup/pgdn to scroll · enter to select · esc to cancel                                    │",
].join("\n");

describe("Copilot 1.0.127 terminal contract", () => {
  it("lights the decision lamp for a clipped shell approval, before and after scrolling", () => {
    expect(looksLikeDecisionPromptStripped(SHELL_CLIPPED)).toBe(true);
    expect(looksLikeDecisionPromptStripped(SHELL_SCROLLED)).toBe(true);
  });

  it("lights it for a clipped create approval that was scrolled", () => {
    expect(looksLikeDecisionPromptStripped(CREATE_SCROLLED)).toBe(true);
  });

  it("does not light it for the hint without a question", () => {
    expect(looksLikeDecisionPromptStripped("  ↓ 29 more lines below · pgdn/space to view before approving\n  Output so far")).toBe(false);
  });
});
