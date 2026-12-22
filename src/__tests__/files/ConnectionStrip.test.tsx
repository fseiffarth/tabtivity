/**
 * A remote project's connection strip: the primary host's state in words, the
 * Remote/Local switch, the run-host picker on the Remote side, and Connect
 * (the Remote machines window's own dialog) while not connected.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn().mockResolvedValue(null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

import { ConnectionStrip } from "../../components/files/ConnectionStrip";
import { useRemoteStatusStore } from "../../stores/remote/remoteStatus";
import { useConnectDialogStore } from "../../stores/remote/connectDialog";
import type { ProjectEntry } from "../../types";

const PROJECT = {
  id: "p1",
  name: "p1",
  status: "active",
  position: 0,
  local_file: "/state/p1/project.json",
  remote: { host: "h", user: "u", remote_path: "/srv/p1", label: "lab-box" },
} as ProjectEntry;

function setSsh(ssh?: "off" | "connecting" | "connected" | "error") {
  useRemoteStatusStore.setState({
    byProject: ssh ? { p1: { ssh, vpn: "off" } } : {},
    byHost: {},
  });
}

function mount(source: "remote" | "local" = "remote", hostPinned = false, setSource = vi.fn()) {
  render(<ConnectionStrip projectId="p1" project={PROJECT} source={source} setSource={setSource} hostPinned={hostPinned} />);
  return { setSource };
}

describe("ConnectionStrip", () => {
  beforeEach(() => {
    useConnectDialogStore.setState({ projectId: null, hostId: null });
  });

  it("says Connected, with no Connect button", () => {
    setSsh("connected");
    mount();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(document.querySelector(".conn-strip")!.getAttribute("data-conn")).toBe("connected");
  });

  it("says Connecting while the handshake runs, with no Connect button", () => {
    setSsh("connecting");
    mount();
    expect(screen.getByText("Connecting")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it.each([["off" as const], ["error" as const], [undefined]])("says Not connected for %s and Connect opens the machine's dialog", async (ssh) => {
    setSsh(ssh);
    mount();
    expect(screen.getByText("Not connected")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    });
    expect(useConnectDialogStore.getState()).toMatchObject({ projectId: "p1", hostId: "primary" });
  });

  it("carries the Remote/Local switch, and the run-host picker only on the Remote side", () => {
    setSsh("connected");
    const { setSource } = mount("remote");
    expect(document.querySelector(".side-panel-source-switch")).not.toBeNull();
    const picker = document.querySelector(".side-panel-run-host--strip")!;
    expect(picker.textContent).toContain("lab-box");
    fireEvent.click(screen.getByText("Local"));
    expect(setSource).toHaveBeenCalledWith("local");
  });

  it("drops the picker on the Local side", () => {
    setSsh("connected");
    mount("local");
    expect(document.querySelector(".side-panel-run-host")).toBeNull();
  });

  it("has no switch on a host-pinned project", () => {
    setSsh("connected");
    mount("remote", true);
    expect(document.querySelector(".side-panel-source-switch")).toBeNull();
    expect(document.querySelector(".side-panel-run-host--strip")).not.toBeNull();
  });
});
