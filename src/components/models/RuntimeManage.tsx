import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { LocalRuntimeInfo, LocalRuntimeKind, RuntimeAnswer, RuntimeInstallEvent, RuntimeInstallOffer, RuntimeModel, RuntimeProcessState, RuntimePullEvent, RuntimeUpdateOffer } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import { formatBytes } from "../../lib/formatBytes";
import { usePaneVisible } from "../../lib/files/fileAccess";
import { useTauriListener } from "../../hooks/useTauriListener";
import {
  deleteRuntimeModel,
  errorKey,
  installLocalRuntime,
  isKnownKind,
  kindLabelKey,
  listenRuntimeInstall,
  listenRuntimePull,
  localRuntimeInstallOffer,
  localRuntimeInstalledVersion,
  localRuntimeProcess,
  pullRuntimeModel,
  runtimeErrorCode,
  runtimeErrorDetail,
  startLocalRuntime,
  stopLocalRuntime,
  localRuntimeUpdateOffer,
  updateLocalRuntime,
  whyKey,
} from "../../lib/agents/localRuntimes";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { UntestedTag } from "../common/UntestedTag";
import type { useDialogs } from "../common/PromptDialogs";
import type { RuntimeRowActions, RuntimeSnapshot } from "./RuntimeModelRows";

/**
 * What a saved runtime's tab adds beyond reading it (`docs/local_runtimes_plan.md`,
 * Phase 4): **Start / Stop** for a runtime this app brought up itself, an
 * **install** offer when it has no copy of its own (installed by the backend in the
 * install sandbox, never typed into a tab; a copy the user installed is connect-only), a **download** field with
 * progress, and **Delete** on the rows the runtime can remove. Each is an
 * awaited backend command; the models are read again after every one (a failed
 * one too: the list is the truth). The backend decides what is possible and
 * says why not — a disabled control carries that reason, it is never hidden
 * without one.
 */

type TFn = (key: TranslationKey, params?: Record<string, string | number>) => string;
type ConfirmAction = ReturnType<typeof useDialogs>["confirmAction"];

/** Whether the app can start, stop, install or download for this kind at all.
 *  Never for a runtime on a connected machine: nothing is started, installed or
 *  deleted on another machine from here. */
function managed(runtime: LocalRuntimeInfo): runtime is LocalRuntimeInfo & { kind: LocalRuntimeKind } {
  return runtime.status === "ok" && !runtime.host && isKnownKind(runtime.kind) && runtime.kind !== "openai_compat";
}

/** The words for a failed command: its code's wording, its English detail as a tooltip. */
function failureOf(err: unknown, t: TFn): { text: string; detail?: string } {
  const key = errorKey(err);
  return { text: key ? t(key) : runtimeErrorCode(err), detail: runtimeErrorDetail(err) ?? undefined };
}

/** The words for an unsupported answer. */
function whyText(code: string, t: TFn): string {
  const key = whyKey(code);
  return key ? t(key) : code;
}

export interface RuntimeProcessApi {
  /** What the backend says about starting; null before it was read or for an unmanaged kind. */
  state: RuntimeProcessState | null;
  /** The install offer, read only while the binary is missing. */
  offer: RuntimeAnswer<RuntimeInstallOffer> | null;
  busy: "start" | "stop" | null;
  /** The backend is installing it now, in the install sandbox. */
  installing: boolean;
  /** A newer program than the app's own copy (read only while the app has a copy); null when none, unread or refused. */
  updateOffer: RuntimeUpdateOffer | null;
  /** The backend is updating the app's copy now, in the install sandbox. */
  updating: boolean;
  /** The last output line of the install or update in flight (the installer's own words). */
  installLine: string | null;
  /** What the installed program says its version is (asked in the probe sandbox); null before it is known. */
  version: string | null;
  failure: { text: string; detail?: string } | null;
  /** A reason a start or stop did not happen (an unsupported answer). */
  refusal: string | null;
  start: () => void;
  stop: () => void;
  install: () => void;
  update: () => void;
  /** Read the process state (and the install offer and version) again. */
  recheck: () => void;
}

