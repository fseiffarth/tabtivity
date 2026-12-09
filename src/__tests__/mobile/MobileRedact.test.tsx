/**
 * The phone PDF reader's **Black out**: areas on a layer of their own, and a
 * copy without them made by the sealed frame. The copy is checked end to end
 * through pdf-lib (`redactedCopy`): what the marked page held is nowhere in
 * the bytes, the other page keeps its text.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_LAYER, addMark } from "../../../mobile-web/src/markup/layer";
import { acceptFrameMessage, acceptToFrame } from "../../../mobile-web/src/markup/frameProtocol";
import { redactPages, redactWords } from "../../../mobile-web/src/markup/redact";
import { keyedFile } from "../../../mobile-web/src/markup/recoverCards";
import { redactedCopy } from "../../../mobile-web/src/pdfFrame/redact";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]) => ({ status: "saved", stamp: 2 })),
  clearLayer: vi.fn(async () => true),
  moveLayer: vi.fn(async () => true),
}));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  ...store,
}));

import { MarkupView } from "../../../mobile-web/src/components/MarkupView";
import { writeMarkupOpen } from "../../../mobile-web/src/markupOpen";

const AREA = { kind: "box" as const, color: "black" as const, rect: [50, 60, 200, 14] as [number, number, number, number] };
const AREAS = addMark(EMPTY_LAYER, 1, [600, 800], AREA);

/** `text` in an `ArrayBuffer` of the test's own realm, as a message carries it. */
const buffer = (text: string) => {
  const out = new ArrayBuffer(text.length);
  new Uint8Array(out).set([...text].map((c) => c.charCodeAt(0)));
  return out;
};

/** A 1×1 JPEG: what the rasteriser would have made of the page. */
const JPEG = Uint8Array.from(atob(
  "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
), (c) => c.charCodeAt(0));

async function textPdf(words: string[]): Promise<PDFDocument> {
  const doc = await PDFDocument.create();
  doc.setTitle("SECRETTITLE");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const word of words) doc.addPage([300, 400]).drawText(word, { x: 20, y: 200, size: 24, font });
  return doc;
}

/** Whether `needle` is in any stream of the file, shown by a page or not. */
async function holds(bytes: Uint8Array, needle: string): Promise<boolean> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const hex = [...needle].map((c) => c.charCodeAt(0).toString(16).toUpperCase()).join("");
  return doc.context.enumerateIndirectObjects().some(([, object]) => {
    if (!(object instanceof PDFRawStream) || object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) return false;
    const text = new TextDecoder("latin1").decode(decodePDFRawStream(object).decode());
    return text.includes(needle) || text.toUpperCase().includes(hex);
  });
}

const raster = vi.fn(async () => ({ jpeg: JPEG, w: 300, h: 400 }));

beforeEach(() => raster.mockClear());

describe("the blacked-out copy", () => {
  it("has nothing of the marked page, the other page's text, and no metadata", async () => {
    const doc = await textPdf(["SECRETWORD", "PUBLICWORD"]);
    const bytes = await doc.save();
    expect(await holds(bytes, "SECRETWORD")).toBe(true);
    const out = await redactedCopy(bytes, 2, new Set([1]), raster) as Uint8Array;
    expect(raster.mock.calls).toEqual([[1]]);
    expect(await holds(out, "SECRETWORD")).toBe(false);
    expect(await holds(out, "PUBLICWORD")).toBe(true);
    const back = await PDFDocument.load(out, { updateMetadata: false });
    expect(back.getPageCount()).toBe(2);
    expect(back.getTitle()).toBeUndefined();
    expect(back.getProducer()).toBeUndefined();
  });

  it("keeps the marked page out even where another page links to it", async () => {
    const doc = await textPdf(["SECRETWORD", "PUBLICWORD"]);
    const [secret, open] = doc.getPages();
    const link = doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 9, 9], Dest: [secret.ref, "Fit"] }));
    open.node.set(PDFName.of("Annots"), doc.context.obj([link]));
    const out = await redactedCopy(await doc.save(), 2, new Set([1]), raster) as Uint8Array;
    expect(await holds(out, "SECRETWORD")).toBe(false);
    expect(await holds(out, "PUBLICWORD")).toBe(true);
  });

  it("drops a kept page's thumbnail, which can show the marked page", async () => {
    const doc = await textPdf(["SECRETWORD", "PUBLICWORD"]);
    doc.getPages()[1].node.set(PDFName.of("Thumb"), doc.context.register(doc.context.flateStream("thumb SECRETWORD")));
    const out = await redactedCopy(await doc.save(), 2, new Set([1]), raster) as Uint8Array;
    expect(await holds(out, "SECRETWORD")).toBe(false);
    expect(await holds(out, "PUBLICWORD")).toBe(true);
  });

  it("refuses a page count pdf.js did not see", async () => {
    const bytes = await (await textPdf(["A", "B"])).save();
    await expect(redactedCopy(bytes, 3, new Set([1]), raster)).rejects.toThrow();
    await expect(redactedCopy(bytes, 2, new Set([3]), raster)).rejects.toThrow();
  });
});

