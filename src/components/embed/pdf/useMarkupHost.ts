/**
 * **Mark up**, as a viewer hosts it (`PdfViewer`, `ImageView`): the mode's one
 * on/off switch and everything that follows from it. Whether the button shows
 * and when it is held back (`markupGate`), the two ways in and out — and the
 * third: a pending "enter Mark up" request (`openMarkup`: the Markups list,
 * a file's marker, an agent tab's way back) taken once this viewer of that
 * file is shown — the door an on-disk change of the file goes through while
 * marks are on it (`diskChangeAction`), and leaving the mode when the markup
 * object ended by itself. Two viewers of one file are two writers of its
 * markup object (`docs/markup_objects_plan.md` decision 9): no claims. The
 * marks, rounds and storage are `usePdfMarkup`, called here with `active` =
 * the mode.
 *
 * A host adds only what is its own: `PdfViewer` puts the blackout tool and
 * the page rail away on the way in, `ImageView` focuses its viewport,
 * `ModelView` freezes the camera view as the picture it marks. A rendered
 * text document (Markdown, HTML) is hosted by `SheetMarkup.tsx`, which
 * measures its sheets.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useFileScope, useFileSource, usePaneVisible } from "../../../lib/files/fileAccess";
import { diskChangeAction, markupGate, MAX_MARKUP_PDF, MAX_MARKUP_TEXT } from "../../../lib/viewers/pdfMarkup";
import { isDetachedWindow } from "../../../stores/detachedContext";
import { useSettingsStore } from "../../../stores/settings";
import { useMarkupsStore } from "../../../stores/viewers/markups";
import type { ModelViewState } from "../../../../shared/model3d/view";
import { markupStripKeyUp } from "./PdfMarkupBar";
import { tickBadgesByPage } from "./PdfMarkupTicks";
import type { MarkupSheets } from "./markupSheets";
import { usePdfMarkup } from "./usePdfMarkup";

export function useMarkupHost({
  kind,
  path,
  size,
  pristine,
  dirty = false,
  pageCount,
  docVersion,
  doc,
  picture,
  sheets,
  modelView,
  reload,
  onStale,
}: {
  /** A PDF's pages, a picture (the one page, in its natural pixels) or a
   *  frozen view of a 3D model: a picture as far as marking goes. `text`: a
   *  rendered text document, its `sheets` the pages. */
  kind: "pdf" | "image" | "model" | "text";
  /** The file's absolute path. */
  path: string;
  /** The loaded file's size in bytes; `null` until it is loaded. */
  size: number | null;
  /** The sheets are the file's own pages, in order (`markupGate`); a picture
   *  has no arrangement. */
  pristine?: boolean;
  /** Unsaved page edits: Mark up is held back, and a new version of the file
   *  raises the host's own banner (`onStale`) instead of loading. */
  dirty?: boolean;
  pageCount: number;
  /** Bumped by every load of the file. */
  docVersion: number;
  doc?: PDFDocumentProxy | null;
  picture?: HTMLImageElement | null;
  /** `text`: the measured layout, `null` until there is one. */
  sheets?: MarkupSheets | null;
  /** A model's view the picture was rendered from (`usePdfMarkup`). */
  modelView?: ModelViewState | null;
  /** Read the file again, same path. */
  reload: () => void;
  /** A new version arrived over unsaved page edits. */
  onStale?: () => void;
}) {
  const scope = useFileScope();
  const source = useFileSource();
  const visible = usePaneVisible();
  const [marking, setMarking] = useState(false);
  const markingRef = useRef(marking);
  markingRef.current = marking;
  // A model is never read by a Submit (only the picture is sent), so its size
  // does not hold Mark up back as a PDF's does.
  const gateSize = kind === "model" && size !== null ? Math.min(size, MAX_MARKUP_PDF) : size;
  const maxSize = kind === "text" ? MAX_MARKUP_TEXT : MAX_MARKUP_PDF;
  const gateInput = { maxSize, textPath: kind === "text" ? path : undefined, scope, source, detached: isDetachedWindow(), size: gateSize, pristine, dirty };
  const markup = usePdfMarkup({
    projectId: markupGate(gateInput).show ? scope : null,
    scope,
    path,
    active: marking,
    visible,
    pageCount,
    docSize: size,
    docVersion,
    doc,
    picture,
    isPicture: kind === "image" || kind === "model",
    isModel: kind === "model",
    sheets: kind === "text" ? sheets ?? null : undefined,
    modelView,
  });
  // The latest of each, for the callbacks below: they are handed to polls and
  // key handlers that outlive a render.
  const markupRef = useRef(markup);
  markupRef.current = markup;
  const hostRef = useRef({ reload, onStale, dirty });
  hostRef.current = { reload, onStale, dirty };

  const gate = markupGate(gateInput);
  const allowed = gate.show && gate.blocked === null;

  /** Leave the mode: the one way out, whoever asks (the button, Done, Escape,
   *  the blackout tool, the gate). A note still being typed is kept; a new
   *  version of the file held back for the marks is taken now, as it would
   *  have been without them. */
  const leave = useCallback(() => {
    const m = markupRef.current;
    if (m.edit.note) m.edit.saveNote(m.edit.note.text);
    setMarking(false);
    if (!m.stale) return;
    m.clearStale();
    const host = hostRef.current;
    if (host.dirty) host.onStale?.();
    else host.reload();
  }, []);
  // Anything that makes the sheets stop being the file's pages ends the mode.
  useEffect(() => {
    if (marking && !allowed) leave();
  }, [marking, allowed, leave]);

  /** The markup ended by itself while marking — finished elsewhere, emptied
   *  by an approval, its last question closed: the mode is left, and the
   *  toolbar says why until marking starts again. */
  const [endedNote, setEndedNote] = useState(false);
  const endedSeen = useRef(markup.ended);
  useEffect(() => {
    if (markup.ended === endedSeen.current) return;
    endedSeen.current = markup.ended;
    if (!markingRef.current) return;
    leave();
    setEndedNote(true);
  }, [markup.ended, leave]);

  const enter = useCallback(() => {
    setEndedNote(false);
    setMarking(true);
  }, []);

  // A pending "enter Mark up" for this file (`openMarkup`): taken once this
  // viewer is shown and allowed to mark.
  const enterRequest = useMarkupsStore((s) => s.enter);
  const projectId = gate.show ? scope : null;
  useEffect(() => {
    if (!enterRequest || !projectId || !visible || !allowed || marking) return;
    if (useMarkupsStore.getState().takeEnter(projectId, path)) enter();
  }, [enterRequest, projectId, path, visible, allowed, marking, enter]);

  /** **Reload** under the marks: the host's own same-path reload, with the
   *  marks told first. */
  const reloadUnderMarks = useCallback(() => {
    markupRef.current.beforeReload();
    hostRef.current.reload();
  }, []);
  /** The one door for "the file changed on disk", whoever noticed
   *  (`diskChangeAction`): `reload` is the noticer's own way to read it again.
   *  While marking, the new version loads under the marks on its own unless
   *  Settings → PDF markup turned that off, or a note or a Submit is under
   *  way; then the strip offers Reload. */
  const diskChanged = useCallback((reload: () => void) => {
    const m = markupRef.current;
    const holds = m.holdsReload;
    const action = diskChangeAction({
      dirty: hostRef.current.dirty,
      markupHolds: holds,
      // The setting is about marks on the file: not read without them.
      autoReload: holds && (useSettingsStore.getState().settings?.pdf_markup_auto_reload ?? true),
      noteOpen: m.edit.note !== null || m.sending,
    });
    if (action === "stale") hostRef.current.onStale?.();
    else if (action === "markup") m.markStale();
    else {
      // As Reload, but the strip says it happened by itself.
      if (action === "underMarks") m.beforeReload(true);
      reload();
    }
  }, []);

  // The agent's ticks (`markup_done`): a ✓ on each group of ticked sent marks.
  const tickBadges = useMemo(
    () => tickBadgesByPage(markup.edit.base, markup.ticks.groups, markup.ticks.captions),
    [markup.edit.base, markup.ticks.groups, markup.ticks.captions],
  );

  /** For the element the host's keys are bound on: while marking, a held E
   *  (the quick eraser) ends when E is let go, with any modifier and wherever
   *  focus is, and when focus leaves the viewer (its key-up would go
   *  elsewhere). */
  const holdProps = useMemo(
    () => ({
      onKeyUp: (e: KeyboardEvent<HTMLElement>) => {
        if (markingRef.current && markupStripKeyUp(markupRef.current, e)) e.preventDefault();
      },
      onBlur: (e: FocusEvent<HTMLElement>) => {
        if (markingRef.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) markupRef.current.endHold();
      },
    }),
    [],
  );

  return { marking, markingRef, markup, markupRef, gate, enter, leave, reloadUnderMarks, diskChanged, tickBadges, holdProps, endedNote };
}
