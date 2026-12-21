/**
 * The rounds list in the phone's Agent sheet (`MarkupView`, `MarkupRoundsList`,
 * `docs/markup_usability_plan.md` Step 4): every earlier round stays listed
 * with its own Undo, offered newest first; a round sent while the one before
 * was still under way joins it, and one Undo (confirmed with "Also undoes
 * round n") puts both back and forgets both rounds' ticks; Make these changes
 * adds no row.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phoneMarkups, resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark, type Layer } from "../../../mobile-web/src/markup/layer";
import { SETTLE_MS, type AgentSignal } from "../../../mobile-web/src/markup/submitState";
import { writeFlag } from "../../../mobile-web/src/prefs";
import { NAMES } from "../../lib/brand";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]) => ({ status: "saved", stamp: 2 })),
  clearLayer: vi.fn(async () => true),
  moveLayer: vi.fn(async () => true),
}));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  ...store,
  ...(await import("../helpers/phoneMarkupsFake")).legacyStoreBridge(store),
}));
// The file's markup object, on an in-memory host (`phoneMarkupsFake.ts`).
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

const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const LAYER = addMark(EMPTY_LAYER, 1, [800, 600], { kind: "ink", color: "red", width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] });
const FIRST = "0123456789abcdef0123456789abcdef";
const SECOND = "fedcba9876543210fedcba9876543210";
/** The picture is 336 CSS pixels wide here: 800 / 336 page units a pixel. */
const px = (units: number) => units * 336 / 800;

type Call = { url: string; method: string };

/** The sidecar: `/markup` answers an apply round with the next of `ids` (a
 * list round, no undo, for `null`), the undo routes answer at once. */
function desktop(ids: (string | null)[]) {
  const calls: Call[] = [];
  let submits = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.includes("/inbox?name=")) return json(201, { attachment: { name: "x", reference: `${NAMES.inboxDir}/x`, size: 6 } });
    if (url.endsWith("/markup")) {
      const id = ids[submits++] ?? null;
      // The host records the round (and the object after it) in the markup.
      return json(200, phoneMarkups.current.submitted("t1", JSON.parse(String(init?.body)), { prompt: `Round ${submits}`, marked: null, mode: id ? "apply" : "list", undo: id, noUndo: id ? null : "not_git" }));
    }
    if (url.includes("/markup/undo/")) {
      if (url.endsWith("/settle")) return json(200, {});
      return json(200, { files: [{ path: "paper.tex", change: "modified" }], more: 0, pdf: "restored" });
    }
    return json(404, { error: "not_found" });
  }));
  return calls;
}
const undoCalls = (calls: Call[], id: string, what: "settle" | "preview" | "undo") => calls.filter((call) => call.url.includes(`/markup/undo/${id}`)
  && (what === "settle" ? call.url.endsWith("/settle") : !call.url.endsWith("/settle") && call.method === (what === "preview" ? "GET" : "POST")));

const openAgent = () => {
  const badge = screen.queryByRole("button", { name: /^Agent/ });
  if (badge && badge.getAttribute("aria-pressed") !== "true") fireEvent.click(badge);
};
const submit = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
const liveUndo = () => screen.queryByRole("button", { name: "Undo the agent's changes from this round" });
const rows = () => screen.queryByRole("group", { name: "Rounds" });

function Host({ agent, onSend }: { agent: AgentSignal; onSend: (text: string) => MarkupSend }) {
  return <MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={onSend} agent={agent} onClose={() => {}} />;
}

/** A stroke on the page, so there is something new to send. */
function draw(container: HTMLElement) {
  const layer = container.querySelector(".markup-page-layer")!;
  const init = { pointerId: 1, pointerType: "mouse" };
  fireEvent.pointerDown(layer, { ...init, clientX: px(300), clientY: px(300) });
  fireEvent.pointerMove(layer, { ...init, clientX: px(400), clientY: px(340) });
  fireEvent.pointerUp(layer, { ...init, clientX: px(400), clientY: px(340) });
}

/** The agent works, then is idle for `SETTLE_MS`: the round finished. */
async function finish(rerender: (ui: React.ReactElement) => void, onSend: (text: string) => MarkupSend) {
  rerender(<Host agent="working" onSend={onSend} />);
  openAgent();
  vi.useFakeTimers();
  rerender(<Host agent="idle" onSend={onSend} />);
  openAgent();
  await act(async () => { vi.advanceTimersByTime(SETTLE_MS); });
  vi.useRealTimers();
}

