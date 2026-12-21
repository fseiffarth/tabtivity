/**
 * The window's invoke surface for the coordination lane (`commands/tabs_mcp.rs`):
 * the user's post, the board's round counter and Stop, and the fold's
 * tab-to-tab filter that keeps the user's and the app's messages out of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { holdTabMessages, postTabMessage, tabMessagesBoard } from "../../lib/window/tabsMcp";
import { lastSenderTo } from "../../components/lantern/LanternQuay";

const mocked = vi.mocked(invoke);

describe("tab coordination client", () => {
  beforeEach(() => mocked.mockReset());
  afterEach(() => mocked.mockReset());

  it("posts to one tab or to the board with the saved tab id and the text only", async () => {
    mocked.mockResolvedValue({ notice: "n", scheduleTargetIds: ["s1"] });
    await postTabMessage("p1", "hello", "tab-a");
    expect(mocked).toHaveBeenLastCalledWith("tabs_mcp_post", { scope: "p1", toTabId: "tab-a", text: "hello" });
    await postTabMessage("p1", "to all");
    expect(mocked).toHaveBeenLastCalledWith("tabs_mcp_post", { scope: "p1", toTabId: null, text: "to all" });
  });

  it("reads the board state and answers null on a backend without it", async () => {
    mocked.mockResolvedValueOnce({ available: true, held: false, round: 2, maxRounds: 6 });
    expect(await tabMessagesBoard("p1")).toEqual({ available: true, held: false, round: 2, maxRounds: 6 });
    mocked.mockRejectedValueOnce(new Error("unknown command"));
    expect(await tabMessagesBoard("p1")).toBeNull();
  });

  it("stops and resumes the scope", async () => {
    mocked.mockResolvedValue(undefined);
    await holdTabMessages("p1", true);
    expect(mocked).toHaveBeenLastCalledWith("tabs_mcp_hold", { scope: "p1", hold: true });
    await holdTabMessages("p1", false);
    expect(mocked).toHaveBeenLastCalledWith("tabs_mcp_hold", { scope: "p1", hold: false });
  });

  it("never takes a user's message for a sending tab", () => {
    const now = Date.now();
    const sentAt = new Date(now - 1000).toISOString();
    const fromUser = { id: "m1", fromTab: "", toTab: "tab-b", sentAt, text: "go", read: false, kind: "user" as const };
    expect(lastSenderTo([fromUser], "tab-b", now)).toBeNull();
    const fromTab = { ...fromUser, id: "m2", fromTab: "tab-a", kind: "tab" as const };
    expect(lastSenderTo([fromUser, fromTab], "tab-b", now)?.fromTab).toBe("tab-a");
  });
});
