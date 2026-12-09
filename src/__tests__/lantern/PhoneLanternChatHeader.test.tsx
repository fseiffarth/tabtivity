/**
 * The phone chat's header under Lantern (plan C5): the tab's lamp at 32 px
 * beside the title, lit by the tab's state; none of it in Classic.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubTerminalSideChannels } from "../helpers/mobileTerminalHost";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    modes = { bracketedPasteMode: false };
    textarea = document.createElement("textarea");
    buffer = { active: { length: 0, getLine() { return undefined; } } };
    loadAddon() {}
    open() {}
    write(_: Uint8Array, callback?: () => void) { callback?.(); }
    onData() { return { dispose() {} }; }
    scrollLines() {}
    focus() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

class FakeWebSocket {
  static OPEN = 1;
  readyState = FakeWebSocket.OPEN;
  binaryType = "";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor() {
    queueMicrotask(() => this.onopen?.());
  }
  send() {}
  close() { this.readyState = 3; }
}

import { Terminal } from "../../../mobile-web/src/screens/Terminal";
import type { AgentStatus, TabRow } from "../../../mobile-web/src/api";

const tab = (agent_status?: AgentStatus): TabRow =>
  ({ id: "tab-9", label: "ch4 figures", kind: "agent", agent_label: "Claude", agent_status, available: true, viewer_busy: false });

describe("the phone chat header under Lantern", () => {
  beforeEach(() => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    stubTerminalSideChannels();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute("data-ui");
  });

  it("draws no lamp in Classic", async () => {
    const view = render(<Terminal tab={tab("question")} back={() => {}} />);
    await act(async () => {});
    expect(view.container.querySelector("[class*='ln-']")).toBeNull();
  });

  it("draws the tab's 32 px lamp in Lantern, asking for a tab that asks", async () => {
    document.documentElement.setAttribute("data-ui", "lantern");
    render(<Terminal tab={tab("question")} back={() => {}} />);
    await act(async () => {});
    const button = screen.getByRole("button", { name: "Claude, ch4 figures, asking" });
    expect(button.matches("header > .ln-chat-lamp")).toBe(true);
    const lamp = button.querySelector(".ln-lamp");
    expect(lamp?.getAttribute("data-size")).toBe("32");
    expect(lamp?.getAttribute("data-kind")).toBe("asking");
  });

  it("blooms an idle tab's lamp too: its name, no petals, no chat card", async () => {
    document.documentElement.setAttribute("data-ui", "lantern");
    render(<Terminal tab={tab("done")} back={() => {}} />);
    await act(async () => {});
    const button = screen.getByRole("button", { name: /^Claude, ch4 figures, / });
    await act(async () => { fireEvent.click(button); });
    const dialog = screen.getByRole("dialog", { name: /ch4 figures/ });
    expect(dialog.querySelectorAll(".ln-bloom-petal")).toHaveLength(0);
    const name = document.querySelector(".ln-bloom-name");
    expect(name?.textContent).toBe("ch4 figures");
    // The bloom's own name stays live; the screen behind it goes quiet.
    expect(name?.hasAttribute("inert")).toBe(false);
    expect(document.querySelector(".terminal-screen > header")?.hasAttribute("inert")).toBe(true);
    expect(document.querySelector(".ln-bloom-chat")).toBeNull();
  });
});
