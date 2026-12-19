import { useCallback, useEffect, useRef, useState } from "react";
import type { RemoteRuntimeHost, RuntimeLastListing, RuntimeMachine, RuntimeModel } from "../../types";
import type { TranslationKey } from "../../lib/i18n";
import { listLocalDrivers, type LocalDriverInfo } from "../../lib/agents/localDrivers";
import {
  driverReasonKey,
  errorKey,
  machineOf,
  NOT_INSTALLED,
  rootExcludedEntry,
  runtimeErrorCode,
  runtimeSection,
  type RuntimeListing,
} from "../../lib/agents/localRuntimes";
import type { RuntimeTarget } from "../../lib/agents/localTabSpec";
import { useOtherRuntimes } from "../../lib/agents/otherRuntimes";
import {
  hostDriverRows,
  hostMatchOf,
  openModelOnHost,
  openModelOnRuntime,
  projectHostRuntimes,
  TUNNEL_DECLINED,
} from "../../lib/agents/runtimeOpen";
import type { ProjectHostRuntime } from "../../lib/agents/localRuntimes";
import { isHostModelDriver } from "../../lib/agents/localTabSpec";
import { tellRuntimeRefusal } from "../../lib/agents/runtimeTunnelConfirm";
import { useRuntimeDialogsStore } from "../../stores/runtimeDialogs";
import { TAB_ACCENT } from "../../lib/tabs/newTabItems";
import { ROOT_SCOPE } from "../../lib/terminal/ptyId";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { useModelsOverlayStore } from "../../stores/modelsOverlay";
import { useSettingsStore } from "../../stores/settings";
import type { TabEntry } from "../../stores/tabs";
import { runtimeLabel } from "../models/RuntimeModelRows";
import type { AddMenuEntry, AddMenuGroup } from "./AddTabMenuList";

/**
 * The "+" menus' groups for the saved runtimes besides Ollama (LM Studio,
 * llama.cpp, Lemonade, an OpenAI-compatible address): the sibling of
 * `localModelGroup`, shared by the main bar (`TabBar`) and `NewTabMenu`.
 *
 * One group per runtime, titled with its name. Model first, then agent: a
 * model row opens a fly-out of the agents that `list_local_drivers` lists for
 * that runtime and model (read when the fly-out opens, as "Open with" reads
 * them), an agent that cannot drive it disabled with its reason. A pick goes
 * through `lib/agents/runtimeOpen` `openModelOnRuntime`, the funnel "Open with"
 * uses. A runtime that does not answer is one row that opens its tab in the
 * Models view.
 *
 * `runtimeModelMenuGroups` builds from what it is given — the runtime's name,
 * an optional second part of the title and a listing — and fetches nothing, so
 * a runtime whose listing comes from elsewhere (a remembered one) feeds it the
 * same way. `useRuntimeModelGroups` feeds it the runtimes on this computer
 * (listed as the menu opens) and the runtimes on a connected machine that have
 * listed once (`host.lastListing`, nothing dialled; the pick opens the tunnel
 * through `readyHostRuntime`), then the "Find models on <machine>" rows
 * (`findMachineGroup`).
 */

type TFn = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** Model rows a group shows while the search box is empty; past it, a door to
 *  the Models view (a typed search still finds every model). */
export const RUNTIME_MODEL_CAP = 6;

/** One runtime as a group is built from. */
export interface RuntimeGroupSource {
  /** The saved runtime's id (`list_local_runtimes`): what a pick names. */
  id: string;
  /** The runtime's name: the group's title, and the name its tabs carry. */
  name: string;
  /** A second part of the title, for a runtime on another machine: the group
   *  reads "<name> · <where>". Absent for a runtime on this computer. */
  where?: string;
  /** The saved kind; `openai_compat` cautions that it is not verified local. */
  kind?: string;
  /** What its listing said, or null while the first one is on its way. */
  listing: RuntimeListing | null;
}

