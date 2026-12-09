import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { LEADING, type MarkColor, type TextMark } from "../markup/layer";
import { INK } from "../markup/rasterize";
import { colorsFor } from "../markup/pen";
import { liftIntoView } from "../markup/keyboardInset";
import { noteWidth } from "../markup/noteMetrics";

/** A note being typed: where it goes, and the existing note it replaces — the
 * mark object itself, never its place in the layer, which an undo, an erase or
 * a Submit would shift under an open editor. */
export type NoteDraft = { n: number; at: [number, number]; mark: TextMark | null; text: string; color: MarkColor; size: number };

/** The smallest font a focused field may have: below it iOS zooms the whole
 * page in on focus (the viewport sets no `maximum-scale`), and a page of a
 * phone's width draws a note at 9 px or so. A smaller note is typed in a
 * field of this size, scaled down to the note's own (`transform`, which the
 * zoom rule does not look at). */
export const MIN_FIELD_FONT = 16;
/** How near the bar under the field may come to the view's edges, CSS px. */
const BAR_MARGIN = 8;

/**
 * The typed note, edited where it is drawn (`docs/markup_usability_plan.md`,
 * decision 10): the field sits on the note's own place, in its size and
 * colour, and the drawn note is hidden while it is edited (the view's job).
 * A small bar under it holds the colour, the text size, Delete, Cancel and
 * Add; the whole is kept above the on-screen keyboard (`visualViewport`).
 * Escape cancels; a tap outside saves (the view's job); Ctrl/⌘+Enter saves.
 */
export function NoteEditor({ note, size, width, onChange, onColor, onSize, onSave, onCancel }: {
  note: NoteDraft;
  /** The page's size, page units. */
  size: [number, number];
  /** The page's width on screen, CSS pixels. */
  width: number;
  onChange: (text: string) => void;
  onColor: (color: MarkColor) => void;
  /** The text one step larger (`true`) or smaller. */
  onSize: (up: boolean) => void;
  onSave: (text: string | null) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const root = useRef<HTMLDivElement>(null);
  const text = note.text;
  const scale = width / size[0];
  const font = note.size * scale;
  const left = note.at[0] * scale;
  const rows = text.split("\n").length;
  // Wide enough for the drawn line and a caret's room, no wider than the page.
  const wide = noteWidth(text, note.size) * scale + font * 1.5;
  const fieldWidth = Math.max(font * 3, Math.min(wide, Math.max(font * 3, width - left)));
  const fieldHeight = rows * font * LEADING + 2;
  // The field's own font never goes under `MIN_FIELD_FONT`: laid out larger
  // and scaled back, it still shows the note at its drawn size.
  const real = Math.max(font, MIN_FIELD_FONT);
  const shrink = font / real;
  // The bar starts under the note, which may stand near the right edge: it is
  // pulled back until it ends inside the view (measured, since its width is
  // its buttons' — a longer language, a Delete that comes and goes).
  const bar = useRef<HTMLDivElement>(null);
  const [pull, setPull] = useState(0);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    if (!box.width) return;
    const view = element.closest<HTMLElement>(".markup-scroller")?.getBoundingClientRect();
    const edges = view && view.width ? [view.left, view.right] : [0, window.innerWidth];
    const natural = box.left + pull;
    const next = Math.round(Math.max(0, Math.min(natural + box.width - (edges[1] - BAR_MARGIN), natural - (edges[0] + BAR_MARGIN))));
    if (next !== pull) setPull(next);
  });
  // Above the on-screen keyboard: on opening, as the text grows, and as the
  // keyboard comes and goes.
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const scroller = element.closest<HTMLElement>(".markup-scroller");
    const lift = () => liftIntoView(element, scroller);
    lift();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", lift);
    viewport?.addEventListener("scroll", lift);
    return () => {
      viewport?.removeEventListener("resize", lift);
      viewport?.removeEventListener("scroll", lift);
    };
  }, [rows, note.size]);
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
    else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && text.trim()) { event.preventDefault(); onSave(text); }
  };
  return <div ref={root} className="markup-note-editor" style={{ left, top: note.at[1] * scale }}>
    <div className="markup-note-field" style={{ width: fieldWidth + 2, height: fieldHeight + 2 }}>
      <textarea autoFocus value={text} maxLength={2000} wrap="off" rows={rows} placeholder={t("mobile.markup.notePlaceholder")}
        onChange={(event) => onChange(event.target.value)} onKeyDown={onKey}
        style={{
          color: INK[note.color], fontSize: real, lineHeight: LEADING, width: fieldWidth / shrink, height: fieldHeight / shrink,
          ...(shrink < 1 ? { transform: `scale(${shrink})`, transformOrigin: "0 0" } : {}),
        }}
        aria-label={t("mobile.markup.notePlaceholder")} />
    </div>
    <div ref={bar} className="markup-note-bar" style={pull ? { transform: `translateX(${-pull}px)` } : undefined}>
      {/* The note's colour: the prompt names it unless black. */}
      <div className="markup-note-colors" role="group" aria-label={t("mobile.markup.noteColor")}>
        {colorsFor("text", "pen").map((name) => <button key={name} className={`markup-color${note.color === name ? " selected" : ""}`} aria-pressed={note.color === name}
          style={{ background: INK[name], ["--swatch" as string]: INK[name] }} onClick={() => onColor(name)}
          aria-label={t(`mobile.markup.color.${name}` as TranslationKey)} />)}
      </div>
      <div className="markup-note-sizes" role="group" aria-label={t("mobile.markup.size")}>
        <button onClick={() => onSize(false)} aria-label={t("mobile.markup.noteSmaller")} title={t("mobile.markup.noteSmaller")}><span aria-hidden="true">A−</span></button>
        <button onClick={() => onSize(true)} aria-label={t("mobile.markup.noteLarger")} title={t("mobile.markup.noteLarger")}><span aria-hidden="true">A+</span></button>
      </div>
      <div className="markup-note-actions">
        {note.mark !== null && <button onClick={() => onSave(null)}>{t("mobile.markup.noteDelete")}</button>}
        <button onClick={onCancel}>{t("mobile.markup.noteCancel")}</button>
        <button onClick={() => onSave(text)} disabled={!text.trim()}>{t("mobile.markup.noteDone")}</button>
      </div>
      {isUntested("mobile.markup.notes") && <span className="untested">{t("mobile.outbox.untested")}</span>}
    </div>
  </div>;
}
