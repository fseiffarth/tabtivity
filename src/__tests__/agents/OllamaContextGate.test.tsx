import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

import { useOllamaContextGate } from "../../components/tabs/useOllamaContextGate";

let windowSize = 4096;
let restartError: string | null = null;
const answered = vi.fn();

function Host() {
  const gate = useOllamaContextGate();
  return (
    <>
      <button type="button" onClick={() => void gate.passes("qwen4").then(answered)}>
        open
      </button>
      {gate.dialogs}
    </>
  );
}

const restarts = () => invoke.mock.calls.filter(([cmd]) => cmd === "restart_ollama_server").length;

describe("useOllamaContextGate", () => {
  beforeEach(() => {
    windowSize = 4096;
    restartError = null;
    answered.mockReset();
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_ollama_models_detailed") {
        return [{ name: "qwen4:latest", running: true, size_vram: 1, size: 1, context_length: windowSize }];
      }
      if (cmd === "ollama_context_plan") return { env: null, auto: 65_536, systemd: false };
      if (cmd === "restart_ollama_server" && restartError) throw restartError;
      return undefined;
    });
    render(<Host />);
  });

  it("asks nothing at 32k", async () => {
    windowSize = 32_768;
    fireEvent.click(screen.getByText("open"));
    await waitFor(() => expect(answered).toHaveBeenCalledWith(true));
    expect(restarts()).toBe(0);
  });

  it("restarts a server too small for an agent, then opens", async () => {
    fireEvent.click(screen.getByText("open"));
    fireEvent.click(await screen.findByRole("button", { name: "Restart Ollama" }));
    await waitFor(() => expect(answered).toHaveBeenCalledWith(true));
    expect(restarts()).toBe(1);
  });

  it("opens without a restart when the user says so", async () => {
    fireEvent.click(screen.getByText("open"));
    fireEvent.click(await screen.findByRole("button", { name: "Open anyway" }));
    await waitFor(() => expect(answered).toHaveBeenCalledWith(true));
    expect(restarts()).toBe(0);
  });

  it("says so and opens nothing when the restart fails", async () => {
    restartError = "ollama_still_running";
    fireEvent.click(screen.getByText("open"));
    fireEvent.click(await screen.findByRole("button", { name: "Restart Ollama" }));
    expect(await screen.findByText("Ollama didn't restart.")).toBeTruthy();
    expect(answered).not.toHaveBeenCalledWith(true);
  });
});
