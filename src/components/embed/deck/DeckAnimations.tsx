/**
 * Animate mode's "All animations": the whole talk's motion in one table, in
 * the stage's place. One row per slide — its build steps, the transition it
 * leaves with, and the clip that plays after it — so a deck's animations can
 * be read, set and moved without stepping through it slide by slide.
 *
 * It owns no deck state. A row click picks the slide (the Animate panel beside
 * the table then shows that slide's settings); Ctrl/Shift-click picks several,
 * and a transition set on one of them goes to all. A clip is the rail's own
 * row (`DeckRailClip`) and is dropped, dragged and moved by the rail's own
 * hook (`useRailClips`): the table is a second surface for the same gestures,
 * with its rows marked `RAIL_SLIDE_ATTR`.
 */

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type Deck,
  type Interstitial,
  type InterstitialAdvance,
  type Slide,
  type Transition,
  maxBuildStep,
} from "../../../lib/viewers/deck/model";
import { useT } from "../../../lib/i18n";
import { PlayIcon } from "../../common/icons/Icon";
import { DeckRailClip, RAIL_SLIDE_ATTR, useRailClips } from "./DeckRailClip";

export interface DeckAnimationsProps {
  deck: Deck;
  /** The slide the Animate panel shows. */
  slideIndex: number;
  /** A slide's place in its Beamer frame (step k of n), or null. */
  frameOf: (index: number) => { step: number; steps: number } | null;
  /** The slide's thumbnail, filling the cell it is put in. */
  thumb: (slide: Slide) => ReactNode;
  clipUnplayable: (clip: Interstitial) => boolean;
  /** False while the pane is hidden: the table takes no drops. */
  enabled: boolean;
  onSelectSlide: (index: number) => void;
  /** Set how these slides are left. One undo step. */
  onTransition: (slideIds: readonly string[], transition: Transition) => void;
  onClipAdvance: (slideId: string, advance: InterstitialAdvance) => void;
  onClipRemove: (slideId: string) => void;
  /** A GIF or video file dropped on the slide (absolute path). */
  onClipFile: (slideId: string, path: string) => void;
  onClipRefused: (path: string) => void;
  onClipMove: (fromId: string, toId: string) => void;
  /** Ask for a file for this slide's clip. */
  onPickClip: (slideId: string) => void;
  /** Play this slide's animation on the stage. */
  onPlay: (index: number) => void;
}

const TRANSITIONS: Array<{ id: Transition; key: "None" | "Fade" | "Push" | "Wipe" }> = [
  { id: "none", key: "None" },
  { id: "fade", key: "Fade" },
  { id: "push", key: "Push" },
  { id: "wipe", key: "Wipe" },
];

/** Animated GIFs placed on the slide itself (as the speaker view counts them). */
function gifsOn(slide: Slide): number {
  return slide.objects.filter((o) => o.kind === "image" && !o.hidden && /\.gif$/i.test(o.src)).length;
}

