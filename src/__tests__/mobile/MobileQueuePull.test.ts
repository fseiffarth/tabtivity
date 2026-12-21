import { describe, expect, it } from "vitest";
import { finishSendNow, claudeBoxWords, codexBoxLines, finishStop, inputBoxLines, openCodeBoxLines, openCodePanelRows, pullQueuedPrompts, queueFamily, queuedHintShown, steerCodexQueue, sendQueuedNow, stopBoxWords, takeBackStopped, takenPrompts, takesBackStopped } from "../../../mobile-web/src/terminal/queuePull";
import { openCodeBoxReset } from "../../../mobile-web/src/terminal/composer";
import { NAMES } from "../../lib/brand";

const FAST = { waitMs: 30, pollMs: 2 };
const RULE = "────────────────────────────────────────";
const HINT = "Press up to edit queued messages";

/**
 * Claude Code 2.1.303's input box under a busy turn, as probed: the empty box
 * reads the queue hint while messages wait; ↑ there moves them all into the
 * box, one line each, cursor at the end; Ctrl+U deletes to the line's start,
 * or the line break when already there; ↑ with nothing queued recalls the
 * last prompt from the CLI's history.
 */
function fakeClaude(queue: string[], options: { history?: string; hint?: boolean } = {}) {
  const state = { queue: [...queue], box: "", keys: [] as string[] };
  const rows = () => {
    const lines = state.box ? state.box.split("\n") : [state.queue.length && options.hint !== false ? HINT : ""];
    return [
      "✻ Whisking… (5s · thinking)",
      RULE,
      // 2.1.310 draws the live box's space after the `❯` as a no-break space.
      ...lines.map((line, index) => `${index ? "  " : "❯\u00a0"}${line}`),
      RULE,
      "  ⏵⏵ auto mode on (shift+tab to cycle)",
    ];
  };
  const key = async (pressed: string) => {
    state.keys.push(pressed);
    if (pressed === "\u001b[A" && !state.box) {
      if (state.queue.length) state.box = state.queue.splice(0).join("\n");
      else if (options.history) state.box = options.history;
    } else if (pressed === "\u0015") {
      const start = state.box.lastIndexOf("\n") + 1;
      state.box = start === state.box.length && start > 0 ? state.box.slice(0, -1) : state.box.slice(0, start);
    }
    return true;
  };
  return { state, driver: { rows, key } };
}

