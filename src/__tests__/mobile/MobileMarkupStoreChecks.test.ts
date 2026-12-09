/**
 * The phone's markup store, step 1 of `docs/markup_usability_plan.md`: no
 * blind overwrite (`saveLayer`'s stamp), Clear all stays undoable (an empty
 * layer with undo steps keeps its record for a week), `layerKeys` lists only
 * layers with marks, and the saved-stamp helpers hosts follow.
 */
import { describe, expect, it } from "vitest";

import { addMark, addMarks, clearAll, EMPTY_LAYER, markSent, type InkMark, type Layer } from "../../../mobile-web/src/markup/layer";
import {
  EMPTY_KEPT_MS, layerKeys, loadLayer, moveLayer, saveLayer, stampOf, type LayerBackend, type SaveResult, type StoredLayer,
} from "../../../mobile-web/src/markup/store";

const SIZE: [number, number] = [612, 792];
const FP = { size: 10, modified: 20 };
const ink = (x: number): InkMark => ({ kind: "ink", color: "red", width: 2, points: [[x, 2, 0.5]] });
const one = addMark(EMPTY_LAYER, 1, SIZE, ink(1));
const two = addMark(one, 1, SIZE, ink(2));
const tooMany = addMarks(EMPTY_LAYER, 1, SIZE, Array.from({ length: 5_001 }, () => ink(3)));

type Memory = LayerBackend & { map: Map<string, unknown>; updates: number };
/** A map; with `atomic` it also has the transactional `update`. */
function memory(atomic = true): Memory {
  const map = new Map<string, unknown>();
  const backend: Memory = {
    map,
    updates: 0,
    get: async (k) => map.get(k),
    put: async (k, v) => { map.set(k, v); },
    delete: async (k) => { map.delete(k); },
    keys: async (from, to) => [...map.keys()].filter((k) => k >= from && k < to).sort(),
  };
  if (atomic) {
    backend.update = async (key, decide) => {
      backend.updates++;
      const write = decide(map.get(key));
      if (write && "put" in write) map.set(key, write.put);
      else if (write) map.delete(key);
      return write;
    };
  }
  return backend;
}

const record = (layer: Layer, saved: number, past?: Layer[]) => ({ layer, fingerprint: FP, saved, ...(past ? { past } : {}) });
const checked = (key: string, layer: Layer, backend: LayerBackend, seen: number | null, past?: Layer[]): Promise<SaveResult> =>
  saveLayer(key, layer, FP, backend, past, seen);

describe("saveLayer without a stamp", () => {
  it("keeps today's boolean and never refuses", async () => {
    const backend = memory();
    backend.map.set("k", record(two, Date.now() + 10_000));
    expect(await saveLayer("k", one, FP, backend)).toBe(true);
    expect((backend.map.get("k") as StoredLayer).layer).toBe(one);
    const broken: LayerBackend = { get: () => Promise.reject(new Error("x")), put: () => Promise.reject(new Error("x")), delete: () => Promise.reject(new Error("x")) };
    expect(await saveLayer("k", one, FP, broken)).toBe(false);
    expect(await saveLayer("k", tooMany, FP, backend)).toBe(false);
  });
});

