import { describe, expect, it } from "vitest";
import {
  inputBoxShown,
  readAgentList,
  readTasksDialog,
  rowMatches,
  sendToSubagent,
  subagentViewed,
  viewLabel,
  viewSession,
  viewSubagent,
  inputBoxText,
  type SubagentDriver,
} from "../../../mobile-web/src/terminal/subagentInput";

const FAST = { waitMs: 30, pollMs: 2 };
/** For walks that must read past torn frames: each poll can sleep a whole
 * timer tick (~16 ms on Windows), so 30 ms is only two reads there. A walk
 * that succeeds returns once the screen settles; only its fixed pause before
 * reading the view back (a third of the wait) grows. */
const TORN = { waitMs: 300, pollMs: 2 };
const RULE = "────────────────────────────────────────";

// Claude Code 2.1.287's footer, as captured with the list's cursor on Alpha.
const CAPTURED = [
  RULE,
  "❯ ",
  RULE,
  "  user@host:~/project",
  "  Enter to view · x to stop · ctrl+x ctrl+k to stop all agents",
  "  ● main",
  "❯ ◯ general-purpose  Alpha sleeper                                 6s · ↓ 24.1k tokens",
  "  ◯ general-purpose  Beta sleeper                                  7s · ↓ 24.1k tokens",
  "",
];

// Its `/tasks` dialog, as captured.
const TASKS = [
  "❯ /tasks",
  RULE,
  "  Background",
  "  1 active agent",
  "    Local agents (1)",
  "  ❯ ● Epsilon writer   running · Haiku 4.5",
  "    Completed (1)",
  "    ✔ Delta waiter     done · Haiku 4.5",
  "  ↑/↓ to select · Enter to view · f to foreground · x to stop · Esc to close",
];

type Agent = { kind: string; task: string; listed?: boolean; summary?: string };

/**
 * Claude Code's input box, footer and `/tasks`, as probed: ↓ crosses `pills`
 * before the agent list, ↑ on its first row leaves it, Enter views the row
 * under the cursor and keeps the keyboard in the list, Esc there hands it
 * back, `x` there stops the agent under the cursor, and typed text in the box
 * goes to the conversation viewed. Agents not `listed` are only in `/tasks`,
 * whose Enter views one and lists it again.
 */
