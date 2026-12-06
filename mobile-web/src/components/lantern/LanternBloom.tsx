import { useEffect, useRef } from "react";
import { LanternLamp } from "../../../../src/components/lantern/LanternLamp";
import type { LanternLook } from "../../../../src/lib/lantern";
import { useT, type TranslationKey } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import { useBackLayer } from "../../backStack";
import { useModalFocus } from "../../modalFocus";
import { OptionSheet } from "../OptionSheet";
import { BLOOM_PETAL, type BloomAction } from "./bloom";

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
 */
export function LanternBloom({ look, label, actions, calm, busy = false, note, onAction, onClose }: {
  look: LanternLook;
  /** The lamp's own name ("Claude, ch4 figures, asking"). */
  label: string;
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
  if (calm) {
    return <OptionSheet
      title={label}
      note={note ? { text: note } : undefined}
      options={actions.map((action) => ({ key: action, label: t(ACTION_WORD[action]), current: false, disabled: busy }))}
      waiting=""
      busy={busy}
      onPick={(key) => onAction(key as BloomAction)}
      onClose={onClose}
    />;
  }
  return <BloomFan look={look} label={label} actions={actions} busy={busy} note={note} onAction={onAction} onClose={onClose} />;
}

function BloomFan({ look, label, actions, busy, note, onAction, onClose }: {
  look: LanternLook;
  label: string;
  actions: readonly BloomAction[];
  busy: boolean;
  note?: string;
  onAction: (action: BloomAction) => void;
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
    <div ref={dialog} className="ln-bloom" role="dialog" aria-modal="true" aria-label={t("lantern.phone.bloom.title", { label })} onClick={(event) => event.stopPropagation()}>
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
      {isUntested("lantern.phone.bloom") && <span className="untested ln-bloom-untested">{t("mobile.newTab.untested")}</span>}
    </div>
    {note && <p className="ln-bloom-note" role="alert">{note}</p>}
  </div>;
}
