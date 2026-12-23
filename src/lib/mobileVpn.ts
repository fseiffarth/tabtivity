import { invoke } from "@tauri-apps/api/core";
import { useVpnStatusStore } from "../stores/remote/vpn/vpnStatus";
import { canConnectVpnSilently, connectVpnSilently } from "./remote/vpn/vpnConnect";
import { vpnUsernameFor } from "./remote/vpn/vpnAutoConnect";

/**
 * The desktop half of "VPN from the phone": the sidecar's `DesktopRequest::Vpn`
 * / `VpnMutate`, answered from the same store and commands as the header's VPN
 * menu, so both show one state.
 *
 * Nobody may be at the desktop, so nothing here raises a dialog: a connect that
 * needs the computer password runs in a root-console shell tab the phone opens
 * (`MobileBridgeHost`'s `connectVpnInTerminal`), a direct one only with every
 * credential saved, and a restart goes over OpenVPN's management socket. Only
 * error **codes** leave here, never an error's text.
 */

export type MobileVpnAction = "connect" | "restart";
export type VpnConnectWay = "direct" | "terminal" | "unavailable";
export type MobileVpnState = "off" | "connecting" | "connected" | "reconnecting";

export interface MobileVpnConfig {
  /** The stored file. The sidecar swaps it for an opaque id. */
  path: string;
  name: string;
  state: MobileVpnState;
  can_restart: boolean;
  ended?: string;
}

export type MobileVpnResponse =
  | { status: "vpn"; connect: VpnConnectWay; configs: MobileVpnConfig[] }
  | { status: "error"; code: string; message: string };

const MESSAGES: Record<string, string> = {
  vpn_not_found: "That VPN config is not stored",
  already_up: "A VPN tunnel is already up",
  not_up: "That VPN tunnel is not up",
  reconnecting: "That VPN tunnel is reconnecting already",
  needs_login: "The VPN login is not saved on the desktop",
  restart_unavailable: "That VPN tunnel cannot be restarted from the phone",
  connect_unavailable: "The VPN cannot be started from the phone",
};

export function vpnRefusal(code: string): { status: "error"; code: string; message: string } {
  const known = code in MESSAGES ? code : "connect_unavailable";
  return { status: "error", code: known, message: MESSAGES[known] };
}

/** Why the VPN is the phone's no longer, or undefined while it is. Asked again
 *  after the last slow read (a keychain can wait on an unlock) and before the
 *  tunnel is touched: it reroutes the whole computer. */
export type VpnClosed = () => { status: "error"; code: string; message: string } | undefined;

export async function vpnConnectWay(): Promise<VpnConnectWay> {
  const way = await invoke<string>("openvpn_unattended_way").catch(() => "unavailable");
  return way === "direct" || way === "terminal" ? way : "unavailable";
}

async function stored(): Promise<{ path: string; name: string }[]> {
  const rows = await invoke<{ path: string; name: string }[]>("openvpn_list_configs").catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

/** `DesktopRequest::Vpn`: every stored config with its tunnel's state. */
export async function vpnList(): Promise<MobileVpnResponse> {
  await useVpnStatusStore.getState().refresh();
  const [connect, rows] = await Promise.all([vpnConnectWay(), stored()]);
  const { byConfig, ended } = useVpnStatusStore.getState();
  const configs = await Promise.all(rows.map(async ({ path, name }): Promise<MobileVpnConfig> => {
    const lamp = byConfig[path];
    if (lamp !== "connected") {
      const end = ended[path]?.kind;
      return { path, name, state: lamp === "connecting" ? "connecting" : "off", can_restart: false, ...(end ? { ended: end } : {}) };
    }
    // The lamp says the daemon runs; a tunnel that re-handshakes runs too.
    const link = await invoke<boolean | null>("openvpn_link_connected", { config: path }).catch(() => null);
    return {
      path,
      name,
      state: link === false ? "reconnecting" : "connected",
      can_restart: link === true || connect === "direct",
    };
  }));
  return { status: "vpn", connect, configs };
}

/** Why a connect of `config` may not start now, or null. A tunnel owns the
 *  machine's routing, so none is started beside a live one; one still coming up
 *  may be asked again (its login may have been abandoned). */
export async function vpnConnectRefusal(config: string): Promise<string | null> {
  if (!(await stored()).some((row) => row.path === config)) return "vpn_not_found";
  await useVpnStatusStore.getState().refresh();
  const live = Object.entries(useVpnStatusStore.getState().byConfig)
    .some(([path, state]) => state === "connected" || (state === "connecting" && path !== config));
  return live ? "already_up" : null;
}

/** Bring `config` up with nothing to type. Answers at once and runs on; the
 *  phone follows it by reading the list. */
function startDirect(config: string, before: Promise<unknown>): void {
  const { setState } = useVpnStatusStore.getState();
  setState(config, "connecting");
  void before
    .then(() => connectVpnSilently(config, vpnUsernameFor(config)))
    .then(() => setState(config, "connected"), (error) => {
      setState(config, "off");
      console.warn("VPN connect from the phone failed", error);
    });
}

/** The newest terminal connect prepared per config: only that one's files and
 *  claim are on disk, so an older one that failed takes nothing back. */
const prepared = new Map<string, symbol>();

/** Prepare a `terminal` connect: its command line, and `discard` for a caller
 *  that will not run it. Preparing claims the tunnel and writes the saved login
 *  to a file, which only the script itself, or `discard`, removes again. */
export async function vpnPrepareTerminal(config: string): Promise<{ command: string; discard: () => Promise<void> }> {
  const mine = Symbol();
  const before = prepared.get(config);
  prepared.set(config, mine);
  const command = await invoke<string>("openvpn_phone_connect_command", { config, username: vpnUsernameFor(config) ?? null })
    .catch((error: unknown) => {
      // Nothing was prepared: what is on disk is still the one before's to take back.
      if (before && prepared.get(config) === mine) prepared.set(config, before);
      throw error;
    });
  const discard = async () => {
    if (prepared.get(config) !== mine) return;
    await invoke("openvpn_phone_connect_command", { config, unused: true })
      .catch((error: unknown) => console.warn("An unused VPN connect could not be taken back", error));
  };
  return { command, discard };
}

/** A `direct` connect (Windows): only with every credential saved. */
export async function vpnConnectDirect(config: string, closed: VpnClosed): Promise<MobileVpnResponse> {
  const silent = await canConnectVpnSilently(config, vpnUsernameFor(config));
  const off = closed();
  if (off) return off;
  if (!silent) return vpnRefusal("needs_login");
  startDirect(config, Promise.resolve());
  return vpnList();
}

/** Reconnect a tunnel that is up but stuck, without elevating. */
export async function vpnRestart(config: string, closed: VpnClosed): Promise<MobileVpnResponse> {
  await useVpnStatusStore.getState().refresh();
  if (useVpnStatusStore.getState().byConfig[config] !== "connected") return vpnRefusal("not_up");
  const direct = (await vpnConnectWay()) === "direct";
  const silent = !direct || (await canConnectVpnSilently(config, vpnUsernameFor(config)));
  const off = closed();
  if (off) return off;
  if (direct) {
    // Windows' service tunnels have no management socket, and stopping one
    // costs no password: down, then up on the saved login.
    if (!silent) return vpnRefusal("needs_login");
    startDirect(config, invoke("openvpn_disconnect", { config }));
    return vpnList();
  }
  try {
    await invoke("openvpn_restart", { config });
  } catch (error) {
    return vpnRefusal(typeof error === "string" && error in MESSAGES ? error : "restart_unavailable");
  }
  return vpnList();
}
