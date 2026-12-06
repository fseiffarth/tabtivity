import { describe, expect, it } from "vitest";
import { agentWork, agentWorking, stopWouldRewind } from "../../../mobile-web/src/terminal/agentBusy";
import { BRAND } from "../../lib/brand";

const rows = (...text: string[]) => text.map((line) => ({ text: line }));

describe(`${BRAND.display} Mobile agent busy reader`, () => {
  it("reads each family's working hint", () => {
    expect(agentWorking(rows("⏺ Reading files", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"))).toBe(true);
    expect(agentWorking(rows("✻ Pondering… (esc to interrupt)", "> "))).toBe(true);
    expect(agentWorking(rows("› fix the tests", "• Working (0s • esc to interrupt)"))).toBe(true);
    expect(agentWorking(rows("⠏ Thinking about it (esc to cancel, 3s)", "> Type your message"))).toBe(true);
    expect(agentWorking(rows(" BUILD  ⬝⬝■■  esc interrupt"))).toBe(true);
    // OpenCode's full TUI: the hint is a column, with context and keys after it.
    expect(agentWorking(rows(" ⬝⬝■■■⬝⬝⬝ esc interrupt          12.3K (5%)  ctrl+p commands"))).toBe(true);
    expect(agentWorking(rows(" ⬝⬝■■■⬝⬝⬝ esc again to interrupt          ctrl+p commands"))).toBe(true);
    // Claude Code 2.1.278: no hint in the spinner row any more.
    expect(agentWorking(rows("✶ Cascading… (36s · ↓ 2.1k tokens)", "  ⎿  Tip: Use /permissions to pre-approve", "❯ ", "  ⏵⏵ auto mode on (shift+tab to cycle)"))).toBe(true);
    expect(agentWorking(rows("✢ Reticulating… (1m 4s · ↑ 310 tokens · thinking)", "❯ "))).toBe(true);
  });

  it("stays idle for a finished turn, a dialog, and prose about the key", () => {
    expect(agentWorking(rows("⏺ Done.", "> ", "  ? for shortcuts"))).toBe(false);
    expect(agentWorking(rows("Pick a model", "❯ 1. Opus", "  2. Sonnet", "Esc to cancel"))).toBe(false);
    expect(agentWorking(rows("⏺ Press Esc to interrupt is the one you want.", "> "))).toBe(false);
    expect(agentWorking(rows("✻ Worked for 7m 59s · done 18:36", "❯ "))).toBe(false);
    expect(agentWorking(rows("  · Next: wire the loader…", "* Pending… (see above)", "❯ "))).toBe(false);
    // A finished Claude turn whose answer quotes OpenCode's status row (as
    // the terminal draws inline code: no backticks); its bullets wrap.
    expect(agentWorking(rows(
      "  the line reads esc interrupt · ctrl+x q 1 pending · …, which matched. Once the turn stops, esc interrupt ·  disappears and",
      "  the line starts with ctrl+x q 1 pending · Build · …. So the check didn't find the count.",
      "  Once the turn stops, esc interrupt",
      "✻ Crunched for 4m 18s · done 13:08",
      "❯ ",
      "  ⏵⏵ auto mode on (shift+tab to cycle) · gh auth login for PR status · ← 1 agent",
    ))).toBe(false);
  });

  it("only reads the bottom of the screen", () => {
    const stale = ["✻ Thinking… (2s · esc to interrupt)", ...Array.from({ length: 30 }, () => "output")];
    expect(agentWorking(rows(...stale))).toBe(false);
  });

  it("reads the elapsed time and the tokens the busy row prints", () => {
    expect(agentWork(rows("✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> "))).toEqual({ elapsed: "9s", tokens: "1.2k" });
    expect(agentWork(rows("✶ Cascading… (36s · ↓ 2.1k tokens)", "❯ "))).toEqual({ elapsed: "36s", tokens: "2.1k" });
    expect(agentWork(rows("✢ Reticulating… (1m 4s · ↑ 310 tokens · thinking)", "❯ "))).toEqual({ elapsed: "1m 4s", tokens: "310" });
    // 2.1.310 names what it waits on before the timer.
    expect(agentWork(rows("✢ Orchestrating… (running PostToolUse hook · 7s · ↓ 307 tokens · thought for 2s)", "❯ "))).toEqual({ elapsed: "7s", tokens: "307" });
    expect(agentWork(rows("✻ Pondering… (12s · ↓ 3.4k tokens · thinking with high effort)", "❯ "))).toEqual({ elapsed: "12s", tokens: "3.4k", effort: "high" });
    // Claude Code 2.1.326+ in auto mode: the footer under the box carries the
    // interrupt hint too, below the spinner; the numbers are the spinner's.
    expect(agentWork(rows(
      "✢ Smooshing… (3s · ↓ 17 tokens)",
      "",
      "❯ ",
      "  user@host:~/project",
      "  ⏵⏵ auto mode on (shift+tab to cycle) · gh auth login for PR status · esc to interrupt · ← 1 age…",
    ))).toEqual({ elapsed: "3s", tokens: "17" });
    expect(agentWork(rows("› fix the tests", "• Working (0s • esc to interrupt)"))).toEqual({ elapsed: "0s", tokens: undefined });
    expect(agentWork(rows("⠏ Thinking about it (esc to cancel, 3s)", "> Type your message"))).toEqual({ elapsed: "3s", tokens: undefined });
  });

  it("leaves the facts out when the row carries none", () => {
    // A hint with no timer, and OpenCode's status row — whose `223.0K` is the
    // context it holds, not what this turn spent.
    expect(agentWork(rows("✻ Pondering… (esc to interrupt)", "> "))).toEqual({ elapsed: undefined, tokens: undefined });
    expect(agentWork(rows(" BUILD  223.0K (21%) · ctrl+p cmd  ⬝⬝■■  esc interrupt"))).toEqual({ elapsed: undefined, tokens: undefined });
    expect(agentWork(rows("⏺ Done.", "> ", "  ? for shortcuts"))).toBeNull();
  });

  it("knows Antigravity's armed rewind hint, the next Esc's picker", () => {
    // 1.5.20 at 100x32: one Esc on an idle box, inline and full screen.
    const armed = (hint: string) => [
      "> probe turn 1", "  stub answer done", "", "─".repeat(100), ">", "─".repeat(100), `  ${hint}`,
      `? for shortcuts${" ".repeat(65)}Gemini 3.1 Pro · low`, "",
    ];
    expect(stopWouldRewind("antigravity", armed("press esc again to rewind"))).toBe(true);
    expect(stopWouldRewind("antigravity", armed("press esc again to browse or rewind"))).toBe(true);
    expect(stopWouldRewind("antigravity", armed(""))).toBe(false);
    // Claude prints the words of its own: only Antigravity's Stop is held back.
    expect(stopWouldRewind("claude", armed("press esc again to rewind"))).toBe(false);
    // The same words in an answer, above the box.
    expect(stopWouldRewind("antigravity", ["press esc again to rewind", ...armed("")])).toBe(false);
    expect(stopWouldRewind("antigravity", [])).toBe(false);
  });
});
