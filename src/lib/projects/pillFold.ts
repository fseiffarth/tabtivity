/**
 * Which project pills fold into the strip's "+N" pill (`PillOverflow`).
 *
 * The strip does not scroll: pills stand left to right while they fit and the
 * rest fold away from the right end. The current project never folds: when it
 * stands past the edge, pills ahead of it fold instead to make room. What is
 * shown stays a run from the left plus that one pill, in strip order, so a
 * pill never jumps to a new place when the window narrows.
 */
export interface PillFoldInput {
  /** Pill ids in strip order. */
  ids: readonly string[];
  /** Each pill's width in px, same order as `ids`. */
  widths: readonly number[];
  /** The current project's id, which never folds; `null` when none is on the strip. */
  activeId: string | null;
  /** The strip's inner width in px. */
  available: number;
  /** Space between two pills in px. */
  gap: number;
  /** The "+N" pill's width in px, counted only when something folds. */
  moreWidth: number;
}

export function foldPills({ ids, widths, activeId, available, gap, moreWidth }: PillFoldInput): Set<string> {
  const folded = new Set<string>();
  if (ids.length === 0 || available <= 0) return folded;
  const total = widths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, ids.length - 1);
  if (total <= available) return folded;

  // Room for the pills once the "+N" pill and its gap stand at the end.
  const budget = available - moreWidth - gap;
  const activeIdx = activeId === null ? -1 : ids.indexOf(activeId);
  let used = activeIdx >= 0 ? widths[activeIdx] : 0;
  let shown = activeIdx >= 0 ? 1 : 0;
  let full = false;
  ids.forEach((id, i) => {
    if (i === activeIdx) return;
    const extra = widths[i] + (shown > 0 ? gap : 0);
    if (!full && used + extra <= budget) {
      used += extra;
      shown += 1;
    } else {
      // Contiguous from the left: once one pill does not fit, every later one
      // folds too, so a short name further right never jumps ahead of it.
      full = true;
      folded.add(id);
    }
  });
  return folded;
}

/** The urgency a folded project is listed by in the "+N" menu: waiting first,
 *  then working, then the rest in strip order. */
export type FoldUrgency = "waiting" | "working" | "idle";

const URGENCY_RANK: Record<FoldUrgency, number> = { waiting: 0, working: 1, idle: 2 };

export function orderFolded<T extends { urgency: FoldUrgency }>(items: readonly T[]): T[] {
  // Array.prototype.sort is stable, so equal urgencies keep strip order.
  return [...items].sort((a, b) => URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency]);
}
