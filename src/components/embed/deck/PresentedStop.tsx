/**
 * One stop of a running talk, as the room sees it: the slide at its build step,
 * or the animation that plays between two slides.
 *
 * Shared by the speaker's presenter (`DeckPresenter`) and the projector's
 * audience window (`DeckAudienceApp`), so the two screens cannot render the
 * same stop differently. The host supplies the `position: relative` stage
 * around it (`.presentation-host.deck-presenter-stage`) and anything layered on
 * top, such as the marker/laser overlay.
 *
 * Exactly one of the two windows owns an interstitial's advance: the presenter
 * passes `drivesAdvance` and an `onEnded` that steps the talk; the audience
 * window mirrors and passes neither (TODO V #95: both used to advance, and the
 * deck skipped the slide after every auto-advancing GIF).
 */

import { useRef } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { type Deck, type Stop, footerObject, slidePageBox } from "../../../lib/viewers/deck/model";
import type { TextMetrics } from "../../../lib/viewers/deck/fonts";
import type { DecodedGif } from "./gifPlayback";
import { gifKey } from "./deckAssets";
import { InterstitialView, PresentedSlide } from "./DeckSlideView";

export interface PresentedStopProps {
  deck: Deck;
  stop: Stop;
  doc: PDFDocumentProxy | null;
  metrics: TextMetrics | null;
  assets: ReadonlyMap<string, string>;
  /** Interstitial id → decoded clip, or `undefined` while it loads. */
  gifs: ReadonlyMap<string, DecodedGif>;
  /** True in the one window that steps the talk when a clip ends. */
  drivesAdvance?: boolean;
  onEnded?: () => void;
}

const noop = () => {};

/** The slide's 0-based position in the TALK and the talk's length: a skipped
 *  slide is not part of the count the speaker paces against (#106). */
export function talkPosition(deck: Deck, slideIndex: number): { pos: number; total: number } {
  const talk = deck.slides.filter((s) => !s.skip);
  const id = deck.slides[slideIndex]?.id;
  return { pos: talk.findIndex((s) => s.id === id), total: talk.length };
}

export function PresentedStop({
  deck,
  stop,
  doc,
  metrics,
  assets,
  gifs,
  drivesAdvance = false,
  onEnded = noop,
}: PresentedStopProps) {
  const slide = deck.slides[stop.slide];

  // The transition belongs to the slide being LEFT ("leaving this slide" in the
  // animate panel) and must be known during the render that first shows the new
  // one. A ref, not state: a state write lands one frame late, which is one
  // frame of un-transitioned slide.
  const prevSlideRef = useRef<number | null>(null);
  const transitionRef = useRef<string>("none");
  if (prevSlideRef.current !== stop.slide) {
    const from = prevSlideRef.current;
    transitionRef.current = from != null && deck.slides[from] ? deck.slides[from].transition : "none";
    prevSlideRef.current = stop.slide;
  }

  if (!slide) return null;

  if (stop.kind === "interstitial" && slide.after) {
    return (
      <InterstitialView
        gif={gifs.get(gifKey(slide.after))}
        fit={slide.after.fit}
        background={slide.after.background}
        advance={slide.after.advance}
        onEnded={onEnded}
        drivesAdvance={drivesAdvance}
      />
    );
  }

  const box = slidePageBox(deck, slide);
  const { pos, total } = talkPosition(deck, stop.slide);
  return (
    <PresentedSlide
      // Re-keying on the slide is what replays the entrance transition: a CSS
      // animation on a persistent element runs only once.
      key={slide.id}
      slide={slide}
      step={stop.kind === "slide" ? stop.step : 0}
      doc={doc}
      pageWidth={box.width}
      pageHeight={box.height}
      metrics={metrics}
      assets={assets}
      transition={transitionRef.current}
      footer={footerObject(deck, pos, total, box.height)}
    />
  );
}
