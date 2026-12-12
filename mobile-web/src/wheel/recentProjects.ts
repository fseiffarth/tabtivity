/**
 * The projects this phone was last in, newest first, each with the tab that was
 * open there: the project wheel's order, and where it lands. Kept like
 * `lastPlace.ts`: opaque ids only, checked again by the host before use, so
 * the list can outlive the lock.
 */
import { storageKey } from "../../../src/lib/brand";
import { readJson, writeJson, type JsonStorage } from "../../../src/lib/persist";

const KEY = storageKey("mobile.recentProjects");
/** More than the ring holds, so a project that is idle for a while keeps its tab. */
export const RECENT_CAP = 24;

export interface RecentProject { id: string; tab?: string }

const validId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 512;

export function parseRecent(value: unknown): RecentProject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { id, tab } = entry as Partial<RecentProject>;
    return validId(id) ? [validId(tab) ? { id, tab } : { id }] : [];
  }).slice(0, RECENT_CAP);
}

/** Pure: `recent` with this visit in front. A visit to the project's own
 * screen names no tab and keeps the one remembered. */
export function withVisit(recent: readonly RecentProject[], id: string, tab?: string): RecentProject[] {
  const kept = tab ?? recent.find((entry) => entry.id === id)?.tab;
  return [kept ? { id, tab: kept } : { id }, ...recent.filter((entry) => entry.id !== id)].slice(0, RECENT_CAP);
}

export function readRecentProjects(storage?: JsonStorage): RecentProject[] {
  return readJson(KEY, parseRecent, [], storage);
}

export function noteProjectVisit(id: string, tab?: string, storage?: JsonStorage): void {
  writeJson(KEY, withVisit(readRecentProjects(storage), id, tab), storage);
}

/** Part of `forgetDeviceData`. */
export function forgetRecentProjects(storage?: JsonStorage): void {
  writeJson(KEY, undefined, storage);
}
