/**
 * The PDF viewer's document plumbing: the open source documents an arrangement
 * draws from, and the one place a PDF is actually *written*.
 *
 * The viewer never rebuilds the file while you edit it. Reordering, deleting,
 * turning and merging pages only rewrite the `PageList` (see `lib/viewers/pageModel`),
 * and both the reader and the rail render straight off that list by resolving each
 * entry's source here — so an edit is an array operation, not a re-parse. pdf-lib is
 * pulled in exactly once, on save, by {@link buildPdf}.
 */
import {
  PDFDocument,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  degrees,
} from "pdf-lib";
import type { PDFPage } from "pdf-lib";
import * as pdfjs from "pdfjs-dist";
import type { PDFDocumentProxy, PDFWorker } from "pdfjs-dist";
import { loadPdf } from "../../../lib/viewers/pdfLoad";
import {
  isPristineExceptNotes,
  SELF,
  type PageList,
  type PageRef,
  type PdfNote,
  type SourceId,
} from "../../../lib/viewers/pageModel";
import { isHighlight } from "../../../lib/viewers/pdfNotes";
import { flattenFormFields, forgetPages, keepNamedResources, scrubMetadata } from "../../../lib/viewers/pdfScrub";
import { fieldIndexOf, paintStoredValues, type FieldObjects, type FormValue } from "./formFields";
import {
  HIGHLIGHT_DEFAULT_COLOR,
  highlightRectInPdfSpace,
  noteRectInPdfSpace,
  quadPointsInPdfSpace,
  type PointViewport,
} from "./notes";

/**
 * One document an arrangement can draw pages from: the file being viewed (`SELF`)
 * or a PDF merged into it.
 *
 * `bytes` is a PRISTINE copy. pdf.js *detaches* the ArrayBuffer it is handed, so the
 * bytes given to `getDocument` are unusable afterwards — and pdf-lib needs them again
 * at save time.
 *
 * Holding that copy is what a *save* needs, and **reading** is the common case: a
 * reader who opens a 130 MB thesis and never edits it was paying a second 130 MB for
 * a capability they never used, for as long as the tab was open. So a source may
 * instead carry `reread` — how to fetch its bytes again — and hold none until they
 * are actually wanted ({@link sourceBytes}). The viewer materializes them at the
 * first *edit* rather than at the save, deliberately: from an edit onwards the file
 * on disk may be replaced under us (a LaTeX recompile) while the arrangement still
 * describes the pages of the document that was loaded, and "keep my edits" has to be
 * able to rebuild from *those* bytes rather than from whatever is on disk by then.
 */
export interface PdfSource {
  /** The pristine bytes, when this source is holding them. */
  bytes?: Uint8Array;
  /** How to read them again, for a source that does not hold them. */
  reread?: () => Promise<Uint8Array>;
  doc: PDFDocumentProxy;
}

export type PdfSources = Map<SourceId, PdfSource>;

/** How {@link openSource} should keep the bytes it was given. */
export interface OpenSourceOptions {
  /**
   * Re-read the file instead of keeping a copy of it in memory. Given for the
   * viewed file itself, whose bytes are on disk and can be fetched again; a merged
   * or dragged-in document has no such address and keeps its copy.
   */
  reread?: () => Promise<Uint8Array>;
  /** The pdf.js worker to open it on, owned by the caller (`PdfWorkerSlot`).
   *  Not kept on the source. */
  worker?: PDFWorker;
}

/** Open a PDF for rendering, keeping (or being able to re-read) the bytes for a save. */
export async function openSource(
  bytes: Uint8Array,
  opts: OpenSourceOptions = {},
): Promise<PdfSource> {
  const { worker, ...keep } = opts;
  // One copy for pdf.js to detach, one to keep — unless the caller said where the
  // bytes can be found again, in which case the copy is what we are avoiding.
  const pristine = keep.reread ? undefined : bytes.slice();
  const doc = await loadPdf(bytes, worker);
  return { ...(pristine ? { bytes: pristine } : {}), ...keep, doc };
}

/**
 * The source's pristine bytes, reading them back if it is not holding them.
 *
 * The result is cached onto the source, so a save that needs two sheets from one
 * document reads it once — and so the materialization the viewer triggers at the
 * first edit is what the save then finds already there.
 */
export async function sourceBytes(src: PdfSource): Promise<Uint8Array> {
  if (src.bytes) return src.bytes;
  if (!src.reread) throw new Error("source has no bytes");
  const bytes = await src.reread();
  src.bytes = bytes;
  return bytes;
}

/** Mint a source id for a merged-in document. */
let nextSourceId = 0;
export function newSourceId(): SourceId {
  nextSourceId += 1;
  return `src${nextSourceId}`;
}