describe("queuePull", () => {
  it("reads the box between its rules", () => {
    expect(inputBoxLines([RULE, "❯ one", "  two", RULE, "  footer"])).toEqual(["one", "two"]);
    expect(inputBoxLines(["❯ 1. Yes", "  2. No"])).toBeNull();
    expect(queuedHintShown([RULE, `❯ ${HINT}, Enter to send them immediately:`, RULE])).toBe(true);
    expect(queuedHintShown([RULE, "❯ ", RULE])).toBe(false);
  });

  it("sends Claude's queue with its own Ctrl+X Ctrl+S in one write, never Esc", async () => {
    // 2.1.322 (`scripts/verify-cli/claude/send_now.py`): Esc hands a prompt
    // the turn has not answered back into the box; the chord keeps it.
    const { state, driver } = fakeClaude(["second"]);
    expect(await sendQueuedNow(driver, "claude")).toBe(true);
    expect(state.keys).toEqual(["\u0018\u0013"]);
  });

  it("presses nothing in Claude once the turn took the queue", async () => {
    const { state, driver } = fakeClaude([]);
    expect(await sendQueuedNow(driver, "claude")).toBe(false);
    expect(state.keys).toEqual([]);
  });

  it("reads the box as 2.1.310 draws it, a no-break space after the ❯", () => {
    expect(inputBoxLines([RULE, "❯\u00a0one", "\u00a0\u00a0two", RULE])).toEqual(["one", "two"]);
    expect(queuedHintShown([RULE, `❯\u00a0${HINT}`, RULE])).toBe(true);
    expect(queuedHintShown([RULE, "❯\u00a0", RULE])).toBe(false);
  });

  it("takes every queued prompt back and empties Claude's box", async () => {
    const { state, driver } = fakeClaude(["first line\nof the first", "second"]);
    const result = await pullQueuedPrompts(driver, ["first line\nof the first", "second"], FAST);
    expect(result).toEqual({ ok: true, text: "first line\nof the first\nsecond", pulled: 2, cleared: true });
    expect(state.queue).toEqual([]);
    expect(state.box).toBe("");
  });

  it("counts only the newest sent prompts the box ends with", async () => {
    // The first was already taken up by the turn; only the second waits.
    const { driver } = fakeClaude(["second"]);
    const result = await pullQueuedPrompts(driver, ["first", "second"], FAST);
    expect(result).toMatchObject({ ok: true, text: "second", pulled: 1, cleared: true });
  });

  it("brings along a message queued in the terminal itself", async () => {
    const { state, driver } = fakeClaude(["typed there", "sent here"]);
    const result = await pullQueuedPrompts(driver, ["sent here"], FAST);
    expect(result).toMatchObject({ ok: true, text: "typed there\nsent here", pulled: 1, cleared: true });
    expect(state.box).toBe("");
  });

  it("presses nothing unless the box says messages wait", async () => {
    const { state, driver } = fakeClaude(["queued"], { hint: false });
    expect(await pullQueuedPrompts(driver, ["queued"], FAST)).toEqual({ ok: false, reason: "not_queued" });
    expect(state.keys).toEqual([]);
  });

  it("drops no bubble for a history recall it did not send", async () => {
    // The queue drained between the check and ↑: the box recalls history.
    const { state, driver } = fakeClaude(["queued"], { history: "older prompt" });
    const rows = driver.rows;
    let drained = false;
    driver.rows = () => {
      const now = rows();
      if (!drained) {
        drained = true;
        state.queue = [];
      }
      return now;
    };
    const result = await pullQueuedPrompts(driver, ["queued"], FAST);
    expect(result).toMatchObject({ ok: true, text: "older prompt", pulled: 0, cleared: true });
  });
});

/**
 * Codex 0.166.0's screen under a busy turn, as probed: Tab queues under a
 * heading; `shift+←` (under tmux) moves the newest one into the box, replacing
 * what the box held; Ctrl+U deletes to the line's start, or the break there;
 * Esc drops the whole list into the box, Enter then sends it.
 */
function fakeCodex(queue: string[], options: { editKey?: string } = {}) {
  const editKey = options.editKey ?? "shift+←";
  const state = { queue: [...queue], box: "", sent: [] as string[], keys: [] as string[] };
  const rows = () => [
    "• Working (5s • esc to interrupt) · 1 background terminal running",
    "",
    ...(state.queue.length ? [
      "• Queued follow-up inputs",
      ...state.queue.flatMap((line) => line.split("\n").map((part, index) => `${index ? "    " : "  ↳ "}${part}`)),
      `    ${editKey} edit last queued message`,
      "",
    ] : []),
    "",
    ...(state.box ? state.box.split("\n").map((line, index) => `${index ? "  " : "› "}${line}`) : ["› Ask Codex to do anything"]),
    "",
    "  gpt default · ~/work",
    "  ? for shortcuts",
  ];
  const key = async (pressed: string) => {
    state.keys.push(pressed);
    if (pressed === "\u001b[1;2D" || pressed === "\u001b[1;3A") state.box = state.queue.pop() ?? state.box;
    else if (pressed === "\u0015") {
      const start = state.box.lastIndexOf("\n") + 1;
      state.box = start === state.box.length && start > 0 ? state.box.slice(0, -1) : state.box.slice(0, start);
    } else if (pressed === "\u001b") {
      state.box = state.queue.splice(0).join("\n");
    } else if (pressed === "\r" && state.box) {
      state.sent.push(state.box);
      state.box = "";
    } else if (pressed === "\u0001\u000b") state.box = "";
    else if (!/[\u0000-\u001f]/u.test(pressed)) state.box += pressed;
    return true;
  };
  return { state, driver: { rows, key } };
}

