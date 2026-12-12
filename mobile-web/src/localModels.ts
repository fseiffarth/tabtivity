/**
 * The Local models sheet's pure half: ordering, what a loaded model's
 * placement and keep-alive say, how often the list is read, and the Home
 * row's caption. The sheet (`screens/LocalModelsSheet.tsx`) renders these;
 * nothing here talks to the host.
 */
import type { LocalModelList, LocalModelRow, LocalRuntimeModelRow, LocalRuntimeRow } from "./api";
import type { TranslationKey } from "../../src/lib/i18n";

/** Read again this soon while something is moving — a load, a start, or a
 * request of the phone's own still on its way. */
export const FAST_POLL = 2_500;
/** And this often otherwise, while the sheet is open. */
export const SLOW_POLL = 10_000;

const STATE_RANK: Record<LocalModelRow["state"], number> = { loaded: 0, loading: 1, failed: 2, idle: 2 };

/** Loaded models first, then loading ones, then the rest — each by name. */
export function sortModels(models: readonly LocalModelRow[]): LocalModelRow[] {
  return [...models].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.name.localeCompare(b.name));
}

export type Placement = { key: "onGpu" } | { key: "partGpu"; pct: number } | { key: "onCpu" };

/** Where a loaded model sits. Null when it is not loaded or a reading is
 * missing: an absent size is unknown, not "on the CPU". */
export function placementKey(row: LocalModelRow): Placement | null {
  if (row.state !== "loaded" || row.vram === undefined || !row.loaded_size) return null;
  if (row.vram >= row.loaded_size) return { key: "onGpu" };
  if (row.vram === 0) return { key: "onCpu" };
  const pct = Math.min(99, Math.max(1, Math.round((row.vram / row.loaded_size) * 100)));
  return { key: "partGpu", pct };
}

export type KeepAlive = { key: "pinned" } | { key: "expires"; minutes: number };

/** How long a loaded model stays: pinned (`keep_alive: -1`), or the minutes
 * left, rounded up so a model never reads "0 min" while still resident. */
export function keepAliveKey(row: LocalModelRow): KeepAlive | null {
  if (row.state !== "loaded") return null;
  if (row.pinned) return { key: "pinned" };
  if (typeof row.expires_in !== "number") return null;
  return { key: "expires", minutes: Math.max(1, Math.ceil(row.expires_in / 60)) };
}

/** How long to wait before reading the list again. */
export function pollDelay(list: LocalModelList | null, inFlight: boolean): number {
  if (inFlight) return FAST_POLL;
  if (!list) return SLOW_POLL;
  const loading = list.server === "starting"
    || list.models.some((model) => model.state === "loading")
    || (list.runtimes ?? []).some((runtime) => runtime.models.some((model) => model.state === "loading"));
  return loading ? FAST_POLL : SLOW_POLL;
}

const RUNTIME_STATE_RANK: Record<LocalRuntimeModelRow["state"], number> = { loaded: 0, loading: 1, failed: 2, idle: 2, unknown: 2 };

/** A runtime's models: in memory first, then loading ones, then the rest — each by name. */
export function sortRuntimeModels(models: readonly LocalRuntimeModelRow[]): LocalRuntimeModelRow[] {
  return [...models].sort((a, b) => RUNTIME_STATE_RANK[a.state] - RUNTIME_STATE_RANK[b.state] || a.name.localeCompare(b.name));
}

/** The runtimes the phone lists: the desktop's saved ones, in its order. */
export function runtimesOf(list: LocalModelList | null): readonly LocalRuntimeRow[] {
  return list?.runtimes ?? [];
}

/** Models in memory across the runtimes that are up. */
export function runtimeLoadedCount(list: LocalModelList | null): number {
  return runtimesOf(list).reduce((sum, runtime) => sum + runtime.models.filter((model) => model.state === "loaded").length, 0);
}

/** The desktop's models in memory right now, by name (cloud ones are never
 * loaded): what Home's header pill and the row's caption name. Empty for a
 * server that is not running. */
export function loadedNames(list: LocalModelList | null): string[] {
  if (!list || list.server !== "running") return [];
  return sortModels(list.models).filter((model) => model.state === "loaded" && !model.remote).map((model) => model.name);
}

/** A model's name as the phone shows it: without Ollama's default `:latest`. */
export function shortModelName(name: string): string {
  return name.endsWith(":latest") ? name.slice(0, -":latest".length) : name;
}

export type Summary =
  | { key: "runtimesOnly"; runtimes: number; loaded: number }
  | { key: "summary"; loaded: number; installed: number }
  | { key: "summaryNamed"; names: string[]; installed: number }
  | { key: "serverStopped" | "starting" | "unreachable" | "notInstalled" };

/** The Home row's caption for a list. */
export function summary(list: LocalModelList): Summary {
  // Ollama is not here but runtimes are: the row is about them.
  if (list.server === "not_installed" && runtimesOf(list).length > 0) {
    return { key: "runtimesOnly", runtimes: runtimesOf(list).length, loaded: runtimeLoadedCount(list) };
  }
  switch (list.server) {
    case "running": {
      const names = loadedNames(list);
      return names.length > 0
        ? { key: "summaryNamed", names, installed: list.models.length }
        : { key: "summary", loaded: 0, installed: list.models.length };
    }
    case "starting": return { key: "starting" };
    case "stopped": return { key: "serverStopped" };
    case "not_installed": return { key: "notInstalled" };
    default: return { key: "unreachable" };
  }
}

const RUNTIME_KINDS: readonly string[] = ["llama_server", "lmstudio", "lemonade", "omlx", "openai_compat"];

/** The i18n key of a runtime kind's name (a kind this build does not know reads "Unsupported runtime"). */
export function runtimeKindKey(kind: string): TranslationKey {
  return (RUNTIME_KINDS.includes(kind) ? `localRuntime.kind.${kind}` : "localRuntime.kind.unknown") as TranslationKey;
}

/** A runtime's name as the phone shows it: the user's own label, else its kind's name. */
export function runtimeName(runtime: { label: string; kind: string }, t: (key: TranslationKey) => string): string {
  return runtime.label || t(runtimeKindKey(runtime.kind));
}
