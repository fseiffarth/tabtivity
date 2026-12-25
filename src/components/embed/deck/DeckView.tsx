/**
 * The deck editor's shell: load the sidecar and its base PDF, re-anchor, host the
 * rail and the stage, and autosave.
 *
 * **Why this owns its own I/O instead of using `useEditableFile`.** That hook is
 * string-typed end to end and writes on *every* change while dirty — correct for
 * a text editor, wrong for a document mutated by dragging, where it would issue a
 * disk write per pointer frame. It also cannot create a file, and `write_file_text`
 * refuses a path that does not exist. So the deck debounces its own writes and
 * goes through `writeFileBytes`, which may create.
 *
 * **Why there is no save button.** A tab close asks about unsaved work only for
 * the text viewers with autosave off (`lib/tabs/tabCloseGuard`); a deck is
 * not one of them, so it must never *hold* unsaved state. It is small, it is text, and it is under git, which is where the
 * durable undo belongs. Ctrl+Z is the in-session undo; git is the real one.
 *
 * That last paragraph is a promise the code has to keep, and for a while it did
 * not: the debounce's cleanup cancelled the pending write, so closing the tab
 * inside 800 ms of an edit discarded it silently while the toolbar said "Saved"
 * (TODO V #93). The rule now is `dirtyRef` + `deckRef` + a **flush** on unmount
 * and on window close, and the label reads from `dirtyRef` rather than from the
 * in-flight write.
 *
 * **When the deck must NOT be written.** Three cases, all of them ones where an
 * autosave would destroy something (TODO V #94, #100):
 *
 *  - the file declared a newer deck version, or carried an object kind this build
 *    cannot model — writing it back would silently downgrade the file;
 *  - the load produced a parse error — the deck on screen is a blank fallback;
 *  - re-anchoring had to place several content-bearing slides by *order alone*,
 *    which on a manually reordered deck can put layers on the wrong pages.
 *
 * In all three the deck opens read-only-ish behind a banner, and only the
 * author's explicit "open anyway" arms the autosave. Merely *looking* at a deck
 * also no longer rewrites it: `loadedRef` is armed by the first real edit, not by
 * the load.
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { askPopoutRepaint } from "../../../lib/window/popoutRepaint";
import { recallDeckSlide, rememberDeckSlide } from "../../../lib/viewers/deck/lastSlide";
import { invokeTrusted } from "../../../lib/execTrust";
import { open } from "@tauri-apps/plugin-dialog";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { UntestedTag } from "../../common/UntestedTag";
import {
  describeFileErrorKey,
  fileMtime,
  readFileBytes,
  readFileText,
  useFileScope,
  usePaneVisible,
  writeFileBytes,
} from "../../../lib/files/fileAccess";
import { openLinkedFile } from "../fileViewer/openLinked";
import { useViewerState } from "../fileViewer/viewerState";
import { useProjectsStore } from "../../../stores/projects";
import {
  type Deck,
  type DeckObject,
  type ImageObject,
  type ObjectList,
  type Slide,
  DEFAULT_PAGE_HEIGHT,
  DEFAULT_PAGE_WIDTH,
  DUPLICATE_OFFSET,
  alignObjects,
  footerObject,
  duplicateObjects,
  type Interstitial,
  assignClip,
  isVideoInterstitial,
  insertSlide,
  moveClip,
  lowerObjects,
  moveObjects,
  moveSlides,
  sequence,
  newObjectId,
  raiseObjects,
  removeObjects,
  blankSlide,
  distributeObjects,
  duplicateSlideOf,
  removeSlideDurably,
  shapeObjectAt,
  slidePageBox,
  textObjectAt,
  toBack,
  toFront,
  updateObjects,
  updateSlide,
  overlayLeads,
  overlaySteps,
  type Transition,
} from "../../../lib/viewers/deck/model";
import {
  type BasePage,
  parseDeck,
  pdfPathForDeck,
  serializeDeck,
  reattach,
  reconcile,
} from "../../../lib/viewers/deck/sidecar";
import { type TextMetrics, loadMetrics, unencodableIn } from "../../../lib/viewers/deck/fonts";
import type { IconDef } from "../../../lib/viewers/deck/icons";
import {
  type ExportKind,
  exportDeck,
  exportPathFor,
  isAnimatedImage,
  slidesExportPathFor,
} from "../../../lib/viewers/deck/export";
import { applyNotes, notesForPages, parseBeamerNotes } from "../../../lib/viewers/deck/beamerNotes";
import {
  starterTex,
  starterTexFigure,
  texPathForDeck,
  titleFromPath,
} from "../../../lib/viewers/deck/template";
import { getTexCapability, type TexCompileResult } from "../../../lib/viewers/tex/tex";
import { firstTexErrorLine } from "../../../lib/viewers/tex/texPreview";
import { loadBase, renderPage, renderPdfPageToPng } from "./deckBase";
import {
  dirOf,
  exportGifPoster,
  exportVideoPoster,
  figureSource,
  figureTarget,
  gifKey,
  interstitialsOf,
  posterTarget,
  resolveRel,
  texFigureDir,
  useDeckGifs,
  useDeckImages,
  useDeckVideos,
  videoContainerPlayable,
} from "./deckAssets";
import { useDeckFonts } from "./deckFonts";
import { DeckStage } from "./DeckStage";
import { DeckInspector } from "./DeckInspector";
import { DeckAnimate } from "./DeckAnimate";
import { DeckAnimatePlayer, playPlan, playPlanClips, playPlanVideos } from "./DeckAnimatePlayer";
import { DeckNotes } from "./DeckNotes";
import { DeckTexPanel } from "./DeckTexPanel";
import { DeckSlideTex, type SlideTexDraft } from "./DeckSlideTex";
import { useRemoteStatusStore } from "../../../stores/remote/remoteStatus";
import { DeckPresenter } from "./DeckPresenter";
import { useSpeakerWindow } from "./presenter/useSpeakerWindow";
import { DeckThemePanel } from "./DeckThemePanel";
import { IconPicker } from "./IconPicker";
import { slideStopIndex } from "../../../lib/viewers/deck/present";
import { useT } from "../../../lib/i18n";
import { useChordHint } from "../../../lib/shortcuts/shortcutHint";
import { basename } from "../../../lib/paths";
import { useUnsavedWork } from "../../../lib/window/unsavedWork";
import { usePaneSleepHold } from "../../../lib/sleepWhenHidden";
import { useDiskReloadPoll } from "../../../lib/useDiskReloadPoll";
import { ArrowUpRightIcon, ChevronLeftIcon, ChevronRightIcon, PlayIcon, WindowIcon } from "../../common/icons/Icon";
import { SlideNumberField } from "./SlideNumberField";
import { useDialogs } from "../../common/PromptDialogs";
import { FloatingBanners } from "../../common/FloatingBanners";
import { useNearView } from "./useNearView";
import { DeckRailClip, RAIL_SLIDE_ATTR, useRailClips } from "./DeckRailClip";
import { DeckAnimations } from "./DeckAnimations";
import { VIDEO_EXTS } from "../../../lib/viewers/mediaKinds";

/** Bounds for the rail's user-resizable width (px). Wide enough at the max that
 *  a thumbnail is actually legible, narrow enough at the min to stay a rail. */
export const DECK_RAIL_MIN_WIDTH = 84;
export const DECK_RAIL_MAX_WIDTH = 260;
export const DECK_RAIL_DEFAULT_WIDTH = 112;

export function clampRailWidth(w: number): number {
  return Math.min(DECK_RAIL_MAX_WIDTH, Math.max(DECK_RAIL_MIN_WIDTH, Math.round(w)));
}

/** How often a TeX-figure's compiled PDF is checked for a newer mtime — i.e. a
 *  recompile the author ran from the source tab this view opened. Matches the
 *  viewers' own external-change poll (`DISK_RELOAD_POLL_MS`); there is
 *  no reason for a deck's figures to notice a recompile any slower. */
const TEX_FIGURE_POLL_MS = 1500;

/**
 * An asset path relative to the deck's own directory — **including** `..` for a
 * file that sits beside or above it.
 *
 * The model promises a relative `src` so a deck survives being moved or synced
 * (`model.ImageObject`), but the old spelling relativized only files *under* the
 * deck's folder. A figure in `<project>/figures/` picked into a deck living in
 * `<project>/talks/` was stored **absolute** — which breaks the moment the
 * project is synced to a host, moved, or opened on another machine (TODO V #108).
 *
 * Falls back to the absolute path only when the two share no root at all (a
 * different Windows drive), where there genuinely is no relative form.
 */
export function deckRelative(dir: string, absolute: string): string {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const from = norm(dir).split("/").filter((s) => s !== "" && s !== ".");
  const to = norm(absolute).split("/").filter((s) => s !== "" && s !== ".");
  // A shared root is what makes a relative path meaningful at all.
  if (norm(dir) === "" || from[0] !== to[0]) return absolute;
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i += 1;
  const up = from.length - i;
  const rel = [...Array<string>(up).fill(".."), ...to.slice(i)].join("/");
  return rel || ".";
}

/**
 * Is `absolute` somewhere the deck will still be able to *read* it?
 *
 * `read_file_bytes` confines to the scope project's roots, so an image picked
 * from outside the project is stored, rendered once from the picker's own bytes —
 * and then permanently unreadable: a placeholder on the slide and a "not
 * available" warning in every export, with nothing saying why (TODO V #108).
 * Cheaper to refuse the pick with an explanation.
 */
export function withinProject(projectRoot: string | null, absolute: string): boolean {
  if (!projectRoot) return true; // Root scope: the backend decides, not us.
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const root = norm(projectRoot);
  const p = norm(absolute);
  return p === root || p.startsWith(`${root}/`);
}

/** One slide's thumbnail in the rail — its own small component so each row
 *  renders its canvas independently as `doc`/page/size change, the same
 *  "render into a ref'd canvas via an effect" shape `DeckStage` uses for the
 *  full-size page. Lazy: painted only once the row nears the rail's visible part
 *  (`useNearView`), so a long deck opens without rasterising every page. */