describe("queuePull on Codex", () => {
  it("reads its queue and its box off the screen", () => {
    expect(queuedHintShown(fakeCodex(["one"]).driver.rows(), "codex")).toBe(true);
    expect(queuedHintShown(fakeCodex([]).driver.rows(), "codex")).toBe(false);
    expect(codexBoxLines(["› one", "  two", "", "  footer"])).toEqual(["one", "two"]);
    // The conversation's echoes are not the box.
    expect(codexBoxLines(["› asked", "• answer", "", "› Ask Codex to do anything", "", "  footer"])).toEqual(["Ask Codex to do anything"]);
    expect(codexBoxLines(["›⠀Ask Codex"])).toEqual(["Ask Codex"]);
  });

  it("reads a tall box and treats animated blank cells as the box boundary", () => {
    const body = Array.from({ length: 45 }, (_, index) => `line ${index}`);
    expect(codexBoxLines([
      `›⠁${body[0]}`, ...body.slice(1).map((line) => `⠂ ${line}`),
      "⠄ ⠈", "  GPT default · ~/work", "  ? for shortcuts",
    ])).toEqual(body);
    expect(queuedHintShown(["• Queued follow-up inputs⠁", "⠂ ↳ one"], "codex")).toBe(true);
    // The same heading over an async question alone: nothing to send (0.172.0).
    expect(queuedHintShown(["• Queued follow-up inputs", "  ? 1 question", "    shift+← to answer"], "codex")).toBe(false);
  });

  // 0.177.4 on Windows: a rule right under the draft, the footer and its hint
  // with no blank row between. Read as the draft, Send now typed them into the
  // turn with the prompt (2026-12-14).
  const RULE_ROWS = [
    "─".repeat(120),
    "  GPT-6.3-Astra high · ~\\Documents\\Code\\Proj · suggest a layout… · Main [default]",
    "  tab to queue message",
  ];

  it("ends the box at Codex 0.177's rule and footer", () => {
    expect(codexBoxLines(["› can you create a design artifact?", ...RULE_ROWS])).toEqual(["can you create a design artifact?"]);
    expect(codexBoxLines(["› one", "  two", ...RULE_ROWS.slice(1)])).toEqual(["one", "two"]);
  });

  it("steers only the prompt in under Codex 0.177's footer", async () => {
    const { state, driver } = fakeCodex(["can you create a design artifact?"]);
    const rows = driver.rows;
    driver.rows = () => {
      const drawn = rows();
      const box = drawn.findIndex((row) => row.startsWith("›"));
      let end = box + 1;
      while (end < drawn.length && drawn[end].startsWith("  ")) end += 1;
      return [...drawn.slice(0, end), ...RULE_ROWS];
    };
    expect(await steerCodexQueue(driver, ["can you create a design artifact?"], FAST)).toMatchObject({ ok: true, unsent: "" });
    expect(state.sent).toEqual(["can you create a design artifact?"]);
  });

  it("takes back a prompt even when the empty box's sparkles repaint", async () => {
    const { state, driver } = fakeCodex(["first", "second"]);
    const rows = driver.rows;
    driver.rows = () => rows().map((row) => row === "" ? "⠂" : row.replace("› ", "›⠁"));
    expect(await pullQueuedPrompts(driver, ["first", "second"], FAST, "codex"))
      .toEqual({ ok: true, text: "first\nsecond", pulled: 2, cleared: true });
    expect(state.box).toBe("");
  });

  it("takes every queued prompt back, oldest first, and leaves the box empty", async () => {
    const { state, driver } = fakeCodex(["first", "line A\nline B"]);
    const result = await pullQueuedPrompts(driver, ["first", "line A\nline B"], FAST, "codex");
    expect(result).toEqual({ ok: true, text: "first\nline A\nline B", pulled: 2, cleared: true });
    expect(state).toMatchObject({ queue: [], box: "", sent: [] });
  });

  it("presses the key its hint names", async () => {
    const { state, driver } = fakeCodex(["only"], { editKey: "⌥ + ↑" });
    await pullQueuedPrompts(driver, ["only"], FAST, "codex");
    expect(state.keys[0]).toBe("\u001b[1;3A");
  });

  it("comes back as sent when the box wrapped a long word", async () => {
    const long = "P".repeat(120);
    const { driver } = fakeCodex([`${long.slice(0, 80)}\n${long.slice(80)}`]);
    const result = await pullQueuedPrompts(driver, [long], FAST, "codex");
    expect(result).toMatchObject({ ok: true, text: long, pulled: 1 });
  });

  it("keeps what it cannot match, without dropping a bubble", async () => {
    const { driver } = fakeCodex(["typed in the terminal"]);
    expect(await pullQueuedPrompts(driver, ["sent from the chat"], FAST, "codex"))
      .toMatchObject({ ok: true, text: "typed in the terminal", pulled: 0 });
  });

  it("presses nothing when no queue shows", async () => {
    const { state, driver } = fakeCodex([]);
    expect(await pullQueuedPrompts(driver, ["gone"], FAST, "codex")).toEqual({ ok: false, reason: "not_queued" });
    expect(state.keys).toEqual([]);
  });

  it("sends the queue on: Esc, then Enter once the list has gone", async () => {
    const { state, driver } = fakeCodex(["one", "two"]);
    expect(await sendQueuedNow(driver, "codex")).toBe(true);
    expect(state.sent).toEqual(["one\ntwo"]);
    expect(state.keys).toEqual(["\u001b", "\r"]);
  });

  it("steers the queue into the running turn, oldest first, without an Esc", async () => {
    const { state, driver } = fakeCodex(["one", "two"]);
    expect(await steerCodexQueue(driver, ["one", "two"], FAST)).toMatchObject({ ok: true, unsent: "" });
    expect(state).toMatchObject({ queue: [], box: "", sent: ["one", "two"] });
    expect(state.keys).not.toContain("\u001b");
  });

  it("hands back what did not go in", async () => {
    const { state, driver } = fakeCodex(["one", "two"]);
    const press = driver.key;
    driver.key = async (key: string) => state.sent.length > 0 && key === "two" ? false : press(key);
    expect(await steerCodexQueue(driver, ["one", "two"], FAST)).toMatchObject({ ok: false, unsent: "two", pulled: 1 });
    expect(state.sent).toEqual(["one"]);
  });

  it("steers nothing when no queue shows", async () => {
    const { state, driver } = fakeCodex([]);
    expect(await steerCodexQueue(driver, ["gone"], FAST)).toMatchObject({ ok: false, unsent: "" });
    expect(state.keys).toEqual([]);
  });

  it("does not press Esc on a turn that took the queue", async () => {
    const { state, driver } = fakeCodex([]);
    expect(await sendQueuedNow(driver, "codex")).toBe(false);
    expect(state.keys).toEqual([]);
  });
});

