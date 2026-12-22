/**
 * An agent tab opened again on the same page (back to the project, then into
 * the tab) draws the chat it showed last at once, and its first read asks by
 * that chat's version (`screenCache.ts`): it used to sit on the loading row
 * for a whole desktop round trip on every switch.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    modes = { bracketedPasteMode: false };
    textarea = document.createElement("textarea");
    buffer = { active: { length: 0, getLine() { return undefined; } } };
    loadAddon() {}
    open() {}
    write(_value: Uint8Array, callback?: () => void) { callback?.(); }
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
  constructor() { queueMicrotask(() => this.onopen?.()); }
  send() {}
  close() { this.readyState = 3; }
}

import { Terminal } from "../../../mobile-web/src/screens/Terminal";

const TAB = { id: "tab-9", label: "Claude", kind: "agent" as const, available: true, viewer_busy: false };
const SESSION = {
  available: true,
  version: "v1",
  truncated: false,
  entries: [
    { kind: "user", text: "Where are the tests?", at: "2026-12-20T10:00:00Z" },
    { kind: "answer", text: "Beside the code they test.", at: "2026-12-20T10:00:05Z" },
  ],
};

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const settle = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 0)); });

describe("Mobile agent tab opened again", () => {
  beforeEach(() => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws the chat it showed last before the desktop answers, and asks by its version", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(url.includes("/transcript")
      ? json({ transcript: SESSION })
      : new Response(JSON.stringify({ error: "not_found" }), { status: 404 }))));
    const first = render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.getByText("Beside the code they test.")).toBeTruthy();
    first.unmount();

    // Back into the tab: the session read is held open.
    const held = vi.fn((url: string) => url.includes("/transcript")
      ? new Promise<Response>(() => {})
      : Promise.resolve(new Response(JSON.stringify({ error: "not_found" }), { status: 404 })));
    vi.stubGlobal("fetch", held);
    render(<Terminal tab={TAB} back={() => {}} />);
    expect(screen.getByText("Beside the code they test.")).toBeTruthy();
    await settle();
    const read = held.mock.calls.map(([url]) => url).find((url) => url.includes("/transcript"));
    expect(read).toContain("version=v1");
  });

  it("opens a tab never shown on this page with nothing drawn yet", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    render(<Terminal tab={{ ...TAB, id: "tab-new" }} back={() => {}} />);
    await settle();
    expect(screen.queryByText("Beside the code they test.")).toBeNull();
  });
});
