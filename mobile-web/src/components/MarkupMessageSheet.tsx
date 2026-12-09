import { useRef } from "react";
import { CloseIcon } from "../glyphs";
import { useT } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { useBackLayer } from "../backStack";
import { useModalFocus } from "../modalFocus";
import { useKeyboardInset } from "../markup/keyboardInset";

/**
 * The message that goes with a round of marks (`docs/markup_usability_plan.md`
 * decision 9): one field in a sheet that rides up above the on-screen keyboard.
 * What is typed is kept as it is typed — closing the sheet keeps it, Clear
 * takes it away — and the view sends it with the next Submit
 * (`withMarkupMessage`).
 */
export function MessageSheet({ value, room, onChange, onClose }: {
  value: string;
  /** How many characters fit beside the instruction (`markupMessageRoom`). */
  room: number;
  onChange: (text: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  useBackLayer(onClose);
  const dialog = useRef<HTMLElement>(null);
  useModalFocus(dialog);
  const lift = useKeyboardInset(true);
  return <div className="sheet-backdrop" role="presentation" onClick={onClose} style={lift ? { paddingBottom: lift } : undefined}>
    <section ref={dialog} className="option-sheet markup-message-sheet" role="dialog" aria-modal="true" aria-label={t("markupMessage.label")} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header>
        <button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button>
        <h2>{t("markupMessage.label")}</h2>
        <span className="sheet-close" aria-hidden="true" />
      </header>
      <div className="markup-comment">
        <textarea autoFocus value={value} maxLength={room} rows={4} placeholder={t("markupMessage.placeholder")} aria-label={t("markupMessage.label")}
          onChange={(event) => onChange(event.target.value)} />
        <div className="markup-pen-actions">
          {isUntested("mobile.markup.message") && <span className="untested">{t("mobile.outbox.untested")}</span>}
          <button onClick={() => onChange("")} disabled={!value}>{t("markupMessage.clear")}</button>
          <button onClick={onClose}>{t("mobile.markup.done")}</button>
        </div>
      </div>
    </section>
  </div>;
}
