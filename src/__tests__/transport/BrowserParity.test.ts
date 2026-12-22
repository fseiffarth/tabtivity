// What the desktop features added to the browser client do there: the adapters
// answering `client` commands, pasted pictures, and the controls that are a no-op
// because a browser page is one window.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, saveMock } = vi.hoisted(() => ({
  invokeMock: vi.fn((..._a: unknown[]): Promise<unknown> => Promise.resolve("@inbox/shot.png")),
  saveMock: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("../../lib/transport/saveToDevice", () => ({ saveToDevice: saveMock }));

import { adaptClientCommand } from "../../lib/transport/clientAdapters";
import { fromBase64, toBase64 } from "../../lib/transport/browserClipboard";
import { markServerClient, resetLinkStateForTests } from "../../lib/transport/linkState";
import { pasteIntoAgentBox } from "../../lib/terminal/terminalDrop";
import { releaseWakeLock } from "../../lib/transport/wakeLock";
import type { WsClient } from "../../lib/transport/wsClient";
import { useTabsStore } from "../../stores/tabs";

const call = vi.fn((..._a: unknown[]): Promise<unknown> => Promise.resolve(null));
const client = { call } as unknown as WsClient;
const run = (cmd: string, args: Record<string, unknown> = {}) => adaptClientCommand(client, cmd, args)!;

beforeEach(() => {
  resetLinkStateForTests();
  markServerClient();
  vi.clearAllMocks();
});
afterEach(() => {
  resetLinkStateForTests();
  vi.unstubAllGlobals();
});

describe("browser client adapters", () => {
  it("downloads an inbox file from its bytes, and asks nothing first", async () => {
    call.mockResolvedValueOnce(toBase64(new TextEncoder().encode("pdf")));
    await run("global_inbox_open", { name: "a.pdf" });
    expect(call).toHaveBeenCalledWith("global_inbox_read", { name: "a.pdf" });
    expect(saveMock).toHaveBeenCalledWith("a.pdf", fromBase64(toBase64(new TextEncoder().encode("pdf"))));
    saveMock.mockClear();
    await run("global_inbox_open", { name: "a.pdf", checkOnly: true });
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("holds the screen awake with the Wake Lock API until released", async () => {
    const release = vi.fn(() => Promise.resolve());
    const request = vi.fn(() => Promise.resolve({ release }));
    Object.defineProperty(navigator, "wakeLock", { value: { request }, configurable: true });
    try {
      await run("presenter_inhibit_sleep");
      await run("presenter_inhibit_sleep");
      expect(request).toHaveBeenCalledTimes(1);
      await run("presenter_release_sleep");
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      releaseWakeLock();
      Reflect.deleteProperty(navigator, "wakeLock");
    }
  });

  it("answers the presenter's window commands for one screen", async () => {
    await expect(run("open_presenter_window", { label: "x" })).rejects.toBeTruthy();
    await expect(run("presenter_park_talks")).resolves.toEqual([]);
    await expect(run("presenting_state")).resolves.toMatchObject({ presenting: false });
    await expect(run("desktop_coordinates_supported")).resolves.toBe(false);
  });

  it("copies no files to a clipboard of its own and reports no picture without one to read", async () => {
    await expect(run("copy_files_to_clipboard", { paths: [] })).resolves.toBeNull();
    await expect(run("clipboard_has_image")).resolves.toBe(false);
  });
});

describe("a picture pasted into an agent box", () => {
  it("is uploaded as PNG bytes and typed as a reference", async () => {
    const png = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    const preventDefault = vi.fn();
    const data = { files: [png], getData: () => "" } as unknown as DataTransfer;
    const pasted = await new Promise<{ text: string; error: unknown }>((done) => {
      expect(pasteIntoAgentBox({ clipboardData: data, preventDefault }, "pty", done)).toBe(true);
    });
    expect(preventDefault).toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("pty_paste_image", { id: "pty", agent: true, content: toBase64(new Uint8Array([1, 2, 3])) });
    expect(pasted.error).toBeNull();
    expect(pasted.text).toContain("inbox/shot.png");
  });
});

describe("popping a tab out", () => {
  it("does nothing: a browser page is one window", () => {
    useTabsStore.setState({ scope: "p", tabsByScope: {}, layoutByScope: {}, detachedGroupsByScope: {} });
    const tab = useTabsStore.getState().addTab({ label: "a", type: "shell", scope: "p" } as never);
    expect(useTabsStore.getState().detachTab(tab.key, { x: 0, y: 0, w: 400, h: 300 })).toBeNull();
    const layout = useTabsStore.getState().layoutByScope.p as { id: string; tabKeys: string[] };
    expect(useTabsStore.getState().detachGroup(layout.id)).toBeNull();
    expect(layout.tabKeys).toContain(tab.key);
    expect(useTabsStore.getState().detachedGroupsByScope.p ?? []).toHaveLength(0);
  });
});
