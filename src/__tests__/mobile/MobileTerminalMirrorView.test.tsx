import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalMirror } from "../../../mobile-web/src/components/TerminalMirror";
import { EMPTY_MIRROR, type MirrorLine, type MirrorView } from "../../../mobile-web/src/terminal/terminalMirror";

const line = (key: string, text: string, extra: Partial<MirrorLine> = {}): MirrorLine =>
  ({ key, text, spans: text ? [{ text }] : [], ...extra });

const tail = (...texts: string[]): MirrorView =>
  ({ ...EMPTY_MIRROR, tail: texts.map((text, index) => line(`a${index}`, text)) });

/** jsdom lays nothing out: the box is as tall as a phone's, its content ten
 * pixels a row. */
const ROW = 10;
function layOut(box: HTMLElement, clientHeight = 200) {
  Object.defineProperty(box, "clientHeight", { configurable: true, get: () => clientHeight });
  Object.defineProperty(box, "scrollHeight", {
    configurable: true,
    get: () => Math.max(clientHeight, box.querySelectorAll(".mirror-line").length * ROW),
  });
}

const rows = (count: number, prefix = "line") => Array.from({ length: count }, (_, index) => `${prefix} ${index}`);

let observed: (() => void) | undefined;

describe("Phone Terminal view mirror: the view", () => {
  beforeEach(() => {
    observed = undefined;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { observed = callback; }
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("follows the newest output while the reader is at the bottom", () => {
    const { container, rerender } = render(<TerminalMirror mirror={tail(...rows(30))} />);
    const box = container.querySelector(".terminal-mirror") as HTMLElement;
    layOut(box);
    rerender(<TerminalMirror mirror={tail(...rows(60))} />);
    expect(box.scrollTop).toBe(600);
    expect(screen.queryByText("Jump to latest ↓")).toBeNull();
  });

  it("stays where a reader scrolled up, and offers the way back", () => {
    const { container, rerender } = render(<TerminalMirror mirror={tail(...rows(60))} />);
    const box = container.querySelector(".terminal-mirror") as HTMLElement;
    layOut(box);
    box.scrollTop = 100;
    fireEvent.scroll(box);
    rerender(<TerminalMirror mirror={tail(...rows(90))} />);
    expect(box.scrollTop).toBe(100);
    fireEvent.click(screen.getByText("Jump to latest ↓"));
    expect(box.scrollTop).toBe(900);
    rerender(<TerminalMirror mirror={tail(...rows(95))} />);
    expect(box.scrollTop).toBe(950);
  });

  it("does not move words the reader holds selected", () => {
    const { container, rerender } = render(<TerminalMirror mirror={tail(...rows(30))} />);
    const box = container.querySelector(".terminal-mirror") as HTMLElement;
    layOut(box);
    box.scrollTop = 100;
    vi.spyOn(window, "getSelection").mockReturnValue({
      rangeCount: 1,
      isCollapsed: false,
      getRangeAt: () => ({ intersectsNode: (node: Node) => node === box }),
    } as unknown as Selection);
    rerender(<TerminalMirror mirror={tail(...rows(60))} />);
    expect(box.scrollTop).toBe(100);
  });

  it("stays on the newest line when the keyboard shrinks the box", () => {
    const { container } = render(<TerminalMirror mirror={tail(...rows(60))} />);
    const box = container.querySelector(".terminal-mirror") as HTMLElement;
    layOut(box, 120);
    box.scrollTop = 400;
    act(() => observed?.());
    expect(box.scrollTop).toBe(600);
  });

  it("shows earlier chunks above without moving the line being read", () => {
    const chunk = (id: number) => ({ id, lines: rows(5, `chunk ${id}`).map((text, index) => line(`h${id}-${index}`, text)) });
    const mirror: MirrorView = { chunks: [chunk(1), chunk(2), chunk(3)], open: [], tail: [line("a0", "live")], dropped: false };
    const { container } = render(<TerminalMirror mirror={mirror} />);
    const box = container.querySelector(".terminal-mirror") as HTMLElement;
    expect(box.textContent).not.toContain("chunk 2 0");
    expect(box.textContent).toContain("chunk 3 0");
    layOut(box, 30);
    box.scrollTop = 0;
    fireEvent.scroll(box);
    fireEvent.click(screen.getByText("Show earlier output (10 lines)"));
    expect(box.textContent).toContain("chunk 2 0");
    // Five more rows above: the reader's line moved down by their height.
    expect(box.scrollTop).toBe(5 * ROW);
    expect(screen.getByText("Show earlier output (5 lines)")).toBeTruthy();
  });

  it("says when earlier output is gone", () => {
    render(<TerminalMirror mirror={{ ...tail("x"), dropped: true }} />);
    expect(screen.getByText("Earlier output is no longer kept on this phone.")).toBeTruthy();
  });

  it("clips rules and marks the cursor", () => {
    const mirror: MirrorView = {
      ...EMPTY_MIRROR,
      tail: [line("a0", "────────", { rule: true }), line("a1", "$ ", { cursor: 2 }), line("a2", "ab", { cursor: 0 })],
    };
    const { container } = render(<TerminalMirror mirror={mirror} />);
    const [rule, prompt, word] = [...container.querySelectorAll(".mirror-line")];
    expect(rule.classList.contains("rule")).toBe(true);
    expect(prompt.querySelector(".mirror-cursor")?.textContent).toBe(" ");
    expect(prompt.textContent).toBe("$  ");
    expect(word.querySelector(".mirror-cursor")?.textContent).toBe("a");
    expect(word.textContent).toBe("ab");
  });
});
