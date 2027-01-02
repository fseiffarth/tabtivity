import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type PointerEvent } from "react";
import type { MarkupOpen } from "../markup/openTarget";
import { CloseIcon } from "../glyphs";
import { useT } from "../../../src/lib/i18n";
import { isMedia, markablePicture, openOutside, refreshProjectFile, sentName, viewLimits, viewerFileUrl, type OutboxFile, type TabRow, type ViewerScope } from "../api";
import { shareAs, shareSize, useOutboxShare } from "../outboxShare";
import { ShareSizeSheet } from "./ShareSizeSheet";
import { formatBytes } from "../../../src/lib/formatBytes";
import { isDeckFile } from "../../../src/lib/viewers/fileUtils";
import { isUntested } from "../../../src/lib/untested";
import { MarkupView } from "./MarkupView";
import type { AgentSignal } from "../markup/submitState";
import { openingOutsideStrands } from "../platform";
import { canPrint, clearPrint, printContent } from "../print";
import { useBackLayer } from "../backStack";
import { keepOpened, useKeepOpened } from "../offline/keep";
import { buildPreviewDoc } from "../../../src/lib/viewers/format";
import { isHtmlPage, outsideHosts, pageUrl, type PageMode } from "../htmlPage";
import { HtmlOpenSheet } from "./HtmlOpenSheet";
import { FilesFullButton } from "./FilesFull";
// Startup code: only the three-free halves of the model core. The viewer
// itself (three) is a lazy chunk, fetched when a model is opened.
import { modelFormatOf } from "../../../shared/model3d/formats";
import { modelByteCap } from "../../../shared/model3d/limits";
import { modelDetail, modelReason, type ModelFailure } from "./modelReason";
import type { ModelShooter } from "../markup/modelSnapshot";

type ModelViewerProps = {
  url: string;
  format: NonNullable<ReturnType<typeof modelFormatOf>>;
  bytes?: ArrayBuffer;
  onBytes?: (bytes: ArrayBuffer) => void;
  onReady: () => void;
  onFailed: (failure: ModelFailure) => void;
  /** Mark up is open over the viewer: the stage stops taking touches. */
  paused?: boolean;
  /** The stage's snapshot door for Mark up, handed up once the model is drawn
   * and `null` when the stage goes (`MarkupView`'s `model`). */
  onShooter?: (shoot: ModelShooter | null) => void;
};

/** What stands in for the viewer when its chunk did not arrive (offline, a
 * build that moved on): the card says so, with Save. */
function ModelUnavailable({ onFailed }: ModelViewerProps) {
  const report = useRef(onFailed);
  report.current = onFailed;
  useEffect(() => { report.current({ code: "chunk_failed" }); }, []);
  return null;
}

let loadedModelViewer: ComponentType<ModelViewerProps> | null = null;
/** The 3D viewer and three: its own chunk, fetched once a model is opened, so
 * the phone's entry bundle carries none of it. A chunk that did not arrive is
 * forgotten, so the next model asks for it again. */
function modelViewer(): ComponentType<ModelViewerProps> {
  loadedModelViewer ??= lazy<ComponentType<ModelViewerProps>>(() => import("./ModelViewer").catch(() => {
    loadedModelViewer = null;
    return { default: ModelUnavailable };
  }));
  return loadedModelViewer;
}

/** What stands in for the deck editor when its chunk did not arrive: the file
 * is shown as the text it is. */
function DeckUnavailable({ onFallback }: { onFallback: () => void }) {
  const report = useRef(onFallback);
  report.current = onFallback;
  useEffect(() => { report.current(); }, []);
  return null;
}

/** The deck editor (`deck/DeckPhoneView`) and the desktop's deck renderer it
 * draws with: its own chunk, fetched when a deck is opened. */
import { DeckClickerEntry } from "./deck/PresentingCard";
const DeckPhoneView = lazy(() => import("./deck/DeckPhoneView").catch(() => ({ default: DeckUnavailable as unknown as typeof import("./deck/DeckPhoneView").default })));

/** A deck the touch editor opens (`deck/DeckPhoneView`): offered by a host that
 * knows the folder lists decks (`listing.decks`); `editable` is the folder's
 * `listing.uploads`, so without it the deck opens read-only. */
export type DeckTarget = { editable: boolean };

/** How a markup prompt left: into the agent's queue (it was working), typed
 * straight in, or not at all. */
export type MarkupSend = "queued" | "sent" | false;

/** What the viewer needs to offer **Mark up** (an agent tab's chat): the tab
 * the prompt goes to, the project the phone-side layer is kept under, a
 * project file's folder trail, the send into the chat, what the agent is
 * doing now (the round's pill), and how to find the file's newest version
 * for **Reload** (`docs/done/pdf_markup_rounds_plan.md` §2.2–2.3). */
