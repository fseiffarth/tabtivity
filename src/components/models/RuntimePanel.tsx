import { useCallback, useEffect, useState } from "react";
import type { LocalRuntimeInfo } from "../../types";
import { useT } from "../../lib/i18n";
import { DOWNLOAD_KINDS, clearRuntimeKey, errorKey, kindLabelKey, knownOf, runtimeErrorCode, runtimeErrorDetail, whyKey } from "../../lib/agents/localRuntimes";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { UntestedTag } from "../common/UntestedTag";
import { useRuntimeLoadControls } from "./RuntimeLoadControls";
import { RuntimeDownloadRow, RuntimeProcessRows, useRuntimeDelete, useRuntimeProcess } from "./RuntimeManage";
import { useRuntimeOpenWith } from "./RuntimeOpenWith";
import { SpeedTestButton, useModelSpeedsOnShow } from "./ModelSpeed";
import { useDialogs } from "../common/PromptDialogs";
import { RuntimeKeyField } from "./RuntimeHostControls";
import { RuntimeParallelRow } from "./RuntimeParallelRow";
import { RuntimeHostStatus } from "./RuntimeHostStatus";
import {
  NotVerifiedLocal,
  RuntimeLamp,
  RuntimeModelRows,
  phaseDetail,
  phaseSentence,
  runtimeLabel,
  useRuntimeSnapshot,
  type RuntimeRowActions,
} from "./RuntimeModelRows";

/**
 * A saved runtime's tab in the Models view (plan, U3b): a status line (kind,
 * address, whether it answers, the engine and its version) with Remove, then
 * its model rows. On the shared settings card; `RuntimeModelRows` draws the rows
 * the header dropdown's block draws too. Read only while `active` — the tab
 * shown, the pane visible — on arrival and on Refresh, never on a timer.
 *
 * A runtime of a kind this build does not know is shown as such and never
 * dialled; Remove is still offered, so the entry can be dropped.
 *
 * A runtime on a connected machine (`runtime.host`) shows where it is instead
 * of an address, and its state line with that state's action
 * (`RuntimeHostStatus`); it is read only over an open tunnel. Nothing that
 * starts, installs, updates or deletes on the machine is offered.
 *
 * An oMLX on this computer (`runtime.hasKey` present) has the key field too:
 * its app asks for a key when it is set up, and reads nothing without it.
 */
