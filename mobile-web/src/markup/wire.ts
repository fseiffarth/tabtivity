/**
 * The markup object on the wire and back (`docs/markup_objects_plan.md` §3):
 * a view's `Layer` (`layer.ts`) as the `MarkupChange` a write sends, the
 * object a read answers as a `Layer` again, and the three-way merge a writer
 * makes when its write met someone else's (`rebaseLayer`). Pure: no host, no
 * storage, no clock.
 *
 * Identity matters here as it does in `layer.ts`: layers are never changed in
 * place, so a page whose `PageLayer` object is the same in two layers did not
 * change between them — `encodeChange` sends only the pages whose object
 * changed. The round log on the wire names the sent side's marks by index
 * (`{ at }`); `decodeObject` resolves those back to the sent side's own mark
 * objects, so `tickedMarks`' by-reference path holds after a read just as it
 * did in the layer that was written.
 */

import { parseModelView, type ModelViewState } from "../../../shared/model3d/view";
import { EMPTY_LAYER, isLayer, MAX_LOGGED_ROUNDS, type Layer, type Mark, type MarkTick, type PageLayer, type SentLayer, type SentRound } from "./layer";
import type {
  ChangePage,
  MarkupChange,
  MarkupFingerprint,
  MarkupId,
  MarkupKind,
  MarkupObject,
  MarkupRound,
  WireMarkRef,
  WirePage,
  WireRound,
} from "./object";

// ── Layer → change ───────────────────────────────────────────────────────

function pageOut(page: PageLayer | undefined): ChangePage {
  return page ? { size: page.size, marks: page.marks } : null;
}

/** The pages of `after` whose object is not `before`'s (removed ones `null`). */
function changedPages(before: Record<number, PageLayer>, after: Record<number, PageLayer>): Record<number, ChangePage> | null {
  let out: Record<number, ChangePage> | null = null;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    const n = Number(key);
    if (before[n] === after[n]) continue;
    // An empty page is no page: the backend keeps only pages with marks.
    if (!after[n]?.marks.length && !before[n]?.marks.length) continue;
    (out ??= {})[n] = after[n]?.marks.length ? pageOut(after[n]) : null;
  }
  return out;
}

/** `sent`'s round log on the wire: each logged mark the sent side still holds
 *  (the same object) as its index there, any other as the mark itself. */
export function encodeLog(sent: SentLayer | undefined): WireRound[] {
  if (!sent?.log?.length) return [];
  const where = new Map<number, Map<Mark, number>>();
  const indexOf = (n: number) => {
    let found = where.get(n);
    if (!found) {
      found = new Map((sent.pages[n]?.marks ?? []).map((mark, i) => [mark, i]));
      where.set(n, found);
    }
    return found;
  };
  return sent.log.map((entry) => {
    const pages: Record<number, WireMarkRef[]> = {};
    for (const [key, marks] of Object.entries(entry.pages)) {
      const n = Number(key);
      const index = indexOf(n);
      pages[n] = marks.map((mark) => {
        const at = index.get(mark);
        return at === undefined ? { mark } : { at };
      });
    }
    const out: WireRound = { id: entry.id, pages };
    if (entry.words) out.words = entry.words;
    return out;
  });
}

/**
 * What a write from `before` to `after` names (§1.2): the unsent pages whose
 * object changed, the sent pages whose object changed, and — whenever the sent
 * side moved at all (a page, the round count or the log) — the round count and
 * the whole log again, since the log's `{ at }` indices point into the sent
 * pages. The message, the fingerprint and the kind are the caller's to add.
 * An empty object when nothing changed (`isEmptyChange`).
 */
export function encodeChange(before: Layer, after: Layer): MarkupChange {
  const change: MarkupChange = {};
  const pages = changedPages(before.pages, after.pages);
  if (pages) change.pages = pages;
  const sentBefore = before.sent?.pages ?? {};
  const sentAfter = after.sent?.pages ?? {};
  const sentPages = changedPages(sentBefore, sentAfter);
  if (sentPages) change.sentPages = sentPages;
  const roundsMoved = (before.sent?.rounds ?? 0) !== (after.sent?.rounds ?? 0);
  const logMoved = (before.sent?.log ?? undefined) !== (after.sent?.log ?? undefined) && (before.sent?.log?.length || after.sent?.log?.length);
  if (sentPages || roundsMoved || logMoved) {
    change.sentRounds = after.sent?.rounds ?? 0;
    change.log = encodeLog(after.sent);
  }
  return change;
}

