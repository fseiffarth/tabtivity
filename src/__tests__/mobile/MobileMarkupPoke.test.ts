// The Mobile host's `refresh` poke for the `markup` slice (a tab it spawned
// asked or ticked, `docs/headless_mcp_plan.md` phase 1b) must reach the
// window's markup views the way its own listener's change does: as
// `markup-mcp-changed`, which `usePdfMarkup` and the cockpit re-read on, and
// — the host wrote a markup object — `markups-changed`, which the open views
// and the markups list re-read on (`docs/markup_objects_plan.md` §2.2).
import { emit } from "@tauri-apps/api/event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));
vi.mock("../../components/files/useAlertsFeed", () => ({ useAlertsFeed: () => ({ enabled: false, items: [] }) }));

import { emitMarkupChanged } from "../../components/mobile/MobileBridgeHost";
import { MARKUP_MCP_CHANGED } from "../../lib/viewers/markupQuestions";
import { MARKUPS_CHANGED } from "../../lib/viewers/markups";

describe("the markup poke", () => {
  afterEach(() => vi.restoreAllMocks());

  it("broadcasts the event the markup views listen for", async () => {
    vi.mocked(emit).mockResolvedValue(undefined);
    await emitMarkupChanged();
    expect(emit).toHaveBeenCalledWith(MARKUP_MCP_CHANGED);
    expect(MARKUP_MCP_CHANGED).toBe("markup-mcp-changed");
  });

  it("also rings markups-changed, for every project, so object views re-read", async () => {
    vi.mocked(emit).mockResolvedValue(undefined);
    await emitMarkupChanged();
    expect(emit).toHaveBeenCalledWith(MARKUPS_CHANGED, {});
    expect(MARKUPS_CHANGED).toBe("markups-changed");
  });

  it("rings markups-changed even when the asks event cannot be sent", async () => {
    vi.mocked(emit).mockImplementation(async (event) => {
      if (event === MARKUP_MCP_CHANGED) throw new Error("no IPC");
    });
    await emitMarkupChanged();
    expect(emit).toHaveBeenCalledWith(MARKUPS_CHANGED, {});
  });

  it("never throws when the event cannot be sent", async () => {
    vi.mocked(emit).mockRejectedValue(new Error("no IPC"));
    await expect(emitMarkupChanged()).resolves.toBeUndefined();
  });
});
