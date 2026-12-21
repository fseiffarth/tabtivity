import { useSyncExternalStore } from "react";
import { normalizeUiStyle, useSettingsStore } from "../stores/settings";
import type { UiStyle } from "../types";

/**
 * The interface this window paints (`Settings.ui_style`): Lantern unless the
 * value is `"classic"`. Until the settings load it follows what `index.html`
 * pre-painted from the cache, so a Classic window renders no Lantern chrome
 * for a moment. Lantern chrome renders only under `useUiStyle() === "lantern"` and returns
 * `null` otherwise, so Classic's DOM stays what it was
 * (`docs/context/lantern_ui.md`). Every window follows a change: popouts
 * refresh their store through `listenSettingsChanged`.
 */
export function useUiStyle(): UiStyle {
  return useSettingsStore((s) =>
    s.settings ? normalizeUiStyle(s.settings.ui_style) : prePaintedUiStyle(),
  );
}

/** What `index.html` put on `<html>` before the settings loaded. */
function prePaintedUiStyle(): UiStyle {
  return document.documentElement.getAttribute("data-ui") === "lantern" ? "lantern" : "classic";
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
/** The root attributes that, besides the user's switch, still Lantern:
 *  the CPU paint path and Energy Saver / a blurred window. */
const STILLING_ATTRIBUTES = ["data-software-paint", "data-energy-saver"];

function reducedMotion(): boolean {
  try {
    return window.matchMedia?.(REDUCED_MOTION).matches ?? false;
  } catch {
    return false;
  }
}

function rootStilled(): boolean {
  const root = document.documentElement;
  return root.hasAttribute("data-software-paint") || root.getAttribute("data-energy-saver") === "on";
}

function subscribeMotion(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: STILLING_ATTRIBUTES });
  let media: MediaQueryList | null = null;
  try {
    media = window.matchMedia?.(REDUCED_MOTION) ?? null;
    media?.addEventListener?.("change", onChange);
  } catch {
    media = null;
  }
  return () => {
    observer.disconnect();
    media?.removeEventListener?.("change", onChange);
  };
}

/** Motion is stilled for a reason other than the user's switch. */
function motionStilled(): boolean {
  return reducedMotion() || rootStilled();
}

/**
 * Whether Lantern moves calmly in this window: the "Calm motion" switch
 * (`Settings.lantern_calm`), `prefers-reduced-motion`, the CPU paint path
 * (`[data-software-paint]`, the Linux default) or Energy Saver. Calm drops
 * loops, flights and travelling dots; a component reads this to skip a
 * JS-driven move (a FLIP flight), while CSS loops are stopped by the rules in
 * `styles/lantern-lamp.css` on the same conditions.
 */
export function useLanternCalm(): boolean {
  const setting = useSettingsStore((s) => s.settings?.lantern_calm === true);
  const stilled = useSyncExternalStore(subscribeMotion, motionStilled, () => false);
  return setting || stilled;
}
