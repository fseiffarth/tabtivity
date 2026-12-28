/** The phone chat's lamp strip under Lantern, and the card that docks. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActivityTab } from "../../../mobile-web/src/api";
import { DockedCard } from "../../../mobile-web/src/components/DockedCard";
import { LampStrip } from "../../../mobile-web/src/components/lantern/LampStrip";
import { tabLook } from "../../../mobile-web/src/components/lantern/phoneLantern";

const row = (id: string, label: string, more: Partial<ActivityTab> = {}): ActivityTab =>
  ({ id, label, kind: "agent", agent_label: "Claude", agent_status: "working", available: true, viewer_busy: false, project_id: "p1", project_label: "atlas", ...more });

afterEach(cleanup);

describe("the chat's lamp strip", () => {
  it("opens another chat, and blooms on the lamp of the chat on screen", () => {
    const onOpen = vi.fn();
    const onCurrent = vi.fn();
    const here = row("a", "Fix login");
    const other = row("b", "Parser", { project_id: "p2" });
    render(<LampStrip rows={[other, row("c", "Gone", { available: false })]} current={here} currentLook={tabLook(here)} onCurrent={onCurrent} onOpen={onOpen} />);
    const mine = screen.getByRole("button", { name: /Fix login/ });
    expect(mine.getAttribute("aria-current")).toBe("true");
    fireEvent.click(mine);
    expect(onCurrent).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Parser/ }));
    expect(onOpen).toHaveBeenCalledWith(other);
    expect((screen.getByRole("button", { name: /Gone/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shares the row between two lamps, and not between three", () => {
    const here = row("a", "Fix login");
    const strip = (rows: ActivityTab[]) => <LampStrip rows={rows} current={here} currentLook={tabLook(here)} onCurrent={() => {}} onOpen={() => {}} />;
    const { rerender } = render(strip([here, row("b", "Parser")]));
    const nav = screen.getByRole("navigation");
    expect(nav.hasAttribute("data-pair")).toBe(true);
    // The chat on screen counts though it is not in the list (it is idle).
    rerender(strip([row("b", "Parser")]));
    expect(nav.hasAttribute("data-pair")).toBe(true);
    rerender(strip([here, row("b", "Parser"), row("c", "Docs")]));
    expect(nav.hasAttribute("data-pair")).toBe(false);
  });
});

function Host() {
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [docked, setDocked] = useState(false);
  return <>
    <button onClick={() => setDocked((on) => !on)}>turn</button>
    <section data-testid="stream"><DockedCard enabled dock={docked ? dock : null}><input aria-label="answer" /></DockedCard></section>
    <div ref={setDock} data-testid="dock" />
  </>;
}

describe("a docked card", () => {
  it("moves between the stream and the dock as the same element, with what was typed", () => {
    render(<Host />);
    const field = screen.getByRole("textbox", { name: "answer" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "half an answer" } });
    act(() => { fireEvent.click(screen.getByText("turn")); });
    expect(screen.getByTestId("dock").contains(field)).toBe(true);
    act(() => { fireEvent.click(screen.getByText("turn")); });
    expect(screen.getByTestId("stream").contains(field)).toBe(true);
    expect(screen.getByRole("textbox", { name: "answer" })).toBe(field);
    expect(field.value).toBe("half an answer");
  });
});
