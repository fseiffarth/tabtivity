import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import "../../deck.css";
import { CloseIcon } from "../../glyphs";
import { useT } from "../../../../src/lib/i18n";
import { isUntested } from "../../../../src/lib/untested";
import {
  duplicateObjects, lowerObjects, newObjectId, raiseObjects, removeObjects, shapeObjectAt, textObjectAt, updateObjects,
  type Deck, type DeckObject,
} from "../../../../src/lib/viewers/deck/model";
import { viewerFileUrl, type OutboxFile } from "../../api";
import { pdfFrameUrl } from "../../buildInfo";
import { useBackLayer } from "../../backStack";
import { ConfirmSheet, type Confirm } from "../ConfirmSheet";
import { OptionSheet, type SheetOption } from "../OptionSheet";
import { DeckEditSheet } from "./DeckEditSheet";
import { DeckPhoneRail } from "./DeckPhoneRail";
import { DeckPhoneStage } from "./DeckPhoneStage";
import {
  addBlankAfter, deleteSlideAt, duplicateSlideAt, moveSlideBy, replaceObject, setNotes, toggleSkipAt, withObjects,
} from "./deckOps";
import { useDeckDocument, type SaveState } from "./useDeckDocument";
import { useDeckPages } from "./useDeckPages";

type Sheet = null | { kind: "text"; id: string } | { kind: "object" } | { kind: "slide" };

/** The device pixels a page of `cssWidth` is drawn at, in steps so a resize
 * does not ask the frame for a new picture on every pixel. */
const STEP_PX = 64;
const pixelsFor = (cssWidth: number): number => {
  const dpr = Math.min(2, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);
  return Math.max(STEP_PX, Math.ceil((cssWidth * dpr) / STEP_PX) * STEP_PX);
};

/**
 * A `.tabdeck.json` on the phone: the touch editor. Slides rail + stage (the
 * base page with the deck's objects drawn over it), text/shape add, move and
 * resize by finger, duplicate/delete, speaker notes, slide order, undo/redo —
 * saved automatically (`useDeckDocument`), read-only where the desktop does
 * not allow writing or the deck holds more than the phone can keep.
 *
 * Mounted as a lazy chunk by `OutboxViewer` (it pulls in the desktop deck
 * renderer and its font code). `onFallback` hands the file back to the plain
 * text view when it cannot be edited at all.
 */
