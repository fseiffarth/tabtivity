/**
 * The browser client's `presenter_inhibit_sleep`: the Screen Wake Lock API.
 * One global, idempotent hold, as the backend's. A browser drops the lock when
 * the page is hidden, so it is taken again on the way back while still held.
 * A browser without the API, or a refused request, just leaves the screen to
 * its own timer.
 */
interface Sentinel {
  release(): Promise<void>;
}
interface WakeLockNavigator {
  wakeLock?: { request(type: "screen"): Promise<Sentinel> };
}

let held = false;
let sentinel: Sentinel | null = null;

async function take(): Promise<void> {
  const api = (navigator as unknown as WakeLockNavigator).wakeLock;
  if (!api || document.visibilityState !== "visible") return;
  try {
    const next = await api.request("screen");
    // Released, or taken twice, while the request was in flight.
    if (!held || sentinel) void next.release().catch(() => {});
    else sentinel = next;
  } catch {
    // Refused (battery saver, permissions policy).
  }
}

function drop(): void {
  const current = sentinel;
  sentinel = null;
  void current?.release().catch(() => {});
}

function onVisibility(): void {
  // The hidden page's sentinel is already released by the browser.
  if (document.visibilityState !== "visible") drop();
  else if (held && !sentinel) void take();
}

export function holdWakeLock(): Promise<void> {
  if (!held) {
    held = true;
    document.addEventListener("visibilitychange", onVisibility);
  }
  return sentinel ? Promise.resolve() : take();
}

export function releaseWakeLock(): void {
  held = false;
  document.removeEventListener("visibilitychange", onVisibility);
  drop();
}
