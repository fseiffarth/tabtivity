/**
 * The offline files' second secret (gap 165): the lock's passkey must give a
 * PRF output, or nothing is kept. WebAuthn and the lock's IndexedDB record
 * are faked; the sealing is the real WebCrypto (`offline/seal.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The lock's record store (`authStore.ts`), as a map behind IDB-shaped requests. */
const records = new Map<string, unknown>();
function fakeDatabase(): IDBDatabase {
  const request = (run: () => unknown) => {
    const pending: { result?: unknown; onsuccess?: () => void; onerror?: () => void } = {};
    queueMicrotask(() => { pending.result = run(); pending.onsuccess?.(); });
    return pending;
  };
  return {
    transaction: () => ({
      objectStore: () => ({
        get: (key: string) => request(() => structuredClone(records.get(key))),
        put: (value: unknown, key: string) => request(() => { records.set(key, structuredClone(value)); }),
      }),
    }),
  } as unknown as IDBDatabase;
}

vi.mock("../../../mobile-web/src/authStore", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../mobile-web/src/authStore")>(),
  openAuthDatabase: async () => fakeDatabase(),
}));

import { configureLocalUnlock, hasLocalUnlock, offlinePrfSupport, offlineTarget, openOfflineFiles, PrfUnavailable } from "../../../mobile-web/src/localLock";
import { WrongSecret } from "../../../mobile-web/src/offline/seal";
import * as offline from "../../../mobile-web/src/offline/store";

const RECORD = "local-unlock-v1";
const meta = (name: string): offline.OfflineMeta => ({ name, shown: name, kind: "application/pdf", size: 4, modified: 1, scope: { tab: "t1" } });

/** A platform authenticator: one credential, whose PRF is HMAC-like over a
 * per-credential seed and the salt asked with. `prf` says what the browser
 * gives: the output at creation too, only at assertion, or none at all. */
function authenticator({ prf, seed = 7 }: { prf: "create" | "get" | "none"; seed?: number }) {
  const rawId = new Uint8Array([1, 2, 3, 4]).buffer;
  const output = async (salt: BufferSource) => {
    const bytes = new Uint8Array(ArrayBuffer.isView(salt) ? salt.buffer.slice(salt.byteOffset, salt.byteOffset + salt.byteLength) : salt);
    return crypto.subtle.digest("SHA-256", new Uint8Array([seed, ...bytes]));
  };
  const create = vi.fn(async ({ publicKey }: CredentialCreationOptions) => {
    const salt = publicKey?.extensions?.prf?.eval?.first;
    const results = prf === "create" && salt ? { first: await output(salt) } : undefined;
    return { rawId, getClientExtensionResults: () => (prf === "none" ? {} : { prf: { enabled: true, ...(results ? { results } : {}) } }) };
  });
  const get = vi.fn(async ({ publicKey }: CredentialRequestOptions) => {
    const salt = publicKey?.extensions?.prf?.eval?.first;
    const results = prf !== "none" && salt ? { first: await output(salt) } : undefined;
    return { rawId, getClientExtensionResults: () => (results ? { prf: { results } } : {}) };
  });
  Object.defineProperty(navigator, "credentials", { value: { create, get }, configurable: true });
  return { create, get };
}

let store: offline.OfflineStore;
let backend: ReturnType<typeof offline.memoryOfflineBackend>;

