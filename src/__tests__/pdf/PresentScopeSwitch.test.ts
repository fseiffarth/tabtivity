/**
 * The presentation windows across a scope change (`lib/window/presentScope`):
 * a PDF presented fullscreen (its own `present-pdf-*` window) closes when the
 * main window switches scope — project, box or root — instead of staying over
 * the next project, and reopens on its last sheet when that scope comes back;
 * a deck talk's windows are hidden and shown again. Popouts are not touched;
 * the sleep inhibitor is released before a window is destroyed or hidden.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { invokeMock, labels } = vi.hoisted(() => ({
  invokeMock: vi.fn((..._a: unknown[]) => Promise.resolve(undefined)),
  labels: { current: [] as string[] },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getAllWebviewWindows: () => Promise.resolve(labels.current.map((label) => ({ label }))),
}));

import { useTabsStore } from "../../stores/tabs";
import { setDetachedWindowContext } from "../../stores/detachedContext";
import {
  pdfPresentLabel,
  readLastPresent,
  takePresentResume,
  writeLastPresent,
} from "../../lib/viewers/pdfPresent";
import { resetParkedPresent } from "../../lib/window/presentScope";

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

const TALK = pdfPresentLabel("/p1/talk.pdf");

function calls(cmd: string): unknown[] {
  return invokeMock.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(() => Promise.resolve(undefined));
  setDetachedWindowContext(null);
  resetParkedPresent();
  localStorage.clear();
  // The present window keeps this current as it turns pages.
  writeLastPresent({ path: "/p1/talk.pdf", scope: "p1", page: 7 });
  labels.current = ["main", "detached-p1-g-1", "present-abc123", pdfPresentLabel("/p1/talk.pdf")];
  useTabsStore.setState({
    scope: "p1",
    tabsByScope: {},
    layoutByScope: {},
    focusedGroupByScope: {},
    detachedGroupsByScope: {},
    tabs: [],
    layout: null,
    focusedGroupId: null,
    activeKey: null,
  });
});

describe("PDF present windows close on a scope change", () => {
  it("a project switch closes only the PDF present window, after releasing sleep", async () => {
    useTabsStore.getState().setScope("p2");
    await flush();
    expect(calls("close_presenter_window")).toEqual([{ label: pdfPresentLabel("/p1/talk.pdf") }]);
    const order = invokeMock.mock.calls.map((c) => c[0]);
    expect(order.indexOf("presenter_release_sleep")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("presenter_release_sleep")).toBeLessThan(order.indexOf("close_presenter_window"));
  });

  it("entering a box closes it too", async () => {
    useTabsStore.getState().setScope("box:b7");
    await flush();
    expect(calls("close_presenter_window")).toHaveLength(1);
  });

  it("no PDF present window: nothing is closed and the inhibitor is left alone", async () => {
    labels.current = ["main", "present-abc123"];
    useTabsStore.getState().setScope("p2");
    await flush();
    expect(calls("close_presenter_window")).toEqual([]);
    expect(calls("presenter_release_sleep")).toEqual([]);
  });

  it("re-setting the same scope closes nothing", async () => {
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(calls("close_presenter_window")).toEqual([]);
  });

  it("a popout's own heap never closes it", async () => {
    setDetachedWindowContext({
      scope: "p1",
      groupId: "g-1",
      label: "detached-p1-g-1",
      targetGroupId: () => "g-1",
      pushEdit: () => {},
      closeTab: () => {},
    });
    useTabsStore.getState().setScope("p2");
    await flush();
    expect(calls("close_presenter_window")).toEqual([]);
    setDetachedWindowContext(null);
  });
});

describe("PDF present windows reopen when their scope comes back", () => {
  /** Closing a window takes it out of the window list, as the backend does. */
  function trackWindows() {
    invokeMock.mockImplementation((cmd: unknown, args: unknown) => {
      const label = (args as { label?: string } | undefined)?.label;
      if (cmd === "close_presenter_window") labels.current = labels.current.filter((l) => l !== label);
      if (cmd === "open_presenter_window" && label) labels.current = [...labels.current, label];
      return Promise.resolve(undefined);
    });
  }

  it("leaving and coming back reopens it fullscreen, seeded with the sheet it was left on", async () => {
    trackWindows();
    useTabsStore.getState().setScope("p2");
    await flush();
    expect(calls("open_presenter_window")).toEqual([]);
    // Another project's PDF presented meanwhile must not change what p1 gets back.
    writeLastPresent({ path: "/p2/other.pdf", scope: "p2", page: 2 });
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(calls("open_presenter_window")).toEqual([
      { label: TALK, fullscreen: true, monitor: null },
    ]);
    expect(takePresentResume(TALK)).toEqual({ path: "/p1/talk.pdf", scope: "p1", page: 7 });
  });

  it("comes back once: a window closed by hand stays closed on the next visit", async () => {
    trackWindows();
    useTabsStore.getState().setScope("p2");
    await flush();
    useTabsStore.getState().setScope("p1");
    await flush();
    labels.current = labels.current.filter((l) => l !== TALK);
    useTabsStore.getState().setScope("p2");
    await flush();
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(calls("open_presenter_window")).toHaveLength(1);
  });

  it("a scope that never presented reopens nothing", async () => {
    trackWindows();
    useTabsStore.getState().setScope("p2");
    await flush();
    useTabsStore.getState().setScope("p3");
    await flush();
    expect(calls("open_presenter_window")).toEqual([]);
  });

  it("a record of a window already closed is not parked", async () => {
    labels.current = ["main"];
    useTabsStore.getState().setScope("p2");
    await flush();
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(calls("open_presenter_window")).toEqual([]);
  });

  it("a failed reopen leaves no resume behind", async () => {
    trackWindows();
    useTabsStore.getState().setScope("p2");
    await flush();
    invokeMock.mockImplementation((cmd: unknown) =>
      cmd === "open_presenter_window" ? Promise.reject(new Error("no")) : Promise.resolve(undefined),
    );
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(readLastPresent()?.resume).toBe(false);
  });
});

