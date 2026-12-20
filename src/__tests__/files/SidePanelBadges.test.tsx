/**
 * The one badge rule of the side panel's rail and view strip: a number for
 * things to act on (Diverged, Sessions, Jobs), a dot for state (Git's next
 * step, Agents needing a decision), nothing for Archive, and a number that is
 * not known yet left out. The counts reach the rail through
 * `stores/sidePanelCounts`, last known value per scope.
 */
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { SIDE_PANEL_VIEWS } from "../../components/files/sidePanelViews";
import { SidePanelViewBadge, sidePanelBadgeOf, withBadgeWord } from "../../components/files/SidePanelViewBadge";
import { useSidePanelCountsStore } from "../../stores/sidePanelCounts";

beforeEach(() => useSidePanelCountsStore.setState({ byScope: {} }));

describe("sidePanelBadgeOf", () => {
  const counts = { diverged: 4, sessions: 2, jobs: 7 };

  it("is a number for Diverged, Sessions and Jobs", () => {
    expect(sidePanelBadgeOf("orange", { counts })).toMatchObject({ kind: "count", value: 4 });
    expect(sidePanelBadgeOf("sessions", { counts })).toMatchObject({ kind: "count", value: 2 });
    expect(sidePanelBadgeOf("jobs", { counts })).toMatchObject({ kind: "count", value: 7 });
  });

  it("is a dot for Git's next step and for Agents needing a decision", () => {
    expect(sidePanelBadgeOf("git", { counts: {}, gitFlag: "var(--warning)" })).toMatchObject({
      kind: "dot",
      color: "var(--warning)",
      wordKey: "sidePanel.badgeGitDirty",
    });
    expect(sidePanelBadgeOf("git", { counts: {}, gitFlag: "var(--success)" })).toMatchObject({
      wordKey: "sidePanel.badgeGitUnpushed",
    });
    expect(sidePanelBadgeOf("agents", { counts: {}, agentsDecision: true })).toMatchObject({ kind: "dot" });
  });

  it("is nothing for Archive, whatever else is known", () => {
    expect(sidePanelBadgeOf("archive", { counts, gitFlag: "var(--warning)", agentsDecision: true })).toBeNull();
  });

  it("leaves out a number not known yet, and a zero, never drawing 0", () => {
    expect(sidePanelBadgeOf("orange", { counts: {} })).toBeNull();
    expect(sidePanelBadgeOf("sessions", { counts: { sessions: 0 } })).toBeNull();
    expect(sidePanelBadgeOf("jobs", { counts: { diverged: 3 } })).toBeNull();
  });

  it("gives every other view none", () => {
    const given = new Set(["orange", "sessions", "jobs", "git", "agents"]);
    for (const d of SIDE_PANEL_VIEWS.filter((v) => !given.has(v.view))) {
      expect(sidePanelBadgeOf(d.view, { counts, gitFlag: "var(--warning)", agentsDecision: true })).toBeNull();
    }
  });

  it("names its state in the title, so a dot is never only a colour", () => {
    const t = (key: string, vars?: Record<string, string | number>) => `${key}:${vars?.count ?? ""}`;
    const badge = sidePanelBadgeOf("sessions", { counts });
    expect(withBadgeWord("Sessions", badge, t as never)).toBe("Sessions (sidePanel.badgeSessions:2)");
    expect(withBadgeWord("Files", null, t as never)).toBe("Files");
  });
});

describe("SidePanelViewBadge", () => {
  it("draws a number chip, capped at 99+, and a dot in its colour", () => {
    const { container, rerender } = render(<SidePanelViewBadge badge={{ kind: "count", value: 12, wordKey: "sidePanel.badgeJobs" }} />);
    expect(container.querySelector(".sp-view-badge")?.textContent).toBe("12");
    rerender(<SidePanelViewBadge badge={{ kind: "count", value: 250, wordKey: "sidePanel.badgeJobs" }} />);
    expect(container.querySelector(".sp-view-badge")?.textContent).toBe("99+");
    rerender(<SidePanelViewBadge badge={{ kind: "dot", color: "var(--info)", wordKey: "sidePanel.badgeGitStaged" }} />);
    expect((container.querySelector(".side-panel-rail-flag") as HTMLElement).style.backgroundColor).toBe("var(--info)");
    rerender(<SidePanelViewBadge badge={null} />);
    expect(container.firstChild).toBeNull();
  });
});

describe("sidePanelCounts store", () => {
  it("keeps the last known value per scope and merges a field at a time", () => {
    const { setCounts } = useSidePanelCountsStore.getState();
    setCounts("a", { diverged: 2 });
    setCounts("a", { sessions: 1 });
    setCounts("b", { jobs: 4 });
    expect(useSidePanelCountsStore.getState().byScope).toEqual({
      a: { diverged: 2, sessions: 1 },
      b: { jobs: 4 },
    });
  });

  it("a field written as unknown leaves the last known one, and an equal write changes nothing", () => {
    const { setCounts } = useSidePanelCountsStore.getState();
    setCounts("a", { diverged: 2 });
    const before = useSidePanelCountsStore.getState().byScope;
    setCounts("a", { diverged: undefined });
    setCounts("a", { diverged: 2 });
    expect(useSidePanelCountsStore.getState().byScope).toBe(before);
    expect(before.a.diverged).toBe(2);
  });

  it("takes a real zero, so a cleared list stops badging", () => {
    const { setCounts } = useSidePanelCountsStore.getState();
    setCounts("a", { sessions: 3 });
    setCounts("a", { sessions: 0 });
    expect(useSidePanelCountsStore.getState().byScope.a.sessions).toBe(0);
  });
});
