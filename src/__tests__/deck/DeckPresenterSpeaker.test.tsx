/**
 * The speaker's presenter window: the key layering (`presenter/presenterLogic`),
 * the remembered timer/notes settings, and the rendered console — the next
 * slide's number, the shortcut list, the grid's own cursor, and an audience
 * clicker waking a blanked screen without moving the talk.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { type Deck, blankSlide, emptyDeck, sequence } from "../../lib/viewers/deck/model";
import { PRESENT_NAV, PRESENT_READY, keyToAction, presentSeedEvent, presentStateEvent } from "../../lib/viewers/deck/present";
import { fake, install } from "../helpers/fakeMedia";
import {
  type KeyContext,
  gridPickAfter,
  navCommand,
  nextTalkSlide,
  presenterKey,
} from "../../components/embed/deck/presenter/presenterLogic";
import {
  DEFAULT_PRESENTER_PREFS,
  NOTES_SIZES,
  PRESENTER_PREFS_KEY,
  nextNotesSize,
  parsePresenterPrefs,
} from "../../components/embed/deck/presenter/presenterPrefs";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
const emitted: { event: string; payload: unknown }[] = [];
const listeners = new Map<string, (e: { payload: unknown }) => void>();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    // A clip's bytes: any non-empty buffer, the fake media element plays it.
    if (cmd === "read_file_bytes") return new ArrayBuffer(8);
    return null;
  }),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (event: string, handler: (e: { payload: unknown }) => void) => {
    listeners.set(event, handler);
    return () => listeners.delete(event);
  }),
  emit: vi.fn(async (event: string, payload: unknown) => {
    emitted.push({ event, payload });
  }),
}));

vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: () => Promise.resolve([]),
  getCurrentWindow: () => ({
    isFullscreen: () => Promise.resolve(true),
    isMaximized: () => Promise.resolve(true),
    setFullscreen: () => Promise.resolve(),
    maximize: () => Promise.resolve(),
    unmaximize: () => Promise.resolve(),
    setFocus: () => Promise.resolve(),
  }),
}));

vi.mock("../../components/embed/deck/deckBase", () => ({
  loadBase: vi.fn(async () => {
    throw new Error("no plate");
  }),
  renderPage: () => () => {},
  renderPdfPageToPng: vi.fn(async () => null),
}));

/** Four slides, the second skipped: the talk is slides 1, 3, 4. */
function deckFixture(): Deck {
  const d = emptyDeck("talk.pdf");
  d.slides = [0, 1, 2, 3].map((i) => ({ ...blankSlide(i + 1), id: `s${i}`, objects: [] }));
  d.slides[1].skip = true;
  return d;
}

const ctx = (over: Partial<KeyContext> = {}): KeyContext => ({
  help: false,
  grid: false,
  blank: null,
  goto: "",
  pick: 0,
  slideCount: 4,
  toolArmed: false,
  ...over,
});

