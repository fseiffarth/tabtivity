/**
 * The markup dock's six slots as both views draw them — the desktop's
 * `PdfMarkupDock` and the phone's palette (`MarkupView`): each slot's icon
 * and name, the eraser's and the lasso's modes, the Proof slot's marks
 * (`docs/done/markup_notes_style_plan.md`), and the pen's kinds — its three
 * tips, the dashed line, the arrow. Pure drawing and keys, no state.
 */
import { useEffect, useState, type ReactNode } from "react";
import type { TranslationKey } from "../../../src/lib/i18n";
import type { DockTool, EraserMode, LassoMode, PenKind, PenTip, ProofPick } from "./pen";

export const DOCK_LABEL_KEYS: Record<DockTool, TranslationKey> = {
  ink: "mobile.markup.tool.ink",
  highlight: "mobile.markup.tool.highlight",
  eraser: "mobile.markup.tool.eraser",
  select: "mobile.markup.tool.lasso",
  text: "mobile.markup.tool.text",
  proof: "mobile.markup.tool.proof",
};

export const ERASER_MODE_KEYS: Record<EraserMode, TranslationKey> = {
  stroke: "mobile.markup.eraser.stroke",
  partial: "mobile.markup.eraser.partial",
  area: "mobile.markup.eraser.areaShort",
};

export const LASSO_KEYS: Record<LassoMode, TranslationKey> = { free: "mobile.markup.lasso.free", rect: "mobile.markup.lasso.rect" };

const PROOF_KEYS: Record<ProofPick, TranslationKey> = {
  box: "mobile.markup.proof.box",
  strike: "mobile.markup.textMark.strike",
  underline: "mobile.markup.textMark.underline",
  highlight: "mobile.markup.textMark.highlight",
  insert: "mobile.markup.stamp.insert",
  delete: "mobile.markup.stamp.delete",
  paragraph: "mobile.markup.stamp.paragraph",
  swap: "mobile.markup.stamp.swap",
};

/** A proofreading mark's name. */
export function proofKey(pick: ProofPick): TranslationKey {
  return PROOF_KEYS[pick];
}

/** A proofreading mark's glyph: the box, "ab" for the text marks (the caller
 * strikes, underlines or highlights it), or the stamp's symbol. */
export const PROOF_GLYPHS: Record<ProofPick, string> = {
  box: "▭",
  strike: "ab",
  underline: "ab",
  highlight: "ab",
  insert: "⁁",
  delete: "✕",
  paragraph: "¶",
  swap: "⇄",
};

const PATHS: Record<DockTool, ReactNode> = {
  ink: <><path d="M4 20l1-4L16 5l3 3L8 19z" /><path d="M14 7l3 3" /></>,
  highlight: <><path d="M9 14l7-7 3 3-7 7" /><path d="M9 14l-2 2 3 3 2-2" /><path d="M7 16l-3 3h4" /><path d="M13 21h7" strokeWidth="3" /></>,
  eraser: <><path d="M15 4l5 5-9 9H7l-3-3z" /><path d="M9 10l5 5" /><path d="M11 20h9" /></>,
  select: <><ellipse cx="12" cy="10" rx="8" ry="5.5" strokeDasharray="3 2.6" /><path d="M7 14.5c-1.5 2-.5 4.5 2 5" /></>,
  text: <><path d="M5 7V5h14v2" /><path d="M12 5v14" /><path d="M9 19h6" /></>,
  proof: <><path d="M5 19l5-9 5 9" /><path d="M3 6h9" /><path d="M16 4l5 5M21 4l-5 5" /></>,
};

/** A dock slot's icon, stroke-drawn so it takes the text colour. */
export function DockIcon({ tool, size = 18 }: { tool: DockTool; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[tool]}
    </svg>
  );
}

/** The plain pen's tips by name (`PenTip`). */
export const TIP_LABEL_KEYS: Record<PenTip, TranslationKey> = {
  ball: "mobile.markup.tip.ball",
  fountain: "mobile.markup.tip.fountain",
  brush: "mobile.markup.tip.brush",
};

/** The pen's kinds by name, as its one row of options shows them
 * (`PEN_KINDS`, labelled `mobile.markup.penKind`): the three tips, then the
 * dashed line and the arrow by their styles' names. */
export const PEN_KIND_KEYS: Record<PenKind, TranslationKey> = {
  ...TIP_LABEL_KEYS,
  dashed: "mobile.markup.style.dashed",
  arrow: "mobile.markup.style.arrow",
};

/** Each kind drawn as the line it makes: an even line for the ballpoint, a
 * swelling one for the fountain pen, a filled brush stroke thin to wide to
 * thin, a broken line, an arrow. */
const KIND_PATHS: Record<PenKind, ReactNode> = {
  ball: <path d="M4 15c3-5 5-5 8 0s5 5 8 0" />,
  fountain: <><path d="M4 15c3-5 5-5 8 0s5 5 8 0" strokeWidth="1.2" /><path d="M9.5 11.6c1 .5 1.8 1.4 2.5 2.4" strokeWidth="2.6" /></>,
  brush: <path d="M3.5 15.5C7 9 9.5 9 12 14s5.5 4.5 8.5-.5C18 20 14.5 19.5 12 16S7 11 3.5 15.5z" fill="currentColor" strokeWidth="1" />,
  dashed: <path d="M4 12h3M10.5 12h3M17 12h3" />,
  arrow: <><path d="M4 18L19 6" /><path d="M12.5 6.5H19v6.5" /></>,
};

/** A pen kind's icon, stroke-drawn like the dock's so it takes the text
 * colour. */
export function PenKindIcon({ kind, size = 18 }: { kind: PenKind; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {KIND_PATHS[kind]}
    </svg>
  );
}

/** The message button's icon — a speech bubble, stroke-drawn like the dock's. */
export function MessageIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 9.5h8M8 12.5h5" />
    </svg>
  );
}

/** Whether the window is narrower than `max` CSS pixels (a phone held upright):
 * below it Undo and Redo move from the palette into the head, beside Done, so
 * the dock keeps room for its tools at a thumb's size. Wide where the browser
 * cannot say. */
export function useNarrow(max: number): boolean {
  const query = `(max-width: ${max}px)`;
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [query]);
  return narrow;
}