function fakeClaude(agents: Agent[], pills = 1, torn = 0) {
  const state = {
    /** Reads still to come off a frame half drawn: the app reads xterm's
     * buffer between the chunks of a redraw. */
    tearing: 0,
    focus: "box" as "box" | "pill" | "list" | "tasks",
    pill: 0,
    cursor: 0,
    viewed: "main",
    sent: [] as { to: string; text: string }[],
    commands: [] as string[],
    stopped: [] as string[],
    escInBox: 0,
  };
  const listed = () => ["main", ...agents.filter((agent) => agent.listed !== false || agent.task === state.viewed).map((agent) => agent.task)];
  const kindOf = (task: string) => agents.find((agent) => agent.task === task)?.kind ?? "";
  const rows = () => {
    const whole = frame();
    if (state.tearing === 0) return whole;
    state.tearing -= 1;
    // Erased below the box's top rule, not yet drawn again.
    return whole.slice(0, 2);
  };
  const frame = () => {
    if (state.focus === "tasks") {
      return [
        "❯ /tasks",
        RULE,
        "  Background",
        ...agents.map((agent, index) => `  ${state.cursor === index ? "❯" : " "} ✔ ${agent.task}     done · Haiku 4.5`),
        "  ↑/↓ to select · Enter to view · x to stop · Esc to close",
      ];
    }
    const names = listed();
    return [
      state.viewed === "main" ? RULE : `────────────────────── ${state.viewed} ─`,
      "❯ ",
      RULE,
      "  status",
      ...(names.length < 2 ? [] : names.map((name, index) => {
        const mark = state.focus === "list" && state.cursor === index ? "❯" : " ";
        const dot = state.viewed === name ? "●" : "◯";
        const shown = agents.find((agent) => agent.task === name)?.summary ?? name;
        return index === 0 ? `${mark} ${dot} main` : `${mark} ${dot} ${kindOf(name)}  ${shown}     3s · ↓ 1k tokens`;
      })),
    ];
  };
  const key = async (k: string) => {
    state.tearing = torn;
    const names = listed();
    if (state.focus === "tasks") {
      if (k === "\u001b[B") state.cursor = Math.min(agents.length - 1, state.cursor + 1);
      else if (k === "\u001b[A") state.cursor = Math.max(0, state.cursor - 1);
      else if (k === "\r") { state.viewed = agents[state.cursor].task; state.focus = "box"; }
      else if (k === "\u001b") state.focus = "box";
      else if (k === "x") state.stopped.push(agents[state.cursor].task);
      return true;
    }
    if (state.focus === "list") {
      if (k === "\u001b[B") state.cursor = Math.min(names.length - 1, state.cursor + 1);
      else if (k === "\u001b[A") {
        if (state.cursor === 0) state.focus = pills > 0 ? "pill" : "box";
        else state.cursor -= 1;
      } else if (k === "\r") state.viewed = names[state.cursor];
      else if (k === "\u001b") state.focus = "box";
      else if (k === "x" && state.cursor > 0) state.stopped.push(names[state.cursor]);
      return true;
    }
    if (state.focus === "pill") {
      if (k === "\u001b[B") {
        if (state.pill + 1 < pills) state.pill += 1;
        else { state.focus = "list"; state.cursor = 0; }
      } else if (k === "\u001b[A") {
        if (state.pill === 0) state.focus = "box";
        else state.pill -= 1;
      }
      return true;
    }
    if (k === "\u001b[B" && names.length > 1) {
      if (pills > 0) { state.focus = "pill"; state.pill = 0; } else { state.focus = "list"; state.cursor = 0; }
    } else if (k === "\u001b") state.escInBox += 1;
    return true;
  };
  const typeText = (text: string) => async () => {
    if (state.focus === "list") {
      // What the footer would do with the message's keys.
      for (const ch of text) await key(ch);
      return true;
    }
    state.sent.push({ to: state.viewed, text });
    return true;
  };
  const command = async (text: string) => {
    if (state.focus !== "box") return false;
    state.commands.push(text);
    if (text === "/tasks") { state.focus = "tasks"; state.cursor = 0; }
    return true;
  };
  const driver = (text: string): SubagentDriver => ({ rows, key, command, type: typeText(text) });
  return { state, driver };
}

describe("readAgentList", () => {
  it("reads Claude Code's agent list under the input box", () => {
    expect(readAgentList(CAPTURED)).toEqual([
      { cursor: false, viewed: true, main: true, kind: "", task: "" },
      { cursor: true, viewed: false, main: false, kind: "general-purpose", task: "Alpha sleeper" },
      { cursor: false, viewed: false, main: false, kind: "general-purpose", task: "Beta sleeper" },
    ]);
  });

  it("reads past the rows that count the agents it has no room for", () => {
    const rows = [
      "  ● main",
      "  ↑ 2 more",
      "❯ ◯ general-purpose  Gamma                 6s · ↓ 1k tokens",
      "  ◯ Explore  Delta                         7s · ↓ 1k tokens",
      "  ↓ 3 more",
      "",
    ];
    expect(readAgentList(rows)?.map((row) => [row.main, row.cursor, row.task])).toEqual([
      [true, false, ""],
      [false, true, "Gamma"],
      [false, false, "Delta"],
    ]);
    expect(readAgentList(["  ↓ 3 more"])).toBeNull();
  });

  it("reads past the rows a list draws under its agents, indented past main's marker", () => {
    const rows = [
      "  ● main",
      "  ◯ general-purpose  Pause menu spike, localisation      50m 31s · ↓ 91.1k tokens",
      "                waiting on 1 shell · Pause menu spike, localisation · since 11:11",
      "  ◯ general-purpose  Waiting for imp_Grid4573.run.txt    50m 31s · ↓ 234.2k tokens",
      "",
    ];
    expect(readAgentList(rows)?.map((row) => [row.main, row.task])).toEqual([
      [true, ""],
      [false, "Pause menu spike, localisation"],
      [false, "Waiting for imp_Grid4573.run.txt"],
    ]);
    // Output indented under a `● main` it is not past is no list.
    expect(readAgentList(["    ● main", "    some output"])).toBeNull();
    expect(readAgentList(["  ● main", "plain output"])).toBeNull();
  });

  it("is null when the bottom of the screen is a dialog, not the list", () => {
    expect(readAgentList([" Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend"])).toBeNull();
    expect(readAgentList(["❯ ", "  ⏸ manual mode on"])).toBeNull();
    expect(readAgentList(TASKS)).toBeNull();
  });
});

