/**
 * The agent's ticks on the desktop (`markup_done`,
 * `docs/done/markup_tick_approve_plan.md` §3): a Submit carries a fresh round id
 * and logs its marks; `usePdfMarkup` reads the ticks off the file's markup
 * object (re-read on `markups-changed`, `docs/markup_objects_plan.md`) and maps
 * them onto the sent marks; each gets a ✓ (`PdfTickBadges`) whose
 * click approves — removes — that mark, undoably; the strip says "n done ·
 * Approve all". A backend without the command shows no ticks, and an undone
 * apply round's ticks show nothing.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, () => void>(),
  /** Every `markups-changed` subscriber (the view and the markups list). */
  objectHandlers: new Set<(event: { payload: unknown }) => void>(),
  queuePromptForTab: vi.fn(),
  holdPhonePrompt: vi.fn(),
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "saved", stamp: 2 })),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
    if (event === "markups-changed") {
      mocks.objectHandlers.add(handler);
      return () => mocks.objectHandlers.delete(handler);
    }
    mocks.listeners.set(event, handler as () => void);
    return () => mocks.listeners.delete(event);
  }),
}));
vi.mock("../../stores/agents/agentPrompts", () => ({ queuePromptForTab: mocks.queuePromptForTab }));
vi.mock("../../lib/agents/phoneHolds", () => ({ holdPhonePrompt: mocks.holdPhonePrompt }));
vi.mock("../../../mobile-web/src/markup/store", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/store")>()),
  loadLayer: mocks.loadLayer,
  saveLayer: mocks.saveLayer,
}));
vi.mock("../../../mobile-web/src/markup/rasterize", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/markup/rasterize")>()),
  layerPng: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
}));

import { PdfMarkupBar, PdfMarkupUndoConfirm } from "../../components/embed/pdf/PdfMarkupBar";
import { PdfMarkupAgentPanel } from "../../components/embed/pdf/PdfMarkupAgentPanel";
import { PdfMarkupDock } from "../../components/embed/pdf/PdfMarkupDock";
/** The harness shows the agent panel open throughout. */
const PINNED: ReadonlySet<string> = new Set(["ask-1:0"]);
import { PdfTickBadges, tickBadgesByPage } from "../../components/embed/pdf/PdfMarkupTicks";
import { usePdfMarkup } from "../../components/embed/pdf/usePdfMarkup";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { SETTLE_MS } from "../../../mobile-web/src/markup/submitState";
import { ARRIVAL_GUARD_MS } from "../../lib/viewers/markupQuestionPicks";
import { EMPTY_LAYER, addMark, type Layer, type Mark } from "../../../mobile-web/src/markup/layer";
import type { MarkupTick } from "../../lib/viewers/markupQuestions";
import { markupsFake } from "../helpers/markupsFake";

/** The `markups_*` commands (the file's markup object), bridged to the old
 *  store's mocks: a file with no object reads `loadLayer`'s record once, and
 *  every accepted write is heard by `saveLayer` with the whole layer. */
const bridged = () =>
  markupsFake({
    legacy: (path) => mocks.loadLayer(path),
    onSave: (path, layer) => void mocks.saveLayer(path, layer),
    // The ticks every tab left on the object (`markup_done` writes them there).
    ticks: () => (ticksFor ? [...ticksFor("s1"), ...ticksFor("s2")] : ticks === "missing" ? [] : ticks),
  });
let markups = bridged();

const PATH = "/home/u/paper/paper.pdf";
const SIZE: [number, number] = [595, 842];
const STROKE: Mark = { kind: "ink", color: "red", width: 1.7, points: [[10, 10, 0.5], [40, 30, 0.5]] };
const BOX: Mark = { kind: "box", color: "yellow", rect: [100, 200, 50, 10] };
const LAYER = addMark(addMark(EMPTY_LAYER, 1, SIZE, STROKE), 1, SIZE, BOX);
const UNDO_ID = "0123456789abcdef0123456789abcdef";

