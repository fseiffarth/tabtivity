/**
 * The Open Tabby chord (`openAssistant`, Ctrl+Shift+Y) in the capture-phase
 * handler (`useSteering`): it asks the shell to toggle the side panel on
 * Tabby's view (`app:toggle-assistant`, answered in
 * `shell/SidePanelEdgeRail.test.tsx`), closes the root console first and
 * shows Tabby over it, and passes the key on with the experiment off, in a
 * popout and behind a dialog. The palette offers its row only while the
 * experiment is on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: "main",
    isFullscreen: vi.fn().mockResolvedValue(false),
    setFullscreen: vi.fn(),
  }),
}));

import { useSteering } from "../../hooks/useSteering";
import { useModalFocus } from "../../hooks/useModalFocus";
import { SHORTCUT_DEFS } from "../../lib/shortcuts/shortcuts";
import { TOGGLE_ASSISTANT_EVENT } from "../../stores/assistantView";
import { setDetachedWindowContext, type DetachedWindowContext } from "../../stores/detachedContext";
import { useRootOverlayStore } from "../../stores/rootOverlay";
import { useSettingsStore } from "../../stores/settings";
import type { Settings } from "../../types";

function Steering({ surface }: { surface: "main" | "popout" }) {
  useSteering({ surface });
  return null;
}

function Modal() {
  const ref = useModalFocus(() => {}, true);
  return <div ref={ref} className="modal-backdrop" />;
}

const toggles: string[] = [];
const reveals: unknown[] = [];
const onToggle = () => toggles.push("toggle");
const onReveal = (e: Event) => reveals.push((e as CustomEvent).detail);

function press(): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: "Y", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
  act(() => {
    document.body.dispatchEvent(e);
  });
  return e;
}

beforeEach(() => {
  toggles.length = 0;
  reveals.length = 0;
  window.addEventListener(TOGGLE_ASSISTANT_EVENT, onToggle);
  window.addEventListener("app:reveal-side-panel", onReveal);
  useSettingsStore.setState({ settings: { assistant: true, experimental_explicit: true } as Settings, loaded: true });
  useRootOverlayStore.setState({ open: false });
  setDetachedWindowContext(null);
});
afterEach(() => {
  cleanup();
  window.removeEventListener(TOGGLE_ASSISTANT_EVENT, onToggle);
  window.removeEventListener("app:reveal-side-panel", onReveal);
  setDetachedWindowContext(null);
});

describe("the Open Tabby chord", () => {
  it("defaults to Ctrl+Shift+Y in the navigation group", () => {
    const def = SHORTCUT_DEFS.find((d) => d.action === "openAssistant");
    expect(def).toMatchObject({ group: "navigation", default: { key: "y", ctrl: true, shift: true }, untested: "shortcut.openAssistant" });
  });

  it("asks the shell to toggle Tabby, and is the app's alone", () => {
    render(<Steering surface="main" />);
    const e = press();
    expect(toggles).toEqual(["toggle"]);
    expect(e.defaultPrevented).toBe(true);
    press();
    expect(toggles).toEqual(["toggle", "toggle"]);
  });

  it("over the root console closes it first and shows Tabby (no toggle)", () => {
    useRootOverlayStore.setState({ open: true });
    render(<Steering surface="main" />);
    press();
    expect(useRootOverlayStore.getState().open).toBe(false);
    expect(toggles).toEqual([]);
    expect(reveals).toEqual([{ view: "assistant" }]);
  });

  it("passes the key on with the experiment off", () => {
    useSettingsStore.setState({ settings: { assistant: false, experimental_explicit: true } as Settings });
    render(<Steering surface="main" />);
    const e = press();
    expect(toggles).toEqual([]);
    expect(e.defaultPrevented).toBe(false);
  });

  it("passes the key on in a popout", () => {
    setDetachedWindowContext({ label: "detached-p-pop" } as DetachedWindowContext);
    render(<Steering surface="popout" />);
    const e = press();
    expect(toggles).toEqual([]);
    expect(e.defaultPrevented).toBe(false);
  });

  it("passes the key on behind a dialog", () => {
    render(
      <>
        <Steering surface="main" />
        <Modal />
      </>,
    );
    const e = press();
    expect(toggles).toEqual([]);
    expect(e.defaultPrevented).toBe(false);
  });
});
