/**
 * The project-wide **markup object** (`docs/markup_objects_plan.md` §1, §3):
 * one per marked file, kept in the app's state on the desktop machine, read
 * and written by every view of the file on every device — the desktop's
 * viewers through `invoke`, the phone through its API. This file is the
 * shared, host-agnostic half: the wire types, the transport each host
 * implements, and the pure reads the list and the views make of a summary or
 * an object. No React, no host imports.
 *
 * The pieces:
 *
 * - `MarkupObject` — the object as the backend answers it (desktop: with the
 *   project-relative `file` and each round's `target`, `listing`, `marked`;
 *   the phone gets it without them and with its own `file` row instead).
 * - `MarkupChange` — what a write names: only the pieces it changed, against
 *   the revision it last saw (`base`); `wire.ts` builds it from two layers.
 * - `MarkupTransport` — the five calls a host implements (`list`, `read`,
 *   `save`, `finish`, `roundState`); `sync.ts` drives `read` and `save`.
 * - `markupAttention` / `sortMarkups` / `needsYou` — what a list row says and
 *   where it sorts; `landing` — the page a view opens on (§6.3).
 *
 * Host sketch (the phone's `api.ts` is the other implementer):
 *
 * ```ts
 * const transport: MarkupTransport<string> = {
 *   list: () => invoke("markups_list", { projectId }),
 *   read: (path) => invoke("markups_read", { projectId, path }),
 *   save: (path, base, change) => invoke("markups_save", { projectId, path, base, change }),
 *   finish: (id) => invoke("markups_finish", { projectId, id }),
 *   roundState: (id, round, state) => invoke("markups_round_state", { projectId, id, round, state }),
 * };
 * ```
 *
 * A `save` that the backend refuses because a named piece moved on since
 * `base` rejects with the code `conflict` — a bare string, an `Error` whose
 * message is it, or an object with `code: "conflict"` (or HTTP status 409):
 * `isConflict` reads all of them.
 */

import { storageKey } from "../../../src/lib/brand";
import type { ModelViewState } from "../../../shared/model3d/view";
import { tickedMarks, tickGroups, type Layer, type Mark, type MarkTick } from "./layer";
import { MAX_PAST_ROUNDS, type PastRound, type RoundUndo } from "./submitState";

/** The handle a markup is named by: `mk-` + 8 lowercase hex. Not a path. */
export type MarkupId = string;

/** What a markup marks: a PDF, a picture, a frozen view of a 3D model
 *  (`docs/model_markup_plan.md`: a picture of the model, plus its `view`), or
 *  a rendered text document (Markdown, HTML), marked on the desktop only. */
export type MarkupKind = "pdf" | "image" | "model" | "text";
/** `mk-` and eight lowercase hex digits. */
export const MARKUP_ID = /^mk-[0-9a-f]{8}$/;

/** What the object marks, as the desktop's backend names it: a file under the
 *  project root (project-relative, `/`-separated) or an outbox copy's leaf. */
export type MarkupFile = { files: string } | { outbox: string };

/** What a file was when its marks were drawn: its size and modified time. */
export type MarkupFingerprint = { size: number; modified: number };

/** One page of the object: the marks, the size they are measured in, and the
 *  revision that last wrote the page (§1.2). */
export type WirePage = { rev: number; size: [number, number]; marks: Mark[] };

/** A logged mark on the wire: an index into the sent side's page (the same
 *  mark, `{ at }`), or the mark itself where the sent side no longer holds
 *  it (erased or approved since, `{ mark }`). */
export type WireMarkRef = { at: number } | { mark: Mark };

/** One Submit's logged marks on the wire (`SentRound` with `MarkRef`s). */
export type WireRound = { id: string; pages: Record<number, WireMarkRef[]>; words?: Record<number, (string | null)[]> };

/** What became of a round: still with its tab (`out`), finished (`done`), or
 *  put back by its Undo (`undone`). */
export type MarkupRoundState = "out" | "done" | "undone";

/**
 * One Submit of the object (§1), newest last. Not the pill's `Round` of
 * `submitState.ts` (that is a view's live machine, rebuilt from this).
 * `target`, `marked` and `listing` cross only to the desktop; the phone gets
 * `tab` (the round's tab's public id) instead of `target`.
 */
export type MarkupRound = {
  id: string;
  at: string;
  target?: string | null;
  tab?: string | null;
  origin: "desktop" | "phone";
  mode: "apply" | "list";
  undo: string | null;
  noUndo: string | null;
  marked?: string | null;
  listing?: string;
  state: MarkupRoundState;
};

/** An agent's tick of one mark (`markup_done`), kept in the object. */
export type MarkupTickRecord = MarkTick & { by: string; at: string };

