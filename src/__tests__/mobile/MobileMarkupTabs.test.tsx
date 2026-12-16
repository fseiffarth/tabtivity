/**
 * The project's markups among its tabs: the Markups strip (`MarkupsSheet.tsx`
 * `MarkupCard`), the sheet with all of them and the drawer's ✎ Markups row,
 * read from the markup objects; the phone's own file cards (`filesPlace.ts`)
 * are only the PDFs read. Reopened, a markup's Submit goes to the tab its
 * newest round went to rather than opening another.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { phoneMarkups, resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark } from "../../../mobile-web/src/markup/layer";

const store = vi.hoisted(() => ({
  loadLayer: vi.fn(),
  saveLayer: vi.fn(async (..._args: unknown[]) => ({ status: "saved", stamp: 2 })),
  layerKeys: vi.fn(async (..._args: unknown[]) => [] as string[]),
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
import { Project } from "../../../mobile-web/src/screens/Project";
import { openFileTab, readFileTabs } from "../../../mobile-web/src/filesPlace";
import { resetProjectMarkupsForTests } from "../../../mobile-web/src/markup/projectMarkups";
import { storageKey } from "../../../src/lib/brand";
import type { TabRow } from "../../../mobile-web/src/api";



const PICTURE = { name: "20261001-120000-plot.png", original: "plot.png", kind: "image/png", size: 4_000, modified: 1_790_000_000 };
const LAYER = addMark(addMark(EMPTY_LAYER, 1, [800, 600], { kind: "ink", color: "red", width: 2, points: [[10, 10, 0.5], [40, 30, 0.5]] }),
  1, [800, 600], { kind: "ink", color: "red", width: 2, points: [[50, 50, 0.5], [80, 70, 0.5]] });
const AGENTS = [{ id: "agent-claude", label: "Claude Code", modes: [], default: true }];
const NEW_TAB = { id: "tab-new", label: "Claude Code", kind: "agent", available: true, viewer_busy: false };
const LINKED: TabRow = { id: "tab-old", label: "Paper review", kind: "agent", available: true, viewer_busy: false, agent_status: "working" };
const SOURCE = `outbox:${PICTURE.name}`;

type Call = { url: string; method: string; body?: BodyInit | null };

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** The sidecar: project detail (with `tabs`), outbox, tab create, inbox,
 * `/markup`, `/held`. */
function desktop(tabs: TabRow[] = []) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body });
    if (url === "/api/v1/projects/p1/outbox") return jsonResponse(200, { files: [PICTURE] });
    if (url === "/api/v1/projects/p1" && method === "GET") {
      return jsonResponse(200, { project: { id: "p1", label: "Alpha", status: "active" }, desktop_available: true, agents: AGENTS, tabs, files: false });
    }
    if (url === "/api/v1/projects/p1/tabs" && method === "POST") return jsonResponse(201, { tab: NEW_TAB });
    if (url.includes("/inbox?name=")) {
      const name = decodeURIComponent(url.split("name=")[1]);
      return jsonResponse(201, { attachment: { name, reference: `inbox/${name}`, size: 6 } });
    }
    if (url.endsWith("/markup")) return jsonResponse(200, { prompt: "Look at the marks", marked: null });
    if (url.endsWith("/held")) return jsonResponse(201, { id: "held-1" });
    return jsonResponse(200, {});
  }));
  return calls;
}

function showPicture() {
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
}

const submitButton = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;

