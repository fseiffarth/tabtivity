import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent, type PointerEvent, type Ref, type WheelEvent } from "react";
import type { IconProps } from "../../../../src/components/common/icons/Icon";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { lastPrompt } from "../../agentPrompts";
import type { ActivityTab, MobileAlertItem } from "../../api";
import { CheckIcon, PlayMark } from "../../glyphs";
import { since } from "../../needsYouGroups";
import { ageLabel } from "../../terminal/fileLabels";
import { LampButton, lampLabel, TabRowGlyph } from "./LampButton";
import { tabLook } from "./phoneLantern";
import { deckOrder, pruneLater, sendLater, surfacingKey, type QuayCard } from "./quayOrder";

/** The deck's "Later" order, kept for the page's life: going into a chat and
 *  back remounts Home, and the cards sent back should still be at the back. */
let laterMemory: string[] = [];

/** A vertical drag this long turns the drum one card on release. */
const SWIPE_PX = 32;
/** While the finger is down the drum follows it, and every this much of the
 *  drag turns it one card on the spot, as a picker wheel does. */
const STEP_PX = 64;
/** A drag past this is a drag: the drum takes the pointer, so it is no tap. */
const SLOP_PX = 8;
/** A flick this fast (px/ms) spins on past the release; each further multiple
 *  of it one card more, up to FLING_MAX. */
const FLING_V = 0.7;
const FLING_MAX = 3;
/** The pause before each card a fling spins on, slowing as it runs out. */
const FLING_GAPS_MS = [90, 130, 190];
/** Only moves this recent count toward the release speed. */
const FLING_WINDOW_MS = 90;
/** One wheel notch turns one card; the rest of a fling inside this is dropped. */
const WHEEL_GAP_MS = 260;
/** A click this soon after a swipe is the swipe's own, not a tap. */
const SWIPE_CLICK_MS = 500;
/** Above this many cards the dots give way to "3 / 12". */
const MAX_DOTS = 8;

/** The Surfacing landing (concept §4.5 `--ease-dock`), for the Web Animations
 *  call, which cannot read a custom property. */
const EASE_DOCK = "cubic-bezier(0.34, 1.36, 0.64, 1)";
const EASE_OUT = "cubic-bezier(0.22, 1, 0.36, 1)";

/** The mooring lamp a tab id names, if it is on the page (`data-ln-tab`). */
function mooringLamp(tabId: string): HTMLElement | null {
  for (const host of document.querySelectorAll<HTMLElement>(".ln-mooring [data-ln-tab]")) {
    if (host.dataset.lnTab === tabId) return host.querySelector<HTMLElement>(".ln-lamp");
  }
  return null;
}

export interface QuayDeckProps {
  /** Needs you's cards, front first (`quayCards`). */
  cards: readonly QuayCard[];
  /** The activity list has answered once: until then nothing surfaces. */
  loaded: boolean;
  now: number;
  calm: boolean;
  openTab: (tab: ActivityTab) => void;
  /** The ▶ for a cut-off tab: the resume key when Needs you offers it. */
  continueKey: (tab: ActivityTab) => string | null;
  continuing: string | null;
  onContinue: (tab: ActivityTab, key: string) => void;
  /** An alert row's own opener (its card, the mail list), if it has one. */
  alertOpener: (item: MobileAlertItem) => (() => void) | undefined;
  alertIcon: (item: MobileAlertItem) => ComponentType<IconProps>;
  alertTime: (item: MobileAlertItem) => string;
  alertDoneLabel: (item: MobileAlertItem) => string;
  finishing: string | null;
  onFinish: (alertId: string) => void;
  /** A tap on a card's lamp: the bloom. */
  onLamp: (tab: ActivityTab) => void;
}

/**
 * The Quay deck (plan C2, concept §5.4/§5.5): what waits on the reader as a
 * drum of cards at the top of Home in Lantern — the card in front whole, its
 * neighbours tilted away above and below it, dots under it. A vertical swipe,
 * a wheel notch, ↑/↓ or a tap on a neighbour turns the drum, round and round;
 * turning reorders nothing. Each card answers through Needs you's own acts
 * (open the tab where the phone answers, ▶ continue a cut-off turn, ✓ an
 * alert); "Later" sends a card to the back. "Show all" lays the deck out as a
 * list.
 *
 * Surfacing (C4): a tab that starts asking flies its lamp from its mooring
 * into the front card and the card drops in from the top; calm only fades
 * the card in.
 */
