import { useEffect, useRef, useState, type RefObject } from "react";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { rollHint } from "../../../src/lib/hintChance";
import { isUntested } from "../../../src/lib/untested";
import { CloseIcon } from "../glyphs";
import { readFlag, readHintReads, readHintShown, readTipShownAt, writeFlag, writeHintReads, writeHintShown, writeTipShownAt, type MobileFlag } from "../prefs";

/** Every phone tip: one short thing each. A tip split from a longer one keeps
 * that one's old per-tip flag, so a "never again" on it still holds; a tip
 * newer than that checkbox has none. */
const HINTS = {
  agentHold: { flag: "hintAgentHold", text: "mobile.project.fabHoldHint" },
  agentDefault: { flag: "hintAgentDefault", text: "mobile.hints.agentDefault" },
  projectFiles: { flag: "hintProjectFiles", text: "mobile.hints.projectFiles" },
  composerAttach: { flag: "hintChatTools", text: "mobile.hints.composerAttach" },
  composerKeys: { flag: "hintChatTools", text: "mobile.hints.composerKeys" },
  composerPlanGoal: { flag: "hintChatTools", text: "mobile.hints.composerPlanGoal" },
  composerClear: { flag: "hintChatTools", text: "mobile.hints.composerClear" },
  composerCommit: { flag: "hintChatTools", text: "mobile.hints.composerCommit" },
  composerMic: { flag: "hintChatTools", text: "mobile.hints.composerMic" },
  tabCard: { flag: "hintTabCard", text: "mobile.hints.tabCard" },
  sendHold: { flag: "hintSendHold", text: "mobile.hints.sendHold" },
  chatMenu: { flag: "hintChatMenu", text: "mobile.hints.chatMenu" },
  sentFiles: { flag: "hintSentFiles", text: "mobile.hints.sentFiles" },
  chatSwipe: { flag: "hintChatSwipe", text: "mobile.hints.chatSwipe" },
  markup: { flag: "hintMarkup", text: "mobile.hints.markup" },
  statusLamp: { flag: "hintStatusLine", text: "mobile.hints.statusLamp" },
  statusModel: { flag: "hintStatusLine", text: "mobile.hints.statusModel" },
  statusMode: { flag: "hintStatusLine", text: "mobile.hints.statusMode" },
  statusWorktree: { flag: "hintStatusLine", text: "mobile.hints.statusWorktree" },
  todoDone: { flag: "hintTodoCards", text: "mobile.hints.todoDone" },
  todoEdit: { flag: "hintTodoCards", text: "mobile.hints.todoEdit" },
  todoMove: { flag: "hintTodoCards", text: "mobile.hints.todoMove" },
  todoFilter: { flag: "hintTodoBoard", text: "mobile.hints.todoFilter" },
  todoColumns: { flag: "hintTodoBoard", text: "mobile.hints.todoColumns" },
  todoAdd: { flag: "hintTodoBoard", text: "mobile.hints.todoAdd" },
  mailBack: { flag: "hintMailMove", text: "mobile.hints.mailBack" },
  mailPickers: { flag: "hintMailMove", text: "mobile.hints.mailPickers" },
  mailWrite: { flag: "hintMailWrite", text: "mobile.hints.mailWrite" },
  calendarViews: { flag: "hintCalendarViews", text: "mobile.hints.calendarViews" },
  calendarDays: { flag: "hintCalendarViews", text: "mobile.hints.calendarDays" },
  calendarEvents: { flag: "hintCalendarManage", text: "mobile.hints.calendarEvents" },
  calendarCalendars: { flag: "hintCalendarManage", text: "mobile.hints.calendarCalendars" },
  calendarReminders: { flag: "hintCalendarManage", text: "mobile.hints.calendarReminders" },
  fileHold: { text: "mobile.hints.fileHold" },
  codeCopy: { text: "mobile.hints.codeCopy" },
  resumeChat: { text: "mobile.hints.resumeChat" },
  handsFree: { text: "mobile.hints.handsFree" },
  voiceNavigate: { text: "mobile.hints.voiceNavigate" },
  pdfBlackOut: { text: "mobile.hints.pdfBlackOut" },
  homeGlance: { text: "mobile.hints.homeGlance" },
  homeTabCount: { text: "mobile.hints.homeTabCount" },
  homeLayout: { text: "mobile.hints.homeLayout" },
  desktopSwitch: { text: "mobile.hints.desktopSwitch" },
  lanternBloom: { text: "mobile.hints.lanternBloom" },
} as const satisfies Record<string, Tip>;

type Tip = { flag?: MobileFlag; text: TranslationKey };

export type HintKey = keyof typeof HINTS;

