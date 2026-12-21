import { describe, expect, it } from "vitest";
import { answerKeys, answerTextKeys, readReaderLive, sameReaderLive, tabStepKeys } from "../../lib/agents/readerLive";
import type { ReadableBufferLike } from "../../../mobile-web/src/terminal/readableScreen";

function plainBuffer(rows: string[]): ReadableBufferLike {
  return { length: rows.length, getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }) };
}

it("uses the caret and clipped Codex hint to recover the composer during steering", () => {
  const buffer = {
    ...plainBuffer(["• Done.", "", "", "", "", "  ← for agents · ? for"]),
    baseY: 0, cursorX: 2, cursorY: 2,
  };
  expect(readReaderLive(buffer, "Codex", 100, { steering: true })).toMatchObject({ status: {}, stray: false, question: null });
  expect(readReaderLive({ ...buffer, cursorX: 0 }, "Codex", 100, { steering: true })).toMatchObject({ status: null, stray: true });
  expect(readReaderLive(buffer, "Codex")).toMatchObject({ status: null, stray: true });
});

it("reads Codex status below a tall numbered draft during steering", () => {
  const buffer = plainBuffer(["• Done.", "", "› 1. First line",
    ...Array.from({ length: 8 }, (_, index) => `  next line ${index}`),
    "", "  gpt-5.4 high · ~/work", "  ⚠ 1 warning · f2 to view"]);
  expect(readReaderLive(buffer, "Codex", 100, { steering: true })).toMatchObject({
    status: { model: "gpt-5.4", effort: "high", path: "~/work" }, stray: false, question: null,
  });
  expect(readReaderLive(buffer, "Codex").status).toBeNull();
});

describe("readReaderLive on an idle Claude Code box under a wrapping terminal", () => {
  const WIDTH = 76;
  const rows: [string, boolean][] = [
    [" Get to finished work sooner with Opus 5.5.", false],
    ["", false],
    [`${"─".repeat(WIDTH - 13)} my-project ─`, false],
    ["❯ Try \"edit <filepath> to...\"", true],
    ["─".repeat(WIDTH), false],
    ["  ⏵⏵ auto mode on (shift+tab to cycle)", true],
  ];
  const buffer: ReadableBufferLike = {
    length: rows.length,
    getLine: (row) => rows[row] && { isWrapped: rows[row][1], translateToString: () => rows[row][0] },
  };

  it("finds the input box, so the chat does not point at the terminal", () => {
    const live = readReaderLive(buffer, "Claude", WIDTH);
    expect(live.stray).toBe(false);
    expect(live.screen).toEqual([]);
    expect(live.status?.mode).toBe("auto");
  });
});

/** Claude Code's permission prompt, as the phone's Focus tests paint it. */
const PERMISSION = [
  "> fix the strings",
  "",
  "⏺ I'll update the file.",
  "",
  "Edit file",
  "  src/lib/i18n.ts",
  "",
  "Do you want to make this edit to i18n.ts?",
  "❯ 1. Yes",
  "  2. Yes, allow all edits during this session",
  "  3. No, and tell Claude what to do differently",
  "",
  "  esc to cancel",
];

/** An agent's own question (`AskUserQuestion`), as the phone's Focus tests
 * paint it: its message, the tab row naming the question, the question —
 * both wrapped by Claude Code itself at the pane's width — and the options. */
const AGENT_QUESTION = [
  "> push it",
  "",
  "● My fix is ready and verified, but pushing develop now would also push four",
  "  other commits. I need your call before pushing.",
  "",
  "☐ Push scope",
  "",
  "Four other-session commits sit unpushed on develop. How should I land my",
  "Windows/CodeQL fix?",
  "",
  "❯ 1. Fix only (Recommended)",
  "     Put my fix directly on the pushed main.",
  "  2. Push everything",
  "     Push develop with all four commits.",
  "  3. Type something.",
  "  4. Chat about this",
  "",
  "Enter to select · ↑/↓ to navigate · Esc to cancel",
];

/** The same kind of question beside Claude Code 2.1.292's fullscreen diff
 * panel (`/diff`), as a 130-column pane drew it: a `│` at column 72 down every
 * row, the panel's file block beside the question and its first row. */
const pane = (left: string, right = "") => `${left.padEnd(72)}│${right}`;
const DIFF_PANEL_QUESTION = [
  pane("● Write(docs/local_drivers_pi_cline_plan.md)", "1 file changed                         source: Current"),
  pane("  ⎿  Wrote 1 line to docs/local_drivers_pi_cline_plan.md"),
  pane("      1 x", "docs/local_drivers_pi_cline_plan.md"),
  `${"─".repeat(72)}│`,
  pane(" ☐ Login sync", "─".repeat(57)),
  pane("", "docs/local_drivers_pi_cline_plan.md (untracked)"),
  pane("│ How should local-model agent homes (<scope>.local) take part in login", "─".repeat(57)),
  pane("│ syncing, so `ollama launch cline` can't push its Ollama setting into", "New file not yet staged."),
  pane("│ your normal Cline tabs?", "Run `git add :/docs/local_drivers_pi_cline_plan.md` to"),
  pane("", "see line counts."),
  pane("❯ 1. Receive-only, all CLIs (Recommended)"),
  pane("     Local-model homes still receive your logins, but nothing written", "+1 file edited before this session (show)"),
  pane("     there ever goes back to other tabs. Cline providers.json is also"),
  pane("     never overwritten there, so the Ollama setting stays put."),
  pane("  2. Skip only Cline"),
  pane("     Narrowest change: only Cline providers.json is skipped in"),
  pane("     local-model homes, in both directions. Every other CLI keeps"),
  pane("     syncing both ways, as it does today."),
  pane("  3. Type something."),
  `${"─".repeat(72)}│`,
  pane("  4. Chat about this"),
  pane(""),
  pane("Enter to select · ↑/↓ to navigate · Esc to cancel"),
];

/** Claude Code 2.1.295's folder-trust question, as a 60-column pane drew it
 * (captured, path replaced): unnumbered rows under a full-screen rule, the
 * folder broken mid-word, the footer where the input box would be. */
const TRUST_FOLDER = [
  "",
  "─".repeat(60),
  " Accessing workspace:",
  "",
  " /home/user/projects/a-rather-long-project-folder-name-that",
  " -wraps/src",
  "",
  " Quick safety check: Is this a project you created or one",
  " you trust? (Like your own code, a well-known open source",
  " project, or work from your team). If not, take a moment to",
  " review what's in this folder first.",
  "",
  " Claude Code'll be able to read, edit, and execute files",
  " here.",
  "",
  " Security guide",
  "",
  " ❯ No, exit",
  "   Yes, I trust this folder",
  "",
  " Enter to confirm · Esc to cancel",
  "",
  "",
];

/** First-run screens captured off the real CLIs in a fresh home (tmux, 120×40):
 * Claude Code 2.1.309, Codex 0.164.0, Antigravity CLI 1.4.5. */
