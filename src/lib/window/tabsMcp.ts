/**
 * The typed invoke surface for tab messaging (`services::tabs_mcp`,
 * `commands/tabs_mcp.rs`): agent tabs of one project leave each other short
 * plain-text messages through the `-tabs` MCP lane, and the window shows every
 * one of them. Message text is agent-authored: it is rendered as plain React
 * text and never put into a prompt. What a prompt may carry is the host's
 * fixed `notice`, returned by `deliverTabMessages` and `claimTabMessageWakes`.
 */

import { invoke } from "@tauri-apps/api/core";

/** `services::tabs_mcp::CHANGED_EVENT`. */
export const TABS_MCP_CHANGED = "tabs-mcp-changed";

/** Who wrote a message, decided by the app from the way it came in. */
export type TabMessageKind = "tab" | "user" | "host";

/** One message (`services::tabs_mcp::MessageView`). Tab ids are saved
 *  workspace tab ids (`TabEntry.id`), never handles. An empty `fromTab` is a
 *  `user` or `host` message, an empty `toTab` a post on the board. The fields
 *  after `read` are always sent by this backend; they are optional here so
 *  older fixtures and consumers of the tab-to-tab fold keep compiling. */
export interface TabMessage {
  id: string;
  fromTab: string;
  toTab: string;
  /** RFC 3339, UTC. */
  sentAt: string;
  replyTo?: string;
  /** Written by the sending agent (`kind` tab): shown as plain text only.
   *  Empty for a host event. */
  text: string;
  /** The recipient acked it (a board post: somebody did). */
  read: boolean;
  kind?: TabMessageKind;
  /** A post to every tab of the class. */
  board?: boolean;
  /** `cloud`, `local` or `locked:<project>`. */
  class?: string;
  sentAtMs?: number;
  /** A host event's structured fields (saved tab ids, not handles). */
  event?: Record<string, unknown>;
  /** The sender's hops when it wrote it. */
  depth?: number;
  /** Saved tab ids that read it. */
  readBy?: string[];
}

/** What one live tab claims it is working on (`tabs_claim`): a courtesy, never a lock. */
export interface TabMessagesClaim {
  /** The claiming saved tab id. */
  tab: string;
  class: string;
  /** Project-relative; a trailing `/` marks a folder. */
  paths: string[];
  note?: string;
  /** Milliseconds since the epoch, of the last `tabs_claim`. */
  atMs: number;
}

/** The board's round counter and Stop (`tabs_mcp_board`). */
export interface TabMessagesBoard {
  /** False when the mailbox file cannot be read: offer Clear. */
  available: boolean;
  /** Stop is on: no automatic turn is claimed for the scope. */
  held: boolean;
  /** The highest hop count among the scope's live tabs. */
  round: number;
  maxRounds: number;
  /** Absent on an older backend. */
  claims?: TabMessagesClaim[];
}

/** What one live tab's conversation edited and has not committed
 *  (`tabs_mcp_changed`): project-relative paths, a floor (shell edits are not
 *  attributed). A tab without a reading is absent. */
export interface TabMessagesChanged {
  tabs: { tab: string; files: string[] }[];
  /** The time budget ran out before every tab was read. */
  partial: boolean;
}

/** What the window queues after the user's post. */
export interface TabMessagesPost {
  notice: string;
  scheduleTargetIds: string[];
}

/** What Deliver queues: the host's fixed notice for one schedule target. */
export interface TabMessagesDelivery {
  notice: string;
  scheduleTargetId: string;
}

/** The idle wake's claims for one project. */
export interface TabMessagesWake {
  notice: string;
  scheduleTargetIds: string[];
}

/** `scope`'s messages, oldest first (all, or those `tabId` sent or received).
 *  Resolves `[]` on a backend without the command (an older build). */
export async function tabMessages(scope: string, tabId?: string): Promise<TabMessage[]> {
  try {
    return (await invoke<TabMessage[] | null>("tabs_mcp_traffic", { scope, tabId: tabId ?? null })) ?? [];
  } catch {
    return [];
  }
}

/** The user posts into the lane (`kind` user): to one tab (`toTabId`, a saved
 *  tab id) or to the board. Rejects with `off`, `invalid`, `too_large`,
 *  `not_found`, `inbox_full` or `unavailable`. Queue `notice` through each
 *  returned schedule target's idle gate; the text itself is never typed. */
export function postTabMessage(scope: string, text: string, toTabId?: string): Promise<TabMessagesPost> {
  return invoke<TabMessagesPost>("tabs_mcp_post", { scope, toTabId: toTabId ?? null, text });
}

/** The board's round counter and Stop for `scope` (null on an older backend). */
export async function tabMessagesBoard(scope: string): Promise<TabMessagesBoard | null> {
  try {
    const board = await invoke<TabMessagesBoard | null>("tabs_mcp_board", { scope });
    return board && typeof board === "object" ? board : null;
  } catch {
    return null;
  }
}

/** What each live tab of `scope` changed (null on an older backend). Asked
 *  only while a Board is on screen. */
export async function tabMessagesChanged(scope: string): Promise<TabMessagesChanged | null> {
  try {
    const view = await invoke<TabMessagesChanged | null>("tabs_mcp_changed", { scope });
    return view && Array.isArray(view.tabs) ? view : null;
  } catch {
    return null;
  }
}

/** Stop (`true`) or Resume (`false`) the automatic turns of `scope`. */
export function holdTabMessages(scope: string, hold: boolean): Promise<void> {
  return invoke<void>("tabs_mcp_hold", { scope, hold });
}

/** The notice and the tab's schedule target for the user's Deliver click.
 *  Rejects with `off`, `nothing_unread` or `not_found`. */
export function deliverTabMessages(scope: string, tabId: string): Promise<TabMessagesDelivery> {
  return invoke<TabMessagesDelivery>("tabs_mcp_deliver", { scope, tabId });
}

/** Empty `scope`'s mailbox; how many messages went. */
export function clearTabMessages(scope: string): Promise<number> {
  return invoke<number>("tabs_mcp_clear", { scope });
}

/** The per-project idle wake's claims (empty when its opt-in is off). */
export async function claimTabMessageWakes(scope: string): Promise<TabMessagesWake | null> {
  try {
    return await invoke<TabMessagesWake>("tabs_mcp_wake_claim", { scope });
  } catch {
    return null;
  }
}

/** Whether some project opts in to the idle wake (set by `TabMessagesHost`):
 *  only then does the window report the user's typing below. */
let wakeActive = false;
/** When each PTY's typing was last reported (throttled). */
const humanReported = new Map<string, number>();
const HUMAN_REPORT_MS = 2000;

export function setTabMessagesWakeActive(active: boolean): void {
  wakeActive = active;
  if (!active) humanReported.clear();
}

/**
 * The user typed into PTY `ptyId` (desktop or phone; called from
 * `noteInputFrom`): a turn the user started, so the tab's wake-started turn is
 * over and what it sends next may wake its recipient again
 * (`tabs_mcp::human_input`). Reported only while a project opts in to the
 * wake, at most once per {@link HUMAN_REPORT_MS} per PTY.
 */
export function noteTabMessagesHumanInput(ptyId: string, now = Date.now()): void {
  if (!wakeActive) return;
  const last = humanReported.get(ptyId);
  if (last !== undefined && now - last < HUMAN_REPORT_MS) return;
  humanReported.set(ptyId, now);
  invoke("tabs_mcp_human_input", { id: ptyId }).catch(() => {
    // An older backend: nothing to end.
  });
}
