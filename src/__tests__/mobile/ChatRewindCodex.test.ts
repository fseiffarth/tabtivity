import { describe, expect, it, vi } from "vitest";
import captured from "../fixtures/codexRewind179.json";
import { codexRewind, codexScreen, codexSelected, codexSelects } from "../../../mobile-web/src/terminal/rewind/codex";

/** Codex 0.179.0 at 60 columns, each walk of `scripts/verify-cli/codex/rewind.py`
 * as captured: the screen a key met, then that key; the last one is where the
 * walk ended. */
type Walk = { key: string; rows: string[] }[];
const { twins, multi, missing, steer, legacy, inline } = captured as Record<string, Walk>;

const FAST = { waitMs: 40, pollMs: 2 };
const ESC = "\u001b";
const LEFT = "\u001b[D";
const DETAILS = "\u0014";

/** Codex on those screens: the next one shows once its key came, some polls
 * late. Any other key is noted and leaves the screen as it is. */
function replay(walk: Walk, options: { late?: number; deaf?: number } = {}) {
  const state = { at: 0, keys: [] as string[], strays: [] as string[], polls: 0 };
  return {
    state,
    driver: {
      rows: () => {
        state.polls += 1;
        const shown = state.polls > (options.late ?? 0) ? state.at : Math.max(0, state.at - 1);
        return walk[shown].rows;
      },
      key: async (key: string) => {
        state.keys.push(key);
        if (state.keys.length - 1 === options.deaf) return true;
        if (key === walk[state.at].key && state.at < walk.length - 1) {
          state.at += 1;
          state.polls = 0;
        } else state.strays.push(key);
        return true;
      },
    },
  };
}

const screenAfter = (walk: Walk, key: string) => walk[walk.findIndex((step) => step.key === key) + 1].rows;

describe("Codex's way back to an earlier prompt", () => {
  it("goes back to the middle one of three prompts with the same words", async () => {
    const { state, driver } = replay(twins, { late: 3 });
    // Windows sleeps in ~15 ms ticks: 40 ms would end before the late screen's poll.
    const patient = { ...FAST, waitMs: 1000 };
    expect(await codexRewind(driver, { text: "same words", later: ["same words", "omega"] }, patient)).toEqual({ ok: true });
    expect(state.strays).toEqual([]);
    expect(state.keys.filter((key) => key === LEFT)).toHaveLength(2);
    expect(codexScreen(driver.rows())?.box).toBe("Ask Codex to do anything");
  });

  it("knows a prompt with a blank row in it, and empties the box of all of it", async () => {
    const { state, driver } = replay(multi);
    expect(await codexRewind(driver, { text: "line one\n\nline three", later: ["omega"] }, FAST)).toEqual({ ok: true });
    expect(state.strays).toEqual([]);
  });

  it("backs out when the prompt there is another", async () => {
    const { state, driver } = replay(missing);
    expect(await codexRewind(driver, { text: "words nobody sent", later: ["omega"] }, FAST)).toEqual({ ok: false, reason: "not_found" });
    expect(state.keys.slice(-2)).toEqual([DETAILS, ESC]);
    expect(state.keys).not.toContain("\r");
    expect(state.at).toBe(missing.length - 1);
  });

  it("backs out when ← does not move the selection", async () => {
    // Codex's ← is the fourth key; the browser stays on the newest prompt.
    const { state, driver } = replay(twins, { deaf: 3 });
    const result = await codexRewind(driver, { text: "same words", later: ["omega"] }, FAST);
    expect(result.ok).toBe(false);
    expect(state.keys).toEqual([ESC, ESC, DETAILS, LEFT, DETAILS, ESC]);
  });

  it("does not guess between twins once a later prompt reads otherwise", async () => {
    const { state, driver } = replay(twins);
    const result = await codexRewind(driver, { text: "same words", later: ["same words", "another"] }, FAST);
    expect(result.ok).toBe(false);
    expect(state.keys).not.toContain("\r");
  });

  it("empties the box again when Codex refuses the prompt", async () => {
    const steered = replay(steer);
    expect(await codexRewind(steered.driver, { text: "steered", later: ["omega"] }, FAST)).toEqual({ ok: false, reason: "not_found" });
    expect(steered.state.strays).toEqual([]);
    const old = replay(legacy);
    expect(await codexRewind(old.driver, { text: "beta", later: ["omega"] }, FAST)).toEqual({ ok: false, reason: "not_offered" });
    expect(old.state.strays).toEqual([]);
  });

  it("leaves the browser of --no-alt-screen again", async () => {
    const { state, driver } = replay(inline);
    expect(await codexRewind(driver, { text: "beta", later: ["omega"] }, FAST)).toEqual({ ok: false, reason: "not_offered" });
    expect(state.keys).toEqual([ESC, ESC, ESC]);
  });

  it("is stuck when Codex never says how it went", async () => {
    const enter = twins.findIndex((step) => step.key === "\r");
    const { driver } = replay([...twins.slice(0, enter + 1), { key: "", rows: Array<string>(40).fill("") }]);
    vi.useFakeTimers();
    try {
      const walked = codexRewind(driver, { text: "same words", later: ["same words", "omega"] }, FAST);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await walked).toEqual({ ok: false, reason: "stuck" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("presses nothing in a turn, on a draft, a queue, a dialog or a thread still loading", async () => {
    const idle = twins[0].rows;
    const rule = idle.findIndex((row) => /^─{8,}$/u.test(row));
    const over = (row: string) => [...idle.slice(0, rule - 1), row, ...idle.slice(rule)];
    const screens = [
      over("• Working (3s • esc to interrupt) · 1 background terminal r…"),
      over("• Working (1m 03s • esc to…"),
      over("  Resuming session…"),
      [...idle.slice(0, rule - 3), "• Queued follow-up inputs", "  ↳ one more", "    shift+← edit last queued message", ...idle.slice(rule)],
      idle.map((row) => row.replace("› Ask Codex to do anything", "› half a thought")),
      [...idle.slice(0, rule), "  Would you like to run the following command?", "› 1. Yes, proceed (y)", "  2. No (esc)"],
    ];
    for (const rows of screens) {
      const keys: string[] = [];
      const driver = { rows: () => rows, key: async (key: string) => { keys.push(key); return true; } };
      expect(await codexRewind(driver, { text: "alpha", later: [] }, FAST)).toEqual({ ok: false, reason: "busy" });
      expect(keys).toEqual([]);
    }
  });

  it("takes only a prompt at the top of the pane for the selected one", () => {
    // Just opened: the newest prompt is selected, further down.
    expect(codexSelected(twins[2].rows)).toBeNull();
    const top = codexSelected(screenAfter(twins, DETAILS));
    expect(top?.[0]).toBe("› omega");
    expect(codexSelects(top!, "omega")).toBe(true);
    expect(codexSelects(top!, "omeg")).toBe(false);
    expect(codexSelects(top!, "omega and more")).toBe(false);
  });

  it("knows a wrapped prompt, a cut one and one taller than the pane", () => {
    const long = "a prompt long enough to wrap on a narrow pane";
    const rows = ["› a prompt long enough to", "  wrap on a narrow pane", "", "• answer"];
    expect(codexSelects(rows, long)).toBe(true);
    expect(codexSelects(rows, "a prompt long enough…", true)).toBe(true);
    expect(codexSelects(rows.slice(0, 2), `${long}, then ${"more ".repeat(400)}`)).toBe(true);
    expect(codexSelects(rows, `${long}, then more`)).toBe(false);
  });
});