/** The agents for one model: the rows, `failed` when the list could not be
 *  read, null while it is being read. */
export type RuntimeAgents = LocalDriverInfo[] | "failed" | null;

/** The key of one agent row of one model of one runtime (the pick's state). */
export function runtimePickKey(runtimeId: string, model: string, driver: string): string {
  return `${runtimeId}/${model}/${driver}`;
}

/** The pick key's driver part of an "on <machine>" row (`runtimePickKey`). */
export function hostPickDriver(driver: string): string {
  return `${driver}@host`;
}

/** The runtime target a pick opens on: in memory or not, and whether it can load. */
export function runtimeTargetOf(source: RuntimeGroupSource, model: string): RuntimeTarget {
  const listing = source.listing?.state === "up" ? source.listing : null;
  return {
    id: source.id,
    label: source.name,
    resident: listing?.resident ? listing.resident.includes(model) : null,
    load: listing?.load ?? null,
  };
}

/** The sentence a failed listing reads as: its error worded, else a plain "could not be read". */
function failedSentence(error: unknown, t: TFn): string {
  const key = errorKey(error);
  return key ? t(key) : t("localRuntime.err.unknown");
}

export function runtimeModelMenuGroups(opts: {
  runtimes: RuntimeGroupSource[];
  /** The agents for a model of a runtime, as last read (`RuntimeAgents`). */
  agentsFor: (runtimeId: string, model: string) => RuntimeAgents;
  /** A model's fly-out opened: read its agents. */
  onOpenModel: (runtimeId: string, model: string) => void;
  onPick: (source: RuntimeGroupSource, model: RuntimeModel, driver: LocalDriverInfo) => void;
  /** The door into the runtime's tab of the Models view. Absent (a popout,
   *  which has no Models view): no door, every model listed, and the "Not
   *  running" row is shown but does nothing. */
  onManage?: (runtimeId: string) => void;
  /** The pick being opened (`runtimePickKey`): its row says so, the others wait. */
  opening?: string | null;
  /** The last pick's refusal, worded, under its row. */
  refused?: { key: string; text: string } | null;
  /** The project host a runtime is on, when the scope is a remote project on
   *  the runtime's machine: its fly-outs then offer "<agent> on <machine>"
   *  first (part 2 step 2c). Absent or null: only the start from here. */
  hostOf?: (runtimeId: string) => { hostId: string; machine: string } | null;
  /** A pick of an "on <machine>" row. */
  onPickHost?: (source: RuntimeGroupSource, model: RuntimeModel, driver: LocalDriverInfo, hostId: string) => void;
  /** False where a tab cannot run on this computer (a project that lives only
   *  on its host): only the "on <machine>" rows. Default true. */
  hereOffered?: boolean;
  t: TFn;
}): AddMenuGroup[] {
  const { t, onManage } = opts;
  const color = TAB_ACCENT["local_agent"];

  const agentRows = (source: RuntimeGroupSource, model: RuntimeModel): AddMenuEntry[] => {
    const agents = opts.agentsFor(source.id, model.id);
    if (agents === null || agents === "failed") {
      return [{
        key: "__agents__",
        label: agents === null ? t("localRuntime.open.checking") : t("localRuntime.open.listFailed"),
        color: "var(--text-muted)",
        disabled: true,
        onPick: () => {},
      }];
    }
    const why = (d: LocalDriverInfo): string | undefined => {
      if (d.available) return undefined;
      const reasonKey = driverReasonKey(d.reason ?? "");
      return reasonKey ? t(reasonKey, { agent: d.label, model: model.id }) : d.reason ?? undefined;
    };
    const row = (d: LocalDriverInfo, entryKey: string, label: string, onPick: () => void): AddMenuEntry => {
      const key = runtimePickKey(source.id, model.id, entryKey);
      return {
        key: entryKey,
        label: opts.opening === key ? t("localRuntime.open.opening") : label,
        color,
        disabled: !d.available || !!opts.opening,
        caution: d.available && d.heavy_harness ? t("newTabMenu.localDriverHeavyHarness", { agent: d.label }) : undefined,
        note: why(d) ?? (opts.refused?.key === key ? opts.refused.text : undefined),
        onPick,
      };
    };
    // On the runtime's own machine first (U4), when the project's host is it.
    const host = opts.hostOf?.(source.id) ?? null;
    const onHost = host
      ? hostDriverRows(agents).map((d): AddMenuEntry => ({
          ...row(d, hostPickDriver(d.id), t("localRuntime.onHost.row", { agent: d.label, machine: host.machine }), () =>
            opts.onPickHost?.(source, model, d, host.hostId),
          ),
          untested: "localRuntime.onHost",
        }))
      : [];
    // Then here, through the tunnel; an agent not installed here is not offered (U20).
    const here =
      opts.hereOffered === false
        ? []
        : agents
            .filter((d) => d.reason !== NOT_INSTALLED)
            .map((d) =>
              row(d, d.id, host ? t("localRuntime.onHost.here", { agent: d.label }) : d.label, () => opts.onPick(source, model, d)),
            );
    const rows = [...onHost, ...here];
    if (rows.length > 0) return rows;
    return [{
      key: "__no_agents__",
      label: t("localRuntime.newTab.noAgents", { runtime: source.name }),
      color: "var(--text-muted)",
      disabled: !onManage,
      onPick: () => onManage?.(source.id),
    }];
  };

  return opts.runtimes.map((source): AddMenuGroup => {
    // "<name> models", and the machine for a runtime on another one (U19).
    const group = {
      id: `runtime:${source.id}`,
      label: source.where
        ? t("localRuntime.newTab.groupModelsWhere", { runtime: source.name, where: source.where })
        : t("localRuntime.newTab.groupModels", { runtime: source.name }),
      untested: "localRuntime.newTab" as const,
    };
    const door = (key: string, label: string, dot: string): AddMenuEntry => ({
      key,
      label,
      dot,
      color: "var(--text-muted)",
      disabled: !onManage,
      onPick: () => onManage?.(source.id),
    });
    const listing = source.listing;
    if (!listing) return { ...group, entries: [], hint: t("localRuntime.newTab.listing") };
    if (listing.state === "down") return { ...group, entries: [door("__not_running__", t("localRuntime.newTab.notRunning"), "⏻")] };
    if (listing.state === "failed") return { ...group, entries: [door("__failed__", failedSentence(listing.error, t), "⏻")] };
    if (listing.models.length === 0) return { ...group, entries: [], hint: t("localRuntime.noModels") };

    // What is in memory first: it answers without a load.
    const inMemory = new Set(listing.resident ?? []);
    const models = [...listing.models.filter((m) => inMemory.has(m.id)), ...listing.models.filter((m) => !inMemory.has(m.id))];
    const unverified = source.kind === "openai_compat" ? t("localRuntime.notVerifiedLocalTitle") : undefined;
    const rows = models.map((m): AddMenuEntry => ({
      key: `model:${m.id}`,
      label: m.id,
      dot: inMemory.has(m.id) ? "●" : "◇",
      color,
      caution: unverified,
      moreTitle: t("localRuntime.openWithTitle", { model: m.id }),
      moreEntries: agentRows(source, m),
      onOpenMore: () => opts.onOpenModel(source.id, m.id),
      onPick: () => {},
    }));
    if (!onManage || rows.length <= RUNTIME_MODEL_CAP) return { ...group, entries: rows };
    return {
      ...group,
      entries: rows,
      compactEntries: [
        ...rows.slice(0, RUNTIME_MODEL_CAP),
        door("__all_models__", t("localRuntime.newTab.allModels", { count: rows.length, runtime: source.name }), "…"),
      ],
    };
  });
}