export default function DeckPhoneView({ projectId, file, editable, onClose, onFallback, headExtra }: {
  projectId: string;
  file: OutboxFile;
  /** The folder takes writes ("Phone may add files to projects"). */
  editable: boolean;
  onClose: () => void;
  /** The deck cannot be shown as a deck: show the text view instead. */
  onFallback: () => void;
  /** Slot in the head, left of Undo: the clicker's button (`DeckClicker`). */
  headExtra?: ReactNode;
}) {
  const t = useT();
  const doc = useDeckDocument(projectId, file.ref ?? "", editable);
  const { deck, readOnly, edit, flush } = doc;
  const [index, setIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [pageWidth, setPageWidth] = useState(0);

  const cur = deck ? Math.max(0, Math.min(index, deck.slides.length - 1)) : 0;
  const slide = deck?.slides[cur];
  const base = doc.files?.base ?? null;
  const pages = useDeckPages({
    projectId, base, generation: doc.generation,
    page: slide && base ? slide.anchor.page : null,
    pixelWidth: pageWidth,
  });
  const onPageWidth = useCallback((width: number) => setPageWidth(pixelsFor(width)), []);

  const assetUrls = useMemo(() => {
    const urls: Record<string, string> = {};
    for (const [src, row] of Object.entries(doc.files?.assets ?? {})) {
      urls[src] = viewerFileUrl({ files: projectId }, { name: row.name, kind: row.kind, size: row.size, modified: row.modified, ref: row.token });
    }
    return urls;
  }, [doc.files, projectId]);

  useEffect(() => { if (!file.ref) onFallback(); }, [file.ref, onFallback]);
  // A file the phone cannot read as a deck at all is shown as the text it is.
  useEffect(() => { if (doc.load.status === "error" && doc.load.tooLarge) onFallback(); }, [doc.load, onFallback]);
  // Another slide, another selection.
  useEffect(() => { setSelectedId(null); }, [cur, doc.generation]);

  const close = useCallback(() => {
    void flush().then((saved) => {
      if (saved) { onClose(); return; }
      setConfirm({ title: t("mobile.deck.closeUnsavedTitle"), note: t("mobile.deck.closeUnsavedNote"), label: t("mobile.deck.closeUnsaved"), run: onClose });
    });
  }, [flush, onClose, t]);
  useBackLayer(close);

  const selected = slide?.objects.find((o) => o.id === selectedId);

  const mutate = (next: (d: Deck) => Deck, key?: string) => edit(next, key);
  const addObject = (make: (theme: Deck["theme"], id: string) => DeckObject) => {
    if (!deck) return;
    const id = newObjectId();
    mutate((d) => withObjects(d, cur, (list) => [...list, make(d.theme, id)]));
    setSelectedId(id);
  };
  const duplicateSelected = () => {
    if (!selected) return;
    let fresh: string[] = [];
    mutate((d) => withObjects(d, cur, (list) => { const copy = duplicateObjects(list, [selected.id]); fresh = copy.ids; return copy.list; }));
    if (fresh[0]) setSelectedId(fresh[0]);
  };
  const deleteSelected = () => {
    if (!selected) return;
    mutate((d) => withObjects(d, cur, (list) => removeObjects(list, [selected.id])));
    setSelectedId(null);
  };

  const askDeleteSlide = () => {
    if (!deck || !slide) return;
    const hasContent = slide.objects.length > 0 || slide.notes.trim() !== "" || slide.after != null;
    const run = () => {
      mutate((d) => deleteSlideAt(d, cur));
      setIndex(Math.max(0, Math.min(cur, (deck.slides.length - 2))));
    };
    if (!hasContent) { run(); return; }
    setConfirm({ title: t("mobile.deck.deleteSlideTitle", { n: cur + 1 }), note: t("mobile.deck.deleteSlideNote"), label: t("common.delete"), run });
  };

  const objectOptions = (): SheetOption[] => selected ? [
    { key: "duplicate", label: t("mobile.deck.duplicate"), current: false },
    { key: "forward", label: t("mobile.deck.forward"), current: false },
    { key: "back", label: t("mobile.deck.backward"), current: false },
    { key: "delete", label: t("common.delete"), current: false, danger: true, section: "danger" },
  ] : [];
  const pickObject = (key: string) => {
    setSheet(null);
    if (!selected) return;
    if (key === "duplicate") duplicateSelected();
    else if (key === "delete") deleteSelected();
    else if (key === "forward") mutate((d) => withObjects(d, cur, (list) => raiseObjects(list, [selected.id])));
    else if (key === "back") mutate((d) => withObjects(d, cur, (list) => lowerObjects(list, [selected.id])));
  };

  const slideOptions = (): SheetOption[] => !deck || !slide ? [] : [
    { key: "add", label: t("mobile.deck.addSlide"), current: false },
    { key: "duplicate", label: t("mobile.deck.duplicateSlide"), current: false },
    { key: "earlier", label: t("mobile.deck.moveEarlier"), current: false, disabled: cur === 0 },
    { key: "later", label: t("mobile.deck.moveLater"), current: false, disabled: cur >= deck.slides.length - 1 },
    { key: "skip", label: t(slide.skip ? "mobile.deck.unskip" : "mobile.deck.skip"), current: false },
    { key: "delete", label: t("mobile.deck.deleteSlide"), current: false, danger: true, section: "danger", disabled: deck.slides.length <= 1 },
  ];
  const pickSlide = (key: string) => {
    setSheet(null);
    if (!deck) return;
    if (key === "add") { mutate((d) => addBlankAfter(d, cur)); setIndex(cur + 1); }
    else if (key === "duplicate") { mutate((d) => duplicateSlideAt(d, cur)); setIndex(cur + 1); }
    else if (key === "earlier") { mutate((d) => moveSlideBy(d, cur, -1)); setIndex(cur - 1); }
    else if (key === "later") { mutate((d) => moveSlideBy(d, cur, 1)); setIndex(cur + 1); }
    else if (key === "skip") mutate((d) => toggleSkipAt(d, cur));
    else if (key === "delete") askDeleteSlide();
  };

  const status = (state: SaveState) => {
    if (readOnly || state === "clean") return null;
    return t(state === "dirty" ? "mobile.deck.unsaved" : state === "saving" ? "mobile.deck.saving" : state === "saved" ? "mobile.deck.saved" : "mobile.deck.notSaved");
  };
  const saveLine = status(doc.save);
  const failedText = doc.save === "failed" ? (
    doc.saveError === "file_too_large" ? t("mobile.deck.saveTooLarge")
    : doc.saveError === "uploads_off" ? t("mobile.deck.saveOff")
    : doc.saveError === "decks_off" ? t("mobile.deck.decksOff")
    : t("mobile.deck.saveFailed")) : null;

  const reason = readOnly === "uploads" ? t("mobile.deck.readOnlyUploads", { switch: t("mobile.projectUploads") })
    : readOnly === "lossy" ? t("mobile.deck.readOnlyLossy", { reason: doc.lossReason ?? "" })
    : readOnly === "empty" ? t("mobile.deck.readOnlyEmpty") : null;

  const plateNote = !base ? t("mobile.deck.plateNone")
    : pages.failure === "tooLarge" ? t("mobile.deck.plateTooLarge")
    : pages.failure ? t("mobile.deck.plateFailed")
    : slide && pages.sizes && slide.anchor.page > pages.sizes.length ? t("mobile.deck.plateOutOfRange", { n: slide.anchor.page })
    : slide && pages.failed.has(slide.anchor.page) ? t("mobile.deck.plateFailed") : null;
  const plate = slide && base ? pages.pictures[slide.anchor.page] : undefined;

  const head = <div className="outbox-viewer-head deck-phone-head">
    <button className="sheet-close" onClick={close} aria-label={t("mobile.outbox.close")}><CloseIcon size="1em" /></button>
    <div className="outbox-viewer-title">
      <h2>{file.name}</h2>
      <small>
        {saveLine && <span className={`deck-phone-save ${doc.save}`} role="status">{saveLine}</span>}
        {isUntested("mobile.deck.editor") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </small>
    </div>
    {headExtra}
    {deck && !readOnly && <>
      <button className="outbox-action markup-step" onClick={doc.undo} disabled={!doc.canUndo || doc.save === "held"} aria-label={t("mobile.markup.undo")}><span aria-hidden="true">↶</span></button>
      <button className="outbox-action markup-step" onClick={doc.redo} disabled={!doc.canRedo || doc.save === "held"} aria-label={t("mobile.markup.redo")}><span aria-hidden="true">↷</span></button>
    </>}
    {doc.save === "failed" && <button className="outbox-action" onClick={() => void flush()}>{t("mobile.app.retry")}</button>}
  </div>;

  const body = (() => {
    if (doc.load.status === "loading") return <p className="deck-phone-status" role="status">{t("mobile.deck.loading")}</p>;
    if (doc.load.status === "error") {
      return <div className="deck-phone-status" role="alert">
        <p>{doc.load.parse ? t("mobile.deck.parseFailed", { reason: doc.load.message ?? "" }) : t("mobile.deck.loadFailed")}</p>
        {!doc.load.parse && <button className="outbox-action" onClick={doc.reload}>{t("mobile.app.retry")}</button>}
        <button className="outbox-action" onClick={onFallback}>{t("mobile.deck.showText")}</button>
      </div>;
    }
    if (!deck || !slide) return null;
    return <>
      {reason && <p className="deck-phone-banner" role="status">{reason}</p>}
      {failedText && <p className="deck-phone-banner error" role="alert">{failedText}</p>}
      {doc.save === "held" && <div className="deck-phone-banner error" role="alert">
        <strong>{t("mobile.deck.heldTitle")}</strong> {t("mobile.deck.heldBody")}
        <button className="outbox-action" onClick={doc.reload}>{t("common.reload")}</button>
      </div>}
      <div className="deck-phone-main">
        <DeckPhoneStage deck={deck} slide={slide} plate={plate} plateNote={plateNote} assetUrls={assetUrls} selectedId={selectedId}
          readOnly={!!readOnly || doc.save === "held"} onSelect={setSelectedId}
          onCommit={(next) => mutate((d) => replaceObject(d, cur, next))}
          onEditText={(id) => setSheet({ kind: "text", id })} onPageWidth={onPageWidth} />
        {notesOpen && <textarea className="deck-phone-notes" value={slide.notes} readOnly={!!readOnly} rows={3}
          aria-label={t("mobile.deck.notes")} placeholder={t("mobile.deck.notesPlaceholder")}
          onChange={(event) => mutate((d) => setNotes(d, cur, event.target.value), `notes:${slide.id}`)} />}
      </div>
      <div className="deck-phone-railrow">
        <div className="deck-phone-railhead">
          <span>{t("mobile.deck.position", { n: cur + 1, total: deck.slides.length })}</span>
          {!readOnly && <button className="outbox-action" onClick={() => setSheet({ kind: "slide" })} aria-label={t("mobile.deck.slideMenu")}>⋯</button>}
        </div>
        <DeckPhoneRail deck={deck} index={cur} ready={!!pages.sizes} thumb={pages.thumb} onPick={setIndex} />
      </div>
      <div className="deck-phone-bar" role="toolbar" aria-label={t("mobile.deck.tools")}>
        {!readOnly && <>
          <button onClick={() => addObject(textObjectAt)}>{t("mobile.deck.addText")}</button>
          <button onClick={() => addObject(shapeObjectAt)}>{t("mobile.deck.addShape")}</button>
          {selected?.kind === "text" && !selected.locked && <button onClick={() => setSheet({ kind: "text", id: selected.id })}>{t("mobile.deck.editText")}</button>}
          {selected && <button onClick={() => setSheet({ kind: "object" })} aria-label={t("mobile.deck.objectMenu")}>⋯</button>}
        </>}
        <button aria-pressed={notesOpen} onClick={() => setNotesOpen((open) => !open)}>{t("mobile.deck.notes")}</button>
      </div>
    </>;
  })();

  const editing = sheet?.kind === "text" ? slide?.objects.find((o) => o.id === sheet.id) : undefined;
  return <div className="outbox-viewer deck-phone" role="dialog" aria-modal="true" aria-label={file.name}>
    {head}
    <div className="deck-phone-body">{body}</div>
    {/* The sealed pdf.js frame: off-screen, one per open deck (as the reader's). */}
    {pages.hasBase && !pages.failure && <iframe key={doc.generation} ref={pages.frame} className="markup-frame" title="pdf" sandbox="allow-scripts" src={pdfFrameUrl()} />}
    {editing?.kind === "text" && <DeckEditSheet title={t("mobile.deck.editText")} value={editing.text} onClose={() => setSheet(null)}
      onChange={(text) => mutate((d) => withObjects(d, cur, (list) => updateObjects(list, [editing.id], (o) => o.kind === "text" ? { ...o, text } : o)), `text:${editing.id}`)} />}
    {sheet?.kind === "object" && <OptionSheet title={t("mobile.deck.objectMenu")} options={objectOptions()} waiting="" busy={false} onPick={pickObject} onClose={() => setSheet(null)} />}
    {sheet?.kind === "slide" && <OptionSheet title={t("mobile.deck.slideTitle", { n: cur + 1 })} options={slideOptions()} waiting="" busy={false} onPick={pickSlide} onClose={() => setSheet(null)} />}
    {confirm && <ConfirmSheet confirm={confirm} busy={false} onClose={() => setConfirm(null)} />}
  </div>;
}
