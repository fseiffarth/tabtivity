/**
 * The phone's offline files (`docs/mobile_offline_files_plan.md`): a sealed
 * copy of every file the viewer opened, readable with the desktop or server
 * down, behind the PIN and the lock's passkey together.
 *
 * Three stores. `key` holds the phone's key pair (`seal.ts`), its private
 * half wrapped under the PIN and the passkey's PRF output. `entries` holds
 * one small record per file: in the clear only an id (the SHA-256 of where
 * the file came from), a stamp (the same of its version), the phone's opaque
 * id of the project it belongs to (so a project the host stops listing takes
 * its files with it, `pruneOffline`), whether it came from the project's
 * files, its sealed size and when it was kept and last opened; its name, kind
 * and project name are in its sealed `meta`. `bodies` holds the sealed bytes
 * apart, so listing never reads them.
 *
 * Nothing is kept before there is a key pair, and a key pair needs the
 * passkey's PRF (made where the PIN and the passkey meet: lock set-up, or
 * This device → Offline files): a browser without it keeps nothing, never a
 * plaintext copy. A key pair from an older build (the PIN alone) is deleted
 * with every file it sealed the first time the store is touched
 * (`purgeLegacy`). Past `OFFLINE_BUDGET` the least recently opened go.
 * Unpairing drops everything (`forgetOffline`).
 */
import { storageDashKey } from "../../../src/lib/brand";
import { isMedia, MAX_INBOX_FILE, type ViewerScope } from "../api";
import { identityId, isSealedKeyPair, makeKeyPair, openPrivateKey, seal, sealJson, unseal, unsealJson, type Envelope, type PrfBinding, type SealedKeyPair } from "./seal";

/** All kept files together, sealed bytes. */
export const OFFLINE_BUDGET = 500 * 1024 * 1024;
/** One file at most: what the sealed PDF frame takes whole. */
export const MAX_OFFLINE_FILE = MAX_INBOX_FILE;

/** What a kept file says about itself once opened with the PIN. */
export interface OfflineMeta {
  name: string;
  /** The name it is shown and saved as (`sentName`). */
  shown: string;
  kind: string;
  size: number;
  modified: number;
  /** The project's name when the viewer knew it. */
  project?: string;
  /** Where it was opened from, for the markup layer's key. */
  scope: ViewerScope;
  /** What the online view keyed the file's markup layer by — the project
   * the marks are kept under and the folder trail — so marks made offline
   * sit where the online view finds them (`MarkupView` `keyFor`). */
  layerProject?: string;
  place?: string;
  folder?: string;
  /** The name it was sent as (`OutboxFile.original`). */
  original?: string;
}

/** One kept file as the offline list shows it. */
export interface OfflineItem extends OfflineMeta {
  id: string;
  keptAt: number;
  openedAt: number;
}

/** Whose file it is, in the clear: what `pruneOffline` asks the host about. */
export interface OfflineOwner {
  /** The phone's opaque id of the project (never the desktop's own). */
  project: string;
  /** Opened through the project's files (the "Project files on the phone"
   * switch), not sent by an agent or the phone. */
  files: boolean;
}

export interface OfflineEntry {
  id: string;
  stamp: string;
  /** `OfflineOwner.project`. */
  project: string;
  /** `OfflineOwner.files`, present only when true. */
  files?: true;
  bytes: number;
  keptAt: number;
  openedAt: number;
  meta: Envelope;
}

/** The storage under the store — IndexedDB in the app, maps in tests. */
export interface OfflineBackend {
  /** The stored key pair as it is — an older build's too, for `purgeLegacy`. */
  getKey(): Promise<unknown>;
  putKey(pair: SealedKeyPair): Promise<void>;
  entries(): Promise<OfflineEntry[]>;
  put(entry: OfflineEntry, body: Envelope): Promise<void>;
  touch(id: string, openedAt: number): Promise<void>;
  body(id: string): Promise<Envelope | undefined>;
  remove(ids: string[]): Promise<void>;
  /** Every file; the key pair stays. */
  clearFiles(): Promise<void>;
  /** Files and key pair. */
  clearAll(): Promise<void>;
}

/** Whether a file of this kind and size is kept at all: films and sound are
 * not (they stream, and the page plays no `blob:` media). */
export function keptKind(kind: string, size: number): boolean {
  return !isMedia(kind) && size > 0 && size <= MAX_OFFLINE_FILE;
}

/** The ids to drop so that `entries` fit `budget`, least recently opened
 * first, never `keep`. */
