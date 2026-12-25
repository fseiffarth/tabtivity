/** VPN from the phone, desktop half (`lib/mobileVpn`): what it lists, and that
 *  it starts nothing that could raise a dialog at an empty desk. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));

import { vpnConnectDirect, vpnConnectRefusal, vpnList, vpnRestart } from "../../lib/mobileVpn";
import { useVpnStatusStore } from "../../stores/remote/vpn/vpnStatus";

const WORK = "/state/openvpn/configs/a__work.ovpn";
const HOME = "/state/openvpn/configs/b__home.ovpn";
let active: string[];
let way: string;
let link: boolean | null;
let silent: boolean;
let restartError: string | null;

/** The root console stays the phone's; the switch turned off mid-way is
 *  `MobileBridgeSlowWaits.test.tsx`. */
const open = () => undefined;
const called = (command: string) => vi.mocked(invoke).mock.calls.filter(([name]) => name === command);

beforeEach(() => {
  active = [];
  way = "terminal";
  link = true;
  silent = true;
  restartError = null;
  useVpnStatusStore.setState({ byConfig: {}, ended: {}, holders: {}, reconciled: false });
  vi.mocked(invoke).mockReset().mockImplementation((async (command: string) => {
    switch (command) {
      case "openvpn_active": return active;
      case "openvpn_unattended_way": return way;
      case "openvpn_list_configs": return [{ path: WORK, name: "work.ovpn" }, { path: HOME, name: "home.ovpn" }];
      case "openvpn_link_connected": return link;
      case "vpn_can_connect_silently": return silent;
      case "openvpn_restart": if (restartError) throw restartError; return undefined;
      default: return undefined;
    }
  }) as typeof invoke);
});

describe("mobile VPN", () => {
  it("lists each config, telling a connected tunnel from a re-handshaking one", async () => {
    useVpnStatusStore.setState({ ended: { [HOME]: { at: 1, kind: "inactive", line: "secret line" } } });
    active = [WORK];
    const list = await vpnList();
    expect(list).toEqual({ status: "vpn", connect: "terminal", configs: [
      { path: WORK, name: "work.ovpn", state: "connected", can_restart: true },
      { path: HOME, name: "home.ovpn", state: "off", can_restart: false, ended: "inactive" },
    ] });
    link = false;
    expect(await vpnList()).toMatchObject({ configs: [{ state: "reconnecting", can_restart: false }, {}] });
  });

  it("starts no tunnel beside a live one, nor for a file that is not stored", async () => {
    expect(await vpnConnectRefusal(WORK)).toBeNull();
    expect(await vpnConnectRefusal("/etc/evil.ovpn")).toBe("vpn_not_found");
    active = [HOME];
    expect(await vpnConnectRefusal(WORK)).toBe("already_up");
  });

  it("asks again for a tunnel whose login was abandoned", async () => {
    useVpnStatusStore.getState().setState(WORK, "connecting");
    expect(await vpnConnectRefusal(WORK)).toBeNull();
    expect(await vpnConnectRefusal(HOME)).toBe("already_up");
  });

  it("connects directly only with every credential saved", async () => {
    way = "direct";
    silent = false;
    expect(await vpnConnectDirect(WORK, open)).toMatchObject({ status: "error", code: "needs_login" });
    expect(called("openvpn_connect")).toHaveLength(0);
    silent = true;
    expect(await vpnConnectDirect(WORK, open)).toMatchObject({ status: "vpn" });
    expect(called("openvpn_connect")[0][1]).toMatchObject({ config: WORK, password: null, remember: null });
  });

  it("restarts over the socket, never through a connect or an elevated stop", async () => {
    active = [WORK];
    expect(await vpnRestart(WORK, open)).toMatchObject({ status: "vpn" });
    restartError = "reconnecting";
    expect(await vpnRestart(WORK, open)).toMatchObject({ code: "reconnecting" });
    restartError = "some prose with /a/path";
    expect(await vpnRestart(WORK, open)).toMatchObject({ code: "restart_unavailable" });
    expect(await vpnRestart(HOME, open)).toMatchObject({ code: "not_up" });
    expect(called("openvpn_connect")).toHaveLength(0);
    expect(called("openvpn_disconnect")).toHaveLength(0);
  });

  it("restarts a Windows tunnel by stopping and reconnecting it on the saved login", async () => {
    way = "direct";
    active = [WORK];
    link = null;
    expect(await vpnRestart(WORK, open)).toMatchObject({ status: "vpn" });
    await vi.waitFor(() => expect(called("openvpn_connect")).toHaveLength(1));
    expect(called("openvpn_disconnect")).toHaveLength(1);
    silent = false;
    useVpnStatusStore.setState({ byConfig: {} });
    expect(await vpnRestart(WORK, open)).toMatchObject({ code: "needs_login" });
  });
});
