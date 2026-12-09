/**
 * What the agent did with the last markup Submit — the pill a markup view
 * shows while it stays open (`docs/done/pdf_markup_rounds_plan.md` §2.2). One pure
 * machine for the phone and the desktop: each host feeds it the agent's state
 * as it sees it (the phone: the live screen's busy row and select prompt; the
 * desktop: the tab's activity) and a clock.
 *
 * ```
 * Submit ─► queued (agent was working) ─┐
 *        └► sent   (agent was idle)    ─┼─ work seen ─► working ⇄ question
 *                                       │                 │ idle ≥ SETTLE_MS
 *                                       │                 ▼
 *                                       │              finished ── work again ─► working
 *                                       └─ no work within CONFIRM_MS ─► unconfirmed
 * ```
 *
 * `finished` needs idle to hold for `SETTLE_MS`: between a turn and a queued
 * prompt the CLI is briefly idle. The machine keeps following the tab after
 * `finished` — a `markup_ask` answer, or in a `list` round the edit itself,
 * comes in a later turn — and a new Submit restarts it.
 *
 * Two kinds of round (`docs/done/pdf_markup_direct_apply_plan.md`): by default a
 * Submit has the agent make the changes at once, and the desktop keeps an
 * undo snapshot of the project's work tree — the round carries its id
 * (`undo`), the host settles it each time the round finishes, and the pill
 * offers **Undo** (`canUndo`). Where the desktop took no snapshot (switched
 * off, not a git repository, …) the round is `list`: the agent lists the
 * changes and **Make these changes** (`canApply`) has it make them.
 */

import type { TranslationKey } from "../../../src/lib/i18n";

/** The agent as the host sees it now. */
export type AgentSignal = "working" | "question" | "idle";
export type RoundPhase = "sent" | "queued" | "working" | "question" | "finished" | "unconfirmed";
/** An `apply` round's undo snapshot on the desktop: its id, whether the Undo
 * is still to be had (`ready`) or went through (`done`), and the Submit's
 * round id (`logId`) in the marks' log — the round whose ticks an Undo
 * forgets. `also`: the log ids of the rounds before it whose changes this
 * undo puts back with its own — rounds still under way when the next one
 * went out (`stackRound`), newest first. */
export type RoundUndo = { id: string; state: "ready" | "done"; logId: string; also?: readonly string[] };
/** `since`: when `phase` began. `sentAt`: the Submit. `idleSince`: when a
 * working or asking agent was last seen going idle, until it settles.
 * `applied`: this round is the **Make these changes** follow-up, not a
 * Submit — the button that sends it is offered only on a round without.
 * `undo`: the round made its changes directly and the desktop can put them
 * back; absent = a `list` round. `logId`: the Submit's round id in the
 * marks' log, kept for the rounds list (`PastRound`) — a `list` round has no
 * undo to carry it. */
export type Round = { phase: RoundPhase; since: number; sentAt: number; idleSince: number | null; applied?: boolean; undo?: RoundUndo; logId?: string };

/** How long idle must hold before a turn counts as finished — as the
 * desktop scheduler's `COMPLETION_STABLE_MS`. */
export const SETTLE_MS = 3_000;
/** How long a Submit may wait for the agent to be seen at work before the
 * pill stops claiming to know (an agent whose state the host cannot read). */
export const CONFIRM_MS = 20_000;

/** A Submit went out: into the agent's queue (it was working) or straight in.
 * `applied`: it was the **Make these changes** follow-up instead. `undo`: the
 * desktop's snapshot for an `apply` round (an answer to the round's markup
 * questions keeps the round's own). `logId`: the Submit's round id, where it
 * minted one. */
export function startRound(queued: boolean, now: number, applied = false, undo?: RoundUndo, logId?: string): Round {
  const round: Round = { phase: queued ? "queued" : "sent", since: now, sentAt: now, idleSince: null };
  return { ...round, ...(applied ? { applied: true } : {}), ...(undo ? { undo } : {}), ...(logId ? { logId } : {}) };
}

/** Whether the agent is done with the round for now (or nothing says what it
 * does) — when the pill offers its follow-up. */