/** Select controls locally so a background screen cannot receive the pointer. */
const TARGETS: Partial<Record<HintKey, string>> = {
  agentHold: ".fab, .ln-project-new", agentDefault: ".new-tab-default", projectFiles: '[data-phone-hint="menu"]',
  composerAttach: ".composer-add", composerKeys: ".composer-keys",
  composerPlanGoal: ".composer-segment", composerClear: ".composer-tool",
  composerCommit: ".composer-commit", composerMic: ".composer-dictate",
  tabCard: ".tab-card-more", sentFiles: ".terminal-gallery", markup: ".terminal-gallery",
  mailBack: ".screen-head-back", mailPickers: ".mail-account-switch", mailWrite: ".mail-mobile-reply textarea",
  sendHold: ".send-icon", chatMenu: ".view-pill", chatSwipe: ".readable-output",
  statusLamp: ".fact-action:has(.fact-lamp)",
  statusModel: '[data-phone-hint="model"]', statusMode: '[data-phone-hint="mode"]',
  statusWorktree: ".fact-worktree, .fact-branch",
  todoDone: ".todo-check", todoEdit: ".todo-card-body",
  todoMove: ".todo-card-more", todoFilter: ".todo-filter-button",
  todoColumns: ".todo-column-fold", todoAdd: ".todo-fab",
  calendarViews: ".mobile-calendar-views", calendarDays: ".mobile-calendar-day",
  calendarEvents: ".mobile-calendar-event",
  calendarCalendars: ".mobile-calendar-more",
  calendarReminders: ".mobile-calendar-more",
  fileHold: ".outbox-post-file, .outbox-post-picture", codeCopy: ".code-copy",
  resumeChat: ".prompt-composer textarea", handsFree: ".view-pill",
  voiceNavigate: ".composer-dictate", pdfBlackOut: ".terminal-gallery",
  homeGlance: ".home-glance", homeTabCount: ".home-project-card .count",
  homeLayout: ".home-layout-button", desktopSwitch: '[data-phone-hint="desktops"]',
  lanternBloom: ".ln-mooring-lamp",
};

/** The tips of the 2026-12-09 sweep, tagged until tried on a phone. */
const NEW_TIPS: ReadonlySet<HintKey> = new Set(["fileHold", "codeCopy", "resumeChat", "handsFree", "voiceNavigate", "pdfBlackOut", "homeGlance", "homeTabCount", "homeLayout", "desktopSwitch", "lanternBloom"]);

/** Tips about a gesture on their target, not a tap: a tap there keeps them. */
const TAP_KEEPS_TIP: ReadonlySet<HintKey> = new Set(["chatSwipe"]);

type Pointer = { fromX: number; fromY: number; toX: number; toY: number };
const POINTER_KEYS = ["fromX", "fromY", "toX", "toY"] as const;

/** The attribute that draws the pulsing ring on the control itself (style.css). */
const RING = "data-phone-hint-ring";

/** Of the visible matches on screen, the one nearest the card: the control
 * right below a tip, not whichever comes first in the page. */
function nearestTarget(root: Element, selector: string, card: DOMRect): HTMLElement | undefined {
  let best: HTMLElement | undefined;
  let bestGap = Infinity;
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= innerHeight || el.checkVisibility?.() === false) continue;
    const gap = r.top >= card.bottom ? r.top - card.bottom : card.top - r.bottom;
    if (gap >= 0 && gap < bestGap) { best = el; bestGap = gap; }
  }
  return best;
}

/** The ring is an outline on the control, the connector lives in the card's own
 * box: both move with what they mark, so scrolling the screen needs no redraw
 * and neither paints over the sticky header or the bottom bar. Layout changes
 * are tracked without a painting loop. Decorations never intercept taps. */
