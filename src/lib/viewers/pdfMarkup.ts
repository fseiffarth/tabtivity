/**
 * The desktop PDF viewer's markup mode, the parts with no React in them
 * (`docs/done/pdf_markup_rounds_plan.md` §2.6): when the Mark up button shows and
 * when it is held back, where an on-disk change of the PDF goes while marks are
 * on it, and the typed call into `pdf_markup_submit` with its refusal codes in
 * the reader's words. Two views of one file are two writers of its markup
 * object (`docs/markup_objects_plan.md` decision 9): no claims.
 *
 * The layer itself — marks, rounds, storage, the pill's machine — is the
 * phone's pure core in `mobile-web/src/markup/`, imported as is.
 */
import { invoke } from "@tauri-apps/api/core";
import type { TranslationKey } from "../i18n";
import type { Mark } from "../../../mobile-web/src/markup/layer";
import type { MarkupChange, MarkupId, MarkupKind } from "../../../mobile-web/src/markup/object";
import type { Anchor } from "../../../mobile-web/src/markup/anchors";
import { BOX_SCOPE_PREFIX, ROOT_SCOPE } from "../terminal/ptyId";

/** The largest PDF the backend reads for a bake (`outbox::MAX_OUTBOX_FILE`,
 * what `files::read` serves). */
export const MAX_MARKUP_PDF = 24 * 1024 * 1024;
/** The largest Markdown or HTML file the backend takes for a Submit
 * (`markup_text::MAX_TEXT_SOURCE`). */
export const MAX_MARKUP_TEXT = 4 * 1024 * 1024;

/** Why the Mark up button is not offered, or offered but held back. */
export type MarkupGate =
  | { show: false }
  | { show: true; blocked: null | "arranged" };

/** Whether the backend takes `path` as a text document (`markup_text.rs`
 *  `TEXT_EXTENSIONS`): a viewer can be told to show any file as Markdown. */
export const isMarkupText = (path: string) => /[^/\\]\.(md|markdown|mdown|mkd|mdx|html|htm)$/i.test(path);

/**
 * Whether this viewer offers Mark up. Hidden — not merely disabled — where v1
 * has no answer: the root scope and boxes (no one project's agent tab to send
 * to), a remote project (the bake reads the local tree), a popout window (the
 * scheduler's hold that types the prompt in lives in the main window), and a
 * PDF past what the backend reads. Held back where it would mark the wrong
 * pages: an arrangement that is not the file's own page order, or unsaved
 * edits — sheet *i* must be file page *i*.
 */
export function markupGate(input: {
  scope: string | null;
  source: "remote" | "local" | "none";
  detached: boolean;
  /** The loaded file's size in bytes; `null` until a document is loaded. */
  size: number | null;
  /** The arrangement is the file's own pages, in order, unturned (a picture
   *  has no arrangement: left out, it is). */
  pristine?: boolean;
  dirty?: boolean;
  /** The bound on `size`: `MAX_MARKUP_PDF` unless the kind has its own. */
  maxSize?: number;
  /** A text document's path, where the file must be one by its name too. */
  textPath?: string;
}): MarkupGate {
  const { scope } = input;
  if (!scope || scope === ROOT_SCOPE || scope.startsWith(BOX_SCOPE_PREFIX)) return { show: false };
  if (input.source !== "none" || input.detached) return { show: false };
  if (input.size === null || input.size > (input.maxSize ?? MAX_MARKUP_PDF)) return { show: false };
  if (input.textPath !== undefined && !isMarkupText(input.textPath)) return { show: false };
  if (input.pristine === false || input.dirty) return { show: true, blocked: "arranged" };
  return { show: true, blocked: null };
}

/** Where an on-disk change of the open PDF goes. */
export type DiskChange = "stale" | "markup" | "underMarks" | "reload";