/**
 * OpenCode 2.4.2, as probed. Mini: the footer counts what waits; `ctrl+x q`
 * opens a panel listing it, oldest on top, where ctrl+d deletes the top row,
 * enter sends it and esc closes. The full TUI counts it in the top row of its
 * box and opens a dialog of the same chord, which closes itself once empty
 * (and where the chord quits with nothing queued). Esc twice, apart, stops
 * the turn, and what waits stays queued.
 */
function fakeOpenCode(queue: string[], options: { full?: boolean; refuse?: boolean } = {}) {
  const state = { queue: [...queue], panel: false, leader: false, escs: 0, sent: [] as string[], keys: [] as string[] };
  const busy = () => state.escs < 2;
  const rows = () => {
    if (options.full) {
      const box = state.queue.length ? [`  ┃  ${state.queue.length} queued · ${state.queue[0].split("\n")[0]}`] : [];
      const dialog = state.panel
        ? ["                                  Search queued prompts                            esc",
          ...state.queue.map((line, at) => `${"  ┃  half a chat row".padEnd(30)}${at ? " " : "┃"}   ${line.split("\n")[0]}     ${at + 1} of ${state.queue.length}`),
          "                                             delete ctrl+d   undo ctrl+u   steer enter"]
        : [];
      return ["  ┃  Say first", ...dialog, ...box, "  ┃  Build · stub Ollama (local)", "  ╹▀▀▀▀▀▀▀▀",
        busy() ? "   ■⬝⬝⬝⬝ esc interrupt      ↓ 1 shell  ctrl+p commands" : "  ~/work:develop       ctrl+p commands"];
    }
    return state.panel
      ? ["› first", `  Pending prompts ${state.queue.length}                      esc`, "  Search", ...state.queue.map((line) => `  ${line}          steering`), "▀▀▀▀▀▀▀▀▀▀"]
      // Stopped, the count opens the footer: `esc stop · ` goes and nothing
      // takes its place (2.4.x, seen live 2026-12-06).
      : ["› first", "┃", busy()
        ? `🯦 esc stop${state.queue.length ? ` · ctrl+x q ${state.queue.length} pending` : ""} · Build · stub`
        : `${state.queue.length ? `ctrl+x q ${state.queue.length} pending · ` : ""}Build · stub`];
  };
  const key = async (pressed: string) => {
    state.keys.push(pressed);
    if (pressed === "\u0018") state.leader = true;
    else if (pressed === "q" && state.leader) {
      state.leader = false;
      if (state.queue.length) state.panel = true;
    } else if (pressed === "\u0004" && state.panel && !options.refuse) {
      state.queue.shift();
      if (options.full && state.queue.length === 0) state.panel = false;
    } else if (pressed === "\r" && state.panel) {
      const head = state.queue.shift();
      if (head !== undefined) state.sent.push(head);
      state.panel = false;
    } else if (pressed === "\u001b") {
      if (state.panel) state.panel = false;
      else state.escs += 1;
    }
    return true;
  };
  return { state, driver: { rows, key } };
}

