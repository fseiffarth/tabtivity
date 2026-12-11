import { openAuthDatabase } from "./auth";
import { BRAND } from "../../src/lib/brand";
import { translateNow } from "../../src/lib/i18n";
import { offlineStore, type OfflineSession } from "./offline/store";
import { PRF_BYTES, type PrfBinding } from "./offline/seal";

const STORE = "keys";
const KEY = "local-unlock-v1";
const ITERATIONS = 210_000;
const PIN_PATTERN = /^\d{4,12}$/;
/** New PINs only. A 4-digit verifier sitting in the same IndexedDB store as the
 * key it gates is ~10,000 offline guesses; existing records keep working. */
export const MIN_NEW_PIN = 6;
/** Guessing is free without this: the verifier is local, so nothing rate-limits
 * an attacker holding the phone. Escalates, caps, and never wipes anything. */
const LOCKOUT_AFTER = 5;
const LOCKOUT_STEP = 15_000;
const LOCKOUT_CAP = 15 * 60_000;

interface LocalUnlockRecord {
  version: 1;
  salt: string;
  verifier: string;
  /** A WebAuthn credential bound to this exact Serve origin. */
  biometricCredentialId?: string;
  /** Whether that credential yields a PRF secret (WebAuthn `prf`), which the
   * offline files need (`offline/seal.ts`): `false` once the browser said it
   * does not, absent while unknown. Not a secret. */
  prf?: boolean;
  /** "device" once the credential is device-bound (`BIOMETRIC_SELECTION`);
   * "passkey" for one enrolled before that whose one-time re-enrollment did
   * not go through. Absent on a record from before either existed, whose
   * credential is a synced passkey still due its one re-enrollment. */
  biometricKind?: "device" | "passkey";
  failedAttempts?: number;
  lockedUntil?: number;
}

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const raw = String.fromCharCode(...view);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

// TypeScript's DOM declarations distinguish a normal ArrayBuffer from a
// SharedArrayBuffer-backed view. These values are freshly copied browser input,
// so give Web Crypto/WebAuthn the ordinary, non-shared form they require.
function arrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let different = 0;
  for (let index = 0; index < left.length; index += 1) different |= left[index]! ^ right[index]!;
  return different === 0;
}

async function pinDigest(pin: string, salt: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2",
    hash: "SHA-256",
    salt: arrayBuffer(salt),
    iterations: ITERATIONS,
  }, key, 256);
  return new Uint8Array(bits);
}

async function readRecord(): Promise<LocalUnlockRecord | null> {
  const database = await openAuthDatabase();
  const record = await new Promise<LocalUnlockRecord | null>((resolve, reject) => {
    const request = database.transaction(STORE).objectStore(STORE).get(KEY);
    request.onsuccess = () => {
      const record = request.result as Partial<LocalUnlockRecord> | undefined;
      resolve(record?.version === 1 && typeof record.salt === "string" && typeof record.verifier === "string" ? record as LocalUnlockRecord : null);
    };
    request.onerror = () => reject(request.error);
  });
  // An older build stored the PIN's length beside the verifier, a free hint
  // to whoever copies the storage: it goes the first time the record is read.
  if (record && "pinLength" in record) {
    const { pinLength: _dropped, ...rest } = record as LocalUnlockRecord & { pinLength?: unknown };
    await saveRecord(rest).catch(() => {});
    return rest;
  }
  return record;
}

