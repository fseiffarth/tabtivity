/** The PDF toolbar's page-arranging buttons: the page rail, Insert PDF and Rotate. */
import { useCallback, useEffect, useRef, useState } from "react";
import { rotatePages, type PageList } from "../../../lib/viewers/pageModel";
import { useT } from "../../../lib/i18n";
import { ContextMenuPortal } from "../../common/ContextMenuPortal";
import { RotatePageIcon } from "../../common/icons/Icon";
import { UntestedTag } from "../../common/UntestedTag";
import { anchoredScrollTarget } from "./zoomAnchor";

/** How long after a turn the view is held: the sheets' new sizes are measured
 *  asynchronously, and can land in more than one step. */
const TURN_HOLD_MS = 2000;

/**
 * Turn the page in view, or all of them, as one undoable arrangement edit, keeping
 * the page in view where it is: turning all changes the height of every sheet
 * above it, which would otherwise scroll another page under the reader.
 */
export function usePageTurn({
  pagesRef,
  visiblePageRef,
  applyEdit,
  scrollRef,
  contentRef,
}: {
  pagesRef: React.MutableRefObject<PageList>;
  visiblePageRef: React.MutableRefObject<number>;
  applyEdit: (next: PageList) => void;
  scrollRef: React.RefObject<HTMLDivElement>;
  contentRef: React.RefObject<HTMLDivElement>;
}) {
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), []);

  const holdView = useCallback(() => {
    release.current?.();
    const el = scrollRef.current;
    const content = contentRef.current;
    const wrap = content?.children[visiblePageRef.current - 1] as HTMLElement | undefined;
    if (!el || !content || !wrap || typeof ResizeObserver === "undefined") return;
    const box = wrap.getBoundingClientRect();
    const view = el.getBoundingClientRect();
    if (box.height <= 0 || box.width <= 0) return;
    // The spot a third of the way down, which is what decides the page in view.
    const cursorX = el.clientWidth / 2;
    const cursorY = el.clientHeight / 3;
    const part = (v: number) => Math.min(1, Math.max(0, v));
    const anchor = {
      wrap,
      fx: part((view.left + el.clientLeft + cursorX - box.left) / box.width),
      fy: part((view.top + el.clientTop + cursorY - box.top) / box.height),
      cursorX,
      cursorY,
    };
    // `observe` reports once straight away, before anything has moved.
    let first = true;
    const ro = new ResizeObserver(() => {
      if (first) {
        first = false;
        return;
      }
      const target = anchoredScrollTarget(el, anchor);
      if (!target) return;
      el.scrollTop = target.top;
      el.scrollLeft = target.left;
    });
    const stop = () => {
      ro.disconnect();
      window.clearTimeout(timer);
      for (const type of ["wheel", "pointerdown", "keydown"]) el.removeEventListener(type, stop);
      release.current = null;
    };
    const timer = window.setTimeout(stop, TURN_HOLD_MS);
    // The reader moving the view themselves always wins.
    for (const type of ["wheel", "pointerdown", "keydown"]) el.addEventListener(type, stop, { passive: true });
    release.current = stop;
    ro.observe(content);
  }, [contentRef, scrollRef, visiblePageRef]);

  return useCallback(
    (which: "page" | "all", by: number) => {
      const pages = pagesRef.current;
      const ids = which === "all" ? pages.map((r) => r.id) : pages.slice(visiblePageRef.current - 1, visiblePageRef.current).map((r) => r.id);
      if (ids.length === 0) return;
      holdView();
      applyEdit(rotatePages(pages, ids, by));
    },
    [applyEdit, holdView, pagesRef, visiblePageRef],
  );
}

export function PdfPageTools({
  disabled,
  railOpen,
  onToggleRail,
  canInsert,
  onInsert,
  onTurn,
}: {
  /** No document yet, or marking up: the arrangement holds still. */
  disabled: boolean;
  railOpen: boolean;
  onToggleRail: () => void;
  /** There is a project tree to pick another PDF from. */
  canInsert: boolean;
  onInsert: () => void;
  onTurn: (which: "page" | "all", by: number) => void;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const row = (which: "page" | "all", by: number, label: string) => (
    <button
      onClick={() => {
        setMenu(null);
        onTurn(which, by);
      }}
    >
      {label}
    </button>
  );
  return (
    <>
      <button
        className={`file-viewer-zoom-btn${railOpen ? " active" : ""}`}
        onClick={onToggleRail}
        disabled={disabled}
        title={t("pdfViewer.arrangePagesTitle")}
        aria-label={t("pdfViewer.arrangePagesTitle")}
        aria-pressed={railOpen}
      >
        ▤
      </button>
      <button
        className="file-viewer-zoom-btn"
        onClick={onInsert}
        disabled={disabled || !canInsert}
        title={canInsert ? t("pdfViewer.insertPdfTitle") : t("pdfViewer.insertPdfNoProjectTitle")}
        aria-label={t("pdfViewer.insertPdfLabel")}
      >
        ⊕
      </button>
      <button
        className={`file-viewer-zoom-btn${menu ? " active" : ""}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left, y: r.bottom + 4 });
        }}
        disabled={disabled}
        title={t("pdfViewer.rotateTitle")}
        aria-label={t("pdfViewer.rotateTitle")}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
      >
        <RotatePageIcon />
      </button>
      <UntestedTag id="pdfViewer.rotate" />
      {menu && !disabled && (
        <ContextMenuPortal x={menu.x} y={menu.y} keepBelow onClose={() => setMenu(null)}>
          {row("page", 90, t("pdfViewer.rotatePageRight"))}
          {row("page", -90, t("pdfViewer.rotatePageLeft"))}
          <hr />
          {row("all", 90, t("pdfViewer.rotateAllRight"))}
          {row("all", -90, t("pdfViewer.rotateAllLeft"))}
        </ContextMenuPortal>
      )}
    </>
  );
}
