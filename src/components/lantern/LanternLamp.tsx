import { forwardRef, type HTMLAttributes, type ReactNode, type Ref } from "react";
import type { LanternLook } from "../../lib/lantern/look";

/**
 * The one lantern (`docs/lantern_ui_concept.md` §5.1), drawn the same on the
 * desktop and the phone: a halo sibling whose opacity breathes, a ring (dotted
 * and turning while work goes on), a core with the CLI's monogram, and the
 * flame / unread marks. Styled by `styles/lantern-lamp.css`, which also stops
 * every loop under calm (`[data-calm]`, reduced motion, the CPU paint path,
 * Energy Saver) and under `still`.
 *
 * No store, i18n or Tauri import: the phone bundles it. The caller passes the
 * look (`lanternLook(state, cli)`) and an already translated `label`
 * ("Claude, ch4 figures, asking"). A lamp with no `onClick` and `as` unset is
 * a `span role="img"`, so it can sit inside another button (a tab pill).
 * A `glyph` takes the monogram's place in the core: the desktop's tab lamps
 * draw their tab kind's symbol, a project pill its git-coloured folder.
 */

export type LanternLampSize = 20 | 32 | 56;

export interface LanternLampProps extends Omit<HTMLAttributes<HTMLElement>, "children" | "aria-label"> {
  look: LanternLook;
  /** 20 tab pills, rows and Quay heads; 32 moorings; 56 Stage header, bloom,
   *  phone chat header. */
  size?: LanternLampSize;
  /** The accessible name, translated by the caller. */
  label: string;
  /** `button` (the default with an `onClick`) or a decorative `span`. */
  as?: "button" | "span";
  /** Hold every loop: a hidden pane, a lamp mid-flight. */
  still?: boolean;
  /** Drawn in the core in place of the look's monogram. */
  glyph?: ReactNode;
}

/** Stroke width per size (§5.1: 1.5 px at 20, 2 px above; idle a hairline). */
function strokeOf(look: LanternLook, size: LanternLampSize): number {
  if (look.ring === "thin") return 1;
  return size === 20 ? 1.5 : 2;
}

/** A shell's rounded square: `r-xs` at 20, 10 px at 32, scaled at 56. */
const SQUARE_RADIUS: Record<LanternLampSize, number> = { 20: 6, 32: 10, 56: 16 };

export const LanternLamp = forwardRef<HTMLElement, LanternLampProps>(function LanternLamp(
  { look, size = 20, label, as, still, glyph, className, onClick, ...rest },
  ref,
) {
  const stroke = strokeOf(look, size);
  const inset = stroke / 2;
  const span = size - stroke;
  const ring =
    look.shape === "square" ? (
      <rect x={inset} y={inset} width={span} height={span} rx={Math.max(0, SQUARE_RADIUS[size] - inset)} />
    ) : (
      <circle cx={size / 2} cy={size / 2} r={span / 2} />
    );
  const data = {
    "data-size": size,
    "data-kind": look.kind,
    "data-ring": look.ring,
    "data-shape": look.shape,
    "data-core": look.core,
    ...(look.moving ? { "data-moving": "" } : {}),
    ...(still ? { "data-still": "" } : {}),
  };
  const body = (
    <>
      <span className="ln-lamp-halo" aria-hidden="true" />
      <svg className="ln-lamp-ring" viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true" strokeWidth={stroke}>
        {ring}
      </svg>
      <span className="ln-lamp-core" aria-hidden="true">
        {glyph ? <span className="ln-lamp-glyph">{glyph}</span> : <span className="ln-lamp-monogram">{look.monogram}</span>}
      </span>
      {look.mark && <span className="ln-lamp-mark" data-mark={look.mark} aria-hidden="true" />}
    </>
  );
  const classes = className ? `ln-lamp ${className}` : "ln-lamp";
  if ((as ?? (onClick ? "button" : "span")) === "button") {
    return (
      <button ref={ref as Ref<HTMLButtonElement>} type="button" className={classes} aria-label={label} onClick={onClick} {...data} {...rest}>
        {body}
      </button>
    );
  }
  return (
    <span ref={ref as Ref<HTMLSpanElement>} role="img" className={classes} aria-label={label} onClick={onClick} {...data} {...rest}>
      {body}
    </span>
  );
});
