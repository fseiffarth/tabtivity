/**
 * Tabby's warm start (`lib/assistantWarm`, `docs/tabby_ready_plan.md`): every
 * gate blocks it; a saved cloud chat is started (never replaced, never made);
 * a local or blocked chat is not; a chat the view started meanwhile is not
 * started twice; the hook runs it once, after the delay, and again only when a
 * gate opens later.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

type Call = [string, Record<string, unknown> | undefined];
const calls: Call[] = [];
let snapshot: Record<string, unknown> = {};
let options: Record<string, unknown> = {};
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === "workspace_snapshot") return Promise.resolve(snapshot);
    if (cmd === "assistant_options") return Promise.resolve(options);
    if (cmd === "assistant_claude_models") return Promise.resolve([]);
    return Promise.resolve(undefined);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
let serverClient = false;
vi.mock("../../lib/transport/linkState", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/transport/linkState")>()),
  isServerClient: () => serverClient,
}));

import {
  _resetAssistantWarmForTest,
  defaultWarmDeps,
  useAssistantWarmStart,
  WARM_DELAY_MS,
  warmAssistant,
  warmGatesOpen,
  type WarmDeps,
} from "../../lib/assistantWarm";
import { _resetAssistantOptionsCacheForTest, cachedAssistantOptions } from "../../lib/assistant";
import { assistantTabs } from "../../stores/assistantScope";
import { useAssistantViewStore } from "../../stores/assistantView";
import { setDetachedWindowContext, type DetachedWindowContext } from "../../stores/detachedContext";
import { useOverlayAgentStore } from "../../stores/overlayAgent";
import { useSettingsStore } from "../../stores/settings";
import { _resetSyncBaseForTest, useTabsStore, type SavedTabEntry } from "../../stores/tabs";
import type { Settings } from "../../types";

const UID_A = "11111111-1111-4111-8111-111111111111";
const UID_B = "22222222-2222-4222-8222-222222222222";

function chat(id: string, uid: string, over: Partial<SavedTabEntry> = {}): SavedTabEntry {
  return {
    key: `saved-${id}`,
    id,
    label: id,
    cmd: "claude",
    cwd: `/state/assistant/work/${uid}`,
    kind: "agent",
    sessionId: uid,
    assistant: { cli: "claude" },
    createdVersion: 1,
    ...over,
  } as SavedTabEntry;
}

const SEARCH_OFF = { kind: null, searxngUrl: null, ollamaKeyStored: false, keyring: "unlocked", configured: false };
function baseOptions(over: Record<string, unknown> = {}) {
  return {
    clis: [
      { id: "claude", label: "Claude", local: false, installed: true, signedIn: true, ready: true },
      { id: "codex", label: "Codex", local: false, installed: true, signedIn: false, ready: false },
      { id: "opencode_local", label: "OpenCode", local: true, installed: true, signedIn: null, ready: true },
    ],
    localModels: ["qwen3:8b"],
    ollamaReachable: true,
    defaultCli: "claude",
    defaultModel: null,
    search: SEARCH_OFF,
    ...over,
  };
}

const ON = { assistant: true, experimental_explicit: true } as Settings;
function setSettings(settings: Settings, loaded = true) {
  useSettingsStore.setState({ settings, loaded });
}

const started = () => [...useOverlayAgentStore.getState().assistantStartedKeys];
const keyOf = (id: string) => assistantTabs().find((t) => t.id === id)!.key;
const newChatCalls = () => calls.filter(([c]) => c === "assistant_new_chat");
const probeCalls = () => calls.filter(([c]) => c === "assistant_claude_models");

/** The real deps, the spawn wait answered at once (no PTY in a test). */
const deps: WarmDeps = { ...defaultWarmDeps, spawned: () => Promise.resolve() };

beforeEach(() => {
  cleanup();
  calls.length = 0;
  serverClient = false;
  setDetachedWindowContext(null);
  _resetAssistantOptionsCacheForTest();
  _resetAssistantWarmForTest();
  _resetSyncBaseForTest();
  snapshot = { version: 4, tabLayout: [chat("a", UID_A)] };
  options = baseOptions();
  useTabsStore.setState({
    scope: "p1",
    tabs: [],
    tabsByScope: { p1: [] },
    layoutByScope: { p1: null },
    focusedGroupByScope: { p1: null },
    detachedGroupsByScope: {},
    hiddenGroupsByScope: {},
    pendingRespawnByScope: {},
    workspaceVersionByScope: {},
    fullscreenGroupId: null,
  });
  useOverlayAgentStore.setState({ assistantShownKeys: new Set(), assistantStartedKeys: new Set(), assistantEndedKeys: new Set() });
  useAssistantViewStore.setState({ selectedKey: null });
  setSettings(ON);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setDetachedWindowContext(null);
});

