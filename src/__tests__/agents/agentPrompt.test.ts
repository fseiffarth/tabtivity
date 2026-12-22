/**
 * Tests for looksLikeDecisionPrompt: classifying a quiet agent tab as blocked on
 * a decision (a selection menu in its output) vs simply finished — including off
 * the raw PTY stream, escape codes and all, which is the only view of the screen
 * available for a tab whose pane has never been opened.
 */
import { describe, it, expect } from "vitest";
import { looksLikeDecisionPromptStripped, stripAnsi } from "../../lib/agents/prompt/prompt";

/** The raw-text form the app composes: strip, then classify. */
const looksLikeDecisionPrompt = (text: string): boolean => looksLikeDecisionPromptStripped(stripAnsi(text));

describe("looksLikeDecisionPrompt", () => {
  it("lights a multi-select question whose rows carry a checkbox (2.1.339 dropped its Chat row)", () => {
    const frame = [
      "  Ask  Colours ✔   Layout   Submit",
      "  Which colours should the probe use?",
      "  ❯ 1. [ ] Red",
      "           warm",
      "    2. [ ] Blue",
      "           cool",
      "    3. [ ] Type something else",
      "       Next",
      "  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel",
    ].join("\n");
    expect(looksLikeDecisionPrompt(frame)).toBe(true);
    expect(looksLikeDecisionPrompt("1. [ ] a todo list\n2. [ ] with boxes")).toBe(false);
    // Claude 2.1.354's resume notice (`resume_open.py open`) under an idle box is no decision.
    expect(looksLikeDecisionPrompt(
      "∷ This conversation is also open in tmux pane p:@0.%0\n  (/home/user/a), and the two can't see each other's work\n"
      + "─".repeat(40) + "\n❯ \n" + "─".repeat(40) + "\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents",
    )).toBe(false);
  });

  it("detects OpenCode question and review footers without arrow markers or yes/no rows", () => {
    for (const action of ["submit", "confirm", "toggle"]) {
      expect(looksLikeDecisionPrompt(`1. Desktop Reader\n2. Phone model sheet\n↑↓ select  enter ${action}  esc dismiss`)).toBe(true);
    }
    expect(looksLikeDecisionPrompt("Review\n⇆ tab  enter submit  esc dismiss")).toBe(true);
    expect(looksLikeDecisionPrompt("↑↓select\x1b[39menterconfirm\x1b[38;5;8mescdismiss")).toBe(true);
    expect(looksLikeDecisionPrompt("1. Desktop Reader\n2. Phone model sheet")).toBe(false);
    expect(looksLikeDecisionPrompt("↑↓ select  enter confirm")).toBe(false);
  });

  it("detects OpenCode's permission chips and mini's question form (2.2.4)", () => {
    expect(looksLikeDecisionPrompt(" Allow once   Always allow   Reject    ctrl+f fullscreen  ⇆ select  enter confirm")).toBe(true);
    expect(looksLikeDecisionPrompt(" Allow once   Always allow   Reject\n ctrl+f fullscreen  ⇆ select  enter confirm")).toBe(true);
    expect(looksLikeDecisionPrompt(" Allow once   Always allow   Reject\npgup/pgdn scroll")).toBe(true);
    expect(looksLikeDecisionPrompt(" Confirm   Cancel        ⇆ select  enter confirm  esc cancel")).toBe(true);
    expect(looksLikeDecisionPrompt("AllowonceAlwaysallowReject\x1b[39m⇆selectenterconfirm")).toBe(true);
    expect(looksLikeDecisionPrompt("  ↑↓ select   enter choose   tab next   esc dismiss")).toBe(true);
    expect(looksLikeDecisionPrompt("enter choose esc dismiss pgup/pgdn scroll")).toBe(true);
    expect(looksLikeDecisionPrompt("  ◆ Questions Review\n  Colour: Blue\n  enter submit   esc dismiss")).toBe(true);
    expect(looksLikeDecisionPrompt("Allow once, Always allow or Reject: the three chips")).toBe(false);
    expect(looksLikeDecisionPrompt("enter submit   esc dismiss")).toBe(false);
  });

  it("detects a pointer + numbered choice (Claude/Codex approval menu)", () => {
    const screen = [
      "Do you want to make this edit to activity.ts?",
      "❯ 1. Yes",
      "  2. No, and tell Claude what to do differently",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(true);
  });

  it("detects Claude Code 2.1.304's cold-resume dialog, which a restored tab can sit on", () => {
    // `--resume` of a long-idle conversation on Pro/Max asks before it spends a
    // share of the 5-hour limit (title, body and rows from the 2.1.306 bundle).
    const screen = [
      "Resume this conversation?",
      "This conversation has been inactive for 3d 4h and is 183k tokens long. Resuming it will use about 12% of your 5-hour usage limit.",
      "Your unsent message will still be there after you answer.",
      "",
      "❯ 1. Resume",
      "  2. Start a new conversation",
      "     Claude can look this one up if you refer to it later",
      "",
      "Enter to confirm · Esc to resume",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(true);
  });

  it("detects a yes/no numbered menu without the pointer glyph", () => {
    const screen = ["Allow this command?", "1. Yes  2. No"].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(true);
  });

  it("detects a Codex menu whose deny option is third", () => {
    // Codex offers two flavours of yes before the no, so an index-locked
    // "1. yes" + "2. no" pair never matched it.
    const screen = [
      "Would you like to run the following command?",
      "  1. Yes, just this once",
      "  2. Yes, and don't ask again for this command in this session",
      "  3. No, and tell Codex what to do differently",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(true);
  });

  it("detects a Codex menu the TUI's diff renderer stripped the spaces out of", () => {
    // Ratatui repaints by jumping the cursor over unchanged cells, so the gaps
    // between words never reach the wire and rows glue to their predecessor.
    const raw =
      "\x1b[7;1H\x1b[38;5;6;49m› 1. Yes, just this once\x1b[8;3H\x1b[39;49m" +
      "2.Yes,and\x1b[8;14Hdon't\x1b[8;20Hask\x1b[8;24Hagain\x1b[9;3H" +
      "3.No,and\x1b[9;12Htell\x1b[9;17HCodex\r\n";
    expect(looksLikeDecisionPrompt(raw)).toBe(true);
  });

  it("treats a finished turn (no prompt) as not-a-decision", () => {
    const screen = [
      "Done. I updated the activity store and the tests pass.",
      "",
      "> ",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(false);
  });

  it("does not fire on ordinary numbered prose", () => {
    const screen = [
      "Here are the steps:",
      "1. Read the file",
      "2. Edit it",
      "3. Run the tests",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(false);
  });

  it("is false for empty text", () => {
    expect(looksLikeDecisionPrompt("")).toBe(false);
  });

  it("sees through the escape codes of a raw PTY chunk", () => {
    // What a colour-coded approval menu actually looks like on the wire: cursor
    // moves, SGR colour runs, and an OSC title update wrapped around the text.
    const raw =
      "\x1b]0;claude\x07\x1b[2J\x1b[H\x1b[1mDo you want to make this edit?\x1b[0m\r\n" +
      "\x1b[32m❯ \x1b[1m1.\x1b[0m\x1b[32m Yes\x1b[0m\r\n" +
      "\x1b[2m  2. No, and tell Claude what to do differently\x1b[0m\r\n";
    expect(looksLikeDecisionPrompt(raw)).toBe(true);
  });

  it("does not mistake a colour-coded finished turn for a prompt", () => {
    const raw = "\x1b[32m✔\x1b[0m Done — \x1b[1m12 tests\x1b[0m pass.\r\n\x1b[2m❯ \x1b[0m";
    expect(looksLikeDecisionPrompt(raw)).toBe(false);
  });

  it("detects a bare pointer + word binary confirmation (no numbering)", () => {
    const screen = ["Allow this command?", "❯ Yes", "  No"].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(true);
  });

  it("sees through escape codes on a bare pointer + word prompt", () => {
    const raw =
      "\x1b[2J\x1b[H\x1b[1mAllow this command?\x1b[0m\r\n" +
      "\x1b[32m❯ Yes\x1b[0m\r\n\x1b[2m  No\x1b[0m\r\n";
    expect(looksLikeDecisionPrompt(raw)).toBe(true);
  });

  it("does not fire on a bare idle input-line cursor", () => {
    expect(looksLikeDecisionPrompt("❯ ")).toBe(false);
  });

  it("does not mistake the user's own prompts in Codex's history for a menu", () => {
    // Codex marks every sent prompt with "›", so a sent "continue" read as a
    // pointer on a "Continue" option and lit a finished tab as a question.
    const screen = [
      "› continue",
      "",
      "• I'll collect the final check results and resolve anything still failing.",
      "",
      "› 1. fix the lint warnings",
      "",
      "• Implemented autocomplete roadmap items 6–9.",
      "  done 1:27 PM",
      "› Ask Codex to do anything",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(false);
  });

  it("does not mistake the user's own prompts in Claude's history for a menu", () => {
    // Claude marks every sent prompt with "❯", its menu pointer too: a sent
    // "yes, watch for it…" read as a highlighted Yes and lit the tab as a question.
    const screen = [
      "  I can watch for the run to finish and start the rerun.",
      "",
      "❯ yes, watch for it to finish and rerun the failed stages",
      "",
      "  Ran 1 shell command",
      "",
      "● I started a background watcher. It waits for the stages to finish.",
      "",
      "❯ yes",
      "",
      "● No, don't restart it.",
      "",
      "❯ 1. fix the n_ids cap bug",
      "",
      "● Fixed.",
      "────────────────",
      "❯ check progress",
      "────────────────",
      "  ⏵⏵ auto mode on · 1 shell · ↓ to manage",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(false);
  });

  it("detects a pointer on a later option of a menu", () => {
    expect(looksLikeDecisionPrompt("Allow this command?\n  Yes\n❯ No")).toBe(true);
    expect(looksLikeDecisionPrompt("Pick a layout\n  1. Grid\n❯ 2. List\n  3. Cards")).toBe(true);
  });

  it("detects Codex's startup hook-trust menu, which has no deny option", () => {
    // Captured live from Codex 0.161.0.
    const screen = [
      "  Hooks need review",
      "  2 hooks are new or changed.",
      "  Hooks can run outside the sandbox after you trust them.",
      "› 1. Review hooks",
      "  2. Trust all and continue",
      "  3. Continue without trusting (hooks won't run)",
      "  enter confirm · esc skip",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(true);
    // The diff renderer's dropped spaces.
    expect(looksLikeDecisionPrompt("Hooksneedreview\r\n› 1.Review hooks2.Trustall")).toBe(true);
    // A numbered "Trust" item in an answer is not that menu.
    expect(looksLikeDecisionPrompt("• Steps:\n  1. Trust the proxy\n  2. Continue the rollout")).toBe(false);
  });

  it("detects Meta Muse Code's menu, numbered without a stop behind a ⟩", () => {
    // Captured from Muse 1.4.15's workspace-trust question (120 columns).
    const screen = [
      "Do you trust this workspace?",
      "Workspace: /work",
      "Trusting allows project-local skills, rules, hooks, and plugin config to load before the model runs.",
      "Only trust this workspace when you trust its contents.",
      "",
      "⟩ 1  Trust and continue",
      "  2  Quit",
      "",
      "Use Up/Down or 1/2, then Enter. Esc quits.",
    ].join("\n");
    expect(looksLikeDecisionPrompt(screen)).toBe(true);
    // The pointer on the second row.
    expect(looksLikeDecisionPrompt("  1  Trust and continue\n⟩ 2  Quit")).toBe(true);
    // A pointer row alone, and two-space numbers inside a line, are not a menu.
    expect(looksLikeDecisionPrompt("⟩ 1  Trust and continue\n\nDone.")).toBe(false);
    expect(looksLikeDecisionPrompt("⟩ 1  item and 2  more on one line")).toBe(false);
  });
});

describe("stripAnsi", () => {
  it("removes SGR, cursor and OSC sequences but keeps the text", () => {
    const raw = "\x1b]0;title\x07\x1b[2J\x1b[1;1H\x1b[31mhello\x1b[0m world\x1b(B";
    expect(stripAnsi(raw)).toBe("hello world");
  });

  it("leaves plain text untouched", () => {
    expect(stripAnsi("❯ 1. Yes\n  2. No")).toBe("❯ 1. Yes\n  2. No");
  });
});
