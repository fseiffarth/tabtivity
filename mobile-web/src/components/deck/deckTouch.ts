/**
 * The touch editor's gesture math, pure: a finger's pixels become the deck's
 * normalized page geometry (`x/y/w/h` are fractions 0..1 of the page box, see
 * `model.ts`), and a pointer is told what it hit. No React, no DOM.
 */
import type { DeckObject } from "../../../../src/lib/viewers/deck/model";

export interface Point { x: number; y: number }
export interface PageSize { w: number; h: number }

/** A finger that moved less than this (CSS px) and lifted soon is a tap. */
export const TAP_SLOP_PX = 8;
export const TAP_MAX_MS = 450;
/** Two taps this close in time and place are one double tap. */
export const DOUBLE_TAP_MS = 320;
export const DOUBLE_TAP_PX = 32;
/** The smallest side a resize may leave, in CSS px: a box a finger can still find. */
export const MIN_SIDE_PX = 28;
/** A finger needs at least this much to land on: tiny objects get a bigger hit box. */
export const MIN_HIT_PX = 40;
/** How far from a corner (CSS px) a touch still grabs the resize handle. */
export const HANDLE_REACH_PX = 26;
/** The least of an object that stays on the page when dragged off an edge. */
const KEEP_FRACTION = 0.12;

export interface TapSample { at: number; x: number; y: number }

export function isTap(travelPx: number, ms: number): boolean {
  return travelPx < TAP_SLOP_PX && ms < TAP_MAX_MS;
}

export function isDoubleTap(previous: TapSample | null, now: TapSample): boolean {
  return !!previous
    && now.at - previous.at < DOUBLE_TAP_MS
    && Math.hypot(now.x - previous.x, now.y - previous.y) < DOUBLE_TAP_PX;
}

/** A client position as a fraction of the page's box (`rect`, client px). */
export function toFraction(clientX: number, clientY: number, rect: { left: number; top: number; width: number; height: number }): Point {
  const width = rect.width || 1;
  const height = rect.height || 1;
  return { x: (clientX - rect.left) / width, y: (clientY - rect.top) / height };
}

/** The largest box of `aspect` (width / height) inside `availW` × `availH`. */
export function fitPage(aspect: number, availW: number, availH: number): PageSize {
  if (!(aspect > 0) || availW <= 0 || availH <= 0) return { w: Math.max(0, availW), h: 0 };
  const w = Math.min(availW, availH * aspect);
  return { w, h: w / aspect };
}

/** Whether `p` (page fractions) lies on `obj`, rotation and a finger's size taken in. */
export function hitsObject(obj: DeckObject, p: Point, page: PageSize): boolean {
  const w = Math.max(obj.w * page.w, MIN_HIT_PX);
  const h = Math.max(obj.h * page.h, MIN_HIT_PX);
  const cx = (obj.x + obj.w / 2) * page.w;
  const cy = (obj.y + obj.h / 2) * page.h;
  const dx = p.x * page.w - cx;
  const dy = p.y * page.h - cy;
  const angle = (-obj.rot * Math.PI) / 180;
  const lx = dx * Math.cos(angle) - dy * Math.sin(angle);
  const ly = dx * Math.sin(angle) + dy * Math.cos(angle);
  return Math.abs(lx) <= w / 2 && Math.abs(ly) <= h / 2;
}

/** The topmost visible object under `p`, or null. The list is in paint order. */
export function hitTest(objects: readonly DeckObject[], p: Point, page: PageSize): DeckObject | null {
  for (let i = objects.length - 1; i >= 0; i -= 1) {
    const obj = objects[i];
    if (obj.hidden) continue;
    if (hitsObject(obj, p, page)) return obj;
  }
  return null;
}

/** `obj` translated by a fractional delta, kept at least partly on the page. */
export function dragged(obj: DeckObject, dx: number, dy: number): DeckObject {
  const keepX = Math.min(obj.w, KEEP_FRACTION);
  const keepY = Math.min(obj.h, KEEP_FRACTION);
  const x = Math.min(1 - keepX, Math.max(keepX - obj.w, obj.x + dx));
  const y = Math.min(1 - keepY, Math.max(keepY - obj.h, obj.y + dy));
  return { ...obj, x, y };
}

/** Rotation is shown, not edited, and a resize of a turned box is not offered. */
export const canResize = (obj: DeckObject): boolean => !obj.locked && !obj.rot;

/** Whether `p` is on `obj`'s bottom-right handle. */
export function hitsHandle(obj: DeckObject, p: Point, page: PageSize): boolean {
  if (!canResize(obj)) return false;
  const cx = (obj.x + obj.w) * page.w;
  const cy = (obj.y + obj.h) * page.h;
  return Math.hypot(p.x * page.w - cx, p.y * page.h - cy) <= HANDLE_REACH_PX;
}

/** `obj` with its bottom-right corner moved by a fractional delta, the top-left fixed. */
export function resized(obj: DeckObject, dx: number, dy: number, page: PageSize): DeckObject {
  const minW = MIN_SIDE_PX / (page.w || 1);
  const minH = MIN_SIDE_PX / (page.h || 1);
  const w = Math.min(Math.max(minW, 1 - obj.x), Math.max(minW, obj.w + dx));
  const h = Math.min(Math.max(minH, 1 - obj.y), Math.max(minH, obj.h + dy));
  return { ...obj, w, h };
}
