/**
 * The typed invoke surface for helper requests (`services::tab_helpers`,
 * `commands/tabs_mcp.rs`): an agent tab asks, through `tabs_helper`, for a
 * helper subagent on another CLI or model, and nothing starts until the user
 * approves it on a card (or the project's `tab_helpers_auto` switch does, inside
 * the limits). Everything an agent wrote here (label, task) is untrusted text:
 * show it as plain React text. What launches a helper (arguments, folder, uid)
 * never crosses to the renderer; the host builds it from its own record.
 */

import { invoke } from "@tauri-apps/api/core";

export type TabHelperState = "pending" | "live" | "ended";

/** One helper (`services::tab_helpers::HelperView`). */
export interface TabHelper {
  /** `h_` + 16 hex. */
  id: string;
  /** The handle the asking tab's transcript lists it under: how the Reader
   *  matches the open conversation to this record. */
  token: string;
  /** The project the asking tab belongs to. */
  scope: string;
  /** The asking tab's saved tab id. */
  parentTab: string;
  /** The registry CLI's binary name. */
  cli: string;
  model?: string;
  label: string;
  /** What it is to do, as the asker wrote it. */
  task: string;
  /** Milliseconds since the epoch. */
  requestedAt: number;
  state: TabHelperState;
  endedAt?: number;
  /** A live helper whose own CLI's hook last said its turn waits on the
   *  user's decision. Absent: not waiting, or its CLI reports no turn state
   *  (never read as "fine"). */
  waiting?: boolean;
}

/** Whether a live helper of the tab with saved id `tabId` in `scope` waits on
 *  the user's decision. An absent reading is no, and no mark. */
export function helperWaitsFor(helpers: readonly TabHelper[], scope: string, tabId: string | undefined): boolean {
  return !!tabId && helpers.some((h) => h.state === "live" && h.waiting === true && h.scope === scope && h.parentTab === tabId);
}

/** Every helper of the scopes this window's backend has loaded, or of one
 *  scope; `[]` on a backend without the command. */
export async function tabHelpers(scope?: string): Promise<TabHelper[]> {
  try {
    const rows = await invoke<TabHelper[] | null>("tabs_mcp_helper_requests", { scope: scope ?? null });
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/** The user's decision on a pending request. `cli` / `model` carry what was
 *  changed on the card (`model: ""` clears it). Rejects with `not_found`,
 *  `invalid`, `limit` or `unavailable`. */
export function decideTabHelper(id: string, approve: boolean, edits: { cli?: string; model?: string } = {}): Promise<TabHelper> {
  return invoke<TabHelper>("tabs_mcp_helper_decide", { id, approve, cli: edits.cli ?? null, model: edits.model ?? null });
}

/** End a live helper. Rejects with `not_found` unless it is live. */
export function endTabHelper(id: string): Promise<TabHelper> {
  return invoke<TabHelper>("tabs_mcp_helper_end", { id });
}

/** What the window spawns for a live helper (`tabs_mcp_helper_launch`), built
 *  backend-side from the helper's own record. */
export interface TabHelperLaunch {
  ptyId: string;
  cmd: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  /** The key the pane registers its prompt input under (the helper id). */
  targetId: string;
  /** Another browser page runs it (one server, several pages): never spawn it
   *  here, only attach to look. Absent or false on the desktop. */
  attach?: boolean;
}

/** The launch of a live helper; rejects with `not_found` once it ended. */
export function launchTabHelper(id: string): Promise<TabHelperLaunch> {
  return invoke<TabHelperLaunch>("tabs_mcp_helper_launch", { id });
}

/** One notice to type: into a helper's own pane (`helper`, `targetId` its id) or
 *  into its asker's tab (`targetId` the tab's schedule target). */
export interface TabHelperNotice {
  targetId: string;
  helper: boolean;
}

export interface TabHelperTick {
  /** The fixed host sentence: the only text ever typed for a helper. */
  notice: string;
  deliveries: TabHelperNotice[];
}

/** The host's pass over a scope's live helpers (their task, `done` / `failed`
 *  events, the notices to type); empty on a backend without the command. */
export async function tickTabHelpers(scope: string): Promise<TabHelperTick> {
  try {
    const tick = await invoke<TabHelperTick | null>("tabs_mcp_helper_tick", { scope });
    return tick && Array.isArray(tick.deliveries) ? tick : { notice: "", deliveries: [] };
  } catch {
    return { notice: "", deliveries: [] };
  }
}
