import { afterEach, describe, expect, it, vi } from "vitest";
import screens from "../fixtures/copilot125Picker.json";
import { readModelPicker } from "../../lib/agents/readerLive";
import { COPILOT_WALK, readCopilotPickerPage, type CopilotPickerPage } from "../../../mobile-web/src/terminal/copilotPicker";
import { OpenCodePickerWalk } from "../../../mobile-web/src/terminal/openCodeMini";
import { readableScreen } from "../../../mobile-web/src/terminal/readableScreen";

// Real 1.0.125 `/model` frames, signed in (BYOK hides `/model`), isolated
// home; local Ollama model names replaced. `walk[n]` is the list after n
// presses of ↓ from the opening frame, cut to the list, its search field and
// key hints (the rules between them left out): ↓ wraps after the 43rd row.
const buffer = (rows: readonly string[]) => ({
  length: rows.length,
  getLine: (row: number) => rows[row] === undefined ? undefined : { translateToString: () => rows[row] },
});
const page = (rows: readonly string[]) => readCopilotPickerPage(readableScreen(buffer(rows), 300).lines);

/** The highlighted row of every frame: the list in Copilot's own order, read
 * one row at a time without putting frames together. */
const everyRow = screens.walk.map((rows) => {
  const frame = page(rows);
  if (!frame) throw new Error("a walk frame did not read");
  return frame.rows[frame.cursor].text;
});

describe("Copilot 1.0.125 /model picker", () => {
  afterEach(() => vi.useRealTimers());

  it("reads the opening frame: Copilot Fusion highlighted, the local models under their heading", () => {
    const picker = readModelPicker(buffer(screens.picker), "Copilot");
    expect(picker?.options.map((option) => option.label)).toEqual([
      "Copilot Fusion", "lm-a:latest", "lm-b:1.5b", "lm-c:30b", "lm-d:12b", "lm-e:9b", "lm-f:e4b", "lm-g:e4b",
    ]);
    expect(picker?.current).toBe(0);
    expect(picker?.options[0].description).toBe("Standard");
    expect(picker?.options[1].description).toBe("Local and self-hosted · 1049K · Discovered");
    // The details pane's `! This tier is not available…` lines are not rows.
    expect(picker?.options.some((option) => option.label.startsWith("!"))).toBe(false);
  });

  it("names the group of a scrolled frame from the heading Copilot keeps over it", () => {
    const picker = readModelPicker(buffer(screens.unavailable), "Copilot");
    expect(picker?.options[0]).toMatchObject({ label: "gpt-6-sol", description: "Unavailable models", unavailable: true });
    expect(picker?.options[picker.current].label).toBe("claude-fable-5");
  });

  it("reads the one row a short or narrow pane leaves", () => {
    for (const rows of [screens.short, screens.narrow]) {
      const picker = readModelPicker(buffer(rows), "Copilot");
      expect(picker?.options.map((option) => option.label)).toEqual(["Copilot Fusion"]);
      expect(picker?.current).toBe(0);
    }
  });

  it("reads nothing while words in the search field filter the list", () => {
    expect(readModelPicker(buffer(screens.search), "Copilot")).toBeNull();
  });

  it("is Copilot's reader only", () => {
    const other = readModelPicker(buffer(screens.picker), "Claude");
    expect(other?.options.some((option) => option.label === "Copilot Fusion") ?? false).toBe(false);
  });

  it("keeps a row's note the same whether or not it is highlighted", () => {
    // Highlighted, GPT-5.6 Luna draws both context windows and its effort
    // between arrows; one row down it draws neither.
    const on = page(screens.walk[10])!;
    const off = page(screens.walk[11])!;
    const luna = (frame: CopilotPickerPage) => frame.rows.find((row) => row.text === "GPT-5.6 Luna (default) ✓");
    expect(luna(on)?.tag).toBe("Recommended models · 200K · Medium");
    expect(luna(off)?.tag).toBe(luna(on)?.tag);
  });

  /** Runs the walk to its end over the real frames: every ↓ it types moves
   * the highlight one row, as Copilot does, and the frame for that row is read. */
  function walkThrough() {
    vi.useFakeTimers();
    const typed: string[] = [];
    const walk = new OpenCodePickerWalk<CopilotPickerPage>((keys) => typed.push(...keys), undefined, COPILOT_WALK);
    let at = 0;
    let pressed = 0;
    walk.read(page(screens.walk[at]));
    for (let turn = 0; turn < 1_000 && walk.walking(); turn += 1) {
      if (pressed < typed.length) {
        for (const key of typed.slice(pressed)) {
          if (key !== "\u001b[B") throw new Error(`a walk only presses ↓, not ${JSON.stringify(key)}`);
          at = (at + 1) % screens.walk.length;
        }
        pressed = typed.length;
        walk.read(page(screens.walk[at]));
      } else {
        vi.advanceTimersByTime(600);
      }
    }
    return { walk, at };
  }

  it("lists every row of the scrolling list, in Copilot's order", () => {
    expect(everyRow).toHaveLength(43);
    const { walk, at } = walkThrough();
    expect(walk.walking()).toBe(false);
    const prompt = walk.prompt()!;
    expect(prompt.hidden).toBeUndefined();
    expect(prompt.options.map((option) => option.label)).toEqual(everyRow);
    expect(prompt.options.map((option) => option.number)).toEqual(everyRow.map((_, index) => index + 1));
    // The highlight is where the walk left it, so a tap walks from there.
    expect(prompt.current).toBe(at);
    expect(prompt.options.find((option) => option.label === "GPT-5.6 Luna (default) ✓")?.description).toBe("Recommended models · 200K · Medium");
    const unavailable = prompt.options.filter((option) => option.unavailable).map((option) => option.label);
    expect(unavailable[0]).toBe("gpt-6.2-sol");
    expect(unavailable).toHaveLength(21);
  });

  it("says the list is still being read while it is", () => {
    vi.useFakeTimers();
    const walk = new OpenCodePickerWalk<CopilotPickerPage>(() => {}, undefined, COPILOT_WALK);
    walk.read(page(screens.walk[0]));
    expect(walk.walking()).toBe(true);
    expect(walk.prompt()?.hidden).toBe(1);
  });

  it("follows the highlight through the whole list once a tap holds the walk", () => {
    const { walk } = walkThrough();
    walk.hold();
    const target = everyRow.indexOf("Claude Sonnet 5");
    walk.read(page(screens.walk[target]));
    const prompt = walk.prompt()!;
    expect(prompt.options).toHaveLength(43);
    expect(prompt.options[prompt.current].label).toBe("Claude Sonnet 5");
  });
});
