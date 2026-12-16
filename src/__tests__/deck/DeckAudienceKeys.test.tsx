/**
 * The audience window's own keys (`DeckAudienceApp`): it forwards requests and
 * renders state, so what is checked is what it SENDS. Esc and a forward step
 * lift a blank before they do anything else, as on the presenter; Esc then
 * closes this window, not the talk; a modifier chord is not a talk key; and the
 * waiting screen says when no presenter answers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";

const { emit, listeners, order } = vi.hoisted(() => ({
  emit: vi.fn(async (..._a: unknown[]) => {}),
  listeners: new Map<string, (e: { payload: unknown }) => void>(),
  order: [] as string[],
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: (...a: unknown[]) => {
    order.push(String(a[0]));
    return emit(...a);
  },
  listen: async (event: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(event, cb);
    return () => listeners.delete(event);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/window", () => ({
  availableMonitors: async () => [{}, {}],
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
vi.mock("../../stores/settings", () => ({
  useSettingsStore: Object.assign(
    (select: (s: { load: () => Promise<void> }) => unknown) => select({ load: async () => {} }),
    { getState: () => ({ settings: null }) },
  ),
}));
vi.mock("../../hooks/useCrossWindowAppearance", () => ({ useCrossWindowAppearance: () => {} }));
vi.mock("../../lib/viewers/deck/fonts", () => ({ loadMetrics: async () => null, cssFontName: () => "" }));
vi.mock("../../components/embed/deck/AudienceInk", () => ({ AudienceInk: () => null }));

import { DeckAudienceApp } from "../../components/embed/deck/DeckAudienceApp";
import { PRESENT_CLOSED, PRESENT_NAV, presentStateEvent } from "../../lib/viewers/deck/present";
import { NO_ANSWER_MS } from "../../components/embed/present/useSeedRequest";

const LABEL = "present-abc";
const navs = () => emit.mock.calls.filter(([event]) => event === PRESENT_NAV).map(([, p]) => (p as { action: unknown }).action);

async function mount() {
  render(<DeckAudienceApp label={LABEL} />);
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

function blankWith(mode: "black" | "white" | null) {
  act(() => listeners.get(presentStateEvent(LABEL))?.({ payload: { index: 2, blank: mode } }));
}

const key = (k: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...init });

const settle = () => act(async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
});

beforeEach(() => {
  emit.mockClear();
  listeners.clear();
  order.length = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("<DeckAudienceApp /> keys", () => {
  it("Esc on a blanked screen lifts the blank and keeps the window", async () => {
    await mount();
    blankWith("black");
    key("Escape");
    await settle();
    expect(navs()).toEqual([{ kind: "blank", mode: "black" }]);
    expect(order).not.toContain("destroy");
  });

  it("Esc closes this window, telling the presenter first", async () => {
    await mount();
    blankWith(null);
    key("Escape");
    await settle();
    expect(navs()).toEqual([]);
    expect(order.filter((o) => o === PRESENT_CLOSED || o === "destroy")).toEqual([PRESENT_CLOSED, "destroy"]);
  });

  it("Shift+Esc ends the talk", async () => {
    await mount();
    key("Escape", { shiftKey: true });
    expect(navs()).toEqual([{ kind: "close" }]);
  });

  it("a forward step on a blanked screen only lifts the blank", async () => {
    await mount();
    blankWith("white");
    key("ArrowRight");
    expect(navs()).toEqual([{ kind: "blank", mode: "white" }]);
    blankWith(null);
    key("ArrowRight");
    expect(navs()[1]).toEqual({ kind: "next", from: 2 });
  });

  it("ignores modifier chords", async () => {
    await mount();
    key("w", { ctrlKey: true });
    key("ArrowRight", { altKey: true });
    expect(navs()).toEqual([]);
  });

  it("forwards a typed slide number on Enter", async () => {
    await mount();
    key("1");
    key("2");
    key("Enter");
    expect(navs()).toEqual([{ kind: "goto", slide: 11 }]);
  });
});

describe("<DeckAudienceApp /> waiting", () => {
  it("says when no presenter answers", async () => {
    vi.useFakeTimers();
    const view = render(<DeckAudienceApp label={LABEL} />);
    expect(view.container.querySelector(".present-no-answer")).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(NO_ANSWER_MS);
    });
    expect(view.container.querySelector(".present-no-answer")).toBeTruthy();
  });
});
