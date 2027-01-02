/**
 * **Mark up** over a rendered text document (Markdown, HTML): the host both
 * viewers share (`useMarkupHost` with kind `text`, `docs/context/
 * markup_objects.md`).
 *
 * How a viewer uses it:
 *
 *     const sheet = useSheetMarkup({ path, size, dirty, docVersion, sheets, reload });
 *     // the disk door: an on-disk change goes through `sheet.diskChanged(reload)`
 *     <SheetMarkupToggle sheet={sheet} disabled={!loaded} pill={the viewer's UntestedTag} />   // in the toolbar
 *     {sheet.marking
 *       ? <SheetMarkup sheet={sheet}>{the document, SHEET_WIDTH wide, unscaled}</SheetMarkup>
 *       : the viewer's own body}
 *
 * `SheetMarkup` is the whole of the viewer's area under its toolbar while
 * marking: the send header, the scroll box, the dock, the marks list, the
 * agent panel, the undo confirm and the markup keys. It scales `children`
 * (CSS transform, never a reflow) and lays one `PdfMarkupLayer` per sheet over
 * them, so nothing in the document takes a pointer. The children render at
 * `SHEET_WIDTH` and as tall as they are; the viewer measures that element
 * (`useMeasuredSheets`, or `measureSheets` itself) and passes the answer as
 * `sheets`, `null` until there is one.
 *
 * Every sheet counts as full height here, the last one too: marks are stored
 * with their page's size, and a document that grew would else put new marks
 * off the page they are stored on. The rest of the last sheet is blank paper.
 *
 * The page is white paper (`data-theme="light"`) in every theme: the ink's
 * colours are made for paper, and the picture the agent gets is white.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { isEditableTarget } from "../../../hooks/useKeyboard";
import { usePaneVisible } from "../../../lib/files/fileAccess";
import { useT } from "../../../lib/i18n";
import { pagePins, type QuestionPin } from "../../../lib/viewers/markupQuestions";
import { usePinchZoom } from "../../../lib/viewers/usePinchZoom";
import { wheelZoomFactor } from "../../../lib/viewers/wheelZoom";
import { useNonPassiveWheel } from "../fileViewer/fontZoom";
import { markBox } from "../../../../mobile-web/src/markup/layer";
import { measureSheets } from "./measureSheets";
import { SHEET_HEIGHT, SHEET_WIDTH, type MarkupSheet, type MarkupSheets } from "./markupSheets";
import { PdfMarkupAgentPanel } from "./PdfMarkupAgentPanel";
import { PdfMarkupAskFloat } from "./PdfMarkupAskFloat";
import { markupEscape, markupKeyDown, MarkupToggle, PdfMarkupBar, PdfMarkupUndoConfirm } from "./PdfMarkupBar";
import { PdfMarkupDock } from "./PdfMarkupDock";
import { PdfMarkupLayer } from "./PdfMarkupLayer";
import { PdfMarkupList } from "./PdfMarkupList";
import { PdfQuestionPins, pinKey } from "./PdfMarkupQuestions";
import { PdfTickBadges } from "./PdfMarkupTicks";
import { useMarkupHost } from "./useMarkupHost";

const ZOOM_STEP = 1.2;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
/** The scroll box's own padding, both sides (`.file-viewer-pdf-scroll`). */
const SCROLL_PAD = 24;
/** A measuring waits for the layout to come to rest. */
const SETTLE_MS = 80;

const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

const SHEET_SIZE: [number, number] = [SHEET_WIDTH, SHEET_HEIGHT];
const BLANK: MarkupSheet = { size: SHEET_SIZE, runs: [], boxes: [] };

/** The measured sheets, each at its full height, and never none. */
function fullSheets(measured: MarkupSheets): MarkupSheets {
  const sheets = measured.sheets.length ? measured.sheets : [BLANK];
  return { sheets: sheets.map((sheet) => ({ ...sheet, size: SHEET_SIZE })) };
}

/**
 * The sheets of `root`, the laid-out document element at `SHEET_WIDTH`, kept
 * current: measured again when it changes size or content, when a picture or
 * frame in it loads, and when its fonts arrive. `null` without a root, and
 * while the pane is hidden before its first measuring.
 */
