import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copilotPickerPrompt, COPILOT_WALK, readCopilotPickerPage, type CopilotPickerPage } from "../../../mobile-web/src/terminal/copilotPicker";
import { readLiveQuestion } from "../../../mobile-web/src/terminal/liveDialog";
import { OpenCodePickerWalk, readOpenCodePickerPage, type OpenCodePickerPage, type PickerWalkShape } from "../../../mobile-web/src/terminal/openCodeMini";
import type { ReadableLine, ReadableSpan } from "../../../mobile-web/src/terminal/readableScreen";
import { type SelectPrompt } from "../../../mobile-web/src/terminal/selectPrompt";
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
const RIGHT = "\u001b[C";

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
});