function HintPointer({ card, hint }: { card: RefObject<HTMLElement | null>; hint: HintKey }) {
  const [pointer, setPointer] = useState<Pointer | null>(null);
  useEffect(() => {
    const root = card.current?.closest(".screen, .sheet") ?? card.current?.parentElement;
    const selector = TARGETS[hint];
    if (!root || !selector) return;
    let ringed: HTMLElement | undefined;
    const ring = (el: HTMLElement | undefined) => {
      if (el === ringed) return;
      ringed?.removeAttribute(RING);
      el?.setAttribute(RING, "");
      ringed = el;
    };
    const update = () => {
      const box = card.current;
      const a = box?.getBoundingClientRect();
      const target = box && a && !document.hidden && a.bottom > 0 && a.top < innerHeight
        && !root.querySelector('[role="dialog"], .focus-menu-backdrop, .sheet-backdrop')
        ? nearestTarget(root, selector, a) : undefined;
      const b = target?.getBoundingClientRect();
      ring(target);
      if (!box || !a || !b) { setPointer(null); return; }
      const below = b.top >= a.bottom;
      // Card-relative: the svg is placed at the card's padding box.
      const ox = a.left + box.clientLeft;
      const oy = a.top + box.clientTop;
      const x = Math.max(a.left + 12, Math.min(b.left + b.width / 2, a.right - 12));
      const next: Pointer = { fromX: x - ox, fromY: (below ? a.bottom : a.top) - oy,
        toX: b.left + b.width / 2 - ox, toY: (below ? b.top - 3 : b.bottom + 3) - oy };
      // Most of what wakes this moved nothing: keep the pointer, skip the render.
      setPointer((current) => current && POINTER_KEYS.every((key) => current[key] === next[key]) ? current : next);
    };
    update();
    // A streamed token, a scroll: each fires many times a frame, and one
    // measure per frame is all a pointer can show. A scroll that carries the
    // card and its control together changes nothing here.
    let frame = 0;
    const changed = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; update(); });
    };
    const observer = new MutationObserver(changed);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden", "style"] });
    const resize = new ResizeObserver(changed);
    resize.observe(root);
    if (card.current) resize.observe(card.current);
    window.addEventListener("scroll", changed, true);
    window.addEventListener("resize", changed);
    window.visualViewport?.addEventListener("resize", changed);
    document.addEventListener("visibilitychange", changed);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      ring(undefined);
      observer.disconnect(); resize.disconnect();
      window.removeEventListener("scroll", changed, true);
      window.removeEventListener("resize", changed);
      window.visualViewport?.removeEventListener("resize", changed);
      document.removeEventListener("visibilitychange", changed);
    };
  }, [card, hint]);
  if (!pointer) return null;
  return <svg className="phone-hint-pointer" aria-hidden="true">
    <path d={`M ${pointer.fromX} ${pointer.fromY} L ${pointer.toX} ${pointer.toY}`} />
    <circle cx={pointer.toX} cy={pointer.toY} r="3" />
  </svg>;
}

/** Each tip's draw for this load of the app (`rollHint` against its reads), so
 * a tip that lost it stays away until the next launch instead of being redrawn
 * by every screen it sits on. A tip read this launch is stored as lost. */
const draws = new Map<HintKey, boolean>();

/** Repeat tips wait half an hour. Unseen tips remain discoverable when a
 * different screen has already used the cooldown. */
const TIP_GAP_MS = 30 * 60_000;

/** The latest open tip may return to its screen during the repeat cooldown. */
let holder: HintKey | undefined;

/** Whether `hint` may show: tips are on, its old per-tip flag is not set, the
 * tip is unseen, the half hour is over, or it holds the slot; and it won
 * this launch's draw. A stored time ahead of the clock counts as over. */
function tipShows(hint: HintKey): boolean {
  const { flag }: Tip = HINTS[hint];
  if (readFlag("hintsOff") || (flag && readFlag(flag))) return false;
  const since = Date.now() - readTipShownAt();
  if (readHintShown()[hint] !== undefined && hint !== holder && since >= 0 && since < TIP_GAP_MS) return false;
  let drawn = draws.get(hint);
  if (drawn === undefined) {
    drawn = rollHint(readHintReads()[hint] ?? 0);
    draws.set(hint, drawn);
  }
  return drawn;
}

/** `hint` comes up: it takes the half hour, unless it already holds it, and
 * goes to the back of its spot's turns (`HintQueue`). */
function claimTip(hint: HintKey): void {
  if (hint === holder) return;
  holder = hint;
  const now = Date.now();
  writeTipShownAt(now);
  writeHintShown({ ...readHintShown(), [hint]: now });
}

/** The tip is closed (×, Skip, Read or Turn off tips): it stops holding the half
 * hour, so it does not come back before the next one either. */
function releaseTip(hint: HintKey): void {
  if (hint === holder) holder = undefined;
}

/** The Read button: one more read halves the tip's chance of coming back. */
function readTip(hint: HintKey): void {
  const reads = readHintReads();
  writeHintReads({ ...reads, [hint]: (reads[hint] ?? 0) + 1 });
  draws.set(hint, false);
}

/** Called on Reset tips: what keeps a tip of its own (the steering bar's
 * keyboard tip) makes it due again. */
const tipsResetListeners = new Set<() => void>();
export function onTipsReset(listener: () => void): () => void {
  tipsResetListeners.add(listener);
  return () => tipsResetListeners.delete(listener);
}

/** This device → Tips → Reset tips: every tip back at full chance, the old
 * per-tip "never again" flags and Turn off tips included. */
