/**
 * The deck touch editor as the files library mounts it (`OutboxViewer`'s
 * `deck` prop): only a project-files deck of a listing that offers decks opens
 * as the editor — anything else stays the JSON text it is today; the editor
 * says why it is read-only, saves what was edited when it is closed, and holds
 * (Reload) when the desktop's file moved on.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OutboxViewer } from "../../../mobile-web/src/components/OutboxViewer";
import { blankSlide, emptyDeck } from "../../../src/lib/viewers/deck/model";
import { parseDeck, serializeDeck } from "../../../src/lib/viewers/deck/sidecar";

const FILE = { name: "talk.tabdeck.json", kind: "text/plain; charset=utf-8", size: 900, modified: 5, ref: "tok-deck" };
const ROW = { token: "tok-deck", name: FILE.name, kind: FILE.kind, size: 900, modified: 6 };
const DECK_TEXT = serializeDeck(parseDeck(serializeDeck({ ...emptyDeck(null), slides: [blankSlide(1), blankSlide(2)] }), null).deck);

let saves: { url: string; body: string }[];
let saveReply: () => Response;
let raw: string[];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  saves = [];
  raw = [];
  saveReply = () => json({ version: "v2", file: ROW });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url.includes("/files/deck")) { saves.push({ url, body: String(init.body) }); return saveReply(); }
    if (url.includes("/files/deck")) return json({ text: DECK_TEXT, version: "v1", base: null, assets: {} });
    if (url.includes("/files/raw")) { raw.push(url); return new Response(DECK_TEXT, { status: 200 }); }
    return json({ error: "not_found" }, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (props: Partial<Parameters<typeof OutboxViewer>[0]> = {}) => render(
  <OutboxViewer scope={{ files: "p1" }} file={FILE} onClose={() => {}} deck={{ editable: true }} {...props} />,
);

describe("the deck dispatch", () => {
  it("opens a project deck as the editor when the listing offers decks", async () => {
    show();
    expect(await screen.findByText("Slide 1 of 2")).toBeTruthy();
    expect(document.querySelector(".deck-phone")).not.toBeNull();
    // The editor reads the deck through its own route, never the raw bytes.
    expect(raw).toHaveLength(0);
  });

  it("keeps the text view without the listing's flag, on the remote side, and for other files", async () => {
    for (const props of [
      { deck: undefined },
      { scope: { files: "p1", on: "host" } as const },
      { file: { ...FILE, name: "notes.json" } },
    ]) {
      show(props);
      await waitFor(() => expect(raw.length).toBeGreaterThan(0));
      expect(document.querySelector(".deck-phone")).toBeNull();
      cleanup();
      raw = [];
    }
  });

  it("falls back to the text when the deck cannot be read as one", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/files/deck")) return json({ error: "file_too_large" }, 413);
      // Only the text view's own read counts: the editor's head polls
      // `/presenting` before the editor has given the file back.
      if (url.includes("/files/raw")) { raw.push(url); return new Response("{ big }", { status: 200 }); }
      return json({ error: "not_found" }, 404);
    }));
    show();
    expect(await screen.findByText("{ big }")).toBeTruthy();
    expect(raw.length).toBeGreaterThan(0);
    expect(document.querySelector(".deck-phone")).toBeNull();
  });
});

describe("the base plate", () => {
  it("is fetched by its sealed row and drawn by the sealed pdf frame, with no path anywhere", async () => {
    const base = { token: "tok-base", name: "talk.pdf", kind: "application/pdf", size: 4, modified: 1 };
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/files/deck")) return json({ text: DECK_TEXT, version: "v1", base, assets: {} });
      if (url.includes("/files/raw")) return new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 });
      return json({ error: "not_found" }, 404);
    }));
    show();
    await screen.findByText("Slide 1 of 2");
    const frame = document.querySelector("iframe.markup-frame") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.getAttribute("src")).toContain("pdf-frame.html");
    await waitFor(() => expect(urls.some((url) => url.includes("/files/raw?f=tok-base"))).toBe(true));
  });
});

describe("the editor", () => {
  it("is read-only without the upload switch and names it, and writes nothing on close", async () => {
    const onClose = vi.fn();
    show({ deck: { editable: false }, onClose });
    expect(await screen.findByText(/Read-only\. To edit here, switch on “Phone may add files to projects”/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Text" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saves).toHaveLength(0);
  });

  it("saves an edit when it is closed, then closes", async () => {
    const onClose = vi.fn();
    show({ onClose });
    await screen.findByText("Slide 1 of 2");
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saves).toHaveLength(1);
    expect(saves[0].url).toContain("version=v1");
    const written = parseDeck(saves[0].body, null).deck;
    expect(written.slides[0].objects).toHaveLength(1);
    expect(written.slides[0].objects[0]).toMatchObject({ kind: "text", text: "Text" });
  });

  it("holds when the file changed, offers Reload, and asks before closing over unsaved edits", async () => {
    saveReply = () => json({ error: "file_changed" }, 409);
    const onClose = vi.fn();
    show({ onClose });
    await screen.findByText("Slide 1 of 2");
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(await screen.findByText("The deck changed on the desktop.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    // The save was refused: closing asks instead of dropping the edit.
    expect(await screen.findByText("Close without saving?")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.queryByText("The deck changed on the desktop.")).toBeNull());
  });
});
