/**
 * The context left a chat shows, as "63%": the figure of the CLI's own status
 * line (`line`), or the stored session's (`usage.contextLeft`) where the line
 * has none. For Claude the stored one comes first: it is the share of the
 * model's whole window, while the `remaining_percentage` Claude hands a status
 * line counts down to its auto-compact window (2.1.352: 37k tokens of a 1M
 * window read as 9% used, about 400k).
 */
export function shownContextLeft(agent: string, line: string | undefined, stored: number | undefined): string | undefined {
  const own = stored != null ? `${stored}%` : undefined;
  return agent === "claude" ? own ?? line : line ?? own;
}

/**
 * The share of the context window left, as a bar's fill: the number in a
 * "63%" the facts row prints (`shownContextLeft`). Anything that is not a
 * percentage draws no bar: a missing reading is omitted, never a zero.
 */
export function contextMeterPercent(contextLeft: string | undefined): number | null {
  const match = contextLeft && /^(\d{1,3}(?:\.\d+)?)\s*%$/u.exec(contextLeft.trim());
  if (!match) return null;
  const percent = Number(match[1]);
  return percent >= 0 && percent <= 100 ? percent : null;
}

/** Below this share left the meter takes the "high" style the limit bars use. */
export const CONTEXT_LOW_PERCENT = 10;
