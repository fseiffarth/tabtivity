import { describe, expect, it } from "vitest";
import { cursorRewind } from "../../../mobile-web/src/terminal/rewind/cursor";

const FAST = { waitMs: 30, pollMs: 2 };
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const FILES = "Restore files and conversation";
const TALK = "Restore conversation";
const DESCRIPTION = {
  120: [
    " Pick a past turn to rewind to. Your files and conversation revert to the state right before that turn — the selected",
    " turn and everything after are permanently discarded.",
  ],
  42: [
    " Pick a past turn to rewind to. Your",
    " files and conversation revert to the",
    " state right before that turn — the",
    " selected turn and everything after are",
    " permanently discarded.",
  ],
};
const LIST_HINT = {
  120: [" ↑/↓ to navigate • Enter for details • Shift+Enter to restore • Esc to close"],
  42: [" ↑/↓ to navigate • Enter for details •", " Shift+Enter to restore • Esc to close"],
};
const TURN_HINT = {
  120: [" ↑/↓ to navigate • Enter to select • Esc to go back"],
  42: [" ↑/↓ to navigate • Enter to select • Esc", " to go back"],
};

interface Options {
  width?: 120 | 42;
  /** Rows the pane shows; what is over them has scrolled off. */
  height?: number;
  busy?: boolean;
  draft?: string;
  /** Cursor kept no file history: only the conversation can be restored. */
  degraded?: boolean;
  /** The `/` menu never lists `/rewind`. */
  noCommand?: boolean;
  disabled?: boolean;
  /** Cursor refuses the restore. */
  refuses?: boolean;
  /** Keys that never arrive, by how many were pressed before. */
  lost?: number;
  /** Esc does nothing. */
  noEscape?: boolean;
}

/**
 * Cursor 2026.12.15's `/rewind`, drawn row for row as captured by
 * `scripts/verify-cli/cursor/rewind.py` (`screens`, at 120x40 and 42x24).
 */
function fakeCursor(prompts: string[], options: Options = {}) {
  const width = options.width ?? 120;
  const state = {
    prompts: [...prompts], box: options.draft ?? "", keys: [] as string[], note: "",
    pager: null as "list" | "turn" | null, selected: 0, offset: 0, choice: 0,
    /** What was restored, `files` being the one that must never be. */
    restored: [] as string[],
  };
  const choices = () => [...(options.degraded ? [] : [FILES]), TALK, "Cancel"];
  const rule = "─".repeat(width);
  const list = () => {
    const items = [...state.prompts.map((text) => ({ label: text.split("\n", 1)[0].slice(0, 60), meta: "no changes" })), { label: "(current)", meta: "HEAD" }];
    const shown = items.slice(state.offset, state.offset + 5);
    const below = items.length - state.offset - shown.length;
    return [
      ...(state.offset ? [`   ↑ ${state.offset} more above`] : []),
      ...shown.flatMap(({ label, meta }, index) => {
        const mark = state.offset + index === state.selected ? " → " : "   ";
        if (width === 120) return [`${mark}${label.padEnd(96)}${meta.padStart(19)}`];
        return [`${mark}${label.length > 37 ? `${label.slice(0, 36)}…` : label}`, `   ${meta}`];
      }),
      ...(below ? [`   ↓ ${below} more below`] : []),
    ];
  };
  const wrapped = (text: string) => text.split("\n").flatMap((line) => line.match(new RegExp(`.{1,${width - 4}}(?:\\s|$)|^$`, "gu")) ?? [line]).map((line) => `   ${line.trimEnd()}`);
  const turn = () => [
    ...wrapped(state.prompts[state.selected]),
    ...(options.degraded ? ["   File history is unavailable for this checkpoint — only the conversation can be restored."] : []),
    "",
    ...choices().map((label, index) => `${index === state.choice ? " → " : "   "}${index + 1}. ${label}`),
    "",
    "   no file changes",
  ];
  const rows = () => {
    const said = state.prompts.flatMap((text) => ["", ...text.split("\n").map((line) => `  ${line}`), "", `  ANSWER to: ${text.split("\n", 1)[0]}`]);
    const pager = state.pager && ["", rule, " Rewind", ...DESCRIPTION[width], "", ...(state.pager === "list" ? list() : turn()), "", ...(state.pager === "list" ? LIST_HINT : TURN_HINT)[width], ""];
    const [first, ...more] = state.box.split("\n");
    const footer = ["", "  Auto · 5.5%", "  ~/work · main", ...(state.note ? ["", `  ${state.note}`] : [])];
    const menu = ["", options.noCommand ? "     No matches" : "   → /rewind                   Jump back to a previous message"];
    const empty = state.prompts.length ? "Add a follow-up" : "Plan, search, build anything";
    const box = [
      "", `  → ${first || `${empty}${options.busy ? "        ctrl+c to stop" : ""}`}`, ...more.map((line) => (line ? `    ${line}` : "")), "",
      ...(state.box.startsWith("/") ? menu : footer), "",
    ];
    const all = [...said, ...(pager ?? box)];
    return all.slice(-(options.height ?? 40));
  };
  const enter = () => {
    if (state.pager === "list") {
      if (state.selected === state.prompts.length) state.pager = null;
      else Object.assign(state, { pager: "turn", choice: 0 });
    } else if (state.pager === "turn") {
      const choice = choices()[state.choice];
      if (choice === "Cancel") { state.pager = "list"; return; }
      state.pager = null;
      if (options.refuses) { state.note = "Conversation changed — rewind not applied. Run /rewind again for the current history."; return; }
      state.restored.push(choice);
      state.box = state.prompts[state.selected];
      state.prompts.splice(state.selected);
    } else if (state.box === "/rewind") {
      state.box = "";
      if (options.disabled) state.note = "Rewind is disabled. Enable it in /config.";
      else if (state.prompts.length === 0) state.note = "Nothing to rewind";
      else Object.assign(state, { pager: "list", selected: state.prompts.length, offset: Math.max(0, state.prompts.length - 4) });
    }
  };
  const move = (by: number) => {
    if (state.pager === "turn") state.choice = Math.min(choices().length - 1, Math.max(0, state.choice + by));
    else if (state.pager === "list") {
      state.selected = Math.min(state.prompts.length, Math.max(0, state.selected + by));
      state.offset = Math.min(state.selected, Math.max(state.offset, state.selected - 4));
    }
  };
  const key = async (pressed: string) => {
    state.keys.push(pressed);
    if (state.keys.length - 1 === options.lost) return true;
    if (pressed === "\r") enter();
    else if (pressed === UP) move(-1);
    else if (pressed === DOWN) move(1);
    else if (pressed === "\u001b") {
      if (!options.noEscape) state.pager = state.pager === "turn" ? "list" : null;
    } else if (pressed === "\u0015") state.box = state.box.slice(0, state.box.lastIndexOf("\n") + 1);
    else if (pressed === "\u007f") state.box = state.box.slice(0, -1);
    else if (pressed !== "\u0005" && !state.pager) state.box += pressed;
    return true;
  };
  return { state, driver: { rows, key } };
}

