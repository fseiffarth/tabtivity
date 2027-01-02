/**
 * The view-local half of markup storage, in this device's own IndexedDB.
 * The marks themselves live in the project's markup object
 * (`docs/markup_objects_plan.md`, `object.ts` / `sync.ts`); what stays here:
 *
 * - **the undo cache** (`loadUndo` / `saveUndo`): a view's undo steps for a
 *   markup, `{ rev, past }` under `markup:<id>`, used only while `rev` is
 *   still the object's (decision 12) — a change from elsewhere ends them;
 * - **the pending draft** (`loadPending` / `savePending`, `pendingKey`): what
 *   a write could not save yet (no link), with the object it was made on,
 *   replayed by `MarkupSync.replay` on the next reachable save — drawing
 *   offline never loses ink;
 * - **the legacy records** (`layerKey`, `loadLayer`, …) until adopted into
 *   the object once (`adoptLegacyLayer`, §7), and the phone's own Annotate
 *   (`REMARKS_KEY`) and Black out (`REDACT_KEY`) layers, which stay local.
 *
 * The legacy record's story, as it was:
 *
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

import { hasSent, isEmpty, isLayer, LIMITS, SENT_LIMITS, within, type Layer, type Mark, type PageLayer } from "./layer";
import type { MarkupSync, UnsavedDraft } from "./sync";
import type { MarkupKind } from "./object";
import { parseModelView } from "../../../shared/model3d/view";
import { sameMarkValue } from "./wire";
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

/** What a read-modify-write on one record decided: store `put`, or delete. */
export type LayerWrite = { put: unknown } | { delete: true };

/** The record store behind the functions below — IndexedDB in the app, a
 * map or a broken one in tests. A write resolves once it is durable (the
 * transaction completed) and rejects when it was not. */
export interface LayerBackend {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Reads the record and writes what `decide` answers in the same
   * transaction (`decide` runs synchronously and answers `null` to leave the
   * record alone), so no other writer slips in between: the check behind
   * `saveLayer`'s refusal of a blind overwrite. Optional: a backend without it
   * is read and then written. Resolves with what `decide` answered. */
  update?(key: string, decide: (current: unknown) => LayerWrite | null): Promise<LayerWrite | null>;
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

/** Resolves once `transaction` is durable, rejects when it aborted or failed
 * (a write is not saved because its request succeeded: a quota error or a
 * closed database still aborts the transaction after it). */
function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("aborted"));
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
    request.onsuccess = () => {
      const db = request.result;
      // The browser closes a database it evicts or upgrades: the next call
      // must open a new connection, not use a dead one.
      const forget = () => {
        database = null;
      };
      db.onclose = forget;
      db.onversionchange = () => {
        forget();
        db.close();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("blocked"));
  });
}

/** `run` on the open database; once more on a fresh connection when the
 * first one was closed under it (`InvalidStateError`). */
async function withDatabase<T>(run: (db: IDBDatabase) => Promise<T>): Promise<T> {
  try {
    return await run(await open());
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "InvalidStateError") throw error;
    database = null;
    return run(await open());
  }
}

/** The app's backend: one object store in its own database. */
export const indexedDbBackend: LayerBackend = {
  async get(key) {
    return withDatabase((db) => promised(db.transaction(STORE).objectStore(STORE).get(key)));
  },
  async put(key, value) {
    await withDatabase((db) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.objectStore(STORE).put(value, key);
      return finished(transaction);
    });
  },
  async delete(key) {
    await withDatabase((db) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.objectStore(STORE).delete(key);
      return finished(transaction);
    });
  },
  async update(key, decide) {
    return withDatabase((db) => {
      const transaction = db.transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      let done: LayerWrite | null = null;
      const read = store.get(key);
      read.onsuccess = () => {
        try {
          done = decide(read.result);
        } catch {
          transaction.abort();
          return;
        }
        if (!done) return;
        if ("put" in done) store.put(done.put, key);
        else store.delete(key);
      };
      return finished(transaction).then(() => done);
    });
  },
  async clear() {
    await withDatabase((db) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.objectStore(STORE).clear();
      return finished(transaction);
    });
  },
  async keys(from, to) {
    return withDatabase((db) => promised(db.transaction(STORE).objectStore(STORE).getAllKeys(IDBKeyRange.bound(from, to, false, true))));
  },
};

/** What **Remarks**' layer key adds to the file's own: its remarks are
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

/** Every layer key of `projectId` that holds a layer with marks, unsent or
 * sent — a record left empty only to keep its undo steps (Clear all, kept for
 * a week) is no markup and makes no card. Empty when the storage could not be
 * read; a record that cannot be read is skipped. */
