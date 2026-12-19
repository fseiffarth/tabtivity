/// <reference types="vite/client" />
// Bytes → a `ParsedModel`, for STL, OBJ, PLY and GLB, parsed in a Worker.
//
// The parse (byte cap, preflight, the stock loaders, normals, the GLB
// flattening, the triangle re-count) runs in `parseWorker.ts`, so a legitimate
// file near the caps stalls no tab and a parse that runs away can be stopped:
// the Worker is terminated. What comes back is plain data (`wire.ts`) that this
// side checks once (`readReply`) and builds into a scene (`rebuildModel`),
// decoding a GLB's textures through an `<img>` (the one decode the pages' CSP
// allows). Without a `Worker` (jsdom, a very old webview) the same pipeline
// runs on the calling thread, handler included, so the checks are the same.
//
// This file imports no loader: the loaders live in `loaders.ts`, reached only
// from the Worker bundle (or the no-Worker fallback's lazy chunk).

import { ModelError } from "./errors";
import type { ModelFormat } from "./formats";
import { isAsciiModel, modelByteCap, modelTriangleCap, type ModelHost } from "./limits";
import { rebuildModel, type ImageDecoder } from "./rebuild";
import type { ParsedModel } from "./scene";
import { readReply, type WireRequest } from "./wire";

export type { ParsedModel } from "./scene";

/** A parse that takes longer than this is stopped (the Worker terminated). */
export const PARSE_TIMEOUT_MS = 60_000;

export interface ParseOptions {
  /** Which host's caps apply (file size and triangles). Default `desktop`. */
  host?: ModelHost;
  /** Software paint: the triangle cap drops to 1 M. */
  lowPower?: boolean;
  /** Overrides the triangle cap (tests; hosts use `host`/`lowPower`). */
  maxTriangles?: number;
  /** Abort terminates the Worker and rejects with an `AbortError`. A host
   *  passes one and aborts it when the load is cancelled, the view unmounts or
   *  a newer load starts. */
  signal?: AbortSignal;
  /** Move `bytes` into the Worker (the caller's buffer is detached) instead of
   *  copying them. Default false: the caller keeps its buffer. */
  transfer?: boolean;
  /** Tests: how a GLB's embedded image is decoded. */
  decodeImage?: ImageDecoder;
}

function abortError(): DOMException {
  return new DOMException("The model load was cancelled", "AbortError");
}

/** The parse Worker. A build is a classic worker (the phone's safari14 target
 *  has no module workers); the dev server serves the file as ES modules, which
 *  only a module worker can load. Vite replaces `import.meta.env.DEV` before it
 *  looks for the two `new Worker` sites, so a build keeps one worker file. */
function makeWorker(): Worker {
  if (import.meta.env.DEV) return new Worker(new URL("./parseWorker.ts", import.meta.url), { type: "module" });
  return new Worker(new URL("./parseWorker.ts", import.meta.url));
}

/** One Worker, one request, one reply. The Worker is terminated on every exit:
 *  the reply, a crash, a failed load, a reply it could not clone, an abort, a
 *  constructor that throws. `settled` makes the first of them the only one, so a
 *  late reply never resolves anything. The caller guarantees `signal` is not
 *  aborted yet (a pre-aborted call creates no Worker). */
function inWorker(request: WireRequest, signal: AbortSignal, why: () => unknown, transfer: boolean): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let worker: Worker | null = null;
    let settled = false;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        worker.terminate();
        worker = null;
      }
      settle();
    };
    const onAbort = (): void => finish(() => reject(why()));
    const broke = (detail: string) => (): void => finish(() => reject(new ModelError("parse_failed", { detail })));
    signal.addEventListener("abort", onAbort);
    try {
      worker = makeWorker();
    } catch {
      broke("the parser could not start")();
      return;
    }
    worker.onmessage = (event: MessageEvent): void => finish(() => resolve(event.data));
    // A failed script load (offline, a refused origin) and a crash both land
    // here. Its message is never read, let alone logged (S8).
    worker.onerror = (event: ErrorEvent): void => {
      event.preventDefault?.();
      broke("the parser stopped")();
    };
    worker.onmessageerror = broke("the parser sent a reply that could not be read");
    try {
      worker.postMessage(request, transfer ? [request.bytes] : []);
    } catch {
      broke("the parser could not be given the file")();
    }
  });
}

// -- At most N parses at once, behind an abort-aware queue ------------------------