/**
 * Start / Stop / install state of one runtime. Read while `active` (the tab
 * shown, the pane visible) and after every action; after a start or stop the
 * runtime's own listing is read again too.
 */
export function useRuntimeProcess(runtime: LocalRuntimeInfo, active: boolean, refresh: () => void): RuntimeProcessApi {
  const t = useT();
  const paneVisible = usePaneVisible();
  const on = active && paneVisible && managed(runtime);
  const [state, setState] = useState<RuntimeProcessState | null>(null);
  const [offer, setOffer] = useState<RuntimeAnswer<RuntimeInstallOffer> | null>(null);
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const [installing, setInstalling] = useState(false);
  const [updateOffer, setUpdateOffer] = useState<RuntimeUpdateOffer | null>(null);
  const [updating, setUpdating] = useState(false);
  const [installLine, setInstallLine] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ text: string; detail?: string } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const alive = useRef(true);
  const seq = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const { id, kind } = runtime;

  const recheck = useCallback(() => {
    const mine = ++seq.current;
    void (async () => {
      try {
        const next = await localRuntimeProcess(id);
        const missing = next.start.state === "unsupported" && next.start.value === "not_installed";
        const found = missing && isKnownKind(kind) ? await localRuntimeInstallOffer(kind).catch(() => null) : null;
        // The app has a copy: ask its version and whether a newer one is on offer (no network; a failed read shows nothing).
        const [asked, newer] =
          next.start.state === "known"
            ? await Promise.all([localRuntimeInstalledVersion(id).catch(() => null), localRuntimeUpdateOffer(id).catch(() => null)])
            : [null, null];
        if (!alive.current || mine !== seq.current) return;
        setState(next);
        setOffer(found);
        setVersion(asked?.state === "known" ? asked.value : null);
        setUpdateOffer(newer?.state === "known" ? newer.value : null);
      } catch {
        if (alive.current && mine === seq.current) setState(null);
      }
    })();
  }, [id, kind]);

  useEffect(() => {
    if (!on) return;
    recheck();
    return () => {
      seq.current += 1;
    };
  }, [on, recheck]);

  const act = useCallback(
    async (verb: "start" | "stop") => {
      setBusy(verb);
      setFailure(null);
      setRefusal(null);
      try {
        const answer = await (verb === "start" ? startLocalRuntime(id) : stopLocalRuntime(id));
        if (answer.state === "unsupported" && alive.current) setRefusal(whyText(answer.value, t));
      } catch (err) {
        if (alive.current) setFailure(failureOf(err, t));
      } finally {
        if (alive.current) setBusy(null);
        recheck();
        refresh();
      }
    },
    [id, recheck, refresh, t],
  );

  useTauriListener(
    () =>
      listenRuntimeInstall((e: RuntimeInstallEvent) => {
        if (e.id === id) setInstallLine(e.line);
      }),
    [id],
  );

  const install = useCallback(async () => {
    if (offer?.state !== "known") return;
    setInstalling(true);
    setInstallLine(null);
    setFailure(null);
    setRefusal(null);
    try {
      const answer = await installLocalRuntime(id);
      if (answer.state === "unsupported" && alive.current) setRefusal(whyText(answer.value, t));
    } catch (err) {
      if (alive.current) setFailure(failureOf(err, t));
    } finally {
      if (alive.current) {
        setInstalling(false);
        setInstallLine(null);
      }
      recheck();
    }
  }, [id, offer, recheck, t]);

  // "Install" on the Local models page / "Install & add" opened this tab: once the state and the
  // offer are read, run the install it asked for. The request is used up either way, so a copy the
  // app already has, or an offer refused here, leaves the row showing that instead.
  useEffect(() => {
    if (!on || !state || installing) return;
    if (!useLocalRuntimesStore.getState().takeInstall(id)) return;
    const missing = state.start.state === "unsupported" && state.start.value === "not_installed";
    if (missing && offer?.state === "known") void install();
  }, [on, state, offer, installing, id, install]);

  const update = useCallback(async () => {
    if (!updateOffer) return;
    setUpdating(true);
    setInstallLine(null);
    setFailure(null);
    setRefusal(null);
    try {
      const answer = await updateLocalRuntime(id);
      if (answer.state === "unsupported" && alive.current) setRefusal(whyText(answer.value, t));
    } catch (err) {
      if (alive.current) setFailure(failureOf(err, t));
    } finally {
      if (alive.current) {
        setUpdating(false);
        setInstallLine(null);
      }
      recheck();
    }
  }, [id, updateOffer, recheck, t]);

  return {
    state,
    offer,
    busy,
    installing,
    updateOffer,
    updating,
    installLine,
    version,
    failure,
    refusal,
    start: () => void act("start"),
    stop: () => void act("stop"),
    install: () => void install(),
    update: () => void update(),
    recheck,
  };
}