function DeckRailThumb({
  doc,
  page,
  width,
  height,
  root = ".deck-rail",
}: {
  doc: PDFDocumentProxy | null;
  page: number;
  width: number;
  height: number;
  /** The scroller it sits in (the rail, or Animate's table of all animations). */
  root?: string;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const near = useNearView(ref, root);
  useEffect(() => {
    const canvas = ref.current;
    if (!near || !canvas || !doc || width <= 0 || height <= 0) return;
    return renderPage(doc, page, canvas, width, height, { release: true });
  }, [near, doc, page, width, height]);
  return <canvas className="deck-rail-thumb" ref={ref} />;
}

/** Width a slide's thumbnail is rendered at in Animate's table of all animations (px). */
const ANIMS_THUMB_WIDTH = 112;

/** How long after the last edit the sidecar is written. Long enough that a
 *  gesture-heavy minute is a handful of writes, short enough that closing the tab
 *  right after an edit still catches it. */
const AUTOSAVE_MS = 800;

/** Arrow-key nudge, as a fraction of the page. Shift multiplies it. */
const NUDGE = 0.002;

export interface DeckViewProps {
  path: string;
  onOpenExternally: () => void;
  tabKey?: string;
  groupId?: string | null;
}

export function DeckView({ path, onOpenExternally, tabKey, groupId }: DeckViewProps) {
  const t = useT();
  const { confirmAction, dialogs } = useDialogs();
  const chordHint = useChordHint();
  const scope = useFileScope();
  const paneVisible = usePaneVisible();
  /** The scope project's own directory — the boundary `read_file_bytes` confines
   *  to, and therefore the boundary an asset pick has to respect (#108). */
  const projectRoot = useProjectsStore(
    (s) => s.projects.find((p) => p.id === scope)?.directory ?? null,
  );
  /** A remote project's host is down: the TeX mode asks SyncTeX nothing. */
  const isRemote = useProjectsStore((s) => !!s.projects.find((p) => p.id === scope)?.remote);
  const hostConnected = useRemoteStatusStore((s) => !!scope && s.byProject[scope]?.ssh === "connected");
  /** Unsaved slide-source drafts (`DeckSlideTex`), kept across slides and modes. */
  const slideTexDrafts = useRef(new Map<string, SlideTexDraft>()).current;
  const railRef = useRef<HTMLDivElement>(null);

  const [deck, setDeck] = useState<Deck | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  /** The base pages of the last load, with their SyncTeX lines: what the
   *  Beamer notes import matches frames to. */
  const basePagesRef = useRef<BasePage[]>([]);
  const [importingNotes, setImportingNotes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** Base pages read so far on the first load: "Opening… page n of N". */
  const [loadProgress, setLoadProgress] = useState<{ done: number; total: number } | null>(null);
  const [slideIndex, setSlideIndex] = useState(0);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [metrics, setMetrics] = useState<TextMetrics | null>(null);
  const [picking, setPicking] = useState<null | "new" | "replace">(null);
  const [mode, setMode] = useState<"design" | "animate" | "notes" | "tex" | "deck">("design");
  const [previewStep, setPreviewStep] = useState(0);
  /** Animate mode's ▶ Play is running on the stage (`DeckAnimatePlayer`). */
  const [playing, setPlaying] = useState(false);
  /** Animate mode shows the slide on the stage, or the table of every slide's
   *  animations in its place (`DeckAnimations`). */
  const [animView, setAnimView] = useState<"slide" | "all">("slide");
  const [presenting, setPresenting] = useState(false);
  // A talk in progress keeps a sleepable pane awake (performance plan §5.3):
  // the presenter (and its audience window) is portaled out of this view, so
  // the tab can be hidden under it — sleeping would end the talk mid-slide.
  usePaneSleepHold(presenting);
  // Present opens the talk in a window of its own beside the editor
  // (`DeckSpeakerApp`), so the project stays editable during it; the in-tab
  // presenter above is the fallback where no window can open.
  const speakerWin = useSpeakerWindow(deck, path, scope);
  const [exporting, setExporting] = useState(false);
  const [generating, setGenerating] = useState(false);
  /** Set when writing this deck back would lose something — see the module note.
   *  Non-null suspends the autosave until the author dismisses it. */
  const [hold, setHold] = useState<string | null>(null);
  /** True once the deck differs from what is on disk. Drives the toolbar label,
   *  which used to read "Saved" for the whole debounce window. */
  const [dirty, setDirty] = useState(false);
  /** Stop to open the presenter on — set by the Present button (#114). */
  const [presentFrom, setPresentFrom] = useState(0);
  /** Bumped to force a reload after the base plate is (re)generated. */
  const [reloadNonce, setReloadNonce] = useState(0);
  const [texAvailable, setTexAvailable] = useState(false);
  /** Ids of TeX-figure objects currently (re)compiling — the FAB, an explicit
   *  Recompile, and the external-change poll can all be in flight at once, each
   *  for a different object, so this is a set rather than a single flag. */
  const [texBusyIds, setTexBusyIds] = useState<ReadonlySet<string>>(new Set());

  const railState = useViewerState(tabKey);
  const [railWidth, setRailWidth] = useState(() =>
    clampRailWidth(railState.initial?.deckRailWidth ?? DECK_RAIL_DEFAULT_WIDTH),
  );
  /** Live width during a drag; committed (and persisted) only on release — see
   *  `SubwindowFilesSidebar`, whose resize handle this mirrors. */
  const [liveRailWidth, setLiveRailWidth] = useState<number | null>(null);

  const past = useRef<Deck[]>([]);
  const future = useRef<Deck[]>([]);
  /**
   * Armed by the first genuine edit, never by the load.
   *
   * It used to be set immediately after the load's `setDeck`, which meant the
   * reconciled deck — with `anchor.print` refreshed on every slide — was written
   * unconditionally 800 ms later. On a git-tracked, lockstep-synced sidecar,
   * *looking* at a deck produced a diff (TODO V #94).
   */
  const loadedRef = useRef(false);
  /** The latest deck, for the flush paths that run outside React's render. */
  const deckRef = useRef<Deck | null>(null);
  /** Unwritten changes. Cleared only by a **successful** write, so a failed one
   *  leaves the flush still owing rather than silently forgetting. */
  const dirtyRef = useRef(false);
  /** Mirrors `hold` for the flush paths, which cannot read state. */
  const holdRef = useRef<string | null>(null);
  holdRef.current = hold;
  /** The hold the author dismissed with "Edit anyway", kept across reloads of
   *  this deck. A reload (a poll, a rebuild) re-runs `reconcile` and meets the
   *  same blockers again; re-raising them made the dismissal last only until
   *  the next one. A different hold still shows. */
  const dismissedHoldRef = useRef<string | null>(null);
  /** A write of ours is in flight: the poll must not read its new mtime as a
   *  foreign write (it would reload, and the reload re-raise the hold). */
  const writingRef = useRef(false);
  /** Last mtime this view saw on the sidecar itself, so a foreign write (a
   *  second deck tab, or the JSON edited in a text tab beside it) is noticed
   *  rather than silently clobbered (TODO V #116). */
  const deckMtimeRef = useRef<number | null>(null);
  /** True while `presenting`, for the background loops that must stand down. */
  const presentingRef = useRef(false);
  presentingRef.current = presenting;
  /** Last-seen mtime of each TeX-figure's compiled PDF (by absolute path), so
   *  the poll below can tell "a recompile just happened" from "nothing changed"
   *  without re-rasterizing on every tick. Seeded by every write this view makes
   *  itself, so its own compiles never look like an external change. */
  const mtimesRef = useRef<Map<string, number>>(new Map());

  // The standard-14 metrics the stage lays text out with. Loaded once per app
  // run (the module memoizes), and rendering degrades to CSS wrapping until it
  // resolves rather than showing nothing.
  useEffect(() => {
    let live = true;
    void loadMetrics().then((m) => {
      if (live) setMetrics(m);
    });
    return () => {
      live = false;
    };
  }, []);

  // --- load --------------------------------------------------------------
  /** The slide to open on, consumed by the first load of this deck: the tab's
   *  own, else the one the deck was last left on in any tab. */
  const restoreSlideRef = useRef<string | null>(
    railState.initial?.deckSlideId ?? recallDeckSlide(path, scope),
  );
  const restoredPathRef = useRef(`${scope ?? ""}\n${path}`);
  useEffect(() => {
    dismissedHoldRef.current = null;
    const key = `${scope ?? ""}\n${path}`;
    if (restoredPathRef.current !== key) {
      restoredPathRef.current = key;
      restoreSlideRef.current = recallDeckSlide(path, scope);
    }
  }, [path, scope]);

  useEffect(() => {
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    // Ends a load this effect gave up on (tab closed or reopened, a reload):
    // `opened` is null until `loadBase` returns, so without it the old load
    // read on to the last page beside the new one.
    const abort = new AbortController();
    loadedRef.current = false;
    setLoadProgress(null);
    dirtyRef.current = false;
    setDirty(false);
    setHold(null);
    setError(null);
    setNotice(null);

    void (async () => {
      let parsed: ReturnType<typeof parseDeck>;
      try {
        const text = await readFileText(path, scope);
        parsed = parseDeck(text);
      } catch (e) {
        if (!cancelled) setError(t(describeFileErrorKey(e)));
        return;
      }
      if (cancelled) return;
      if (parsed.error) {
        setError(t("deckView.readError", { msg: parsed.error }));
        return;
      }
      deckMtimeRef.current = await fileMtime(path, scope).catch(() => null);

      const dir = dirOf(path);
      const basePath = resolveRel(dir, parsed.deck.base ?? pdfPathForDeck(path));

      let pages: BasePage[] = [];
      try {
        const base = await loadBase(basePath, scope, {
          signal: abort.signal,
          onProgress: (done, total) => {
            if (!cancelled) setLoadProgress({ done, total });
          },
        });
        opened = base.doc;
        pages = base.pages;
      } catch (e) {
        // A missing base plate is not a broken deck — the layers are still
        // intact and worth showing. Say so rather than failing the whole view.
        if (!cancelled) setNotice(t("deckView.basePdfError", { msg: t(describeFileErrorKey(e)) }));
      }
      if (cancelled) {
        opened?.loadingTask.destroy();
        return;
      }

      const r = reconcile(parsed.deck, pages);
      basePagesRef.current = pages;
      setDoc(opened);
      setDeck(r.deck);
      deckRef.current = r.deck;
      const restoreId = restoreSlideRef.current;
      restoreSlideRef.current = null;
      const restoreAt = restoreId ? r.deck.slides.findIndex((s) => s.id === restoreId) : -1;
      setSlideIndex((i) =>
        restoreAt >= 0 ? restoreAt : Math.min(i, Math.max(0, r.deck.slides.length - 1)),
      );

      // Two independent reasons to refuse to write this deck back. Both are
      // stated in the author's terms, because the only thing they can do about
      // either is decide whether the layers or the file matters more.
      const blockers: string[] = [];
      if (parsed.lossy) {
        blockers.push(
          t("deckView.lossyBlocker", {
            reason: parsed.lossReason ?? t("deckView.unknownLossReason"),
          }),
        );
      }
      if (r.ambiguous) {
        blockers.push(t("deckView.ambiguousBlocker"));
      }
      const held = blockers.join(" ");
      if (held && held !== dismissedHoldRef.current) setHold(held);

      const notes: string[] = [];
      if (parsed.repaired) notes.push(t("deckView.repairedNote", { detail: parsed.repaired }));
      if (r.detached > 0) {
        notes.push(
          t(r.detached === 1 ? "deckView.detachedOne" : "deckView.detachedMany", { n: r.detached }),
        );
      }
      if (r.moved > 0) {
        notes.push(t(r.moved === 1 ? "deckView.reanchoredOne" : "deckView.reanchoredMany", { n: r.moved }));
      }
      if (notes.length) setNotice(notes.join(" "));

      // Deliberately NOT arming the autosave here: re-anchoring alone is not a
      // reason to rewrite a tracked file (see `loadedRef`). The refreshed anchors
      // ride along with whatever the author changes next.
    })();

    return () => {
      cancelled = true;
      abort.abort();
      opened?.loadingTask.destroy();
      setDoc(null);
    };
  }, [path, scope, reloadNonce]);

  useEffect(() => {
    void getTexCapability().then((c) => setTexAvailable(c.available));
  }, []);

  // --- autosave ----------------------------------------------------------

  /**
   * Write the deck now, if it is dirty and allowed to be written.
   *
   * The one place bytes leave this view, so the hold, the dirty flag and the
   * mtime bookkeeping cannot get out of step. `await`able, so the unmount flush
   * can be sure the write was *issued* before the component goes.
   */
  const flush = useCallback(async () => {
    const d = deckRef.current;
    if (!d || !dirtyRef.current || holdRef.current) return;
    setSaving(true);
    writingRef.current = true;
    try {
      await writeFileBytes(path, new TextEncoder().encode(serializeDeck(d)), scope);
      dirtyRef.current = false;
      setDirty(false);
      // Record our own write so the external-change poll below does not mistake
      // it for someone else's.
      deckMtimeRef.current = await fileMtime(path, scope).catch(() => deckMtimeRef.current);
    } catch (e) {
      // Still dirty — a failed write must not look like a saved one.
      setError(t(describeFileErrorKey(e)));
    } finally {
      writingRef.current = false;
      setSaving(false);
    }
  }, [path, scope, t]);

  const flushRef = useRef(flush);
  flushRef.current = flush;
  // A popout closing on a Wayland scope-out writes a pending debounced edit
  // first (the deck always autosaves); a held deck stays dirty and keeps it open.
  useUnsavedWork(dirty, () => flushRef.current(), () => dirtyRef.current);

  useEffect(() => {
    if (!deck || !loadedRef.current || hold) return;
    // Background work stands down during a talk: an autosave mid-presentation is
    // disk I/O (an SFTP round trip on a remote project) for an edit nobody is
    // making, on the one machine that must not stutter (TODO V #113).
    if (presenting) return;
    const autosaveTimer = setTimeout(() => void flushRef.current(), AUTOSAVE_MS);
    return () => clearTimeout(autosaveTimer);
  }, [deck, hold, presenting]);

  /**
   * The unmount / window-close flush.
   *
   * The debounce's own cleanup cancels the pending write — which is correct for a
   * *rescheduled* write and catastrophic for a *final* one. Closing the tab
   * within 800 ms of an edit silently discarded it, while the toolbar said
   * "Saved" (TODO V #93). There is no unsaved-work prompt anywhere in Tabtivity to
   * catch it either, by design, so the flush has to be unconditional.
   */
  useEffect(() => {
    const onBeforeUnload = () => {
      void flushRef.current();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      void flushRef.current();
    };
  }, []);

  // Notice a foreign write to the sidecar itself — two deck tabs on one file
  // (main window + popout), or the JSON edited in a text tab beside it. Until now
  // that was last-writer-wins with no warning (TODO V #116). The viewers' own
  // poll (`useDiskReloadPoll`): visible panes only, and it stands down during a
  // talk; the baseline is the load's and our own saves' (`deckMtimeRef`), and
  // the first tick after a re-show reconciles anything written while hidden.
  useDiskReloadPoll(
    path,
    scope,
    () => {
      // Our own save, seen between its write and its mtime bookkeeping.
      if (writingRef.current) return;
      if (dirtyRef.current) {
        setHold(t("deckView.externalChangeHeld"));
      } else {
        setReloadNonce((n) => n + 1);
        setNotice(t("deckView.externalChangeReloaded"));
      }
    },
    { enabled: deck != null && !presenting, baseline: deckMtimeRef, seed: false, immediate: false },
  );

  // --- editing -----------------------------------------------------------
  //
  // **History is pushed OUTSIDE the state updater.** `commit` used to mutate
  // `past.current` inside a `setDeck` callback, and `undo`/`redo` `pop()`ed
  // inside theirs — but React 18 StrictMode is on (`main.tsx`) and double-invokes
  // updaters in development, which is precisely the build the feature was
  // tried in (the `deck_presenter` flag used to default on in Debug mode). So
  // anyone who could try the feature saw
  // doubled or broken undo (TODO V #104). Every mutation now computes its next
  // deck from `deckRef` and calls `setDeck` non-functionally, which makes the
  // updater pure and running it twice harmless.

  /** How long two same-key edits stay one undo step. Long enough to swallow a
   *  burst of typing, short enough that a pause is a boundary you can feel. */
  const COALESCE_MS = 600;

  /** Cap on the undo stack. Generous now that a sentence is one entry rather
   *  than forty — the old 99 was a handful of real actions once notes typing
   *  had evicted everything structural. */
  const HISTORY_MAX = 400;

  /** `(key, at)` of the top of `past`, for coalescing. */
  const lastPush = useRef<{ key: string; at: number } | null>(null);

  /**
   * Apply a change, pushing one history entry.
   *
   * `key` opts the edit into **coalescing**: a run of same-key edits within
   * `COALESCE_MS` replaces the top of the stack instead of stacking. That is what
   * makes typing a title one undo rather than forty — and, more importantly, what
   * stops typing 100 characters of speaker notes from evicting every structural
   * edit that came before it.
   */
  const apply = useCallback((next: (d: Deck) => Deck, key?: string) => {
    const cur = deckRef.current;
    if (!cur) return;
    const out = next(cur);
    if (out === cur) return;
    const now = Date.now();
    const coalesce =
      key != null &&
      lastPush.current?.key === key &&
      now - lastPush.current.at < COALESCE_MS &&
      past.current.length > 0;
    if (!coalesce) past.current = [...past.current.slice(-(HISTORY_MAX - 1)), cur];
    lastPush.current = key != null ? { key, at: now } : null;
    future.current = [];
    deckRef.current = out;
    dirtyRef.current = true;
    loadedRef.current = true;
    setDirty(true);
    setDeck(out);
  }, []);

  /** Every mutation goes through here, so history is impossible to forget. */
  const commit = useCallback((next: (d: Deck) => Deck) => apply(next), [apply]);

  const setObjects = useCallback(
    (objects: ObjectList, key?: string) => {
      apply(
        (d) => ({
          ...d,
          slides: updateSlide(d.slides, slideIndex, (s) => ({ ...s, objects })),
        }),
        key,
      );
    },
    [apply, slideIndex],
  );

  /** Apply a pure object-list op to the current slide. */
  const withObjects = useCallback(
    (op: (list: ObjectList, ids: string[]) => ObjectList) => {
      apply((cur) => {
        const slide = cur.slides[slideIndex];
        if (!slide) return cur;
        const objects = op(slide.objects, [...selection]);
        if (objects === slide.objects) return cur;
        return {
          ...cur,
          slides: updateSlide(cur.slides, slideIndex, (s) => ({ ...s, objects })),
        };
      });
    },
    [apply, slideIndex, selection],
  );

  const undo = useCallback(() => {
    const prev = past.current.pop();
    const cur = deckRef.current;
    if (!cur || !prev) return;
    future.current = [...future.current, cur];
    lastPush.current = null;
    deckRef.current = prev;
    dirtyRef.current = true;
    setDirty(true);
    setDeck(prev);
  }, []);

  const redo = useCallback(() => {
    const next = future.current.pop();
    const cur = deckRef.current;
    if (!cur || !next) return;
    past.current = [...past.current, cur];
    lastPush.current = null;
    deckRef.current = next;
    dirtyRef.current = true;
    setDirty(true);
    setDeck(next);
  }, []);

  // --- copy / duplicate ----------------------------------------------------
  // An in-memory object clipboard, not the OS one: a deck object is a structured
  // value, and serializing it through the system clipboard (text or an image of
  // its render) would lose exactly what makes it editable. Paste lands on the
  // *current* slide, so it doubles as "copy this to another slide".
  const clipboard = useRef<DeckObject[]>([]);

  const copySelection = useCallback(() => {
    if (!deck || selection.size === 0) return;
    const slide = deck.slides[slideIndex];
    if (!slide) return;
    clipboard.current = slide.objects.filter((o) => selection.has(o.id)).map((o) => ({ ...o }));
  }, [deck, selection, slideIndex]);

  /** Add clones of `objs` to the current slide, offset and freshly-ided, and
   *  select them — the shared tail of paste and cross-slide copy. */
  const addClones = useCallback(
    (objs: readonly DeckObject[]) => {
      if (objs.length === 0) return;
      const fresh: string[] = [];
      const clones = objs.map((o) => {
        const id = newObjectId();
        fresh.push(id);
        return { ...o, id, x: o.x + DUPLICATE_OFFSET, y: o.y + DUPLICATE_OFFSET };
      });
      commit((d) => ({
        ...d,
        slides: updateSlide(d.slides, slideIndex, (s) => ({ ...s, objects: [...s.objects, ...clones] })),
      }));
      setSelection(new Set(fresh));
    },
    [commit, slideIndex],
  );

  const pasteClipboard = useCallback(() => addClones(clipboard.current), [addClones]);

  const duplicateSelection = useCallback(() => {
    if (!deck || selection.size === 0) return;
    const slide = deck.slides[slideIndex];
    if (!slide) return;
    const { list, ids } = duplicateObjects(slide.objects, [...selection]);
    if (list === slide.objects) return;
    commit((d) => ({
      ...d,
      slides: updateSlide(d.slides, slideIndex, (s) => ({ ...s, objects: list })),
    }));
    setSelection(new Set(ids));
  }, [deck, selection, slideIndex, commit]);

  // --- slide reorder -------------------------------------------------------
  // The presentation sequence is the deck's own slide order (reconcile preserves
  // it across a reload), so moving a slide earlier/later is a durable edit — it
  // does not touch which base page each slide backs.
  const moveSlide = useCallback(
    (from: number, dir: -1 | 1) => {
      const to = from + dir;
      commit((d) => {
        if (to < 0 || to >= d.slides.length) return d;
        return { ...d, slides: moveSlides(d.slides, [d.slides[from].id], to) };
      });
      // An adjacent move is a swap of `from` and `to`; keep the viewer on whatever
      // slide it was showing.
      setSlideIndex((i) => (i === from ? to : i === to ? from : i));
    },
    [commit],
  );

  // Copy a slide: a fresh-ided clone (its own objects, its own interstitial) that
  // backs the SAME base page as the original — durable now that reconcile lets two
  // slides share a page. Lands right after the original.
  const duplicateSlide = useCallback(
    (index: number) => {
      commit((d) => {
        const src = d.slides[index];
        if (!src) return d;
        const copy = duplicateSlideOf(src);
        return { ...d, slides: insertSlide(d.slides, copy, index + 1) };
      });
      setSlideIndex(index + 1);
      setSelection(new Set());
    },
    [commit],
  );

  /**
   * Remove a slide from the deck.
   *
   * Two things make this more than a `filter`, and both are the module's own
   * non-destructive contract (`model.DetachedLayer`):
   *
   *  - its layers go to `deck.detached` rather than into the bin, so a mis-click
   *    is one click back rather than a lost afternoon; and
   *  - its base page is recorded in `deck.skippedPrints`, or `reconcile`'s
   *    "cover every base page" pass re-adds a blank slide for it on the very next
   *    load — which is why deleting a slide was impossible before (TODO V #106).
   */
  const deleteSlide = useCallback(
    async (index: number) => {
      const victim = deckRef.current?.slides[index];
      if (!victim) return;
      const hasContent =
        victim.objects.length > 0 || victim.notes.trim() !== "" || victim.after != null;
      if (
        hasContent &&
        !(await confirmAction({
          title: t("deckView.removeSlideHeading", { n: index + 1 }),
          body: t("deckView.removeSlideConfirm", { n: index + 1, count: victim.objects.length }),
          confirmLabel: t("common.remove"),
        }))
      ) {
        return;
      }
      // Re-read after the question: the deck may have been edited (or reloaded
      // from disk) while it was open. The removal goes by id, so a slide that
      // is gone by now is not "the slide at that index" by accident.
      const cur = deckRef.current;
      if (!cur?.slides.some((s) => s.id === victim.id)) return;
      commit((d) => removeSlideDurably(d, victim.id));
      setSlideIndex((i) => Math.max(0, Math.min(i, cur.slides.length - 2)));
      setSelection(new Set());
    },
    [commit, confirmAction, t],
  );

  /** Add an empty slide after `index`, backed by the same base page. The only way
   *  to grow a deck that is not "recompile the source". */
  const addBlankSlide = useCallback(
    (index: number) => {
      commit((d) => {
        const anchor = d.slides[index]?.anchor ?? { page: 1 };
        const fresh: Slide = { ...blankSlide(anchor.page), anchor: { ...anchor } };
        return { ...d, slides: insertSlide(d.slides, fresh, index + 1) };
      });
      setSlideIndex(index + 1);
      setSelection(new Set());
    },
    [commit],
  );

  /** Keep a slide in the deck but out of the talk — the backup slide, or the
   *  section cut for a shorter version. */
  const toggleSkip = useCallback(
    (index: number) => {
      commit((d) => ({
        ...d,
        slides: updateSlide(d.slides, index, (s) => ({ ...s, skip: s.skip ? undefined : true })),
      }));
    },
    [commit],
  );

  const addRect = useCallback(() => {
    if (!deck) return;
    const id = newObjectId();
    withObjects((list) => [...list, shapeObjectAt(deck.theme, id)]);
    setSelection(new Set([id]));
  }, [deck, withObjects]);

  const addText = useCallback(() => {
    if (!deck) return;
    const id = newObjectId();
    withObjects((list) => [...list, textObjectAt(deck.theme, id)]);
    setSelection(new Set([id]));
  }, [deck, withObjects]);

  // --- assets --------------------------------------------------------------
  // Images and interstitial clips are loaded by the shared hooks the audience
  // window also uses, so the projector and the editor can never resolve a
  // deck-relative path two different ways.
  const { assets, refresh: refreshImage } = useDeckImages(deck, path, scope);
  const interstitials = useMemo(() => interstitialsOf(deck), [deck]);
  // A video is loaded in the editor only while the author needs it: ▶ Play
  // runs its stop, and the poster picker shows frames (`pickClip`). A deck
  // with a dozen clips must not hold a dozen files in memory to be edited.
  const [pickClip, setPickClip] = useState<string | null>(null);
  // Leaving the slide or the mode frees the clip the poster picker loaded.
  useEffect(() => setPickClip(null), [slideIndex, mode]);
  /** Clips the editor saw fail to play (the poster picker's element), by `gifKey`. */
  const [brokenClips, setBrokenClips] = useState<ReadonlySet<string>>(new Set());
  const editorVideoWanted = useMemo(() => {
    if (!deck) return [];
    const out =
      playing && mode === "animate" ? playPlanVideos(deck, playPlan(deck, slideIndex)) : [];
    const picked = pickClip && mode === "animate" ? interstitials.find((a) => a.id === pickClip) : undefined;
    if (picked && isVideoInterstitial(picked) && !out.includes(picked)) out.push(picked);
    return out;
  }, [deck, playing, mode, slideIndex, pickClip, interstitials]);
  const { videos, failed: failedVideos } = useDeckVideos(editorVideoWanted, path, scope);
  // GIFs likewise: only ▶ Play's (the talk's windows load their own, and the
  // export reads each poster frame on its own).
  const editorGifWanted = useMemo(
    () => (deck && playing && mode === "animate" ? playPlanClips(deck, playPlan(deck, slideIndex)) : []),
    [deck, playing, mode, slideIndex],
  );
  const { gifs, failed: failedGifs } = useDeckGifs(editorGifWanted, path, scope);
  // Embedded faces (#120). One loader feeds the metrics, the DOM `@font-face`
  // and the exporter, so the deck cannot be measured against one font and drawn
  // or exported with another.
  const fonts = useDeckFonts(deck, path, scope, metrics);

  const addIcon = useCallback(
    (def: IconDef) => {
      if (!deck) return;
      if (picking === "replace") {
        withObjects((list, ids) =>
          list.map((o) => (ids.includes(o.id) && o.kind === "icon" ? { ...o, icon: def.key } : o)),
        );
        setPicking(null);
        return;
      }
      const id = newObjectId();
      // Square by default: an icon stretched to a random box reads as a mistake,
      // and the aspect is measured against the page, not the box.
      const side = 0.12;
      withObjects((list) => [
        ...list,
        {
          id,
          kind: "icon",
          icon: def.key,
          color: deck.theme.iconColor,
          strokeWidth: deck.theme.iconStrokeWidth,
          x: 0.44,
          y: 0.44,
          w: side,
          h: (side * deck.pageWidth) / deck.pageHeight,
          rot: 0,
          opacity: 1,
        },
      ]);
      setSelection(new Set([id]));
      setPicking(null);
    },
    [deck, picking, withObjects],
  );

  // --- export -------------------------------------------------------------

  /**
   * Characters in this deck that the built-in PDF fonts cannot write, as a
   * sentence — or null when there are none.
   *
   * Run **before** the export and surfaced in the toolbar, because the exporter's
   * own fallback (which drops them and warns) tells the author at export time,
   * and for a talk that is the night before. A Greek letter in a caption is the
   * single most likely thing to hit this, and it renders perfectly on screen
   * (CSS font stacks), so nothing else in the editor would ever mention it.
   * See TODO V #120 for the real fix this is a net under.
   */
  const fontWarning = useMemo(() => {
    if (!deck) return null;
    const bad = new Set<string>();
    for (const s of deck.slides) {
      for (const o of s.objects) {
        if (o.kind !== "text" || o.hidden) continue;
        for (const c of unencodableIn(o.text)) bad.add(c);
      }
    }
    if (bad.size === 0) return null;
    const list = [...bad].slice(0, 8).map((c) => `"${c}"`).join(", ");
    const chars = bad.size > 8 ? `${list} ${t("deckView.andMore", { n: bad.size - 8 })}` : list;
    return t(bad.size === 1 ? "deckView.fontWarningOne" : "deckView.fontWarningMany", { chars });
  }, [deck, t]);

  // `layers`: Export PDF; `slides`: Export slides, a PowerPoint-style PDF
  // (`ExportKind`).
  const doExport = useCallback(async (kind: ExportKind) => {
    if (!deck || !metrics) return;
    setExporting(true);
    setNotice(null);
    try {
      const dir = dirOf(path);
      const basePath = resolveRel(dir, deck.base ?? pdfPathForDeck(path));
      let baseBytes: Uint8Array | null = null;
      try {
        baseBytes = new Uint8Array(await readFileBytes(basePath, scope));
      } catch {
        // Exporting a deck whose plate has gone is still worth doing — the
        // layers are the part the author made.
      }

      const images = new Map<string, Uint8Array>();
      for (const slide of deck.slides) {
        for (const o of slide.objects) {
          if (o.kind !== "image" || images.has(o.src)) continue;
          // Left out of a `slides` export, so not read (a clip can be large).
          if (kind === "slides" && isAnimatedImage(o)) continue;
          try {
            images.set(o.src, new Uint8Array(await readFileBytes(resolveRel(dir, o.src), scope)));
          } catch {
            // Reported as a warning by the exporter, which knows the context.
          }
        }
      }

      // A GIF cannot be a PDF page, so each interstitial contributes its poster
      // frame. Encoding needs a canvas, which is why it happens here and not in
      // the (deliberately DOM-free, testable) exporter.
      const posters = new Map<string, Uint8Array>();
      for (const a of kind === "layers" ? interstitials : []) {
        let png: Uint8Array | null = null;
        if (isVideoInterstitial(a)) {
          // One clip at a time: decoded from its file, or the saved still.
          png = await exportVideoPoster(a, path, scope, videos.get(gifKey(a)));
        } else {
          png = await exportGifPoster(a, path, scope, gifs.get(gifKey(a)));
        }
        if (png) posters.set(a.id, png);
      }

      const out = await exportDeck({
        deck,
        kind,
        baseBytes,
        images,
        posters,
        metrics,
        // The SAME bytes the metrics were registered with — the contract that
        // makes the export match the screen line for line (#120).
        fonts: fonts.bytes,
      });
      const exportTarget = kind === "slides" ? slidesExportPathFor(path) : exportPathFor(path);
      await writeFileBytes(exportTarget, out.bytes, scope);
      setNotice(
        t(out.pages === 1 ? "deckView.exportedOne" : "deckView.exportedMany", {
          n: out.pages,
          file: basename(exportTarget) || exportTarget,
        }) + (out.warnings.length ? ` ${out.warnings.join(" ")}` : ""),
      );
    } catch (e) {
      setError(t(describeFileErrorKey(e)));
    } finally {
      setExporting(false);
    }
  }, [deck, metrics, path, scope, interstitials, gifs, videos, fonts.bytes, t]);

  const toDeckRelative = useCallback((absolute: string) => deckRelative(dirOf(path), absolute), [
    path,
  ]);

  // Keep the current slide's thumbnail in view when ‹ › or the keys move on.
  useEffect(() => {
    railRef.current
      ?.querySelector<HTMLElement>(".deck-rail-item.active")
      ?.scrollIntoView?.({ block: "nearest" });
  }, [slideIndex]);

  /** Step to the slide `delta` away (clamped), dropping the selection — the
   *  toolbar's ‹ › and PageUp/PageDown. */
  const stepSlide = useCallback((delta: number) => {
    const n = deckRef.current?.slides.length ?? 0;
    if (n === 0) return;
    setSlideIndex((i) => Math.min(n - 1, Math.max(0, i + delta)));
    setSelection(new Set());
  }, []);

  // A preview belongs to the slide and mode it was started on.
  useEffect(() => {
    setPlaying(false);
  }, [slideIndex, mode]);

  /** Slide → the first slide of its Beamer frame (`model.overlayLeads`): what
   *  the rail groups and the Animate panel's frame controls act on. */
  const leads = useMemo(() => (deck ? overlayLeads(deck) : []), [deck]);
  const frameSteps = useMemo(() => (deck ? overlaySteps(deck) : []), [deck]);

  /** Give `transition` to every page of the current slide's frame but the
   *  last, whose transition is how the frame is left. One undo step. */
  const transitionToFrame = useCallback(
    (transition: Transition) => {
      const lead = leads[slideIndex];
      if (lead == null) return;
      commit((d) => {
        const members = d.slides.map((_, i) => i).filter((i) => leads[i] === lead);
        const lastMember = members[members.length - 1];
        return {
          ...d,
          slides: d.slides.map((s, i) =>
            leads[i] === lead && i !== lastMember ? { ...s, transition } : s,
          ),
        };
      });
    },
    [commit, leads, slideIndex],
  );

  const patchSlide = useCallback(
    (patch: (s: import("../../../lib/viewers/deck/model").Slide) => import("../../../lib/viewers/deck/model").Slide) => {
      commit((d) => ({ ...d, slides: updateSlide(d.slides, slideIndex, patch) }));
    },
    [commit, slideIndex],
  );

  /** This computer cannot play the video: its container is unknown to the
   *  webview, the file could not be read, or the element failed on it. */
  const clipUnplayable = useCallback(
    (a: Interstitial) =>
      isVideoInterstitial(a) &&
      (!videoContainerPlayable(a.src) || brokenClips.has(gifKey(a)) || failedVideos.has(gifKey(a))),
    [brokenClips, failedVideos],
  );

  // --- clips in the rail ---------------------------------------------------
  // A clip is its own row under the slide it follows, and a GIF or a video
  // dropped on a slide's thumbnail becomes that slide's clip (`useRailClips`).
  // Animate's table of all animations (`DeckAnimations`) makes the same edits.
  const assignClipFile = useCallback(
    (slideId: string, file: string) => {
      // Refused like an image pick: a file outside the project is one the
      // confined file commands will not read back.
      if (!withinProject(projectRoot, file)) {
        setNotice(t("deckView.outsideProjectNotice", { name: basename(file) || file }));
        return;
      }
      const src = toDeckRelative(file);
      commit((d) => {
        const slides = assignClip(d.slides, slideId, src);
        return slides === d.slides ? d : { ...d, slides };
      });
      setNotice(null);
    },
    [projectRoot, toDeckRelative, commit, t],
  );
  const refuseClipFile = useCallback(
    (file: string) => setNotice(t("deckView.clipDropRefused", { name: basename(file) || file })),
    [t],
  );
  const moveClipTo = useCallback(
    (fromId: string, toId: string) =>
      commit((d) => {
        const slides = moveClip(d.slides, fromId, toId);
        return slides === d.slides ? d : { ...d, slides };
      }),
    [commit],
  );
  /** Change the clip after slide `slideId`; `null` removes it. */
  const patchClip = useCallback(
    (slideId: string, patch: ((a: Interstitial) => Interstitial) | null) =>
      commit((d) => {
        if (!d.slides.some((s) => s.id === slideId && s.after)) return d;
        return {
          ...d,
          slides: d.slides.map((s) =>
            s.id === slideId && s.after ? { ...s, after: patch ? patch(s.after) : undefined } : s,
          ),
        };
      }),
    [commit],
  );
  /** Ask for a GIF or a video for slide `slideId`. */
  const pickClipFor = useCallback(
    async (slideId: string) => {
      const chosen = await open({
        multiple: false,
        filters: [{ name: t("deckAnimate.clipFilter"), extensions: ["gif", ...VIDEO_EXTS] }],
        ...(projectRoot ? { defaultPath: projectRoot } : {}),
      });
      if (typeof chosen === "string") assignClipFile(slideId, chosen);
    },
    [projectRoot, assignClipFile, t],
  );
  const railClips = useRailClips({
    railRef,
    enabled: deck != null && paneVisible && !playing,
    onFile: assignClipFile,
    onRefused: refuseClipFile,
    onMove: moveClipTo,
    // A click on a clip's row shows its settings: its slide, in Animate.
    onOpen: (slideId) => {
      const i = deckRef.current?.slides.findIndex((s) => s.id === slideId) ?? -1;
      if (i < 0) return;
      setSlideIndex(i);
      setSelection(new Set());
      setMode("animate");
    },
  });

  /** The author chose a poster frame: keep its time on the deck and the still
   *  beside it (`posterTarget`). The only moment the still is written. */
  const pickVideoPoster = useCallback(
    async (ms: number, png: Uint8Array | null) => {
      const clip = deck?.slides[slideIndex]?.after;
      if (!clip) return;
      patchSlide((s) => ({ ...s, after: s.after && { ...s.after, poster: ms } }));
      const target = posterTarget(path, clip.id);
      if (!png || !target) return;
      try {
        await writeFileBytes(target, png, scope, { ownFolderUnlinked: true });
      } catch (e) {
        setError(t(describeFileErrorKey(e)));
      }
    },
    [deck, slideIndex, patchSlide, path, scope, t],
  );

  // --- generate a base plate ----------------------------------------------
  /**
   * The "from blank" path: write a starter Beamer `.tex` and compile it into the
   * base plate this deck is missing.
   *
   * Deliberately never overwrites an existing `.tex` — the author owns that file
   * from the moment it is created, and Tabtivity writing over a source they have
   * been editing is exactly the trust this feature cannot afford to lose.
   */
  const generateBase = useCallback(async () => {
    setGenerating(true);
    setError(null);
    try {
      const texPath = texPathForDeck(path);
      // "Is there a `.tex` yet?" by its mtime, never by reading it: a read
      // also fails for a non-UTF-8 or over-cap source, which would then be
      // overwritten with the starter.
      let hasTex = true;
      try {
        await fileMtime(texPath, scope);
      } catch {
        hasTex = false;
      }
      if (!hasTex) {
        await writeFileBytes(
          texPath,
          new TextEncoder().encode(starterTex({ title: titleFromPath(path) })),
          scope,
        );
      }
      const res = await invokeTrusted<TexCompileResult>("compile_tex", { path: texPath });
      if (!res.success) {
        setNotice(
          t("deckView.starterTexFailed", { log: firstTexErrorLine(res.log) }),
        );
        return;
      }
      // Record which `.tex` produced this plate. `deck.source` has always been
      // read and never written, and a SyncTeX anchor needs to know the deck HAS a
      // source at all (TODO V #100a). Written through `commit` so it is an
      // ordinary, undoable, autosaved edit.
      const rel = toDeckRelative(texPath);
      commit((d) => (d.source === rel ? d : { ...d, source: rel }));
      setNotice(t(hasTex ? "deckView.recompiledBasePdf" : "deckView.createdStarterTex"));
      setReloadNonce((n) => n + 1);
    } catch (e) {
      setError(t(describeFileErrorKey(e)));
    } finally {
      setGenerating(false);
    }
  }, [path, scope, commit, toDeckRelative, t]);

  /**
   * Copy the Beamer `\note{…}`s of the deck's `.tex` onto its slides
   * (`lib/viewers/deck/beamerNotes`). Frames are matched to pages by the last
   * build's SyncTeX lines, so a source saved after that build is refused
   * rather than matched by stale line numbers. Replacing notes typed by hand
   * asks first; the import is one undoable edit.
   */
  const importTexNotes = useCallback(async () => {
    const cur = deckRef.current;
    if (!cur) return;
    setImportingNotes(true);
    setNotice(null);
    try {
      const dir = dirOf(path);
      const pdfPath = resolveRel(dir, cur.base ?? pdfPathForDeck(path));
      // SyncTeX's lines are the main file's, the one named like the PDF.
      const texPath = cur.source ? resolveRel(dir, cur.source) : pdfPath.replace(/\.pdf$/i, ".tex");
      let tex: string;
      try {
        tex = await readFileText(texPath, scope);
      } catch {
        setNotice(t("deckNotes.importNoTex", { name: basename(texPath) }));
        return;
      }
      const [texMt, pdfMt] = await Promise.all([
        fileMtime(texPath, scope).catch(() => null),
        fileMtime(pdfPath, scope).catch(() => null),
      ]);
      if (texMt != null && pdfMt != null && texMt > pdfMt) {
        setNotice(t("deckNotes.importStale", { name: basename(texPath) }));
        return;
      }
      const frames = parseBeamerNotes(tex);
      if (!frames.some((f) => f.notes.length > 0)) {
        setNotice(t("deckNotes.importNone", { name: basename(texPath) }));
        return;
      }
      const pages = basePagesRef.current;
      if (!pages.some((p) => p.lines?.length)) {
        setNotice(t("deckNotes.importNoSync"));
        return;
      }
      const pageNotes = notesForPages(frames, pages);
      const plan = applyNotes(deckRef.current ?? cur, pageNotes);
      if (plan.replaced > 0) {
        const ok = await confirmAction({
          title: t("deckNotes.importReplaceHeading"),
          body: t("deckNotes.importReplaceBody", { n: plan.replaced }),
          confirmLabel: t("deckNotes.importReplace"),
        });
        if (!ok) return;
      }
      // Re-plan against the deck as it is now: it may have changed while the
      // question was open.
      const now = deckRef.current;
      if (!now) return;
      const final = applyNotes(now, pageNotes);
      if (final.deck !== now) commit(() => final.deck);
      setNotice(
        final.filled + final.replaced === 0
          ? t("deckNotes.importUpToDate")
          : t("deckNotes.imported", { n: final.filled + final.replaced }),
      );
    } finally {
      setImportingNotes(false);
    }
  }, [path, scope, commit, confirmAction, t]);

  /**
   * Place an image. Stored **deck-relative** when the file is under the deck's
   * own folder, so moving or syncing the project does not break it; an absolute
   * path is kept only for a file genuinely outside the tree, where there is no
   * relative form to record.
   */
  /**
   * Ask for an image file and hand back its **deck-relative** path, or null.
   *
   * Refuses a file outside the project rather than storing an absolute path the
   * confined file commands will later refuse to read — which produced a
   * permanent placeholder on the slide and an unexplained warning in every
   * export. Shared by "add" and "replace" so the rule cannot be enforced in one
   * and forgotten in the other.
   */
  const pickImage = useCallback(async (): Promise<string | null> => {
    const chosen = await open({
      multiple: false,
      filters: [{ name: t("deckIcon.image"), extensions: ["png", "jpg", "jpeg"] }],
      ...(projectRoot ? { defaultPath: projectRoot } : {}),
    });
    if (typeof chosen !== "string") return null;
    if (!withinProject(projectRoot, chosen)) {
      setNotice(t("deckView.outsideProjectNotice", { name: basename(chosen) || chosen }));
      return null;
    }
    return toDeckRelative(chosen);
  }, [projectRoot, toDeckRelative, t]);

  const addImage = useCallback(async () => {
    const src = await pickImage();
    if (!src) return;
    const id = newObjectId();
    withObjects((list) => [
      ...list,
      {
        id,
        kind: "image",
        src,
        fit: "contain",
        x: 0.3,
        y: 0.3,
        w: 0.4,
        h: 0.4,
        rot: 0,
        opacity: 1,
      },
    ]);
    setSelection(new Set([id]));
  }, [withObjects, pickImage]);

  /** Swap the file behind an existing image, keeping its geometry, rotation,
   *  opacity and build step — the whole point of replacing rather than
   *  deleting and re-placing (TODO V #108). */
  const replaceImage = useCallback(
    async (obj: ImageObject) => {
      const src = await pickImage();
      if (!src || src === obj.src) return;
      commit((d) => ({
        ...d,
        slides: updateSlide(d.slides, slideIndex, (s) => ({
          ...s,
          objects: s.objects.map((o) => (o.id === obj.id ? { ...o, src } : o)),
        })),
      }));
    },
    [commit, pickImage, slideIndex],
  );

  // --- TeX figures ---------------------------------------------------------
  // A TeX figure is an ordinary `image` object whose `src` PNG is generated by
  // compiling and rasterizing a `.tex` the object also remembers (`texSrc`).
  // Three entry points converge on one low-level step (`rasterizeInto`): the
  // toolbar FAB creates the pair from scratch, "Recompile" reruns an existing
  // one, and the poll below reacts when the author recompiles from the source
  // tab directly rather than from here.

  const markTexBusy = useCallback((id: string, busy: boolean) => {
    setTexBusyIds((cur) => {
      const next = new Set(cur);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  /** A TeX figure whose `src`/`texSrc` lies outside the deck's own figure
   *  folder (decision D3): never compiled or re-rastered. The poll says so
   *  once per object; a click says so every time. */
  const refusedFiguresRef = useRef<Set<string>>(new Set());
  const refuseFigure = useCallback(
    (id: string, always: boolean) => {
      if (!always && refusedFiguresRef.current.has(id)) return;
      refusedFiguresRef.current.add(id);
      setNotice(t("deckView.figureOutside"));
    },
    [t],
  );

  /** Read `pdfAbs`, rasterize its first page, and write the PNG to the
   *  deck-relative `src` — only ever a `.png` directly in the deck's own figure
   *  folder (`figureTarget`; callers check first, this is the backstop).
   *  Records the PDF's new mtime so the poll never re-processes a write this
   *  view just made itself. Returns the raster's pixel size, or null on
   *  failure (reported by the caller, which knows the right wording). */
  const rasterizeInto = useCallback(
    async (pdfAbs: string, src: string) => {
      const pngAbs = figureTarget(path, src);
      if (!pngAbs) throw new Error(`${src} is outside this deck's figure folder`);
      const pdfBytes = new Uint8Array(await readFileBytes(pdfAbs, scope));
      const rendered = await renderPdfPageToPng(pdfBytes);
      if (!rendered) return null;
      // The figure folder must be no link either (gap 23 review, 0b).
      await writeFileBytes(pngAbs, rendered.png, scope, { ownFolderUnlinked: true });
      const mt = await fileMtime(pdfAbs, scope).catch(() => null);
      if (mt != null) mtimesRef.current.set(pdfAbs, mt);
      return rendered;
    },
    [path, scope],
  );

  const addTexFigure = useCallback(async () => {
    if (!deck) return;
    const dir = texFigureDir(path);
    const id = newObjectId();
    const texAbs = `${dir}/${id}.tex`;
    const src = toDeckRelative(`${dir}/${id}.png`);
    markTexBusy(id, true);
    setError(null);
    try {
      await writeFileBytes(texAbs, new TextEncoder().encode(starterTexFigure()), scope, {
        ownFolderUnlinked: true,
      });
      const res = await invokeTrusted<TexCompileResult>("compile_tex", { path: texAbs, ownFolderUnlinked: true });
      if (!res.success || !res.pdf_path) {
        setNotice(
          t("deckView.texFigureFailed", { log: firstTexErrorLine(res.log) }),
        );
        return;
      }
      const rendered = await rasterizeInto(res.pdf_path, src);
      if (!rendered) {
        setNotice(t("deckView.texFigureRasterFailed"));
        return;
      }
      // Preserve the figure's own aspect ratio rather than forcing it into a
      // square — a wide equation squashed into a box is illegible.
      const w = 0.3;
      const h = w * (deck.pageWidth / deck.pageHeight) * (rendered.height / rendered.width);
      withObjects((list) => [
        ...list,
        {
          id,
          kind: "image",
          src,
          texSrc: toDeckRelative(texAbs),
          fit: "contain",
          x: 0.35,
          y: 0.35,
          w,
          h,
          rot: 0,
          opacity: 1,
        },
      ]);
      setSelection(new Set([id]));
    } catch (e) {
      setError(t(describeFileErrorKey(e)));
    } finally {
      markTexBusy(id, false);
    }
  }, [deck, path, scope, withObjects, toDeckRelative, rasterizeInto, markTexBusy, t]);

  /** Open a TeX-figure's source as its own tab — Tabtivity's full TeX editor, with
   *  its own Compile button and SyncTeX. The poll below is what notices when
   *  that tab's own recompile finishes and updates the slide. */
  const editTexObject = useCallback(
    (obj: ImageObject) => {
      if (!obj.texSrc) return;
      const texAbs = figureSource(path, obj.texSrc);
      if (!texAbs) {
        refuseFigure(obj.id, true);
        return;
      }
      openLinkedFile(tabKey, dirOf(path), {
        path: texAbs,
        viewer: "tex",
        label: basename(obj.texSrc) || obj.texSrc,
      });
    },
    [path, tabKey, refuseFigure],
  );

  const recompileTexObject = useCallback(
    async (obj: ImageObject) => {
      if (!obj.texSrc) return;
      const texAbs = figureSource(path, obj.texSrc);
      if (!texAbs || !figureTarget(path, obj.src)) {
        refuseFigure(obj.id, true);
        return;
      }
      markTexBusy(obj.id, true);
      setError(null);
      try {
        const res = await invokeTrusted<TexCompileResult>("compile_tex", { path: texAbs, ownFolderUnlinked: true });
        if (!res.success || !res.pdf_path) {
          setNotice(t("deckView.recompileFailed", { log: firstTexErrorLine(res.log) }));
          return;
        }
        const rendered = await rasterizeInto(res.pdf_path, obj.src);
        if (!rendered) {
          setNotice(t("deckView.recompiledRasterFailed"));
          return;
        }
        refreshImage(obj.src);
      } catch (e) {
        setError(t(describeFileErrorKey(e)));
      } finally {
        markTexBusy(obj.id, false);
      }
    },
    [path, rasterizeInto, refreshImage, markTexBusy, refuseFigure, t],
  );

  /** Jump to a TeX figure from the deck-wide list (`DeckTexPanel`): select its
   *  slide and the object itself, without leaving TeX mode. */
  const jumpToTexFigure = useCallback((slideIdx: number, objectId: string) => {
    setSlideIndex(slideIdx);
    setSelection(new Set([objectId]));
  }, []);

  // Notice an external recompile — the author hit Compile in the `.tex` tab
  // this view opened, rather than using the Recompile button here — by polling
  // every TeX figure's compiled PDF for an mtime this view did not itself just
  // record. Mirrors the PDF viewer's own external-change poll (same interval);
  // deliberately skips any object already mid-compile, so a manual Recompile
  // and this poll can never race to rasterize the same PDF twice.
  useEffect(() => {
    // Visible panes only: this poll is a `file_mtime` per figure per tick — an
    // SFTP round trip each on a remote project — and hidden panes stay mounted
    // forever. `mtimesRef` survives the hidden spell, so re-show re-baselines
    // nothing and the first tick picks up any recompile it missed.
    if (!deck || !paneVisible) return;
    const figures = deck.slides.flatMap((s) =>
      s.objects.filter(
        (o): o is ImageObject & { texSrc: string } => o.kind === "image" && !!o.texSrc,
      ),
    );
    if (figures.length === 0) return;
    let cancelled = false;
    const id = setInterval(() => {
      // Stand down during a talk. A figure that recompiled mid-presentation
      // called `refreshImage`, which re-seeds only THIS window's asset map — so
      // the projector kept the old version and the two displays showed different
      // pictures, the one thing the dual-window design says cannot happen. On a
      // remote project the poll is also a synchronous SFTP round trip per figure
      // per tick, on the main thread, during the presentation (TODO V #113).
      if (presentingRef.current) return;
      void (async () => {
        for (const obj of figures) {
          if (cancelled || texBusyIds.has(obj.id)) continue;
          // Decision D3: only a figure whose source and PNG both sit directly
          // in the deck's own figure folder is ever re-rastered by itself.
          const texAbs = figureSource(path, obj.texSrc);
          if (!texAbs || !figureTarget(path, obj.src)) {
            refuseFigure(obj.id, false);
            continue;
          }
          const pdfAbs = texAbs.replace(/\.tex$/i, ".pdf");
          let mt: number;
          try {
            mt = await fileMtime(pdfAbs, scope);
          } catch {
            continue; // Not compiled yet, or the PDF moved — nothing to raster.
          }
          if (cancelled) return;
          const known = mtimesRef.current.get(pdfAbs);
          if (known === mt) continue;
          if (known == null) {
            // First observation of this PDF this session — its PNG is presumed
            // already in sync (either this view just wrote it, or it was saved
            // that way in an earlier session), so this establishes the baseline
            // rather than re-rastering something that has not actually changed.
            mtimesRef.current.set(pdfAbs, mt);
            continue;
          }
          markTexBusy(obj.id, true);
          try {
            const rendered = await rasterizeInto(pdfAbs, obj.src);
            if (rendered && !cancelled) refreshImage(obj.src);
          } catch (e) {
            // A transient read failure (mid-write) — the next tick retries. A
            // PNG that is a link is refused for good (viewers never save
            // through one): say so once and leave this PDF version alone
            // until it is recompiled, instead of re-rastering every tick.
            if (describeFileErrorKey(e) === "fileError.link") {
              mtimesRef.current.set(pdfAbs, mt);
              if (!cancelled) setNotice(t("fileError.link"));
            }
          } finally {
            if (!cancelled) markTexBusy(obj.id, false);
          }
        }
      })();
    }, TEX_FIGURE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [deck, path, scope, paneVisible, texBusyIds, rasterizeInto, refreshImage, markTexBusy, refuseFigure, t]);

  // --- keyboard ----------------------------------------------------------
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      // A keystroke aimed at a form control (the inspector's text/number fields)
      // is that control's — never a canvas shortcut. Without this, typing a space
      // or hitting Backspace while editing text would nudge or delete the object.
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if (mod && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setSelection(new Set((deck?.slides[slideIndex]?.objects ?? []).map((o) => o.id)));
        return;
      }
      if (mod && e.key.toLowerCase() === "c") {
        copySelection();
        return;
      }
      if (mod && e.key.toLowerCase() === "x") {
        if (selection.size === 0) return;
        e.preventDefault();
        copySelection();
        withObjects((list, ids) => removeObjects(list, ids));
        setSelection(new Set());
        return;
      }
      if (mod && e.key.toLowerCase() === "v") {
        e.preventDefault();
        pasteClipboard();
        return;
      }
      if (mod && e.key.toLowerCase() === "d") {
        e.preventDefault();
        duplicateSelection();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        if (selection.size === 0) return;
        e.preventDefault();
        withObjects((list, ids) => removeObjects(list, ids));
        setSelection(new Set());
        return;
      }
      if (e.key === "Escape") {
        if (selection.size > 0) e.preventDefault(); // else macOS: Esc leaves fullscreen
        return setSelection(new Set());
      }
      // Slide navigation: PageUp/PageDown and Home/End always; the arrows only
      // while nothing is selected, since with a selection they nudge it.
      const nav: Record<string, number> = { PageUp: -1, PageDown: 1, Home: -Infinity, End: Infinity };
      if (!mod && selection.size === 0) Object.assign(nav, { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 });
      const by = mod ? undefined : nav[e.key];
      if (by !== undefined) {
        e.preventDefault();
        const n = deck?.slides.length ?? 0;
        stepSlide(Number.isFinite(by) ? by : by < 0 ? -n : n);
        return;
      }
      const step = e.shiftKey ? NUDGE * 10 : NUDGE;
      const nudge: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const d = nudge[e.key];
      if (d && selection.size > 0) {
        e.preventDefault();
        withObjects((list, ids) => moveObjects(list, ids, d[0], d[1]));
      }
    },
    [
      deck,
      slideIndex,
      selection,
      withObjects,
      undo,
      redo,
      copySelection,
      pasteClipboard,
      duplicateSelection,
      stepSlide,
    ],
  );

  // --- rail resize ---------------------------------------------------------
  // Pointer-based, live-local during the drag, committed (and persisted) once
  // on release — the same shape `SubwindowFilesSidebar`'s resize handle uses,
  // for the same reason: a store write per pointermove is the easiest way to
  // make a resize feel broken.
  const startRailResize = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      const startX = e.clientX;
      const startW = railWidth;
      let last = startW;
      const onMove = (ev: PointerEvent) => {
        last = clampRailWidth(startW + (ev.clientX - startX));
        setLiveRailWidth(last);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        setLiveRailWidth(null);
        if (last !== startW) {
          setRailWidth(last);
          railState.persist({ deckRailWidth: last });
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [railWidth, railState],
  );

  // Remember the slide on screen, for the tab and for the file, once the first
  // load has placed it (before that, index 0 is only the initial state).
  const currentSlideId = deck?.slides[slideIndex]?.id ?? null;
  useEffect(() => {
    if (!currentSlideId || restoreSlideRef.current !== null) return;
    railState.persist({ deckSlideId: currentSlideId });
    rememberDeckSlide(path, scope, currentSlideId);
  }, [currentSlideId, railState, path, scope]);

  // In a popout, the opened deck asks for the window's repaint nudge twice:
  // once when the editor replaces "Opening presentation…", and once when the
  // stage's first page is drawn. A large plate opens well after the popout's
  // own first frame (which asked already), and WebKitGTK kept showing the
  // loading line until the window was resized. Once each per view, like
  // `PdfViewer`; a no-op outside a popout.
  const deckShown = deck != null;
  const deckShownAsked = useRef(false);
  useEffect(() => {
    if (!deckShown || deckShownAsked.current) return;
    deckShownAsked.current = true;
    return askPopoutRepaint();
  }, [deckShown]);
  const pagePaintAsked = useRef(false);
  const onStagePagePainted = useCallback(() => {
    if (pagePaintAsked.current) return;
    pagePaintAsked.current = true;
    askPopoutRepaint();
  }, []);

  // --- render ------------------------------------------------------------

  const slide = deck?.slides[slideIndex];
  const hasSel = selection.size > 0;
  const pageBox = deck
    ? slidePageBox(deck, slide)
    : { width: DEFAULT_PAGE_WIDTH, height: DEFAULT_PAGE_HEIGHT };
  // Position in the TALK — a skipped slide is not part of the count a footer's
  // `{n}` should show, or the presenter should pace against (#106).
  const talkCount = deck ? deck.slides.filter((s) => !s.skip).length : 0;
  const talkIndex =
    deck && slide ? deck.slides.filter((s) => !s.skip).findIndex((s) => s.id === slide.id) : 0;
  /** Slide `i`'s step within its Beamer frame, or null when it is a frame of
   *  its own (or skipped): the rail's bracket and badge, the Animate note. */
  const frameOf = (i: number) => frameSteps[i] ?? null;

  if (error) {
    return (
      <div className="file-viewer">
        <div className="file-viewer-error">{error}</div>
      </div>
    );
  }
  if (!deck) {
    return (
      <div className="file-viewer">
        <div className="file-viewer-loading">
          {loadProgress && loadProgress.done < loadProgress.total
            ? t("deckView.openingPresentationPages", loadProgress)
            : t("deckView.openingPresentation")}
        </div>
      </div>
    );
  }

  return (
    <div className="file-viewer deck-view" tabIndex={0} onKeyDown={onKeyDown}>
      <div className="file-viewer-pdf-toolbar" role="group" aria-label={t("deckView.presentationToolsAria")}>
        <span className="deck-toolbar-title">
          {t("deckView.presentationTitle")} <UntestedTag id="deckView.presentationTitle" />
        </span>
        <span className="file-viewer-pdf-toolbar-sep" />
        <button
          className="file-viewer-zoom-btn"
          disabled={slideIndex <= 0}
          onClick={() => stepSlide(-1)}
          title={t("deckView.prevSlideTitle")}
          aria-label={t("deckView.prevSlideTitle")}
        >
          <ChevronLeftIcon />
        </button>
        <SlideNumberField
          className="deck-slide-counter"
          label={<span aria-live="polite">{deck.slides.length ? `${slideIndex + 1} / ${deck.slides.length}` : "0 / 0"}</span>}
          current={slideIndex + 1}
          count={deck.slides.length}
          onGo={(i) => {
            setSlideIndex(i);
            setSelection(new Set());
          }}
        >
          <UntestedTag id="deckPresenter.gotoField" />
        </SlideNumberField>
        <button
          className="file-viewer-zoom-btn"
          disabled={slideIndex >= deck.slides.length - 1}
          onClick={() => stepSlide(1)}
          title={t("deckView.nextSlideTitle")}
          aria-label={t("deckView.nextSlideTitle")}
        >
          <ChevronRightIcon />
        </button>
        <UntestedTag id="deckView.slideNav" />
        <span className="file-viewer-pdf-toolbar-sep" />
        <button className="file-viewer-zoom-btn" onClick={addText} title={t("deckView.addTextBoxTitle")}>
          T
        </button>
        <button className="file-viewer-zoom-btn" onClick={addRect} title={t("deckView.addRectTitle")}>
          <WindowIcon />
        </button>
        <button
          className="file-viewer-zoom-btn"
          onClick={() => setPicking("new")}
          title={t("deckView.addIconTitle")}
        >
          ☆
        </button>
        <button
          className="file-viewer-zoom-btn"
          onClick={() => void addImage()}
          title={t("deckView.addImageTitle")}
        >
          ▣
        </button>
        <button
          className="file-viewer-zoom-btn"
          onClick={() => void addTexFigure()}
          disabled={!texAvailable || texBusyIds.size > 0}
          title={t("deckView.addTexFigureTitle")}
        >
          𝒯+
        </button>
        <span className="file-viewer-pdf-toolbar-sep" />
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={duplicateSelection}
          title={chordHint(t("deckView.duplicateSelectionTitle"), { key: "d", ctrl: true })}
        >
          ⧉
        </button>
        <span className="file-viewer-pdf-toolbar-sep" />
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => alignObjects(l, ids, "left"))}
          title={t("deckView.alignLeftTitle")}
        >
          ⇤
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => alignObjects(l, ids, "hcenter"))}
          title={t("deckView.centerHorizontalTitle")}
        >
          ⇔
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => alignObjects(l, ids, "right"))}
          title={t("deckView.alignRightTitle")}
        >
          ⇥
        </button>
        {/* The vertical half of `alignObjects`, and `distributeObjects` — both
            modelled and tested from the start, neither reachable from any UI
            (TODO V #119). */}
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => alignObjects(l, ids, "top"))}
          title={t("deckView.alignTopTitle")}
        >
          ⤒|
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => alignObjects(l, ids, "vcenter"))}
          title={t("deckView.centerVerticalTitle")}
        >
          ⇕
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => alignObjects(l, ids, "bottom"))}
          title={t("deckView.alignBottomTitle")}
        >
          ⤓|
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={selection.size < 3}
          onClick={() => withObjects((l, ids) => distributeObjects(l, ids, "h"))}
          title={t("deckView.distributeHTitle")}
        >
          ⇹
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={selection.size < 3}
          onClick={() => withObjects((l, ids) => distributeObjects(l, ids, "v"))}
          title={t("deckView.distributeVTitle")}
        >
          ⇳
        </button>
        <span className="file-viewer-pdf-toolbar-sep" />
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => toFront(l, ids))}
          title={t("deckView.bringFrontTitle")}
        >
          ⤒
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => raiseObjects(l, ids))}
          title={t("deckView.raiseTitle")}
        >
          ↑
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => lowerObjects(l, ids))}
          title={t("deckView.lowerTitle")}
        >
          ↓
        </button>
        <button
          className="file-viewer-zoom-btn"
          disabled={!hasSel}
          onClick={() => withObjects((l, ids) => toBack(l, ids))}
          title={t("deckView.sendBackTitle")}
        >
          ⤓
        </button>
        <span className="file-viewer-pdf-toolbar-sep" />
        {/* The editor's modes: the shared segmented control, so they read as
            one pick-one switch rather than loose words in the toolbar. */}
        <div className="seg deck-mode-seg" role="group" aria-label={t("deckView.modesAria")}>
          <button
            className={mode === "design" ? "active" : undefined}
            aria-pressed={mode === "design"}
            onClick={() => setMode("design")}
            title={t("deckView.designModeTitle")}
          >
            {t("deckView.designModeBtn")}
          </button>
          <button
            className={mode === "animate" ? "active" : undefined}
            aria-pressed={mode === "animate"}
            onClick={() => setMode("animate")}
            title={t("deckView.animateModeTitle")}
          >
            {t("deckView.animateModeBtn")}
          </button>
          <button
            className={mode === "notes" ? "active" : undefined}
            aria-pressed={mode === "notes"}
            onClick={() => setMode("notes")}
            title={t("deckView.notesModeTitle")}
          >
            {t("deckView.notesModeBtn")}
          </button>
          <button
            className={mode === "tex" ? "active" : undefined}
            aria-pressed={mode === "tex"}
            onClick={() => setMode("tex")}
            title={t("deckView.texModeTitle")}
          >
            TeX
          </button>
          <button
            className={mode === "deck" ? "active" : undefined}
            aria-pressed={mode === "deck"}
            onClick={() => setMode("deck")}
            title={t("deckView.deckModeTitle")}
          >
            {t("deckView.deckModeBtn")}
          </button>
        </div>
        {/* Animate's two views: the slide on the stage, or every slide's
            animations in one table. */}
        {mode === "animate" && (
          <div className="seg deck-mode-seg" role="group" aria-label={t("deckView.animViewAria")}>
            <button
              className={animView === "slide" ? "active" : undefined}
              aria-pressed={animView === "slide"}
              onClick={() => setAnimView("slide")}
            >
              {t("deckView.animViewSlide")}
            </button>
            <button
              className={animView === "all" ? "active" : undefined}
              aria-pressed={animView === "all"}
              onClick={() => setAnimView("all")}
              title={t("deckView.animViewAllTitle")}
            >
              {t("deckView.animViewAll")} <UntestedTag id="deckView.animViewAll" />
            </button>
          </div>
        )}
        <span className="file-viewer-pdf-toolbar-sep" />
        <button
          className="file-viewer-zoom-btn file-viewer-zoom-text"
          // Shift presents from the beginning; a plain click resumes at the slide
          // being edited, which is what "let me see how this looks" means — and
          // walking the whole deck to check one slide was the old cost (#114).
          onClick={(e) => {
            const from = e.shiftKey ? 0 : slideIndex;
            const startAt = Math.max(0, slideStopIndex(sequence(deck), from));
            void speakerWin.open(startAt).then((opened) => {
              if (opened) return;
              setPresentFrom(from);
              setPresenting(true);
            });
          }}
          disabled={deck.slides.length === 0}
          title={t("deckView.presentTitle")}
        >
          <PlayIcon /> {t("deckView.presentBtn")}
        </button>
        <button
          className="file-viewer-zoom-btn file-viewer-zoom-text"
          onClick={() => void doExport("layers")}
          disabled={exporting || !metrics}
          title={
            fontWarning
              ? t("deckView.exportPdfTitleWarn", { warning: fontWarning })
              : t("deckView.exportPdfTitle")
          }
        >
          {exporting ? t("deckView.exportingBtn") : t("deckView.exportPdfBtn")}
          {fontWarning && <span className="deck-export-warn" title={fontWarning}>!</span>}
        </button>
        <button
          className="file-viewer-zoom-btn file-viewer-zoom-text"
          onClick={() => void doExport("slides")}
          disabled={exporting || !metrics}
          title={
            fontWarning
              ? t("deckView.exportSlidesTitleWarn", { warning: fontWarning })
              : t("deckView.exportSlidesTitle")
          }
        >
          {t("deckView.exportSlidesBtn")} <UntestedTag id="deckView.exportSlidesBtn" />
        </button>
        <span className="file-viewer-header-spacer" />
        {/* Driven by `dirty`, not by the in-flight write: the old label said
            "Saved" for the whole 800 ms debounce window, i.e. exactly while the
            edit was NOT on disk (TODO V #93). */}
        <span className="deck-save-state" aria-live="polite">
          {saving
            ? t("deckView.savingState")
            : hold
              ? t("deckView.notSavingState")
              : dirty
                ? t("deckView.unsavedState")
                : t("deckView.savedState")}
        </span>
        <button className="file-viewer-zoom-btn" onClick={onOpenExternally} title={t("deckView.openExternallyTitle")}>
          <ArrowUpRightIcon />
        </button>
      </div>

      {/* The write is held. Blocking-ish rather than a passing notice, because
          the alternative to reading it is losing part of the file (TODO V #94). */}
      {/* Floated over the slide area's top edge: a poll's reload or a typed
          character the font can't draw must not move or rescale the stage. */}
      <FloatingBanners>
      {hold && (
        <div key="hold" className="file-viewer-banner deck-hold-banner">
          <span>{hold}</span>
          <button
            className="deck-inspector-btn"
            onClick={() => {
              dismissedHoldRef.current = hold;
              setHold(null);
            }}
            title={t("deckView.editAnywayTitle")}
          >
            {t("deckView.editAnywayBtn")}
          </button>
          <button className="deck-inspector-btn" onClick={() => setReloadNonce((n) => n + 1)}>
            {t("deckView.reloadFromDiskBtn")}
          </button>
        </div>
      )}

      {notice && <div key="notice" className="file-viewer-banner">{notice}</div>}
      {fontWarning && <div key="font" className="file-viewer-banner deck-font-banner">{fontWarning}</div>}
      </FloatingBanners>

      <div className="deck-body">
        <div
          ref={railRef}
          className="deck-rail"
          role="listbox"
          aria-label={t("deckView.slidesAria")}
          style={{ width: liveRailWidth ?? railWidth }}
          {...railClips.railDropProps}
        >
          <div className="deck-rail-head">{t("deckView.slidesHead")}</div>
          {deck.slides.map((s, i) => (
            <Fragment key={s.id}>
            <div
              className={`deck-rail-item${i === slideIndex ? " active" : ""}${
                s.skip ? " skipped" : ""
              }${frameOf(i) ? " in-frame" : ""}${frameOf(i) && leads[i] !== i ? " frame-step" : ""}${
                railClips.dropTarget === s.id ? " clip-drop" : ""
              }`}
              {...{ [RAIL_SLIDE_ATTR]: s.id }}
              role="option"
              aria-selected={i === slideIndex}
              tabIndex={0}
              style={{ aspectRatio: `${deck.pageWidth} / ${deck.pageHeight}` }}
              onClick={() => {
                setSlideIndex(i);
                setSelection(new Set());
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  setSlideIndex(i);
                  setSelection(new Set());
                }
              }}
            >
              <DeckRailThumb
                doc={doc}
                page={s.anchor.page}
                width={Math.max(1, (liveRailWidth ?? railWidth) - 12)}
                height={Math.max(1, ((liveRailWidth ?? railWidth) - 12) * (deck.pageHeight / deck.pageWidth))}
              />
              <span className="deck-rail-num">{i + 1}</span>
              {frameOf(i) && (
                <span
                  className="deck-rail-frame"
                  title={t("deckView.frameStepTitle", { n: frameOf(i)!.step, total: frameOf(i)!.steps })}
                >
                  {t("deckView.frameStepBadge", { n: frameOf(i)!.step, total: frameOf(i)!.steps })}
                </span>
              )}
              {s.objects.length > 0 && (
                <span
                  className="deck-rail-badge"
                  title={t("deckView.layerObjectsTitle", { n: s.objects.length })}
                >
                  {s.objects.length}
                </span>
              )}
              {railClips.dropTarget === s.id && (
                <span className="deck-rail-drop">
                  <PlayIcon /> {t("deckView.clipDropHere")}
                </span>
              )}
              {/* Reorder and copy are both durable — reorder moves this slide in the
                  presentation sequence, copy adds a clone that backs the same base
                  page; neither changes the base PDF. */}
              <span className="deck-rail-actions">
                <button
                  className="deck-rail-act-btn"
                  disabled={i === 0}
                  title={t("deckView.moveEarlierTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    moveSlide(i, -1);
                  }}
                >
                  ▲
                </button>
                <button
                  className="deck-rail-act-btn"
                  disabled={i === deck.slides.length - 1}
                  title={t("deckView.moveLaterTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    moveSlide(i, 1);
                  }}
                >
                  ▼
                </button>
                <button
                  className="deck-rail-act-btn"
                  title={t("deckView.duplicateSlideTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    duplicateSlide(i);
                  }}
                >
                  ⧉
                </button>
                {/* Skip and delete: `removeSlides` and `blankSlide` were written
                    and tested but had no caller at all, so a deck could only ever
                    grow (TODO V #106). */}
                <button
                  className={`deck-rail-act-btn${s.skip ? " active" : ""}`}
                  title={s.skip ? t("deckView.includeSlideTitle") : t("deckView.skipSlideTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleSkip(i);
                  }}
                >
                  ⤫
                </button>
                <button
                  className="deck-rail-act-btn"
                  title={t("deckView.addBlankAfterTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    addBlankSlide(i);
                  }}
                >
                  +
                </button>
                <button
                  className="deck-rail-act-btn deck-rail-act-danger"
                  title={t("deckView.removeSlideTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteSlide(i);
                  }}
                >
                  ␡
                </button>
              </span>
            </div>
            {s.after && (
              <DeckRailClip
                clip={s.after}
                active={i === slideIndex && mode === "animate"}
                unplayable={clipUnplayable(s.after)}
                dragDy={railClips.drag?.fromId === s.id ? railClips.drag.dy : null}
                onPointerDown={(e) => railClips.startDrag(e, s.id)}
                onOpen={() => {
                  setSlideIndex(i);
                  setSelection(new Set());
                  setMode("animate");
                }}
                onRemove={() => patchClip(s.id, null)}
              />
            )}
            </Fragment>
          ))}
          <button
            className="deck-rail-add"
            title={t("deckView.addBlankEndTitle")}
            onClick={() => addBlankSlide(deck.slides.length - 1)}
          >
            + {t("deckView.addBlankEndBtn")}
          </button>
        </div>

        <div
          className="deck-rail-resize"
          title={t("deckView.resizeRailTitle")}
          onPointerDown={startRailResize}
        />

        {deck && slide && playing && mode === "animate" ? (
          <DeckAnimatePlayer
            key={`play-${slideIndex}`}
            deck={deck}
            slideIndex={slideIndex}
            doc={doc}
            metrics={metrics}
            assets={assets}
            gifs={gifs}
            failedGifs={failedGifs}
            videos={videos}
            failedVideos={failedVideos}
            deckPath={path}
            scope={scope}
            onDone={() => setPlaying(false)}
          />
        ) : slide && mode === "animate" && animView === "all" ? (
          <DeckAnimations
            deck={deck}
            slideIndex={slideIndex}
            frameOf={frameOf}
            thumb={(s) => (
              <DeckRailThumb
                doc={doc}
                page={s.anchor.page}
                width={ANIMS_THUMB_WIDTH}
                height={Math.max(1, ANIMS_THUMB_WIDTH * (deck.pageHeight / deck.pageWidth))}
                root=".deck-anims-list"
              />
            )}
            clipUnplayable={clipUnplayable}
            enabled={paneVisible}
            onSelectSlide={(i) => {
              setSlideIndex(i);
              setSelection(new Set());
            }}
            onTransition={(ids, transition) =>
              commit((d) => {
                const hit = (x: Slide) => ids.includes(x.id) && x.transition !== transition;
                return d.slides.some(hit)
                  ? { ...d, slides: d.slides.map((x) => (hit(x) ? { ...x, transition } : x)) }
                  : d;
              })
            }
            onClipAdvance={(id, advance) => patchClip(id, (a) => ({ ...a, advance }))}
            onClipRemove={(id) => patchClip(id, null)}
            onClipFile={assignClipFile}
            onClipRefused={refuseClipFile}
            onClipMove={moveClipTo}
            onPickClip={(id) => void pickClipFor(id)}
            onPlay={(i) => {
              setSlideIndex(i);
              setSelection(new Set());
              setPlaying(true);
            }}
          />
        ) : slide ? (
          <DeckStage
            slide={slide}
            doc={doc}
            // The SLIDE's box, not the deck's: a plate that mixes page sizes (a
            // portrait appendix, an inserted landscape figure page) otherwise
            // mis-scales every layer on those pages (TODO V #112).
            pageWidth={pageBox.width}
            pageHeight={pageBox.height}
            margin={deck.theme.margin}
            selection={selection}
            onSelectionChange={setSelection}
            onObjectsChange={setObjects}
            assets={assets}
            metrics={metrics}
            previewStep={mode === "animate" ? previewStep : undefined}
            showBuildBadges={mode === "animate"}
            footer={footerObject(deck, talkIndex, talkCount, pageBox.height)}
            onPagePainted={onStagePagePainted}
            onEditObject={(obj) => {
              if (obj.kind === "image" && obj.texSrc) editTexObject(obj);
            }}
            onTextChange={(id, text) =>
              // Keyed per object, so a sentence typed on the slide is ONE undo
              // step rather than one per character (TODO V #104).
              setObjects(
                updateObjects(slide.objects, [id], (o) =>
                  o.kind === "text" ? { ...o, text } : o,
                ),
                `text:${id}`,
              )
            }
          />
        ) : (
          <div className="deck-stage deck-stage-empty">
            <p>{t("deckView.noBasePdfMsg")}</p>
            {texAvailable ? (
              <>
                <p>{t("deckView.canWriteStarterMsg")}</p>
                <button
                  className="deck-inspector-btn"
                  onClick={() => void generateBase()}
                  disabled={generating}
                >
                  {generating ? t("deckTexPanel.compiling") : t("deckView.createStarterBtn")}
                </button>
              </>
            ) : (
              <p>{t("deckView.noLatexEngineMsg")}</p>
            )}
          </div>
        )}

        {mode === "deck" ? (
          <DeckThemePanel
            deck={deck}
            selected={slide?.objects.filter((o) => selection.has(o.id)) ?? []}
            onDeckChange={commit}
            onApplyTextToAll={() =>
              commit((d) => ({
                ...d,
                slides: d.slides.map((s) => ({
                  ...s,
                  objects: s.objects.map((o) =>
                    o.kind === "text" ? { ...o, style: { ...d.theme.text } } : o,
                  ),
                })),
              }))
            }
          />
        ) : mode === "tex" ? (
          <DeckTexPanel
            deck={deck}
            slideSource={
              slide && paneVisible ? (
                <DeckSlideTex
                  pdfPath={doc && slide.anchor.page >= 1 ? resolveRel(dirOf(path), deck.base ?? pdfPathForDeck(path)) : null}
                  page={slide.anchor.page}
                  pageWidth={pageBox.width}
                  pageHeight={pageBox.height}
                  scope={scope}
                  mainTex={
                    deck.source
                      ? resolveRel(dirOf(path), deck.source)
                      : resolveRel(dirOf(path), deck.base ?? pdfPathForDeck(path)).replace(/\.pdf$/i, ".tex")
                  }
                  reloadKey={doc}
                  reachable={!isRemote || hostConnected}
                  canCompile={texAvailable}
                  drafts={slideTexDrafts}
                  beforeRebuild={() => flushRef.current()}
                  onRebuilt={() => {
                    // A reload re-reads the sidecar: never over layer edits the
                    // flush could not write (a held deck).
                    if (dirtyRef.current) setNotice(t("deckSlideTex.reloadHeld"));
                    else setReloadNonce((n) => n + 1);
                  }}
                />
              ) : null
            }
            onJump={jumpToTexFigure}
            onEditTex={editTexObject}
            onRecompileTex={(obj) => void recompileTexObject(obj)}
            texBusyIds={texBusyIds}
          />
        ) : mode === "notes" && slide ? (
          <DeckNotes
            slide={slide}
            onSlideChange={patchSlide}
            onImport={() => void importTexNotes()}
            importing={importingNotes}
          />
        ) : mode === "animate" && slide ? (
          <DeckAnimate
            slide={slide}
            selection={selection}
            onObjectsChange={setObjects}
            onSlideChange={patchSlide}
            previewStep={previewStep}
            onPreviewStep={setPreviewStep}
            toDeckRelative={toDeckRelative}
            onPlay={() => setPlaying((p) => !p)}
            playing={playing}
            frame={frameOf(slideIndex) ?? undefined}
            onTransitionToFrame={transitionToFrame}
            videoUrl={slide.after ? videos.get(gifKey(slide.after)) : undefined}
            videoFailed={slide.after ? failedVideos.has(gifKey(slide.after)) : false}
            videoUnplayable={slide.after ? clipUnplayable(slide.after) : false}
            onLoadVideo={() => setPickClip(slide.after?.id ?? null)}
            onPickPoster={(ms, png) => void pickVideoPoster(ms, png)}
            onVideoBroken={() => slide.after && setBrokenClips((cur) => new Set(cur).add(gifKey(slide.after!)))}
          />
        ) : (
          <DeckInspector
            objects={slide?.objects ?? []}
            selection={selection}
            onChange={setObjects}
            onPickIcon={() => setPicking("replace")}
            onEditTex={editTexObject}
            onRecompileTex={(obj) => void recompileTexObject(obj)}
            onReplaceImage={(obj) => void replaceImage(obj)}
            missingFonts={fonts.missing}
            texBusyIds={texBusyIds}
          />
        )}
      </div>

      {picking && <IconPicker onPick={addIcon} onClose={() => setPicking(null)} />}
      {dialogs}

      {presenting && (
        <DeckPresenter
          deck={deck}
          doc={doc}
          metrics={metrics}
          assets={assets}
          path={path}
          scope={scope}
          startAt={Math.max(0, slideStopIndex(sequence(deck), presentFrom))}
          onClose={() => setPresenting(false)}
        />
      )}

      <FloatingBanners placement="bottom">
      {deck.detached.length > 0 && (
        <div key="detached" className="file-viewer-banner deck-detached-banner">
          <span>
            {t(
              deck.detached.length === 1 ? "deckView.detachedBannerOne" : "deckView.detachedBannerMany",
              { n: deck.detached.length },
            )}
          </span>
          {deck.detached.map((d, i) => (
            <button
              key={i}
              className="deck-inspector-btn"
              title={t("deckView.detachedObjTitle", { n: d.objects.length, page: d.from.page })}
              onClick={() => commit((cur) => reattach(cur, i, slideIndex))}
            >
              {t("deckView.detachedRestoreBtn", {
                page: d.from.page,
                count: d.objects.length,
                n: slideIndex + 1,
              })}
            </button>
          ))}
        </div>
      )}
      </FloatingBanners>
      {/* `tabKey`/`groupId` are threaded for the presenter and per-tab state that
          Phases 6–7 add; referenced here so the props are not silently dropped. */}
      <span hidden data-tab-key={tabKey ?? ""} data-group-id={groupId ?? ""} />
    </div>
  );
}
