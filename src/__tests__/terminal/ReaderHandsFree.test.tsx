import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

type Handler = (event: { payload: unknown }) => void;
const handlers = new Map<string, Set<Handler>>();
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (event: string, handler: Handler) => {
    const set = handlers.get(event) ?? new Set<Handler>();
    set.add(handler);
    handlers.set(event, set);
    return Promise.resolve(() => set.delete(handler));
  },
  emit: vi.fn(() => Promise.resolve()),
}));
const sendSteeringPrompt = vi.fn();
vi.mock("../../lib/shortcuts/steeringAgent", () => ({
  sendSteeringPrompt: (...args: unknown[]) => sendSteeringPrompt(...args),
  clearAgentTab: () => Promise.resolve(true),
}));
vi.mock("../../lib/terminal/terminalInput", async () => (await import("../helpers/terminalInputMock")).withAppInput({ writePtyInput: () => Promise.resolve() }));
vi.mock("../../lib/installCommand", () => ({ runInstallInTab: vi.fn() }));
// No Web Audio in jsdom; the chime is only counted.
const chime = vi.fn();
vi.mock("../../lib/voice/chime", () => ({ playChime: () => chime() }));

import { TerminalReaderView } from "../../components/terminal/TerminalReaderView";
import { useAgentReaderStore } from "../../stores/agents/agentReader";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { useSettingsStore } from "../../stores/settings";
import { noteAgentTurn } from "../../stores/activity";
import { setReaderDraft } from "../../lib/agents/readerDrafts";
import { rememberSpokenLang, type VoiceStatus } from "../../lib/voice/desktopVoice";
import type { Settings } from "../../types";

/** A Chat send hands over the words it gives back if they never land (`submitLanding`). */
const SENT_WITH_LOST = expect.objectContaining({ onLost: expect.any(Function) });

