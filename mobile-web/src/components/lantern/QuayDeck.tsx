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
/** The finger travel that rolls the drum one whole card. The drum follows the
 *  finger continuously, so this sets how slowly it turns under it. */
const STEP_PX = 120;
/** A drag past this is a drag: the drum takes the pointer, so it is no tap. */
const SLOP_PX = 8;
/** A flick this fast (px/ms) spins on past the release; each further multiple
 *  of it one card more, up to FLING_MAX. */
const FLING_V = 0.7;
const FLING_MAX = 3;
/** The spring the drum rolls on after a release, a notch or a key: critically
 *  damped, in rad/s. Lower rolls slower: at 5 one card is mostly there in
 *  half a second and comes fully to rest in about one and a half. */
const SPRING = 5;
/** The most whole cards quick notches or keys queue ahead. */
const TURN_MAX = 3;
/** A card off the front shows this band of its top (its head), tucked this far
 *  under the front card's edge and tipped this far away. */
const STRIP_PX = 52;
const TUCK_PX = 12;
const TILT_DEG = 34;
/** How far a card slides on past its neighbour place as it rolls out of view. */
const FAR_PX = 16;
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
  /** The card in front, by key (null, or gone: the deck's first card), and its
   *  place on the wheel: every turn moves the place one on, so a card keeps its
   *  slot (`key`) while it rolls from below the front to above it. */
  const [turn, setTurn] = useState<{ key: string | null; v: number }>({ key: null, v: 0 });
  const turnedIndex = turn.key === null ? -1 : deck.findIndex((card) => card.key === turn.key);
  const at = turnedIndex < 0 ? 0 : turnedIndex;
  const count = deck.length;
  const centre = deck[at];
  const centreKey = centre?.key ?? "";
  const front = deck[0];
  const frontKey = front?.key ?? "";
  const frontKind = front?.kind ?? "";
  const frontTab = front && front.kind !== "alert" ? front.tab.id : "";
  const signature = deck.map((card) => card.key).join("\n");
  /** The deck as the last render saw it, for the motion loop between renders. */
  const deckNow = useRef(deck);
  deckNow.current = deck;
  const still = () => calm || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

  // The drum rolls as a picker wheel does: `shift` is how far it is turned past
  // the card in front, in cards (positive: down, toward the card before), and
  // changes continuously; every slot is drawn at its own place on the wheel
  // from it (`paintSlot`). Passing half a card hands the front on (`commit`),
  // which moves nothing on screen. A release, a notch, a key or a tap sets
  // `target` (whole cards to go) and a damped spring rolls the drum there.
  const shift = useRef(0);
  const target = useRef<number | null>(null);
  /** Cards per second. */
  const velocity = useRef(0);
  const frame = useRef<number | null>(null);
  const lastFrame = useRef(0);
  /** The front's wheel place, moved by `commit` before React draws it. */
  const place = useRef(turn.v);
  /** The slots on the page by their wheel place. */
  const slots = useRef(new Map<number, HTMLElement>());
  /** The next change of front card fades it in (calm, Later, Surfacing). */
  const fade = useRef(false);
  const halt = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };
  /** Stops the drum dead on the card in front. */
  const settle = () => {
    halt();
    target.current = null;
    velocity.current = 0;
    shift.current = 0;
  };
  useEffect(() => halt, []);
  const paint = () => {
    const offset = still() ? 0 : shift.current;
    const n = deckNow.current.length;
    for (const [v, el] of slots.current) paintSlot(el, v - place.current + offset, n, v === place.current);
  };
  // Every render places the slots it drew; between renders the loop and the
  // finger do.
  useLayoutEffect(() => {
    paint();
  });
  /** Hands the front `step` cards on (1: the card after). */
  const commit = (step: number) => {
    const list = deckNow.current;
    if (list.length < 2) return;
    place.current += step;
    shift.current += step;
    if (target.current !== null) target.current += step;
    setTurn((was) => {
      const from = was.key === null ? -1 : list.findIndex((card) => card.key === was.key);
      const index = ((((from < 0 ? 0 : from) + step) % list.length) + list.length) % list.length;
      return { key: list[index].key, v: was.v + step };
    });
  };
  /** Hands the front on for every half card the drum has passed on its way. */
  const passHalves = () => {
    for (let guard = 0; guard < 8; guard += 1) {
      const goal = target.current;
      if (shift.current > 0.5 && (goal === null || goal > 0)) commit(-1);
      else if (shift.current < -0.5 && (goal === null || goal < 0)) commit(1);
      else return;
    }
  };
  const roll = () => {
    if (frame.current !== null) return;
    lastFrame.current = performance.now();
    const step = () => {
      const stamp = performance.now();
      const dt = Math.min(0.032, Math.max(0.001, (stamp - lastFrame.current) / 1000));
      lastFrame.current = stamp;
      const goal = target.current ?? 0;
      velocity.current += (-SPRING * SPRING * (shift.current - goal) - 2 * SPRING * velocity.current) * dt;
      shift.current += velocity.current * dt;
      passHalves();
      const rest = target.current ?? 0;
      if (Math.abs(shift.current - rest) < 0.002 && Math.abs(velocity.current) < 0.05) {
        shift.current = rest;
        velocity.current = 0;
        target.current = null;
        frame.current = null;
        paint();
        return;
      }
      paint();
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  };

  const previous = useRef<Set<string> | null>(null);
  const frontCard = useRef<HTMLElement>(null);
  const frontLamp = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!loaded) return;
    const before = previous.current;
    previous.current = new Set(signature ? signature.split("\n") : []);
    if (!surfacingKey(before, frontKind ? { key: frontKey, kind: frontKind } : undefined)) return;
    // A tab that starts asking turns the drum back to the front: what just
    // surfaced is what the reader should see.
    if (at !== 0 || shift.current !== 0) {
      settle();
      fade.current = true;
      setTurn((was) => ({ key: null, v: was.v }));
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

  const turnBy = (step: number) => {
    if (count < 2) return;
    if (still()) {
      settle();
      fade.current = true;
      commit(step);
      shift.current = 0;
      return;
    }
    // Queued on whatever is already rolling: two quick notches turn two.
    target.current = Math.max(-TURN_MAX, Math.min(TURN_MAX, (target.current ?? 0) - step));
    roll();
  };
  const laterAt = (key: string) => {
    // The drum stays where it is: the card after this one comes to the front.
    if (key === centreKey && count > 1) {
      settle();
      fade.current = true;
      const next = deck[(at + 1) % count].key;
      setTurn((was) => ({ key: next, v: was.v }));
    }
    pushBack(key);
  };
  // A card that comes to the front without rolling there fades in; calm (and
  // reduced motion) turns that way too.
  const lastCentre = useRef(centreKey);
  useLayoutEffect(() => {
    if (lastCentre.current === centreKey) return;
    const had = lastCentre.current;
    lastCentre.current = centreKey;
    if (!fade.current) return;
    fade.current = false;
    if (!had || spread) return;
    frontCard.current?.animate?.([{ opacity: 0.4 }, { opacity: 1 }], { duration: 140, easing: EASE_OUT });
  }, [centreKey, spread]);

  // The drum under a finger rolls with it, card after card, and a release
  // springs it to the nearest card — one on past SWIPE_PX, a few on when
  // flicked. A drag that turned it is not also a tap on the button it ended on.
  const drum = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; down: number; start: number; from: number; place: number; held: boolean; samples: { y: number; t: number }[] } | null>(null);
  const swipedAt = useRef(0);
  const lastWheel = useRef(0);
  const letGo = () => {
    drag.current = null;
    const el = drum.current;
    if (el) delete el.dataset.dragging;
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // A finger on a rolling drum catches it where it is.
    halt();
    target.current = null;
    velocity.current = 0;
    drag.current = { id: event.pointerId, down: event.clientY, start: event.clientY, from: shift.current, place: place.current, held: false, samples: [] };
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
      if (Math.abs(y - now.down) < SLOP_PX) return;
      // A drag now, not a tap: keep the pointer even off the drum; the drum
      // follows from here, without a jump for the slop.
      now.held = true;
      now.start = y;
      const el = drum.current;
      if (el) {
        el.dataset.dragging = "";
        try { el.setPointerCapture?.(event.pointerId); } catch { /* already gone */ }
      }
    }
    const before = place.current;
    // Down turns toward the card before, as a wheel turned by the thumb does.
    shift.current = now.from + (y - now.start) / STEP_PX;
    passHalves();
    if (place.current !== before) {
      now.from += place.current - before;
      swipedAt.current = performance.now();
    }
    paint();
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const now = drag.current;
    if (!now || now.id !== event.pointerId) return;
    letGo();
    const dy = event.clientY - now.down;
    // The speed of the last stretch of the drag; a finger that stopped before
    // it let go flicked nothing.
    const stamp = performance.now();
    const recent = now.samples.filter((sample) => stamp - sample.t <= FLING_WINDOW_MS);
    const first = recent[0];
    const last = recent[recent.length - 1];
    const dt = first && last ? last.t - first.t : 0;
    const speed = dt >= 16 ? (last.y - first.y) / dt : 0;
    const flung = Math.abs(speed) >= FLING_V && count > 1;
    let goal = 0;
    if (flung) goal = (speed < 0 ? -1 : 1) * (1 + Math.min(FLING_MAX, Math.floor(Math.abs(speed) / FLING_V), Math.max(0, count - 2)));
    else if (count > 1 && place.current === now.place && Math.abs(dy) >= SWIPE_PX) goal = dy < 0 ? -1 : 1;
    if (goal !== 0) swipedAt.current = performance.now();
    if (still()) {
      shift.current = 0;
      if (goal !== 0) turnBy(goal < 0 ? 1 : -1);
      return;
    }
    target.current = goal;
    // The spring starts at the finger's speed, so the release is no jolt, but
    // no faster than it can stop at the goal from: no overshoot.
    const towards = goal - shift.current;
    const fingered = now.held ? (speed * 1000) / STEP_PX : 0;
    velocity.current = Math.sign(fingered) === Math.sign(towards) ? Math.sign(fingered) * Math.min(Math.abs(fingered), SPRING * Math.abs(towards)) : fingered;
    roll();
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

  // The wheel's slots: the front, one each side, and the next ones out, which
  // stay hidden until the drum turns them in. Two cards have the other on both
  // sides; the one above shows only while the drum turns.
  const reach = count > 2 ? 2 : count > 1 ? 1 : 0;
  const offsets: number[] = [];
  for (let k = -reach; k <= reach; k += 1) offsets.push(k);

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
          onPointerCancel={(event) => {
            if (!drag.current || drag.current.id !== event.pointerId) return;
            letGo();
            target.current = 0;
            roll();
          }}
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
          <div className="ln-quay-stage">
            {offsets.map((k) => {
              const v = turn.v + k;
              const card = deck[(((at + k) % count) + count) % count];
              const index = deck.indexOf(card);
              const side = k === 0 ? "front" : k === -1 ? "above" : k === 1 ? "below" : "far";
              return <div
                key={v}
                className="ln-quay-slot"
                data-side={side}
                ref={(el) => {
                  if (el) slots.current.set(v, el);
                  else slots.current.delete(v);
                }}
                role={k === 0 || side === "far" ? undefined : "button"}
                aria-label={k === 0 || side === "far" ? undefined : t("lantern.phone.quay.turnTo", { index: index + 1, count })}
                aria-hidden={side === "far" ? true : undefined}
                onClick={k === 0 ? undefined : () => turnBy(k)}
              >
                <QuayCardView
                  card={card}
                  index={index}
                  count={count}
                  now={now}
                  canLater={count > 1}
                  onLater={() => laterAt(card.key)}
                  cardRef={k === 0 ? frontCard : undefined}
                  lampRef={k === 0 ? frontLamp : undefined}
                  deck={props}
                />
              </div>;
            })}
          </div>
          {count > 1 && (count <= MAX_DOTS
            ? <span className="ln-quay-dots" aria-hidden="true">{deck.map((card, index) => <span key={card.key} className="ln-quay-dot" data-on={index === at ? "" : undefined} />)}</span>
            : <span className="ln-quay-dots" aria-hidden="true">{`${at + 1} / ${count}`}</span>)}
        </div>}
  </section>;
}

