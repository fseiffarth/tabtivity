import type { Mark, MarkTick } from "../markup/layer";
import { MARKUP_ID, type MarkupChange, type MarkupObject, type MarkupSaved, type MarkupSummary, type MarkupTransport } from "../markup/object";
import { ApiError, MARKUP_TIMEOUT, api } from "./core";

/** Which file a markup submit is about, named the way the phone holds it: a
 * project file's sealed token, or an outbox leaf. */
export type MarkupSource = { files: string } | { outbox: string };
/** One marked page: its displayed size, its marks in that size's units, and
 * its layer PNG's inbox reference (`markup.rs`). */
export interface MarkupPageBody { n: number; size: [number, number]; marks: Mark[]; layer: string }
/** `instruction` is the phone's own wording of what to do with the marks
 * (`markupInstruction.ts`), absent while the desktop's default stands; `ask`
 * its asking dial (0–4), absent at the default stop; `mode` what **Apply
 * marks directly** asks for (absent = `list`); `round` this Submit's id
 * (`mintRound`), which the prompt names its marks under for the agent's
 * ticks (`markup_done`, `docs/done/markup_tick_approve_plan.md`); `origin`
 * `viewer` when the markup view has no agent chat to send to, so the prompt
 * tells the agent to ask only through `markup_ask` (absent = `chat`). */
export interface MarkupBody {
  source: MarkupSource; pages: MarkupPageBody[]; picture?: string; instruction?: string; ask?: number; mode?: MarkupMode; round?: string; origin?: MarkupOrigin;
  /** The file's markup object as it is after this Submit (the marks moved to
   * the sent side, the message gone): the host writes it with the round in
   * one patch (`docs/markup_objects_plan.md` §2.3). `base` null for a file
   * with no object yet. */
  markup?: { base: number | null; change: MarkupChange };
}
/** Where a markup round was started: an agent tab's chat, or a viewer whose
 * reader is looking at the PDF rather than the chat (`markup::Origin`). */
export type MarkupOrigin = "chat" | "viewer";
/** `apply`: the agent makes the changes and an undo snapshot backs them;
 * `list`: it lists them first (**Make these changes**). */
export type MarkupMode = "apply" | "list";
/** The prompt to send into the chat, and the marked copy's reference when the
 * desktop could bake one. `mode` is the one the round got — `apply` only with
 * an `undo` snapshot id — and `noUndo` why an asked-for `apply` runs as
 * `list` (`not_git`, `no_git`, `too_big`, `filtered`, `git_failed`, `remote`,
 * `not_pdf`). An older desktop answers neither: a `list` round. */
export interface MarkupAnswer {
  prompt: string; marked?: string | null; mode?: MarkupMode; undo?: string | null; noUndo?: string | null;
  /** The round was recorded on the file's markup object `id` at `rev`;
   * `saved` whether the Submit's `markup` change went in with it (false: the
   * object moved on meanwhile — the view writes it again). Absent from an
   * older host, or when the object could not be written (the Submit stands). */
  markup?: { id: string; rev: number; saved: boolean };
}

/** `POST /api/v1/tabs/{id}/markup` — the markup view's **Submit**, after the
 * layer PNGs went up through `uploadToInbox`. */
export async function submitMarkup(tabId: string, body: MarkupBody): Promise<MarkupAnswer> {
  const answer = await api<MarkupAnswer>(
    `/api/v1/tabs/${encodeURIComponent(tabId)}/markup`,
    { method: "POST", body: JSON.stringify(body) },
    MARKUP_TIMEOUT,
  );
  if (typeof answer.prompt !== "string" || !answer.prompt.trim()) throw new ApiError(200, "malformed_response");
  return answer;
}

/** One file an undo puts (or put) back, project-relative. */
export interface MarkupUndoFile { path: string; change: "added" | "modified" | "deleted" | "changed" }
/** What an undo would do (preview) or did: the files, how many more it did
 * not name, and the PDF's fate — back to before, kept as it is (changed
 * since), or not part of it. `outsideMore`: how many files changed
 * elsewhere in the repo, which the undo leaves alone — counted, never named
 * to a phone (a sibling project's names). */
