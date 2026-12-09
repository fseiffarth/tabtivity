import { useCallback, useEffect, useRef, useState } from "react";
import { CloseIcon } from "../glyphs";
import {
  ApiError,
  createSchedule,
  deleteSchedule,
  getAgentStatus,
  getSchedules,
  getTranscript,
  updateSchedule,
  type ScheduleRule,
  type ScheduledPrompt,
  type ScheduledPromptInput,
  wasApplied,
} from "../api";
import { describeFailure } from "../connection";
import { dateLocale, useI18nStore, useT, type TranslationKey } from "../../../src/lib/i18n";

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;
import { isUntested } from "../../../src/lib/untested";
import { TimeFieldCore } from "../../../src/components/common/TimeFieldCore";
import { phoneUse24h } from "../terminal/chatTimes";
import { useBackLayer } from "../backStack";
import { startVisiblePoll } from "../visiblePoll";
import { delayMinutes } from "../../../shared/scheduleDelay";
import { parseUsageReport, resolveResetAt } from "../../../shared/usageReport";

/** Per-tab scheduled prompts, opened from the project tab overview — the phone's
 * counterpart to the desktop Agents view, and deliberately not from inside the
 * session, so scheduling a prompt never means attaching a terminal. Everything
 * here goes through the opaque tab id; the phone never learns the desktop's
 * project id, tmux name or target id. */
const MOBILE_WEEKDAYS: TranslationKey[] = ["agentSchedule.mon", "agentSchedule.tue", "agentSchedule.wed", "agentSchedule.thu", "agentSchedule.fri", "agentSchedule.sat", "agentSchedule.sun"];

