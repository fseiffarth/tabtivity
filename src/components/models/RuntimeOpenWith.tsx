import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { LocalRuntimeInfo, RuntimeModel } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import { listLocalDrivers, type LocalDriverInfo } from "../../lib/agents/localDrivers";
import { driverReasonKey, errorKey, rootExcludedEntry, runtimeErrorCode, runtimeErrorDetail } from "../../lib/agents/localRuntimes";
import { hostDriverRows, hostMatchOf, openModelOnHost, openModelOnRuntime, projectHostRuntimes } from "../../lib/agents/runtimeOpen";
import type { ProjectHostRuntime } from "../../lib/agents/localRuntimes";
import { isHostModelDriver } from "../../lib/agents/localTabSpec";
import { isLocalModelsOnly, runtimeModelsOffered } from "../../lib/projects/localModelsOnly";
import { ROOT_SCOPE } from "../../lib/terminal/ptyId";
import { useModelsOverlayStore } from "../../stores/modelsOverlay";
import { useProjectsStore } from "../../stores/projects";
import { useSettingsStore } from "../../stores/settings";
import { useTabsStore } from "../../stores/tabs";
import { ContextMenuPortal } from "../common/ContextMenuPortal";
import { UntestedTag } from "../common/UntestedTag";
import type { RuntimeRowActions, RuntimeSnapshot } from "./RuntimeModelRows";

/**
 * "Open with …" on a runtime model row (`docs/local_runtimes_plan.md`, U4):
 * the one way a model of a runtime other than Ollama becomes a tab. A fly-out
 * on the shared menu frame lists the coding agents (`list_local_drivers` for
 * this runtime and model, read when it opens and never on a timer) with the
 * ones that cannot drive it shown disabled beside their reason; a pick opens
 * the tab in the window's current scope (`lib/agents/runtimeOpen`).
 *
 * The fly-out is withheld, with its reason on the button, where the scope does
 * not take the model: a Local models only project (Ollama only for now, U2) and
 * the root console when the model is switched off there (`root_excluded_models`,
 * entry `<runtimeId>/<model>`). The switch is the Root chip of the panel's rows.
 * Nothing here starts a runtime: a runtime that is down has no rows to open from.
 *
 * A runtime on a connected machine, opened from a remote project whose host is
 * that machine, lists "<agent> on <machine>" first (part 2 step 2c, U4): the
 * agent runs there on the server there, nothing is forwarded and nothing asks.
 * The start from here follows. Every agent shows here, installed or not (U20
 * hides the ones not installed in the + menu only).
 */

type TFn = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** The sentence for a driver row's reason code, in `agent`'s and `model`'s names. */
function reasonText(t: TFn, code: string, agent: string, model: string): string {
  const key = driverReasonKey(code);
  return key ? t(key, { agent, model }) : code;
}

/** One open attempt's refusal, worded (`local_runtime_*` codes) with the backend's detail kept for a tooltip. */
function refusal(t: TFn, err: unknown): { text: string; detail?: string } {
  const key = errorKey(err);
  return { text: key ? t(key) : runtimeErrorCode(err), detail: runtimeErrorDetail(err) ?? undefined };
}