export interface MarkupUndoChanges { files: MarkupUndoFile[]; more: number; pdf: "restored" | "kept" | "none"; outsideMore: number }

function markupUndoPath(tabId: string, undoId: string): string {
  return `/api/v1/tabs/${encodeURIComponent(tabId)}/markup/undo/${encodeURIComponent(undoId)}`;
}

/** The desktop's snapshot calls share one 30 s budget each
 * (`markup_rounds::OPERATION_BUDGET`); the phone waits past it. */
const MARKUP_UNDO_TIMEOUT = 40_000;

function undoChanges(answer: Partial<MarkupUndoChanges> | null | undefined): MarkupUndoChanges {
  const files = Array.isArray(answer?.files)
    ? answer.files.filter((file): file is MarkupUndoFile => !!file && typeof file.path === "string")
    : [];
  const pdf = answer?.pdf === "restored" || answer?.pdf === "kept" ? answer.pdf : "none";
  // An older desktop sends no `outsideMore`; names outside the project, were
  // any sent, are only counted.
  const named = (answer as { outside?: unknown } | null | undefined)?.outside;
  const outsideMore = (Array.isArray(named) ? named.length : 0)
    + (typeof answer?.outsideMore === "number" && answer.outsideMore > 0 ? answer.outsideMore : 0);
  return { files, more: typeof answer?.more === "number" ? answer.more : 0, pdf, outsideMore };
}

/** `POST …/markup/undo/{id}/settle` — the round's after-snapshot, each time
 * the round finishes (the last one wins). */
export async function settleMarkupUndo(tabId: string, undoId: string): Promise<void> {
  await api(`${markupUndoPath(tabId, undoId)}/settle`, { method: "POST" }, MARKUP_UNDO_TIMEOUT);
}

/** `GET …/markup/undo/{id}` — what an undo would put back. */
export async function previewMarkupUndo(tabId: string, undoId: string): Promise<MarkupUndoChanges> {
  return undoChanges(await api<Partial<MarkupUndoChanges>>(markupUndoPath(tabId, undoId), undefined, MARKUP_UNDO_TIMEOUT));
}

/** `POST …/markup/undo/{id}` — puts the round's changes back. Refused with
 * `409 undo_conflict` (`markupUndoConflict` reads its files) and nothing
 * changed, `410 undo_gone`, `404 round_not_found`, `500 undo_failed`. */
export async function runMarkupUndo(tabId: string, undoId: string): Promise<MarkupUndoChanges> {
  return undoChanges(await api<Partial<MarkupUndoChanges>>(markupUndoPath(tabId, undoId), { method: "POST" }, MARKUP_UNDO_TIMEOUT));
}

/** An `undo_conflict` refusal's files changed since the round, and how many
 * more; `null` for any other failure. */
export function markupUndoConflict(error: unknown): { files: string[]; more: number } | null {
  if (!(error instanceof ApiError) || error.code !== "undo_conflict") return null;
  const detail = error.detail as { files?: unknown; more?: unknown } | undefined;
  const files = Array.isArray(detail?.files) ? detail.files.filter((file): file is string => typeof file === "string") : [];
  return { files, more: typeof detail?.more === "number" ? detail.more : 0 };
}

/** One question of an agent's markup ask (`markup_ask`,
 * `docs/done/markup_questions_mcp_plan.md`): 2–6 options, a 1-based `page` and a
 * `quote` of that page's words it is about. */
export interface PhoneMarkupQuestion {
  question: string;
  header?: string;
  options: { label: string; description?: string }[];
  multi_select: boolean;
  page?: number;
  quote?: string;
}
/** An agent's open markup ask: its random id, its questions, and the leaf
 * name of the file it is about (absent: any file). Never a path. */
/** The project file an ask is about, as the files drawer rows it — sealed by
 * the sidecar for the Focus banner (`protocol::MobileMarkupFile`). `place` is
 * its folder trail, `folder` its folder's token (none at the root). */
export interface PhoneMarkupFile {
  token: string; name: string; kind: string; size: number; modified: number; folder?: string; place: string;
}
/** `tab`: the public id of the agent tab that asked (a markup object's
 * questions, `…/markups/{id}/questions`); absent from the tab-scoped route. */
