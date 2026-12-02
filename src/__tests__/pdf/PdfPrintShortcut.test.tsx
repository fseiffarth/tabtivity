/**
 * Ctrl/Cmd+P prints (`hooks/usePrintChord`, mounted by `QuickOpen`).
 *
 * The window listener runs in the CAPTURE phase and stops propagation, so a
 * focused PDF pane's own `onKeyDown` — a React handler, bubble phase on the
 * host — never runs unless the chord stands aside for it. That yield is pinned
 * here: it is invisible in the PDF viewer's own code. Every other viewer prints
 * through its own Print button; a terminal or field outside a viewer keeps the
 * key (readline, an agent CLI's Ctrl+P menu); and nothing opens the palette.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectEntry } from "../../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue([]) }));

import { QuickOpen } from "../../components/files/QuickOpen";
import { useProjectsStore } from "../../stores/projects";

const project: ProjectEntry = {
  id: "p1",
  name: "p1",
  status: "active",
  position: 0,
  local_file: "/p/p1/project.json",
};

/** The palette is open when its query input is on screen. */
const paletteOpen = () => document.querySelector(".command-palette-input") != null;

const chord = (target: Element) => fireEvent.keyDown(target, { key: "p", ctrlKey: true });

function renderPanes(onPrint = vi.fn(), onPdfKey = vi.fn()) {
  const { container } = render(
    <>
      <QuickOpen />
      <div className="file-viewer">
        <div className="file-viewer-pdf-host" onKeyDown={onPdfKey}>
          <div className="file-viewer-pdf-scroll" tabIndex={0} data-testid="pdf-scroll" />
        </div>
      </div>
      <div className="file-viewer">
        <button className="file-viewer-print" onClick={onPrint} />
        <div tabIndex={0} data-testid="md-preview" />
      </div>
      <textarea data-testid="terminal" />
      <div data-testid="elsewhere" tabIndex={0} />
    </>,
  );
  return { container, onPrint, onPdfKey };
}

beforeEach(() => {
  useProjectsStore.setState({ projects: [project], activeId: "p1", loaded: true });
});

describe("Ctrl+P prints", () => {
  it("leaves the chord to the focused PDF pane", () => {
    const { onPdfKey } = renderPanes();
    chord(screen.getByTestId("pdf-scroll"));
    expect(onPdfKey).toHaveBeenCalledTimes(1);
    expect(paletteOpen()).toBe(false);
  });

  it("yields from anywhere inside the PDF pane, not just the scroll area", () => {
    // The overlays (find bar, page-jump, remark cards) are all inside the host,
    // and the chord means the same from any of them.
    const { container, onPdfKey } = renderPanes();
    const nested = document.createElement("input");
    container.querySelector(".file-viewer-pdf-host")!.appendChild(nested);
    chord(nested);
    expect(onPdfKey).toHaveBeenCalledTimes(1);
  });

  it("presses the focused viewer's own Print button", () => {
    const { onPrint } = renderPanes();
    const event = chord(screen.getByTestId("md-preview"));
    expect(onPrint).toHaveBeenCalledTimes(1);
    expect(event).toBe(false); // default prevented
  });

  it("prints the viewer last clicked when focus fell to the body", () => {
    const { onPrint } = renderPanes();
    // jsdom lays nothing out; the chord only asks for a box of some size.
    const preview = screen.getByTestId("md-preview");
    vi.spyOn(preview.closest(".file-viewer")!, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    fireEvent.pointerDown(preview);
    chord(document.body);
    expect(onPrint).toHaveBeenCalledTimes(1);
  });

  it("leaves the key to a terminal or field outside a viewer", () => {
    const { onPrint } = renderPanes();
    expect(chord(screen.getByTestId("terminal"))).toBe(true);
    expect(onPrint).not.toHaveBeenCalled();
  });

  it("never opens the palette, and swallows the webview's whole-window print", () => {
    const { onPrint } = renderPanes();
    expect(chord(screen.getByTestId("elsewhere"))).toBe(false);
    expect(onPrint).not.toHaveBeenCalled();
    expect(paletteOpen()).toBe(false);
  });
});
