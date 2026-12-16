/**
 * The scanner's canvas glue: a photo `File` becomes the rasters the pure
 * pipeline (`detect.ts`, `warp.ts`, `filters.ts`) works on, and a finished
 * raster becomes JPEG bytes and a preview URL again.
 *
 * Phone photos run 12–50 MP and iOS caps a canvas at ~16.7 MP (and a tab's
 * memory well below what a full 50 MP RGBA copy takes), so a photo is decoded
 * straight to a working copy of at most `WORKING_LONG_SIDE` px, its EXIF
 * orientation applied. Nothing here keeps a raster: the view holds a page as
 * its photo and its finished JPEG, and decodes again to re-edit it.
 *
 * The tests mock this module whole: jsdom has no canvas to run it on.
 */

import type { Raster } from "./types";

/** The longest side of the copy a photo is worked on at. */
export const WORKING_LONG_SIDE = 3000;
/** The longest side of the copy corner detection reads. */
export const DETECT_LONG_SIDE = 360;
/** JPEG quality of a finished page. */
export const PAGE_QUALITY = 0.82;

/** A photo the phone cannot decode (a HEIC on a browser without it, a broken
 * or non-image file). The view says so in a sentence of its own. */
export class UndecodablePhotoError extends Error {
  constructor() {
    super("undecodable photo");
    this.name = "UndecodablePhotoError";
  }
}

function canvas(width: number, height: number): HTMLCanvasElement {
  const node = document.createElement("canvas");
  node.width = width;
  node.height = height;
  return node;
}

function context(node: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = node.getContext("2d");
  if (!ctx) throw new UndecodablePhotoError();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return ctx;
}

/** Lets a canvas's backing store go now: iOS counts it against the page until
 * the element is collected, which a burst of pages outruns. */
function release(node: HTMLCanvasElement): void {
  node.width = 0;
  node.height = 0;
}

function fit(width: number, height: number, maxLongSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxLongSide / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** The photo as an `<img>`, loaded: its natural size is the oriented one
 * (every engine since 2020 applies EXIF orientation to `<img>`). */
function loadImage(file: Blob): Promise<{ image: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      if (image.naturalWidth > 0 && image.naturalHeight > 0) resolve({ image, url });
      else {
        URL.revokeObjectURL(url);
        reject(new UndecodablePhotoError());
      }
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new UndecodablePhotoError());
    };
    image.src = url;
  });
}

function rasterOf(source: CanvasImageSource, width: number, height: number): Raster {
  const node = canvas(width, height);
  try {
    const ctx = context(node);
    ctx.drawImage(source, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height);
    return { data: data.data, width, height };
  } finally {
    release(node);
  }
}

/** Decodes at the target size where the engine can (`createImageBitmap`
 * resizes while it decodes, so a 50 MP photo never sits in memory whole).
 * Null when it cannot, or when it applied the orientation after the resize
 * (the sides come back swapped): the `<img>` path then does it. */
async function bitmapRaster(file: Blob, size: { width: number; height: number }): Promise<Raster | null> {
  if (typeof createImageBitmap !== "function") return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image", resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high" });
    const want = size.width / size.height;
    const got = bitmap.width / bitmap.height;
    if (Math.abs(got / want - 1) > 0.02) return null;
    return rasterOf(bitmap, size.width, size.height);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/** The photo, upright, at most `maxLongSide` px on its long side, as RGBA.
 * Throws `UndecodablePhotoError` for a photo this browser cannot draw. */
export async function decodePhoto(file: Blob, maxLongSide = WORKING_LONG_SIDE): Promise<Raster> {
  const { image, url } = await loadImage(file);
  try {
    const size = fit(image.naturalWidth, image.naturalHeight, maxLongSide);
    const decoded = await bitmapRaster(file, size);
    if (decoded) return decoded;
    return rasterOf(image, size.width, size.height);
  } catch (error) {
    throw error instanceof UndecodablePhotoError ? error : new UndecodablePhotoError();
  } finally {
    URL.revokeObjectURL(url);
    image.removeAttribute("src");
  }
}

/** A raster drawn onto a canvas of its own size. */
function canvasOf(raster: Raster): HTMLCanvasElement {
  const node = canvas(raster.width, raster.height);
  const ctx = context(node);
  const pixels = ctx.createImageData(raster.width, raster.height);
  pixels.data.set(raster.data);
  ctx.putImageData(pixels, 0, 0);
  return node;
}

/** A smaller copy, at most `maxLongSide` px on its long side (the raster
 * itself when it already is). Halves step by step: one big jump with the
 * canvas's smoothing skips pixels and aliases fine print. */
export function downscale(raster: Raster, maxLongSide: number): Raster {
  const target = fit(raster.width, raster.height, maxLongSide);
  if (target.width >= raster.width && target.height >= raster.height) return raster;
  let current = canvasOf(raster);
  let width = raster.width;
  let height = raster.height;
  while (width / 2 > target.width && height / 2 > target.height) {
    const next = canvas(Math.round(width / 2), Math.round(height / 2));
    context(next).drawImage(current, 0, 0, next.width, next.height);
    release(current);
    current = next;
    width = next.width;
    height = next.height;
  }
  try {
    return rasterOf(current, target.width, target.height);
  } finally {
    release(current);
  }
}

/** The raster as JPEG bytes. */
export function rasterToJpeg(raster: Raster, quality = PAGE_QUALITY): Promise<Blob> {
  const node = canvasOf(raster);
  return new Promise<Blob>((resolve, reject) => {
    node.toBlob((blob) => {
      release(node);
      if (blob) resolve(blob);
      else reject(new Error("the page could not be encoded"));
    }, "image/jpeg", quality);
  });
}

/** A preview of the raster at most `maxLongSide` px long, as an object URL
 * the caller revokes. */
export async function previewUrl(raster: Raster, maxLongSide: number): Promise<string> {
  const small = downscale(raster, maxLongSide);
  return URL.createObjectURL(await rasterToJpeg(small, 0.8));
}

/** A Blob's bytes, for the PDF. */
export async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}
