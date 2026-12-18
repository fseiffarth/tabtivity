import { useT } from "../../lib/i18n";

interface Props {
  percentage: number | null;
  /** True whenever the machine is drawing from mains power — a live charge in
   *  progress, or already full and just sitting on the charger. Drives the
   *  bolt overlay independent of whether the battery itself is still filling. */
  plugged: boolean;
}

/** Interior fill span of the body rect below, in SVG units. Fill grows upward
 *  from FILL_BOTTOM, so a vertical battery reads top-empty/bottom-full. */
const FILL_X = 9;
const FILL_WIDTH = 6;
const FILL_BOTTOM = 19;
const FILL_MAX_HEIGHT = 12;

function batteryTone(percentage: number | null, plugged: boolean): "low" | "medium" | "plugged" | null {
  if (plugged) return "plugged";
  if (percentage == null) return null;
  if (percentage <= 15) return "low";
  if (percentage <= 40) return "medium";
  return null;
}

export function BatteryIndicator({ percentage, plugged }: Props) {
  const t = useT();
  const pct = percentage == null ? null : Math.round(Math.min(100, Math.max(0, percentage)));
  const tone = batteryTone(percentage, plugged);
  const label =
    pct == null
      ? t("batteryIndicator.unknown")
      : `${pct}%${plugged ? t("batteryIndicator.pluggedSuffix") : ""}`;
  // A near-empty battery still shows a sliver so the icon reads as "a battery", not an empty box.
  const fillHeight = pct == null ? FILL_MAX_HEIGHT : Math.max(1, (pct / 100) * FILL_MAX_HEIGHT);
  const fillY = FILL_BOTTOM - fillHeight;

  return (
    <svg
      className={`battery-icon${tone ? ` ${tone}` : ""}`}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label={label}
    >
      <title>{label}</title>
      {/* charge level: a tint, so the icon stays line art like its neighbours and the bolt reads on top */}
      <rect x={FILL_X} y={fillY} width={FILL_WIDTH} height={fillHeight} rx="0.8" fill="currentColor" opacity="0.35" />
      {/* the shared icon set's line (`common/icons/Icon`) */}
      <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        {/* body and terminal */}
        <rect x="7" y="5" width="10" height="16" rx="1.8" />
        <path d="M10.25 2.75h3.5" />
        {/* energy bolt: on whenever the machine is running off mains, not just while the battery is actively filling */}
        {plugged && <path d="M12.75 9.25l-2.5 3.9h3.5l-2.5 3.9" />}
      </g>
    </svg>
  );
}
