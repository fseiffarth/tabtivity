/**
 * The presenter: the speaker's window of a running talk.
 *
 * Navigation runs off `sequence(deck)`, the deck flattened into *stops* — a
 * slide at a build step, or an interstitial — so `←` steps a build back instead
 * of losing the slide, and a GIF between two slides is one more stop.
 *
 * One presenter, one or two screens. The talk starts with the audience window
 * open on another screen (`presenter/useAudienceLink`), which makes this window
 * the speaker's console with the notes; `D` closes or reopens it. Alone it is
 * the fullscreen talk with an optional notes column (`N`). It keeps owning the
 * stop either way.
 *
 * The marker and laser are `PresentationOverlay`, mirrored to the audience
 * window while one is open. Portaled into `#root`, not `document.body`: a
 * body-level portal can fail to paint in a detached popout webview
 * (`ContextFilePicker.tsx`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { PresentationOverlay } from "../PresentationOverlay";
import { isToolArmed, usePresentationStore } from "../../../stores/viewers/presentation";
import { type Deck, sequence, stopGroup, talkFrame } from "../../../lib/viewers/deck/model";
import { type Blank, type NavAction, applyNav, clampStop, gifWindow, slideStopIndex, videoWindow } from "../../../lib/viewers/deck/present";
import { nextTarget } from "../../../lib/viewers/talkClock";
import type { TextMetrics } from "../../../lib/viewers/deck/fonts";
import { PresentedStop } from "./PresentedStop";
import { useDeckGifs, useDeckVideos } from "./deckAssets";
import { useScreenAwake } from "../present/useScreenAwake";
import { useT } from "../../../lib/i18n";
import {
  CLIP_PLAYING,
  type ClipControl,
  type ClipPosition,
  clipAfter,
  clipSeekTo,
} from "../../../lib/viewers/deck/clipControl";
import {
  type PresenterCommand,
  clipAt,
  clipSoundOn,
  navCommand,
  nextTalkSlide,
  presenterKey,
  videoClipAt,
} from "./presenter/presenterLogic";
import { nextNotesSize, usePresenterPrefs } from "./presenter/presenterPrefs";
import { useAudienceLink } from "./presenter/useAudienceLink";
import { useFullscreenHold } from "./presenter/useFullscreenHold";
import { useRemoteLink } from "./presenter/useRemoteLink";
import { TalkTimer, WallClock, usePresenterClock } from "./presenter/PresenterClock";
import { PresenterGrid } from "./presenter/PresenterGrid";
import { PresenterNotes } from "./presenter/PresenterNotes";
import { PresenterNextClip } from "./presenter/PresenterNextClip";
import { PresenterClipControls } from "./presenter/PresenterClipControls";
import { PresenterBar } from "./presenter/PresenterBar";
import { PresenterHelp } from "./presenter/PresenterHelp";
import { isServerClient } from "../../../lib/transport/linkState";

export interface DeckPresenterProps {
  deck: Deck;
  doc: PDFDocumentProxy | null;
  /** The base PDF is still loading (`useSeededDeck`): slides say so. */
  plateLoading?: boolean;
  metrics: TextMetrics | null;
  assets: ReadonlyMap<string, string>;
  /** The deck's sidecar path — names the audience window and locates its assets. */
  path: string;
  /** File scope the audience window reads its own bytes under. */
  scope: string | null;
  /** Stop to open on. */
  startAt?: number;
  /** Fullscreen the window for the talk (the in-tab presenter). The speaker
   *  window leaves its own size to the speaker. Read once. */
  holdFullscreen?: boolean;
  /** Open the audience window as the talk starts (default), so Present gives
   *  the speaker's notes window and the slides window together. Read once. */
  openAudience?: boolean;
  onClose: () => void;
}

/** Tell the rest of the app a talk is on, so `FileViewerPane` withdraws the
 *  marker/laser overlay it keeps mounted behind this portal. */
function usePresentingFlag(): void {
  useEffect(() => {
    const { setPresenting } = usePresentationStore.getState();
    setPresenting(true);
    return () => setPresenting(false);
  }, []);
}

