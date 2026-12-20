/**
 * One frame of the presentation laser: a fading trail of recent pointer samples,
 * a glowing head, and the lines drawn with it (left button held), which fade out
 * slowly after the button comes up. Shared by `PresentationOverlay` (over every viewer pane),
 * the PDF present window and the deck's projector mirror (`AudienceInk`), so the
 * lasers a room might see are the same dot. The marker's strokes are painted by
 * `paintStrokes`, shared the same way between the speaker and the projector.
 */

/** How long a laser trail point lives, in ms. */
export const LASER_LIFETIME = 420;

/** A laser line stays fully lit this long after the button is let go, in ms… */
export const LASER_LINE_HOLD = 700;
/** …then fades out over this long. */
export const LASER_LINE_FADE = 1600;

/**
 * A line drawn with the laser by holding the left button: it stays lit while
 * the button is down, then fades out (`laserLineAlpha`). Points are CSS px
 * relative to the canvas, as the trail's are.
 */
export interface LaserLine {
  pts: Array<{ x: number; y: number }>;
  /** `performance.now()` when the button came up; null while still drawing. */
  end: number | null;
}

/** How lit a laser line is at `now`: 1 while drawing and through the hold, then
 *  down to 0 over the fade. */
export function laserLineAlpha(line: Pick<LaserLine, "end">, now: number): number {
  if (line.end == null) return 1;
  const since = now - line.end - LASER_LINE_HOLD;
  if (since <= 0) return 1;
  return Math.max(0, 1 - since / LASER_LINE_FADE);
}

/** The lines still showing at `now`. */
export function liveLaserLines<L extends Pick<LaserLine, "end">>(lines: readonly L[], now: number): L[] {
  return lines.filter((l) => laserLineAlpha(l, now) > 0);
}

export interface LaserPoint {
  x: number;
  y: number;
  /** `performance.now()` at the sample. */
  t: number;
}

/**
 * Clear `c` and draw one frame. `trail` holds CSS-px samples relative to the
 * canvas; it is returned with the expired ones dropped. `head` is where the dot
 * rests (null = use the newest sample, if any). `scale` grows the dot and
 * trail (the projector's mirrored laser, `AudienceInk`); 1 everywhere else.
 * `lines` are the laser lines to draw under the dot, faded by their age (drop
 * the dead ones with `liveLaserLines`).
 */
export function paintLaserFrame(
  c: HTMLCanvasElement,
  trail: LaserPoint[],
  head: { x: number; y: number } | null,
  color: string,
  now: number,
  scale = 1,
  lines: readonly LaserLine[] = [],
): LaserPoint[] {
  const ctx = c.getContext("2d");
  const live = trail.filter((p) => now - p.t < LASER_LIFETIME);
  if (!ctx) return live;
  const dpr = window.devicePixelRatio || 1;
  // Radii grow with `scale`; positions never do.
  const size = dpr * scale;
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.save();
  if (lines.length) paintLaserLines(ctx, lines, color, now, dpr, size);
  for (const p of live) {
    const age = (now - p.t) / LASER_LIFETIME; // 0 fresh → 1 gone
    const a = 1 - age;
    const r = (4 + 6 * a) * size;
    ctx.globalAlpha = a * 0.5;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(p.x * dpr, p.y * dpr, r, 0, Math.PI * 2);
    ctx.fill();
  }
  // The dot rests at the last known position, not the newest trail point,
  // so it stays lit while the pointer is motionless (the trail fades out
  // behind it but the head does not vanish).
  const at = head ?? live[live.length - 1];
  if (at) {
    // The glow is three concentric fills at decreasing alpha, NOT
    // `ctx.shadowBlur`. A canvas shadow is a real Gaussian, recomputed
    // every frame over a full-window canvas, and this repo renders in
    // software (DMABUF is disabled — see the animated-box-shadow note in
    // themes.css). Paying for that at 60fps on the machine also driving a
    // second webview for the projector is the one place a stutter is
    // guaranteed to be noticed.
    ctx.fillStyle = color;
    for (const [r, a] of [
      [16, 0.12],
      [11, 0.22],
      [7, 1],
    ] as const) {
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(at.x * dpr, at.y * dpr, r * size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#ffffff";
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.arc(at.x * dpr, at.y * dpr, 2.5 * size, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  return live;
}

/**
 * The laser lines: a wide faint stroke under a narrow bright one, the same
 * plain-fill glow as the dot (no `shadowBlur`, see below in `paintLaserFrame`).
 */
function paintLaserLines(
  ctx: CanvasRenderingContext2D,
  lines: readonly LaserLine[],
  color: string,
  now: number,
  dpr: number,
  size: number,
): void {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  for (const line of lines) {
    const fade = laserLineAlpha(line, now);
    if (fade <= 0 || line.pts.length === 0) continue;
    const [first, ...rest] = line.pts;
    ctx.beginPath();
    ctx.moveTo(first.x * dpr, first.y * dpr);
    // A tap: a dot, so a single press still marks something.
    if (rest.length === 0) ctx.lineTo(first.x * dpr + 0.01, first.y * dpr);
    for (const p of rest) ctx.lineTo(p.x * dpr, p.y * dpr);
    for (const [w, a] of [
      [12, 0.18],
      [4, 0.95],
    ] as const) {
      ctx.globalAlpha = a * fade;
      ctx.lineWidth = w * size;
      ctx.stroke();
    }
  }
}

/** One marker stroke ready to paint: points as fractions of `frame`. */
export interface PaintStroke {
  color: string;
  alpha: number;
  /** Line width in canvas (device) px. */
  lineWidth: number;
  pts: ReadonlyArray<readonly [number, number]>;
}

/**
 * Clear `c` and paint marker strokes whose points are fractions of `frame`
 * (canvas device px). `clip` confines the ink to the frame — the slide, when the
 * frame is one, so a stroke run off its edge ends there on every screen alike.
 */
export function paintStrokes(
  c: HTMLCanvasElement,
  strokes: Iterable<PaintStroke>,
  frame: { left: number; top: number; width: number; height: number },
  clip = false,
): void {
  const ctx = c.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, c.width, c.height);
  // save/restore only around a clip: the pane overlay's path (no clip) makes
  // exactly the canvas calls it always made.
  if (clip) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(frame.left, frame.top, frame.width, frame.height);
    ctx.clip();
  }
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const s of strokes) {
    if (s.pts.length === 0) continue;
    ctx.strokeStyle = s.color;
    ctx.globalAlpha = s.alpha;
    ctx.lineWidth = s.lineWidth;
    ctx.beginPath();
    const x0 = frame.left + s.pts[0][0] * frame.width;
    const y0 = frame.top + s.pts[0][1] * frame.height;
    ctx.moveTo(x0, y0);
    // A tap: draw a dot so a single click still marks something.
    if (s.pts.length === 1) ctx.lineTo(x0 + 0.01, y0);
    for (let i = 1; i < s.pts.length; i++) {
      ctx.lineTo(frame.left + s.pts[i][0] * frame.width, frame.top + s.pts[i][1] * frame.height);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  if (clip) ctx.restore();
}
