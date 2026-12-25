import { describe, expect, it } from "vitest";
import { claudeRewind } from "../../../mobile-web/src/terminal/rewind/claude";

const FAST = { waitMs: 40, pollMs: 1 };
const RULE = "─".repeat(42);
const PAGE_TOP = "▔".repeat(42);
const HOOKS_HINT = "  ⏵⏵ auto mode on (shift+tab to cycle)";
const UP = "\u001b[A";
const DOWN = "\u001b[B";

interface Prompt { text: string; changed?: string }
interface Options {
  /** Rows of the pane: the default renderer cuts a taller page at its top,
   * the fullscreen one at its bottom. */
  height?: number;
  fullscreen?: boolean;
  /** Claude's dim suggestion in the empty box: typing replaces it. */
  suggestion?: string;
  draft?: string;
  /** Keys the CLI drops, by how often it has been pressed. */
  drops?: (key: string, state: State) => boolean;
  checkpoints?: boolean;
  /** Rows above the box while a turn runs. */
  busy?: boolean;
  labels?: string[];
  menu?: boolean;
  /** `/context` and its kind: recorded, without a row in the picker. */
  unlisted?: string[];
}

interface State {
  page: "box" | "picker" | "options" | "nothing";
  box: string;
  cursor: number;
  option: number;
  chat: Prompt[];
  code: "kept" | "restored";
  keys: string[];
}

function cut(text: string, width: number): string {
  const [line, ...more] = text.split("\n");
  if (line.length > width) return `${line.slice(0, width - 1)}…`;
  return more.length ? `${line}…` : line;
}

function wrapped(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => line.match(new RegExp(`.{1,${width}}`, "gu")) ?? [""]);
}

/** Claude Code 2.1.355 at 42 columns, its pages drawn as captured by
 * `scripts/verify-cli/claude/rewind.py` (inline42, full42, nockpt). */
