/**
 * Loading a deck's video interstitials: which clips a window holds for a stop
 * (`videoWindow`), and `useDeckVideos`' blob-URL lifecycle with a fake file
 * read — a clip loads when it is wanted, is freed when it leaves the window,
 * and a failed read is remembered while it stays wanted.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { type Deck, type Interstitial, type Slide, blankSlide, emptyDeck, sequence } from "../../lib/viewers/deck/model";
import { videoWindow } from "../../lib/viewers/deck/present";

const read = vi.fn();
vi.mock("../../lib/files/fileAccess", () => ({
  readFileBytes: (...a: unknown[]) => read(...a),
}));

import { exportVideoPoster, gifKey, posterTarget, useDeckVideos } from "../../components/embed/deck/deckAssets";

function clip(id: string, src: string): Interstitial {
  return { id, src, fit: "contain", background: "#000000", advance: { on: "manual" }, poster: 0 };
}

/** Five slides; slide 1 and slide 3 carry a video, slide 2 a GIF. Slide 1 has a build step. */
function deckOf(): Deck {
  const slides: Slide[] = [0, 1, 2, 3, 4].map((i) => blankSlide(i + 1));
  slides[1] = { ...slides[1], after: clip("v1", "a.mp4") };
  slides[2] = { ...slides[2], after: clip("g1", "b.gif") };
  slides[3] = { ...slides[3], after: clip("v2", "c.webm") };
  return { ...emptyDeck("talk.pdf"), slides };
}

describe("videoWindow", () => {
  const deck = deckOf();
  const stops = sequence(deck);
  const ids = (i: number) => videoWindow(deck, stops, i).map((c) => c.id);
  const at = (slide: number) => stops.findIndex((s) => s.kind === "slide" && s.slide === slide);
  const clipStop = (slide: number) => stops.findIndex((s) => s.kind === "interstitial" && s.slide === slide);

  it("holds nothing far from a clip", () => {
    expect(ids(at(0))).toEqual([]);
  });

  it("loads a clip from the first stop of the slide before it", () => {
    expect(ids(at(1))).toEqual(["v1"]);
  });

  it("holds the clip while it plays and one stop after it (the way back)", () => {
    expect(ids(clipStop(1))).toEqual(["v1"]);
    expect(ids(clipStop(1) + 1)).toEqual(["v1"]);
  });

  it("frees it two stops later", () => {
    expect(ids(clipStop(1) + 2)).toEqual([]);
  });

  it("loads a clip from the first overlay page of its Beamer frame, not its last", () => {
    // Slides 0–3 are four pages of one frame; the clip follows the last page.
    const slides: Slide[] = [0, 1, 2, 3, 4].map((i) => ({ ...blankSlide(i + 1), anchor: { page: i + 1, frame: i < 4 ? 7 : 8 } }));
    slides[3] = { ...slides[3], after: clip("v1", "a.mp4") };
    const framed: Deck = { ...emptyDeck("talk.pdf"), slides };
    const all = sequence(framed);
    const held = (slide: number) =>
      videoWindow(framed, all, all.findIndex((s) => s.kind === "slide" && s.slide === slide)).map((c) => c.id);
    expect(held(0)).toEqual(["v1"]);
    expect(held(2)).toEqual(["v1"]);
    expect(held(4)).toEqual(["v1"]);
  });

  it("never holds a GIF, and at most two clips at once", () => {
    for (let i = 0; i < stops.length; i += 1) {
      const held = ids(i);
      expect(held).not.toContain("g1");
      expect(held.length).toBeLessThanOrEqual(2);
    }
    // After v1's neighbour and before v2: v1 is still one stop back, v2 is one ahead.
    expect(ids(at(3))).toEqual(["v2"]);
  });
});

