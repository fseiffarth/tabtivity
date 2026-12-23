// The one request path of the phone's API and everything it holds between
// calls (the session and project-gone handlers, the connect trace). The other
// parts import it; nothing here may be copied into one of them.
import { storageKey } from "../../../src/lib/brand";

export class ApiError extends Error {
  /** `detail`: the refusal's whole body, for a route whose refusal carries
   * more than its code (Mark up's `undo_conflict` names the files). */
  constructor(public status: number, public code: string, public detail?: unknown) { super(code); }
}

/** Set by the app root. A session slides out after a quiet quarter hour and
 * vanishes when the mobile host restarts. The handler answers whether it
 * renewed the session silently — the device key signs a fresh challenge, no
 * PIN — in which case the request that met the 401 is sent once more; when it
 * could not, the app has already moved to its lock screen. */
let onUnauthorized: (() => Promise<boolean>) | undefined;

export function setUnauthorizedHandler(handler: (() => Promise<boolean>) | undefined): void {
  onUnauthorized = handler;
}

/** Set by the app root: told the id of a project the host answered
 * `project_not_found` for — gone, or no longer shared with this phone — so
 * what the phone kept for it (its covers) goes too. */
let onProjectGone: ((projectId: string) => void) | undefined;

export function setProjectGoneHandler(handler: ((projectId: string) => void) | undefined): void {
  onProjectGone = handler;
}

