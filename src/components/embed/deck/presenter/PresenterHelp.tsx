/**
 * The shortcut list (`?`). Escape closes it as one more layer; a click outside
 * the card closes it too. It does not hold the keys: the talk can be stepped
 * with it open.
 */

import { type TranslationKey, useT } from "../../../../lib/i18n";
import { UntestedTag } from "../../../common/UntestedTag";

/** [keys, what they do], in the order a speaker reaches for them. */
const ROWS: ReadonlyArray<readonly [TranslationKey, TranslationKey]> = [
  ["deckPresenter.helpNextKeys", "deckPresenter.helpNext"],
  ["deckPresenter.helpPrevKeys", "deckPresenter.helpPrev"],
  ["deckPresenter.helpSlideKeys", "deckPresenter.helpSlide"],
  ["deckPresenter.helpEndsKeys", "deckPresenter.helpEnds"],
  ["deckPresenter.helpGotoKeys", "deckPresenter.helpGoto"],
  ["deckPresenter.helpBlankKeys", "deckPresenter.helpBlank"],
  ["deckPresenter.helpGridKeys", "deckPresenter.helpGrid"],
  ["deckPresenter.helpNotesKeys", "deckPresenter.helpNotes"],
  ["deckPresenter.helpAudienceKeys", "deckPresenter.helpAudience"],
  ["deckPresenter.helpSwapKeys", "deckPresenter.helpSwap"],
  ["deckPresenter.helpSoundKeys", "deckPresenter.helpSound"],
  ["deckPresenter.helpClipKeys", "deckPresenter.helpClip"],
  ["deckPresenter.helpClipRestartKeys", "deckPresenter.helpClipRestart"],
  ["deckPresenter.helpClipJumpKeys", "deckPresenter.helpClipJump"],
  ["deckPresenter.helpClipSpeedKeys", "deckPresenter.helpClipSpeed"],
  ["deckPresenter.helpHelpKeys", "deckPresenter.helpHelp"],
  ["deckPresenter.helpEscapeKeys", "deckPresenter.helpEscape"],
];

export function PresenterHelp({ onClose }: { onClose: () => void }) {
  const t = useT();
  return (
    <div className="deck-presenter-help" onClick={onClose}>
      <div
        className="deck-presenter-help-card"
        role="dialog"
        aria-label={t("deckPresenter.shortcutsAria")}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="deck-presenter-help-head">
          {t("deckPresenter.shortcutsHeading")}
          <UntestedTag id="deckPresenter.shortcutsHeading" />
        </div>
        <dl>
          {ROWS.map(([keys, what]) => (
            <div key={what} className="deck-presenter-help-row">
              <dt>
                <kbd>{t(keys)}</kbd>
              </dt>
              <dd>{t(what)}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