/** The pdf.js document an entry renders from, if it is loaded. */
export function docFor(sources: PdfSources, src: SourceId): PDFDocumentProxy | undefined {
  return sources.get(src)?.doc;
}

// ── Deleting the metadata (#pdf-meta) ────────────────────────────────────────
// What a PDF says about itself, as opposed to what it shows: who wrote it, in which
// program, when, and whatever an editor left in its own private corner of the file.
// None of it is on the page, so none of it is visible in the reader — which is
// exactly why it is worth a control of its own.

/**
 * The `/Info` fields a reader thinks of as "the metadata", in the order they are
 * listed to them. pdf.js reports these on `getMetadata().info`, and it is the same
 * set every other PDF tool prints under "Document properties".
 */
export const PDF_INFO_FIELDS = [
  "Title",
  "Author",
  "Subject",
  "Keywords",
  "Creator",
  "Producer",
  "CreationDate",
  "ModDate",
] as const;

/** One thing the file says about itself. `value` is already a display string. */
export interface PdfMetaEntry {
  key: string;
  value: string;
}

/**
 * A PDF date string (`D:20240115103000+01'00'`) as something readable.
 *
 * Rendered in the file's **own** wall clock, with no conversion to the reader's zone:
 * the offset is the author's, and a "modified at 03:00" that is really 22:00 the
 * previous day where the document was written is a worse answer than the plain digits
 * it replaced. Anything that is not a PDF date comes back unchanged — the field is a
 * free string and plenty of producers write nonsense into it.
 */
export function formatPdfDate(raw: string): string {
  const m = /^D:(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?/.exec(raw.trim());
  if (!m) return raw;
  const [, y, mo, d, h, mi] = m;
  return h ? `${y}-${mo}-${d} ${h}:${mi ?? "00"}` : `${y}-${mo}-${d}`;
}

/** What {@link readPdfMetadata} found. */
export interface PdfMetadata {
  /** `/Info` fields that are actually filled in, plus any non-standard ones. */
  entries: PdfMetaEntry[];
  /** The document carries an XMP packet — the second, parallel metadata store. */
  xmp: boolean;
}

/**
 * Read what the open document says about itself.
 *
 * Deliberately a read of the document *as loaded* (pdf.js) rather than of the bytes
 * a save would produce: the point is to show the reader what is in the file in front
 * of them, so the list and the file cannot disagree.
 *
 * An empty value is not an entry. A `/Info` dict with `Title: ""` is the ordinary
 * state of a PDF nobody titled, and listing it as something to be deleted would make
 * every document look like it were carrying something.
 */
export async function readPdfMetadata(doc: PDFDocumentProxy): Promise<PdfMetadata> {
  const md = await doc.getMetadata().catch(() => null);
  if (!md) return { entries: [], xmp: false };
  const info = (md.info ?? {}) as Record<string, unknown> & { Custom?: Record<string, unknown> };
  const entries: PdfMetaEntry[] = [];
  const push = (key: string, raw: unknown) => {
    const text = typeof raw === "string" ? raw.trim() : raw == null ? "" : String(raw);
    if (text) entries.push({ key, value: formatPdfDate(text) });
  };
  for (const key of PDF_INFO_FIELDS) push(key, info[key]);
  // Anything the producer invented for itself ("Company", "SourceModified", a
  // document-management id). pdf.js parks these under `Custom`, and they are
  // routinely the most identifying part of the whole dict.
  for (const [key, raw] of Object.entries(info.Custom ?? {})) push(key, raw);
  return { entries, xmp: md.metadata != null };
}

// ── Blacking text out (#pdf-redact) ──────────────────────────────────────────
// A redacted sheet is not copied at all: it is rasterised with its marked areas
// painted over, and the raster becomes the whole page. See `flattenPage` below for
// why nothing gentler is on offer.

/** How sharp a flattened page is. 200 dpi keeps 10pt text crisp on screen and in
 *  print while staying roughly a tenth of the size of a 600 dpi scan. */
export const REDACT_DEFAULT_DPI = 200;

/** JPEG rather than PNG: a text page at 200 dpi is ~0.4 MB against ~3 MB, and the
 *  quality is high enough that the artefacts are invisible at reading zoom. The
 *  black areas are painted BEFORE encoding, so nothing lossy is load-bearing. */
const REDACT_JPEG_QUALITY = 0.92;

/** Ceiling on a raster's pixel count. WebKit refuses to allocate an oversized
 *  canvas (silently, as a blank one), and an A0 poster at 300 dpi is 100 MP — so an
 *  outsized page loses resolution rather than its content. */
const REDACT_MAX_PIXELS = 40e6;

/** A page rendered to image bytes, with its blackouts already burned into them. */
export interface PageRaster {
  bytes: Uint8Array;
  /** `image/jpeg` or `image/png` — anything else is not embeddable. */
  mime: string;
  /** The page box the image fills, in big points (the sheet's rotated size). */
  widthPt: number;
  heightPt: number;
}

/** Renders one sheet with its marks burned in. Injectable so `buildPdf` is testable
 *  without a canvas, and so a future backend rasteriser can replace it wholesale. */
export type PageRasterizer = (src: PdfSource, ref: PageRef, dpi: number) => Promise<PageRaster>;

/** The base64 payload of a canvas data URL, as bytes. */
function dataUrlToBytes(url: string): Uint8Array {
  const base64 = url.slice(url.indexOf(",") + 1);
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/**
 * Render a sheet at `dpi` with its marked areas filled black.
 *
 * The turn the viewer applied is baked into the raster (pdf.js takes the total
 * rotation, as everywhere else in this viewer), so the page this becomes carries no
 * `/Rotate` of its own — which is also why the marks, which are stored in that same
 * rotated space, are simply multiplied by the scale.
 */
export async function rasterizeRedactedPage(
  src: PdfSource,
  ref: PageRef,
  dpi = REDACT_DEFAULT_DPI,
): Promise<PageRaster> {
  const page = await src.doc.getPage(ref.page);
  await paintStoredValues(src.doc, page);
  const rotation = (((page.rotate + ref.rot) % 360) + 360) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const wanted = dpi / 72;
  const fit = Math.sqrt(REDACT_MAX_PIXELS / (base.width * base.height * wanted * wanted));
  const scale = fit < 1 ? wanted * fit : wanted;
  const viewport = page.getViewport({ scale, rotation });

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not rasterise the page to black areas out.");
  // A page with no background of its own would otherwise flatten onto transparency,
  // which prints and composites as black.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // `ENABLE_STORAGE` for the reader's reason (see `PdfPageCanvas`): a highlight the
  // viewer has read is suppressed in the document's annotation storage because the
  // viewer draws it itself, and this raster is then given that sheet's highlights back
  // as real annotations by `writePageNotes`. Rendering with the default mode would
  // ignore the suppression, bake the file's copy into the pixels, and leave the
  // flattened sheet wearing every highlight twice.
  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
    annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE,
  }).promise;

  // Painted over the rendered pixels, so the covered glyphs are gone from the image
  // as well as from the document — the pixels ARE the page from here on.
  ctx.fillStyle = "#000000";
  for (const m of ref.marks ?? []) {
    ctx.fillRect(m.x * scale, m.y * scale, m.w * scale, m.h * scale);
  }

  return {
    bytes: dataUrlToBytes(canvas.toDataURL("image/jpeg", REDACT_JPEG_QUALITY)),
    mime: "image/jpeg",
    widthPt: base.width,
    heightPt: base.height,
  };
}