/**
 * The Process row(s) of the status card: Stop for a runtime this app started,
 * a note for one that is running some other way, Start for one that is down,
 * and the install offer when its binary is missing.
 */
export function RuntimeProcessRows({
  runtime,
  snap,
  process,
  label,
}: {
  runtime: LocalRuntimeInfo;
  snap: Pick<RuntimeSnapshot, "phase">;
  process: RuntimeProcessApi;
  label: string;
}) {
  const t = useT();
  if (!managed(runtime) || !process.state) return null;
  const { state, offer } = process;
  const kindKey = kindLabelKey(runtime.kind);
  const kindName = kindKey ? t(kindKey) : label;
  const startWhy = state.start.state === "unsupported" ? state.start.value : null;
  const down = snap.phase === "down";
  let body: ReactNode;
  if (state.owned) {
    body = (
      <>
        <span>{t("localRuntime.process.owned")}</span>
        <button
          type="button"
          className="settings-btn sm"
          disabled={process.busy !== null || process.updating}
          title={t("localRuntime.stopTitle", { label })}
          onClick={process.stop}
        >
          {process.busy === "stop" ? t("localRuntime.stopping") : t("localRuntime.stop")}
        </button>
      </>
    );
  } else if (snap.phase === "up") {
    body = <span>{t("localRuntime.process.external")}</span>;
  } else if (!down) {
    return null;
  } else if (startWhy === "not_installed") {
    const known = offer?.state === "known" ? offer.value : null;
    body = (
      <>
        <span>{t("localRuntime.install.notInstalled", { kind: kindName })}</span>
        {known ? (
          <>
            <button
              type="button"
              className="settings-btn sm"
              disabled={process.installing}
              title={
                known.version
                  ? t("localRuntime.install.title", { kind: kindName, version: known.version })
                  : t("localRuntime.install.titleUnpinned", { kind: kindName })
              }
              onClick={process.install}
            >
              {process.installing ? t("localRuntime.install.running", { kind: kindName }) : t("localRuntime.install.button", { kind: kindName })}
            </button>
            <UntestedTag id="localRuntime.install" />
            {process.installing && process.installLine && <span className="settings-help runtime-install-line">{process.installLine}</span>}
          </>
        ) : (
          <span className="settings-help">{offer?.state === "unsupported" ? whyText(offer.value, t) : t("common.loading")}</span>
        )}
      </>
    );
  } else if (startWhy !== null) {
    body = <span className="settings-help">{whyText(startWhy, t)}</span>;
  } else {
    body = (
      <button
        type="button"
        className="settings-btn sm"
        disabled={process.busy !== null || process.updating}
        title={t("localRuntime.startTitle", { label, address: runtime.baseUrl ?? "" })}
        onClick={process.start}
      >
        {process.busy === "start" ? t("localRuntime.starting") : t("localRuntime.start")}
      </button>
    );
  }
  return (
    <>
      <div className="settings-card-row runtime-process-row">
        <span>{t("localRuntime.process")}</span>
        <span className="runtime-process-body">
          {body}
          {startWhy === null && <UntestedTag id="localRuntime.process" />}
        </span>
      </div>
      {process.version && <p className="settings-help">{t("localRuntime.process.version", { version: process.version })}</p>}
      {process.updateOffer && (
        <div className="settings-card-row runtime-update-row">
          <span>
            {process.updateOffer.target && process.updateOffer.installed
              ? t("localRuntime.update.sentence", { kind: kindName, target: process.updateOffer.target, installed: process.updateOffer.installed })
              : t("localRuntime.update.unpinned", { kind: kindName })}
          </span>
          <span className="runtime-process-body">
            <button
              type="button"
              className="settings-btn sm"
              disabled={process.updating || process.busy !== null || state.owned}
              title={
                state.owned
                  ? t("localRuntime.why.stop_first")
                  : process.updateOffer.target
                    ? t("localRuntime.update.title", { kind: kindName, target: process.updateOffer.target })
                    : t("localRuntime.install.titleUnpinned", { kind: kindName })
              }
              onClick={process.update}
            >
              {process.updating
                ? t("localRuntime.update.running", { kind: kindName })
                : process.updateOffer.target
                  ? t("localRuntime.update.button", { target: process.updateOffer.target })
                  : t("localRuntime.update.buttonUnpinned")}
            </button>
            <UntestedTag id="localRuntime.update" />
          </span>
        </div>
      )}
      {process.updateOffer && state.owned && !process.updating && <p className="settings-help">{t("localRuntime.why.stop_first")}</p>}
      {process.updating && process.installLine && <p className="settings-help runtime-install-line">{process.installLine}</p>}
      {process.refusal && <p className="settings-help">{process.refusal}</p>}
      {process.failure && (
        <p className="project-dialog-error" role="alert" title={process.failure.detail}>
          {process.failure.text}
        </p>
      )}
    </>
  );
}

