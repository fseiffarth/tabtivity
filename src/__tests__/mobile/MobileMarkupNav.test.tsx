/**
 * Moving through the project's markups inside Mark up
 * (`docs/markup_objects_plan.md` §6.2 door 3, §6.3): the head's file name
 * switches between open markups, the Next chip walks the questions and then
 * on to the next markup that needs the reader, and ⋯ Finish markup… ends the
 * markup after a confirm and falls back to reading.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phoneMarkups, resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { addMark, EMPTY_LAYER } from "../../../mobile-web/src/markup/layer";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
  saveLayer: vi.fn(async (..._args: unknown[]) => ({ status: "saved", stamp: 2 })),
  clearLayer: vi.fn(async () => true),
  moveLayer: vi.fn(async () => true),
  loadPending: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
  savePending: vi.fn(async (..._args: unknown[]) => true),
  clearPending: vi.fn(async (..._args: unknown[]) => true),
}));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  ...store,
  ...(await import("../helpers/phoneMarkupsFake")).legacyStoreBridge(store),
}));
vi.mock("../../../mobile-web/src/api", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/api")>()),
  ...(await import("../helpers/phoneMarkupsFake")).markupApiFakes(),
}));
vi.mock("../../../mobile-web/src/markup/rasterize", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/rasterize")>()),
  layerPng: vi.fn(async () => new Blob(["layer"], { type: "image/png" })),
  composedPng: vi.fn(async () => new Blob(["composed"], { type: "image/png" })),
}));

import { MarkupView } from "../../../mobile-web/src/components/MarkupView";
import type { MarkupSend } from "../../../mobile-web/src/components/OutboxViewer";
import type { AgentSignal } from "../../../mobile-web/src/markup/submitState";
import { resetProjectMarkupsForTests } from "../../../mobile-web/src/markup/projectMarkups";
import type { MarkupOpen } from "../../../mobile-web/src/markup/openTarget";
import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import { NAMES } from "../../lib/brand";

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const SOURCE = `outbox:${PICTURE.name}`;
const FINGERPRINT = { size: PICTURE.size, modified: PICTURE.modified };
const INK = { kind: "ink" as const, color: "red" as const, width: 2, points: [[100, 100, 0.5], [140, 130, 0.5]] as [number, number, number][] };
const LAYER = addMark(EMPTY_LAYER, 1, [800, 600], INK);

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

/** The tab's sidecar: Submit (recorded by the host in the object, §2.3),
 * the inbox uploads, the undo routes. */
function desktop() {
  const calls: { url: string; body?: unknown }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    calls.push({ url, body });
    const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status });
    if (url.includes("/inbox?name=")) return json(201, { attachment: { name: "x", reference: `${NAMES.inboxDir}/x`, size: 6 } });
    if (url.endsWith("/markup")) return json(200, phoneMarkups.current.submitted("t1", body ?? {}, { prompt: "Round 1", marked: null, mode: "list", undo: null, noUndo: "not_git" }));
    return json(404, { error: "not_found" });
  }));
  return calls;
}

async function open(agent: AgentSignal = "idle", onSend = vi.fn((): MarkupSend => "sent"), onSwitch?: (open: MarkupOpen) => void) {
  const view = (signal: AgentSignal) => <MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={onSend} agent={signal} onClose={() => {}} onSwitch={onSwitch} />;
  const rendered = render(view(agent));
  showPicture();
  await waitFor(() => expect(phoneMarkups.current.reads).toContain(SOURCE));
  await act(async () => {});
  return { page: rendered.container.querySelector(".markup-page-layer") as HTMLCanvasElement, rerender: (signal: AgentSignal) => rendered.rerender(view(signal)), onSend };
}

beforeEach(() => {
  resetPhoneMarkups();
  resetProjectMarkupsForTests();
  resetBackStackForTests();
  localStorage.clear();
  store.loadLayer.mockReset();
  store.loadLayer.mockResolvedValue(null);
  store.loadPending.mockReset();
  store.loadPending.mockResolvedValue(null);
  store.savePending.mockClear();
  store.clearPending.mockClear();
  vi.spyOn(window.history, "pushState").mockImplementation(() => {});
  vi.spyOn(window.history, "back").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ASK = { id: "ask-1", questions: [{ question: "Which one?", header: "Pick", options: [{ label: "A" }, { label: "B" }], multi_select: false }] };

describe("MarkupView · moving through the project's markups", () => {
  it("switches to another open markup from the head's name, the shown one checked", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT, kind: "image" });
    phoneMarkups.current.seed("outbox:other.pdf", LAYER);
    const onSwitch = vi.fn();
    await open("idle", undefined, onSwitch);
    const switcher = await screen.findByRole("button", { name: /plot\.png ▾/ });
    fireEvent.click(switcher);
    const sheet = await screen.findByRole("dialog", { name: "Markups" });
    const current = sheet.querySelector('[aria-current="true"]');
    expect(current?.textContent).toContain(PICTURE.name);
    fireEvent.click(await within(sheet).findByText("other.pdf"));
    expect(onSwitch).toHaveBeenCalledWith(expect.objectContaining({ scope: { project: "p1" }, file: expect.objectContaining({ name: "other.pdf" }) }));
  });

  it("offers no switcher with one markup open, or without a host to switch", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT, kind: "image" });
    await open("idle", undefined, vi.fn());
    await act(async () => {});
    expect(screen.queryByRole("button", { name: /▾$/ })).toBeNull();
  });

  it("walks the questions first, then on to the next markup that needs the reader", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT, kind: "image" });
    phoneMarkups.current.ask(SOURCE, ASK, "t1");
    phoneMarkups.current.seed("outbox:next.pdf", LAYER);
    phoneMarkups.current.ask("outbox:next.pdf", { ...ASK, id: "ask-2" }, "t1");
    const onSwitch = vi.fn();
    await open("idle", undefined, onSwitch);
    const chip = await screen.findByRole("button", { name: /Question 1 of 1/ });
    fireEvent.click(chip);
    expect(await screen.findByText("Which one?")).toBeTruthy();
    // The question answered elsewhere: the chip moves on to the next markup.
    phoneMarkups.current.settle(phoneMarkups.current.objects.get(SOURCE)!.id, "ask-1");
    fireEvent.click(screen.getByRole("button", { name: /^Agent/ }));
    const next = await screen.findByRole("button", { name: /Next: next\.pdf/ }, { timeout: 6_000 });
    fireEvent.click(next);
    expect(onSwitch).toHaveBeenCalledWith(expect.objectContaining({ file: expect.objectContaining({ name: "next.pdf" }) }));
  }, 10_000);

  it("finishes the markup from ⋯ after a confirm", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT, kind: "image" });
    const id = phoneMarkups.current.objects.get(SOURCE)!.id;
    await open();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(await screen.findByRole("button", { name: /Finish markup/ }));
    expect(await screen.findByText("Finish this markup?")).toBeTruthy();
    const finishes = screen.getAllByRole("button", { name: "Finish" });
    fireEvent.click(finishes[finishes.length - 1]);
    await waitFor(() => expect(phoneMarkups.current.finished).toEqual([id]));
    expect(await screen.findByText("Markup finished")).toBeTruthy();
    expect(phoneMarkups.current.objects.has(SOURCE)).toBe(false);
    // Nothing of it is written back.
    await act(async () => {});
    expect(phoneMarkups.current.objects.has(SOURCE)).toBe(false);
  });
});
