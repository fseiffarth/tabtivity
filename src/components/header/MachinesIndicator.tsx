import { MachineRuntimeConnection } from "./MachineRuntimeConnection";
import { SkeletonRows } from "../common/SkeletonRows";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { targetLabel } from "../../lib/remote/machineLabel";
import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ConnLamp } from "../common/ConnLamp";
import { Toggle } from "../common/Toggle";
import { PasswordInput } from "../common/PasswordInput";
import { UntestedTag } from "../common/UntestedTag";
import { useGlobalMachinesStore, type ImportResult } from "../../stores/remote/globalMachines";
import { useGlobalMachineMonitorStore } from "../../stores/remote/globalMachineMonitor";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useRemoteMachinesStore } from "../../stores/remote/remoteMachines";
import { machineKey, useRemoteUsageStore, type RemoteUsageReport } from "../../stores/remote/remoteUsage";
import { useHostBusyStore, busyReading, busyLabel } from "../../stores/remote/hostBusy";
import { parseSshAddress } from "../../lib/projects/scaffold";
import { TerminalSignInToggle } from "../projects/TerminalSignInToggle";
import { openConnectionInRoot, openMachineShell } from "../../lib/remote/remoteConnect";
import { loginDedupeKey, sshLogin } from "../../lib/remote/loginTarget";
import { isHpcHost, mayAutoTouch, setHpcPatch, targetOfSpec } from "../../lib/remote/hpc/hpcHost";
import { isCarefulHost } from "../../lib/remote/carefulHost";
import { sameTarget } from "../../lib/remote/machineSync";
import { hpcGuardRefusal } from "../../lib/remote/hpc/hpcGuard";
import { useT, type TranslationKey } from "../../lib/i18n";
import { headerMenuCloseDelay, useHeaderHoverMenuStore } from "../../stores/headerHoverMenu";
import { useHeaderStatusReport } from "../../stores/headerStatus";
import { PRIMARY_HOST, type ConnState } from "../../stores/remote/remoteStatus";
import type { GlobalMachine, MachineImportEntry, ProjectEntry } from "../../types";
import { ErrorNote } from "../common/ErrorNote";
import { isViewShown, useRootOverlayStore } from "../../stores/rootOverlay";
import { MachinesViewFrame } from "./MachinesView";
import { MachinesViewList, ProjectConnectButton, type MachineLampTone, type MachineTableRow } from "./MachinesTable";
import { EntryMenu, type MenuEntry } from "../cockpit/EntryMenu";
import { machineGroupOf, type MachineRow } from "../../lib/cockpit/machines";
import { MachinesGlyph } from "./HeaderGlyphs";
import { BRAND } from "../../lib/brand";
import { usePoll } from "../../lib/usePoll";
import { CloseIcon, GripIcon, MoreIcon, PencilIcon, PlusIcon, RefreshIcon, TerminalIcon } from "../common/icons/Icon";

const MENU_ID = "machines";

/** The SSH target a terminal login opens and its readiness poll dials. */
type SshTarget = { user: string | null; host: string; port: number | null };

/**
 * **What a row actually knows**, from the two maps that used to be one.
 *
 * `status` means "a session THIS app opened" and nothing else; `reachable` is the
 * last probe's answer, and a probe is not a session (see `stores/remote/globalMachines`).
 * Folding them together is what painted a merely-reachable host green — and, the
 * dangerous direction, what would now leave a machine whose session died sitting
 * on a green lamp forever, because no sweep writes `status` any more. So a row
 * reads both, and says which of the two it is looking at.
 */
type RowState =
  /** A session is open and the last probe (if any) agrees. */
  | "connected"
  /** A session is open but the host did not answer the last probe — the one case
   *  nothing else in the app will catch, and the reason this type exists. */
  | "stale"
  | "connecting"
  /** The last *connect* attempt failed (`errors[id]` says how). */
  | "error"
  /** No session, but the host answered — deliberately NOT green: "you could
   *  connect", not "you are connected". */
  | "reachable"
  | "unreachable"
  /** Never probed — a fresh machine, or one tagged HPC, which no sweep touches. */
  | "unknown";

/** The honest read of one machine. `reachable === undefined` means "nobody has
 *  asked", which is a third answer, not a quiet "no". */
export function rowStateOf(status: ConnState, reachable: boolean | undefined): RowState {
  if (status === "connecting") return "connecting";
  if (status === "connected") return reachable === false ? "stale" : "connected";
  if (status === "error") return "error";
  return reachable === true ? "reachable" : reachable === false ? "unreachable" : "unknown";
}

/** Which of `ConnLamp`'s four colours a row state paints. Three states share the
 *  grey dot — none of them is a session, which is the only thing green may mean —
 *  and the badge beside it (`STATE_BADGE`) is what tells them apart. */
const STATE_LAMP: Record<RowState, ConnState> = {
  connected: "connected",
  stale: "error",
  connecting: "connecting",
  error: "error",
  reachable: "off",
  unreachable: "off",
  unknown: "off",
};

/** The aggregate strip stays a fixed, tiny budget of dots: one per *colour*
 *  present, not one per state, so a seven-state model can't grow the header of a
 *  seventeen-machine fleet into a dashboard. The breakdown lives in the tooltip,
 *  where a count per state costs nothing. Most-relevant colour first, as before. */
const LAMP_BUCKETS: { lamp: ConnState; states: RowState[] }[] = [
  { lamp: "error", states: ["error", "stale"] },
  { lamp: "connecting", states: ["connecting"] },
  { lamp: "connected", states: ["connected"] },
  { lamp: "off", states: ["reachable", "unreachable", "unknown"] },
];

/** The states `ConnLamp`'s own tooltip already spells out — it prints
 *  "<label>: <colour>", which is only the whole truth when the colour and the
 *  state are the same word. The other four put the word in the label instead. */
const LAMP_SAYS_IT = new Set<RowState>(["connected", "connecting", "error"]);

/** One word per state, for the aggregate tooltip's "3 connected — a, b, c". */
const STATE_WORD: Record<RowState, TranslationKey> = {
  connected: "machines.state.connected",
  stale: "machines.state.stale",
  connecting: "machines.state.connecting",
  error: "machines.state.error",
  reachable: "machines.state.reachable",
  unreachable: "machines.state.unreachable",
  unknown: "machines.state.unknown",
};

/** The terse pill on the row. Only for states the lamp cannot say by itself —
 *  a green lamp already means "connected", so that row carries no pill and a
 *  long list stays scannable. */
const STATE_BADGE: Partial<Record<RowState, TranslationKey>> = {
  stale: "machines.badge.stale",
  reachable: "machines.badge.reachable",
  unreachable: "machines.badge.unreachable",
  unknown: "machines.badge.unknown",
};

/** The sentence behind each state, on the row's hover. */
const STATE_TIP: Record<RowState, TranslationKey> = {
  connected: "machines.tip.connected",
  stale: "machines.tip.stale",
  connecting: "machines.tip.connecting",
  error: "machines.tip.error",
  reachable: "machines.tip.reachable",
  unreachable: "machines.tip.unreachable",
  unknown: "machines.tip.unknown",
};

/** The view's state word (`MachinesTable`), short: the list has a column for it. */
const VIEW_STATE_WORD: Record<RowState | ConnState | "checking", TranslationKey> = {
  connected: "machinesView.state.connected",
  stale: "machinesView.state.stale",
  connecting: "machinesView.state.connecting",
  error: "machinesView.state.error",
  reachable: "machinesView.state.reachable",
  unreachable: "machinesView.state.unreachable",
  unknown: "machinesView.state.unknown",
  checking: "machinesView.state.checking",
  off: "machinesView.state.off",
};

/** The view's lamp: green only for a session, blue for "answers, no session". */
const VIEW_LAMP: Record<RowState | ConnState, MachineLampTone> = {
  connected: "connected",
  stale: "error",
  connecting: "connecting",
  error: "error",
  reachable: "up",
  unreachable: "off",
  unknown: "off",
  off: "off",
};

/** How long a probe answer is worth reusing. The sweep runs when this menu
 *  opens, and opening a menu twice in a minute is a glance, not a question —
 *  `ssh_probe` is a full authenticated login per host, so a fleet of seventeen
 *  would otherwise pay seventeen logins for each of them. */
const PROBE_MIN_INTERVAL_MS = 60_000;

/** How often the open menu re-reads a Detailed machine's CPU/GPU utilization.
 *  One `global_machine_usage_check` login per machine per tick, and only while
 *  the menu is on screen — gentler than the system monitor's 3 s remote poll. */
const UTIL_POLL_MS = 10_000;

/** How long a surface stays open before it asks any host anything. The list
 *  comes from memory and the states follow it, so nothing that talks to a
 *  machine may run ahead of the first paint — store-driven effects flush before
 *  it. It also means a pointer merely crossing the header logs in nowhere. */
const SWEEP_SETTLE_MS = 150;

/** How long the pointer rests on the header button before the dropdown opens.
 *  This list is the heaviest thing on the bar (every row, its lamps and
 *  readings), so a pointer only crossing it on the way to another icon must not
 *  mount it: with a fast sweep each crossing was a full mount and unmount, the
 *  window stalled on it, and the close came late enough to read as a hang.
 *  Focus still opens it at once. */
const HOVER_INTENT_MS = 100;

/** When each machine's utilization read last started (module level, like
 *  `probeBrakes`, so the dropdown and the overlay share it). The poll's own
 *  period is the floor: reopening the menu within `UTIL_POLL_MS` reuses the
 *  bars it already has instead of logging into every Detailed machine again.
 *  The slack keeps a tick that fires a little early from skipping a round. */
const utilLastAt = new Map<string, number>();
const UTIL_SLACK_MS = 1_000;

/** The open-sweep's two brakes, one pair for both surfaces (the dropdown and
 *  the overlay). In flight: a second open while the first sweep is still
 *  running must not stack a second round trip per host (`stores/remote/hostBusy`'s
 *  `inFlight` makes the same promise for the busy probe; the store's `probeAll`
 *  makes none). And a minimum interval, stamped per machine: reopening the list
 *  is a glance, not a new question. `probeAll` is all-or-nothing (it owns which
 *  machines it may touch), so the sweep runs only when at least one eligible
 *  machine's answer has aged out, and stamps every eligible machine when it
 *  returns. */
const probeBrakes = { inFlight: false, lastAt: new Map<string, number>() };

/** `unreachable`: the probe never reached the host. `ok` false without it is a
 *  host that answered and rejected the credential — up, not down. */
type HandCheck = { ok: boolean; at: number; error?: string; unreachable?: boolean };

/** Per-row manual checks — the only reachability a tagged HPC machine ever has,
 *  since every sweep skips it by design — and when the last sweep landed. Kept
 *  apart from `stores/remote/globalMachines` on purpose: its `reachable` is the
 *  sweep's map, and a hand probe must not be filed as one (nor may it touch
 *  `status`, which means "a session we opened"). A row prefers its hand check
 *  while it is the newer of the two, or while no sweep has answered for that
 *  machine. Shared by the dropdown and the overlay, so both surfaces and the
 *  header's lamps read the same answer.
 *  `sweeping` is the machines the sweep in flight has not heard back from, which
 *  is what lets a row with no answer yet say "checking" rather than "not checked". */
const useMachineChecksStore = create<{
  sweepAt: number;
  checked: Record<string, HandCheck>;
  sweeping: Record<string, true>;
  setSweepAt: (at: number) => void;
  setChecked: (update: (prev: Record<string, HandCheck>) => Record<string, HandCheck>) => void;
  setSweeping: (update: (prev: Record<string, true>) => Record<string, true>) => void;
}>((set) => ({
  sweepAt: 0,
  checked: {},
  sweeping: {},
  setSweepAt: (at) => set({ sweepAt: at }),
  setChecked: (update) => set((s) => ({ checked: update(s.checked) })),
  setSweeping: (update) => set((s) => ({ sweeping: update(s.sweeping) })),
}));

/**
 * Whether a row gets the inline CPU/GPU utilization bars: the machine is one the
 * user switched to **Detailed** in the system monitor (`careful_hosts` answered
 * `false` for its target — the default for every remote machine is careful) and
 * is not HPC-tagged, which outranks that answer. Careful is "read me lightly";
 * a sweep that logs in every few seconds just to draw a bar is not light.
 */
export function showsUtilization(
  settings: Parameters<typeof isCarefulHost>[0],
  m: { user?: string; host: string; port?: number },
): boolean {
  const target = targetOfSpec(m);
  return !isHpcHost(settings, target) && !isCarefulHost(settings, target);
}

/** The two bar readings from a usage report. GPU is the busiest adapter, and
 *  `null` when the host reports no GPU — omitted, never drawn as an idle zero. */
export function utilizationOf(r: RemoteUsageReport): { cpu: number; gpu: number | null } {
  const clamp = (n: number) => Math.min(100, Math.max(0, n));
  const gpu = r.gpus.length ? Math.max(...r.gpus.map((g) => g.utilPct)) : null;
  return { cpu: clamp(r.cpuPct), gpu: gpu === null ? null : clamp(gpu) };
}

