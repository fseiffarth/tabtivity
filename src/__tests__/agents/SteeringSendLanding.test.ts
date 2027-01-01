/**
 * A chat prompt into an idle Claude that a dialog took instead: the user's
 * "yes do it" went out as `/auto-mode-setup` finished in the background
 * (2026-12-11), never reached the box, and the Chat said "Sending…" for good
 * with the words gone from its box (`submitLanding.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../lib/terminal/terminalInput", async () => (await import("../helpers/terminalInputMock")).withAppInput({
  writePtyInput: vi.fn(() => Promise.resolve()),
}));
vi.mock("../../stores/activity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/activity")>()),
  agentDeliveryTurn: vi.fn(),
}));

import { writePtyInput } from "../../lib/terminal/terminalInput";
import { agentDeliveryTurn } from "../../stores/activity";
import { LANDING_CHECK_MS, LANDING_TRIES, promptInBox, screenInput, type LiveScreen } from "../../lib/agents/submitLanding";
import {
  AgentDialogOpenError,
  _clearScheduledAgentInputsForTest,
  registerScheduledAgentInput,
  scheduledAgentInput,
} from "../../lib/agents/scheduledAgentInput";
import { sentPromptsFor } from "../../lib/agents/sentPrompts";
import { sendSteeringPrompt } from "../../lib/shortcuts/steeringAgent";
import type { TabEntry } from "../../stores/tabs";

const writeMock = vi.mocked(writePtyInput);
const turnMock = vi.mocked(agentDeliveryTurn);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const enters = () => writeMock.mock.calls.filter(([, bytes]) => decode(bytes) === "\r").length;
const tab = { key: "t1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", scheduleTargetId: "target" } as TabEntry;

const RULE = "─".repeat(80);
const idle = (box = "") => ["● Done.", "", RULE, `❯ ${box}`, RULE, "  ⏵⏵ auto mode on (shift+tab to cycle)"];
const working = () => ["❯ yes do it", "", "✶ Cascading… (3s · ↓ 20 tokens)", RULE, "❯ ", RULE, "  ⏵⏵ auto mode on (shift+tab to cycle)"];
const form = () => [
  "✻ Sautéed for 2m 34s · done 15:18",
  RULE,
  " Teach auto mode about your environment?",
  "",
  " Claude Code reads this project, your recent Claude sessions, and optionally your shell history and other repositories.",
  "",
  " ❯ How you use Claude here     Mixed",
  "   Also scan shell history     on",
  "",
  "   Continue",
  "",
  " ↑/↓ to navigate · Space to toggle · Esc to cancel",
];

function screenOf(rows: string[]): LiveScreen {
  return {
    buffer: { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) },
    rows: rows.length,
    cols: 100,
    agentLabel: "Claude",
  };
}

let rows: string[] = idle();

function register() {
  registerScheduledAgentInput("target", {
    ptyId: "p:t1",
    ready: () => true,
    bracketedPaste: () => false,
    agent: "claude",
    recordAuthorizedInput: vi.fn(),
    liveScreen: () => screenOf(rows),
  });
}

async function send(text: string, onLost = vi.fn()) {
  const sent = sendSteeringPrompt(tab, text, { onLost });
  await vi.advanceTimersByTimeAsync(400);
  await sent;
  return onLost;
}

beforeEach(() => {
  vi.useFakeTimers();
  _clearScheduledAgentInputsForTest();
  writeMock.mockReset();
  writeMock.mockResolvedValue(undefined);
  rows = idle();
  // A turn this lifecycle saw before: the hooks report turns here.
  turnMock.mockReturnValue({ state: "done", at: 1, startedAt: 1 } as ReturnType<typeof agentDeliveryTurn>);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reading the screen around a send", () => {
  it("tells the input box, a working agent and a dialog apart", () => {
    expect(screenInput(screenOf(idle()))).toBe("box");
    expect(screenInput(screenOf(working()))).toBe("working");
    expect(screenInput(screenOf(form()))).toBe("blocked");
  });

  it("finds typed words in the box, not in the conversation above it", () => {
    expect(promptInBox(screenOf(idle("yes do it")), "yes do it")).toBe(true);
    expect(promptInBox(screenOf(idle()), "yes do it")).toBe(false);
    expect(promptInBox(screenOf(working()), "yes do it")).toBe(false);
  });
});

describe("a chat prompt into an idle Claude", () => {
  it("is refused, nothing typed, while a dialog is up", async () => {
    register();
    rows = form();
    await expect(sendSteeringPrompt(tab, "yes do it")).rejects.toBeInstanceOf(AgentDialogOpenError);
    expect(writeMock).not.toHaveBeenCalled();
    // A scheduled delivery waits instead of being claimed.
    expect(scheduledAgentInput("target")!.ready()).toBe(false);
  });

  it("comes back when a dialog took its keys and no turn began", async () => {
    register();
    const onLost = await send("yes do it");
    expect(sentPromptsFor("target").map((item) => item.text)).toEqual(["yes do it"]);
    rows = form();
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS + 50);
    expect(onLost).toHaveBeenCalledWith("dialog");
    // No Sending… bubble left behind.
    expect(sentPromptsFor("target")).toEqual([]);
    expect(enters()).toBe(1);
  });

  it("comes back when the box is back without it", async () => {
    register();
    const onLost = await send("yes do it");
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS + 50);
    expect(onLost).toHaveBeenCalledWith("dropped");
  });

  it("gets Enter again while the words sit in the box", async () => {
    register();
    const onLost = await send("yes do it");
    rows = idle("yes do it");
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS + 50);
    expect(enters()).toBe(2);
    rows = working();
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS * LANDING_TRIES);
    expect(enters()).toBe(2);
    expect(onLost).not.toHaveBeenCalled();
  });

  it("is left alone once a turn began", async () => {
    register();
    const since = Date.now();
    const onLost = await send("yes do it");
    turnMock.mockReturnValue({ state: "working", at: since + 1, startedAt: since + 1 } as ReturnType<typeof agentDeliveryTurn>);
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS * LANDING_TRIES + 100);
    expect(onLost).not.toHaveBeenCalled();
    expect(enters()).toBe(1);
  });

  it("is not judged on a pane whose hooks never reported a turn", async () => {
    register();
    turnMock.mockReturnValue(undefined as unknown as ReturnType<typeof agentDeliveryTurn>);
    const onLost = await send("yes do it");
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS * LANDING_TRIES + 100);
    expect(onLost).not.toHaveBeenCalled();
  });
});

/** Claude Code 2.1.352 in a Windows pane, 2026-12-30: it read the words and
 * the Enter in one go, took the Enter as a line break and kept both. */
