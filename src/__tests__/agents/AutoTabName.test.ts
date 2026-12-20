import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));

import {
  AUTO_TAB_NAME_MAX,
  firstPromptTabName,
  isResumeLaunch,
  promptTabName,
  tabDisplayLabel,
  tabTaskName,
  withAutoLabel,
} from "../../lib/agents/autoTabName";
import { _resetAutoTabNamesForTest, noteAutoNameRoll, startAutoTabNames } from "../../stores/agents/autoTabNames";
import { agentTabLabel, useAgentModelsStore } from "../../stores/agents/agentModels";
import { envName } from "../../lib/brand";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { duplicateSpec, restoreSavedTab } from "../../stores/tabs/tabEntries";
import { AGENT_CLI_ROWS } from "../../lib/agents/agentCliTable";
import type { Settings } from "../../types";

describe("promptTabName", () => {
  it("keeps a short prompt, trimmed of trailing punctuation", () => {
    expect(promptTabName("  Fix the   settings scrollbar.  ")).toBe("Fix the settings scrollbar");
  });

  it("cuts a long prompt at a word, with an ellipsis", () => {
    const name = promptTabName("Please refactor the terminal registry so that every hidden pane stops rendering")!;
    expect(name.endsWith("…")).toBe(true);
    expect(Array.from(name).length).toBeLessThanOrEqual(AUTO_TAB_NAME_MAX + 1);
    expect(name).toBe("Please refactor the terminal registry so…");
  });

  it("skips slash commands but names a goal", () => {
    expect(promptTabName("/model")).toBeNull();
    expect(promptTabName("/init")).toBeNull();
    expect(promptTabName("/goal ship the phone files view")).toBe("ship the phone files view");
  });

  it("drops attachment placeholders and leading quote marks", () => {
    expect(promptTabName("[Image #1] why is this red?")).toBe("why is this red");
    expect(promptTabName("> \"quoted task\"")).toBe("quoted task\"");
    expect(promptTabName("[Pasted text #1 +40 lines]")).toBeNull();
  });

  it("drops @ file mentions but keeps other @ words", () => {
    expect(promptTabName("@.cache/inbox/20261219-223152-clipboard.png put the project row on top"))
      .toBe("put the project row on top");
    expect(promptTabName("compare @src/a.ts with @docs/b.md please")).toBe("compare with please");
    expect(promptTabName("@AGENTS.md")).toBeNull();
    expect(promptTabName("ask @team about the release")).toBe("ask @team about the release");
    expect(promptTabName("mail me at me@example.org")).toBe("mail me at me@example.org");
  });

  it("names from the first prompt that holds a task", () => {
    expect(firstPromptTabName(["/model", "", "Add a toggle", "later"])).toBe("Add a toggle");
    expect(firstPromptTabName(["/clear"])).toBeNull();
  });
});