const CLAUDE_THEME = [
  "Welcome to Claude Code v2.1.309",
  "..........................................................",
  "",
  "     *                                       █████▓▓░",
  "                                 *         ███▓░     ░░",
  "            ░░░░░░                        ███▓░",
  "    ░░░   ░░░░░░░░░░                      ███▓░",
  "   ░░░░░░░░░░░░░░░░░░░    *                ██▓░░      ▓",
  "                                             ░▓▓███▓▓░",
  " *                                 ░░░░",
  "                                 ░░░░░░░░",
  "                               ░░░░░░░░░░░░░░░░",
  "       █████████                                        *",
  "      ██▄█████▄██                        *",
  "       █████████      *",
  ".......█ █   █ █..........................................",
  "",
  " Let's get started.",
  "",
  " Choose the text style that looks best with your terminal",
  " To change this later, run /theme",
  "",
  "     Auto (match terminal)",
  " ❯ ✔ Dark mode",
  "     Light mode",
  "     Dark mode (colorblind-friendly)",
  "     Light mode (colorblind-friendly)",
  "     Dark mode (ANSI colors only)",
  "     Light mode (ANSI colors only)",
  "",
  " ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  "  1  function greet() {",
  "  2 -  console.log(\"Hello, World!\");",
  "  2 +  console.log(\"Hello, Claude!\");",
  "  3  }",
  " ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  "  Syntax theme: Monokai Extended (ctrl+t to disable)",
];
const CODEX_SIGN_IN = [
  "  Welcome to Codex, OpenAI's command-line coding agent",
  "",
  "  Choose how you want to use Codex.",
  "",
  "> 1. Sign in with ChatGPT",
  "     Usage included with Plus, Pro, Business, and Enterprise plans",
  "",
  "  2. Sign in with Device Code",
  "     Sign in from another device with a one-time code",
  "",
  "  3. Use an OpenAI API key",
  "     Pay for what you use",
  "",
  "  4. Use Amazon Bedrock",
  "     Connect using your AWS credentials",
  "",
  "  Press enter to continue",
];
const CODEX_KEY_PAGE = [
  "  Welcome to Codex, OpenAI's command-line coding agent",
  "",
  "> Use your own OpenAI API key for usage-based billing",
  "",
  "  Paste or type your API key below.",
  "",
  "╭API key───────────────────────────────────────────────────────────────────────────────────────────────────────────────╮",
  "│Paste or type your API key                                                                                            │",
  "╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯",
  "  Press enter to save",
  "  Press esc to go back",
];
const AGY_SIGN_IN = [
  "",
  "     ▄▀▀▄",
  "    ▀▀▀▀▀▀",
  "   ▀▀▀▀▀▀▀▀",
  "  ▄▀▀    ▀▀▄",
  " ▄▀▀      ▀▀▄",
  "",
  " Welcome to the Antigravity CLI. You are currently not signed in.",
  "",
  " Select login method:",
  " > 1. Google OAuth",
  "   2. Use a Google Cloud project",
  "",
  "   ↑/↓ Navigate · enter Select",
];

/** Antigravity's first-run color scheme step at a wide pane, laid out from
 * the user's screenshot (2026-12-15): the preview box beside the list. */
const AGY_COLOR_SCHEME = (() => {
  const beside = (left: string, inner = "") => `${left.padEnd(30)}│ ${inner.padEnd(50)} │`;
  return [
    "     ▄▀▀▄",
    "  ▄▀▀    ▀▀▄",
    "",
    "Welcome to Antigravity CLI!",
    "",
    `${"Choose your color scheme:".padEnd(30)}┌${"─".repeat(52)}┐`,
    beside("", "> you: add a greeting function"),
    beside("  > terminal"),
    beside("    light", "  Here's the change:"),
    beside("    solarized light"),
    beside("    colorblind-friendly light", "3     import \"fmt\""),
    beside("    dark", "4"),
    beside("    solarized dark", "5  -  func main() {"),
    beside("    colorblind-friendly dark", "5  +  func greet(name string) {"),
    beside("    tokyo night", "6  +      fmt.Printf(\"Hello, %s!\\n\", name)"),
    beside("", "7     }"),
    beside("", "▾ Thought Process"),
    beside("", "⚙ tool: write_file main.go"),
    beside("", "• dim: press Enter to continue"),
    `${"".padEnd(30)}└${"─".repeat(52)}┘`,
    "",
    "    [Next]",
    "",
    "  ↑/↓ Navigate · enter Confirm",
    `${"".padEnd(120)}auto · Gemini 4 Hydrogen · high`,
  ];
})();

describe("the desktop Reader's live screen", () => {
  it("reads a question beside the fullscreen diff panel without the panel", () => {
    const live = readReaderLive(plainBuffer(DIFF_PANEL_QUESTION), "Claude", 130);
    expect(live.tabs).toEqual([{ label: "Login sync", answered: false }]);
    expect(live.ask).toEqual([
      "How should local-model agent homes (<scope>.local) take part in login syncing, so `ollama launch cline` can't push its Ollama setting into your normal Cline tabs?",
    ]);
    expect(live.question?.options.slice(0, 2)).toMatchObject([
      {
        label: "Receive-only, all CLIs (Recommended)",
        description: "Local-model homes still receive your logins, but nothing written there ever goes back to other tabs. Cline providers.json is also never overwritten there, so the Ollama setting stays put.",
      },
      {
        label: "Skip only Cline",
        description: "Narrowest change: only Cline providers.json is skipped in local-model homes, in both directions. Every other CLI keeps syncing both ways, as it does today.",
      },
    ]);
  });

  it("cuts the diff panel off a question whose screen has rows without its divider", () => {
    // Rows printed before the pane opened sit above it (the phone's replayed
    // history), and a row caught mid-repaint lacks the bar: either one left
    // the whole panel glued into the question.
    const rows = [
      "● Earlier output that ran the whole width of the pane before the diff panel opened, long ago.",
      ...DIFF_PANEL_QUESTION.slice(0, 7),
      `${"│ syncing, so `ollama launch cline` can't push its Ollama setting into".padEnd(73)}New file not yet staged.`,
      ...DIFF_PANEL_QUESTION.slice(8),
    ];
    const live = readReaderLive(plainBuffer(rows), "Claude", 130);
    expect(live.ask).toEqual([
      "How should local-model agent homes (<scope>.local) take part in login syncing, so `ollama launch cline` can't push its Ollama setting into your normal Cline tabs?",
    ]);
    expect(live.question?.options[0]).toMatchObject({ label: "Receive-only, all CLIs (Recommended)" });
  });

  it("reads an idle box under Claude Code 2.1.318's diff panel as the input frame, not a stray screen", () => {
    // 2.1.318 stops the divider above the box and draws the box and footer at
    // full width: read whole, the panel's rows stayed in the Chat's reading.
    const side = (left: string, right = "") => `${left.padEnd(95)}│${right.padEnd(76)}`;
    const rows = [
      side("", `${" ".repeat(74)}✕`),
      side("● The first compile finished; the markup test run is going now on the final code."),
      side(""),
      side("  Read 1 file"),
      ...Array.from({ length: 8 }, () => side("")),
      side("", `${" ".repeat(26)}No changes this session`),
      ...Array.from({ length: 8 }, () => side("")),
      side("", "+4 files edited before this session (show)"),
      side(""),
      "─".repeat(172),
      "❯ ",
      "─".repeat(172),
      "  user@host:~/projects/app (develop*) · Opus 5.5 [high]",
      "  ⏵⏵ auto mode on (shift+tab to cycle) · ← 1 agent",
    ];
    const live = readReaderLive(plainBuffer(rows), "Claude", 172);
    expect(live.stray).toBe(false);
    expect(live.question).toBeNull();
    expect(live.status?.model).toBe("Opus 5.5");
  });

  it("reads an idle box over an agent list cut short with `↓ 3 more` as the input frame, not a stray screen", () => {
    // Eight background agents: the list shows five and counts the rest. Read
    // as no list, the box sat past the frame window and the chat pointed at
    // the terminal, its composer unusable.
    const rule = "─".repeat(120);
    const rows = [
      "✻ Waiting for 8 background agents to finish",
      "",
      `${"─".repeat(100)} SkiParkManager5.8 ─`,
      "❯ ",
      rule,
      "  ⏵⏵ auto mode on (shift+tab to cycle) · ↓ to manage",
      "",
      "  ● main",
      "  ◯ general-purpose  Writing 01-weather.md bugfix plan        4m 9s · ↓ 93.9k tokens",
      "  ◯ general-purpose  Checking GameMode init order             4m 9s · ↓ 105.1k tokens",
      "  ◯ general-purpose  Reading Spline placeable RemoveNode      4m 9s · ↓ 113.1k tokens",
      "  ◯ general-purpose  Finding SetMesh callers                  4m 9s · ↓ 127.2k tokens",
      "  ◯ general-purpose  Reading SPM_PlaceableMaster source       2m 8s · ↓ 111.9k tokens",
      "  ↓ 3 more",
    ];
    const live = readReaderLive(plainBuffer(rows), "Claude", 120);
    expect(live.stray).toBe(false);
    expect(live.question).toBeNull();
    expect(live.status?.mode).toBe("auto");
  });

  it("reads an idle box over a long list of background tasks as the input frame, not a stray screen", () => {
    // 24 background tasks: the list draws a task's rows with no marker of their
    // own under main. Read as the end of the list, the box sat past the frame
    // window and the chat pointed at the terminal.
    const rule = "─".repeat(120);
    const rows = [
      "✻ Waiting for 5 background agents to finish",
      "",
      `${"─".repeat(100)} SkiParkManager5.8 ─`,
      "❯ ",
      rule,
      "  ⏵⏵ auto mode on · 24 background tasks · ↓ to manage",
      "",
      "  ● main",
      "                Waiting for Shipping build                           50m 31s · ↓ 91.1k tokens",
      "                waiting on 1 shell · Pause menu spike, localisation · since 11:11",
      "                Waiting for imp_Grid4573.run.txt                     50m 31s · ↓ 234.2k tokens",
      "                Waiting for editor build exit                        50m 30s · ↓ 73.9k tokens",
      "                waiting on 1 shell · Editor checks · since 11:02",
      "                Reading the hygiene lane's report                    44m 33s · ↓ 120.4k tokens",
      "                Writing 22-third-party-licences.md                   37m 7s · ↓ 98.2k tokens",
      "  ↓ 17 more",
    ];
    const live = readReaderLive(plainBuffer(rows), "Claude", 120);
    expect(live.stray).toBe(false);
    expect(live.question).toBeNull();
    expect(live.status?.mode).toBe("auto");
  });

  it("reads a permission prompt as its question, its context and its options", () => {
    const live = readReaderLive(plainBuffer(PERMISSION), "Claude");
    expect(live.question?.options.map((option) => option.label)).toEqual([
      "Yes",
      "Yes, allow all edits during this session",
      "No, and tell Claude what to do differently",
    ]);
    expect(live.ask.join("\n")).toMatch(/Do you want to make this edit/);
    expect(live.context.join("\n")).toMatch(/src\/lib\/i18n\.ts/);
    expect(live.working).toBeNull();
    expect(live.signature).not.toBe("");
  });

  it("reads an agent's own question: its header as a tab, its question as one paragraph", () => {
    const live = readReaderLive(plainBuffer(AGENT_QUESTION), "Claude");
    expect(live.tabs).toEqual([{ label: "Push scope", answered: false }]);
    expect(live.ask).toEqual([
      "Four other-session commits sit unpushed on develop. How should I land my Windows/CodeQL fix?",
    ]);
    // The agent's message is the conversation's last turn already; neither it
    // nor the tab row's checkbox is repeated as a screen dump.
    expect(live.context).toEqual([]);
    expect(live.question?.options[0]).toMatchObject({ label: "Fix only (Recommended)", description: "Put my fix directly on the pushed main." });
  });

  it("lifts the tab row of a question that asks several, answered ones ticked", () => {
    const live = readReaderLive(plainBuffer([
      "> tag it",
      "",
      "←  ☒ Scope  ☐ Release tag  ✔ Submit  →",
      "",
      "Which tag should the release get?",
      "",
      "❯ 1. v0.2.0",
      "  2. v0.1.100",
      "  3. Type something.",
      "",
      "  4. Chat about this",
      "",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]), "Claude");
    expect(live.tabs).toEqual([{ label: "Scope", answered: true }, { label: "Release tag", answered: false }]);
    expect(live.ask).toEqual(["Which tag should the release get?"]);
    expect(live.context).toEqual([]);
    const next = readReaderLive(plainBuffer([
      "> tag it", "", "←  ☒ Scope  ☒ Release tag  ✔ Submit  →", "", "Which tag should the release get?",
      "", "❯ 1. v0.2.0", "  2. v0.1.100",
    ]), "Claude");
    expect(sameReaderLive(live, next)).toBe(false);
    expect(live.tabSubmit).toBe(true);
    // A plain buffer paints no chip: the step on screen is unknown.
    expect(live.tabFocus).toBeNull();
  });

  it("tells two questions of one dialog apart when they offer the same rows", () => {
    const step = (tabRow: string, ask: string) => readReaderLive(plainBuffer([
      "> ask me", "", tabRow, "", ask, "", "❯ 1. Yes", "  2. No", "",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]), "Claude");
    const first = step("←  ☐ Tests  ☐ Docs  ✔ Submit  →", "Run the tests?");
    const second = step("←  ☒ Tests  ☐ Docs  ✔ Submit  →", "Update the docs?");
    expect(first.signature).not.toBe(second.signature);
  });

  it("reads Codex's several questions off its heading, with no Submit step", () => {
    const live = readReaderLive(plainBuffer([
      "› plan it", "",
      "  Question 2/3 (2 unanswered)",
      "  Which store should the cache use?",
      "",
      "  › 1. Redis (Recommended)    Shared across workers.",
      "    2. In-process LRU         Simplest.",
      "",
      "  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt",
    ]), "Codex");
    expect(live.question).not.toBeNull();
    expect(live.tabs.map((tab) => tab.label)).toEqual(["Q1", "Q2", "Q3"]);
    expect(live.tabFocus).toBe(1);
    expect(live.tabSubmit).toBe(false);
    expect(live.tabKeys).toBe("pages");
  });

  it("keeps Gemini's Review page as a card that submits with Enter and walks back with Shift+Tab", () => {
    const live = readReaderLive(plainBuffer([
      "> plan the release", "",
      "← ✓ Scope │ □ Release tag │ ≡ Review →", "",
      "Review your answers:", "",
      "⚠ You have 1 unanswered question", "",
      "Scope → Fix only",
      "Release tag → (not answered)",
      "Enter to submit · Tab/Shift+Tab to edit answers · Esc to cancel",
    ]), "Gemini");
    const question = live.question!;
    expect(question.options.map((option) => option.label)).toEqual(["Submit"]);
    expect(answerKeys(question, question.options[0])).toEqual(["\r"]);
    expect(live.tabs).toEqual([{ label: "Scope", answered: true }, { label: "Release tag", answered: false }]);
    expect(live.tabSubmit).toBe(true);
    expect(live.tabKeys).toBe("tabs");
    expect(live.ask).toEqual(["Review your answers:", "", "⚠ You have 1 unanswered question", "", "Scope → Fix only", "Release tag → (not answered)"]);
    expect(tabStepKeys(live, 2, 1)).toEqual(["\u001b[Z"]);
  });

  // Captured live from Codex 0.163.0 at 100 columns: a fresh folder with five
  // untrusted hooks asks the folder question, then the hooks menu, in place.
  const CODEX_FOLDER = [
    "",
    "  Folder access",
    "  /home/u/projects/new",
    "",
    "  Trust this folder? Codex can read, edit, and run files here, subject to your permission",
    "  settings. Folder settings can run code automatically, even without a model request. Continue",
    "  only if you trust these files. Your trust decision will be saved.",
    "",
    "› 1. Trust and continue",
    "  2. Quit",
    "",
    "  enter continue · esc quit",
  ];
  const CODEX_HOOKS_MENU = [
    "",
    "  Hooks need review",
    "  5 hooks are new or changed.",
    "  Hooks can run outside the sandbox after you trust them.",
    "",
    "",
    "› 1. Review hooks",
    "  2. Trust all and continue",
    "  3. Continue without trusting (hooks won't run)",
    "",
    "  enter confirm · esc skip",
  ];
  const codexHooksPage = (footer: string, review: boolean) => [
    "  >_ OpenAI Codex (v0.163.0)",
    "     ~/projects/new",
    "",
    "  To get started, describe a task or try one of these commands:",
    "",
    "  /init - create an AGENTS.md file with instructions for Codex",
    "",
    "  Hooks",
    "  Lifecycle hooks from config and enabled plugins.",
    "",
    ...(review ? ["  ⚠ 5 hooks need review before they can run.", ""] : []),
    `  Event                 Installed   Active${review ? "      Review" : ""}      Description`,
    "",
    "  PreToolUse            0           0           0           Before a tool executes",
    "› PostToolUse           1           0           1           After a tool executes",
    "  SessionStart          1           0           1           When a new session starts",
    "↓",
    "",
    footer,
  ];

  it("reads Codex's startup folder question and hooks menu, each answered from its own highlight", () => {
    const folder = readReaderLive(plainBuffer(CODEX_FOLDER), "Codex", 100).question!;
    expect(folder.options.map((option) => option.label)).toEqual(["Trust and continue", "Quit"]);
    expect(answerKeys(folder, folder.options[0])).toEqual(["\r"]);
    const menu = readReaderLive(plainBuffer(CODEX_HOOKS_MENU), "Codex", 100);
    const hooks = menu.question!;
    expect(hooks.options.map((option) => option.label)).toEqual([
      "Review hooks", "Trust all and continue", "Continue without trusting (hooks won't run)",
    ]);
    expect(menu.ask[0]).toBe("Hooks need review");
    expect(answerKeys(hooks, hooks.options[1])).toEqual(["\u001b[B", "\r"]);
  });

  it("offers the hook path trust action without typing a chat prompt", () => {
    const rows = ["Hooks", "SessionStart", "/tmp/config.toml", "Runs a session hook", "t trust this path · esc back"];
    const live = readReaderLive(plainBuffer(rows), "Codex", 100);
    expect(live.question?.options.map((option) => option.label)).toEqual(["trust this path", "back"]);
    expect(answerKeys(live.question!, live.question!.options[0])).toEqual(["t"]);
    expect(answerKeys(live.question!, live.question!.options[1])).toEqual(["\u001b"]);
    expect(live.ask.join(" ")).toContain("/tmp/config.toml");
    expect(readReaderLive(plainBuffer(rows), "Claude", 100).question).toBeNull();
  });

  it("reads Codex's hooks page, which has no numbered rows, as a card of its footer's answers", () => {
    const live = readReaderLive(plainBuffer(codexHooksPage("  t trust all · enter review · esc close", true)), "Codex", 100);
    const page = live.question!;
    expect(page.title).toBe("Hooks");
    expect(page.options.map((option) => option.label)).toEqual(["Trust all", "Close"]);
    expect(live.ask).toEqual(["Hooks", "Lifecycle hooks from config and enabled plugins.", "", "⚠ 5 hooks need review before they can run."]);
    // Trust every hook, then close the page — where `Trust all and continue`
    // would have got to; or close it as it is.
    expect(answerKeys(page, page.options[0])).toEqual(["t", "\u001b"]);
    expect(answerKeys(page, page.options[1])).toEqual(["\u001b"]);
    // Nothing left to review (`/hooks` after trusting): only Close.
    const done = readReaderLive(plainBuffer(codexHooksPage("  enter details · esc close", false)), "Codex", 100).question!;
    expect(done.options.map((option) => option.label)).toEqual(["Close"]);
    // Another agent's screen of that shape is not Codex's page.
    expect(readReaderLive(plainBuffer(codexHooksPage("  t trust all · enter review · esc close", true)), "Claude", 100).question).toBeNull();
  });

  it("walks a several-question dialog's tabs with the arrows", () => {
    expect(tabStepKeys({ tabKeys: "arrows" }, 2, 1)).toEqual(["\u001b[D"]);
    expect(tabStepKeys({ tabKeys: "arrows" }, 0, 2)).toEqual(["\u001b[C", "\u001b[C"]);
    // Codex: PageUp/PageDown, which also work while a notes field is open.
    expect(tabStepKeys({ tabKeys: "pages" }, 0, 2)).toEqual(["\u001b[6~", "\u001b[6~"]);
    expect(tabStepKeys({ tabKeys: "pages" }, 1, 0)).toEqual(["\u001b[5~"]);
  });

  it("answers with the arrows from the highlight, then Enter", () => {
    const live = readReaderLive(plainBuffer(PERMISSION), "Claude");
    const question = live.question!;
    expect(answerKeys(question, question.options[2])).toEqual(["\u001b[B", "\u001b[B", "\r"]);
    expect(answerKeys(question, question.options[0])).toEqual(["\r"]);
  });

  // Claude Code 2.1.288, captured: Enter on the empty "Type something." row
  // answers "User declined to answer questions" — the whole dialog is gone.
  it("never presses Enter on the free-text row; it answers it with words", () => {
    const live = readReaderLive(plainBuffer([
      "> ask me", "", "←  ☐ Fruit  ☐ Color  ✔ Submit  →", "", "Which fruit?", "",
      "❯ 1. Apple", "     A red fruit that grows on trees in the garden.",
      "  2. Banana", "     A yellow fruit.",
      "  3. Cherry", "     A small red fruit.",
      "  4. Type something.",
      "──────────────────────────────────────────────────────────────────────",
      "  5. Chat about this", "",
      "Enter to select · Tab/Arrow keys to navigate · Esc to cancel",
    ]), "Claude");
    const question = live.question!;
    const free = question.options[3];
    expect(free.label).toBe("Type something.");
    expect(answerKeys(question, free)).toEqual([]);
    expect(answerTextKeys(question, free, "  a pear\nplease ")).toEqual(["\u001b[B", "\u001b[B", "\u001b[B", "a pear please", "\r"]);
    expect(answerTextKeys(question, free, "   ")).toEqual([]);
    expect(answerTextKeys(question, question.options[0], "words")).toEqual([]);
  });

  it("reads the agent at work, with its timer and tokens, and nothing when idle", () => {
    const busy = readReaderLive(plainBuffer(["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"]), "Claude");
    expect(busy.question).toBeNull();
    expect(busy.working).toEqual({ elapsed: "9s", tokens: "1.2k" });
    const idle = readReaderLive(plainBuffer(["> fix it", "", "⏺ Done.", "", "> ", "  ? for shortcuts"]), "Claude");
    expect(idle.question).toBeNull();
    expect(idle.working).toBeNull();
  });

  // Claude Code 2.1.330's whole screen in auto mode with a status line, as
  // verify-cli captured it at 100x34 (host and path made neutral). Since 2.1.326
  // the footer under the box ends in `esc to interrupt` while a turn runs —
  // a busy row with no numbers, below the spinner that has them.
  const RULE = "─".repeat(100);
  const claudeScreen = (above: string[], box: string, footer: string) => plainBuffer([
    "❯ reply with the word done",
    "",
    ...above,
    `${" ".repeat(80)}◐ medium · /effort`,
    RULE,
    `❯\u00a0${box}`,
    RULE,
    "  user@host:~/project (develop) · Opus 5.5",
    footer,
  ]);

  it("reads the spinner's timer and tokens under Claude 2.1.326+'s busy footer", () => {
    const busy = readReaderLive(claudeScreen(
      ["● Running 1 shell command…", "", "✢ Smooshing… (3s · ↓ 17 tokens)"],
      "",
      "  ⏵⏵ auto mode on (shift+tab to cycle) · gh auth login for PR status · esc to interrupt · ← 1 age…",
    ), "Claude", 100);
    expect(busy.question).toBeNull();
    expect(busy.working).toEqual({ elapsed: "3s", tokens: "17" });
    expect(busy.status?.mode).toBe("auto");

    // Before the spinner prints its timer the footer alone says it works.
    const starting = readReaderLive(claudeScreen(
      ["✶ Percolating… "],
      "",
      "  ⏵⏵ auto mode on (shift+tab to cycle) · gh auth login for PR status · esc to interrupt · ← 1 agent",
    ), "Claude", 100);
    expect(starting.working).toEqual({ elapsed: undefined, tokens: undefined });

    // Finished: the footer drops the hint and the spinner became `Baked for`.
    const idle = readReaderLive(claudeScreen(
      ["● done", "✻ Baked for 1s · done 1:31"],
      "",
      "  ⏵⏵ auto mode on (shift+tab to cycle) · gh auth login for PR status",
    ), "Claude", 100);
    expect(idle.working).toBeNull();
  });

  it("calls a screen it cannot read stray, and nothing it reads or a blank one", () => {
    const busy = ["> fix it", "", "✻ Thinking… (9s · ↓ 1.2k tokens · esc to interrupt)", "> ", "  ? for shortcuts"];
    const idle = ["> fix it", "", "⏺ Done.", "", "> ", "  ? for shortcuts"];
    expect(readReaderLive(plainBuffer(busy), "Claude").stray).toBe(false);
    expect(readReaderLive(plainBuffer(idle), "Claude").stray).toBe(false);
    expect(readReaderLive(plainBuffer(PERMISSION), "Claude").stray).toBe(false);
    expect(readReaderLive(plainBuffer(["", ""]), "Claude").stray).toBe(false);
    // OpenCode 2.1.3's start screen (120×40 capture): the box centred under
    // the logo, the version under the box's footer.
    const pad = " ".repeat(23);
    const openCodeStart = [
      ...Array<string>(14).fill(""),
      `${" ".repeat(41)}█▀▀█ █▀▀█ █▀▀█ █▀▀▄ █▀▀▀ █▀▀█ █▀▀█ █▀▀█`,
      "", "",
      `${pad}┃`, `${pad}┃  Ask anything… "Fix broken tests"`, `${pad}┃`, `${pad}┃  Build · Flint 40B Free OpenCode`,
      `${pad}╹${"▀".repeat(74)}`,
      `${pad}/…/proj  shift+tab agents  ctrl+p commands`,
      ...Array<string>(12).fill(""),
      `${" ".repeat(113)}2.1.3`,
    ];
    const start = readReaderLive(plainBuffer(openCodeStart), "OpenCode", 120);
    expect(start.stray).toBe(false);
    expect(start.status?.mode).toBe("build");
    // A panel of the CLI's own over the input box, and a session that ended.
    const panel = readReaderLive(plainBuffer([
      "> fix it", "", "⏺ Done.", "", " Settings", "   Auto-compact          true", "   Theme                 dark", "", "  Esc to close",
    ]), "Claude");
    expect(panel.question).toBeNull();
    expect(panel.stray).toBe(true);
    const ended = readReaderLive(plainBuffer(["⏺ Done.", "", "Error: connection lost", "user@host:~/project$"]), "Claude");
    expect(ended.stray).toBe(true);
    expect(sameReaderLive(ended, readReaderLive(plainBuffer(idle), "Claude"))).toBe(false);
  });

  it("finds the input box under a rule that names the session, its draft ending in an empty line", () => {
    // Claude Code 2.1.310 names the session in the box's top rule; an Enter
    // taken as a newline leaves the draft's last line empty.
    const live = readReaderLive(plainBuffer([
      " ▐▛███▜▌   Claude Code v2.1.310",
      "",
      `${"─".repeat(60)} MyProject ─`,
      "❯ fix: under wayland apps opened through the app are not moved",
      "  appear in side panel apps view and also does not move",
      "  ",
      "─".repeat(76),
      "  user@host ~/projects/app (develop*) · Opus 5.5 [high] · 5h 85%/48m",
      "  ⏵⏵ auto mode on (shift+tab to cycle)",
    ]), "Claude", 76);
    expect(live.stray).toBe(false);
    expect(live.question).toBeNull();
    expect(live.status?.branch).toBe("develop");
  });

  it("reads a permission dialog over the rule that names the session", () => {
    // Claude Code 2.1.314 keeps the session's name on screen during a dialog:
    // a labelled rule under its footer, with no input box below it.
    const live = readReaderLive(plainBuffer([
      "❯ remove the old file",
      "",
      "  Removing probe-file",
      "  ⎿  $ rm -f probe-file",
      "",
      "─".repeat(76),
      " Bash command",
      " Remove probe-file",
      "╌".repeat(76),
      " rm -f probe-file",
      "╌".repeat(76),
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. Yes, and don't ask again for rm commands in this project",
      "   3. Yes, and switch to auto mode · auto mode handles these prompts for you",
      "   4. No",
      "",
      " Esc to cancel · Tab to amend",
      `${"─".repeat(60)} MyProject ─`,
    ]), "Claude", 76);
    expect(live.stray).toBe(false);
    expect(live.question?.title).toBe("Do you want to proceed?");
    expect(live.question?.options.map((option) => option.label)).toEqual([
      "Yes",
      "Yes, and don't ask again for rm commands in this project",
      "Yes, and switch to auto mode · auto mode handles these prompts for you",
      "No",
    ]);
  });

  it("leaves a dialog answered before the last prompt alone", () => {
    const answered = readReaderLive(plainBuffer([
      "Do you want to proceed?", "❯ 1. Yes", "  2. No", "", "> and now the tests", "", "⏺ Running them.", "> ",
    ]), "Claude");
    expect(answered.question).toBeNull();
  });

  it("reads Claude Code's unnumbered folder-trust question, path whole", () => {
    const live = readReaderLive(plainBuffer(TRUST_FOLDER), "Claude", 60);
    expect(live.question?.options).toEqual([
      { index: 0, number: 1, label: "No, exit" },
      { index: 1, number: 2, label: "Yes, I trust this folder" },
    ]);
    expect(live.question?.current).toBe(0);
    expect(live.question?.title).toBe("Accessing workspace:");
    expect(live.ask).toContain("/home/user/projects/a-rather-long-project-folder-name-that-wraps/src");
    expect(live.ask.join("\n")).toMatch(/Quick safety check: Is this a project you created or one you trust\?/);
    expect(live.ask[live.ask.length - 1]).toBe("Security guide");
    expect(answerKeys(live.question!, live.question!.options[1])).toEqual(["\u001b[B", "\r"]);
  });

  it("reads the folder-trust question under 2.1.341's lower-case footer", () => {
    const lower = TRUST_FOLDER.map((row) => (row === " Enter to confirm · Esc to cancel" ? " enter to confirm · esc to cancel" : row));
    expect(lower).not.toEqual(TRUST_FOLDER);
    const live = readReaderLive(plainBuffer(lower), "Claude", 60);
    expect(live.question?.options.map((option) => option.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(live.question?.title).toBe("Accessing workspace:");
  });

  it("reads 2.1.353's short folder and repository trust questions", () => {
    // Captured on 2.1.353 (`startup.py trust`, `repo_trust.py sub_skills`, 110×36): the rules, hooks and
    // settings lists are gone; the repository question is the one a trusted folder inside an untrusted
    // git repository gets, and `No, exit` or `No, continue without trusting the repository` is highlighted.
    const folder = [
      "─".repeat(60),
      " Trust this folder?",
      "",
      " /home/user/projects/a",
      "",
      " Files here can run code without asking. Learn more",
      "",
      " ❯ No, exit",
      "   Yes, I trust this folder",
      "",
      " enter to confirm · esc to cancel",
    ];
    const live = readReaderLive(plainBuffer(folder), "Claude", 60);
    expect(live.question?.title).toBe("Trust this folder?");
    expect(live.question?.options.map((option) => option.label)).toEqual(["No, exit", "Yes, I trust this folder"]);
    expect(live.ask).toContain("/home/user/projects/a");

    const repo = [
      "─".repeat(60),
      " Trust this repository?",
      "",
      " /home/user/projects",
      "",
      " An earlier Yes doesn't cover it.",
      " Files here can run code without asking. Learn more",
      "",
      " ❯ No, continue without trusting the repository",
      "   Yes, I trust this repository",
      "",
      " enter to confirm · esc to cancel",
    ];
    const repoLive = readReaderLive(plainBuffer(repo), "Claude", 60);
    expect(repoLive.question?.title).toBe("Trust this repository?");
    expect(repoLive.question?.options.map((option) => option.label)).toEqual([
      "No, continue without trusting the repository",
      "Yes, I trust this repository",
    ]);
    expect(repoLive.question?.current).toBe(0);
    expect(answerKeys(repoLive.question!, repoLive.question!.options[1])).toEqual(["\u001b[B", "\r"]);
  });

  it("reads 2.1.354's resume and memory notices as an idle box, not a question", () => {
    // Captured on 2.1.354 (`resume_open.py open` and `memory`, 110×36): `--resume <id>` while the
    // session is still open in another tmux pane prints a `∷` line, and a MEMORY.md over 200 lines a
    // `⚠` line at start-up. Both are transcript lines above the box; a first prompt still goes.
    const rows = [
      "⚠ Auto-memory’s MEMORY.md is over 200 lines · the end won’t load · ask Claude to move detail to topic files",
      "❯ first turn",
      "● stub answer done",
      "✻ Churned for 0s · done 21:37",
      "∷ This conversation is also open in tmux pane p:@0.%0 ",
      "  (/home/user/projects/a), and the two can't see each other's work",
      `${" ".repeat(90)}◐ medium · /effort`,
      "─".repeat(110),
      "❯  ",
      "─".repeat(110),
      "  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents",
    ];
    const live = readReaderLive(plainBuffer(rows), "Claude", 110);
    expect(live.question).toBeNull();
    expect(live.stray).toBe(false);
    expect(live.status).toMatchObject({ mode: "auto", effort: "medium" });
  });

  it("reads no unnumbered dialog without its footer, or under an input box", () => {
    const rows = TRUST_FOLDER.slice(0, -4);
    expect(readReaderLive(plainBuffer(rows), "Claude", 60).question).toBeNull();
    const twoMarks = TRUST_FOLDER.map((row) => (row === "   Yes, I trust this folder" ? " ❯ Yes, I trust this folder" : row));
    expect(readReaderLive(plainBuffer(twoMarks), "Claude", 60).question).toBeNull();
    const scrolledPast = [...TRUST_FOLDER, "> hello", "", "⏺ Hi.", "", "> ", "  ? for shortcuts"];
    expect(readReaderLive(plainBuffer(scrolledPast), "Claude", 60).question).toBeNull();
  });

  it("reads Claude Code's first-run theme picker, which has no footer, when no input box is on screen", () => {
    const picker = [
      " Welcome to Claude Code v2.1.309",
      "",
      "  Let's get started.",
      "",
      "  Choose the text style that looks best with your terminal",
      "  To change this later, run /theme",
      "",
      "      Auto (match terminal)",
      "  ❯ ✓ Dark mode",
      "      Light mode",
      "      Dark mode (ANSI colors only)",
      "",
      "─".repeat(60),
      "     function greet",
      "  2 -  console.log(\"Hello, World!\");",
      "  2 +  console.log(\"Hello, Claude!\");",
      "─".repeat(60),
      "   Syntax theme: Monokai Extended (ctrl+t to disable)",
      "",
    ];
    const live = readReaderLive(plainBuffer(picker), "Claude", 80);
    expect(live.question?.options.map((option) => option.label)).toEqual(["Auto (match terminal)", "Dark mode", "Light mode", "Dark mode (ANSI colors only)"]);
    expect(live.question?.current).toBe(1);
    expect(live.ask.join("\n")).toMatch(/^Choose the text style that looks best with your terminal/);
    expect(live.stray).toBe(false);
    expect(answerKeys(live.question!, live.question!.options[2])).toEqual(["\u001b[B", "\r"]);
    // Highlighted on its first row, close to the bottom of the screen.
    const first = picker.map((row) => (row === "  ❯ ✓ Dark mode" ? "    ✓ Dark mode" : row === "      Auto (match terminal)" ? "  ❯   Auto (match terminal)" : row));
    const firstLive = readReaderLive(plainBuffer([...first.slice(0, 12), "   Syntax theme: Monokai Extended (ctrl+t to disable)"]), "Claude", 80);
    expect(firstLive.question?.current).toBe(0);
    expect(firstLive.question?.options[1].label).toBe("Dark mode");
    // Under an input box the same rows are output, never a dialog.
    const output = readReaderLive(plainBuffer(["> show me", "", ...picker.slice(6, 11), "", "> ", "  ? for shortcuts"]), "Claude", 80);
    expect(output.question).toBeNull();
  });

  it("reads a first-run screen that waits for Enter as one Continue row", () => {
    const notes = [" Security notes:", "", "  1. Claude can make mistakes", "", " Press Enter to continue…", ""];
    const live = readReaderLive(plainBuffer(notes), "Claude", 80);
    expect(live.question?.options).toEqual([{ index: 0, number: 1, label: "Continue", keys: ["\r"] }]);
    expect(answerKeys(live.question!, live.question!.options[0])).toEqual(["\r"]);
  });

  it("hands the chat the bottom of a screen it cannot read", () => {
    const live = readReaderLive(plainBuffer(["", "⏺ Done.", "", "Error: connection lost", "user@host:~/project$", "", ""]), "Claude");
    expect(live.stray).toBe(true);
    expect(live.screen).toEqual(["⏺ Done.", "", "Error: connection lost", "user@host:~/project$"]);
    expect(readReaderLive(plainBuffer(PERMISSION), "Claude").screen).toEqual([]);
  });

  it("reads OpenCode 2's mini start screen as its input frame, not a stray screen", () => {
    // 2.1.3, as a local-model tab draws it before the first prompt.
    const idle = readReaderLive(plainBuffer([
      "▪ oc mini v2.1.3 · ~/projects/app",
      "",
      "┃ Ask anything, / for commands, @ for context…",
      "",
      "Build · gemma4:26b · Ollama (local) · ctrl+p menu",
    ]), "gemma4:26b · OpenCode", 120);
    expect(idle.stray).toBe(false);
    expect(idle.working).toBeNull();
    expect(idle.status).toEqual({ mode: "build", model: "gemma4:26b", path: "~/projects/app" });
    const busy = readReaderLive(plainBuffer([
      "› Read a.txt and tell me its content in one sentence.",
      "┃",
      "🯦 esc interrupt · Build · gemma4:e4b · 7.7K (6%) · Ollama · ctrl+p menu",
    ]), "gemma4:e4b · OpenCode", 120);
    expect(busy.stray).toBe(false);
    expect(busy.working).not.toBeNull();
    expect(busy.status).toEqual({ mode: "build", model: "gemma4:e4b", context: "94%" });
  });

  it("reads the CLIs' real first-run screens as their own questions", () => {
    const theme = readReaderLive(plainBuffer(CLAUDE_THEME), "Claude", 120);
    expect(theme.question?.options).toHaveLength(7);
    expect(theme.question?.options[1].label).toBe("Dark mode");
    expect(theme.question?.current).toBe(1);
    // The logo's block characters are no rule the question starts under.
    expect(theme.ask.join(" ")).toMatch(/^Choose the text style/);
    const codex = readReaderLive(plainBuffer(CODEX_SIGN_IN), "Codex", 120);
    expect(codex.question?.options.map((option) => option.label)).toEqual([
      "Sign in with ChatGPT", "Sign in with Device Code", "Use an OpenAI API key", "Use Amazon Bedrock",
    ]);
    expect(codex.question?.options[2].description).toBe("Pay for what you use");
    expect(codex.ask).toEqual(["Choose how you want to use Codex."]);
    expect(answerKeys(codex.question!, codex.question!.options[2])).toEqual(["\u001b[B", "\u001b[B", "\r"]);
    const agy = readReaderLive(plainBuffer(AGY_SIGN_IN), "Antigravity", 120);
    expect(agy.question?.options.map((option) => option.label)).toEqual(["Google OAuth", "Use a Google Cloud project"]);
    // Its color scheme step: unnumbered rows under the box's own `>`, a
    // preview box beside them at a wide pane (the user's screenshot).
    const scheme = readReaderLive(plainBuffer(AGY_COLOR_SCHEME), "Google Antigravity", 160);
    expect(scheme.stray).toBe(false);
    expect(scheme.question?.options.map((option) => option.label)).toEqual([
      "terminal", "light", "solarized light", "colorblind-friendly light",
      "dark", "solarized dark", "colorblind-friendly dark", "tokyo night",
    ]);
    expect(scheme.ask).toEqual(["Choose your color scheme:"]);
    expect(scheme.context).toEqual([]);
    expect(scheme.status).toEqual({ mode: "auto", model: "Gemini 4 Hydrogen", effort: "high" });
    expect(answerKeys(scheme.question!, scheme.question!.options[4])).toEqual(["\u001b[B", "\u001b[B", "\u001b[B", "\u001b[B", "\r"]);
    // A page that takes typed words is shown, never taken for the input box.
    const key = readReaderLive(plainBuffer(CODEX_KEY_PAGE), "Codex", 120);
    expect(key.question).toBeNull();
    expect(key.stray).toBe(true);
    expect(key.screen.join("\n")).toContain("Paste or type your API key below.");
  });

  it("redraws when only the session folder or goal changes", () => {
    const live = readReaderLive(plainBuffer([">", "? for shortcuts"]), "Claude");
    const a = { ...live, status: { path: "/work/a", goal: true } };
    expect(sameReaderLive(a, { ...a, status: { ...a.status, path: "/work/b" } })).toBe(false);
    expect(sameReaderLive(a, { ...a, status: { ...a.status, goal: false } })).toBe(false);
  });

  it("tells a redraw of the same state from a change", () => {
    const a = readReaderLive(plainBuffer(PERMISSION), "Claude");
    const b = readReaderLive(plainBuffer(PERMISSION), "Claude");
    expect(sameReaderLive(a, b)).toBe(true);
    const busy = readReaderLive(plainBuffer(["✻ Thinking… (9s · esc to interrupt)", "> "]), "Claude");
    const later = readReaderLive(plainBuffer(["✻ Thinking… (10s · esc to interrupt)", "> "]), "Claude");
    expect(sameReaderLive(busy, later)).toBe(false);
  });
});

describe("output above Claude Code's input box is not a dialog", () => {
  // Claude Code takes its input box off the screen while a dialog is up, so a
  // box on screen means the rows above it are output, whatever they look like.
  const BOX = [
    `${"─".repeat(60)} my-project ─`,
    "❯ ",
    "─".repeat(76),
    "  ? for shortcuts",
  ];
  const answer = (list: string[]) => [
    "❯ which container should I use?",
    "",
    "⏺ Three options, in the order I would try them:",
    "",
    ...list,
    "",
    "  The first is the simplest.",
    "",
    ...BOX,
  ];

  it("reads a `>`-led numbered list in an answer as output", () => {
    const rows = answer(["  > 1. Use a map", "    2. Use a vec", "    3. Use a set"]);
    const live = readReaderLive(plainBuffer(rows), "Claude", 76);
    expect(live.question).toBeNull();
    expect(live.ask).toEqual([]);
    expect(live.stray).toBe(false);
  });

  it("reads other highlight marks in an answer as output too", () => {
    for (const mark of ["→", "❯", "›", "▸"]) {
      const rows = answer([`  ${mark} 1. Use a map`, "    2. Use a vec"]);
      expect(readReaderLive(plainBuffer(rows), "Claude", 76).question, mark).toBeNull();
    }
  });

  it("reads an answer's list whose last row sits right on the box", () => {
    const rows = ["❯ pick one", "⏺ Options:", "  > 1. Use a map", "    2. Use a vec", ...BOX];
    expect(readReaderLive(plainBuffer(rows), "claude", 76).question).toBeNull();
  });

  it("still reads the same rows as a dialog once no box is on screen", () => {
    const rows = ["❯ which container should I use?", "", "⏺ Which one?", "", "  ❯ 1. Use a map", "    2. Use a vec", "    3. Use a set", "", "  Enter to select · ↑/↓ to navigate · Esc to cancel"];
    const live = readReaderLive(plainBuffer(rows), "Claude", 76);
    expect(live.question?.options.map((option) => option.label)).toEqual(["Use a map", "Use a vec", "Use a set"]);
    expect(live.question?.current).toBe(0);
  });

  it("keeps reading a permission dialog whose footer is followed by the session's rule", () => {
    // Not an input box: a labelled rule alone, as Claude Code 2.1.314 draws it.
    const rows = [...PERMISSION, `${"─".repeat(60)} my-project ─`];
    expect(readReaderLive(plainBuffer(rows), "Claude", 76).question?.options).toHaveLength(3);
  });

  it("leaves other CLIs' boxes alone: Codex's `›` dialog still reads", () => {
    const rows = [
      "  Allow Codex to run `ls`?",
      "",
      "› 1. Yes, proceed (y)",
      "  2. No, and tell Codex what to do differently (esc)",
      "",
      "  Press enter to confirm or esc to cancel",
    ];
    expect(readReaderLive(plainBuffer(rows), "Codex", 76).question?.options).toHaveLength(2);
  });
});

/** OpenCode 2.4.0's `What's new` notice after an update from 2.3.2, captured
 * 2026-11-23 at 120×40: laid over the start screen, whose box and status bar
 * show through on the left and right of its rows. */
const OPENCODE_WHATS_NEW = [
  "",
  "",
  "",
  "",
  "",
  "",
  "                                 What's new in 2.4.0                                esc",
  "",
  "",
  "                                 Built-In Desktop Browser",
  "                                 Import your sign-ins and browsing history from Chrome,",
  "                                 Edge, Firefox or Safari, and add extensions from",
  "                                 Chromium browsers or the Chrome and Edge stores.",
  "                                 Everything stays in one persistent desktop profile:",
  "                                 chat links open signed in, your tabs survive restarts",
  "                                 and the agent can read and drive the…",
  "",
  "                                 Automations",
  "                                 Ask the agent to run a prompt, a script or a shell",
  "                                 command on a timer, on a cron schedule or when an MCP",
  "                       ┃         server sends an event, and manage them with /",
  "                       ┃  Ask    automation. Set \"automations\": false in your config if",
  "                       ┃         you don't want them.",
  "                       ┃  Buil",
  "                       ╹▀▀▀▀▀▀   Generate Videos                                          ▀▀▀▀▀▀▀▀",
  "                       ~/work:   When a connected provider has a video model, the agent   commands",
  "                                 can make videos with generate_video. It keeps working",
  "                                 while the video renders and saves the files into your",
  "                                 workspace when they're ready.",
  "",
  "                                 New TUI Look",
  "",
  "",
  "",
  "                                                                               ok enter",
  "",
  "",
  "",
  "                                                                                                                 2.4.0",
  "",
];

/** The same notice at 60×30, where it covers the whole width. */
const OPENCODE_WHATS_NEW_60 = [
  "",
  "",
  "",
  "",
  "    What's new in 2.4.0                              esc",
  "",
  "",
  "    Built-In Desktop Browser",
  "    Import your sign-ins and browsing history from",
  "    Chrome, Edge, Firefox or Safari, and add extensions",
  "    from Chromium browsers or the Chrome and Edge",
  "    stores. Everything stays in one persistent desktop",
  "    profile: chat links open signed in, your tabs",
  "    survive restarts and the agent can read and drive",
  "    the…",
  "",
  "    Automations",
  "    Ask the agent to run a prompt, a script or a shell",
  "    command on a timer, on a cron schedule or when an",
  "    MCP server sends an event, and manage them with /",
  "    automation. Set \"automations\": false in your config",
  "    if you don't want them.",
  "",
  "",
  "",
  "",
  "                                                ok enter",
  "",
  "",
  "",
];

describe("readReaderLive on OpenCode's What's new notice", () => {
  it("reads it as a dialog with the notice's own text and its one key, not a stray screen", () => {
    const live = readReaderLive(plainBuffer(OPENCODE_WHATS_NEW), "OpenCode", 120);
    expect(live.stray).toBe(false);
    expect(live.question?.title).toBe("What's new in 2.4.0");
    expect(live.ask).toEqual(["What's new in 2.4.0"]);
    expect(live.question?.options.map((option) => [option.label, option.keys])).toEqual([["OK", ["\r"]]]);
    expect(answerKeys(live.question!, live.question!.options[0])).toEqual(["\r"]);
    expect(live.context[0]).toBe("Built-In Desktop Browser");
    // The composer and status bar behind it stay out of its text.
    expect(live.context).toContain("automation. Set \"automations\": false in your config if");
    expect(live.context).toContain("When a connected provider has a video model, the agent");
    expect(live.context.join("\n")).not.toMatch(/┃|Ask {2}|~\/work|commands|ok enter|2\.4\.0$/u);
    expect(live.context[live.context.length - 1]).toBe("New TUI Look");
  });

  it("reads it on a narrow pane", () => {
    const live = readReaderLive(plainBuffer(OPENCODE_WHATS_NEW_60), "OpenCode", 60);
    expect(live.question?.title).toBe("What's new in 2.4.0");
    expect(live.context.slice(0, 2)).toEqual(["Built-In Desktop Browser", "Import your sign-ins and browsing history from"]);
    expect(live.context[live.context.length - 1]).toBe("if you don't want them.");
  });

  it("is OpenCode's alone, and its pickers are no notice", () => {
    expect(readReaderLive(plainBuffer(OPENCODE_WHATS_NEW), "Claude", 120).question?.title).not.toBe("What's new in 2.4.0");
    const pad = " ".repeat(34);
    const picker = readReaderLive(plainBuffer([
      `${pad}Free models${" ".repeat(38)}esc`,
      `${pad}Connect a provider for access to more models`,
      `${pad}Search`,
      `${" ".repeat(30)}┃ ▪ Tidepool Alpha Free`,
      `${pad}Hy4 flash Free`,
      `${pad}connect provider ctrl+a              favorite ctrl+f`,
    ]), "OpenCode", 120);
    expect(picker.question).toBeNull();
  });
});

// OpenCode 2.4.4's full TUI holding two prompts the Chat queued (Ctrl+X Enter)
// behind a running turn, 120×40 (`scripts/verify-cli/opencode/queue.py`). The
// readable lines drop the box's `┃`, so the queued row was once read off them
// and never found: the sending bubble lost Send now / Cancel and edit.
it("reads OpenCode's full-TUI queued row off the raw screen, box bar and all", () => {
  const rows = [
    "  ┃  STUB:CALL bash {\"command\":\"sleep 25\",\"description\":\"hold\"}",
    "",
    "     ⠏ Running command…",
    "",
    "     Press ctrl+b to move running work to the background",
    "",
    "  ┃",
    "  ┃  2 queued · Say QA1.",
    "  ┃",
    "",
    "  ┃",
    "  ┃  Build · stub Ollama (local)",
    `  ╹${"▀".repeat(114)}`,
    "   ⬝⬝⬝⬝⬝⬝⬝⬝ esc interrupt                                        ↓ 1 shell  ctrl+p commands",
  ];
  const live = readReaderLive(plainBuffer(rows), "OpenCode", 120);
  expect(live.working).not.toBeNull();
  expect(live.openCodeQueued).toBe(true);
  // Output that only says it, outside the box, is no queue.
  expect(readReaderLive(plainBuffer(rows.map((row) => row.replace("┃  2 queued", "   2 queued"))), "OpenCode", 120).openCodeQueued).toBe(false);
});