describe("readTasksDialog", () => {
  it("reads the subagent rows of /tasks, its section titles aside", () => {
    expect(readTasksDialog(TASKS)).toEqual([
      { cursor: true, task: "Epsilon writer" },
      { cursor: false, task: "Delta waiter" },
    ]);
  });

  it("stops at 2.1.318's ▔ border, the transcript above it no rows", () => {
    expect(readTasksDialog([
      "● 2 background agents launched (↓ to manage)",
      "   ⎿  ◯ Sync resolver: change times",
      "● Agent \"Sync resolver: change times\" finished · 5m 22s",
      "  - Sync resolver: change times (a9ba82ac…) reported \"done.\"",
      "▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔",
      "   Background",
      "     Completed (2)",
      "   ❯ ✔ Diff viewer: parser + word highlights   done · Sonnet 5.5",
      "     ✔ Sync resolver: change times             done · Sonnet 5.5",
      "   ↑/↓ to select · Enter to view · Esc to close",
    ])).toEqual([
      { cursor: true, task: "Diff viewer: parser + word highlights" },
      { cursor: false, task: "Sync resolver: change times" },
    ]);
  });

  it("reads 2.1.341's lower-case footer (captured on 2.1.345)", () => {
    expect(readTasksDialog([
      "▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔",
      "  Background",
      "    Completed",
      "  ❯ ✔ probe   done · Sonnet 5.5",
      "      Earlier in this session (0)",
      "  ↑/↓ to navigate · enter to view · esc to close",
    ])).toEqual([{ cursor: true, task: "probe" }]);
  });

  it("reads the finished row of 2.1.351 and nothing of a running task's details (captured on 2.1.348 and 2.1.351)", () => {
    // A single running task: `/tasks` opens its details at once, with no list to read.
    expect(readTasksDialog([
      "▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔",
      "  probe",
      "  general-purpose · 14s · 110 tokens · 1 tool · Sonnet 5.5",
      "  Progress",
      "  › Bash(python3 -c 'import time; time.sleep(30)')",
      "  Prompt",
      "  STUB:CALL Bash {\"command\": \"python3 -c 'import time; time.sleep(30)'\", \"description\": \"probe\"}",
      "  ← to go back · x to stop · f to foreground · enter/space to close · esc to close",
    ])).toBeNull();
    // The same task once it finished: the list, its `Earlier in this session` line not a row.
    expect(readTasksDialog([
      "▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔",
      "  Background",
      "    Completed",
      "  ❯ ✔ probe   done · Sonnet 5.5",
      "      Earlier in this session (0)",
      "  ↑/↓ to navigate · enter to view · esc to close",
    ])).toEqual([{ cursor: true, task: "probe" }]);
  });

  it("is null when the bottom of the screen is anything else", () => {
    expect(readTasksDialog(CAPTURED)).toBeNull();
  });
});

describe("viewLabel", () => {
  it("reads the subagent viewed off the rule over the box", () => {
    expect(viewLabel([`──────── Theta long ─`, "❯ Message @general-purpose…", RULE, "  status"])).toBe("Theta long");
    expect(viewLabel(CAPTURED)).toBe("");
    expect(viewLabel(TASKS)).toBeNull();
  });
});

