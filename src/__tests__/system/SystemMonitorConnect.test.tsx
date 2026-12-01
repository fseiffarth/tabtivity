/**
 * The system monitor of a machine that is off offers Connect itself: the machine
 * dialog through the global store's own `connect` (password and terminal login
 * after a failed one), a project's host through the Remote machines window.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.resolve(null)) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
  emit: vi.fn(() => Promise.resolve()),
}));
const { openConnectionInRoot } = vi.hoisted(() => ({ openConnectionInRoot: vi.fn() }));
vi.mock("../../lib/remote/remoteConnect", async (orig) => ({
  ...(await orig<typeof import("../../lib/remote/remoteConnect")>()),
  openConnectionInRoot,
}));

import { invoke } from "@tauri-apps/api/core";
import { SystemMonitorPane } from "../../components/monitoring/SystemMonitorPane";
import { useGlobalMachinesStore } from "../../stores/remote/globalMachines";
import { useGlobalMachineMonitorStore } from "../../stores/remote/globalMachineMonitor";
import { useProjectsStore } from "../../stores/projects";
import { useRemoteMachinesStore } from "../../stores/remote/remoteMachines";
import { translateNow } from "../../lib/i18n";
import type { GlobalMachine, ProjectEntry } from "../../types";

const call = invoke as unknown as ReturnType<typeof vi.fn>;
const machine = { id: "m1", host: "node.example.org", user: "ada" } as GlobalMachine;
const connectButton = () => screen.getByRole("button", { name: translateNow("common.connect") });
const show = () =>
  render(<SystemMonitorPane projectId={null} visible globalMachine={{ user: "ada", host: "node.example.org" }} />);
const logins = () => call.mock.calls.filter(([cmd]) => cmd === "ssh_connect").map(([, args]) => args);

beforeEach(() => {
  call.mockReset();
  call.mockImplementation(() => Promise.resolve(null));
  openConnectionInRoot.mockReset();
  useGlobalMachinesStore.setState({ machines: [machine], status: {}, reachable: {}, errors: {}, loaded: true });
  useGlobalMachineMonitorStore.getState().open(machine);
});
afterEach(cleanup);

describe("system monitor of an off machine", () => {
  it("connects the machine as a gesture and then samples it", async () => {
    show();
    fireEvent.click(connectButton());
    await waitFor(() => expect(useGlobalMachinesStore.getState().status.m1).toBe("connected"));
    expect(logins()).toEqual([expect.objectContaining({ host: "node.example.org", user: "ada", background: false })]);
    await waitFor(() =>
      expect(call.mock.calls.some(([cmd]) => cmd === "global_machine_monitor_snapshot")).toBe(true),
    );
  });

  it("asks for the password after a failed login and sends it", async () => {
    call.mockImplementation((cmd: string) =>
      cmd === "ssh_connect" ? Promise.reject("some refusal") : Promise.resolve(null),
    );
    show();
    expect(screen.queryByLabelText(translateNow("machines.sshPasswordPlaceholder"))).toBeNull();
    fireEvent.click(connectButton());
    const field = await screen.findByLabelText(translateNow("machines.sshPasswordPlaceholder"));
    expect(screen.getByRole("alert").textContent).toContain("some refusal");
    fireEvent.change(field, { target: { value: "fake-pw" } });
    fireEvent.click(connectButton());
    await waitFor(() => expect(logins()).toHaveLength(2));
    expect(logins()[1]).toMatchObject({ password: "fake-pw", remember: null }); // privacy-check: ok — test fixture
  });

  it("hands a login over to the root terminal and gets out of its way", () => {
    useGlobalMachinesStore.setState({ status: { m1: "error" }, errors: { m1: "no password login" } });
    show();
    fireEvent.click(screen.getByRole("button", { name: translateNow("machines.loginInTerminal") }));
    expect(openConnectionInRoot).toHaveBeenCalledWith(
      expect.objectContaining({ login: { kind: "ssh", user: "ada", host: "node.example.org", port: null } }),
    );
    expect(useGlobalMachineMonitorStore.getState().machine).toBeNull();
  });
});

describe("system monitor of a project's unconnected host", () => {
  it("opens the project's Remote machines window", async () => {
    useProjectsStore.setState({
      projects: [
        {
          id: "p1",
          name: "P",
          remote: { host: "node.example.org", user: "ada", remote_path: "/srv/p" },
        } as unknown as ProjectEntry,
      ],
    });
    render(<SystemMonitorPane projectId="p1" visible />);
    fireEvent.click(screen.getAllByRole("tab")[1]);
    fireEvent.click(connectButton());
    await waitFor(() => expect(useRemoteMachinesStore.getState().projectId).toBe("p1"));
  });
});
