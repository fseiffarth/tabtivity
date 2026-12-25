import { beforeEach, describe, expect, it, vi } from "vitest";

const screen = vi.hoisted(() => ({ rows: [] as string[], written: [] as string[], follow: true }));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (command: string) => (command === "local_tmux_screen" ? screen.rows.join("\n") : null)),
}));
vi.mock("../../lib/agents/paneKeys", () => ({
  typePaneKeys: vi.fn(async (_pty: string, keys: string[]) => {
    for (const key of keys) {
      screen.written.push(key);
      // The pane: ↓ moves the highlight, Enter leaves the dialog drawn (the
      // session is slow to take it down).
      if (key === "\x1b[B" && screen.follow) move(1);
    }
  }),
}));

import { _clearMobileAnswersForTest, answerTabQuestion, tabQuestions, type AnswerTarget } from "../../lib/mobileAnswer";

const RULE = "─".repeat(80);
const DASH = "╌".repeat(80);
const dialog = (command: string) => [
  RULE, " Bash command", " probe", DASH, ` ${command}`, DASH, " Do you want to proceed?",
  " ❯ 1. Yes", "   2. No", "", " Esc to cancel · Tab to amend",
];
function move(by: number) {
  const at = screen.rows.findIndex((row) => row.startsWith(" ❯ "));
  screen.rows[at] = `   ${screen.rows[at].slice(3)}`;
  screen.rows[at + by] = ` ❯ ${screen.rows[at + by].slice(3)}`;
}

let command = "touch a.txt";
let asking = true;
let allowed = true;
/** Runs while the phone's access is being asked for, keys still unsent. */
let onAccess: (() => void) | undefined;
const target: AnswerTarget = {
  ptyId: "p:agent-1",
  tmuxSession: "s-1",
  agentLabel: "Claude",
  asking: () => asking,
  transcript: async () => ({ available: true, truncated: false, entries: [], shells: [{ command, at: "2026-11-18T09:00:00.000Z" }] }),
  closed: () => (allowed ? null : "project_ineligible"),
  access: async () => {
    onAccess?.();
    return allowed ? null : "project_ineligible";
  },
};
const read = async () => (await tabQuestions([{ tmux_session: "s-1", status: "question" }], () => target))[0];

describe("answering a tab's question from the phone", () => {
  beforeEach(() => {
    _clearMobileAnswersForTest();
    command = "touch a.txt";
    asking = true;
    allowed = true;
    onAccess = undefined;
    Object.assign(screen, { rows: dialog(command), written: [], follow: true });
  });

  it("carries the question on the asking row, and none for another", async () => {
    expect(await read()).toMatchObject({ tmux_session: "s-1", command: "touch a.txt", options: ["Yes", "No"] });
    expect(await tabQuestions([{ tmux_session: "s-1", status: "working" }], () => target)).toEqual([]);
    asking = false;
    expect(await read()).toBeUndefined();
  });

  it("walks to the picked row and presses Enter there", async () => {
    const question = await read();
    expect(await answerTabQuestion(target, question.signature, 1)).toBe("answered");
    expect(screen.written).toEqual(["\x1b[B", "\r"]);
  });

  it("answers once for two taps or two phones, and hides the spent question", async () => {
    const { signature } = await read();
    expect(await answerTabQuestion(target, signature, 0)).toBe("answered");
    expect(await answerTabQuestion(target, signature, 0)).toBe("question_changed");
    expect(await answerTabQuestion(target, signature, 1)).toBe("question_changed");
    expect(screen.written).toEqual(["\r"]);
    expect(await read()).toBeUndefined();
  });

  it("types nothing for a stale signature, a gone dialog or an option it never offered", async () => {
    const { signature } = await read();
    command = "rm -rf build";
    screen.rows = dialog(command);
    expect(await answerTabQuestion(target, signature, 0)).toBe("question_changed");
    const now = await read();
    expect(await answerTabQuestion(target, now.signature, 7)).toBe("question_changed");
    screen.rows = ["● Done.", "", "❯ "];
    expect(await answerTabQuestion(target, now.signature, 0)).toBe("question_changed");
    expect(screen.written).toEqual([]);
  });

  it("holds Enter back while the highlight is not on the picked row", async () => {
    const { signature } = await read();
    screen.follow = false;
    expect(await answerTabQuestion(target, signature, 1)).toBe("question_changed");
    expect(screen.written).toEqual(["\x1b[B"]);
    // Nothing was answered, so it can be tried again.
    screen.follow = true;
    expect(await answerTabQuestion(target, signature, 1)).toBe("answered");
  });

  it("types nothing once access ends while the answer is on its way", async () => {
    const { signature } = await read();
    onAccess = () => { allowed = false; };
    expect(await answerTabQuestion(target, signature, 1)).toBe("project_ineligible");
    expect(screen.written).toEqual([]);
  });

  it("holds Enter back when access ends between the arrows and it", async () => {
    const { signature } = await read();
    let asked = 0;
    onAccess = () => { if ((asked += 1) === 2) allowed = false; };
    expect(await answerTabQuestion(target, signature, 1)).toBe("project_ineligible");
    expect(screen.written).toEqual(["\x1b[B"]);
  });

  it("leaves the question off a row switched off while its pane was read", async () => {
    let reads = 0;
    const closing: AnswerTarget = { ...target, transcript: async () => { reads += 1; allowed = false; return target.transcript(); } };
    expect(await tabQuestions([{ tmux_session: "s-1", status: "question" }], () => closing)).toEqual([]);
    expect(reads).toBe(1);
  });
});