describe("inputBoxShown", () => {
  it("finds the box between its rules, and not a dialog's ❯ row", () => {
    expect(inputBoxShown(CAPTURED)).toBe(true);
    expect(inputBoxShown([" Do you want to proceed?", " ❯ 1. Yes", "   2. No"])).toBe(false);
    expect(inputBoxShown(TASKS)).toBe(false);
  });
});

describe("rowMatches", () => {
  const row = { cursor: false, viewed: false, main: false, kind: "Explore", task: "Map the backend" };
  it("matches the description and type, whitespace aside", () => {
    expect(rowMatches(row, { task: "Map the\nbackend", role: "Explore" })).toBe(true);
    expect(rowMatches(row, { task: "Map the backend", role: "general-purpose" })).toBe(false);
    expect(rowMatches(row, { task: "Map the frontend" })).toBe(false);
  });
  it("matches a row cut short by a narrow screen on what it still shows", () => {
    expect(rowMatches({ ...row, kind: "Expl…", task: "Map the b…" }, { task: "Map the backend", role: "Explore" })).toBe(true);
    expect(rowMatches({ ...row, task: "Map the f…" }, { task: "Map the backend" })).toBe(false);
  });
  it("never matches the session's own row", () => {
    expect(rowMatches({ ...row, main: true, kind: "", task: "" }, { task: "" })).toBe(false);
  });
});