// ── Download ───────────────────────────────────────────────────────────────

/** A download in flight or just ended, as the panel shows it. */
interface PullView {
  model: string;
  done: number | null;
  total: number | null;
  starting: boolean;
}

/**
 * The download field of a runtime that can fetch models: a name (the form the
 * kind takes is the placeholder), the progress of the one download in flight
 * and its error. The backend checks the name and builds the request; the list
 * is read again when the download ends, however it ended.
 */
export function RuntimeDownloadRow({ runtime, refresh }: { runtime: LocalRuntimeInfo; refresh: () => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [pull, setPull] = useState<PullView | null>(null);
  const [failure, setFailure] = useState<{ text: string; detail?: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const id = runtime.id;

  useTauriListener(
    () =>
      listenRuntimePull((e: RuntimePullEvent) => {
        if (e.id !== id) return;
        setPull((p) => (p && p.model === e.model ? { ...p, starting: e.status === "starting", done: e.completed ?? p.done, total: e.total ?? p.total } : p));
      }),
    [id],
  );

  if (!managed(runtime)) return null;
  const hub = runtime.kind !== "lemonade";
  const busy = pull !== null;

  const run = async () => {
    const model = name.trim();
    if (!model || busy) return;
    setPull({ model, done: null, total: null, starting: true });
    setFailure(null);
    setNote(null);
    try {
      const answer = await pullRuntimeModel(id, model);
      if (!alive.current) return;
      if (answer.state === "unsupported") setNote(whyText(answer.value, t));
      else {
        setNote(t("localRuntime.download.done", { model }));
        setName("");
      }
    } catch (err) {
      if (alive.current) setFailure(failureOf(err, t));
    } finally {
      if (alive.current) setPull(null);
      refresh();
    }
  };

  const percent = pull && pull.total ? Math.min(100, Math.floor(((pull.done ?? 0) / pull.total) * 100)) : null;
  return (
    <div className="runtime-download">
      <div className="settings-subheader">
        {t("localRuntime.download.title")} <UntestedTag id="localRuntime.download" />
      </div>
      <div className="settings-card-row">
        <input
          type="text"
          className="ollama-pull-input"
          value={name}
          disabled={busy}
          spellCheck={false}
          maxLength={200}
          aria-label={t("localRuntime.download.aria")}
          placeholder={t(hub ? "localRuntime.download.hub" : "localRuntime.download.catalog")}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void run();
          }}
        />
        <button type="button" className="settings-btn sm" disabled={busy || name.trim() === ""} onClick={() => void run()}>
          {t("localRuntime.download.button")}
        </button>
      </div>
      {pull && (
        <div className="ollama-load-progress" role="status">
          <div className="ollama-download-bar">
            <div
              className={`ollama-download-bar-fill${percent === null ? " indeterminate" : ""}`}
              style={percent !== null ? { width: `${percent}%` } : undefined}
            />
          </div>
          <span className="ollama-download-status">
            {pull.starting
              ? t("localRuntime.download.starting", { model: pull.model })
              : percent !== null && pull.total
                ? t("localRuntime.download.progress", {
                    model: pull.model,
                    done: formatBytes(pull.done ?? 0),
                    total: formatBytes(pull.total),
                    percent,
                  })
                : t("localRuntime.download.progressUnknown", { model: pull.model })}
          </span>
        </div>
      )}
      {note && !pull && <p className="settings-help">{note}</p>}
      {failure && (
        <p className="project-dialog-error" role="alert" title={failure.detail}>
          {failure.text}
        </p>
      )}
    </div>
  );
}

