/**
 * The markup questions MCP's window side, the parts with no React in them
 * (`docs/done/markup_questions_mcp_plan.md` P2): the typed calls into
 * `commands/markup_mcp.rs`, the card's picks as the answers those calls take,
 * the refusal codes in the reader's words, and where a question's pin goes on
 * its page (its `quote` found in the page's text runs, `pageText.ts`).
 *
 * An agent asks with `markup_ask`; the ask does not block it. Asks hang on
 * the file's markup object (`docs/markup_objects_plan.md` §2.4): a view lists
 * every tab's open asks for its markup, and an answer comes back here as the
 * prompt to queue into the tab that asked — the markup Submit's delivery.
 */
import { invoke } from "@tauri-apps/api/core";
import { listMarkups, readMarkup, type DesktopMarkupSummary } from "./markups";
import type { TranslationKey } from "../i18n";
import { pdfPageMatches, type SyncRect, type TextItemBox } from "./tex/tex";
import { markupReasonKey } from "./pdfMarkup";
import type { MarkupAnswer, MarkupQuestion } from "./markupQuestionPicks";

/** Rung by the backend (no payload) whenever an ask opens, closes or expires
 * (`services::markup_mcp::CHANGED_EVENT`). */
export const MARKUP_MCP_CHANGED = "markup-mcp-changed";

export {
  answersOf, ARRIVAL_GUARD_MS, arrivalGuard, MAX_OTHER, NO_PICK, splitRecommended, toggleOption, toggleOther,
  type ArrivalGuard, type MarkupAnswer, type MarkupChoice, type MarkupQuestion, type QuestionPick,
} from "./markupQuestionPicks";
/** An open ask as `markup_mcp_list` gives it (`services::markup_mcp::AskView`).
 *  Listed per markup (`listMarkupAsks`), each names the tab that asked
 *  (`asker`); the tab-scoped listing of the phone's bridge has none. */
export type MarkupAsk = {
  id: string;
  /** Project-relative path it is bound to; null shows on every file. */
  file: string | null;
  fileName: string | null;
  createdAt: string;
  questions: MarkupQuestion[];
  asker?: { scheduleTargetId: string };
};
export type MarkupAnswered = { prompt: string; receipt: string };
/** An answer taken: the prompt, the receipt that reopens the ask, and the
 *  tab to queue the prompt for (the one that asked). */
export type MarkupAnsweredTo = MarkupAnswered & { scheduleTargetId: string };

// ── Per markup (`docs/markup_objects_plan.md` §2.4) ──────────────────────

/** The markup's open asks, from every agent tab of the project. */
export async function listMarkupAsks(projectId: string, markupId: string): Promise<MarkupAsk[]> {
  const rows = await invoke<MarkupAsk[] | null>("markup_mcp_list", { projectId, markupId });
  return Array.isArray(rows) ? rows : [];
}

/** Closes the ask and answers the prompt to queue, for the tab that asked. */
export function answerMarkupAsk(projectId: string, askId: string, answers: MarkupAnswer[]): Promise<MarkupAnsweredTo> {
  return invoke<MarkupAnsweredTo>("markup_mcp_answer", { projectId, askId, answers });
}

/** The answer's prompt never reached the tab: open the ask again. */
export function reopenMarkupAsk(projectId: string, askId: string, receipt: string): Promise<void> {
  return invoke<void>("markup_mcp_reopen", { projectId, askId, receipt });
}

/** **Answer in chat instead**. */
export function dismissMarkupAsk(projectId: string, askId: string): Promise<void> {
  return invoke<void>("markup_mcp_dismiss", { projectId, askId });
}

// ── Per tab, read off the project's markups (the phone bridge, the idle-tab
// stop) ──────────────────────────────────────────────────────────────────

/** A mark an agent ticked off with `markup_done`, as the phone's card takes
 * it: the round id the view minted for that Submit, and the mark's 1-based
 * page and 1-based number among that page's submitted marks. */
export type MarkupTick = { round: string; page: number; mark: number };

const positive = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1;
const slashed = (path: string) => path.replace(/\\/g, "/");

/** The project's markups, those of the file `file` (project-relative) when
 *  given. */
