import { cockpitBadge, type CockpitBadgeInput } from "./decisions";

/**
 * How many agents wait on the user: asking, an agent-reported question, an
 * interrupted turn, a schedule proposal. The one number behind the side
 * panel's Inbox badge and the top bar's "need you" button, so the two never
 * differ. Root approvals are left out: they are no row of the Inbox (the
 * cockpit's own badge counts them).
 */
export function needYouCount(input: Omit<CockpitBadgeInput, "approvals">): number {
  return cockpitBadge({ ...input, approvals: 0 }).total;
}
