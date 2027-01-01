/**
 * Sideways under Lantern (`docs/ui_redesign_plan.md`, step 4): a phone's two
 * edge rails, a tablet's list beside the open chat, New agent's project
 * picker, and above all that turning the device or crossing a tier never
 * remounts Home, the open chat or its composer. Classic keeps its screens.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error node:fs has no type declarations in this project (no @types/node)
import { readFileSync } from "node:fs";
import type { ActivityTab, TabRow } from "../../../mobile-web/src/api";
import { resumeAuth } from "../../../mobile-web/src/auth";

const chat = vi.hoisted(() => ({ mounts: 0 }));

vi.mock("../../../mobile-web/src/auth", () => ({
  hasPairedDevice: vi.fn(async () => true),
  resumeAuth: vi.fn(),
  logoutAuth: vi.fn(async () => undefined),
  pair: vi.fn(),
  finishOidcReturn: vi.fn(async () => null),
}));
vi.mock("../../../mobile-web/src/localLock", () => ({ hasLocalUnlock: vi.fn(async () => true), offlinePrfSupport: vi.fn(async () => "no") }));
vi.mock("../../../mobile-web/src/screens/LocalUnlock", () => ({
  LocalUnlock: ({ onUnlocked }: { onUnlocked: () => void }) => <button onClick={onUnlocked}>Unlock now</button>,
}));
vi.mock("../../../mobile-web/src/offline/keep", async (original) => ({ ...await original<object>(), pruneOfflineOnline: vi.fn() }));
// A chat that counts its mounts and holds a draft in its own state.
vi.mock("../../../mobile-web/src/screens/Terminal", () => ({
  Terminal: ({ tab, back, splitList }: { tab: TabRow; back: () => void; splitList?: { hidden: boolean; toggle: () => void } }) => {
    const [draft, setDraft] = useState("");
    useEffect(() => { chat.mounts += 1; }, []);
    return <main className="terminal-screen"><h1>chat {tab.id}</h1><textarea aria-label="draft" value={draft} onChange={(event) => setDraft(event.target.value)} /><button onClick={back}>Close chat</button>{splitList && <button onClick={splitList.toggle}>{splitList.hidden ? "Show list" : "Hide list"}</button>}</main>;
  },
}));
vi.mock("../../../mobile-web/src/screens/Project", () => ({ Project: ({ id }: { id: string }) => <main className="project-screen">project {id}</main> }));
vi.mock("../../../mobile-web/src/screens/Todo", () => ({ Todo: () => <div>todo board</div> }));

import { App } from "../../../mobile-web/src/App";
import { takeNewAgentRequest, requestNewAgent, useNewAgentRequest } from "../../../mobile-web/src/newAgentRequest";
import { PHONE_LANDSCAPE_QUERY, SPLIT_QUERY, TABLET_QUERY } from "../../../mobile-web/src/useTier";
import { storageKey } from "../../lib/brand";

const fetchMock = vi.fn();
const root = document.documentElement;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function tab(id: string, status: ActivityTab["agent_status"]): ActivityTab {
  return { id, label: id, kind: "agent", agent_label: "Claude", agent_status: status, available: true, viewer_busy: false, project_id: "p1", project_label: "Alpha" };
}

type Shape = "phone" | "sideways" | "tablet" | "split";
let shape: Shape = "phone";
const listeners = new Set<() => void>();
function matches(query: string) {
  if (query === TABLET_QUERY) return shape === "tablet" || shape === "split";
  if (query === SPLIT_QUERY) return shape === "split";
  if (query === PHONE_LANDSCAPE_QUERY) return shape === "sideways";
  return false;
}
/** The device turns or the window is resized. */
function turn(next: Shape) {
  act(() => {
    shape = next;
    for (const listener of [...listeners]) listener();
  });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  chat.mounts = 0;
  shape = "phone";
  listeners.clear();
  root.setAttribute("data-ui", "lantern");
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() { return matches(query); },
    media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(resumeAuth).mockResolvedValue({ kind: "paired" });
  fetchMock.mockImplementation(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("/api/v1/status")) return json({ hidden_sections: [] });
    if (url.startsWith("/api/v1/activity")) return json({ tabs: [tab("ask", "question"), tab("run", "working")], desktop_available: true });
    if (url.startsWith("/api/v1/alerts")) return json({ alerts: { enabled: false, items: [] } });
    if (url.startsWith("/api/v1/projects")) return json({ projects: [{ id: "p1", label: "Alpha", status: "active", live_sessions: 1 }, { id: "as", label: "Helper", kind: "assistant", status: "active", live_sessions: 0 }, { id: "rt", label: "root", kind: "root", status: "active", live_sessions: 0 }] });
    return json({ error: "not_found" }, 404);
  });
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" } as PerformanceNavigationTiming]);
  sessionStorage.setItem(storageKey("mobile.reloadGrace"), String(Date.now() - 1_000));
  vi.spyOn(window.history, "pushState").mockImplementation(() => {});
  vi.spyOn(window.history, "back").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  root.removeAttribute("data-ui");
  takeNewAgentRequest("p1");
});

