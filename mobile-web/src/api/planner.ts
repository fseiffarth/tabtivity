import type { MailCompleteAnswer } from "../../../src/types/mail";
import { MAIL_COMPLETE_TIMEOUT, api, reloadIfApplied } from "./core";

export interface TodoColumn { id: string; name: string; position: number; done: boolean; archived: boolean; intake: boolean; overdue: boolean; due_today: boolean; color?: string }
export interface TodoSubtask { id: string; title: string; done: boolean }
export interface TodoTaskInput {
  title: string;
  notes: string;
  due?: string | null;
  priority: number;
  percent: number;
  column: string;
  calendar_id: string;
  project_id?: string | null;
  tags: string[];
  subtasks: TodoSubtask[];
}
export interface TodoCard extends TodoTaskInput { id: string; done: boolean; rank?: number }
export interface TodoCalendar { id: string; name: string }
export interface TodoProject { id: string; name: string }
export interface TodoBoard {
  columns: TodoColumn[];
  tasks: TodoCard[];
  calendars: TodoCalendar[];
  projects: TodoProject[];
  /** False when the host read the board off its files with no window open. */
  desktop_available?: boolean;
}

/**
 * Mobile hosts from an earlier feature revision omitted empty arrays to save a
 * few bytes. The board UI treats those fields as collections, so normalize a
 * response at the boundary rather than allowing one untagged legacy card to
 * take down the whole screen.
 */
export function normalizeTodoBoard(board: TodoBoard): TodoBoard {
  return {
    ...board,
    // `archived` is the newest of these fields, so a desktop older than it sends
    // a column without one; false is the honest reading — a board that has no
    // archive column has nothing for "hide archived" to hide.
    columns: (board.columns ?? []).map((column) => ({
      ...column,
      archived: column.archived ?? false,
      // `intake` is newer still, and a desktop that does not send one had the
      // board laid out so that the leftmost open column *was* the intake — which
      // is what the callers fall back to when no column carries the flag.
      intake: column.intake ?? false,
      // The date-governed pair. False from an older desktop is the honest
      // reading again: a board that flags neither has no column a deadline
      // decides, so no move into one needs refusing.
      overdue: column.overdue ?? false,
      due_today: column.due_today ?? false,
    })),
    tasks: (board.tasks ?? []).map((task) => ({
      ...task,
      notes: task.notes ?? "",
      tags: task.tags ?? [],
      subtasks: task.subtasks ?? [],
    })),
    calendars: board.calendars ?? [],
    projects: board.projects ?? [],
  };
}
export type MobileAlertKind = "mail" | "event" | "task";
export type MobileAlertSeverity = "overdue" | "now" | "soon" | "upcoming";
/** A bounded snapshot of the desktop Alerts feed. Source ids never cross the
 * mobile boundary: the only two handles a row carries are opaque and named by
 * the desktop — the board card behind a task row, and the row itself, which is
 * what `resolveAlert` presses the ✓ on. What that ✓ *does* stays desktop-side. */
export interface MobileAlertItem {
  kind: MobileAlertKind;
  severity: MobileAlertSeverity;
  title: string;
  detail: string;
  at?: string;
  all_day: boolean;
  minutes_away?: number;
  days_away?: number;
  /** `kind === "task"` only: the board's own opaque card id, so tapping the row
   * can open that card rather than dropping the reader at the whole board. */
  task_id?: string;
  /** The row's opaque handle, the one thing `resolveAlert` needs to press its ✓.
   * It names a row of this feed and nothing behind it — a row the desktop could
   * not mint a handle for simply carries no ✓. */
  alert_id?: string;
}
export interface MobileAlerts { enabled: boolean; items: MobileAlertItem[] }

/** `POST /api/v1/alerts` — the desktop strip's ✓, pressed from the phone.
 *
 * What Done means is the desktop's and stays there: a card is completed into
 * the board's Done column, a mail's local priority mark is cleared, a meeting is
 * muted in the strip. None of the three deletes anything, and the phone names
 * only the row. The answer is the feed as it stands afterwards, so the list the
 * ✓ came from is replaced rather than patched by guesswork. */
export function resolveAlert(alertId: string): Promise<{ alerts: MobileAlerts }> {
  return reloadIfApplied(
    api("/api/v1/alerts", { method: "POST", body: JSON.stringify({ alert_id: alertId }) }),
    () => api("/api/v1/alerts"),
  );
}
/** A bounded, read-only occurrence expanded by the connected desktop. It never
 * carries a calendar/event id, notes, conferencing links, or write capability. */