function fakeClaude(prompts: (string | Prompt)[], options: Options = {}) {
  const state: State = {
    page: "box", box: options.draft ?? "", cursor: 0, option: 0, code: "kept", keys: [],
    chat: prompts.map((prompt) => (typeof prompt === "string" ? { text: prompt } : prompt)),
  };
  const checkpoints = options.checkpoints ?? true;
  const listed = () => state.chat.filter((prompt) => !options.unlisted?.includes(prompt.text));
  const labels = () => options.labels ?? [
    ...(changed() ? ["Restore code and conversation", "Restore conversation", "Restore code"] : ["Restore conversation"]),
    "Summarize from here", "Summarize up to here", "Never mind",
  ];
  const changed = () => listed().slice(state.cursor).some((prompt) => prompt.changed);
  const chatRows = () => state.chat.flatMap((prompt) => [
    ...wrapped(prompt.text, 38).map((line, index) => `${index ? "  " : "❯ "}${line}`), "", "● stub answer done", "", "✻ Baked for 0s · done 7:36", "",
  ]);
  const box = () => {
    const lines = state.box ? wrapped(state.box, 38) : [options.suggestion ?? ""];
    const typed = state.box.startsWith("/rewind") && options.menu !== false;
    return [
      ...(options.busy ? ["✢ Noodling… (4s · ↓ 10 tokens)"] : []),
      RULE, ...lines.map((line, index) => `${index ? "  " : "❯\u00a0"}${line}`), RULE,
      ...(typed ? ["  ❯ /rewind         Restore earlier", "                    code, conversation,…"] : [HOOKS_HINT]),
    ];
  };
  const picker = () => {
    const rows = [...listed().map((prompt) => [cut(prompt.text, 32), checkpoints ? prompt.changed ?? "No code changes" : ""]), ["(current)", ""]];
    const from = Math.max(0, Math.min(state.cursor - 1, rows.length - 4));
    const below = rows.length - from - 4;
    return [
      "  Rewind", "",
      ...(checkpoints ? ["  Restore the code and/or conversation", "  to the point before…"] : ["  Restore the conversation to the point", "  before…"]), "",
      ...(from ? [`    ↑ ${from} more`] : []),
      ...rows.slice(from, from + 4).flatMap(([text, note], index) => [`  ${from + index === state.cursor ? "❯" : " "} ${text}`, `    ${note}`.trimEnd(), ""]),
      ...(below > 0 ? [`    ↓ ${below} more`] : []), "",
      `  enter to ${checkpoints ? "continue" : "restore"} · esc to cancel`,
    ];
  };
  const optionsPage = () => {
    const quoted = wrapped(listed()[state.cursor].text, 36);
    const code = changed() && labels()[state.option].includes("code") ? ["  The code will be restored -1 in", "  made.txt."] : ["  The code will be unchanged."];
    return [
      "  Rewind", "", "  Restore to the point before you sent", "  this message:", "",
      ...quoted.slice(0, 3).map((line, index) => `  │ ${line}${index === 2 && quoted.length > 3 ? "…" : ""}`), "  │ (8s ago)", "",
      "  The conversation goes back to before", "  this message.", ...code, "",
      ...labels().map((label, index) => `  ${index === state.option ? "❯" : " "} ${index + 1}. ${label}`), "",
      ...(changed() ? ["  ⚠ Restored files go back whole, losing", "  later changes by anyone. Bash changes", "  to other files are not undone.", ""] : []),
      "  enter to confirm · esc to go back",
    ];
  };
  const rows = () => {
    const height = options.height ?? 60;
    if (state.page === "box") {
      const drawn = [...chatRows(), ...box()].slice(-height);
      return [...drawn, ...Array<string>(height - drawn.length).fill("")];
    }
    const top = options.fullscreen ? PAGE_TOP : RULE;
    const own = [top, ...(state.page === "picker" ? picker() : state.page === "options" ? optionsPage() : ["  Rewind", "", "  Nothing to rewind to yet.", "", "  esc to cancel"])];
    if (options.fullscreen && own.length > height) return own.slice(0, height);
    return [...chatRows(), ...own].slice(-height);
  };
  const goBack = () => {
    const target = listed()[state.cursor];
    state.chat = state.chat.slice(0, state.chat.indexOf(target));
    state.box = target.text;
    state.page = "box";
  };
  const press = (key: string) => {
    if (state.page === "box") {
      if (key === "\r") {
        if (state.box === "/rewind") {
          state.box = "";
          state.page = listed().length ? "picker" : "nothing";
          state.cursor = listed().length;
        } else if (state.box) {
          state.chat.push({ text: state.box });
          state.box = "";
        }
      } else if (key === UP) state.box = state.chat[state.chat.length - 1]?.text ?? "";
      else if (key === "\u007f") state.box = state.box.slice(0, -1);
      else if (key === "\u0015") {
        // One drawn row, or the line break before it.
        if (state.box.endsWith("\n")) state.box = state.box.slice(0, -1);
        else state.box = state.box.slice(0, state.box.length - (wrapped(state.box, 38).pop()?.length ?? 0));
      } else if (!key.startsWith("\u001b")) state.box += key;
    } else if (state.page === "picker") {
      if (key === UP) state.cursor = Math.max(0, state.cursor - 1);
      else if (key === "\u001b") state.page = "box";
      else if (key === "\r") {
        if (state.cursor === listed().length) state.page = "box";
        else if (checkpoints) [state.page, state.option] = ["options", 0];
        else goBack();
      }
    } else if (state.page === "options") {
      if (key === DOWN) state.option = Math.min(labels().length - 1, state.option + 1);
      else if (key === "\u001b") state.page = "picker";
      else if (key === "\r") {
        const label = labels()[state.option];
        if (label === "Restore code and conversation" || label === "Restore code") state.code = "restored";
        if (label.includes("onversation")) goBack();
      }
    } else if (key === "\u001b") state.page = "box";
  };
  const key = async (pressed: string) => {
    state.keys.push(pressed);
    if (!options.drops?.(pressed, state)) press(pressed);
    return true;
  };
  return { state, rows, key };
}

