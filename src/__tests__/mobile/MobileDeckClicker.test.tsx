/**
 * The phone's clicker (`mobile-web/src/components/deck`, plan Step 3): the
 * key mapping a Bluetooth clicker needs, the notes size the phone remembers,
 * the poll that stops while the page is hidden, a press that echoes the stop it
 * saw, the ended talk, and the project screen's card that draws nothing without
 * a talk. Behind a stubbed `fetch`, like `MobileDeckApi.test.ts`.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_NOTES_SIZE, NOTES_SIZE_KEY, NOTES_SIZES, clickerKey, elapsedNow, formatElapsed, parseNotesSize, stepDots, stepNotesSize,
} from "../../../mobile-web/src/components/deck/clickerLogic";
import { DeckClicker } from "../../../mobile-web/src/components/deck/DeckClicker";
import { DeckClickerEntry, PresentingCard } from "../../../mobile-web/src/components/deck/PresentingCard";
import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import type { PresentingTalk } from "../../../mobile-web/src/api";

const TALK: PresentingTalk = {
  id: "talk-1", name: "a.tabdeck.json", slide: 2, total: 5, step: 1, steps: 3, overlay: 1, overlays: 2,
  stop: 4, notes: "Say hello.\nThen the plan.", black: false, elapsedMs: 65_000, paused: true,
};

type Seen = { method: string; url: string; body: unknown };
let seen: Seen[];
let talks: PresentingTalk[];
let stepStatus: { status: number; body: unknown };

beforeEach(() => {
  seen = [];
  talks = [TALK];
  stepStatus = { status: 200, body: { seen: true } };
  try { localStorage.clear(); } catch { /* none */ }
  resetBackStackForTests();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    seen.push({ method, url, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (method === "POST") return new Response(JSON.stringify(stepStatus.body), { status: stepStatus.status });
    return new Response(JSON.stringify({ talks }), { status: 200 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
});

const gets = () => seen.filter((s) => s.method === "GET");
const posts = () => seen.filter((s) => s.method === "POST");
const press = (label: string | RegExp) => fireEvent.click(screen.getByRole("button", { name: label }));

describe("the clicker's pure parts", () => {
  it("maps the keys of a Bluetooth clicker and leaves chords and the rest alone", () => {
    const k = (key: string, over: Partial<KeyboardEvent> = {}) => clickerKey({ key, ctrlKey: false, metaKey: false, altKey: false, ...over });
    for (const key of ["ArrowRight", "PageDown", " "]) expect(k(key)).toBe("next");
    for (const key of ["ArrowLeft", "PageUp"]) expect(k(key)).toBe("prev");
    expect(k("b")).toBe("black");
    expect(k("B")).toBe("black");
    for (const key of ["ArrowDown", "ArrowUp", "Escape", "a", "Enter"]) expect(k(key)).toBeNull();
    expect(k("ArrowRight", { ctrlKey: true })).toBeNull();
    expect(k("b", { metaKey: true })).toBeNull();
  });

  it("steps the notes size within its ends and falls back on junk", () => {
    expect(stepNotesSize(DEFAULT_NOTES_SIZE, 1)).toBe(28);
    expect(stepNotesSize(NOTES_SIZES[0], -1)).toBe(NOTES_SIZES[0]);
    expect(stepNotesSize(NOTES_SIZES[NOTES_SIZES.length - 1], 1)).toBe(NOTES_SIZES[NOTES_SIZES.length - 1]);
    expect(stepNotesSize(7, 1)).toBe(28);
    expect(parseNotesSize("36")).toBe(36);
    expect(parseNotesSize("37")).toBe(DEFAULT_NOTES_SIZE);
    expect(parseNotesSize(null)).toBe(DEFAULT_NOTES_SIZE);
  });

  it("formats the clock and runs it on only while it runs", () => {
    expect(formatElapsed(65_000)).toBe("1:05");
    expect(formatElapsed(3_725_000)).toBe("1:02:05");
    expect(formatElapsed(-5)).toBe("0:00");
    expect(elapsedNow(1000, false, 100, 3100)).toBe(4000);
    expect(elapsedNow(1000, true, 100, 3100)).toBe(1000);
    expect(stepDots(2, 3)).toEqual([false, true, false]);
    expect(stepDots(9, 3)).toEqual([false, false, true]);
    expect(stepDots(1, 40)).toHaveLength(12);
  });
});

describe("DeckClicker", () => {
  const open = (onClose = vi.fn()) => render(<DeckClicker projectId="p 1" talkId="talk-1" onClose={onClose} />);

  it("shows the talk's place, notes and clock, and asks the project's presenting route", async () => {
    open();
    expect(await screen.findByText("Slide 2 / 5")).toBeTruthy();
    expect(screen.getByText(/Say hello\./)).toBeTruthy();
    expect(screen.getByText("1:05")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Step 1 of 3" })).toBeTruthy();
    expect(screen.getByText("Page 1 / 2")).toBeTruthy();
    expect(gets()[0].url).toBe("/api/v1/projects/p%201/presenting");
  });

  it("sends Next with the stop it saw, and a key does the same", async () => {
    open();
    await screen.findByText("Slide 2 / 5");
    press("Next");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({ url: "/api/v1/projects/p%201/presenting/talk-1/step", body: { action: "next", from: 4 } });
    fireEvent.keyDown(window, { key: "PageUp" });
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].body).toEqual({ action: "prev", from: 4 });
    fireEvent.keyDown(window, { key: "b" });
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2].body).toEqual({ action: "black" });
    press("Next slide");
    await waitFor(() => expect(posts()).toHaveLength(4));
    expect(posts()[3].body).toEqual({ action: "next_slide", from: 4 });
  });

  it("says the screen is black and that the next tap only wakes it", async () => {
    talks = [{ ...TALK, black: true }];
    open();
    expect(await screen.findByText(/The screen is black/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Black screen" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("says the talk ended, and presses nothing more, when the talk is gone or refused", async () => {
    open();
    await screen.findByText("Slide 2 / 5");
    stepStatus = { status: 404, body: { error: "not_presenting" } };
    press("Next");
    expect(await screen.findByText("The talk has ended.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next" }).hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await Promise.resolve();
    expect(posts()).toHaveLength(1);
  });

  it("ends when a poll no longer lists the talk", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    await screen.findByText("Slide 2 / 5");
    talks = [];
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    expect(await screen.findByText("The talk has ended.")).toBeTruthy();
    expect(screen.getByText("Slide 2 / 5")).toBeTruthy();
  });

  it("polls every second while visible and not at all while the page is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    await screen.findByText("Slide 2 / 5");
    const before = gets().length;
    await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    expect(gets().length).toBeGreaterThanOrEqual(before + 2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    const hidden = gets().length;
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(gets().length).toBe(hidden);
  });

  it("remembers the notes size per phone and asks to keep the screen awake", async () => {
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ release }));
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
    const view = open();
    await screen.findByText("Slide 2 / 5");
    expect(request).toHaveBeenCalledWith("screen");
    press("Larger notes");
    expect(localStorage.getItem(NOTES_SIZE_KEY)).toBe("28");
    view.unmount();
    await waitFor(() => expect(release).toHaveBeenCalled());
    Reflect.deleteProperty(navigator, "wakeLock");
    open();
    const notes = await screen.findByLabelText("Speaker notes");
    expect((notes as HTMLElement).style.fontSize).toBe("28px");
  });

  it("closes with its button", async () => {
    const onClose = vi.fn();
    open(onClose);
    await screen.findByText("Slide 2 / 5");
    press("Close the clicker");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("the project screen's card and a deck viewer's entry", () => {
  it("draws nothing without a talk, a card for each talk with one", async () => {
    talks = [];
    const view = render(<PresentingCard projectId="p1" />);
    await waitFor(() => expect(gets()).toHaveLength(1));
    expect(view.container.querySelector(".presenting-card")).toBeNull();
    view.unmount();

    talks = [TALK];
    render(<PresentingCard projectId="p1" />);
    expect(await screen.findByText("Presenting a.tabdeck.json")).toBeTruthy();
    expect(screen.getByText("Clicker · slide 2 of 5")).toBeTruthy();
    press("Open the clicker for a.tabdeck.json");
    expect(await screen.findByRole("dialog", { name: "Clicker" })).toBeTruthy();
  });

  it("names the folder of talks that share a deck name", async () => {
    talks = [{ ...TALK, id: "t-a", folder: "talks" }, { ...TALK, id: "t-b", folder: "spring" }];
    render(<PresentingCard projectId="p1" />);
    expect(await screen.findByText("Presenting a.tabdeck.json in talks")).toBeTruthy();
    expect(screen.getByText("Presenting a.tabdeck.json in spring")).toBeTruthy();
  });

  it("asks only for the open deck's own talk when it has a token", async () => {
    render(<DeckClickerEntry projectId="p1" deckName="a.tabdeck.json" deckToken="tok-a" />);
    await waitFor(() => expect(gets()).toHaveLength(1));
    expect(gets()[0].url).toBe("/api/v1/projects/p1/presenting?f=tok-a");
  });

  it("does not poll while the screen is covered", async () => {
    render(<PresentingCard projectId="p1" enabled={false} />);
    await Promise.resolve();
    expect(gets()).toHaveLength(0);
  });

  it("stops asking for good once the project's files are off", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({ method: init?.method ?? "GET", url: String(input), body: undefined });
      return new Response(JSON.stringify({ error: "files_off" }), { status: 404 });
    });
    render(<PresentingCard projectId="p1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(gets()).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    expect(gets()).toHaveLength(1);
  });

  it("offers a Clicker button only for the talk whose deck is open", async () => {
    const view = render(<DeckClickerEntry projectId="p1" deckName="other.tabdeck.json" />);
    await waitFor(() => expect(gets()).toHaveLength(1));
    expect(screen.queryByRole("button", { name: /Clicker/ })).toBeNull();
    view.unmount();
    render(<DeckClickerEntry projectId="p1" deckName="a.tabdeck.json" />);
    fireEvent.click(await screen.findByRole("button", { name: /Clicker/ }));
    expect(await screen.findByRole("dialog", { name: "Clicker" })).toBeTruthy();
  });
});
