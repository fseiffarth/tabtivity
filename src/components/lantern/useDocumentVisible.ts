import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

const visibleNow = () => !document.hidden;

/** Whether this window is on screen (`document.hidden`, a minimised or
 *  tray-hidden window is not): Lantern's always-on chrome (the Quay, the Tide,
 *  Threads) holds its reads and clocks while it is not, and catches up on show. */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribe, visibleNow, () => true);
}
