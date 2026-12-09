/**
 * The phone's Local models sheet and its Home row (plan
 * `docs/done/mobile_local_model_control_plan.md` §6): the desktop's installed
 * Ollama models with state, placement and keep-alive; Load / Unload / Start
 * Ollama; polling fast while something moves and slow otherwise; and no
 * download, update or delete control anywhere.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeLocalModels, type LocalModelList, type LocalModelRow, type LocalRuntimeRow } from "../../../mobile-web/src/api";
import { formatBytes } from "../../lib/formatBytes";
import { FAST_POLL, SLOW_POLL, keepAliveKey, loadedNames, placementKey, pollDelay, runtimeName, shortModelName, sortModels, sortRuntimeModels, summary } from "../../../mobile-web/src/localModels";
import { LocalModelsSection, LocalModelsSheet } from "../../../mobile-web/src/screens/LocalModelsSheet";
import { BRAND } from "../../lib/brand";

const GB = 1024 ** 3;

function row(over: Partial<LocalModelRow> & { name: string }): LocalModelRow {
  return { size: 5 * GB, parameter_size: null, quantization: null, state: "idle", for_tabs: false, remote: false, ...over };
}

function listOf(models: LocalModelRow[], over: Partial<LocalModelList> = {}): LocalModelList {
  return { server: "running", can_start: false, start_failed: false, models, ...over };
}

const LOADED = row({ name: "qwen3.5:9b", parameter_size: "9B", quantization: "Q4_K_M", state: "loaded", loaded_size: 7 * GB, vram: 7 * GB, pinned: true, expires_in: null, for_tabs: true });
const IDLE = row({ name: "llama3:latest", parameter_size: "8B", quantization: "Q4_0" });
const CLOUD = row({ name: "gpt-oss:120b-cloud", size: 384, remote: true });

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Every GET answers `get()`; every POST answers `post(body)`. */
function serve(get: () => Response | Promise<Response>, post?: (body: Record<string, unknown>) => Response | Promise<Response>) {
  fetchMock.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "POST") {
      if (!post) throw new Error("unexpected POST");
      return post(JSON.parse(String(init?.body)) as Record<string, unknown>);
    }
    expect(String(input)).toBe("/api/v1/local-models");
    return get();
  });
}

/** Fake time in steps, each answered before the next: a response body is
 * read on the real event loop, so one long jump would skip the reads it
 * should have scheduled. */
async function tick(ms: number, step = 500) {
  for (let spent = 0; spent < ms; spent += step) {
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(step, ms - spent)); });
  }
}