async function saveRecord(record: LocalUnlockRecord): Promise<void> {
  const database = await openAuthDatabase();
  await new Promise<void>((resolve, reject) => {
    const request = database.transaction(STORE, "readwrite").objectStore(STORE).put(record, KEY);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export function validPin(pin: string): boolean {
  return PIN_PATTERN.test(pin);
}

export async function hasLocalUnlock(): Promise<boolean> {
  return !!await readRecord();
}

export async function localUnlockBiometricEnabled(): Promise<boolean> {
  return !!(await readRecord())?.biometricCredentialId;
}

export async function platformBiometricAvailable(): Promise<boolean> {
  return typeof PublicKeyCredential !== "undefined"
    && typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === "function"
    && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
}

/**
 * How the fingerprint credential is made. Device-bound, not a discoverable
 * passkey: on Android, Chrome files a `residentKey: "required"` credential in
 * Google Password Manager, and every unlock then opened a Google "Use passkey
 * for …? Continue" sheet before the fingerprint. A non-discoverable credential
 * stays on the phone and is asked for by id (`allowCredentials`), which is all
 * this lock needs — it never has to find the credential without knowing it.
 */
export const BIOMETRIC_SELECTION: AuthenticatorSelectionCriteria = {
  authenticatorAttachment: "platform",
  residentKey: "discouraged",
  requireResidentKey: false,
  userVerification: "required",
};
/** Steers the browser to this phone's own authenticator, past the sheet that
 * offers "use another device" or a password manager to save into. */
export const BIOMETRIC_HINTS = ["client-device"];
/** WebAuthn Level 3 `hints`; this TypeScript types it on the JSON forms only. */
type WithHints<T> = T & { hints: string[] };

/** Tell the password manager a replaced credential is gone, so it neither
 * lists nor offers it again. Chrome 132+; elsewhere a no-op. */
function forgetCredential(credentialId: string): void {
  const signal = (PublicKeyCredential as unknown as {
    signalUnknownCredential?: (options: { rpId: string; credentialId: string }) => Promise<void>;
  }).signalUnknownCredential;
  void signal?.call(PublicKeyCredential, { rpId: location.hostname, credentialId }).catch(() => {});
}

/** A new credential, and what it said of PRF: `prf` whether it has it,
 * `first` its output for the salt asked with, when the browser evaluates
 * PRF at creation already. */
interface Enrolled { id: string; prf: boolean; first?: Uint8Array }

/** The PRF part of a credential's extension results; `undefined` when the
 * browser does not know the extension at all. */
function prfResults(credential: PublicKeyCredential): { enabled?: boolean; first?: Uint8Array } | undefined {
  const prf = credential.getClientExtensionResults?.().prf;
  if (!prf) return undefined;
  const first = prf.results?.first;
  const bytes = !first ? undefined
    : ArrayBuffer.isView(first) ? new Uint8Array(first.buffer, first.byteOffset, first.byteLength).slice()
      : new Uint8Array(first).slice();
  return { enabled: prf.enabled, ...(bytes && bytes.byteLength >= PRF_BYTES ? { first: bytes } : {}) };
}

async function enrollBiometric(prfSalt?: Uint8Array): Promise<Enrolled | null> {
  if (!await platformBiometricAvailable()) return null;
  const publicKey: WithHints<PublicKeyCredentialCreationOptions> = {
    challenge: arrayBuffer(randomBytes(32)),
    rp: { name: `${BRAND.display} Mobile`, id: location.hostname },
    user: {
      id: arrayBuffer(randomBytes(32)),
      name: `${BRAND.slug}-mobile`,
      displayName: `${BRAND.display} Mobile local unlock`,
    },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: BIOMETRIC_SELECTION,
    hints: BIOMETRIC_HINTS,
    attestation: "none",
    timeout: 60_000,
    // The offline files' second secret (`offline/seal.ts`): asked for at
    // creation, where a browser may already evaluate it.
    extensions: { prf: prfSalt ? { eval: { first: arrayBuffer(prfSalt) } } : {} },
  };
  const credential = await navigator.credentials.create({ publicKey }) as PublicKeyCredential | null;
  if (!credential) throw new Error(translateNow("mobile.lock.enrollCancelled"));
  const prf = prfResults(credential);
  return { id: b64url(credential.rawId), prf: prf?.enabled === true || !!prf?.first, ...(prf?.first ? { first: prf.first } : {}) };
}

async function verifyBiometric(credentialId: string, signal?: AbortSignal): Promise<void> {
  const publicKey: WithHints<PublicKeyCredentialRequestOptions> = {
    challenge: arrayBuffer(randomBytes(32)),
    rpId: location.hostname,
    allowCredentials: [{ type: "public-key", id: arrayBuffer(fromB64url(credentialId)) }],
    userVerification: "required",
    hints: BIOMETRIC_HINTS,
    timeout: 60_000,
  };
  const assertion = await navigator.credentials.get({ publicKey, signal });
  if (!assertion) throw new Error(translateNow("mobile.lock.verifyCancelled"));
}

export interface LocalUnlockSetup {
  /** A platform credential was enrolled; it is the default unlock from now on. */
  biometricEnrolled: boolean;
}

/** Configure the app-local lock after pairing. The PIN is never persisted;
 * only a per-device PBKDF2 verifier is stored. When the phone offers a
 * platform authenticator, the enrolled WebAuthn credential becomes the
 * default unlock and the PIN is the fallback. */
export async function configureLocalUnlock(pin: string): Promise<LocalUnlockSetup> {
  if (!validPin(pin) || pin.length < MIN_NEW_PIN) throw new Error(translateNow("mobile.lock.choosePin", { min: MIN_NEW_PIN }));
  const salt = randomBytes(16);
  const verifier = await pinDigest(pin, salt);
  const prfSalt = randomBytes(32);
  const enrolled = await enrollBiometric(prfSalt);
  await saveRecord({
    version: 1, salt: b64url(salt), verifier: b64url(verifier),
    biometricCredentialId: enrolled?.id, biometricKind: enrolled ? "device" : undefined,
    ...(enrolled ? { prf: enrolled.prf } : {}),
  });
  // A new lock: the offline files the old key sealed can never open again,
  // so they go. Where the browser gave the passkey's PRF output at creation,
  // the PIN and it meet here and the new key pair is made at once; otherwise
  // This device → Offline files makes it (`openOfflineFiles`).
  const first = enrolled?.first;
  void (async () => {
    await offlineStore().forget();
    if (enrolled && first) await offlineStore().ensureKey(pin, first, { credentialId: enrolled.id, prfSalt });
  })().catch(() => {});
  return { biometricEnrolled: !!enrolled };
}

/** Exponential backoff after `LOCKOUT_AFTER` misses, capped. Exported so the
 * escalation is testable without a browser keystore. */
export function nextLockout(failedAttempts: number, now: number): number | undefined {
  const over = failedAttempts - LOCKOUT_AFTER;
  return over > 0 ? now + Math.min(LOCKOUT_STEP * 2 ** (over - 1), LOCKOUT_CAP) : undefined;
}

function describeWait(milliseconds: number): string {
  const seconds = Math.ceil(milliseconds / 1_000);
  if (seconds < 60) return seconds === 1 ? translateNow("mobile.lock.waitSecondOne") : translateNow("mobile.lock.waitSeconds", { count: seconds });
  const minutes = Math.ceil(seconds / 60);
  return minutes === 1 ? translateNow("mobile.lock.waitMinuteOne") : translateNow("mobile.lock.waitMinutes", { count: minutes });
}

/** Enroll the platform biometric onto an existing record — the path for a
 * phone whose browser lacked (or refused) an authenticator at setup, which
 * otherwise leaves the lock PIN-only forever. Called after a verified unlock
 * only, never from the locked screen. Failure is not an error: the lock
 * simply stays PIN-only and the next unlock offers again.
 *
 * A credential enrolled as a synced passkey (a record without
 * `biometricKind`) is replaced by a device-bound one, once: it keeps working
 * until the replacement is saved, and a refused replacement is not asked for
 * again — asking at every unlock would be the extra sheet this removes. */
export async function maybeEnrollBiometric(): Promise<boolean> {
  const record = await readRecord();
  if (!record) return false;
  const previous = record.biometricCredentialId;
  if (previous && record.biometricKind) return true;
  try {
    const enrolled = await enrollBiometric();
    if (!enrolled) throw new Error("No platform authenticator.");
    await saveRecord({ ...record, biometricCredentialId: enrolled.id, biometricKind: "device", prf: enrolled.prf });
    if (previous) {
      forgetCredential(previous);
      // The offline files' key pair was wrapped with the old credential's
      // PRF output, which this phone will not be asked for again.
      await offlineStore().forget().catch(() => {});
    }
    return true;
  } catch {
    if (previous) await saveRecord({ ...record, biometricKind: "passkey" }).catch(() => {});
    return !!previous;
  }
}

/** Fingerprint-first unlock: the WebAuthn platform assertion alone resumes
 * the session. The OS rate-limits and hardware-binds biometric attempts, so a
 * PIN lockout deliberately does not block this path — it is the stronger
 * factor and the way back in for a locked-out legitimate user. */
export async function unlockLocalBiometric(signal?: AbortSignal): Promise<void> {
  const record = await readRecord();
  if (!record) throw new Error(translateNow("mobile.lock.setUpFirst"));
  if (!record.biometricCredentialId) throw new Error(translateNow("mobile.lock.biometricNotSetUp"));
  await verifyBiometric(record.biometricCredentialId, signal);
  if (record.failedAttempts || record.lockedUntil) {
    await saveRecord({ ...record, failedAttempts: 0, lockedUntil: undefined });
  }
  // What an older build kept under the PIN alone goes at the next unlock.
  void offlineStore().purgeLegacy();
}

/** PIN fallback unlock, for when the platform authenticator fails or is
 * unavailable. Either factor alone unlocks: the lock guards casual access to
 * an unlocked phone, and the paired signing key is a non-exportable CryptoKey
 * the PIN never encrypted — requiring both here would leave a broken
 * fingerprint sensor with no way in at all. */
export async function unlockLocal(pin: string, now = Date.now()): Promise<void> {
  const record = await readRecord();
  if (!record) throw new Error(translateNow("mobile.lock.setUpFirst"));
  if (typeof record.lockedUntil === "number" && record.lockedUntil > now) {
    throw new Error(translateNow("mobile.lock.tooManyAttempts", { wait: describeWait(record.lockedUntil - now) }));
  }
  if (!validPin(pin)) throw new Error(translateNow("mobile.lock.enterPin"));
  const expected = fromB64url(record.verifier);
  const actual = await pinDigest(pin, fromB64url(record.salt));
  if (!sameBytes(expected, actual)) {
    const failedAttempts = (record.failedAttempts ?? 0) + 1;
    const lockedUntil = nextLockout(failedAttempts, now);
    await saveRecord({ ...record, failedAttempts, lockedUntil });
    throw new Error(lockedUntil
      ? translateNow("mobile.lock.incorrectPinWait", { wait: describeWait(lockedUntil - now) })
      : translateNow("mobile.lock.incorrectPin"));
  }
  if (record.failedAttempts || record.lockedUntil) {
    await saveRecord({ ...record, failedAttempts: 0, lockedUntil: undefined });
  }
  // What an older build kept under the PIN alone goes at the next unlock;
  // the PIN alone never makes a key pair (`openOfflineFiles`).
  void offlineStore().purgeLegacy();
}

/** Whether this phone can keep offline files: its lock passkey must yield a
 * PRF secret. `no` with no passkey, when the browser said its passkey has no
 * PRF, or when it reports no PRF support at all; `unknown` until it was
 * asked (a lock set up before offline files needed it). */
export type OfflinePrfSupport = "yes" | "no" | "unknown";

export async function offlinePrfSupport(): Promise<OfflinePrfSupport> {
  const record = await readRecord();
  if (!record?.biometricCredentialId || record.prf === false) return "no";
  if (record.prf === true) return "yes";
  const capabilities = typeof PublicKeyCredential === "undefined" ? undefined
    : (PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean>> }).getClientCapabilities;
  const known = await capabilities?.call(PublicKeyCredential).catch(() => undefined);
  return known?.["extension:prf"] === false ? "no" : "unknown";
}

/** The passkey's PRF output is not offered on this browser. */
export class PrfUnavailable extends Error {
  constructor() { super(translateNow("mobile.offline.unavailable")); }
}

/** What opening the offline files asks the passkey: the credential and PRF
 * salt of the key pair there is, or a fresh salt when there is none yet
 * (`fresh`: the key pair is made at this opening). `null` when this phone
 * cannot keep offline files (`offlinePrfSupport`). Read before the tap, so
 * the passkey is asked first thing in it (Safari wants the tap's activation). */
export interface OfflineTarget extends PrfBinding { fresh: boolean }

export async function offlineTarget(): Promise<OfflineTarget | null> {
  if (await offlinePrfSupport() === "no") {
    // Nothing may rest here without the passkey's half: an older build's
    // PIN-only files go.
    await offlineStore().purgeLegacy();
    return null;
  }
  const credentialId = (await readRecord())?.biometricCredentialId;
  if (!credentialId) return null;
  const binding = await offlineStore().binding();
  if (binding?.credentialId === credentialId) return { ...binding, fresh: false };
  // Wrapped with a passkey the lock no longer uses: it cannot open again.
  if (binding) await offlineStore().forget();
  return { credentialId, prfSalt: randomBytes(32), fresh: true };
}

/** The passkey's PRF output for `target`'s salt (one fingerprint or screen
 * lock check). `PrfUnavailable`, recorded for next time, when the browser
 * gives none. */
async function offlinePrfSecret(target: PrfBinding): Promise<Uint8Array> {
  const publicKey: WithHints<PublicKeyCredentialRequestOptions> = {
    challenge: arrayBuffer(randomBytes(32)),
    rpId: location.hostname,
    allowCredentials: [{ type: "public-key", id: arrayBuffer(fromB64url(target.credentialId)) }],
    userVerification: "required",
    hints: BIOMETRIC_HINTS,
    timeout: 60_000,
    extensions: { prf: { eval: { first: arrayBuffer(target.prfSalt) } } },
  };
  const assertion = await navigator.credentials.get({ publicKey }) as PublicKeyCredential | null;
  if (!assertion) throw new Error(translateNow("mobile.lock.verifyCancelled"));
  const first = prfResults(assertion)?.first;
  const record = await readRecord().catch(() => null);
  if (record && record.biometricCredentialId === target.credentialId && record.prf !== !!first) {
    await saveRecord({ ...record, prf: !!first }).catch(() => {});
  }
  if (!first) {
    await offlineStore().forget().catch(() => {});
    throw new PrfUnavailable();
  }
  return first;
}

/**
 * Opens the offline files: the passkey first (its PRF output, inside the
 * tap), then the PIN through the lock's own check and lockout, then the key
 * pair — made here when there is none yet, the one place besides lock set-up
 * where the PIN and the passkey meet. Throws the lock's error for a wrong
 * PIN, `PrfUnavailable` without PRF, `WrongSecret` when the files were
 * sealed under another PIN or passkey.
 */
export async function openOfflineFiles(pin: string, target: OfflineTarget): Promise<OfflineSession> {
  const asking = offlinePrfSecret(target);
  void asking.catch(() => {});
  await unlockLocal(pin);
  const prf = await asking;
  if (target.fresh) await offlineStore().ensureKey(pin, prf, target);
  return offlineStore().open(pin, prf);
}
