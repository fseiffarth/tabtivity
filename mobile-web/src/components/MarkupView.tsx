import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { CloseIcon } from "../glyphs";
import { useT, type TranslationKey } from "../../../src/lib/i18n";
import { isUntested } from "../../../src/lib/untested";
import { ApiError, finishMarkup, holdPrompt, listProjectFiles, markupSourceParam, markupsTransport, markupUndoConflict, previewMarkupUndo, runMarkupUndo, saveRemarks, sentName, setMarkupRoundState, settleMarkupUndo, submitMarkup, uploadProjectFile, uploadToInbox, viewerFileUrl, type MarkupAnswer, type MarkupBody, type MarkupSource, type MarkupUndoChanges, type OutboxFile, type PhoneMarkupFile, type TabRow, type ViewerScope } from "../api";
import { pdfFrameUrl } from "../buildInfo";
import { MAX_RENDER_WIDTH } from "../markup/frameProtocol";
import { useSealedPdfFrame, type Failure, type Picture, type Size } from "../markup/useSealedPdfFrame";
import { useFrameRenderQueue } from "../markup/useFrameRenderQueue";
import { REDACT_TIMEOUT, redactPages, redactWords, redactedName } from "../markup/redact";
import { anchorsFor, textMarks, wordsIn, type Anchor } from "../markup/anchors";
import type { TextRun } from "../markup/findText";
import { readFlag, writeFlag } from "../prefs";
import {
  addMark, approveMarks, approveShown, boxBetween, canAdd, canReplace, cleanNote, clearAll, clearPage, clearSent, commit, eraseAlong, eraseAt, eraseRect, finishStroke, forgetRoundInHistory, stylusErases, hasSent, isEmpty, markAnchors, markBox, markedPages, markKey, noteSize, pagePoint,
  markSentSnapshot, mintRound, moveNote, noteAt, redo, replaceMark, round, startHistory, tickBadgeSpot, tickedMarks, tickGroups, undo,
  addMarks, canAddAll, copyMarks, describeStep, EMPTY_LAYER, marksAt, marksIn, marksInLoop, remarkAround, resizeMarks, MAX_COMMENT, moveMarks, removeMarks, restyleMarks, setComment, snapStroke, stampSize, straightenStroke,
  type History, type InkMark, type Layer, type Mark, type MarkRow, type MarkColor, type PageLayer, type StampMark, type TextMark,
} from "../markup/layer";
import { CommittedMarks, composedPng, drawMark, INK, LAYER_WIDTH, layerPng, pagePng, paintAppended, paintLayer } from "../markup/rasterize";
import { planPaint, sameMarks, shownOn } from "../markup/layerPaint";
import { StrokeBuilder, type InkSample } from "../markup/stroke";
import { WetInk } from "../markup/wetInk";
import { TapGesture, type TapAction } from "../markup/tapGesture";
import { pinchScroll, pinchTransform, pinchZoom, type PinchLayout, type PinchStart, type Point } from "../markup/pinch";
import {
  colorOf, colorsFor, ERASER_MODES, eraserPx, inkStyle, PEN_STYLES, readPenPrefs, strokeWidth, withColor, writePenPrefs,
  applyPreset, PALM_MODES, palmRejects, PRESSURE_CURVES, resetPresets, savePreset, SNAP_HOLD_MS, SNAP_SLOP_PX,
  armDock, armProof, dockToolOf, DOCK_TOOLS, isArmed, LASSO_MODES, PROOF_PICKS, proofOf, removePreset, SIZE_MAX, SIZE_MIN, clampSize,
  afterErase, armPenKind, PEN_KINDS, penKindOf,
  type DockTool, type PenKind, type PenPreset, type PenPrefs, type PenTool,
} from "../markup/pen";
import { openMarkupTab, useOpenedTabAgent } from "../markup/newTab";
import { REDACT_KEY, REMARKS_KEY, adoptLegacyLayer, clearLayer, clearPending, clearUndo, fingerprintChanged, layerKey, loadLayer, loadPending, loadUndo, moveLayer, pendingKey, saveLayer, savePending, saveUndo, stale, stampOf, type Fingerprint, type SaveResult, type SaveStamp } from "../markup/store";
import { createMarkupSync, type MarkupSync } from "../markup/sync";
import { sameModelView } from "../../../shared/model3d/view";
import { shotAsk, type ModelMarkup, type ModelShooter, type ModelShot } from "../markup/modelSnapshot";
import { encodeChange, internSteps, type DecodedMarkup } from "../markup/wire";
import { landing, newestRound, type MarkupKind, rememberCarry, roundCarry, viewRounds } from "../markup/object";
import { nextMarkup, tabStateOf } from "../markup/markupRows";
import { caughtUp, nextChip, questionStops, type NextChip } from "../markup/nextChip";
import { markupOpenOf, type MarkupOpen } from "../markup/openTarget";
import { forgetPage, rememberPage, rememberedPage } from "../markup/lastPage";
import { MARKUPS_POLL, useProjectMarkups } from "../markup/projectMarkups";
import { startVisiblePoll } from "../visiblePoll";
import { canApply, canUndo, followRound, holdsUndo, nextCheck, NO_UNDO_KEYS, pastHoldsUndo, ROUND_KEYS, stackRound, startRound, stepRound, undoLogIds, undoneRound, undoFailureNote, undoSummary, type AgentSignal, type PastRound, type Round, type RoundPhase, type RoundUndo } from "../markup/submitState";
import { DEFAULT_MARKUP_APPLY, DEFAULT_MARKUP_ASK, markupForSubagent, markupMessageRoom, markupUndoNote, readMarkupApply, readMarkupAsk, readMarkupDirect, readMarkupInstruction, withMarkupMessage } from "../markupInstruction";
import { readMarkupOpen } from "../markupOpen";
import { formatBytes } from "../../../src/lib/formatBytes";
import { AGENT_STATUS_GLYPH } from "./AgentStatusPill";
import type { MarkupBack, MarkupNewTab, MarkupSend } from "./OutboxViewer";
import { storageDashKey } from "../../../src/lib/brand";
import { MarkupsSheet } from "./MarkupsSheet";
import { ConfirmSheet, type Confirm } from "./ConfirmSheet";
import { useMarkupObjectAsks } from "../markup/questions";
import { MarkupQuestionsCard, type QuestionFocus } from "./MarkupQuestionsCard";
import { arrivalGuard } from "../../../src/lib/viewers/markupQuestionPicks";
import { EraserIcon } from "../markup/EraserIcon";
import { DOCK_LABEL_KEYS, DockIcon, ERASER_MODE_KEYS, MessageIcon, PEN_KIND_KEYS, PenKindIcon, PROOF_GLYPHS, proofKey, useNarrow } from "../markup/dock";
import { redoWords, undoWords } from "../markup/stepWords";
import { OptionSheet } from "./OptionSheet";
import { NoteEditor, type NoteDraft } from "./MarkupNoteEditor";
import { MessageSheet } from "./MarkupMessageSheet";
import { MarksSheet } from "./MarkupMarksSheet";
import { RoundsList, roundNumbers } from "./MarkupRoundsList";
import { noteOutline, stepNoteSize } from "../markup/noteMetrics";
import { bitmapDataUrl, canPrint, MAX_PRINT_PAGES, PRINT_WIDTH, printContent } from "../print";
import { useBackLayer } from "../backStack";
import { openingOutsideStrands } from "../platform";
import { shareAs, shareData } from "../outboxShare";

type Tool = PenTool;

/** The pen styles' glyphs, as the desktop strip shows them. */
const PEN_STYLE_GLYPHS: Record<(typeof PEN_STYLES)[number], string> = { pen: "✎", marker: "▬", dashed: "┄", arrow: "↗" };
/** A pen favourite's kind (`PEN_KINDS`): the dashed line or the arrow, else
 * its tip — none for another tool's, nor for a plain pen saved before tips. */
function presetKind(preset: PenPreset): PenKind | null {
  if (preset.tool !== "ink") return null;
  if (preset.style === "dashed" || preset.style === "arrow") return preset.style;
  return preset.tip ?? null;
}
/** **Annotate**'s tools: what becomes a remark in the PDF — a highlight over
 * words or a box, a note — and the select tool (a highlight's remark) and the
 * eraser. */
const REMARK_TOOLBAR: readonly PenTool[] = ["textmark", "box", "text", "select", "eraser"];
/** **Black out**'s tools: an area is words or a box, never a drawing. */
const REDACT_TOOLBAR: readonly PenTool[] = ["textmark", "box", "eraser"];
/** Whose layer is in hand: the agent's marks, or one of the reader's own. */
type LayerMode = "agent" | "remarks" | "redact";
const LAYER_SUFFIX: Record<LayerMode, string> = { agent: "", remarks: REMARKS_KEY, redact: REDACT_KEY };
/** What a refused remarks save says. */
const REMARKS_FAILURES: Record<string, TranslationKey> = {
  file_changed: "mobile.remarks.failed.changed",
  remarks_off: "mobile.remarks.failed.off",
  unsupported_source: "mobile.remarks.failed.unsupported",
  page_missing: "mobile.remarks.failed.changed",
  file_not_found: "mobile.remarks.failed.gone",
};
/** How near a tap of the select tool must come to a mark, CSS pixels. */
const SELECT_PX = 12;
/** How long a favourite is held before it is taken out. */
const FAVOURITE_HOLD_MS = 600;

/** Room between pages, CSS pixels. */
const GAP = 12;
/** The widest a page fits to before a pinch: an iPad held sideways would
 * otherwise show a third of a page at a time, rendered past the frame's
 * pixel cap. Narrower pages sit centred. */
const FIT_WIDTH = 960;
/** How far the view zooms in. */
const MAX_ZOOM = 4;
/** Page pictures kept alive at once — Safari's canvas memory is the limit. */
const MAX_ALIVE = 6;
/** Remembered once a pen has drawn here: from then on only the pen draws,
 * unless the reader turns "pen only" off again. */
const PEN_KEY = storageDashKey("markup-pen");
/** How far a finger or pen travels on a note before it is a drag, not a tap. */
const DRAG_SLOP = 8;
/** The eraser's reach, CSS pixels. */
const ERASE_PX = 12;
/** How far two fingers move (CSS px) — apart, together or along — before
 * they pinch or scroll: below it a two-finger tap stays a tap. */
const PINCH_SLOP = 10;
/** A pinch resting this long (ms) commits its zoom while the fingers stay
 * down: the pages laid out anew and, a moment later, drawn sharper. */
const PINCH_REST_MS = 300;
/** How long the undo / redo toast of a double tap stays (ms). */
const TOAST_MS = 1200;
/** The same when it says where — a tap on it goes there. */
const TOAST_JUMP_MS = 3000;
/** Below this width (CSS px) Undo and Redo sit in the head beside Done. */
const NARROW_PX = 440;
/** How far, CSS pixels, a mark must lie past where the view is for Previous /
 * Next mark to go to it — so a repeated tap moves on rather than landing on
 * the mark it just showed. */
const JUMP_SLACK = 4;
/** How near (CSS px) a second tap must land to the first to be the same spot,
 * and how soon (ms) to be a double tap — a slower one steps to the mark beneath. */
const PICK_SAME_PX = 10;
const DOUBLE_TAP_MS = 350;
/** The selection's ✕ and resize handle: a touch target, CSS pixels. */
const SELECTION_HIT = 44;
/** A ✓ badge's size, CSS pixels. */
const TICK_BADGE = 26;
/** How soon after one approve a second tap is taken: a double tap must not
 * take whichever badge lies under the finger next. */
const TICK_REPEAT_MS = 350;

/** The desktop's glyph the pill wears, where a phase has one. */
const ROUND_GLYPH: Partial<Record<RoundPhase, "working" | "question" | "done">> = { working: "working", question: "question", finished: "done" };

const FAILURE_KEYS: Record<Failure, TranslationKey> = {
  unreadable: "mobile.markup.failed.unreadable",
  encrypted: "mobile.markup.failed.encrypted",
  render: "mobile.markup.failed.unreadable",
  unsupported: "mobile.markup.failed.unreadable",
  tooLarge: "mobile.markup.failed.tooLarge",
  fetch: "mobile.markup.failed.fetch",
  timeout: "mobile.markup.failed.timeout",
  picture: "mobile.markup.failed.picture",
  model: "mobile.markup.failed.model",
};

/** Why a step of Submit failed, in the reader's words. */
const REASON_KEYS: Record<string, TranslationKey> = {
  file_too_large: "mobile.markup.reason.tooLarge",
  inbox_full: "mobile.markup.reason.inboxFull",
  offline: "mobile.markup.reason.offline",
  timeout: "mobile.markup.reason.timeout",
  files_off: "mobile.markup.reason.filesOff",
  file_not_found: "mobile.markup.reason.gone",
  tab_not_found: "mobile.markup.reason.gone",
  project_unavailable: "mobile.markup.reason.project",
  no_agent: "mobile.markup.reason.noAgent",
  desktop_unavailable: "mobile.markup.reason.desktop",
};


/** `none`: no pen has drawn here, so a finger draws. `pen`: only the pen
 * draws and fingers scroll. `fingers`: a pen has drawn, but fingers draw too. */
type PenMode = "none" | "pen" | "fingers";

function readPenMode(): PenMode {
  try {
    const stored = localStorage.getItem(PEN_KEY);
    return stored === "1" ? "pen" : stored === "fingers" ? "fingers" : "none";
  } catch { return "none"; }
}
function rememberPenMode(mode: Exclude<PenMode, "none">): void {
  try { localStorage.setItem(PEN_KEY, mode === "pen" ? "1" : "fingers"); } catch { /* a convenience only */ }
}

/** The file name without its extension — what the inbox copies are called after. */
function stemOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** A file's fingerprint — what its layer was drawn against. */
function fingerprintOf(file: OutboxFile): Fingerprint {
  return { size: file.size, modified: file.modified };
}

/** Whether `next` is another file than `shown`, or the same one changed. */
function otherFile(shown: OutboxFile, next: OutboxFile): boolean {
  return next.name !== shown.name || next.size !== shown.size || next.modified !== shown.modified;
}

/** One page's place in the scroller: its top and height, CSS pixels. */
function layout(sizes: Size[], width: number): { top: number; height: number }[] {
  let top = 0;
  return sizes.map(([w, h]) => {
    const height = width * h / w;
    const place = { top, height };
    top += height + GAP;
    return place;
  });
}

/** The picture of one PDF page, painted from the frame's bitmap. */
function PagePicture({ picture }: { picture: Picture | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    // A dropped picture gives its backing store back at once — Safari counts
    // canvas memory against the whole page.
    element.width = picture?.bitmap.width ?? 0;
    element.height = picture?.bitmap.height ?? 0;
    if (picture) element.getContext("2d")?.drawImage(picture.bitmap, 0, 0);
  }, [picture]);
  useEffect(() => () => {
    const element = canvas.current;
    if (element) { element.width = 0; element.height = 0; }
  }, []);
  return <canvas ref={canvas} className="markup-page-picture" aria-hidden="true" />;
}

/** The marks of one page, drawn over its picture. */
function LayerCanvas({ size, page, sent, base, baseSent, preview, pixelWidth, register, registerWet, n, handlers }: {
  size: Size;
  page: PageLayer | undefined;
  /** The page's marks from earlier rounds, drawn dimmed under `page`. */
  sent: PageLayer | undefined;
  /** `page` and `sent` as they stand committed: a gesture's scratch layer
   * differs from them, and the one page it draws on repaints from a copy of
   * the marks it has not changed (`CommittedMarks`). */
  base: PageLayer | undefined;
  baseSent: PageLayer | undefined;
  /** Marks being made — a box dragged out, a styled or snapped stroke, the
   * text marks of a drag, a stamp — drawn on top until let go. */
  preview: readonly Mark[] | null;
  pixelWidth: number;
  register: (n: number, canvas: HTMLCanvasElement | null) => void;
  /** The page's wet canvas (`wetInk.ts`), as it mounts and unmounts. */
  registerWet: (n: number, canvas: HTMLCanvasElement | null) => void;
  n: number;
  handlers: {
    onPointerDown: (n: number, event: ReactPointerEvent<HTMLCanvasElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
    onPointerUp: (event: ReactPointerEvent<HTMLCanvasElement>) => void;
  };
}) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const wetRef = useCallback((element: HTMLCanvasElement | null) => registerWet(n, element), [registerWet, n]);
  const committed = useRef(new CommittedMarks());
  const repainting = !!preview || page !== base || sent !== baseSent;
  // A committed gesture leaves the page as it was drawn last: only the copy goes.
  useEffect(() => {
    if (!repainting) committed.current.drop();
  }, [repainting]);
  useEffect(() => () => {
    committed.current.drop();
    const element = canvas.current;
    if (element) { element.width = 0; element.height = 0; }
  }, []);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const height = Math.max(1, Math.round(pixelWidth * size[1] / size[0]));
    const scale = pixelWidth / size[0];
    const known = shownOn.get(element);
    const plan = planPaint(known, page, sent, pixelWidth, height, !!preview || repainting);
    // A page with nothing on it holds no pixels (Safari counts canvas memory).
    if (plan === "empty") {
      if (element.width) element.width = 0;
      if (element.height) element.height = 0;
      shownOn.delete(element);
      return;
    }
    // Already as the page is (a stroke that lifted drew itself).
    if (plan === "keep") return;
    // Only what came after the painted marks.
    if (plan === "append" && known && page) {
      const own = element.getContext("2d");
      if (own && paintAppended(own, page, known.marks, scale)) {
        shownOn.set(element, { ...known, marks: page.marks });
        return;
      }
    }
    // Setting a size reallocates the backing store even when unchanged: only
    // on a resize, not on every preview move (it is cleared below).
    if (element.width !== pixelWidth) element.width = pixelWidth;
    if (element.height !== height) element.height = height;
    const ctx = element.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, element.width, element.height);
    if (repainting) {
      committed.current.paint(ctx, element, page, base, sent, scale);
    } else {
      committed.current.drop();
      paintLayer(ctx, page, sent, scale);
    }
    if (preview) {
      ctx.save();
      ctx.scale(scale, scale);
      for (const mark of preview) drawMark(ctx, mark);
      ctx.restore();
    }
    // What the canvas shows now, for the next change to start from — not a
    // gesture's scratch or preview, which the next paint replaces whole.
    if (preview || repainting) shownOn.delete(element);
    else shownOn.set(element, { marks: page?.marks ?? [], sent, w: pixelWidth, h: height });
    // `base` and `baseSent` only say which mode this paint is in: a gesture
    // starting or ending comes with a change in `page`, `sent` or `preview`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, sent, preview, pixelWidth, size]);
  return <>
    <canvas
      ref={(element) => { canvas.current = element; register(n, element); }}
      className="markup-page-layer"
      onPointerDown={(event) => handlers.onPointerDown(n, event)}
      onPointerMove={handlers.onPointerMove}
      onPointerUp={handlers.onPointerUp}
      onPointerCancel={handlers.onPointerUp}
    />
    {/* The stroke in flight, right over the layer — no blending, no opacity
        (`wetInk.ts`) — and 0 × 0 until a stroke on this page sizes it. */}
    <canvas ref={wetRef} className="markup-page-wet" width={0} height={0} aria-hidden="true" />
  </>;
}

/** What a pointer is doing on a page between down and up. */
type Gesture =
  /** A stroke: `mark` holds its colour, width and style, `builder` its points
   * (`stroke.ts`), shown in flight on the wet canvas. `at`: the pointer's
   * last place (CSS px); `hold`: where it came to rest — held there
   * `SNAP_HOLD_MS`, the stroke snaps to `snapped`. */
  | { kind: "ink"; n: number; pointerId: number; mark: InkMark; builder: StrokeBuilder; at: [number, number]; hold: [number, number]; snapped: InkMark | null }
  /** The text-mark tool's drag across words. */
  | { kind: "textmark"; n: number; pointerId: number; start: [number, number]; end: [number, number] }
  /** A stamp follows the pointer and lands where it lifts. */
  | { kind: "stamp"; n: number; pointerId: number; mark: StampMark }
  /** The select tool: a drag from a selected mark moves the selection
   * (`move`); from elsewhere it draws the selecting rectangle. */
  | { kind: "select"; n: number; pointerId: number; start: [number, number]; end: [number, number]; clientX: number; clientY: number; move: number[] | null; moved: boolean; loop: [number, number][] | null;
    /** The press began on the one note already selected: a tap edits it. */ again: boolean }
  | { kind: "box"; n: number; pointerId: number; start: [number, number]; end: [number, number] }
  | { kind: "erase"; n: number; pointerId: number; last: [number, number] }
  /** The area eraser's rectangle, from where it was pressed. */
  | { kind: "area"; n: number; pointerId: number; start: [number, number]; end: [number, number] }
  /** The note tool: a tap on a note selects it, a drag from a note (`index`)
   * moves it, held where it was grabbed (`grab`, page units from its corner),
   * a tap on the note already selected (`again`) edits it; a tap on bare page
   * places a new note — or only lets the selection go. */
  | { kind: "text"; n: number; pointerId: number; start: [number, number]; clientX: number; clientY: number; index: number; grab: [number, number]; moved: boolean; again: boolean };

/**
 * **Mark up** — a PDF's pages or a picture with a layer to write on that
 * lives only on this phone (`docs/done/mobile_pdf_markup_plan.md`): handwriting
 * with a pen (Apple Pencil, a stylus), highlighter boxes, typed notes, an
 * eraser that takes whole strokes. Saved on the phone as each stroke ends,
 * never sent anywhere until **Submit**, which uploads each marked page's
 * layer, has the desktop bake a marked copy of a PDF, and puts the prompt it
 * answers into this tab's chat.
 *
 * A PDF is drawn by the sealed pdf.js frame (`pdf-frame.html`) — the PWA
 * never parses it; page pictures come back as bitmaps. A picture is shown by
 * the browser itself.
 *
 * Input, as the phone's own Markup has it: until a pen has drawn here one
 * finger draws and two scroll and pinch; once one has, only the pen draws and
 * fingers scroll — "Draw with the pen only" in the palette's ⋯ turns that
 * back. While a pen is down every finger is ignored (a resting palm). With
 * the note tool a finger may always tap a note to edit it or drag it.
 *
 * With `reader`, the same view first reads a PDF — the outbox viewer's page
 * view, the head carrying the viewer's own actions. The PDF stays inside the
 * app; handed to the phone's own viewer, the installed app could not be got
 * back to. Where marks can be sent (`onSend`), its Mark up switches the
 * markup on in place — same page, same zoom — and Done switches it off,
 * leaving the marks on show. Without `reader` the view opens marking, and
 * Done leaves it (`onClose`). The pen needs no Mark up tap: touching a page
 * switches the markup on and draws, as in the phone's own Markup and Notes.
 * Which mode the reader opens in is this phone's choice (`markupOpen.ts`).
 *
 * Submit keeps the view open (`docs/done/pdf_markup_rounds_plan.md`): the round's
 * marks move to the layer's sent side, drawn dimmed and never sent again, and
 * a pill follows the agent (`submitState.ts`) — sent / queued / working /
 * asking / finished. Marking goes on meanwhile; the next Submit sends only
 * the new marks. Once the agent has finished, **Reload PDF** draws the file
 * as it is now (or its newer copy, `refresh`) under the same layer.
 */
