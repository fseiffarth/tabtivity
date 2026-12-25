import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const terminalState = vi.hoisted(() => ({ lines: [] as string[], alternate: false }));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    modes = { bracketedPasteMode: false };
    textarea = document.createElement("textarea");
    buffer = {
      active: {
        get type() { return terminalState.alternate ? "alternate" : "normal"; },
        get length() { return terminalState.lines.length; },
        getLine(row: number) {
          const value = terminalState.lines[row];
          return value == null ? undefined : { isWrapped: false, translateToString: () => value };
        },
      },
    };
    loadAddon() {}
    open() {}
    write(value: Uint8Array | string, callback?: () => void) {
      // A reconnect notice arrives as a string; session bytes as an array.
      if (typeof value !== "string") terminalState.lines = new TextDecoder().decode(value).split("\n");
      callback?.();
    }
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
import { resetInboxFiles } from "../../../mobile-web/src/terminal/inboxRefs";
import { BRAND, NAMES, storageKey } from "../../lib/brand";

/** A bubble's words, without the time a messenger puts in its corner. */
function said(bubble: Element | null | undefined): string | null {
  if (!bubble) return null;
  const copy = bubble.cloneNode(true) as Element;
  copy.querySelectorAll(".transcript-time").forEach((time) => time.remove());
  return copy.textContent;
}


const TAB = { id: "tab-7", label: "Claude", kind: "agent" as const, agent_label: "Claude Code", available: true, viewer_busy: false };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const settle = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 0)); });

/** A fetch answering the outbox (empty) and the transcript with whatever
 * `transcript` holds at the time of the call. */
function sidecarFetch(transcript: () => unknown) {
  return vi.fn((url: string) => {
    if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
    if (url.includes("/transcript")) return Promise.resolve(jsonResponse(200, { transcript: transcript() }));
    return Promise.resolve(jsonResponse(404, { error: "not_found" }));
  });
}

const STORED = {
  available: true,
  version: "1200:1",
  truncated: false,
  entries: [
    { kind: "prompt", text: "add a clear button", at: "2026-09-15T05:49:39.013Z" },
    { kind: "answer", text: "Looking at the composer." },
    { kind: "answer", text: "Done: the **✕** empties the draft. See [the docs](https://example.com)." },
  ],
};

