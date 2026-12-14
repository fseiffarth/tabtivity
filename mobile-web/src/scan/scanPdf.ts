/**
 * The phone scanner's PDF assembly and naming: the finished page JPEGs become
 * one PDF, and the name it is saved under is made safe. pdf-lib only, and
 * nothing else imports it from here, so the scanner view can `import()` this
 * module lazily and keep pdf-lib out of the phone's main bundle.
 */

import { PDFDocument } from "pdf-lib";
import { BRAND } from "../../../src/lib/brand";
import type { ScanPage } from "./types";

const A4: [number, number] = [595.28, 841.89];
const LETTER: [number, number] = [612, 792];
/** How far an image's aspect ratio may be from a standard page's to snap to it. */
const SNAP = 0.03;
/** The PDF limit on a page side, in points. */
const MAX_SIDE = 14400;
/** The short side of a custom page: A4's width. */
const CUSTOM_SHORT = A4[0];
/** Longest typed file stem. */
const MAX_STEM = 120;

/** The standard page (portrait, short side first) the ratio snaps to, if any. */
function snapTarget(ratio: number): [number, number] | null {
  let best: [number, number] | null = null;
  let bestOff = Infinity;
  for (const size of [A4, LETTER]) {
    const off = Math.abs(ratio / (size[1] / size[0]) - 1);
    if (off <= SNAP && off < bestOff) {
      best = size;
      bestOff = off;
    }
  }
  return best;
}

/** PDF page size in points for a page image of these pixels. Snaps to A4
 * (595.28 x 841.89) or US Letter (612 x 792), portrait or landscape, when the
 * image's aspect ratio is within 3 % of one of them (nearest wins); otherwise
 * a custom page whose short side is 595.28 pt and whose long side follows the
 * image's ratio (long side capped at 14400 pt, the PDF limit). */
export function scanPageSize(width: number, height: number): [number, number] {
  const landscape = width > height;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  const ratio = short > 0 ? long / short : 1;
  const snap = snapTarget(ratio);
  const [s, l] = snap ?? [CUSTOM_SHORT, Math.min(MAX_SIDE, CUSTOM_SHORT * ratio)];
  return landscape ? [l, s] : [s, l];
}

/** One PDF, one page per scan, each JPEG embedded as-is (no re-encode) and
 * drawn to fill its page; on a snapped page the image is fitted inside,
 * centred, keeping its ratio (no stretching). Sets Title (when given),
 * Producer/Creator to the app's name, and CreationDate/ModDate to
 * `options.now`. Throws on zero pages. */
export async function buildScanPdf(
  pages: readonly ScanPage[],
  options: { title?: string; now?: Date } = {},
): Promise<Uint8Array> {
  if (pages.length === 0) throw new Error("no pages to save");
  const now = options.now ?? new Date();
  const doc = await PDFDocument.create({ updateMetadata: false });
  if (options.title) doc.setTitle(options.title);
  doc.setProducer(BRAND.display);
  doc.setCreator(BRAND.display);
  doc.setCreationDate(now);
  doc.setModificationDate(now);
  for (const p of pages) {
    const image = await doc.embedJpg(p.jpeg);
    const [pw, ph] = scanPageSize(p.width, p.height);
    const page = doc.addPage([pw, ph]);
    // Scale to fit inside the page; on a custom page that is the whole page.
    const k = Math.min(pw / p.width, ph / p.height);
    const w = p.width * k;
    const h = p.height * k;
    page.drawImage(image, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  return doc.save();
}

const two = (n: number): string => String(n).padStart(2, "0");

/** "Scan 2026-12-14 1532" from local time (zero-padded, no extension, no
 * characters a file system refuses). `prefix` is the already-translated word
 * for "Scan". */
export function scanBaseName(now: Date, prefix = "Scan"): string {
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const stem = cleanStem(prefix);
  return `${stem ? `${stem} ` : ""}${date} ${two(now.getHours())}${two(now.getMinutes())}`;
}

/** A typed name cleaned to a stem: no control or reserved characters, no
 * leading dots, single spaces, no typed ".pdf", at most 120 characters. */
function cleanStem(typed: string): string {
  let s = typed
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/\.pdf$/i, "").trim().replace(/^\.+/, "").trim();
  s = s.replace(/^\.+/, "").trim();
  return Array.from(s).slice(0, MAX_STEM).join("").trim().replace(/[. ]+$/, "");
}

/** A user-typed name to a safe PDF leaf name: trims, strips path separators,
 * control characters and Windows-reserved characters, drops leading dots,
 * collapses whitespace, caps the stem at 120 characters, strips a typed
 * ".pdf" (any case) before adding ".pdf". An empty result falls back to
 * `fallback` (itself sanitized the same way). */
export function scanFileName(typed: string, fallback: string): string {
  const stem = cleanStem(typed) || cleanStem(fallback) || "Scan";
  return `${stem}.pdf`;
}