const gets = () => fetchMock.mock.calls.filter(([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === "GET").length;
const posts = () => fetchMock.mock.calls
  .filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")
  .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as unknown);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("local models — pure helpers", () => {
  it("sorts loaded, then loading, then the rest by name", () => {
    const sorted = sortModels([row({ name: "b" }), row({ name: "z", state: "loading" }), row({ name: "a", state: "failed" }), row({ name: "y", state: "loaded" })]);
    expect(sorted.map((model) => model.name)).toEqual(["y", "z", "a", "b"]);
  });

  it("places a loaded model on the GPU, partly, or on the CPU — and omits a missing reading", () => {
    expect(placementKey(LOADED)).toEqual({ key: "onGpu" });
    expect(placementKey({ ...LOADED, vram: 3.5 * GB })).toEqual({ key: "partGpu", pct: 50 });
    expect(placementKey({ ...LOADED, vram: 0 })).toEqual({ key: "onCpu" });
    expect(placementKey({ ...LOADED, vram: undefined })).toBeNull();
    expect(placementKey({ ...LOADED, loaded_size: undefined })).toBeNull();
    expect(placementKey({ ...LOADED, loaded_size: 0, vram: 0 })).toBeNull();
    expect(placementKey(IDLE)).toBeNull();
  });

  it("says pinned, or the minutes left rounded up", () => {
    expect(keepAliveKey(LOADED)).toEqual({ key: "pinned" });
    const timed = { ...LOADED, pinned: false };
    expect(keepAliveKey({ ...timed, expires_in: 240 })).toEqual({ key: "expires", minutes: 4 });
    expect(keepAliveKey({ ...timed, expires_in: 241 })).toEqual({ key: "expires", minutes: 5 });
    expect(keepAliveKey({ ...timed, expires_in: 0 })).toEqual({ key: "expires", minutes: 1 });
    expect(keepAliveKey({ ...timed, expires_in: null })).toBeNull();
    expect(keepAliveKey(IDLE)).toBeNull();
  });

  it("polls fast while a load, a start or a request is in flight", () => {
    expect(pollDelay(listOf([IDLE]), false)).toBe(SLOW_POLL);
    expect(pollDelay(listOf([IDLE]), true)).toBe(FAST_POLL);
    expect(pollDelay(listOf([{ ...IDLE, state: "loading" }]), false)).toBe(FAST_POLL);
    expect(pollDelay(listOf([], { server: "starting" }), false)).toBe(FAST_POLL);
    expect(pollDelay(null, false)).toBe(SLOW_POLL);
    expect([FAST_POLL, SLOW_POLL]).toEqual([2_500, 10_000]);
  });

  it("summarises the list for Home", () => {
    expect(summary(listOf([LOADED, IDLE, CLOUD]))).toEqual({ key: "summaryNamed", names: ["qwen3.5:9b"], installed: 3 });
    expect(summary(listOf([IDLE, CLOUD]))).toEqual({ key: "summary", loaded: 0, installed: 2 });
    // A cloud row is never one in memory, and a stopped server holds none.
    expect(loadedNames(listOf([LOADED, { ...CLOUD, state: "loaded" }]))).toEqual(["qwen3.5:9b"]);
    expect(loadedNames(listOf([LOADED], { server: "stopped" }))).toEqual([]);
    expect(shortModelName("llama3:latest")).toBe("llama3");
    expect(shortModelName("qwen3.5:9b")).toBe("qwen3.5:9b");
    expect(summary(listOf([], { server: "stopped" }))).toEqual({ key: "serverStopped" });
    expect(summary(listOf([], { server: "unreachable" }))).toEqual({ key: "unreachable" });
  });

  it("spells a model's size in gigabytes", () => {
    expect(formatBytes(6594474711)).toBe("6.1 GB");
    expect(formatBytes(384)).toBe("384 B");
  });

  it("reads a list strictly: residency only when loaded, a non-list as none", () => {
    expect(normalizeLocalModels({ projects: [] })).toBeNull();
    const list = normalizeLocalModels({
      server: "bogus",
      can_start: true,
      start_failed: false,
      models: [
        { name: "a", size: 1, state: "idle", vram: 5, pinned: true },
        { name: "b", size: 1, state: "loaded", loaded_size: 9, vram: 9, pinned: false, expires_in: 60 },
        { size: 1 },
        { name: "c", state: "weird" },
      ],
    });
    expect(list?.server).toBe("unreachable");
    expect(list?.can_start).toBe(false);
    expect(list?.models.map((model) => model.name)).toEqual(["a", "b", "c"]);
    expect(list?.models[0].vram).toBeUndefined();
    expect(list?.models[0].pinned).toBeUndefined();
    expect(list?.models[1]).toMatchObject({ loaded_size: 9, vram: 9, pinned: false, expires_in: 60 });
    expect(list?.models[2].state).toBe("idle");
  });
});

describe("local models — the sheet", () => {
  it("lists every model with its facts, state and button — and nothing that downloads or deletes", async () => {
    serve(() => json(listOf([
      IDLE,
      CLOUD,
      { ...LOADED, name: "part:7b", vram: 3.5 * GB, pinned: false, expires_in: 240, for_tabs: false },
      LOADED,
      row({ name: "busy:3b", state: "loading" }),
      row({ name: "broken:1b", state: "failed" }),
    ])));
    render(<LocalModelsSheet onClose={() => {}} />);
    const dialog = await screen.findByRole("dialog", { name: "Local models" });
    await within(dialog).findByText("qwen3.5:9b");
    const card = (name: string) => within(dialog).getByText(name).closest("li") as HTMLElement;

    expect(card("qwen3.5:9b").textContent).toContain("9B · Q4_K_M · 5.0 GB");
    expect(card("qwen3.5:9b").textContent).toContain("On the GPU · Stays loaded until unloaded");
    expect(card("qwen3.5:9b").textContent).toContain("Used for new local-model tabs");
    expect(within(card("qwen3.5:9b")).getByRole("button", { name: "Unload qwen3.5:9b" }).textContent).toBe("Unload");
    expect(card("part:7b").textContent).toContain("50% on the GPU · Unloads in 4 min");
    expect(card("part:7b").textContent).not.toContain("Used for new");
    expect(within(card("llama3:latest")).getByRole("button", { name: "Load llama3:latest" }).textContent).toBe("Load");
    expect(card("busy:3b").textContent).toContain("Loading into memory…");
    expect((within(card("busy:3b")).getByRole("button", { name: "Load busy:3b" }) as HTMLButtonElement).disabled).toBe(true);
    expect(card("broken:1b").textContent).toContain("The last load failed");
    expect(card("gpt-oss:120b-cloud").textContent).toContain("Runs in the cloud");
    expect(within(card("gpt-oss:120b-cloud")).queryByRole("button")).toBeNull();
    // Loaded first, then loading, then by name.
    const names = within(dialog).getAllByRole("listitem").map((item) => item.querySelector("strong")?.textContent);
    expect(names).toEqual(["part:7b", "qwen3.5:9b", "busy:3b", "broken:1b", "gpt-oss:120b-cloud", "llama3:latest"]);

    expect(dialog.textContent).toContain("Downloading, updating and deleting models is only possible on the desktop.");
    for (const button of within(dialog).getAllByRole("button")) {
      expect(button.textContent ?? "").not.toMatch(/download|delete|pull|remove|update|install/i);
      expect(button.getAttribute("aria-label") ?? "").not.toMatch(/download|delete|pull|remove|update|install/i);
    }
  });

  it("loads on a tap, shows it loading, and takes the list from the answer", async () => {
    let answer!: (response: Response) => void;
    serve(() => json(listOf([IDLE])), () => new Promise<Response>((resolve) => { answer = resolve; }));
    render(<LocalModelsSheet onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load llama3:latest" }));
    expect(posts()).toEqual([{ action: "load", model: "llama3:latest" }]);
    const card = screen.getByText("llama3:latest").closest("li") as HTMLElement;
    expect(card.textContent).toContain("Loading into memory…");
    expect((within(card).getByRole("button") as HTMLButtonElement).disabled).toBe(true);
    const before = gets();
    answer(json(listOf([{ ...IDLE, state: "loading" }]), 202));
    await waitFor(() => expect((within(card).getByRole("button") as HTMLButtonElement).disabled).toBe(true));
    expect(card.textContent).toContain("Loading into memory…");
    expect(gets()).toBe(before);
  });

  it("unloads at once, with no confirmation", async () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    serve(() => json(listOf([LOADED])), () => json(listOf([{ ...LOADED, state: "idle", loaded_size: undefined, vram: undefined, pinned: undefined }])));
    render(<LocalModelsSheet onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Unload qwen3.5:9b" }));
    expect(await screen.findByRole("button", { name: "Load qwen3.5:9b" })).toBeTruthy();
    expect(posts()).toEqual([{ action: "unload", model: "qwen3.5:9b" }]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("says why an unload was refused, under its row", async () => {
    serve(() => json(listOf([LOADED])), () => json({ error: "model_loading" }, 409));
    render(<LocalModelsSheet onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Unload qwen3.5:9b" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Wait until it has finished loading.");
    expect(alert.closest("li")?.textContent).toContain("qwen3.5:9b");
  });

  it("reads the list again instead of failing when a load's answer missed the deadline", async () => {
    let started = false;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    serve(
      async () => {
        if (!started) return json(listOf([IDLE]));
        await held;
        return json(listOf([{ ...IDLE, state: "loading" }]));
      },
      () => { started = true; return json({ error: "desktop_unavailable" }, 503); },
    );
    render(<LocalModelsSheet onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load llama3:latest" }));
    await waitFor(() => expect(gets()).toBe(2));
    // While the read is on its way, the 503 says nothing of its own.
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
    expect(screen.queryByRole("alert")).toBeNull();
    release();
    const card = screen.getByText("llama3:latest").closest("li") as HTMLElement;
    await waitFor(() => expect(card.textContent).toContain("Loading into memory…"));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Open .* on the desktop/)).toBeNull();
  });

  it("polls fast for 30 s after a write went unconfirmed, then slows down", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    serve(() => json(listOf([IDLE])), () => json({ error: "desktop_unavailable" }, 503));
    render(<LocalModelsSheet onClose={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(gets()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Load llama3:latest" }));
    await tick(100, 50);
    expect(posts()).toHaveLength(1);
    expect(gets()).toBe(2);
    // The list stays idle, yet it is read every 2.5 s: the load may have started.
    await tick(29_000);
    expect(gets()).toBe(13);
    await tick(2_000);
    const settled = gets();
    await tick(8_000);
    expect(gets()).toBe(settled);
    await tick(2_000);
    expect(gets()).toBe(settled + 1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("restarts the fast reads for each write that goes unconfirmed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    serve(() => json(listOf([IDLE, row({ name: "phi3:mini" })])), () => json({ error: "desktop_unavailable" }, 503));
    render(<LocalModelsSheet onClose={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    fireEvent.click(screen.getByRole("button", { name: "Load llama3:latest" }));
    await tick(20_000);
    fireEvent.click(screen.getByRole("button", { name: "Load phi3:mini" }));
    await tick(20_000);
    // 40 s after the first, 20 s after the second: still on the fast clock.
    const now = gets();
    await tick(5_000);
    expect(gets()).toBe(now + 2);
  });

  it("reads nothing more once closed while a write is on its way", async () => {
    let answer!: (response: Response) => void;
    const onChange = vi.fn();
    serve(() => json(listOf([IDLE])), () => new Promise<Response>((resolve) => { answer = resolve; }));
    const view = render(<LocalModelsSheet onClose={() => {}} onChange={onChange} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load llama3:latest" }));
    const before = gets();
    view.unmount();
    await act(async () => {
      answer(json({ error: "desktop_unavailable" }, 503));
      await new Promise((resolve) => { setTimeout(resolve, 30); });
    });
    expect(gets()).toBe(before);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("says to open the app only when the read also finds no window", async () => {
    let open = true;
    serve(
      () => (open ? json(listOf([IDLE])) : json({ error: "desktop_unavailable" }, 503)),
      () => { open = false; return json({ error: "desktop_unavailable" }, 503); },
    );
    render(<LocalModelsSheet onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load llama3:latest" }));
    expect((await screen.findByRole("alert")).textContent).toBe(`Open ${BRAND.display} on the desktop to see and load models.`);
    expect(screen.queryByText("llama3:latest")).toBeNull();
  });

  it("says to open the app when there is no desktop window", async () => {
    serve(() => json({ error: "desktop_unavailable" }, 503));
    render(<LocalModelsSheet onClose={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toBe(`Open ${BRAND.display} on the desktop to see and load models.`);
  });

  it("offers Start Ollama when the desktop can start it, and says when a start failed", async () => {
    serve(
      () => json(listOf([IDLE], { server: "stopped", can_start: true, start_failed: true })),
      () => json(listOf([IDLE], { server: "starting" }), 202),
    );
    render(<LocalModelsSheet onClose={() => {}} />);
    expect(await screen.findByText("Ollama isn't running on the desktop.")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Ollama didn't start. Start it on the desktop.");
    // No Load while the server is down.
    expect(screen.queryByRole("button", { name: /^Load / })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Start Ollama/ }));
    expect(await screen.findByText("Starting Ollama…")).toBeTruthy();
    expect(posts()).toEqual([{ action: "start" }]);
    expect(screen.queryByRole("button", { name: /Start Ollama/ })).toBeNull();
  });

  it("says when the desktop refused a Start, under its button", async () => {
    serve(
      () => json(listOf([IDLE], { server: "stopped", can_start: true })),
      () => json({ error: "desktop_error" }, 502),
    );
    render(<LocalModelsSheet onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Start Ollama/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("That didn't work. Check Ollama on the desktop.");
    expect(posts()).toEqual([{ action: "start" }]);
    await waitFor(() => expect(gets()).toBe(2));
    expect(screen.getByRole("button", { name: /Start Ollama/ })).toBeTruthy();
  });

  it("offers no Start when the desktop cannot start Ollama without asking", async () => {
    serve(() => json(listOf([], { server: "unreachable" })));
    render(<LocalModelsSheet onClose={() => {}} />);
    expect(await screen.findByText(/isn't answering/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Start Ollama/ })).toBeNull();
  });

  it("polls every 2.5 s while a model loads, every 10 s otherwise, and stops when closed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let loading = true;
    serve(() => json(listOf([{ ...IDLE, state: loading ? "loading" : "idle" }])));
    const view = render(<LocalModelsSheet onClose={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(gets()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(gets()).toBe(2);
    loading = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(gets()).toBe(3);
    // Idle now: nothing at 2.5 s, the next read at 10 s.
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(gets()).toBe(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(7_500); });
    expect(gets()).toBe(4);
    view.unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(gets()).toBe(4);
  });

  it("polls fast while Ollama starts and stops while the page is hidden", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    serve(() => json(listOf([], { server: "starting" })));
    render(<LocalModelsSheet onClose={() => {}} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(gets()).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(gets()).toBe(2);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    try {
      await act(async () => { fireEvent(document, new Event("visibilitychange")); });
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      expect(gets()).toBe(2);
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      await act(async () => { fireEvent(document, new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(0); });
      expect(gets()).toBe(3);
    } finally {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    }
  });
});

describe("local models — the Home row", () => {
  it.each([
    ["the switch is off", () => json({ error: "local_models_disabled" }, 403)],
    ["the sidecar predates the routes", () => new Response("not found", { status: 404 })],
    ["Ollama is not installed", () => json(listOf([], { server: "not_installed" }))],
    ["the answer is not a list", () => json({ projects: [] })],
  ])("is left out when %s", async (_name, answer) => {
    serve(answer);
    const view = render(<LocalModelsSection />);
    await waitFor(() => expect(gets()).toBe(1));
    await act(async () => {});
    expect(view.container.innerHTML).toBe("");
  });

  it("says to open the app with no desktop window", async () => {
    serve(() => json({ error: "desktop_unavailable" }, 503));
    render(<LocalModelsSection />);
    expect(await screen.findByText(`Open ${BRAND.display} on the desktop to see and load models.`)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Local models" })).toBeTruthy();
  });

  it("says to update the desktop app when the window does not know the request", async () => {
    serve(() => json({ error: "unknown_request" }, 400));
    render(<LocalModelsSection />);
    const button = await screen.findByRole("button", { name: /Ollama models on the desktop/ });
    await waitFor(() => expect(button.textContent).toContain(`Update ${BRAND.display} on the desktop to use local models from the phone.`));
    expect(button.textContent).not.toContain("Couldn't reach the desktop.");
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Local models" });
    expect((await within(dialog).findByRole("alert")).textContent).toBe(`Update ${BRAND.display} on the desktop to use local models from the phone.`);
  });

  it("keeps the newer list when an older read lands after it", async () => {
    let releaseFirst: (response: Response) => void = () => {};
    let call = 0;
    serve(() => {
      call += 1;
      if (call === 1) return new Promise<Response>((resolve) => { releaseFirst = resolve; });
      return json(listOf([LOADED, IDLE]));
    });
    render(<LocalModelsSection />);
    await waitFor(() => expect(gets()).toBe(1));
    // The page flips back into view before the first read answers.
    await act(async () => { fireEvent(document, new Event("visibilitychange")); });
    const button = await screen.findByRole("button", { name: /Ollama models on the desktop/ });
    await waitFor(() => expect(button.textContent).toContain("qwen3.5:9b in memory · 2 installed"));
    await act(async () => { releaseFirst(json(listOf([LOADED, IDLE, CLOUD]))); });
    await act(async () => {});
    expect(button.textContent).toContain("qwen3.5:9b in memory · 2 installed");
  });

  it("reports the loaded models, follows the desktop on a slow clock, and opens on request", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    let models = [LOADED, IDLE];
    serve(() => json(listOf(models)));
    const onLoaded = vi.fn();
    const view = render(<LocalModelsSection onLoaded={onLoaded} />);
    await tick(500);
    expect(onLoaded).toHaveBeenLastCalledWith(["qwen3.5:9b"]);
    // Unloaded on the desktop: the next slow read says so.
    models = [{ ...LOADED, state: "idle" }, IDLE];
    await tick(30_000);
    expect(onLoaded).toHaveBeenLastCalledWith([]);
    expect(screen.getByRole("button", { name: /Ollama models on the desktop/ }).textContent).toContain("0 loaded · 2 installed");
    view.rerender(<LocalModelsSection onLoaded={onLoaded} openRequest={1} />);
    await tick(500);
    expect(screen.getByRole("dialog", { name: "Local models" })).toBeTruthy();
  });

  it("captions the row with the counts and opens the sheet", async () => {
    serve(() => json(listOf([LOADED, IDLE, CLOUD])));
    render(<LocalModelsSection />);
    const button = await screen.findByRole("button", { name: /Ollama models on the desktop/ });
    await waitFor(() => expect(button.textContent).toContain("qwen3.5:9b in memory · 3 installed"));
    fireEvent.click(button);
    expect(await screen.findByRole("dialog", { name: "Local models" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("local models — saved runtimes besides Ollama", () => {
  const STUDIO: LocalRuntimeRow = {
    id: "rt-abcd1234", label: "Studio", kind: "lmstudio", state: "running", can_load: true,
    models: [
      { name: "zeta", state: "idle" },
      { name: "qwen3-4b", size: 2_500_000_000, context_length: 32768, state: "loaded" },
    ],
  };
  const DOWN: LocalRuntimeRow = { id: "rt-down0001", label: "", kind: "llama_server", state: "down", can_load: false, models: [] };
  const GENERIC: LocalRuntimeRow = { id: "rt-gen00001", label: "Proxy", kind: "openai_compat", state: "running", can_load: false, load_why: "no_load_api", models: [{ name: "gpt-x", state: "unknown" }] };

  it("reads a runtime strictly: a foreign id, a made-up state and a nameless model are dropped", () => {
    const list = normalizeLocalModels({
      server: "running", can_start: false, start_failed: false, models: [],
      runtimes: [
        { id: "http://127.0.0.1:1234", label: "x", kind: "lmstudio", state: "running", can_load: true, models: [] },
        { id: "rt-abcd1234", label: "Studio", kind: "lmstudio", state: "bogus", can_load: true, models: [{ name: "m", state: "loaded" }] },
        { id: "rt-wxyz5678", kind: "lmstudio", state: "running", can_load: true, models: [{ size: 1 }, { name: "m", state: "weird", size: 0 }] },
      ],
    });
    // An unknown state reads "unavailable": nothing to load, no models shown.
    expect(list?.runtimes).toEqual([
      { id: "rt-abcd1234", label: "Studio", kind: "lmstudio", state: "unavailable", can_load: false, models: [] },
      { id: "rt-wxyz5678", label: "", kind: "lmstudio", state: "running", can_load: true, models: [{ name: "m", state: "unknown" }] },
    ]);
    expect(normalizeLocalModels({ server: "running", models: [] })).not.toHaveProperty("runtimes");
  });

  it("names a runtime by its label, else by its kind, and sorts its models like Ollama's", () => {
    const t = (key: string) => key === "localRuntime.kind.llama_server" ? "llama.cpp server" : key;
    expect(runtimeName(STUDIO, t as never)).toBe("Studio");
    expect(runtimeName(DOWN, t as never)).toBe("llama.cpp server");
    expect(sortRuntimeModels(STUDIO.models).map((model) => model.name)).toEqual(["qwen3-4b", "zeta"]);
    // Polls fast while a runtime's model loads.
    expect(pollDelay(listOf([], { runtimes: [{ ...STUDIO, models: [{ name: "zeta", state: "loading" }] }] }), false)).toBe(FAST_POLL);
    expect(summary(listOf([], { server: "not_installed", runtimes: [STUDIO] }))).toEqual({ key: "runtimesOnly", runtimes: 1, loaded: 1 });
  });

  it("groups the runtimes under Ollama's list, a down one with its line, and keeps Ollama's rows as they were", async () => {
    serve(() => json(listOf([IDLE], { runtimes: [STUDIO, DOWN, GENERIC] })));
    render(<LocalModelsSheet onClose={() => {}} />);
    const dialog = await screen.findByRole("dialog", { name: "Local models" });
    await within(dialog).findByText("qwen3-4b");
    const studio = within(dialog).getByRole("region", { name: "Studio" });
    const down = within(dialog).getByRole("region", { name: "llama.cpp server" });
    const generic = within(dialog).getByRole("region", { name: "Proxy" });

    expect(within(dialog).getByRole("button", { name: "Load llama3:latest" })).toBeTruthy();
    expect(studio.textContent).toContain("LM Studio");
    const card = (name: string) => within(studio).getByText(name).closest("li") as HTMLElement;
    expect(card("qwen3-4b").textContent).toContain("2.3 GB · 32,768 tokens of context");
    expect(card("qwen3-4b").textContent).toContain("In memory");
    expect(within(card("qwen3-4b")).getByRole("button", { name: "Unload qwen3-4b" })).toBeTruthy();
    expect(within(card("zeta")).getByRole("button", { name: "Load zeta" })).toBeTruthy();
    // In memory first.
    expect(within(studio).getAllByRole("listitem").map((item) => item.querySelector("strong")?.textContent)).toEqual(["qwen3-4b", "zeta"]);

    // A runtime that is down is listed, with the line, and no button.
    expect(down.textContent).toContain("Not running. Start it on the desktop.");
    expect(within(down).queryByRole("button")).toBeNull();

    // The generic kind carries its caution, and its load is disabled with the reason.
    expect(generic.textContent).toContain("not verified local");
    expect(generic.textContent).toContain("This runtime cannot load or unload models from here.");
    expect((within(generic).getByRole("button", { name: "Load gpt-x" }) as HTMLButtonElement).disabled).toBe(true);

    // Nothing that starts, stops, downloads or deletes a runtime.
    for (const button of within(dialog).getAllByRole("button")) {
      expect(`${button.textContent} ${button.getAttribute("aria-label")}`).not.toMatch(/start|stop|download|delete|pull|remove|update|install/i);
    }
  });

  it("loads on a runtime with its id and unloads at once, each model keyed by runtime", async () => {
    serve(
      () => json(listOf([], { runtimes: [STUDIO, { ...STUDIO, id: "rt-other001", label: "Second" }] })),
      () => new Promise<Response>(() => {}),
    );
    render(<LocalModelsSheet onClose={() => {}} />);
    const studio = await screen.findByRole("region", { name: "Studio" });
    fireEvent.click(within(studio).getByRole("button", { name: "Load zeta" }));
    expect(posts()).toEqual([{ action: "load", model: "zeta", runtime: "rt-abcd1234" }]);
    // Only that runtime's row is busy; the same name on another runtime is not.
    expect(within(studio).getByText("zeta").closest("li")?.textContent).toContain("Loading into memory…");
    const second = screen.getByRole("region", { name: "Second" });
    expect((within(second).getByRole("button", { name: "Load zeta" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(second).getByRole("button", { name: "Unload qwen3-4b" }));
    expect(posts()[1]).toEqual({ action: "unload", model: "qwen3-4b", runtime: "rt-other001" });
  });

  it("words a runtime's refusal from its code, under its row", async () => {
    serve(() => json(listOf([], { runtimes: [STUDIO] })), () => json({ error: "runtime_not_running" }, 409));
    render(<LocalModelsSheet onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Unload qwen3-4b" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("That runtime isn\u2019t running. Start it on the desktop.");
    expect(alert.closest("li")?.textContent).toContain("qwen3-4b");
  });

  it("keeps the sheet when Ollama is not installed but a runtime is saved", async () => {
    serve(() => json(listOf([], { server: "not_installed", runtimes: [STUDIO] })));
    render(<LocalModelsSheet onClose={() => {}} />);
    const dialog = await screen.findByRole("dialog", { name: "Local models" });
    await within(dialog).findByRole("region", { name: "Studio" });
    expect(dialog.textContent).not.toContain("Ollama isn");
  });
});
