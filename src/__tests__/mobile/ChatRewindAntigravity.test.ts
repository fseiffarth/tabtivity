import { describe, expect, it } from "vitest";
import { antigravityRewind } from "../../../mobile-web/src/terminal/rewind/antigravity";

const FAST = { waitMs: 40, pollMs: 2 };
const ESC = "\u001b";
const UP = "\u001b[A";

interface Options {
  cols?: number;
  /** Prompts the picker shows at once. */
  window?: number;
  /** The second Esc opens transcript mode. */
  fullScreen?: boolean;
  /** Before 1.5.19: an Esc on an idle box says nothing. */
  noRewind?: boolean;
  /** What `/rewind` heads the same list with, the one that takes files back. */
  heading?: string;
  /** The empty box shows a mode's own note. */
  note?: string;
  footer?: string;
  box?: string;
  /** Enter in the picker does nothing more than close it. */
  dead?: boolean;
  /** Ctrl+U and Backspace are lost. */
  keepsBox?: boolean;
  /** The box's top rule names the context used (`usageIndicators`). */
  usage?: boolean;
  /** Every second of this many frames lacks the box, while the shorter conversation is redrawn. */
  redraws?: number;
  /** ↑ is lost. */
  stiff?: boolean;
}

/** Antigravity 1.6.1's inline screen as captured by
 * `scripts/verify-cli/antigravity/rewind.py edit`: the box, the armed hint, the
 * picker with its window, rows cut at 77 characters or the pane's edge. */
function fakeAgy(prompts: string[], options: Options = {}) {
  const cols = options.cols ?? 100;
  const rule = "─".repeat(cols);
  const state = { prompts: [...prompts], box: options.box ?? "", armed: false, transcript: false, at: null as number | null, keys: [] as string[] };
  const preview = (text: string) => {
    const line = text.replace(/\n/gu, " ");
    return (line.length > 80 ? `${line.slice(0, 77)}...` : line).slice(0, cols - 2);
  };
  const footer = () => {
    if (state.at !== null || state.box) return `${" ".repeat(cols - 20)}Gemini 3.1 Pro · low`;
    return options.footer ?? `? for shortcuts${" ".repeat(Math.max(2, cols - 35))}Gemini 3.1 Pro · low`;
  };
  const picker = (at: number) => {
    const items = [...state.prompts.map(preview), "(current)"];
    const size = options.window ?? items.length;
    const from = Math.max(0, Math.min(at, items.length - size));
    const listed = items.slice(from, from + size).flatMap((item, index) => [
      `${from + index === at ? ">" : " "} ${item}`,
      ...(item === "(current)" ? [] : [from + index === 1 ? "    (2m ago) · 1 file changed +1 -0" : "    (just now)"]),
      "",
    ]);
    return [
      options.heading ?? "Rewind Conversation (chat only)",
      "Workspace and artifact files are left untouched.".slice(0, cols),
      "",
      ...listed,
      ...(size < items.length ? [`  [${from + 1}-${from + size} of ${items.length} items]`, ""] : []),
      "Keyboard: ↑/↓ Navigate  enter Select  esc Cancel".slice(0, cols),
      "",
    ];
  };
  let frame = 0;
  const rows = () => {
    if (!state.box) return drawn();
    frame += 1;
    return frame <= (options.redraws ?? 0) && frame % 2 === 0 ? ["  stub answer done", ""] : drawn();
  };
  const drawn = () => [
    "  stub answer done",
    "",
    options.usage ? `${rule.slice(0, -10)} ctx 4% ──` : rule,
    ...(state.box || options.note || "").split("\n").map((line, index) => `${index ? " " : ">"} ${line}`.trimEnd()),
    rule,
    ...(state.at !== null ? picker(state.at) : []),
    ...(state.armed ? [options.fullScreen ? "  press esc again to browse or rewind" : "  press esc again to rewind"] : []),
    ...(state.transcript ? ["  transcript · (38–61 of 61 lines)  [ ] prompts · r rewind · / search · esc close"] : []),
    footer(),
    "",
  ];
  const key = async (pressed: string) => {
    state.keys.push(pressed);
    if (state.at !== null) {
      if (pressed === ESC) state.at = null;
      else if (pressed === UP && !options.stiff) state.at = Math.max(0, state.at - 1);
      else if (pressed === "\r") {
        const at = state.at;
        state.at = null;
        if (at < state.prompts.length && !options.dead) {
          state.box = state.prompts[at];
          state.prompts = state.prompts.slice(0, at);
        }
      }
    } else if (pressed === ESC && !state.box && !options.noRewind) {
      if (!state.armed) state.armed = true;
      else {
        state.armed = false;
        if (options.fullScreen) state.transcript = true;
        else state.at = state.prompts.length;
      }
    } else if (pressed === "\u0015" && !options.keepsBox) {
      state.box = state.box.slice(0, state.box.lastIndexOf("\n") + 1);
    } else if (pressed === "\u007f" && !options.keepsBox) state.box = state.box.slice(0, -1);
    return true;
  };
  return { state, driver: { rows, key } };
}