describe("Black out's areas", () => {
  it("go out by page, past the end of the PDF left out", () => {
    const layer = addMark(addMark(AREAS, 4, [600, 800], AREA), 2, [600, 800], AREA);
    expect(redactPages(layer, 3).map(({ n }) => n)).toEqual([1, 2]);
    expect(redactPages(AREAS, 1)[0].rects).toEqual([{ x: 50, y: 60, w: 200, h: 14 }]);
  });

  it("reach past the words dragged over, within the page", () => {
    const [grown] = redactWords([{ ...AREA, rect: [0, 100, 600, 20] }], [600, 800]);
    expect(grown).toMatchObject({ rect: [0, 97, 600, 26] });
  });

  it("are no markup card", () => {
    expect(keyedFile("p1", "p1:files:docs/paper.pdf")).not.toBeNull();
    expect(keyedFile("p1", "p1:files:docs/paper.pdf#redact")).toBeNull();
  });

  it("pass the frame's checks only in range", () => {
    const pages = [{ n: 1, rects: [{ x: 1, y: 2, w: 3, h: 4 }] }];
    expect(acceptToFrame({ type: "redact", id: 1, pages })).toEqual({ type: "redact", id: 1, pages });
    expect(acceptToFrame({ type: "redact", id: 1, pages: [] })).toBeNull();
    expect(acceptToFrame({ type: "redact", id: 1, pages: [{ n: 1, rects: [] }] })).toBeNull();
    expect(acceptToFrame({ type: "redact", id: 1, pages: [{ n: 1, rects: [{ x: NaN, y: 2, w: 3, h: 4 }] }] })).toBeNull();
    const from = (data: unknown) => acceptFrameMessage(new MessageEvent("message", { data, origin: "null", source: window }), window);
    const pdf = buffer("%PDF-1.7 x");
    expect(from({ type: "redacted", id: 1, bytes: pdf })).toMatchObject({ id: 1 });
    expect(from({ type: "redacted", id: 1, bytes: buffer("<html></html>") })).toBeNull();
    expect(from({ type: "redacted", id: 1, failed: "encrypted" })).toMatchObject({ failed: "encrypted" });
    expect(from({ type: "redacted", id: 1, failed: "other" })).toBeNull();
  });
});

const PDF = { name: "paper.pdf", kind: "application/pdf", size: 9_000, modified: 1_790_000_000, ref: "sealed-paper" };

function desktop(uploads: boolean) {
  const calls: { url: string; method: string; body?: BodyInit | null }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    if (url.includes("/files/upload")) return new Response(JSON.stringify({ file: { token: "t2", name: "paper-redacted-2.pdf", kind: "application/pdf", size: 10, modified: 1 } }), { status: 201 });
    if (url.includes("/files/raw")) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
    if (url.includes("/files")) return new Response(JSON.stringify({ entries: [], truncated: false, uploads }), { status: 200 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }));
  return calls;
}

