/**
 * Keep the projector awake for as long as the calling component is mounted.
 *
 * A long Q&A pause has no input at all, and the screensaver does not know a
 * talk is a talk. The backend holds a `systemd-inhibit` child on Linux,
 * `caffeinate` on macOS and a `SetThreadExecutionState` thread on Windows
 * (`commands/presenter.rs`); the hold is global and idempotent, so the deck
 * presenter and the PDF present window can both take it.
 *
 * `reason` is read once, at mount: it is shown by the OS, not by the app, so
 * it is plain English rather than an i18n string.
 */

import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Release the hold. Awaitable, for a window about to `destroy()` itself:
 *  that takes the renderer with it, so an unmount cleanup after it is not
 *  guaranteed to run. Never rejects. */
export function releaseScreenAwake(): Promise<void> {
  const done = () => {};
  try {
    return Promise.resolve(invoke("presenter_release_sleep")).then(done, done);
  } catch {
    return Promise.resolve();
  }
}

export function useScreenAwake(reason: string): void {
  useEffect(() => {
    void invoke("presenter_inhibit_sleep", { reason }).catch(() => {});
    return () => void releaseScreenAwake();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only: the reason is fixed per window
  }, []);
}
