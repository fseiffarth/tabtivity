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
 * A page change is drawn OVER the page being left: that one stays up, beneath
 * (above, for `wipe`), until the new page is rendered and its transition has
 * played. Without it every change between two PDF pages flashed an empty page
 * while pdf.js rendered, and `fade` faded in from black rather than from the
 * previous page — so a Beamer frame revealed in steps, one page per step,
 * blinked where it should animate. With it, `none` is a clean cut (what the
 * two pages share does not move), `fade` a crossfade, `push` slides the new
 * page in over the old, and `wipe` uncovers it from the left.
 *
 * Exactly one of the two windows owns an interstitial's advance: the presenter
 * passes `drivesAdvance` and an `onEnded` that steps the talk; the audience
 * window mirrors and passes neither (TODO V #95: both used to advance, and the
 * deck skipped the slide after every auto-advancing GIF).
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  type Deck,
  type DeckObject,
  type Slide,
  type Stop,
  footerObject,
  isVideoInterstitial,
  sequence,
  slidePageBox,
} from "../../../lib/viewers/deck/model";
import type { TextMetrics } from "../../../lib/viewers/deck/fonts";
import type { DecodedGif } from "./gifPlayback";
import { gifKey } from "./deckAssets";
import { InterstitialView, PresentedSlide } from "./DeckSlideView";
import { VideoInterstitialView } from "./VideoInterstitialView";

