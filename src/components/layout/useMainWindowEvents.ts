import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { windowRect } from "../../lib/window/coords";
import { nextWindowState } from "../../lib/window/windowState";
import { useSettingsStore } from "../../stores/settings";

/**
 * Snapshot the main window's geometry and persist it if it actually changed, so
 * the backend can reopen the window on the same monitor next launch
 * (`restore_main_window` in lib.rs). What to store — and the subtlety of what to
 * store while MAXIMIZED — lives in `nextWindowState`.
 *
 * Shared by the debounced move/resize listener and the close path: a quit during
 * the debounce window would otherwise lose the user's last move, which is exactly
 * the move they care about.
 */
export async function saveWindowGeometry(): Promise<void> {
  const win = getCurrentWindow();
  // A fullscreen window's rect is just the monitor, not a restore geometry —
  // the user's F11 / fullscreen-button mode or macOS's green button
  // (`lib/window/fullscreenMode`), whose own write this read reflects.
  if (await win.isFullscreen()) return;
  // In the space the backend places windows in (src/lib/window/coords.ts).
  const [rect, maximized] = await Promise.all([windowRect(win, "outer"), win.isMaximized()]);
  const store = useSettingsStore.getState();
  const next = nextWindowState(store.settings?.window_state, rect, maximized);
  if (next) await store.saveWindowState(next);
}

/** The main window's own move/resize/scale events (`AppShell`): bridged into a
 *  DOM `resize`, and its geometry saved once a drag settles. */
export function useMainWindowEvents(settingsLoaded: boolean): void {
  // WebKitGTK doesn't reliably fire DOM 'resize' / ResizeObserver for OS-level
  // window size changes — a fullscreen transition, which on a larger screen
  // jumps the window to the full monitor, or a switch to a differently-sized
  // monitor. Terminals
  // (and other panes) refit off the DOM 'resize' event, so without this they
  // open at the pre-fullscreen size and never refit. Bridge Tauri's reliable
  // window events into a DOM resize event:
  //  - onResized: monitor-size switches while fullscreen, manual drag-resize.
  //  - onScaleChanged: moving to a monitor with a different DPI — the logical
  //    (CSS px) viewport changes but WebKitGTK stays silent.
  // rAF-coalesce the live stream so a manual drag-resize doesn't flood
  // listeners, and add a trailing re-fire: a monitor switch settles the final
  // window geometry a few frames after the event, so a single immediate fire can
  // measure mid-transition.
  useEffect(() => {
    let raf = 0;
    let trailing: ReturnType<typeof setTimeout> | undefined;
    const fire = () => {
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          window.dispatchEvent(new Event("resize"));
        });
      }
      if (trailing) clearTimeout(trailing);
      trailing = setTimeout(() => {
        trailing = undefined;
        window.dispatchEvent(new Event("resize"));
      }, 250);
    };
    const win = getCurrentWindow();
    const unlisteners = [
      subscribeTauri(() => win.onResized(fire)),
      subscribeTauri(() => win.onScaleChanged(fire)),
    ];
    return () => {
      if (raf) cancelAnimationFrame(raf);
      if (trailing) clearTimeout(trailing);
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  // Remember where the user puts the window, so it reopens there. Mirrors the
  // popout's bounds streaming (DetachedApp.tsx): a drag fires a storm of events,
  // so debounce and write once it settles. Gated on `settingsLoaded` because the
  // save diffs against the currently-saved rect to skip no-op writes, and before
  // load there is nothing to diff against.
  useEffect(() => {
    if (!settingsLoaded) return;
    const win = getCurrentWindow();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void saveWindowGeometry().catch(() => {});
      }, 300);
    };
    const unlisteners = [
      subscribeTauri(() => win.onMoved(schedule)),
      subscribeTauri(() => win.onResized(schedule)),
    ];
    return () => {
      if (timer) clearTimeout(timer);
      unlisteners.forEach((fn) => fn());
    };
  }, [settingsLoaded]);
}
