/**
 * The document surgery behind a rebuilt PDF, pdf-lib only: what must not travel
 * into the file along with the pages that are copied. Shared by the desktop
 * viewer's save (`components/embed/pdf/pdfDoc.ts`) and the phone's sealed frame
 * (`mobile-web/src/pdfFrame/redact.ts`), so it imports nothing but pdf-lib.
 */
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  concatTransformationMatrix,
  decodePDFRawStream,
  drawObject,
  popGraphicsState,
  pushGraphicsState,
} from "pdf-lib";
import type { PDFContext, PDFObject } from "pdf-lib";

// ── Deleting the metadata (#pdf-meta) ────────────────────────────────────────

/**
 * Keys whose value describes the file rather than being part of it. `/Metadata` is
 * an XMP packet (a second, parallel copy of the `/Info` fields plus whatever else the
 * producer wrote), `/PieceInfo` is a private scratch space an editor left behind —
 * Illustrator and Word both keep whole working documents in there — and
 * `/LastModified` is the timestamp that belongs with it.
 */
const META_KEYS = ["Metadata", "PieceInfo", "LastModified"].map((k) => PDFName.of(k));

/**
 * What else a copied page carries that is not drawn by it and can hold another
 * page's contents: `/Thumb`, a picture the producer made (stale, or of the whole
 * spread), and `/SeparationInfo`, which names the page's sibling separations.
 * Together with {@link META_KEYS} they come off every page of a blacked-out copy.
 */
const PAGE_PRIVATE_KEYS = [...META_KEYS, ...["Thumb", "SeparationInfo"].map((k) => PDFName.of(k))];

/**
 * Drop every trace of the sources' metadata from a document about to be written.
 *
 * Three separate stores have to be dealt with, which is the reason this is not a
 * one-liner. The **`/Info` dict** never arrives here at all — the output is a fresh
 * document, so the writer (`buildPdf`) simply declines to have one created (pdf-lib writes
 * its own Producer, Creator and a `CreationDate` of *now* otherwise, and a timestamp
 * saying when the file was made is itself metadata). The **catalog** of a fresh
 * document holds no XMP either. What genuinely comes across is the **page** level:
 * `copyPages` brings each page's dict over as it stands, XMP packet, `/PieceInfo` and
 * all — so those keys are deleted here.
 *
 * Deleting the key is not enough on its own, and that is the subtle part. pdf-lib
 * serializes every object registered in the context, reachable or not, so an XMP
 * stream whose only reference has just been removed would still be written into the
 * file in full — deleted from the structure and perfectly readable in the bytes,
 * which is the same shape of failure as a black rectangle drawn over text. Hence the
 * sweep: everything the trailer cannot reach is dropped from the context as well.
 *
 * `redacted`: the copy carries a blackout. Its kept pages then lose
 * {@link PAGE_PRIVATE_KEYS} too, since `/PieceInfo` or a thumbnail can hold the
 * blacked-out page's text. The desktop runs this for every such save, whatever its
 * "delete metadata" switch says; the switch then only decides the `/Info` dict.
 */
export function scrubMetadata(out: PDFDocument, redacted = false): void {
  for (const key of META_KEYS) out.catalog.delete(key);
  for (const page of out.getPages()) {
    for (const key of redacted ? PAGE_PRIVATE_KEYS : META_KEYS) page.node.delete(key);
  }
  collectGarbage(out.context);
}

/**
 * Drop every registered object the trailer can no longer reach.
 *
 * A plain mark-and-sweep from the trailer's four entries. It is safe by construction
 * — anything still referenced from the catalog is kept — and it runs *before* the
 * save, i.e. before pdf-lib's own flush registers the images a redacted sheet
 * embeds; those are already referenced from their page's resources, so they are
 * reachable when it matters and simply not present yet when it does not.
 */
