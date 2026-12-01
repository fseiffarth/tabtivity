// The project screen's ＋ on a tap: a new tab of one agent, straight away. Which
// agent is this phone's own choice — the ★ in the ＋ sheet — and never the
// desktop's: the desktop's default agent (`default_agent_cmd`, flagged
// `default` in the catalog) is only the fallback until one is starred, so the
// phone never writes the desktop's settings. The ★ sits on the sheet's API and
// local-model rows too: the stored value is the agent id, `api:<agent id>` or
// `local:<launch id>`, and a tap starts that row's tab as the row would.

import { useCallback, useEffect, useRef } from "react";
import type { AgentRow } from "./api";
import { HOLD_MS } from "./components/MessageMenu";
import { storageKey } from "../../src/lib/brand";
import { readJson, writeJson, cappedMap } from "../../src/lib/persist";
import { readChoice, writeChoice } from "./prefs";
import type { NewTabLaunch } from "./screens/NewTabSheet";

const anyId = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The agent id this phone starred, or "" for none. */
export function readNewTabAgent(): string {
  return readChoice("newTabAgent", anyId, "");
}

/** The local row's name as it was starred (the launch id is opaque, and the
 * model it drives is only known to the sheet), for the ＋'s tooltip. */
export function readNewTabLabel(): string {
  return readChoice("newTabLabel", (value): value is string => typeof value === "string", "");
}

export function writeNewTabAgent(id: string, label = ""): void {
  writeChoice("newTabAgent", id);
  writeChoice("newTabLabel", label);
}

/** Where a tab on ＋ starts in a box, per box: the opaque place id last picked
 * in the sheet's "Start in", "" for the whole box. This phone's own, kept
 * beside the starred agent and never sent anywhere but as the create's
 * `place`; a place that is no longer listed reads as the whole box
 * ([`rememberedPlace`]). */
const PLACES_KEY = storageKey("mobile.newTabPlace");
const PLACES_CAP = 50;

function readPlaces(): Record<string, string> {
  return readJson(PLACES_KEY, (parsed) => {
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  }, {});
}

/** The place last picked for the box `projectId`, or "" (the whole box). */
export function readNewTabPlace(projectId: string): string {
  return readPlaces()[projectId] ?? "";
}

/** Remember the pick for the box (re-inserted, so the cap drops the stalest). */
export function writeNewTabPlace(projectId: string, place: string): void {
  const places = readPlaces();
  delete places[projectId];
  if (place) places[projectId] = place;
  writeJson(PLACES_KEY, Object.keys(places).length ? cappedMap(places, PLACES_CAP) : undefined);
}

/** Part of `forgetDeviceData`. */
export function forgetNewTabPlaces(): void {
  writeJson(PLACES_KEY, undefined);
}

/** The remembered place if the box still lists it, else "" — the whole box. */
export function rememberedPlace(projectId: string, places: readonly { id: string }[] | undefined): string {
  const place = readNewTabPlace(projectId);
  return place && places?.some((row) => row.id === place) ? place : "";
}

/** The stored value of the ★ on an agent's API row / a local-model row. */
export const apiTarget = (agentId: string): string => `api:${agentId}`;
export const localTarget = (launchId: string): string => `local:${launchId}`;

/** What a tap on ＋ starts. `key` is the stored value the sheet stars by. */
export interface NewTabTarget {
  key: string;
  kind: "agent" | "api" | "local";
  /** Absent for a local-model row, which names no catalog agent. */
  agent?: AgentRow;
  launch?: NewTabLaunch;
  /** The name for the tooltip; for `api` the agent's own, which the caller words. */
  label: string;
}

/** The target a tap on ＋ starts: the starred one while the desktop still
 * offers its agent (a local row cannot be checked without the sheet's
 * `launch-options`, so a vanished one fails at create), else the desktop's
 * default, else the first listed. */
export function newTabTarget(agents: AgentRow[], starred = readNewTabAgent(), starredLabel = readNewTabLabel()): NewTabTarget | undefined {
  if (starred.startsWith("local:")) {
    return { key: starred, kind: "local", launch: { local: starred.slice("local:".length) }, label: starredLabel };
  }
  const api = starred.startsWith("api:");
  const id = api ? starred.slice("api:".length) : starred;
  const agent = agents.find((entry) => entry.id === id);
  if (agent && api) return { key: starred, kind: "api", agent, launch: { api_key: true }, label: agent.label };
  const picked = agent && !api ? agent : agents.find((entry) => entry.default) ?? agents[0];
  return picked ? { key: picked.id, kind: "agent", agent: picked, label: picked.label } : undefined;
}

/** A press that wanders this far is a scroll, not a hold. */
const HOLD_SLOP = 12;

/** A button's tap and hold, apart: `onHold` after `HOLD_MS` of a resting
 * finger (or a right-click, or the system's own long-press `contextmenu`),
 * and the click that ends that press is swallowed rather than also tapping. */
export function useTapHold(onTap: () => void, onHold: () => void) {
  return useTapHolds()(onTap, onHold);
}

/** [`useTapHold`] for many buttons at once (a list's rows): one press is
 * under way at a time, so one timer serves them all; call the returned
 * function per button, in render, with that button's tap and hold. */
export function useTapHolds(): (onTap: () => void, onHold: () => void) => TapHoldHandlers {
  const timer = useRef(0);
  const from = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = 0;
    from.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);
  return (onTap, onHold) => ({
    onPointerDown: (event: React.PointerEvent) => {
      held.current = false;
      if (event.button !== 0) return;
      from.current = { x: event.clientX, y: event.clientY };
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        cancel();
        held.current = true;
        onHold();
      }, HOLD_MS);
    },
    onPointerMove: (event: React.PointerEvent) => {
      const start = from.current;
      if (start && (Math.abs(event.clientX - start.x) > HOLD_SLOP || Math.abs(event.clientY - start.y) > HOLD_SLOP)) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      // The hold is this button's: a chat bubble around it opens no menu too.
      event.stopPropagation();
      // A long-press the timer already answered; a mouse's right-click has no
      // press under way and no click to swallow after it.
      if (held.current) return;
      const pressing = from.current !== null;
      cancel();
      held.current = pressing;
      onHold();
    },
    // A link's click is swallowed too, so a hold on it does not also follow it.
    onClick: (event?: React.MouseEvent) => {
      if (held.current) { held.current = false; event?.preventDefault(); return; }
      onTap();
    },
  });
}

/** What [`useTapHolds`] hands one button. */
export interface TapHoldHandlers {
  onPointerDown: (event: React.PointerEvent) => void;
  onPointerMove: (event: React.PointerEvent) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (event: React.MouseEvent) => void;
  onClick: (event?: React.MouseEvent) => void;
}
