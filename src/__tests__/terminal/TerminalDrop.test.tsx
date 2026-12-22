import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act } from "@testing-library/react";

// jsdom lacks ResizeObserver, which TerminalView observes for refit.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
  ResizeObserverStub;

const { invoke, pasted } = vi.hoisted(() => ({
  pasted: [] as string[],
  // `unknown` rather than `undefined`: `pty_scrollback` answers with a string
  // (Group B #235), so the default must not narrow the mock's return type.
  invoke: vi.fn((..._a: unknown[]): Promise<unknown> => Promise.resolve(undefined)),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

// xterm pulls in canvas/DOM internals jsdom doesn't provide; stub the surface
// TerminalView touches.
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    loadAddon() {}
    open() {}
    write() {}
    onData() {}
    onResize() {}
    onBell() {}
    onTitleChange() {}
    onSelectionChange() {}
    buffer = { active: { length: 0, getLine: () => null } };
    attachCustomKeyEventHandler() {}
    getSelection() { return ""; }
    focus() {}
    paste(text: string) { pasted.push(text); }
    dispose() {}
    options = {};
    registerLinkProvider() { return { dispose() {} }; }
    onWriteParsed() { return { dispose() {} }; }
    parser = { registerOscHandler: () => ({ dispose() {} }), registerCsiHandler: () => ({ dispose() {} }) };
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/xterm/css/xterm.css", () => ({}));

vi.mock("../../stores/settings", () => ({
  useSettingsStore: vi.fn((sel: (s: object) => unknown) =>
    sel({ settings: { color_scheme: "dark" } }),
  ),
  // Pass-through: only "system" resolves differently, and these tests pin a
  // concrete scheme.
  resolveTheme: (s: string) => s,
}));

import { TerminalView } from "../../components/terminal/TerminalView";
import { useProjectsStore } from "../../stores/projects";

/** The xterm is built on the pane's first visible, sized show (perf plan
 *  §5.2), and jsdom lays nothing out: give every element a size so the drop's
 *  text has a terminal to be pasted into, as a pane one can drop onto does. */
function giveLayout() {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, value: 800 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 600 });
  Object.defineProperty(HTMLElement.prototype, "offsetParent", {
    configurable: true,
    get() {
      return document.body;
    },
  });
}

/** A drop event as WebKitGTK delivers an OS file drag: the first file's path
 *  only inside a `file://` URL among the text payloads, every file in `files`
 *  by name and size. */
function fileDrop(type: string, uri: string, files: { name: string; size: number }[] = []): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", {
    value: {
      types: ["text/uri-list", "Files"],
      dropEffect: "none",
      files,
      getData: (format: string) => (format === "text/uri-list" ? uri : ""),
    },
  });
  return e;
}

async function dropOnto(
  cmd: string,
  answer: unknown,
  files: { name: string; size: number }[] = [],
): Promise<{ drop: Event; over: Event }> {
  invoke.mockImplementation((name: unknown) =>
    name !== "pty_drop_files" ? Promise.resolve(undefined)
      // A bare string is the command's refusal.
      : typeof answer === "string" ? Promise.reject(answer) : Promise.resolve(answer),
  );
  let host: HTMLElement | null = null;
  await act(async () => {
    host = render(<TerminalView id="p:drop" cmd={cmd} cwd="/p" visible focused />).container;
  });
  const pane = host!.firstElementChild!;
  const over = fileDrop("dragover", "file:///home/u/a%20shot.png");
  const drop = fileDrop("drop", "file:///home/u/a%20shot.png", files);
  await act(async () => {
    pane.dispatchEvent(over);
    pane.dispatchEvent(drop);
  });
  return { drop, over };
}

describe("TerminalView — files dropped from the file manager", () => {
  beforeEach(() => {
    giveLayout();
    invoke.mockReset();
    pasted.length = 0;
    useProjectsStore.setState({ switchToast: null });
  });

  it("an agent tab gets the inbox copy as an @ reference", async () => {
    const { drop, over } = await dropOnto("claude", { items: [".app/inbox/x.png"], error: null });
    expect(over.defaultPrevented).toBe(true);
    expect(drop.defaultPrevented).toBe(true);
    const call = invoke.mock.calls.find((c) => c[0] === "pty_drop_files");
    expect(call?.[1]).toEqual({ id: "p:drop", paths: ["/home/u/a shot.png"], agent: true, sizes: [null] });
    expect(pasted).toEqual(["@.app/inbox/x.png "]);
  });

  it("a multi-file drop sends every file, the unleaked ones as siblings with their size", async () => {
    await dropOnto("claude", { items: [".app/inbox/a.png", ".app/inbox/b.png"], error: null }, [
      { name: "a shot.png", size: 10 },
      { name: "b.png", size: 20 },
    ]);
    const call = invoke.mock.calls.find((c) => c[0] === "pty_drop_files");
    expect(call?.[1]).toEqual({
      id: "p:drop",
      paths: ["/home/u/a shot.png", "/home/u/b.png"],
      agent: true,
      sizes: [null, 20],
    });
    expect(pasted).toEqual(["@.app/inbox/a.png @.app/inbox/b.png "]);
  });

  it("a shell tab gets the quoted path", async () => {
    await dropOnto("bash", { items: ["/home/u/a shot.png"], error: null });
    const call = invoke.mock.calls.find((c) => c[0] === "pty_drop_files");
    expect((call?.[1] as { agent: boolean }).agent).toBe(false);
    expect(pasted).toEqual(["'/home/u/a shot.png' "]);
  });

  it("a remote tab types nothing and says why", async () => {
    await dropOnto("claude", "remote_tab");
    expect(pasted).toEqual([]);
    expect(useProjectsStore.getState().switchToast).toBeTruthy();
  });

  it("a drop that names no path types nothing and says why", async () => {
    invoke.mockResolvedValue(undefined);
    let host: HTMLElement | null = null;
    await act(async () => {
      host = render(<TerminalView id="p:drop" cmd="claude" cwd="/p" visible focused />).container;
    });
    const drop = fileDrop("drop", "", [{ name: "a.png", size: 1 }]);
    await act(async () => {
      host!.firstElementChild!.dispatchEvent(drop);
    });
    expect(drop.defaultPrevented).toBe(true);
    expect(invoke.mock.calls.some((c) => c[0] === "pty_drop_files")).toBe(false);
    expect(useProjectsStore.getState().switchToast).toBeTruthy();
  });
});
