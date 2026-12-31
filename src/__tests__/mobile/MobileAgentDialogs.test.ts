import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copilotPickerPrompt, COPILOT_WALK, readCopilotPickerPage, type CopilotPickerPage } from "../../../mobile-web/src/terminal/copilotPicker";
import { readCursorPicker } from "../../../mobile-web/src/terminal/cursorAgent";
import { dialogUnread, dialogWaiting, readLiveQuestion } from "../../../mobile-web/src/terminal/liveDialog";
import { museFooter } from "../../../mobile-web/src/terminal/muse";
import { MUSE_WALK, readMusePickerPage } from "../../../mobile-web/src/terminal/museDialogs";
import { OpenCodePickerWalk, readOpenCodePickerPage, type OpenCodePickerPage, type PickerWalkShape } from "../../../mobile-web/src/terminal/openCodeMini";
import type { ReadableLine, ReadableSpan } from "../../../mobile-web/src/terminal/readableScreen";
import { answerRowKeys, mergeSelectRows, readSelectPrompt, revealSelectRow, type SelectPrompt } from "../../../mobile-web/src/terminal/selectPrompt";
import { BRAND } from "../../lib/brand";

/** Rows as `readableScreen` hands them over; `*…*` is what the CLI drew on a
 * background of its own. Every screen here is a frame of the real binary. */
const screen = (...texts: string[]): ReadableLine[] => texts.map((text, index) => {
  const [before, lit, after] = text.split("*");
  const spans: ReadableSpan[] = lit === undefined ? [{ text }] : [{ text: before }, { text: lit, background: "#7aa9f7" }, { text: after ?? "" }];
  return { key: `r${index}`, text: spans.map((span) => span.text).join("").trimEnd(), spans };
});
const rows = (prompt: SelectPrompt | null) => prompt?.options.map((option) => option.label);
const DOWN = "\u001b[B";
const UP = "\u001b[A";
const RIGHT = "\u001b[C";
const LEFT = "\u001b[D";

/** Walks a list of `count` rows as the CLI scrolls it, and lists what it saw. */
function walked<P extends OpenCodePickerPage>(
  shape: PickerWalkShape<P> | undefined, frame: (cursor: number) => P | null, count: number, from: number, wraps: boolean,
): { prompt: SelectPrompt | null; cursor: number; keys: number } {
  let cursor = from;
  let keys = 0;
  const walk = new OpenCodePickerWalk<P>((sent) => {
    for (const key of sent) {
      keys += 1;
      const next = cursor + (key === DOWN ? 1 : -1);
      cursor = wraps ? (next + count) % count : Math.min(count - 1, Math.max(0, next));
    }
  }, undefined, shape);
  walk.read(frame(cursor));
  for (let turn = 0; turn < 400 && walk.walking(); turn += 1) {
    vi.advanceTimersByTime(100);
    walk.read(frame(cursor));
  }
  return { prompt: walk.prompt(), cursor, keys };
}