/** The object as the backend answers it (`v: 1`). `F` is the host's file
 *  shape: `MarkupFile` on the desktop, the phone's row (or null) there. */
export type MarkupObject<F = MarkupFile> = {
  v: 1;
  id: MarkupId;
  kind: MarkupKind;
  file: F;
  created: string;
  updated: string;
  rev: number;
  fingerprint: MarkupFingerprint | null;
  /** The camera a `model` markup was drawn on; absent otherwise. */
  view?: ModelViewState | null;
  pages: Record<number, WirePage>;
  sent: { pages: Record<number, WirePage>; rounds: number; log: WireRound[]; logRev: number };
  message: string;
  messageRev: number;
  rounds: MarkupRound[];
  ticks: MarkupTickRecord[];
};

/** A page as a write sends it, or `null` to remove it. */
export type ChangePage = { size: [number, number]; marks: Mark[] } | null;

/** What a write names (§1.2): only the pieces it changed. */
export type MarkupChange = {
  kind?: MarkupKind;
  fingerprint?: MarkupFingerprint;
  /** A `model` markup's camera. Only while the object holds no marks. */
  view?: ModelViewState;
  pages?: Record<number, ChangePage>;
  sentPages?: Record<number, ChangePage>;
  sentRounds?: number;
  log?: WireRound[];
  message?: string;
};

/** A write's answer: the object's id, its new revision, and whether the
 *  write left it with nothing and so ended it. */
export type MarkupSaved = { id: MarkupId; rev: number; ended: boolean };

/** One round of a summary. The desktop gets `target` and `mode`, the phone
 *  `tab` (the public tab id, or null). */
export type MarkupSummaryRound = {
  id: string;
  at: string;
  state: MarkupRoundState;
  mode?: "apply" | "list";
  target?: string | null;
  tab?: string | null;
};

/** A list row (`markups_list`, `GET …/markups`): counts, no marks. The
 *  desktop's `file` is the project-relative display path; the phone's is its
 *  own row, or null where it may not open the file. */
export type MarkupSummary<F = string> = {
  id: MarkupId;
  kind: MarkupKind;
  file: F;
  fileName: string;
  missing: boolean;
  rev: number;
  updated: string;
  unsent: number;
  sent: number;
  ticked: number;
  asks: number;
  rounds: MarkupSummaryRound[];
};

/**
 * The calls a host makes for markup objects, one project at a time. `S` is
 * how the host names a file: the desktop an absolute path, the phone its
 * `files:<token>` / `outbox:<leaf>` source. Every call rejects as its host's
 * call does; `save` rejects with `conflict` (`isConflict`) when a named piece
 * moved on since `base`.
 */
export interface MarkupTransport<S, F = unknown, L = unknown> {
  /** The project's open markups. */
  list(): Promise<MarkupSummary<L>[]>;
  /** The object of the file `source` names; `null` when it has none. */
  read(source: S): Promise<MarkupObject<F> | null>;
  /** One write (§1.2); `base` null for a file with no object yet. */
  save(source: S, base: number | null, change: MarkupChange): Promise<MarkupSaved>;
  /** **Finish**: the object and every mark in it go. */
  finish(id: MarkupId): Promise<void>;
  /** A round finished (`done`) or was put back (`undone`). */
  roundState(id: MarkupId, round: string, state: "done" | "undone"): Promise<{ rev: number; ended: boolean }>;
}

/** A call's refusal code, whatever shape it came in: a bare code string, an
 *  `Error` whose message is one, or an object with `code` (the phone's
 *  `ApiError`). `other` when none of them. */
export function markupCallCode(error: unknown): string {
  if (typeof error === "string") return /^[a-z_]+$/.test(error) ? error : "other";
  if (error && typeof error === "object") {
    const { code, status } = error as { code?: unknown; status?: unknown };
    if (typeof code === "string" && /^[a-z_]+$/.test(code)) return code;
    if (status === 409) return "conflict";
  }
  if (error instanceof Error && /^[a-z_]+$/.test(error.message)) return error.message;
  return "other";
}

/** Whether a `save` was refused because the object moved on (§1.2). */
export function isConflict(error: unknown): boolean {
  return markupCallCode(error) === "conflict";
}

// ── What a list row says ─────────────────────────────────────────────────

/** What a markup needs, most urgent first: a question waits (`asks`), marks
 *  are ticked and not approved (`ticked`), a round is out and its tab works
 *  (`working`), only unsent marks (`unsent`), sent and nothing new (`sent`),
 *  and — with nothing else to say — its file is gone (`missing`). */
export type MarkupAttention = "asks" | "ticked" | "working" | "unsent" | "sent" | "missing";
export const ATTENTION_ORDER: readonly MarkupAttention[] = ["asks", "ticked", "working", "unsent", "sent", "missing"];