function agentTab(key: string, scheduleTargetId: string, label: string): TabEntry {
  return { key, label, cmd: "claude", cwd: "/home/u/paper", kind: "agent", scheduleTargetId } as TabEntry;
}

function Harness({ onReload = () => {}, expose }: { onReload?: () => void; expose?: (markup: ReturnType<typeof usePdfMarkup>) => void }) {
  const markup = usePdfMarkup({
    projectId: "p1",
    scope: "p1",
    path: PATH,
    active: true,
    visible: true,
    pageCount: 3,
    docSize: 9_000,
    docVersion: 0,
  });
  expose?.(markup);
  const badges = tickBadgesByPage(markup.edit.base, markup.ticks.groups).get(1) ?? [];
  return (
    <>
      <><PdfMarkupBar markup={markup} onDone={() => {}} /><PdfMarkupAgentPanel markup={markup} pinned={PINNED} onReload={onReload} /><PdfMarkupDock markup={markup} page={1} /><PdfMarkupUndoConfirm markup={markup} onReload={onReload} /></>
      <div data-testid="page-1">
        <PdfTickBadges badges={badges} size={SIZE} scale={1} disabled={markup.sending} onApprove={(marks) => markup.ticks.approve(1, marks)} />
      </div>
    </>
  );
}

/** The clock runs ahead by this much: past the badges' arrival guard. */
let skew = 0;
const settle = () => { skew += ARRIVAL_GUARD_MS; };
let clock: { mockRestore: () => void } | null = null;

let ticks: MarkupTick[] | "missing" = [];
let submitMode: { mode: string; undo: string | null } = { mode: "list", undo: null };
/** Holds the next `pdf_markup_undo` answer until released, when a test sets it. */
let undoGate: Promise<void> | null = null;
/** Per-tab ticks, when a test needs them to differ by tab. */
let ticksFor: ((target: string) => MarkupTick[]) | null = null;

const calls = (command: string) => mocks.invoke.mock.calls.filter(([name]) => name === command);
/** A tick or an ask changed: the backend rings both events. */
const ring = () =>
  act(() => {
    mocks.listeners.get("markup-mcp-changed")?.();
    mocks.objectHandlers.forEach((handler) => handler({ payload: { projectId: "p1" } }));
  });
const submitButton = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
const badges = () => within(screen.getByTestId("page-1")).queryAllByRole("button");
const lastSaved = (): Layer | undefined => {
  const saved = mocks.saveLayer.mock.calls as unknown as [string, Layer][];
  return saved[saved.length - 1]?.[1];
};

beforeEach(() => {
  skew = 0;
  const real = Date.now.bind(Date);
  clock = vi.spyOn(Date, "now").mockImplementation(() => real() + skew);
  ticks = [];
  ticksFor = null;
  submitMode = { mode: "list", undo: null };
  undoGate = null;
  mocks.listeners.clear();
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command: string, args: { scheduleTargetId: string }) => {
    const fromMarkups = markups.handle(command, args as Record<string, unknown> | undefined);
    if (fromMarkups) return fromMarkups;
    if (command === "file_mtime") return 1_790_000_000;
    if (command === "markup_mcp_list") return [];
    if (command === "markup_mcp_ticks") {
      if (ticks === "missing") throw "command markup_mcp_ticks not found";
      return ticksFor ? ticksFor(args.scheduleTargetId) : ticks;
    }
    if (command === "pdf_markup_submit") return { prompt: "Look at the marked copy.", marked: null, ...submitMode, noUndo: null };
    if (command === "pdf_markup_undo") await undoGate;
    if (command === "pdf_markup_undo_preview" || command === "pdf_markup_undo") return { files: [{ path: "paper.tex", change: "modified" }], more: 0, pdf: "restored" };
    return null;
  });
  mocks.queuePromptForTab.mockReset();
  mocks.queuePromptForTab.mockResolvedValue({ pruned: 0, id: "sched-1" });
  mocks.holdPhonePrompt.mockReset();
  mocks.loadLayer.mockReset();
  markups = bridged();
  mocks.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: 9_000, modified: 1_790_000_000 }, saved: 1 });
  mocks.saveLayer.mockClear();
  useTabsStore.setState({ tabsByScope: { p1: [agentTab("t1", "s1", "Claude")] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useSettingsStore.setState({ settings: null });
});
afterEach(() => {
  cleanup();
  clock?.mockRestore();
});

/** Submits the layer's two marks and answers the round id it went with. */
async function submitted(): Promise<string> {
  await waitFor(() => expect(submitButton().disabled).toBe(false));
  fireEvent.click(submitButton());
  await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalled());
  const round = calls("pdf_markup_submit")[0][1].round as string;
  await waitFor(() => expect(lastSaved()?.sent?.log?.[0]?.id).toBe(round));
  return round;
}

