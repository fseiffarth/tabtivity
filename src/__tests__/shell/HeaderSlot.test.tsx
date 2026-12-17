/**
 * `HeaderSlot` + `header_pins`: right-click an icon to pin it into the bar or
 * fold it behind the chevron, and the chevron exists only for what folds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { HeaderSlot } from "../../components/header/HeaderSlot";
import { headerPinDefaults, isHeaderPinned, toggleHeaderPin } from "../../lib/headerPins";
import { MOBILE_HOST_KEY } from "../../lib/brand";
import type { Settings } from "../../types";
import { useHeaderSlotsStore } from "../../stores/headerSlots";
import { useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { useSettingsStore } from "../../stores/settings";

const updateSettings = vi.fn(() => Promise.resolve());

beforeEach(() => {
  localStorage.clear();
  useHeaderSlotsStore.setState({ present: {}, drag: null, foldPeek: false });
  useHeaderHoverMenuStore.setState({ openId: null, held: false });
  useSettingsStore.setState({ settings: {} as never, updateSettings } as never);
});

afterEach(() => {
  cleanup();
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
    fireEvent.click(screen.getByText("Hide behind the ‹ chevron"));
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
    expect(screen.queryByText("Hide behind the ‹ chevron")).toBeNull();
  });

  it("folds an icon dropped on the collapsed chevron, opening the folded icons on the way", () => {
    render(
      <div>
        <HeaderSlot id="mail"><i data-testid="mail" /></HeaderSlot>
        <HeaderSlot id="calendar"><i /></HeaderSlot>
        <div className="header-status-cluster">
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
        <div className="header-status-cluster">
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

  it("never drops a readout into the apps run", () => {
    useSettingsStore.setState({ settings: { header_pins: { battery: true } } as never } as never);
    render(
      <div>
        <HeaderSlot id="mail"><i data-testid="mail" /></HeaderSlot>
        <div className="header-status-cluster">
          <HeaderSlot id="vpn"><i data-testid="vpn" /></HeaderSlot>
          <HeaderSlot id="battery"><i data-testid="battery" /></HeaderSlot>
        </div>
      </div>,
    );
    const left: Record<string, number> = { mail: 0, vpn: 80, battery: 120 };
    document.querySelectorAll<HTMLElement>("[data-header-slot]").forEach((el) => {
      el.getBoundingClientRect = () => box(left[el.dataset.headerSlot!], 32);
    });
    expect(screen.getByTestId("battery").parentElement!.dataset.readout).toBe("true");

    fireEvent.pointerDown(screen.getByTestId("battery").parentElement!, { button: 0, clientX: 130, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 2, clientY: 10 });
    fireEvent.pointerUp(window, { clientX: 2, clientY: 10 });

    const saved = (updateSettings.mock.calls[0] as unknown as [{ header_order: string[] }])[0].header_order;
    expect(saved).not.toContain("apps:battery");
    expect(saved.indexOf("battery")).toBeLessThan(saved.indexOf("vpn"));
  });

  it("reports whether it holds anything", async () => {
    const { rerender } = render(<HeaderSlot id="inbox">{null}</HeaderSlot>);
    expect(useHeaderSlotsStore.getState().present.inbox).toBeUndefined();
    rerender(<HeaderSlot id="inbox"><i /></HeaderSlot>);
    await waitFor(() => expect(useHeaderSlotsStore.getState().present.inbox).toBe(true));
  });
});
