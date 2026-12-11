import { describe, expect, it } from "vitest";
import { answerKeys, answerTextKeys, readReaderLive, tabStepKeys } from "../../lib/agents/readerLive";
import { boxHidesDialog, readLiveQuestion } from "../../../mobile-web/src/terminal/liveDialog";
import { isLiveEcho } from "../../../mobile-web/src/terminal/chatTurns";
import { readableScreen, type ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";
import { answerRowKeys, dialogFooterShown, draftHoldsDialog, freeTextRow, STASH_KEY, STASH_SETTLE_MS } from "../../../mobile-web/src/terminal/selectPrompt";
import { inputFrameStart } from "../../../mobile-web/src/terminal/statusLine";

// Claude Code 2.1.339+ holds a permission prompt or a question while the input
// box has unsent text. The frames are 2.1.345's, captured by
// scripts/verify-cli/claude/startup.py (`draft_stash`, `ask_draft`), their
// long rules shortened.

function plainBuffer(rows: string[]): ReadableBufferLike {
  return { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) };
}

/** What the phone's Focus makes of a screen (`Terminal.tsx`). */
function phoneReads(rows: string[], agentLabel: string) {
  const { lines } = readableScreen(plainBuffer(rows), 300);
  const screen = lines.slice(0, inputFrameStart(lines, agentLabel));
  let start = 0;
  screen.forEach((line, index) => { if (isLiveEcho(line, agentLabel)) start = index + 1; });
  return readLiveQuestion(screen.slice(start), lines, agentLabel, 110);
}

const RULE = "─".repeat(60);
const DASH = "╌".repeat(60);
const ECHO = ['❯ STUB:SEQ Bash {"command": "sleep 12"} ;; Bash {"command": "touch draft.txt"}', "", "  Ran 1 shell command", "", "● Needs approval", "  ⎿  $ touch draft.txt", ""];
const HELD_FOOTER = "  Send or clear your message to answer · ctrl+s to stash";
const DRAFT_BOX = [RULE, "❯ half a message", RULE, "  ⏸ manual mode on"];

/** The Bash approval, drawn with the draft in the box: no row highlighted. */
const PERMISSION_HELD = [
  ...ECHO, RULE, " Bash command", " needs approval", "", DASH, " touch draft.txt", DASH, "", " Do you want to proceed?",
  "   1. Yes", "   2. Yes, and always allow access to", "      /work/probe from", "      this project",
  "   3. Yes, and switch to auto mode · auto mode handles these prompts for you", "   4. No", "", HELD_FOOTER, "", ...DRAFT_BOX,
];
/** The same after Ctrl+S: the box is gone, row 1 highlighted. */
const PERMISSION_STASHED = [
  ...ECHO, RULE, " Bash command", " needs approval", "", DASH, " touch draft.txt", DASH, "", " Do you want to proceed?",
  " ❯ 1. Yes", "   2. Yes, and always allow access to", "      /work/probe from", "      this project",
  "   3. Yes, and switch to auto mode · auto mode handles these prompts for you", "   4. No", "", " tab to amend · esc to cancel",
];
/** A two-question AskUserQuestion held by the draft. */
const ASK_HELD = [
  '❯ STUB:SEQ Bash {"command": "sleep 12"} ;; AskUserQuestion {}', "", "  Ran 1 shell command", "", RULE, "  Ask  Pick   Then   Submit", "",
  "  Which one should the probe take?", "    1. Alpha", "       first", "    2. Beta", "       second", "    3. Type something else", "", HELD_FOOTER, "", ...DRAFT_BOX,
];

