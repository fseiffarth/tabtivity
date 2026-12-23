import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { subscribeTauri } from "../../hooks/useTauriListener";
import { errorKey, runtimeErrorCode, whyKey } from "../../lib/agents/localRuntimes";
import { usePaneVisible } from "../../lib/files/fileAccess";
import { formatBytes } from "../../lib/gpu";
import { useT, type TranslationKey } from "../../lib/i18n";
import { IS_HOST_MAC } from "../../lib/platform";
import { isServerClient } from "../../lib/transport/linkState";
import { useDialogs } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";

type Action =
  | { kind: "install" | "start" | "stop" }
  | { kind: "download"; model: string }
  | { kind: "remove"; model: string; confirmed: true }
  | { kind: "cancel"; token: number };
type Progress = {
  token: number;
  phase: Exclude<Action["kind"], "cancel"> | "verify" | "check";
  completed: number;
  total: number;
};
type Status = {
  installed: string | null;
  downloadBytes: number;
  installSpace: number;
  target: string;
  running: boolean;
  fence: boolean;
  progress: Progress | null;
  models: { id: string; repository: string; license: string; bytes: number; installed: boolean; damaged: boolean }[];
};

/** Damaged files are still there to delete. */
const present = (model: Status["models"][number]) => model.installed || model.damaged;

function message(err: unknown): TranslationKey {
  switch (runtimeErrorCode(err)) {
    case "cancelled": return "managedOmlx.cancelled";
    case "local_runtime_busy": return "managedOmlx.busy";
    case "insufficient_disk": return "managedOmlx.disk";
    case "local_runtime_install_failed": return "managedOmlx.failed";
    case "local_runtime_pull_failed": return "managedOmlx.pullFailed";
    case "managed_model_damaged": return "managedOmlx.damaged";
    case "local_runtime_invalid": return "managedOmlx.invalid";
    default: return errorKey(err) ?? whyKey(String(err)) ?? "localRuntime.err.unknown";
  }
}

