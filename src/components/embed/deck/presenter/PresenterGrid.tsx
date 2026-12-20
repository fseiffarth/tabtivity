/**
 * The overview grid: every slide as a real thumbnail (past ~15 slides a grid of
 * numbers is useless as a jump target, TODO V #126). Arrows move its own cursor
 * (`picked`), separate from the slide the room is on (`active`); Enter or a
 * click commits (TODO V #102).
 */

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useT } from "../../../../lib/i18n";
import type { Deck } from "../../../../lib/viewers/deck/model";
import { renderPage } from "../deckBase";
import { useNearView } from "../useNearView";
import { SkipForwardIcon } from "../../../common/icons/Icon";

/** One tile's page, rendered the way the editor rail's `DeckRailThumb` does:
 *  lazily, once the tile nears the grid's visible part. */
function GridThumb({ doc, page }: { doc: PDFDocumentProxy | null; page: number }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const host = ref.current?.parentElement;
    if (!host) return;
    const measure = () => setBox({ w: host.clientWidth, h: host.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    return () => ro.disconnect();
  }, []);
  const near = useNearView(ref, ".deck-presenter-grid");
  useEffect(() => {
    const canvas = ref.current;
    if (!near || !canvas || !doc || box.w <= 0 || box.h <= 0) return;
    return renderPage(doc, page, canvas, box.w, box.h, { release: true });
  }, [near, doc, page, box.w, box.h]);
  return <canvas className="deck-presenter-grid-thumb" ref={ref} />;
}

export interface PresenterGridProps {
  deck: Deck;
  doc: PDFDocumentProxy | null;
  /** The slide the talk is on. */
  current: number;
  /** The grid's cursor. */
  pick: number;
  onPick: (slide: number) => void;
  onJump: (slide: number) => void;
}

export function PresenterGrid({ deck, doc, current, pick, onPick, onJump }: PresenterGridProps) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Keep the keyboard cursor in view as arrows walk it past the visible rows.
  useEffect(() => {
    rootRef.current?.querySelector(".picked")?.scrollIntoView?.({ block: "nearest" });
  }, [pick]);
  return (
    <div className="deck-presenter-grid" ref={rootRef} role="listbox" aria-label={t("deckPresenter.allSlidesAria")}>
      {deck.slides.map((s, i) => (
        <button
          key={s.id}
          role="option"
          aria-selected={i === pick}
          className={
            "deck-presenter-grid-cell" +
            (i === current ? " active" : "") +
            (i === pick ? " picked" : "") +
            (s.skip ? " skipped" : "")
          }
          onClick={() => onJump(i)}
          onMouseEnter={() => onPick(i)}
        >
          <GridThumb doc={doc} page={s.anchor.page} />
          <span className="deck-presenter-grid-num">{i + 1}</span>
          {s.skip && (
            <span
              className="deck-presenter-grid-skip"
              role="img"
              title={t("deckPresenter.skippedTitle")}
              aria-label={t("deckPresenter.skippedTitle")}
            >
              <SkipForwardIcon />
            </span>
          )}
          {s.notes.trim() && <span className="deck-presenter-grid-note" title={s.notes} />}
        </button>
      ))}
    </div>
  );
}
