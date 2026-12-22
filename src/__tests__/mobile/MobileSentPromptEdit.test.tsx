/**
 * A prompt the agent already has is edited by going back to before it: the
 * message menu's Edit fills the composer, and only Send walks the CLI back
 * (`terminal/rewind`), then types the edited words as any prompt.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RewindResult, RewindTarget } from "../../../mobile-web/src/terminal/rewind";

const walk = vi.hoisted(() => vi.fn<(driver: unknown, target: RewindTarget) => Promise<RewindResult>>());
vi.mock("../../../mobile-web/src/terminal/rewind/index", () => ({ rewindWalk: () => walk }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    modes = { bracketedPasteMode: false };
    textarea = document.createElement("textarea");
    buffer = { active: { type: "normal", length: 0, getLine: () => undefined } };
    loadAddon() {}
    open() {}
    write(_value: Uint8Array | string, callback?: () => void) { callback?.(); }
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
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.OPEN;
  binaryType = "";
  bufferedAmount = 0;
  sent: string[] = [];
  /** The input frames' text, in order. */
  typed: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor() {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(value: unknown) {
    this.sent.push(typeof value === "string" ? value : "<bytes>");
    if (ArrayBuffer.isView(value)) this.typed.push(new TextDecoder().decode(value));
  }
  close() { this.readyState = FakeWebSocket.CLOSED; this.onclose?.(); }
}

import { Terminal } from "../../../mobile-web/src/screens/Terminal";
import { BRAND, storageKey } from "../../lib/brand";

const TAB = { id: "tab-7", label: "Claude", kind: "agent" as const, agent_label: "Claude Code", agent_status: "done" as const, available: true, viewer_busy: false };

type Entry = { kind: string; text: string; at?: string };
let entries: Entry[] = [];

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const socket = () => FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
const bubble = (words: string) => screen.getAllByRole("group", { name: "Your prompt" }).find((row) => row.textContent?.includes(words));
const composer = () => screen.getByRole("textbox", { name: "Message agent" }) as HTMLTextAreaElement;

describe(`${BRAND.display} Mobile sent prompt edit`, () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    localStorage.clear();
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    walk.mockReset();
    walk.mockResolvedValue({ ok: true });
    entries = [
      { kind: "prompt", text: "first ask", at: "2026-09-15T05:49:39.013Z" },
      { kind: "answer", text: "One.", at: "2026-09-15T05:49:45.000Z" },
      { kind: "prompt", text: "second ask", at: "2026-09-15T05:50:39.013Z" },
      { kind: "answer", text: "Two.", at: "2026-09-15T05:50:45.000Z" },
    ];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
      if (url.includes("/transcript")) {
        return Promise.resolve(jsonResponse(200, { transcript: { available: true, version: `v${entries.length}`, truncated: false, entries } }));
      }
      if (url.endsWith("/schedules")) return Promise.resolve(jsonResponse(200, { schedules: [], time_zone: "UTC", next_runs: {} }));
      return Promise.resolve(jsonResponse(200, {}));
    }));
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function editFirst(words: string) {
    render(<Terminal tab={TAB} back={() => {}} />);
    await tick(50);
    fireEvent.change(composer(), { target: { value: "half a thought" } });
    fireEvent.click(bubble("first ask")!);
    fireEvent.click(screen.getByRole("button", { name: /^Edit/ }));
    expect(composer().value).toBe("first ask");
    fireEvent.change(composer(), { target: { value: words } });
  }

  it("goes back, sends the edited words and stops showing the later turns", async () => {
    await editFirst("first ask, better");
    expect(walk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await tick(50);
    await tick(1_000);
    expect(walk.mock.calls[0][1]).toEqual({ text: "first ask", later: ["second ask"] });
    expect(socket().typed.join("")).toContain("first ask, better");
    expect(screen.queryByText("Two.")).toBeNull();
    expect(screen.queryByText("One.")).toBeNull();
    expect(bubble("first ask, better")).toBeTruthy();
    expect(composer().value).toBe("half a thought");
  });

  it("sends nothing and keeps the words when the CLI did not go back", async () => {
    walk.mockResolvedValue({ ok: false, reason: "not_found" });
    await editFirst("first ask, better");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await tick(1_000);
    expect(socket().typed).toEqual([]);
    expect(composer().value).toBe("first ask, better");
    expect(screen.getByText(/does not list this message/)).toBeTruthy();
    expect(screen.getByText("Two.")).toBeTruthy();
  });

  it("Cancel brings the draft back and touches nothing", async () => {
    await editFirst("other words");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(composer().value).toBe("half a thought");
    expect(walk).not.toHaveBeenCalled();
    expect(socket().typed).toEqual([]);
  });
});
