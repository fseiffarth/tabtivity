/**
 * Fill the screen for as long as the presenter is mounted.
 *
 * `.deck-presenter` is `position: fixed; inset: 0` inside a window that is
 * maximized but not fullscreen, so without this the talk ran with the desktop
 * panel and app chrome around it (TODO V #99). The prior state is read and
 * restored, never blindly reset: `AppShell` has its own reasons for where the
 * window was. Windows maximizes instead, as `useKeyboard`'s F11 does: real
 * fullscreen there strips the styles Aero Snap and title-bar dragging need.
 */

import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PLATFORM } from "../../../../lib/platform";
import { isServerClient } from "../../../../lib/transport/linkState";

export function useFullscreenHold(enabled = true): void {
  useEffect(() => {
    // The speaker window is the speaker's to arrange (F11 there).
    if (!enabled) return;
    const win = getCurrentWindow();
    let restore: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      try {
        // A browser page has no maximize, whatever OS the server runs.
        if (PLATFORM === "windows" && !isServerClient()) {
          if (await win.isMaximized()) return;
          if (cancelled) return;
          await win.maximize();
          restore = () => void win.unmaximize().catch(() => {});
        } else {
          if (await win.isFullscreen()) return;
          if (cancelled) return;
          await win.setFullscreen(true);
          restore = () => void win.setFullscreen(false).catch(() => {});
        }
        // Unmounted while the change was in flight: undo it now.
        if (cancelled) restore();
      } catch {
        // A window manager that refuses is no reason not to present.
      }
    })();
    return () => {
      cancelled = true;
      restore?.();
    };
  }, [enabled]);
}