export function DeckPresenter({
  deck,
  doc,
  plateLoading = false,
  metrics,
  assets,
  path,
  scope,
  startAt = 0,
  holdFullscreen = true,
  openAudience = true,
  onClose,
}: DeckPresenterProps) {
  const t = useT();
  const stops = useMemo(() => sequence(deck), [deck]);
  const [index, setIndex] = useState(startAt);
  const [blank, setBlank] = useState<Blank>(null);
  const [grid, setGrid] = useState(false);
  const [pick, setPick] = useState(0);
  const [notesOpen, setNotesOpen] = useState(false);
  const [help, setHelp] = useState(false);
  const [goto, setGoto] = useState("");
  // The speaker's live sound toggle for the video on screen: per stop, so
  // leaving the clip forgets it, and never written to the deck.
  const [soundFlip, setSoundFlip] = useState<{ at: number; on: boolean }>({ at: -1, on: false });
  // Seconds left of the clip playing (the speaker's own copy), for the notes.
  const [clipLeft, setClipLeft] = useState<{ at: number; s: number } | null>(null);
  // The speaker's pause/speed/jumps for the clip on screen: per stop like the
  // sound toggle, mirrored to the audience window, never written to the deck.
  const [clipCtl, setClipCtl] = useState<{ at: number; ctl: ClipControl }>({ at: -1, ctl: CLIP_PLAYING });
  // Where the speaker's copy of the clip is, written by it every frame.
  const clipPosRef = useRef<ClipPosition | null>(null);
  // The overlay's Zoom box, as a transform for the slide layer.
  const [zoom, setZoom] = useState<string | null>(null);
  const { prefs, update: updatePrefs } = usePresenterPrefs();
  const timer = usePresenterClock();
  const rootRef = useRef<HTMLDivElement | null>(null);

  useFullscreenHold(holdFullscreen);
  useScreenAwake("Presenting a deck");
  usePresentingFlag();

  // Clamped on read: a deck reloaded mid-talk with fewer stops must not leave
  // the index past the end, which rendered nothing under a live talk.
  const at = clampStop(stops, index);
  const stop = stops[at];
  // Leaving the stop drops its toggle: coming back to the clip starts afresh.
  useEffect(() => setSoundFlip((f) => (f.at === at ? f : { at: -1, on: false })), [at]);
  useEffect(() => {
    clipPosRef.current = null;
    setClipCtl((c) => (c.at === at ? c : { at: -1, ctl: CLIP_PLAYING }));
  }, [at]);
  const stopsRef = useRef(stops);
  stopsRef.current = stops;
  // The video clips near this stop, in memory; the rest are freed.
  const wantedVideos = useMemo(() => videoWindow(deck, stops, at), [deck, stops, at]);
  const { videos, failed: failedVideos } = useDeckVideos(wantedVideos, path, scope);
  // And the GIF clips near it: each window holds its own few, not the deck's all.
  const wantedGifs = useMemo(() => gifWindow(deck, stops, at), [deck, stops, at]);
  const { gifs, failed: failedGifs } = useDeckGifs(wantedGifs, path, scope);
  const move = useCallback((action: NavAction) => {
    setIndex((i) => applyNav(stopsRef.current, clampStop(stopsRef.current, i), action));
  }, []);
  const next = useCallback(() => move({ kind: "next" }), [move]);
  const prev = useCallback(() => move({ kind: "prev" }), [move]);

  // Every command, from either window's keys, goes through here. Held in a ref
  // so the key and audience listeners subscribe once and still see this render.
  const runRef = useRef<(cmd: PresenterCommand) => void>(() => {});
  const run = useCallback((cmd: PresenterCommand) => runRef.current(cmd), []);
  const blankRef = useRef(blank);
  blankRef.current = blank;
  // A key pressed on the audience window. The grid is the speaker's own, so it
  // does not hold these; a blank screen does, same as here.
  const onNav = useCallback((action: NavAction) => runRef.current(navCommand(action, blankRef.current)), []);

  const videoClip = videoClipAt(deck, stop);
  const clipNow = clipAt(deck, stop);
  // Read against this stop only: the reset effect lands a render after a move.
  const ctl = clipNow && clipCtl.at === at ? clipCtl.ctl : CLIP_PLAYING;
  const soundOn = videoClip ? clipSoundOn(videoClip, soundFlip.at === at && soundFlip.on) : undefined;
  const link = useAudienceLink({
    deck,
    path,
    scope,
    index: at,
    blank,
    sound: soundOn,
    clip: clipNow ? ctl : undefined,
    onNav,
    openOnStart: openAudience,
  });
  // The phone's clicker: publishes the talk and takes presses through `onNav`.
  useRemoteLink({ deck, stops, at, path, scope, blank, clock: timer.clock, onNav });

  // Closing the talk takes the audience window with it: a slide left glowing on
  // the projector after the speaker sat down is worse than no second display.
  const end = () => {
    link.close();
    onClose();
  };

  runRef.current = (cmd) => {
    switch (cmd.kind) {
      case "toggle":
        if (cmd.what === "grid") {
          // Open on the slide the room is on.
          if (!grid && stop) setPick(stop.slide);
          setGrid(!grid);
        } else if (cmd.what === "notes") setNotesOpen((v) => !v);
        else if (cmd.what === "help") setHelp((v) => !v);
        else if (cmd.what === "sound") {
          // M does nothing off a video stop.
          if (videoClip) setSoundFlip((f) => ({ at, on: f.at === at ? !f.on : true }));
        } else {
          // The browser client's answer is a note in the notes column.
          if (isServerClient()) setNotesOpen(true);
          link.toggle();
        }
        return;
      case "swapScreens":
        link.swapScreens();
        return;
      case "peel":
        if (cmd.layer === "help") setHelp(false);
        else if (cmd.layer === "goto") setGoto("");
        else if (cmd.layer === "grid") setGrid(false);
        else setBlank(null);
        return;
      case "end":
        end();
        return;
      case "goto": {
        const found = slideStopIndex(stops, cmd.slide);
        if (found >= 0) setIndex(found);
        setGrid(false);
        setGoto("");
        return;
      }
      case "pick":
        setPick(cmd.slide);
        return;
      case "typed":
        setGoto(cmd.goto);
        return;
      case "blank":
        setBlank((v) => (v === cmd.mode ? null : cmd.mode));
        return;
      case "wake":
        setBlank(null);
        return;
      case "move":
        move(cmd.action);
        return;
      case "clip":
        // The clip keys do nothing off a clip, like M.
        if (clipNow) setClipCtl({ at, ctl: clipAfter(ctl, cmd.op, clipPosRef.current, videoClip !== null) });
        return;
      case "clipSeek":
        if (videoClip) setClipCtl({ at, ctl: clipSeekTo(ctl, cmd.ms, clipPosRef.current) });
        return;
    }
  };

  // The latest state for the one window listener, read at key time.
  const keyCtxRef = useRef({ help, grid, blank, goto, pick, slideCount: deck.slides.length });
  keyCtxRef.current = { help, grid, blank, goto, pick, slideCount: deck.slides.length };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A chord belongs to the shell (Ctrl+0 resets zoom, it does not type a goto).
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const toolArmed = isToolArmed();
      const cmd = presenterKey(e.key, { ...keyCtxRef.current, toolArmed });
      // Declined for the armed tool is still taken: else macOS leaves fullscreen.
      if (!cmd && toolArmed && e.key === "Escape") e.preventDefault();
      if (!cmd) return;
      if (cmd.kind !== "typed") e.preventDefault();
      run(cmd);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [run]);

  useEffect(() => {
    rootRef.current?.focus();
  }, []);

  const root = typeof document !== "undefined" ? document.getElementById("root") : null;
  if (!root || !stop) return null;

  // Counted in frames: a Beamer frame's overlay pages are one slide to the
  // speaker, its pages the steps of it (`model.talkFrame`).
  const { pos, total, step: frameStep, steps: frameSteps } = talkFrame(deck, stop.slide);
  const nextSlide = nextTalkSlide(deck, stops, at);
  // The clip the next press plays, if it is one: previewed running in the notes.
  const nextStop = stops[at + 1];
  const upcomingClip = nextStop?.kind === "interstitial" ? deck.slides[nextStop.slide]?.after : undefined;
  const audience = link.audience;

  return createPortal(
    <div
      className={`deck-presenter${audience ? " is-dual" : ""}`}
      ref={rootRef}
      tabIndex={-1}
      // The speaker's view stays visible under the privacy curtain
      // (`components/layout/PrivacyCurtain`'s `keep` mode).
      data-curtain-keep=""
    >
      <div className="deck-presenter-main">
        {/* The overlay's position:relative host is the slide area, not the
            window, so strokes stay anchored to the slide. */}
        <div className="presentation-host deck-presenter-stage">
          <div className="deck-zoom-layer" style={zoom ? { transform: zoom } : undefined}>
            <PresentedStop
              deck={deck}
              stop={stop}
              doc={doc}
              plateLoading={plateLoading}
              metrics={metrics}
              assets={assets}
              gifs={gifs}
              failedGifs={failedGifs}
              videos={videos}
              failedVideos={failedVideos}
              deckPath={path}
              scope={scope}
              // With an audience window open it plays the sound; two copies would echo.
              silent={audience !== null}
              soundOn={soundOn}
              onClipProgress={(s) => setClipLeft((c) => (c && c.at === at && c.s === s ? c : { at, s }))}
              clipControl={ctl}
              onClipPosition={(p) => {
                clipPosRef.current = p;
              }}
              drivesAdvance
              onEnded={next}
              // The frame is the speaker's: with the notes away and no audience
              // window, this window is what the room sees.
              clipFrame={notesOpen || audience !== null}
            />
          </div>
          <PresentationOverlay mirrorTo={audience} resetKey={stopGroup(stop)} onZoom={setZoom} />
        </div>

        {/* Blanking is for the ROOM: with an audience window the speaker keeps
            their own view, or they talk about a slide they cannot see (#126). */}
        {blank && !audience && <div className={`deck-presenter-blank is-${blank}`} />}

        {grid && (
          <PresenterGrid
            deck={deck}
            doc={doc}
            current={stop.slide}
            pick={pick}
            onPick={setPick}
            onJump={(slide) => run({ kind: "goto", slide })}
          />
        )}

        {goto && <div className="deck-presenter-goto">{t("deckPresenter.gotoSlide", { n: goto })}</div>}
      </div>

      {(notesOpen || audience !== null) && (
        <PresenterNotes
          deck={deck}
          stop={stop}
          pos={pos + 1}
          total={total}
          frameStep={frameStep}
          frameSteps={frameSteps}
          next={nextSlide}
          nextIsAnimation={nextStop?.kind === "interstitial"}
          nextClip={
            upcomingClip ? (
              <PresenterNextClip
                clip={upcomingClip}
                gifs={gifs}
                failedGifs={failedGifs}
                videos={videos}
                failedVideos={failedVideos}
                deckPath={path}
                scope={scope}
              />
            ) : undefined
          }
          doc={doc}
          plateLoading={plateLoading}
          metrics={metrics}
          assets={assets}
          notesSize={prefs.notesSize}
          audienceOpen={audience !== null}
          clip={
            clipNow
              ? {
                  soundOn: videoClip ? soundOn === true : undefined,
                  leftS: videoClip && clipLeft && clipLeft.at === at ? clipLeft.s : null,
                  paused: ctl.paused,
                  rate: ctl.rate,
                }
              : undefined
          }
          clipControls={
            clipNow ? (
              <PresenterClipControls
                key={at}
                control={ctl}
                video={videoClip !== null}
                position={clipPosRef}
                onOp={(op) => run({ kind: "clip", op })}
                onSeek={(ms) => run({ kind: "clipSeek", ms })}
              />
            ) : undefined
          }
          linkError={link.linkError}
          timer={
            <TalkTimer
              clock={timer.clock}
              startedAt={timer.startedAt}
              target={prefs.target}
              onToggle={timer.toggle}
              onReset={timer.reset}
              onTarget={() => updatePrefs((p) => ({ target: nextTarget(p.target) }))}
              onNotesSize={() => updatePrefs((p) => ({ notesSize: nextNotesSize(p.notesSize) }))}
            />
          }
          wall={<WallClock />}
        />
      )}

      <PresenterBar
        pos={pos + 1}
        total={total}
        slide={stop.slide + 1}
        slides={deck.slides.length}
        onGoto={(slide) => run({ kind: "goto", slide })}
        notesOpen={notesOpen}
        grid={grid}
        audienceOpen={audience !== null}
        help={help}
        onPrev={prev}
        onNext={next}
        onNotes={() => run({ kind: "toggle", what: "notes" })}
        onGrid={() => run({ kind: "toggle", what: "grid" })}
        onAudience={() => run({ kind: "toggle", what: "audience" })}
        onSwapScreens={audience !== null && link.screens > 1 ? () => run({ kind: "swapScreens" }) : undefined}
        sound={videoClip ? { on: soundOn === true } : undefined}
        onSound={() => run({ kind: "toggle", what: "sound" })}
        clip={clipNow ? { paused: ctl.paused } : undefined}
        onClipToggle={() => run({ kind: "clip", op: "toggle" })}
        onClipRestart={() => run({ kind: "clip", op: "restart" })}
        onHelp={() => run({ kind: "toggle", what: "help" })}
        onExit={end}
      />

      {help && <PresenterHelp onClose={() => setHelp(false)} />}
    </div>,
    root,
  );
}
