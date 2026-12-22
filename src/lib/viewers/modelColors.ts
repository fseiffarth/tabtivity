import type { StageColors } from "../../../shared/model3d/types";

/**
 * The 3D model stage's colours from the theme's CSS variables. The core never
 * reads CSS (`shared/model3d`), so the host resolves them: a probe element takes
 * `color: var(--x)` and its computed colour is read back as `rgb(r, g, b)`,
 * which three.js parses (a `color-mix()` or `color(srgb …)` result would not
 * be). A variable that does not resolve (jsdom, a theme without it) gives the
 * fallback.
 */
const FALLBACK: StageColors = {
  background: "#12161f",
  model: "#5ec4e8",
  backFace: "#2a5a6c",
  measure: "#ffd166",
  grid: "#3a4353",
};

/** `rgb(r, g, b)` from a computed colour (`rgb(1, 2, 3)`, `rgba(…)` or the
 *  space-separated `rgb(1 2 3 / 50%)`), or null when it is some other syntax. */
export function rgbOf(computed: string): [number, number, number] | null {
  const m = /^rgba?\(([^)]*)\)/i.exec(computed.trim());
  if (!m) return null;
  const nums = m[1].split(/[\s,/]+/).filter(Boolean).slice(0, 3).map(Number);
  if (nums.length < 3 || nums.some((n) => !Number.isFinite(n))) return null;
  return [nums[0], nums[1], nums[2]];
}

function css([r, g, b]: [number, number, number]): string {
  return `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})`;
}

/** The neutral model colour darkened for the inside of a cut. */
export function darker(rgb: [number, number, number], factor = 0.45): [number, number, number] {
  return [rgb[0] * factor, rgb[1] * factor, rgb[2] * factor];
}

function resolveVar(probe: HTMLElement, name: string): [number, number, number] | null {
  probe.style.color = "";
  probe.style.color = `var(${name})`;
  return rgbOf(getComputedStyle(probe).color);
}

/** Read the stage colours under `host` (any element in the viewer, so a
 *  per-pane theme would be followed). */
export function readStageColors(host: HTMLElement): StageColors {
  const probe = document.createElement("span");
  probe.style.display = "none";
  host.appendChild(probe);
  try {
    const bg = resolveVar(probe, "--bg-main");
    const model = resolveVar(probe, "--accent");
    const measure = resolveVar(probe, "--warning");
    const grid = resolveVar(probe, "--border-color");
    return {
      background: bg ? css(bg) : FALLBACK.background,
      model: model ? css(model) : FALLBACK.model,
      backFace: model ? css(darker(model)) : FALLBACK.backFace,
      measure: measure ? css(measure) : FALLBACK.measure,
      grid: grid ? css(grid) : FALLBACK.grid,
    };
  } finally {
    probe.remove();
  }
}

export function sameColors(a: StageColors, b: StageColors): boolean {
  return (
    a.background === b.background &&
    a.model === b.model &&
    a.backFace === b.backFace &&
    a.measure === b.measure &&
    a.grid === b.grid
  );
}
