import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";

import { useLanternCalm } from "../../hooks/useUiStyle";
import { useT, type TranslationKey } from "../../lib/i18n";
import { BLOOM_HOLD_MS, bloomActions, bloomCentre, bloomMoved, isBloomKey, petalOffset, type BloomActionId, type BloomReach } from "../../lib/lantern/bloom";
import type { LanternLook, LanternState } from "../../lib/lantern/look";
import { writeAppInput } from "../../lib/terminal/terminalInput";
import { noteUserInput, useActivityStore } from "../../stores/activity";
import type { TabEntry } from "../../stores/tabs";
import { CliHandoffDialog } from "../agents/CliHandoffDialog";
import { canContinueInAnotherCli } from "../agents/CliHandoffMenuItem";
import { jumpToRow } from "../cockpit/CockpitRoster";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { ArrowRightIcon, CommentIcon, StopIcon, WindowIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";
import { LanternLamp } from "./LanternLamp";
import { TabLampGlyph } from "./TabLampGlyph";

/**
 * The Lantern bloom (plan B4, concept §3.3): hold a lamp 450 ms, right-click it
 * or press the context-menu key on a focused one, and four petals open around
 * it — Answer, Open, Stop, Continue in… — each an action the app already has:
 * Answer and Open go to the tab (`jumpToRow`, where the Reader answers), Stop
 * is the terminal's own Escape interrupt, Continue in… opens the existing
 * "Continue in a new session" dialog (`CliHandoffDialog`). Calm motion or the
 * keyboard opens the same four rows as an ordinary `ContextMenuPortal` menu.
 */

/** What a bloom acts on: one agent or shell tab. */
export interface BloomTarget {
  scope: string;
  tab: TabEntry;
  state: LanternState;
  look: LanternLook;
  label: string;
  /** The directory a hand-off runs in when the tab has none of its own. */
  cwd?: string;
}

const LABEL: Record<BloomActionId, TranslationKey> = {
  answer: "lantern.bloom.answer",
  open: "lantern.bloom.open",
  stop: "lantern.bloom.stop",
  continue: "lantern.bloom.continue",
};

const ICON: Record<BloomActionId, () => ReactNode> = {
  answer: () => <CommentIcon />,
  open: () => <WindowIcon />,
  stop: () => <StopIcon />,
  continue: () => <ArrowRightIcon />,
};

/** The petals' distance from the lamp's centre, and the bloom's half size. */
const PETAL_RADIUS = 64;
const BLOOM_HALF = 112;

const ESCAPE = new TextEncoder().encode("\u001b");

type BloomOpen = { x: number; y: number; form: "petals" | "menu" };

/** Interrupt the tab's running turn the way its terminal's Escape does. */
function interruptTab(ptyId: string): void {
  noteUserInput(ptyId, true);
  void writeAppInput(ptyId, ESCAPE).catch(() => {});
}

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

function centreOf(el: Element): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/**
 * The gesture on a lamp and the bloom it opens. Spread `handlers` on the lamp
 * and render `element` beside it. A hold that moves past a few pixels is the
 * strip's drag, not a bloom; the press itself still reaches the tab.
 */
export function useLanternBloom(target: BloomTarget | null): {
  handlers: {
    onPointerDown: (e: PointerEvent<HTMLElement>) => void;
    onContextMenu: (e: MouseEvent<HTMLElement>) => void;
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
  };
  element: ReactNode;
} {
  const calm = useLanternCalm();
  const [open, setOpen] = useState<BloomOpen | null>(null);
  const [handoff, setHandoff] = useState(false);
  const hold = useRef<{ timer: number; x: number; y: number; release: () => void } | null>(null);
  const keyed = useRef(false);

  const cancel = useCallback(() => {
    if (!hold.current) return;
    window.clearTimeout(hold.current.timer);
    hold.current.release();
    hold.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const handlers = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (!target || e.button !== 0) return;
      cancel();
      const el = e.currentTarget;
      const start = { x: e.clientX, y: e.clientY };
      // The tab may capture the pointer for its drag, so the release and the
      // travel are watched on the window, not on the lamp.
      const onMove = (ev: globalThis.PointerEvent) => {
        if (bloomMoved(start, { x: ev.clientX, y: ev.clientY })) cancel();
      };
      window.addEventListener("pointerup", cancel, true);
      window.addEventListener("pointercancel", cancel, true);
      window.addEventListener("pointermove", onMove, true);
      const release = () => {
        window.removeEventListener("pointerup", cancel, true);
        window.removeEventListener("pointercancel", cancel, true);
        window.removeEventListener("pointermove", onMove, true);
      };
      const timer = window.setTimeout(() => {
        release();
        hold.current = null;
        const at = centreOf(el);
        setOpen({ ...at, form: calm ? "menu" : "petals" });
      }, BLOOM_HOLD_MS);
      hold.current = { timer, ...start, release };
    },
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      if (!target) return;
      // Ours, not the tab's own menu behind the lamp.
      e.preventDefault();
      e.stopPropagation();
      cancel();
      if (keyed.current) {
        keyed.current = false;
        return;
      }
      const at = centreOf(e.currentTarget);
      setOpen({ ...at, form: calm ? "menu" : "petals" });
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (!target || !isBloomKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      // A context-menu key also sends a contextmenu event: that one is ours.
      keyed.current = true;
      window.setTimeout(() => (keyed.current = false), 0);
      const rect = e.currentTarget.getBoundingClientRect();
      setOpen({ x: rect.left, y: rect.bottom + 4, form: "menu" });
    },
  };

  // Portaled, but React bubbles its events up the component tree: the lamp's
  // host (a tab, with its drag and its own menu) must not see a press inside
  // the bloom or the dialog. Keys pass on: the dialog's own handling and the
  // portal's Escape need them.
  const element = target ? (
    <span className="ln-bloom-host" onPointerDown={stop} onMouseDown={stop} onClick={stop} onDoubleClick={stop} onContextMenu={stop}>
      {open && (
        <BloomSurface
          target={target}
          open={open}
          onClose={() => setOpen(null)}
          onHandoff={() => {
            setOpen(null);
            setHandoff(true);
          }}
        />
      )}
      {handoff && (
        <CliHandoffDialog scope={target.scope} tab={target.tab} cwd={target.tab.cwd || target.cwd || ""} onClose={() => setHandoff(false)} />
      )}
    </span>
  ) : null;

  return { handlers, element };
}

/** How far the drawn petals reach from the centre. Layout sizes, so neither the
 *  opening animation nor its scale counts; a label's length does (the left
 *  petal is wider than the bloom's box in most languages). Right and bottom are
 *  at least the box, which the portal's own clamp keeps inside. */
function bloomReach(field: HTMLElement): BloomReach {
  const reach: BloomReach = { left: 0, right: BLOOM_HALF, top: 0, bottom: BLOOM_HALF };
  for (const petal of field.querySelectorAll<HTMLElement>(".ln-bloom-petal")) {
    const at = petalOffset(petal.dataset.bloom as BloomActionId, PETAL_RADIUS);
    const halfW = petal.offsetWidth / 2;
    const halfH = petal.offsetHeight / 2;
    reach.left = Math.max(reach.left, halfW - at.x);
    reach.right = Math.max(reach.right, halfW + at.x);
    reach.top = Math.max(reach.top, halfH - at.y);
    reach.bottom = Math.max(reach.bottom, halfH + at.y);
  }
  return reach;
}

/** The open bloom: petals around a 56 px lamp, or the menu rows. */
function BloomSurface({
  target,
  open,
  onClose,
  onHandoff,
}: {
  target: BloomTarget;
  open: BloomOpen;
  onClose: () => void;
  onHandoff: () => void;
}) {
  const t = useT();
  const ptyId = `${target.scope}:${target.tab.key}`;
  const working = useActivityStore((s) => !!s.busyByTab[ptyId] && s.busyKindByTab[ptyId] !== "shell");
  const actions = bloomActions({
    state: target.state,
    working: target.tab.kind === "shell" ? false : working,
    canHandoff: canContinueInAnotherCli(target.scope, target.tab),
  });
  const field = useRef<HTMLDivElement | null>(null);
  const [centre, setCentre] = useState({ x: open.x, y: open.y });
  // Before the first paint: the portal's clamp guards only the right and bottom
  // edges, and the bloom grows up and left of its lamp too.
  useLayoutEffect(() => {
    if (!field.current) return;
    setCentre(bloomCentre({ x: open.x, y: open.y }, bloomReach(field.current), { width: window.innerWidth, height: window.innerHeight }));
  }, [open.x, open.y]);
  const run = (id: BloomActionId) => {
    if (id === "continue") return onHandoff();
    onClose();
    if (id === "stop") interruptTab(ptyId);
    else jumpToRow(ptyId);
  };

  if (open.form === "menu") {
    return (
      <ContextMenuPortal x={open.x} y={open.y} onClose={onClose} className="tab-new-menu ln-bloom-menu">
        <div className="tab-new-menu-group-label">
          {target.label} <UntestedTag id="lantern.bloom" />
        </div>
        {actions.map(({ id, enabled }) => (
          <button key={id} type="button" className="tab-new-menu-item" data-bloom={id} disabled={!enabled} onClick={() => run(id)}>
            <span className="tab-new-menu-dot">{ICON[id]()}</span>
            {t(LABEL[id])}
          </button>
        ))}
      </ContextMenuPortal>
    );
  }

  return (
    <ContextMenuPortal x={centre.x - BLOOM_HALF} y={centre.y - BLOOM_HALF} onClose={onClose} className="ln-bloom">
      <div ref={field} className="ln-bloom-field" role="menu" aria-label={target.label}>
        <span className="ln-bloom-centre">
          <LanternLamp look={target.look} size={56} glyph={<TabLampGlyph kind={target.tab.kind} />} label={target.label} style={{ "--ln-lamp-bg": "var(--ln-surface-3)" } as CSSProperties} />
        </span>
        {actions.map(({ id, enabled }, index) => {
          const at = petalOffset(id, PETAL_RADIUS);
          return (
            <button
              key={id}
              type="button"
              role="menuitem"
              className="ln-bloom-petal"
              data-bloom={id}
              disabled={!enabled}
              autoFocus={index === 0 && enabled}
              style={{ "--ln-petal-x": `${at.x}px`, "--ln-petal-y": `${at.y}px`, "--ln-petal-i": index } as CSSProperties}
              onClick={() => run(id)}
            >
              {ICON[id]()}
              <span>{t(LABEL[id])}</span>
            </button>
          );
        })}
        <span className="ln-bloom-tag">
          <UntestedTag id="lantern.bloom" />
        </span>
      </div>
    </ContextMenuPortal>
  );
}
