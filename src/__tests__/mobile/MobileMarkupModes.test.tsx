/**
 * The phone's three layers told apart (`MarkupView`,
 * `docs/markup_usability_plan.md` Step 3 items 5 and 6): the dialog says its
 * mode, one line says where the marks go while the layer has none, ⋯ shows
 * only the rows of the open layer, a dot on Remarks and Black out in the
 * reader's head says they hold marks, the pen reopens the layer with marks
 * waiting, and Done with Remarks not saved (or areas with no copy) asks first.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_LAYER, addMark } from "../../../mobile-web/src/markup/layer";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]) => ({ status: "saved", stamp: 2 })),
  clearLayer: vi.fn(async (..._args: unknown[]) => true),
  moveLayer: vi.fn(async () => true),
}));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  ...store,
}));

import { MarkupView } from "../../../mobile-web/src/components/MarkupView";
import { writeMarkupOpen } from "../../../mobile-web/src/markupOpen";

const PDF = { name: "paper.pdf", kind: "application/pdf", size: 9_000, modified: 1_790_000_000, ref: "sealed-paper" };
const FINGERPRINT = { size: PDF.size, modified: PDF.modified };
const BOX = { kind: "box" as const, color: "yellow" as const, rect: [50, 60, 200, 14] as [number, number, number, number] };
const MARKS = addMark(EMPTY_LAYER, 1, [600, 800], BOX);
const record = { layer: MARKS, fingerprint: FINGERPRINT, saved: 1 };

function desktop() {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/files/raw")) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    if (url.includes("/files")) return new Response(JSON.stringify({ entries: [], truncated: false, remarks: true, uploads: true }), { status: 200 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }));
}

/** The reader on a project PDF; `holding` says which layers have marks. */
function open(holding: { agent?: boolean; remarks?: boolean; redact?: boolean }) {
  store.loadLayer.mockImplementation(async (key: string) => {
    const mine = key.endsWith("#remarks") ? holding.remarks : key.endsWith("#redact") ? holding.redact : holding.agent;
    return mine ? record : null;
  });
  const view = render(<MarkupView tabId="t1" projectId="p1" scope={{ files: "p1" }} file={PDF} place="docs" folder="sealed-docs"
    onSend={() => "sent"} onClose={() => {}} reader={{ actions: null }} />);
  const frame = (view.container.querySelector("iframe.markup-frame") as HTMLIFrameElement).contentWindow!;
  vi.spyOn(frame, "postMessage").mockImplementation(() => {});
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "ready" }, origin: "null", source: frame }));
    window.dispatchEvent(new MessageEvent("message", { data: { type: "meta", pages: [{ w: 600, h: 800 }] }, origin: "null", source: frame }));
  });
  return view;
}