describe("queuePull on OpenCode", () => {
  it("knows a queued prompt by the chips its pictures left behind it", async () => {
    const sent = `@${NAMES.inboxDir}/a.jpg what is this`;
    const fake = fakeOpenCode([`${sent} [Image 1]`]);
    const result = await pullQueuedPrompts(fake.driver, [sent], FAST, "opencode");
    expect(result).toMatchObject({ ok: true, text: sent, pulled: 1 });
  });

  it("reads the mini footer's count and the panel's rows", () => {
    expect(queuedHintShown(fakeOpenCode(["one"]).driver.rows(), "opencode")).toBe(true);
    expect(queuedHintShown(fakeOpenCode([]).driver.rows(), "opencode")).toBe(false);
    const stopped = fakeOpenCode(["one"]);
    stopped.state.escs = 2;
    expect(queuedHintShown(stopped.driver.rows(), "opencode")).toBe(true);
    // Mid-sentence, with no `· ` before it, the words are chat, not the count.
    expect(queuedHintShown(["it said ctrl+x q 1 pending here"], "opencode")).toBe(false);
    expect(openCodePanelRows(fakeOpenCode([]).driver.rows())).toBeNull();
    expect(openCodePanelRows(["  Pending prompts 2   esc", "  Search", "  one two     steering", "  three     queue", "▀▀▀▀"])).toEqual(["one two", "three"]);
  });

  it("reads the full TUI's queue row and its dialog", () => {
    const full = fakeOpenCode(["one", "two\nsecond line"], { full: true });
    expect(queuedHintShown(full.driver.rows(), "opencode")).toBe(true);
    expect(queuedHintShown(fakeOpenCode([], { full: true }).driver.rows(), "opencode")).toBe(false);
    // A chat line that opens like the row is not it: it has no box edge.
    expect(queuedHintShown(["it said 2 queued · here", "  ┃  Build · stub Ollama (local)"], "opencode")).toBe(false);
    full.state.panel = true;
    expect(openCodePanelRows(full.driver.rows())).toEqual(["one", "two"]);
  });

  it("never opens the panel on the full TUI with nothing queued, where ctrl+x q quits", async () => {
    const { state, driver } = fakeOpenCode([], { full: true });
    expect(await pullQueuedPrompts(driver, ["one"], FAST, "opencode")).toEqual({ ok: false, reason: "not_queued" });
    expect(await sendQueuedNow(driver, "opencode")).toBe(false);
    expect(state.keys).toEqual([]);
  });

  it("deletes every prompt from the panel into the composer and closes it", async () => {
    const { state, driver } = fakeOpenCode(["one", "two"]);
    const result = await pullQueuedPrompts(driver, ["older", "one", "two"], FAST, "opencode");
    expect(result).toMatchObject({ ok: true, text: "one\ntwo", pulled: 2, oldest: false, cleared: true });
    expect(state).toMatchObject({ queue: [], panel: false });
  });

  it("does the same on the full TUI, whose dialog shows a prompt's first line and closes itself", async () => {
    const { state, driver } = fakeOpenCode(["one", "two\nsecond line"], { full: true });
    const result = await pullQueuedPrompts(driver, ["older", "one", "two\nsecond line"], FAST, "opencode");
    expect(result).toMatchObject({ ok: true, text: "one\ntwo\nsecond line", pulled: 2, oldest: false, cleared: true });
    expect(state).toMatchObject({ queue: [], panel: false });
    // Nothing was left open for an Esc to land on the turn.
    expect(state.keys.filter((key) => key === "\u001b")).toEqual([]);
  });

  it("touches nothing when a row is not a prompt it sent", async () => {
    for (const full of [false, true]) {
      const { state, driver } = fakeOpenCode(["typed in the terminal"], { full });
      expect(await pullQueuedPrompts(driver, ["sent from the chat"], FAST, "opencode")).toEqual({ ok: false, reason: "not_pulled" });
      expect(state).toMatchObject({ queue: ["typed in the terminal"], panel: false });
      expect(state.keys).not.toContain("\u0004");
    }
  });

  it("says which prompts left when the panel stops deleting", async () => {
    const { driver } = fakeOpenCode(["one", "two"], { refuse: true });
    expect(await pullQueuedPrompts(driver, ["one", "two"], FAST, "opencode")).toEqual({ ok: false, reason: "not_pulled" });
    expect(takenPrompts(["a", "b", "c"], { pulled: 1, oldest: true })).toEqual(["a"]);
    expect(takenPrompts(["a", "b", "c"], { pulled: 2 })).toEqual(["b", "c"]);
  });

  it("presses Esc twice, apart, then sends the queue through the panel, mini and full TUI alike", async () => {
    for (const full of [false, true]) {
      const { state, driver } = fakeOpenCode(["one", "two"], { full });
      expect(await sendQueuedNow(driver, "opencode")).toBe(true);
      expect(state.keys).toEqual(["\u001b", "\u001b", "\u0018", "q", "\r"]);
      expect(state.sent).toEqual(["one"]);
      expect(state.panel).toBe(false);
    }
  });

  it("leaves the queue alone when the stop did not land or the queue went on its own", async () => {
    const stuck = fakeOpenCode(["one"]);
    await finishSendNow(stuck.driver, "opencode", FAST);
    expect(stuck.state.keys).toEqual([]);
    const drained = fakeOpenCode([], { full: true });
    drained.state.escs = 2;
    await finishSendNow(drained.driver, "opencode", FAST);
    expect(drained.state.keys).toEqual([]);
  });

  it("stops a turn with the second Esc only while the busy row asks for it", async () => {
    // 2.4.2: one Esc leaves the turn running under `esc again to interrupt`.
    const stopping = (row: string) => {
      const keys: string[] = [];
      return { keys, driver: { rows: () => ["› fix it", "", row, ""], key: async (key: string) => { keys.push(key); return true; } } };
    };
    for (const row of [
      "   ⬝⬝⬝⬝⬝⬝⬝■ esc again to interrupt          ↓ 1 shell · 110 (0%)  ctrl+p commands",
      "🯦 esc again: stop · Build · stub",
    ]) {
      const { keys, driver } = stopping(row);
      await finishStop(driver, "opencode");
      expect(keys).toEqual(["\u001b"]);
    }
    const ended = stopping("Build · stub · 110 (0%) · Ollama (local) · ctrl+p menu");
    await finishStop(ended.driver, "opencode");
    expect(ended.keys).toEqual([]);
    const claude = stopping("esc again to interrupt");
    await finishStop(claude.driver, "claude");
    expect(claude.keys).toEqual([]);
  });
});