// ── Remarks (#pdf-notes) ─────────────────────────────────────────────────────
// A remark is written into the file as the PDF's OWN `/Text` annotation — a sticky
// note — which is the whole feature: what is saved here opens as a comment in
// Acrobat, in Okular, in a browser's viewer, in whatever the reader's colleague uses.
// Nothing is stored beside the document and nothing about the format is Tabtivity's own.

/** The default note colour, as a PDF `/C` triple: the yellow every reader draws a
 *  comment in, so a remark saved with no colour of its own still looks like one. */
const NOTE_DEFAULT_COLOR: [number, number, number] = [1, 0.82, 0.24];

/** The annotation flags a remark is written with. Bit 3 (`Print`) so a remark that is
 *  visible on screen is on the printout too — a comment nobody can print is half a
 *  comment — and nothing else: `Hidden` and `NoView` are how a note goes missing, and
 *  `ReadOnly` would stop the reader's other viewer from editing what we wrote. */
const NOTE_FLAGS = 4;

/**
 * How a sheet's remarks are mapped from the sheet's rotated space into the page's own
 * user space. Injectable for {@link BuildPdfOptions.noteViewport}'s reason: the real
 * one is pdf.js's page viewport, which carries the crop box and the total rotation,
 * and a test has neither.
 */
export type NoteViewportFor = (src: PdfSource, ref: PageRef) => Promise<PointViewport>;

/** The default: the page's own pdf.js viewport at scale 1, turned exactly as the
 *  reader has it — the same viewport the remark's position was measured against. */