/**
 * The one rule for all three ways the viewer learns its file changed — the
 * mtime poll, a compile's plain re-read request, and a SyncTeX reveal after a
 * compile. Unsaved page edits keep the stale banner they always had. Marks on
 * screen (or a round in flight) take the new pages under them on their own
 * (`underMarks`, Reload PDF's path) — the agent rebuilt the PDF the marks were
 * sent for — unless the setting turned that off (`pdf_markup_auto_reload`) or a
 * note is being typed or a Submit is going out: then the markup strip offers
 * Reload instead. Otherwise the PDF reloads as without markup.
 */
export function diskChangeAction(state: { dirty: boolean; markupHolds: boolean; autoReload?: boolean; noteOpen?: boolean }): DiskChange {
  if (state.dirty) return "stale";
  if (state.markupHolds) return state.autoReload && !state.noteOpen ? "underMarks" : "markup";
  return "reload";
}

// ── The command ───────────────────────────────────────────────────────────

/** One marked page for `pdf_markup_submit` (the phone's own shape, the PNG
 *  inline as standard base64, no `data:` prefix): `layerPng` is the page with
 *  its marks drawn on (`composed`) or the marks alone; `anchors` the page's
 *  words each mark is on (`mobile-web/src/markup/anchors.ts`). */
export type PdfMarkupPage = { n: number; size: [number, number]; marks: Mark[]; layerPng: string; composed?: boolean; anchors?: Anchor[] };
/** `apply`: the agent makes the changes and an undo snapshot backs them;
 *  `list`: it lists them first (**Make these changes**). */
export type PdfMarkupMode = "apply" | "list";
/** `mode` is the one the round got — `apply` only with an `undo` snapshot id
 *  — and `noUndo` why an asked-for `apply` runs as `list` (the phone's codes:
 *  `not_git`, `no_git`, `too_big`, `filtered`, `git_failed`, `not_pdf`). */
export type PdfMarkupResult = {
  prompt: string;
  marked: string | null;
  mode?: PdfMarkupMode;
  undo?: string | null;
  noUndo?: string | null;
  /** The markup object the round was recorded on, its revision after, and
   *  whether the Submit's `markup` change was applied with it (`false`: the
   *  object moved on — the view saves its layer again). Absent from an older
   *  backend. */
  markup?: { id: MarkupId; rev: number; saved: boolean };
};
/** The layer as it is after the Submit (`markSentSnapshot`), as a write on
 *  the markup object (`docs/markup_objects_plan.md` §2.3). */
export type PdfMarkupObjectChange = { base: number | null; change: MarkupChange };

/**
 * Bakes the marked copy of `path` into the project's `.tabtivity/inbox/` and
 * answers the prompt to queue (`commands/pdf_markup.rs`). Rejects with the
 * backend's plain code string (see `markupReasonKey`). `mode` is what
 * Settings → PDF markup → Apply marks directly asks for. `round` (`mintRound`)
 * names the Submit, so the prompt numbers its marks and the agent can tick
 * them off (`markup_done`, `docs/done/markup_tick_approve_plan.md`).
 * `picturePng`: for a picture (the image viewer's Mark up), the picture with
 * its marks drawn on, base64 — what the backend keeps as the marked copy.
 * `objects`: the round's tab (`target`, the schedule target the prompt is
 * queued for) and the markup object's write after the Submit (`markup`) —
 * the backend records the round on the file's object with them.
 */
export function submitPdfMarkup(
  projectId: string,
  path: string,
  pages: PdfMarkupPage[],
  instruction?: string | null,
  ask?: number | null,
  mode?: PdfMarkupMode,
  round?: string,
  picturePng?: string,
  objects?: { target?: string | null; markup?: PdfMarkupObjectChange },
): Promise<PdfMarkupResult> {
  return invoke<PdfMarkupResult>("pdf_markup_submit", {
    projectId,
    path,
    pages,
    ...(picturePng ? { picturePng } : {}),
    ...(instruction ? { instruction } : {}),
    ...(ask != null ? { ask } : {}),
    ...(round ? { round } : {}),
    ...(mode ? { mode } : {}),
    ...(objects?.target ? { target: objects.target } : {}),
    ...(objects?.markup ? { markup: objects.markup } : {}),
  });
}

