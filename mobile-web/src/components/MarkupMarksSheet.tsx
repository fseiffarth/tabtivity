import { Fragment, useMemo, useRef, useState } from "react";
import { CloseIcon } from "../glyphs";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { useBackLayer } from "../backStack";
import { useModalFocus } from "../modalFocus";
import { listMarks, type Layer, type MarkRow } from "../markup/layer";
import { INK } from "../markup/rasterize";

/** Rows drawn before "Show more": a page of writing can hold thousands. */
const ROWS_AT_A_TIME = 200;

/** One row's title: what the mark is, in the reader's words. */
function titleOf(row: MarkRow, t: ReturnType<typeof useT>): string {
  if (row.kind === "text") return (row.text ?? "").split("\n")[0].slice(0, 60);
  if (row.kind === "box") return t("mobile.markup.proof.box");
  if (row.kind === "stamp") return t(`mobile.markup.stamp.${row.symbol}` as TranslationKey);
  return t(row.style ? (`mobile.markup.style.${row.style}` as TranslationKey) : "mobile.markup.tool.ink");
}

/**
 * The marks of the open layer as a list (`docs/markup_usability_plan.md`
 * decision 6): the unsent marks by page, the sent ones by the round that sent
 * them ("Sent earlier" past the log), under ⋯. A row jumps to its mark and
 * selects it; ✕ takes an unsent mark away, as one undo step. Words under a mark
 * (`wordsOf`) and the reader's comments show beneath its name.
 */
export function MarksSheet({ title, layer, wordsOf, onJump, onRemove, onClose }: {
  title: string;
  layer: Layer;
  /** The words a mark is on, where they are known. */
  wordsOf: (row: MarkRow) => string | undefined;
  onJump: (row: MarkRow) => void;
  onRemove: (row: MarkRow) => void;
  onClose: () => void;
}) {
  const t = useT();
  useBackLayer(onClose);
  const dialog = useRef<HTMLElement>(null);
  useModalFocus(dialog);
  const rows = useMemo(() => listMarks(layer), [layer]);
  const [shown, setShown] = useState(ROWS_AT_A_TIME);
  const groups: { key: string; title: string; rows: MarkRow[] }[] = [];
  for (const row of rows.slice(0, shown)) {
    const key = row.sent ? (row.roundNumber ? `round${row.roundNumber}` : "earlier") : `page${row.page}`;
    let group = groups[groups.length - 1];
    if (!group || group.key !== key) {
      group = { key, title: row.sent ? (row.roundNumber ? t("mobile.markup.marksRound", { n: row.roundNumber }) : t("mobile.markup.marksEarlier")) : t("mobile.markup.marksPage", { n: row.page }), rows: [] };
      groups.push(group);
    }
    group.rows.push(row);
  }
  return <div className="sheet-backdrop" role="presentation" onClick={onClose}>
    <section ref={dialog} className="option-sheet markup-marks-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
      <span className="sheet-grip" aria-hidden="true" />
      <header>
        <button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button>
        <h2>{title}{isUntested("mobile.markup.marksList") && <span className="untested">{t("mobile.outbox.untested")}</span>}</h2>
        <span className="sheet-close" aria-hidden="true" />
      </header>
      {rows.length === 0
        ? <p className="sheet-note">{t("mobile.markup.marksEmpty")}</p>
        : <ul className="option-list markup-marks">
          {groups.map((group) => <Fragment key={group.key}>
            <li className="option-list-group">{group.title}</li>
            {group.rows.map((row) => {
              const words = row.comment ?? wordsOf(row);
              return <li key={`${row.sent ? "s" : "u"}${row.page}:${row.index}`}>
                <div className="markup-mark-row">
                  <button className={`markup-mark-main${row.sent ? " is-sent" : ""}`} onClick={() => onJump(row)}>
                    <span className="markup-fav-dot" style={{ background: INK[row.color] }} aria-hidden="true" />
                    <span><strong>{titleOf(row, t)}</strong>
                      {words && <small>{words}</small>}</span>
                  </button>
                  {!row.sent && <button className="markup-mark-x" onClick={() => onRemove(row)}
                    aria-label={`${t("mobile.markup.marksRemove")}: ${titleOf(row, t)}`} title={t("mobile.markup.marksRemove")}><span aria-hidden="true">✕</span></button>}
                </div>
              </li>;
            })}
          </Fragment>)}
        </ul>}
      {rows.length > shown && <button className="markup-marks-more" onClick={() => setShown((was) => was + ROWS_AT_A_TIME)}>{t("mobile.markup.marksMore")}</button>}
    </section>
  </div>;
}
