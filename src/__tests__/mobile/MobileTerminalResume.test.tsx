import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    modes = { bracketedPasteMode: false };
    textarea = document.createElement("textarea");
    buffer = { active: { type: "normal", length: 0, getLine() { return undefined; } } };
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
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor() {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.onopen?.());
  }
  send(value: unknown) { this.sent.push(typeof value === "string" ? value : "<bytes>"); }
  close() { this.readyState = FakeWebSocket.CLOSED; this.onclose?.(); }
}

import { Terminal } from "../../../mobile-web/src/screens/Terminal";
import { resumeAgentOf, resumeIntent, withResumeRow } from "../../../mobile-web/src/terminal/resumeChats";
import { slashSuggestions } from "../../../mobile-web/src/slashCommands";
import { BRAND, storageKey } from "../../lib/brand";

const TAB = { id: "tab-7", label: "Claude", kind: "agent" as const, agent_label: "Claude Code", available: true, viewer_busy: false };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const settle = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 0)); });

const OLD = {
  available: true, version: "old:1", truncated: false,
  entries: [{ kind: "prompt", text: "the chat it was in", at: "2026-12-09T08:00:00Z" }, { kind: "answer", text: "Old answer." }],
};
const RESUMED = {
  available: true, version: "new:1", truncated: false,
  entries: [{ kind: "prompt", text: "fix the flaky tests", at: "2026-12-01T09:00:00Z" }, { kind: "answer", text: "Fixed." }],
};
const CHATS = {
  supported: true,
  chats: [
    { id: "AAAAAAAAAAAAAAAAAAAAAAAAAA1", title: "the chat it was in", updated: Date.now(), current: true },
    { id: "BBBBBBBBBBBBBBBBBBBBBBBBBB2", title: "fix the flaky tests", last: "and the lint", updated: Date.now() - 86_400_000, current: false },
    { id: "CCCCCCCCCCCCCCCCCCCCCCCCCC3", title: "write the docs", updated: 1_700_000_000_000, current: false },
  ],
  next: 3,
};

/** The sidecar: the transcript (`stored()` at the time), the chats and the
 * resume, which answers `resume(body)`. */
function sidecar(stored: () => unknown, resume: (body: Record<string, string>) => Response, chats: () => Response = () => jsonResponse(200, CHATS)) {
  return vi.fn((url: string, init?: RequestInit) => {
    if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
    if (url.includes("/transcript")) return Promise.resolve(jsonResponse(200, { transcript: stored() }));
    if (url.includes("/chats")) return Promise.resolve(chats());
    if (url.endsWith("/resume-chat") && init?.method === "POST") return Promise.resolve(resume(JSON.parse(String(init.body))));
    return Promise.resolve(jsonResponse(404, { error: "not_found" }));
  });
}

