import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { LanternLamp } from "../../../../src/components/lantern/LanternLamp";
import type { LanternLook } from "../../../../src/lib/lantern";
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { useBackLayer } from "../../backStack";
import { useModalFocus } from "../../modalFocus";
import type { TranscriptEntry } from "../../api";
import { OutboxIcon, PencilIcon } from "../../glyphs";
import { answerHtml, promptHtml } from "../../terminal/answerMarkdown";
import { OptionSheet } from "../OptionSheet";
import { BLOOM_PETAL, type BloomAction } from "./bloom";
import { orbitVector, useBloomChat, useBloomOrbit, type OrbitSlot } from "./bloomFeed";

const ACTION_WORD: Record<BloomAction, TranslationKey> = {
  answer: "lantern.phone.bloom.answer",
  open: "lantern.phone.bloom.open",
  stop: "lantern.phone.bloom.stop",
  continue: "lantern.phone.bloom.continue",
};

/**
 * The lamp's bloom (plan C3, concept §3.3): the lamp at 56 px with its petals
 * — Answer at 12, Open at 3, Stop at 6, Continue at 9 — each only where the
 * phone offers it (`bloomActions`). Calm draws the same rows, in the same
 * order, as the phone's ordinary option sheet, with no fan.
 *
 * With `tabId` the bloom also reads its tab: the tab's name over it, the files
 * it changed (right) and sent (left) on a ring around the lamp, and the
 * chat's last turns in a card under it (`bloomFeed`).
 */
export function LanternBloom({ look, label, title, tabId, agent = false, actions, calm, busy = false, note, onAction, onClose }: {
  look: LanternLook;
  /** The lamp's own name ("Claude, ch4 figures, asking"). */
  label: string;
  /** The tab's name, shown over the bloom. */
  title?: string;
  /** The tab whose files and chat the bloom shows. */
  tabId?: string;
  /** An agent tab: it has a chat and changes to read. */
  agent?: boolean;
  actions: readonly BloomAction[];
  calm: boolean;
  /** An act is on its way: the petals wait. */
  busy?: boolean;
  /** Why the last act failed, said under the petals. */
  note?: string;
  onAction: (action: BloomAction) => void;
  onClose: () => void;
}) {
  const t = useT();
  const chat = useBloomChat(tabId, agent);
  if (calm) {
    return <OptionSheet
      title={title ?? label}
      note={note ? { text: note } : undefined}
      options={actions.map((action) => ({ key: action, label: t(ACTION_WORD[action]), current: false, disabled: busy }))}
      waiting=""
      busy={busy}
      onPick={(key) => onAction(key as BloomAction)}
      onClose={onClose}
    >{agent && <BloomChat entries={chat} />}</OptionSheet>;
  }
  return <BloomFan look={look} label={label} title={title} tabId={tabId} agent={agent} chat={chat} actions={actions} busy={busy} note={note} onAction={onAction} onClose={onClose} />;
}

function BloomFan({ look, label, title, tabId, agent, chat, actions, busy, note, onAction, onClose }: {
  look: LanternLook;
  label: string;
  title?: string;
  tabId?: string;
  agent: boolean;
  chat: TranscriptEntry[] | null;
  actions: readonly BloomAction[];
  busy: boolean;
  note?: string;
  onAction: (action: BloomAction) => void;
  onClose: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDivElement>(null);
  const orbit = useBloomOrbit(tabId, agent);
  useBackLayer(onClose);
  useModalFocus(dialog);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A key keyboard steering swallowed is not this one's to act on.
      if (event.defaultPrevented) return;
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="ln-bloom-backdrop" role="presentation" onClick={onClose}>
    {title && <h2 className="ln-bloom-name">{title}</h2>}
    <div ref={dialog} className="ln-bloom" data-orbit={tabId ? "" : undefined} role="dialog" aria-modal="true" aria-label={t("lantern.phone.bloom.title", { label })} onClick={(event) => event.stopPropagation()}>
      {orbit.length > 0 && <span className="ln-bloom-ring" aria-hidden="true" />}
      {orbit.length > 0 && <ul className="ln-bloom-orbit" aria-label={t("lantern.phone.bloom.files")}>
        {orbit.map((slot) => <OrbitChip key={slot.key} slot={slot} />)}
      </ul>}
      <span className="ln-bloom-lamp"><LanternLamp look={look} size={56} label={label} /></span>
      {actions.map((action) => <button
        key={action}
        type="button"
        className="ln-bloom-petal"
        data-at={BLOOM_PETAL[action]}
        data-action={action}
        disabled={busy}
        onClick={() => onAction(action)}
      >{t(ACTION_WORD[action])}</button>)}
      {(isUntested("lantern.phone.bloom") || isUntested("lantern.phone.bloomFeed")) &&<span className="untested ln-bloom-untested">{t("mobile.newTab.untested")}</span>}
    </div>
    {note && <p className="ln-bloom-note" role="alert">{note}</p>}
    {agent && <BloomChat entries={chat} />}
  </div>;
}

/** One stop on the ring: a file the tab changed or sent, or how many more. */
function OrbitChip({ slot }: { slot: OrbitSlot }) {
  const t = useT();
  const { x, y } = orbitVector(slot.angle);
  const Icon = slot.from === "changed" ? PencilIcon : OutboxIcon;
  const said = slot.more !== undefined
    ? t(slot.from === "changed" ? "lantern.phone.bloom.moreChanged" : "lantern.phone.bloom.moreSent", { count: slot.more })
    : t(slot.from === "changed" ? "lantern.phone.bloom.changed" : "lantern.phone.bloom.sent", { name: slot.name ?? "" });
  return <li
    className="ln-bloom-file"
    data-from={slot.from}
    style={{ "--ln-dx": x, "--ln-dy": y } as CSSProperties}
    aria-label={said}
    title={said}
  >
    <Icon size="1em" />
    <span aria-hidden="true">{slot.more !== undefined ? t("lantern.phone.bloom.more", { count: slot.more }) : slot.name}</span>
  </li>;
}

/** The chat's last turns, read-only, newest at the bottom and in view. */
function BloomChat({ entries }: { entries: TranscriptEntry[] | null }) {
  const t = useT();
  const list = useRef<HTMLDivElement>(null);
  const turns = useMemo(() => (entries ?? []).map((entry, index) => ({
    key: `${index}:${entry.at ?? ""}`,
    kind: entry.kind,
    html: entry.kind === "prompt" ? promptHtml(entry.text) : answerHtml(entry.text),
  })), [entries]);
  useLayoutEffect(() => {
    const box = list.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [turns]);
  return <section className="ln-bloom-chat" aria-label={t("lantern.phone.bloom.chat")} onClick={(event) => event.stopPropagation()}>
    {entries === null && <p className="ln-bloom-chat-note" role="status">{t("lantern.phone.bloom.chatLoading")}</p>}
    {entries !== null && turns.length === 0 && <p className="ln-bloom-chat-note">{t("lantern.phone.bloom.chatEmpty")}</p>}
    {turns.length > 0 && <div ref={list} className="ln-bloom-chat-list">
      {turns.map((turn) => <div key={turn.key} className="ln-bloom-turn transcript-md" data-kind={turn.kind} dangerouslySetInnerHTML={{ __html: turn.html }} />)}
    </div>}
  </section>;
}
