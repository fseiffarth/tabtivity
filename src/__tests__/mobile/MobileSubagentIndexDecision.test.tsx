/**
 * The phone's subagent index rows: a helper waiting on the user's decision wears
 * the decision mark (display only); a helper with no such reading, and any
 * other subagent, keeps the working mark.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { SubagentIndexGroups } from "../../../mobile-web/src/components/SubagentIndexGroups";
import type { TranscriptEntry } from "../../../mobile-web/src/api";

const entry = (text: string, over: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  kind: "agent", text, role: "codex", subagent: `tok-${text}`, running: true, background: true, helper: true, ...over,
});

describe("the phone's subagent index", () => {
  it("marks a helper waiting on a decision, and only that one", () => {
    render(<SubagentIndexGroups agents={[entry("asks", { decision: true }), entry("works"), entry("plain", { helper: undefined })]} busy={false} onOpen={() => {}} />);
    const row = (name: RegExp) => screen.getByRole("button", { name });
    expect(row(/asks/).querySelector(".agent-status.question")).toBeTruthy();
    expect(row(/asks/).querySelector(".agent-status")?.getAttribute("aria-label")).toBe("This helper waits for your answer. Answer it in its Terminal on the desktop.");
    expect(row(/works/).querySelector(".agent-status.working")).toBeTruthy();
    expect(row(/works/).querySelector(".agent-status.question")).toBeNull();
    expect(row(/plain/).querySelector(".agent-status.working")).toBeTruthy();
  });

  it("does not mark a decision of a helper that is no longer at work", () => {
    render(<SubagentIndexGroups agents={[entry("done", { decision: true, running: false, finished: true })]} busy={false} onOpen={() => {}} />);
    expect(screen.getByRole("button", { name: /done/ }).querySelector(".agent-status.question")).toBeNull();
  });
});
