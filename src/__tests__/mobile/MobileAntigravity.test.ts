import { describe, expect, it } from "vitest";
import captured152 from "../fixtures/antigravity152.json";
import captured159 from "../fixtures/antigravity159.json";
import { inputFrameStart, sessionStatus } from "../../../mobile-web/src/terminal/statusLine";
import {
  antigravityDialogStart,
  antigravityEffortKeys,
  antigravityFooter,
  isAntigravityHintRow,
  isAntigravityTab,
  readAntigravityEffort,
  readAntigravityFirstRun,
  readAntigravityPicker,
} from "../../../mobile-web/src/terminal/antigravity";
import { voicePickable } from "../../../mobile-web/src/handsFree";
import { readLiveQuestion } from "../../../mobile-web/src/terminal/liveDialog";
import { answerRowKeys, freeTextRow, freeTextWrites, readSelectPrompt, selectSignature } from "../../../mobile-web/src/terminal/selectPrompt";
import { modelRowsOf, modelRowsStep, sameModelRows } from "../../../mobile-web/src/terminal/modelRows";
import {
  readableScreen,
  type ReadableBufferLike,
  type ReadableLine,
} from "../../../mobile-web/src/terminal/readableScreen";
import { BRAND } from "../../lib/brand";

/**
 * Google Antigravity as the phone reads it. Every screen below is a real one:
 * the rows come from captures of an `agy` 1.2.7 session driven through a pty
 * at 80×24 and replayed through the phone's own emulator, after
 * `readableScreen` — so the box's rules are gone, trailing padding with them.
 */

let seq = 0;
const line = (text: string): ReadableLine => ({
  key: `l${seq += 1}`,
  text,
  spans: text ? [{ text }] : [],
});
const lines = (...texts: string[]) => texts.map((text) => line(text));

const LABEL = "Google Antigravity";

/** The bottom of an idle frame: the input box, then the one row Antigravity
 * keeps under it. */
const IDLE = [
  ">",
  "? for shortcuts                                          Gemini 3.8 Flash · high",
];

/** `/model`, with a Gemini model highlighted: the dialog is drawn *under* the
 * box, its rows carry no numbers, its highlight is the box's own `>`, and the
 * slider under them belongs to the highlighted row. Seven models exist and six
 * are drawn — the slider takes the seventh row's place. */
const PICKER = [
  ">",
  "Switch Model",
  "",
  "  Search:",
  "",
  "  Gemini 3.8 Flash",
  "  Gemini 3.7 Flash",
  "> Gemini 3.6 Flash             (current)",
  "  Gemini 3.1 Pro",
  "  Claude Sonnet 4.6 (Thinking)",
  "  Claude Opus 4.6 (Thinking)",
  "",
  "  Effort  ◂        ●━━━━━━━━━━━━━━◉──────────────○        ▸",
  "                  low          medium          high",
  "            Balanced speed and reasoning quality for most tasks",
  "  [1-6 of 7 items]",
  "",
  "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back",
  "",
  "                                                       Gemini 3.6 Flash · medium",
];

/** The same dialog with a model that has no effort highlighted: the slider is
 * gone, and every row fits. */
const PICKER_NO_EFFORT = [
  ">",
  "Switch Model",
  "",
  "  Search:",
  "",
  "  Gemini 3.8 Flash",
  "  Gemini 3.7 Flash",
  "  Gemini 3.6 Flash             (current)",
  "  Gemini 3.1 Pro",
  "> Claude Sonnet 4.6 (Thinking)",
  "  Claude Opus 4.6 (Thinking)",
  "  GPT-OSS 120B (Medium)",
  "",
  "Keyboard: ↑/↓ Navigate  enter Select  esc Go Back",
  "",
  "                                                       Gemini 3.6 Flash · medium",
];

