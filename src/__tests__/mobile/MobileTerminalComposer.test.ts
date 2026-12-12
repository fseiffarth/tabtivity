import { describe, expect, it } from "vitest";
import {
  AGENT_LINE_RESET,
  PASTE_END,
  PASTE_START,
  agentInputWrites,
  bracketsAgentMessage,
} from "../../../mobile-web/src/terminal/composer";
import { agentQueueWrites, newConversationCommand, openCodeBoxReset, openCodePictureChips } from "../../../shared/agentComposer";
import { BRAND, LEGACY_NAMES, NAMES } from "../../lib/brand";

describe(`${BRAND.display} Mobile agent composer writes`, () => {
  it("keeps the line reset, the text and the submit in separate writes", () => {
    expect(agentInputWrites("fix the mobile terminal")).toEqual([
      AGENT_LINE_RESET,
      "fix the mobile terminal",
      "\r",
    ]);
  });

  it("sends an embedded newline as Ctrl-J so a multi-line draft stays one message", () => {
    expect(agentInputWrites("first line\nsecond line")).toEqual([
      AGENT_LINE_RESET,
      "first line",
      "\n",
      "second line",
      "\r",
    ]);
    // Only the final write may be a carriage return: a `\r` between the lines
    // would submit the draft one line at a time.
    expect(agentInputWrites("a\nb\nc").filter((write) => write === "\r")).toHaveLength(1);
  });

  it("normalizes CRLF, keeps a deliberate blank line, and drops trailing ones", () => {
    expect(agentInputWrites("a\r\n\r\nb")).toEqual([AGENT_LINE_RESET, "a", "\n", "\n", "b", "\r"]);
    expect(agentInputWrites("only line\n\n  ")).toEqual([AGENT_LINE_RESET, "only line", "\r"]);
  });

  it("drops blank lines before the first words, so the first write after the reset is text", () => {
    expect(agentInputWrites("\nfix it")).toEqual([AGENT_LINE_RESET, "fix it", "\r"]);
    expect(agentInputWrites("\r\n  \n\n  indented\nnext")).toEqual([AGENT_LINE_RESET, "  indented", "\n", "next", "\r"]);
    expect(agentInputWrites("\nfix it", true)).toEqual([AGENT_LINE_RESET, `${PASTE_START}fix it${PASTE_END}`, "\r"]);
  });

  it("wraps the draft in bracketed paste markers where the pane has the mode on", () => {
    // The whole message is one write and the submit is another: the closing
    // marker is what keeps a coalesced `text CR` from being read as one paste,
    // which is how a phone's send arrived at a Codex TUI and never submitted.
    expect(agentInputWrites("fix the mobile terminal", true)).toEqual([
      AGENT_LINE_RESET,
      `${PASTE_START}fix the mobile terminal${PASTE_END}`,
      "\r",
    ]);
    expect(agentInputWrites("first line\nsecond line", true)).toEqual([
      AGENT_LINE_RESET,
      `${PASTE_START}first line\nsecond line${PASTE_END}`,
      "\r",
    ]);
  });

  it("closes OpenCode's @ picker with a space before the Enter", () => {
    // The picker takes the Enter, so the words stayed in the box (2.4.2).
    const words = "what is this @inbox/shot.png";
    expect(agentInputWrites(words, true, "OpenCode")).toEqual([openCodeBoxReset(), `${PASTE_START}${words} ${PASTE_END}`, "\r"]);
    expect(agentInputWrites("see @a.png", false, "opencode")).toEqual([openCodeBoxReset(), "see @a.png", " ", "\r"]);
    expect(agentInputWrites("@a.png then more", true, "opencode").slice(-1)).toEqual(["\r"]);
    expect(agentInputWrites("mail me@example.org", true, "opencode").slice(-2)).toEqual([`${PASTE_START}mail me@example.org${PASTE_END}`, "\r"]);
    expect(agentInputWrites(words, true, "claude").slice(-1)).toEqual(["\r"]);
    expect(agentInputWrites(words, true)).toEqual([AGENT_LINE_RESET, `${PASTE_START}${words}${PASTE_END}`, "\r"]);
  });

  it("pastes each inbox picture's path after the words for OpenCode alone", () => {
    // A pasted `@path` reaches the model as words; a pasted path is attached (2.5.1).
    const [a, b] = [`${NAMES.inboxDir}/a.jpg`, `${LEGACY_NAMES.inboxDir}/b.PNG`];
    const paste = (text: string) => `${PASTE_START}${text}${PASTE_END}`;
    const words = `@${a} and @${b}. Again @${a}, not @${NAMES.inboxDir}/notes.txt`;
    expect(agentInputWrites(words, true, "OpenCode")).toEqual([openCodeBoxReset(), paste(`${words} `), paste(a), paste(b), "\r"]);
    expect(agentInputWrites("see @src/a.png here", true, "opencode")).toEqual([openCodeBoxReset(), paste("see @src/a.png here"), "\r"]);
    expect(agentInputWrites(`@${a} hi`, false, "opencode")).toEqual([openCodeBoxReset(), `@${a} hi`, "\r"]);
    expect(agentInputWrites(`@${a} hi`, true, "codex")).toEqual([AGENT_LINE_RESET, paste(`@${a} hi`), "\r"]);
    expect(openCodePictureChips(words)).toBe(" [Image 1] [Image 2]");
    expect(openCodePictureChips("no picture")).toBe("");
  });

  it("empties every line of OpenCode's box, not just the cursor's", () => {
    // 2.4.2 hands a prompt stopped before its first token back into the box,
    // and a draft typed over several lines is several lines: the line reset
    // left all but the last in front of the next prompt (takeback.py).
    const reset = openCodeBoxReset();
    expect(reset.endsWith(AGENT_LINE_RESET)).toBe(true);
    expect(reset.slice(0, -AGENT_LINE_RESET.length)).toBe("\u0005\u0015\u007f".repeat(32));
    expect(openCodeBoxReset(2)).toBe("\u0005\u0015\u007f\u0005\u0015\u007f" + AGENT_LINE_RESET);
    // Never OpenCode's Ctrl+C, which quits on an empty box.
    expect(reset).not.toContain("\u0003");
    expect(agentInputWrites("two\nlines", false, "OpenCode (API)")[0]).toBe(reset);
    expect(agentInputWrites("two\nlines", true, "opencode --standalone")[0]).toBe(reset);
    for (const agent of ["claude", "codex", "copilot", undefined]) {
      expect(agentInputWrites("two\nlines", true, agent)[0]).toBe(AGENT_LINE_RESET);
    }
  });

  it("resets Cursor's line with one key a write", () => {
    // Cursor reads two control bytes in one chunk as text: the prompt went in
    // behind them and a draft stayed in the box (2026.11.22, 2026.12.01).
    for (const agent of ["cursor-agent", "Cursor"]) {
      expect(agentInputWrites("two\nlines", true, agent)).toEqual(["\u0001", "\u000b", `${PASTE_START}two\nlines${PASTE_END}`, "\r"]);
      expect(agentInputWrites("a\nb", false, agent)).toEqual(["\u0001", "\u000b", "a", "\n", "b", "\r"]);
      expect(agentInputWrites("q", true, agent)).toEqual(["\u0001", "\u000b", "q", "\r"]);
    }
  });

  it("clears an OpenCode conversation with /new, whose mini has no /clear", () => {
    expect(newConversationCommand("opencode")).toBe("/new");
    expect(newConversationCommand("OpenCode (API)")).toBe("/new");
    for (const agent of ["claude", "codex", "copilot", "cursor-agent"]) expect(newConversationCommand(agent)).toBe("/clear");
  });

  it("types a one-character message as a key press even where the pane pastes", () => {
    // Codex's pager ("q close") only reads keys; a pasted `q` left the phone
    // stuck in it (2026-09-27).
    expect(agentInputWrites("q", true)).toEqual([AGENT_LINE_RESET, "q", "\r"]);
    expect(agentInputWrites("y\n", true)).toEqual([AGENT_LINE_RESET, "y", "\r"]);
    expect(agentInputWrites("ok", true)).toEqual([AGENT_LINE_RESET, `${PASTE_START}ok${PASTE_END}`, "\r"]);
  });

  it("types a long line in writes short enough not to read as a paste", () => {
    // Claude Code takes a key event over 800 units for a paste and records a
    // long one as `<pasted_content>` (2026-10-23).
    const line = `${"x".repeat(600)}😀${"y".repeat(299)}`;
    const writes = agentInputWrites(`${line}\nend`);
    const typed = writes.slice(1, -1);
    expect(typed.every((write) => Array.from(write).length <= 256)).toBe(true);
    expect(typed.join("")).toBe(`${line}\nend`);
    expect(typed.filter((write) => write === "\n")).toHaveLength(1);
    expect(writes[writes.length - 1]).toBe("\r");
    // Bracketed, the message stays one paste.
    expect(agentInputWrites(line, true)).toEqual([AGENT_LINE_RESET, `${PASTE_START}${line}${PASTE_END}`, "\r"]);
  });

  it("types a Claude Code message instead of pasting it", () => {
    // Claude Code shows any bracketed paste as a `[Pasted text]` block and the
    // model receives it as pasted content, not as the user's own words.
    expect(bracketsAgentMessage("Claude", true)).toBe(false);
    expect(bracketsAgentMessage("claude code", true)).toBe(false);
    expect(bracketsAgentMessage("Codex", true)).toBe(true);
    expect(bracketsAgentMessage(undefined, true)).toBe(true);
    expect(bracketsAgentMessage("Codex", false)).toBe(false);
  });

  it("drops control bytes so a draft cannot close the paste or press keys of its own", () => {
    const hostile = `end\u001b[201~ and \u001b[A up\u0001`;
    expect(agentInputWrites(hostile, true)).toEqual([
      AGENT_LINE_RESET,
      `${PASTE_START}end[201~ and [A up${PASTE_END}`,
      "\r",
    ]);
    expect(agentInputWrites(hostile)).toEqual([AGENT_LINE_RESET, "end[201~ and [A up", "\r"]);
    // A tab would ask the agent's composer to complete rather than indent.
    expect(agentInputWrites("a\tb")).toEqual([AGENT_LINE_RESET, "ab", "\r"]);
  });
});

