import { useState } from "react";
import type { LocalRuntimeInfo, RemoteRuntimeAnswer, RemoteRuntimeHost } from "../../types";
import { useT, type TranslationKey } from "../../lib/i18n";
import {
  errorKey,
  machineErrorKey,
  runtimeErrorCode,
  runtimeErrorDetail,
  setRuntimeKey,
} from "../../lib/agents/localRuntimes";
import { useConnectDialogStore } from "../../stores/remote/connectDialog";
import { useLocalRuntimesStore } from "../../stores/localRuntimes";
import { useMachineConnectionsStore } from "../../stores/remote/machineConnections";
import { UntestedTag } from "../common/UntestedTag";

/**
 * The pieces the runtimes on a connected machine share between the Add
 * dialog, the runtime's panel and the Find dialog: the worded error, the
 * machine's Connect button and the key field.
 */

type TFn = (key: TranslationKey, vars?: Record<string, string | number>) => string;

/** A runtime or machine-connection refusal, worded; the raw text when unknown. */
export function hostErrorText(err: unknown, t: TFn): string {
  const machine = machineErrorKey(err);
  if (machine) return t(machine);
  const key = errorKey(err);
  if (key) return t(key);
  return runtimeErrorDetail(err) ?? runtimeErrorCode(err);
}

/**
 * Connect a machine that is not connected: a project host opens its project's
 * connect flow (`stores/remote/connectDialog`); a Machines entry opens its
 * machine connection (`machine_connection_open`, `background: false`, HPC
 * rules apply in the backend). A failed open shows its reason and a password
 * field to try again with.
 */
export function MachineConnectButton({ host, onConnected }: { host: RemoteRuntimeHost; onConnected?: () => void }) {
  const t = useT();
  const busy = useMachineConnectionsStore((s) => (host.machineId ? !!s.busy[host.machineId] : false));
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [asked, setAsked] = useState(false);

  const connect = async () => {
    if (host.source === "project") {
      if (host.projectId) useConnectDialogStore.getState().open(host.projectId, host.hostId ?? undefined);
      return;
    }
    if (!host.machineId) return;
    setError(null);
    try {
      await useMachineConnectionsStore.getState().open(host.machineId, password || undefined);
      setPassword("");
      setAsked(false);
      void useLocalRuntimesStore.getState().refreshHosts();
      onConnected?.();
    } catch (err) {
      setError(hostErrorText(err, t));
      // A refusal of the machine-connection kind is not a login problem.
      if (!machineErrorKey(err)) setAsked(true);
    }
  };

  return (
    <div className="runtime-host-connect">
      <button type="button" className="settings-btn" disabled={busy} onClick={() => void connect()}>
        {busy ? t("localRuntime.host.connecting") : t("localRuntime.host.connect")}
      </button>
      <UntestedTag id="localRuntime.machineConnect" />
      {asked && (
        <label>
          {t("localRuntime.host.password")}
          <input
            type="password"
            value={password}
            autoComplete="off"
            disabled={busy}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && password) {
                e.preventDefault();
                void connect();
              }
            }}
          />
        </label>
      )}
      {error && (
        <p className="project-dialog-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The API key of a runtime on a connected machine, or of an oMLX on this
 * computer: a password field that never shows a stored value (`hasKey` says one is saved). Save stores it in the
 * keychain (`set_runtime_key`), which lists again over an open tunnel.
 */
export function RuntimeKeyField({
  runtime,
  onAnswer,
}: {
  runtime: LocalRuntimeInfo;
  /** What the save answered (the list is already updated). */
  onAnswer?: (answer: RemoteRuntimeAnswer) => void;
}) {
  const t = useT();
  const upsert = useLocalRuntimesStore((s) => s.upsert);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasKey = runtime.hasKey ?? !!runtime.host?.hasKey;

  const save = async () => {
    if (!key.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const answer = await setRuntimeKey(runtime.id, key.trim());
      upsert(answer.runtime);
      setKey("");
      // An oMLX's panel lists again and says the problem itself, until it is gone.
      if (answer.problem && runtime.host) setError(hostErrorText(answer.problem, t));
      onAnswer?.(answer);
    } catch (err) {
      setError(hostErrorText(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="runtime-host-key">
      <label>
        {t("localRuntime.host.key")}{" "}
        {runtime.host ? <UntestedTag id="localRuntime.hostKey" /> : <UntestedTag id="localRuntime.omlx" />}
        <input
          type="password"
          value={key}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          maxLength={512}
          placeholder={hasKey ? t("localRuntime.host.keySaved") : ""}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            }
          }}
        />
      </label>
      <button type="button" className="settings-btn" disabled={busy || !key.trim()} onClick={() => void save()}>
        {hasKey ? t("localRuntime.host.keyReplace") : t("localRuntime.host.keySave")}
      </button>
      {error && (
        <p className="project-dialog-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