describe("queueFamily", () => {
  it("names only the CLIs whose queue the screen shows", () => {
    expect(["claude", "codex", "opencode"].map(queueFamily)).toEqual(["claude", "codex", "opencode"]);
    for (const family of ["copilot", "gemini", "qwen", "agent"]) expect(queueFamily(family)).toBeNull();
  });

  describe("a stop Claude answers by handing the prompt back (2.1.318)", () => {
    /** Esc before the turn answered: the queue goes, the stopped prompt
     * comes back into the box a moment later, unsent. "A moment" is one
     * screen read, not a timer: a loaded CI runner can fire a timer past the
     * poll's whole window. */
    function stopped(back: string, queue: string[] = []) {
      const fake = fakeClaude(queue);
      const key = fake.driver.key;
      const rows = fake.driver.rows;
      let handBackIn = 0;
      fake.driver.rows = () => {
        if (handBackIn > 0 && --handBackIn === 0) fake.state.box = back;
        return rows();
      };
      fake.driver.key = async (pressed: string) => {
        if (pressed === "\u001b") {
          fake.state.queue = [];
          handBackIn = 2;
          return true;
        }
        return key(pressed);
      };
      return fake;
    }

    it("takes a prompt the chat sent back out of Claude's box", async () => {
      const { state, driver } = stopped("fix the menu style", ["improve the design"]);
      const before = claudeBoxWords(driver.rows());
      expect(before).toBe(HINT);
      await driver.key("\u001b");
      const back = await takeBackStopped(driver, ["fix the menu style", "improve the design"], before, FAST);
      expect(back).toEqual({ index: 0, cleared: true });
      expect(state.box).toBe("");
    });

    it("knows a long prompt by the end the box shows", async () => {
      const long = `${"word ".repeat(40)}and the end of it`;
      const { driver } = stopped(long.slice(-60));
      await driver.key("\u001b");
      expect(await takeBackStopped(driver, [long], "", FAST)).toMatchObject({ index: 0 });
    });

    it("leaves the user's own words in the box", async () => {
      const { state, driver } = stopped("typed in the terminal");
      await driver.key("\u001b");
      expect(await takeBackStopped(driver, ["sent from the chat"], "", FAST)).toBeNull();
      expect(state.box).toBe("typed in the terminal");
      expect(state.keys).not.toContain("\u0015");
    });

    it("presses nothing when the box held the words already", async () => {
      const { state, driver } = fakeClaude([]);
      state.box = "sent from the chat";
      const before = claudeBoxWords(driver.rows());
      expect(await takeBackStopped(driver, ["sent from the chat"], before, FAST)).toBeNull();
      expect(state.keys).toEqual([]);
    });
  });
});

