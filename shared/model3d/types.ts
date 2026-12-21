// Types shared across the model viewer core (no runtime code, no `three`
// import), so a host can name them without loading the renderer.

export type RenderMode = "smooth" | "flat" | "wireframe";
export type Axis = "x" | "y" | "z";

export interface ModelStats {
  triangles: number;
  vertices: number;
  /** Bounding-box size along the model's own X, Y, Z (before the up axis). */
  size: [number, number, number];
}

/** CSS colour strings (anything `THREE.Color` parses: `#rrggbb`, `rgb()`,
 *  `hsl()`, a name). The core never reads CSS: the host resolves its theme
 *  and passes the values in. */
export interface StageColors {
  background: string;
  /** The neutral material of STL, OBJ and colourless PLY. */
  model: string;
  /** Back faces, drawn while a cut is on so the cut reads. */
  backFace: string;
  measure: string;
  grid: string;
}

export interface MeasureEvent {
  /** 0, 1 or 2. */
  points: number;
  /** Set once both points are picked, in model units. */
  distance: number | null;
}
