import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useT } from "../../lib/i18n";
import type { ThreadHandoffInput, ThreadPair } from "../../lib/lantern/threads";
import type { TabMessage } from "../../lib/window/tabsMcp";
import type { TabEntry } from "../../stores/tabs";
import { formatAgo } from "../cockpit/cockpitFormat";
import { UntestedTag } from "../common/UntestedTag";

const GAP = 10;
const MARGIN = 8;
/** The newest messages the card quotes. */
const QUOTED = 2;

/**
 * What a thread joins, shown while the pointer is on its rail: the two tabs
 * with the way the messages went, how many and how long ago, the newest
 * messages as plain text (an agent wrote them) and the newest hand-off. The
 * tab hover card's frame (`project-pill-popup hover-card`), placed under the
 * rail at the pointer, clamped to the window, flipped above near the bottom.
 * Not interactive: it goes when the pointer leaves the rail.
 */
export function ThreadCard({
  scope,
  pair,
  tabs,
  messages,
  handoffs,
  hidden,
  anchorX,
  anchorY,
  now,
}: {
  scope: string;
  pair: ThreadPair;
  tabs: readonly TabEntry[];
  messages: readonly TabMessage[];
  handoffs: readonly ThreadHandoffInput[];
  /** The end scrolled out of its strip, if one is. */
  hidden?: string;
  anchorX: number;
  anchorY: number;
  now: number;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const tabOf = (pty: string) => tabs.find((tab) => `${scope}:${tab.key}` === pty);
  const nameOf = (pty: string) => tabOf(pty)?.label || t("lantern.threads.card.unnamed");
  const nameOfId = (id: string) => {
    const tab = tabs.find((entry) => entry.id === id);
    return tab ? nameOf(`${scope}:${tab.key}`) : t("lantern.threads.card.unnamed");
  };
  const ids = new Set([tabOf(pair.a)?.id, tabOf(pair.b)?.id].filter((id): id is string => !!id));
  const quoted = messages
    .filter((m) => m.fromTab !== m.toTab && ids.has(m.fromTab) && ids.has(m.toTab))
    .map((m) => ({ ...m, at: Date.parse(m.sentAt) }))
    .filter((m) => Number.isFinite(m.at))
    .sort((x, y) => y.at - x.at)
    .slice(0, QUOTED);
  const handoff = handoffs
    .filter((h) => (h.fromTab === pair.a && h.toTab === pair.b) || (h.fromTab === pair.b && h.toTab === pair.a))
    .reduce<ThreadHandoffInput | null>((newest, h) => (!newest || h.at > newest.at ? h : newest), null);

  const header = pair.toA && pair.toB
    ? t("lantern.threads.card.pairBoth", { a: nameOf(pair.a), b: nameOf(pair.b) })
    : pair.toA
      ? t("lantern.threads.card.pair", { from: nameOf(pair.b), to: nameOf(pair.a) })
      : t("lantern.threads.card.pair", { from: nameOf(pair.a), to: nameOf(pair.b) });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(MARGIN, Math.min(anchorX - width / 2, window.innerWidth - MARGIN - width));
    let top = anchorY + GAP;
    if (top + height > window.innerHeight - MARGIN) top = Math.max(MARGIN, anchorY - height - GAP);
    setPos({ left, top });
  }, [anchorX, anchorY, pair.key, pair.messages, quoted.length, handoff?.at]);

  return createPortal(
    <div
      ref={ref}
      className="project-pill-popup tab-popup hover-card ln-thread-card"
      role="tooltip"
      style={{ left: pos?.left ?? anchorX, top: pos?.top ?? anchorY, transform: "none", visibility: pos ? "visible" : "hidden" }}
    >
      <span className="hover-card-section">
        <span className="tab-popup-header">
          <span className="tab-popup-label">{header}</span>
          <UntestedTag id="lantern.threads" />
        </span>
        <span className="hover-card-chips">
          {pair.messages > 0 && (
            <span className="pill-popup-tag no-lamp">
              {pair.messages === 1 ? t("lantern.threads.card.messages.one") : t("lantern.threads.card.messages", { count: pair.messages })}
            </span>
          )}
          {pair.kind !== "message" && <span className="pill-popup-tag no-lamp">{t("lantern.threads.card.handoff")}</span>}
          <span className="tab-popup-meta">{t("lantern.threads.card.last", { ago: formatAgo(pair.lastAt, now) })}</span>
        </span>
        {hidden && <span className="tab-popup-meta">{t("lantern.threads.card.hidden", { tab: nameOf(hidden) })}</span>}
      </span>
      {(quoted.length > 0 || handoff) && (
        <span className="hover-card-section">
          <span className="hover-card-label">{t("lantern.threads.card.latest")}</span>
          {quoted.map((m) => (
            <span key={m.id} className="ln-thread-card-message">
              <span className="tab-popup-meta">
                {t("lantern.threads.card.message", { from: nameOfId(m.fromTab), to: nameOfId(m.toTab), ago: formatAgo(m.at, now) })}
              </span>
              {m.text && <span className="tab-popup-prompt">{m.text}</span>}
            </span>
          ))}
          {handoff && (
            <span className="tab-popup-meta">
              {t("lantern.threads.card.handoffLine", { from: nameOf(handoff.fromTab), to: nameOf(handoff.toTab), ago: formatAgo(handoff.at, now) })}
            </span>
          )}
        </span>
      )}
    </div>,
    document.body,
  );
}