describe(`${BRAND.display} Mobile — Antigravity's model and effort`, () => {
  it("reads the model and the effort out of the footer's right-hand column", () => {
    expect(sessionStatus(lines("The tests pass.", "", ...IDLE), LABEL))
      .toEqual({ model: "Gemini 3.8 Flash", effort: "high" });
  });

  it("reads a model that has no effort as a model alone", () => {
    expect(sessionStatus(lines(
      ">",
      "? for shortcuts                                     Claude Sonnet 4.6 (Thinking)",
    ), LABEL)).toEqual({ model: "Claude Sonnet 4.6 (Thinking)" });
  });

  it("leaves another family's screen to the reader it belongs to", () => {
    // The same rows on a Gemini CLI tab: the phrase is not this family's.
    expect(sessionStatus(lines(...IDLE), "Google Gemini")).toEqual({ model: "Gemini" });
    expect(isAntigravityTab("Google Gemini")).toBe(false);
    expect(isAntigravityTab(undefined)).toBe(false);
  });

  it("reads no status out of a row whose columns are key hints", () => {
    expect(antigravityFooter("Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back")).toBeNull();
    expect(antigravityFooter("  ↑/↓ Navigate · enter Select · tab Complete")).toBeNull();
    // The banner's own rows: a path is not a model, and neither is an address.
    expect(antigravityFooter(`   ▄▀▀    ▀▀▄     ~/${BRAND.slug}/projects/project${BRAND.slug}`)).toBeNull();
    expect(antigravityFooter("     ▀▀▀▀▀▀       someone@example.com (Antigravity Starter Quota)")).toBeNull();
  });

  it("numbers the dialog's rows by their place in its whole list", () => {
    const picker = readAntigravityPicker(lines(...PICKER));
    expect(picker).toBeTruthy();
    expect(picker!.title).toBe("Switch Model");
    expect(picker!.options.map((option) => `${option.number}. ${option.label}`)).toEqual([
      "1. Gemini 3.8 Flash",
      "2. Gemini 3.7 Flash",
      "3. Gemini 3.6 Flash",
      "4. Gemini 3.1 Pro",
      "5. Claude Sonnet 4.6 (Thinking)",
      "6. Claude Opus 4.6 (Thinking)",
    ]);
    // The row the session is on is marked as the dialog marks it, and the
    // window note says one more model exists than is drawn.
    expect(picker!.options[2].description).toBe("(current)");
    expect(picker!.current).toBe(2);
    expect(picker!.hidden).toBe(1);
  });

  it("lists every row once the dialog draws the whole list", () => {
    const picker = readAntigravityPicker(lines(...PICKER_NO_EFFORT));
    expect(picker!.options.map((option) => option.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(picker!.options[6].label).toBe("GPT-OSS 120B (Medium)");
    expect(picker!.current).toBe(4);
    expect(picker!.hidden).toBeUndefined();
  });

  it("keeps the auto-compaction override out of the current model's name", () => {
    const picker = readAntigravityPicker(lines(...PICKER.map((row) => row.replace("(current)", "(current · 838860)"))));
    expect(picker?.options[2]).toMatchObject({ label: "Gemini 3.6 Flash", description: "(current)" });
  });

  it("keeps 1.5.20's context window out of the current model's name", () => {
    for (const note of ["512K", "1M", "838.9K"]) {
      const picker = readAntigravityPicker(lines(...PICKER.map((row) => row.replace("(current)", `(current · ${note})`))));
      expect(picker?.options[2]).toMatchObject({ label: "Gemini 3.6 Flash", description: "(current)" });
    }
  });

  it("reads nothing where the heading is a line of output", () => {
    expect(readAntigravityPicker(lines(
      "Switch Model",
      "",
      "  Gemini 3.8 Flash",
      "> Gemini 3.7 Flash",
      ...IDLE,
    ))).toBeNull();
  });

  it("reads the slider's stops, and which one it sits on", () => {
    expect(readAntigravityEffort(lines(...PICKER))).toEqual({
      current: 1,
      stops: [
        { label: "low" },
        { label: "medium", description: "Balanced speed and reasoning quality for most tasks" },
        { label: "high" },
      ],
    });
    // Gemini 3.1 Pro offers two stops, not three.
    expect(readAntigravityEffort(lines(
      "  Effort  ◂            ◉──────────────────────○            ▸",
      "                      low                   high",
      "            Faster responses, lighter reasoning — great for simpler tasks",
      "  [1-6 of 7 items]",
    ))).toEqual({
      current: 0,
      stops: [
        { label: "low", description: "Faster responses, lighter reasoning — great for simpler tasks" },
        { label: "high" },
      ],
    });
    // A model with no slider: the dialog draws none, and none is invented.
    expect(readAntigravityEffort(lines(...PICKER_NO_EFFORT))).toBeNull();
  });

  it("moves the slider with the arrows the dialog's own keyboard row names", () => {
    expect(antigravityEffortKeys(1, 2)).toEqual(["\u001b[C"]);
    expect(antigravityEffortKeys(2, 0)).toEqual(["\u001b[D", "\u001b[D"]);
    expect(antigravityEffortKeys(1, 1)).toEqual([]);
  });

  it("cuts the reading view at the box the dialog is drawn under", () => {
    const screen = lines("The tests pass.", "", ...PICKER);
    // Not at the `>` of a model row, and not below the dialog either: the
    // whole of it is the frame the model sheet is showing.
    expect(inputFrameStart(screen, LABEL)).toBe(1);
    // The status the chips read is the session's, not the highlighted row's.
    expect(sessionStatus(screen, LABEL)).toEqual({ model: "Gemini 3.6 Flash", effort: "medium" });
  });

  it("cuts an idle frame at its own box, blank row and all", () => {
    expect(inputFrameStart(lines("The tests pass.", "", ...IDLE), LABEL)).toBe(1);
  });

  it("reads the efforts past high that `--effort` takes", () => {
    // `max` has its own gauge colour since at least 1.2.14, and 1.3 added
    // `xhigh`: a footer naming either still names the session's model.
    expect(antigravityFooter("? for shortcuts                                Claude Opus 4.6 (Thinking) · xhigh"))
      .toEqual({ model: "Claude Opus 4.6 (Thinking)", effort: "xhigh" });
    expect(antigravityFooter("? for shortcuts                                Claude Opus 4.6 (Thinking) · max"))
      .toEqual({ model: "Claude Opus 4.6 (Thinking)", effort: "max" });
    // The gauge's own label row is not a model called "max".
    expect(antigravityFooter("            low       medium       high       xhigh       max")).toBeNull();
  });

  it("reads `none`, the word 1.5.27's `--effort` help added", () => {
    // 1.5.27 on a model with low and high only clamps `--effort none` to
    // `low` (the footer row below, captured); a model with a `none` stop would
    // print the word, and a footer naming it still names the model.
    expect(antigravityFooter("? for shortcuts                                             Gemini 3.1 Pro · low"))
      .toEqual({ model: "Gemini 3.1 Pro", effort: "low" });
    expect(antigravityFooter("? for shortcuts                                             Gemini 3.1 Pro · none"))
      .toEqual({ model: "Gemini 3.1 Pro", effort: "none" });
    expect(antigravityFooter("            none       low       high")).toBeNull();
  });
});

/** Raw rows as tmux's `capture-pane` printed them, fed through the phone's
 * own `readableScreen` — so the box's rules and the underline under `Search:`
 * are dropped by the code that drops them in the app, not by the fixture. */
function capturedScreen(rows: string[]): ReadableLine[] {
  const buffer: ReadableBufferLike = {
    length: rows.length,
    getLine: (row) => (rows[row] === undefined ? undefined : { translateToString: () => rows[row] }),
  };
  return readableScreen(buffer).lines;
}

const RULE = "─".repeat(80);

describe(`${BRAND.display} Mobile — Antigravity 1.3.3, captured`, () => {
  // `agy` 1.3.3 at 80×24 in a private tmux server, signed in with a Gemini
  // API key (its four-model catalog, so every row fits and no window note is
  // drawn). 1.2.14 drew these screens byte for byte the same; only the
  // banner's version differs. The banner's folder row is shortened here.
  const BANNER = ["  Antigravity CLI 1.3.3", "  Gemini API key", "  Gemini 3.1 Pro (Low)", "  ~/work", ""];
  const BOX = [RULE, ">", RULE];

  it("reads the idle footer", () => {
    const screen = capturedScreen([
      ...BANNER, ...BOX,
      "? for shortcuts                                             Gemini 3.1 Pro · low",
    ]);
    expect(sessionStatus(screen, LABEL)).toEqual({ model: "Gemini 3.1 Pro", effort: "low" });
  });

  it("reads the /model dialog and its three-stop gauge", () => {
    const screen = capturedScreen([
      ...BANNER, ...BOX,
      "Switch Model",
      "",
      "  Search:",
      `          ${"─".repeat(20)}`,
      "",
      "> Gemini 3.8 Flash",
      "  Gemini 3.7 Flash",
      "  Gemini 3.6 Flash",
      "  Gemini 3.1 Pro   (current)",
      "",
      "  Effort  ◂        ●━━━━━━━━━━━━━━◉──────────────○        ▸",
      "                  low          medium          high",
      "            Balanced speed and reasoning quality for most tasks",
      "",
      "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back",
      "",
      "                                                            Gemini 3.1 Pro · low",
    ]);
    const picker = readAntigravityPicker(screen);
    expect(picker!.options.map((option) => `${option.number}. ${option.label}`)).toEqual([
      "1. Gemini 3.8 Flash",
      "2. Gemini 3.7 Flash",
      "3. Gemini 3.6 Flash",
      "4. Gemini 3.1 Pro",
    ]);
    expect(picker!.options[3].description).toBe("(current)");
    expect(picker!.current).toBe(0);
    expect(picker!.hidden).toBeUndefined();
    expect(readAntigravityEffort(screen)).toEqual({
      current: 1,
      stops: [
        { label: "low" },
        { label: "medium", description: "Balanced speed and reasoning quality for most tasks" },
        { label: "high" },
      ],
    });
    // The chips read the session's own status, not the highlighted row's.
    expect(sessionStatus(screen, LABEL)).toEqual({ model: "Gemini 3.1 Pro", effort: "low" });
  });

  it("reads the footer once Enter has applied model and effort together", () => {
    const screen = capturedScreen([
      "  ⎿  Model set to Gemini 3.8 Flash (High)",
      "", ...BOX,
      "? for shortcuts                                          Gemini 3.8 Flash · high",
    ]);
    expect(sessionStatus(screen, LABEL)).toEqual({ model: "Gemini 3.8 Flash", effort: "high" });
  });
});

describe(`${BRAND.display} Mobile — Antigravity 1.4.5, captured`, () => {
  // Same setup as 1.3.3's. The catalog gained Gemini 4 Argon, and the dialog
  // now opens with the highlight on the session's own model — so the gauge it
  // draws is that model's: Gemini 3.1 Pro's two stops.
  const BANNER = ["  Antigravity CLI 1.4.5", "  Gemini API key", "  Gemini 3.1 Pro (Low)", "  ~/work", ""];
  const BOX = [RULE, ">", RULE];

  it("reads the /model dialog opened on the current row, and its two-stop gauge", () => {
    const screen = capturedScreen([
      ...BANNER, ...BOX,
      "Switch Model",
      "",
      "  Search:",
      `          ${"─".repeat(20)}`,
      "",
      "  Gemini 4 Argon",
      "  Gemini 3.8 Flash",
      "  Gemini 3.7 Flash",
      "  Gemini 3.6 Flash",
      "> Gemini 3.1 Pro   (current)",
      "",
      "  Effort  ◂            ◉──────────────────────○            ▸",
      "                      low                   high",
      "            Faster responses, lighter reasoning — great for simpler tasks",
      "",
      "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back",
      "",
      "                                                            Gemini 3.1 Pro · low",
    ]);
    const picker = readAntigravityPicker(screen);
    expect(picker!.options.map((option) => option.label)).toEqual([
      "Gemini 4 Argon", "Gemini 3.8 Flash", "Gemini 3.7 Flash", "Gemini 3.6 Flash", "Gemini 3.1 Pro",
    ]);
    expect(picker!.current).toBe(4);
    expect(picker!.options[4].description).toBe("(current)");
    expect(readAntigravityEffort(screen)).toEqual({
      current: 0,
      stops: [
        { label: "low", description: "Faster responses, lighter reasoning — great for simpler tasks" },
        { label: "high" },
      ],
    });
  });

  it("reads the new model's footer once Enter has applied it", () => {
    const screen = capturedScreen([
      "> /model",
      "  ⎿  Model set to Gemini 4 Argon (High)",
      "", ...BOX,
      "? for shortcuts                                            Gemini 4 Argon · high",
    ]);
    expect(sessionStatus(screen, LABEL)).toEqual({ model: "Gemini 4 Argon", effort: "high" });
  });
});

describe(`${BRAND.display} Mobile — Antigravity 1.4.11, captured`, () => {
  // Same setup, beside 1.4.5. Idle footer, `/model`, gauges, Enter and
  // `/effort` are unchanged but for the banner's version. Since 1.4.9 the
  // first-run steps fit the pane, so they keep the footer 1.4.5 ran off it.
  it("reads the model off the footer a first-run step now keeps", () => {
    const screen = capturedScreen([
      "Welcome to Antigravity CLI!",
      "",
      "Choose your color scheme:",
      "",
      "  > terminal",
      "    light",
      "    solarized light",
      "    colorblind-friendly light",
      "    dark",
      "    solarized dark",
      "    colorblind-friendly dark",
      "    tokyo night",
      "  (widen the terminal to see a preview)",
      "",
      "    [Next]",
      "",
      "  ↑/↓ Navigate · enter Confirm",
      "                      Gemini 3.1 Pro · low",
    ]);
    expect(sessionStatus(screen, LABEL)).toEqual({ model: "Gemini 3.1 Pro", effort: "low" });
    expect(readAntigravityPicker(screen)).toBeNull();
    // The step is a question of its own: the schemes, the highlight on the
    // first, the heading as its question.
    const step = readAntigravityFirstRun(screen)!;
    expect(step.options.map((option) => option.label)).toEqual([
      "terminal", "light", "solarized light", "colorblind-friendly light",
      "dark", "solarized dark", "colorblind-friendly dark", "tokyo night",
    ]);
    expect(step.current).toBe(0);
    expect(step.title).toBe("Choose your color scheme:");
    // The phone reads it off the whole screen, as `liveTail` hands it over.
    expect(readLiveQuestion(screen, screen, LABEL)?.options).toHaveLength(8);
  });

  it("takes no key hint for a stop's description at phone width", () => {
    // 42×24 (1.4.5 too): the dialog leaves the description out, so the row
    // after the stops' labels is its own key hint.
    const screen = capturedScreen([
      "    ▀▀▀▀▀▀▀▀      Gemini 3.1 Pro (Low)",
      "   ▄▀▀    ▀▀▄     ~/work",
      "  ▄▀▀      ▀▀▄",
      "",
      "──────────────────────────────────────────",
      ">",
      "──────────────────────────────────────────",
      "Switch Model",
      "",
      "  Search:",
      "          ────────────────────",
      "",
      "  Gemini 4 Argon",
      "  Gemini 3.8 Flash",
      "  Gemini 3.7 Flash",
      "  Gemini 3.6 Flash",
      "> Gemini 3.1 Pro   (current)",
      "",
      "  Effort  ◂       ◉────────────○       ▸",
      "                 low         high",
      "",
      "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter",
      "",
      "                      Gemini 3.1 Pro · low",
    ]);
    expect(readAntigravityPicker(screen)!.options).toHaveLength(5);
    expect(readAntigravityEffort(screen)).toEqual({ current: 0, stops: [{ label: "low" }, { label: "high" }] });
  });
});

describe(`${BRAND.display} Mobile — Antigravity's first-run color scheme step`, () => {
  /** The step at a wide pane, laid out from the user's screenshot
   * (2026-12-15): the preview drawn in a box beside the list, on its rows. */
  const WIDTH = 54;
  const beside = (left: string, inner = "") => `${left.padEnd(30)}│ ${inner.padEnd(WIDTH - 4)} │`;
  const wide = (highlight: string) => [
    "Welcome to Antigravity CLI!",
    "",
    `${"Choose your color scheme:".padEnd(30)}┌${"─".repeat(WIDTH - 2)}┐`,
    beside("", "> you: add a greeting function"),
    ...["terminal", "light", "solarized light", "colorblind-friendly light", "dark", "solarized dark", "colorblind-friendly dark", "tokyo night"]
      .map((scheme, at) => beside(`${scheme === highlight ? "  > " : "    "}${scheme}`, at === 1 ? "  Here's the change:" : at === 4 ? "5  -  func main() {" : "")),
    beside("", "7     }"),
    beside("", "▾ Thought Process"),
    beside("", "• dim: press Enter to continue"),
    `${"".padEnd(30)}└${"─".repeat(WIDTH - 2)}┘`,
    "",
    "    [Next]",
    "",
    "  ↑/↓ Navigate · enter Confirm",
    `${"".padEnd(100)}auto · Gemini 4 Hydrogen · high`,
  ];

  it("reads the schemes without the preview beside them", () => {
    const step = readAntigravityFirstRun(capturedScreen(wide("terminal")))!;
    expect(step.options.map((option) => option.label)).toEqual([
      "terminal", "light", "solarized light", "colorblind-friendly light",
      "dark", "solarized dark", "colorblind-friendly dark", "tokyo night",
    ]);
    expect(step.current).toBe(0);
    expect(step.title).toBe("Choose your color scheme:");
    // The preview's own `> you: …` row is no highlight.
    expect(readAntigravityFirstRun(capturedScreen(wide("tokyo night")))!.current).toBe(7);
  });

  it("takes neither the sign-in step nor a screen without its key hint", () => {
    expect(readAntigravityFirstRun(capturedScreen([
      " Select login method:",
      " > 1. Google OAuth",
      "   2. Use a Google Cloud project",
      "",
      "   ↑/↓ Navigate · enter Select",
    ]))).toBeNull();
    expect(readAntigravityFirstRun(capturedScreen(wide("terminal").slice(0, -2)))).toBeNull();
  });
});

describe(`${BRAND.display} Mobile — Antigravity 1.6.7's terms and trust steps`, () => {
  // Captured from the 1.6.7 Windows binary in a private home, at 120x40 and
  // 44x30. It prints its key hints in lower case, where 1.6.6 capitalised them.
  const terms = (box = "  > [ ]", buttons = "    [Previous]      [Done]", hint = "  ↑/↓ navigate · enter toggle") => [
    "",
    "    ▄▀▀▄",
    "   ▀▀▀▀▀▀",
    "",
    "Terms of Service & Data Use",
    "",
    "AI coding agents are known to have certain security risks, including autonomous code execution, data exfiltration,",
    "prompt injection and supply chain risks. Ensure that you monitor and verify all actions taken by the agent.",
    "",
    "-".repeat(120),
    "",
    `${box} Yes, I agree to help improve Antigravity CLI by allowing`,
    "      Google to collect and use my Interactions data,",
    "      subject to the Google Antigravity CLI Terms of Service",
    "      and Google Privacy Policy. I understand I can",
    "      choose to opt out later whenever I want via my",
    "      settings.",
    "",
    "      Links:",
    "      - Terms of Service: https://antigravity.google/terms",
    "      - Privacy Policy: https://policies.google.com/privacy",
    "",
    buttons,
    "",
    "",
    hint,
    `${"".padEnd(100)}Gemini 4 Neon · high`,
  ];
  const keysOf = (rows: string[]) => {
    const step = readAntigravityFirstRun(capturedScreen(rows))!;
    return step.options.map((option) => answerRowKeys(step, option));
  };
  const [UP, DOWN, RIGHT, LEFT] = ["A", "B", "C", "D"].map((key) => `\u001b[${key}`);

  it("shows the consent whole, unticked, with its two buttons", () => {
    const screen = capturedScreen(terms());
    const step = readLiveQuestion(screen, screen, LABEL)!;
    expect(step.title).toBe("Terms of Service & Data Use");
    expect(step.options.map((option) => [option.label, option.ticked])).toEqual([
      ["Yes, I agree to help improve Antigravity CLI by allowing Google to collect and use my Interactions data, subject to the Google Antigravity CLI Terms of Service and Google Privacy Policy. I understand I can choose to opt out later whenever I want via my settings.", false],
      ["Done", undefined],
      ["Previous", undefined],
    ]);
    expect(step.body?.[0]).toMatch(/^AI coding agents are known/u);
    expect(step.body).toContain("- Terms of Service: https://antigravity.google/terms");
    // Never by voice: it is a consent.
    expect(voicePickable(step)).toBe(false);
  });

  it("answers from wherever the highlight is", () => {
    const confirm = "  ↑/↓ navigate · enter confirm";
    expect(keysOf(terms())).toEqual([[" "], [DOWN, RIGHT, "\r"], [DOWN, "\r"]]);
    expect(keysOf(terms("    [ ]", "  >  Previous       [Done]", confirm))).toEqual([[UP, " "], [RIGHT, "\r"], ["\r"]]);
    expect(keysOf(terms("    [ ]", "    [Previous]    >  Done ", confirm))).toEqual([[UP, " "], ["\r"], [LEFT, "\r"]]);
  });

  it("takes a box ticked for a new step, so the card can be tapped again", () => {
    const off = readAntigravityFirstRun(capturedScreen(terms()))!;
    const on = readAntigravityFirstRun(capturedScreen(terms("  > [x]")))!;
    expect(on.options[0].ticked).toBe(true);
    expect(selectSignature(on)).not.toBe(selectSignature(off));
  });

  it("reads 1.6.6's capitalised hint, and a pane that pages the text", () => {
    const narrow = [
      "Terms of Service & Data Use",
      "",
      "AI coding agents are known to have certain",
      "security risks, including autonomous code",
      "taken by the agent.",
      "",
      "-".repeat(42),
      "",
      "  > [ ] Yes, I agree to help improve",
      "      Antigravity CLI by allowing Google",
      "      and Google Privacy Policy. I",
      "  (1–17 of 26 lines)",
      "",
      "    [Previous]      [Done]",
      "",
      "  ↑/↓ Navigate · enter Toggle",
      "  shift+↑/↓ Scroll",
      "                      Gemini 4 Neon · high",
    ];
    const step = readAntigravityFirstRun(capturedScreen(narrow))!;
    expect(step.options[0].label).toBe("Yes, I agree to help improve Antigravity CLI by allowing Google and Google Privacy Policy. I …");
    expect(step.options).toHaveLength(3);
  });

  it("asks the trust step's own question, with the folder above it", () => {
    const screen = capturedScreen([
      "Accessing workspace:",
      "",
      "C:\\work\\a-project-with-a-long-name-that-wr",
      "aps",
      "",
      "Do you trust the contents of this project?",
      "",
      "Antigravity CLI requires permission to read,",
      "edit, and execute files here.",
      "",
      "> Yes, I trust this folder",
      "  No, exit",
      "",
      "  ↑/↓ navigate · enter confirm",
      "                        Gemini 4 Neon · high",
    ]);
    const step = readLiveQuestion(screen, screen, LABEL)!;
    expect(step.title).toBe("Do you trust the contents of this project?");
    expect(step.options.map((option) => option.label)).toEqual(["Yes, I trust this folder", "No, exit"]);
    expect(step.current).toBe(0);
    expect(step.body).toEqual([
      "Accessing workspace:", "C:\\work\\a-project-with-a-long-name-that-wr", "aps", "",
      "Antigravity CLI requires permission to read,", "edit, and execute files here.",
    ]);
  });

  it("ticks a multi-select box under the lower-case hint instead of sending the question", () => {
    const ask = (hint: string) => {
      const screen = capturedScreen([
        "Question", "─".repeat(80), "", "Question 2/2: Which checks should run?", "",
        "> 1. [ ] unit tests", "  2. [ ] type check", "  3. [ ] lint", "  4. Write-in...", "",
        hint,
        "esc to cancel                Gemini 4 Neon · high · ⚑ 1 needs you · alt+[ agents",
      ]);
      return readSelectPrompt(screen, LABEL)!;
    };
    const step = ask("  ↑/↓ navigate · ← back · space toggle · enter submit all · esc skip");
    expect(step.options[1].keys).toEqual([DOWN, " "]);
    expect(step.options[4]).toMatchObject({ label: "Submit All", keys: ["\r"] });
    // 44 columns cut the hint before the send is named.
    expect(ask("  ↑/↓ navigate · ← back · space toggle · ent").options[4].label).toBe("Submit");
  });
});

// Captured from the installed Linux 1.5.2 binary in a private home.
describe(`${BRAND.display} Mobile — Antigravity 1.5.2, captured`, () => {
  for (const width of [80, 42] as const) {
    it(`reads the model picker and both two-stop gauge positions at ${width} columns`, () => {
      const screen = capturedScreen(captured152[`model@${width}x24`]);
      expect(readAntigravityPicker(screen)?.options).toHaveLength(5);
      const before = readAntigravityEffort(screen);
      expect(before?.stops.map((stop) => stop.label)).toEqual(["low", "high"]);
      const after = readAntigravityEffort(capturedScreen(captured152[`gauge-right@${width}x24`]));
      expect(after?.current).toBe(1);
      expect(sessionStatus(capturedScreen(captured152[`idle@${width}x24`]), LABEL)?.model).toBe("Gemini 3.1 Pro");
    });
  }
  it("reads the three-stop gauge after startup model and effort flags", () => {
    const screen = capturedScreen(captured152["three-stop@80x24"]);
    expect(readAntigravityEffort(screen)?.stops.map((stop) => stop.label)).toEqual(["low", "medium", "high"]);
    expect(readAntigravityEffort(screen)?.current).toBe(1);
  });
});

// Captured from the installed Linux 1.5.9 binary in a private home: a turn
// held by the stub (`STUB:SLOW`), two prompts typed meanwhile, then `/model`.
// With prompts queued the footer's left column reads `Press up to edit queued
// messages`; a 56-column pane leaves two spaces before the model, a 44-column
// one drops the model altogether.
describe(`${BRAND.display} Mobile — Antigravity 1.5.9, queued prompts`, () => {
  const model = { model: "Gemini 3.1 Pro", effort: "low" };
  it("reads the footer beside the queued-messages hint at 80 columns", () => {
    expect(sessionStatus(capturedScreen(captured159["queued@80"]), LABEL)).toEqual(model);
    expect(sessionStatus(capturedScreen(captured159["queued_model@80"]), LABEL)).toEqual(model);
  });

  it("reads it across the two-space gap a 56-column pane leaves, not as the token 'Gemini'", () => {
    expect(sessionStatus(capturedScreen(captured159["queued@56"]), LABEL)).toEqual(model);
    const open = capturedScreen(captured159["queued_model@56"]);
    expect(sessionStatus(open, LABEL)).toEqual(model);
    // The dialog is still found, and the frame still starts at the box above it.
    expect(readAntigravityPicker(open)?.options).toHaveLength(7);
    expect(inputFrameStart(open, LABEL)).toBe(readAntigravityPicker(open)!.frameStart);
  });

  it("names no model when a 44-column pane draws only the hint", () => {
    expect(sessionStatus(capturedScreen(captured159["queued@44"]), LABEL)).toEqual({ modeHidden: true });
    const open = capturedScreen(captured159["queued_model@44"]);
    expect(sessionStatus(open, LABEL)).toEqual({ modeHidden: true });
    expect(inputFrameStart(open, LABEL)).toBe(readAntigravityPicker(open)!.frameStart);
  });

  it("takes a hint for a footer only when it is a known one", () => {
    expect(antigravityFooter("  Press up to edit queued messages  Gemini 3.1 Pro · low")).toEqual(model);
    expect(antigravityFooter("esc to cancel  Claude Sonnet 4.6 (Thinking)")).toEqual({ model: "Claude Sonnet 4.6 (Thinking)" });
    expect(antigravityFooter("  Press up to edit queued messages")).toBeNull();
    expect(isAntigravityHintRow("  Press up to edit queued messages")).toBe(true);
    expect(isAntigravityHintRow("  Press up to edit queued messages  Gemini 3.1 Pro · low")).toBe(false);
    expect(isAntigravityHintRow("Keyboard: ↑/↓ Navigate  ←/→ Effort")).toBe(false);
    // Some other row with a two-space gap is still no footer.
    expect(antigravityFooter("Gemini API key  Gemini 3.1 Pro (Low)")).toBeNull();
  });

  it("takes the slider's note for the stop it is on for no footer", () => {
    // What the phone's chip once read: the note is indented like a footer
    // with no left column, and it is only letters and spaces.
    expect(antigravityFooter("            Deeper reasoning for complex problems")).toBeNull();
    expect(antigravityFooter("            Balanced speed and reasoning quality for most tasks")).toBeNull();
    expect(antigravityFooter("            Faster responses, lighter reasoning — great for simpler tasks")).toBeNull();
    const open = capturedScreen([
      ">",
      "Switch Model",
      "",
      "  Search:",
      "",
      "  Gemini 3.8 Flash             (current)",
      "> Gemini 4 Carbon",
      "",
      "  Effort  ◂        ●━━━━━━━━━━━━━━◉──────────────○        ▸",
      "                  low          medium          high",
      "            Deeper reasoning for complex problems",
    ]);
    expect(sessionStatus(open, LABEL)?.model).toBeUndefined();
    // Names the footer does print still read: digits, acronyms, a parenthetical.
    for (const name of ["Gemini 4 Carbon", "GPT-OSS 120B (Medium)", "Claude Opus 4.6 (Thinking)"]) {
      expect(antigravityFooter(`? for shortcuts                       ${name} · high`)?.model).toBe(name);
    }
  });
});

// Captured from 1.6.0 (Linux, a private home, the stub forcing a `run_command`
// that waits on its approval) at 100, 60 and 44 columns. While a conversation
// waits on the user the footer gains `⚑ 1 needs you · alt+[ agents` (the Agent
// View's counter and key): after the model where it fits, in the model's place
// where it does not. 1.5.32 drew `esc to cancel` and the model alone.
describe(`${BRAND.display} Mobile — Antigravity 1.6.0, a waiting approval`, () => {
  const wide = [
    "Requesting permission for:",
    "   echo approved > approved.out",
    "Run this command?",
    "> 1. Yes, run command",
    "  2. Yes, and always allow in this conversation for commands that start with 'echo approved >",
    "approved.out'",
    "  3. Yes, and always allow for commands that start with 'echo approved > approved.out' (Persist to",
    "settings.json)",
    "  4. No, cancel",
    "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
    "esc to cancel                                    Gemini 3.1 Pro · low · ⚑ 1 needs you · alt+[ agents",
  ];
  const sixty = [...wide.slice(0, -1), "esc to cancel            ⚑ 1 needs you · alt+[ agents"];
  const narrow = [...wide.slice(0, -1), "esc to cancel   ⚑ 1 needs you · alt+[ agents"];

  it("still reads the model past the counter, and the question beside it", () => {
    const screen = capturedScreen(wide);
    expect(sessionStatus(screen, LABEL)).toEqual({ model: "Gemini 3.1 Pro", effort: "low" });
    expect(readLiveQuestion(screen, screen, LABEL)?.options[0]?.label).toBe("Yes, run command");
  });

  it("names no model, and not 'Gemini', where the pane keeps only the hint and the counter", () => {
    expect(sessionStatus(capturedScreen(sixty), LABEL)).toEqual({ modeHidden: true });
    expect(sessionStatus(capturedScreen(narrow), LABEL)).toEqual({ modeHidden: true });
    expect(isAntigravityHintRow("esc to cancel   ⚑ 1 needs you · alt+[ agents")).toBe(true);
    expect(antigravityFooter("esc to cancel   ⚑ 1 needs you · alt+[ agents")).toBeNull();
  });

  it("cuts the Agent View key hint and counter off any footer, and only those", () => {
    const row = "? for shortcuts                       Gemini 4 Carbon · high · ⚑ 2 needs you · alt+[ agents";
    expect(antigravityFooter(row)).toEqual({ model: "Gemini 4 Carbon", effort: "high" });
    expect(antigravityFooter("? for shortcuts            Gemini 4 Carbon · high · alt+[ agents")).toEqual({ model: "Gemini 4 Carbon", effort: "high" });
    // A fourth column that is neither is still no footer.
    expect(antigravityFooter("? for shortcuts            Gemini 4 Carbon · high · extra · more")).toBeNull();
  });
});

// Captured from 1.6.0 and 1.6.1 (Linux, the stub's `invoke_subagent` held 40 s
// by `STUB:SLOW`) at 100 and 60 columns. While a subagent runs the footer gains
// a count after the model: 1.6.0 `1 subagent(s)`, 1.6.1 `1 subagent · /agents`
// (under about 50 columns it draws the model alone). The count made the
// footer a fourth column, so the model chip went blank for the subagent's
// length. 1.6.0's own run printed the same row shape, so this was an old gap.
describe(`${BRAND.display} Mobile — Antigravity 1.6.0 and 1.6.1, a subagent running`, () => {
  const model = { model: "Gemini 3.1 Pro", effort: "low" };
  const rows = [
    "? for shortcuts                                          Gemini 3.1 Pro · low · 1 subagent · /agents",
    "? for shortcuts  Gemini 3.1 Pro · low · 1 subagent · /agents",
    "? for shortcuts                                                 Gemini 3.1 Pro · low · 1 subagent(s)",
    "? for shortcuts         Gemini 3.1 Pro · low",
  ];

  it("reads the model past the subagent count", () => {
    for (const row of rows) expect(antigravityFooter(row)).toEqual(model);
    expect(sessionStatus(capturedScreen(["  ● Agent(probe: Probe helper) · Gemini 3.1 Pro  Working · 15s", rows[0]]), LABEL)).toEqual(model);
  });

  it("cuts the count beside the Agent View's counter, either order, and a plural", () => {
    expect(antigravityFooter("? for shortcuts       Gemini 3.1 Pro · low · 2 subagents · /agents · ⚑ 1 needs you · alt+[ agents")).toEqual(model);
    expect(antigravityFooter("? for shortcuts       Gemini 3.1 Pro · low · ⚑ 1 needs you · alt+[ agents · 2 subagents · /agents")).toEqual(model);
  });

  it("names no model where the pane keeps only the hint and the count", () => {
    expect(isAntigravityHintRow("esc to cancel   1 subagent · /agents")).toBe(true);
    expect(antigravityFooter("esc to cancel   1 subagent · /agents")).toBeNull();
  });
});

// Transcribed from a user's screenshot of 1.5.16 (not a pty capture): Enter
// on a model the account's plan lacks leaves the dialog up, greys the row and
// prints why under the list, with no effort slider.
const UNAVAILABLE_1516 = [
  "  Antigravity CLI 1.5.16",
  "  Gemini 3.8 Flash (High)",
  "",
  ">",
  "Switch Model",
  "",
  "  Search:",
  "",
  "  Gemini 3.8 Flash             (current)",
  "  Claude Sonnet 4.6 (Thinking)",
  "  Claude Opus 4.6 (Thinking)",
  "  GPT-OSS 120B (Medium)",
  "> Gemini 4 Carbon",
  "  Gemini 4 Argon",
  "  Gemini 4 Hydrogen",
  "  Gemini 4 Neon",
  "",
  "  Unavailable · Gemini 4 Carbon is currently available to Ultra and paid Pro plan subscribers.",
  "",
  "Keyboard: ↑/↓ Navigate  esc Go Back",
  "                                              auto · Gemini 3.8 Flash · high",
];

describe(`${BRAND.display} Mobile — Antigravity 1.5.16, a model outside the plan`, () => {
  it("marks the highlighted row unavailable with the dialog's own reason", () => {
    const picker = readAntigravityPicker(lines(...UNAVAILABLE_1516));
    expect(picker?.options).toHaveLength(8);
    const row = picker?.options[picker.current];
    expect(row?.label).toBe("Gemini 4 Carbon");
    expect(row?.unavailable).toBe(true);
    expect(row?.description).toMatch(/^Unavailable · Gemini 4 Carbon is currently available/u);
    expect(picker?.options.filter((option) => option.unavailable)).toHaveLength(1);
    expect(readAntigravityEffort(lines(...UNAVAILABLE_1516))).toBeNull();
  });

  it("leaves a note naming another model off the highlighted row", () => {
    const moved = UNAVAILABLE_1516.map((text) => (text === "> Gemini 4 Carbon" ? "  Gemini 4 Carbon" : text === "  Gemini 4 Argon" ? "> Gemini 4 Argon" : text));
    const picker = readAntigravityPicker(lines(...moved));
    expect(picker?.options[picker.current]?.label).toBe("Gemini 4 Argon");
    expect(picker?.options.some((option) => option.unavailable)).toBe(false);
  });

  it("finds the dialog's heading, rows or no rows", () => {
    expect(antigravityDialogStart(lines(...UNAVAILABLE_1516))).toBe(4);
    expect(antigravityDialogStart(lines(">", "Switch Model", "", "  Search:"))).toBe(1);
    expect(antigravityDialogStart(lines(...IDLE))).toBe(-1);
  });
});

// Transcribed from a user's screenshot of 1.6.0 on the free Starter Quota: the
// models outside the plan are drawn dim, highlighted or not (the shade of the
// `(current)` note), and the note under the list names no model.
describe(`${BRAND.display} Mobile — Antigravity 1.6.0, models of a paid plan`, () => {
  const NOTE = "  Paid plan · Available on paid plans. Not included with your current plan.";
  const row = (marker: string, label: string, dim: boolean, note = "") => ({
    text: `${marker}${label}${note}`,
    spans: [{ text: marker }, { text: label, ...(dim ? { className: "d" } : {}) }, ...(note ? [{ text: note, className: "d" }] : [])],
  });
  const dialog = (marked: number, notes: string[], greyed = true) => [
    ...lines(">", "Switch Model", "", "  Search:", ""),
    ...["Gemini 4 Hydrogen", "Gemini 4 Carbon", "Gemini 4 Neon", "Claude Opus 5.5", "Claude Sonnet 5.5"]
      .map((label, at) => row(at === marked ? "> " : "  ", label, greyed && at > 0, at === 0 ? " (current)" : "")),
    ...lines("", ...notes, "", "Keyboard: ↑/↓ Navigate  esc Go Back", "", "                              Gemini 4 Hydrogen · high"),
  ];
  const unavailable = (picker: ReturnType<typeof readAntigravityPicker>) => picker?.options.filter((option) => option.unavailable).map((option) => option.label);

  it("marks every greyed model, and gives the highlighted one the dialog's reason", () => {
    const picker = readAntigravityPicker(dialog(4, [NOTE]));
    expect(unavailable(picker)).toEqual(["Gemini 4 Carbon", "Gemini 4 Neon", "Claude Opus 5.5", "Claude Sonnet 5.5"]);
    expect(picker?.options[4].description).toBe(NOTE.trim());
    expect(picker?.options[1].description).toBeUndefined();
  });

  it("marks them with the highlight on the model the plan has, whose dim note is not its label", () => {
    const picker = readAntigravityPicker(dialog(0, []));
    expect(picker?.options[0]).toMatchObject({ label: "Gemini 4 Hydrogen", description: "(current)" });
    expect(unavailable(picker)).toHaveLength(4);
    expect(unavailable(picker)).not.toContain("Gemini 4 Hydrogen");
  });

  it("goes by the note alone where the screen carries no styles, wrapped or not", () => {
    const wrapped = ["  Paid plan · Available on paid plans. Not", "  included with your current plan."];
    for (const notes of [[NOTE], wrapped]) {
      const picker = readAntigravityPicker(dialog(4, notes, false));
      expect(unavailable(picker)).toEqual(["Claude Sonnet 5.5"]);
      expect(picker?.options[4].description).toBe(NOTE.trim());
    }
  });

  it("marks nothing on a screen dimmed whole", () => {
    const dimmed = dialog(0, []).map((line) => ({ text: line.text, spans: [{ text: line.text, className: "d" }] }));
    expect(unavailable(readAntigravityPicker(dimmed))).toEqual([]);
  });

  it("keeps the mark on the remembered rows", () => {
    const picker = readAntigravityPicker(dialog(0, []))!;
    const kept = modelRowsStep(modelRowsOf(picker))!;
    expect(kept.options.map((option) => !!option.unavailable)).toEqual([false, true, true, true, true]);
    expect(sameModelRows(kept, picker)).toBe(true);
    expect(sameModelRows(kept, readAntigravityPicker(dialog(0, [], false))!)).toBe(false);
  });
});

// Captured from 1.5.29 (2026-12-11) with `usageIndicators: ["context", "quota",
// "reset"]` in settings.json, a turn done and `/model` open at 100 columns: the
// rule under the input box carries `ctx 19k/1M`, between the box and the
// dialog. The setting is off by default and 1.5.27 does not know it.
describe(`${BRAND.display} Mobile — Antigravity 1.5.28, the context indicator in the box's rule`, () => {
  const RULE100 = "─".repeat(100);
  const rows = (divider: string) => [
    "> hello",
    "",
    "  stub answer done",
    "",
    RULE100,
    ">",
    divider,
    "Switch Model",
    "",
    "  Search:  ",
    "          ────────────────────",
    "",
    "  Gemini 4 Neon",
    "  Gemini 4 Carbon",
    "> Gemini 3.1 Pro    (current · 512K)",
    "",
    "  Effort  ◂            ◉──────────────────────○            ▸",
    "                      low                   high          ",
    "Keyboard: ↑/↓ Navigate  ←/→ Effort  enter Select  esc Go Back",
    "",
    "                                                                                Gemini 3.1 Pro · low",
  ];
  const open = capturedScreen(rows(`${"─".repeat(86)} ctx 19k/1M ──`));
  const plain = capturedScreen(rows(RULE100));

  it("starts the dialog's frame at the input box, not at the divider's label", () => {
    const picker = readAntigravityPicker(open);
    expect(picker?.options).toHaveLength(3);
    expect(open[picker!.frameStart].text).toBe(">");
    // The cut is where the same screen without the label cuts it.
    expect(open[inputFrameStart(open, LABEL)]).toMatchObject({ text: "" });
    expect(inputFrameStart(open, LABEL)).toBe(inputFrameStart(plain, LABEL));
    expect(picker!.frameStart).toBe(readAntigravityPicker(plain)!.frameStart);
  });

  // 1.5.30 rounds the label to a percentage (its changelog's `ctx 42%`; the row is not captured).
  it("reads 1.5.30's percentage label as the same divider", () => {
    const percent = capturedScreen(rows(`${"─".repeat(90)} ctx 42% ──`));
    expect(readAntigravityPicker(percent)?.options).toHaveLength(3);
    expect(readAntigravityPicker(percent)!.frameStart).toBe(readAntigravityPicker(plain)!.frameStart);
    expect(inputFrameStart(percent, LABEL)).toBe(inputFrameStart(plain, LABEL));
  });

  it("still reads the footer's model and effort", () => {
    expect(sessionStatus(open, LABEL)).toEqual({ model: "Gemini 3.1 Pro", effort: "low" });
  });
});

// Captured from 1.6.1 and 1.6.2 (Linux, the stub's `ask_question`,
// `scripts/verify-cli/antigravity/ask.py`). agy wraps a long row at the pane's
// edge onto column 0, with no hanging indent, on both; 1.6.2 also scrolls a
// list taller than the pane under `↑ N more` / `↓ N more` rows. Read as
// ordinary text, the wrap ended the run and the chat showed no question.
describe(`${BRAND.display} Mobile — Antigravity 1.6.1 and 1.6.2, rows wrapped to the pane's edge`, () => {
  const labels = (rows: string[], columns: number) => {
    const screen = capturedScreen(rows);
    const prompt = readLiveQuestion(screen, screen, LABEL, columns);
    return { rows: prompt?.options.map((o) => `${o.number} ${o.label}`), current: prompt?.current, hidden: prompt?.hidden };
  };
  const choice = (n: number) => `${n} Choice ${n}: keep the reader as it is and add one more fallback row for width ${n * 10}`;
  const two = (n: number, mark = " ") => [`${mark} ${n}. Choice ${n}: keep the reader as it is and`, `add one more fallback row for width ${n * 10}`];

  it("reads the choices of a question whole", () => {
    const rows = [1, 2, 3].flatMap((n) => [
      `${n === 2 ? ">" : " "} ${n}. Choice ${n}: keep the reader as it is and add one more fallback row for width`,
      `${n * 10}`,
    ]);
    expect(labels(["Question 1/2: Which way?", "", ...rows, "  4. Write-in...", "", "  ↑/↓ Navigate · → Next · enter Select · esc Skip"], 80))
      .toEqual({ rows: [choice(1), choice(2), choice(3), "4 Write-in..."], current: 1, hidden: undefined });
  });

  it("reads the top of 1.6.2's scrolled list, and the rows under it as hidden", () => {
    expect(labels(["reader go when the pane is narrow?", "", ...two(1, ">"), ...two(2), ...two(3), ...two(4), "  ↓ 5 more", "", "  ↑/↓ Navigate · → Next · enter Select · esc"], 44))
      .toEqual({ rows: [1, 2, 3, 4].map(choice), current: 0, hidden: 5 });
  });

  it("reads a slice from the middle of it", () => {
    expect(labels(["reader go when the pane is narrow?", "", "  ↑ 4 more", ...two(5), ...two(6), ...two(7, ">"), "  ↓ 2 more", "", "  ↑/↓ Navigate · → Next · enter Select · esc"], 44))
      .toEqual({ rows: [5, 6, 7].map(choice), current: 2, hidden: 6 });
  });

  it("keeps the rows of an approval under one that wraps", () => {
    const screen = [
      "Run this command?",
      "> 1. Yes, run command",
      "  2. Yes, and always allow in this conversation for commands that start with 'echo approved >",
      "approved.out'",
      "  3. No, cancel",
      "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
    ];
    expect(labels(screen, 100).rows).toEqual([
      "1 Yes, run command",
      "2 Yes, and always allow in this conversation for commands that start with 'echo approved > approved.out'",
      "3 No, cancel",
    ]);
  });
});

// Captured from 1.6.2 at 44 and 42 columns (`main.py`, `queued.py`): the
// four-stop slider runs off the pane, its last label cut and, a column or two
// narrower, its stop too.
describe(`${BRAND.display} Mobile — Antigravity 1.6.2, a four-stop slider cut by the pane`, () => {
  const read = (slider: string, labels: string) => readAntigravityEffort(capturedScreen([slider, labels, "Keyboard: ↑/↓ Navigate  ←/→ Effort", "  enter Select  esc Go Back"]));
  const all = { stops: [{ label: "low" }, { label: "medium" }, { label: "high" }, { label: "xhigh" }], current: 2 };

  it("completes the cut last label", () => {
    expect(read("  Effort  ◂     ●━━━━━━━━●━━━━━━━━◉────────○", "               low    medium    high     xhi")).toEqual(all);
  });

  it("keeps the slider when the last stop is off the pane", () => {
    expect(read("  Effort  ◂     ●━━━━━━━━●━━━━━━━━◉───────", "               low    medium    high     x")).toEqual(all);
  });

  it("still reads nothing where the labels do not fit the stops otherwise", () => {
    expect(read("  Effort  ◂     ●━━━━━━━━●━━━━━━━━◉───────", "               low    medium    high     more")).toBeNull();
  });
});

// Captured from 1.6.2 (Linux, `ask_question` with `is_multi_select`); 1.6.1
// draws the same rows and hints. Space ticks, Enter on a box sends the
// question, Enter on `Write-in...` opens `Your answer:`.
describe(`${BRAND.display} Mobile — Antigravity 1.6.2, its question's keys`, () => {
  const UP = "\u001b[A";
  const DOWN = "\u001b[B";
  const multi = (mark: number, hint: string) => capturedScreen([
    "Question 1/2: Which checks?",
    ...["[x] unit tests", "[ ] type check", "[ ] lint", "Write-in..."].map((label, at) => `${at === mark ? ">" : " "} ${at + 1}. ${label}`),
    "",
    `  ↑/↓ Navigate · → Next · space Toggle · enter ${hint} · esc Skip`,
  ]);
  const read = (screen: ReadableLine[]) => readLiveQuestion(screen, screen, LABEL, 80)!;

  it("ticks a box with Space and sends on a row of its own", () => {
    const prompt = read(multi(0, "Submit"));
    expect(prompt.options.map((o) => o.label)).toEqual(["[x] unit tests", "[ ] type check", "[ ] lint", "Write-in...", "Submit"]);
    expect(answerRowKeys(prompt, prompt.options[2])).toEqual([DOWN, DOWN, " "]);
    expect(answerRowKeys(prompt, prompt.options[4])).toEqual(["\r"]);
  });

  it("walks off Write-in... before it sends", () => {
    const prompt = read(multi(3, "Write-in"));
    expect(answerRowKeys(prompt, prompt.options[4])).toEqual([UP, UP, UP, "\r"]);
  });

  it("reads the hint a 44-column pane cuts short", () => {
    const screen = capturedScreen(["> 1. [ ] unit tests", "  2. [ ] type check", "  3. Write-in...", "", "  ↑/↓ Navigate · ← Back · space Toggle · ent"]);
    const prompt = read(screen);
    expect(prompt.options.map((o) => o.label)).toEqual(["[ ] unit tests", "[ ] type check", "Write-in...", "Submit"]);
    expect(answerRowKeys(prompt, prompt.options[0])).toEqual([" "]);
  });

  it("opens the write-in field before it types the words", () => {
    const screen = capturedScreen(["Question 1/1: Ship it?", "> 1. yes", "  2. no", "  3. Write-in...", "  ↑/↓ Navigate · enter Select · esc Skip"]);
    const prompt = read(screen);
    expect(freeTextRow(prompt.options[2])).toBe(true);
    expect(freeTextWrites(prompt.current, prompt.options[2], "later")).toEqual([DOWN, DOWN, "\r", "later", "\r"]);
    expect(answerRowKeys(prompt, prompt.options[1])).toEqual([DOWN, "\r"]);
  });
});