export function RuntimePanel({
  runtime,
  active,
  onRemoved,
  renderActions,
}: {
  runtime: LocalRuntimeInfo;
  active: boolean;
  /** Called after the runtime is removed (the view leaves its tab). */
  onRemoved: () => void;
  renderActions?: RuntimeRowActions;
}) {
  const t = useT();
  const { confirmAction, dialogs } = useDialogs();
  const remove = useLocalRuntimesStore((s) => s.remove);
  const snap = useRuntimeSnapshot(runtime, active, true);
  const label = runtimeLabel(runtime, t);
  useModelSpeedsOnShow(active);
  const runtimeId = runtime.id;
  // Test speed sits after the caller's verbs, on every row: a runtime loads
  // the model for the test where it can (LM Studio, llama-server's router).
  const withSpeed = useCallback<RuntimeRowActions>(
    (model, resident) => (
      <>
        {renderActions?.(model, resident)}
        <SpeedTestButton model={model.id} runtimeId={runtimeId} className="settings-btn sm" />
      </>
    ),
    [renderActions, runtimeId],
  );
  const openWith = useRuntimeOpenWith(runtime, snap, "panel", label, withSpeed);
  const deleteActions = useRuntimeDelete(runtime, snap.removable, snap.refresh, confirmAction, openWith);
  const actions = useRuntimeLoadControls(runtime, snap, "panel", deleteActions);
  const process = useRuntimeProcess(runtime, active, snap.refresh);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const host = runtime.host;
  // A llama.cpp server gets the number from the app's start, so one the app cannot start has no row.
  const takesParallel =
    runtime.parallel !== undefined &&
    (runtime.kind !== "llama_server" || process.state?.owned === true || process.state?.start.state === "known");
  const refreshHosts = useLocalRuntimesStore((s) => s.refreshHosts);
  const refreshRuntimes = useLocalRuntimesStore((s) => s.refresh);
  // The machine's row (for its Connect action), read while the tab is shown.
  const isHost = !!host;
  useEffect(() => {
    if (active && isHost) void refreshHosts();
  }, [active, isHost, refreshHosts]);

  const kindKey = kindLabelKey(runtime.kind);
  const engine = knownOf(snap.probe?.engine);
  const engineWhy = snap.probe?.engine.state === "unsupported" ? snap.probe.engine.value : null;
  const probedCount = knownOf(snap.probe?.modelCount);
  const sentence = phaseSentence(snap, runtime, t);
  const stateText =
    snap.phase === "up"
      ? t("localRuntime.status.up")
      : snap.phase === "loading"
        ? t("localRuntime.status.checking")
        : sentence;

  const showError = (err: unknown) => {
    const key = errorKey(err);
    setRemoveError(key ? t(key) : (runtimeErrorDetail(err) ?? runtimeErrorCode(err)));
  };

  const removeKey = async () => {
    setRemoving(true);
    setRemoveError(null);
    try {
      await clearRuntimeKey(runtime.id);
      await refreshRuntimes();
      snap.refresh();
    } catch (err) {
      showError(err);
    } finally {
      setRemoving(false);
    }
  };

  const doRemove = async () => {
    const ok = await confirmAction({
      title: t("localRuntime.removeTitle", { label }),
      body: t("localRuntime.removeBody"),
      confirmLabel: t("localRuntime.remove"),
      danger: true,
    });
    if (!ok) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      await remove(runtime.id);
      onRemoved();
    } catch (err) {
      showError(err);
      setRemoving(false);
    }
  };

  return (
    <div className="dialog-scroll runtime-panel" data-runtime={runtime.id}>
      <div className="settings-card runtime-status-card">
        <div className="settings-card-row runtime-status-line">
          <RuntimeLamp phase={snap.phase} />
          <strong className="runtime-name">{label}</strong>
          <span className="local-model-chip">{kindKey ? t(kindKey) : t("localRuntime.kind.unknown")}</span>
          <NotVerifiedLocal kind={runtime.kind} />
          {runtime.remote && (
            <span className="local-model-chip" title={t("localRuntime.remoteTitle")}>
              {t("localRuntime.remote")}
            </span>
          )}
          <UntestedTag id="localRuntime.panel" />
        </div>
        {host ? (
          <>
            <div className="settings-card-row">
              <span>{t("localRuntime.host.label")}</span>
              <span>{t("localRuntime.host.where", { machine: host.label, port: host.remotePort })}</span>
            </div>
            <RuntimeHostStatus runtime={runtime} onUp={snap.refresh} />
          </>
        ) : (
          <>
            <div className="settings-card-row">
              <span>{t("localRuntime.address")}</span>
              <code className="runtime-address">{runtime.baseUrl ?? t("localRuntime.noAddress")}</code>
            </div>
            <div className="settings-card-row">
              <span>{t("localRuntime.state")}</span>
              <span title={phaseDetail(snap, runtime)} role="status">
                {stateText}
              </span>
            </div>
            <RuntimeProcessRows runtime={runtime} snap={snap} process={process} label={label} />
            {takesParallel && <RuntimeParallelRow runtime={runtime} onSaved={snap.refresh} />}
            {runtime.hasKey !== undefined && (
              <div className="settings-card-row runtime-host-key-row">
                <RuntimeKeyField runtime={runtime} onAnswer={snap.refresh} />
                {runtime.hasKey && (
                  <button type="button" className="btn-quiet" disabled={removing} onClick={() => void removeKey()}>
                    {t("localRuntime.host.keyRemove")}
                  </button>
                )}
              </div>
            )}
            {runtime.kind === "omlx" && (
              <p className="settings-help">{t(runtime.hasKey === undefined ? "localRuntime.omlx.remoteHelp" : "localRuntime.omlx.help")}</p>
            )}
          </>
        )}
        {snap.phase === "up" && snap.probe && (
          <div className="settings-card-row">
            <span>{t("localRuntime.engine")}</span>
            <span>
              {engine
                ? engine.version
                  ? t("localRuntime.engineVersion", { engine: engine.engine, version: engine.version })
                  : engine.engine
                : engineWhy && whyKey(engineWhy)
                  ? t(whyKey(engineWhy)!)
                  : t("localRuntime.why.engine_unidentified")}
              {probedCount !== null && <> · {t("localRuntime.modelCount", { count: probedCount })}</>}
            </span>
          </div>
        )}
        {snap.phase === "up" && snap.resident === null && snap.residentWhy && whyKey(snap.residentWhy) && (
          <p className="settings-help">{t(whyKey(snap.residentWhy)!)}</p>
        )}
        {host ? (
          <p className="settings-help">{t("localRuntime.host.disclosure", { machine: host.label })}</p>
        ) : (
          runtime.kind === "openai_compat" && <p className="settings-help">{t("localRuntime.notVerifiedLocalTitle")}</p>
        )}
        {removeError && (
          <p className="project-dialog-error" role="alert">
            {removeError}
          </p>
        )}
        <div className="settings-card-row runtime-actions">
          {runtime.status === "ok" && (!host || host.state === "ok") && (
            <button type="button" className="settings-btn sm" disabled={snap.reading} onClick={snap.refresh}>
              {snap.reading ? "..." : t("ollama.refresh")}
            </button>
          )}
          <button type="button" className="btn-quiet is-danger" disabled={removing} onClick={() => void doRemove()}>
            {t("localRuntime.remove")}
          </button>
        </div>
      </div>
      {snap.phase === "up" && (
        <div className="settings-card runtime-models-card">
          {DOWNLOAD_KINDS.includes(runtime.kind) && !host && <RuntimeDownloadRow runtime={runtime} refresh={snap.refresh} />}
          <RuntimeModelRows
            models={snap.models}
            resident={snap.resident}
            layout="panel"
            renderActions={actions}
            runtimeId={runtime.id}
          />
          {runtime.kind !== "openai_compat" && snap.removable?.state === "unsupported" && whyKey(snap.removable.value) && (
            <p className="settings-help">{t(whyKey(snap.removable.value)!)}</p>
          )}
        </div>
      )}
      {dialogs}
    </div>
  );
}
