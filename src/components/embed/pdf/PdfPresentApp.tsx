/**
 * The fullscreen **PDF present window**: one PDF, one sheet at a time, nothing
 * else on the screen.
 *
 * It is its own OS window and its own JS heap (`?present=present-pdf-…`, see
 * `pdfPresent.ts`), so it loads the file itself, keeps its own theme, and owns
 * its own position in the document from the moment it is seeded. The editor tab
 * that opened it is not a remote control: a PDF on a projector is *one*
 * display, and the reader is standing at whichever keyboard is in front of them.
 *
 * Everything here is deliberately small: no thumbnails, no text layer, no
 * remarks. The heavy viewer already exists in `PdfViewer` and is what this
 * window is an escape *from*; reusing it would have put its toolbar on the
 * projector. The one strip it does carry is `PdfPresentBar` (talk clock, sheet
 * controls, blanking), which `H` takes off the screen and brings back.
 *
 * It follows the file on disk the way the viewer does: a recompile while the
 * window is up repaints the same sheet from the new bytes, with the old sheet
 * left on screen until the new one is ready.
 *
 * The window plumbing it shares with the deck's audience window (theme,
 * fullscreen, screens, closing, asking for a seed) lives in `../present/`.
 *
 * The browser desktop client has one window, so there the same component is an
 * overlay in the app's own page (`inline`, `PdfPresentOverlay`).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { loadPdf } from "../../../lib/viewers/pdfLoad";
import { fileMtime, readFileBytes } from "../../../lib/files/fileAccess";
import { useDiskReloadPoll } from "../../../lib/useDiskReloadPoll";
import { useT } from "../../../lib/i18n";
import { forPlatformKeys } from "../../../lib/shortcuts/shortcuts";
import { basename } from "../../../lib/paths";
import { osFullscreenChord } from "../../../lib/shortcuts/shortcutHint";
import { storageKey } from "../../../lib/brand";
import {
  type MonitorPick,
  type PdfPresentSeed,
  PDF_PRESENT_READY,
  clampPage,
  pdfPresentSeedEvent,
  takePresentResume,
  writeLastPresent,
  writePresentScreen,
} from "../../../lib/viewers/pdfPresent";
import { UntestedTag } from "../../common/UntestedTag";
import { releaseScreenAwake, useScreenAwake } from "../present/useScreenAwake";
import { usePresentWindow } from "../present/usePresentWindow";
import { useSeedRequest } from "../present/useSeedRequest";
import { useTalkTimer } from "../present/useTalkTimer";
import { type PresentBlank, PdfPresentBar } from "./PdfPresentBar";
import { PdfPresentLaser } from "./PdfPresentLaser";
import { PdfPresentSheet } from "./PdfPresentSheet";

/** A recompile rewrites the PDF in place, so a read can catch it mid-write and
 *  pdf.js throws on the truncated bytes. Retried at this spacing, as the viewer
 *  does, while the last good sheet stays up. */
const RELOAD_RETRY_MS = 250;
const RELOAD_MAX_RETRIES = 12;

/** How long the key hint stays up after the first sheet appears. */
const HINT_MS = 4000;

/** Whether the bottom bar is up, remembered per machine, so a reader who
 *  presents bare does not have to press `H` at the start of every talk. */
const BAR_KEY = storageKey("pdfPresent.bar");

function readBarShown(): boolean {
  try {
    return localStorage.getItem(BAR_KEY) !== "hidden";
  } catch {
    return true;
  }
}

function writeBarShown(shown: boolean) {
  try {
    localStorage.setItem(BAR_KEY, shown ? "shown" : "hidden");
  } catch {
    // A blocked store only costs the memory of the choice.
  }
}

export interface PdfPresentAppProps {
  /** This window's Tauri label, from `?present=`: the seed channel's namespace. */
  label: string;
  /** Set in the browser client: the seed is handed over rather than asked for,
   *  and closing hands back to the page. */
  inline?: { seed: PdfPresentSeed; onClose: () => void };
}

