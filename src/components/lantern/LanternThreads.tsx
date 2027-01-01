import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { useLanternCalm, useUiStyle } from "../../hooks/useUiStyle";
import { threadPairs, threadStrength, type ThreadMessageInput, type ThreadPair } from "../../lib/lantern/threads";
import { layoutRails, railChevron, railPointsAlong, type Rail, type RailInput } from "../../lib/lantern/threadLayout";
import { useLanternHandoffs } from "../../stores/lanternHandoffs";
import { useProjectsStore } from "../../stores/projects";
import { useTabMessages } from "../../stores/tabMessages";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { TabMessage } from "../../lib/window/tabsMcp";
import { LAMP_STRIP, lampPlacement, type LampPlacement } from "./lampBox";
import { ThreadCard } from "./ThreadCard";
import { useDocumentVisible } from "./useDocumentVisible";

/** How long the one travelling dot takes along its thread. */
const DOT_MS = 600;
/** Re-read the clock this often, so a ten-minute thread lets go on time. */
const CLOCK_MS = 30_000;
/** The card outlives the pointer's way from the rail into it by this much. */
const CARD_GRACE_MS = 250;
/** With a card open, another rail takes over only when rested on: the lanes
 *  under a rail lie on the way down into its card. */
const CARD_SWITCH_MS = 180;

/**
 * Threads (plan B7, concept §3.4): an under-rail between the lamps of two
 * agent tabs in the shown project that messaged each other in the last ten
 * minutes (`stores/tabMessages`) or where one continued the other's session
 * in another CLI (`stores/lanternHandoffs`): risers from both lamps down to a
 * lane under the tab strip (`layoutRails`), a chevron at each end that
 * received, a hand-off dashed, strength fading with age. A fresh message
 * sends one dot along its rail once; calm motion draws it still. A lamp
 * scrolled out of its strip is stood in for by that side's counted chevron.
 * Pointing at a linked tab focuses its threads (the rest dim, partner lamps
 * get a ring); pointing at a rail does the same for that thread and shows
 * what it joins (`ThreadCard`), which stays while the pointer is in it. Only
 * the rails' thin hit strokes and that card take the pointer; the overlay
 * itself has none.
 *
 * Main window only, held while the window is hidden. Nothing in Classic.
 */
export function LanternThreads() {
  if (useUiStyle() !== "lantern") return null;
  return <ThreadsHost />;
}

function ThreadsHost() {
  const visible = useDocumentVisible();
  const scope = useTabsStore((s) => s.scope);
  const isProject = useProjectsStore((s) => s.projects.some((p) => p.id === scope));
  if (!visible || !scope) return null;
  return <ThreadsOverlay scope={scope} isProject={isProject} />;
}

/** The scope's messages as pty-id pairs: a message's ends are tab ids
 *  (`TabEntry.id`), the lamps are keyed by pty id. A tab that closed has no
 *  lamp, so its messages drop out. */
export function messageThreads(scope: string, tabs: readonly TabEntry[], messages: readonly TabMessage[]): ThreadMessageInput[] {
  const ptyOf = new Map<string, string>();
  for (const tab of tabs) if (tab.id) ptyOf.set(tab.id, `${scope}:${tab.key}`);
  const out: ThreadMessageInput[] = [];
  for (const message of messages) {
    const fromTab = ptyOf.get(message.fromTab);
    const toTab = ptyOf.get(message.toTab);
    if (fromTab && toTab) out.push({ fromTab, toTab, sentAt: message.sentAt });
  }
  return out;
}

/** Where each lamp's threads end, by pty id (`lampPlacement`). */
function measureLamps(): Map<string, LampPlacement> {
  const out = new Map<string, LampPlacement>();
  for (const lamp of document.querySelectorAll<HTMLElement>(".ln-tab-lamp[data-ln-pty]")) {
    const placed = lampPlacement(lamp);
    if (lamp.dataset.lnPty && placed) out.set(lamp.dataset.lnPty, placed);
  }
  return out;
}

const placementsKey = (boxes: Map<string, LampPlacement>) =>
  [...boxes]
    .map(([id, p]) => `${id}@${Math.round(p.box.left)},${Math.round(p.box.top)},${Math.round(p.box.width)},${Math.round(p.base)}${p.edge ?? ""}`)
    .join(" ");

/** An end's id: the lamp's pty, or the chevron it is scrolled behind (every
 *  hidden partner on one side shares that end, and its ports). */
const endId = (pty: string, p: LampPlacement) => (p.edge ? `edge:${p.edge}:${Math.round(p.box.left)},${Math.round(p.box.top)}` : pty);

