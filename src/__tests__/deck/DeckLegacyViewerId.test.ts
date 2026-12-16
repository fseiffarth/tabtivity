/**
 * A deck tab an older build saved carries the deck viewer's old id, `eldeck`.
 * Restoring it must come back as today's `tabdeck`, or the restored tab would
 * name a viewer `FileViewerPane` no longer dispatches and open as plain text.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { restoreSavedTab } from "../../stores/tabs/tabEntries";
import { tabKindLabelKey } from "../../components/tabs/TabHoverCard";
import type { InternalViewer } from "../../lib/viewers/fileUtils";

const ctx = { defaultCwd: "/p", scope: "p1", agentRoots: [] };
const LEGACY = "eldeck" as InternalViewer;

describe("a saved deck tab's legacy viewer id", () => {
  it("is restored as tabdeck, path untouched", () => {
    const tab = restoreSavedTab(
      { key: "embed-1", label: "talk.eldeck.json", cmd: "", cwd: "/p", kind: "embed", embedPath: "/p/talk.eldeck.json", viewer: LEGACY },
      ctx,
    );
    expect(tab.viewer).toBe("tabdeck");
    // The file keeps its own name: nothing renames a user's deck.
    expect(tab.embedPath).toBe("/p/talk.eldeck.json");
  });

  it("leaves every other viewer id alone", () => {
    const tab = restoreSavedTab(
      { key: "embed-2", label: "a.pdf", cmd: "", cwd: "/p", kind: "embed", embedPath: "/p/a.pdf", viewer: "pdf" },
      ctx,
    );
    expect(tab.viewer).toBe("pdf");
  });

  it("is labelled as a presentation in the hover card and the Archive", () => {
    expect(tabKindLabelKey({ kind: "embed", viewer: LEGACY })).toBe("viewerLabel.tabdeck");
    expect(tabKindLabelKey({ kind: "embed", viewer: "tabdeck" })).toBe("viewerLabel.tabdeck");
  });
});