describe("presenterKey", () => {
  it("peels one layer per Escape, topmost first, and ends the talk last", () => {
    const all = ctx({ help: true, goto: "1", grid: true, blank: "black" });
    expect(presenterKey("Escape", all)).toEqual({ kind: "peel", layer: "help" });
    expect(presenterKey("Escape", { ...all, help: false })).toEqual({ kind: "peel", layer: "goto" });
    expect(presenterKey("Escape", ctx({ grid: true, blank: "black" }))).toEqual({ kind: "peel", layer: "grid" });
    expect(presenterKey("Escape", ctx({ blank: "white" }))).toEqual({ kind: "peel", layer: "blank" });
    expect(presenterKey("Escape", ctx())).toEqual({ kind: "end" });
  });

  it("leaves Escape to an armed marker or laser (TODO V #98)", () => {
    expect(presenterKey("Escape", ctx({ toolArmed: true }))).toBeNull();
  });

  it("toggles the speaker's own layers", () => {
    expect(presenterKey("?", ctx())).toEqual({ kind: "toggle", what: "help" });
    expect(presenterKey("g", ctx())).toEqual({ kind: "toggle", what: "grid" });
    expect(presenterKey("N", ctx())).toEqual({ kind: "toggle", what: "notes" });
    expect(presenterKey("D", ctx())).toEqual({ kind: "toggle", what: "audience" });
  });

  it("toggles the video sound on M, in both windows' key maps", () => {
    expect(presenterKey("m", ctx())).toEqual({ kind: "toggle", what: "sound" });
    expect(presenterKey("M", ctx({ grid: true }))).toEqual({ kind: "toggle", what: "sound" });
    // The audience window forwards it as a request; the presenter maps it the same way.
    expect(keyToAction("m")).toEqual({ kind: "sound" });
    expect(navCommand({ kind: "sound" }, null)).toEqual({ kind: "toggle", what: "sound" });
    expect(navCommand({ kind: "sound" }, "black")).toEqual({ kind: "toggle", what: "sound" });
  });

  it("swaps the two screens on S", () => {
    expect(presenterKey("s", ctx())).toEqual({ kind: "swapScreens" });
    expect(presenterKey("S", ctx())).toEqual({ kind: "swapScreens" });
  });

  it("types a goto number and commits it with Enter, ahead of the grid cursor", () => {
    expect(presenterKey("1", ctx())).toEqual({ kind: "typed", goto: "1" });
    expect(presenterKey("2", ctx({ goto: "1" }))).toEqual({ kind: "typed", goto: "12" });
    expect(presenterKey("Enter", ctx({ goto: "3", grid: true, pick: 1 }))).toEqual({ kind: "goto", slide: 2 });
    expect(presenterKey("Enter", ctx({ grid: true, pick: 1 }))).toEqual({ kind: "goto", slide: 1 });
    expect(presenterKey("Enter", ctx())).toBeNull();
  });

  it("clears a pending number on an unclaimed key but ignores bare modifiers", () => {
    expect(presenterKey("x", ctx({ goto: "4" }))).toEqual({ kind: "typed", goto: "" });
    expect(presenterKey("x", ctx())).toBeNull();
    // Shift is pressed on the way to `?`: it must not drop the number.
    expect(presenterKey("Shift", ctx({ goto: "4" }))).toBeNull();
  });

  it("browses the grid instead of moving the talk (TODO V #102)", () => {
    expect(presenterKey("ArrowRight", ctx({ grid: true, pick: 1 }))).toEqual({ kind: "pick", slide: 2 });
    expect(presenterKey("End", ctx({ grid: true }))).toEqual({ kind: "pick", slide: 3 });
    // Blanking still works over the grid.
    expect(presenterKey("b", ctx({ grid: true }))).toEqual({ kind: "blank", mode: "black" });
  });

  it("lets the first advance only wake a blanked screen", () => {
    expect(presenterKey(" ", ctx({ blank: "black" }))).toEqual({ kind: "wake" });
    expect(presenterKey("ArrowLeft", ctx({ blank: "white" }))).toEqual({ kind: "wake" });
    // A whole-slide jump is deliberate enough to act.
    expect(presenterKey("ArrowDown", ctx({ blank: "black" }))).toEqual({
      kind: "move",
      action: { kind: "slide", delta: 1 },
    });
    expect(presenterKey(" ", ctx())).toEqual({ kind: "move", action: { kind: "next" } });
  });
});

describe("gridPickAfter and navCommand", () => {
  it("clamps the cursor to the deck", () => {
    expect(gridPickAfter({ kind: "prev" }, 0, 4)).toBe(0);
    expect(gridPickAfter({ kind: "next" }, 3, 4)).toBe(3);
    expect(gridPickAfter({ kind: "slide", delta: -1 }, 2, 4)).toBe(1);
    expect(gridPickAfter({ kind: "first" }, 2, 4)).toBe(0);
    expect(gridPickAfter({ kind: "last" }, 0, 0)).toBe(0);
  });

  it("maps a forwarded request the same way a local key maps", () => {
    expect(navCommand({ kind: "close" }, null)).toEqual({ kind: "end" });
    expect(navCommand({ kind: "blank", mode: "white" }, null)).toEqual({ kind: "blank", mode: "white" });
    expect(navCommand({ kind: "next", from: 2 }, "black")).toEqual({ kind: "wake" });
    expect(navCommand({ kind: "next", from: 2 }, null)).toEqual({ kind: "move", action: { kind: "next", from: 2 } });
  });
});