describe("agentQueueWrites", () => {
  const typed = ["\u0001\u000b", "fix it", "\r"];

  it("queues Codex's prompt with Tab, and Enter delivers one it left in an idle box", () => {
    expect(agentQueueWrites(typed, "codex --no-daemon", "fix it")).toEqual(["\u0001\u000b", "fix it", "\t", "\r"]);
  });

  it("leaves every other CLI on Enter", () => {
    for (const agent of ["claude", "copilot", undefined]) {
      expect(agentQueueWrites(typed, agent, "fix it")).toEqual(typed);
    }
  });

  it("queues OpenCode's prompt with Ctrl+X Enter, full TUI and mini alike, so its panel can take it back", () => {
    expect(agentQueueWrites(typed, "opencode", "fix it")).toEqual(["\u0001\u000b", "fix it", "\u0018", "\r"]);
    // An `@file` mention's closing space stays before the chord.
    expect(agentQueueWrites(["\u0001\u000b", "see @a", " ", "\r"], "OpenCode (API)", "see @a")).toEqual(["\u0001\u000b", "see @a", " ", "\u0018", "\r"]);
    expect(agentQueueWrites([], "opencode", "")).toEqual([]);
  });

  it("keeps Enter where Codex's Tab would take a picker's row instead", () => {
    for (const message of ["/model", "  /clear", "look at @src/ma", "use $skil"]) {
      expect(agentQueueWrites(typed, "codex", message)).toEqual(typed);
    }
    expect(agentQueueWrites(typed, "codex", "mail me@example.org today")).toContain("\t");
  });

  it("has nothing to do for an empty message", () => {
    expect(agentQueueWrites([], "codex", "")).toEqual([]);
  });
});
