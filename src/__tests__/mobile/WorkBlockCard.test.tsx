import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import { WorkBlockCard } from "../../../mobile-web/src/components/WorkBlockCard";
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
  it("is open while its turn works, with each call's verb, subject and result", () => {
    render(<WorkBlockCard block={block} live now={Date.parse(at(12))} renderText={words} />);
    const head = document.querySelector(".work-block-head")?.textContent ?? "";
    expect(head).toContain("Working 11s");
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
    render(<WorkBlockCard block={block} live={false} now={0} renderText={words} />);
    expect(document.querySelector(".work-block-items")).toBeNull();
    // The last shell's exit is in the folded header.
    expect(document.querySelector(".work-block-head")?.textContent).toContain("exit 1");
    fireEvent.click(screen.getByRole("button", { name: /Worked/u }));
    const shell = screen.getByText("Ran").closest("li") as HTMLElement;
    fireEvent.click(within(shell).getByRole("button", { name: "Show detail" }));
    expect(shell.querySelector(".work-block-detail")?.textContent).toBe("$ npx vitest run\nFAIL a.test.ts");
  });

  it("opens an edited file's Diffs, walks its rows with j/k and hands the keyboard back on Esc", () => {
    const onDiff = vi.fn();
    const onLeave = vi.fn();
    render(<WorkBlockCard block={block} live now={Date.parse(at(12))} renderText={words} onDiff={onDiff} keys onLeave={onLeave} />);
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

  it("opens on a jump, a fold chosen by hand outlasting the turn", () => {
    const view = render(<WorkBlockCard block={block} live={false} now={0} renderText={words} jump={0} />);
    expect(document.querySelector(".work-block-items")).toBeNull();
    view.rerender(<WorkBlockCard block={block} live={false} now={0} renderText={words} jump={1} />);
    expect(document.querySelector(".work-block-items")).not.toBeNull();
    // Folded by hand while live: it stays folded.
    view.rerender(<WorkBlockCard block={block} live now={0} renderText={words} jump={1} />);
    fireEvent.click(screen.getByRole("button", { name: /Working/u }));
    expect(document.querySelector(".work-block-items")).toBeNull();
  });
});
