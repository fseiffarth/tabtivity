/**
 * Stopping one OpenCode subagent through the full TUI's panel
 * (`mobile-web/src/terminal/openCodeSubagents.ts`). The fake pane behaves as
 * OpenCode 2.5.0 did under `scripts/verify-cli/opencode/subagent_stop.py`:
 * ctrl+x ↓ opens the panel on Terminals with the top row selected, ← walks
 * the tabs, ctrl+d interrupts the selected row, Esc closes it.
 */
import { describe, expect, it } from "vitest";

import { openCodeSubagentIndex, openCodeSubagentPanel, stopOpenCodeSubagent, stopOpenCodeSubagents } from "../../../mobile-web/src/terminal/openCodeSubagents";

const FOOTER = "  ~/work:develop                                                             ↓ 2 subagents · 110 (0%)  ctrl+p commands";
const MINI_FOOTER = "↓ 2 subagents · Build · stub · 110 (0%) · Ollama (local) · ctrl+p menu";
const TABS = ["terminals", "shell", "subagents"] as const;

/** OpenCode's full TUI as far as the panel goes. */
class FakeTui {
  open = false;
  tab = 0;
  selected = 0;
  leader = false;
  keys: string[] = [];
  constructor(public running: string[], public footer = FOOTER) {}

  rows(): string[] {
    const chat = ["  ┃  STUB:SEQ subagent …", "     stub answer done"];
    if (!this.open) return [...chat, "  ┃  Build · stub Ollama (local)", this.footer];
    const tab = TABS[this.tab];
    const body = tab === "subagents"
      ? (this.running.length ? this.running.map((row) => `  ┃  ${row.padEnd(100)}Running`) : ["  ┃  No active subagents"])
      : tab === "shell" ? ["  ┃  No shell commands"] : ["  ┃  + New terminal"];
    const hint = tab === "subagents"
      ? `  ┃  ${this.running.length ? "interrupt ctrl+d  " : ""}show inactive ctrl+a  tabs ←/→`
      : "  ┃  tabs ←/→";
    return [...chat, `  ┃  Subagents  Shell  Terminals${" ".repeat(81)}esc`, "  ┃", ...body, "  ┃", hint];
  }

  async key(key: string): Promise<boolean> {
    this.keys.push(key);
    if (this.leader) {
      this.leader = false;
      if (key === "\u001b[B" && this.footer === FOOTER) {
        this.open = true;
        this.tab = 0;
        this.selected = 0;
      }
      return true;
    }
    if (key === "\u0018") this.leader = true;
    else if (key === "\u001b") this.open = false;
    else if (this.open && key === "\u001b[D") this.tab = (this.tab + 1) % TABS.length;
    else if (this.open && key === "\u001b[B" && TABS[this.tab] === "subagents") this.selected = Math.min(this.selected + 1, this.running.length - 1);
    else if (this.open && key === "\u0004" && TABS[this.tab] === "subagents") {
      this.running.splice(this.selected, 1);
      this.selected = Math.min(this.selected, Math.max(0, this.running.length - 1));
    }
    return true;
  }
}

const driver = (tui: FakeTui) => ({ rows: () => tui.rows(), key: (key: string) => tui.key(key) });
const FAST = { waitMs: 300, pollMs: 10 };

describe("OpenCode's subagent panel", () => {
  it("reads the Subagents tab's rows, and no rows from the other tabs", () => {
    const tui = new FakeTui(["General: child1", "General: child0"]);
    tui.open = true;
    expect(openCodeSubagentPanel(tui.rows())).toEqual({ tab: "other", rows: [] });
    tui.tab = 2;
    expect(openCodeSubagentPanel(tui.rows())).toEqual({
      tab: "subagents",
      rows: [{ label: "General: child1", state: "Running" }, { label: "General: child0", state: "Running" }],
    });
    tui.running = [];
    expect(openCodeSubagentPanel(tui.rows())).toEqual({ tab: "subagents", rows: [] });
    tui.open = false;
    expect(openCodeSubagentPanel(tui.rows())).toBeNull();
  });

  it("finds a subagent by its agent and task, a cut description too, never one of two alike", () => {
    const rows = [
      { label: "General: Search Bonn practice websites", state: "Running" },
      { label: "Explore: Map the repo and every one of its…", state: "Running" },
      { label: "General: twin", state: "Running" },
      { label: "General: twin", state: "Running" },
    ];
    expect(openCodeSubagentIndex(rows, { role: "general", task: "Search  Bonn practice websites" })).toBe(0);
    expect(openCodeSubagentIndex(rows, { role: "explore", task: "Map the repo and every one of its folders" })).toBe(1);
    expect(openCodeSubagentIndex(rows, { role: "explore", task: "Search Bonn practice websites" })).toBeNull();
    expect(openCodeSubagentIndex(rows, { role: "general", task: "twin" })).toBeNull();
  });
});

describe("stopping an OpenCode subagent", () => {
  it("opens the panel, walks to Subagents and the row, interrupts it and closes the panel", async () => {
    const tui = new FakeTui(["General: child2", "General: child1", "General: child0"]);
    expect(await stopOpenCodeSubagent(driver(tui), { role: "general", task: "child1" }, FAST)).toBe("stopped");
    expect(tui.running).toEqual(["General: child2", "General: child0"]);
    expect(tui.open).toBe(false);
  });

  it("presses nothing in mini, whose footer is not the full TUI's", async () => {
    const tui = new FakeTui(["General: child0"], MINI_FOOTER);
    expect(await stopOpenCodeSubagent(driver(tui), { role: "general", task: "child0" }, FAST)).toBe("no_panel");
    expect(tui.keys).toEqual([]);
  });

  it("never presses ctrl+d for a subagent the panel does not list", async () => {
    const tui = new FakeTui(["General: child0"]);
    expect(await stopOpenCodeSubagent(driver(tui), { role: "general", task: "gone" }, FAST)).toBe("not_listed");
    expect(tui.keys).not.toContain("\u0004");
    expect(tui.running).toEqual(["General: child0"]);
    expect(tui.open).toBe(false);
  });

  it("reopens a panel left open, whose selection is not known", async () => {
    const tui = new FakeTui(["General: child1", "General: child0"]);
    tui.open = true;
    tui.tab = 2;
    tui.selected = 1;
    expect(await stopOpenCodeSubagent(driver(tui), { role: "general", task: "child1" }, FAST)).toBe("stopped");
    expect(tui.running).toEqual(["General: child0"]);
  });

  it("stops several, one walk each", async () => {
    const tui = new FakeTui(["General: child1", "General: child0"]);
    const results = await stopOpenCodeSubagents(driver(tui), [{ role: "general", task: "child0" }, { role: "general", task: "child1" }], FAST);
    expect(results).toEqual(["stopped", "stopped"]);
    expect(tui.running).toEqual([]);
  });
});
