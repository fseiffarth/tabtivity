import { describe, expect, it } from "vitest";
import { OPENCODE_COMMAND_MS, PENDING_MS, pendingDueAt, type SentPrompt } from "../../lib/agents/sentPrompts";

const sent = (text: string, sentAt = 1_000): SentPrompt => ({ id: 1, text, sentAt });

describe("pendingDueAt", () => {
  it("keeps a prompt queued behind a working agent up while it works", () => {
    expect(pendingDueAt(sent("export it as html"), "opencode", 50_000)).toBe(50_000 + PENDING_MS);
    expect(pendingDueAt(sent("hello"), "claude", 0)).toBe(1_000 + PENDING_MS);
  });

  it("lets an OpenCode slash command go on its own clock, working or not", () => {
    // OpenCode runs /resume at once and never records it: a long turn must not
    // keep its bubble up.
    expect(pendingDueAt(sent("/resume"), "opencode", 500_000)).toBe(1_000 + OPENCODE_COMMAND_MS);
  });

  it("leaves other CLIs' slash commands to the transcript", () => {
    expect(pendingDueAt(sent("/compact"), "claude", 50_000)).toBe(50_000 + PENDING_MS);
  });
});
