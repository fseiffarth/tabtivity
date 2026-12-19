import { useCallback, useEffect, useRef, useState } from "react";
import { ViewerHeader } from "./fileViewer/ViewerHeader";
import { ModeToggle } from "./fileViewer/toolbar";
import { UntestedTag } from "../common/UntestedTag";
import { fileMtime, fileSize, readFileBytes, useFileScope, usePaneVisible, describeFileErrorKey } from "../../lib/files/fileAccess";
import { DISK_RELOAD_POLL_MS, useDiskReloadPoll } from "../../lib/useDiskReloadPoll";
import { basename } from "../../lib/paths";
import { formatBytes } from "../../lib/formatBytes";
import { readStageColors, sameColors } from "../../lib/viewers/modelColors";
import { useT, type TranslationKey } from "../../lib/i18n";
import {
  ModelError,
  ModelStage,
  formatLength,
  modelByteCap,
  modelFormatOf,
  modelTriangleCap,
  parseModel,
  type Axis,
  type ModelStats,
  type ParsedModel,
  type RenderMode,
  type StageColors,
} from "../../../shared/model3d";

/**
 * The 3D model viewer: `.stl`, `.obj`, `.ply`, `.glb` (docs/model_viewer_plan.md).
 * A thin host over the shared core `shared/model3d`: it supplies the bytes, the
 * toolbar and the strings; parsing, limits, the renderer, cut and measure are
 * the core's. A model file is attacker-controlled, so no text from it reaches
 * the UI except a translated error code and `ModelError.detail` as plain text.
 */

type Load =
  | { kind: "loading" }
  | { kind: "ready" }
  | { kind: "model"; error: ModelError }
  | { kind: "read"; key: TranslationKey };

interface CutUi {
  on: boolean;
  axis: Axis;
  at: number;
  flip: boolean;
}

const CUT_DEFAULT: CutUi = { on: false, axis: "z", at: 0.5, flip: false };
const MODES: RenderMode[] = ["smooth", "flat", "wireframe"];
const AXES: Axis[] = ["x", "y", "z"];
/** The longest `ModelError.detail` shown (the core already cuts it to this). */
const DETAIL_MAX = 200;
/** A change is re-read only once mtime and size have held still this long. */
const SETTLE_MS = DISK_RELOAD_POLL_MS;
/** A read + parse slower than this makes the next change a button, not a reload. */
const SLOW_PARSE_MS = 1000;

