import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { CloseIcon } from "../glyphs";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { formatBytes } from "../../../src/lib/formatBytes";
import { useBackLayer } from "../backStack";
import { useModalFocus } from "../modalFocus";
import { readChoice, writeChoice } from "../prefs";
import { ConfirmSheet } from "../components/ConfirmSheet";
import { isUsableQuad } from "./detect";
import { ScanCorners } from "./ScanCorners";
import { blobBytes, UndecodablePhotoError } from "./scanImage";
import { buildScanPdf, scanBaseName, scanFileName } from "./scanPdf";
import { MAX_PAGES, cornersPreview, findPage, openPhoto, renderPage, straighten, turned, wholeQuad, type RenderedPage } from "./scanSteps";
import { SCAN_FILTERS, type Quad, type Raster, type ScanFilter } from "./types";

/** Photos for the scanner, numbered so each batch is taken once. */
export interface ScanIncoming { seq: number; files: readonly File[] }

export interface ScanViewProps {
  /** The photos the camera or the photo picker handed over last. */
  incoming: ScanIncoming | null;
  /** The largest PDF the place it goes to takes; a larger one is refused here. */
  maxBytes?: number;
  /** Open the camera / the photo picker; called inside the tap. */
  onCamera: () => void;
  onPhotos: () => void;
  /** The finished PDF. The view closes itself after. */
  onDone: (file: File) => void;
  onClose: () => void;
}

/** A page of the scan: where it came from (to edit it again) and what it became. */
interface Page extends RenderedPage {
  id: number;
  source: Blob;
  rotation: number;
  quad: Quad;
  filter: ScanFilter;
}

/** The page on the corner and clean-up steps. `pageId` is the page it
 * edits again; none for a new one. Points are in the turned photo's pixels. */
interface Draft {
  pageId?: number;
  source: Blob;
  rotation: number;
  width: number;
  height: number;
  quad: Quad;
  found: boolean;
  preview: string;
  filter: ScanFilter;
}

type Step = "corners" | "page" | "pages";
type Work = { kind: "opening" | "turning" | "straightening" | "cleaning" | "saving" } | { kind: "adding"; n: number; total: number };

const FILTER_KEYS: Record<ScanFilter, TranslationKey> = {
  auto: "mobile.scan.filter.auto",
  gray: "mobile.scan.filter.gray",
  bw: "mobile.scan.filter.bw",
  original: "mobile.scan.filter.original",
};
const WORK_KEYS: Record<Exclude<Work["kind"], "adding">, TranslationKey> = {
  opening: "mobile.scan.opening",
  turning: "mobile.scan.turning",
  straightening: "mobile.scan.straightening",
  cleaning: "mobile.scan.cleaning",
  saving: "mobile.scan.saving",
};

const isScanFilter = (value: unknown): value is ScanFilter => SCAN_FILTERS.includes(value as ScanFilter);
export const readScanFilter = (): ScanFilter => readChoice("scanFilter", isScanFilter, "auto");

/** Lets the browser paint the working state before a stretch of work that
 * holds the main thread (a rotation, a filter, the PDF). */
function yieldPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => setTimeout(resolve, 0));
    else setTimeout(resolve, 0);
  });
}

/**
 * The document scanner, full screen over whatever opened it: a photo's page
 * corners are found and set right (`ScanCorners`), the page is straightened
 * and cleaned up with a filter, and the pages gathered become one PDF that
 * goes to `onDone`. Three steps, which Back walks back through: corners →
 * clean-up → pages, and from the pages it asks before throwing them away.
 *
 * Each page is held as its photo and its finished JPEG, never as raw pixels:
 * editing a page again decodes its photo anew. Only the page being edited
 * keeps a working raster, in a ref, dropped when it is kept or left.
 */
