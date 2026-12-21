/**
 * Places inside a tab's content that take a file dragged out of the file tree:
 * a deck's slide rail takes a GIF or a video for the slide under the pointer.
 *
 * The file tree's drag is pointer-driven and ends in a tab (`commitFileDrop`),
 * and while it runs the panes are `pointer-events: none`, so a viewer cannot
 * see it with its own events. A viewer registers a zone instead; the drag
 * (`fileTreeDrag`) asks on every move which zone is under the pointer and, on
 * release over one, hands it the files and opens no tab. Zones answer from
 * their own rectangles. One registry per window: a drag is offered only to the
 * window it runs in.
 */

export interface FileDropZone {
  /**
   * What of this zone is under the point and takes one of `paths`, as a token
   * only the zone reads (a slide id); null = nothing here.
   */
  hit: (x: number, y: number, paths: readonly string[]) => string | null;
  /** The drag is over `target`; null = it left the zone. */
  hover: (target: string | null) => void;
  /** Released over `target`. */
  drop: (target: string, paths: readonly string[]) => void;
}

/** A zone and the target in it a drag is over, with the files it carries. */
export interface FileDropHit {
  zone: FileDropZone;
  target: string;
  paths: readonly string[];
}

const zones = new Set<FileDropZone>();
let current: FileDropHit | null = null;

/** Register a zone for as long as its viewer can be dropped on; returns the unregister. */
export function registerFileDropZone(zone: FileDropZone): () => void {
  zones.add(zone);
  return () => {
    zones.delete(zone);
    if (current?.zone === zone) current = null;
  };
}

/**
 * The drag moved: tell the zones which of them it is over now. `point` null =
 * over none (the drag has a better target, or left the window).
 */
export function hoverFileDropZone(point: { x: number; y: number } | null, paths: readonly string[]): void {
  let next: FileDropHit | null = null;
  if (point) {
    for (const zone of zones) {
      const target = zone.hit(point.x, point.y, paths);
      if (target != null) {
        next = { zone, target, paths };
        break;
      }
    }
  }
  if (current && (!next || next.zone !== current.zone)) current.zone.hover(null);
  if (next && (next.zone !== current?.zone || next.target !== current.target)) next.zone.hover(next.target);
  current = next;
}

/** Whether the drag is over a zone (the pane's own split preview stands down). */
export function fileDropZoneActive(): boolean {
  return current !== null;
}

/** The drag ended: the zone it was over, if any, with its highlight cleared. */
export function takeFileDropZone(): FileDropHit | null {
  const hit = current;
  current = null;
  hit?.zone.hover(null);
  return hit;
}
