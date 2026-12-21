/**
 * The control bar: faded until the pointer is near it, since the keys are the
 * real interface and a talk should not be framed by chrome.
 */

import { useT } from "../../../../lib/i18n";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  FileTextIcon,
  GridIcon,
  KeyboardIcon,
  NextScreenIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SwapScreensIcon,
  VolumeIcon,
  VolumeOffIcon,
} from "../../../common/icons/Icon";
import { UntestedTag } from "../../../common/UntestedTag";
import { SlideNumberField } from "../SlideNumberField";

export interface PresenterBarProps {
  pos: number;
  total: number;
  /** The slide on screen by its overview number (1-based), and how many the
   *  overview has: what the goto field fills in and counts against. */
  slide: number;
  slides: number;
  /** Go to a slide by its overview index (0-based). */
  onGoto: (slide: number) => void;
  notesOpen: boolean;
  grid: boolean;
  audienceOpen: boolean;
  help: boolean;
  onPrev: () => void;
  onNext: () => void;
  onNotes: () => void;
  onGrid: () => void;
  onAudience: () => void;
  /** Given only while the audience window is open on a desk with 2+ screens. */
  onSwapScreens?: () => void;
  /** Given only on a video stop: whether its sound is on for the room. */
  sound?: { on: boolean };
  onSound?: () => void;
  /** Given only on a clip stop (GIF or video): whether the speaker paused it. */
  clip?: { paused: boolean };
  onClipToggle?: () => void;
  onClipRestart?: () => void;
  onHelp: () => void;
  onExit: () => void;
}

export function PresenterBar(p: PresenterBarProps) {
  const t = useT();
  return (
    // Clicks must not leave focus on a button: Space and Enter are talk keys,
    // and a focused button would press itself again on top of them.
    <div className="deck-presenter-bar" onMouseDown={(e) => e.preventDefault()}>
      <button onClick={p.onPrev} title={t("deckPresenter.previousTitle")} aria-label={t("deckPresenter.previousAria")}>
        <ChevronLeftIcon />
      </button>
      <SlideNumberField
        className="deck-presenter-pos"
        label={`${p.pos} / ${p.total}`}
        current={p.slide}
        count={p.slides}
        onGo={p.onGoto}
      >
        <UntestedTag id="deckPresenter.gotoField" />
      </SlideNumberField>
      <button onClick={p.onNext} title={t("deckPresenter.nextTitle")} aria-label={t("deckPresenter.nextAria")}>
        <ChevronRightIcon />
      </button>
      <button
        className={p.notesOpen ? "active" : ""}
        onClick={p.onNotes}
        title={t("deckPresenter.speakerNotesTitle")}
        aria-label={t("deckPresenter.speakerNotesAria")}
        aria-pressed={p.notesOpen}
      >
        <FileTextIcon />
      </button>
      <button
        className={p.grid ? "active" : ""}
        onClick={p.onGrid}
        title={t("deckPresenter.overviewTitle")}
        aria-label={t("deckPresenter.overviewAria")}
        aria-pressed={p.grid}
      >
        <GridIcon />
      </button>
      <button
        className={p.audienceOpen ? "active" : ""}
        onClick={p.onAudience}
        title={t("deckPresenter.audienceViewTitle")}
        aria-label={t("deckPresenter.secondDisplayAria")}
        aria-pressed={p.audienceOpen}
      >
        <NextScreenIcon />
      </button>
      {p.onSwapScreens && (
        <button
          onClick={p.onSwapScreens}
          title={t("deckPresenter.swapScreensTitle")}
          aria-label={t("deckPresenter.swapScreensAria")}
        >
          <SwapScreensIcon />
          <UntestedTag id="deckPresenter.swapScreens" />
        </button>
      )}
      {p.clip && (
        <>
          <button
            className={p.clip.paused ? "active" : ""}
            onClick={p.onClipToggle}
            title={t(p.clip.paused ? "deckPresenter.clipPlayTitle" : "deckPresenter.clipPauseTitle")}
            aria-label={t(p.clip.paused ? "deckPresenter.clipPlayTitle" : "deckPresenter.clipPauseTitle")}
            aria-pressed={p.clip.paused}
          >
            {p.clip.paused ? <PlayIcon /> : <PauseIcon />}
          </button>
          <button
            onClick={p.onClipRestart}
            title={t("deckPresenter.clipRestartTitle")}
            aria-label={t("deckPresenter.clipRestartTitle")}
          >
            <RefreshIcon />
          </button>
        </>
      )}
      {p.sound && (
        <button
          className={p.sound.on ? "active" : ""}
          onClick={p.onSound}
          title={t(p.sound.on ? "deckPresenter.soundOnTitle" : "deckPresenter.soundOffTitle")}
          aria-label={t("deckPresenter.soundAria")}
          aria-pressed={p.sound.on}
        >
          {p.sound.on ? <VolumeIcon /> : <VolumeOffIcon />}
          <UntestedTag id="deckPresenter.videoInterstitial" />
        </button>
      )}
      <button
        className={p.help ? "active" : ""}
        onClick={p.onHelp}
        title={t("deckPresenter.shortcutsTitle")}
        aria-label={t("deckPresenter.shortcutsAria")}
        aria-pressed={p.help}
      >
        <KeyboardIcon />
      </button>
      <button onClick={p.onExit} title={t("deckPresenter.exitTitle")} aria-label={t("deckPresenter.exitAria")}>
        <CloseIcon />
      </button>
    </div>
  );
}
