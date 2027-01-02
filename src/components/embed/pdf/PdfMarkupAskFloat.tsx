/**
 * The agent's open questions over the marked view: a small card at the top
 * right of the pages, the picture or the model that comes up by itself when a
 * `markup_ask` arrives (`usePdfMarkup` `asksFloat`), while the agent panel is
 * closed. It holds the questions only; the round, the ticks and the notes wait
 * in the panel. It lies over the view instead of beside it, so a question
 * never moves the page under a stroke. × or Escape puts it away: the questions
 * stay open in the agent panel, and the next new one brings it back.
 */
import { useT } from "../../../lib/i18n";
import { CloseIcon } from "../../common/icons/Icon";
import { UntestedTag } from "../../common/UntestedTag";
import { PdfMarkupQuestions } from "./PdfMarkupQuestions";
import type { PdfMarkup } from "./usePdfMarkup";

export function PdfMarkupAskFloat({ markup, pinned }: {
  markup: PdfMarkup;
  /** The questions with a pin on a page (`pinKey`). */
  pinned: ReadonlySet<string>;
}) {
  const t = useT();
  if (!markup.asksFloat) return null;
  return (
    // No width of its own in the viewer's row: the card hangs off it, so it
    // stands left of the marks list when that is open.
    <div className="file-viewer-pdf-markup-ask-slot">
      <aside className="project-pill-popup file-viewer-pdf-markup-ask" aria-label={t("pdfMarkup.questions.title")}>
        <div className="file-viewer-pdf-markup-panel-head">
          <span className="file-viewer-pdf-markup-panel-title" role="status">
            {t("pdfMarkup.questions.title")} <UntestedTag id="desktop.markup.askFloat" />
          </span>
          <button
            type="button"
            className="file-viewer-zoom-btn"
            onClick={markup.putAsksAway}
            title={t("pdfMarkup.questions.putAway")}
            aria-label={t("pdfMarkup.questions.putAway")}
          >
            <CloseIcon />
          </button>
        </div>
        <PdfMarkupQuestions questions={markup.questions} pinned={pinned} />
      </aside>
    </div>
  );
}