function collectGarbage(context: PDFContext): void {
  const live = new Set<string>();
  const stack: unknown[] = [
    context.trailerInfo.Root,
    context.trailerInfo.Info,
    context.trailerInfo.Encrypt,
    context.trailerInfo.ID,
  ];
  while (stack.length > 0) {
    const obj = stack.pop();
    if (obj instanceof PDFRef) {
      if (live.has(obj.tag)) continue;
      live.add(obj.tag);
      const target = context.lookup(obj);
      if (target) stack.push(target);
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    } else if (obj instanceof PDFDict) {
      stack.push(...obj.values());
    } else if (obj instanceof PDFArray) {
      stack.push(...obj.asArray());
    }
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!live.has(ref.tag)) context.delete(ref);
  }
}

// ── Pages that stay out (#pdf-redact) ────────────────────────────────────────

/**
 * Empty every page of `from` that is NOT copied (`kept`: 0-based), so nothing on
 * one can come along with those that are.
 *
 * `copyPages` copies whatever a page reaches. A link with an explicit destination
 * names its target's page object, so a contents page pulls every page it lists into
 * the new file — outside the page tree, shown by no reader, and complete in the
 * bytes. On a blacked-out page that is the text the mark was drawn to destroy. The
 * same goes for the other ways from one page to another's contents: its annotations
 * (a comment's reply, a popup), the form's fields, and a structure destination.
 *
 * Call it after {@link flattenFormFields}, which has taken the fields off the pages.
 */
export function forgetPages(from: PDFDocument, kept: ReadonlySet<number>): void {
  const { context } = from;
  const empty = (ref: unknown) => {
    if (ref instanceof PDFRef) context.assign(ref, context.obj({}));
  };
  let dropped = false;
  from.getPages().forEach((page, i) => {
    if (kept.has(i)) return;
    dropped = true;
    page.node.Annots()?.asArray().forEach(empty);
    empty(page.ref);
  });
  if (!dropped) return;
  for (const [ref, object] of context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    const isField = object.get(PDFName.of("FT")) || object.get(PDFName.of("Subtype")) === PDFName.of("Widget");
    if (isField) empty(ref);
    else dropStructureDestinations(object);
  }
}

/** Take `/SD` — a destination in the structure tree, which holds every page's
 *  alternate text — off a dict and the direct ones inside it. */
function dropStructureDestinations(object: PDFObject): void {
  if (object instanceof PDFDict) {
    object.delete(PDFName.of("SD"));
    object.values().forEach(dropStructureDestinations);
  } else if (object instanceof PDFArray) {
    object.asArray().forEach(dropStructureDestinations);
  }
}

/** A content stream names what it draws as `/Name`; every such name in `text`. */
function namesIn(text: string, into: Set<PDFName>): void {
  for (const [, name] of text.matchAll(/\/([^\s()<>[\]{}/%]+)/g)) into.add(PDFName.of(name));
}

function contentText(stream: unknown): string {
  if (stream instanceof PDFRawStream) return new TextDecoder("latin1").decode(decodePDFRawStream(stream).decode());
  if (stream instanceof PDFStream) return new TextDecoder("latin1").decode(stream.getContents());
  return "";
}

/** Colour spaces that apply without being named. */
const IMPLICIT_RESOURCES = ["DefaultGray", "DefaultRGB", "DefaultCMYK"].map((name) => PDFName.of(name));

/**
 * Leave each kept page (`kept`: 0-based) only the resources its own content names.
 *
 * Producers routinely give every page one shared resource dict, which lists all the
 * pictures and drawing blocks of the whole document: a scan's page images, or a page
 * whose text sits in a form XObject. Copying one page then copies them all, the
 * blacked-out page's included. Forms, patterns and Type 3 fonts carry resources of
 * their own, often that same dict, and are cut alike. A part with no resources draws
 * from its container's, so the names it uses are kept everywhere.
 *
 * Throws when a content stream cannot be decoded: what it draws is then not known,
 * and keeping everything would be the leak this exists to close.
 */
