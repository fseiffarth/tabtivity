/**
 * The header's Agents button (`header/AgentsButton`): a click opens the console
 * window on the Agents view, a click while that view is shown closes the
 * window, and it is pinned by default beside the other view buttons
 * (`lib/headerPins`). The Tabby button (`header/AssistantButton`) is its twin.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AgentsButton } from "../../components/header/AgentsButton";
import { AssistantButton } from "../../components/header/AssistantButton";
import { APP_ICONS } from "../../components/header/appIcons";
import { HEADER_GROUPS, HEADER_ITEM_IDS, headerPinDefaults, isHeaderPinned, isHeaderReadout } from "../../lib/headerPins";
import { useRootOverlayStore } from "../../stores/rootOverlay";
import { useSettingsStore } from "../../stores/settings";
import type { Settings } from "../../types";

beforeEach(() => useRootOverlayStore.setState({ open: false, view: "root" }));
afterEach(cleanup);

describe("the Agents button", () => {
  it("opens the Agents view, and a second click while it is shown closes the window", () => {
    render(<AgentsButton />);
    const button = screen.getByRole("button", { name: /^Agents/ });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(useRootOverlayStore.getState()).toMatchObject({ open: true, view: "agents" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(useRootOverlayStore.getState().open).toBe(false);
  });

  it("opens the view from another one, rather than closing the window", () => {
    render(<AgentsButton />);
    act(() => useRootOverlayStore.getState().openView("models"));
    fireEvent.click(screen.getByRole("button", { name: /^Agents/ }));
    expect(useRootOverlayStore.getState()).toMatchObject({ open: true, view: "agents" });
  });
});

describe("the Tabby button", () => {
  const tabby = (assistant: boolean) =>
    useSettingsStore.setState({ settings: { assistant, experimental_explicit: true } as Settings });

  it("opens Tabby's view, and a second click while it is shown closes the window", () => {
    tabby(true);
    render(<AssistantButton />);
    const button = screen.getByRole("button", { name: /Tabby/ });
    fireEvent.click(button);
    expect(useRootOverlayStore.getState()).toMatchObject({ open: true, view: "assistant" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(useRootOverlayStore.getState().open).toBe(false);
  });

  it("is gone while Tabby is switched off", () => {
    tabby(false);
    const { container } = render(<AssistantButton />);
    expect(container.firstChild).toBeNull();
  });
});

describe("the seven view buttons in the top bar", () => {
  it("are all header items, in the apps run (machines in the status cluster), pinned by default", () => {
    const seven = ["mail", "calendar", "todo", "assistant", "agents", "models", "machines"] as const;
    for (const id of seven) {
      expect(HEADER_ITEM_IDS).toContain(id);
      expect(isHeaderPinned(undefined, id, headerPinDefaults(null))).toBe(true);
    }
    expect(HEADER_GROUPS.apps).toContain("agents");
    expect(HEADER_GROUPS.status).toContain("machines");
    expect(APP_ICONS.agents).toBeTruthy();
  });

  // `HeaderBar` draws its run from `APP_ICONS` alone: a status menu dragged
  // there (VPN, Machines, …) with no entry vanished from the bar entirely.
  it("every item that may be dragged into the apps run has a node to draw there", () => {
    for (const id of HEADER_ITEM_IDS.filter((x) => !isHeaderReadout(x))) {
      expect(APP_ICONS[id], id).toBeTruthy();
    }
  });
});