export interface MobileCalendarEvent {
  id: string;
  calendar_id: string;
  occurrence_start: string;
  start: string;
  end: string;
  all_day: boolean;
  title: string;
  location?: string;
  notes?: string;
  conference?: string;
  category?: string;
  color: string;
  status?: string;
  recurring: boolean;
}
export interface MobileCalendarInfo {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  readonly: boolean;
  /** A subscribed feed. Only the fact crosses; the feed URL, which routinely
   * embeds a private token, stays on the desktop. */
  subscribed?: boolean;
  caldav: boolean;
}
export interface MobileCalendarEventInput {
  calendar_id: string;
  start: string;
  end: string;
  all_day: boolean;
  title: string;
  location: string;
  notes: string;
  conference: string;
  category: string;
  status: string;
}
export type CalendarAction =
  | { type: "create_event"; event: MobileCalendarEventInput }
  | { type: "update_event"; event_id: string; event: MobileCalendarEventInput }
  | { type: "delete_event"; event_id: string }
  | { type: "create_calendar"; name: string; color: string }
  | { type: "update_calendar"; calendar_id: string; name: string; color: string; visible: boolean }
  | { type: "delete_calendar"; calendar_id: string };
export interface MobileCalendar {
  month: string;
  week_start: 0 | 1;
  calendars: MobileCalendarInfo[];
  events: MobileCalendarEvent[];
  truncated: boolean;
  /** False when the host expanded the month off its files with no window open. */
  desktop_available?: boolean;
}
export interface MobileMailFolder { id: string; name: string; kind: string; unread: number; total: number }
export interface MobileMailAccount { id: string; label: string; address: string; folders: MobileMailFolder[] }
export interface MobileMailHeader { id: string; subject: string; sender: { name?: string; address: string }; date: string; seen: boolean; flagged?: boolean; answered?: boolean; has_attachments: boolean; preview: string }
export interface MobileMailAttachment { filename: string; mime: string; size: number }
/** The only flag writes the phone may ask for. Delete and move do not exist here. */
export type MailMarkAction = "seen" | "unseen" | "flag" | "unflag";
/** What the connected desktop lets this phone *do* to mail, beyond reading.
 * Both are desktop settings, default off; the phone hides the controls rather
 * than discovering a refusal. Absent from an older desktop means off. */
export interface MobileMailWrites { actions?: boolean; reply?: boolean }
export type MobileMailView =
  | ({ view: "overview"; accounts: MobileMailAccount[] } & MobileMailWrites)
  /** `syncing`: the desktop is still fetching the folder from the server; ask again. */
  | { view: "folder"; folder: MobileMailFolder; messages: MobileMailHeader[]; total: number; offset: number; syncing?: boolean }
  | { view: "message"; message: MobileMailHeader; body: string; truncated: boolean; attachments: MobileMailAttachment[] };

/** `POST …/mail/folders/{folder}/messages/{message}/complete` — how `draft`, the
 * reply being typed, goes on, by the desktop's local Mail model, asked through
 * the open desktop window (no window: `unavailable`, never an error). The
 * opaque folder and message ids and the page `offset` are the reply route's;
 * `text` is what to append. Every failure is a `status`. */
export function completeMailReply(folderId: string, messageId: string, offset: number, draft: string, signal?: AbortSignal): Promise<MailCompleteAnswer> {
  return api<MailCompleteAnswer>(
    `/api/v1/mail/folders/${encodeURIComponent(folderId)}/messages/${encodeURIComponent(messageId)}/complete`,
    { method: "POST", body: JSON.stringify({ draft, offset }), signal },
    MAIL_COMPLETE_TIMEOUT,
  );
}

/** The same route with `warm: true`: the desktop feeds the model the mail being
 * answered ahead of the first keystroke. Answers `warmed` at once. */
export function warmMailReply(folderId: string, messageId: string, offset: number): Promise<MailCompleteAnswer> {
  return api<MailCompleteAnswer>(
    `/api/v1/mail/folders/${encodeURIComponent(folderId)}/messages/${encodeURIComponent(messageId)}/complete`,
    { method: "POST", body: JSON.stringify({ warm: true, offset }) },
    MAIL_COMPLETE_TIMEOUT,
  );
}