export function keepNamedResources(from: PDFDocument, kept: ReadonlySet<number>): void {
  const { context } = from;
  const RESOURCES = PDFName.of("Resources");
  const own: { dict: PDFDict; resources: PDFDict; names: Set<PDFName> }[] = [];
  const everywhere = new Set<PDFName>();

  const add = (dict: PDFDict, resources: PDFDict | undefined, streams: unknown[]) => {
    const names = resources ? new Set<PDFName>() : everywhere;
    for (const stream of streams) namesIn(contentText(stream), names);
    if (resources) own.push({ dict, resources, names });
  };
  from.getPages().forEach((page, i) => {
    if (!kept.has(i)) return;
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => context.lookup(ref)) : [contents];
    add(page.node, page.node.Resources(), streams);
  });
  for (const [, object] of context.enumerateIndirectObjects()) {
    if (object instanceof PDFStream) {
      const { dict } = object;
      if (dict.get(PDFName.of("Subtype")) === PDFName.of("Form") || dict.has(PDFName.of("PatternType"))) {
        add(dict, dict.lookupMaybe(RESOURCES, PDFDict), [object]);
      }
    } else if (object instanceof PDFDict && object.get(PDFName.of("Subtype")) === PDFName.of("Type3")) {
      const glyphs = object.lookupMaybe(PDFName.of("CharProcs"), PDFDict)?.values() ?? [];
      add(object, object.lookupMaybe(RESOURCES, PDFDict), glyphs.map((ref) => context.lookup(ref)));
    }
  }

  for (const { dict, resources, names } of own) {
    // A fresh dict each: the one it replaces may be every other page's too.
    const cut = context.obj({});
    for (const [category, value] of resources.entries()) {
      const entries = context.lookup(value);
      if (!(entries instanceof PDFDict)) {
        cut.set(category, value);
        continue;
      }
      const used = context.obj({});
      for (const [name, entry] of entries.entries()) {
        if (names.has(name) || everywhere.has(name) || IMPLICIT_RESOURCES.includes(name)) used.set(name, entry);
      }
      cut.set(category, used);
    }
    dict.set(RESOURCES, cut);
  }
}

// ── Form fields (#pdf-forms) ────────────────────────────────────────────────

/** The annotation flags that keep a widget off the screen: `Hidden` (2), `NoView` (32). */
const UNSEEN_FLAGS = 2 | 32;

/**
 * The stream a widget currently shows: its normal appearance, or — for a check box
 * or radio button, whose `/N` is a dict of states — the state its `/AS` names.
 * Registered if it was a direct object, since a page can only draw a referenced one.
 */
function widgetAppearance(doc: PDFDocument, widget: PDFDict): PDFRef | undefined {
  const ctx = doc.context;
  const ap = widget.lookupMaybe(PDFName.of("AP"), PDFDict);
  const normal = ap?.get(PDFName.of("N"));
  let chosen: unknown = normal;
  const normalObj = normal instanceof PDFRef ? ctx.lookup(normal) : normal;
  if (normalObj instanceof PDFDict && !(normalObj instanceof PDFStream)) {
    const state = widget.get(PDFName.of("AS"));
    chosen = state instanceof PDFName ? normalObj.get(state) : undefined;
  }
  if (chosen instanceof PDFRef) {
    return ctx.lookup(chosen) instanceof PDFStream ? chosen : undefined;
  }
  if (chosen instanceof PDFStream) return ctx.register(chosen);
  return undefined;
}

function numbersOf(arr: PDFArray | undefined, n: number): number[] | undefined {
  if (!arr || arr.size() < n) return undefined;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = arr.get(i);
    if (!(v instanceof PDFNumber)) return undefined;
    out.push(v.asNumber());
  }
  return out;
}

/**
 * Where a form XObject has to be drawn so it lands in its widget's `/Rect`: the
 * algorithm of the PDF spec (12.5.5) — the appearance's `/BBox` through its own
 * `/Matrix`, boxed, then mapped onto the rect. Pure. `undefined` for a degenerate box.
 */
