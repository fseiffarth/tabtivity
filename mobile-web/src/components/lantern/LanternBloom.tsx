import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { LanternLamp } from "../../../../src/components/lantern/LanternLamp";
import type { LanternLook } from "../../../../src/lib/lantern";
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { useBackLayer } from "../../backStack";
import { useModalFocus } from "../../modalFocus";
import { describeFailure } from "../../connection";
import { liftIntoView, useKeyboardInset } from "../../markup/keyboardInset";
import type { TranscriptEntry } from "../../api";
import { CloseIcon, OutboxIcon, PencilIcon } from "../../glyphs";
import { answerHtml, promptHtml } from "../../terminal/answerMarkdown";
import { CodeMarkdown } from "../CodeCopy";
import { OptionSheet } from "../OptionSheet";
import { BLOOM_PETAL, type BloomAction } from "./bloom";
import { orbitVector, turnKeys, useBloomChat, useBloomOrbit, type BloomFeed, type OrbitSlot } from "./bloomFeed";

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
 * chat in a card under it, opening on its latest turns and reading earlier
 * ones in as it is scrolled up (`bloomFeed`). Calm lists the files in its
 * sheet instead of the ring.
 *
 * `actions` may be empty: the chat header's lamp blooms even with nothing to
 * answer or stop, for the tab's name and files (`chatCard: false` there —
 * the reader is already in the chat).
 *
 * With `onReply` the chat card ends in a field: what is typed there goes to
 * the tab as a held prompt (`holdPrompt`), typed at its next idle point, and
 * the bloom stays open so the chat shows it arrive.
 *
 * With `onAnswer` the tab is asking a question: a held prompt would wait
 * behind it, so the card ends in a way to the question (the chat's dock)
 * instead of the field.
 */
export function LanternBloom({ look, glyph, label, title, tabId, agent = false, chatCard = true, actions, calm, busy = false, note, onAction, onReply, onAnswer, onClose }: {
  look: LanternLook;
  /** The tab's symbol in the lamp's core (`TabRowGlyph`). */
  glyph: ReactNode;
  /** The lamp's own name ("Claude, ch4 figures, asking"). */
  label: string;
  /** The tab's name, shown over the bloom. */
  title?: string;
  /** The tab whose files and chat the bloom shows. */
  tabId?: string;
  /** An agent tab: it has a chat and changes to read. */
  agent?: boolean;
  /** Show the chat under the bloom (an agent tab only). */
  chatCard?: boolean;
  actions: readonly BloomAction[];
  calm: boolean;
  /** An act is on its way: the petals wait. */
  busy?: boolean;
  /** Why the last act failed, said under the petals. */
  note?: string;
  onAction: (action: BloomAction) => void;
  /** Send typed words to the tab; the field is drawn only with it. */
  onReply?: (text: string) => Promise<void>;
  /** The tab is asking: go answer it where the phone answers. */
  onAnswer?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const withChat = agent && chatCard;
  const chat = useBloomChat(tabId, withChat);
  const orbit = useBloomOrbit(tabId, agent);
  if (calm) {
    const files = orbit.length > 0;
    return <OptionSheet
      title={title ?? label}
      note={note ? { text: note } : undefined}
      options={actions.map((action) => ({ key: action, label: t(ACTION_WORD[action]), current: false, disabled: busy }))}
      waiting=""
      busy={busy}
      onPick={(key) => onAction(key as BloomAction)}
      onClose={onClose}
    >
      {files && <ul className="ln-bloom-files" aria-label={t("lantern.phone.bloom.files")}>{orbit.map((slot) => <BloomFileRow key={slot.key} slot={slot} />)}</ul>}
      {!files && tabId && actions.length === 0 && !withChat && <p className="sheet-note">{t("lantern.phone.bloom.noFiles")}</p>}
      {withChat && <BloomChat feed={chat} name={title ?? label} onReply={onReply} onAnswer={onAnswer} />}
    </OptionSheet>;
  }
  return <BloomFan look={look} glyph={glyph} label={label} title={title} tabId={tabId} orbit={orbit} withChat={withChat} chat={chat} actions={actions} busy={busy} note={note} onAction={onAction} onReply={onReply} onAnswer={onAnswer} onClose={onClose} />;
}

function BloomFan({ look, glyph, label, title, tabId, orbit, withChat, chat, actions, busy, note, onAction, onReply, onAnswer, onClose }: {
  look: LanternLook;
  glyph: ReactNode;
  label: string;
  title?: string;
  tabId?: string;
  orbit: OrbitSlot[];
  withChat: boolean;
  chat: BloomFeed;
  actions: readonly BloomAction[];
  busy: boolean;
  note?: string;
  onAction: (action: BloomAction) => void;
  onReply?: (text: string) => Promise<void>;
  onAnswer?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDivElement>(null);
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
    {/* A tap beside the bloom, Back and Escape close it too; this is the one
        to see. */}
    <button type="button" className="ln-bloom-close" onClick={(event) => { event.stopPropagation(); onClose(); }} aria-label={t("common.close")} title={t("common.close")}><CloseIcon size="1em" /></button>
    {title && <h2 className="ln-bloom-name">{title}</h2>}
    <div ref={dialog} className="ln-bloom" data-orbit={tabId ? "" : undefined} role="dialog" aria-modal="true" aria-label={t("lantern.phone.bloom.title", { label })} onClick={(event) => event.stopPropagation()}>
      {orbit.length > 0 && <span className="ln-bloom-ring" aria-hidden="true" />}
      {orbit.length > 0 && <ul className="ln-bloom-orbit" aria-label={t("lantern.phone.bloom.files")}>
        {orbit.map((slot) => <OrbitChip key={slot.key} slot={slot} />)}
      </ul>}
      <span className="ln-bloom-lamp"><LanternLamp look={look} size={56} glyph={glyph} label={label} /></span>
      {actions.map((action) => <button
        key={action}
        type="button"
        className="ln-bloom-petal"
        data-at={BLOOM_PETAL[action]}
        data-action={action}
        disabled={busy}
        onClick={() => onAction(action)}
      >{t(ACTION_WORD[action])}</button>)}
      {(isUntested("lantern.phone.bloom") || isUntested("lantern.phone.bloomFeed") || isUntested("lantern.phone.bloomReply") || (withChat && isUntested("lantern.phone.bloomScroll")) || (actions.length === 0 && isUntested("lantern.phone.chatBloomIdle"))) && <span className="untested ln-bloom-untested">{t("mobile.newTab.untested")}</span>}
    </div>
    {note && <p className="ln-bloom-note" role="alert">{note}</p>}
    {withChat && <BloomChat feed={chat} name={title ?? label} onReply={onReply} onAnswer={onAnswer} />}
  </div>;
}

/** What a ring stop says aloud: "Changed ch4.tex", "3 more sent files". */
function slotWords(t: ReturnType<typeof useT>, slot: OrbitSlot): string {
  return slot.more !== undefined
    ? t(slot.from === "changed" ? "lantern.phone.bloom.moreChanged" : "lantern.phone.bloom.moreSent", { count: slot.more })
    : t(slot.from === "changed" ? "lantern.phone.bloom.changed" : "lantern.phone.bloom.sent", { name: slot.name ?? "" });
}

/** One stop on the ring: a file the tab changed or sent, or how many more. */
function OrbitChip({ slot }: { slot: OrbitSlot }) {
  const t = useT();
  const { x, y } = orbitVector(slot.angle);
  const Icon = slot.from === "changed" ? PencilIcon : OutboxIcon;
  const said = slotWords(t, slot);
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

/** Calm's line for a ring stop: the same file, as a row in the sheet. */
function BloomFileRow({ slot }: { slot: OrbitSlot }) {
  const t = useT();
  const Icon = slot.from === "changed" ? PencilIcon : OutboxIcon;
  return <li className="ln-bloom-files-row" data-from={slot.from}><Icon size="1em" /><span>{slotWords(t, slot)}</span></li>;
}

/** One turn's bubble, drawn again only when its own words change. */
const BloomTurn = memo(function BloomTurn({ kind, text }: Pick<TranscriptEntry, "kind" | "text">) {
  const html = useMemo(() => (kind === "prompt" ? promptHtml(text) : answerHtml(text)), [kind, text]);
  return <CodeMarkdown className="ln-bloom-turn transcript-md" data-kind={kind} html={html} />;
});

/** How near the top of what is read the next earlier turns are asked for. */
const EARLIER_REACH = 240;
/** How far from the newest turn still counts as standing on it. */
const NEWEST_SLACK = 24;

/** The chat, newest at the bottom and in view; scrolled up, it reads earlier
 *  turns in before the top is reached, and what is being read stays where it
 *  is. With `onReply` a field to answer in; with `onAnswer` (the tab asks) a
 *  way to the question in its place. */
function BloomChat({ feed, name, onReply, onAnswer }: { feed: BloomFeed; name: string; onReply?: (text: string) => Promise<void>; onAnswer?: () => void }) {
  const t = useT();
  const { turns, earlier, loading, loadEarlier } = feed;
  const list = useRef<HTMLDivElement>(null);
  const keys = useMemo(() => turnKeys(turns ?? []), [turns]);
  /** The bubble at the top of the view and where it stood; null while the
   *  view stands on the newest turn and follows it. */
  const anchor = useRef<{ bubble: HTMLElement; top: number } | null>(null);
  const reach = useCallback(() => {
    // No list yet: what was read holds no turn at all, only steps.
    if (!list.current || list.current.scrollTop < EARLIER_REACH) loadEarlier();
  }, [loadEarlier]);
  const onScroll = () => {
    const box = list.current;
    if (!box) return;
    const atNewest = box.scrollHeight - box.scrollTop - box.clientHeight <= NEWEST_SLACK;
    const bubble = atNewest ? undefined : Array.from(box.querySelectorAll<HTMLElement>(".ln-bloom-turn"))
      .find((turn) => turn.offsetTop + turn.offsetHeight > box.scrollTop);
    anchor.current = bubble ? { bubble, top: bubble.offsetTop - box.scrollTop } : null;
    reach();
  };
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    const held = anchor.current;
    if (!held) box.scrollTop = box.scrollHeight;
    else if (held.bubble.isConnected) box.scrollTop = held.bubble.offsetTop - held.top;
  }, [turns]);
  // Not only on a scroll: a read may bring too few turns to fill the card, or
  // only steps, and then there is nothing to scroll.
  useLayoutEffect(reach, [reach, turns]);
  return <section className="ln-bloom-chat" aria-label={t("lantern.phone.bloom.chat")} onClick={(event) => event.stopPropagation()}>
    {(turns === null || (turns.length === 0 && earlier)) && <p className="ln-bloom-chat-note" role="status">{t("lantern.phone.bloom.chatLoading")}</p>}
    {turns !== null && turns.length === 0 && !earlier && <p className="ln-bloom-chat-note">{t("lantern.phone.bloom.chatEmpty")}</p>}
    {turns !== null && turns.length > 0 && <div ref={list} className="ln-bloom-chat-list" onScroll={onScroll}>
      {/* Kept while there is more, so a read starting moves nothing. */}
      {earlier && <p className="ln-bloom-chat-earlier" role="status">{loading ? t("lantern.phone.bloom.chatLoading") : ""}</p>}
      {turns.map((turn, index) => <BloomTurn key={keys[index]} kind={turn.kind} text={turn.text} />)}
    </div>}
    {onAnswer
      ? <div className="ln-bloom-asking">
          <p>{t("lantern.phone.bloom.asking", { name })}{isUntested("lantern.phone.bloomAsking") && <span className="untested">{t("mobile.newTab.untested")}</span>}</p>
          <button type="button" onClick={onAnswer}>{t("lantern.phone.bloom.answerInChat")}</button>
        </div>
      : onReply && <BloomReply name={name} onReply={onReply} />}
  </section>;
}

/** The chat card's field: Enter (or the arrow) sends, Shift+Enter breaks the
 *  line. A failed send keeps the words. While it is typed in, the card rides
 *  up above the phone's keyboard. */
function BloomReply({ name, onReply }: { name: string; onReply: (text: string) => Promise<void> }) {
  const t = useT();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<{ text: string; error: boolean } | null>(null);
  const [typing, setTyping] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const lift = useKeyboardInset(typing);
  useLayoutEffect(() => {
    const box = form.current;
    if (typing && box) liftIntoView(box, box.closest<HTMLElement>(".ln-bloom-backdrop, .option-sheet"));
  }, [typing, lift]);
  const send = (event?: FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setSaid(null);
    onReply(text).then(
      () => {
        setDraft((now) => (now.trim() === text ? "" : now));
        setSaid({ text: t("lantern.phone.bloom.replySent"), error: false });
      },
      (reason: unknown) => setSaid({ text: t("lantern.phone.bloom.replyFailed", { reason: describeFailure(reason) }), error: true }),
    ).finally(() => setSending(false));
  };
  const words = t("lantern.phone.bloom.reply", { name });
  return <form ref={form} className="ln-bloom-reply" style={lift ? { marginBottom: lift } : undefined} onSubmit={send}>
    {said && <p className="ln-bloom-reply-note" data-error={said.error ? "" : undefined} role={said.error ? "alert" : "status"}>{said.text}</p>}
    <div className="ln-bloom-reply-row">
      <textarea
        rows={1}
        value={draft}
        maxLength={8000}
        placeholder={words}
        aria-label={words}
        enterKeyHint="send"
        onChange={(event) => { setDraft(event.target.value); if (said && !said.error) setSaid(null); }}
        onFocus={() => setTyping(true)}
        onBlur={() => setTyping(false)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          send();
        }}
      />
      <button type="submit" className="ln-bloom-reply-send" disabled={sending || !draft.trim()} aria-busy={sending || undefined} aria-label={t("mobile.question.typeSend")}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 4 16 8-16 8 3-8-3-8Z" /><path d="M7 12h13" /></svg>
      </button>
    </div>
    {isUntested("lantern.phone.bloomReply") && <span className="untested">{t("mobile.newTab.untested")}</span>}
  </form>;
}
