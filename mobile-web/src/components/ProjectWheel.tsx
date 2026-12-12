import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type Ref } from "react";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { BackNest, useBackLayer } from "../backStack";
import { CloseIcon, SearchIcon } from "../glyphs";
import { resolvePlace, type RestoredPlace } from "../lastPlace";
import { useModalFocus } from "../modalFocus";
import { phoneLanternCalm } from "../uiStyle";
import { readRecentProjects, type RecentProject } from "../wheel/recentProjects";
import { installTurnGesture } from "../wheel/turnGesture";
import { cachedWheelData, type WheelData } from "../wheel/wheelCache";
import { loadWheelData, wheelInitials, wheelOrder, wheelState, type WheelState } from "../wheel/wheelRows";

const STATE_WORD: Record<WheelState, TranslationKey> = {
  question: "mobile.agentStatus.question",
  interrupted: "mobile.agentStatus.interrupted",
  working: "mobile.agentStatus.working",
  done: "mobile.agentStatus.done",
  idle: "mobile.wheel.idle",
};
/** A list this old is read again when a screen comes up, ahead of the turn. */
const FRESH_MS = 30_000;
/** A thumb moved this far is sliding round the ring, not tapping a project. */
const SLIDE_PX = 10;
/** A click this soon after a slide or a turn is the fingers leaving. */
const LEAVING_MS = 400;

const buzz = (ms: number) => {
  try { navigator.vibrate?.(ms); } catch { /* not on this phone */ }
};

export interface ProjectWheelHandle { open: () => void }

interface Opened { at: "top" | "bottom"; current: string; recent: RecentProject[] }

/**
 * The project wheel: from a tab or a project's screen, the way straight into
 * another project. Two fingers turned on the screen open it
 * (`wheel/turnGesture.ts`), or a tap on the project's name in the chat and the
 * ring button in the project's header (`open`). Turning on chooses, and lifting
 * the fingers leaves it open: a tap on a project or on the middle goes there,
 * Close, Back or a tap beside it goes nowhere.
 *
 * From a tab it lands on the tab last open in the chosen project, else — and
 * always from a project's screen — on that project's screen. Calm motion and
 * the OS's reduced motion draw the same projects as a list.
 */
