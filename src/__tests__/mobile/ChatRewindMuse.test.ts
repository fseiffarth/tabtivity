import { describe, expect, it } from "vitest";
import { museRewind, museRewindConfirm, museRewindPicker, museShows } from "../../../mobile-web/src/terminal/rewind/muse";

const FAST = { waitMs: 25, pollMs: 1 };
const DOWN = "\u001b[B";
const HOME = "\u001b[H";
const ESC = "\u001b";
const CTRL_C = "\u0003";
const BRANCHED = "  • You're continuing from this point in a new conversation";

interface Options {
  width?: number;
  height?: number;
  draft?: string;
  /** What the empty box says. */
  tip?: string;
  working?: boolean;
  /** Prompts Muse will not go back to. */
  blocked?: string[];
  /** This version has no such command. */
  unknown?: boolean;
  /** The page after the picker. */
  confirm?: string[];
  /** Downs that are lost. */
  deaf?: boolean;
  /** Reads the loading screen lasts; Infinity: it never opens. */
  loading?: number;
}

/** Muse 1.5.1's screens as `scripts/verify-cli/muse/rewind.py` captured them
 * at 120, 60 and 42 columns. */
function fakeMuse(prompts: string[], options: Options = {}) {
  const { width = 120, height = 30 } = options;
  const state = { prompts: [...prompts], screen: "box" as "box" | "list" | "confirm", box: options.draft ?? "", notice: "", branched: false, loading: 0, at: 0, first: 0, keys: [] as string[] };
  const room = height - 3;
  const isBlocked = (prompt: string) => !!options.blocked?.includes(prompt);
  const newest = () => [...state.prompts].reverse();
  const oneLine = (prompt: string) => {
    const text = [...prompt].length > 1000 ? `[Pasted Content ${[...prompt].length} chars]` : prompt.replace(/\s+/gu, " ").trim();
    return text.length > width - 9 ? `${text.slice(0, width - 10)}…` : text;
  };
  const list = () => ["", "Rewind conversation", "",
    ...newest().slice(state.first, state.first + room).map((prompt, index) =>
      `${state.first + index === state.at ? "⟩" : " "} ${oneLine(prompt)}  ${isBlocked(prompt) ? "Blocked" : "Exact"}`),
    ...(isBlocked(newest()[state.at]) ? ["", "Cannot rewind: retained history cannot be replayed safely"] : [])];
  const confirm = () => ["", "Rewind conversation", "",
    ...(options.confirm ?? [...(width < 60 ? ["Creates a new conversation branch. Your", "files stay unchanged."] : ["Creates a new conversation branch. Your files stay unchanged."]),
      "", "⟩ Rewind conversation", "  Never mind"])];
  const box = () => {
    const rule = "─".repeat(width);
    const menu = state.box === "/rewind" ? [options.unknown ? "  ↵ Send as prompt    No slash command named /rewind" : "  /rewind  Rewind conversation to an earlier input"] : [];
    const text = state.box || (options.tip ?? "").slice(0, width - 4);
    const loading = state.loading > 0;
    const chat = loading ? [""] : [...state.prompts.flatMap((prompt) => [...prompt.split("\n").map((line, index) => `${index ? "  " : "❯ "}${line}`), "", "◆ echo", ""]), ...(state.branched ? [BRANCHED, ""] : [])];
    const all = [...chat, ...(options.working ? ["◇ Thinking (4s · esc to interrupt)", ""] : []),
      rule, ...text.split("\n").map((line, index) => `${index ? "  " : "❯ "}${line}`.trimEnd()), ...menu, rule,
      `  echo · ~/work · Auto-review   ${loading ? "Loading rewind conversation..." : state.notice}`];
    const shown = all.slice(-height);
    return [...shown, ...Array<string>(height - shown.length).fill("")];
  };
  const press = (key: string) => {
    if (state.screen === "list") {
      const count = state.prompts.length;
      if (key === DOWN && !options.deaf) state.at = (state.at + 1) % count;
      else if (key === HOME) state.at = 0;
      else if (key === "\r" && !isBlocked(newest()[state.at])) state.screen = "confirm";
      else if (key === ESC) state.screen = "box";
      state.first = state.at < state.first ? state.at : Math.max(state.first, state.at - room + 1);
    } else if (state.screen === "confirm") {
      if (key === ESC) state.screen = "list";
      else if (key === "\r") {
        state.screen = "box";
        [state.box] = state.prompts.splice(state.prompts.length - 1 - state.at);
        state.branched = true;
        state.loading = options.loading ?? 3;
      }
    } else if (state.loading > 0) {
      // What is typed while the branch loads is lost.
    } else if (key === "\r") {
      expect(state.box).toBe("/rewind");
      state.box = "";
      if (state.prompts.length === 0) state.notice = "nothing to rewind yet";
      else {
        state.screen = "list";
        state.at = Math.max(0, newest().findIndex((prompt) => !isBlocked(prompt)));
      }
    } else if (key === CTRL_C) {
      if (!state.box) throw new Error("a second Ctrl+C quits Muse");
      state.box = "";
      state.notice = "Draft cleared · press ↑ to restore";
    } else if (key === "\u007f") state.box = state.box.slice(0, -1);
    else if (key !== ESC) state.box += key;
  };
  return {
    state,
    rows: () => {
      if (state.screen === "list") return list();
      if (state.screen === "confirm") return confirm();
      const drawn = box();
      if (state.loading > 0) state.loading -= 1;
      return drawn;
    },
    key: async (key: string) => {
      state.keys.push(key);
      press(key);
      return true;
    },
  };
}

