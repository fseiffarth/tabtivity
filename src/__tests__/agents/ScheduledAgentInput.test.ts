import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/terminal/terminalInput", async () => (await import("../helpers/terminalInputMock")).withAppInput({
  writePtyInput: vi.fn(() => Promise.resolve()),
}));

import { leavePtyCopyMode, writePtyInput } from "../../lib/terminal/terminalInput";
import { agentEnterKey, agentInputWrites, openCodeBoxReset } from "../../../shared/agentComposer";
import {
  SessionPickerOpenError,
  _clearScheduledAgentInputsForTest,
  holdSessionPicker,
  pressScheduledAgentSubmit,
  registerScheduledAgentInput,
  scheduledAgentInput,
  submitScheduledAgentMessage,
} from "../../lib/agents/scheduledAgentInput";

const writeMock = vi.mocked(writePtyInput);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);

beforeEach(() => {
  _clearScheduledAgentInputsForTest();
  writeMock.mockReset();
  writeMock.mockResolvedValue(undefined);
});

describe("scheduled agent input", () => {
  it("takes the pane out of tmux's copy mode before typing into it", async () => {
    // A mouse wheel over the terminal left the pane in copy mode: a chat's
    // send went to copy mode and never reached OpenCode, and the pane stayed
    // frozen (2026-12-06). The app's own sends leave the mode first.
    const order: string[] = [];
    vi.mocked(leavePtyCopyMode).mockImplementation(async (id) => { order.push(`leave ${id}`); });
    writeMock.mockImplementation(async (id) => { order.push(`write ${id}`); });
    registerScheduledAgentInput("target", { ptyId: "project:agent", ready: () => true, bracketedPaste: () => false, recordAuthorizedInput: vi.fn() });

    await submitScheduledAgentMessage("target", "hello");
    expect(order[0]).toBe("leave project:agent");
    expect(order.slice(1).every((step) => step === "write project:agent")).toBe(true);

    order.length = 0;
    await expect(pressScheduledAgentSubmit("target")).resolves.toBe(true);
    expect(order).toEqual(["leave project:agent", "write project:agent"]);
  });

  it("submits with the pane's own Enter, and presses it again", async () => {
    registerScheduledAgentInput("target", { ptyId: "p:a", ready: () => true, bracketedPaste: () => false, agent: "claude", enterKey: agentEnterKey("claude", true), recordAuthorizedInput: vi.fn() });
    await submitScheduledAgentMessage("target", "hello");
    await pressScheduledAgentSubmit("target");
    expect(writeMock.mock.calls.map(([, bytes]) => decode(bytes))).toEqual(["\u0001\u000b", "hello", "\u001b[13u", "\u001b[13u"]);
  });

  it("ends Codex's paste burst before the submit keys on a Windows console", async () => {
    registerScheduledAgentInput("target", { ptyId: "p:a", ready: () => true, bracketedPaste: () => true, agent: "codex", enterKey: "\r", codexConsole: true, recordAuthorizedInput: vi.fn() });
    await submitScheduledAgentMessage("target", "one\ntwo");
    await submitScheduledAgentMessage("target", "queued", { whileBusy: true });
    await pressScheduledAgentSubmit("target");
    expect(writeMock.mock.calls.map(([, bytes]) => decode(bytes))).toEqual([
      "\u0001\u000b", "\u001b[200~one\u001b\rtwo\u001b[201~", "\u001b[F\r",
      "\u0001\u000b", "\u001b[200~queued\u001b[201~", "\u001b[F\t", "\r",
      "\u001b[F\r",
    ]);
  });

  it("takes the key code for Claude straight on a Windows console only", () => {
    expect(agentEnterKey("claude", true)).toBe("\u001b[13u");
    expect(agentEnterKey("claude", false)).toBe("\r");
    expect(agentEnterKey("codex", true)).toBe("\r");
    expect(agentEnterKey(undefined, true)).toBe("\r");
  });

  it("ends a Claude prompt whose last character would keep the Enter with a space", () => {
    const tail = (text: string, agent = "claude") => agentInputWrites(text, false, agent).slice(-2);
    expect(tail("look in C:\\foo\\")).toEqual([" ", "\r"]);
    expect(tail("smile :sm")).toEqual([" ", "\r"]);
    expect(tail("look at @notes.md")).toEqual(["look at @notes.md", "\r"]);
    expect(tail("smile :sm", "codex")).toEqual(["smile :sm", "\r"]);
  });

  it("replaces the composer, pastes safely, and submits in separate writes", async () => {
    const record = vi.fn();
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => true,
      bracketedPaste: () => true,
      recordAuthorizedInput: record,
    });

    await expect(submitScheduledAgentMessage("target", "first\nsecond")).resolves.toBe("project:agent");

    expect(record).toHaveBeenCalledOnce();
    expect(writeMock.mock.calls.map(([id, bytes]) => [id, decode(bytes)])).toEqual([
      ["project:agent", "\u0001\u000b"],
      ["project:agent", "\u001b[200~first\nsecond\u001b[201~"],
      ["project:agent", "\r"],
    ]);
  });

  it("holds a long prompt's Enter back until Claude has drawn the last piece", async () => {
    // At the 24 ms write gap a two-piece prompt's Enter reached Claude Code
    // 2.1.317 in the same read as the last piece: the words stayed in the
    // composer and the chat said "Sending…" for good.
    vi.useFakeTimers();
    try {
      registerScheduledAgentInput("target", {
        ptyId: "project:agent",
        ready: () => true,
        bracketedPaste: () => false,
        agent: "claude",
        recordAuthorizedInput: vi.fn(),
      });
      const sent = submitScheduledAgentMessage("target", "word ".repeat(80));
      await vi.advanceTimersByTimeAsync(100);
      const typed = writeMock.mock.calls.map(([, bytes]) => decode(bytes));
      expect(typed).toHaveLength(3);
      expect(typed).not.toContain("\r");
      await vi.advanceTimersByTimeAsync(200);
      await sent;
      expect(decode(writeMock.mock.calls[writeMock.mock.calls.length - 1][1])).toBe("\r");
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes a dialog the CLI has up over its composer before typing", async () => {
    // OpenCode's dialogs take typed words instead of the agent: a "yes" from
    // the Reader landed in a model picker left up, and its Ctrl+A opened
    // "Connect a provider". The pane's own keys close it first, once.
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => true,
      bracketedPaste: () => true,
      agent: "opencode",
      recordAuthorizedInput: vi.fn(),
      dialogCloseKeys: () => ["\u001b"],
    });

    await submitScheduledAgentMessage("target", "yes", { preface: ["/compact"], settle: () => Promise.resolve() });

    // OpenCode's whole box is emptied, the preface's too (`openCodeBoxReset`).
    expect(writeMock.mock.calls.map(([, bytes]) => decode(bytes))).toEqual([
      "\u001b", openCodeBoxReset(), "\u001b[200~/compact\u001b[201~", "\r",
      openCodeBoxReset(), "\u001b[200~yes\u001b[201~", "\r",
    ]);
  });

  it("submits each prefix command on its own, in order, before the message", async () => {
    const record = vi.fn();
    const noteInput = vi.fn();
    const settle = vi.fn(() => Promise.resolve());
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => true,
      bracketedPaste: () => true,
      recordAuthorizedInput: record,
      noteInput,
    });

    await submitScheduledAgentMessage("target", "check the build", {
      preface: ["/clear", "/model opus"],
      settle,
    });

    expect(writeMock.mock.calls.map(([, bytes]) => decode(bytes))).toEqual([
      "\u0001\u000b", "\u001b[200~/clear\u001b[201~", "\r",
      "\u0001\u000b", "\u001b[200~/model opus\u001b[201~", "\r",
      "\u0001\u000b", "\u001b[200~check the build\u001b[201~", "\r",
    ]);
    // Exactly one prompt is counted: a slash command is not a question asked.
    expect(record).toHaveBeenCalledOnce();
    expect(noteInput).toHaveBeenCalledTimes(2);
    // The caller's settle runs between submissions, never after the last one.
    expect(settle).toHaveBeenCalledTimes(2);
  });

  it("types a scheduled prompt into Claude Code rather than pasting it", async () => {
    // A filed or chained prompt reached the model as `<pasted_content>`, quoted
    // as something pasted from elsewhere rather than asked: Claude Code turns
    // every bracketed paste into a `[Pasted text]` block. The phone's composer
    // has refused the markers for this family; delivery from the desktop is the
    // other half of the same rule, prefix commands included — a pasted `/clear`
    // is text in the composer, not the command the schedule asked for.
    const settle = vi.fn(() => Promise.resolve());
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => true,
      bracketedPaste: () => true,
      agent: "claude",
      recordAuthorizedInput: vi.fn(),
      noteInput: vi.fn(),
    });

    await submitScheduledAgentMessage("target", "first\nsecond", { preface: ["/clear"], settle });

    expect(writeMock.mock.calls.map(([, bytes]) => decode(bytes))).toEqual([
      "\u0001\u000b", "/clear", "\r",
      "\u0001\u000b", "first", "\n", "second", "\r",
    ]);
  });

  it("keeps the markers for the families that want them, and where the pane has the mode off", async () => {
    registerScheduledAgentInput("codex", {
      ptyId: "project:codex",
      ready: () => true,
      bracketedPaste: () => true,
      agent: "/usr/local/bin/codex",
      recordAuthorizedInput: vi.fn(),
    });
    registerScheduledAgentInput("plain", {
      ptyId: "project:plain",
      ready: () => true,
      bracketedPaste: () => false,
      agent: "codex",
      recordAuthorizedInput: vi.fn(),
    });

    await submitScheduledAgentMessage("codex", "go");
    await submitScheduledAgentMessage("plain", "go");

    expect(writeMock.mock.calls.map(([id, bytes]) => [id, decode(bytes)])).toEqual([
      ["project:codex", "\u0001\u000b"],
      ["project:codex", "\u001b[200~go\u001b[201~"],
      ["project:codex", "\r"],
      ["project:plain", "\u0001\u000b"],
      ["project:plain", "go"],
      ["project:plain", "\r"],
    ]);
  });

  it("skips a prefix entry that sanitizes away rather than submitting a bare newline", async () => {
    const settle = vi.fn(() => Promise.resolve());
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => true,
      bracketedPaste: () => true,
      recordAuthorizedInput: vi.fn(),
    });

    await submitScheduledAgentMessage("target", "go", { preface: ["   ", "/clear"], settle });

    expect(writeMock.mock.calls.map(([, bytes]) => decode(bytes))).toEqual([
      "\u0001\u000b", "\u001b[200~/clear\u001b[201~", "\r",
      "\u0001\u000b", "\u001b[200~go\u001b[201~", "\r",
    ]);
    expect(settle).toHaveBeenCalledOnce();
  });

  it("does not write until the PTY owner reports ready", async () => {
    const record = vi.fn();
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => false,
      bracketedPaste: () => false,
      recordAuthorizedInput: record,
    });

    await expect(submitScheduledAgentMessage("target", "hello")).rejects.toThrow("not ready");
    expect(record).not.toHaveBeenCalled();
    expect(writeMock).not.toHaveBeenCalled();
  });

  it("surfaces a partial write failure without sending the submit", async () => {
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => true,
      bracketedPaste: () => true,
      recordAuthorizedInput: vi.fn(),
    });
    writeMock
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("write failed"));

    await expect(submitScheduledAgentMessage("target", "hello")).rejects.toThrow("write failed");
    expect(writeMock).toHaveBeenCalledTimes(2);
    expect(writeMock.mock.calls.some(([, bytes]) => decode(bytes) === "\r")).toBe(false);
  });

  it("takes no message while a session picker is up, and again once it is closed", async () => {
    // A prompt sent while the status line's model list was open was typed into
    // the list, not the agent, and lost. The target reads not ready (a
    // scheduler waits instead of claiming), and a direct send is refused.
    registerScheduledAgentInput("target", {
      ptyId: "project:agent",
      ready: () => true,
      started: () => true,
      bracketedPaste: () => true,
      recordAuthorizedInput: vi.fn(),
    });
    const first = holdSessionPicker("target");
    const second = holdSessionPicker("target");

    expect(scheduledAgentInput("target")?.ready()).toBe(false);
    expect(scheduledAgentInput("target")?.started?.()).toBe(false);
    await expect(submitScheduledAgentMessage("target", "hello", { whileBusy: true })).rejects.toBeInstanceOf(SessionPickerOpenError);
    expect(writeMock).not.toHaveBeenCalled();

    // Held by two panes: one letting go does not free it; a release is once.
    first();
    first();
    await expect(submitScheduledAgentMessage("target", "hello")).rejects.toBeInstanceOf(SessionPickerOpenError);
    second();

    expect(scheduledAgentInput("target")?.ready()).toBe(true);
    await expect(submitScheduledAgentMessage("target", "hello")).resolves.toBe("project:agent");
    expect(writeMock).toHaveBeenCalled();
  });

  it("types a chat's Codex prompt with Tab while it may be working, so it can be taken back", async () => {
    registerScheduledAgentInput("codex-target", {
      ptyId: "pty-1",
      ready: () => false,
      started: () => true,
      bracketedPaste: () => true,
      agent: "codex --no-daemon",
      recordAuthorizedInput: vi.fn(),
    });
    await submitScheduledAgentMessage("codex-target", "hello", { whileBusy: true });
    const typed = writeMock.mock.calls.map(([, bytes]) => new TextDecoder().decode(bytes as Uint8Array));
    expect(typed.slice(-2)).toEqual(["\t", "\r"]);
  });

  it("holds Codex's Tab and Enter until the pane shows the paste landed", async () => {
    // A local Windows pane: ConPTY feeds the paste to Codex a key at a time,
    // and keys written behind it were pasted into the words (2026-11-21).
    let release: () => void = () => {};
    const landed = new Promise<void>((resolve) => { release = resolve; });
    const watchTyped = vi.fn(() => () => landed);
    registerScheduledAgentInput("codex-target", {
      ptyId: "pty-1",
      ready: () => true,
      bracketedPaste: () => true,
      agent: "codex",
      recordAuthorizedInput: vi.fn(),
      watchTyped,
    });
    const sent = submitScheduledAgentMessage("codex-target", "a long prompt", { whileBusy: true });
    const typed = () => writeMock.mock.calls.map(([, bytes]) => decode(bytes));
    await vi.waitFor(() => expect(watchTyped).toHaveBeenCalledWith("a long prompt"));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(typed()).toEqual(["\u0001\u000b", "\u001b[200~a long prompt\u001b[201~"]);
    release();
    await sent;
    expect(typed().slice(-2)).toEqual(["\t", "\r"]);
  });
});
