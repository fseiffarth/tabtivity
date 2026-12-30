import { useState } from "react";
import { createPortal } from "react-dom";

import { useT } from "../../lib/i18n";
import type { ThreadHandoffInput, ThreadPair } from "../../lib/lantern/threads";
import type { TabMessage } from "../../lib/window/tabsMcp";
import type { TabEntry } from "../../stores/tabs";
import { formatAgo, formatClock } from "../cockpit/cockpitFormat";
import { ChevronDownIcon, ChevronRightIcon } from "../common/icons/Icon";
import { UntestedTag } from "../common/UntestedTag";

const GAP = 10;
const MARGIN = 8;
const WIDTH = 380;
/** The card never grows past this; its message list scrolls. */
const MAX_HEIGHT = 480;
/** With less room than this under the rail, the roomier side is taken. */
const ENOUGH = 280;

/** Where the card sits: a fixed width and one fixed edge towards the rail, so
 *  unfolding a message grows it away from the pointer and never moves it. */
export function threadCardPlace(anchorX: number, anchorY: number, view: { width: number; height: number }) {
  const width = Math.min(WIDTH, view.width - 2 * MARGIN);
  const left = Math.max(MARGIN, Math.min(anchorX - width / 2, view.width - MARGIN - width));
  const below = view.height - anchorY - GAP - MARGIN;
  const above = anchorY - GAP - MARGIN;
  return below >= ENOUGH || below >= above
    ? { left, width, top: anchorY + GAP, maxHeight: Math.min(MAX_HEIGHT, below) }
    : { left, width, bottom: view.height - anchorY + GAP, maxHeight: Math.min(MAX_HEIGHT, above) };
}

/**
 * What a thread joins, opened by pointing at its rail: the two tabs with the
 * way the messages went, how many and how long ago, the newest hand-off, and
 * every message the mailbox still holds between the two, newest first. A
 * click on a message unfolds it: the whole text, the time, whether it was
 * read and what it answers. The text is plain (an agent wrote it). The tab
 * hover card's frame (`project-pill-popup hover-card`), but this one takes
 * the pointer: `LanternThreads` keeps it while the pointer is on the rail or
 * in here.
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
  onEnter,
  onLeave,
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
  onEnter: () => void;
  onLeave: () => void;
}) {
  const t = useT();
  const [openId, setOpenId] = useState<string | null>(null);
  const tabOf = (pty: string) => tabs.find((tab) => `${scope}:${tab.key}` === pty);
  const nameOf = (pty: string) => tabOf(pty)?.label || t("lantern.threads.card.unnamed");
  const nameOfId = (id: string) => {
    const tab = tabs.find((entry) => entry.id === id);
    return tab ? nameOf(`${scope}:${tab.key}`) : t("lantern.threads.card.unnamed");
  };
  const ids = new Set([tabOf(pair.a)?.id, tabOf(pair.b)?.id].filter((id): id is string => !!id));
  const listed = messages
    .filter((m) => m.fromTab !== m.toTab && ids.has(m.fromTab) && ids.has(m.toTab))
    .map((m) => ({ ...m, at: Date.parse(m.sentAt) }))
    .filter((m) => Number.isFinite(m.at))
    .sort((x, y) => y.at - x.at);
  const handoff = handoffs
    .filter((h) => (h.fromTab === pair.a && h.toTab === pair.b) || (h.fromTab === pair.b && h.toTab === pair.a))
    .reduce<ThreadHandoffInput | null>((newest, h) => (!newest || h.at > newest.at ? h : newest), null);

  const header = pair.toA && pair.toB
    ? t("lantern.threads.card.pairBoth", { a: nameOf(pair.a), b: nameOf(pair.b) })
    : pair.toA
      ? t("lantern.threads.card.pair", { from: nameOf(pair.b), to: nameOf(pair.a) })
      : t("lantern.threads.card.pair", { from: nameOf(pair.a), to: nameOf(pair.b) });

  return createPortal(
    <div
      className="project-pill-popup tab-popup hover-card ln-thread-card"
      role="group"
      aria-label={header}
      style={{ transform: "none", ...threadCardPlace(anchorX, anchorY, { width: window.innerWidth, height: window.innerHeight }) }}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
    >
      <div className="hover-card-section">
        <span className="tab-popup-header">
          <span className="tab-popup-label">{header}</span>
          <UntestedTag id="lantern.threads" />
        </span>
        <span className="hover-card-chips">
          {listed.length > 0 && (
            <span className="pill-popup-tag no-lamp">
              {listed.length === 1 ? t("lantern.threads.card.messages.one") : t("lantern.threads.card.messages", { count: listed.length })}
            </span>
          )}
          {pair.kind !== "message" && <span className="pill-popup-tag no-lamp">{t("lantern.threads.card.handoff")}</span>}
          <span className="tab-popup-meta">{t("lantern.threads.card.last", { ago: formatAgo(pair.lastAt, now) })}</span>
        </span>
        {hidden && <span className="tab-popup-meta">{t("lantern.threads.card.hidden", { tab: nameOf(hidden) })}</span>}
        {handoff && (
          <span className="tab-popup-meta">
            {t("lantern.threads.card.handoffLine", { from: nameOf(handoff.fromTab), to: nameOf(handoff.toTab), ago: formatAgo(handoff.at, now) })}
          </span>
        )}
      </div>
      {listed.length > 0 && (
        <div className="hover-card-section ln-thread-card-list">
          {listed.map((m) => {
            const open = m.id === openId;
            const answered = open && m.replyTo ? messages.find((other) => other.id === m.replyTo) : undefined;
            return (
              <div key={m.id} className="ln-thread-card-message" data-open={open ? "" : undefined}>
                <button
                  type="button"
                  className="ln-thread-card-row"
                  aria-expanded={open}
                  // The composer or terminal keeps the keyboard.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setOpenId(open ? null : m.id)}
                >
                  <span className="ln-thread-card-route">
                    {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                    <span className="tab-popup-meta">
                      {t("lantern.threads.card.message", { from: nameOfId(m.fromTab), to: nameOfId(m.toTab), ago: formatAgo(m.at, now) })}
                    </span>
                  </span>
                  {!open && m.text && <span className="tab-popup-prompt">{m.text}</span>}
                </button>
                {open && (
                  <div className="ln-thread-card-detail">
                    <span className="tab-popup-meta">
                      {formatClock(m.at)} · {t(m.read ? "tabsMcp.read" : "tabsMcp.unread")}
                    </span>
                    {answered?.text && (
                      <span className="tab-popup-meta ln-thread-card-reply">{t("lantern.threads.card.replyTo", { text: answered.text })}</span>
                    )}
                    {m.text && <p className="ln-thread-card-text">{m.text}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>,
    document.body,
  );
}
