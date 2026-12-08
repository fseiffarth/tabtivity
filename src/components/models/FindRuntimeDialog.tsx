import { useEffect, useRef, useState, type ReactNode } from "react";
import type { FindRuntimeAnswer, LocalRuntimeInfo } from "../../types";
import { useT } from "../../lib/i18n";
import { driverReasonKey, findRemoteRuntime, NOT_INSTALLED, runtimeSection, VLLM_PORT } from "../../lib/agents/localRuntimes";
import { listLocalDrivers, type LocalDriverInfo } from "../../lib/agents/localDrivers";
import { openModelOnRuntime } from "../../lib/agents/runtimeOpen";
import { confirmRuntimeTunnel, rememberTunnelConfirmed } from "../../lib/agents/runtimeTunnelConfirm";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { useModelsOverlayStore } from "../../stores/modelsOverlay";
import type { FindRequest } from "../../stores/runtimeDialogs";
import { DialogShell } from "../common/PromptDialogs";
import { UntestedTag } from "../common/UntestedTag";
import { runtimeLabel } from "./RuntimeModelRows";
import { hostErrorText, RuntimeKeyField } from "./RuntimeHostControls";
import { hostStateSentence } from "./RuntimeHostStatus";

type Phase =
  | { at: "asking" }
  | { at: "looking" }
  | { at: "answer"; answer: FindRuntimeAnswer }
  | { at: "failed"; text: string };

/**
 * "Find models on <machine>" (U17; `docs/remote_runtime_chat_plan_part1.md`
 * step 1h): the + menu row's click. Asks the first-forward question, then
 * `find_remote_runtime` checks vLLM's port on the machine once, and the dialog
 * shows the one outcome:
 *  - `added`: the runtime is saved; its models, each with the agents that can
 *    drive it, so a tab starts from here at once — or the key field when the
 *    server asks for one;
 *  - `other_account`: whose server it is, and "Use this account's server"
 *    (asks again with that uid);
 *  - `nobody` / `owner_unknown` / an error: the plain sentence and a door to
 *    the Add dialog for another port.
 */
export function FindRuntimeDialog({ request, onClose }: { request: FindRequest; onClose: () => void }) {
  const t = useT();
  const upsert = useLocalRuntimesStore((s) => s.upsert);
  const runtimes = useLocalRuntimesStore((s) => s.runtimes);
  const [phase, setPhase] = useState<Phase>({ at: "asking" });
  const started = useRef(false);

  const find = async (uid: number | null, ask: boolean) => {
    if (ask && !(await confirmRuntimeTunnel(null, { host: request.label, port: VLLM_PORT }))) {
      onClose();
      return;
    }
    setPhase({ at: "looking" });
    try {
      const answer = await findRemoteRuntime(request.machine, uid);
      if (answer.found === "added") {
        rememberTunnelConfirmed(answer.runtime.id);
        upsert(answer.runtime);
        void useLocalRuntimesStore.getState().refreshHosts();
      }
      setPhase({ at: "answer", answer });
    } catch (err) {
      setPhase({ at: "failed", text: hostErrorText(err, t) });
    }
  };

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void find(null, true);
    // Once, on open: the click that opened the dialog is the gesture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addDoor = (
    <button
      type="button"
      className="settings-btn"
      onClick={() => {
        onClose();
        useModelsOverlayStore.getState().openAddRuntime(request.machine);
      }}
    >
      {t("localRuntime.find.addOther")}
    </button>
  );

  let body: ReactNode;
  if (phase.at === "asking" || phase.at === "looking") {
    body = (
      <p className="settings-help" role="status">
        {t("localRuntime.find.looking", { machine: request.label, port: VLLM_PORT })}
      </p>
    );
  } else if (phase.at === "failed") {
    body = (
      <>
        <p className="project-dialog-error" role="alert">
          {phase.text}
        </p>
        {addDoor}
      </>
    );
  } else {
    const answer = phase.answer;
    switch (answer.found) {
      case "added": {
        // The list's copy moves with a key save; the answer's is the first.
        const info = runtimes.find((r) => r.id === answer.runtime.id) ?? answer.runtime;
        body = <FoundRuntime info={info} scope={request.scope} onStarted={onClose} />;
        break;
      }
      case "other_account":
        body = (
          <>
            <p className="settings-help">
              {t("localRuntime.find.otherAccount", {
                account: answer.account ?? String(answer.uid),
                machine: request.label,
                port: VLLM_PORT,
              })}
            </p>
            <div className="project-dialog-actions">
              <button type="button" className="btn-primary" onClick={() => void find(answer.uid, false)}>
                {t("localRuntime.useAccount")}
              </button>
            </div>
          </>
        );
        break;
      case "nobody":
        body = (
          <>
            <p className="settings-help">{t("localRuntime.find.nobody", { machine: request.label, port: VLLM_PORT })}</p>
            {addDoor}
          </>
        );
        break;
      case "owner_unknown":
        body = (
          <>
            <p className="settings-help">
              {t("localRuntime.find.ownerUnknown", { machine: request.label, port: VLLM_PORT })}
            </p>
            {addDoor}
          </>
        );
        break;
    }
  }

  return (
    <DialogShell
      frame="project-dialog"
      scroll
      title={t("localRuntime.find.title", { machine: request.label })}
      onDismiss={onClose}
    >
      <div className="project-dialog-path">
        {t("localRuntime.host.disclosure", { machine: request.label })} <UntestedTag id="localRuntime.findOnMachine" />
      </div>
      {body}
      <div className="project-dialog-actions">
        <button type="button" onClick={onClose}>
          {t("common.close")}
        </button>
      </div>
    </DialogShell>
  );
}

