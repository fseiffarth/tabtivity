/**
 * The native calendar's model, mirroring `src-tauri/src/schema/calendar.rs`.
 *
 * All timestamps are **local wall-clock**: `"YYYY-MM-DDTHH:MM"` when timed,
 * `"YYYY-MM-DD"` when all-day. Ends are **exclusive** (an all-day event on the
 * 8th ends `"2026-07-09"`). See `src/lib/calendar/calendarTime.ts` for the math.
 */

/** The views a calendar tab can show. */
export type CalendarViewKind =
  | "day"
  | "week"
  | "multiweek"
  | "month"
  | "agenda"
  | "tasks";

/** One named, colored calendar in the sidebar list. */
export interface Calendar {
  id: string;
  name: string;
  /** CSS color its events render in. */
  color: string;
  /** Unchecked in the sidebar → its events drop out of every view. */
  visible: boolean;
  readonly: boolean;
  /**
   * The ICS feed URL this calendar was subscribed from (e.g. TimeTree's
   * calendar-export URL), if any — set on first "Refresh from URL" import and
   * read back to find which calendar a later refresh replaces. Rides the
   * Rust schema's `#[serde(flatten)] extra` map, so an older build reading
   * this file simply doesn't recognize the key rather than failing to parse.
   * Absent for a calendar imported from a local file or created by hand.
   */
  source_url?: string;
  /**
   * The `CalDavAccount.id` this calendar is synced from, and the collection's
   * own URL on that account. Both ride the Rust schema's `extra` flatten, the
   * same way `source_url` does.
   *
   * Deliberately **only the pointer**: the login, the sync cursors and the
   * keychain reference live in `caldav/accounts.json`, not here — this file is
   * read by every calendar tab on mount and exported alongside a calendar, and
   * account plumbing has no business in either (`docs/caldav_plan.md`).
   */
  caldav_account_id?: string;
  caldav_href?: string;
  /**
   * Filled from an `.ics` file (`stores/calendar/importIcs`). Rides `extra`
   * like the keys above; the root agent's read tools show such a calendar's
   * text as external. Absent on calendars imported before the mark existed.
   */
  imported?: boolean;
  /**
   * Reminders for this calendar's events are switched off — no popup, no OS
   * notification (`stores/calendar/alarms`). Rides `extra` like the keys above;
   * absent means on. Independent of `visible`.
   */
  alerts_off?: boolean;
}

/** How often a recurring event repeats. */
export type Freq = "daily" | "weekly" | "monthly" | "yearly";

/** A recurrence rule. `until` and `count` are mutually exclusive ends. */
export interface Rrule {
  freq: Freq;
  /** Repeat every N periods. */
  interval: number;
  /** Weekly only: weekdays to fire on, `0` = Sunday … `6` = Saturday. */
  byweekday?: number[];
  /** Monthly only: day of month (1-31). Absent → the event's own day. */
  bymonthday?: number | null;
  /**
   * Monthly and yearly: the numbered weekdays to fire on — `{ n: 2, day: 2 }` is
   * the 2nd Tuesday, `{ n: -1, day: 5 }` the last Friday. Monthly counts within
   * each month; yearly within the month the event starts in (iCalendar's
   * `FREQ=YEARLY;BYMONTH=11;BYDAY=4TH`). Takes precedence over `bymonthday`.
   */
  bynthweekday?: NthWeekday[];
  /** Inclusive last date (`"YYYY-MM-DD"`) the rule may fire on. */
  until?: string | null;
  /** Total occurrences, counting the first. */
  count?: number | null;
  /**
   * The RRULE value exactly as imported, kept only when the fields above could
   * not hold all of it (an `HOURLY` part, `BYSETPOS` over several days, several
   * `BYMONTHDAY`s…). Export writes it back verbatim while the rule still says
   * what it said on import, so a CalDAV push never replaces the server's rule
   * with Tabtivity's reduced reading of it. Any edit to the rule drops it.
   */
  ics_value?: string | null;
}

/** One numbered weekday of a recurrence: the `n`th (negative: from the end) `day`. */
export interface NthWeekday {
  /** `1`…`5` from the start of the month, `-1`…`-5` from its end. */
  n: number;
  /** `0` = Sunday … `6` = Saturday. */
  day: number;
}

/** A single occurrence edited away from its master ("this event only"). */
export interface EventOverride {
  /** The occurrence's start as the rule generated it — the key. */
  occurrence_start: string;
  start?: string | null;
  end?: string | null;
  title?: string | null;
  location?: string | null;
  notes?: string | null;
}

/** A reminder, fired `minutes_before` the occurrence starts. */
export interface Alarm {
  minutes_before: number;
}

