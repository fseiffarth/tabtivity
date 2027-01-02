/**
 * **Mark up** on an HTML file's rendered page (`SheetMarkup` is the host's
 * UI): the page shown in a frame whose layout can be read, and measured into
 * sheets.
 *
 * The frame is `sandbox="allow-same-origin"` with no script allowed, over a
 * stripped copy of the file behind the preview's own policy: why that is safe
 * is in `lib/viewers/markedHtml.ts`. It exists only while marking; the normal
 * preview stays `sandbox=""`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { usePaneVisible } from "../../../lib/files/fileAccess";
import { useT } from "../../../lib/i18n";
import { buildMarkedDoc, MARKED_SANDBOX } from "../../../lib/viewers/markedHtml";
import { UntestedTag } from "../../common/UntestedTag";
import { MAX_SHEETS, measureSheets } from "../pdf/measureSheets";
import { SHEET_HEIGHT, SHEET_WIDTH, type MarkupSheets } from "../pdf/markupSheets";
import { SheetMarkup, SheetMarkupToggle, useSheetMarkup } from "../pdf/SheetMarkup";

/** A page that does not fit in `SHEET_WIDTH` (a wide table) is laid out this
 *  wide at most and shown smaller; a frame that cannot scroll would cut it. */
const MAX_LAYOUT_WIDTH = 2 * SHEET_WIDTH;
/** When the page is measured again after its load: `data:` fonts and a
 *  stylesheet's entry animations come after it. Timers, since WebKit runs no
 *  listener inside a frame without scripts. */
const SETTLE_MS = [250, 1500];
/** A page this slow to measure is measured again only once. */
const SLOW_MS = 300;

/** Sizes the frame to its document and measures it; `null` while there is no
 *  layout of it to read. */
function measureFrame(frame: HTMLIFrameElement): { sheets: MarkupSheets; height: number } | null {
  let root: HTMLElement | null;
  try {
    // Only ever our own document, never one the frame was taken to.
    if (!/^about:srcdoc(?:#|$)/.test(frame.contentWindow?.location.href ?? "")) return null;
    root = frame.contentDocument?.documentElement ?? null;
  } catch {
    return null;
  }
  if (!root) return null;
  // From one sheet up, so the page's own height shows, not the frame's.
  frame.style.width = `${SHEET_WIDTH}px`;
  frame.style.height = `${SHEET_HEIGHT}px`;
  if (!root.clientWidth) return null;
  const width = Math.min(MAX_LAYOUT_WIDTH, Math.max(SHEET_WIDTH, root.scrollWidth));
  frame.style.width = `${width}px`;
  // Quirks mode keeps the document's extent on the body.
  const tall = () => Math.max(root.scrollHeight, root.ownerDocument.body?.scrollHeight ?? 0);
  const most = (MAX_SHEETS * SHEET_HEIGHT * width) / SHEET_WIDTH;
  let height = Math.min(most, tall());
  // A block as tall as its frame can push what follows it further down.
  for (let i = 0; i < 3; i++) {
    frame.style.height = `${height}px`;
    const next = Math.min(most, tall());
    if (next <= height) break;
    height = next;
  }
  frame.style.transform = width === SHEET_WIDTH ? "" : `scale(${SHEET_WIDTH / width})`;
  return { sheets: measureSheets(root, height), height: (height * SHEET_WIDTH) / width };
}

function MarkedFrame({ content, fileName, onSheets }: { content: string; fileName: string; onSheets: (sheets: MarkupSheets | null) => void }) {
  const t = useT();
  const visible = usePaneVisible();
  const doc = useMemo(() => buildMarkedDoc(content, [SHEET_WIDTH, SHEET_HEIGHT]), [content]);
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loaded = useRef(false);
  const last = useRef("");
  const timers = useRef<number[]>([]);
  const [height, setHeight] = useState(SHEET_HEIGHT);

  const measure = useCallback(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measured = measureFrame(frame);
    if (!measured) return;
    setHeight(measured.height);
    // A new object means the words may have moved.
    const seen = JSON.stringify(measured.sheets);
    if (seen === last.current) return;
    last.current = seen;
    onSheets(measured.sheets);
  }, [onSheets]);
  const stop = useCallback(() => {
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current = [];
  }, []);
  useEffect(() => stop, [stop]);
  // A hidden pane has no layout: caught up on when it shows.
  useEffect(() => {
    if (visible && loaded.current) measure();
  }, [visible, measure]);
  // The host forgets the sheets with the frame.
  useEffect(() => () => onSheets(null), [onSheets]);

  const setFrame = useCallback((frame: HTMLIFrameElement | null) => {
    frameRef.current = frame;
    // Nothing in the page takes focus; React 18 has no such prop.
    frame?.setAttribute("inert", "");
  }, []);

  return (
    <div style={{ width: SHEET_WIDTH, height, overflow: "hidden" }}>
      <iframe
        ref={setFrame}
        sandbox={MARKED_SANDBOX}
        srcDoc={doc}
        referrerPolicy="no-referrer"
        tabIndex={-1}
        title={t("fileViewer.previewOf", { file: fileName })}
        onLoad={() => {
          loaded.current = true;
          stop();
          const start = performance.now();
          measure();
          const again = performance.now() - start > SLOW_MS ? SETTLE_MS.slice(-1) : SETTLE_MS;
          timers.current = again.map((ms) => window.setTimeout(measure, ms));
        }}
        style={{ display: "block", width: SHEET_WIDTH, height: SHEET_HEIGHT, border: "none", background: "#fff", transformOrigin: "0 0", pointerEvents: "none" }}
      />
    </div>
  );
}

/** What the viewer puts where: the toolbar's button, and the page that takes
 *  its body's place while marking. */
export interface HtmlMarkupSlots {
  toggle: ReactNode;
  page: ReactNode | null;
  leave: () => void;
}

/** The mode around an HTML file's viewer, which is `children` drawn with the
 *  slots. A component, not a hook, so the other files `TextView` shows never
 *  run it. */
export function HtmlMarkup({
  path,
  fileName,
  content,
  loaded,
  dirty,
  disk,
  reload,
  diskDoor,
  onMarking,
  children,
}: {
  path: string;
  fileName: string;
  /** The text on disk: marking is held back while the draft differs. */
  content: string;
  loaded: boolean;
  dirty: boolean;
  disk: { loads: number; bytes: number | null };
  reload: () => void;
  diskDoor: MutableRefObject<((reload: () => void) => void) | null>;
  /** Marking began, by the button or by a request: show the rendered page. */
  onMarking: () => void;
  children: (slots: HtmlMarkupSlots) => ReactNode;
}) {
  const [sheets, setSheets] = useState<MarkupSheets | null>(null);
  const sheet = useSheetMarkup({ path, size: disk.bytes, dirty, docVersion: disk.loads, sheets, reload });
  const { marking, diskChanged, leave } = sheet;
  useEffect(() => {
    diskDoor.current = diskChanged;
    return () => {
      diskDoor.current = null;
    };
  }, [diskDoor, diskChanged]);
  const onMarkingRef = useRef(onMarking);
  onMarkingRef.current = onMarking;
  useEffect(() => {
    if (marking) onMarkingRef.current();
  }, [marking]);
  return children({
    toggle: <SheetMarkupToggle sheet={sheet} disabled={!loaded} pill={<UntestedTag id="desktop.markup.html" />} />,
    page: marking && loaded ? (
      <SheetMarkup sheet={sheet}>
        <MarkedFrame content={content} fileName={fileName} onSheets={setSheets} />
      </SheetMarkup>
    ) : null,
    leave,
  });
}
