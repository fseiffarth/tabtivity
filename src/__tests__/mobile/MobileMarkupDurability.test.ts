/**
 * The phone's IndexedDB backend (`mobile-web/src/markup/store.ts`): a write
 * resolves when its transaction completes and rejects when it aborts, a
 * connection the browser closed is dropped and opened afresh, and a save
 * retries once on `InvalidStateError`. Run against a small fake `indexedDB`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addMark, EMPTY_LAYER, type InkMark } from "../../../mobile-web/src/markup/layer";

vi.mock("../../lib/brandMigration", async (original) => ({
  ...(await original<typeof import("../../lib/brandMigration")>()),
  adoptLegacyDatabase: async () => undefined,
  databaseHost: () => ({}),
  databasePort: (db: unknown) => db,
}));

type Request = { result?: unknown; error?: unknown; onsuccess?: () => void; onerror?: () => void; onblocked?: () => void; onupgradeneeded?: () => void };

/** A fake IndexedDB with one store of records, whose transactions commit a
 * few milliseconds after their requests. */
function fakeIndexedDb() {
  const data = new Map<string, unknown>();
  const state = { opened: 0, abortNext: false, throwInvalid: 0, dbs: [] as FakeDb[] };
  const invalid = () => Object.assign(new Error("The database connection is closing."), { name: "InvalidStateError" });

  class FakeDb {
    closed = false;
    onclose: (() => void) | null = null;
    onversionchange: (() => void) | null = null;
    objectStoreNames = { contains: () => true };
    createObjectStore() {}
    close() { this.closed = true; }
    transaction(_store: string, _mode?: string) {
      if (this.closed) throw invalid();
      if (state.throwInvalid > 0) {
        state.throwInvalid--;
        this.closed = true;
        throw invalid();
      }
      const writes: (() => void)[] = [];
      const tx: { oncomplete?: () => void; onerror?: () => void; onabort?: () => void; error: unknown; abort: () => void; objectStore: () => unknown } = {
        error: null,
        abort() {
          tx.error = new Error("AbortError");
          setTimeout(() => tx.onabort?.(), 0);
          writes.length = 0;
          aborted = true;
        },
        objectStore: () => ({
          get(key: string) {
            const request: Request = {};
            setTimeout(() => { request.result = data.get(key); request.onsuccess?.(); }, 0);
            return request;
          },
          getAllKeys() {
            const request: Request = {};
            setTimeout(() => { request.result = [...data.keys()]; request.onsuccess?.(); }, 0);
            return request;
          },
          put(value: unknown, key: string) { writes.push(() => data.set(key, value)); },
          delete(key: string) { writes.push(() => data.delete(key)); },
          clear() { writes.push(() => data.clear()); },
        }),
      };
      let aborted = false;
      setTimeout(() => {
        if (aborted) return;
        if (state.abortNext) {
          state.abortNext = false;
          tx.error = new Error("QuotaExceededError");
          tx.onabort?.();
          return;
        }
        for (const write of writes) write();
        tx.oncomplete?.();
      }, 8);
      return tx;
    }
  }

  const indexedDb = {
    open() {
      const request: Request = {};
      setTimeout(() => {
        const db = new FakeDb();
        state.dbs.push(db);
        state.opened++;
        request.result = db;
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
  return { indexedDb, data, state };
}

type Fake = ReturnType<typeof fakeIndexedDb>;
let fake: Fake;

async function load() {
  vi.resetModules();
  return import("../../../mobile-web/src/markup/store");
}

const ink: InkMark = { kind: "ink", color: "red", width: 2, points: [[1, 2, 0.5]] };
const layer = addMark(EMPTY_LAYER, 1, [600, 800], ink);
const FP = { size: 1, modified: 2 };

beforeEach(() => {
  fake = fakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.indexedDb);
  vi.stubGlobal("IDBKeyRange", { bound: (a: string, b: string) => ({ a, b }) });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the IndexedDB backend's writes", () => {
  it("resolves only once the transaction completed, with the record stored", async () => {
    const { indexedDbBackend } = await load();
    const writing = indexedDbBackend.put("k", { v: 1 });
    // The request is queued but nothing is durable yet.
    await new Promise((r) => setTimeout(r, 3));
    expect(fake.data.has("k")).toBe(false);
    await writing;
    expect(fake.data.get("k")).toEqual({ v: 1 });
    await indexedDbBackend.delete("k");
    expect(fake.data.has("k")).toBe(false);
  });

  it("rejects when the transaction aborts, and a save says it failed", async () => {
    const { indexedDbBackend, saveLayer } = await load();
    fake.state.abortNext = true;
    await expect(indexedDbBackend.put("k", { v: 1 })).rejects.toThrow("QuotaExceededError");
    expect(fake.data.size).toBe(0);
    fake.state.abortNext = true;
    expect(await saveLayer("k", layer, FP)).toBe(false);
    fake.state.abortNext = true;
    expect(await saveLayer("k", layer, FP, undefined, undefined, null)).toEqual({ status: "failed", reason: "storage" });
    expect(fake.data.size).toBe(0);
    expect(await saveLayer("k", layer, FP)).toBe(true);
    expect(fake.data.has("k")).toBe(true);
  });

  it("opens a new connection after the browser closed or upgraded the old one", async () => {
    const { indexedDbBackend } = await load();
    await indexedDbBackend.put("a", 1);
    expect(fake.state.opened).toBe(1);
    fake.state.dbs[0].onclose?.();
    await indexedDbBackend.put("b", 2);
    expect(fake.state.opened).toBe(2);
    // A version change from another tab: the connection closes itself.
    fake.state.dbs[1].onversionchange?.();
    expect(fake.state.dbs[1].closed).toBe(true);
    await indexedDbBackend.put("c", 3);
    expect(fake.state.opened).toBe(3);
    expect([...fake.data.keys()]).toEqual(["a", "b", "c"]);
  });

  it("retries a save once on InvalidStateError, on a fresh connection", async () => {
    const { saveLayer } = await load();
    expect(await saveLayer("warm", layer, FP)).toBe(true);
    expect(fake.state.opened).toBe(1);
    fake.state.throwInvalid = 1;
    expect(await saveLayer("k", layer, FP)).toBe(true);
    expect(fake.state.opened).toBe(2);
    expect(fake.data.has("k")).toBe(true);
    // Twice in a row is not retried again: the save reports it failed.
    fake.state.throwInvalid = 2;
    expect(await saveLayer("j", layer, FP)).toBe(false);
    expect(fake.data.has("j")).toBe(false);
    expect(await saveLayer("j", layer, FP)).toBe(true);
  });
});

describe("the IndexedDB backend's checked save", () => {
  it("reads the record inside the write's transaction and leaves a newer one alone", async () => {
    const { saveLayer, loadLayer, stampOf } = await load();
    const first = await saveLayer("k", layer, FP, undefined, undefined, null);
    expect(first.status).toBe("saved");
    const stored = await loadLayer("k");
    const stamp = stampOf(stored)!;
    expect(stamp).toBeGreaterThan(0);
    // Another view's save lands.
    fake.data.set("k", { layer, fingerprint: FP, saved: stamp + 100 });
    const refused = await saveLayer("k", EMPTY_LAYER, FP, undefined, undefined, stamp);
    expect(refused.status).toBe("newer");
    expect((fake.data.get("k") as { saved: number }).saved).toBe(stamp + 100);
    expect((await saveLayer("k", layer, FP, undefined, undefined, stamp + 100)).status).toBe("saved");
  });
});
