/**
 * The page a markup was last looked at on this phone, per markup handle
 * (`mk-…`), for `landing()` (`docs/markup_objects_plan.md` §6.3): a view
 * with no question, ticks or unsent marks to land on opens where the reader
 * left it, never blindly on page 1. Only on this phone; the newest
 * `LAST_PAGES_CAP` markups are kept, and a finished one is forgotten.
 */
import { storageKey } from "../../../src/lib/brand";

const KEY = storageKey("mobile.markupPages");
export const LAST_PAGES_CAP = 100;

type Pages = [id: string, page: number][];

function read(): Pages {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is [string, number] => Array.isArray(entry) && typeof entry[0] === "string"
      && /^mk-[0-9a-f]{1,64}$/.test(entry[0]) && Number.isInteger(entry[1]) && entry[1] >= 1);
  } catch {
    return [];
  }
}

function write(pages: Pages): void {
  try {
    if (pages.length) localStorage.setItem(KEY, JSON.stringify(pages.slice(0, LAST_PAGES_CAP)));
    else localStorage.removeItem(KEY);
  } catch {
    // No storage (private mode, full): the view lands without it.
  }
}

/** The page markup `id` was last looked at, if this phone knows it. */
export function rememberedPage(id: string): number | null {
  return read().find(([known]) => known === id)?.[1] ?? null;
}

/** Remembers `page` for markup `id`, newest first. */
export function rememberPage(id: string, page: number): void {
  if (!Number.isInteger(page) || page < 1) return;
  const pages = read();
  if (pages[0]?.[0] === id && pages[0][1] === page) return;
  write([[id, page], ...pages.filter(([known]) => known !== id)]);
}

/** Forgets markup `id`'s page (it ended). */
export function forgetPage(id: string): void {
  const pages = read();
  if (pages.some(([known]) => known === id)) write(pages.filter(([known]) => known !== id));
}

/** Forgets every markup's page (Forget this device's data). */
export function forgetMarkupPages(): void {
  write([]);
}
