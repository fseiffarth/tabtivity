/**
 * The phone's four sections under Lantern (`docs/ui_redesign_plan.md`, step 1):
 * the Inbox's bands and acts, Home's parts, and the bar in `App`.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityTab } from "../../../mobile-web/src/api";
import { resumeAuth } from "../../../mobile-web/src/auth";
import { inboxGroups, type HomePart } from "../../../mobile-web/src/homeParts";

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
vi.mock("../../../mobile-web/src/screens/Terminal", () => ({ Terminal: () => <div>terminal</div> }));
vi.mock("../../../mobile-web/src/screens/Todo", () => ({ Todo: () => <div>todo board</div> }));

import { App } from "../../../mobile-web/src/App";
import { Home } from "../../../mobile-web/src/screens/Home";

const fetchMock = vi.fn();
const root = document.documentElement;
const noop = () => {};
let tabs: ActivityTab[] = [];
let hidden: string[] = [];
let held: string[] = [];

function tab(id: string, status: ActivityTab["agent_status"], extra: Partial<ActivityTab> = {}): ActivityTab {
  return { id, label: id, kind: "agent", agent_label: "Claude", agent_status: status, available: true, viewer_busy: false, project_id: "p1", project_label: "Alpha", ...extra };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  tabs = [];
  hidden = [];
  held = [];
  root.setAttribute("data-ui", "lantern");
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(resumeAuth).mockResolvedValue({ kind: "paired" });
  fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("/api/v1/status")) return json({ hidden_sections: hidden });
    if (url.startsWith("/api/v1/activity")) return json({ tabs, desktop_available: true });
    if (url.includes("/held")) { held.push(String(JSON.parse(String(init?.body ?? "{}")).message)); return json({ id: "h1" }); }
    if (url.startsWith("/api/v1/alerts")) return json({ alerts: { enabled: true, items: [{ kind: "task", title: "Submit abstract", severity: "info", task_id: "c1", alert_id: "a1", all_day: true, days_away: 0, minutes_away: 0 }] } });
    if (url.startsWith("/api/v1/projects")) return json({ projects: [{ id: "p1", label: "Alpha", status: "active", live_sessions: 1 }] });
    return json({ error: "not_found" }, 404);
  });
});
afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  root.removeAttribute("data-ui");
});

const home = (part: HomePart, over: Partial<Parameters<typeof Home>[0]> = {}) =>
  <Home part={part} tabby={noop} open={noop} openTab={noop} todo={noop} mail={noop} calendar={noop} {...over} />;

describe("inboxGroups", () => {
  it("keeps a question apart from what is only worth a look", () => {
    const groups = inboxGroups([tab("done", "done", { done_at: 5 }), tab("cut", "interrupted"), tab("ask", "question"), tab("old", "working", { turn_started_at: 1 }), tab("new", "working", { turn_started_at: 2 })], []);
    expect(groups.asking.map((row) => row.id)).toEqual(["ask"]);
    expect(groups.review.map((row) => row.id)).toEqual(["cut", "done"]);
    expect(groups.running.map((row) => row.id)).toEqual(["new", "old"]);
  });
});

describe("the Inbox", () => {
  it("lists the bands, answers in the chat and continues in place", async () => {
    tabs = [tab("ask", "question"), tab("cut", "interrupted"), tab("busy", "working")];
    const opened: string[] = [];
    render(home("inbox", { openTab: (_project, row) => opened.push(row.id) }));
    const asks = await screen.findByRole("region", { name: "Needs you 1" });
    fireEvent.click(within(asks).getByRole("button", { name: "Answer" }));
    expect(opened).toEqual(["ask"]);
    fireEvent.click(within(screen.getByRole("region", { name: "To review 1" })).getByRole("button", { name: "Continue cut" }));
    await waitFor(() => expect(held).toEqual(["continue"]));
    expect(within(screen.getByRole("region", { name: "Running 1" })).getByText("busy")).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Today 1" })).toBeTruthy();
    // The project list is the Projects part's.
    expect(screen.queryByText("Alpha", { selector: "strong" })).toBeNull();
  });

  it("marks one answer as the next step, and none when several ask", async () => {
    tabs = [tab("one", "question"), tab("two", "question")];
    render(home("inbox"));
    const answers = await screen.findAllByRole("button", { name: "Answer" });
    expect(answers).toHaveLength(2);
    expect(answers.some((button) => button.classList.contains("primary"))).toBe(false);
  });
});

describe("Home's other parts", () => {
  it("keeps the desktop rows mounted while another part shows", async () => {
    const view = render(home("tools"));
    const heading = (await screen.findAllByRole("heading", { name: "Desktop" }))[0];
    view.rerender(home("projects"));
    expect(heading.isConnected).toBe(true);
    expect(screen.queryByRole("heading", { name: "Desktop" })).toBeNull();
    expect(await screen.findByText("Alpha", { selector: "strong" })).toBeTruthy();
  });

  it("leaves out a tile the desktop switched off", async () => {
    render(home("tools", { hiddenSections: ["mail"] }));
    expect(await screen.findByRole("button", { name: "To-do" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mail" })).toBeNull();
  });

  it("shows this device's settings in You", async () => {
    render(home("you"));
    fireEvent.click(within(await screen.findByRole("region", { name: "This device" })).getByRole("button", { name: /^Theme/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("takes Search to the project list", async () => {
    const parts: HomePart[] = [];
    const view = render(home("inbox", { onPart: (next) => parts.push(next) }));
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(parts).toEqual(["projects"]);
    view.rerender(home("projects"));
    expect(screen.getByRole("textbox")).toBeTruthy();
    view.rerender(home("inbox"));
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("the bar", () => {
  const bar = () => within(screen.getByRole("navigation", { name: "Sections" }));
  const current = () => bar().getAllByRole("button").find((button) => button.getAttribute("aria-current") === "page")?.textContent;

  it("opens on Inbox with its count, and keeps To-do under Tools", async () => {
    tabs = [tab("ask", "question")];
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Unlock now" }));
    expect(await screen.findByRole("button", { name: "Inbox, 1 waiting for an answer" })).toBeTruthy();
    expect(bar().getAllByRole("button")).toHaveLength(4);
    fireEvent.click(bar().getByText("Tools"));
    fireEvent.click(await screen.findByRole("button", { name: "To-do" }));
    expect(await screen.findByText("todo board")).toBeTruthy();
    expect(current()).toBe("Tools");
    // Out of To-do, the bar leads back to the Tools page.
    fireEvent.click(bar().getByText("Tools"));
    expect(await screen.findByRole("button", { name: "To-do" })).toBeTruthy();
  });

  it("is the old one in Classic", async () => {
    root.removeAttribute("data-ui");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Unlock now" }));
    await screen.findByText("Alpha");
    expect(bar().getAllByRole("button").map((button) => button.lastChild?.textContent)).toEqual(["Projects", "To-do", "Calendar", "Mail"]);
  });
});