// ── Delete ─────────────────────────────────────────────────────────────────

/**
 * `extra` with a Delete verb in front on the rows the runtime can remove. A row
 * it will not remove (a file in a models folder) shows the button disabled with
 * the runtime's reason; a runtime with no delete at all shows none (the panel
 * says so once). Asked through `useDialogs()`.
 */
export function useRuntimeDelete(
  runtime: LocalRuntimeInfo,
  removable: RuntimeAnswer<string[]> | null,
  refresh: () => void,
  confirmAction: ConfirmAction,
  extra?: RuntimeRowActions,
): RuntimeRowActions {
  const t = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, { text: string; detail?: string }>>({});
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const id = runtime.id;

  const run = useCallback(
    async (model: string) => {
      const ok = await confirmAction({
        title: t("localRuntime.deleteTitle", { model }),
        body: t("localRuntime.deleteBody"),
        confirmLabel: t("localRuntime.delete"),
        danger: true,
      });
      if (!ok) return;
      setBusy(model);
      setFailed((f) => {
        const next = { ...f };
        delete next[model];
        return next;
      });
      try {
        const answer = await deleteRuntimeModel(id, model);
        if (answer.state === "unsupported" && alive.current) setFailed((f) => ({ ...f, [model]: { text: whyText(answer.value, t) } }));
      } catch (err) {
        if (alive.current) setFailed((f) => ({ ...f, [model]: failureOf(err, t) }));
      } finally {
        if (alive.current) setBusy(null);
        refresh();
      }
    },
    [id, refresh, t, confirmAction],
  );

  const remote = !!runtime.host;
  return (model: RuntimeModel, resident: boolean | null) => {
    // A runtime on a connected machine never offers Delete.
    const list = !remote && removable?.state === "known" ? removable.value : null;
    const can = list?.includes(model.id) ?? false;
    return (
      <>
        {list !== null && (
          <button
            type="button"
            className="settings-btn sm"
            data-verb="delete"
            disabled={!can || busy !== null}
            title={can ? t("localRuntime.deleteRowTitle", { model: model.id }) : t("localRuntime.why.not_removable")}
            onClick={() => void run(model.id)}
          >
            {busy === model.id ? t("localRuntime.deleting") : t("localRuntime.delete")}
          </button>
        )}
        {can && <UntestedTag id="localRuntime.delete" />}
        {failed[model.id] && (
          <span className="local-model-load-error" role="alert" title={failed[model.id].detail}>
            {failed[model.id].text}
          </span>
        )}
        {extra?.(model, resident)}
      </>
    );
  };
}
