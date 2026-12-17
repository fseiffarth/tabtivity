import { describe, expect, it } from "vitest";
import { dialogFooterShown, freeTextRow, freeTextWrites, mergeSelectRows, missingSelectRow, revealSelectRow, questionTabFocus, questionTabKeys, questionTabRowKeys, questionTabsSubmit, readQuestionTabs, readReviewStep, readSelectPrompt, sameSelectStep, selectKeys, optionForDigit, selectMoveKeys, selectRowPosition, selectSignature, UNNUMBERED } from "../../../mobile-web/src/terminal/selectPrompt";
import { currentMode, modeChoices } from "../../../mobile-web/src/terminal/agentModes";
import { inputFrameStart, sessionStatus } from "../../../mobile-web/src/terminal/statusLine";
import { readableScreen } from "../../../mobile-web/src/terminal/readableScreen";
import { BRAND } from "../../lib/brand";
import { queuedAnswerWrites, queuedPickerFooter, queuedPickerKeys, queuedQuestionHint, readQueuedPicker, replyPrompt } from "../../../mobile-web/src/screens/terminal/useAsyncAsk";

const lines = (...texts: string[]) => texts.map((text) => ({ text }));
const ESC = String.fromCharCode(27);

describe(`${BRAND.display} Mobile select dialog`, () => {
  it("reads the rows of a model picker, with the highlighted one", () => {
    // The Claude Code shape, after readableScreen stripped the box frame.
    const prompt = readSelectPrompt(lines(
      "Select Model",
      "Switch between Claude models. Applies to this session.",
      "",
      "  1. Default (recommended)   Opus for up to 50% of usage, then Sonnet",
      "❯ 2. Opus                    For complex tasks",
      "  3. Sonnet                  Most efficient for everyday tasks",
      "",
      "Esc to cancel",
    ));
    expect(prompt).toEqual({
      // The heading is read too: a dialog can be several steps, and it is the
      // only thing on screen that says which one.
      title: "Select Model",
      current: 1,
      // Where the rows start: what sits above them is the question they
      // answer, which a caller listing the rows itself still has to show.
      start: 3,
      // …and where that question starts. Here the heading and its blurb are
      // one block, so the question is both the dialog's own text and all the
      // context there is.
      question: 0,
      context: 0,
      options: [
        { index: 0, number: 1, label: "Default (recommended)", description: "Opus for up to 50% of usage, then Sonnet" },
        { index: 1, number: 2, label: "Opus", description: "For complex tasks" },
        { index: 2, number: 3, label: "Sonnet", description: "Most efficient for everyday tasks" },
      ],
    });
  });

  it("reads Claude Code 2.1.304's cold-resume dialog with its cost line as the question", () => {
    // Shown on `--resume` of a long-idle conversation (Pro/Max): the figures are
    // what the answer costs, so they stay with the rows on the phone.
    const body = "This conversation has been inactive for 3d 4h and is 183k tokens long. Resuming it will use about 12% of your 5-hour usage limit.";
    const prompt = readSelectPrompt(lines(
      "Resume this conversation?",
      body,
      "Your unsent message will still be there after you answer.",
      "",
      "❯ 1. Resume",
      "  2. Start a new conversation",
      "     Claude can look this one up if you refer to it later",
      "",
      "Enter to confirm · Esc to resume",
    ), "Claude Code");
    expect(prompt?.title).toBe("Resume this conversation?");
    expect(prompt?.current).toBe(0);
    expect(prompt?.options.map((option) => option.label)).toEqual(["Resume", "Start a new conversation"]);
    expect(prompt?.options[1].description).toBe("Claude can look this one up if you refer to it later");
  });

  it("reads a picker whose rows carry no second column", () => {
    const prompt = readSelectPrompt(lines("› 1. gpt-5-codex", "  2. gpt-5"));
    expect(prompt?.current).toBe(0);
    expect(prompt?.options.map((option) => option.label)).toEqual(["gpt-5-codex", "gpt-5"]);
    expect(prompt?.options[0].description).toBeUndefined();
  });

  it("refuses a numbered list that is not a dialog", () => {
    // An agent answering with a numbered list is exactly what the removed
    // semantic parser used to turn into buttons. No highlight, no list.
    expect(readSelectPrompt(lines(
      "Here is the plan:",
      "1. Read the file",
      "2. Change the function",
      "3. Run the tests",
    ))).toBeNull();
  });

  it("refuses rows that are not one contiguous run", () => {
    // One blank row between rows numbered on at one column is Codex's
    // sign-in menu; two, or a row at another column, end the run.
    expect(readSelectPrompt(lines("❯ 1. Opus", "", "  2. Sonnet"))?.options.map((option) => option.label)).toEqual(["Opus", "Sonnet"]);
    expect(readSelectPrompt(lines("❯ 1. Opus", "", "", "  2. Sonnet"))).toBeNull();
    expect(readSelectPrompt(lines("❯ 1. Opus", "", "      2. Sonnet"))).toBeNull();
    expect(readSelectPrompt(lines("❯ 1. Opus", "", "  3. Sonnet"))).toBeNull();
    expect(readSelectPrompt(lines("❯ 1. Opus", "some output", "  2. Sonnet"))).toBeNull();
    expect(readSelectPrompt(lines("❯ 1. Opus"))).toBeNull();
  });

  it("refuses a run with more than one highlight", () => {
    expect(readSelectPrompt(lines("❯ 1. Opus", "❯ 2. Sonnet"))).toBeNull();
  });

  it("takes the live dialog when an earlier one is still on screen", () => {
    const prompt = readSelectPrompt(lines(
      "❯ 1. Opus",
      "  2. Sonnet",
      "output in between",
      "  1. Opus",
      "  2. Sonnet",
      "❯ 3. Haiku",
    ));
    expect(prompt?.current).toBe(2);
  });

  it("reads the heading a step drew, and the next step's over it", () => {
    // codex-cli 0.153.4: `/model` is two questions, and only the heading says
    // which one is on screen. Both are drawn in the same place.
    const models = readSelectPrompt(lines(
      "Select Model and Effort",
      "Access legacy models by running codex -m <model_name> or in your config.toml",
      "",
      "  1. gpt-6-astra (default)  Our most capable model for complex, demanding work.",
      "\u203a 2. gpt-5.6-sol (current)  Reliable agentic workhorse for everyday tasks.",
      "",
      "Press enter to confirm or esc to go back",
    ));
    expect(models?.title).toBe("Select Model and Effort");
    const levels = readSelectPrompt(lines(
      "Select Reasoning Level for gpt-5.6-sol",
      "",
      "  1. Low (default)   Fast responses with lighter reasoning",
      "\u203a 2. High (current)  Greater reasoning depth for complex problems",
      "",
      "Press enter to confirm or esc to go back",
    ));
    expect(levels?.title).toBe("Select Reasoning Level for gpt-5.6-sol");
    // Which is what tells a sheet that answered the first one that the second
    // is a new question and not the answered list, still painted.
    expect(selectSignature(models!)).not.toBe(selectSignature(levels!));
    // The highlight is not part of it: walking a list is not changing it.
    const walked = readSelectPrompt(lines(
      "Select Reasoning Level for gpt-5.6-sol",
      "",
      "\u203a 1. Low (default)   Fast responses with lighter reasoning",
      "  2. High (current)  Greater reasoning depth for complex problems",
      "",
    ));
    expect(selectSignature(walked!)).toBe(selectSignature(levels!));
  });

  it("collects a Codex model hidden above the visible rows without a hidden-row count", () => {
    // 0.159.3 offers GPT-6.1 Sol first. A short picker can begin at row 2
    // without the `… +N models` note used by Claude's windowed picker.
    const clipped = readSelectPrompt(lines(
      "Select Model and Effort",
      "",
      "  2. gpt-6-astra (current)  Frontier intelligence for the most demanding work.",
      "› 3. gpt-6-sol            Previous generation workhorse model.",
      "  4. gpt-6-luna           Fast and affordable model for easier tasks.",
    ), "Codex");
    expect(clipped?.options.map((option) => option.number)).toEqual([2, 3, 4]);
    const first = mergeSelectRows(null, clipped!);
    expect(missingSelectRow(first, clipped!)).toBe(1);
    expect(selectMoveKeys(clipped!.options[clipped!.current].number, 1)).toEqual([`${ESC}[A`, `${ESC}[A`]);

    const revealed = readSelectPrompt(lines(
      "Select Model and Effort",
      "",
      "› 1. gpt-6.1-sol (default)  Latest workhorse model for coding and everyday work.",
      "  2. gpt-6-astra (current)  Frontier intelligence for the most demanding work.",
      "  3. gpt-6-sol            Previous generation workhorse model.",
    ), "Codex");
    expect(mergeSelectRows(first, revealed!).options.map((option) => option.label)).toContain("gpt-6.1-sol (default)");
    expect(missingSelectRow(mergeSelectRows(first, revealed!), revealed!)).toBeUndefined();
    expect(readSelectPrompt(lines("2. Alpha", "› 3. Beta"), "Claude")).toBeNull();
  });

  it("keeps reading rows past a note wrapped at phone width", () => {
    // codex-cli 0.155.0 at 70 columns: sol's note fits, astra's wraps, and the
    // wrapped line used to end the list after the second row.
    const codex = readSelectPrompt(lines(
      "Select Model and Effort",
      "Access legacy models by running codex -m <model_name> or in your c",
      "",
      "  1. gpt-5.6-sol (default)  Latest frontier agentic coding model.",
      "\u203a 2. gpt-6-astra (current)  Our most capable model for complex,",
      "                            demanding work.",
      "  3. gpt-5.6-terra          Balanced agentic coding model for",
      "                            everyday work.",
      "  4. gpt-5.6-luna           Fast and affordable agentic coding",
      "                            model.",
      "  5. gpt-5.5                Proven previous-generation model for",
      "                            coding and general work.",
      "",
      "Press enter to confirm or esc to go back",
    ));
    expect(codex?.options.map((option) => option.label)).toEqual([
      "gpt-5.6-sol (default)",
      "gpt-6-astra (current)",
      "gpt-5.6-terra",
      "gpt-5.6-luna",
      "gpt-5.5",
    ]);
    expect(codex?.current).toBe(1);
    expect(codex?.title).toBe("Select Model and Effort");
    expect(codex?.options[1].description).toBe("Our most capable model for complex, demanding work.");
    // Claude Code 50 columns wide wraps every note, the same way.
    const claude = readSelectPrompt(lines(
      "   Select model",
      "   Switch between Claude models.",
      "",
      "     1. Default (recommended)  Opus 5 with 1M",
      "                               context",
      "   \u276f 2. Fable \u2714                Fable 5.1 · Most",
      "                               capable",
      "     3. Haiku                  Haiku 4.5 ·",
      "                               Fastest",
    ));
    expect(claude?.options).toHaveLength(3);
    expect(claude?.current).toBe(1);
    expect(claude?.options[2].description).toBe("Haiku 4.5 · Fastest");
  });

  it("ends the run at text shallower than the note's column", () => {
    const prompt = readSelectPrompt(lines(
      "  1. Opus    Big",
      "\u276f 2. Sonnet  Mid",
      "  some output",
      "  3. Haiku   Small",
    ));
    expect(prompt?.options).toHaveLength(2);
    expect(prompt?.options[1].description).toBe("Mid");
  });

  it("reads a question whose notes sit on the rows under each label", () => {
    // Claude Code 2.1.278's AskUserQuestion dialog (`compact-vertical`): the
    // note is its own row, indented to the label, wrapping at the same indent.
    const prompt = readSelectPrompt(lines(
      "←  ☐ Color  ☐ Size  ✔ Submit  →",
      "",
      "Which color should the banner use?",
      "",
      "❯ 1. Red",
      "     Warm and loud",
      "  2. Green",
      "     Calm, and it matches the logo we",
      "     already ship",
      "  3. Blue",
      "  4. Type something.",
      "",
      "  5. Chat about this",
      "",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ));
    expect(prompt?.title).toBe("Which color should the banner use?");
    expect(prompt?.current).toBe(0);
    expect(prompt?.options).toEqual([
      { index: 0, number: 1, label: "Red", description: "Warm and loud" },
      { index: 1, number: 2, label: "Green", description: "Calm, and it matches the logo we already ship" },
      { index: 2, number: 3, label: "Blue", description: undefined },
      { index: 3, number: 4, label: "Type something.", description: undefined },
      { index: 4, number: 5, label: "Chat about this" },
    ]);
    // The highlight walked down: the same dialog, read the same way.
    expect(readSelectPrompt(lines("  1. Red", "     Warm and loud", "❯ 2. Green", "     Calm"))?.current).toBe(1);
  });

  it("keeps an agent's long option note whole", () => {
    // 213 characters, off a live phone: the old 200 cap cut it at "moves to".
    const prompt = readSelectPrompt(lines(
      "☐ Teleport",
      "",
      "Add a \"Teleport here\" button to a cloud tab's Chat view?",
      "",
      "❯ 1. Add the button (Recommended)",
      "     Types the printed `claude --teleport <id>` into the cloud tab's shell, so",
      "     the session continues locally in that same tab and Chat shows its",
      "     conversation. Labelled so it's clear the cloud run moves to this machine.",
      "  2. Leave it",
      "  3. Type something.",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ));
    expect(prompt?.options[0].description).toBe(
      "Types the printed `claude --teleport <id>` into the cloud tab's shell, so the session continues locally in that same tab and Chat shows its conversation. Labelled so it's clear the cloud run moves to this machine.",
    );
  });

  it("keeps a question's preview panel out of its rows", () => {
    // Claude Code 2.1.278's AskUserQuestion with previews, captured off a real
    // session at 215 columns and read back through `readableScreen`: the rows
    // stay on the left and the highlighted row's preview is drawn in a panel
    // beside them. What stands in the rows' second column is that panel's
    // frame, not a note — and the panel's own rows, which `readableScreen`
    // strips the left edge off, end the run.
    const prompt = readSelectPrompt(lines(
      " ☐ Status strip",
      "",
      "In fullscreen Claude, Focus also loses the swipe-in status strip. Restore it from the same frame?",
      "",
      "\u276f 1. Restore it too               \u250c\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2510",
      "  2. Just the question            \u2502 swipe \u2192 on the reading view",
      "\u250c\u2500 Status line \u2500\u2500\u2500\u2500\u2500\u2715\u2510",
      `\u2502 ~/${BRAND.slug}/\u2026/project${BRAND.slug}       \u2502`,
      "",
      "Enter to select \u00b7 \u2191/\u2193 to navigate \u00b7 n to add notes \u00b7 Esc to cancel",
    ), "Claude Code");
    expect(prompt?.current).toBe(0);
    expect(prompt?.options).toEqual([
      { index: 0, number: 1, label: "Restore it too", description: undefined },
      { index: 1, number: 2, label: "Just the question", description: undefined },
    ]);
  });

  it("reads a preview question whose label wraps beside the panel", () => {
    // Claude Code 2.1.300's AskUserQuestion with previews, captured off an
    // 80-column pty and read back through `readableScreen`. A label too long
    // for its column wraps one column LEFT of the label's own, beside the
    // panel; that ended the run, `2.` started one of its own, and the chat
    // showed no question at all.
    const screen = lines(
      "←  ☐ Placement  ☐ Thumbnails  ✔ Submit  →",
      "",
      "Where should the GoodNotes-style file library live?",
      "",
      "❯ 1. Full-screen library          ┌──────────────────────────────────────────┐",
      "    (Recommended)                 │ ┌──────────────────────┐",
      "  2. Keep the side drawer         │ │ Library        + ⋯   │",
      "                                  │ │ │file│ │file│ │file│ │",
      "                                  │ │ │file│ │file│ │file│ │",
      "",
      "                                  Notes: press n to add notes",
      "",
      "  Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · n to add notes · Tab to switch questions ·",
      "Esc to cancel",
    );
    const prompt = readSelectPrompt(screen, "Claude Code", 80);
    expect(prompt?.title).toBe("Where should the GoodNotes-style file library live?");
    expect(prompt?.current).toBe(0);
    expect(prompt?.options).toEqual([
      { index: 0, number: 1, label: "Full-screen library (Recommended)", description: undefined },
      { index: 1, number: 2, label: "Keep the side drawer", description: undefined },
      { index: 2, number: UNNUMBERED, label: "Chat about this" },
    ]);
    // Narrower, the panel's own frame wraps too; the rows read the same.
    expect(readSelectPrompt(lines(
      "❯ 1. Full-screen library       ┌────────────────────┐",
      "    (Recommended)              │ ┌─────────────────",
      "  2. Keep the side drawer      │ ──┐",
      "                               │ │ Library      [+]",
    ), "Claude Code", 56)?.options.map((option) => option.label)).toEqual(["Full-screen library (Recommended)", "Keep the side drawer"]);
    // Text a column shallower without a panel beside it is still not a row's.
    expect(readSelectPrompt(lines("❯ 1. Red", "    (said twice)", "  2. Green"))).toBeNull();
  });

  it("offers a preview question's unnumbered Chat about this row", () => {
    // Claude Code 2.1.300's AskUserQuestion with previews, captured off a
    // 60-column tmux pane and read through `readableScreen`. Only the answers
    // are numbered; `Chat about this` sits under a rule below the notes line,
    // and the phone's chat offered no way to talk the question over.
    const rule = "─".repeat(60);
    const frame = (row: 1 | 2 | "chat") => {
      const rows = [
        " ☐ Colour",
        "",
        "Which colour?",
        "",
        `${row === 1 ? "❯" : " "} 1. Red                         ┌────────────────────────┐`,
        `${row === 1 ? " " : "❯"} 2. Green                       │ ---                    │`,
        "                                 │  |GREEN|               │",
        "                                 │   ^^^^^^               │",
        "                                 └────────────────────────┘",
        "",
        "                                 Notes: press n to add notes",
        "",
        rule,
        // The answer above keeps its `❯` while this row has the highlight:
        // the panel still previews it.
        `${row === "chat" ? "❯" : " "} Chat about this`,
        "",
        "Enter to select · ↑/↓ to navigate · n to add notes · Esc to",
        "cancel",
      ];
      return readableScreen({ length: rows.length, getLine: (index) => ({ translateToString: () => rows[index] }) }).lines;
    };
    const first = readSelectPrompt(frame(1), "Claude Code", 60);
    expect(first?.title).toBe("Which colour?");
    expect(first?.current).toBe(0);
    expect(first?.options).toEqual([
      { index: 0, number: 1, label: "Red", description: undefined },
      { index: 1, number: 2, label: "Green", description: undefined },
      { index: 2, number: UNNUMBERED, label: "Chat about this" },
    ]);
    // Walked onto from the first row: two ↓, one past each answer.
    expect(selectKeys(first!.current, 2)).toEqual([`${ESC}[B`, `${ESC}[B`, "\r"]);
    expect(readSelectPrompt(frame(2), "Claude Code", 60)?.current).toBe(1);
    const chat = frame("chat");
    expect(readSelectPrompt(chat, "Claude Code", 60)?.current).toBe(2);
    // Highlighted, it opens with the input line's `❯`: still the question.
    expect(inputFrameStart(chat, "Claude Code")).toBe(chat.length);
    // A question without previews numbers it, still under its own rule —
    // and highlighted, it is the one row marked.
    const plain = (chatRow: boolean) => {
      const rows = [
        "Which size?",
        "",
        `${chatRow ? " " : "❯"} 1. Small`,
        "     A small size option.",
        "  2. Large",
        "     A large size option.",
        "  3. Type something.",
        rule,
        `${chatRow ? "❯" : " "} 4. Chat about this`,
        "",
        "Enter to select · ↑/↓ to navigate · Esc to cancel",
      ];
      return readableScreen({ length: rows.length, getLine: (index) => ({ translateToString: () => rows[index] }) }).lines;
    };
    const plainFirst = readSelectPrompt(plain(false), "Claude Code", 60);
    expect(plainFirst?.current).toBe(0);
    expect(plainFirst?.options.slice(2)).toEqual([
      { index: 2, number: 3, label: "Type something.", description: undefined },
      { index: 3, number: 4, label: "Chat about this" },
    ]);
    expect(readSelectPrompt(plain(true), "Claude Code", 60)?.current).toBe(3);
    // A dialog that draws it among its rows has it once.
    expect(readSelectPrompt(lines(
      "❯ 1. Red",
      "  2. Green",
      "  3. Chat about this",
      "",
      "Enter to select · ↑/↓ to navigate · Esc to cancel",
    ))?.options.map((option) => option.label)).toEqual(["Red", "Green", "Chat about this"]);
  });

  it("shows a fenced plan from its top, blanks and all", () => {
    // Claude Code 2.1.300's plan approval, captured off a 56-column pty and
    // read through `readableScreen` (`R` = the line under a dropped rule). The
    // plan's paragraphs are blank-separated, so read block by block the
    // context was its last 8 lines: the phone's plan began inside item 1.
    const screen = [
      "R  Ready to code?",
      "",
      "  Here is Claude's plan:",
      "R  Plan: Move the Phone File List into a Library View",
      "",
      "  This plan describes how to take the file list",
      "  currently shown for a connected phone.",
      "",
      "  1. Extract the phone file list data into a",
      "     standalone source that the library can consume.",
      "     Separate the code that enumerates files on the",
      "     phone from any UI code that currently displays",
      "     them.",
      "  2. Build the library view that renders those items",
      "     in a browsable layout. Reuse the existing",
      "     library components for grids, sorting, and",
      "     filtering wherever possible. Add the     ↓",
      "R  Claude has written up a plan and is ready to",
      "  execute. Would you like to proceed?",
      "",
      "  ❯ 1. Yes, and use auto mode",
      "    2. Yes, manually approve edits",
      "    3. Tell Claude what to change",
      "       shift+tab to approve with this feedback",
      "",
      "  ctrl+g to edit in Vim ·",
    ].map((row) => (row.startsWith("R") ? { text: row.slice(1), afterRule: true } : { text: row }));
    const prompt = readSelectPrompt(screen, "Claude Code", 56);
    expect(prompt?.question).toBe(17);
    expect(screen[prompt!.context].text.trim()).toBe("Plan: Move the Phone File List into a Library View");
    expect(prompt?.options.map((option) => option.label)).toEqual(["Yes, and use auto mode", "Yes, manually approve edits", "Tell Claude what to change"]);
  });

  it("reads 2.1.345's multi-select question, redrawn without the Chat row, in one pass", () => {
    const prompt = readSelectPrompt(lines(
      "  Ask  Colours ✔   Layout   Submit",
      "  Which colours should the probe use?",
      "  ❯ 1. [✔] Red",
      "           warm",
      "    2. [ ] Blue",
      "           cool",
      "    3. [ ] Green",
      "           calm",
      "    4. [ ] Type something else",
      "       Next",
      "  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel",
    ), "Claude Code");
    expect(prompt?.options.map((option) => option.label)).toEqual(["[✔] Red", "[ ] Blue", "[ ] Green", "[ ] Type something else", "Next"]);
    expect(prompt?.options.filter(freeTextRow)).toHaveLength(1);
    expect(dialogFooterShown(lines("  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel"))).toBe(true);
    expect(dialogFooterShown(lines("  tab to amend · esc to cancel"))).toBe(false);
  });

  it("reads 2.1.349's approval of `git status` in an untrusted repository, its warning as context", () => {
    // Captured on 2.1.351 (repo_trust.py, VERIFY_REPO_MODE=default) through readableScreen: the warning's
    // frame stripped, a blank over the question, and three rows (no `don't ask again`).
    const screen = [
      { text: " Bash command", afterRule: true },
      { text: " git status", afterRule: true },
      { text: "" },
      { text: "This project's git repository isn't trusted. Its settings can make git run programs. If you trust it," },
      { text: "start Claude Code there once and accept the trust dialog, or name it with --add-dir at the start, which" },
      { text: "also loads its skills and commands. Its folder:" },
      { text: "\"/work/repo\"" },
      { text: "" },
      { text: " Do you want to proceed?" },
      { text: " ❯ 1. Yes" },
      { text: "   2. Yes, and switch to auto mode · auto mode handles these prompts for you" },
      { text: "   3. No" },
      { text: "" },
      { text: " tab to amend · esc to cancel" },
    ];
    const prompt = readSelectPrompt(screen, "Claude Code");
    expect(prompt?.title).toBe("Do you want to proceed?");
    expect(prompt?.options.map((option) => option.label)).toEqual(["Yes", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"]);
    expect(prompt?.current).toBe(0);
    expect(prompt?.question).toBe(8);
  });

  it("reads 2.1.352's reworded approval of `git status`, a longer warning naming the trust command", () => {
    // Captured on 2.1.352 (repo_trust.py `home`, VERIFY_REPO_MODE=default): the folder sits below a home
    // folder that is a git repository; the warning is one line longer, the three rows are the same.
    const screen = [
      { text: " Bash command", afterRule: true },
      { text: " git status", afterRule: true },
      { text: "" },
      { text: "The git repository this project is in isn't trusted. Its settings can make git run programs. If you trust" },
      { text: "it, run claude --permission-mode manual in this project and accept the trust dialog, or name it with" },
      { text: "--add-dir at the start, which also loads its skills and commands. Its folder:" },
      { text: "\"/home/me\"" },
      { text: "" },
      { text: " Do you want to proceed?" },
      { text: " ❯ 1. Yes" },
      { text: "   2. Yes, and switch to auto mode · auto mode handles these prompts for you" },
      { text: "   3. No" },
      { text: "" },
      { text: " tab to amend · esc to cancel" },
    ];
    const prompt = readSelectPrompt(screen, "Claude Code");
    expect(prompt?.title).toBe("Do you want to proceed?");
    expect(prompt?.options.map((option) => option.label)).toEqual(["Yes", "Yes, and switch to auto mode · auto mode handles these prompts for you", "No"]);
    expect(prompt?.current).toBe(0);
    expect(prompt?.question).toBe(8);
  });

  it("tells a dialog on screen by its footer, read or not", () => {
    expect(dialogFooterShown(lines("❯ 1. A", "  2. B", "", "Enter to select · ↑/↓ to navigate · n to add notes ·", "Esc to cancel", ""))).toBe(true);
    expect(dialogFooterShown(lines("Accessing workspace:", "❯ No, exit", "", "Enter to confirm · Esc to cancel"))).toBe(true);
    // 2.1.341 writes its key hints in lower case.
    expect(dialogFooterShown(lines("Accessing workspace:", "❯ No, exit", "", "enter to confirm · esc to cancel"))).toBe(true);
    expect(dialogFooterShown(lines("Press enter to confirm or esc to go back"))).toBe(true);
    // The input box's own hints, and a footer scrolled up past the screen's
    // bottom, are not a dialog waiting.
    expect(dialogFooterShown(lines("❯ ", "? for shortcuts", "⏵⏵ auto mode on (shift+tab to cycle)"))).toBe(false);
    expect(dialogFooterShown(lines("Enter to select · ↑/↓ to navigate", "● Done.", "Next answer", "more", "and more", "❯ "))).toBe(false);
  });

  it("offers a multi-select question's unnumbered Submit row", () => {
    // Claude Code 2.1.286's AskUserQuestion with `multiSelect`, captured off a
    // 46×30 pane through the phone's own attach and `readableScreen`. Enter on
    // a checkbox row only ticks it; the question is sent from `Submit`, a row
    // with no number that used to be read as the row above's note — so the
    // phone ticked boxes and the question stayed up as answered.
    const screen = (highlight: number) => {
      const marker = (row: number) => (row === highlight ? "❯" : " ");
      return lines(
        "←  ☒ Colours  ✔ Submit  →",
        "",
        "Which colours do you like?",
        "",
        `${marker(0)} 1. [✔] Red`,
        "         A warm, vibrant colour",
        `${marker(1)} 2. [ ] Green`,
        "         A cool, natural colour",
        `${marker(2)} 3. [ ] Blue`,
        `${marker(3)} 4. [ ] Type something`,
        `${marker(4)}    Submit`,
        `${marker(5)} 5. Chat about this`,
        "",
        "Enter to select · ↑/↓ to navigate · Esc to cancel",
      );
    };
    const prompt = readSelectPrompt(screen(0), "Claude Code");
    expect(prompt?.options).toEqual([
      { index: 0, number: 1, label: "[✔] Red", description: "A warm, vibrant colour" },
      { index: 1, number: 2, label: "[ ] Green", description: "A cool, natural colour" },
      { index: 2, number: 3, label: "[ ] Blue", description: undefined },
      { index: 3, number: 4, label: "[ ] Type something", description: undefined },
      { index: 4, number: UNNUMBERED, label: "Submit" },
      { index: 5, number: 5, label: "Chat about this", description: undefined },
    ]);
    // The highlight walks onto it in screen order, so a tap reaches it.
    expect(selectKeys(prompt!.current, 4)).toEqual(["\u001b[B", "\u001b[B", "\u001b[B", "\u001b[B", "\r"]);
    // Highlighted, it is still the dialog's row — not the input box's `❯`.
    const onSubmit = screen(4);
    expect(readSelectPrompt(onSubmit, "Claude Code")?.current).toBe(4);
    expect(inputFrameStart(onSubmit, "Claude Code")).toBe(onSubmit.length);
    // A question with more to come says `Next` there instead.
    const next = screen(4).map((line) => ({ text: line.text.replace("Submit", "Next") }));
    expect(readSelectPrompt(next, "Claude Code")?.options[4].label).toBe("Next");
    // Only under a checkbox row: an ordinary list's `Submit` line is not a row.
    expect(readSelectPrompt(lines("❯ 1. Red", "  2. Green", "   Submit"))?.options).toHaveLength(2);
  });

  it("keeps reading a Codex question whose label wraps beside its note", () => {
    // codex-rs request_user_input `long_option_text` snapshot, narrowed: the
    // label wraps at its own column while the note wraps at the note's.
    const prompt = readSelectPrompt(lines(
      "  Question 1/1 (1 unanswered)",
      "  Choose one option.",
      "",
      "  › 1. Job: running/completed/failed/    Keep async job statuses",
      "       expired (Recommended)             for progress tracking.",
      "    2. Add a short status model          Simpler labels.",
      "",
      "  tab to add notes | enter to submit answer | esc to interrupt",
    ));
    expect(prompt?.title).toBe("Question 1/1 (1 unanswered)");
    expect(prompt?.options).toEqual([
      { index: 0, number: 1, label: "Job: running/completed/failed/ expired (Recommended)", description: "Keep async job statuses for progress tracking." },
      { index: 1, number: 2, label: "Add a short status model", description: "Simpler labels." },
    ]);
  });

  it("reads Codex's queued async question once shift+← opened it", () => {
    // Codex 0.169.0, request_user_input_async opened from its queue while the
    // turn works on (scripts/verify-cli/codex/async_question.py, `opened`).
    const screen = lines(
      "? Which window shows the bug?",
      "  • Main window",
      "  • Popped-out window",
      "  • Phone",
      "• Working (8s • esc to interrupt)",
      "• Queued follow-up inputs",
      "  Which window shows the bug?",
      "  › 1. Main window",
      "    2. Popped-out window",
      "    3. Phone",
      "    4. Other",
      "  enter submit   ^] skip   shift+→ main prompt",
    );
    const prompt = readSelectPrompt(screen, "Codex", 110);
    expect(prompt?.options.map((option) => option.label)).toEqual(["Main window", "Popped-out window", "Phone", "Other"]);
    expect(prompt?.current).toBe(0);
    // Which queued question it is: its words above the rows, as wrapped — not
    // the echo of the ask further up — and every row the asked option.
    const asked = { question: "Which window shows the bug?", options: [{ label: "Main window" }, { label: "Popped-out window" }, { label: "Phone" }] };
    expect(readQueuedPicker(screen, asked)).toEqual({ current: 1 });
    expect(readQueuedPicker(screen, { ...asked, question: "Which file?" })).toBeNull();
    expect(readQueuedPicker(screen, { ...asked, options: [{ label: "Main window" }, { label: "Popped-out window" }, { label: "Tablet" }] })).toBeNull();
    const wrapped = lines("• Queued follow-up inputs", "  Which window shows", "  the bug?", "  › 1. Main window", "    2. Phone", "    3. Other", "  enter submit   ^] skip   shift+→ main prompt");
    expect(readQueuedPicker(wrapped, { question: asked.question, options: [{ label: "Main window" }, { label: "Phone" }] })).toEqual({ current: 1 });
    // A picker that is not the queue's (a blocking question) is never taken for it.
    const blocking = lines("  Which window shows the bug?", "  › 1. Main window", "    2. Phone", "  enter to submit answer");
    expect(readQueuedPicker(blocking, { question: asked.question, options: [{ label: "Main window" }, { label: "Phone" }] })).toBeNull();
    // Still queued, only the hint on screen: nothing to answer there yet.
    expect(readSelectPrompt(lines("• Queued follow-up inputs", "  ? 1 question", "    shift+← to answer", "› Ask Codex to do anything"), "Codex")).toBeNull();
  });

  it("answers Codex's queued question with typed words", () => {
    // Codex 0.172.0 (`async_question.py … free`): a question without options
    // opens a bare field; with options the words go onto `Other`.
    const open = lines(
      "• Queued follow-up inputs",
      "  If you have it handy, what is your hand length (wrist crease to middle fingertip) and palm width across",
      "  the knuckles, in mm? I can use those for the fit check.",
      "  Type your answer",
      "  enter submit   ^] skip   shift+→ main prompt",
    );
    const free = { question: "If you have it handy, what is your hand length (wrist crease to middle fingertip) and palm width across the knuckles, in mm? I can use those for the fit check." };
    expect(readQueuedPicker(open, free)).toEqual({ current: 0 });
    expect(queuedAnswerWrites({ current: 0 }, free, "190 and\n85 mm")).toEqual(["190 and 85 mm", "\r"]);
    expect(readQueuedPicker(open, { question: "Another?" })).toBeNull();
    // Words already in the field are the user's own: nothing is typed onto them.
    const typed = readQueuedPicker([...open.slice(0, 3), ...lines("  190"), ...open.slice(4)], free);
    expect(typed).toEqual({ current: 0, typed: "190" });
    expect(queuedAnswerWrites(typed!, free, "85")).toEqual([]);
    const asked = { question: "Which window?", options: [{ label: "Main" }, { label: "Phone" }] };
    const picker = lines("  Which window?", "  › 1. Main", "    2. Phone", "    3. Other", "  enter submit   ^] skip   shift+→ main prompt");
    expect(queuedAnswerWrites(readQueuedPicker(picker, asked)!, asked, "Tablet")).toEqual(["\u001b[B", "\u001b[B", "Tablet", "\r"]);
    expect(readQueuedPicker(lines("  Which window?", "    1. Main", "    2. Phone", "  › 3. Tablet", "  enter submit   ^] skip   shift+→ main prompt"), asked)).toEqual({ current: 3, typed: "Tablet" });
    // Opened in the pane, the live card's `Other` row takes words too.
    const other = readSelectPrompt(picker, "Codex")!.options[2];
    expect(freeTextRow(other)).toBe(true);
    // Several questions: the older one is up, and how many wait.
    expect(queuedPickerFooter(lines("  enter submit   ^] skip   shift+→ main prompt   shift+← next question"))).toEqual({ start: 0, next: true });
    expect(queuedQuestionHint(lines("• Queued follow-up inputs", "  ? 2 questions", "    shift+← to answer", "› Ask Codex"))).toBe(true);
    // Once a prompt is queued the key edits that, and the question is gone.
    expect(queuedQuestionHint(lines("• Queued follow-up inputs", "  ↳ words", "    shift+← edit last queued message", "› Ask Codex"))).toBe(false);
    expect(replyPrompt(free, " 190 ")).toBe(`Re: ${free.question}\n190`);
    expect(replyPrompt(asked, 1)).toBe("Re: Which window?\nPhone");
  });

  it("reads Codex's queued picker taller than its area, whatever page is showing", () => {
    // Codex 0.171.0 and 0.172.0 (`async_question.py … long`, `many` at 80x12):
    // 13 rows in six, scrolled with the highlight, the queue's heading gone,
    // the footer saying `option N/13`. Every row is read off its printed number.
    const asked = { question: "Which of the twelve builds broke?", options: Array.from({ length: 12 }, (_, i) => ({ label: `Build ${String(i + 1).padStart(2, "0")}` })) };
    const title = "  Which of the twelve builds broke?";
    const row = (n: number, marked = false) => `${marked ? "  › " : "    "}${n}. ${n === 13 ? "Other" : `Build ${String(n).padStart(2, "0")}`}`;
    const footer = (n: number) => `  enter submit   ^] skip   option ${n}/13   shift+→ main prompt`;
    const top = lines(title, row(1, true), row(2), row(3), row(4), row(5), row(6), footer(1));
    expect(readQueuedPicker(top, asked)).toEqual({ current: 1 });
    expect(queuedPickerKeys({ current: 1 }, 11)).toEqual([...Array(11).fill("\u001b[B"), "\r"]);
    // PageDown: rows 2–7, the highlight on the last one, which starts off-screen for 12.
    const paged = lines(title, row(2), row(3), row(4), row(5), row(6), row(7, true), footer(7));
    expect(readQueuedPicker(paged, asked)).toEqual({ current: 7 });
    expect(queuedPickerKeys({ current: 7 }, 11)).toEqual([...Array(5).fill("\u001b[B"), "\r"]);
    expect(queuedPickerKeys({ current: 7 }, 0)).toEqual([...Array(6).fill("\u001b[A"), "\r"]);
    // The end: `Other` highlighted, rows 8–12 above it.
    const end = lines(title, row(8), row(9), row(10), row(11), row(12), row(13, true), footer(13));
    expect(readQueuedPicker(end, asked)).toEqual({ current: 13 });
    expect(queuedPickerKeys({ current: 13 }, 11)).toEqual(["\u001b[A", "\r"]);
    // Not this question: other options under the same words, or a list of another length.
    expect(readQueuedPicker(paged, { ...asked, options: asked.options.map((option) => ({ label: option.label.replace("Build", "Job") })) })).toBeNull();
    expect(readQueuedPicker(paged, { ...asked, options: asked.options.slice(0, 8) })).toBeNull();
    // A blocking question's footer is not the queue's.
    expect(readQueuedPicker(lines(title, row(1, true), row(2), "  enter to submit answer   option 1/13"), asked)).toBeNull();
  });

  it("reads Codex's queued picker whose rows are several lines tall", () => {
    // Codex 0.171.0 and 0.172.0, `tall` at 60x16: each option is four lines,
    // the pane shows two of them, the footer wraps, and a scrolled page opens
    // on the tail of the row above the highlight.
    const options = [..."ABCDE"].map((c) => ({ label: `Plan ${c}: first, second, third line 1 of plan ${c}, long enough to wrap in a narrow pane line 2 of plan ${c}, long enough to wrap in a narrow pane line 3 of plan ${c}, long enough to wrap in a narrow pane` }));
    const asked = { question: "Which of these plans should the agent follow?", options };
    const title = "  Which of these plans should the agent follow?";
    const body = (c: string, mark: string) => [`  ${mark} ${"ABCDE".indexOf(c) + 1}. Plan ${c}: first, second, third`, ...[1, 2, 3].flatMap((n) => [`       line ${n} of plan ${c}, long enough to wrap in a narrow  `, "       pane"])];
    const footer = (n: number) => [`  enter submit   ^] skip   option ${n}/6`, "  shift+→ main prompt"];
    // Opened: Plan A whole, Plan B cut after its second line.
    const opened = lines(title, ...body("A", "›"), ...body("B", " ").slice(0, 2), ...footer(1));
    expect(readQueuedPicker(opened, asked)).toEqual({ current: 1 });
    // One page down (0.172.0): the page opens on Plan A's last two lines.
    const paged = lines(title, "       line 3 of plan A, long enough to wrap in a narrow", "       pane", ...body("B", "›"), ...footer(2));
    expect(readQueuedPicker(paged, asked)).toEqual({ current: 2 });
    expect(queuedPickerKeys({ current: 2 }, 4)).toEqual([...Array(3).fill("\u001b[B"), "\r"]);
    // Plan E highlighted, `Other` below the area.
    const last = lines(title, "       line 3 of plan D, long enough to wrap in a narrow", "       pane", ...body("E", "›"), ...footer(5));
    expect(readQueuedPicker(last, asked)).toEqual({ current: 5 });
    // The same page under another set of plans is not it.
    expect(readQueuedPicker(last, { ...asked, options: options.map((option) => ({ label: option.label.replace("Plan", "Step") })) })).toBeNull();
  });

  it("bounds a Codex question to the dialog, not to the session above it", () => {
    // The real screen of a codex 0.155.1 tab that had not been prompted yet
    // (captured off the pane, replayed through xterm): its whole startup
    // banner sits above the question, and used to be shown as what the rows
    // answered. The question is the block right above them; the context stops
    // at the line that says why it is being asked.
    const prompt = readSelectPrompt(lines(
      ">_ OpenAI Codex (v0.155.1)",
      "model:     gpt-6-astra high   /model to change",
      `directory: ~/${BRAND.slug}/projects/project${BRAND.slug}`,
      "",
      "  Tip: New Use /fast to enable our fastest inference with increased plan usage.",
      "",
      "⚠ clamping SessionEnd hook timeout to 3s in /home/user/.codex/config.toml",
      "",
      "• Automatically switched to Luna Reserve high due to usage limits.",
      "",
      "  You’re now using Luna, a faster model for simpler tasks.",
      "  Add credits or upgrade to continue using the most advanced models, or wait for usage to reset after 15:55.",
      "",
      "› 1. Upgrade",
      "  2. Add Credits",
      "  3. Continue with Luna Reserve",
      "",
      "  Press enter to confirm or esc to continue working",
    ), "Codex");
    expect(prompt?.options.map((option) => option.label)).toEqual(["Upgrade", "Add Credits", "Continue with Luna Reserve"]);
    expect(prompt?.start).toBe(13);
    expect(prompt?.question).toBe(10);
    expect(prompt?.context).toBe(8);
  });

  it("keeps the block above a permission dialog's question — the file it asks about", () => {
    // Claude Code's edit prompt: what is being approved stands above a blank
    // line, so the question alone would not say what the answer applies to.
    const prompt = readSelectPrompt(lines(
      "I'll add the clear button.",
      "",
      "Edit file",
      "  src/lib/i18n.ts",
      "",
      "Do you want to make this edit to i18n.ts?",
      "❯ 1. Yes",
      "  2. No",
    ));
    expect(prompt?.start).toBe(6);
    expect(prompt?.question).toBe(5);
    expect(prompt?.context).toBe(2);
  });

  it("reads a Codex list too narrow for two columns, its notes stacked under the rows", () => {
    // codex-rs list_selection_view `narrow_width_preserves_rows` snapshot.
    const prompt = readSelectPrompt(lines(
      "  Debug",
      "",
      "› 1. Item 1",
      "             xxxxxxxxx",
      "             x",
      "  2. Item 2",
      "             xxxxxxxxx",
    ));
    expect(prompt?.options.map((option) => [option.label, option.description])).toEqual([
      ["Item 1", "xxxxxxxxx x"],
      ["Item 2", "xxxxxxxxx"],
    ]);
  });

  it("reads Gemini CLI's radio dot as the highlight, on a Gemini or Qwen tab only", () => {
    // gemini-cli 0.56 BaseSelectionList: the dot, the number, then the label
    // with its note (AskUser's description, a sublabel) on the row under it.
    const screen = lines(
      "Which color should the banner use?",
      "",
      "  1.  Red",
      "      Warm and loud",
      "● 2.  Green",
      "  3.  Enter a custom value",
    );
    for (const agent of ["Gemini", "Qwen Code"]) {
      const prompt = readSelectPrompt(screen, agent);
      expect(prompt?.current).toBe(1);
      expect(prompt?.options.map((option) => option.label)).toEqual(["Red", "Green", "Enter a custom value"]);
      expect(prompt?.options[0].description).toBe("Warm and loud");
    }
    // On Claude Code (Linux) and Kimi Code `●` opens an answer, and an answer
    // opening with a numbered list is no dialog.
    const answer = lines("● 1. Read the file", "  2. Change the function");
    expect(readSelectPrompt(answer, "Claude")).toBeNull();
    expect(readSelectPrompt(answer)).toBeNull();
    expect(readSelectPrompt(answer, "Gemini")?.current).toBe(0);
  });

  it("does not take text shallower than the label for its note", () => {
    const prompt = readSelectPrompt(lines("❯ 1. Red", "  2. Green", "    not a note", "  3. Blue"));
    expect(prompt?.options.map((option) => option.label)).toEqual(["Red", "Green"]);
    expect(prompt?.options[1].description).toBeUndefined();
  });

  it("does not take Claude's spinner above a mid-turn picker for its heading", () => {
    // `/model` opened while a turn runs is drawn right under the spinner, with
    // no blank between them — and the spinner's verb and timer change every
    // tick, so as the heading every repaint read as a new step.
    const read = (spinner: string) => readSelectPrompt(lines(
      "Some answer text.",
      "",
      spinner,
      "Select model",
      "Switch between Claude models.",
      "",
      "  1. Default (recommended)   Opus",
      "❯ 2. Sonnet                  Everyday tasks",
    ));
    const first = read("✻ Wiggling… (12s · ↓ 2.1k tokens)");
    const later = read("✶ Whirring… (13s · ↓ 2.2k tokens)");
    expect(first?.title).toBe("Select model");
    expect(first?.question).toBe(3);
    // Nothing above the spinner is the dialog's.
    expect(first?.context).toBe(3);
    expect(selectSignature(first!)).toBe(selectSignature(later!));
  });

  it("leaves a dialog untitled rather than titling it with the output above it", () => {
    const prompt = readSelectPrompt(lines(
      "I read the three files and they agree on the shape of the fix,",
      "which is to move the guard up into the caller so the two paths",
      "cannot disagree about it, and then delete the second check.",
      "Which one should I write first?",
      "",
      "\u276f 1. The caller",
      "  2. The callee",
    ));
    expect(prompt?.options).toHaveLength(2);
    expect(prompt?.title).toBeUndefined();
  });

  it("titles a permission prompt whose question sits under a dropped rule", () => {
    // Claude Code 2.1.286, after readableScreen dropped its dashed `╌` rules:
    // no blank separates the question from the command above it any more.
    const prompt = readSelectPrompt([
      { text: " Bash command" },
      { text: " Write Unix timestamp to a.txt" },
      { text: " date +%s > a.txt", afterRule: true },
      { text: " Do you want to proceed?", afterRule: true },
      { text: " \u276f 1. Yes" },
      { text: "   2. No" },
    ]);
    expect(prompt?.options).toHaveLength(2);
    expect(prompt?.title).toBe("Do you want to proceed?");
  });

  // Claude Code 2.1.286 asking to overwrite a plan file in a 60-column pane:
  // the diff runs right up to the dashed rule over the question, and option 2
  // wraps at the pane's edge onto its label's column.
  const OVERWRITE = [
    { text: "  14 +- Preserve original PDF integrity or export cleanly" },
    { text: "  15 +- Fast, responsive interaction even with large docume" },
    { text: "     +nts" },
    { text: "  16 +- Clear visual feedback for all markup actions" },
    { text: " Do you want to overwrite plan.md?", afterRule: true },
    { text: " ❯ 1. Yes" },
    { text: "   2. Yes, and switch to accept edits (auto-approve file" },
    { text: "      edits and common file commands) for this session" },
    { text: "      (shift+tab)" },
    { text: "   3. No" },
  ];

  it("ends a permission prompt's question at the rule over it, leaving the diff as context", () => {
    const prompt = readSelectPrompt(OVERWRITE, "Claude Code", 60);
    expect(prompt?.title).toBe("Do you want to overwrite plan.md?");
    expect(prompt?.question).toBe(4);
    expect(prompt?.context).toBe(0);
  });

  it("keeps a long command's whole permission dialog above its rows", () => {
    // Claude Code 2.1.287's dangerous-rm prompt in auto mode, after
    // readableScreen dropped its rules: tool, description, the command
    // fenced in dashed rules, why it asks and the auto-deny countdown, one
    // block. Capped at ten lines, the phone showed the command's tail under
    // no heading.
    const command: { text: string; afterRule?: boolean }[] = Array.from({ length: 12 }, (_, line) => ({ text: ` diff -U0 $S/cum${line}/a.ts $S/cum${line + 1}/a.ts | grep '^[-+]' |` }));
    command[0] = { ...command[0], afterRule: true };
    const screen = [
      { text: "⏺ Building the nine snapshots." },
      { text: "" },
      { text: " Bash command", afterRule: true },
      { text: " Count each commit's changed lines per file" },
      ...command,
      { text: " Dangerous rm operation on possibly-empty variable path: $B/$f in `rm -f $B/$f`", afterRule: true },
      { text: " ⚠ Claude Code will automatically deny this request in 1:23, to avoid blocking progress on an unattended session" },
      { text: "" },
      { text: " Do you want to proceed?" },
      { text: " ❯ 1. Yes" },
      { text: "   2. No" },
    ];
    const prompt = readSelectPrompt(screen, "Claude Code");
    expect(prompt?.title).toBe("Do you want to proceed?");
    expect(prompt?.question).toBe(screen.length - 3);
    expect(screen[prompt?.context ?? -1].text).toBe(" Bash command");
  });

  it("reads past a fenced command set off with blanks to the tool and its description", () => {
    // Claude Code 2.1.337's Bash prompt (stub turn, 120 columns), after
    // readableScreen dropped the solid rule over the dialog and the dashed
    // fence around the command: a blank now stands on each side of the fence,
    // so the command is a block of its own and the walk stopped at it.
    const screen = [
      { text: "● Probing" },
      { text: "  ⎿  $ python3 -c \"print(1)\"" },
      { text: "" },
      { text: " Bash command", afterRule: true },
      { text: " probe" },
      { text: "" },
      { text: " python3 -c \"print(1)\"", afterRule: true, afterFence: true },
      { text: "" },
      { text: " Do you want to proceed?" },
      { text: " ❯ 1. Yes" },
      { text: "   2. Yes, and don’t ask again for: python3 *" },
      { text: "   3. No" },
    ];
    const prompt = readSelectPrompt(screen, "Claude Code");
    expect(prompt?.title).toBe("Do you want to proceed?");
    expect(prompt?.question).toBe(8);
    expect(screen[prompt?.context ?? -1].text).toBe(" Bash command");
  });

  it("keeps a long fenced command and its heading when blanks set the fence off", () => {
    const command = Array.from({ length: 14 }, (_, line) => ({ text: ` step ${line} &&` }));
    const screen = [
      { text: "● Running the steps" },
      { text: "" },
      { text: " Bash command", afterRule: true },
      { text: " Run every step" },
      { text: "" },
      { ...command[0], afterRule: true, afterFence: true },
      ...command.slice(1),
      { text: "" },
      { text: " Do you want to proceed?" },
      { text: " ❯ 1. Yes" },
      { text: "   2. No" },
    ];
    const prompt = readSelectPrompt(screen, "Claude Code");
    expect(screen[prompt?.context ?? -1].text).toBe(" Bash command");
  });

  it("still stops at output above a block under a solid rule", () => {
    // No fence: a ruled block over the question is where the dialog begins,
    // and the output above it stays out.
    const output = Array.from({ length: 4 }, (_, line) => ({ text: `output ${line}` }));
    const screen = [
      ...output,
      { text: "" },
      { text: " Pick a colour", afterRule: true },
      { text: "" },
      { text: " Which one?" },
      { text: " ❯ 1. Red" },
      { text: "   2. Blue" },
    ];
    const prompt = readSelectPrompt(screen, "Claude Code");
    expect(screen[prompt?.context ?? -1].text).toBe(" Pick a colour");
  });

  it("still bounds a block of plain output above a question", () => {
    const output = Array.from({ length: 15 }, (_, line) => ({ text: `output ${line}` }));
    const prompt = readSelectPrompt([...output, { text: "" }, { text: "Pick one?" }, { text: "❯ 1. A" }, { text: "  2. B" }]);
    expect(prompt?.context).toBe(6);
  });

  it("rejoins a row's label wrapped at the pane's edge instead of reading it as a note", () => {
    const prompt = readSelectPrompt(OVERWRITE, "Claude Code", 60);
    expect(prompt?.options.map((option) => [option.label, option.description])).toEqual([
      ["Yes", undefined],
      ["Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)", undefined],
      ["No", undefined],
    ]);
    // A short label's note under it stays a note at any width.
    const question = readSelectPrompt(lines("❯ 1. Red", "     Warm and loud", "  2. Green"), "Claude Code", 60);
    expect(question?.options[0]).toMatchObject({ label: "Red", description: "Warm and loud" });
  });

  it("rejoins a label 2.1.325 wrapped one column short of the pane's edge", () => {
    // verify-cli claude/2.1.325/prompt/prompt@60x30: `these` would have ended
    // in column 60, where 2.1.323 put it; 2.1.325 leaves that column free.
    const prompt = readSelectPrompt([
      { text: " Do you want to proceed?" },
      { text: " ❯ 1. Yes" },
      { text: "   2. Yes, and don’t ask again for: python3 *" },
      { text: "   3. Yes, and switch to auto mode · auto mode handles " },
      { text: "      these prompts for you" },
      { text: "   4. No" },
    ], "Claude Code", 60);
    expect(prompt?.options.map((option) => [option.label, option.description])).toEqual([
      ["Yes", undefined],
      ["Yes, and don’t ask again for: python3 *", undefined],
      ["Yes, and switch to auto mode · auto mode handles these prompts for you", undefined],
      ["No", undefined],
    ]);
  });

  it("knows Claude's free-text row and types into it", () => {
    const single = readSelectPrompt(lines(
      "Which database?",
      "",
      "❯ 1. PostgreSQL",
      "     Relational",
      "  2. SQLite",
      "  3. Type something.",
      "  4. Chat about this",
    ), "Claude Code");
    const other = single!.options[2];
    expect(freeTextRow(other)).toBe(true);
    expect(single!.options.filter(freeTextRow)).toHaveLength(1);
    // Walk onto the field, type the words as one line, Enter.
    expect(freeTextWrites(single!.current, other, " use\n DuckDB ")).toEqual([`${ESC}[B`, `${ESC}[B`, "use DuckDB", "\r"]);
    expect(freeTextWrites(single!.current, other, "   ")).toEqual([]);

    // On a multi-select question typing ticks the box; Enter would untick it.
    const multi = readSelectPrompt(lines(
      "Pick some",
      "",
      "❯ 1. [ ] Red",
      "  2. [ ] Green",
      "  3. [ ] Type something",
      "     Submit",
    ), "Claude Code");
    const box = multi!.options[2];
    expect(freeTextRow(box)).toBe(true);
    expect(freeTextWrites(multi!.current, box, "Blue")).toEqual([`${ESC}[B`, `${ESC}[B`, "Blue"]);
    // A row that only mentions it is an ordinary choice.
    expect(freeTextRow({ index: 0, number: 1, label: "Type something nicer" })).toBe(false);
    // 2.1.339 names the row `Type something else`; the walk is the same.
    expect(freeTextRow({ index: 2, number: 3, label: "Type something else" })).toBe(true);
    expect(freeTextRow({ index: 2, number: 3, label: "[ ] Type something else" })).toBe(true);
  });

  it("moves the highlight the way the arrow row does", () => {
    expect(selectKeys(1, 3)).toEqual([`${ESC}[B`, `${ESC}[B`, "\r"]);
    expect(selectKeys(2, 0)).toEqual([`${ESC}[A`, `${ESC}[A`, "\r"]);
    expect(selectKeys(1, 1)).toEqual(["\r"]);
  });

  // Claude Code 2.1.278's `/model` in an 80×24 pane — the size a phone attach
  // leaves it — draws three of its five rows and scrolls that window with the
  // highlight, marking the hidden side with ↑/↓ and counting under it.
  const WINDOW_TOP = lines(
    "   Select model",
    "   Switch between Claude models. Your pick becomes the default for new",
    "   sessions. For other/previous model names, specify with --model.",
    "",
    "     1. Default (recommended)  Opus 5 with 1M context · Best for everyday,",
    "                               complex tasks",
    "     2. Opus (1M context)      Opus 5 with 1M context · Best for everyday,",
    "                               complex tasks",
    "   ❯ 3. Fable ✔                Fable 5.1 · Most capable for your hardest and",
    "                               longest-running tasks",
    "      … +2 models",
    "",
    "   ● High effort (default) ←/→ to adjust",
  );
  const WINDOW_MIDDLE = lines(
    "   Select model",
    "   Switch between Claude models. Your pick becomes the default for new",
    "   sessions. For other/previous model names, specify with --model.",
    "",
    "   ↑ 2. Opus (1M context)      Opus 5 with 1M context · Best for everyday,",
    "                               complex tasks",
    "   ❯ 3. Fable ✔                Fable 5.1 · Most capable for your hardest and",
    "                               longest-running tasks",
    "   ↓ 4. Sonnet                 Sonnet 5 · Efficient for routine tasks",
    // The note counts only the rows below the window (measured on 2.1.317).
    "      … +1 models",
  );

  it("reads a windowed picker's slice and how many rows it hides", () => {
    const top = readSelectPrompt(WINDOW_TOP, "Claude");
    expect(top?.title).toBe("Select model");
    expect(top?.hidden).toBe(2);
    expect(top?.current).toBe(2);
    expect(top?.options.map((option) => option.label)).toEqual(["Default (recommended)", "Opus (1M context)", "Fable ✔"]);
    expect(top?.options[2].description).toBe("Fable 5.1 · Most capable for your hardest and longest-running tasks");

    // A slice from the middle: ↑/↓ mark the edges, never the highlight.
    const middle = readSelectPrompt(WINDOW_MIDDLE, "Claude");
    expect(middle?.hidden).toBe(2);
    expect(middle?.options.map((option) => option.number)).toEqual([2, 3, 4]);
    expect(middle?.current).toBe(1);
  });

  it("counts the rows above a window with the ones its note says are below", () => {
    // Claude Code 2.1.317 in an 80×24 pane: thirteen models, three drawn.
    const frame = (rows: string[], below?: number) => lines(
      "   Select model",
      "   Switch between Claude models. Your pick becomes the default for new",
      "",
      ...rows,
      ...(below ? [`      … +${below} models`] : []),
      "",
      "   Enter to set as default · s to use this session only · Esc to cancel",
    );
    const opened = readSelectPrompt(frame([
      "   ↑ 3.  Fable 5.1              For your toughest challenges",
      "     4.  Sonnet 5.5             Most efficient for simpler tasks",
      "   ❯ 5.  Haiku 5.5 ✔            Fastest for quick answers",
    ], 8), "Claude")!;
    expect(opened.hidden).toBe(10);
    let step = mergeSelectRows(null, opened);
    // Up to the first row in one run, then down to the last.
    expect(revealSelectRow(step, opened)).toBe(1);
    const top = readSelectPrompt(frame([
      "   ❯ 1.  Default (recommended)  Sonnet 5.5 · Efficient for routine tasks",
      "     2.  Opus 5.5               For complex work and everyday tasks",
      "   ↓ 3.  Fable 5.1              For your toughest challenges",
    ], 10), "Claude")!;
    step = mergeSelectRows(step, top, true);
    expect(revealSelectRow(step, top)).toBe(13);
    // The walk's frames came across the link coalesced: this one shares no
    // row with the step, and mid-walk it is still the same list.
    const bottom = readSelectPrompt(frame([
      "   ↑ 11. Opus 4.7               Best for everyday, complex tasks",
      "     12. Opus 4.6               Best for everyday, complex tasks",
      "   ❯ 13. Sonnet 4.6             Efficient for routine tasks",
    ]), "Claude")!;
    expect(sameSelectStep(step, bottom)).toBe(false);
    step = mergeSelectRows(step, bottom, true);
    expect(step.options.map((option) => option.number)).toEqual([1, 2, 3, 4, 5, 11, 12, 13]);
    // What the coalesced frames skipped is fetched by the next run.
    expect(revealSelectRow(step, bottom)).toBe(6);
  });

  it("reads Claude Code 2.1.326's `↑ N more` / `↓ N more` window rows", () => {
    // 2.1.326 in an 80×24 pane (verify-cli model.py): the hidden sides are
    // rows of their own, no arrow in a row's number slot, no `… +N` note.
    const middle = readSelectPrompt(lines(
      "   Select model",
      "   Switch between Claude models. Your pick becomes the default for new",
      "   sessions. For other or older models, use --model.",
      "     ↑ 2 more",
      "     3.  Fable 5.2              For your toughest challenges",
      "     4.  Sonnet 5.5             Most efficient for simpler tasks",
      "   ❯ 5.  Haiku 5.5              Fastest for quick answers",
      "     ↓ 1 more",
      "",
      "   ◐ Medium effort (default) ←/→ to adjust",
    ), "Claude")!;
    expect(middle.title).toBe("Select model");
    expect(middle.options.map((option) => option.number)).toEqual([3, 4, 5]);
    expect(middle.current).toBe(2);
    // Rows above (2) and the `↓` row's count (1), as the note gave on 2.1.325.
    expect(middle.hidden).toBe(3);
    const top = readSelectPrompt(lines(
      "   Select model",
      "   Switch between Claude models. Your pick becomes the default for new",
      "   sessions. For other or older models, use --model.",
      "   ❯ 1.  Default (recommended)  Opus 5.5 · Best for everyday, complex tasks",
      "     2.  Opus 5.5 ✔             For complex work and everyday tasks",
      "     3.  Fable 5.2              For your toughest challenges",
      "     ↓ 3 more",
    ), "Claude")!;
    expect(top.hidden).toBe(3);
    let step = mergeSelectRows(null, top);
    expect(missingSelectRow(step, top)).toBe(4);
    step = mergeSelectRows(step, middle);
    expect(missingSelectRow(step, middle)).toBe(6);
  });

  it("reads a scrolled 2.1.326 picker whose slice sits under `↑ N more`", () => {
    // The expanded `/model` at 120×40, scrolled to its last row.
    const prompt = readSelectPrompt(lines(
      "   Select model",
      "   Switch between Claude models. Your pick becomes the default for new sessions. For other or older models, use",
      "   --model.",
      "     ↑ 4 more",
      "     5.  Haiku 5.5              Fastest for quick answers",
      "     ▾   More models",
      "     6.  Fable 5.1              Most capable for your hardest and longest-running tasks",
      "     7.  Haiku 4.5              Fastest for quick answers",
      "   ❯ 8.  Sonnet 5               Efficient for routine tasks",
      "",
      "   Enter to set as default · s to use this session only · Esc to cancel",
    ), "Claude")!;
    expect(prompt.options.map((option) => option.label)).toEqual(["Haiku 5.5", "More models", "Fable 5.1", "Haiku 4.5", "Sonnet 5"]);
    expect(prompt.current).toBe(4);
    // The slice's top row may be the expander itself.
    const expanderTop = readSelectPrompt(lines(
      "   Select model",
      "     ↑ 5 more",
      "     ▾   More models",
      "     6.  Fable 5.1              Most capable for your hardest and longest-running tasks",
      "   ❯ 7.  Haiku 4.5              Fastest for quick answers",
    ), "Claude")!;
    expect(expanderTop.options.map((option) => option.label)).toEqual(["More models", "Fable 5.1", "Haiku 4.5"]);
    expect(expanderTop.current).toBe(2);
  });

  it("still refuses a run that starts past 1 without a window's marks", () => {
    expect(readSelectPrompt(lines("❯ 2. Opus", "  3. Sonnet"))).toBeNull();
  });

  it("adds a windowed picker's slices up to the whole list, and asks for what is missing", () => {
    const top = readSelectPrompt(WINDOW_TOP, "Claude")!;
    const middle = readSelectPrompt(WINDOW_MIDDLE, "Claude")!;
    let step = mergeSelectRows(null, top);
    expect(missingSelectRow(step, top)).toBe(4);
    step = mergeSelectRows(step, middle);
    expect(step.options.map((option) => `${option.index}:${option.number}`)).toEqual(["0:1", "1:2", "2:3", "3:4"]);
    expect(missingSelectRow(step, middle)).toBe(5);
    // Nothing new: the same object, so state holding it does not re-render.
    expect(mergeSelectRows(step, middle)).toBe(step);
    // A list that is not a slice of it (the next step) starts over.
    const next = readSelectPrompt(lines("Select effort", "", "❯ 1. Low", "  2. High"))!;
    expect(sameSelectStep(step, next)).toBe(false);
    expect(mergeSelectRows(step, next).options.map((option) => option.label)).toEqual(["Low", "High"]);
    // A picker that draws every row has nothing missing.
    expect(missingSelectRow(mergeSelectRows(null, next), next)).toBeUndefined();
  });

  describe("Claude Code 2.1.322's folded older models", () => {
    // Captured with scripts/verify-cli/claude/model.py (2026-11-10): the
    // `More models` row has no number, sits at the numbers' column and folds
    // the models numbered on under it.
    const frame = (rows: string[], below?: number) => lines(
      "   Select model",
      "   Switch between Claude models. Your pick becomes the default for new sessions. For other/previous model names,",
      "   specify with --model.",
      "",
      ...rows,
      ...(below ? [`      … +${below} models`] : []),
      "   ● High effort ←/→ to adjust",
      "   Enter to set as default · s to use this session only · Esc to cancel",
    );
    const TOP = [
      "     1.  Default (recommended)  Sonnet 5.5 · Efficient for routine tasks",
      "     2.  Opus 5.5 ✔             For complex work and everyday tasks",
      "     3.  Fable 5.2              For your toughest challenges",
      "     4.  Sonnet 5.5             Most efficient for simpler tasks",
      "     5.  Haiku 5.5              Fastest for quick answers",
    ];

    it("keeps the expander in the run, highlighted or not", () => {
      const folded = readSelectPrompt(frame([TOP[0], "   ❯ 2.  Opus 5.5 ✔             For complex work and everyday tasks", ...TOP.slice(2), "     ▸   More models             "]), "Claude")!;
      expect(folded.options.map((option) => `${option.number}:${option.label}`)).toEqual([
        "1:Default (recommended)", "2:Opus 5.5 ✔", "3:Fable 5.2", "4:Sonnet 5.5", "5:Haiku 5.5", "5.5:More models",
      ]);
      expect(folded.options[5].expander).toBe(true);
      // Highlighted, it is the dialog's one mark: before, nothing read at all.
      const on = readSelectPrompt(frame([...TOP, "   ❯ ▸   More models             "]), "Claude")!;
      expect(on.current).toBe(5);
    });

    it("reads the opened list on through the expander, walking it as a row", () => {
      const opened = readSelectPrompt(frame([
        ...TOP.slice(0, 2), "   ❯ 3.  Fable 5.2              For your toughest challenges", ...TOP.slice(3),
        "     ▾   More models             ",
        "     6.  Fable 5.1              Most capable for your hardest and longest-running tasks",
        "     7.  Haiku 4.5              Fastest for quick answers",
        "     8.  Sonnet 5               Efficient for routine tasks",
        "     9.  Opus 5                 Best for everyday, complex tasks",
        "   ↓ 10. Fable 5                Most capable for your hardest and longest-running tasks",
      ], 4), "Claude")!;
      expect(opened.options.map((option) => option.number)).toEqual([1, 2, 3, 4, 5, 5.5, 6, 7, 8, 9, 10]);
      expect(opened.hidden).toBe(4);
      const step = mergeSelectRows(null, opened);
      expect(selectRowPosition(step, 5.5)).toBe(6);
      expect(selectRowPosition(step, 6)).toBe(7);
      // From Fable 5.2 to Haiku 4.5 is five arrows, not four: one stops on the
      // expander. By number the tap picked Fable 5.1.
      expect(selectKeys(selectRowPosition(step, 3), selectRowPosition(step, 7))).toEqual([...Array(5).fill(`${ESC}[B`), "\r"]);
      // Fifteen rows: the four the note says are below come after position 11.
      expect(revealSelectRow(step, opened)).toBe(15);
    });

    it("reads a slice whose top row is the expander", () => {
      // 80×24: three rows, the expander above the two it opened.
      const slice = readSelectPrompt(frame([
        "   ↑ ▾   More models             ",
        "     6.  Fable 5.1              Most capable for your hardest and longest-running tasks",
        "   ❯ 7.  Haiku 4.5              Fastest for quick answers",
      ], 7), "Claude")!;
      expect(slice.options.map((option) => option.number)).toEqual([5.5, 6, 7]);
      expect(slice.current).toBe(2);
      // Five numbered rows above it, seven below.
      expect(slice.hidden).toBe(12);
      const step = mergeSelectRows(null, slice);
      expect(missingSelectRow(step, slice)).toBe(1);
      expect(revealSelectRow(step, slice)).toBe(1);
    });

    it("does not let a stray `▸ More …` line above a dialog swallow it", () => {
      const prompt = readSelectPrompt(lines("▸ More options", "❯ 1. Yes", "  2. No"))!;
      expect(prompt.options.map((option) => option.label)).toEqual(["Yes", "No"]);
    });

    it("leaves the expander out of what a digit answers", () => {
      const folded = readSelectPrompt(frame([TOP[0], "   ❯ 2.  Opus 5.5 ✔             For complex work and everyday tasks", ...TOP.slice(2), "     ▸   More models             "]), "Claude")!;
      expect(optionForDigit(folded, 5)?.label).toBe("Haiku 5.5");
      expect(optionForDigit(folded, 6)).toBeNull();
    });
  });

  it("moves the highlight without accepting it", () => {
    expect(selectMoveKeys(3, 5)).toEqual([`${ESC}[B`, `${ESC}[B`]);
    expect(selectMoveKeys(3, 1)).toEqual([`${ESC}[A`, `${ESC}[A`]);
  });
});

describe(`${BRAND.display} Mobile permission modes`, () => {
  it("offers the family of the mode the session is showing", () => {
    expect(modeChoices("plan").map((choice) => choice.value))
      .toEqual(["default", "accept edits", "plan", "auto", "bypass permissions"]);
    expect(modeChoices("full access").map((choice) => choice.value))
      .toEqual(["working", "plan", "read only", "auto", "full access"]);
    expect(modeChoices("yolo").map((choice) => choice.value))
      .toEqual(["ask permissions", "plan", "auto-accept", "auto", "yolo"]);
  });

  it("offers nothing for a session whose mode no family claims", () => {
    expect(modeChoices(undefined)).toEqual([]);
    expect(modeChoices("something else")).toEqual([]);
    expect(modeChoices("something else", "Claude")).toEqual([]);
  });

  it("lets the agent label break a tie between families sharing a mode", () => {
    // "plan" is a mode of both Claude Code and Qwen Code; only the tab's
    // label says which session this is.
    expect(modeChoices("plan", "Qwen").map((choice) => choice.value))
      .toEqual(["ask permissions", "plan", "auto-accept", "auto", "yolo"]);
    expect(modeChoices("plan", "Claude 2").map((choice) => choice.value))
      .toEqual(["default", "accept edits", "plan", "auto", "bypass permissions"]);
    // "auto" is Codex's without a label and Qwen's with one.
    expect(modeChoices("auto", "Qwen")[0].value).toBe("ask permissions");
    expect(modeChoices("auto")[0].value).toBe("working");
    // "plan" is Codex's too since 0.151 — the label is again the only tie-break,
    // and without it Claude Code's list wins by declaration order.
    expect(modeChoices("plan mode", "Codex").map((choice) => choice.value))
      .toEqual(["working", "plan", "read only", "auto", "full access"]);
  });

  it("never hands a labelled tab another family's list for a mode its own does not know", () => {
    // The label names the family; a mode it does not list earns no list,
    // rather than walking the session through another family's choices.
    expect(modeChoices("read only", "Qwen")).toEqual([]);
    expect(modeChoices("full access", "Claude")).toEqual([]);
  });

  it("gives Claude Code's auto mode to a Claude tab, and only to one", () => {
    // Claude Code draws "auto mode on" (read out of the 2.1.272 bundle). Bare
    // "auto" is Codex's and Qwen's word too, so only the label hands it to
    // Claude — unlabelled, the first family that always claimed it still wins.
    const claude = modeChoices("auto", "Claude");
    expect(claude.map((choice) => choice.value))
      .toEqual(["default", "accept edits", "plan", "auto", "bypass permissions"]);
    expect(currentMode(claude, "auto", true)).toBe("auto");
    expect(modeChoices("auto")[0].value).toBe("working");
    expect(modeChoices("auto", "Qwen")[0].value).toBe("ask permissions");
  });

  it("reads a frame without mode text as a silent-mode family's default", () => {
    // Claude Code prints nothing while in default mode, so the label alone
    // earns the list — but only for a family that has a silent mode.
    const claude = modeChoices(undefined, "Claude");
    expect(claude.map((choice) => choice.value))
      .toEqual(["default", "accept edits", "plan", "auto", "bypass permissions"]);
    expect(currentMode(claude, undefined, true)).toBe("default");
    // With no input frame on screen, absence of text says nothing.
    expect(currentMode(claude, undefined, false)).toBeUndefined();
    // Codex draws no mode line while it is working (verified against
    // codex-cli 0.151.0), so a framed Codex tab with no mode text reads the
    // same way a Claude one does.
    const codex = modeChoices(undefined, "Codex");
    expect(codex.map((choice) => choice.value)).toEqual(["working", "plan", "read only", "auto", "full access"]);
    expect(currentMode(codex, undefined, true)).toBe("working");
    // Qwen draws one for every mode; no text means no readout.
    expect(modeChoices(undefined, "Qwen")).toEqual([]);
  });

  it("maps an alias onto the mode it lists", () => {
    const claude = modeChoices("auto-accept");
    expect(currentMode(claude, "auto-accept")).toBe("accept edits");
    expect(currentMode(claude, "plan")).toBe("plan");
    expect(currentMode(claude, "read only")).toBeUndefined();
    const qwen = modeChoices("yolo");
    expect(currentMode(qwen, "accept edits")).toBe("auto-accept");
  });

  it("reads Codex's bare auto mode without claiming Claude's auto-compact", () => {
    expect(sessionStatus(lines("> ", "auto"))?.mode).toBe("auto");
    expect(sessionStatus(lines("> ", "~/projects/auto  ·  auto-compact left: 12%"))?.mode).toBeUndefined();
  });
});

describe(`${BRAND.display} Mobile input frame`, () => {
  const cut = (...texts: string[]) => {
    const rows = lines(...texts);
    return rows.slice(0, inputFrameStart(rows)).map((row) => row.text);
  };

  it("cuts the input box, its rule and the status lines under it", () => {
    // The bottom of a live Claude Code screen, as readableScreen renders it:
    // the box's side edges are already stripped, its labelled top rule is not.
    expect(cut(
      "● Done — the reading view now stops above the box.",
      "",
      `${"\u2500".repeat(40)} Project${BRAND.display} \u2500`,
      "\u276f",
      `  ~/${BRAND.slug}/projects/project${BRAND.slug} (develop) \u00b7 Opus 5 \u00b7 ctx 93%`,
      "  \u23f5\u23f5 auto mode on (shift+tab to cycle)",
    )).toEqual(["● Done — the reading view now stops above the box."]);
  });

  it("finds the box over Claude Code's agent list, however many agents it lists", () => {
    // Four background subagents put the box past the frame window counted
    // from the screen's bottom: no box found, and the phone read the box and
    // its footer as a dialog waiting for an answer.
    const screen = lines(
      "\u273b Waiting for 4 background agents to finish",
      "",
      `${"\u2500".repeat(40)} Project${BRAND.display} \u2500`,
      "\u276f put the merged findings in a plan in docs/",
      `  ~/${BRAND.slug}/projects/project${BRAND.slug} (develop*) \u00b7 Opus 5.5 \u00b7 ctx 94%`,
      "  \u23f5\u23f5 auto mode on (shift+tab to cycle) \u00b7 \u25ef 1 agent",
      "  \u25cf main",
      "  \u25ef general-purpose  Screen Rust services/ code",
      "  \u25ef general-purpose  Screen Rust commands/terminal",
      "  \u25ef general-purpose  Screen frontend components",
      "  \u25ef general-purpose  Screen frontend lib/stores",
    );
    expect(screen.slice(0, inputFrameStart(screen)).map((row) => row.text)).toEqual(["\u273b Waiting for 4 background agents to finish"]);
    expect(sessionStatus(screen)).toMatchObject({ mode: "auto", model: "Opus 5.5" });
  });

  it("keeps a dialog the session is waiting on", () => {
    // `\u276f 1. Yes` opens with the input line's own marker. Cutting there
    // would hide the question and leave the reader tapping at nothing.
    const dialog = [
      "Do you want to proceed?",
      "\u276f 1. Yes",
      "  2. No, and tell Claude what to do differently",
    ];
    expect(cut(...dialog)).toEqual(dialog);
  });

  it("keeps a screen that is not showing an input frame at all", () => {
    const output = ["$ npm test", " \u2713 MobileReadableScreen.test.ts (11 tests)", ""];
    expect(cut(...output)).toEqual(output);
    // A prompt further up than the frame window is scrolled-past output.
    expect(cut("\u276f ", "a", "b", "c", "d", "e", "f", "g", "h", "i").length).toBe(10);
  });
});

describe(`${BRAND.display} Mobile question tabs`, () => {
  it("reads the header row Claude Code draws over an agent's question", () => {
    expect(readQuestionTabs("☐ Push scope")).toEqual([{ label: "Push scope", answered: false }]);
    // Several questions: answered ones are ticked, and Submit is navigation.
    expect(readQuestionTabs("←  ☒ Scope  ☐ Release tag  ✔ Submit  →")).toEqual([
      { label: "Scope", answered: true },
      { label: "Release tag", answered: false },
    ]);
  });

  it("reads 2.1.339's redrawn header row: `Ask`, headers, a ✔ once answered, a bare Submit", () => {
    // Captured from 2.1.345 over a two-question AskUserQuestion; the step on screen is painted, not marked.
    expect(readQuestionTabs("  Ask  Colours ✔   Layout   Submit")).toEqual([
      { label: "Colours", answered: true },
      { label: "Layout", answered: false },
    ]);
    expect(readQuestionTabs("  Ask  Colours ✔   Layout ✔   Submit ")).toEqual([
      { label: "Colours", answered: true },
      { label: "Layout", answered: true },
    ]);
    expect(questionTabsSubmit("  Ask  Colours ✔   Layout   Submit")).toBe(true);
    expect(questionTabRowKeys("  Ask  Colours ✔   Layout   Submit")).toBe("arrows");
    // A question asked alone has no steps.
    expect(readQuestionTabs("  Ask · Pick")).toEqual([{ label: "Pick", answered: false }]);
    expect(questionTabsSubmit("  Ask · Pick")).toBe(false);
    // The painted chip (reverse video) carries a ✔ and padding; its step is found by the label.
    const spans = [
      { text: "  Ask" },
      { text: "  " },
      { text: " Colours ✔ ", background: "rgb(204,204,204)", color: "rgb(0,0,0)" },
      { text: "  Layout   Submit" },
    ];
    const tabs = readQuestionTabs("  Ask   Colours ✔   Layout   Submit")!;
    expect(questionTabFocus(spans, tabs)).toBe(0);
    expect(questionTabFocus([{ text: "  Ask  Colours ✔  " }, { text: " Submit ", background: "rgb(204,204,204)" }], tabs)).toBe(2);
  });

  it("is not fooled by a sentence that starts with Ask", () => {
    expect(readQuestionTabs("Ask  me anything")).toBeNull();
    expect(readQuestionTabs("Ask  Colours   Layout")).toBeNull();
    expect(readQuestionTabs("Ask for it")).toBeNull();
  });

  it("reads a row holding a line terminator in linear time", () => {
    // Both tab-row patterns used to backtrack exponentially once a row held
    // a character `.` stops at (CodeQL js/redos): a printed U+2028 could
    // hang the page. 40 repetitions took hours; now well under a second.
    for (const end of ["\u2028x", "\nx", "\rx", "\u2029x"]) {
      const start = performance.now();
      readQuestionTabs("☐ a" + "  ☐ a".repeat(40) + end);
      readQuestionTabs("≡\t!\t│\t≡\t!" + "\t│\t≡\t!".repeat(40) + end);
      questionTabsSubmit("≡\t!\t│\t≡\t!" + "\t│\t≡\t!".repeat(40) + end);
      questionTabRowKeys("≡\t!\t│\t≡\t!" + "\t│\t≡\t!".repeat(40) + end);
      expect(performance.now() - start).toBeLessThan(1000);
    }
    // A terminator in a separator still reads as one.
    expect(readQuestionTabs("☒ Scope \u2028☐ Tag")).toEqual([
      { label: "Scope", answered: true },
      { label: "Tag", answered: false },
    ]);
    expect(readQuestionTabs("□ Scope │\u2028≡ Review →")).toEqual([{ label: "Scope", answered: false }]);
  });

  it("is not fooled by a sentence", () => {
    expect(readQuestionTabs("✔ Done")).toBeNull();
    expect(readQuestionTabs("Push scope")).toBeNull();
    expect(readQuestionTabs("● ☐ is how the box looks")).toBeNull();
  });

  it("tells which step the dialog is on from the chip painted on a background", () => {
    const tabs = readQuestionTabs("←  ☒ Scope  ☐ Release tag  ✔ Submit  →")!;
    const row = (painted: string) => ["←  ", "☒ Scope", "  ", "☐ Release tag", "  ", "✔ Submit", "  →"].map((text) =>
      text === painted ? { text: ` ${text} `, background: "#b1b9f9" } : { text });
    expect(questionTabFocus(row("☒ Scope"), tabs)).toBe(0);
    expect(questionTabFocus(row("☐ Release tag"), tabs)).toBe(1);
    expect(questionTabFocus(row("✔ Submit"), tabs)).toBe(2);
    // Nothing painted, or a chip that is not one of the steps: unknown.
    expect(questionTabFocus(row(""), tabs)).toBeNull();
    expect(questionTabFocus([{ text: "← " }, { text: "☐ Other", background: "#fff" }], tabs)).toBeNull();
    // Painted by its colour alone, the dimmed arrow at an end aside.
    expect(questionTabFocus([{ text: "← ", color: "#888" }, { text: "☒ Scope  " }, { text: "☐ Release tag", color: "#b1b9f9" }, { text: "  ✔ Submit  →" }], tabs)).toBe(1);
    expect(questionTabsSubmit("←  ☒ Scope  ☐ Release tag  ✔ Submit  →")).toBe(true);
    expect(questionTabsSubmit("☐ Push scope")).toBe(false);
  });

  it("reads Gemini CLI's tab row, its current step underlined, walked with Tab", () => {
    const text = "← □ Scope │ ✓ Release tag │ ≡ Review →";
    const tabs = readQuestionTabs(text)!;
    expect(tabs).toEqual([{ label: "Scope", answered: false }, { label: "Release tag", answered: true }]);
    expect(questionTabsSubmit(text)).toBe(true);
    expect(questionTabRowKeys(text)).toBe("tabs");
    expect(questionTabRowKeys("←  ☒ Scope  ☐ Release tag  ✔ Submit  →")).toBe("arrows");
    // TabHeader: every icon and header in a colour, the current header bold
    // and underlined.
    const row = [
      { text: "← ", color: "#888" }, { text: "□ ", color: "#888" }, { text: "Scope", color: "#888" },
      { text: " │ ", color: "#888" }, { text: "✓ ", color: "#888" }, { text: "Release tag", color: "#6c6", className: "b u" },
      { text: " │ ", color: "#888" }, { text: "≡ ", color: "#888" }, { text: "Review", color: "#888" }, { text: " →", color: "#888" },
    ];
    expect(questionTabFocus(row, tabs)).toBe(1);
    expect(questionTabFocus(row.map((span) => (span.text === "Review" ? { ...span, className: "b u" } : { ...span, className: undefined })), tabs)).toBe(2);
    expect(questionTabKeys(0, 2, "tabs")).toEqual(["\t", "\t"]);
    expect(questionTabKeys(2, 1, "tabs")).toEqual([`${ESC}[Z`]);
    // Without its Review step it is a sentence with boxes in it.
    expect(readQuestionTabs("□ Scope │ ✓ Tag")).toBeNull();
  });

  it("reads Gemini CLI's Review page as one Submit row under its tab row", () => {
    const screen = lines(
      "> plan the release",
      "",
      "← ✓ Scope │ ✓ Release tag │ ≡ Review →",
      "",
      "Review your answers:",
      "",
      "Scope → Fix only",
      "Release tag → v0.2.0",
      "Enter to submit · Tab/Shift+Tab to edit answers · Esc to cancel",
    );
    for (const agent of ["Gemini", "Qwen Code"]) {
      const review = readReviewStep(screen, agent);
      expect(review?.options).toEqual([{ index: 0, number: 1, label: "Submit" }]);
      expect(review?.current).toBe(0);
      expect(screen[review!.question].text).toMatch(/≡ Review/);
      expect(review?.start).toBe(8);
    }
    expect(readReviewStep(screen, "Claude")).toBeNull();
    expect(readReviewStep(lines("Review your answers:", "Scope → Fix only"), "Gemini")).toBeNull();
  });

  it("walks the tabs with the arrows Claude Code switches them with", () => {
    expect(questionTabKeys(2, 0)).toEqual([`${ESC}[D`, `${ESC}[D`]);
    expect(questionTabKeys(0, 1)).toEqual([`${ESC}[C`]);
    expect(questionTabKeys(1, 1)).toEqual([]);
  });
});
