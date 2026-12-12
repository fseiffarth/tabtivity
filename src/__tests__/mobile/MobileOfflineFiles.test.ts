import { describe, expect, it } from "vitest";
import { makeKeyPair, openPrivateKey, seal, unseal, WrongSecret, type PrfBinding } from "../../../mobile-web/src/offline/seal";
import { keptKind, memoryOfflineBackend, OfflineStore, overBudget, pruneOffline, type OfflineMeta, type OfflineOwner, type ProjectCheck } from "../../../mobile-web/src/offline/store";

const meta = (name: string, size: number, modified = 1): OfflineMeta => ({
  name, shown: name, kind: "application/pdf", size, modified, scope: { tab: "t1" },
});
const bytes = (size: number, fill = 7) => new Uint8Array(size).fill(fill).buffer;
/** A passkey's PRF output, as the authenticator would give it. */
const prfOf = (fill: number) => new Uint8Array(32).fill(fill);
const PRF = prfOf(1);
const binding: PrfBinding = { credentialId: "cred-1", prfSalt: new Uint8Array(32).fill(9) };
const owner = (project = "p1", files = false): OfflineOwner => ({ project, files });

async function readyStore(backend = memoryOfflineBackend(), budget?: number, now?: () => number) {
  const store = new OfflineStore(backend, budget, now);
  await store.ensureKey("123456", PRF, binding);
  return store;
}

describe("offline seal", () => {
  it("opens only with the PIN and the passkey's PRF output together", async () => {
    const pair = await makeKeyPair("123456", PRF, binding);
    const sealed = await seal(pair.publicJwk, new TextEncoder().encode("secret page"));
    const key = await openPrivateKey(pair, "123456", PRF);
    expect(new TextDecoder().decode(await unseal(key, sealed))).toBe("secret page");
    // The wrong PIN, the right PRF.
    await expect(openPrivateKey(pair, "654321", PRF)).rejects.toBeInstanceOf(WrongSecret);
    // The right PIN, another passkey's PRF.
    await expect(openPrivateKey(pair, "123456", prfOf(2))).rejects.toBeInstanceOf(WrongSecret);
    // The right PIN alone: what a copy of the storage holds, no PRF.
    await expect(openPrivateKey(pair, "123456", new Uint8Array(0))).rejects.toBeInstanceOf(WrongSecret);
    await expect(openPrivateKey(pair, "123456", new Uint8Array(32))).rejects.toBeInstanceOf(WrongSecret);
  });

  it("binds the wrap to the credential it came from", async () => {
    const pair = await makeKeyPair("123456", PRF, binding);
    await expect(openPrivateKey({ ...pair, credentialId: "cred-2" }, "123456", PRF)).rejects.toBeInstanceOf(WrongSecret);
  });

  it("keeps nothing readable in the clear, the PRF output least of all", async () => {
    const pair = await makeKeyPair("123456", PRF, binding);
    const sealed = await seal(pair.publicJwk, new TextEncoder().encode("secret page"));
    expect(new TextDecoder().decode(sealed.data)).not.toContain("secret");
    expect(pair.version).toBe(2);
    expect(JSON.stringify(pair)).not.toContain("123456");
    expect(Object.values(pair).some((value) => value instanceof Uint8Array && value.length === 32 && value.every((byte) => byte === 1))).toBe(false);
  });
});

