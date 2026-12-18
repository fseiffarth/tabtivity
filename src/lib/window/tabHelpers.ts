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
