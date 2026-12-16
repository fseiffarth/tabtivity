/**
 * The phone's Mark up view on the file's markup object
 * (`docs/markup_objects_plan.md` §5): every stroke is a write against the
 * revision the view knows, another device's write is read in once the list's
 * revision moves, a write that cannot go is kept on this phone and sent once
 * the desktop answers, the host writes the object with a Submit's round, the
 * round is set done on the tab's finish, and an object that ends by itself
 * says so.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phoneMarkups, resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { addMark, EMPTY_LAYER, markSent, type Layer } from "../../../mobile-web/src/markup/layer";
import { encodeChange } from "../../../mobile-web/src/markup/wire";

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
import { SETTLE_MS, type AgentSignal } from "../../../mobile-web/src/markup/submitState";
import { resetProjectMarkupsForTests } from "../../../mobile-web/src/markup/projectMarkups";
import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import { NAMES } from "../../lib/brand";
import { ARRIVAL_GUARD_MS } from "../../lib/viewers/markupQuestionPicks";

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const SOURCE = `outbox:${PICTURE.name}`;
const FINGERPRINT = { size: PICTURE.size, modified: PICTURE.modified };
const INK = { kind: "ink" as const, color: "red" as const, width: 2, points: [[100, 100, 0.5], [140, 130, 0.5]] as [number, number, number][] };
const BOX = { kind: "box" as const, color: "yellow" as const, rect: [300, 300, 40, 20] as [number, number, number, number] };
const LAYER = addMark(EMPTY_LAYER, 1, [800, 600], INK);
const px = (units: number) => units * 336 / 800;

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

function stroke(page: Element, from: [number, number], to: [number, number], pointerId = 1) {
  const init = { pointerId, pointerType: "mouse" };
  fireEvent.pointerDown(page, { ...init, clientX: px(from[0]), clientY: px(from[1]) });
  fireEvent.pointerMove(page, { ...init, clientX: px(to[0]), clientY: px(to[1]) });
  fireEvent.pointerUp(page, { ...init, clientX: px(to[0]), clientY: px(to[1]) });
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

async function open(agent: AgentSignal = "idle", onSend = vi.fn((): MarkupSend => "sent")) {
  const view = (signal: AgentSignal) => <MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={onSend} agent={signal} onClose={() => {}} />;
  const rendered = render(view(agent));
  showPicture();
  await waitFor(() => expect(phoneMarkups.current.reads).toContain(SOURCE));
  await act(async () => {});
  return { page: rendered.container.querySelector(".markup-page-layer") as HTMLCanvasElement, rerender: (signal: AgentSignal) => rendered.rerender(view(signal)), onSend };
}

const openAgent = () => {
  const badge = screen.queryByRole("button", { name: /^Agent/ });
  if (badge && badge.getAttribute("aria-pressed") !== "true") fireEvent.click(badge);
};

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

describe("MarkupView · on the markup object", () => {
  it("opens the object's marks and writes each stroke against the revision it knows", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT });
    const { page } = await open();
    expect(screen.getByRole("button", { name: "Send to agent" })).toBeTruthy();
    stroke(page, [300, 300], [400, 340]);
    await waitFor(() => expect(phoneMarkups.current.saves).toHaveLength(1));
    expect(phoneMarkups.current.saves[0]).toMatchObject({ source: SOURCE, base: 1, change: { pages: { 1: expect.anything() } } });
    expect(phoneMarkups.current.layer(SOURCE)?.pages[1].marks).toHaveLength(2);
  });

  it("reads another device's write once the list says the revision moved, and says so", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT });
    const { rerender } = await open();
    // The desktop draws a box; the agent's edge reads the list again.
    phoneMarkups.current.foreign(SOURCE, encodeChange(LAYER, addMark(LAYER, 1, [800, 600], BOX)));
    rerender("working");
    expect(await screen.findByText(/Another view of this file saved its marks meanwhile/)).toBeTruthy();
    expect(phoneMarkups.current.reads.filter((read) => read === SOURCE).length).toBeGreaterThan(1);
  });

  it("keeps a stroke that could not be written on this phone and sends it once the desktop answers", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT });
    const { page, rerender } = await open();
    phoneMarkups.current.offline();
    stroke(page, [300, 300], [400, 340]);
    expect(await screen.findByText(/Not on the desktop yet/)).toBeTruthy();
    await waitFor(() => expect(store.savePending).toHaveBeenCalled());
    const [key, draft] = store.savePending.mock.calls[0] as [string, { layer: Layer }];
    expect(key).toBe(`pending:p1:${SOURCE}`);
    expect(draft.layer.pages[1].marks).toHaveLength(2);
    // Back: the next try sends it (with the list's beat).
    phoneMarkups.current.offline(null);
    rerender("working");
    await waitFor(() => expect(phoneMarkups.current.layer(SOURCE)?.pages[1].marks).toHaveLength(2), { timeout: 5_000 });
    await waitFor(() => expect(screen.queryByText(/Not on the desktop yet/)).toBeNull());
    expect(store.clearPending).toHaveBeenCalledWith(`pending:p1:${SOURCE}`);
  });

  it("sends a draft an earlier session could not write on top of the object", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT });
    const object = phoneMarkups.current.object(SOURCE)!;
    store.loadPending.mockResolvedValue({ layer: addMark(LAYER, 1, [800, 600], BOX), message: "", base: LAYER, baseMessage: "", rev: object.rev, saved: 1 });
    await open();
    await waitFor(() => expect(phoneMarkups.current.layer(SOURCE)?.pages[1].marks).toHaveLength(2));
  });

  it("lets the host write the object with the Submit's round, then sets the round done on the tab's finish", async () => {
    const calls = desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { fingerprint: FINGERPRINT });
    const { rerender, onSend } = await open();
    openAgent();
    const submit = screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Round 1"));
    const body = calls.find((call) => call.url.endsWith("/markup"))!.body as { markup: { base: number } };
    expect(body.markup.base).toBe(1);
    // The host's write is the object now: no second write of the same.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(phoneMarkups.current.saves).toEqual([]);
    expect(phoneMarkups.current.layer(SOURCE)?.sent?.pages[1].marks).toHaveLength(1);
    rerender("working");
    openAgent();
    vi.useFakeTimers();
    rerender("idle");
    openAgent();
    await act(async () => { vi.advanceTimersByTime(SETTLE_MS); });
    vi.useRealTimers();
    await waitFor(() => expect(phoneMarkups.current.roundStates).toEqual([{ id: phoneMarkups.current.object(SOURCE)!.id, round: expect.any(String), state: "done" }]));
  });

  it("says Markup finished when the last ticked marks are approved, and the object is gone", async () => {
    desktop();
    const sent = markSent(LAYER, [1], "abcd1234");
    phoneMarkups.current.seed(SOURCE, sent, { fingerprint: FINGERPRINT, ticks: [{ round: "abcd1234", page: 1, mark: 1, by: "t1", at: "2026-12-16T10:00:00Z" }] });
    let skew = 0;
    const real = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => real() + skew);
    await open();
    openAgent();
    const approve = await screen.findByRole("button", { name: "Approve all" });
    // Past the moment after the ✓ appeared.
    skew += ARRIVAL_GUARD_MS;
    fireEvent.click(approve);
    expect(await screen.findByText("Markup finished")).toBeTruthy();
    expect(phoneMarkups.current.object(SOURCE)).toBeUndefined();
  });
});
