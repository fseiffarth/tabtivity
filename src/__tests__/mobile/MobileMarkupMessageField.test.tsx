/**
 * The message beside the main button (`MarkupView`, `MarkupMessageSheet`,
 * `docs/markup_usability_plan.md` decision 9): one tap from the Send button's
 * side, shown as set once it holds text, sent through `withMarkupMessage`,
 * cleared once a round went out and kept when sending failed. A blank message
 * sends exactly what is sent without the field.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPhoneMarkups } from "../helpers/phoneMarkupsFake";

import { EMPTY_LAYER, addMark } from "../../../mobile-web/src/markup/layer";
import { readMarkupDirect, readMarkupInstruction, withMarkupMessage, writeMarkupInstruction } from "../../../mobile-web/src/markupInstruction";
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

type Call = { url: string; body?: BodyInit | null };
function desktop(failUpload = false) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body });
    if (url.includes("/inbox?name=")) {
      if (failUpload) return new Response(JSON.stringify({ error: "inbox_full" }), { status: 507 });
      return new Response(JSON.stringify({ attachment: { name: "x", reference: `${NAMES.inboxDir}/x`, size: 6 } }), { status: 201 });
    }
    if (url.endsWith("/markup")) return new Response(JSON.stringify({ prompt: "Apply the changes.", marked: null }), { status: 200 });
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }));
  return calls;
}
const sentBody = (calls: Call[]) => JSON.parse(String(calls.find((call) => call.url.endsWith("/markup"))!.body));

async function open() {
  store.loadLayer.mockResolvedValue({ layer: LAYER, fingerprint: { size: PICTURE.size, modified: PICTURE.modified }, saved: 1 });
  render(<MarkupView tabId="t1" projectId="p1" scope={{ tab: "t1" }} file={PICTURE} onSend={(): MarkupSend => "sent"} onClose={() => {}} />);
  const image = screen.getByAltText("plot.png") as HTMLImageElement;
  Object.defineProperty(image, "naturalWidth", { value: 800 });
  Object.defineProperty(image, "naturalHeight", { value: 600 });
  fireEvent.load(image);
  await waitFor(() => expect((screen.getByRole("button", { name: "Send to agent" }) as HTMLButtonElement).disabled).toBe(false));
}
const sheet = () => within(screen.getByRole("dialog", { name: "Message for the agent" }));
const type = (text: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Message for the agent" }));
  fireEvent.change(sheet().getByRole("textbox"), { target: { value: text } });
  fireEvent.click(sheet().getByRole("button", { name: "Done" }));
};

beforeEach(() => {
  resetPhoneMarkups();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MarkupView · the message with a round", () => {
  it("is shown as set once it holds text, and Clear takes it away", async () => {
    desktop();
    await open();
    const button = screen.getByRole("button", { name: "Message for the agent" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    type("Only the first paragraph, please.");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Message added")).toBeTruthy();
    // The sheet keeps what was typed.
    fireEvent.click(button);
    expect((sheet().getByRole("textbox") as HTMLTextAreaElement).value).toBe("Only the first paragraph, please.");
    fireEvent.click(sheet().getByRole("button", { name: "Clear message" }));
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(sheet().getByRole("button", { name: "Done" }));
    expect(screen.queryByText("Message added")).toBeNull();
  });

  it("goes with the round through the instruction, and is cleared once the round is out", async () => {
    const calls = desktop();
    await open();
    type("Only the first paragraph, please.");
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/markup"))).toBe(true));
    expect(sentBody(calls).instruction).toBe(withMarkupMessage(readMarkupInstruction(), readMarkupDirect(), "Only the first paragraph, please."));
    expect(sentBody(calls).instruction).toContain("Only the first paragraph, please.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Message for the agent" }).getAttribute("aria-pressed")).toBe("false"));
    expect(screen.queryByText("Message added")).toBeNull();
  });

  it("goes before the reader's own instruction", async () => {
    writeMarkupInstruction("Fix only the typos.");
    const calls = desktop();
    await open();
    type("Mind the table.");
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/markup"))).toBe(true));
    const text: string = sentBody(calls).instruction;
    expect(text.indexOf("Mind the table.")).toBeLessThan(text.indexOf("Fix only the typos."));
  });

  it("sends exactly what it sent before when the message is blank", async () => {
    writeMarkupInstruction("Fix only the typos.");
    const calls = desktop();
    await open();
    type("   ");
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith("/markup"))).toBe(true));
    expect(sentBody(calls).instruction).toBe("Fix only the typos.");
    cleanup();
    localStorage.clear();
    // A fresh file: the first one's marks went out with its round.
    resetPhoneMarkups();
    const plain = desktop();
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    await waitFor(() => expect(plain.some((call) => call.url.endsWith("/markup"))).toBe(true));
    expect(sentBody(plain)).not.toHaveProperty("instruction");
  });

  it("is kept when sending fails", async () => {
    desktop(true);
    await open();
    type("Mind the table.");
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    expect(await screen.findByText(/could not be uploaded/)).toBeTruthy();
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Message for the agent" }).getAttribute("aria-pressed")).toBe("true");
  });
});