describe(`${BRAND.display} Mobile Focus reads the stored session`, () => {
  beforeEach(() => {
    terminalState.lines = [];
    terminalState.alternate = false;
    FakeWebSocket.instances = [];
    localStorage.clear();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockResolvedValue(undefined) } });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens an agent tab on its stored session, and remembers Terminal for the agent once chosen", async () => {
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    const { unmount } = render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Chat");
    screen.getByTestId("session-transcript");
    // The default is not written down as the reader's choice.
    expect(localStorage.getItem(storageKey("mobile.view.claude-code"))).toBeNull();

    fireEvent.click(screen.getByTitle("Output view"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Terminal" }));
    await settle();
    expect(localStorage.getItem(storageKey("mobile.view.claude-code"))).toBe("terminal");
    unmount();

    // Another Claude tab opens where this one was left.
    render(<Terminal tab={{ ...TAB, id: "tab-8" }} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    expect(screen.queryByTestId("session-transcript")).toBeNull();
  });

  it("opens on Terminal when no stored session reads and Focus was never chosen", async () => {
    vi.stubGlobal("fetch", sidecarFetch(() => ({ available: false, reason: "unsupported", entries: [], truncated: false })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    expect(localStorage.getItem(storageKey("mobile.view.claude-code"))).toBeNull();
  });

  it("hands even a chosen Focus over to Terminal when the agent has no stored session, and dims Chat", async () => {
    // Chat is the stored session only: with none, there is nothing to read.
    localStorage.setItem(storageKey("mobile.view.kimi-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({ available: false, reason: "unsupported", entries: [], truncated: false })));
    render(<Terminal tab={{ ...TAB, label: "Kimi Code", agent_label: "Kimi Code" }} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    // Not written over: the reader's choice stands for an agent that reads.
    expect(localStorage.getItem(storageKey("mobile.view.kimi-code"))).toBe("focus");
    fireEvent.click(screen.getByTitle("Output view"));
    const chat = screen.getByRole("menuitemradio", { name: /Chat/ });
    expect(chat.getAttribute("aria-disabled")).toBe("true");
    expect(chat.textContent).toContain("No stored session for this agent");
    fireEvent.click(chat);
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    expect(screen.queryByRole("menuitemradio", { name: /Screen/ })).toBeNull();
  });

  it("keeps a CLI without a chat view on Terminal, with no Chat to pick", async () => {
    // A CLI off the verified chat list (`no_chat`): even a chosen Focus and a
    // readable store leave it on Terminal, and the list offers only Terminal.
    localStorage.setItem(storageKey("mobile.view.google-gemini"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={{ ...TAB, label: "Google Gemini", agent_label: "Google Gemini", no_chat: true }} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    expect(screen.queryByTestId("session-transcript")).toBeNull();
    fireEvent.click(screen.getByTitle("Output view"));
    expect(screen.queryByRole("menuitemradio", { name: /Chat/ })).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: /Diffs/ })).toBeNull();
    screen.getByRole("menuitemradio", { name: /Terminal/ });
  });

  it.each(["Google Antigravity"])("shows %s's stored conversation instead of its startup logo", async (agent) => {
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    terminalState.lines = ["  ▄▀▀▄  " + agent, "  Gemini 3.1 Pro", "> add a clear button", "✦ screen answer", ">", "? for shortcuts"];
    render(<Terminal tab={{ ...TAB, label: agent, agent_label: agent }} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Chat");
    const chat = screen.getByTestId("session-transcript");
    expect(chat.textContent).toContain("Looking at the composer.");
    expect(chat.textContent).not.toContain("▄▀▀▄");
    expect(chat.textContent).not.toContain("screen answer");
    expect(within(chat).getByRole("group", { name: "Your prompt" }).textContent).toContain("add a clear button");
  });

  it("stays in the Reader for a tab with no session id yet, and paints the session once it reads", async () => {
    // A tab the phone just created: the bridge answers `no_session` until the
    // agent's hook records one. The Reader waits on it meanwhile and never
    // hands over to Terminal — nothing would bring it back.
    let stored: unknown = { available: false, reason: "no_session", entries: [], truncated: false };
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Chat");
    expect(screen.queryByTestId("session-transcript")).toBeNull();
    expect(localStorage.getItem(storageKey("mobile.view.claude-code"))).toBeNull();

    stored = STORED;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Chat");
    screen.getByTestId("session-transcript");
  });

  it("shows a fresh tab's chat loading while its CLI starts, never the CLI's banner", async () => {
    let stored: unknown = { available: false, reason: "no_transcript", entries: [], truncated: false };
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const paint = async (text: string) => {
      const bytes = new TextEncoder().encode(text);
      const payload = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(payload).set(bytes);
      act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
      await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
    };
    // Before anything is drawn, and while the banner is all there is.
    expect(screen.getByTestId("session-starting").textContent).toContain("Starting Claude Code…");
    await paint("╭──────────────────────────╮\r\n│ ✻ Welcome to the agent!  │\r\n╰──────────────────────────╯\r\n");
    expect(screen.getByTestId("session-starting")).toBeTruthy();
    expect(screen.queryByText(/Welcome to the agent/)).toBeNull();

    // Its input box drawn, the CLI waits for a first prompt: the empty chat.
    await paint("\r\n────────────────────────────\r\n> \r\n────────────────────────────\r\n  ? for shortcuts\r\n");
    expect(screen.queryByTestId("session-starting")).toBeNull();
    expect(screen.getByText("No turns yet")).toBeTruthy();
    expect(screen.queryByText(/Welcome to the agent/)).toBeNull();

    // A recorded session takes over as ever.
    stored = STORED;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    screen.getByTestId("session-transcript");
  });

  it("puts Terminal one tap away from a starting chat, without remembering it", async () => {
    vi.stubGlobal("fetch", sidecarFetch(() => ({ available: false, reason: "no_session", entries: [], truncated: false })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const bytes = new TextEncoder().encode("Error: could not reach the model\r\n");
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
    // The chat never paints the screen: what the CLI printed is in Terminal.
    expect(screen.queryByText(/could not reach the model/)).toBeNull();
    fireEvent.click(within(screen.getByTestId("session-starting")).getByRole("button", { name: "Switch to Terminal" }));
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    expect(screen.queryByTestId("session-starting")).toBeNull();
    expect(localStorage.getItem(storageKey("mobile.view.claude-code"))).toBeNull();
  });

  // Built in parts: the privacy scan refuses a literal session URL, fake or not.
  const CLOUD_SESSION = "session_011SU65rAbc";
  const CLOUD_PAGE = `https://claude.ai/code/${CLOUD_SESSION}`;

  it("shows a cloud tab's link to open at once, with no session to wait for", async () => {
    // `claude --cloud "<task>"` creates the session, prints its link and
    // exits: no local session will ever be recorded to wait for.
    vi.stubGlobal("fetch", sidecarFetch(() => ({ available: false, reason: "no_session", entries: [], truncated: false })));
    render(<Terminal tab={{ ...TAB, cloud: true }} back={() => {}} />);
    await settle();
    const bytes = new TextEncoder().encode(`Created cloud session: Free hands voice plan\r\nView: ${CLOUD_PAGE}?from=cli\r\nResume with: claude --teleport ${CLOUD_SESSION}\r\n$ \r\n`);
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
    expect(screen.queryByTestId("session-starting")).toBeNull();
    const card = screen.getByTestId("session-unavailable");
    // The screen is Terminal's; the chat carries only what it printed to open.
    expect(screen.queryByText(/Created cloud session/)).toBeNull();
    within(card).getByRole("button", { name: "Switch to Terminal" });
    const open = within(card).getByRole("link", { name: /Open the cloud session/ });
    expect(open.getAttribute("href")).toBe(`${CLOUD_PAGE}?from=cli`);
    expect(open.getAttribute("rel")).toContain("noopener");
  });

  it("teleports a cloud tab's session into a new tab by the id it printed", async () => {
    const base = sidecarFetch(() => ({ available: false, reason: "no_session", entries: [], truncated: false }));
    const teleported = { ...TAB, id: "tab-tp", label: "Claude (cloud) · teleport-011SU65rAbc" };
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => (url.endsWith("/teleport")
      ? Promise.resolve(jsonResponse(200, { tab: teleported }))
      : base(url)));
    vi.stubGlobal("fetch", fetchMock);
    const openTab = vi.fn();
    render(<Terminal tab={{ ...TAB, cloud: true }} back={() => {}} openTab={openTab} />);
    await settle();
    const bytes = new TextEncoder().encode(`Created cloud session: Plan\r\nView: ${CLOUD_PAGE}\r\nResume with: claude --teleport ${CLOUD_SESSION}\r\n$ \r\n`);
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
    expect(screen.getByText(/the project folder and its other tabs stay as they are/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Teleport into a worktree/ }));
    await settle();
    const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/teleport"));
    expect(call?.[0]).toContain(`/api/v1/tabs/${TAB.id}/teleport`);
    expect(JSON.parse(String(call?.[1]?.body)).session).toBe(CLOUD_SESSION);
    expect(openTab).toHaveBeenCalledWith(teleported);
  });

  it("keeps the chat while the composer has focus, even when a read answers the session unavailable", async () => {
    // Under full load the desktop misses the transcript call's deadline and
    // the host answers from the tab record — the chat dropped to the screen
    // (or handed over to Terminal) under the reader's thumbs.
    let stored: unknown = STORED;
    const fetchMock = sidecarFetch(() => stored);
    vi.stubGlobal("fetch", fetchMock);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    screen.getByTestId("session-transcript");
    const composer = screen.getByRole("textbox", { name: "Message agent" });
    act(() => { composer.focus(); });
    fireEvent.change(composer, { target: { value: "half a" } });

    stored = { available: false, reason: "unsupported", entries: [], truncated: false };
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Chat");
    screen.getByTestId("session-transcript");
    expect(composer).toBe(document.activeElement);

    // Letting go reads the session afresh, and that answer stands.
    const reads = () => fetchMock.mock.calls.filter(([url]) => (url as string).includes("/transcript")).length;
    const before = reads();
    act(() => { composer.blur(); });
    await settle();
    expect(reads()).toBe(before + 1);
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    expect(screen.queryByTestId("session-transcript")).toBeNull();
  });

  it("opens a shell tab on Terminal", async () => {
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={{ ...TAB, id: "tab-9", kind: "shell", agent_label: undefined }} back={() => {}} />);
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
  });

  it("lays the stored prompts and answers out as a chat and polls with the last version", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    const fetchMock = sidecarFetch(() => STORED);
    vi.stubGlobal("fetch", fetchMock);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const calls = fetchMock.mock.calls.map(([url]) => url as string);
    expect(calls.find((url) => url.includes("/transcript"))).toBe("/api/v1/tabs/tab-7/transcript?limit=120");
    const chat = screen.getByTestId("session-transcript");
    const prompt = screen.getByRole("group", { name: "Your prompt" });
    expect(said(prompt)).toBe("add a clear button");
    expect(prompt.className).toBe("readable-turn user");
    // One bubble per message the agent wrote, its Markdown formatted, its
    // link only a label.
    const answers = chat.querySelectorAll(".readable-turn.agent.answer");
    expect([...answers].map((bubble) => said(bubble))).toEqual(["Looking at the composer.", "Done: the ✕ empties the draft. See the docs."]);
    expect(answers[1].querySelector("strong")?.textContent).toBe("✕");
    expect(chat.querySelector("a")).toBeNull();
    // The next read names the version it holds, so an unmoved file answers small.
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    const again = fetchMock.mock.calls.map(([url]) => url as string).filter((url) => url.includes("/transcript"));
    expect(again[again.length - 1]).toBe("/api/v1/tabs/tab-7/transcript?version=1200%3A1&limit=120");

    // A click-hold on a message opens its menu, and the menu copies that one
    // message as the agent wrote it; there is no copy-everything button over
    // the chat, and none on the bubbles either.
    expect(screen.queryByRole("button", { name: "Copy the session text" })).toBeNull();
    fireEvent.click(answers[1] as HTMLElement);
    const sheet = () => within(screen.getByRole("dialog", { name: "Message" }));
    fireEvent.click(sheet().getByRole("button", { name: "Copy message" }));
    await settle();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("Done: the **✕** empties the draft. See [the docs](https://example.com).");
    sheet().getByText("Copied");
    fireEvent.click(sheet().getByRole("button", { name: "Close" }));
    fireEvent.click(prompt);
    fireEvent.click(sheet().getByRole("button", { name: "Copy message" }));
    await settle();
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith("add a clear button");
  });

  it("sets a plan put up for approval apart from the answers around it", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({
      ...STORED,
      entries: [
        { kind: "prompt", text: "plan the merge", at: "2026-09-27T10:00:00Z" },
        { kind: "answer", text: "Here is the plan.", at: "2026-09-27T10:00:01Z" },
        { kind: "answer", text: "# Merge\n\n1. Move the search", plan: true, at: "2026-09-27T10:00:02Z" },
      ],
    })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const chat = screen.getByTestId("session-transcript");
    const answers = [...chat.querySelectorAll(".readable-turn.agent.answer")];
    expect(answers.map((bubble) => bubble.classList.contains("plan"))).toEqual([false, true]);
    const plan = screen.getByRole("group", { name: "Plan" });
    expect(plan).toBe(answers[1]);
    expect(plan.querySelector(".transcript-plan-head")?.textContent).toMatch(/^Plan/);
    expect(plan.querySelector("h1")?.textContent).toBe("Merge");
  });

  it("names the model under a final answer that ran on another one, and under no other", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({
      ...STORED,
      entries: [
        { kind: "prompt", text: "one", at: "2026-12-12T10:00:00Z" },
        { kind: "answer", text: "First.", at: "2026-12-12T10:00:01Z" },
        { kind: "prompt", text: "two", at: "2026-12-12T10:01:00Z" },
        { kind: "answer", text: "Second.", model: "claude-fable-5", at: "2026-12-12T10:01:01Z" },
      ],
    })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const chat = screen.getByTestId("session-transcript");
    const answers = [...chat.querySelectorAll(".readable-turn.agent.answer")];
    expect(answers.map((bubble) => bubble.querySelector(".transcript-model")?.textContent?.replace(/ · .*$/, "") ?? null)).toEqual([null, "Fable 5"]);
  });

  it("draws a turn the user cut off as an Interrupted rule across the chat", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({
      ...STORED,
      entries: [
        { kind: "prompt", text: "run the suite", at: "2026-09-27T10:00:00Z" },
        { kind: "answer", text: "Running it.", at: "2026-09-27T10:00:01Z" },
        { kind: "interrupted", text: "[Request interrupted by user]", at: "2026-09-27T10:00:02Z" },
      ],
    })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const chat = screen.getByTestId("session-transcript");
    const rule = chat.querySelector(".readable-command.interrupted");
    expect(rule?.getAttribute("role")).toBe("separator");
    expect(rule?.textContent).toContain("■ Interrupted");
    expect(chat.querySelectorAll(".readable-turn.agent.answer")).toHaveLength(1);
    expect(chat.textContent).not.toContain("[Request interrupted");
  });

  it("folds a local model's reasoning under a Thinking line above its answer", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({
      ...STORED,
      entries: [
        { kind: "prompt", text: "what is 2+2", at: "2026-09-27T10:00:00Z" },
        { kind: "thinking", text: "Add the two numbers.", at: "2026-09-27T10:00:01Z" },
        { kind: "answer", text: "4", at: "2026-09-27T10:00:02Z" },
      ],
    })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const chat = screen.getByTestId("session-transcript");
    const thinking = chat.querySelector("details.transcript-thinking");
    expect(thinking?.querySelector("summary")?.textContent).toMatch(/^Thinking/);
    expect(thinking?.querySelector("p")?.textContent).toBe("Add the two numbers.");
    expect(thinking?.hasAttribute("open")).toBe(false);
    // Folded in its place, above the answer, and never an answer bubble.
    const answers = [...chat.querySelectorAll(".readable-turn.agent.answer")];
    expect(answers.map((bubble) => bubble.textContent)).toEqual([expect.stringContaining("4")]);
    expect((thinking?.compareDocumentPosition(answers[0]) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps a question the agent asked in the chat with its answer", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({
      ...STORED,
      entries: [
        { kind: "prompt", text: "ask me", at: "2026-09-27T10:00:00Z" },
        {
          kind: "answer",
          text: "Which colour?\n→ Red",
          at: "2026-09-27T10:00:01Z",
          questions: [
            { header: "Colour", question: "Which colour?", answer: "Red", options: [{ label: "Red (Recommended)", chosen: false }, { label: "Red", description: "Warm", chosen: true }, { label: "Blue" }] },
            { question: "Which season?", answer: "Late autumn", options: [{ label: "Spring" }] },
            { question: "Which day?", options: [{ label: "Monday" }] },
          ],
        },
      ],
    })));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const card = screen.getByRole("group", { name: "Question" });
    expect(card.querySelector(".question-tabs")?.textContent).toBe("Colour");
    const rows = [...card.querySelectorAll(".asked-list li")];
    expect(rows.map((row) => [row.querySelector("strong")?.textContent, row.classList.contains("chosen")])).toEqual([
      ["RedRecommended", false],
      ["Red", true],
      ["Blue", false],
      ["Spring", false],
      // Typed, not picked: a row of its own.
      ["Late autumn", true],
      ["Monday", false],
    ]);
    expect(card.querySelectorAll("button")).toHaveLength(0);
    // Turned down: says so.
    expect(card.querySelectorAll(".asked-none")).toHaveLength(1);
    expect(card.querySelector(".asked-none")?.textContent).toBe("Not answered");
  });

  it("opens a message's menu on a tap, and leaves a flick of the chat alone", async () => {
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const prompt = within(screen.getByTestId("session-transcript")).getByRole("group", { name: "Your prompt" });

    // A finger that wanders is scrolling the chat (or dragging a selection).
    fireEvent.pointerDown(prompt, { button: 0, pointerId: 1, pointerType: "touch", clientX: 40, clientY: 200 });
    fireEvent.click(prompt, { clientX: 44, clientY: 130 });
    expect(screen.queryByRole("dialog")).toBeNull();

    // A touch's long-press is the phone's own selection, never the menu.
    fireEvent.pointerDown(prompt, { button: 0, pointerId: 1, pointerType: "touch", clientX: 40, clientY: 200 });
    expect(fireEvent.contextMenu(prompt)).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    // A finger that stays opens the menu for that bubble.
    fireEvent.pointerDown(prompt, { button: 0, pointerId: 1, pointerType: "touch", clientX: 40, clientY: 200 });
    fireEvent.click(prompt, { clientX: 42, clientY: 203 });
    const sheet = within(screen.getByRole("dialog", { name: "Message" }));
    sheet.getByText("add a clear button");
    sheet.getByRole("button", { name: "Copy message" });
    expect(sheet.queryByRole("button", { name: /^Select text/ })).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "Close" }));

    // A mouse's right-click asks for it too.
    fireEvent.pointerDown(prompt, { button: 2, pointerId: 2, pointerType: "mouse", clientX: 40, clientY: 200 });
    expect(fireEvent.contextMenu(prompt)).toBe(false);
    screen.getByRole("dialog", { name: "Message" });
  });

  it("lets a message's text be selected in place, and a tap that clears the selection opens nothing", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const answer = screen.getByTestId("session-transcript").querySelectorAll(".readable-turn.agent.answer")[1] as HTMLElement;
    const words = answer.querySelector("p")?.firstChild as Text;
    const range = document.createRange();
    range.setStart(words, 0);
    range.setEnd(words, 4);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    // The click that ends a drag-select leaves the selection be.
    fireEvent.click(answer);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(window.getSelection()?.toString()).toBe("Done");
    // The tap that clears it is only that.
    fireEvent.pointerDown(answer, { button: 0, pointerId: 1, pointerType: "touch" });
    window.getSelection()?.removeAllRanges();
    fireEvent.click(answer);
    expect(screen.queryByRole("dialog")).toBeNull();
    // A link in the bubble answers its own tap.
    fireEvent.click(answer.querySelector(".md-link") as HTMLElement);
    expect(screen.queryByRole("dialog", { name: "Message" })).toBeNull();
  });

  it("offers only the selected words on a right-click, and not on another message", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    const writeText = vi.mocked(navigator.clipboard.writeText);
    writeText.mockClear();
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();

    const chat = screen.getByTestId("session-transcript");
    const answer = chat.querySelectorAll(".readable-turn.agent.answer")[1] as HTMLElement;
    const range = document.createRange();
    const words = answer.querySelector("p")?.firstChild as Text;
    range.setStart(words, 0);
    range.setEnd(words, 4);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    const rightClick = (bubble: Element) => {
      fireEvent.pointerDown(bubble, { button: 2, pointerId: 2, pointerType: "mouse" });
      fireEvent.contextMenu(bubble);
      return within(screen.getByRole("dialog", { name: "Message" }));
    };

    // Another message's menu knows nothing of the selection.
    const other = rightClick(within(chat).getByRole("group", { name: "Your prompt" }));
    expect(other.queryByRole("button", { name: /^Copy selection/ })).toBeNull();
    fireEvent.click(other.getByRole("button", { name: "Close" }));

    const sheet = rightClick(answer);
    sheet.getByRole("button", { name: "Copy message" });
    fireEvent.click(sheet.getByRole("button", { name: /^Copy selection/ }));
    await settle();
    expect(writeText.mock.calls).toEqual([["Done"]]);
    window.getSelection()?.removeAllRanges();
  });

  it("does not scroll to a new answer while words of the chat are selected", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let stored: unknown = STORED;
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={TAB} back={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const scrollTo = vi.mocked(HTMLElement.prototype.scrollTo);
    const answers = () => screen.getByTestId("session-transcript").querySelectorAll(".readable-turn.agent.answer");
    const grow = async (count: number) => {
      stored = { ...STORED, version: `${count}:1`, entries: [...STORED.entries, ...Array.from({ length: count }, (_, i) => ({ kind: "answer", text: `More ${i}` }))] };
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(answers()).toHaveLength(2 + count);
    };
    const words = answers()[0].querySelector("p")?.firstChild as Text;
    window.getSelection()?.setBaseAndExtent(words, 0, words, 7);
    scrollTo.mockClear();
    await grow(1);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(window.getSelection()?.toString()).toBe("Looking");
    window.getSelection()?.removeAllRanges();
    await grow(2);
    expect(scrollTo).toHaveBeenCalled();
  });

  it("pins the prompt the scroll position is reading the answer to, and a tap returns to it", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({
      ...STORED,
      entries: [{ kind: "prompt", text: "an older question", at: "2026-09-15T05:40:00.000Z" }, { kind: "answer", text: "An older answer." }, ...STORED.entries],
    })));
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    // The output's top edge sits at 100; each prompt bubble is 40 tall and
    // placed by its top edge.
    const tops: Record<string, number> = { "an older question": 110, "add a clear button": 300 };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("readable-output")) return new DOMRect(0, 100, 400, 600);
      const top = this.dataset.prompt === undefined ? undefined : tops[this.dataset.prompt];
      return new DOMRect(0, top ?? 0, 300, 40);
    });
    const label = "Your prompt for this answer — show it";
    const pinnedText = () => screen.queryByRole("button", { name: label })?.querySelector(".readable-pinned-prompt-text")?.textContent ?? null;
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const output = document.querySelector(".readable-output") as HTMLElement;
    // Both bubbles in view: nothing to pin.
    expect(pinnedText()).toBeNull();

    // Scrolled into the older answer, the newer prompt in view below it: a
    // prompt is on screen, so the older one does not pin.
    tops["an older question"] = 20;
    tops["add a clear button"] = 400;
    fireEvent.scroll(output);
    expect(pinnedText()).toBeNull();

    // The newer prompt below the view's bottom edge (700): the older prompt
    // pins, not the newest.
    tops["add a clear button"] = 720;
    fireEvent.scroll(output);
    expect(pinnedText()).toBe("an older question");

    // The newer bubble half off the top is still in view: nothing pins.
    tops["add a clear button"] = 80;
    fireEvent.scroll(output);
    expect(pinnedText()).toBeNull();

    // Scrolled past the newer bubble: it pins, and a tap returns to it.
    tops["add a clear button"] = 20;
    tops["an older question"] = -200;
    fireEvent.scroll(output);
    expect(pinnedText()).toBe("add a clear button");
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    const prompts = screen.getAllByRole("group", { name: "Your prompt" });
    expect(scrollIntoView.mock.contexts[0]).toBe(prompts[prompts.length - 1]);
  });

  it("takes the pinned prompt down while a question card sits under it", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => ({
      ...STORED,
      entries: [
        { kind: "prompt", text: "ask me", at: "2026-09-27T10:00:00Z" },
        { kind: "answer", text: "Which colour?\n→ Red", at: "2026-09-27T10:00:01Z", questions: [{ question: "Which colour?", answer: "Red", options: [{ label: "Red", chosen: true }, { label: "Blue" }] }] },
      ],
    })));
    // The output's top edge sits at 100; the prompt bubble scrolled away above
    // it, and the question card placed by `cardTop`, 200 tall.
    let cardTop = 110;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("readable-output")) return new DOMRect(0, 100, 400, 600);
      if (this.dataset.prompt !== undefined) return new DOMRect(0, 20, 300, 40);
      if (this.classList.contains("transcript-screen")) return new DOMRect(0, cardTop, 300, 200);
      return new DOMRect(0, 0, 300, 0);
    });
    const pinnedText = () => screen.queryByRole("button", { name: "Your prompt for this answer — show it" })?.querySelector(".readable-pinned-prompt-text")?.textContent ?? null;
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const output = document.querySelector(".readable-output") as HTMLElement;
    // The card's question at the top of the view: no pin over it.
    expect(pinnedText()).toBeNull();
    // Below the strip the pin covers, the card leaves it be.
    cardTop = 300;
    fireEvent.scroll(output);
    expect(pinnedText()).toBe("ask me");
    // Scrolled past, the card is out of the strip too.
    cardTop = -150;
    fireEvent.scroll(output);
    expect(pinnedText()).toBe("ask me");
    cardTop = 120;
    fireEvent.scroll(output);
    expect(pinnedText()).toBeNull();
  });

  it("keeps a chosen Chat on the stored session while none reads yet, never the screen", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    let stored: unknown = { available: false, reason: "no_session", entries: [], truncated: false };
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    // The session as it paints: the echo, the answer, the live input box last.
    const bytes = new TextEncoder().encode("> hello\n\n⏺ Hi there.\n\n> ");
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
    expect(screen.getByTitle("Output view").textContent).toBe("Chat");
    expect(screen.queryByTestId("session-transcript")).toBeNull();
    expect(screen.queryByText("Hi there.")).toBeNull();
    // No source to pick under the view pill: Chat is the session.
    fireEvent.click(screen.getByTitle("Output view"));
    expect(screen.queryByRole("menuitemradio", { name: /Session/ })).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: /Screen/ })).toBeNull();
    fireEvent.click(screen.getByTitle("Output view"));

    stored = STORED;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    screen.getByTestId("session-transcript");
  });

  it("reads a full-screen agent's stored session in Focus instead of the full-screen notice", async () => {
    const openCode = { ...TAB, id: "tab-oc", label: "OpenCode", agent_label: "OpenCode" };
    localStorage.setItem(storageKey("mobile.view.opencode"), "focus");
    let stored: unknown = STORED;
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={openCode} back={() => {}} />);
    await settle();
    // OpenCode's TUI draws on the alternate screen.
    terminalState.alternate = true;
    const bytes = new TextEncoder().encode("┃ Build  grok-4.5\n┃ > 1. Yes\n┃   2. No");
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
    screen.getByTestId("session-transcript");
    expect(screen.queryByText("Full-screen program")).toBeNull();
    // The frame is read for the one thing the stored session cannot carry: the
    // choice the agent is waiting on. A fullscreen agent draws it there and
    // nowhere else — no scrollback holds it — and it has to pass the same
    // shape check as a dialog on a scrolling screen.
    within(screen.getByRole("group", { name: "Waiting for your answer" })).getByText("Yes");

    // With no stored session after all, the tab is Terminal's: the
    // full-screen notice is a shell's only.
    stored = { available: false, reason: "unsupported", entries: [], truncated: false };
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(screen.getByTitle("Output view").textContent).toBe("Terminal");
    expect(screen.queryByText("Full-screen program")).toBeNull();
  });

  it("shows a sent prompt as the reader's bubble at once, and never changes it", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    let stored = STORED;
    const fetchMock = sidecarFetch(() => stored);
    vi.stubGlobal("fetch", fetchMock);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    fireEvent.change(screen.getByRole("textbox", { name: "Message agent" }), { target: { value: "also the tests" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    // The desktop is told the words, for the tab's prompt history.
    const report = fetchMock.mock.calls.find(([url]) => (url as string).endsWith(`/tabs/${TAB.id}/prompt`)) as unknown[] | undefined;
    expect(report?.[1]).toMatchObject({ method: "POST", body: JSON.stringify({ message: "also the tests" }) });
    // In the chat at once, as any prompt, not a "Sent" strip under it.
    const chat = screen.getByTestId("session-transcript");
    const prompts = () => [...chat.querySelectorAll(".readable-turn.user")];
    const bubble = prompts()[1];
    expect(said(bubble)).toBe("also the tests");
    expect(bubble.className).toBe("readable-turn user");
    expect(document.querySelector(".last-sent")).toBeNull();

    // The agent answered, then took the prompt in: the record lands after
    // that answer in the file, the bubble stays where it was, as it was.
    stored = { ...STORED, version: "1300:2", entries: [
      ...STORED.entries,
      { kind: "answer", text: "Still on the button.", at: "2026-09-15T05:51:00.000Z" },
      { kind: "prompt", text: "also the tests", at: "2026-09-15T05:52:00.000Z" },
    ] };
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]).toBe(bubble);
    expect(said(bubble)).toBe("also the tests");
    expect(said(bubble.nextElementSibling)).toBe("Still on the button.");
  });

  it("shows a picture sent from Terminal view in its own place once the chat is opened", async () => {
    resetInboxFiles();
    localStorage.setItem(storageKey("mobile.view.claude-code"), "terminal");
    const leaf = "20261022-175701-photo.jpg";
    const stored = { ...STORED, version: "1300:2", entries: [
      ...STORED.entries,
      { kind: "prompt", text: `@${NAMES.inboxDir}/${leaf}`, at: "2026-09-15T05:52:00.000Z" },
      { kind: "answer", text: "That is the error dialog.", at: "2026-09-15T05:52:30.000Z" },
    ] };
    const sidecar = sidecarFetch(() => stored);
    vi.stubGlobal("fetch", vi.fn((url: string) => url.includes("/inbox?")
      ? Promise.resolve(jsonResponse(200, { files: [{ name: leaf, kind: "image/jpeg", size: 1024, modified: 0 }] }))
      : sidecar(url)));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    // Terminal view reads no session: nothing the phone holds says where the
    // prompt stands in it.
    fireEvent.change(screen.getByRole("textbox", { name: "Message agent" }), { target: { value: `@${NAMES.inboxDir}/${leaf}` } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();

    fireEvent.click(screen.getByTitle("Output view"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Chat" }));
    await settle();
    await settle();
    // Where the session recorded it — above the answer to it, not over the
    // whole conversation — and as a picture, not as a reference.
    const chat = screen.getByTestId("session-transcript");
    const prompts = [...chat.querySelectorAll(".readable-turn.user")];
    expect(prompts).toHaveLength(2);
    expect(prompts[1].className).toBe("readable-turn user with-files");
    expect(prompts[1].querySelector(".inbox-album img")).not.toBeNull();
    expect(said(prompts[1].nextElementSibling)).toBe("That is the error dialog.");
  });

  it("keeps a sent prompt in Reader while Codex is binding its rollout", async () => {
    const codex = { ...TAB, id: "tab-codex", label: "Codex", agent_label: "Codex" };
    localStorage.setItem(storageKey("mobile.view.codex"), "focus");
    let stored: unknown = { available: true, version: "new:codex", truncated: false, entries: [] };
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={codex} back={() => {}} />);
    await settle();

    fireEvent.change(screen.getByRole("textbox", { name: "Message agent" }), { target: { value: "keep this visible" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    expect(said(screen.getByRole("group", { name: "Your prompt" }))).toBe("keep this visible");

    // Current Codex releases can announce the live session before a readable
    // rollout exists. The reader must retain the phone's just-sent prompt
    // through that temporary `no_transcript` response.
    stored = { available: false, reason: "no_transcript", entries: [], truncated: false };
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    screen.getByTestId("session-transcript");
    expect(said(screen.getByRole("group", { name: "Your prompt" }))).toBe("keep this visible");

    stored = { available: true, version: "answer:codex", entries: [
      { kind: "answer", text: "Here is the answer." },
    ], truncated: false };
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect([...screen.getByTestId("session-transcript").querySelectorAll(".readable-turn")]
      .map((bubble) => said(bubble))).toEqual(["keep this visible", "Here is the answer."]);
  });

  it("shows Codex's next unstamped answer below the prompt sent from this phone", async () => {
    const codex = { ...TAB, id: "tab-codex", label: "Codex", agent_label: "Codex" };
    localStorage.setItem(storageKey("mobile.view.codex"), "focus");
    let stored: unknown = { available: true, version: "one", truncated: false, entries: [
      { kind: "prompt", text: "first", at: "2026-09-18T10:00:00Z" },
      { kind: "answer", text: "First reply" },
    ] };
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={codex} back={() => {}} />);
    await settle();

    fireEvent.change(screen.getByRole("textbox", { name: "Message agent" }), { target: { value: "follow up" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    stored = { available: true, version: "two", truncated: false, entries: [
      { kind: "prompt", text: "first", at: "2026-09-18T10:00:00Z" },
      { kind: "answer", text: "First reply" },
      { kind: "answer", text: "Reply to follow up" },
    ] };
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();

    const bubbles = screen.getByTestId("session-transcript").querySelectorAll(".readable-turn");
    expect([...bubbles].map((bubble) => said(bubble))).toEqual([
      "first", "First reply", "follow up", "Reply to follow up",
    ]);
  });

  it("starts Reader on an empty chat after a Codex /clear, until the new session is read", async () => {
    const codex = { ...TAB, id: "tab-codex", label: "Codex", agent_label: "Codex" };
    localStorage.setItem(storageKey("mobile.view.codex"), "focus");
    let stored: unknown = { ...STORED, usage: { contextLeft: 12 } };
    vi.stubGlobal("fetch", sidecarFetch(() => stored));
    render(<Terminal tab={codex} back={() => {}} />);
    await settle();
    expect(screen.getByText("add a clear button")).toBeTruthy();

    // Codex writes no rollout — and reports no new id — until the first
    // prompt, so the desktop still answers with the cleared conversation.
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await settle();
    expect(screen.queryByText("add a clear button")).toBeNull();
    expect(screen.queryByText("12%")).toBeNull();
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect(screen.queryByText("add a clear button")).toBeNull();

    fireEvent.change(screen.getByRole("textbox", { name: "Message agent" }), { target: { value: "fresh start" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    expect([...screen.getByTestId("session-transcript").querySelectorAll(".readable-turn")]
      .map((bubble) => said(bubble))).toEqual(["fresh start"]);

    // The new rollout is bound: its records are the chat.
    stored = { available: true, version: "new-rollout", truncated: false, entries: [
      { kind: "prompt", text: "fresh start", at: "2026-09-24T08:00:00Z" },
      { kind: "answer", text: "Starting fresh." },
    ] };
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    await settle();
    expect([...screen.getByTestId("session-transcript").querySelectorAll(".readable-turn")]
      .map((bubble) => said(bubble))).toEqual(["fresh start", "Starting fresh."]);
  });

  it("does not send /clear to a working Codex, and says why on the phone", async () => {
    const codex = { ...TAB, id: "tab-codex", label: "Codex", agent_label: "Codex" };
    localStorage.setItem(storageKey("mobile.view.codex"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={codex} back={() => {}} />);
    await settle();
    const working = new TextEncoder().encode("• Working (6s • esc to interrupt)\n› ");
    const payload = new ArrayBuffer(working.byteLength);
    new Uint8Array(payload).set(working);
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });
    const before = FakeWebSocket.instances[0].sent.length;

    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 350)); });
    expect(FakeWebSocket.instances[0].sent.length).toBe(before);
    expect(screen.getByText(/Codex is still working/)).toBeTruthy();
    // The conversation goes on, and so does the chat.
    expect(screen.getByText("add a clear button")).toBeTruthy();
  });

  it("starts over after a clear on a Codex opened mid-turn and stopped since", async () => {
    // The row stays the one the tab was opened with: still "working".
    const codex = { ...TAB, id: "tab-codex", label: "Codex", agent_label: "Codex", agent_status: "working" } as typeof TAB;
    localStorage.setItem(storageKey("mobile.view.codex"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={codex} back={() => {}} />);
    await settle();
    vi.useFakeTimers();
    const paint = async (text: string) => {
      const bytes = new TextEncoder().encode(text);
      const payload = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(payload).set(bytes);
      act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    };
    await paint("■ Conversation interrupted\r\n\r\n› Ask Codex to do anything\r\n\r\n  gpt-5.2-codex medium · ~/work");
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(screen.queryByText(/the new conversation starts when this turn ends/)).toBeNull();
    expect(screen.queryByText("add a clear button")).toBeNull();
    expect(screen.getByRole("button", { name: "Bring back the conversation you just cleared" })).toBeTruthy();
  });

  it("offers Undo after a Claude clear: the desktop resumes the cleared chat and the Reader shows it again", async () => {
    localStorage.setItem(storageKey("mobile.view.claude"), "focus");
    const undoCalls: string[] = [];
    let answerUndo = () => {};
    const sidecar = sidecarFetch(() => STORED);
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/undo-clear")) {
        undoCalls.push(init?.method ?? "GET");
        return new Promise((resolve) => { answerUndo = () => resolve(jsonResponse(200, { undone: true })); });
      }
      return sidecar(url);
    }));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.getByText("add a clear button")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await settle();
    expect(screen.queryByText("add a clear button")).toBeNull();
    const undo = screen.getByRole("button", { name: "Bring back the conversation you just cleared" });
    expect(undo.textContent).toBe("Undo");

    fireEvent.click(undo);
    await settle();
    expect(undoCalls).toEqual(["POST"]);
    // Until the desktop answers and the conversation is read back, the chip
    // and the empty chat say the Undo is under way.
    const undoing = screen.getByRole("button", { name: "Undoing…" });
    expect(undoing.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("Bringing the conversation back…")).toBeTruthy();
    answerUndo();
    await settle();
    expect(screen.queryByRole("button", { name: "Undoing…" })).toBeNull();
    expect(screen.getByText("add a clear button")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start a new conversation" }).textContent).toBe("Clear");
  });

  it("keeps the chat while a /clear sent mid-turn waits behind the turn, and starts over when it ends", async () => {
    localStorage.setItem(storageKey("mobile.view.claude"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    const working = { ...TAB, agent_status: "working" } as typeof TAB;
    const { rerender } = render(<Terminal tab={working} back={() => {}} />);
    await settle();
    vi.useFakeTimers();
    const inputFrames = () => FakeWebSocket.instances[0].sent.filter((frame) => frame === "<bytes>").length;
    const beforeClear = inputFrames();
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    // Claude queues it: the conversation is not cleared yet, so nothing is
    // hidden and there is nothing to undo — an Undo now resumed an older chat.
    expect(screen.getByText("add a clear button")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Bring back the conversation you just cleared" })).toBeNull();
    // The tap is not lost from sight: the phone says the clear waits, and a
    // second tap meanwhile queues no second /clear.
    expect(screen.getByText(/the new conversation starts when this turn ends/)).toBeTruthy();
    expect(inputFrames()).toBe(beforeClear + 3); // Line reset, command text, Enter.
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(inputFrames()).toBe(beforeClear + 3);

    rerender(<Terminal tab={{ ...TAB, agent_status: "idle" } as typeof TAB} back={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByText(/the new conversation starts when this turn ends/)).toBeNull();
    expect(screen.queryByText("add a clear button")).toBeNull();
    expect(screen.getByRole("button", { name: "Bring back the conversation you just cleared" })).toBeTruthy();
  });

  it("takes Undo away once the new chat is given a prompt, and offers it on Codex but not Aider", async () => {
    localStorage.setItem(storageKey("mobile.view.claude"), "focus");
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    const { unmount } = render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await settle();
    expect(screen.getByRole("button", { name: "Bring back the conversation you just cleared" })).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Message agent" }), { target: { value: "fresh start" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    expect(screen.queryByRole("button", { name: "Bring back the conversation you just cleared" })).toBeNull();
    expect(screen.getByRole("button", { name: "Start a new conversation" })).toBeTruthy();
    unmount();

    const codex = { ...TAB, id: "tab-codex", label: "Codex", agent_label: "Codex" };
    localStorage.setItem(storageKey("mobile.view.codex"), "focus");
    const codexView = render(<Terminal tab={codex} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await settle();
    expect(screen.getByRole("button", { name: "Bring back the conversation you just cleared" })).toBeTruthy();
    codexView.unmount();

    // Aider resumes nothing, so its clear is final.
    const aider = { ...TAB, id: "tab-aider", label: "Aider", agent_label: "Aider" };
    render(<Terminal tab={aider} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await settle();
    expect(screen.queryByRole("button", { name: "Bring back the conversation you just cleared" })).toBeNull();
  });

  it("reloads the Reader after an Undo, reading the session afresh", async () => {
    localStorage.setItem(storageKey("mobile.view.claude"), "focus");
    const transcriptUrls: string[] = [];
    const sidecar = sidecarFetch(() => STORED);
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/undo-clear")) return Promise.resolve(jsonResponse(200, { undone: true }));
      if (url.includes("/transcript")) transcriptUrls.push(url);
      return sidecar(url);
    }));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
    await settle();
    const before = transcriptUrls.length;
    fireEvent.click(screen.getByRole("button", { name: "Bring back the conversation you just cleared" }));
    await settle();
    await settle();
    const reads = transcriptUrls.slice(before);
    expect(reads.length).toBeGreaterThan(0);
    // No version: the whole session comes back, not an "unchanged".
    expect(reads.some((url) => !url.includes("version="))).toBe(true);
  });

  it("leaves no Undo timer behind when the chat is closed or another tab is opened in it", async () => {
    localStorage.setItem(storageKey("mobile.view.claude"), "focus");
    const transcriptUrls: string[] = [];
    const sidecar = sidecarFetch(() => STORED);
    let answerUndo = () => {};
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/undo-clear")) {
        return new Promise((resolve) => { answerUndo = () => resolve(jsonResponse(200, { undone: true })); });
      }
      if (url.includes("/transcript")) transcriptUrls.push(url);
      return sidecar(url);
    }));
    // The timers the Undo itself sets: the chat read again at 2, 5 and 10 s,
    // and the chip given up on at 12 s.
    const live = new Map<unknown, number>();
    const set = window.setTimeout.bind(window) as (run: () => void, delay?: number) => number;
    const clear = window.clearTimeout.bind(window) as (id?: number) => void;
    vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, delay?: number) => {
      const id = set(run, delay);
      if (undoing) live.set(id, delay ?? 0);
      return id;
    }) as typeof window.setTimeout);
    vi.spyOn(window, "clearTimeout").mockImplementation(((id?: number) => {
      live.delete(id);
      clear(id);
    }) as typeof window.clearTimeout);
    let undoing = false;
    const undoTimers = () => [...live.values()].filter((delay) => [2_000, 5_000, 10_000, 12_000].includes(delay)).sort((a, b) => a - b);
    const undo = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
      await settle();
      fireEvent.click(screen.getByRole("button", { name: "Bring back the conversation you just cleared" }));
      await settle();
    };
    const answered = async () => {
      undoing = true;
      answerUndo();
      await settle();
      undoing = false;
    };

    const { rerender, unmount } = render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    await undo();
    await answered();
    expect(undoTimers()).toEqual([2_000, 5_000, 10_000, 12_000]);
    // Another tab in the same screen: the first one's reads are off.
    rerender(<Terminal tab={{ ...TAB, id: "tab-8" }} back={() => {}} />);
    await settle();
    expect(undoTimers()).toEqual([]);

    await undo();
    await answered();
    expect(undoTimers()).toEqual([2_000, 5_000, 10_000, 12_000]);
    unmount();
    expect(undoTimers()).toEqual([]);

    // Left before the desktop answered: the next tab is not "Undoing…", and
    // the answer sets no timer, nor once the screen is closed.
    const again = render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    await undo();
    expect(screen.getByRole("button", { name: "Undoing…" })).toBeTruthy();
    again.rerender(<Terminal tab={{ ...TAB, id: "tab-8" }} back={() => {}} />);
    await settle();
    expect(screen.queryByRole("button", { name: "Undoing…" })).toBeNull();
    await answered();
    expect(undoTimers()).toEqual([]);
    await undo();
    again.unmount();
    await answered();
    expect(undoTimers()).toEqual([]);
  });

  it("still tries the Undo once more when the chat was left before the desktop had recorded the clear", async () => {
    localStorage.setItem(storageKey("mobile.view.claude"), "focus");
    const sidecar = sidecarFetch(() => STORED);
    const undoCalls: string[] = [];
    let answerUndo = () => {};
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/undo-clear")) {
        undoCalls.push(url);
        // The first tap beats the hook; the second finds the clear recorded.
        const first = undoCalls.length === 1;
        return new Promise((resolve) => {
          answerUndo = () => resolve(first
            ? jsonResponse(409, { error: "nothing_to_undo" })
            : jsonResponse(200, { undone: true }));
        });
      }
      return sidecar(url);
    }));
    const tapUndo = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start a new conversation" }));
      await settle();
      fireEvent.click(screen.getByRole("button", { name: "Bring back the conversation you just cleared" }));
      await settle();
    };
    const afterRetryDelay = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 1_300)); });

    // Left while the second try waits its moment.
    const waiting = render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    await tapUndo();
    answerUndo();
    await settle();
    waiting.unmount();
    await afterRetryDelay();
    expect(undoCalls.length).toBe(2);
    answerUndo();
    await settle();

    // Left before the first answer came.
    undoCalls.length = 0;
    const asking = render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    await tapUndo();
    asking.unmount();
    answerUndo();
    await settle();
    await afterRetryDelay();
    expect(undoCalls.length).toBe(2);
    answerUndo();
    await settle();
  });

  it("clears the draft with the composer's ✕", async () => {
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.queryByRole("button", { name: "Clear the message" })).toBeNull();
    const input = screen.getByRole("textbox", { name: "Message agent" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "a long dictated draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear the message" }));
    expect(input.value).toBe("");
    expect(screen.queryByRole("button", { name: "Clear the message" })).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("asks a socket that came back with the page to prove itself, and reconnects when it does not", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", sidecarFetch(() => STORED));
    render(<Terminal tab={TAB} back={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const first = FakeWebSocket.instances[0];
    expect(first.sent.some((frame) => frame.includes("\"ready\""))).toBe(true);
    const before = first.sent.length;
    act(() => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(first.sent.slice(before).some((frame) => frame.includes("\"ping\""))).toBe(true);
    // No pong within the resume grace: the socket is closed, and a new one opened.
    await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
    expect(first.readyState).toBe(FakeWebSocket.CLOSED);
    await act(async () => { await vi.advanceTimersByTimeAsync(1_100); });
    expect(FakeWebSocket.instances.length).toBe(2);
    vi.useRealTimers();
  });
});