/** Whether a change names nothing. */
export function isEmptyChange(change: MarkupChange): boolean {
  return Object.keys(change).length === 0;
}

// ── Object → layer ───────────────────────────────────────────────────────

/** The object as a view holds it: the layer (the log's marks the sent side's
 *  own objects again), the message, rounds and ticks, and the revision of
 *  every piece — what a rebase reads to tell whose change is whose. */
export type DecodedMarkup<F = unknown> = {
  id: MarkupId;
  kind: MarkupKind;
  file: F;
  rev: number;
  fingerprint: MarkupFingerprint | null;
  /** The camera of a `model` markup, checked; null for the rest. */
  view: ModelViewState | null;
  layer: Layer;
  message: string;
  rounds: MarkupRound[];
  ticks: MarkTick[];
  revs: { pages: Record<number, number>; sent: Record<number, number>; log: number; message: number };
};

/** A logged mark the sent side lost and the wire did not carry: it holds its
 *  place in the round (ticks count by place) and matches nothing. */
function placeholder(): Mark {
  // Off every page (marks are kept on their page), so equal to no real mark.
  return { kind: "box", color: "red", rect: [-1e9, -1e9, 0, 0] };
}

function pagesOf(wire: Record<number, WirePage> | undefined): { pages: Record<number, PageLayer>; revs: Record<number, number> } {
  const pages: Record<number, PageLayer> = {};
  const revs: Record<number, number> = {};
  for (const [key, page] of Object.entries(wire ?? {})) {
    const n = Number(key);
    if (!page || typeof page !== "object") continue;
    revs[n] = typeof page.rev === "number" ? page.rev : 0;
    if (Array.isArray(page.marks) && page.marks.length) pages[n] = { size: page.size, marks: page.marks };
  }
  return { pages, revs };
}

/** The wire's log as `SentRound`s over `sent` (see `encodeLog`). */
export function decodeLog(log: readonly WireRound[] | undefined, sent: Record<number, PageLayer>): SentRound[] {
  if (!Array.isArray(log)) return [];
  return log.flatMap((entry): SentRound[] => {
    if (!entry || typeof entry.id !== "string" || !entry.pages || typeof entry.pages !== "object") return [];
    const pages: Record<number, Mark[]> = {};
    for (const [key, refs] of Object.entries(entry.pages)) {
      const n = Number(key);
      if (!Array.isArray(refs)) continue;
      pages[n] = refs.map((ref) => {
        if (ref && typeof ref === "object" && "at" in ref && typeof ref.at === "number") return sent[n]?.marks[ref.at] ?? placeholder();
        if (ref && typeof ref === "object" && "mark" in ref && ref.mark) return ref.mark;
        return placeholder();
      });
    }
    const round: SentRound = { id: entry.id, pages };
    if (entry.words && typeof entry.words === "object") round.words = entry.words;
    return [round];
  });
}

/**
 * The object as a view's state (`DecodedMarkup`). A part that does not read
 * as this build's layer is left out rather than the whole object refused: the
 * log first (its ticks then show no badge), then the sent side (the unsent
 * marks matter more). Nothing of it is written back by reading it.
 */
export function decodeObject<F>(wire: MarkupObject<F>): DecodedMarkup<F> {
  const unsent = pagesOf(wire.pages);
  const sentPages = pagesOf(wire.sent?.pages);
  const rounds = typeof wire.sent?.rounds === "number" ? wire.sent.rounds : 0;
  const log = decodeLog(wire.sent?.log, sentPages.pages);
  const hasSent = rounds > 0 || Object.keys(sentPages.pages).length > 0 || log.length > 0;
  let layer: Layer = { pages: unsent.pages };
  if (hasSent) {
    const sent: SentLayer = { pages: sentPages.pages, rounds };
    if (log.length) sent.log = log;
    layer = { pages: unsent.pages, sent };
    if (!isLayer(layer)) layer = { pages: unsent.pages, sent: { pages: sentPages.pages, rounds } };
  }
  if (!isLayer(layer)) layer = isLayer({ pages: unsent.pages }) ? { pages: unsent.pages } : EMPTY_LAYER;
  const ticks = Array.isArray(wire.ticks)
    ? wire.ticks
        .filter((tick) => tick && typeof tick.round === "string" && Number.isInteger(tick.page) && Number.isInteger(tick.mark))
        .map(({ round, page, mark }) => ({ round, page, mark }))
    : [];
  return {
    id: wire.id,
    kind: wire.kind === "image" || wire.kind === "model" || wire.kind === "text" ? wire.kind : "pdf",
    file: wire.file,
    rev: typeof wire.rev === "number" ? wire.rev : 0,
    fingerprint: wire.fingerprint ?? null,
    view: wire.kind === "model" ? parseModelView(wire.view) : null,
    layer,
    message: typeof wire.message === "string" ? wire.message : "",
    rounds: Array.isArray(wire.rounds) ? wire.rounds : [],
    ticks,
    revs: {
      pages: unsent.revs,
      sent: sentPages.revs,
      log: typeof wire.sent?.logRev === "number" ? wire.sent.logRev : 0,
      message: typeof wire.messageRev === "number" ? wire.messageRev : 0,
    },
  };
}