describe("withAutoLabel", () => {
  const spec: Omit<TabEntry, "key"> = { label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", args: ["--session-id", "x"] };

  it("arms a new agent conversation with its label", () => {
    expect(withAutoLabel("p1", spec).autoLabel).toBe("Claude");
  });

  it("leaves resumed, sign-in, Tabby and non-agent tabs alone, and keeps a carried label", () => {
    expect(isResumeLaunch(["--resume", "id"])).toBe(true);
    expect(isResumeLaunch(["resume", "--last"])).toBe(true);
    expect(withAutoLabel("p1", { ...spec, args: ["--resume", "x"] }).autoLabel).toBeUndefined();
    expect(withAutoLabel("p1", { ...spec, signIn: true }).autoLabel).toBeUndefined();
    expect(withAutoLabel("assistant", spec).autoLabel).toBeUndefined();
    expect(withAutoLabel("p1", { ...spec, kind: "shell" }).autoLabel).toBeUndefined();
    // The label names the CLI of a custom command, and of a local-model tab
    // whose driver is not known.
    expect(withAutoLabel("p1", { ...spec, cmd: "my-agent" }).autoLabel).toBeUndefined();
    expect(withAutoLabel("p1", { ...spec, cmd: "ollama", kind: "local_agent" }).autoLabel).toBeUndefined();
    expect(withAutoLabel("p1", { ...spec, autoLabel: "Old task", autoNamed: true }).autoLabel).toBe("Old task");
  });

  it("arms a local-model tab its driver's CLI runs, by its model label", () => {
    const local: Omit<TabEntry, "key"> = {
      label: "qwen3 · OpenCode", cmd: "ollama", args: ["launch", "opencode", "--model", "qwen3"], cwd: "/p",
      kind: "local_agent", localDriver: "opencode",
    };
    expect(withAutoLabel("p1", local).autoLabel).toBe("qwen3 · OpenCode");
    // Restored: the driver comes from the saved launch line.
    const saved = { ...local, localDriver: undefined, localLaunch: { driver: "opencode", model: "qwen3", args: [] } };
    expect(withAutoLabel("p1", saved).autoLabel).toBe("qwen3 · OpenCode");
    expect(withAutoLabel("p1", { ...local, cmd: "opencode", localDriver: undefined }).autoLabel).toBe("qwen3 · OpenCode");
    expect(withAutoLabel("p1", { ...local, localDriver: "no-such-cli" }).autoLabel).toBeUndefined();
  });

  it("is dropped by a duplicate and survives a restore, validated", () => {
    const tab = { ...spec, key: "agent-1", autoLabel: "Claude", autoNamed: true, taskName: "Task" } as TabEntry;
    const copy = duplicateSpec(tab);
    expect(copy.autoLabel).toBeUndefined();
    expect(copy.autoNamed).toBeUndefined();
    expect(copy.taskName).toBeUndefined();
    const ctx = { scope: "p1" } as Parameters<typeof restoreSavedTab>[1];
    const restored = restoreSavedTab({ key: "agent-1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", autoLabel: "Claude", autoNamed: true, taskName: "Task" }, ctx);
    expect(restored).toMatchObject({ label: "Claude", autoLabel: "Claude", autoNamed: true, taskName: "Task" });
    const planted = restoreSavedTab({ key: "agent-2", label: "x", cmd: "claude", cwd: "/p", kind: "agent", autoLabel: 5 as never, autoNamed: true, taskName: "t" }, ctx);
    expect(planted.autoLabel).toBeUndefined();
    expect(planted.autoNamed).toBeUndefined();
    expect(planted.taskName).toBeUndefined();
  });

  it("moves an earlier build's task label back off the tab", () => {
    const ctx = { scope: "p1" } as Parameters<typeof restoreSavedTab>[1];
    const old = restoreSavedTab({ key: "agent-1", label: "Task", cmd: "claude", cwd: "/p", kind: "agent", autoLabel: "Task", autoNamed: true }, ctx);
    expect(old).toMatchObject({ label: "Claude", autoLabel: "Claude", autoNamed: true, taskName: "Task" });
    // Renamed by the user since: left alone.
    const mine = restoreSavedTab({ key: "agent-2", label: "Mine", cmd: "claude", cwd: "/p", kind: "agent", autoLabel: "Task", autoNamed: true }, ctx);
    expect(mine).toMatchObject({ label: "Mine", autoLabel: "Task" });
    expect(mine.taskName).toBeUndefined();
  });

  it("shows the task name only while the tab holds the label it was given", () => {
    expect(tabTaskName({ label: "Claude", autoLabel: "Claude", taskName: "Task" })).toBe("Task");
    expect(tabTaskName({ label: "Mine", autoLabel: "Claude", taskName: "Task" })).toBeUndefined();
    expect(tabTaskName({ label: "Claude", autoLabel: "Claude" })).toBeUndefined();
  });

  it("the desktop strip shows the task name in place of the label until a rename", () => {
    expect(tabDisplayLabel({ label: "Claude", autoLabel: "Claude", taskName: "Task" })).toBe("Task");
    expect(tabDisplayLabel({ label: "Mine", autoLabel: "Claude", taskName: "Task" })).toBe("Mine");
    expect(tabDisplayLabel({ label: "Claude", autoLabel: "Claude" })).toBe("Claude");
  });
});

describe("autoTabNames", () => {
  const PTY = "p1:agent-1";
  let stop: () => void = () => {};

  function seed(extra: Partial<TabEntry> = {}): void {
    const tab = { key: "agent-1", kind: "agent", cmd: "claude", label: "Claude", cwd: "/p1", autoLabel: "Claude", ...extra } as TabEntry;
    useTabsStore.setState((state) => ({ tabsByScope: { ...state.tabsByScope, p1: [tab] } }));
  }
  const tab = () => useTabsStore.getState().tabsByScope.p1[0];
  const read = (prompts: string[]) =>
    useAgentModelsStore.setState({
      recentByTab: { [PTY]: prompts.map((text, i) => ({ text, at: `2026-11-03T10:0${i}:00Z` })) },
      promptByTab: prompts.length ? { [PTY]: prompts[prompts.length - 1] } : {},
    });

  beforeEach(() => {
    invokeMock.mockReset();
    _resetAutoTabNamesForTest();
    useAgentModelsStore.setState({ recentByTab: {}, promptByTab: {}, titleByTab: {} });
    useSettingsStore.setState({ settings: {} as Settings });
    stop = startAutoTabNames();
  });
  afterEach(() => stop());

  it("names the tab after its first prompt, once", () => {
    seed();
    read(["Fix the settings scrollbar"]);
    // The tab keeps its CLI's name; the task is kept apart (phone, hover card).
    expect(tab()).toMatchObject({ label: "Claude", autoLabel: "Claude", autoNamed: true, taskName: "Fix the settings scrollbar" });
    read(["Fix the settings scrollbar", "now the phone too"]);
    expect(tab().taskName).toBe("Fix the settings scrollbar");
  });

  it.each(AGENT_CLI_ROWS)("names $label on the phone from its first prompt", (cli) => {
    seed({ cmd: cli.bin, label: cli.label, autoLabel: cli.label });
    useAgentModelsStore.setState({ promptByTab: { [PTY]: "Fix settings" } });
    expect(tab()).toMatchObject({ label: cli.label, autoLabel: cli.label, taskName: "Fix settings", autoNamed: true });
  });

  it("a name read off the screen gives way to the transcript's first prompt, once", () => {
    seed({ cmd: "codex", label: "Codex", autoLabel: "Codex" });
    // Turn start: the transcript holds nothing yet, the screen echo read took a
    // CLI notice for the prompt.
    useAgentModelsStore.setState({ promptByTab: { [PTY]: "Watch now Don't ask again for 2026" } });
    expect(tab().taskName).toBe("Watch now Don't ask again for 2026");
    read(["how far is the core plan"]);
    expect(tab()).toMatchObject({ label: "Codex", taskName: "how far is the core plan", autoNamed: true });
    // From then on the name stays, as any transcript name does.
    read(["how far is the core plan", "make a new suggestion"]);
    useAgentModelsStore.setState({ recentByTab: {}, promptByTab: { [PTY]: "something else on screen" } });
    expect(tab().taskName).toBe("how far is the core plan");
  });

  it("a screen-read name the user replaced stays replaced", () => {
    seed({ cmd: "codex", label: "Codex", autoLabel: "Codex" });
    useAgentModelsStore.setState({ promptByTab: { [PTY]: "Watch now" } });
    useTabsStore.setState((state) => ({ tabsByScope: { ...state.tabsByScope, p1: [{ ...tab(), label: "Mine" }] } }));
    read(["the real prompt"]);
    expect(tab()).toMatchObject({ label: "Mine", taskName: "Watch now" });
  });

  it("names an older Codex tab without an automatic-label marker", () => {
    seed({ cmd: "codex", label: "Codex", autoLabel: undefined });
    read(["Fix phone naming"]);
    expect(tab()).toMatchObject({ label: "Codex", autoLabel: "Codex", taskName: "Fix phone naming", autoNamed: true });
  });

  it("catches up when a Codex tab loads after its prompt", () => {
    useTabsStore.setState({ tabsByScope: {} });
    read(["Fix phone naming"]);
    seed({ cmd: "codex", label: "Codex", autoLabel: undefined });
    expect(tab().taskName).toBe("Fix phone naming");
  });

  it("catches up with prompts read before the naming subscriber starts", () => {
    stop();
    seed({ cmd: "codex", label: "Codex", autoLabel: undefined });
    read(["Fix phone naming"]);
    stop = startAutoTabNames();
    expect(tab().taskName).toBe("Fix phone naming");
  });

  it("names an older local OpenCode tab still holding its model label, not a renamed one", () => {
    const local = { kind: "local_agent", cmd: "ollama", localDriver: "opencode", env: { [envName("LOCAL_MODEL")]: "qwen3" } } as Partial<TabEntry>;
    seed({ ...local, label: "qwen3 · OpenCode", autoLabel: undefined });
    read(["Fix phone naming"]);
    expect(tab()).toMatchObject({ label: "qwen3 · OpenCode", autoLabel: "qwen3 · OpenCode", taskName: "Fix phone naming" });
    expect(tabDisplayLabel(tab())).toBe("Fix phone naming");
    // The screen parsers still see OpenCode behind the task name.
    expect(agentTabLabel(tab())).toBe("OpenCode");
    seed({ ...local, label: "Mine", autoLabel: undefined });
    read(["Fix it"]);
    expect(tab().taskName).toBeUndefined();
    expect(agentTabLabel(tab())).toBe("OpenCode");
  });

  it("never touches a tab the user renamed", () => {
    seed({ label: "My name" });
    read(["Fix the settings scrollbar"]);
    expect(tab().label).toBe("My name");
    expect(tab().taskName).toBeUndefined();
  });

  it("leaves custom unarmed tabs and disabled naming alone", () => {
    seed({ autoLabel: undefined, label: "My task" });
    read(["Fix it"]);
    expect(tab().taskName).toBeUndefined();
    useSettingsStore.setState({ settings: { agent_tab_auto_name: false } as Settings });
    seed();
    read(["Fix it again"]);
    expect(tab().taskName).toBeUndefined();
  });

  it("waits past a slash command for the task", () => {
    seed();
    read(["/model"]);
    expect(tab().taskName).toBeUndefined();
    read(["/model", "Write the docs"]);
    expect(tab().taskName).toBe("Write the docs");
  });

  it("names it again after a /clear, from the new conversation only", () => {
    seed();
    read(["First task"]);
    expect(tab().taskName).toBe("First task");
    noteAutoNameRoll(PTY, "clear");
    // A read still pointed at the cleared conversation brings nothing new.
    read(["First task"]);
    expect(tab().taskName).toBe("First task");
    read(["Second task"]);
    expect(tab().taskName).toBe("Second task");
    expect(tab().label).toBe("Claude");
  });

  it("a /clear arms a resumed tab that still carries its CLI's name", () => {
    seed({ autoLabel: undefined, args: ["--resume", "abc"] });
    read(["Old task"]);
    expect(tab().taskName).toBeUndefined();
    noteAutoNameRoll(PTY, "clear");
    expect(tab().autoLabel).toBe("Claude");
    read(["Old task"]);
    expect(tab().taskName).toBeUndefined();
    read(["New task"]);
    expect(tab()).toMatchObject({ label: "Claude", autoLabel: "Claude", autoNamed: true, taskName: "New task" });
  });

  it("a /clear leaves an unarmed tab with a name of its own, and Tabby's", () => {
    seed({ autoLabel: undefined, label: "Mine" });
    noteAutoNameRoll(PTY, "clear");
    read(["New task"]);
    expect(tab().label).toBe("Mine");
    expect(tab().autoLabel).toBeUndefined();
    expect(tab().taskName).toBeUndefined();
    seed({ autoLabel: undefined, assistant: { cli: "claude" } as TabEntry["assistant"] });
    noteAutoNameRoll(PTY, "clear");
    expect(tab().autoLabel).toBeUndefined();
  });

  it("a /clear arms nothing while names are off", () => {
    useSettingsStore.setState({ settings: { agent_tab_auto_name: false } as Settings });
    seed({ autoLabel: undefined });
    noteAutoNameRoll(PTY, "clear");
    expect(tab().autoLabel).toBeUndefined();
  });

  it("a /clear on a renamed tab changes nothing", () => {
    seed({ label: "Mine", autoLabel: "Claude", autoNamed: true, taskName: "First task" });
    noteAutoNameRoll(PTY, "clear");
    read(["Second task"]);
    expect(tab()).toMatchObject({ label: "Mine", taskName: "First task" });
  });

  // Antigravity's own title (status line, `agent_tab_title`).
  const title = (text: string | undefined) =>
    useAgentModelsStore.setState((state) => {
      const titleByTab = { ...state.titleByTab };
      if (text === undefined) delete titleByTab[PTY];
      else titleByTab[PTY] = text;
      return { titleByTab };
    });
  const agy = (extra: Partial<TabEntry> = {}) => seed({ cmd: "agy", label: "Google Antigravity", autoLabel: "Google Antigravity", ...extra });

  it("an Antigravity tab takes the title the CLI generated over its first prompt", () => {
    agy();
    read(["fix the settings scrollbar please"]);
    expect(tab().taskName).toBe("fix the settings scrollbar please");
    title("Settings scrollbar fix");
    expect(tab()).toMatchObject({ label: "Google Antigravity", autoNamed: true, taskName: "Settings scrollbar fix" });
    // Later prompts and an unchanged title change nothing; a new title follows.
    read(["fix the settings scrollbar please", "and the phone"]);
    title("Settings scrollbar fix");
    expect(tab().taskName).toBe("Settings scrollbar fix");
    title("Scrollbar and phone");
    expect(tab().taskName).toBe("Scrollbar and phone");
  });

  it("a title names a tab with no prompt read yet, and is cut like a prompt", () => {
    agy();
    title("A very long generated title that goes on well past the limit of a tab name");
    expect(tab().taskName?.endsWith("…")).toBe(true);
    expect(Array.from(tab().taskName!).length).toBeLessThanOrEqual(AUTO_TAB_NAME_MAX + 1);
  });

  it("a title never replaces a name the user gave, and an empty one names nothing", () => {
    agy({ label: "Mine", autoNamed: true, taskName: "First task" });
    title("Generated");
    expect(tab()).toMatchObject({ label: "Mine", taskName: "First task" });
    title(undefined);
    agy();
    title("   ");
    expect(tab().taskName).toBeUndefined();
    title("/model");
    expect(tab().taskName).toBeUndefined();
  });

  it("a /clear waits for the new conversation's prompt, not the cleared one's title", () => {
    agy();
    read(["First task"]);
    title("First title");
    expect(tab().taskName).toBe("First title");
    noteAutoNameRoll(PTY, "clear");
    // The title still read is the cleared conversation's.
    title("First title");
    read(["First task"]);
    expect(tab().taskName).toBe("First title");
    title(undefined);
    read(["Second task"]);
    expect(tab().taskName).toBe("Second task");
    title("Second title");
    expect(tab().taskName).toBe("Second title");
  });
});
