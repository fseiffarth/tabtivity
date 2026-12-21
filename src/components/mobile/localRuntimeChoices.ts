import { invoke } from "@tauri-apps/api/core";
import type { LocalRuntimeInfo, ProjectEntry, RuntimeAnswer } from "../../types";
import { listLocalDrivers, type LocalDriverInfo } from "../../lib/agents/localDrivers";
import { isKnownKind, knownOf, listLocalRuntimes, listRuntimeModels, runtimeErrorCode } from "../../lib/agents/localRuntimes";
import { otherRuntimesOn } from "../../lib/agents/otherRuntimes";
import { VIBE_DRIVER_ID } from "../../lib/agents/runtimeOpen";
import type { RuntimeTarget } from "../../lib/agents/localTabSpec";
import { isLocalModelsOnly, runtimeModelsOffered } from "../../lib/projects/localModelsOnly";
import { modelRefOk } from "../../lib/mobileLocalModels";

/**
 * The phone's ＋ sheet on a saved local runtime besides Ollama
 * (`docs/local_runtimes_plan.md`, Phase 5): per runtime that is up, one group —
 * the model its agents would drive and the agents — read the way the desktop's
 * "Open with …" reads them (`list_local_drivers` for that runtime and model).
 * A start is built by the one local-model builder (`lib/agents/localTabSpec`)
 * with the runtime object, so the load-before-launch rule and the backend's
 * driver gating are the desktop's.
 *
 * Which model: the one in memory (the first by name when several are), else the
 * first listed by name. There is no "tabs model" for a runtime as there is for
 * Ollama, and the phone's own list can load another one first. Only ids, names
 * and codes leave here: never an address, a path or a backend's text.
 */

/** One runtime's reading may take this long before it is left out of the sheet. */
const GROUP_READ_MS = 6_000;

/** An agent the group offers: `driver` is the `list_local_drivers` id (`vibe` is Mistral). */
export interface RuntimeAgentChoice {
  id: string;
  label: string;
  caution: boolean;
  driver: string;
  /** The phone's code for why it cannot start here; absent when it can. */
  why?: string;
}

/** What a group is made of, and the bits a start needs. */
export interface RuntimeGroup {
  info: LocalRuntimeInfo;
  /** Absent when the project takes no other runtime. */
  model: string;
  /** Whether the model is in memory now; null when the runtime cannot say. */
  resident: boolean | null;
  load: RuntimeAnswer<null> | null;
  locked: boolean;
  agents: RuntimeAgentChoice[];
}

/** The codes the phone words for a withheld agent; anything else reads `unavailable`. */
const PASSED_WHY = new Set(["not_installed", "needs_chat_api", "needs_responses_api", "needs_messages_api", "model_lacks_tools"]);
/** Never to be started on a runtime however it is set up: the phone does not list them. */
const STRUCTURAL_WHY = new Set(["not_offered_on_runtime", "not_wired_yet"]);

/** A driver row's reason as the phone's code. */
export function agentWhy(reason: string | undefined): string {
  if (!reason) return "unavailable";
  if (PASSED_WHY.has(reason)) return reason;
  const code = runtimeErrorCode(reason);
  if (code === "not_running") return "not_running";
  if (code === "local_runtime_listener_refused") return "refused";
  return "unavailable";
}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (reason: unknown) => { clearTimeout(timer); reject(reason); },
    );
  });
}

/** The rows in the desktop's order: light-harness agents, Mistral, the heavy
 *  ones; then the ones that cannot start here, each with its reason. A driver
 *  that is never offered on a runtime is left out. */
