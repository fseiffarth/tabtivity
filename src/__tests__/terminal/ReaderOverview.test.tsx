import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { ReaderOverview, readerOutline } from "../../components/terminal/ReaderOverview";
import { overviewFileGroups } from "../../components/terminal/ReaderFileGroups";
import type { DockAgent } from "../../lib/agents/subagentDock";
import { entryFileUse, type ReaderFile } from "../../components/terminal/TerminalReaderFiles";
import type { ToolAction } from "../../../mobile-web/src/terminal/workSteps";

afterEach(cleanup);

const CHAT = `
  <button data-prompt="cut off above">Show earlier turns</button>
  <div class="terminal-reader-turn user" data-prompt="first&#10;prompt"><p>first</p><small class="terminal-reader-time">16:02</small></div>
  <div class="terminal-reader-turn agent"><h3>Old heading</h3></div>
  <div class="terminal-reader-command session-setting" data-prompt="/effort high"></div>
  <div class="terminal-reader-turn user" data-prompt="second"><p>second</p></div>
  <div class="terminal-reader-turn agent"><h2>What is fixed</h2><p>…</p><h3>Still open</h3></div>`;

function chat(): HTMLDivElement {
  const list = document.createElement("div");
  list.innerHTML = CHAT;
  return list;
}

function overview(props: Partial<Parameters<typeof ReaderOverview>[0]> = {}, list: HTMLDivElement | null = chat()) {
  const listRef = createRef<HTMLElement>() as { current: HTMLElement | null };
  listRef.current = list;
  render(<ReaderOverview listRef={listRef} turns={0} pending={0} agents={null} onAgent={() => {}} files={[]} onFile={() => {}} diffs={[]} onDiff={() => {}} onHide={() => {}} {...props} />);
  return list;
}

// A group's rows, without the heading that folds it.
const texts = (root: HTMLElement) => within(root).getAllByRole("button").filter((row) => !row.hasAttribute("aria-expanded") && !row.classList.contains("reader-overview-lines")).map((row) => row.querySelector(".reader-overview-text")?.textContent ?? row.textContent);
const rows = (name: string) => texts(screen.queryByRole("region", { name }) ?? screen.getByRole("group", { name }));
const line = () => texts(screen.getByRole("group", { name: "In this chat" }));
const headings = () => texts(screen.getByRole("group", { name: "In this answer" }));