describe("nextTalkSlide", () => {
  it("numbers the next slide by its own place in the talk, past a skipped one", () => {
    const deck = deckFixture();
    const stops = sequence(deck);
    // From slide 1 (index 0) the next is slide index 2: talk slide 2 of 3.
    expect(nextTalkSlide(deck, stops, 0)).toEqual({ slide: 2, n: 2 });
    expect(nextTalkSlide(deck, stops, 1)).toEqual({ slide: 3, n: 3 });
    expect(nextTalkSlide(deck, stops, stops.length - 1)).toBeNull();
  });
});

describe("presenter prefs", () => {
  it("reads a stored record defensively", () => {
    expect(parsePresenterPrefs({ target: 20, notesSize: 17 })).toEqual({ target: 20, notesSize: 17 });
    expect(parsePresenterPrefs({ target: 7, notesSize: "big" })).toEqual(DEFAULT_PRESENTER_PREFS);
    expect(parsePresenterPrefs(null)).toEqual(DEFAULT_PRESENTER_PREFS);
    expect(parsePresenterPrefs([1, 2])).toEqual(DEFAULT_PRESENTER_PREFS);
  });

  it("cycles the notes size and wraps", () => {
    expect(nextNotesSize(13)).toBe(15);
    expect(nextNotesSize(NOTES_SIZES[NOTES_SIZES.length - 1])).toBe(NOTES_SIZES[0]);
    expect(nextNotesSize(999)).toBe(NOTES_SIZES[0]);
  });
});

// --- the rendered speaker view ---------------------------------------------

beforeEach(() => {
  calls.length = 0;
  emitted.length = 0;
  listeners.clear();
  localStorage.removeItem(PRESENTER_PREFS_KEY);
  if (!document.getElementById("root")) {
    const root = document.createElement("div");
    root.id = "root";
    document.body.appendChild(root);
  }
});

afterEach(() => {
  cleanup();
});

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

async function key(k: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: k, ...init }));
    await Promise.resolve();
  });
}

