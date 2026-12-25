import { describe, expect, it } from "vitest";
import type { SessionTranscript } from "../../../mobile-web/src/api";
import { QUESTION_COMMAND_CHARS, readInboxQuestion } from "../../lib/agents/inboxQuestion";

/** Claude Code 2.1.327's dialogs as `MobilePermissionDialogs.test.ts` probed
 * them, as `tmux capture-pane -p` prints them. */
const RULE = "─".repeat(110);
const DASH = "╌".repeat(110);
const AT = "2026-11-18T09:00:00.000Z";

const bash = (command: string[], head: string[] = [" Bash command", " probe"]) => [
  "❯ run it", "", "● Probing", "  ⎿  $ touch tui.txt", RULE,
  ...head, DASH, ...command.map((line) => ` ${line}`), DASH,
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and always allow access to",
  "      /work",
  "      from this project",
  "   3. No", "", " Esc to cancel · Tab to amend",
].join("\n");

const EDIT = [
  "❯ edit the notes", "", "● Update(notes.txt)", RULE,
  " Edit file", " notes.txt", DASH, " 1 -old line", " 1 +new line", DASH,
  " Do you want to make this edit to notes.txt?",
  " ❯ 1. Yes",
  "   2. No", "", " Esc to cancel · Tab to amend",
].join("\n");

const stored = (part: Partial<SessionTranscript>): SessionTranscript => ({ available: true, entries: [], truncated: false, ...part });
const shells = (...commands: string[]) => stored({ shells: commands.map((command) => ({ command, at: AT })) });

describe("the Inbox's reading of a Claude Bash permission", () => {
  it("offers the dialog's rows with the whole command from the session's record", () => {
    const reading = readInboxQuestion(bash(["touch tui.txt"]), "Claude", shells("touch tui.txt"));
    expect(reading?.question).toEqual({
      text: "Do you want to proceed?",
      command: "touch tui.txt",
      options: ["Yes", "Yes, and always allow access to /work from this project", "No"],
    });
  });

  it("reads a command the pane broke over two rows as the one it is", () => {
    const command = "cargo test --workspace --no-fail-fast -- --nocapture some_long_test_name";
    const rows = bash(["cargo test --workspace --no-fail-fast -- --nocapture", "  some_long_test_name"]);
    expect(readInboxQuestion(rows, "Claude", shells(command))?.question.command).toBe(command);
  });

  it("offers nothing when the fenced command is not, whole, a waiting call's", () => {
    const none = (screen: string, transcript: SessionTranscript | null) => {
      const reading = readInboxQuestion(screen, "Claude", transcript);
      expect(reading?.question.options ?? []).toEqual([]);
      expect(reading?.question.command).toBeUndefined();
    };
    // The record holds less, more, or another command than the dialog shows.
    none(bash(["touch tui.txt && rm -rf ~"]), shells("touch tui.txt"));
    none(bash(["touch tui.txt"]), shells("touch tui.txt && rm -rf ~"));
    none(bash(["touch tui.txt"]), shells());
    none(bash(["touch tui.txt"]), null);
    // Two calls waiting at once: the dialog's own words cannot say which.
    none(bash(["touch tui.txt"]), shells("touch tui.txt", "cargo build"));
    none(bash(["rm -rf /tmp/x"]), shells("rm -rf /tmp/x", "rm -rf / tmp/x"));
    // Cut in the record, sent to the background, undated, over long.
    none(bash(["touch tui.txt"]), stored({ shells: [{ command: "touch tui.txt", at: AT, cut: true }] }));
    none(bash(["touch tui.txt"]), stored({ shells: [{ command: "touch tui.txt", at: AT, background: true }] }));
    none(bash(["touch tui.txt"]), stored({ shells: [{ command: "touch tui.txt" }] }));
    const long = `echo ${"a".repeat(QUESTION_COMMAND_CHARS)}`;
    none(bash([long]), shells(long));
    // The dialog's top has scrolled off the pane.
    const top = bash(["touch tui.txt"]).split("\n").slice(8).join("\n");
    none(top, shells("touch tui.txt"));
    // A command with a rule of its own cannot pose as a shorter one.
    none(bash(["rm -rf ~ #", DASH, "ls"]), shells(`rm -rf ~ #\n${DASH}\nls`));
    none(bash(["rm -rf ~ #", DASH, "ls"]), shells(`rm -rf ~ #\n${DASH}\nls`, "ls"));
  });

  it("leaves an edit, another CLI and a screen without a dialog to the chat", () => {
    const edit = readInboxQuestion(EDIT, "Claude", stored({ waitingTools: [{ name: "Edit", subject: "notes.txt", at: AT }] }));
    expect(edit?.question).toEqual({ text: "Do you want to make this edit to notes.txt?", options: [] });
    const codex = readInboxQuestion([
      "  Would you like to run the following command?", "", "  $ touch x", "",
      "› 1. Yes, proceed (y)", "  2. No, and tell Codex what to do differently (esc)", "",
      "  Press enter to confirm or esc to cancel",
    ].join("\n"), "Codex", shells("touch x"));
    expect(codex?.question.options).toEqual([]);
    expect(readInboxQuestion("● Done.\n\n❯ \n", "Claude", shells("touch x"))).toBeNull();
  });

  it("tells one asking of a command from the next", () => {
    const one = readInboxQuestion(bash(["touch tui.txt"]), "Claude", shells("touch tui.txt"));
    const later = readInboxQuestion(bash(["touch tui.txt"]), "Claude", stored({ shells: [{ command: "touch tui.txt", at: "2026-11-18T09:05:00.000Z" }] }));
    expect(one?.identity).not.toBe(later?.identity);
  });
});