/** The project a `/api/v1/projects/{id}/…` path names. */
function projectOfPath(path: string): string | null {
  const match = /^\/api\/v1\/projects\/([^/?#]+)/.exec(path);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** Renew the session the way a 401 would, for a caller that met the lapse
 * elsewhere — the terminal socket's `session_expired` close. */
export function recoverSession(): Promise<boolean> {
  return onUnauthorized?.() ?? Promise.resolve(false);
}

/** A stalled socket on bad signal would otherwise hang a screen forever; the
 * splash in particular had no way back. */
export const REQUEST_TIMEOUT = 10_000;

/* Deadlines for the routes whose far side may rightly take longer than
 * `REQUEST_TIMEOUT`. Each sits above the whole budget the host can spend
 * before it answers, so the host's own stated failure (`launch_pending`,
 * `mail_fetch_failed`, `callback_timeout`) is what the reader sees — at the
 * default these routes gave up first and said "Your desktop didn't answer"
 * about an action that then completed anyway. The budgets are the sidecar's:
 * `admin::desktop_call` allows 2 s to reach the desktop plus the request's
 * `DesktopRequest::response_timeout` (`protocol.rs`). Change one side and the
 * other must follow; `MobileApiDeadlines.test.ts` pins the relation. */

/** A search of a project's tree on its remote host: the sidecar walks it for
 * up to 10 s over the desktop's connection (`host_files::SEARCH_DEADLINE`),
 * then answers what it found, which a 10 s deadline here would throw away and
 * call a failure. */
export const HOST_SEARCH_TIMEOUT = 20_000;
/** A tab the desktop opens — a create, a reopen, a sign-in tab: 2 s connect +
 * 10 s for the desktop's answer (`response_timeout` default), then up to 5 s
 * of the sidecar polling its catalog for the new row (`created_through_desktop`
 * in `host.rs`, 40 × 125 ms plus the reads themselves). */
export const TAB_CREATE_TIMEOUT = 25_000;
/** Opening a scope, or a tab in it (`POST …/activate`). With no window, a
 * Tabby chat that has no process is started right there
 * (`headless::start_chat`): the whole launch a create runs, so the create's
 * deadline. At the default the phone gave up while the chat was still coming
 * up and asked whether Tailscale was on. */
export const ACTIVATE_TIMEOUT = TAB_CREATE_TIMEOUT;
/** Opening a mail message, or flagging one: 2 s connect + 35 s
 * (`response_timeout` for `MailMessage`/`MailMark` — a first open may fetch
 * the body over IMAP). */
export const MAIL_MESSAGE_TIMEOUT = 40_000;
/** Sending a reply: 2 s connect + 65 s (`MailReply` talks to SMTP and IMAP). */
export const MAIL_REPLY_TIMEOUT = 70_000;
/** Completing a reply as it is typed (or warming the model for it): 2 s
 * connect + 20 s (`response_timeout` for `MailComplete` — the window fills the
 * original's context within 6 s, then runs the model within 5 s). */
export const MAIL_COMPLETE_TIMEOUT = 25_000;
/** Handing an agent CLI its sign-in callback: the CLI exchanges the code with
 * its provider before it answers, and the sidecar waits 20 s for that
 * (`sign_in::CALLBACK_TIMEOUT`). */
export const SIGN_IN_CALLBACK_TIMEOUT = 25_000;
/** The pause before a read dropped in transit goes out again. */
const READ_RETRY_DELAY = 400;

/** A deadline, ours or the caller's. `AbortSignal.timeout` rejects the fetch
 * with a `TimeoutError`, not an `AbortError`, so testing the name alone
 * reported every stalled request as `offline` — "is Tailscale on?" for what
 * was a slow answer. The error's shape is still the browser's to choose — a
 * phone reported "warm-up failed after 10000 ms", the deadline to the
 * millisecond, as a failure — so the signal that carried the deadline is
 * asked first: if it fired, this was a stall, whatever the rejection says. */
function aborted(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError");
}

function withTimeout(signal: AbortSignal | null | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  // Pre-Baseline fallback: falling back to the caller's signal alone silently
  // dropped the timeout, reintroducing the forever-hung screen on bad signal.
  const both = new AbortController();
  const abort = () => both.abort();
  if (signal.aborted || timeout.aborted) abort();
  signal.addEventListener("abort", abort);
  timeout.addEventListener("abort", abort);
  return both.signal;
}

/**
 * Put the connection to the host to work, answer unread. The browser keeps the
 * HTTP/2 connection it had before the phone slept, and only finds out that it
 * died by sending on it and waiting out a liveness ping. Sent the moment the
 * app is back in front of the reader, that wait runs while they are still at
 * the fingerprint sheet rather than after it, on the sign-in. `/healthz` is
 * unauthenticated and the service worker leaves it alone.
 */
export function primeConnection(): void {
  const started = performance.now();
  traceConnect(navigator.onLine === false ? "warm-up sent (browser says offline)" : "warm-up sent");
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT);
  void fetch("/healthz", { cache: "no-store", signal })
    .then((response) => traceConnect(`warm-up ${response.status} after ${Math.round(performance.now() - started)} ms${hopOf("/healthz")}`))
    .catch((error: unknown) => traceConnect(`warm-up ${aborted(error, signal) ? "timed out" : "failed"} after ${Math.round(performance.now() - started)} ms`));
}

/**
 * Where the time went on the way in: the warm-up, the lock's logout, each
 * sign-in request with its outcome, stamped from the moment the app started
 * or last came to the front. The slow "Connecting…" splash and the failure
 * splash show it, so a slow unlock can be read off the phone instead of
 * guessed at from the desktop.
 *
 * A new stamp origin keeps the lines before it: coming to the front used to
 * clear them, and a fingerprint sheet that hid the page took the warm-up's
 * outcome with it. The reload a failed connect asks for carries them across
 * (`carryConnectTrace`), so the splash after it shows both pages' attempts.
 */
let traceOrigin = 0;
let trace: string[] = [];
const TRACE_LINES = 32;
const CARRIED_TRACE_KEY = storageKey("mobile.connectTrace");

export function traceConnect(event: string, restart = false): void {
  const now = performance.now();
  if (restart) {
    traceOrigin = now;
    if (trace.length > 0) trace = [...trace, "—"];
    // Lookups by path (`hopOf`) read the newest entry; a full buffer would
    // stop taking new ones and leave them reading a stale one.
    try { performance.clearResourceTimings(); } catch { /* no resource timing */ }
  }
  trace = [...trace, `${((now - traceOrigin) / 1000).toFixed(1)} s  ${event}`].slice(-TRACE_LINES);
}

export function connectTrace(): readonly string[] {
  return trace;
}

/** Keep this page's trace for the next one: the reload a failed connect asks for. */
export function carryConnectTrace(): void {
  try {
    sessionStorage.setItem(CARRIED_TRACE_KEY, JSON.stringify(trace));
  } catch {
    // The next page starts its own trace, as it always did.
  }
}

/** Start this page's trace from the one the page before it carried, if any. One-shot. */
export function takeCarriedTrace(): void {
  try {
    const carried: unknown = JSON.parse(sessionStorage.getItem(CARRIED_TRACE_KEY) ?? "null");
    sessionStorage.removeItem(CARRIED_TRACE_KEY);
    if (Array.isArray(carried)) trace = carried.filter((line): line is string => typeof line === "string").slice(-TRACE_LINES);
  } catch {
    // Unreadable: nothing carried.
  }
}

/**
 * The protocol the newest request to `path` went over, for the trace: `h2`
 * means it rode the one shared connection that may be the stale one from
 * before the phone slept, `http/1.1` a pooled socket of its own. Empty when
 * the browser recorded no timing for it (a cancelled request, an old browser).
 */
export function hopOf(path: string): string {
  try {
    const entries = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      if (new URL(entries[index].name, location.href).pathname !== path) continue;
      const protocol = entries[index].nextHopProtocol;
      return protocol ? ` (${protocol})` : "";
    }
  } catch {
    // No resource timing here.
  }
  return "";
}

/** `timeoutMs` overrides the default deadline for the routes that need a
 * longer one (`getAgentStatus`, and the constants under `REQUEST_TIMEOUT`);
 * everything else keeps `REQUEST_TIMEOUT`, because a screen with no way back
 * is worse than a failed request. */
export async function api<T>(path: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT, retried = false): Promise<T> {
  let signal: AbortSignal | undefined;
  // The body is read inside the send: a connection that drops, or a deadline
  // that fires, while the answer is still streaming in is the same stall or
  // drop as one before the headers — it used to be reported as a malformed
  // answer ("the desktop answered in a form this app doesn't know") and was
  // never resent. Only a body that arrived and isn't JSON is malformed.
  const send = async () => {
    signal = withTimeout(init?.signal, timeoutMs);
    const answer = await fetch(path, {
      ...init,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    let parsed: { error?: string } | undefined;
    try {
      parsed = await answer.json() as { error?: string };
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      parsed = undefined;
    }
    return { response: answer, body: parsed };
  };
  let response: Response;
  let body: { error?: string } | undefined;
  try {
    ({ response, body } = await send());
  } catch (error) {
    if (aborted(error, signal)) throw new ApiError(0, "timeout");
    // A read the network dropped before or during its answer — the browser abandons
    // what is in flight when the phone's network changes, which is what the
    // Tailscale app bringing its tunnel back after a wake looks like — goes
    // out once more. Only a read: a write may have landed before the drop.
    if ((init?.method ?? "GET").toUpperCase() !== "GET" || init?.signal?.aborted) throw new ApiError(0, "offline");
    await new Promise((resolve) => { setTimeout(resolve, READ_RETRY_DELAY); });
    try {
      ({ response, body } = await send());
    } catch (again) {
      throw new ApiError(0, aborted(again, signal) ? "timeout" : "offline");
    }
  }
  if (response.status === 401 && !path.startsWith("/api/v1/auth/") && path !== "/api/v1/pair") {
    // Once: a 401 on the retry means the renewed session is refused too.
    if (!retried && await onUnauthorized?.()) return api<T>(path, init, timeoutMs, true);
  }
  if (response.status === 404 && body?.error === "project_not_found") {
    const gone = projectOfPath(path);
    if (gone) onProjectGone?.(gone);
  }
  if (!response.ok) throw new ApiError(response.status, body?.error ?? "request_failed", body);
  // A truncated body on a 200 used to become `{}` and reach callers as `T`,
  // which then read `undefined.map` and white-screened the whole app.
  // Valid JSON that is no object (`null`, a number) is the same: callers read
  // fields off `T`.
  if (typeof body !== "object" || body === null) throw new ApiError(response.status, "malformed_response");
  return body as T;
}

/** The desktop made the change, but the refreshed list it answers a write with
 * was too large to relay (`admin::APPLIED_RESPONSE_TOO_LARGE`). Not a failed
 * write: sending it again would apply it twice. */
const APPLIED_RESPONSE_TOO_LARGE = "applied_response_too_large";

/** Whether a failed write was in fact made — its list just could not be shown.
 * A screen then clears its form exactly as on success, and offers no retry. */
export function wasApplied(reason: unknown): boolean {
  return reason instanceof ApiError && reason.code.startsWith("applied_");
}

/** A write that answers with its refreshed list. When the desktop applied it
 * but could not relay that list, the list is read through `reload` — the
 * ordinary read route, with that route's own fallbacks — and the caller sees a
 * plain success. A reload that fails too still says the change was made
 * (`wasApplied`), with a code of the phone's own for the sentence. */
export async function reloadIfApplied<T>(write: Promise<T>, reload: () => Promise<T>): Promise<T> {
  try {
    return await write;
  } catch (reason) {
    if (!(reason instanceof ApiError) || reason.code !== APPLIED_RESPONSE_TOO_LARGE) throw reason;
    try {
      return await reload();
    } catch (again) {
      const tooLarge = again instanceof ApiError && again.code === "response_too_large";
      throw new ApiError(reason.status, tooLarge ? "applied_list_too_large" : "applied_reload_failed");
    }
  }
}
/** A photo over a cellular link is not a 10-second request. */
const UPLOAD_TIMEOUT = 120_000;

/** POSTs a raw file to one of the desktop's drop boxes and returns the status
 * and JSON body, mapping a refusal to the desktop's wire code. */
export async function postFile<T>(url: string, file: Blob, retried = false): Promise<[number, T | undefined]> {
  let response: Response;
  const signal = AbortSignal.timeout(UPLOAD_TIMEOUT);
  try {
    response = await fetch(url, {
      method: "POST",
      body: file,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: { "Content-Type": file.type || "application/octet-stream" },
    });
  } catch (error) {
    if (aborted(error, signal)) throw new ApiError(0, "timeout");
    throw new ApiError(0, "offline");
  }
  let body: (T & { error?: string }) | undefined;
  try {
    body = await response.json() as typeof body;
  } catch {
    body = undefined;
  }
  if (response.status === 401 && !retried && await onUnauthorized?.()) return postFile<T>(url, file, true);
  // A body past the route's limit is refused before the desktop reads it: a
  // bare 413 with no code (only a phone that skipped the size check sees it).
  if (!response.ok) throw new ApiError(response.status, body?.error ?? (response.status === 413 ? "file_too_large" : "request_failed"), body);
  return [response.status, body];
}

/** A bake of a long PDF takes a while on the desktop (its own deadline is 20 s). */
export const MARKUP_TIMEOUT = 60_000;
