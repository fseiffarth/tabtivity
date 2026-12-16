/**
 * The **audience** window of the dual-window presenter: the OS window that goes
 * on the projector while the speaker keeps the notes/timer view on the laptop.
 *
 * It is deliberately the *dumb* half. It owns no navigation state: the stop and
 * the blank screen arrive from the presenter window and are rendered as given,
 * because two indices for one talk is exactly how the two displays end up a
 * slide apart in front of a room. Keys pressed here (the speaker may well have
 * focus on this window, or be using a clicker bound to it) are forwarded as
 * *requests* and come back as state.
 *
 * It loads its own heavy assets (base PDF, images, GIF frames) from the deck's
 * path over the ordinary confined file commands, so nothing large ever crosses
 * as an event payload. The deck itself does arrive as its serialized sidecar,
 * because the presenter window may hold edits not yet autosaved.
 *
 * The window plumbing it shares with the PDF present window (theme, fullscreen,
 * screens, closing, asking for a seed) lives in `../present/`.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { osFullscreenChord } from "../../../lib/shortcuts/shortcutHint";
import {
  type NavAction,
  type PresentSeed,
  type PresentState,
  PRESENT_CLOSED,
  PRESENT_NAV,
  PRESENT_READY,
  keyToAction,
  presentSeedEvent,
  presentStateEvent,
  withFrom,
} from "../../../lib/viewers/deck/present";
import { type Deck, sequence } from "../../../lib/viewers/deck/model";
import { parseDeck, pdfPathForDeck } from "../../../lib/viewers/deck/sidecar";
import { type TextMetrics, loadMetrics } from "../../../lib/viewers/deck/fonts";
import { loadBase } from "./deckBase";
import { useDeckFonts } from "./deckFonts";
import { dirOf, interstitialsOf, resolveRel, useDeckGifs, useDeckImages } from "./deckAssets";
import { PresentedStop } from "./PresentedStop";
import { AudienceInk } from "./AudienceInk";
import { UntestedTag } from "../../common/UntestedTag";
import { useT } from "../../../lib/i18n";
import { useTauriListener } from "../../../hooks/useTauriListener";
import { usePresentWindow } from "../present/usePresentWindow";
import { useSeedRequest } from "../present/useSeedRequest";

export interface DeckAudienceAppProps {
  /** This window's Tauri label, from `?present=`: the seed/state channels' namespace. */
  label: string;
}

