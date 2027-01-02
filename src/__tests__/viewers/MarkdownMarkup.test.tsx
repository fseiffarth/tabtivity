/**
 * Mark up on a Markdown file (`MarkdownView` → `SheetMarkup`): the rendered
 * preview becomes sheets with a marking layer each, and Submit sends every
 * marked sheet as a page — a composed picture, the words under the marks, no
 * `picturePng`. jsdom has no layout, so the measuring and the picture are
 * faked here (their own tests: MeasureSheets, SheetPicture).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
// @ts-expect-error — no @types/node in this project; vitest runs in Node
import { readFileSync } from "node:fs";

const h = vi.hoisted(() => ({
  invoke: vi.fn(),
  queue: vi.fn(async () => ({ pruned: 0, id: "sched-1" })),
  disk: [] as (() => void)[],
  sheetPicture: vi.fn(async () => new Blob(["sheet"], { type: "image/png" })),
  pages: 2,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../stores/agents/agentPrompts", () => ({ queuePromptForTab: h.queue }));
vi.mock("../../lib/agents/phoneHolds", () => ({ holdPhonePrompt: vi.fn() }));
vi.mock("../../lib/useDiskReloadPoll", () => ({
  DISK_RELOAD_POLL_MS: 1500,
  useDiskReloadPoll: (_path: string, _scope: string | null, changed: () => void) => {
    h.disk.push(changed);
    return { current: null };
  },
}));
vi.mock("../../components/embed/pdf/sheetPicture", () => ({ sheetPicture: h.sheetPicture }));
vi.mock("../../components/embed/pdf/measureSheets", () => ({
  MAX_SHEETS: 500,
  // The last sheet is measured shorter, as the real one is.
  measureSheets: () => ({
    sheets: Array.from({ length: h.pages }, (_, i) => ({
      size: [800, i === h.pages - 1 ? 300 : 1100],
      runs: [{ str: "teh cat sat", transform: [14, 0, 0, 14, 40, 60], width: 80, height: 14, hasEOL: true }],
      boxes: [],
    })),
  }),
}));

import { MarkdownView } from "../../components/embed/fileViewer/MarkdownView";
import { FileScopeContext, PaneVisibleContext } from "../../lib/files/fileAccess";
import { DEFAULT_TEXT_MARKUP_APPLY, MAX_MARKUP_TEXT, defaultApply, defaultsOf, markupGate } from "../../lib/viewers/pdfMarkup";
import { DEFAULT_MARKUP_APPLY_INSTRUCTION, DEFAULT_TEXT_MARKUP_APPLY_INSTRUCTION } from "../../../mobile-web/src/markupInstruction";
import { decodeObject } from "../../../mobile-web/src/markup/wire";
import { markupOpenOf } from "../../../mobile-web/src/markup/openTarget";
import { EMPTY_LAYER, addMark, type Mark } from "../../../mobile-web/src/markup/layer";
import { useActivityStore } from "../../stores/activity";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { markupsFake } from "../helpers/markupsFake";

const PATH = "/p/docs/notes.md";
const STROKE: Mark = { kind: "ink", color: "red", width: 2, points: [[40, 200, 0.5], [120, 200, 0.5]] };
let text = "";
let markups = markupsFake();

function ui(path = PATH, scope = "proj") {
  return (
    <FileScopeContext.Provider value={scope}>
      <PaneVisibleContext.Provider value>
        <MarkdownView path={path} onOpenExternally={() => {}} />
      </PaneVisibleContext.Provider>
    </FileScopeContext.Provider>
  );
}
const markUp = () => screen.queryByRole("button", { name: /Mark up/ }) as HTMLButtonElement | null;
const layers = () => document.querySelectorAll(".file-viewer-sheet-layer");
const submitted = () => h.invoke.mock.calls.find(([command]) => command === "pdf_markup_submit")?.[1] as Record<string, unknown> | undefined;

async function open(path?: string, scope?: string) {
  render(ui(path, scope));
  await waitFor(() => expect(document.querySelector(".markdown-body")?.textContent).toContain("Title"));
}
async function enter() {
  fireEvent.click(markUp()!);
  await waitFor(() => expect(layers()).toHaveLength(h.pages));
}

beforeEach(() => {
  h.disk.length = 0;
  h.pages = 2;
  h.queue.mockClear();
  h.sheetPicture.mockClear();
  text = "# Title\n\nteh cat sat\n";
  markups = markupsFake({
    legacy: (path) => (path === PATH ? { layer: addMark(EMPTY_LAYER, 2, [800, 1100], STROKE), fingerprint: { size: 21, modified: 1 } } : null),
  });
  h.invoke.mockReset();
  h.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const known = markups.handle(cmd, args);
    if (known) return known;
    if (cmd === "read_file_text") return text;
    if (cmd === "file_mtime") return 1;
    if (cmd === "pdf_markup_submit") return { prompt: "Look at the marked document.", marked: null, mode: "list" };
    return null;
  });
  useTabsStore.setState({ tabsByScope: { proj: [{ key: "t1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", scheduleTargetId: "s1" } as TabEntry] } });
  useActivityStore.setState({ busyByTab: {}, attentionByTab: {} });
  useSettingsStore.setState({ settings: null });
});
afterEach(cleanup);

describe("Mark up on a Markdown file", () => {
  it("lays a layer over each sheet, all of one height, and gives the preview back", async () => {
    await open();
    await enter();
    expect([...layers()].map((one) => (one as HTMLElement).style.height)).toEqual(["1100px", "1100px"]);
    expect(document.querySelector(".file-viewer-sheet-doc .markdown-body h1")?.textContent).toBe("Title");
    fireEvent.click(markUp()!);
    await waitFor(() => expect(layers()).toHaveLength(0));
    expect(document.querySelector(".file-viewer-body .markdown-body h1")?.textContent).toBe("Title");
  });

  it("sends the marked sheet as a page with its words and no picture", async () => {
    await open();
    await enter();
    const send = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(send().disabled).toBe(false));
    fireEvent.click(send());
    await waitFor(() => expect(h.queue).toHaveBeenCalledWith("proj", "s1", "Look at the marked document."));
    const body = submitted()!;
    expect(body.path).toBe(PATH);
    expect(body.picturePng).toBeUndefined();
    expect(body.pages).toMatchObject([{ n: 2, size: [800, 1100], marks: [STROKE], layerPng: btoa("sheet"), composed: true }]);
    expect(h.sheetPicture).toHaveBeenCalledTimes(1);
    const change = (body.markup as { change: { kind?: string } } | undefined)?.change;
    expect(change?.kind ?? "text").toBe("text");
  });

  it("keeps the keys after a failed Submit: Escape still leaves the mode", async () => {
    const answer = h.invoke.getMockImplementation()!;
    h.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === "pdf_markup_submit") throw "markup_failed";
      return answer(cmd, args);
    });
    await open();
    await enter();
    const send = () => screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement;
    await waitFor(() => expect(send().disabled).toBe(false));
    send().focus();
    fireEvent.click(send());
    await waitFor(() => expect(submitted()).toBeTruthy());
    await waitFor(() => expect(send().disabled).toBe(false));
    expect(document.activeElement?.className).toBe("file-viewer-pdf-scroll");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(layers()).toHaveLength(0));
  });

  it("switches from Edit to the preview, and Edit leaves the mode", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(document.querySelector("textarea")).toBeTruthy());
    await enter();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(document.querySelector("textarea")).toBeTruthy());
    expect(layers()).toHaveLength(0);
  });

  it("reloads the agent's edit under the marks", async () => {
    await open();
    await enter();
    text = "# Title\n\nthe cat sat\n";
    await act(async () => h.disk[h.disk.length - 1]());
    await waitFor(() => expect(document.querySelector(".file-viewer-sheet-doc")?.textContent).toContain("the cat sat"));
    expect(layers()).toHaveLength(2);
  });

  /** Marking with reloading off, a new version on disk, then back to Edit
   *  with the read of it still under way. */
  async function leaveWithNewVersion() {
    useSettingsStore.setState({ settings: { pdf_markup_auto_reload: false, autosave: false } as never });
    await open();
    await enter();
    text = "# Title\n\nthe agent's text\n";
    act(() => h.disk[h.disk.length - 1]());
    await screen.findByTitle(/changed on disk/);
    let answer!: (ok: boolean) => void;
    const plain = h.invoke.getMockImplementation()!;
    h.invoke.mockImplementation((cmd: string, args?: Record<string, unknown>) =>
      cmd === "read_file_text"
        ? new Promise((done, fail) => { answer = (ok) => (ok ? done(text) : fail("gone")); })
        : plain(cmd, args));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    return answer;
  }

  it("keeps what is typed while a held-back version is read on leaving", async () => {
    const answer = await leaveWithNewVersion();
    const box = await waitFor(() => document.querySelector("textarea")!);
    fireEvent.change(box, { target: { value: "typed since" } });
    await act(async () => answer(true));
    expect(document.querySelector("textarea")!.value).toBe("typed since");
    expect(document.querySelector(".file-viewer-reload-banner")).toBeTruthy();
  });

  it("says the file changed when a held-back version cannot be read", async () => {
    const answer = await leaveWithNewVersion();
    await act(async () => answer(false));
    expect(document.querySelector(".file-viewer-reload-banner")).toBeTruthy();
  });

  it("is held back by unsaved edits", async () => {
    useSettingsStore.setState({ settings: { autosave: false } as never });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(await waitFor(() => document.querySelector("textarea")!), { target: { value: "# Draft" } });
    await waitFor(() => expect(markUp()!.getAttribute("aria-disabled") === "true" || markUp()!.disabled).toBe(true));
    expect(markUp()!.title).toContain("the document as saved");
  });

  it("is not offered outside a project or on a file that is no document by name", async () => {
    await open(PATH, "root");
    expect(markUp()).toBeNull();
    cleanup();
    await open("/p/docs/notes.txt");
    expect(markUp()).toBeNull();
  });
});

