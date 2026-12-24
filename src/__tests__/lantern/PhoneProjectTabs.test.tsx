/** The Lantern project screen's tab bar, foot and grouped tab rows. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { groupTabRows, ProjectFoot, ProjectTabBar } from "../../../mobile-web/src/components/lantern/ProjectTabs";

afterEach(cleanup);

describe("the project screen's Lantern chrome", () => {
  it("marks the picked tab and reports a tap", () => {
    const onPick = vi.fn();
    render(<ProjectTabBar active="agents" onPick={onPick} tabs={[{ id: "agents", label: "Agents", count: 3 }, { id: "git", label: "Git" }]} />);
    expect(screen.getByRole("tab", { name: /Agents/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("tab", { name: "Git" }));
    expect(onPick).toHaveBeenCalledWith("git");
  });

  it("offers Shell only where the phone may start one", () => {
    render(<ProjectFoot label="New agent" press={{}} disabled={false} />);
    expect(screen.queryByRole("button", { name: /Shell/ })).toBeNull();
  });

  it("orders a tab's rows as this chat, this tab, end", () => {
    const rows = ["rename", "color", "schedule", "files", "archive", "close"].map((key) => ({ key, label: key, current: false, section: "x" }));
    const grouped = groupTabRows(rows, (key) => key.split(".").pop()!);
    expect(grouped.map((row) => `${row.group}:${row.key}`)).toEqual([
      "chat:schedule", "chat:files", "tab:rename", "tab:color", "end:archive", "end:close",
    ]);
    expect(grouped.every((row) => row.section === undefined)).toBe(true);
  });
});
