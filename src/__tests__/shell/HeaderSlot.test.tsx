/**
 * `HeaderSlot` + `header_pins`: right-click an icon to pin it into the bar or
 * fold it behind the chevron, and the chevron exists only for what folds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { HeaderSlot } from "../../components/header/HeaderSlot";
import { headerPinDefaults, isHeaderPinned, orderedHeaderIds, toggleHeaderPin, type HeaderItemId } from "../../lib/headerPins";
import { MOBILE_HOST_KEY } from "../../lib/brand";
import type { Settings } from "../../types";
import { useHeaderSlotsStore } from "../../stores/headerSlots";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { useSettingsStore } from "../../stores/settings";

const updateSettings = vi.fn(() => Promise.resolve());

beforeEach(() => {
  localStorage.clear();
  useHeaderSlotsStore.setState({ present: {}, drag: null, foldPeek: null });
  useHeaderHoverMenuStore.setState({ openId: null, held: false });
  useSettingsStore.setState({ settings: {} as never, updateSettings } as never);
});

afterEach(async () => {
  cleanup();
  // A drag swallows the click right after it, until the next macrotask.
  await new Promise((done) => setTimeout(done, 0));
  updateSettings.mockClear();
});

describe("headerPins", () => {
  it("pins the global apps, VPN and Machines and folds the other readouts by default", () => {
    expect(isHeaderPinned(undefined, "mail")).toBe(true);
    expect(isHeaderPinned(undefined, "vpn")).toBe(true);
    expect(isHeaderPinned(undefined, "machines")).toBe(true);
    expect(isHeaderPinned(undefined, "resources")).toBe(false);
    expect(isHeaderPinned(undefined, "battery")).toBe(false);
    expect(isHeaderPinned({ mail: false, battery: true }, "mail")).toBe(false);
    expect(isHeaderPinned({ mail: false, battery: true }, "battery")).toBe(true);
  });

  it("drops an override that flips back to the default", () => {
    const folded = toggleHeaderPin(undefined, "mail");
    expect(folded).toEqual({ mail: false });
    expect(toggleHeaderPin(folded, "mail")).toEqual({});
  });

  it("keeps the phone icon in the bar until Mobile is on or its guide was opened", () => {
    const off = headerPinDefaults({} as Settings);
    expect(isHeaderPinned(undefined, "mobile", off)).toBe(true);
    expect(isHeaderPinned(undefined, "battery", off)).toBe(false);
    const on = { [MOBILE_HOST_KEY]: { enabled: true } } as unknown as Settings;
    expect(isHeaderPinned(undefined, "mobile", headerPinDefaults(on))).toBe(false);
    const seen = { mobile_setup_seen: true } as Settings;
    expect(isHeaderPinned(undefined, "mobile", headerPinDefaults(seen))).toBe(false);
    // Not loaded yet: no nudge, so an enabled Mobile never flashes into the bar.
    expect(isHeaderPinned(undefined, "mobile", headerPinDefaults(null))).toBe(false);
  });

  it("saves a hide of the nudged phone icon as an override", () => {
    const off = headerPinDefaults({} as Settings);
    expect(toggleHeaderPin(undefined, "mobile", off)).toEqual({ mobile: false });
    expect(isHeaderPinned({ mobile: false }, "mobile", off)).toBe(false);
  });
});

const box = (left: number, width: number) =>
  ({ left, right: left + width, width, top: 0, bottom: 40, height: 40, x: left, y: 0, toJSON() {} }) as DOMRect;

describe("HeaderSlot", () => {
  it("keeps a pinned item in the bar and folds an unpinned one", () => {
    render(
      <>
        <HeaderSlot id="mail"><i data-testid="mail" /></HeaderSlot>
        <HeaderSlot id="battery"><i data-testid="battery" /></HeaderSlot>
      </>,
    );
    expect(screen.getByTestId("mail").parentElement!.getAttribute("data-folded")).toBe("false");
    expect(screen.getByTestId("battery").parentElement!.getAttribute("data-folded")).toBe("true");
  });

  it("keeps the phone icon unfolded while Mobile was never set up", () => {
    render(<HeaderSlot id="mobile"><i data-testid="mobile" /></HeaderSlot>);
    expect(screen.getByTestId("mobile").parentElement!.getAttribute("data-folded")).toBe("false");
    act(() => useSettingsStore.setState({ settings: { mobile_setup_seen: true } as never } as never));
    expect(screen.getByTestId("mobile").parentElement!.getAttribute("data-folded")).toBe("true");
  });

  it("shows everything while the chevron is expanded", () => {
    useSettingsStore.setState({ settings: { header_status_expanded: true } as never } as never);
    render(<HeaderSlot id="battery"><i data-testid="battery" /></HeaderSlot>);
    expect(screen.getByTestId("battery").parentElement!.getAttribute("data-folded")).toBe("false");
  });

  it("right-click offers to fold a pinned item and saves the override", () => {
    render(<HeaderSlot id="mail"><i data-testid="mail" /></HeaderSlot>);
    fireEvent.contextMenu(screen.getByTestId("mail"));
    fireEvent.click(screen.getByText("Hide behind the chevron"));
    expect(updateSettings).toHaveBeenCalledWith({ header_pins: { mail: false } });
  });

  it("right-click offers to pin a folded item", () => {
    render(<HeaderSlot id="battery"><i data-testid="battery" /></HeaderSlot>);
    fireEvent.contextMenu(screen.getByTestId("battery"));
    fireEvent.click(screen.getByText("Always show in the status bar"));
    expect(updateSettings).toHaveBeenCalledWith({ header_pins: { battery: true } });
  });

  it("leaves a right-click inside the item's own popover alone", () => {
    render(
      <HeaderSlot id="mail">
        <div className="tab-new-menu"><i data-testid="inner" /></div>
      </HeaderSlot>,
    );
    fireEvent.contextMenu(screen.getByTestId("inner"));
    expect(screen.queryByText("Hide behind the chevron")).toBeNull();
  });

  it("folds an icon dropped on the collapsed chevron, opening the folded icons on the way", () => {
    render(
      <div>
        <HeaderSlot id="mail"><i data-testid="mail" /></HeaderSlot>
        <HeaderSlot id="calendar"><i /></HeaderSlot>
        <div data-header-side="status">
          <HeaderSlot id="battery"><i data-testid="battery" /></HeaderSlot>
          <button className="status-cluster-toggle" data-testid="toggle" />
        </div>
      </div>,
    );
    const left: Record<string, number> = { mail: 0, calendar: 40 };
    document.querySelectorAll<HTMLElement>("[data-header-slot]").forEach((el) => {
      // A folded slot is `display: none`: no box.
      el.getBoundingClientRect = () =>
        el.dataset.folded === "true" ? box(0, 0) : box(left[el.dataset.headerSlot!] ?? 120, 32);
    });
    screen.getByTestId("toggle").getBoundingClientRect = () => box(160, 30);
    const battery = screen.getByTestId("battery").parentElement!;
    expect(battery.getAttribute("data-folded")).toBe("true");

    fireEvent.pointerDown(screen.getByTestId("mail").parentElement!, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 170, clientY: 10 });
    expect(battery.getAttribute("data-folded")).toBe("false");
    fireEvent.pointerUp(window, { clientX: 170, clientY: 10 });

    expect(updateSettings).toHaveBeenCalledWith({
      header_order: expect.arrayContaining(["status:mail"]),
      header_pins: { mail: false },
    });
    // The peek ends with the drag; the saved collapsed state never changed.
    expect(battery.getAttribute("data-folded")).toBe("true");
  });

  it("folds the gear dropped on the chevron and keeps hover menus shut while dragging", () => {
    render(
      <div>
        <HeaderSlot id="settings"><i data-testid="gear" /></HeaderSlot>
        <div data-header-side="status">
          <button className="status-cluster-toggle" data-testid="toggle" />
        </div>
      </div>,
    );
    screen.getByTestId("gear").parentElement!.getBoundingClientRect = () => box(0, 32);
    screen.getByTestId("toggle").getBoundingClientRect = () => box(160, 30);
    act(() => useHeaderHoverMenuStore.getState().open("settings"));

    fireEvent.pointerDown(screen.getByTestId("gear").parentElement!, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 170, clientY: 10 });
    expect(useHeaderHoverMenuStore.getState().openId).toBeNull();
    act(() => useHeaderHoverMenuStore.getState().open("vpn"));
    expect(useHeaderHoverMenuStore.getState().openId).toBeNull();
    fireEvent.pointerUp(window, { clientX: 170, clientY: 10 });

    expect(updateSettings).toHaveBeenCalledWith({
      header_order: expect.arrayContaining(["status:settings"]),
      header_pins: { settings: false },
    });
    act(() => useHeaderHoverMenuStore.getState().open("vpn"));
    expect(useHeaderHoverMenuStore.getState().openId).toBe("vpn");
  });

  /** Both sides with their chevrons, laid out left to right as in the bar. */
  function renderBar(left: HeaderItemId[], right: HeaderItemId[]) {
    render(
      <div>
        <div data-header-side="status" data-testid="status">
          {left.map((id) => <HeaderSlot key={id} id={id}><i data-testid={id} /></HeaderSlot>)}
          <button className="status-cluster-toggle" data-testid="toggle-status" />
        </div>
        <div data-header-side="apps" data-testid="apps">
          <button className="status-cluster-toggle" data-testid="toggle-apps" />
          {right.map((id) => <HeaderSlot key={id} id={id}><i data-testid={id} /></HeaderSlot>)}
        </div>
      </div>,
    );
    screen.getByTestId("status").getBoundingClientRect = () => box(0, 200);
    screen.getByTestId("toggle-status").getBoundingClientRect = () => box(180, 20);
    screen.getByTestId("apps").getBoundingClientRect = () => box(800, 200);
    screen.getByTestId("toggle-apps").getBoundingClientRect = () => box(800, 20);
    const place = (ids: HeaderItemId[], from: number) =>
      ids.forEach((id, i) => {
        const el = screen.getByTestId(id).parentElement!;
        el.getBoundingClientRect = () => (el.dataset.folded === "true" ? box(0, 0) : box(from + i * 40, 32));
      });
    place(left, 0);
    place(right, 830);
  }

  function drag(id: string, ...xs: number[]) {
    fireEvent.pointerDown(screen.getByTestId(id).parentElement!, { button: 0, clientX: 500, clientY: 10 });
    for (const x of xs) fireEvent.pointerMove(window, { clientX: x, clientY: 10 });
    fireEvent.pointerUp(window, { clientX: xs[xs.length - 1], clientY: 10 });
  }

  it("drops a readout among the right side's icons", () => {
    useSettingsStore.setState({ settings: { header_pins: { battery: true } } as never } as never);
    renderBar(["vpn", "battery"], ["mail", "calendar"]);
    drag("battery", 872);
    const [saved] = updateSettings.mock.calls[0] as unknown as [{ header_order: string[]; header_pins?: unknown }];
    expect(orderedHeaderIds("apps", saved.header_order).slice(0, 3)).toEqual(["mail", "battery", "calendar"]);
    expect(saved.header_pins).toBeUndefined();
  });

  it("drops an icon on a side that shows nothing", () => {
    renderBar([], ["mail", "calendar"]);
    drag("mail", 60);
    const [saved] = updateSettings.mock.calls[0] as unknown as [{ header_order: string[] }];
    expect(orderedHeaderIds("status", saved.header_order)).toContain("mail");
  });

  it("hides an icon behind the right side's chevron, opening only that side", () => {
    useSettingsStore.setState({ settings: { header_pins: { help: false } } as never } as never);
    renderBar(["battery"], ["help", "mail"]);
    fireEvent.pointerDown(screen.getByTestId("mail").parentElement!, { button: 0, clientX: 880, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 810, clientY: 10 });
    expect(screen.getByTestId("help").parentElement!.dataset.folded).toBe("false");
    expect(screen.getByTestId("battery").parentElement!.dataset.folded).toBe("true");
    fireEvent.pointerMove(window, { clientX: 811, clientY: 10 });
    fireEvent.pointerUp(window, { clientX: 811, clientY: 10 });
    const [saved] = updateSettings.mock.calls[0] as unknown as [{ header_order: string[]; header_pins: unknown }];
    expect(saved.header_pins).toEqual({ help: false, mail: false });
    const right = orderedHeaderIds("apps", saved.header_order);
    expect(right.indexOf("mail")).toBe(right.indexOf("help") - 1);
  });

  it("follows its own side's chevron", () => {
    useSettingsStore.setState({
      settings: { header_pins: { mail: false }, header_apps_expanded: true } as never,
    } as never);
    renderBar(["battery"], ["mail"]);
    expect(screen.getByTestId("mail").parentElement!.dataset.folded).toBe("false");
    expect(screen.getByTestId("battery").parentElement!.dataset.folded).toBe("true");
  });

  it("right-click moves an icon to the other side and back", () => {
    render(<HeaderSlot id="mail"><i data-testid="mail" /></HeaderSlot>);
    fireEvent.contextMenu(screen.getByTestId("mail"));
    fireEvent.click(screen.getByText("Move to the left side"));
    const [saved] = updateSettings.mock.calls[0] as unknown as [{ header_order: string[] }];
    expect(orderedHeaderIds("status", saved.header_order).pop()).toBe("mail");
    act(() => useSettingsStore.setState({ settings: saved as never } as never));
    fireEvent.contextMenu(screen.getByTestId("mail"));
    fireEvent.click(screen.getByText("Move to the right side"));
    const [back] = updateSettings.mock.calls[1] as unknown as [{ header_order: string[] }];
    expect(orderedHeaderIds("apps", back.header_order)[0]).toBe("mail");
  });

  it("reports whether it holds anything", async () => {
    const { rerender } = render(<HeaderSlot id="inbox">{null}</HeaderSlot>);
    expect(useHeaderSlotsStore.getState().present.inbox).toBeUndefined();
    rerender(<HeaderSlot id="inbox"><i /></HeaderSlot>);
    await waitFor(() => expect(useHeaderSlotsStore.getState().present.inbox).toBe(true));
  });
});
