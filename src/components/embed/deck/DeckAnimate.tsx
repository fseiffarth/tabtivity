/**
 * Animate mode — deliberately a *separate* mode from design, as the feature was
 * specified: the design canvas never touches animation, and this panel never
 * moves anything.
 *
 * Two orthogonal axes live here, and the distinction is worth keeping straight:
 *
 * **Builds** reveal objects *within* a slide. Each object gets a step (0 =
 * visible on entry) and an effect. `Stagger` assigns consecutive steps to the
 * selection in paint order, which is the one-click "reveal this list a line at a
 * time" the list-style model exists to make cheap.
 *
 * **Interstitials** are the headline: a GIF or a video that plays *between* this
 * slide and the next, occupying its own stop in the presentation. A TeX-generated PDF
 * cannot carry animation at all, so without this the author has to leave the deck
 * and alt-tab to a video player mid-talk. It is not a transition effect and not
 * an object — it never composites onto a page.
 *
 * **Transitions** are the third, cosmetic axis: how one page replaces another.
 */

import { open } from "@tauri-apps/plugin-dialog";
import {
  type BuildEffect,
  type ObjectList,
  type Slide,
  type Transition,
  maxBuildStep,
  isVideoInterstitial,
  newInterstitialId,
  stagger,
  updateObjects,
} from "../../../lib/viewers/deck/model";
import { useT, type TranslationKey } from "../../../lib/i18n";
import { basename } from "../../../lib/paths";
import { UntestedTag } from "../../common/UntestedTag";
import { PlayIcon, StopIcon } from "../../common/icons/Icon";
import { VIDEO_EXTS, isVideoPath } from "../../../lib/viewers/mediaKinds";
import { DeckVideoPoster } from "./DeckVideoPoster";

export interface DeckAnimateProps {
  slide: Slide;
  selection: ReadonlySet<string>;
  onObjectsChange: (objects: ObjectList) => void;
  onSlideChange: (patch: (s: Slide) => Slide) => void;
  /** Build step being previewed on the stage. */
  previewStep: number;
  onPreviewStep: (step: number) => void;
  /** Turns an absolute path into one relative to the deck, for storage. */
  toDeckRelative: (absolute: string) => string;
  /** ▶ Play: run this slide's animation on the stage (`DeckAnimatePlayer`). */
  onPlay?: () => void;
  playing?: boolean;
  /** This slide's place in its Beamer frame (`model.talkFrame`): step k of n;
   *  `steps` 1 when it is a frame of its own. */
  frame?: { step: number; steps: number };
  /** Give this transition to every step of the slide's frame but the last. */
  onTransitionToFrame?: (transition: Transition) => void;
  /** The slide's video clip, as the editor has it (it loads one only for the
   *  poster picker and ▶ Play): its blob URL, whether the read failed, and
   *  whether this computer cannot play it. */
  videoUrl?: string;
  videoFailed?: boolean;
  videoUnplayable?: boolean;
  /** Load the clip so a poster frame can be picked. */
  onLoadVideo?: () => void;
  /** The author picked the poster: its time (ms) and PNG, to be saved beside the deck. */
  onPickPoster?: (ms: number, png: Uint8Array | null) => void;
  /** The element could not play the file. */
  onVideoBroken?: () => void;
}

export const EFFECT_KEYS: Array<{ id: BuildEffect; key: TranslationKey }> = [
  { id: "none", key: "deckAnimate.effectNone" },
  { id: "fade", key: "deckAnimate.effectFade" },
  { id: "rise", key: "deckAnimate.effectRise" },
  { id: "scale", key: "deckAnimate.effectScale" },
  { id: "wipe", key: "deckAnimate.effectWipe" },
  { id: "draw", key: "deckAnimate.effectDraw" },
];