function agentRows(rows: readonly LocalDriverInfo[]): Omit<RuntimeAgentChoice, "id">[] {
  const row = (d: LocalDriverInfo): Omit<RuntimeAgentChoice, "id"> => ({
    label: d.id === VIBE_DRIVER_ID ? "Mistral" : d.label,
    caution: d.heavy_harness,
    driver: d.id,
    ...(d.available ? {} : { why: agentWhy(d.reason) }),
  });
  const offered = rows.filter((d) => d.available || !STRUCTURAL_WHY.has(d.reason ?? ""));
  const can = offered.filter((d) => d.available);
  return [
    ...can.filter((d) => !d.heavy_harness && d.id !== VIBE_DRIVER_ID).map(row),
    ...can.filter((d) => d.id === VIBE_DRIVER_ID).map(row),
    ...can.filter((d) => d.heavy_harness && d.id !== VIBE_DRIVER_ID).map(row),
    ...offered.filter((d) => !d.available).map(row),
  ];
}

/** The group for one saved runtime in `project`'s scope, or null when it has
 *  nothing to offer: not dialable, down, or no model listed. A locked project
 *  gets the group without a model, and the runtime is never dialled. */
export async function readRuntimeGroup(
  info: LocalRuntimeInfo,
  project: Pick<ProjectEntry, "agent_privacy"> | undefined,
): Promise<RuntimeGroup | null> {
  if (!runtimeModelsOffered(isLocalModelsOnly(project))) {
    return { info, model: "", resident: null, load: null, locked: true, agents: [] };
  }
  if (info.status !== "ok") return null;
  try {
    return await within(readOpen(info), GROUP_READ_MS);
  } catch {
    return null;
  }
}

async function readOpen(info: LocalRuntimeInfo): Promise<RuntimeGroup | null> {
  const list = await listRuntimeModels(info.id);
  const names = (knownOf(list.models) ?? []).map((row) => row.id).filter(modelRefOk).sort((a, b) => a.localeCompare(b));
  if (names.length === 0) return null;
  const resident = knownOf(list.resident);
  const model = (resident && names.find((name) => resident.includes(name))) || names[0];
  const drivers = await listLocalDrivers(model, info.id).catch(() => []);
  const rows = agentRows(drivers);
  if (rows.length === 0) return null;
  const agents = await Promise.all(rows.map(async (row) => ({
    ...row,
    // The same `agent` domain as the Ollama rows, apart from them by the runtime.
    id: await invoke<string>("mobile_opaque_id", { domain: "agent", value: `local:${info.id}:${row.driver}` }),
  })));
  return { info, model, resident: resident ? resident.includes(model) : null, load: list.load ?? null, locked: false, agents };
}

/** The saved runtimes; none while they are switched off (`otherRuntimes`), or where the command refuses or fails. */
export async function savedRuntimeList(): Promise<LocalRuntimeInfo[]> {
  if (!otherRuntimesOn()) return [];
  try {
    const rows = await listLocalRuntimes();
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** Every saved runtime's group for the ＋ sheet, in the desktop's order. */
export async function readRuntimeGroups(project: Pick<ProjectEntry, "agent_privacy"> | undefined): Promise<RuntimeGroup[]> {
  const saved = await savedRuntimeList();
  const groups = await Promise.all(saved.map((info) => readRuntimeGroup(info, project)));
  return groups.filter((group): group is RuntimeGroup => group !== null);
}

/** What the sheet is told about one group (`MobileRuntimeLaunch`). */
export function publicGroup(group: RuntimeGroup) {
  return {
    id: group.info.id,
    label: group.info.label ?? "",
    kind: isKnownKind(group.info.kind) ? group.info.kind : "other",
    ...(group.locked ? { blocked: "locked" as const } : {}),
    model: group.model,
    ready: group.resident !== false,
    agents: group.agents.map(({ id, label, caution, why }) => ({ id, label, caution, ...(why ? { why } : {}) })),
  };
}

/** The runtime object `localLaunchTabSpec` / `vibeLocalTabSpec` take. */
export function runtimeTarget(group: RuntimeGroup, label: string): RuntimeTarget {
  return { id: group.info.id, label, resident: group.resident, load: group.load };
}
