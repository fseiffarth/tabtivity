/**
 * The project wheel in the app: every visit is remembered, the project's screen
 * has its button, and a switch moves the whole place, so Back from the tab it
 * landed on is the new project's screen.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../../../mobile-web/src/auth", () => ({
  hasPairedDevice: vi.fn(async () => true),
  resumeAuth: vi.fn(async () => ({ kind: "paired" })),
  logoutAuth: vi.fn(async () => undefined),
  pair: vi.fn(),
  finishOidcReturn: vi.fn(async () => null),
}));
vi.mock("../../../mobile-web/src/localLock", () => ({ hasLocalUnlock: vi.fn(async () => true) }));
vi.mock("../../../mobile-web/src/screens/LocalUnlock", () => ({ LocalUnlock: ({ onUnlocked }: { onUnlocked: () => void }) => <button onClick={onUnlocked}>Unlock now</button> }));
vi.mock("../../../mobile-web/src/screens/Terminal", () => ({
  Terminal: ({ tab, project, back, switchProject }: { tab: { label: string }; project: string; back: () => void; switchProject: () => void }) => <main className="terminal-screen">
    <h1>{`${tab.label} in ${project}`}</h1><button onClick={back}>Leave tab</button><button onClick={switchProject}>Project name</button>
  </main>,
}));

import { App } from "../../../mobile-web/src/App";
import { resetBackStackForTests } from "../../../mobile-web/src/backStack";
import { rememberLastPlace } from "../../../mobile-web/src/lastPlace";
import { noteProjectVisit, readRecentProjects } from "../../../mobile-web/src/wheel/recentProjects";
import { forgetWheelData } from "../../../mobile-web/src/wheel/wheelCache";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const PROJECTS = [{ id: "a", label: "Alpha", status: "active", live_sessions: 1 }, { id: "b", label: "Beta", status: "active", live_sessions: 1 }];
const tab = (id: string, label: string) => ({ id, label, kind: "shell", available: true, viewer_busy: false });
const TABS: Record<string, ReturnType<typeof tab>> = { a1: tab("a1", "First"), b1: tab("b1", "Second") };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetWheelData();
  resetBackStackForTests();
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith("/api/v1/projects?")) return json({ projects: PROJECTS });
    const project = PROJECTS.find(({ id }) => url === `/api/v1/projects/${id}`);
    if (project) return json({ project, tabs: [TABS[`${project.id}1`]], agents: [], desktop_available: true });
    const found = Object.values(TABS).find(({ id }) => url === `/api/v1/tabs/${id}`);
    if (found) return json({ tab: found });
    if (url.startsWith("/api/v1/activity")) return json({ tabs: [], desktop_available: true });
    return json({ error: "not_found" }, 404);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("goes from a tab to the tab last open in another project, and Back is that project", async () => {
  noteProjectVisit("b", "b1");
  rememberLastPlace({ section: "projects", projectId: "a", tabId: "a1" });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Unlock now" }));
  await screen.findByText("First in a");
  expect(readRecentProjects()).toEqual([{ id: "a", tab: "a1" }, { id: "b", tab: "b1" }]);
  fireEvent.click(screen.getByRole("button", { name: "Project name" }));
  fireEvent.click(await screen.findByRole("button", { name: "Beta, Idle" }));
  await screen.findByText("Second in b");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(readRecentProjects()[0]).toEqual({ id: "b", tab: "b1" });

  fireEvent.click(screen.getByRole("button", { name: "Leave tab" }));
  // The project's own screen: its button opens the wheel, which stays on that level.
  await screen.findByRole("heading", { name: "Beta" });
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Switch project" }));
  fireEvent.click(await screen.findByRole("button", { name: "Alpha, Idle" }));
  await screen.findByRole("heading", { name: "Alpha" });
  await waitFor(() => expect(readRecentProjects()[0]).toEqual({ id: "a", tab: "a1" }));
});