const shell = () => document.querySelector(".tabbed") as HTMLDivElement;
const list = () => document.querySelector("main.home-screen") as HTMLElement;
const inboxRow = async (id: string) => (await waitFor(() => {
  const row = document.querySelector(`.inbox-row[data-steer-row="${id}"]`);
  expect(row).toBeTruthy();
  return row as HTMLButtonElement;
}));
const bar = () => within(screen.getByRole("navigation", { name: "Sections" }));
const rail = () => screen.queryByRole("complementary", { name: "Actions on this screen" });

describe("two panes on a tablet in landscape", () => {
  it("opens a row's chat beside the Inbox, marks the row, swaps and closes it", async () => {
    shape = "split";
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    expect(screen.getByRole("heading", { name: "chat ask" })).toBeTruthy();
    const node = list();
    expect(shell().className).toBe("tabbed split ln-beside-chat");
    expect((await inboxRow("ask")).getAttribute("aria-current")).toBe("true");
    expect((await inboxRow("run")).hasAttribute("aria-current")).toBe(false);

    fireEvent.click(await inboxRow("run"));
    expect(screen.getByRole("heading", { name: "chat run" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "chat ask" })).toBeNull();
    expect((await inboxRow("run")).getAttribute("aria-current")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
    expect(screen.queryByRole("textbox", { name: "draft" })).toBeNull();
    expect(list()).toBe(node);
    expect(screen.getByText("Nothing open")).toBeTruthy();
    expect((await inboxRow("run")).hasAttribute("aria-current")).toBe(false);
  });

  it("keeps the chat while the sections change the list, and leaves it for a full section", async () => {
    shape = "split";
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    fireEvent.change(screen.getByRole("textbox", { name: "draft" }), { target: { value: "half a sentence" } });
    fireEvent.click(bar().getByRole("button", { name: /Tools/ }));
    expect(screen.getByRole("heading", { level: 1, name: "Tools" })).toBeTruthy();
    fireEvent.click(bar().getByRole("button", { name: /You/ }));
    fireEvent.click(bar().getByRole("button", { name: /Projects/ }));
    expect(screen.getByRole("textbox", { name: "draft" })).toHaveProperty("value", "half a sentence");
    expect(chat.mounts).toBe(1);

    fireEvent.click(bar().getByRole("button", { name: /Tools/ }));
    fireEvent.click(screen.getByRole("button", { name: "To-do" }));
    expect(screen.getByText("todo board")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "draft" })).toBeNull();
  });

  it("turning never remounts the chat, its draft or the list", async () => {
    shape = "split";
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    fireEvent.change(screen.getByRole("textbox", { name: "draft" }), { target: { value: "keep me" } });
    const node = list();
    const box = screen.getByRole("textbox", { name: "draft" });
    for (const next of ["tablet", "split", "phone", "sideways", "split"] as Shape[]) {
      turn(next);
      expect(screen.getByRole("textbox", { name: "draft" })).toBe(box);
      expect(list()).toBe(node);
      expect(shell().hidden).toBe(next !== "split");
    }
    expect(box).toHaveProperty("value", "keep me");
    expect(chat.mounts).toBe(1);
  });

  it("keeps a chat opened upright when the tablet is turned, and Home when the chat is closed upright", async () => {
    shape = "tablet";
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    expect(document.querySelector(".tabbed")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "draft" }), { target: { value: "upright" } });
    turn("split");
    await inboxRow("ask");
    const node = list();
    turn("tablet");
    expect(screen.getByRole("textbox", { name: "draft" })).toHaveProperty("value", "upright");
    fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
    expect(list()).toBe(node);
    expect(shell().hidden).toBe(false);
    expect(chat.mounts).toBe(1);
  });

  it("folds the list away from the chat and brings it back, with the draft and the list kept", async () => {
    shape = "split";
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    fireEvent.change(screen.getByRole("textbox", { name: "draft" }), { target: { value: "wide" } });
    const node = list();
    fireEvent.click(screen.getByRole("button", { name: "Hide list" }));
    expect(shell().hidden).toBe(true);
    expect(shell().classList.contains("ln-beside-chat")).toBe(false);
    expect(localStorage.getItem(storageKey("mobile.splitListHidden"))).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "Show list" }));
    expect(shell().hidden).toBe(false);
    expect(shell().className).toBe("tabbed split ln-beside-chat");
    expect(list()).toBe(node);
    expect(screen.getByRole("textbox", { name: "draft" })).toHaveProperty("value", "wide");
    expect(chat.mounts).toBe(1);
  });

  it("opens a chat with the list folded when this device left it so, and closing it shows the list", async () => {
    shape = "split";
    localStorage.setItem(storageKey("mobile.splitListHidden"), "1");
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    expect(screen.getByRole("button", { name: "Show list" })).toBeTruthy();
    expect(document.querySelector(".ln-beside-chat")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
    await inboxRow("ask");
    expect(shell().hidden).toBe(false);
  });

  it("offers no list button upright", async () => {
    shape = "tablet";
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    expect(screen.queryByRole("button", { name: /(Hide|Show) list/ })).toBeNull();
  });

  it("leaves Classic's chat full-window", async () => {
    root.removeAttribute("data-ui");
    shape = "split";
    render(<App />);
    fireEvent.click(await screen.findByText("Alpha", { selector: "strong" }));
    expect(shell().className).toBe("tabbed split");
    fireEvent.click(bar().getByRole("button", { name: "To-do" }));
    expect(screen.queryByRole("button", { name: "New agent" })).toBeNull();
    expect(rail()).toBeNull();
  });
});