describe("the text kind", () => {
  it("has its own bound and default instruction", () => {
    const gate = (size: number) => markupGate({ scope: "p", source: "none", detached: false, size, maxSize: MAX_MARKUP_TEXT, textPath: "/p/a.html" }).show;
    expect([gate(MAX_MARKUP_TEXT), gate(MAX_MARKUP_TEXT + 1)]).toEqual([true, false]);
    expect(readFileSync("src-tauri/src/services/mobile_control/markup_text.rs", "utf8")).toContain("MAX_TEXT_SOURCE: usize = 4 * 1024 * 1024;");
    expect(MAX_MARKUP_TEXT).toBe(4 * 1024 * 1024);
    expect(defaultApply("text")).toBe(DEFAULT_TEXT_MARKUP_APPLY);
    expect(defaultApply("pdf")).not.toBe(DEFAULT_TEXT_MARKUP_APPLY);
    expect(defaultsOf("text")(true)).toBe(DEFAULT_TEXT_MARKUP_APPLY_INSTRUCTION);
    expect(defaultsOf("pdf")(true)).toBe(DEFAULT_MARKUP_APPLY_INSTRUCTION);
  });

  it("survives the wire, and the phone opens the file as a file", () => {
    const wire = { v: 1, id: "mk-00000001", kind: "text", file: { files: "a.md" }, created: "", updated: "", rev: 1, pages: {}, sent: {}, rounds: [], ticks: [] };
    expect(decodeObject(wire as never)?.kind).toBe("text");
    const open = markupOpenOf("p", { id: "mk-00000001", kind: "text", file: null, outbox: "20261216-120000-a.md" });
    expect(open?.file.kind).toBe("text/plain");
  });
});