function done(round: Round): boolean {
  return round.phase === "finished" || round.phase === "unconfirmed";
}

/** Whether **Make these changes** fits the round: a `list` round (no undo —
 * the agent has only listed the changes) is done and the follow-up has not
 * gone out yet. */
export function canApply(round: Round | null): boolean {
  return round !== null && !round.applied && round.undo === undefined && done(round);
}

/** Whether **Undo** fits the round: an `apply` round, done, whose undo has
 * not gone through yet. */
export function canUndo(round: Round | null): boolean {
  return round !== null && round.undo?.state === "ready" && done(round);
}

/** The round once its Undo `id` went through (or is gone): offered no more.
 * The same round when it holds another undo — an answer that arrives after a
 * new Submit replaced the round never touches the new one's. */
export function undoneRound(round: Round, id: string): Round {
  return round.undo?.id === id && round.undo.state !== "done" ? { ...round, undo: { ...round.undo, state: "done" } } : round;
}

/** Whether `round` still holds the undo `id` — a slow undo call's answer
 * speaks only to the round it was made for. */
export function holdsUndo(round: Round | null, id: string): boolean {
  return round?.undo?.id === id;
}

/** A round sent on this file before the live one, as the rounds list keeps
 * it — newest first, in memory, for as long as the view stays open.
 * `finished`: the agent was done with it when the next round went out.
 * `undo`: its own undo, settled at that finish and still to be had (`ready`)
 * or gone through (`done`). `joined`: it was still under way when the next
 * round went out, so its changes cannot be told from that round's: its undo
 * moved on to that round, which puts both back (`RoundUndo.also`). */
export type PastRound = { logId: string | null; sentAt: number; finished: boolean; applied?: boolean; undo?: RoundUndo; joined?: boolean };

/** How many earlier rounds the list keeps: fewer than the backend holds
 * snapshots for (`markup_rounds::KEEP_ROUNDS`), so a listed Undo is not one
 * it pruned. */
export const MAX_PAST_ROUNDS = 12;

/** Every log id an undo forgets: its own round's and those of the rounds
 * joined into it. */
export function undoLogIds(undo: RoundUndo): string[] {
  return [undo.logId, ...(undo.also ?? [])];
}

/** A new Submit goes out over `live`, the round before it: that round joins
 * the list, and the new round's undo is decided.
 *
 * A round the agent had finished keeps its own undo (settled at that finish).
 * A round still under way — or one whose end nothing confirmed — has no
 * after-snapshot of its own, and the new round's before-snapshot was taken in
 * the middle of it: neither alone would put the files back to a state the
 * reader ever saw. So the earlier round's undo moves on to the new round
 * (`joined`), is settled when that one finishes, and undoes both. Where the
 * new round has no snapshot at all (a `list` round), nothing can carry the
 * earlier undo on: it is given up rather than offered half-true.
 *
 * `next`: the new Submit's log id and the undo its answer brought. */
export function stackRound(
  past: readonly PastRound[],
  live: Round | null,
  next: { logId: string; undo?: RoundUndo },
): { past: PastRound[]; undo: RoundUndo | undefined } {
  if (!live) return { past: [...past], undo: next.undo };
  const logId = live.logId ?? live.undo?.logId ?? null;
  const entry: PastRound = { logId, sentAt: live.sentAt, finished: live.phase === "finished", ...(live.applied ? { applied: true } : {}) };
  const open = live.undo?.state === "ready" && live.phase !== "finished";
  if (!open) {
    const kept = live.undo ? { ...entry, undo: live.undo } : entry;
    return { past: [kept, ...past].slice(0, MAX_PAST_ROUNDS), undo: next.undo };
  }
  const carried = live.undo as RoundUndo;
  const undo: RoundUndo | undefined = next.undo
    ? { id: carried.id, state: "ready", logId: next.logId, also: undoLogIds(carried) }
    : undefined;
  return { past: [{ ...entry, joined: true }, ...past].slice(0, MAX_PAST_ROUNDS), undo };
}