/**
 * The runtime groups of a "+" menu for the runtimes on this computer. While
 * `active` (the menu is open) it re-reads the saved runtimes and lists each
 * one's models into the store; the groups paint at once from the session's
 * last listing and fill in. Nothing when `offered` is false: a Local models
 * only project, a remote-only or VM project (no runtime tab starts there).
 */
export function useRuntimeModelGroups(opts: {
  scope: string;
  active: boolean;
  offered: boolean;
  /** The folder the tab starts in (the menu's launch folder). */
  cwd: string;
  /** Add the tab the way this menu adds its others. */
  add: (spec: Omit<TabEntry, "key">) => void;
  /** Close the menu (after a pick has opened). */
  onClose: () => void;
  /** Absent: the door into the Models view opens it in this window. Null: no
   *  door (a popout, which has no Models view). */
  onManage?: ((runtimeId: string) => void) | null;
  /** Offer the runtimes on a connected machine and the "Find models on
   *  <machine>" rows (default true). A popout passes false: it has no host for
   *  the first-forward question or the Find dialog. */
  hostRuntimes?: boolean;
  /** False for a project that lives only on its host (`isHostPinned`): no tab
   *  of it runs here, so only the runtimes on its host show, with only their
   *  "on <machine>" rows, and no Find rows. Default true. */
  hereOffered?: boolean;
  t: TFn;
}): AddMenuGroup[] {
  const { scope, active, offered, t } = opts;
  const runtimesOn = useOtherRuntimes();
  const on = active && offered && runtimesOn;
  const withHosts = opts.hostRuntimes !== false;
  const hereOffered = opts.hereOffered !== false;
  const runtimes = useLocalRuntimesStore((s) => s.runtimes);
  const listings = useLocalRuntimesStore((s) => s.listings);
  const hosts = useLocalRuntimesStore((s) => s.hosts);
  const rootExcluded = useSettingsStore((s) => (scope === ROOT_SCOPE ? s.settings?.root_excluded_models : undefined));
  const [agents, setAgents] = useState<Record<string, LocalDriverInfo[] | "failed">>({});
  const [opening, setOpening] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ key: string; text: string } | null>(null);
  // The saved runtimes on this project's hosts (`runtime_hosts_for_project`).
  const [onHosts, setOnHosts] = useState<ProjectHostRuntime[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The models whose agents this opening has asked for.
  const read = useRef(new Set<string>());

  // Each opening: the saved list, then every dialable runtime's models. Never
  // awaited by the menu — it paints from what the store has.
  useEffect(() => {
    if (!on) return;
    read.current = new Set();
    setAgents({});
    setOpening(null);
    setRefused(null);
    const store = useLocalRuntimesStore.getState();
    void store.refresh().then(() => {
      const now = useLocalRuntimesStore.getState();
      // A runtime on a connected machine is never dialled from here: its group
      // is its remembered listing, and the pick is the gesture.
      // Where no tab runs here, a runtime on this computer is never asked either.
      if (hereOffered) for (const r of now.runtimes) if (r.status === "ok" && !r.host) void now.listModels(r.id);
    });
    // The machines (registries and the pool, nothing dialled), for the Find rows.
    if (withHosts) void store.refreshHosts();
    // The runtimes on this project's own hosts, for the "on <machine>" rows.
    let live = true;
    setOnHosts([]);
    if (withHosts) {
      void projectHostRuntimes(scope).then((rows) => {
        if (live) setOnHosts(rows);
      });
    }
    return () => {
      live = false;
    };
  }, [on, withHosts, hereOffered, scope]);

  // The agents of one model, read when its fly-out opens (once per opening).
  const onOpenModel = useCallback((runtimeId: string, model: string) => {
    const key = `${runtimeId}/${model}`;
    if (read.current.has(key)) return;
    read.current.add(key);
    void Promise.resolve()
      .then(() => listLocalDrivers(model, runtimeId))
      .then(
        (rows) => {
          if (alive.current) setAgents((prev) => ({ ...prev, [key]: Array.isArray(rows) ? rows : [] }));
        },
        () => {
          if (alive.current) setAgents((prev) => ({ ...prev, [key]: "failed" }));
        },
      );
  }, []);

  if (!on) return [];

  // A runtime is "on" the project when its machine is one of the project's
  // hosts and it is a runtime on a connected machine (`host`).
  const hostOf = (runtimeId: string): { hostId: string; machine: string } | null => {
    const match = hostMatchOf(onHosts, runtimeId);
    const runtime = match ? runtimes.find((r) => r.id === runtimeId) : undefined;
    return match && runtime?.host ? { hostId: match.hostId, machine: runtime.host.label } : null;
  };

  const sources: RuntimeGroupSource[] = runtimes.flatMap((r): RuntimeGroupSource[] => {
    // Where no tab runs here, only a runtime on the project's own host.
    if (!hereOffered && !hostOf(r.id)) return [];
    const name = runtimeLabel(r, t);
    // A runtime on a connected machine: a group only once it has listed, from
    // that listing, titled with its machine.
    if (r.host && !(withHosts && r.host.lastListing)) return [];
    // A record that is never dialled (an unsupported kind, an invalid one)
    // reads as its problem.
    let listing: RuntimeListing | null = r.host
      ? hostListing(r.host.lastListing!)
      : r.status === "ok"
        ? listings[r.id] ?? null
        : { state: "failed", error: r.problem ?? "local_runtime_invalid" };
    // The root console leaves out the models switched off there.
    if (listing?.state === "up" && rootExcluded?.length) {
      const off = new Set(rootExcluded);
      listing = { ...listing, models: listing.models.filter((m) => !off.has(rootExcludedEntry(r.id, m.id))) };
    }
    return [{ id: r.id, name, kind: r.kind, listing, ...(r.host ? { where: r.host.label } : {}) }];
  });
  const hostBound = new Set(runtimes.filter((r) => r.host).map((r) => r.id));

  const onManage =
    opts.onManage === null
      ? undefined
      : opts.onManage ??
        ((runtimeId: string) => {
          opts.onClose();
          useModelsOverlayStore.getState().openOverlay(runtimeSection(runtimeId));
        });

  const pick = (source: RuntimeGroupSource, model: RuntimeModel, d: LocalDriverInfo) => {
    if (opening) return;
    const key = runtimePickKey(source.id, model.id, d.id);
    const remote = hostBound.has(source.id);
    // A runtime on a connected machine may ask the first-forward question and
    // open a tunnel before the tab: the menu closes now, and a refusal is told
    // by the window's runtime dialogs host instead of under the row.
    if (remote) opts.onClose();
    else {
      setOpening(key);
      setRefused(null);
    }
    openModelOnRuntime({
      scope,
      runtime: runtimeTargetOf(source, model.id),
      driver: d.id,
      driverLabel: d.label,
      model: model.id,
      cwd: opts.cwd,
      add: opts.add,
    }).then(
      () => {
        if (remote) return;
        if (alive.current) setOpening(null);
        opts.onClose();
      },
      (err: unknown) => {
        const k = errorKey(err);
        const text = k ? t(k) : runtimeErrorCode(err);
        if (remote) {
          // The user's own no needs no message.
          if (runtimeErrorCode(err) !== TUNNEL_DECLINED) tellRuntimeRefusal(text);
          return;
        }
        if (!alive.current) return;
        setOpening(null);
        setRefused({ key, text });
      },
    );
  };

  // On the runtime's machine: nothing is forwarded, so nothing asks; the tab
  // is added at once.
  const pickHost = (source: RuntimeGroupSource, model: RuntimeModel, d: LocalDriverInfo, hostId: string) => {
    if (opening || !isHostModelDriver(d.id)) return;
    openModelOnHost({
      scope,
      runtimeId: source.id,
      hostId,
      driver: d.id,
      driverLabel: d.label,
      model: model.id,
      cwd: opts.cwd,
      add: opts.add,
    });
    opts.onClose();
  };

  const groups = runtimeModelMenuGroups({
    runtimes: sources,
    agentsFor: (runtimeId, model) => {
      const rows = agents[`${runtimeId}/${model}`] ?? null;
      return hostBound.has(runtimeId) ? pickableBeforeTunnel(rows) : rows;
    },
    onOpenModel,
    onPick: pick,
    onManage,
    opening,
    refused,
    hostOf,
    onPickHost: pickHost,
    hereOffered,
    t,
  });
  if (!withHosts || !hereOffered) return groups;
  const find = findMachineGroup({
    hosts,
    onFind: (host, machine) => {
      opts.onClose();
      useRuntimeDialogsStore.getState().openFind({ machine, label: host.label, scope });
    },
    onAddDialog: () => {
      opts.onClose();
      useModelsOverlayStore.getState().openAddRuntime();
    },
    t,
  });
  return find ? [...groups, find] : groups;
}

