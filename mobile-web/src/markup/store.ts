/**
 * Where a markup layer waits between strokes: the phone's own IndexedDB,
 * never the desktop (`docs/done/mobile_pdf_markup_plan.md` §2.7). Handwriting is
 * many points, and Safari allows `localStorage` only a few MB for the whole
 * app. One record per source; saved as each stroke ends, so a closed app or
 * a reload loses at most the stroke in progress. A Submit keeps the record:
 * its marks move to the layer's `sent` side (`docs/done/pdf_markup_rounds_plan.md`
 * §2.1), and the record goes only once neither side has a mark.
 *
 * Every access may fail — a private window, evicted or blocked storage — and
 * then the layer still works, unsaved, and the view says so: every function
 * here resolves rather than throws.
 */

import { hasSent, isEmpty, isLayer, LIMITS, SENT_LIMITS, within, type Layer } from "./layer";
import { LEGACY_NAMES, NAMES } from "../../../src/lib/brand";
import { adoptLegacyDatabase, databaseHost, databasePort } from "../../../src/lib/brandMigration";

/** What a layer was drawn against: the file's size and modified time. A
 * different file under the same name is told apart by them. */
export type Fingerprint = { size: number; modified: number };
/** `past`: the undo steps before `layer`, oldest first, so reopening the file
 * can still undo (`MAX_STORED_UNDO`; redo is never kept). Absent from records
 * written before it. */
export type StoredLayer = { layer: Layer; fingerprint: Fingerprint; saved: number; past?: Layer[] };

/** How many undo steps a record keeps. The steps share their marks with the
 * layer and each other, which IndexedDB's structured clone stores once, so
 * they cost little more than the marks a step changed. */
export const MAX_STORED_UNDO = 20;

/** The record store behind the functions below — IndexedDB in the app, a
 * map or a broken one in tests. */
export interface LayerBackend {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Every record. Optional: only the app's own store is ever emptied whole. */
  clear?(): Promise<void>;
  /** The keys from `from` up to, not including, `to`. Optional: only the
   * app's own store is ever searched (`layerKeys`). */
  keys?(from: string, to: string): Promise<IDBValidKey[]>;
}

const DB = NAMES.mobileMarkupDb;
/** The database an older build of the phone app kept unsaved markup in. */
const LEGACY_DB = LEGACY_NAMES.mobileMarkupDb;
const STORE = "layers";

function promised<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  // Unsaved markup an older build stored under the app's old name is copied
  // over once, before the database is first used.
  database ??= (
    LEGACY_DB === DB
      ? openCurrent()
      : adoptLegacyDatabase(databaseHost(indexedDB), LEGACY_DB, DB, async () => databasePort(await openCurrent()))
          .catch(() => undefined)
          .then(openCurrent)
  ).catch((error: unknown) => {
    database = null;
    throw error;
  });
  return database;
}

function openCurrent(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("blocked"));
  });
}

/** The app's backend: one object store in its own database. */
export const indexedDbBackend: LayerBackend = {
  async get(key) {
    return promised((await open()).transaction(STORE).objectStore(STORE).get(key));
  },
  async put(key, value) {
    await promised((await open()).transaction(STORE, "readwrite").objectStore(STORE).put(value, key));
  },
  async delete(key) {
    await promised((await open()).transaction(STORE, "readwrite").objectStore(STORE).delete(key));
  },
  async clear() {
    await promised((await open()).transaction(STORE, "readwrite").objectStore(STORE).clear());
  },
  async keys(from, to) {
    return promised((await open()).transaction(STORE).objectStore(STORE).getAllKeys(IDBKeyRange.bound(from, to, false, true)));
  },
};

/** What **Annotate**'s layer key adds to the file's own: its remarks are
 * kept apart from the agent's marks, and never make a card. */
export const REMARKS_KEY = "#remarks";
/** The same for **Black out**'s areas. */
export const REDACT_KEY = "#redact";

/** The record key: the project and the file, as the phone names them. A file
 * browser token is sealed afresh with every listing, so a project file is
 * keyed by its folder trail and name instead — a key that never leaves the
 * phone. */
export function layerKey(projectId: string, source: { files: string } | { outbox: string }): string {
  return "files" in source ? `${projectId}:files:${source.files}` : `${projectId}:outbox:${source.outbox}`;
}

export { SENT_LIMITS };

/** Every layer key of `projectId` — each a file with marks, unsent or sent,
 * since a layer with neither is never stored (`saveLayer`); empty when the
 * storage could not be read. */
export async function layerKeys(projectId: string, backend: LayerBackend = indexedDbBackend): Promise<string[]> {
  try {
    // `;` follows `:` in code-unit order, so this range is the `<id>:` keys.
    const keys = await backend.keys?.(`${projectId}:`, `${projectId};`);
    return (keys ?? []).filter((key): key is string => typeof key === "string");
  } catch {
    return [];
  }
}

/** Whether a layer is one the desktop would accept — never store one it
 * would refuse at Submit. The sent marks never go out again and are never
 * trimmed (only the reader erases them), so they get a looser bound of their
 * own (`SENT_LIMITS`) that only keeps the record finite. The sent side's
 * round log (`SentLayer.log`) is not counted: `markSent` already trims it to
 * `SENT_LIMITS`, and its marks are mostly the sent side's own objects, which
 * IndexedDB's structured clone stores once — so it can never fail a save. */
