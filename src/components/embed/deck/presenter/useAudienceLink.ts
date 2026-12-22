/**
 * The audience window: a second OS window (fullscreen on another monitor when
 * there is one) that renders what this window tells it and forwards its own
 * keys back. This window keeps owning the stop — two heaps, one index, so the
 * two displays cannot drift apart (protocol: `lib/viewers/deck/present`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { availableMonitors, getCurrentWindow } from "@tauri-apps/api/window";
import { subscribeTauri } from "../../../../hooks/useTauriListener";
import { useT } from "../../../../lib/i18n";
import type { Deck } from "../../../../lib/viewers/deck/model";
import type { ClipControl } from "../../../../lib/viewers/deck/clipControl";
import { serializeDeck } from "../../../../lib/viewers/deck/sidecar";
import {
  type Blank,
  type NavAction,
  type PresentNav,
  type PresentReady,
  type PresentSeed,
  type PresentState,
  PRESENT_CLOSED,
  PRESENT_NAV,
  PRESENT_READY,
  presentSeedEvent,
  presentStateEvent,
  presenterLabel,
} from "../../../../lib/viewers/deck/present";
import {
  DECK_SCREEN_KEY,
  type MonitorPick,
  readPresentScreen,
  writePresentScreen,
} from "../../../../lib/viewers/pdfPresent";
import { isServerClient } from "../../../../lib/transport/linkState";

export interface AudienceLinkOptions {
  deck: Deck;
  /** The deck's sidecar path: names the window and locates its assets. */
  path: string;
  scope: string | null;
  /** Where the talk is, streamed to the window and carried by each seed. */
  index: number;
  blank: Blank;
  /** Whether the video on screen plays its sound, given only on a video stop:
   *  the audience window plays it, so it rides the state message. */
  sound?: boolean;
  /** The speaker's controls for the clip on screen, given only on a clip stop:
   *  the audience window's copy is paused, re-sped and jumped with this one. */
  clip?: ClipControl;
  /** A key pressed over there; this window decides what it means. */
  onNav: (action: NavAction) => void;
  /** Open the window as the talk starts, as if `D` had been pressed. Read once. */
  openOnStart?: boolean;
}

export interface AudienceLink {
  /** The open window's label, or null. */
  audience: string | null;
  linkError: string | null;
  close: () => void;
  toggle: () => void;
  /** Connected monitors, counted when the window opens; 0 until then. */
  screens: number;
  /** Put the audience window on this window's screen and this window on the
   *  one it left; the audience screen is remembered for the next talk. */
  swapScreens: () => void;
}

/** Connected monitors; 0 when they cannot be counted (the swap stays hidden). */
async function countScreens(): Promise<number> {
  try {
    return (await availableMonitors()).length;
  } catch {
    return 0;
  }
}

const closeWindow = (label: string) =>
  void invoke("close_presenter_window", { label }).catch(() => {
    // A window already gone is the state we wanted.
  });

