/**
 * The sealing behind the phone's offline files (`docs/mobile_offline_files_plan.md`).
 *
 * One ECDH P-256 key pair per phone. Sealing needs only its public half, so a
 * file is kept the moment it is opened; each seal makes its own ephemeral
 * pair, and the shared secret goes through HKDF to an AES-GCM key.
 *
 * The private half is wrapped under two secrets at once: the PIN (PBKDF2, the
 * lock's rounds, a salt of its own — the lock's verifier is never this key)
 * and the lock passkey's PRF output (WebAuthn `prf`: a 32-byte secret the
 * phone's authenticator computes from the credential and a salt kept here; it
 * never rests in the browser's storage). HKDF-SHA-256 over PBKDF2(PIN) ‖ PRF
 * gives the AES-GCM wrapping key, so a copy of the storage cannot be
 * brute-forced through the PIN's few digits: without the authenticator the
 * PRF half is 256 unknown bits. A browser whose passkey yields no PRF keeps
 * nothing (`localLock.ts` `offlinePrfSupport`).
 *
 * WebCrypto only, nothing of the page: the tests run it under Node.
 */

/** The lock's own count (`localLock.ts`). */
const ITERATIONS = 210_000;
const CURVE: EcKeyImportParams = { name: "ECDH", namedCurve: "P-256" };
const HKDF_INFO = new TextEncoder().encode("offline-files/v1");
const WRAP_INFO = new TextEncoder().encode("offline-files/v2-wrap");
/** The fewest PRF bytes a wrap takes: WebAuthn's PRF gives 32. */
export const PRF_BYTES = 32;

/** Which passkey, asked with which PRF salt, yields the second secret. */
export interface PrfBinding {
  /** The lock's WebAuthn credential id (base64url). */
  credentialId: string;
  /** The PRF input (`eval.first`), random per key pair. */
  prfSalt: Uint8Array;
}

/** The phone's key pair as stored: the public half in the clear, the private
 * half wrapped under the PIN and the passkey's PRF output together. A
 * version 1 record (the PIN alone) is never opened again: `store.ts`
 * deletes it with every file it sealed. */
export interface SealedKeyPair extends PrfBinding {
  version: 2;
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

/** The PIN and the passkey's PRF output did not open the key pair: one of
 * them is not the one it was wrapped under. */
export class WrongSecret extends Error {
  constructor() { super("wrong_secret"); }
}

/** Whether `value` is a key pair this build opens (version 2, with its PRF
 * binding); anything else is an older build's and goes. */
export function isSealedKeyPair(value: unknown): value is SealedKeyPair {
  const pair = value as Partial<SealedKeyPair> | null | undefined;
  return !!pair && pair.version === 2 && !!pair.publicJwk && !!pair.sealedPrivate
    && typeof pair.credentialId === "string" && pair.credentialId.length > 0
    && ArrayBuffer.isView(pair.prfSalt) && ArrayBuffer.isView(pair.salt) && ArrayBuffer.isView(pair.iv);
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

/** HKDF(PBKDF2(PIN) ‖ PRF) → the AES-GCM key the private half is wrapped
 * under. Both halves are needed: neither alone derives it. */
async function wrapKey(pin: string, salt: Uint8Array, prf: Uint8Array): Promise<CryptoKey> {
  if (prf.byteLength < PRF_BYTES) throw new WrongSecret();
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const pinBits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: plain(salt), iterations: ITERATIONS }, material, 256));
  const joined = new Uint8Array(new ArrayBuffer(pinBits.byteLength + prf.byteLength));
  joined.set(pinBits);
  joined.set(prf, pinBits.byteLength);
  const hkdf = await crypto.subtle.importKey("raw", joined, "HKDF", false, ["deriveKey"]);
  joined.fill(0);
  pinBits.fill(0);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: plain(salt), info: WRAP_INFO },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** The wrap's associated data: the credential the PRF half came from, so a
 * record pointed at another credential does not open. */
function wrapData(credentialId: string): Uint8Array<ArrayBuffer> {
  return plain(new TextEncoder().encode(`offline-files/v2|${credentialId}`));
}

/** A new key pair, its private half wrapped under `pin` and `prf` (the
 * passkey's output for `binding.prfSalt`). */
export async function makeKeyPair(pin: string, prf: Uint8Array, binding: PrfBinding): Promise<SealedKeyPair> {
  const pair = await crypto.subtle.generateKey(CURVE, true, ["deriveBits"]);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const salt = random(16);
  const iv = random(12);
  const key = await wrapKey(pin, salt, prf);
  const sealedPrivate = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: wrapData(binding.credentialId) }, key, pkcs8);
  return { version: 2, publicJwk, salt, iv, sealedPrivate, credentialId: binding.credentialId, prfSalt: plain(binding.prfSalt) };
}

/** The private half, opened with `pin` and `prf` and kept non-extractable;
 * `WrongSecret` when either is not the one it was wrapped under. */
export async function openPrivateKey(pair: SealedKeyPair, pin: string, prf: Uint8Array): Promise<CryptoKey> {
  let pkcs8: ArrayBuffer;
  try {
    const key = await wrapKey(pin, pair.salt, prf);
    pkcs8 = await crypto.subtle.decrypt({ name: "AES-GCM", iv: plain(pair.iv), additionalData: wrapData(pair.credentialId) }, key, pair.sealedPrivate);
  } catch {
    throw new WrongSecret();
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
