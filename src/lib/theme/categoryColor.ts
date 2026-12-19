/**
 * Deterministic per-tag colours and the desktop's tag helpers. A project's tags
 * (e.g. "work", "research", "client-x"; stored as its `categories` list) group
 * projects in the 3D project cloud, the pill bar, the tag filter, the search
 * and the export dialog. The rules themselves live in `shared/projectTags`,
 * which the phone reads too; the names here are the desktop's long-standing
 * ones.
 */
import { cleanTags, normalizeTag, readTags, tagColor } from "../../../shared/projectTags";

export { hashString } from "../../../shared/projectTags";

/** Normalize a tag label for storage/compare: trim, collapse, drop blanks. */
export const normalizeCategory = normalizeTag;

/** Merge tag labels into a clean, de-duplicated set (`cleanTags`). */
export const cleanCategories = cleanTags;

/** Read a project's tags from its (extra-flattened) `categories` field. */
export function projectCategories(project: { categories?: unknown }): string[] {
  return readTags(project.categories);
}

/** A stable, theme-agnostic colour for a tag (`tagColor`). */
export const categoryColor = tagColor;

/** Primary (first) tag's colour, or null when the project has no tags. */
export function primaryCategoryColor(categories: string[]): string | null {
  return categories.length > 0 ? categoryColor(categories[0]) : null;
}
