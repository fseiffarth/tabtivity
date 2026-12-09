/**
 * Undo/redo put the caret where the change was, not at the end of the
 * document (React assigning the textarea's `.value` would leave it there).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { warmFileViewer } from "../helpers/warmViewer";
import { render, screen, act, waitFor, fireEvent } from "@testing-library/react";

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mockInvoke }));
vi.mock("../../stores/windows", () => ({
  useWindowsStore: { getState: () => ({ openFile: () => Promise.resolve() }) },
}));
vi.mock("../../stores/settings", () => ({
  useSettingsStore: Object.assign(
    (sel: (s: unknown) => unknown) => sel({ settings: { autosave: false, viewer_prefs: {} } }),
    { getState: () => ({ settings: { viewer_prefs: {} } }) },
  ),
}));

warmFileViewer();

const TEXT = "first line\nsecond line\nthird line\n";

async function renderTextView() {
  vi.resetModules();
  const { FileViewerPane } = await import("../../components/embed/FileViewerPane");
  await act(async () => {
    render(<FileViewerPane viewer="text" path="/p/notes.txt" projectId="proj" />);
  });
}

describe("editor undo/redo caret", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "read_file_text") return Promise.resolve(TEXT);
      if (cmd === "file_mtime") return Promise.resolve(1000);
      return Promise.resolve(null);
    });
  });

  it("lands on the undone change, and after it on redo", async () => {
    await renderTextView();
    const textarea = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toBe(TEXT));

    const at = TEXT.indexOf("second") + "sec".length;
    const typed = TEXT.slice(0, at) + "XYZ" + TEXT.slice(at);
    await act(async () => {
      textarea.focus();
      fireEvent.change(textarea, { target: { value: typed } });
    });
    await waitFor(() => expect(textarea.value).toBe(typed));

    await act(async () => {
      fireEvent.keyDown(textarea, { key: "z", ctrlKey: true });
    });
    await waitFor(() => expect(textarea.value).toBe(TEXT));
    expect(textarea.selectionStart).toBe(at);
    expect(textarea.selectionEnd).toBe(at);

    await act(async () => {
      fireEvent.keyDown(textarea, { key: "y", ctrlKey: true });
    });
    await waitFor(() => expect(textarea.value).toBe(typed));
    expect(textarea.selectionStart).toBe(at + "XYZ".length);
  });
});
