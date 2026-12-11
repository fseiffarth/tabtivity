/**
 * **Mark up**, as a viewer hosts it (`PdfViewer`, `ImageView`): the mode's one
 * on/off switch and everything that follows from it. Whether the button shows
 * and when it is held back (`markupGate`), the one marking viewer per file per
 * window (the claim, taken over by `enter`), the two ways in and out, the door
 * an on-disk change of the file goes through while marks are on it
 * (`diskChangeAction`), and the way back from the agent tab a round is with
 * (`usePdfMarkupLink`). The marks, rounds and storage are `usePdfMarkup`,
 * called here with `active` = the mode.
 *
 * A host adds only what is its own: `PdfViewer` puts the blackout tool and
 * the page rail away on the way in, `ImageView` focuses its viewport.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent, type KeyboardEvent } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useFileScope, useFileSource, usePaneVisible } from "../../../lib/files/fileAccess";
import {
  claimMarkup,
  diskChangeAction,
  markupGate,
  markupHolder,
  releaseMarkup,
  subscribeMarkupClaims,
  takeMarkup,
} from "../../../lib/viewers/pdfMarkup";
import { isDetachedWindow } from "../../../stores/detachedContext";
import { useSettingsStore } from "../../../stores/settings";
import { usePdfMarkupLink } from "../../../stores/viewers/markupLinks";
import { markupStripKeyUp } from "./PdfMarkupBar";
import { tickBadgesByPage } from "./PdfMarkupTicks";
import { usePdfMarkup } from "./usePdfMarkup";

// Tells two viewers of the same file apart (a split view): each is its own
// claim owner.
let ownerSeq = 0;

export function useMarkupHost({
  kind,
  path,
  name,
  tabKey,
  size,
  pristine,
  dirty = false,
  pageCount,
  docVersion,
  doc,
  picture,
  reload,
  onStale,
}: {
  /** A PDF's pages or a picture (the one page, in its natural pixels). */
  kind: "pdf" | "image";
  /** The file's absolute path, and its name for the agent tab's way back. */
  path: string;
  name: string;
  tabKey?: string;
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
  const [owner] = useState(() => `${kind}markup:${tabKey ?? path}:${++ownerSeq}`);
  const gateInput = { scope, source, detached: isDetachedWindow(), size, pristine, dirty };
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
    isPicture: kind === "image",
  });
  const key = markup.key;
  // The latest of each, for the callbacks below: they are handed to polls and
  // key handlers that outlive a render.
  const markupRef = useRef(markup);
  markupRef.current = markup;
  const hostRef = useRef({ reload, onStale, dirty });
  hostRef.current = { reload, onStale, dirty };

  // One viewer per file per window marks: a second pane on the same file is
  // held back meanwhile (its button says why, and pressing it takes over).
  const holder = useSyncExternalStore(subscribeMarkupClaims, () => (key ? markupHolder(key) : undefined));
  const gate = markupGate({ ...gateInput, claimedElsewhere: holder !== undefined && holder !== owner });
  const allowed = gate.show && gate.blocked === null;
  // The claim lasts while this viewer marks. A claim that another pane holds
  // is not taken here: the gate then says `claimed`, and the effect below
  // leaves.
  useEffect(() => {
    if (!marking || !key) return;
    claimMarkup(key, owner);
    return () => releaseMarkup(key, owner);
  }, [marking, key, owner]);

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
  // Anything that makes the sheets stop being the file's pages ends the mode,
  // and so does another pane taking it over (`takeMarkup`).
  useEffect(() => {
    if (marking && !allowed) leave();
  }, [marking, allowed, leave]);

  const enter = useCallback(() => {
    const m = markupRef.current;
    // Held by another pane (often one out of sight): Mark up moves it here.
    if (m.key) takeMarkup(m.key, owner);
    // An agent tab asks about this file: the strip opens on that tab.
    if (m.askWaiting) m.chooseTarget(m.askWaiting);
    setMarking(true);
  }, [owner]);

  // While a round of these marks is with an agent tab, that tab's prompt strip
  // offers the way back here (`stores/viewers/markupLinks`).
  const linkTarget = marking && markup.round && tabKey ? markup.roundTarget : null;
  usePdfMarkupLink(linkTarget?.ptyId ?? null, linkTarget && tabKey ? { tabKey, name, owner } : null);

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

  return { marking, markingRef, markup, markupRef, gate, enter, leave, reloadUnderMarks, diskChanged, tickBadges, holdProps };
}