async function click(el: Element | null) {
  expect(el).toBeTruthy();
  await act(async () => {
    el!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
}

async function present(onClose = () => {}, deck: Deck = deckFixture()) {
  const { DeckPresenter } = await import("../../components/embed/deck/DeckPresenter");
  const view = render(
    <DeckPresenter
      deck={deck}
      doc={null}
      metrics={null}
      assets={new Map()}
      path="/p/talks/talk.json"
      scope={null}
      onClose={onClose}
    />,
  );
  await settle();
  return view;
}

const text = (sel: string) => document.querySelector(sel)?.textContent ?? "";

describe("DeckPresenter speaker view", () => {
  it("labels the next slide by its place in the talk", async () => {
    await present();
    await key("n");
    expect(text(".deck-presenter-notes-head")).toContain("Slide 1 / 3");
    expect(text(".deck-presenter-next")).toContain("Next: slide 2");
    await key(" ");
    expect(text(".deck-presenter-notes-head")).toContain("Slide 2 / 3");
    expect(text(".deck-presenter-next")).toContain("Next: slide 3");
  });

  it("opens the shortcut list with ? and closes it with Escape before ending the talk", async () => {
    const onClose = vi.fn();
    await present(onClose);
    await key("?", { shiftKey: true });
    expect(document.querySelector(".deck-presenter-help [role=dialog]")).toBeTruthy();
    await key("Escape");
    expect(document.querySelector(".deck-presenter-help")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does not type a goto number for a Ctrl chord", async () => {
    await present();
    await key("0", { ctrlKey: true });
    expect(document.querySelector(".deck-presenter-goto")).toBeNull();
    await key("3");
    expect(text(".deck-presenter-goto")).toContain("3");
  });

  it("goes to a slide typed into the bar's counter, without the digits reaching the talk keys", async () => {
    const onClose = vi.fn();
    await present(onClose);
    await key("n");
    await click(document.querySelector(".deck-presenter-bar .deck-presenter-pos"));
    const field = document.querySelector<HTMLInputElement>(".deck-goto-field input");
    expect(field?.value).toBe("1");
    expect(text(".deck-goto-field")).toContain("/ 4");
    await act(async () => {
      fireEvent.change(field!, { target: { value: "4x" } });
    });
    expect(field!.value).toBe("4");
    await act(async () => {
      fireEvent.keyDown(field!, { key: "4" });
    });
    // The window's goto prompt did not pick the digit up.
    expect(document.querySelector(".deck-presenter-goto")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(field!, { key: "Enter" });
    });
    expect(document.querySelector(".deck-goto-field")).toBeNull();
    // Overview slide 4 is the talk's third (slide 2 is skipped).
    expect(text(".deck-presenter-notes-head")).toContain("Slide 3 / 3");

    // Esc leaves the field and does not end the talk.
    await click(document.querySelector(".deck-presenter-bar .deck-presenter-pos"));
    const again = document.querySelector<HTMLInputElement>(".deck-goto-field input");
    expect(again?.value).toBe("4");
    await act(async () => {
      fireEvent.keyDown(again!, { key: "Escape" });
    });
    expect(document.querySelector(".deck-goto-field")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(text(".deck-presenter-notes-head")).toContain("Slide 3 / 3");
  });

  it("browses the grid without moving the talk, and Enter commits", async () => {
    await present();
    await key("n");
    await key("g");
    await key("ArrowRight");
    await key("ArrowRight");
    expect(document.querySelector(".deck-presenter-grid-cell.picked")?.textContent).toContain("3");
    expect(text(".deck-presenter-notes-head")).toContain("Slide 1 / 3");
    await key("Enter");
    expect(document.querySelector(".deck-presenter-grid")).toBeNull();
    expect(text(".deck-presenter-notes-head")).toContain("Slide 2 / 3");
  });

  it("remembers the target length and notes size for the next talk", async () => {
    const first = await present();
    await key("n");
    await click(document.querySelector('button[aria-label="Target duration"]'));
    await click(document.querySelector('button[aria-label="Notes text size"]'));
    first.unmount();
    expect(JSON.parse(localStorage.getItem(PRESENTER_PREFS_KEY) ?? "{}")).toEqual({ target: 5, notesSize: 22 });

    await present();
    await key("n");
    expect(text('button[aria-label="Target duration"]')).toBe("5 min");
    const notes = document.querySelector<HTMLElement>(".deck-presenter-notes");
    expect(notes?.style.getPropertyValue("--deck-notes-size")).toBe("22px");
  });

  it("opens the audience window as the talk starts, and D closes it", async () => {
    await present();
    expect(calls.filter((c) => c.cmd === "open_presenter_window")).toHaveLength(1);
    // The speaker's window shows the notes while the audience has the slides.
    expect(document.querySelector(".deck-presenter-notes")).not.toBeNull();
    await key("d");
    await settle();
    expect(calls.some((c) => c.cmd === "close_presenter_window")).toBe(true);
    expect(calls.filter((c) => c.cmd === "open_presenter_window")).toHaveLength(1);
  });

  it("lets an audience clicker wake a blanked screen without moving the talk", async () => {
    await present();
    const label = String(calls.find((c) => c.cmd === "open_presenter_window")?.args.label);
    const lastState = () =>
      emitted.filter((e) => e.event === presentStateEvent(label)).slice(-1)[0]?.payload as { index: number; blank: unknown };

    await key("b");
    expect(lastState()).toEqual({ index: 0, blank: "black" });
    const nav = listeners.get(PRESENT_NAV);
    expect(nav).toBeTruthy();
    await act(async () => {
      nav!({ payload: { label, action: { kind: "next", from: 0 } } });
      await Promise.resolve();
    });
    expect(lastState()).toEqual({ index: 0, blank: null });
    await act(async () => {
      nav!({ payload: { label, action: { kind: "next", from: 0 } } });
      await Promise.resolve();
    });
    expect(lastState()).toEqual({ index: 1, blank: null });
  });
});

// --- a video between two slides --------------------------------------------

/** Slide 0, then a video, then slide 1 (`sound` is the clip's own setting). */
function videoDeck(sound = false): Deck {
  const d = emptyDeck("talk.pdf");
  d.slides = [0, 1].map((i) => ({ ...blankSlide(i + 1), id: `s${i}`, objects: [] }));
  d.slides[0].after = {
    id: "v1",
    src: "clip.mp4",
    fit: "contain",
    background: "#000000",
    advance: { on: "manual" },
    poster: 0,
    ...(sound ? { sound: true } : {}),
  };
  return d;
}

describe("DeckPresenter video sound", () => {
  beforeEach(() => install());

  const audienceLabel = () => String(calls.find((c) => c.cmd === "open_presenter_window")?.args.label);
  const lastState = () =>
    emitted.filter((e) => e.event === presentStateEvent(audienceLabel())).slice(-1)[0]?.payload as {
      index: number;
      sound?: boolean;
    };
  const bar = () => document.querySelector('button[aria-label="Video sound"]');

  it("M on a video stop turns the sound on for the audience window only; elsewhere it does nothing", async () => {
    await present(() => {}, videoDeck());
    // On the first slide M has nothing to act on, and no sound button shows.
    await key("m");
    expect(lastState()).toEqual({ index: 0, blank: null });
    expect(bar()).toBeNull();

    await key(" ");
    expect(lastState()).toMatchObject({ index: 1, sound: false });
    expect(bar()).not.toBeNull();
    await settle();
    // Silent to begin with, in the speaker window as well.
    expect(fake(document.querySelector("video")).muted).toBe(true);

    await key("m");
    expect(lastState()).toMatchObject({ index: 1, sound: true });
    // The audience window plays it: the speaker's own copy stays muted.
    expect(fake(document.querySelector("video")).muted).toBe(true);
    expect(text(".deck-presenter-notes-head")).toContain("sound on");

    await key("m");
    expect(lastState()).toMatchObject({ sound: false });
  });

  it("forgets the live toggle once the talk leaves the clip", async () => {
    await present(() => {}, videoDeck());
    await key(" ");
    await key("m");
    expect(lastState()).toMatchObject({ sound: true });
    await key(" ");
    await key("ArrowLeft");
    expect(lastState()).toMatchObject({ index: 1, sound: false });
  });

  it("starts with sound when the clip says so, and M turns it off for this stop", async () => {
    await present(() => {}, videoDeck(true));
    await key(" ");
    expect(lastState()).toMatchObject({ sound: true });
    await key("m");
    expect(lastState()).toMatchObject({ sound: false });
  });

  it("takes an M forwarded from the audience window", async () => {
    await present(() => {}, videoDeck());
    await key(" ");
    const label = audienceLabel();
    await act(async () => {
      listeners.get(PRESENT_NAV)!({ payload: { label, action: { kind: "sound" } } });
      await Promise.resolve();
    });
    expect(lastState()).toMatchObject({ sound: true });
  });

  it("seeds a window that opens or reloads mid-clip with the live sound", async () => {
    await present(() => {}, videoDeck());
    await key(" ");
    await key("m");
    const label = audienceLabel();
    const seeds = () => emitted.filter((e) => e.event === presentSeedEvent(label));
    // The audience window asks for its seed (it asks until answered): the state
    // message sent before it listened is gone, so the seed must carry the sound.
    await act(async () => {
      listeners.get(PRESENT_READY)!({ payload: { label } });
      await Promise.resolve();
    });
    expect(seeds().slice(-1)[0]?.payload).toMatchObject({ index: 1, sound: true });
  });

  it("plays the sound in the speaker window when there is no audience window", async () => {
    await present(() => {}, videoDeck());
    await key("d"); // close the audience window
    await settle();
    await key(" ");
    await settle();
    expect(fake(document.querySelector("video")).muted).toBe(true);
    await key("m");
    await settle();
    expect(fake(document.querySelector("video")).muted).toBe(false);
  });

  it("previews the clip running, muted, in the Next box on the slide before it", async () => {
    await present(() => {}, videoDeck(true));
    await settle();
    const preview = document.querySelector(".deck-presenter-next-clip video");
    expect(preview).not.toBeNull();
    // A clip with its own sound on still previews silent: the room hears it, not the speaker's corner.
    expect(fake(preview).muted).toBe(true);
    expect(text(".deck-presenter-next-label")).toContain("Next · animation");
    expect(text(".deck-presenter-next-badge")).toBe("Video plays first");
    expect(text(".deck-presenter-next-then")).toBe("then slide 2");
    // On the clip itself the Next box is the slide after it again.
    await key(" ");
    await settle();
    expect(document.querySelector(".deck-presenter-next-clip")).toBeNull();
    expect(document.querySelectorAll("video")).toHaveLength(1);
  });
});
