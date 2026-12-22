import { useEffect, useState } from "react";
import { useT } from "../../lib/i18n";
import type { PromptOrigin } from "../../lib/agents/prompt/origin";
import { copyText } from "../../lib/terminal/copyText";
import { UntestedTag } from "../common/UntestedTag";
import { CheckIcon, CopyIcon, DesktopIcon, PencilIcon, PhoneIcon } from "../common/icons/Icon";

/** The small marks and buttons in a Chat turn's footer (`TerminalReaderView`). */

/** Copies an answer as its agent wrote it (Markdown). */
export function CopyAnswer({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = t(copied ? "mobile.focus.copied" : "terminal.reader.copyAnswer");
  return (
    <button type="button" className="terminal-reader-continue" onClick={() => { void copyText(text).then(() => setCopied(true), () => {}); }} title={label} aria-label={label}>
      {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
    </button>
  );
}

/** Where a prompt bubble was sent from (`lib/agents/prompt/origin`): a
 * desktop or a phone icon beside its time, the phone's name on hover. */
export function PromptOriginMark({ from, phone }: { from: PromptOrigin["from"]; phone?: string }) {
  const t = useT();
  const title = from === "desktop" ? t("terminal.reader.sentFromDesktop")
    : phone ? t("terminal.reader.sentFromPhone", { name: phone }) : t("terminal.reader.sentFromAPhone");
  return <>
    <span className="terminal-reader-origin" role="img" title={title} aria-label={title}>
      {from === "desktop" ? <DesktopIcon size={11} /> : <PhoneIcon size={11} />}
    </span>
    <UntestedTag id="terminal.reader.promptOrigin" />
  </>;
}

/** Puts a sent prompt back into the composer (`rewind/edit`). */
export function EditPromptButton({ onEdit }: { onEdit: () => void }) {
  const t = useT();
  return (
    <button type="button" className="terminal-reader-continue" onClick={onEdit} title={t("terminal.reader.edit.button")} aria-label={t("terminal.reader.edit.button")}>
      <PencilIcon size={12} />
    </button>
  );
}

/** Over the composer while an earlier message is edited in it. */
export function EditingMessageBar({ rewinding, onCancel }: { rewinding: boolean; onCancel: () => void }) {
  const t = useT();
  return (
    <div className="terminal-reader-waiting" role="status">
      {t(rewinding ? "terminal.reader.edit.rewinding" : "terminal.reader.edit.bar")}{" "}
      <UntestedTag id="terminal.reader.edit" />{" "}
      <button type="button" className="terminal-reader-stop" disabled={rewinding} onClick={onCancel}>{t("mobile.composer.editCancel")}</button>
    </div>
  );
}