// ── The three-way merge after a conflict ────────────────────────────────

/** A value's JSON with its object keys sorted: marks equal in value compare
 *  equal however their fields were ordered on the way. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Whether two marks are the same in value. */
export function sameMarkValue(a: Mark, b: Mark): boolean {
  return a === b || canonical(a) === canonical(b);
}

/** One page after both sides changed it: theirs, then the marks the writer
 *  added since `base` that theirs does not hold already — ink is never
 *  dropped; a mark only the writer erased may come back. */
function bothChanged(base: PageLayer | undefined, mine: PageLayer | undefined, theirs: PageLayer | undefined): PageLayer | undefined {
  const known = new Set([...(base?.marks ?? []), ...(theirs?.marks ?? [])].map(canonical));
  const added = (mine?.marks ?? []).filter((mark) => !known.has(canonical(mark)));
  if (!theirs) return added.length && mine ? { size: mine.size, marks: added } : undefined;
  return added.length ? { size: theirs.size, marks: [...theirs.marks, ...added] } : theirs;
}

/** Page by page: theirs where only they changed it, mine where only I did,
 *  both (`bothChanged`) where both did. */
function mergePages(
  base: Record<number, PageLayer>,
  mine: Record<number, PageLayer>,
  theirs: Record<number, PageLayer>,
  theirsChanged: (n: number) => boolean,
): Record<number, PageLayer> {
  const out: Record<number, PageLayer> = {};
  const keys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)].map(Number));
  for (const n of keys) {
    const mineChanged = mine[n] !== base[n];
    const page = !mineChanged ? theirs[n] : !theirsChanged(n) ? mine[n] : bothChanged(base[n], mine[n], theirs[n]);
    if (page?.marks.length) out[n] = page;
  }
  return out;
}

/** The log after both sides: theirs, then the writer's rounds theirs lacks
 *  (the newest `MAX_LOGGED_ROUNDS`). */
function mergeLog(mine: readonly SentRound[], theirs: readonly SentRound[]): SentRound[] {
  const have = new Set(theirs.map((entry) => entry.id));
  return [...theirs, ...mine.filter((entry) => !have.has(entry.id))].slice(-MAX_LOGGED_ROUNDS);
}

/** The log with each logged mark that is not one of `sent`'s own objects
 *  replaced by an equal one there that no other entry of its round claims —
 *  a merge mixes two reads' objects, and the ticks' by-reference path wants
 *  the sent side's own. A mark with no equal stays as it is. */
export function relinkLog(log: readonly SentRound[], sent: Record<number, PageLayer>): SentRound[] {
  return log.map((entry) => {
    let changed = false;
    const pages: Record<number, Mark[]> = {};
    for (const [key, marks] of Object.entries(entry.pages)) {
      const n = Number(key);
      const page = sent[n]?.marks ?? [];
      const own = new Set(page);
      const claimed = new Set<number>();
      for (const mark of marks) if (own.has(mark)) claimed.add(page.indexOf(mark));
      pages[n] = marks.map((mark) => {
        if (own.has(mark)) return mark;
        const at = page.findIndex((candidate, i) => !claimed.has(i) && sameMarkValue(candidate, mark));
        if (at < 0) return mark;
        claimed.add(at);
        changed = true;
        return page[at];
      });
    }
    return changed ? { ...entry, pages } : entry;
  });
}

/** `pages` with each mark that equals an unclaimed one of `from`'s same page
 *  replaced by that one — the page itself kept when nothing changed. */
function internPages(pages: Record<number, PageLayer>, from: Record<number, PageLayer>): Record<number, PageLayer> {
  const out: Record<number, PageLayer> = {};
  for (const [key, page] of Object.entries(pages)) {
    const n = Number(key);
    const there = from[n]?.marks ?? [];
    const claimed = new Set<number>();
    let changed = false;
    const marks = page.marks.map((mark) => {
      const at = there.findIndex((candidate, i) => !claimed.has(i) && sameMarkValue(candidate, mark));
      if (at < 0) return mark;
      claimed.add(at);
      if (there[at] !== mark) changed = true;
      return there[at];
    });
    out[n] = changed ? { ...page, marks } : page;
  }
  return out;
}

