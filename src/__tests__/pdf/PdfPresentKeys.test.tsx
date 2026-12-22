/**
 * The PDF present window's keys (`PdfPresentApp`): sheet turns, the typed goto,
 * the clicker's blank keys, a turn that only lifts a blank, and Esc that lifts
 * a blank before it closes, releasing the sleep hold before the window goes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

const { order } = vi.hoisted(() => ({ order: [] as string[] }));

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(async () => {}),
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string) => {
    order.push(cmd);
    return null;
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: async () => [],
  getCurrentWindow: () => ({
    isFullscreen: async () => true,
    setFullscreen: async () => {},
    onResized: async () => () => {},
    onCloseRequested: async () => () => {},
    destroy: async () => {
      order.push("destroy");
    },
  }),
}));
vi.mock("../../lib/files/fileAccess", () => ({
  fileMtime: async () => 1,
  readFileBytes: async () => new Uint8Array(1),
}));
vi.mock("../../lib/viewers/pdfLoad", () => ({
  loadPdf: async () => ({ numPages: 9, loadingTask: { destroy: () => {} }, getPage: async () => null }),
}));
vi.mock("../../lib/useDiskReloadPoll", () => ({ useDiskReloadPoll: () => {} }));
vi.mock("../../stores/settings", () => ({
  useSettingsStore: Object.assign(
    (select: (s: { load: () => Promise<void> }) => unknown) => select({ load: async () => {} }),
    { getState: () => ({ settings: null }) },
  ),
}));
vi.mock("../../hooks/useCrossWindowAppearance", () => ({ useCrossWindowAppearance: () => {} }));

import { PdfPresentApp } from "../../components/embed/pdf/PdfPresentApp";
import { pdfPresentLabel, readLastPresent, writeLastPresent } from "../../lib/viewers/pdfPresent";

const start = { path: "/p/talk.pdf", scope: "p", page: 3 };
const label = pdfPresentLabel(start.path);
const page = () => readLastPresent()?.page;
const key = (k: string) => fireEvent.keyDown(window, { key: k });
const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });

async function mount() {
  // Seeded from the curtain's record: the simplest seed a test can hand it.
  writeLastPresent({ ...start, resume: true });
  const view = render(<PdfPresentApp label={label} />);
  await settle();
  return view;
}

beforeEach(() => {
  localStorage.clear();
  order.length = 0;
});

afterEach(cleanup);

describe("<PdfPresentApp /> keys", () => {
  it("turns sheets with either case of n/p and stops at the ends", async () => {
    await mount();
    key("N");
    expect(page()).toBe(4);
    key("p");
    key("P");
    expect(page()).toBe(2);
    key("End");
    key(" ");
    expect(page()).toBe(9);
    key("Home");
    key("Backspace");
    expect(page()).toBe(1);
  });

  it("goes to a typed sheet on Enter, and Enter alone turns one", async () => {
    await mount();
    key("7");
    key("Enter");
    expect(page()).toBe(7);
    key("Enter");
    expect(page()).toBe(8);
  });

  it("a turn on a blanked screen only lifts the blank", async () => {
    const view = await mount();
    key(".");
    expect(view.container.querySelector(".pdf-present-blank.is-black")).toBeTruthy();
    key("ArrowRight");
    expect(view.container.querySelector(".pdf-present-blank")).toBeNull();
    expect(page()).toBe(3);
    key(",");
    expect(view.container.querySelector(".pdf-present-blank.is-white")).toBeTruthy();
  });

  it("Esc lifts a blank first, then closes with the sleep hold released first", async () => {
    const view = await mount();
    key("b");
    key("Escape");
    await settle();
    expect(view.container.querySelector(".pdf-present-blank")).toBeNull();
    expect(order).not.toContain("destroy");

    key("Escape");
    await settle();
    const tail = order.filter((o) => o === "presenter_release_sleep" || o === "destroy");
    expect(tail).toEqual(["presenter_release_sleep", "destroy"]);
  });

  it("leaves modifier chords alone", async () => {
    await mount();
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(page()).toBe(3);
  });

  it("as the browser client's overlay, closes back to the page on Esc and keeps the key from it", async () => {
    const onClose = vi.fn();
    const behind = vi.fn();
    window.addEventListener("keydown", behind);
    render(<PdfPresentApp label={label} inline={{ seed: { ...start, scope: "p" }, onClose }} />);
    await settle();
    key("Escape");
    await settle();
    window.removeEventListener("keydown", behind);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(order).not.toContain("destroy");
    expect(behind).not.toHaveBeenCalled();
  });
});