describe("the gates", () => {
  it("open on a loaded main window with the experiment on and AI on", () => {
    expect(warmGatesOpen(ON)).toBe(true);
    expect(warmGatesOpen({ ...ON, assistant_settings: { preload: true } })).toBe(true);
  });

  it("each one closes it", () => {
    expect(warmGatesOpen(null)).toBe(false);
    expect(warmGatesOpen({ ...ON, assistant: false })).toBe(false);
    expect(warmGatesOpen({ ...ON, ai_off: true })).toBe(false);
    expect(warmGatesOpen({ ...ON, assistant_settings: { preload: false } })).toBe(false);
    serverClient = true;
    expect(warmGatesOpen(ON)).toBe(false);
    serverClient = false;
    setDetachedWindowContext({} as DetachedWindowContext);
    expect(warmGatesOpen(ON)).toBe(false);
  });

  it("an AI switch whose time ran out no longer closes it", () => {
    expect(warmGatesOpen({ ...ON, ai_off: true, ai_off_until: 1_000 }, 2_000)).toBe(true);
  });

  it("a closed gate starts and reads nothing", async () => {
    setSettings({ ...ON, assistant_settings: { preload: false } });
    expect(await warmAssistant(deps)).toBe("gated");
    expect(calls).toEqual([]);
    expect(started()).toEqual([]);
  });

  it("settings not loaded yet count as closed", async () => {
    setSettings(ON, false);
    expect(await warmAssistant(deps)).toBe("gated");
    expect(calls).toEqual([]);
  });

  it("in a popout nothing runs", async () => {
    setDetachedWindowContext({} as DetachedWindowContext);
    expect(await warmAssistant(deps)).toBe("gated");
    expect(started()).toEqual([]);
  });

  it("in a browser client nothing runs", async () => {
    serverClient = true;
    expect(await warmAssistant(deps)).toBe("gated");
    expect(started()).toEqual([]);
  });

  it("a gate closing while it reads stops it before anything starts", async () => {
    const closing: WarmDeps = {
      ...deps,
      readOptions: async () => {
        setSettings({ ...ON, ai_off: true });
        return baseOptions() as never;
      },
    };
    expect(await warmAssistant(closing)).toBe("gated");
    expect(started()).toEqual([]);
  });
});

describe("one warm-up", () => {
  it("starts the saved cloud chat, makes none, and fills the options cache", async () => {
    expect(await warmAssistant(deps)).toBe("started");
    expect(started()).toEqual([keyOf("a")]);
    expect(assistantTabs().map((t) => t.id)).toEqual(["a"]);
    expect(newChatCalls()).toEqual([]);
    expect(cachedAssistantOptions()?.defaultCli).toBe("claude");
  });

  it("starts the chat the view would show: the selected one, else the newest", async () => {
    snapshot = { version: 4, tabLayout: [chat("a", UID_A), chat("b", UID_B)] };
    expect(await warmAssistant(deps)).toBe("started");
    expect(started()).toEqual([keyOf("b")]);
    useOverlayAgentStore.setState({ assistantStartedKeys: new Set() });
    useAssistantViewStore.getState().select(keyOf("a"));
    expect(await warmAssistant(deps)).toBe("started");
    expect(started()).toEqual([keyOf("a")]);
  });

  it("with no chat saved makes none and starts nothing", async () => {
    snapshot = { version: 4, tabLayout: [] };
    expect(await warmAssistant(deps)).toBe("noChat");
    expect(newChatCalls()).toEqual([]);
    expect(started()).toEqual([]);
    expect(cachedAssistantOptions()).not.toBeNull();
  });

  it("never starts a local-model chat", async () => {
    snapshot = {
      version: 4,
      tabLayout: [chat("a", UID_A, { cmd: "opencode", assistant: { cli: "opencode_local", model: "qwen3:8b" } })],
    };
    expect(await warmAssistant(deps)).toBe("local");
    expect(started()).toEqual([]);
    expect(newChatCalls()).toEqual([]);
  });

  it("leaves a chat whose CLI is signed out", async () => {
    snapshot = { version: 4, tabLayout: [chat("a", UID_A, { cmd: "codex", assistant: { cli: "codex" } })] };
    expect(await warmAssistant(deps)).toBe("blocked");
    expect(started()).toEqual([]);
  });

  it("leaves a chat whose CLI is not offered any more", async () => {
    options = baseOptions({ clis: [] });
    expect(await warmAssistant(deps)).toBe("blocked");
    expect(started()).toEqual([]);
  });

  it("a failed options read starts nothing", async () => {
    expect(await warmAssistant({ ...deps, readOptions: () => Promise.reject(new Error("down")) })).toBe("noOptions");
    expect(started()).toEqual([]);
  });

  it("a chat the view started meanwhile is not started again", async () => {
    const start = vi.fn(defaultWarmDeps.start);
    const racing: WarmDeps = {
      ...deps,
      start,
      readOptions: async () => {
        // The view opened while the warm-up waited, and started the chat.
        defaultWarmDeps.start(keyOf("a"));
        return baseOptions() as never;
      },
    };
    expect(await warmAssistant(racing)).toBe("running");
    expect(start).not.toHaveBeenCalled();
    expect(useOverlayAgentStore.getState().assistantEndedKeys.size).toBe(0);
  });

  it("reads Claude's model rows once, after the spawn", async () => {
    const order: string[] = [];
    const watched: WarmDeps = {
      ...deps,
      start: (key) => {
        order.push("start");
        defaultWarmDeps.start(key);
      },
      spawned: async () => {
        order.push("spawned");
      },
      modelRows: async (cli, from) => {
        order.push("rows");
        return defaultWarmDeps.modelRows(cli, from);
      },
    };
    await warmAssistant(watched);
    expect(order).toEqual(["start", "spawned", "rows"]);
    expect(probeCalls()).toHaveLength(1);
  });

  it("reads no model rows when a gate closed while the spawn was awaited", async () => {
    let open = true;
    const modelRows = vi.fn(() => Promise.resolve([]));
    const closing: WarmDeps = {
      ...deps,
      gatesOpen: () => open,
      spawned: async () => {
        // AI turned off (or the setting) while the chat's CLI came up.
        open = false;
      },
      modelRows,
    };
    expect(await warmAssistant(closing)).toBe("started");
    expect(modelRows).not.toHaveBeenCalled();
    expect(probeCalls()).toHaveLength(0);
  });

  it("reads no model rows for a Codex chat", async () => {
    snapshot = { version: 4, tabLayout: [chat("a", UID_A, { cmd: "codex", assistant: { cli: "codex" } })] };
    const signedIn = baseOptions();
    (signedIn.clis[1] as Record<string, unknown>).signedIn = true;
    options = signedIn;
    const modelRows = vi.fn(() => Promise.resolve([]));
    expect(await warmAssistant({ ...deps, modelRows })).toBe("started");
    expect(modelRows).not.toHaveBeenCalled();
  });

  it("takes no focus", async () => {
    const box = document.createElement("input");
    document.body.appendChild(box);
    box.focus();
    await warmAssistant(deps);
    expect(document.activeElement).toBe(box);
    box.remove();
  });
});

