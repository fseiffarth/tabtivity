/**
 * Lantern's shared model (`docs/context/lantern_ui.md`): pure functions both
 * the desktop and the phone build import. Nothing here may import a store,
 * i18n or Tauri — the phone bundles it.
 */
export * from "./look";
export * from "./tide";
export * from "./threads";
