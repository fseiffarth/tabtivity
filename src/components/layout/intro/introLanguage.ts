/**
 * The language half of the intro's first page: which supported language this
 * computer speaks, applied once on a fresh install. The state is a module's,
 * not the page's, because the wizard unmounts a page the user turns.
 */
import { LANGUAGES, type Language } from "../../../lib/i18n";
import { useSettingsStore } from "../../../stores/settings";

/** The first of the computer's language tags the app speaks, by its base
 *  language (`de-AT`, `de_AT.UTF-8` → `de`); null when it speaks none. */
export function detectLanguage(tags: readonly (string | null | undefined)[]): Language | null {
  for (const tag of tags) {
    const base = tag?.toLowerCase().split(/[-_.]/)[0];
    const known = LANGUAGES.find((l) => l.value === base);
    if (known) return known.value;
  }
  return null;
}

/** This session's one preselection: resolves to the language it applied. */
let preselection: Promise<Language | null> | null = null;

async function applyDetected(): Promise<Language | null> {
  const { settings, setLanguage } = useSettingsStore.getState();
  if (!settings || settings.language) return null;
  const lang = detectLanguage([...(navigator.languages ?? []), navigator.language]);
  if (lang) await setLanguage(lang);
  return lang;
}

/** Apply the computer's language unless one is set already. Every later call
 *  gets the first one's answer; only a failed write is tried again. Call it
 *  once the settings are loaded. */
export function preselectLanguage(): Promise<Language | null> {
  preselection ??= applyDetected().catch((err: unknown) => {
    preselection = null;
    throw err;
  });
  return preselection;
}

/** The user's own pick: it ends the preselection for good, and waits out one
 *  still being written so that it lands last. */
export async function pickLanguage(lang: Language): Promise<void> {
  const running = preselection;
  preselection = Promise.resolve(null);
  await running?.catch(() => null);
  await useSettingsStore.getState().setLanguage(lang);
}

/** Tests only: forget this session's preselection. */
export function resetLanguagePreselection(): void {
  preselection = null;
}