function open(props: { onSend?: () => "sent"; adoptFrom?: string } = {}) {
  const { container } = render(<MarkupView projectId="p1" scope={{ files: "p1" }} file={PDF} place="docs" folder="sealed-docs" onClose={() => {}}
    reader={{ actions: null }} share={{ run: () => {}, busy: false, ready: false, failed: false }} {...props} />);
  const frame = (container.querySelector("iframe.markup-frame") as HTMLIFrameElement).contentWindow!;
  const say = (data: unknown) => act(() => { window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source: frame })); });
  const post = vi.spyOn(frame, "postMessage").mockImplementation(() => {});
  say({ type: "ready" });
  say({ type: "meta", pages: [{ w: 600, h: 800 }] });
  const asked = () => post.mock.calls.map(([message]) => message as { type: string; id: number; pages?: unknown }).find(({ type }) => type === "redact");
  return { container, say, asked };
}

describe("Black out in the reader", () => {
  beforeEach(() => {
    localStorage.clear();
    writeMarkupOpen("reading");
    store.saveLayer.mockClear();
    store.moveLayer.mockClear();
    store.loadLayer.mockReset();
    store.loadLayer.mockImplementation(async (key: string) =>
      key.endsWith("#redact") ? { layer: AREAS, fingerprint: { size: PDF.size, modified: PDF.modified }, saved: 1 } : null);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("makes a copy in the frame and puts it beside the PDF, which stays", async () => {
    const calls = desktop(true);
    const { container, say, asked } = open();
    fireEvent.click(await screen.findByRole("button", { name: "Black out parts of paper.pdf" }));
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalledWith("p1:files:docs/paper.pdf#redact"));
    // Solid, and only tools that make areas.
    await waitFor(() => expect(container.querySelectorAll(".markup-redact")).toHaveLength(1));
    expect(screen.queryByRole("button", { name: /^Pen/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Make copy/ }));
    await waitFor(() => expect(asked()).toMatchObject({ pages: [{ n: 1, rects: [{ x: 50, y: 60, w: 200, h: 14 }] }] }));
    say({ type: "redacted", id: asked()!.id, bytes: buffer("%PDF-1.7 copy") });
    expect(await screen.findByText(/paper-redacted\.pdf is ready/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add to folder" }));
    expect(await screen.findByText("Added to the project as paper-redacted-2.pdf.")).toBeTruthy();
    const upload = calls.find((call) => call.url.includes("/files/upload"))!;
    expect(upload.url).toBe("/api/v1/projects/p1/files/upload?name=paper-redacted.pdf&dir=sealed-docs");
    expect(upload.method).toBe("POST");
    // The areas changed since: the copy no longer stands for them.
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect(screen.queryByRole("button", { name: /Share/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Clear all/ }));
    expect(screen.queryByText(/is ready/)).toBeNull();
  });

  it("says when the PDF is encrypted, and offers no folder that takes no files", async () => {
    desktop(false);
    const { say, asked } = open();
    fireEvent.click(await screen.findByRole("button", { name: "Black out parts of paper.pdf" }));
    const make = screen.getByRole("button", { name: /^Make copy/ }) as HTMLButtonElement;
    await waitFor(() => expect(make.disabled).toBe(false));
    fireEvent.click(make);
    await waitFor(() => expect(asked()).toBeTruthy());
    say({ type: "redacted", id: asked()!.id, failed: "encrypted" });
    expect(await screen.findByText(/This PDF is encrypted/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add to folder" })).toBeNull();
  });

  it("never takes over the agent's marks of an outbox copy", async () => {
    desktop(false);
    store.loadLayer.mockImplementation(async (key: string) =>
      key === "p1:outbox:copy.pdf" ? { layer: AREAS, fingerprint: { size: PDF.size, modified: PDF.modified }, saved: 1 }
        : key.endsWith("#redact") ? null : { layer: AREAS, fingerprint: { size: PDF.size, modified: PDF.modified }, saved: 1 });
    open({ onSend: () => "sent", adoptFrom: "p1:outbox:copy.pdf" });
    fireEvent.click(await screen.findByRole("button", { name: "Black out parts of paper.pdf" }));
    await waitFor(() => expect(store.loadLayer).toHaveBeenCalledWith("p1:files:docs/paper.pdf#redact"));
    await act(async () => {});
    expect(store.moveLayer).not.toHaveBeenCalled();
  });
});