describe("a Claude dialog the input box's draft holds (2.1.339+)", () => {
  it("is still read by the Reader, its first row current and marked to stash first", () => {
    const live = readReaderLive(plainBuffer(PERMISSION_HELD), "Claude", 110);
    expect(live.question?.options.map((option) => option.label.slice(0, 12))).toEqual(["Yes", "Yes, and alw", "Yes, and swi", "No"]);
    expect(live.question).toMatchObject({ current: 0, stash: true, title: "Do you want to proceed?" });
    expect(live.status).not.toBeNull();
  });

  it("answers with Ctrl+S before the walk to the row, whichever row it is", () => {
    const question = readReaderLive(plainBuffer(PERMISSION_HELD), "Claude", 110).question!;
    expect(answerKeys(question, question.options[0])).toEqual([STASH_KEY, "\r"]);
    expect(answerKeys(question, question.options[3])).toEqual([STASH_KEY, "\u001b[B", "\u001b[B", "\u001b[B", "\r"]);
    expect(answerRowKeys(question, question.options[1])).toEqual([STASH_KEY, "\u001b[B", "\r"]);
  });

  it("reads the same frame on the phone", () => {
    const question = phoneReads(PERMISSION_HELD, "Claude");
    expect(question).toMatchObject({ current: 0, stash: true });
    expect(question?.options).toHaveLength(4);
    expect(answerRowKeys(question!, question!.options[2])).toEqual([STASH_KEY, "\u001b[B", "\u001b[B", "\r"]);
  });

  it("sends no Ctrl+S once the dialog is stashed or when no footer says it is held", () => {
    const stashed = readReaderLive(plainBuffer(PERMISSION_STASHED), "Claude", 110).question!;
    expect(stashed).toMatchObject({ current: 0 });
    expect(stashed.stash).toBeUndefined();
    expect(answerKeys(stashed, stashed.options[1])).toEqual(["\u001b[B", "\r"]);
    // 2.1.337 (and every dialog before 2.1.339): no box under the dialog, no such footer.
    const before = readReaderLive(plainBuffer([...ECHO, RULE, " Do you want to proceed?", " ❯ 1. Yes", "   2. No", "", " Esc to cancel · Tab to amend"]), "Claude", 110).question!;
    expect(before.stash).toBeUndefined();
    expect(answerKeys(before, before.options[1])).toEqual(["\u001b[B", "\r"]);
    expect(phoneReads(PERMISSION_STASHED, "Claude")?.stash).toBeUndefined();
  });

  it("holds an ask's free-text answer and its step keys behind the stash too", () => {
    const live = readReaderLive(plainBuffer(ASK_HELD), "Claude", 110);
    const question = live.question!;
    expect(question).toMatchObject({ current: 0, stash: true });
    const other = question.options[2];
    expect(freeTextRow(other)).toBe(true);
    expect(answerKeys(question, other)).toEqual([]);
    expect(answerTextKeys(question, other, "my words")).toEqual([STASH_KEY, "\u001b[B", "\u001b[B", "my words", "\r"]);
    expect(answerKeys(question, question.options[1])).toEqual([STASH_KEY, "\u001b[B", "\r"]);
    expect(tabStepKeys({ tabKeys: live.tabKeys, question }, 0, 1)).toEqual([STASH_KEY, "\u001b[C"]);
    expect(tabStepKeys({ tabKeys: live.tabKeys, question: null }, 0, 1)).toEqual(["\u001b[C"]);
  });

  it("is a dialog on screen for the chat's 'could not read it' fallback too", () => {
    const { lines } = readableScreen(plainBuffer(PERMISSION_HELD), 300);
    expect(dialogFooterShown(lines)).toBe(true);
    expect(dialogFooterShown(readableScreen(plainBuffer([...ECHO, ...DRAFT_BOX]), 300).lines)).toBe(false);
  });

  it("is not a dialog when a sentence of output merely ends the same way", () => {
    const rows = ["❯ how do I stash?", "", "⏺ Two ways:", "", "  1. Press Esc twice", "  2. Press ctrl+s to stash", "", ...DRAFT_BOX];
    expect(readReaderLive(plainBuffer(rows), "Claude", 110).question).toBeNull();
    expect(phoneReads(rows, "Claude")).toBeNull();
    const quoted = ["⏺ Two ways:", "", "  1. a", "  2. b", "", "  Tip · ctrl+s to stash", "", "  more text", ...DRAFT_BOX];
    expect(readReaderLive(plainBuffer(quoted), "Claude", 110).question).toBeNull();
    expect(draftHoldsDialog([{ text: "  Tip · ctrl+s to stash" }, { text: "more" }], 1)).toBe(false);
  });

  it("lifts the box rule only for Claude and only under the footer", () => {
    const tail = readableScreen(plainBuffer(PERMISSION_HELD), 300).lines.filter((line) => line.text.includes("ctrl+s to stash"));
    expect(boxHidesDialog("Claude", true, tail)).toBe(false);
    expect(boxHidesDialog("Claude", true, [])).toBe(true);
    expect(boxHidesDialog("Codex", true, tail)).toBe(false);
    expect(boxHidesDialog("Cursor", true, tail)).toBe(true);
  });

  it("waits for Claude to take keys again after the stash", () => {
    expect(STASH_SETTLE_MS).toBeGreaterThanOrEqual(600);
  });
});
