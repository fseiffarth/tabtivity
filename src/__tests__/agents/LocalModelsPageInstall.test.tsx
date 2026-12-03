/**
 * The intro's Local models page installs in place where Settings' one-click
 * path needs no password — every runner CLI through the Manage CLIs installer
 * (its row in the local-model CLIs list), Ollama on Windows — with a live log
 * and a re-detect, keeps the terminal for Ollama's sudo script on
 * Linux/macOS, offers the terminal tab when the install sandbox cannot start,
 * and says why Download is disabled.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(), emit: vi.fn() }));
const runInstallInTab = vi.fn();
vi.mock("../../lib/installCommand", async (orig) => ({
  ...(await orig<typeof import("../../lib/installCommand")>()),
  runInstallInTab: (...a: unknown[]) => runInstallInTab(...a),
}));

import { LocalModelsPage } from "../../components/layout/intro/LocalModelsPage";
import { resetOllamaStatusPoller } from "../../lib/ollamaStatus";
import { ELSEWHERE_POLL_MS, resetInstallRuns } from "../../stores/installRuns";
import { INSTALL_FENCE_UNAVAILABLE } from "../../lib/agents/agentFence";

const invokeMock = vi.mocked(invoke);
const listenMock = vi.mocked(listen);
type Handler = () => unknown;
let progress: (line: string) => void = () => {};
/** The agent installer's lines carry the CLI they belong to. */
const AGENT_ID = "vibe";

/** The local-model CLIs: the driver rows of `list_local_drivers`, plus Vibe's own. */
const DRIVERS = ["opencode", "pi", "claude", "codex", "droid", "openclaw", "cline"].map((id) => ({
  id,
  label: id === "opencode" ? "OpenCode" : id,
  available: false,
  needs_tools_unsupported: false,
  heavy_harness: false,
}));
/** `list_agents` rows for every local-model CLI; `installed` ids are the ones found. */
let installedIds: string[] = [];
const registry = () =>
  [...DRIVERS.map((d) => d.id), "vibe"].map((id) => ({ id, installed: installedIds.includes(id), shell_kind: "bash" }));

function backend(extra: Record<string, Handler>) {
  const handlers: Record<string, Handler> = {
    ollama_is_installed: () => false,
    ollama_install_strategy: () => ({ os: "linux", command: "curl ollama | sh", auto: true, download_url: "" }),
    list_agents: () => registry(),
    machine_load_snapshot: () => ({ mem_total_bytes: 16e9 }),
    gpu_memory_snapshot: () => [],
    ollama_status: () => "stopped",
    list_ollama_models_detailed: () => [],
    list_local_drivers: () => DRIVERS,
    agent_is_installed: () => false,
    ...extra,
  };
  invokeMock.mockImplementation(async (cmd: string) => {
    const h = handlers[cmd];
    if (!h) throw new Error(`unmocked ${cmd}`);
    return h();
  });
}

beforeEach(() => {
  installedIds = [];
  resetOllamaStatusPoller();
  listenMock.mockImplementation(async (_event, handler) => {
    progress = (line) => (handler as (e: { payload: { id: string; line: string } }) => void)({ payload: { id: AGENT_ID, line } });
    return () => {};
  });
});

afterEach(() => {
  cleanup();
  resetOllamaStatusPoller();
  invokeMock.mockReset();
  listenMock.mockReset();
  runInstallInTab.mockReset();
  resetInstallRuns();
  vi.useRealTimers();
});

