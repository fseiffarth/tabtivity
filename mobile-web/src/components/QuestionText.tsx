import { Fragment, useMemo } from "react";
import { webAddressParts } from "../terminal/answerMarkdown";

/**
 * An agent question's words — its question or an option's description — as
 * written (plain text, never markdown), its bare web addresses made the
 * chat's links (`webAddressParts`). The link opens nothing itself: a click or
 * Enter goes to the chat's own handler — the phone's `useChatLinks` sheet, the
 * desktop Chat's `openWebAt` — which names the address and asks first.
 * Shared by the phone's cards and the desktop Chat's (`className` adds the
 * desktop's `web-link` dress).
 */
export function QuestionText({ text, className = "md-link" }: { text: string; className?: string }) {
  const parts = useMemo(() => webAddressParts(text), [text]);
  return <>{parts.map((part, index) => typeof part === "string"
    ? <Fragment key={index}>{part}</Fragment>
    : <span key={index} className={className} data-href={part.url} title={part.url} role="link" tabIndex={0}>{part.shown}</span>)}</>;
}

/** Whether `target` is inside one of `QuestionText`'s links. An option row
 * holding one leaves that click to the chat's link handler rather than
 * answering with the row. */
export function onQuestionLink(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(".md-link[data-href]") !== null;
}