export function PdfPresentApp({ label, inline }: PdfPresentAppProps) {
  const t = useT();

  // --- the window ----------------------------------------------------------

  // Don't let the screensaver blank a projector mid-talk. Closing releases the
  // hold FIRST: `destroy()` takes the renderer with it, so the unmount cleanup
  // after it is not guaranteed to run.
  useScreenAwake("Presenting a PDF");
  const win = usePresentWindow({ initialFullscreen: true, beforeClose: releaseScreenAwake, onClose: inline?.onClose });

  /** Hop to the next monitor, fullscreen there, and remember it for the next
   *  Present: the fix for "it opened on the wrong screen" (`pdfPresent.ts`). */
  const nextScreen = useCallback(() => {
    void invoke<MonitorPick | null>("presenter_next_monitor", { label })
      .then((pick) => {
        if (pick) writePresentScreen(pick);
      })
      .catch(() => {});
  }, [label]);

  // --- the seed ------------------------------------------------------------

  const [seed, setSeed] = useState<PdfPresentSeed | null>(null);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState(1);
  const countRef = useRef(0);
  countRef.current = count;

  const { unanswered } = useSeedRequest<PdfPresentSeed>({
    label,
    seedEvent: pdfPresentSeedEvent(label),
    readyEvent: PDF_PRESENT_READY,
    onSeed: (next) => {
      setSeed(next);
      // A re-seed (the reader pressed Present again, from a different sheet)
      // moves this window to where they now are. The clamp needs the page
      // count, which the load below re-applies once the document is open.
      setPage(clampPage(next.page, countRef.current || next.page));
    },
    // Reopened from the curtain: this window already knows where it left off,
    // and asks no tab (a tab's answer would be its own older page).
    heldSeed: () => inline?.seed ?? takePresentResume(label),
  });

  // Kept as it goes, for the curtain's way back (`pdfPresent.ts`).
  useEffect(() => {
    if (seed) writeLastPresent({ path: seed.path, scope: seed.scope, page });
  }, [seed, page]);

  // --- the document --------------------------------------------------------

  const path = seed?.path ?? "";
  const scope = seed?.scope ?? null;
  const startPage = seed?.page ?? 1;

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [painted, setPainted] = useState(false);
  /** Bumped when the file's mtime advances: the load below re-reads it. */
  const [diskVersion, setDiskVersion] = useState(0);
  /** The mtime the shown bytes were read at; null until the first read. */
  const lastMtime = useRef<number | null>(null);
  /** The file the shown document came from, so a re-read of the same file keeps
   *  the reader's sheet instead of jumping back to the seed's. */
  const loadedKeyRef = useRef("");

  // A new file starts from nothing: the old document goes (the effect owning
  // `doc` destroys it), and so does the mtime baseline.
  useEffect(() => {
    return () => {
      lastMtime.current = null;
      loadedKeyRef.current = "";
      setDoc(null);
      setPainted(false);
    };
  }, [path, scope]);

  // Whatever document is set is destroyed once it is replaced or the window
  // goes: after the swap, so a recompile's old sheet stays painted until the
  // new one is blitted over it.
  useEffect(() => {
    return () => {
      doc?.loadingTask.destroy();
    };
  }, [doc]);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const key = `${scope ?? ""}\0${path}`;
    const attempt = async (tries: number) => {
      try {
        // The mtime is read BEFORE the bytes: a write landing between the two
        // leaves the baseline behind, and the poll reloads once more, rather
        // than recording the newer mtime against the older bytes.
        const mtime = await fileMtime(path, scope).catch(() => null);
        const bytes = await readFileBytes(path, scope);
        // pdf.js DETACHES the buffer it is handed; nothing here needs the bytes
        // afterwards (this window never writes), so it is given them outright.
        const loaded = await loadPdf(bytes);
        if (cancelled) {
          loaded.loadingTask.destroy();
          return;
        }
        const reload = loadedKeyRef.current === key;
        loadedKeyRef.current = key;
        if (mtime != null) lastMtime.current = mtime;
        setDoc(loaded);
        setCount(loaded.numPages);
        // A recompile keeps the sheet the reader is on (a shorter document
        // clamps it); a first open starts where the seed asked.
        setPage((p) => clampPage(reload ? p : startPage, loaded.numPages));
        setError(null);
      } catch (e) {
        if (cancelled) return;
        if (tries < RELOAD_MAX_RETRIES) {
          retry = setTimeout(() => void attempt(tries + 1), RELOAD_RETRY_MS);
          return;
        }
        // With a sheet already up, a recompile that never parsed stays silent:
        // the room keeps the last good sheet and the next write tries again.
        if (loadedKeyRef.current !== key) setError(e instanceof Error ? e.message : String(e));
      }
    };
    void attempt(0);
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
    // Keyed on the FILE, not on the seed: a re-seed for the same path (Present
    // pressed again) moves the sheet without tearing down the document and
    // re-parsing it in front of the room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, scope, diskVersion]);

  // Watch the file for a recompile with the viewer's own poll and cadence
  // (`useDiskReloadPoll`). Nothing is reported until the first read has set the
  // baseline, so the opening read is never doubled; one stat at a time; and not
  // while the window is hidden (showing it again checks at once).
  useDiskReloadPoll(path, scope, () => setDiskVersion((v) => v + 1), {
    baseline: lastMtime,
    seed: false,
    immediate: false,
  });

  const onPainted = useCallback(() => setPainted(true), []);

  // Make sure this window really is fullscreen, but only ONCE the first sheet is
  // on it. `open_presenter_window` fullscreens it itself, after the deferred ±1
  // resize that forces WebKitGTK to paint at all: a window already fullscreen
  // skips that nudge and stays a black rectangle (`commands/presenter.rs`). By
  // the time a sheet has been rendered here that kick is long done, so this is
  // a no-op or the fix for a window the backend left windowed. Once only: a
  // reader who pressed F11 afterwards is never overridden.
  const assertedRef = useRef(false);
  const { setFullscreen } = win;
  useEffect(() => {
    if (!painted || assertedRef.current) return;
    assertedRef.current = true;
    void (async () => {
      if (await getCurrentWindow().isFullscreen().catch(() => true)) return;
      await setFullscreen(true);
    })();
  }, [painted, setFullscreen]);

  // --- what is on top of the sheet ----------------------------------------

  const [hint, setHint] = useState(true);
  const [barShown, setBarShown] = useState(readBarShown);
  const [blank, setBlank] = useState<PresentBlank>(null);
  const [laser, setLaser] = useState(false);

  // The hint retires by itself once there is something to look at.
  useEffect(() => {
    if (!painted) return;
    const timer = setTimeout(() => setHint(false), HINT_MS);
    return () => clearTimeout(timer);
  }, [painted]);

  useEffect(() => writeBarShown(barShown), [barShown]);

  // The clock starts with the first painted sheet, not with the window: a slow
  // file open is not part of the talk. It ticks only while the bar shows it.
  const timer = useTalkTimer({ started: painted, sheet: page, ticking: barShown });

  const toggleBar = () => setBarShown((v) => !v);
  const toggleLaser = () => setLaser((v) => !v);
  const toggleBlank = (mode: "black" | "white") => setBlank((v) => (v === mode ? null : mode));

  // On a blanked screen a turn only lifts the blank, back onto the sheet that
  // was up (what a clicker's next button does in every slide program), so the
  // room never misses a sheet that changed behind the black.
  const step = (delta: number) => {
    if (blank) setBlank(null);
    else setPage((p) => clampPage(p + delta, count));
  };

  // A jump names its sheet, so it lifts the blank AND goes there.
  const goTo = (n: number) => {
    setBlank(null);
    setPage(clampPage(n, count));
  };

  // --- keys ----------------------------------------------------------------

  /** Digits typed toward a "go to sheet N", completed by Enter: the same
   *  gesture the deck presenter answers. */
  const gotoRef = useRef("");

  /** Key → what it does; letters are matched case-blind. `b`/`.` and `w`/`,`
   *  are what presentation clickers send for their blank-screen button. */
  const keys: Record<string, () => void> = {
    // A blanked screen comes back first; only a second Esc closes.
    Escape: () => (blank ? setBlank(null) : win.close()),
    Enter: () => {
      const typed = gotoRef.current;
      gotoRef.current = "";
      if (typed) goTo(Number(typed));
      else step(1);
    },
    h: toggleBar,
    l: toggleLaser,
    b: () => toggleBlank("black"),
    ".": () => toggleBlank("black"),
    w: () => toggleBlank("white"),
    ",": () => toggleBlank("white"),
    t: timer.toggle,
    r: timer.reset,
    s: nextScreen,
    ArrowRight: () => step(1),
    ArrowDown: () => step(1),
    PageDown: () => step(1),
    " ": () => step(1),
    n: () => step(1),
    ArrowLeft: () => step(-1),
    ArrowUp: () => step(-1),
    PageUp: () => step(-1),
    Backspace: () => step(-1),
    p: () => step(-1),
    Home: () => goTo(1),
    End: () => goTo(count),
  };
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const toggleFullscreen = win.toggleFullscreen;

  // As an overlay the app's own key handlers are still mounted underneath, so
  // the keys this takes are claimed ahead of them.
  const overlay = inline !== undefined;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The app's fullscreen chord (F11 unless rebound), before the modifier
      // guard so a rebind to a chord still reaches it.
      if (osFullscreenChord(e)) {
        e.preventDefault();
        toggleFullscreen();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) {
        // Capped, so a leaned-on key cannot build a number that means nothing.
        gotoRef.current = (gotoRef.current + e.key).slice(-4);
        return;
      }
      const run = keysRef.current[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (!run) {
        gotoRef.current = "";
        return;
      }
      e.preventDefault();
      if (overlay) e.stopImmediatePropagation();
      run();
    };
    window.addEventListener("keydown", onKey, overlay);
    return () => window.removeEventListener("keydown", onKey, overlay);
  }, [toggleFullscreen, overlay]);

  // --- render --------------------------------------------------------------

  const shellClass =
    `pdf-present${win.fullscreen ? " is-fullscreen" : ""}${barShown ? " has-bar" : ""}` +
    `${laser ? " is-laser" : ""}`;

  return (
    <div
      className={shellClass}
      // A wheel notch turns one sheet: there is nothing here to scroll within.
      onWheel={(e) => {
        if (e.deltaY !== 0) step(e.deltaY > 0 ? 1 : -1);
      }}
      // Click advances, the way a clicker does. The right button goes back,
      // which is what the second button on most presenters is wired to.
      onClick={() => step(1)}
      onContextMenu={(e) => {
        e.preventDefault();
        step(-1);
      }}
    >
      <PdfPresentSheet doc={doc} page={page} onPainted={onPainted} />
      {!painted && (
        <div className="pdf-present-status">
          {error
            ? t("pdfPresent.loadError", { msg: error })
            : seed
              ? t("pdfPresent.opening")
              : t("pdfPresent.waiting")}
          {!seed && unanswered && (
            <p className="present-no-answer">
              {t("pdfPresent.noAnswer")} <UntestedTag id="present.noAnswer" />
            </p>
          )}
        </div>
      )}
      {blank && <div className={`pdf-present-blank is-${blank}`} />}
      {laser && painted && <PdfPresentLaser />}
      {painted && count > 0 && !barShown && (
        <div className="pdf-present-count" aria-live="off">
          {page} / {count}
        </div>
      )}
      {painted && hint && <div className="pdf-present-hint">{forPlatformKeys(t("pdfPresent.keyHint"))}</div>}
      {painted && count > 0 && barShown && (
        <PdfPresentBar
          fileName={basename(path)}
          page={page}
          count={count}
          timer={timer}
          blank={blank}
          fullscreen={win.fullscreen}
          onStep={step}
          onFirst={() => goTo(1)}
          onLast={() => goTo(count)}
          onBlank={toggleBlank}
          laser={laser}
          onToggleLaser={toggleLaser}
          onToggleFullscreen={win.toggleFullscreen}
          onNextScreen={win.screens > 1 ? nextScreen : undefined}
          onHide={toggleBar}
          onClose={win.close}
        />
      )}
    </div>
  );
}