/** One labelled mini meter; tone by ratio like the local-model meters. */
function UtilBar({ label, pct, title }: { label: string; pct: number; title: string }) {
  const tone = pct >= 85 ? "high" : pct >= 60 ? "medium" : "low";
  return (
    <span className="machines-util-item" title={title}>
      <span className="machines-util-label">{label}</span>
      <span className="local-model-meter machines-util-meter">
        <span className={`local-model-meter-fill ${tone}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="machines-util-value">{Math.round(pct)}%</span>
    </span>
  );
}

export { targetLabel };

/**
 * Global worker machines, in the header — the VPN indicator's pattern applied
 * to SSH hosts a project doesn't own. Authenticated once via the ordinary
 * login mechanism, with no project/path attached, then handed to a project from
 * a row's "add to a project" picker: a remote project gains a `shared_fs`
 * compute host, a local one is offered "Extend to remote" with that machine as
 * its primary — deliberately a menu, not a drag: a machine's target lives
 * outside this list, and no drag can reach it (see below). Rows DO reorder by
 * dragging their grip, but on POINTER events, which is the difference that
 * makes it work — a native HTML5 drag out of a pop-up menu is unworkable under
 * WebKitGTK (the menu closes or hangs mid-drag, and a drop that misses its
 * target never fires, stranding the row in its dimmed drag state).
 * Detaching a machine from a project never touches this list — see
 * `stores/remote/globalMachines.ts` / `commands::global_machines`.
 *
 * It shares the header's hover-menu interaction with Mobile and VPN. The list
 * shows at once, from memory, with each row's last known state; the fleet
 * snapshot is refreshed behind it (`SWEEP_SETTLE_MS` later), row by row as hosts
 * answer. An in-flight guard and per-machine minimum interval prevent repeated
 * probes, and a machine tagged HPC remains excluded
 * (`lib/remote/hpc/hpcHost`'s `mayAutoTouch`) — its row alone offers Check (◎) and login.
 *
 * **A row reads two maps, not one** (see `RowState`): `status` is a session THIS
 * app opened, `reachable` is the last probe's answer. Green means the first;
 * "up" means only the second; and a session on a host that has stopped answering
 * is drawn as *stale*, which is the one state nothing else in the app can catch,
 * since no sweep writes `status` any more.
 *
 * **Two surfaces, one list.** A hover shows the dropdown; a click on the button
 * (or the dropdown's ⤢ door) opens the Machines view of the console window
 * (`MachinesView`, framed by `header/MachinesView`). Both are this component
 * (`surface`), so every rule above holds in both. The view draws its machines as
 * one list (`header/MachinesTable`): the project hosts merged in, sorted by state
 * then name, each global machine's row carrying the same state, actions
 * (`machineInfo`), ⋯ menu and forms (`renderRowForm`) as its dropdown row.
 * Reordering (the grip) is the dropdown's only: the view is sorted.
 */
export function MachinesIndicator() {
  return <MachinesSurface surface="menu" />;
}

/** The Machines view of the console window (`layout/RootOverlay`). Mounted only
 *  while the view is shown, so none of its probes or polls run otherwise. */
export function MachinesView() {
  return <MachinesSurface surface="view" />;
}

function MachinesSurface({ surface }: { surface: "menu" | "view" }) {
  const t = useT();
  const isView = surface === "view";
  // On by default (Settings' "Remote features"); switched off, this fleet-wide
  // SSH list leaves the header.
  const enabled = useSettingsStore((s) => s.settings?.machines_enabled ?? true);
  const headless = useSettingsStore((s) => s.settings?.connections_headless ?? true);
  // The whole settings object (not one flag) because the HPC tag is a map keyed
  // by SSH target: the row reads its own machine's entry, and writing one has to
  // merge into the rest rather than replace them.
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const machines = useGlobalMachinesStore((s) => s.machines);
  const machinesLoaded = useGlobalMachinesStore((s) => s.loaded);
  const status = useGlobalMachinesStore((s) => s.status);
  // The other half of a row's truth: the last probe answer, kept apart from
  // `status` on purpose (see `RowState`). Absent = never probed.
  const reachable = useGlobalMachinesStore((s) => s.reachable);
  const errors = useGlobalMachinesStore((s) => s.errors);
  const load = useGlobalMachinesStore((s) => s.load);
  const probeAll = useGlobalMachinesStore((s) => s.probeAll);
  const connect = useGlobalMachinesStore((s) => s.connect);
  const disconnect = useGlobalMachinesStore((s) => s.disconnect);
  const retryAll = useGlobalMachinesStore((s) => s.retryAll);
  // Busy readings are keyed by SSH target, so this one subscription lights both
  // the aggregate strip and every row.
  const readings = useHostBusyStore((s) => s.readings);
  const disconnectAll = useGlobalMachinesStore((s) => s.disconnectAll);
  const remove = useGlobalMachinesStore((s) => s.remove);
  // Persist-without-authenticating: the terminal sign-in has already logged in,
  // so `add`'s `ssh_connect` would be a second login (and a password prompt this
  // mode exists to avoid).
  const register = useGlobalMachinesStore((s) => s.register);
  const add = useGlobalMachinesStore((s) => s.add);
  const update = useGlobalMachinesStore((s) => s.update);
  // The terminal-login edit path adopts a session the user opened in the root
  // terminal, so it persists the identity with `connect: false` and lights the
  // lamp itself — `setStatus` is what `lib/remote/machineSync`'s subscription propagates.
  const setStatus = useGlobalMachinesStore((s) => s.setStatus);
  const setAutoConnect = useGlobalMachinesStore((s) => s.setAutoConnect);
  const reorder = useGlobalMachinesStore((s) => s.reorder);
  const exportMachines = useGlobalMachinesStore((s) => s.exportMachines);
  const importMachines = useGlobalMachinesStore((s) => s.importMachines);
  const openMonitor = useGlobalMachineMonitorStore((s) => s.open);
  // The projects a machine can be added to: the ACTIVE ones only — exactly the
  // set `ProjectSwitcher` renders as pills (`status !== "inactive"`), which is
  // both what the old drag gesture could reach and what the handoff needs, since
  // `requestExtend` is picked up by the target's mounted `ProjectPill`.
  const projects = useProjectsStore((s) => s.projects).filter((p) => p.status !== "inactive");
  const openUsage = useRemoteUsageStore((s) => s.open);
  const usageReports = useRemoteUsageStore((s) => s.reports);
  const openRemoteMachines = useRemoteMachinesStore((s) => s.open);
  const requestExtend = useRemoteMachinesStore((s) => s.requestExtend);

  /** Hand this machine to a project: a remote project gets it as a (shared-fs)
   *  compute host via the Remote machines window; a local-only one gets it as
   *  its primary host via the extend-to-remote flow. The same two branches the
   *  pill's drop target used to pick between. */
  const attachToProject = (p: ProjectEntry, m: { id: string; host: string; user?: string; port?: number; label?: string }) => {
    const machine = { id: m.id, host: m.host, user: m.user, port: m.port, label: m.label };
    if (p.remote) openRemoteMachines(p.id, machine);
    else requestExtend(p.id, machine);
  };
  /** Already this project's primary or one of its workers — by SSH target, the
   *  same rule as the Remote machines window's own list (a project host is a
   *  copy by value, never linked by id). */
  const alreadyInProject = (p: ProjectEntry, m: { host: string; user?: string; port?: number }) =>
    (p.remote ? sameTarget(p.remote, m) : false) ||
    (p.compute_hosts ?? []).some((h) => sameTarget(h, m));

  // The shared menu store makes the status controls mutually exclusive.
  // The view is open for as long as it is mounted (the window mounts only the
  // shown view), so every "while open" effect below simply runs in it.
  const menuOpen = useHeaderHoverMenuStore((s) => s.openId === MENU_ID);
  const open = isView || menuOpen;
  const openMenu = useHeaderHoverMenuStore((s) => s.open);
  const closeMenu = useHeaderHoverMenuStore((s) => s.close);
  /** Before a hand-off to a window of its own (the usage report, a project's
   *  machine picker, the extend dialog): the hover dropdown is put away, the
   *  view is not. It is a window the user opened, and each of those dialogs
   *  lands on top of it (portaled, or mounted after the window at the shell), so
   *  closing it left the user nowhere to come back to once the dialog was done. */
  const dismiss = () => {
    if (!isView) closeMenu(MENU_ID);
  };
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const openTimer = useRef<number | undefined>(undefined);
  // While an import/export panel is up — or a native file dialog is open, which
  // takes the focus and the pointer away from the menu — it must NOT close under
  // the user mid-flow. A ref (read synchronously by the dismiss handlers) rather
  // than state, so the guard is live the instant a dialog opens, before any
  // re-render.
  const keepOpenRef = useRef(false);
  // The open-sweep's two brakes are module-level (`probeBrakes`), shared by the
  // dropdown and the overlay: opening one right after the other is still one
  // login per host.
  // When the last sweep landed and the per-row hand checks live in
  // `useMachineChecksStore`, shared for the same reason — a Check pressed in
  // the overlay has to reach the header's lamps too.
  const sweepAt = useMachineChecksStore((s) => s.sweepAt);
  const setSweepAt = useMachineChecksStore((s) => s.setSweepAt);
  const checked = useMachineChecksStore((s) => s.checked);
  const setChecked = useMachineChecksStore((s) => s.setChecked);
  const sweeping = useMachineChecksStore((s) => s.sweeping);
  const setSweeping = useMachineChecksStore((s) => s.setSweeping);
  // Whether this surface has been up for `SWEEP_SETTLE_MS`: everything that talks
  // to a machine hangs off this rather than off `open`.
  const [settled, setSettled] = useState(false);
  const [checking, setChecking] = useState<Set<string>>(new Set());
  // Failures of the two calls this component makes itself (the hand Check, the
  // explicit HPC login) — the store's `errors` map is written by the store's own
  // actions, and a row shows both.
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  // Per-row DOM nodes (keyed by machine id) + their last-measured positions,
  // for the FLIP slide animation when the list reorders.
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const prevRects = useRef<Map<string, { left: number; top: number }>>(new Map());
  // Which row's "Add to a project" picker is open, if any. This is the ONLY way
  // a global machine reaches a project — the drag-onto-a-pill gesture it
  // replaced could not be made to work (see the component doc), and a picker
  // says which of the two ways the machine would join, which a drop could only
  // imply.
  const [attachId, setAttachId] = useState<string | null>(null);
  // The view toolbar's ⋯ (import, export, the all-machine actions).
  const [toolsMenu, setToolsMenu] = useState<{ x: number; y: number } | null>(null);

  // Reorder-by-drag, on POINTER events — not HTML5 DnD, which is what broke the
  // first attempt (a native drag out of a hover-menu hangs under WebKitGTK, and
  // a drop outside a target never fires, stranding the row mid-drag). Same
  // choice `tabs/TabBar` and `embed/YamlTree` already made. The gesture starts
  // on the row's grip only, so the row's buttons stay clickable; the grip takes
  // a pointer capture, so `pointerup`/`pointercancel` are guaranteed to arrive
  // there and end the drag — there is no state a missed event can strand.
  //
  // `to` is the slot the dragged row would land in, as an index into the list
  // WITHOUT it. The other rows part to open that slot — but they part by
  // `transform` only, which changes no layout, so the rects measured at
  // pointerdown stay true for the whole gesture. Re-measuring a moved row
  // against the cursor that moved it is the feedback loop this avoids.
  //
  // In the overlay the rows are a wrapping grid of tiles, so the same gesture
  // runs on both axes: the tile follows the pointer by `(dx, dy)`, `to` is the
  // slot whose centre is nearest the pointer, and every tile between the old
  // and new slot steps into its neighbour's rect (`partShift`). Slots are fixed
  // rects measured once, so — as in the column — no feedback loop.
  const [reorderDrag, setReorderDrag] = useState<
    { id: string; dx: number; dy: number; to: number } | null
  >(null);
  const dragRects = useRef<
    { id: string; left: number; top: number; width: number; height: number }[]
  >([]);
  const dragStartY = useRef(0);
  const reorderDragRef = useRef(false);

  const reveal = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    openMenu(MENU_ID);
  }, [openMenu]);
  /** The pointer's way in (`HOVER_INTENT_MS`). Back in while the list is still
   *  up (inside the close grace) it simply stays up. */
  const revealOnRest = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    window.clearTimeout(openTimer.current);
    if (useHeaderHoverMenuStore.getState().openId === MENU_ID) return;
    openTimer.current = window.setTimeout(() => openMenu(MENU_ID), HOVER_INTENT_MS);
  }, [openMenu]);
  const scheduleClose = useCallback((e?: { clientY: number }) => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    if (keepOpenRef.current || reorderDragRef.current) return;
    closeTimer.current = window.setTimeout(() => closeMenu(MENU_ID), headerMenuCloseDelay(e));
  }, [closeMenu]);

  useEffect(
    () => () => {
      window.clearTimeout(closeTimer.current);
      window.clearTimeout(openTimer.current);
    },
    [],
  );

  /** Where the dragged row would land, from the pointer's Y: the number of OTHER
   *  rows whose midpoint the cursor has passed — i.e. an index into the list
   *  without the dragged row, which is exactly what `commitMove` splices at. */
  const dropSlot = (id: string, clientY: number) => {
    const rest = dragRects.current.filter((r) => r.id !== id);
    return rest.filter((r) => clientY > r.top + r.height / 2).length;
  };

  const [removeArm, setRemoveArm] = useState<string | null>(null);
  const [disconnectArm, setDisconnectArm] = useState<string | null>(null);
  // Fleet-wide actions (retry all / disconnect all). `disconnectAllArm` gates the
  // destructive one behind a confirm, exactly as the per-row `disconnectArm` does.
  const [retryAllBusy, setRetryAllBusy] = useState(false);
  const [disconnectAllArm, setDisconnectAllArm] = useState(false);
  const [retryId, setRetryId] = useState<string | null>(null);
  // Prefilled from the machine's stored username in `startRetry` — a retry is a
  // re-authenticate of the SAME target, so the login it should default to is the
  // one already on file, not a blank field the user has to remember to refill.
  // Editing it here and reconnecting persists the correction (`submitEdit`'s
  // `update` path), since a login that was wrong is wrong for next time too.
  const [retryUser, setRetryUser] = useState("");
  const [retryPassword, setRetryPassword] = useState("");
  // Only for a `global_machine_update` validation failure (e.g. the edited
  // username collides with another row's target) — an auth failure instead
  // lands in the store's `errors` map and is shown from there, alongside the
  // aggregate lamp state.
  const [retryError, setRetryError] = useState("");
  // "Log in in terminal" from the retry form (see `startTerminalRetry`): a login
  // is open in the root terminal and the row waits to reconnect through it.
  const [retryViaTerminal, setRetryViaTerminal] = useState(false);
  const [retryWaiting, setRetryWaiting] = useState(false);
  const retryPoll = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRun = useRef(0);
  // Rows render compact by default (lamp + label + actions only) — target
  // address, usage meters and the auto-connect toggle are behind a per-row
  // expand so a long machine list stays scannable.
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const [adding, setAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [label, setLabel] = useState("");
  const [savePassword, setSavePassword] = useState(false);
  // Arm the new machine for the launch / VPN-up sweep straight from the add form,
  // so a machine you connect once can silently reconnect on relaunch without
  // opening its row to flip the per-row toggle. Off by default: arming is opt-in
  // (matches a fresh machine's `auto_connect`), and safe either way — the sweep
  // probes first, so an armed host that can't connect silently just stays dark.
  const [addAuto, setAddAuto] = useState(false);
  // "This is a cluster login node", ticked on the login form. Written to
  // `settings.hpc_hosts` the moment the machine exists (both add paths), so the
  // very first connect already has every background behaviour gated off.
  const [addHpc, setAddHpc] = useState(false);
  const [addError, setAddError] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  // ── "Sign in in a terminal" (see `TerminalSignInToggle`) ─────────────────────
  // Same escape hatch as the connect dialogs', for the same reason: this form has
  // one password field, so a host that asks anything else — a challenge code, a
  // one-time code, an expired-password change — cannot be added from it at all.
  // Default **on** in non-headless mode, where a password field was never supposed
  // to be. Unlike the dialogs, the login goes to the **root terminal** rather than
  // an embedded one: this is a header menu, dismissed by a click anywhere else or
  // by Escape, which is no place to keep a live PTY — and it is exactly what the
  // VPN indicator beside it already does in that mode.
  const [addViaTerminal, setAddViaTerminal] = useState(!headless);
  // A login is open in the root terminal and we are waiting to be able to
  // authenticate the host (see `pollAddLogin` — this cannot observe the master
  // itself, and no longer claims to).
  const [addWaiting, setAddWaiting] = useState(false);
  const addPoll = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Live mirrors of the two fields the poll writes onto the machine (see
  // `finishTerminalAdd`), which outlives the render that scheduled it.
  const labelRef = useRef(label);
  const addAutoRef = useRef(addAuto);
  const addHpcRef = useRef(addHpc);
  useEffect(() => {
    labelRef.current = label;
    addAutoRef.current = addAuto;
    addHpcRef.current = addHpc;
  }, [label, addAuto, addHpc]);

  // Per-row inline edit of an existing machine's connection identity. `editId`
  // is the row being edited; the fields are prefilled from it in `startEdit`.
  // The password field is blank ("keep the saved credential") unless the user
  // wants to change it — see `submitEdit`.
  const [editId, setEditId] = useState<string | null>(null);
  const [editAddress, setEditAddress] = useState("");
  const [editUser, setEditUser] = useState("");
  const [editPassword, setEditPassword] = useState("");
  const [editLabel, setEditLabel] = useState("");
  const [editSave, setEditSave] = useState(false);
  const [editError, setEditError] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  // ── "Sign in in a terminal" on the EDIT form ─────────────────────────────────
  // The add form's escape hatch, applied to an existing machine's re-authenticate:
  // one password field cannot answer a challenge/OTP/expired-password prompt, so a
  // host that starts asking for one can no longer be reconnected from the plain
  // form. Default **on** in non-headless mode, exactly as the add form's is. The
  // login rides the root terminal (this is a header menu, no place for a live PTY),
  // and on success the edited identity is persisted with `connect: false` — the
  // terminal already opened the session, so a second `ssh_connect` would be a
  // pointless (and possibly prompting) re-login.
  const [editViaTerminal, setEditViaTerminal] = useState(!headless);
  // A login is open in the root terminal for the edited target and we are polling
  // to adopt it (mirror of `addWaiting`; see `pollEditLogin`).
  const [editWaiting, setEditWaiting] = useState(false);
  const editPoll = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Live mirror of the label, which the poll writes onto the machine and which
  // outlives the render that scheduled it (the `labelRef` reason on the add path).
  const editLabelRef = useRef(editLabel);
  useEffect(() => {
    editLabelRef.current = editLabel;
  }, [editLabel]);

  // Import / export sub-flows. `ioMode` picks which panel replaces the normal
  // machine list + add-form; both are one-off modal flows within the menu.
  const [ioMode, setIoMode] = useState<"idle" | "export" | "import">("idle");
  // Export: which machines (by id) go into the file — all ticked by default.
  const [exportSel, setExportSel] = useState<Set<string>>(new Set());
  const [ioBusy, setIoBusy] = useState(false);
  const [ioError, setIoError] = useState("");
  // Import: the entries read from the picked file, plus the ONE shared
  // credential the whole batch connects with (a file carries no username/
  // password by design). `importResult` holds the per-host outcome once the run
  // finishes, so the panel switches from form to summary.
  const [importEntries, setImportEntries] = useState<MachineImportEntry[]>([]);
  const [importUser, setImportUser] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const [importSave, setImportSave] = useState(false);
  // Arm every imported machine for the launch / VPN-up sweep. Default ON: an
  // imported fleet is one the user wants available, and arming can't misfire —
  // `autoConnect` probes before it connects, so a row that can't come up
  // silently stays dark rather than prompting. Untick to import them inert.
  const [importAuto, setImportAuto] = useState(true);
  const [importResult, setImportResult] = useState<ImportResult[] | null>(null);

  const closeIo = () => {
    keepOpenRef.current = false;
    setIoMode("idle");
    setIoBusy(false);
    setIoError("");
    // Same-value writes bail out; a fresh `[]` would not, and this runs on
    // every close of the hover menu.
    setImportEntries((prev) => (prev.length ? [] : prev));
    setImportUser("");
    setImportPassword("");
    setImportSave(false);
    setImportResult(null);
  };

  /** May Tabtivity touch this machine with nobody asking? The same authority the
   *  store's sweeps consult, so the row's stated reason for "not checked" and
   *  the sweep's decision to skip it can never disagree. */
  const autoTouchable = (m: GlobalMachine) => mayAutoTouch(settings, targetOfSpec(m));

  /** Whether a row's hand Check still stands: it is newer than the last sweep,
   *  or the sweeps have said nothing about this machine. `sweepAt` is one stamp
   *  for the whole fleet and a sweep skips a tagged cluster by design, so without
   *  the second half any sweep would wipe the only answer such a row ever has. */
  const checkStands = (id: string): boolean => {
    const local = checked[id];
    return !!local && (local.at >= sweepAt || reachable[id] === undefined);
  };

  /** The reachability a row should believe: a hand Check while it stands,
   *  otherwise the sweep's answer — and `undefined` (nobody asked) stays
   *  `undefined` rather than collapsing into "no". */
  const reachOf = (id: string): boolean | undefined => {
    if (!checkStands(id)) return reachable[id];
    const c = checked[id];
    if (c?.ok) return true;
    if (c?.unreachable) return false;
    // Answered but not authenticated: the host is up, so an older sweep's
    // `false` no longer holds (it painted a connected row `stale`).
    return reachable[id] === false ? undefined : reachable[id];
  };
  const stateOf = (m: GlobalMachine): RowState =>
    rowStateOf(status[m.id] ?? "off", reachOf(m.id));

  /** **Check** — one probe, because the user asked for one. `background: false`
   *  is what makes it legal on a machine tagged HPC, and that is the whole point:
   *  no sweep will ever touch such a row, so this button is its only reachability.
   *  The answer stays local (see `checked`) — the store's `reachable` is the
   *  sweep's map, and `status` means a session, which a probe is not. */
  const runCheck = async (m: GlobalMachine) => {
    setChecking((prev) => new Set(prev).add(m.id));
    const r = await invoke<{ ok: boolean; unreachable: boolean; error: string }>("ssh_probe", {
      user: m.user,
      host: m.host,
      port: m.port,
      background: false,
    })
      .then((res) => ({ ok: res.ok, unreachable: res.unreachable, error: res.error || undefined }))
      // A guard refusal is not an error to print — it means the call was read as
      // background after all, and the row's honest answer is still "not checked".
      .catch((e) => ({ ok: false, error: hpcGuardRefusal(e) ? undefined : String(e) }));
    setChecked((prev) => ({ ...prev, [m.id]: { ...r, at: Date.now() } }));
    setChecking((prev) => {
      const next = new Set(prev);
      next.delete(m.id);
      return next;
    });
  };

  /** The **explicit** login for a tagged cluster. It exists only because the
   *  store's `connect` is a background-defaulted call: the backend refuses one
   *  against a tagged host, which is right for every sweep and wrong for the one
   *  button that IS the gesture. So this row's connect says so (`background:
   *  false`) and writes the same lamp the store would — `setStatus` is what
   *  `lib/remote/machineSync`'s subscription propagates, so a project holding this host
   *  still follows. Untagged machines keep the store's path untouched. */
  const explicitConnect = async (m: GlobalMachine) => {
    setLocalErrors((prev) => {
      const next = { ...prev };
      delete next[m.id];
      return next;
    });
    // The store owns the connect itself — including the host-key confirm, the
    // `remember: null` rule and the lamp writes `lib/remote/machineSync`'s subscription
    // propagates. It defaults to the *gesture* spelling, which is what makes this
    // path work on a tagged host at all; only the launch sweep says `background`.
    await connect(m.id);
    // A connect that authenticated is also the freshest possible reachability
    // answer, so it stands in for a probe — a row the user just logged into must
    // not still read "not checked".
    if (useGlobalMachinesStore.getState().status[m.id] === "connected") {
      setChecked((prev) => ({ ...prev, [m.id]: { ok: true, at: Date.now() } }));
    }
  };

  useEffect(() => {
    if (!enabled) return;
    void load();
  }, [load, enabled]);

  useEffect(() => {
    if (!open) {
      // A genuinely-closed menu (keepOpenRef already gates a mid-flow close)
      // drops any half-finished import/export so it can't reappear on reopen.
      closeIo();
      return;
    }
    setRemoveArm(null);
    setDisconnectArm(null);
    setDisconnectAllArm(false);
    setEditId(null);
    setAttachId(null);
    const settle = window.setTimeout(() => setSettled(true), SWEEP_SETTLE_MS);
    return () => {
      window.clearTimeout(settle);
      setSettled(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!settled) return;
    // Per host: reachability first, then the busy reading if we hold a SESSION
    // there — a probe answer is not a session, and asking a host we never logged
    // into what it is running costs a second doomed login. Each host goes on as
    // soon as its own probe lands, so a dead machine delays nobody else's. On-open
    // only: the busy reading is never polled (see `stores/remote/hostBusy`).
    //
    // Both brakes are on before any of it. Nothing sweeps while a sweep is in
    // flight, and nothing sweeps at all unless some eligible machine's answer has
    // aged past `PROBE_MIN_INTERVAL_MS` — opening this menu three times in a
    // minute is one login per host, not three. The sweep itself stays a
    // *background* call (no `background: false` anywhere below): the backend
    // refuses it on a tagged host, which is the redundancy that survives a
    // frontend guard someone forgets.
    if (probeBrakes.inFlight) return;
    const eligible = machines.filter(autoTouchable);
    const now = Date.now();
    const due = eligible.filter(
      (m) => now - (probeBrakes.lastAt.get(m.id) ?? 0) >= PROBE_MIN_INTERVAL_MS,
    );
    if (due.length === 0) return;
    probeBrakes.inFlight = true;
    // The sweep is stamped with when it STARTED: a hand Check pressed while it
    // ran is newer than its answers and must stand over them.
    const startedAt = now;
    setSweeping(() => Object.fromEntries(eligible.map((m) => [m.id, true as const])));
    void probeAll((id) => {
      setSweeping((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      const gm = useGlobalMachinesStore.getState();
      const m = gm.machines.find((mm) => mm.id === id);
      // Not on a host the probe just found off the network: that would be a
      // second doomed login, waiting out the same timeout again.
      if (m && gm.status[id] === "connected" && gm.reachable[id] !== false)
        void useHostBusyStore.getState().probeGlobal(m);
    })
      .then(() => {
        const at = Date.now();
        for (const m of eligible) probeBrakes.lastAt.set(m.id, at);
        setSweepAt(startedAt);
      })
      // A rejected sweep must still release the in-flight brake, or the menu
      // would never probe again for the rest of the session.
      .catch(() => {})
      .finally(() => {
        probeBrakes.inFlight = false;
        setSweeping(() => ({}));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, probeAll]);

  // Inline utilization bars: while the menu is open, read every connected
  // Detailed machine's CPU/GPU once now and every `UTIL_POLL_MS` after. A
  // *background* read (the backend refuses it on a tagged host), never stacked
  // (`recheck` skips a key already in flight), and it stops with the menu and
  // while the window is blurred (`usePoll`).
  const sweepUtilization = useCallback(() => {
    const gm = useGlobalMachinesStore.getState();
    const s = useSettingsStore.getState().settings;
    const recheck = useRemoteUsageStore.getState().recheck;
    const now = Date.now();
    for (const m of gm.machines) {
      if ((gm.status[m.id] ?? "off") !== "connected") continue;
      // A stale session (the sweep found the host off the network) would cost
      // a login timeout every poll for a reading that cannot come back.
      if (gm.reachable[m.id] === false) continue;
      if (!showsUtilization(s, m) || !mayAutoTouch(s, targetOfSpec(m))) continue;
      if (now - (utilLastAt.get(m.id) ?? 0) < UTIL_POLL_MS - UTIL_SLACK_MS) continue;
      utilLastAt.set(m.id, now);
      void recheck(
        { kind: "machine", key: machineKey(m.id), label: m.label || m.host, user: m.user, host: m.host, port: m.port },
        { background: true },
      );
    }
  }, []);
  usePoll(sweepUtilization, UTIL_POLL_MS, { enabled: settled });

  const orderKey = machines.map((m) => m.id).join("|");

  /** Commit a reorder: pull `id` out of the list and splice it back in at `to`
   *  (an index into the list WITHOUT it). The FLIP pass below animates the
   *  result, so both the drop and the keyboard nudge read as movement. */
  const commitMove = (id: string, to: number) => {
    const ids = machines.map((m) => m.id);
    const from = ids.indexOf(id);
    if (from < 0 || to < 0 || to > ids.length - 1) return;
    if (to === from) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    void reorder(ids);
  };

  // Keyboard equivalent of the drag, on the focused grip: a reorder must not be
  // pointer-only.
  const nudgeMachine = (id: string, delta: number) =>
    commitMove(id, machines.findIndex((m) => m.id === id) + delta);

  const startReorderDrag = (id: string, e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartY.current = e.clientY;
    // Measure every row ONCE, up front: the DOM order is frozen for the duration
    // of the drag precisely so these stay true.
    dragRects.current = machines.map((mm) => {
      const rect = rowRefs.current.get(mm.id)?.getBoundingClientRect();
      return {
        id: mm.id,
        left: rect?.left ?? 0,
        top: rect?.top ?? 0,
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
      };
    });
    reorderDragRef.current = true;
    setReorderDrag({ id, dx: 0, dy: 0, to: dropSlot(id, e.clientY) });
  };

  const moveReorderDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (!reorderDrag) return;
    const dx = 0;
    const dy = e.clientY - dragStartY.current;
    const to = dropSlot(reorderDrag.id, e.clientY);
    if (dx !== reorderDrag.dx || dy !== reorderDrag.dy || to !== reorderDrag.to) {
      setReorderDrag({ ...reorderDrag, dx, dy, to });
    }
  };

  const endReorderDrag = (e: React.PointerEvent<HTMLElement>, commit: boolean) => {
    if (!reorderDrag) return;
    const { id } = reorderDrag;
    reorderDragRef.current = false;
    setReorderDrag(null);
    if (commit) commitMove(id, dropSlot(id, e.clientY));
  };

  /** Where a row that is NOT being dragged steps to while a drag is in flight:
   *  the column shifts by the dragged row's height. */
  const partShift = (idx: number): { x: number; y: number } => {
    if (!reorderDrag) return { x: 0, y: 0 };
    const from = machines.findIndex((mm) => mm.id === reorderDrag.id);
    if (idx === from) return { x: 0, y: 0 };
    const dest =
      idx > from && idx <= reorderDrag.to
        ? idx - 1
        : idx < from && idx >= reorderDrag.to
          ? idx + 1
          : idx;
    if (dest === idx) return { x: 0, y: 0 };
    const dragH = dragRects.current[from]?.height ?? 0;
    return { x: 0, y: dest < idx ? -dragH : dragH };
  };

  // FLIP: after the reordered rows paint, translate each card from where it was
  // to where it now is (0ms), then release the transform on the next frame so it
  // slides into place. WebKitGTK animates `transform` cheaply, and comparing
  // offsets tolerates the rows' variable height (an expanded row is taller).
  // Both axes, because the overlay's tiles wrap: a tile can move sideways.
  useLayoutEffect(() => {
    const next = new Map<string, { left: number; top: number }>();
    rowRefs.current.forEach((el, id) => {
      const { left, top } = el.getBoundingClientRect();
      next.set(id, { left, top });
      const prev = prevRects.current.get(id);
      if (prev !== undefined) {
        const dx = prev.left - left;
        const dy = prev.top - top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          el.style.transition = "none";
          el.style.transform = `translate(${dx}px, ${dy}px)`;
          // Force a reflow so the pre-slide transform is committed before release.
          void el.offsetHeight;
          requestAnimationFrame(() => {
            el.style.transition = "transform 160ms ease";
            el.style.transform = "";
          });
        }
      }
    });
    prevRects.current = next;
  }, [orderKey]);

  // Escape and an outside click close a keyboard-opened menu immediately.
  // `keepOpenRef` still wins for native dialogs, and a reorder drag cannot
  // unmount rows underneath its pointer capture.
  // The dropdown's only: the view is the window's, with its own Escape and
  // backdrop (`layout/RootOverlay`), and a press anywhere in it is not "outside".
  useEffect(() => {
    if (isView || !menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (keepOpenRef.current || reorderDragRef.current) return;
      const el = anchorRef.current;
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      closeMenu(MENU_ID);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || keepOpenRef.current) return;
      closeMenu(MENU_ID);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [isView, menuOpen, closeMenu]);

  // Group the machines by COLOUR so each lamp is drawn once, with a count —
  // exactly like a project pill's `RemoteConnMenu` aggregates its hosts. No
  // machines at all still shows one grey "off" lamp so the indicator is never
  // blank.
  //
  // The grouping is by lamp bucket rather than by row state (`LAMP_BUCKETS`):
  // seven states would be seven dots in a header that has room for four, and
  // three of them are the same "no session here" grey anyway. The breakdown —
  // "3 up, 2 no answer, 1 not checked" — rides the tooltip, which costs no width.
  //
  // Busy is folded into the EXISTING green lamp — it never adds one. Splitting
  // "connected" into working/idle would grow the strip exactly when the fleet is
  // most active. So the one green lamp pulses when ANY connected machine is
  // working, and its tooltip carries the count and the names. The per-machine
  // answer belongs one level down, on the rows, where each lamp is its own host.
  const lampGroups = (() => {
    const byState = new Map<RowState, GlobalMachine[]>();
    for (const m of machines) {
      const st = stateOf(m);
      const list = byState.get(st);
      if (list) list.push(m);
      else byState.set(st, [m]);
    }
    const grouped = LAMP_BUCKETS.map((bucket) => {
      const parts = bucket.states
        .map((st) => ({ st, machines: byState.get(st) ?? [] }))
        .filter((p) => p.machines.length > 0);
      const all = parts.flatMap((p) => p.machines);
      // Only a machine we hold a session on can be "working": a reading taken
      // before it dropped says nothing about it now.
      const working =
        bucket.lamp === "connected"
          ? all.filter((m) => busyReading({ readings }, m) !== null)
          : [];
      return { lamp: bucket.lamp, parts, machines: all, working };
    }).filter((g) => g.machines.length > 0);
    return grouped.length > 0
      ? grouped
      : [
          {
            lamp: "off" as ConnState,
            parts: [] as { st: RowState; machines: GlobalMachine[] }[],
            machines: [] as GlobalMachine[],
            working: [] as GlobalMachine[],
          },
        ];
  })();

  // A machine in the error bucket is the fleet's only non-nominal reading worth
  // pulling out of a collapsed header. "Connecting" deliberately is not: the whole
  // fleet is amber for the first seconds after launch and after every reconnect,
  // which would make the bar reflow on its own every time Tabtivity starts.
  // The header's instance reports; the overlay's is a second reader of the
  // same fleet and must not clear the key when it unmounts.
  useHeaderStatusReport(
    isView ? null : "machines",
    !enabled
      ? null
      : {
          tone: lampGroups.some((g) => g.lamp === "error")
            ? "alert"
            : lampGroups.some((g) => g.lamp === "connected")
              ? "ok"
              : "off",
          label: `${t("machines.label")}: ${lampGroups
            .map((g) => `${g.machines.length} ${g.lamp}`)
            .join(", ")}`,
        },
  );

  const startRetry = (id: string) => {
    const m = machines.find((mm) => mm.id === id);
    setRetryId(id);
    setRetryUser(m?.user ?? "");
    setRetryPassword("");
    setRetryError("");
    // Drop a terminal login another row's retry was still waiting on.
    retryRun.current++;
    if (retryPoll.current) clearTimeout(retryPoll.current);
    retryPoll.current = null;
    setRetryViaTerminal(false);
    setRetryWaiting(false);
  };
  const submitRetry = async (id: string) => {
    const m = machines.find((mm) => mm.id === id);
    const user = retryUser.trim() || undefined;
    setRetryError("");
    try {
      // A username edited here is a correction to the stored login, not a
      // one-shot override — route through `update` (which also reconnects) so
      // it sticks for next time; leave the plain `connect` path alone when it
      // is unchanged, to avoid an extra `global_machine_update` round trip on
      // the common case.
      if (m && user !== (m.user ?? undefined)) {
        await update(id, { user, host: m.host, port: m.port, label: m.label }, {
          password: retryPassword || undefined,
          connect: true,
        });
      } else {
        await connect(id, retryPassword || undefined);
      }
      setRetryId(null);
      setRetryPassword("");
    } catch (e) {
      setRetryError(String(e));
    }
  };

  const connectedCount = machines.filter((m) => (status[m.id] ?? "off") === "connected").length;
  const runRetryAll = async () => {
    setRetryAllBusy(true);
    try {
      await retryAll();
    } finally {
      setRetryAllBusy(false);
    }
  };

  // ── Terminal sign-in: log in in the root terminal, then adopt that session ───
  // Tabtivity sees no password here: the user logs in in the root terminal, and the
  // machine is then `register`ed — the store action that deliberately does *not*
  // re-authenticate, precisely because the caller already did.
  //
  // What the poll below can and cannot tell you. It was written as "the login's
  // ControlMaster is the only signal, so a credential-less `ssh_connect` can only
  // succeed by riding it" — which is false: `ssh_connect` falls back to key/agent
  // auth and to the saved keychain credential, so on a host with either it
  // succeeds on the FIRST poll, the terminal login unfinished and irrelevant. The
  // 3s×40 cadence that premise justified was therefore, on a host that never
  // answers, forty authentication attempts against an unattended machine. There
  // is no frontend command for `ssh -O check` against the shared `cm-%C` socket
  // (the backend has one internally — `services::ssh_exec` — but exposes none),
  // so the master cannot be observed directly from here. Until it can, this is
  // honestly a **readiness** poll — "can Tabtivity authenticate this host yet" —
  // backed off and capped hard (below) so a wrong answer is cheap. Adopting a
  // session Tabtivity could have opened by itself is harmless; the terminal path
  // still exists for the host where it is the only way in.
  /** Open `target`'s SSH login in the root terminal (deduped per target). */
  const openTerminalLogin = (target: SshTarget) => {
    const login = sshLogin(target.user, target.host, target.port);
    const tabLabel = `ssh · ${target.user ? `${target.user}@` : ""}${target.host}`;
    openConnectionInRoot({ label: tabLabel, login, dedupeKey: loginDedupeKey(login) });
  };

  const clearAddPoll = () => {
    if (addPoll.current) {
      clearTimeout(addPoll.current);
      addPoll.current = null;
    }
  };

  const finishTerminalAdd = async (target: SshTarget) => {
    const machine = await register({
      user: target.user ?? undefined,
      host: target.host,
      port: target.port ?? undefined,
      // Through refs: the poll re-schedules itself through the closure of the
      // render that started it, so reading these directly would freeze them at the
      // click — and a label typed while the login is still open (which is exactly
      // when there is time to type one) would be dropped.
      label: labelRef.current.trim() || undefined,
    });
    if (!machine) {
      setAddError(t("machines.err.saveFailed"));
      return;
    }
    // Same order as the headless path: tag first, and never arm a silent
    // launch-time connect for a machine the user just called a cluster.
    if (addHpcRef.current) {
      await updateSettings(
        setHpcPatch(
          useSettingsStore.getState().settings,
          { user: machine.user, host: machine.host, port: machine.port },
          true,
        ),
      );
    }
    if (addAutoRef.current && !addHpcRef.current) await setAutoConnect(machine.id, true);
    setAddress("");
    setUsername("");
    setPassword("");
    setLabel("");
    setSavePassword(false);
    setAddAuto(false);
    setAddHpc(false);
    setAdding(false);
  };

  /** Eight attempts, backing off 3s → 30s (~2½ min in all) instead of forty at a
   *  flat 3s. Each one is a real authentication attempt against a host nobody is
   *  watching, and the thing being waited for is a human finishing a login — a
   *  question that gets no truer for being asked twenty times a minute. */
  const POLL_MAX_ATTEMPTS = 8;
  const pollDelayMs = (attempt: number) => Math.min(3000 * 2 ** attempt, 30_000);

  /** The readiness poll behind every terminal login here (add, edit, retry):
   *  ask until `ssh_connect` gets through, then `onReady`; after
   *  `POLL_MAX_ATTEMPTS` misses, `onGiveUp`. `timer` holds the pending retry so
   *  the caller's cancel/unmount can clear it. */
  const pollTerminalLogin = (
    target: SshTarget,
    timer: { current: ReturnType<typeof setTimeout> | null },
    onReady: () => void,
    onGiveUp: () => void,
    attempt = 0,
  ) => {
    void invoke<void>("ssh_connect", {
      user: target.user,
      host: target.host,
      port: target.port,
      password: null,
      // Part of a gesture — the user has just been sent to a terminal to log in.
      // Without this a tagged cluster (the likeliest host to need a terminal
      // login in the first place, since it is the one that asks for a challenge
      // code) could not be added this way at all.
      background: false,
    }).then(
      () => {
        timer.current = null;
        onReady();
      },
      () => {
        if (attempt + 1 >= POLL_MAX_ATTEMPTS) {
          timer.current = null;
          onGiveUp();
          return;
        }
        timer.current = setTimeout(
          () => pollTerminalLogin(target, timer, onReady, onGiveUp, attempt + 1),
          pollDelayMs(attempt),
        );
      },
    );
  };

  const pollAddLogin = (target: SshTarget) =>
    pollTerminalLogin(
      target,
      addPoll,
      () => {
        setAddWaiting(false);
        void finishTerminalAdd(target).catch((e) => setAddError(String(e)));
      },
      () => {
        setAddWaiting(false);
        setAddError(t("machines.err.noLoginYet"));
      },
    );

  const startTerminalAdd = async () => {
    const parsed = parseSshAddress(address);
    if (!parsed) {
      setAddError(t("machines.err.address"));
      return;
    }
    const target = {
      user: parsed.user ?? (username.trim() || null),
      host: parsed.host,
      port: parsed.port ?? null,
    };
    setAddError("");
    openTerminalLogin(target);
    setAddWaiting(true);
    clearAddPoll();
    pollAddLogin(target);
  };

  /** Re-arm the poll — for a login finished after the bound ran out. */
  const retryTerminalAdd = () => {
    const parsed = parseSshAddress(address);
    if (!parsed) return;
    setAddError("");
    setAddWaiting(true);
    clearAddPoll();
    pollAddLogin({
      user: parsed.user ?? (username.trim() || null),
      host: parsed.host,
      port: parsed.port ?? null,
    });
  };

  // The menu unmounts on close; a timer firing into it afterwards is nobody's.
  // The root-terminal tab is deliberately left alone — it is the user's login.
  useEffect(() => clearAddPoll, []);

  const submitAdd = async () => {
    const parsed = parseSshAddress(address);
    if (!parsed) {
      setAddError(t("machines.err.address"));
      return;
    }
    setAddBusy(true);
    setAddError("");
    try {
      const machine = await add({
        user: parsed.user ?? (username.trim() || undefined),
        host: parsed.host,
        port: parsed.port ?? undefined,
        label: label.trim() || undefined,
        password: password || undefined,
        remember: savePassword,
      });
      // The tag is written first: everything else keyed off it (the monitor's
      // reading, the census, auto-connect) should already see it by the time this
      // machine is anything but a row.
      if (addHpc) {
        await updateSettings(
          setHpcPatch(useSettingsStore.getState().settings, { user: machine.user, host: machine.host, port: machine.port }, true),
        );
      }
      // Arm the launch/VPN-up sweep in the same step if the user asked — the add
      // already connected it now; this only persists the future intent. Never for
      // a tagged cluster: silent connects are one of the things the tag is for.
      if (addAuto && !addHpc) await setAutoConnect(machine.id, true);
      setAddress("");
      setUsername("");
      setPassword("");
      setLabel("");
      setSavePassword(false);
      setAddAuto(false);
      setAddHpc(false);
      setAdding(false);
    } catch (e) {
      setAddError(String(e));
    } finally {
      setAddBusy(false);
    }
  };

  const startEdit = (m: (typeof machines)[number]) => {
    setEditId(m.id);
    setEditAddress(`${m.host}${m.port ? `:${m.port}` : ""}`);
    setEditUser(m.user ?? "");
    setEditPassword("");
    setEditLabel(m.label ?? "");
    setEditSave(false);
    setEditError("");
    // Same default as the add form's toggle, and drop any stale wait/poll from a
    // previous row's terminal login.
    setEditViaTerminal(!headless);
    setEditWaiting(false);
    clearEditPoll();
  };
  const submitEdit = async (id: string) => {
    const orig = machines.find((m) => m.id === id);
    const parsed = parseSshAddress(editAddress);
    if (!parsed) {
      setEditError(t("machines.err.address"));
      return;
    }
    const user = parsed.user ?? (editUser.trim() || undefined);
    const port = parsed.port ?? undefined;
    // Reconnect only when a connection-relevant field changed, or the user typed
    // a new password / asked to (re)save it — a label-only edit must not force an
    // SSH round trip (which could prompt or be slow).
    const targetChanged =
      user !== (orig?.user ?? undefined) ||
      parsed.host !== orig?.host ||
      port !== (orig?.port ?? undefined);
    const doConnect = targetChanged || !!editPassword || editSave;
    setEditBusy(true);
    setEditError("");
    try {
      await update(
        id,
        { user, host: parsed.host, port, label: editLabel.trim() || undefined },
        { password: editPassword || undefined, remember: editSave, connect: doConnect },
      );
      setEditId(null);
      setEditPassword("");
    } catch (e) {
      setEditError(String(e));
    } finally {
      setEditBusy(false);
    }
  };

  // ── Terminal sign-in on edit: log in in the root terminal, then adopt it ──────
  // The `pollAddLogin` twin, for an existing machine. It shares that path's honest
  // caveat: `ssh_connect` may succeed on the first poll via key/agent/saved
  // credentials without the terminal login mattering, so this is a *readiness*
  // poll — "can Tabtivity authenticate this (possibly re-addressed) target yet" —
  // backed off and capped so a wrong answer is cheap. Adopting a session Tabtivity
  // could have opened itself is harmless; the terminal path is there for the host
  // that only a terminal login can get through.
  const clearEditPoll = () => {
    if (editPoll.current) {
      clearTimeout(editPoll.current);
      editPoll.current = null;
    }
  };

  const finishTerminalEdit = async (
    id: string,
    target: SshTarget,
  ) => {
    // Persist the edited identity WITHOUT reconnecting — the terminal login has
    // already opened the session, so `connect: false` avoids a second (possibly
    // prompting) `ssh_connect`. `remember` is left unset: a terminal login is one
    // Tabtivity never sees, so there is no new secret to save and nothing to clear.
    await update(
      id,
      {
        user: target.user ?? undefined,
        host: target.host,
        port: target.port ?? undefined,
        label: editLabelRef.current.trim() || undefined,
      },
      { connect: false },
    );
    // The session exists, so light the lamp — `setStatus` is the write
    // `lib/remote/machineSync`'s subscription propagates onto a project holding this host.
    setStatus(id, "connected");
    setEditId(null);
    setEditPassword("");
    setEditWaiting(false);
  };

  const pollEditLogin = (id: string, target: SshTarget) =>
    pollTerminalLogin(
      target,
      editPoll,
      () => {
        setEditWaiting(false);
        void finishTerminalEdit(id, target).catch((e) => setEditError(String(e)));
      },
      () => {
        setEditWaiting(false);
        setEditError(t("machines.err.noLoginYetEdit"));
      },
    );

  const startTerminalEdit = async (id: string) => {
    const parsed = parseSshAddress(editAddress);
    if (!parsed) {
      setEditError(t("machines.err.address"));
      return;
    }
    const target = {
      user: parsed.user ?? (editUser.trim() || null),
      host: parsed.host,
      port: parsed.port ?? null,
    };
    setEditError("");
    openTerminalLogin(target);
    setEditWaiting(true);
    clearEditPoll();
    pollEditLogin(id, target);
  };

  /** Re-arm the poll — for a login finished after the bound ran out (add's twin). */
  const retryTerminalEdit = (id: string) => {
    const parsed = parseSshAddress(editAddress);
    if (!parsed) return;
    setEditError("");
    setEditWaiting(true);
    clearEditPoll();
    pollEditLogin(id, {
      user: parsed.user ?? (editUser.trim() || null),
      host: parsed.host,
      port: parsed.port ?? null,
    });
  };

  // The menu unmounts on close; a timer firing into it afterwards is nobody's.
  useEffect(() => clearEditPoll, []);

  // ── Terminal sign-in on RETRY: the failed row's own way in ───────────────────
  // The retry form's one password field is useless for a host that refuses
  // passwords (key-only), asks a challenge, or wants a key passphrase the
  // background connect can't ask for. This opens the stored target's login in
  // the root terminal and, once it is through, reconnects the row through the
  // store (`connect`, or `update` when the username was corrected here) — the
  // session already exists, so that second dial rides it, and it is what clears
  // the row's error and lights the lamp.
  const clearRetryPoll = () => {
    if (retryPoll.current) {
      clearTimeout(retryPoll.current);
      retryPoll.current = null;
    }
  };

  const retryTarget = (id: string): SshTarget | null => {
    const m = machines.find((mm) => mm.id === id);
    if (!m) return null;
    return { user: retryUser.trim() || m.user || null, host: m.host, port: m.port ?? null };
  };

  const finishTerminalRetry = async (id: string, target: SshTarget) => {
    const m = useGlobalMachinesStore.getState().machines.find((mm) => mm.id === id);
    if (!m) return;
    if (target.user !== (m.user ?? null)) {
      await update(id, { user: target.user ?? undefined, host: m.host, port: m.port, label: m.label }, { connect: true });
    } else {
      await connect(id);
    }
    setRetryId(null);
    setRetryPassword("");
  };

  const pollRetryLogin = (id: string, target: SshTarget) => {
    // A cancel (or a retry of another row) bumps the run, so an answer still in
    // flight for this one lands on nothing.
    const run = ++retryRun.current;
    pollTerminalLogin(
      target,
      retryPoll,
      () => {
        if (retryRun.current !== run) return;
        setRetryWaiting(false);
        void finishTerminalRetry(id, target).catch((e) => setRetryError(String(e)));
      },
      () => {
        if (retryRun.current !== run) return;
        setRetryWaiting(false);
        setRetryError(t("machines.err.noLoginYetRetry"));
      },
    );
  };

  const startTerminalRetry = (id: string) => {
    const target = retryTarget(id);
    if (!target) return;
    setRetryError("");
    setRetryViaTerminal(true);
    openTerminalLogin(target);
    setRetryWaiting(true);
    clearRetryPoll();
    pollRetryLogin(id, target);
  };

  /** Re-arm the poll — for a login finished after the bound ran out. */
  const rearmTerminalRetry = (id: string) => {
    const target = retryTarget(id);
    if (!target) return;
    setRetryError("");
    setRetryWaiting(true);
    clearRetryPoll();
    pollRetryLogin(id, target);
  };

  const cancelRetry = () => {
    retryRun.current++;
    clearRetryPoll();
    setRetryWaiting(false);
    setRetryId(null);
  };

  useEffect(() => clearRetryPoll, []);

  const startExport = () => {
    setAdding(false);
    setIoError("");
    setExportSel(new Set(machines.map((m) => m.id))); // all ticked by default
    keepOpenRef.current = true;
    setIoMode("export");
  };
  const toggleExportSel = (id: string) => {
    setExportSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  // Select-all/none for the export list: one toggle instead of N unticks when
  // the user wants to share a single machine out of a large fleet. "All ticked"
  // is the checked state, so the first click always *clears* — which is the
  // direction that's tedious by hand, since opening the panel ticks everything.
  const allExportSelected = machines.length > 0 && exportSel.size === machines.length;
  const toggleExportSelAll = () => {
    setExportSel(allExportSelected ? new Set() : new Set(machines.map((m) => m.id)));
  };
  const doExport = async () => {
    const ids = machines.map((m) => m.id).filter((id) => exportSel.has(id));
    if (ids.length === 0) return;
    setIoBusy(true);
    setIoError("");
    try {
      // The dialog moves the pointer off the menu; `keepOpenRef` (already set)
      // keeps it from closing while the native picker is up.
      const path = await saveDialog({
        title: t("machines.exportDialogTitle"),
        defaultPath: `${BRAND.slug}-machines.json`,
        filters: [{ name: t("machines.jsonFilter"), extensions: ["json"] }],
      });
      if (!path) {
        setIoBusy(false);
        return; // cancelled — stay on the export panel
      }
      await exportMachines(ids, path);
      closeIo();
    } catch (e) {
      setIoError(String(e));
      setIoBusy(false);
    }
  };

  const startImport = async () => {
    setAdding(false);
    setIoError("");
    keepOpenRef.current = true;
    setIoMode("import");
    setIoBusy(true);
    try {
      const picked = await openDialog({
        title: t("machines.importDialogTitle"),
        multiple: false,
        directory: false,
        filters: [{ name: t("machines.jsonFilter"), extensions: ["json"] }],
      });
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (!path) {
        closeIo(); // nothing picked — leave the menu as it was
        return;
      }
      const entries = await invoke<MachineImportEntry[]>("global_machines_import_read", {
        path,
      });
      setImportEntries(entries);
      setImportResult(null);
    } catch (e) {
      setIoError(String(e));
    } finally {
      setIoBusy(false);
    }
  };
  const doImport = async () => {
    if (importEntries.length === 0) return;
    setIoBusy(true);
    setIoError("");
    try {
      const result = await importMachines(importEntries, {
        user: importUser.trim() || undefined,
        password: importPassword || undefined,
        remember: importSave,
        autoConnect: importAuto,
      });
      setImportResult(result);
    } catch (e) {
      setIoError(String(e));
    } finally {
      setIoBusy(false);
    }
  };

  if (!enabled) return null;

  /** One line per state inside a colour's bucket, so the grey dot can say which
   *  kind of "no session here" its count is made of. */
  const lampLabel = (g: (typeof lampGroups)[number]) => {
    if (g.machines.length === 0) return t("machines.label");
    const lines = g.parts.map((p) =>
      t("machines.lampGroup", {
        count: p.machines.length,
        word: t(STATE_WORD[p.st]),
        names: p.machines.map((m) => m.label || m.host).join(", "),
      }),
    );
    if (g.working.length > 0)
      lines.push(
        t("machines.lampWorking", {
          count: g.working.length,
          names: g.working.map((m) => m.label || m.host).join(", "),
        }),
      );
    return lines.join("\n");
  };

  /** Tag or untag a machine as an HPC login node. */
  const toggleHpc = (m: GlobalMachine, tagged: boolean) => {
    const target = targetOfSpec(m);
    if (!target) return;
    void (async () => {
      await updateSettings(setHpcPatch(settings, target, tagged));
      // Tagging DISARMS the machine on disk, so the stored state matches what
      // the (now disabled) auto-connect toggle claims. Otherwise a `true`
      // survives out of reach of every UI, for the sweep to keep filtering out
      // — and untagging the machine later would silently re-arm a launch-time
      // connect nobody asked for twice.
      if (tagged && m.auto_connect) await setAutoConnect(m.id, false);
    })();
  };

  /** The armed "Disconnect all": what it ends, and the two answers. */
  const disconnectAllConfirm = (
            <div className="vpn-indicator-row machines-fleet-actions">
              <div className="vpn-indicator-hint">
                {t("machines.disconnectAllHint.pre")} <strong>{t("machines.tmuxJobs")}</strong>{" "}
                {t("machines.disconnectAllHint.post")}
                <UntestedTag id="machinesIndicator.6" />
              </div>
              <div className="vpn-indicator-actions">
                <button
                  type="button"
                  className="vpn-indicator-remove"
                  onClick={() => {
                    setDisconnectAllArm(false);
                    void disconnectAll();
                  }}
                >
                  {t("machines.disconnectAllConfirm")}
                </button>
                <button
                  type="button"
                  className="vpn-indicator-connect"
                  onClick={() => setDisconnectAllArm(false)}
                >
                  {t("machines.keep")}
                </button>
              </div>
            </div>
  );

  /** What one global machine's row says and holds, for both surfaces. */
  const machineInfo = (m: GlobalMachine) => {
    const st = status[m.id] ?? "off";
    const hpc = isHpcHost(settings, targetOfSpec(m));
    // The row's actual state, from BOTH maps — see `RowState`. This is
    // the only place a stale green (a session we opened, on a host that
    // no longer answers) can be caught: nothing downgrades `status` any
    // more, because nothing but an explicit action writes it.
    const state = stateOf(m);
    // A row with an answer keeps showing it while the sweep re-asks; only
    // one with nothing to show says the answer is on its way.
    const awaitingSweep = state === "unknown" && sweeping[m.id] === true;
    const badge = awaitingSweep ? "machines.badge.checking" : STATE_BADGE[state];
    // "Not checked" has two different reasons and the row must say which:
    // a tagged cluster is never in any sweep, so its answer will stay
    // unknown until the Check button is pressed.
    const stateTip = awaitingSweep
      ? t("machines.tip.checking")
      : state === "unknown" && hpc
        ? t("machines.tip.unknownHpc")
        : t(STATE_TIP[state]);
    // Only a machine we hold a LIVE session on pulses: a reading taken
    // before it dropped says nothing about it now — and a stale row is by
    // definition one whose session may already be gone.
    const busy = state === "connected" ? busyReading({ readings }, m) : null;
    const usageReport =
      state === "connected" && showsUtilization(settings, m) ? usageReports[machineKey(m.id)] : undefined;
    const util = usageReport ? utilizationOf(usageReport) : null;
    const name = m.label || m.host;
    // `ConnLamp`'s own tooltip is "<label>: <colour>", and most states
    // share their colour with another (red covers error and stale, grey
    // covers all three sessionless ones) — for those the label carries
    // the word the colour cannot.
    const lampText = LAMP_SAYS_IT.has(state)
      ? name
      : `${name} — ${t(awaitingSweep ? "machines.badge.checking" : STATE_WORD[state])}`;
    // Both error channels on one line, freshest first: this component's
    // (the explicit HPC login), then a Check that still stands, then the
    // store's — a failed connect, a failed probe, and now also
    // `setAutoConnect`'s "auto-connect not saved: …".
    const check = checked[m.id];
    const rowError =
      localErrors[m.id] ??
      (checkStands(m.id) ? check?.error : undefined) ??
      errors[m.id];
    // A row shows its icon actions only while nothing has taken the row
    // over: an armed confirm (remove/disconnect), the retry password
    // field, or the edit form each replace them with worded buttons.
    const rowFormOpen =
      retryId === m.id ||
      removeArm === m.id ||
      disconnectArm === m.id ||
      editId === m.id ||
      attachId === m.id;
    return { st, hpc, state, awaitingSweep, badge, stateTip, busy, util, name, lampText, rowError, rowFormOpen };
  };

  /** The form that has taken a row over — hand it to a project, retry with a
   *  password, confirm remove / disconnect, or edit — or null. One for both
   *  surfaces: under the row in the dropdown, under the list row in the view. */
  const renderRowForm = (m: GlobalMachine): ReactNode => {
    const st = status[m.id] ?? "off";
    const name = m.label || m.host;
    return (
      attachId === m.id ? (
                  <div className="vpn-indicator-row menu-form machines-attach-form">
                    <div className="vpn-indicator-hint">
                      {t("machines.attachQuestionPre")} <strong>{name}</strong>{" "}
                      {t("machines.attachQuestionPost")}
                      <UntestedTag id="machinesIndicator.10" />
                    </div>
                    {projects.length === 0 && (
                      <div className="vpn-indicator-empty">{t("machines.noActiveProject")}</div>
                    )}
                    {projects.map((p) => {
                      const taken = alreadyInProject(p, m);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          className="vpn-indicator-connect machines-attach-project"
                          disabled={taken}
                          title={t(
                            taken
                              ? "remoteMachines.globalAlreadyAddedTitle"
                              : p.remote
                                ? "machines.attachRemoteTitle"
                                : "machines.attachLocalTitle",
                          )}
                          onClick={() => {
                            setAttachId(null);
                            dismiss();
                            attachToProject(p, m);
                          }}
                        >
                          {p.name}
                          <span className="machines-attach-kind">
                            {taken ? (
                              <>
                                {t("remoteMachines.globalAlreadyAdded")}
                                <UntestedTag id="machinesIndicator.17" />
                              </>
                            ) : (
                              t(p.remote ? "machines.attachKindCompute" : "machines.attachKindExtend")
                            )}
                          </span>
                        </button>
                      );
                    })}
                    <button type="button" className="vpn-indicator-remove" onClick={() => setAttachId(null)}>
                      {t("common.cancel")}
                    </button>
                  </div>
                ) : retryId === m.id ? (
                  <div className="vpn-indicator-row menu-form machines-retry-form">
                    {errors[m.id] && <div className="vpn-indicator-error">{errors[m.id]}</div>}
                    <input
                      placeholder={t("machines.sshUsernamePlaceholder")}
                      value={retryUser}
                      onChange={(e) => setRetryUser(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void submitRetry(m.id);
                      }}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <PasswordInput
                      placeholder={t("machines.sshPasswordPlaceholder")}
                      value={retryPassword}
                      autoComplete="off"
                      onChange={(e) => setRetryPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void submitRetry(m.id);
                      }}
                    />
                    {/* The login is a root-terminal tab, so say where it went. */}
                    {retryWaiting && (
                      <div className="settings-help" role="status">
                        {t("machines.terminalLoginHint.pre")}{" "}
                        <strong>{t("machines.rootTerminal")}</strong>{" "}
                        {t("machines.terminalEditHint.post")}
                      </div>
                    )}
                    {retryError && <ErrorNote className="vpn-indicator-error" error={retryError} />}
                    <div className="vpn-indicator-actions">
                      <button
                        type="button"
                        className="vpn-indicator-connect"
                        disabled={retryWaiting}
                        onClick={() => void submitRetry(m.id)}
                      >
                        {t("machines.retry")}
                      </button>
                      {/* For a host the password field can't reach: key-only, a
                          challenge code, a key passphrase. */}
                      <button
                        type="button"
                        className="vpn-indicator-connect"
                        disabled={retryWaiting}
                        title={t("machines.loginInTerminalRetryTitle")}
                        onClick={() => startTerminalRetry(m.id)}
                      >
                        {retryWaiting ? t("machines.waitingForLogin") : t("machines.loginInTerminal")}
                        <UntestedTag id="machinesIndicator.18" />
                      </button>
                      {/* Only after the poll has given up: a login finished late is
                          still a login, and re-arming beats starting over. */}
                      {retryViaTerminal && !retryWaiting && retryError && (
                        <button
                          type="button"
                          className="vpn-indicator-connect"
                          onClick={() => rearmTerminalRetry(m.id)}
                        >
                          {t("machines.loggedInRetry")}
                        </button>
                      )}
                      <button type="button" className="vpn-indicator-remove" onClick={cancelRetry}>
                        {t("common.cancel")}
                      </button>
                    </div>
                  </div>
                ) : removeArm === m.id ? (
                  <div className="vpn-indicator-actions">
                    <div className="vpn-indicator-hint">
                      {st === "connected" || st === "connecting" ? (
                        <>
                          {t("machines.removeHintLive.pre")}{" "}
                          <strong>{t("machines.tmuxJobs")}</strong>{" "}
                          {t("machines.removeHintLive.post")}
                          <UntestedTag id="machinesIndicator.11" />
                        </>
                      ) : (
                        t("machines.removeHintIdle")
                      )}
                    </div>
                    <button type="button" className="vpn-indicator-remove" onClick={() => void remove(m.id)}>
                      {t("common.remove")}
                    </button>
                    <button type="button" className="vpn-indicator-connect" onClick={() => setRemoveArm(null)}>
                      {t("machines.keep")}
                    </button>
                  </div>
                ) : disconnectArm === m.id ? (
                  <div className="vpn-indicator-actions">
                    <div className="vpn-indicator-hint">
                      {t("machines.disconnectHint.pre")} <strong>{t("machines.tmuxJobs")}</strong>{" "}
                      {t("machines.disconnectHint.post")}
                      <UntestedTag id="machinesIndicator.12" />
                    </div>
                    <button
                      type="button"
                      className="vpn-indicator-remove"
                      onClick={() => {
                        setDisconnectArm(null);
                        void disconnect(m.id);
                      }}
                    >
                      {t("machines.disconnectConfirm")}
                    </button>
                    <button type="button" className="vpn-indicator-connect" onClick={() => setDisconnectArm(null)}>
                      {t("machines.keep")}
                    </button>
                  </div>
                ) : editId === m.id ? (
                  <div className="vpn-indicator-row menu-form machines-edit-form">
                    <label>
                      {t("machines.sshAddress")}
                      <input
                        placeholder={t("machines.addressPlaceholder")}
                        value={editAddress}
                        onChange={(e) => setEditAddress(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void submitEdit(m.id);
                        }}
                        spellCheck={false}
                        autoFocus
                      />
                    </label>
                    <label>
                      {t("machines.username")}
                      <input
                        placeholder={t("machines.usernamePlaceholder")}
                        value={editUser}
                        onChange={(e) => setEditUser(e.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </label>
                    {!editViaTerminal && (
                      <label>
                        {t("machines.password")}
                        <PasswordInput
                          placeholder={t("machines.editPasswordPlaceholder")}
                          value={editPassword}
                          autoComplete="off"
                          onChange={(e) => setEditPassword(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void submitEdit(m.id);
                          }}
                        />
                      </label>
                    )}
                    {/* Disabled rather than hidden in the terminal path, the add
                        form's rule: a terminal login is one Tabtivity never sees, so it
                        stores nothing new and clears nothing — a saved password for
                        this host stays as it is, and a vanishing row would read as
                        one that was dropped. */}
                    <label
                      className="vpn-indicator-auto"
                      title={t(
                        editViaTerminal
                          ? "machines.savePasswordTerminalTitle"
                          : "machines.savePasswordTitle",
                      )}
                    >
                      <Toggle
                        checked={editSave}
                        disabled={editViaTerminal}
                        onChange={(e) => setEditSave(e.target.checked)}
                        size="sm"
                      />
                      <span>
                        {t("machines.savePassword")}
                        <UntestedTag id="machinesIndicator.13" />
                      </span>
                    </label>
                    <label>
                      {t("machines.labelOptional")}
                      <input
                        placeholder={t("machines.labelPlaceholder")}
                        value={editLabel}
                        onChange={(e) => setEditLabel(e.target.value)}
                        spellCheck={false}
                      />
                    </label>
                    <TerminalSignInToggle
                      channel="ssh"
                      checked={editViaTerminal}
                      busy={editWaiting}
                      onChange={setEditViaTerminal}
                    />
                    {/* The login is a root-terminal tab, not something in this menu —
                        which closes the moment the pointer leaves it — so say where
                        it went. */}
                    {editViaTerminal && editWaiting && (
                      <div className="settings-help" role="status">
                        {t("machines.terminalLoginHint.pre")}{" "}
                        <strong>{t("machines.rootTerminal")}</strong>{" "}
                        {t("machines.terminalEditHint.post")}
                      </div>
                    )}
                    {editError && <ErrorNote className="vpn-indicator-error" error={editError} />}
                    <div className="vpn-indicator-actions">
                      {editViaTerminal ? (
                        <button
                          type="button"
                          className="vpn-indicator-connect"
                          disabled={editWaiting}
                          title={t("machines.loginInTerminalTitle")}
                          onClick={() => void startTerminalEdit(m.id)}
                        >
                          {editWaiting ? t("machines.waitingForLogin") : t("machines.loginInTerminal")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="vpn-indicator-connect"
                          disabled={editBusy}
                          onClick={() => void submitEdit(m.id)}
                        >
                          {editBusy ? t("machines.saving") : t("machines.saveChanges")}
                        </button>
                      )}
                      {/* Only after the poll has given up: a login finished late is
                          still a login, and re-arming beats retyping the form. */}
                      {editViaTerminal && !editWaiting && editError && (
                        <button
                          type="button"
                          className="vpn-indicator-connect"
                          onClick={() => retryTerminalEdit(m.id)}
                        >
                          {t("machines.loggedInEdit")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="vpn-indicator-remove"
                        onClick={() => {
                          clearEditPoll();
                          setEditWaiting(false);
                          setEditId(null);
                        }}
                      >
                        {t("common.cancel")}
                      </button>
                    </div>
                  </div>
                ) : null
    );
  };


  const addControls = (
    <>
      <div className="tab-new-menu-group-label">{t("machines.addGroupLabel")}</div>
      {adding ? (
        <div className="vpn-indicator-row menu-form">
          <label>
            {t("machines.sshAddress")}
            <input
              placeholder={t("machines.addressPlaceholder")}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitAdd();
              }}
              spellCheck={false}
              autoFocus
            />
          </label>
          <label>
            {t("machines.username")}
            <input
              placeholder={t("machines.usernamePlaceholder")}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          {!addViaTerminal && (
            <label>
              {t("machines.password")}
              <PasswordInput
                placeholder={t("machines.addPasswordPlaceholder")}
                value={password}
                autoComplete="off"
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitAdd();
                }}
              />
            </label>
          )}
          {/* Kept on screen in the terminal path, and *disabled* rather than
              hidden: a saved password belongs to the host, and a row that
              vanishes reads as one that was discarded. It has nothing to act on
              there — the flag only reaches the keychain through `ssh_connect`'s
              `remember`, which a terminal login never calls — so an existing
              credential is left exactly as it was found. */}
          <label
            className="vpn-indicator-auto"
            title={t(
              addViaTerminal
                ? "machines.savePasswordTerminalTitle"
                : "machines.savePasswordTitle",
            )}
          >
            <Toggle
              checked={savePassword}
              disabled={addViaTerminal}
              onChange={(e) => setSavePassword(e.target.checked)}
              size="sm"
            />
            <span>
              {t("machines.savePassword")}
              <UntestedTag id="machinesIndicator.14" />
            </span>
          </label>
          <label
            className="vpn-indicator-auto"
            title={t("machines.autoConnectAddTitle")}
          >
            <Toggle
              checked={addAuto && !addHpc}
              disabled={addHpc}
              onChange={(e) => setAddAuto(e.target.checked)}
              size="sm"
            />
            <span>
              {t("machines.autoConnectLabel")}
              {addHpc && (
                <span className="machines-auto-blocked"> {t("machines.autoBlockedHpcAdd")}</span>
              )}
              <UntestedTag id="machinesIndicator.15" />
            </span>
          </label>
          {/* The tag, at the moment it is actually known: logging in is when
              the user knows what they are logging in to. Everything Tabtivity
              would otherwise do to this machine on its own is gated behind it
              (`lib/remote/hpc/hpcHost.ts`), so ticking it here means the very first
              connect already behaves — nothing scans, nothing polls, and the
              monitor reads it lightly from its first sample. */}
          <label
            className="vpn-indicator-auto"
            title={t("machines.hpcAddTitle")}
          >
            <Toggle checked={addHpc} onChange={(e) => setAddHpc(e.target.checked)} size="sm" />
            <span>
              {t("machines.hpcToggleLabel")}
              <UntestedTag id="machinesIndicator.16" />
            </span>
          </label>
          <label>
            {t("machines.labelOptional")}
            <input
              placeholder={t("machines.labelPlaceholder")}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              spellCheck={false}
            />
          </label>
          <TerminalSignInToggle
            channel="ssh"
            checked={addViaTerminal}
            busy={addWaiting}
            onChange={setAddViaTerminal}
          />
          {/* The login is a root-terminal tab, not something in this menu — which
              closes the moment the pointer leaves it — so say where it went. */}
          {addViaTerminal && addWaiting && (
            <div className="settings-help" role="status">
              {t("machines.terminalLoginHint.pre")}{" "}
              <strong>{t("machines.rootTerminal")}</strong>{" "}
              {t("machines.terminalLoginHint.post")}
            </div>
          )}
          {addError && <ErrorNote className="vpn-indicator-error" error={addError} />}
          <div className="vpn-indicator-actions">
            {addViaTerminal ? (
              <button
                type="button"
                className="vpn-indicator-connect"
                disabled={addWaiting}
                title={t("machines.loginInTerminalTitle")}
                onClick={() => void startTerminalAdd()}
              >
                {addWaiting ? t("machines.waitingForLogin") : t("machines.loginInTerminal")}
              </button>
            ) : (
              <button type="button" className="vpn-indicator-connect" disabled={addBusy} onClick={() => void submitAdd()}>
                {addBusy ? t("machines.connecting") : t("machines.connectAndAdd")}
              </button>
            )}
            {/* Only after the poll has given up: a login finished late is still a
                login, and re-arming beats retyping the whole form. */}
            {addViaTerminal && !addWaiting && addError && (
              <button type="button" className="vpn-indicator-connect" onClick={retryTerminalAdd}>
                {t("machines.loggedInAdd")}
              </button>
            )}
            <button
              type="button"
              className="vpn-indicator-remove"
              onClick={() => {
                clearAddPoll();
                setAddWaiting(false);
                setAdding(false);
              }}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="vpn-indicator-row vpn-indicator-browse machines-io-buttons">
          <button type="button" className="vpn-indicator-connect" onClick={() => setAdding(true)}>
            {t("machines.addMachine")}
          </button>
          <button
            type="button"
            className="vpn-indicator-connect"
            title={t("machines.importTitle")}
            onClick={() => void startImport()}
          >
            {t("machines.import")}
          </button>
          <button
            type="button"
            className="vpn-indicator-connect"
            disabled={machines.length === 0}
            title={t("machines.exportTitle")}
            onClick={startExport}
          >
            {t("machines.export")}
          </button>
        </div>
      )}
    </>
  );

  /** The shell button of a host only projects use: the first of its projects
   *  whose own entry says how to log in (primary `remote` or a compute host). */
  const projectHostShell = (row: MachineRow): (() => void) | undefined => {
    const projects = useProjectsStore.getState().projects;
    for (const p of row.projects) {
      const project = projects.find((x) => x.id === p.projectId);
      const spec = p.hostId === PRIMARY_HOST ? project?.remote : project?.compute_hosts?.find((h) => h.id === p.hostId);
      if (spec?.host) return () => openMachineShell(spec);
    }
    return undefined;
  };

  /** A row of the view's list (`MachinesTable`). A global machine brings its
   *  state, actions, ⋯ menu and forms; a host only projects use offers their
   *  connection hubs. */
  const buildViewRow = (row: MachineRow): MachineTableRow => {
    const m = row.globalId ? machines.find((mm) => mm.id === row.globalId) : undefined;
    const sessionsText = (count: number) =>
      t(count === 1 ? "machines.sessionOne" : "machines.sessionMany", { count });
    if (!m) {
      return {
        key: row.key,
        name: row.name,
        group: machineGroupOf(row.lamp),
        stateWord: t(VIEW_STATE_WORD[row.lamp]),
        stateTip: t(VIEW_STATE_WORD[row.lamp]),
        lamp: VIEW_LAMP[row.lamp],
        hpc: false,
        projects: row.projects,
        activity: row.sessions > 0 ? sessionsText(row.sessions) : null,
        primary: <ProjectConnectButton row={row} />,
        onShell: projectHostShell(row),
        menu: [],
      };
    }
    const { st, hpc, state, awaitingSweep, stateTip, busy, util, name, rowError, rowFormOpen } = machineInfo(m);
    const sessions = busy?.sessions ?? row.sessions;
    const activity =
      state === "connected" ? (
        <>
          {sessions > 0 && (
            <span className="machines-table-sessions" title={busy ? busyLabel(busy) : undefined}>
              {sessionsText(sessions)}
            </span>
          )}
          {util && (
            <span className="machines-util" aria-label={t("machines.utilAria", { machine: name })}>
              <UtilBar
                label={t("machines.utilCpu")}
                pct={util.cpu}
                title={t("machines.utilCpuTitle", { pct: String(Math.round(util.cpu)) })}
              />
              {util.gpu !== null && (
                <UtilBar
                  label={t("machines.utilGpu")}
                  pct={util.gpu}
                  title={t("machines.utilGpuTitle", { pct: String(Math.round(util.gpu)) })}
                />
              )}
            </span>
          )}
        </>
      ) : state === "unknown" && hpc && !awaitingSweep ? (
        t("machinesView.hpcChecksOff")
      ) : null;
    // The machine connection a saved runtime's tunnels ride (nothing when none names it).
    const activityWithRuntime = (
      <>
        {activity}
        <MachineRuntimeConnection machineId={m.id} label={name} />
      </>
    );
    const button = (label: TranslationKey, run: () => void, extra?: { disabled?: boolean; title?: string }) => (
      <button type="button" className="settings-btn sm" disabled={extra?.disabled} title={extra?.title} onClick={run}>
        {t(label)}
      </button>
    );
    // The one main action: what a press on this row most likely means now.
    const primary = rowFormOpen
      ? null
      : state === "error"
        ? button("machinesView.retry", () => startRetry(m.id), { title: t("machines.retryTitle") })
        : st === "connecting"
          ? button("machinesView.connecting", () => {}, { disabled: true })
          : state === "stale"
            ? button("machinesView.reconnect", () => void connect(m.id), { title: t("machines.reconnectStaleTitle") })
            : st === "connected"
              ? row.disconnected.length > 0
                ? <ProjectConnectButton row={row} />
                : button("machinesView.disconnect", () => setDisconnectArm(m.id), { title: t("machines.disconnectTitle") })
              : button("machinesView.connect", () => (hpc ? void explicitConnect(m) : void connect(m.id)), {
                  title: t(hpc ? "machines.hpcLoginTitle" : "machines.connectTitle"),
                });
    const menu: MenuEntry[] = [
      {
        key: "check",
        label: t("machinesView.menu.check"),
        title: t(hpc ? "machines.checkTitleHpc" : "machines.checkTitle"),
        disabled: checking.has(m.id),
        run: () => void runCheck(m),
      },
      { key: "attach", label: t("machinesView.menu.attach"), title: t("machines.attachTitle"), run: () => setAttachId(m.id) },
      {
        key: "auto",
        label: t("machines.autoConnectLabel"),
        title: t(hpc ? "machines.autoBlockedHpc" : "machines.autoConnectTitle"),
        checked: m.auto_connect === true && !hpc,
        disabled: hpc,
        separatorBefore: true,
        run: () => void setAutoConnect(m.id, m.auto_connect !== true),
      },
      {
        key: "hpc",
        label: t("machines.hpcToggleLabel"),
        title: t("machines.hpcToggleTitle"),
        checked: hpc,
        run: () => toggleHpc(m, !hpc),
      },
      ...(st === "connected" && row.disconnected.length > 0
        ? [{ key: "disconnect", label: t("machinesView.menu.disconnect"), danger: true, separatorBefore: true, run: () => setDisconnectArm(m.id) }]
        : []),
      {
        key: "edit",
        label: t("machinesView.menu.edit"),
        separatorBefore: !(st === "connected" && row.disconnected.length > 0),
        run: () => startEdit(m),
      },
      { key: "remove", label: t("machinesView.menu.remove"), danger: true, run: () => setRemoveArm(m.id) },
    ];
    const viewState: keyof typeof VIEW_STATE_WORD = awaitingSweep ? "checking" : state;
    return {
      key: row.key,
      name,
      target: targetLabel(m),
      group: machineGroupOf(state),
      stateWord: t(VIEW_STATE_WORD[viewState]),
      stateTip,
      lamp: VIEW_LAMP[state],
      hpc,
      projects: row.projects,
      activity: activityWithRuntime,
      primary,
      onShell: () => openMachineShell(m),
      onMonitor: () => openMonitor({ id: m.id, user: m.user, host: m.host, port: m.port, label: m.label }),
      menu,
      error: rowFormOpen ? undefined : rowError,
      detail: rowFormOpen ? renderRowForm(m) : undefined,
    };
  };

  // The list itself, shared by both surfaces: the dropdown scrolls it under
  // its pinned title, the overlay lays it out as a page of tiles.
  // Built only where it is placed (the open dropdown, the overlay): a closed
  // header button re-renders on every probe answer, lamp and reading, and must
  // not build every row each time.
  const renderBody = () => (
    <>
          {ioMode === "export" ? (
            <div className="vpn-indicator-row menu-form machines-io-panel">
              <div className="vpn-indicator-note">
                {t("machines.exportNote")}
                <UntestedTag id="machinesIndicator.1" />
              </div>
              {machines.length === 0 ? (
                <div className="vpn-indicator-empty">{t("machines.nothingToExport")}</div>
              ) : (
                <>
                <label
                  className="vpn-indicator-auto machines-io-pick machines-io-pick-all"
                  title={t(allExportSelected ? "machines.deselectAllTitle" : "machines.selectAllTitle")}
                >
                  <Toggle checked={allExportSelected} onChange={toggleExportSelAll} size="sm" />
                  <span>{t(allExportSelected ? "machines.deselectAll" : "machines.selectAll")}</span>
                </label>
                {machines.map((m) => (
                  <label
                    key={m.id}
                    className="vpn-indicator-auto machines-io-pick"
                    title={targetLabel(m)}
                  >
                    <Toggle
                      checked={exportSel.has(m.id)}
                      onChange={() => toggleExportSel(m.id)}
                      size="sm"
                    />
                    <span>
                      {m.label || m.host}
                      <span className="machines-io-addr">
                        {`${m.host}${m.port ? `:${m.port}` : ""}`}
                      </span>
                    </span>
                  </label>
                ))}
                </>
              )}
              {ioError && <ErrorNote className="vpn-indicator-error" error={ioError} />}
              <div className="vpn-indicator-actions">
                <button
                  type="button"
                  className="vpn-indicator-connect"
                  disabled={ioBusy || exportSel.size === 0}
                  onClick={() => void doExport()}
                >
                  {ioBusy ? t("machines.saving") : t("machines.exportN", { count: exportSel.size })}
                </button>
                <button type="button" className="vpn-indicator-remove" onClick={closeIo}>
                  {t("common.cancel")}
                </button>
              </div>
            </div>
          ) : ioMode === "import" ? (
            <div className="vpn-indicator-row menu-form machines-io-panel">
              {importResult ? (
                <>
                  <div className="vpn-indicator-note">
                    {t(
                      importResult.length === 1 ? "machines.importedOne" : "machines.importedMany",
                      { count: importResult.length },
                    )}{" "}
                    {t("machines.importedOutcome", {
                      ok: importResult.filter((r) => r.ok).length,
                      bad: importResult.filter((r) => !r.ok).length,
                    })}
                  </div>
                  <div className="machines-io-results">
                    {importResult.map((r, i) => (
                      <div key={`${r.host}-${i}`} className="machines-io-result-row">
                        <ConnLamp status={r.ok ? "connected" : "error"} label={r.host} />
                        <span>{r.label || r.host}</span>
                      </div>
                    ))}
                  </div>
                  <div className="vpn-indicator-actions">
                    <button type="button" className="vpn-indicator-connect" onClick={closeIo}>
                      {t("machines.done")}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="vpn-indicator-note">
                    {ioBusy && importEntries.length === 0
                      ? t("machines.readingFile")
                      : t(
                          importEntries.length === 1
                            ? "machines.importCountOne"
                            : "machines.importCountMany",
                          { count: importEntries.length },
                        )}
                    <UntestedTag id="machinesIndicator.2" />
                  </div>
                  {importEntries.length > 0 && (
                    <div className="machines-io-preview">
                      {importEntries.map((e, i) => (
                        <div key={`${e.host}-${i}`} className="machines-io-addr">
                          {`${e.user ? `${e.user}@` : ""}${e.host}${e.port ? `:${e.port}` : ""}`}
                          {e.label ? ` — ${e.label}` : ""}
                        </div>
                      ))}
                    </div>
                  )}
                  <label>
                    {t("machines.username")}
                    <input
                      placeholder={t("machines.importUserPlaceholder")}
                      value={importUser}
                      onChange={(e) => setImportUser(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <label>
                    {t("machines.password")}
                    <PasswordInput
                      placeholder={t("machines.importPasswordPlaceholder")}
                      value={importPassword}
                      autoComplete="off"
                      onChange={(e) => setImportPassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void doImport();
                      }}
                    />
                  </label>
                  <label className="vpn-indicator-auto">
                    <Toggle
                      checked={importSave}
                      onChange={(e) => setImportSave(e.target.checked)}
                      size="sm"
                    />
                    <span>
                      {t("machines.savePassword")}
                      <UntestedTag id="machinesIndicator.3" />
                    </span>
                  </label>
                  <label
                    className="vpn-indicator-auto"
                    title={t("machines.importAutoTitle")}
                  >
                    <Toggle
                      checked={importAuto}
                      onChange={(e) => setImportAuto(e.target.checked)}
                      size="sm"
                    />
                    <span>
                      {t("machines.autoConnectLabel")}
                      <UntestedTag id="machinesIndicator.4" />
                    </span>
                  </label>
                  {ioError && <ErrorNote className="vpn-indicator-error" error={ioError} />}
                  <div className="vpn-indicator-actions">
                    <button
                      type="button"
                      className="vpn-indicator-connect"
                      disabled={ioBusy || importEntries.length === 0}
                      onClick={() => void doImport()}
                    >
                      {ioBusy ? t("machines.connecting") : t("machines.connectAndImport")}
                    </button>
                    <button type="button" className="vpn-indicator-remove" onClick={closeIo}>
                      {t("common.cancel")}
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
          {addControls}

          {/* The drag this used to describe does not exist: attaching is the
              row's ⇥ picker (see the component doc), and the only drag left is a
              row's grip, which reorders. */}
          <div className="vpn-indicator-note">
            <strong>{t("machines.note.strong")}</strong>{" "}
            {t("machines.note.rest")}
            <UntestedTag id="machinesIndicator.5" />
          </div>

          {machines.length > 0 && disconnectAllArm ? (
            disconnectAllConfirm
          ) : (
            /* One icon bar for every fleet-wide action, in the same glyph
               vocabulary a machine row uses for the same verbs (↻ retry, ⏻
               disconnect) — so "all machines" reads as the row action applied
               to the list, not as a different feature with its own wording.
               The usage report joins it (▥, the system-monitor glyph): it used
               to open itself after every remote connect, putting a modal in
               front of someone who had asked for something else. It is on
               demand now, and this is the only thing that opens it. Its subject
               is THIS list — a section per machine, in this menu's order — plus
               the active project's own hosts that aren't in it
               (`RemoteUsageWarningDialog`); each is read afresh as the dialog
               appears. */
            <div className="vpn-indicator-row vpn-indicator-actions machines-fleet-actions machines-fleet-icons">
              {machines.length > 0 && (
                <button
                  type="button"
                  className="machines-row-action is-accent"
                  disabled={retryAllBusy}
                  aria-label={t("machines.retryAllAria")}
                  title={t("machines.retryAllTitle")}
                  onClick={() => void runRetryAll()}
                >
                  {retryAllBusy ? <MoreIcon /> : <RefreshIcon />}
                </button>
              )}
              {machines.length > 0 && connectedCount > 0 && (
                <button
                  type="button"
                  className="machines-row-action is-danger"
                  aria-label={t("machines.disconnectAllAria")}
                  title={t("machines.disconnectAllTitle")}
                  onClick={() => setDisconnectAllArm(true)}
                >
                  ⏻
                </button>
              )}
              <button
                type="button"
                className="machines-row-action"
                aria-label={t("machines.usageAria")}
                title={t("machines.usageTitle")}
                onClick={() => {
                  dismiss();
                  openUsage();
                }}
              >
                ▥
              </button>
              <UntestedTag id="machinesIndicator.7" />
            </div>
          )}

          {machines.length === 0 && !machinesLoaded && <SkeletonRows count={3} />}
          {machines.length === 0 && machinesLoaded && (
            <div className="vpn-indicator-row">
              <div className="vpn-indicator-empty">{t("machines.empty")}</div>
            </div>
          )}
          {/* While a row is dragged, the others PART to open its landing slot: a
              row the dragged one has passed slides back by exactly the dragged
              row's height (removing it from above lifts them; inserting it above
              drops them — the same distance either way, whatever their own
              heights). It is a `transform`, so no layout moves and the rects
              measured at pointerdown stay valid. */}
          {machines.map((m, idx) => {
            const { st, hpc, state, badge, stateTip, busy, util, name, lampText, rowError, rowFormOpen } = machineInfo(m);
            const shift = partShift(idx);
            // The icon actions: on the head line's second row in the dropdown,
            // at the tile's foot in the overlay (after its details).
            const rowActions = !rowFormOpen && (
              <div className="machines-row-actions">
                {/* The connect, and — for a tagged cluster — the ONLY way it
                    ever gets connected or probed from here at all. Every
                    sweep skips it by design, so its row has to carry the
                    gestures the fleet actions no longer make on its behalf:
                    this button and the Check beside it. */}
                <button
                  type="button"
                  className="machines-row-action is-accent"
                  aria-label={t(
                    state === "error"
                      ? "machines.retryAria"
                      : hpc
                        ? "machines.hpcLoginAria"
                        : st === "connected"
                          ? "machines.reconnectAria"
                          : "machines.connectAria",
                  )}
                  title={t(
                    state === "error"
                      ? "machines.retryTitle"
                      : hpc
                        ? "machines.hpcLoginTitle"
                        : state === "stale"
                          ? "machines.reconnectStaleTitle"
                          : st === "connected"
                            ? "machines.reconnectTitle"
                            : "machines.connectTitle",
                  )}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (state === "error") startRetry(m.id);
                    // A tagged machine goes through this component's own
                    // connect, which marks itself a gesture (`background:
                    // false`) — the store's is a background-defaulted call
                    // the backend is right to refuse on a login node.
                    else if (hpc) void explicitConnect(m);
                    else void connect(m.id);
                  }}
                  disabled={st === "connecting"}
                >
                  {st === "connected" || state === "error" ? <RefreshIcon /> : "▷"}
                </button>
                {/* Ask this one host whether it answers, because the user
                    asked. It is the only reachability a tagged machine has
                    (no sweep will ever probe one), and on any other machine
                    it re-asks a question the 60s sweep interval is holding. */}
                <button
                  type="button"
                  className="machines-row-action"
                  aria-label={t("machines.checkAria")}
                  title={t(hpc ? "machines.checkTitleHpc" : "machines.checkTitle")}
                  disabled={checking.has(m.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    void runCheck(m);
                  }}
                >
                  {checking.has(m.id) ? <MoreIcon /> : "◎"}
                </button>
                {/* A new shell on this machine, in the root console. */}
                <button
                  type="button"
                  className="machines-row-action"
                  aria-label={t("machinesView.shellAria", { name })}
                  title={t("machinesView.shellTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    openMachineShell(m);
                  }}
                >
                  <TerminalIcon />
                </button>
                {st === "connected" && (
                  <button
                    type="button"
                    className="machines-row-action is-danger"
                    aria-label={t("machines.disconnectAria")}
                    title={t("machines.disconnectTitle")}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDisconnectArm(m.id);
                    }}
                  >
                    ⏻
                  </button>
                )}
                <button
                  type="button"
                  className="machines-row-action"
                  aria-label={t("machines.attachAria")}
                  title={t("machines.attachTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    setAttachId(m.id);
                  }}
                >
                  ⇥
                </button>
                <button
                  type="button"
                  className="machines-row-action"
                  aria-label={t("machines.editAria")}
                  title={t("machines.editTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    startEdit(m);
                  }}
                >
                  <PencilIcon />
                </button>
                <button
                  type="button"
                  className="machines-row-action is-danger"
                  aria-label={t("machines.removeAria")}
                  title={t("machines.removeTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    setRemoveArm(m.id);
                  }}
                >
                  <CloseIcon />
                </button>
              </div>
            );
            return (
              <div
                key={m.id}
                ref={(el) => {
                  if (el) rowRefs.current.set(m.id, el);
                  else rowRefs.current.delete(m.id);
                }}
                className={`vpn-indicator-row machines-indicator-row${
                  reorderDrag?.id === m.id ? " reorder-dragging" : reorderDrag ? " reorder-parting" : ""
                }`}
                style={
                  reorderDrag?.id === m.id
                    ? { transform: `translate(${reorderDrag.dx}px, ${reorderDrag.dy}px)` }
                    : shift.x || shift.y
                      ? { transform: `translate(${shift.x}px, ${shift.y}px)` }
                      : undefined
                }
              >
                <div className="vpn-indicator-head">
                  {/* The same grip on a tile: the drag runs on both axes there. */}
                <button
                    type="button"
                    className="machines-row-grip"
                    aria-label={t("machines.gripAria")}
                    title={t("machines.gripTitle")}
                    onPointerDown={(e) => startReorderDrag(m.id, e)}
                    onPointerMove={moveReorderDrag}
                    onPointerUp={(e) => endReorderDrag(e, true)}
                    onPointerCancel={(e) => endReorderDrag(e, false)}
                    onKeyDown={(e) => {
                      const back = e.key === "ArrowUp" || e.key === "ArrowLeft";
                      if (!back && e.key !== "ArrowDown" && e.key !== "ArrowRight") return;
                      e.preventDefault();
                      nudgeMachine(m.id, back ? -1 : 1);
                    }}
                  >
                    <GripIcon />
                  </button>
                  <ConnLamp
                    status={STATE_LAMP[state]}
                    busy={busy !== null}
                    label={busy ? `${lampText} — ${busyLabel(busy)}` : lampText}
                  />
                  {/* The name is the shortcut to the machine's System Monitor,
                      the same dialog the expanded row's button opens. */}
                  <button
                    type="button"
                    className="vpn-indicator-config machines-name-btn"
                    title={`${targetLabel(m)}\n${stateTip}\n${t("machines.systemMonitorTitle")}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openMonitor({ id: m.id, user: m.user, host: m.host, port: m.port, label: m.label });
                    }}
                  >
                    {name}
                  </button>
                  {/* The HPC tag, on the row itself — the whole point of a tag
                      that switches off background work is being able to see, at a
                      glance over the machine list, which machines it is off for. */}
                  {hpc && (
                    <span className="hpc-badge" title={t("machines.hpcBadgeTitle")}>
                      HPC
                    </span>
                  )}
                  {/* The word the grey dot can't say. Only for the states a lamp
                      colour leaves ambiguous, so a connected row stays clean and
                      a long list stays scannable. Wearing `.hpc-badge`'s pill
                      shape deliberately: this change owns no CSS, and the extra
                      `machines-state-badge is-<state>` classes are the seam a
                      per-state tint can be hung on later. */}
                  {badge && (
                    <span
                      className={`hpc-badge machines-state-badge is-${state}`}
                      title={stateTip}
                    >
                      {t(badge)}
                    </span>
                  )}
                  <button
                    type="button"
                    className="machines-row-expand-btn"
                    aria-label={t(expandedIds.has(m.id) ? "machines.hideDetailsAria" : "machines.showDetailsAria")}
                    aria-expanded={expandedIds.has(m.id)}
                    title={t(expandedIds.has(m.id) ? "machines.hideDetailsTitle" : "machines.showDetailsTitle")}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleExpanded(m.id);
                    }}
                  >
                    {expandedIds.has(m.id) ? "▾" : "▸"}
                  </button>
                  {rowActions}
                </div>
                {/* Why the row says what it says — shown as soon as anything
                    fails, not only once the user opens Retry. This is what tells
                    apart a stale saved password from an unknown host key from the
                    host simply being off the network, none of which a colour says
                    on its own (see `stores/remote/globalMachines`' `errors`). No longer
                    gated on `error`: the same map now also carries a failed
                    *probe*'s reason (an unreachable row that can explain itself)
                    and `setAutoConnect`'s "auto-connect not saved: …", which used
                    to be nothing but a toggle springing silently back. Also still
                    the only place an auto-connect failure at launch explains
                    itself — `autoConnect` never opens a modal. */}
                {/* CPU and GPU utilization, right on the row — only for a
                    machine read in Detailed mode (see `showsUtilization`). */}
                {util && !rowFormOpen && (
                  <div className="machines-util" aria-label={t("machines.utilAria", { machine: name })}>
                    <UtilBar
                      label={t("machines.utilCpu")}
                      pct={util.cpu}
                      title={t("machines.utilCpuTitle", { pct: String(Math.round(util.cpu)) })}
                    />
                    {util.gpu !== null && (
                      <UtilBar
                        label={t("machines.utilGpu")}
                        pct={util.gpu}
                        title={t("machines.utilGpuTitle", { pct: String(Math.round(util.gpu)) })}
                      />
                    )}
                    <UntestedTag id="machines.utilAria" />
                  </div>
                )}
                {rowError && !rowFormOpen && (
                  <div className="vpn-indicator-error machines-row-error">{rowError}</div>
                )}
                {/* The machine connection a saved runtime's tunnels ride. */}
                {!rowFormOpen && <MachineRuntimeConnection machineId={m.id} label={name} />}
                {expandedIds.has(m.id) && (
                  <>
                    <div className="vpn-indicator-holders">{targetLabel(m)}</div>
                    <button
                      type="button"
                      className="vpn-indicator-connect machines-monitor-btn"
                      title={t("machines.systemMonitorTitle")}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMonitor({ id: m.id, user: m.user, host: m.host, port: m.port, label: m.label });
                      }}
                    >
                      {t("machines.systemMonitor")}
                    </button>
                    <label className="vpn-indicator-auto" title={t("machines.autoConnectTitle")}>
                      <Toggle
                        // The EFFECTIVE value, not the stored flag. A tagged
                        // machine is never in the launch/VPN-up sweep whatever
                        // `auto_connect` says (`stores/remote/globalMachines`'
                        // `autoConnect` filters it out), so rendering a stored
                        // `true` showed it armed-and-frozen: a promise the app
                        // does not keep, on a control disabled from clearing it.
                        checked={m.auto_connect === true && !hpc}
                        onChange={(e) => void setAutoConnect(m.id, e.target.checked)}
                        size="sm"
                        disabled={hpc}
                      />
                      <span>
                        {t("machines.autoConnectLabel")}
                        {hpc && (
                          <span className="machines-auto-blocked">
                            {" "}
                            {t("machines.autoBlockedHpc")}
                          </span>
                        )}
                        <UntestedTag id="machinesIndicator.8" />
                      </span>
                    </label>
                    {/* Where the tag is set for a machine already in the list. The
                        login form has the same tick, so a cluster can be tagged as
                        it is added; this is for one that is already here — and it
                        is per machine, because that is the only scope at which the
                        question ("is this a shared cluster?") has an answer. */}
                    <label className="vpn-indicator-auto" title={t("machines.hpcToggleTitle")}>
                      <Toggle
                        checked={hpc}
                        onChange={(e) => toggleHpc(m, e.target.checked)}
                        size="sm"
                      />
                      <span>
                        {t("machines.hpcToggleLabel")}
                        <UntestedTag id="machinesIndicator.9" />
                      </span>
                    </label>
                  </>
                )}
                {renderRowForm(m)}
              </div>
            );
          })}
            </>
          )}
    </>
  );

  if (isView) {
    // The view's toolbar: Add machine, and a ⋯ for what acts on the whole list.
    const viewTools: MenuEntry[] = [
      { key: "import", label: t("machines.import"), title: t("machines.importTitle"), run: () => void startImport() },
      {
        key: "export",
        label: t("machines.export"),
        title: t("machines.exportTitle"),
        disabled: machines.length === 0,
        run: startExport,
      },
      ...(machines.length > 0
        ? [
            {
              key: "retryAll",
              label: t("machines.retryAllAria"),
              title: t("machines.retryAllTitle"),
              disabled: retryAllBusy,
              separatorBefore: true,
              run: () => void runRetryAll(),
            },
          ]
        : []),
      ...(connectedCount > 0
        ? [{ key: "disconnectAll", label: t("machines.disconnectAllAria"), danger: true, run: () => setDisconnectAllArm(true) }]
        : []),
      {
        key: "usage",
        label: t("machines.usageAria"),
        title: t("machines.usageTitle"),
        separatorBefore: machines.length === 0,
        run: () => openUsage(),
      },
    ];
    const actions = (
      <>
        <button type="button" className="btn-primary machines-add-btn" onClick={() => setAdding(true)} disabled={adding}>
          <PlusIcon />
          {t("machines.addMachine")}
        </button>
        <button
          type="button"
          className="settings-btn icon"
          aria-haspopup="menu"
          aria-label={t("machinesView.toolsAria")}
          onClick={(e) => {
            if (toolsMenu) return setToolsMenu(null);
            const r = e.currentTarget.getBoundingClientRect();
            setToolsMenu({ x: r.left, y: r.bottom + 4 });
          }}
        >
          <MoreIcon />
        </button>
        {toolsMenu && <EntryMenu x={toolsMenu.x} y={toolsMenu.y} entries={viewTools} onClose={() => setToolsMenu(null)} />}
      </>
    );
    return (
      <MachinesViewFrame actions={actions}>
        {ioMode !== "idle" && <div className="machines-view-form">{renderBody()}</div>}
        {ioMode === "idle" && adding && <div className="machines-view-form">{addControls}</div>}
        {machines.length > 0 && disconnectAllArm && <div className="machines-view-form">{disconnectAllConfirm}</div>}
        <MachinesViewList build={buildViewRow} loading={!machinesLoaded} />
      </MachinesViewFrame>
    );
  }

  return (
    <div
      ref={anchorRef}
      className="global-apps-menu header-status-menu-anchor no-drag"
      onMouseEnter={revealOnRest}
      onMouseLeave={scheduleClose}
    >
      <button
        type="button"
        className="global-apps-menu-btn machines-indicator-btn"
        aria-label={t("machines.ariaLabel")}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        // No native `title` on this button, nor on its lamps (`tooltip={false}`):
        // the tooltip, a long sentence and every machine's name, is a GTK window
        // under the resting pointer, and a pointer leaving the button straight
        // down crossed it unseen, so the list stayed up 2–3 s. The list itself is
        // the explanation; the sentence stays for screen readers.
        aria-description={t("machines.triggerTitle")}
        // A click opens the Machines view — the Models button's
        // pattern (`layout/LocalModelMenu`): hover is the glance, click is the
        // room. The dropdown goes with the click rather than staying up over
        // the window it just raised. Focus alone still reveals the dropdown,
        // the keyboard's way to the glance.
        onClick={() => {
          window.clearTimeout(closeTimer.current);
          closeMenu(MENU_ID);
          // A click while the view is up closes the window (the other header
          // apps' toggle).
          if (isViewShown("machines")) useRootOverlayStore.getState().close();
          else useRootOverlayStore.getState().openView("machines");
        }}
        onFocus={reveal}
      >
        <span className="header-conn-lamps">
          {lampGroups.map((g) => (
            <span key={g.lamp} className="conn-lamp-count">
              <ConnLamp status={g.lamp} busy={g.working.length > 0} label={lampLabel(g)} tooltip={false} />
              {g.machines.length > 1 && (
                <span className="conn-lamp-count-num">{g.machines.length}</span>
              )}
            </span>
          ))}
        </span>
        <MachinesGlyph className="header-status-glyph" />
      </button>
      {menuOpen && (
        <div className="tab-new-menu vpn-indicator-menu machines-indicator-menu" role="menu">
          {/* Pinned title: stays put while the region below it scrolls, so the
              scrollbar starts beneath the header (unified `.menu-scroll-region`
              shape). Keeping it OUT of the scroller also spares the accent rail /
              rounded top from the native scrollbar running over them. */}
          <div className="tab-new-menu-group-label vpn-indicator-title">
            <span>{t("machines.groupLabel")}</span>
            {/* The door to the overlay, for a pointer that came in by hover
                and would otherwise not know a click on the button opens it. */}
            <button
              type="button"
              className="machines-open-overlay"
              aria-label={t("machines.openOverlayAria")}
              title={t("machines.openOverlayTitle")}
              onClick={() => {
                closeMenu(MENU_ID);
                useRootOverlayStore.getState().openView("machines");
              }}
            >
              ⤢
            </button>
            <button
              type="button"
              className="vpn-indicator-close"
              aria-label={t("common.close")}
              title={t("common.close")}
              onClick={() => closeMenu(MENU_ID)}
            >
              <CloseIcon />
            </button>
          </div>
          <div className="menu-scroll-region">
            {renderBody()}
          </div>
        </div>
      )}
    </div>
  );
}