/** How a host tells whether a round's tab is at work: the desktop by the
 *  round's `target`, the phone by its `tab`. */
export type RoundTabState = (round: MarkupSummaryRound) => "working" | "question" | "idle";

/** The row's attention (`MarkupAttention`). A round counts as at work only
 *  while it is `out` and its tab is working (or waiting on a dialog of its
 *  own). */
export function markupAttention(summary: MarkupSummary<unknown>, tabState?: RoundTabState): MarkupAttention {
  if (summary.asks > 0) return "asks";
  if (summary.ticked > 0) return "ticked";
  if (tabState && summary.rounds.some((round) => round.state === "out" && tabState(round) !== "idle")) return "working";
  if (summary.unsent > 0) return "unsent";
  if (summary.sent > 0) return "sent";
  return summary.missing ? "missing" : "sent";
}

/** Whether a markup waits on the reader: a question, or ticks to approve —
 *  what the file marker's accent and the Needs-you count stand for. */
export function needsYou(summary: MarkupSummary<unknown>): boolean {
  return summary.asks > 0 || summary.ticked > 0;
}

/** The rows in attention order, then newest first (`updated`). A new array. */
export function sortMarkups<T extends MarkupSummary<unknown>>(summaries: readonly T[], tabState?: RoundTabState): T[] {
  const rank = new Map(summaries.map((summary) => [summary, ATTENTION_ORDER.indexOf(markupAttention(summary, tabState))]));
  return [...summaries].sort((a, b) => rank.get(a)! - rank.get(b)! || Date.parse(b.updated) - Date.parse(a.updated) || a.id.localeCompare(b.id));
}

/** The round a row names as "with" a tab: the newest one. */
export function newestRound<R extends { at: string }>(rounds: readonly R[]): R | null {
  let best: R | null = null;
  for (const round of rounds) if (!best || Date.parse(round.at) >= Date.parse(best.at)) best = round;
  return best;
}

// ── Where a view opens ───────────────────────────────────────────────────

/** A question as `landing` needs it: its 1-based page, when it names one. */
export type LandingAsk = { questions: readonly { page?: number | null }[] };

/** Where a view opens and why. */
export type Landing = { page: number; why: "question" | "ticked" | "unsent" | "remembered" | "start" };

/**
 * The page a markup view opens on (§6.3): the first open question's page →
 * else the first group of ticked marks → else the first unsent mark → else
 * the page last looked at (`remembered`) → else page 1. `layer` is the
 * decoded object's (`decodeObject`), `ticks` its ticks.
 */
export function landing(layer: Layer, asks: readonly LandingAsk[], ticks: readonly MarkTick[], remembered?: number | null): Landing {
  for (const ask of asks) {
    for (const question of ask.questions) {
      if (typeof question.page === "number" && Number.isInteger(question.page) && question.page >= 1) return { page: question.page, why: "question" };
    }
  }
  const groups = tickGroups({ pages: {}, sent: layer.sent }, tickedMarks(layer, ticks));
  if (groups.length) return { page: groups[0].page, why: "ticked" };
  const unsent = Object.keys(layer.pages).map(Number).filter((n) => (layer.pages[n]?.marks.length ?? 0) > 0).sort((a, b) => a - b);
  if (unsent.length) return { page: unsent[0], why: "unsent" };
  if (typeof remembered === "number" && Number.isInteger(remembered) && remembered >= 1) return { page: remembered, why: "remembered" };
  return { page: 1, why: "start" };
}

/** The localStorage key the last page looked at per markup lives under. */
const PAGES_KEY = storageKey("markup.lastPages");
/** How many markups' last pages are kept (the newest). */
const MAX_REMEMBERED = 200;

/** The storage `rememberPage` / `rememberedPage` use: `localStorage`, or none
 *  (a private window, a test). */