describe("saveLayer with the stamp the view last saw", () => {
  it("saves, hands back the next stamp, and refuses once another view saved after it", async () => {
    for (const atomic of [true, false]) {
      const backend = memory(atomic);
      const first = await checked("k", one, backend, null);
      expect(first.status).toBe("saved");
      const stamp = (first as { stamp: number }).stamp;
      expect(stamp).toBeGreaterThan(0);
      expect((backend.map.get("k") as StoredLayer).saved).toBe(stamp);
      // Our own next save, with the stamp we were given.
      const second = await checked("k", two, backend, stamp);
      expect(second.status).toBe("saved");
      expect((second as { stamp: number }).stamp).toBeGreaterThan(stamp);
      // Another view saved meanwhile: its record is newer than the stamp we hold.
      backend.map.set("k", record(one, (second as { stamp: number }).stamp + 5));
      const refused = await checked("k", two, backend, (second as { stamp: number }).stamp);
      expect(refused.status).toBe("newer");
      expect((refused as { stored: StoredLayer }).stored.layer).toBe(one);
      expect((backend.map.get("k") as StoredLayer).saved).toBe((second as { stamp: number }).stamp + 5);
      // Having reloaded, saving with that stamp goes through.
      expect((await checked("k", two, backend, (second as { stamp: number }).stamp + 5)).status).toBe("saved");
    }
  });

  it("refuses a first save over a record that appeared since the load, and a removal over a newer record", async () => {
    const backend = memory();
    backend.map.set("k", record(two, 50));
    expect((await checked("k", one, backend, null)).status).toBe("newer");
    expect((await checked("k", EMPTY_LAYER, backend, 10)).status).toBe("newer");
    expect(backend.map.has("k")).toBe(true);
    // Equal stamps are the same record; an unreadable or absent record is no obstacle.
    expect((await checked("k", one, backend, 50)).status).toBe("saved");
    backend.map.set("g", { layer: "garbage", fingerprint: FP });
    expect((await checked("g", one, backend, null)).status).toBe("saved");
    expect((await checked("fresh", one, backend, 99)).status).toBe("saved");
  });

  it("stamps each save later than the one the caller saw, even within a millisecond or on a fast clock", async () => {
    const backend = memory();
    const far = Date.now() + 60_000;
    const result = await checked("k", one, backend, far);
    expect(result).toEqual({ status: "saved", stamp: far + 1 });
  });

  it("removes an empty layer with nothing to undo and answers no stamp", async () => {
    const backend = memory();
    await checked("k", one, backend, null);
    const stamp = (backend.map.get("k") as StoredLayer).saved;
    expect(await checked("k", EMPTY_LAYER, backend, stamp)).toEqual({ status: "saved", stamp: null });
    expect(backend.map.has("k")).toBe(false);
  });

  it("says why nothing was written", async () => {
    const backend = memory();
    expect(await checked("k", tooMany, backend, null)).toEqual({ status: "failed", reason: "limits" });
    const broken: LayerBackend = { get: async () => undefined, put: () => Promise.reject(new Error("QuotaExceededError")), delete: () => Promise.reject(new Error("x")) };
    expect(await checked("k", one, broken, null)).toEqual({ status: "failed", reason: "storage" });
    expect(backend.map.size).toBe(0);
  });

  it("reads and writes in one transaction where the backend has one", async () => {
    const backend = memory();
    await checked("k", one, backend, null);
    expect(backend.updates).toBe(1);
  });
});

describe("the stamp a load gives", () => {
  it("is the record's, null for none, and nothing at all after a failed load", async () => {
    const backend = memory();
    expect(stampOf(await loadLayer("k", backend))).toBeNull();
    backend.map.set("k", record(one, 1234));
    expect(stampOf(await loadLayer("k", backend))).toBe(1234);
    backend.map.set("old", { layer: one, fingerprint: FP });
    expect(stampOf(await loadLayer("old", backend))).toBe(0);
    const broken: LayerBackend = { get: () => Promise.reject(new Error("SecurityError")), put: async () => {}, delete: async () => {} };
    expect(await loadLayer("k", broken)).toBe("unavailable");
    expect(stampOf("unavailable")).toBeUndefined();
  });
});

