import { describe, expect, it } from "vitest";
import { copilotRewind } from "../../../mobile-web/src/terminal/rewind/copilot";

const FAST = { waitMs: 20, pollMs: 1 };
const DOWN = "\u001b[B";
const ESC = "\u001b";

/** One walk on 1.0.129 at 60 columns, key by key, as captured: what the screen
 * settled on after each, from the panel or the box down. */
const CAPTURED: readonly { key?: string; rows: string[] }[] = [
  { rows: [
    "────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────",
    " Interactive · Manual Approval · / commands            stub",
  ] },
  { key: "/rewind", rows: [
    "────────────────────────────────────────────────────────────",
    "❯ /rewind",
    "────────────────────────────────────────────────────────────",
    " Interactive · Manual Approval · /help show help       stub",
  ] },
  { key: "\r", rows: [
    "╭──────────────────────────────────────────────────────────╮",
    "│ Rewind to a previous point                               │",
    "│                                                          │",
    "│ ❯  5. edited multiline (just now)                        │",
    "│    4. the same words (just now)                          │",
    "│    3. STUB:CALL create {\"path\": \"/tmp… (+1 −0, just now) │",
    "│    2. the same words (just now)                          │",
    "│    1. the first prompt (just now)                        │",
    "│                                                          │",
    "│ ↑↓ Navigate · Enter Select · Esc Cancel                  │",
    "╰──────────────────────────────────────────────────────────╯",
  ] },
  { key: "\u001b[B", rows: [
    "╭──────────────────────────────────────────────────────────╮",
    "│ Rewind to a previous point                               │",
    "│                                                          │",
    "│    5. edited multiline (just now)                        │",
    "│ ❯  4. the same words (just now)                          │",
    "│    3. STUB:CALL create {\"path\": \"/tmp… (+1 −0, just now) │",
    "│    2. the same words (just now)                          │",
    "│    1. the first prompt (just now)                        │",
    "│                                                          │",
    "│ ↑↓ Navigate · Enter Select · Esc Cancel                  │",
    "╰──────────────────────────────────────────────────────────╯",
  ] },
  { key: "\r", rows: [
    "╭──────────────────────────────────────────────────────────╮",
    "│ Rewind turn 4                                            │",
    "│ the same words                                           │",
    "│                                                          │",
    "│ ❯ Conversation only   Files left untouched               │",
    "│   Conversation + files   No file changes to restore      │",
    "│   Cancel                                                 │",
    "│                                                          │",
    "│ ↑↓ Navigate · Enter Confirm · Esc Back                   │",
    "╰──────────────────────────────────────────────────────────╯",
  ] },
  { key: "\r", rows: [
    "────────────────────────────────────────────────────────────",
    "❯ the same words",
    "────────────────────────────────────────────────────────────",
    " Interactive · Manual Approval · @ files/sessions · #… stub",
  ] },
  { key: "\u0015", rows: [
    "────────────────────────────────────────────────────────────",
    "❯ the same words",
    "────────────────────────────────────────────────────────────",
    " Interactive · Manual Approval · @ files/sessions · #… stub",
  ] },
  { key: "\u007f", rows: [
    "────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────",
    " Interactive · Manual Approval · / commands            stub",
  ] },
];

type Screen = "box" | "list" | "turn";
interface Options {
  width?: number;
  /** The footer's left side in the idle box. */
  footer?: string;
  draft?: string;
  /** What `/rewind` prints in place of its picker; "" for nothing at all. */
  notice?: string;
  /** The row the turn dialog starts on. */
  action?: "Conversation only" | "Conversation + files";
  /** The confirmed rewind never fills the box. */
  fails?: boolean;
  /** Downs that are lost. */
  deaf?: boolean;
}

/** Copilot 1.0.129's screens as `scripts/verify-cli/copilot/rewind.py`
 * captured them at 120, 60 and 42 columns: the box between its rules, the
 * picker's ten rows with their ages, the dialog whose rows wrap when narrow. */