/** `"confirmed"` (default) | `"tentative"` | `"cancelled"`. */
export type EventStatus = "confirmed" | "tentative" | "cancelled";

/** A calendar event. `end` is exclusive. */
export interface CalendarEvent {
  id: string;
  calendar_id: string;
  start: string;
  end: string;
  all_day: boolean;
  title: string;
  location?: string;
  notes?: string;
  /** The video call's join URL (`http(s)` only). Its own field rather than a
   *  convention on `location`, because a Join button must not be a guess about
   *  what a room name means — see `lib/calendar/conference.ts`, which still *derives* one
   *  from `location`/`notes` for the imported invitations that carry it there. */
  conference?: string;
  category?: string;
  status?: EventStatus | "";
  rrule?: Rrule | null;
  /** Occurrence starts deleted from the series. */
  exdates?: string[];
  overrides?: EventOverride[];
  alarms?: Alarm[];
  /** The CalDAV resource this row was synced from, and its ETag. Present only
   *  on rows a CalDAV sync created; they are what the reconciliation matches on,
   *  so nothing else may write them. */
  caldav_href?: string;
  caldav_etag?: string;
  /** A local edit of a row in a writable CalDAV calendar that the server has not
   *  accepted yet (gap 32). A sync pushes it before it fetches and never merges
   *  over it; only a push the server accepted, or "Use the server's", clears it.
   *  Kept by the backend through every edit within the calendar. */
  caldav_dirty?: boolean;
  /** The resource URL this dirty row had when the server deleted it: the row was
   *  kept as local-only, and the conflict dialog asks whether to put it back. */
  caldav_server_deleted?: string;
  /** The store's revision of this row; `caldav_push` clears `caldav_dirty` only
   *  for the revision it sent. */
  rev?: number;
  /** The iCalendar `UID` this row arrived with — the calendar object's identity
   *  everywhere outside this app. Empty for a row written here, which serializes
   *  under a stable synthetic uid instead (`lib/calendar/ics.ts`'s `icsUid`). Never
   *  displayed; it exists so a row can go *back* to the server as the object it
   *  came from rather than as a second copy of it. */
  uid?: string;
  /** Set on a row that **is** a single-occurrence override of a repeating series
   *  — the rule-generated slot it replaces (`RECURRENCE-ID`). CalDAV has no
   *  separate occurrence object, so master and overrides arrive as separate rows
   *  sharing one `caldav_href`, and this is what says which is which. An event
   *  authored here keeps its occurrence edits in `overrides` instead; the
   *  serializer writes both shapes the same way. */
  recurrence_id?: string;
  /** The mail this event was made from (the mail pane's AI extract). Its title
   *  is the sender's words, so a root agent's tools serve it as `external`
   *  (`services::root_mcp::event_view`). Sticky: the backend keeps it through
   *  every edit and CalDAV merge, and a pasted copy carries it on. Never sent
   *  to a CalDAV server. */
  from_mail?: EventMailLink;
}

/** Identifiers only — no subject or sender: `CalendarEvent.from_mail`. */
export interface EventMailLink {
  message_id: string;
  account_id?: string;
}

/** One checklist item inside a task. */
export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

/** The mail a card was converted from — identifiers plus a snapshot taken at
 *  conversion, never a path. `message_id` is the `MailHeader.id` store key that
 *  `mail_body`/`mail_flag`/`mail_priority_set` take. The subject/from are frozen
 *  so the card still reads after the message is deleted from the server. */
export interface TaskMailLink {
  message_id: string;
  account_id?: string;
  folder_id?: string;
  subject?: string;
  from?: string;
  priority_at_convert?: string;
}

/** The appointment a card was converted from — `TaskMailLink`'s twin, built the
 *  same way and for the same reasons: identifiers plus a snapshot frozen at
 *  conversion, so the card still reads after the event is deleted.
 *
 *  It names an **occurrence**, never a series: `occurrence_start` is what makes
 *  next week's instance of a weekly meeting a card of its own rather than a
 *  duplicate of this week's. */
export interface TaskEventLink {
  event_id: string;
  /** The occurrence's local start stamp (`"YYYY-MM-DDTHH:MM"`). */
  occurrence_start?: string;
  calendar_id?: string;
  title?: string;
  location?: string;
}

/** A project file a card was converted from, plus a frozen remark snapshot. */
export interface TaskFileLink {
  project_id?: string;
  path: string;
  line?: number | null;
  text?: string;
}

