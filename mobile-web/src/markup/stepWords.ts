/**
 * What an undo or redo takes back or puts again, in the reader's words
 * (`describeStep`'s `StepInfo` through the `markupStep.*` dictionary): "draw ·
 * page 3", "erase · pages 2, 4". The verbs are lower case; the buttons' titles
 * and the toast put "Undo" / "Redo" in front.
 */
import type { TranslationKey, useT } from "../../../src/lib/i18n";
import type { StepInfo } from "./layer";

type T = ReturnType<typeof useT>;

/** How many pages are named before the list ends in an ellipsis. */
const PAGES_NAMED = 4;

/** The step and where: "draw · page 3". With `counted`, a step of several
 * marks says how many ("clear · page 3 · 5 marks"). */
export function stepWords(info: StepInfo, t: T, counted = false): string {
  const verb = t(`markupStep.${info.verb}` as TranslationKey);
  let words = verb;
  if (info.pages.length === 1) words = t("markupStep.page", { step: verb, page: info.pages[0] });
  else if (info.pages.length > 1) {
    const named = info.pages.slice(0, PAGES_NAMED).join(", ");
    words = t("markupStep.pages", { step: verb, pages: info.pages.length > PAGES_NAMED ? `${named} …` : named });
  }
  if (counted && info.count > 1) return t("markupStep.marks", { step: words, count: info.count });
  return words;
}

/** "Undo draw · page 3" — the button's title and the toast. */
export function undoWords(info: StepInfo, t: T, counted = false): string {
  return t("markupStep.undo", { step: stepWords(info, t, counted) });
}

/** "Redo draw · page 3". */
export function redoWords(info: StepInfo, t: T, counted = false): string {
  return t("markupStep.redo", { step: stepWords(info, t, counted) });
}