const LONG = `a long prompt ${Array.from({ length: 60 }, (_, n) => `word${n}`).join(" ")}`;
const CHAT = ["yes", "one", "yes", "several lines\nsecond line\n\nfourth line  with  gaps\n- a list", LONG, "last"];
const target = (prompts: string[], index: number) => ({ text: prompts[index], later: prompts.slice(index + 1) });

describe("Cursor's way back to an earlier prompt", () => {
  for (const width of [120, 42] as const) {
    it.each(CHAT.map((_, index) => index))(`goes back to prompt %i at ${width} columns, files untouched`, async (index) => {
      const { state, driver } = fakeCursor(CHAT, { width });
      expect(await cursorRewind(driver, target(CHAT, index), FAST)).toEqual({ ok: true });
      expect(state.prompts).toEqual(CHAT.slice(0, index));
      expect(state.restored).toEqual([TALK]);
      expect(state.box).toBe("");
    });
  }

  it("reads a long prompt whose start and the pager's title left a small pane", async () => {
    const { state, driver } = fakeCursor(["first", LONG], { width: 42, height: 16 });
    // The list is taller than that pane; only the opened turn may be cut.
    const rows = driver.rows;
    driver.rows = () => (state.pager === "turn" ? rows() : fakeRows(rows));
    expect(await cursorRewind(driver, { text: LONG, later: [] }, FAST)).toEqual({ ok: true });
    expect(state.restored).toEqual([TALK]);
  });

  it("reads rows Cursor padded to the pane's width", async () => {
    const { state, driver } = fakeCursor(CHAT, { width: 42 });
    const rows = driver.rows;
    driver.rows = () => rows().map((row) => row.padEnd(42));
    expect(await cursorRewind(driver, target(CHAT, 3), FAST)).toEqual({ ok: true });
    expect(state.restored).toEqual([TALK]);
  });

  it("takes the one choice left when Cursor kept no file history", async () => {
    const { state, driver } = fakeCursor(CHAT, { degraded: true });
    expect(await cursorRewind(driver, target(CHAT, 1), FAST)).toEqual({ ok: true });
    expect(state.restored).toEqual([TALK]);
    expect(state.keys).not.toContain(DOWN);
  });

  it("takes a prompt its transcript cut short", async () => {
    const { driver } = fakeCursor(CHAT);
    expect(await cursorRewind(driver, { text: LONG.slice(0, 200), cut: true, later: ["last"] }, FAST)).toEqual({ ok: true });
  });

  it("types nothing while a turn runs or a draft waits", async () => {
    for (const options of [{ busy: true }, { draft: "half a thought" }]) {
      const { state, driver } = fakeCursor(CHAT, options);
      expect(await cursorRewind(driver, target(CHAT, 1), FAST)).toEqual({ ok: false, reason: "busy" });
      expect(state.keys).toEqual([]);
    }
  });

  it("types nothing under the model picker, which leaves the empty box drawn over it", async () => {
    const { state, driver } = fakeCursor(CHAT);
    const rows = driver.rows;
    driver.rows = () => [...rows().slice(0, -4), "  Available models", "", "  Filter:", "", "     Auto", "  →  Grok 4.7", "", "  Type to filter • Enter to select"];
    expect(await cursorRewind(driver, target(CHAT, 1), FAST)).toEqual({ ok: false, reason: "busy" });
    expect(state.keys).toEqual([]);
  });

  it.each([
    ["other words", { text: "never sent", later: CHAT.slice(2) }],
    ["a prompt the list does not have", { text: "one", later: ["yes", "last"] }],
    ["more prompts than there are", { text: "one", later: [...CHAT, ...CHAT] }],
    ["the same first line, another prompt", { text: "several lines\nof something else", later: CHAT.slice(4) }],
  ])("backs out of the pager over %s", async (_, wanted) => {
    const { state, driver } = fakeCursor(CHAT);
    expect(await cursorRewind(driver, wanted, FAST)).toEqual({ ok: false, reason: "not_found" });
    expect(state).toMatchObject({ prompts: CHAT, restored: [], pager: null, box: "" });
  });

  it("drops nothing when a key on the way is lost, and presses a lost Down again", async () => {
    const again = fakeCursor(CHAT, { lost: 6 });
    expect(await cursorRewind(again.driver, target(CHAT, 3), FAST)).toEqual({ ok: true });
    expect(again.state.restored).toEqual([TALK]);
    // `/rewind`, Enter, three ups, Enter.
    for (let lost = 0; lost < 6; lost += 1) {
      const { state, driver } = fakeCursor(CHAT, { lost });
      const result = await cursorRewind(driver, target(CHAT, 3), FAST);
      expect(result.ok).toBe(false);
      expect(state).toMatchObject({ prompts: CHAT, restored: [] });
    }
  });

  it("says when Cursor has nothing to go back to, or the command is off or missing", async () => {
    const none = fakeCursor([]);
    expect(await cursorRewind(none.driver, { text: "one", later: [] }, FAST)).toEqual({ ok: false, reason: "not_found" });
    const off = fakeCursor(CHAT, { disabled: true });
    expect(await cursorRewind(off.driver, target(CHAT, 1), FAST)).toEqual({ ok: false, reason: "not_offered" });
    const missing = fakeCursor(CHAT, { noCommand: true });
    expect(await cursorRewind(missing.driver, target(CHAT, 1), FAST)).toEqual({ ok: false, reason: "not_offered" });
    expect(missing.state).toMatchObject({ box: "", prompts: CHAT });
  });

  it("reports a refused restore as nothing dropped", async () => {
    const { state, driver } = fakeCursor(CHAT, { refuses: true });
    expect(await cursorRewind(driver, target(CHAT, 1), FAST)).toEqual({ ok: false, reason: "not_found" });
    expect(state.prompts).toEqual(CHAT);
  });

  it("is stuck when it cannot get out of the pager", async () => {
    const { driver } = fakeCursor(CHAT, { noEscape: true });
    expect(await cursorRewind(driver, { text: "never sent", later: [] }, FAST)).toEqual({ ok: false, reason: "stuck" });
  });
});

/** The list on a pane tall enough for it. */
function fakeRows(rows: () => string[]): string[] {
  const drawn = rows();
  return drawn.some((row) => row.includes("Enter for details")) && !drawn.some((row) => row === " Rewind") ? ["─".repeat(42), " Rewind", "", ...drawn.slice(drawn.findIndex((row) => row === "") + 1)] : drawn;
}
