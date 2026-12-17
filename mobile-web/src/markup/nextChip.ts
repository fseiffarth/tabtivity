/**
 * The markup view's **Next** chip (`docs/markup_objects_plan.md` §6.3): one
 * chip over the dock, shown only while something needs the reader, that
 * walks them through it — the open questions one by one ("Question 1 of 2"),
 * then the groups of marks the agent ticked ("3 done · review"), and once this
 * markup needs nothing more, the project's next markup that does ("Next:
 * slides.pdf"). After the last of them a toast says "All caught up". Pure.
 */

/** One question of the markup's open asks, in the order they are walked. */
export type QuestionStop = { askId: string; index: number; page?: number };

/** Every question of `asks`, ask by ask. */
export function questionStops(asks: readonly { id: string; questions: readonly { page?: number }[] }[]): QuestionStop[] {
  return asks.flatMap((ask) => ask.questions.map((question, index) => ({ askId: ask.id, index, ...(typeof question.page === "number" ? { page: question.page } : {}) })));
}

/** What the chip offers. `at` is the stop the next tap goes to (0-based). */
export type NextChip =
  | { kind: "question"; at: number; count: number }
  | { kind: "review"; at: number; count: number }
  | { kind: "next"; id: string; name: string }
  | null;

/**
 * The chip for the view as it is: questions first, then ticked groups, then
 * the next markup that needs the reader. `questionAt` / `groupAt` are where
 * the reader's taps have got to; they wrap round, so a stop answered or
 * approved meanwhile never leaves the chip pointing past the end.
 */
export function nextChip(input: { questions: number; questionAt: number; groups: number; groupAt: number; next: { id: string; fileName: string } | null }): NextChip {
  if (input.questions > 0) return { kind: "question", at: wrap(input.questionAt, input.questions), count: input.questions };
  if (input.groups > 0) return { kind: "review", at: wrap(input.groupAt, input.groups), count: input.groups };
  if (input.next) return { kind: "next", id: input.next.id, name: input.next.fileName };
  return null;
}

function wrap(at: number, count: number): number {
  return Number.isInteger(at) && at >= 0 ? at % count : 0;
}

/** Whether the chip just went from showing something to showing nothing: the
 * reader has seen to everything — the "All caught up" toast. A view that
 * never showed a chip says nothing. */
export function caughtUp(before: NextChip, after: NextChip): boolean {
  return before !== null && after === null;
}