describe("a phone held sideways", () => {
  it("puts Search and New agent on the right edge, and only then", async () => {
    render(<App />);
    await inboxRow("ask");
    const node = list();
    expect(rail()).toBeNull();
    expect(within(node).getByRole("button", { name: "New agent" })).toBeTruthy();
    turn("sideways");
    expect(list()).toBe(node);
    expect(shell().classList.contains("ln-actions")).toBe(true);
    expect(within(rail()!).getByRole("button", { name: "New agent" })).toBeTruthy();
    expect(within(node).queryByRole("button", { name: "New agent" })).toBeNull();
    fireEvent.click(within(rail()!).getByRole("button", { name: "Search" }));
    await waitFor(() => expect(document.querySelector("input.search")).toBeTruthy());
    expect(list()).toBe(node);
    turn("phone");
    expect(rail()).toBeNull();
    expect(list()).toBe(node);
  });

  it("gives a chat the whole window, with its draft kept through a turn", async () => {
    render(<App />);
    fireEvent.click(await inboxRow("ask"));
    fireEvent.change(screen.getByRole("textbox", { name: "draft" }), { target: { value: "phone" } });
    turn("sideways");
    turn("phone");
    expect(screen.getByRole("textbox", { name: "draft" })).toHaveProperty("value", "phone");
    expect(rail()).toBeNull();
    expect(chat.mounts).toBe(1);
  });
});

