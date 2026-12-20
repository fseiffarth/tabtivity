/**
 * The speaker's column: where the talk is, the clock, a still preview of the
 * next slide, the notes, and the wall clock. With the audience on its own
 * screen this window IS the speaker's console, so the column is always shown.
 */

import type { ReactNode } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useT } from "../../../../lib/i18n";
import { type Deck, type Stop, isVideoInterstitial, slidePageBox } from "../../../../lib/viewers/deck/model";
import type { TextMetrics } from "../../../../lib/viewers/deck/fonts";
import { ErrorNote } from "../../../common/ErrorNote";
import { UntestedTag } from "../../../common/UntestedTag";
import { PresentedSlide } from "../DeckSlideView";
import { slideAnimations } from "./presenterLogic";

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
  /** The next press plays the GIF after this slide, not the next slide. */
  nextIsAnimation?: boolean;
  doc: PDFDocumentProxy | null;
  plateLoading?: boolean;
  metrics: TextMetrics | null;
  assets: ReadonlyMap<string, string>;
  notesSize: number;
  audienceOpen: boolean;
  /** On a video stop: whether its sound is on for the room, and the whole
   *  seconds left (null until the clip reports). */
  clip?: { soundOn: boolean; leftS: number | null };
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
  nextIsAnimation = false,
  doc,
  plateLoading = false,
  metrics,
  assets,
  notesSize,
  audienceOpen,
  clip,
  linkError,
  timer,
  wall,
}: PresenterNotesProps) {
  const t = useT();
  const slide = deck.slides[stop.slide];
  const nextSlide = next ? deck.slides[next.slide] : undefined;
  const nextBox = slidePageBox(deck, nextSlide);
  // The room sees motion the PDF cannot show: the speaker is told where it is,
  // so a clip is never a surprise on the projector (#deck GIF marks).
  const here = slide ? slideAnimations(slide) : { gifs: 0, after: null };
  const ahead = nextSlide ? slideAnimations(nextSlide) : { gifs: 0, after: null };
  const onClip = stop.kind === "interstitial";
  const marks: string[] = [];
  if (onClip && here.after) marks.push(t("deckPresenter.markPlaying", { name: here.after }));
  if (!onClip && here.gifs > 0) marks.push(t("deckPresenter.markGifsHere", { n: here.gifs }));
  if (nextIsAnimation && here.after) marks.push(t("deckPresenter.markClipNext", { name: here.after }));
  else if (!onClip && here.after) marks.push(t("deckPresenter.markClipAfter", { name: here.after }));
  return (
    <aside className="deck-presenter-notes" style={{ ["--deck-notes-size" as string]: `${notesSize}px` }}>
      <div className="deck-presenter-notes-head">
        <span>
          {t("deckPresenter.slideOfTotal", { pos, total })}
          {frameSteps > 1 && ` · ${t("deckPresenter.overlaySuffix", { n: frameStep, total: frameSteps })}`}
          {stop.kind === "slide" && stop.step > 0 && ` · ${t("deckPresenter.buildSuffix", { n: stop.step })}`}
          {stop.kind === "interstitial" && ` · ${t("deckPresenter.animationSuffix")}`}
          {clip && ` · ${clip.leftS != null ? `${t("deckPresenter.clipLeft", { s: clip.leftS })} · ` : ""}${t(clip.soundOn ? "deckPresenter.clipSoundOn" : "deckPresenter.clipSoundOff")}`}
        </span>
        {timer}
      </div>

      {marks.length > 0 && (
        <div className="deck-presenter-anim-marks">
          {marks.map((m) => (
            <span key={m} className="deck-presenter-anim-mark">
              {m}
            </span>
          ))}
          <UntestedTag id="deckPresenter.animMarks" />
        </div>
      )}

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
          <span className="deck-presenter-next-label">
            {nextIsAnimation
              ? t("deckPresenter.nextAnimationLabel", { n: next.n })
              : t("deckPresenter.nextSlideLabel", { n: next.n })}
          </span>
          <div className="deck-presenter-next-frame">
            {(nextIsAnimation || ahead.gifs > 0) && (
              <span className="deck-presenter-next-badge">
                {nextIsAnimation
                  ? t(slide?.after && isVideoInterstitial(slide.after) ? "deckPresenter.badgeVideo" : "deckPresenter.badgeClip")
                  : t("deckPresenter.badgeGif")}
              </span>
            )}
            <PresentedSlide
              key={`next-${nextSlide.id}`}
              slide={nextSlide}
              step={Number.MAX_SAFE_INTEGER}
              doc={doc}
              plateLoading={plateLoading}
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
            {nextIsAnimation
              ? t("deckPresenter.nextColonAnimation", { n: next.n })
              : t("deckPresenter.nextColonSlide", { n: next.n })}
          </>
        ) : (
          t("deckPresenter.lastSlide")
        )}
        {wall}
      </div>
    </aside>
  );
}
