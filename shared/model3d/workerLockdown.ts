// Takes the network and thread-spawning globals out of the parse Worker before
// any loader runs. A model file is untrusted, and the parse needs none of
// these: no model loader is ever pointed at a URL (a GLB with a `uri` is
// refused; its images are carried as bytes), but a loader bug must not become
// a request. The desktop's worker script is served with no CSP at all, and on
// the phone and the web page a same-origin `fetch` would carry the session's
// cookies, so the globals are removed here as a layer of their own, beside
// `BlobGate`. Imported first by `parseWorker.ts`; a test calls
// `lockdownGlobals` on a stand-in scope.

/** On `navigator`: a beacon is a request, and `serviceWorker` is an object in a
 *  WebKit worker. */
export const LOCKED_NAVIGATOR = ["sendBeacon", "serviceWorker"] as const;

export const LOCKED_GLOBALS = [
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "indexedDB",
  "caches",
  "BroadcastChannel",
  "Worker",
  "SharedWorker",
  "importScripts",
] as const;

type Scope = Record<string, unknown> & { navigator?: Record<string, unknown> };

function remove(target: Record<string, unknown>, name: string): void {
  try {
    delete target[name];
  } catch {
    /* not configurable here: the definition below still shadows it */
  }
  try {
    Object.defineProperty(target, name, { value: undefined, writable: false, configurable: false });
  } catch {
    /* already locked */
  }
}

/** Remove the globals from `scope` (the worker's `self`). */
export function lockdownGlobals(scope: Scope): void {
  for (const name of LOCKED_GLOBALS) remove(scope, name);
  if (scope.navigator) for (const name of LOCKED_NAVIGATOR) remove(scope.navigator, name);
}

// Only inside a dedicated worker: never on a page that happens to import this
// (the tests, the no-Worker fallback).
if (typeof WorkerGlobalScope !== "undefined" && typeof self !== "undefined" && self instanceof WorkerGlobalScope) {
  lockdownGlobals(self as unknown as Scope);
}
