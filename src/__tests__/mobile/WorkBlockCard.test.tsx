import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { WorkBlockCard, resetLiveFold } from "../../../mobile-web/src/components/WorkBlockCard";
import { transcriptTurns } from "../../../mobile-web/src/terminal/transcriptTurns";
import { workBlocks } from "../../../mobile-web/src/terminal/workSteps";

const at = (second: number) => `2026-12-09T10:00:${String(second).padStart(2, "0")}Z`;
const step = (role: string, text: string, second: number, more: Partial<TranscriptEntry> = {}): TranscriptEntry => ({ kind: "step", role, text, at: at(second), ...more });

const entries: TranscriptEntry[] = [
  { kind: "prompt", text: "fix it", at: at(0) },
  step("read", "src/a.ts", 1),
  step("edit", "src/a.ts", 2, { step: { added: 6, removed: 2 } }),
  step("shell", "Run the tests", 3, { step: { exit: 1, ms: 3200, command: "npx vitest run", detail: "FAIL a.test.ts" } }),
  step("edit", "src/a.test.ts", 8, { running: true }),
];
const block = workBlocks(transcriptTurns(entries))[0];
const words = (text: string) => <p>{text}</p>;

describe("WorkBlockCard", () => {
  beforeEach(resetLiveFold);

  it("is folded while its turn works, open by hand with each call's verb, subject and result", () => {
    render(<WorkBlockCard block={block} live renderText={words} />);
    expect(document.querySelector(".work-block-items")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Working/u }));
    const head = document.querySelector(".work-block-head")?.textContent ?? "";
    expect(head).toContain("Working");
    // The working row under it counts the time.
    expect(head).not.toMatch(/\d+s/u);
    expect(head).toContain("4 tool calls");
    expect(head).toContain("1 edited");
    const rows = [...document.querySelectorAll(".work-block-row")].map((row) => row.textContent);
    expect(rows[0]).toBe("Readsrc/a.ts");
    expect(rows[1]).toContain("+6 −2");
    expect(rows[2]).toContain("exit 1");
    expect(rows[2]).toContain("3.2s");
    expect(rows[3]).toContain("Editing");
    expect(document.querySelector("[data-work-live]")?.textContent).toContain("src/a.test.ts");
  });

  it("is folded once done, opens by hand and shows a shell's command and output", () => {
    render(<WorkBlockCard block={block} live={false} renderText={words} />);
    expect(document.querySelector(".work-block-items")).toBeNull();
    // The last shell's exit is in the folded header.
    expect(document.querySelector(".work-block-head")?.textContent).toContain("exit 1");
    fireEvent.click(screen.getByRole("button", { name: /Worked/u }));
    const shell = screen.getByText("Ran").closest("li") as HTMLElement;
    fireEvent.click(within(shell).getByRole("button", { name: "Show detail" }));
    expect(shell.querySelector(".work-block-detail")?.textContent).toBe("$ npx vitest run\nFAIL a.test.ts");
  });

  it("names each row's kind for its colour, parts a file's name from its folders and marks exits and slow calls", () => {
    const mixed = workBlocks(transcriptTurns([
      { kind: "prompt", text: "fix it", at: at(0) },
      step("read", "C:\\work\\shots\\a.png", 1),
      step("shell", "Run the tests", 2, { step: { exit: 0, ms: 24_000 } }),
      step("shell", "src/not-a-path words", 3, { step: { exit: 1, ms: 2000 } }),
      step("read", "notes.md", 4),
      step("grep", "src/a", 5),
    ]))[0];
    const renderSubject = vi.fn((_step: unknown, _text: string, drawn: ReactNode) => <a href="#x">{drawn}</a>);
    render(<WorkBlockCard block={mixed} live={false} renderText={words} renderSubject={renderSubject} />);
    fireEvent.click(screen.getByRole("button", { name: /Worked/u }));
    const items = [...document.querySelectorAll<HTMLElement>(".work-block-item")];
    expect(items.map((item) => item.dataset.kind)).toEqual(["read", "shell", "shell", "read", "search"]);
    expect(items[0].querySelector("a .work-block-path-dir")?.textContent).toBe("C:\\work\\shots\\");
    expect(items[0].querySelector("a .work-block-path-name")?.textContent).toBe("a.png");
    expect(items[3].querySelector(".work-block-path-dir")).toBeNull();
    expect(items[3].querySelector(".work-block-path-name")?.textContent).toBe("notes.md");
    // Only files are split: a command or a pattern is words.
    expect(items[2].querySelector(".work-block-path-name")).toBeNull();
    expect(items[4].querySelector(".work-block-path-name")).toBeNull();
    expect(items[1].querySelector(".work-block-meta.exit:not(.bad)")?.textContent).toBe("exit 0");
    expect(items[2].querySelector(".work-block-meta.exit.bad")?.textContent).toBe("exit 1");
    expect(items[1].querySelector(".work-block-meta.slow")?.textContent).toBe("24s");
    expect(items[2].querySelector(".work-block-meta.slow")).toBeNull();
  });

  it("opens an edited file's Diffs, walks its rows with j/k and hands the keyboard back on Esc", () => {
    const onDiff = vi.fn();
    const onLeave = vi.fn();
    render(<WorkBlockCard block={block} live renderText={words} onDiff={onDiff} keys onLeave={onLeave} />);
    fireEvent.click(screen.getByRole("button", { name: /Working/u }));
    fireEvent.click(screen.getByRole("button", { name: "Diff" }));
    expect(onDiff).toHaveBeenCalledWith("src/a.ts");
    const rows = [...document.querySelectorAll<HTMLElement>("[data-work-row]")];
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: "j" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1], { key: "j" });
    fireEvent.keyDown(rows[2], { key: "Enter" });
    expect(rows[2].closest("li")?.querySelector(".work-block-detail")).not.toBeNull();
    fireEvent.keyDown(rows[2], { key: "k" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1], { key: "Escape" });
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("shows only the failed calls, opened, from the header's N failed, and all again on Show all", () => {
    const failing = workBlocks(transcriptTurns([
      { kind: "prompt", text: "fix it", at: at(0) },
      step("read", "src/a.ts", 1),
      step("shell", "Run the tests", 2, { error: true, step: { detail: "no such file" } }),
      step("read", "src/b.ts", 3),
    ]))[0];
    render(<WorkBlockCard block={failing} live={false} renderText={words} failedUntested={<i>pill</i>} />);
    expect(document.querySelector(".work-block-items")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "1 failed" }));
    const rows = [...document.querySelectorAll(".work-block-item")];
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector(".work-block-detail")?.textContent).toBe("no such file");
    expect(screen.getByRole("button", { name: "1 failed" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("pill")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Expand all" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all calls" }));
    expect(document.querySelectorAll(".work-block-item")).toHaveLength(3);
    expect(screen.queryByText("pill")).toBeNull();
    // The filter re-arms from "Show all calls"; pressing a chip again folds the block.
    fireEvent.click(screen.getByRole("button", { name: "1 failed" }));
    expect(document.querySelectorAll(".work-block-item")).toHaveLength(1);
    // Pressed a second time the filtered block folds, not opens to every call.
    fireEvent.click(screen.getByRole("button", { name: "1 failed" }));
    expect(document.querySelector(".work-block-items")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Worked/u }));
    expect(document.querySelectorAll(".work-block-item")).toHaveLength(3);
  });

  it("shows only the edits from the header's N edited, switching straight to the failures", () => {
    const mixed = workBlocks(transcriptTurns([
      { kind: "prompt", text: "fix it", at: at(0) },
      step("read", "src/a.ts", 1),
      step("edit", "src/a.ts", 2, { step: { added: 3, removed: 1 } }),
      step("shell", "Run the tests", 3, { error: true, step: { detail: "no such file" } }),
      step("edit", "src/b.ts", 4, { step: { added: 2, removed: 0 } }),
    ]))[0];
    render(<WorkBlockCard block={mixed} live={false} renderText={words} />);
    fireEvent.click(screen.getByRole("button", { name: /2 edited/u }));
    let rows = [...document.querySelectorAll(".work-block-row")].map((row) => row.textContent ?? "");
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.startsWith("Edited"))).toBe(true);
    expect(screen.getByRole("button", { name: /2 edited/u }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "1 failed" }));
    rows = [...document.querySelectorAll(".work-block-row")].map((row) => row.textContent ?? "");
    expect(rows).toHaveLength(1);
    expect(screen.getByRole("button", { name: /2 edited/u }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "1 failed" }));
    expect(document.querySelector(".work-block-items")).toBeNull();
  });

  it("opens on a jump, a fold chosen by hand outlasting the turn", () => {
    const view = render(<WorkBlockCard block={block} live={false} renderText={words} jump={0} />);
    expect(document.querySelector(".work-block-items")).toBeNull();
    view.rerender(<WorkBlockCard block={block} live={false} renderText={words} jump={1} />);
    expect(document.querySelector(".work-block-items")).not.toBeNull();
    // Still open when the turn is live again; folded by hand it stays folded.
    view.rerender(<WorkBlockCard block={block} live renderText={words} jump={1} />);
    expect(document.querySelector(".work-block-items")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Working/u }));
    expect(document.querySelector(".work-block-items")).toBeNull();
  });

  it("starts a new working block folded, then the way the reader last left a working one", () => {
    const working = () => render(<WorkBlockCard block={block} live renderText={words} />);
    const toggle = () => fireEvent.click(screen.getByRole("button", { name: /Working/u }));
    const first = working();
    expect(document.querySelector(".work-block-items")).toBeNull();
    toggle();
    expect(document.querySelector(".work-block-items")).not.toBeNull();
    first.unmount();
    const second = working();
    expect(document.querySelector(".work-block-items")).not.toBeNull();
    toggle();
    second.unmount();
    working();
    expect(document.querySelector(".work-block-items")).toBeNull();
  });

  it("reads a cut shell output whole on Show full output, and back to the tail on Show less", async () => {
    const cut: TranscriptEntry[] = [
      { kind: "prompt", text: "test", at: at(0) },
      step("bash", "Run the tests", 1, { step: { exit: 0, command: "npm test", detail: "tail line", full: "toolu_1" } }),
    ];
    const loadOutput = vi.fn(async () => ({ text: "first line\ntail line", cut: false }));
    render(<WorkBlockCard block={workBlocks(transcriptTurns(cut))[0]} live={false} renderText={words} loadOutput={loadOutput} />);
    fireEvent.click(screen.getByRole("button", { name: /Worked/u }));
    const shell = screen.getByText("Ran").closest("li") as HTMLElement;
    fireEvent.click(within(shell).getByRole("button", { name: "Show detail" }));
    await act(async () => { fireEvent.click(within(shell).getByRole("button", { name: "Show full output" })); });
    expect(loadOutput).toHaveBeenCalledWith("toolu_1");
    expect(shell.querySelector(".work-block-detail")?.textContent).toBe("$ npm test\nfirst line\ntail line");
    fireEvent.click(within(shell).getByRole("button", { name: "Show less" }));
    expect(shell.querySelector(".work-block-detail")?.textContent).toBe("$ npm test\ntail line");
    // Read once: showing it again asks nothing more.
    fireEvent.click(within(shell).getByRole("button", { name: "Show full output" }));
    expect(loadOutput).toHaveBeenCalledTimes(1);
  });

  it("offers no whole output without a loader (the phone) and says when it is gone", async () => {
    const cut: TranscriptEntry[] = [
      { kind: "prompt", text: "test", at: at(0) },
      step("bash", "Run the tests", 1, { step: { command: "npm test", detail: "tail", full: "toolu_2" } }),
    ];
    const one = workBlocks(transcriptTurns(cut))[0];
    const { unmount } = render(<WorkBlockCard block={one} live={false} renderText={words} />);
    fireEvent.click(screen.getByRole("button", { name: /Worked/u }));
    fireEvent.click(screen.getByRole("button", { name: "Show detail" }));
    expect(screen.queryByRole("button", { name: "Show full output" })).toBeNull();
    unmount();
    render(<WorkBlockCard block={one} live={false} renderText={words} loadOutput={async () => null} />);
    fireEvent.click(screen.getByRole("button", { name: /Worked/u }));
    fireEvent.click(screen.getByRole("button", { name: "Show detail" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Show full output" })); });
    expect(screen.getByText("The full output is no longer in the transcript.")).toBeTruthy();
  });
});