export async function layerKeys(projectId: string, backend: LayerBackend = indexedDbBackend): Promise<string[]> {
  try {
    // `;` follows `:` in code-unit order, so this range is the `<id>:` keys.
    const keys = ((await backend.keys?.(`${projectId}:`, `${projectId};`)) ?? []).filter((key): key is string => typeof key === "string");
    const holds = await Promise.all(keys.map(async (key) => {
      try {
        const value = await backend.get(key);
        const layer = value && typeof value === "object" ? readLayer((value as { layer?: unknown }).layer) : null;
        return layer !== null && (!isEmpty(layer) || hasSent(layer));
      } catch {
        return false;
      }
    }));
    return keys.filter((_, i) => holds[i]);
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

/** How long an emptied layer's record is kept for its undo steps (Clear all
 * stays undoable): a week; `loadLayer` finds an older one gone. */
export const EMPTY_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** A stored value as a record this build reads, or `null`: unreadable, or an
 * emptied layer (nothing on either side) older than `EMPTY_KEPT_MS`. Its undo
 * steps come back as far as they read (`readLayer` each); an unreadable one is
 * dropped, never the layer. */
function parseStored(value: unknown, now: number): StoredLayer | null {
  if (!value || typeof value !== "object") return null;
  const { fingerprint, saved } = value as Partial<StoredLayer>;
  const layer = readLayer((value as { layer?: unknown }).layer);
  if (!layer || !fingerprint || typeof fingerprint.size !== "number" || typeof fingerprint.modified !== "number") return null;
  const stamp = typeof saved === "number" ? saved : 0;
  if (isEmpty(layer) && !hasSent(layer) && now - stamp > EMPTY_KEPT_MS) return null;
  const stored: StoredLayer = { layer, fingerprint: { size: fingerprint.size, modified: fingerprint.modified }, saved: stamp };
  const kept = (value as { past?: unknown }).past;
  if (Array.isArray(kept)) {
    const past = kept.slice(-MAX_STORED_UNDO).map(readLayer).filter((step): step is Layer => step !== null);
    if (past.length) stored.past = past;
  }
  return stored;
}

/** The saved layer, `null` when there is none, or `"unavailable"` when the
 * storage could not be read at all. A record whose layer is empty is one kept
 * for its undo steps and is gone after `EMPTY_KEPT_MS`. */
export async function loadLayer(key: string, backend: LayerBackend = indexedDbBackend, now = Date.now()): Promise<StoredLayer | null | "unavailable"> {
  let value: unknown;
  try {
    value = await backend.get(key);
  } catch {
    return "unavailable";
  }
  return parseStored(value, now);
}

/** What the view last saw of a key's record, to hand back to `saveLayer`: the
 * record's `saved` stamp, or `null` when the key had none. */
export type SaveStamp = number | null;

/** The stamp `saveLayer` takes after a `loadLayer`: the loaded record's, `null`
 * for a key with no record, and `undefined` when the load came back
 * `"unavailable` — a view with no stamp has not seen the record and must not
 * save over it: saving stays off for that key until a load succeeds. */
export function stampOf(loaded: StoredLayer | null | "unavailable"): SaveStamp | undefined {
  if (loaded === "unavailable") return undefined;
  return loaded ? loaded.saved : null;
}

/** What a checked `saveLayer` did. `saved`: written (or, for a layer with
 * nothing in it, removed — its `stamp` then `null`); keep `stamp` for the next
 * save. `newer`: another view saved this key after the one the caller saw, and
 * nothing was written — `stored` is what is there now, to show instead.
 * `failed`: nothing was written; `limits` the layer is past the desktop's
 * ceilings, `storage` the storage said no. */
export type SaveResult =
  | { status: "saved"; stamp: SaveStamp }
  | { status: "newer"; stored: StoredLayer }
  | { status: "failed"; reason: "limits" | "storage" };

async function writeLayer(
  key: string,
  layer: Layer,
  fingerprint: Fingerprint,
  backend: LayerBackend,
  past: readonly Layer[] | undefined,
  seen: SaveStamp | undefined,
): Promise<SaveResult> {
  if (!withinLimits(layer)) return { status: "failed", reason: "limits" };
  try {
    const steps = (past ?? []).slice(-MAX_STORED_UNDO).filter(withinLimits);
    // Nothing on either side and nothing to undo: the record goes. An emptied
    // layer that still has undo steps keeps its record (Clear all stays
    // undoable); `loadLayer` drops it after `EMPTY_KEPT_MS`.
    const removal = isEmpty(layer) && !hasSent(layer) && steps.length === 0;
    const now = Date.now();
    const stamp = seen === undefined ? now : Math.max(now, (seen ?? 0) + 1);
    let newer: StoredLayer | null = null;
    const decide = (current: unknown): LayerWrite | null => {
      if (seen !== undefined) {
        const there = parseStored(current, now);
        if (there && (seen === null || there.saved > seen)) {
          newer = there;
          return null;
        }
      }
      if (removal) return { delete: true };
      const record: StoredLayer = { layer, fingerprint, saved: stamp };
      if (steps.length) record.past = steps;
      return { put: record };
    };
    if (backend.update) await backend.update(key, decide);
    else {
      const write = decide(await backend.get(key));
      if (write && "put" in write) await backend.put(key, write.put);
      else if (write) await backend.delete(key);
    }
    return newer ? { status: "newer", stored: newer } : { status: "saved", stamp: removal ? null : stamp };
  } catch {
    return { status: "failed", reason: "storage" };
  }
}

/** Saves the layer, with the last `MAX_STORED_UNDO` of `past` (the
 * history's undo steps, oldest first — a step the desktop would refuse is
 * left out). A layer with no mark on either side and no undo step is a
 * removal, so a cleared file leaves nothing behind — but one holding only sent
 * marks (just after a Submit) is kept, and so is an emptied one with undo steps
 * (Clear all stays undoable).
 *
 * Without `seen`, as before: `true` when written, `false` when it could not be.
 *
 * With `seen` — the stamp of the record the view last saw (`stampOf` its load,
 * then each `saved` result's `stamp`) — the record is read inside the write's
 * own transaction and a newer one (another view's save of this key since) is
 * never overwritten: the answer is a `SaveResult`. A host whose load came back
 * `"unavailable"` has no stamp and does not call it at all. */
export async function saveLayer(key: string, layer: Layer, fingerprint: Fingerprint, backend?: LayerBackend, past?: readonly Layer[]): Promise<boolean>;
export async function saveLayer(key: string, layer: Layer, fingerprint: Fingerprint, backend: LayerBackend | undefined, past: readonly Layer[] | undefined, seen: SaveStamp): Promise<SaveResult>;
export async function saveLayer(
  key: string,
  layer: Layer,
  fingerprint: Fingerprint,
  backend: LayerBackend = indexedDbBackend,
  past?: readonly Layer[],
  seen?: SaveStamp,
): Promise<boolean | SaveResult> {
  const result = await writeLayer(key, layer, fingerprint, backend, past, seen);
  return seen === undefined ? result.status === "saved" : result;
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

// ── The undo cache (decision 12) ─────────────────────────────────────────

/** The undo cache's key for markup `id`. */
export function undoKey(id: string): string {
  return `markup:${id}`;
}

/** A view's undo steps for a markup, and the object's revision they were
 *  saved at. */
export type UndoCache = { rev: number; past: Layer[] };

/** The undo steps kept for markup `id` — only when they were saved at `rev`,
 *  the object's revision now (a change from elsewhere since ends them);
 *  `[]` otherwise, and when the storage cannot be read. An unreadable step is
 *  dropped, never the rest. */
export async function loadUndo(id: string, rev: number, backend: LayerBackend = indexedDbBackend): Promise<Layer[]> {
  try {
    const value = await backend.get(undoKey(id));
    if (!value || typeof value !== "object" || (value as { rev?: unknown }).rev !== rev) return [];
    const past = (value as { past?: unknown }).past;
    return Array.isArray(past) ? past.slice(-MAX_STORED_UNDO).map(readLayer).filter((step): step is Layer => step !== null) : [];
  } catch {
    return [];
  }
}

/** Keeps `past` (the last `MAX_STORED_UNDO`, steps within the limits) as
 *  markup `id`'s undo steps at revision `rev`; none left removes the entry.
 *  `false` when the storage said no. */
export async function saveUndo(id: string, rev: number, past: readonly Layer[], backend: LayerBackend = indexedDbBackend): Promise<boolean> {
  try {
    const steps = past.slice(-MAX_STORED_UNDO).filter(withinLimits);
    if (steps.length) await backend.put(undoKey(id), { rev, past: steps } satisfies UndoCache);
    else await backend.delete(undoKey(id));
    return true;
  } catch {
    return false;
  }
}

/** Markup `id`'s undo steps gone (it was finished). */
export async function clearUndo(id: string, backend: LayerBackend = indexedDbBackend): Promise<boolean> {
  return clearLayer(undoKey(id), backend);
}

// ── The pending draft (offline) ──────────────────────────────────────────

/** The pending draft's key: the project and the source as the host names
 *  them (`files:<…>` / `outbox:<leaf>` on the phone). */
export function pendingKey(projectId: string, source: string): string {
  return `pending:${projectId}:${source}`;
}

/** A stored draft as one this build reads, or null. */
function readPending(value: unknown): UnsavedDraft | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<UnsavedDraft>;
  const layer = readLayer(v.layer);
  const base = readLayer(v.base);
  if (!layer || !base) return null;
  const draft: UnsavedDraft = {
    layer,
    base,
    baseMessage: typeof v.baseMessage === "string" ? v.baseMessage : "",
    rev: typeof v.rev === "number" ? v.rev : null,
  };
  if (typeof v.message === "string") draft.message = v.message;
  if (v.fingerprint && typeof v.fingerprint.size === "number" && typeof v.fingerprint.modified === "number") draft.fingerprint = v.fingerprint;
  if (v.kind === "pdf" || v.kind === "image" || v.kind === "model" || v.kind === "text") draft.kind = v.kind;
  const view = parseModelView(v.view);
  if (view) draft.view = view;
  return draft;
}

/** The draft kept under `key`; null when there is none, `"unavailable"`
 *  when the storage could not be read. */
export async function loadPending(key: string, backend: LayerBackend = indexedDbBackend): Promise<UnsavedDraft | null | "unavailable"> {
  try {
    return readPending(await backend.get(key));
  } catch {
    return "unavailable";
  }
}

/** Keeps `draft` (`MarkupSync.unsaved()`) under `key`. `false` when it could
 *  not be: the view then says its marks are not saved. */
export async function savePending(key: string, draft: UnsavedDraft, backend: LayerBackend = indexedDbBackend): Promise<boolean> {
  if (!withinLimits(draft.layer)) return false;
  try {
    await backend.put(key, { ...draft, saved: Date.now() });
    return true;
  } catch {
    return false;
  }
}

/** The draft under `key` gone (it was saved). */
export async function clearPending(key: string, backend: LayerBackend = indexedDbBackend): Promise<boolean> {
  return clearLayer(key, backend);
}

// ── Adopting a legacy record into the object (§7) ────────────────────────

/** What a legacy layer adds to `object` (the object's layer, null when the
 *  file has none): with no object, the whole record — its sent side and log
 *  included; with one, the object plus the record's **unsent** marks not
 *  already on it, page by page (the record's sent side is dropped). `null`
 *  when it adds nothing. */
export function legacyAdoption(legacy: Layer, object: Layer | null): Layer | null {
  if (!object) return isEmpty(legacy) && !hasSent(legacy) ? null : legacy;
  let pages: Record<number, PageLayer> | null = null;
  for (const [key, page] of Object.entries(legacy.pages)) {
    const n = Number(key);
    const there = object.pages[n];
    const fresh = page.marks.filter((mark: Mark) => !there?.marks.some((other) => sameMarkValue(other, mark)));
    if (!fresh.length) continue;
    pages ??= { ...object.pages };
    pages[n] = there ? { size: there.size, marks: [...there.marks, ...fresh] } : { size: page.size, marks: fresh };
  }
  return pages ? { ...object, pages } : null;
}

/** How a legacy adoption went: nothing there (`none`), written into the
 *  object and the record deleted (`adopted`), nothing new so only the record
 *  deleted (`dropped`), or left alone (`kept`: unreadable storage, or the
 *  write did not go through — tried again next time, never lost). */
export type LegacyAdoption = "none" | "adopted" | "dropped" | "kept";

/**
 * Moves the legacy record under `key` into the object `sync` holds (call it
 * after `sync.load()`): `legacyAdoption`, one write through the queue, and
 * the record deleted only once the write went through. Remarks and Black out
 * records are never passed here. `fingerprint` and `kind` ride the write.
 */
export async function adoptLegacyLayer<F>(
  key: string,
  sync: MarkupSync<F>,
  extra: { kind?: MarkupKind; message?: string; fingerprint?: Fingerprint } = {},
  backend: LayerBackend = indexedDbBackend,
): Promise<{ result: LegacyAdoption; layer: Layer | null; past?: Layer[] }> {
  const stored = await loadLayer(key, backend);
  if (stored === "unavailable") return { result: "kept", layer: null };
  if (!stored) {
    // A key holding a value this build cannot read is no layer to adopt — and
    // not one to delete either: it is left for a later build.
    return { result: "none", layer: null };
  }
  await sync.flush();
  const object = sync.current();
  const target = legacyAdoption(stored.layer, object?.layer ?? null);
  if (!target) {
    return { result: (await clearLayer(key, backend)) ? "dropped" : "kept", layer: null };
  }
  sync.save({ layer: target, message: extra.message ?? object?.message, fingerprint: object ? undefined : extra.fingerprint ?? stored.fingerprint, kind: extra.kind });
  await sync.flush();
  if (sync.unsaved()) return { result: "kept", layer: null };
  // The record's undo steps come along while the object is just what it held.
  const past = target === stored.layer && stored.past?.length ? stored.past : undefined;
  return { result: (await clearLayer(key, backend)) ? "adopted" : "kept", layer: target, ...(past ? { past } : {}) };
}