interface Drawn {
  pair: ThreadPair;
  rail: Rail;
  hidden?: string;
}

/** The pairs that can be drawn, with their rails: both ends placed, at most
 *  one of them behind a chevron. */
export function drawnThreads(pairs: readonly ThreadPair[], boxes: ReadonlyMap<string, LampPlacement>): Drawn[] {
  const inputs: RailInput[] = [];
  const hiddenOf = new Map<string, string | undefined>();
  for (const pair of pairs) {
    const pa = boxes.get(pair.a);
    const pb = boxes.get(pair.b);
    if (!pa || !pb || (pa.edge && pb.edge)) continue;
    inputs.push({ key: pair.key, a: { id: endId(pair.a, pa), box: pa.box }, b: { id: endId(pair.b, pb), box: pb.box }, base: Math.min(pa.base, pb.base) });
    hiddenOf.set(pair.key, pa.edge ? pair.a : pb.edge ? pair.b : undefined);
  }
  const rails = new Map(layoutRails(inputs).map((rail) => [rail.key, rail]));
  return pairs.flatMap((pair) => {
    const rail = rails.get(pair.key);
    return rail ? [{ pair, rail, hidden: hiddenOf.get(pair.key) }] : [];
  });
}

/** The tab under the pointer, as its lamp's pty id, while `on`. */
function useHoveredTab(on: boolean): string | null {
  const [pty, setPty] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    const over = (e: PointerEvent) => {
      const tab = e.target instanceof Element ? e.target.closest(".tab") : null;
      setPty(tab?.querySelector<HTMLElement>(".ln-tab-lamp[data-ln-pty]")?.dataset.lnPty ?? null);
    };
    document.addEventListener("pointerover", over);
    return () => {
      document.removeEventListener("pointerover", over);
      setPty(null);
    };
  }, [on]);
  return pty;
}

/** Rings the focused threads' partner lamps (`data-ln-thread-partner`). */
function usePartnerRings(ptys: readonly string[]) {
  const key = ptys.join(" ");
  useEffect(() => {
    if (!key) return;
    const wanted = new Set(key.split(" "));
    const lamps = [...document.querySelectorAll<HTMLElement>(".ln-tab-lamp[data-ln-pty]")].filter((lamp) => wanted.has(lamp.dataset.lnPty ?? ""));
    for (const lamp of lamps) lamp.setAttribute("data-ln-thread-partner", "");
    return () => {
      for (const lamp of lamps) lamp.removeAttribute("data-ln-thread-partner");
    };
  }, [key]);
}

