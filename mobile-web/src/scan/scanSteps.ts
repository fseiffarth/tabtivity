/**
 * The scanner's steps from a photo to a finished page, between the canvas
 * glue (`scanImage.ts`) and the pure pipeline: open a photo upright, find its
 * page, straighten it and clean it up. The view (`ScanView.tsx`) holds the
 * state; this holds no state of its own.
 */

import { defaultQuad, detectDocument, isUsableQuad, orderQuad } from "./detect";
import { applyFilter, rotateQuad, rotateRaster } from "./filters";
import { DETECT_LONG_SIDE, decodePhoto, downscale, previewUrl, rasterToJpeg } from "./scanImage";
import type { Quad, Raster, ScanFilter } from "./types";
import { outputSize, warpPerspective } from "./warp";

/** The longest side of a finished page, in pixels (~250 dpi on A4). */
export const PAGE_LONG_SIDE = 2200;
/** The longest side of a page's thumbnail in the pages list. */
export const THUMB_LONG_SIDE = 320;
/** The longest side of the photo drawn under the corner handles. */
export const CORNERS_LONG_SIDE = 1400;
/** The most pages one scan holds. */
export const MAX_PAGES = 40;

/** A page, finished: its JPEG and pixel size, and a thumbnail URL. */
export interface RenderedPage { jpeg: Blob; width: number; height: number; thumb: string }

/** The photo, decoded upright and turned `quarterTurns` clockwise. */
export async function openPhoto(source: Blob, quarterTurns: number): Promise<Raster> {
  const working = await decodePhoto(source);
  return quarterTurns % 4 === 0 ? working : rotateRaster(working, quarterTurns % 4);
}

/** The four corners of the whole photo. */
export function wholeQuad(width: number, height: number): Quad {
  return [{ x: 0, y: 0 }, { x: width, y: 0 }, { x: width, y: height }, { x: 0, y: height }];
}

/** The page's corners in the working photo: what detection found, or the
 * default frame (`found: false`) when it found nothing usable. */
export function findPage(working: Raster): { quad: Quad; found: boolean } {
  const small = downscale(working, DETECT_LONG_SIDE);
  const hit = detectDocument(small);
  if (hit) {
    const sx = working.width / small.width;
    const sy = working.height / small.height;
    const quad = hit.quad.map((point) => ({ x: point.x * sx, y: point.y * sy })) as Quad;
    if (isUsableQuad(quad, working.width, working.height)) return { quad, found: true };
  }
  return { quad: defaultQuad(working.width, working.height), found: false };
}

/** The working photo and its corners turned a quarter clockwise. */
export function turned(working: Raster, quad: Quad): { working: Raster; quad: Quad } {
  return { working: rotateRaster(working, 1), quad: rotateQuad(quad, working.width, working.height, 1) };
}

/** The page cut out along `quad` and made rectangular. The corners are put
 * in reading order first: dragged past each other they still outline a page,
 * but in the order given the cut would come out mirrored. Rejects with an
 * `AbortError` once `signal` aborts. */
export function straighten(working: Raster, quad: Quad, signal: AbortSignal): Promise<Raster> {
  const corners = orderQuad(quad);
  return warpPerspective(working, corners, outputSize(corners, PAGE_LONG_SIDE), { signal });
}

/** The straightened page cleaned up with `filter`, as a JPEG and a thumbnail. */
export async function renderPage(straightened: Raster, filter: ScanFilter): Promise<RenderedPage> {
  const cleaned = applyFilter(straightened, filter);
  const jpeg = await rasterToJpeg(cleaned);
  const thumb = await previewUrl(cleaned, THUMB_LONG_SIDE);
  return { jpeg, width: cleaned.width, height: cleaned.height, thumb };
}

/** The working photo as a preview for the corner handles. */
export function cornersPreview(working: Raster): Promise<string> {
  return previewUrl(working, CORNERS_LONG_SIDE);
}
