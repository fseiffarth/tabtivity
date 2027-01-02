/**
 * The markup strip's and panel's lines that name what is marked, by kind: the
 * PDF's line is the key, a picture (or a frozen view of a model) and a text
 * document (Markdown, HTML) have their own where the PDF's would be wrong.
 */
import type { TranslationKey } from "../../../lib/i18n";
import type { MarkupKind } from "../../../../mobile-web/src/markup/object";

const PICTURE = {
  "pdfMarkup.toggleTitle": "pdfMarkup.picture.toggleTitle",
  "pdfMarkup.stale": "pdfMarkup.picture.stale",
  "pdfMarkup.autoReloaded": "pdfMarkup.picture.autoReloaded",
  "pdfMarkup.unsaved": "pdfMarkup.picture.unsaved",
  "mobile.markup.reload": "pdfMarkup.picture.reload",
  "mobile.markup.round.finishedChanged": "pdfMarkup.picture.finishedChanged",
} satisfies Partial<Record<TranslationKey, TranslationKey>>;

const TEXT = {
  "pdfMarkup.toggleTitle": "pdfMarkup.text.toggleTitle",
  "pdfMarkup.toggleArranged": "pdfMarkup.text.toggleUnsaved",
  "pdfMarkup.destination": "pdfMarkup.text.destination",
  "pdfMarkup.stale": "pdfMarkup.text.stale",
  "pdfMarkup.autoReloaded": "pdfMarkup.text.autoReloaded",
  "pdfMarkup.unsaved": "pdfMarkup.text.unsaved",
  "mobile.markup.reload": "pdfMarkup.text.reload",
  "mobile.markup.round.finishedChanged": "pdfMarkup.text.finishedChanged",
  "pdfMarkup.loadFailed": "pdfMarkup.text.loadFailed",
  "mobile.markup.highlightHint": "pdfMarkup.text.highlightHint",
  "mobile.markup.undo.pdfRestored": "pdfMarkup.text.undoRestored",
  "mobile.markup.undo.pdfKept": "pdfMarkup.text.undoKept",
  "mobile.markup.leftOutOne": "pdfMarkup.text.leftOutOne",
  "mobile.markup.leftOut": "pdfMarkup.text.leftOut",
} satisfies Partial<Record<TranslationKey, TranslationKey>>;

/** `key` (a PDF's line) as a markup of `kind` says it. */
export function markupWord(kind: MarkupKind, key: TranslationKey): TranslationKey {
  const own: Partial<Record<TranslationKey, TranslationKey>> = kind === "text" ? TEXT : kind === "pdf" ? {} : PICTURE;
  return own[key] ?? key;
}