export function useMeasuredSheets(root: HTMLElement | null): MarkupSheets | null {
  const visible = usePaneVisible();
  const [measured, setMeasured] = useState<{ root: HTMLElement; sheets: MarkupSheets } | null>(null);
  useEffect(() => {
    if (!root || !visible) return;
    let timer: number | null = null;
    const measure = () => {
      timer = null;
      if (root.isConnected) setMeasured({ root, sheets: measureSheets(root) });
    };
    const soon = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(measure, SETTLE_MS);
    };
    soon();
    const size = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(soon);
    size?.observe(root);
    const content = new MutationObserver(soon);
    content.observe(root, { childList: true, subtree: true, characterData: true });
    // `load` does not bubble, but it is captured.
    root.addEventListener("load", soon, true);
    root.addEventListener("error", soon, true);
    const fonts = root.ownerDocument.fonts;
    fonts?.addEventListener?.("loadingdone", soon);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      size?.disconnect();
      content.disconnect();
      root.removeEventListener("load", soon, true);
      root.removeEventListener("error", soon, true);
      fonts?.removeEventListener?.("loadingdone", soon);
    };
  }, [root, visible]);
  return measured && measured.root === root ? measured.sheets : null;
}

/** The mode of one text document: `useMarkupHost`'s switch and doors, and the
 *  zoom the toolbar and the page share. */
export function useSheetMarkup({
  path,
  size,
  dirty,
  docVersion,
  sheets,
  reload,
  onStale,
}: {
  /** The file's absolute path. */
  path: string;
  /** The loaded file's bytes; `null` until loaded (`useEditableFile().disk.bytes`). */
  size: number | null;
  /** Unsaved edits: Mark up is held back. */
  dirty: boolean;
  /** Bumped by every read and write of the file (`useEditableFile().disk.loads`). */
  docVersion: number;
  /** The measured layout; `null` while not marking or not measured. */
  sheets: MarkupSheets | null;
  /** Read the file again, same path. */
  reload: () => void;
  onStale?: () => void;
}) {
  const full = useMemo(() => (sheets ? fullSheets(sheets) : null), [sheets]);
  const host = useMarkupHost({
    kind: "text",
    path,
    size,
    dirty,
    docVersion,
    sheets: full,
    pageCount: full?.sheets.length ?? 0,
    reload,
    onStale,
  });
  /** `null`: as wide as the pane allows, never past 1:1. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  /** Where the reader was in the viewer's own view, 0–1 of its height: the
   *  page opens there. */
  const startAt = useRef(0);
  const scale = zoom ?? fit;
  return { ...host, sheets: full, scale, setZoom, setFit, startAt };
}

export type SheetMarkupMode = ReturnType<typeof useSheetMarkup>;

/** The toolbar's **Mark up** button and, while marking, the page's zoom.
 *  Absent where there is nothing to send to (`markupGate`). */
export function SheetMarkupToggle({
  sheet,
  disabled,
  pill,
  position,
}: {
  sheet: SheetMarkupMode;
  disabled: boolean;
  /** The viewer's own `UntestedTag`, shown with the button. */
  pill?: ReactNode;
  /** Where the reader is in the document now, 0–1: marking opens there. */
  position?: () => number;
}) {
  const t = useT();
  const { gate, marking, markup, scale, setZoom } = sheet;
  if (!gate.show) return null;
  return (
    <>
      {marking && (
        <div className="file-viewer-zoom" role="group" aria-label={t("imageZoom.controlsLabel")}>
          <button type="button" className="file-viewer-zoom-btn" onClick={() => setZoom(clampZoom(scale / ZOOM_STEP))} disabled={scale <= MIN_ZOOM} title={t("imageZoom.zoomOutTitle")} aria-label={t("imageZoom.zoomOutTitle")}>
            −
          </button>
          <span className="file-viewer-zoom-level" title={t("imageZoom.currentZoomTitle")}>{Math.round(scale * 100)}%</span>
          <button type="button" className="file-viewer-zoom-btn" onClick={() => setZoom(clampZoom(scale * ZOOM_STEP))} disabled={scale >= MAX_ZOOM} title={t("imageZoom.zoomInTitle")} aria-label={t("imageZoom.zoomInTitle")}>
            +
          </button>
          <button type="button" className="file-viewer-zoom-btn file-viewer-zoom-text" onClick={() => setZoom(null)} title={t("imageZoom.fitTitle")}>
            {t("imageZoom.fit")}
          </button>
        </div>
      )}
      <MarkupToggle
        marking={marking}
        markup={markup}
        blocked={gate.blocked}
        disabled={disabled}
        onToggle={() => {
          if (marking) sheet.leave();
          else {
            sheet.startAt.current = position?.() ?? 0;
            sheet.enter();
          }
        }}
        endedNote={sheet.endedNote}
      />
      {pill}
    </>
  );
}

