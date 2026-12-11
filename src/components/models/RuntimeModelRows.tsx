import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { LocalRuntimeInfo, LocalRuntimeProbe, RuntimeAnswer, RuntimeModel } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import { formatBytes } from "../../lib/formatBytes";
import { usePaneVisible } from "../../lib/files/fileAccess";
import {
  errorKey,
  kindLabelKey,
  knownOf,
  listRuntimeModels,
  phaseOfError,
  probeLocalRuntime,
  runtimeErrorDetail,
  type RuntimePhase,
} from "../../lib/agents/localRuntimes";
import { UntestedTag } from "../common/UntestedTag";
import { useRuntimeLoadControls } from "./RuntimeLoadControls";
import { useRuntimeOpenWith } from "./RuntimeOpenWith";
import { hostStateSentence } from "./RuntimeHostStatus";
import { SpeedChip, useModelSpeedsOnShow } from "./ModelSpeed";

/**
 * The model rows of a saved local-model runtime besides Ollama
 * (`docs/local_runtimes_plan.md`), drawn twice from one place: inside the header
 * dropdown's runtime block (`RuntimeModelsBlock`, layout `menu`) and inside the
 * runtime's Models-view tab (`RuntimePanel`, layout `panel`).
 *
 * A row shows the model and what the listing says about it. The per-row verbs
 * go in `renderActions`, called with the model and its residency: Load / Unload
 * (`useRuntimeLoadControls`) and "Open with …" (`useRuntimeOpenWith`) are put
 * there by the block and the panel, so both surfaces get each in one place.
 */

type TFn = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** The runtime's name in the UI: its label, else its kind's name, else "unsupported". */
export function runtimeLabel(runtime: LocalRuntimeInfo, t: TFn): string {
  if (runtime.label) return runtime.label;
  const key = kindLabelKey(runtime.kind);
  return key ? t(key) : t("localRuntime.kind.unknown");
}

/** Everything a surface needs to draw one runtime, read on demand. */
export interface RuntimeSnapshot {
  phase: RuntimePhase;
  /** The listed models; empty unless `phase` is `up`. */
  models: RuntimeModel[];
  /** Ids loaded in memory, or null when the runtime cannot say (`residentWhy`). */
  resident: string[] | null;
  residentWhy: string | null;
  /** Whether a model can be loaded and unloaded from here, or why not; null before it was read. */
  load: RuntimeAnswer<null> | null;
  /** The ids Delete works on, or why the runtime has none; null before it was read. */
  removable: RuntimeAnswer<string[]> | null;
  /** The probe (the panel asks for it, the dropdown does not). */
  probe: LocalRuntimeProbe | null;
  /** The backend error that put the runtime out of `up`. */
  error: unknown;
  reading: boolean;
  refresh: () => void;
}

/**
 * Reads one runtime when `active` turns on (the dropdown opening, the tab being
 * shown) and on `refresh()` — never on a timer. A runtime whose status is not
 * `ok` (an unsupported kind, an invalid record) is never dialled, nor is a
 * runtime on a connected machine whose `host.state` is not `ok` (`down`).
 */
export function useRuntimeSnapshot(runtime: LocalRuntimeInfo, active: boolean, withProbe: boolean): RuntimeSnapshot {
  const paneVisible = usePaneVisible();
  const on = active && paneVisible;
  // A runtime on a connected machine is read only over an open tunnel: a
  // surface opening never opens one (the state says why it is not up).
  const hostDown = !!runtime.host && runtime.host.state !== "ok";
  const dialable = runtime.status === "ok" && !hostDown;
  const [state, setState] = useState<Omit<RuntimeSnapshot, "refresh">>({
    phase: "loading",
    models: [],
    resident: null,
    residentWhy: null,
    load: null,
    removable: null,
    probe: null,
    error: null,
    reading: false,
  });
  const seq = useRef(0);
  const id = runtime.id;

  const read = useCallback(() => {
    const mine = ++seq.current;
    setState((s) => ({ ...s, reading: true }));
    const listed = listRuntimeModels(id);
    const probed = withProbe ? probeLocalRuntime(id) : Promise.resolve(null);
    // The probe never decides the phase: a runtime that lists models is up
    // even when the probe could not identify it.
    const probeResult = probed.catch(() => null);
    void Promise.all([listed.then((v) => ({ v }), (e: unknown) => ({ e })), probeResult]).then(([answer, probe]) => {
      if (mine !== seq.current) return;
      if ("e" in answer) {
        setState({
          phase: phaseOfError(answer.e),
          models: [],
          resident: null,
          residentWhy: null,
          load: null,
          removable: null,
          probe,
          error: answer.e,
          reading: false,
        });
        return;
      }
      const list = answer.v;
      const models = knownOf(list.models) ?? [];
      const resident = knownOf(list.resident);
      setState({
        phase: "up",
        models,
        resident,
        residentWhy: list.resident.state === "unsupported" ? list.resident.value : null,
        load: list.load ?? null,
        removable: list.removable ?? null,
        probe,
        error: null,
        reading: false,
      });
    });
  }, [id, withProbe]);

  useEffect(() => {
    if (!on || !dialable) return;
    read();
    return () => {
      // An answer that lands after the surface closed (or the runtime changed) is dropped.
      seq.current += 1;
    };
  }, [on, dialable, read]);

  const phase: RuntimePhase = !dialable
    ? runtime.status === "unsupported_kind"
      ? "unsupported_kind"
      : runtime.status === "ok" && hostDown
        ? "down"
        : "invalid"
    : state.phase;
  return { ...state, phase, refresh: read };
}