// ── The undo of an `apply` round (`docs/done/pdf_markup_direct_apply_plan.md`) ──

/** What an undo would do (preview) or did: the project-relative files, how
 *  many more it did not name, and the PDF's fate; `outside` the files changed
 *  elsewhere in the repo (named from its top) that the undo leaves alone, and
 *  how many more (absent from an older backend). */
export type PdfMarkupUndoChanges = {
  files: { path: string; change: "added" | "modified" | "deleted" | "changed" }[];
  more: number;
  pdf: "restored" | "kept" | "none";
  outside?: string[];
  outsideMore?: number;
};
/** How the undo commands refuse: the phone's error codes (`undo_conflict`
 *  with the files changed since, `undo_gone`, `round_not_found`,
 *  `undo_not_ready`, `undo_failed`, `markup_failed`). */
export type PdfMarkupUndoFailure = { code: string; files: string[]; more: number };

/** The round's after-snapshot, each time it finishes (the last one wins). */
export function settlePdfMarkupUndo(projectId: string, undoId: string): Promise<null> {
  return invoke<null>("pdf_markup_undo_settle", { projectId, undoId });
}

/** What an undo would put back. */
export function previewPdfMarkupUndo(projectId: string, undoId: string): Promise<PdfMarkupUndoChanges> {
  return invoke<PdfMarkupUndoChanges>("pdf_markup_undo_preview", { projectId, undoId });
}

/** Puts the round's changes back — or refuses, changing nothing, with the
 *  files changed since (`undo_conflict`). */
export function runPdfMarkupUndo(projectId: string, undoId: string): Promise<PdfMarkupUndoChanges> {
  return invoke<PdfMarkupUndoChanges>("pdf_markup_undo", { projectId, undoId });
}

/** An undo command's refusal, whatever shape it arrived in. */
export function pdfMarkupUndoFailure(error: unknown): PdfMarkupUndoFailure {
  if (error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string") {
    const { code, files, more } = error as { code: string; files?: unknown; more?: unknown };
    return {
      code,
      files: Array.isArray(files) ? files.filter((file): file is string => typeof file === "string") : [],
      more: typeof more === "number" ? more : 0,
    };
  }
  return { code: markupErrorCode(error), files: [], more: 0 };
}

/** What a desktop Submit tells the agent after the file references, as the
 * backend's `markup::DEFAULT_INSTRUCTION` words it — the setting's starting
 * point (the phone keeps the same default, `markupInstruction.ts`). */
export { DEFAULT_MARKUP_INSTRUCTION as DEFAULT_PDF_MARKUP_INSTRUCTION, MAX_MARKUP_INSTRUCTION as MAX_PDF_MARKUP_PROMPT } from "../../../mobile-web/src/markupInstruction";
/** The same for an `apply` round (`markup::DEFAULT_APPLY_INSTRUCTION`), and
 *  the note an Undo puts into the agent's chat — worded once for both hosts. */
export { DEFAULT_MARKUP_APPLY_INSTRUCTION as DEFAULT_PDF_MARKUP_APPLY_INSTRUCTION, markupUndoNote } from "../../../mobile-web/src/markupInstruction";
import { DEFAULT_MARKUP_APPLY_INSTRUCTION, DEFAULT_MARKUP_INSTRUCTION, defaultMarkupInstruction, defaultTextMarkupInstruction } from "../../../mobile-web/src/markupInstruction";

/** The desktop's instruction as a Submit sends it: `null` while it is blank
 *  or either mode's default — the backend then words the round's own. */
export function pdfMarkupInstruction(value: string | undefined | null): string | null {
  const text = pdfMarkupPrompt(value);
  return text === DEFAULT_MARKUP_INSTRUCTION || text === DEFAULT_MARKUP_APPLY_INSTRUCTION ? null : text;
}
import { DEFAULT_MARKUP_ASK, MARKUP_ASK_STOPS } from "../../../mobile-web/src/markupInstruction";
export { DEFAULT_MARKUP_ASK as DEFAULT_PDF_MARKUP_ASK, MARKUP_ASK_STOPS as PDF_MARKUP_ASK_STOPS };
/** Subagent mode's wrapper (`pdf_markup_subagents`), worded once for both. */
export { markupForSubagent } from "../../../mobile-web/src/markupInstruction";

