/**
 * The talks a deck presenter is running right now, as the phone's clicker
 * reads them (`docs/phone_deck_plan.md` decision 9, Step 3).
 *
 * Each presenter (the editor's tab or the speaker window) publishes its state on
 * `DECK_REMOTE_STATE`; the main window — the only one with the phone bridge —
 * keeps the latest row per talk id here. A talk not heard from within
 * `REMOTE_EXPIRY_MS` is dropped on read (a presenter window killed by the window
 * manager sends no `ended`), so an expired row is never answered from and no
 * timer is needed.
 */

import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../hooks/useTauriListener";
import {
  DECK_REMOTE_STATE,
  REMOTE_EXPIRY_MS,
  type RemoteStateEvent,
  type RemoteTalkState,
} from "../lib/viewers/deck/present";

interface DeckRemoteStore {
  talks: Record<string, RemoteTalkState & { seenAt: number }>;
  /** Take one published event; `now` is this window's clock. */
  ingest: (event: unknown, now?: number) => void;
  clear: () => void;
}

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** A published row, or null when it is not one (it crossed an event bus). */
export function parseRemoteEvent(raw: unknown): RemoteStateEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.talk !== "string" || r.talk === "") return null;
  if (r.ended === true) return { talk: r.talk, ended: true };
  if (typeof r.scope !== "string" || typeof r.name !== "string" || typeof r.notes !== "string") return null;
  if (![r.slide, r.total, r.step, r.steps, r.stop, r.elapsedMs].every(isCount)) return null;
  if (typeof r.black !== "boolean" || typeof r.paused !== "boolean") return null;
  return {
    talk: r.talk,
    scope: r.scope,
    name: r.name,
    ...(typeof r.path === "string" && r.path !== "" ? { path: r.path } : {}),
    slide: r.slide as number,
    total: r.total as number,
    step: r.step as number,
    steps: r.steps as number,
    ...(isCount(r.overlay) && isCount(r.overlays) ? { overlay: r.overlay, overlays: r.overlays } : {}),
    stop: r.stop as number,
    notes: r.notes,
    black: r.black,
    elapsedMs: r.elapsedMs as number,
    paused: r.paused,
    at: typeof r.at === "number" ? r.at : 0,
  };
}

export const useDeckRemoteStore = create<DeckRemoteStore>((set) => ({
  talks: {},
  ingest: (raw, now = Date.now()) => {
    const event = parseRemoteEvent(raw);
    if (!event) return;
    set((s) => {
      const talks = { ...s.talks };
      for (const [id, row] of Object.entries(talks)) if (now - row.seenAt > REMOTE_EXPIRY_MS) delete talks[id];
      if ("ended" in event) delete talks[event.talk];
      else talks[event.talk] = { ...event, seenAt: now };
      return { talks };
    });
  },
  clear: () => set({ talks: {} }),
}));

/** The live talks of one project, oldest published first; each running clock
 *  carries on from its publication so the answer is the time *now*. */
export function liveTalks(scope: string, now: number = Date.now()): RemoteTalkState[] {
  return Object.values(useDeckRemoteStore.getState().talks)
    .filter((row) => row.scope === scope && now - row.seenAt <= REMOTE_EXPIRY_MS)
    .sort((a, b) => a.seenAt - b.seenAt || a.talk.localeCompare(b.talk))
    .map(({ seenAt, ...row }) => ({
      ...row,
      elapsedMs: row.paused ? row.elapsedMs : row.elapsedMs + Math.max(0, now - seenAt),
    }));
}

/** Follow the presenters' events until the returned stop; the registry is
 *  emptied with it. Started only while the phone host is on. */
export function watchDeckRemote(): () => void {
  const stop = subscribeTauri(() =>
    listen<unknown>(DECK_REMOTE_STATE, (event) => useDeckRemoteStore.getState().ingest(event.payload)),
  );
  return () => {
    stop();
    useDeckRemoteStore.getState().clear();
  };
}
