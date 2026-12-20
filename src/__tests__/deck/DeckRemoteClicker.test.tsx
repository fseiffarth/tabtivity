/**
 * The phone as a clicker, desktop half (`docs/phone_deck_plan.md` Step 3): a
 * running presenter publishes its talk on `DECK_REMOTE_STATE` under an id minted
 * at mount, and obeys a press only when it names that id — through the same
 * `onNav` path the audience window's keys take, so a stale `from` moves nothing
 * and a blanked screen wakes before it moves. The registry drops what it has
 * not heard from; the bridge's handlers answer only for the project's own talks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { type Deck, blankSlide, emptyDeck, sequence } from "../../lib/viewers/deck/model";
import {
  DECK_REMOTE_CMD,
  DECK_REMOTE_STATE,
  REMOTE_EXPIRY_MS,
  REMOTE_HEARTBEAT_MS,
  type RemoteTalkState,
  parseRemoteCommand,
  remoteNav,
} from "../../lib/viewers/deck/present";
import { applyNav } from "../../lib/viewers/deck/present";
import { remoteTalkState } from "../../components/embed/deck/presenter/presenterLogic";
import { liveTalks, parseRemoteEvent, useDeckRemoteStore } from "../../stores/deckRemote";
import { startClock } from "../../lib/viewers/talkClock";

const emitted: { event: string; payload: unknown }[] = [];
const listeners = new Map<string, (e: { payload: unknown }) => void>();

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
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

/** Four slides, the second skipped: the talk is slides 1, 3, 4. Notes on the first. */
function deckFixture(): Deck {
  const d = emptyDeck("talk.pdf");
  d.slides = [0, 1, 2, 3].map((i) => ({ ...blankSlide(i + 1), id: `s${i}`, objects: [] }));
  d.slides[0].notes = "Greet the room.";
  d.slides[1].skip = true;
  return d;
}

beforeEach(() => {
  emitted.length = 0;
  listeners.clear();
  useDeckRemoteStore.getState().clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function settle() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

async function key(k: string) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: k }));
    await Promise.resolve();
  });
}

async function present(scope: string | null = "p1") {
  const { DeckPresenter } = await import("../../components/embed/deck/DeckPresenter");
  const view = render(
    <DeckPresenter
      deck={deckFixture()}
      doc={null}
      metrics={null}
      assets={new Map()}
      gifs={new Map()}
      path="/p/talks/talk.tabdeck.json"
      scope={scope}
      onClose={() => {}}
    />,
  );
  await settle();
  return view;
}

const states = () => emitted.filter((e) => e.event === DECK_REMOTE_STATE).map((e) => e.payload as RemoteTalkState & { ended?: true });
const last = () => states().slice(-1)[0];
const press = async (payload: Record<string, unknown>) => {
  const handler = listeners.get(DECK_REMOTE_CMD);
  expect(handler).toBeTruthy();
  await act(async () => {
    handler!({ payload });
    await Promise.resolve();
  });
};

describe("the presenter publishes its talk", () => {
  it("publishes place, notes and clock under an opaque talk id, with the leaf name as its name", async () => {
    await present();
    const row = last();
    expect(row).toMatchObject({ scope: "p1", name: "talk.tabdeck.json", slide: 1, total: 3, step: 1, steps: 1, stop: 0, notes: "Greet the room.", black: false, paused: false });
    expect(row.talk).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    // The path rides the window-to-window event for the sidecar's file match
    // only; the bridge row and the phone never see it (MobileBridgePresent, deck.rs).
    expect(row.path).toBe("/p/talks/talk.tabdeck.json");
    await key(" ");
    expect(last()).toMatchObject({ slide: 2, stop: 1, notes: "" });
    expect(last().talk).toBe(row.talk);
  });

  it("republishes on a blank screen, beats while idle and says it ended on unmount", async () => {
    vi.useFakeTimers();
    const view = await present();
    await key("b");
    expect(last().black).toBe(true);
    const before = states().length;
    await act(async () => {
      vi.advanceTimersByTime(REMOTE_HEARTBEAT_MS + 10);
    });
    expect(states().length).toBeGreaterThan(before);
    const talk = last().talk;
    view.unmount();
    expect(last()).toEqual({ talk, ended: true });
  });

  it("publishes nothing and listens to nothing for the root console", async () => {
    await present(null);
    expect(states()).toHaveLength(0);
    expect(listeners.has(DECK_REMOTE_CMD)).toBe(false);
  });
});

