/**
 * The Files toolbar's + button is there only when its menu has a row: in the
 * browser client, which cannot open the server's file manager, a box scope has
 * none.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ProjectFilesView } from "../../components/files/ProjectFilesView";
import { useBoxesStore } from "../../stores/boxes";
import { useProjectsStore } from "../../stores/projects";
import { useTabsStore } from "../../stores/tabs";
import { clearFileViewSnapshots } from "../../lib/projects/fileViewSnapshots";
import { markServerClient, resetLinkStateForTests } from "../../lib/transport/linkState";

const project = { id: "p", name: "Project", status: "active", position: 10, local_file: "/p/project.json" };
const PLUS = "Import, open in the file manager, recent downloads";

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  clearFileViewSnapshots();
  mockInvoke.mockImplementation((cmd: string) =>
    Promise.resolve(cmd.endsWith("_root") ? null : []));
  useProjectsStore.setState({ projects: [project], activeId: "p", loaded: true });
  useBoxesStore.setState({ boxes: [{ id: "b", name: "Box", member_ids: ["p"], folder: "/box" }] as never });
  useTabsStore.setState({ scope: "box:b", tabsByScope: {} });
});
afterEach(() => resetLinkStateForTests());

async function mount(scope: string) {
  const own = scope === "p";
  await act(async () => {
    render(
      <ProjectFilesView scope={scope} projectId={own ? "p" : null} project={own ? project : null}
        projectDir={own ? "/p" : "/box"} folder="" onFolderChange={() => {}} source="local" setSource={() => {}}
        active mountTree containerClassName="test-view" view="files" />,
    );
  });
}

const plus = () => screen.queryByRole("button", { name: PLUS });

describe("the Files toolbar's + button", () => {
  it("is offered for a box on the desktop, where its folder opens in the file manager", async () => {
    await mount("box:b");
    await userEvent.click(plus()!);
    expect(screen.getByText("Open folder in file manager")).toBeTruthy();
  });

  it("is absent for a box in the browser client, whose menu would be empty", async () => {
    markServerClient();
    await mount("box:b");
    expect(plus()).toBeNull();
  });

  it("stays for a project in the browser client, without the file manager row", async () => {
    markServerClient();
    await mount("p");
    await userEvent.click(plus()!);
    expect(screen.getByText("Import files…")).toBeTruthy();
    expect(screen.queryByText("Open folder in file manager")).toBeNull();
  });
});