describe("the Chat's session overview", () => {
  it("reads each prompt with the headings of its own answers, settings left out", () => {
    expect(readerOutline(chat()).map(({ text, time, headings }) => [text, time, headings.map((heading) => heading.text)])).toEqual([
      ["first prompt", "16:02", ["Old heading"]],
      ["second", "", ["What is fixed", "Still open"]],
    ]);
  });

  it("marks the newest prompt at the chat's end, lists its headings and scrolls to a row", () => {
    const list = overview()!;
    expect(line()).toEqual(["first prompt", "second", "What is fixed", "Still open"]);
    expect(screen.getByRole("button", { name: "second" }).getAttribute("aria-current")).toBe("true");
    expect(headings()).toEqual(["What is fixed", "Still open"]);
    expect(screen.getByRole("button", { name: "Still open" }).getAttribute("aria-current")).toBe("true");
    const heading = list.querySelector("h2")!;
    heading.scrollIntoView = vi.fn();
    fireEvent.click(screen.getByRole("button", { name: "What is fixed" }));
    expect(heading.scrollIntoView).toHaveBeenCalled();
  });

  it("follows the scroll to an older prompt", () => {
    const list = chat();
    Object.defineProperties(list, { scrollHeight: { value: 2000 }, clientHeight: { value: 600 } });
    const [first, second] = list.querySelectorAll<HTMLElement>(".user");
    first.getBoundingClientRect = () => ({ top: -50 }) as DOMRect;
    second.getBoundingClientRect = () => ({ top: 500 }) as DOMRect;
    list.querySelector("h3")!.getBoundingClientRect = () => ({ top: 320 }) as DOMRect;
    overview({}, list);
    fireEvent.scroll(list);
    expect(screen.getByRole("button", { name: /first prompt/ }).getAttribute("aria-current")).toBe("true");
    expect(headings()).toEqual(["Old heading"]);
    // Its heading is still below the line being read.
    expect(screen.getByRole("button", { name: "Old heading" }).getAttribute("aria-current")).toBeNull();
  });

  it("lists the edited files under Changed with their lines and opens Diffs at one the list lacks", () => {
    const onDiff = vi.fn();
    const diffs = Array.from({ length: 9 }, (_, i) => ({ path: `src/d${i}.ts`, edits: 1, added: i, removed: 1 }));
    overview({ diffs, onDiff });
    expect(rows("Changed")).toEqual(["d0.ts", "d1.ts", "d2.ts", "d3.ts", "d4.ts", "d5.ts", "d6.ts", "d7.ts", "Show all (9)"]);
    expect(screen.getByRole("region", { name: "Files (9)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /d2\.ts/ }).textContent).toContain("+2 −1");
    fireEvent.click(screen.getByRole("button", { name: /d2\.ts/ }));
    expect(onDiff).toHaveBeenCalledWith("src/d2.ts");
  });

  it("groups the files by what the chat did with them, each file once", () => {
    const onFile = vi.fn();
    const onDiff = vi.fn();
    const file = (name: string, use?: ReaderFile["use"]) => ({ entry: { name, path: `/p/${name}`, extension: ".ts" }, label: name, from: "named", use }) as unknown as ReaderFile;
    const files = [file("edited.ts", "changed"), file("seen.ts", "read"), file("named.ts", "mentioned"), file("plain.ts"), file("both.ts", "read")];
    // Read first, then edited: its diff takes it to Changed.
    const diffs = [{ path: "both.ts", full: "/p/both.ts", edits: 1, added: 3, removed: 0 }];
    overview({ files, diffs, onFile, onDiff });
    expect(rows("Files (5)")).toEqual(["both.ts", "edited.ts", "seen.ts", "named.ts", "plain.ts"]);
    expect(rows("Changed")).toEqual(["both.ts", "edited.ts"]);
    expect(rows("Read")).toEqual(["seen.ts"]);
    expect(rows("Mentioned")).toEqual(["named.ts", "plain.ts"]);
    expect(document.querySelector(".reader-overview-group.read")).toBeTruthy();
    // An edited file of the list: its name opens the file, its lines Diffs.
    fireEvent.click(screen.getByRole("button", { name: "both.ts" }));
    expect(onFile).toHaveBeenCalledWith(files[4].entry);
    expect(onDiff).not.toHaveBeenCalled();
    const lines = screen.getByRole("button", { name: /Show the changes in Diffs · both\.ts/ });
    expect(lines.textContent).toBe("+3 −0");
    fireEvent.click(lines);
    expect(onDiff).toHaveBeenCalledWith("both.ts");
    // A changed file with no diff to open (no Diffs tab) opens in Data.
    fireEvent.click(screen.getByRole("button", { name: "edited.ts" }));
    expect(onFile).toHaveBeenCalledWith(files[0].entry);
  });

  it("joins a diff to its file by full path and names it by the file", () => {
    const files = [{ entry: { name: "a.ts", path: "/p/src/a.ts", extension: ".ts" }, label: "src/a.ts", from: "named", use: "changed" } as unknown as ReaderFile];
    const groups = overviewFileGroups(files, [{ path: "src/a.ts", full: "/p/src/a.ts", edits: 2, added: 1, removed: 1 }, { path: "gone.md", edits: 1, added: 0, removed: 4 }]);
    expect(groups.changed.map((row) => [row.name, row.title, !!row.file, !!row.diff])).toEqual([["a.ts", "src/a.ts", true, true], ["gone.md", "gone.md", false, true]]);
    expect(groups.created).toEqual([]);
    expect(groups.read).toEqual([]);
    expect(groups.mentioned).toEqual([]);
  });

  it("puts a file the chat made under Created, not Changed", () => {
    const files = [{ entry: { name: "canvas.json", path: "/p/canvas.json", extension: ".json" }, label: "canvas.json", from: "named", use: "changed" } as unknown as ReaderFile];
    const groups = overviewFileGroups(files, [{ path: "canvas.json", full: "/p/canvas.json", edits: 1, added: 1, removed: 0, created: true }, { path: "a.ts", edits: 1, added: 2, removed: 1 }]);
    expect(groups.created.map((row) => [row.name, !!row.file, !!row.diff])).toEqual([["canvas.json", true, true]]);
    expect(groups.changed.map((row) => row.name)).toEqual(["a.ts"]);
  });

  it("opens files and subagents, those at work first, and folds the rest", () => {
    const onFile = vi.fn();
    const onAgent = vi.fn();
    const files = Array.from({ length: 10 }, (_, i) => ({ entry: { name: `f${i}.ts`, path: `/p/f${i}.ts` }, label: `f${i}.ts`, from: "named" }) as unknown as ReaderFile);
    const agents: DockAgent[] = [
      { key: "a", token: "a", task: "Done one", role: "Explore", atWork: false },
      { key: "b", token: "b", task: "At work", atWork: true },
    ];
    overview({ files, agents, onFile, onAgent });
    expect(rows("Mentioned")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Show all (10)" }));
    expect(rows("Mentioned")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "f3.ts" }));
    expect(onFile).toHaveBeenCalledWith(files[3].entry);
    expect(rows("Subagents (2)")).toEqual(["At work", "Done one"]);
    fireEvent.click(screen.getByText("Done one"));
    expect(onAgent).toHaveBeenCalledWith(agents[0]);
  });

  it("folds a Files group from its heading and remembers it", () => {
    localStorage.clear();
    const files = [{ entry: { name: "named.ts", path: "/p/named.ts" }, label: "named.ts", from: "named" }] as unknown as ReaderFile[];
    overview({ files });
    const heading = within(screen.getByRole("group", { name: "Mentioned" })).getByRole("button", { expanded: true });
    fireEvent.click(heading);
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "named.ts" })).toBeNull();
    cleanup();
    overview({ files });
    const again = within(screen.getByRole("group", { name: "Mentioned" })).getByRole("button", { expanded: false });
    fireEvent.click(again);
    expect(screen.getByRole("button", { name: "named.ts" })).toBeTruthy();
    localStorage.clear();
  });

  it("lists the chat's tool actions folded at first, newest first, each a way to its work block", () => {
    localStorage.clear();
    const list = chat();
    const block = document.createElement("section");
    block.dataset.workBlock = "b1";
    block.scrollIntoView = vi.fn();
    list.append(block);
    const call = (tool: string, text: string, more: Partial<ToolAction["step"]> = {}) => ({ tool, text, running: false, error: false, ...more });
    const actions: ToolAction[] = [
      { key: "a", block: "b1", step: call("tab_rename", "Skip gates") },
      { key: "b", block: "b1", step: call("tabs_send", "Skip the gates", { facts: { to: "Inbox formatting" } }) },
      { key: "c", block: "b1", step: call("tabs_send", "Rebasing", { facts: { to: "all" } }) },
      { key: "d", step: call("git_push", "git_push", { error: true }) },
    ];
    overview({ actions }, list);
    const section = screen.getByRole("region", { name: "Actions" });
    const heading = within(section).getByRole("button", { expanded: false });
    expect(heading.textContent).toContain("4");
    expect(within(section).queryByText(/Messaged/)).toBeNull();
    fireEvent.click(heading);
    const rows = within(section).getAllByRole("button").filter((row) => row !== heading);
    expect(rows.map((row) => row.querySelector(".reader-overview-text")?.textContent)).toEqual([
      "git_push", "Messaged all tabs", "Messaged Inbox formatting", "Renamed this tab to “Skip gates”",
    ]);
    // The words a message carried beside it; a call no block draws stays put.
    expect(rows[2].querySelector("small")?.textContent).toBe("Skip the gates");
    expect((rows[0] as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(rows[3]);
    expect(block.scrollIntoView).toHaveBeenCalled();
    // Opened, it stays open in the next pane.
    cleanup();
    overview({ actions }, chat());
    expect(within(screen.getByRole("region", { name: "Actions" })).getByRole("button", { expanded: true })).toBeTruthy();
    localStorage.clear();
  });

  it("says what will stand there while the chat is empty", () => {
    overview({}, document.createElement("div"));
    expect(screen.getByText(/show up here/)).toBeTruthy();
  });
});

describe("what a transcript entry does to the files it names", () => {
  it("changes them on a finished edit, reads them on a finished read, else mentions them", () => {
    expect(entryFileUse({ kind: "step", role: "edit" })).toBe("changed");
    expect(entryFileUse({ kind: "step", role: "Write" })).toBe("changed");
    expect(entryFileUse({ kind: "step", role: "read" })).toBe("read");
    expect(entryFileUse({ kind: "step", role: "edit", error: true })).toBeNull();
    expect(entryFileUse({ kind: "step", role: "edit", running: true })).toBeNull();
    expect(entryFileUse({ kind: "step", role: "bash" })).toBeNull();
    expect(entryFileUse({ kind: "answer", role: "read" })).toBeNull();
    expect(entryFileUse({ kind: "prompt" })).toBeNull();
  });
});