export type MarkupTarget = {
  tabId: string;
  projectId: string;
  place?: string;
  /** That file's folder token (none at the root), for its card. */
  folder?: string;
  onSend: (text: string) => MarkupSend;
  agent?: AgentSignal;
  /** The model the tab's session runs, by its first word (`Opus`), for the
   * pill's "Opus is working…"; absent while unknown. */
  model?: string;
  /** The file as it is now — a fresh listing row, or a newer copy — or
   * `null` when it is gone. */
  refresh?: (file: OutboxFile) => Promise<OutboxFile | null>;
  /** Tucks the markup view away behind the chat, kept mounted; the chat's
   * bar brings it back (`MarkupView` `toChat`). */
  toChat?: (back: MarkupBack) => void;
  /** The question line of a dialog the tab's CLI waits on (a permission
   * prompt, its own question picker), for the pill — shown, answered in the
   * chat (`dialogLine`). */
  dialog?: string;
  /** Opens the tab's model sheet over the view (`MarkupView`'s model chip);
   * absent where the model cannot be picked. */
  pickModel?: () => void;
};

/** **Mark up** where no agent tab is open to send to (the project screen, a
 * shell tab): Submit opens a new tab of the desktop's default agent in
 * `projectId` and hands it the prompt; the view stays open, and its Open tab
 * button `show`s that tab (`markup/newTab.ts`).
 * `place`, `folder` and `refresh` are a project file's, as in `MarkupTarget`. */
/** The file a markup view was on when its Open tab showed the tab its Submit
 * went to: the tab's chat opens with that view tucked away under its bar,
 * so the way back to the marks is there (`Terminal`'s `markupBack`). */
export type MarkupBack = { scope: ViewerScope; file: OutboxFile; place?: string; folder?: string };

/** A kept offline file's bytes and where its marks are kept (`OfflineMeta`). */
export type OfflineSource = { bytes: ArrayBuffer; layerProject?: string; place?: string; folder?: string };

export type MarkupNewTab = {
  projectId: string;
  place?: string;
  folder?: string;
  show: (tab: TabRow, back?: MarkupBack) => void;
  refresh?: (file: OutboxFile) => Promise<OutboxFile | null>;
  /** The open agent tab of this public id — the tab the markup's newest
   * round went to (`MarkupView`): Submit sends there rather than opening
   * another. Undefined for a tab that is gone or cannot take marks. */
  linked?: (tabId: string) => TabRow | undefined;
};

const INLINE_LIMIT = 1024 * 1024;
/** How much of a text **Open the whole file** reads into the app itself. */
const WHOLE_LIMIT = 8 * 1024 * 1024;

/** Read only the preview bytes; cancel the stream once the inline cap is met. */
export async function readTextPreview(response: Response, limit = INLINE_LIMIT): Promise<string> {
  if (!response.ok || !response.body) throw new Error("read_failed");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let remaining = limit;
  let text = "";
  try {
    while (remaining > 0) {
      const { value, done } = await reader.read();
      if (done) break;
      const part = value.subarray(0, remaining);
      text += decoder.decode(part, { stream: true });
      remaining -= part.length;
    }
    return text + decoder.decode();
  } finally { await reader.cancel(); }
}

/** How far a finger has to travel sideways, in CSS pixels, before a swipe on
 * the picture steps to the next one rather than reading as a wobbly tap. */
const SWIPE = 48;
/** How far in a pinch may go, and where a double tap lands. */
const MAX_SCALE = 8;
const TAP_SCALE = 2.5;
/** Two taps this close in time and place are one double tap. */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_PX = 30;

/** The picture's zoom and pan: `scale` about the stage's centre, then shifted
 * by `x`, `y` CSS pixels. `scale` 1 is the whole picture letterboxed. */
export type PictureView = { scale: number; x: number; y: number };
export const FIT: PictureView = { scale: 1, x: 0, y: 0 };
type Size = { width: number; height: number };

/** Keeps the zoom in range and the picture over the stage: a picture smaller
 * than the stage on an axis stays centred on it, a larger one can be dragged
 * until its edge meets the stage's, never past. `shown` is the picture's
 * letterboxed size at scale 1. */
export function clampView(view: PictureView, stage: Size, shown: Size): PictureView {
  const scale = Math.min(MAX_SCALE, Math.max(1, view.scale));
  const spanX = Math.max(0, (shown.width * scale - stage.width) / 2);
  const spanY = Math.max(0, (shown.height * scale - stage.height) / 2);
  return {
    scale,
    x: Math.min(spanX, Math.max(-spanX, view.x)),
    y: Math.min(spanY, Math.max(-spanY, view.y)),
  };
}

/** Zooms `from` to `scale` about `point` (stage coordinates, origin at the
 * stage's centre), so what was under `point` stays under it — and, for a
 * pinch whose fingers moved, under `to`. */
export function zoomAbout(from: PictureView, scale: number, point: { x: number; y: number }, to = point): PictureView {
  const ratio = scale / from.scale;
  return { scale, x: to.x - ratio * (point.x - from.x), y: to.y - ratio * (point.y - from.y) };
}

/** The picture's size letterboxed into the stage (`object-fit: contain`). */
function shownSize(img: HTMLImageElement | null, stage: Size): Size {
  if (!img || !img.naturalWidth || !img.naturalHeight) return stage;
  const fit = Math.min(stage.width / img.naturalWidth, stage.height / img.naturalHeight);
  return { width: img.naturalWidth * fit, height: img.naturalHeight * fit };
}

/** Picture kinds some phones cannot decode (HEIC on Android, AVIF on an
 * older iPhone): one that fails is named with Save, not offered a Retry. */
const UNSURE_PICTURES = new Set(["image/heic", "image/heif", "image/avif"]);

