import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const host = vi.hoisted(() => ({ mac: false, windows: false }));
const install = vi.hoisted(() => vi.fn());

vi.mock("../../lib/platform", async (orig) => ({
  ...(await orig<typeof import("../../lib/platform")>()),
  get IS_HOST_MAC() {
    return host.mac;
  },
  get IS_HOST_WINDOWS() {
    return host.windows;
  },
}));
vi.mock("../../lib/installCommand", async (orig) => ({
  ...(await orig<typeof import("../../lib/installCommand")>()),
  runInstallInTab: install,
}));

import { RemoteProjectSection } from "../../components/projects/RemoteProjectSection";

const refresh = vi.fn();
const remote = {
  isRemoteProject: true,
  step: "connect",
  sshTooling: { openvpn: false, password_auth: true },
  refreshSshTooling: refresh,
  vpnEnabled: true,
  vpnConfig: "lab.ovpn",
  vpnConfigs: [],
  vpnStatus: "idle",
  vpnError: "",
  vpnLog: [],
  vpnNeeds: {},
  vpnTerm: null,
  sshStatus: "idle",
  sshAddress: "",
  sshAddresses: [],
  sshPassword: undefined,
  sshError: "",
  sshTerm: null,
  remoteEntries: [],
  remotePaths: [],
} as unknown as Parameters<typeof RemoteProjectSection>[0]["remote"];

function warning(mac: boolean, windows: boolean): string {
  host.mac = mac;
  host.windows = windows;
  render(
    <RemoteProjectSection kind="new" hostFolder="" onClose={() => {}} onUseThisFolder={() => {}} remote={remote} />,
  );
  return screen.getByRole("alert").textContent ?? "";
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the missing-OpenVPN warning", () => {
  it("asks a Mac for OpenVPN alone and installs it in one click", () => {
    expect(warning(true, false)).not.toMatch(/pkexec|polkit/);
    fireEvent.click(screen.getByRole("button", { name: "Install OpenVPN" }));
    expect(install).toHaveBeenCalledWith("Install OpenVPN", expect.stringContaining("brew install openvpn"), "bash");
    fireEvent.click(screen.getByRole("button", { name: "Re-check" }));
    expect(refresh).toHaveBeenCalled();
  });

  it("names no polkit on Windows and offers no Homebrew there", () => {
    expect(warning(false, true)).not.toMatch(/pkexec|polkit/);
    expect(screen.queryByRole("button", { name: "Install OpenVPN" })).toBeNull();
  });

  it("keeps naming polkit on Linux", () => {
    expect(warning(false, false)).toContain("polkit");
  });

  it("installs with the line the backend names on Linux and Windows", () => {
    const tooling = remote.sshTooling as { openvpn_install?: string };
    for (const [windows, line, shell] of [
      [false, "sudo apt install -y openvpn pkexec", "bash"],
      [true, "winget install --id OpenVPNTechnologies.OpenVPN -e --source winget", "default"],
    ] as const) {
      tooling.openvpn_install = line;
      warning(false, windows);
      fireEvent.click(screen.getByRole("button", { name: "Install OpenVPN" }));
      expect(install).toHaveBeenLastCalledWith("Install OpenVPN", line, shell);
      cleanup();
    }
    delete tooling.openvpn_install;
  });
});