describe("sendToSubagent", () => {
  const agents = [
    { kind: "general-purpose", task: "Alpha sleeper" },
    { kind: "general-purpose", task: "Beta sleeper" },
  ];

  it("types the message into the subagent's view, then views the session again", async () => {
    const { state, driver } = fakeClaude(agents, 2);
    const result = await sendToSubagent(driver("x marks the spot"), { task: "Beta sleeper", role: "general-purpose" }, FAST);
    expect(result).toEqual({ ok: true, backToMain: true });
    expect(state.sent).toEqual([{ to: "Beta sleeper", text: "x marks the spot" }]);
    // The footer gave the keyboard back before the message's `x`.
    expect(state.stopped).toEqual([]);
    expect(state.viewed).toBe("main");
    expect(state.focus).toBe("box");
    expect(state.escInBox).toBe(0);
    expect(state.commands).toEqual([]);
  });

  it("goes straight into a list with no pills before it", async () => {
    const { state, driver } = fakeClaude(agents, 0);
    expect(await sendToSubagent(driver("hi"), { task: "Alpha sleeper" }, FAST)).toEqual({ ok: true, backToMain: true });
    expect(state.sent).toEqual([{ to: "Alpha sleeper", text: "hi" }]);
  });

  it("finds a subagent whose row prints a summary by the label over its view", async () => {
    const { state, driver } = fakeClaude([
      { kind: "general-purpose", task: "Alpha sleeper", summary: "Running tests" },
      { kind: "Explore", task: "Map the backend", summary: "Reading files" },
      { kind: "general-purpose", task: "Theta long", summary: "Writing numbers.py script" },
    ]);
    expect(await sendToSubagent(driver("stop"), { task: "Theta long", role: "general-purpose" }, FAST)).toEqual({ ok: true, backToMain: true });
    expect(state.sent).toEqual([{ to: "Theta long", text: "stop" }]);
    expect(state.viewed).toBe("main");
    expect(state.commands).toEqual([]);
    expect(state.stopped).toEqual([]);
  });

  it("reads past frames half drawn, never taking one for where a key landed", async () => {
    const summaries = [
      { kind: "general-purpose", task: "Alpha sleeper", summary: "Running tests" },
      { kind: "general-purpose", task: "Theta long", summary: "Writing numbers.py script" },
    ];
    for (const [task, torn] of [["Alpha sleeper", 1], ["Theta long", 2], ["Theta long", 4]] as const) {
      const { state, driver } = fakeClaude(summaries, 1, torn);
      expect(await sendToSubagent(driver("stop"), { task, role: "general-purpose" }, TORN)).toEqual({ ok: true, backToMain: true });
      expect(state.sent).toEqual([{ to: task, text: "stop" }]);
      expect(state.viewed).toBe("main");
      expect(state.focus).toBe("box");
      expect(state.commands).toEqual([]);
      expect(state.stopped).toEqual([]);
      expect(state.escInBox).toBe(0);
    }
  });

  it("opens a finished background subagent from /tasks", async () => {
    for (const torn of [0, 2]) {
      const { state, driver } = fakeClaude([agents[0], { kind: "general-purpose", task: "Delta waiter", listed: false }], 1, torn);
      expect(await sendToSubagent(driver("one more thing"), { task: "Delta waiter", role: "general-purpose" }, TORN)).toEqual({ ok: true, backToMain: true });
      expect(state.commands).toEqual(["/tasks"]);
      expect(state.sent).toEqual([{ to: "Delta waiter", text: "one more thing" }]);
      expect(state.viewed).toBe("main");
      expect(state.stopped).toEqual([]);
      expect(state.escInBox).toBe(0);
    }
  });

  it("closes /tasks and types nothing for a subagent it does not list either", async () => {
    const { state, driver } = fakeClaude(agents);
    expect(await sendToSubagent(driver("hi"), { task: "Gamma counter" }, FAST)).toEqual({ ok: false, reason: "not_listed" });
    expect(state.sent).toEqual([]);
    expect(state.focus).toBe("box");
    expect(state.escInBox).toBe(0);
  });

  it("types nothing when two rows read the same", async () => {
    const { state, driver } = fakeClaude([...agents, agents[0]]);
    expect(await sendToSubagent(driver("hi"), { task: "Alpha sleeper" }, FAST)).toEqual({ ok: false, reason: "ambiguous" });
    expect(state.sent).toEqual([]);
  });

  it("types nothing, not even /tasks, while a dialog holds the bottom of the screen", async () => {
    const keys: string[] = [];
    const driver: SubagentDriver = {
      rows: () => [" Do you want to proceed?", " ❯ 1. Yes", "   2. No"],
      key: async (k) => { keys.push(k); return true; },
      command: async (k) => { keys.push(k); return true; },
      type: async () => { throw new Error("typed"); },
    };
    expect(await sendToSubagent(driver, { task: "Alpha sleeper" }, FAST)).toEqual({ ok: false, reason: "not_opened" });
    expect(keys).toEqual([]);
  });

  it("walks back up out of the pills when the list never takes the cursor", async () => {
    const { state, driver } = fakeClaude(agents, 9);
    expect(await sendToSubagent(driver("hi"), { task: "Alpha sleeper" }, FAST)).toEqual({ ok: false, reason: "not_opened" });
    expect(state.focus).toBe("box");
    expect(state.sent).toEqual([]);
  });

  it("stops without typing when Enter does not view the row", async () => {
    const { state, driver } = fakeClaude(agents);
    const real = driver("hi");
    const stuck: SubagentDriver = { ...real, key: async (k) => (k === "\r" ? true : real.key(k)) };
    expect(await sendToSubagent(stuck, { task: "Beta sleeper" }, FAST)).toEqual({ ok: false, reason: "not_opened" });
    expect(state.sent).toEqual([]);
    expect(state.focus).toBe("box");
    expect(state.escInBox).toBe(0);
  });
});