describe("desktop markup ticks", () => {
  it("sends a fresh round id with each Submit and logs the marks as sent", async () => {
    render(<Harness />);
    const round = await submitted();
    expect(round).toMatch(/^[a-z0-9]{8}$/);
    expect(lastSaved()?.sent?.log).toEqual([{ id: round, pages: { 1: [STROKE, BOX] } }]);
  });

  it("shows a ✓ on each ticked sent mark and approves one with a click — undoably", async () => {
    render(<Harness />);
    const round = await submitted();
    expect(badges()).toHaveLength(0);
    ticks = [{ round, page: 1, mark: 2 }];
    ring();
    await waitFor(() => expect(badges()).toHaveLength(1));
    expect(screen.getByText("1 done")).toBeTruthy();
    // Just outside the box's top-right corner, clear of the words under it.
    expect(badges()[0].style.left).toBe(`${150 + 2}px`);
    expect(badges()[0].style.top).toBe(`${200 - 2 - 22}px`);
    // Read off the file's markup object, not per tab.
    expect(calls("markup_mcp_ticks")).toHaveLength(0);
    settle();
    fireEvent.click(badges()[0]);
    await waitFor(() => expect(lastSaved()?.sent?.pages[1].marks).toEqual([STROKE]));
    expect(badges()).toHaveLength(0);
    expect(screen.queryByText("1 done")).toBeNull();
    // Undo brings the mark back, and its tick with it.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(lastSaved()?.sent?.pages[1].marks).toEqual([STROKE, BOX]));
    expect(badges()).toHaveLength(1);
  });

  it("a double click approves one mark, never the badge that slides under the pointer", async () => {
    render(<Harness />);
    const round = await submitted();
    ticks = [{ round, page: 1, mark: 1 }, { round, page: 1, mark: 2 }];
    ring();
    await waitFor(() => expect(badges()).toHaveLength(2));
    const first = badges()[0];
    settle();
    fireEvent.click(first, { detail: 1 });
    fireEvent.click(first, { detail: 2 });
    await waitFor(() => expect(lastSaved()?.sent?.pages[1].marks).toEqual([BOX]));
    expect(badges()).toHaveLength(1);
    // The approved mark's button went with it: the box's is a new one.
    expect(badges()[0]).not.toBe(first);
  });

  it("an approve for marks no longer on the page removes nothing", async () => {
    let approve: ((page: number, marks: readonly Mark[]) => void) | null = null;
    function Grab() {
      const markup = usePdfMarkup({ projectId: "p1", scope: "p1", path: PATH, active: true, visible: true, pageCount: 3, docSize: 9_000, docVersion: 0 });
      approve = markup.ticks.approve;
      return <><PdfMarkupBar markup={markup} onDone={() => {}} /><PdfMarkupAgentPanel markup={markup} pinned={PINNED} onReload={() => {}} /><PdfMarkupDock markup={markup} page={1} /><PdfMarkupUndoConfirm markup={markup} onReload={() => {}} /></>;
    }
    render(<Grab />);
    const round = await submitted();
    ticks = [{ round, page: 1, mark: 1 }, { round, page: 1, mark: 2 }];
    ring();
    expect(await screen.findByText("2 done")).toBeTruthy();
    const saves = mocks.saveLayer.mock.calls.length;
    // A badge drawn for an equal stroke that is gone, and one for the box on
    // another page.
    act(() => approve!(1, [{ ...STROKE }]));
    act(() => approve!(2, [BOX]));
    expect(screen.getByText("2 done")).toBeTruthy();
    expect(mocks.saveLayer.mock.calls.length).toBe(saves);
  });

  it("shows the ticks of every agent tab of the project, whichever the round went to", async () => {
    useTabsStore.setState({ tabsByScope: { p1: [agentTab("t1", "s1", "Claude"), agentTab("t2", "s2", "Codex")] } });
    render(<Harness />);
    const round = await submitted();
    ticksFor = (target) => (target === "s2" ? [{ round, page: 1, mark: 1 }] : []);
    ring();
    await waitFor(() => expect(badges()).toHaveLength(1));
  });

  it("Approve all removes every ticked mark and nothing else", async () => {
    mocks.loadLayer.mockResolvedValue({ layer: addMark(LAYER, 1, SIZE, { kind: "text", color: "black", at: [300, 300], size: 12, text: "keep" }), fingerprint: { size: 9_000, modified: 1_790_000_000 }, saved: 1 });
    render(<Harness />);
    const round = await submitted();
    ticks = [{ round, page: 1, mark: 1 }, { round, page: 1, mark: 2 }, { round: "other", page: 1, mark: 3 }];
    ring();
    expect(await screen.findByText("2 done")).toBeTruthy();
    settle();
    fireEvent.click(screen.getByRole("button", { name: "Approve all" }));
    await waitFor(() => expect(lastSaved()?.sent?.pages[1].marks).toEqual([{ kind: "text", color: "black", at: [300, 300], size: 12, text: "keep" }]));
    expect(screen.queryByText(/done$/)).toBeNull();
  });

  it("one remark written in many strokes wears one ✓, and its click approves every stroke", async () => {
    const strokes: Mark[] = Array.from({ length: 12 }, (_, i) => ({ kind: "ink", color: "red", width: 1, points: [[300 + i * 5, 400, 0.5], [304 + i * 5, 406, 0.5]] }));
    mocks.loadLayer.mockResolvedValue({ layer: strokes.reduce((layer, mark) => addMark(layer, 1, SIZE, mark), LAYER), fingerprint: { size: 9_000, modified: 1_790_000_000 }, saved: 1 });
    render(<Harness />);
    const round = await submitted();
    // The box (mark 2) and the twelve strokes (marks 3–14); the first stroke is far off.
    ticks = Array.from({ length: 13 }, (_, i) => ({ round, page: 1, mark: i + 2 }));
    ring();
    await waitFor(() => expect(badges()).toHaveLength(2));
    expect(screen.getByText("2 done")).toBeTruthy();
    settle();
    fireEvent.click(badges()[1], { detail: 1 });
    await waitFor(() => expect(lastSaved()?.sent?.pages[1].marks).toEqual([STROKE, BOX]));
    expect(badges()).toHaveLength(1);
  });

  it("a badge and Approve all take no click in the first moment after a badge appears — Approve all waits for the newest", async () => {
    render(<Harness />);
    const round = await submitted();
    ticks = [{ round, page: 1, mark: 1 }];
    ring();
    await waitFor(() => expect(badges()).toHaveLength(1));
    const saves = mocks.saveLayer.mock.calls.length;
    // A click right as it appears does nothing.
    fireEvent.click(badges()[0], { detail: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Approve all" }));
    expect(badges()).toHaveLength(1);
    expect(mocks.saveLayer.mock.calls.length).toBe(saves);
    settle();
    // The box is ticked too: its badge arrives now, and Approve all waits for it.
    ticks = [{ round, page: 1, mark: 1 }, { round, page: 1, mark: 2 }];
    ring();
    await waitFor(() => expect(screen.getByText("2 done")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Approve all" }));
    expect(screen.getByText("2 done")).toBeTruthy();
    settle();
    fireEvent.click(screen.getByRole("button", { name: "Approve all" }));
    await waitFor(() => expect(lastSaved()?.sent?.pages[1]).toBeUndefined());
    expect(badges()).toHaveLength(0);
  });

  it("shows no badge while the sent marks are hidden", async () => {
    render(<Harness />);
    const round = await submitted();
    ticks = [{ round, page: 1, mark: 1 }];
    ring();
    await waitFor(() => expect(badges()).toHaveLength(1));
    // The switch sits in the strip's ⋯ menu.
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Show sent marks" }));
    expect(badges()).toHaveLength(0);
    expect(screen.queryByText("1 done")).toBeNull();
  });

  it("shows no ticks while the object holds none", async () => {
    ticks = "missing";
    render(<Harness />);
    await submitted();
    const reads = calls("markups_read").length;
    ring();
    await waitFor(() => expect(calls("markups_read").length).toBeGreaterThan(reads));
    expect(badges()).toHaveLength(0);
    expect(screen.getByText("Sent — waiting for the agent")).toBeTruthy();
  });

  it("forgets an undone apply round: its ticks show nothing, the marks stay", async () => {
    submitMode = { mode: "apply", undo: UNDO_ID };
    const onReload = vi.fn();
    render(<Harness onReload={onReload} />);
    const round = await submitted();
    ticks = [{ round, page: 1, mark: 1 }];
    ring();
    await waitFor(() => expect(badges()).toHaveLength(1));
    act(() => useActivityStore.setState({ busyByTab: { "p1:t1": true }, attentionByTab: {} }));
    await screen.findByText("Agent is working…");
    act(() => useActivityStore.setState({ busyByTab: {}, attentionByTab: {} }));
    await screen.findByText(/^Agent finished/, undefined, { timeout: SETTLE_MS + 2_000 });
    fireEvent.click(screen.getByRole("button", { name: "Undo the agent's changes from this round" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(onReload).toHaveBeenCalled());
    await waitFor(() => expect(badges()).toHaveLength(0));
    expect(lastSaved()?.sent?.pages[1].marks).toEqual([STROKE, BOX]);
    expect(lastSaved()?.sent).not.toHaveProperty("log");
  }, SETTLE_MS + 8_000);

  it("forgets the undone round even when a newer Submit lands while the Undo is in flight", async () => {
    submitMode = { mode: "apply", undo: UNDO_ID };
    let markup!: ReturnType<typeof usePdfMarkup>;
    render(<Harness expose={(m) => { markup = m; }} />);
    const first = await submitted();
    act(() => useActivityStore.setState({ busyByTab: { "p1:t1": true }, attentionByTab: {} }));
    await screen.findByText("Agent is working…");
    act(() => useActivityStore.setState({ busyByTab: {}, attentionByTab: {} }));
    await screen.findByText(/^Agent finished/, undefined, { timeout: SETTLE_MS + 2_000 });
    let release!: () => void;
    undoGate = new Promise<void>((resolve) => { release = resolve; });
    fireEvent.click(screen.getByRole("button", { name: "Undo the agent's changes from this round" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls("pdf_markup_undo")).toHaveLength(1));
    // A second round goes out before the first Undo is answered.
    submitMode = { mode: "apply", undo: "f".repeat(32) };
    act(() => { markup.edit.add(1, SIZE, { kind: "box", color: "yellow", rect: [10, 300, 20, 20] }); });
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(submitButton());
    await waitFor(() => expect(calls("pdf_markup_submit")).toHaveLength(2));
    const second = calls("pdf_markup_submit")[1][1].round as string;
    await waitFor(() => expect(lastSaved()?.sent?.log?.map((entry) => entry.id)).toEqual([first, second]));
    release();
    await waitFor(() => expect(lastSaved()?.sent?.log?.map((entry) => entry.id)).toEqual([second]));
  }, SETTLE_MS + 8_000);
});