describe("LocalModelsPage installs", () => {
  it("lists every local-model CLI with Mistral Vibe as one row among them", async () => {
    installedIds = ["opencode"];
    backend({});
    render(<LocalModelsPage onClose={() => {}} />);
    const vibe = await screen.findByRole("button", { name: "Install Mistral Vibe" });
    expect(vibe).toBeTruthy();
    for (const id of ["pi", "claude", "codex", "droid", "openclaw", "cline"]) {
      expect(screen.getByRole("button", { name: `Install ${id}` })).toBeTruthy();
    }
    // An installed one has no button; the runners line names it.
    expect(screen.queryByRole("button", { name: "Install OpenCode" })).toBeNull();
    expect(screen.getByText("Runners available: OpenCode")).toBeTruthy();
  });

  it("installs a CLI through install_agent with a live log, then re-detects and stays open", async () => {
    let finish: () => void = () => {};
    backend({
      agent_is_installed: () => installedIds.includes("vibe"),
      install_agent: () =>
        new Promise<string>((r) => {
          finish = () => {
            installedIds = ["vibe"];
            r("ok");
          };
        }),
    });
    const onClose = vi.fn();
    render(<LocalModelsPage onClose={onClose} />);
    fireEvent.click(await screen.findByRole("button", { name: "Install Mistral Vibe" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("install_agent", { id: "vibe" }));
    const busy = await screen.findByRole("button", { name: "Installing…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(listenMock).toHaveBeenCalled());
    progress("Downloading uv");
    expect((await screen.findByRole("log")).textContent).toContain("Downloading uv");
    finish();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Install Mistral Vibe" })).toBeNull());
    expect(runInstallInTab).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("waits on another run's lock without offering the terminal", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    backend({
      agent_is_installed: () => installedIds.includes("vibe"),
      install_agent: () => {
        throw "Mistral is already being installed or updated. Wait for that run to finish.";
      },
    });
    render(<LocalModelsPage onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Install Mistral Vibe" }));
    await vi.waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByRole("button", { name: "Run in a terminal tab" })).toBeNull();
    installedIds = ["vibe"];
    await vi.advanceTimersByTimeAsync(ELSEWHERE_POLL_MS);
    await waitFor(() => expect(screen.queryByRole("button", { name: /Install Mistral Vibe|Installing…/ })).toBeNull());
  });

  it("shows an ordinary failure as it is, with no terminal button", async () => {
    backend({
      install_agent: () => {
        throw "uv: network unreachable";
      },
    });
    render(<LocalModelsPage onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Install Mistral Vibe" }));
    expect((await screen.findByRole("alert")).textContent).toContain("uv: network unreachable");
    expect(screen.queryByRole("button", { name: "Run in a terminal tab" })).toBeNull();
  });

  it("offers the terminal tab, with the install line, when the install sandbox cannot start", async () => {
    backend({
      install_agent: () => {
        throw `${INSTALL_FENCE_UNAVAILABLE} Install sandbox: bubblewrap is unavailable, so nothing was installed.`;
      },
      agent_install_terminal_command: () => "mkdir -p '/r' && cd '/r' && env HOME='/r' sh -c 'curl vibe | bash'",
    });
    const onClose = vi.fn();
    render(<LocalModelsPage onClose={onClose} />);
    fireEvent.click(await screen.findByRole("button", { name: "Install Mistral Vibe" }));
    // The reason is shown without its marker.
    expect(await screen.findByText("Install sandbox: bubblewrap is unavailable, so nothing was installed.")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Run in a terminal tab" }));
    await waitFor(() =>
      expect(runInstallInTab).toHaveBeenCalledWith(
        "Install Mistral Vibe",
        "mkdir -p '/r' && cd '/r' && env HOME='/r' sh -c 'curl vibe | bash'",
        "bash",
      ),
    );
    expect(invokeMock).toHaveBeenCalledWith("agent_install_terminal_command", { id: "vibe", action: null });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("installs Ollama headless on Windows and starts it", async () => {
    let ollama = false;
    backend({
      ollama_is_installed: () => ollama,
      ollama_install_strategy: () => ({ os: "windows", command: "winget install Ollama.Ollama", auto: true, download_url: "" }),
      install_ollama: () => {
        ollama = true;
        return "ok";
      },
      ensure_ollama_running: () => undefined,
    });
    const onClose = vi.fn();
    render(<LocalModelsPage onClose={onClose} />);
    fireEvent.click(await screen.findByRole("button", { name: "Install Ollama" }));
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith("ensure_ollama_running"));
    expect(runInstallInTab).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the terminal for Ollama's sudo script on Linux", async () => {
    backend({});
    const onClose = vi.fn();
    render(<LocalModelsPage onClose={onClose} />);
    fireEvent.click(await screen.findByRole("button", { name: "Install Ollama in a terminal" }));
    expect(runInstallInTab).toHaveBeenCalledWith("Install Ollama", "curl ollama | sh", "bash");
    expect(invokeMock.mock.calls.some(([cmd]) => cmd === "install_ollama")).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("says why Download is disabled", async () => {
    backend({});
    render(<LocalModelsPage onClose={() => {}} />);
    const pull = await screen.findByRole("button", { name: /^Download / });
    expect((pull as HTMLButtonElement).disabled).toBe(true);
    expect(await screen.findByText("Install Ollama first (step 1).")).toBeTruthy();
    expect(pull.getAttribute("aria-describedby")).toBe("intro-models-pull-blocked");
  });
});