/** The undo a row of the list offers: the row's own, ready, and nothing
 * newer still to undo or under way — rounds come off newest first, since an
 * older round's files are the newer one's starting point. `index` counts
 * from the newest earlier round (0). The backend still refuses an undo whose
 * files changed since; this only keeps the offer honest. */
export function canUndoPast(past: readonly PastRound[], live: Round | null, index: number): boolean {
  const row = past[index];
  if (!row || row.undo?.state !== "ready" || !row.finished) return false;
  if (live && (live.undo?.state === "ready" || !done(live))) return false;
  return past.slice(0, index).every((newer) => newer.undo?.state !== "ready");
}

/** The list once the undo `id` went through (or is gone). */
export function undonePast(past: readonly PastRound[], id: string): PastRound[] {
  return past.map((row) => (row.undo?.id === id && row.undo.state !== "done" ? { ...row, undo: { ...row.undo, state: "done" as const } } : row));
}

/** Whether the list still holds the undo `id` — a slow undo call's answer
 * speaks only to the round it was made for. */
export function pastHoldsUndo(past: readonly PastRound[], id: string): boolean {
  return past.some((row) => row.undo?.id === id);
}

/** How a row of the list reads, by what became of its round. */
export type PastRoundState = "finished" | "joined" | "undone" | "sent";
export function pastRoundState(row: PastRound): PastRoundState {
  if (row.undo?.state === "done") return "undone";
  if (row.joined) return "joined";
  return row.finished ? "finished" : "sent";
}

/** A view opened again over marks sent before: no Submit of its own, so the
 * pill appears only once the agent is seen at work. */
export function followRound(agent: Exclude<AgentSignal, "idle">, now: number): Round {
  return { phase: agent, since: now, sentAt: now, idleSince: null };
}

/** The round after one look at the agent — the same object when nothing
 * changed, so a host can step it on every render without looping. */
export function stepRound(round: Round, agent: AgentSignal, now: number): Round {
  if (agent !== "idle") {
    if (round.phase === agent && round.idleSince === null) return round;
    return { ...round, phase: agent, since: round.phase === agent ? round.since : now, idleSince: null };
  }
  switch (round.phase) {
    case "sent":
    case "queued":
      return now - round.sentAt >= CONFIRM_MS ? { ...round, phase: "unconfirmed", since: now } : round;
    case "working":
    case "question": {
      const idle = round.idleSince ?? now;
      if (now - idle >= SETTLE_MS) return { ...round, phase: "finished", since: now, idleSince: null };
      return round.idleSince === null ? { ...round, idleSince: now } : round;
    }
    default:
      return round;
  }
}

/** Milliseconds until the round could change with the agent as it is — when
 * a host should look again — or `null` when only the agent can change it. */
export function nextCheck(round: Round, agent: AgentSignal, now: number): number | null {
  if (agent !== "idle") return null;
  if (round.phase === "sent" || round.phase === "queued") return Math.max(0, CONFIRM_MS - (now - round.sentAt));
  if ((round.phase === "working" || round.phase === "question") && round.idleSince !== null) return Math.max(0, SETTLE_MS - (now - round.idleSince));
  return null;
}

/** The longest dialog line the pill shows; the rest is the tab's to show. */
const DIALOG_LINE_MAX = 160;

/** The line of a dialog the agent's tab waits on that the round's pill shows,
 * read-only, on both hosts: the last paragraph of its own question (the
 * Reader's `ask`, `questionParts`) — "Do you want to make this edit to
 * main.tex?" — whitespace collapsed and clipped. It only says whether leaving
 * the PDF is worth it now: the answer is given in the tab, where the whole
 * dialog and what it was drawn onto are on screen. */
export function dialogLine(ask: readonly string[]): string | undefined {
  for (let index = ask.length - 1; index >= 0; index -= 1) {
    const line = ask[index].replace(/\s+/g, " ").trim();
    if (line) return line.length > DIALOG_LINE_MAX ? `${line.slice(0, DIALOG_LINE_MAX - 1).trimEnd()}…` : line;
  }
  return undefined;
}