const tab: TabEntry = { key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", sessionId: "launch-1", launchedAt: 1000 };
const PROMPT = { kind: "prompt", text: "fix the parser", at: "2026-09-30T08:00:00Z" };

function emit(event: string, payload: unknown) {
  act(() => {
    for (const handler of handlers.get(event) ?? []) handler({ payload });
  });
}

const spoken = () => invoke.mock.calls.filter(([command]) => command === "voice_speak");
const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

const status: VoiceStatus = {
  cpu: true,
  models: [{ id: "small", kind: "whisper", installed: true, sizeBytes: 190_000_000 }],
  defaultModel: "small",
  natural: { offered: false, voices: [] },
  gpuBuilt: false,
  gpuCrashed: false,
  device: null,
  listen: null,
  speak: null,
  session: null,
};

describe("hands-free and read-aloud in the Chat", () => {
  let host: HTMLElement;
  let entries: unknown[];
  beforeEach(() => {
    localStorage.clear();
    handlers.clear();
    chime.mockReset();
    entries = [PROMPT];
    invoke.mockReset();
    sendSteeringPrompt.mockReset();
    sendSteeringPrompt.mockResolvedValue(undefined);
    invoke.mockImplementation((command: string) => {
      if (command === "agent_tab_transcript") return Promise.resolve({ available: true, version: `v${entries.length}`, entries });
      if (command === "voice_status") return Promise.resolve(status);
      if (command === "voice_listen_start") return Promise.resolve(11);
      return Promise.resolve(null);
    });
    useTabsStore.setState((state) => ({ ...state, tabsByScope: { p: [tab] } }));
    useAgentReaderStore.setState({ byAgent: {} });
    setReaderDraft("p", "agent-1", "");
    host = document.createElement("div");
    document.body.appendChild(host);
  });
  afterEach(() => host.remove());

  async function open(settings: Partial<Settings>) {
    useSettingsStore.setState({ settings: { experimental_explicit: true, ...settings } as Settings, loaded: true });
    render(<TerminalReaderView host={host} ptyId="p:agent-1" scope="p" tabKey="agent-1" cwd="/p" visible focused />);
    await screen.findByText("fix the parser");
    return screen.getByRole("textbox") as HTMLTextAreaElement;
  }

  async function startHandsFree() {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dictate" }));
    });
    expect(invoke).toHaveBeenCalledWith("voice_listen_start", expect.objectContaining({ mode: "handsFree", pauseMs: 1500 }));
    emit("voice:state", { session: 11, state: "listening" });
  }

  it("offers the Hands-free chip only behind its experimental flag", async () => {
    await open({});
    expect(screen.getByRole("button", { name: /Read aloud/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Hands-free/ })).toBeNull();
  });

  it("sends after the chime and the cancel window, then keeps the mic open behind the Tabby gate", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:vad", { session: 11, segment: 1, state: "start" });
    emit("voice:final", { session: 11, segment: 1, text: "fix the login" });
    expect(box.value).toBe("fix the login");
    await wait(20);
    expect(chime).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Sending/ })).toBeTruthy();
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    await wait(1600);
    expect(sendSteeringPrompt).toHaveBeenCalledWith(expect.objectContaining({ key: "agent-1" }), "fix the login", SENT_WITH_LOST);
    // The gate's chime and cue; the mic is neither paused nor stopped.
    expect(chime).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/Sent — say Tabby for your next prompt/)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalledWith("voice_listen_pause", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("voice_listen_stop", expect.anything());
  }, 15_000);

  it("an unfinished phrase cancels the send window and disarms subsequent finals", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:final", { session: 11, segment: 1, text: "check the parser" });
    await wait(20);
    expect(screen.getByRole("button", { name: /Sending/ })).toBeTruthy();
    emit("voice:partial", { session: 11, segment: 2, text: "go on with tests" });
    emit("voice:final", { session: 11, segment: 2, text: "", outcome: "failed" });
    emit("voice:final", { session: 11, segment: 3, text: "next" });
    expect(screen.queryByRole("button", { name: /Sending/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restore words" }));
    await wait(1600);
    expect(box.value).toContain("go on with tests");
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
  }, 15_000);

  it("writes the words into the draft as they are heard, but keeps a stop word out of it", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:vad", { session: 11, segment: 1, state: "start" });
    emit("voice:partial", { session: 11, segment: 1, text: "fix the" });
    expect(box.value).toBe("fix the");
    emit("voice:final", { session: 11, segment: 1, text: "fix the login" });
    expect(box.value).toBe("fix the login");
    await wait(20);
    expect(screen.getByRole("button", { name: /Sending/ })).toBeTruthy();
    // "stop" in the window: never in the draft, not even while it is heard.
    emit("voice:vad", { session: 11, segment: 2, state: "start" });
    emit("voice:partial", { session: 11, segment: 2, text: "stop" });
    expect(box.value).toBe("fix the login");
    emit("voice:final", { session: 11, segment: 2, text: "Stop." });
    expect(box.value).toBe("fix the login");
    await wait(1700);
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
  }, 15_000);

  it("a filtered segment leaves an existing draft unsent", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    fireEvent.change(box, { target: { value: "manual draft" } });
    await startHandsFree();
    emit("voice:vad", { session: 11, segment: 1, state: "start" });
    emit("voice:final", { session: 11, segment: 1, text: "", outcome: "filtered" });
    await wait(20);
    expect(box.value).toBe("manual draft");
    expect(chime).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Sending/ })).toBeNull();
  });

  it("does not open the send window on words that are still being said", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:vad", { session: 11, segment: 1, state: "start" });
    emit("voice:partial", { session: 11, segment: 1, text: "fix the login" });
    emit("voice:vad", { session: 11, segment: 1, state: "end" });
    // The segment dropped as noise: it settled with nothing, on a draft that holds only live words.
    emit("voice:final", { session: 11, segment: 1, text: "" });
    expect(box.value).toBe("");
    await wait(20);
    expect(chime).not.toHaveBeenCalled();
  });

  it("switches the speech model in place without parking the mic for a turn", async () => {
    invoke.mockImplementation((command: string) => {
      if (command === "agent_tab_transcript") return Promise.resolve({ available: true, version: `v${entries.length}`, entries });
      if (command === "voice_status") {
        return Promise.resolve({ ...status, models: [...status.models, { id: "base", kind: "whisper", installed: true, sizeBytes: 60_000_000 }] });
      }
      if (command === "voice_listen_start") return Promise.resolve(11);
      return Promise.resolve(null);
    });
    await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Speech model" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByText(/^Base · 60 MB.*installed/));
    });
    expect(invoke).toHaveBeenLastCalledWith("voice_listen_start", expect.objectContaining({ model: "base", mode: "handsFree" }));
    expect(invoke).not.toHaveBeenCalledWith("voice_listen_pause", expect.anything());
    expect(screen.queryByText(/Waiting for the agent/)).toBeNull();
  });

  it("drops talk without the start word until the turn it sent is over", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:final", { session: 11, segment: 1, text: "fix the login" });
    await wait(1700);
    expect(sendSteeringPrompt).toHaveBeenCalledTimes(1);
    noteAgentTurn("p:agent-1", "working");
    // An answer mid-turn, the agent still running tools: the gate stays on.
    entries = [PROMPT, { kind: "answer", text: "Looking.", at: "2026-09-30T08:01:00Z" }];
    await wait(2600);
    emit("voice:vad", { session: 11, segment: 2, state: "start" });
    emit("voice:partial", { session: 11, segment: 2, text: "what a mess" });
    expect(box.value).toBe("");
    emit("voice:final", { session: 11, segment: 2, text: "what a mess" });
    expect(box.value).toBe("");
    noteAgentTurn("p:agent-1", "done");
    await wait(1500);
    // The turn is over: the gate is off and words go in the draft again.
    expect(screen.queryByText(/say Tabby for your next prompt/)).toBeNull();
    emit("voice:vad", { session: 11, segment: 3, state: "start" });
    emit("voice:final", { session: 11, segment: 3, text: "now the tests" });
    expect(box.value).toBe("now the tests");
    expect(invoke).not.toHaveBeenCalledWith("voice_listen_pause", expect.anything());
  }, 15_000);

  it("judges an utterance begun behind the gate as gated, though the turn ends while it is said", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:final", { session: 11, segment: 1, text: "fix the login" });
    await wait(1700);
    expect(sendSteeringPrompt).toHaveBeenCalledTimes(1);
    noteAgentTurn("p:agent-1", "working");
    entries = [PROMPT, { kind: "answer", text: "Done.", at: "2026-09-30T08:01:00Z" }];
    await wait(2600);
    emit("voice:vad", { session: 11, segment: 2, state: "start" });
    emit("voice:partial", { session: 11, segment: 2, text: "Tabby, now" });
    noteAgentTurn("p:agent-1", "done");
    await wait(1500);
    emit("voice:final", { session: 11, segment: 2, text: "Tabby, now the tests" });
    expect(box.value).toBe("now the tests");
    // Settled: the gate is off, and the next words are plain dictation.
    expect(screen.queryByText(/say Tabby for your next prompt/)).toBeNull();
  }, 15_000);

  it("keeps the draft unsent on a spoken stop in the window, however late it settles", async () => {
    const box = await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:vad", { session: 11, segment: 1, state: "start" });
    emit("voice:final", { session: 11, segment: 1, text: "deploy it" });
    await wait(20);
    emit("voice:vad", { session: 11, segment: 2, state: "start" });
    await wait(2000);
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    emit("voice:final", { session: 11, segment: 2, text: "Stop!" });
    await wait(1700);
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
    expect(box.value).toBe("deploy it");
  }, 15_000);

  it("cancels the window with a click on its line", async () => {
    await open({ voice_hands_free: true, voice_hands_free_on: true });
    await startHandsFree();
    emit("voice:final", { session: 11, segment: 1, text: "deploy it" });
    await wait(20);
    fireEvent.click(screen.getByRole("button", { name: /Sending/ }));
    await wait(1700);
    expect(sendSteeringPrompt).not.toHaveBeenCalled();
  }, 15_000);

  it("reads the new answer once the turn ends, and the stop key stops the voice", async () => {
    const box = await open({ voice_read_aloud: true });
    noteAgentTurn("p:agent-1", "working");
    await wait(500);
    entries = [PROMPT, { kind: "answer", text: "Fixed it.\n```ts\nx()\n```\nDone.", at: "2026-09-30T08:01:00Z" }];
    noteAgentTurn("p:agent-1", "done");
    await wait(2600);
    const speak = spoken().slice(-1)[0];
    expect(speak?.[1]).toEqual(expect.objectContaining({ chunks: ["Fixed it. code block. Done."], replace: false }));
    emit("voice:speaking", { readId: (speak?.[1] as { id: string }).id, state: "started" });
    fireEvent.keyDown(box, { key: "Q", code: "KeyQ", ctrlKey: true, shiftKey: true });
    expect(invoke).toHaveBeenCalledWith("voice_speak_stop");
  }, 15_000);

  it("says the working row once a turn, not after tool calls or an answered approval", async () => {
    await open({ voice_read_aloud: true });
    noteAgentTurn("p:agent-1", "done");
    await wait(500);
    noteAgentTurn("p:agent-1", "working");
    await wait(500);
    noteAgentTurn("p:agent-1", "working");
    noteAgentTurn("p:agent-1", "decision");
    await wait(500);
    noteAgentTurn("p:agent-1", "working");
    await wait(500);
    expect(spoken().map(([, args]) => (args as { chunks: string[] }).chunks)).toEqual([["Agent is working."]]);
  }, 15_000);

  it("reads in the tab's last locked language under detect, else the app's", async () => {
    await open({ voice_read_aloud: true, voice_lang: "detect" });
    noteAgentTurn("p:agent-1", "done");
    await wait(500);
    noteAgentTurn("p:agent-1", "working");
    await wait(500);
    expect(spoken().slice(-1)[0]?.[1]).toEqual(expect.objectContaining({ lang: "en" }));
    rememberSpokenLang("agent-1", "de");
    noteAgentTurn("p:agent-1", "done");
    await wait(500);
    noteAgentTurn("p:agent-1", "working");
    await wait(500);
    expect(spoken().slice(-1)[0]?.[1]).toEqual(expect.objectContaining({ lang: "de" }));
  }, 15_000);

  it("says nothing of a turn already running when it opens", async () => {
    noteAgentTurn("p:agent-1", "done");
    noteAgentTurn("p:agent-1", "working");
    await open({ voice_read_aloud: true });
    await wait(600);
    expect(spoken()).toEqual([]);
  }, 15_000);

  it("reads only the last message of a turn that wrote more than three", async () => {
    await open({ voice_read_aloud: true });
    noteAgentTurn("p:agent-1", "working");
    await wait(500);
    entries = [PROMPT, ...[1, 2, 3, 4, 5].map((n) => ({ kind: "answer", text: `Step ${n}.`, at: `2026-09-30T08:0${n}:00Z` }))];
    noteAgentTurn("p:agent-1", "done");
    await wait(2600);
    expect(spoken().slice(-1)[0]?.[1]).toEqual(expect.objectContaining({ chunks: ["Step 5."] }));
    expect(spoken().filter(([, args]) => (args as { chunks: string[] }).chunks[0].startsWith("Step"))).toHaveLength(1);
  }, 15_000);
});
