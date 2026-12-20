/**
 * Animate mode's ▶ Play: the current slide's animation, played on the stage.
 *
 * The Animate panel sets steps, effects and transitions, but its preview
 * slider shows still pictures; the motion itself was only visible by starting
 * a talk. This plays it where the author is working — the slide's build steps,
 * the rest of its Beamer frame (overlay pages, `model.overlayLeads`), the GIF
 * after it, and the transition into the next slide — through `PresentedStop`,
 * the very component the speaker and audience windows render, so the preview
 * cannot look different from the talk.
 *
 * Pure plan + a timer: `playPlan` (tested) picks the stops, the component
 * steps through them and calls `onDone` after the last one. Esc or Stop ends
 * it early.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { type Deck, type Stop, sequence, stopGroup } from "../../../lib/viewers/deck/model";
import { slideStopIndex } from "../../../lib/viewers/deck/present";
import type { TextMetrics } from "../../../lib/viewers/deck/fonts";
import type { DecodedGif } from "./gifPlayback";
import { PresentedStop } from "./PresentedStop";
import { useT } from "../../../lib/i18n";
import { StopIcon } from "../../common/icons/Icon";

/** How long each stop stays before the next: long enough for the slowest
 *  entrance (Draw, 420 ms) to finish and be seen. */
export const PLAY_STEP_MS = 1100;
/** A GIF that loops until the speaker advances gets this long in a preview. */
export const PLAY_GIF_MS = 3000;

/**
 * The stops ▶ Play runs for slide `slideIndex`: from its entry stop through its
 * builds and the rest of its Beamer frame (and the GIF after it), ending on
 * the next slide's entry stop so the transition into it plays. A slide kept
 * out of the talk (`skip`) plays its own builds only.
 */
export function playPlan(deck: Deck, slideIndex: number): Stop[] {
  const slide = deck.slides[slideIndex];
  if (!slide) return [];
  const all = sequence(deck);
  const start = slideStopIndex(all, slideIndex);
  if (start < 0) {
    const steps = slide.objects.reduce((m, o) => Math.max(m, o.build?.step ?? 0), 0);
    return Array.from({ length: steps + 1 }, (_, step) => ({ kind: "slide" as const, slide: slideIndex, step }));
  }
  const group = stopGroup(all[start]);
  const out: Stop[] = [];
  for (let i = start; i < all.length; i += 1) {
    const s = all[i];
    out.push(s);
    if (s.kind === "slide" && stopGroup(s) !== group) break;
  }
  return out;
}

export interface DeckAnimatePlayerProps {
  deck: Deck;
  slideIndex: number;
  doc: PDFDocumentProxy | null;
  metrics: TextMetrics | null;
  assets: ReadonlyMap<string, string>;
  gifs: ReadonlyMap<string, DecodedGif>;
  onDone: () => void;
}

export function DeckAnimatePlayer({ deck, slideIndex, doc, metrics, assets, gifs, onDone }: DeckAnimatePlayerProps) {
  const t = useT();
  // The plan is fixed when Play is pressed: an edit landing mid-preview (a
  // reload from disk) must not reshuffle what is playing.
  const [plan] = useState(() => playPlan(deck, slideIndex));
  const [at, setAt] = useState(0);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const stop = plan[at];
  const last = at >= plan.length - 1;

  const advance = useCallback(() => {
    if (last) doneRef.current();
    else setAt((i) => i + 1);
  }, [last]);

  useEffect(() => {
    if (!stop) {
      doneRef.current();
      return;
    }
    const gifAdvance = stop.kind === "interstitial" ? deck.slides[stop.slide]?.after?.advance : undefined;
    // A clip that ends by itself advances through `onEnded`; one that loops
    // until the speaker moves on gets a fixed slot here.
    if (gifAdvance && gifAdvance.on !== "manual") return;
    const id = window.setTimeout(advance, gifAdvance ? PLAY_GIF_MS : PLAY_STEP_MS);
    return () => window.clearTimeout(id);
  }, [stop, advance, deck.slides]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      doneRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  if (!stop) return null;
  return (
    <div className="deck-stage deck-anim-play">
      <div className="deck-presenter-stage deck-anim-play-stage">
        <PresentedStop
          deck={deck}
          stop={stop}
          doc={doc}
          metrics={metrics}
          assets={assets}
          gifs={gifs}
          drivesAdvance
          onEnded={advance}
        />
      </div>
      <div className="deck-anim-play-bar">
        <span>{t("deckAnimate.playingStep", { n: at + 1, total: plan.length })}</span>
        <button className="deck-inspector-btn" onClick={() => doneRef.current()} title={t("deckAnimate.stopTitle")}>
          <StopIcon /> {t("deckAnimate.stopBtn")}
        </button>
      </div>
    </div>
  );
}
