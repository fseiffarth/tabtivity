// Why the phone's 3D viewer showed no model, as the words the no-preview card
// carries. Three-free on purpose: `OutboxViewer` is startup code and imports
// this, while the viewer itself (three) is a lazy chunk.
import type { ModelErrorCode } from "../../../shared/model3d/errors";
import { formatBytes } from "../../../src/lib/formatBytes";
import type { TranslationKey } from "../../../src/lib/i18n";

/** What the card needs of a failure: a core `ModelError`'s fields, or one of
 * the host's own (`fetch_failed`: the bytes did not arrive; `chunk_failed`:
 * the viewer's own chunk did not). Plain data, so it crosses the lazy
 * boundary without the class. */
export type ModelFailure = {
  code: ModelErrorCode | "fetch_failed" | "chunk_failed";
  /** Plain text, at most 200 characters; shown as text only (S8). */
  detail?: string;
  triangles?: number;
  limit?: number;
  bytes?: number;
  byteLimit?: number;
};

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** The failure's sentence. `too_large` has two shapes: by file size (the
 * core's `byteLimit`) and by triangles. */
export function modelReason(t: Translate, failure: ModelFailure): string {
  switch (failure.code) {
    case "fetch_failed":
    case "chunk_failed":
      return t("mobile.outbox.error");
    case "too_large":
      return failure.byteLimit !== undefined
        ? t("modelView.error.too_large_bytes", { size: formatBytes(failure.bytes ?? 0), limit: formatBytes(failure.byteLimit) })
        : t("modelView.error.too_large", { count: (failure.triangles ?? 0).toLocaleString(), limit: (failure.limit ?? 0).toLocaleString() });
    default:
      return t(`modelView.error.${failure.code}`);
  }
}

/** The failure's own words (a loader's message, an extension's name), cut and
 * for plain text only: never an attribute, never markup. */
export function modelDetail(failure: ModelFailure): string {
  return (failure.detail ?? "").slice(0, 200);
}
