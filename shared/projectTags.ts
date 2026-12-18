/**
 * Project tags — one rule for the desktop (`lib/theme/categoryColor`, the
 * pills, the search, the tag filter, the export dialog) and the phone's Home,
 * which read the same labels off the same `projects.json` field.
 *
 * A tag is a free label ("work", "research", "client x"). On disk it is the
 * entry's `categories` list (the feature's first name; the field keeps it so
 * every stored tag still reads). Labels compare case-insensitively with the
 * first spelling winning, and each is coloured by a stable hue hashed from its
 * name, so the same tag reads as the same colour everywhere with no palette to
 * keep in sync.
 */

/** Normalize a tag label for storage/compare: trim, collapse, drop blanks. */
export function normalizeTag(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

/** The compare key of a tag: normalized and lower-cased. */
export function tagKey(raw: string): string {
  return normalizeTag(raw).toLowerCase();
}

/**
 * Merge a list of tag labels into a clean, de-duplicated set (case-
 * insensitive dedupe, first spelling wins), with blanks removed and order
 * preserved. Used both before persisting and when offering toggle chips.
 */
export function cleanTags(raw: Iterable<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const c = normalizeTag(r);
    if (!c) continue;
    const key = c.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

/** Read a list of tags from an untrusted field: string entries of an array only. */
export function readTags(field: unknown): string[] {
  return Array.isArray(field) ? cleanTags(field.filter((c): c is string => typeof c === "string")) : [];
}

/** Whether `tags` holds `tag` (case- and spacing-insensitive). */
export function hasTag(tags: readonly string[], tag: string): boolean {
  const key = tagKey(tag);
  return !!key && tags.some((t) => tagKey(t) === key);
}

/**
 * Every tag in use across `lists`, each once (first spelling wins), with how
 * many lists carry it — most used first, then by name. What the tag manager,
 * the filter's chips and the export dialog's tick-by-tag row list.
 */
export function tagCounts(lists: Iterable<readonly string[]>): { tag: string; count: number }[] {
  const byKey = new Map<string, { tag: string; count: number }>();
  for (const list of lists) {
    for (const tag of cleanTags(list)) {
      const key = tag.toLowerCase();
      const row = byKey.get(key);
      if (row) row.count += 1;
      else byKey.set(key, { tag, count: 1 });
    }
  }
  return [...byKey.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/**
 * A list with `from` renamed to `to`, or removed when `to` is empty. Renaming
 * onto a tag the list already holds merges the two into one entry, spelled
 * `to`, at the earlier of the two places. Returns `null` when the list does not
 * hold `from`, so a caller writes only the lists that change.
 */
export function renameTagIn(tags: readonly string[], from: string, to: string): string[] | null {
  if (!hasTag(tags, from)) return null;
  const key = tagKey(from);
  const next = normalizeTag(to);
  const nextKey = next.toLowerCase();
  return cleanTags(tags.map((t) => (tagKey(t) === key || (nextKey && tagKey(t) === nextKey) ? next : t)));
}

/**
 * A search query split into its tag part: a leading `#` searches tags only
 * (`tagOnly`), anything else searches names, places and tags alike. `text` is
 * the lower-cased query without the `#`.
 */
export function parseTagQuery(query: string): { text: string; tagOnly: boolean } {
  const q = query.trim().toLowerCase();
  if (q.startsWith("#")) return { text: q.slice(1).trim(), tagOnly: true };
  return { text: q, tagOnly: false };
}

/** Whether any of `tags` contains the lower-cased `text`. */
export function tagsMatch(tags: readonly string[], text: string): boolean {
  return !!text && tags.some((t) => t.toLowerCase().includes(text));
}

/** djb2 string hash → 32-bit unsigned, for a stable hue per tag name. */
export function hashString(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h >>> 0;
}

/**
 * A stable, theme-agnostic colour for a tag. The hue is hashed from the
 * (lower-cased) name and spread around the wheel; saturation/lightness are
 * fixed at values that stay legible on both light and dark panels.
 */
export function tagColor(name: string): string {
  const hue = hashString(tagKey(name)) % 360;
  return `hsl(${hue} 62% 58%)`;
}