export function overBudget(entries: Pick<OfflineEntry, "id" | "bytes" | "openedAt">[], budget: number, keep?: string): string[] {
  let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const drop: string[] = [];
  for (const entry of [...entries].sort((a, b) => a.openedAt - b.openedAt)) {
    if (total <= budget) break;
    if (entry.id === keep) continue;
    drop.push(entry.id);
    total -= entry.bytes;
  }
  return drop;
}

function isQuota(error: unknown): boolean {
  return error instanceof DOMException && (error.name === "QuotaExceededError" || error.name === "UnknownError");
}

/** What the host says of a kept file's project at an online visit. */
export type ProjectCheck = "listed" | "gone" | "files_off" | "unknown";

export class OfflineStore {
  private persistAsked = false;
  private legacy: Promise<void> | null = null;

  constructor(private readonly backend: OfflineBackend, private readonly budget = OFFLINE_BUDGET, private readonly now = () => Date.now()) {}

  /**
   * Deletes what an older build kept under the PIN alone: a key pair that is
   * not this build's (version 2, PRF-bound) goes with every file, as do files
   * with no key pair at all. Once a page load; every other call waits for it,
   * so it never races a key pair being made.
   */
  purgeLegacy(): Promise<void> {
    this.legacy ??= (async () => {
      if (isSealedKeyPair(await this.backend.getKey())) return;
      await this.backend.clearAll();
    })().catch(() => { this.legacy = null; });
    return this.legacy;
  }

  private async pair(): Promise<SealedKeyPair | undefined> {
    await this.purgeLegacy();
    const pair = await this.backend.getKey();
    return isSealedKeyPair(pair) ? pair : undefined;
  }

  /** Whether files are kept: there is a key pair to seal to. */
  async ready(): Promise<boolean> {
    return !!await this.pair();
  }

  /** The passkey and PRF salt the key pair was wrapped with; null when there
   * is none yet. */
  async binding(): Promise<PrfBinding | null> {
    const pair = await this.pair();
    return pair ? { credentialId: pair.credentialId, prfSalt: pair.prfSalt } : null;
  }

  /** Makes the key pair where the PIN and the passkey's PRF output meet, if
   * there is none yet; one already there stays. */
  async ensureKey(pin: string, prf: Uint8Array, binding: PrfBinding): Promise<void> {
    if (await this.pair()) return;
    const pair = await makeKeyPair(pin, prf, binding);
    await this.backend.clearFiles();
    await this.backend.putKey(pair);
  }

  /** How many files are kept, and their sealed bytes. */
  async usage(): Promise<{ count: number; bytes: number }> {
    await this.purgeLegacy();
    const entries = await this.backend.entries();
    return { count: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.bytes, 0) };
  }

  /**
   * Keeps `bytes` as the file `identity` names (its source, never its
   * sealed token), under `owner`'s project. The same version again only
   * counts as opened; a new one replaces it. Returns whether it is kept now.
   * A file whose project is not known is not kept: nothing could take it
   * away again when the host stops listing it.
   */
  async keep(identity: string, meta: OfflineMeta, bytes: ArrayBuffer, owner: OfflineOwner): Promise<boolean> {
    if (!keptKind(meta.kind, bytes.byteLength) || !owner.project) return false;
    const pair = await this.pair();
    if (!pair) return false;
    const [id, stamp] = await Promise.all([identityId(identity), identityId(`${identity}@${meta.modified}-${meta.size}-${bytes.byteLength}`)]);
    const at = this.now();
    const entries = await this.backend.entries();
    const known = entries.find((entry) => entry.id === id);
    if (known?.stamp === stamp && known.project === owner.project) {
      await this.backend.touch(id, at);
      return true;
    }
    const [sealedMeta, body] = await Promise.all([sealJson(pair.publicJwk, meta), seal(pair.publicJwk, bytes)]);
    const entry: OfflineEntry = {
      id, stamp, project: owner.project, ...(owner.files ? { files: true as const } : {}),
      bytes: body.data.byteLength, keptAt: at, openedAt: at, meta: sealedMeta,
    };
    if (entry.bytes > this.budget) return false;
    const others = entries.filter((other) => other.id !== id);
    const drop = overBudget([...others, entry], this.budget, id);
    if (drop.length) await this.backend.remove(drop);
    try {
      await this.backend.put(entry, body);
    } catch (error) {
      // The browser's quota, not ours: make room once and try again.
      const left = others.filter((other) => !drop.includes(other.id)).sort((a, b) => a.openedAt - b.openedAt);
      if (!isQuota(error) || !left.length) return false;
      await this.backend.remove([left[0].id]);
      try { await this.backend.put(entry, body); } catch { return false; }
    }
    this.askPersist();
    return true;
  }

  /** Opens the kept files with `pin` and the passkey's `prf` output;
   * `WrongSecret` when either is not the one. */
  async open(pin: string, prf: Uint8Array): Promise<OfflineSession> {
    const pair = await this.pair();
    if (!pair) return new OfflineSession(this.backend, null, this.now);
    return new OfflineSession(this.backend, await openPrivateKey(pair, pin, prf), this.now);
  }

  /** The projects kept files belong to, each once. */
  async projects(): Promise<string[]> {
    await this.purgeLegacy();
    return [...new Set((await this.backend.entries()).map((entry) => entry.project))];
  }

  /** Drops `project`'s files — with `filesOnly`, those opened through its
   * project files only. Returns how many went. */
  async dropProject(project: string, filesOnly = false): Promise<number> {
    const ids = (await this.backend.entries())
      .filter((entry) => entry.project === project && (!filesOnly || entry.files))
      .map((entry) => entry.id);
    if (ids.length) await this.backend.remove(ids);
    return ids.length;
  }

  /** Every file, the key pair kept. */
  clearFiles(): Promise<void> {
    return this.backend.clearFiles();
  }

  /** Everything, the key pair too — this phone was unpaired, its lock set up
   * anew, or its passkey replaced. */
  forget(): Promise<void> {
    return this.backend.clearAll();
  }

  /** Asks the browser not to clear this site's storage under pressure, once
   * a visit; a refusal changes nothing. */
  private askPersist(): void {
    if (this.persistAsked) return;
    this.persistAsked = true;
    try { void navigator.storage?.persist?.().catch(() => {}); } catch { /* not offered */ }
  }
}

