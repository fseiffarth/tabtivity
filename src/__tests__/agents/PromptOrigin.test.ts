import { describe, expect, it } from "vitest";

import { promptOrigins } from "../../lib/agents/prompt/origin";
import type { SentAgentPrompt } from "../../stores/agents/agentPrompts";
import type { TabEntry } from "../../stores/tabs";

const tab: TabEntry = { key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "session-abc", scheduleTargetId: "target-1" };
const row = (message: string, sent_at: string, extra: Partial<SentAgentPrompt> = {}): SentAgentPrompt =>
  ({ id: `${sent_at}-${message}`, message, created_at: sent_at, sent_at, tab_label: "Claude", tab_id: "session-abc", ...extra });
const turn = (key: string, text: string, stamp: string, cut = false) => ({ key, text, cut, stamp });

describe("where a chat's prompts were sent from", () => {
  it("names the phone of a phone row and the desktop for the rest", () => {
    const history = [
      row("fix the tests", "2026-12-04T10:00:00Z"),
      row("write\n  docs", "2026-12-04T10:05:00Z", { phone_device: "phone-a", phone_name: "Pixel 9" }),
      row("ship it", "2026-12-04T10:10:00Z", { phone_device: "phone-gone" }),
    ];
    const origins = promptOrigins(history, [
      turn("a", "fix the tests", "2026-12-04T10:00:02Z"),
      turn("b", "write docs", "2026-12-04T10:05:01Z"),
      turn("c", "ship it", "2026-12-04T10:10:00Z"),
      turn("d", "never recorded", "2026-12-04T10:20:00Z"),
    ], tab);
    expect(origins.get("a")).toEqual({ from: "desktop" });
    expect(origins.get("b")).toEqual({ from: "phone", name: "Pixel 9" });
    // A phone no longer paired when the row was written: a phone, unnamed.
    expect(origins.get("c")).toEqual({ from: "phone", name: undefined });
    // No row, no mark: an unknown origin is never drawn as the desktop.
    expect(origins.has("d")).toBe(false);
  });

  it("gives the same words sent twice each their own row, by time", () => {
    const history = [
      row("continue", "2026-12-04T09:00:00Z", { phone_device: "phone-a", phone_name: "Pixel" }),
      row("continue", "2026-12-04T09:30:00Z"),
    ];
    const origins = promptOrigins(history, [
      turn("first", "continue", "2026-12-04T09:00:03Z"),
      turn("second", "continue", "2026-12-04T09:30:03Z"),
    ], tab);
    expect(origins.get("first")).toEqual({ from: "phone", name: "Pixel" });
    expect(origins.get("second")).toEqual({ from: "desktop" });
  });

  it("matches a cut prompt by its opening, and never another tab's or a far-off row", () => {
    const long = "a".repeat(400);
    const origins = promptOrigins([
      row(long, "2026-12-04T08:00:00Z", { phone_device: "phone-a", phone_name: "Pixel" }),
      row("other tab", "2026-12-04T08:00:00Z", { tab_id: "someone-else", phone_device: "phone-a" }),
      row("much later", "2026-12-04T12:00:00Z", { phone_device: "phone-a" }),
    ], [
      turn("cut", "a".repeat(300), "2026-12-04T08:00:01Z", true),
      turn("foreign", "other tab", "2026-12-04T08:00:01Z"),
      turn("late", "much later", "2026-12-04T08:00:01Z"),
    ], tab);
    expect(origins.get("cut")).toEqual({ from: "phone", name: "Pixel" });
    expect(origins.has("foreign")).toBe(false);
    expect(origins.has("late")).toBe(false);
  });
});