describe("the host's schedule", () => {
  const warm = vi.fn(() => Promise.resolve("started" as const));
  /** A stand-in for `warmAssistant` through its first dep: the hook calls
   *  `warmAssistant(deps)`, whose first step is `gatesOpen`. */
  const counting: WarmDeps = {
    ...deps,
    gatesOpen: () => {
      void warm();
      return false;
    },
  };
  function Host() {
    useAssistantWarmStart(counting);
    return null;
  }

  beforeEach(() => {
    warm.mockClear();
    vi.useFakeTimers();
  });

  it("waits for the window to settle, then runs once", async () => {
    render(<Host />);
    await act(async () => {
      vi.advanceTimersByTime(WARM_DELAY_MS - 100);
    });
    expect(warm).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(warm).toHaveBeenCalledTimes(1);
  });

  it("waits for settings to load", async () => {
    setSettings(ON, false);
    render(<Host />);
    await act(async () => {
      vi.advanceTimersByTime(WARM_DELAY_MS * 2);
    });
    expect(warm).not.toHaveBeenCalled();
    await act(async () => {
      setSettings(ON);
    });
    await act(async () => {
      vi.advanceTimersByTime(WARM_DELAY_MS + 10);
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(warm).toHaveBeenCalled();
  });

  it("a gate that opens later runs it then", async () => {
    setSettings({ ...ON, assistant_settings: { preload: false } });
    render(<Host />);
    await act(async () => {
      vi.advanceTimersByTime(WARM_DELAY_MS + 10);
    });
    expect(warm).not.toHaveBeenCalled();
    await act(async () => {
      setSettings(ON);
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(warm).toHaveBeenCalled();
  });
});

describe("the host, end to end", () => {
  function Host() {
    useAssistantWarmStart(deps);
    return null;
  }

  it("starts the saved chat once per window life", async () => {
    vi.useFakeTimers();
    const view = render(<Host />);
    await act(async () => {
      vi.advanceTimersByTime(WARM_DELAY_MS + 10);
    });
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    vi.useRealTimers();
    await vi.waitFor(() => expect(started()).toEqual([keyOf("a")]));
    const reads = calls.filter(([c]) => c === "assistant_options").length;
    view.unmount();

    // A second host (a remount) in the same window warms nothing again.
    vi.useFakeTimers();
    render(<Host />);
    await act(async () => {
      vi.advanceTimersByTime(WARM_DELAY_MS * 2);
    });
    expect(calls.filter(([c]) => c === "assistant_options").length).toBe(reads);
  });
});
