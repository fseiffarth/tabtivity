import type { InternalViewer } from "../../lib/viewers/fileUtils";
import type { TabKind } from "../../stores/tabs";

/**
 * The symbol in a desktop tab lamp's core, per tab kind: a sparkle for an
 * agent (any CLI), a chip for a local model, a prompt for a shell, a screen on
 * its stand for a deck (an `embed` tab in the `tabdeck` viewer). Drawn on a
 * 12 grid for the 12 px core; sized by `.ln-lamp-glyph` and inked by the
 * lamp. The phone's lamps draw it too (`mobile-web` `LampButton.tsx`
 * `TabRowGlyph`).
 */
export function TabLampGlyph({ kind, viewer }: { kind: TabKind; viewer?: InternalViewer }) {
  if (kind === "embed" && viewer === "tabdeck") {
    return (
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M1 2h10M2 2v5.5h8V2M6 7.5V10M4 11l2-1 2 1" />
      </svg>
    );
  }
  if (kind === "shell") {
    return (
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M2.5 3.5 5.5 6l-3 2.5M7 9h3" />
      </svg>
    );
  }
  if (kind === "local_agent") {
    return (
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" aria-hidden="true" focusable="false">
        <rect x="3" y="3" width="6" height="6" rx="1" />
        <path d="M5 1v1.5M7 1v1.5M5 9.5V11M7 9.5V11M1 5h1.5M1 7h1.5M9.5 5H11M9.5 7H11" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M6 1c.5 3 1.9 4.4 5 5-3.1.6-4.5 2-5 5-.5-3-1.9-4.4-5-5 3.1-.6 4.5-2 5-5z" />
    </svg>
  );
}