describe("a deck talk is hidden with its scope and shown when it comes back", () => {
  const talks = [
    { label: "present-spk-abc123", fullscreen: false },
    { label: "present-abc123", fullscreen: true },
  ];
  /** The backend hides what is on screen once; later parks find nothing. */
  function deckBackend() {
    let onScreen = [...talks];
    invokeMock.mockImplementation((cmd: unknown) => {
      if (cmd === "presenter_park_talks") {
        const hidden = onScreen;
        onScreen = [];
        return Promise.resolve(hidden as unknown as undefined);
      }
      return Promise.resolve(undefined);
    });
  }

  beforeEach(() => {
    labels.current = ["main", "present-spk-abc123", "present-abc123"];
  });

  it("leaving hides the talk and lets the machine sleep; coming back shows it and holds sleep again", async () => {
    deckBackend();
    useTabsStore.getState().setScope("p2");
    await flush();
    expect(calls("presenter_park_talks")).toHaveLength(1);
    expect(calls("presenter_release_sleep")).toHaveLength(1);
    expect(calls("close_presenter_window")).toEqual([]);
    expect(calls("presenter_unpark_talks")).toEqual([]);
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(calls("presenter_unpark_talks")).toEqual([{ talks }]);
    expect(calls("presenter_inhibit_sleep")).toHaveLength(1);
  });

  it("another scope never shows it", async () => {
    deckBackend();
    useTabsStore.getState().setScope("p2");
    await flush();
    useTabsStore.getState().setScope("p3");
    await flush();
    expect(calls("presenter_unpark_talks")).toEqual([]);
  });

  it("a scope passed through before its turn keeps its talk for the next visit", async () => {
    deckBackend();
    useTabsStore.getState().setScope("p2");
    await flush();
    // p1 and straight on to p3: p1's show runs after the scope moved on.
    useTabsStore.getState().setScope("p1");
    useTabsStore.getState().setScope("p3");
    await flush();
    expect(calls("presenter_unpark_talks")).toEqual([]);
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(calls("presenter_unpark_talks")).toEqual([{ talks }]);
  });

  it("nothing on screen: no release, nothing to show later", async () => {
    useTabsStore.getState().setScope("p2");
    await flush();
    useTabsStore.getState().setScope("p1");
    await flush();
    expect(calls("presenter_release_sleep")).toEqual([]);
    expect(calls("presenter_unpark_talks")).toEqual([]);
  });
});