/** The desktop's asking dial as a Submit sends it: a stop 0–4, `null` at the
 * default (or for a stored value that is not a stop). */
export function pdfMarkupAsk(value: number | undefined | null): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < MARKUP_ASK_STOPS && value !== DEFAULT_MARKUP_ASK ? value : null;
}

/** What **Make these changes** sends on the desktop: no `tabtivity-send` line —
 * the viewer reloads the rebuilt file from disk. */
export const DEFAULT_PDF_MARKUP_APPLY = "Make the changes you listed from my marks now: edit the sources the PDF is built from and rebuild it.";

/** The same for a text document (Markdown, HTML): the file is its own source. */
export const DEFAULT_TEXT_MARKUP_APPLY = "Make the changes you listed from my marks now, in the document itself.";

/** **Make these changes** for a markup of `kind`, while the setting is not
 * customised. */
export function defaultApply(kind: MarkupKind): string {
  return kind === "text" ? DEFAULT_TEXT_MARKUP_APPLY : DEFAULT_PDF_MARKUP_APPLY;
}

/** The instruction a typed message is put before while none is customised
 * (`withMarkupMessage`): the kind's own, by mode. */
export function defaultsOf(kind: MarkupKind): (direct: boolean) => string {
  return kind === "text" ? defaultTextMarkupInstruction : defaultMarkupInstruction;
}

/** A prompt setting as it is used: trimmed, `null` when blank. */
export function pdfMarkupPrompt(value: string | undefined | null): string | null {
  const text = value?.trim();
  return text ? text : null;
}

/** A refusal's code, from whatever the call threw: the command rejects with
 * a bare code; queueing the prompt throws an `Error` whose message is one, or
 * the backend's sentence for the per-tab schedule cap. */
export function markupErrorCode(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/at most \d+ schedules/.test(text)) return "schedule_cap";
  return /^[a-z_]+$/.test(text) ? text : "other";
}

const REASONS: Record<string, TranslationKey> = {
  remote_project: "pdfMarkup.reason.remote",
  project_not_found: "pdfMarkup.reason.project",
  project_unavailable: "pdfMarkup.reason.project",
  outside_project: "pdfMarkup.reason.outside",
  hidden_path: "pdfMarkup.reason.hidden",
  file_not_found: "pdfMarkup.reason.gone",
  file_too_large: "pdfMarkup.reason.tooLarge",
  read_failed: "pdfMarkup.reason.read",
  empty_file: "pdfMarkup.reason.read",
  unsupported_source: "pdfMarkup.reason.unsupported",
  invalid_markup: "pdfMarkup.reason.invalid",
  invalid_layer: "pdfMarkup.reason.invalid",
  layer_missing: "pdfMarkup.reason.invalid",
  inbox_full: "pdfMarkup.reason.inboxFull",
  write_failed: "pdfMarkup.reason.write",
  markup_failed: "pdfMarkup.reason.failed",
  message_too_long: "pdfMarkup.reason.tooLong",
  schedule_cap: "pdfMarkup.reason.scheduleCap",
};

/** The words for a refusal code; `other` (with the code) for one this build
 * does not know. */
export function markupReasonKey(code: string): TranslationKey {
  return REASONS[code] ?? "pdfMarkup.reason.other";
}

/** A blob as standard base64, no `data:` prefix — how a layer PNG crosses IPC. */
export function blobBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      const comma = url.indexOf(",");
      resolve(comma >= 0 ? url.slice(comma + 1) : url);
    };
    reader.onerror = () => reject(reader.error ?? new Error("read_failed"));
    reader.readAsDataURL(blob);
  });
}