/** A runtime's lamp: green up, red down, amber refused or failing, grey otherwise. */
export function RuntimeLamp({ phase }: { phase: RuntimePhase }) {
  const tone =
    phase === "up" ? "" : phase === "down" ? " is-down" : phase === "refused" || phase === "error" ? " is-warn" : " is-unknown";
  return <span className={`local-model-lamp${tone}`} data-phase={phase} aria-hidden="true" />;
}

/** The one-line wording of why a runtime is not `up` (never empty for those phases). */
export function phaseSentence(snap: Pick<RuntimeSnapshot, "phase" | "error">, runtime: LocalRuntimeInfo, t: TFn): string {
  switch (snap.phase) {
    case "loading":
      return t("common.loading");
    case "up":
      return "";
    case "down":
      return t("localRuntime.notRunning");
    case "unsupported_kind":
      return t("localRuntime.unsupportedKind", { kind: runtime.kind });
    case "invalid": {
      const key = errorKey(runtime.problem ?? "");
      return key ? t(key) : t("localRuntime.invalid");
    }
    default: {
      const key = errorKey(snap.error);
      return key ? t(key) : t("localRuntime.err.unknown");
    }
  }
}

/** The backend's English detail behind a failure, for a tooltip. */
export function phaseDetail(snap: Pick<RuntimeSnapshot, "phase" | "error">, runtime: LocalRuntimeInfo): string | undefined {
  if (snap.phase === "invalid") return runtimeErrorDetail(runtime.problem ?? "") ?? undefined;
  if (snap.phase === "refused" || snap.phase === "error") return runtimeErrorDetail(snap.error) ?? undefined;
  return undefined;
}

/** The "not verified local" caution of the generic kind (plan, Security notes). */
export function NotVerifiedLocal({ kind }: { kind: string }) {
  const t = useT();
  if (kind !== "openai_compat") return null;
  return (
    <span className="local-model-chip runtime-unverified" title={t("localRuntime.notVerifiedLocalTitle")}>
      {t("localRuntime.notVerifiedLocal")}
    </span>
  );
}

/** What a row's verbs are told: the model, and whether it is in memory (null: the runtime does not say). */
export type RuntimeRowActions = (model: RuntimeModel, resident: boolean | null) => ReactNode;

export function RuntimeModelRow({
  model,
  resident,
  layout,
  renderActions,
  runtimeId,
}: {
  model: RuntimeModel;
  resident: boolean | null;
  layout: "menu" | "panel";
  renderActions?: RuntimeRowActions;
  /** The runtime the row's model is on: its speed-test result shows as a chip. */
  runtimeId?: string;
}) {
  const t = useT();
  const actions = renderActions?.(model, resident);
  return (
    <div className={layout === "menu" ? "local-model-load-row runtime-model-row" : "settings-card-row runtime-model-row"}>
      <div className="local-model-load-name-line">
        {resident === true && <span className="local-model-lamp" aria-hidden="true" />}
        <span className="local-model-loaded-name" title={model.id}>
          {model.id}
        </span>
        <span className="local-model-load-facts">
          {model.size !== null && model.size > 0 && (
            <span className="local-model-chip" title={t("localModel.diskSizeTitle", { size: formatBytes(model.size) })}>
              {formatBytes(model.size)}
            </span>
          )}
          {model.contextLength !== null && model.contextLength > 0 && (
            <span className="local-model-chip" title={t("localRuntime.contextTitle", { n: model.contextLength })}>
              {t("localRuntime.contextChip", { n: model.contextLength })}
            </span>
          )}
          {runtimeId && <SpeedChip model={model.id} runtimeId={runtimeId} className="local-model-chip" />}
        </span>
      </div>
      {actions && (
        <div className="local-model-load-line">
          <div className="local-model-row-actions">{actions}</div>
        </div>
      )}
    </div>
  );
}