const pdfjsNoteViewport: NoteViewportFor = async (src, ref) => {
  const page = await src.doc.getPage(ref.page);
  return page.getViewport({
    scale: 1,
    rotation: (((page.rotate + ref.rot) % 360) + 360) % 360,
  });
};

/** One remark as a `/Text` annotation dict, registered in `out`. */
function noteAnnotation(
  out: PDFDocument,
  page: PDFPage,
  note: PdfNote,
  viewport: PointViewport,
): PDFRef {
  const [r, g, b] = note.color ?? NOTE_DEFAULT_COLOR;
  const dict = out.context.obj({
    Type: "Annot",
    Subtype: "Text",
    // The icon a viewer draws. `Comment` is the speech bubble, and the one every
    // reader has an icon for.
    Name: note.icon ?? "Comment",
    Rect: noteRectInPdfSpace(note, viewport),
    // Hex, not a literal string: `PDFHexString.fromText` writes UTF-16BE with the
    // byte-order mark a PDF text string needs, so a remark in German, Greek or
    // Japanese survives — a literal would mangle everything outside PDFDocEncoding.
    Contents: PDFHexString.fromText(note.text),
    ...(note.author ? { T: PDFHexString.fromText(note.author) } : {}),
    ...(note.created ? { CreationDate: PDFString.of(note.created) } : {}),
    ...(note.modified ? { M: PDFString.of(note.modified) } : {}),
    C: [r, g, b],
    F: NOTE_FLAGS,
    // `/NM` is the annotation's own name, which a viewer uses to address it; ours is
    // unique within the page, which is all the format asks of it.
    NM: PDFString.of(note.id),
    // The page an annotation belongs to. Optional in the format and written anyway:
    // a reader that follows it from a comment list gets to the right page.
    P: page.ref,
  });
  return out.context.register(dict);
}

/** How opaque a highlight is drawn (`/CA`). A highlighter pen is see-through — the
 *  words under it have to stay readable, which is the whole point of marking them —
 *  and this is the value the appearance stream and the on-screen overlay share. */
export const HIGHLIGHT_ALPHA = 0.4;

/**
 * The appearance stream for a highlight, as a form XObject.
 *
 * Writing one is optional in the format: a reader **may** synthesise an appearance for
 * a markup annotation that ships none, and the big ones (pdf.js, PDFium, poppler,
 * PDFKit) all do. It is written anyway, for the case those readers are not in: a
 * printer's rasteriser, a thumbnail service, a PDF/A validator, an old viewer. The
 * cost is ~200 bytes per highlight; the failure it avoids is a mark that is simply not
 * there in whatever the document was sent to be looked at in.
 *
 * `/Multiply` is what makes it a highlighter rather than a sticker: a plain fill at
 * 40% washes the glyphs out towards the fill colour, while multiplying keeps the black
 * text black and tints only the paper. The `ExtGState` is also what stops pdf.js
 * *discarding* what we wrote — it takes an appearance without one as a sign the
 * producer got it wrong and regenerates its own (`HighlightAnnotation`, "ignoring
 * built-in appearance stream").
 *
 * The form's BBox is the annotation's `/Rect` with an identity `/Matrix`, so the
 * quads can be drawn in the page's own coordinates and need no second mapping.
 */
function highlightAppearance(
  out: PDFDocument,
  rect: [number, number, number, number],
  quads: readonly number[],
  color: [number, number, number],
): PDFRef {
  const [r, g, b] = color;
  const ops: string[] = ["/GS0 gs", `${fixed(r)} ${fixed(g)} ${fixed(b)} rg`];
  // The quads arrive in the same top-left/top-right/bottom-left/bottom-right run the
  // annotation carries, so a box is corners 0 and 3 — read from the array rather than
  // recomputed, or the paint and the `/QuadPoints` could describe different boxes.
  for (let i = 0; i + 7 < quads.length; i += 8) {
    const x = Math.min(quads[i], quads[i + 4]);
    const y = Math.min(quads[i + 1], quads[i + 5]);
    const w = Math.abs(quads[i + 2] - quads[i]);
    const h = Math.abs(quads[i + 1] - quads[i + 5]);
    ops.push(`${fixed(x)} ${fixed(y)} ${fixed(w)} ${fixed(h)} re`);
  }
  ops.push("f");

  const gs = out.context.register(
    out.context.obj({
      Type: "ExtGState",
      BM: "Multiply",
      CA: HIGHLIGHT_ALPHA,
      ca: HIGHLIGHT_ALPHA,
    }),
  );
  const stream = out.context.flateStream(ops.join("\n"), {
    Type: "XObject",
    Subtype: "Form",
    FormType: 1,
    BBox: rect,
    Matrix: [1, 0, 0, 1, 0, 0],
    Resources: { ExtGState: { GS0: gs } },
  });
  return out.context.register(stream);
}