async function markupsOf(projectId: string, file?: string): Promise<DesktopMarkupSummary[]> {
  const rows = await listMarkups(projectId);
  return file === undefined ? rows : rows.filter((row) => slashed(row.file) === slashed(file));
}

/** The open asks the tab (`scheduleTargetId`) made on the project's markups —
 *  on the file `file` (project-relative) when given. */
export async function listTabMarkupAsks(projectId: string, scheduleTargetId: string, file?: string): Promise<MarkupAsk[]> {
  const rows = await markupsOf(projectId, file);
  const asks = await Promise.all(rows.map((row) => listMarkupAsks(projectId, row.id).catch((): MarkupAsk[] => [])));
  return asks.flat().filter((ask) => ask.asker?.scheduleTargetId === scheduleTargetId);
}

/** Whether the open ask `askId` of the project was made by a tab other than
 *  `scheduleTargetId`. One that is not open is nobody's, for the answer's own
 *  code to name; a list that cannot be read throws. */
export async function askedByAnotherTab(projectId: string, scheduleTargetId: string, askId: string): Promise<boolean> {
  const rows = await markupsOf(projectId);
  const asks = await Promise.all(rows.map((row) => listMarkupAsks(projectId, row.id)));
  return asks.flat().some((ask) => ask.id === askId && ask.asker?.scheduleTargetId !== scheduleTargetId);
}

/** The marks the tab's agent ticked off on the project's markups — on the
 *  file `file` when given — read off each object (`Tick.by` is the tab). */
export async function listTabMarkupTicks(projectId: string, scheduleTargetId: string, file?: string): Promise<MarkupTick[]> {
  const rows = await markupsOf(projectId, file);
  const objects = await Promise.all(rows.map((row) => readMarkup(projectId, { id: row.id }).catch(() => null)));
  return objects.flatMap((object) => (object?.ticks ?? [])
    .filter((tick) => tick.by === scheduleTargetId && typeof tick.round === "string" && positive(tick.page) && positive(tick.mark))
    .map(({ round, page, mark }) => ({ round, page, mark })));
}

const ASK_REASONS: Record<string, TranslationKey> = {
  superseded: "pdfMarkup.questions.reason.superseded",
  answered: "pdfMarkup.questions.reason.answered",
  gone: "pdfMarkup.questions.reason.gone",
  invalid_answer: "pdfMarkup.questions.reason.invalid",
};

/** The words for an answer's refusal code — the ask's own codes first, then
 * the markup Submit's (a queue refusal such as the per-tab schedule cap). */
export function questionReasonKey(code: string): TranslationKey {
  return ASK_REASONS[code] ?? markupReasonKey(code);
}

/** The boxes (big points) of `quote` on `page`, from the page's text runs:
 * the whole quote, else its first six words (an agent's quote can run past
 * the end of a line the PDF broke differently). Empty when not found. */
export function quoteRects(items: TextItemBox[], page: number, quote: string): SyncRect[] {
  const text = quote.replace(/\s+/gu, " ").trim();
  if (!text) return [];
  const whole = pdfPageMatches(items, page, text, false)[0];
  if (whole?.length) return whole;
  const words = text.split(" ");
  if (words.length <= 6) return [];
  return pdfPageMatches(items, page, words.slice(0, 6).join(" "), false)[0] ?? [];
}

/** A question's badge on its page: at the quoted words (`rects`, big points),
 * or — no quote, or not found — in the page's top margin, `slot` badges in. */
export type QuestionPin = {
  askId: string;
  /** The question's index in its ask; the badge reads `?{index + 1}`. */
  index: number;
  rects: SyncRect[];
  slot: number;
};

/** Where each question of `asks` sits on `page`, given that page's text runs
 * (`null` while they are not read: every pin goes to the margin). Questions
 * without a page get no pin. */
export function pagePins(asks: readonly MarkupAsk[], page: number, items: TextItemBox[] | null): QuestionPin[] {
  const pins: QuestionPin[] = [];
  let slot = 0;
  for (const ask of asks) {
    ask.questions.forEach((question, index) => {
      if (question.page !== page) return;
      const rects = question.quote && items ? quoteRects(items, page, question.quote) : [];
      pins.push({ askId: ask.id, index, rects, slot: rects.length ? 0 : slot++ });
    });
  }
  return pins;
}