function fakeCopilot(prompts: string[], options: Options = {}) {
  const width = options.width ?? 120;
  const state = { prompts: [...prompts], screen: "box" as Screen, box: options.draft ?? "", said: [] as string[], at: 0, first: 0, keys: [] as string[] };
  const cell = (text: string) => `│ ${text.padEnd(width - 4)} │`;
  const cut = (text: string, room: number) => (text.length > room ? `${text.slice(0, room - 1)}…` : text);
  const firstLine = (prompt: string) => prompt.split("\n")[0];
  const framed = (rows: string[]) => [" stub answer done".padEnd(width - 1) + "┃", `╭${"─".repeat(width - 2)}╮`, ...rows.map(cell), `╰${"─".repeat(width - 2)}╯`];
  const list = () => {
    const newest = [...state.prompts].reverse();
    const shown = newest.slice(state.first, state.first + 10).map((prompt, index) => {
      const at = state.first + index;
      const age = at % 2 ? " (+1 −0, just now)" : " (2m ago)";
      const lead = `${at === state.at ? "❯" : " "} ${String(newest.length - at).padStart(2)}. `;
      return lead + cut(firstLine(prompt), Math.min(48, width - 4 - lead.length - age.length)) + age;
    });
    const more = newest.length > 10 ? [`Showing ${state.first + 1}–${state.first + shown.length} of ${newest.length}`] : [];
    const hints = "↑↓ Navigate · Enter Select · Esc Cancel";
    return framed(["Rewind to a previous point", "", ...shown, ...more, "", ...(width < 44 ? ["↑↓ Navigate · Enter Select · Esc", "Cancel"] : [hints])]);
  };
  const turn = () => {
    const number = state.prompts.length - state.at;
    const rows = [["Conversation only", "Files left untouched"], ["Conversation + files", "Review and restore 1 file"]].flatMap(([label, about]) => {
      const lead = label === (options.action ?? "Conversation only") ? "❯ " : "  ";
      return width < 60 ? [lead + label, `  ${about}`] : [`${lead}${label}   ${about}`];
    });
    return framed([`Rewind turn ${number}`, cut(firstLine(state.prompts[number - 1]), Math.min(54, width - 4)), "", ...rows, "  Cancel", "", "↑↓ Navigate · Enter Confirm · Esc Back"]);
  };
  const box = () => {
    const lines = state.box.split("\n").slice(-18);
    return [
      ...state.said.map((said) => ` ● ${said}`),
      " ~/work [⎇ master%]",
      "─".repeat(width),
      ...lines.map((line, index) => `${index ? "  " : "❯ "}${line}`.trimEnd()),
      "─".repeat(width),
      ` ${options.footer ?? "Interactive · Manual Approval · / commands"}  stub`,
    ];
  };
  const press = (key: string) => {
    if (state.screen === "list") {
      const count = state.prompts.length;
      if (key === DOWN && !options.deaf) {
        state.at = (state.at + 1) % count;
        state.first = state.at === 0 ? 0 : Math.max(state.first, state.at - 9);
      } else if (key === "\r") state.screen = "turn";
      else if (key === ESC) state.screen = "box";
    } else if (state.screen === "turn") {
      if (key === ESC) state.screen = "list";
      else if (key === "\r") {
        state.screen = "box";
        if (options.fails) return;
        [state.box] = state.prompts.splice(state.prompts.length - 1 - state.at);
        state.said.push("Rewound the conversation. Your files were left unchanged.");
      }
    } else if (key === "\r") {
      expect(state.box).toBe("/rewind");
      state.box = "";
      if (options.notice !== undefined) state.said.push(...(options.notice ? [options.notice] : []));
      else state.screen = "list";
    } else if (key === "\u0015") {
      state.box = state.box.slice(0, state.box.lastIndexOf("\n") + 1);
    } else if (key === "\u007f") {
      state.box = state.box.slice(0, -1);
    } else {
      expect(key).toBe("/rewind");
      state.box += key;
    }
  };
  return {
    state,
    driver: {
      rows: () => (state.screen === "list" ? list() : state.screen === "turn" ? turn() : box()),
      key: async (key: string) => {
        state.keys.push(key);
        press(key);
        return true;
      },
    },
  };
}

const LONG = Array.from({ length: 40 }, (_, index) => `row ${index + 1} of a long prompt`).join("\n");
const CHAT = [
  "the first prompt", "the same words", "make a file in the folder the project keeps for them, please", "the same words",
  "first of three lines\nsecond line\n\nfourth line", LONG,
  ...Array.from({ length: 12 }, (_, index) => `filler number ${index + 1} with a first line long enough to be cut in the picker`),
];