/** OpenCode 2.4.2's full TUI at 120×40, rows 30–39 of the probe's frames
 * (`scripts/verify-cli/opencode/takeback.py`, `takeback-full/`): the last
 * answer, then the input box over its agent row and `╹▀` edge. */
const OPENCODE_EDGE = `  ╹${"▀".repeat(60)}`;
const OPENCODE_IDLE = "  ~/work:develop                                       110 (0%)  ctrl+p commands";
function openCodeFullRows(box: string[], footer = OPENCODE_IDLE): string[] {
  return [
    "  ┃",
    "  ┃  Say NEXTSINGLEMARK.",
    "  ┃",
    "",
    "     stub answer done",
    "",
    ...(box.length ? ["  ┃", ...box.map((line) => `  ┃  ${line}`)] : ["  ┃", "  ┃"]),
    "  ┃",
    "  ┃  Build · stub Ollama (local)",
    OPENCODE_EDGE,
    footer,
  ];
}

/** OpenCode's box with the cursor at its end, as after a stop handed a prompt
 * back: Ctrl-E there stays, Ctrl-U empties the line, Backspace on an empty
 * line joins it onto the one above (else takes a character), Ctrl-A Ctrl-K
 * empties the line. A stop's Esc hands `back` over a moment later: on the
 * second screen read, not on a timer a loaded CI runner can fire late. */
