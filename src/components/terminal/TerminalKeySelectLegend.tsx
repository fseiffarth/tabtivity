import { createPortal } from "react-dom";
import { useT } from "../../lib/i18n";
import { UntestedTag } from "../common/UntestedTag";

/** The keys of keyboard select (Ctrl+Shift+X), shown while it is on. */
export function TerminalKeySelectLegend({ host }: { host: HTMLElement }) {
  const t = useT();
  return createPortal(
    // The keyboard-steering legend's look, pinned inside the pane.
    <div className="steering-legend terminal-key-select" role="status">
      <span className="steering-legend-title">
        {t("terminal.keySelect.title")}
        <UntestedTag id="terminal.keySelect.title" />
      </span>
      <span className="steering-legend-item"><kbd>←↑↓→</kbd>{t("terminal.keySelect.move")}</span>
      <span className="steering-legend-item"><kbd>Shift</kbd><kbd>v</kbd>{t("terminal.keySelect.select")}</span>
      <span className="steering-legend-item"><kbd>V</kbd>{t("terminal.keySelect.lines")}</span>
      <span className="steering-legend-item"><kbd>Enter</kbd>{t("terminal.keySelect.copy")}</span>
      <span className="steering-legend-item"><kbd>Esc</kbd>{t("terminal.keySelect.leave")}</span>
    </div>,
    host,
  );
}