export function QuayDeck(props: QuayDeckProps) {
  const { cards, loaded, now, calm } = props;
  const t = useT();
  // Not pruned when read: the first draw comes before the first answer, with
  // no cards at all. Every push back is pruned, so the list stays small.
  const [later, setLater] = useState<string[]>(() => laterMemory);
  const [spread, setSpread] = useState(false);
  const live = pruneLater(later, cards);
  const deck = deckOrder(cards, live);
  const pushBack = (key: string) => {
    const next = sendLater(live, key);
    laterMemory = next;
    setLater(next);
  };
  /** The card the drum is turned to, by key; null (or gone) is the deck's
   *  first card. */
  const [turnKey, setTurnKey] = useState<string | null>(null);
  /** Which way the drum last turned, for the turn's motion: 1 forward. */
  const turned = useRef(0);
  const turnedIndex = turnKey === null ? -1 : deck.findIndex((card) => card.key === turnKey);
  const at = turnedIndex < 0 ? 0 : turnedIndex;
  const front = deck[0];
  const frontKey = front?.key ?? "";
  const frontKind = front?.kind ?? "";
  const frontTab = front && front.kind !== "alert" ? front.tab.id : "";
  const signature = deck.map((card) => card.key).join("\n");
  const previous = useRef<Set<string> | null>(null);
  const frontCard = useRef<HTMLElement>(null);
  const frontLamp = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!loaded) return;
    const before = previous.current;
    previous.current = new Set(signature ? signature.split("\n") : []);
    if (!surfacingKey(before, frontKind ? { key: frontKey, kind: frontKind } : undefined)) return;
    // A tab that starts asking turns the drum back to the front: what just
    // surfaced is what the reader should see. The turn is its motion then.
    if (at !== 0) {
      turned.current = -1;
      setTurnKey(null);
      return;
    }
    const card = frontCard.current;
    if (calm) {
      card?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: EASE_OUT });
      return;
    }
    card?.animate?.([{ opacity: 0, transform: "translateY(-16px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: EASE_OUT });
    const to = frontLamp.current?.querySelector<HTMLElement>(".ln-lamp");
    const from = mooringLamp(frontTab);
    if (!to || !from || typeof to.animate !== "function") return;
    const a = from.getBoundingClientRect();
    const b = to.getBoundingClientRect();
    if (!b.width) return;
    const dx = a.left + a.width / 2 - (b.left + b.width / 2);
    const dy = a.top + a.height / 2 - (b.top + b.height / 2);
    to.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${a.width / b.width})` }, { transform: "none" }], { duration: 420, easing: EASE_DOCK });
    // `at` is read, not watched: turning the drum surfaces nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, signature, frontKey, frontKind, frontTab, calm]);

  const count = deck.length;
  const centre = deck[at];
  const centreKey = centre?.key ?? "";
  const turnBy = (step: number) => {
    if (count < 2) return;
    turned.current = step;
    // From the latest turn, not this render's: a drag or a fling can turn
    // twice before the drum draws again.
    setTurnKey((was) => {
      const from = was === null ? -1 : deck.findIndex((card) => card.key === was);
      return deck[((from < 0 ? 0 : from) + step + count) % count].key;
    });
  };
  const laterAt = (key: string) => {
    // The drum stays where it is: the card after this one comes to the front.
    if (key === centreKey && count > 1) {
      turned.current = 1;
      setTurnKey(deck[(at + 1) % count].key);
    }
    pushBack(key);
  };
  // The drum under a finger (see the drag below) and a fling running on.
  const drum = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; y: number; origin: number; held: boolean; samples: { y: number; t: number }[] } | null>(null);
  const swipedAt = useRef(0);
  const lastWheel = useRef(0);
  const spinning = useRef<number | null>(null);
  const still = () => calm || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  // The turn's motion: the new front card rolls in from the side it came
  // from. Calm (and reduced motion) only fades it.
  const lastCentre = useRef(centreKey);
  useLayoutEffect(() => {
    if (lastCentre.current === centreKey) return;
    const had = lastCentre.current;
    lastCentre.current = centreKey;
    const step = turned.current;
    turned.current = 0;
    if (!had || !step || spread) return;
    const card = frontCard.current;
    if (still()) {
      card?.animate?.([{ opacity: 0.4 }, { opacity: 1 }], { duration: 140, easing: EASE_OUT });
      return;
    }
    const from = step > 0 ? 1 : -1;
    card?.animate?.([
      { opacity: 0.3, transform: `perspective(800px) translateY(${from * 44}px) rotateX(${from * -48}deg) scale(0.92)` },
      { opacity: 1, transform: "none" },
    ], { duration: drag.current || spinning.current ? 180 : 260, easing: EASE_DOCK });
    // `still` reads `calm`, which is watched.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [centreKey, calm, spread]);

  // A vertical drag turns the drum under the finger: the cards follow it, every
  // STEP_PX turns one card on the spot, and the release turns one more past
  // SWIPE_PX — or spins on, when flicked. A drag that turned it is not also a
  // tap on the button it ended on.
  /** How far the drum leans toward the next turn, -1..1 (negative: up). */
  const lean = (pull: number) => {
    const el = drum.current;
    if (!el) return;
    if (pull === 0) el.style.removeProperty("--ln-drum-pull");
    else el.style.setProperty("--ln-drum-pull", pull.toFixed(3));
  };
  const stopSpin = () => {
    if (spinning.current !== null) window.clearTimeout(spinning.current);
    spinning.current = null;
  };
  useEffect(() => stopSpin, []);
  const spin = (step: number, left: number, gap = 0) => {
    if (left <= 0) {
      spinning.current = null;
      return;
    }
    spinning.current = window.setTimeout(() => {
      turnBy(step);
      spin(step, left - 1, gap + 1);
    }, FLING_GAPS_MS[Math.min(gap, FLING_GAPS_MS.length - 1)]);
  };
  const letGo = () => {
    drag.current = null;
    const el = drum.current;
    if (el) delete el.dataset.dragging;
    lean(0);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    stopSpin();
    drag.current = { id: event.pointerId, y: event.clientY, origin: event.clientY, held: false, samples: [] };
    swipedAt.current = 0;
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now || now.id !== event.pointerId || count < 2) return;
    const y = event.clientY;
    const t = performance.now();
    now.samples.push({ y, t });
    while (now.samples.length > 2 && t - now.samples[0].t > FLING_WINDOW_MS) now.samples.shift();
    if (!now.held) {
      if (Math.abs(y - now.y) < SLOP_PX) return;
      // A drag now, not a tap: keep the pointer even off the drum, and draw
      // the lean without easing.
      now.held = true;
      const el = drum.current;
      if (el) {
        el.dataset.dragging = "";
        try { el.setPointerCapture?.(event.pointerId); } catch { /* already gone */ }
      }
    }
    let dy = y - now.origin;
    while (Math.abs(dy) >= STEP_PX) {
      const step = dy < 0 ? 1 : -1;
      // Up brings the next card, as a wheel turned by the thumb does.
      turnBy(step);
      swipedAt.current = performance.now();
      now.origin -= step * STEP_PX;
      dy = y - now.origin;
    }
    if (!still()) lean(dy / STEP_PX);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now || now.id !== event.pointerId) return;
    letGo();
    const dy = event.clientY - now.origin;
    // The speed of the last stretch of the drag; a finger that stopped before
    // it let go flicked nothing.
    const stamp = performance.now();
    const recent = now.samples.filter((sample) => stamp - sample.t <= FLING_WINDOW_MS);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const dt = first && last ? last.t - first.t : 0;
    const speed = dt >= 16 ? (last.y - first.y) / dt : 0;
    const flung = Math.abs(speed) >= FLING_V;
    if (Math.abs(dy) < SWIPE_PX && !flung) return;
    const step = flung ? (speed < 0 ? 1 : -1) : dy < 0 ? 1 : -1;
    swipedAt.current = performance.now();
    turnBy(step);
    if (flung && !still()) spin(step, Math.min(FLING_MAX, Math.floor(Math.abs(speed) / FLING_V), count - 2));
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (count < 2 || Math.abs(event.deltaY) < Math.abs(event.deltaX) || event.deltaY === 0) return;
    const stamp = event.timeStamp || Date.now();
    if (stamp - lastWheel.current < WHEEL_GAP_MS) return;
    lastWheel.current = stamp;
    swipedAt.current = 0;
    turnBy(event.deltaY > 0 ? 1 : -1);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (count < 2) return;
    event.preventDefault();
    swipedAt.current = 0;
    turnBy(event.key === "ArrowDown" ? 1 : -1);
  };

  // The neighbours: the card before above, the card after below; two cards
  // have only the one after, drawn below.
  const above = count > 2 ? deck[(at - 1 + count) % count] : undefined;
  const below = count > 1 ? deck[(at + 1) % count] : undefined;
  const ghost = (card: QuayCard, side: "above" | "below") => {
    const index = deck.indexOf(card);
    return <button
      type="button"
      key={`${side}:${card.key}`}
      className="ln-quay-ghost"
      data-side={side}
      data-kind={card.kind}
      data-urgent={card.kind === "alert" && card.urgent ? "" : undefined}
      aria-label={t("lantern.phone.quay.turnTo", { index: index + 1, count })}
      onClick={() => turnBy(side === "above" ? -1 : 1)}
    >
      <span className="ln-quay-ghost-who">{card.kind === "alert" ? card.alert.title : <><strong>{card.tab.label}</strong> <span>{card.tab.project_label}</span></>}</span>
    </button>;
  };

  return <section className="ln-quay" aria-labelledby="ln-quay-heading">
    <div className="ln-quay-head">
      <h2 id="ln-quay-heading" aria-label={t("lantern.phone.quay.region")}><span aria-hidden="true">{t("lantern.phone.quay.waiting", { count })}</span></h2>
      {isUntested("lantern.phone.quay") && <span className="untested">{t("mobile.newTab.untested")}</span>}
      {isUntested("lantern.phone.quayDrum") && <span className="untested">{t("mobile.newTab.untested")}</span>}
      {count > 1 && <button type="button" className="ln-quay-all" aria-expanded={spread} onClick={() => setSpread((was) => !was)}>{spread ? t("lantern.phone.quay.showDeck") : t("lantern.phone.quay.showAll", { count })}</button>}
    </div>
    {count === 0
      ? <p className="ln-quay-empty">{t("lantern.phone.quay.empty")}</p>
      : spread
        ? <div className="ln-quay-list">
          {deck.map((card, index) => <QuayCardView
            key={card.key}
            card={card}
            index={index}
            count={count}
            now={now}
            canLater={count > 1}
            onLater={() => pushBack(card.key)}
            cardRef={index === 0 ? frontCard : undefined}
            lampRef={index === 0 ? frontLamp : undefined}
            deck={props}
          />)}
        </div>
        : <div
          className="ln-quay-drum"
          data-count={Math.min(count, 3)}
          role="group"
          aria-roledescription={t("lantern.phone.quay.drum")}
          aria-label={t("lantern.phone.quay.position", { index: at + 1, count })}
          tabIndex={count > 1 ? 0 : undefined}
          ref={drum}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={letGo}
          onClickCapture={(event) => {
            const swiped = swipedAt.current;
            swipedAt.current = 0;
            if (!swiped || performance.now() - swiped > SWIPE_CLICK_MS) return;
            event.preventDefault();
            event.stopPropagation();
          }}
          onWheel={onWheel}
          onKeyDown={onKeyDown}
        >
          {above && ghost(above, "above")}
          {centre && <QuayCardView
            key={centre.key}
            card={centre}
            index={at}
            count={count}
            now={now}
            canLater={count > 1}
            onLater={() => laterAt(centre.key)}
            cardRef={frontCard}
            lampRef={frontLamp}
            deck={props}
          />}
          {below && ghost(below, "below")}
          {count > 1 && (count <= MAX_DOTS
            ? <span className="ln-quay-dots" aria-hidden="true">{deck.map((card, index) => <span key={card.key} className="ln-quay-dot" data-on={index === at ? "" : undefined} />)}</span>
            : <span className="ln-quay-dots" aria-hidden="true">{`${at + 1} / ${count}`}</span>)}
        </div>}
  </section>;
}

function QuayCardView({ card, index, count, now, canLater, onLater, cardRef, lampRef, deck }: {
  card: QuayCard;
  index: number;
  count: number;
  now: number;
  canLater: boolean;
  onLater: () => void;
  cardRef?: Ref<HTMLElement>;
  lampRef?: Ref<HTMLButtonElement>;
  deck: QuayDeckProps;
}) {
  const t = useT();
  const position = t("lantern.phone.quay.position", { index: index + 1, count });
  const laterButton = canLater && <button type="button" className="ln-quay-later" title={t("lantern.phone.quay.laterTitle")} onClick={onLater}>{t("lantern.phone.quay.later")}</button>;
  if (card.kind === "alert") {
    const item = card.alert;
    const Icon = deck.alertIcon(item);
    const opener = deck.alertOpener(item);
    return <article ref={cardRef} className="ln-quay-card" data-kind="alert" data-urgent={card.urgent ? "" : undefined} aria-label={position}>
      <header className="ln-quay-card-head">
        <span className="ln-quay-alert-icon" aria-hidden="true"><Icon /></span>
        <strong className="ln-quay-who">{item.title}</strong>
        <time>{deck.alertTime(item)}</time>
      </header>
      {item.detail && <p className="ln-quay-body">{item.detail}</p>}
      <div className="ln-quay-actions">
        {opener && <button type="button" className="primary" onClick={opener}>{t("lantern.phone.quay.open")}</button>}
        {item.alert_id && <button
          type="button"
          className="ln-quay-done"
          disabled={deck.finishing !== null}
          aria-label={deck.alertDoneLabel(item)}
          title={deck.alertDoneLabel(item)}
          onClick={() => deck.onFinish(item.alert_id as string)}
        >{deck.finishing === item.alert_id ? "…" : <CheckIcon size="1em" />}</button>}
        {laterButton}
      </div>
    </article>;
  }
  const tab = card.tab;
  const look = tabLook(tab);
  const label = lampLabel(t, tab, look);
  const at = since(tab);
  const asked = lastPrompt(tab);
  const resumeKey = card.kind === "interrupted" ? deck.continueKey(tab) : null;
  const state = card.kind === "asking" ? "lantern.phone.quay.asking" : card.kind === "interrupted" ? "lantern.phone.quay.interrupted" : "lantern.phone.quay.finished";
  return <article ref={cardRef} className="ln-quay-card" data-kind={card.kind} aria-label={position}>
    <header className="ln-quay-card-head">
      <LampButton ref={lampRef} look={look} size={20} glyph={<TabRowGlyph tab={tab} />} label={label} onClick={() => deck.onLamp(tab)} />
      <span className="ln-quay-who"><strong>{tab.label}</strong><span>{tab.project_label}</span></span>
      {at !== undefined && <time>{ageLabel((now - at) / 1000, t)}</time>}
    </header>
    <p className="ln-quay-body">{t(state)}</p>
    {asked && <p className="ln-quay-asked">{t("lantern.phone.quay.youAsked", { text: asked.text })}</p>}
    <div className="ln-quay-actions">
      {card.kind === "asking"
        ? <button type="button" className="primary" data-steer-row={tab.id} onClick={() => deck.openTab(tab)}>{t("lantern.phone.quay.answer")}</button>
        : resumeKey
          ? <>
            <button type="button" className="primary" disabled={deck.continuing !== null} onClick={() => deck.onContinue(tab, resumeKey)} title={t("tabBar.continueTitle")}><span aria-hidden="true"><PlayMark /></span>{deck.continuing === resumeKey ? "…" : t("tabBar.continue")}</button>
            <button type="button" data-steer-row={tab.id} onClick={() => deck.openTab(tab)}>{t("lantern.phone.quay.open")}</button>
          </>
          : <button type="button" className="primary" data-steer-row={tab.id} onClick={() => deck.openTab(tab)}>{t("lantern.phone.quay.open")}</button>}
      {laterButton}
    </div>
  </article>;
}
