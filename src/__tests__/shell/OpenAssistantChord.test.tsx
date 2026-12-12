/**
 * The Open Tabby chord (`openAssistant`, Ctrl+Shift+Y) in the capture-phase
 * handler (`useSteering`): it toggles the cockpit window on Tabby's view,
 * switches to it from another view, and passes the key on with the experiment
 * off, in a popout and behind a dialog. `showAssistant` (a jump to a chat)
 * opens the view on that chat. The palette offers its row only while the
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
import { showAssistant, useAssistantViewStore } from "../../stores/assistantView";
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

const shown = () => {
  const { open, view } = useRootOverlayStore.getState();
  return open ? view : null;
};

function press(): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key: "Y", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true });
  act(() => {
    document.body.dispatchEvent(e);
  });
  return e;
}

beforeEach(() => {
  useSettingsStore.setState({ settings: { assistant: true, experimental_explicit: true } as Settings, loaded: true });
  useRootOverlayStore.setState({ open: false, view: "root" });
  useAssistantViewStore.setState({ selectedKey: null });
  setDetachedWindowContext(null);
});
afterEach(() => {
  cleanup();
  setDetachedWindowContext(null);
});

describe("the Open Tabby chord", () => {
  it("defaults to Ctrl+Shift+Y in the navigation group", () => {
    const def = SHORTCUT_DEFS.find((d) => d.action === "openAssistant");
    expect(def).toMatchObject({ group: "navigation", default: { key: "y", ctrl: true, shift: true }, untested: "shortcut.openAssistant" });
  });

  it("opens the cockpit window on Tabby, then closes it, and is the app's alone", () => {
    render(<Steering surface="main" />);
    const e = press();
    expect(shown()).toBe("assistant");
    expect(e.defaultPrevented).toBe(true);
    press();
    expect(shown()).toBeNull();
  });

  it("on another view of the window switches to Tabby instead of closing", () => {
    useRootOverlayStore.setState({ open: true, view: "root" });
    render(<Steering surface="main" />);
    press();
    expect(shown()).toBe("assistant");
  });

  it("a jump to a chat opens the view on that chat; a popout has no window to open", () => {
    showAssistant("saved-chat");
    expect(shown()).toBe("assistant");
    expect(useAssistantViewStore.getState().selectedKey).toBe("saved-chat");
    useRootOverlayStore.setState({ open: false, view: "root" });
    setDetachedWindowContext({ label: "detached-p-pop" } as DetachedWindowContext);
    showAssistant("saved-chat");
    expect(shown()).toBeNull();
  });

  it("passes the key on with the experiment off", () => {
    useSettingsStore.setState({ settings: { assistant: false, experimental_explicit: true } as Settings });
    render(<Steering surface="main" />);
    const e = press();
    expect(shown()).toBeNull();
    expect(e.defaultPrevented).toBe(false);
  });

  it("passes the key on in a popout", () => {
    setDetachedWindowContext({ label: "detached-p-pop" } as DetachedWindowContext);
    render(<Steering surface="popout" />);
    const e = press();
    expect(shown()).toBeNull();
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
    expect(shown()).toBeNull();
    expect(e.defaultPrevented).toBe(false);
  });
});
