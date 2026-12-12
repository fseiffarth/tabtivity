import { LEGACY_NAMES, NAMES } from "../src/lib/brand";

/**
 * An inbox file's `@` reference (`@.tabtivity/inbox/<leaf>`, or under the
 * app's former folder name), standing as a whole word: what leads it, the
 * folder, the leaf's run of the inbox's own alphabet (`inbox::safe_name`).
 */
const PREFIXES = [...new Set([NAMES.inboxDir, LEGACY_NAMES.inboxDir])].map((dir) => dir.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&"));
export const INBOX_REFERENCE = new RegExp(`(^|\\s)@(${PREFIXES.join("|")})/([\\p{L}\\p{N}._-]+)`, "gu");

/** The leaf a matched reference names, without a sentence's closing dots. */
export function inboxLeaf(raw: string): string {
  return raw.replace(/\.+$/u, "");
}

/** The picture types an agent CLI takes as an image. */
const PICTURE = /\.(?:png|jpe?g|gif|webp)$/iu;

/** The folder-relative path of every inbox picture `text` refers to, first
 * mention first, each once. */
export function inboxPicturePaths(text: string): string[] {
  const paths = new Set<string>();
  for (const [, , dir, raw] of text.matchAll(INBOX_REFERENCE)) {
    const leaf = inboxLeaf(raw);
    if (!leaf.startsWith(".") && PICTURE.test(leaf)) paths.add(`${dir}/${leaf}`);
  }
  return [...paths];
}