describe("viewSession", () => {
  it("views the session again when the TUI was left on a subagent, never pressing Esc in the box", async () => {
    const claude = fakeClaude([{ kind: "general-purpose", task: "Alpha sleeper" }]);
    claude.state.viewed = "Alpha sleeper";
    expect(subagentViewed(claude.driver("").rows())).toBe(true);
    expect(await viewSession(claude.driver(""), FAST)).toBe(true);
    expect(claude.state.viewed).toBe("main");
    expect(claude.state.focus).toBe("box");
    expect(claude.state.escInBox).toBe(0);
    expect(claude.state.stopped).toEqual([]);
    expect(subagentViewed(claude.driver("").rows())).toBe(false);
  });

  it("presses nothing while the session is the one viewed", async () => {
    const claude = fakeClaude([{ kind: "general-purpose", task: "Alpha sleeper" }]);
    let keys = 0;
    const driver = claude.driver("");
    expect(await viewSession({ rows: driver.rows, key: async (k) => { keys += 1; return driver.key(k); } }, FAST)).toBe(true);
    expect(keys).toBe(0);
  });

  it("refuses when no input box is on screen to walk from", async () => {
    const rows = ["  Do you want to proceed?", "  ● main", "  ◯ general-purpose  Alpha sleeper     3s · ↓ 1k tokens"];
    // Not a list at the bottom of a box: the subagent's view, under a dialog.
    const viewed = ["  ◯ main", "  ● general-purpose  Alpha sleeper     3s · ↓ 1k tokens"];
    expect(await viewSession({ rows: () => rows, key: async () => true }, FAST)).toBe(true);
    let keys = 0;
    expect(await viewSession({ rows: () => viewed, key: async () => { keys += 1; return true; } }, FAST)).toBe(false);
    expect(keys).toBe(0);
  });
});

describe("viewSubagent", () => {
  const agents = [
    { kind: "general-purpose", task: "Alpha sleeper" },
    { kind: "general-purpose", task: "Beta sleeper" },
  ];

  it("leaves the TUI on the subagent the chat had open, the keyboard back in the box", async () => {
    const { state, driver } = fakeClaude(agents, 2);
    expect(await viewSubagent(driver(""), { task: "Beta sleeper", role: "general-purpose" }, FAST)).toBeNull();
    expect(state.viewed).toBe("Beta sleeper");
    expect(state.focus).toBe("box");
    expect(state.sent).toEqual([]);
    expect(state.commands).toEqual([]);
    expect(state.escInBox).toBe(0);
    expect(state.stopped).toEqual([]);
  });

  it("presses nothing while that subagent is already the one viewed", async () => {
    const { state, driver } = fakeClaude(agents);
    state.viewed = "Alpha sleeper";
    const real = driver("");
    let keys = 0;
    expect(await viewSubagent({ ...real, key: async (k) => { keys += 1; return real.key(k); } }, { task: "Alpha sleeper" }, FAST)).toBeNull();
    expect(keys).toBe(0);
  });

  it("opens one the list no longer holds from /tasks, but only from an empty box", async () => {
    const finished = [agents[0], { kind: "general-purpose", task: "Delta waiter", listed: false }];
    const empty = fakeClaude(finished);
    expect(await viewSubagent(empty.driver(""), { task: "Delta waiter" }, FAST)).toBeNull();
    expect(empty.state.commands).toEqual(["/tasks"]);
    expect(empty.state.viewed).toBe("Delta waiter");

    const typed = fakeClaude(finished);
    const real = typed.driver("");
    const rows = () => real.rows().map((row) => (row === "❯ " ? "❯ half a thought" : row));
    expect(inputBoxText(rows())).toBe("half a thought");
    expect(await viewSubagent({ ...real, rows }, { task: "Delta waiter" }, FAST)).toBe("not_listed");
    expect(typed.state.commands).toEqual([]);
    expect(typed.state.viewed).toBe("main");
    expect(typed.state.focus).toBe("box");
  });

  it("presses nothing while a dialog holds the bottom of the screen", async () => {
    const keys: string[] = [];
    const driver = {
      rows: () => [" Do you want to proceed?", " ❯ 1. Yes", "   2. No"],
      key: async (k: string) => { keys.push(k); return true; },
      command: async (k: string) => { keys.push(k); return true; },
    };
    expect(await viewSubagent(driver, { task: "Alpha sleeper" }, FAST)).toBe("not_opened");
    expect(keys).toEqual([]);
  });
});