export function DeckAnimations({
  deck,
  slideIndex,
  frameOf,
  thumb,
  clipUnplayable,
  enabled,
  onSelectSlide,
  onTransition,
  onClipAdvance,
  onClipRemove,
  onClipFile,
  onClipRefused,
  onClipMove,
  onPickClip,
  onPlay,
}: DeckAnimationsProps) {
  const t = useT();
  const listRef = useRef<HTMLDivElement>(null);
  /** The rows picked for a change to several slides at once (slide ids). */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  /** Where a Shift-click's range starts. */
  const anchor = useRef<number | null>(null);
  const slides = deck.slides;

  const clips = useRailClips({
    railRef: listRef,
    enabled,
    onFile: onClipFile,
    onRefused: onClipRefused,
    onMove: onClipMove,
    onOpen: (slideId) => {
      const i = slides.findIndex((s) => s.id === slideId);
      if (i >= 0) pickRow(i, false, false);
    },
  });

  // The slide the panel shows stays in sight when the keys step to another one.
  const activeId = slides[slideIndex]?.id;
  useEffect(() => {
    const row = listRef.current?.querySelector<HTMLElement>(".deck-anims-row.active");
    row?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  const counts = useMemo(
    () => ({
      clips: slides.filter((s) => s.after).length,
      builds: slides.filter((s) => maxBuildStep(s) > 0).length,
      transitions: slides.filter((s) => s.transition !== "none").length,
    }),
    [slides],
  );

  function pickRow(i: number, toggle: boolean, range: boolean) {
    const id = slides[i]?.id;
    if (!id) return;
    if (range && anchor.current != null) {
      const [a, b] = anchor.current < i ? [anchor.current, i] : [i, anchor.current];
      setPicked(new Set(slides.slice(a, b + 1).map((s) => s.id)));
    } else if (toggle) {
      setPicked((cur) => {
        const next = new Set(cur);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      anchor.current = i;
    } else {
      setPicked(new Set([id]));
      anchor.current = i;
    }
    onSelectSlide(i);
  }

  /** The slides a change made on row `id` goes to: all picked ones when it is one of several. */
  const targets = (id: string): string[] =>
    picked.size > 1 && picked.has(id) ? slides.filter((s) => picked.has(s.id)).map((s) => s.id) : [id];

  const live = [...picked].filter((id) => slides.some((s) => s.id === id)).length;

  return (
    <div className="deck-stage deck-anims">
      <div className="deck-anims-head">
        <span className="deck-anims-summary">
          {t("deckAnims.summary", {
            slides: slides.length,
            clips: counts.clips,
            builds: counts.builds,
            transitions: counts.transitions,
          })}
        </span>
        {live > 1 && <span className="deck-anims-picked">{t("deckAnims.picked", { n: live })}</span>}
        <button
          className="deck-inspector-btn"
          onClick={() => setPicked(live === slides.length ? new Set() : new Set(slides.map((s) => s.id)))}
        >
          {live === slides.length && live > 0 ? t("deckAnims.selectNone") : t("deckAnims.selectAll")}
        </button>
      </div>
      <p className="deck-anims-hint">{t("deckAnims.hint")}</p>
      <div className="deck-anims-cols" aria-hidden>
        <span>{t("deckAnims.colSlide")}</span>
        <span>{t("deckAnims.colBuilds")}</span>
        <span>{t("deckAnims.colTransition")}</span>
        <span>{t("deckAnims.colClip")}</span>
      </div>
      <div className="deck-anims-list" ref={listRef} role="listbox" aria-multiselectable {...clips.railDropProps}>
        {slides.map((s, i) => {
          const steps = maxBuildStep(s);
          const gifs = gifsOn(s);
          const frame = frameOf(i);
          const after = s.after;
          const quiet = steps === 0 && gifs === 0 && s.transition === "none" && !after;
          return (
            <div
              key={s.id}
              className={`deck-anims-row${i === slideIndex ? " active" : ""}${picked.has(s.id) ? " picked" : ""}${
                s.skip ? " skipped" : ""
              }${quiet ? " quiet" : ""}${clips.dropTarget === s.id ? " clip-drop" : ""}`}
              {...{ [RAIL_SLIDE_ATTR]: s.id }}
              role="option"
              aria-selected={picked.has(s.id)}
              tabIndex={0}
              onClick={(e) => pickRow(i, e.ctrlKey || e.metaKey, e.shiftKey)}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  pickRow(i, e.ctrlKey || e.metaKey, e.shiftKey);
                }
              }}
            >
              <div className="deck-anims-slide">
                <div className="deck-anims-thumb" style={{ aspectRatio: `${deck.pageWidth} / ${deck.pageHeight}` }}>
                  {thumb(s)}
                </div>
                <div className="deck-anims-num">
                  <span>{i + 1}</span>
                  {frame && (
                    <span
                      className="deck-anims-frame"
                      title={t("deckView.frameStepTitle", { n: frame.step, total: frame.steps })}
                    >
                      {t("deckView.frameStepBadge", { n: frame.step, total: frame.steps })}
                    </span>
                  )}
                  {s.skip && <span className="deck-anims-skip">{t("deckAnims.skipped")}</span>}
                </div>
              </div>

              <div className="deck-anims-builds">
                {steps > 0 && <span className="deck-anims-chip">{t("deckAnims.steps", { n: steps })}</span>}
                {gifs > 0 && <span className="deck-anims-chip">{t("deckAnims.gifs", { n: gifs })}</span>}
                {steps === 0 && gifs === 0 && <span className="deck-anims-none">—</span>}
              </div>

              <div className="deck-anims-trans">
                <select
                  value={s.transition}
                  aria-label={t("deckAnimate.leavingLabel")}
                  title={t("deckAnimate.leavingLabel")}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => onTransition(targets(s.id), e.target.value as Transition)}
                >
                  {TRANSITIONS.map((tr) => (
                    <option key={tr.id} value={tr.id}>
                      {t(`deckAnimate.transition${tr.key}`)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="deck-anims-clip">
                {after ? (
                  <>
                    <DeckRailClip
                      clip={after}
                      active={i === slideIndex}
                      unplayable={clipUnplayable(after)}
                      dragDy={clips.drag?.fromId === s.id ? clips.drag.dy : null}
                      onPointerDown={(e) => clips.startDrag(e, s.id)}
                      onOpen={() => pickRow(i, false, false)}
                      onRemove={() => onClipRemove(s.id)}
                    />
                    <select
                      className="deck-anims-then"
                      value={after.advance.on}
                      aria-label={t("deckAnimate.thenLabel")}
                      title={t("deckAnimate.thenLabel")}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const on = e.target.value as InterstitialAdvance["on"];
                        onClipAdvance(s.id, on === "end-after" ? { on, loops: 2 } : { on });
                      }}
                    >
                      <option value="manual">{t("deckAnimate.thenManual")}</option>
                      <option value="end">{t("deckAnimate.thenEnd")}</option>
                      <option value="end-after">{t("deckAnimate.thenEndAfter")}</option>
                    </select>
                  </>
                ) : clips.dropTarget === s.id ? (
                  <span className="deck-anims-drop">
                    <PlayIcon /> {t("deckView.clipDropHere")}
                  </span>
                ) : (
                  <button
                    className="deck-anims-add"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPickClip(s.id);
                    }}
                  >
                    + {t("deckAnimate.addGifBtn")}
                  </button>
                )}
              </div>

              <button
                className="deck-anims-play"
                title={t("deckAnims.playTitle")}
                aria-label={t("deckAnims.playTitle")}
                disabled={quiet || !!s.skip}
                onClick={(e) => {
                  e.stopPropagation();
                  onPlay(i);
                }}
              >
                <PlayIcon />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