/** A number as a short decimal string. A PDF content stream is text, and JavaScript's
 *  default rendering of a converted coordinate runs to seventeen digits — none of
 *  which is meaningful at 1/72 of an inch. */
const fixed = (n: number) => (Math.round(n * 1000) / 1000).toString();

/** One highlight as a `/Highlight` annotation dict, registered in `out`. */
function highlightAnnotation(
  out: PDFDocument,
  page: PDFPage,
  note: PdfNote,
  viewport: PointViewport,
): PDFRef {
  const quads = note.quads ?? [];
  const color = note.color ?? HIGHLIGHT_DEFAULT_COLOR;
  const rect = highlightRectInPdfSpace(quads, viewport);
  const points = quadPointsInPdfSpace(quads, viewport);
  const dict = out.context.obj({
    Type: "Annot",
    Subtype: "Highlight",
    Rect: rect,
    QuadPoints: points,
    // The remark itself. A highlight with nothing written about it carries an empty
    // string rather than no key at all: `/Contents` is where a reader puts the cursor
    // to add a comment, and an absent one makes some of them refuse the edit.
    Contents: PDFHexString.fromText(note.text),
    ...(note.author ? { T: PDFHexString.fromText(note.author) } : {}),
    ...(note.created ? { CreationDate: PDFString.of(note.created) } : {}),
    ...(note.modified ? { M: PDFString.of(note.modified) } : {}),
    C: [...color],
    CA: HIGHLIGHT_ALPHA,
    F: NOTE_FLAGS,
    NM: PDFString.of(note.id),
    P: page.ref,
    AP: { N: highlightAppearance(out, rect, points, [...color]) },
  });
  return out.context.register(dict);
}

/**
 * Replace a page's remark annotations — `/Text` and `/Highlight` — with the
 * arrangement's remarks for that sheet.
 *
 * The page's *other* annotations are kept exactly as they are — its links above all,
 * which is what a `hyperref` document is mostly made of, and equally its underlines,
 * strikeouts, ink and stamps, none of which this viewer reads and therefore none of
 * which it may rewrite. Only the two subtypes remarks are made of are replaced, and
 * only on a sheet the reader actually edited a remark on: a page whose `notes` the
 * arrangement never took over does not come through here at all.
 *
 * A dropped note takes its `/Popup` with it. A popup is a second annotation holding
 * the box a viewer opens the comment in; left behind, it is an orphan pointing at an
 * object that no longer exists, which some readers draw as an empty floating window.
 *
 * The array is rebuilt rather than edited in place because a duplicated sheet shares
 * one copied `/Annots` array with its twin (pdf-lib's copier maps each source object
 * to a single copy), and editing that array would write one sheet's remarks onto
 * both.
 */
function writePageNotes(
  out: PDFDocument,
  page: PDFPage,
  notes: readonly PdfNote[],
  viewport: PointViewport,
): void {
  const context = out.context;
  const existing = page.node.Annots();
  const kept: (PDFRef | PDFDict)[] = [];
  const droppedPopups = new Set<string>();

  if (existing) {
    const elements: (PDFRef | PDFDict)[] = [];
    for (let i = 0; i < existing.size(); i++) {
      const el = existing.get(i);
      if (el instanceof PDFRef || el instanceof PDFDict) elements.push(el);
    }
    // First pass: which of them go, and which popups go with them.
    const drop = new Set<PDFRef | PDFDict>();
    for (const el of elements) {
      const dict = el instanceof PDFRef ? context.lookupMaybe(el, PDFDict) : el;
      const subtype = dict?.get(PDFName.of("Subtype"));
      if (subtype !== PDFName.of("Text") && subtype !== PDFName.of("Highlight")) continue;
      drop.add(el);
      const popup = dict!.get(PDFName.of("Popup"));
      if (popup instanceof PDFRef) droppedPopups.add(popup.tag);
    }
    for (const el of elements) {
      if (drop.has(el)) continue;
      if (el instanceof PDFRef && droppedPopups.has(el.tag)) continue;
      kept.push(el);
    }
  }

  for (const note of notes) {
    // A highlight is written whether or not anything was said about it — the mark on
    // the sentence is the point of it. A sticky note with nothing in it is not: an
    // empty marker is indistinguishable from a bug in the reader that opens the file
    // next, so emptying one is how it is deleted.
    if (isHighlight(note)) kept.push(highlightAnnotation(out, page, note, viewport));
    else if (note.text.trim()) kept.push(noteAnnotation(out, page, note, viewport));
  }

  if (kept.length === 0) page.node.delete(PDFName.of("Annots"));
  else page.node.set(PDFName.of("Annots"), context.obj(kept));
}

