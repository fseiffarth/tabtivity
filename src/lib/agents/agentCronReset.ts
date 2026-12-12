import { resolveResetAt, type UsageReport } from "../../../shared/usageReport";
import { usageWindowKind, SESSION_WINDOW_MS } from "./agentUsageResets";
import type { AgentCronOutcome } from "./agentCronRun";

/**
 * Reset mode of the scheduled warm-up (Manage CLIs → Scheduled warm-up, "As
 * soon as the window resets"), pure half. Plan: `docs/warmup_on_reset_plan.md`.
 *
 * Fixed times open a window when the user chose; this mode keeps one open:
 * when an agent's 5-hour window has run out, it sends the warm-up message so
 * the next window starts right away rather than at the next real prompt.
 *
 * It never sends on a guess. Reading the usage panel is free (`agent_usage`:
 * Claude's print-mode `/usage` and Codex's rate-limit call spend no quota), so
 * every send is preceded by a read that shows no window open. And when the
 * readout does not show the window a send opened, the step falls back to one
 * send per window length rather than one per check: the worst case is a plain
 * 5-hour cadence.
 *
 * Nothing here reads a clock (`agentCron.ts`'s reason). The impure half is
 * `components/layout/AgentCronHost.tsx`.
 */

const MINUTE = 60_000;

/** Wait after a reset before reading again: the CLI's own clock and ours may
 *  disagree by a little, and a read a second early would see the old window. */
export const RESET_SETTLE_MS = 2 * MINUTE;
/** How soon after a send the panel is read again, to pick up the new reset. */
export const VERIFY_AFTER_SEND_MS = 2 * MINUTE;
/** How often an idle or unreadable agent is read again. */
export const IDLE_RECHECK_MS = 30 * MINUTE;
/** Never two sends closer than this, even when the panel says idle. */
export const MIN_SEND_GAP_MS = 30 * MINUTE;
/** A session reset further ahead than one window (plus this slack) is not a
 *  live window: `resolveResetAt` rolls a time-only phrase whose hour has passed
 *  to tomorrow, so a stale "Resets 3pm" read at 15:05 reads as 24 h away. */
const WINDOW_SLACK_MS = 10 * MINUTE;

/** The open session window's reset, or null when no window is open (no
 *  session meter, no reset phrase, or one that is not within a window from
 *  `now`). */
export function openSessionReset(report: UsageReport, now: Date): Date | null {
  let best: Date | null = null;
  for (const meter of report.meters) {
    if (!meter.resets || usageWindowKind(meter.label) !== "session") continue;
    const at = resolveResetAt(meter.resets, now);
    if (!at) continue;
    const ahead = at.getTime() - now.getTime();
    if (ahead <= 0 || ahead > SESSION_WINDOW_MS + WINDOW_SLACK_MS) continue;
    if (!best || at.getTime() < best.getTime()) best = at;
  }
  return best;
}

/** What the host remembers per agent across checks (and reloads). */
export interface ResetChainMemory {
  /** When this mode last sent, ms. */
  lastSentAt?: number;
  /** Whether an open window was read since that send — proof the readout
   *  shows windows, which is what lets the next send follow the reset. */
  sawWindow?: boolean;
}

export interface ResetStepInput {
  /** The parsed panel, or null when the read failed or nothing parsed. */
  report: UsageReport | null;
  now: Date;
  memory: ResetChainMemory;
  /** When the quiet hours `now` falls in end, or null when it is not quiet. */
  quietEndsAt: Date | null;
}

export interface ResetStep {
  send: boolean;
  /** When to read again, ms. */
  nextCheckAt: number;
  /** The open window's reset, when one was read. */
  resetAt: number | null;
  memory: ResetChainMemory;
}

/**
 * One check of one agent: send or not, and when to look again.
 *
 *  1. read failed or unparsed → wait, read again in {@link IDLE_RECHECK_MS};
 *  2. a window is open → wait for its reset (+ {@link RESET_SETTLE_MS});
 *  3. idle → quiet hours wait for their end; a recent send waits out the gap
 *     ({@link MIN_SEND_GAP_MS}, or a whole window when no window was seen
 *     since it); otherwise send and read again in {@link VERIFY_AFTER_SEND_MS}.
 */
export function resetChainStep({ report, now, memory, quietEndsAt }: ResetStepInput): ResetStep {
  const t = now.getTime();
  if (!report || report.unparsed || report.meters.length === 0) {
    return { send: false, nextCheckAt: t + IDLE_RECHECK_MS, resetAt: null, memory };
  }
  const reset = openSessionReset(report, now);
  if (reset) {
    return {
      send: false,
      nextCheckAt: reset.getTime() + RESET_SETTLE_MS,
      resetAt: reset.getTime(),
      memory: { ...memory, sawWindow: true },
    };
  }
  if (quietEndsAt) {
    return { send: false, nextCheckAt: quietEndsAt.getTime(), resetAt: null, memory };
  }
  if (memory.lastSentAt !== undefined) {
    const gap = memory.sawWindow ? MIN_SEND_GAP_MS : SESSION_WINDOW_MS;
    const allowedAt = memory.lastSentAt + gap;
    if (t < allowedAt) {
      return { send: false, nextCheckAt: Math.min(allowedAt, t + IDLE_RECHECK_MS), resetAt: null, memory };
    }
  }
  return {
    send: true,
    nextCheckAt: t + VERIFY_AFTER_SEND_MS,
    resetAt: null,
    memory: { lastSentAt: t, sawWindow: false },
  };
}

/** Refusal codes of `agent_usage` that mean "this CLI can never say": such an
 *  agent runs on the fixed times even in reset mode. */
const NOT_CAPABLE = new Set(["unknown_agent", "no_usage_readout", "cli_not_installed"]);

export function usageNotCapable(code: string | undefined): boolean {
  return code !== undefined && NOT_CAPABLE.has(code);
}

/** A send the backend refused for lack of a one-shot mode ends the agent's
 *  chaining: a CLI can read its quota (`agent_usage`) without having a warm-up
 *  recipe to open the next window with (Antigravity), and asking again every
 *  check would read the panel for nothing. */
export function warmupEndsChaining(outcome: AgentCronOutcome): boolean {
  return outcome === "unsupported";
}