describe("Clear all stays undoable", () => {
  it("keeps an emptied layer's record while it has undo steps, and drops it without", async () => {
    const backend = memory();
    const cleared = clearAll(two);
    expect(await saveLayer("k", cleared, FP, backend, [one, two])).toBe(true);
    const stored = (await loadLayer("k", backend)) as StoredLayer;
    expect(stored.layer).toEqual(EMPTY_LAYER);
    expect(stored.past).toEqual([one, two]);
    // Without steps it is the removal it always was.
    expect(await saveLayer("k", cleared, FP, backend, [])).toBe(true);
    expect(backend.map.has("k")).toBe(false);
    // An emptied layer whose steps are past the ceilings keeps nothing.
    expect(await saveLayer("k", EMPTY_LAYER, FP, backend)).toBe(true);
    expect(backend.map.has("k")).toBe(false);
  });

  it("a layer holding only sent marks is kept with or without steps", async () => {
    const backend = memory();
    const sent = markSent(one, undefined, "r1");
    expect(await saveLayer("k", sent, FP, backend)).toBe(true);
    expect(backend.map.has("k")).toBe(true);
  });

  it("loads such a record for a week and not after", async () => {
    const backend = memory();
    const now = 1_800_000_000_000;
    backend.map.set("k", record(EMPTY_LAYER, now - EMPTY_KEPT_MS + 1000, [one]));
    expect(((await loadLayer("k", backend, now)) as StoredLayer).past).toEqual([one]);
    backend.map.set("k", record(EMPTY_LAYER, now - EMPTY_KEPT_MS - 1000, [one]));
    expect(await loadLayer("k", backend, now)).toBeNull();
    // A record with marks is never dropped for its age, nor one with only sent marks.
    backend.map.set("m", record(one, 1));
    expect(((await loadLayer("m", backend, now)) as StoredLayer).layer).toBe(one);
    backend.map.set("s", record(markSent(one, undefined, "r1"), 1));
    expect(await loadLayer("s", backend, now)).not.toBeNull();
    // A stale emptied record is no obstacle to a first save either.
    backend.map.set("k", record(EMPTY_LAYER, Date.now() - EMPTY_KEPT_MS - 1000, [one]));
    expect((await checked("k", two, backend, null)).status).toBe("saved");
  });

  it("moves a kept empty layer with its steps", async () => {
    const backend = memory();
    backend.map.set("a", record(EMPTY_LAYER, Date.now(), [one]));
    expect(await moveLayer("a", "b", FP, backend)).toBe(true);
    expect(((await loadLayer("b", backend)) as StoredLayer).past).toEqual([one]);
    expect(backend.map.has("a")).toBe(false);
  });
});

describe("layerKeys", () => {
  it("lists the project's keys whose layer holds marks, unsent or sent, and no emptied one", async () => {
    const backend = memory();
    backend.map.set("p1:files:/a.pdf", record(one, 1));
    backend.map.set("p1:files:/b.pdf", record(EMPTY_LAYER, Date.now(), [one]));
    backend.map.set("p1:outbox:c.pdf", record(markSent(one, undefined, "r1"), 1));
    backend.map.set("p1:files:/broken.pdf", { layer: 3 });
    backend.map.set("p2:files:/other.pdf", record(one, 1));
    backend.map.set("p10:files:/near.pdf", record(one, 1));
    expect(await layerKeys("p1", backend)).toEqual(["p1:files:/a.pdf", "p1:outbox:c.pdf"]);
    expect(await layerKeys("p3", backend)).toEqual([]);
  });

  it("is empty where the storage cannot say, and skips a key it cannot read", async () => {
    const broken: LayerBackend = { get: async () => undefined, put: async () => {}, delete: async () => {}, keys: () => Promise.reject(new Error("x")) };
    expect(await layerKeys("p1", broken)).toEqual([]);
    expect(await layerKeys("p1", memory(false))).toEqual([]);
    const flaky = memory();
    flaky.map.set("p1:files:/a.pdf", record(one, 1));
    flaky.map.set("p1:files:/b.pdf", record(one, 1));
    const get = flaky.get;
    flaky.get = async (k) => { if (k.endsWith("/b.pdf")) throw new Error("x"); return get(k); };
    expect(await layerKeys("p1", flaky)).toEqual(["p1:files:/a.pdf"]);
  });
});
