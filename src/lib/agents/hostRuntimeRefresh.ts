import { otherRuntimesOn } from "./otherRuntimes";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { openMachineConnectionUnattended, useMachineConnectionsStore } from "../../stores/remote/machineConnections";
import { useRemoteStatusStore, type HostConnState } from "../../stores/remote/remoteStatus";
import { useGlobalMachinesStore } from "../../stores/remote/globalMachines";
import { useSettingsStore, whenSettingsLoaded } from "../../stores/settings";
import { useVpnStatusStore } from "../../stores/remote/vpn/vpnStatus";

/**
 * Two background duties of the runtimes on a connected machine, installed once
 * by the main window (`AppShell`):
 *
 * 1. **Refresh on a connection change.** The saved list carries each host-bound
 *    runtime's `host.state`, which a connect or disconnect of its machine moves
 *    (a project host: `stores/remote/remoteStatus`; a Machines entry: its
 *    machine connection, `stores/remote/machineConnections`). On such a change
 *    the list and `remote_runtime_hosts` are re-read (neither dials). Zustand
 *    subscriptions only, no Tauri listener.
 *
 * 2. **The unattended machine connection.** At launch, and when the Machines
 *    entries or the saved runtimes change, each entry armed for auto-connect
 *    and named by a saved runtime is opened once with `background` absent
 *    (`machine_connection_open`). The backend refuses everything not allowed
 *    (not armed, not named, HPC-tagged, Windows): every refusal and failure is
 *    "stay off" — no dialog, no toast. Back-off: one attempt per entry per app
 *    session, plus one retry when a VPN tunnel comes up or the network comes
 *    back (`online`). Behind `machines_enabled`, as the Machines sweep is, and
 *    the `other_runtimes` experiment (`otherRuntimes`).
 */

const REFRESH_DELAY_MS = 300;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

/** Re-read the saved runtimes and the machines, coalesced. */
export function scheduleHostRuntimeRefresh(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    const store = useLocalRuntimesStore.getState();
    // Nothing to move when no runtime names a machine.
    if (!store.runtimes.some((r) => r.host)) return;
    void store.refresh();
    void store.refreshHosts();
  }, REFRESH_DELAY_MS);
}

/** A comparable shape of the connection lamps: only ssh moves a runtime. */
function sshShape(byProject: Record<string, HostConnState>, byHost: Record<string, Record<string, HostConnState>>): string {
  const rows: string[] = [];
  for (const [p, s] of Object.entries(byProject)) rows.push(`${p}=${s.ssh}`);
  for (const [p, hosts] of Object.entries(byHost)) for (const [h, s] of Object.entries(hosts)) rows.push(`${p}/${h}=${s.ssh}`);
  return rows.sort().join(",");
}

// ── The unattended driver ────────────────────────────────────────────────────

/** Entries tried this session, and those that also had their one retry. */
const tried = new Set<string>();
const retried = new Set<string>();

/** The Machines entries the driver may open: armed and named by a saved runtime. */
export function unattendedCandidates(): string[] {
  const named = new Set(
    useLocalRuntimesStore
      .getState()
      .runtimes.flatMap((r) => (r.host?.source.kind === "global_machine" ? [r.host.source.id] : [])),
  );
  return useGlobalMachinesStore
    .getState()
    .machines.filter((m) => m.auto_connect && named.has(m.id))
    .map((m) => m.id);
}

function sweepOn(): boolean {
  const settings = useSettingsStore.getState().settings;
  return !!settings && (settings.machines_enabled ?? true) && otherRuntimesOn();
}

async function attempt(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const results = await Promise.all(ids.map((id) => openMachineConnectionUnattended(id)));
  if (results.some(Boolean)) {
    void useMachineConnectionsStore.getState().refresh();
    scheduleHostRuntimeRefresh();
  }
}

/** Open each candidate not tried yet this session. */
export async function sweepMachineConnections(): Promise<void> {
  if (!sweepOn()) return;
  const fresh = unattendedCandidates().filter((id) => !tried.has(id));
  for (const id of fresh) tried.add(id);
  await attempt(fresh);
}

/** The network or a VPN changed: one more attempt per tried entry that is still off. */
export async function retryMachineConnectionsOnce(): Promise<void> {
  if (!sweepOn()) return;
  const live = new Set(useMachineConnectionsStore.getState().ids);
  const again = unattendedCandidates().filter((id) => tried.has(id) && !retried.has(id) && !live.has(id));
  for (const id of again) retried.add(id);
  await attempt(again);
}

let installed = false;

/** Install both duties (idempotent). */
export function initHostRuntimes(): void {
  if (installed) return;
  installed = true;

  useRemoteStatusStore.subscribe((s, prev) => {
    if (sshShape(s.byProject, s.byHost) !== sshShape(prev.byProject, prev.byHost)) scheduleHostRuntimeRefresh();
  });
  useMachineConnectionsStore.subscribe((s, prev) => {
    if ([...s.ids].sort().join(",") !== [...prev.ids].sort().join(",")) scheduleHostRuntimeRefresh();
  });

  // The driver: entries or runtimes changed → a sweep (each entry still once).
  useGlobalMachinesStore.subscribe((s, prev) => {
    if (s.machines !== prev.machines) void sweepMachineConnections();
  });
  useLocalRuntimesStore.subscribe((s, prev) => {
    if (s.runtimes !== prev.runtimes) void sweepMachineConnections();
  });
  useVpnStatusStore.subscribe((s, prev) => {
    const rose = Object.entries(s.byConfig).some(([c, v]) => v === "connected" && prev.byConfig[c] !== "connected");
    if (rose) void retryMachineConnectionsOnce();
  });
  window.addEventListener("online", () => void retryMachineConnectionsOnce());

  void (async () => {
    await whenSettingsLoaded();
    if (!sweepOn()) return;
    const gm = useGlobalMachinesStore.getState();
    if (!gm.loaded) await gm.load();
    // The saved records (nothing dialled) name the machines to open.
    await useLocalRuntimesStore.getState().refresh();
    await sweepMachineConnections();
  })();
}

export function __resetHostRuntimesForTests(): void {
  tried.clear();
  retried.clear();
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}