export interface PhoneMarkupAsk { id: string; file_name?: string; file_row?: PhoneMarkupFile; questions: PhoneMarkupQuestion[]; tab?: string | null }
/** One question's answer: option indices and/or a typed **Other…**. */
export interface PhoneMarkupAnswer { options: number[]; other?: string }

function markupBase(tabId: string): string {
  return `/api/v1/tabs/${encodeURIComponent(tabId)}/markup`;
}

/** `GET /api/v1/tabs/{id}/markup/questions[?source=…]` — the agent tab's
 * open markup question for the file a markup view shows (`source`), or every
 * open one (the Focus banner). `503 desktop_unavailable` with the window
 * closed: there is then no ask to show. A malformed answer reads as none. */
export async function listMarkupQuestions(tabId: string, source?: MarkupSource, signal?: AbortSignal): Promise<PhoneMarkupAsk[]> {
  return (await readMarkupQuestions(tabId, source, signal)).asks;
}

/** A positive whole number, as a tick's page and mark are. */
const positiveInteger = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/** The same route read whole: the open asks and — for the file a markup view
 * shows (`source`) — the agent's ticks (`markup_done`): which marks of which
 * Submit's round it says it handled, `{ round, page, mark }` with `mark`
 * 1-based into that round's page as sent. The view maps them to its own sent
 * marks (`tickedMarks`). Without a source (the Focus banner) the ticks are
 * every file's and mean nothing there: none are kept. An older sidecar sends
 * no `ticks`: none. A malformed tick is dropped, extra keys too. */
export async function readMarkupQuestions(tabId: string, source?: MarkupSource, signal?: AbortSignal): Promise<{ asks: PhoneMarkupAsk[]; ticks: MarkTick[] }> {
  const query = !source ? "" : `?source=${encodeURIComponent("files" in source ? `files:${source.files}` : `outbox:${source.outbox}`)}`;
  const { asks, ticks } = await api<{ asks?: unknown; ticks?: unknown }>(`${markupBase(tabId)}/questions${query}`, { signal });
  const shown = !Array.isArray(asks) ? [] : asks.filter((ask): ask is PhoneMarkupAsk => !!ask && typeof ask === "object"
    && typeof (ask as PhoneMarkupAsk).id === "string" && Array.isArray((ask as PhoneMarkupAsk).questions));
  const ticked: MarkTick[] = [];
  if (source && Array.isArray(ticks)) {
    for (const tick of ticks) {
      if (!tick || typeof tick !== "object") continue;
      const { round, page, mark } = tick as Record<string, unknown>;
      if (typeof round === "string" && round && positiveInteger(page) && positiveInteger(mark)) ticked.push({ round, page, mark });
    }
  }
  return { asks: shown, ticks: ticked };
}

/** `POST /api/v1/tabs/{id}/markup/answer` — one answer per question, in
 * order. The desktop builds the prompt and queues it into the tab; `409` with
 * `superseded` / `answered` / `gone` when the ask no longer takes it,
 * `delivery_failed` when it could not be queued (the ask is open again),
 * `not_delivered` when it could not and has closed. */
export function answerMarkupQuestions(tabId: string, askId: string, answers: PhoneMarkupAnswer[]): Promise<unknown> {
  return api(`${markupBase(tabId)}/answer`, { method: "POST", body: JSON.stringify({ ask_id: askId, answers }) });
}

/** `POST /api/v1/tabs/{id}/markup/dismiss` — **Answer in chat instead**. */
export function dismissMarkupQuestions(tabId: string, askId: string): Promise<unknown> {
  return api(`${markupBase(tabId)}/dismiss`, { method: "POST", body: JSON.stringify({ ask_id: askId }) });
}

// ── Markup objects (`docs/markup_objects_plan.md` §2.5) ─────────────────────
// One project-wide object per marked file, kept on the desktop machine and
// read and written by every view of the file, the phone's too. A file is
// named only by its sealed files token or an outbox leaf (`source`); what
// comes back is a handle (`mk-…`), a leaf and — where this phone may open
// the file — its row.

