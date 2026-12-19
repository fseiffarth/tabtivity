import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { ReaderOverview, readerOutline } from "../../components/terminal/ReaderOverview";
import type { DockAgent } from "../../lib/agents/subagentDock";
import type { ReaderFile } from "../../components/terminal/TerminalReaderFiles";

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

const texts = (root: HTMLElement) => within(root).getAllByRole("button").map((row) => row.querySelector(".reader-overview-text")?.textContent ?? row.textContent);
const rows = (name: string) => texts(screen.getByRole("region", { name }));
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

  it("lists the edited files under Diffs with their lines and opens Diffs at one", () => {
    const onDiff = vi.fn();
    const diffs = Array.from({ length: 9 }, (_, i) => ({ path: `src/d${i}.ts`, edits: 1, added: i, removed: 1 }));
    overview({ diffs, onDiff });
    expect(rows("Diffs (9)")).toEqual(["d0.ts", "d1.ts", "d2.ts", "d3.ts", "d4.ts", "d5.ts", "d6.ts", "d7.ts", "Show all (9)"]);
    expect(screen.getByRole("button", { name: /d2\.ts/ }).textContent).toContain("+2 −1");
    fireEvent.click(screen.getByRole("button", { name: /d2\.ts/ }));
    expect(onDiff).toHaveBeenCalledWith("src/d2.ts");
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
    expect(rows("Files (10)")).toHaveLength(9);
    fireEvent.click(screen.getByRole("button", { name: "Show all (10)" }));
    expect(rows("Files (10)")).toHaveLength(10);
    fireEvent.click(screen.getByRole("button", { name: "f3.ts" }));
    expect(onFile).toHaveBeenCalledWith(files[3].entry);
    expect(rows("Subagents (2)")).toEqual(["At work", "Done one"]);
    fireEvent.click(screen.getByText("Done one"));
    expect(onAgent).toHaveBeenCalledWith(agents[0]);
  });

  it("says what will stand there while the chat is empty", () => {
    overview({}, document.createElement("div"));
    expect(screen.getByText(/show up here/)).toBeTruthy();
  });
});