const STUCK = `K2Z ${"padding words here ".repeat(12)} K2Z`;
const stuck = (over: string[] = []) => [
  ...over,
  RULE,
  `❯ ${STUCK.slice(0, 97)}`,
  ...(STUCK.slice(97).match(/.{1,97}/gu) ?? []).map((row) => `  ${row}`),
  "   ",
  RULE,
  "  ⏵⏵ auto mode on (shift+tab to cycle)",
];

describe("an Enter Claude took as a line break", () => {
  it("goes again while the agent works, and nothing is called lost", async () => {
    register();
    rows = working();
    const onLost = await send(STUCK);
    expect(enters()).toBe(1);
    rows = stuck(["✶ Cascading… (3s · ↓ 20 tokens)"]);
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS + 50);
    expect(enters()).toBe(2);
    rows = working();
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS * LANDING_TRIES);
    expect(enters()).toBe(2);
    expect(onLost).not.toHaveBeenCalled();
  });

  it("goes again on a pane whose hooks never reported a turn", async () => {
    register();
    turnMock.mockReturnValue(undefined as unknown as ReturnType<typeof agentDeliveryTurn>);
    await send(STUCK);
    rows = stuck();
    await vi.advanceTimersByTimeAsync(LANDING_CHECK_MS + 50);
    expect(enters()).toBe(2);
  });
});