/** How `buildPdf` writes the pages it is given. */
export interface BuildPdfOptions {
  emptyMsg?: string;
  sourceClosedMsg?: string;
  /** Resolution for sheets carrying blackouts; ignored by every other page. */
  redactDpi?: number;
  /** Overrides the pdf.js/canvas rasteriser (tests, and a future backend one). */
  rasterize?: PageRasterizer;
  /** Overrides where a remark's anchor is mapped to in the page's own space
   *  (tests). The default asks pdf.js for the sheet's viewport, which is the same
   *  one the anchor was measured against on screen. */
  noteViewport?: NoteViewportFor;
  /** Write the file with no metadata at all (#pdf-meta) — see {@link scrubMetadata}. */
  stripMetadata?: boolean;
  /** The values typed into the viewed file's form fields (#pdf-forms), keyed by
   *  annotation id — see {@link applyFormValues}. Only ever the `SELF` source's. */
  formValues?: ReadonlyMap<string, FormValue>;
  /** Overrides how {@link formValues} are written into the bytes (tests; the
   *  default is pdf.js's own save). */
  applyForm?: FormApplier;
  /** The pdf.js worker the default {@link applyForm} opens its document on. */
  worker?: PDFWorker;
}

// ── Form fields (#pdf-forms) ────────────────────────────────────────────────

/** Writes form values into a PDF's bytes; see {@link applyFormValues}. */
export type FormApplier = (
  bytes: Uint8Array,
  values: ReadonlyMap<string, FormValue>,
) => Promise<Uint8Array>;

/**
 * Write form values into a PDF with pdf.js's own save.
 *
 * pdf.js, not pdf-lib, for two reasons. It is the code that has been painting the
 * values on screen (`ANNOT_MODE` reads the same storage), so the appearance it writes
 * is the one the reader saw — in the field's own font, comb boxes and all — where
 * pdf-lib's would be Helvetica and refuse every character outside WinAnsi. And it
 * writes an INCREMENTAL update: the original bytes stay as they are with the changed
 * fields appended, which keeps everything else in the file exactly as it was.
 *
 * A fresh document over `bytes` rather than the one on screen: the save has to start
 * from the bytes the file holds NOW, which after an autosave are no longer the ones
 * the reader's document was opened from. The ids still match, because neither this
 * save nor pdf-lib's in-place one renumbers an object that already exists.
 */
export async function applyFormValues(
  bytes: Uint8Array,
  values: ReadonlyMap<string, FormValue>,
  worker?: PDFWorker,
): Promise<Uint8Array> {
  // pdf.js detaches what it is handed; the caller's bytes are a source's pristine copy.
  const doc = await loadPdf(bytes.slice(), worker);
  try {
    for (const [id, value] of values) {
      doc.annotationStorage.setValue(id, { value: Array.isArray(value) ? [...value] : value });
    }
    return await doc.saveDocument();
  } finally {
    void doc.loadingTask.destroy().catch(() => {});
  }
}

/** Does this source carry a form a reader could fill? Read from pdf.js's own field
 *  list, so a document with an empty `/AcroForm` (LaTeX's `hyperref` writes one)
 *  does not count. */
export async function sourceHasForm(src: PdfSource): Promise<boolean> {
  try {
    return fieldIndexOf((await src.doc.getFieldObjects()) as FieldObjects) != null;
  } catch {
    return false;
  }
}

/**
 * Will a save of `list` write the viewed file IN PLACE ({@link buildPdf}'s first
 * path)? Only the identity arrangement can — nothing moved, turned, merged or
 * blacked out — and not while the metadata is to be deleted, which wants the rebuild
 * (see {@link scrubMetadata}).
 */
export function savesInPlace(list: PageList, selfPageCount: number, stripMetadata: boolean): boolean {
  return !stripMetadata && isPristineExceptNotes(list, selfPageCount);
}

/**
 * Would saving `list` flatten a form (#pdf-forms)? True for a rebuild that copies
 * pages of a source with fillable fields — the reader is asked first, the way a
 * blackout is.
 */
export async function saveFlattensForm(
  list: PageList,
  sources: PdfSources,
  stripMetadata: boolean,
): Promise<boolean> {
  const self = sources.get(SELF);
  if (self && savesInPlace(list, self.doc.numPages, stripMetadata)) return false;
  for (const id of new Set(list.filter((r) => !r.marks?.length).map((r) => r.src))) {
    const src = sources.get(id);
    if (src && (await sourceHasForm(src))) return true;
  }
  return false;
}