function OpenWith({
  runtime,
  label,
  model,
  resident,
  load,
  layout,
}: {
  runtime: LocalRuntimeInfo;
  label: string;
  model: RuntimeModel;
  resident: boolean | null;
  load: RuntimeSnapshot["load"];
  layout: "menu" | "panel";
}) {
  const t = useT();
  const scope = useTabsStore((s) => s.scope);
  const locked = useProjectsStore((s) => isLocalModelsOnly(s.projects.find((p) => p.id === scope)));
  const rootOff = useSettingsStore(
    (s) => scope === ROOT_SCOPE && !!s.settings?.root_excluded_models?.includes(rootExcludedEntry(runtime.id, model.id)),
  );
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [drivers, setDrivers] = useState<LocalDriverInfo[] | null>(null);
  const [onHosts, setOnHosts] = useState<ProjectHostRuntime[]>([]);
  const [listFailed, setListFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; detail?: string } | null>(null);
  const alive = useRef(true);
  const read = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const withheld = !runtimeModelsOffered(locked) ? t("localRuntime.open.locked") : rootOff ? t("localRuntime.open.rootOff", { model: model.id }) : null;

  const toggle = (e: MouseEvent<HTMLButtonElement>) => {
    if (anchor) {
      setAnchor(null);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    setAnchor({ x: r.left, y: r.bottom });
    setDrivers(null);
    setListFailed(false);
    setOnHosts([]);
    // Read now, on the opening: the answer depends on what is installed and on
    // what the runtime serves at this moment.
    const mine = ++read.current;
    listLocalDrivers(model.id, runtime.id)
      .then((rows) => {
        if (mine === read.current && alive.current) setDrivers(rows);
      })
      .catch(() => {
        if (mine === read.current && alive.current) setListFailed(true);
      });
    // Whether this window's project is on the runtime's machine (dials nothing).
    if (runtime.host) {
      void projectHostRuntimes(scope).then((rows) => {
        if (mine === read.current && alive.current) setOnHosts(rows);
      });
    }
  };

  const host = runtime.host ? hostMatchOf(onHosts, runtime.id) : null;

  const pickHost = (d: LocalDriverInfo, hostId: string) => {
    setAnchor(null);
    setFailed(null);
    if (!isHostModelDriver(d.id)) return;
    openModelOnHost({ scope, runtimeId: runtime.id, hostId, driver: d.id, driverLabel: d.label, model: model.id });
    useModelsOverlayStore.getState().close();
  };

  const pick = async (d: LocalDriverInfo) => {
    setAnchor(null);
    setBusy(true);
    setFailed(null);
    try {
      await openModelOnRuntime({
        scope,
        runtime: { id: runtime.id, label, resident, load },
        driver: d.id,
        driverLabel: d.label,
        model: model.id,
      });
      // The Models view covers the workspace: leave it so the tab is seen.
      useModelsOverlayStore.getState().close();
    } catch (err) {
      if (alive.current) setFailed(refusal(t, err));
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const className = layout === "panel" ? "settings-btn sm" : "local-model-role-chip";
  return (
    <>
      <button
        type="button"
        className={className}
        data-open-with={model.id}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        disabled={withheld !== null || busy}
        title={withheld ?? t("localRuntime.openWithTitle", { model: model.id })}
        onClick={toggle}
      >
        {busy ? t("localRuntime.open.opening") : t("localRuntime.openWith")}
      </button>
      <UntestedTag id="localRuntime.openWith" />
      {failed && (
        <span className="local-model-load-error" role="alert" title={failed.detail}>
          {failed.text}
        </span>
      )}
      {anchor && (
        <ContextMenuPortal x={anchor.x} y={anchor.y} keepBelow className="tab-new-menu runtime-open-menu" onClose={() => setAnchor(null)}>
          <div className="tab-new-menu-group-label">{t("localRuntime.openWithTitle", { model: model.id })}</div>
          {listFailed ? (
            <div className="tab-new-menu-hint">{t("localRuntime.open.listFailed")}</div>
          ) : drivers === null ? (
            <div className="tab-new-menu-hint">{t("localRuntime.open.checking")}</div>
          ) : (
            <>
              {host &&
                runtime.host &&
                hostDriverRows(drivers).map((d) => (
                  <DriverItem
                    key={`${d.id}@host`}
                    d={d}
                    model={model.id}
                    t={t}
                    label={t("localRuntime.onHost.row", { agent: d.label, machine: runtime.host?.label ?? "" })}
                    onHost
                    onPick={() => pickHost(d, host.hostId)}
                  />
                ))}
              {drivers.map((d) => (
                <DriverItem
                  key={d.id}
                  d={d}
                  model={model.id}
                  t={t}
                  label={host ? t("localRuntime.onHost.here", { agent: d.label }) : d.label}
                  onPick={() => void pick(d)}
                />
              ))}
            </>
          )}
        </ContextMenuPortal>
      )}
    </>
  );
}

function DriverItem({
  d,
  model,
  t,
  label,
  onHost = false,
  onPick,
}: {
  d: LocalDriverInfo;
  model: string;
  t: TFn;
  label: string;
  onHost?: boolean;
  onPick: () => void;
}) {
  const why = !d.available ? reasonText(t, d.reason ?? "", d.label, model) : null;
  return (
    <>
      <button
        type="button"
        role="menuitem"
        className="tab-new-menu-item"
        data-driver={d.id}
        data-on-host={onHost ? "" : undefined}
        disabled={!d.available}
        title={why ?? undefined}
        onClick={onPick}
      >
        {label}
        {onHost && <UntestedTag id="localRuntime.onHost" />}
      </button>
      {why && <div className="tab-new-menu-hint">{why}</div>}
      {d.available && d.heavy_harness && <div className="tab-new-menu-hint">{t("newTabMenu.localDriverHeavyHarness", { agent: d.label })}</div>}
    </>
  );
}

/** The panel's per-row switch for the root console (`localModel.rootChip`'s sibling for Ollama's rows). */
function RootSwitch({ runtime, model }: { runtime: LocalRuntimeInfo; model: RuntimeModel }) {
  const t = useT();
  const entry = rootExcludedEntry(runtime.id, model.id);
  const off = useSettingsStore((s) => !!s.settings?.root_excluded_models?.includes(entry));
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const toggle = () => {
    // Against the list as it is when the click lands, never a render's copy.
    const now = useSettingsStore.getState().settings?.root_excluded_models ?? [];
    void updateSettings({ root_excluded_models: now.includes(entry) ? now.filter((m) => m !== entry) : [...now, entry] }).catch(() => {});
  };
  return (
    <button
      type="button"
      className={`local-model-role-chip${off ? "" : " on"}`}
      data-root-switch={model.id}
      aria-pressed={!off}
      title={t(off ? "localModel.setRootModelTitle" : "localModel.isRootModelTitle", { name: model.id })}
      onClick={toggle}
    >
      {t("localModel.rootChip")}
    </button>
  );
}

/**
 * The `renderActions` of a runtime's rows with "Open with …" (and, in the panel,
 * the Root switch) in front of `extra`. `label` is the runtime's name
 * (`runtimeLabel`), which the opened tab carries.
 */
export function useRuntimeOpenWith(
  runtime: LocalRuntimeInfo,
  snap: Pick<RuntimeSnapshot, "load">,
  layout: "menu" | "panel",
  label: string,
  extra?: RuntimeRowActions,
): RuntimeRowActions {
  return (model: RuntimeModel, resident: boolean | null): ReactNode => (
    <>
      <OpenWith runtime={runtime} label={label} model={model} resident={resident} load={snap.load} layout={layout} />
      {layout === "panel" && <RootSwitch runtime={runtime} model={model} />}
      {extra?.(model, resident)}
    </>
  );
}