describe("useDeckVideos", () => {
  let n = 0;
  beforeEach(() => {
    read.mockReset();
    n = 0;
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:fake-${(n += 1)}`);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const a = clip("v1", "clips/a.mp4");
  const b = clip("v2", "c.webm");

  it("reads a wanted clip once, resolved beside the deck, and exposes a blob URL", async () => {
    read.mockResolvedValue(new Uint8Array([1, 2, 3]));
    const { result, rerender } = renderHook(({ w }) => useDeckVideos(w, "deck/talk.tabdeck.json", "p1"), {
      initialProps: { w: [a] },
    });
    await waitFor(() => expect(result.current.videos.get(gifKey(a))).toBe("blob:fake-1"));
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith("deck/clips/a.mp4", "p1");
    rerender({ w: [a] });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("revokes a clip when it leaves the window and at unmount", async () => {
    read.mockResolvedValue(new Uint8Array([1]));
    const { result, rerender, unmount } = renderHook(({ w }) => useDeckVideos(w, "talk.tabdeck.json", null), {
      initialProps: { w: [a] },
    });
    await waitFor(() => expect(result.current.videos.size).toBe(1));
    rerender({ w: [b] });
    await waitFor(() => expect(result.current.videos.has(gifKey(b))).toBe(true));
    expect(result.current.videos.has(gifKey(a))).toBe(false);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:fake-1");
    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:fake-2");
  });

  it("remembers a failed read while the clip is wanted, and tries again after it left", async () => {
    read.mockRejectedValueOnce(new Error("gone")).mockResolvedValue(new Uint8Array([1]));
    const { result, rerender } = renderHook(({ w }) => useDeckVideos(w, "talk.tabdeck.json", null), {
      initialProps: { w: [a] },
    });
    await waitFor(() => expect(result.current.failed.has(gifKey(a))).toBe(true));
    rerender({ w: [a] });
    expect(read).toHaveBeenCalledTimes(1);
    rerender({ w: [] });
    await waitFor(() => expect(result.current.failed.size).toBe(0));
    rerender({ w: [a] });
    await waitFor(() => expect(result.current.videos.has(gifKey(a))).toBe(true));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not leak a URL when the clip left the window while its read ran", async () => {
    let finish: (v: Uint8Array) => void = () => {};
    read.mockReturnValue(new Promise<Uint8Array>((r) => (finish = r)));
    const { result, rerender } = renderHook(({ w }) => useDeckVideos(w, "talk.tabdeck.json", null), {
      initialProps: { w: [a] },
    });
    rerender({ w: [] });
    await act(async () => finish(new Uint8Array([1])));
    expect(result.current.videos.size).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:fake-1");
  });
});

describe("posterTarget and exportVideoPoster", () => {
  beforeEach(() => {
    read.mockReset();
  });

  it("keeps the saved still inside the deck's own figure folder", () => {
    expect(posterTarget("decks/talk.tabdeck.json", "g1")).toBe("decks/talk.tex-figures/g1-poster.png");
    // An id from untrusted JSON never reaches another folder or a stream/alias name.
    for (const id of ["../x", "a/b", "a\\b", "x:y", "EVIL~1", ""]) {
      expect(posterTarget("decks/talk.tabdeck.json", id)).toBeNull();
    }
  });

  const v = clip("v1", "a.mp4");

  it("takes the frame from the clip when the webview decodes it", async () => {
    read.mockResolvedValue(new Uint8Array([1]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const capture = vi.fn().mockResolvedValue(new Uint8Array([9, 9]));
    const png = await exportVideoPoster({ ...v, poster: 4200 }, "decks/talk.tabdeck.json", null, undefined, capture);
    expect(png).toEqual(new Uint8Array([9, 9]));
    expect(capture).toHaveBeenCalledWith("blob:x", 4200);
    expect(revoke).toHaveBeenCalledWith("blob:x");
    vi.restoreAllMocks();
  });

  it("uses the editor's own copy when it holds one, without reading the file", async () => {
    const capture = vi.fn().mockResolvedValue(new Uint8Array([7]));
    await exportVideoPoster(v, "talk.tabdeck.json", null, "blob:held", capture);
    expect(capture).toHaveBeenCalledWith("blob:held", 0);
    expect(read).not.toHaveBeenCalled();
  });

  it("falls back to the saved still when the clip cannot be decoded", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    read.mockImplementation(async (path: string) => {
      if (path.endsWith("-poster.png")) return new Uint8Array([137, 80]);
      return new Uint8Array([1]);
    });
    const capture = vi.fn().mockResolvedValue(null);
    const png = await exportVideoPoster(v, "decks/talk.tabdeck.json", "p", undefined, capture);
    expect(png).toEqual(new Uint8Array([137, 80]));
    expect(read).toHaveBeenLastCalledWith("decks/talk.tex-figures/v1-poster.png", "p");
    vi.restoreAllMocks();
  });

  it("is null when neither the clip nor a saved still is there", async () => {
    read.mockRejectedValue(new Error("gone"));
    expect(await exportVideoPoster(v, "talk.tabdeck.json", null, undefined, vi.fn())).toBeNull();
  });
});
