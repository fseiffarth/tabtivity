// The phone's interface: Classic or Lantern (`docs/context/lantern_ui.md`),
// chosen on the phone and kept there, the way `theme.ts` keeps the theme.
// Unset, it follows the desktop's `Settings.ui_style`, which `/status` reports
// and this module caches, so a cold open paints in the right interface before
// the first request answers. Night or Day follows the phone's own theme
// (`lantern.css`); Calm motion is this phone's own switch.

import { readChoice, readFlag, writeChoice, writeFlag } from "./prefs";

export type DesktopUiStyle = "classic" | "lantern";
/** What the phone can be set to: an interface, or "whatever the desktop uses". */
export type PhoneUiStyle = "desktop" | DesktopUiStyle;
export const PHONE_UI_STYLES: readonly PhoneUiStyle[] = ["desktop", "classic", "lantern"];

const isDesktopUiStyle = (value: unknown): value is DesktopUiStyle => value === "classic" || value === "lantern";
const isPhoneUiStyle = (value: unknown): value is PhoneUiStyle => value === "desktop" || isDesktopUiStyle(value);

export function readPhoneUiStyle(): PhoneUiStyle {
  return readChoice("uiStyle", isPhoneUiStyle, "desktop");
}

export function readDesktopUiStyle(): DesktopUiStyle {
  return readChoice("desktopUiStyle", isDesktopUiStyle, "classic");
}

/** The phone's Calm motion switch, off unset. */
export function readLanternCalm(): boolean {
  return readFlag("lanternCalm");
}

/** The interface to paint. */
export function resolvePhoneUiStyle(choice: PhoneUiStyle, desktop: DesktopUiStyle): DesktopUiStyle {
  return choice === "desktop" ? desktop : choice;
}

/** Set `data-ui="lantern"` (and `data-calm="on"` with the switch on) on the
 * phone's root, or take both off for Classic, so a Classic phone's root keeps
 * exactly the attributes it had before Lantern. Reduced motion is the CSS's
 * own (`lantern-lamp.css`); the phone has no CPU paint path. */
export function applyPhoneUiStyle(): void {
  const lantern = resolvePhoneUiStyle(readPhoneUiStyle(), readDesktopUiStyle()) === "lantern";
  const root = document.documentElement;
  if (lantern) root.setAttribute("data-ui", "lantern");
  else root.removeAttribute("data-ui");
  if (lantern && readLanternCalm()) root.setAttribute("data-calm", "on");
  else root.removeAttribute("data-calm");
}

export function setPhoneUiStyle(choice: PhoneUiStyle): void {
  writeChoice("uiStyle", choice);
  applyPhoneUiStyle();
}

export function setLanternCalm(on: boolean): void {
  writeFlag("lanternCalm", on);
  applyPhoneUiStyle();
}

/** The desktop's interface as `/status` reported it. Repaints only on a
 * change, and only matters while the phone follows the desktop. Anything but
 * the two words (an older host sends none) is ignored rather than cached. */
export function noteDesktopUiStyle(value: unknown): void {
  if (!isDesktopUiStyle(value) || value === readDesktopUiStyle()) return;
  writeChoice("desktopUiStyle", value);
  applyPhoneUiStyle();
}

/** Lantern moves calmly on this phone: the switch, or the OS's reduced motion. */
export function phoneLanternCalm(): boolean {
  if (readLanternCalm()) return true;
  try {
    return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  } catch {
    return false;
  }
}
