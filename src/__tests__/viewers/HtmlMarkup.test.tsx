/**
 * Mark up on an HTML file (`HtmlMarkup` in `TextView`): which frame is shown
 * when, and what holds the button back. jsdom neither loads a `srcdoc` nor
 * lays it out, so marks on measured words are not covered here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ mockInvoke: vi.fn(), disk: [] as (() => void)[] }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: h.mockInvoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../lib/useDiskReloadPoll", () => ({
  DISK_RELOAD_POLL_MS: 1500,
  useDiskReloadPoll: (_path: string, _scope: string | null, changed: () => void) => {
    h.disk.push(changed);
    return { current: null };
  },
}));

import { TextView } from "../../components/embed/fileViewer/TextView";
import { FileScopeContext, PaneVisibleContext } from "../../lib/files/fileAccess";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import { useSettingsStore } from "../../stores/settings";
import { markupsFake } from "../helpers/markupsFake";

let text = "";
function ui(path: string, scope = "proj") {
  return (
    <FileScopeContext.Provider value={scope}>
      <PaneVisibleContext.Provider value>
        <TextView path={path} type="html" onOpenExternally={() => {}} />
      </PaneVisibleContext.Provider>
    </FileScopeContext.Provider>
  );
}
const frames = () => [...document.querySelectorAll("iframe")];
const markUp = () => screen.queryByRole("button", { name: /Mark up/ }) as HTMLButtonElement | null;

beforeEach(() => {
  h.disk.length = 0;
  text = "<h1>Report</h1><a href='https://evil.example'>x</a>";
  const markups = markupsFake();
  h.mockInvoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    const known = markups.handle(cmd, args);
    if (known) return known;
    if (cmd === "read_file_text") return text;
    if (cmd === "file_mtime") return 1;
    return null;
  });
  useTabsStore.setState({ tabsByScope: { proj: [{ key: "t1", label: "Claude", cmd: "claude", cwd: "/p", kind: "agent", scheduleTargetId: "s1" } as TabEntry] } });
  useSettingsStore.setState({ settings: null });
});
afterEach(cleanup);

async function open(path = "/p/page.html", scope?: string) {
  render(ui(path, scope));
  await waitFor(() => expect(frames()).toHaveLength(1));
}

describe("Mark up on an HTML file", () => {
  it("swaps the sealed preview for the marking frame, and back", async () => {
    await open();
    expect(frames()[0].getAttribute("sandbox")).toBe("");
    fireEvent.click(markUp()!);
    await waitFor(() => expect(frames()[0].getAttribute("sandbox")).toBe("allow-same-origin"));
    expect(frames()).toHaveLength(1);
    expect(frames()[0].hasAttribute("inert")).toBe(true);
    expect(frames()[0].getAttribute("srcdoc")).not.toContain("evil.example");
    fireEvent.click(markUp()!);
    await waitFor(() => expect(frames()[0].getAttribute("sandbox")).toBe(""));
  });

  it("turns from Edit to Preview on entering, and Edit leaves the mode", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(frames()).toHaveLength(0));
    fireEvent.click(markUp()!);
    await waitFor(() => expect(frames()[0]?.getAttribute("sandbox")).toBe("allow-same-origin"));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(document.querySelector("textarea")).toBeTruthy());
    expect(frames()).toHaveLength(0);
  });

  it("takes a new version of the file under the marks", async () => {
    await open();
    fireEvent.click(markUp()!);
    await waitFor(() => expect(frames()[0].getAttribute("sandbox")).toBe("allow-same-origin"));
    text = "<h1>Second version</h1>";
    await act(async () => h.disk[h.disk.length - 1]());
    await waitFor(() => expect(frames()[0].getAttribute("srcdoc")).toContain("Second version"));
    expect(frames()[0].getAttribute("sandbox")).toBe("allow-same-origin");
  });

  it("is held back by unsaved edits", async () => {
    useSettingsStore.setState({ settings: { autosave: false } as never });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(await waitFor(() => document.querySelector("textarea")!), { target: { value: "<p>draft</p>" } });
    await waitFor(() => expect(markUp()!.getAttribute("aria-disabled") === "true" || markUp()!.disabled).toBe(true));
  });

  it("is not offered on an SVG, or outside a project", async () => {
    render(ui("/p/drawing.svg"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Source" })).toBeTruthy());
    expect(markUp()).toBeNull();
    cleanup();
    await open("/p/page.html", "root");
    expect(markUp()).toBeNull();
  });
});