/**
 * Draws a drum slot `u` cards from the front (negative: above), continuously:
 * at 0 the card whole; toward ±1 it slides to its neighbour place, tips away
 * and is cut down to its head (a STRIP_PX band tucked TUCK_PX under the front
 * card's edge); past 1 it tips on and fades out by 2. Only transform, opacity
 * and the clip change. A card off the front is inert: a tap on it turns the
 * drum (its slot's click).
 */
function paintSlot(el: HTMLElement, u: number, count: number, front: boolean) {
  const a = Math.abs(u);
  const near = Math.min(a, 1);
  const far = Math.max(a - 1, 0);
  const y = u >= 0
    ? `calc(${near.toFixed(4)} * (100% - ${TUCK_PX}px) + ${(far * FAR_PX).toFixed(2)}px)`
    : `${(-(near * (STRIP_PX - TUCK_PX) + far * FAR_PX)).toFixed(2)}px`;
  const tilt = (u < 0 ? 1 : -1) * (near * TILT_DEG + far * 30);
  const scale = 1 - near * 0.06 - far * 0.04;
  let opacity = a <= 1 ? 1 - 0.38 * a : Math.max(0, 0.62 * (2 - a));
  // Two cards: the other one shows below at rest and comes in from above only
  // while the drum turns that way.
  if (count === 2 && u < 0) opacity *= Math.min(1, Math.max(0, 2 * (1 + u)));
  const cut = near.toFixed(4);
  el.style.transform = a === 0 ? "" : `translateY(${y}) rotateX(${tilt.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
  el.style.transformOrigin = u < 0 ? `50% calc(100% - ${cut} * (100% - ${STRIP_PX}px))` : "50% 0";
  el.style.clipPath = a === 0 ? "" : `inset(0 0 calc(${cut} * (100% - ${STRIP_PX}px)) 0 round var(--ln-r-md))`;
  el.style.opacity = opacity >= 1 ? "" : opacity.toFixed(3);
  el.style.zIndex = String(100 - Math.round(a * 10));
  el.style.visibility = opacity < 0.01 ? "hidden" : "";
  el.firstElementChild?.toggleAttribute("inert", !front);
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