/**
 * At an online visit: asks the host about each project kept files belong to
 * (`check`), and drops the files of one it no longer lists to this phone, and
 * those opened through the project's files once its "Project files on the
 * phone" switch is off. An answer that is neither (offline, timed out) keeps
 * them for the next visit. Returns how many files went.
 */
export async function pruneOffline(store: OfflineStore, check: (project: string) => Promise<ProjectCheck>): Promise<number> {
  let dropped = 0;
  for (const project of await store.projects()) {
    const verdict = await check(project).catch((): ProjectCheck => "unknown");
    if (verdict === "gone") dropped += await store.dropProject(project);
    else if (verdict === "files_off") dropped += await store.dropProject(project, true);
  }
  return dropped;
}

/** The kept files, opened with the PIN and the passkey for one offline
 * visit. Holds the
 * private key in memory only; drop the session to forget it. */
export class OfflineSession {
  constructor(private readonly backend: OfflineBackend, private readonly key: CryptoKey | null, private readonly now: () => number) {}

  /** Newest opened first; a record that does not open is skipped. */
  async list(): Promise<OfflineItem[]> {
    const key = this.key;
    if (!key) return [];
    const entries = await this.backend.entries();
    const items = await Promise.all(entries.map(async (entry): Promise<OfflineItem | null> => {
      try {
        const meta = await unsealJson(key, entry.meta) as OfflineMeta;
        if (!meta || typeof meta.name !== "string" || typeof meta.kind !== "string") return null;
        return { ...meta, id: entry.id, keptAt: entry.keptAt, openedAt: entry.openedAt };
      } catch {
        return null;
      }
    }));
    return items.filter((item): item is OfflineItem => item !== null).sort((a, b) => b.openedAt - a.openedAt);
  }

  /** One file's bytes; `null` when it is gone or does not open. */
  async read(id: string): Promise<ArrayBuffer | null> {
    if (!this.key) return null;
    const body = await this.backend.body(id);
    if (!body) return null;
    try {
      const bytes = await unseal(this.key, body);
      await this.backend.touch(id, this.now()).catch(() => {});
      return bytes;
    } catch {
      return null;
    }
  }

  remove(id: string): Promise<void> {
    return this.backend.remove([id]);
  }

  removeAll(): Promise<void> {
    return this.backend.clearFiles();
  }
}

// --- IndexedDB ---------------------------------------------------------------

const DB = storageDashKey("offline-files");
const KEY = "key";
const ENTRIES = "entries";
const BODIES = "bodies";
const PAIR = "pair";

let database: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      for (const store of [KEY, ENTRIES, BODIES]) {
        if (!request.result.objectStoreNames.contains(store)) request.result.createObjectStore(store);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("blocked"));
  }).catch((error: unknown) => {
    database = null;
    throw error;
  });
  return database;
}

