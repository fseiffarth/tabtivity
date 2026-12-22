/**
 * The window plumbing both `?present=` windows share: the deck's audience
 * window (`DeckAudienceApp`) and the PDF present window (`PdfPresentApp`).
 *
 * - **Theme.** Each is its own JS runtime with its own settings store, so it
 *   loads the settings itself and follows the main window's live appearance
 *   broadcast, the bargain `DetachedApp` strikes. Zoom is NOT applied: a
 *   projected surface is sized by the window, not by the editor's zoom.
 * - **Fullscreen and screens.** Whether the window really is fullscreen (the
 *   pointer is hidden only then: a window the WM dropped out of fullscreen
 *   after a display was unplugged needs a pointer to be dragged at all, TODO V
 *   #103) and how many monitors there are, both re-read on every resize.
 * - **Closing.** `beforeClose` runs, and is awaited, before the window goes,
 *   whether `close()` was called or the WM closed it. Tauri awaits a
 *   close-requested handler and only then destroys the window, so an awaited
 *   step is not lost to the teardown it races (TODO V #122). The cost: once a
 *   JS close handler is registered, a WM close goes through the renderer.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { availableMonitors, getCurrentWindow } from "@tauri-apps/api/window";
import { useSettingsStore } from "../../../stores/settings";
import { subscribeTauri, useTauriListener } from "../../../hooks/useTauriListener";
import { useCrossWindowAppearance } from "../../../hooks/useCrossWindowAppearance";
import {
  isMacFullscreenChord,
  isPresentFullscreen,
  leaveSimpleFullscreen,
  setPresentFullscreen,
} from "./presentFullscreen";

export interface PresentWindowOptions {
  /** Assumed until the first read lands: the PDF window opens as a takeover,
   *  the audience window may open windowed on a single monitor. */
  initialFullscreen: boolean;
  /** Drop out of fullscreen when a monitor unplug leaves only one screen (see
   *  `unpluggedToOne`). The audience window wants it; the PDF window, which is
   *  meant to fill the only screen, does not. */
  leaveFullscreenOnUnplug?: boolean;
  /** Awaited before the window goes, by `close()` and by a WM close alike. */
  beforeClose: () => Promise<unknown>;
  /** Set when this is not a window of its own but an overlay in the app's page
   *  (the browser client): `close()` calls it instead of destroying, and the
   *  page's settings are already loaded. */
  onClose?: () => void;
}

export interface PresentWindow {
  fullscreen: boolean;
  /** Connected monitors; 0 until counted. */
  screens: number;
  setFullscreen: (on: boolean) => Promise<void>;
  toggleFullscreen: () => void;
  /** Run `beforeClose`, then destroy this window. */
  close: () => void;
}

/**
 * Did the monitor count just fall to one? That is an unplug, and the WM has
 * moved the still-fullscreen window over the speaker's own screen, where being
 * fullscreen is in the way. A count that was ONE all along is not: pressing F11
 * on a single monitor (a rehearsal on the laptop) must stay fullscreen. 0 means
 * "not counted" on either side and never triggers.
 */
export function unpluggedToOne(before: number, after: number): boolean {
  return before > 1 && after === 1;
}

async function countScreens(): Promise<number> {
  try {
    return (await availableMonitors()).length;
  } catch {
    return 0;
  }
}

export function usePresentWindow({
  initialFullscreen,
  leaveFullscreenOnUnplug = false,
  beforeClose,
  onClose,
}: PresentWindowOptions): PresentWindow {
  const loadSettings = useSettingsStore((s) => s.load);
  const overlay = onClose !== undefined;
  useEffect(() => {
    if (!overlay) void loadSettings({ skipZoom: true });
  }, [loadSettings, overlay]);
  useCrossWindowAppearance();

  const [fullscreen, setFullscreenState] = useState(initialFullscreen);
  const [screens, setScreens] = useState(0);
  const leaveOnUnplugRef = useRef(leaveFullscreenOnUnplug);
  leaveOnUnplugRef.current = leaveFullscreenOnUnplug;

  // Read on mount and on every resize. A projector plugged in mid-talk resizes
  // nothing by itself, but a move to it does, and an unplug moves the window.
  useEffect(() => {
    const win = getCurrentWindow();
    let live = true;
    let seen = 0;
    const sync = async () => {
      try {
        const [fs, count] = await Promise.all([isPresentFullscreen(win), countScreens()]);
        const before = seen;
        if (count) seen = count;
        let now = fs;
        if (fs && leaveOnUnplugRef.current && unpluggedToOne(before, count)) {
          await setPresentFullscreen(win, false);
          now = false;
        }
        if (!live) return;
        setFullscreenState(now);
        if (count) setScreens(count);
      } catch {
        // Nothing to do: the window is where the WM put it either way.
      }
    };
    void sync();
    const unlisten = subscribeTauri(() => win.onResized(() => void sync()));
    return () => {
      live = false;
      unlisten();
    };
  }, []);

  // Esc leaves a browser page's fullscreen on its own, resizing no Tauri window.
  useEffect(() => {
    if (!overlay) return;
    const sync = () => setFullscreenState(document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [overlay]);

  const setFullscreen = useCallback(async (on: boolean) => {
    await setPresentFullscreen(getCurrentWindow(), on).catch(() => {});
    setFullscreenState(on);
  }, []);

  const toggleFullscreen = useCallback(() => {
    void (async () => {
      const fs = await isPresentFullscreen(getCurrentWindow()).catch(() => false);
      await setFullscreen(!fs);
    })();
  }, [setFullscreen]);

  useEffect(() => {
    if (overlay) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isMacFullscreenChord(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleFullscreen();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [overlay, toggleFullscreen]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const beforeCloseRef = useRef(beforeClose);
  beforeCloseRef.current = beforeClose;
  const runBeforeClose = useCallback(
    async () => {
      await Promise.resolve().then(() => beforeCloseRef.current()).catch(() => {});
      if (!onCloseRef.current) await leaveSimpleFullscreen(getCurrentWindow()).catch(() => {});
    },
    [],
  );

  useTauriListener(
    () =>
      getCurrentWindow().onCloseRequested(async () => {
        await runBeforeClose();
      }),
    [runBeforeClose],
  );

  const close = useCallback(() => {
    void (async () => {
      await runBeforeClose();
      if (onCloseRef.current) onCloseRef.current();
      else await getCurrentWindow().destroy().catch(() => {});
    })();
  }, [runBeforeClose]);

  return { fullscreen, screens, setFullscreen, toggleFullscreen, close };
}