describe("New agent", () => {
  it("asks which project, then opens it with the ask for its sheet", async () => {
    render(<App />);
    await inboxRow("ask");
    fireEvent.click(screen.getByRole("button", { name: "New agent" }));
    const sheet = await screen.findByRole("dialog", { name: "New agent in…" });
    const row = await within(sheet).findByRole("button", { name: /Alpha/ });
    // Neither the assistant nor the root console is a project to pick.
    expect(within(sheet).queryByRole("button", { name: /Helper|root/ })).toBeNull();
    fireEvent.click(row);
    expect(screen.getByText("project p1")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(takeNewAgentRequest("p1")).toBe(true);
  });

  it("is taken once, by the screen that mounts or already stands", () => {
    const opened = vi.fn();
    function Screen() {
      useNewAgentRequest("p1", opened);
      return null;
    }
    requestNewAgent("p1");
    render(<Screen />);
    expect(opened).toHaveBeenCalledTimes(1);
    act(() => requestNewAgent("p2"));
    expect(opened).toHaveBeenCalledTimes(1);
    act(() => requestNewAgent("p1"));
    expect(opened).toHaveBeenCalledTimes(2);
    expect(takeNewAgentRequest("p2")).toBe(false);
  });
});

describe("lantern-sideways.css", () => {
  const css = (readFileSync("mobile-web/src/lantern-sideways.css", "utf8") as string).replace(/\/\*[\s\S]*?\*\//g, "");

  it("asks the tiers' own questions (useTier.ts)", () => {
    const queries = [...css.matchAll(/@media ([^{]+?) *\{/g)].map((match) => match[1]);
    expect(queries[0]).toBe(PHONE_LANDSCAPE_QUERY);
    expect(queries[1]).toBe(SPLIT_QUERY);
    // The third narrows the split tier further, never widens it.
    expect(queries[2].split(" and ").filter((part) => part !== "(max-width:1119px)").join(" and ")).toBe(SPLIT_QUERY);
    expect(queries).toHaveLength(3);
  });

  // Home's list is its own layer, under the chat beside it and the tab bar:
  // whatever covers the window from inside it has to be named in both rules.
  it("lifts everything the list opens over the chat, a lamp's bloom too", () => {
    const layers = (source: string, rule: RegExp) => rule.exec(source)?.[1].split(",").map((part) => part.trim()).sort();
    const overChat = layers(css, /\.ln-beside-chat > \.home-screen:has\(([^)]+)\)/);
    const overBar = layers(readFileSync("mobile-web/src/style.css", "utf8") as string, /\.tabbed\.split:has\(([^)]+)\) > \.mobile-tabbar/);
    expect(overChat).toEqual([".files-library", ".ln-bloom-backdrop", ".offline-files", ".outbox-viewer", ".scan-layer", ".sheet-backdrop"]);
    expect(overBar).toEqual(overChat);
  });

  it("scopes every rule to Lantern, with no literal colour and no import", () => {
    const selectors = [...css.replace(/@media[^{]+\{/g, "").matchAll(/([^{}]+)\{[^{}]*\}/g)]
      .flatMap((match) => match[1].trim().split(/,(?![^(]*\))/).map((part) => part.trim()));
    expect(selectors.length).toBeGreaterThan(20);
    for (const selector of selectors) expect(selector).toMatch(/^(html)?:root\[data-ui="lantern"\]/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|@import/i);
  });
});
