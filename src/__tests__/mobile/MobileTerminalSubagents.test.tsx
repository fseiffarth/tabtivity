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
import { SubagentsSheet } from "../../../mobile-web/src/screens/SubagentsSheet";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import * as subagentInput from "../../../mobile-web/src/terminal/subagentInput";
import { compactTokens, inWorkflow, openSubagent, openSubagentRunning, siblingPosition, splitByWork, stepSibling, subagentAtWork, subagentsIn, workingElapsed, workingModelName } from "../../../mobile-web/src/terminal/subagents";
import { BRAND, storageKey } from "../../lib/brand";

const TAB = { id: "tab-7", label: "Claude", kind: "agent" as const, agent_label: "Claude Code", available: true, viewer_busy: false };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const settle = () => act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 0)); });


const MAIN = {
  available: true,
  version: "main:1",
  truncated: false,
  entries: [
    { kind: "prompt", text: "look around", at: "2026-09-24T10:00:00Z" },
    { kind: "answer", text: "Sending two scouts.", at: "2026-09-24T10:00:01Z" },
    { kind: "agent", text: "Map the backend", role: "Explore", subagent: "00000000000000a1", at: "2026-09-24T10:00:02Z", finished: true },
    { kind: "agent", text: "Find the tests", role: "general-purpose", subagent: "00000000000000b2", at: "2026-09-24T10:00:03Z" },
    { kind: "agent", text: "Still starting", role: "Plan", at: "2026-09-24T10:00:04Z" },
    { kind: "answer", text: "Both reported.", at: "2026-09-24T10:05:00Z" },
  ],
};

const SUBAGENTS: Record<string, unknown> = {
  "00000000000000a1": {
    available: true, version: "a1:1", truncated: false,
    entries: [
      { kind: "prompt", text: "Map every backend module", at: "2026-09-24T10:00:02Z" },
      { kind: "agent", text: "Dig into sync", role: "Explore", subagent: "00000000000000c3", at: "2026-09-24T10:00:10Z" },
      { kind: "answer", text: "The backend is in src-tauri.", at: "2026-09-24T10:01:00Z" },
    ],
  },
  "00000000000000b2": {
    available: true, version: "b2:1", truncated: false,
    entries: [{ kind: "answer", text: "Tests live beside the code.", at: "2026-09-24T10:02:00Z" }],
  },
  "00000000000000c3": { available: false, reason: "no_subagent", entries: [], truncated: false },
};

/** A fetch answering the session with MAIN and a subagent read with its own. */
function subagentFetch(conversations = SUBAGENTS) {
  return vi.fn((url: string) => {
    if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
    if (url.includes("/transcript")) {
      const token = new URL(url, "http://phone").searchParams.get("subagent");
      return Promise.resolve(jsonResponse(200, { transcript: token ? conversations[token] : MAIN }));
    }
    return Promise.resolve(jsonResponse(404, { error: "not_found" }));
  });
}

