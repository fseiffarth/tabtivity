/**
 * The clip the next press plays, running in the speaker's Next preview: the
 * GIF or video itself, silent and looping, so the speaker sees the motion
 * before the room does instead of a still of the slide after it.
 *
 * Its own copy, never the talk's: it reads the clip the talk already holds
 * (`useDeckGifs`/`useDeckVideos` keep the clip after this stop loaded), opens
 * its own GIF stream or `<video>`, owns no advance and reports nothing. Shown
 * only while the next stop is the clip, so at most one preview decodes at a
 * time.
 */

import { useMemo } from "react";
import { type Interstitial, isVideoInterstitial } from "../../../../lib/viewers/deck/model";
import type { DecodedGif } from "../gifPlayback";
import { gifKey } from "../deckAssets";
import { InterstitialView } from "../DeckSlideView";
import { VideoInterstitialView } from "../VideoInterstitialView";

export interface PresenterNextClipProps {
  clip: Interstitial;
  gifs: ReadonlyMap<string, DecodedGif>;
  failedGifs?: ReadonlySet<string>;
  videos?: ReadonlyMap<string, string>;
  failedVideos?: ReadonlySet<string>;
  /** Where a video that cannot play finds its saved poster still. */
  deckPath: string;
  scope: string | null;
}

const noop = () => {};

export function PresenterNextClip({ clip, gifs, failedGifs, videos, failedVideos, deckPath, scope }: PresenterNextClipProps) {
  // A preview loops whatever the clip does in the talk: one that plays once
  // and holds, or hands on after its passes, would stand still in the corner
  // of the speaker's eye for most of the slide.
  const looping = useMemo<Interstitial>(() => ({ ...clip, advance: { on: "manual" }, loop: undefined }), [clip]);
  const key = gifKey(clip);
  return (
    <div className="deck-presenter-next-clip" style={{ background: clip.background }}>
      {isVideoInterstitial(clip) ? (
        <VideoInterstitialView
          clip={looping}
          url={videos?.get(key)}
          failed={failedVideos?.has(key) ?? false}
          deckPath={deckPath}
          scope={scope}
          sound={false}
          drivesAdvance={false}
          onEnded={noop}
        />
      ) : (
        <InterstitialView
          gif={gifs.get(key)}
          src={clip.src}
          failed={failedGifs?.has(key) ?? false}
          fit={clip.fit}
          background={clip.background}
          advance={looping.advance}
          onEnded={noop}
          drivesAdvance={false}
        />
      )}
    </div>
  );
}