const LONG = "a long prompt that wraps ".repeat(40).trim();
const SAID = ["alpha, the first prompt", "same words", "one line\n\n- a second “quoted” 日本語\n───── and a fourth", LONG, "same words", "omega"];
const back = (fake: ReturnType<typeof fakeAgy>, at: number, said = SAID) =>
  antigravityRewind!(fake.driver, { text: said[at], later: said.slice(at + 1) }, FAST);

describe("antigravityRewind", () => {
  it("goes back to before any prompt and leaves the box empty", async () => {
    for (const options of [{}, { window: 3 }, { cols: 42, window: 1 }, { cols: 60, window: 5 }]) {
      for (let at = 0; at < SAID.length; at += 1) {
        const fake = fakeAgy(SAID, options);
        expect(await back(fake, at)).toEqual({ ok: true });
        expect(fake.state.prompts).toEqual(SAID.slice(0, at));
        expect(fake.state.box).toBe("");
        expect(fake.state.keys.slice(0, 2)).toEqual([ESC, ESC]);
        expect(fake.state.keys.filter((key) => key === UP)).toHaveLength(SAID.length - at);
      }
    }
  });

  it("presses Esc once when an earlier one armed the hint", async () => {
    const fake = fakeAgy(SAID);
    fake.state.armed = true;
    expect(await back(fake, 5)).toEqual({ ok: true });
    expect(fake.state.keys.filter((key) => key === ESC)).toHaveLength(1);
  });

  it("reads a mode's note in the box as an empty box", async () => {
    const fake = fakeAgy(SAID, { note: "Plan mode: research & plan only (shift+tab to cycle)" });
    expect(await back(fake, 4)).toEqual({ ok: true });
  });

  it("reads the box under a context label, and through frames redrawn without it", async () => {
    for (const options of [{ usage: true }, { redraws: 2 }, { redraws: 6 }]) {
      const fake = fakeAgy(SAID, options);
      expect(await back(fake, 3)).toEqual({ ok: true });
      expect(fake.state.box).toBe("");
    }
  });

  it("passes over a prompt that was only a picture, which no transcript records", async () => {
    const fake = fakeAgy(["one", "(attached media)", "two"]);
    expect(await back(fake, 0, ["one", "two"])).toEqual({ ok: true });
    expect(fake.state.prompts).toEqual([]);
  });

  it("compares a prompt the transcript cut", async () => {
    const fake = fakeAgy(SAID);
    expect(await antigravityRewind!(fake.driver, { text: "a long prompt", cut: true, later: SAID.slice(4) }, FAST)).toEqual({ ok: true });
  });

  it("presses nothing while a turn runs, a draft waits or a subagent works", async () => {
    for (const options of [{ footer: "esc to cancel        Gemini 3.1 Pro · low" }, { box: "a draft" }, { footer: "? for shortcuts      Gemini 3.1 Pro · low · 1 subagent · /agents" }]) {
      const fake = fakeAgy(SAID, options);
      expect(await back(fake, 5)).toEqual({ ok: false, reason: "busy" });
      expect(fake.state.keys).toEqual([]);
    }
  });

  it("backs out when the prompt, or one after it, is not where it was recorded", async () => {
    for (const target of [
      { text: "never said", later: SAID.slice(5) },
      { text: "same words", later: SAID.slice(3) },
      { text: "same words", later: ["not the newest"] },
      { text: "older than the list", later: SAID },
    ]) {
      const fake = fakeAgy(SAID);
      expect(await antigravityRewind!(fake.driver, target, FAST)).toEqual({ ok: false, reason: "not_found" });
      expect(fake.state.keys).not.toContain("\r");
      expect(fake.state.at).toBeNull();
      expect(fake.state.prompts).toEqual(SAID);
    }
    const stiff = fakeAgy(SAID, { stiff: true });
    expect(await back(stiff, 5)).toEqual({ ok: false, reason: "not_found" });
    expect(stiff.state.keys).not.toContain("\r");
  });

  it("never enters the list that would take the files back", async () => {
    const fake = fakeAgy(SAID, { heading: "Rewind Conversation" });
    expect(await back(fake, 5)).toEqual({ ok: false, reason: "not_offered" });
    expect(fake.state.keys).toEqual([ESC, ESC, ESC]);
    expect(fake.state.at).toBeNull();
  });

  it("does not open full screen's transcript mode, nor press on where Esc offers nothing", async () => {
    for (const options of [{ fullScreen: true }, { noRewind: true }]) {
      const fake = fakeAgy(SAID, options);
      expect(await back(fake, 5)).toEqual({ ok: false, reason: "not_offered" });
      expect(fake.state.keys).toEqual([ESC]);
    }
  });

  it("is stuck when the prompt does not come back or stays in the box", async () => {
    expect(await back(fakeAgy(SAID, { dead: true }), 5)).toEqual({ ok: false, reason: "stuck" });
    expect(await back(fakeAgy(SAID, { keepsBox: true }), 5)).toEqual({ ok: false, reason: "stuck" });
  });
});
