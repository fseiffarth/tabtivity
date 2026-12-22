/**
 * Fullscreen of a `?present=` window. On macOS the window may be in "simple"
 * fullscreen (used when displays share one Space), which the webview's own
 * `isFullscreen`/`setFullscreen` miss, so the backend is asked: a presentation
 * window calling `open_presenter_window` with its own label
 * (`commands/presenter.rs`). Elsewhere these are the window's own calls.
 */

import { invoke } from "@tauri-apps/api/core";
import type { Window } from "@tauri-apps/api/window";
import { PLATFORM } from "../../../lib/platform";
import { isServerClient } from "../../../lib/transport/linkState";

const viaBackend = () => PLATFORM === "macos" && !isServerClient();

async function ownFullscreen(win: Window, fullscreen?: boolean): Promise<boolean> {
  const state = await invoke<string>("open_presenter_window", { label: win.label, fullscreen });
  return state === "fullscreen";
}

export async function isPresentFullscreen(win: Window): Promise<boolean> {
  if (await win.isFullscreen()) return true;
  return viaBackend() ? ownFullscreen(win) : false;
}

export async function setPresentFullscreen(win: Window, on: boolean): Promise<void> {
  if (viaBackend()) await ownFullscreen(win, on);
  else await win.setFullscreen(on);
}

/** Before the window is destroyed: simple fullscreen hides the menu bar and
 *  Dock until it is left. A natively fullscreen window needs nothing. */
export async function leaveSimpleFullscreen(win: Window): Promise<void> {
  if (!viaBackend() || (await win.isFullscreen())) return;
  await ownFullscreen(win, false);
}

/** ⌃⌘F, the macOS fullscreen chord. The menu's own item cannot leave simple
 *  fullscreen, so presentation windows take the key themselves. */
export function isMacFullscreenChord(e: KeyboardEvent): boolean {
  return viaBackend() && e.ctrlKey && e.metaKey && !e.altKey && !e.shiftKey && e.code === "KeyF";
}