/** Undo steps read back beside a freshly decoded layer (`loadUndo`, a
 *  legacy record's `past`), each sharing the marks of the step after it:
 *  the history tells its steps apart by mark identity (`stepInfo`), and a
 *  mark read twice is two objects. Oldest first, as given. */
export function internSteps(layer: Layer, steps: readonly Layer[]): Layer[] {
  const out: Layer[] = new Array<Layer>(steps.length);
  let newer = layer;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    const pages = internPages(step.pages, newer.pages);
    let next: Layer = { ...step, pages };
    if (step.sent) {
      const sentPages = internPages(step.sent.pages, newer.sent?.pages ?? {});
      next = { ...next, sent: { ...step.sent, pages: sentPages, ...(step.sent.log ? { log: relinkLog(step.sent.log, sentPages) } : {}) } };
    }
    out[i] = next;
    newer = next;
  }
  return out;
}

/** What `rebaseLayer` and `rebaseMessage` need to know about `theirs`:
 *  which of its pieces someone else wrote since the writer's base. */
export type Foreign = {
  page: (n: number) => boolean;
  sentPage: (n: number) => boolean;
  log: boolean;
  message: boolean;
  /** Any piece at all. */
  any: boolean;
};

/**
 * Which pieces of `theirs` someone else wrote since the writer's `base`
 * (revision `baseRev`): a piece whose revision is newer, unless it is one of
 * the writer's own (`own`, the revisions its accepted writes got); a page
 * the base had and theirs does not was removed by them.
 */
export function foreignPieces(base: Layer, baseRev: number, theirs: DecodedMarkup, own: ReadonlySet<number> = new Set()): Foreign {
  const newer = (rev: number | undefined) => rev !== undefined && rev > baseRev && !own.has(rev);
  const page = (n: number) => newer(theirs.revs.pages[n]) || (!!base.pages[n]?.marks.length && !theirs.layer.pages[n]);
  const sentPage = (n: number) => newer(theirs.revs.sent[n]) || (!!base.sent?.pages[n]?.marks.length && !theirs.layer.sent?.pages[n]);
  const log = newer(theirs.revs.log);
  const message = newer(theirs.revs.message);
  const keys = (record: Record<number, unknown> | undefined) => Object.keys(record ?? {}).map(Number);
  const any = log || message
    || [...keys(theirs.revs.pages), ...keys(base.pages)].some(page)
    || [...keys(theirs.revs.sent), ...keys(base.sent?.pages)].some(sentPage);
  return { page, sentPage, log, message, any };
}

/**
 * The writer's layer `mine`, made against `base`, rebased onto `theirs` — the
 * object as it is now (§3): pieces only someone else changed are theirs,
 * pieces only the writer changed are the writer's, and a page both changed
 * keeps both (`bothChanged`: ink is never dropped). The round count is the
 * larger; the log is theirs plus the writer's rounds it lacks. The result
 * shares theirs' objects wherever it took theirs, so `encodeChange(theirs,
 * result)` names only what the writer still adds.
 */
export function rebaseLayer(base: Layer, mine: Layer, theirs: DecodedMarkup, foreign: Foreign): Layer {
  const pages = mergePages(base.pages, mine.pages, theirs.layer.pages, foreign.page);
  const theirSent = theirs.layer.sent;
  const mineSentChanged = mine.sent !== base.sent;
  if (!mineSentChanged) return { pages, ...(theirSent ? { sent: theirSent } : {}) };
  const sentPages = mergePages(base.sent?.pages ?? {}, mine.sent?.pages ?? {}, theirSent?.pages ?? {}, foreign.sentPage);
  const mineLog = mine.sent?.log ?? [];
  const log = relinkLog(foreign.log ? mergeLog(mineLog, theirSent?.log ?? []) : mineLog, sentPages);
  const rounds = Math.max(mine.sent?.rounds ?? 0, theirSent?.rounds ?? 0);
  if (!rounds && !Object.keys(sentPages).length && !log.length) return { pages };
  const sent: SentLayer = { pages: sentPages, rounds };
  if (log.length) sent.log = log;
  return { pages, sent };
}

/** The message after both sides: the writer's where it changed it (the one
 *  typing wins), else theirs. */
export function rebaseMessage(base: string, mine: string, theirs: string): string {
  return mine !== base ? mine : theirs;
}