const walk = (claude: ReturnType<typeof fakeClaude>, text: string, later: string[]) => {
  if (!claudeRewind) throw new Error("no walk");
  return claudeRewind(claude, { text, later }, FAST);
};
const texts = (claude: ReturnType<typeof fakeClaude>) => claude.state.chat.map((prompt) => prompt.text);

describe("Claude's /rewind walked from the chat", () => {
  it("goes back to before the prompt and leaves the box empty", async () => {
    const claude = fakeClaude(["first", "second", "third"]);
    expect(await walk(claude, "second", ["third"])).toEqual({ ok: true });
    expect(texts(claude)).toEqual(["first"]);
    expect(claude.state).toMatchObject({ page: "box", box: "", code: "kept" });
  });

  it("goes back to the first and to the newest prompt", async () => {
    const first = fakeClaude(["first", "second"]);
    expect(await walk(first, "first", ["second"])).toEqual({ ok: true });
    expect(texts(first)).toEqual([]);
    const newest = fakeClaude(["first", "second"]);
    expect(await walk(newest, "second", [])).toEqual({ ok: true });
    expect(texts(newest)).toEqual(["first"]);
  });

  it("restores the conversation only when files changed since", async () => {
    const claude = fakeClaude(["first", { text: "write it", changed: "made.txt +1" }, "third"]);
    expect(await walk(claude, "first", ["write it", "third"])).toEqual({ ok: true });
    expect(claude.state.code).toBe("kept");
    expect(claude.state.keys.filter((key) => key === DOWN)).toHaveLength(1);
  });

  it.each([{ height: 20 }, { height: 20, fullscreen: true }])("reads the options of a page the pane cuts: %o", async (size) => {
    const claude = fakeClaude(["first", { text: "write it", changed: "made.txt +1" }], size);
    expect(await walk(claude, "write it", [])).toEqual({ ok: true });
    expect(claude.state.code).toBe("kept");
    expect(texts(claude)).toEqual(["first"]);
  });

  it("tells prompts of the same words apart by their place", async () => {
    const claude = fakeClaude(["same", "between", "same", "same", "end"]);
    expect(await walk(claude, "same", ["same", "end"])).toEqual({ ok: true });
    expect(texts(claude)).toEqual(["same", "between"]);
  });

  it("scrolls the picker to a prompt far back", async () => {
    const prompts = Array.from({ length: 30 }, (_, index) => `prompt number ${index}`);
    const claude = fakeClaude(prompts);
    expect(await walk(claude, prompts[1], prompts.slice(2))).toEqual({ ok: true });
    expect(texts(claude)).toEqual([prompts[0]]);
  });

  it("empties the box of a multi-line prompt and of one taller than the pane", async () => {
    const lines = "line one\nline two\n\nline four";
    const long = Array.from({ length: 300 }, (_, index) => `word${index}`).join(" ");
    const claude = fakeClaude(["first", lines, long, "last"], { height: 24 });
    expect(await walk(claude, long, ["last"])).toEqual({ ok: true });
    expect(claude.state.box).toBe("");
    expect(await walk(claude, lines, [])).toEqual({ ok: true });
    expect(claude.state.box).toBe("");
    expect(texts(claude)).toEqual(["first"]);
  });

  it("steps over commands the picker lists or leaves out", async () => {
    const claude = fakeClaude(["first", "/context", "/effort high", "! echo hello", "last"], { unlisted: ["/context"] });
    expect(await walk(claude, "first", ["/context", "/effort high", "! echo hello", "last"])).toEqual({ ok: true });
    const unknown = fakeClaude(["first", "/simplify", "last"]);
    expect(await walk(unknown, "first", ["last"])).toEqual({ ok: true });
  });

  it("goes back at once where checkpoints are off", async () => {
    const claude = fakeClaude(["first", "second"], { checkpoints: false });
    expect(await walk(claude, "first", ["second"])).toEqual({ ok: true });
    expect(claude.state.keys.filter((key) => key === "\r")).toHaveLength(2);
    expect(claude.state.box).toBe("");
  });

  it("takes a dim suggestion for an empty box, and leaves a draft alone", async () => {
    const suggested = fakeClaude(["first", "second"], { suggestion: "run the tests" });
    expect(await walk(suggested, "second", [])).toEqual({ ok: true });
    const drafted = fakeClaude(["first", "second"], { draft: "my own words" });
    expect(await walk(drafted, "second", [])).toEqual({ ok: false, reason: "busy" });
    expect(drafted.state.box).toBe("my own words");
    expect(texts(drafted)).toEqual(["first", "second"]);
  });

  it("presses nothing while a turn runs", async () => {
    const claude = fakeClaude(["first", "second"], { busy: true });
    expect(await walk(claude, "first", ["second"])).toEqual({ ok: false, reason: "busy" });
    expect(claude.state.keys).toEqual([]);
  });

  it.each([
    ["words it never had", "never said", ["second"]],
    ["the wrong place", "first", []],
    ["prompts after it that differ", "first", ["other"]],
    ["a prompt from before a compact", "gone", ["first", "second"]],
  ])("backs out on %s", async (_, text, later) => {
    const claude = fakeClaude(["first", "second"]);
    expect(await walk(claude, text, later)).toEqual({ ok: false, reason: "not_found" });
    expect(texts(claude)).toEqual(["first", "second"]);
    expect(claude.state).toMatchObject({ page: "box", box: "" });
  });

  it("does not take a longer prompt with the same start for the target", async () => {
    const start = "a prompt long enough to be cut in the picker ".repeat(2);
    const claude = fakeClaude([`${start}one way`, "last"]);
    expect(await walk(claude, `${start}another way`, ["last"])).toEqual({ ok: false, reason: "not_found" });
    expect(claude.state).toMatchObject({ page: "box", box: "" });
    expect(texts(claude)).toHaveLength(2);
  });

  it("never sends recalled input after an Enter Claude dropped", async () => {
    const claude = fakeClaude(["first", "second"], { drops: (key) => key === "\r" });
    expect(await walk(claude, "first", ["second"])).toEqual({ ok: false, reason: "busy" });
    expect(claude.state.keys).not.toContain(UP);
    expect(claude.state).toMatchObject({ page: "box", box: "" });
  });

  it("says so when there is no such command or no conversation-only row", async () => {
    const old = fakeClaude(["first", "second"], { menu: false });
    expect(await walk(old, "second", [])).toEqual({ ok: false, reason: "not_offered" });
    expect(old.state.keys).not.toContain("\r");
    expect(old.state.box).toBe("");
    const other = fakeClaude(["first", "second"], { labels: ["Restore code and conversation", "Never mind"] });
    expect(await walk(other, "second", [])).toEqual({ ok: false, reason: "not_offered" });
    expect(other.state).toMatchObject({ page: "box", box: "", code: "kept" });
    expect(texts(other)).toEqual(["first", "second"]);
  });

  it("finds nothing in an empty session", async () => {
    const claude = fakeClaude([]);
    expect(await walk(claude, "first", [])).toEqual({ ok: false, reason: "not_found" });
    expect(claude.state.page).toBe("box");
  });

  it("is stuck when the last Enter shows no prompt back in the box", async () => {
    let enters = 0;
    const claude = fakeClaude(["first", "second"], { drops: (key) => key === "\r" && ++enters === 3 });
    expect(await walk(claude, "second", [])).toEqual({ ok: false, reason: "stuck" });
    expect(texts(claude)).toEqual(["first", "second"]);
  });
});