function mobileLocalDateTime(): string {
  const date = new Date(Date.now() + 60 * 60 * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** An instant as the desktop's wall clock (`YYYY-MM-DDTHH:MM`), which is what a
 * one-time rule stores: the phone may sit in another zone than the desktop.
 * Falls back to the phone's own clock when the zone is unknown. */
function desktopMinute(at: Date, timeZone: string): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  if (timeZone) {
    try {
      const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      }).formatToParts(at).map((part) => [part.type, part.value]));
      return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    } catch {
      // An unknown zone name: the phone's clock below.
    }
  }
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** How long after a usage limit resets the "In …" form defaults to. The same 10
 * as `AFTER_RESET_MINUTES` in `src/lib/agents/limitResetDefault.ts`, which the
 * phone bundle cannot import (it pulls in the desktop's terminal registry). */
const AFTER_RESET_MINUTES = 10;

/** A usage limit the tab has hit and the instant it lifts; `resets` is the
 * CLI's own words for it when its panel gave any. */
interface HitLimit { at: Date; resets?: string }

/** The tab's hit usage limit from what reaches the phone without attaching its
 * terminal: a window of the stored session at 100 % (Codex's rollout records
 * them), else the CLI's usage panel through the status route (any CLI with one,
 * and Claude, whose transcript records none). A panel that merely names a future
 * reset is not a hit — the window must be exhausted. When several windows are,
 * the latest reset is when a prompt can go through. */
async function readHitLimit(tabId: string, now: Date): Promise<HitLimit | null> {
  const pick = (found: HitLimit[]): HitLimit | null => found.reduce<HitLimit | null>((best, next) => (!best || next.at > best.at ? next : best), null);
  try {
    const { usage } = await getTranscript(tabId, undefined, 1);
    const stored: HitLimit[] = [];
    for (const window of [usage?.session, usage?.week]) {
      if (window?.resetsAt != null && window.used >= 100 && window.resetsAt * 1000 > now.getTime()) stored.push({ at: new Date(window.resetsAt * 1000) });
    }
    // A record that carries windows answers for itself; only one with none
    // (Claude's) sends us on to the panel.
    if (usage?.session || usage?.week) return pick(stored);
  } catch {
    // Not a stored session (a shell tab, a new chat): the panel below.
  }
  try {
    const { usage } = await getAgentStatus(tabId);
    if (!usage.supported || !usage.raw) return null;
    const readAt = usage.readAt != null ? new Date(usage.readAt) : now;
    const found: HitLimit[] = [];
    for (const meter of parseUsageReport(usage.raw).meters) {
      if (meter.percent < 100 || !meter.resets) continue;
      const at = resolveResetAt(meter.resets, readAt);
      if (at && at.getTime() > now.getTime()) found.push({ at, resets: meter.resets });
    }
    return pick(found);
  } catch {
    return null;
  }
}

/** An instant in the phone's own locale and zone, as the facts row's reset readout words it. */
function whenLabel(at: Date): string {
  return new Intl.DateTimeFormat(dateLocale(useI18nStore.getState().lang), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);
}

/** The "In …" form's prefill for a hit limit: the reset plus `AFTER_RESET_MINUTES`,
 * rounded up to the minute (a one-time rule stores minutes), as the boxes' delay
 * from `now`; `null` once that has passed. */
function afterResetDefault(limit: HitLimit, now: Date): { at: Date; hours: string; minutes: string } | null {
  // Up to a whole minute: a one-time rule stores minutes, so a reset with seconds
  // in it must not truncate to a minute before the offset.
  const target = Math.ceil((limit.at.getTime() + AFTER_RESET_MINUTES * 60_000) / 60_000) * 60_000;
  const delay = Math.ceil((target - now.getTime()) / 60_000);
  if (delay <= 0) return null;
  return { at: new Date(target), hours: String(Math.floor(delay / 60)), minutes: String(delay % 60) };
}

/** The form's kinds: the stored rule types plus "in", a one-time rule whose
 * instant is taken from the clock at Save and stored as `once`. */
type FormKind = ScheduleRule["type"] | "in";

function scheduleRuleLabel(rule: ScheduleRule, t: Translate): string {
  if (rule.type === "once") return rule.at.replace("T", " ");
  if (rule.type === "daily") return `${t("agentSchedule.daily")} · ${rule.time}`;
  return `${rule.weekdays.map((day) => t(MOBILE_WEEKDAYS[day - 1])).join(", ")} · ${rule.time}`;
}

export function ScheduleSheet({ tabId, label, onClose, initialMessage }: { tabId: string; label?: string; onClose: () => void; initialMessage?: string }) {
  useBackLayer(onClose);
  const t = useT();
  const lang = useI18nStore((state) => state.lang);
  const [schedules, setSchedules] = useState<ScheduledPrompt[]>([]);
  const [timeZone, setTimeZone] = useState("");
  const [nextRuns, setNextRuns] = useState<Record<string, string>>({});
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState(initialMessage ?? "");
  const [kind, setKind] = useState<FormKind>("in");
  const [time, setTime] = useState("09:00");
  const [once, setOnce] = useState(mobileLocalDateTime);
  const [inHours, setInHours] = useState("1");
  const [inMinutes, setInMinutes] = useState("0");
  const [weekdays, setWeekdays] = useState([1, 2, 3, 4, 5]);
  // The tab's hit usage limit, once known, and the instant the "In …" form is
  // anchored to (the reset plus ten minutes) until a box is edited.
  const [anchor, setAnchor] = useState<{ at: Date; resets: string } | null>(null);
  const limitRef = useRef<HitLimit | null>(null);
  const editedRef = useRef(false);
  const editingRef = useRef<string | null>(null);

  /** Prefill "In …" with the hit limit's reset plus ten minutes, or the ordinary
   * hour when no limit is hit (or its time has gone by). */
  const seedIn = useCallback(() => {
    const limit = limitRef.current;
    const preset = limit ? afterResetDefault(limit, new Date()) : null;
    if (limit && preset) {
      const words = limit.resets ?? whenLabel(limit.at);
      setAnchor({ at: preset.at, resets: words });
      setInHours(preset.hours);
      setInMinutes(preset.minutes);
    } else {
      setAnchor(null);
      setInHours("1");
      setInMinutes("0");
    }
  }, []);
  const editBox = (set: (value: string) => void) => (value: string) => {
    editedRef.current = true;
    setAnchor(null);
    set(value);
  };

  const apply = useCallback((value: { schedules: ScheduledPrompt[]; time_zone: string; next_runs: Record<string, string>; desktop_available?: boolean }) => {
    setSchedules(value.schedules);
    setTimeZone(value.time_zone);
    setNextRuns(value.next_runs);
    // Listed off the host's files with no window open: the Mobile host
    // writes them itself (headless owner plan, H3); the note says so.
    setOffline(value.desktop_available === false);
    setError("");
  }, []);
  const fail = useCallback((cause: unknown) => {
    // Made on the desktop, only the refreshed list did not come back: say so,
    // rather than "could not be loaded" under a form that invites a resend.
    if (wasApplied(cause)) {
      setError(describeFailure(cause));
      return;
    }
    const unavailable = cause instanceof ApiError && (cause.status === 503 || cause.code === "desktop_unavailable");
    setOffline(unavailable);
    setError(t(unavailable ? "mobile.schedule.openDesktop" : "mobile.schedule.loadFailed"));
  }, [t]);
  // Held only when the host itself could not answer (a 503): with the window
  // closed the host writes the rules itself (headless owner plan, H3).
  const held = offline && !!error;
  const refresh = useCallback(
    () => getSchedules(tabId).then(apply, fail).finally(() => setLoading(false)),
    [apply, fail, tabId],
  );
  useEffect(() => {
    // Gated like the project screen's poll: a sheet left open when the screen
    // went off kept a desktop round trip going every 5s all night.
    return startVisiblePoll(() => refresh(), 5_000).stop;
  }, [refresh]);
  useEffect(() => {
    let live = true;
    void readHitLimit(tabId, new Date()).then((limit) => {
      if (!live || !limit) return;
      limitRef.current = limit;
      // A form the user has started on keeps what they typed.
      if (!editedRef.current && editingRef.current === null) seedIn();
    });
    return () => { live = false; };
  }, [tabId, seedIn]);

  const reset = () => {
    editedRef.current = false;
    editingRef.current = null;
    setEditing(null);
    setMessage("");
    setKind("in");
    setTime("09:00");
    setOnce(mobileLocalDateTime());
    seedIn();
    setWeekdays([1, 2, 3, 4, 5]);
  };
  const edit = (schedule: ScheduledPrompt) => {
    editingRef.current = schedule.id;
    // A saved rule keeps its own time; picking "In …" while editing must not save the old reset.
    setAnchor(null);
    setEditing(schedule.id);
    setMessage(schedule.message);
    setKind(schedule.rule.type);
    if (schedule.rule.type === "once") setOnce(schedule.rule.at);
    else setTime(schedule.rule.time);
    if (schedule.rule.type === "weekdays") setWeekdays(schedule.rule.weekdays);
  };
  const input = (): ScheduledPromptInput => ({
    enabled: schedules.find((schedule) => schedule.id === editing)?.enabled ?? true,
    message,
    rule: kind === "in"
      // Anchored to the reset until a box is edited; a reset that has gone by
      // while the sheet sat open counts from the boxes like any other.
      ? { type: "once", at: desktopMinute(anchor && anchor.at.getTime() > Date.now() ? anchor.at : new Date(Date.now() + (delayMinutes(inHours, inMinutes) ?? 0) * 60_000), timeZone) }
      : kind === "once"
      ? { type: "once", at: once }
      : kind === "daily"
        ? { type: "daily", time }
        : { type: "weekdays", weekdays: [...weekdays].sort(), time },
  });
  const save = async () => {
    if (!message.trim() || (kind === "weekdays" && weekdays.length === 0)) {
      setError(t("mobile.schedule.enterPrompt"));
      return;
    }
    if (kind === "in" && delayMinutes(inHours, inMinutes) === null) {
      setError(t("agentSchedule.invalidRule"));
      return;
    }
    setBusy(true);
    try {
      apply(editing
        ? await updateSchedule(tabId, editing, input())
        : await createSchedule(tabId, input()));
      reset();
    } catch (cause) {
      if (wasApplied(cause)) reset();
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  return <div className="sheet-backdrop" role="presentation" onClick={onClose}>
    <section className="option-sheet schedule-sheet" role="dialog" aria-modal="true" aria-label={label ? t("mobile.schedule.forTab", { tab: label }) : t("agentPrompts.scheduledHeading")} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header><button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button><h2>{t("agentPrompts.scheduledHeading")} {isUntested("mobile.sheet.schedules") && <small>{t("mobile.newTab.untested")}</small>}</h2><span className="sheet-close" aria-hidden="true" /></header>
      {label && <p className="sheet-note">{t("mobile.schedule.tab", { tab: label })}</p>}
      {timeZone && <p className="sheet-note">{t("mobile.schedule.timeZone", { zone: timeZone })}</p>}
      <p className="sheet-note">{t("mobile.schedule.note")}</p>
      {error && <p className="sheet-note error" role="alert">{error}</p>}
      {offline && !error && <p className="sheet-note" role="status">{t("mobile.headless.owner")} {isUntested("mobile.headless.schedules") && <span className="untested">{t("mobile.newTab.untested")}</span>}</p>}
      {loading ? <p className="sheet-note">{t("mobile.schedule.loading")}</p> : schedules.length === 0 ? <p className="sheet-note">{t("mobile.schedule.empty")}</p> : <div className="mobile-schedule-list">{schedules.map((schedule) => <article key={schedule.id}>
        <strong>{scheduleRuleLabel(schedule.rule, t)}</strong><p>{schedule.message}</p>
        {nextRuns[schedule.id] && <small>{t("mobile.schedule.next", { when: nextRuns[schedule.id].replace("T", " "), zone: timeZone })}</small>}
        {schedule.last && <small>{t("mobile.schedule.last", { result: t(`agentSchedule.result.${schedule.last.result}`), when: new Date(schedule.last.at).toLocaleString(lang) })}</small>}
        <div><label><input type="checkbox" checked={schedule.enabled} disabled={busy || held} onChange={() => {
          setBusy(true);
          void updateSchedule(tabId, schedule.id, { enabled: !schedule.enabled, message: schedule.message, rule: schedule.rule }).then(apply, fail).finally(() => setBusy(false));
        }} /> {t("agentSchedule.enabled")}</label><button disabled={busy || held} onClick={() => edit(schedule)}>{t("common.edit")}</button><button className="danger" disabled={busy || held} onClick={() => { setBusy(true); void deleteSchedule(tabId, schedule.id).then(apply, fail).finally(() => setBusy(false)); }}>{t("common.delete")}</button></div>
      </article>)}</div>}
      <div className="mobile-schedule-form" aria-disabled={held}>
        <h3>{t(editing ? "agentSchedule.edit" : "agentSchedule.add")}</h3>
        <label>{t("agentSchedule.message")}<textarea rows={4} value={message} disabled={held} onChange={(event) => setMessage(event.target.value)} /></label>
        <label>{t("agentSchedule.recurrence")}<select value={kind} disabled={held} onChange={(event) => setKind(event.target.value as FormKind)}><option value="in">{t("agentSchedule.in")}</option><option value="once">{t("agentSchedule.once")}</option><option value="daily">{t("agentSchedule.daily")}</option><option value="weekdays">{t("agentSchedule.weekdays")}</option></select></label>
        {kind === "in" ? <div className="mobile-schedule-in">
          <span>{t("agentSchedule.inDelay")} {isUntested("mobile.sheet.scheduleIn") && <span className="untested">{t("mobile.newTab.untested")}</span>}</span>
          <div><input type="number" inputMode="numeric" min={0} step={1} value={inHours} disabled={held} aria-label={t("agentSchedule.inHours")} onChange={(event) => editBox(setInHours)(event.target.value)} /><span>{t("agentSchedule.inHoursUnit")}</span><input type="number" inputMode="numeric" min={0} step={1} value={inMinutes} disabled={held} aria-label={t("agentSchedule.inMinutes")} onChange={(event) => editBox(setInMinutes)(event.target.value)} /><span>{t("agentSchedule.inMinutesUnit")}</span></div>
          {anchor && anchor.at.getTime() > Date.now() && <small role="status">{t("agentSchedule.inAfterReset", { value: whenLabel(anchor.at), minutes: AFTER_RESET_MINUTES, resets: anchor.resets })} {isUntested("agentSchedule.inAfterReset") && <span className="untested">{t("mobile.newTab.untested")}</span>}</small>}
        </div> : kind === "once" ? <label>{t("mobile.schedule.desktopDateTime")}<div className="todo-due-fields"><input type="date" value={once.slice(0, 10)} disabled={held} aria-label={t("dateTime.date")} onChange={(event) => { if (event.target.value) setOnce(`${event.target.value}T${once.slice(11, 16)}`); }} /><TimeFieldCore value={once.slice(11, 16)} use24h={phoneUse24h()} required disabled={held} aria-label={t("dateTime.time")} onChange={(next) => setOnce(`${once.slice(0, 10)}T${next}`)} /></div></label> : <label>{t("mobile.schedule.desktopTime")}<TimeFieldCore value={time} use24h={phoneUse24h()} required disabled={held} aria-label={t("mobile.schedule.desktopTime")} onChange={setTime} /></label>}
        {kind === "weekdays" && <div className="mobile-schedule-weekdays">{MOBILE_WEEKDAYS.map((name, index) => <label key={name}><input type="checkbox" disabled={held} checked={weekdays.includes(index + 1)} onChange={() => setWeekdays((current) => current.includes(index + 1) ? current.filter((day) => day !== index + 1) : [...current, index + 1])} />{t(name)}</label>)}</div>}
        <div className="mobile-schedule-actions">{editing && <button disabled={busy} onClick={reset}>{t("common.cancel")}</button>}<button className="primary" disabled={busy || held} onClick={() => void save()}>{t(busy ? "common.saving" : "common.save")}</button></div>
      </div>
    </section>
  </div>;
}
