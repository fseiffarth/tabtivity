/**
 * The phone as a clicker, presenter side. While a talk runs (in the editor's tab
 * or in the speaker window) it publishes where it is on a global event and obeys
 * a press addressed to its own talk id.
 *
 * The id is minted when the presenter mounts, not derived from the deck's path:
 * it is the only identity that crosses to the phone. Presses enter through the
 * same `onNav` the audience window's keys use, so builds, a blanked screen's
 * swallowed first press and the `from` check (a double tap moves one stop) are
 * the presenter's one set of rules. Wire: `lib/viewers/deck/present`.
 */

import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { useTauriListener } from "../../../../hooks/useTauriListener";
import type { Deck, Stop } from "../../../../lib/viewers/deck/model";
import {
  type Blank,
  type NavAction,
  type RemoteStateEvent,
  DECK_REMOTE_CMD,
  DECK_REMOTE_STATE,
  REMOTE_HEARTBEAT_MS,
  parseRemoteCommand,
  remoteNav,
} from "../../../../lib/viewers/deck/present";
import type { TalkClock } from "../../../../lib/viewers/talkClock";
import { remoteTalkState } from "./presenterLogic";

export interface RemoteLinkOptions {
  deck: Deck;
  stops: readonly Stop[];
  /** The (clamped) stop index the talk is on. */
  at: number;
  path: string;
  /** The owning project's id; null (the root console) publishes nothing. */
  scope: string | null;
  blank: Blank;
  clock: TalkClock;
  /** Where a press goes: the presenter's own navigation. */
  onNav: (action: NavAction) => void;
}

function mintTalkId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** An emit with no event bus (a browser client, a test double) is not an error. */
function publish(payload: RemoteStateEvent): void {
  try {
    void Promise.resolve(emit(DECK_REMOTE_STATE, payload)).catch(() => undefined);
  } catch {
    // No bus: nobody is listening.
  }
}

export function useRemoteLink(options: RemoteLinkOptions): void {
  const { deck, stops, at, path, scope, blank, clock, onNav } = options;
  const talkRef = useRef<string | null>(null);
  talkRef.current ??= mintTalkId();
  const latest = useRef(options);
  latest.current = options;
  const onNavRef = useRef(onNav);
  onNavRef.current = onNav;
  const on = scope !== null;

  const send = () => {
    const o = latest.current;
    if (o.scope === null || talkRef.current === null) return;
    const state = remoteTalkState(talkRef.current, o.scope, o.path, o.deck, o.stops, o.at, o.blank, o.clock, Date.now());
    if (state) publish(state);
  };

  // On every change of what the phone shows (the elapsed time ticks in the
  // heartbeat and on the phone, not here).
  const blankOn = blank !== null;
  useEffect(() => {
    send();
    // `send` reads the latest options through the ref.
  }, [on, deck, stops, at, path, scope, blankOn, clock]);

  // The heartbeat keeps a quiet talk listed; the end tells the registry at once.
  useEffect(() => {
    if (!on) return;
    const tick = window.setInterval(send, REMOTE_HEARTBEAT_MS);
    const talk = talkRef.current;
    return () => {
      window.clearInterval(tick);
      if (talk) publish({ talk, ended: true });
    };
  }, [on]);

  useTauriListener(
    () =>
      on
        ? listen<unknown>(DECK_REMOTE_CMD, (event) => {
            const cmd = parseRemoteCommand(event.payload);
            if (!cmd || cmd.talk !== talkRef.current) return;
            onNavRef.current(remoteNav(cmd.action, cmd.from, latest.current.blank));
          })
        : Promise.resolve(() => {}),
    [on],
  );
}
