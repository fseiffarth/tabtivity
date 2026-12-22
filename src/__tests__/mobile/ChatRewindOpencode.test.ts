import { describe, expect, it } from "vitest";
import { openCodeBoxReset } from "../../../mobile-web/src/terminal/composer";
import { openCodeRewind } from "../../../mobile-web/src/terminal/rewind/opencode";
import type { RewindTarget } from "../../../mobile-web/src/terminal/rewind";

const FAST = { waitMs: 12, pollMs: 1 };
const ENTER = "\r";
const ESC = "\u001b";
const DOWN = "\u001b[B";
const RESET = openCodeBoxReset();
const walk = openCodeRewind!;

/** The input box of a 42-column pane below its first rows. */
const BOX = [" ┃", " ┃ stub", ` ╹${"▀".repeat(39)}`, " ~/work:master                   110 (0%)"];

const LONG = "a very long prompt that goes on about nothing at all until it is wider than any dialog can show it "
  + "in one row of the picker, and then some more words";
const MADE = 'STUB:CALL write {"path":"made.txt","content":"by agent"}';
const KEPT = 'STUB:CALL write {"path":"kept.txt","content":"changed by agent"}';

/** One walk on 2.6.6 at 42 columns, key by key, as captured (its top rows cut):
 * to the older of two `same words`, in a list that scrolls. */
