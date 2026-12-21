import { useEffect, useMemo, useRef, useState } from "react";
import { CloseIcon } from "../glyphs";
import { useT } from "../../../src/lib/i18n";
import { useBackLayer } from "../backStack";
import {
  ModelError, ModelStage, formatLength, modelTriangleCap, parseModel,
  type CutState, type ModelFormat, type ModelStats, type ParsedModel, type RenderMode,
} from "../../../shared/model3d";
import { snapshotSize, type ModelViewState } from "../../../shared/model3d/view";
import type { ModelShooter } from "../markup/modelSnapshot";
import type { ModelFailure } from "./modelReason";

/** The stage's colours: the phone's viewer is always dark. Not display text. */
const COLORS = { background: "#0a0d14", model: "#b4c3de", backFace: "#46506b", measure: "#ffb347", grid: "#262c3d" };
const MODES: RenderMode[] = ["smooth", "flat", "wireframe"];
const AXES = ["x", "y", "z"] as const;
let canvasCount = 0;

/** A core error, or whatever else a load threw, as the card's data. Only the
 * core's plain fields cross: nothing a file wrote reaches the UI but `detail`
 * (already cut to plain text), and a stray error is a bare `parse_failed`. */
function failureOf(error: unknown): ModelFailure {
  if (error instanceof ModelError) {
    return { code: error.code, detail: error.detail, triangles: error.triangles, limit: error.limit, bytes: error.bytes, byteLimit: error.byteLimit };
  }
  return { code: "parse_failed" };
}

/** The stage's snapshot door for Mark up (`ModelShooter`): the stored `view`
 * applied first, then one frame at `size` — the page's pixels, else the stage
 * box's at the screen's pixel ratio — as a PNG object URL. `applied` tells the
 * bar what a stored view changed. */
function shooterOf(stage: ModelStage, box: () => { width: number; height: number } | undefined, applied: (view: ModelViewState) => void): ModelShooter {
  return async (view, size) => {
    if (view) {
      stage.setView(view);
      applied(view);
    }
    const rect = box();
    const [width, height] = size ?? snapshotSize(rect?.width ?? 0, rect?.height ?? 0, window.devicePixelRatio);
    const shot = stage.snapshot(width, height);
    if (!shot) return null;
    const blob = await new Promise<Blob | null>((resolve) => shot.toBlob(resolve, "image/png"));
    if (!blob) return null;
    return { url: URL.createObjectURL(blob), view: view ?? stage.view(), size: [shot.width, shot.height] };
  };
}

/**
 * A 3D model (`.stl`, `.obj`, `.ply`, `.glb`, `.3mf`) in the phone's viewer: the shared
 * core's stage fills the body, a compact bar below it holds Fit · Mode · Up ·
 * Cut · Measure. One finger orbits and two pinch and pan (OrbitControls' own
 * touch handling); a short tap picks a point while Measuring.
 *
 * It is the lazy chunk that carries three (`OutboxViewer` imports it through
 * `React.lazy`). The bytes come from `bytes` (a kept offline file) or one
 * `no-store` fetch of `url` (the model is not left in the HTTP cache, S6);
 * `onBytes` hands them to the offline store, so the file is read once. A
 * failure is reported through `onFailed` and `OutboxViewer` draws the card
 * with Save; this view then draws nothing of its own.
 *
 * **Mark up** is the host's (`OutboxViewer`): it freezes this stage's view as
 * a picture. `onShooter` hands it the snapshot door (`shoot`) once the model is
 * drawn: the stored view applied first when the markup has one, then one frame
 * at the page's size as a PNG object URL. While it is open (`paused`) the stage
 * takes no touches; this view stays mounted beneath it for the stage.
 *
 * The stage is disposed on unmount, which is also a close and a step to
 * another file (the host remounts this on a new `url`). While the PWA is
 * hidden nothing is drawn.
 */