export function appearanceToRect(
  rect: readonly number[],
  bbox: readonly number[],
  matrix: readonly number[] = [1, 0, 0, 1, 0, 0],
): [number, number, number, number, number, number] | undefined {
  const [a, b, c, d, e, f] = matrix;
  const corners = [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[0], bbox[3]],
    [bbox[2], bbox[3]],
  ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
  const xs = corners.map((p) => p[0]);
  const ys = corners.map((p) => p[1]);
  const tx = Math.min(...xs);
  const ty = Math.min(...ys);
  const tw = Math.max(...xs) - tx;
  const th = Math.max(...ys) - ty;
  const rx = Math.min(rect[0], rect[2]);
  const ry = Math.min(rect[1], rect[3]);
  const rw = Math.abs(rect[2] - rect[0]);
  const rh = Math.abs(rect[3] - rect[1]);
  if (!(tw > 0 && th > 0 && rw > 0 && rh > 0)) return undefined;
  const sx = rw / tw;
  const sy = rh / th;
  return [sx, 0, 0, sy, rx - sx * tx, ry - sy * ty];
}

/**
 * Burn a document's form fields into its pages: every widget's current appearance
 * is drawn as plain page content and the widget and the form are removed. Returns
 * how many sheets changed.
 *
 * This is what a REARRANGED save does with a form (the reader is told first): the
 * rebuild copies pages into a fresh document, whose catalog has no `/AcroForm`, so
 * the widgets would arrive as orphans — drawn by some readers, fillable by none.
 * Flattening keeps every value that was filled in, as what it looks like.
 *
 * Not pdf-lib's `PDFForm.flatten`: that one throws on the first widget without an
 * appearance (an empty field in most forms) and removes widgets by their
 * appearance's reference rather than their own. A widget with nothing to show is
 * simply dropped here — an empty field draws nothing either way.
 */
export function flattenFormFields(doc: PDFDocument): number {
  const ctx = doc.context;
  let changedPages = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    const kept: unknown[] = [];
    const draws: ReturnType<typeof drawObject>[][] = [];
    let changed = false;
    for (let i = 0; i < annots.size(); i++) {
      const el = annots.get(i);
      const dict =
        el instanceof PDFRef ? ctx.lookupMaybe(el, PDFDict) : el instanceof PDFDict ? el : undefined;
      if (!dict || dict.get(PDFName.of("Subtype")) !== PDFName.of("Widget")) {
        kept.push(el);
        continue;
      }
      changed = true;
      const flags = dict.get(PDFName.of("F"));
      if (flags instanceof PDFNumber && (flags.asNumber() & UNSEEN_FLAGS) !== 0) continue;
      const appearance = widgetAppearance(doc, dict);
      const rect = numbersOf(dict.lookupMaybe(PDFName.of("Rect"), PDFArray), 4);
      if (!appearance || !rect) continue;
      const stream = ctx.lookup(appearance) as PDFStream;
      const bbox = numbersOf(stream.dict.lookupMaybe(PDFName.of("BBox"), PDFArray), 4);
      if (!bbox) continue;
      const matrix = numbersOf(stream.dict.lookupMaybe(PDFName.of("Matrix"), PDFArray), 6);
      const m = appearanceToRect(rect, bbox, matrix);
      if (!m) continue;
      const key = page.node.newXObject("FlatWidget", appearance);
      draws.push([pushGraphicsState(), concatTransformationMatrix(...m), drawObject(key), popGraphicsState()]);
    }
    if (!changed) continue;
    changedPages += 1;
    if (kept.length === 0) page.node.delete(PDFName.of("Annots"));
    else page.node.set(PDFName.of("Annots"), ctx.obj(kept as never));
    if (draws.length > 0) {
      // Drawn OUTSIDE the page's own content: a content stream may leave the
      // graphics state wherever it likes, so it is wrapped in q … Q first and the
      // widgets go after, in the page's untouched user space. A page with no
      // content of its own has nothing to wrap and just gets the drawing.
      page.node.normalize();
      const start = ctx.register(ctx.contentStream([pushGraphicsState()]));
      const end = ctx.register(ctx.contentStream([popGraphicsState(), ...draws.flat()]));
      if (!page.node.wrapContentStreams(start, end)) {
        ctx.delete(start);
        ctx.delete(end);
        page.node.addContentStream(ctx.register(ctx.contentStream(draws.flat())));
      }
    }
  }
  doc.catalog.delete(PDFName.of("AcroForm"));
  return changedPages;
}