interface MeasureUi {
  points: number;
  distance: number | null;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) return bytes.buffer as ArrayBuffer;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function ModelView({
  path,
  onOpenExternally,
  tabKey: _tabKey,
}: {
  path: string;
  onOpenExternally: () => void;
  tabKey?: string;
}) {
  const t = useT();
  const scope = useFileScope();
  const visible = usePaneVisible();
  const format = modelFormatOf(basename(path));

  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<ModelStage | null>(null);
  const colorsRef = useRef<StageColors | null>(null);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  // What the reload settle loop needs, read at call time: the file it follows
  // may change under it (`genRef` moves on every path change and unmount).
  const ctxRef = useRef({ path, scope, format });
  ctxRef.current = { path, scope, format };
  const genRef = useRef({ n: 0 });
  const settlingRef = useRef(false);
  const againRef = useRef(false);
  const staleRef = useRef(false);
  // The reload in flight's own abort: its parse Worker stops with the file it follows.
  const reloadAbortRef = useRef<AbortController | null>(null);
  // How long the last read + parse took and when it ended: the next automatic
  // reload waits ten times as long (a writer that saves in bursts must not keep
  // the one window's main thread parsing), and a slow parse is asked for.
  const costRef = useRef({ ms: 0, at: 0 });

  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [mode, setModeState] = useState<RenderMode>("smooth");
  const [up, setUp] = useState<"y" | "z">("y");
  const [cut, setCutState] = useState<CutUi>(CUT_DEFAULT);
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<MeasureUi | null>(null);
  const [reloadFailed, setReloadFailed] = useState(false);
  const [changed, setChanged] = useState(false);

  // One stage per opened file: parse, then draw. Everything here is freed on a
  // path change and on unmount (the browser allows only ~16 WebGL contexts).
  useEffect(() => {
    const genBox = genRef.current;
    const gen = ++genBox.n;
    setLoad({ kind: "loading" });
    setStats(null);
    setModeState("smooth");
    setCutState(CUT_DEFAULT);
    setMeasuring(false);
    setMeasure(null);
    setReloadFailed(false);
    setChanged(false);
    staleRef.current = false;
    costRef.current = { ms: 0, at: 0 };
    const canvas = canvasRef.current;
    const fmt = modelFormatOf(basename(path));
    let cancelled = false;
    // Aborting stops this load's parse Worker (cancel, unmount, a newer path).
    const controller = new AbortController();
    let stage: ModelStage | null = null;
    if (!canvas || !fmt) {
      setLoad({ kind: "model", error: new ModelError("parse_failed") });
      return;
    }
    const lowPower = document.documentElement.hasAttribute("data-software-paint");
    void (async () => {
      let model: ParsedModel | null = null;
      try {
        const cap = modelByteCap(fmt, "desktop");
        // Where the size is known, refuse before reading the bytes at all.
        const size = await fileSize(path, scope).catch(() => null);
        if (cancelled) return;
        if (size != null && size > cap) throw new ModelError("too_large", { bytes: size, byteLimit: cap });
        const began = Date.now();
        const bytes = await readFileBytes(path, scope);
        if (cancelled) return;
        // This load's own buffer moves into the Worker; the Worker stops with the load.
        model = await parseModel(toArrayBuffer(bytes), fmt, { host: "desktop", lowPower, signal: controller.signal, transfer: true });
        costRef.current = { ms: Date.now() - began, at: Date.now() };
        if (cancelled) {
          model.dispose();
          return;
        }
        const colors = readStageColors(hostRef.current ?? canvas);
        colorsRef.current = colors;
        stage = new ModelStage(canvas, {
          colors,
          maxTriangles: modelTriangleCap("desktop", lowPower),
          lowPower,
          onMeasure: (m) => setMeasure({ points: m.points, distance: m.distance }),
          onError: (e) => {
            if (cancelled) return;
            stage?.dispose();
            if (stageRef.current === stage) stageRef.current = null;
            setLoad({ kind: "model", error: e });
          },
        });
        stageRef.current = stage;
        stage.setActive(visibleRef.current);
        const owned = model;
        model = null; // `show` takes ownership, also when it throws
        const shown = stage.show(owned);
        setStats(shown);
        setModeState(stage.mode);
        setUp(stage.upAxis);
        setLoad({ kind: "ready" });
      } catch (e) {
        model?.dispose();
        stage?.dispose();
        // A load that was cancelled (a newer path, an unmount) may finish after
        // its successor has put its own stage here: only clear what is ours.
        if (stageRef.current === stage) stageRef.current = null;
        if (cancelled || gen !== genRef.current.n) return;
        if (e instanceof ModelError) setLoad({ kind: "model", error: e });
        else setLoad({ kind: "read", key: describeFileErrorKey(e) });
      }
    })();
    return () => {
      cancelled = true;
      genBox.n++;
      controller.abort();
      reloadAbortRef.current?.abort();
      stage?.dispose();
      stageRef.current = null;
    };
  }, [path, scope]);

  // Follow the theme: the stage's colours come from CSS variables, read again
  // when the root's theme attributes change.
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(() => {
      const stage = stageRef.current;
      const host = hostRef.current;
      if (!stage || !host) return;
      const next = readStageColors(host);
      if (colorsRef.current && sameColors(colorsRef.current, next)) return;
      colorsRef.current = next;
      stage.setColors(next);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-ui", "data-calm", "class", "style"],
    });
    return () => observer.disconnect();
  }, []);

  // Escape removes the measurement. The stage listens to pointers only.
  useEffect(() => {
    if (!measuring || !visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Only when the key is for this viewer: another pane's Escape stays its own.
      const host = hostRef.current;
      const target = e.target as Node | null;
      if (!host || !(target instanceof Node) || !host.contains(target)) return;
      stageRef.current?.clearMeasure();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [measuring, visible]);

  // Re-read after a change on disk, once mtime and size have held still for
  // SETTLE_MS (a writer may still be going), never while hidden. A failed
  // re-read keeps the model that is on screen and says so quietly.
  /** A slow parse is not repeated on every save: past this, a change is
   *  offered with a button instead of re-read on its own. */
  const settle = useCallback(async (manual = false) => {
    if (settlingRef.current) {
      againRef.current = true;
      return;
    }
    settlingRef.current = true;
    const gen = genRef.current.n;
    try {
      do {
        againRef.current = false;
        const { path: p, scope: s, format: fmt } = ctxRef.current;
        if (!fmt) return;
        const sample = async () => {
          try {
            return { mtime: await fileMtime(p, s), size: await fileSize(p, s) };
          } catch {
            return null;
          }
        };
        // Ten times the last read + parse must have passed since it ended.
        const rest = costRef.current.ms * 10 - (Date.now() - costRef.current.at);
        if (!manual && costRef.current.at > 0 && rest > 0) {
          await sleep(rest);
          if (gen !== genRef.current.n) return;
        }
        let prev = await sample();
        let size: number | null = null;
        for (;;) {
          await sleep(SETTLE_MS);
          if (gen !== genRef.current.n) return;
          if (!visibleRef.current) {
            staleRef.current = true;
            return;
          }
          const cur = await sample();
          if (gen !== genRef.current.n) return;
          // Gone (or a dead session): stop asking. The poll reports the file
          // again when it is back with a new mtime.
          if (!cur) return;
          if (cur && prev && cur.mtime === prev.mtime && cur.size === prev.size) {
            size = cur.size;
            break;
          }
          prev = cur;
        }
        const stage = stageRef.current;
        if (!stage) return;
        if (!manual && costRef.current.ms > SLOW_PARSE_MS) {
          setChanged(true);
          return;
        }
        setChanged(false);
        let model: ParsedModel | null = null;
        const reload = new AbortController();
        reloadAbortRef.current = reload;
        try {
          const began = Date.now();
          const cap = modelByteCap(fmt, "desktop");
          if (size != null && size > cap) throw new ModelError("too_large", { bytes: size, byteLimit: cap });
          const bytes = await readFileBytes(p, s);
          if (gen !== genRef.current.n) return;
          const lowPower = document.documentElement.hasAttribute("data-software-paint");
          model = await parseModel(toArrayBuffer(bytes), fmt, { host: "desktop", lowPower, signal: reload.signal, transfer: true });
          costRef.current = { ms: Date.now() - began, at: Date.now() };
          if (gen !== genRef.current.n) {
            model.dispose();
            return;
          }
          const owned = model;
          model = null;
          setStats(stage.show(owned, true));
          setReloadFailed(false);
        } catch {
          model?.dispose();
          if (gen === genRef.current.n) setReloadFailed(true);
        } finally {
          if (reloadAbortRef.current === reload) reloadAbortRef.current = null;
        }
      } while (againRef.current && gen === genRef.current.n);
    } finally {
      settlingRef.current = false;
    }
  }, []);

  useDiskReloadPoll(path, scope, () => void settle(), { enabled: load.kind === "ready" });

  // A hidden pane draws nothing (every tab stays mounted); showing it catches up.
  useEffect(() => {
    stageRef.current?.setActive(visible);
    if (visible && staleRef.current) {
      staleRef.current = false;
      void settle();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const stage = () => stageRef.current;
  const setMode = (m: RenderMode) => {
    stage()?.setMode(m);
    setModeState(m);
  };
  const toggleUp = () => {
    const next = up === "z" ? "y" : "z";
    stage()?.setUpAxis(next);
    setUp(next);
  };
  const applyCut = (next: CutUi) => {
    setCutState(next);
    stage()?.setCut(next.on ? { axis: next.axis, at: next.at, flip: next.flip } : null);
  };
  const toggleMeasure = () => {
    const next = !measuring;
    stage()?.setMeasuring(next);
    setMeasuring(next);
    if (!next) setMeasure(null);
  };

  const ready = load.kind === "ready";
  const axisLabel = (a: Axis) => a.toUpperCase();

  return (
    <div className="file-viewer model-view" ref={hostRef}>
      <ViewerHeader onOpenExternally={onOpenExternally}>
        <UntestedTag id="viewer.model" />
        {ready && (
          <div
            className="file-viewer-zoom model-view-controls"
            role="group"
            aria-label={t("viewerLabel.model")}
          >
            <button
              type="button"
              className="file-viewer-zoom-btn file-viewer-zoom-text"
              onClick={() => stage()?.fit()}
            >
              {t("modelView.fit")}
            </button>
            <ModeToggle
              value={mode}
              onChange={setMode}
              options={MODES.map((m) => ({ value: m, label: t(`modelView.mode.${m}`) }))}
            />
            <button
              type="button"
              className="file-viewer-zoom-btn file-viewer-zoom-text"
              onClick={toggleUp}
            >
              {t("modelView.up", { axis: axisLabel(up) })}
            </button>
            <button
              type="button"
              className={`file-viewer-zoom-btn file-viewer-zoom-text${cut.on ? " active" : ""}`}
              aria-pressed={cut.on}
              title={cut.on ? t("modelView.cutOff") : t("modelView.cut")}
              onClick={() => applyCut({ ...cut, on: !cut.on })}
            >
              {t("modelView.cut")}
              <UntestedTag id="viewer.model.cut" />
            </button>
            {cut.on && (
              <>
                <div className="file-viewer-modes">
                  {AXES.map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={`file-viewer-mode${cut.axis === a ? " active" : ""}`}
                      aria-pressed={cut.axis === a}
                      title={t("modelView.cutAxis", { axis: axisLabel(a) })}
                      onClick={() => applyCut({ ...cut, axis: a })}
                    >
                      {axisLabel(a)}
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  className="model-view-range"
                  min={0}
                  max={1}
                  step={0.005}
                  value={cut.at}
                  aria-label={t("modelView.cutAxis", { axis: axisLabel(cut.axis) })}
                  onChange={(e) => applyCut({ ...cut, at: Number(e.target.value) })}
                />
                <button
                  type="button"
                  className={`file-viewer-zoom-btn file-viewer-zoom-text${cut.flip ? " active" : ""}`}
                  aria-pressed={cut.flip}
                  onClick={() => applyCut({ ...cut, flip: !cut.flip })}
                >
                  {t("modelView.cutFlip")}
                </button>
              </>
            )}
            <button
              type="button"
              className={`file-viewer-zoom-btn file-viewer-zoom-text${measuring ? " active" : ""}`}
              aria-pressed={measuring}
              onClick={toggleMeasure}
            >
              {t("modelView.measure")}
              <UntestedTag id="viewer.model.measure" />
            </button>
            {measuring && (
              <>
                <span className="model-view-info" role="status">
                  {measure?.distance != null
                    ? t("modelView.distance", { value: formatLength(measure.distance) })
                    : t("modelView.measureHint")}
                </span>
                {(measure?.points ?? 0) > 0 && (
                  <button
                    type="button"
                    className="file-viewer-zoom-btn file-viewer-zoom-text"
                    onClick={() => stage()?.clearMeasure()}
                  >
                    {t("modelView.measureClear")}
                  </button>
                )}
              </>
            )}
            {stats && (
              <span
                className="model-view-info"
                title={format === "stl" ? t("modelView.stlUnits") : undefined}
              >
                {t("modelView.size", {
                  x: formatLength(stats.size[0]),
                  y: formatLength(stats.size[1]),
                  z: formatLength(stats.size[2]),
                })}
                {" · "}
                {t("modelView.triangles", { count: stats.triangles.toLocaleString() })}
              </span>
            )}
          </div>
        )}
      </ViewerHeader>
      {changed && (
        <div className="file-viewer-status-line" role="status">
          {t("modelView.changed")}{" "}
          <button type="button" onClick={() => void settle(true)}>
            {t("common.reload")}
          </button>
        </div>
      )}
      {reloadFailed && (
        <div className="file-viewer-status-line" role="status">
          {t("modelView.reloadFailed")}
        </div>
      )}
      <div className="model-view-body">
        {/* Always mounted, so a path change finds its canvas: hidden under a card. A
            new canvas per (scope, path): a stage force-loses its context on dispose,
            and a canvas whose context is lost draws nothing for the next one. */}
        <canvas
          key={`${scope ?? ""}\u0000${path}`}
          ref={canvasRef}
          className="model-view-canvas"
          tabIndex={-1}
          hidden={load.kind === "model" || load.kind === "read"}
          aria-label={t("viewerLabel.model")}
        />
        {load.kind === "loading" && (
          <div className="file-viewer-loading model-view-overlay">{t("common.loading")}</div>
        )}
        {load.kind === "read" && <div className="file-viewer-error">{t(load.key)}</div>}
        {load.kind === "model" && (
          <ModelErrorCard error={load.error} onOpenExternally={onOpenExternally} />
        )}
      </div>
    </div>
  );
}

/** The card for a file the viewer cannot show, one message per core error code. */
export function ModelErrorCard({
  error,
  onOpenExternally,
}: {
  error: ModelError;
  onOpenExternally: () => void;
}) {
  const t = useT();
  let message: string;
  if (error.code === "too_large") {
    if (error.byteLimit !== undefined) {
      message = t("modelView.error.too_large_bytes", {
        size: formatBytes(error.bytes ?? 0),
        limit: formatBytes(error.byteLimit),
      });
    } else {
      message = t("modelView.error.too_large", {
        count: (error.triangles ?? 0).toLocaleString(),
        limit: (error.limit ?? modelTriangleCap("desktop")).toLocaleString(),
      });
    }
  } else {
    message = t(`modelView.error.${error.code}`);
  }
  // `detail` is the loader's or the file's own words: plain text only, never
  // an attribute, markup or a log line.
  const detail = error.code === "too_large" ? undefined : error.detail?.slice(0, DETAIL_MAX);
  return (
    <div className="center-placeholder" style={{ height: "100%" }} data-model-error={error.code}>
      <div className="center-placeholder-card">
        <div className="center-placeholder-hint">{message}</div>
        {detail && <div className="file-viewer-error">{detail}</div>}
        <div className="project-dialog-actions" style={{ justifyContent: "center" }}>
          <button type="button" onClick={onOpenExternally}>
            {t("viewerCrash.openExternally")}
          </button>
        </div>
      </div>
    </div>
  );
}
