/**
 * The Downloads section under the file tree takes one line while the chosen
 * window holds no downloads — the label, what the window holds, the window
 * picker and refresh — and the full resizable section when it has rows or the
 * user opens it (docs/files_panel_redesign_plan.md, step A item 6).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, fireEvent, waitFor } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("@tauri-apps/api/path", () => ({ downloadDir: () => Promise.resolve("/home/u/Downloads") }));
vi.mock("../../stores/settings", () => {
  const state = { settings: null };
  return {
    useSettingsStore: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
  };
});

import { DownloadsSection } from "../../components/files/DownloadsSection";
import { useTabsStore } from "../../stores/tabs";
import { useOpenExternalStore } from "../../stores/openExternal";

function download(name: string) {
  return {
    name,
    path: `/home/u/Downloads/${name}`,
    is_dir: false,
    size: 2048,
    extension: name.slice(name.lastIndexOf(".")),
    mime: null,
    modified_secs: Math.floor(Date.now() / 1000) - 60,
  };
}

async function renderSection(isRemote = false) {
  const r = await act(async () =>
    render(
      <DownloadsSection projectDir="/tmp/p" projectId="p" targetFolder="" isRemote={isRemote} onClose={() => {}} />,
    ),
  );
  return r.container;
}

describe("Downloads section", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("is one line while the window holds nothing, naming the window", async () => {
    mockInvoke.mockResolvedValue([]);
    const container = await renderSection();
    await waitFor(() => expect(screen.getByText("None in the last hour")).toBeTruthy());
    expect(container.querySelector(".downloads-section--line")).not.toBeNull();
    expect(container.querySelector(".downloads-list")).toBeNull();
    expect(container.querySelector(".downloads-resize")).toBeNull();
    // The window picker and refresh stay on the line.
    const picker = screen.getByRole("group", { name: "Downloads from the last" });
    expect(picker.classList.contains("seg")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "24h" }));
    await waitFor(() => expect(screen.getByText("None in the last 24 hours")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    await waitFor(() => expect(screen.getByText("None yet")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  it("opens to the full section by hand, and folds back to the line", async () => {
    mockInvoke.mockResolvedValue([]);
    const container = await renderSection();
    const toggle = await screen.findByRole("button", { name: "Downloads" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(container.querySelector(".downloads-list")).not.toBeNull();
    expect(container.querySelector(".downloads-resize")).not.toBeNull();
    const fold = screen.getByRole("button", { name: "Downloads" });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(fold);
    expect(container.querySelector(".downloads-section--line")).not.toBeNull();
  });

  it("is the full section when the window holds downloads, rows on the tree's grid", async () => {
    mockInvoke.mockResolvedValue([download("paper.pdf")]);
    const container = await renderSection();
    await screen.findByText("paper.pdf");
    expect(container.querySelector(".downloads-section--line")).toBeNull();
    expect(container.querySelector(".downloads-list")).not.toBeNull();
    const row = container.querySelector(".downloads-row") as HTMLElement;
    const [state, act, main] = Array.from(row.children);
    expect(state.classList.contains("file-state")).toBe(true);
    expect(act.querySelector(".dl-copy-btn")).not.toBeNull();
    expect(main.querySelector(".file-name")?.textContent).toBe("paper.pdf");
  });

  it("filters the rows by name from the header's search, Escape clearing then folding", async () => {
    mockInvoke.mockResolvedValue([download("paper.pdf"), download("Invoice-17.pdf"), download("photo.png")]);
    const container = await renderSection();
    await screen.findByText("paper.pdf");
    expect(container.querySelector(".downloads-search")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show search" }));
    const input = screen.getByRole("textbox", { name: "Filter downloads by name" });
    fireEvent.change(input, { target: { value: "INVOICE" } });
    const names = () => Array.from(container.querySelectorAll(".downloads-row .file-name")).map((n) => n.textContent);
    expect(names()).toEqual(["Invoice-17.pdf"]);
    fireEvent.change(input, { target: { value: "nothing" } });
    expect(screen.getByText("No downloads match “nothing”.")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(names()).toHaveLength(3);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(container.querySelector(".downloads-search")).toBeNull();
  });

  describe("a click on a row", () => {
    const initialTabs = useTabsStore.getState();
    beforeEach(() => {
      useTabsStore.setState(initialTabs, true);
      useOpenExternalStore.setState({ pending: null, queue: [], answeredAt: 0 });
    });

    function listing(cmd: string) {
      return cmd === "list_recent_downloads"
        ? Promise.resolve([download("scan.pdf"), download("photo.png"), download("data.xyz")])
        : Promise.resolve(null);
    }

    it("shows a PDF or a picture in the app's viewer, not through the OS", async () => {
      mockInvoke.mockImplementation(listing);
      await renderSection();
      const addTab = vi.fn();
      useTabsStore.setState({ tabs: [], addTab } as never);
      fireEvent.click(await screen.findByText("scan.pdf"));
      fireEvent.click(screen.getByText("photo.png"));
      expect(addTab.mock.calls.map(([tab]) => [tab.embedPath, tab.viewer])).toEqual([
        ["/home/u/Downloads/scan.pdf", "pdf"],
        ["/home/u/Downloads/photo.png", "image"],
      ]);
      expect(mockInvoke.mock.calls.some(([cmd]) => cmd === "open_file")).toBe(false);
      expect(useOpenExternalStore.getState().pending).toBeNull();
    });

    it("still hands a type with no viewer to the OS, which asks first", async () => {
      mockInvoke.mockImplementation(listing);
      await renderSection();
      fireEvent.click(await screen.findByText("data.xyz"));
      await waitFor(() =>
        expect(mockInvoke).toHaveBeenCalledWith(
          "open_file",
          expect.objectContaining({ path: "/home/u/Downloads/data.xyz", checkOnly: true }),
        ),
      );
    });

    it("hands a PDF to the OS for a remote project, whose viewers read the host", async () => {
      mockInvoke.mockImplementation(listing);
      await renderSection(true);
      const addTab = vi.fn();
      useTabsStore.setState({ tabs: [], addTab } as never);
      fireEvent.click(await screen.findByText("scan.pdf"));
      await waitFor(() =>
        expect(mockInvoke).toHaveBeenCalledWith(
          "open_file",
          expect.objectContaining({ path: "/home/u/Downloads/scan.pdf", checkOnly: true }),
        ),
      );
      expect(addTab).not.toHaveBeenCalled();
    });
  });
});
