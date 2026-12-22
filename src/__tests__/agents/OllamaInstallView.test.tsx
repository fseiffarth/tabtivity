/**
 * Settings / Models → Ollama, not installed. Linux's install script needs
 * `sudo`, so the one button runs it in a terminal tab (never the headless
 * command) and the screen notices the result; macOS and Windows stay headless.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})), emit: vi.fn() }));
const runInstallInTab = vi.fn();
vi.mock("../../lib/installCommand", () => ({ runInstallInTab: (...a: unknown[]) => runInstallInTab(...a) }));
vi.mock("../../components/models/LocalAgentClisList", () => ({ LocalAgentClisList: () => null }));

import { OLLAMA_INSTALL_POLL_MS, OllamaInstallView } from "../../components/settings/OllamaInstallView";

const invokeMock = vi.mocked(invoke);
let installed = false;
let serverUp = false;

beforeEach(() => {
  vi.useFakeTimers();
  installed = false;
  serverUp = false;
  runInstallInTab.mockReset();
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => {
    if (cmd === "ollama_is_installed") return installed;
    if (cmd === "list_ollama_models_detailed") {
      if (!serverUp) throw new Error("not_running");
      return [];
    }
    return "";
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const view = (os: string, onInstalled = vi.fn()) => {
  render(
    <OllamaInstallView
      strategy={{ os, command: "curl ollama | sh", auto: true, download_url: "" }}
      localClis={{ rows: null } as never}
      onInstalled={onInstalled}
    />,
  );
  return onInstalled;
};
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(OLLAMA_INSTALL_POLL_MS); });
const headless = () => invokeMock.mock.calls.filter(([cmd]) => cmd === "install_ollama");

describe("Ollama install screen", () => {
  it("installs in a terminal tab on Linux and waits for the server, starting none", async () => {
    const done = view("linux");
    expect(screen.queryByRole("button", { name: "Run in terminal" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Install Ollama" }));
    expect(runInstallInTab.mock.calls[0].slice(1)).toEqual(["curl ollama | sh", "bash"]);
    expect(headless()).toHaveLength(0);
    await tick();
    installed = true; // the binary is down, the service not yet set up
    await tick();
    expect(done).not.toHaveBeenCalled();
    serverUp = true;
    await tick();
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(false);
  });

  it("stays headless on macOS", async () => {
    const done = view("macos");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Install Ollama" }));
    });
    expect(headless()).toHaveLength(1);
    expect(runInstallInTab).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith(true);
  });
});