const send = async (text: string) => {
  fireEvent.change(screen.getByRole("textbox", { name: "Message agent" }), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await settle();
};
const sheet = () => screen.queryByRole("dialog", { name: "Resume a chat" });

describe(`${BRAND.display} Mobile Chat's /resume opens the resume sheet, as the desktop Reader's Resume menu`, () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    localStorage.clear();
    localStorage.setItem(storageKey("mobile.view.claude"), "focus");
    vi.stubGlobal("WebSocket", FakeWebSocket);
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists the folder's chats instead of sending /resume, and a pick shows the resumed chat only", async () => {
    let stored: unknown = OLD;
    const fetchMock = sidecar(() => stored, () => jsonResponse(200, { resumed: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.getByText("the chat it was in")).toBeTruthy();
    const frames = FakeWebSocket.instances[0].sent.length;

    await send("/resume");
    expect(FakeWebSocket.instances[0].sent.length).toBe(frames);
    const dialog = sheet()!;
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/v1/tabs/tab-7/chats")).toBe(true);
    const rows = [...dialog.querySelectorAll(".option-list button")];
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual(["the chat it was in", "fix the flaky tests", "write the docs"]);
    // The tab's own chat is ticked and not pickable; another shows its last prompt.
    expect(rows[0].getAttribute("aria-current")).toBe("true");
    expect((rows[0] as HTMLButtonElement).disabled).toBe(true);
    expect(rows[1].querySelector("small")?.textContent).toMatch(/^and the lint · Yesterday /u);
    // The filter narrows what was read; older chats come on asking.
    fireEvent.change(dialog.querySelector("input[type=search]")!, { target: { value: "DOCS" } });
    expect([...dialog.querySelectorAll(".option-list button strong")].map((row) => row.textContent)).toEqual(["write the docs"]);
    fireEvent.change(dialog.querySelector("input[type=search]")!, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Show older chats" }));
    await settle();
    expect(fetchMock.mock.calls.some(([url]) => url === "/api/v1/tabs/tab-7/chats?offset=3")).toBe(true);

    stored = RESUMED;
    fireEvent.click([...sheet()!.querySelectorAll(".option-list button")][1]);
    await settle();
    const post = fetchMock.mock.calls.find(([url, init]) => url === "/api/v1/tabs/tab-7/resume-chat" && init?.method === "POST");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ chat: "BBBBBBBBBBBBBBBBBBBBBBBBBB2" });
    expect(sheet()).toBeNull();
    await settle();
    expect(screen.getByText("Fixed.")).toBeTruthy();
    expect(screen.queryByText("Old answer.")).toBeNull();
    expect(FakeWebSocket.instances[0].sent.length).toBe(frames);
  });

  it("holds back a read that still answers the chat the tab left", async () => {
    let stored: unknown = OLD;
    vi.stubGlobal("fetch", sidecar(() => stored, () => jsonResponse(200, { resumed: true })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    await send("/resume");
    fireEvent.click([...sheet()!.querySelectorAll(".option-list button")][1]);
    await settle();
    await settle();
    // Claude's record has not moved yet: the old chat is not shown again.
    expect(screen.queryByText("Old answer.")).toBeNull();
    stored = RESUMED;
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 2_100)); });
    expect(screen.getByText("Fixed.")).toBeTruthy();
  });

  it("resumes the one chat a /resume's words name, and lists the chats when they name several", async () => {
    const bodies: Record<string, string>[] = [];
    vi.stubGlobal("fetch", sidecar(() => OLD, (body) => {
      bodies.push(body);
      return body.query === "flaky" ? jsonResponse(200, { resumed: true }) : jsonResponse(409, { error: "chat_ambiguous" });
    }));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const frames = FakeWebSocket.instances[0].sent.length;
    await send("/resume flaky");
    await settle();
    expect(bodies).toEqual([{ query: "flaky" }]);
    expect(sheet()).toBeNull();

    await send("/resume the");
    await settle();
    expect(bodies[1]).toEqual({ query: "the" });
    const dialog = sheet()!;
    expect((dialog.querySelector("input[type=search]") as HTMLInputElement).value).toBe("the");
    expect([...dialog.querySelectorAll(".option-list button strong")].map((row) => row.textContent))
      .toEqual(["the chat it was in", "fix the flaky tests", "write the docs"]);
    expect(FakeWebSocket.instances[0].sent.length).toBe(frames);
  });

  it("says why with no window, and sends /resume to the CLI only on the reader's tap", async () => {
    vi.stubGlobal("fetch", sidecar(() => OLD, () => jsonResponse(503, { error: "desktop_unavailable" }), () => jsonResponse(503, { error: "desktop_unavailable" })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const frames = FakeWebSocket.instances[0].sent.length;
    await send("/resume");
    await settle();
    expect(sheet()!.querySelector(".sheet-note.error")?.textContent).toMatch(/has to be open to list and resume earlier chats/u);
    expect(FakeWebSocket.instances[0].sent.length).toBe(frames);
    fireEvent.click(screen.getByRole("button", { name: "Send /resume to Claude Code instead" }));
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 400)); });
    expect(sheet()).toBeNull();
    expect(FakeWebSocket.instances[0].sent.length).toBeGreaterThan(frames);
  });

  it("is off while the agent works, with the desktop's reason", async () => {
    vi.stubGlobal("fetch", sidecar(() => OLD, () => jsonResponse(200, { resumed: true })));
    render(<Terminal tab={{ ...TAB, agent_status: "working" as const }} back={() => {}} />);
    await settle();
    await send("/resume");
    await settle();
    const dialog = sheet()!;
    expect(dialog.textContent).toContain("stop its turn first");
    expect([...dialog.querySelectorAll(".option-list button")].every((row) => (row as HTMLButtonElement).disabled)).toBe(true);
  });

  it("says the project is no longer shared when the resume is refused for that", async () => {
    vi.stubGlobal("fetch", sidecar(() => OLD, () => jsonResponse(400, { error: "project_ineligible" })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    await send("/resume");
    fireEvent.click([...sheet()!.querySelectorAll(".option-list button")][1]);
    await settle();
    await settle();
    const note = sheet()!.querySelector(".sheet-note.error")?.textContent ?? "";
    expect(note).toContain("no longer shared with the phone");
    expect(note).not.toMatch(/couldn't be read/u);
  });
});

describe("resumeChats", () => {
  it("knows each chats CLI by its label and leaves the others to their CLI", () => {
    expect(["Claude Code", "Codex", "OpenCode", "Antigravity", "GitHub Copilot", "Meta Muse Code", "Cursor"].map(resumeAgentOf))
      .toEqual(["claude", "codex", "opencode", "agy", "copilot", "muse", "cursor-agent"]);
    expect(resumeAgentOf("Aider")).toBeUndefined();
    expect(resumeAgentOf("Gemini CLI")).toBeUndefined();
    expect(resumeIntent("OpenCode", "/sessions")).toEqual({ query: "", line: "/sessions" });
    expect(resumeIntent("Claude Code", "/sessions")).toBeNull();
    expect(resumeIntent("Codex", "  /resume  fix   tests ")).toEqual({ query: "fix tests", line: "/resume  fix   tests" });
    expect(resumeIntent("Aider", "/resume")).toBeNull();
  });

  it("names /resume in the / menu for every chats CLI, also where its catalog has none", () => {
    const row = "Pick an earlier chat of this folder";
    const claude = withResumeRow(slashSuggestions("/res", "claude", []), "/res", row);
    expect(claude.find((r) => r.line === "/resume")).toMatchObject({ description: row, args: true });
    const copilot = withResumeRow(slashSuggestions("/re", "copilot", []), "/re", row);
    expect(copilot.find((r) => r.line === "/resume")).toMatchObject({ description: row });
    expect(withResumeRow([], "/resume x", row)).toEqual([]);
  });
});
