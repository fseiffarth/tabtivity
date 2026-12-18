import { agentDeliveryReady, lastPtyOutputAt, useActivityStore } from "../../stores/activity";
import { draftTyped } from "./promptCount";
import type { ScheduledAgentInput } from "./scheduledAgentInput";

/**
 * The idle gate a host-typed line goes through: the scheduler's
 * (`AgentScheduleHost`) and the helper host's (`TabHelperHost`) share it, so a
 * helper's fixed notice waits exactly as a scheduled prompt does.
 */

export const OUTPUT_SETTLE_MS = 1_200;
/** A Stop must remain current before another prompt can be inserted. */
export const COMPLETION_STABLE_MS = 3_000;

/**
 * Between the submissions of one delivery (a prefix command, then the next, then
 * the message) the tab is given time to act before the following line arrives.
 * The full idle gate is not reusable here: the occurrence is already claimed and
 * `/clear` legitimately leaves the tab busy for a moment, so this waits for the
 * PTY to go quiet and then gives up, rather than abandoning a half-sent
 * delivery.
 */
const PREFACE_SETTLE_MS = 350;
const PREFACE_SETTLE_MAX_MS = 6_000;
const PREFACE_POLL_MS = 100;

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait for a tab to stop producing output, capped so a chatty agent cannot
 *  hold a claimed delivery open indefinitely. */
export async function settleBetweenSubmissions(ptyId: string): Promise<void> {
  const deadline = Date.now() + PREFACE_SETTLE_MAX_MS;
  await sleep(PREFACE_SETTLE_MS);
  while (Date.now() < deadline) {
    const quietFor = Date.now() - (lastPtyOutputAt(ptyId) ?? 0);
    if (quietFor >= PREFACE_SETTLE_MS) return;
    await sleep(PREFACE_POLL_MS);
  }
}

/** The tab may take a scheduled prompt now: the pane is up and settled, the
 * agent has stably finished its turn and is not asking anything, and nothing
 * the user typed waits unsent in its input box — a delivery starts with the
 * line reset, which would wipe it (`draftTyped`). */
export function idleForDelivery(input: ScheduledAgentInput): boolean {
  if (!input.ready() || !agentDeliveryReady(input.ptyId, COMPLETION_STABLE_MS) || draftTyped(input.ptyId)) return false;
  const activity = useActivityStore.getState();
  // `?? 0`, not `?? Date.now()`: a PTY that has produced no output this
  // session has nothing to settle after, and reading "no output" as "output
  // just now" made the gate permanently false — a tab whose whole TUI arrived
  // as a restored snapshot could never be delivered to at all.
  return !activity.busyByTab[input.ptyId]
    && activity.attentionByTab[input.ptyId] !== "decision"
    && Date.now() - (lastPtyOutputAt(input.ptyId) ?? 0) >= OUTPUT_SETTLE_MS;
}