/**
 * One file the desktop sent, full screen. A picture opened from the gallery
 * steps through the gallery's other pictures in place — ‹ ›, a sideways swipe,
 * or the arrow keys — rather than making the reader close it, find the next
 * tile and open that: a run of plots is looked at one after another. Only the
 * pictures are stepped through; a text or a PDF is a different kind of look.
 *
 * The picture itself zooms and pans in the stage — a pinch, a double tap, a
 * drag once zoomed — rather than leaving the pinch to the browser, which
 * zooms the whole page and then cannot pan it. A swipe steps only while the
 * picture is at its fitted size; zoomed in, a drag moves the picture.
 */
export function OutboxViewer({ scope, file, pictures, onStep, onClose, markup, newTab, startMarking = false, paned = false, paneable = false, offline, onSwitch, deck }: {
  /** Where the bytes come from: the outbox, or the project's own tree (the
   * read-only file browser, `ProjectFiles`) — the same viewer for both. */
  scope: ViewerScope;
  file: OutboxFile;
  /** The pictures to step through, in the gallery's order (newest first).
   * Left out, or when `file` is not among them, the viewer shows one file. */
  pictures?: readonly OutboxFile[];
  /** Shows another of `pictures` in place of this one. */
  onStep?: (file: OutboxFile) => void;
  onClose: () => void;
  /** Given, a PDF or a picture carries **Mark up** (`MarkupView`). */
  markup?: MarkupTarget;
  /** With no `markup`: Mark up still shows, and Submit opens a new agent tab. */
  newTab?: MarkupNewTab;
  /** A picture opens in Mark up — its card among the project's tabs is a
   * markup under way. A PDF's reader opens marking too (the files library's
   * **Mark up**); without it the reader opens as the phone's "PDFs open in"
   * says. */
  startMarking?: boolean;
  /** Shown beside the files library's folder on a wide screen (`files-split`),
   * or in the pane beside a landscape iPad's chat (`Terminal`), rather than
   * over it: not modal, and drawn in the pane's part of the screen. Marking
   * up still takes the whole screen. */
  /** Another markup of the project in place of this file (`MarkupView`'s
   * `onSwitch`): the host remounts the viewer on it. */
  onSwitch?: (open: MarkupOpen) => void;
  paned?: boolean;
  /** It could stand there (or does): the head carries the full-screen button. */
  paneable?: boolean;
  /** A kept offline file (`offline/store.ts`): shown from its bytes, with
   * nothing asked of the host. Its marks are kept under the project and
   * folder the online view keys them by, and sent from there. */
  offline?: OfflineSource;
  /** Given, a deck sidecar of the project (`*.tabdeck.json`) opens as the
   * touch editor instead of its JSON text. */
  deck?: DeckTarget;
}) {
  const t = useT();
  // A text document is marked on the desktop only: its markup opens the file.
  const [marking, setMarking] = useState(startMarking && !file.kind.startsWith("text/"));
  /** A deck the editor handed back: it could not be shown as one, so it is the text. */
  const [deckFallback, setDeckFallback] = useState(false);
  const showText = useCallback(() => setDeckFallback(true), []);
  const deckView = !!deck && !deckFallback && !offline && "files" in scope && scope.on !== "host" && isDeckFile(file.name);
  /** The offline bytes as a `blob:` URL, for a picture, Save and the reader. */
  const offlineUrl = useMemo(() => offline ? URL.createObjectURL(new Blob([offline.bytes], { type: file.kind })) : null, [offline, file.kind]);
  useEffect(() => () => { if (offlineUrl) URL.revokeObjectURL(offlineUrl); }, [offlineUrl]);
  const url = offlineUrl ?? viewerFileUrl(scope, file);
  /** Save's link: the host's download, or the offline bytes. */
  const saveUrl = offlineUrl ?? viewerFileUrl(scope, file, true);
  const isImage = file.kind.startsWith("image/");
  const steps = isImage && onStep ? pictures ?? [] : [];
  const index = steps.findIndex((picture) => (picture.ref ?? picture.name) === (file.ref ?? file.name));
  // Newest first, so "next" is the older picture — the way the grid reads.
  const previous = index > 0 ? steps[index - 1] : null;
  const next = index >= 0 && index < steps.length - 1 ? steps[index + 1] : null;
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [view, setView] = useState<PictureView>(FIT);
  // Pointer events can outrun a render; the handlers read the view from here.
  const live = useRef<PictureView>(FIT);
  const show = (next: PictureView) => { live.current = next; setView(next); };
  const gesture = useRef<{
    pointers: Map<number, { x: number; y: number }>;
    /** The view and finger(s) when the current gesture last changed shape. */
    startView: PictureView;
    start: { x: number; y: number };
    distance: number;
    /** Whether this gesture ever had two fingers — a pinch is never a swipe. */
    pinched: boolean;
    lastTap: { at: number; x: number; y: number } | null;
  }>({ pointers: new Map(), startView: FIT, start: { x: 0, y: 0 }, distance: 0, pinched: false, lastTap: null });
  const [text, setText] = useState<string | null>(null);
  const [failure, setFailure] = useState("");
  /** A 3D model, picked by its name: the host's MIME guesses for these are
   * inconsistent, and an `.obj` may even come as `text/*`. */
  const modelFormat = modelFormatOf(file.name);
  const isText = !deckView && file.kind.startsWith("text/") && !modelFormat;
  /** An HTML file: drawn in the viewer with its scripts off (Source shows
   * its text), and opened in the browser's tab as a sandboxed page. */
  const html = isText && isHtmlPage(file);
  const [htmlSource, setHtmlSource] = useState(false);
  /** The outside hosts the page loads from, while the reader is asked to
   * approve them (`HtmlOpenSheet`). */
  const [askHosts, setAskHosts] = useState<string[] | null>(null);
  const asking = useRef(false);
  /** Past what the side hands over whole the file is only named — never
   * fetched, saved or shared as a refusal's JSON (`viewLimits`); a picture
   * or PDF too big to draw here can still be saved from this computer. */
  const limits = viewLimits(scope, file.kind, file.size);
  const tooLarge = !limits.save;
  // A film, a sound, or a HEIC on a phone that cannot decode it: one that
  // failed to load is named, with Save, rather than a broken player.
  const [broken, setBroken] = useState<string | null>(null);
  const undecoded = broken === url;
  const showsImage = isImage && limits.show && !undecoded;
  const showsMedia = isMedia(file.kind) && limits.show && !undecoded;
  // A picture's own state, by the URL it is for: the bytes for Share and the
  // neighbours wait until it is in, so the picture on screen has the radio
  // to itself; while it is not, the stage says so rather than staying blank.
  const [picture, setPicture] = useState<{ url: string; state: "loaded" | "failed" } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const pictureState = picture?.url === url ? picture.state : "loading";
  // A model's own state, by its URL: ready once drawn, or why it was not.
  const [model, setModel] = useState<{ url: string; failure?: ModelFailure } | null>(null);
  const modelFailure = model?.url === url ? model.failure : undefined;
  /** Past the phone's byte cap for its format (tighter than `viewLimits`),
   * a model is never fetched: it is named, with Save. */
  const modelTooBig = !!modelFormat && file.size > modelByteCap(modelFormat, "phone");
  const drawsModel = !!modelFormat && limits.show && !modelTooBig;
  const showsModel = drawsModel && !modelFailure;
  const modelState = model?.url === url ? (model.failure ? "failed" : "ready") : "loading";
  /** The drawn model's snapshot door, for Mark up (`ModelViewer`'s `onShooter`). */
  const [shooter, setShooter] = useState<{ shoot: ModelShooter } | null>(null);
  const settled = (!showsImage || pictureState !== "loading") && (!showsModel || modelState !== "loading");
  // The whole of a long text is read in here, not handed to the browser's
  // own tab: on an iPhone or iPad the installed app could not be got back to
  // from there. Only a text too big for that still goes out — where it can.
  const [wholeOf, setWholeOf] = useState<string | null>(null);
  const whole = wholeOf === url;
  const strands = openingOutsideStrands();
  const sharing = useOutboxShare(scope, offline?.bytes);
  const { prepare } = sharing;
  // Sharing hands the phone's share sheet the whole file in memory: past
  // `MAX_VIEW_FILE` the tap asks first (`ShareSizeSheet`), never zips.
  const shareable = shareAs(file) !== null && shareSize(scope, file.size) !== null;
  const sizeAsk = <ShareSizeSheet files={sharing.asking} onShare={sharing.confirm} onClose={sharing.cancel} />;
  useEffect(() => {
    const controller = new AbortController();
    setText(null);
    setFailure("");
    if (isText && offline) {
      // `connect-src` has no `blob:`: the kept bytes are read as they are.
      setText(new TextDecoder().decode(offline.bytes.slice(0, whole ? WHOLE_LIMIT : INLINE_LIMIT)));
      return;
    }
    // `no-store`: the text is not left in the browser's HTTP cache (gap 70).
    if (isText) void fetch(url, { signal: controller.signal, cache: "no-store" }).then((response) => readTextPreview(response, whole ? WHOLE_LIMIT : INLINE_LIMIT)).then(
      (body) => { if (!controller.signal.aborted) setText(body); },
      () => { if (!controller.signal.aborted) setFailure(t("mobile.outbox.error")); },
    );
    return () => controller.abort();
  }, [url, isText, whole, t, offline]);
  // A print still up when the viewer goes is taken down with it.
  useEffect(() => clearPrint, []);
  // Fetch the bytes on opening, so a tap on Share shares at once rather than
  // after the radio — the button itself does not wait for them.
  useEffect(() => { if (settled && shareable && !deckView) prepare(file); }, [prepare, file, settled, shareable, deckView]);
  useEffect(() => {
    // Marking up, the arrow keys belong to the note being typed.
    if (!onStep || marking || (!previous && !next)) return;
    const onKey = (event: KeyboardEvent) => {
      // Beside the files library, arrows walking its list are the list's.
      if (event.defaultPrevented) return;
      // Beside a field (the chat's composer, the library's search), its caret's.
      if (paned && event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
      const target = event.key === "ArrowLeft" ? previous : event.key === "ArrowRight" ? next : null;
      if (!target) return;
      event.preventDefault();
      onStep(target);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onStep, marking, previous, next, paned]);
  useEffect(() => {
    // Warm the neighbours once this picture is in, so a step lands on a
    // picture rather than a blank while it loads over the phone's radio.
    if (!settled) return;
    for (const neighbour of [previous, next]) {
      if (neighbour) new Image().src = viewerFileUrl(scope, neighbour);
    }
  }, [scope, previous, next, settled]);

  useEffect(() => {
    // A turned phone reshapes the stage; start the picture over, fitted.
    const onResize = () => { live.current = FIT; setView(FIT); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  /** The stage's size, and a pointer's position relative to its centre. */
  const measure = () => {
    const rect = stage.current?.getBoundingClientRect();
    const size = { width: rect?.width ?? 0, height: rect?.height ?? 0 };
    const at = (pointer: { x: number; y: number }) => ({
      x: pointer.x - (rect?.left ?? 0) - size.width / 2,
      y: pointer.y - (rect?.top ?? 0) - size.height / 2,
    });
    return { size, at, clamp: (next: PictureView) => clampView(next, size, shownSize(image.current, size)) };
  };
  /** Restarts the gesture from the fingers now down, so adding or lifting a
   * finger mid-gesture carries on from where the picture is. */
  const rebase = (current: PictureView) => {
    const g = gesture.current;
    const points = [...g.pointers.values()];
    g.startView = current;
    g.start = points.length === 2
      ? { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 }
      : points[0] ?? { x: 0, y: 0 };
    g.distance = points.length === 2 ? Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) : 0;
  };
  const onPointerDown = (event: PointerEvent) => {
    // ‹ › are buttons on the stage; their taps are theirs.
    if ((event.target as Element).closest("button")) return;
    const g = gesture.current;
    if (g.pointers.size >= 2) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (g.pointers.size === 0) g.pinched = false;
    g.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (g.pointers.size === 2) g.pinched = true;
    rebase(live.current);
  };
  const onPointerMove = (event: PointerEvent) => {
    const g = gesture.current;
    if (!g.pointers.has(event.pointerId)) return;
    g.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const { at, clamp } = measure();
    const points = [...g.pointers.values()];
    if (points.length === 2) {
      const middle = { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
      const distance = Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      const scale = Math.min(MAX_SCALE, Math.max(1, g.startView.scale * (g.distance ? distance / g.distance : 1)));
      show(clamp(zoomAbout(g.startView, scale, at(g.start), at(middle))));
    } else if (g.startView.scale > 1) {
      show(clamp({ ...g.startView, x: g.startView.x + event.clientX - g.start.x, y: g.startView.y + event.clientY - g.start.y }));
    }
  };
  const onPointerUp = (event: PointerEvent) => {
    const g = gesture.current;
    if (!g.pointers.has(event.pointerId)) return;
    g.pointers.delete(event.pointerId);
    if (g.pointers.size > 0) { rebase(live.current); return; }
    if (g.pinched || event.type === "pointercancel") return;
    const dx = event.clientX - g.start.x;
    const dy = event.clientY - g.start.y;
    if (Math.abs(dx) < DOUBLE_TAP_PX && Math.abs(dy) < DOUBLE_TAP_PX) {
      // A double tap zooms in on where it landed, or back out to the fit.
      const last = g.lastTap;
      if (last && event.timeStamp - last.at < DOUBLE_TAP_MS
        && Math.abs(event.clientX - last.x) < DOUBLE_TAP_PX && Math.abs(event.clientY - last.y) < DOUBLE_TAP_PX) {
        g.lastTap = null;
        const { at, clamp } = measure();
        const current = live.current;
        show(current.scale > 1 ? FIT : clamp(zoomAbout(current, TAP_SCALE, at({ x: event.clientX, y: event.clientY }))));
      } else {
        g.lastTap = { at: event.timeStamp, x: event.clientX, y: event.clientY };
      }
      return;
    }
    // A sideways swipe steps; one mostly up or down is left alone, and a
    // zoomed picture's drag was a pan.
    if (live.current.scale > 1 || !onStep) return;
    if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const target = dx < 0 ? next : previous;
    if (target) onStep(target);
  };
  const zoomed = view.scale > 1;
  const stepping = index >= 0 && steps.length > 1;
  /** A PDF the pdf.js frame can be handed; one past the cap is named only. */
  const isPdf = file.kind === "application/pdf" && limits.show;
  /** Without an agent tab, the new-tab Submit (`newTab`). */
  const fresh = markup || offline ? undefined : newTab;
  /** The project the marks are kept under — a real one, not the `tab:<id>`
   * stand-in a tab without a project gets. */
  const target = markup?.projectId ?? fresh?.projectId ?? offline?.layerProject;
  /** Offline, marks are made and kept where the online view finds them;
   * Submit waits for the host (`MarkupView` `offline`). */
  const offlineMarks = !!offline && !!target && !target.startsWith("tab:");
  const canMarkHere = !!(markup || fresh || offlineMarks);
  const markable = canMarkHere && showsImage && markablePicture(file.kind);
  /** A drawn 3D model: Mark up freezes its view as a picture (`MarkupView`'s
   * `model`); the viewer stays mounted beneath, for the stage. */
  const markableModel = canMarkHere && showsModel && !!modelFormat;
  const modelMarking = marking && markableModel;
  const row = file.file_row;
  /** An outbox copy of a project file the drawer would list (`file_row`):
   * the PDF reader and Mark up open that file itself, through the drawer's
   * door, so one project file has one layer wherever it is opened from — the
   * drawer, the chat, the gallery, the Focus banner — and Submit's SyncTeX
   * lines and Reload see the file, not a copy of it. A layer an older build
   * kept under the copy's name is adopted into the file's markup object
   * (`legacyCopy`). Plain viewing — a picture, its stepping,
   * Save and Share — stays on the copy. */
  const inFiles = "files" in scope;
  const shared = useMemo(() => {
    if (!row || inFiles || !target || target.startsWith("tab:")) return null;
    const projectFile: OutboxFile = { name: row.name, kind: row.kind, size: row.size, modified: row.modified, ref: row.token };
    return {
      scope: { files: target } as ViewerScope,
      file: projectFile,
      place: row.place,
      folder: row.folder,
      refresh: refreshProjectFile(target, row.folder),
      legacyCopy: file.name as string | undefined,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the row's fields, not its object: a listing poll hands a new one
  }, [row?.token, row?.name, row?.kind, row?.size, row?.modified, row?.place, row?.folder, inFiles, target, file.name]);
  /** What Mark up (and a PDF's reader) shows: the project file, or the file. */
  const marked = shared ?? { scope, file, place: markup?.place ?? fresh?.place ?? offline?.place, folder: markup?.folder ?? fresh?.folder ?? offline?.folder, refresh: markup?.refresh ?? fresh?.refresh, legacyCopy: undefined };
  // Mark up and a PDF's reader are a `MarkupView`, which takes Back itself.
  useBackLayer(onClose, !(marking && canMarkHere) && !isPdf && !deckView);
  // Everything opened is kept for offline (`offline/keep.ts`): a picture or
  // text once on screen; a PDF from its reader's own fetch.
  const keepContext = { layerProject: target, place: marked.place, folder: marked.folder };
  // A model drawn here hands its own bytes over (`onBytes`): not read twice.
  useKeepOpened(scope, file, !offline && !isPdf && !drawsModel && !deckView && settled && limits.save, keepContext);
  const keepPdf = offline ? undefined : (bytes: ArrayBuffer) => keepOpened(marked.scope, marked.file, bytes, keepContext);
  const keepModel = offline ? undefined : (bytes: ArrayBuffer) => keepOpened(scope, file, bytes, keepContext);
  const offlineSource = offline && offlineUrl ? { bytes: offline.bytes, url: offlineUrl } : undefined;
  const offlineSend = offlineMarks ? () => false as const : undefined;
  /** Share… inside marking, where the head's actions are not shown. */
  const shareWhileMarking = shareable ? {
    run: () => void sharing.share(file),
    busy: sharing.busy === file.name,
    ready: sharing.ready === file.name,
    failed: sharing.failed === file.name,
  } : undefined;
  // A deck is edited by the touch editor, which takes Back itself.
  if (deckView && deck && "files" in scope) {
    return <Suspense fallback={<div className="outbox-viewer" role="dialog" aria-modal="true" aria-label={file.name}><p className="outbox-viewer-status" role="status">{t("mobile.outbox.loading")}</p></div>}>
      <DeckPhoneView projectId={scope.files} file={file} editable={deck.editable} onClose={onClose} onFallback={showText} headExtra={<DeckClickerEntry projectId={scope.files} deckName={file.name} deckToken={file.ref} />} />
    </Suspense>;
  }
  // A model's Mark up is drawn over the viewer (below), not in place of it.
  if (marking && canMarkHere && !modelFormat) {
    return <><MarkupView tabId={markup?.tabId} projectId={target} scope={marked.scope} file={marked.file} place={marked.place} folder={marked.folder}
      offline={offlineSource} onSend={markup?.onSend ?? offlineSend} newTab={fresh} agent={markup?.agent} model={markup?.model} pickModel={markup?.pickModel} dialog={markup?.dialog} refresh={marked.refresh} legacyCopy={marked.legacyCopy} toChat={markup?.toChat} onClose={() => setMarking(false)} share={shareWhileMarking} onSwitch={onSwitch} />{sizeAsk}</>;
  }
  /** Print: a picture, or a text once the whole of it is read in; a PDF's
   * pages are the reader's to print (`MarkupView`). */
  const printable = canPrint() && !isPdf && (showsImage || (isText && text !== null && (file.size <= INLINE_LIMIT || whole)));
  const print = () => void printContent(isText ? { text: text ?? "" } : { pictures: [url] }, sentName(file));
  /** Open in browser: not from a kept offline copy (no host to ask), nor in
   * the iPhone/iPad Home Screen app, which could not be got back to. */
  const canOpenPage = html && !offline && !strands && !tooLarge;
  const openPage = (mode: PageMode) => {
    void openOutside(pageUrl(url, mode)).then((opened) => { if (opened === "host_outdated") setFailure(t("mobile.open.hostOutdated")); });
  };
  /** A page that loads from outside asks first; one that names nothing
   * outside opens at once, self-contained. */
  const openInBrowser = () => {
    const hosts = outsideHosts(text ?? "");
    if (hosts.length === 0) { openPage("offline"); return; }
    asking.current = true;
    setAskHosts(hosts);
  };
  const answerAsk = (mode: PageMode) => {
    // The sheet's pick unmounts it, and its Back layer may report a close
    // after: one answer opens one tab.
    if (!asking.current) return;
    asking.current = false;
    setAskHosts(null);
    openPage(mode);
  };
  const pageAsk = askHosts && <HtmlOpenSheet name={sentName(file)} hosts={askHosts} onOpen={answerAsk} />;
  // Save is a download, and in the installed app on an iPhone or iPad a
  // download covers the app with the file and no way back (a PDF most of
  // all). There Share's sheet is the one door, named Save or share…: its
  // Save to Files keeps the file, and the reader stays where it was.
  const shareButton = <button className="outbox-action" disabled={sharing.busy === file.name} onClick={() => void sharing.share(file)}>
    {t(sharing.ready === file.name ? "mobile.outbox.shareReady" : strands ? "mobile.outbox.saveOrShare" : "mobile.outbox.share")}
  </button>;
  const actions = <>
    {paneable && <FilesFullButton className="outbox-action" />}
    {markableModel && <button className="outbox-action" disabled={modelState !== "ready"} onClick={() => setMarking(true)} aria-label={t("mobile.markup.openFile", { name: sentName(file) })}>{t("mobile.markup.open")}</button>}
    {html && <button className="outbox-action" aria-pressed={htmlSource} onClick={() => setHtmlSource((source) => !source)}>{t(htmlSource ? "mobile.outbox.html.preview" : "mobile.outbox.html.source")}</button>}
    {canOpenPage && <button className="outbox-action" disabled={text === null && !failure} onClick={openInBrowser} aria-label={t("mobile.outbox.html.openFile", { name: sentName(file) })}>{t("mobile.outbox.html.open")}</button>}
    {markable && <button className="outbox-action" onClick={() => setMarking(true)} aria-label={t("mobile.markup.openFile", { name: sentName(file) })}>{t("mobile.markup.open")}</button>}
    {!tooLarge && !strands && <a className="outbox-action" href={saveUrl} download={sentName(file)}>{t("mobile.outbox.save")}</a>}
    {shareable && shareButton}
    {shareable && isUntested("mobile.outbox.share") && <span className="untested">{t("mobile.outbox.untested")}</span>}
    {printable && <button className="outbox-action" onClick={print} aria-label={t("mobile.outbox.printFile", { name: sentName(file) })}>{t("mobile.outbox.print")}</button>}
    {printable && isUntested("mobile.outbox.print") && <span className="untested">{t("mobile.outbox.untested")}</span>}
  </>;
  // A PDF's pages are drawn here, by the sealed pdf.js frame, and Mark up
  // switches on in that same view.
  if (isPdf) {
    return <><MarkupView tabId={markup?.tabId} projectId={target} place={marked.place} folder={marked.folder} onSend={markup?.onSend ?? offlineSend}
      offline={offlineSource} onBytes={keepPdf}
      newTab={fresh} agent={markup?.agent} model={markup?.model} pickModel={markup?.pickModel} dialog={markup?.dialog} toChat={markup?.toChat} refresh={marked.refresh} scope={marked.scope} file={marked.file} legacyCopy={marked.legacyCopy} onClose={onClose}
      startMarking={startMarking} paned={paned} reader={{ actions, alert: sharing.failed === file.name ? t("mobile.outbox.shareError") : undefined }} share={shareWhileMarking} onSwitch={onSwitch} />{sizeAsk}</>;
  }
  return <><div className={`outbox-viewer${isText ? " outbox-text-sheet" : ""}${paned ? " paned" : ""}${modelMarking ? " outbox-viewer-behind" : ""}`} role="dialog" aria-modal={!paned} aria-label={sentName(file)} aria-hidden={modelMarking || undefined}>
    <div className="outbox-viewer-head">
      <button className="sheet-close" onClick={onClose} aria-label={t("mobile.outbox.close")}><CloseIcon size="1em" /></button>
      <div className="outbox-viewer-title">
        <h2>{sentName(file)}</h2>
        <small>
          {stepping && `${t("mobile.outbox.position", { index: index + 1, count: steps.length })} · `}{formatBytes(file.size)}
          {((stepping && isUntested("mobile.outbox.step")) || (isImage && isUntested("mobile.outbox.zoom"))
            || (isText && file.size > INLINE_LIMIT && isUntested("mobile.outbox.wholeText"))
            || (!isText && !showsImage && !showsMedia && !showsModel && isUntested("mobile.outbox.noPreview"))
            || (showsMedia && isUntested("mobile.outbox.media"))
            || (showsModel && isUntested("mobile.outbox.model"))
            || (markableModel && isUntested("mobile.markup.model3d"))
            || (html && isUntested("mobile.outbox.html")))
            && <span className="untested">{t("mobile.outbox.untested")}</span>}
        </small>
      </div>
      {actions}
    </div>
    {(failure || sharing.failed === file.name) && <p role="alert">{failure || t("mobile.outbox.shareError")}</p>}
    {html && !htmlSource && text !== null ? <div className="outbox-html-body">
      {/* sandbox="" is load-bearing: no script of the file runs here, and its
          own policy (`buildPreviewDoc`) loads nothing from outside. */}
      <iframe sandbox="" srcDoc={buildPreviewDoc("html", text)} title={t("mobile.outbox.html.previewOf", { name: sentName(file) })} />
      {file.size > INLINE_LIMIT && !whole && file.size <= WHOLE_LIMIT && <button className="outbox-open" onClick={() => setWholeOf(url)}>{t("mobile.outbox.whole")}</button>}
    </div> : isText ? <div className="outbox-text-body">
      <pre>{text ?? (failure ? "" : t("mobile.outbox.loading"))}</pre>
      {file.size > INLINE_LIMIT && !whole && (file.size <= WHOLE_LIMIT || !strands) && <button className="outbox-open"
        onClick={() => { if (offline || file.size <= WHOLE_LIMIT) setWholeOf(url); else void openOutside(url).then((opened) => { if (opened === "host_outdated") setFailure(t("mobile.open.hostOutdated")); }); }}>{t("mobile.outbox.whole")}</button>}
    </div> : showsImage ? <div ref={stage} className={`outbox-viewer-stage${zoomed ? " zoomed" : ""}`}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <img key={attempt} ref={image} src={url} alt={sentName(file)} draggable={false}
        onLoad={() => setPicture({ url, state: "loaded" })}
        onError={() => { if (UNSURE_PICTURES.has(file.kind)) setBroken(url); else setPicture({ url, state: "failed" }); }}
        style={zoomed ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` } : undefined} />
      {pictureState === "loading" && <p className="outbox-viewer-status" role="status">{t("mobile.outbox.loading")}</p>}
      {pictureState === "failed" && <p className="outbox-viewer-status" role="alert">
        {t("mobile.outbox.error")}
        <button className="outbox-action" onClick={() => { setPicture(null); setAttempt((n) => n + 1); }}>{t("mobile.app.retry")}</button>
      </p>}
      {previous && <button className="outbox-step outbox-step-previous" onClick={() => onStep?.(previous)} aria-label={t("mobile.outbox.previous")}><span aria-hidden="true">‹</span></button>}
      {next && <button className="outbox-step outbox-step-next" onClick={() => onStep?.(next)} aria-label={t("mobile.outbox.next")}><span aria-hidden="true">›</span></button>}
    </div> : showsMedia ? <div className="outbox-viewer-stage outbox-media">
      {/* The phone's own player: it asks the desktop for ranges, so a long
          film starts at once and seeks without downloading the whole. */}
      {file.kind.startsWith("video/")
        ? <video src={url} controls playsInline preload="metadata" aria-label={sentName(file)} onError={() => setBroken(url)} />
        : <audio src={url} controls preload="metadata" aria-label={sentName(file)} onError={() => setBroken(url)} />}
    </div> : showsModel && modelFormat ? <Suspense fallback={<div className="outbox-viewer-stage"><p className="outbox-viewer-status" role="status">{t("mobile.outbox.loading")}</p></div>}>
      {(() => {
        const ModelViewer = modelViewer();
        return <ModelViewer key={attempt} url={url} format={modelFormat} bytes={offline?.bytes} onBytes={keepModel}
          onReady={() => setModel({ url })} onFailed={(failure) => setModel({ url, failure })}
          paused={modelMarking} onShooter={(shoot) => setShooter(shoot ? { shoot } : null)} />;
      })()}
    </Suspense> : <div className="outbox-no-preview">
      {/* A kind the phone cannot draw (an office file, an archive, a film it
          cannot play), or one too large to be handed over: named, with Save
          where it can. */}
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5" /></svg>
      <strong>{sentName(file)}</strong>
      <small>{formatBytes(file.size)}</small>
      <p>{tooLarge ? t("mobile.outbox.tooLarge")
        : modelFormat && (modelFailure || modelTooBig) ? modelReason(t, modelFailure ?? { code: "too_large", bytes: file.size, byteLimit: modelByteCap(modelFormat, "phone") })
        : (isImage || file.kind === "application/pdf") && !limits.show ? t("mobile.outbox.tooLargeToShow")
        : t("mobile.outbox.noPreview")}</p>
      {/* The core's own words (a loader's message), as plain text only. */}
      {modelFailure && modelDetail(modelFailure) && <small>{modelDetail(modelFailure)}</small>}
      {(modelFailure?.code === "fetch_failed" || modelFailure?.code === "chunk_failed") && <button className="outbox-action"
        onClick={() => { setModel(null); setAttempt((n) => n + 1); }}>{t("mobile.app.retry")}</button>}
      {!tooLarge && (strands ? shareable && shareButton
        : <a className="outbox-action" href={saveUrl} download={sentName(file)}>{t("mobile.outbox.save")}</a>)}
    </div>}
    {sizeAsk}
    {pageAsk}
  </div>
  {modelMarking && <MarkupView tabId={markup?.tabId} projectId={target} scope={marked.scope} file={marked.file} place={marked.place} folder={marked.folder}
    offline={offlineSource} onSend={markup?.onSend ?? offlineSend} newTab={fresh} agent={markup?.agent} model={markup?.model} pickModel={markup?.pickModel} dialog={markup?.dialog} refresh={marked.refresh} legacyCopy={marked.legacyCopy} toChat={markup?.toChat}
    onClose={() => setMarking(false)} share={shareWhileMarking} onSwitch={onSwitch} modelMarkup={{ shoot: shooter?.shoot ?? null }} />}</>;
}