describe("the pure path through subagents", () => {
  const entries = MAIN.entries as TranscriptEntry[];
  it("lists only the subagents that can be opened, and steps among them", () => {
    expect(subagentsIn(entries).map((ref) => ref.token)).toEqual(["00000000000000a1", "00000000000000b2"]);
    const path = openSubagent([], { token: "00000000000000a1", task: "Map the backend", role: "Explore" }, entries, 240);
    expect(siblingPosition(path[0])).toEqual({ index: 0, count: 2 });
    // Opened, it carries the time its entry says it was spawned.
    expect(path[0].at).toBe("2026-09-24T10:00:02Z");
    const next = stepSibling(path, 1);
    expect(next[0]).toMatchObject({ token: "00000000000000b2", task: "Find the tests", scrollTop: 240, at: "2026-09-24T10:00:03Z" });
    // Past either end the path stays as it is.
    expect(stepSibling(next, 1)).toBe(next);
    expect(stepSibling(path, -1)).toBe(path);
    expect(stepSibling([], 1)).toEqual([]);
  });

  it("steps to a sibling without the flags of the one stepped away from", () => {
    const siblings = [
      { token: "00000000000000a1", task: "Run the review", role: "Workflow", running: true, background: true, workflow: true },
      { token: "00000000000000b2", task: "Find the tests" },
    ];
    const next = stepSibling([{ ...siblings[0], siblings, scrollTop: 12 }], 1);
    expect(next[0]).toEqual({ token: "00000000000000b2", task: "Find the tests", siblings, scrollTop: 12 });
  });

  it("walks into a workflow run and its agents, and types to neither", () => {
    const run: TranscriptEntry[] = [
      { kind: "agent", text: "Improve the chart", role: "chart-improve", subagent: "00000000000000c3", workflow: true, running: true, background: true },
    ];
    expect(subagentsIn(run)[0]).toMatchObject({ token: "00000000000000c3", workflow: true, background: true });
    const agents: TranscriptEntry[] = [{ kind: "agent", text: "reviewer R1", role: "Review", subagent: "00000000000000d4", running: true, background: true }];
    const inRun = openSubagent(openSubagent([], subagentsIn(run)[0], run, 0), subagentsIn(agents)[0], agents, 0);
    // The agent is not itself a workflow, but sits inside one.
    expect(inRun[1].workflow).toBeUndefined();
    expect(inWorkflow(inRun)).toBe(true);
    expect(inWorkflow(inRun.slice(0, 1))).toBe(true);
    expect(inWorkflow(openSubagent([], subagentsIn(agents)[0], agents, 0))).toBe(false);
    expect(inWorkflow([])).toBe(false);
  });

  it("knows an open subagent at work by the session's live entries", () => {
    const live = entries.map((entry) => (entry.subagent === "00000000000000a1" ? { ...entry, running: true } : entry));
    const ref = { token: "00000000000000a1", task: "Map the backend" };
    const path = openSubagent([], ref, live, 0);
    expect(openSubagentRunning(path, live, true)).toBe(true);
    // A subagent the session waits on is not at work once the session is not.
    expect(openSubagentRunning(path, live, false)).toBe(false);
    // It reported back since it was opened.
    expect(openSubagentRunning(path, entries, true)).toBe(false);
    // A nested one runs only while its outermost does and it did when opened.
    const nested = openSubagent(path, { token: "c3", task: "Dig", running: true }, [], 0);
    expect(openSubagentRunning(nested, live, true)).toBe(true);
    expect(openSubagentRunning(openSubagent(path, { token: "c3", task: "Dig" }, [], 0), live, true)).toBe(false);
    expect(openSubagentRunning([], live, true)).toBe(false);
  });

  it("keeps a background subagent at work after the session's turn ends", () => {
    const live = entries.map((entry) => (entry.subagent === "00000000000000a1" ? { ...entry, running: true, background: true } : entry));
    const path = openSubagent([], { token: "00000000000000a1", task: "Map the backend" }, live, 0);
    expect(openSubagentRunning(path, live, false)).toBe(true);
    expect(subagentsIn(live)[0]).toMatchObject({ running: true, background: true });
    expect(subagentAtWork({ running: true, background: true }, false)).toBe(true);
    expect(subagentAtWork({ running: true }, false)).toBe(false);
    expect(subagentAtWork({ background: true }, true)).toBe(false);
  });

  it("carries a helper's flag and keeps it at work past the parent's turn, whatever CLI the parent is", () => {
    const helper = { kind: "agent", text: "write the tests", role: "codex · gpt-sol", subagent: "00000000000000c3", running: true, background: true, helper: true } as TranscriptEntry;
    const list = [...entries, helper];
    expect(subagentsIn(list).find((ref) => ref.token === "00000000000000c3")).toMatchObject({ helper: true, running: true, background: true });
    expect(subagentsIn(entries).some((ref) => ref.helper)).toBe(false);
    const path = openSubagent([], { token: "00000000000000c3", task: "write the tests", helper: true }, list, 0);
    expect(path[0].helper).toBe(true);
    expect(openSubagentRunning(path, list, false)).toBe(true);
    // Stepping to a sibling that is no helper drops the flag.
    expect(stepSibling(path, -1)[0].helper).toBeUndefined();
  });

  it("splits a subagent list into Running and Finished, each in its own order", () => {
    const list = [{ task: "a", running: true }, { task: "b" }, { task: "c", running: true, background: true }, { task: "d", running: true }];
    expect(splitByWork(list, true)).toEqual({ running: [list[0], list[2], list[3]], finished: [list[1]] });
    // The session's turn is over: only the background one is still at work.
    expect(splitByWork(list, false)).toEqual({ running: [list[2]], finished: [list[0], list[1], list[3]] });
  });

  it("names a working model by its family", () => {
    expect(workingModelName("claude-haiku-4-5-20251001")).toBe("Haiku");
    expect(workingModelName("claude-opus-4-1-20250805")).toBe("Opus");
    expect(workingModelName("gpt-5-codex")).toBe("gpt-5-codex");
    // Antigravity's store id, by the word its footer's model starts with.
    expect(workingModelName("gemini-3.8-flash-high")).toBe("Gemini");
  });

  it("says a subagent's elapsed time and tokens as a spinner does", () => {
    const start = "2026-09-24T10:00:00Z";
    const at = (seconds: number) => Date.parse(start) + seconds * 1000;
    expect(workingElapsed(start, at(45))).toBe("45s");
    expect(workingElapsed(start, at(65))).toBe("1m 5s");
    expect(workingElapsed(start, at(3720))).toBe("1h 2m");
    expect(workingElapsed(start, at(-5))).toBeUndefined();
    expect(workingElapsed(undefined, at(5))).toBeUndefined();
    expect(workingElapsed("not a time", at(5))).toBeUndefined();
    expect(compactTokens(950)).toBe("950");
    expect(compactTokens(12_342)).toBe("12.3k");
    expect(compactTokens(40_000)).toBe("40k");
    expect(compactTokens(1_250_000)).toBe("1.3M");
    expect(compactTokens(0)).toBeUndefined();
    expect(compactTokens(undefined)).toBeUndefined();
    expect(workingModelName(" ")).toBeUndefined();
    expect(workingModelName(undefined)).toBeUndefined();
  });
});