export function MarkupView({ tabId: givenTabId = "", projectId = "", scope, file: givenFile, place, folder, onSend, newTab, agent: givenAgent = "idle", model: givenModel, pickModel, dialog, refresh, onClose, reader, share, legacyCopy, toChat, startMarking = false, paned = false, offline, onBytes, onSwitch, modelMarkup }: {
  tabId?: string;
  /** The project the file belongs to — the phone-side layer's key. */
  projectId?: string;
  scope: ViewerScope;
  file: OutboxFile;
  /** A project file's folder trail (names), for its layer's key: a file
   * token is sealed afresh with every listing. */
  place?: string;
  /** The token of that file's folder (none at the root), for a fresh row of
   * the file (Reload) and a copy put beside it. */
  folder?: string;
  /** Sends the desktop's prompt into the chat: `"queued"` behind the
   * agent's current step, `"sent"` straight in, `false` when it could not.
   * Absent, nothing can be marked — unless `newTab` is given. */
  onSend?: (text: string) => MarkupSend;
  /** No agent tab to send to: Submit opens one of the default agent and
   * hands it the prompt; the view stays, following that tab, and offers to
   * show it (`markup/newTab.ts`). */
  newTab?: MarkupNewTab;
  /** What the agent is doing now, for the round's pill. */
  agent?: AgentSignal;
  /** The model the host's tab runs, by its first word, for "Opus is working…". */
  model?: string;
  /** Opens the host tab's model sheet: the head's model chip while marking. */
  pickModel?: () => void;
  /** The question line of a dialog the host tab's CLI waits on, for the pill
   * while the round is at a question: shown here, answered in the chat. */
  dialog?: string;
  /** The file as it is now, for Reload — its fresh row or a newer copy; the
   * view keeps the file it shows itself, so its host never remounts it. */
  refresh?: (file: OutboxFile) => Promise<OutboxFile | null>;
  onClose: () => void;
  /** Opens reading: the head's actions (Save, Share), and what went wrong
   * with one of them. */
  reader?: { actions: ReactNode; alert?: string };
  /** A kept offline file (`offline/store.ts`): its bytes and a `blob:` URL
   * of them stand in for the host's. */
  offline?: { bytes: ArrayBuffer; url: string };
  /** Handed a copy of a PDF's bytes once fetched, for the offline files. */
  onBytes?: (data: ArrayBuffer) => void;
  /** Share… while marking, in the palette's ⋯ menu: the reader's head (and
   * its Share) gives way to Submit/Done then. The file as stored is shared,
   * not the marks on screen. `OutboxViewer`'s `useOutboxShare` runs it. */
  share?: { run: () => void; busy: boolean; ready: boolean; failed: boolean };
  /** The leaf of the outbox copy this project file is shown in place of
   * (`OutboxViewer`): a layer an older build kept on this phone under the
   * copy's name is adopted into the file's markup object once, as the file's
   * own is (`docs/markup_objects_plan.md` §7). */
  legacyCopy?: string;
  /** Tucks the view away behind the host tab's chat, still mounted, with the
   * file for the chat's way back (`Terminal`'s `markupAway`) — kept past the
   * tab being left, so the way back is there when it opens again. */
  toChat?: (back: MarkupBack) => void;
  /** The reader opens marking whatever this phone's "PDFs open in" says — the
   * files library's **Mark up** asked for it. */
  startMarking?: boolean;
  /** Read beside the files library's folder on a wide screen (`OutboxViewer`'s
   * `paned`); marking still takes the whole screen. */
  paned?: boolean;
  /** Opens another markup of the project in place of this one (its host
   * remounts the viewer on it, and its Back layer replaces this one's): the
   * head's file switcher and the Next chip's "Next: file" go through it.
   * Absent, neither is offered. */
  onSwitch?: (open: MarkupOpen) => void;
  /** A 3D model's Mark up (`docs/model_markup_plan.md`): the file is the
   * model, but what is marked is a frozen view of it, a picture the viewer's
   * stage shoots (`shoot`; `null` until the stage is up). The marks go to the
   * object as a `model` markup with that view, and Submit is the picture's. */
  modelMarkup?: ModelMarkup;
}) {
  const t = useT();
  /** The file shown — the host's, until a Reload finds a newer one. */
  const [file, setFile] = useState(givenFile);
  const isPdf = file.kind === "application/pdf";
  const reading = reader !== undefined;
  const canMark = onSend !== undefined || newTab !== undefined;
  /** **Annotate**: remarks and highlights saved into the project PDF itself
   * (`saveRemarks`), the desktop's own remarks — offered on a project file's
   * PDF while the desktop allows it (the listing's `remarks`). Its layer is
   * its own (`REMARKS_KEY`); Save clears it, the PDF then draws the remarks. */
  const projectFiles = "files" in scope && scope.on !== "host" ? scope.files : null;
  const [remarksOpen, setRemarksOpen] = useState(false);
  /** The listing's `uploads`: a blacked-out copy may go beside the PDF. */
  const [uploadsOpen, setUploadsOpen] = useState(false);
  useEffect(() => {
    if (!isPdf || !reading || !projectFiles || !file.ref) return;
    let live = true;
    void listProjectFiles(projectFiles, folder).then((listing) => { if (!live) return; setRemarksOpen(listing.remarks === true); setUploadsOpen(listing.uploads === true); }, () => {});
    return () => { live = false; };
  }, [isPdf, reading, projectFiles, folder, file.ref]);
  const canAnnotate = remarksOpen && projectFiles !== null && !!file.ref;
  /** Whether the reader's own layers hold marks (Remarks, Black out): a dot on
   * their buttons in the reader's head, and the pen reopens the one that does.
   * Looked at where they can be opened, and again each time marking ends. */
  const [pending, setPending] = useState({ remarks: false, redact: false });
  /** **Black out** (`pdfFrame/redact.ts`): areas of the PDF to destroy, on a
   * layer of their own (`REDACT_KEY`). Its Make copy gives a new PDF without
   * them — shared, saved, or put beside the original, which stays as it is. */
  const [mode, setMode] = useState<LayerMode>("agent");
  const annotating = mode === "remarks";
  const redacting = mode === "redact";
  /** The layer in hand is the reader's own, not the agent's. */
  const own = mode !== "agent";
  /** A layer is drawn and kept: the agent's marks, or the reader's own. */
  const canLayer = canMark || own;
  const url = offline?.url ?? viewerFileUrl(scope, file);
  const source = useMemo<MarkupSource>(() => ("files" in scope ? { files: file.ref ?? "" } : { outbox: file.name }), [scope, file.ref, file.name]);
  /** The record key of `name`'s layer in mode `of`. */
  const keyFor = useCallback(
    (name: string, of: LayerMode) => layerKey(projectId, "files" in scope ? { files: `${place ?? ""}/${name}` } : { outbox: name }) + LAYER_SUFFIX[of],
    [projectId, scope, place],
  );
  const keyOf = useCallback((name: string) => keyFor(name, mode), [keyFor, mode]);
  const key = useMemo(() => keyOf(file.name), [keyOf, file.name]);
  const keyRef = useRef(key);
  keyRef.current = key;
  /** The file's markup object (`docs/markup_objects_plan.md` §5): every view
   * of the file on every device reads and writes it — not for a tab with no
   * project, whose marks stay in this view. Named by the file the view was
   * opened on, so a Reload onto a newer outbox copy keeps the same object. */
  const objectsOn = canMark && !!projectId && !projectId.startsWith("tab:");
  const [objectSource] = useState(() => markupSourceParam("files" in scope ? { files: givenFile.ref ?? "" } : { outbox: givenFile.name }));
  /** The legacy record's key and the pending draft's: by folder names and
   * leaf, which stay — a files token is sealed afresh with every listing. */
  const [stableName] = useState(() => ("files" in scope ? `files:${place ?? ""}/${givenFile.name}` : `outbox:${givenFile.name}`));
  const [legacyKey] = useState(() => layerKey(projectId, "files" in scope ? { files: `${place ?? ""}/${givenFile.name}` } : { outbox: givenFile.name }));
  const draftKey = pendingKey(projectId, stableName);
  /** The layer lives in this phone's store (`store.ts`): the reader's own
   * (Remarks, Black out), and the agent's of a tab with no project. */
  const legacyPath = canLayer && (own || !objectsOn);
  const fingerprint = useMemo<Fingerprint>(() => ({ size: file.size, modified: file.modified }), [file.size, file.modified]);
  const fingerprintRef = useRef(fingerprint);
  fingerprintRef.current = fingerprint;
  /** A file opened by its name alone (an outbox copy from the markups list,
   * before the outbox was read) has no size or time: nothing is stamped or
   * compared until it has. */
  const printKnown = file.size > 0 || file.modified > 0;
  const objectPrint = printKnown ? fingerprint : undefined;
  const stem = stemOf(sentName(file));

  const [history, setHistory] = useState<History>(() => startHistory());
  const [scratch, setScratch] = useState<Layer | null>(null);
  const [preview, setPreview] = useState<{ n: number; marks: readonly Mark[] } | null>(null);
  const [loaded, setLoaded] = useState(false);
  /** `pending`: the agent's marks are not on the desktop yet but kept on this
   * phone and sent once it answers; `unsaved`: not kept anywhere. */
  const [storage, setStorage] = useState<"saved" | "pending" | "unsaved">("saved");
  /** Another view of this file saved its marks after the ones in hand were
   * read: its record is shown now (`persist`), and the reader is told once. */
  const [savedElsewhere, setSavedElsewhere] = useState(false);
  const [changed, setChanged] = useState(false);
  /** The pen bar's choices, kept on this phone (`markup/pen.ts`). */
  const [pen, setPen] = useState<PenPrefs>(readPenPrefs);
  useEffect(() => writePenPrefs(pen), [pen]);
  const ownTools = redacting ? REDACT_TOOLBAR : annotating ? REMARK_TOOLBAR : null;
  const tool = ownTools && !ownTools.includes(pen.tool) ? "textmark" : pen.tool;
  /** The text marks' mode: Annotate's and Black out's are boxes over the
   * words. */
  const textMark = own ? "highlight" : pen.textMark;
  const color = redacting ? "black" : colorOf({ ...pen, textMark }, tool);
  const setColor = (next: MarkColor) => setPen((was) => withColor(was, next));
  /** The area eraser's rectangle while it is dragged, page units — or the
   * select tool's (`select`). */
  const [area, setArea] = useState<{ n: number; rect: [number, number, number, number]; select?: boolean } | null>(null);
  /** The lasso's freehand loop while it is drawn, page units. */
  const [loop, setLoop] = useState<{ n: number; points: [number, number][] } | null>(null);
  /** The select tool's marks: indices into `layer.pages[n].marks` of the
   * layer they were picked in — a selection holds only while that layer is
   * the present one (an undo, an erase or a Submit renumbers the marks). */
  const [selection, setSelection] = useState<{ n: number; indices: number[]; layer: Layer } | null>(null);
  /** Each page's text runs from the sealed frame (`text`), asked for while
   * the text-mark tool is armed or a ✓ group's words are compared; a page
   * with no text answers `[]`. Cleared when a Reload remounts the frame. */
  const [pageRuns, setPageRuns] = useState<Record<number, TextRun[]>>({});
  const runsAsked = useRef(new Set<number>());
  /** When the pen last lifted, for strict palm rejection. */
  const penUpAt = useRef(-Infinity);
  const snapTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(snapTimer.current), []);
  /** The reader opens marking where this phone asks for it: always, or —
   * Automatic — once only the pen draws, where fingers scroll all the same. */
  const [marking, setMarking] = useState(() => {
    if (!canMark) return false;
    if (!reading || startMarking) return true;
    const open = readMarkupOpen();
    return open === "markup" || (open === "auto" && readPenMode() === "pen");
  });
  /** Automatic also opens marking when the saved layer has marks not yet
   * submitted — a round under way. Looked at once, as the layer loads. */
  const opensOnMarks = useRef(reading && canMark && readMarkupOpen() === "auto");
  const [penMode, setPenMode] = useState(readPenMode);
  const [popover, setPopover] = useState<"colors" | "more" | null>(null);
  /** The agent's sheet, opened and closed by the head's Agent badge only —
   * drawing, the tools and their sheets leave it as it is. */
  const [agentOpen, setAgentOpen] = useState(false);
  /** A favourite held to take it out: the timer, and whether it fired — its
   * click then arms nothing. */
  const favouriteTimer = useRef<number | undefined>(undefined);
  const favouriteHeld = useRef(false);
  useEffect(() => () => window.clearTimeout(favouriteTimer.current), []);
  const [note, setNote] = useState<NoteDraft | null>(null);
  const [limitHit, setLimitHit] = useState(false);
  /** The message that goes with the next round (`withMarkupMessage`): typed in
   * the head's message sheet, cleared once a round went out, kept when sending
   * failed. */
  const [message, setMessage] = useState("");
  const [messageOpen, setMessageOpen] = useState(false);
  /** The marks list (⋯ Marks): the open layer's marks by page and round. */
  const [marksOpen, setMarksOpen] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [sendFailure, setSendFailure] = useState<string | null>(null);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine !== false);
  const [viewWidth, setViewWidth] = useState(360);
  const [viewHeight, setViewHeight] = useState(640);
  const [scrollTop, setScrollTop] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [settledZoom, setSettledZoom] = useState(1);
  /** What a two- or three-finger double tap just did, said a moment
   * (`TOAST_MS`); `at` starts the moment afresh on a repeat. */
  const [toast, setToast] = useState<{ action: TapAction; at: number; text?: string; page?: number } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), toast.page ? TOAST_JUMP_MS : TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [toast]);
  /** The last Submit's round, as the agent has taken it; `null` until one
   * went out from this view, or the agent is seen at work over sent marks. */
  const [submitted, setSubmitted] = useState<Round | null>(null);
  /** The file's markup object as last read or written (`sync.ts`): its
   * rounds, ticks and revision — null while the file has none. */
  const [object, setObject] = useState<DecodedMarkup<PhoneMarkupFile | null> | null>(null);
  const objectRef = useRef(object);
  objectRef.current = object;
  /** Undos that went through here, before the object's rounds say so. */
  const [undoneHere, setUndoneHere] = useState<ReadonlySet<string>>(() => new Set());
  /** Bumped when a round's carried undo was kept (`rememberCarry`). */
  const [carryTick, setCarryTick] = useState(0);
  /** The earlier rounds of this markup, newest first (`PastRound`): the
   * object's rounds but the live one, each with its own Undo — or the one it
   * carried on to a newer round (`stackRound`, this phone's `roundCarry`). */
  const liveLogId = submitted?.logId ?? null;
  const past = useMemo<PastRound[]>(() => {
    if (!object) return [];
    const rows = viewRounds(object.rounds, roundCarry(object.id), liveLogId).past;
    return rows.map((row) => (row.undo && undoneHere.has(row.undo.id) && row.undo.state !== "done" ? { ...row, undo: { ...row.undo, state: "done" as const } } : row));
    // `carryTick`: a carry kept since is read again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object, liveLogId, undoneHere, carryTick]);
  const pastRef = useRef(past);
  pastRef.current = past;
  /** The tab a `newTab` Submit opened, and the key its create went out with:
   * a retry after a later step failed, and every later round, sends to that
   * tab, not a second one. The ref is read mid-Submit; the state renders. */
  /** The agent tab the markup's newest round went to, while that tab is still
   * open: the next Submit goes there too, not to a second new tab. */
  const [linkedTab, setLinkedTab] = useState<TabRow | null>(null);
  const markupTab = useRef<TabRow | null>(linkedTab);
  const markupTabKey = useRef(crypto.randomUUID());
  const [openedTab, setOpenedTab] = useState<TabRow | null>(linkedTab);
  const openedRow = useOpenedTabAgent(newTab?.projectId ?? projectId, onSend ? undefined : openedTab?.id);
  /** What the agent the marks go to is doing, and its model: the host's, or
   * the opened tab's. */
  const agent: AgentSignal = onSend || !openedTab ? givenAgent : openedRow.agent;
  const agentModel = onSend || !openedTab ? givenModel : openedRow.model;
  const [roundTick, setRoundTick] = useState(0);
  /** What the look at the file found when the agent finished. */
  const [check, setCheck] = useState<"changed" | "unchanged" | null>(null);
  const [showSent, setShowSent] = useState(true);
  /** Bumped by Reload: the sealed frame opens once, so it is remounted. */
  const [generation, setGeneration] = useState(0);
  /** The reloaded document has not told its pages yet — the old sizes stand
   * in, so the scroll holds, but no page is asked for. */
  const [reopening, setReopening] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [reloadNote, setReloadNote] = useState<TranslationKey | null>(null);
  /** Reloaded since the agent last finished: Reload steps back to secondary. */
  const [reloaded, setReloaded] = useState(false);
  /** A PDF the agent changed loads under the marks once it finishes, without
   * a tap on Reload — this phone's choice, on unless turned off in ⋯. */
  const [autoReload, setAutoReload] = useState(() => readFlag("markupAutoReload", true));
  // Subagent mode: each Submit's prompt asks the agent to hand the round to a
  // new subagent of its own (`markupForSubagent`), off unless switched on.
  const [subagents, setSubagents] = useState(() => readFlag("markupSubagents"));
  /** The agent's markup questions (`markup_ask`) for this file: an agent
   * tab's view, or the tab a new-tab Submit opened — the card answers into
   * that tab. Polled while the view
   * is up and the page visible, and on each agent edge. */
  const askTab = onSend !== undefined ? givenTabId : openedTab?.id ?? "";
  /** Every agent tab's questions on this markup, whoever asked — a file
   * opened from anywhere shows them. */
  const asksOn = objectsOn && !own;
  const [questionBusy, setQuestionBusy] = useState(false);
  const { asks, refresh: refreshAsks, drop: dropAsk, read: asksRead } = useMarkupObjectAsks(projectId, object?.id ?? null, asksOn, agent, questionBusy);
  /** The project's open markups and tabs (`projectMarkups.ts`), read while
   * this view is up: a markup whose revision moved is read again. */
  const markups = useProjectMarkups(objectsOn ? projectId : "", objectsOn, agent);
  const tabLabel = useCallback((tab: string) => markups.tabs.find((row) => row.id === tab)?.label, [markups.tabs]);
  /** The project's markup list over the view (the head's file switcher). */
  const [markupsSheet, setMarkupsSheet] = useState(false);
  /** Finish… from ⋯: its confirm, and the finish under way. */
  const [finishConfirm, setFinishConfirm] = useState<Confirm | null>(null);
  const [finishBusy, setFinishBusy] = useState(false);
  /** More than one markup is open in the project: the head's name switches. */
  const switchable = !!onSwitch && objectsOn && (markups.markups?.length ?? 0) > 1;
  /** The agent's ticks on the sent marks, as the object holds them. */
  const ticks = useMemo(() => object?.ticks ?? [], [object]);
  const ticksRef = useRef(ticks);
  ticksRef.current = ticks;
  /** When each shown ✓ badge first appeared (`ARRIVAL_GUARD_MS`), and the
   * newest of them; when the last approve was taken. */
  const [tickGuard] = useState(() => arrivalGuard<Mark>());
  const lastApprove = useRef(0);
  /** Print, while the frame draws the pages for paper: the page it is at. */
  const [printing, setPrinting] = useState<{ n: number; count: number } | null>(null);
  const [printFailure, setPrintFailure] = useState<string | null>(null);
  /** Bumped when the view goes, so a print still drawing never opens. */
  const printRun = useRef(0);
  useEffect(() => () => { printRun.current++; }, []);
  /** A pin tapped: the card opens at its question. */
  const [questionFocus, setQuestionFocus] = useState<QuestionFocus | null>(null);
  /** **Apply marks directly** (`docs/done/pdf_markup_direct_apply_plan.md`): the
   * tab the last Submit went to — its undo snapshot is that tab's — why an
   * asked-for `apply` round runs as `list`, the confirm sheet with what an
   * undo would put back, and how the last undo went. */
  const undoTab = useRef("");
  const [noUndo, setNoUndo] = useState<string | null>(null);
  /** The sheet carries the undo id it was read for, and the Submit's round id
   * in the log (`logId`): a new Submit meanwhile replaces the round, never
   * what the sheet's Undo runs or forgets. */
  const [undoSheet, setUndoSheet] = useState<{ id: string; logIds: string[]; changes: MarkupUndoChanges } | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  /** Set at once on a tap, before the render that disables the button — a
   * double tap sends one request. */
  const undoBusyRef = useRef(false);
  const [undoNote, setUndoNote] = useState<{ text: string; alert: boolean } | null>(null);
  const submittedRef = useRef(submitted);
  submittedRef.current = submitted;
  /** An outbox view: the copy the last Submit's marks were drawn on — what an
   * undo puts the PDF back to — and, once an undo went through, the newest
   * copy the agent had sent by then. Copies up to that one show the undone
   * edits, so Reload (and the look after a finish) passes over them. A
   * project file needs neither: it is the file the undo restored. */
  const roundFile = useRef<OutboxFile | null>(null);
  const undoneUpTo = useRef<OutboxFile | null>(null);
  /** The view is up: an undo that answers after it closed tells the agent
   * still, but reloads (and moves the layer) no more. */
  const viewUp = useRef(true);
  useEffect(() => {
    viewUp.current = true;
    return () => { viewUp.current = false; };
  }, []);
  /** A question's chip tapped: its words on the page light up a moment. */
  const [pinFlash, setPinFlash] = useState<string | null>(null);

  const scroller = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const pictureImage = useRef<HTMLImageElement>(null);
  const overlays = useRef(new Map<number, HTMLCanvasElement>());
  const gesture = useRef<Gesture | null>(null);
  /** The selection's corner handle in hand: the marks, the corner they grow
   * from (the box's top left) and the diagonal to the handle, page units. */
  const resizing = useRef<{ n: number; pointerId: number; indices: number[]; origin: [number, number]; d0: [number, number]; base: Layer } | null>(null);
  const penDown = useRef(false);
  const touches = useRef(new Set<number>());
  /** The wet canvases of the pages shown, and the one a stroke drew on last
   * with its `WetInk` — the only one sized: one page's layer, never more. */
  const wetCanvases = useRef(new Map<number, HTMLCanvasElement>());
  const wet = useRef<{ n: number; canvas: HTMLCanvasElement; ink: WetInk } | null>(null);
  /** The eraser's reach, following the point it rubs at. */
  const ring = useRef<HTMLSpanElement>(null);
  /** The pages' box, which a pinch scales until it commits. */
  const pagesBox = useRef<HTMLDivElement>(null);
  /** Two- and three-finger double taps (`tapGesture.ts`), and what they do —
   * set each render, called from the touch listeners. */
  const taps = useRef(new TapGesture());
  const tapAction = useRef<(action: TapAction) => void>(() => {});
  /** The pinch's view of the layout at the zoom laid out now — set each render. */
  const layoutAt = useRef<(element: HTMLDivElement) => PinchLayout | null>(() => null);
  /** The tool armed before the eraser, which Eraser returns gives back. */
  const beforeEraser = useRef<PenTool | null>(null);
  const sealed = useSealedPdfFrame({ isPdf, url, size: file.size, generation, frame, setReopening, given: offline?.bytes, onBytes });
  const { sizes, setSizes, pictures, pageFailures, download, failure, setFailure, found, askFrame, nextCallId, ready: frameOpen, restart: restartFrame } = sealed;
  const pendingScroll = useRef<{ left: number; top: number } | null>(null);
  /** Two fingers down: where they began (`start`, taken up afresh once they
   * move past `PINCH_SLOP` — `engaged` — and after each commit), the layout
   * they pinch, and where they are now — the zoom they ask for, their
   * midpoint and distance. `shown`: the pages' box wears the pinch's
   * transform, not yet committed; `rest` commits it when the fingers rest. */
  const pinch = useRef<{ start: PinchStart; layout: PinchLayout; engaged: boolean; zoom: number; mid: Point; distance: number; shown: boolean; rest?: number } | null>(null);
  /** What the save effect last handled — the record read for a stored layer
   * (stamped with the *current* fingerprint, not the stored one), or the
   * tuple it last put to the store. A render whose key, layer, undo steps and
   * fingerprint are all these very objects has nothing to write. */
  const handled = useRef<{ key: string; layer: Layer; past: Layer[]; fingerprint: Fingerprint } | null>(null);
  /** The key a Reload moved the layer to: the marks in hand are the ones to
   * keep there, not read back. */
  const movedTo = useRef<string | null>(null);
  /** The `saved` stamp of the record this view last saw under `key` — what a
   * save is checked against (`saveLayer`'s `seen`), so a record another view
   * wrote since is never overwritten. `undefined`: the record could not be
   * read, and saving stays off for that key. */
  const seen = useRef<{ key: string; stamp: SaveStamp | undefined } | null>(null);
  /** Saves go one after another: each one's stamp is the one before it left. */
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const fileRef = useRef(file);
  fileRef.current = file;
  const scratchRef = useRef<Layer | null>(null);
  const zoomRef = useRef(zoom);
  const markingRef = useRef(marking);
  markingRef.current = marking;
  const fingerDrawsRef = useRef(false);
  fingerDrawsRef.current = marking && penMode !== "pen";
  /** Reading, the pen on a page would switch the markup on and draw. */
  const penSwitchesRef = useRef(false);
  penSwitchesRef.current = canMark && !marking && loaded && sending === null;

  const layer = scratch ?? history.present;
  const baseWidth = Math.max(160, Math.min(FIT_WIDTH, viewWidth - 2 * GAP));
  const cssWidth = baseWidth * zoom;
  /** The pages' left margin at zoom `z`: centred while they fit. */
  const insetAt = (z: number) => Math.max(GAP, (viewWidth - baseWidth * z) / 2);
  const settledWidth = baseWidth * settledZoom;
  const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
  const pixelWidth = Math.min(MAX_RENDER_WIDTH, Math.max(1, Math.round(settledWidth * dpr)));
  const places = useMemo(() => (sizes ? layout(sizes, cssWidth) : []), [sizes, cssWidth]);
  const contentHeight = places.length ? places[places.length - 1].top + places[places.length - 1].height : 0;
  layoutAt.current = (element) => {
    const box = pagesBox.current;
    if (!box || !sizes) return null;
    const view: Point = [element.clientWidth, element.clientHeight];
    // The room past the pages, as the scroller has it now — its content's
    // overflow where it overflows, else the pages' own margins.
    const style = typeof getComputedStyle === "function" ? getComputedStyle(box) : null;
    const trail: Point = [
      element.scrollWidth > view[0] ? element.scrollWidth - insetAt(zoom) - cssWidth : parseFloat(style?.marginRight ?? "") || GAP,
      element.scrollHeight > view[1] ? element.scrollHeight - contentHeight : parseFloat(style?.marginBottom ?? "") || GAP,
    ];
    return {
      inset: insetAt,
      width: (z) => baseWidth * z,
      places: (z) => (z === zoom ? places : layout(sizes, baseWidth * z)),
      view,
      trail: [Math.max(0, trail[0]), Math.max(0, trail[1])],
    };
  };

  // The pages around the visible ones — what gets a picture and a layer.
  const near = useMemo(() => {
    const result: number[] = [];
    places.forEach((spot, i) => {
      if (spot.top + spot.height >= scrollTop - viewHeight && spot.top <= scrollTop + 2 * viewHeight) result.push(i + 1);
    });
    return result;
  }, [places, scrollTop, viewHeight]);
  const current = useMemo(() => {
    const middle = scrollTop + viewHeight / 2;
    const index = places.findIndex((spot) => middle <= spot.top + spot.height + GAP);
    return index >= 0 ? index + 1 : Math.max(1, places.length);
  }, [places, scrollTop, viewHeight]);
  /** The near pages that get a picture and a layer canvas: the closest to
   * the reader, ties to the earlier page — one ranking for what is kept,
   * what is drawn and what is asked for, so none of them disagree. */
  const alive = useMemo(
    () => [...near].sort((a, b) => Math.abs(a - current) - Math.abs(b - current) || a - b).slice(0, MAX_ALIVE),
    [near, current],
  );

  // The reader's own layer (Remarks, Black out), once per file — not again
  // when a Reload gives the same file a new fingerprint, which would call the
  // marks drawn on it stale. The agent's marks are the markup object's (below).
  useEffect(() => {
    if (!legacyPath) return;
    if (movedTo.current === key) { movedTo.current = null; return; }
    let live = true;
    void loadLayer(key).then((stored) => {
      if (!live) return;
      // A record read under the other layer's key would be saved blind: the
      // stamp is this key's own, and a failed read leaves none.
      seen.current = { key, stamp: stored === "unavailable" ? undefined : stampOf(stored) };
      if (stored === "unavailable") setStorage("unsaved");
      else if (stored) {
        // Not saved straight back: that would stamp the file's new
        // fingerprint on marks drawn against its old one.
        // The undo steps the record kept come back with it (redo does not).
        const first = startHistory(stored.layer, stored.past);
        handled.current = { key, layer: first.present, past: first.past, fingerprint: fingerprintRef.current };
        setHistory(first);
        setChanged(stale(stored, fingerprintRef.current));
      }
      setLoaded(true);
    });
    return () => { live = false; };
  }, [legacyPath, key]);

  // --- The agent's marks: the file's markup object (`sync.ts`) ---------------
  /** The save queue of the file's object, while the agent's layer is in hand. */
  const syncRef = useRef<MarkupSync<PhoneMarkupFile | null> | null>(null);
  /** The layer and message last handed to the queue (or read): a render that
   * holds the very same has nothing to write. */
  const handed = useRef<{ layer: Layer; message: string } | null>(null);
  /** The undo steps each handed-over layer had, for the undo cache once a
   * write of that layer landed (`saveUndo`). */
  const pastOf = useRef(new WeakMap<Layer, Layer[]>());
  /** A pending draft is kept on this phone (a write that could not go). */
  const pendingKept = useRef(false);
  /** The reader's own approvals end the view's marking when they empty the
   * object; an eraser or Clear that empties it keeps marking (the next mark
   * starts a new object), as on the desktop. */
  const endsMode = useRef(false);
  /** A finished round restored from the object, not seen finishing here: its
   * undo is not settled again, nor its round set done. */
  const restoredFinish = useRef<number | null>(null);
  /** A Reload is under way: the next write stamps the file's new fingerprint
   * under the marks (`MarkupDraft.stamp`). */
  const restamp = useRef(false);
  /** The object could not be read when the view opened (no link): read again
   * once the desktop answers. */
  const unread = useRef(false);
  const tRef = useRef(t);
  tRef.current = t;
  const historyRef = useRef(history);
  historyRef.current = history;
  const messageRef = useRef(message);
  messageRef.current = message;
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const isModel = modelMarkup !== undefined;
  const kindRef = useRef<MarkupKind>(isModel ? "model" : isPdf ? "pdf" : "image");
  kindRef.current = isModel ? "model" : isPdf ? "pdf" : "image";
  /** The snapshot the marks are drawn on, and the stage that shot it. */
  const [shot, setShot] = useState<ModelShot | null>(null);
  const shotRef = useRef<{ shot: ModelShot; by: ModelShooter } | null>(null);
  const shoot = modelMarkup?.shoot ?? null;
  /** "Markup finished": the object ended by itself (its last marks approved,
   * finished elsewhere) — a toast, and a reader falls back to reading. */
  const endedHere = () => {
    setToast({ action: "undo", at: Date.now(), text: tRef.current("markupObjects.ended") });
    if (readingRef.current) setMarking(false);
  };
  const endedHereRef = useRef(endedHere);
  endedHereRef.current = endedHere;

  /** Shows `layer` in place of what is on screen, with `steps` as its undo
   * steps; drafts and the selection were about the old marks and go. */
  const showLayer = useCallback((layer: Layer, text: string, steps?: readonly Layer[]) => {
    // Steps read back apart from the layer share its marks (`internSteps`).
    const next = startHistory(layer, steps?.length ? internSteps(layer, steps) : steps);
    // Nothing to write back until the first change.
    handed.current = { layer: next.present, message: text };
    setScratch(null);
    setNote(null);
    setSelection(null);
    setHistory(next);
    setMessage(text);
  }, []);

  /** The live round and its tab as the object's newest round left them: a
   * view opened again keeps the pill, the Undo and where the next Submit goes. */
  const restoreRounds = useCallback((state: DecodedMarkup<PhoneMarkupFile | null> | null) => {
    const view = state ? viewRounds(state.rounds, roundCarry(state.id)) : null;
    const live = view?.live ?? null;
    if (!live || !view) {
      restoredFinish.current = null;
      setSubmitted(null);
      return;
    }
    const now = Date.now();
    const out = live.state === "out";
    restoredFinish.current = out ? null : now;
    setSubmitted({ phase: out ? "sent" : "finished", since: now, sentAt: Date.parse(live.at) || now, idleSince: null, ...(view.liveUndo ? { undo: view.liveUndo } : {}), logId: live.id });
    setNoUndo(live.noUndo);
    // The round's own tab holds its undo snapshot.
    if (live.tab && !undoTab.current) undoTab.current = live.tab;
  }, []);

  useEffect(() => {
    if (legacyPath || !canMark) return;
    let live = true;
    const sync = createMarkupSync(markupsTransport(projectId), objectSource, {
      view: () => ({ layer: historyRef.current.present, message: messageRef.current }),
      onState: (state, cause) => {
        if (!live) return;
        const before = objectRef.current;
        objectRef.current = state;
        setObject(state);
        if (state && cause === "saved") {
          endsMode.current = false;
          const steps = pastOf.current.get(state.layer);
          if (steps) void saveUndo(state.id, state.rev, steps);
        }
        if (!state && before && cause === "ended") {
          void clearUndo(before.id);
          if (endsMode.current) endedHereRef.current();
          endsMode.current = false;
        }
      },
      onForeign: (layer, text, state) => {
        if (!live) return;
        showLayer(layer, text);
        if (state) setSavedElsewhere(true);
        else endedHereRef.current();
      },
      onStatus: (status) => {
        if (!live) return;
        if (status !== "unsaved") setStorage("saved");
        if (status === "unsaved") {
          // Not written (no link, a refusal): kept on this phone and sent
          // again — drawing offline never loses ink.
          const draft = sync.unsaved();
          setStorage("pending");
          if (draft) {
            pendingKept.current = true;
            void savePending(draftKey, draft).then((kept) => { if (live && !kept) setStorage("unsaved"); });
          }
        } else if (status === "saved" && pendingKept.current) {
          pendingKept.current = false;
          void clearPending(draftKey);
        }
      },
    });
    syncRef.current = sync;
    handed.current = null;
    void (async () => {
      let readable = true;
      try {
        await sync.load();
      } catch {
        readable = false;
      }
      if (!live) return;
      unread.current = !readable;
      const pending = await loadPending(draftKey);
      if (!live) return;
      // §7: a layer an older build kept on this phone is adopted once — the
      // file's own, then the outbox copy's it was opened through.
      let adopted: Layer[] | null = null;
      if (readable) {
        for (const at of legacyCopy ? [legacyKey, layerKey(projectId, { outbox: legacyCopy })] : [legacyKey]) {
          // A copy's record is stamped with the file shown, not the copy.
          const result = await adoptLegacyLayer(at, sync, { kind: kindRef.current, ...(at !== legacyKey ? { fingerprint: fingerprintRef.current } : {}) });
          if (!live) return;
          // The record's undo steps come along with its marks.
          if (result.result === "adopted") adopted = result.past ?? adopted ?? [];
        }
      }
      const state = sync.current();
      const steps = adopted ?? (state ? await loadUndo(state.id, state.rev) : []);
      if (!live) return;
      showLayer(state?.layer ?? EMPTY_LAYER, state?.message ?? "", steps);
      restoreRounds(state);
      if (pending && pending !== "unavailable") {
        // What could not be written last time: shown, and sent again on top of
        // the object as it is now (`replay` merges, never dropping ink).
        pendingKept.current = true;
        showLayer(pending.layer, pending.message ?? state?.message ?? "");
        if (readable) sync.replay(pending);
      }
      const shown = pending && pending !== "unavailable" ? pending.layer : state?.layer ?? EMPTY_LAYER;
      setChanged(!!state?.fingerprint && (fingerprintRef.current.size > 0 || fingerprintRef.current.modified > 0) && fingerprintChanged(state.fingerprint, fingerprintRef.current) && (!isEmpty(shown) || hasSent(shown)));
      if (opensOnMarks.current && !isEmpty(shown)) setMarking(true);
      opensOnMarks.current = false;
      setStorage(sync.unsaved() !== null ? "pending" : "saved");
      setLoaded(true);
    })();
    return () => {
      live = false;
      // A write still waiting goes out unheard: ink is never dropped.
      sync.dispose();
      if (syncRef.current === sync) syncRef.current = null;
    };
    // One queue per file and layer: the file's name and row are the source's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [legacyPath, canMark, projectId, objectSource, showLayer, restoreRounds]);

  // --- Another view, device or agent changed the object: read it again -------
  // The list's revision moved past the object's, a markup appeared while the
  // file had none, or the object left the list (finished elsewhere).
  const listed = markups.markups;
  const listedRow = object && listed ? listed.find((row) => row.id === object.id) : undefined;
  const listedIds = listed ? listed.map((row) => row.id).join(",") : null;
  useEffect(() => {
    const sync = syncRef.current;
    if (!loaded || own || !sync || listed === null || markups.unreachable) return;
    // A write that could not go before goes now the desktop answers.
    if (sync.unsaved()) { sync.retry(); return; }
    if (unread.current) { unread.current = false; void sync.adopt(); return; }
    const state = objectRef.current;
    if (state && !listedRow) void sync.adopt();
    else if (state && listedRow && listedRow.rev > state.rev) void sync.adopt(listedRow.rev);
    else if (!state && listed.length) void sync.adopt();
    // `listedIds` / the row's rev say what moved; the list itself is new on each read that changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, own, listedIds, listedRow?.rev, markups.unreachable]);
  // Back online: what waits goes out — and while a write waits, it is tried
  // again with the list's beat (the desktop may answer again unseen).
  useEffect(() => {
    if (online && loaded && !legacyPath) syncRef.current?.retry();
  }, [online, loaded, legacyPath]);
  useEffect(() => {
    if (storage !== "pending" || legacyPath) return;
    const poll = startVisiblePoll(async () => { syncRef.current?.retry(); }, MARKUPS_POLL, { immediate: false });
    return () => poll.stop();
  }, [storage, legacyPath]);
  // The tab the newest round went to takes the next new-tab Submit.
  useEffect(() => {
    if (onSend || !newTab?.linked || markupTab.current || !object) return;
    const round = newestRound(object.rounds);
    const row = round?.tab ? newTab.linked(round.tab) : undefined;
    if (!row) return;
    markupTab.current = row;
    setLinkedTab(row);
    setOpenedTab(row);
    // The object's rounds are what can name a tab; the callbacks are the host's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [object]);

  // A model's snapshot: shot once the object is read and the stage is up — of
  // the stored view at the stored page size while the object holds marks or a
  // round is out (`shotAsk`), else of the stage's view as it is. Shot again
  // when another device's marks bring another view, or the stage was made
  // anew (the viewer reloaded). The picture is never stored.
  useEffect(() => {
    if (!isModel || !loaded || !shoot) return;
    const ask = shotAsk(objectRef.current);
    const have = shotRef.current;
    if (have && have.by === shoot && (!ask.view || (sameModelView(have.shot.view, ask.view) && (!ask.size || (have.shot.size[0] === ask.size[0] && have.shot.size[1] === ask.size[1]))))) return;
    let live = true;
    shoot(ask.view, ask.size).then((next) => {
      if (!live) { if (next) URL.revokeObjectURL(next.url); return; }
      if (!next) { setFailure("model"); return; }
      setFailure((was) => (was === "model" ? null : was));
      shotRef.current = { shot: next, by: shoot };
      setShot(next);
    }, () => { if (live) setFailure("model"); });
    return () => { live = false; };
  }, [isModel, loaded, shoot, object, setFailure]);
  // The snapshot's object URL is given back when another replaces it, and on close.
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  /** Puts a layer to the store, after the saves before it and checked against
   * what this view last saw of the key's record (`saveLayer`'s `seen`): `null`
   * where saving is off for the key (its record could not be read, or the key
   * moved on), else what the save did. A `newer` record — another view of the
   * file saved since — is taken in place of the marks in hand, never
   * overwritten. */
  const persist = (at: string, layer: Layer, past: Layer[], print: Fingerprint = fingerprintRef.current): Promise<SaveResult | null> => {
    const run = saving.current.then(async (): Promise<SaveResult | null> => {
      const was = seen.current;
      if (!was || was.key !== at || was.stamp === undefined) return null;
      const result = await saveLayer(at, layer, print, undefined, past, was.stamp);
      if (seen.current === was) {
        if (result.status === "saved") seen.current = { key: at, stamp: result.stamp };
        else if (result.status === "newer") seen.current = { key: at, stamp: result.stored.saved };
      }
      return result;
    });
    saving.current = run.catch(() => {});
    return run;
  };
  const persistRef = useRef(persist);
  persistRef.current = persist;
  /** What a save did, shown: unsaved storage says so; a newer record replaces
   * the marks in hand and says that once. */
  const settleSave = (at: string, result: SaveResult | null) => {
    if (keyRef.current !== at) return;
    if (!result || result.status === "failed") { setStorage("unsaved"); return; }
    setStorage("saved");
    if (result.status === "saved") return;
    const first = startHistory(result.stored.layer, result.stored.past);
    handled.current = { key: at, layer: first.present, past: first.past, fingerprint: fingerprintRef.current };
    setSelection(null);
    setNote(null);
    setHistory(first);
    setSavedElsewhere(true);
  };

  // The reader's own layers, looked at while reading: do they hold marks?
  const canRedactPdf = isPdf && reading && canMark;
  useEffect(() => {
    if (marking || own || (!canAnnotate && !canRedactPdf)) return;
    let live = true;
    const holds = async (of: LayerMode) => {
      const stored = await loadLayer(keyFor(file.name, of));
      return stored !== null && stored !== "unavailable" && !isEmpty(stored.layer);
    };
    void Promise.all([canAnnotate ? holds("remarks") : false, canRedactPdf ? holds("redact") : false]).then(([remarks, redact]) => {
      if (live) setPending({ remarks, redact });
    }, () => {});
    return () => { live = false; };
  }, [marking, own, canAnnotate, canRedactPdf, keyFor, file.name]);

  // Saved as each change lands — never before the saved one was read: the
  // reader's own layer to this phone's store, the agent's to the object.
  useEffect(() => {
    if (!loaded || !legacyPath) return;
    const last = handled.current;
    if (last && last.key === key && last.layer === history.present && last.past === history.past && last.fingerprint === fingerprint) return;
    const layer = history.present;
    handled.current = { key, layer, past: history.past, fingerprint };
    void persistRef.current(key, layer, history.past, fingerprint).then((result) => settleSave(key, result));
  }, [loaded, legacyPath, key, history.present, history.past, fingerprint]);
  useEffect(() => {
    const sync = syncRef.current;
    if (!loaded || legacyPath || !sync) return;
    // Reloaded: the marks sit on the file's new version from now on.
    const stamp = restamp.current;
    restamp.current = false;
    const present = history.present;
    if (!stamp && handed.current && handed.current.layer === present && handed.current.message === message) return;
    handed.current = { layer: present, message };
    pastOf.current.set(present, history.past);
    // A model's view rides every draft: the sync writes it only while the
    // object has none or another (never once marks hold it — then it is the
    // stored one the snapshot was shot from).
    sync.save({ layer: present, message, fingerprint: objectPrint, kind: kindRef.current, stamp, ...(shotRef.current ? { view: shotRef.current.shot.view } : {}) });
    // `history.past` moves with `present`: no dependency of its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, legacyPath, history.present, message, fingerprint]);
  // Only the steps behind the marks changed (an Undo forgot a round in them):
  // the undo cache of the object's revision takes them.
  useEffect(() => {
    const state = objectRef.current;
    if (!loaded || legacyPath || !state || syncRef.current?.busy() || state.layer !== history.present) return;
    void saveUndo(state.id, state.rev, history.past);
    // Keyed on the steps alone: a new present goes through the save above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, legacyPath, history.past]);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth > 0) setViewWidth(element.clientWidth);
      if (element.clientHeight > 0) setViewHeight(element.clientHeight);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  useLayoutEffect(() => {
    const element = scroller.current;
    const target = pendingScroll.current;
    // A pinch's transform gives way, before this frame paints, to the layout
    // it showed — and the scroll that puts it where it was shown.
    if (pagesBox.current) pagesBox.current.style.transform = "";
    if (!element || !target) return;
    pendingScroll.current = null;
    element.scrollLeft = target.left;
    element.scrollTop = target.top;
  }, [zoom]);

  useEffect(() => {
    // Pages are re-drawn sharper only once a pinch has settled.
    const timer = window.setTimeout(() => setSettledZoom(zoom), 250);
    return () => window.clearTimeout(timer);
  }, [zoom]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);

  // --- The sealed frame (PDF only): which pages it draws, and what it finds ---
  useFrameRenderQueue({ sealed, isPdf, reopening, alive, pixelWidth, asks });

  // --- Touch: palm rejection, finger drawing, two-finger pan and pinch -------
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const isStylus = (event: TouchEvent) => [...event.changedTouches].some((touch) => (touch as Touch & { touchType?: string }).touchType === "stylus");
    // A finger that came down on a note to move it (its pointerdown fires
    // first) must not scroll the page instead — nor one moving a selection.
    const holdsNote = () => { const g = gesture.current; return (g?.kind === "text" && g.index >= 0) || (g?.kind === "select" && g.move !== null) || resizing.current !== null; };
    /** The first two fingers' distance and midpoint (view). */
    const fingers = (event: TouchEvent): { distance: number; mid: Point } => {
      const [a, b] = [event.touches[0], event.touches[1]];
      const rect = element.getBoundingClientRect();
      return { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), mid: [(a.clientX + b.clientX) / 2 - rect.left, (a.clientY + b.clientY) / 2 - rect.top] };
    };
    /** Commits the zoom the pinch shows (`pinch.ts`): laid out at once and
     * scrolled to where the transform showed it, in the same frame (the
     * zoom's layout effect takes the transform off); the pinch then goes on
     * from there. */
    const settle = () => {
      const p = pinch.current;
      if (!p) return;
      window.clearTimeout(p.rest);
      if (!p.shown) return;
      p.shown = false;
      const [left, top] = pinchScroll(p.start, p.layout, p.zoom, p.mid);
      if (p.zoom === zoomRef.current) {
        if (pagesBox.current) pagesBox.current.style.transform = "";
        element.scrollLeft = left;
        element.scrollTop = top;
      } else {
        pendingScroll.current = { left, top };
        zoomRef.current = p.zoom;
        flushSync(() => setZoom(p.zoom));
      }
      p.layout = layoutAt.current(element) ?? p.layout;
      p.start = { zoom: p.zoom, distance: p.distance, mid: p.mid, scroll: [element.scrollLeft, element.scrollTop] };
    };
    /** Two fingers are down: a pinch begins from where they are. */
    const startPinch = (event: TouchEvent) => {
      settle();
      const layout = layoutAt.current(element);
      if (!layout) { pinch.current = null; return; }
      const { distance, mid } = fingers(event);
      const zoom = zoomRef.current;
      pinch.current = { start: { zoom, distance, mid, scroll: [element.scrollLeft, element.scrollTop] }, layout, engaged: false, zoom, mid, distance, shown: false };
    };
    const endPinch = () => {
      settle();
      pinch.current = null;
    };
    const onTouchStart = (event: TouchEvent) => {
      for (const touch of event.changedTouches) {
        if ((touch as Touch & { touchType?: string }).touchType === "stylus") taps.current.spoil();
        else taps.current.down(touch.identifier, touch.clientX, touch.clientY, event.timeStamp, event.touches.length);
      }
      if (penDown.current) taps.current.spoil();
      // The Pencil would scroll the page and start a text selection. With the
      // markup off it scrolls like a finger — except on a page it can mark,
      // where it switches the markup on and draws (`onPointerDown`).
      const penSwitches = penSwitchesRef.current && (event.target as Element).closest?.(".markup-page-layer");
      if ((markingRef.current || penSwitches) && (penDown.current || isStylus(event))) { event.preventDefault(); return; }
      if (event.touches.length === 2) {
        startPinch(event);
        event.preventDefault();
        return;
      }
      // A third finger: no pinch (a three-finger tap, perhaps).
      if (pinch.current) endPinch();
      if (event.touches.length === 1 && (holdsNote() || !!(event.target as Element).closest?.(".markup-selection-handle") || (fingerDrawsRef.current && (event.target as Element).closest?.(".markup-page-layer")))) event.preventDefault();
    };
    const onTouchMove = (event: TouchEvent) => {
      for (const touch of event.changedTouches) taps.current.move(touch.identifier, touch.clientX, touch.clientY);
      if (markingRef.current && (penDown.current || isStylus(event))) { taps.current.spoil(); if (event.cancelable) event.preventDefault(); return; }
      const p = pinch.current;
      if (p && event.touches.length === 2) {
        if (event.cancelable) event.preventDefault();
        const { distance, mid } = fingers(event);
        if (!p.engaged) {
          if (Math.abs(distance - p.start.distance) < PINCH_SLOP && Math.hypot(mid[0] - p.start.mid[0], mid[1] - p.start.mid[1]) < PINCH_SLOP) return;
          // A pinch or a scroll from here, no tap — taken up from where the
          // fingers are now, so the pages do not jump by the slop.
          p.engaged = true;
          taps.current.spoil();
          p.start = { ...p.start, distance, mid, scroll: [element.scrollLeft, element.scrollTop] };
        }
        p.zoom = pinchZoom(p.start, distance, MAX_ZOOM);
        p.mid = mid;
        p.distance = distance;
        if (!p.shown && p.zoom === p.start.zoom) {
          // A plain two-finger drag: the zoom stays, so scroll.
          const [left, top] = pinchScroll(p.start, p.layout, p.zoom, mid);
          element.scrollLeft = left;
          element.scrollTop = top;
          return;
        }
        // What was under the fingers stays under them, and follows them: the
        // pages' box scaled — no layout, no render — until the pinch ends or
        // rests.
        const box = pagesBox.current;
        if (!box) return;
        const { scale, x, y } = pinchTransform(p.start, p.layout, p.zoom, mid, [element.scrollLeft, element.scrollTop]);
        box.style.transformOrigin = "0 0";
        box.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
        p.shown = true;
        window.clearTimeout(p.rest);
        p.rest = window.setTimeout(() => { if (pinch.current === p) settle(); }, PINCH_REST_MS);
        return;
      }
      if (gesture.current && (fingerDrawsRef.current || holdsNote()) && event.cancelable) event.preventDefault();
    };
    const onTouchEnd = (event: TouchEvent) => {
      for (const touch of event.changedTouches) {
        if (event.type === "touchcancel") { taps.current.cancel(touch.identifier); continue; }
        // Only while marking, and never with a pen down.
        const action = taps.current.up(touch.identifier, event.timeStamp);
        if (action && markingRef.current && !penDown.current) tapAction.current(action);
      }
      // No finger left: a pointerup that never came (a page unmounted under
      // the finger) must not count as a finger still down — the next stroke
      // would read as a second finger and become a pinch.
      if (event.touches.length === 0) touches.current.clear();
      if (event.touches.length < 2) endPinch();
      // A third finger lifted: the two left pinch from here.
      else if (event.touches.length === 2) startPinch(event);
    };
    element.addEventListener("touchstart", onTouchStart, { passive: false });
    element.addEventListener("touchmove", onTouchMove, { passive: false });
    element.addEventListener("touchend", onTouchEnd);
    element.addEventListener("touchcancel", onTouchEnd);
    return () => {
      window.clearTimeout(pinch.current?.rest);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("touchend", onTouchEnd);
      element.removeEventListener("touchcancel", onTouchEnd);
    };
  }, []);
  // --- Drawing ---------------------------------------------------------------
  const pageSize = (n: number): Size | null => sizes?.[n - 1] ?? null;
  const toPage = (n: number, canvas: HTMLCanvasElement, clientX: number, clientY: number): [number, number] => {
    const size = pageSize(n)!;
    return pagePoint(canvas.getBoundingClientRect(), size, cssWidth / size[0], clientX, clientY);
  };
  const unitsPerPixel = (n: number, canvas: HTMLCanvasElement) => pageSize(n)![0] / (canvas.getBoundingClientRect().width || cssWidth);

  /** Keeps `mark` on page `n` — `false` when it could not be. */
  const add = (n: number, mark: Mark): boolean => {
    const size = pageSize(n);
    if (!size) return false;
    if (!canAdd(history.present, n, mark)) { setLimitHit(true); return false; }
    setLimitHit(false);
    setHistory((now) => commit(now, addMark(now.present, n, size, mark)));
    return true;
  };
  /** Marks made together — one drag's text marks — as one undo step. */
  const addAll = (n: number, marks: readonly Mark[]) => {
    const size = pageSize(n);
    if (!size || !marks.length) return;
    if (!canAddAll(history.present, n, marks)) { setLimitHit(true); return; }
    setLimitHit(false);
    setHistory((now) => commit(now, addMarks(now.present, n, size, marks)));
  };
  /** Undo, redo and the Clear rows act on the layer as it stands: not while a
   * Submit goes out, a note is open (its Add finds its mark in the layer), or a
   * gesture is under way — an undo then would pull the marks out from under it. */
  const canStep = sending === null && note === null && scratch === null && preview === null && area === null && loop === null;
  /** The same, read when the tap lands (a gesture a pen began is a ref). */
  const stepNow = () => canStep && !gesture.current && !penDown.current;
  /** What the next undo takes back and the next redo puts again, from the two
   * snapshots (`describeStep`): nothing is stored with a step. */
  const undoInfo = useMemo(() => (history.past.length ? describeStep(history.past[history.past.length - 1], history.present) : null), [history.past, history.present]);
  const redoInfo = useMemo(() => (history.future.length ? describeStep(history.present, history.future[0]) : null), [history.future, history.present]);
  const narrow = useNarrow(NARROW_PX);
  /** The selection while it holds (`selection`) and the select tool — or the
   * note tool, for a note — is armed. */
  const selected = (tool === "select" || tool === "text") && selection && selection.layer === history.present ? selection : null;
  /** A change to the selected marks, one undo step; the selection follows
   * its marks into the layer the change leaves. */
  const changeSelected = (next: Layer) => {
    if (!selected || next === history.present) return;
    setHistory((now) => commit(now, next));
    setSelection({ ...selected, layer: next });
  };
  // --- The stroke in flight (`stroke.ts`, `wetInk.ts`) ----------------------
  /** One pointer sample for the stroke builder: page units on page `n`
   * (`box`: its layer canvas's place now), the device's raw pressure, the
   * event's time. */
  const sampleOf = (n: number, box: DOMRect, sample: Pick<PointerEvent, "clientX" | "clientY" | "pressure" | "timeStamp" | "pointerType">): InkSample => {
    const size = pageSize(n)!;
    const [x, y] = pagePoint(box, size, cssWidth / size[0], sample.clientX, sample.clientY);
    return { x, y, pressure: sample.pressure, t: sample.timeStamp, stylus: sample.pointerType === "pen" };
  };
  /** Gives the wet canvas back: cleared and sized 0 × 0. */
  const dropWet = useCallback(() => {
    const held = wet.current;
    if (!held) return;
    wet.current = null;
    held.ink.drop();
    held.canvas.width = 0;
    held.canvas.height = 0;
  }, []);
  /** A page's wet canvas mounts or goes (it left the pages kept alive). */
  const registerWet = useCallback((n: number, canvas: HTMLCanvasElement | null) => {
    if (canvas) { wetCanvases.current.set(n, canvas); return; }
    const gone = wetCanvases.current.get(n);
    wetCanvases.current.delete(n);
    if (gone && wet.current?.canvas === gone) dropWet();
  }, [dropWet]);
  useEffect(() => { if (!marking) dropWet(); }, [marking, dropWet]);
  useEffect(() => dropWet, [dropWet]);
  /** A page's layer canvas size in pixels, as `LayerCanvas` gives it marks. */
  const layerPixels = (size: Size): [number, number] => [pixelWidth, Math.max(1, Math.round(pixelWidth * size[1] / size[0]))];
  /** Page `n`'s wet ink: its wet canvas sized as its layer canvas — the same
   * pixels, so nothing shifts when the stroke moves over at lift — and the
   * one sized: a stroke on another page gives the last page's back first.
   * `null` where there is no canvas or no 2D context (a test's). */
  const wetFor = (n: number): WetInk | null => {
    const layerCanvas = overlays.current.get(n);
    const canvas = wetCanvases.current.get(n);
    const size = pageSize(n);
    if (!layerCanvas || !canvas || !size) return null;
    // The pixels the page's layer has when it holds marks — it holds none
    // (0 × 0) until this stroke lands.
    const [pixelsW, pixelsH] = layerPixels(size);
    let held = wet.current;
    if (held && held.canvas !== canvas) { dropWet(); held = null; }
    if (held && (canvas.width !== pixelsW || canvas.height !== pixelsH)) {
      // The page was drawn sharper since: sized afresh, which wipes it.
      held.ink.drop();
      wet.current = held = null;
    }
    if (!held) {
      if (canvas.width !== pixelsW) canvas.width = pixelsW;
      if (canvas.height !== pixelsH) canvas.height = pixelsH;
      // No `desynchronized` hint: Chrome on Android shows such a canvas as an
      // opaque overlay, black wherever it is transparent (`wetInk.ts`).
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      held = { n, canvas, ink: new WetInk(ctx) };
      wet.current = held;
    }
    held.ink.setTransform(canvas.width / size[0]);
    return held.ink;
  };
  /** Shows the stroke in flight up to the pen's tip (and past it, through
   * the browser's predicted samples): its snapped shape once held, else its
   * points as the highlighter's Straight lines keeps them. */
  const showWet = (g: Extract<Gesture, { kind: "ink" }>, predicted: readonly InkSample[] = []) => {
    wetFor(g.n)?.show(g.snapped ?? shaped({ ...g.mark, points: g.builder.preview(predicted) }));
  };
  const clearWet = () => wet.current?.ink.clear();
  /** A stroke lifted: kept, and drawn onto its page's layer canvas at once —
   * the drawing the layer's own repaint gives it, which may come a frame
   * later — then the wet canvas wiped, all in this one task: no frame shows
   * the stroke twice (a highlighter would darken) or not at all. A stroke
   * that could not be kept (`limitHit`) just goes. */
  const commitInk = (n: number, mark: InkMark) => {
    if (add(n, mark)) {
      const canvas = overlays.current.get(n);
      const size = pageSize(n);
      if (canvas && size) {
        // A page with no marks had no pixels: they come with its first.
        const [w, h] = layerPixels(size);
        const empty = canvas.width === 0;
        if (empty) { canvas.width = w; canvas.height = h; }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.save();
          ctx.scale(canvas.width / size[0], canvas.width / size[0]);
          drawMark(ctx, mark);
          ctx.restore();
          // The canvas shows the page plus this mark: the repaint the commit
          // brings finds nothing to draw.
          const was = shownOn.get(canvas);
          const page = history.present.pages[n]?.marks ?? [];
          const sentPage = showSent ? history.present.sent?.pages[n] : undefined;
          if (was ? sameMarks(was.marks, page) && was.sent === sentPage && was.w === canvas.width && was.h === canvas.height : empty && !page.length && !sentPage) {
            shownOn.set(canvas, { marks: [...page, mark], sent: sentPage, w: canvas.width, h: canvas.height });
          } else shownOn.delete(canvas);
        }
      }
    }
    clearWet();
  };
  // --- The eraser's ring ---------------------------------------------------
  /** The eraser's reach drawn around where it rubs — moved straight in the
   * DOM, no render per move. Placed in the scroller's content, so it rides
   * along with a scroll. */
  const showRing = (clientX: number, clientY: number) => {
    const element = ring.current;
    const box = scroller.current;
    if (!element || !box) return;
    const rect = box.getBoundingClientRect();
    const reach = eraserPx(ERASE_PX, pen.eraser);
    element.style.width = element.style.height = `${2 * reach}px`;
    element.style.transform = `translate(${clientX - rect.left + box.scrollLeft - reach}px, ${clientY - rect.top + box.scrollTop - reach}px)`;
    element.hidden = false;
  };
  const hideRing = () => { if (ring.current) ring.current.hidden = true; };
  /** The gesture in hand given up — a second finger came for a pinch. */
  const abandonGesture = () => {
    const abandoned = gesture.current;
    gesture.current = null;
    penDown.current = false;
    window.clearTimeout(snapTimer.current);
    clearWet();
    hideRing();
    setPreview(null);
    scratchRef.current = null;
    setScratch(null);
    if (abandoned) overlayRedraw(abandoned.n);
  };
  /** The tool armed before the eraser — what Eraser returns gives back. */
  const lastTool = useRef(pen.tool);
  useEffect(() => {
    if (pen.tool === "eraser" && lastTool.current !== "eraser") beforeEraser.current = lastTool.current;
    lastTool.current = pen.tool;
  }, [pen.tool]);
  /** An erasing gesture lifted: with Eraser returns on, the tool before it —
   * only one this layer has (Annotate and Black out keep the eraser armed
   * before them, but not a pen). */
  const eraserLifted = () => {
    const before = beforeEraser.current;
    setPen((was) => afterErase(was, before && ownTools && !ownTools.includes(before) ? null : before));
  };
  /** A two- or three-finger double tap: undo or redo, and a word saying so.
   * Not under an open note — its Add replaces a mark by its place in the
   * layer, which an undo would shift — nor in the middle of a gesture. */
  /** One undo or redo, by a button, two fingers or a key: the step is said
   * (a toast that, tapped, goes to the page it was on), the page is shown
   * when it is off screen, and marks an undo brought back are selected while
   * the select tool is armed. */
  const stepHistory = (action: TapAction) => {
    if (!stepNow()) return;
    const target = action === "undo" ? history.past[history.past.length - 1] : history.future[0];
    if (!target) return;
    const info = action === "undo" ? undoInfo : redoInfo;
    // The marks only the layer being stepped to holds.
    const came = describeStep(history.present, target)?.added ?? [];
    setHistory(action === "undo" ? undo : redo);
    if (tool === "select" && came.length) {
      const page = came[0].page;
      setSelection({ n: page, indices: came.filter((mark) => mark.page === page).map((mark) => mark.index), layer: target });
    }
    const page = info?.pages[0];
    setToast({ action, at: Date.now(), ...(info ? { text: (action === "undo" ? undoWords : redoWords)(info, t, true), page } : {}) });
    const place = page ? places[page - 1] : undefined;
    if (place && (place.top + place.height < scrollTop || place.top > scrollTop + viewHeight)) jumpTo(Math.max(0, place.top - GAP));
  };
  tapAction.current = stepHistory;
  /** How the eraser takes marks (`EraseOptions`): whole strokes unless it
   * rubs (Partial); the area mode's stylus end takes whole strokes too. */
  const eraseHow = () => ({ sent: showSent, whole: pen.eraser !== "partial", highlights: pen.eraseHighlights });
  /** A highlighter stroke with Straight lines on, as shown and kept. */
  const straight = tool === "highlight" && pen.straight;
  const shaped = (mark: InkMark): InkMark => (straight ? straightenStroke(mark) : mark);
  /** Waits for the stroke to rest `SNAP_HOLD_MS` where it is now; then its
   * shape (`snapStroke`) is previewed, and taken if it lifts there. */
  const armSnap = (g: Extract<Gesture, { kind: "ink" }>) => {
    window.clearTimeout(snapTimer.current);
    if (!pen.snap || straight) return;
    snapTimer.current = window.setTimeout(() => {
      const size = pageSize(g.n);
      if (gesture.current !== g || !size) return;
      // Snapped once from the stroke as it would be kept — never through
      // `finishStroke` again, which would take a corner's doubled point.
      const snapped = snapStroke(finishStroke({ ...g.mark, points: g.builder.finish() }, size), size);
      if (!snapped) return;
      g.snapped = snapped;
      // Shown until the pen moves on, or taken if it lifts here.
      wetFor(g.n)?.show(snapped);
    }, SNAP_HOLD_MS);
  };
  /** What a text-mark drag makes over the page's words — none on a page
   * whose text is not known (yet) or that has none. */
  const textMarksOf = (g: Extract<Gesture, { kind: "textmark" }>, size: Size) => {
    const marks = textMarks(pageRuns[g.n] ?? [], g.start, g.end, textMark, color, strokeWidth(size[0], { size: pen.size, style: "pen" }));
    return redacting ? redactWords(marks, size) : marks;
  };
  /** The selected marks' boxes together, page units — `null` for none. */
  const selectionBox = (page: PageLayer | undefined, indices: readonly number[]): [number, number, number, number] | null => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of indices) {
      const mark = page?.marks[i];
      if (!mark) continue;
      // A note's box is what it draws, measured — not `textBox`'s estimate.
      const [x, y, w, h] = mark.kind === "text" ? noteOutline(mark) : markBox(mark);
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
    }
    return x0 <= x1 ? [x0, y0, x1 - x0, y1 - y0] : null;
  };

  const onPointerDown = (n: number, event: ReactPointerEvent<HTMLCanvasElement>) => {
    const size = pageSize(n);
    if (!size || sending || !loaded) return;
    if (!marking) {
      // The pen marks without a Mark up tap first, as in the phone's own
      // Markup and Notes; the stroke it began is kept.
      if (event.pointerType !== "pen") return;
      // The pen opens the layer that has marks waiting — the agent's, else
      // Remarks', else Black out's — never a new stroke on the wrong one.
      const waiting = isEmpty(history.present) ? (pending.remarks && canAnnotate ? "remarks" : pending.redact && canRedactPdf ? "redact" : null) : null;
      if (waiting) { switchLayer(waiting); return; }
      if (!canMark) return;
      markingRef.current = true;
      setMarking(true);
    }
    setPopover(null);
    // A tap outside the open note saves it, and does no more.
    if (note) { saveNote(note.text); return; }
    if (event.pointerType === "pen") {
      penDown.current = true;
      if (penMode === "none") { setPenMode("pen"); rememberPenMode("pen"); }
    } else if (event.pointerType === "touch") {
      // A touch wider than a fingertip — or, strict, one just after the pen
      // lifted — is a resting palm (`palmRejects`): ignored whole.
      if (palmRejects(pen.palm, { width: event.width || 0, height: event.height || 0 }, Date.now() - penUpAt.current)) return;
      touches.current.add(event.pointerId);
      // A resting palm while the pen writes; a second finger is a pinch.
      if (penDown.current) return;
      if (touches.current.size > 1) {
        // The stroke a first finger began gives way to the pinch.
        abandonGesture();
        return;
      }
      // Where only the pen draws, a finger still taps and drags notes, and
      // selects and moves marks; one that turns out to scroll is cancelled
      // by the browser.
      if (!fingerDrawsRef.current && tool !== "text" && tool !== "select") return;
    }
    const canvas = event.currentTarget;
    canvas.setPointerCapture?.(event.pointerId);
    const at = toPage(n, canvas, event.clientX, event.clientY);
    if (tool === "eraser" && pen.eraser === "area" && !stylusErases(event)) {
      gesture.current = { kind: "area", n, pointerId: event.pointerId, start: at, end: at };
      setArea({ n, rect: [at[0], at[1], at[0], at[1]] });
    } else if (tool === "eraser" || stylusErases(event)) {
      gesture.current = { kind: "erase", n, pointerId: event.pointerId, last: at };
      scratchRef.current = eraseAt(history.present, n, at[0], at[1], eraserPx(ERASE_PX, pen.eraser) * unitsPerPixel(n, canvas), eraseHow());
      setScratch(scratchRef.current);
      showRing(event.clientX, event.clientY);
    } else if (tool === "ink" || tool === "highlight") {
      // Every ink style alike — plain, marker, dashed, arrow: its points from
      // the stroke builder, the stroke in flight on the wet canvas, no render.
      const style = inkStyle({ tool, style: pen.style });
      const mark: InkMark = { kind: "ink", color, width: strokeWidth(size[0], { size: pen.size, style }), points: [] };
      if (style !== "pen") mark.style = style;
      const builder = new StrokeBuilder({ style, tip: pen.tip, curve: pen.pressure, unit: unitsPerPixel(n, canvas) });
      builder.add(sampleOf(n, canvas.getBoundingClientRect(), event.nativeEvent));
      const g: Gesture = { kind: "ink", n, pointerId: event.pointerId, mark, builder, at: [event.clientX, event.clientY], hold: [event.clientX, event.clientY], snapped: null };
      gesture.current = g;
      armSnap(g);
      showWet(g);
    } else if (tool === "box") {
      gesture.current = { kind: "box", n, pointerId: event.pointerId, start: at, end: at };
    } else if (tool === "textmark") {
      gesture.current = { kind: "textmark", n, pointerId: event.pointerId, start: at, end: at };
    } else if (tool === "stamp") {
      const mark: StampMark = { kind: "stamp", color, at: [round(at[0]), round(at[1])], size: stampSize(size[0]), symbol: pen.stamp };
      gesture.current = { kind: "stamp", n, pointerId: event.pointerId, mark };
      setPreview({ n, marks: [mark] });
    } else if (tool === "select") {
      // A press on a selected mark, or inside the selection, moves it; on
      // another mark, picks that one to move; elsewhere, draws a rectangle.
      const page = history.present.pages[n];
      // The first of the marks under the finger, in pick order (`marksAt`).
      const hit = marksAt(page, at[0], at[1], SELECT_PX * unitsPerPixel(n, canvas))[0] ?? -1;
      const box = selected?.n === n ? selectionBox(page, selected.indices) : null;
      const inside = box !== null && at[0] >= box[0] && at[0] <= box[0] + box[2] && at[1] >= box[1] && at[1] <= box[1] + box[3];
      const move = selected?.n === n && (inside || selected.indices.includes(hit)) ? selected.indices : hit >= 0 ? [hit] : null;
      if (move && move !== selected?.indices) setSelection({ n, indices: move, layer: history.present });
      // A second tap on the one note selected edits it.
      const again = hit >= 0 && selected?.n === n && selected.indices.length === 1 && selected.indices[0] === hit && page?.marks[hit]?.kind === "text";
      gesture.current = {
        kind: "select", n, pointerId: event.pointerId, start: at, end: at, clientX: event.clientX, clientY: event.clientY, move, moved: false,
        loop: !move && pen.lasso === "free" ? [at] : null, again,
      };
    } else {
      // A finger's reach: a note is grabbed a little beside its text too.
      const index = noteAt(history.present.pages[n], at[0], at[1], SELECT_PX * unitsPerPixel(n, canvas));
      const grabbed = index >= 0 ? (history.present.pages[n].marks[index] as TextMark) : null;
      const again = index >= 0 && selected?.n === n && selected.indices.length === 1 && selected.indices[0] === index;
      if (index >= 0 && !again) setSelection({ n, indices: [index], layer: history.present });
      gesture.current = {
        kind: "text", n, pointerId: event.pointerId, start: at, clientX: event.clientX, clientY: event.clientY,
        index, grab: grabbed ? [at[0] - grabbed.at[0], at[1] - grabbed.at[1]] : [0, 0], moved: false, again,
      };
    }
  };

  const overlayRedraw = (n: number) => {
    // Blackouts are no canvas marks (`redactBoxes`).
    if (redacting) return;
    const canvas = overlays.current.get(n);
    const size = pageSize(n);
    const ctx = canvas?.getContext("2d");
    if (!canvas || !size || !ctx || canvas.width === 0) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paintLayer(ctx, history.present.pages[n], showSent ? history.present.sent?.pages[n] : undefined, canvas.width / size[0]);
    shownOn.delete(canvas);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    const canvas = event.currentTarget;
    if (g.kind === "ink") {
      // Every sample the browser had since the last event — a stylus gives
      // several per frame — and, for the show only, where it expects the pen
      // next (both feature-tested: Safari has no predicted events).
      const native = event.nativeEvent;
      const box = canvas.getBoundingClientRect();
      const samples = typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
      for (const sample of samples.length ? samples : [native]) g.builder.add(sampleOf(g.n, box, sample));
      g.at = [event.clientX, event.clientY];
      // Moved on from where it rested: no shape, and the wait starts afresh.
      if (Math.hypot(event.clientX - g.hold[0], event.clientY - g.hold[1]) > SNAP_SLOP_PX) {
        g.hold = [event.clientX, event.clientY];
        g.snapped = null;
        armSnap(g);
      }
      const predicted = typeof native.getPredictedEvents === "function" ? native.getPredictedEvents() : [];
      showWet(g, predicted.map((sample) => sampleOf(g.n, box, sample)));
    } else if (g.kind === "area") {
      g.end = toPage(g.n, canvas, event.clientX, event.clientY);
      setArea({ n: g.n, rect: [Math.min(g.start[0], g.end[0]), Math.min(g.start[1], g.end[1]), Math.max(g.start[0], g.end[0]), Math.max(g.start[1], g.end[1])] });
    } else if (g.kind === "box") {
      g.end = toPage(g.n, canvas, event.clientX, event.clientY);
      setPreview({ n: g.n, marks: [boxBetween(g.start, g.end, color)] });
    } else if (g.kind === "textmark") {
      const size = pageSize(g.n);
      g.end = toPage(g.n, canvas, event.clientX, event.clientY);
      if (size) setPreview({ n: g.n, marks: textMarksOf(g, size) });
    } else if (g.kind === "stamp") {
      const at = toPage(g.n, canvas, event.clientX, event.clientY);
      g.mark = { ...g.mark, at: [round(at[0]), round(at[1])] };
      setPreview({ n: g.n, marks: [g.mark] });
    } else if (g.kind === "select") {
      if (!g.moved && Math.hypot(event.clientX - g.clientX, event.clientY - g.clientY) < DRAG_SLOP) return;
      g.moved = true;
      g.end = toPage(g.n, canvas, event.clientX, event.clientY);
      if (g.move) {
        scratchRef.current = moveMarks(history.present, g.n, g.move, g.end[0] - g.start[0], g.end[1] - g.start[1]);
        setScratch(scratchRef.current);
      } else if (g.loop) {
        g.loop.push(g.end);
        setLoop({ n: g.n, points: g.loop.slice() });
      } else {
        setArea({ n: g.n, rect: [Math.min(g.start[0], g.end[0]), Math.min(g.start[1], g.end[1]), Math.max(g.start[0], g.end[0]), Math.max(g.start[1], g.end[1])], select: true });
      }
    } else if (g.kind === "erase") {
      const at = toPage(g.n, canvas, event.clientX, event.clientY);
      scratchRef.current = eraseAlong(scratchRef.current ?? history.present, g.n, g.last, at, eraserPx(ERASE_PX, pen.eraser) * unitsPerPixel(g.n, canvas), eraseHow());
      g.last = at;
      setScratch(scratchRef.current);
      showRing(event.clientX, event.clientY);
    } else if (g.kind === "text" && g.index >= 0) {
      if (!g.moved && Math.hypot(event.clientX - g.clientX, event.clientY - g.clientY) < DRAG_SLOP) return;
      g.moved = true;
      const size = pageSize(g.n);
      const grabbed = history.present.pages[g.n]?.marks[g.index];
      if (!size || grabbed?.kind !== "text") return;
      const at = toPage(g.n, canvas, event.clientX, event.clientY);
      scratchRef.current = replaceMark(history.present, g.n, g.index, moveNote(grabbed, [at[0] - g.grab[0], at[1] - g.grab[1]], size));
      setScratch(scratchRef.current);
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.pointerType === "pen") { penDown.current = false; penUpAt.current = Date.now(); }
    if (event.pointerType === "touch") touches.current.delete(event.pointerId);
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    gesture.current = null;
    window.clearTimeout(snapTimer.current);
    hideRing();
    const size = pageSize(g.n);
    if (!size) { clearWet(); return; }
    if (event.type === "pointercancel" && g.kind !== "erase") {
      // A gesture the browser took over (a scroll) is not a mark, nor a move.
      clearWet();
      setPreview(null);
      setArea(null);
      setLoop(null);
      if (g.kind === "text" || g.kind === "select") { scratchRef.current = null; setScratch(null); }
      overlayRedraw(g.n);
      return;
    }
    if (g.kind === "ink") {
      // The lift's own place, where the pen got there after the last move.
      if (event.clientX !== g.at[0] || event.clientY !== g.at[1]) g.builder.add(sampleOf(g.n, event.currentTarget.getBoundingClientRect(), event.nativeEvent));
      // Lifted where it rested: the shape it snapped to.
      commitInk(g.n, g.snapped ?? shaped(finishStroke({ ...g.mark, points: g.builder.finish() }, size)));
    } else if (g.kind === "textmark") {
      setPreview(null);
      addAll(g.n, textMarksOf(g, size));
    } else if (g.kind === "stamp") {
      setPreview(null);
      add(g.n, g.mark);
    } else if (g.kind === "select") {
      if (g.move && g.moved) {
        const moved = scratchRef.current;
        scratchRef.current = null;
        setScratch(null);
        if (moved && moved !== history.present) {
          setHistory((now) => commit(now, moved));
          setSelection({ n: g.n, indices: g.move, layer: moved });
        }
      } else if (g.move && g.again) {
        const mark = history.present.pages[g.n]?.marks[g.move[0]];
        if (mark?.kind === "text") openNote(g.n, mark);
      } else if (!g.move && g.moved) {
        setArea(null);
        setLoop(null);
        const picked = g.loop
          ? marksInLoop(history.present.pages[g.n], g.loop)
          : marksIn(history.present.pages[g.n], [g.start[0], g.start[1], g.end[0], g.end[1]]);
        setSelection(picked.length ? { n: g.n, indices: picked, layer: history.present } : null);
      } else if (!g.move) {
        // A tap on no mark lets the selection go.
        setSelection(null);
      } else {
        pickAgain(g, event.currentTarget, event.clientX, event.clientY);
      }
    } else if (g.kind === "area") {
      setArea(null);
      const next = eraseRect(history.present, g.n, g.start, g.end, { sent: showSent, highlights: pen.eraseHighlights });
      if (next !== history.present) setHistory((now) => commit(now, next));
      eraserLifted();
    } else if (g.kind === "box") {
      setPreview(null);
      const box = boxBetween(g.start, g.end, color);
      if (box.rect[2] >= 2 && box.rect[3] >= 2) add(g.n, box);
    } else if (g.kind === "erase") {
      const erased = scratchRef.current;
      scratchRef.current = null;
      setScratch(null);
      if (erased) setHistory((now) => commit(now, erased));
      eraserLifted();
    } else if (g.moved) {
      const moved = scratchRef.current;
      scratchRef.current = null;
      setScratch(null);
      if (moved) {
        setHistory((now) => commit(now, moved));
        // The moved note stays selected, in the layer the move leaves.
        if (g.index >= 0) setSelection({ n: g.n, indices: [g.index], layer: moved });
      }
    } else if (Math.hypot(event.clientX - g.clientX, event.clientY - g.clientY) < 12) {
      // A tap on a note: it is selected (at the press); tapped again, edited.
      // On bare page: a selection lets go first, else a new note starts there.
      const existing = g.index >= 0 ? (history.present.pages[g.n].marks[g.index] as TextMark) : null;
      if (existing) { if (g.again) openNote(g.n, existing); }
      else if (selected) setSelection(null);
      else setNote({ n: g.n, at: [round(g.start[0]), round(g.start[1])], mark: null, text: "", color, size: noteSize(size[0]) });
    }
  };
  const handlers = { onPointerDown, onPointerMove, onPointerUp };

  const startResize = (n: number, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!selected || selected.n !== n || !stepNow()) return;
    const canvas = overlays.current.get(n);
    const box = selectionBox(history.present.pages[n], selected.indices);
    if (!canvas || !box) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    resizing.current = { n, pointerId: event.pointerId, indices: selected.indices, origin: [box[0], box[1]], d0: [box[2], box[3]], base: history.present };
  };
  const moveResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const r = resizing.current;
    const canvas = r && overlays.current.get(r.n);
    if (!r || !canvas || r.pointerId !== event.pointerId) return;
    const at = toPage(r.n, canvas, event.clientX, event.clientY);
    // How far along the diagonal the handle has been pulled, from the corner.
    const factor = ((at[0] - r.origin[0]) * r.d0[0] + (at[1] - r.origin[1]) * r.d0[1]) / (r.d0[0] * r.d0[0] + r.d0[1] * r.d0[1]);
    const next = resizeMarks(r.base, r.n, r.indices, r.origin, factor);
    // Refused (off the page, no change): the last size that fit stays.
    if (next !== r.base) { scratchRef.current = next; setScratch(next); }
  };
  const endResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const r = resizing.current;
    if (!r || r.pointerId !== event.pointerId) return;
    resizing.current = null;
    const next = scratchRef.current;
    scratchRef.current = null;
    setScratch(null);
    if (next && event.type !== "pointercancel") {
      setHistory((now) => commit(now, next));
      setSelection({ n: r.n, indices: r.indices, layer: next });
    }
  };
  /** An unmoved tap on marks: the first of those under the finger is picked;
   * the same spot again steps to the mark beneath it; a quick second tap
   * picks the whole handwritten remark (`remarkAround`). */
  const lastPick = useRef<{ n: number; layer: Layer; x: number; y: number; at: number; picked: number } | null>(null);
  const pickAgain = (g: Extract<Gesture, { kind: "select" }>, canvas: HTMLCanvasElement, x: number, y: number) => {
    const page = history.present.pages[g.n];
    const list = marksAt(page, g.start[0], g.start[1], SELECT_PX * unitsPerPixel(g.n, canvas));
    if (!list.length) return;
    const last = lastPick.current;
    const now = Date.now();
    const same = !!last && last.n === g.n && last.layer === history.present && Math.hypot(x - last.x, y - last.y) <= PICK_SAME_PX && list.includes(last.picked);
    let picked = list[0];
    let indices: number[];
    if (same && now - last.at <= DOUBLE_TAP_MS) {
      picked = last.picked;
      indices = remarkAround(page, picked);
    } else {
      if (same) picked = list[(list.indexOf(last.picked) + 1) % list.length];
      indices = [picked];
    }
    lastPick.current = { n: g.n, layer: history.present, x, y, at: now, picked };
    setSelection({ n: g.n, indices, layer: history.present });
  };
  /** Opens the editor on a note that is there. */
  const openNote = (n: number, mark: TextMark) =>
    setNote({ n, at: mark.at, mark, text: mark.text, color: mark.color, size: mark.size });
  /** `text` null deletes the note being edited. Gives the layer it leaves. The
   * note stays selected (a note just typed too), as the note tool leaves it. */
  const saveNote = (text: string | null): Layer => {
    const draft = note;
    setNote(null);
    if (!draft) return history.present;
    // Every control character but the line break — the desktop refuses them.
    const clean = cleanNote(text);
    const mark: TextMark | null = clean ? { kind: "text", color: draft.color, at: draft.at, size: draft.size, text: clean } : null;
    if (draft.mark) {
      // Found by the mark itself: where it stands in the layer may have moved.
      const index = history.present.pages[draft.n]?.marks.indexOf(draft.mark) ?? -1;
      if (index < 0) return history.present;
      // Nothing changed: no undo step.
      if (mark && mark.text === draft.mark.text && mark.color === draft.mark.color && mark.size === draft.mark.size) {
        setSelection({ n: draft.n, indices: [index], layer: history.present });
        return history.present;
      }
      if (mark && !canReplace(history.present, draft.n, index, mark)) { setLimitHit(true); return history.present; }
      const next = replaceMark(history.present, draft.n, index, mark);
      setHistory((now) => commit(now, next));
      setSelection(mark ? { n: draft.n, indices: [index], layer: next } : null);
      return next;
    }
    if (!mark) return history.present;
    const size = pageSize(draft.n);
    if (!size || !canAdd(history.present, draft.n, mark)) { if (size) setLimitHit(true); return history.present; }
    setLimitHit(false);
    const next = addMark(history.present, draft.n, size, mark);
    setHistory((now) => commit(now, next));
    setSelection({ n: draft.n, indices: [next.pages[draft.n].marks.length - 1], layer: next });
    return next;
  };

  /** Switches between the agent's marks, Annotate's remarks and Black out's
   * areas: the layer in hand is let go at once and the other one read (the load effect, on the
   * new key) — never saved under the other's key in between. */
  const switchLayer = (next: LayerMode) => {
    gesture.current = null;
    penDown.current = false;
    touches.current.clear();
    dropWet();
    hideRing();
    setPreview(null);
    setPopover(null);
    setNote(null);
    setSelection(null);
    setScratch(null);
    setSendFailure(null);
    setLoaded(false);
    setHistory(startHistory());
    setCopy(null);
    setMode(next);
    setMarking(true);
    // It arms a tool its layer has: a pen or stamp would make no remark.
    const tools = next === "redact" ? REDACT_TOOLBAR : next === "remarks" ? REMARK_TOOLBAR : null;
    if (tools) setPen((was) => (tools.includes(was.tool) ? was : { ...was, tool: "textmark" }));
  };

  /** Done: a note still open is kept, as the phone's own Markup keeps it. */
  /** The layer in hand, if it is the reader's own, holds marks that are not
   * where they were meant to go: Remarks not saved into the PDF, Black out
   * areas no copy was made of. Mark up keeps its marks quietly. */
  const unsavedIn = (now: Layer): boolean => {
    if (annotating) return markedPages(now).some((n) => !isPdf || !sizes || n <= sizes.length);
    if (redacting) return redactPages(now, sizes?.length ?? 0).length > 0 && copy?.layer !== now;
    return false;
  };
  const [leaving, setLeaving] = useState(false);
  /** `close`: the head's ✕ while marking — the marks are kept as Done keeps
   * them, and the viewer closes rather than going back to reading. */
  const done = (leave = false, close = false) => {
    gesture.current = null;
    // A pen that went up unseen (its pointerup lost) is not still down.
    penDown.current = false;
    dropWet();
    hideRing();
    setPreview(null);
    setPopover(null);
    const next = note ? saveNote(note.text) : history.present;
    if (own) {
      // Done with remarks not saved, or areas with no copy: asks first.
      if (!leave && unsavedIn(next)) { setLeaving(true); return; }
      // The note lands in the remarks layer before the agent's is read back.
      if (note && loaded) void persist(key, next, next === history.present ? history.past : [...history.past, history.present]);
      switchLayer("agent");
      setMarking(false);
      if (close) onClose();
      return;
    }
    const sync = syncRef.current;
    // The open note lands in the object (the save effect would run too late
    // for a view that goes away).
    if (note && loaded && sync) {
      handed.current = { layer: next, message };
      sync.save({ layer: next, message, fingerprint: objectPrint, kind: kindRef.current });
    }
    if (reading && !close) { setMarking(false); return; }
    // The store's layer: the view goes away before the save effect would run.
    if (note && loaded && legacyPath) { void persist(key, next, next === history.present ? history.past : [...history.past, history.present]).finally(onClose); return; }
    // What waits to be written to the object still goes out after the view
    // (and its queue) went: a disposed queue writes on, unheard (`sync.ts`).
    onClose();
  };
  /** The sheet's choice on Done with marks not saved: save them where they
   * were meant to go (the view stays), keep them for later, or throw them away. */
  const leave = async (choice: string) => {
    setLeaving(false);
    if (choice === "save") {
      if (redacting) void makeCopy();
      else void saveToPdf();
    } else if (choice === "keep") {
      done(true);
    } else if (choice === "discard") {
      // Whatever a save was still writing lands first; then the record goes.
      await saving.current;
      await clearLayer(key);
      handled.current = { key, layer: EMPTY_LAYER, past: [], fingerprint };
      setCopy(null);
      done(true);
    }
  };
  // Back is Done, which keeps an open note; a reader not marking closes.
  /** The one thing on top, closed: a sheet (`sheets`, for Escape — Back's own
   * layers are the sheets', which sit above this view's), then the palette's
   * popover and the agent's panel, then the selection, then the mode. */
  const closeTop = (sheets: boolean) => {
    if (sheets && leaving) setLeaving(false);
    else if (sheets && undoSheet) setUndoSheet(null);
    else if (sheets && messageOpen) setMessageOpen(false);
    else if (sheets && marksOpen) setMarksOpen(false);
    else if (popover) setPopover(null);
    else if (agentOpen && agentTucked) setAgentOpen(false);
    else if (selected && !note) setSelection(null);
    else if (reading && !marking) onClose();
    else done();
  };
  useBackLayer(() => closeTop(false));
  /** Hardware keys while marking (an iPad's keyboard): ⌘/Ctrl+Z undo, ⇧⌘Z or
   * Ctrl+Y redo, Delete the selection, Enter edits a selected note, Escape
   * closes the top thing. Never while the reader types in a note, a comment
   * or the message field. Kept in a ref: the listener is added once. */
  const keyHandler = useRef<(event: KeyboardEvent) => void>(() => {});
  keyHandler.current = (event) => {
    if (!marking || event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']")) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key;
    if (key === "Escape") { event.preventDefault(); closeTop(true); return; }
    // A sheet over the view has the keys: the view behind it stands still.
    if (leaving || undoSheet || messageOpen || marksOpen) return;
    if (mod && !event.altKey && (key === "z" || key === "Z")) { event.preventDefault(); stepHistory(event.shiftKey ? "redo" : "undo"); }
    else if (mod && !event.altKey && (key === "y" || key === "Y")) { event.preventDefault(); stepHistory("redo"); }
    else if ((key === "Delete" || key === "Backspace") && !mod && selected && !note) { event.preventDefault(); deleteSelected(); }
    else if (key === "Enter" && !mod && selected && selected.indices.length === 1 && !note) {
      const mark = history.present.pages[selected.n]?.marks[selected.indices[0]];
      if (mark?.kind === "text") { event.preventDefault(); openNote(selected.n, mark); }
    }
  };
  useEffect(() => {
    // A key keyboard steering swallowed is not this view's too.
    const on = (event: KeyboardEvent) => { if (!event.defaultPrevented) keyHandler.current(event); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // --- Submit ----------------------------------------------------------------
  /** Print in the reader: every page drawn afresh by the frame at paper
   * width — not the pages on screen, which are kept only near the reader —
   * then the browser's own dialog (`print.ts`). The marks are not printed. */
  const print = async () => {
    if (!sizes || printing) return;
    const count = sizes.length;
    setPrintFailure(null);
    if (count > MAX_PRINT_PAGES) { setPrintFailure(t("mobile.outbox.printTooLong", { count: MAX_PRINT_PAGES })); return; }
    const run = ++printRun.current;
    const pictures: string[] = [];
    try {
      for (let n = 1; n <= count; n++) {
        setPrinting({ n, count });
        const shot = await askFrame({ type: "snapshot", id: nextCallId(), n, width: PRINT_WIDTH });
        if (printRun.current !== run) { if (shot?.type === "snapshot") shot.bitmap?.close(); return; }
        if (shot?.type !== "snapshot" || !shot.bitmap) throw new Error("page");
        pictures.push(await bitmapDataUrl(shot.bitmap));
      }
    } catch {
      if (printRun.current === run) setPrintFailure(t("mobile.outbox.printError"));
      return;
    } finally {
      if (printRun.current === run) setPrinting(null);
    }
    if (printRun.current !== run) return;
    await printContent({ pictures }, sentName(file));
  };
  const printable = reading && isPdf && canPrint() && sizes !== null && !failure && !reopening;
  /** The marked pages a Submit carries: a page past the end of the PDF (it
   * shrank on a Reload) keeps its marks, but they are not drawn or sent. */
  const sendable = markedPages(history.present).filter((n) => !isPdf || !sizes || n <= sizes.length);
  /** **Annotate → Save**: the remarks go into the PDF itself; the layer is
   * then cleared and the file loaded again, which draws them. A PDF changed
   * since it was opened is refused — Reload, then save again. */
  const [remarksChanged, setRemarksChanged] = useState(false);
  const saveToPdf = async () => {
    if (!projectFiles || !file.ref || sending !== null || note) return;
    const present = history.present;
    if (!sendable.length) return;
    setSending(t("mobile.remarks.saving"));
    setSendFailure(null);
    setRemarksChanged(false);
    let saved: Awaited<ReturnType<typeof saveRemarks>>;
    try {
      saved = await saveRemarks(projectFiles, file.ref, {
        size: file.size,
        modified: file.modified,
        pages: sendable.map((n) => ({ n, size: present.pages[n].size, marks: present.pages[n].marks })),
      });
    } catch (error) {
      setSending(null);
      const code = error instanceof ApiError ? error.code : "";
      setRemarksChanged(code === "file_changed" || code === "page_missing");
      setSendFailure(t(REMARKS_FAILURES[code] ?? "mobile.remarks.failed.other", { code: code || "network" }));
      return;
    }
    setSending(null);
    // The PDF draws them now: the layer's copy would show them twice.
    setHistory(startHistory());
    void reload(false, { name: saved.name, kind: saved.kind, size: saved.size, modified: saved.modified, ref: saved.token });
  };
  // --- Black out -------------------------------------------------------------
  /** The copy made last, offered while the areas are the ones it was made
   * with: an area added since would look covered and not be. */
  const [copy, setCopy] = useState<{ layer: Layer; file: File; note?: string; alert?: boolean; busy?: boolean } | null>(null);
  const madeCopy = redacting && copy?.layer === history.present ? copy : null;
  const areas = redactPages(history.present, sizes?.length ?? 0);
  const areaCount = areas.reduce((sum, page) => sum + page.rects.length, 0);
  const canRedact = isPdf && reading && sizes !== null && !failure && !reopening;
  const makeCopy = async () => {
    if (sending !== null || !areas.length) return;
    const made = history.present;
    setCopy(null);
    setSendFailure(null);
    setSending(t("mobile.redact.making"));
    const answer = await askFrame({ type: "redact", id: nextCallId(), pages: areas }, REDACT_TIMEOUT);
    setSending(null);
    if (answer?.type !== "redacted" || !("bytes" in answer)) {
      setSendFailure(t(answer?.type === "redacted" && answer.failed === "encrypted" ? "mobile.redact.encrypted" : "mobile.redact.failed"));
      return;
    }
    setCopy({ layer: made, file: new File([answer.bytes], redactedName(stem), { type: "application/pdf" }) });
  };
  const copyRow = (file: File): OutboxFile => ({ name: file.name, kind: file.type, size: file.size, modified: 0 });
  const tellCopy = (file: File, change: { note?: string; alert?: boolean; busy?: boolean }) =>
    setCopy((was) => (was?.file === file ? { ...was, note: undefined, alert: false, busy: false, ...change } : was));
  const shareCopy = async (file: File) => {
    try {
      await navigator.share(shareData([file]));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      tellCopy(file, { note: t("mobile.outbox.shareError"), alert: true });
    }
  };
  const downloadCopy = (file: File) => {
    const href = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = href;
    link.download = file.name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
  };
  const keepCopy = async (file: File) => {
    if (!projectFiles) return;
    tellCopy(file, { busy: true });
    try {
      const landed = await uploadProjectFile(projectFiles, folder, file, file.name);
      tellCopy(file, { note: t("mobile.redact.kept", { name: landed.name }) });
    } catch (error) {
      tellCopy(file, { note: t("mobile.redact.keepFailed", { code: error instanceof ApiError ? error.code : "network" }), alert: true });
    }
  };
  const leftOut = markedPages(history.present).length - sendable.length;
  const reason = (error: unknown) => {
    const code = error instanceof ApiError ? error.code : "";
    return REASON_KEYS[code] ? t(REASON_KEYS[code]) : t("mobile.markup.reason.other", { code: code || "error" });
  };
  /** Sends every marked page. */
  const submit = async () => {
    const present = history.present;
    const marked = sendable;
    if (!marked.length || sending) return;
    setSendFailure(null);
    const fail = (text: string) => {
      setSending(null);
      setSendFailure(text);
    };
    // An offline file's marks stay on the phone; the file opened online
    // has them, to submit from there.
    if (offline) { fail(t("mobile.offline.submitLater")); return; }
    let tabId = givenTabId;
    if (!onSend) {
      if (!newTab) return;
      if (!markupTab.current) {
        setSending(t("mobile.markup.openingTab"));
        try {
          markupTab.current = await openMarkupTab(newTab.projectId, markupTabKey.current);
          setOpenedTab(markupTab.current);
        } catch (error) {
          fail(t("mobile.markup.sendFailed.tab", { reason: reason(error) }));
          return;
        }
      }
      tabId = markupTab.current.id;
    }
    const refs = new Map<number, string>();
    const composed = new Set<number>();
    const anchors = new Map<number, Anchor[]>();
    /** Each sent mark's words on its page now, by page and index, for the
     * ✓ groups' before and after (`SentRound.words`). */
    const words: Record<number, (string | null)[]> = {};
    // The frame draws each page and reads its words while it holds the
    // document; past a failure, the marks go alone.
    let frameUp = isPdf && frameOpen() && sizes !== null && !failure && !reopening;
    /** The frame is asked for a page's picture and its words together (it
     * serves its requests one after the other). */
    const askPage = (n: number) => ({
      shot: askFrame({ type: "snapshot", id: nextCallId(), n, width: LAYER_WIDTH }),
      text: askFrame({ type: "text", id: nextCallId(), page: n }),
    });
    /** The page whose upload is under way while the next page is drawn. */
    let uploading: { n: number; done: Promise<void> } | null = null;
    /** `uploading` finished: `false` after it failed (the failure is shown). */
    const uploaded = async (): Promise<boolean> => {
      const last = uploading;
      uploading = null;
      if (!last) return true;
      try {
        await last.done;
        return true;
      } catch (error) {
        fail(t("mobile.markup.sendFailed.layer", { n: last.n, reason: reason(error) }));
        return false;
      }
    };
    let asked = frameUp ? askPage(marked[0]) : null;
    for (const [i, n] of marked.entries()) {
      setSending(t("mobile.markup.sendingPage", { n }));
      const page = present.pages[n];
      let png: Blob | null = null;
      let failedWith: unknown = null;
      try {
        if (frameUp && asked) {
          const { shot: shotAsked, text: textAsked } = asked;
          const [shot, text] = await Promise.all([shotAsked, textAsked]);
          if (shot?.type === "snapshot" && shot.bitmap) {
            try { png = await pagePng(shot.bitmap, page); } catch { png = null; } finally { shot.bitmap.close(); }
          }
          // The words of a page whose picture never came are not used.
          const runs: TextRun[] = shot && text?.type === "text" ? text.runs : [];
          const found = anchorsFor(page, runs);
          if (found.length) anchors.set(n, found);
          if (runs.length) words[n] = page.marks.map((mark) => wordsIn(runs, markBox(mark)) || null);
          // A frame that stopped answering is not waited on page after page.
          if (!shot || !text) frameUp = false;
        }
      } catch (error) {
        failedWith = error;
      }
      asked = null;
      // An earlier page's upload that failed comes first; the picture of
      // this page is closed by now either way.
      if (!(await uploaded())) return;
      if (failedWith !== null) {
        fail(t("mobile.markup.sendFailed.layer", { n, reason: reason(failedWith) }));
        return;
      }
      if (png) composed.add(n);
      const upload = (async () => {
        refs.set(n, (await uploadToInbox(tabId, png ?? await layerPng(page), `${stem}-p${n}-${png ? "marked" : "layer"}.png`)).reference);
      })();
      // Judged when the next page has been drawn (or after the last).
      upload.catch(() => {});
      uploading = { n, done: upload };
      // The next page is drawn while this one uploads.
      if (frameUp && i + 1 < marked.length) asked = askPage(marked[i + 1]);
    }
    if (!(await uploaded())) return;
    let picture: string | undefined;
    if (!isPdf) {
      setSending(t("mobile.markup.sendingPicture"));
      try {
        const image = pictureImage.current;
        if (!image) throw new Error("picture");
        picture = (await uploadToInbox(tabId, await composedPng(image, present.pages[1]), `${stem}-marked.png`)).reference;
      } catch (error) {
        fail(t("mobile.markup.sendFailed.picture", { reason: reason(error) }));
        return;
      }
    }
    setSending(t("mobile.markup.sendingMarks"));
    let prompt: string;
    const instruction = readMarkupInstruction();
    const ask = readMarkupAsk();
    const direct = readMarkupDirect();
    // The reader's message rides the instruction; with none, what is sent is
    // exactly the instruction (or nothing, and the desktop words its own).
    const worded = withMarkupMessage(instruction, direct, message);
    let answer: Awaited<ReturnType<typeof submitMarkup>>;
    // This Submit's id: the prompt names its marks under it, and the agent's
    // ticks (`markup_done`) come back with it.
    const roundId = mintRound();
    // The object as it is after this Submit — the round's marks on the sent
    // side, the message gone — written by the host with the round in one
    // patch (`docs/markup_objects_plan.md` §2.3). What waited to be written
    // goes first; a mark drawn since stays unsent.
    const sync = syncRef.current;
    await sync?.flush();
    const latest = historyRef.current.present;
    const after = markSentSnapshot(latest, present, marked, roundId, words);
    const known = sync?.current() ?? null;
    let recorded: MarkupAnswer["markup"];
    const markupChange = (): MarkupBody["markup"] => {
      if (!sync) return undefined;
      const change = encodeChange(known?.layer ?? EMPTY_LAYER, after);
      if (known?.message) change.message = "";
      if (!known) change.kind = kindRef.current;
      return { base: known ? known.rev : null, change };
    };
    const sentMessage = message;
    try {
      const markup = markupChange();
      answer = await submitMarkup(tabId, {
        ...(markup ? { markup } : {}),
        source,
        pages: marked.map((n) => ({
          n, size: present.pages[n].size, marks: present.pages[n].marks, layer: refs.get(n)!,
          ...(composed.has(n) ? { composed: true } : {}),
          ...(anchors.has(n) ? { anchors: anchors.get(n) } : {}),
        })),
        ...(picture ? { picture } : {}),
        ...(worded ? { instruction: worded } : {}),
        ...(ask !== DEFAULT_MARKUP_ASK ? { ask } : {}),
        mode: direct ? "apply" : "list",
        round: roundId,
        // No chat to send to: the reader is at the PDF, so the agent must ask
        // through `markup_ask`, whose card shows here.
        ...(onSend ? {} : { origin: "viewer" as const }),
      });
      prompt = answer.prompt;
      recorded = answer.markup;
      if (subagents) prompt = markupForSubagent(prompt);
    } catch (error) {
      fail(t("mobile.markup.sendFailed.marks", { reason: reason(error) }));
      return;
    }
    let sent: MarkupSend;
    try {
      sent = await deliver(prompt);
    } catch (error) {
      fail(t("mobile.markup.sendFailed.newTab", { reason: reason(error) }));
      return;
    }
    if (!sent) {
      fail(t("mobile.markup.sendFailed.chat"));
      return;
    }
    // The round's marks go to the sent side — dimmed, never sent again, past
    // undo — and the view stays open for the next round; the save effect
    // keeps the record. The round is logged with the marks as the request
    // listed them, which the agent's ticks index — unless a page changed
    // meanwhile (then its ticks would point at the wrong marks: none kept).
    // Only the mark objects the request held move: a stroke that lifted, or a
    // mark an undo brought back, while it was going out stays unsent.
    // The host wrote the object after the Submit with the round: that is the
    // object now. Otherwise (it moved on meanwhile, an older host) the queue
    // writes it as any change.
    if (sync && recorded?.saved && typeof recorded.id === "string") {
      sync.acknowledge({ layer: after, message: "" }, { id: recorded.id, rev: recorded.rev, ended: false });
      handed.current = { layer: after, message: "" };
    }
    setHistory((now) => startHistory(now.present === latest ? after : markSentSnapshot(now.present, present, marked, roundId, words)));
    // The round is out with its message: the next one starts with none — a
    // message typed since stays.
    setMessage((now) => (now === sentMessage ? "" : now));
    setMessageOpen(false);
    setShowSent(true);
    setCheck(null);
    setReloadNote(null);
    // The mode the desktop gave the round decides its follow-up — Undo or
    // Make these changes — never this phone's switch.
    const undo = answer.mode === "apply" ? answer.undo || null : null;
    undoTab.current = tabId;
    roundFile.current = fileRef.current;
    setNoUndo(direct && !undo ? answer.noUndo ?? null : null);
    setUndoNote(null);
    setUndoSheet(null);
    // The round before goes into the list; one still under way hands its undo
    // on to this one, which then puts both back (`stackRound`).
    const before = submittedRef.current;
    const stacked = stackRound(pastRef.current, before, { logId: roundId, undo: undo ? { id: undo, state: "ready", logId: roundId } : undefined });
    // A round sent while the one before was still under way carries its undo
    // on: this phone keeps that carry beside the object (`rememberCarry`).
    const markupId = recorded?.id ?? objectRef.current?.id;
    if (markupId && stacked.past[0]?.joined && before?.undo) {
      rememberCarry(markupId, roundId, { undo: stacked.undo?.id ?? null, also: stacked.undo?.also ?? undoLogIds(before.undo) });
      setCarryTick((n) => n + 1);
    }
    restoredFinish.current = null;
    setSubmitted(startRound(sent === "queued", Date.now(), false, stacked.undo, roundId));
    setSending(null);
    markups.refresh();
  };

  /** Puts `text` to the agent: held in the tab a new-tab Submit opened (not
   * typed: the new CLI may still be starting, and the desktop types a held
   * prompt once the tab has started), else into the chat. Throws when the
   * hold fails; `false` when there is nowhere to send. */
  const deliver = async (text: string): Promise<MarkupSend> => {
    if (!onSend && markupTab.current) {
      await holdPrompt(markupTab.current.id, text);
      return agent !== "idle" ? "queued" : "sent";
    }
    return onSend?.(text) ?? false;
  };

  /** A line into the agent's chat that is not a round — the note after an
   * Undo: sent as **Make these changes** sends its prompt. */
  const sendNote = async (text: string): Promise<boolean> => {
    try {
      return (await deliver(text)) !== false;
    } catch {
      return false;
    }
  };

  /** Why an undo call failed, as the pill's line: the files changed since
   * (nothing was changed), an undo the desktop no longer holds (offered no
   * more), or a plain failure — which may have put some files back. */
  const undoFailed = (error: unknown, step: "preview" | "undo", id: string) => {
    const note = undoFailureNote({ code: error instanceof ApiError ? error.code : "", conflict: markupUndoConflict(error) }, step, reason(error), t);
    if (note.gone) {
      setSubmitted((was) => was && undoneRound(was, id));
      setUndoneHere((was) => new Set(was).add(id));
    }
    setUndoNote({ text: note.text, alert: note.alert });
  };

  /** **Undo**: first what it would put back, in the confirm sheet — not when
   * a new Submit replaced the round meanwhile. */
  const askUndo = async (row?: PastRound) => {
    // The live round's undo, or that of a row of the rounds list.
    const own: RoundUndo | undefined = row ? row.undo : submitted?.undo;
    const id = own?.id;
    // Any tab of the project may run an undo of its markups' rounds.
    const tab = undoTab.current || askTab;
    if (!own || !id || undoBusyRef.current || !tab) return;
    const logIds = undoLogIds(own);
    undoBusyRef.current = true;
    setUndoNote(null);
    setUndoBusy(true);
    try {
      const changes = await previewMarkupUndo(tab, id);
      if (holdsUndo(submittedRef.current, id) || pastHoldsUndo(pastRef.current, id)) setUndoSheet({ id, logIds, changes });
    } catch (error) {
      if (holdsUndo(submittedRef.current, id) || pastHoldsUndo(pastRef.current, id)) undoFailed(error, "preview", id);
    } finally {
      undoBusyRef.current = false;
      setUndoBusy(false);
    }
  };

  /** The sheet's **Undo**: the files go back, the PDF is drawn again (the
   * Reload path), and the agent is told — a note, not a new round. The sent
   * marks stay: only the reader removes marks. */
  const runUndo = async () => {
    const id = undoSheet?.id;
    const logIds = undoSheet?.logIds;
    const tab = undoTab.current || askTab;
    setUndoSheet(null);
    if (!id || !logIds?.length || undoBusyRef.current || !tab) return;
    undoBusyRef.current = true;
    setUndoBusy(true);
    try {
      let done: MarkupUndoChanges;
      try {
        done = await runMarkupUndo(tab, id);
      } catch (error) {
        undoFailed(error, "undo", id);
        return;
      }
      setSubmitted((was) => was && undoneRound(was, id));
      setUndoneHere((was) => new Set(was).add(id));
      // Its ticks mean nothing now — nor those of the rounds it covered: they
      // leave the log (the marks stay).
      setHistory((now) => logIds.reduce((acc, logId) => forgetRoundInHistory(acc, logId), now));
      // The files went back, whatever else happened since: the agent is told.
      const told = await sendNote(markupUndoNote(done.files.map((file) => file.path), done.more));
      setUndoNote(told ? { text: t("mobile.markup.undo.done"), alert: false } : { text: t("mobile.markup.undo.noteFailed"), alert: true });
    } finally {
      undoBusyRef.current = false;
      setUndoBusy(false);
    }
    if (!isPdf || !viewUp.current) return;
    if ("files" in scope) {
      // The project file itself: the undo put it back (or says it kept it).
      void reloadRef.current();
      return;
    }
    // An outbox copy: the agent's copies so far show the undone edits — the
    // copy the round's marks were drawn on is the PDF as it is again.
    const shown = fileRef.current;
    let newest: OutboxFile = shown;
    try {
      const latest = await refreshRef.current?.(roundFile.current ?? shown);
      if (latest && latest.modified >= newest.modified) newest = latest;
    } catch {
      // The listing failed: the copy shown stands for the agent's newest.
    }
    const floor = undoneUpTo.current;
    undoneUpTo.current = floor && floor.modified > newest.modified ? floor : newest;
    const before = roundFile.current;
    if (before && viewUp.current && otherFile(fileRef.current, before)) void reloadRef.current(false, before);
  };

  /** The file as it is now (`refresh`), minus the copies an undo made out of
   * date (`undoneUpTo`): one of those answers as the file shown. */
  const freshFile = async (shown: OutboxFile): Promise<OutboxFile | null> => {
    const next = (await refreshRef.current?.(shown)) ?? null;
    const floor = undoneUpTo.current;
    if (next && floor && (next.name === floor.name || next.modified < floor.modified)) return shown;
    return next;
  };
  const freshFileRef = useRef(freshFile);
  freshFileRef.current = freshFile;

  /** **Make these changes**: the agent listed what the marks ask for (the
   * default instruction edits nothing until told) — one tap tells it to go
   * ahead, worded in the phone's settings (`markupInstruction.ts`). */
  const apply = async () => {
    if (sending !== null) return;
    const text = readMarkupApply() ?? DEFAULT_MARKUP_APPLY;
    setSendFailure(null);
    let sent: MarkupSend;
    try {
      sent = await deliver(text);
    } catch (error) {
      setSendFailure(t("mobile.markup.sendFailed.newTab", { reason: reason(error) }));
      return;
    }
    if (!sent) {
      setSendFailure(t("mobile.markup.sendFailed.chat"));
      return;
    }
    setCheck(null);
    setReloadNote(null);
    // Why the Submit got no undo is past: this round makes the changes.
    setNoUndo(null);
    // The same round's follow-up: no new row, the log id stays.
    setSubmitted(startRound(sent === "queued", Date.now(), true, undefined, submitted?.logId));
  };

  // --- The round: what the agent does with the last Submit -------------------
  const sentShown = hasSent(layer);
  useEffect(() => {
    if (!submitted) {
      // Opened again over sent marks: the pill shows once the agent works.
      if (sentShown && agent !== "idle") setSubmitted(followRound(agent, Date.now()));
      return;
    }
    const now = Date.now();
    const next = stepRound(submitted, agent, now);
    if (next !== submitted) { setSubmitted(next); return; }
    const wait = nextCheck(submitted, agent, now);
    if (wait === null) return;
    const timer = window.setTimeout(() => setRoundTick((tick) => tick + 1), wait);
    return () => window.clearTimeout(timer);
  }, [submitted, agent, sentShown, roundTick]);

  // Finished: one look at the file — changed under the marks, or not — so
  // Reload can say whether it is worth it. No polling.
  const finishedAt = submitted?.phase === "finished" ? submitted.since : null;
  // An `apply` round's snapshot is settled each time the round finishes —
  // a later turn (an answered question) moves it on, and the last one wins.
  // A failure is quiet: the undo's preview settles again.
  const settleId = submitted?.undo?.state === "ready" ? submitted.undo.id : null;
  useEffect(() => {
    const tab = undoTab.current;
    if (finishedAt === null || finishedAt === restoredFinish.current || !settleId || !tab) return;
    void settleMarkupUndo(tab, settleId).catch(() => {});
  }, [finishedAt, settleId]);
  // The round is done as far as the object goes once its tab finished the
  // turn here (`docs/markup_objects_plan.md` §1.1; the host never sets it by
  // itself) — once per finish, beside the undo's settle, as the desktop does.
  useEffect(() => {
    if (finishedAt === null || finishedAt === restoredFinish.current || !objectsOn || !liveLogId) return;
    const state = objectRef.current;
    if (!state || state.rounds.find((entry) => entry.id === liveLogId)?.state !== "out") return;
    void setMarkupRoundState(projectId, state.id, liveLogId, "done").then(
      (answer) => { if (answer.ended) void syncRef.current?.adopt(); },
      () => {},
    );
  }, [finishedAt, liveLogId, projectId, objectsOn]);
  useEffect(() => {
    setCheck(null);
    setReloaded(false);
    if (finishedAt === null || !isPdf || !refreshRef.current) return;
    let live = true;
    const shown = fileRef.current;
    void freshFileRef.current(shown).then(
      (now) => { if (live && now) setCheck(otherFile(shown, now) ? "changed" : "unchanged"); },
      () => {},
    );
    return () => { live = false; };
  }, [finishedAt, isPdf]);

  /** **Reload PDF**: the file as it is now — or the newer copy the agent
   * sent — under the same layer. The sealed frame opens one document, so it
   * is remounted; the old page sizes stand in until the new ones arrive, so
   * the scroll holds. Unsent marks stay where they are; the sent ones point
   * at the old text, so they hide (⋯ shows them again). `target`: this
   * file, not a look for the newest — the copy an undo put the PDF back to. */
  const reload = async (auto = false, target?: OutboxFile) => {
    if (!isPdf || reloading || sending) return;
    setReloading(true);
    setReloadNote(null);
    let next = target ?? file;
    try {
      if (!target) next = (await freshFile(file)) ?? file;
    } catch {
      // The listing failed: the same file, fetched again, is still a reload.
    }
    const nextKey = keyOf(next.name);
    // The agent's marks stay on the file's markup object, stamped with the
    // new version at the next write; the reader's own layer moves with a
    // newer copy's name.
    if (!legacyPath) restamp.current = true;
    else if (nextKey !== key) {
      // Before `file` changes: the save effect then writes the marks in hand
      // under the new key, and the load effect leaves them be.
      await moveLayer(key, nextKey, fingerprintOf(next));
      // The record the move wrote has its own stamp: read back, so the next
      // save is checked against it and not refused as another view's.
      const moved = await loadLayer(nextKey);
      seen.current = { key: nextKey, stamp: moved === "unavailable" ? undefined : stampOf(moved) };
      movedTo.current = nextKey;
    }
    if (!otherFile(file, next)) {
      setReloadNote(refreshRef.current && !("files" in scope) ? "mobile.markup.noNewer" : "mobile.markup.unchanged");
    } else if (auto) {
      setReloadNote("mobile.markup.autoReloaded");
    }
    restartFrame();
    setCopy(null);
    setChanged(false);
    setCheck(null);
    setReloaded(true);
    setReopening(true);
    setFile(next);
    setGeneration((was) => was + 1);
    setReloading(false);
  };

  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  // The agent finished and the PDF changed: its new pages load under the
  // marks now — not while a note is open or a Submit is going out (they
  // wait for it), and once per finish.
  useEffect(() => {
    // Nor under the reader's own layer: its marks stand for the pages drawn.
    if (own || !autoReload || check !== "changed" || reloaded || reloading || sending || note) return;
    void reloadRef.current(true);
  }, [own, autoReload, check, reloaded, reloading, sending, note]);
  /** Flips a remembered switch and keeps it. */
  const toggleFlag = (name: "markupAutoReload" | "markupSubagents", set: typeof setAutoReload) => {
    set((was) => {
      writeFlag(name, !was);
      return !was;
    });
  };
  const toggleAutoReload = () => toggleFlag("markupAutoReload", setAutoReload);
  const toggleSubagents = () => toggleFlag("markupSubagents", setSubagents);

  /** Previous / Next mark (a PDF's): every mark on show as the scroll top
   * that puts it on the reading line a third of the way down — the line
   * `showPin` scrolls a question's words to — clamped to the pages' extent,
   * so a mark the scroll cannot bring that far up still lands exactly. */
  const markStops = useMemo(() => {
    if (!isPdf || !sizes) return [];
    const last = Math.max(0, contentHeight - viewHeight);
    // The committed marks, not a gesture's scratch: no rescan per pointer move.
    return markAnchors(history.present, showSent).flatMap(({ page, y }) => {
      const spot = places[page - 1];
      const size = sizes[page - 1];
      return spot && size ? [Math.min(last, Math.max(0, spot.top + y * cssWidth / size[0] - viewHeight / 3))] : [];
    });
  }, [isPdf, sizes, history.present, showSent, places, cssWidth, contentHeight, viewHeight]);
  const previousStop = [...markStops].reverse().find((top) => top < scrollTop - JUMP_SLACK);
  const nextStop = markStops.find((top) => top > scrollTop + JUMP_SLACK);
  const jumpShown = canMark && loaded && markStops.length > 0;
  /** Scrolls the pages to `top` — Previous / Next mark and `showPin`. */
  const jumpTo = (top: number | undefined) => {
    const element = scroller.current;
    if (top === undefined || !element) return;
    if (typeof element.scrollTo === "function") element.scrollTo({ top });
    else element.scrollTop = top;
  };
  const empty = isEmpty(history.present);
  /** Every mark of the open layer, unsent and sent. */
  const marksTotal = [history.present.pages, history.present.sent?.pages ?? {}].reduce((sum, pages) => sum + Object.values(pages).reduce((n, page) => n + page.marks.length, 0), 0);
  const untested = (reading && isUntested("mobile.outbox.pdf")) || (isPdf && isUntested("mobile.markup.frame"))
    || (canMark && (isUntested("mobile.markup") || isUntested("mobile.markup.send") || isUntested("mobile.markup.native") || isUntested("mobile.markup.anchors")
      || (reading && (isUntested("mobile.markup.penSwitch") || isUntested("mobile.markup.opensIn")))))
    || (legacyCopy !== undefined && isUntested("mobile.markup.sharedLayer")) || (jumpShown && isUntested("mobile.markup.jump"));
  const roundUntested = isUntested("mobile.markup.rounds");
  /** Nothing to reload: the look after the agent finished found the file as
   * shown, or it was reloaded since and nothing finished again. */
  const nothingNew = check === "unchanged" || (reloaded && check === null);
  /** Reload is offered once anything went out from here, or was before —
   * never when there is known to be nothing new. */
  const canReload = isPdf && canMark && (submitted !== null || sentShown) && !nothingNew;
  const roundWords = submitted && (submitted.phase === "finished"
    ? t(check === "changed" ? "mobile.markup.round.finishedChanged" : check === "unchanged" ? "mobile.markup.round.finishedUnchanged" : "mobile.markup.round.finished")
    : submitted.phase === "working" && agentModel
      ? t("mobile.markup.round.workingModel", { model: agentModel })
      : t(ROUND_KEYS[submitted.phase]));
  /** Reload as the pill's own button: the agent is done, or nothing says
   * what it does — primary unless the file is known to be unchanged. */
  const pillReload = canReload && submitted && (submitted.phase === "finished" || submitted.phase === "unconfirmed");
  // Not while the agent waits on its own questions: those are answered first.
  const applyNow = canMark && canApply(submitted) && asks.length === 0;
  const undoNow = canMark && canUndo(submitted) && asks.length === 0;
  const reloadPrimary = submitted?.phase === "finished" && check !== "unchanged" && !reloaded && (!applyNow || check === "changed");
  const glyph = submitted ? ROUND_GLYPH[submitted.phase] : undefined;
  /** The round waits on a dialog of the tab's CLI (a permission prompt, its
   * own question picker): the way to the chat leads, where it is answered. */
  const asking = submitted?.phase === "question";
  /** The questions' pins, by page: at the quote's first box once the frame
   * found it, else in the page's top margin, one slot each. A picture has
   * no text to find, so its questions stay in the card. */
  const pinsByPage = useMemo(() => {
    const byPage = new Map<number, { askId: string; index: number; rects: { x: number; y: number; w: number; h: number }[]; slot: number }[]>();
    if (!isPdf) return byPage;
    for (const ask of asks) {
      ask.questions.forEach((question, index) => {
        if (question.page === undefined) return;
        const rects = question.quote ? found[`${question.page}\n${question.quote}`] ?? [] : [];
        const list = byPage.get(question.page) ?? [];
        const slot = rects.length ? 0 : list.filter((pin) => !pin.rects.length).length;
        list.push({ askId: ask.id, index, rects, slot });
        byPage.set(question.page, list);
      });
    }
    return byPage;
  }, [isPdf, asks, found]);
  const cardShown = asksOn && asks.some((ask) => ask.questions.length > 0);
  /** A question's chip: the page scrolls to its pin, whose words light up. */
  const showPin = (askId: string, index: number) => {
    const question = asks.find((ask) => ask.id === askId)?.questions[index];
    const element = scroller.current;
    if (question?.page === undefined || !element || !sizes) return;
    const place = places[question.page - 1];
    const size = sizes[question.page - 1];
    if (!place || !size) return;
    const hit = question.quote ? found[`${question.page}\n${question.quote}`]?.[0] : undefined;
    jumpTo(Math.max(0, place.top + (hit ? hit.y * cssWidth / size[0] : 0) - viewHeight / 3));
    setPinFlash(`${askId}/${index}`);
  };
  useEffect(() => {
    if (!pinFlash) return;
    const timer = window.setTimeout(() => setPinFlash(null), 1600);
    return () => window.clearTimeout(timer);
  }, [pinFlash]);
  /** Taken by the desktop and queued: the pill follows the agent's turn, as
   * after a Submit, keeping the round's applied mark. */
  const questionsAnswered = (askId: string) => {
    dropAsk(askId);
    setCheck(null);
    setReloadNote(null);
    setSubmitted((was) => startRound(agent !== "idle", Date.now(), was?.applied ?? false, was?.undo, was?.logId));
  };
  const pinLayer = (n: number, size: Size) => {
    const pins = pinsByPage.get(n);
    if (!pins?.length) return null;
    const scale = cssWidth / size[0];
    return pins.map((pin) => {
      const key = `${pin.askId}/${pin.index}`;
      const at = pin.rects[0];
      const left = at ? Math.max(0, at.x * scale - 12) : 6 + pin.slot * 32;
      const top = at ? Math.max(0, at.y * scale - 26) : 6;
      return <Fragment key={key}>
        {pinFlash === key && pin.rects.map((rect, i) => <span key={i} className="markup-pin-hit" aria-hidden="true"
          style={{ left: rect.x * scale, top: rect.y * scale, width: rect.w * scale, height: rect.h * scale }} />)}
        <button className="markup-pin" style={{ left, top }} aria-label={t("mobile.markup.questions.pinTitle", { n: pin.index + 1 })}
          onClick={() => setQuestionFocus({ askId: pin.askId, index: pin.index, nonce: Date.now() })}>?{pin.index + 1}</button>
      </Fragment>;
    });
  };
  // --- The agent's ticks: a ✓ on each sent mark it says it handled ----------
  /** The ticked sent marks (`markup_done`, `docs/done/markup_tick_approve_plan.md`
   * §4), while the sent marks show, one badge per group of them that sit
   * together (`tickGroups`: one remark, however many strokes it took). A tap
   * on a badge approves its group — its marks leave the layer, undoably — and
   * nothing else ever removes one: ticks that vanish (the agent's session
   * ended, a day passed) take the badge only. */
  // Ticks are about sent marks only: the chain follows the sent side, not
  // every stroke drawn on the unsent one.
  const sentSide = history.present.sent;
  const sentOnly = useMemo<Layer>(() => ({ pages: {}, sent: sentSide }), [sentSide]);
  const ticked = useMemo(
    () => (canMark && showSent ? tickedMarks(sentOnly, ticks) : []),
    [canMark, showSent, sentOnly, ticks],
  );
  const tickedGroups = useMemo(() => tickGroups(sentOnly, ticked), [sentOnly, ticked]);
  const tickBadges = useMemo(() => {
    const byPage = new Map<number, { marks: Mark[]; box: [number, number, number, number] }[]>();
    for (const { page, marks, box } of tickedGroups) {
      const shown = marks.map(({ index }) => sentSide?.pages[page]?.marks[index]).filter((mark): mark is Mark => !!mark);
      if (!shown.length) continue;
      const list = byPage.get(page) ?? [];
      list.push({ marks: shown, box });
      byPage.set(page, list);
    }
    return byPage;
  }, [tickedGroups, sentSide]);
  // --- Moving through what needs the reader (`docs/markup_objects_plan.md` §6.3)
  const objectId = object?.id ?? null;
  /** Landing: once the object, its asks and the pages are in, a markup
   * opens on the spot that needs the reader (`landing`) — never blindly on
   * page 1. Once per markup. */
  const landed = useRef<string | null>(null);
  useEffect(() => {
    if (!objectId || landed.current === objectId || !loaded || !isPdf || !places.length) return;
    if (asksOn && !asksRead) return;
    landed.current = objectId;
    const where = landing(history.present, asks, ticks, rememberedPage(objectId));
    const question = where.why === "question" ? questionStops(asks).find((stop) => stop.page === where.page) : undefined;
    if (question) showPin(question.askId, question.index);
    else if (where.page > 1) jumpTo(places[where.page - 1]?.top);
    // The page alone: what is on it is the landing's own reading.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [objectId, loaded, isPdf, places, asksOn, asksRead]);
  /** The page looked at, remembered per markup for the next landing. */
  useEffect(() => {
    if (objectId && landed.current === objectId && isPdf) rememberPage(objectId, current);
  }, [objectId, current, isPdf]);
  useEffect(() => {
    if (!object && objectRef.current === null && landed.current) {
      forgetPage(landed.current);
      landed.current = null;
    }
  }, [object]);
  /** Where the reader's taps on the chip have got to. */
  const [chipAt, setChipAt] = useState({ question: 0, group: 0 });
  const stops = useMemo(() => (asksOn ? questionStops(asks) : []), [asksOn, asks]);
  const nextOne = useMemo(() => {
    if (!switchable || !markups.markups) return null;
    const row = nextMarkup(markups.markups, objectId, tabStateOf(markups.tabs));
    return row && markupOpenOf(projectId, row) ? row : null;
  }, [switchable, markups.markups, markups.tabs, objectId, projectId]);
  const chip: NextChip = marking && !own && loaded
    ? nextChip({ questions: stops.length, questionAt: chipAt.question, groups: tickedGroups.length, groupAt: chipAt.group, next: nextOne })
    : null;
  /** "All caught up" when the chip goes from something to nothing. */
  const lastChip = useRef<NextChip>(null);
  useEffect(() => {
    const before = lastChip.current;
    lastChip.current = chip;
    if (caughtUp(before, chip) && marking) setToast({ action: "undo", at: Date.now(), text: tRef.current("mobile.markups.caughtUp") });
    // Compared by what it says, not by identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chip?.kind, chip && "id" in chip ? chip.id : null, marking]);
  const pressChip = () => {
    if (!chip) return;
    if (chip.kind === "question") {
      const stop = stops[chip.at];
      if (!stop) return;
      setAgentOpen(true);
      setQuestionFocus({ askId: stop.askId, index: stop.index, nonce: Date.now() });
      showPin(stop.askId, stop.index);
      setChipAt((was) => ({ ...was, question: chip.at + 1 }));
    } else if (chip.kind === "review") {
      const group = tickedGroups[chip.at];
      const spot = group ? places[group.page - 1] : undefined;
      const size = group ? sizes?.[group.page - 1] : undefined;
      if (spot && size && group) jumpTo(Math.max(0, spot.top + group.box[1] * cssWidth / size[0] - viewHeight / 3));
      setChipAt((was) => ({ ...was, group: chip.at + 1 }));
    } else {
      const row = markups.markups?.find((one) => one.id === chip.id);
      const open = row ? markupOpenOf(projectId, row) : null;
      if (open) switchTo(open);
    }
  };
  /** Another markup in place of this one: what waits is written first, then
   * the host remounts the viewer on it. */
  const switchTo = (open: MarkupOpen) => {
    if (!onSwitch || open.id === objectId) return;
    void syncRef.current?.flush().catch(() => {});
    onSwitch(open);
  };
  /** Finish… from ⋯ (`markupObjects.finish`): every mark goes, for every view
   * and tab; the view falls back to reading the file. */
  const askFinish = () => {
    if (!objectId) return;
    setPopover(null);
    setFinishConfirm({
      title: t("markupObjects.finishTitle"),
      note: t("markupObjects.finishBody", { count: marksTotal }),
      label: t("markupObjects.finish"),
      danger: true,
      run: async () => {
        setFinishBusy(true);
        try {
          await syncRef.current?.flush().catch(() => {});
          await finishMarkup(projectId, objectId);
          endsMode.current = true;
          setFinishConfirm(null);
          await syncRef.current?.adopt().catch(() => {});
          markups.refresh();
        } catch (error) {
          setFinishConfirm(null);
          setToast({ action: "undo", at: Date.now(), text: t("markupObjects.finishFailed", { reason: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setFinishBusy(false);
        }
      },
    });
  };
  /** The words each sent mark was on at its Submit (`SentRound.words`), by
   * the mark object the log and the sent side share. */
  const loggedWords = useMemo(() => {
    const byMark = new Map<Mark, string>();
    for (const entry of sentSide?.log ?? []) {
      for (const [page, said] of Object.entries(entry.words ?? {})) {
        const marks = entry.pages[Number(page)] ?? [];
        said.forEach((words, i) => { if (words && marks[i]) byMark.set(marks[i], words); });
      }
    }
    return byMark;
  }, [sentSide]);
  /** The near pages whose text the sealed frame is asked for: every one
   * while the text-mark tool is armed, else those with a ✓ group whose words
   * were logged. */
  const runsWanted = useMemo(() => {
    if (!isPdf || !sizes || failure || reopening) return [];
    return alive.filter((n) => (marking && tool === "textmark")
      || tickBadges.get(n)?.some(({ marks }) => marks.some((mark) => loggedWords.has(mark))));
  }, [isPdf, sizes, failure, reopening, alive, marking, tool, tickBadges, loggedWords]);
  useEffect(() => {
    for (const n of runsWanted) {
      if (runsAsked.current.has(n)) continue;
      runsAsked.current.add(n);
      void askFrame({ type: "text", id: nextCallId(), page: n }).then((answer) => {
        if (answer?.type === "text" && answer.page === n) setPageRuns((known) => ({ ...known, [n]: answer.runs }));
      });
    }
  }, [runsWanted, askFrame, nextCallId]);
  // A Reload's document has its own text.
  useEffect(() => {
    runsAsked.current.clear();
    setPageRuns({});
  }, [generation]);
  /** Each ✓ group's words at Submit and under it now, once the page's text
   * is known — none unless both are and they differ (the agent changed
   * them). Worked out when the badges or the text change, not per render. */
  const tickDiffs = useMemo(() => {
    const out = new Map<readonly Mark[], { before: string; after: string }>();
    for (const [n, badges] of tickBadges) {
      const runs = pageRuns[n];
      if (!runs) continue;
      for (const { marks } of badges) {
        const before: string[] = [];
        const after: string[] = [];
        for (const mark of marks) {
          const was = loggedWords.get(mark);
          if (!was) break;
          before.push(was);
          after.push(wordsIn(runs, markBox(mark)));
        }
        if (before.length < marks.length) continue;
        const was = [...new Set(before)].join(" … ");
        const now = [...new Set(after.filter(Boolean))].join(" … ");
        if (now && now !== was) out.set(marks, { before: was, after: now });
      }
    }
    return out;
  }, [tickBadges, pageRuns, loggedWords]);
  // Each badge's arrival, before paint: a pen or finger already on its way
  // down where one appears must not approve it. A badge that went and comes
  // back arrives anew.
  useLayoutEffect(() => {
    const shown: Mark[] = [];
    for (const badges of tickBadges.values()) for (const { marks } of badges) shown.push(...marks);
    tickGuard.see(shown, Date.now());
  }, [tickBadges, tickGuard]);
  /** Whether a tap may approve now: not while a Submit goes out or a stroke
   * is under way, not in the moment after any of `marks` (or, for Approve
   * all, any badge) appeared — a group that just grew arrives anew — and not
   * as the second tap of a double one. */
  const approvable = (marks: readonly Mark[] | null): boolean => {
    if (sending !== null || gesture.current) return false;
    const now = Date.now();
    if (tickGuard.settlingFor(marks, now) || now - lastApprove.current < TICK_REPEAT_MS) return false;
    lastApprove.current = now;
    return true;
  };
  /** Approves the marks the badge was drawn for — those still on the page
   * and still ticked in the layer the change lands on. */
  const approveTicked = (page: number, marks: readonly Mark[]) => {
    if (!approvable(marks)) return;
    endsMode.current = true;
    setHistory((now) => commit(now, approveShown(now.present, ticksRef.current, page, marks)));
  };
  const approveAllTicked = () => {
    if (!approvable(null)) return;
    endsMode.current = true;
    setHistory((now) => {
      const marks = tickedMarks(now.present, ticksRef.current);
      return marks.length ? commit(now, approveMarks(now.present, marks)) : now;
    });
  };
  /** One page's ✓ badges, just outside each ticked group's top-right corner
   * (`tickBadgeSpot`: never over the words it was on) and kept on the page. */
  const tickLayer = (n: number, size: Size) => {
    const badges = tickBadges.get(n);
    if (!badges?.length) return null;
    const scale = cssWidth / size[0];
    const page: [number, number] = [cssWidth, size[1] * scale];
    return badges.map(({ marks, box }) => {
      const [left, top] = tickBadgeSpot(box, scale, page, TICK_BADGE);
      const diff = tickDiffs.get(marks);
      // Beside the badge where the page has room, else under it, flush right.
      const roomy = cssWidth - (left + TICK_BADGE + 4) >= 120;
      return <Fragment key={`${markKey(marks[0])}:${marks.length}`}>
        <button className="markup-pin is-tick" style={{ left, top }} disabled={sending !== null}
          aria-label={t("mobile.markup.ticks.approveTitle")} title={t("mobile.markup.ticks.approveTitle")}
          onClick={(event) => { if (event.detail <= 1) approveTicked(n, marks); }}>✓</button>
        {diff && <span className="markup-tick-diff" role="note"
          style={roomy ? { left: left + TICK_BADGE + 4, top, maxWidth: Math.min(240, cssWidth - (left + TICK_BADGE + 4)) } : { right: Math.max(0, cssWidth - left - TICK_BADGE), top: top + TICK_BADGE + 2 }}>
          {t("mobile.markup.tickDiff", diff)}
        </span>}
      </Fragment>;
    });
  };
  const register = useCallback((n: number, canvas: HTMLCanvasElement | null) => {
    if (canvas) overlays.current.set(n, canvas);
    else overlays.current.delete(n);
  }, []);
  /** Annotate's tools: a tap arms one, the armed one again opens its sheet. */
  const toggleColors = () => {
    // An area is black: only the eraser has anything to choose.
    if (redacting && tool !== "eraser") return;
    setPopover((open) => (open === "colors" ? null : "colors"));
  };
  const pickTool = (name: Tool) => {
    if (tool === name) return toggleColors();
    // Each tool draws in its own remembered colour (`colorOf`).
    setPen((was) => ({ ...was, tool: name }));
    setPopover(null);
    setSelection(null);
  };
  const toolName = (name: Tool) => t((redacting && name === "textmark" ? "mobile.redact.words"
    : redacting && name === "box" ? "mobile.redact.area" : `mobile.markup.tool.${name}`) as TranslationKey);
  /** The dock slot the armed tool sits in. */
  const slot = dockToolOf(tool);
  /** A dock slot tapped: the armed one again opens or closes its sheet;
   * another arms its tool (Proof: what it armed last). */
  const pressSlot = (name: DockTool) => {
    if (slot === name) return toggleColors();
    setPen((was) => armDock(was, name));
    setPopover(null);
    setSelection(null);
  };
  const holdFavourite = (i: number) => {
    window.clearTimeout(favouriteTimer.current);
    favouriteHeld.current = false;
    favouriteTimer.current = window.setTimeout(() => {
      favouriteHeld.current = true;
      setPen((was) => removePreset(was, i));
    }, FAVOURITE_HOLD_MS);
  };
  const releaseFavourite = () => window.clearTimeout(favouriteTimer.current);
  /** A colour tapped: the selection's marks wear it while the select tool
   * holds some (`restyleMarks` keeps yellow to highlights), else the armed
   * tool remembers it. */
  const pickColor = (name: MarkColor) => {
    if (tool !== "select") setColor(name);
    else if (selected) changeSelected(restyleMarks(history.present, selected.n, selected.indices, { color: name }));
  };
  const selectedMarks = selected ? selected.indices.map((i) => history.present.pages[selected.n]?.marks[i]).filter((mark): mark is Mark => !!mark) : [];
  /** The colours the armed tool offers — for the selection, what its marks
   * may wear: yellow only when one of them highlights. */
  const offeredColors = tool === "select"
    ? colorsFor(selectedMarks.some((mark) => mark.kind === "box" || (mark.kind === "ink" && mark.style === "marker")) ? "box" : "ink", "pen")
    : colorsFor(tool, pen.style, textMark);
  /** The colour ringed: the armed tool's, or the selection's when its marks
   * share one. */
  const shownColor: MarkColor | null = tool !== "select" ? color
    : selectedMarks.length && selectedMarks.every((mark) => mark.color === selectedMarks[0].color) ? selectedMarks[0].color : null;
  /** A marks-list row tapped: the page scrolls to its mark, which is selected
   * (the select tool armed, where the layer has it) if it is unsent. */
  const jumpToMark = (row: MarkRow) => {
    setMarksOpen(false);
    const mark = (row.sent ? history.present.sent : history.present)?.pages[row.page]?.marks[row.index];
    const place = places[row.page - 1];
    const size = sizes?.[row.page - 1];
    if (place && size && mark) jumpTo(Math.max(0, place.top + markBox(mark)[1] * cssWidth / size[0] - viewHeight / 3));
    if (row.sent || !mark) return;
    if (ownTools && !ownTools.includes("select")) return;
    setPen((was) => armDock(was, "select"));
    setPopover(null);
    setSelection({ n: row.page, indices: [row.index], layer: history.present });
  };
  /** A marks-list row's ✕: that mark goes, as one undo step. */
  const removeRow = (row: MarkRow) => {
    if (row.sent || !stepNow()) return;
    const next = removeMarks(history.present, row.page, [row.index]);
    if (next !== history.present) setHistory((now) => commit(now, next));
    setSelection(null);
  };
  /** The words a listed mark is on, where they are known: the Submit's log for
   * a sent mark, the page's text for an unsent one. */
  const wordsOfRow = (row: MarkRow): string | undefined => {
    const mark = (row.sent ? history.present.sent : history.present)?.pages[row.page]?.marks[row.index];
    if (!mark) return undefined;
    if (row.sent) return loggedWords.get(mark);
    const runs = pageRuns[row.page];
    return (runs && wordsIn(runs, markBox(mark))) || undefined;
  };
  /** The one selected mark a comment can go on: a stroke, a box or a stamp. */
  const commentable = selectedMarks.length === 1 && selectedMarks[0].kind !== "text" ? selectedMarks[0] : null;
  const saveComment = (text: string | null) => {
    if (!selected || !commentable) return;
    changeSelected(setComment(history.present, selected.n, selected.indices[0], text));
  };
  /** The selection copied a little down and right, the copies selected. */
  const copySelected = () => {
    if (!selected) return;
    const size = pageSize(selected.n);
    if (!size) return;
    const offset = (16 * size[0]) / cssWidth;
    const copied = copyMarks(history.present, selected.n, selected.indices, offset, offset);
    if (!copied) { setLimitHit(true); return; }
    setHistory((now) => commit(now, copied.layer));
    setSelection({ n: selected.n, indices: copied.indices, layer: copied.layer });
  };
  const deleteSelected = () => {
    if (!selected || !stepNow()) return;
    const next = removeMarks(history.present, selected.n, selected.indices);
    if (next !== history.present) setHistory((now) => commit(now, next));
    setSelection(null);
    setPopover(null);
  };
  /** The selected strokes' style, when they share one. */
  const selectedStyle = (() => {
    const styles = new Set(selectedMarks.flatMap((mark) => (mark.kind === "ink" ? [mark.style ?? "pen"] : [])));
    return styles.size === 1 ? [...styles][0] : null;
  })();
  /** The next of `options` after `now`, round — a ⋯ row's tap. */
  const cycle = <T,>(options: readonly T[], now: T): T => options[(options.indexOf(now) + 1) % options.length];
  const togglePenOnly = () => {
    const next = penMode === "pen" ? "fingers" : "pen";
    setPenMode(next);
    rememberPenMode(next);
  };
  const editNote = (text: string) => setNote((draft) => draft && { ...draft, text });
  /** Black out's areas, as they will come out: solid. The layer's own boxes
   * are highlights, which the page shows through. */
  const redactBoxes = (n: number, size: Size) => {
    const scale = cssWidth / size[0];
    const marks = [...(layer.pages[n]?.marks ?? []), ...(preview?.n === n ? preview.marks : [])];
    return marks.map((mark, i) => mark.kind === "box" && <span key={i} className="markup-redact" aria-hidden="true"
      style={{ left: mark.rect[0] * scale, top: mark.rect[1] * scale, width: mark.rect[2] * scale, height: mark.rect[3] * scale }} />);
  };
  /** The page of the note being edited without that note: the editor draws
   * it, so the layer must not (kept as one object, so typing repaints nothing). */
  const editedMark = note?.mark ?? null;
  const editedPage = note?.n ?? 0;
  const withoutEdited = useMemo(() => {
    const page = layer.pages[editedPage];
    return editedMark && page ? { ...page, marks: page.marks.filter((mark) => mark !== editedMark) } : page;
  }, [layer.pages, editedMark, editedPage]);
  /** Undo and Redo, each titled with the step it would take: in the dock, or
   * — a narrow window — in the head. */
  const stepButtons = (className: string) => <>
    <button className={className || undefined} onClick={() => stepHistory("undo")} disabled={!canStep || !history.past.length}
      aria-label={t("mobile.markup.undo")} title={undoInfo ? undoWords(undoInfo, t) : t("mobile.markup.undo")}><span aria-hidden="true">↶</span></button>
    <button className={className || undefined} onClick={() => stepHistory("redo")} disabled={!canStep || !history.future.length}
      aria-label={t("mobile.markup.redo")} title={redoInfo ? redoWords(redoInfo, t) : t("mobile.markup.redo")}><span aria-hidden="true">↷</span></button>
  </>;
  const layerCanvas = (n: number, size: Size) => canLayer && <>
    {redacting && redactBoxes(n, size)}
    <LayerCanvas n={n} size={size} page={redacting ? undefined : note?.mark && note.n === n ? withoutEdited : layer.pages[n]} sent={showSent ? layer.sent?.pages[n] : undefined}
      base={redacting ? undefined : history.present.pages[n]} baseSent={showSent ? history.present.sent?.pages[n] : undefined} preview={!redacting && preview?.n === n ? preview.marks : null}
      pixelWidth={pixelWidth} register={register} registerWet={registerWet} handlers={handlers} />
    {/* What the area eraser will take, or the select tool pick, while it is dragged. */}
    {area?.n === n && <span className={`markup-area${area.select ? " is-select" : ""}`} aria-hidden="true" style={{
      left: area.rect[0] * cssWidth / size[0], top: area.rect[1] * cssWidth / size[0],
      width: (area.rect[2] - area.rect[0]) * cssWidth / size[0], height: (area.rect[3] - area.rect[1]) * cssWidth / size[0],
    }} />}
    {/* The lasso's loop while it is drawn. */}
    {loop?.n === n && <svg className="markup-lasso" aria-hidden="true" width={cssWidth} height={cssWidth * size[1] / size[0]}>
      <polyline points={loop.points.map(([x, y]) => `${x * cssWidth / size[0]},${y * cssWidth / size[0]}`).join(" ")} />
    </svg>}
    {selectionOutline(n, size)}
  </>;
  /** A dashed outline around the selection, following it as it is dragged. */
  const selectionOutline = (n: number, size: Size) => {
    // Not over the editor, which sits on the note.
    if (selected?.n !== n || note) return null;
    const box = selectionBox(layer.pages[n], selected.indices);
    if (!box) return null;
    const scale = cssWidth / size[0];
    const x = Math.min(Math.max(0, (box[0] + box[2]) * scale + 4 - SELECTION_HIT / 2), Math.max(0, cssWidth - SELECTION_HIT));
    return <>
      <span className="markup-selection" aria-hidden="true" style={{
        left: box[0] * scale - 4, top: box[1] * scale - 4, width: box[2] * scale + 8, height: box[3] * scale + 8,
      }} />
      {/* The corner handle resizes the selection about its top left. */}
      <button className="markup-selection-handle" aria-label={t("mobile.markup.resizeHandle")} title={t("mobile.markup.resizeHandle")} disabled={sending !== null}
        style={{ left: Math.min(Math.max(0, (box[0] + box[2]) * scale + 4 - SELECTION_HIT / 2), Math.max(0, cssWidth - SELECTION_HIT)), top: (box[1] + box[3]) * scale + 4 - SELECTION_HIT / 2 }}
        onPointerDown={(event) => startResize(n, event)} onPointerMove={moveResize} onPointerUp={endResize} onPointerCancel={endResize}>
        <span aria-hidden="true" />
      </button>
      {/* ✕ at the corner takes the selection away — a note, a stroke, a box. */}
      <button className="markup-selection-x" style={{ left: x, top: Math.max(-SELECTION_HIT / 2, box[1] * scale - 4 - SELECTION_HIT / 2) }}
        aria-label={t("mobile.markup.selectionRemove")} title={t("mobile.markup.selectionRemove")} onClick={deleteSelected}><span aria-hidden="true">✕</span></button>
    </>;
  };
  const noteEditor = (n: number, size: Size) => note?.n === n
    && <NoteEditor note={note} size={size} width={cssWidth} onChange={editNote} onColor={(next) => setNote((draft) => draft && { ...draft, color: next })}
      onSize={(up) => setNote((draft) => draft && { ...draft, size: stepNoteSize(draft.size, up) })}
      onSave={saveNote} onCancel={() => setNote(null)} />;

  /** While marking for the agent, the round's pill, the ticks and the
   * agent's question card wait behind the head's **Agent** badge — a sheet
   * over the palette, opened by the badge only, never by itself
   * (`docs/done/markup_notes_style_plan.md`). Reading, they show as before. */
  const agentTucked = marking && !own;
  // A listed round waiting for Make these changes is a question to the
  // reader too: it counts, or the go-ahead hides behind a dot.
  const agentCount = asks.reduce((sum, ask) => sum + ask.questions.length, 0) + tickedGroups.length + (applyNow ? 1 : 0);
  /** The ✓ badges and `?` pins draw on the pages only while the agent's
   * sheet is open — or always, reading. */
  const agentShown = !agentTucked || agentOpen;
  const agentAttention = !!submitted && (asking || applyNow || undoNow || !!pillReload);
  const questionsCard = cardShown && object && <MarkupQuestionsCard tabId={askTab} markup={{ projectId, id: object.id }} tabLabel={tabLabel} asks={asks} online={online} focus={questionFocus}
    onShowPin={isPdf ? showPin : undefined} onAnswered={questionsAnswered} onClosed={dropAsk} onRefresh={refreshAsks} onBusy={setQuestionBusy} />;
  /** The live round's number, and the earlier rounds the live round's Undo
   * (or the sheet's) puts back too. */
  const roundsNow = history.present.sent?.rounds ?? past.length + 1;
  const alsoUndone = submitted?.undo ? roundNumbers(undoLogIds(submitted.undo).slice(1), past, submitted, roundsNow) : [];
  const sheetAlso = undoSheet ? roundNumbers(undoSheet.logIds.slice(1), past, submitted, roundsNow) : [];
  const agentItems = <>
    {submitted && roundWords && <div className={`markup-round ${submitted.phase}`} role="status">
      {glyph && <span className={`agent-status ${glyph}`} aria-hidden="true"><span className="agent-status-glyph">{AGENT_STATUS_GLYPH[glyph]}</span></span>}
      <span className="markup-round-words">{roundWords}</span>
      {roundUntested && <span className="untested">{t("mobile.outbox.untested")}</span>}
      {asking && dialog && <span className="markup-round-dialog">{t("mobile.markup.round.dialog", { line: dialog })}</span>}
      {onSend && toChat && <button className={asking ? "markup-submit markup-chat" : "outbox-action markup-chat"} onClick={() => toChat({ scope, file, place, folder })}
        title={t(asking ? "mobile.markup.answerInChatTitle" : "mobile.markup.toChatTitle")}>
        {t(asking ? "mobile.markup.answerInChat" : "mobile.markup.toChat")}
        {(asking ? isUntested("mobile.markup.tabDialog") : isUntested("mobile.markup.chatLink")) && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </button>}
      {applyNow && <button className={reloadPrimary ? "outbox-action markup-apply" : "markup-submit markup-apply"} disabled={reloading || sending !== null || !online}
        onClick={() => void apply()} title={t("mobile.markup.applyTitle")}>{t("mobile.markup.apply")}{isUntested("mobile.markup.apply") && <span className="untested">{t("mobile.outbox.untested")}</span>}</button>}
      {undoNow && <button className={reloadPrimary ? "outbox-action markup-apply" : "markup-submit markup-apply"} disabled={undoBusy || reloading || sending !== null || !online}
        onClick={() => void askUndo()} title={t("mobile.markup.undoRoundTitle")} aria-label={t("mobile.markup.undoRoundTitle")}>{t("mobile.markup.undoRound")}{isUntested("mobile.markup.undo") && <span className="untested">{t("mobile.outbox.untested")}</span>}</button>}
      {pillReload && <button className={reloadPrimary ? "markup-submit markup-reload" : "outbox-action markup-reload"} disabled={reloading || sending !== null}
        onClick={() => void reload()}>{t("mobile.markup.reload")}</button>}
    </div>}
    {undoNow && alsoUndone.length > 0 && <p className="markup-rounds-note" role="status">{t("markupRounds.undoAlso", { rounds: alsoUndone.join(", ") })}</p>}
    <RoundsList past={past} live={submitted} current={roundsNow} log={history.present.sent?.log}
      disabled={undoBusy || reloading || sending !== null || !online} onUndo={(row) => void askUndo(row)} />
    {ticked.length > 0 && <div className="markup-round markup-ticks" role="status">
      <span className="agent-status done" aria-hidden="true"><span className="agent-status-glyph">{AGENT_STATUS_GLYPH.done}</span></span>
      <span className="markup-round-words">{t("mobile.markup.ticks.done", { count: tickedGroups.length })}</span>
      {isUntested("mobile.markup.ticks") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      <button className="outbox-action markup-approve-all" disabled={sending !== null} onClick={approveAllTicked}
        title={t("mobile.markup.ticks.approveAllTitle")}>{t("mobile.markup.ticks.approveAll")}</button>
    </div>}
    {noUndo && submitted && <p role="status">{t("mobile.markup.noUndo", { reason: t(NO_UNDO_KEYS[noUndo] ?? "mobile.markup.noUndo.other") })}</p>}
    {undoNote && <p role={undoNote.alert ? "alert" : "status"}>{undoNote.text}</p>}
    {reloadNote && <p role="status">{t(reloadNote)}</p>}

  </>;

  // Beside the files library's folder only while reading: marking takes the
  // whole screen.
  const besideFolder = paned && !marking;
  return <div className={`outbox-viewer markup-view${reading ? " markup-reader" : ""}${marking ? " marking" : ""}${cardShown && !agentTucked ? " has-questions" : ""}${besideFolder ? " paned" : ""}`} role="dialog" aria-modal={!besideFolder}
    aria-label={marking ? t(redacting ? "mobile.redact.title" : annotating ? "mobile.remarks.title" : "mobile.markup.title", { name: sentName(file) }) : sentName(file)}>
    <div className="outbox-viewer-head">
      <button className="sheet-close" onClick={() => (marking ? done(false, true) : onClose())} aria-label={t("mobile.outbox.close")} disabled={sending !== null}><CloseIcon size="1em" /></button>
      <div className="outbox-viewer-title">
        {/* With more than one markup open in the project, the name opens their
            list, this one checked; picking another switches in place. */}
        {switchable
          ? <h2><button className="markup-switcher" onClick={() => setMarkupsSheet(true)} aria-haspopup="dialog"
            title={t("mobile.markups.switchTitle")}>{sentName(file)} ▾{isUntested("mobile.markup.nav") && <span className="untested">{t("mobile.outbox.untested")}</span>}</button></h2>
          : <h2>{sentName(file)}</h2>}
        <small>
          {marking
            ? t(redacting ? "mobile.redact.subtitle" : annotating ? "mobile.remarks.subtitle" : "mobile.markup.subtitle")
            : `${sizes && isPdf ? `${t("mobile.outbox.pdfPage", { n: current, count: sizes.length })} · ` : ""}${formatBytes(file.size)}`}
          {untested && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </small>
      </div>
      {marking ? <>
        {!own && onSend && pickModel && <button className="outbox-action markup-model" onClick={pickModel} disabled={agent === "working" || sending !== null || !online}
          aria-haspopup="dialog" title={t("mobile.markup.modelTitle")} aria-label={t("mobile.markup.modelTitle")}>
          {agentModel ?? t("terminal.reader.model")} ▾{isUntested("mobile.markup.model") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>}
        {redacting
          ? <button className="markup-submit" disabled={!areas.length || !loaded || sending !== null || reloading || !canRedact} onClick={() => void makeCopy()} title={t("mobile.redact.makeTitle")}>
            {t("mobile.redact.make")}{isUntested("mobile.redact") && <span className="untested">{t("mobile.outbox.untested")}</span>}
          </button>
          : annotating
          ? <button className="markup-submit" disabled={!sendable.length || sending !== null || reloading || !online || note !== null} onClick={() => void saveToPdf()} title={t("mobile.remarks.saveTitle")}>
            {t("mobile.remarks.save")}{isUntested("mobile.remarks") && <span className="untested">{t("mobile.outbox.untested")}</span>}
          </button>
          : <>
            <button className={`outbox-action markup-agent${agentOpen ? " selected" : ""}${agentAttention ? " is-attention" : ""}`}
              aria-expanded={agentOpen} aria-pressed={agentOpen} onClick={() => setAgentOpen((open) => !open)} title={t("pdfMarkup.agentTitle")}>
              {t("pdfMarkup.agent")}
              {agentCount > 0 && <span className="markup-agent-count">{agentCount}</span>}
              {agentCount === 0 && agentAttention && <span className="markup-agent-dot" aria-hidden="true" />}
            </button>
            {/* A message goes with the marks: one tap from the main button's side,
                shown as set once it holds text. */}
            <button className={`outbox-action markup-message${message.trim() ? " selected" : ""}`} aria-pressed={message.trim() !== ""} disabled={sending !== null}
              onClick={() => setMessageOpen(true)} title={t(message.trim() ? "markupMessage.added" : "markupMessage.label")} aria-label={t("markupMessage.label")}>
              <MessageIcon size={16} />
              {message.trim() && <span className="markup-agent-dot" aria-hidden="true" />}
            </button>
            <button className="markup-submit" disabled={!sendable.length || sending !== null || reloading || !online} onClick={() => void submit()} title={t("mobile.markup.submitTitle")}>
            {t("mobile.markup.submit")}
          </button>
          </>}
        {narrow && stepButtons("outbox-action markup-step")}
        <button className="outbox-action markup-done" onClick={() => done()} disabled={sending !== null}>{t("mobile.markup.done")}</button>
      </> : <>
        {canMark && <button className={`outbox-action markup-toggle${empty ? "" : " has-marks"}`} onClick={() => setMarking(true)}
          aria-label={t("mobile.markup.openFile", { name: sentName(file) })}>{t("mobile.markup.open")}</button>}
        {canAnnotate && <button className={`outbox-action markup-toggle${pending.remarks ? " has-marks" : ""}`} onClick={() => switchLayer("remarks")}
          title={t("mobile.remarks.openTitle")} aria-label={t("mobile.remarks.openFile", { name: sentName(file) })}>{t("mobile.remarks.open")}</button>}
        {canRedact && <button className={`outbox-action markup-toggle${pending.redact ? " has-marks" : ""}`} onClick={() => switchLayer("redact")}
          title={t("mobile.redact.openTitle")} aria-label={t("mobile.redact.openFile", { name: sentName(file) })}>{t("mobile.redact.open")}</button>}
        {reader?.actions}
        {printable && <button className="outbox-action" disabled={printing !== null} onClick={() => void print()}
          aria-label={t("mobile.outbox.printFile", { name: sentName(file) })}>{t("mobile.outbox.print")}</button>}
        {printable && isUntested("mobile.outbox.print") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </>}
    </div>
    <div className="markup-notes">
      {!agentTucked && agentItems}
      {storage === "pending" && <p role="status">{t("mobile.markup.pending")}</p>}
      {storage === "unsaved" && <p role="status">{t(redacting ? "mobile.redact.unsaved" : annotating ? "mobile.remarks.unsaved" : "mobile.markup.unsaved")}</p>}
      {savedElsewhere && <p role="status">{t("mobile.markup.savedElsewhere")}</p>}
      {marking && !own && message.trim() && <p role="status" className="markup-message-line">{t("markupMessage.added")}
        <button className="outbox-action" disabled={sending !== null} onClick={() => setMessage("")}>{t("markupMessage.clear")}</button></p>}
      {changed && <p role="status">{t("mobile.markup.changed")}</p>}
      {marking && !own && !onSend && newTab && !openedTab && <p role="status">{t("mobile.markup.newTabNote")}{isUntested("mobile.markup.newTab") && <span className="untested">{t("mobile.outbox.untested")}</span>}</p>}
      {/* The tab the card's earlier rounds went to says so while marking, as
          a tab this view opened says it from its Submit on. */}
      {!onSend && newTab && openedTab && (openedTab !== linkedTab || marking || submitted) && <p role="status" className="markup-opened-tab">
        {openedTab === linkedTab
          ? t("mobile.markup.linkedTab", { label: openedTab.label })
          : t("mobile.markup.newTabOpened", { label: openedTab.label })}
        <button className={asking ? "markup-submit" : "outbox-action"} onClick={() => newTab.show(openedTab, { scope, file, place, folder })}>{t("mobile.markup.openNewTab")}</button>
        {(openedTab === linkedTab ? isUntested("mobile.markup.tabs") : isUntested("mobile.markup.newTab")) && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </p>}
      {marking && leftOut > 0 && <p role="status">{t(leftOut === 1 ? "mobile.markup.leftOutOne" : "mobile.markup.leftOut", { count: leftOut })}</p>}
      {limitHit && <p role="alert">{t("mobile.markup.limit")}</p>}
      {redacting && !madeCopy && sending === null && areaCount > 0 && <p role="status">{t("mobile.redact.pending", { areas: areaCount, pages: areas.length })}</p>}
      {madeCopy && <div role="status" className="markup-round">
        <span className="markup-round-words">{t("mobile.redact.ready", { name: madeCopy.file.name, size: formatBytes(madeCopy.file.size) })}</span>
        {shareAs(copyRow(madeCopy.file)) && <button className="outbox-action" onClick={() => void shareCopy(madeCopy.file)}>{t(openingOutsideStrands() ? "mobile.outbox.saveOrShare" : "mobile.outbox.share")}</button>}
        {!openingOutsideStrands() && <button className="outbox-action" onClick={() => downloadCopy(madeCopy.file)}>{t("mobile.outbox.save")}</button>}
        {projectFiles && file.ref && uploadsOpen && <button className="outbox-action" disabled={madeCopy.busy || !online} onClick={() => void keepCopy(madeCopy.file)} title={t("mobile.redact.keepTitle")}>{t("mobile.redact.keep")}</button>}
      </div>}
      {madeCopy?.note && <p role={madeCopy.alert ? "alert" : "status"}>{madeCopy.note}</p>}
      {sending && <p role="status">{sending}</p>}
      {sendFailure && <p role="alert">{sendFailure}
        {annotating && remarksChanged && <button className="outbox-action markup-reload" disabled={reloading || sending !== null}
          onClick={() => { setRemarksChanged(false); setSendFailure(null); void reload(); }}>{t("mobile.markup.reload")}</button>}
      </p>}
      {failure && <p role="alert">{t(FAILURE_KEYS[failure])}</p>}
      {reader?.alert && <p role="alert">{reader.alert}</p>}
      {share?.failed && !reader?.alert && <p role="alert">{t("mobile.outbox.shareError")}</p>}
      {printing && <p role="status">{t("mobile.outbox.printing", { n: printing.n, count: printing.count })}</p>}
      {printFailure && <p role="alert">{printFailure}</p>}
    </div>
    <div ref={scroller} className={`markup-scroller${fingerDrawsRef.current ? " finger-draws" : ""}`}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onPointerDown={(event) => {
        setPopover(null);
        // The gap between pages, or the margin: a tap outside the open note saves it.
        if (note && !(event.target as Element).closest(".markup-note-editor, .markup-page-layer")) saveNote(note.text);
      }}>
      {isPdf ? <>
        {!sizes && !failure && <p className="markup-loading">{download && download.total > 0
          ? t("mobile.markup.downloading", { got: formatBytes(download.got), size: formatBytes(download.total) })
          : t("mobile.markup.loading")}</p>}
        {sizes && <div ref={pagesBox} className="markup-pages" style={{ width: cssWidth, height: contentHeight, marginLeft: insetAt(zoom) }}>
          {sizes.map((size, i) => {
            const n = i + 1;
            const spot = places[i];
            const shown = alive.includes(n);
            return <div key={n} className="markup-page" style={{ top: spot.top, width: cssWidth, height: spot.height }} aria-label={t("mobile.markup.page", { n })}>
              {shown && <>
                <PagePicture picture={pictures[n]} />
                {!pictures[n] && <span className="markup-page-note">{t(pageFailures.has(n) ? "mobile.markup.pageFailed" : "mobile.markup.pageLoading", { n })}</span>}
                {layerCanvas(n, size)}
              </>}
              {agentShown && tickLayer(n, size)}
              {agentShown && pinLayer(n, size)}
              {noteEditor(n, size)}
            </div>;
          })}
        </div>}
        {!failure && <iframe key={generation} ref={frame} className="markup-frame" title="pdf" sandbox="allow-scripts" src={pdfFrameUrl()} />}
      </> : <div ref={pagesBox} className="markup-pages markup-picture" style={{ width: cssWidth, marginLeft: insetAt(zoom) }}>
        <div className="markup-page" style={sizes ? { width: cssWidth, height: cssWidth * sizes[0][1] / sizes[0][0] } : { width: cssWidth }}>
          {isModel && !shot && !failure && <p className="markup-loading">{t("mobile.markup.loading")}</p>}
          {(!isModel || shot) && <img ref={pictureImage} src={shot?.url ?? url} alt={sentName(file)} draggable={false}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (naturalWidth > 0 && naturalHeight > 0) setSizes([[naturalWidth, naturalHeight]]);
              else setFailure("picture");
            }}
            onError={() => setFailure("picture")} />}
          {sizes && layerCanvas(1, sizes[0])}
          {sizes && agentShown && tickLayer(1, sizes[0])}
          {sizes && noteEditor(1, sizes[0])}
        </div>
      </div>}
      {/* The eraser's reach while it rubs (`showRing`). */}
      <span ref={ring} className="markup-eraser-ring" aria-hidden="true" hidden />
    </div>
    {(marking || cardShown || jumpShown) && <div className="markup-palette">
      {/* Previous / Next mark: a pair at the right edge, above the card and
          the tools — the toolbar's own look, stood on end. */}
      {jumpShown && <div className="markup-toolbar markup-jump" role="group" aria-label={t("mobile.markup.jump")}>
        <button onClick={() => jumpTo(previousStop)} disabled={previousStop === undefined}
          aria-label={t("mobile.markup.prevMark")} title={t("mobile.markup.prevMark")}><span aria-hidden="true">↑</span></button>
        <button onClick={() => jumpTo(nextStop)} disabled={nextStop === undefined}
          aria-label={t("mobile.markup.nextMark")} title={t("mobile.markup.nextMark")}><span aria-hidden="true">↓</span></button>
      </div>}
      {!agentTucked && questionsCard}
      {marking && <>
      {agentOpen && agentTucked && <div className="markup-popover markup-agent" role="group" aria-label={t("pdfMarkup.agent")}>
        {agentItems}
        {questionsCard}
        {!submitted && !past.length && !ticked.length && !cardShown && !noUndo && !undoNote && !reloadNote && <p className="markup-pen-meaning">{t("pdfMarkup.agentNothing")}</p>}
        {isUntested("mobile.markup.agentSheet") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </div>}
      {popover === "colors" && <div className="markup-popover markup-pen" role="group"
        aria-label={t("mobile.markup.options", { tool: t(own ? `mobile.markup.tool.${tool}` as TranslationKey : DOCK_LABEL_KEYS[dockToolOf(tool)]) })}>
        {/* Saved pens: one tap arms one, a hold takes it out. */}
        {!own && (slot === "ink" || slot === "highlight") && <div className="markup-pen-row markup-presets" role="group" aria-label={t("mobile.markup.presets")}>
          {pen.presets.map((preset, i) => {
            // A pen's favourite shows and names its kind — its tip, or dashed / arrow.
            const kind = presetKind(preset);
            return <button key={i} className={`markup-preset${isArmed(pen, preset) ? " selected" : ""}`} aria-pressed={isArmed(pen, preset)}
              onClick={() => { if (favouriteHeld.current) { favouriteHeld.current = false; return; } setPen((was) => applyPreset(was, preset)); setPopover(null); }}
              onPointerDown={() => holdFavourite(i)} onPointerUp={releaseFavourite} onPointerLeave={releaseFavourite} onContextMenu={(event) => event.preventDefault()}
              aria-label={kind ? t("mobile.markup.presetKind", { n: i + 1, kind: t(PEN_KIND_KEYS[kind]) }) : t("mobile.markup.preset", { n: i + 1 })} title={t("mobile.markup.favouriteHint")}>
              <span className="markup-fav-dot" style={{ background: INK[preset.color], width: preset.tool === "highlight" || preset.tool === "box" ? 18 : 5 + preset.size, height: preset.tool === "highlight" || preset.tool === "box" ? 18 : 5 + preset.size }} aria-hidden="true" />
              {kind && <PenKindIcon kind={kind} size={14} />}
            </button>;
          })}
          <button className="markup-preset markup-preset-add" onClick={() => setPen(savePreset)} aria-label={t("mobile.markup.savePreset")} title={t("mobile.markup.savePreset")}>+</button>
          {isUntested("mobile.markup.dock") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </div>}
        {slot === "proof" && !own && <div className="markup-proof" role="group" aria-label={t("mobile.markup.tool.proof")}>
          {PROOF_PICKS.map((pick) => <button key={pick} className={proofOf(pen) === pick ? "selected" : ""} aria-pressed={proofOf(pen) === pick}
            onClick={() => setPen((was) => armProof(was, pick))}>
            <span aria-hidden="true" className={pick === "strike" || pick === "underline" || pick === "highlight" ? `markup-textmark-glyph is-${pick}` : undefined}>{PROOF_GLYPHS[pick]}</span>
            <span>{t(proofKey(pick))}</span>
          </button>)}
        </div>}
        {tool === "eraser" && <>
          <div className="markup-seg" role="group" aria-label={t("mobile.markup.tool.eraser")}>
            {ERASER_MODES.map((mode) => <button key={mode} className={pen.eraser === mode ? "selected" : ""} aria-pressed={pen.eraser === mode}
              onClick={() => setPen((was) => ({ ...was, eraser: mode }))}>{t(ERASER_MODE_KEYS[mode])}</button>)}
          </div>
          <button role="switch" className="markup-pen-switch" aria-checked={pen.eraseHighlights} onClick={() => setPen((was) => ({ ...was, eraseHighlights: !was.eraseHighlights }))}>
            {t("mobile.markup.eraseHighlights")}<span className="markup-switch" aria-hidden="true" />
          </button>
          {/* After one erasing stroke the tool before the eraser comes back. */}
          <button role="switch" className="markup-pen-switch" aria-checked={pen.eraserReturns} onClick={() => setPen((was) => ({ ...was, eraserReturns: !was.eraserReturns }))}>
            {t("mobile.markup.eraserReturns")}<span className="markup-switch" aria-hidden="true" />
            {isUntested("mobile.markup.ink2") && <span className="untested">{t("mobile.outbox.untested")}</span>}
          </button>
          <p className="markup-pen-meaning">{t("mobile.markup.eraserReturnsHint")}</p>
          <p className="markup-pen-meaning">{t("mobile.markup.quickEraseHint")}</p>
          {isUntested("mobile.markup.areaEraser") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </>}
        {tool === "select" && <>
          {!annotating && <div className="markup-seg" role="group" aria-label={t("mobile.markup.tool.lasso")}>
            {LASSO_MODES.map((mode) => <button key={mode} className={pen.lasso === mode ? "selected" : ""} aria-pressed={pen.lasso === mode}
              onClick={() => setPen((was) => ({ ...was, lasso: mode }))}>{t(mode === "free" ? "mobile.markup.lasso.free" : "mobile.markup.lasso.rect")}</button>)}
          </div>}
          {selected ? <>
            <p className="markup-pen-meaning">{t("mobile.markup.selected", { count: selectedMarks.length })}{isUntested("mobile.markup.tools2") && <span className="untested">{t("mobile.outbox.untested")}</span>}</p>
            {selectedMarks.some((mark) => mark.kind === "ink") && <div className="markup-pen-row" role="group" aria-label={t("mobile.markup.style")}>
              {PEN_STYLES.map((style) => <button key={style} className={`markup-pen-style${selectedStyle === style ? " selected" : ""}`} aria-pressed={selectedStyle === style}
                onClick={() => changeSelected(restyleMarks(history.present, selected.n, selected.indices, { style }))}
                aria-label={t(`mobile.markup.style.${style}` as TranslationKey)} title={t(`mobile.markup.style.${style}` as TranslationKey)}>
                <span aria-hidden="true">{PEN_STYLE_GLYPHS[style]}</span>
              </button>)}
            </div>}
            <div className="markup-pen-row markup-colors" role="group" aria-label={t("mobile.markup.color")}>
              {offeredColors.map((name) => <button key={name} className={`markup-color${shownColor === name ? " selected" : ""}`} aria-pressed={shownColor === name}
                style={{ background: INK[name], ["--swatch" as string]: INK[name] }} onClick={() => pickColor(name)}
                aria-label={t(`mobile.markup.color.${name}` as TranslationKey)} />)}
            </div>
            {/* A comment on the one selected stroke, box or stamp; keyed by the
                mark, so a saved comment (a new mark object) starts afresh. */}
            {commentable && <CommentBox key={markKey(commentable)} comment={commentable.comment ?? ""} onSave={saveComment} />}
            <div className="markup-pen-row markup-pen-actions">
              <button onClick={copySelected}>{t("mobile.markup.copy")}</button>
              <button onClick={deleteSelected}>{t("mobile.markup.deleteSelected")}</button>
            </div>
          </> : <p className="markup-pen-meaning">{t("mobile.markup.lassoHint")}{isUntested("mobile.markup.tools2") && <span className="untested">{t("mobile.outbox.untested")}</span>}</p>}
        </>}
        {tool !== "eraser" && tool !== "select" && <>
          {tool === "textmark" && annotating && <div className="markup-pen-row" role="group" aria-label={t("mobile.markup.tool.textmark")}>
            <span className="markup-textmark-glyph is-highlight" aria-hidden="true">ab</span>
          </div>}
          {/* The pen's kinds in one row: its three tips, the dashed line, the arrow. */}
          {tool === "ink" && <>
            <div className="markup-proof markup-kinds" role="group" aria-label={t("mobile.markup.penKind")}>
              {PEN_KINDS.map((kind) => <button key={kind} className={penKindOf(pen) === kind ? "selected" : ""} aria-pressed={penKindOf(pen) === kind}
                onClick={() => setPen((was) => armPenKind(was, kind))}>
                <PenKindIcon kind={kind} size={20} />
                <span>{t(PEN_KIND_KEYS[kind])}</span>
              </button>)}
            </div>
            {isUntested("mobile.markup.ink2") && <span className="untested">{t("mobile.outbox.untested")}</span>}
          </>}
          {(tool === "ink" || tool === "highlight" || (tool === "textmark" && textMark !== "highlight")) && <label className="markup-size">
            <span>{t("mobile.markup.size")}</span>
            <input type="range" min={SIZE_MIN} max={SIZE_MAX} step={1} value={pen.size} aria-label={t("mobile.markup.size")}
              onChange={(event) => setPen((was) => ({ ...was, size: clampSize(Number(event.target.value)) }))} />
            <span className="markup-more-value">{pen.size}</span>
          </label>}
          <div className="markup-pen-row markup-colors" role="group" aria-label={t("mobile.markup.color")}>
            {offeredColors.map((name) => <button key={name} className={`markup-color${color === name ? " selected" : ""}`} aria-pressed={color === name}
              style={{ background: INK[name], ["--swatch" as string]: INK[name] }} onClick={() => setColor(name)}
              aria-label={t(`mobile.markup.color.${name}` as TranslationKey)} />)}
          </div>
          {tool === "highlight" && <>
            <button role="switch" className="markup-pen-switch" aria-checked={pen.straight} onClick={() => setPen((was) => ({ ...was, straight: !was.straight }))}>
              {t("mobile.markup.straight")}<span className="markup-switch" aria-hidden="true" />
            </button>
            <p className="markup-pen-meaning">{t("mobile.markup.highlightHint")}</p>
          </>}
          {tool === "ink" && isUntested("mobile.markup.pen") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </>}
      </div>}
      {popover === "more" && <div className="markup-popover markup-more">
        {/* Not over blackouts: it hands over the file as stored, words and all. */}
        <button onClick={() => { setPopover(null); setMarksOpen(true); }}>
          <span aria-hidden="true">☰</span>{t("mobile.markup.marks")}
          <span className="markup-more-value">{marksTotal}</span>
        </button>
        {share && !redacting && <button onClick={() => { setPopover(null); share.run(); }} disabled={share.busy}>
          <span aria-hidden="true">⇪</span>{t(share.ready ? "mobile.outbox.shareReady" : "mobile.outbox.share")}
          {isUntested("mobile.markup.share") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>}
        <button onClick={() => { if (!stepNow()) return; setHistory((now) => commit(now, clearPage(now.present, current, showSent))); setPopover(null); }}
          disabled={!canStep || (!history.present.pages[current] && !(showSent && history.present.sent?.pages[current]))}>
          <span aria-hidden="true">⌧</span>{t("mobile.markup.clearPage", { n: current })}
        </button>
        {/* Every page at once — one step, so Undo brings it all back. */}
        <button onClick={() => { if (!stepNow()) return; setHistory((now) => commit(now, clearAll(now.present, showSent))); setPopover(null); }}
          disabled={!canStep || (isEmpty(history.present) && !(showSent && hasSent(history.present)))}>
          <span aria-hidden="true">⌧</span>{t("mobile.markup.clearAll")}
          {isUntested("mobile.markup.clearAll") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>
        {/* The pen's rows only where there is a pen. */}
        {!own && <button onClick={() => { setPen(resetPresets); setPopover(null); }}>
          <span aria-hidden="true">☆</span>{t("mobile.markup.resetPresets")}
        </button>}
        {!own && <button role="switch" aria-checked={pen.snap} onClick={() => setPen((was) => ({ ...was, snap: !was.snap }))}>
          <span aria-hidden="true">⌒</span>{t("mobile.markup.snap")}<span className="markup-switch" aria-hidden="true" />
          {isUntested("mobile.markup.tools2") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>}
        {/* Each tap moves on to the next choice. */}
        {!own && <button onClick={() => setPen((was) => ({ ...was, pressure: cycle(PRESSURE_CURVES, was.pressure) }))}>
          <span aria-hidden="true">◍</span>{t("mobile.markup.pressure")}
          <span className="markup-more-value">{t(`mobile.markup.pressure.${pen.pressure}` as TranslationKey)}</span>
        </button>}
        <button onClick={() => setPen((was) => ({ ...was, palm: cycle(PALM_MODES, was.palm) }))}>
          <span aria-hidden="true">✋</span>{t("mobile.markup.palm")}
          <span className="markup-more-value">{t(`mobile.markup.palm.${pen.palm}` as TranslationKey)}</span>
        </button>
        <p className="markup-pen-meaning">{t("mobile.markup.gesturesHint")}{isUntested("mobile.markup.gestures") && <span className="untested">{t("mobile.outbox.untested")}</span>}{isUntested("mobile.markup.keyboard") && <span className="untested">{t("mobile.outbox.untested")}</span>}</p>
        {!own && canReload && <button onClick={() => { setPopover(null); void reload(); }} disabled={reloading || sending !== null}>
          <span aria-hidden="true">⟳</span>{t("mobile.markup.reload")}{roundUntested && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>}
        {!own && isPdf && <button role="switch" aria-checked={autoReload} onClick={toggleAutoReload}>
          <span aria-hidden="true">⟳</span>{t("mobile.markup.autoReload")}<span className="markup-switch" aria-hidden="true" />
          {isUntested("mobile.markup.autoReload") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>}
        {!own && <button role="switch" aria-checked={subagents} onClick={toggleSubagents}>
          <span aria-hidden="true">⑂</span>{t("mobile.markup.subagents")}<span className="markup-switch" aria-hidden="true" />
          {isUntested("mobile.markup.subagents") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>}
        {!own && sentShown && <button role="switch" aria-checked={showSent} onClick={() => setShowSent((shown) => !shown)}>
          <span aria-hidden="true">◌</span>{t("mobile.markup.showSent")}<span className="markup-switch" aria-hidden="true" />
        </button>}
        {!own && sentShown && <button disabled={!canStep} onClick={() => { if (!stepNow()) return; setHistory((now) => commit(now, clearSent(now.present))); setPopover(null); }}>
          <span aria-hidden="true">⌧</span>{t("mobile.markup.clearSent")}
        </button>}
        {/* The whole markup, for every view and tab: after a confirm. */}
        {!own && objectId && <button className="markup-more-danger" onClick={askFinish} disabled={sending !== null || finishBusy}>
          <span aria-hidden="true">✓</span>{t("mobile.markups.finishMenu")}
          {isUntested("mobile.markup.objects") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </button>}
      </div>}
      {/* What needs the reader next, one tap at a time (`nextChip`). */}
      {!popover && chip && <button className="markup-next-chip" onClick={pressChip}>
        {chip.kind === "question" ? t("mobile.markups.chipQuestion", { n: chip.at + 1, count: chip.count })
          : chip.kind === "review" ? t("mobile.markups.chipReview", { count: chip.count })
          : t("mobile.markups.chipNext", { name: chip.name })} ›
        {isUntested("mobile.markup.nav") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </button>}
      {/* Where these marks will go, while the layer has none. */}
      {!popover && loaded && empty && <p className="markup-hint markup-destination">
        {t(redacting ? "mobile.redact.destination" : annotating ? "mobile.remarks.destination" : "mobile.markup.destination")}
        {isUntested("mobile.markup.modes") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </p>}
      {/* What a two- or three-finger double tap did, a moment. */}
      {toast && <p className="markup-hint markup-toast" role="status">
        {toast.page
          ? <button className="markup-toast-jump" title={t("mobile.markup.toastJump")}
            onClick={() => { const place = places[toast.page! - 1]; if (place) jumpTo(Math.max(0, place.top - GAP)); }}>{toast.text}</button>
          : (toast.text ?? t(toast.action === "undo" ? "mobile.markup.undone" : "mobile.markup.redone"))}
        {isUntested("mobile.markup.stepUndo") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </p>}
      {!popover && tool === "text" && !note && <p className="markup-hint">{t("mobile.markup.textHint")}{isUntested("mobile.markup.notes") && <span className="untested">{t("mobile.outbox.untested")}</span>}</p>}
      {!popover && redacting && tool !== "eraser" && <p className="markup-hint">
        {t(tool === "box" ? "mobile.redact.boxHint" : pageRuns[current]?.length === 0 ? "mobile.redact.noText" : "mobile.redact.wordsHint")}
      </p>}
      {!popover && !redacting && tool === "textmark" && <p className="markup-hint">
        {t(!isPdf || pageRuns[current]?.length === 0 ? "mobile.markup.noText" : "mobile.markup.textMarkHint")}{isUntested("mobile.markup.tools2") && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </p>}
      {!popover && tool === "stamp" && <p className="markup-hint">{t("mobile.markup.stampHint")}{isUntested("mobile.markup.tools2") && <span className="untested">{t("mobile.outbox.untested")}</span>}</p>}
      {!popover && tool === "select" && <p className="markup-hint">
        {selected ? t("mobile.markup.selected", { count: selectedMarks.length }) : t("mobile.markup.lassoHint")}{isUntested("mobile.markup.tools2") && <span className="untested">{t("mobile.outbox.untested")}</span>}
        {(selected ? isUntested("mobile.markup.resize") : isUntested("mobile.markup.picking")) && <span className="untested">{t("mobile.outbox.untested")}</span>}
      </p>}
      {!popover && tool === "eraser" && <p className="markup-hint">{t(pen.eraser === "area" ? "mobile.markup.eraserAreaHint" : pen.eraser === "partial" ? "mobile.markup.eraserHint" : "mobile.markup.quickEraseHint")}{isUntested("mobile.markup.eraser") && <span className="untested">{t("mobile.outbox.untested")}</span>}</p>}
      <div className="markup-toolbar" role="toolbar" aria-label={t("mobile.markup.tools")}>
        {/* Draw or scroll: what a finger does, always in sight. */}
        {mode !== "remarks" && <button className={`markup-finger${fingerDrawsRef.current ? " selected" : ""}`} aria-pressed={fingerDrawsRef.current} onClick={togglePenOnly}
          title={t(fingerDrawsRef.current ? "mobile.markup.drawTitle" : "mobile.markup.scrollTitle")}
          aria-label={t(fingerDrawsRef.current ? "mobile.markup.drawTitle" : "mobile.markup.scrollTitle")}>
          <span aria-hidden="true">{fingerDrawsRef.current ? "✎" : "☝"}</span>
          <small>{t(fingerDrawsRef.current ? "mobile.markup.draw" : "mobile.markup.scroll")}</small>
        </button>}
        {mode !== "remarks" && <span className="markup-toolbar-rule" aria-hidden="true" />}
        {ownTools
          ? ownTools.map((name) => <button key={name} aria-pressed={tool === name} className={tool === name ? "selected" : ""}
            onClick={() => pickTool(name)} aria-label={toolName(name)} title={toolName(name)}>
            {name === "eraser" ? <EraserIcon />
              : name === "textmark" ? <span className="markup-textmark-glyph is-highlight" aria-hidden="true">ab</span>
              : <span aria-hidden="true">{name === "box" ? "▭" : name === "text" ? "T" : "↖"}</span>}
          </button>)
          : DOCK_TOOLS.map((name) => <button key={name} aria-pressed={slot === name} aria-expanded={slot === name ? popover === "colors" : undefined}
            className={slot === name ? "selected" : ""} onClick={() => pressSlot(name)}
            aria-label={t(DOCK_LABEL_KEYS[name])} title={t(DOCK_LABEL_KEYS[name])}>
            <DockIcon tool={name} size={20} />
          </button>)}
        <span className="markup-toolbar-rule" aria-hidden="true" />
        {!narrow && stepButtons("")}
        <button aria-expanded={popover === "more"} onClick={() => setPopover((open) => (open === "more" ? null : "more"))}
          aria-label={t("mobile.markup.more")} title={t("mobile.markup.more")}><span aria-hidden="true">⋯</span></button>
      </div>
      </>}
    </div>}
    {marksOpen && marking && <MarksSheet title={t("mobile.markup.marksTitle", { name: sentName(file) })} layer={history.present} wordsOf={wordsOfRow}
      onJump={jumpToMark} onRemove={removeRow} onClose={() => setMarksOpen(false)} />}
    {leaving && own && <OptionSheet
      title={t("mobile.markup.leaveTitle")}
      note={{ text: t(redacting ? "mobile.redact.leaveNote" : "mobile.remarks.leaveNote") }}
      options={[
        { key: "save", label: t(redacting ? "mobile.redact.make" : "mobile.remarks.save"), current: false },
        { key: "keep", label: t("mobile.markup.leaveKeep"), description: t("mobile.markup.leaveKeepHint"), current: false },
        { key: "discard", label: t("mobile.markup.leaveDiscard"), description: t("mobile.markup.leaveDiscardHint"), current: false, danger: true },
      ]}
      waiting=""
      busy={false}
      onPick={(choice) => void leave(choice)}
      onClose={() => setLeaving(false)}
    />}
    {messageOpen && marking && !own && <MessageSheet value={message} room={markupMessageRoom(readMarkupInstruction(), readMarkupDirect())}
      onChange={setMessage} onClose={() => setMessageOpen(false)} />}
    {markupsSheet && switchable && <MarkupsSheet projectId={projectId} current={objectId ?? undefined} onClose={() => setMarkupsSheet(false)}
      actions={{ onOpen: switchTo }} />}
    {finishConfirm && <ConfirmSheet confirm={finishConfirm} busy={finishBusy} onClose={() => setFinishConfirm(null)} />}
    {undoSheet && <OptionSheet
      title={t("mobile.markup.undo.confirmTitle")}
      note={{ text: [undoSummary(undoSheet.changes, t), ...(sheetAlso.length ? [t("markupRounds.undoAlso", { rounds: sheetAlso.join(", ") })] : [])].join("\n") }}
      options={[{ key: "undo", label: t("mobile.markup.undo.confirm"), current: false }]}
      waiting=""
      busy={undoBusy}
      onPick={() => void runUndo()}
      onClose={() => setUndoSheet(null)}
    />}
  </div>;
}

/** The selected mark's comment (`setComment`): Save keeps it, Remove comment
 * takes it off. */
function CommentBox({ comment, onSave }: { comment: string; onSave: (text: string | null) => void }) {
  const t = useT();
  const [text, setText] = useState(comment);
  return <div className="markup-comment">
    <textarea value={text} maxLength={MAX_COMMENT} placeholder={t("mobile.markup.commentPlaceholder")} onChange={(event) => setText(event.target.value)}
      aria-label={t("mobile.markup.comment")} />
    <div className="markup-pen-actions">
      {comment && <button onClick={() => onSave(null)}>{t("mobile.markup.commentRemove")}</button>}
      <button onClick={() => onSave(text)} disabled={!text.trim() || text.trim() === comment}>{t("mobile.markup.commentSave")}</button>
    </div>
  </div>;
}
