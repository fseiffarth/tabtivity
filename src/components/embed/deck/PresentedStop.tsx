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
 * A clip is handed over the same way, always as a crossfade: it plays in the
 * slide's own box (`useFitBox`), fades in over the slide before it once its
 * first frame is there, and stays up beneath the next slide until that one is
 * drawn. It used to cut in over the whole stage, with the stage's black between
 * it and the slides on either side. `clipFrame` puts the speaker's frame and
 * tag around it; the room's copy is bare.
 *
 * Exactly one of the two windows owns an interstitial's advance: the presenter
 * passes `drivesAdvance` and an `onEnded` that steps the talk; the audience
 * window mirrors and passes neither (TODO V #95: both used to advance, and the
 * deck skipped the slide after every auto-advancing GIF).
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  type Deck,
  type DeckObject,
  type Interstitial,
  type Slide,
  type Stop,
  footerObject,
  isVideoInterstitial,
  sequence,
  slidePageBox,
} from "../../../lib/viewers/deck/model";
import type { TextMetrics } from "../../../lib/viewers/deck/fonts";
import type { ClipControl, ClipPosition } from "../../../lib/viewers/deck/clipControl";
import type { DecodedGif } from "./gifPlayback";
import { gifKey } from "./deckAssets";
import { InterstitialView, PresentedSlide, useFitBox } from "./DeckSlideView";
import { warmPage } from "./pageCache";
import { VideoInterstitialView } from "./VideoInterstitialView";
import { PlayIcon } from "../../common/icons/Icon";
import { useT } from "../../../lib/i18n";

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
  /** The speaker's pause/speed/jump for the clip on screen (`clipControl`). */
  clipControl?: ClipControl;
  /** Every frame of a clip: where this window's copy is. */
  onClipPosition?: (p: ClipPosition) => void;
  /** True in the one window that steps the talk when a clip ends. */
  drivesAdvance?: boolean;
  onEnded?: () => void;
  /** Draw the frame and the "Animation" tag around a clip: the speaker's view
   *  and the editor's ▶ Play, never the room's. */
  clipFrame?: boolean;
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
  clipControl,
  onClipPosition,
  drivesAdvance = false,
  onEnded = noop,
  clipFrame = false,
}: PresentedStopProps) {
  const slide = deck.slides[stop.slide];
  const clip = stop.kind === "interstitial" ? slide?.after : undefined;
  /** What this stop shows: the slide, or the clip after it. */
  const viewId = !slide ? null : clip ? `c:${slide.id}:${gifKey(clip)}` : `s:${slide.id}`;
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  // The transition belongs to the slide being LEFT ("leaving this slide" in the
  // animate panel) and must be known during the render that first shows the new
  // one. Refs, not state: a state write lands one frame late, which is one
  // frame of un-transitioned slide — or, for the page being left, one frame of
  // nothing behind the new page.
  const prevViewRef = useRef<string | null>(null);
  const outTimer = useRef<number | null>(null);
  const transitionRef = useRef<string>("none");
  /** What the last render showed: the next change's outgoing view. */
  const shownRef = useRef<Shown | null>(null);
  /** The view being left, kept up until the new one is drawn and in. */
  const outgoingRef = useRef<Shown | null>(null);
  if (prevViewRef.current !== viewId) {
    const left = shownRef.current;
    if (!left) transitionRef.current = "none";
    // Into a clip and out of one is always a crossfade.
    else if (left.kind === "clip" || clip) transitionRef.current = "fade";
    // Read the transition off the slide that was SHOWN, by id: after a re-seed
    // or a reorder the old index may name another slide.
    else transitionRef.current = deck.slides.find((s) => s.id === left.slide.id)?.transition ?? left.slide.transition;
    if (left && left.id !== viewId && left.ready) {
      // The view on screen becomes the one being left. A hand-over still
      // running for the view before it is over: its timer must not drop this
      // one (`dropOutgoing` checks identity too).
      if (outTimer.current != null) window.clearTimeout(outTimer.current);
      outTimer.current = null;
      outgoingRef.current = { ...left, going: false };
    } else if (left && !left.ready) {
      // Stepped on before the view in between was drawn (holding →): what is
      // on screen is still the one being left before it, so keep that one.
      const kept = outgoingRef.current;
      outgoingRef.current = kept && kept.id !== viewId ? { ...kept, going: false } : null;
    } else {
      outgoingRef.current = null;
    }
    prevViewRef.current = viewId;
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
  // The new view is drawn: start the hand-over. A cut drops the old page in
  // the same frame; an effect keeps it until the effect is over.
  const onReady = useCallback(() => {
    if (shownRef.current && shownRef.current.id === viewId) shownRef.current.ready = true;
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
    // `viewId`: a new view is a new hand-over.
  }, [dropOutgoing, viewId]);

  if (!slide || !viewId) {
    shownRef.current = null;
    outgoingRef.current = null;
    return null;
  }

  const box = slidePageBox(deck, slide);
  // Same view as the last render (a build step, a re-seed): it stays drawn.
  const wasReady = shownRef.current?.id === viewId && shownRef.current.ready;
  const base = { id: viewId, slide, width: box.width, height: box.height, going: false, ready: wasReady };
  let shown: Shown;
  if (clip) {
    shown = { ...base, kind: "clip", clip };
  } else {
    const { pos, total } = talkPosition(deck, stop.slide);
    shown = {
      ...base,
      kind: "slide",
      step: stop.kind === "slide" ? stop.step : 0,
      footer: footerObject(deck, pos, total, box.height),
    };
  }
  shownRef.current = shown;
  const out = outgoingRef.current;
  const trans = transitionRef.current;
  // The clip on screen: the one playing, or the one the next slide fades in
  // over. One element with one key in both roles, so leaving it does not
  // restart it; the layers keep their order, so it is never moved in the DOM
  // either (a moved <video> stops).
  const clipView = shown.kind === "clip" ? shown : out?.kind === "clip" ? out : null;
  const live = shown.kind === "clip";
  return (
    <div className="deck-stop-layers">
      {out?.kind === "slide" && (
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
      {clipView && (
        <ClipLayer
          key={`clip-${clipView.id}`}
          clip={clipView.clip}
          width={clipView.width}
          height={clipView.height}
          live={live}
          framed={clipFrame}
          doc={doc}
          warm={warm}
          gif={gifs.get(gifKey(clipView.clip))}
          gifFailed={failedGifs?.has(gifKey(clipView.clip)) ?? false}
          videoUrl={videos?.get(gifKey(clipView.clip))}
          videoFailed={failedVideos?.has(gifKey(clipView.clip)) ?? false}
          deckPath={deckPath}
          scope={scope}
          // A clip being left is silent and steps nothing.
          sound={live && !silent && (soundOn ?? clipView.clip.sound === true)}
          drivesAdvance={drivesAdvance}
          onEnded={live ? onEnded : noop}
          onProgress={live ? onClipProgress : undefined}
          control={clipControl}
          onPosition={live ? onClipPosition : undefined}
          onIn={live ? onReady : noop}
        />
      )}
      {shown.kind === "slide" && (
        <PresentedSlide
          // Re-keying on the slide is what replays the entrance transition: a CSS
          // animation on a persistent element runs only once.
          key={slide.id}
          slide={slide}
          step={shown.step}
          doc={doc}
          plateLoading={plateLoading}
          pageWidth={box.width}
          pageHeight={box.height}
          metrics={metrics}
          assets={assets}
          transition={trans}
          footer={shown.footer}
          onReady={onReady}
          warm={warm}
        />
      )}
    </div>
  );
}

interface ClipLayerProps {
  clip: Interstitial;
  /** The page box of the slide the clip follows, in PDF points. */
  width: number;
  height: number;
  /** False while the next slide fades in over it. */
  live: boolean;
  framed: boolean;
  /** The base PDF and the pages the talk can step to from the clip: rendered
   *  ahead while it plays, so the slide after it is there when it ends. */
  doc: PDFDocumentProxy | null;
  warm: readonly number[];
  gif: DecodedGif | undefined;
  gifFailed: boolean;
  videoUrl: string | undefined;
  videoFailed: boolean;
  deckPath: string;
  scope: string | null;
  sound: boolean;
  drivesAdvance: boolean;
  onEnded: () => void;
  onProgress?: (leftS: number) => void;
  control?: ClipControl;
  onPosition?: (p: ClipPosition) => void;
  /** The clip is on screen (its hand-over can start). */
  onIn: () => void;
}

/**
 * The clip in the slide's box. It stays invisible over the slide being left
 * until it has a picture (`onReady`), or for `CLIP_GRACE_MS` when the file is
 * still loading: then its "Loading…" card comes in instead, so a press is never
 * left without an answer.
 */
function ClipLayer({
  clip,
  width,
  height,
  live,
  framed,
  doc,
  warm,
  gif,
  gifFailed,
  videoUrl,
  videoFailed,
  deckPath,
  scope,
  sound,
  drivesAdvance,
  onEnded,
  onProgress,
  control,
  onPosition,
  onIn,
}: ClipLayerProps) {
  const t = useT();
  const { hostRef, size } = useFitBox(width, height);
  const [ready, setReady] = useState(false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setLate(true), CLIP_GRACE_MS);
    return () => window.clearTimeout(id);
  }, []);
  const onReady = useCallback(() => setReady(true), []);
  const isIn = ready || late;
  const inRef = useRef(onIn);
  inRef.current = onIn;
  useLayoutEffect(() => {
    if (isIn) inRef.current();
  }, [isIn]);

  const warmKey = warm.join(",");
  useEffect(() => {
    if (!doc || !live || size.w <= 0 || !warmKey) return;
    for (const p of warmKey.split(",")) warmPage(doc, Number(p), size.w, size.h);
  }, [doc, live, size.w, size.h, warmKey]);

  return (
    <div className={`deck-clip-layer${live ? "" : " is-out"}`} aria-hidden={live ? undefined : true}>
      <div className="deck-presenter-fit" ref={hostRef}>
        <div
          className={`deck-clip-box${isIn ? " is-in" : ""}${framed ? " is-framed" : ""}`}
          style={{ width: size.w, height: size.h }}
        >
          <div className="deck-clip-inner">
            {isVideoInterstitial(clip) ? (
              <VideoInterstitialView
                clip={clip}
                url={videoUrl}
                failed={videoFailed}
                deckPath={deckPath}
                scope={scope}
                sound={sound}
                drivesAdvance={drivesAdvance}
                onEnded={onEnded}
                onProgress={onProgress}
                control={control}
                onPosition={onPosition}
                onReady={onReady}
              />
            ) : (
              <InterstitialView
                gif={gif}
                src={clip.src}
                failed={gifFailed}
                fit={clip.fit}
                background={clip.background}
                advance={clip.advance}
                loop={clip.loop}
                onEnded={onEnded}
                drivesAdvance={drivesAdvance}
                control={control}
                onPosition={onPosition}
                onReady={onReady}
              />
            )}
          </div>
          {framed && (
            <span className="deck-clip-tag">
              <PlayIcon /> {t("deckPresenter.clipTag")}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function sameStop(a: Stop, b: Stop): boolean {
  if (a.slide !== b.slide) return false;
  if (a.kind === "slide" && b.kind === "slide") return a.step === b.step;
  return a.kind === b.kind;
}

/** A view as one render showed it — what the next change keeps up beneath the
 *  new one until it is in. */
interface ShownBase {
  /** `viewId`: the slide, or the clip after it. */
  id: string;
  /** The slide shown, or the one the clip follows. */
  slide: Slide;
  /** Its page box, in PDF points. */
  width: number;
  height: number;
  /** The new view is drawn and the old one is on its way out (a `wipe` runs
   *  from this moment, not from the key press). */
  going: boolean;
  /** This view was drawn (`onReady`). One that never was is not worth keeping
   *  up as the one being left: it is not what the room sees. */
  ready: boolean;
}
interface ShownSlide extends ShownBase {
  kind: "slide";
  step: number;
  footer: DeckObject | null;
}
interface ShownClip extends ShownBase {
  kind: "clip";
  clip: Interstitial;
}
type Shown = ShownSlide | ShownClip;

/** How long the view being left stays after the new one is drawn: the longest
 *  transition (`wipe`, 300 ms in `stats-deck.css`) and a frame or two. */
const HANDOVER_MS = 360;
/** How long a clip may take to show its first frame before it comes in anyway. */
const CLIP_GRACE_MS = 350;