/** A markup object as the phone gets it: no paths, its own file row (or
 * null where this phone may not open the file). */
/** `file`: the drawer's row of a project file (null while the drawer is off,
 * or for an outbox copy); `outbox`: an outbox copy's stamped leaf (else null),
 * the `outbox:<leaf>` source it opens by. Ticks come without `by`. */
export type MobileMarkupObject = MarkupObject<PhoneMarkupFile | null> & { fileName?: string; outbox?: string | null };
/** A row of a project's open markups (`GET …/markups`), with `outbox` as the
 * object's. */
export type MobileMarkupSummary = MarkupSummary<PhoneMarkupFile | null> & { outbox: string | null };
/** What `GET /api/v1/markups/attention` says per project: open questions and
 * ticked marks waiting for approval. */
export type MarkupAttentionCounts = { asks: number; ticked: number };

/** The `source` query a markup route names its file by: `files:<token>` or
 * `outbox:<leaf>`. */
export function markupSourceParam(source: MarkupSource): string {
  return "files" in source ? `files:${source.files}` : `outbox:${source.outbox}`;
}

function markupsBase(projectId: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/markups`;
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** One summary row as this build reads it, or null. A row naming no handle,
 * no file name or no revision is dropped; counts default to zero. */
function readSummary(value: unknown): MobileMarkupSummary | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<MobileMarkupSummary>;
  if (typeof row.id !== "string" || !MARKUP_ID.test(row.id) || typeof row.fileName !== "string" || typeof row.rev !== "number") return null;
  const rounds = Array.isArray(row.rounds)
    ? row.rounds.filter((round): round is MobileMarkupSummary["rounds"][number] => !!round && typeof round === "object"
      && typeof round.id === "string" && typeof round.at === "string" && (round.state === "out" || round.state === "done" || round.state === "undone"))
      .map((round) => ({ id: round.id, at: round.at, state: round.state, tab: typeof round.tab === "string" ? round.tab : null }))
    : [];
  const file = row.file && typeof row.file === "object" && typeof row.file.token === "string" && typeof row.file.name === "string" ? row.file : null;
  return {
    id: row.id,
    kind: row.kind === "image" || row.kind === "model" || row.kind === "text" ? row.kind : "pdf",
    file,
    fileName: row.fileName,
    missing: row.missing === true,
    rev: row.rev,
    updated: typeof row.updated === "string" ? row.updated : "",
    unsent: count(row.unsent),
    sent: count(row.sent),
    ticked: count(row.ticked),
    asks: count(row.asks),
    rounds,
    outbox: typeof row.outbox === "string" && row.outbox ? row.outbox : null,
  };
}

/** `GET /api/v1/projects/{p}/markups` — the project's open markups. */
export async function listMarkups(projectId: string, signal?: AbortSignal): Promise<MobileMarkupSummary[]> {
  const { markups } = await api<{ markups?: unknown }>(markupsBase(projectId), signal ? { signal } : undefined);
  return Array.isArray(markups) ? markups.map(readSummary).filter((row): row is MobileMarkupSummary => row !== null) : [];
}

/** `GET /api/v1/projects/{p}/markups/at?source=…` — the object of the file
 * `source` names, or null when it has none. */
export async function readMarkupAt(projectId: string, source: string, signal?: AbortSignal): Promise<MobileMarkupObject | null> {
  const { markup } = await api<{ markup?: MobileMarkupObject | null }>(`${markupsBase(projectId)}/at?source=${encodeURIComponent(source)}`, signal ? { signal } : undefined);
  if (!markup || typeof markup !== "object" || typeof markup.id !== "string" || typeof markup.rev !== "number") return null;
  return markup;
}

/** `PUT /api/v1/projects/{p}/markups/at?source=…` — one write (§1.2), the
 * pieces changed since `base`. Refused `409 conflict` when one moved on. */
export async function saveMarkupAt(projectId: string, source: string, base: number | null, change: MarkupChange): Promise<MarkupSaved> {
  return api<MarkupSaved>(`${markupsBase(projectId)}/at?source=${encodeURIComponent(source)}`, { method: "PUT", body: JSON.stringify({ base, change }) });
}

/** `POST /api/v1/projects/{p}/markups/{id}/finish` — **Finish**: the object
 * and every mark in it go, for every view and agent tab. */
export async function finishMarkup(projectId: string, id: string): Promise<void> {
  await api(`${markupsBase(projectId)}/${encodeURIComponent(id)}/finish`, { method: "POST" });
}

/** `POST /api/v1/projects/{p}/markups/{id}/rounds/{round}` — a round
 * finished (`done`) or was put back (`undone`). */
export async function setMarkupRoundState(projectId: string, id: string, round: string, state: "done" | "undone"): Promise<{ rev: number; ended: boolean }> {
  const answer = await api<{ rev?: unknown; ended?: unknown }>(`${markupsBase(projectId)}/${encodeURIComponent(id)}/rounds/${encodeURIComponent(round)}`, { method: "POST", body: JSON.stringify({ state }) });
  return { rev: typeof answer.rev === "number" ? answer.rev : 0, ended: answer.ended === true };
}

/** `GET /api/v1/projects/{p}/markups/{id}/questions` — the markup's open asks
 * from every agent tab, each naming the asking tab's public id (`tab`). */
export async function readMarkupAsks(projectId: string, id: string, signal?: AbortSignal): Promise<PhoneMarkupAsk[]> {
  const { asks } = await api<{ asks?: unknown }>(`${markupsBase(projectId)}/${encodeURIComponent(id)}/questions`, signal ? { signal } : undefined);
  return !Array.isArray(asks) ? [] : asks.filter((ask): ask is PhoneMarkupAsk => !!ask && typeof ask === "object"
    && typeof (ask as PhoneMarkupAsk).id === "string" && Array.isArray((ask as PhoneMarkupAsk).questions));
}

/** `POST /api/v1/projects/{p}/markups/{id}/answer` — as the tab-scoped
 * route: one answer per question; the desktop queues the prompt for the tab
 * that asked. */
export function answerMarkupAsk(projectId: string, id: string, askId: string, answers: PhoneMarkupAnswer[]): Promise<unknown> {
  return api(`${markupsBase(projectId)}/${encodeURIComponent(id)}/answer`, { method: "POST", body: JSON.stringify({ ask_id: askId, answers }) });
}

/** `POST /api/v1/projects/{p}/markups/{id}/dismiss` — **Answer in chat instead**. */
export function dismissMarkupAsk(projectId: string, id: string, askId: string): Promise<unknown> {
  return api(`${markupsBase(projectId)}/${encodeURIComponent(id)}/dismiss`, { method: "POST", body: JSON.stringify({ ask_id: askId }) });
}

/** `GET /api/v1/markups/attention` — per project (public id), the open
 * questions and ticked marks its markups wait on, for Home. */
export async function readMarkupAttention(signal?: AbortSignal): Promise<Record<string, MarkupAttentionCounts>> {
  const { projects } = await api<{ projects?: unknown }>("/api/v1/markups/attention", signal ? { signal } : undefined);
  const out: Record<string, MarkupAttentionCounts> = {};
  if (!projects || typeof projects !== "object" || Array.isArray(projects)) return out;
  for (const [id, value] of Object.entries(projects)) {
    if (!value || typeof value !== "object") continue;
    const { asks, ticked } = value as Record<string, unknown>;
    if (count(asks) || count(ticked)) out[id] = { asks: count(asks), ticked: count(ticked) };
  }
  return out;
}

/** The phone's `MarkupTransport` (`mobile-web/src/markup/object.ts`) for one
 * project: a file is named by its `source` (`markupSourceParam`). */
export function markupsTransport(projectId: string): MarkupTransport<string, PhoneMarkupFile | null, PhoneMarkupFile | null> {
  return {
    list: () => listMarkups(projectId),
    read: (source) => readMarkupAt(projectId, source),
    save: (source, base, change) => saveMarkupAt(projectId, source, base, change),
    finish: (id) => finishMarkup(projectId, id),
    roundState: (id, round, state) => setMarkupRoundState(projectId, id, round, state),
  };
}