const LONG = "a long prompt whose words go on and on well past what any pane of ours shows on its one row for it, and then some";
const PASTE = Array.from({ length: 50 }, (_, index) => `größe ${index} of the pasted text`).join("\n");
const SENT = ["first of all", "same words", "one\ntwo lines\n\nfour", "same words", LONG, PASTE, "newest"];

const walk = (muse: ReturnType<typeof fakeMuse>, sent: string[], at: number) =>
  museRewind!(muse, { text: sent[at], later: sent.slice(at + 1) }, FAST);

describe("Muse's /rewind walked for an edited message", () => {
  it.each([120, 60, 42])("goes back to before any prompt at %i columns", async (width) => {
    for (const at of SENT.keys()) {
      const muse = fakeMuse(SENT, { width });
      expect(await walk(muse, SENT, at)).toEqual({ ok: true });
      expect(muse.state).toMatchObject({ prompts: SENT.slice(0, at), box: "", screen: "box", loading: 0 });
      expect(muse.state.keys).toEqual(["/rewind", "\r", ...Array<string>(SENT.length - 1 - at).fill(DOWN), "\r", "\r", CTRL_C]);
    }
  });

  it("scrolls a short picker, past the same words twice", async () => {
    const sent = Array.from({ length: 25 }, (_, index) => ([9, 10, 11].includes(index) ? "the same" : `prompt ${index}`));
    for (const at of [10, 0]) {
      const muse = fakeMuse(sent, { height: 16 });
      expect(await walk(muse, sent, at)).toEqual({ ok: true });
      expect(muse.state.prompts).toEqual(sent.slice(0, at));
    }
  });

  it("clears a prompt taller than the pane", async () => {
    const sent = ["before", Array.from({ length: 60 }, (_, index) => `line ${index}`).join("\n"), "after"];
    const muse = fakeMuse(sent, { height: 20 });
    expect(await walk(muse, sent, 1)).toEqual({ ok: true });
    expect(muse.state).toMatchObject({ prompts: ["before"], box: "" });
  });

  it("takes the box's tip for an empty box, cut on a narrow pane too", async () => {
    for (const width of [120, 42]) {
      const muse = fakeMuse(["one"], { width, tip: "Type @ to search and insert workspace file paths" });
      expect(await walk(muse, ["one"], 0)).toEqual({ ok: true });
    }
  });

  it("presses nothing while a turn runs or a draft stands in the box", async () => {
    for (const options of [{ working: true }, { draft: "a draft" }]) {
      const muse = fakeMuse(["one"], options);
      expect(await walk(muse, ["one"], 0)).toEqual({ ok: false, reason: "busy" });
      expect(muse.state.keys).toEqual([]);
    }
  });

  it("backs out when the picker does not hold the prompt at its place", async () => {
    const sent = ["one", "two", "three"];
    for (const target of [
      { text: "never said", later: ["two", "three"] },
      { text: "one", later: ["three"] },
      { text: "one", later: ["zero", "two", "three"] },
      { text: "three", later: ["one", "two", "three"] },
    ]) {
      const muse = fakeMuse(sent);
      expect(await museRewind!(muse, target, FAST)).toEqual({ ok: false, reason: "not_found" });
      expect(muse.state).toMatchObject({ prompts: sent, screen: "box", box: "" });
    }
  });

  it("backs out when ↓ does not move, in a new session, and without the command", async () => {
    for (const [prompts, options, reason] of [
      [["one", "two"], { deaf: true }, "not_found"],
      [[], {}, "not_found"],
      [["one", "two"], { unknown: true }, "not_offered"],
    ] as const) {
      const muse = fakeMuse([...prompts], options);
      expect(await museRewind!(muse, { text: "one", later: ["two"] }, FAST)).toEqual({ ok: false, reason });
      expect(muse.state).toMatchObject({ prompts, screen: "box", box: "" });
    }
  });

  it("passes blocked prompts, and goes back to none", async () => {
    const sent = ["one", "two", "three", "four"];
    const muse = fakeMuse(sent, { blocked: ["three", "four"] });
    expect(await walk(muse, sent, 1)).toEqual({ ok: true });
    expect(muse.state.prompts).toEqual(["one"]);
    const refused = fakeMuse(sent, { blocked: ["three", "four"] });
    expect(await walk(refused, sent, 2)).toEqual({ ok: false, reason: "not_offered" });
    expect(refused.state).toMatchObject({ prompts: sent, screen: "box", box: "" });
  });

  it("confirms only the page that says files stay, its cursor on going back", async () => {
    for (const confirm of [
      ["Restores your files too.", "", "⟩ Rewind conversation", "  Never mind"],
      ["Creates a new conversation branch. Your files stay unchanged.", "", "  Rewind conversation", "⟩ Never mind"],
      ["2 tasks are running.", "", "⟩ Keep running", "  Stop tasks", "  Cancel rewind"],
      ["Make the terminal taller to choose an action."],
    ]) {
      const muse = fakeMuse(["one", "two"], { confirm });
      expect(await walk(muse, ["one", "two"], 0)).toEqual({ ok: false, reason: "not_offered" });
      expect(muse.state).toMatchObject({ prompts: ["one", "two"], screen: "box", box: "" });
    }
  });

  it("is stuck when the branch never loads, and does not clear its box", async () => {
    const muse = fakeMuse(["one"], { loading: Infinity });
    expect(await walk(muse, ["one"], 0)).toEqual({ ok: false, reason: "stuck" });
    expect(muse.state.keys).not.toContain(CTRL_C);
  });

  it("compares a row with a prompt whatever was wrapped, cut or pasted", () => {
    expect(museShows("one two lines four", "one\ntwo lines\n\nfour")).toBe(true);
    expect(museShows("one two", "one\ntwo lines")).toBe(false);
    expect(museShows("one two…", "one\ntwo lines")).toBe(true);
    expect(museShows("and so on…", "and so on…")).toBe(true);
    expect(museShows("look: [Pasted Content 5 chars] now", "look: a b c now")).toBe(true);
    expect(museShows("look: [Pasted Content 5 chars] now", "look: a b c d now")).toBe(false);
    expect(museShows("[Pasted Content 7000 chars]", "x".repeat(6000))).toBe(true);
    expect(museShows("[Pasted Content 1474 chars]", "two")).toBe(false);
  });

  it("reads neither page off a chat that quotes it", () => {
    const quoted = ["❯ what is this", "", "Rewind conversation", "", "⟩ one  Exact", "─".repeat(40), "❯", "─".repeat(40), "  echo"];
    expect(museRewindPicker(quoted)).toBeNull();
    expect(museRewindConfirm(quoted)).toBe(false);
  });
});