async function walk(at: number, options: Options = {}, chat = CHAT) {
  const fake = fakeCopilot(chat, options);
  const result = await copilotRewind(fake.driver, { text: chat[at], later: chat.slice(at + 1) }, FAST);
  return { ...fake, result };
}

describe("copilotRewind", () => {
  it("walks the captured screens key by key", async () => {
    let at = 0;
    const key = async (pressed: string) => {
      at += 1;
      expect(pressed).toBe(CAPTURED[at].key);
      return true;
    };
    const target = { text: "the same words", later: ["edited multiline"] };
    expect(await copilotRewind({ rows: () => CAPTURED[at].rows, key }, target, FAST)).toEqual({ ok: true });
    expect(at).toBe(CAPTURED.length - 1);
  });

  for (const width of [120, 60, 42]) {
    it(`goes back to before any prompt at ${width} columns`, async () => {
      for (const [at] of CHAT.entries()) {
        const { state, result } = await walk(at, { width });
        expect(result, `prompt ${at}`).toEqual({ ok: true });
        expect(state.prompts).toEqual(CHAT.slice(0, at));
        expect(state).toMatchObject({ box: "", screen: "box" });
        // Ctrl+C would arm the exit, Esc Esc the picker.
        expect(state.keys).not.toContain("\u0003");
        expect(state.keys).not.toContain(ESC);
      }
    });
  }

  it("takes a prompt the transcript read cut short", async () => {
    const fake = fakeCopilot(["one", LONG, "three"]);
    expect(await copilotRewind(fake.driver, { text: LONG.slice(0, 200), cut: true, later: ["three"] }, FAST)).toEqual({ ok: true });
    expect(fake.state.prompts).toEqual(["one"]);
  });

  it("passes rows no prompt of the chat stands behind", async () => {
    const chat = ["one", "two", "[autopilot continuation]", "[Image]", "three"];
    const fake = fakeCopilot(chat);
    expect(await copilotRewind(fake.driver, { text: "two", later: ["", "three"] }, FAST)).toEqual({ ok: true });
    expect(fake.state.prompts).toEqual(["one"]);
  });

  it("presses nothing while a turn, a shell or a draft is up", async () => {
    for (const options of [
      { footer: "○ Working · 49 B ctrl+c interrupt" },
      { footer: "● Waiting for background shells · 65 B" },
      { footer: "ctrl+c again to exit" },
      { draft: "half a thought" },
    ]) {
      const { state, result } = await walk(3, options);
      expect(result).toEqual({ ok: false, reason: "busy" });
      expect(state.keys).toEqual([]);
    }
  });

  it("backs out with the conversation whole when the prompt is not where it should be", async () => {
    for (const target of [
      { text: "never sent", later: CHAT.slice(4) },
      // Its words are there, but not with these prompts after it.
      { text: "the same words", later: CHAT.slice(5) },
      { text: "the same words", later: ["never sent"] },
      { text: "older than the first", later: CHAT },
    ]) {
      const { state, driver } = fakeCopilot(CHAT);
      expect(await copilotRewind(driver, target, FAST)).toEqual({ ok: false, reason: "not_found" });
      expect(state).toMatchObject({ prompts: CHAT, box: "", screen: "box" });
    }
  });

  it("backs out when a key is lost or the dialog would restore files", async () => {
    for (const options of [{ deaf: true }, { action: "Conversation + files" as const }]) {
      const { state, result } = await walk(4, options);
      expect(result).toEqual({ ok: false, reason: "not_found" });
      expect(state).toMatchObject({ prompts: CHAT, box: "", screen: "box" });
    }
  });

  it("says why Copilot opened no picker", async () => {
    expect((await walk(1, { notice: "Nothing to rewind yet. Start a conversation first." })).result).toEqual({ ok: false, reason: "not_found" });
    expect((await walk(1, { notice: "Rewind isn't available while the session still has work in progress." })).result).toEqual({ ok: false, reason: "busy" });
    expect((await walk(1, { notice: "Rewind isn't available for remote-backed sessions." })).result).toEqual({ ok: false, reason: "not_offered" });
    // Silent: it may still come.
    expect((await walk(1, { notice: "" })).result).toEqual({ ok: false, reason: "stuck" });
  });

  it("is stuck when the confirmed rewind leaves no sign", async () => {
    expect((await walk(1, { fails: true })).result).toEqual({ ok: false, reason: "stuck" });
  });
});
