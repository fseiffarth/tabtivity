/**
 * The sealing behind the phone's offline files (`docs/mobile_offline_files_plan.md`).
 *
 * One ECDH P-256 key pair per phone. Sealing needs only its public half, so a
 * file is kept the moment it is opened, PIN or not; each seal makes its own
 * ephemeral pair, and the shared secret goes through HKDF to an AES-GCM key.
 * The private half is kept sealed under the PIN (PBKDF2, the lock's rounds,
 * a salt of its own: the lock's verifier is never this key). The fingerprint
 * unlock yields no secret, so reading always takes the PIN.
 *
 * WebCrypto only, nothing of the page: the tests run it under Node.
 */

/** The lock's own count (`localLock.ts`). */
const ITERATIONS = 210_000;
const CURVE: EcKeyImportParams = { name: "ECDH", namedCurve: "P-256" };
const HKDF_INFO = new TextEncoder().encode("offline-files/v1");

/** The phone's key pair as stored: the public half in the clear, the private
 * half sealed under the PIN. */
export interface SealedKeyPair {
  version: 1;
  publicJwk: JsonWebKey;
  salt: Uint8Array;
  iv: Uint8Array;
  sealedPrivate: ArrayBuffer;
}

/** One sealed payload: the ephemeral public key it was sealed with, the
 * nonce and the ciphertext (with its tag). */
export interface Envelope {
  v: 1;
  epk: JsonWebKey;
  iv: Uint8Array;
  data: ArrayBuffer;
}

/** The PIN did not open the key pair. */
export class WrongPin extends Error {
  constructor() { super("wrong_pin"); }
}

function random(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length));
  crypto.getRandomValues(bytes);
  return bytes;
}

/** An ordinary-ArrayBuffer copy, which WebCrypto's types ask for. */
function plain(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

async function pinKey(pin: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: plain(salt), iterations: ITERATIONS },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** A new key pair, its private half sealed under `pin`. */
export async function makeKeyPair(pin: string): Promise<SealedKeyPair> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const salt = random(16);
  const iv = random(12);
  const sealedPrivate = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await pinKey(pin, salt), pkcs8);
  return { version: 1, publicJwk, salt, iv, sealedPrivate };
}

/** The private half, opened with `pin` and kept non-extractable; `WrongPin`
 * when the PIN is not the one it was sealed under. */
export async function openPrivateKey(pair: SealedKeyPair, pin: string): Promise<CryptoKey> {
  let pkcs8: ArrayBuffer;
  try {
    pkcs8 = await crypto.subtle.decrypt({ name: "AES-GCM", iv: plain(pair.iv) }, await pinKey(pin, pair.salt), pair.sealedPrivate);
  } catch {
    throw new WrongPin();
  }
  return crypto.subtle.importKey("pkcs8", pkcs8, CURVE, false, ["deriveBits"]);
}

async function payloadKey(privateKey: CryptoKey, publicKey: CryptoKey, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const hkdf = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: HKDF_INFO },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

/** `bytes` sealed to the phone's public key. */
export async function seal(publicJwk: JsonWebKey, bytes: Uint8Array | ArrayBuffer): Promise<Envelope> {
  const recipient = await crypto.subtle.importKey("jwk", publicJwk, CURVE, false, []);
  const ephemeral = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const key = await payloadKey(ephemeral.privateKey, recipient, "encrypt");
  const iv = random(12);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes instanceof Uint8Array ? plain(bytes) : bytes);
  return { v: 1, epk: await crypto.subtle.exportKey("jwk", ephemeral.publicKey), iv, data };
}

/** The bytes `envelope` holds; throws when it was not sealed to this key or
 * was changed since. */
export async function unseal(privateKey: CryptoKey, envelope: Envelope): Promise<ArrayBuffer> {
  const sender = await crypto.subtle.importKey("jwk", envelope.epk, CURVE, false, []);
  const key = await payloadKey(privateKey, sender, "decrypt");
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: plain(envelope.iv) }, key, envelope.data);
}

/** A JSON value sealed (`seal`) and opened again (`unsealJson`). */
export function sealJson(publicJwk: JsonWebKey, value: unknown): Promise<Envelope> {
  return seal(publicJwk, new TextEncoder().encode(JSON.stringify(value)));
}

export async function unsealJson(privateKey: CryptoKey, envelope: Envelope): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await unseal(privateKey, envelope))) as unknown;
}

/** A file identity's id in the clear: its SHA-256, hex, so a newer copy
 * replaces the older without the name being readable. */
export async function identityId(identity: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
