import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { vpnPrepareTerminal } from "../../lib/mobileVpn";

const WORK = "/state/openvpn/configs/a__work.ovpn";
const takenBack = () => vi.mocked(invoke).mock.calls.filter(([, args]) => (args as { unused?: boolean } | undefined)?.unused);

describe("a phone's terminal VPN connect that is taken back", () => {
  beforeEach(() => { vi.mocked(invoke).mockReset().mockResolvedValue("/bin/sh /run/connect.sh"); });

  it("leaves a newer one of the same config alone", async () => {
    const first = await vpnPrepareTerminal(WORK);
    const second = await vpnPrepareTerminal(WORK);
    await first.discard();
    expect(takenBack()).toHaveLength(0);
    await second.discard();
    expect(takenBack()).toEqual([["openvpn_phone_connect_command", { config: WORK, unused: true }]]);
  });

  it("is still taken back after a newer one that could not be prepared", async () => {
    const first = await vpnPrepareTerminal(WORK);
    vi.mocked(invoke).mockRejectedValueOnce("this VPN is already connected");
    await expect(vpnPrepareTerminal(WORK)).rejects.toBe("this VPN is already connected");
    await first.discard();
    expect(takenBack()).toHaveLength(1);
  });
});
