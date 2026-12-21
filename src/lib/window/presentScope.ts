/**
 * The **presentation windows** across a scope change: what the main window
 * leaves goes away with the scope, and comes back when that scope does.
 *
 * - A **PDF present window** (`lib/viewers/pdfPresent.ts`) is closed, so a PDF
 *   shown fullscreen from one project's tab never stays over the next project,
 *   and coming back opens it again on the sheet it was left on. Closed rather
 *   than hidden: its own record of file and sheet (`readLastPresent`, written as
 *   it turns pages) is all a reopen needs, filed under the scope left, and the
 *   reopen seeds itself from it through the curtain's resume path
 *   (`takePresentResume`), so no tab has to answer and none can send its older
 *   page. That record names one file, so with two PDFs presented at once only
 *   the last-turned one comes back.
 * - A **deck talk** (its speaker window and audience window) is hidden instead
 *   (`presenter_park_talks`): the talk holds more than a page (timer, blank
 *   screen, the audience window's placement) and keeps running underneath, so
 *   coming back shows both windows as they were (`presenter_unpark_talks`).
 *
 * Kept in memory: a restart restores nothing.
 *
 * The sleep inhibitor goes first, as the window's own close does it (`usePresentWindow`'s `beforeClose`):
 * `close_presenter_window` destroys the renderer, so the window's unmount
 * cleanup that would release it is not guaranteed to run; a hidden talk would
 * otherwise keep the machine awake while another project is worked on, so a
 * shown one takes the hold back.
 *
 * Switches run one at a time: a quick switch back must not open the window while
 * the close for leaving is still destroying it (same label, so the open would
 * refocus the dying window and come to nothing).
 */
import { invoke } from "@tauri-apps/api/core";
import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import {
  type PdfPresentSeed,
  isPdfPresentLabel,
  pdfPresentLabel,
  readLastPresent,
  readPresentScreen,
  takePresentResume,
  writeLastPresent,
} from "../viewers/pdfPresent";

/** A deck talk window hidden by `presenter_park_talks`. */
interface ParkedTalk {
  label: string;
  fullscreen: boolean;
  /** Its monitor's index, handed back so a fullscreen window re-enters there. */
  monitor?: number | null;
}

/** Scope → the PDF its present window showed when the scope was left. */
const parked = new Map<string, PdfPresentSeed>();
/** Scope → the deck talk windows hidden when it was left. */
const parkedTalks = new Map<string, ParkedTalk[]>();
let queue: Promise<void> = Promise.resolve();

async function closeFor(leaving: string): Promise<void> {
  let labels: string[];
  try {
    labels = (await getAllWebviewWindows()).map((w) => w.label).filter(isPdfPresentLabel);
  } catch {
    return;
  }
  // Nothing open: an entry still parked here is one a quick pass-through
  // skipped (`reopenFor`), kept for the next real visit; a reopened one is gone.
  if (labels.length === 0) return;
  const last = readLastPresent();
  if (last && labels.includes(pdfPresentLabel(last.path))) {
    parked.set(leaving, { path: last.path, scope: last.scope, page: last.page });
  }
  await invoke("presenter_release_sleep").catch(() => {});
  await Promise.all(
    labels.map((label) => invoke("close_presenter_window", { label }).catch(() => {})),
  );
}

async function parkTalksFor(leaving: string): Promise<void> {
  let talks: ParkedTalk[];
  try {
    talks = (await invoke<ParkedTalk[] | null>("presenter_park_talks")) ?? [];
  } catch {
    return;
  }
  if (talks.length === 0) return;
  parkedTalks.set(leaving, [...(parkedTalks.get(leaving) ?? []), ...talks]);
  await invoke("presenter_release_sleep").catch(() => {});
}

async function unparkTalksFor(entering: string, stillCurrent: () => boolean): Promise<void> {
  const talks = parkedTalks.get(entering);
  if (!talks || !stillCurrent()) return;
  parkedTalks.delete(entering);
  await invoke("presenter_unpark_talks", { talks }).catch(() => {});
  await invoke("presenter_inhibit_sleep", { reason: "Presenting a deck" }).catch(() => {});
}

async function reopenFor(entering: string, stillCurrent: () => boolean): Promise<void> {
  const seed = parked.get(entering);
  // Moved on before this ran: the entry waits for the next visit.
  if (!seed || !stillCurrent()) return;
  parked.delete(entering);
  const label = pdfPresentLabel(seed.path);
  writeLastPresent({ ...seed, resume: true });
  try {
    await invoke("open_presenter_window", {
      label,
      fullscreen: true,
      monitor: readPresentScreen(),
    });
  } catch {
    // Never opened: leave no resume for a later Present to trip over.
    takePresentResume(label);
  }
}

/**
 * The main window moved from scope `leaving` to `entering`: close the PDF
 * present windows and hide the deck talk windows, remembering them for
 * `leaving`, then bring back what `entering` had, unless `stillCurrent` says the
 * scope has moved on again.
 */
export function switchPresentScope(
  leaving: string,
  entering: string,
  stillCurrent: () => boolean,
): Promise<void> {
  const run = queue.then(async () => {
    await closeFor(leaving);
    await parkTalksFor(leaving);
    await unparkTalksFor(entering, stillCurrent);
    await reopenFor(entering, stillCurrent);
  });
  queue = run.catch(() => {});
  return run;
}

/** Test seam: forget every parked window. */
export function resetParkedPresent(): void {
  parked.clear();
  parkedTalks.clear();
}