function pageStore(storage?: Pick<Storage, "getItem" | "setItem"> | null): Pick<Storage, "getItem" | "setItem"> | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readPages(store: Pick<Storage, "getItem">): [string, number][] {
  try {
    const value: unknown = JSON.parse(store.getItem(PAGES_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter((entry): entry is [string, number] => Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number")
      : [];
  } catch {
    return [];
  }
}

/** Remembers `page` as the one last looked at in markup `id`. Quiet when the
 *  storage refuses. */
export function rememberPage(id: MarkupId, page: number, storage?: Pick<Storage, "getItem" | "setItem"> | null): void {
  const store = pageStore(storage);
  if (!store || !Number.isInteger(page) || page < 1) return;
  const kept = readPages(store).filter(([key]) => key !== id);
  kept.push([id, page]);
  try {
    store.setItem(PAGES_KEY, JSON.stringify(kept.slice(-MAX_REMEMBERED)));
  } catch {
    // Full or refused: the landing falls back to the first page.
  }
}

/** The page last looked at in markup `id`, or null. */
export function rememberedPage(id: MarkupId, storage?: Pick<Storage, "getItem" | "setItem"> | null): number | null {
  const store = pageStore(storage);
  if (!store) return null;
  return readPages(store).find(([key]) => key === id)?.[1] ?? null;
}

// ── The rounds a view shows, rebuilt from the object ─────────────────────

/**
 * A round whose Undo was carried on to it (`stackRound`): the round it
 * joined was still under way when it went out, so its Undo is that round's
 * snapshot (`undo`) and puts back the rounds in `also` with it. The object
 * keeps each round's own undo id only; the carry is what the view that sent
 * the round decided, kept beside the object on that device
 * (`rememberCarry`). A view without it offers each round's own Undo.
 */
export type RoundCarry = Record<string, { undo: string | null; also: string[] }>;

/** The rounds as the pill and the rounds list need them: the newest round
 *  (`live`) and its Undo, and the earlier ones newest first (`past`). */
export type ViewRounds = { live: MarkupRound | null; liveUndo: RoundUndo | undefined; past: PastRound[] };

/** `rounds` (the object's, newest last) as a view's pill and rounds list.
 *  `liveId`: the round the view's pill is about (it may not be in the object
 *  yet, just after its Submit) — every other round is an earlier one;
 *  without it the newest round is the live one. A carry with no `undo` gave
 *  the joined rounds' undo up (the new round had no snapshot to carry it). */
export function viewRounds(rounds: readonly MarkupRound[], carry: RoundCarry = {}, liveId?: string | null): ViewRounds {
  const joined = new Set(Object.values(carry).flatMap((entry) => entry.also));
  const undoOf = (round: MarkupRound): RoundUndo | undefined => {
    if (joined.has(round.id)) return undefined;
    const carried = carry[round.id];
    const id = carried ? carried.undo : round.undo;
    if (!id) return undefined;
    const undo: RoundUndo = { id, state: round.state === "undone" ? "done" : "ready", logId: round.id };
    return carried?.also.length ? { ...undo, also: carried.also } : undo;
  };
  const liveAt = liveId === undefined ? rounds.length - 1 : rounds.findIndex((round) => round.id === liveId);
  const live = liveAt >= 0 ? rounds[liveAt] : null;
  const past: PastRound[] = [];
  for (let i = rounds.length - 1; i >= 0 && past.length < MAX_PAST_ROUNDS; i -= 1) {
    if (i === liveAt) continue;
    const round = rounds[i];
    const undo = undoOf(round);
    const row: PastRound = { logId: round.id, sentAt: Date.parse(round.at) || 0, finished: round.state !== "out" };
    if (undo) row.undo = undo;
    if (joined.has(round.id)) row.joined = true;
    past.push(row);
  }
  return { live, liveUndo: live ? undoOf(live) : undefined, past };
}

const CARRY_KEY = storageKey("markup.carry");
/** How many markups' carries are kept (the newest). */
const MAX_CARRIES = 100;

function readCarries(store: Pick<Storage, "getItem">): [string, RoundCarry][] {
  try {
    const value: unknown = JSON.parse(store.getItem(CARRY_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((entry): entry is [string, RoundCarry] => Array.isArray(entry) && typeof entry[0] === "string" && !!entry[1] && typeof entry[1] === "object");
  } catch {
    return [];
  }
}

/** The carries this device keeps for markup `id`. */
export function roundCarry(id: MarkupId, storage?: Pick<Storage, "getItem" | "setItem"> | null): RoundCarry {
  const store = pageStore(storage);
  if (!store) return {};
  const found = readCarries(store).find(([key]) => key === id)?.[1] ?? {};
  const out: RoundCarry = {};
  for (const [round, entry] of Object.entries(found)) {
    if (entry && (typeof entry.undo === "string" || entry.undo === null) && Array.isArray(entry.also)) out[round] = { undo: entry.undo, also: entry.also.filter((one): one is string => typeof one === "string") };
  }
  return out;
}

/** Keeps that round `round` of markup `id` carries `undo` (`RoundCarry`). */
export function rememberCarry(id: MarkupId, round: string, entry: { undo: string | null; also: readonly string[] }, storage?: Pick<Storage, "getItem" | "setItem"> | null): void {
  const store = pageStore(storage);
  if (!store) return;
  const all = readCarries(store);
  const mine = { ...(all.find(([key]) => key === id)?.[1] ?? {}), [round]: { undo: entry.undo, also: [...entry.also] } };
  const kept = all.filter(([key]) => key !== id);
  kept.push([id, mine]);
  try {
    store.setItem(CARRY_KEY, JSON.stringify(kept.slice(-MAX_CARRIES)));
  } catch {
    // Refused: the round offers its own Undo next time.
  }
}
