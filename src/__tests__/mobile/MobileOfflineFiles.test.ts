import { describe, expect, it } from "vitest";
import { makeKeyPair, openPrivateKey, seal, unseal, WrongPin } from "../../../mobile-web/src/offline/seal";
import { keptKind, memoryOfflineBackend, OfflineStore, overBudget, type OfflineMeta } from "../../../mobile-web/src/offline/store";

const meta = (name: string, size: number, modified = 1): OfflineMeta => ({
  name, shown: name, kind: "application/pdf", size, modified, scope: { tab: "t1" },
});
const bytes = (size: number, fill = 7) => new Uint8Array(size).fill(fill).buffer;

describe("offline seal", () => {
  it("opens only with the PIN it was sealed under", async () => {
    const pair = await makeKeyPair("123456");
    const sealed = await seal(pair.publicJwk, new TextEncoder().encode("secret page"));
    const key = await openPrivateKey(pair, "123456");
    expect(new TextDecoder().decode(await unseal(key, sealed))).toBe("secret page");
    await expect(openPrivateKey(pair, "654321")).rejects.toBeInstanceOf(WrongPin);
  });

  it("keeps nothing readable in the clear", async () => {
    const pair = await makeKeyPair("123456");
    const sealed = await seal(pair.publicJwk, new TextEncoder().encode("secret page"));
    expect(new TextDecoder().decode(sealed.data)).not.toContain("secret");
  });
});

describe("offline store", () => {
  it("keeps nothing before there is a key pair", async () => {
    const store = new OfflineStore(memoryOfflineBackend());
    expect(await store.keep("outbox/t1/a.pdf", meta("a.pdf", 10), bytes(10))).toBe(false);
    expect((await store.usage()).count).toBe(0);
  });

  it("keeps, lists and reads a file behind the PIN, names sealed", async () => {
    const backend = memoryOfflineBackend();
    const store = new OfflineStore(backend);
    await store.ensureKey("123456");
    expect(await store.keep("outbox/t1/report.pdf", meta("report.pdf", 10), bytes(10))).toBe(true);
    const [entry] = await backend.entries();
    expect(JSON.stringify(entry)).not.toContain("report");
    const session = await store.open("123456");
    const [item] = await session.list();
    expect(item.name).toBe("report.pdf");
    expect(new Uint8Array((await session.read(item.id))!)).toEqual(new Uint8Array(bytes(10)));
    await expect(store.open("000000")).rejects.toBeInstanceOf(WrongPin);
  });

  it("replaces an older version and only touches the same one", async () => {
    let now = 1;
    const store = new OfflineStore(memoryOfflineBackend(), 1_000_000, () => now);
    await store.ensureKey("123456");
    await store.keep("files/p/a.pdf", meta("a.pdf", 10, 1), bytes(10));
    now = 2;
    await store.keep("files/p/a.pdf", meta("a.pdf", 10, 1), bytes(10));
    now = 3;
    await store.keep("files/p/a.pdf", meta("a.pdf", 12, 2), bytes(12, 9));
    const list = await (await store.open("123456")).list();
    expect(list).toHaveLength(1);
    expect(list[0].modified).toBe(2);
    expect(list[0].openedAt).toBe(3);
  });

  it("drops the least recently opened past the budget", async () => {
    let now = 1;
    // Each sealed body is its bytes plus the 16-byte tag.
    const store = new OfflineStore(memoryOfflineBackend(), 2 * (100 + 16), () => now);
    await store.ensureKey("123456");
    await store.keep("a", meta("a.pdf", 100), bytes(100));
    now = 2;
    await store.keep("b", meta("b.pdf", 100), bytes(100));
    now = 3;
    await store.keep("c", meta("c.pdf", 100), bytes(100));
    const names = (await (await store.open("123456")).list()).map((item) => item.name);
    expect(names).toEqual(["c.pdf", "b.pdf"]);
  });

  it("a new lock drops the files the old key sealed", async () => {
    const store = new OfflineStore(memoryOfflineBackend());
    await store.ensureKey("123456");
    await store.keep("a", meta("a.pdf", 10), bytes(10));
    await store.resetKey("999999");
    expect((await store.usage()).count).toBe(0);
    await expect(store.open("123456")).rejects.toBeInstanceOf(WrongPin);
  });

  it("makes room once when the browser's quota refuses", async () => {
    let now = 1;
    const backend = memoryOfflineBackend();
    const store = new OfflineStore(backend, 1_000_000, () => now);
    await store.ensureKey("123456");
    await store.keep("a", meta("a.pdf", 10), bytes(10));
    now = 2;
    backend.failNextPut = new DOMException("full", "QuotaExceededError");
    expect(await store.keep("b", meta("b.pdf", 10), bytes(10))).toBe(true);
    expect((await (await store.open("123456")).list()).map((item) => item.name)).toEqual(["b.pdf"]);
  });

  it("unpairing forgets files and key", async () => {
    const store = new OfflineStore(memoryOfflineBackend());
    await store.ensureKey("123456");
    await store.keep("a", meta("a.pdf", 10), bytes(10));
    await store.forget();
    expect(await store.ready()).toBe(false);
    expect((await store.usage()).count).toBe(0);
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
