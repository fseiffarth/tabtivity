/**
 * A slide counter that a click turns into a field for a slide number: the
 * deck editor's toolbar and the speaker view's bar. The number is the slide's
 * place in the deck (the rail's and the overview's), Enter goes there, Esc or
 * a click away leaves it. Its keys stop at the field: digits, Enter and Esc
 * are slide keys on the editor's and the presenter's listeners.
 */

import { type ReactNode, useState } from "react";
import { useT } from "../../../lib/i18n";

export interface SlideNumberFieldProps {
  /** What the counter shows while not typing. */
  label: ReactNode;
  /** The slide on screen (1-based), what the field starts with. */
  current: number;
  count: number;
  /** Go to slide `index` (0-based), called only for a number in range. */
  onGo: (index: number) => void;
  /** The counter button's class; the field is `deck-goto-field` beside it. */
  className: string;
  /** Inside the counter, after the label (the untested pill). */
  children?: ReactNode;
}

export function SlideNumberField({ label, current, count, onGo, className, children }: SlideNumberFieldProps) {
  const t = useT();
  const [typed, setTyped] = useState<string | null>(null);
  if (typed === null) {
    return (
      <button
        className={className}
        disabled={count === 0}
        onClick={() => setTyped(String(current))}
        title={t("deckPresenter.gotoTitle")}
        aria-label={t("deckPresenter.gotoTitle")}
      >
        {label}
        {children}
      </button>
    );
  }
  const commit = () => {
    const n = Number(typed);
    setTyped(null);
    if (Number.isInteger(n) && n >= 1 && n <= count) onGo(n - 1);
  };
  return (
    <span className={`deck-goto-field ${className}`}>
      <input
        type="text"
        inputMode="numeric"
        autoFocus
        value={typed}
        size={Math.max(2, String(count).length)}
        aria-label={t("deckPresenter.gotoFieldAria")}
        onFocus={(e) => e.currentTarget.select()}
        // The presenter's bar keeps focus off its buttons; the field needs it.
        onMouseDown={(e) => e.stopPropagation()}
        onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 4))}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            e.preventDefault(); // else macOS: Esc leaves fullscreen
            setTyped(null);
          }
        }}
        onBlur={() => setTyped(null)}
      />
      <span>/ {count}</span>
    </span>
  );
}