/** One column of the todo board. */
export interface TaskColumn {
  id: string;
  name: string;
  position: number;
  /** **The** completion column: dropping a card here completes it. At most one
   *  column carries it; zero is legal and turns the coupling off. */
  done: boolean;
  /** An **archive**: a resting place that outranks the completion coupling, so a
   *  finished card filed here stays instead of snapping back to Done. Nothing
   *  auto-moves a card here, and an unplaced card is never filed here. */
  archived?: boolean;
  /** **The** overdue column: a card whose deadline has passed is *shown* here,
   *  whatever column it is filed in. Display only — see `columnOf`. */
  overdue?: boolean;
  /** **The** today column: a card due today is shown here. `overdue`'s twin. */
  due_today?: boolean;
  /** **The** intake column: where an unplaced card lands and every conversion
   *  files one. Flagged rather than inferred from position, because the board
   *  leads with the date columns and puts the backlog behind Doing. */
  intake?: boolean;
  color?: string;
  /** Advisory WIP cap; `0` = none. Nothing ever refuses a move because of it. */
  limit?: number;
}

/** A to-do (VTODO) — and a card on the todo board. */
export interface CalendarTask {
  id: string;
  calendar_id: string;
  title: string;
  notes?: string;
  due?: string | null;
  start?: string | null;
  /** iCalendar priority: `0` = unset, `1` = highest … `9` = lowest. */
  priority: number;
  /** 0-100; `100` implies done. */
  percent: number;
  completed?: string | null;
  category?: string;
  alarms?: Alarm[];
  /** Board column id. Absent means "never placed" — the backend deliberately
   *  does not backfill one on read, so a card acquires it on its first move. */
  column?: string;
  /** Fractional rank within `column`, ascending. Absent = unranked (sorts last). */
  rank?: number | null;
  tags?: string[];
  subtasks?: Subtask[];
  mail?: TaskMailLink | null;
  /** The appointment this card was converted from. A card carries at most one of
   *  `mail`/`event` — both conversions build the same card, they differ only in
   *  which object they record. */
  event?: TaskEventLink | null;
  /** The file remark this card was converted from. */
  file?: TaskFileLink | null;
  /** `ProjectEntry.id`, or absent. Never validated against `projects.json` — an
   *  unresolvable id still filters and renders as an unknown-project chip. */
  project_id?: string;
  /** Local wall-clock stamp minted at creation (`"YYYY-MM-DDTHH:MM"`). */
  created?: string;
  /** The CalDAV resource this card was synced from, and its ETag. Everything
   *  above from `column` down is Tabtivity's own and is **never** overwritten by a
   *  sync — that is the whole point of matching on the href. */
  caldav_href?: string;
  caldav_etag?: string;
  /** See `CalendarEvent.caldav_dirty`. */
  caldav_dirty?: boolean;
  /** See `CalendarEvent.caldav_server_deleted`. */
  caldav_server_deleted?: string;
  rev?: number;
  /** The iCalendar `UID` this card arrived with. See `CalendarEvent.uid`: a
   *  push writes the object back under the identity it came with, never a fresh
   *  one, or the server keeps the old VTODO and files ours beside it. */
  uid?: string;
}

/** One card's target position after a drag, for `todo_move_tasks`. The backend
 *  takes an **index**, not a rank, so the rank algebra lives in one place and a
 *  replayed placement is a no-op. */
export interface TaskPlacement {
  id: string;
  column: string;
  index: number;
  /** Stamp to use if this move completes the card (the frontend owns the clock —
   *  the backend has no local-time source). */
  completed_stamp?: string | null;
}

/** The whole of `calendar.json`. */
export interface CalendarData {
  version: number;
  calendars: Calendar[];
  events: CalendarEvent[];
  tasks: CalendarTask[];
  /** The todo board's columns. **Absent until the board's first write** — a read
   *  never creates one, so a calendar-only user's file never grows board state.
   *  Until then the board renders `DEFAULT_COLUMNS` from `lib/todoBoard`. */
  task_columns?: TaskColumn[];
}

/**
 * One materialized instance of an event on the timeline. A non-recurring event
 * yields exactly one; a recurring one yields many, all sharing `eventId`.
 * `occurrenceStart` is the start the *rule* generated — the stable key used for
 * exdates and overrides, which survives the occurrence being moved.
 */
export interface Occurrence {
  eventId: string;
  occurrenceStart: string;
  start: string;
  end: string;
  allDay: boolean;
  title: string;
  location: string;
  notes: string;
  /** The master's join URL, carried onto every occurrence so a list of
   *  occurrences can offer Join without going back to the event. */
  conference: string;
  category: string;
  status: EventStatus | "";
  calendarId: string;
  /** True when it came from a recurring master (so the UI can offer this/all). */
  recurring: boolean;
  alarms: Alarm[];
}