describe(`${BRAND.display} Mobile Reader opens the subagents an agent spawned`, () => {
  beforeEach(() => {
    terminalState.lines = [];
    terminalState.alternate = false;
    FakeWebSocket.instances = [];
    localStorage.clear();
    localStorage.setItem(storageKey("mobile.view.claude-code"), "focus");
    vi.stubGlobal("WebSocket", FakeWebSocket);
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws a spawn as a card that opens its conversation, and the bar goes back up", async () => {
    const fetch = subagentFetch();
    vi.stubGlobal("fetch", fetch);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const session = screen.getByTestId("session-transcript");
    const card = within(session).getByRole("button", { name: "Subagent: Explore · Map the backend" });
    // One whose CLI has not said where it lives yet is there, but shut.
    const starting = within(session).getByRole("button", { name: "Subagent: Plan · Still starting" }) as HTMLButtonElement;
    expect(starting.disabled).toBe(true);
    // Each says when it started; the one that has reported back wears the ✓.
    expect(card.querySelector(".transcript-time")).not.toBeNull();
    expect(card.querySelector(".agent-status.done .app-icon")).toBeTruthy();
    expect(starting.querySelector(".agent-status")).toBeNull();

    fireEvent.click(card);
    await settle();
    expect(fetch.mock.calls.some(([url]) => String(url).includes("subagent=00000000000000a1"))).toBe(true);
    const sub = screen.getByTestId("subagent-transcript");
    within(sub).getByText("Map every backend module");
    within(sub).getByText("The backend is in src-tauri.");
    // Its task reads as the prompt the conversation was given.
    expect(within(sub).getByRole("group", { name: "Its task" }).textContent).toContain("Map every backend module");
    const bar = screen.getByRole("navigation", { name: "Subagent" });
    within(bar).getByText("Map the backend");
    within(bar).getByText("1 of 2");
    expect(screen.queryByTestId("session-transcript")).toBeNull();

    fireEvent.click(within(bar).getByRole("button", { name: "Back to the main conversation" }));
    await settle();
    screen.getByTestId("session-transcript");
    expect(screen.queryByRole("navigation", { name: "Subagent" })).toBeNull();
  });

  it("names an open subagent's own model while it is still at work", async () => {
    const main = { ...MAIN, entries: MAIN.entries.map((entry) => (entry.subagent === "00000000000000a1" ? { ...entry, running: true } : entry)) };
    const own: Record<string, unknown> = { ...SUBAGENTS, "00000000000000a1": { ...(SUBAGENTS["00000000000000a1"] as object), model: "claude-haiku-4-5-20251001", tokens: 12_342 } };
    // 65 s after its spawn entry's stamp.
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-24T10:01:07Z"));
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
      if (url.includes("/transcript")) {
        const token = new URL(url, "http://phone").searchParams.get("subagent");
        return Promise.resolve(jsonResponse(200, { transcript: token ? own[token] : main }));
      }
      return Promise.resolve(jsonResponse(404, { error: "not_found" }));
    }));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    // The session at work, as its screen paints it.
    const bytes = new TextEncoder().encode("> look around\n\n✻ Thinking… (9s · esc to interrupt)\n\n> ");
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);
    act(() => { FakeWebSocket.instances[0].onmessage?.({ data: payload } as MessageEvent); });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 200)); });

    fireEvent.click(screen.getByRole("button", { name: "Subagent: Explore · Map the backend" }));
    await settle();
    expect(screen.getByTestId("subagent-working").textContent).toContain("Haiku is working…");
    // How long it has worked and its tokens, as the session's own row says them.
    expect(screen.getByTestId("subagent-working").textContent).toContain("1m 5s · 12.3k tokens");
    // A sibling that has reported back is not at work.
    fireEvent.click(within(screen.getByRole("navigation", { name: "Subagent" })).getByRole("button", { name: "Next subagent" }));
    await settle();
    within(screen.getByTestId("subagent-transcript")).getByText("Tests live beside the code.");
    expect(screen.queryByTestId("subagent-working")).toBeNull();
  });

  it("hides the main conversation's pinned prompt while reading a subagent", async () => {
    vi.stubGlobal("fetch", subagentFetch());
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("readable-output")) return new DOMRect(0, 100, 400, 600);
      return new DOMRect(0, this.dataset.prompt === "look around" ? 20 : 200, 300, 40);
    });
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const label = "Your prompt for this answer — show it";
    expect(screen.getByRole("button", { name: label }).textContent).toContain("look around");

    fireEvent.click(screen.getByRole("button", { name: "Subagent: Explore · Map the backend" }));
    await settle();
    screen.getByTestId("subagent-transcript");
    expect(screen.queryByRole("button", { name: label })).toBeNull();

    fireEvent.click(within(screen.getByRole("navigation", { name: "Subagent" })).getByRole("button", { name: "Back to the main conversation" }));
    await settle();
    expect(screen.getByRole("button", { name: label }).textContent).toContain("look around");
  });

  it("pins the prompt under the subagent index, which hides what scrolls behind it", async () => {
    vi.stubGlobal("fetch", subagentFetch());
    // The output's top edge at 100; the index sticks over it, 50 tall shut
    // and 300 open. The prompt's bubble is wholly behind the shut index.
    let indexHeight = 50;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("readable-output")) return new DOMRect(0, 100, 400, 600);
      if (this.classList.contains("chat-index")) return new DOMRect(0, 100, 400, indexHeight);
      return new DOMRect(0, this.dataset.prompt === "look around" ? 110 : 500, 300, 40);
    });
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const pin = screen.getByRole("button", { name: "Your prompt for this answer — show it" });
    expect(pin.textContent).toContain("look around");
    expect(pin.style.top).toBe("56px");

    indexHeight = 300;
    fireEvent.click(within(screen.getByRole("navigation", { name: "Subagents in this conversation" })).getByRole("button", { name: /^Subagents \(3\)/ }));
    expect(screen.getByRole("button", { name: "Your prompt for this answer — show it" }).style.top).toBe("306px");
  });

  it("keeps the session's subagents reachable from the chat header", async () => {
    vi.stubGlobal("fetch", subagentFetch());
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const index = screen.getByRole("navigation", { name: "Subagents in this conversation" });
    const toggle = within(index).getByRole("button", { name: /^Subagents \(3\)/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect((within(index).getByRole("button", { name: "Plan · Still starting" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(index).getByRole("button", { name: "general-purpose · Find the tests" }));
    await settle();
    within(screen.getByTestId("subagent-transcript")).getByText("Tests live beside the code.");
    expect(screen.queryByRole("navigation", { name: "Subagents in this conversation" })).toBeNull();
    fireEvent.click(within(screen.getByRole("navigation", { name: "Subagent" })).getByRole("button", { name: "Back to the main conversation" }));
    await settle();
    expect(within(screen.getByRole("navigation", { name: "Subagents in this conversation" })).getByRole("button", { name: /^Subagents \(3\)/ }).getAttribute("aria-expanded")).toBe("true");
  });

  it("marks a subagent at work with ▶ on its card and in the index, and one that reported back with ✓", async () => {
    // Sent to the background: at work after the session's own turn is over.
    const main = { ...MAIN, entries: MAIN.entries.map((entry) => (entry.subagent === "00000000000000b2" ? { ...entry, running: true, background: true } : entry)) };
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
      if (url.includes("/transcript")) return Promise.resolve(jsonResponse(200, { transcript: main }));
      return Promise.resolve(jsonResponse(404, { error: "not_found" }));
    }));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    const session = screen.getByTestId("session-transcript");
    expect(within(session).getByRole("button", { name: "Subagent: general-purpose · Find the tests" }).querySelector(".agent-status.working")).not.toBeNull();
    expect(within(session).getByRole("button", { name: "Subagent: Plan · Still starting" }).querySelector(".agent-status")).toBeNull();
    const index = screen.getByRole("navigation", { name: "Subagents in this conversation" });
    fireEvent.click(within(index).getByRole("button", { name: /^Subagents \(3\)/ }));
    expect(within(index).getByRole("button", { name: "general-purpose · Find the tests" }).querySelector(".agent-status.working")).not.toBeNull();
    expect(within(index).getByRole("button", { name: "Explore · Map the backend" }).querySelector(".agent-status.done")).not.toBeNull();
    expect(within(index).getByRole("button", { name: "Plan · Still starting" }).querySelector(".agent-status")).toBeNull();
    // The one at work sits under Running, above the rest under Finished.
    const running = within(index).getByRole("region", { name: "Running (1)" });
    within(running).getByRole("button", { name: "general-purpose · Find the tests" });
    const finished = within(index).getByRole("region", { name: "Finished (2)" });
    within(finished).getByRole("button", { name: "Explore · Map the backend" });
    within(finished).getByRole("button", { name: "Plan · Still starting" });
    expect(running.compareDocumentPosition(finished) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("lists the subagents only turns not read in sent off, and opens one", async () => {
    const earlier = { kind: "agent", text: "Long review", role: "general-purpose", subagent: "00000000000000e5", running: true, background: true };
    const fetch = vi.fn((url: string) => {
      if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
      if (url.includes("subagent=00000000000000e5")) {
        return Promise.resolve(jsonResponse(200, { transcript: { available: true, version: "e:1", truncated: false, entries: [{ kind: "answer", text: "Reviewing on." }] } }));
      }
      if (url.includes("/transcript")) {
        return Promise.resolve(jsonResponse(200, { transcript: { ...MAIN, truncated: true, agentsBefore: [{ ...earlier, text: "Old scout", subagent: "00000000000000e6", running: undefined, finished: true }, earlier] } }));
      }
      return Promise.resolve(jsonResponse(404, { error: "not_found" }));
    });
    vi.stubGlobal("fetch", fetch);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    // No turn of the chat: only the list has it, counted beside the rest.
    expect(within(screen.getByTestId("session-transcript")).queryByText("Long review")).toBeNull();
    const index = screen.getByRole("navigation", { name: "Subagents in this conversation" });
    fireEvent.click(within(index).getByRole("button", { name: /^Subagents \(5\)/ }));
    within(within(index).getByRole("region", { name: "Finished (4)" })).getByRole("button", { name: "general-purpose · Old scout" });
    const running = within(index).getByRole("region", { name: "Running (1)" });
    fireEvent.click(within(running).getByRole("button", { name: "general-purpose · Long review" }));
    await settle();
    within(screen.getByTestId("subagent-transcript")).getByText("Reviewing on.");
  });

  it("shows earlier turns of a session whose file has not moved", async () => {
    // As the desktop answers: `unchanged` for the version the file still has,
    // whatever the limit; a longer read of the same file keeps its version.
    const fetch = vi.fn((url: string) => {
      if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
      if (url.includes("/transcript")) {
        const query = new URL(url, "http://phone").searchParams;
        if (query.get("version") === "still:1") return Promise.resolve(jsonResponse(200, { transcript: { available: true, version: "still:1", unchanged: true, entries: [], truncated: false } }));
        const expanded = query.get("limit") === "240";
        return Promise.resolve(jsonResponse(200, { transcript: {
          available: true, version: "still:1", truncated: !expanded,
          entries: expanded ? MAIN.entries : MAIN.entries.slice(-1),
        } }));
      }
      return Promise.resolve(jsonResponse(404, { error: "not_found" }));
    });
    vi.stubGlobal("fetch", fetch);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.queryByText("look around")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show earlier turns" }));
    await settle();
    screen.getByText("look around");
    expect(screen.queryByRole("button", { name: "Show earlier turns" })).toBeNull();
  });

  it("shows no index for a long session that never spawned a subagent", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
      if (url.includes("/transcript")) {
        return Promise.resolve(jsonResponse(200, { transcript: {
          available: true, version: "long:1", truncated: true,
          entries: MAIN.entries.filter((entry) => entry.kind !== "agent"),
        } }));
      }
      return Promise.resolve(jsonResponse(404, { error: "not_found" }));
    }));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    expect(screen.queryByRole("navigation", { name: "Subagents in this conversation" })).toBeNull();
  });

  it("steps to the next subagent without going back, and walks into a subagent's own", async () => {
    vi.stubGlobal("fetch", subagentFetch());
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Subagent: Explore · Map the backend" }));
    await settle();
    const bar = () => screen.getByRole("navigation", { name: "Subagent" });
    expect((within(bar()).getByRole("button", { name: "Previous subagent" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(bar()).getByRole("button", { name: "Next subagent" }));
    await settle();
    within(bar()).getByText("Find the tests");
    within(bar()).getByText("2 of 2");
    within(screen.getByTestId("subagent-transcript")).getByText("Tests live beside the code.");
    fireEvent.click(within(bar()).getByRole("button", { name: "Previous subagent" }));
    await settle();

    // A subagent's own subagent opens one level deeper; the way back names
    // the conversation it came from. One that cannot be read says so.
    fireEvent.click(screen.getByRole("button", { name: "Subagent: Explore · Dig into sync" }));
    await settle();
    within(bar()).getByText("Dig into sync");
    screen.getByText("This subagent’s conversation can’t be read");
    fireEvent.click(within(bar()).getByRole("button", { name: "Back to Map the backend" }));
    await settle();
    within(bar()).getByText("Map the backend");
  });

  it("lists a helper like any subagent, reads it, and takes no words for it from the phone", async () => {
    const HELPER = "00000000000000d4";
    const main = { ...MAIN, entries: [...MAIN.entries, { kind: "agent", text: "write the tests", role: "codex · gpt-sol", subagent: HELPER, at: "2026-09-24T10:00:05Z", running: true, background: true, helper: true }] };
    const fetch = vi.fn((url: string) => {
      if (url.endsWith("/outbox")) return Promise.resolve(jsonResponse(200, { files: [] }));
      if (url.includes("/transcript")) {
        const token = new URL(url, "http://phone").searchParams.get("subagent");
        return Promise.resolve(jsonResponse(200, { transcript: token === HELPER ? { available: true, version: "h:1", truncated: false, entries: [{ kind: "answer", text: "Tests are written.", at: "2026-09-24T10:03:00Z" }] } : main }));
      }
      return Promise.resolve(jsonResponse(404, { error: "not_found" }));
    });
    vi.stubGlobal("fetch", fetch);
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Subagent: codex · gpt-sol · write the tests" }));
    await settle();
    expect(fetch.mock.calls.some(([url]) => String(url).includes(`subagent=${HELPER}`))).toBe(true);
    within(screen.getByTestId("subagent-transcript")).getByText("Tests are written.");
    const field = screen.getByRole("textbox", { name: /message/i }) as HTMLTextAreaElement;
    const typed = FakeWebSocket.instances.flatMap((socket) => socket.sent).length;
    fireEvent.change(field, { target: { value: "also the edge case" } });
    fireEvent.click(screen.getByRole("button", { name: /^send/i }));
    await screen.findByText("A helper takes messages on the desktop only.");
    // Nothing reached the parent's session, and the words stay in the box.
    expect(FakeWebSocket.instances.flatMap((socket) => socket.sent).length).toBe(typed);
    expect(field.value).toBe("also the edge case");
  });

  it("sends a Claude subagent's words to it alone, and keeps them when its list is not on screen", async () => {
    vi.stubGlobal("fetch", subagentFetch());
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Subagent: Explore · Map the backend" }));
    await settle();
    const field = screen.getByRole("textbox", { name: /message/i });
    expect(field.getAttribute("placeholder")).toBe("Message this subagent…");
    const typed = FakeWebSocket.instances.flatMap((socket) => socket.sent).length;
    fireEvent.change(field, { target: { value: "and the frontend?" } });
    fireEvent.click(screen.getByRole("button", { name: /^send/i }));
    // No Claude agent list on this screen: nothing is typed, the Reader
    // stays on the subagent, and the words come back with the reason — once
    // the screen has read the same twice (a frame half drawn is no answer).
    await screen.findByText(/Not sent — Claude's agent list did not open this subagent/);
    expect(FakeWebSocket.instances.flatMap((socket) => socket.sent).length).toBe(typed);
    screen.getByRole("navigation", { name: "Subagent" });
    expect((field as HTMLTextAreaElement).value).toBe("and the frontend?");
    expect(within(screen.getByTestId("subagent-transcript")).queryByText("and the frontend?")).toBeNull();
  });

  it("shows a queued follow-up only in the subagent it was sent to and reconciles its record", async () => {
    const token = "00000000000000a1";
    const conversations = { ...SUBAGENTS };
    const send = vi.spyOn(subagentInput, "sendToSubagent").mockResolvedValue({ ok: true, backToMain: true });
    vi.stubGlobal("fetch", subagentFetch(conversations));
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Subagent: Explore · Map the backend" }));
    await settle();

    const followUp = "Run the tests too.";
    fireEvent.change(screen.getByRole("textbox", { name: /message/i }), { target: { value: followUp } });
    fireEvent.click(screen.getByRole("button", { name: /^send/i }));
    const sub = () => within(screen.getByTestId("subagent-transcript"));
    expect((await sub().findByRole("group", { name: "Your prompt" })).textContent).toContain(followUp);
    expect(send).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ token }), expect.anything());

    fireEvent.click(screen.getByRole("button", { name: "Next subagent" }));
    await settle();
    expect(sub().queryByText(followUp)).toBeNull();
    const initial = SUBAGENTS[token] as { entries: TranscriptEntry[] };
    conversations[token] = {
      ...initial, version: "a1:2", available: true, truncated: false,
      entries: [
        ...initial.entries,
        { kind: "prompt", text: followUp, at: "2026-09-24T10:01:01Z" },
        { kind: "answer", text: "The tests passed.", at: "2026-09-24T10:01:02Z" },
      ],
    };
    fireEvent.click(screen.getByRole("button", { name: "Previous subagent" }));
    await settle();
    expect(sub().getAllByText(followUp)).toHaveLength(1);
    expect(sub().getByText(followUp).compareDocumentPosition(sub().getByText("The tests passed.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens the subagent Claude's terminal is viewing when the chat is chosen", async () => {
    localStorage.setItem(storageKey("mobile.view.claude-code"), "terminal");
    vi.stubGlobal("fetch", subagentFetch());
    render(<Terminal tab={TAB} back={() => {}} />);
    await settle();
    // Viewed in Claude's own agent list, its row printing a summary.
    terminalState.lines = [
      `${"─".repeat(30)} Find the tests ─`,
      "❯ Message @general-purpose…",
      "─".repeat(40),
      "  ◯ main",
      "  ◯ Explore  Map the backend     3s · ↓ 1k tokens",
      "  ● general-purpose  Reading the test folder     3s · ↓ 1k tokens",
    ];
    fireEvent.click(screen.getByTitle("Output view"));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Chat" }));
    await settle();
    await settle();
    const bar = screen.getByRole("navigation", { name: "Subagent" });
    within(bar).getByText("Find the tests");
    within(screen.getByTestId("subagent-transcript")).getByText("Tests live beside the code.");
  });

  it("goes back to the session when a prompt is sent from a subagent's conversation on another CLI", async () => {
    vi.stubGlobal("fetch", subagentFetch());
    render(<Terminal tab={{ ...TAB, label: "Codex", agent_label: "Codex" }} back={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Subagent: Explore · Map the backend" }));
    await settle();
    screen.getByTestId("subagent-transcript");
    const field = screen.getByRole("textbox", { name: /message/i });
    fireEvent.change(field, { target: { value: "and the frontend?" } });
    fireEvent.click(screen.getByRole("button", { name: /^send/i }));
    await settle();
    expect(screen.queryByRole("navigation", { name: "Subagent" })).toBeNull();
    within(screen.getByTestId("session-transcript")).getByText("and the frontend?");
  });
});

describe("a tab card's subagent pill opens a subagent directly", () => {
  beforeEach(() => {
    terminalState.lines = [];
    terminalState.alternate = false;
    FakeWebSocket.instances = [];
    localStorage.clear();
    vi.stubGlobal("WebSocket", FakeWebSocket);
    Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists the session's subagents newest first and hands back the one picked", async () => {
    const main = { ...MAIN, entries: MAIN.entries.map((entry) => (entry.subagent === "00000000000000b2" ? { ...entry, running: true } : entry)) };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(200, { transcript: main }))));
    const onOpen = vi.fn();
    render(<SubagentsSheet tab={{ ...TAB, agent_status: "working", agent_subagents: 1 }} onClose={() => {}} onOpen={onOpen} />);
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Subagents of Claude" });
    // Only the openable ones, newest first; the one at work says so.
    const rows = within(dialog).getAllByRole("button").filter((button) => button.getAttribute("aria-label")?.includes(" · "));
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["general-purpose · Find the tests", "Explore · Map the backend"]);
    expect(rows[0].textContent).toContain("at work");
    expect(rows[1].textContent).not.toContain("at work");
    within(within(dialog).getByRole("region", { name: "Running (1)" })).getByRole("button", { name: "general-purpose · Find the tests" });
    within(within(dialog).getByRole("region", { name: "Finished (1)" })).getByRole("button", { name: "Explore · Map the backend" });
    fireEvent.click(rows[1]);
    expect(onOpen).toHaveBeenCalledTimes(1);
    const step = onOpen.mock.calls[0][0];
    expect(step).toMatchObject({ token: "00000000000000a1", task: "Map the backend", role: "Explore", scrollTop: -1, at: "2026-09-24T10:00:02Z" });
    expect(siblingPosition(step)).toEqual({ index: 0, count: 2 });
  });

  it("marks a helper waiting on the user's decision with the decision mark, and no other row", async () => {
    const HELPER = "00000000000000d4";
    const main = { ...MAIN, entries: [...MAIN.entries.map((entry) => ({ ...entry, running: false })), { kind: "agent", text: "write the tests", role: "codex · gpt-sol", subagent: HELPER, at: "2026-09-24T10:00:05Z", running: true, background: true, helper: true, decision: true }, { kind: "agent", text: "check the docs", role: "gemini", subagent: "00000000000000d5", at: "2026-09-24T10:00:06Z", running: true, background: true, helper: true }] };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse(200, { transcript: main }))));
    render(<SubagentsSheet tab={{ ...TAB, agent_subagents: 2 }} onClose={() => {}} onOpen={() => {}} />);
    await settle();
    const dialog = screen.getByRole("dialog", { name: "Subagents of Claude" });
    const waiting = within(dialog).getByRole("button", { name: /write the tests/ });
    expect(waiting.textContent).toContain("This helper waits for your answer");
    const other = within(dialog).getByRole("button", { name: /check the docs/ });
    expect(other.textContent).toContain("at work");
    expect(other.textContent).not.toContain("waits for your answer");
    expect(subagentsIn(main.entries as TranscriptEntry[]).find((ref) => ref.token === HELPER)).toMatchObject({ helper: true, decision: true });
    expect(subagentsIn(main.entries as TranscriptEntry[]).find((ref) => ref.token === "00000000000000d5")?.decision).toBeUndefined();
  });

  it("opens the session in Focus on that subagent, and back lands on the main chat", async () => {
    // The reader's own choice is Terminal; the pick still reads in Focus and
    // leaves that choice alone.
    localStorage.setItem(storageKey("mobile.view.claude-code"), "terminal");
    vi.stubGlobal("fetch", subagentFetch());
    const step = openSubagent([], { token: "00000000000000b2", task: "Find the tests", role: "general-purpose" }, MAIN.entries as TranscriptEntry[], -1)[0];
    render(<Terminal tab={TAB} back={() => {}} subagent={step} />);
    await settle();
    within(screen.getByTestId("subagent-transcript")).getByText("Tests live beside the code.");
    const bar = screen.getByRole("navigation", { name: "Subagent" });
    within(bar).getByText("2 of 2");
    fireEvent.click(within(bar).getByRole("button", { name: "Back to the main conversation" }));
    await settle();
    screen.getByTestId("session-transcript");
    expect(localStorage.getItem(storageKey("mobile.view.claude-code"))).toBe("terminal");
  });
});
