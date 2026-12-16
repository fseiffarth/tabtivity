/**
 * The phone's document scanner (`mobile-web/src/scan/`): the types its three
 * halves share. The image pipeline (`detect.ts`, `warp.ts`, `filters.ts`) is
 * pure typed-array code with no DOM in it, so it runs under the tests; the
 * canvas and the camera stay in the view's own glue.
 */

/** A point in a raster's pixel coordinates (x right, y down, origin top-left). */
export interface Point { x: number; y: number }

/** A page's four corners in the order top-left, top-right, bottom-right,
 * bottom-left, as the reader sees the page. */
export type Quad = [Point, Point, Point, Point];

/** RGBA pixels, row by row, four bytes each: what `ImageData` is, without
 * needing one (an `ImageData` is a `Raster`). */
export interface Raster { data: Uint8ClampedArray; width: number; height: number }

/** How a scanned page is cleaned up after it was straightened: `auto` evens
 * out the lighting and whitens the paper but keeps colour, `gray` does the
 * same without colour, `bw` is pure black on white, `original` changes
 * nothing. */
export type ScanFilter = "auto" | "gray" | "bw" | "original";
export const SCAN_FILTERS: readonly ScanFilter[] = ["auto", "gray", "bw", "original"];

/** One finished page on its way into the PDF: its JPEG bytes and pixel size. */
export interface ScanPage { jpeg: Uint8Array; width: number; height: number }
