/**
 * The phone's open deck (`useDeckDocument`) against a fake desktop: what it
 * writes and when. Nothing is written without an edit; a save names the
 * version it read (content compare-and-swap) and sends the raw
 * `serializeDeck` text; a refusal (`file_changed`) is a hold that stops all
 * saving until Reload; a deck that parsed lossy, a folder that takes no
 * writes and a deck with no slides are read-only.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useDeckDocument } from "../../../mobile-web/src/components/deck/useDeckDocument";
import { addBlankAfter, setNotes } from "../../../mobile-web/src/components/deck/deckOps";
import { blankSlide, emptyDeck } from "../../../src/lib/viewers/deck/model";
import { parseDeck, serializeDeck } from "../../../src/lib/viewers/deck/sidecar";

const ROW = { token: "tok-deck", name: "talk.tabdeck.json", kind: "text/plain", size: 10, modified: 5 };
const DECK_TEXT = serializeDeck(parseDeck(serializeDeck({ ...emptyDeck(null), slides: [blankSlide(1), blankSlide(2)] }), null).deck);

type Desk = { text: string; version: string; saves: { url: string; body: string }[]; reads: number; saveReply: () => Response };
let desk: Desk;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  let n = 1;
  desk = {
    text: DECK_TEXT, version: "v1", saves: [], reads: 0,
    saveReply: () => json({ version: `v${++n}`, file: ROW }),
  };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") { desk.saves.push({ url, body: String(init.body) }); return desk.saveReply(); }
    if (url.includes("/files/deck")) { desk.reads += 1; return json({ text: desk.text, version: desk.version, base: null, assets: {} }); }
    return json({ error: "not_found" }, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (editable = true, debounce = 25) => renderHook(() => useDeckDocument("p1", "tok-deck", editable, debounce));
const ready = async (hook: ReturnType<typeof open>) => { await waitFor(() => expect(hook.result.current.load.status).toBe("ready")); };

describe("useDeckDocument", () => {
  it("reads the deck and writes nothing until it is edited, not even on close", async () => {
    const hook = open();
    await ready(hook);
    expect(hook.result.current.deck?.slides).toHaveLength(2);
    expect(hook.result.current.readOnly).toBeNull();
    await act(async () => { await hook.result.current.flush(); });
    hook.unmount();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(desk.saves).toHaveLength(0);
  });

  it("saves an edit after the quiet time, naming the version it read, then the new one", async () => {
    const hook = open();
    await ready(hook);
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "first")));
    expect(hook.result.current.save).toBe("dirty");
    await waitFor(() => expect(hook.result.current.save).toBe("saved"));
    expect(desk.saves).toHaveLength(1);
    expect(desk.saves[0].url).toContain("version=v1");
    expect(desk.saves[0].url).toContain("f=tok-deck");
    const expected = serializeDeck(setNotes(parseDeck(DECK_TEXT, null).deck, 0, "first"));
    expect(desk.saves[0].body).toBe(expected);
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "second")));
    await waitFor(() => expect(desk.saves).toHaveLength(2));
    expect(desk.saves[1].url).toContain("version=v2");
  });

  it("flush writes at once, and a burst of edits is one write", async () => {
    const hook = open(true, 10_000);
    await ready(hook);
    act(() => { hook.result.current.edit((d) => setNotes(d, 0, "a"), "notes"); hook.result.current.edit((d) => setNotes(d, 0, "ab"), "notes"); });
    expect(desk.saves).toHaveLength(0);
    let saved = false;
    await act(async () => { saved = await hook.result.current.flush(); });
    expect(saved).toBe(true);
    expect(desk.saves).toHaveLength(1);
    expect(hook.result.current.canUndo).toBe(true);
  });

  it("flushes what is pending when the editor closes", async () => {
    const hook = open(true, 10_000);
    await ready(hook);
    act(() => hook.result.current.edit((d) => setNotes(d, 1, "late")));
    hook.unmount();
    await waitFor(() => expect(desk.saves).toHaveLength(1));
  });

  it("writes nothing for an edit undone back to what the file holds", async () => {
    const hook = open();
    await ready(hook);
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "x")));
    act(() => hook.result.current.undo());
    await act(async () => { await hook.result.current.flush(); });
    expect(desk.saves).toHaveLength(0);
    expect(hook.result.current.save).toBe("clean");
    act(() => hook.result.current.redo());
    expect(hook.result.current.deck?.slides[0].notes).toBe("x");
    await act(async () => { await hook.result.current.flush(); });
    expect(desk.saves).toHaveLength(1);
  });

  it("holds on file_changed: no more writes, edits ignored, until Reload drops them", async () => {
    desk.saveReply = () => json({ error: "file_changed" }, 409);
    const hook = open();
    await ready(hook);
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "mine")));
    await waitFor(() => expect(hook.result.current.save).toBe("held"));
    expect(hook.result.current.saveError).toBe("file_changed");
    const writes = desk.saves.length;
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "more")));
    expect(hook.result.current.deck?.slides[0].notes).toBe("mine");
    await act(async () => { expect(await hook.result.current.flush()).toBe(false); });
    expect(desk.saves).toHaveLength(writes);
    // The desktop's version is what Reload shows; the phone's edit is gone.
    desk.text = serializeDeck(setNotes(parseDeck(DECK_TEXT, null).deck, 1, "desktop"));
    desk.version = "v9";
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.deck?.slides[1].notes).toBe("desktop"));
    expect(hook.result.current.deck?.slides[0].notes).toBe("");
    expect(hook.result.current.save).toBe("clean");
    expect(hook.result.current.canUndo).toBe(false);
  });

  it("says a failed write and tries again on the next flush, keeping the edit", async () => {
    desk.saveReply = () => json({ error: "deck_failed" }, 500);
    const hook = open();
    await ready(hook);
    act(() => hook.result.current.edit((d) => addBlankAfter(d, 0)));
    await waitFor(() => expect(hook.result.current.save).toBe("failed"));
    expect(hook.result.current.saveError).toBe("deck_failed");
    expect(hook.result.current.deck?.slides).toHaveLength(3);
    desk.saveReply = () => json({ version: "v2", file: ROW });
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    expect(hook.result.current.save).toBe("saved");
  });

  it("a save whose answer was lost, but landed, is not mistaken for the desktop's change", async () => {
    // The desktop keeps the first write; the phone only hears the connection drop.
    let lost = true;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        desk.saves.push({ url, body: String(init.body) });
        if (!url.includes(`version=${desk.version}`)) return json({ error: "file_changed" }, 409);
        desk.text = String(init.body);
        desk.version = `v${desk.saves.length + 1}`;
        if (lost) { lost = false; throw new TypeError("network dropped"); }
        return json({ version: desk.version, file: ROW });
      }
      desk.reads += 1;
      return json({ text: desk.text, version: desk.version, base: null, assets: {} });
    }));
    const hook = open(true, 10_000);
    await ready(hook);
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "first")));
    await act(async () => { expect(await hook.result.current.flush()).toBe(false); });
    expect(hook.result.current.save).toBe("failed");
    act(() => hook.result.current.edit((d) => setNotes(d, 1, "second")));
    await act(async () => { expect(await hook.result.current.flush()).toBe(true); });
    // No hold: the phone found its own text on disk, took its version and wrote on.
    expect(hook.result.current.save).toBe("saved");
    expect(desk.text).toBe(serializeDeck(setNotes(setNotes(parseDeck(DECK_TEXT, null).deck, 0, "first"), 1, "second")));
    // And a change that is not ours is still a hold.
    desk.text = serializeDeck(setNotes(parseDeck(DECK_TEXT, null).deck, 0, "desktop"));
    desk.version = "v9";
    act(() => hook.result.current.edit((d) => setNotes(d, 1, "third")));
    await act(async () => { expect(await hook.result.current.flush()).toBe(false); });
    expect(hook.result.current.save).toBe("held");
  });

  it("opens read-only without the upload switch, with no slides, and when parsing would lose something", async () => {
    let hook = open(false);
    await ready(hook);
    expect(hook.result.current.readOnly).toBe("uploads");
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "x")));
    expect(hook.result.current.deck?.slides[0].notes).toBe("");
    await act(async () => { await hook.result.current.flush(); });
    expect(desk.saves).toHaveLength(0);
    hook.unmount();

    desk.text = serializeDeck({ ...emptyDeck(null), slides: [] });
    hook = open();
    await ready(hook);
    expect(hook.result.current.readOnly).toBe("empty");
    hook.unmount();

    desk.text = JSON.stringify({ ...(JSON.parse(DECK_TEXT) as object), version: 99 });
    hook = open();
    await ready(hook);
    expect(hook.result.current.readOnly).toBe("lossy");
    expect(hook.result.current.lossReason).toBeTruthy();
    act(() => hook.result.current.edit((d) => setNotes(d, 0, "x")));
    await act(async () => { await hook.result.current.flush(); });
    expect(desk.saves).toHaveLength(0);
  });

  it("reports a file it cannot read as a deck, and one too large", async () => {
    desk.text = "not json at all";
    let hook = open();
    await waitFor(() => expect(hook.result.current.load.status).toBe("error"));
    expect(hook.result.current.load).toMatchObject({ parse: true, tooLarge: false });
    hook.unmount();
    vi.stubGlobal("fetch", vi.fn(async () => json({ error: "file_too_large" }, 413)));
    hook = open();
    await waitFor(() => expect(hook.result.current.load.status).toBe("error"));
    expect(hook.result.current.load).toMatchObject({ tooLarge: true, code: "file_too_large" });
  });
});