function promised<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function finished(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("aborted"));
  });
}

function isEntry(value: unknown): value is OfflineEntry {
  const entry = value as Partial<OfflineEntry> | null;
  return !!entry && typeof entry.id === "string" && typeof entry.stamp === "string" && typeof entry.bytes === "number"
    && typeof entry.project === "string" && typeof entry.openedAt === "number" && typeof entry.keptAt === "number" && !!entry.meta;
}

export const indexedDbOffline: OfflineBackend = {
  async getKey() {
    return promised((await openDatabase()).transaction(KEY).objectStore(KEY).get(PAIR)) as Promise<unknown>;
  },
  async putKey(pair) {
    const transaction = (await openDatabase()).transaction(KEY, "readwrite");
    transaction.objectStore(KEY).put(pair, PAIR);
    await finished(transaction);
  },
  async entries() {
    const values = await promised((await openDatabase()).transaction(ENTRIES).objectStore(ENTRIES).getAll());
    return values.filter(isEntry);
  },
  async put(entry, body) {
    const transaction = (await openDatabase()).transaction([ENTRIES, BODIES], "readwrite");
    transaction.objectStore(BODIES).put(body, entry.id);
    transaction.objectStore(ENTRIES).put(entry, entry.id);
    await finished(transaction);
  },
  async touch(id, openedAt) {
    const transaction = (await openDatabase()).transaction(ENTRIES, "readwrite");
    const store = transaction.objectStore(ENTRIES);
    const entry = await promised(store.get(id)) as unknown;
    if (isEntry(entry)) store.put({ ...entry, openedAt }, id);
    await finished(transaction);
  },
  async body(id) {
    return promised((await openDatabase()).transaction(BODIES).objectStore(BODIES).get(id)) as Promise<Envelope | undefined>;
  },
  async remove(ids) {
    const transaction = (await openDatabase()).transaction([ENTRIES, BODIES], "readwrite");
    for (const id of ids) {
      transaction.objectStore(ENTRIES).delete(id);
      transaction.objectStore(BODIES).delete(id);
    }
    await finished(transaction);
  },
  async clearFiles() {
    const transaction = (await openDatabase()).transaction([ENTRIES, BODIES], "readwrite");
    transaction.objectStore(ENTRIES).clear();
    transaction.objectStore(BODIES).clear();
    await finished(transaction);
  },
  async clearAll() {
    const transaction = (await openDatabase()).transaction([KEY, ENTRIES, BODIES], "readwrite");
    for (const store of [KEY, ENTRIES, BODIES]) transaction.objectStore(store).clear();
    await finished(transaction);
  },
};

/** In memory, for tests; `plantKey` stores any record, an older build's too. */
export function memoryOfflineBackend(): OfflineBackend & { failNextPut?: Error; plantKey(value: unknown): void; plantEntry(entry: OfflineEntry, body: Envelope): void } {
  let pair: unknown;
  const entries = new Map<string, OfflineEntry>();
  const bodies = new Map<string, Envelope>();
  const backend: OfflineBackend & { failNextPut?: Error; plantKey(value: unknown): void; plantEntry(entry: OfflineEntry, body: Envelope): void } = {
    plantKey: (value) => { pair = value; },
    plantEntry: (entry, body) => { entries.set(entry.id, entry); bodies.set(entry.id, body); },
    getKey: async () => pair,
    putKey: async (next) => { pair = next; },
    entries: async () => [...entries.values()],
    put: async (entry, body) => {
      if (backend.failNextPut) { const error = backend.failNextPut; backend.failNextPut = undefined; throw error; }
      entries.set(entry.id, entry);
      bodies.set(entry.id, body);
    },
    touch: async (id, openedAt) => { const entry = entries.get(id); if (entry) entries.set(id, { ...entry, openedAt }); },
    body: async (id) => bodies.get(id),
    remove: async (ids) => { for (const id of ids) { entries.delete(id); bodies.delete(id); } },
    clearFiles: async () => { entries.clear(); bodies.clear(); },
    clearAll: async () => { entries.clear(); bodies.clear(); pair = undefined; },
  };
  return backend;
}

// --- The app's one store -----------------------------------------------------

let shared: OfflineStore | null = null;
/** The app's store over IndexedDB. */
export const offlineStore = (): OfflineStore => (shared ??= new OfflineStore(indexedDbOffline));

/** Every offline file and the key pair, gone (`forgetDeviceData`). */
export function forgetOffline(): Promise<void> {
  return offlineStore().forget().catch(() => {});
}
