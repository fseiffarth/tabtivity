/**
 * The **speaker window** of a deck talk: the presenter (notes, timer, next
 * slide, overview, the audience window's controls) in an OS window of its own,
 * opened beside the editor by Present, so the project stays usable while the
 * talk runs (`presenter/useSpeakerWindow` is the editor's half).
 *
 * It seeds from the editor like the audience window does, and from then on
 * owns the talk: the stop, the blank screen, and the audience window (`D`),
 * which it opens and drives itself. A re-seed (the deck edited in the editor
 * mid-talk) replaces the deck under the running talk; the stop stays where it
 * is, clamped if the deck got shorter.
 *
 * It opens windowed on the speaker's screen; F11 (as bound) fullscreens it.
 * Closing it ends the talk, and the backend closes its audience window with it
 * (`commands/presenter.rs` `on_presenter_destroyed`).
 */

import { useEffect, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { osFullscreenChord } from "../../../lib/shortcuts/shortcutHint";
import { PRESENT_CLOSED, PRESENT_READY, type PresentSeed, presentSeedEvent } from "../../../lib/viewers/deck/present";
import { useT } from "../../../lib/i18n";
import { UntestedTag } from "../../common/UntestedTag";
import { usePresentWindow } from "../present/usePresentWindow";
import { useSeedRequest } from "../present/useSeedRequest";
import { DeckPresenter } from "./DeckPresenter";
import { useSeededDeck } from "./useSeededDeck";

export interface DeckSpeakerAppProps {
  /** This window's Tauri label (`present-spk-…`), from `?present=`. */
  label: string;
}

export function DeckSpeakerApp({ label }: DeckSpeakerAppProps) {
  const t = useT();
  // Tells the editor the talk ended, so its Present button is a fresh start
  // again; awaited, also on a WM close (TODO V #122).
  const win = usePresentWindow({
    initialFullscreen: false,
    beforeClose: () => emit(PRESENT_CLOSED, { label }),
  });

  const [seed, setSeed] = useState<PresentSeed | null>(null);
  // The first seed's stop is where the talk starts; later seeds carry edits only.
  const [startAt, setStartAt] = useState<number | null>(null);
  const { unanswered } = useSeedRequest<PresentSeed>({
    label,
    seedEvent: presentSeedEvent(label),
    readyEvent: PRESENT_READY,
    onSeed: (next) => {
      setSeed(next);
      setStartAt((s) => s ?? next.index);
    },
  });

  const { deck, doc, plateLoading, metrics, assets, gifs } = useSeededDeck(seed);

  const ready = deck !== null && seed !== null && startAt !== null;
  const { close, toggleFullscreen } = win;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (osFullscreenChord(e)) {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === "Escape" && !ready) {
        // Nothing seeded: Esc is the way out the waiting message names. Once
        // the talk runs, the presenter owns Esc.
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleFullscreen, close, ready]);

  if (!deck || !seed || startAt === null) {
    return (
      <div className="deck-presenter deck-audience">
        <div className="deck-presenter-main">
          <div className="deck-presenter-fit deck-presenter-loading">
            <div>
              {t("deckAudienceApp.waitingForPresentation")}
              {unanswered && (
                <p className="present-no-answer">
                  {t("deckSpeakerApp.noEditor")} <UntestedTag id="present.noAnswer" />
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <DeckPresenter
      deck={deck}
      doc={doc}
      plateLoading={plateLoading}
      metrics={metrics}
      assets={assets}
      gifs={gifs}
      path={seed.path}
      scope={seed.scope}
      startAt={startAt}
      holdFullscreen={false}
      onClose={close}
    />
  );
}