function fakeOpenCodeFull(back: string) {
  const state = { lines: [] as string[], keys: [] as string[] };
  let handBackIn = 0;
  const rows = () => {
    if (handBackIn > 0 && --handBackIn === 0) state.lines = back.split("\n");
    return openCodeFullRows(state.lines);
  };
  const key = async (pressed: string) => {
    state.keys.push(pressed);
    if (pressed === "\u001b") {
      handBackIn = 2;
      return true;
    }
    for (const char of pressed) {
      const last = state.lines.length - 1;
      if (last < 0) continue;
      if (char === "\u0015" || char === "\u000b") state.lines[last] = "";
      else if (char === "\u007f") {
        if (state.lines[last]) state.lines[last] = state.lines[last].slice(0, -1);
        else if (last > 0) state.lines.pop();
      }
    }
    if (state.lines.length === 1 && !state.lines[0]) state.lines = [];
    return true;
  };
  return { state, driver: { rows, key } };
}

describe("a stop OpenCode answers by handing the prompt back (2.4.2)", () => {
  it("reads the full TUI's box, not the prompts above it", () => {
    expect(openCodeBoxLines(openCodeFullRows(["STUB:SLOW 12 Say MULTIMARK.", "Second line TWOMARK."])))
      .toEqual(["STUB:SLOW 12 Say MULTIMARK.", "Second line TWOMARK."]);
    expect(openCodeBoxLines(openCodeFullRows([], "   ⬝⬝⬝⬝⬝⬝⬝⬝ esc interrupt            110 (0%)  ctrl+p commands"))).toEqual([]);
    // The start screen: the box centred, its placeholder no draft.
    expect(openCodeBoxLines([
      "                       ┃",
      "                       ┃  Ask anything… \"Fix a TODO in the codebase\"",
      "                       ┃",
      "                       ┃  Build · stub Ollama (local)",
      `                       ╹${"▀".repeat(40)}`,
      "                       ~/work:develop                            shift+tab agents  ctrl+p commands",
    ])).toEqual([]);
    // mini draws no such box; neither does Claude.
    expect(openCodeBoxLines(["┃", "Build · stub · Ollama (local) · ctrl+p menu"])).toBeNull();
    expect(openCodeBoxLines(["❯ fix it", RULE])).toBeNull();
  });

  it("takes a two-line prompt the chat sent back out of the box, every line of it", async () => {
    const { state, driver } = fakeOpenCodeFull("STUB:SLOW 12 Say MULTIMARK.\nSecond line TWOMARK.");
    const before = stopBoxWords(driver.rows(), "opencode");
    expect(before).toBe("");
    await driver.key("\u001b");
    const back = await takeBackStopped(driver, ["older one", "STUB:SLOW 12 Say MULTIMARK.\nSecond line TWOMARK."], before, FAST, "opencode");
    expect(back).toEqual({ index: 1, cleared: true });
    expect(state.lines).toEqual([]);
    expect(state.keys).toContain(openCodeBoxReset(2));
    // Never OpenCode's Ctrl+C: on an empty box it quits.
    expect(state.keys.join("")).not.toContain("\u0003");
  });

  it("takes back a prompt whose picture left a chip behind it", async () => {
    // As 2.5.1 hands it back.
    const sent = `@${NAMES.inboxDir}/a.jpg what is this`;
    const { state, driver } = fakeOpenCodeFull(`${sent} [Image 1]`);
    await driver.key("\u001b");
    expect(await takeBackStopped(driver, [sent], "", FAST, "opencode")).toEqual({ index: 0, cleared: true });
    expect(state.lines).toEqual([]);
  });

  it("leaves the user's own words in the box", async () => {
    const { state, driver } = fakeOpenCodeFull("typed in the terminal");
    await driver.key("\u001b");
    expect(await takeBackStopped(driver, ["sent from the chat"], "", FAST, "opencode")).toBeNull();
    expect(state.lines).toEqual(["typed in the terminal"]);
    expect(state.keys).toEqual(["\u001b"]);
  });

  it("is asked only of the CLIs that hand a prompt back", () => {
    expect(["claude", "opencode", "codex", null].map(takesBackStopped)).toEqual([true, true, false, false]);
  });
});