/** A remembered listing as a group's listing: nothing in memory is known. */
export function hostListing(last: RuntimeLastListing): RuntimeListing {
  return {
    state: "up",
    models: last.models.map((m) => ({ id: m.id, size: null, contextLength: m.contextLength ?? null })),
    resident: null,
    load: null,
  };
}

/** The verdicts a runtime on a connected machine gives while its tunnel is
 *  down: every agent unavailable for that one reason. The pick opens the
 *  tunnel, and the launch then checks the agent against the server for real,
 *  so those rows stay pickable; any other reason still withholds. */
const BEFORE_TUNNEL = new Set(["local_runtime_tunnel_down", "local_runtime_host_disconnected"]);

export function pickableBeforeTunnel(rows: RuntimeAgents): RuntimeAgents {
  if (!Array.isArray(rows)) return rows;
  return rows.map((d) => (!d.available && BEFORE_TUNNEL.has(d.reason ?? "") ? { ...d, available: true, reason: undefined } : d));
}

/** More than this many machines to search collapse into one row. */
export const FIND_ROW_CAP = 3;

/**
 * The "Find models on <machine>" rows (U17): one per connected machine that no
 * saved runtime names yet; past {@link FIND_ROW_CAP}, one row that opens the
 * Add dialog. Null when there is none. Nothing is asked of a machine here: the
 * row's click is the gesture.
 */