export function DeckAudienceApp({ label }: DeckAudienceAppProps) {
  const t = useT();

  // --- the window ----------------------------------------------------------
  //
  // Closing tells the presenter window, so it drops back to the single-display
  // presenter instead of streaming at a dead window; awaited, also on a WM close,
  // because losing it leaves the presenter reporting a second display that is
  // gone (TODO V #122). A close driven from the presenter side `destroy()`s,
  // which bypasses this: it already knows.
  //
  // A monitor unplug moves this window over the speaker's own notes, where
  // being fullscreen is in the way: it drops out of fullscreen there and the
  // speaker gets an ordinary window (TODO V #103).
  const win = usePresentWindow({
    initialFullscreen: false,
    leaveFullscreenOnUnplug: true,
    beforeClose: () => emit(PRESENT_CLOSED, { label }),
  });

  // --- the link ------------------------------------------------------------

  const [seed, setSeed] = useState<PresentSeed | null>(null);
  const [state, setState] = useState<PresentState>({ index: 0, blank: null });

  const { unanswered } = useSeedRequest<PresentSeed>({
    label,
    seedEvent: presentSeedEvent(label),
    readyEvent: PRESENT_READY,
    onSeed: (next) => {
      setSeed(next);
      setState({ index: next.index, blank: next.blank });
    },
  });

  useTauriListener(
    () => listen<PresentState>(presentStateEvent(label), (e) => setState(e.payload)),
    [label],
  );

  // --- deck + base plate ---------------------------------------------------

  const [deck, setDeck] = useState<Deck | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [metrics, setMetrics] = useState<TextMetrics | null>(null);

  useEffect(() => {
    let live = true;
    void loadMetrics().then((m) => {
      if (live) setMetrics(m);
    });
    return () => {
      live = false;
    };
  }, []);

  // A re-seed whose sidecar does not parse keeps the deck already up.
  useEffect(() => {
    if (!seed) return;
    const parsed = parseDeck(seed.deck);
    if (!parsed.error) setDeck(parsed.deck);
  }, [seed]);

  useEffect(() => {
    if (!seed || !deck) return;
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    const basePath = resolveRel(dirOf(seed.path), deck.base ?? pdfPathForDeck(seed.path));
    void (async () => {
      try {
        opened = (await loadBase(basePath, seed.scope)).doc;
      } catch {
        // No plate: the layers still present. The presenter window shows the
        // same deck and reports the problem there; a talk in progress should
        // not gain an error banner on the projector.
        return;
      }
      if (cancelled) opened.loadingTask.destroy();
      else setDoc(opened);
    })();
    return () => {
      cancelled = true;
      opened?.loadingTask.destroy();
      setDoc(null);
    };
    // Re-anchoring is the presenter window's job; this one only needs the pages.
    // Keyed on the resolved base path so a re-seed with the same plate does not
    // tear down and re-open the document mid-talk.
  }, [seed?.path, seed?.scope, deck?.base]);

  const interstitials = useMemo(() => interstitialsOf(deck), [deck]);
  const { assets } = useDeckImages(deck, seed?.path ?? "", seed?.scope ?? null);
  const { gifs } = useDeckGifs(interstitials, seed?.path ?? "", seed?.scope ?? null);
  // This window is its own webview with its own `document`, so it installs its
  // own `@font-face` rules and registers its own metrics rather than being handed
  // the editor's: the same reason `deckAssets` exists (#120).
  useDeckFonts(deck, seed?.path ?? "", seed?.scope ?? null, metrics);

  // --- keys ----------------------------------------------------------------
  //
  // Forwarded through the SAME map the presenter window uses (`keyToAction`), so
  // whichever display has focus a key means the same thing, with three keys
  // this window answers itself:
  //  - Escape lifts a blank first, like the presenter's own Esc, then closes
  //    *this* window, not the talk. It used to forward a close, so the only key
  //    the projector reacted to was the one that could not be taken back, and a
  //    dead main window left a fullscreen slide nothing dismissed (TODO V #103).
  //  - Shift+Escape or Q ends the talk everywhere: deliberate, not reachable.
  //  - F11 (the app's fullscreen chord, as bound) toggles this window's own
  //    fullscreen: the escape hatch for a display that was unplugged, or one the
  //    WM put fullscreen on the wrong screen.

  /** The live stop, for the key handler: it stamps requests with where the
   *  talk was when it asked, without re-subscribing on every advance. */
  const stateRef = useRef(state);
  stateRef.current = state;
  const gotoRef = useRef("");
  const { close, toggleFullscreen } = win;

  useEffect(() => {
    const send = (action: NavAction) => void emit(PRESENT_NAV, { label, action });
    // A blank request toggles: asking for the mode on screen lifts it.
    const liftBlank = () => {
      const mode = stateRef.current.blank;
      if (mode) send({ kind: "blank", mode });
    };

    const onKey = (e: KeyboardEvent) => {
      if (osFullscreenChord(e)) {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      // Ctrl+W by habit must not blank the room white.
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.key === "Escape" && e.shiftKey) || e.key === "q" || e.key === "Q") {
        e.preventDefault();
        send({ kind: "close" });
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (stateRef.current.blank) liftBlank();
        else close();
        return;
      }
      if (e.key === "Enter") {
        if (gotoRef.current) {
          send({ kind: "goto", slide: Number(gotoRef.current) - 1 });
          gotoRef.current = "";
        }
        return;
      }
      const action = keyToAction(e.key);
      if (!action) {
        gotoRef.current = "";
        return;
      }
      if (action.kind === "digit") {
        gotoRef.current = (gotoRef.current + action.digit).slice(-4);
        return;
      }
      e.preventDefault();
      // A blanked screen swallows the first advance, as on the presenter: the
      // key (or clicker) that wakes the screen should not also move the talk on.
      if (stateRef.current.blank && (action.kind === "next" || action.kind === "prev")) {
        liftBlank();
        return;
      }
      // Stamp the stop this request was made from, so a key pressed here that
      // races the same key pressed on the presenter moves the talk once rather
      // than twice (see `NavAction`).
      send(withFrom(action, stateRef.current.index));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [label, close, toggleFullscreen]);

  // --- render --------------------------------------------------------------

  const stops = useMemo(() => (deck ? sequence(deck) : []), [deck]);
  const stop = stops[state.index];

  // `cursor: none` is scoped to fullscreen. An arrow parked in the middle of a
  // projected slide is the most-noticed artefact of presenting from a laptop,
  // but a *windowed* audience window (one monitor, or one the speaker dropped
  // out of fullscreen after an unplug) needs a pointer to be draggable at all
  // (TODO V #103).
  const shellClass = `deck-presenter deck-audience${win.fullscreen ? " is-fullscreen" : ""}`;

  return (
    <div className={shellClass}>
      <div className="deck-presenter-main">
        {deck && stop ? (
          <div className="presentation-host deck-presenter-stage">
            <PresentedStop deck={deck} stop={stop} doc={doc} metrics={metrics} assets={assets} gifs={gifs} />
            <AudienceInk label={label} />
          </div>
        ) : (
          <div className="deck-presenter-fit deck-presenter-loading">
            <div>
              {t("deckAudienceApp.waitingForPresentation")}
              {unanswered && (
                <p className="present-no-answer">
                  {t("deckAudienceApp.noPresenter")} <UntestedTag id="present.noAnswer" />
                </p>
              )}
            </div>
          </div>
        )}
        {state.blank && <div className={`deck-presenter-blank is-${state.blank}`} />}
      </div>
    </div>
  );
}