export default function ModelViewer({ url, format, bytes, onBytes, onReady, onFailed, paused = false, onShooter }: {
  url: string;
  format: ModelFormat;
  /** A kept offline file's bytes: nothing is asked of the host. */
  bytes?: ArrayBuffer;
  /** The bytes as they arrived, before parsing (to keep them offline). */
  onBytes?: (bytes: ArrayBuffer) => void;
  onReady: () => void;
  onFailed: (failure: ModelFailure) => void;
  paused?: boolean;
  onShooter?: (shoot: ModelShooter | null) => void;
}) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<ModelStage | null>(null);
  // The host's callbacks change every render; the load must not restart for them.
  const hostCalls = useRef({ onBytes, onReady, onFailed, onShooter });
  hostCalls.current = { onBytes, onReady, onFailed, onShooter };
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [mode, setMode] = useState<RenderMode>("smooth");
  const [up, setUp] = useState<"y" | "z">("y");
  const [cutOpen, setCutOpen] = useState(false);
  const [cut, setCut] = useState<CutState>({ axis: "x", at: 0.5, flip: false });
  const [cutOn, setCutOn] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [picks, setPicks] = useState<{ points: number; distance: number | null }>({ points: 0, distance: null });

  // What the file is read from: a kept offline file's own bytes, else the URL.
  // The bytes' identity is what counts: the host mints a new blob URL for them
  // whenever its parent re-renders, and a reload on the same canvas (whose
  // WebGL context the old stage force-lost) would draw nothing.
  const source: ArrayBuffer | string = bytes ?? url;
  // A canvas per source: a stage force-loses its WebGL context when it is
  // disposed, so a later load must never put its renderer on the same canvas.
  const canvasKey = useMemo(() => ++canvasCount, [source, format]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const given = typeof source === "string" ? undefined : source;
    const href = typeof source === "string" ? source : "";
    let cancelled = false;
    const controller = new AbortController();
    let parsed: ParsedModel | null = null;
    const fail = (failure: ModelFailure) => { if (!cancelled) hostCalls.current.onFailed(failure); };
    void (async () => {
      let data = given;
      if (!data) {
        const response = await fetch(href, { signal: controller.signal, cache: "no-store" }).catch(() => null);
        if (!response?.ok) return fail({ code: "fetch_failed" });
        data = await response.arrayBuffer().catch(() => undefined);
        if (!data) return fail({ code: "fetch_failed" });
      }
      if (cancelled) return;
      hostCalls.current.onBytes?.(data);
      try {
        // The Worker is stopped with the view; `data` is copied in, not moved,
        // because the host keeps it (`onBytes` above hands it on for the offline save).
        parsed = await parseModel(data, format, { host: "phone", signal: controller.signal });
        // Closed while it parsed: the cleanup ran before there was a model to free.
        if (cancelled) { parsed.dispose(); parsed = null; return; }
        const next = new ModelStage(element, {
          colors: COLORS,
          maxTriangles: modelTriangleCap("phone"),
          touch: true,
          onMeasure: (reading) => setPicks({ points: reading.points, distance: reading.distance }),
          onError: (error) => fail(failureOf(error)),
        });
        stage.current = next;
        // `show` owns the model from here, also when it throws.
        const shown = parsed;
        parsed = null;
        setStats(next.show(shown));
        setMode(next.mode);
        setUp(next.upAxis);
        next.setActive(!document.hidden);
        hostCalls.current.onShooter?.(shooterOf(next, () => element.parentElement?.getBoundingClientRect(), (view) => {
          // The bar follows a stored view applied from outside.
          setMode(view.mode);
          setUp(view.up);
          setCutOn(view.cut !== null);
          if (view.cut) setCut(view.cut);
        }));
        hostCalls.current.onReady();
      } catch (error) {
        fail(failureOf(error));
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
      // A model parsed but never shown (closed in between) is ours to free.
      parsed?.dispose();
      if (stage.current) hostCalls.current.onShooter?.(null);
      stage.current?.dispose();
      stage.current = null;
    };
  }, [source, format]);

  // Mark up over the stage: its view is frozen, orbit and picks off, and the
  // sheets of this bar are put away.
  useEffect(() => {
    stage.current?.setInteractive(!paused);
    if (!paused) return;
    setCutOpen(false);
    if (measuring) { stage.current?.setMeasuring(false); setMeasuring(false); setPicks({ points: 0, distance: null }); }
    // `measuring` is read once, as Mark up opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, stats]);

  // A hidden PWA draws nothing; showing it again catches up.
  useEffect(() => {
    const onVisibility = () => stage.current?.setActive(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // A keyboard (an iPad's) clears a measurement with Escape, as the desktop does.
  useEffect(() => {
    if (!measuring) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) stage.current?.clearMeasure(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [measuring]);

  const nextMode = () => {
    const to = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
    stage.current?.setMode(to);
    setMode(to);
  };
  const flipUp = () => {
    const to = up === "z" ? "y" : "z";
    stage.current?.setUpAxis(to);
    setUp(to);
  };
  const applyCut = (next: CutState, on = true) => {
    setCut(next);
    setCutOn(on);
    stage.current?.setCut(on ? next : null);
  };
  const toggleMeasure = () => {
    const on = !measuring;
    stage.current?.setMeasuring(on);
    setMeasuring(on);
    if (!on) setPicks({ points: 0, distance: null });
  };

  const ready = stats !== null;
  return <div className="outbox-model">
    <div className="outbox-viewer-stage outbox-model-stage" onWheel={(event) => event.stopPropagation()}>
      {/* No pointer handler stops propagation here: OrbitControls keeps its
          move and up listeners on the document, and the app's swipes (Back, the
          drawer, the project wheel) already stand aside for the open viewer's
          `role="dialog"` / `.outbox-viewer`. */}
      <canvas key={canvasKey} ref={canvas} className="outbox-model-canvas" />
      {!ready && <p className="outbox-viewer-status" role="status">{t("mobile.outbox.loading")}</p>}
      {ready && <p className="outbox-model-info" title={format === "stl" ? t("modelView.stlUnits") : undefined}>
        {t("modelView.size", { x: formatLength(stats.size[0]), y: formatLength(stats.size[1]), z: formatLength(stats.size[2]) })}
        {" · "}{t("modelView.triangles", { count: stats.triangles.toLocaleString() })}
      </p>}
      {ready && measuring && <p className="outbox-model-measure" role="status">
        {picks.distance !== null
          ? <>{t("modelView.distance", { value: formatLength(picks.distance) })}
            <button className="outbox-action" onClick={() => stage.current?.clearMeasure()}>{t("modelView.measureClear")}</button></>
          : t("modelView.measureHintTouch")}
      </p>}
      {ready && cutOpen && <ModelCutSheet cut={cut} on={cutOn} onChange={applyCut} onClose={() => setCutOpen(false)} />}
    </div>
    <div className="outbox-model-bar" role="toolbar" aria-label={t("viewerLabel.model")}>
      <button className="outbox-action" disabled={!ready} onClick={() => stage.current?.fit()}>{t("modelView.fit")}</button>
      <button className="outbox-action" disabled={!ready} onClick={nextMode}>{t(`modelView.mode.${mode}`)}</button>
      <button className="outbox-action" disabled={!ready} onClick={flipUp}>{t("modelView.up", { axis: up.toUpperCase() })}</button>
      <button className="outbox-action" disabled={!ready} aria-pressed={cutOn} aria-expanded={cutOpen} onClick={() => setCutOpen((open) => !open)}>{t("modelView.cut")}</button>
      <button className="outbox-action" disabled={!ready} aria-pressed={measuring} onClick={toggleMeasure}>{t("modelView.measure")}</button>
    </div>
  </div>;
}

/** Cut's small sheet, over the foot of the stage: axis, slider across the
 * bounding box, Flip and Off. Not modal and with no backdrop, so the model
 * stays in view and turns while the slider moves; it is the stage's own box,
 * so the iPad's `paned` layout needs nothing special. */
function ModelCutSheet({ cut, on, onChange, onClose }: {
  cut: CutState;
  on: boolean;
  onChange: (next: CutState, on?: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  useBackLayer(onClose);
  return <section className="option-sheet outbox-model-cut" role="dialog" aria-label={t("modelView.cut")}>
    <header>
      <button className="sheet-close" onClick={onClose} aria-label={t("common.close")}><CloseIcon size="1em" /></button>
      <h2>{t("modelView.cut")}</h2>
      <span className="sheet-close" aria-hidden="true" />
    </header>
    <div className="outbox-model-cut-row" role="group" aria-label={t("modelView.cut")}>
      {AXES.map((axis) => <button key={axis} className="outbox-action" aria-pressed={on && cut.axis === axis}
        aria-label={t("modelView.cutAxis", { axis: axis.toUpperCase() })} onClick={() => onChange({ ...cut, axis })}>{axis.toUpperCase()}</button>)}
      <button className="outbox-action" aria-pressed={cut.flip} disabled={!on} onClick={() => onChange({ ...cut, flip: !cut.flip })}>{t("modelView.cutFlip")}</button>
      <button className="outbox-action" disabled={!on} onClick={() => onChange(cut, false)}>{t("modelView.cutOff")}</button>
    </div>
    <input type="range" min={0} max={1} step={0.005} value={cut.at} aria-label={t("modelView.cutAxis", { axis: cut.axis.toUpperCase() })}
      onChange={(event) => onChange({ ...cut, at: Number(event.currentTarget.value) })} />
  </section>;
}
