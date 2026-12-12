import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useLanternCalm, useUiStyle } from "../../hooks/useUiStyle";
import { threadPairs, type ThreadMessageInput, type ThreadPair } from "../../lib/lantern/threads";
import { centreOf, pointsAlong, threadCurve, type Box } from "../../lib/lantern/threadLayout";
import { useLanternHandoffs } from "../../stores/lanternHandoffs";
import { useProjectsStore } from "../../stores/projects";
import { useTabMessages } from "../../stores/tabMessages";
import { useTabsStore, type TabEntry } from "../../stores/tabs";
import type { TabMessage } from "../../lib/window/tabsMcp";
import { LAMP_STRIP, shownLampBox } from "./lampBox";
import { useDocumentVisible } from "./useDocumentVisible";

/** How long the one travelling dot takes along its thread. */
const DOT_MS = 600;
/** Re-read the clock this often, so a ten-minute thread lets go on time. */
const CLOCK_MS = 30_000;

/**
 * Threads (plan B7, concept §3.4): a thin line between the lamps of two agent
 * tabs in the shown project that messaged each other in the last ten minutes
 * (`stores/tabMessages`) or where one continued the other's session in
 * another CLI (`stores/lanternHandoffs`). A fresh message sends one dot along
 * its line once; calm motion draws the line still. Lines run only between
 * lamps on screen (not scrolled out of their tab strip) and never take a
 * click (the overlay has no pointer events).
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

/** Each lamp on screen, by pty id. */
function measureLamps(): Map<string, Box> {
  const out = new Map<string, Box>();
  for (const lamp of document.querySelectorAll<HTMLElement>(".ln-tab-lamp[data-ln-pty]")) {
    const box = shownLampBox(lamp);
    if (lamp.dataset.lnPty && box) out.set(lamp.dataset.lnPty, box);
  }
  return out;
}

const boxesKey = (boxes: Map<string, Box>) =>
  [...boxes].map(([id, b]) => `${id}@${Math.round(b.left)},${Math.round(b.top)},${Math.round(b.width)}`).join(" ");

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
  const [boxes, setBoxes] = useState<Map<string, Box>>(() => new Map());
  const lastKey = useRef("");
  const remeasure = useRef(() => {
    const next = measureLamps();
    const key = boxesKey(next);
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

  const drawn = pairs.filter((pair) => boxes.has(pair.a) && boxes.has(pair.b));
  if (drawn.length === 0) return null;
  return (
    <svg className="ln-threads" aria-hidden="true" width="100%" height="100%">
      {drawn.map((pair) => (
        <Thread key={pair.key} pair={pair} a={boxes.get(pair.a)!} b={boxes.get(pair.b)!} calm={calm} />
      ))}
    </svg>
  );
}

function Thread({ pair, a, b, calm }: { pair: ThreadPair; a: Box; b: Box; calm: boolean }) {
  const curve = threadCurve(centreOf(a), centreOf(b));
  const dot = useRef<SVGCircleElement>(null);
  const played = useRef(-Infinity);
  const fromBox = pair.lastFrom === pair.a ? a : b;
  const start = centreOf(fromBox);
  // One dot per fresh message, from its sender's end; never under calm.
  useEffect(() => {
    const el = dot.current;
    if (!pair.fresh || calm || !el || played.current >= pair.lastAt || typeof el.animate !== "function") return;
    played.current = pair.lastAt;
    const steps = pointsAlong(curve, 12, start);
    el.animate(
      steps.map((p, i) => ({ transform: `translate(${p.x}px, ${p.y}px)`, opacity: i === 0 || i === steps.length - 1 ? 0 : 1 })),
      { duration: DOT_MS, easing: "ease-in-out" },
    );
    // `curve`/`start` follow `a`/`b`: the dot plays once per message, not per layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pair.fresh, pair.lastAt, calm]);
  return (
    <g className="ln-thread" data-kind={pair.kind}>
      <path d={curve.d} />
      <circle ref={dot} className="ln-thread-dot" r={3} cx={0} cy={0} />
    </g>
  );
}
