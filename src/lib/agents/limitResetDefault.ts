import { nextUsageReset, parseUsageReport } from "../../../shared/usageReport";
import { readableScreen } from "../../../mobile-web/src/terminal/readableScreen";
import { terminalFor } from "../terminal/terminalRegistry";
import type { ContinueStatus } from "../../stores/agents/agentContinue";
import { readAgentUsage } from "./agentUsage";
import { limitNoticeReset } from "./limitHandoff";

/** How long after a usage limit resets a scheduled prompt goes in by default:
 *  the schedule form's "In …" prefill when the tab's CLI has hit its limit. */
export const AFTER_RESET_MINUTES = 10;

/** How long after the window rolls over auto-continue's `continue` goes in. It
 *  lives here (and is re-exported by `AgentContinueHost`) because an armed
 *  continue's `armedAt` includes it, and the reset is `armedAt` minus it. */
export const CONTINUE_DELAY_MS = 60_000;

/** A usage limit the tab has hit, and the moment it lifts. */
export interface LimitReset {
  at: Date;
  /** The CLI's own words for the time, when it gave any ("6:20pm"). */
  resets?: string;
}

/** The tab's screen as plain text, as `AgentContinueHost` reads it; empty when
 *  the tab has no live terminal in this window. */
export function readTabScreen(projectId: string, tabKey: string): string {
  const term = terminalFor(`${projectId}:${tabKey}`);
  if (!term) return "";
  return readableScreen(term.buffer.active, 25, { plain: true }).lines.map((row) => row.text).join("\n");
}

/**
 * The reset of a usage limit the tab has visibly hit, from what is already in
 * memory: the notice's own time on the screen, else the reset an armed
 * auto-continue was placed off. A reset that has passed, or none placeable, is
 * `null`. An armed status sourced from a screen notice that named no time
 * carries only its retry time, which is not a reset, so it is not used.
 */
export function limitResetFor(input: {
  screen: string;
  continueStatus?: ContinueStatus;
  now: Date;
}): LimitReset | null {
  const { screen, continueStatus, now } = input;
  const notice = limitNoticeReset(screen, now);
  if (notice?.at && notice.at.getTime() > now.getTime()) return { at: notice.at, resets: notice.resets };
  // A continue armed off the transcript stands on a limit the tab really hit.
  if (continueStatus?.phase === "armed" && continueStatus.source === "transcript") {
    return continueStatus.resetAt !== undefined && continueStatus.resetAt > now.getTime()
      ? { at: new Date(continueStatus.resetAt), resets: continueStatus.resets }
      : null;
  }
  if (continueStatus?.phase === "armed" && continueStatus.armedAt !== undefined) {
    // Auto-continue arms off a panel's next rollover whether or not any meter
    // is spent, so a panel-armed status is a hit only beside a notice on
    // screen. A screen-armed one is a hit by construction, but only one that
    // placed a time: without `resets` its `armedAt` is a retry, not a reset.
    const placed = continueStatus.source === "screen"
      ? continueStatus.resets !== undefined
      : notice !== null;
    const at = new Date(continueStatus.armedAt - CONTINUE_DELAY_MS);
    if (placed && at.getTime() > now.getTime()) return { at, resets: continueStatus.resets };
  }
  return null;
}

/** `limitResetFor`, plus — only when a notice is on screen without a time and
 *  nothing armed gave one — the CLI's usage panel, as `AgentContinueHost.arm`
 *  reads it. A panel that merely names a future reset is not a limit hit, so
 *  without a notice this never asks. */
export async function limitResetWithPanel(input: {
  screen: string;
  continueStatus?: ContinueStatus;
  now: Date;
  cmd: string;
}): Promise<LimitReset | null> {
  const known = limitResetFor(input);
  if (known) return known;
  if (!limitNoticeReset(input.screen, input.now)) return null;
  const report = await readAgentUsage(input.cmd);
  if (!report.supported || !report.raw) return null;
  const reset = nextUsageReset(parseUsageReport(report.raw), input.now);
  return reset ? { at: reset.at, resets: reset.resets } : null;
}

/** The form's prefill for "reset + `AFTER_RESET_MINUTES`", counted from `now`. */
export interface AfterResetDefault {
  /** The instant to send at, whole minutes (rounded up, so never before the offset). */
  at: Date;
  /** The "In … h … min" box values: the rounded-up delay to `at`. */
  hours: string;
  minutes: string;
}

/** `reset + 10 min` as the "In …" boxes would show it, or `null` when it has
 *  already passed. */
export function afterResetDefault(resetAt: Date, now: Date): AfterResetDefault | null {
  // Up to a whole minute: a stored one-time instant has minute resolution.
  const target = Math.ceil((resetAt.getTime() + AFTER_RESET_MINUTES * 60_000) / 60_000) * 60_000;
  const delay = Math.ceil((target - now.getTime()) / 60_000);
  if (delay <= 0) return null;
  return {
    at: new Date(target),
    hours: String(Math.floor(delay / 60)),
    minutes: String(delay % 60),
  };
}