/**
 * Add a redacted sheet to `out` as a flat image of itself.
 *
 * This is the whole security claim of the feature, so it is worth being explicit
 * about what it does and what it costs. The page is **not** copied and then covered:
 * a rectangle drawn over text hides nothing, because the glyphs stay in the content
 * stream and come back out of any copy, extract or annotation delete — that is the
 * standard way redactions leak, and it is the failure this code exists to make
 * impossible. Instead the sheet is rendered to pixels, the marked areas are painted
 * out of *those*, and the image becomes the page. What is destroyed with the text is
 * everything else the page held: its own text layer, its vector art, its links and
 * annotations, its tagging. That is a real cost, and it is why only sheets that carry
 * a mark are flattened — every other page of the document is copied across intact.
 *
 * The alternative — editing the content stream to drop just the glyphs inside each
 * box — keeps the rest of the page and is not on offer, deliberately: doing it
 * correctly means tracking text state, font metrics and every form XObject well
 * enough to know where each glyph lands, and a redaction that is subtly wrong is
 * worse than one that is heavy-handed.
 */
async function flattenPage(
  out: PDFDocument,
  src: PdfSource,
  ref: PageRef,
  dpi: number,
  rasterize: PageRasterizer,
): Promise<PDFPage> {
  const raster = await rasterize(src, ref, dpi);
  const image =
    raster.mime === "image/png"
      ? await out.embedPng(raster.bytes)
      : await out.embedJpg(raster.bytes);
  const page = out.addPage([raster.widthPt, raster.heightPt]);
  page.drawImage(image, { x: 0, y: 0, width: raster.widthPt, height: raster.heightPt });
  return page;
}

/**
 * The mapping for a flattened sheet, which needs no viewport at all: the raster IS
 * the page, at the rotated size and with the turn already baked into the pixels, so
 * the remark's own (rotated, top-left) space differs from the new page's user space
 * by nothing but the flipped y axis.
 */
const rasterNoteViewport = (heightPt: number): PointViewport => ({
  convertToPdfPoint: (x, y) => [x, heightPt - y],
});

/**
 * Build the arrangement into a real PDF.
 *
 * Pages are copied out of each source with `copyPages`, which brings the page's
 * content and resources across. A DUPLICATED entry gets its own copy — the same page
 * object cannot be added to a document twice — which is why the copy is driven by the
 * entry list rather than by a set of page numbers.
 *
 * `rot` is the turn the *viewer* applied, on top of whatever the page already carried
 * in its `/Rotate`, so the two are added rather than the latter overwritten.
 *
 * A sheet carrying blackouts takes the other path entirely — see {@link flattenPage}.
 *
 * `stripMetadata` writes the file with nothing said about it — see
 * {@link scrubMetadata} for which of the three metadata stores each step deals with.
 *
 * Throws when the arrangement is empty (a PDF must have at least one page) or when a
 * source it references is not loaded.
 */