/**
 * The runtime's models: Running and On disk where the runtime reports which are
 * in memory, one list where it does not. The empty Running list says so, as
 * Ollama's does.
 */
export function RuntimeModelRows({
  models,
  resident,
  layout,
  renderActions,
  runtimeId,
}: {
  models: RuntimeModel[];
  resident: string[] | null;
  layout: "menu" | "panel";
  renderActions?: RuntimeRowActions;
  /** The runtime the models are on, for their speed chips. */
  runtimeId?: string;
}) {
  const t = useT();
  const row = (m: RuntimeModel, isResident: boolean | null) => (
    <RuntimeModelRow
      key={m.id}
      model={m}
      resident={isResident}
      layout={layout}
      renderActions={renderActions}
      runtimeId={runtimeId}
    />
  );
  const heading = (label: string) =>
    layout === "menu" ? (
      <div className="tab-new-menu-group-label is-sub">{label}</div>
    ) : (
      <div className="settings-subheader">{label}</div>
    );
  const hint = (text: string) => (layout === "menu" ? <div className="tab-new-menu-hint">{text}</div> : <p className="settings-help">{text}</p>);
  if (models.length === 0) return hint(t("localRuntime.noModels"));
  if (resident === null) return <>{models.map((m) => row(m, null))}</>;
  const loaded = new Set(resident);
  const running = models.filter((m) => loaded.has(m.id));
  const disk = models.filter((m) => !loaded.has(m.id));
  return (
    <>
      {heading(t("localModel.runningGroup"))}
      {running.length === 0 ? hint(t("ollama.noModelLoaded")) : running.map((m) => row(m, true))}
      {disk.length > 0 && heading(t("localModel.onDiskGroup"))}
      {disk.map((m) => row(m, false))}
    </>
  );
}

/**
 * A runtime's block in the dropdown's Local Models section, the sibling of
 * Ollama's: a provider label with a lamp, a door into the runtime's Models-view
 * tab, then its models. A runtime that is down keeps its block with a "not
 * running" line — it is never hidden. Read only while `active` (the dropdown
 * open), once per opening.
 */
export function RuntimeModelsBlock({
  runtime,
  active,
  onManage,
  renderActions,
}: {
  runtime: LocalRuntimeInfo;
  active: boolean;
  onManage: () => void;
  renderActions?: RuntimeRowActions;
}) {
  const t = useT();
  const snap = useRuntimeSnapshot(runtime, active, false);
  useModelSpeedsOnShow(active);
  const label = runtimeLabel(runtime, t);
  const openWith = useRuntimeOpenWith(runtime, snap, "menu", label, renderActions);
  const actions = useRuntimeLoadControls(runtime, snap, "menu", openWith);
  // A runtime on a connected machine whose tunnel is not up: the dropdown never
  // opens one, so it says "Not connected" (or why not, when the machine or the
  // server is the reason) beside the Manage door.
  const host = runtime.host && runtime.host.state !== "ok" ? runtime.host : null;
  const sentence = host
    ? host.state === "tunnel_down"
      ? t("localRuntime.hostBlock.notConnected")
      : hostStateSentence(host, t)
    : phaseSentence(snap, runtime, t);
  return (
    <div className="local-model-provider" data-runtime={runtime.id}>
      <div className="tab-new-menu-group-label local-model-provider-label">
        <RuntimeLamp phase={snap.phase} />
        <span>{label}</span>
        <NotVerifiedLocal kind={runtime.kind} />
      </div>
      <button type="button" className="tab-new-menu-item" onClick={onManage}>
        {t("localRuntime.manage", { label })} <UntestedTag id="localRuntime.block" />
      </button>
      {snap.phase === "up" ? (
        <RuntimeModelRows
          models={snap.models}
          resident={snap.resident}
          layout="menu"
          renderActions={actions}
          runtimeId={runtime.id}
        />
      ) : (
        <div className="tab-new-menu-hint" title={phaseDetail(snap, runtime)} data-host-block={host ? host.state : undefined}>
          {sentence}
          {host && <UntestedTag id="localRuntime.hostBlock" />}
        </div>
      )}
    </div>
  );
}
