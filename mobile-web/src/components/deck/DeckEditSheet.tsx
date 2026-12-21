import { useRef } from "react";
import { CloseIcon } from "../../glyphs";
import { useT } from "../../../../src/lib/i18n";
import { useBackLayer } from "../../backStack";
import { useModalFocus } from "../../modalFocus";
import { useKeyboardInset } from "../../markup/keyboardInset";

/**
 * One field in a sheet that rides up above the on-screen keyboard: a text
 * box's words. Every keystroke goes to the deck as it is typed (the editor
 * coalesces a burst into one undo step), so closing the sheet is just Done.
 */
export function DeckEditSheet({ title, value, onChange, onClose }: {
  title: string;
  value: string;
  onChange: (text: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  useBackLayer(onClose);
  const dialog = useRef<HTMLElement>(null);
  useModalFocus(dialog);
  const lift = useKeyboardInset(true);
  return <div className="sheet-backdrop" role="presentation" onClick={onClose} style={lift ? { paddingBottom: lift } : undefined}>
    <section ref={dialog} className="option-sheet deck-edit-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header>
        <button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button>
        <h2>{title}</h2>
        <span className="sheet-close" aria-hidden="true" />
      </header>
      <div className="markup-comment">
        <textarea autoFocus value={value} rows={5} aria-label={title} onChange={(event) => onChange(event.target.value)} />
        <div className="markup-pen-actions">
          <button onClick={onClose}>{t("mobile.markup.done")}</button>
        </div>
      </div>
    </section>
  </div>;
}
