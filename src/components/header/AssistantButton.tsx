import { toggleAssistant } from "../../stores/assistantView";
import { useViewShown } from "../../stores/rootOverlay";
import { useViewEnabled } from "../../lib/cockpit/viewGates";
import { useT } from "../../lib/i18n";
import { UntestedTag } from "../common/UntestedTag";
import { AssistantGlyph } from "./HeaderGlyphs";

/**
 * The header's Tabby button, built as `AgentsButton`: one click opens the
 * cockpit window on Tabby's view, a second click while it is shown closes the
 * window, as the Open Tabby chord does (`toggleAssistant`). Gone while the
 * experimental switch is off. No badge and no work of its own.
 */
export function AssistantButton() {
  const t = useT();
  const enabled = useViewEnabled("assistant");
  const shown = useViewShown("assistant");
  if (!enabled) return null;
  const label = t("assistant.button");
  return (
    <div className="global-apps-menu assistant-indicator no-drag">
      <button
        type="button"
        className="global-apps-menu-btn assistant-indicator-btn"
        title={label}
        aria-label={label}
        aria-pressed={shown}
        onClick={toggleAssistant}
      >
        <AssistantGlyph className="assistant-indicator-icon" />
      </button>
      <UntestedTag id="assistant.headerButton" />
    </div>
  );
}