function ThreadsOverlay({ scope, isProject }: { scope: string; isProject: boolean }) {
  const calm = useLanternCalm();
  const tabs = useTabsStore((s) => s.tabsByScope[scope]);
  const layout = useTabsStore((s) => s.layoutByScope[scope]);
  const messages = useTabMessages(isProject ? scope : undefined);
  const handoffs = useLanternHandoffs((s) => s.handoffs);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(id);
  }, []);
  // A new message or hand-off reads the clock at once (its dot is due now).
  useEffect(() => setNow(Date.now()), [messages, handoffs]);

  const pairs = useMemo(() => {
    const prefix = `${scope}:`;
    const mine = handoffs.filter((h) => h.fromTab.startsWith(prefix) && h.toTab.startsWith(prefix));
    return threadPairs(messageThreads(scope, tabs ?? [], messages), mine, now);
  }, [scope, tabs, messages, handoffs, now]);

  // The lamps move with layout: read them after every render that could
  // have moved them, on window or strip resize and on scroll (one frame at
  // most), keeping the state only when a box really changed.
  const [boxes, setBoxes] = useState<Map<string, LampPlacement>>(() => new Map());
  const lastKey = useRef("");
  const remeasure = useRef(() => {
    const next = measureLamps();
    const key = placementsKey(next);
    if (key === lastKey.current) return;
    lastKey.current = key;
    setBoxes(next);
  });
  useLayoutEffect(() => {
    if (pairs.length > 0) remeasure.current();
  }, [pairs, tabs, layout]);
  const active = pairs.length > 0;
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        remeasure.current();
      });
    };
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    // A strip that narrows (a file viewer opens, a splitter moves) cuts off
    // lamps that themselves stay where they were.
    const strips = new ResizeObserver(schedule);
    for (const strip of document.querySelectorAll(LAMP_STRIP)) strips.observe(strip);
    return () => {
      strips.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      if (frame) window.cancelAnimationFrame(frame);
    };
    // `layout` brings and drops strips: observe the ones there now.
  }, [active, layout]);

  const drawn = useMemo(() => drawnThreads(pairs, boxes), [pairs, boxes]);
  const hoveredTab = useHoveredTab(drawn.length > 0);
  const [onRail, setOnRail] = useState<{ key: string; x: number } | null>(null);
  const railHit = drawn.find((d) => d.pair.key === onRail?.key);
  const cardTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(cardTimer.current), []);
  const keepCard = () => window.clearTimeout(cardTimer.current);
  const leaveCard = () => {
    keepCard();
    cardTimer.current = window.setTimeout(() => setOnRail(null), CARD_GRACE_MS);
  };
  const pointAtRail = (key: string, x: number) => {
    keepCard();
    if (!railHit) setOnRail({ key, x });
    else if (railHit.pair.key !== key) cardTimer.current = window.setTimeout(() => setOnRail({ key, x }), CARD_SWITCH_MS);
  };
  const focused = railHit
    ? [railHit]
    : hoveredTab
      ? drawn.filter((d) => d.pair.a === hoveredTab || d.pair.b === hoveredTab)
      : [];
  const focusKeys = new Set(focused.map((d) => d.pair.key));
  usePartnerRings(
    focused
      .flatMap((d) => (railHit ? [d.pair.a, d.pair.b] : [d.pair.a === hoveredTab ? d.pair.b : d.pair.a]))
      .filter((pty, i, all) => all.indexOf(pty) === i)
      .sort(),
  );

  if (drawn.length === 0) return null;
  return (
    <>
      <svg className="ln-threads" aria-hidden="true" width="100%" height="100%" data-focus={focusKeys.size > 0 ? "" : undefined}>
        {drawn.map(({ pair, rail }) => (
          <Thread
            key={pair.key}
            pair={pair}
            rail={rail}
            calm={calm}
            strength={threadStrength(pair, now)}
            focused={focusKeys.has(pair.key)}
            onPoint={(x) => (x === null ? leaveCard() : pointAtRail(pair.key, x))}
          />
        ))}
      </svg>
      {railHit && onRail && (
        <ThreadCard
          key={railHit.pair.key}
          scope={scope}
          pair={railHit.pair}
          tabs={tabs ?? []}
          messages={messages}
          handoffs={handoffs}
          hidden={railHit.hidden}
          anchorX={onRail.x}
          anchorY={railHit.rail.y}
          now={now}
          onEnter={keepCard}
          onLeave={leaveCard}
        />
      )}
    </>
  );
}

function Thread({
  pair,
  rail,
  calm,
  strength,
  focused,
  onPoint,
}: {
  pair: ThreadPair;
  rail: Rail;
  calm: boolean;
  strength: number;
  focused: boolean;
  /** The pointer's x on the rail, `null` when it leaves. */
  onPoint: (x: number | null) => void;
}) {
  const dot = useRef<SVGCircleElement>(null);
  const played = useRef(-Infinity);
  // One dot per fresh message, from its sender's end; never under calm.
  useEffect(() => {
    const el = dot.current;
    if (!pair.fresh || calm || !el || played.current >= pair.lastAt || typeof el.animate !== "function") return;
    played.current = pair.lastAt;
    const steps = railPointsAlong(rail, 16, pair.lastFrom === pair.a ? "a" : "b");
    el.animate(
      steps.map((p, i) => ({ transform: `translate(${p.x}px, ${p.y}px)`, opacity: i === 0 || i === steps.length - 1 ? 0 : 1 })),
      { duration: DOT_MS, easing: "ease-in-out" },
    );
    // `rail` follows layout: the dot plays once per message, not per layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair.fresh, pair.lastAt, calm]);
  return (
    <g
      className="ln-thread"
      data-kind={pair.kind}
      data-focused={focused ? "" : undefined}
      style={{ "--ln-thread-strength": strength } as CSSProperties}
    >
      <path className="ln-thread-rail" d={rail.d} />
      {pair.toA && <path className="ln-thread-head" d={railChevron(rail.aTip, rail.y)} />}
      {pair.toB && <path className="ln-thread-head" d={railChevron(rail.bTip, rail.y)} />}
      <path
        className="ln-thread-hit"
        d={rail.d}
        onPointerEnter={(e) => onPoint(e.clientX)}
        onPointerLeave={() => onPoint(null)}
      />
      <circle ref={dot} className="ln-thread-dot" r={3} cx={0} cy={0} />
    </g>
  );
}