export function findMachineGroup(opts: {
  hosts: RemoteRuntimeHost[];
  onFind: (host: RemoteRuntimeHost, machine: RuntimeMachine) => void;
  onAddDialog: () => void;
  t: TFn;
}): AddMenuGroup | null {
  const { t } = opts;
  const open = opts.hosts.flatMap((h) => {
    const machine = h.connected && !h.hasRuntime ? machineOf(h) : null;
    return machine ? [{ host: h, machine }] : [];
  });
  if (open.length === 0) return null;
  const color = TAB_ACCENT["local_agent"];
  const entries: AddMenuEntry[] =
    open.length > FIND_ROW_CAP
      ? [{ key: "__find_any__", label: t("localRuntime.findOnMachine.many"), dot: "⌕", color, untested: "localRuntime.findOnMachine", onPick: opts.onAddDialog }]
      : open.map(({ host, machine }) => ({
          key: `find:${host.source}:${host.machineId ?? `${host.projectId}/${host.hostId ?? ""}`}`,
          label: t("localRuntime.findOnMachine.row", { machine: host.label }),
          dot: "⌕",
          color,
          untested: "localRuntime.findOnMachine" as const,
          onPick: () => opts.onFind(host, machine),
        }));
  return { id: "runtime:find", label: t("localRuntime.findOnMachine.group"), entries };
}