/**
 * A found runtime: its key field while the server asks for one, its state when
 * it is not up, else its models; a model's agents are read when it is picked,
 * and an agent starts the tab (`openModelOnRuntime`, `userStarted`).
 */
function FoundRuntime({ info, scope, onStarted }: { info: LocalRuntimeInfo; scope: string; onStarted: () => void }) {
  const t = useT();
  const [model, setModel] = useState<string | null>(null);
  const [agents, setAgents] = useState<LocalDriverInfo[] | "failed" | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const host = info.host;
  const models = host?.lastListing?.models ?? [];
  const label = runtimeLabel(info, t);
  // An agent not installed here is not offered (U20); one blocked for another
  // reason stays, greyed with its reason.
  const offered = Array.isArray(agents) ? agents.filter((d) => d.reason !== NOT_INSTALLED) : [];

  const pickModel = (id: string) => {
    setModel(id);
    setAgents(null);
    setError(null);
    listLocalDrivers(id, info.id).then(
      (rows) => setAgents(Array.isArray(rows) ? rows : []),
      () => setAgents("failed"),
    );
  };

  const start = async (d: LocalDriverInfo) => {
    if (!model || starting) return;
    setStarting(d.id);
    setError(null);
    try {
      await openModelOnRuntime({
        scope,
        runtime: { id: info.id, label, resident: null, load: null },
        driver: d.id,
        driverLabel: d.label,
        model,
      });
      onStarted();
    } catch (err) {
      setError(hostErrorText(err, t));
      setStarting(null);
    }
  };

  if (!host) return null;
  if (host.state === "needs_key") {
    return (
      <>
        <p className="settings-help">{hostStateSentence(host, t)}</p>
        <RuntimeKeyField runtime={info} />
      </>
    );
  }
  if (host.state !== "ok") return <p className="settings-help">{hostStateSentence(host, t)}</p>;
  if (models.length === 0) return <p className="settings-help">{t("localRuntime.noModels")}</p>;

  return (
    <>
      <p className="settings-help">{t("localRuntime.find.added", { runtime: label })}</p>
      <div className="runtime-find-models">
        {models.map((m) => (
          <button
            key={m.id}
            type="button"
            className={model === m.id ? "settings-btn active" : "settings-btn"}
            aria-pressed={model === m.id}
            onClick={() => pickModel(m.id)}
          >
            {m.id}
          </button>
        ))}
      </div>
      {model && (
        <div className="runtime-find-agents">
          <p className="settings-help">{t("localRuntime.openWithTitle", { model })}</p>
          {agents === null && <p className="settings-help">{t("localRuntime.open.checking")}</p>}
          {agents === "failed" && <p className="settings-help">{t("localRuntime.open.listFailed")}</p>}
          {Array.isArray(agents) && offered.length === 0 && (
            <button
              type="button"
              className="settings-btn"
              data-no-agents=""
              onClick={() => {
                onStarted();
                useModelsOverlayStore.getState().openOverlay(runtimeSection(info.id));
              }}
            >
              {t("localRuntime.newTab.noAgents", { runtime: label })}
            </button>
          )}
          {Array.isArray(agents) &&
            offered.map((d) => {
              const why = d.available ? null : driverReasonKey(d.reason ?? "");
              return (
                <button
                  key={d.id}
                  type="button"
                  className="settings-btn"
                  disabled={!d.available || !!starting}
                  title={why ? t(why, { agent: d.label, model }) : (d.reason ?? undefined)}
                  onClick={() => void start(d)}
                >
                  {starting === d.id ? t("localRuntime.open.opening") : d.label}
                </button>
              );
            })}
        </div>
      )}
      {error && (
        <p className="project-dialog-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
