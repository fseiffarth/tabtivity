/**
 * The agent panel's rounds list (`docs/markup_usability_plan.md`, step 4):
 * every round sent on the file while the view is open stays listed with its
 * own Undo (newest first); a round sent while the one before was still under
 * way carries that round's undo and puts both back; **Make these changes**
 * is the same round's follow-up, never a new row.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  queuePromptForTab: vi.fn(),
  holdPhonePrompt: vi.fn(),
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ status: "saved", stamp: 2 })),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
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
import { usePdfMarkup } from "../../components/embed/pdf/usePdfMarkup";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { SETTLE_MS } from "../../../mobile-web/src/markup/submitState";
import { EMPTY_LAYER, addMark, type Mark } from "../../../mobile-web/src/markup/layer";
import { markupsFake } from "../helpers/markupsFake";

/** The `markups_*` commands (the file's markup object), bridged to the old
 *  store's mocks: a file with no object reads `loadLayer`'s record once, and
 *  every accepted write is heard by `saveLayer` with the whole layer. */
const bridged = () =>
  markupsFake({
    legacy: (path) => mocks.loadLayer(path),
    onSave: (path, layer) => void mocks.saveLayer(path, layer),
  });
let markups = bridged();

const PATH = "/home/u/paper/paper.pdf";
const SIZE: [number, number] = [595, 842];
const STROKE: Mark = { kind: "ink", color: "red", width: 1.7, points: [[10, 10, 0.5], [40, 30, 0.5]] };
const MORE: Mark = { kind: "ink", color: "blue", width: 1.7, points: [[60, 60, 0.5], [90, 70, 0.5]] };
const LAYER = addMark(EMPTY_LAYER, 1, SIZE, STROKE);
const U1 = "0123456789abcdef0123456789abcdef";
const U2 = "fedcba9876543210fedcba9876543210";
const CHANGES = { files: [{ path: "paper.tex", change: "modified" }], more: 0, pdf: "restored" };
const PINNED: ReadonlySet<string> = new Set();

type Markup = ReturnType<typeof usePdfMarkup>;
let markup: Markup;
function Harness() {
  const m = usePdfMarkup({ projectId: "p1", scope: "p1", path: PATH, active: true, visible: true, pageCount: 3, docSize: 9_000, docVersion: 0 });
  markup = m;
  return <><PdfMarkupBar markup={m} onDone={() => {}} /><PdfMarkupAgentPanel markup={m} pinned={PINNED} onReload={() => {}} /><PdfMarkupUndoConfirm markup={m} onReload={() => {}} /></>;
}

const calls = (command: string) => mocks.invoke.mock.calls.filter(([name]) => name === command);
const sendButton = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
const rounds = () => screen.queryByRole("region", { name: "Rounds" });
const undoLive = () => screen.queryByRole("button", { name: "Undo the agent's changes from this round" });
const rowUndo = (n: number) => screen.queryByRole("button", { name: `Undo: Round ${n}` }) as HTMLButtonElement | null;
const work = (on: boolean) => act(() => useActivityStore.setState({ busyByTab: on ? { "p1:t1": true } : {}, attentionByTab: {} }));

function backend(mode: "apply" | "list" = "apply") {
  const ids = [U1, U2];
  let n = 0;
  mocks.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    const fromMarkups = markups.handle(command, args as Record<string, unknown> | undefined);
    if (fromMarkups) return fromMarkups;
    if (command === "file_mtime") return 1_790_000_000;
    if (command === "pdf_markup_submit") {
      const undo = ids[n++];
      // The backend records the round on the file's markup object.
      return markups.submitted(args, mode === "apply" ? { prompt: "Look.", marked: null, mode, undo, noUndo: null } : { prompt: "Look.", marked: null, mode });
    }
    if (command === "pdf_markup_undo_preview" || command === "pdf_markup_undo") return CHANGES;
    return null;
  });
}
const submit = async (queued: number) => {
  await waitFor(() => expect(sendButton().disabled).toBe(false));
  fireEvent.click(sendButton());
  await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalledTimes(queued));
};
const drawMore = async () => {
  act(() => { markup.edit.add(1, SIZE, MORE); });
  await waitFor(() => expect(sendButton().disabled).toBe(false));
};
/** The agent worked and is finished, its undo settled. */
const finish = async () => {
  work(true);
  await screen.findByText("Agent is working…");
  work(false);
  await screen.findByText(/^Agent finished/, undefined, { timeout: SETTLE_MS + 2_000 });
};
const confirmUndo = async () => {
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};