export default function ScanView({ incoming, maxBytes, onCamera, onPhotos, onDone, onClose }: ScanViewProps) {
  const t = useT();
  const dialog = useRef<HTMLElement>(null);
  useModalFocus(dialog);

  const [step, setStep] = useState<Step>("corners");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pages, setPages] = useState<Page[]>([]);
  const [work, setWork] = useState<Work | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [filter, setFilter] = useState<ScanFilter>(readScanFilter);
  const [rendered, setRendered] = useState<(RenderedPage & { full: string }) | null>(null);
  const [base] = useState(() => scanBaseName(new Date(), t("mobile.scan.prefix")));
  const [name, setName] = useState(base);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // What async steps read: the state as it is now, not as it was when they began.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const renderedRef = useRef(rendered);
  renderedRef.current = rendered;
  const filterRef = useRef(filter);
  filterRef.current = filter;
  const working = useRef<Raster | null>(null);
  const straightened = useRef<Raster | null>(null);
  const job = useRef<AbortController | null>(null);
  const saveSeq = useRef(0);
  const pageSeq = useRef(0);
  const urls = useRef(new Set<string>());

  const track = (url: string) => { urls.current.add(url); return url; };
  const drop = (url: string | undefined) => {
    if (!url) return;
    urls.current.delete(url);
    URL.revokeObjectURL(url);
  };
  useEffect(() => () => {
    job.current?.abort();
    saveSeq.current += 1;
    for (const url of urls.current) URL.revokeObjectURL(url);
    urls.current.clear();
  }, []);

  /** Starts a piece of work, aborting the one before it. */
  const newJob = () => {
    job.current?.abort();
    const controller = new AbortController();
    job.current = controller;
    return controller.signal;
  };
  const stopJob = () => {
    job.current?.abort();
    job.current = null;
    setWork(null);
  };
  const dropRendered = () => {
    const current = renderedRef.current;
    if (current) {
      drop(current.full);
      drop(current.thumb);
    }
    renderedRef.current = null;
    setRendered(null);
    straightened.current = null;
  };
  const dropDraft = () => {
    dropRendered();
    drop(draftRef.current?.preview);
    draftRef.current = null;
    setDraft(null);
    working.current = null;
  };

  /** A photo onto the corner step: a new page, or `page` edited again. */
  const openDraft = async (source: Blob, page?: Page) => {
    const signal = newJob();
    dropDraft();
    setStep("corners");
    setNotice(null);
    setWork({ kind: "opening" });
    try {
      await yieldPaint();
      const rotation = page?.rotation ?? 0;
      const photo = await openPhoto(source, rotation);
      if (signal.aborted) return;
      const placed = page ? { quad: page.quad, found: true } : findPage(photo);
      const preview = track(await cornersPreview(photo));
      if (signal.aborted) {
        drop(preview);
        return;
      }
      working.current = photo;
      setDraft({ pageId: page?.id, source, rotation, width: photo.width, height: photo.height, quad: placed.quad, found: placed.found, preview, filter: page?.filter ?? filterRef.current });
      setWork(null);
    } catch (error) {
      if (signal.aborted) return;
      working.current = null;
      setWork(null);
      setStep("pages");
      setNotice({ text: t(error instanceof UndecodablePhotoError ? "mobile.scan.undecodable" : "mobile.scan.failed"), error: true });
    }
  };

  /** Several photos at once (the photo picker): each becomes a page with the
   * corners found and the current filter, to be edited from the list. A
   * photo no page was found in (a sheet that fills the frame, a screenshot)
   * is kept whole: nobody is shown its corners here, so nothing is cut off. */
  const addMany = async (files: readonly File[], skipped: number) => {
    const signal = newJob();
    setStep("pages");
    setNotice(null);
    let failed = 0;
    for (const [index, file] of files.entries()) {
      setWork({ kind: "adding", n: index + 1, total: files.length });
      try {
        await yieldPaint();
        const photo = await openPhoto(file, 0);
        if (signal.aborted) return;
        const found = findPage(photo);
        const quad = found.found ? found.quad : wholeQuad(photo.width, photo.height);
        const flat = await straighten(photo, quad, signal);
        if (signal.aborted) return;
        const page = await renderPage(flat, filterRef.current);
        if (signal.aborted) {
          URL.revokeObjectURL(page.thumb);
          return;
        }
        track(page.thumb);
        const added: Page = { ...page, id: ++pageSeq.current, source: file, rotation: 0, quad, filter: filterRef.current };
        setPages((current) => [...current, added]);
      } catch {
        if (signal.aborted) return;
        failed += 1;
      }
    }
    setWork(null);
    if (failed > 0) setNotice({ text: t("mobile.scan.someFailed", { count: failed }), error: true });
    else if (skipped > 0) setNotice({ text: t("mobile.scan.cap", { max: MAX_PAGES }) });
  };

  /** Photos from the camera or the picker: one goes to the corner step,
   * several are added as pages; past the cap the rest are left out. */
  const take = (files: readonly File[]) => {
    const room = MAX_PAGES - pagesRef.current.length;
    if (files.length === 0) return;
    if (room <= 0) {
      setNotice({ text: t("mobile.scan.cap", { max: MAX_PAGES }) });
      return;
    }
    const kept = files.slice(0, room);
    if (kept.length === 1) {
      void openDraft(kept[0]).then(() => {
        if (files.length > 1) setNotice({ text: t("mobile.scan.cap", { max: MAX_PAGES }) });
      });
    } else void addMany(kept, files.length - kept.length);
  };
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => {
    if (!incoming) return;
    takeRef.current(incoming.files);
    // A new batch, or StrictMode's second run, starts over from it.
    return () => job.current?.abort();
  }, [incoming]);

  const rotate = async () => {
    const current = draftRef.current;
    const photo = working.current;
    if (!current || !photo) return;
    const signal = newJob();
    setWork({ kind: "turning" });
    try {
      await yieldPaint();
      const next = turned(photo, current.quad);
      const preview = track(await cornersPreview(next.working));
      if (signal.aborted) {
        drop(preview);
        return;
      }
      working.current = next.working;
      drop(current.preview);
      setDraft({ ...current, rotation: (current.rotation + 1) % 4, width: next.working.width, height: next.working.height, quad: next.quad, preview });
      setWork(null);
    } catch {
      if (signal.aborted) return;
      setWork(null);
      setNotice({ text: t("mobile.scan.failed"), error: true });
    }
  };

  /** The straightened page cleaned up with `chosen`, shown on the clean-up step. */
  const paint = async (flat: Raster, chosen: ScanFilter, signal: AbortSignal) => {
    setWork({ kind: "cleaning" });
    await yieldPaint();
    if (signal.aborted) return;
    const page = await renderPage(flat, chosen);
    if (signal.aborted) {
      URL.revokeObjectURL(page.thumb);
      return;
    }
    const before = renderedRef.current;
    if (before) {
      drop(before.full);
      drop(before.thumb);
    }
    track(page.thumb);
    const next = { ...page, full: track(URL.createObjectURL(page.jpeg)) };
    renderedRef.current = next;
    setRendered(next);
    setWork(null);
  };

  const toPage = async () => {
    const current = draftRef.current;
    const photo = working.current;
    if (!current || !photo || !isUsableQuad(current.quad, current.width, current.height)) return;
    const signal = newJob();
    setNotice(null);
    setStep("page");
    setWork({ kind: "straightening" });
    try {
      await yieldPaint();
      const flat = await straighten(photo, current.quad, signal);
      if (signal.aborted) return;
      straightened.current = flat;
      await paint(flat, current.filter, signal);
    } catch {
      if (signal.aborted) return;
      setWork(null);
      setStep("corners");
      setNotice({ text: t("mobile.scan.failed"), error: true });
    }
  };

  const pickFilter = (chosen: ScanFilter) => {
    setFilter(chosen);
    filterRef.current = chosen;
    writeChoice("scanFilter", chosen);
    const current = draftRef.current;
    if (!current || current.filter === chosen) return;
    setDraft({ ...current, filter: chosen });
    const flat = straightened.current;
    if (!flat) return;
    const signal = newJob();
    void paint(flat, chosen, signal).catch(() => {
      if (signal.aborted) return;
      // The page shown is still the earlier clean-up's: so is the choice.
      setFilter(current.filter);
      filterRef.current = current.filter;
      writeChoice("scanFilter", current.filter);
      setDraft((now) => now && { ...now, filter: current.filter });
      setWork(null);
      setNotice({ text: t("mobile.scan.failed"), error: true });
    });
  };

  const keep = () => {
    const current = draftRef.current;
    const done = renderedRef.current;
    if (!current || !done) return;
    drop(done.full);
    const page: Page = { id: current.pageId ?? ++pageSeq.current, source: current.source, rotation: current.rotation, quad: current.quad, filter: current.filter, jpeg: done.jpeg, width: done.width, height: done.height, thumb: done.thumb };
    const replaced = current.pageId === undefined ? undefined : pagesRef.current.find((row) => row.id === current.pageId);
    if (replaced) drop(replaced.thumb);
    setPages((rows) => replaced ? rows.map((row) => row.id === page.id ? page : row) : [...rows, page]);
    renderedRef.current = null;
    setRendered(null);
    straightened.current = null;
    drop(current.preview);
    draftRef.current = null;
    setDraft(null);
    working.current = null;
    setStep("pages");
  };

  const removePage = (id: number) => {
    const page = pagesRef.current.find((row) => row.id === id);
    drop(page?.thumb);
    setPages((rows) => rows.filter((row) => row.id !== id));
    setSaveError(null);
  };
  const movePage = (id: number, by: -1 | 1) => setPages((rows) => {
    const from = rows.findIndex((row) => row.id === id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= rows.length) return rows;
    const next = [...rows];
    [next[from], next[to]] = [next[to], next[from]];
    return next;
  });

  const fileName = scanFileName(name, base);
  const save = async () => {
    const rows = pagesRef.current;
    if (rows.length === 0 || work) return;
    const token = ++saveSeq.current;
    setSaveError(null);
    setWork({ kind: "saving" });
    try {
      await yieldPaint();
      const parts = await Promise.all(rows.map(async (row) => ({ jpeg: await blobBytes(row.jpeg), width: row.width, height: row.height })));
      if (saveSeq.current !== token) return;
      const bytes = await buildScanPdf(parts, { title: fileName.replace(/\.pdf$/u, ""), now: new Date() });
      if (saveSeq.current !== token) return;
      setWork(null);
      if (maxBytes !== undefined && bytes.length > maxBytes) {
        setSaveError(t("mobile.scan.tooLarge", { size: formatBytes(bytes.length), limit: formatBytes(maxBytes) }));
        return;
      }
      onDone(new File([new Uint8Array(bytes)], fileName, { type: "application/pdf" }));
      onClose();
    } catch {
      if (saveSeq.current !== token) return;
      setWork(null);
      setSaveError(t("mobile.scan.saveFailed"));
    }
  };
  const cancelSave = () => {
    saveSeq.current += 1;
    setWork(null);
  };

  /** One step back: what Back, Escape and the head's ‹ do. */
  const back = () => {
    if (work?.kind === "saving") return cancelSave();
    if (work?.kind === "adding") return stopJob();
    if (step === "page") {
      stopJob();
      dropRendered();
      setStep("corners");
      return;
    }
    if (step === "corners") {
      const editing = draftRef.current?.pageId !== undefined;
      stopJob();
      dropDraft();
      setNotice(null);
      if (editing || pagesRef.current.length > 0) setStep("pages");
      else onClose();
      return;
    }
    if (pagesRef.current.length > 0) setConfirmDiscard(true);
    else onClose();
  };
  useBackLayer(back, !confirmDiscard);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || confirmDiscard || event.defaultPrevented) return;
    event.preventDefault();
    back();
  };

  const busy = work !== null;
  const usable = draft ? isUsableQuad(draft.quad, draft.width, draft.height) : false;
  const full = pages.length >= MAX_PAGES;
  const estimate = pages.reduce((sum, page) => sum + page.jpeg.size, 0);
  const pageCount = pages.length === 1 ? t("mobile.scan.pageCountOne") : t("mobile.scan.pageCount", { count: pages.length });
  const workText = !work ? "" : work.kind === "adding" ? t("mobile.scan.adding", { n: work.n, total: work.total }) : t(WORK_KEYS[work.kind]);
  const title = step === "corners" ? t("mobile.scan.cornersTitle") : step === "page" ? t("mobile.scan.pageTitle") : t("mobile.scan.title");

  const cornersNote = !draft ? null
    : !usable ? <p className="sheet-note error" role="alert">{t("mobile.scan.unusable")}</p>
    : <p className="sheet-note" role="status">{t(draft.found ? "mobile.scan.cornersHint" : "mobile.scan.notFound")}</p>;

  return <section ref={dialog} className="scan-layer" role="dialog" aria-modal="true" aria-label={t("mobile.scan.title")} onKeyDown={onKeyDown}>
    <header className="scan-head">
      <button className="scan-back" onClick={back} aria-label={step === "pages" ? t("mobile.scan.close") : t("mobile.scan.back")}>
        {step === "pages" ? <CloseIcon size="1em" /> : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>}
      </button>
      <h2>{title}{isUntested("mobile.scan") && <small>{t("mobile.newTab.untested")}</small>}</h2>
      <span className="scan-back" aria-hidden="true" />
    </header>
    <p className={busy ? "scan-status working" : "scan-status"} role="status" aria-live="polite">
      {busy && <span className="scan-spinner" aria-hidden="true" />}
      <span>{workText}</span>
      {(work?.kind === "adding" || work?.kind === "saving") && <button type="button" onClick={back}>{t("common.cancel")}</button>}
    </p>
    {notice && <p className={notice.error ? "sheet-note error scan-notice" : "sheet-note scan-notice"} role={notice.error ? "alert" : "status"}>{notice.text}</p>}

    {step === "corners" && <div className="scan-body">
      {draft
        ? <ScanCorners preview={draft.preview} width={draft.width} height={draft.height} quad={draft.quad} usable={usable} disabled={busy}
          onChange={(quad) => setDraft((current) => current && { ...current, quad })} />
        : <div className="scan-stage" />}
      {cornersNote}
      <div className="scan-tools">
        <button type="button" disabled={busy || !draft} onClick={() => void rotate()} aria-label={t("mobile.scan.rotateLabel")}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>
          <span>{t("mobile.scan.rotate")}</span>
        </button>
        <button type="button" disabled={busy || !draft} onClick={() => setDraft((current) => current && { ...current, quad: wholeQuad(current.width, current.height) })}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" /></svg>
          <span>{t("mobile.scan.wholePhoto")}</span>
        </button>
        <button type="button" className="primary" disabled={busy || !draft || !usable} onClick={() => void toPage()}>{t("mobile.scan.next")}</button>
      </div>
    </div>}

    {step === "page" && <div className="scan-body">
      <div className="scan-stage scan-result">{rendered && <img src={rendered.full} alt={t("mobile.scan.pagePreview")} />}</div>
      <div className="scan-filters" role="radiogroup" aria-label={t("mobile.scan.filter.label")}>
        {SCAN_FILTERS.map((option) => {
          const chosen = (draft?.filter ?? filter) === option;
          return <button key={option} type="button" role="radio" aria-checked={chosen} className={chosen ? "selected" : ""} disabled={busy && work?.kind !== "cleaning"} onClick={() => pickFilter(option)}>
            {t(FILTER_KEYS[option])}
          </button>;
        })}
      </div>
      <div className="scan-tools">
        <button type="button" disabled={busy} onClick={back}>{t("mobile.scan.adjust")}</button>
        <button type="button" className="primary" disabled={busy || !rendered} onClick={keep}>{t(draft?.pageId !== undefined ? "mobile.scan.keepChanges" : "mobile.scan.keep")}</button>
      </div>
    </div>}

    {step === "pages" && <div className="scan-body scan-pages-body">
      {pages.length === 0 && !busy && <p className="sheet-note">{t("mobile.scan.empty")}</p>}
      {pages.length > 0 && <ol className="scan-pages" aria-label={t("mobile.scan.pagesLabel")}>
        {pages.map((page, index) => <li key={page.id}>
          <button type="button" className="scan-thumb" disabled={busy} onClick={() => void openDraft(page.source, page)} aria-label={t("mobile.scan.editPage", { n: index + 1 })}>
            <img src={page.thumb} alt="" />
            <span className="scan-page-no" aria-hidden="true">{index + 1}</span>
          </button>
          <span className="scan-page-tools">
            <button type="button" disabled={busy || index === 0} onClick={() => movePage(page.id, -1)} aria-label={t("mobile.scan.moveEarlier", { n: index + 1 })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
            </button>
            <button type="button" disabled={busy || index === pages.length - 1} onClick={() => movePage(page.id, 1)} aria-label={t("mobile.scan.moveLater", { n: index + 1 })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
            </button>
            <button type="button" className="scan-delete" disabled={busy} onClick={() => removePage(page.id)} aria-label={t("mobile.scan.deletePage", { n: index + 1 })}>
              <CloseIcon size="1em" />
            </button>
          </span>
        </li>)}
      </ol>}
      <div className="scan-add">
        <button type="button" disabled={busy || full} onClick={onCamera}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" /><circle cx="12" cy="13" r="3.5" /></svg>
          <span>{t("mobile.scan.addPage")}</span>
        </button>
        <button type="button" disabled={busy || full} onClick={onPhotos}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8.5" cy="9.5" r="1.5" /><path d="m21 15-5-5-10 10" /></svg>
          <span>{t("mobile.scan.addPhotos")}</span>
        </button>
      </div>
      {full && <p className="sheet-note" role="status">{t("mobile.scan.cap", { max: MAX_PAGES })}</p>}
      {pages.length > 0 && <form className="scan-save" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>
          <span>{t("mobile.scan.name")}</span>
          <input value={name} maxLength={160} enterKeyHint="done" autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </label>
        <p className="sheet-note">{t("mobile.scan.summary", { pages: pageCount, size: formatBytes(estimate), name: fileName })}</p>
        {maxBytes !== undefined && estimate > maxBytes && !saveError && <p className="sheet-note error">{t("mobile.scan.overLimit", { limit: formatBytes(maxBytes) })}</p>}
        {saveError && <p className="sheet-note error" role="alert">{saveError}</p>}
        <button type="submit" className="primary" disabled={busy}>{t("mobile.scan.save")}</button>
      </form>}
    </div>}

    {confirmDiscard && <ConfirmSheet
      confirm={{ title: t("mobile.scan.discardTitle"), note: pages.length === 1 ? t("mobile.scan.discardNoteOne") : t("mobile.scan.discardNote", { count: pages.length }), label: t("mobile.scan.discard"), run: onClose }}
      busy={false}
      onClose={() => setConfirmDiscard(false)}
    />}
  </section>;
}
