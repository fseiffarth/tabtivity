/**
 * The desktop markup mode's marks list (`docs/markup_usability_plan.md`
 * decision 6): every mark of the file as a list, not a timeline — the marks
 * not sent yet by page, then the sent ones grouped by the round that sent them
 * (newest first; "Sent earlier" for those older than the round log). A row
 * says what the mark is and the words it is on; a click shows its page and
 * selects it (a sent mark is never selected: it is only picked), and the
 * picked mark is highlighted on its page (`MarkupEdit.spot`);
 * × removes it as one undo step. The agent panel's frame (`.file-viewer-pdf-
 * markup-panel`), opened from the send header's **Marks** button, in the
 * agent panel's place.
 */
import { useEffect, useMemo } from "react";
import { useT, type TranslationKey } from "../../../lib/i18n";
import { UntestedTag } from "../../common/UntestedTag";
import { CloseIcon } from "../../common/icons/Icon";
import { wordsIn } from "../../../../mobile-web/src/markup/anchors";
import { listMarks, markBox, type Mark, type MarkRow } from "../../../../mobile-web/src/markup/layer";
import { INK } from "../../../../mobile-web/src/markup/rasterize";
import { PEN_STYLE_KEYS } from "./PdfMarkupDock";
import { AGENT_PANEL_PX } from "./PdfMarkupAgentPanel";
import type { PdfMarkup } from "./usePdfMarkup";

/** A row's detail line is cut here, characters. */
const DETAIL_CHARS = 90;

function cut(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > DETAIL_CHARS ? `${chars.slice(0, DETAIL_CHARS - 1).join("")}…` : flat;
}

/** The row's kind in words. */
function kindKey(row: MarkRow): TranslationKey {
  switch (row.kind) {
    case "ink": return PEN_STYLE_KEYS[row.style ?? "pen"];
    case "box": return "mobile.markup.tool.box";
    case "text": return "mobile.markup.tool.text";
    default: return row.symbol === "insert" ? "mobile.markup.stamp.insert"
      : row.symbol === "delete" ? "mobile.markup.stamp.delete"
      : row.symbol === "paragraph" ? "mobile.markup.stamp.paragraph"
      : "mobile.markup.stamp.swap";
  }
}

/** Rows in sections: not sent yet, then each round. */
type Section = { key: string; title: string; rows: MarkRow[] };

export function PdfMarkupList({ markup }: { markup: PdfMarkup }) {
  const t = useT();
  const layer = markup.edit.base;
  const rows = useMemo(() => listMarks(layer), [layer]);
  const selection = markup.edit.selection;
  const spot = markup.edit.spot;
  const { wantText } = markup.edit;
  // The words under the marks are read for the pages that have marks.
  const pages = useMemo(() => [...new Set(rows.map((row) => row.page))], [rows]);
  useEffect(() => {
    if (!markup.picture) for (const n of pages) wantText(n);
  }, [pages, wantText, markup.picture]);

  const sections: Section[] = [];
  for (const row of rows) {
    const key = row.sent ? (row.round ? `round:${row.round}` : "earlier") : "unsent";
    let section = sections[sections.length - 1];
    if (!section || section.key !== key) {
      section = {
        key,
        title: !row.sent ? t("pdfMarkup.listUnsent") : row.roundNumber ? t("pdfMarkup.listRound", { n: row.roundNumber }) : t("pdfMarkup.listEarlier"),
        rows: [],
      };
      sections.push(section);
    }
    section.rows.push(row);
  }

  const markOf = (row: MarkRow): Mark | undefined =>
    row.sent ? layer.sent?.pages[row.page]?.marks[row.index] : layer.pages[row.page]?.marks[row.index];
  /** What a row says beside its kind: a note's text, the reader's comment, or the words under the mark. */
  const detail = (row: MarkRow): string => {
    if (row.text) return cut(row.text);
    if (row.comment) return cut(row.comment);
    const mark = markOf(row);
    const runs = markup.edit.text(row.page);
    if (!mark || !runs?.length) return "";
    const said = wordsIn(runs, markBox(mark));
    return said ? t("pdfMarkup.listWords", { words: cut(said) }) : "";
  };

  return (
    <aside className="file-viewer-pdf-markup-panel file-viewer-pdf-markup-list" aria-label={t("pdfMarkup.list")} style={{ width: AGENT_PANEL_PX }}>
      <div className="file-viewer-pdf-markup-panel-head">
        <span className="file-viewer-pdf-markup-panel-title">
          {t("pdfMarkup.list")} <UntestedTag id="desktop.markup.list" />
        </span>
        <button
          type="button"
          className="file-viewer-zoom-btn"
          onClick={() => markup.setList(false)}
          title={t("pdfMarkup.listClose")}
          aria-label={t("pdfMarkup.listClose")}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="file-viewer-pdf-markup-panel-body">
        {rows.length === 0 && <p className="file-viewer-pdf-markup-panel-empty">{t("pdfMarkup.listEmpty")}</p>}
        {sections.map((section) => (
          <section key={section.key} className="file-viewer-pdf-markup-list-section" aria-label={section.title}>
            <h3 className="file-viewer-pdf-markup-list-title">{section.title}</h3>
            <ul className="file-viewer-pdf-markup-list-rows">
              {section.rows.map((row, i) => {
                const showPage = i === 0 || section.rows[i - 1].page !== row.page;
                const on = row.sent
                  ? spot?.sent === true && spot.page === row.page && spot.mark === markOf(row)
                  : selection?.n === row.page && selection.indices.includes(row.index);
                const said = detail(row);
                const kind = t(kindKey(row));
                return (
                  <li key={`${row.sent ? "s" : "u"}:${row.page}:${row.index}`} className="file-viewer-pdf-markup-list-item">
                    {showPage && <div className="file-viewer-pdf-markup-list-page">{t("pdfViewer.pageOf", { n: row.page })}</div>}
                    <div className={`file-viewer-pdf-markup-list-row${on ? " is-selected" : ""}${row.sent ? " is-sent" : ""}`}>
                      <button
                        type="button"
                        className="file-viewer-pdf-markup-list-jump"
                        aria-pressed={on}
                        title={t("pdfMarkup.listJump")}
                        onClick={() => (row.sent ? markup.showMark(row.page, row.index) : markup.selectMark(row.page, row.index))}
                      >
                        <span className="file-viewer-pdf-markup-fav-dot" style={{ width: 10, height: 10, background: INK[row.color] }} aria-hidden="true" />
                        <span className="file-viewer-pdf-markup-list-kind">{kind}</span>
                        {said && <span className="file-viewer-pdf-markup-list-detail">{said}</span>}
                      </button>
                      <button
                        type="button"
                        className="file-viewer-zoom-btn"
                        onClick={() => markup.removeMark(row.page, row.index, row.sent)}
                        disabled={!markup.canStep}
                        title={t("pdfMarkup.listRemove")}
                        aria-label={`${t("pdfMarkup.listRemove")}: ${kind}`}
                      >
                        <CloseIcon />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </aside>
  );
}
