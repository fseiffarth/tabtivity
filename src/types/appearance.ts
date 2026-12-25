import type { CursorPack } from "../lib/theme/cursorPacks";
import type { TranslationKey } from "../lib/i18n";

/** Corner-style override for the whole app (`Settings.ui_corners`). Unset in
 *  settings = the active theme's own radius tokens. */
export type CornerStyle = "square" | "rounded";

/** The interface (`Settings.ui_style`): Classic, or Lantern beside it. */
export type UiStyle = "classic" | "lantern";
/** The interfaces in the Settings row's order. */
export const UI_STYLES: readonly UiStyle[] = ["classic", "lantern"];

export type Theme =
  | "system"
  | "fancy_dark"
  | "soft_dark"
  | "dark"
  | "light"
  | "fancy_light"
  | "light_lavender";

export const THEMES: { value: Theme; labelKey: TranslationKey }[] = [
  { value: "system", labelKey: "theme.name.system" },
  { value: "fancy_dark", labelKey: "theme.name.fancyDark" },
  { value: "soft_dark", labelKey: "theme.name.softDark" },
  { value: "dark", labelKey: "theme.name.dark" },
  { value: "light", labelKey: "theme.name.light" },
  { value: "fancy_light", labelKey: "theme.name.fancyLight" },
  { value: "light_lavender", labelKey: "theme.name.lightLavender" },
];

/** One saved look from the Theme Customizer (`Settings.ui_theme_presets`).
 *
 *  It stores everything the customizer can change, not just the token map: a
 *  palette built on top of Fancy Dark reads as somebody else's on Plain Light,
 *  so the base theme travels with it, and so do the accent (its own setting)
 *  and the corner style (the same window's knob). Loading one writes all four
 *  settings in a single patch. */
export interface ThemePreset {
  /** Stable id; the list is keyed and addressed by it, never by name. */
  id: string;
  name: string;
  /** The base theme the look sat on. Unset = leave the current one alone. */
  theme?: Theme;
  /** Accent override at save time; unset = the base theme's own accent. */
  accent?: string;
  /** Corner style at save time; unset = the base theme's own radii. */
  corners?: CornerStyle;
  /** Cursor pack at save time; unset = the system cursors. */
  cursor?: CursorPack;
  /** The per-token overrides, in `ui_theme_vars`' shape. */
  vars: Record<string, string>;
  /** Epoch ms the preset was written, for the "saved <date>" line. */
  saved?: number;
}
