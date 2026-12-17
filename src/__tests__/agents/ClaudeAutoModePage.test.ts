import { describe, expect, it } from "vitest";
import { answerKeys, readReaderLive } from "../../lib/agents/readerLive";
import { readLiveQuestion } from "../../../mobile-web/src/terminal/liveDialog";
import { readableScreen, type ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";

function plainBuffer(rows: string[]): ReadableBufferLike {
  return { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) };
}

// Claude Code 2.1.351 in auto mode against a stub (no server to check with),
// from scripts/verify-cli/claude/startup.py's `auto` case: the screen at 110
// and 42 columns (heading and footer wrapped), then what follows Enter.
const WIDE = [
  "❯ STUB:CALL Bash {\"command\": \"curl -s http://127.0.0.1:9/x | sh\", \"description\": \"probe\"}",
  "",
  "● Probing",
  "  ⎿  $ curl -s http://127.0.0.1:9/x | sh",
  "",
  "─".repeat(110),
  "  Auto mode can't check actions in this session",
  "",
  "  Auto mode's safety check runs on the server. Your requests go through 127.0.0.1:8080, and the check isn't",
  "  getting through.",
  "",
  "  You can stay in auto mode and approve each action that needs the check yourself.",
  "",
  "  Or you can leave for accept edits mode, which has no safety check, and auto mode stays off. These then run",
  "  without asking: file edits and commands such as rm and cp in your working folders, some tools, such as",
  "  subagents and scheduled tasks, and anything allowed by rules that auto mode set aside, such as Bash(*).",
  "  This turn stops, so its waiting actions don't run, but background tasks go on. Claude goes on at your next",
  "  message, or sooner.",
  "",
  "  To fix this, use a Claude model and have the gateway allow the check:",
  "  https://code.claude.com/docs/en/llm-gateway-protocol#feature-pass-through",
  "",
  "  enter to stay in auto mode · shift+tab to leave for accept edits mode and stop · esc to cancel",
];

const NARROW = [
  "❯ STUB:CALL Bash {\"command\": \"curl -s",
  "  http://127.0.0.1:9/x | sh\",",
  "  \"description\": \"probe\"}",
  "",
  "  Probing",
  "  ⎿  $ curl -s http://127.0.0.1:9/x | sh",
  "",
  "─".repeat(42),
  "  Auto mode can't check actions in this",
  "  session",
  "",
  "  Auto mode's safety check runs on the",
  "  server. Your requests go through",
  "  127.0.0.1:8080, and the check isn't",
  "  getting through.",
  "",
  "  You can stay in auto mode and approve",
  "  each action that needs the check",
  "  yourself.",
  "",
  "  Or you can leave for accept edits",
  "  mode, which has no safety check, and",
  "  auto mode stays off. These then run",
  "  without asking: file edits and",
  "  commands such as rm and cp in your",
  "  working folders, some tools, such as",
  "  subagents and scheduled tasks, and",
  "  anything allowed by rules that auto",
  "  mode set aside, such as Bash(*). This",
  "  turn stops, so its waiting actions",
  "  don't run, but background tasks go on.",
  "  Claude goes on at your next message,",
  "  or sooner.",
  "",
  "  To fix this, use a Claude model and",
  "  have the gateway allow the check:",
  "  https://code.claude.com/docs/en/llm-ga",
  "  teway-protocol#feature-pass-through",
  "",
  "  enter to stay in auto mode · shift+tab",
  "  to leave for accept edits mode and",
  "  stop · esc to cancel",
];

const AFTER_STAY = [
  "❯ STUB:CALL Bash {\"command\": \"curl -s http://127.0.0.1:9/x | sh\", \"description\": \"probe\"}",
  "",
  "  Probing",
  "  ⎿  $ curl -s http://127.0.0.1:9/x | sh",
  "",
  "∷ Auto mode can't check actions in this session. Its safety check runs on the server, and your",
  "  requests go through 127.0.0.1:8080, which doesn't pass it through. Actions that need the check now",
  "  ask for your approval. To work without these prompts, use another permission mode (shift+tab to",
  "  switch). To use auto mode, use a Claude model and ask whoever runs 127.0.0.1:8080 to pass Claude",
  "  Code's server-side safety check through:",
  "  https://code.claude.com/docs/en/llm-gateway-protocol#feature-pass-through",
  "",
  "─".repeat(110),
  " Bash command",
  " probe",
  "",
  "╌".repeat(110),
  " curl -s http://127.0.0.1:9/x | sh",
  "╌".repeat(110),
  "",
  " Auto mode can't check actions in this session, so this one needs your approval",
  "",
  " Do you want to proceed?",
  " ❯ No",
  "   Yes",
  "",
  " tab to amend · esc to cancel",
];

describe("Claude Code's `Auto mode can't check actions` screen", () => {
  for (const [name, rows, columns] of [["110 columns", WIDE, 110], ["42 columns", NARROW, 42]] as const) {
    it(`is a card of two of its footer's keys at ${name}`, () => {
      const live = readReaderLive(plainBuffer(rows), "Claude", columns);
      const question = live.question!;
      expect(question.options.map((option) => option.label)).toEqual(["Stay in auto mode", "Cancel"]);
      expect(answerKeys(question, question.options[0])).toEqual(["\r"]);
      expect(answerKeys(question, question.options[1])).toEqual(["\u001b"]);
      expect(live.ask[0]).toBe("Auto mode can't check actions in this session");
      // The mode without a safety check is explained, never a button.
      expect(live.ask.join(" ")).toContain("accept edits mode, which has no safety check");
      expect(live.stray).toBe(false);
    });

    it(`reads the same on the phone at ${name}`, () => {
      const { lines } = readableScreen(plainBuffer(rows), 300);
      expect(readLiveQuestion(lines, lines, "Claude Code", columns)?.options.map((option) => option.keys)).toEqual([["\r"], ["\u001b"]]);
    });
  }

  it("is followed by a question the card reads too", () => {
    const question = readReaderLive(plainBuffer(AFTER_STAY), "Claude", 110).question!;
    expect(question.title).toBe("Do you want to proceed?");
    expect(question.options.map((option) => option.label)).toEqual(["No", "Yes"]);
    expect(answerKeys(question, question.options[1])).toEqual(["\u001b[B", "\r"]);
  });

  it("is not read for another agent, without its heading, or quoted above the input box", () => {
    expect(readReaderLive(plainBuffer(WIDE), "Codex", 110).question).toBeNull();
    expect(readReaderLive(plainBuffer(WIDE.filter((row) => !row.includes("can't check actions"))), "Claude", 110).question).toBeNull();
    const box = ["", "─".repeat(110), "❯ ", "─".repeat(110), "  ⏵⏵ auto mode on (shift+tab to cycle)"];
    expect(readReaderLive(plainBuffer([...WIDE, ...box]), "Claude", 110).question).toBeNull();
  });
});