beforeEach(() => {
  mocks.invoke.mockReset();
  backend();
  mocks.queuePromptForTab.mockReset();
  let queued = 0;
  mocks.queuePromptForTab.mockImplementation(async () => ({ pruned: 0, id: `sched-${++queued}` }));
  mocks.holdPhonePrompt.mockReset();
  mocks.loadLayer.mockReset();
  markups = bridged();
  mocks.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: 9_000, modified: 1_790_000_000 }, saved: 1 });
  mocks.saveLayer.mockClear();
  useTabsStore.setState({ tabsByScope: { p1: [{ key: "t1", label: "Claude", cmd: "claude", cwd: "/home/u/paper", kind: "agent", scheduleTargetId: "s1" } as TabEntry] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useSettingsStore.setState({ settings: null });
});
afterEach(() => cleanup());

describe("the rounds list", () => {
  it("lists a finished round with its own Undo, greyed until the live round's Undo is done", async () => {
    render(<Harness />);
    await submit(1);
    // One round only: no list.
    expect(rounds()).toBeNull();
    await finish();
    await drawMore();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalledTimes(2));
    const list = await waitFor(() => { const section = rounds(); expect(section).not.toBeNull(); return section!; });
    expect(within(list).getByText("Round 1")).toBeTruthy();
    expect(within(list).getByText("1 mark")).toBeTruthy();
    expect(within(list).getByText("Finished")).toBeTruthy();
    // The agent works on round 2: round 1's Undo waits.
    work(true);
    await screen.findByText("Agent is working…");
    expect(rowUndo(1)!.disabled).toBe(true);
    work(false);
    await screen.findByText(/^Agent finished/, undefined, { timeout: SETTLE_MS + 2_000 });
    // Round 2 holds an undo of its own: it goes first.
    expect(rowUndo(1)!.disabled).toBe(true);
    expect(rowUndo(1)!.getAttribute("title")).toBe("Undo round 2 first");
    fireEvent.click(undoLive()!);
    await confirmUndo();
    await waitFor(() => expect(rowUndo(1)!.disabled).toBe(false));
    // The row's Undo runs the row's own id and marks it undone.
    fireEvent.click(rowUndo(1)!);
    await confirmUndo();
    expect(calls("pdf_markup_undo").map(([, args]) => (args as { undoId: string }).undoId)).toEqual([U2, U1]);
    expect(within(rounds()!).getByText("Undone")).toBeTruthy();
    expect(rowUndo(1)).toBeNull();
  });

  it("joins a round sent while the one before was under way: one Undo, both rounds' ticks forgotten", async () => {
    render(<Harness />);
    await submit(1);
    work(true);
    await screen.findByText("Agent is working…");
    // Round 2 goes out while round 1 is still working.
    await drawMore();
    fireEvent.click(sendButton());
    await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalledTimes(2));
    const list = await waitFor(() => { const section = rounds(); expect(section).not.toBeNull(); return section!; });
    expect(within(list).getByText("Continued in round 2")).toBeTruthy();
    expect(rowUndo(1)).toBeNull();
    work(false);
    await screen.findByText(/^Agent finished/, undefined, { timeout: SETTLE_MS + 2_000 });
    // One Undo — the first Submit's snapshot, settled at this round's finish.
    await waitFor(() => expect(calls("pdf_markup_undo_settle")).toEqual([["pdf_markup_undo_settle", { projectId: "p1", undoId: U1 }]]));
    expect(screen.getByText("Also undoes round 1")).toBeTruthy();
    expect(markup.edit.base.sent?.log?.map((entry) => entry.id)).toHaveLength(2);
    fireEvent.click(undoLive()!);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Also undoes round 1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(calls("pdf_markup_undo")).toHaveLength(1));
    expect((calls("pdf_markup_undo")[0][1] as { undoId: string }).undoId).toBe(U1);
    // The ticks of both rounds mean nothing now.
    await waitFor(() => expect(markup.edit.base.sent?.log ?? []).toHaveLength(0));
  });

  it("adds no row for Make these changes, the same round's follow-up", async () => {
    backend("list");
    render(<Harness />);
    await submit(1);
    await finish();
    fireEvent.click(await screen.findByRole("button", { name: /Make these changes/ }));
    await waitFor(() => expect(mocks.holdPhonePrompt).toHaveBeenCalledTimes(2));
    expect(rounds()).toBeNull();
    expect(markup.rounds).toHaveLength(0);
  });
});