const NO_PINS: ReadonlyMap<number, QuestionPin[]> = new Map();

export function SheetMarkup({ sheet, children }: { sheet: SheetMarkupMode; children: ReactNode }) {
  const t = useT();
  const { markup, leave, reloadUnderMarks, tickBadges, scale, setZoom, setFit, startAt } = sheet;
  const pages = sheet.sheets?.sheets ?? null;
  const count = pages?.length ?? 0;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ page: 1, first: 1, last: 2 });

  /** Which sheets are on screen, and the one in its middle. */
  const look = useCallback(() => {
    const box = scrollRef.current;
    const page = pageRef.current;
    if (!box || !page || !count) return;
    const sheetPx = SHEET_HEIGHT * scale;
    const top = box.getBoundingClientRect().top - page.getBoundingClientRect().top;
    const at = (y: number) => Math.min(count, Math.max(1, Math.floor(y / sheetPx) + 1));
    const next = { page: at(top + box.clientHeight / 2), first: at(top - sheetPx), last: at(top + box.clientHeight + sheetPx) };
    setView((was) => (was.page === next.page && was.first === next.first && was.last === next.last ? was : next));
  }, [count, scale]);
  useLayoutEffect(look, [look]);

  // The pane's width gives the fitted zoom.
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const measure = () => {
      if (box.clientWidth > 0) setFit(clampZoom(Math.min(1, (box.clientWidth - SCROLL_PAD) / SHEET_WIDTH)));
      look();
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [setFit, look]);

  // ── Zoom: the point under the pointer (or the middle) stays put ──────────
  const anchor = useRef<{ x: number; y: number } | null>(null);
  const shownScale = useRef(scale);
  useLayoutEffect(() => {
    const before = shownScale.current;
    shownScale.current = scale;
    const box = scrollRef.current;
    if (!box || before === scale) return;
    const at = anchor.current ?? { x: box.clientWidth / 2, y: box.clientHeight / 2 };
    anchor.current = null;
    box.scrollTop = (box.scrollTop + at.y) * (scale / before) - at.y;
    box.scrollLeft = (box.scrollLeft + at.x) * (scale / before) - at.x;
  }, [scale]);
  const zoomAt = (factor: number, at: { clientX: number; clientY: number }) => {
    const box = scrollRef.current;
    if (!box || factor === 1) return;
    const rect = box.getBoundingClientRect();
    anchor.current = { x: at.clientX - rect.left, y: at.clientY - rect.top };
    setZoom(clampZoom(scale * factor));
  };
  const wheelRef = useNonPassiveWheel((event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomAt(wheelZoomFactor(event, ZOOM_STEP), event);
  });
  const pinchRef = usePinchZoom(zoomAt);
  const setScroll = useCallback(
    (el: HTMLDivElement | null) => {
      scrollRef.current = el;
      wheelRef(el);
      pinchRef(el);
    },
    [wheelRef, pinchRef],
  );

  // The strip's keys reach the viewer from here.
  useEffect(() => {
    scrollRef.current?.focus({ preventScroll: true });
  }, []);
  // A Submit disables the button that was pressed, which takes the focus, and
  // Escape with it, out of the viewer: it goes to the page instead.
  const { sending } = markup;
  useEffect(() => {
    const box = scrollRef.current;
    const held = document.activeElement;
    if (!sending || !box) return;
    if (!held || held === document.body || (held.matches(":disabled") && box.closest(".file-viewer-sheet-markup")?.contains(held))) box.focus({ preventScroll: true });
  }, [sending]);
  // The page opens where the reader was, once it has its height.
  const opened = useRef(false);
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box || !count || opened.current) return;
    opened.current = true;
    if (startAt.current > 0) box.scrollTop = startAt.current * Math.max(0, box.scrollHeight - box.clientHeight);
  }, [count, startAt]);

  // An undo, redo, mark step or list jump: its sheet scrolls into view when
  // it is off screen.
  const reveal = markup.reveal;
  useEffect(() => {
    const box = scrollRef.current;
    const page = pageRef.current;
    if (!reveal || !box || !page) return;
    const frame = box.getBoundingClientRect();
    const top = page.getBoundingClientRect().top + (reveal.page - 1) * SHEET_HEIGHT * shownScale.current;
    const marks = [...(markup.edit.base.pages[reveal.page]?.marks ?? [])];
    // A sheet is taller than most panes: the picked mark itself is brought in.
    const spot = markup.edit.spot?.page === reveal.page ? markup.edit.spot.mark : undefined;
    const chosen = spot ?? (markup.edit.selection?.n === reveal.page ? marks[markup.edit.selection.indices[0]] : undefined);
    const offset = chosen ? markBox(chosen)[1] * shownScale.current : 0;
    const height = chosen ? markBox(chosen)[3] * shownScale.current : SHEET_HEIGHT * shownScale.current;
    if (top + offset + height <= frame.top || top + offset >= frame.bottom) {
      box.scrollTop += top + offset - frame.top - (chosen ? box.clientHeight / 3 : 0);
    }
    // Only a new request moves the view, not a re-render with the same one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  // ── The agent's questions, pinned at the words they quote ────────────────
  const asks = markup.questions.asks;
  const pins = useMemo<ReadonlyMap<number, QuestionPin[]>>(() => {
    if (!pages || !asks.length) return NO_PINS;
    const out = new Map<number, QuestionPin[]>();
    for (const ask of asks) {
      for (const { page } of ask.questions) {
        if (page && pages[page - 1] && !out.has(page)) out.set(page, pagePins(asks, page, [...pages[page - 1].runs]));
      }
    }
    return out;
  }, [asks, pages]);
  const pinned = useMemo(() => new Set([...pins.values()].flat().map((pin) => pinKey(pin.askId, pin.index))), [pins]);
  const focus = markup.questions.focus;
  /** The sheet of the question the card asked to see: mounted, so its pin can
   *  scroll itself into view. */
  const focusPage = focus?.on === "page" ? [...pins].find(([, list]) => list.some((pin) => pin.askId === focus.askId && pin.index === focus.index))?.[0] : undefined;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(event.target)) return;
    if (markupKeyDown(markup, event, view.page)) event.preventDefault();
    else if (event.key === "Escape") {
      event.preventDefault();
      markupEscape(markup, leave);
    }
  };

  /** Sheets near the view, and any a note, a comment or a question stands on. */
  const mounted = (n: number) =>
    (n >= view.first && n <= view.last) || markup.edit.note?.n === n || markup.edit.comment?.n === n || focusPage === n;

  return (
    <div className="file-viewer-sheet-markup" onKeyDown={onKeyDown} {...sheet.holdProps}>
      <PdfMarkupBar markup={markup} onDone={leave} />
      <PdfMarkupUndoConfirm markup={markup} onReload={reloadUnderMarks} />
      <div className="file-viewer-sheet-body">
        <div ref={setScroll} className="file-viewer-pdf-scroll" tabIndex={-1} onScroll={look}>
          {!pages && <div className="file-viewer-loading" role="status">{t("common.loading")}</div>}
          <div ref={pageRef} className="file-viewer-sheet-stack" style={{ width: SHEET_WIDTH * scale, height: count * SHEET_HEIGHT * scale }}>
            <div className="file-viewer-sheet-page" data-theme="light">
              <div className="file-viewer-sheet-doc" style={{ width: SHEET_WIDTH, transform: `scale(${scale})` }}>
                {children}
              </div>
            </div>
            {/* Over the page, not in it: the layers' own bars keep the app's theme. */}
            {pages?.map((one, i) => {
              const n = i + 1;
              const badges = tickBadges.get(n);
              return (
                <div key={n} className="file-viewer-sheet-layer" style={{ top: i * SHEET_HEIGHT * scale, width: one.size[0] * scale, height: one.size[1] * scale }}>
                  {mounted(n) && (
                    <>
                      <PdfMarkupLayer n={n} size={one.size} scale={scale} edit={markup.edit} next={{ above: n > 1 ? n - 1 : undefined, below: n < count ? n + 1 : undefined }} />
                      {markup.asksShown && pins.has(n) && (
                        <PdfQuestionPins pins={pins.get(n)!} scale={scale} focus={focus} onPick={(pin) => markup.questions.show(pin.askId, pin.index, "card")} />
                      )}
                      {markup.panel && badges && badges.length > 0 && (
                        <PdfTickBadges badges={badges} size={one.size} scale={scale} disabled={markup.sending} onApprove={(marks) => markup.ticks.approve(n, marks)} />
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        {markup.panel && <PdfMarkupAgentPanel markup={markup} pinned={pinned} onReload={reloadUnderMarks} />}
        <PdfMarkupAskFloat markup={markup} pinned={pinned} />
        {markup.list && <PdfMarkupList markup={markup} />}
        {pages && <PdfMarkupDock markup={markup} page={view.page} area={scrollRef} />}
      </div>
    </div>
  );
}
