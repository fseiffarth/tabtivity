/** Editable marks stay in natural image coordinates until PNG export. */
import { UntestedTag } from "../common/UntestedTag";
import { bounds, endpoint, hitTest, moveMark, paint, type Mark, type Point, type Tool } from "./imageMarks";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useFileScope, usePaneVisible, writeFileBytes } from "../../lib/files/fileAccess";
import { useT } from "../../lib/i18n";
import { usePaneSleepHold } from "../../lib/sleepWhenHidden";
import "./ImageAnnotator.css";
import { ArrowUpRightIcon, MinusIcon, PencilIcon, PlusIcon, SquareIcon, UndoIcon } from "../common/icons/Icon";
import { useDialogs } from "../common/PromptDialogs";

type Gesture = { id: number; start: Point; original: Mark; index: number; draft: Mark };
const EMPTY: Mark[] = [];
const PRESET_COLORS = ["#ff3b30", "#ff9500", "#ffcc00", "#34c759", "#0a84ff", "#ffffff", "#000000"];
const STROKE_WIDTHS = [2, 4, 8, 16];

/** Insert `-annotated` before the extension; force `.png` extension. */
function annotatedCopyPath(srcPath: string): string {
  const slash = Math.max(srcPath.lastIndexOf("/"), srcPath.lastIndexOf("\\"));
  const dir = srcPath.slice(0, slash + 1);
  const base = srcPath.slice(slash + 1);
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${dir}${stem}-annotated.png`;
}

function isPng(srcPath: string): boolean {
  return /\.png$/i.test(srcPath);
}

export function ImageAnnotator({
  src,
  path,
  fileName,
  onClose,
}: {
  /** Object URL of the image being annotated (already loaded by ImageView). */
  src: string;
  /** Absolute path of the source image, for the default save target. */
  path: string;
  /** Bare file name, for the save dialog / window title. */
  fileName: string;
  /** Close the overlay and return to the plain image viewer. */
  onClose: () => void;
}) {
  const t = useT();
  const paneVisible = usePaneVisible();
  const scope = useFileScope();
  // The text tool asks for its words in the app's own prompt. While it is open
  // Escape belongs to the prompt (cancel the text), not to this overlay's
  // capture-phase "discard everything and close".
  const { promptText, confirmAction, dialogs } = useDialogs();
  const askingRef = useRef(false);
  // While open, the drawing lives only on this component's canvas: keep a
  // sleepable pane awake (performance plan §5.3), or a hidden image tab left
  // mid-annotation would unmount and lose it. Released on Save/Close (unmount).
  usePaneSleepHold(true);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { root.current?.focus(); }, []);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const [history, setHistory] = useState<Mark[][]>([EMPTY]);
  const [step, setStep] = useState(0);
  const marks = history[step];
  const [selected, select] = useState(-1);
  const current = marks[selected];
  const [zoom, setZoom] = useState(1);
  const [preview, setPreview] = useState<Mark[] | null>(null);
  const visible = preview ?? marks;
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState<string>(PRESET_COLORS[0]);
  const [width, setWidth] = useState<number>(STROKE_WIDTHS[1]);
  const [loaded, setLoaded] = useState(false);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the image and size both canvases to natural pixels.
  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;

      const base = baseRef.current;
      const overlay = overlayRef.current;
      if (base) {
        base.width = w;
        base.height = h;
        const ctx = base.getContext("2d");
        if (ctx) ctx.drawImage(img, 0, 0, w, h);
      }
      if (overlay) {
        overlay.width = w;
        overlay.height = h;
      }

      setDims({ w, h });
      setLoaded(true);
    };
    img.onerror = () => {
      if (!cancelled) setError(t("imageAnnotator.loadFailed"));
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src, t]);

  const overlayCtx = useCallback((): CanvasRenderingContext2D | null => {
    return overlayRef.current?.getContext("2d") ?? null;
  }, []);

  // Map a pointer event (CSS space) to overlay canvas (natural pixel) coords.
  const toCanvas = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = overlayRef.current;
    if (!c) return { x: 0, y: 0 };
    const rect = c.getBoundingClientRect();
    const sx = c.width / rect.width;
    const sy = c.height / rect.height;
    return {
      x: (e.clientX - rect.left) * sx,
      y: (e.clientY - rect.top) * sy,
    };
  }, []);

  const [box, setBox] = useState<ReturnType<typeof bounds> | null>(null);
  useLayoutEffect(() => {
    if (!dims) return;
    const ctx = overlayCtx();
    if (!ctx) return;
    ctx.clearRect(0, 0, dims.w, dims.h);
    for (const mark of visible) paint(ctx, mark);
    setBox(visible[selected] ? bounds(ctx, visible[selected]) : null);
  }, [visible, selected, dims, overlayCtx]);

  function commit(next: Mark[]) {
    const stack = [...history.slice(0, step + 1), next].slice(-101);
    setHistory(stack);
    setStep(stack.length - 1);
  }

  function replace(mark: Mark) {
    commit(marks.map((m, i) => i === selected ? mark : m));
  }

  function remove() {
    commit(marks.filter((_, i) => i !== selected));
    select(-1);
  }

  function travel(delta: number) {
    select(-1);
    setStep(Math.max(0, Math.min(history.length - 1, step + delta)));
  }

  async function editText(mark: Mark) {
    askingRef.current = true;
    try {
      const label = await promptText({
        title: current ? t("common.edit") : t("imageAnnotator.annotationTextTitle"),
        label: t("imageAnnotator.annotationTextPrompt"),
        initial: mark.label,
        confirmLabel: current ? t("common.save") : t("common.add"),
      });
      if (!label || label === mark.label) return;
      if (current) replace({ ...mark, label });
      else commit([...marks, { ...mark, label }]);
    } finally {
      askingRef.current = false;
    }
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const ctx = overlayCtx();
    if (!ctx || !loaded || saving || gesture.current || askingRef.current || e.button > 0) return;
    root.current?.focus({ preventScroll: true });
    const start = toCanvas(e);
    let index = -1;
    let original: Mark;
    if (tool === "select") {
      index = hitTest(ctx, marks, start, 5 * e.currentTarget.width / e.currentTarget.getBoundingClientRect().width);
      select(index);
      if (index < 0) return;
      original = marks[index];
    } else {
      original = { tool, points: [start], color, width, label: "" };
      if (tool === "text") return void editText(original);
      if (tool === "number") {
        const last = marks.reduce((n, m) => m.tool === "number" ? Math.max(n, Number(m.label)) : n, 0);
        return commit([...marks, { ...original, label: String(last + 1) }]);
      }
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { id: e.pointerId, start, original, index, draft: original };
  }

  function updateGesture(e: React.PointerEvent<HTMLCanvasElement>, finish = false) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const { original, index, start } = g;
    const point = toCanvas(e);
    if (index >= 0) g.draft = moveMark(original, start, point);
    else if (original.tool === "pen") g.draft = { ...original, points: [...g.draft.points, point] };
    else g.draft = { ...original, points: [start, endpoint(original.tool, start, point, e.shiftKey)] };
    const next = index < 0 ? [...marks, g.draft] : marks.map((m, i) => i === index ? g.draft : m);
    if (!finish) return setPreview(next);
    cancelGesture();
    if ((index < 0 && original.tool === "pen") || point.x !== start.x || point.y !== start.y) commit(next);
  }

  function cancelGesture() {
    gesture.current = null;
    setPreview(null);
  }

  async function close() {
    if (saving || askingRef.current) return;
    if (!marks.length) return onClose();
    askingRef.current = true;
    try {
      if (await confirmAction({
        title: t("imageAnnotator.discardTitle"),
        body: t("imageAnnotator.discardBody"),
        confirmLabel: t("imageAnnotator.discardTitle"),
        danger: true,
      })) onClose();
    } finally {
      askingRef.current = false;
    }
  }

  // Flatten base image + overlay annotations into a single PNG blob.
  const flatten = useCallback((): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const base = baseRef.current;
      const overlay = overlayRef.current;
      if (!base || !overlay) {
        resolve(null);
        return;
      }
      const out = document.createElement("canvas");
      out.width = base.width;
      out.height = base.height;
      const ctx = out.getContext("2d");
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(base, 0, 0);
      ctx.drawImage(overlay, 0, 0);
      out.toBlob((blob) => resolve(blob), "image/png");
    });
  }, []);

  const save = useCallback(
    async (targetPath: string) => {
      if (saving) return;
      setError(null);
      setSaving(true);
      try {
        const blob = await flatten();
        if (!blob) {
          setError(t("imageAnnotator.renderFailed"));
          setSaving(false);
          return;
        }
        const buf = await blob.arrayBuffer();
        await writeFileBytes(targetPath, new Uint8Array(buf), scope);
        onClose();
      } catch (err) {
        setError(t("imageAnnotator.saveFailed", { msg: err instanceof Error ? err.message : String(err) }));
        setSaving(false);
      }
    },
    [saving, flatten, onClose, scope, t],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (askingRef.current || saving || !paneVisible) return;
      if (e.target instanceof HTMLElement && e.target !== document.body && !root.current?.contains(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "escape") {
        if (gesture.current) cancelGesture();
        else if (current) select(-1);
        else void close();
      } else if (gesture.current || e.altKey) return;
      else if ((e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) travel(key === "y" || e.shiftKey ? 1 : -1);
      else if (current && (key === "delete" || key === "backspace")) remove();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const tools: [Tool, string, React.ReactNode][] = [
    ["select", t("imageAnnotator.select"), <path d="M5 3l15 10-7 1-4 7z" />],
    ["pen", t("imageAnnotator.toolPen"), <PencilIcon />],
    ["highlight", t("imageAnnotator.highlight"), <path d="M4 15 16 3l5 5L9 20zm1 1-3 4h7m3-2h9v3h-9z" />],
    ["rect", t("imageAnnotator.toolRect"), <SquareIcon />],
    ["ellipse", t("imageAnnotator.ellipse"), <ellipse cx="12" cy="12" rx="9" ry="7" />],
    ["line", t("imageAnnotator.line"), <path d="M4 20 20 4" />],
    ["arrow", t("imageAnnotator.toolArrow"), <ArrowUpRightIcon />],
    ["number", t("imageAnnotator.number"), <><circle cx="12" cy="12" r="9" /><path d="M9.5 10 12 8v8m-2.5 0h5" /></>],
    ["text", t("imageAnnotator.toolText"), <path d="M5 8V5h14v3m-7-3v14m-4 0h8" />],
  ];
  const ink = current?.color ?? color;
  const size = current?.width ?? width;
  function changeColor(value: string) {
    if (current) replace({ ...current, color: value });
    else setColor(value);
  }

  const busy = saving || !!preview;
  const sourceIsPng = isPng(path);
  const copyTarget = annotatedCopyPath(path);

  return (
    <div ref={root} tabIndex={-1} className="image-annotator" role="dialog" aria-label={t("imageAnnotator.dialogLabel", { fileName })}>
      <header className="image-annotator__header">
        <span className="image-annotator__title" title={path}>
          <PencilIcon /> <span>{fileName}</span>
        </span>
        <div className="image-annotator__group">
          <button className="image-annotator__btn" disabled={busy || !step} onClick={() => travel(-1)} title={t("imageAnnotator.undoTitle")}>
            <UndoIcon />
          </button>
          <button className="image-annotator__btn" disabled={busy || step === history.length - 1} onClick={() => travel(1)} title={t("imageAnnotator.redo")}>
            <UndoIcon className="image-annotator__redo" />
          </button>
          <button className="image-annotator__btn" disabled={busy || !marks.length} onClick={() => { select(-1); commit([]); }} title={t("imageAnnotator.clearTitle")}>
            {t("imageAnnotator.clearLabel")}
          </button>
        </div>
        <UntestedTag id="imageAnnotator.tools" />
        <div className="image-annotator__group image-annotator__group--right">
          <button
            className="btn-primary image-annotator__save"
            onClick={() => save(copyTarget)}
            disabled={!loaded || busy}
            title={t("imageAnnotator.saveCopyTitle", { target: copyTarget })}
          >
            {saving ? t("common.saving") : t("imageAnnotator.saveCopy")}
          </button>
          {sourceIsPng && (
            <button
              className="image-annotator__btn"
              onClick={() => save(path)}
              disabled={!loaded || busy}
              title={t("imageAnnotator.overwriteTitle", { path })}
            >
              {t("imageAnnotator.overwrite")}
            </button>
          )}
          <button
            className="image-annotator__btn"
            onClick={close}
            disabled={saving}
            title={t("imageAnnotator.discardTitle")}
          >
            {t("common.cancel")}
          </button>
        </div>
      </header>
      <fieldset className="image-annotator__rail" disabled={busy}>
        <div className="image-annotator__group" role="group" aria-label={t("imageAnnotator.toolsGroup")}>
          {tools.map(([id, name, icon]) => (
            <button key={id} className={`image-annotator__btn${tool === id ? " is-active" : ""}`}
              aria-label={name} title={name} aria-pressed={tool === id}
              onClick={() => { select(-1); setTool(id); }}>
              {id === "pen" || id === "rect" || id === "arrow" ? icon : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
                  strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  {icon}
                </svg>
              )}
            </button>
          ))}
        </div>
      </fieldset>
      {error != null && <div className="image-annotator__error">{error}</div>}

      <div className="image-annotator__stage">
        <div
          className="image-annotator__canvas-wrap"
          style={dims ? { width: `calc(min(100cqw, ${100 * dims.w / dims.h}cqh, ${dims.w}px) * ${zoom})`, aspectRatio: `${dims.w} / ${dims.h}` } : undefined}
        >
          <canvas ref={baseRef} className="image-annotator__canvas image-annotator__canvas--base" />
          <canvas
            ref={overlayRef}
            className="image-annotator__canvas image-annotator__canvas--overlay"
            onPointerDown={onPointerDown}
            data-tool={tool}
            onPointerMove={e => updateGesture(e)}
            onPointerUp={e => updateGesture(e, true)}
            onPointerCancel={cancelGesture}
            onLostPointerCapture={cancelGesture}
          />
          {box && dims && <div className="image-annotator__selection" style={{
            left: `${100 * box.left / dims.w}%`, top: `${100 * box.top / dims.h}%`,
            width: `${100 * box.width / dims.w}%`, height: `${100 * box.height / dims.h}%`,
          }} />}
          {!loaded && error == null && (
            <div className="image-annotator__loading">{t("imageAnnotator.loadingImage")}</div>
          )}
        </div>
      </div>
      <footer className="image-annotator__footer">
        <fieldset className="image-annotator__palette" disabled={busy}>
        <div className="image-annotator__group" role="group" aria-label={t("imageAnnotator.colourGroup")}>
          {PRESET_COLORS.map((c) => (
            <button
              key={c}
              className={`image-annotator__swatch${ink === c ? " is-active" : ""}`}
              style={{ background: c }}
              aria-pressed={ink === c}
              onClick={() => changeColor(c)}
              title={c}
              aria-label={t("imageAnnotator.colourLabel", { c })}
            />
          ))}
          <input
            type="color"
            className="image-annotator__color-input"
            value={ink}
            onChange={(e) => changeColor(e.target.value)}
            title={t("imageAnnotator.customColourTitle")}
            aria-label={t("imageAnnotator.customColourTitle")}
          />
        </div>

        <div className="image-annotator__group" role="group" aria-label={t("imageAnnotator.strokeWidthGroup")}>
          {STROKE_WIDTHS.map((w) => (
            <button
              key={w}
              className={`image-annotator__btn image-annotator__width${size === w ? " is-active" : ""}`}
              disabled={(current?.tool ?? tool) === "highlight"}
              aria-pressed={size === w}
              onClick={() => current ? replace({ ...current, width: w }) : setWidth(w)}
              title={`${w}px`}
            >
              <span
                className="image-annotator__width-dot"
                style={{ width: Math.min(w + 1, 15), height: Math.min(w + 1, 15) }}
              />
            </button>
          ))}
        </div>
        </fieldset>
        {current ? <div className="image-annotator__group">
          {current.tool === "text" && <button className="image-annotator__btn" disabled={busy} onClick={() => editText(current)}>{t("common.edit")}</button>}
          <button className="image-annotator__btn" disabled={busy} onClick={remove}>{t("common.delete")}</button>
        </div> :
          <span className="image-annotator__hint">{tool === "select" ? t("imageAnnotator.selectHint") : tools.find(([id]) => id === tool)?.[1]}</span>}
        <div className="image-annotator__group image-annotator__zoom">
          <button className="image-annotator__btn" aria-label={t("imageAnnotator.zoomOut")} disabled={zoom <= 1} onClick={() => setZoom(zoom / 1.5)}><MinusIcon /></button>
          <button className="image-annotator__btn" onClick={() => setZoom(1)} title={t("imageAnnotator.fit")}>{zoom === 1 ? t("imageAnnotator.fit") : `${Math.round(zoom * 100)}%`}</button>
          <button className="image-annotator__btn" aria-label={t("imageAnnotator.zoomIn")} disabled={zoom >= 7} onClick={() => setZoom(zoom * 1.5)}><PlusIcon /></button>
        </div>
      </footer>
      {dialogs}
    </div>
  );
}