export function withinLimits(layer: Layer): boolean {
  // Layers are never changed in place: an undo step checked once, when it
  // was the layer saved, is not counted again on every later save.
  let verdict = checkedLimits.get(layer);
  if (verdict === undefined) {
    verdict = within(layer.pages, LIMITS) && within(layer.sent?.pages ?? {}, SENT_LIMITS);
    checkedLimits.set(layer, verdict);
  }
  return verdict;
}
const checkedLimits = new WeakMap<Layer, boolean>();

/** A stored value as a layer: whole; without its round log when only that
 * is unreadable (its ticks then show no badge); or — when its `sent` side is
 * unreadable — its unsent marks alone, which matter more. */
function readLayer(value: unknown): Layer | null {
  if (isLayer(value)) return value;
  const sent = value && typeof value === "object" ? (value as { sent?: unknown }).sent : undefined;
  if (sent && typeof sent === "object" && "log" in sent) {
    const unlogged = { ...(value as object), sent: { pages: (sent as { pages?: unknown }).pages, rounds: (sent as { rounds?: unknown }).rounds } };
    if (isLayer(unlogged)) return unlogged;
  }
  const pages = value && typeof value === "object" ? (value as { pages?: unknown }).pages : undefined;
  const unsent = { pages };
  return isLayer(unsent) ? unsent : null;
}

/** The saved layer, `null` when there is none, or `"unavailable"` when the
 * storage could not be read at all. Its undo steps come back as far as they
 * read (`readLayer` each); an unreadable one is dropped, never the layer. */
export async function loadLayer(key: string, backend: LayerBackend = indexedDbBackend): Promise<StoredLayer | null | "unavailable"> {
  let value: unknown;
  try {
    value = await backend.get(key);
  } catch {
    return "unavailable";
  }
  if (!value || typeof value !== "object") return null;
  const { fingerprint, saved } = value as Partial<StoredLayer>;
  const layer = readLayer((value as { layer?: unknown }).layer);
  if (!layer || !fingerprint || typeof fingerprint.size !== "number" || typeof fingerprint.modified !== "number") return null;
  const stored: StoredLayer = { layer, fingerprint: { size: fingerprint.size, modified: fingerprint.modified }, saved: typeof saved === "number" ? saved : 0 };
  const kept = (value as { past?: unknown }).past;
  if (Array.isArray(kept)) {
    const past = kept.slice(-MAX_STORED_UNDO).map(readLayer).filter((step): step is Layer => step !== null);
    if (past.length) stored.past = past;
  }
  return stored;
}

/** Saves the layer, with the last `MAX_STORED_UNDO` of `past` (the
 * history's undo steps, oldest first — a step the desktop would refuse is
 * left out); `false` when it could not be. A layer with no mark on either
 * side is a removal, so a cleared file leaves nothing behind — its undo steps
 * with it — but one holding only sent marks (just after a Submit) is kept. */
export async function saveLayer(
  key: string,
  layer: Layer,
  fingerprint: Fingerprint,
  backend: LayerBackend = indexedDbBackend,
  past?: readonly Layer[],
): Promise<boolean> {
  if (!withinLimits(layer)) return false;
  try {
    const steps = (past ?? []).slice(-MAX_STORED_UNDO).filter(withinLimits);
    const record: StoredLayer = { layer, fingerprint, saved: Date.now() };
    if (steps.length) record.past = steps;
    if (isEmpty(layer) && !hasSent(layer)) await backend.delete(key);
    else await backend.put(key, record);
    return true;
  } catch {
    return false;
  }
}

export async function clearLayer(key: string, backend: LayerBackend = indexedDbBackend): Promise<boolean> {
  try {
    await backend.delete(key);
    return true;
  } catch {
    return false;
  }
}

/** Every saved layer, unsent marks and the PDF's words in them, gone — this
 * device was unpaired (`forgetDeviceData`). `false` when the storage would
 * not say. */
export async function forgetLayers(backend: LayerBackend = indexedDbBackend): Promise<boolean> {
  try {
    await backend.clear?.();
    return backend.clear !== undefined;
  } catch {
    return false;
  }
}

/** Moves the record from `from` to `to`, stamped with `to`'s file — a Reload
 * that switched to a newer copy of the file (an outbox leaf). `false` when
 * the storage failed; nothing stored under `from` is a success. */
export async function moveLayer(from: string, to: string, fingerprint: Fingerprint, backend: LayerBackend = indexedDbBackend): Promise<boolean> {
  if (from === to) return true;
  const stored = await loadLayer(from, backend);
  if (stored === "unavailable") return false;
  if (!stored) return true;
  if (!(await saveLayer(to, stored.layer, fingerprint, backend, stored.past))) return false;
  return clearLayer(from, backend);
}

/** Whether two fingerprints name different versions of a file. */
export function fingerprintChanged(a: Fingerprint, b: Fingerprint): boolean {
  return a.size !== b.size || a.modified !== b.modified;
}

/** Whether the file changed since its layer was drawn. */
export function stale(stored: StoredLayer, current: Fingerprint): boolean {
  return fingerprintChanged(stored.fingerprint, current);
}