// The managed copy has no user-editable address or key. Its status is
// independent of every saved external oMLX connection, even on the same Mac.
export function ManagedOmlx({ active }: { active: boolean }) {
  const t = useT();
  const { confirmAction, dialogs } = useDialogs();
  const paneVisible = usePaneVisible();
  const visible = IS_HOST_MAC && !isServerClient() && active && paneVisible;
  const [status, setStatus] = useState<Status | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [pending, setPending] = useState(false);
  // What an action answered stays until the next action. A failed status read
  // is gone as soon as one succeeds.
  const [actionError, setError] = useState<TranslationKey | null>(null);
  const [loadError, setLoadError] = useState<TranslationKey | null>(null);
  const error = actionError ?? loadError;
  const events = useRef(0);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((n) => n + 1);

  // One subscription while shown. Re-reading the status must not replace it:
  // the events between the old listener and the new one would be lost.
  useEffect(() => {
    if (!visible) return;
    return subscribeTauri(() =>
      listen<Progress | null>("managed-omlx-progress", ({ payload }) => {
        events.current += 1;
        setProgress(payload);
        if (!payload) refresh();
      }),
    );
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const seen = events.current;
    invoke<Status | null>("managed_omlx_status").then(
      (snapshot) => {
        if (!alive) return;
        setStatus(snapshot);
        setLoadError(null);
        // An event since the request is newer than this answer.
        if (events.current === seen) setProgress(snapshot?.progress ?? null);
      },
      (reason) => { if (alive) setLoadError(message(reason)); },
    );
    return () => { alive = false; };
  }, [visible, revision]);

  // Recover from a missed completion event or a process that exited on its own.
  const monitor = visible && (!!progress || !!status?.running);
  useEffect(() => {
    if (!monitor) return;
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, [monitor]);

  if (!visible || (!status && !error)) return null;
  const run = async (action: Action) => {
    setError(null);
    if (action.kind !== "cancel") setPending(true);
    try {
      await invoke("manage_omlx", { action });
    } catch (reason) {
      setError(message(reason));
    } finally {
      if (action.kind !== "cancel") setPending(false);
      refresh();
    }
  };
  const busy = pending || !!progress;
  const percent = progress && progress.total > 0
    ? Math.min(100, Math.floor((progress.completed / progress.total) * 100))
    : null;
  const kind = t("localRuntime.kind.omlx");
  const phases = {
    install: t("localRuntime.install.running", { kind }),
    verify: t("managedOmlx.verify"),
    check: t("managedOmlx.check"),
    start: t("localRuntime.starting"),
    stop: t("localRuntime.stopping"),
    remove: t("managedOmlx.remove"),
    download: t("managedOmlx.download", {
      done: formatBytes(progress?.completed ?? 0),
      total: formatBytes(progress?.total ?? 0),
    }),
  };
  return (
    <section className="lm-section">
      <div className="lm-heading">
        <h3 className="lm-heading-title">{t("managedOmlx.title")}</h3>
        <UntestedTag id="localRuntime.managedOmlx" />
        <button type="button" className="settings-btn sm" onClick={() => { setError(null); setLoadError(null); refresh(); }}>
          {t("common.refresh")}
        </button>
      </div>
      {error && <p className="project-dialog-error" role="alert">{t(error)}</p>}
      {progress && (
        <div className="local-model-download-row">
          <div className="local-model-download-head">
            {/* The byte count moves all the time: the bar says it, a live region would not stop talking. */}
            <span className="local-model-loaded-name" role={percent === null ? "status" : undefined}>
              {phases[progress.phase]}
            </span>
            {["install", "verify", "check", "download"].includes(progress.phase) && (
              <button type="button" className="settings-btn sm" onClick={() => void run({ kind: "cancel", token: progress.token })}>
                {t("common.cancel")}
              </button>
            )}
          </div>
          <div className="ollama-download-bar" role="progressbar" aria-label={phases[progress.phase]}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
            <div
              className={`ollama-download-bar-fill${percent === null ? " indeterminate" : ""}`}
              style={percent !== null ? { width: `${percent}%` } : undefined}
            />
          </div>
        </div>
      )}
      {status && (
        <div className="lm-grid">
          <article className={`lm-card${status.running ? " is-running" : ""}`}>
            <header className="lm-card-head">
              <span className={status.running ? "local-model-lamp" : "lm-dot-off"} aria-hidden="true" />
              <h4 className="lm-card-name">{kind} {status.installed ?? status.target}</h4>
              {status.installed && t(status.running ? "localRuntime.status.up" : "localRuntime.notRunning")}
            </header>
            <div className="lm-facts">{t("managedOmlx.about")}</div>
            {status.installed !== status.target && (
              <div className="lm-facts">{t("managedOmlx.package", {
                size: formatBytes(status.downloadBytes),
                needed: formatBytes(status.installSpace),
              })}</div>
            )}
            {!status.fence && <div className="lm-facts">{t("managedOmlx.noFence")}</div>}
            {status.running && <div className="lm-facts">{t("localRuntime.process.owned")} {t("managedOmlx.stopFirst")}</div>}
            <footer className="lm-card-foot">
              <div className="lm-actions">
                {status.installed !== status.target && (
                  <button type="button" className="btn-primary lm-btn" disabled={busy || status.running || !status.fence}
                    onClick={() => void run({ kind: "install" })}>
                    {status.installed ? t("localRuntime.update.button", { target: status.target }) : t("localRuntime.install.button", { kind })}
                  </button>
                )}
                {(status.running || status.installed === status.target) && (
                  <button type="button" className="settings-btn sm" disabled={busy || (!status.running && !status.fence)}
                    onClick={() => void run({ kind: status.running ? "stop" : "start" })}>
                    {t(status.running ? "localRuntime.stop" : "localRuntime.start")}
                  </button>
                )}
              </div>
            </footer>
          </article>
          {status.installed && status.models.map((model) => (
            <article key={model.id} className="lm-card">
              <header className="lm-card-head"><h4 className="lm-card-name">{model.repository}</h4></header>
              {model.damaged && <div className="lm-facts">{t("managedOmlx.damaged")}</div>}
              <div className="lm-facts">{t("managedOmlx.testModel", { license: model.license, size: formatBytes(model.bytes) })}</div>
              <footer className="lm-card-foot">
                <button type="button" className="settings-btn sm" disabled={busy || status.running || (!present(model) && !status.fence)}
                  onClick={async () => {
                    if (!present(model)) return run({ kind: "download", model: model.id });
                    if (await confirmAction({
                      title: t("localRuntime.deleteTitle", { model: model.repository }),
                      body: t("localRuntime.deleteBody"),
                      confirmLabel: t("localRuntime.delete"),
                      danger: true,
                    })) await run({ kind: "remove", model: model.id, confirmed: true });
                  }}>
                  {t(present(model) ? "localRuntime.delete" : "localRuntime.download.button")}
                </button>
              </footer>
            </article>
          ))}
        </div>
      )}
      {dialogs}
    </section>
  );
}
