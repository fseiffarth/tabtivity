/**
 * The speaker's column: where the talk is, the clock, a still preview of the
 * next slide, the notes, and the wall clock. With the audience on its own
 * screen this window IS the speaker's console, so the column is always shown.
 */

import type { ReactNode } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useT } from "../../../../lib/i18n";
import { type Deck, type Stop, slidePageBox } from "../../../../lib/viewers/deck/model";
import type { TextMetrics } from "../../../../lib/viewers/deck/fonts";
import { ErrorNote } from "../../../common/ErrorNote";
import { PresentedSlide } from "../DeckSlideView";

export interface PresenterNotesProps {
  deck: Deck;
  stop: Stop;
  /** 1-based place in the talk and the talk's length, in frames. */
  pos: number;
  total: number;
  /** The page's 1-based step within its Beamer frame and the frame's page
   *  count (`model.talkFrame`); 1 of 1 outside an overlay run. */
  frameStep?: number;
  frameSteps?: number;
  /** The next different slide and its 1-based place in the talk. */
  next: { slide: number; n: number } | null;
  doc: PDFDocumentProxy | null;
  metrics: TextMetrics | null;
  assets: ReadonlyMap<string, string>;
  notesSize: number;
  audienceOpen: boolean;
  linkError: string | null;
  /** The talk timer and its buttons (`TalkTimer`). */
  timer: ReactNode;
  /** The wall clock (`WallClock`). */
  wall: ReactNode;
}

export function PresenterNotes({
  deck,
  stop,
  pos,
  total,
  frameStep = 1,
  frameSteps = 1,
  next,
  doc,
  metrics,
  assets,
  notesSize,
  audienceOpen,
  linkError,
  timer,
  wall,
}: PresenterNotesProps) {
  const t = useT();
  const slide = deck.slides[stop.slide];
  const nextSlide = next ? deck.slides[next.slide] : undefined;
  const nextBox = slidePageBox(deck, nextSlide);
  return (
    <aside className="deck-presenter-notes" style={{ ["--deck-notes-size" as string]: `${notesSize}px` }}>
      <div className="deck-presenter-notes-head">
        <span>
          {t("deckPresenter.slideOfTotal", { pos, total })}
          {frameSteps > 1 && ` · ${t("deckPresenter.overlaySuffix", { n: frameStep, total: frameSteps })}`}
          {stop.kind === "slide" && stop.step > 0 && ` · ${t("deckPresenter.buildSuffix", { n: stop.step })}`}
          {stop.kind === "interstitial" && ` · ${t("deckPresenter.animationSuffix")}`}
        </span>
        {timer}
      </div>

      {audienceOpen && (
        <div className="deck-presenter-audience-note">
          {t("deckPresenter.audienceNotePre")} <kbd>D</kbd> {t("deckPresenter.audienceNotePost")}
        </div>
      )}
      {linkError && <ErrorNote className="deck-presenter-audience-note is-error" error={linkError} />}

      {/* Still: a preview that re-ran its build entrances on every step of the
          CURRENT slide would flicker in the speaker's eye all talk long. */}
      {next && nextSlide && (
        <div className="deck-presenter-next-preview">
          <span className="deck-presenter-next-label">{t("deckPresenter.nextSlideLabel", { n: next.n })}</span>
          <div className="deck-presenter-next-frame">
            <PresentedSlide
              key={`next-${nextSlide.id}`}
              slide={nextSlide}
              step={Number.MAX_SAFE_INTEGER}
              doc={doc}
              pageWidth={nextBox.width}
              pageHeight={nextBox.height}
              metrics={metrics}
              assets={assets}
              transition="none"
              still
            />
          </div>
        </div>
      )}

      <div className="deck-presenter-notes-body">
        {slide?.notes.trim() ? slide.notes : <em>{t("deckPresenter.noNotes")}</em>}
      </div>

      <div className="deck-presenter-next">
        {next ? (
          <>
            {t("deckPresenter.nextColonSlide", { n: next.n })}
            {nextSlide?.after && ` ${t("deckPresenter.animationFollows")}`}
          </>
        ) : (
          t("deckPresenter.lastSlide")
        )}
        {wall}
      </div>
    </aside>
  );
}