/** Parses running at once per host: one, so a tab restore (or two big files)
 *  never holds twice the caps. */
export const PARSE_SLOTS: Record<ModelHost, number> = { desktop: 1, phone: 1 };
const running: Record<ModelHost, number> = { desktop: 0, phone: 0 };
const waiting: Record<ModelHost, Array<() => void>> = { desktop: [], phone: [] };

/** A slot for `host`, or a rejection when `signal` aborts while waiting. The
 *  returned function gives it back (once). */
function acquire(host: ModelHost, signal: AbortSignal | undefined): Promise<() => void> {
  const release = (): (() => void) => {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      running[host]--;
      waiting[host].shift()?.();
    };
  };
  if (running[host] < PARSE_SLOTS[host]) {
    running[host]++;
    return Promise.resolve(release());
  }
  return new Promise((resolve, reject) => {
    const turn = (): void => {
      signal?.removeEventListener("abort", onAbort);
      running[host]++;
      resolve(release());
    };
    const onAbort = (): void => {
      const at = waiting[host].indexOf(turn);
      if (at >= 0) waiting[host].splice(at, 1);
      reject(abortError());
    };
    waiting[host].push(turn);
    signal?.addEventListener("abort", onAbort);
  });
}

/** The same handler on this thread, for a page with no Worker. */
async function inline(request: WireRequest, signal: AbortSignal, why: () => unknown): Promise<unknown> {
  const { handleParse } = await import("./parseHandler");
  if (signal.aborted) throw why();
  const { reply } = await handleParse(request);
  if (signal.aborted) throw why();
  return reply;
}

/** Parse a model file. Throws `ModelError`: `too_large` (by file size, before
 *  anything is read or copied; or by triangles), `parse_failed`,
 *  `compressed_glb`, `empty`; or an `AbortError` when `options.signal` aborts.
 *  On success the caller owns the result and must either show it in a stage or
 *  call `dispose()`.
 *
 *  A model file is untrusted input. The file-size cap is checked here, before
 *  the Worker sees a byte; the headers' declared counts before a loader
 *  allocates (in the Worker); nothing is ever fetched; and the reply is
 *  checked and re-counted before anything is built from it. A Worker that
 *  crashes, fails to load, or sends a malformed reply is `parse_failed`: a
 *  hostile file never gets a second go on this thread. */
export async function parseModel(
  bytes: ArrayBuffer,
  format: ModelFormat,
  options: ParseOptions = {},
): Promise<ParsedModel> {
  const host = options.host ?? "desktop";
  const maxTriangles = options.maxTriangles ?? modelTriangleCap(host, options.lowPower);
  const byteLimit = modelByteCap(format, host, isAsciiModel(format, bytes));
  if (bytes.byteLength > byteLimit) {
    throw new ModelError("too_large", { bytes: bytes.byteLength, byteLimit });
  }
  if (options.signal?.aborted) throw abortError();

  // Waiting for a slot is not parse time: the timeout starts once it is ours.
  const release = await acquire(host, options.signal);
  // One signal for the rest: the caller's abort and the timeout.
  const run = new AbortController();
  let reason: unknown = abortError();
  const onCallerAbort = (): void => { reason = abortError(); run.abort(); };
  options.signal?.addEventListener("abort", onCallerAbort);
  if (options.signal?.aborted) onCallerAbort();
  const timer = setTimeout(() => {
    reason = new ModelError("parse_failed", { detail: "took too long" });
    run.abort();
  }, PARSE_TIMEOUT_MS);
  const why = (): unknown => reason;

  try {
    const request: WireRequest = { kind: "parse", bytes, format, host, maxTriangles };
    if (run.signal.aborted) throw why();
    const reply = typeof Worker === "undefined"
      ? await inline(request, run.signal, why)
      : await inWorker(request, run.signal, why, options.transfer === true);
    const wire = readReply(reply, { host, maxTriangles, format });
    const model = await rebuildModel(wire, { signal: run.signal, decode: options.decodeImage });
    if (run.signal.aborted) {
      model.dispose();
      throw why();
    }
    return model;
  } catch (e) {
    // An abort or the timeout that interrupted the rebuild: the cause, not its symptom.
    if (run.signal.aborted) throw reason;
    if (e instanceof ModelError || e instanceof DOMException) throw e;
    throw new ModelError("parse_failed", { detail: e instanceof Error ? e.message : String(e) });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onCallerAbort);
    release();
  }
}