describe("offline store", () => {
  it("keeps nothing before there is a key pair", async () => {
    const store = new OfflineStore(memoryOfflineBackend());
    expect(await store.keep("outbox/t1/a.pdf", meta("a.pdf", 10), bytes(10), owner())).toBe(false);
    expect((await store.usage()).count).toBe(0);
  });

  it("keeps, lists and reads a file behind the PIN and passkey, names sealed, project in the clear", async () => {
    const backend = memoryOfflineBackend();
    const store = await readyStore(backend);
    expect(await store.keep("outbox/t1/report.pdf", meta("report.pdf", 10), bytes(10), owner("p1"))).toBe(true);
    const [entry] = await backend.entries();
    expect(JSON.stringify(entry)).not.toContain("report");
    expect(entry.project).toBe("p1");
    const session = await store.open("123456", PRF);
    const [item] = await session.list();
    expect(item.name).toBe("report.pdf");
    expect(new Uint8Array((await session.read(item.id))!)).toEqual(new Uint8Array(bytes(10)));
    await expect(store.open("000000", PRF)).rejects.toBeInstanceOf(WrongSecret);
    await expect(store.open("123456", prfOf(3))).rejects.toBeInstanceOf(WrongSecret);
    expect(await store.binding()).toEqual({ credentialId: "cred-1", prfSalt: binding.prfSalt });
  });

  it("keeps nothing whose project is not known", async () => {
    const store = await readyStore();
    expect(await store.keep("outbox/t1/a.pdf", meta("a.pdf", 10), bytes(10), owner(""))).toBe(false);
    expect((await store.usage()).count).toBe(0);
  });

  it("replaces an older version and only touches the same one", async () => {
    let now = 1;
    const store = await readyStore(memoryOfflineBackend(), 1_000_000, () => now);
    await store.keep("files/p/a.pdf", meta("a.pdf", 10, 1), bytes(10), owner());
    now = 2;
    await store.keep("files/p/a.pdf", meta("a.pdf", 10, 1), bytes(10), owner());
    now = 3;
    await store.keep("files/p/a.pdf", meta("a.pdf", 12, 2), bytes(12, 9), owner());
    const list = await (await store.open("123456", PRF)).list();
    expect(list).toHaveLength(1);
    expect(list[0].modified).toBe(2);
    expect(list[0].openedAt).toBe(3);
  });

  it("drops the least recently opened past the budget", async () => {
    let now = 1;
    // Each sealed body is its bytes plus the 16-byte tag.
    const store = await readyStore(memoryOfflineBackend(), 2 * (100 + 16), () => now);
    await store.keep("a", meta("a.pdf", 100), bytes(100), owner());
    now = 2;
    await store.keep("b", meta("b.pdf", 100), bytes(100), owner());
    now = 3;
    await store.keep("c", meta("c.pdf", 100), bytes(100), owner());
    const names = (await (await store.open("123456", PRF)).list()).map((item) => item.name);
    expect(names).toEqual(["c.pdf", "b.pdf"]);
  });

  it("a key pair already there stays; a new lock forgets it with its files", async () => {
    const store = await readyStore();
    await store.keep("a", meta("a.pdf", 10), bytes(10), owner());
    await store.ensureKey("999999", prfOf(5), { credentialId: "cred-2", prfSalt: new Uint8Array(32) });
    expect((await store.usage()).count).toBe(1);
    await store.forget();
    await store.ensureKey("999999", prfOf(5), { credentialId: "cred-2", prfSalt: new Uint8Array(32) });
    expect((await store.usage()).count).toBe(0);
    await expect(store.open("123456", PRF)).rejects.toBeInstanceOf(WrongSecret);
  });

  it("makes room once when the browser's quota refuses", async () => {
    let now = 1;
    const backend = memoryOfflineBackend();
    const store = await readyStore(backend, 1_000_000, () => now);
    await store.keep("a", meta("a.pdf", 10), bytes(10), owner());
    now = 2;
    backend.failNextPut = new DOMException("full", "QuotaExceededError");
    expect(await store.keep("b", meta("b.pdf", 10), bytes(10), owner())).toBe(true);
    expect((await (await store.open("123456", PRF)).list()).map((item) => item.name)).toEqual(["b.pdf"]);
  });

  it("unpairing forgets files and key", async () => {
    const store = await readyStore();
    await store.keep("a", meta("a.pdf", 10), bytes(10), owner());
    await store.forget();
    expect(await store.ready()).toBe(false);
    expect((await store.usage()).count).toBe(0);
  });

  it("deletes an older build's PIN-only key pair and every file it sealed, and keeps nothing against it", async () => {
    const backend = memoryOfflineBackend();
    // What a version 1 store held: the private half under the PIN alone, and
    // files with no project in the clear.
    backend.plantKey({ version: 1, publicJwk: { kty: "EC" }, salt: new Uint8Array(16), iv: new Uint8Array(12), sealedPrivate: new ArrayBuffer(8) });
    const envelope = { v: 1 as const, epk: { kty: "EC" }, iv: new Uint8Array(12), data: new ArrayBuffer(8) };
    backend.plantEntry({ id: "old", stamp: "s", project: "p1", bytes: 8, keptAt: 1, openedAt: 1, meta: envelope }, envelope);
    const store = new OfflineStore(backend);
    expect(await store.ready()).toBe(false);
    expect(await backend.getKey()).toBeUndefined();
    expect(await backend.entries()).toEqual([]);
    expect(await backend.body("old")).toBeUndefined();
    expect(await store.keep("a", meta("a.pdf", 10), bytes(10), owner())).toBe(false);
  });

  it("the purge never takes a key pair this build made", async () => {
    const backend = memoryOfflineBackend();
    const first = await readyStore(backend);
    await first.keep("a", meta("a.pdf", 10), bytes(10), owner());
    // A later page load: a new store over the same storage.
    const again = new OfflineStore(backend);
    await again.purgeLegacy();
    expect(await again.ready()).toBe(true);
    expect((await again.usage()).count).toBe(1);
  });

  it("drops at an online visit the files of a project no longer listed, and project files switched off", async () => {
    const backend = memoryOfflineBackend();
    const store = await readyStore(backend);
    await store.keep("outbox/gone", meta("gone.pdf", 10), bytes(10), owner("p-gone"));
    await store.keep("files/off/a", meta("files.pdf", 10), bytes(10), owner("p-off", true));
    await store.keep("outbox/off", meta("sent.pdf", 10), bytes(10), owner("p-off"));
    await store.keep("outbox/kept", meta("kept.pdf", 10), bytes(10), owner("p-kept", true));
    await store.keep("outbox/unknown", meta("later.pdf", 10), bytes(10), owner("p-down"));
    const verdicts: Record<string, ProjectCheck> = { "p-gone": "gone", "p-off": "files_off", "p-kept": "listed", "p-down": "unknown" };
    const asked: string[] = [];
    const dropped = await pruneOffline(store, async (project) => { asked.push(project); return verdicts[project]; });
    expect(asked.sort()).toEqual(["p-down", "p-gone", "p-kept", "p-off"]);
    expect(dropped).toBe(2);
    const names = (await (await store.open("123456", PRF)).list()).map((item) => item.name).sort();
    expect(names).toEqual(["kept.pdf", "later.pdf", "sent.pdf"]);
  });

  it("a check that throws keeps the project's files for the next visit", async () => {
    const store = await readyStore();
    await store.keep("a", meta("a.pdf", 10), bytes(10), owner("p1"));
    expect(await pruneOffline(store, async () => { throw new Error("offline"); })).toBe(0);
    expect((await store.usage()).count).toBe(1);
  });

  it("keeps no films, sound or oversize files", () => {
    expect(keptKind("video/mp4", 10)).toBe(false);
    expect(keptKind("audio/ogg", 10)).toBe(false);
    expect(keptKind("application/pdf", 25 * 1024 * 1024)).toBe(false);
    expect(keptKind("image/png", 10)).toBe(true);
  });

  it("overBudget never drops the file being kept", () => {
    expect(overBudget([{ id: "new", bytes: 50, openedAt: 0 }, { id: "old", bytes: 50, openedAt: 1 }], 60, "new")).toEqual(["old"]);
  });
});