export function resetTips(): void {
  writeFlag("hintsOff", false);
  writeHintReads(undefined);
  writeHintShown(undefined);
  writeTipShownAt(undefined);
  for (const { flag } of Object.values<Tip>(HINTS)) if (flag) writeFlag(flag, false);
  writeFlag("hintSteering", false);
  draws.clear();
  holder = undefined;
  for (const listener of tipsResetListeners) listener();
}

/** × and Skip close for this visit; Read closes too and halves the tip's chance of
 * coming back; Turn off tips silences every tip on this phone until This
 * device → Tips turns them on again, which the card then says in place of the
 * tip. Tapping the control the tip points at closes it like ×. No timer: the
 * reader gets time to read and dismiss the message. Showing
 * a tip starts the repeat cooldown; unseen tips on other screens can still show. */
export function HintMessage({ hint, floating = false, vars, onClose }: { hint: HintKey; floating?: boolean; vars?: Record<string, string>; onClose?: () => void }) {
  const t = useT();
  const card = useRef<HTMLElement>(null);
  const { text } = HINTS[hint];
  const [view, setView] = useState<"tip" | "off" | "hidden">(() => {
    if (!tipShows(hint)) return "hidden";
    claimTip(hint);
    return "tip";
  });
  const close = () => { releaseTip(hint); setView("hidden"); onClose?.(); };
  const closeRef = useRef(close);
  closeRef.current = close;
  // Tapping the control the tip points at closes it like ×: the tip did its job.
  useEffect(() => {
    const selector = TARGETS[hint];
    if (view !== "tip" || !selector || TAP_KEEPS_TIP.has(hint)) return;
    const root = card.current?.closest(".screen, .sheet") ?? card.current?.parentElement;
    if (!root) return;
    const onClick = (e: MouseEvent) => {
      const el = e.target instanceof Element ? e.target.closest(selector) : null;
      if (el && root.contains(el)) closeRef.current();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [hint, view]);
  if (view === "hidden") return null;
  return <aside ref={card} className={`hint-message${floating ? " hint-message-floating" : ""}`} aria-label={t("mobile.hints.title")}>
    {view === "tip" && <HintPointer card={card} hint={hint} />}
    <div className="hint-message-head">
      <strong>{t("mobile.hints.title")}{(isUntested("mobile.hints") || isUntested("mobile.hints.pace") || isUntested("mobile.hints.pointer") || isUntested("mobile.hints.read") || isUntested("mobile.design.tips") || (NEW_TIPS.has(hint) && isUntested("mobile.hints.sweep1209"))) && <span className="untested">{t("mobile.newTab.untested")}</span>}</strong>
      <button onClick={close} aria-label={t("mobile.hints.close")}><CloseIcon size="1em" /></button>
    </div>
    {view === "off"
      ? <p role={floating ? "status" : undefined}>{t("mobile.hints.offNote")}</p>
      : <>
        <p role={floating ? "status" : undefined}>{t(text, vars)}</p>
        <div className="hint-message-actions">
          <button className="hint-message-off" onClick={() => { writeFlag("hintsOff", true); setView("off"); }}>{t("mobile.hints.turnOff")}</button>
          <button className="hint-message-skip" onClick={close}>{t("mobile.hints.skip")}</button>
          <button className="hint-message-read" onClick={() => { readTip(hint); close(); }}>{t("mobile.hints.read")}</button>
        </div>
      </>}
  </aside>;
}

/**
 * Several tips sharing one spot, one card at a time: of those that may show on
 * this phone, the one that came up longest ago, never-shown tips first and in
 * `hints` order. A tip that was only closed therefore gives way to the next, and
 * the first in the list is not the only one ever seen. Closing it — ×, Read or
 * Turn off tips — ends the spot for this visit; the next tip never takes its
 * place. Both the order and whether a tip may show are read once per mount, so
 * a tap, or the turn the card itself just took, does not pull it away under the
 * finger.
 */
export function HintQueue({ hints, vars }: { hints: readonly HintKey[]; vars?: Partial<Record<HintKey, Record<string, string>>> }) {
  const [closed, setClosed] = useState(false);
  const [shownAt] = useState(() => readHintShown());
  const shows = useRef(new Map<HintKey, boolean>());
  const mayShow = (hint: HintKey) => {
    let value = shows.current.get(hint);
    if (value === undefined) {
      value = tipShows(hint);
      shows.current.set(hint, value);
    }
    return value;
  };
  const oldestFirst = [...hints].sort((a, b) => (shownAt[a] ?? 0) - (shownAt[b] ?? 0));
  const shown = closed ? undefined : oldestFirst.find(mayShow);
  if (!shown) return null;
  return <HintMessage key={shown} hint={shown} vars={vars?.[shown]} onClose={() => setClosed(true)} />;
}