export interface PresentedStopProps {
  deck: Deck;
  stop: Stop;
  doc: PDFDocumentProxy | null;
  /** The base PDF is still loading: the slide says so (`PresentedSlide`). */
  plateLoading?: boolean;
  metrics: TextMetrics | null;
  assets: ReadonlyMap<string, string>;
  /** Interstitial id → decoded clip, or `undefined` while it loads. */
  gifs: ReadonlyMap<string, DecodedGif>;
  /** GIF keys (`gifKey`) whose file could not be read or played. */
  failedGifs?: ReadonlySet<string>;
  /** Video interstitial key (`gifKey`) → blob URL, once loaded (`useDeckVideos`). */
  videos?: ReadonlyMap<string, string>;
  /** Video keys whose file could not be read. */
  failedVideos?: ReadonlySet<string>;
  /** The deck's sidecar path and scope: where a video that cannot play finds
   *  its saved poster still. */
  deckPath?: string;
  scope?: string | null;
  /**
   * Whether the clip on screen plays its sound for the room: the clip's own
   * `sound`, flipped by the speaker's live toggle (`presenterLogic.clipSound`).
   * Absent = the clip's own setting.
   */
  soundOn?: boolean;
  /** This window must not play the sound (the speaker window while an audience
   *  window is open: two copies would echo). */
  silent?: boolean;
  /** Whole seconds left of the video playing, as it changes (the owner's copy). */
  onClipProgress?: (leftS: number) => void;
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
  plateLoading = false,
  metrics,
  assets,
  gifs,
  failedGifs,
  videos,
  failedVideos,
  deckPath = "",
  scope = null,
  soundOn,
  silent = false,
  onClipProgress,
  drivesAdvance = false,
  onEnded = noop,
}: PresentedStopProps) {
  const slide = deck.slides[stop.slide];
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // The transition belongs to the slide being LEFT ("leaving this slide" in the
  // animate panel) and must be known during the render that first shows the new
  // one. Refs, not state: a state write lands one frame late, which is one
  // frame of un-transitioned slide — or, for the page being left, one frame of
  // nothing behind the new page.
  const prevSlideRef = useRef<number | null>(null);
  const outTimer = useRef<number | null>(null);
  const transitionRef = useRef<string>("none");
  /** What the last render showed, if it was a slide: the next change's
   *  outgoing page. */
  const shownRef = useRef<Shown | null>(null);
  /** The page being left, kept up until the new one is drawn and in. */
  const outgoingRef = useRef<Shown | null>(null);
  if (prevSlideRef.current !== stop.slide) {
    const left = shownRef.current;
    // Read the transition off the slide that was SHOWN, by id: after a re-seed
    // or a reorder the old index may name another slide.
    transitionRef.current = left
      ? (deck.slides.find((s) => s.id === left.slide.id)?.transition ?? left.slide.transition)
      : "none";
    if (left && left.slide.id !== slide?.id && left.ready) {
      // The page on screen becomes the one being left. A hand-over still
      // running for the page before it is over: its timer must not drop this
      // one (`dropOutgoing` checks identity too).
      if (outTimer.current != null) window.clearTimeout(outTimer.current);
      outTimer.current = null;
      outgoingRef.current = { ...left, going: false };
    } else if (left && !left.ready) {
      // Stepped on before the page in between was drawn (holding →): what is
      // on screen is still the page being left before it, so keep that one.
      const kept = outgoingRef.current;
      outgoingRef.current = kept && kept.slide.id !== slide?.id ? { ...kept, going: false } : null;
    } else {
      outgoingRef.current = null;
    }
    prevSlideRef.current = stop.slide;
  }

  // Pages the talk can step to from here, rendered ahead so a step finds its
  // page waiting (`pageCache`): the next and previous slides of the talk.
  const stops = useMemo(() => sequence(deck), [deck]);
  const warm = useMemo(() => {
    const at = stops.findIndex((s) => sameStop(s, stop));
    const pages: number[] = [];
    const add = (i: number) => {
      const s = stops[i];
      const p = s && s.kind === "slide" ? deck.slides[s.slide]?.anchor.page : undefined;
      if (p != null && p !== slide?.anchor.page && !pages.includes(p)) pages.push(p);
    };
    if (at >= 0) {
      for (let i = at + 1; i < stops.length && pages.length < 1; i += 1) add(i);
      for (let i = at - 1; i >= 0 && pages.length < 2; i -= 1) add(i);
    }
    return pages;
  }, [stops, stop, deck, slide?.anchor.page]);

  useEffect(
    () => () => {
      if (outTimer.current != null) window.clearTimeout(outTimer.current);
    },
    [],
  );
  /** Drop the page being left — only if it is still `expected`: a timer from
   *  an earlier hand-over must not take down the page that replaced it. */
  const dropOutgoing = useCallback((expected: Shown) => {
    if (outgoingRef.current !== expected) return;
    if (outTimer.current != null) window.clearTimeout(outTimer.current);
    outTimer.current = null;
    outgoingRef.current = null;
    rerender();
  }, []);
  // The new page is drawn: start the hand-over. A cut drops the old page in
  // the same frame; an effect keeps it until the effect is over.
  const incomingId = slide?.id;
  const onReady = useCallback(() => {
    if (shownRef.current && shownRef.current.slide.id === incomingId) shownRef.current.ready = true;
    const out = outgoingRef.current;
    if (!out) return;
    if (transitionRef.current === "none") {
      dropOutgoing(out);
      return;
    }
    out.going = true;
    rerender();
    if (outTimer.current != null) window.clearTimeout(outTimer.current);
    outTimer.current = window.setTimeout(() => dropOutgoing(out), HANDOVER_MS);
    // `incomingId`: a new slide is a new hand-over.
  }, [dropOutgoing, incomingId]);

  if (!slide) {
    shownRef.current = null;
    outgoingRef.current = null;
    return null;
  }

  if (stop.kind === "interstitial" && slide.after) {
    shownRef.current = null;
    outgoingRef.current = null;
    if (isVideoInterstitial(slide.after)) {
      const key = gifKey(slide.after);
      return (
        <VideoInterstitialView
          key={key}
          clip={slide.after}
          url={videos?.get(key)}
          failed={failedVideos?.has(key) ?? false}
          deckPath={deckPath}
          scope={scope}
          sound={!silent && (soundOn ?? slide.after.sound === true)}
          drivesAdvance={drivesAdvance}
          onEnded={onEnded}
          onProgress={onClipProgress}
        />
      );
    }
    const key = gifKey(slide.after);
    return (
      <InterstitialView
        key={key}
        gif={gifs.get(key)}
        src={slide.after.src}
        failed={failedGifs?.has(key) ?? false}
        fit={slide.after.fit}
        background={slide.after.background}
        advance={slide.after.advance}
        loop={slide.after.loop}
        onEnded={onEnded}
        drivesAdvance={drivesAdvance}
      />
    );
  }

  const box = slidePageBox(deck, slide);
  const { pos, total } = talkPosition(deck, stop.slide);
  const step = stop.kind === "slide" ? stop.step : 0;
  const footer = footerObject(deck, pos, total, box.height);
  // Same slide as the last render (a build step, a re-seed): it stays drawn.
  const wasReady = shownRef.current?.slide.id === slide.id && shownRef.current.ready;
  shownRef.current = { slide, step, width: box.width, height: box.height, footer, going: false, ready: wasReady };
  const out = outgoingRef.current;
  const trans = transitionRef.current;
  return (
    <div className="deck-stop-layers">
      {out && (
        <div
          key={`out-${out.slide.id}`}
          className={`deck-stop-out${trans === "wipe" ? " is-wipe" : ""}${out.going ? " is-going" : ""}`}
          aria-hidden
        >
          <div className="deck-stop-out-inner">
            <PresentedSlide
              slide={out.slide}
              step={out.step}
              doc={doc}
              pageWidth={out.width}
              pageHeight={out.height}
              metrics={metrics}
              assets={assets}
              transition="none"
              still
              footer={out.footer}
            />
          </div>
        </div>
      )}
      <PresentedSlide
        // Re-keying on the slide is what replays the entrance transition: a CSS
        // animation on a persistent element runs only once.
        key={slide.id}
        slide={slide}
        step={step}
        doc={doc}
        plateLoading={plateLoading}
        pageWidth={box.width}
        pageHeight={box.height}
        metrics={metrics}
        assets={assets}
        transition={trans}
        footer={footer}
        onReady={onReady}
        warm={warm}
      />
    </div>
  );
}

function sameStop(a: Stop, b: Stop): boolean {
  if (a.slide !== b.slide) return false;
  if (a.kind === "slide" && b.kind === "slide") return a.step === b.step;
  return a.kind === b.kind;
}

/** A slide as one render showed it — what the next change keeps up beneath
 *  the new page until it is in. */
interface Shown {
  slide: Slide;
  step: number;
  width: number;
  height: number;
  footer: DeckObject | null;
  /** The new page is drawn and the old one is on its way out (a `wipe` runs
   *  from this moment, not from the key press). */
  going: boolean;
  /** This slide's page was drawn (`onReady`). One that never was is not worth
   *  keeping up as the page being left: it is not what the room sees. */
  ready: boolean;
}

/** How long the page being left stays after the new one is drawn: the longest
 *  transition (`wipe`, 300 ms in `stats-deck.css`) and a frame or two. */
const HANDOVER_MS = 360;