describe("the presenter obeys a press addressed to it", () => {
  it("moves on its own talk id and ignores another's", async () => {
    await present();
    const talk = last().talk;
    await press({ talk: "someone-else", action: "next", from: 0 });
    expect(last().stop).toBe(0);
    await press({ talk, action: "next", from: 0 });
    expect(last()).toMatchObject({ stop: 1, slide: 2 });
  });

  it("moves one stop for a double tap or a retry: a stale from is refused", async () => {
    await present();
    const talk = last().talk;
    await press({ talk, action: "next", from: 0 });
    await press({ talk, action: "next", from: 0 });
    expect(last().stop).toBe(1);
    await press({ talk, action: "prev", from: 0 });
    expect(last().stop).toBe(1);
    await press({ talk, action: "prev", from: 1 });
    expect(last().stop).toBe(0);
  });

  it("wakes a blanked screen before it moves, and Black toggles it", async () => {
    await present();
    const talk = last().talk;
    await press({ talk, action: "black" });
    expect(last().black).toBe(true);
    await press({ talk, action: "next", from: 0 });
    expect(last()).toMatchObject({ black: false, stop: 0 });
    await press({ talk, action: "next", from: 0 });
    expect(last()).toMatchObject({ stop: 1 });
    await press({ talk, action: "black" });
    await press({ talk, action: "black" });
    expect(last().black).toBe(false);
  });

  it("steps a whole slide for next/previous slide and refuses anything else", async () => {
    await present();
    const talk = last().talk;
    await press({ talk, action: "next_slide", from: 0 });
    expect(last().slide).toBe(2);
    await press({ talk, action: "prev_slide", from: 1 });
    expect(last().slide).toBe(1);
    for (const action of ["end", "goto", "grid", "close", 3, undefined]) await press({ talk, action });
    expect(last()).toMatchObject({ slide: 1, stop: 0 });
  });
});

describe("the wire helpers", () => {
  it("maps a press onto the presenter's own navigation, stamped with from", () => {
    expect(remoteNav("next", 4)).toEqual({ kind: "next", from: 4 });
    expect(remoteNav("prev_slide", 2)).toEqual({ kind: "slide", delta: -1, from: 2 });
    expect(remoteNav("next")).toEqual({ kind: "next" });
    expect(remoteNav("next", -1)).toEqual({ kind: "next" });
    expect(remoteNav("black", 9)).toEqual({ kind: "blank", mode: "black" });
    // One blank button: it clears whichever blank is up, a white one too.
    expect(remoteNav("black", 9, "white")).toEqual({ kind: "blank", mode: "white" });
    expect(remoteNav("black", 9, "black")).toEqual({ kind: "blank", mode: "black" });
    const stops = sequence(deckFixture());
    expect(applyNav(stops, 1, remoteNav("next", 0))).toBe(1);
    expect(applyNav(stops, 0, remoteNav("next", 0))).toBe(1);
  });

  it("reads only well-formed commands", () => {
    expect(parseRemoteCommand({ talk: "t", action: "next", from: 3 })).toEqual({ talk: "t", action: "next", from: 3 });
    expect(parseRemoteCommand({ talk: "t", action: "end" })).toBeNull();
    expect(parseRemoteCommand({ action: "next" })).toBeNull();
    expect(parseRemoteCommand("next")).toBeNull();
  });

  it("counts frames, build steps and overlay pages, and cuts the notes", () => {
    const deck = deckFixture();
    deck.slides[2].objects = [{ build: { step: 2 } } as never];
    deck.slides[2].notes = "x".repeat(20_000);
    const stops = sequence(deck);
    const at = stops.findIndex((s) => s.kind === "slide" && s.slide === 2 && s.step === 1);
    const row = remoteTalkState("tt", "p1", "C:\\talks\\a.tabdeck.json", deck, stops, at, "black", startClock(1000), 4000)!;
    expect(row).toMatchObject({ name: "a.tabdeck.json", slide: 2, total: 3, step: 2, steps: 3, stop: at, black: true, elapsedMs: 3000, paused: false, at: 4000 });
    expect(row.notes).toHaveLength(8192);
    expect(row.overlay).toBeUndefined();
    expect(remoteTalkState("tt", "p1", "a", deck, stops, 99, null, startClock(0), 0)).toBeNull();
  });
});

describe("the registry", () => {
  const row = (over: Partial<RemoteTalkState> = {}): RemoteTalkState => ({
    talk: "t1", scope: "p1", name: "a.tabdeck.json", slide: 1, total: 3, step: 1, steps: 1, stop: 0, notes: "", black: false, elapsedMs: 1000, paused: false, at: 0, ...over,
  });

  it("keeps the latest row per talk, runs a clock on and drops what it has not heard from", () => {
    const store = useDeckRemoteStore.getState();
    store.ingest(row(), 10_000);
    store.ingest(row({ slide: 2 }), 11_000);
    store.ingest(row({ talk: "t2", scope: "p2" }), 11_000);
    expect(liveTalks("p1", 12_000)).toHaveLength(1);
    expect(liveTalks("p1", 12_000)[0]).toMatchObject({ slide: 2, elapsedMs: 2000 });
    expect(liveTalks("p1", 11_000 + REMOTE_EXPIRY_MS + 1)).toEqual([]);
    store.ingest(row({ paused: true, elapsedMs: 500 }), 20_000);
    expect(liveTalks("p1", 23_000)[0].elapsedMs).toBe(500);
  });

  it("removes an ended talk and refuses a malformed row", () => {
    const store = useDeckRemoteStore.getState();
    store.ingest(row(), 1000);
    store.ingest({ talk: "t1", ended: true }, 1500);
    expect(liveTalks("p1", 1600)).toEqual([]);
    store.ingest({ talk: "t1", slide: "1" }, 1700);
    store.ingest(null, 1700);
    expect(liveTalks("p1", 1800)).toEqual([]);
    expect(parseRemoteEvent({ ...row(), steps: -1 })).toBeNull();
  });
});