export async function buildPdf(
  list: PageList,
  sources: PdfSources,
  opts: BuildPdfOptions = {},
): Promise<Uint8Array> {
  const {
    emptyMsg = "A PDF must have at least one page.",
    sourceClosedMsg = "The source document for some pages is no longer open.",
    redactDpi = REDACT_DEFAULT_DPI,
    rasterize = rasterizeRedactedPage,
    noteViewport = pdfjsNoteViewport,
    stripMetadata = false,
  } = opts;
  if (list.length === 0) {
    throw new Error(emptyMsg);
  }
  const applyForm: FormApplier = opts.applyForm ?? ((b, v) => applyFormValues(b, v, opts.worker));
  const formValues = opts.formValues?.size ? opts.formValues : undefined;

  // ── In place: the identity arrangement (#pdf-forms) ──────────────────────
  // Nothing moved, turned, merged or blacked out, so the file is EDITED rather than
  // rebuilt: form values through pdf.js's incremental save, remarks onto the pages
  // where they sit. A rebuild copies pages into a fresh document and loses whatever
  // lives in the catalog rather than on a page — the form, the bookmarks, named
  // destinations, page labels, the structure tree — which is why saving one remark
  // must not take that path.
  const self = sources.get(SELF);
  if (self && !stripMetadata && list.every((r) => r.src === SELF)) {
    let bytes = await sourceBytes(self).catch(() => undefined);
    if (!bytes) throw new Error(sourceClosedMsg);
    const count = self.doc?.numPages ?? (await PDFDocument.load(bytes, { ignoreEncryption: true })).getPageCount();
    if (savesInPlace(list, count, stripMetadata)) {
      if (formValues) bytes = await applyForm(bytes, formValues);
      const owned = list.filter((r) => r.notes);
      if (owned.length === 0) return bytes;
      // `updateMetadata: false`: pdf-lib would otherwise stamp its own Producer and
      // Creator and a CreationDate of now over the author's.
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
      for (const ref of owned) {
        writePageNotes(doc, doc.getPage(ref.page - 1), ref.notes!, await noteViewport(self, ref));
      }
      doc.setModificationDate(new Date());
      return doc.save();
    }
  }

  // `updateMetadata` is pdf-lib's own `/Info` dict: a Producer and Creator naming the
  // library, a ModDate of now, and a CreationDate of now. Harmless on an ordinary
  // save, and exactly the wrong thing to write into a file the reader just asked to
  // have its metadata deleted — so it is declined at the source rather than removed
  // afterwards, which would leave the dict serialized in the bytes as an orphan.
  const out = await PDFDocument.create({ updateMetadata: !stripMetadata });

  // Copy from each source in ONE `copyPages` call, so shared resources (fonts,
  // images) are brought over once per source rather than once per page. Redacted
  // sheets are left out of the copy: nothing of their original may reach the output.
  const plain = list.filter((r) => !r.marks?.length);
  const copies = new Map<string, Awaited<ReturnType<PDFDocument["copyPages"]>>[number]>();
  for (const src of new Set(plain.map((r) => r.src))) {
    const held = sources.get(src);
    // `sourceBytes` re-reads for a source that does not hold its bytes (see
    // {@link PdfSource}). A read that fails — the file is gone, or the backend
    // refuses it — is the same situation as a source that was never open.
    let bytes = held && (await sourceBytes(held).catch(() => undefined));
    if (!bytes) throw new Error(sourceClosedMsg);
    // What was typed into the form goes into the bytes first, so the flatten below
    // burns in the values the reader sees rather than the ones the file had.
    if (src === SELF && formValues) bytes = await applyForm(bytes, formValues);
    const from = await PDFDocument.load(bytes, { ignoreEncryption: true });
    // A rebuild cannot keep a form (see `flattenFormFields`); it keeps its values.
    flattenFormFields(from);
    const refs = plain.filter((r) => r.src === src);
    // Nothing of a sheet that is not copied may arrive through one that is.
    const kept = new Set(refs.map((r) => r.page - 1));
    forgetPages(from, kept);
    if (list.some((r) => r.src === src && r.marks?.length)) keepNamedResources(from, kept);
    const copied = await out.copyPages(
      from,
      refs.map((r) => r.page - 1),
    );
    refs.forEach((r, i) => copies.set(r.id, copied[i]));
  }

  // In list order, so a flattened sheet lands where it sits in the arrangement.
  // Sequential rather than concurrent: each raster is a full-page canvas, and a
  // 300-page document would otherwise hold every one of them at once.
  for (const ref of list) {
    if (ref.marks?.length) {
      const src = sources.get(ref.src);
      if (!src) throw new Error(sourceClosedMsg);
      const flat = await flattenPage(out, src, ref, redactDpi, rasterize);
      // A flattened sheet keeps its remarks even though it kept nothing else: the
      // blackout destroys what was ON the page, and a comment about it is the
      // reader's own work, written after the fact and in a space that survives the
      // rasterisation unchanged.
      if (ref.notes?.length) {
        writePageNotes(out, flat, ref.notes, rasterNoteViewport(flat.getHeight()));
      }
      continue;
    }
    const page = copies.get(ref.id);
    if (!page) continue;
    if (ref.rot) {
      const base = page.getRotation().angle;
      page.setRotation(degrees((((base + ref.rot) % 360) + 360) % 360));
    }
    // Remarks (#pdf-notes) are written before the page is added, though nothing
    // depends on the order — only sheets whose remarks the arrangement took over
    // come through here at all, so an untouched page's own comments are copied
    // across exactly as they were, along with every other annotation it carries.
    if (ref.notes) {
      const src = sources.get(ref.src);
      if (!src) throw new Error(sourceClosedMsg);
      writePageNotes(out, page, ref.notes, await noteViewport(src, ref));
    }
    out.addPage(page);
  }

  // After the pages are in, so the copied page dicts are there to be scrubbed, and
  // before `save()`, whose flush is what would register the leftovers permanently.
  // A blackout scrubs the kept pages whatever the switch says: an editor's
  // `/PieceInfo` or a thumbnail on one can hold the blacked-out page's text. The
  // document level needs nothing more: the copy is a fresh document, so only
  // pdf-lib's own `/Info` is there, and that stays the switch's call.
  const redacted = list.some((r) => r.marks?.length);
  if (stripMetadata || redacted) scrubMetadata(out, redacted);

  return out.save();
}
