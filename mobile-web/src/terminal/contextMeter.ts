/**
 * The share of the context window left, as a bar's fill: the number in a
 * "63%" the facts row prints (the CLI's own status line, or the record
 * `usage.contextLeft` fills where the line has none). Anything that is not a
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