/** What an undo would put back, as the confirm dialog says it on both hosts:
 * the files (project-relative), how many more were not named, the PDF's
 * fate, and the files changed outside the project folder, which the undo
 * leaves as they are: named from the repo's top on the desktop, only counted
 * on the phone (`outsideMore` alone; an older backend sends neither). */
export function undoSummary(
  changes: {
    files: readonly { path: string }[];
    more: number;
    pdf: "restored" | "kept" | "none";
    outside?: readonly string[];
    outsideMore?: number;
  },
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): string {
  const named = changes.files.map((file) => file.path).join(", ");
  const outsideNamed = (changes.outside ?? []).join(", ");
  const outsideMore = changes.outsideMore ?? 0;
  const outside = !outsideNamed
    ? outsideMore === 0 ? "" : t(outsideMore === 1 ? "mobile.markup.undo.outsideOne" : "mobile.markup.undo.outsideCount", { count: outsideMore })
    : t("mobile.markup.undo.outside", { files: outsideMore > 0 ? t("mobile.markup.undo.andMore", { files: outsideNamed, count: outsideMore }) : outsideNamed });
  const files = !named && changes.more === 0
    ? t(outside ? "mobile.markup.undo.noProjectFiles" : "mobile.markup.undo.noFiles")
    : t("mobile.markup.undo.files", { files: changes.more > 0 ? t("mobile.markup.undo.andMore", { files: named || "…", count: changes.more }) : named });
  const pdf = changes.pdf === "restored" ? t("mobile.markup.undo.pdfRestored") : changes.pdf === "kept" ? t("mobile.markup.undo.pdfKept") : "";
  return [files, pdf, outside].filter(Boolean).join(" ");
}

/** The round pill's words, by phase; `finished` takes the PDF check's. The
 * desktop names its tab in `question` (`pdfMarkup.round.question`). */
export const ROUND_KEYS: Record<Exclude<RoundPhase, "finished">, TranslationKey> = {
  sent: "mobile.markup.round.sent",
  queued: "mobile.markup.round.queued",
  working: "mobile.markup.round.working",
  question: "mobile.markup.round.question",
  unconfirmed: "mobile.markup.round.unconfirmed",
};

/** Why an asked-for `apply` round runs as `list` (the backend's `noUndo`). */
export const NO_UNDO_KEYS: Record<string, TranslationKey> = {
  not_git: "mobile.markup.noUndo.notGit",
  no_git: "mobile.markup.noUndo.noGit",
  too_big: "mobile.markup.noUndo.tooBig",
  filtered: "mobile.markup.noUndo.filtered",
  git_failed: "mobile.markup.noUndo.gitFailed",
  remote: "mobile.markup.noUndo.remote",
  not_pdf: "mobile.markup.noUndo.notPdf",
};

/** What an undo call's refusal reads as — each host reads its own error shape
 * into this (the desktop `pdfMarkupUndoFailure`, the phone `markupUndoConflict`
 * and the `ApiError` code): `conflict` is set when the files changed since. */
export type UndoFailure = { code: string; conflict: { files: readonly string[]; more: number } | null };

/** The pill's line for a failed undo call, the same on both hosts: the files
 * changed since (nothing was changed; checked before the code), an undo the
 * backend no longer holds (`gone`: the caller offers it no more), or a plain
 * failure — which may have put some files back. `reason` is the failure
 * already worded by the host (it keeps its own error-code table). */
export function undoFailureNote(
  failure: UndoFailure,
  step: "preview" | "undo",
  reason: string,
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string,
): { text: string; alert: true; gone: boolean } {
  if (failure.conflict) {
    const named = failure.conflict.files.map((path) => `\`${path}\``).join(", ") || "…";
    const files = failure.conflict.more > 0 ? t("mobile.markup.undo.andMore", { files: named, count: failure.conflict.more }) : named;
    return { text: t("mobile.markup.undo.conflict", { files }), alert: true, gone: false };
  }
  if (failure.code === "undo_gone" || failure.code === "round_not_found") return { text: t("mobile.markup.undo.gone"), alert: true, gone: true };
  return { text: t(step === "preview" ? "mobile.markup.undo.previewFailed" : "mobile.markup.undo.failed", { reason }), alert: true, gone: false };
}
