/** The intro's practice page: one click makes (or finds) the sample project,
 *  gives it an agent tab when a default agent is set, and opens its start page
 *  in Mark up. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
const openMarkup = vi.fn();
vi.mock("../../lib/viewers/markups", () => ({ openMarkup: (...a: unknown[]) => openMarkup(...a) }));

const hydrate = vi.fn(async (_scope: string, _cwd: string) => false);
vi.mock("../../stores/tabs", async (original) => ({
  ...(await original<typeof import("../../stores/tabs")>()),
  hydrateScopeFromDisk: (scope: string, cwd: string) => hydrate(scope, cwd),
}));

import { SampleProjectCard } from "../../components/layout/intro/SampleProjectCard";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import type { ProjectEntry, Settings } from "../../types";

const project = { id: "s1", name: "first-steps", status: "inactive", position: 0, local_file: "/p/first-steps/project.json", directory: "/p/first-steps" } as ProjectEntry;
const addProject = vi.fn(async () => {});
const setActive = vi.fn(async () => {});
const addTabToScope = vi.fn();
const initial = { projects: useProjectsStore.getState(), settings: useSettingsStore.getState(), tabs: useTabsStore.getState() };

function setup(opts: { known?: boolean; agent?: string; agentTab?: boolean } = {}) {
  useProjectsStore.setState({ projects: opts.known ? [project] : [], addProject, setActive } as never);
  useSettingsStore.setState({ settings: { default_agent_cmd: opts.agent } as unknown as Settings });
  useTabsStore.setState({ tabsByScope: opts.agentTab ? { s1: [{ key: "a", kind: "agent", cmd: "claude", label: "Claude" }] } : {}, addTabToScope } as never);
  const onClose = vi.fn();
  render(<SampleProjectCard onClose={onClose} />);
  fireEvent.click(screen.getByRole("button", { name: "Open the practice page" }));
  return onClose;
}

describe("the intro's practice page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockResolvedValue({ project, existing: false, file: "start-here.md" });
  });
  afterEach(() => {
    cleanup();
    useProjectsStore.setState(initial.projects, true);
    useSettingsStore.setState(initial.settings, true);
    useTabsStore.setState(initial.tabs, true);
  });

  it("adds a new sample, opens the default agent's tab and the page in Mark up", async () => {
    const onClose = setup({ agent: "claude" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith("create_sample_project");
    expect(addProject).toHaveBeenCalledWith(project);
    expect(addTabToScope).toHaveBeenCalledWith("s1", expect.objectContaining({ kind: "agent", cmd: "claude" }));
    expect(openMarkup).toHaveBeenCalledWith("s1", "start-here.md");
  });

  it("brings a known sample forward and keeps its agent tab", async () => {
    const onClose = setup({ known: true, agent: "claude", agentTab: true });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(addProject).not.toHaveBeenCalled();
    expect(setActive).toHaveBeenCalledWith("s1");
    expect(addTabToScope).not.toHaveBeenCalled();
  });

  it("waits for the sample's saved tabs, and adds none beside a saved agent tab", async () => {
    let restore!: () => void;
    hydrate.mockImplementationOnce(() => new Promise<boolean>((done) => {
      restore = () => {
        useTabsStore.setState({ tabsByScope: { s1: [{ key: "a", kind: "agent", cmd: "claude", label: "Claude" }] } } as never);
        done(true);
      };
    }));
    const onClose = setup({ known: true, agent: "claude" });
    await waitFor(() => expect(hydrate).toHaveBeenCalledWith("s1", "/p/first-steps"));
    expect(addTabToScope).not.toHaveBeenCalled();
    restore();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(addTabToScope).not.toHaveBeenCalled();
  });

  it("opens no agent tab without a default agent", async () => {
    const onClose = setup();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(addTabToScope).not.toHaveBeenCalled();
    expect(openMarkup).toHaveBeenCalled();
  });

  it("stays open and says why when it fails", async () => {
    invoke.mockRejectedValue("disk full");
    const onClose = setup();
    expect(await screen.findByText(/disk full/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Open the practice page" }) as HTMLButtonElement).disabled).toBe(false);
  });
});