beforeEach(() => {
  records.clear();
  backend = offline.memoryOfflineBackend();
  store = new offline.OfflineStore(backend);
  vi.spyOn(offline, "offlineStore").mockReturnValue(store);
  vi.stubGlobal("PublicKeyCredential", { isUserVerifyingPlatformAuthenticatorAvailable: async () => true });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the lock and the offline files' PRF", () => {
  it("never stores the PIN's length, and drops one an older build stored", async () => {
    authenticator({ prf: "get" });
    await configureLocalUnlock("123456");
    const saved = records.get(RECORD) as Record<string, unknown>;
    expect(saved).toBeTruthy();
    expect(saved).not.toHaveProperty("pinLength");
    expect(JSON.stringify(saved)).not.toContain("123456");

    records.set(RECORD, { ...saved, pinLength: 6 });
    expect(await hasLocalUnlock()).toBe(true);
    expect(records.get(RECORD)).not.toHaveProperty("pinLength");
  });

  it("makes the key pair at lock set-up when the passkey gives its PRF at creation", async () => {
    authenticator({ prf: "create" });
    await configureLocalUnlock("123456");
    // The key pair is made in the background behind a 210k-round PBKDF2; the
    // default 1 s wait is too short on a loaded CI runner.
    await vi.waitFor(async () => expect(await store.ready()).toBe(true), { timeout: 10_000 });
    expect(await offlinePrfSupport()).toBe("yes");
    expect(await store.keep("outbox/a", meta("a.pdf"), new Uint8Array([1, 2, 3, 4]).buffer, { project: "p1", files: false })).toBe(true);
    const target = (await offlineTarget())!;
    expect(target.fresh).toBe(false);
    const session = await openOfflineFiles("123456", target);
    expect((await session.list()).map((item) => item.name)).toEqual(["a.pdf"]);
  });

  it("makes the key pair at the first opening with PIN and passkey, and needs both after", async () => {
    const { get } = authenticator({ prf: "get" });
    await configureLocalUnlock("123456");
    expect(await store.ready()).toBe(false);
    const fresh = (await offlineTarget())!;
    expect(fresh.fresh).toBe(true);
    await openOfflineFiles("123456", fresh);
    expect(await store.ready()).toBe(true);
    // The PRF salt asked with is the one stored beside the wrapped key.
    const asked = get.mock.calls[0][0].publicKey!.extensions!.prf!.eval!.first as Uint8Array;
    expect(new Uint8Array(asked)).toEqual((await store.binding())!.prfSalt);
    await store.keep("outbox/a", meta("a.pdf"), new Uint8Array([1, 2, 3, 4]).buffer, { project: "p1", files: false });

    // Another authenticator (the right PIN, the wrong PRF) opens nothing.
    authenticator({ prf: "get", seed: 99 });
    await expect(openOfflineFiles("123456", (await offlineTarget())!)).rejects.toBeInstanceOf(WrongSecret);
    // The wrong PIN is refused by the lock's own check first.
    authenticator({ prf: "get" });
    await expect(openOfflineFiles("000000", (await offlineTarget())!)).rejects.toThrow();
    const session = await openOfflineFiles("123456", (await offlineTarget())!);
    expect((await session.list()).map((item) => item.name)).toEqual(["a.pdf"]);
  });

  it("keeps nothing where the passkey has no PRF, and deletes what an older build kept under the PIN alone", async () => {
    // An older build's store: a PIN-only key pair and a file.
    backend.plantKey({ version: 1, publicJwk: { kty: "EC" }, salt: new Uint8Array(16), iv: new Uint8Array(12), sealedPrivate: new ArrayBuffer(8) });
    const envelope = { v: 1 as const, epk: { kty: "EC" }, iv: new Uint8Array(12), data: new ArrayBuffer(8) };
    backend.plantEntry({ id: "old", stamp: "s", project: "p1", bytes: 8, keptAt: 1, openedAt: 1, meta: envelope }, envelope);

    authenticator({ prf: "none" });
    await configureLocalUnlock("123456");
    expect(await offlinePrfSupport()).toBe("no");
    expect(await offlineTarget()).toBeNull();
    await vi.waitFor(async () => expect(await backend.getKey()).toBeUndefined());
    expect(await backend.body("old")).toBeUndefined();
    expect(await store.keep("outbox/a", meta("a.pdf"), new Uint8Array([1, 2, 3, 4]).buffer, { project: "p1", files: false })).toBe(false);
    expect((await store.usage()).count).toBe(0);
  });

  it("learns at the opening that the passkey gives no PRF, says so and keeps nothing", async () => {
    // Created with PRF reported, but the assertion carries no output.
    authenticator({ prf: "get" });
    await configureLocalUnlock("123456");
    const target = (await offlineTarget())!;
    authenticator({ prf: "none" });
    await expect(openOfflineFiles("123456", target)).rejects.toBeInstanceOf(PrfUnavailable);
    expect(await store.ready()).toBe(false);
    expect(await offlinePrfSupport()).toBe("no");
    expect(await offlineTarget()).toBeNull();
  });

  it("a phone with no passkey at all keeps nothing", async () => {
    vi.stubGlobal("PublicKeyCredential", { isUserVerifyingPlatformAuthenticatorAvailable: async () => false });
    authenticator({ prf: "get" });
    await configureLocalUnlock("123456");
    expect(await offlinePrfSupport()).toBe("no");
    expect(await offlineTarget()).toBeNull();
  });
});