export function useAudienceLink({
  deck,
  path,
  scope,
  index,
  blank,
  sound,
  clip,
  onNav,
  openOnStart = false,
}: AudienceLinkOptions): AudienceLink {
  const t = useT();
  const [audience, setAudience] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [screens, setScreens] = useState(0);
  const label = useMemo(() => presenterLabel(path), [path]);

  // Read through refs so the callbacks and subscriptions below depend on the
  // window alone. `listen()` is async: every re-subscribe opens a window in
  // which an audience keypress is dropped, and the nav listener used to
  // re-subscribe on every toggle of the second display (TODO V #122).
  const audienceRef = useRef(audience);
  audienceRef.current = audience;
  const labelRef = useRef(label);
  labelRef.current = label;
  const onNavRef = useRef(onNav);
  onNavRef.current = onNav;
  // Seeding carries the index but must not depend on it, or every keypress of
  // the talk would re-serialize the whole deck.
  const whereRef = useRef({ index, blank, sound, clip });
  whereRef.current = { index, blank, sound, clip };
  const mountedRef = useRef(true);

  const open = useCallback(async () => {
    setLinkError(null);
    // The browser client has one window: say so instead of failing to open one.
    if (isServerClient()) {
      setLinkError(t("deckPresenter.browserOneScreen"));
      return;
    }
    // This call's own label, captured before the await: the window opened even
    // if the deck is renamed meanwhile.
    const opening = labelRef.current;
    try {
      await invoke("open_presenter_window", { label: opening, monitor: readPresentScreen(DECK_SCREEN_KEY) });
      // Torn down while the window was still coming up: the unmount close saw no
      // audience yet, so close the window that just landed.
      if (!mountedRef.current) {
        closeWindow(opening);
        return;
      }
      setAudience(opening);
      void countScreens().then((n) => mountedRef.current && setScreens(n));
      // Take focus back: over there N, G, D and digit-goto are inert, so the
      // speaker's next keys would land on the projector and do nothing (TODO V
      // #103c). The audience window still forwards the keys it claims.
      await getCurrentWindow().setFocus().catch(() => {});
    } catch (e) {
      setLinkError(t("deckPresenter.linkErrorMsg", { msg: e instanceof Error ? e.message : String(e) }));
    }
  }, [t]);

  // Close the window actually opened, not `presenterLabel(path)` now: a deck
  // renamed mid-talk changes the label.
  const close = useCallback(() => {
    const opened = audienceRef.current;
    setAudience(null);
    if (opened) closeWindow(opened);
  }, []);

  const toggle = useCallback(() => {
    if (audienceRef.current) close();
    else void open();
  }, [close, open]);

  const swapScreens = useCallback(() => {
    const opened = audienceRef.current;
    if (!opened) return;
    void invoke<MonitorPick | null>("presenter_swap_screens", { label: opened })
      .then((pick) => {
        if (pick) writePresentScreen(pick, DECK_SCREEN_KEY);
        // The moved console keeps the keys, as after opening (TODO V #103c).
        return getCurrentWindow().setFocus();
      })
      .catch(() => {});
  }, []);

  const seed = useCallback(() => {
    if (!audience) return;
    const payload: PresentSeed = {
      path,
      scope,
      // The sidecar text, not the live object: the one shape both windows agree
      // on, and this window may hold edits the autosave has not written yet.
      deck: serializeDeck(deck),
      index: whereRef.current.index,
      blank: whereRef.current.blank,
      // The window may open or reload mid-clip: its state message went out
      // before it listened, so the seed has to carry the live sound too.
      ...(whereRef.current.sound === undefined ? {} : { sound: whereRef.current.sound }),
      ...(whereRef.current.clip === undefined ? {} : { clip: whereRef.current.clip }),
    };
    void emit(presentSeedEvent(audience), payload);
  }, [audience, deck, path, scope]);

  // Seed when the window asks (it asks until answered) and whenever the deck
  // changes under an open window.
  useEffect(() => {
    if (!audience) return;
    return subscribeTauri(() =>
      listen<PresentReady>(PRESENT_READY, (e) => {
        if (e.payload.label === audience) seed();
      }),
    );
  }, [audience, seed]);

  useEffect(() => {
    seed();
  }, [seed]);

  // Where we are: small and frequent, while the seed carries the deck.
  useEffect(() => {
    if (!audience) return;
    // `sound` rides along only on a video stop and `clip` on a clip stop, so the
    // message is the old one elsewhere.
    const state: PresentState = { index, blank };
    if (sound !== undefined) state.sound = sound;
    if (clip !== undefined) state.clip = clip;
    void emit(presentStateEvent(audience), state);
  }, [audience, index, blank, sound, clip]);

  useEffect(() => {
    if (!audience) return;
    return subscribeTauri(() =>
      listen<PresentNav>(PRESENT_NAV, (e) => {
        if (e.payload.label === audience) onNavRef.current(e.payload.action);
      }),
    );
  }, [audience]);

  // Closed from the WM: drop back to one screen.
  useEffect(() => {
    if (!audience) return;
    return subscribeTauri(() =>
      listen<{ label: string }>(PRESENT_CLOSED, (e) => {
        if (e.payload.label === audience) setAudience(null);
      }),
    );
  }, [audience]);

  // Unmount (the tab closed, the deck reloaded) must not leave a window on the
  // projector; `mountedRef` also lets an open still in flight close what it lands.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (audienceRef.current) closeWindow(audienceRef.current);
    };
  }, []);

  // Once per talk, so D closing the window is not undone by a re-render. An open
  // that lands after a StrictMode remount still shows: `mountedRef` is true again.
  const startedRef = useRef(!openOnStart);
  useEffect(() => {
    if (startedRef.current || isServerClient()) return;
    startedRef.current = true;
    void open();
  }, [open]);

  return { audience, linkError, close, toggle, screens, swapScreens };
}
