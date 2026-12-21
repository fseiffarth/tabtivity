/**
 * The one title every side panel view starts its toolbar row with
 * (docs/side_panel_redesign_plan.md, "Shared kit"): the view's own name, its
 * count, and — only in the rail-switched dock — the steering heading class.
 */
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { SidePanelDockContext, SidePanelViewTitle } from "../../components/files/SidePanelViewTitle";

describe("SidePanelViewTitle", () => {
  it("names the view and shows a count only when there is one", () => {
    const { container, rerender } = render(<SidePanelViewTitle view="orange" count={3} />);
    const h = container.querySelector("h2")!;
    expect(h.dataset.view).toBe("orange");
    expect(h.textContent).toMatch(/3$/);
    expect(h.querySelector(".sp-count")?.textContent).toBe("3");
    rerender(<SidePanelViewTitle view="orange" count={0} />);
    expect(container.querySelector(".sp-count")).toBeNull();
  });

  it("is the steering heading only inside the dock", () => {
    const { container, rerender } = render(<SidePanelViewTitle view="git" />);
    expect(container.querySelector(".side-dock-view-title")).toBeNull();
    rerender(
      <SidePanelDockContext.Provider value>
        <SidePanelViewTitle view="git" flag="red" />
      </SidePanelDockContext.Provider>,
    );
    const h = container.querySelector<HTMLElement>(".side-dock-view-title")!;
    expect(h.tabIndex).toBe(-1);
    expect(h.querySelector(".sp-view-title-flag")).not.toBeNull();
  });

  it("lets a view replace its name", () => {
    const { container } = render(<SidePanelViewTitle view="files">Files / sections</SidePanelViewTitle>);
    expect(container.querySelector("h2")!.textContent).toBe("Files / sections");
  });
});