async function open(onSend: (text: string) => MarkupSend) {
  store.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
  store.saveLayer.mockClear();
  const view = render(<Host agent="idle" onSend={onSend} />);
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
  openAgent();
  await waitFor(() => expect(submit().disabled).toBe(false));
  return view;
}
const lastSaved = () => {
  const calls = store.saveLayer.mock.calls as unknown as [string, Layer][];
  return calls[calls.length - 1]?.[1];
};

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
  writeFlag("markupAutoReload", false);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("MarkupView · the rounds list", () => {
  it("keeps a finished round with its own Undo, offered once the newer round's is done", async () => {
    const calls = desktop([FIRST, SECOND]);
    const onSend = vi.fn((): MarkupSend => "sent");
    const view = await open(onSend);
    fireEvent.click(submit());
    await screen.findByText("Sent — waiting for the agent");
    expect(rows()).toBeNull();
    await finish(view.rerender, onSend);
    draw(view.container);
    await waitFor(() => expect(submit().disabled).toBe(false));
    fireEvent.click(submit());
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(rows()).toBeTruthy());
    const list = within(rows()!);
    // The first round, finished, with its mark count (from the log) and its own Undo — not yet.
    expect(list.getByText("Round 1")).toBeTruthy();
    expect(list.getByText(/1 mark · Finished/)).toBeTruthy();
    const rowUndo = list.getByRole("button", { name: "Undo: Round 1" }) as HTMLButtonElement;
    expect(rowUndo.disabled).toBe(true);
    expect(list.getByText("Undo round 2 first")).toBeTruthy();
    // The second round finishes: its Undo comes first.
    await finish(view.rerender, onSend);
    await waitFor(() => expect(liveUndo()).toBeTruthy());
    expect((within(rows()!).getByRole("button", { name: "Undo: Round 1" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(liveUndo()!);
    const sheet = await screen.findByRole("dialog", { name: "Undo the agent's changes from these marks?" });
    expect(within(sheet).queryByText(/Also undoes/)).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoCalls(calls, SECOND, "undo")).toHaveLength(1));
    // Now the earlier round's Undo is offered, and runs the row's own id.
    await waitFor(() => expect((within(rows()!).getByRole("button", { name: "Undo: Round 1" }) as HTMLButtonElement).disabled).toBe(false));
    expect(within(rows()!).queryByText("Undo round 2 first")).toBeNull();
    fireEvent.click(within(rows()!).getByRole("button", { name: "Undo: Round 1" }));
    const confirm = await screen.findByRole("dialog", { name: "Undo the agent's changes from these marks?" });
    expect(undoCalls(calls, FIRST, "preview")).toHaveLength(1);
    expect(undoCalls(calls, FIRST, "undo")).toHaveLength(0);
    fireEvent.click(within(confirm).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoCalls(calls, FIRST, "undo")).toHaveLength(1));
    // The row reads undone (its ticks left the log, so no mark count) and has no Undo; the agent was told, as for the live round.
    await waitFor(() => expect(within(rows()!).getByText("Undone")).toBeTruthy());
    expect(within(rows()!).queryByRole("button", { name: /^Undo: Round 1/ })).toBeNull();
    expect(onSend).toHaveBeenCalledTimes(4);
  });

  it("joins a round sent while the one before was at work: one Undo, both rounds' ticks forgotten", async () => {
    const calls = desktop([FIRST, SECOND]);
    const onSend = vi.fn((): MarkupSend => "sent");
    const view = await open(onSend);
    fireEvent.click(submit());
    await screen.findByText("Sent — waiting for the agent");
    view.rerender(<Host agent="working" onSend={onSend} />);
    openAgent();
    draw(view.container);
    await waitFor(() => expect(submit().disabled).toBe(false));
    fireEvent.click(submit());
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(rows()).toBeTruthy());
    // The first round reads as continued, with no Undo of its own.
    const list = within(rows()!);
    expect(list.getByText(/Continued in round 2/)).toBeTruthy();
    expect(list.queryByRole("button", { name: /^Undo/ })).toBeNull();
    await finish(view.rerender, onSend);
    await waitFor(() => expect(liveUndo()).toBeTruthy());
    expect(screen.getByText("Also undoes round 1")).toBeTruthy();
    // The joined undo is the first round's snapshot; settled at this finish.
    await waitFor(() => expect(undoCalls(calls, FIRST, "settle")).toHaveLength(1));
    expect(undoCalls(calls, SECOND, "settle")).toHaveLength(0);
    fireEvent.click(liveUndo()!);
    const sheet = await screen.findByRole("dialog", { name: "Undo the agent's changes from these marks?" });
    expect(within(sheet).getByText(/Also undoes round 1/)).toBeTruthy();
    expect(undoCalls(calls, FIRST, "preview")).toHaveLength(1);
    fireEvent.click(within(sheet).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(undoCalls(calls, FIRST, "undo")).toHaveLength(1));
    // Both rounds' ticks are forgotten: nothing is left in the log.
    await waitFor(() => expect(lastSaved()?.sent?.log).toBeUndefined());
    expect(lastSaved()?.sent?.rounds).toBe(2);
  });

  it("adds no row for Make these changes", async () => {
    desktop([null]);
    const onSend = vi.fn((): MarkupSend => "sent");
    const view = await open(onSend);
    fireEvent.click(submit());
    await screen.findByText("Sent — waiting for the agent");
    await finish(view.rerender, onSend);
    fireEvent.click(await screen.findByRole("button", { name: /Make these changes/ }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(rows()).toBeNull();
    // The same round, now applied: still no row.
    expect(screen.queryByText("Round 1")).toBeNull();
  });
});
