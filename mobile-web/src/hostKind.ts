import { storageDashKey } from "../../src/lib/brand";
import type { TranslationKey } from "../../src/lib/i18n";

/**
 * Whether this phone is paired with a server daemon rather than a desktop's
 * Mobile host. A server never has a window (`GET /api/v1/status` says
 * `server: true`), so the phone words its "no window" notes for a server — the
 * browser client is where the window-only things are done — and leaves out
 * what only a desktop window answers. Kept across launches, like the untested
 * tags, so the first screen of a cold open is worded right before the status
 * probe answers.
 */
const KEY = storageDashKey("on-server");

let onServer = (() => {
  try {
    return localStorage.getItem(KEY) === "true";
  } catch {
    return false;
  }
})();

/** Whether the paired host is a server daemon (last status probe). */
export function isOnServer(): boolean {
  return onServer;
}

/** The status probe's answer; true when it changed what the phone shows. */
export function setOnServer(value: boolean): boolean {
  try { localStorage.setItem(KEY, String(value)); } catch { /* unavailable */ }
  if (onServer === value) return false;
  onServer = value;
  return true;
}

/** The note for a refusal only a window answers: a server's own (it has no
 *  window to open), `offline` while the desktop's window is shut, else `fallback`. */
export function windowRefusalNote(code: string, offline: TranslationKey, fallback: TranslationKey): TranslationKey {
  if (code === "server_no_window") return "mobile.unavailable.serverNoWindowTitle";
  return code === "desktop_unavailable" ? offline : fallback;
}