const ask = (rows: string[], tabs = "☐ Layout") => [
  "❯ ask me things", "", RULE, tabs, "Which layout should the probe draw?", ...rows,
  "  3. Type something.", RULE, "  4. Chat about this",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");
const ANSWERS = ["❯ 1. Grid", "     rows and columns", "  2. List", "     one column"];
const layout = { header: "Layout", question: "Which layout should the probe draw?", options: [{ label: "Grid", description: "rows and columns" }, { label: "List", description: "one column" }] };
const asking = (...questions: NonNullable<SessionTranscript["entries"][number]["questions"]>) =>
  stored({ entries: [{ kind: "answer", text: questions[0].question, at: AT, blocking: true, questions }] });

describe("the Inbox's reading of a Claude question", () => {
  it("offers one single-choice question's answers, not its typed or chat rows", () => {
    expect(readInboxQuestion(ask(ANSWERS), "Claude", asking(layout))?.question)
      .toEqual({ text: "Which layout should the probe draw?", options: ["Grid", "List"] });
  });

  it("offers nothing for several questions, a tick list, a sampled answer or another screen", () => {
    const options = (screen: string, transcript: SessionTranscript) => readInboxQuestion(screen, "Claude", transcript)?.question.options;
    expect(options(ask(ANSWERS, "←  ☐ Layout  ☐ Colours  ✔ Submit  →"), asking(layout, { header: "Colours", question: "Which colour?", options: [{ label: "Red" }, { label: "Blue" }] }))).toEqual([]);
    expect(options(ask(["❯ 1. [ ] Grid", "  2. [ ] List"]), asking({ ...layout, multiSelect: true }))).toEqual([]);
    expect(options(ask(ANSWERS), asking({ ...layout, options: [{ label: "Grid", preview: "+--+" }, { label: "List" }] }))).toEqual([]);
    expect(options(ask(ANSWERS), asking({ ...layout, options: [{ label: "Stack" }, { label: "List" }] }))).toEqual([]);
    expect(options(ask(ANSWERS), stored({}))).toEqual([]);
  });
});
