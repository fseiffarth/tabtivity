/**
 * The two things a *presented* deck paints: a slide letterboxed to its host, and
 * the GIF that plays between two slides.
 *
 * They live here rather than inside `DeckPresenter` because the dual-window
 * presenter renders them in **two** webviews — the audience window on the
 * projector and the presenter window's own preview — and the one thing the
 * audience must never see is the two displays disagreeing about what a slide
 * looks like. One component, rendered twice, cannot drift.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { type DeckObject, type Slide, clipPasses, clipTextColor, rotatedCorners, visibleAt } from "../../../lib/viewers/deck/model";
import type { TextMetrics } from "../../../lib/viewers/deck/fonts";
import { DeckObjectView } from "./DeckObjectView";
import { paintPage, warmPage } from "./pageCache";
import { type DecodedGif, type GifLive, playGif } from "./gifPlayback";
import { CLIP_PLAYING, type ClipControl, type ClipPosition } from "../../../lib/viewers/deck/clipControl";
import { useT } from "../../../lib/i18n";
import { INK_FRAME_ATTR } from "../../../lib/viewers/deck/ink";
import { basename } from "../../../lib/paths";

export interface PresentedSlideProps {
  slide: Slide;
  step: number;
  doc: PDFDocumentProxy | null;
  /**
   * The base PDF is still being read (`useSeededDeck`). Without it a missing
   * `doc` reads as "no plate" and the slide shows at once — an empty white page,
   * which in a speaker window looked like a broken talk until the PDF arrived.
   */
  plateLoading?: boolean;
  pageWidth: number;
  pageHeight: number;
  metrics: TextMetrics | null;
  assets: ReadonlyMap<string, string>;
  transition: string;
  /** Suppresses build entrances — a *preview* of the next slide should not
   *  animate every time the speaker steps a build on the current one. */
  still?: boolean;
  /** The deck-wide footer for this slide, or null. Synthesized by the caller
   *  from the theme (`model.footerObject`) rather than stored on the slide. */
  footer?: DeckObject | null;
  /**
   * Called once the slide is fit to show: its page is drawn (or there is no
   * plate to draw). Until then it stays invisible and its transition waits, so
   * the page it replaces is never swapped for an empty one (`PresentedStop`).
   */
  onReady?: () => void;
  /** Base pages to render ahead, at this slide's size, once it is drawn: the
   *  pages the talk can step to next (`pageCache.warmPage`). */
  warm?: readonly number[];
}

/**
 * The largest box of the page's shape that fits its host (`.deck-presenter-fit`),
 * in CSS pixels. A slide and the clip that plays after it are both sized by it,
 * so the picture does not change place or size when one hands over to the other.
 */
export function useFitBox(pageWidth: number, pageHeight: number) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const fit = () => {
      const aspect = pageWidth / pageHeight;
      let w = host.clientWidth;
      let h = w / aspect;
      if (h > host.clientHeight) {
        h = host.clientHeight;
        w = h * aspect;
      }
      setSize((p) => (Math.abs(p.w - w) < 0.5 && Math.abs(p.h - h) < 0.5 ? p : { w, h }));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    return () => ro.disconnect();
  }, [pageWidth, pageHeight]);
  return { hostRef, size };
}

