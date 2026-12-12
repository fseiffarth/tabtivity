/**
 * The Home bloom's chat card, scrolled back (`useBloomChat` + `BloomChat`):
 * it opens on the newest turn, reads earlier turns in near the top without
 * moving what is being read, and stops where the chat begins.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getTranscript } = vi.hoisted(() => ({ getTranscript: vi.fn() }));
vi.mock("../../../mobile-web/src/api", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/api")>()),
  getTranscript,
  listOutbox: async () => [],
}));
vi.mock("../../../mobile-web/src/terminal/chatFiles", async (original) => ({
  ...(await original<typeof import("../../../mobile-web/src/terminal/chatFiles")>()),
  useChangedFiles: () => ({ files: [], more: false }),
}));

import { LanternBloom } from "../../../mobile-web/src/components/lantern/LanternBloom";
import type { TranscriptEntry } from "../../../mobile-web/src/api";
import type { LanternLook } from "../../../src/lib/lantern";

/** Every bubble is 100 px, the card shows 250. */
const ROW = 100;
const VIEW = 250;
let session: TranscriptEntry[] = [];

const answers = (count: number): TranscriptEntry[] => Array.from({ length: count }, (_, index) => ({ kind: "answer", text: `turn ${index}`, at: `t${index}` }));
const limits = () => getTranscript.mock.calls.map((call) => call[2] as number);
const bubbles = () => Array.from(document.querySelectorAll<HTMLElement>(".ln-bloom-turn"));
const card = () => document.querySelector<HTMLElement>(".ln-bloom-chat-list")!;
const open = () => render(<LanternBloom look={{} as LanternLook} glyph={null} label="Claude" tabId="tab-1" agent actions={[]} calm={false} onAction={() => {}} onClose={() => {}} />);

beforeEach(() => {
  getTranscript.mockReset();
  getTranscript.mockImplementation(async (_tab: string, _version: string | undefined, limit: number) => ({
    available: true, version: `v${limit}`, entries: session.slice(-limit), truncated: session.length > limit,
  }));
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(() => bubbles().length * ROW);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => VIEW);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => ROW);
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return bubbles().indexOf(this) * ROW; });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the bloom's chat card, scrolled back", () => {
  it("opens on the newest turn and reads no further on its own", async () => {
    session = answers(500);
    open();
    await waitFor(() => expect(bubbles()).toHaveLength(40));
    expect(card().scrollTop).toBe(40 * ROW);
    expect(limits()).toEqual([40]);
  });

  it("reads earlier turns in near the top and keeps the turn being read in place", async () => {
    session = answers(100);
    open();
    await waitFor(() => expect(bubbles()).toHaveLength(40));
    card().scrollTop = 130;
    fireEvent.scroll(card());
    // "turn 61" was at the top, 30 px of it scrolled past.
    await waitFor(() => expect(bubbles()).toHaveLength(100));
    expect(card().scrollTop).toBe(61 * ROW + 30);
    expect(limits()).toEqual([40, 160]);
    // The chat's beginning: nothing more to ask for.
    card().scrollTop = 0;
    fireEvent.scroll(card());
    await act(async () => {});
    expect(limits()).toEqual([40, 160]);
  });

  it("reads on past a stretch that holds only steps", async () => {
    session = [...answers(10), ...Array.from({ length: 60 }, (): TranscriptEntry => ({ kind: "step", text: "src/a.ts" }))];
    open();
    await waitFor(() => expect(bubbles()).toHaveLength(10));
    expect(screen.queryByText("No chat yet")).toBeNull();
    expect(limits()).toEqual([40, 160]);
  });

  it("stops at the most the desktop answers", async () => {
    session = Array.from({ length: 3000 }, (): TranscriptEntry => ({ kind: "step", text: "src/a.ts" }));
    open();
    await waitFor(() => expect(screen.getByText("No chat yet")).toBeTruthy());
    expect(limits().slice(-1)).toEqual([1000]);
  });
});