describe(`${BRAND.display} Mobile — the CLIs' own dialogs`, () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  describe("Codex 0.180.0's model window", () => {
    const TOP = screen(
      "  Select Model and Effort", "", "",
      "› 1. GPT-6.3 Astra (current)", "  2. GPT-6.2 Sol", "  3. GPT-6.2 Astra", "  4. GPT-6.1 Terra",
      "  5. GPT-6.1 Sol", "  6. GPT-6 Astra", "  7. GPT-6 Sol", "  8. GPT-6 Luna", "↓", "  enter select · esc back",
    );
    const SCROLLED = screen(
      "  Select Model and Effort", "", "↑",
      "  5. GPT-6.1 Sol              Previous generation model", "                              for coding and everyday",
      "  6. GPT-6 Astra", "  7. GPT-6 Sol", "  8. GPT-6 Luna", "  9. GPT-5.6 Sol",
      "      GPT-5.6 Terra", "      GPT-5.6 Luna", "›     GPT-5.5 (current)", "", "  enter select · esc back",
    );

    it("walks on under the ↓, and counts the rows that print no number", () => {
      const top = readSelectPrompt(TOP, "Codex")!;
      expect(top.title).toBe("Select Model and Effort");
      expect(revealSelectRow(mergeSelectRows(null, top), top)).toBe(9);
      const end = readSelectPrompt(SCROLLED, "Codex")!;
      expect(end.options.map((option) => option.number)).toEqual([5, 6, 7, 8, 9, 10, 11, 12]);
      expect(end.options[end.current].label).toBe("GPT-5.5 (current)");
      expect(end.options[0].description).toBe("Previous generation model for coding and everyday");
      const step = mergeSelectRows(mergeSelectRows(null, top), end, true);
      expect(step.options).toHaveLength(12);
      expect(revealSelectRow(step, end)).toBeUndefined();
    });

    it("reads the sign-in menu whose notes wrap to the margin", () => {
      const prompt = readSelectPrompt(screen(
        "  Sign in another way", "",
        "> 1. Use an OpenAI API key", "     Pay for what you use", "",
        "  2. Use Google Cloud Vertex AI", "     Connect using your Google Cloud", "credentials", "",
        "  3. Use a custom provider or gateway", "     Choose a saved configuration or create", "a new one", "",
        "  Press enter to continue",
      ), "Codex", 44);
      expect(rows(prompt)?.map((label) => label.slice(0, 30))).toEqual([
        "Use an OpenAI API key", "Use Google Cloud Vertex AI", "Use a custom provider or gatew",
      ].map((label) => expect.stringContaining(label)));
      expect(prompt?.current).toBe(0);
    });
  });

  it("reads Claude's picker on a pane with room for one row", () => {
    const prompt = readSelectPrompt(screen(
      "  Select model", "  Your pick is the default for new", "  sessions. For other models, use --model.",
      "    ↑ 2 more", "  ❯ 3. Fable                Fable 5.2", "    ↓ 2 more", "", "  save · esc to cancel",
    ), "Claude")!;
    expect(prompt.options).toMatchObject([{ number: 3, label: "Fable" }]);
    expect(prompt.hidden).toBe(4);
    // One numbered row with nothing hidden is a sentence, not a list.
    expect(readSelectPrompt(screen("❯ 3. Fable"), "Claude")).toBeNull();
  });

  describe("Cursor 2026.12.29", () => {
    const list = (...names: string[]) => screen(" Available models             Max mode: OFF", " Filter:", ...names, " 1-3 of 14", " Type to filter • Enter to select • Tab to");

    it("keeps a model name that wraps, or runs into its note, on one row", () => {
      const wrapped = readCursorPicker(list(
        " →  Auto", "    GPT-6.1 Codex Extra Long  300K Extra High No", "    Name                      Thinking", "    GPT-6.1                  300K Medium No Thinking",
      ))!;
      expect(rows(wrapped)).toEqual(["Auto", "GPT-6.1 Codex Extra Long Name", "GPT-6.1"]);
      expect(wrapped.options[1].description).toBe("300K Extra High No Thinking");
      const glued = readCursorPicker(list(" →  Auto", "    GPT-6.1 Codex Extra Long Name 300K Extra High", "    GPT-6.1                  300K Medium"))!;
      expect(rows(glued)).toEqual(["Auto", "GPT-6.1 Codex Extra Long Name", "GPT-6.1"]);
    });

    it("shows the login page as a card, and heads the server approval by its own title", () => {
      const login = screen("         Cursor Agent", "         v2026.12.29-c9d2c23", "", "         Press any key to log in...");
      expect(readLiveQuestion(login, login, "Cursor")).toMatchObject({ options: [{ label: "Log in", keys: ["\r"] }] });
      expect(dialogWaiting(login, "Cursor")).toBe(true);
      const servers = screen(
        "⚠ MCP Server Approval Required", "", "The following MCP servers need to", "be approved:", "", "  • probe-local (command: node)", "",
        "▶ [a] Approve all servers", "  [c] Continue without approval", "  [q] Quit", "", "Use arrow keys to navigate, Enter", "to select, or press the key shown",
      );
      expect(readLiveQuestion(servers, servers, "Cursor")?.title).toBe("MCP Server Approval Required");
    });
  });

  describe("Copilot 1.0.129", () => {
    const FOOTER = [" ↑/↓ to navigate · ←/→ reasoning effort ·", " shift+tab group: recommended · ctrl+r", " rescan providers · ctrl+x → a add · ctrl+x", " → m manage · enter to select · esc to", " cancel"];

    it("finds the picker under hints that wrap inside their last words", () => {
      const page = readCopilotPickerPage(screen(
        "                                  Cost  …", "   Other models", "   Claude Sonnet 5                1x     Medium     …", " ❯ GPT-5.6 Luna                   1x     ← Medium → …",
        "", " ❯  Search models…", ...FOOTER,
      ))!;
      expect(page.rows.map((row) => row.tag)).toEqual(["Other models · 1x · Medium", "Other models · 1x · Medium"]);
      expect(copilotPickerPrompt(page).current).toBe(1);
    });

    it("lists every row of a window that keeps its highlight centred", () => {
      for (const height of [3, 14]) {
        const frame = (cursor: number): CopilotPickerPage => {
          const top = Math.min(40 - height, Math.max(0, cursor - Math.floor(height / 2)));
          return { title: "", start: 0, cursor: cursor - top, rows: Array.from({ length: height }, (_, at) => ({ text: `m${top + at}`, heading: false, marked: false })) };
        };
        const { prompt } = walked(COPILOT_WALK, frame, 40, 12, true);
        expect(rows(prompt)).toEqual(Array.from({ length: 40 }, (_, at) => `m${at}`));
      }
    });
  });

  describe("OpenCode 2.7.0", () => {
    const mini = (total: number, ...models: string[]) => screen(`  Select model ${total}${" ".repeat(26)}esc`, "", "  Search", "", ...models);

    it("marks mini's current model, and takes no placeholder for one", () => {
      const page = readOpenCodePickerPage(mini(2, "  Big Pickle                          Free", "  stub                             current"))!;
      expect(page.rows).toMatchObject([{ text: "Big Pickle", tag: "Free", marked: false }, { text: "stub", marked: true }]);
      expect(page.rows[1].tag).toBeUndefined();
      for (const text of ["Models loading", "No results found"]) expect(readOpenCodePickerPage(mini(0, `  ${text}`))).toBeNull();
    });

    it("walks back up a list that does not wrap", () => {
      const frame = (cursor: number): OpenCodePickerPage => {
        const top = Math.min(30 - 9, Math.max(0, cursor - 4));
        return { title: "Select model", total: 30, start: 0, rows: Array.from({ length: 9 }, (_, at) => ({ text: `m${top + at}`, heading: false, marked: false })) };
      };
      expect(rows(walked(undefined, frame, 30, 17, false).prompt)).toEqual(Array.from({ length: 30 }, (_, at) => `m${at}`));
    });

    it("reads a permission with two answers", () => {
      const asked = screen("△ Permission required", "  ⚙ Call tool question", "", "Tool: question", "", "* Allow once *  Reject        pgup/pgdn scroll");
      const prompt = readLiveQuestion(asked, asked, "OpenCode")!;
      expect(rows(prompt)).toEqual(["Allow once", "Reject"]);
      expect(prompt.options[0].keys).toEqual(["\r"]);
      expect(prompt.options[1].keys?.slice(0, 2)).toEqual([RIGHT, "\r"]);
    });
  });

  describe("Mistral Vibe 3.2.7", () => {
    const MODEL = screen(
      "Mistral Vibe v3.2.7", "", "Select Model", " /  Search models", "   Default  (currently Mistral Large 4)", " › stub", " *  stub-two*", "   Mistral Large 4",
      "↑↓/jk navigate  Enter save", "s session only  / search  Esc cancel", "~/work   ctx  * * 0%",
    );

    it("reads its lists by the highlight's colour, not by the value in use", () => {
      const prompt = readSelectPrompt(MODEL, "Mistral")!;
      expect(prompt.title).toBe("Select Model");
      expect(prompt.options.map((option) => [option.label, option.description])).toEqual([
        ["Default", "(currently Mistral Large 4)"], ["stub", "(current)"], ["stub-two", undefined], ["Mistral Large 4", undefined],
      ]);
      expect(prompt.current).toBe(2);
      expect(answerRowKeys(prompt, prompt.options[0])).toEqual([UP, UP, "\r"]);
      expect(rows(readSelectPrompt(screen("Select Thinking Level", " *› Off*", "   Low", "   Max", "↑↓/jk navigate  Enter save"), "Mistral"))).toEqual(["Off", "Low", "Max"]);
      // No highlight on the frame: caught mid-repaint.
      expect(readSelectPrompt(MODEL.map((line) => ({ ...line, spans: [] })), "Mistral")).toBeNull();
    });

    it("answers the folder trust and the update with ←/→", () => {
      const trust = screen("  Malicious configs can modify AI", "         Trust this folder?", "    ~/work", "     1. Trust folder   * 2. Don't trust *", "       ↑↓/jk scroll  ←→ navigate", "              Enter select");
      const prompt = readLiveQuestion(trust, trust, "Mistral")!;
      expect(prompt).toMatchObject({ title: "Trust this folder?", current: 1 });
      expect(prompt.options.map((option) => [option.label, option.keys])).toEqual([["Trust folder", [LEFT, "\r"]], ["Don't trust", ["\r"]]]);
      const update = screen("     A new Vibe release is available", "              3.2.7 → 9.9.9", "    * Update now *     Continue with c", "        ←→ navigate  Enter select");
      expect(readLiveQuestion(update, update, "Mistral")!.options[1]).toMatchObject({ label: "Continue with current version", keys: [RIGHT, "\r"] });
    });

    it("reads the first run, and says its key field cannot be read", () => {
      const welcome = screen("Welcome to Mistral Vibe - Let's get you st", "", "               Enter continue");
      expect(rows(readLiveQuestion(welcome, welcome, "Mistral"))).toEqual(["Continue"]);
      const boxed = screen("            │   Welcome to Mistral Vibe - Let's get you started!   │", "", "                                 Enter continue");
      expect(rows(readLiveQuestion(boxed, boxed, "Mistral"))).toEqual(["Continue"]);
      const theme = screen("        Select your preferred theme", "", "                tokyo-night", "↑↓/jk n│            auto            │  Enter", "                 ansi-light", "", "Preview", "  Heading");
      expect(readLiveQuestion(theme, theme, "Mistral")).toMatchObject({ current: 1, options: [{ label: "tokyo-night" }, { label: "auto" }, { label: "ansi-light" }] });
      const method = screen("  Choose your sign in method", "", "Recommended", "Launch browser", "Sign in to Mistral AI Studio and finish", "", "  or", "", "> │ Use an API key", "Already have a key? Paste it manually in", "", "  ↑↓/jk navigate  Enter select  Esc back");
      expect(readLiveQuestion(method, method, "Mistral")).toMatchObject({ current: 1, options: [{ label: "Launch browser" }, { label: "Use an API key" }] });
      const key = screen("  Get your Mistral API key", "", "Paste API key", "");
      expect(readLiveQuestion(key, key, "Mistral")).toBeNull();
      expect(dialogUnread(key, "Mistral")).toBe(true);
      for (const waiting of [welcome, theme, method, key, MODEL]) expect(dialogWaiting(waiting, "Mistral")).toBe(true);
      expect(dialogWaiting(screen("Mistral Vibe v3.2.7", "Type /help for more information", "accept edits", ">", "← sessions · ~/work"), "Mistral")).toBe(false);
    });
  });

  describe("Muse 1.5.5", () => {
    const FOOT = ["", "  ↑↓ move · enter confirm · esc go back"];

    it("reads the models and the reasoning levels it asks next", () => {
      const models = screen("❯", "  Choose model", "", "⟩ Muse Spark 1.3           Most capable model for compl…", "  Muse Spark 1.3 Thinking  Deeper reasoning", "  Muse Spark Mini", ...FOOT);
      expect(readSelectPrompt(models, "Meta Muse Code")).toMatchObject({ title: "Choose model", current: 0, options: [{ label: "Muse Spark 1.3" }, { label: "Muse Spark 1.3 Thinking", description: "Deeper reasoning" }, { label: "Muse Spark Mini" }] });
      const level = readSelectPrompt(screen("❯", "  Select Reasoning Level for Muse Spark 1.3", "  filter", "", "  low", "⟩ high", "  xhigh                 current", "", "  ↑↓ move · type to filter · enter confirm"), "Meta Muse Code")!;
      expect(level).toMatchObject({ title: "Select Reasoning Level for Muse Spark 1.3", current: 1 });
      expect(level.options[2]).toMatchObject({ label: "xhigh", description: "current" });
    });

    it("walks a full window both ways, and a short list not at all", () => {
      const frame = (count: number) => (cursor: number) => {
        const height = Math.min(6, count);
        const top = Math.min(count - height, Math.max(0, cursor - height + 1));
        return readMusePickerPage(screen("  Choose model", "", ...Array.from({ length: height }, (_, at) => `${top + at === cursor ? "⟩" : " "} m${top + at}`), ...FOOT));
      };
      for (const wraps of [true, false]) {
        const { prompt } = walked(MUSE_WALK, frame(17), 17, 9, wraps);
        expect(rows(prompt)).toEqual(Array.from({ length: 17 }, (_, at) => `m${at}`));
      }
      // Six rows fill the window with nothing hidden: once round, both ways.
      for (const wraps of [true, false]) expect(rows(walked(MUSE_WALK, frame(6), 6, 2, wraps).prompt)).toHaveLength(6);
      // Opened anywhere in a longer list, whichever way it scrolls.
      for (let from = 0; from < 13; from += 1) {
        for (const wraps of [true, false]) expect(rows(walked(MUSE_WALK, frame(13), 13, from, wraps).prompt)).toEqual(Array.from({ length: 13 }, (_, at) => `m${at}`));
      }
      const short = walked(MUSE_WALK, frame(4), 4, 0, false);
      expect(short.keys).toBe(0);
      expect(short.prompt?.hidden).toBeUndefined();
    });

    it("shows the pages before its input box as cards", () => {
      const sandbox = screen("If you continue, Windows may ask you to appr", "ove this change.", "", "> 1  Yes, set up the sandbox", "  2  No, exit", "", "Use Up/Down or 1/2, then Enter. Esc exits.");
      expect(readLiveQuestion(sandbox, sandbox, "Meta Muse Code")).toMatchObject({ title: "Set up the Windows sandbox", current: 0, context: 0, options: [{ label: "Yes, set up the sandbox" }, { label: "No, exit" }] });
      const trust = screen("Do you trust this workspace?", "Workspace:", "~/work", "contents.", "⟩ 1  Trust and continue", "  2  Quit", "", "Use Up/Down or 1/2, then Enter. Esc quits.");
      expect(readLiveQuestion(trust, trust, "Meta Muse Code")?.title).toBe("Do you trust this workspace?");
      const login = screen("  Muse Code 1.5.5", "", "  Log in with browser", "  Set an API key · Enter to choose", "", "  ↓↑ to select · Esc to quit");
      expect(readLiveQuestion(login, login, "Meta Muse Code")).toMatchObject({ current: 1, options: [{ label: "Log in with browser", keys: [UP, "\r"] }, { label: "Set an API key", keys: ["\r"] }] });
      const theme = screen("  Colors for your terminal's background", "  ⟩ Match my terminal", "    Dark", "    Light", "", "  ↑↓ choose · Enter save · Esc skip", "❯", "  echo · ~/work · Auto-review");
      expect(rows(readLiveQuestion(theme, theme, "Meta Muse Code"))).toEqual(["Match my terminal", "Dark", "Light"]);
      const key = screen("  Paste your Model API key.", "  ⟩  (0 chars)", "  Enter validate & save · Esc back");
      for (const waiting of [sandbox, trust, login, theme, key]) expect(dialogWaiting(waiting, "Meta Muse Code")).toBe(true);
    });

    it("reads a model of several words off the footer", () => {
      expect(museFooter("  Muse Spark 1.3 · xhigh · ~/work · Auto-review")).toEqual({ model: "Muse Spark 1.3", effort: "xhigh", path: "~/work", mode: "auto-review" });
      expect(museFooter("  stub The Linux sandbox uses Bubblewrap · system SSH")).toEqual({ model: "stub" });
    });
  });
});