const CAPTURED: readonly { key?: string; frames: string[][] }[] = [
  { frames: [
    [
      "",
      "    stub answer done",
      "",
      "    Build · stub · 996ms · 140.8 tok/s",
      "",
      " ┃",
      " ┃  newest prompt",
      " ┃",
      "",
      "    stub answer done",
      "",
      "    Build · stub · 381ms · 192.3 tok/s",
      "",
      " ┃",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: "/timeline", frames: [
    [
      "",
      "    stub answer done",
      "",
      "    Build · stub · 996ms · 140.8 tok/s",
      "",
      " ┃",
      " ┃  newest prompt",
      " ┃",
      "",
      "    stub answer done",
      "",
      "    Build · stub · 381ms · 192.3 tok/s",
      " ┃ /timeline     Jump to message        ┃",
      " ┃",
      " ┃ /timeline",
      ...BOX,
    ],
  ] },
  { key: ENTER, frames: [
    [
      "",
      "    stub answer done",
      "",
      "     Search timeline              esc",
      "",
      " ┃   newest prompt            7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      "     same words               7:54 AM",
      "",
      "",
      " ┃",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: ESC, frames: [
    [
      "",
      "    stub answer done",
      "",
      "    Build · stub · 996ms · 140.8 tok/s",
      "",
      " ┃",
      " ┃  newest prompt",
      " ┃",
      "",
      "    stub answer done",
      "",
      "    Build · stub · 381ms · 192.3 tok/s",
      "",
      " ┃",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: "/fork", frames: [
    [
      "",
      "    stub answer done",
      "",
      "    Build · stub · 996ms · 140.8 tok/s",
      "",
      " ┃",
      " ┃  newest prompt",
      " ┃",
      "",
      "    stub answer done",
      "",
      "    Build · stub · 381ms · 192.3 tok/s",
      " ┃ /fork         Fork session           ┃",
      " ┃",
      " ┃ /fork",
      ...BOX,
    ],
  ] },
  { key: ENTER, frames: [
    [
      "",
      "    stub answer done",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      " ┃ ▪ Full session",
      "     newest prompt            7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: DOWN, frames: [
    [
      "",
      "    stub answer done",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      "   ▪ Full session",
      " ┃   newest prompt            7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: DOWN, frames: [
    [
      " ┃",
      "",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      "   ▪ Full session",
      "     newest prompt            7:54 AM",
      " ┃   STUB:CALL write {\"path\": 7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: DOWN, frames: [
    [
      " ┃",
      "",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      "   ▪ Full session",
      "     newest prompt            7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      " ┃   STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: DOWN, frames: [
    [
      " ┃  wider than any dialog can show it",
      " ┃  in one row of the picker, and then",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      "     newest prompt            7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      " ┃   a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      "     same words               7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: DOWN, frames: [
    [
      " ┃",
      "",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      " ┃   line one line two        7:54 AM",
      "     same words               7:54 AM",
      "     same words               7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: DOWN, frames: [
    [
      "",
      "    stub answer done",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      " ┃   same words               7:54 AM",
      "     same words               7:54 AM",
      "     say ALPHA                7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: DOWN, frames: [
    [
      "",
      "    stub answer done",
      "",
      "     Fork session                 esc",
      "",
      "     Search",
      "",
      "     STUB:CALL write {\"path\": 7:54 AM",
      "     a very long prompt that  7:54 AM",
      "     line one line two        7:54 AM",
      "     same words               7:54 AM",
      " ┃   same words               7:54 AM",
      "     say ALPHA                7:54 AM",
      "",
      " ┃",
      ...BOX,
    ],
  ] },
  { key: ENTER, frames: [
    [
      "",
      "    stub answer done",
      "",
      "     Fork session                 esc",
      "",
      "     ⠋ Forking session…",
      "",
      " ┃",
      "",
      "    stub answer done",
      "",
      "    Build · stub · 586ms · 400.0 tok/s",
      "                         Jump to latest ↓",
      " ┃",
      " ┃",
      ...BOX,
    ],
    [
      " ┃",
      "",
      "    stub answer done",
      "",
      "    Build · stub · 1.1s · 277.8 tok/s",
      "",
      "    ◈ Fork notice",
      "",
      "",
      "",
      "",
      "",
      "",
      " ┃",
      " ┃ same words",
      ...BOX,
    ],
  ] },
  { key: RESET, frames: [
    [
      " ┃",
      "",
      "    stub answer done",
      "",
      "    Build · stub · 1.1s · 277.8 tok/s",
      "",
      "    ◈ Fork notice",
      "",
      "",
      "",
      "",
      "",
      "",
      " ┃",
      " ┃",
      ...BOX,
    ],
  ] },
];

function replay(captured: typeof CAPTURED) {
  let at = 0;
  let read = 0;
  const wrong: string[] = [];
  return {
    wrong,
    done: () => at === captured.length - 1,
    driver: {
      rows: () => {
        const { frames } = captured[at];
        read += 1;
        return frames[Math.min(read - 1, frames.length - 1)];
      },
      key: async (key: string) => {
        if (captured[at + 1]?.key === key) at += 1;
        else wrong.push(key);
        read = 0;
        return true;
      },
    },
  };
}

interface Session {
  /** The prompts its picker lists, oldest first. */
  prompts: string[];
  /** How many of them are loaded until `/timeline` has been up. */
  loaded?: number;
  /** The fork fails: the dialog closes, an error toast shows. */
  forkFails?: boolean;
  /** What the pane ignores. */
  deaf?: string[];
  /** Down skips a row. */
  skips?: boolean;
  time?: string;
}

/** The full TUI at 120 columns, drawn as captured, its keys as probed. */
class FakeTui {
  box = "";
  dialog: "fork" | "timeline" | null = null;
  cursor = 0;
  keys: string[] = [];
  forkedFrom: number | null = null;
  constructor(private readonly session: Session) {}

  private list(): string[] {
    const { prompts, loaded = prompts.length } = this.session;
    return prompts.slice(prompts.length - loaded).reverse();
  }

  private row(text: string, lit: boolean, mark = "  "): string {
    const line = text.replace(/\n/gu, " ");
    const label = line.length > 61 ? `${line.slice(0, 60)}…` : line;
    const time = mark === "  " ? this.session.time ?? "7:24 AM" : "";
    return `  ┃  words of th${lit ? "┃" : " "} ${mark}${label.padEnd(80 - time.length)}${time}    row behind`;
  }

  rows = (): string[] => {
    const rows = ["", "  ┃", "  ┃  say ALPHA one", "  ┃", "", "     stub answer done", ""];
    if (this.dialog === "timeline") {
      rows.push(`     stub answer    ${"Search timeline".padEnd(77)}esc`, "", ...this.list().map((text, at) => this.row(text, at === this.cursor)), "");
    } else if (this.dialog === "fork") {
      const listed = [this.row("Full session", this.cursor === 0, "▪ "), ...this.list().map((text, at) => this.row(text, at + 1 === this.cursor))];
      const top = Math.max(0, Math.min(this.cursor - 4, listed.length - 9));
      rows.push(`     stub answer    ${"Fork session".padEnd(77)}esc`, "", "                    Search", "", ...listed.slice(top, top + 9), "");
    }
    const command = this.box === "/fork" ? "/fork         Fork session" : this.box === "/timeline" ? "/timeline     Jump to message" : null;
    rows.push(command ? `  ┃ ${command.padEnd(113)}┃` : "", "  ┃", ...(this.box || " ").split("\n").map((line) => `  ┃  ${line}`.trimEnd()), "  ┃");
    return [...rows, "  ┃  Build · stub Ollama (local)", `  ╹${"▀".repeat(115)}`, "  ~/work:master      110 (0%)  ctrl+p commands", ""];
  };

  key = async (key: string): Promise<boolean> => {
    this.keys.push(key);
    if (this.session.deaf?.includes(key)) return true;
    if (this.dialog) {
      const size = this.list().length + (this.dialog === "fork" ? 1 : 0);
      if (key === ESC) this.dialog = null;
      else if (key === DOWN) this.cursor = (this.cursor + (this.session.skips ? 2 : 1)) % size;
      else if (key === ENTER) {
        if (this.dialog === "timeline") throw new Error("Enter in /timeline leads to Revert");
        this.dialog = null;
        if (!this.session.forkFails) {
          this.forkedFrom = this.session.prompts.length - this.cursor;
          this.box = this.session.prompts[this.forkedFrom] ?? "";
        }
      }
    } else if (key === ENTER) {
      if (this.box === "/timeline") this.session.loaded = undefined;
      if (this.box !== "/timeline" && this.box !== "/fork") throw new Error(`sent: ${this.box}`);
      this.dialog = this.box === "/fork" ? "fork" : "timeline";
      this.cursor = 0;
      this.box = "";
    } else if (key === RESET) {
      this.box = this.box.split("\n").slice(0, -33).join("\n");
    } else {
      this.box += key;
    }
    return true;
  };
}

const target = (prompts: readonly string[], at: number): RewindTarget => ({ text: prompts[at], later: prompts.slice(at + 1) });

describe("OpenCode's way back to an earlier prompt", () => {
  it("walks the captured screens to the older of two prompts alike", async () => {
    const tui = replay(CAPTURED);
    const prompts = ["say ALPHA", "same words", "same words", "line one\nline two", LONG, MADE, KEPT, "newest prompt"];
    expect(await walk(tui.driver, target(prompts, 1), { waitMs: 60, pollMs: 1 })).toEqual({ ok: true });
    expect(tui.wrong).toEqual([]);
    expect(tui.done()).toBe(true);
  });

  const PROMPTS = ["first", "same", "same", "one\ntwo", LONG, ...Array.from({ length: 12 }, (_, n) => `prompt ${n}`), "newest"];

  it.each([0, 1, 2, 3, 4, 9, PROMPTS.length - 1])("forks before prompt %i and leaves the box empty", async (at) => {
    const tui = new FakeTui({ prompts: PROMPTS });
    expect(await walk(tui, target(PROMPTS, at), FAST)).toEqual({ ok: true });
    expect(tui.forkedFrom).toBe(at);
    expect(tui.box).toBe("");
  });

  it("loads a resumed session's older prompts before it looks for one", async () => {
    const tui = new FakeTui({ prompts: PROMPTS, loaded: 3 });
    expect(await walk(tui, target(PROMPTS, 0), FAST)).toEqual({ ok: true });
    expect(tui.forkedFrom).toBe(0);
  });

  it("empties a prompt taller than one reset", async () => {
    const prompts = [Array.from({ length: 70 }, (_, n) => `line ${n}`).join("\n"), "newest"];
    const tui = new FakeTui({ prompts });
    expect(await walk(tui, target(prompts, 0), FAST)).toEqual({ ok: true });
    expect(tui.box).toBe("");
  });

  it("reads a 24-hour time, a picture's chip and a prompt of a picture alone", async () => {
    const tui = new FakeTui({ prompts: ["look [Image 1]", "", "newest"], time: "07:24" });
    expect(await walk(tui, { text: "look", later: ["newest"] }, FAST)).toEqual({ ok: true });
    expect(tui.forkedFrom).toBe(0);
  });

  it("knows a prompt the transcript cut short by its start", async () => {
    const tui = new FakeTui({ prompts: [LONG, "newest"] });
    expect(await walk(tui, { text: LONG.slice(0, 90), cut: true, later: ["newest"] }, FAST)).toEqual({ ok: true });
  });

  it.each<[string, Session, RewindTarget]>([
    ["is not listed", { prompts: PROMPTS }, { text: "never said", later: PROMPTS.slice(4) }],
    ["only starts like the one listed", { prompts: ["same words", "newest"] }, { text: "same words and more", later: ["newest"] }],
    ["has other prompts after it than listed", { prompts: PROMPTS }, { text: "same", later: ["same", "newest"] }],
    ["is passed by a cursor that skips", { prompts: PROMPTS, skips: true }, target(PROMPTS, 9)],
    ["cannot be reached by a cursor that stands", { prompts: PROMPTS, deaf: [DOWN] }, target(PROMPTS, 9)],
    ["cannot be forked at", { prompts: PROMPTS, forkFails: true }, target(PROMPTS, 9)],
  ])("backs out to the empty box when the prompt %s", async (_, session, wanted) => {
    const tui = new FakeTui(session);
    expect(await walk(tui, wanted, FAST)).toEqual({ ok: false, reason: "not_found" });
    expect(tui.forkedFrom).toBeNull();
    expect([tui.dialog, tui.box]).toEqual([null, ""]);
  });

  it("says so when it cannot get back to the box", async () => {
    const tui = new FakeTui({ prompts: PROMPTS, deaf: [ESC] });
    expect(await walk(tui, target(PROMPTS, 9), FAST)).toEqual({ ok: false, reason: "stuck" });
    expect(tui.forkedFrom).toBeNull();
  });

  it("says so when the prompt put back cannot be taken out of the box", async () => {
    const tui = new FakeTui({ prompts: PROMPTS, deaf: [RESET] });
    expect(await walk(tui, target(PROMPTS, 9), FAST)).toEqual({ ok: false, reason: "stuck" });
  });

  it.each([
    ["a turn runs", (rows: string[]) => rows.map((row) => row.replace("~/work:master", "■■■ esc interrupt"))],
    ["the box holds a draft", (rows: string[]) => rows.map((row, at) => (at === rows.length - 6 ? "  ┃  a draft" : row))],
    ["a dialog is up", (rows: string[]) => ["     Connect a provider                    esc", ...rows]],
    ["the box is in shell mode", (rows: string[]) => rows.map((row) => row.replace("Build · stub Ollama (local)", "Shell"))],
    ["a permission is asked in place of the box", () => ["  ┃  △ Permission required", "  ┃", "  ┃   Allow once   Always allow   Reject    enter confirm"]],
    ["mini is at work", () => ["┃", "🯦 esc interrupt · Build · stub · Ollama (local) · ctrl+p menu"]],
  ])("presses nothing while %s", async (_, screen) => {
    const tui = new FakeTui({ prompts: PROMPTS });
    const driver = { rows: () => screen(tui.rows()), key: tui.key };
    expect(await walk(driver, target(PROMPTS, 9), FAST)).toEqual({ ok: false, reason: "busy" });
    expect(tui.keys).toEqual([]);
  });

  it("is not offered in mini, which has no such command", async () => {
    const keys: string[] = [];
    const rows = ["› newest", "", "stub answer done", "", "┃", "", "Build · stub · 110 (0%) · Ollama (local) · ctrl+p menu", ""];
    const driver = { rows: () => rows, key: async (key: string) => { keys.push(key); return true; } };
    expect(await walk(driver, target(PROMPTS, 9), FAST)).toEqual({ ok: false, reason: "not_offered" });
    expect(keys).toEqual([]);
  });
});