beforeEach(() => {
  localStorage.clear();
  writeMarkupOpen("reading");
  store.saveLayer.mockClear();
  store.clearLayer.mockClear();
  store.loadLayer.mockReset();
  desktop();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const remarksButton = () => screen.findByRole("button", { name: "Remarks on paper.pdf" });
const redactButton = () => screen.findByRole("button", { name: "Black out parts of paper.pdf" });

describe("MarkupView · the modes told apart", () => {
  it("puts a dot on Remarks and Black out in the reader's head once their layers hold marks", async () => {
    open({ remarks: true });
    const remarks = await remarksButton();
    await waitFor(() => expect(remarks.className).toContain("has-marks"));
    expect((await redactButton()).className).not.toContain("has-marks");
    cleanup();
    open({ redact: true });
    await waitFor(async () => expect((await redactButton()).className).toContain("has-marks"));
    expect((await remarksButton()).className).not.toContain("has-marks");
  });

  it("names the mode in the dialog and says where the marks go while the layer has none", async () => {
    open({});
    fireEvent.click(await remarksButton());
    expect(await screen.findByRole("dialog", { name: "Remarks on paper.pdf" })).toBeTruthy();
    expect(await screen.findByText(/Written into this PDF when you save\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await redactButton());
    expect(await screen.findByRole("dialog", { name: "Black out parts of paper.pdf" })).toBeTruthy();
    expect(await screen.findByText(/Only a copy is blacked out\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Mark up/ }));
    expect(await screen.findByRole("dialog", { name: "Mark up paper.pdf" })).toBeTruthy();
    expect(await screen.findByText(/Goes to the agent when you send\./)).toBeTruthy();
  });

  it("drops the destination line once the layer has marks", async () => {
    open({ remarks: true });
    fireEvent.click(await remarksButton());
    await screen.findByRole("button", { name: /^Save/ });
    await waitFor(() => expect((screen.getByRole("button", { name: /^Save/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/Written into this PDF when you save\./)).toBeNull();
  });

  it("shows ⋯ only the rows of the open layer", async () => {
    open({});
    fireEvent.click(await screen.findByRole("button", { name: /^Mark up/ }));
    fireEvent.click(await screen.findByRole("button", { name: "More" }));
    expect(screen.getByRole("switch", { name: /Each send to a new subagent/ })).toBeTruthy();
    expect(screen.getByRole("switch", { name: /Reload when the agent finishes/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await remarksButton());
    fireEvent.click(await screen.findByRole("button", { name: "More" }));
    expect(screen.queryByRole("switch", { name: /Each send to a new subagent/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Reload when the agent finishes/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: /Snap/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^Clear all marks/ })).toBeTruthy();
  });

  it("reopens the layer with marks waiting when the pen touches a page", async () => {
    const view = open({ remarks: true });
    await waitFor(async () => expect((await remarksButton()).className).toContain("has-marks"));
    // The page's layer canvas exists once the frame has told the page's size.
    const layer = await waitFor(() => {
      const canvas = view.container.querySelector(".markup-page-layer");
      expect(canvas).toBeTruthy();
      return canvas!;
    });
    fireEvent.pointerDown(layer, { pointerId: 1, pointerType: "pen", clientX: 20, clientY: 20 });
    expect(await screen.findByRole("dialog", { name: "Remarks on paper.pdf" })).toBeTruthy();
  });
});

describe("MarkupView · Done with marks not where they were meant to go", () => {
  it("asks before leaving unsaved remarks, and keeping them leaves", async () => {
    open({ remarks: true });
    fireEvent.click(await remarksButton());
    await waitFor(() => expect((screen.getByRole("button", { name: /^Save/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const sheet = within(await screen.findByRole("dialog", { name: "Leave without saving?" }));
    expect(sheet.getByText("These remarks are not in the PDF yet.")).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: /^Keep for later/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remarks on paper.pdf" })).toBeNull());
    expect(store.clearLayer).not.toHaveBeenCalled();
  });

  it("throws the remarks away when asked to", async () => {
    open({ remarks: true });
    fireEvent.click(await remarksButton());
    await waitFor(() => expect((screen.getByRole("button", { name: /^Save/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Discard/ }));
    await waitFor(() => expect(store.clearLayer).toHaveBeenCalledWith("p1:files:docs/paper.pdf#remarks"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Remarks on paper.pdf" })).toBeNull());
  });

  it("stays when the sheet is closed", async () => {
    open({ remarks: true });
    fireEvent.click(await remarksButton());
    await waitFor(() => expect((screen.getByRole("button", { name: /^Save/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const sheet = within(await screen.findByRole("dialog", { name: "Leave without saving?" }));
    fireEvent.click(sheet.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Remarks on paper.pdf" })).toBeTruthy();
  });

  it("asks about blacked-out areas no copy was made of; Mark up leaves quietly", async () => {
    open({ redact: true, agent: true });
    fireEvent.click(await redactButton());
    await waitFor(() => expect((screen.getByRole("button", { name: /^Make copy/ }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const sheet = within(await screen.findByRole("dialog", { name: "Leave without saving?" }));
    expect(sheet.getByText("No copy has been made of these areas yet.")).toBeTruthy();
    expect(sheet.getByRole("button", { name: /^Make copy/ })).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: /^Keep for later/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Black out parts of paper.pdf" })).toBeNull());
    fireEvent.click(await screen.findByRole("button", { name: /^Mark up/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    // Marks sent nowhere yet, and Done just leaves.
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });
});