/** One slide, letterboxed to its host, with only the objects built so far. */
export function PresentedSlide({
  slide,
  step,
  doc,
  plateLoading = false,
  pageWidth,
  pageHeight,
  metrics,
  assets,
  transition,
  still = false,
  footer = null,
  onReady,
  warm,
}: PresentedSlideProps) {
  const t = useT();
  const { hostRef, size } = useFitBox(pageWidth, pageHeight);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [painted, setPainted] = useState(false);
  const loading = !doc && plateLoading;
  const ready = painted || (!doc && !plateLoading);
  // Once shown, stay shown: a plate that arrives after the slide (the audience
  // window loads its own) must not hide it again and replay its entrance.
  const shownRef = useRef(false);
  if (ready) shownRef.current = true;
  const visible = shownRef.current;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  // A layout effect: a page already rendered (`pageCache`) is copied in before
  // the browser paints, so the slide never shows an empty canvas. A page that
  // must still render keeps the canvas's previous picture until it is done.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !doc || size.w <= 0) return;
    return paintPage(doc, slide.anchor.page, canvas, size.w, size.h, () => setPainted(true));
  }, [doc, slide.anchor.page, size.w, size.h]);

  useLayoutEffect(() => {
    if (ready) readyRef.current?.();
  }, [ready]);

  const warmKey = warm?.join(",") ?? "";
  useEffect(() => {
    if (!doc || !painted || size.w <= 0 || !warmKey) return;
    for (const p of warmKey.split(",")) warmPage(doc, Number(p), size.w, size.h);
  }, [doc, painted, size.w, size.h, warmKey]);

  const pointScale = size.w > 0 && pageWidth > 0 ? size.w / pageWidth : 1;

  return (
    <div className="deck-presenter-fit" ref={hostRef}>
      <div
        className={`deck-presenter-page${
          // Wipe is played by the page being left (`PresentedStop`), so the new
          // page itself only fades or pushes in.
          visible && !still && (transition === "fade" || transition === "push")
            ? ` deck-trans-${transition}`
            : ""
        }`}
        style={{ width: size.w, height: size.h, ...(visible ? {} : { visibility: "hidden" }) }}
        data-slide={slide.id}
        // The frame the mirrored laser/marker measure in (`deck/ink.ts`): the
        // slide itself, the one box both windows share. A `still` preview (the
        // speaker's "next slide") is not a slide anyone is pointing at.
        {...(still ? {} : { [INK_FRAME_ATTR]: "" })}
      >
        <canvas className="deck-stage-canvas" ref={canvasRef} />
        {loading && !visible && <div className="deck-presenter-page-loading">{t("deckPresenter.loadingSlides")}</div>}
        {footer && (
          <DeckObjectView
            obj={footer}
            pageW={size.w}
            pageH={size.h}
            pointScale={pointScale}
            metrics={metrics}
            selected={false}
          />
        )}
        {slide.objects.filter((o) => visibleAt(o, step)).map((o) => {
          const view = (
            <DeckObjectView
              obj={o}
              pageW={size.w}
              pageH={size.h}
              pointScale={pointScale}
              assetUrl={o.kind === "image" ? assets.get(o.src) : undefined}
              metrics={metrics}
              selected={false}
            />
          );
          const entering = !still && o.build && o.build.step === step && o.build.effect !== "none";
          if (!entering || !o.build) return <div key={o.id}>{view}</div>;
          const box = buildBox(o, size.w, size.h);
          return (
            <div
              key={o.id}
              className={`deck-build deck-build-${o.build.effect}${
                o.build.effect === "draw" && box.height > box.width ? " is-tall" : ""
              }`}
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
            >
              {/* The object positions itself on the page; this puts the page's
                  origin back under it inside the object-sized box. */}
              <div className="deck-build-page" style={{ left: -box.left, top: -box.top, width: size.w, height: size.h }}>
                {view}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The box a build entrance plays in: the object's rotated bounding box on the
 * page, in CSS pixels, with slack for strokes, arrowheads and text that sits
 * on the box edge.
 *
 * The entrance used to run on a wrapper with no box of its own (every object
 * is absolutely positioned), so `wipe`'s and `draw`'s `clip-path` clipped to a
 * zero-height strip and the object never showed — before, during or after the
 * entrance — and `scale` grew from the page's top edge rather than from the
 * object. Sized to the object, the clip reveals the object itself and the
 * scale is about its centre.
 */
function buildBox(o: DeckObject, pageW: number, pageH: number) {
  const corners = rotatedCorners(o, pageH > 0 ? pageW / pageH : 1);
  const xs = corners.map(([x]) => x * pageW);
  const ys = corners.map(([, y]) => y * pageH);
  const slack = Math.max(8, pageW * 0.02);
  const left = Math.min(...xs) - slack;
  const top = Math.min(...ys) - slack;
  return {
    left,
    top,
    width: Math.max(...xs) + slack - left,
    height: Math.max(...ys) + slack - top,
  };
}

export interface InterstitialViewProps {
  gif: DecodedGif | undefined;
  /** The clip's file, named on the card shown when it cannot play. */
  src: string;
  /** The file could not be read or is not a playable GIF (`useDeckGifs`). */
  failed?: boolean;
  fit: "contain" | "cover";
  background: string;
  advance: { on: "manual" } | { on: "end" } | { on: "end-after"; loops: number };
  /** `false`: a `manual` clip plays once and holds its last frame. */
  loop?: false;
  onEnded: () => void;
  /**
   * Whether **this** copy of the clip is allowed to advance the talk when it
   * ends. Exactly one must be, and it is the presenter window.
   *
   * Both windows decode and play the clip on their own rAF clock, so for an
   * `end`/`end-after` interstitial both reached `onEnded` — the presenter
   * advanced on its own clip, the audience's forwarded request arrived one IPC
   * hop later and advanced again, and the deck skipped the slide after every
   * auto-advancing GIF. Only in dual-window mode, so in front of a room it read
   * as "it sometimes jumps two" (TODO V #95). This is the same one-owner rule
   * `present.ts` already states for key-driven navigation, extended to
   * time-driven transitions; `NavAction.from` is the belt to this pair of braces.
   */
  drivesAdvance?: boolean;
  /** The speaker's pause/speed/restart (`clipControl`); a jump restarts a GIF. */
  control?: ClipControl;
  /** Every frame: where this copy is in its pass. */
  onPosition?: (p: ClipPosition) => void;
  /** Called once the clip has its picture to show: its first frame, or the
   *  card of a clip that cannot play (`PresentedStop` fades it in then). */
  onReady?: () => void;
}

/** The GIF that plays between two slides. */
export function InterstitialView({
  gif,
  src,
  failed = false,
  fit,
  background,
  advance,
  loop,
  onEnded,
  drivesAdvance = true,
  control = CLIP_PLAYING,
  onPosition,
  onReady,
}: InterstitialViewProps) {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  // Read by the player every tick, so a pause or a new speed never restarts it.
  const liveRef = useRef<GifLive>({ paused: control.paused, rate: control.rate, restart: control.seek?.n ?? 0 });
  liveRef.current.paused = control.paused;
  liveRef.current.rate = control.rate;
  liveRef.current.restart = control.seek?.n ?? 0;
  const positionRef = useRef(onPosition);
  positionRef.current = onPosition;
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const drivesRef = useRef(drivesAdvance);
  drivesRef.current = drivesAdvance;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const loops = clipPasses({ advance, loop });
  // Only an `end`/`end-after` clip ends its stop; `manual` waits for the speaker.
  const endsItself = advance.on !== "manual";

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !gif) return;
    // `manual` loops (or, `loop: false`, holds its last frame) until the speaker
    // advances — the right default for a clip you talk over. The others hand
    // the stop on after their passes.
    const stop = playGif(canvas, gif, {
      fit,
      background,
      // A mirroring copy keeps looping rather than freezing on its last frame:
      // the owner's advance is what ends this stop, and it may be a frame or two
      // behind. A still image on the projector while the speaker's clip runs on
      // is the more visible of the two failures.
      passes: drivesAdvance || !endsItself ? loops : Infinity,
      // Every pass is counted, looping or not: "advance after 3 loops" used to
      // loop forever, the end of a pass being reported only by a clip that
      // stopped there.
      onPassEnd: (n) => {
        if (endsItself && drivesRef.current && n >= loops) endedRef.current();
      },
      live: liveRef.current,
      onTick: (posMs, ended) => positionRef.current?.({ posMs, startMs: 0, endMs: gif.durationMs, ended }),
    });
    // `playGif` drew the first frame before it returned.
    readyRef.current?.();
    return stop;
  }, [gif, fit, background, loops, endsItself, drivesAdvance]);

  // The card of a clip that cannot play is its picture.
  const cannotPlay = failed && !gif;
  useEffect(() => {
    if (cannotPlay) readyRef.current?.();
  }, [cannotPlay]);

  // The talk never stops on a clip that cannot play (as `VideoInterstitialView`).
  useEffect(() => {
    if (!failed || !drivesAdvance || !endsItself) return;
    const id = window.setTimeout(() => endedRef.current(), GIF_FAIL_ADVANCE_MS);
    return () => window.clearTimeout(id);
  }, [failed, drivesAdvance, endsItself]);

  if (cannotPlay) {
    return (
      <div className="deck-presenter-fit deck-presenter-video-failed" style={{ background, color: clipTextColor(background) }}>
        <div className="deck-presenter-video-card">{basename(src)}</div>
      </div>
    );
  }
  if (!gif) {
    return (
      <div className="deck-presenter-fit deck-presenter-loading" style={{ background, color: clipTextColor(background) }}>
        {t("deckSlideView.loadingAnimation")}
      </div>
    );
  }
  return <canvas className="deck-presenter-gif" ref={canvasRef} />;
}

/** How long the card of a GIF that cannot play stays before an auto-advancing
 *  clip moves on. */
const GIF_FAIL_ADVANCE_MS = 3000;