export function ProjectWheel({ handle, project, inTab, onGo, onAll }: {
  /** Takes `open`, for the buttons in the screens' heads. */
  handle?: Ref<ProjectWheelHandle>;
  /** Where the reader is. */
  project: string;
  /** In one of its tabs, rather than on its screen. */
  inTab: boolean;
  onGo: (place: RestoredPlace) => void;
  /** All projects: Home's search. */
  onAll: () => void;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [chosen, setChosen] = useState(0);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;
  /** The choice as the fingers landed, which their steps count from. */
  const from = useRef(0);
  const leftAt = useRef(0);
  const sliding = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null);
  const where = useRef(project);
  where.current = project;

  const show = useCallback((at: Opened["at"]) => {
    // A composer with the caret would keep the keyboard up over the wheel.
    const field = document.activeElement;
    if (field instanceof HTMLElement && field.matches("input, textarea, [contenteditable='true']")) field.blur();
    from.current = 0;
    setChosen(0);
    setOpened({ at, current: where.current, recent: readRecentProjects() });
    buzz(18);
  }, []);
  const close = useCallback(() => setOpened(null), []);
  // A name tapped at the top opens it low, where the thumb is.
  useImperativeHandle(handle, () => ({ open: () => show("bottom") }), [show]);

  useEffect(() => installTurnGesture({
    isOpen: () => openedRef.current !== null,
    onStart: () => {
      from.current = chosenRef.current;
      sliding.current = null;
    },
    onOpen: (y) => show(y > window.innerHeight / 2 ? "top" : "bottom"),
    onSteps: (steps) => { setChosen(from.current + steps); buzz(8); },
    onEnd: () => { leftAt.current = Date.now(); },
  }), [show]);

  // Ahead of the turn, so the ring has its projects the moment it opens.
  useEffect(() => {
    const data = cachedWheelData();
    if (data && Date.now() - data.at < FRESH_MS) return;
    const controller = new AbortController();
    loadWheelData(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [project]);
  // The screen behind it changed some other way (a notification, the lock).
  useEffect(() => setOpened(null), [project, inTab]);

  if (!opened) return null;
  // Above whatever the screen behind it has registered for Back.
  return <BackNest><BackNest><Wheel
    opened={opened}
    inTab={inTab}
    chosen={chosen}
    choose={(index) => { if (index !== chosen) buzz(8); setChosen(index); }}
    leftAt={leftAt}
    sliding={sliding}
    onGo={(place) => { setOpened(null); buzz(14); onGo(place); }}
    onAll={() => { setOpened(null); onAll(); }}
    onClose={close}
  /></BackNest></BackNest>;
}

function Wheel({ opened, inTab, chosen, choose, leftAt, sliding, onGo, onAll, onClose }: {
  opened: Opened;
  inTab: boolean;
  /** Counted from the top, clockwise, past the ends: the ring has none. */
  chosen: number;
  choose: (index: number) => void;
  leftAt: { current: number };
  sliding: { current: { id: number; x: number; y: number; moved: boolean } | null };
  onGo: (place: RestoredPlace) => void;
  onAll: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  useBackLayer(onClose);
  useModalFocus(root);
  const [calm] = useState(phoneLanternCalm);
  const [data, setData] = useState<WheelData | null>(cachedWheelData);
  const [failed, setFailed] = useState(false);
  /** The project being opened, while its tab is looked up. */
  const [going, setGoing] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    const controller = new AbortController();
    loadWheelData(controller.signal).then(setData, () => { if (!controller.signal.aborted) setFailed(true); });
    return () => { gone.current = true; controller.abort(); };
  }, []);
  /** The places hold still while it is open, under fingers that are choosing:
   * set by the first list there is, and a newer one only changes their states. */
  const loaded = data !== null;
  const ids = useMemo(
    () => (data ? wheelOrder(data, opened.current, opened.recent) : [opened.current]),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- frozen at the first list
    [loaded, opened],
  );
  const at = ((chosen % ids.length) + ids.length) % ids.length;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A key keyboard steering swallowed is not this one's to act on.
      if (event.defaultPrevented || event.key !== "Escape") return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const places = ids.map((id) => {
    const row = data?.rows.find((entry) => entry.id === id);
    const tabs = data?.tabs ?? [];
    const last = opened.recent.find((entry) => entry.id === id)?.tab;
    return {
      id,
      name: row?.kind === "assistant" ? t("assistant.title") : row?.label ?? t("mobile.wheel.here"),
      initials: wheelInitials(row),
      state: wheelState(row, tabs),
      last,
      lastName: tabs.find((tab) => tab.id === last)?.label,
    };
  });
  const pick = places[at];
  const landing = at === 0 ? t("mobile.wheel.here")
    : inTab && pick.last ? pick.lastName ?? t("mobile.wheel.lastTab")
      : t("mobile.wheel.projectScreen");

  const go = (index: number) => {
    if (going !== null) return;
    if (index === 0) { onClose(); return; }
    choose(index);
    const { id, last } = places[index];
    const place = { section: "projects", projectId: id } as const;
    if (!inTab || !last) { onGo(place); return; }
    setGoing(id);
    // The host says whether that tab is still there; if not, its project.
    void resolvePlace({ ...place, tabId: last }).then((found) => { if (!gone.current) onGo(found); });
  };
  /** The tail of a slide or a turn, which must not count as a tap. */
  const leaving = () => Date.now() - leftAt.current < LEAVING_MS;

  /** The place nearest the finger; none over the ring's middle. */
  const placeAt = (event: PointerEvent): number | null => {
    const box = ring.current?.getBoundingClientRect();
    if (!box || box.height === 0) return null;
    if (calm) return Math.max(0, Math.min(ids.length - 1, Math.floor(((event.clientY - box.top) / box.height) * ids.length)));
    const dx = event.clientX - box.left - box.width / 2;
    const dy = event.clientY - box.top - box.height / 2;
    if (Math.hypot(dx, dy) < box.width * 0.26) return null;
    const turn = (Math.atan2(dx, -dy) / (2 * Math.PI) + 1) % 1;
    return Math.round(turn * ids.length) % ids.length;
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!ring.current?.contains(event.target as Node)) return;
    // A second finger: the turn's, not a thumb sliding.
    sliding.current = sliding.current ? null : { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
  };
  const onPointerMove = (event: PointerEvent) => {
    const slide = sliding.current;
    if (!slide || slide.id !== event.pointerId || going !== null) return;
    if (!slide.moved && Math.hypot(event.clientX - slide.x, event.clientY - slide.y) < SLIDE_PX) return;
    slide.moved = true;
    const place = placeAt(event);
    if (place !== null && place !== at) choose(place);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (sliding.current?.id !== event.pointerId) return;
    if (sliding.current.moved) leftAt.current = Date.now();
    sliding.current = null;
  };

  return <div
    ref={root}
    className="project-wheel"
    data-at={opened.at}
    data-look={calm ? "list" : "ring"}
    role="dialog"
    aria-modal="true"
    aria-label={t("mobile.wheel.title")}
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={onPointerUp}
    onPointerCancel={onPointerUp}
    onContextMenu={(event) => event.preventDefault()}
    onClick={(event) => { if (event.target === event.currentTarget && !leaving()) onClose(); }}
  >
    <div ref={ring} className="project-wheel-ring" aria-busy={going !== null || undefined}>
      {places.map((place, index) => {
        const angle = (index / places.length) * 2 * Math.PI;
        const word = t(STATE_WORD[place.state]);
        return <button
          key={place.id}
          type="button"
          className={`project-wheel-place${index === at ? " chosen" : ""}${index === 0 ? " here" : ""}`}
          style={{ "--x": Math.sin(angle).toFixed(4), "--y": (-Math.cos(angle)).toFixed(4) } as CSSProperties}
          aria-label={index === 0 ? `${place.name}, ${t("mobile.wheel.here")}` : `${place.name}, ${word}`}
          aria-current={index === 0 ? "true" : undefined}
          disabled={going !== null}
          onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) choose(index); }}
          onClick={() => { if (!leaving()) go(index); }}
        >
          <span className="project-wheel-initials" aria-hidden="true">{place.initials}</span>
          {calm && <span className="project-wheel-label" aria-hidden="true">{place.name}</span>}
          <span className={`project-wheel-dot ${place.state}`} aria-hidden="true" />
        </button>;
      })}
      {!calm && <button type="button" className="project-wheel-hub" disabled={going !== null} onClick={() => { if (!leaving()) go(at); }}>
        <strong>{pick.name}</strong>
        {at !== 0 && <small className={`project-wheel-state ${pick.state}`}>{t(STATE_WORD[pick.state])}</small>}
        <small>{going !== null ? t("mobile.wheel.opening") : landing}</small>
      </button>}
    </div>
    {/* The choice, said as the fingers turn: the ring's own buttons are not focused then. */}
    <p className="visually-hidden" role="status">{pick.name}</p>
    {!data && <p className="project-wheel-note" role={failed ? "alert" : undefined}>{t(failed ? "mobile.wheel.failed" : "mobile.wheel.loading")}</p>}
    <div className="project-wheel-foot">
      <button type="button" onClick={() => { if (!leaving()) onAll(); }}><SearchIcon size="1em" />{t("mobile.wheel.all")}</button>
      <button type="button" className="sheet-close" onClick={() => { if (!leaving()) onClose(); }}><CloseIcon size="1em" />{t("common.close")}</button>
      {isUntested("mobile.projectWheel") && <span className="untested">{t("mobile.newTab.untested")}</span>}
    </div>
  </div>;
}
