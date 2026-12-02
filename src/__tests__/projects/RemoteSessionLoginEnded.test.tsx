/**
 * The New-project dialog's SSH login terminal, when its program ends without a
 * session (a server that refuses the login): the readiness poll stops dialling,
 * the dialog says so, and the login can be opened again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const exits = new Map<string, () => void>();
vi.mock("../../lib/terminal/terminalBus", async (original) => ({
  ...(await original<object>()),
  onTerminalExit: (id: string, h: () => void) => {
    exits.set(id, h);
    return () => {
      if (exits.get(id) === h) exits.delete(id);
    };
  },
}));
vi.mock("../../lib/remote/remoteConnect", () => ({
  forgetConnection: vi.fn(),
  markConnectionOpened: vi.fn(),
  resolveRemoteStartDir: vi.fn().mockResolvedValue("/home/ada"),
}));

import { useRemoteSession } from "../../components/projects/useRemoteSession";
import { forgetConnection } from "../../lib/remote/remoteConnect";

let sshUp = false;
const probes = () => invoke.mock.calls.filter(([cmd]) => cmd === "ssh_connect").length;
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

beforeEach(() => {
  vi.useFakeTimers();
  sshUp = false;
  exits.clear();
  vi.mocked(forgetConnection).mockClear();
  invoke.mockReset();
  invoke.mockImplementation((cmd: string) => {
    if (cmd === "ssh_connect") return sshUp ? Promise.resolve(null) : Promise.reject(new Error("denied"));
    if (cmd.includes("list") || cmd.includes("recent") || cmd.includes("configs")) return Promise.resolve([]);
    return Promise.resolve(null);
  });
});
afterEach(() => vi.useRealTimers());

async function openLogin() {
  const hook = renderHook(() => useRemoteSession({ kind: "new" }));
  act(() => hook.result.current.onSshAddressChange("ada@box.example"));
  await act(async () => { await hook.result.current.startSshTerm(); });
  await settle();
  return hook;
}

describe("useRemoteSession: the SSH login terminal ends", () => {
  it("stops the poll, states it and allows another login", async () => {
    const { result } = await openLogin();
    expect(result.current.sshStatus).toBe("connecting");
    const first = result.current.sshTerm!;

    act(() => exits.get(first.id)!());
    await settle();
    expect(result.current.sshTermEnded).toBe(true);
    expect(result.current.sshStatus).toBe("error");
    expect(result.current.sshError).toMatch(/ended without a session/i);
    expect(forgetConnection).toHaveBeenCalledWith(first.key);

    const before = probes();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(probes()).toBe(before);

    await act(async () => { await result.current.startSshTerm(); });
    expect(result.current.sshTerm!.id).not.toBe(first.id);
    expect(result.current.sshTermEnded).toBe(false);
    expect(result.current.sshStatus).toBe("connecting");
  });

  it("connects when the ended login left its master up", async () => {
    const { result } = await openLogin();
    sshUp = true;
    act(() => exits.get(result.current.sshTerm!.id)!());
    await settle();
    expect(result.current.sshStatus).toBe("connected");
    expect(result.current.sshError).toBe("");
  });

  it("drops an attempt still in flight when the login is closed", async () => {
    let reject!: (e: Error) => void;
    invoke.mockImplementation((cmd: string) =>
      cmd === "ssh_connect"
        ? new Promise((_, r) => { reject = r; })
        : Promise.resolve([]));
    const { result } = await openLogin();
    act(() => result.current.stopSshTerm());
    reject(new Error("denied"));
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(probes()).toBe(1);
    expect(result.current.sshStatus).toBe("idle");
  });
});
