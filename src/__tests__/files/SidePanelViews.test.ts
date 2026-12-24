/**
 * The one table both doors of the side panel (its view row and the edge rail)
 * read. A host-pinned project (`isHostPinned`: no local mirror) has nothing to
 * diverge from its host, so it gets no Orange view; Sessions stay, since the
 * host's tmux sessions are as real as on any remote project.
 */
import { describe, it, expect } from "vitest";
import {
  SIDE_PANEL_VIEWS,
  availableSidePanelViews,
  sidePanelViewAvailable,
  type SidePanelViewGates,
} from "../../components/files/sidePanelViews";
import { storedSidePanelView } from "../../lib/projects/sidePanelView";

const REMOTE: SidePanelViewGates = {
  inBox: false,
  projectId: "p1",
  remote: true,
  mirror: true,
  slurm: false,
  remarks: false,
  todo: false,
};

describe("side panel views", () => {
  it("a remote project with a mirror offers Orange and Sessions", () => {
    expect(sidePanelViewAvailable("orange", REMOTE)).toBe(true);
    expect(sidePanelViewAvailable("sessions", REMOTE)).toBe(true);
  });

  it("a pinned project offers no Orange view, but keeps Sessions", () => {
    const pinned = { ...REMOTE, mirror: false };
    expect(sidePanelViewAvailable("orange", pinned)).toBe(false);
    expect(sidePanelViewAvailable("sessions", pinned)).toBe(true);
    const views = availableSidePanelViews(pinned).map((d) => d.view);
    expect(views).not.toContain("orange");
    expect(views).toEqual(expect.arrayContaining(["files", "git", "sessions"]));
  });

  it("a local project offers neither, mirror or not", () => {
    const local = { ...REMOTE, remote: false };
    expect(sidePanelViewAvailable("orange", local)).toBe(false);
    expect(sidePanelViewAvailable("sessions", local)).toBe(false);
  });

  it("a panel last left on Tabby, now a cockpit view, opens on Files", () => {
    expect(storedSidePanelView("assistant")).toBe("files");
    expect(storedSidePanelView(undefined)).toBe("files");
    expect(storedSidePanelView("git")).toBe("git");
  });

  it("keeps the table in the rail's order, the app-wide Inbox first, then three contiguous groups", () => {
    expect(SIDE_PANEL_VIEWS.map((d) => d.view)).toEqual([
      "inbox",
      "files", "git", "remarks", "todo", "orange",
      "agents", "windows", "sessions", "jobs",
      "clis", "archive",
    ]);
    const groups = SIDE_PANEL_VIEWS.map((d) => d.group);
    expect(groups).toEqual([
      "app",
      "project", "project", "project", "project", "project",
      "running", "running", "running", "running",
      "app", "app",
    ]);
  });

  it("a scope's offered views keep the table's order, so the slot keys 1-9 follow it", () => {
    const all = availableSidePanelViews({ ...REMOTE, slurm: true, remarks: true, todo: true, inbox: true });
    expect(all.map((d) => d.view)).toEqual(SIDE_PANEL_VIEWS.map((d) => d.view));
    // Slot keys exist for the first nine after Inbox (which takes none): Jobs
    // is the ninth, CLIs and Archive have none.
    expect(all[9].view).toBe("jobs");
  });
});