beforeEach(() => {
  resetPhoneMarkups();
  resetProjectMarkupsForTests();
  localStorage.clear();
  store.loadLayer.mockReset();
  store.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
  store.saveLayer.mockClear();
  store.layerKeys.mockReset();
  store.layerKeys.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("filesPlace · the PDFs read", () => {
  const readPdf = (n: number) => ({ token: `tok-${n}`, name: `read-${n}.pdf`, kind: "application/pdf", size: n, modified: n, place: "" });

  it("keeps the newest twelve, a file once", () => {
    for (let n = 0; n < 20; n++) openFileTab("p1", readPdf(n));
    openFileTab("p1", { ...readPdf(15), token: "tok-15b" });
    const names = readFileTabs("p1").map((tab) => tab.name);
    expect(names).toHaveLength(12);
    expect(names[0]).toBe("read-15.pdf");
    expect(readFileTabs("p1")[0].token).toBe("tok-15b");
  });

  it("reads a markup's card an older build kept as a plain card", () => {
    const legacy = { token: "tok-l", name: "legacy.pdf", kind: "application/pdf", size: 1, modified: 1, place: "", tab: "tab-1", marked: true };
    localStorage.setItem(storageKey("mobile.fileTabs"), JSON.stringify({ p1: [legacy] }));
    expect(readFileTabs("p1")).toEqual([{ token: "tok-l", name: "legacy.pdf", kind: "application/pdf", size: 1, modified: 1, place: "", folder: undefined, from: undefined, label: undefined }]);
  });
});

describe("MarkupView · the tab the markup's rounds went to", () => {
  it("sends the next round to the tab the markup's newest round went to, opening none", async () => {
    const calls = desktop([LINKED]);
    phoneMarkups.current.seed(`outbox:${PICTURE.name}`, LAYER);
    phoneMarkups.current.round(`outbox:${PICTURE.name}`, { id: "r1", tab: LINKED.id, state: "done" });
    const show = vi.fn();
    render(<MarkupView projectId="p1" scope={{ project: "p1" }} file={PICTURE} onClose={vi.fn()}
      newTab={{ projectId: "p1", show, linked: (tabId) => (tabId === LINKED.id ? LINKED : undefined) }} />);
    showPicture();
    expect(await screen.findByText("Marks go to the Paper review tab.")).toBeTruthy();
    expect(screen.queryByText(/Send to agent opens a new tab of your default agent/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open tab" }));
    expect(show).toHaveBeenCalledWith(LINKED, expect.objectContaining({ file: PICTURE }));
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    fireEvent.click(submitButton());
    await waitFor(() => expect(calls.some((call) => call.url === "/api/v1/tabs/tab-old/held")).toBe(true));
    expect(calls.filter((call) => call.url === "/api/v1/projects/p1/tabs")).toHaveLength(0);
    expect(calls.some((call) => call.url === "/api/v1/tabs/tab-old/markup")).toBe(true);
  });
});

describe("Project screen · the Markups strip", () => {
  it("lists a markup among the tabs with what it needs and its tab's state, and opens it in Mark up", async () => {
    desktop([LINKED]);
    phoneMarkups.current.seed(SOURCE, LAYER, { kind: "image" });
    phoneMarkups.current.round(SOURCE, { id: "r1", tab: LINKED.id });
    render(<Project id="p1" back={() => {}} terminal={() => {}} />);
    const open = await screen.findByRole("button", { name: `Open markup of ${PICTURE.name}` });
    const card = open.closest(".markup-card") as HTMLElement;
    await waitFor(() => expect(card.textContent).toContain("Paper review is working"));
    expect(card.textContent).toContain("2 not sent");
    expect(within(card).getByRole("img", { name: /working/i })).toBeTruthy();

    fireEvent.click(open);
    expect(await screen.findByRole("button", { name: "Send to agent" })).toBeTruthy();
  });

  it("finishes a markup from its ⋯ after a confirm", async () => {
    desktop();
    phoneMarkups.current.seed(SOURCE, LAYER, { kind: "image" });
    const id = phoneMarkups.current.objects.get(SOURCE)!.id;
    render(<Project id="p1" back={() => {}} terminal={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: `More for ${PICTURE.name}` }));
    fireEvent.click(await screen.findByRole("button", { name: /^Finish/ }));
    expect(await screen.findByText("Finish this markup?")).toBeTruthy();
    expect(screen.getByText(/2 marks are still on this file/)).toBeTruthy();
    const finishes = screen.getAllByRole("button", { name: "Finish" });
    const confirm = finishes[finishes.length - 1];
    fireEvent.click(confirm);
    await waitFor(() => expect(phoneMarkups.current.finished).toEqual([id]));
    await waitFor(() => expect(screen.queryByRole("button", { name: `Open markup of ${PICTURE.name}` })).toBeNull());
  });

  it("shows three, and the sheet has them all in sections; the drawer's row opens it too", async () => {
    desktop();
    phoneMarkups.current.seed("outbox:a.pdf", LAYER);
    phoneMarkups.current.seed("outbox:b.pdf", LAYER);
    phoneMarkups.current.seed("outbox:c.pdf", LAYER);
    phoneMarkups.current.seed("outbox:d.pdf", EMPTY_LAYER, { message: "look" });
    phoneMarkups.current.ask("outbox:d.pdf", { id: "ask-1", questions: [{ question: "Which?", header: "Pick", options: [{ label: "A" }, { label: "B" }], multi_select: false, page: 1 }] }, "tab-old");
    render(<Project id="p1" back={() => {}} terminal={() => {}} />);
    const all = await screen.findByRole("button", { name: /All markups/ });
    expect(document.querySelectorAll(".markup-card")).toHaveLength(3);
    // The one with a question comes first.
    expect(document.querySelector(".markup-card")?.textContent).toContain("d.pdf");
    fireEvent.click(all);
    const sheet = await screen.findByRole("dialog", { name: "Markups" });
    expect(within(sheet).getByText("Needs you")).toBeTruthy();
    expect(within(sheet).getByText("Drafts")).toBeTruthy();
    expect(within(sheet).getByText("1 question")).toBeTruthy();
    expect(within(sheet).getAllByText("2 not sent")).toHaveLength(3);
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Markups" })).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Project menu" }));
    const row = await screen.findByRole("button", { name: /Markups.*1 wait on you/ });
    fireEvent.click(row);
    expect(await screen.findByRole("dialog", { name: "Markups" })).toBeTruthy();
  });
});