export function DeckAnimate({
  slide,
  selection,
  onObjectsChange,
  onSlideChange,
  previewStep,
  onPreviewStep,
  toDeckRelative,
  onPlay,
  playing = false,
  frame,
  onTransitionToFrame,
  videoUrl,
  videoFailed = false,
  videoUnplayable = false,
  onLoadVideo,
  onPickPoster,
  onVideoBroken,
}: DeckAnimateProps) {
  const t = useT();
  const ids = [...selection];
  const sel = slide.objects.filter((o) => selection.has(o.id));
  const steps = maxBuildStep(slide);
  const after = slide.after;

  const isVideo = after ? isVideoInterstitial(after) : false;

  const pickGif = async () => {
    const chosen = await open({
      multiple: false,
      filters: [{ name: t("deckAnimate.clipFilter"), extensions: ["gif", ...VIDEO_EXTS] }],
    });
    if (typeof chosen !== "string") return;
    const src = toDeckRelative(chosen);
    onSlideChange((s) => {
      const prev = s.after;
      // A poster means a frame for a GIF and milliseconds for a video, and a
      // trim belongs to one file: a replacement starts those afresh, but keeps
      // the interstitial's id, look and ending (so its identity survives).
      const replacesVideo = prev ? isVideoInterstitial(prev) : false;
      const keepPoster = prev != null && !isVideoPath(src) && !replacesVideo;
      return {
        ...s,
        after: {
          id: prev?.id ?? newInterstitialId(),
          src,
          fit: prev?.fit ?? "contain",
          background: prev?.background ?? "#000000",
          advance: prev?.advance ?? { on: "manual" },
          poster: keepPoster ? prev.poster : 0,
          ...(isVideoPath(src) && prev?.sound ? { sound: true } : {}),
        },
      };
    });
  };

  /** Seconds field → ms (null when empty or not a number). */
  const secToMs = (v: string): number | null => {
    if (v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.round(n * 1000)) : null;
  };
  const setTrim = (which: "start" | "end", ms: number | null) =>
    onSlideChange((s) => {
      const a = s.after;
      if (!a) return s;
      const next = { ...a };
      if (which === "start") {
        if (ms && ms > 0) next.start = ms;
        else delete next.start;
      } else if (ms && ms > 0) next.end = ms;
      else delete next.end;
      // An end at or before the start would play nothing: drop the trim end.
      if (next.end != null && next.end <= (next.start ?? 0)) delete next.end;
      return { ...s, after: next };
    });

  return (
    <div className="deck-inspector deck-animate">
      {/* --- build steps --- */}
      <div className="deck-inspector-head">{t("deckAnimate.buildsTitle")}</div>

      {sel.length === 0 ? (
        <p className="deck-inspector-empty">{t("deckAnimate.buildsEmpty")}</p>
      ) : (
        <>
          <div className="deck-field-row">
            <label className="deck-field deck-field-narrow">
              <span>{t("deckAnimate.stepLabel")}</span>
              <input
                type="number"
                min={0}
                value={sel[0].build?.step ?? 0}
                onChange={(e) => {
                  const step = Math.max(0, Math.round(Number(e.target.value)));
                  if (!Number.isFinite(step)) return;
                  onObjectsChange(
                    updateObjects(slide.objects, ids, (o) => ({
                      ...o,
                      build: { step, effect: o.build?.effect ?? "fade" },
                    })),
                  );
                }}
              />
            </label>
            <label className="deck-field">
              <span>{t("deckAnimate.effectLabel")}</span>
              <select
                value={sel[0].build?.effect ?? "fade"}
                onChange={(e) =>
                  onObjectsChange(
                    updateObjects(slide.objects, ids, (o) => ({
                      ...o,
                      build: { step: o.build?.step ?? 0, effect: e.target.value as BuildEffect },
                    })),
                  )
                }
              >
                {EFFECT_KEYS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {t(f.key)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="deck-field-row">
            <button
              className="deck-inspector-btn"
              onClick={() => onObjectsChange(stagger(slide.objects, ids, 1))}
              title={t("deckAnimate.staggerTitle")}
            >
              {t("deckAnimate.staggerBtn")}
            </button>
            <button
              className="deck-inspector-btn"
              onClick={() =>
                onObjectsChange(
                  updateObjects(slide.objects, ids, (o) => ({ ...o, build: undefined })),
                )
              }
              title={t("deckAnimate.clearStepTitle")}
            >
              {t("deckAnimate.clearStepBtn")}
            </button>
          </div>
        </>
      )}

      {/* --- preview --- */}
      {onPlay && (
        <div className="deck-field-row">
          <button
            className={`deck-inspector-btn${playing ? " active" : ""}`}
            onClick={onPlay}
            title={t("deckAnimate.playTitle")}
          >
            {playing ? <StopIcon /> : <PlayIcon />} {playing ? t("deckAnimate.stopBtn") : t("deckAnimate.playBtn")}
          </button>
          <UntestedTag id="deckAnimate.playBtn" />
        </div>
      )}
      <div className="deck-field">
        <span>{t("deckAnimate.previewStep", { step: previewStep, total: steps })}</span>
        <input
          type="range"
          min={0}
          max={Math.max(0, steps)}
          value={Math.min(previewStep, steps)}
          onChange={(e) => onPreviewStep(Number(e.target.value))}
        />
      </div>

      {/* --- transition --- */}
      <div className="deck-inspector-head">
        {t("deckAnimate.transitionTitle")} <UntestedTag id="deckAnimate.transitionTitle" />
      </div>
      <label className="deck-field">
        <span>{t("deckAnimate.leavingLabel")}</span>
        <select
          value={slide.transition}
          onChange={(e) =>
            onSlideChange((s) => ({ ...s, transition: e.target.value as Transition }))
          }
        >
          <option value="none">{t("deckAnimate.transitionNone")}</option>
          <option value="fade">{t("deckAnimate.transitionFade")}</option>
          <option value="push">{t("deckAnimate.transitionPush")}</option>
          <option value="wipe">{t("deckAnimate.transitionWipe")}</option>
        </select>
      </label>
      {frame && frame.steps > 1 && (
        <>
          <p className="deck-inspector-empty">
            {t("deckAnimate.frameStepNote", { n: frame.step, total: frame.steps })}{" "}
            <UntestedTag id="deckAnimate.frameStepNote" />
          </p>
          {onTransitionToFrame && (
            <div className="deck-field-row">
              <button
                className="deck-inspector-btn"
                onClick={() => onTransitionToFrame(slide.transition)}
                title={t("deckAnimate.frameApplyTitle")}
              >
                {t("deckAnimate.frameApplyBtn")}
              </button>
            </div>
          )}
        </>
      )}

      {/* --- interstitial --- */}
      <div className="deck-inspector-head">
        {t("deckAnimate.afterTitle")} <UntestedTag id="deckPresenter.clipHandover" />
      </div>
      <p className="deck-inspector-empty">{t("deckAnimate.afterDesc")}</p>

      {!after ? (
        <div className="deck-field-row">
          <button className="deck-inspector-btn" onClick={() => void pickGif()}>
            {t("deckAnimate.addGifBtn")}
          </button>
          <UntestedTag id="deckPresenter.videoInterstitial" />
        </div>
      ) : (
        <>
          <div className="deck-animate-file" title={after.src}>
            {basename(after.src)}
            {isVideo && <UntestedTag id="deckPresenter.videoInterstitial" />}
          </div>
          {isVideo && (videoUnplayable || videoFailed) && (
            <p className="deck-inspector-empty deck-animate-unplayable">{t("deckAnimate.videoCantPlay")}</p>
          )}
          <button className="deck-inspector-btn" onClick={() => void pickGif()}>
            {t("deckAnimate.replaceBtn")}
          </button>
          <div className="deck-field-row">
            <label className="deck-field">
              <span>{t("deckAnimate.fitLabel")}</span>
              <select
                value={after.fit}
                onChange={(e) =>
                  onSlideChange((s) => ({
                    ...s,
                    after: s.after && { ...s.after, fit: e.target.value as "contain" | "cover" },
                  }))
                }
              >
                <option value="contain">{t("deckAnimate.fitContain")}</option>
                <option value="cover">{t("deckAnimate.fitCover")}</option>
              </select>
            </label>
            <label className="deck-field deck-field-color">
              <span>{t("deckAnimate.backLabel")}</span>
              <input
                type="color"
                value={after.background}
                onChange={(e) =>
                  onSlideChange((s) => ({
                    ...s,
                    after: s.after && { ...s.after, background: e.target.value },
                  }))
                }
              />
            </label>
          </div>
          <label className="deck-field">
            <span>{t("deckAnimate.thenLabel")}</span>
            <select
              value={after.advance.on}
              onChange={(e) => {
                const on = e.target.value as "manual" | "end" | "end-after";
                onSlideChange((s) => ({
                  ...s,
                  after:
                    s.after &&
                    { ...s.after, advance: on === "end-after" ? { on, loops: 2 } : { on } },
                }));
              }}
            >
              <option value="manual">{t("deckAnimate.thenManual")}</option>
              <option value="end">{t("deckAnimate.thenEnd")}</option>
              <option value="end-after">{t("deckAnimate.thenEndAfter")}</option>
            </select>
          </label>
          {after.advance.on === "end-after" && (
            <label className="deck-field deck-field-narrow">
              <span>{t("deckAnimate.timesLabel")}</span>
              <input
                type="number"
                min={1}
                value={after.advance.loops}
                onChange={(e) => {
                  const loops = Math.max(1, Math.round(Number(e.target.value)));
                  if (!Number.isFinite(loops)) return;
                  onSlideChange((s) => ({
                    ...s,
                    after: s.after && { ...s.after, advance: { on: "end-after", loops } },
                  }));
                }}
              />
            </label>
          )}
          {after.advance.on === "manual" && (
            <label className="deck-check" title={t("deckAnimate.loopTitle")}>
              <input
                type="checkbox"
                checked={after.loop !== false}
                onChange={(e) =>
                  onSlideChange((s) => {
                    if (!s.after) return s;
                    const next = { ...s.after };
                    if (e.target.checked) delete next.loop;
                    else next.loop = false;
                    return { ...s, after: next };
                  })
                }
              />
              <span>{t("deckAnimate.loopLabel")}</span>
              <UntestedTag id="deckAnimate.loop" />
            </label>
          )}
          {isVideo ? (
            <>
              <div className="deck-field">
                <span title={t("deckAnimate.posterTitle")}>{t("deckAnimate.posterLabel")}</span>
                <DeckVideoPoster
                  url={videoUrl}
                  failed={videoFailed}
                  posterMs={after.poster}
                  onLoad={() => onLoadVideo?.()}
                  onPick={(ms, png) => onPickPoster?.(ms, png)}
                  onBroken={() => onVideoBroken?.()}
                />
              </div>
              <div className="deck-field-row" title={t("deckAnimate.trimTitle")}>
                <label className="deck-field deck-field-narrow">
                  <span>{t("deckAnimate.trimStartLabel")}</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={after.start != null ? after.start / 1000 : ""}
                    placeholder="0"
                    onChange={(e) => setTrim("start", secToMs(e.target.value))}
                  />
                </label>
                <label className="deck-field deck-field-narrow">
                  <span>{t("deckAnimate.trimEndLabel")}</span>
                  <input
                    type="number"
                    min={0}
                    step={0.1}
                    value={after.end != null ? after.end / 1000 : ""}
                    placeholder="—"
                    onChange={(e) => setTrim("end", secToMs(e.target.value))}
                  />
                </label>
              </div>
              <label className="deck-check" title={t("deckAnimate.soundTitle")}>
                <input
                  type="checkbox"
                  checked={after.sound === true}
                  onChange={(e) =>
                    onSlideChange((s) => {
                      if (!s.after) return s;
                      const next = { ...s.after };
                      if (e.target.checked) next.sound = true;
                      else delete next.sound;
                      return { ...s, after: next };
                    })
                  }
                />
                <span>{t("deckAnimate.soundLabel")}</span>
              </label>
              <p className="deck-inspector-empty">{t("deckAnimate.videoFormatHint")}</p>
            </>
          ) : (
          <label className="deck-field deck-field-narrow">
            <span>{t("deckAnimate.posterLabel")}</span>
            <input
              type="number"
              min={0}
              value={after.poster}
              title={t("deckAnimate.posterTitle")}
              onChange={(e) => {
                const poster = Math.max(0, Math.round(Number(e.target.value)));
                if (!Number.isFinite(poster)) return;
                onSlideChange((s) => ({ ...s, after: s.after && { ...s.after, poster } }));
              }}
            />
          </label>
          )}
          <button
            className="deck-inspector-btn"
            onClick={() => onSlideChange((s) => ({ ...s, after: undefined }))}
          >
            {t("deckAnimate.removeBtn")}
          </button>
        </>
      )}
    </div>
  );
}
